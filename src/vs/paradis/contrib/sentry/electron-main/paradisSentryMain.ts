/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// NOTE: main-process only, and importing this module has a side effect: it wraps
// `protocol.registerSchemesAsPrivileged` (see below). Importing it from a process without Electron's
// `protocol` API (utility/shared process) would throw at import time, not at first call.

import { app, protocol } from 'electron';
import { promises as fsPromises } from 'fs';
import type * as SentryMain from '@sentry/electron/main';
import type { IProductConfiguration } from '../../../../base/common/product.js';
import { ParadisPrivilegedSchemeRecorder } from '../common/paradisPrivilegedSchemes.js';
import { IParadisCrashReportingInputs, isParadisSentryOptedOut, setParadisSentryDisabledEnv } from '../../../../platform/environment/common/paradisSentryOptOut.js';
import { isParadisSentryDevelopmentBuild, isParadisSentryTaggedRelease, PARADIS_SENTRY_CAPTURE_DSN, PARADIS_SENTRY_DESKTOP_DSN, paradisSentryCaptureFile, paradisSentryEnvironment, paradisSentryRelease } from '../common/paradisSentryConfiguration.js';
import { configureParadisSentryIdentityFromOs } from '../node/paradisSentryIdentity.js';
import { paradisSummarizeSentryEnvelope, ParadisSentryLevel } from '../common/paradisSentryEnvelope.js';
import { createParadisGatedTransport, IParadisSentryGateRecord, IParadisSentryTransport, ParadisSentryGate } from '../common/paradisSentryGate.js';
import { configureParadisDiagnosticEventSink, configureParadisDiagnosticReporter, configureParadisDiagnosticTagSetter, configureParadisUsageSpanSender, ParadisDiagnosticSeverity, paradisDedupeFingerprint, paradisSafeErrorExtra, paradisSafeErrorTags, toParadisSentrySafeError } from '../common/paradisSentryDiagnostics.js';
import { paradisPrepareSentryBreadcrumb, paradisPrepareSentryEvent, paradisPrepareSentryTransaction } from '../common/paradisSentryEvent.js';
import { registerParadisProcessGoneDiagnostics } from './paradisProcessGoneDiagnostics.js';
import { paradisKeepSentryMinidump, paradisMoveLocalOnlyCrashpadDumps } from './paradisLocalMinidumpsMain.js';

// src/mainImpl.ts may import only this file from electron-main, so the local-only crash reporter is re-exported here.
export { paradisStartLocalOnlyCrashReporter } from './paradisLocalMinidumpsMain.js';

let sentry: typeof SentryMain | undefined;

/**
 * Whether Sentry runs in this main process, or which condition skipped it. A run without Sentry
 * leaves no minidump and no event, so the run marker (paradisRunMarkerMain.ts) writes this to the
 * main log and keeps it for the next startup's report.
 */
export type ParadisSentryMainState = 'pending' | 'ready' | 'opted-out-argv' | 'opted-out-flag' | 'dev-build' | 'untagged-build' | 'load-failed';

/**
 * The level of `telemetry.telemetryLevel` the gate applies to everything leaving this app. Unknown
 * (envelopes wait) until the main-process contribution reads the setting; see paradisSentryConsentMain.ts.
 */
const sentryGate = new ParadisSentryGate();

/** Applies the user's `telemetry.telemetryLevel`. Takes effect for the next envelope, without a restart. */
export function setParadisSentryLevel(level: ParadisSentryLevel): void {
	sentryGate.setLevel(level);
}

/** Receives each gate decision, for the local "what was sent" record. */
let gateRecordListener: ((record: IParadisSentryGateRecord) => void) | undefined;

export function setParadisSentryGateRecordListener(listener: ((record: IParadisSentryGateRecord) => void) | undefined): void {
	gateRecordListener = listener;
}

let sentryState: ParadisSentryMainState = 'pending';
let sentryLoadErrorCode: string | undefined;
let resolveSentrySettled: () => void = () => { };
const sentrySettled = new Promise<void>(resolve => { resolveSentrySettled = resolve; });

function settleParadisSentryMain(state: ParadisSentryMainState, error?: unknown): void {
	sentryState = state;
	if (error !== undefined) {
		// Only an identifier-shaped code or name: the message can hold a path.
		const candidate = (error as { code?: unknown } | null)?.code ?? (error as { name?: unknown } | null)?.name;
		sentryLoadErrorCode = typeof candidate === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(candidate) ? candidate : undefined;
	}
	resolveSentrySettled();
}

/** The current state, and the error code or name of a failed load when it is identifier-shaped. */
export function paradisSentryMainState(): { readonly state: ParadisSentryMainState; readonly errorCode: string | undefined } {
	return { state: sentryState, errorCode: sentryLoadErrorCode };
}

/** Resolves once the state is no longer `pending`. Never rejects. */
export function whenParadisSentryMainSettled(): Promise<void> {
	return sentrySettled;
}

type ParadisCustomScheme = Parameters<typeof protocol.registerSchemesAsPrivileged>[0][number];

/**
 * Keeps every privileged scheme registration alive, no matter who registers last.
 *
 * `protocol.registerSchemesAsPrivileged()` rebuilds the Chromium command-line switches
 * (`--secure-schemes`, `--cors-schemes`, `--fetch-schemes`, …) from the schemes of whichever call
 * ran last, so a later caller silently strips the privileges an earlier caller registered.
 * `@sentry/electron` registers its own `sentry-ipc` scheme from inside `Sentry.init()`, and because
 * our init is deferred behind a dynamic import (see below) it always runs *after* `src/main.ts` has
 * registered `vscode-file` and `vscode-webview`. The renderer then launched with
 * `--secure-schemes=sentry-ipc` only: the workbench stopped being a secure context, `crypto.subtle`
 * became undefined and every webview failed to mount (paracode-68/69).
 *
 * The wrapper is installed at module evaluation — `src/main.ts` imports this file, and ESM
 * evaluates imports before the importing module's body, so it is in place before the first
 * registration. Every call then re-registers the accumulated set, which also covers registrations
 * made after Sentry's, and does not depend on Sentry's own overwrite-guarding proxy.
 */
const originalRegisterSchemesAsPrivileged = protocol.registerSchemesAsPrivileged;
const privilegedSchemeRecorder = new ParadisPrivilegedSchemeRecorder<ParadisCustomScheme>(
	// `call` is required here: the recorder replaces a method on Electron's `protocol` object.
	schemes => originalRegisterSchemesAsPrivileged.call(protocol, schemes),
);
protocol.registerSchemesAsPrivileged = function paradisRecordingRegisterSchemesAsPrivileged(customSchemes: ParadisCustomScheme[]): void {
	privilegedSchemeRecorder.add(customSchemes);
};

export function initializeParadisSentryMain(product: Pick<IProductConfiguration, 'commit' | 'paradisSentryRelease'>, crashReporting: IParadisCrashReportingInputs, onUnavailable: () => void): void {
	if (sentry) {
		return;
	}

	// クラッシュレポートを切っている（argv.json の enable-crash-reporter: false。telemetryLevel=off は
	// upstream がここへ書き戻す。--disable-crash-reporter）なら送らない。
	// 判定は後から起動する shared process と window にも渡し、どのプロセスも Sentry を起こさない。
	// 起動した後に telemetryLevel を変えたときは、transport の関門（sentryGate）が次の送信から効かせる。
	const optedOut = isParadisSentryOptedOut(crashReporting);
	const captureFile = paradisSentryCaptureFile(process.env);
	// ソースから起動した開発ビルドと、リリースのタグから作っていないビルド（ブランチやワークツリーで作った配布版、
	// 試験のビルド）は送らない。renderer と shared process も同じ判定で止まる（下の環境変数を読む）。
	// 送る内容を手元で確かめる取り込みモード（captureFile）だけは、網に出さないので起動する。
	const skipped: ParadisSentryMainState | undefined = optedOut
		? (crashReporting.enableCrashReporter === false ? 'opted-out-argv' : 'opted-out-flag')
		: captureFile ? undefined
			: isParadisSentryDevelopmentBuild(process.env) ? 'dev-build'
				: !isParadisSentryTaggedRelease(product.paradisSentryRelease) ? 'untagged-build'
					: undefined;
	setParadisSentryDisabledEnv(process.env, skipped !== undefined);
	if (skipped !== undefined) {
		// クラッシュレポーターは Sentry が無かった頃の upstream の扱い（--crash-reporter-directory 等の指定時だけ
		// ローカルに保存）へ戻す。
		settleParadisSentryMain(skipped);
		onUnavailable();
		return;
	}

	// 送る文から、この端末のホームのパス・ユーザー名・ホスト名をそのまま伏せる（paradisSanitizeSentryText）。
	configureParadisSentryIdentityFromOs(process.env);

	// Sentry の準備を待たずに登録する。ここで落ちるのは起動直後が多く、待つとその分を取りこぼす。
	registerParadisProcessGoneDiagnostics();

	// '@sentry/electron/main' MUST be loaded with a dynamic import: the packaged main
	// bundle keeps npm dependencies external (they live in node_modules.asar), and the
	// bundle's own static imports are resolved by Node's default ESM resolver BEFORE any
	// code runs — i.e. before bootstrap-esm registers the node_modules.asar loader hook.
	// A static import therefore crashes packaged builds at link time with
	// ERR_MODULE_NOT_FOUND (this bricked the paracode-68 release). By the time this
	// dynamic import executes, the loader hook is registered and resolves the package
	// from the archive.
	// Sentry.init が通った後（Crashpad はもう起動している）の例外で、もう一度 crashReporter.start を呼ばないための印
	let initialized = false;
	import('@sentry/electron/main').then(Sentry => {
		Sentry.init({
			dsn: captureFile ? PARADIS_SENTRY_CAPTURE_DSN : PARADIS_SENTRY_DESKTOP_DSN,
			// パッケージ版に対する CI のスモークテストは VSCODE_DEV を立てずに送ってくるので、
			// local に分けないと自動テストのクラッシュが実ユーザーと同じ production に混ざる。
			environment: captureFile ? 'local' : paradisSentryEnvironment(process.env),
			release: paradisSentryRelease(app.getVersion(), product.commit, product.paradisSentryRelease),
			dist: `${process.platform}-${process.arch}`,
			sendDefaultPii: false,
			attachScreenshot: false,
			includeLocalVariables: false,
			enableLogs: false,
			// main・renderer・shared process のどこから出る envelope も、網に出る直前にここ（関門）を通る。
			// 外側の offline transport がディスクに残して次の起動で送り直す分も、内側のここを通る。
			transport: Sentry.makeElectronOfflineTransport(transportOptions => createParadisGatedTransport({
				gate: sentryGate,
				// 取り込みモードでは網の transport を作らない。
				network: captureFile ? undefined : Sentry.makeElectronTransport(transportOptions) as unknown as IParadisSentryTransport,
				// 取り込みモードでは、送らなかった（関門で止めた）ものも含めて全部をファイルに書く。
				record: record => {
					gateRecordListener?.(record);
					if (captureFile) {
						void appendParadisSentryCapture(captureFile, record);
					}
				},
			}) as unknown as ReturnType<typeof Sentry.makeElectronTransport>),
			tracesSampler: context => context.name.startsWith('para.') ? 1 : 0,
			// Do not add `sentry-trace` / `baggage` headers to outgoing requests: they would hand our trace id,
			// release and DSN public key to every server Para Code talks to (GitHub, the user's own servers).
			tracePropagationTargets: [],
			beforeBreadcrumb: breadcrumb => paradisPrepareSentryBreadcrumb(breadcrumb),
			// The hint carries the minidump attachment, the only place a native crash names its process
			// before Sentry symbolicates it (see paradisMinidumpModules.ts).
			// 送る前の dump を、この端末のユーザーデータの中にも控える（Sentry は送った後で手元から消すため）
			beforeSend: (event, hint) => {
				paradisKeepSentryMinidump(hint);
				return paradisPrepareSentryEvent(event, 'main', hint);
			},
			beforeSendTransaction: event => paradisPrepareSentryTransaction(event, 'main'),
		});
		initialized = true;
		paradisMoveLocalOnlyCrashpadDumps();

		Sentry.setTags({
			'para.scope': 'unknown',
			'process.type': 'main',
			'device.arch': process.arch,
			'os.name': process.platform,
		});
		configureParadisDiagnosticTagSetter((key, value) => Sentry.setTag(key, value));
		configureParadisDiagnosticReporter((scope, feature, operation, error, safeExtra, severity) => {
			captureParadisMainException(scope, feature, operation, error, safeExtra, severity);
		});
		configureParadisDiagnosticEventSink({
			addBreadcrumb: (category, message, data) => Sentry.addBreadcrumb({ category, message, data, level: 'info' }),
			captureMessage: (feature, operation, tags, context, severity) => {
				// Same capture-hint shape as captureParadisMainException: the tags and the context belong
				// to this one event and never reach the shared scope (see paradisSentryEvent.ts).
				Sentry.captureMessage('Para Code diagnostic: ' + feature + '.' + operation, {
					level: severity,
					tags: {
						...tags,
						'para.scope': 'owned',
						'para.feature': feature,
						'para.operation': operation,
					},
					contexts: { [context.name]: context.data },
				});
			},
		});
		// main には span runner を繋がない（繋ぐと素通しだった既存の span が一斉に届き始める）。集計の記録だけを送る
		configureParadisUsageSpanSender((feature, operation, attributes) => {
			Sentry.startSpan({
				name: `para.${feature}.${operation}`,
				op: `para.${feature}`,
				forceTransaction: true,
				attributes: {
					...attributes,
					'para.scope': 'owned',
					'para.feature': feature,
					'para.operation': operation,
				},
			}, () => { });
		});
		sentry = Sentry;
		settleParadisSentryMain('ready');
	}).catch(error => {
		settleParadisSentryMain('load-failed', error);
		console.error('[Para Code] Failed to initialize Sentry; using the existing crash reporter fallback.', error);
		if (!initialized) {
			onUnavailable();
		}
	});
}

async function appendParadisSentryCapture(file: string, record: IParadisSentryGateRecord): Promise<void> {
	try {
		const envelope = record.decision.envelope ? paradisSummarizeSentryEnvelope(record.decision.envelope) : undefined;
		await fsPromises.appendFile(file, JSON.stringify({ time: record.time, outcome: record.outcome, level: record.level, dropped: record.decision.dropped, envelope }) + '\n');
	} catch (error) {
		console.error('[Para Code] Failed to write the Sentry capture file.', error);
	}
}

/**
 * 数値だけのスナップショットを `para.` トランザクションとして送る（定期ヘルスビーコン用）。
 *
 * 例外ではないので captureException とは経路を分ける。`tracesSampler` が `para.` 始まりを100%
 * 拾い、`beforeSendTransaction`（paradisPrepareSentryTransaction）がサニタイズして通す。
 * measurements は Sentry 側で `avg()` / `p95()` の対象になるため、全ユーザー分の分布が取れる。
 */
export function captureParadisMainMeasurementSnapshot(
	name: string,
	tags: Record<string, string>,
	measurements: Record<string, { readonly value: number; readonly unit: 'byte' | 'ratio' | 'hour' | 'none' }>,
	context: Record<string, unknown>,
): void {
	if (!sentry) {
		return;
	}
	const Sentry = sentry;
	Sentry.withScope(scope => {
		scope.setTags(tags);
		scope.setContext('para.health', context);
		// measurement は**1トランザクション10個まで**で、超えた分は取り込み時に黙って捨てられる。
		// context へ回した分は1イベントを開けば読めるが、`avg()` や「ブラウザ枚数とヒープの関係」の
		// ような**横断集計ができない**（context は Discover の集計対象外）。
		// span attribute は `contexts.trace.data` に載り、spans データセットで
		// `tags[<key>,number]` として集計できる（切替計装で到達実績あり）ので、数値はこちらへも出す。
		// 狙いは「10個枠に入れなかったものを集計可能な場所へ逃がす」こと。ただし context には
		// measurement と同じ量（`process_count` / `uptime_hours`）も入っているので、
		// **一部は意図的に重複する**。丸めが違うだけの同じ指標が2つの名前で並ぶ点に注意。
		const overflowAttributes = new Map<`safe_${string}`, number>();
		for (const [key, value] of Object.entries(context)) {
			if (typeof value !== 'number' || !Number.isFinite(value)) {
				continue;
			}
			// 順位つきの内訳は集計に載せない。1位が main の回と renderer の回が混ざるので
			// `avg(safe_top1_memory)` は別プロセスの平均になり、意味のある数字にならない。
			// 対になる役割名は文字列でここを通らないため、後から解釈することもできない。
			if (/^safe_top\d+_/.test(key)) {
				continue;
			}
			const attributeKey: `safe_${string}` = key.startsWith('safe_') ? key as `safe_${string}` : `safe_${key}`;
			// `foo` と `safe_foo` が同居すると導出後に衝突する。今の context に衝突は無いが、
			// 将来キーが増えたときに黙って1本消えるほうが厄介なので、先勝ちで固定する。
			if (overflowAttributes.has(attributeKey)) {
				continue;
			}
			overflowAttributes.set(attributeKey, value);
		}
		Sentry.startSpan({
			name,
			op: 'para.health',
			attributes: {
				'para.scope': 'owned',
				'para.feature': 'healthBeacon',
				'para.operation': 'snapshot',
				...Object.fromEntries(overflowAttributes),
			},
		}, () => {
			for (const [key, measurement] of Object.entries(measurements)) {
				Sentry.setMeasurement(key, measurement.value, measurement.unit);
			}
		});
	});
}

/**
 * 送信キューを吐き切るまで待つ。終了時の1本は「そのセッションの最終形」で最も価値が高いのに、
 * 待たないとプロセス終了に間に合わず落ちる。
 */
export async function flushParadisMainSentry(timeoutMs: number): Promise<void> {
	if (!sentry) {
		return;
	}
	try {
		await sentry.flush(timeoutMs);
	} catch {
		/* 送れなくても終了は止めない */
	}
}

export function captureParadisMainException(
	scope: 'owned' | 'patched',
	feature: string,
	operation: string,
	error: unknown,
	safeExtra?: Record<string, unknown>,
	severity?: ParadisDiagnosticSeverity,
): string {
	if (!sentry) {
		return '';
	}
	const Sentry = sentry;
	// Same shape as the renderer reporter, for a different sink: in main, an isolation-scope
	// write (the breadcrumb) makes sentry-minidump persist the *merged* scope, including a
	// withScope fork, to its scope_v3 store, and the next startup pins those tags onto any
	// crash dump from the previous run (see stripLeakedScopeFromNativeEvent in
	// paradisSentryEvent.ts). The capture hint attaches the context to this one event only.
	Sentry.addBreadcrumb({ category: `para.${feature}`, message: operation, data: safeExtra });
	const errorTags = paradisSafeErrorTags(error);
	return Sentry.captureException(toParadisSentrySafeError(feature, operation, error), {
		tags: {
			'para.scope': scope,
			'para.feature': feature,
			'para.operation': operation,
			...errorTags,
		},
		// Only for the SDK's Dedupe, which runs before beforeSend (see paradisDedupeFingerprint).
		fingerprint: paradisDedupeFingerprint(errorTags),
		// The error itself is dropped (toParadisSentrySafeError); these content-free facts about it
		// are what is left to diagnose with. The caller's own extras win on a key clash.
		extra: { ...paradisSafeErrorExtra(error), ...safeExtra },
		...(severity ? { level: severity } : {}),
	});
}
