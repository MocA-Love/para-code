// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as Sentry from '@sentry/react-native';
import type { ErrorEvent, Event } from '@sentry/react-native';
import Constants from 'expo-constants';
import { configureMobileDiagnosticReporter, configureMobileDiagnosticTagSetter, configureMobileTimingRecorder } from './mobileDiagnostics.js';
import { isMobileSimulatorEvent, sanitizeMobileSentryEvent, sanitizeMobileSentryText, type MobileSentryEvent } from './sentryPrivacy.js';
import { mobileSentryRelease } from './sentryRelease.js';
import { mobileSentryRuntime } from './sentryRuntime.js';

const PARA_CODE_MOBILE_SENTRY_DSN = 'https://adaabae68f7bbdee1d0d9fbc1fad3463@o4511131276804096.ingest.us.sentry.io/4511784070807552';
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1_000;
const RATE_LIMIT_MAX_EVENTS = 3;

interface RateLimitEntry {
	windowStartedAt: number;
	sent: number;
}

const rateLimits = new Map<string, RateLimitEntry>();

/**
 * `Sentry.init` のオプションのうち、RN の型には無いがネイティブへそのまま渡るもの（RN は関数以外のオプションを
 * initNativeSdk で sentry-cocoa へ渡し、SentryOptionsInternal がキーで読む）。型に無いので、オブジェクトを広げて渡す。
 */
const MOBILE_NATIVE_ONLY_OPTIONS: Readonly<Record<string, boolean>> = {
	enableAutoBreadcrumbTracking: false,
	enableNetworkBreadcrumbs: false,
};

try {
	Sentry.init({
		dsn: PARA_CODE_MOBILE_SENTRY_DSN,
		// enabled / enableNative / environment。開発ビルド（__DEV__）はネイティブ側も含めて送らない。
		...mobileSentryRuntime(__DEV__),
		// ネイティブ由来のバージョンは prebuild しないと app.json に追従しない（sentryRelease.ts 参照）。
		release: mobileSentryRelease({
			version: Constants.expoConfig?.version,
			buildNumber: Constants.nativeBuildVersion ?? undefined,
			bundleIdentifier: Constants.expoConfig?.ios?.bundleIdentifier,
		}),
		dist: Constants.nativeBuildVersion ?? undefined,
		sendDefaultPii: false,
		// Do not add `sentry-trace` / `baggage` headers to outgoing requests: they would hand our trace id,
		// release and DSN public key to every server Para Code talks to (GitHub, the user's own servers).
		tracePropagationTargets: [],
		enableNativeCrashHandling: true,
		enableNdk: true,
		enableTombstone: true,
		attachAllThreads: true,
		attachScreenshot: false,
		attachViewHierarchy: false,
		enableCaptureFailedRequests: false,
		enableAutoPerformanceTracing: false,
		enableAppStartTracking: true,
		enableAppHangTracking: true,
		appHangTimeoutInterval: 5,
		enableLogs: false,
		// ネイティブ（sentry-cocoa）だけが読むオプション。ネイティブのクラッシュ・App Hang は JS の beforeSend を通らないので、
		// ネイティブが自分で集めるパンくず（通信の URL・クエリ・`#` 以降、画面の名前）をそもそも記録させない。
		...MOBILE_NATIVE_ONLY_OPTIONS,
		tracesSampler: context => context.name.startsWith('para.') || context.name.includes('app.start') ? 1 : 0,
		beforeBreadcrumb: breadcrumb => {
			if (!breadcrumb.category?.startsWith('para.')) {
				return null;
			}
			return {
				...breadcrumb,
				message: breadcrumb.message ? sanitizeMobileSentryText(breadcrumb.message) : breadcrumb.message,
				data: breadcrumb.data ? sanitizeMobileSentryEvent({ extra: breadcrumb.data }).extra : breadcrumb.data,
			};
		},
		// 戻り値は ErrorEvent（beforeSend の契約）。元のイベントを先に展開して加工結果を被せてはいけない。
		// sanitize は送らない項目（user・request など）を消すので、被せると元の値が残る。
		beforeSend: event => {
			if (isMobileSimulatorEvent(event)) {
				return null;
			}
			const classified = sanitizeMobileSentryEvent({
				...event,
				tags: {
					...event.tags,
					'para.scope': event.tags?.['para.scope'] ?? 'owned',
					'process.type': 'mobile',
				},
			} as unknown as MobileSentryEvent) as unknown as ErrorEvent;
			return consumeMobileErrorQuota(classified) ? classified : null;
		},
		beforeSendTransaction: event => isMobileSimulatorEvent(event) ? null : sanitizeMobileSentryEvent({
			...event,
			tags: {
				...event.tags,
				'para.scope': 'owned',
				'process.type': 'mobile',
			},
		} as unknown as MobileSentryEvent) as unknown as typeof event,
	});

	Sentry.setTags({
		'para.scope': 'owned',
		'process.type': 'mobile',
	});
	// Sentry は geo の無い event に、接続元の IP から引いた市区町村を user.geo として付ける（infer_ip: never でも止まらない）。
	// Relay のソースでは既にある geo は空でも上書きしないので、空の geo を持たせる（本番の event で効くかは次の版で確かめる）。JS の event は beforeSend（sanitize）で入れるが、
	// ネイティブのクラッシュ・App Hang は beforeSend を通らないので、ネイティブのスコープにも同じ user を置く。
	Sentry.setUser({ geo: {} });
	configureMobileDiagnosticTagSetter((key, value) => Sentry.setTag(key, value));
	configureMobileDiagnosticReporter((feature, operation, error, safeExtra) => {
		captureMobileException(feature, operation, error, safeExtra);
	});
	configureMobileTimingRecorder((feature, operation, startedAt, endedAt, attributes) => {
		// 済んだ処理を開始・終了の時刻つきで1件の transaction にする。forceTransaction は、
		// たまたま別の span が実行中でもその子にならず、名前（para.*）で抽選と検索ができるようにするため。
		Sentry.startInactiveSpan({
			name: `para.${feature}.${operation}`,
			op: `para.${feature}`,
			startTime: startedAt,
			forceTransaction: true,
			attributes: {
				...attributes,
				'para.scope': 'owned',
				'para.feature': feature,
				'para.operation': operation,
			},
		}).end(endedAt);
	});
} catch (error) {
	console.error('[Para Code] Failed to initialize mobile Sentry.', error);
}

export function captureMobileException(
	feature: string,
	operation: string,
	error: unknown,
	safeExtra?: Record<string, unknown>,
): string {
	return Sentry.withScope(scope => {
		scope.setTags({
			'para.scope': 'owned',
			'para.feature': feature,
			'para.operation': operation,
		});
		if (safeExtra) {
			scope.setExtras(safeExtra);
		}
		Sentry.addBreadcrumb({ category: `para.${feature}`, message: operation, data: safeExtra });
		return Sentry.captureException(error);
	}) ?? '';
}

/**
 * 計測値に付ける属性。`safe_` を必須にしているのは飾りではなく、PC 側の allow-list
 * （isParadisSafeExtraKey）と同じ約束で「内容が読めるものを載せない」を型で縛るため。
 * 件数・種別・成否だけを入れること（質問文・選択肢・自由入力の本文は載せない）。
 */
export type MobileSpanAttributes = Record<`safe_${string}`, number | string | boolean>;

export function startMobileSpan<T>(
	feature: string,
	operation: string,
	callback: () => T,
	attributes?: MobileSpanAttributes,
): T {
	return Sentry.startSpan({
		name: `para.${feature}.${operation}`,
		op: `para.${feature}`,
		attributes: {
			...attributes,
			'para.scope': 'owned',
			'para.feature': feature,
			'para.operation': operation,
		},
	}, callback);
}

/**
 * 実行中の span へ、終わってみないと分からない値（送信結果など）を後から付ける。
 * span が無いときは何もしない。
 */
export function setMobileSpanAttributes(attributes: MobileSpanAttributes): void {
	Sentry.getActiveSpan()?.setAttributes(attributes);
}

function consumeMobileErrorQuota(event: Event): boolean {
	const exception = event.exception?.values?.[0];
	const frames = exception?.stacktrace?.frames;
	const topFrame = frames?.[frames.length - 1];
	const fingerprint = [
		event.tags?.['para.feature'] ?? 'unknown',
		event.tags?.['para.operation'] ?? 'unknown',
		exception?.type ?? event.message ?? 'Error',
		topFrame?.filename ?? 'unknown',
		topFrame?.function ?? 'unknown',
	].join('|');
	const now = Date.now();
	const existing = rateLimits.get(fingerprint);
	if (!existing || now - existing.windowStartedAt >= RATE_LIMIT_WINDOW_MS) {
		rateLimits.set(fingerprint, { windowStartedAt: now, sent: 1 });
		return true;
	}
	if (existing.sent >= RATE_LIMIT_MAX_EVENTS) {
		return false;
	}
	existing.sent++;
	return true;
}
