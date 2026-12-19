/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントが道具を呼ぶ口（実体は electron-browser/paradisVoiceAgentToolsService.ts。shared process の組み込みの
// 呼び元のチャネルを呼ぶ）。届け先の窓・段・確かめ方は shared process が決める。

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IParadisVoiceAgentToolDeclaration } from '../common/paradisVoiceAgentLlm.js';

export const IParadisVoiceAgentToolsService = createDecorator<IParadisVoiceAgentToolsService>('paradisVoiceAgentToolsService');

export interface IParadisVoiceAgentToolResultText {
	readonly text: string;
	readonly isError: boolean;
}

export interface IParadisVoiceAgentToolsService {
	readonly _serviceBrand: undefined;
	/** 音声エージェントに開いている道具（段の上限に収まるもの）。読めなければ空。 */
	listTools(): Promise<readonly IParadisVoiceAgentToolDeclaration[]>;
	/** 道具を 1 つ呼ぶ。人が押して確かめた印は、この段では渡さない（読むだけの道具しか呼ばない）。 */
	callTool(name: string, args: unknown): Promise<IParadisVoiceAgentToolResultText>;
}
