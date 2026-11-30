/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// para-browser MCP へ、記憶の整理のペインが新しい MEMORY.md を渡す道具（bot_memory_tidy_write）を足すプロバイダ。
//
// 整理のペイン（Bot のサービスが `tidy` の段で起こしたペイン）にだけ出し、呼ばれたときもそのペインかと、接続元がそのペインの
// 中のプロセスかを確かめる。書くのは Para Code で、書けるのは MEMORY.md だけ（paradisBotsService.writeTidiedMemory）。

import { IParadisMcpToolCallContext, IParadisMcpToolDefinition, IParadisMcpToolProvider, paradisMcpToolError as toolError, paradisMcpToolJson as toolJson } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { isPlainRecord } from '../../../common/paradisGuards.js';
import { PARADIS_BOT_MEMORY_TIDY_READ_TOOL, PARADIS_BOT_MEMORY_TIDY_READ_TOOL_DEFINITION, PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL, PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL_DEFINITION } from '../common/paradisBotMemoryTidy.js';
import { ParadisBotsService } from './paradisBotsService.js';

const BOTS_DISABLED_MESSAGE = 'Para Code bots are turned off in this Para Code (the setting paradis.bots.enabled), so the memory is not changed.';
const NOT_TIDY_MESSAGE = 'This terminal is not a memory tidy-up that Para Code started, so bot_memory_tidy_write does nothing here.';
const CALLER_UNVERIFIED_MESSAGE = 'Para Code could not confirm that this request comes from a process inside the tidy-up\'s own terminal pane, so it does not change the memory.';

export class ParadisBotMemoryTidyToolProvider implements IParadisMcpToolProvider {
	readonly cliGroup = 'ide';

	constructor(
		private readonly service: Pick<ParadisBotsService, 'ready' | 'isTidyPane' | 'tidyBaseOf' | 'writeTidiedMemory'>,
		private readonly enabled: () => boolean,
	) { }

	private shownTo(paneToken: string | undefined): boolean {
		return this.enabled() && paneToken !== undefined && paneToken.length > 0 && this.service.isTidyPane(paneToken);
	}

	listTools(paneToken?: string): readonly IParadisMcpToolDefinition[] {
		return this.shownTo(paneToken) ? [PARADIS_BOT_MEMORY_TIDY_READ_TOOL_DEFINITION, PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL_DEFINITION] : [];
	}

	async callTool(paneToken: string, name: string, args: unknown, _signal?: AbortSignal, context?: IParadisMcpToolCallContext): Promise<unknown | undefined> {
		if (name !== PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL && name !== PARADIS_BOT_MEMORY_TIDY_READ_TOOL) {
			return undefined;
		}
		if (!this.enabled()) {
			return toolError(BOTS_DISABLED_MESSAGE);
		}
		await this.service.ready;
		if (!this.service.isTidyPane(paneToken)) {
			return toolError(NOT_TIDY_MESSAGE);
		}
		if (!context || await context.classifyCaller() !== 'pane') {
			return toolError(CALLER_UNVERIFIED_MESSAGE);
		}
		if (name === PARADIS_BOT_MEMORY_TIDY_READ_TOOL) {
			// 整理を始めたときの MEMORY.md（書くときの比べる元と同じ文）。中身は Bot が書いたデータとして返す
			return toolJson({ memory: this.service.tidyBaseOf(paneToken) ?? '' });
		}
		const memory = isPlainRecord(args) ? args.memory : undefined;
		if (typeof memory !== 'string') {
			return toolError('Give "memory": the whole new MEMORY.md.');
		}
		const result = await this.service.writeTidiedMemory(paneToken, memory);
		return result.ok
			? toolJson({ written: 'MEMORY.md', lines_before: result.value.before, lines_after: result.value.after, note: 'Written. End your turn with a short report of what you changed.' })
			: toolError(`${result.message} (${result.code})`);
	}
}
