/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { ParadisMobileAgentChat } from '../../node/paradisMobileAgentChat.js';

/** 利用者の settings.json を読まない既定の effort（設定に effortLevel が無いのと同じ）。 */
async function noClaudeDefaultEffort(): Promise<string | undefined> {
	return undefined;
}

/**
 * テスト用の ParadisMobileAgentChat。引数は本物と同じ並び。Claude Code の既定の effort を読む口だけ、
 * 渡されなければ「設定が無い」ものにする。本物の ~/.claude/settings.json を読むと、利用者の設定で
 * info の delta が増え、その読み終わりの時刻で結果が揺れるため。
 */
export function createParadisTestAgentChat(...args: ConstructorParameters<typeof ParadisMobileAgentChat>): ParadisMobileAgentChat {
	const [send, requestAction, onQuestion, logService, authorizeOwner, requestPaneSync, sessionStore, remoteTranscriptMirror, codexDirectoryWalkBudget, claudeModBridge, modAnswerNow, remoteShellOutputs, readClaudeDefaultEffort] = args;
	return new ParadisMobileAgentChat(send, requestAction, onQuestion, logService, authorizeOwner, requestPaneSync, sessionStore, remoteTranscriptMirror, codexDirectoryWalkBudget, claudeModBridge, modAnswerNow, remoteShellOutputs, readClaudeDefaultEffort ?? noClaudeDefaultEffort);
}
