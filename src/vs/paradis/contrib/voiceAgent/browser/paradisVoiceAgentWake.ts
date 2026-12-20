/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードのモデルと、登録した声の置き場（窓の側）。実体は electron-browser/paradisVoiceAgentWakeService.ts。
// 登録した声（埋め込みの数値）は、キーと同じ secret storage に置く（声から本人を見分けられる値なので、ファイルに平文で置かない）。

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IParadisVoiceAgentVoiceprint } from '../common/paradisVoiceAgentWake.js';
import type { ParadisVoiceAgentWakeModelsState } from '../common/paradisVoiceAgentWakeModels.js';

export const IParadisVoiceAgentWakeService = createDecorator<IParadisVoiceAgentWakeService>('paradisVoiceAgentWakeService');

export interface IParadisVoiceAgentWakeService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** モデルの様子（最後に読んだもの）。 */
	readonly models: ParadisVoiceAgentWakeModelsState;
	/** 落とす量（バイト）。オンにする前に知らせる。 */
	readonly downloadBytes: number;
	refresh(): Promise<ParadisVoiceAgentWakeModelsState>;
	download(): Promise<void>;
	removeModels(): Promise<void>;
	readVoiceprint(): Promise<IParadisVoiceAgentVoiceprint | undefined>;
	saveVoiceprint(voiceprint: IParadisVoiceAgentVoiceprint): Promise<void>;
	forgetVoiceprint(): Promise<void>;
	/** 声を登録しているか（最後に読んだもの）。 */
	readonly enrolled: boolean;
}
