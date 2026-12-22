/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 開いた Rex のペイン 1 つの配信。モバイルが開いている間だけ動く。
 *
 * Rex のデータ接続の先頭は Ghostty の 2 進のスナップショットで、xterm.js では読めない。そこで枠だけ読み飛ばし、
 * 初期画面は `com.superlogical.terminal.format`（`vt`。色・カーソル・モード・代替画面を含む VT の列）で取り、
 * PC の中の headless の xterm（ミラー）へ書く。以後の出力もミラーへ流し、モバイルへの初期画面はミラーを
 * serialize したもの（今のターミナルの term.sync.v1 と同じ形）を送る。
 *
 * format と出力の境目: format を頼んでいる間に出力が届くと、その出力が format に入っているか分からない。
 * 出力が静かな間に format を取り、頼んでから返事の少し後まで出力が来なかったら、それより前の出力は捨てる。
 * 来たら取り直し、何度やっても静かにならないペイン（出し続けるプログラム）は、頼んだ後の出力を重ねて書き
 * （1 行ずれることがある）、静まったら取り直す。代替画面のまま取った画面は通常の画面を知らないので、
 * プログラムが代替画面を抜けたら取り直す。
 *
 * Mac 側の寸法・フォーカス・持ち主は変えない（own_block・resize を呼ばない。スマホの大きさに合わせるのは
 * `paradisRexPaneFit.ts`）。
 */

import type { Terminal as XtermHeadless } from '@xterm/headless';
import type { SerializeAddon as XtermSerializeAddon } from '@xterm/addon-serialize';
import type * as wsTypes from 'ws';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { paradisEncodeBinaryTerminalData } from '../../mobileRelay/common/paradisMobileTerminalData.js';
import { paradisTerminalEscapeTail } from '../../mobileRelay/common/paradisTerminalEscapeTail.js';
import { IParadisTerminalRelayPendingState, paradisQueueTerminalRelayOutput } from '../../mobileRelay/common/paradisTerminalOutputHotPath.js';
import { paradisRexKeyEvent } from '../common/paradisRexModel.js';
import { paradisResetPenAtAltBuffer } from '../../mobileRelay/common/paradisTerminalSnapshotPen.js';
import { type IParadisRexInputMessage, type ParadisRexAccess, type ParadisRexClosedReason, type ParadisRexInputErrorCode, type ParadisRexServerMessage, PARADIS_REX_MAX_UNACKED_CHARS } from '../common/paradisRexProtocol.js';
import { paradisParseRexDataHandshake, paradisRexDataHello, paradisRexDataResume, ParadisRexStreamDecoder } from '../common/paradisRexStream.js';
import { ParadisRexCallError, ParadisRexControl, paradisOpenRexSocket } from './paradisRexConnection.js';

/** 出力がこれだけ途切れたら「静か」とみなして format を頼む。 */
const QUIET_MS = 30;
/** 静かになるのを待つ上限。 */
const QUIET_WAIT_MAX_MS = 400;
/** format の返事の後、遅れて届く出力を待つ時間（同じ機械の Unix ソケットなので短い）。 */
const ALIGN_GRACE_MS = 30;
/** format を取り直す回数。 */
const ALIGN_ATTEMPTS = 4;
/** 境目が曖昧だったとき、取り直すまでの間隔と回数。 */
const DIRTY_RESYNC_DELAY_MS = 2_000;
/** 出力がこれだけ途切れたら、境目が曖昧だった画面を取り直す。 */
const DIRTY_RESYNC_QUIET_MS = 500;
/** ミラーとモバイルへ送る履歴の行数（今のターミナルと同じ）。 */
const SNAPSHOT_SCROLLBACK_ROWS = 1000;
const SNAPSHOT_FALLBACK_SCROLLBACK_ROWS = 200;
const SNAPSHOT_MAX_CHARS = 2_000_000;
/** 未 ack がここまで減ったら送るのを再開する。 */
const LOW_WATERMARK_CHARS = 5_000;
/** 出力のまとめ送りの間隔。 */
const COALESCE_MS = 16;
/** Rex のスナップショットを読み終えるまでの上限。 */
const SNAPSHOT_END_TIMEOUT_MS = 10_000;
/** 寸法が変わってから画面を取り直すまで（続けて変わる間は 1 回にまとめる）。 */
const RESIZE_SNAPSHOT_DELAY_MS = 100;
/** format の 1 回の読み取りの上限（Rex の上限 960 KiB）。 */
const FORMAT_CHUNK_BYTES = 983_040;
/** データ接続が切れたときのつなぎ直し。 */
const RECONNECT_DELAYS_MS = [300, 1_500, 5_000];
/** HELLO / RESUME を送ってから WELCOME を待つ上限。 */
const WELCOME_TIMEOUT_MS = 5_000;
/** 揃えている間に持っておく出力の上限（文字）。超えたら捨てて、揃え終えた後に取り直す。 */
const HELD_MAX_CHARS = 2_000_000;
/** format で読む画面と履歴の上限（バイト）。超えるペインは開けない。 */
const FORMAT_MAX_BYTES = 64 * 1024 * 1024;
/** 入力の待ち行列の上限（件）。 */
const INPUT_QUEUE_MAX = 64;
/** 書き込み 1 回の JSON の上限（Rex の上限から余裕を引く）。 */
const WRITE_HEADROOM_BYTES = 4_096;

interface ISubscriber extends IParadisTerminalRelayPendingState {
	readonly mobileId: string;
	readonly epoch: number;
	access: ParadisRexAccess;
	seq: number;
	inflight: { readonly seq: number; readonly chars: number }[];
	unackedChars: number;
	/** 初期画面を送り終えたか（それまでの出力は送らない。初期画面に入っている）。 */
	ready: boolean;
	coalesceTimer: ReturnType<typeof setTimeout> | undefined;
}

type XtermModules = {
	readonly Terminal: typeof XtermHeadless;
	readonly SerializeAddon: typeof XtermSerializeAddon;
	readonly Unicode11Addon: typeof import('@xterm/addon-unicode11').Unicode11Addon;
};
let xtermModulesPromise: Promise<XtermModules> | undefined;
function xtermModules(): Promise<XtermModules> {
	xtermModulesPromise ??= (async () => {
		const headless = await import('@xterm/headless');
		// ESM / CJS のどちらで読まれても Terminal を取れるようにする（ptyService と同じ）
		const Terminal = (headless as unknown as { Terminal?: typeof XtermHeadless }).Terminal ?? (headless as unknown as { default: { Terminal: typeof XtermHeadless } }).default.Terminal;
		const { SerializeAddon } = await import('@xterm/addon-serialize');
		const { Unicode11Addon } = await import('@xterm/addon-unicode11');
		return { Terminal, SerializeAddon, Unicode11Addon };
	})();
	return xtermModulesPromise;
}

export interface IParadisRexPaneStreamOptions {
	readonly control: ParadisRexControl;
	readonly sessionId: string;
	readonly blockId: string;
	readonly pane: string;
	/** モバイルへ送る（term チャネル）。 */
	readonly send: (mobileId: string, payload: Uint8Array) => void;
	/** 配信が終わった（ブリッジが台帳から外す）。 */
	readonly onEnded: (reason: ParadisRexClosedReason) => void;
	readonly warn: (message: string, error?: unknown) => void;
	/** 試験用: 時間の差し替え。 */
	readonly now?: () => number;
}

const encoder = new TextEncoder();

export class ParadisRexPaneStream extends Disposable {
	private readonly subscribers = new Map<string, ISubscriber>();
	private socket: wsTypes.WebSocket | undefined;
	private decoder: ParadisRexStreamDecoder | undefined;
	private token: Uint8Array | undefined;
	private received = 0;
	private lastOutputAt = 0;
	private outputCount = 0;
	/** 寸法が変わった回数（読んだ画面が今の寸法のものかを見る）。 */
	private resizeCount = 0;
	private phase: 'connecting' | 'aligning' | 'live' | 'ended' = 'connecting';
	private held: string[] = [];
	private heldChars = 0;
	/** 揃えている間に出力を捨てた・データ接続を開き直した。揃え終えたらもう一度取り直す。 */
	private realignAgain = false;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private inputQueued = 0;
	private snapshotEnded = false;
	private snapshotEndWaiters: (() => void)[] = [];
	private cols = 0;
	private rows = 0;
	private mirror: XtermHeadless | undefined;
	private serializer: XtermSerializeAddon | undefined;
	private primaryKnown = true;
	private escapeTail = '';
	/** 今のミラーは境目が曖昧なまま作った（静まったら取り直す）。 */
	private dirty = false;
	private dirtyTimer: ReturnType<typeof setTimeout> | undefined;
	private resizeTimer: ReturnType<typeof setTimeout> | undefined;
	private aligning: Promise<void> | undefined;
	private inputChain: Promise<void> = Promise.resolve();
	private reconnectAttempt = 0;
	private readonly now: () => number;

	constructor(private readonly options: IParadisRexPaneStreamOptions) {
		super();
		this.now = options.now ?? Date.now;
		this._register(toDisposable(() => {
			// 途中の処理（データ接続の握手・揃え・つなぎ直し）は ended を見て止まる
			this.phase = 'ended';
			for (const waiter of this.snapshotEndWaiters.splice(0)) {
				waiter();
			}
			clearTimeout(this.dirtyTimer);
			clearTimeout(this.resizeTimer);
			clearTimeout(this.reconnectTimer);
			for (const subscriber of this.subscribers.values()) {
				clearTimeout(subscriber.coalesceTimer);
			}
			this.closeSocket();
			this.mirror?.dispose();
			this.mirror = undefined;
		}));
	}

	get pane(): string {
		return this.options.pane;
	}

	get sessionId(): string {
		return this.options.sessionId;
	}

	/** 配信を終えたか（`phase` の絞り込みを await の後でも効かせないため、読み直す口にする）。 */
	private get ended(): boolean {
		return this.phase === 'ended';
	}

	get subscriberCount(): number {
		return this.subscribers.size;
	}

	subscriberIds(): string[] {
		return [...this.subscribers.keys()];
	}

	/** その端末が開いている epoch（開いていなければ `undefined`）。 */
	subscriberEpoch(mobileId: string): number | undefined {
		return this.subscribers.get(mobileId)?.epoch;
	}

	/** データ接続を開き、初期画面を取る。失敗したら `onEnded` を出す。 */
	async start(): Promise<void> {
		try {
			await this.openData(false);
		} catch (error) {
			this.end(error instanceof ParadisRexCallError && error.code === 'not_found' ? 'not-found' : 'failed', error);
			return;
		}
		await this.realign();
	}

	/** モバイルが開いた（同じモバイルが新しい epoch で開き直したら、状態を作り直して初期画面を送り直す）。 */
	subscribe(mobileId: string, epoch: number, access: ParadisRexAccess): boolean {
		const previous = this.subscribers.get(mobileId);
		if (previous !== undefined) {
			clearTimeout(previous.coalesceTimer);
		}
		if (this.phase === 'ended') {
			this.sendJson(mobileId, { t: 'rex-closed', pane: this.pane, epoch, reason: 'failed' });
			return false;
		}
		const subscriber: ISubscriber = {
			mobileId, epoch, access, seq: 0, inflight: [], unackedChars: 0, ready: false,
			pending: [], pendingChars: 0, coalesceTimer: undefined, suspended: false, droppedWhileSuspended: false,
		};
		this.subscribers.set(mobileId, subscriber);
		if (this.phase === 'live') {
			void this.sendSnapshot(subscriber, true);
		}
		return true;
	}

	unsubscribe(mobileId: string): void {
		const subscriber = this.subscribers.get(mobileId);
		if (subscriber !== undefined) {
			clearTimeout(subscriber.coalesceTimer);
			this.subscribers.delete(mobileId);
		}
	}

	/** 見る権限が変わった（入力を外された・見せなくなった）。 */
	updateAccess(mobileId: string, access: ParadisRexAccess | undefined): void {
		const subscriber = this.subscribers.get(mobileId);
		if (subscriber === undefined) {
			return;
		}
		if (access === undefined) {
			this.sendJson(mobileId, { t: 'rex-closed', pane: this.pane, epoch: subscriber.epoch, reason: 'revoked' });
			this.unsubscribe(mobileId);
		} else {
			// 同じ購読者のまま書き換える（まとめ送りのタイマー・初期画面の送信がこのオブジェクトを見ている）
			subscriber.access = access;
		}
	}

	ack(mobileId: string, epoch: number, seq: number): void {
		const subscriber = this.subscribers.get(mobileId);
		if (subscriber === undefined || subscriber.epoch !== epoch) {
			return; // 古い世代の ack は捨てる
		}
		while (subscriber.inflight.length > 0 && subscriber.inflight[0].seq <= seq) {
			subscriber.unackedChars -= subscriber.inflight[0].chars;
			subscriber.inflight.shift();
		}
		if (subscriber.suspended && subscriber.unackedChars <= LOW_WATERMARK_CHARS) {
			subscriber.suspended = false;
			if (subscriber.droppedWhileSuspended) {
				subscriber.droppedWhileSuspended = false;
				// 捨てた間の出力はもう送れないので、最新の画面で追いつく
				void this.sendSnapshot(subscriber, false);
			}
		}
	}

	/** 入力を Rex へ送る。ペインごとに届いた順に 1 つずつ送る。 */
	input(mobileId: string, message: IParadisRexInputMessage): void {
		const subscriber = this.subscribers.get(mobileId);
		const reply = (ok: boolean, code?: ParadisRexInputErrorCode) => {
			try {
				this.sendJson(mobileId, { t: 'rex-input-result', pane: this.pane, id: message.id, ok, ...(code !== undefined ? { code } : {}) });
			} catch {
				// 送れなくても入力の列は止めない
			}
		};
		if (subscriber === undefined) {
			reply(false, 'not-open');
			return;
		}
		if (subscriber.epoch !== message.epoch) {
			reply(false, 'stale');
			return;
		}
		if (subscriber.access !== 'input') {
			reply(false, 'read-only');
			return;
		}
		if (this.inputQueued >= INPUT_QUEUE_MAX) {
			reply(false, 'failed');
			return;
		}
		this.inputQueued++;
		this.inputChain = this.inputChain.then(async () => {
			this.inputQueued--;
			// 待っている間に開き直された・見るだけにされた・閉じた入力は送らない
			const current = this.subscribers.get(mobileId);
			if (this.ended || current === undefined) {
				reply(false, 'not-open');
				return;
			}
			if (current.epoch !== message.epoch) {
				reply(false, 'stale');
				return;
			}
			if (current.access !== 'input') {
				reply(false, 'read-only');
				return;
			}
			try {
				await this.deliverInput(message);
				reply(true);
			} catch (error) {
				reply(false, error instanceof ParadisRexCallError && error.code === 'too_large' ? 'invalid' : 'failed');
			}
		});
	}

	private async deliverInput(message: IParadisRexInputMessage): Promise<void> {
		const target = { session_id: this.options.sessionId, block_id: this.options.blockId };
		if (message.key !== undefined) {
			const payload = paradisRexKeyEvent(message.key);
			if (payload === undefined) {
				throw new ParadisRexCallError('too_large', 400, 'unknown key');
			}
			await this.options.control.call('block.event', { ...target, event: { type: 'key', payload } });
			return;
		}
		if (message.paste !== undefined) {
			// 貼り付けは切らずに 1 回で送る（切ると bracketed paste が分かれる）。大きすぎれば断る
			await this.options.control.call('block.event', { ...target, event: { type: 'paste', payload: { text: message.paste } } });
			return;
		}
		const text = message.text ?? message.data ?? '';
		for (const chunk of this.writeChunks(text, target)) {
			await this.options.control.call('com.superlogical.terminal.write', { ...target, args: { data: chunk } });
		}
	}

	/** 書き込みを、1 通が Rex の上限に収まる大きさに切る（サロゲートの組は切らない）。 */
	private writeChunks(text: string, target: Record<string, unknown>): string[] {
		const control = this.options.control;
		const budget = control.maxMessageBytes - control.requestOverheadBytes('com.superlogical.terminal.write', { ...target, args: { data: '' } }) - WRITE_HEADROOM_BYTES;
		// JSON にすると 1 文字（UTF-16 の 1 単位）は最大 6 バイト。それで割った文字数なら必ず収まる
		const size = Math.max(1, Math.floor(budget / 6));
		const chunks: string[] = [];
		let start = 0;
		while (start < text.length) {
			let end = Math.min(text.length, start + size);
			if (end < text.length && end - start > 1 && isHighSurrogate(text.charCodeAt(end - 1))) {
				end--;
			}
			chunks.push(text.slice(start, end));
			start = end;
		}
		return chunks;
	}

	// ---- データ接続 ----

	private async openData(resume: boolean): Promise<void> {
		// チケットを先に取る（Rex はソケットを開いてから 5 秒以内の HELLO を求める）
		let hello: Uint8Array | undefined;
		if (resume && this.token !== undefined) {
			hello = paradisRexDataResume(this.token, this.received);
		} else {
			const ticket = await this.options.control.call<{ ticket?: unknown }>('data.connect', {
				session_id: this.options.sessionId, block_id: this.options.blockId, data_ref_id: 'terminal', subprotocol: 'rex.data.terminal.v1',
			});
			hello = typeof ticket.ticket === 'string' ? paradisRexDataHello(ticket.ticket) : undefined;
			if (hello === undefined) {
				throw new Error('Rex returned an unusable data ticket');
			}
		}
		if (this.ended) {
			return;
		}
		const socket = await paradisOpenRexSocket(this.options.control.socketPath, '/api/data', 'rex.data.terminal.v1');
		socket.binaryType = 'nodebuffer';
		await new Promise<void>((resolve, reject) => {
			let welcomed = false;
			const fail = (error: Error) => {
				clearTimeout(timer);
				if (this.socket === socket) {
					this.socket = undefined;
				}
				socket.terminate();
				reject(error);
			};
			const timer = setTimeout(() => fail(new Error('Rex did not answer the data handshake')), WELCOME_TIMEOUT_MS);
			socket.on('error', () => { /* close が続いて来る */ });
			socket.on('message', (raw: wsTypes.RawData) => {
				const bytes = raw instanceof Buffer ? raw : Buffer.from(raw as ArrayBuffer);
				if (!welcomed) {
					const handshake = paradisParseRexDataHandshake(bytes);
					if (handshake.kind !== 'welcome') {
						fail(new Error(handshake.kind === 'reject' ? `Rex refused the data connection (${handshake.reason})` : 'Unexpected data handshake'));
						return;
					}
					if (this.ended) {
						fail(new Error('Rex pane stream was closed'));
						return;
					}
					welcomed = true;
					clearTimeout(timer);
					this.token = handshake.token;
					if (!resume || this.decoder === undefined) {
						this.decoder = new ParadisRexStreamDecoder(handshake.nonce);
						this.received = 0;
					}
					this.reconnectAttempt = 0;
					resolve();
					return;
				}
				this.onBytes(bytes);
			});
			socket.on('close', (code: number, reason: Buffer) => {
				if (!welcomed) {
					fail(new Error(`Rex closed the data connection before welcome (${code})`));
					return;
				}
				if (this.socket === socket) {
					this.socket = undefined;
					this.onDataClosed(code, reason.toString());
				}
			});
			if (this.ended) {
				fail(new Error('Rex pane stream was closed'));
				return;
			}
			this.socket = socket;
			socket.send(hello);
		});
	}

	private closeSocket(): void {
		const socket = this.socket;
		this.socket = undefined;
		// 1000 で閉じると Rex はストリームを終える（再開を待たせない）
		socket?.close(1000);
	}

	private onDataClosed(code: number, reason: string): void {
		if (this.phase === 'ended') {
			return;
		}
		if (code === 4000 || reason === 'block closed') {
			this.end('closed');
			return;
		}
		if (!this.options.control.isOpen) {
			this.end('disconnected');
			return;
		}
		const delay = RECONNECT_DELAYS_MS[this.reconnectAttempt];
		if (delay === undefined) {
			this.end('disconnected');
			return;
		}
		this.reconnectAttempt++;
		clearTimeout(this.reconnectTimer);
		this.reconnectTimer = setTimeout(() => void this.reconnect(code === 1013), delay);
	}

	/** 切れたデータ接続をつなぎ直す。続きから読めなければ（Rex が捨てた）新しいチケットで開き直して取り直す。 */
	private async reconnect(fresh: boolean): Promise<void> {
		if (this.phase === 'ended') {
			return;
		}
		if (!fresh) {
			try {
				await this.openData(true);
				return;
			} catch {
				// 続きからは読めない。開き直す
			}
		}
		try {
			this.decoder = undefined;
			this.snapshotEnded = false;
			await this.openData(false);
			// 揃えている最中なら、その結果は切れていた間の出力が抜けている。終わった後にもう一度取り直す
			this.realignAgain = this.aligning !== undefined;
			await this.realign();
		} catch {
			this.onDataClosed(1006, '');
		}
	}

	private onBytes(bytes: Uint8Array): void {
		const decoder = this.decoder;
		if (decoder === undefined) {
			return;
		}
		this.received += bytes.length;
		for (const event of decoder.feed(bytes)) {
			if (event.kind === 'snapshot-end') {
				this.snapshotEnded = true;
				for (const waiter of this.snapshotEndWaiters.splice(0)) {
					waiter();
				}
			} else if (event.kind === 'message') {
				const message = event.message;
				if (message.type === 'resize' && message.cols !== undefined && message.rows !== undefined) {
					// 揃えている間の寸法の変化は、format の境目を曖昧にする（出力と同じに数える）
					this.lastOutputAt = this.now();
					this.outputCount++;
					this.onResize(message.cols, message.rows);
				} else if (message.type === 'child_exited') {
					this.end('exited');
					return;
				}
				// theme は使わない（色は初期画面の VT に入っている）。知らない type も読み飛ばす
			} else {
				this.lastOutputAt = this.now();
				this.outputCount++;
				if (this.phase === 'live') {
					this.applyOutput(event.data);
				} else if (this.heldChars + event.data.length <= HELD_MAX_CHARS) {
					this.held.push(event.data);
					this.heldChars += event.data.length;
				} else {
					// 持ちきれない。捨てて、揃え終えた後に取り直す
					this.held = [];
					this.heldChars = 0;
					this.realignAgain = true;
				}
			}
		}
	}

	private onResize(cols: number, rows: number): void {
		if (cols === this.cols && rows === this.rows) {
			return;
		}
		this.cols = cols;
		this.rows = rows;
		this.resizeCount++;
		const mirror = this.mirror;
		if (this.phase !== 'live' || mirror === undefined) {
			return; // 取り直しで新しい寸法のミラーを作る
		}
		// 先に流した出力を読み終えてから寸法を変える
		mirror.write('', () => {
			if (this.mirror === mirror) {
				mirror.resize(cols, rows);
			}
		});
		clearTimeout(this.resizeTimer);
		// 折り返し直しは xterm と Ghostty で違いうる（長い行・履歴）。寸法が落ち着いたら Rex の画面を取り直して送る
		// （スマホの大きさに合わせる・Mac の窓の大きさを変える、のどちらでも）
		this.resizeTimer = setTimeout(() => void this.realign(), RESIZE_SNAPSHOT_DELAY_MS);
	}

	private applyOutput(data: string): void {
		this.mirror?.write(data);
		this.escapeTail = paradisTerminalEscapeTail(this.escapeTail, data);
		for (const subscriber of this.subscribers.values()) {
			if (!subscriber.ready) {
				continue;
			}
			paradisQueueTerminalRelayOutput(
				subscriber,
				data,
				() => this.flush(subscriber),
				() => { subscriber.coalesceTimer = setTimeout(() => this.flush(subscriber), COALESCE_MS); },
			);
		}
	}

	private flush(subscriber: ISubscriber): void {
		clearTimeout(subscriber.coalesceTimer);
		subscriber.coalesceTimer = undefined;
		if (subscriber.pendingChars === 0 || this.subscribers.get(subscriber.mobileId) !== subscriber) {
			subscriber.pending = [];
			subscriber.pendingChars = 0;
			return;
		}
		const data = subscriber.pending.join('');
		subscriber.pending = [];
		subscriber.pendingChars = 0;
		const seq = ++subscriber.seq;
		subscriber.inflight.push({ seq, chars: data.length });
		subscriber.unackedChars += data.length;
		this.sendData(subscriber, seq, data, false);
		if (subscriber.unackedChars > PARADIS_REX_MAX_UNACKED_CHARS) {
			subscriber.suspended = true;
		}
	}

	// ---- 初期画面 ----

	/** format を取り直してミラーを作り直し、開いている全員へ初期画面を送る。 */
	private realign(): Promise<void> {
		this.aligning ??= this.align()
			.catch(error => this.end(error instanceof ParadisRexCallError && error.code === 'not_found' ? 'closed' : 'failed', error))
			.finally(() => {
				this.aligning = undefined;
				if (this.realignAgain && !this.ended) {
					this.realignAgain = false;
					// 出し続けるペインで取り直しが止まらないよう、曖昧だったときと同じ回数・間隔に抑える
					this.scheduleDirtyResync();
				}
			});
		return this.aligning;
	}

	private async align(): Promise<void> {
		if (this.ended) {
			return;
		}
		this.phase = 'aligning';
		this.held = [];
		this.heldChars = 0;
		this.realignAgain = false;
		await this.waitSnapshotEnd();
		let clean = false;
		let content = '';
		let resizeCountAtRead = this.resizeCount;
		for (let attempt = 1; attempt <= ALIGN_ATTEMPTS && !this.ended; attempt++) {
			await this.waitQuiet();
			const countAtRequest = this.outputCount;
			const heldAtRequest = this.held.length;
			resizeCountAtRead = this.resizeCount;
			content = await this.readFormat();
			await delay(ALIGN_GRACE_MS);
			if (this.outputCount === countAtRequest) {
				// 頼む前に届いた出力は format に入っている
				this.held = [];
				this.heldChars = 0;
				clean = true;
				break;
			}
			if (attempt === ALIGN_ATTEMPTS) {
				// 静かにならない。頼んだ後の出力を重ねて書く（format に入っていれば 1 行ずれる）。静まったら取り直す
				this.held = this.held.slice(heldAtRequest);
				this.heldChars = this.held.reduce((sum, data) => sum + data.length, 0);
				break;
			}
			// 取り直す。頼む前の出力は次の format に入るので持たない
			this.held = [];
			this.heldChars = 0;
		}
		if (this.ended) {
			return;
		}
		if (this.cols <= 0 || this.rows <= 0) {
			const size = await this.options.control.call<{ columns?: number; rows?: number }>('com.superlogical.terminal.size', { session_id: this.options.sessionId, block_id: this.options.blockId, args: {} });
			this.cols = size.columns ?? 80;
			this.rows = size.rows ?? 24;
			if (this.ended) {
				return;
			}
		}
		await this.buildMirror(content);
		if (this.ended) {
			return;
		}
		const kept = this.held;
		this.held = [];
		this.heldChars = 0;
		this.escapeTail = '';
		this.phase = 'live';
		for (const data of kept) {
			this.applyOutput(data);
		}
		if (clean) {
			this.dirty = false;
		} else {
			this.scheduleDirtyResync();
		}
		if (this.resizeCount !== resizeCountAtRead) {
			// 画面を読んだ後、ミラーを作る間に寸法が変わった（履歴の長いペインを開いた直後に、スマホの大きさに合わせたとき）。
			// 出力が続くペインでも前の寸法のまま残さないよう、すぐ取り直す
			clearTimeout(this.resizeTimer);
			this.resizeTimer = setTimeout(() => void this.realign(), RESIZE_SNAPSHOT_DELAY_MS);
		}
		for (const subscriber of this.subscribers.values()) {
			void this.sendSnapshot(subscriber, !subscriber.ready);
		}
	}

	private waitSnapshotEnd(): Promise<void> {
		if (this.snapshotEnded) {
			return Promise.resolve();
		}
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Rex did not finish the terminal snapshot')), SNAPSHOT_END_TIMEOUT_MS);
			this.snapshotEndWaiters.push(() => {
				clearTimeout(timer);
				resolve();
			});
		});
	}

	private async waitQuiet(): Promise<void> {
		const started = this.now();
		while (!this.ended && this.now() - this.lastOutputAt < QUIET_MS && this.now() - started < QUIET_WAIT_MAX_MS) {
			await delay(10);
		}
	}

	/** 画面と履歴を VT で読む（大きいときは Rex が預かった残りを続けて読む）。 */
	private async readFormat(): Promise<string> {
		const target = { session_id: this.options.sessionId, block_id: this.options.blockId };
		const first = await this.options.control.call<{ content?: unknown; id?: unknown; eof?: unknown }>('com.superlogical.terminal.format', {
			...target,
			args: {
				format: 'vt', max_bytes: FORMAT_CHUNK_BYTES,
				extra_charsets: true, extra_cursor: true, extra_keyboard: true, extra_kitty_keyboard: true, extra_modes: true,
				extra_palette: true, extra_protection: true, extra_scrolling_region: true, extra_style: true, extra_tabstops: true,
			},
		});
		let content = typeof first.content === 'string' ? first.content : '';
		if (typeof first.id === 'number' && first.eof !== true) {
			const parts = [content];
			let offset = Buffer.byteLength(content, 'utf8');
			for (; ;) {
				const next = await this.options.control.call<{ data?: unknown; eof?: unknown }>('com.superlogical.terminal.blob_read', { ...target, args: { id: first.id, offset, max_bytes: FORMAT_CHUNK_BYTES } });
				if (this.ended) {
					throw new Error('Rex pane stream was closed');
				}
				const data = typeof next.data === 'string' ? next.data : '';
				parts.push(data);
				offset += Buffer.byteLength(data, 'utf8');
				if (offset > FORMAT_MAX_BYTES) {
					throw new Error('Rex terminal screen and scrollback are too large');
				}
				if (next.eof === true || data.length === 0) {
					break;
				}
			}
			content = parts.join('');
		}
		return content;
	}

	private async buildMirror(content: string): Promise<void> {
		const { Terminal, SerializeAddon, Unicode11Addon } = await xtermModules();
		if (this.ended) {
			return;
		}
		this.mirror?.dispose();
		const mirror = new Terminal({ cols: this.cols, rows: this.rows, scrollback: SNAPSHOT_SCROLLBACK_ROWS, allowProposedApi: true });
		const unicode = new Unicode11Addon();
		mirror.loadAddon(unicode);
		mirror.unicode.activeVersion = '11';
		const serializer = new SerializeAddon();
		mirror.loadAddon(serializer);
		this.mirror = mirror;
		this.serializer = serializer;
		await new Promise<void>(resolve => mirror.write(content, resolve));
		// 代替画面のまま取ったら、通常の画面（その下の履歴）は分からない。抜けたら取り直す
		this.primaryKnown = mirror.buffer.active.type === 'normal';
		mirror.buffer.onBufferChange(buffer => {
			if (this.mirror === mirror && buffer.type === 'normal' && !this.primaryKnown) {
				this.primaryKnown = true;
				void this.realign();
			}
		});
	}

	/**
	 * 境目が曖昧だった画面を、出力が途切れたときに取り直す。出し続ける間は待ち続け（回数で打ち切らない。
	 * 打ち切ると止まった後もずれたままになる）、2 秒ごとに途切れたかを見る。
	 */
	private scheduleDirtyResync(): void {
		this.dirty = true;
		if (this.dirtyTimer !== undefined) {
			return;
		}
		this.dirtyTimer = setTimeout(() => {
			this.dirtyTimer = undefined;
			if (!this.dirty || this.ended || this.subscribers.size === 0) {
				return;
			}
			if (this.phase === 'live' && this.now() - this.lastOutputAt >= DIRTY_RESYNC_QUIET_MS) {
				void this.realign();
			} else {
				this.scheduleDirtyResync();
			}
		}, DIRTY_RESYNC_DELAY_MS);
	}

	/** そのモバイルへ今のミラーの画面を送る（初めてなら `rex-opened` を先に送る）。 */
	private async sendSnapshot(subscriber: ISubscriber, opened: boolean): Promise<void> {
		const mirror = this.mirror;
		const serializer = this.serializer;
		if (mirror === undefined || serializer === undefined || this.phase !== 'live') {
			return;
		}
		// 流した出力を読み終えてから撮る（撮った後の出力だけを続けて送る）
		await new Promise<void>(resolve => mirror.write('', resolve));
		if (this.subscribers.get(subscriber.mobileId) !== subscriber || this.mirror !== mirror || this.phase !== 'live') {
			return;
		}
		let data = serializer.serialize({ scrollback: SNAPSHOT_SCROLLBACK_ROWS });
		if (data.length > SNAPSHOT_MAX_CHARS) {
			data = serializer.serialize({ scrollback: SNAPSHOT_FALLBACK_SCROLLBACK_ROWS });
		}
		data = paradisResetPenAtAltBuffer(data);
		if (opened) {
			this.sendJson(subscriber.mobileId, { t: 'rex-opened', pane: this.pane, epoch: subscriber.epoch, access: subscriber.access, cols: mirror.cols, rows: mirror.rows });
		}
		// 画面に入った出力は捨てる。途中で切れた制御の列だけは次の出力の頭に付ける
		clearTimeout(subscriber.coalesceTimer);
		subscriber.coalesceTimer = undefined;
		subscriber.pending = this.escapeTail.length > 0 ? [this.escapeTail] : [];
		subscriber.pendingChars = this.escapeTail.length;
		subscriber.droppedWhileSuspended = false;
		const seq = ++subscriber.seq;
		// 初期画面は未 ack に数えない（今のターミナルと同じ。数えると送った直後に止まる）
		subscriber.inflight.push({ seq, chars: 0 });
		subscriber.ready = true;
		this.sendData(subscriber, seq, data, true, mirror.cols, mirror.rows);
	}

	private sendData(subscriber: ISubscriber, seq: number, data: string, snapshot: boolean, cols?: number, rows?: number): void {
		const payload = paradisEncodeBinaryTerminalData({
			terminalKey: this.pane, epoch: subscriber.epoch, seq,
			...(snapshot ? { snapshot: true as const, cols, rows, unicode: '11' } : {}),
		}, data);
		if (payload !== undefined) {
			this.options.send(subscriber.mobileId, payload);
		} else {
			// 2 進にできない（壊れた UTF-16）ときは、今のターミナルと同じ JSON の data で送る（アプリは同じ形として読む）
			const message = { t: 'data', terminalKey: this.pane, epoch: subscriber.epoch, seq, data, ...(snapshot ? { snapshot: true, cols, rows, unicode: '11' } : {}) };
			this.options.send(subscriber.mobileId, encoder.encode(JSON.stringify(message)));
		}
	}

	private sendJson(mobileId: string, message: ParadisRexServerMessage): void {
		this.options.send(mobileId, encoder.encode(JSON.stringify(message)));
	}

	/** 配信を終える。開いている全員へ理由を送る。 */
	end(reason: ParadisRexClosedReason, error?: unknown): void {
		if (this.phase === 'ended') {
			return;
		}
		this.phase = 'ended';
		if (error !== undefined && reason === 'failed') {
			// 中身（出力・チケット・ID）は載せない。種類だけ
			this.options.warn('[paradisRexBridge] pane stream failed', error instanceof ParadisRexCallError ? error.code : (error as Error)?.name);
		}
		for (const waiter of this.snapshotEndWaiters.splice(0)) {
			waiter();
		}
		for (const subscriber of this.subscribers.values()) {
			this.sendJson(subscriber.mobileId, { t: 'rex-closed', pane: this.pane, epoch: subscriber.epoch, reason });
			clearTimeout(subscriber.coalesceTimer);
		}
		this.subscribers.clear();
		this.closeSocket();
		this.options.onEnded(reason);
	}
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}
