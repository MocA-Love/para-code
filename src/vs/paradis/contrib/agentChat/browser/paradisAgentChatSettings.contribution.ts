/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// デスクトップのチャット表示の設定。画面そのものは electron-browser 側（会話を shared process から引く）。

import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING, PARADIS_AGENT_CHAT_ENABLED_SETTING, PARADIS_AGENT_CHAT_SEND_KEY_SETTING } from '../common/paradisAgentChat.js';
import { PARADIS_CODEX_AUTO_CONTINUE_SETTING } from '../../mobileRelay/common/paradisCodexOverloadContinue.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object',
	properties: {
		[PARADIS_AGENT_CHAT_ENABLED_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: isMacintosh
				? localize('paradis.agentChat.enabledMac', "エディタエリアのターミナルで動いている Claude Code / Codex を、同じタブの中でチャット表示に切り替えられるようにします（`⌘⇧J` またはタブ列の吹き出しのボタン）。チャットで送った文と回答はターミナルへ入力されます。試験中の機能の会話は、この設定に関わらずいつもチャット表示です。")
				: localize('paradis.agentChat.enabledOther', "エディタエリアのターミナルで動いている Claude Code / Codex を、同じタブの中でチャット表示に切り替えられるようにします（`Ctrl+Shift+J` またはタブ列の吹き出しのボタン）。チャットで送った文と回答はターミナルへ入力されます。試験中の機能の会話は、この設定に関わらずいつもチャット表示です。オンの間は、エージェントのタブで `Ctrl+Shift+J` がシェルへ送られません。"),
		},
		[PARADIS_AGENT_CHAT_SEND_KEY_SETTING]: {
			type: 'string',
			enum: ['enter', 'modEnter'],
			enumDescriptions: [
				localize('paradis.agentChat.sendKey.enter', "Enter で送信し、Shift+Enter で改行します。"),
				isMacintosh
					? localize('paradis.agentChat.sendKey.modEnterMac', "⌘Enter で送信し、Enter で改行します。")
					: localize('paradis.agentChat.sendKey.modEnterOther', "Ctrl+Enter で送信し、Enter で改行します。"),
			],
			default: 'enter',
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('paradis.agentChat.sendKey', "チャット表示の入力欄で送信に使うキー。日本語入力の変換を確定する Enter では送信しません。"),
		},
		[PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('paradis.agentChat.collapseSteps', "チャット表示で、エージェントが使った道具と考えた内容を、最初は閉じた 1 行（何をしたか・件数・失敗と実行中の印）にまとめます。押すと開きます。オフにすると、1 件だけのものと実行中のものを今までどおり開いて出します。"),
		},
		[PARADIS_CODEX_AUTO_CONTINUE_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('paradis.agentChat.codexAutoContinueOnOverload', "Codex がサーバーの混み合いで止まったとき（「Selected model is at capacity」など）、30 秒・60 秒・120 秒と間を空けて自動で `continue` を送ります。3 回続けても混み合ったままなら止めて知らせます。待つ間にほかの入力があったときは送りません。送ったことはモバイルと PC の会話に出ます。"),
		},
	},
});
