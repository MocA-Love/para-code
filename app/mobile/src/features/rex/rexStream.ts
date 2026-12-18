// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { TermStreamEvent } from '../../store.js';
import type { RexStreamPhase } from './rex.js';

/**
 * 開いた Rex のペインへの配信（初期画面 → ライブの出力）を受けて、ターミナルの表示（`TermView`）へ流す台帳。
 * 通信には触らない純粋な状態機械で、送る口（`RexStreamTransport`）は外から渡す（`rexStore.ts` がリレーにつなぐ）。
 *
 * Para Code のターミナルの配信（`store.ts` の `termStreams`）とは**別に持つ**。同じ台帳に入れると、ターミナルの
 * 幅の申告（`sendTerminalViewport`）が Rex のペインにも送られ、Mac 側の Rex の大きさを変えてしまうため。
 *
 *  - 開くたび（`hold`・つなぎ直し）に新しい世代（epoch）を採番し、それと違う世代の受信は捨てる
 *  - 初期画面（snapshot）が届くまでは前の画面を残す（つなぎ直しの間に空の画面へ戻さない）
 *  - 番号（seq）が飛んだら取り直す（欠けたまま描き続けない）
 *  - 最後に見ていた人が手放したときだけ配信を止める（同じペインを 2 枚の画面で開いても片方で止めない）
 */

/** 入力 1 回ぶん。どれも積み置かず、届かなければ false。 */
export type RexInput =
	| { readonly kind: 'text'; readonly text: string; readonly execute: boolean }
	| { readonly kind: 'keys'; readonly data: string }
	| { readonly kind: 'arrow'; readonly key: 'up' | 'down' | 'left' | 'right' };

/** ペインの鍵（PC・ホスト・ペイン）。 */
export interface RexPaneRef {
	readonly pcId: string;
	readonly hostId: string;
	readonly paneId: string;
}

/**
 * 入力の結果。`partial` は、2 段に分かれる入力（貼り付け → Enter）の途中までが届いたもの（貼り付けは届いたので、
 * 同じ文字をもう一度送ると二重に貼り付く）。
 */
export type RexInputResult = 'sent' | 'partial' | 'failed';

/**
 * 送る口。`attach` は送れなければ false（つながっていない）。`input` の `epoch` は開いたときの世代（PC は違えば断る）。
 * `isCurrent` は、入力の途中で取り直し（新しい世代）が入っていないか。false になったら残りを送らない。
 */
export interface RexStreamTransport {
	attach(ref: RexPaneRef, epoch: number): boolean;
	detach(ref: RexPaneRef): void;
	input(ref: RexPaneRef, input: RexInput, epoch: number, isCurrent: () => boolean): Promise<RexInputResult>;
}

/** PC から届く配信 1 つ（`rexWire.ts` が読み替えたもの）。 */
export type RexStreamFrame =
	| { readonly kind: 'snapshot'; readonly epoch: number; readonly seq?: number; readonly data: string; readonly cols?: number; readonly rows?: number }
	| { readonly kind: 'data'; readonly epoch: number; readonly seq?: number; readonly data: string }
	| { readonly kind: 'closed'; readonly epoch?: number }
	| { readonly kind: 'failed'; readonly epoch?: number };

/** 画面が読む様子。 */
export interface RexStreamStatus {
	readonly phase: RexStreamPhase;
	readonly hadSnapshot: boolean;
}

export const REX_STREAM_IDLE: RexStreamStatus = { phase: 'idle', hadSnapshot: false };

/** 取り直しに備えて残す出力の上限（文字数）。超えたら初期画面からの列を捨て、次の取り直しを待つ。 */
const CACHE_LIMIT_CHARS = 2_000_000;

interface StreamEntry {
	readonly ref: RexPaneRef;
	holds: number;
	epoch: number;
	lastSeq: number | undefined;
	status: RexStreamStatus;
	readonly listeners: Set<(event: TermStreamEvent) => void>;
	cache: { events: TermStreamEvent[]; chars: number } | undefined;
}

export function rexPaneKey(ref: RexPaneRef): string {
	return `${ref.pcId}\u0000${ref.hostId}\u0000${ref.paneId}`;
}

export class RexStreams {
	private readonly entries = new Map<string, StreamEntry>();
	private epochCounter = 0;

	constructor(
		private readonly transport: RexStreamTransport,
		/** 様子が変わったら呼ぶ（画面の再描画用）。 */
		private readonly onStatus: (key: string, status: RexStreamStatus) => void,
	) { }

	/** 画面がペインを開いた。返り値を呼ぶと手放す。 */
	hold(ref: RexPaneRef): () => void {
		const entry = this.ensure(ref);
		entry.holds++;
		if (entry.holds === 1) {
			this.attach(entry);
		}
		let released = false;
		return () => {
			if (released) {
				return;
			}
			released = true;
			entry.holds--;
			if (entry.holds === 0) {
				this.transport.detach(entry.ref);
				// 世代を進めて、止めた後に届く残りを捨てる。画面は残す（開き直したときすぐ出す）
				entry.epoch = ++this.epochCounter;
				this.setStatus(entry, { phase: 'idle', hadSnapshot: entry.status.hadSnapshot });
				this.forgetIfUnused(entry);
			}
		};
	}

	/** 開いているペインを取り直す（つなぎ直したとき・表示が欠けを見つけたとき）。 */
	resync(ref: RexPaneRef): void {
		const entry = this.entries.get(rexPaneKey(ref));
		if (entry !== undefined && entry.holds > 0) {
			this.attach(entry);
		}
	}

	/** 開いている全部のペインを取り直す（PC とつながり直したとき）。 */
	resyncAll(pcId: string): void {
		for (const entry of this.entries.values()) {
			if (entry.ref.pcId === pcId && entry.holds > 0) {
				this.attach(entry);
			}
		}
	}

	/** PC から届いた配信。 */
	receive(ref: RexPaneRef, frame: RexStreamFrame): void {
		const entry = this.entries.get(rexPaneKey(ref));
		if (entry === undefined || entry.holds === 0) {
			return;
		}
		if (frame.epoch !== undefined && frame.epoch !== entry.epoch) {
			return;
		}
		switch (frame.kind) {
			case 'snapshot': {
				entry.lastSeq = frame.seq;
				const event: TermStreamEvent = { kind: 'snapshot', data: frame.data, ...(frame.cols !== undefined ? { cols: frame.cols } : {}), ...(frame.rows !== undefined ? { rows: frame.rows } : {}) };
				entry.cache = { events: [event], chars: frame.data.length };
				this.emit(entry, event);
				this.setStatus(entry, { phase: 'live', hadSnapshot: true });
				return;
			}
			case 'data': {
				if (entry.status.phase !== 'live') {
					// 初期画面より前のライブの出力は初期画面に含まれるので捨てる
					return;
				}
				if (frame.seq !== undefined && entry.lastSeq !== undefined && frame.seq !== entry.lastSeq + 1) {
					if (frame.seq <= entry.lastSeq) {
						return;
					}
					// 欠けた。取り直す（前の画面は残したまま）
					this.attach(entry);
					return;
				}
				if (frame.seq !== undefined) {
					entry.lastSeq = frame.seq;
				}
				const event: TermStreamEvent = { kind: 'data', data: frame.data };
				if (entry.cache !== undefined) {
					entry.cache.events.push(event);
					entry.cache.chars += frame.data.length;
					if (entry.cache.chars > CACHE_LIMIT_CHARS) {
						entry.cache = undefined;
					}
				}
				this.emit(entry, event);
				return;
			}
			case 'closed':
				this.emit(entry, { kind: 'exit' });
				this.setStatus(entry, { phase: 'closed', hadSnapshot: entry.status.hadSnapshot });
				return;
			case 'failed':
				this.setStatus(entry, { phase: 'failed', hadSnapshot: entry.status.hadSnapshot });
				return;
		}
	}

	/** 表示の購読。今までの初期画面と続きをすぐ流してから、以後の出力を流す。 */
	subscribe(ref: RexPaneRef, listener: (event: TermStreamEvent) => void): () => void {
		const entry = this.ensure(ref);
		entry.listeners.add(listener);
		for (const event of entry.cache?.events ?? []) {
			listener(event);
		}
		return () => {
			entry.listeners.delete(listener);
			this.forgetIfUnused(entry);
		};
	}

	/** 開いている人も見ている表示も無くなったペインは台帳から外す（閉じたペインの出力を持ち続けない）。 */
	private forgetIfUnused(entry: StreamEntry): void {
		const key = rexPaneKey(entry.ref);
		if (entry.holds === 0 && entry.listeners.size === 0 && this.entries.get(key) === entry) {
			this.entries.delete(key);
			this.onStatus(key, REX_STREAM_IDLE);
		}
	}

	/** 入力を送る（積み置かない）。開いていないペインには送らない。 */
	input(ref: RexPaneRef, input: RexInput): Promise<RexInputResult> {
		const entry = this.entries.get(rexPaneKey(ref));
		if (entry === undefined || entry.holds === 0 || entry.status.phase !== 'live') {
			return Promise.resolve('failed');
		}
		const epoch = entry.epoch;
		return this.transport.input(ref, input, epoch, () => entry.holds > 0 && entry.epoch === epoch && entry.status.phase === 'live');
	}

	status(ref: RexPaneRef): RexStreamStatus {
		return this.entries.get(rexPaneKey(ref))?.status ?? REX_STREAM_IDLE;
	}

	private attach(entry: StreamEntry): void {
		entry.epoch = ++this.epochCounter;
		entry.lastSeq = undefined;
		const sent = this.transport.attach(entry.ref, entry.epoch);
		this.setStatus(entry, { phase: sent ? 'attaching' : 'failed', hadSnapshot: entry.status.hadSnapshot });
	}

	private emit(entry: StreamEntry, event: TermStreamEvent): void {
		for (const listener of entry.listeners) {
			listener(event);
		}
	}

	private setStatus(entry: StreamEntry, status: RexStreamStatus): void {
		if (entry.status.phase === status.phase && entry.status.hadSnapshot === status.hadSnapshot) {
			return;
		}
		entry.status = status;
		this.onStatus(rexPaneKey(entry.ref), status);
	}

	private ensure(ref: RexPaneRef): StreamEntry {
		const key = rexPaneKey(ref);
		let entry = this.entries.get(key);
		if (entry === undefined) {
			entry = { ref, holds: 0, epoch: 0, lastSeq: undefined, status: REX_STREAM_IDLE, listeners: new Set(), cache: undefined };
			this.entries.set(key, entry);
		}
		return entry;
	}
}
