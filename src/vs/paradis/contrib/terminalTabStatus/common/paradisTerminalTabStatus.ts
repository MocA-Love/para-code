/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エディタのターミナルタブに出す「呼んでいる」印と、タブ左のアイコンの
// 判定。DOM にもサービスにも触れない純粋な関数だけを置く。

import { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import type { ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';

/**
 * ターミナルがユーザーを呼んでいる理由。
 * - `waiting`: 許可待ち・質問（赤）
 * - `done`: エージェントの作業が終わった（緑）
 * - `bell`: ターミナルのベルが鳴った（黄）
 */
export type ParadisTerminalAttention = 'waiting' | 'done' | 'bell';

/** 同じターミナルで理由が重なったときの強さ。強い方を残す。 */
const ATTENTION_PRIORITY: Record<ParadisTerminalAttention, number> = { waiting: 3, done: 2, bell: 1 };

function stronger(left: ParadisTerminalAttention | undefined, right: ParadisTerminalAttention | undefined): ParadisTerminalAttention | undefined {
	if (left === undefined) {
		return right;
	}
	if (right === undefined) {
		return left;
	}
	return ATTENTION_PRIORITY[left] >= ATTENTION_PRIORITY[right] ? left : right;
}

function isWaiting(status: ParadisAgentStatus | undefined): boolean {
	return status === 'permission' || status === 'question';
}

/**
 * エージェントの状態が変わったときの、呼んでいる印の次の値。
 *
 * - 許可待ち・質問に入ったら `waiting`。答えて抜けたら（ユーザーがタブを触っていなくても）外す。
 *   モバイルから答えた場合などに、もう呼んでいないタブへ印が残り続けないようにするため
 * - 作業中・許可待ち・質問から完了（`review`、または状態なし）へ移ったら `done`。状態が消えるのは、見ているスペース
 *   の完了をアプリがすぐ既読にする場合で、ユーザーがそのタブを見たとは限らない
 * - ただし、止まって次の指示を待っているために状態が消えた（許可の拒否。`stoppedForUser`）ときは完了に数えない
 * - ユーザーがそのターミナルを見ている（フォーカスがある）ときは印を付けない
 *
 * 付けた `done` と `bell` は、ユーザーがそのターミナルを操作するまで残す（`paradisClearAttention`）。
 */
export function paradisNextAttentionOnStatus(
	previous: ParadisAgentStatus | undefined,
	current: ParadisAgentStatus | undefined,
	latched: ParadisTerminalAttention | undefined,
	isWatching: boolean,
	stoppedForUser: boolean = false,
): ParadisTerminalAttention | undefined {
	let next = latched;
	if (next === 'waiting' && !isWaiting(current)) {
		next = undefined;
	}
	if (isWatching) {
		return next === 'waiting' ? undefined : next;
	}
	if (isWaiting(current) && current !== previous) {
		return stronger(next, 'waiting');
	}
	// 許可待ち・質問から直接終わることもある（答えた直後にターンが終わる）。見ているスペースの完了はすぐ
	// 既読になって review を経ずに消えるので、そこからの消滅も完了に数える。許可を拒否して止まったときの
	// 消滅は完了ではないので数えない。
	const finished = (current === 'review' && previous !== 'review')
		|| (current === undefined && !stoppedForUser && (previous === 'working' || isWaiting(previous)));
	if (finished) {
		return stronger(next, 'done');
	}
	return next;
}

/** ベルが鳴ったときの次の値。見ているターミナル（入力中の補完失敗など）では付けない。 */
export function paradisNextAttentionOnBell(latched: ParadisTerminalAttention | undefined, isWatching: boolean): ParadisTerminalAttention | undefined {
	return isWatching ? latched : stronger(latched, 'bell');
}

/**
 * タブの見出しに付ける色（テーマ色 ID）。スペース一覧のドットと同じ語彙に揃える。`failed`（失敗で終わった完了）は、チャット表示の
 * エラーの枠と同じ橙（赤は許可待ち・質問に使っている）。
 */
export function paradisAttentionColor(attention: ParadisTerminalAttention, failed = false): string {
	switch (attention) {
		case 'waiting': return 'charts.red';
		case 'done': return failed ? 'charts.orange' : 'charts.green';
		case 'bell': return 'charts.yellow';
	}
}

/** タブにロゴを出すエージェント。 */
export type ParadisTerminalTabAgent = Extract<ParadisAgentKind, 'claude' | 'codex' | 'antigravity'>;

/** エディタのターミナルタブ左に出すアイコンの種類。 */
export type ParadisTerminalTabIconKind = 'working' | 'permission' | 'question' | 'done' | 'error' | ParadisTerminalTabAgent;

/**
 * タブ左のアイコン。状態があれば状態、無ければそのタブで動いているエージェントのロゴ、
 * エージェントでなければ upstream のアイコンのまま（undefined）。
 *
 * 「完了」はユーザーがまだそのタブを触っていないもの（呼んでいる印の `done`、または既読に
 * なっていない `review`）だけ。見終わった完了はロゴへ戻す。`failed`（失敗で終わった完了）は `error`。
 */
export function paradisTerminalTabIconKind(
	status: ParadisAgentStatus | undefined,
	attention: ParadisTerminalAttention | undefined,
	agentKind: ParadisTerminalTabAgent | undefined,
	failed = false,
): ParadisTerminalTabIconKind | undefined {
	switch (status) {
		case 'permission': return 'permission';
		case 'question': return 'question';
		case 'working': return 'working';
	}
	if (attention === 'done' || status === 'review') {
		return failed ? 'error' : 'done';
	}
	return agentKind;
}

/**
 * ターミナルのタイトルからエージェントを推測する。コマンドラインが取れなかった場合（別名で
 * 起動した、シェル統合が無い等）の最後の手段で、エージェントだと分かっているタブにだけ使う。
 */
export function paradisGuessAgentKindFromTitle(title: string): 'claude' | 'codex' | undefined {
	const lower = title.toLowerCase();
	if (lower.includes('claude')) {
		return 'claude';
	}
	if (lower.includes('codex')) {
		return 'codex';
	}
	return undefined;
}
