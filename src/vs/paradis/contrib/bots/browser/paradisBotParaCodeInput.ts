/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code 自身が Bot の会話のペインへ打つ文の印（このウィンドウのメモリだけ）。
//
// 窓は Bot の会話のペインへの入力（キーボードと sendText のどちらも `onDidInputData` に出る）を見て、利用者が話しかけたら
// shared process へ知らせ、起こし合いの深さを外す（paradisBotsService.ts の noteOwnerSpoke）。Para Code が利用者の操作なしに
// 打つ文（伝言・ボードの知らせ・再起動の後の続きで起こすときの文、エージェントの道具からの起動の行）は利用者の発言ではないので、
// 打つ間はこの印を立て、その間の入力は数えない。Para Code が利用者の操作なしに Bot の会話のペインへ打つ経路は、どれもこの口を通す。

import { paradisBotOwnerSubmitted } from './paradisBotPaneHide.js';

/** Para Code が文を打っている途中の Bot（同じ Bot の重なった呼び出しも数える）。 */
const typing = new Map<string, number>();

/** Para Code が `botId` の会話のペインへ文を打つ間、印を立てて `work` を走らせる。 */
export async function paradisBotTypeByParaCode<T>(botId: string, work: () => Promise<T>): Promise<T> {
	typing.set(botId, (typing.get(botId) ?? 0) + 1);
	try {
		return await work();
	} finally {
		const left = (typing.get(botId) ?? 1) - 1;
		if (left > 0) {
			typing.set(botId, left);
		} else {
			typing.delete(botId);
		}
	}
}

/** 今の入力（`data`）が、利用者がその Bot に話しかけたものか。Para Code が打っている間の入力は数えない。 */
export function paradisBotOwnerSpokeInput(botId: string, draftBefore: boolean, data: string): boolean {
	return !typing.has(botId) && paradisBotOwnerSubmitted(draftBefore, data);
}
