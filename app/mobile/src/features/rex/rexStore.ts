// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { create } from 'zustand';
import type { TermStreamEvent } from '../../store.js';
import type { RexState } from './rex.js';
import type { RexFitStatus } from './rexFit.js';
import { REX_STREAM_IDLE, RexStreams, rexPaneKey, type RexInput, type RexInputResult, type RexPaneRef, type RexStreamFrame, type RexStreamStatus, type RexStreamTransport } from './rexStream.js';

/**
 * Rex 連携の店。PC ごとの様子と一覧（`RexState`）と、開いたペインの配信の様子を持つ。
 *
 * 通信は `rexWire.ts` が `setRexTransport` と `receiveRexState` / `receiveRexFrame` でつなぐ。ここは
 * リレーを直接知らない（見本のデータでも同じ画面を動かせるように）。
 */
interface RexStoreState {
	/** PC ごとの Rex 連携の様子（届いていなければ無い）。 */
	readonly states: Readonly<Record<string, RexState>>;
	/** 開いたペインの配信の様子（`rexPaneKey` ごと）。 */
	readonly streams: Readonly<Record<string, RexStreamStatus>>;
	/** PC ごとの、いま前面で開いているペイン（iPad の 2 列で一覧の行に印を付ける）。 */
	readonly shown: Readonly<Record<string, string>>;
	/** 開いたペインの大きさを誰が決めているか（`rexPaneKey` ごと。PC の `rex-fit-state`）。 */
	readonly fits: Readonly<Record<string, RexFitStatus>>;
}

export const useRexStore = create<RexStoreState>(() => ({ states: {}, streams: {}, shown: {}, fits: {} }));

/** 前面で開いているペインを記す。返り値で消す（別のペインが記した後なら消さない）。 */
export function markRexPaneShown(pcId: string, paneId: string): () => void {
	useRexStore.setState(current => ({ shown: { ...current.shown, [pcId]: paneId } }));
	return () => {
		useRexStore.setState(current => {
			if (current.shown[pcId] !== paneId) {
				return current;
			}
			const next = { ...current.shown };
			delete next[pcId];
			return { shown: next };
		});
	};
}

const NOT_CONNECTED: RexStreamTransport = {
	attach: () => false,
	detach: () => { },
	input: async () => 'failed',
};

let transport: RexStreamTransport = NOT_CONNECTED;

const streams = new RexStreams({
	attach: (ref, epoch) => transport.attach(ref, epoch),
	detach: ref => transport.detach(ref),
	input: (ref, input, epoch, isCurrent) => transport.input(ref, input, epoch, isCurrent),
}, (key, status) => {
	useRexStore.setState(current => {
		if (status === REX_STREAM_IDLE && current.streams[key] === undefined) {
			return current;
		}
		const next = { ...current.streams };
		if (status === REX_STREAM_IDLE) {
			delete next[key];
		} else {
			next[key] = status;
		}
		return { streams: next };
	});
});

let refresher: (pcId: string) => void = () => { };

/** 「もう一度確かめる」の口を差し替える（`rexWire.ts`・見本のデータ）。 */
export function setRexRefresher(next: ((pcId: string) => void) | undefined): void {
	refresher = next ?? (() => { });
}

/** PC に Rex の様子を確かめ直してもらう（Rex が見つからないときの「もう一度確かめる」）。 */
export function refreshRexState(pcId: string): void {
	refresher(pcId);
}

/** スマホの大きさに合わせる口（`rexWire.ts`）。`grid` が `undefined` ならやめる。`takeover` は譲った後に選び直したとき。 */
type RexFitter = (ref: RexPaneRef, grid: { readonly cols: number; readonly rows: number } | undefined, takeover: boolean, forget?: boolean) => void;
let fitter: RexFitter = () => { };

/** 合わせる口を差し替える（`rexWire.ts`）。 */
export function setRexFitter(next: RexFitter | undefined): void {
	fitter = next ?? (() => { });
}

/** ペインをこの端末の大きさに合わせる（`undefined` でやめる。寸法が変わったら呼び直す。送るのはまとめて 1 回）。 */
export function requestRexFit(ref: RexPaneRef, grid: { readonly cols: number; readonly rows: number } | undefined): void {
	fitter(ref, grid, false);
}

/** 譲った後に、利用者がもう一度この端末の大きさに合わせると選んだ（最後に測った寸法で取り直す）。 */
export function retakeRexFit(ref: RexPaneRef): void {
	fitter(ref, undefined, true);
}

/** ペインの画面が閉じた。合わせたい寸法と譲った印を忘れる（PC へは送らない。閉じたことで PC が手放す）。 */
export function forgetRexFit(ref: RexPaneRef): void {
	fitter(ref, undefined, false, true);
}

/** PC から届いた、ペインの大きさを誰が決めているか。`undefined` で消す（閉じた）。 */
export function receiveRexFit(ref: RexPaneRef, status: RexFitStatus | undefined): void {
	const key = rexPaneKey(ref);
	useRexStore.setState(current => {
		if (status === undefined && current.fits[key] === undefined) {
			return current;
		}
		const next = { ...current.fits };
		if (status === undefined) {
			delete next[key];
		} else {
			next[key] = status;
		}
		return { fits: next };
	});
}

/** 送る口を差し替える（`rexWire.ts`・見本のデータ）。 */
export function setRexTransport(next: RexStreamTransport | undefined): void {
	transport = next ?? NOT_CONNECTED;
}

/** PC から届いた様子と一覧。`undefined` で消す（PC が知らせなくなった）。 */
export function receiveRexState(pcId: string, state: RexState | undefined): void {
	useRexStore.setState(current => {
		if (current.states[pcId] === state) {
			return current;
		}
		const next = { ...current.states };
		if (state === undefined) {
			delete next[pcId];
		} else {
			next[pcId] = state;
		}
		return { states: next };
	});
}

/** PC から届いた配信。 */
export function receiveRexFrame(ref: RexPaneRef, frame: RexStreamFrame): void {
	streams.receive(ref, frame);
}

/** ペインを開く（配信を頼む）。返り値で手放す。 */
export function holdRexPane(ref: RexPaneRef): () => void {
	return streams.hold(ref);
}

/** 開いているペインを取り直す（表示が欠けを見つけた）。 */
export function resyncRexPane(ref: RexPaneRef): void {
	streams.resync(ref);
}

/** PC とつながり直したので、その PC の開いているペインを全部取り直す。 */
export function resyncRexPanesOf(pcId: string): void {
	streams.resyncAll(pcId);
}

export function subscribeRexPane(ref: RexPaneRef, listener: (event: TermStreamEvent) => void): () => void {
	return streams.subscribe(ref, listener);
}

/** 入力を送る（積み置かない。届かなければ false）。 */
export function sendRexInput(ref: RexPaneRef, input: RexInput): Promise<RexInputResult> {
	return streams.input(ref, input);
}

export function rexStreamStatusOf(statuses: Readonly<Record<string, RexStreamStatus>>, ref: RexPaneRef): RexStreamStatus {
	return statuses[rexPaneKey(ref)] ?? REX_STREAM_IDLE;
}
