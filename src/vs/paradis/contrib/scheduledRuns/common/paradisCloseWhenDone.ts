/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「終わったらタブを閉じる」の判断（定期実行と、エージェントの道具 launch_agent で起動したタブ）。
//
// 閉じるのは、エージェントのターンが正常に終わり（hook の確認待ち＋端末の状態の done・idle）、そのあと
// {@link PARADIS_CLOSE_WHEN_DONE_QUIET_MS} の間、新しい入力も作業も無く、利用者が見てもいないときだけ。
// 許可待ち・質問中・エラーで止まった・端末の状態で正常に終わったと確かめられないタブは残す（利用者が見るべきもの）。
// 定期実行の 30 分の打ち切りは定期実行の見張り（runner）が受け持ち、ここは関わらない。
//
// ここは副作用の無い判断だけ。見張りと閉じる処理は `browser/paradisCloseWhenDone.ts`。

import { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisProgramState } from '../../agentBrowser/common/paradisProgramStatus.js';

/** 新しく作る定期実行の「終わったらタブを閉じる」の既定（既にある定期実行は、項目が無いので閉じない）。 */
export const PARADIS_CLOSE_WHEN_DONE_DEFAULT_FOR_NEW = true;
/** 終わってから閉じるまで、入力も作業も無いことを待つ時間。 */
export const PARADIS_CLOSE_WHEN_DONE_QUIET_MS = 60_000;
/** 判断をやり直す間隔。 */
export const PARADIS_CLOSE_WHEN_DONE_TICK_MS = 5_000;
/** タブが見つからなくなってから、見張りをやめるまで（別のグループへ移したときの付け替えを待つ）。 */
export const PARADIS_CLOSE_WHEN_DONE_LOST_MS = 60_000;

/** 1 つのタブの見張りの途中の状態。 */
export interface IParadisCloseWhenDoneState {
	/** 最後に見たエージェントの状態。 */
	readonly lastStatus?: ParadisAgentStatus;
	/** 終わった（と確かめられた）状態が続いている起点。入力・見られた・作業でやり直す。 */
	readonly quietSince?: number;
}

export const PARADIS_CLOSE_WHEN_DONE_INITIAL: IParadisCloseWhenDoneState = {};

/** 1 回の判断に使う、そのタブについて分かっていること。 */
export interface IParadisCloseWhenDoneFacts {
	/** hook 由来のペインの状態。 */
	readonly status: ParadisAgentStatus | undefined;
	/** 確認待ちを、利用者がそのスペースを見ていたために画面側が既読にして消した。 */
	readonly acknowledged: boolean;
	/** 許可を断られて、利用者の指示を待って止まっている。 */
	readonly stoppedForUser: boolean;
	/** 確認待ちが失敗で終わったもの（hook の StopFailure・OSC 7501 の error）。 */
	readonly failed?: boolean;
	/** 端末が受け付けた最後の OSC 7501 の状態（Claude Code 2.1.295 以降・Codex 0.163 以降・OpenCode 2.5 が書く）。 */
	readonly programState: ParadisProgramState | undefined;
	/** いま画面に出ている（エディタのタブ・パネルとして見えている）。 */
	readonly visible: boolean;
	readonly focused: boolean;
	/** スマホがこのターミナルを開いている。 */
	readonly remoteViewing: boolean;
	/** 送っていない打ちかけの入力がありうる。 */
	readonly draft: boolean;
	/** 最後に利用者の入力があった時刻。 */
	readonly lastInputAt: number | undefined;
}

/** 閉じない理由（ログに出す）。 */
export type ParadisCloseWhenDoneWaitReason =
	| 'working' | 'permission' | 'question' | 'stoppedForUser' | 'notStarted'
	| 'error' | 'blocked' | 'unconfirmed'
	| 'seen' | 'draft' | 'quiet';

type ParadisCloseWhenDoneVerdict =
	| { readonly kind: 'close' }
	| { readonly kind: 'wait'; readonly reason: ParadisCloseWhenDoneWaitReason };

interface IParadisCloseWhenDoneStep {
	readonly state: IParadisCloseWhenDoneState;
	readonly verdict: ParadisCloseWhenDoneVerdict;
}

/**
 * 1 回分の判断。慎重な側に倒す: 終わったと確かめられないもの・利用者が関わっているかもしれないものは閉じない。
 * 待ち時間は、終わったと確かめた時刻・最後の入力・最後に見られた時刻のうち最も遅いものから数える。
 */
export function paradisCloseWhenDoneStep(state: IParadisCloseWhenDoneState, facts: IParadisCloseWhenDoneFacts, now: number): IParadisCloseWhenDoneStep {
	const lastStatus = facts.status ?? state.lastStatus;
	const wait = (reason: ParadisCloseWhenDoneWaitReason, quietSince?: number): IParadisCloseWhenDoneStep => ({
		state: { ...(lastStatus !== undefined ? { lastStatus } : {}), ...(quietSince !== undefined ? { quietSince } : {}) },
		verdict: { kind: 'wait', reason },
	});
	// 作業中・許可待ち・質問中（裏の作業が残っている Stop も、状態の帳簿が作業中のまま保つ）
	if (facts.status === 'working' || facts.status === 'permission' || facts.status === 'question') {
		return wait(facts.status);
	}
	if (facts.stoppedForUser) {
		return wait('stoppedForUser');
	}
	// 状態が消えたのは、確認待ちを既読にした（または直前が確認待ち）ときだけ「終わった」とみなす。取得の失敗で消えただけ・
	// まだ 1 度も状態が届いていないものは待つ
	const ended = facts.status === 'review' || (facts.status === undefined && (facts.acknowledged || state.lastStatus === 'review'));
	if (!ended) {
		return wait('notStarted');
	}
	// 失敗で終わったと hook が知らせた（端末の状態が完了と失敗を区別しない CLI でも残す）
	if (facts.failed === true) {
		return wait('error');
	}
	// hook の確認待ちは、API のエラーで止まった（StopFailure）ときも同じ値になる。端末の状態で正常に終わったと確かめる
	switch (facts.programState) {
		case 'error': return wait('error');
		case 'blocked': return wait('blocked');
		case 'working': return wait('working');
		case 'done':
		case 'idle': break;
		default: return wait('unconfirmed');
	}
	let quietSince = state.quietSince ?? now;
	if (facts.lastInputAt !== undefined && facts.lastInputAt > quietSince) {
		quietSince = facts.lastInputAt;
	}
	if (facts.visible || facts.focused || facts.remoteViewing) {
		// 見ている間は閉じない。見なくなってから、また待ち時間を数え直す
		return wait('seen', now);
	}
	if (facts.draft) {
		return wait('draft', quietSince);
	}
	if (now - quietSince < PARADIS_CLOSE_WHEN_DONE_QUIET_MS) {
		return wait('quiet', quietSince);
	}
	return { state: { ...(lastStatus !== undefined ? { lastStatus } : {}), quietSince }, verdict: { kind: 'close' } };
}
