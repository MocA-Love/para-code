/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 過去の会話（閉じたペインの会話）を、会話の履歴の道具（paradisAgentHistoryToolProvider.ts）へ渡す口。一覧はセッション
// 履歴の台帳（paradisSessionResumeChannel.ts）、本文は記録ファイルを後ろから読む部品（paradisAgentChatHistory.ts）。
// 記録の場所は台帳が確かめたもの（台帳の ID から引く）だけを開く。

import { promises as fs } from 'fs';
import { ParadisAgentKind } from '../../agentChat/common/paradisAgentChat.js';
import { IParadisResumeSession } from '../../sessionResume/common/paradisSessionResume.js';
import { paradisDecodeHistoryCursor, paradisEncodeHistoryCursor, paradisHistoryCursorHasMore, paradisReadTranscriptHistory } from './paradisAgentChatHistory.js';
import { IParadisAgentPastHistory } from './paradisAgentHistoryToolProvider.js';

/** 使う台帳の口（テストで差し替える）。 */
export interface IParadisAgentPastHistoryLedger {
	list(request: { readonly spaces: readonly { readonly stateKey: string; readonly name: string; readonly cwd: string; readonly current: boolean }[] }): Promise<readonly IParadisResumeSession[]>;
	transcriptPathOf(catalogId: string): string | undefined;
	/** Para Code のペインで起動した会話の控えがあるか（起動の台帳 `~/.para-code/agent-launch-profiles.json`）。 */
	launchedInParaCode(agent: ParadisAgentKind, sessionId: string): Promise<boolean>;
}

/** 一覧を取り置く長さ（同じスペースの一覧を続けて頼まれても、ディスクを走査し直さない）。 */
const LIST_CACHE_MS = 30_000;

export function paradisAgentPastHistory(ledger: () => IParadisAgentPastHistoryLedger, now: () => number = Date.now): IParadisAgentPastHistory {
	let cached: { readonly key: string; readonly at: number; readonly sessions: Promise<readonly IParadisResumeSession[]> } | undefined;
	return {
		list: spaces => {
			const key = JSON.stringify(spaces);
			if (!cached || cached.key !== key || now() - cached.at > LIST_CACHE_MS) {
				const sessions = ledger().list({ spaces });
				cached = { key, at: now(), sessions };
				// 失敗した一覧は取り置かない
				sessions.catch(() => { if (cached?.sessions === sessions) { cached = undefined; } });
			}
			return cached.sessions;
		},
		launchedInParaCode: async (agent, sessionId) => {
			try {
				return await ledger().launchedInParaCode(agent, sessionId);
			} catch {
				return false;
			}
		},
		read: async (catalogId: string, agent: ParadisAgentKind, before: string | undefined, limit: number) => {
			const transcriptPath = ledger().transcriptPathOf(catalogId);
			if (transcriptPath === undefined) {
				return undefined;
			}
			let handle: fs.FileHandle | undefined;
			try {
				handle = await fs.open(transcriptPath, 'r');
				const size = (await handle.stat()).size;
				const cursor = before !== undefined ? paradisDecodeHistoryCursor(before) : { offset: size, keep: 0 };
				if (cursor === undefined || cursor.offset > size) {
					return undefined;
				}
				// rev は最後の発言を 0 として古い方へ負の数になる（動いているペインの rev とは別）
				const page = await paradisReadTranscriptHistory(handle, agent, cursor, limit, 0);
				return { messages: page.messages, ...(page.next !== undefined && paradisHistoryCursorHasMore(page.next) ? { older: paradisEncodeHistoryCursor(page.next) } : {}) };
			} catch {
				return undefined;
			} finally {
				await handle?.close().catch(() => undefined);
			}
		},
	};
}
