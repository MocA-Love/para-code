// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { AppState as RNAppState } from 'react-native';
import { PARADIS_REX_DATA_ENCODING, PARADIS_REX_MAX_UNACKED_CHARS, paradisParseRexPaneKey, paradisParseRexServerMessage } from '@para/protocol';
import { onRexMessage, pcHasCapabilityFor, sendRexMessage, useAppStore } from '../../appState.js';
import { PcCapability, pcHasCapability } from '../../pcCompat.js';
import { REX_FIT_REPLY_TIMEOUT_MS, REX_FIT_RESENDS, REX_FIT_SEND_DELAY_MS, rexFitTakesOver, rexFitYieldOf } from './rexFit.js';
import { receiveRexFit, receiveRexFrame, receiveRexState, resyncRexPanesOf, setRexFitter, setRexRefresher, setRexTransport, useRexStore } from './rexStore.js';
import { rexPaneKey, type RexPaneRef } from './rexStream.js';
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
/** PC が「スマホの大きさに合わせる」に対応している印。 */
export const REX_FIT_CAPABILITY = PcCapability.RexFit;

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
/** スマホの大きさに合わせたいペイン（`openKey` ごと）。最後に測った寸法を持つ（譲った後に取り直すときに使う）。 */
interface FitWant {
	readonly ref: RexPaneRef;
	cols: number;
	rows: number;
	timer?: ReturnType<typeof setTimeout>;
	/** アプリが裏から前面に戻ってから、まだ PC の返事が無い。切れていたら、つながって開き直したときに取り直す。 */
	returned?: boolean;
	/** PC の返事を待っている。 */
	replyTimer?: ReturnType<typeof setTimeout>;
}
const fitWants = new Map<string, FitWant>();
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

/** 合わせたい寸法を PC へ送る（開いていて、PC が対応しているときだけ。譲った後は `takeover` のときだけ）。 */
function sendFit(key: string, chosen: boolean, resends = REX_FIT_RESENDS): void {
	const want = fitWants.get(key);
	if (want === undefined) {
		return;
	}
	clearTimeout(want.timer);
	want.timer = undefined;
	const entry = opened.get(key);
	if (entry === undefined || !pcHasCapabilityFor(want.ref.pcId, REX_FIT_CAPABILITY)) {
		return;
	}
	const status = useRexStore.getState().fits[rexPaneKey(want.ref)];
	const takeover = rexFitTakesOver({ chosen, returned: want.returned === true, status });
	if (rexFitYieldOf(status) !== undefined && !takeover) {
		return;
	}
	clearTimeout(want.replyTimer);
	want.replyTimer = undefined;
	if (!sendRexMessage(want.ref.pcId, { t: 'rex-fit', pane: want.ref.paneId, epoch: entry.epoch, cols: want.cols, rows: want.rows, ...(takeover ? { takeover: true } : {}) })) {
		return;
	}
	want.replyTimer = setTimeout(() => {
		want.replyTimer = undefined;
		// 開き直した（新しい世代）・閉じた・裏にいるなら、そちらで頼み直す
		if (fitWants.get(key) !== want || opened.get(key) !== entry || RNAppState.currentState !== 'active') {
			return;
		}
		if (resends > 0) {
			sendFit(key, chosen, resends - 1);
		} else {
			receiveRexFit(want.ref, { holder: 'none', reason: 'failed' });
		}
	}, REX_FIT_REPLY_TIMEOUT_MS);
}

/** 頼んだ・返事を待っている分をやめる。 */
function clearFitTimers(want: FitWant | undefined): void {
	clearTimeout(want?.timer);
	clearTimeout(want?.replyTimer);
}

/**
 * 画面から: 合わせたい寸法（`undefined` でやめる）。`takeover` は譲った後に選び直したとき（最後に測った寸法で送る）。
 * `forget` は画面が閉じた（PC へは送らない。閉じる `rex-close` で PC が手放す）。
 */
function requestFit(ref: RexPaneRef, grid: { readonly cols: number; readonly rows: number } | undefined, takeover: boolean, forget = false): void {
	const key = openKey(ref.pcId, ref.paneId);
	const want = fitWants.get(key);
	if (forget) {
		clearFitTimers(want);
		fitWants.delete(key);
		receiveRexFit(ref, undefined);
		return;
	}
	if (takeover) {
		if (want !== undefined) {
			sendFit(key, true);
		}
		return;
	}
	if (grid === undefined) {
		if (want === undefined) {
			return;
		}
		clearFitTimers(want);
		fitWants.delete(key);
		if (opened.has(key)) {
			sendRexMessage(ref.pcId, { t: 'rex-unfit', pane: ref.paneId });
		}
		receiveRexFit(ref, undefined);
		return;
	}
	if (want !== undefined && want.cols === grid.cols && want.rows === grid.rows) {
		return;
	}
	const next: FitWant = want ?? { ref, cols: grid.cols, rows: grid.rows };
	next.cols = grid.cols;
	next.rows = grid.rows;
	fitWants.set(key, next);
	// 回転・iPad の列幅の変化が続く間は 1 回にまとめる
	clearTimeout(next.timer);
	next.timer = setTimeout(() => sendFit(key, false), REX_FIT_SEND_DELAY_MS);
}

/** 前面に戻った（PC は裏にいた間、元の大きさへ戻している）・開き直した。合わせたいペインを頼み直す。 */
function resendFits(pcId?: string): void {
	for (const [key, want] of fitWants) {
		if (pcId === undefined || want.ref.pcId === pcId) {
			sendFit(key, false);
		}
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
				// 開き直した（つなぎ直した）ペインは、PC 側では合わせる前の状態から始まる
				if (fitWants.has(openKey(pcId, message.pane))) {
					sendFit(openKey(pcId, message.pane), false);
				}
			}
			return;
		}
		case 'rex-fit-state': {
			const entry = opened.get(openKey(pcId, message.pane));
			const key = paradisParseRexPaneKey(message.pane);
			if (entry === undefined || entry.epoch !== message.epoch || key === undefined) {
				return;
			}
			const ref: RexPaneRef = { pcId, hostId: key.hostId, paneId: message.pane };
			const want = fitWants.get(openKey(pcId, message.pane));
			if (want !== undefined) {
				clearTimeout(want.replyTimer);
				want.returned = false;
			}
			const wasYielded = rexFitYieldOf(useRexStore.getState().fits[rexPaneKey(ref)]) !== undefined;
			receiveRexFit(ref, {
				holder: message.holder,
				...(message.cols !== undefined && message.rows !== undefined ? { cols: message.cols, rows: message.rows } : {}),
				...(message.reason !== undefined ? { reason: message.reason } : {}),
			});
			// 別の端末に譲っていたのが、その端末が抜けて外れた（PC は元の大きさへ戻した）。表示は合わせる形に戻るので頼み直す
			if (wasYielded && message.holder === 'none' && message.reason === undefined) {
				sendFit(openKey(pcId, message.pane), false);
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
			// 閉じると PC が元の大きさへ戻して手放す。合わせたい寸法と譲った印は画面が閉じるまで残す
			// （瞬断で開き直したら頼み直し、譲っていたら取り返さない）
			clearFitTimers(fitWants.get(key));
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
	setRexFitter(requestFit);
	// 裏にいた間、PC は合わせたペインを元の大きさへ戻している。前面に戻ったら頼み直す
	// （裏へ行った知らせが PC に届かないまま切れていると、PC にはつなぎ直しに見えて、Mac から取り直さない。戻ったことを添える）
	let wasInBackground = false;
	RNAppState.addEventListener('change', next => {
		if (next === 'background') {
			wasInBackground = true;
		} else if (next === 'active') {
			if (wasInBackground) {
				for (const want of fitWants.values()) {
					want.returned = true;
				}
			}
			wasInBackground = false;
			resendFits();
		}
	});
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
