/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Codex の承認を知らせるのを待っているペインの画面を見て、人への確認が出たか、自動の審査が終わって作業を続けているかを
// 決める（待ちの台帳は agentBrowser/node/paradisCodexApprovalReviews.ts）。判断だけをここに置き、画面の読み取りと知らせ先は
// 呼び出し側（paradisApprovalScreenSettle.contribution.ts）が持つ。
//
// 許可された長いコマンドは、終わるまで hook も OSC も来ない。審査の表示が消えて作業中になったのを画面で見なければ、
// 待つ上限の時点で「対応を求めています」と誤って知らせてしまう。

import { IParadisCodexApprovalReviewPane, ParadisCodexApprovalScreenVerdict } from '../../agentBrowser/common/paradisCodexApprovalReview.js';
import { paradisScreenShowsPermissionPrompt } from './paradisAgentTuiInput.js';
import { paradisScreenShowsAgentWorking, paradisScreenShowsCodexReview } from './paradisApprovalScreenSettle.js';

/** 待っているペインの画面を見る間隔。 */
export const PARADIS_CODEX_REVIEW_WATCH_INTERVAL_MS = 1_000;
/** 審査の表示を一度も見ていないとき、作業中の画面を信じるまでの時間（確認の画面は hook の 1 秒ほど後に描かれる）と回数。 */
const UNSEEN_REVIEW_GRACE_MS = 3_000;
const UNSEEN_REVIEW_CONFIRMATIONS = 2;

export interface IParadisCodexReviewWatchPane extends IParadisCodexApprovalReviewPane {
	/** 見えている範囲の画面。読めなければ undefined。 */
	readonly screen: string | undefined;
}

export interface IParadisCodexReviewVerdict {
	readonly token: string;
	readonly since: number;
	readonly verdict: ParadisCodexApprovalScreenVerdict;
}

export class ParadisCodexReviewWatch {
	private readonly watching = new Map<string, { since: number; sawReview: boolean; workingCount: number }>();

	constructor(private readonly now: () => number = Date.now) { }

	/** 待っているペインの今の一覧を渡す（一覧に無いペインは忘れる）。知らせることが決まったペインを返す。 */
	update(panes: readonly IParadisCodexReviewWatchPane[]): readonly IParadisCodexReviewVerdict[] {
		const verdicts: IParadisCodexReviewVerdict[] = [];
		const present = new Set(panes.map(pane => pane.token));
		for (const token of [...this.watching.keys()]) {
			if (!present.has(token)) {
				this.watching.delete(token);
			}
		}
		for (const { token, since, phase, screen } of panes) {
			let entry = this.watching.get(token);
			if (entry === undefined || entry.since !== since) {
				entry = { since, sawReview: false, workingCount: 0 };
				this.watching.set(token, entry);
			}
			if (screen !== undefined && paradisScreenShowsPermissionPrompt(screen)) {
				entry.workingCount = 0;
				verdicts.push({ token, since, verdict: 'prompt' });
				continue;
			}
			if (screen !== undefined && paradisScreenShowsCodexReview(screen)) {
				entry.sawReview = true;
				entry.workingCount = 0;
				continue;
			}
			if (phase === 'released' || screen === undefined || !paradisScreenShowsAgentWorking(screen)) {
				entry.workingCount = 0;
				continue;
			}
			if (!entry.sawReview && this.now() - since < UNSEEN_REVIEW_GRACE_MS) {
				continue;
			}
			entry.workingCount++;
			if (entry.sawReview || entry.workingCount >= UNSEEN_REVIEW_CONFIRMATIONS) {
				verdicts.push({ token, since, verdict: 'settled' });
			}
		}
		return verdicts;
	}
}
