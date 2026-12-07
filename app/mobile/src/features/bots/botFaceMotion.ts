// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { BotFaceState } from './bots.js';

/**
 * 顔の動き（PC の `media/paradisBotsBand.css` の様子ごとの繰り返しの動きを写したもの）。周期は PC と同じ。
 *
 * - `body`: 体（目も一緒に動く）。`breathe` 息（少し横に広がって縮む）・`nod` うなずき（少し傾く）・`hop` 時々跳ねる
 * - `eyes`: 目だけ。`look` 上を見回す（作業中）・`scan` 左右を見る（見回り中）
 * - `blinkMs`: まばたきの周期（無ければまばたきしない。操作が要る・終了した・一時停止中・眠っている・起動していないは閉じない）
 * - `prop`: 小道具。`dots` 3 つの点が順に光る・`float` 浮き沈み（虫めがね・「z z」）・`drip` 汗が垂れる
 *
 * 終了した・一時停止中・起動していないは動かない（止まった姿だけ）。動きを減らす設定のときは、これを使わず止まった姿を描く。
 */
export interface BotFaceMotion {
	readonly body?: { readonly kind: 'breathe' | 'nod' | 'hop'; readonly periodMs: number };
	readonly eyes?: { readonly kind: 'look' | 'scan'; readonly periodMs: number };
	readonly blinkMs?: number;
	readonly prop?: { readonly kind: 'dots' | 'float' | 'drip'; readonly periodMs: number };
}

/** まばたきの周期（PC の `paradis-bot-face-blink 4.6s`）。 */
const BLINK_MS = 4_600;

export function botFaceMotion(state: BotFaceState): BotFaceMotion {
	switch (state) {
		case 'idle': return { body: { kind: 'breathe', periodMs: 3_200 }, blinkMs: BLINK_MS };
		case 'work': return { body: { kind: 'breathe', periodMs: 2_400 }, eyes: { kind: 'look', periodMs: 2_400 }, blinkMs: BLINK_MS, prop: { kind: 'dots', periodMs: 1_000 } };
		case 'patrol': return { body: { kind: 'nod', periodMs: 1_400 }, eyes: { kind: 'scan', periodMs: 1_400 }, blinkMs: BLINK_MS, prop: { kind: 'float', periodMs: 1_600 } };
		case 'ask': return { body: { kind: 'hop', periodMs: 4_000 }, blinkMs: 3_000 };
		case 'need': return { prop: { kind: 'drip', periodMs: 1_400 } };
		case 'sleep': return { body: { kind: 'breathe', periodMs: 4_000 }, prop: { kind: 'float', periodMs: 2_400 } };
		case 'halt':
		case 'paused':
		case 'off': return {};
	}
}

/**
 * Bot ごとの動きの位相（ms。PC の `paradisBotFacePhaseSeconds` と同じ値）。並んだ顔が一斉にまばたきしないよう、始まりをずらす。
 */
export function botFacePhaseMs(id: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < id.length; index++) {
		hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193) >>> 0;
	}
	return (hash % 40) * 100;
}
