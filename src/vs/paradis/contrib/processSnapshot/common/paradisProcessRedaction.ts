/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// プロセスの一覧を人へ渡す（Markdown のコピー・保存、エージェントの道具）ときに伏せる規則。
// **伏せる規則はここ 1 か所だけに置く。** 表示の側（Markdown・JSON）で別に伏せない。
//
// 方針: 共有を前提にするので、迷うものは伏せる側に倒す。伏せた跡は `***` で残す（何かがあったことは分かる）。
//  - ホームのパスは `~` にする。ホーム以外に出るユーザー名（`/Users/<名前>/`・`/home/<名前>/`・`C:\Users\<名前>\`）も伏せる
//  - ユーザー名・ホスト名そのものが出たら伏せる
//  - URL のクエリ・フラグメント・userinfo（`user:pass@`）を伏せる。`data:` の URL は中身ごと伏せる
//  - トークン・鍵・パスワードらしい引数の値（`--token=…`・`--api-key …`・`FOO_SECRET=…`）を伏せる
//  - よく知られたトークンの形（`sk-`・`ghp_`・`github_pat_`・`xox?-`・`AKIA`・JWT）、長い 16 進・base64、UUID を伏せる
//  - メールアドレスを伏せる

/** 伏せた跡に置く文字列。 */
export const PARADIS_REDACTED = '***';

/** 伏せるのに使う、この PC の情報。 */
export interface IParadisRedactionContext {
	/** ホームのフォルダ（例: `/Users/example`）。 */
	readonly homeDir?: string;
	/** OS のユーザー名。 */
	readonly userName?: string;
	/** この PC のホスト名。 */
	readonly hostName?: string;
}

/** 1 行に残す文字数の上限（それより長い引数は後ろを切る）。 */
export const PARADIS_REDACTION_MAX_LENGTH = 240;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 名前として伏せる価値のある長さか（`a` や `me` を全部伏せると読めなくなる）。 */
function isMeaningfulName(value: string | undefined): value is string {
	return typeof value === 'string' && value.trim().length >= 3 && !/^(?:localhost|root)$/i.test(value.trim());
}

/** トークンらしい引数の名前（`--token`・`--api-key`・`SECRET=` など）。 */
const SECRET_WORD = '(?:token|secret|password|passwd|passphrase|pwd|api[_-]?key|access[_-]?key|private[_-]?key|auth|credential|cookie|session[_-]?key|signature|bearer)';
/** 名前の前後に付く語の長さは上限を付ける（上限の無い `[…]*` を前後に置くと、長い入力で二乗の時間がかかる）。 */
const SECRET_NAME = `(?:[A-Za-z0-9_-]{0,40}${SECRET_WORD}[A-Za-z0-9_-]{0,40}|key)`;
/** 引数の値（引用符付きなら引用符の中まで）。 */
const SECRET_VALUE = `(?:"[^"]*"|'[^']*'|[^\\s"']+)`;
/** 正規表現を当てる前に切る長さ（表に残すのは {@link PARADIS_REDACTION_MAX_LENGTH} 文字までなので、伏せる強さは変わらない）。 */
const PRE_CUT_LENGTH = 2048;

const RULES: readonly { readonly pattern: RegExp; readonly replace: string | ((substring: string, ...args: string[]) => string) }[] = [
	// data: の URL（`--import data:text/javascript,…` のように長いコードが入る）は中身ごと伏せる
	{ pattern: /\bdata:[^\s"']*/gi, replace: `data:${PARADIS_REDACTED}` },
	// URL の userinfo（`https://user:pass@host`）
	{ pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, replace: `$1${PARADIS_REDACTED}@` },
	// URL のクエリとフラグメント（`?a=b`・`#token`）。パスの後ろだけを見る
	{ pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"']*)[?#][^\s"']*/gi, replace: `$1?${PARADIS_REDACTED}` },
	// scheme の無い URL（`localhost:3000/cb?code=…`・`example.com/x?token=…`・`10.0.0.5:8080/a?b`）のクエリ
	{ pattern: /(?<![\w.@/-])((?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::\d+)?\/[^\s?#"']*)[?#][^\s"']*/gi, replace: `$1?${PARADIS_REDACTED}` },
	// `-u user:pass`（curl）と、ヘッダーの形（`X-Api-Key: …`・`Cookie: …`）
	{ pattern: /(\s-u\s+)[^\s:"']+:[^\s"']+/g, replace: `$1${PARADIS_REDACTED}` },
	{ pattern: /\b((?:x-)?(?:api-?key|auth-?token|access-?token|cookie|set-cookie|x-amz-security-token)\s*:\s*)[^\s"']+/gi, replace: `$1${PARADIS_REDACTED}` },
	// JSON の `"apiKey": "…"`
	{ pattern: new RegExp(`("${SECRET_NAME}"\\s*:\\s*)"[^"]*"`, 'gi'), replace: `$1"${PARADIS_REDACTED}"` },
	// Authorization のヘッダー
	{ pattern: /\b(authorization[:=]\s*)(?:bearer\s+|basic\s+)?[^\s"']+/gi, replace: `$1${PARADIS_REDACTED}` },
	{ pattern: /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: `Bearer ${PARADIS_REDACTED}` },
	// `--token=xxx`・`--api-key "xxx"`・`--password xxx`・`FOO_SECRET=xxx`
	{ pattern: new RegExp(`(--?${SECRET_NAME})(=|\\s+)(?!-)${SECRET_VALUE}`, 'gi'), replace: `$1$2${PARADIS_REDACTED}` },
	{ pattern: new RegExp(`(?<![A-Za-z0-9_-])(${SECRET_NAME})=${SECRET_VALUE}`, 'gi'), replace: `$1=${PARADIS_REDACTED}` },
	// パスワードを渡す決まった短いフラグ（`mysql -pXXX`・`sshpass -p XXX`・`redis-cli -a XXX`）
	{ pattern: /(\b(?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\s)[^\s"']+/gi, replace: `$1${PARADIS_REDACTED}` },
	{ pattern: /(\b(?:sshpass)\s+-p\s*)[^\s"']+/gi, replace: `$1${PARADIS_REDACTED}` },
	{ pattern: /(\bredis-cli\b[^\n]*?\s-a\s+)[^\s"']+/gi, replace: `$1${PARADIS_REDACTED}` },
	// よく知られたトークンの形
	{ pattern: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, replace: PARADIS_REDACTED },
	{ pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, replace: PARADIS_REDACTED },
	{ pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: PARADIS_REDACTED },
	{ pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, replace: PARADIS_REDACTED },
	{ pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: PARADIS_REDACTED },
	{ pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, replace: PARADIS_REDACTED },
	// UUID（会話の ID など。`--resume <uuid>`）
	{ pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, replace: PARADIS_REDACTED },
	// 長い 16 進（ハッシュ・鍵）と、長い base64 らしいもの（数字と英字が混ざるものだけ。長いパスの部分は切らない）
	{ pattern: /\b[0-9a-f]{24,}\b/gi, replace: PARADIS_REDACTED },
	// パスの区切り（/）は含めない（長いパスを丸ごと消さないため）。大文字・小文字・数字が全部混ざるものだけ
	{ pattern: /(?<![A-Za-z0-9+_.-])(?=[A-Za-z0-9+_-]*[0-9])(?=[A-Za-z0-9+_-]*[a-z])(?=[A-Za-z0-9+_-]*[A-Z])[A-Za-z0-9+_-]{32,}={0,2}(?![A-Za-z0-9+_.-])/g, replace: PARADIS_REDACTED },
	// メールアドレス（前後の長さに上限。上限が無いと `a.a.a.…` の長い入力で二乗の時間がかかる）
	{ pattern: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g, replace: PARADIS_REDACTED },
];

/**
 * 文字列 1 つを伏せる。コマンドライン・ウィンドウのタイトル・スペースの名前など、人へ渡す文字列は全部ここを通す。
 * 長すぎるものは {@link PARADIS_REDACTION_MAX_LENGTH} 文字で切る（切ったことは `…` で示す）。
 */
export function paradisRedactText(value: string, context: IParadisRedactionContext, maxLength = PARADIS_REDACTION_MAX_LENGTH): string {
	let text = value.length > PRE_CUT_LENGTH ? value.slice(0, PRE_CUT_LENGTH) : value;

	// 1. ホームのパスを `~` へ（パスの区切りの直前で切れるものだけ。`/Users/example2` を `~2` にしない）
	const homeDir = context.homeDir?.replace(/[\\/]+$/, '');
	if (homeDir && homeDir.length > 1) {
		text = text.replace(new RegExp(`${escapeRegExp(homeDir)}(?=$|[\\\\/\\s"':;,)])`, 'g'), '~');
		// Windows はパスの大文字小文字を区別しない
		if (/^[A-Za-z]:\\/.test(homeDir)) {
			text = text.replace(new RegExp(`${escapeRegExp(homeDir)}(?=$|[\\\\/\\s"':;,)])`, 'gi'), '~');
		}
	}

	// 2. ホーム以外に出るユーザーのフォルダ（別のユーザー、`/private/var/folders` は下の名前の規則で拾う）
	text = text.replace(/(\/(?:Users|home)\/)(?!Shared\b)[^/\s"':;,)]+/g, `$1${PARADIS_REDACTED}`);
	text = text.replace(/([A-Za-z]:\\Users\\)(?!Public\b)[^\\\s"':;,)]+/gi, `$1${PARADIS_REDACTED}`);

	// 3. 形で見分けられる秘密
	for (const rule of RULES) {
		text = text.replace(rule.pattern, rule.replace as string);
	}

	// 4. ユーザー名・ホスト名そのもの（形の規則の後。名前がトークンの一部だったときに二重に崩さない）
	// 長い名前から（ホスト名にユーザー名が含まれていても、ホスト名を丸ごと伏せる）
	// ホスト名は最初の `.` より前（`Foo-MacBook-Pro.lan` の `Foo-MacBook-Pro`）も候補にする
	const names = [context.hostName, context.hostName?.split('.')[0], context.userName].filter(isMeaningfulName).sort((a, b) => b.length - a.length);
	for (const name of names) {
		text = text.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, 'gi'), PARADIS_REDACTED);
	}

	if (text.length > maxLength) {
		text = `${text.slice(0, Math.max(0, maxLength - 1))}…`;
	}
	return text;
}

/**
 * URL から host だけを取り出して伏せる（タブの URL・タイトルは出さない。タイトルは自由文で、正規表現では
 * 安全に伏せられないため）。`localhost:3000` のようにポートは残す。host の無い URL は scheme だけを返す。
 */
export function paradisRedactUrlHost(url: string | undefined, context: IParadisRedactionContext): string | undefined {
	if (!url) {
		return undefined;
	}
	const match = /^([a-z][a-z0-9+.-]*):(?:\/\/(?:[^@/?#]*@)?([^/?#]*))?/i.exec(url);
	if (!match) {
		return undefined;
	}
	const scheme = match[1].toLowerCase();
	const host = match[2];
	if (scheme === 'about') {
		// about:blank など。中身は決まった語だけ
		return /^about:[a-z-]+$/i.test(url) ? url.toLowerCase() : 'about';
	}
	if (!host) {
		return scheme;
	}
	return paradisRedactText(host.toLowerCase(), context, 120);
}
