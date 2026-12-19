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
	transaction_info?: unknown;
	logger?: unknown;
	release?: unknown;
	dist?: unknown;
	environment?: unknown;
	sdk?: unknown;
	measurements?: unknown;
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
		tags?: unknown;
		measurements?: unknown;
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
const unsafeObjectKeys = /(?:authorization|cookie|credential|cwd|dsn|environment|env|header|password|passwd|path|prompt|secret|session|terminal|token|hostname|host_name|computer_name|user_?name|email|ip_address)/i;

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
	return paradisSanitizeSentryTextWith(value, true);
}

/**
 * {@link paradisSanitizeSentryText}, optionally without this machine's names. Field names are checked without
 * them: a user called `code`, `main` or `app` would otherwise drop `exit_code`, `main.rss` or the `app` context.
 */
function paradisSanitizeSentryTextWith(value: string, useIdentityLiterals: boolean): string {
	// 余白を付けて先に切ってから伏せ、伏せた後に 2,000 字へ切る。送るのは先頭の 2,000 字だけなので、それより後ろを読む
	// 理由が無い。余白を付けるのは、2,000 字の境目にかかったメールやトークン（`alice@exa…`）を、切る前の形で伏せるため。
	// 余白の境目に残ったトークンの断片は、末尾の `…` を手がかりに共有の規則が伏せる。
	const head = value.length <= PARADIS_SENTRY_MAX_TEXT_LENGTH + PARADIS_SENTRY_REDACTION_MARGIN ? value : `${value.slice(0, PARADIS_SENTRY_MAX_TEXT_LENGTH + PARADIS_SENTRY_REDACTION_MARGIN)}\u2026`;
	// URL エンコードされた部分（`%2FUsers%2F<名前>`、`<名前>%40example.com`、日本語の `%E5%B1%B1…`）は戻してから規則に当てる。
	// 戻さないと、パス・メール・名前の規則がどれも当たらずに素通りする。
	const redacted = paradisRedactSecretsWithMarker((useIdentityLiterals ? paradisRedactIdentityLiterals : (text: string) => text)(paradisDecodePercentRuns(head))
		// JWT（`eyJ…`.`eyJ…`.署名）。中身は base64 で、メールや ID が読める。署名が短いもの・無いもの（2 区画）も伏せる
		.replace(/\beyJ[A-Za-z0-9_-]{2,}\.eyJ[A-Za-z0-9_-]{2,}(?:\.[A-Za-z0-9_-]*)?/g, '[Filtered]')
		// Cookie の値（`Cookie: sid=…`、`set-cookie: …`）はその行の終わりまで
		.replace(/\b((?:set-)?cookie)(["']?)\s*:\s*(?:"[^"\r\n]*"|\[[^\]\r\n]*\]|[^\r\n]+)/gi, '$1$2: [Filtered]')
		// URL は先にスキームとホストだけにする（パス・検索部分・`#` 以降・認証情報を落とす）。後のメールの規則が `user@host` を拾わないように。
		// http(s)・ws だけでなく、ssh・smb・ftp・file・vscode-remote などすべてのスキームを対象にする（`app:///` はアプリの中の位置なので残す）
		.replace(/(?<![A-Za-z0-9+.-])(?!(?:app|vscode-file):\/\/)([A-Za-z][A-Za-z0-9+.-]{1,31}):\/\/[^\s'"`<>]+/g, (rawUrl, scheme: string) => paradisSanitizeAnyUrl(rawUrl, scheme.toLowerCase())), '[Filtered]')
		.replace(/\b(Bearer)\s+(?!(?:authentication|authorization|auth|realm|scheme|tokens?|header|credentials?|access|login|is|was|failed|error|required)\b(?![-._~+/=]))[A-Za-z0-9._~+/=-]+/gi, '$1 [Filtered]')
		.replace(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|DSN)[A-Z0-9_]*)\s*=\s*[^\s,;]+/g, '$1=[Filtered]')
		.replace(/\b(token|secret|password|passwd|api[_-]?key|authorization)\s*=\s*[^\s,;&#]+/gi, '$1=[Filtered]')
		// リモートの接続先（`ssh-remote+<host>`、`%2B` は URI に符号化された `+`）と、コンテナ・トンネル・WSL の接続先
		// （`dev-container+<hex>`。hex を戻すと `{"hostPath":"/Users/<名前>"}` が読める）
		.replace(/\b(ssh-remote|dev-container|attached-container|k8s-container|codespaces|tunnel|wsl|exec)(\+|%2B)[^\s/\\'"`,;()[\]]+/gi, '$1$2[host]')
		// WSL のパス（`\\wsl.localhost\<distro>\home\<user>`、JSON に書かれて二重になった区切り、`\` を `/` に直したもの）
		.replace(/(?:\\{2,}|\/{2})wsl(?:\$|\.localhost)(?:\\+|\/)[^\\/\s'"]+(?:\\+|\/)home(?:\\+|\/)[^\\/\s'"]+/gi, '~')
		// Windows のホーム（`C:\Users\<user>`、二重の区切りと `/` の区切りも）。名前に空白があっても、次の区切りまでを名前にする
		.replace(/(?<![A-Za-z0-9+.-])[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)(?:[^\\/'"\n:]{1,64}(?=\\|\/)|[^\\/\s'"]+)/gi, '~')
		.replace(/\\+(?:Users|home)\\+(?:[^\\/'"\n:]{1,64}(?=\\)|[^\\/\s'"]+)/gi, '~')
		.replace(/\/Users\/[^/\\\s]+/g, '~')
		.replace(/\/home\/[^/\\\s]+/g, '~')
		// ネットワークの共有（UNC の `\\server\share\...`、`//server/share/...`）は、サーバーの名前とパスごと伏せる
		.replace(/(?<![\w\\~\]:])\\{2}(?!wsl)[A-Za-z0-9._$-]+\\[^\s'"`]*/gi, '\\\\[host]\\\u2026')
		.replace(/(?<![\w:/~\]])\/\/(?!wsl)[A-Za-z0-9.-]+\/[^\s'"`]*/gi, '//[host]/\u2026')
		// 引用符で囲まれた絶対パス（Node の ENOENT などの形）は、空白を含むフォルダ名（`/Volumes/My Passport/...`）ごと縮める
		.replace(/(['"])((?:~|\/|[A-Za-z]:(?:\\+|\/)(?!(?:Windows|Program Files|Program Files \(x86\)|ProgramData)(?:\\|\/)))[^'"\n]{0,1024})\1/gi, (match, quote: string, path: string) => {
			const shortened = paradisShortenPath(path);
			return shortened === undefined ? match : `${quote}${shortened}${quote}`;
		})
		// ホームの下のパスは、ホームの下であることと、ファイル名か `out/vs/...` から先だけを残す（フォルダの名前は顧客名やリポジトリ名になる）
		.replace(/~((?:[\\/]+[^\\/\s'"`(),;|]+){2,})/g, match => paradisShortenPath(match) ?? match)
		// ホームの外のパス（外付けディスク・マウント先・C: 以外のドライブ・ほかの絶対パス）も、ファイル名か `out/vs/...` から先だけ残す
		.replace(/(?<![\w.~-])\/(?:Volumes|mnt|media|run\/media)\/(?:[^/\n'"]{1,64}\/)?[^\s'"`()<>,;]+/g, match => paradisShortenPath(match) ?? match)
		.replace(/(?<![A-Za-z0-9+.\\-])[A-Za-z]:(?:\\+|\/)(?!(?:Windows|Program Files|Program Files \(x86\)|ProgramData)(?:\\|\/))(?:[^\\/\n'":*?<>|]{1,64}(?:\\+|\/))*[^\s'"`()<>,;|*?]+/gi, match => paradisShortenPath(match) ?? match)
		.replace(/(?<![\w:./~\]@\u2026>-])\/[A-Za-z0-9._-]+(?:\/[^\s'"`()<>,;]+)+/g, match => paradisShortenPath(match) ?? match)
		// スキームの無い `github.com/<owner>/<repo>` も、リポジトリの名前を落とす
		.replace(/\b((?:[A-Za-z0-9-]+\.)*(?:github\.com|gitlab\.com|bitbucket\.org|dev\.azure\.com))\/[^\s'"`<>]+/gi, '$1/\u2026')
		// scp 形式の Git の宛先（`git@github.com:owner/repo.git`）は、宛先とリポジトリの名前をまとめて伏せる
		.replace(/(?<![\w./-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9.-]{0,252}:(?!\d+\b)[^\s'"`,;()<>]+/g, '[email]:[repo]')
		// IP アドレスへの SSH の宛先（`ssh -p 2222 deploy@[ip]`、`<名前>@[ip]:22`）は名前ごと伏せる。IP の規則は `@` の後を見ないため。
		// 4 区画の版と同じ形になるので、Para Code 自身の版（`para-code@1.139.1.148`、モバイルの bundle id）だけは残す。ほかの版は伏せる側に倒す
		.replace(/(?<![\w./@-])[A-Za-z0-9._%+-]{1,64}@\[[0-9A-Fa-f:.]+\]/g, '[email]')
		.replace(/(?<![\w./@-])([A-Za-z0-9._%+-]{1,64})@(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, (match, name: string) => /^(?:para-code|ltd\.paradis\.[A-Za-z0-9.]+)$/.test(name) ? match : '[email]')
		// メールアドレス（`git@github.com` のような SSH の宛先も、接続先の名前として同じに伏せる）
		.replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g, '[email]')
		// ASCII 以外を含むメール（日本語のドメイン・名前、全角の `＠`）。ASCII だけのもの（`pkg@1.2.3` の版）は残す。Hermes でも読めるよう `\p{…}` は使わない
		.replace(/[A-Za-z0-9._%+\u00C0-\uFFEF-]{1,64}[@\uFF20][A-Za-z0-9\u00C0-\uFFEF-]{1,63}(?:\.[A-Za-z0-9\u00C0-\uFFEF-]{1,63}){1,8}/g, match => /[^\x00-\x7F]/.test(match) ? '[email]' : match)
		// ドメインの無い `user@host`（`ssh alice@devbox`）。`@scope/pkg@1.2.3` のような npm の版は `/` の後か数字なので残る
		.replace(/(?<![\w./@-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z][A-Za-z0-9-]{0,62}\b(?![./@])/g, '[email]')
		// 名前を引けなかった接続先（`getaddrinfo ENOTFOUND my-server.corp`、`Could not resolve hostname devbox`）
		.replace(/\b(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL|resolve hostname|resolve host)(\s+)([A-Za-z][A-Za-z0-9.-]*)/gi, (match, label: string, space: string, host: string) => paradisIsLoopbackHost(host) || paradisIsKnownUrlHost(host) ? match : `${label}${space}[host]`)
		.replace(/\b(EHOSTUNREACH|EHOSTDOWN|ECONNREFUSED|ETIMEDOUT|ECONNRESET)(\s+)([A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+)/g, (match, label: string, space: string, host: string) => paradisIsLoopbackHost(host) || paradisIsKnownUrlHost(host) ? match : `${label}${space}[host]`)
		// OpenSSH の定型文に出る接続先（`connect to host <名前> port 22`、`Connection closed by <名前> port 22`、
		// `Host key for <名前> has changed`）と、`authenticating user <名前>` のユーザー名。ドメインの無い名前は上の規則に当たらない
		.replace(/\b(connect to host|(?:closed|reset|timed out) by|Host key for|host key is known for|Permanently added)(\s+)(['"]?)(?!(?:authenticating|invalid) user\b)([A-Za-z0-9][A-Za-z0-9.-]*)/g, (match, label: string, space: string, quote: string, host: string) => host === 'remote' || paradisIsLoopbackHost(host) ? match : `${label}${space}${quote}[host]`)
		.replace(/\b((?:authenticating|invalid) user)(\s+)(?!\[)\S+/g, '$1$2[user]')
		// ほかのマシンの名前（よく使われるトップレベルドメインで終わる名前）。既知のサービスは登録ドメインだけ残す
		.replace(/(?<![\w.@/-])((?:[A-Za-z0-9-]+\.)+(?:com|net|org|io|dev|corp|local|internal|lan|home|intra|co|jp|ai|cloud|ltd|xyz|me|us|uk|de|fr|cn|kr|tw|biz|info|tech|site|online))(?![\w-]|\.[A-Za-z])/gi, host => paradisRedactHostName(host))
		// MAC アドレス
		.replace(/\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g, '[mac]')
		// IP アドレス（ループバックは残す）
		.replace(/(?<![\w.@])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.])/g, ip => paradisIsLoopbackAddress(ip) ? ip : '[ip]')
		.replace(/(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g, candidate => paradisIsRedactableIpv6(candidate) ? '[ip]' : candidate);
	return redacted.length <= PARADIS_SENTRY_MAX_TEXT_LENGTH ? redacted : `${redacted.slice(0, PARADIS_SENTRY_MAX_TEXT_LENGTH)}\u2026`;
}

/**
 * Text inside quotes that contains whitespace, in an exception message: V8 quotes the input it failed
 * on (`"deploy the acme merger" is not valid JSON`), which can be a piece of a conversation, a terminal
 * line or a file. A quoted single word (`reading 'foo'`, an error code) and a quoted path (already
 * shortened) stay.
 */
export function paradisRedactQuotedFreeText(value: string): string {
	return value.replace(/(["'`])([^"'`\n]{1,2000})\1/g, (match, quote: string, inner: string) => /\s/.test(inner) && !/^\[path\]|^~/.test(inner) ? `${quote}\u2026${quote}` : match);
}

/**
 * System folders whose paths name no user, kept as they are. The temporary folder (`/private/var/folders/…`)
 * is not one of them: the folders under it are named by the apps and tools that made them (a project name).
 */
const paradisSystemPathPrefix = /^\/(?:usr|bin|sbin|System|Library|Applications|dev|proc|sys|etc|opt\/homebrew)(?:\/|$)/;

/**
 * A path with only its last part (the file name) or the part from `out/vs`, `src/vs` or `node_modules`
 * on: `~/…/plan.md`, `[path]/plan.md`, `[path]/out/vs/...`. `undefined` for a path that stays (a
 * system folder, a single segment).
 */
function paradisShortenPath(path: string): string | undefined {
	const underHome = path.startsWith('~');
	const normalized = path.replace(/\\+/g, '/');
	if (!underHome && paradisSystemPathPrefix.test(normalized)) {
		return undefined;
	}
	const segments = normalized.split('/').filter(segment => segment !== '' && segment !== '~');
	if (segments.length < 2) {
		return underHome ? undefined : `[path]/${segments[0] ?? ''}`;
	}
	const prefix = underHome ? '~/\u2026' : '[path]';
	// The SSH server's install folder names no user; keeping it keeps the issue keys of its frames.
	const server = segments.findIndex(segment => segment === '.para-code-server' || segment === '.vscode-server');
	if (underHome && server !== -1) {
		return `~/${segments.slice(server).join('/')}`;
	}
	for (let index = 0; index < segments.length - 1; index++) {
		const segment = segments[index];
		if (segment === 'node_modules' || ((segment === 'out' || segment === 'src') && segments[index + 1] === 'vs')) {
			return `${prefix}/${segments.slice(index).join('/')}`;
		}
	}
	return `${prefix}/${segments[segments.length - 1]}`;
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
			const frame = frames[index];
			if (frame !== undefined && !isParadisForeignKeptFrame(frame)) {
				return frame;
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
 * Whether a field name may leave as it is. A name is free text too: a record keyed by a path, an address
 * or a host (`{ '/Users/<name>/x': 1 }`, `safe_<name>@example.com`) would carry it in the key, where the
 * value rules never look. Only identifier-shaped names that the text rules leave untouched are kept; the
 * names Para Code and the SDKs use (`safe_*`, `para.*`, `os.name`, `main.v8.old_space_used`) all are.
 */
export function isParadisPlainSentryKey(key: string): boolean {
	return /^[A-Za-z0-9_.$-]{1,128}$/.test(key) && paradisSanitizeSentryTextWith(key, false) === key;
}

/** Fields of a child span that leave: timing, identity within the trace, and our own descriptions. */
const paradisSpanFieldAllowList = new Set(['span_id', 'trace_id', 'parent_span_id', 'segment_id', 'start_timestamp', 'timestamp', 'op', 'description', 'status', 'origin', 'data', 'tags', 'measurements', 'exclusive_time', 'same_process_as_parent', 'is_segment']);

/** The SDK's own fields. `settings.infer_ip` is pinned to `never` so the server never fills in the sender's IP. */
const paradisSdkFieldAllowList = new Set(['name', 'version', 'integrations', 'packages']);

function paradisSanitizeSdk(sdk: unknown): unknown {
	if (!isRecord(sdk)) {
		return undefined;
	}
	return {
		...Object.fromEntries(Object.entries(sdk).filter(([key]) => paradisSdkFieldAllowList.has(key))),
		...(Array.isArray(sdk.integrations) ? { integrations: sdk.integrations.filter(name => typeof name === 'string' && isParadisPlainSentryKey(name)) } : {}),
		settings: { infer_ip: 'never' },
	};
}

/** Tags with plain names and their values as text (event tags and span tags). */
function paradisSanitizeTags(tags: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(tags)
		.filter(([key]) => isParadisPlainSentryKey(key))
		.map(([key, value]) => [key, value === undefined ? value : paradisSanitizeSentryText(String(value))]));
}

/** Measurements (`{ name: { value, unit } }`) under plain names only. */
function paradisSanitizeMeasurements(measurements: unknown): unknown {
	return isRecord(measurements) ? Object.fromEntries(Object.entries(measurements).filter(([key, value]) => isParadisPlainSentryKey(key) && isRecord(value))) : undefined;
}

/**
 * Whether a release, dist or environment has the shape Para Code gives it (`para-code@1.139.1.183+<commit>`,
 * `<bundle id>@0.11.0+42`, `darwin-arm64`, `production`). These are set by Para Code and the SDKs, so one with
 * any other shape (a path, a space, an address) is not sent at all. The shape is checked instead of the text
 * rules, so a user named like a part of the release (`code`) does not lose it. A value that is not a string is not sent.
 */
export function isParadisPlainSentryReleaseValue(value: unknown): boolean {
	return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}(?:@\d[A-Za-z0-9._+-]{0,127})?(?:\+[A-Za-z0-9._-]{1,64})?$/.test(value);
}

function paradisPlainValueOrUndefined(value: unknown): unknown {
	return isParadisPlainSentryReleaseValue(value) ? value : undefined;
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
		message: event.message ? paradisRedactQuotedFreeText(paradisSanitizeSentryText(event.message)) : event.message,
		logentry: event.logentry ? {
			message: event.logentry.message ? paradisSanitizeSentryText(event.logentry.message) : event.logentry.message,
		} : event.logentry,
		transaction: event.transaction ? paradisSanitizeSentryText(event.transaction) : event.transaction,
		// `original` is the transaction's name before the SDK parameterized it (a URL, a route); only the source stays.
		transaction_info: isRecord(event.transaction_info) && typeof event.transaction_info.source === 'string' ? { source: event.transaction_info.source } : undefined,
		logger: typeof event.logger === 'string' ? paradisSanitizeSentryText(event.logger) : undefined,
		fingerprint: Array.isArray(event.fingerprint) ? event.fingerprint.map(part => paradisSanitizeSentryText(String(part))) : undefined,
		release: paradisPlainValueOrUndefined(event.release),
		dist: paradisPlainValueOrUndefined(event.dist),
		environment: paradisPlainValueOrUndefined(event.environment),
		sdk: paradisSanitizeSdk(event.sdk),
		// `user` is never sent, but Sentry looks up the city of the connection's IP and stores it
		// as `user.geo` when an event arrives without one (Relay's `enrich_user_geo`, which `infer_ip: never` and the
		// project's IP scrubbing do not stop). Relay's source skips the lookup when the event already has a `geo`,
		// even an empty one, so every event carries an empty `geo` and nothing else of the user. Whether this stops
		// the lookup in production is to be checked on events of the first release with it.
		user: { geo: {} },
		measurements: paradisSanitizeMeasurements(event.measurements),
		// A tag whose name is not a plain identifier is dropped: a key is free text too (`para.` keys are fixed words).
		tags: event.tags ? paradisSanitizeTags(event.tags) : event.tags,
		extra: event.extra ? paradisSanitizeRecord(event.extra, isParadisSafeExtraKey) : event.extra,
		// `para.` で始まる自前の context は残す。allow-list だけだと、まとまった診断情報
		// （リレー接続の状態一式など）を送る手段が extra の平坦なキーしか無くなる。
		// 値は既存の contexts と同じく unsafeObjectKeys の否定リストで濾す。
		// `trace` の `data`（span の属性）だけは allow-list にする。自動計装の span は URL や DB の文を属性に載せる。
		contexts: event.contexts ? Object.fromEntries(Object.entries(event.contexts)
			.filter(([key]) => safeContextKeys.has(key) || (key.startsWith('para.') && isParadisPlainSentryKey(key)))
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
		// Child spans of a `para.` transaction: only our own spans (and the mobile app-start phases). The SDK's
		// automatic spans (`http.client`, `db`, `ui`) describe requests by URL and are not needed for anything we measure.
		spans: event.spans?.filter(span => typeof span.op === 'string' && (span.op.startsWith('para.') || span.op.startsWith('app.start'))).map(span => withoutUndefinedFields({
			...Object.fromEntries(Object.entries(span).filter(([key]) => paradisSpanFieldAllowList.has(key))),
			description: typeof span.description === 'string' ? paradisSanitizeSentryText(span.description) : span.description,
			data: span.data ? paradisSanitizeRecord(span.data, isParadisSafeSpanDataKey) : span.data,
			tags: isRecord(span.tags) ? paradisSanitizeTags(span.tags) : undefined,
			measurements: paradisSanitizeMeasurements(span.measurements),
		})),
	};
	return withoutUndefinedFields(sanitized) as T;
}

function paradisSanitizeContext(key: string, value: Record<string, unknown>): Record<string, unknown> {
	const sanitized = paradisSanitizeRecord(value, isParadisSafeContextKey);
	// The device's own name (`<name>'s iPhone`, a computer name) names its owner; the boot time and the
	// app's per-install hash are stable values that tie events of one machine together.
	if (key === 'device') {
		delete sanitized.name;
		delete sanitized.boot_time;
	}
	if (key === 'app') {
		delete sanitized.device_app_hash;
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
		value: value.value ? paradisRedactQuotedFreeText(paradisSanitizeSentryText(value.value)) : value.value,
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
 * Public services Para Code itself talks to. Any other host is a site the user visited in the built-in
 * browser, their own server or a relay they run, so it becomes `[host]`. A name under one of these
 * (`acme.visualstudio.com`, an organization) is reduced to the service's own domain, except for the
 * service endpoints listed in {@link paradisKnownExactHosts}.
 */
const paradisKnownUrlHosts = ['github.com', 'githubusercontent.com', 'paradis.ltd', 'open-vsx.org', 'openai.com', 'chatgpt.com', 'anthropic.com', 'claude.ai', 'sentry.io', 'aka.ms', 'microsoft.com', 'visualstudio.com', 'vscode-cdn.net', 'npmjs.org', 'npmjs.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com'];
const paradisKnownExactHosts = new Set(['api.github.com', 'raw.githubusercontent.com', 'objects.githubusercontent.com', 'codeload.github.com', 'api.openai.com', 'api.anthropic.com', 'updates.paradis.ltd', 'paracode-updates.paradis.ltd', 'marketplace.visualstudio.com', 'registry.npmjs.org']);

function paradisIsLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || paradisIsLoopbackAddress(host);
}

function paradisIsKnownUrlHost(hostname: string): boolean {
	return paradisKnownHostName(hostname) !== undefined;
}

/** The name kept for a known service host (the host itself, or the service's domain), `undefined` for any other host. */
function paradisKnownHostName(hostname: string): string | undefined {
	const host = hostname.toLowerCase().replace(/\.$/, '');
	if (paradisKnownExactHosts.has(host)) {
		return host;
	}
	return paradisKnownUrlHosts.find(known => host === known || host.endsWith(`.${known}`));
}

/** A host name found in text: loopback stays, a known service keeps its domain, anything else becomes `[host]`. */
function paradisRedactHostName(host: string): string {
	return paradisIsLoopbackHost(host) ? host : paradisKnownHostName(host) ?? '[host]';
}

/**
 * Keeps the scheme, and the host when it is loopback or a known service, of a URL of any scheme. The
 * path goes too: it names repositories (`github.com/<owner>/<repo>`), pages the user visited and
 * pairing ids (`/device/<id>/ws`). `app:///` URLs (a place inside the app) stay as they are; `file:`
 * URLs keep the file name like other paths.
 */
function paradisSanitizeAnyUrl(rawUrl: string, scheme: string): string {
	if (scheme === 'app') {
		return rawUrl;
	}
	if (scheme === 'file') {
		const path = rawUrl.replace(/^file:\/\/[^/]*/i, '');
		return `file:///${(paradisShortenPath(decodeURIComponentSafe(path)) ?? path).replace(/^\/+/, '')}`;
	}
	if (scheme === 'ws' || scheme === 'wss') {
		return '[WebSocket URL]';
	}
	// Already reduced by an earlier pass (an event is sanitized in `beforeSend` and again at the gate): left as it is,
	// so the second pass does not turn `[host]` into `[URL]` and move the fingerprint.
	if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/\[(?:host|URL)\](?:\/\u2026)?$/.test(rawUrl)) {
		return rawUrl;
	}
	try {
		const url = new URL(rawUrl);
		const host = paradisIsLoopbackHost(url.hostname) ? url.host : paradisKnownHostName(url.hostname) ?? (url.hostname ? '[host]' : '');
		const path = url.pathname === '' || url.pathname === '/' ? '' : '/\u2026';
		return `${url.protocol}//${host}${path}`;
	} catch {
		return `${scheme}://[URL]`;
	}
}

/**
 * Decodes every run of percent-escapes (`%2F`, `%40`, `%E5%B1%B1`) so the rules see the path, the address or
 * the name they spell. A run that is not valid UTF-8 stays as it is, and so do the characters that end a URL or a path.
 */
function paradisDecodePercentRuns(value: string): string {
	let current = value;
	// Up to three rounds, for text encoded twice or three times (`%252F`).
	for (let round = 0; round < 3 && /%[0-9A-Fa-f]{2}/.test(current); round++) {
		// Characters that end a URL or a path for the rules (whitespace, quotes, `<>`) stay encoded: decoding `%20`
		// would cut `https://host/Customer%20List/plan.xlsx` at the space and leave the rest of the path behind.
		const next = current.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => decodeURIComponentSafe(run).replace(/[\s'"`<>]/g, character => encodeURIComponent(character)));
		if (next === current) {
			break;
		}
		current = next;
	}
	return current;
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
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
		.filter(([key]) => keep(key) && isParadisPlainSentryKey(key))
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

