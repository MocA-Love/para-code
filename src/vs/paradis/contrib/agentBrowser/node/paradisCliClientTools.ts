/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code の外の接続先（`para auth login` で登録した端末）に開く道具の一覧。設計は mock/cli-external/cli-external-design.html
// の 3 章（T1 読む・T2a 操作・T2b エージェントに頼む・T3 人だけ）。既定は断り、ここに載せた道具だけを許した窓へ届ける。
// 今は T1 の一覧 2 つ、T2a のスペースの作成・削除（setup・変更ごとの削除は除く）、T2b のエージェントの起動（`launch_agent` と
// `create_space` の agent・prompt）。

import { IParadisCliClientRecord, ParadisCliClientTier } from '../common/paradisCliClientProtocol.js';
import { ParadisCliGroup } from '../common/paradisCliCatalog.js';
import { IParadisMcpToolDefinition } from '../common/paradisMcpToolProvider.js';
import { PARADIS_AGENT_IDE_TOOLS } from '../../agentIde/common/paradisAgentIde.js';
import { PARADIS_BUILTIN_CALLERS, ParadisBuiltinCallerTier, paradisBuiltinCallerTierAllows } from '../common/paradisBuiltinCaller.js';

/** 外の接続先に開く道具: 窓へ送る要求、CLI の分野、要る段。 */
export const PARADIS_CLI_CLIENT_TOOL_OPS: ReadonlyMap<string, { readonly op: string; readonly group: ParadisCliGroup; readonly tier: ParadisCliClientTier }> = new Map([
	['list_spaces', { op: 'listSpaces', group: 'ide', tier: 'read' }],
	['list_terminals', { op: 'listTerminals', group: 'terminal', tier: 'read' }],
	['read_terminal', { op: 'readTerminal', group: 'terminal', tier: 'read' }],
	['create_space', { op: 'createSpace', group: 'ide', tier: 'act' }],
	['remove_space', { op: 'removeSpace', group: 'ide', tier: 'act' }],
	['launch_agent', { op: 'launchAgent', group: 'ide', tier: 'delegate' }],
	// 人だけの操作（T3）。窓が毎回 Touch ID で確かめ、外のエージェントの接続先には開かない（paradisCliClientHumanOnly）
	['create_terminal', { op: 'createTerminal', group: 'terminal', tier: 'act' }],
	// ターミナルへ送る。「エージェントに頼む」の段だけ。窓が毎回 Touch ID で確かめ、素のシェルでのコマンド実行は人の接続先だけ
	['send_terminal_input', { op: 'sendInput', group: 'terminal', tier: 'delegate' }],
	['send_terminal_key', { op: 'sendKey', group: 'terminal', tier: 'delegate' }],
]);

/**
 * 人だけの操作（T3）を含む要求か。外のエージェント（`kind: 'agent'`）の接続先からは、Touch ID を出さずに断る
 * （覚えの無い確認を利用者に出さないため）。シェルを開く・setup を走らせる・変更ごと消す。
 */
export function paradisCliClientHumanOnly(request: { readonly op: string; readonly runSetup?: boolean; readonly force?: boolean }): boolean {
	return request.op === 'createTerminal'
		|| (request.op === 'createSpace' && request.runSetup === true)
		|| (request.op === 'removeSpace' && request.force === true);
}

const TIER_RANK: Readonly<Record<ParadisCliClientTier, number>> = { read: 0, act: 1, delegate: 2 };

/** 接続先の段 `granted` で、`required` の段の道具を使えるか。 */
export function paradisCliClientTierAllows(granted: ParadisCliClientTier, required: ParadisCliClientTier): boolean {
	return TIER_RANK[granted] >= TIER_RANK[required];
}

/** その接続先に見せる道具（段が足りるもの）。説明は外の端末向けに、範囲の決まりを足す。 */
export function paradisCliClientTools(client: IParadisCliClientRecord): readonly IParadisMcpToolDefinition[] {
	return PARADIS_AGENT_IDE_TOOLS
		.filter(tool => {
			const entry = PARADIS_CLI_CLIENT_TOOL_OPS.get(tool.name);
			// シェルを開くのは人だけの操作。外のエージェントには見せない
			if (tool.name === 'create_terminal' && client.kind !== 'person') {
				return false;
			}
			return entry !== undefined && paradisCliClientTierAllows(client.scope.tier, entry.tier);
		})
		.map(tool => ({ ...tool, description: `${tool.description} (From an outside terminal: covers every space of the window this terminal was allowed for.${clientNote(tool.name, client.scope.tier, client.kind === 'person')})` }));
}

function clientNote(name: string, tier: ParadisCliClientTier, person: boolean): string {
	switch (name) {
		case 'create_space':
			return ` Pass repository. ${person ? 'Running setup scripts (run_setup) asks the user for Touch ID each time.' : 'Setup scripts are not available.'}${tier === 'delegate' ? '' : ' Starting an agent (agent, prompt) needs a terminal allowed to delegate to agents.'}`;
		case 'remove_space':
			return person ? ' Removing a space with uncommitted changes (force) asks the user for Touch ID each time.' : ' force is not available.';
		case 'create_terminal':
			return ' Pass space. Opening a shell asks the user for Touch ID each time.';
		case 'send_terminal_input':
			return ` Every send asks the user for Touch ID, showing the terminal and the text. ${person ? 'Running a command in a plain shell needs the whole command (at most 80 characters, no control characters) with press_enter in one call.' : 'Pressing Enter in a plain shell is not available.'}`;
		case 'send_terminal_key':
			return ' Every key asks the user for Touch ID. Enter in a plain shell is not available (send the command with send_terminal_input and press_enter).';
		case 'launch_agent':
			return ' Pass space. The agent runs with the user\'s default permission mode.';
		default:
			return '';
	}
}

/**
 * 組み込みの呼び元（声など）に開く道具と段（agentBrowser/common/paradisBuiltinCaller.ts）。外の接続先の道具とは別に明示する（外の CLI に
 * 足した道具が黙って開かないように）。取り返せない削除は `delete` の段（窓の確認を通す）。#1421 の段の表が入ったら、そちらに寄せる。
 */
export const PARADIS_BUILTIN_CALLER_TOOLS: ReadonlyMap<string, { readonly op: string; readonly tier: ParadisBuiltinCallerTier }> = new Map<string, { readonly op: string; readonly tier: ParadisBuiltinCallerTier }>([
	['list_spaces', { op: 'listSpaces', tier: 'read' }],
	['list_terminals', { op: 'listTerminals', tier: 'read' }],
	['read_terminal', { op: 'readTerminal', tier: 'read' }],
	['create_space', { op: 'createSpace', tier: 'act' }],
	['remove_space', { op: 'removeSpace', tier: 'delete' }],
	['launch_agent', { op: 'launchAgent', tier: 'delegate' }],
	// 素のシェルへの Enter は、送り先を引いた後に human へ上げる（paradisBuiltinCallerWriteTier）
	['send_terminal_input', { op: 'sendInput', tier: 'act' }],
	['send_terminal_key', { op: 'sendKey', tier: 'act' }],
]);

/** その組み込みの呼び元に見せる道具（段の上限に収まるもの）。 */
export function paradisBuiltinCallerTools(callerId: string): readonly IParadisMcpToolDefinition[] {
	const caller = PARADIS_BUILTIN_CALLERS.get(callerId);
	if (!caller) {
		return [];
	}
	return PARADIS_AGENT_IDE_TOOLS.filter(tool => {
		const entry = PARADIS_BUILTIN_CALLER_TOOLS.get(tool.name);
		return entry !== undefined && paradisBuiltinCallerTierAllows(caller.maxTier, entry.tier);
	});
}
