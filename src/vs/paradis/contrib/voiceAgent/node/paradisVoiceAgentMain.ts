/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Voice Agent の声の会話の utility process の入口。「声」の窓で初めてマイクのボタンを押したときに、renderer の
// IParadisVoiceAgentVoiceService が起動する。音声入力（paradisSpeechEngineMain）とは別の入口にしてある。
// utility process は入口とウィンドウの組で 1 つと決まっていて、同じ入口を 2 回起動すると前の方が止められるため。
// 配布版に入れるため build/next/index.ts の desktopEntryPoints にも載せてある。

import { dirname } from '../../../../base/common/path.js';
import { FileAccess } from '../../../../base/common/network.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Server as UtilityProcessServer } from '../../../../base/parts/ipc/node/ipc.mp.js';
import { isUtilityProcess } from '../../../../base/parts/sandbox/node/electronTypes.js';
import { createParadisSpeechEngineHost } from '../../dictation/node/paradisSpeechEngineService.js';
import { PARADIS_VOICE_AGENT_SESSION_CHANNEL } from '../common/paradisVoiceAgentSession.js';
import { ParadisVoiceAgentSession } from './paradisVoiceAgentSession.js';
import { paradisVoiceSocketFactory } from './paradisVoiceSocket.js';

if (!isUtilityProcess(process)) {
	throw new Error('paradisVoiceAgentMain must run in a utility process');
}

// FileAccess.asFileUri('') は out/ を指す。その親がアプリの root（配布版は Contents/Resources/app）
const appRoot = dirname(FileAccess.asFileUri('').fsPath);
const server = new UtilityProcessServer();
const session = new ParadisVoiceAgentSession({
	helper: createParadisSpeechEngineHost(process.platform, appRoot, !!process.env['VSCODE_DEV']),
	socketFactory: paradisVoiceSocketFactory,
});
server.registerChannel(PARADIS_VOICE_AGENT_SESSION_CHANNEL, ProxyChannel.fromService(session, new DisposableStore()));
