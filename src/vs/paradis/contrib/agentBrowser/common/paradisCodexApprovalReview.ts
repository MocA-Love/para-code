/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Codex の承認を「対応を求めています」と知らせるまでの待ち。
//
// Codex は PermissionRequest の hook を自動の審査（`approvals_reviewer = "auto_review"`。0.180.0 から条件が合えば既定）より
// 前に呼ぶ。hook を受けた瞬間に知らせると、審査が数秒で決める承認まで毎回、音・通知・受信箱・プッシュになる。
// 審査の 9 割は 7 秒以内に終わる（実データ 7667 件。中央値 2.8 秒）ので、その間は知らせない。
//
// 待つかどうかは shared process の台帳（agentBrowser/node/paradisCodexApprovalReviews.ts）が 1 か所で決め、PC の通知・印・
// 受信箱・wait_for_terminal・タスクボード・スマホのカードとプッシュは、どれもその結果を読む。別の待ち時間は持たない。
//
// 2026-12-27 に 0.180.0 を代役の接続先と PTY で動かして確かめた順（テストの固定データの元）:
//   審査中       → 画面は「Reviewing approval request (1s • esc to interrupt)」、OSC 7501 は working のまま
//   審査で許可   → 画面は「Working」。PostToolUse はコマンドが終わってから（それまで hook も OSC も来ない）
//   審査で拒否・審査の失敗 → PostToolUse も PermissionDenied も来ない。次の hook は Stop か次のツール
//   人に聞く     → hook の約 1 秒後に OSC 7501 の blocked（kind=permission）と確認の画面

/** Codex の承認を、審査の決着が分からないまま待つ上限。過ぎたら知らせる。 */
export const PARADIS_CODEX_APPROVAL_HOLD_MS = 8_000;

/** 待っている承認の通知を、待ち終わってから確かめるまでの余裕（カードを出す処理が先に済むように）。 */
export const PARADIS_CODEX_APPROVAL_NOTIFY_SLACK_MS = 300;

/** ウィンドウが画面を見るペイン（スナップショットに載せる）。 */
export interface IParadisCodexApprovalReviewPane {
	readonly token: string;
	/** 最後の承認の要求が届いた時刻（epoch ms）。画面で見た結果を返すときに添える。 */
	readonly since: number;
	/**
	 * - `held`: 知らせるのを待っている
	 * - `overdue`: 待つ上限を過ぎたので知らせた（審査がまだ続いているかもしれない）
	 * - `released`: 画面で審査の決着を見て、知らせずに解いた（遅れて確認が出たら知らせる）
	 */
	readonly phase: 'held' | 'overdue' | 'released';
}

/** ウィンドウが画面で見た結果。`prompt` は人への確認が出ている、`settled` は審査が終わって作業を続けている。 */
export type ParadisCodexApprovalScreenVerdict = 'prompt' | 'settled';

/**
 * 待たせた承認の通知を、待ち終えた後にどうするか。
 * - `send`: 答えを待つカードが出ている（後から来た承認のカードも含む）、またはカードを作らなかった承認（今までどおり出す）
 * - `wait`: まだ出すのを待っている承認が列にある（承認が重なった。そのカードが出るか決着するまで待ち直す）
 * - `drop`: 待っていた承認が出す前に決着し（自動の審査が許可・拒否した、ターンが終わった）、ほかに待つものも無い
 */
export function paradisHeldApprovalNotifyAction(state: { readonly cardShown: boolean; readonly stillHeld: boolean; readonly settledWhileHeld: boolean }): 'send' | 'wait' | 'drop' {
	if (state.cardShown) {
		return 'send';
	}
	if (state.stillHeld) {
		return 'wait';
	}
	return state.settledWhileHeld ? 'drop' : 'send';
}
