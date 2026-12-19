/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のサーバーへのローカルの接続（Unix ソケットの上の WebSocket）。
 *
 * - 制御: `GET /api/control`、サブプロトコル `rex.control.v1`。JSON の hello → welcome → request / response / event。
 * - データ: `GET /api/data`、サブプロトコル `rex.data.terminal.v1`。2 進の握手の後、ブロックの出力が流れる。
 *
 * 新しいポートは開かない。ソケットは Rex が作ったもの（既定は `~/Library/Application Support/rex/server.sock`）を
 * 使い、無ければ「Rex が動いていない」として扱う（Para Code から Rex は起動しない）。
 * 接続には端末の出力・チケット・再接続のトークンが流れるので、ログには載せない。
 */

import * as net from 'net';
import { homedir } from 'os';
import type * as wsTypes from 'ws';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';

/** この版が話す Rex の API の版（Rex 1.0.1 の revision 31 で確かめた）。 */
export const PARADIS_REX_API_REVISION = 31;
/**
 * 使う中でいちばん古い版。`data.connect`・`format` の `vt`・`block.event` の key がある版。
 * どの版から入ったかは確かめていないので、確かめた 31 にしている（【要確認】下げられるか）。
 */
export const PARADIS_REX_MIN_API_REVISION = 31;
/** 表示用の「必要な Rex の版」。 */
export const PARADIS_REX_MIN_VERSION_LABEL = '1.0.1';

const HELLO_TIMEOUT_MS = 5_000;
const CALL_TIMEOUT_MS = 20_000;

/** Rex のソケットの場所。`REX_SERVER` が `unix://` ならそれを使う。 */
export function paradisRexSocketPath(env: NodeJS.ProcessEnv = process.env): string {
	const fromEnv = env.REX_SERVER;
	if (typeof fromEnv === 'string' && fromEnv.startsWith('unix://')) {
		try {
			return decodeURIComponent(new URL(fromEnv).pathname);
		} catch {
			// 読めなければ既定の場所
		}
	}
	return join(homedir(), 'Library', 'Application Support', 'rex', 'server.sock');
}

/** 接続できなかった理由。 */
export type ParadisRexConnectFailure = 'not-running' | 'outdated' | 'failed';

export class ParadisRexConnectError extends Error {
	constructor(readonly reason: ParadisRexConnectFailure, message: string) {
		super(message);
	}
}

/** Rex の API が返した失敗（`code` は Rex のもの。`not_found` など）。 */
export class ParadisRexCallError extends Error {
	constructor(readonly code: string, readonly status: number, message: string) {
		super(message);
	}
}

export interface IParadisRexEvent {
	readonly seq: number;
	readonly type: string;
	readonly payload: Record<string, unknown>;
}

type WsModule = typeof import('ws');
let wsModulePromise: Promise<WsModule> | undefined;
function wsModule(): Promise<WsModule> {
	wsModulePromise ??= import('ws');
	return wsModulePromise;
}

/** Unix ソケットへの WebSocket を開く（ホスト名は何でもよい。Rex の取り決め）。 */
export async function paradisOpenRexSocket(socketPath: string, path: '/api/control' | '/api/data', subprotocol: string): Promise<wsTypes.WebSocket> {
	const { WebSocket } = await wsModule();
	return new Promise<wsTypes.WebSocket>((resolve, reject) => {
		const socket = new WebSocket(`ws://localhost${path}`, subprotocol, {
			createConnection: () => net.connect(socketPath),
			// データ接続は圧縮しない。制御は 512 バイト未満の hello を圧縮しないため、ここでは使わない
			perMessageDeflate: false,
			handshakeTimeout: HELLO_TIMEOUT_MS,
		});
		const onError = (error: Error) => {
			socket.removeAllListeners();
			socket.terminate();
			const code = (error as NodeJS.ErrnoException).code;
			reject(code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ENOTSOCK'
				? new ParadisRexConnectError('not-running', 'Rex server socket is not available')
				: new ParadisRexConnectError('failed', 'Could not connect to the Rex server'));
		};
		socket.once('error', onError);
		socket.once('open', () => {
			socket.off('error', onError);
			resolve(socket);
		});
	});
}

/**
 * Rex の制御の接続 1 本。`connect()` で hello を送り welcome を待つ。切れたら {@link onDidClose} を出し、
 * つなぎ直しは使う側が新しい接続を作って行う（再接続のトークンは使わない。Rex 側にクライアントを残さない）。
 */
export class ParadisRexControl extends Disposable {
	private socket: wsTypes.WebSocket | undefined;
	private nextId = 0;
	private readonly pending = new Map<string, { readonly resolve: (value: Record<string, unknown>) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	private closed = false;
	private _maxMessageBytes = 65_536;
	private _apiRevision = 0;
	private _clientId: string | undefined;

	private readonly _onDidEvent = this._register(new Emitter<IParadisRexEvent>());
	readonly onDidEvent: Event<IParadisRexEvent> = this._onDidEvent.event;
	private readonly _onDidClose = this._register(new Emitter<void>());
	readonly onDidClose: Event<void> = this._onDidClose.event;

	constructor(readonly socketPath: string, private readonly clientVersion: string) {
		super();
	}

	/** Rex が受け付ける 1 通の大きさの上限（バイト）。 */
	get maxMessageBytes(): number {
		return this._maxMessageBytes;
	}

	get apiRevision(): number {
		return this._apiRevision;
	}

	/** Rex がこの接続に振ったクライアントの ID（`welcome` の `client.id`）。持ち主の比べ合わせに使う。接続ごとに変わる。 */
	get clientId(): string | undefined {
		return this._clientId;
	}

	get isOpen(): boolean {
		return this.socket !== undefined && !this.closed;
	}

	async connect(): Promise<void> {
		const socket = await paradisOpenRexSocket(this.socketPath, '/api/control', 'rex.control.v1');
		if (this.closed) {
			socket.terminate();
			throw new ParadisRexConnectError('failed', 'Rex connection was disposed');
		}
		this.socket = socket;
		await new Promise<void>((resolve, reject) => {
			let welcomed = false;
			const timer = setTimeout(() => {
				reject(new ParadisRexConnectError('failed', 'Rex did not answer the hello'));
				socket.terminate();
			}, HELLO_TIMEOUT_MS);
			socket.on('message', (raw: wsTypes.RawData, isBinary: boolean) => {
				if (isBinary) {
					return;
				}
				let message: Record<string, unknown>;
				try {
					message = JSON.parse(raw.toString()) as Record<string, unknown>;
				} catch {
					return;
				}
				if (!welcomed) {
					if (message.type !== 'welcome' || message.protocol !== 'rex.control.v1') {
						return;
					}
					welcomed = true;
					clearTimeout(timer);
					const limits = message.limits as { max_message_bytes?: unknown } | undefined;
					if (typeof limits?.max_message_bytes === 'number' && limits.max_message_bytes >= 65_536) {
						this._maxMessageBytes = limits.max_message_bytes;
					}
					this._apiRevision = typeof message.api_revision === 'number' ? message.api_revision : 0;
					const client = message.client as { id?: unknown } | undefined;
					this._clientId = typeof client?.id === 'string' ? client.id : undefined;
					resolve();
					return;
				}
				this.handleMessage(message);
			});
			socket.on('close', (code: number, reason: Buffer) => {
				clearTimeout(timer);
				if (!welcomed) {
					// 版の合わないサーバーは 1008 で「no common API revision」を返して閉じる
					const text = reason.toString();
					reject(code === 1008 && text.includes('API revision')
						? new ParadisRexConnectError('outdated', 'Rex server does not speak a compatible API revision')
						: new ParadisRexConnectError('failed', 'Rex closed the connection before welcome'));
				}
				this.handleClose();
			});
			socket.on('error', () => { /* close が続いて来る */ });
			// hello は 512 バイト未満。トークンは送らない
			socket.send(JSON.stringify({
				type: 'hello',
				api_revision: PARADIS_REX_API_REVISION,
				api_min_revision: PARADIS_REX_MIN_API_REVISION,
				// kind を app にすると、Rex の質問（client_prompt_requested）の宛先になる。答えられないので other にする
				client: { kind: 'other', platform: 'macos', name: 'Para Code', version: this.clientVersion.slice(0, 64) },
			}));
		});
	}

	/** Rex の API を呼ぶ。失敗は {@link ParadisRexCallError}。 */
	call<T = Record<string, unknown>>(method: string, payload?: Record<string, unknown>, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
		const socket = this.socket;
		if (socket === undefined || this.closed) {
			return Promise.reject(new ParadisRexConnectError('failed', 'Rex connection is closed'));
		}
		const id = String(++this.nextId);
		const text = JSON.stringify({ type: 'request', id, method, ...(payload !== undefined ? { payload } : {}) });
		// 上限を超える要求は Rex が接続ごと閉じる（1009）。送る前に断る
		if (Buffer.byteLength(text, 'utf8') > this._maxMessageBytes) {
			return Promise.reject(new ParadisRexCallError('too_large', 413, 'Request exceeds the Rex message limit'));
		}
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new ParadisRexCallError('timeout', 504, `${method} timed out`));
			}, timeoutMs);
			this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
			socket.send(text, error => {
				if (error !== undefined && error !== null) {
					const entry = this.pending.get(id);
					if (entry !== undefined) {
						clearTimeout(entry.timer);
						this.pending.delete(id);
						reject(new ParadisRexConnectError('failed', 'Could not send to Rex'));
					}
				}
			});
		});
	}

	/** 要求の JSON の、`data` を空にしたときの大きさ（書き込みを切り分ける計算に使う）。 */
	requestOverheadBytes(method: string, payload: Record<string, unknown>): number {
		return Buffer.byteLength(JSON.stringify({ type: 'request', id: String(this.nextId + 1_000_000), method, payload }), 'utf8');
	}

	private handleMessage(message: Record<string, unknown>): void {
		if (message.type === 'response' && typeof message.id === 'string') {
			const entry = this.pending.get(message.id);
			if (entry === undefined) {
				return;
			}
			this.pending.delete(message.id);
			clearTimeout(entry.timer);
			const error = message.error as { code?: unknown; status?: unknown; message?: unknown } | undefined | null;
			if (error !== undefined && error !== null) {
				entry.reject(new ParadisRexCallError(typeof error.code === 'string' ? error.code : 'internal', typeof error.status === 'number' ? error.status : 500, typeof error.message === 'string' ? error.message : 'Rex request failed'));
			} else {
				entry.resolve(message.payload !== null && typeof message.payload === 'object' ? message.payload as Record<string, unknown> : {});
			}
			return;
		}
		if (message.type === 'event' && message.payload !== null && typeof message.payload === 'object') {
			const event = message.payload as { type?: unknown; payload?: unknown };
			if (typeof event.type === 'string') {
				this._onDidEvent.fire({
					seq: typeof message.seq === 'number' ? message.seq : 0,
					type: event.type,
					payload: event.payload !== null && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {},
				});
			}
		}
		// 知らない type は読み飛ばす（新しい Rex が足す）
	}

	private handleClose(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.socket = undefined;
		for (const [id, entry] of this.pending) {
			clearTimeout(entry.timer);
			entry.reject(new ParadisRexConnectError('failed', 'Rex connection closed'));
			this.pending.delete(id);
		}
		this._onDidClose.fire();
	}

	override dispose(): void {
		const socket = this.socket;
		this.handleClose();
		// close フレームで閉じると Rex はこのクライアントをすぐ片付ける（付いたセッションからも外れる）
		socket?.close(1000, 'bye');
		super.dispose();
	}
}
