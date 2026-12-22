/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Claude Code のサンドボックスの許可の確認が、画面から消えたのを見つける。
//
// 断ったとき（ctrl+x d）は hook も OSC 7501 の変化も来ない（2.1.354 で実測）ので、画面で見ないと許可待ちの印が残り続ける。

import { paradisScreenShowsClaudeSandboxAsk } from './paradisAgentTuiInput.js';

/** 「確認が無い」を何回続けて見たら解くか（見るのは状態の取り直しのたび。約 2 秒ごと）。 */
const SETTLE_CONFIRMATIONS = 2;

/** 許可待ちの Claude Code のペイン 1 つの様子。 */
export interface IParadisSandboxAskPane {
	readonly token: string;
	/** 許可待ちになった時刻（状態の changedAt）。 */
	readonly since: number;
	/** 見えている範囲の画面。読めなければ undefined。 */
	readonly screen: string | undefined;
}

/**
 * 許可待ちのペインを見続け、サンドボックスの確認が出ているのを見た後で消えたペインを返す。確認を一度も見ていないペイン
 * （長い返答で画面の上へ流れた・ふつうの許可待ち）は返さない。同じ許可待ち（`since` が同じ）は 1 度だけ返す。
 */
export class ParadisSandboxAskSettle {

	private readonly watching = new Map<string, { readonly since: number; seen: boolean; gone: number }>();

	update(panes: readonly IParadisSandboxAskPane[]): readonly { readonly token: string; readonly since: number }[] {
		const settled: { readonly token: string; readonly since: number }[] = [];
		for (const token of [...this.watching.keys()]) {
			if (!panes.some(pane => pane.token === token)) {
				this.watching.delete(token);
			}
		}
		for (const { token, since, screen } of panes) {
			let entry = this.watching.get(token);
			if (entry === undefined || entry.since !== since) {
				entry = { since, seen: false, gone: 0 };
				this.watching.set(token, entry);
			}
			if (screen === undefined) {
				entry.gone = 0;
			} else if (paradisScreenShowsClaudeSandboxAsk(screen)) {
				entry.seen = true;
				entry.gone = 0;
			} else if (entry.seen && ++entry.gone === SETTLE_CONFIRMATIONS) {
				settled.push({ token, since });
			}
		}
		return settled;
	}
}
