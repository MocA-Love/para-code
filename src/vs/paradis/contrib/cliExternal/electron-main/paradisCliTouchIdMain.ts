/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録（`para auth login`）を許可するときの Touch ID（main プロセス）。Electron の `systemPreferences` は
// main プロセスにしか無いので、renderer の確認のダイアログからこのチャネルを呼ぶ。paradis.mainProcess.contribution.ts から
// 1 回だけ登録する。

import { systemPreferences } from 'electron';
import { Event } from '../../../../base/common/event.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ParadisCliTouchIdMethod, ParadisCliTouchIdResult, PARADIS_CLI_TOUCH_ID_CHANNEL } from '../common/paradisCliTouchId.js';

export interface IParadisCliTouchIdChannelHost {
	registerChannel(channelName: string, channel: IServerChannel<string>): void;
}

/** 同時に 1 つだけ求める（2 つ目は待たずに断る）。 */
let prompting = false;

function canPrompt(): boolean {
	try {
		return process.platform === 'darwin' && systemPreferences.canPromptTouchID();
	} catch {
		return false;
	}
}

class ParadisCliTouchIdChannel implements IServerChannel<string> {
	listen<T>(_ctx: string, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: string, command: string, arg?: unknown): Promise<T> {
		switch (command) {
			case ParadisCliTouchIdMethod.CanPrompt:
				return canPrompt() as T;
			case ParadisCliTouchIdMethod.Prompt: {
				if (!canPrompt()) {
					return 'unavailable' satisfies ParadisCliTouchIdResult as T;
				}
				if (prompting) {
					return 'failed' satisfies ParadisCliTouchIdResult as T;
				}
				const reason = typeof arg === 'string' && arg.length > 0 ? arg.slice(0, 200) : 'allow a terminal to use Para Code';
				prompting = true;
				try {
					await systemPreferences.promptTouchID(reason);
					return 'ok' satisfies ParadisCliTouchIdResult as T;
				} catch {
					return 'failed' satisfies ParadisCliTouchIdResult as T;
				} finally {
					prompting = false;
				}
			}
		}
		throw new Error(`Method not found: ${command}`);
	}
}

/** main プロセスにチャネルを登録する。 */
export function paradisRegisterCliTouchId(host: IParadisCliTouchIdChannelHost): void {
	host.registerChannel(PARADIS_CLI_TOUCH_ID_CHANNEL, new ParadisCliTouchIdChannel());
}
