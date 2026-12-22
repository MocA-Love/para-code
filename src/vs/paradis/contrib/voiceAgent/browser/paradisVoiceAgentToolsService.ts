/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントが道具を呼ぶ口（実体は electron-browser/paradisVoiceAgentToolsService.ts。shared process の組み込みの
// 呼び元のチャネルを呼ぶ）。届け先の窓・段・確かめ方は shared process が決める。

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IParadisVoiceAgentToolCall, IParadisVoiceAgentToolDeclaration } from '../common/paradisVoiceAgentLlm.js';

export const IParadisVoiceAgentToolsService = createDecorator<IParadisVoiceAgentToolsService>('paradisVoiceAgentToolsService');

export interface IParadisVoiceAgentToolResultText {
	readonly text: string;
	readonly isError: boolean;
}

export interface IParadisVoiceAgentToolsService {
	readonly _serviceBrand: undefined;
	/** 音声エージェントに開いている道具（段の上限に収まるもの）。読めなければ空。 */
	listTools(): Promise<readonly IParadisVoiceAgentToolDeclaration[]>;
	/**
	 * 道具を 1 つ呼ぶ。`humanPressed` は、この 1 回について人が「はい」と言った・窓の「許可」を押した印（会話の側だけが
	 * 決める。コマンドの引数からは受けない）。
	 */
	callTool(name: string, args: unknown, humanPressed?: boolean): Promise<IParadisVoiceAgentToolResultText>;
	/** 新しい会話を始めた（声の窓を開いた）。閉じたときに断るようにした呼び出しを、また通す。 */
	open(): Promise<void>;
	/** 声の窓を閉じた。順番を待っている書き込みを捨て、open まで呼び出しを断ってもらう。 */
	cancel(): Promise<void>;
	/**
	 * 確かめる前に、その呼び出しの読み上げる文を Para Code の中身から作る（エージェントの承認・質問への答えなど）。
	 * 引数が合わない・もう待っていないなら error（確かめずに LLM へ返す）。特に無ければ undefined。
	 */
	prepare?(call: IParadisVoiceAgentToolCall): Promise<{ readonly kind: 'confirm'; readonly text: string } | { readonly kind: 'error'; readonly text: string } | undefined>;
}
