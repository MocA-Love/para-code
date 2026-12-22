/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisTerminalSendTier } from '../../../common/paradisToolTiers.js';

// Para Code の中の組み込みの呼び元（ペインでない呼び元。今は音声エージェント）が、外の CLI と同じ経路
// （shared process の許可リスト → 窓の IDE のチャネルの runForClient）で道具を呼ぶための取り決め。
//
// - 呼び元は renderer から shared process のチャネル {@link PARADIS_BUILTIN_CALLER_CHANNEL} を呼ぶ。届け先の窓は、呼んできた
//   接続の ctx を shared process が使う（renderer が名乗った値は使わない）
// - `humanPressed` は、その 1 回の呼び出しについて、人が押して確かめた印（話しかけるキーを押しながらの「許可」、画面の
//   ボタンの isTrusted のクリック）。エージェント（MCP・para CLI）は renderer のチャネルを呼べないので、偽れない印として扱う
// - 確かめ方は、道具の段と `humanPressed` で決める（{@link paradisBuiltinCallerConfirmation}）

/** shared process のチャネル。 */
export const PARADIS_BUILTIN_CALLER_CHANNEL = 'paradisBuiltinCaller';

export const enum ParadisBuiltinCallerMethod {
	/** 道具を 1 つ呼ぶ。引数 {@link IParadisBuiltinCallRequest}、答えは MCP の道具の結果 `{ content, isError? }`。 */
	CallTool = 'callTool',
	/** その呼び元に開いている道具の一覧（MCP の tools/list の形）。引数は呼び元の ID。 */
	ListTools = 'listTools',
	/**
	 * その呼び元の、この窓からの待っている・走っている要求をすべて取り消す（声の窓を閉じたとき）。引数は呼び元の ID。
	 * 順番を待つ書き込みは捨て、窓が Touch ID を待っている書き込み・起動は、指が触れても行わない。
	 */
	Cancel = 'cancel',
	/**
	 * 新しい会話を始める（声の窓を開いた）。`cancel` の後は、これを呼ぶまでその窓からの `callTool` を断る。引数は呼び元の ID。
	 */
	Open = 'open',
	/**
	 * そのペインの Claude Code の入力欄の状態（mod が知らせるもの。`unknown`・`empty`・`text`・`cut`）。引数はペインのトークン。
	 * 窓が、外の接続先・組み込みの呼び元の文を貼る直前に確かめ直す（Touch ID を待つ間に利用者が打ち始めたら貼らない）。
	 */
	DraftState = 'draftState',
}

/** 段（外の CLI の設計の T1〜T3 と、取り返せない操作）。 */
export type ParadisBuiltinCallerTier = 'read' | 'act' | 'delegate' | 'human' | 'delete';

/** 組み込みの呼び元。 */
export interface IParadisBuiltinCaller {
	readonly id: string;
	/** 通知と確認の文に出す名前（英語。窓の側で訳す）。 */
	readonly label: string;
	/** この呼び元に許す段の上限。 */
	readonly maxTier: ParadisBuiltinCallerTier;
}

/** 組み込みの呼び元の一覧（ここに載っていない ID は断る）。 */
export const PARADIS_BUILTIN_CALLERS: ReadonlyMap<string, IParadisBuiltinCaller> = new Map([
	['voice', { id: 'voice', label: 'Voice Agent', maxTier: 'human' }],
]);

/** 道具を呼ぶ要求。 */
export interface IParadisBuiltinCallRequest {
	readonly caller: string;
	readonly name: string;
	readonly arguments?: unknown;
	/** この 1 回について、人が押して確かめたか。 */
	readonly humanPressed: boolean;
}

const RANK: Readonly<Record<ParadisBuiltinCallerTier, number>> = { read: 0, act: 1, delegate: 2, human: 3, delete: 3 };

/** 上限 `max` の呼び元が、段 `tier` の道具を呼べるか（`delete` は `human` と同じ高さ）。 */
export function paradisBuiltinCallerTierAllows(max: ParadisBuiltinCallerTier, tier: ParadisBuiltinCallerTier): boolean {
	return RANK[max] >= RANK[tier];
}

/**
 * 確かめ方。
 * - `none`: 確かめない
 * - `touchId`: Touch ID で確かめる
 * - `screen`: 窓の今の確認ダイアログを通す
 * - `refuse`: 断る（人の印が要る道具に、印が無い）
 */
export type ParadisBuiltinCallerConfirmation = 'none' | 'touchId' | 'screen' | 'refuse';

/**
 * 段と人の印から、確かめ方を決める。`human` は人の印が要り、設定 `elevateWithTouchId`（ペインの中の昇格と同じ設定）が
 * オンのときだけ Touch ID を重ねる。`delegate` は人の印があれば確かめず、無ければ Touch ID。
 */
export function paradisBuiltinCallerConfirmation(tier: ParadisBuiltinCallerTier, humanPressed: boolean, elevateWithTouchId: boolean): ParadisBuiltinCallerConfirmation {
	switch (tier) {
		case 'read':
		case 'act':
			return 'none';
		case 'delegate':
			return humanPressed ? 'none' : 'touchId';
		case 'human':
			return !humanPressed ? 'refuse' : elevateWithTouchId ? 'touchId' : 'none';
		case 'delete':
			return 'screen';
	}
}

/**
 * ターミナルへ書く道具の段。送り先が素のシェルで Enter を押す（コマンドの実行になる）ものは `human`、それ以外は `act`
 * （段の表 paradisToolTiers.ts の paradisTerminalSendTier と同じ判定）。
 */
export function paradisBuiltinCallerWriteTier(name: string, target: { readonly agent: boolean; readonly pressesEnter: boolean }): ParadisBuiltinCallerTier {
	return paradisTerminalSendTier(name, target) === 'human' ? 'human' : 'act';
}

/** 人の印が要るのに無い要求を断る文（呼び元の LLM 向けの英語）。 */
export function paradisBuiltinCallerNeedsHumanMessage(name: string): string {
	return `${name} needs the user to confirm it (hold the talk key and say allow, or press the button).`;
}
