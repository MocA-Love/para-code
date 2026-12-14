/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisRedactSecretsWithMarker } from '../../../common/paradisSecretRedaction.js';
import { isRecord } from '../../../common/paradisGuards.js';

export type ParadisSentryScope = 'owned' | 'patched' | 'unknown';

export interface IParadisSentryFrame {
	filename?: string;
	abs_path?: string;
	function?: string;
	module?: string;
	vars?: unknown;
	pre_context?: unknown;
	context_line?: unknown;
	post_context?: unknown;
	/** Minidump frames name their module here instead of `filename` (an absolute binary path). */
	package?: string;
}

export interface IParadisSentryEvent {
	platform?: string;
	/**
	 * Sentry groups by this when present, instead of its own stacktrace-based default grouping.
	 * {@link paradisSentryFingerprint} computes a value shaped for this field — see
	 * `paradisPrepareSentryEvent`, the only place that actually assigns it.
	 */
	fingerprint?: string[];
	message?: string;
	logentry?: {
		message?: string;
		params?: unknown[];
	};
	user?: unknown;
	request?: unknown;
	server_name?: string;
	transaction?: string;
	tags?: Record<string, unknown>;
	extra?: Record<string, unknown>;
	contexts?: Record<string, Record<string, unknown> | undefined>;
	breadcrumbs?: Array<{
		category?: string;
		message?: string;
		data?: Record<string, unknown>;
	}>;
	exception?: {
		values?: Array<{
			type?: string;
			value?: string;
			module?: string;
			mechanism?: {
				type?: string;
				handled?: boolean;
			};
			stacktrace?: {
				frames?: IParadisSentryFrame[];
			};
		}>;
	};
	stacktrace?: {
		frames?: IParadisSentryFrame[];
	};
	/** Child spans of a transaction event. */
	spans?: Array<{
		op?: string;
		description?: string;
		data?: Record<string, unknown>;
	}>;
	threads?: {
		values: Array<{
			name?: string;
			stacktrace?: {
				frames?: IParadisSentryFrame[];
			};
		}>;
	};
	debug_meta?: {
		images?: Array<{
			type?: string;
			code_file?: string | null;
			debug_file?: string | null;
		}>;
	};
}

export interface IParadisSentryRateLimitResult {
	readonly allowed: boolean;
	readonly suppressed: number;
}

interface IParadisSentryRateLimitEntry {
	windowStartedAt: number;
	sent: number;
	suppressed: number;
}

const PARADIS_SENTRY_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1_000;
const PARADIS_SENTRY_RATE_LIMIT_MAX_EVENTS = 3;
/**
 * Fingerprints remembered per process. The message hash in fingerprints of frame-less errors makes
 * the key space open-ended, so the least recently used entries are forgotten past this.
 */
const PARADIS_SENTRY_RATE_LIMIT_MAX_ENTRIES = 500;
const PARADIS_SENTRY_MAX_TEXT_LENGTH = 2_000;
/** 伏せる前に切るときの余白。境目にかかった値を切る前の形で伏せられる長さにする。 */
const PARADIS_SENTRY_REDACTION_MARGIN = 1_024;

/**
 * Extra/breadcrumb payload keys that carry no user content and may be sent as-is. Everything else
 * is dropped. Callers can also prefix a key with `safe_` to opt in without editing this list.
 */
export function isParadisSafeExtraKey(key: string): boolean {
	return safeExtraKeys.has(key) || key.startsWith('safe_');
}

const safeExtraKeys = new Set([
	'attempt',
	'close_code',
	'duration_ms',
	'exit_code',
	'failure_code',
	'phase',
	'process_type',
	'reconnect_count',
	'safe_count',
	'shell_kind',
	'signal',
	'suppressed_count',
	'transport',
]);

/** Debug image types produced by native crash reporting, per platform. */
const nativeDebugImageTypes = new Set(['macho', 'pe', 'pe_dotnet', 'elf']);

const safeContextKeys = new Set(['app', 'device', 'electron', 'gpu', 'os', 'runtime', 'trace']);
const unsafeObjectKeys = /(?:authorization|cookie|credential|cwd|dsn|environment|env|header|password|passwd|path|prompt|secret|session|terminal|token)/i;

/**
 * Context payload keys that survive sanitization.
 *
 * `extra` は allow-list（{@link isParadisSafeExtraKey}）だが、context はSDKや他所が入れる
 * 未知のキーも通す必要があるので否定リストで濾している。**この非対称が実害を出していた**:
 * span attribute の実際の置き場は `contexts.trace.data` なので、自前の計装が付けた
 * `safe_terminal_editors` は `terminal` に一致して黙って捨てられていた（`safe_path_*` /
 * `safe_session_*` / `safe_env_*` なども同様）。`safe_` は「呼び出し側がユーザー内容を
 * 含まないと明示した」印なので、extra と同じくここでも尊重する。値は呼び出し側の宣言に
 * 関係なく {@link paradisSanitizeSentryText} を通るので、誤って載せた文字列も素通りはしない。
 */
function isParadisSafeContextKey(key: string): boolean {
	return key.startsWith('safe_') || !unsafeObjectKeys.test(key);
}

/**
 * Limits one normalized error to three events per process and ten-minute window.
 */
export class ParadisSentryRateLimiter {
	private readonly entries = new Map<string, IParadisSentryRateLimitEntry>();

	constructor(private readonly now: () => number = Date.now, private readonly maxEntries: number = PARADIS_SENTRY_RATE_LIMIT_MAX_ENTRIES) { }

	consume(fingerprint: string): IParadisSentryRateLimitResult {
		const currentTime = this.now();
		const existing = this.entries.get(fingerprint);
		// Re-insert so the map's insertion order doubles as recency order.
		this.entries.delete(fingerprint);
		if (!existing || currentTime - existing.windowStartedAt >= PARADIS_SENTRY_RATE_LIMIT_WINDOW_MS) {
			const suppressed = existing?.suppressed ?? 0;
			this.entries.set(fingerprint, { windowStartedAt: currentTime, sent: 1, suppressed: 0 });
			this.evictLeastRecentlyUsed();
			return { allowed: true, suppressed };
		}
		this.entries.set(fingerprint, existing);

		if (existing.sent < PARADIS_SENTRY_RATE_LIMIT_MAX_EVENTS) {
			existing.sent++;
			return { allowed: true, suppressed: 0 };
		}

		existing.suppressed++;
		return { allowed: false, suppressed: existing.suppressed };
	}

	private evictLeastRecentlyUsed(): void {
		for (const key of this.entries.keys()) {
			if (this.entries.size <= this.maxEntries) {
				return;
			}
			this.entries.delete(key);
		}
	}
}

/**
 * Removes credentials and local identity from text while retaining error semantics.
 *
 * 秘密の形（トークン・`KEY=値`・Bearer / Basic・URL の認証情報など）は通知と同じ規則（`paradisRedactSecretsWithMarker`）で伏せる。
 * 身元の情報（メールアドレス・ホームのパス・WSL のパス・ホームの外のパス・SSH の接続先）はここだけで伏せる。
 * ファイル名・行番号・`out/vs/...` から先のモジュールの位置は、調べるのに要るので残す。
 */
export function paradisSanitizeSentryText(value: string): string {
	// 余白を付けて先に切ってから伏せ、伏せた後に 2,000 字へ切る。送るのは先頭の 2,000 字だけなので、それより後ろを読む
	// 理由が無い。余白を付けるのは、2,000 字の境目にかかったメールやトークン（`alice@exa…`）を、切る前の形で伏せるため。
	// 余白の境目に残ったトークンの断片は、末尾の `…` を手がかりに共有の規則が伏せる。
	const head = value.length <= PARADIS_SENTRY_MAX_TEXT_LENGTH + PARADIS_SENTRY_REDACTION_MARGIN ? value : `${value.slice(0, PARADIS_SENTRY_MAX_TEXT_LENGTH + PARADIS_SENTRY_REDACTION_MARGIN)}…`;
	const redacted = paradisRedactSecretsWithMarker(paradisRedactIdentityLiterals(head)
		// URL は先にスキームとホストだけにする（パス・検索部分・`#` 以降・認証情報を落とす）。後のメールの規則が `user@host` を拾わないように
		.replace(/\b(?:https?|wss?):\/\/[^\s'"`<>]+/gi, rawUrl => paradisSanitizeUrl(rawUrl))
		// ファイル転送で SSH 直接開いたホストの URI は、ホスト名とパスごと伏せる
		.replace(/\bparadis-sftp:\/\/[^\s'"]+/gi, 'paradis-sftp://[Filtered]'), '[Filtered]')
		.replace(/\b(Bearer)\s+(?!(?:authentication|authorization|auth|realm|scheme|tokens?|header|credentials?|access|login|is|was|failed|error|required)\b(?![-._~+/=]))[A-Za-z0-9._~+/=-]+/gi, '$1 [Filtered]')
		.replace(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|DSN)[A-Z0-9_]*)\s*=\s*[^\s,;]+/g, '$1=[Filtered]')
		.replace(/\b(token|secret|password|passwd|api[_-]?key|authorization)\s*=\s*[^\s,;&#]+/gi, '$1=[Filtered]')
		// SSH の接続先（`vscode-remote://ssh-remote+<host>/...`、`%2B` は URI に符号化された `+`）と、コンテナの接続先
		// （`dev-container+<hex>`・`attached-container+<hex>`。hex を戻すと `{"hostPath":"/Users/<名前>"}` が読める）
		.replace(/\b(ssh-remote|dev-container|attached-container)(\+|%2B)[^\s/\\'"`,;()[\]]+/gi, '$1$2[host]')
		// WSL のパス（`\\wsl.localhost\<distro>\home\<user>`、JSON に書かれて二重になった区切り、`\` を `/` に直したもの）
		.replace(/(?:\\{2,}|\/{2})wsl(?:\$|\.localhost)(?:\\+|\/)[^\\/\s'"]+(?:\\+|\/)home(?:\\+|\/)[^\\/\s'"]+/gi, '~')
		// Windows のホーム（`C:\Users\<user>`、二重の区切りと `/` の区切りも）
		.replace(/(?<![A-Za-z0-9+.-])[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)[^\\/\s'"]+/gi, '~')
		.replace(/\\+(?:Users|home)\\+[^\\/\s'"]+/gi, '~')
		.replace(/\/Users\/[^/\\\s]+/g, '~')
		.replace(/\/home\/[^/\\\s]+/g, '~')
		// ホームの外のパス（外付けディスク・マウント先・C: 以外のドライブ）は、ファイル名か `out/vs/...` から先だけ残す
		// 引用符で囲まれたもの（Node の ENOENT などの形）は、空白を含むフォルダ名（`/Volumes/My Passport/...`）ごと縮める
		.replace(/(['"])((?:\/(?:Volumes|mnt|media|run\/media)\/|[A-Za-z]:(?:\\+|\/)(?!(?:Windows|Program Files|Program Files \(x86\)|ProgramData)(?:\\|\/)))[^'"\n]{0,1024})\1/gi, (_match, quote: string, path: string) => `${quote}${paradisShortenOutsideHomePath(path)}${quote}`)
		.replace(/(?<![\w.~-])\/(?:Volumes|mnt|media|run\/media)\/[^\s'"`()<>,;]+/g, paradisShortenOutsideHomePath)
		.replace(/(?<![A-Za-z0-9+.\\-])[A-Za-z]:(?:\\+|\/)(?!(?:Windows|Program Files|Program Files \(x86\)|ProgramData)(?:\\|\/))[^\s'"`()<>,;|*?]+/gi, paradisShortenOutsideHomePath)
		// scp 形式の Git の宛先（`git@github.com:owner/repo.git`）は、宛先とリポジトリの名前をまとめて伏せる
		.replace(/(?<![\w./-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9.-]{0,252}:(?!\d+\b)[^\s'"`,;()<>]+/g, '[email]:[repo]')
		// メールアドレス（`git@github.com` のような SSH の宛先も、接続先の名前として同じに伏せる）
		.replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g, '[email]')
		// ドメインの無い `user@host`（`ssh alice@devbox`）。`@scope/pkg@1.2.3` のような npm の版は `/` の後か数字なので残る
		.replace(/(?<![\w./@-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{0,62}\b(?![./@])/g, '[email]')
		// IP アドレス（ループバックは残す）
		.replace(/(?<![\w.@])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.])/g, ip => paradisIsLoopbackAddress(ip) ? ip : '[ip]')
		.replace(/(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g, candidate => paradisIsRedactableIpv6(candidate) ? '[ip]' : candidate);
	return redacted.length <= PARADIS_SENTRY_MAX_TEXT_LENGTH ? redacted : `${redacted.slice(0, PARADIS_SENTRY_MAX_TEXT_LENGTH)}…`;
}

/**
 * この端末のホームのパス・ユーザー名・ホスト名。形の規則（`/Users/<名前>` など）で拾えないもの
 * （`/Volumes/<名前>` の下のホーム、メッセージに単独で出るユーザー名、`<名前>のMacBook-Pro.local`）を、
 * 値そのもので伏せる。main と shared process が起動時に {@link configureParadisSentryIdentityLiterals} で入れる。
 */
interface IParadisSentryIdentityLiterals {
	readonly homes: readonly RegExp[];
	readonly hosts: readonly RegExp[];
	readonly users: readonly RegExp[];
}

let identityLiterals: IParadisSentryIdentityLiterals = { homes: [], hosts: [], users: [] };

/** 伏せる値として扱う最短の長さ。1〜2 字の名前は、ふつうの語の一部まで消してしまう。 */
const PARADIS_IDENTITY_LITERAL_MIN_LENGTH = 3;

function escapeRegExpLiteral(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Registers this machine's home directory, user name and host name, so {@link paradisSanitizeSentryText}
 * redacts them wherever they appear: the home becomes `~`, the names `[user]` / `[host]`. Values shorter
 * than three characters are ignored (they would clobber ordinary words). Calling it again replaces the set.
 */
export function configureParadisSentryIdentityLiterals(values: { readonly homes?: readonly (string | undefined)[]; readonly userNames?: readonly (string | undefined)[]; readonly hostNames?: readonly (string | undefined)[] }): void {
	const clean = (list: readonly (string | undefined)[] | undefined) => [...new Set((list ?? []).map(value => value?.trim()).filter((value): value is string => !!value && value.length >= PARADIS_IDENTITY_LITERAL_MIN_LENGTH))]
		// 長いものから当てる（`alice` より先に `alice-dev` を伏せる）
		.sort((a, b) => b.length - a.length);
	const wordPattern = (name: string) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExpLiteral(name)}(?![A-Za-z0-9])`, 'gi');
	identityLiterals = {
		// `/` と `\` のどちらの区切りで書かれても（JSON の中で二重になっても）当たる形にする
		homes: clean(values.homes)
			.map(home => home.replace(/[\\/]+$/, ''))
			.filter(home => /[\\/]/.test(home))
			.map(home => new RegExp(home.split(/[\\/]+/).map(escapeRegExpLiteral).join('(?:\\\\+|/)'), 'gi')),
		hosts: clean((values.hostNames ?? []).flatMap(host => host ? [host, host.replace(/\.local$/i, '')] : [])).map(wordPattern),
		users: clean(values.userNames).map(wordPattern),
	};
}

function paradisRedactIdentityLiterals(value: string): string {
	let result = value;
	for (const pattern of identityLiterals.homes) {
		result = result.replace(pattern, '~');
	}
	for (const pattern of identityLiterals.hosts) {
		result = result.replace(pattern, '[host]');
	}
	for (const pattern of identityLiterals.users) {
		result = result.replace(pattern, '[user]');
	}
	return result;
}

function paradisIsLoopbackAddress(ip: string): boolean {
	return ip.startsWith('127.') || ip === '0.0.0.0';
}

/**
 * Whether a colon-separated candidate is an IPv6 address worth redacting. Requiring `::` or all eight
 * groups keeps times (`12:34:56`) and `file:line:column` positions; the loopback `::1` stays.
 */
function paradisIsRedactableIpv6(candidate: string): boolean {
	if (candidate === '::' || candidate === '::1') {
		return false;
	}
	if (!/[0-9A-Fa-f]/.test(candidate)) {
		return false;
	}
	return candidate.includes('::') || candidate.split(':').length === 8;
}

/** ホームの外のパスを、`out/vs/...`・`src/vs/...`・`node_modules/...` から先か、ファイル名だけにする。 */
function paradisShortenOutsideHomePath(path: string): string {
	const segments = path.split(/[\\/]+/);
	for (let index = 0; index < segments.length - 1; index++) {
		const segment = segments[index];
		if (segment === 'node_modules' || ((segment === 'out' || segment === 'src') && segments[index + 1] === 'vs')) {
			return `[path]/${segments.slice(index).join('/')}`;
		}
	}
	return `[path]/${segments[segments.length - 1]}`;
}

/**
 * Produces the stable key used both for client-side duplicate suppression and, via
 * `paradisPrepareSentryEvent`, as the Sentry issue-grouping fingerprint itself.
 *
 * Sentry's own default grouping only looks at the exception type and stacktrace. Two of our
 * `reportParadisDiagnosticError` call sites throw `new Error(...)` from the same line for
 * semantically different failures (e.g. every child-process-gone reason, or every webview
 * service-worker signal) — the default grouping folds all of them into one issue. Scope/feature/
 * operation catch what the stacktrace alone cannot distinguish.
 */
export function paradisSentryFingerprint(event: IParadisSentryEvent): string {
	const exception = event.exception?.values?.[0];
	const frames = exception?.stacktrace?.frames;
	const topFrame = paradisFingerprintFrame(event, frames);
	// Explicit reports replace the exception type with a fixed label, so the original error's
	// name travels as a tag; without it every unhandled error shared one issue. Appended only
	// when present so automatic captures and native crashes keep their existing issue history.
	const errorName = event.tags?.['para.error_name'];
	// Only for an event with no own frame (none at all, or only the kept Node / dependency frames):
	// there the rest of the key says little, so errors from unrelated places (a Node error relayed over
	// IPC, code outside `out/vs`) landed in one issue. Events with an own frame keep their existing key.
	// A minified bare name says nothing about which function threw (the bundle is one file, so the
	// filename does not tell them apart either), so there the message hash joins the key as well.
	const functionName = topFrame?.function !== undefined ? paradisStableFunctionName(topFrame.function) : 'unknown';
	// So does a method name that many classes share (`dispose`, `layout`): the class name is dropped
	// from the key, so without the hash those methods of unrelated classes shared one issue.
	const messageHash = topFrame === undefined || isParadisForeignKeptFrame(topFrame) || functionName === 'minified' || paradisCommonMethodNames.has(functionName) ? event.tags?.['para.error_message_hash'] : undefined;
	// Errors relayed from the extension host (`para.origin`) get their own issues, apart from the
	// workbench's own errors that happen to leave the same frames behind.
	const origin = event.tags?.['para.origin'];
	// A key the reporter computed from what the frames cannot tell apart (`markParadisErrorGroupKey`).
	const groupKey = event.tags?.['para.group_key'];
	return [
		event.tags?.['para.scope'] ?? 'unknown',
		event.tags?.['para.feature'] ?? 'unknown',
		event.tags?.['para.operation'] ?? 'unknown',
		exception?.type ?? event.message ?? event.debug_meta?.images?.[0]?.code_file ?? 'Error',
		topFrame?.filename !== undefined ? paradisStableFrameFilename(topFrame.filename) : 'unknown',
		functionName,
		...(errorName !== undefined ? [errorName] : []),
		...(messageHash !== undefined ? [messageHash] : []),
		...(origin !== undefined ? [origin] : []),
		...(groupKey !== undefined ? [groupKey] : []),
	].map(value => paradisSanitizeSentryText(String(value))).join('|');
}

/**
 * Method names that many unrelated classes define. The key keeps only the method name, so for these
 * the message hash joins the key to tell the classes apart.
 */
const paradisCommonMethodNames = new Set(['dispose', 'layout', 'render', 'fire', 'update', 'refresh', 'run', 'focus', 'show', 'hide', 'get', 'set']);

/**
 * A bare function name this short is the minifier's (`L`, `xe`, `r4e`), renamed on every build.
 * A real function this short (`run`) only loses its name from the key; its file and operation stay.
 */
const minifiedFunctionName = /^[A-Za-z_$][\w$]{0,2}$/;

/**
 * The part of a frame's function name that survives a release. The key is built in the client,
 * before Sentry maps the frames back to the sources, so it sees the bundle's names: the minifier
 * renames classes and top-level functions on every build (`TT._reportToolResultError` in one
 * release, `S0._reportToolResultError` in the next), and every report became a new issue in every
 * release. Only the method name after the last `.` is kept, and a minified bare name becomes
 * `minified`.
 */
function paradisStableFunctionName(name: string): string {
	const dot = name.lastIndexOf('.');
	if (dot !== -1) {
		return name.slice(dot + 1) || name;
	}
	return minifiedFunctionName.test(name) ? 'minified' : name;
}

/**
 * The frame's file without the parts that change with every release: the SSH server's install folder
 * is named after the build's commit (`~/.para-code-server/bin/<commit>/out/...`).
 */
function paradisStableFrameFilename(filename: string): string {
	return filename.replace(/\/bin\/[0-9a-f]{40}\//g, '/bin/<commit>/');
}

/**
 * Node's own frames and the shipped dependencies that `toParadisSentrySafeError` keeps since 2026-09.
 * They are not where our code went wrong, and letting them become the innermost frame would re-key
 * every existing explicit report whose stack now also carries them.
 */
function isParadisForeignKeptFrame(frame: IParadisSentryFrame): boolean {
	const filename = frame.filename ?? frame.abs_path ?? '';
	return filename.startsWith('node:') || filename.startsWith('app:///node_modules/');
}

/**
 * The frame the fingerprint is keyed on: the innermost one, except that an explicit report (it has
 * `para.error_name`) prefers its innermost own frame over the foreign frames above. Automatic
 * captures are left alone so their keys do not change.
 */
function paradisFingerprintFrame(event: IParadisSentryEvent, frames: IParadisSentryFrame[] | undefined): IParadisSentryFrame | undefined {
	if (!frames?.length) {
		return undefined;
	}
	if (event.tags?.['para.error_name'] !== undefined) {
		for (let index = frames.length - 1; index >= 0; index--) {
			if (!isParadisForeignKeptFrame(frames[index])) {
				return frames[index];
			}
		}
	}
	return frames[frames.length - 1];
}

/**
 * Exception types VS Code uses for its cancellation sentinel (`CancellationError` / `canceled()`).
 */
const paradisCancellationTypes = new Set(['Canceled', 'CancellationError']);

/**
 * Whether the SDK captured this exception on its own rather than our code reporting it.
 *
 * `para.scope` cannot be used for this. The tag is set on the current scope, and a `withScope()`
 * block leaks it onto unrelated async work started inside it: of the 30 cancellation events observed
 * in the field, three carried `para.scope: 'owned'` and `para.feature: 'file-viewers'` from a
 * concurrent explicit report they had nothing to do with. The mechanism is attached by whoever
 * captured the event, so it stays truthful.
 */
function paradisIsAutomaticCapture(mechanism: { type?: string; handled?: boolean } | undefined): boolean {
	if (mechanism === undefined) {
		return false;
	}
	return mechanism.handled === false || mechanism.type?.startsWith('auto.') === true;
}

/**
 * Cancellation is control flow, not a failure.
 *
 * Tearing a window down rejects every in-flight request with this sentinel, and the rejections land
 * on `onunhandledrejection`. Nothing is broken and the user sees nothing, yet these were the single
 * largest issue group in the project (about 40 events in two weeks) — enough to bury real failures.
 *
 * Only automatic captures are dropped, so an explicit report always survives.
 */
export function paradisIsCancellationEvent(event: IParadisSentryEvent): boolean {
	return event.exception?.values?.some(value =>
		value.type !== undefined
		&& paradisCancellationTypes.has(value.type)
		&& paradisIsAutomaticCapture(value.mechanism)) === true;
}

/**
 * Module paths that identify a native crash as coming from a process we own.
 *
 * Kept deliberately loose so it holds on every platform and in development builds: the packaged app
 * lives under `Para Code.app` / `Para Code.exe` / `para-code`, and its always-loaded framework and
 * dev-build binary are named `Electron`. The Codex app-server is a child process we spawn, and its
 * crashes explain our own `endpoint-not-ready` reports, so it counts as ours too.
 */
const paradisOwnNativeModulePatterns: readonly RegExp[] = [/para[ _-]?code/i, /electron/i, /@openai\/codex/i];
/**
 * The Codex CLI installed some other way (Homebrew cask, a standalone download: `.../codex`,
 * `codex-aarch64-apple-darwin`, `codex.exe`). Its app-server is still a child we spawn. Checked only
 * against the crashed executable, never against every loaded module, where it would be too loose.
 */
const paradisOwnExecutableName = /(?:^|[\\/])codex(?:-[\w.-]+)?(?:\.exe)?$/i;

/** Collects every module path a native event names, ignoring the SDK's JavaScript sourcemap image. */
function paradisNativeModulePaths(event: IParadisSentryEvent): string[] {
	const paths: string[] = [];
	const addFrames = (frames: IParadisSentryFrame[] | undefined) => {
		for (const frame of frames ?? []) {
			const path = frame.package ?? frame.filename ?? frame.abs_path;
			if (path) {
				paths.push(path);
			}
		}
	};
	for (const value of event.exception?.values ?? []) {
		addFrames(value.stacktrace?.frames);
	}
	for (const thread of event.threads?.values ?? []) {
		addFrames(thread.stacktrace?.frames);
	}
	for (const image of event.debug_meta?.images ?? []) {
		if ((image.type === undefined || nativeDebugImageTypes.has(image.type)) && image.code_file) {
			paths.push(image.code_file);
		}
	}
	return paths;
}

/**
 * Whether a native crash belongs to a process that merely inherited our crash handler.
 *
 * On macOS the crashpad handler is installed as a Mach exception handler, which every child process
 * inherits — so anything the user starts from the integrated terminal reports its crashes as ours.
 * A Homebrew `ffplay` failing to load a dylib produced nine "Para Code crashes" this way, complete
 * with the user's own paths.
 *
 * `executablePath` is the crashed process's executable as read from the attached minidump
 * (`paradisMinidumpExecutablePath`). It is the only reliable input for minidumps: the SDK sends them
 * as an empty event and Sentry builds the frames and images server-side, so without it every
 * minidump fell through to the fail-open branch below (27 foreign crashes in 30 days, 2026-09).
 * When known, it decides alone — the executable is what identifies the process.
 *
 * Fails open: an event that names no module at all (renderer OOM, for instance) is kept, because
 * losing a real crash costs far more than keeping a foreign one.
 */
export function paradisIsForeignNativeCrash(event: IParadisSentryEvent, executablePath?: string): boolean {
	if (executablePath) {
		return !paradisOwnNativeModulePatterns.some(pattern => pattern.test(executablePath))
			&& !paradisOwnExecutableName.test(executablePath);
	}
	const paths = paradisNativeModulePaths(event);
	if (paths.length === 0) {
		return false;
	}
	return !paths.some(path => paradisOwnNativeModulePatterns.some(pattern => pattern.test(path)));
}

/**
 * Keeps explicitly classified patched code and automatic errors whose stack enters fork-owned
 * source. Upstream-only VS Code errors are deliberately not sent to the Para Code project.
 */
export function paradisClassifySentryEvent(event: IParadisSentryEvent, nativeExecutablePath?: string): ParadisSentryScope | undefined {
	const explicitScope = event.tags?.['para.scope'];
	if (explicitScope === 'owned' || explicitScope === 'patched') {
		return explicitScope;
	}

	const hasOwnedFrame = event.exception?.values?.some(value => value.stacktrace?.frames?.some(frame => {
		const filename = (frame.filename ?? frame.abs_path)?.replace(/\\/g, '/').toLowerCase();
		return filename?.includes('/vs/paradis/') === true;
	})) === true;
	if (hasOwnedFrame) {
		return 'owned';
	}

	// Native crashes (minidumps, renderer OOM) cannot be attributed to an individual TypeScript
	// module, so they are kept as 'unknown' rather than dropped. The Electron SDK marks them on the
	// event itself; `debug_meta` cannot be used for this, because the SDK attaches a `sourcemap`
	// debug image to *every* JavaScript event — accepting any image at all let the whole upstream
	// error stream through, which is exactly what happened until paracode-70.
	if (event.platform === 'native' || event.tags?.['event.environment'] === 'native') {
		return paradisIsForeignNativeCrash(event, nativeExecutablePath) ? undefined : 'unknown';
	}

	// Debug images are only consulted as an allow-list, for events shaped by something other than
	// the JS SDK. Anything unrecognised is treated as JavaScript and dropped.
	const hasNativeImage = event.debug_meta?.images?.some(
		image => image.type === undefined || nativeDebugImageTypes.has(image.type)) === true;
	if (!hasNativeImage) {
		return undefined;
	}
	return paradisIsForeignNativeCrash(event, nativeExecutablePath) ? undefined : 'unknown';
}

/**
 * Top-level event fields that leave the client. Everything else an SDK or integration adds (`user`,
 * `request`, `server_name`, `modules`, `_meta`, fields of a future SDK version) is dropped, so a new
 * field cannot reach Sentry without being listed here. `sdkProcessingMetadata` never leaves the
 * client (the SDK strips it when it builds the envelope) but feeds the envelope header.
 */
const paradisEventFieldAllowList = new Set([
	'event_id', 'timestamp', 'start_timestamp', 'level', 'platform', 'logger', 'release', 'dist', 'environment',
	'sdk', 'type', 'fingerprint', 'message', 'logentry', 'transaction', 'transaction_info', 'tags', 'extra',
	'contexts', 'breadcrumbs', 'exception', 'threads', 'stacktrace', 'debug_meta', 'spans', 'measurements',
	'sdkProcessingMetadata',
]);

/** Span attribute keys kept in `contexts.trace.data` and in `spans[].data`: our own, and the SDK's bookkeeping. */
function isParadisSafeSpanDataKey(key: string): boolean {
	return key.startsWith('safe_') || key.startsWith('para.') || key.startsWith('sentry.');
}

/**
 * Applies the same privacy boundary to automatic and explicitly captured events.
 */
export function paradisSanitizeSentryEvent<T extends IParadisSentryEvent>(event: T): T {
	const exception = event.exception ? {
		...event.exception,
		values: event.exception.values?.map(value => paradisSanitizeExceptionValue(value)),
	} : event.exception;

	const debugMeta = event.debug_meta ? {
		...event.debug_meta,
		images: event.debug_meta.images?.map(image => ({
			...image,
			code_file: image.code_file ? paradisNormalizeSentryFramePath(image.code_file) : image.code_file,
			debug_file: image.debug_file ? paradisNormalizeSentryFramePath(image.debug_file) : image.debug_file,
		})),
	} : event.debug_meta;
	const threads = event.threads ? {
		...event.threads,
		values: event.threads.values.map(thread => ({
			...thread,
			// A thread's name can be a worker's name chosen at runtime.
			name: typeof thread.name === 'string' ? paradisSanitizeSentryText(thread.name) : thread.name,
			stacktrace: paradisSanitizeStacktrace(thread.stacktrace),
		})),
	} : event.threads;

	const sanitized: Record<string, unknown> = {
		...Object.fromEntries(Object.entries(event).filter(([key]) => paradisEventFieldAllowList.has(key))),
		message: event.message ? paradisSanitizeSentryText(event.message) : event.message,
		logentry: event.logentry ? {
			message: event.logentry.message ? paradisSanitizeSentryText(event.logentry.message) : event.logentry.message,
		} : event.logentry,
		transaction: event.transaction ? paradisSanitizeSentryText(event.transaction) : event.transaction,
		// Tag keys are sanitized as well: a key is free text too (`para.` keys are fixed words).
		tags: event.tags ? Object.fromEntries(Object.entries(event.tags).map(([key, value]) => [
			paradisSanitizeSentryText(key),
			value === undefined ? value : paradisSanitizeSentryText(String(value)),
		])) : event.tags,
		extra: event.extra ? paradisSanitizeRecord(event.extra, isParadisSafeExtraKey) : event.extra,
		// `para.` で始まる自前の context は残す。allow-list だけだと、まとまった診断情報
		// （リレー接続の状態一式など）を送る手段が extra の平坦なキーしか無くなる。
		// 値は既存の contexts と同じく unsafeObjectKeys の否定リストで濾す。
		// `trace` の `data`（span の属性）だけは allow-list にする。自動計装の span は URL や DB の文を属性に載せる。
		contexts: event.contexts ? Object.fromEntries(Object.entries(event.contexts)
			.filter(([key]) => safeContextKeys.has(key) || key.startsWith('para.'))
			.map(([key, value]) => [key, value ? paradisSanitizeContext(key, value) : value])) : event.contexts,
		breadcrumbs: event.breadcrumbs?.filter(breadcrumb => breadcrumb.category?.startsWith('para.')).map(breadcrumb => ({
			...breadcrumb,
			message: breadcrumb.message ? paradisSanitizeSentryText(breadcrumb.message) : breadcrumb.message,
			data: breadcrumb.data ? paradisSanitizeRecord(breadcrumb.data, isParadisSafeExtraKey) : breadcrumb.data,
		})),
		exception,
		threads,
		stacktrace: paradisSanitizeStacktrace(event.stacktrace),
		debug_meta: debugMeta,
		// Child spans of a `para.` transaction: only our own spans. The SDK's automatic spans (`http.client`,
		// `db`, `ui`) describe requests by URL and are not needed for anything we measure.
		spans: event.spans?.filter(span => typeof span.op === 'string' && span.op.startsWith('para.')).map(span => ({
			...span,
			description: typeof span.description === 'string' ? paradisSanitizeSentryText(span.description) : span.description,
			data: span.data ? paradisSanitizeRecord(span.data, isParadisSafeSpanDataKey) : span.data,
		})),
	};
	return withoutUndefinedFields(sanitized) as T;
}

function paradisSanitizeContext(key: string, value: Record<string, unknown>): Record<string, unknown> {
	const sanitized = paradisSanitizeRecord(value, isParadisSafeContextKey);
	if (key === 'device') {
		// The device's own name (`<name>'s iPhone`, a computer name) names its owner.
		delete sanitized.name;
	}
	if (key === 'trace' && isRecord(value.data)) {
		sanitized.data = paradisSanitizeRecord(value.data, isParadisSafeSpanDataKey);
	}
	return sanitized;
}

type IParadisSentryExceptionValue = NonNullable<NonNullable<IParadisSentryEvent['exception']>['values']>[number];

function paradisSanitizeExceptionValue(value: IParadisSentryExceptionValue): IParadisSentryExceptionValue {
	const { module: _module, ...rest } = value;
	return withoutUndefinedFields({
		...rest,
		type: value.type ? paradisSanitizeSentryText(value.type) : value.type,
		value: value.value ? paradisSanitizeSentryText(value.value) : value.value,
		// `mechanism.data` carries handler details (the function name of an event listener, a URL for
		// some browser mechanisms); only the fields that classify the capture are kept.
		mechanism: value.mechanism ? Object.fromEntries(Object.entries(value.mechanism).filter(([key]) => paradisMechanismFields.has(key))) : value.mechanism,
		stacktrace: paradisSanitizeStacktrace(value.stacktrace),
	});
}

/** Leaves out the fields set to `undefined`, so a dropped field is absent rather than present and empty. */
function withoutUndefinedFields<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

const paradisMechanismFields = new Set(['type', 'handled', 'synthetic', 'source', 'exception_id', 'parent_id', 'is_exception_group', 'meta']);

function paradisSanitizeStacktrace<S extends { frames?: IParadisSentryFrame[] }>(stacktrace: S | undefined): S | undefined {
	return stacktrace ? { ...stacktrace, frames: stacktrace.frames?.map(frame => paradisSanitizeFrame(frame)) } : stacktrace;
}

/**
 * One stack frame. Local variables (`vars`) are always dropped. A frame outside the app's own files
 * (a user's file, an extension) loses its source lines and its `module` name, which the SDK derives
 * from the path.
 */
function paradisSanitizeFrame(frame: IParadisSentryFrame): IParadisSentryFrame {
	const { vars: _vars, module: frameModule, pre_context: preContext, context_line: contextLine, post_context: postContext, ...rest } = frame;
	const filename = frame.filename ? paradisNormalizeSentryFramePath(frame.filename) : frame.filename;
	const absPath = frame.abs_path ? paradisNormalizeSentryFramePath(frame.abs_path) : frame.abs_path;
	const isAppFrame = (filename ?? absPath ?? '').startsWith('app:///');
	return withoutUndefinedFields({
		...rest,
		filename,
		abs_path: absPath,
		// Native frames name the binary here (`/Users/<name>/.local/bin/x`, `C:\Users\<name>\...`).
		package: frame.package ? paradisNormalizeSentryFramePath(frame.package) : frame.package,
		function: frame.function ? paradisSanitizeSentryText(frame.function) : frame.function,
		...(isAppFrame ? { module: frameModule, pre_context: preContext, context_line: contextLine, post_context: postContext } : {}),
	});
}

/**
 * Hosts kept in a sanitized URL: loopback, and public services Para Code itself talks to. Any other host
 * is a site the user visited in the built-in browser, their own server or a relay they run, so it
 * becomes `[host]`. Suffix match on whole labels (`api.github.com` matches `github.com`).
 */
const paradisKnownUrlHosts = ['localhost', 'github.com', 'githubusercontent.com', 'paradis.ltd', 'open-vsx.org', 'openai.com', 'chatgpt.com', 'anthropic.com', 'claude.ai', 'sentry.io', 'aka.ms', 'microsoft.com', 'visualstudio.com', 'vscode-cdn.net', 'npmjs.org', 'npmjs.com'];

function paradisIsKnownUrlHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	if (host === '::1' || paradisIsLoopbackAddress(host)) {
		return true;
	}
	return paradisKnownUrlHosts.some(known => host === known || host.endsWith(`.${known}`));
}

/**
 * Keeps the scheme, and the host when it is a known service, of a URL. The path goes too: it names
 * repositories (`github.com/<owner>/<repo>`), pages the user visited and pairing ids (`/device/<id>/ws`).
 */
function paradisSanitizeUrl(rawUrl: string): string {
	try {
		const url = new URL(rawUrl);
		if (url.protocol === 'ws:' || url.protocol === 'wss:') {
			return '[WebSocket URL]';
		}
		const host = paradisIsKnownUrlHost(url.hostname) ? url.host : '[host]';
		const path = url.pathname === '' || url.pathname === '/' ? '' : '/…';
		return `${url.protocol}//${host}${path}`;
	} catch {
		return '[URL]';
	}
}

function paradisNormalizeSentryFramePath(value: string): string {
	const normalized = value.replace(/\\/g, '/');
	const appResourceMarker = '/Contents/Resources/app/';
	const appResourceIndex = normalized.indexOf(appResourceMarker);
	if (appResourceIndex >= 0) {
		return `app:///${normalized.slice(appResourceIndex + appResourceMarker.length)}`;
	}

	const windowsResourceMarker = '/resources/app/';
	const windowsResourceIndex = normalized.toLowerCase().indexOf(windowsResourceMarker);
	if (windowsResourceIndex >= 0) {
		return `app:///${normalized.slice(windowsResourceIndex + windowsResourceMarker.length)}`;
	}

	return paradisSanitizeSentryText(normalized);
}

/** Guards against self-referencing payloads: recursing forever would throw inside beforeSend. */
const PARADIS_SANITIZE_MAX_DEPTH = 4;

function paradisSanitizeRecord(
	record: Record<string, unknown>,
	keep: (key: string) => boolean,
	depth: number = 0,
): Record<string, unknown> {
	if (depth >= PARADIS_SANITIZE_MAX_DEPTH) {
		return {};
	}
	return Object.fromEntries(Object.entries(record)
		.filter(([key]) => keep(key))
		.map(([key, value]) => [key, paradisSanitizeValue(value, keep, depth)]));
}

/**
 * Arrays were previously passed through untouched, so a value such as
 * `{ safe_paths: ['/Users/alice/...'] }` reached Sentry unsanitized.
 */
function paradisSanitizeValue(value: unknown, keep: (key: string) => boolean, depth: number): unknown {
	if (typeof value === 'string') {
		return paradisSanitizeSentryText(value);
	}
	if (depth >= PARADIS_SANITIZE_MAX_DEPTH) {
		return undefined;
	}
	if (Array.isArray(value)) {
		return value.map(entry => paradisSanitizeValue(entry, keep, depth + 1));
	}
	if (isRecord(value)) {
		return paradisSanitizeRecord(value, keep, depth + 1);
	}
	return value;
}

