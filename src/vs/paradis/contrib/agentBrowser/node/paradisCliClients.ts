/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code の外から `para` を使う接続先の台帳（shared process）。設計は mock/cli-external/cli-external-design.html の案 B。
//
// - 台帳は userData の `paradis-cli-clients.json`（0600）。持つのは ID・名前・種類・範囲・期限・公開鍵だけで、秘密鍵は持たない
// - 要求の署名（`paradisCliClientProtocol.ts`）を、期限・取り消し・時刻の幅・使い捨ての番号と合わせて確かめる
// - 呼び出しの記録は userData の `logs/paradis-cli-access.jsonl`。送った文の中身は残さない（呼ぶ側が渡す項目だけを書く）
//
// 台帳に載るのは、利用者が許可した登録（`para auth login` の承認、権限タブでの発行）だけ。登録の入口と画面は別の PR。

import { createHash, createPublicKey, KeyObject, verify as verifySignature } from 'crypto';
import { promises as fs } from 'fs';
import { dirname, join } from '../../../../base/common/path.js';
import {
	IParadisCliClientAuthorization, IParadisCliClientRecord, IParadisCliClientWindow, ParadisCliClientKind, PARADIS_CLI_CLIENT_CLOCK_SKEW_MS,
	PARADIS_CLI_CLIENT_NONCE_TTL_MS, paradisCliClientSigningInput, paradisIsCliClientId, paradisParseCliClientScope,
} from '../common/paradisCliClientProtocol.js';

/** 台帳のファイルの名前（userData の直下）。 */
export const PARADIS_CLI_CLIENTS_FILE_NAME = 'paradis-cli-clients.json';
/** 呼び出しの記録のファイルの名前（userData の `logs` の下）。 */
export const PARADIS_CLI_ACCESS_LOG_FILE_NAME = 'paradis-cli-access.jsonl';
const FILE_VERSION = 1;
/** 載せられる接続先の数。 */
const MAX_CLIENTS = 64;
/**
 * 接続先ごとに覚える使い捨ての番号の数。超えたら一番古いものを忘れ、その時刻より前の時刻の要求をすべて断る
 * （忘れた番号の再送を通さないため。接続先ごとに分けるので、ほかの接続先が埋めて押し出すこともできない）。
 */
const MAX_NONCES_PER_CLIENT = 1024;
/** 使った時刻と延ばした期限を書き戻す間隔（1 回ごとにファイルを書かない）。 */
const TOUCH_PERSIST_INTERVAL_MS = 60 * 60_000;
/** 記録のファイルを回す大きさと、残す古いファイルの数。 */
const ACCESS_LOG_MAX_BYTES = 5 * 1024 * 1024;
const ACCESS_LOG_KEEP = 3;

/** 署名を確かめられなかった理由。 */
export type ParadisCliClientRefusal =
	| 'unknown-client'
	| 'expired'
	| 'clock-skew'
	| 'replay'
	| 'bad-signature';

export type ParadisCliClientVerification =
	| { readonly ok: true; readonly client: IParadisCliClientRecord }
	| { readonly ok: false; readonly reason: ParadisCliClientRefusal };

/** 接続先ごとの使い捨ての番号（番号 → 忘れてよい時刻）と、忘れた番号の時刻の下限。 */
interface INonceBook {
	readonly seen: Map<string, { readonly forgetAt: number; readonly timestamp: number }>;
	/** この時刻以前の要求は断る（覚えきれずに忘れた番号の時刻）。 */
	floor: number;
}

/** 呼び出しの記録 1 件（本文・引数の値は入れない）。 */
export interface IParadisCliAccessLogEntry {
	readonly client: string;
	readonly name: string;
	readonly kind: ParadisCliClientKind;
	/** JSON-RPC のメソッド、または `pair` など入口の名前。 */
	readonly method: string;
	/** 道具の名前（`tools/call` のとき）。 */
	readonly tool?: string;
	/** `ok`、`refused:<理由>`、`error`。 */
	readonly result: string;
	/** その都度の確認をした手段（`touchid`・`mobile`・`code`）。 */
	readonly confirmedBy?: string;
	/** 接続元の祖先のプロセス名（パスや引数は入れない）。 */
	readonly ancestry?: readonly string[];
}

/** テストで差し替える、ファイルと時計。 */
export interface IParadisCliClientsHost {
	readonly now: () => number;
	readonly readFile: (path: string) => Promise<string>;
	/** 書きかけを残さないよう、一時ファイルへ書いてから置き換える。 */
	readonly writeFileAtomic: (path: string, data: string) => Promise<void>;
	readonly appendFile: (path: string, data: string) => Promise<void>;
	readonly fileSize: (path: string) => Promise<number | undefined>;
	readonly rename: (from: string, to: string) => Promise<void>;
}

const REAL_HOST: IParadisCliClientsHost = {
	now: Date.now,
	readFile: path => fs.readFile(path, 'utf8'),
	writeFileAtomic: async (path, data) => {
		await fs.mkdir(dirname(path), { recursive: true });
		const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
		await fs.writeFile(temporary, data, { encoding: 'utf8', mode: 0o600 });
		try {
			await fs.rename(temporary, path);
		} catch (error) {
			await fs.unlink(temporary).catch(() => undefined);
			throw error;
		}
		// 既にあったファイルの権限が広くても 0600 に揃える
		await fs.chmod(path, 0o600).catch(() => undefined);
	},
	appendFile: async (path, data) => {
		await fs.mkdir(dirname(path), { recursive: true });
		await fs.appendFile(path, data, { encoding: 'utf8', mode: 0o600 });
	},
	fileSize: async path => {
		try {
			return (await fs.stat(path)).size;
		} catch {
			return undefined;
		}
	},
	rename: (from, to) => fs.rename(from, to),
};

/** 記録に書くメソッド・道具の名前（相手が送った値なので、形の決まった短いものだけを残す）。 */
export function paradisCliAccessLogMethod(value: string): string {
	return /^[A-Za-z0-9_./-]{1,80}$/.test(value) ? value : '(other)';
}

/** 保存された 1 件を読む。形が崩れていれば undefined（その 1 件だけ捨てる）。 */
export function paradisParseCliClientRecord(value: unknown): IParadisCliClientRecord | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const scope = paradisParseCliClientScope(record.scope);
	const kind = record.kind;
	const isTime = (time: unknown): time is number => typeof time === 'number' && Number.isSafeInteger(time) && time > 0;
	if (!paradisIsCliClientId(record.id) || typeof record.name !== 'string' || record.name.length === 0 || record.name.length > 200
		|| (kind !== 'person' && kind !== 'agent' && kind !== 'script') || typeof record.remote !== 'boolean'
		|| typeof record.publicKey !== 'string' || !/^[A-Za-z0-9_-]{40,200}$/.test(record.publicKey) || scope === undefined
		|| !isTime(record.createdAt) || !isTime(record.expiresAt) || !isTime(record.maxExpiresAt) || record.expiresAt > record.maxExpiresAt
		|| (record.slidingMs !== undefined && !isTime(record.slidingMs)) || (record.lastUsedAt !== undefined && !isTime(record.lastUsedAt))) {
		return undefined;
	}
	return {
		id: record.id,
		name: record.name,
		kind,
		remote: record.remote,
		publicKey: record.publicKey,
		scope,
		createdAt: record.createdAt,
		expiresAt: record.expiresAt,
		maxExpiresAt: record.maxExpiresAt,
		...(record.slidingMs !== undefined ? { slidingMs: record.slidingMs } : {}),
		...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
		...(paradisIsCliClientWindow(record.window) ? { window: { id: record.window.id, name: record.window.name } } : {}),
	};
}

function paradisIsCliClientWindow(value: unknown): value is IParadisCliClientWindow {
	const window = value as IParadisCliClientWindow | undefined;
	return !!window && typeof window === 'object' && typeof window.id === 'string' && window.id.length > 0 && window.id.length <= 200 && typeof window.name === 'string' && window.name.length <= 200;
}

/** Ed25519 の公開鍵（SPKI の DER を base64url）を読む。Ed25519 でなければ undefined。 */
export function paradisCliClientPublicKey(publicKey: string): KeyObject | undefined {
	try {
		const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
		return key.asymmetricKeyType === 'ed25519' ? key : undefined;
	} catch {
		return undefined;
	}
}

/** 本文の SHA-256（16 進）。署名する文字列に入れる。 */
export function paradisCliClientBodySha256(body: string | Buffer): string {
	return createHash('sha256').update(body).digest('hex');
}

/**
 * 接続先の台帳。読み込みは最初の使用のときに 1 回。変えたらすぐ書き戻す（使った時刻だけは間隔を空ける）。
 */
export class ParadisCliClients {
	private _clients: Map<string, IParadisCliClientRecord> | undefined;
	private _loading: Promise<Map<string, IParadisCliClientRecord>> | undefined;
	private readonly _nonces = new Map<string, INonceBook>();
	private readonly _publicKeys = new Map<string, KeyObject>();
	private readonly _lastPersistedTouch = new Map<string, number>();
	private _writing: Promise<void> = Promise.resolve();
	private _logging: Promise<void> = Promise.resolve();

	constructor(
		private readonly userDataPath: string,
		private readonly host: IParadisCliClientsHost = REAL_HOST,
		private readonly onError: (error: unknown) => void = () => undefined,
	) { }

	private get _filePath(): string {
		return join(this.userDataPath, PARADIS_CLI_CLIENTS_FILE_NAME);
	}

	private get _logPath(): string {
		return join(this.userDataPath, 'logs', PARADIS_CLI_ACCESS_LOG_FILE_NAME);
	}

	private async _load(): Promise<Map<string, IParadisCliClientRecord>> {
		if (this._clients) {
			return this._clients;
		}
		this._loading ??= (async () => {
			const clients = new Map<string, IParadisCliClientRecord>();
			let text: string | undefined;
			try {
				text = await this.host.readFile(this._filePath);
			} catch {
				// 無ければ空の台帳
			}
			if (text !== undefined) {
				let parsed: { readonly version?: unknown; readonly clients?: unknown } | undefined;
				try {
					parsed = JSON.parse(text) as { readonly version?: unknown; readonly clients?: unknown };
				} catch {
					parsed = undefined;
				}
				if (parsed?.version === FILE_VERSION && Array.isArray(parsed.clients)) {
					for (const value of parsed.clients.slice(0, MAX_CLIENTS)) {
						const record = paradisParseCliClientRecord(value);
						if (record && !clients.has(record.id)) {
							clients.set(record.id, record);
						}
					}
				} else {
					// 壊れている・知らない版なら空として扱い（どの接続先も通らない側へ倒す）、次の書き込みで消えないよう退避する
					this.onError(new Error('The CLI client ledger is unreadable; it was moved aside and treated as empty.'));
					await this.host.rename(this._filePath, `${this._filePath}.bak`).catch(error => this.onError(error));
				}
			}
			this._clients = clients;
			return clients;
		})();
		return this._loading;
	}

	/**
	 * 台帳を書き戻す。書き込みは順に並べ（後から変えた内容が先の書き込みに上書きされないように）、今回の書き込みの
	 * 成否を返す（登録と取り消しは、書けなかったことを呼ぶ側へ伝える）。
	 */
	private _persist(clients: Map<string, IParadisCliClientRecord>): Promise<boolean> {
		const data = `${JSON.stringify({ version: FILE_VERSION, clients: [...clients.values()] }, undefined, '\t')}\n`;
		const written = this._writing.then(() => this.host.writeFileAtomic(this._filePath, data)).then(() => true, error => {
			this.onError(error);
			return false;
		});
		this._writing = written.then(() => undefined);
		return written;
	}

	/** 期限の切れていない接続先の一覧（作った順）。 */
	async list(): Promise<readonly IParadisCliClientRecord[]> {
		const now = this.host.now();
		return [...(await this._load()).values()].filter(client => client.expiresAt > now);
	}

	/** 利用者が許可した登録を載せる。同じ ID があれば断る。数の上限を越えるときも断る。 */
	async add(record: IParadisCliClientRecord): Promise<boolean> {
		const clients = await this._load();
		const now = this.host.now();
		// 期限の切れたものは数えずに外す
		for (const [id, client] of clients) {
			if (client.expiresAt <= now) {
				clients.delete(id);
				this._forgetClientState(id);
			}
		}
		if (clients.has(record.id) || clients.size >= MAX_CLIENTS || paradisParseCliClientRecord(record) === undefined || paradisCliClientPublicKey(record.publicKey) === undefined) {
			return false;
		}
		clients.set(record.id, record);
		if (!await this._persist(clients)) {
			// 書けなかった登録は残さない（再起動で消える登録を、使えると思わせない）
			clients.delete(record.id);
			return false;
		}
		return true;
	}

	/**
	 * 取り消す。メモリの上ではすぐ効く（次の要求から断る）。`persisted` が false なら台帳へ書けておらず、再起動すると
	 * 戻るので、呼ぶ側は利用者に知らせる。
	 */
	async revoke(id: string): Promise<{ readonly revoked: boolean; readonly persisted: boolean }> {
		const clients = await this._load();
		if (!clients.delete(id)) {
			return { revoked: false, persisted: true };
		}
		this._forgetClientState(id);
		return { revoked: true, persisted: await this._persist(clients) };
	}

	/** すべて取り消す（{@link revoke} と同じく、書けなかったことを返す）。 */
	async revokeAll(): Promise<{ readonly revoked: number; readonly persisted: boolean }> {
		const clients = await this._load();
		const count = clients.size;
		for (const id of clients.keys()) {
			this._forgetClientState(id);
		}
		clients.clear();
		return { revoked: count, persisted: await this._persist(clients) };
	}

	private _forgetClientState(id: string): void {
		this._publicKeys.delete(id);
		this._lastPersistedTouch.delete(id);
		this._nonces.delete(id);
	}

	/**
	 * 本文を読む前に、ヘッダーだけで決まることを確かめる（登録・期限・時刻の幅・公開鍵）。知らない接続先の要求に、
	 * 本文を読ませない。
	 */
	async precheck(authorization: IParadisCliClientAuthorization): Promise<ParadisCliClientVerification> {
		const client = (await this._load()).get(authorization.id);
		if (!client) {
			return { ok: false, reason: 'unknown-client' };
		}
		const now = this.host.now();
		if (client.expiresAt <= now) {
			return { ok: false, reason: 'expired' };
		}
		if (Math.abs(now - authorization.timestamp) > PARADIS_CLI_CLIENT_CLOCK_SKEW_MS) {
			return { ok: false, reason: 'clock-skew' };
		}
		if (!this._publicKeyOf(client)) {
			return { ok: false, reason: 'bad-signature' };
		}
		return { ok: true, client };
	}

	private _publicKeyOf(client: IParadisCliClientRecord): KeyObject | undefined {
		let key = this._publicKeys.get(client.id);
		if (!key) {
			key = paradisCliClientPublicKey(client.publicKey);
			if (key) {
				this._publicKeys.set(client.id, key);
			}
		}
		return key;
	}

	/**
	 * 要求の署名と使い捨ての番号を確かめる（{@link precheck} の確かめもやり直す）。使った時刻と期限の延長は、要求を
	 * 受けると決めた後で {@link touch} を呼ぶ（断る要求で期限を延ばさせない）。
	 * @param host 受け取った `Host` の値
	 * @param bodySha256Hex 受け取った本文のバイト列の SHA-256（{@link paradisCliClientBodySha256}）
	 */
	async verify(authorization: IParadisCliClientAuthorization, method: string, host: string, path: string, bodySha256Hex: string): Promise<ParadisCliClientVerification> {
		const checked = await this.precheck(authorization);
		if (!checked.ok) {
			return checked;
		}
		const client = checked.client;
		const key = this._publicKeyOf(client);
		let valid = false;
		try {
			valid = key !== undefined && verifySignature(null, Buffer.from(paradisCliClientSigningInput(client.id, authorization.timestamp, authorization.nonce, method, host, path, bodySha256Hex)), key, Buffer.from(authorization.signature, 'base64url'));
		} catch {
			valid = false;
		}
		if (!valid) {
			return { ok: false, reason: 'bad-signature' };
		}
		// 番号は署名を確かめた後で覚える（偽の署名で番号を埋めさせない）
		return this._acceptNonce(client.id, authorization, this.host.now()) ? { ok: true, client } : { ok: false, reason: 'replay' };
	}

	private _acceptNonce(id: string, authorization: IParadisCliClientAuthorization, now: number): boolean {
		let book = this._nonces.get(id);
		if (!book) {
			book = { seen: new Map(), floor: 0 };
			this._nonces.set(id, book);
		}
		for (const [nonce, entry] of book.seen) {
			if (entry.forgetAt > now) {
				// 挿入順に並んでいるので、まだ覚えておくものが来たら後ろも新しい
				break;
			}
			book.seen.delete(nonce);
		}
		if (authorization.timestamp <= book.floor || book.seen.has(authorization.nonce)) {
			return false;
		}
		if (book.seen.size >= MAX_NONCES_PER_CLIENT) {
			const [oldestNonce, oldest] = book.seen.entries().next().value!;
			book.seen.delete(oldestNonce);
			book.floor = Math.max(book.floor, oldest.timestamp);
			if (authorization.timestamp <= book.floor) {
				return false;
			}
		}
		book.seen.set(authorization.nonce, { forgetAt: now + PARADIS_CLI_CLIENT_NONCE_TTL_MS, timestamp: authorization.timestamp });
		return true;
	}

	/** 要求を受けたと記録し、人の接続先なら期限を延ばす。今の登録を返す（取り消されていれば undefined）。 */
	async touch(id: string): Promise<IParadisCliClientRecord | undefined> {
		const clients = await this._load();
		const client = clients.get(id);
		if (!client) {
			return undefined;
		}
		const now = this.host.now();
		const expiresAt = client.slidingMs !== undefined ? Math.min(client.maxExpiresAt, Math.max(client.expiresAt, now + client.slidingMs)) : client.expiresAt;
		const touched: IParadisCliClientRecord = { ...client, lastUsedAt: now, expiresAt };
		clients.set(client.id, touched);
		const last = this._lastPersistedTouch.get(client.id);
		if (last === undefined || now - last >= TOUCH_PERSIST_INTERVAL_MS) {
			this._lastPersistedTouch.set(client.id, now);
			void this._persist(clients);
		}
		return touched;
	}

	/**
	 * 呼び出しの記録を 1 行足す。大きくなったら回す。書けなくても呼び出しは止めない。書き込みは順に並べる（回すときに
	 * ほかの書き込みと競らないように）。
	 */
	log(entry: IParadisCliAccessLogEntry): Promise<void> {
		const line = `${JSON.stringify({ t: new Date(this.host.now()).toISOString(), ...entry, method: paradisCliAccessLogMethod(entry.method), ...(entry.tool !== undefined ? { tool: paradisCliAccessLogMethod(entry.tool) } : {}) })}\n`;
		this._logging = this._logging.then(async () => {
			try {
				const size = await this.host.fileSize(this._logPath);
				if (size !== undefined && size + Buffer.byteLength(line) > ACCESS_LOG_MAX_BYTES) {
					for (let index = ACCESS_LOG_KEEP - 1; index >= 1; index--) {
						await this.host.rename(`${this._logPath}.${index}`, `${this._logPath}.${index + 1}`).catch(() => undefined);
					}
					await this.host.rename(this._logPath, `${this._logPath}.1`).catch(() => undefined);
				}
				await this.host.appendFile(this._logPath, line);
			} catch (error) {
				this.onError(error);
			}
		});
		return this._logging;
	}
}
