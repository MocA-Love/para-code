/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの道具を、shared process の組み込みの呼び元のチャネルで呼ぶ（外の CLI と同じ許可リストと窓の口）。

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { PARADIS_BUILTIN_CALLER_CHANNEL, ParadisBuiltinCallerMethod } from '../../agentBrowser/common/paradisBuiltinCaller.js';
import { IParadisVoiceAgentToolsService, IParadisVoiceAgentToolResultText } from '../browser/paradisVoiceAgentToolsService.js';
import type { IParadisVoiceAgentToolDeclaration } from '../common/paradisVoiceAgentLlm.js';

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
	) { }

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

	async callTool(name: string, args: unknown): Promise<IParadisVoiceAgentToolResultText> {
		try {
			const result = await this.sharedProcessService.getChannel(PARADIS_BUILTIN_CALLER_CHANNEL).call<IMcpToolResult>(ParadisBuiltinCallerMethod.CallTool, { caller: CALLER_ID, name, arguments: args, humanPressed: false });
			const text = (result?.content ?? []).filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
			return { text, isError: result?.isError === true };
		} catch {
			return { text: `Para Code could not run ${name}.`, isError: true };
		}
	}
}

registerSingleton(IParadisVoiceAgentToolsService, ParadisVoiceAgentToolsService, InstantiationType.Delayed);
