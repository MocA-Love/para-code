// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { PARADIS_REX_DATA_ENCODING, PARADIS_REX_MAX_UNACKED_CHARS, paradisParseRexPaneKey, paradisParseRexServerMessage } from '@para/protocol';
import { onRexMessage, pcHasCapabilityFor, sendRexMessage, useAppStore } from '../../appState.js';
import { PcCapability, pcHasCapability } from '../../pcCompat.js';
import { receiveRexFrame, receiveRexState, resyncRexPanesOf, setRexRefresher, setRexTransport } from './rexStore.js';
import type { RexPaneRef } from './rexStream.js';
import { rexClosedFrame, rexInputBodies, rexStateFromList } from './rexWireMap.js';

/**
 * Rex 連携の通信（rex.terminal.v1。取り決めは `paradisRexProtocol.ts`）と、画面の形（`rex.ts`）の読み替え。
 *
 *  - 経路は今の term チャネル。JSON は `t` が `rex-` で始まり、出力は今のターミナルと同じ 2 進の形で鍵が `rex:` で始まる
 *  - 一覧は `rex-watch` で購読する（PC の画面・ペインの画面が出ている間だけ）。つながり直したら購読し直し、
 *    開いているペインは新しい世代で取り直す
 *  - 入力は積み置かない（`sendRexMessage` は切断中なら送らない）。PC の `rex-input-result` を待って成否を返す
 *
 * 画面と店（`rexStore.ts`）は通信の形を知らない。PC の形が変わったらこのファイルだけを直す。
 */

/** PC が Rex 連携に対応している印（capability）。 */
export const REX_CAPABILITY = PcCapability.RexTerminal;

/** 入力の結果を待つ時間。過ぎたら届かなかったとみなす（入力欄の文字は残る）。 */
const INPUT_RESULT_TIMEOUT_MS = 10_000;
/** 受け取った出力をまとめて ack する量と間隔。PC は未 ack が上限を超えると送るのを止める。 */
const ACK_EVERY_CHARS = Math.floor(PARADIS_REX_MAX_UNACKED_CHARS / 4);
const ACK_DELAY_MS = 200;

// ---- つなぎ込み ----

interface OpenedPane {
	epoch: number;
	cols?: number;
	rows?: number;
	lastSeq?: number;
	unacked: number;
	ackTimer?: ReturnType<typeof setTimeout>;
}

const opened = new Map<string, OpenedPane>();
const pendingInputs = new Map<string, (ok: boolean) => void>();
const lastRev = new Map<string, number>();
const watchHolds = new Map<string, number>();
let inputCounter = 0;
let started = false;

/** その PC が Rex 連携に対応しているか（見ていない PC も、そのコントローラが最後に受けた広告で判断する）。 */
function supported(pcId: string): boolean {
	return pcHasCapabilityFor(pcId, REX_CAPABILITY);
}

function openKey(pcId: string, pane: string): string {
	return `${pcId}\u0000${pane}`;
}

function sendAck(pcId: string, pane: string, entry: OpenedPane): void {
	if (entry.ackTimer !== undefined) {
		clearTimeout(entry.ackTimer);
		entry.ackTimer = undefined;
	}
	entry.unacked = 0;
	if (entry.lastSeq !== undefined) {
		sendRexMessage(pcId, { t: 'rex-ack', pane, epoch: entry.epoch, seq: entry.lastSeq });
	}
}

function receiveData(pcId: string, message: { terminalKey: string; data?: unknown; epoch?: unknown; seq?: unknown; snapshot?: unknown; cols?: unknown; rows?: unknown }): void {
	const key = paradisParseRexPaneKey(message.terminalKey);
	const entry = opened.get(openKey(pcId, message.terminalKey));
	if (key === undefined || entry === undefined || typeof message.data !== 'string' || typeof message.epoch !== 'number' || message.epoch !== entry.epoch) {
		return;
	}
	const seq = typeof message.seq === 'number' ? message.seq : undefined;
	const ref: RexPaneRef = { pcId, hostId: key.hostId, paneId: message.terminalKey };
	if (message.snapshot === true) {
		const cols = typeof message.cols === 'number' ? message.cols : entry.cols;
		const rows = typeof message.rows === 'number' ? message.rows : entry.rows;
		receiveRexFrame(ref, { kind: 'snapshot', epoch: entry.epoch, data: message.data, ...(seq !== undefined ? { seq } : {}), ...(cols !== undefined ? { cols } : {}), ...(rows !== undefined ? { rows } : {}) });
	} else {
		receiveRexFrame(ref, { kind: 'data', epoch: entry.epoch, data: message.data, ...(seq !== undefined ? { seq } : {}) });
	}
	entry.lastSeq = seq ?? entry.lastSeq;
	entry.unacked += message.data.length;
	if (message.snapshot === true || entry.unacked >= ACK_EVERY_CHARS) {
		sendAck(pcId, message.terminalKey, entry);
	} else if (entry.ackTimer === undefined) {
		const key = openKey(pcId, message.terminalKey);
		entry.ackTimer = setTimeout(() => {
			entry.ackTimer = undefined;
			// 取り直し・閉じた後の古い世代の ack は送らない
			if (opened.get(key) === entry) {
				sendAck(pcId, message.terminalKey, entry);
			}
		}, ACK_DELAY_MS);
	}
}

function receive(pcId: string, raw: unknown): void {
	if (typeof raw !== 'object' || raw === null) {
		return;
	}
	const record = raw as { t?: unknown; terminalKey?: unknown };
	if (record.t === 'data' && typeof record.terminalKey === 'string') {
		receiveData(pcId, record as { terminalKey: string });
		return;
	}
	const message = paradisParseRexServerMessage(raw);
	if (message === undefined) {
		return;
	}
	switch (message.t) {
		case 'rex-list': {
			const previous = lastRev.get(pcId);
			if (previous !== undefined && message.rev <= previous) {
				return;
			}
			lastRev.set(pcId, message.rev);
			receiveRexState(pcId, rexStateFromList(message));
			return;
		}
		case 'rex-opened': {
			const entry = opened.get(openKey(pcId, message.pane));
			if (entry !== undefined && entry.epoch === message.epoch) {
				entry.cols = message.cols;
				entry.rows = message.rows;
			}
			return;
		}
		case 'rex-closed': {
			const key = paradisParseRexPaneKey(message.pane);
			if (key !== undefined) {
				receiveRexFrame({ pcId, hostId: key.hostId, paneId: message.pane }, rexClosedFrame(message.reason, message.epoch));
			}
			// 連携がオフ・許可が外れた・Rex が止まったなら、一覧も取り直す（理由に合わせた案内を出すため）
			if (message.reason !== 'exited' && message.reason !== 'closed' && message.reason !== 'not-found') {
				refreshWatch(pcId);
			}
			return;
		}
		case 'rex-input-result': {
			const resolve = pendingInputs.get(message.id);
			if (resolve !== undefined) {
				pendingInputs.delete(message.id);
				resolve(message.ok);
			}
			return;
		}
	}
}

function sendInput(ref: RexPaneRef, epoch: number, body: object): Promise<boolean> {
	const id = `rex-${Date.now().toString(36)}-${++inputCounter}`;
	if (!sendRexMessage(ref.pcId, { t: 'rex-input', pane: ref.paneId, epoch, id, ...body })) {
		return Promise.resolve(false);
	}
	return new Promise(resolve => {
		const timer = setTimeout(() => {
			pendingInputs.delete(id);
			resolve(false);
		}, INPUT_RESULT_TIMEOUT_MS);
		pendingInputs.set(id, ok => {
			clearTimeout(timer);
			resolve(ok);
		});
	});
}

function refreshWatch(pcId: string): void {
	if ((watchHolds.get(pcId) ?? 0) > 0 && supported(pcId)) {
		sendRexMessage(pcId, { t: 'rex-watch', on: true });
	}
}

/** PC とつながり直した（または Rex 連携の広告が届いた）とき、一覧を購読し直し、開いているペインを取り直す。 */
function onLive(pcId: string): void {
	lastRev.delete(pcId);
	refreshWatch(pcId);
	resyncRexPanesOf(pcId);
}

/** 受け口と送る口をつなぐ（何度呼んでも 1 回だけ）。 */
export function startRexWire(): void {
	if (started) {
		return;
	}
	started = true;
	onRexMessage(receive);
	setRexTransport({
		attach: (ref, epoch) => {
			if (!supported(ref.pcId)) {
				return false;
			}
			const key = openKey(ref.pcId, ref.paneId);
			const previous = opened.get(key);
			if (previous?.ackTimer !== undefined) {
				clearTimeout(previous.ackTimer);
			}
			opened.set(key, { epoch, unacked: 0 });
			return sendRexMessage(ref.pcId, { t: 'rex-open', pane: ref.paneId, epoch, dataEncoding: PARADIS_REX_DATA_ENCODING });
		},
		detach: ref => {
			const key = openKey(ref.pcId, ref.paneId);
			const entry = opened.get(key);
			if (entry?.ackTimer !== undefined) {
				clearTimeout(entry.ackTimer);
			}
			opened.delete(key);
			sendRexMessage(ref.pcId, { t: 'rex-close', pane: ref.paneId });
		},
		input: async (ref, input, epoch, isCurrent) => {
			// 複数に分かれる入力（貼り付け → Enter）は順に送る。途中で断られた・取り直し（新しい世代）が入ったら、
			// 残りは送らない（古い世代の Enter を新しい画面へ流さない）
			let sent = 0;
			for (const body of rexInputBodies(input)) {
				if (!isCurrent() || !await sendInput(ref, epoch, body)) {
					return sent === 0 ? 'failed' : 'partial';
				}
				sent++;
			}
			return 'sent';
		},
	});
	setRexRefresher(refreshWatch);
	// つながった（オンライン・セッションの取り決めの準備ができた・広告が届いた）瞬間を拾う
	let wasLive = false;
	let livePc: string | undefined;
	useAppStore.subscribe(state => {
		const pcId = state.activePcId;
		const live = pcId !== undefined && state.connection === 'online' && state.pcOnline && state.sessionProtocolReady && pcHasCapability(state.workspace, REX_CAPABILITY);
		if (live && (!wasLive || livePc !== pcId) && pcId !== undefined) {
			wasLive = true;
			livePc = pcId;
			onLive(pcId);
		} else if (!live) {
			wasLive = false;
		}
	});
}

/** Rex の一覧を購読する（画面が出ている間）。返り値で手放す。最後の 1 人が手放したら購読をやめる。 */
export function holdRexWatch(pcId: string): () => void {
	startRexWire();
	const count = (watchHolds.get(pcId) ?? 0) + 1;
	watchHolds.set(pcId, count);
	if (count === 1) {
		refreshWatch(pcId);
	}
	let released = false;
	return () => {
		if (released) {
			return;
		}
		released = true;
		const next = (watchHolds.get(pcId) ?? 1) - 1;
		if (next <= 0) {
			watchHolds.delete(pcId);
			if (supported(pcId)) {
				sendRexMessage(pcId, { t: 'rex-watch', on: false });
			}
		} else {
			watchHolds.set(pcId, next);
		}
	};
}
