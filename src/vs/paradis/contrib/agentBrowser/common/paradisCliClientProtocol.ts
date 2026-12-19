/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code の外から `para` を使う「接続先」（外のターミナル・スクリプト・ランチャー）の取り決め（純関数と型だけ）。
// 設計は mock/cli-external/cli-external-design.html（案 B）。
//
// 接続先は登録のときに CLI が Ed25519 の鍵の組を作り、Para Code へは公開鍵だけを渡す。以後の要求は、秘密鍵で
// 署名した `Authorization: ParaClient …` を付けて送る。秘密そのものは送らないので、偽の受け口に鍵を取られることは無い。
// 署名には受け口（127.0.0.1 と番号）・時刻・使い捨ての番号・本文のハッシュを含める。本物は要求の `Host` ではなく自分の
// 番号で確かめるので、偽の受け口が受け取った要求を別の番号の本物へ流しても通らない。同じ番号を先に取られた場合に備えて、CLI はポートファイルの pid も確かめる。
//
// CLI（`paradisCliCore.ts`、単体で動くスクリプト）からも使うので、node の組み込みにも DI にも依存しない。

/** 署名する文字列の頭（版）。形を変えたら上げる。 */
export const PARADIS_CLI_CLIENT_SIGNATURE_VERSION = 'PARA-CLI-1';
/** `Authorization` の方式の名前。ペインのトークン（`Bearer`）と取り違えない。 */
export const PARADIS_CLI_CLIENT_AUTH_SCHEME = 'ParaClient';
/** 保存する鍵の文字列の頭（秘密の検出に掛かるように決まった頭にする）。 */
export const PARADIS_CLI_CLIENT_KEY_PREFIX = 'pcx_';
/** 接続先の ID の長さ（16 進）。 */
export const PARADIS_CLI_CLIENT_ID_LENGTH = 16;
/** 署名の時刻を受ける幅（前後）。 */
export const PARADIS_CLI_CLIENT_CLOCK_SKEW_MS = 60_000;
/** 接続先が自分の登録（名前・種類・範囲・期限）を聞く JSON-RPC のメソッド（`para auth status`）。 */
export const PARADIS_CLI_CLIENT_WHOAMI_METHOD = 'para-cli/whoami';
/** 使い捨ての番号を覚える長さ（時刻の幅の両側を覆う）。 */
export const PARADIS_CLI_CLIENT_NONCE_TTL_MS = 5 * 60_000;

/** 接続先の種類。 */
export type ParadisCliClientKind =
	/** 外のターミナル・ランチャーで人が打つ（`para auth login` で登録）。 */
	| 'person'
	/** 外のエージェント（祖先に claude・codex などが居た、またはエージェントとして許可した）。 */
	| 'agent'
	/** cron・launchd などのスクリプト（権限タブで発行）。 */
	| 'script';

/** できることの段（設計書 3 章。T3 は段に含めず、その都度の確認で決める）。 */
export type ParadisCliClientTier =
	/** T1: 読むだけ。 */
	| 'read'
	/** T2a: Para Code の中で完結する操作。 */
	| 'act'
	/** T2a ＋ T2b（エージェントの起動と指示）。 */
	| 'delegate';

/** 会話の履歴を出す深さ（設計書 7 章）。 */
export type ParadisCliClientConversationDepth = 'meta' | 'text' | 'full';

/** 接続先に許す範囲。 */
export interface IParadisCliClientScope {
	readonly tier: ParadisCliClientTier;
	/** `'window'` は届く窓のすべてのスペース。配列はリポジトリの場所（そのリポジトリとワークツリー）。 */
	readonly spaces: 'window' | readonly string[];
	/** 自分で開いたタブだけを使えるか。 */
	readonly browser: boolean;
	readonly conversation: ParadisCliClientConversationDepth;
	/** スクリプトだけ: 許すコマンド（`<group> <command>`、例 `ide list-spaces`）。 */
	readonly commands?: readonly string[];
}

/** 登録済みの接続先 1 件（Para Code が保存する。秘密鍵は持たない）。 */
export interface IParadisCliClientRecord {
	readonly id: string;
	readonly name: string;
	readonly kind: ParadisCliClientKind;
	/** 登録の要求が SSH のログインの中から来たか（遠隔）。 */
	readonly remote: boolean;
	/** Ed25519 の公開鍵（SPKI の DER を base64url）。 */
	readonly publicKey: string;
	readonly scope: IParadisCliClientScope;
	readonly createdAt: number;
	/** 今の期限。 */
	readonly expiresAt: number;
	/** 延ばせる上限（人の接続先だけ。使うたびに {@link slidingMs} だけ延び、ここを越えない）。 */
	readonly maxExpiresAt: number;
	/** 使うたびに延ばす長さ。無ければ延ばさない。 */
	readonly slidingMs?: number;
	readonly lastUsedAt?: number;
}

/** `Authorization: ParaClient …` の中身。 */
export interface IParadisCliClientAuthorization {
	readonly id: string;
	readonly timestamp: number;
	readonly nonce: string;
	/** 署名（base64url）。 */
	readonly signature: string;
}

const ID_PATTERN = /^[0-9a-f]{16}$/;
const NONCE_PATTERN = /^[0-9a-f]{16,64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 接続先の ID として受けてよい文字列か。 */
export function paradisIsCliClientId(value: unknown): value is string {
	return typeof value === 'string' && ID_PATTERN.test(value);
}

/**
 * 署名する文字列。時刻・使い捨ての番号・メソッド・受け口（`Host` の値、例 `127.0.0.1:47286`）・パス・本文の SHA-256
 * （16 進、呼ぶ側が計算する）を並べる。どれか 1 つでも違えば別の署名になる。
 */
export function paradisCliClientSigningInput(id: string, timestamp: number, nonce: string, method: string, host: string, path: string, bodySha256Hex: string): string {
	return [PARADIS_CLI_CLIENT_SIGNATURE_VERSION, id, String(timestamp), nonce, method.toUpperCase(), host.toLowerCase(), path, bodySha256Hex].join('\n');
}

/** `Authorization` の値を作る。 */
export function paradisFormatCliClientAuthorization(authorization: IParadisCliClientAuthorization): string {
	return `${PARADIS_CLI_CLIENT_AUTH_SCHEME} id=${authorization.id},ts=${authorization.timestamp},nonce=${authorization.nonce},sig=${authorization.signature}`;
}

/**
 * `Authorization` の値を読む。`ParaClient` 方式でなければ undefined。方式は合っているが形が崩れていれば `'malformed'`。
 */
export function paradisParseCliClientAuthorization(header: string | undefined): IParadisCliClientAuthorization | 'malformed' | undefined {
	if (typeof header !== 'string' || !header.startsWith(`${PARADIS_CLI_CLIENT_AUTH_SCHEME} `)) {
		return undefined;
	}
	const fields = new Map<string, string>();
	for (const part of header.slice(PARADIS_CLI_CLIENT_AUTH_SCHEME.length + 1).split(',')) {
		const separator = part.indexOf('=');
		if (separator <= 0) {
			return 'malformed';
		}
		const key = part.slice(0, separator).trim();
		if (fields.has(key)) {
			return 'malformed';
		}
		fields.set(key, part.slice(separator + 1).trim());
	}
	const id = fields.get('id');
	const timestampText = fields.get('ts');
	const timestamp = timestampText !== undefined && /^[1-9][0-9]{0,15}$/.test(timestampText) ? Number(timestampText) : Number.NaN;
	const nonce = fields.get('nonce');
	const signature = fields.get('sig');
	if (fields.size !== 4 || !paradisIsCliClientId(id) || !Number.isSafeInteger(timestamp) || timestamp <= 0
		|| nonce === undefined || !NONCE_PATTERN.test(nonce) || signature === undefined || signature.length === 0 || signature.length > 200 || !BASE64URL_PATTERN.test(signature)) {
		return 'malformed';
	}
	return { id, timestamp, nonce, signature };
}

/** CLI が保存する鍵の文字列（`pcx_<ID>_<秘密鍵の PKCS#8 DER を base64url>`）。 */
export function paradisFormatCliClientKey(id: string, privateKeyPkcs8Base64Url: string): string {
	return `${PARADIS_CLI_CLIENT_KEY_PREFIX}${id}_${privateKeyPkcs8Base64Url}`;
}

/** 鍵の文字列を読む。形が違えば undefined。 */
export function paradisParseCliClientKey(value: string | undefined): { readonly id: string; readonly privateKey: string } | undefined {
	if (typeof value !== 'string' || !value.startsWith(PARADIS_CLI_CLIENT_KEY_PREFIX)) {
		return undefined;
	}
	const rest = value.slice(PARADIS_CLI_CLIENT_KEY_PREFIX.length).trim();
	const id = rest.slice(0, PARADIS_CLI_CLIENT_ID_LENGTH);
	const privateKey = rest.slice(PARADIS_CLI_CLIENT_ID_LENGTH + 1);
	return paradisIsCliClientId(id) && rest[PARADIS_CLI_CLIENT_ID_LENGTH] === '_' && privateKey.length > 0 && BASE64URL_PATTERN.test(privateKey) ? { id, privateKey } : undefined;
}

/** 範囲として受けてよい値か（保存したファイルを読むとき・登録の要求を受けるときに使う）。 */
export function paradisParseCliClientScope(value: unknown): IParadisCliClientScope | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const tier = record.tier;
	const conversation = record.conversation;
	if (tier !== 'read' && tier !== 'act' && tier !== 'delegate') {
		return undefined;
	}
	if (conversation !== 'meta' && conversation !== 'text' && conversation !== 'full') {
		return undefined;
	}
	if (typeof record.browser !== 'boolean') {
		return undefined;
	}
	const spaces = record.spaces;
	if (spaces !== 'window' && !(Array.isArray(spaces) && spaces.length <= 100 && spaces.every(space => typeof space === 'string' && space.length > 0 && space.length <= 4096))) {
		return undefined;
	}
	const commands = record.commands;
	if (commands !== undefined && !(Array.isArray(commands) && commands.length <= 200 && commands.every(command => typeof command === 'string' && /^[a-z][a-z-]* [a-z][a-z0-9-]*$/.test(command)))) {
		return undefined;
	}
	return {
		tier,
		spaces: spaces === 'window' ? 'window' : [...spaces as string[]],
		browser: record.browser,
		conversation,
		...(commands !== undefined ? { commands: [...commands as string[]] } : {}),
	};
}
