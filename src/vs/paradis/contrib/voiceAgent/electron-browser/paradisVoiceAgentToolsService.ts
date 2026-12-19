/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの道具を、shared process の組み込みの呼び元のチャネルで呼ぶ（外の CLI と同じ許可リストと窓の口）。
// 見張りの道具（watch_terminal など）は、shared process の見張りの台帳を直接呼ぶ。見張るペインのトークン（秘密）は、
// LLM から受けたターミナルの ID から、この窓のペインを見て引く。

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ITerminalGroupService, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisCollectLivePaneInstances } from '../../agentBrowser/browser/paradisLivePaneInstances.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisAgentIdeTerminalId } from '../../agentIde/common/paradisAgentIde.js';
import { IParadisHumanAskService } from '../../humanAsk/common/paradisHumanAsk.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING, PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING } from '../common/paradisVoiceAgent.js';
import {
	PARADIS_VOICE_AGENT_ANSWER_REQUEST_TOOL,
	PARADIS_VOICE_AGENT_LIST_REQUESTS_TOOL,
	paradisVoiceAgentAnswerableRequests,
	paradisVoiceAgentRequestAnswer,
	paradisVoiceAgentRequestSummary,
	paradisVoiceAgentRestateAnswer,
} from '../common/paradisVoiceAgentAskTools.js';
import { paradisVoiceAgentToolResultText } from '../common/paradisVoiceAgentTools.js';
import { IParadisWatch, IParadisWatchRequest, ParadisWatchRejection, PARADIS_WATCHES_CHANNEL } from '../../watches/common/paradisWatches.js';
import {
	PARADIS_VOICE_AGENT_CANCEL_WATCH_TOOL,
	PARADIS_VOICE_AGENT_LIST_WATCHES_TOOL,
	PARADIS_VOICE_AGENT_REMIND_TOOL,
	PARADIS_VOICE_AGENT_WATCH_TERMINAL_TOOL,
	paradisVoiceAgentRemindRequest,
	paradisVoiceAgentWatchRejectionText,
	paradisVoiceAgentWatchSummary,
	paradisVoiceAgentWatchTerminalArgs,
} from '../common/paradisVoiceAgentWatchTools.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { PARADIS_BUILTIN_CALLER_CHANNEL, ParadisBuiltinCallerMethod } from '../../agentBrowser/common/paradisBuiltinCaller.js';
import { IParadisVoiceAgentToolsService, IParadisVoiceAgentToolResultText } from '../browser/paradisVoiceAgentToolsService.js';
import type { IParadisVoiceAgentToolCall, IParadisVoiceAgentToolDeclaration } from '../common/paradisVoiceAgentLlm.js';

const CALLER_ID = 'voice';

interface IMcpToolResult {
	readonly content?: readonly { readonly type?: string; readonly text?: string }[];
	readonly isError?: boolean;
}

interface IMcpToolList {
	readonly tools?: readonly { readonly name?: unknown; readonly description?: unknown; readonly inputSchema?: unknown }[];
}

class ParadisVoiceAgentToolsService implements IParadisVoiceAgentToolsService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IParadisHumanAskService private readonly humanAskService: IParadisHumanAskService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) { }

	/** エージェントの承認・質問への答えは、台帳の中身から読み上げる文を作る。 */
	async prepare(call: IParadisVoiceAgentToolCall): Promise<{ readonly kind: 'confirm'; readonly text: string } | { readonly kind: 'error'; readonly text: string } | undefined> {
		if (call.name !== PARADIS_VOICE_AGENT_ANSWER_REQUEST_TOOL) {
			return undefined;
		}
		const resolved = this.resolveAnswer(call.arguments);
		if (typeof resolved === 'string') {
			return { kind: 'error', text: resolved };
		}
		// 読み上げは ElevenLabs へ送るので、画面の文字（コマンドなど）は送ってよい設定のときだけ入れ、伏せる設定なら伏せる
		const share = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true;
		const text = paradisVoiceAgentRestateAnswer(share ? resolved.entry : { ...resolved.entry, preface: undefined }, resolved.answer);
		const masked = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING) !== false ? paradisVoiceAgentToolResultText('read_terminal', text, true) : text;
		return { kind: 'confirm', text: masked };
	}

	private resolveAnswer(args: unknown) {
		const key = args !== null && typeof args === 'object' && typeof (args as { key?: unknown }).key === 'string' ? (args as { key: string }).key : '';
		const entry = paradisVoiceAgentAnswerableRequests(this.humanAskService.snapshot.entries).find(candidate => candidate.key === key);
		if (!entry) {
			return 'That request is no longer waiting (or the key is wrong). Call list_agent_requests again.';
		}
		const answer = paradisVoiceAgentRequestAnswer(entry, args);
		return typeof answer === 'string' ? answer : { entry, answer };
	}

	async open(): Promise<void> {
		await this.callerControl('open');
	}

	async cancel(): Promise<void> {
		await this.callerControl('cancel');
	}

	/** 組み込みの呼び元の open・cancel（#1433 の ParadisBuiltinCallerMethod.Open・Cancel）。届かなくても声の窓は動かす。 */
	private async callerControl(method: 'open' | 'cancel'): Promise<void> {
		try {
			await this.sharedProcessService.getChannel(PARADIS_BUILTIN_CALLER_CHANNEL).call(method, CALLER_ID);
		} catch {
			// 古い shared process（口がまだ無い）では何もしない
		}
	}

	async listTools(): Promise<readonly IParadisVoiceAgentToolDeclaration[]> {
		try {
			const listed = await this.sharedProcessService.getChannel(PARADIS_BUILTIN_CALLER_CHANNEL).call<IMcpToolList>(ParadisBuiltinCallerMethod.ListTools, CALLER_ID);
			const tools: IParadisVoiceAgentToolDeclaration[] = [];
			for (const tool of listed?.tools ?? []) {
				if (typeof tool.name === 'string' && tool.inputSchema && typeof tool.inputSchema === 'object') {
					tools.push({ name: tool.name, description: typeof tool.description === 'string' ? tool.description : '', inputSchema: tool.inputSchema });
				}
			}
			return tools;
		} catch {
			return [];
		}
	}

	async callTool(name: string, args: unknown, humanPressed = false): Promise<IParadisVoiceAgentToolResultText> {
		switch (name) {
			case PARADIS_VOICE_AGENT_WATCH_TERMINAL_TOOL: return this.watchTerminal(args);
			case PARADIS_VOICE_AGENT_REMIND_TOOL: return this.addWatch(paradisVoiceAgentRemindRequest(args, Date.now()));
			case PARADIS_VOICE_AGENT_LIST_WATCHES_TOOL: return this.listWatches();
			case PARADIS_VOICE_AGENT_CANCEL_WATCH_TOOL: return this.cancelWatch(args);
			case PARADIS_VOICE_AGENT_LIST_REQUESTS_TOOL: {
				const share = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true;
				const requests = paradisVoiceAgentAnswerableRequests(this.humanAskService.snapshot.entries).map(entry => paradisVoiceAgentRequestSummary(entry, share));
				return { text: JSON.stringify({ requests }), isError: false };
			}
			case PARADIS_VOICE_AGENT_ANSWER_REQUEST_TOOL: {
				// 人の印（窓の「許可」か、押して話すで「はい」）が無ければ答えない
				if (!humanPressed) {
					return { text: 'The user has to confirm this answer first.', isError: true };
				}
				const resolved = this.resolveAnswer(args);
				if (typeof resolved === 'string') {
					return { text: resolved, isError: true };
				}
				const result = await this.humanAskService.answer(resolved.entry.key, resolved.answer, 'voice');
				return result.ok
					? { text: 'Handed to the agent. It usually goes on within a few seconds.', isError: false }
					: { text: result.reason === 'busy' ? 'Someone else is answering this right now.' : result.reason === 'gone' ? 'The agent is no longer waiting for this.' : 'Para Code could not deliver the answer.', isError: true };
			}
		}
		try {
			const result = await this.sharedProcessService.getChannel(PARADIS_BUILTIN_CALLER_CHANNEL).call<IMcpToolResult>(ParadisBuiltinCallerMethod.CallTool, { caller: CALLER_ID, name, arguments: args, humanPressed });
			const text = (result?.content ?? []).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
			return { text, isError: result?.isError === true };
		} catch {
			return { text: `Para Code could not run ${name}.`, isError: true };
		}
	}

	private async watchTerminal(args: unknown): Promise<IParadisVoiceAgentToolResultText> {
		const parsed = paradisVoiceAgentWatchTerminalArgs(args);
		if (typeof parsed === 'string') {
			return { text: parsed, isError: true };
		}
		const pane = paradisCollectLivePaneInstances(this.terminalService, this.terminalGroupService, this.paneTokenService).find(candidate => paradisAgentIdeTerminalId(candidate.token) === parsed.terminal);
		if (!pane) {
			return { text: `No terminal ${parsed.terminal} in this window. Call list_terminals again.`, isError: true };
		}
		return this.addWatch({ origin: 'voice', label: parsed.label, ...(parsed.note ? { note: parsed.note } : {}), trigger: { kind: 'agent', paneToken: pane.token, ends: parsed.ends }, action: { kind: 'notify' } });
	}

	private async addWatch(request: IParadisWatchRequest | string): Promise<IParadisVoiceAgentToolResultText> {
		if (typeof request === 'string') {
			return { text: request, isError: true };
		}
		try {
			const result = await this.sharedProcessService.getChannel(PARADIS_WATCHES_CHANNEL).call<IParadisWatch | ParadisWatchRejection>('add', [request]);
			return typeof result === 'string'
				? { text: paradisVoiceAgentWatchRejectionText(result), isError: true }
				: { text: JSON.stringify({ added: paradisVoiceAgentWatchSummary(result, Date.now()) }), isError: false };
		} catch {
			return { text: 'Para Code could not save the watch.', isError: true };
		}
	}

	private async listWatches(): Promise<IParadisVoiceAgentToolResultText> {
		try {
			const watches = await this.sharedProcessService.getChannel(PARADIS_WATCHES_CHANNEL).call<IParadisWatch[]>('list', []);
			const now = Date.now();
			return { text: JSON.stringify({ watches: watches.map(watch => paradisVoiceAgentWatchSummary(watch, now)) }), isError: false };
		} catch {
			return { text: 'Para Code could not read the watches.', isError: true };
		}
	}

	private async cancelWatch(args: unknown): Promise<IParadisVoiceAgentToolResultText> {
		const id = args !== null && typeof args === 'object' && typeof (args as { id?: unknown }).id === 'string' ? (args as { id: string }).id : '';
		if (!id) {
			return { text: 'id is required (from list_watches).', isError: true };
		}
		try {
			const removed = await this.sharedProcessService.getChannel(PARADIS_WATCHES_CHANNEL).call<boolean>('cancel', [id]);
			return removed ? { text: JSON.stringify({ cancelled: id }), isError: false } : { text: `No watch ${id}. Call list_watches again.`, isError: true };
		} catch {
			return { text: 'Para Code could not cancel the watch.', isError: true };
		}
	}
}

registerSingleton(IParadisVoiceAgentToolsService, ParadisVoiceAgentToolsService, InstantiationType.Delayed);
