/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot の設定。読むのは Bot の帯（paradisBotsBand.ts）。Bot はデスクトップだけなので、electron-browser の
// paradisBotsBand.contribution.ts から読み込む。

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PARADIS_BOTS_ENABLED_SETTING, PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING } from '../common/paradisBotsApi.js';

const paradisConfigurationNodeBase = Object.freeze<IConfigurationNode>({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object'
});

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...paradisConfigurationNodeBase,
	properties: {
		[PARADIS_BOTS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.bots.enabled', "（試験中）スペースのビューの「プロジェクト」の上に Bot の帯を出し、名前と役割を持って動き続ける Bot を作れるようにします。"),
		},
		[PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING]: {
			type: 'string',
			enum: ['off', 'claude', 'codex', 'both'],
			enumDescriptions: [
				localize('paradis.bots.structuredChatDefault.off', "使わない。Bot の設定で選んだ Bot だけ吹き出しで受け取ります"),
				localize('paradis.bots.structuredChatDefault.claude', "Claude Code の Bot。Bot の設定で切った Bot は除きます"),
				localize('paradis.bots.structuredChatDefault.codex', "Codex の Bot。Bot の設定で切った Bot は除きます"),
				localize('paradis.bots.structuredChatDefault.both', "Claude Code と Codex の Bot。Bot の設定で切った Bot は除きます"),
			],
			default: 'off',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.bots.structuredChatDefault', "（試験中）Bot の設定で決めていない Bot（新しく作る Bot も）の会話を、ターミナルではなく吹き出しで受け取り、許可や質問にカードで答えるようにします。Claude Code・Codex の規約の確認が済むまでは使わない（`off`）のままにしてください。この版で使えないときは、選んでもターミナルで動きます。"),
		},
	},
});
