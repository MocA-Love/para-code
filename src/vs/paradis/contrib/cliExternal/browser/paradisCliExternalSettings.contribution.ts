/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code の外から `para` を使う設定のスキーマ（設計: mock/cli-external/cli-external-design.html）。実体は shared process の
// 受け口（agentBrowser/node/paradisAgentBrowserService.ts の外の接続先の入口と、paradisCliPairing.ts の登録の受付）。

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PARADIS_CLI_EXTERNAL_ENABLED_SETTING } from '../../agentBrowser/common/paradisCliClientProtocol.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object',
	properties: {
		[PARADIS_CLI_EXTERNAL_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			// リポジトリの .vscode/settings.json から勝手にオンにされないよう、利用者の設定でだけ変えられる
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			markdownDescription: localize('paradis.cliExternal.enabled', "Para Code の外のターミナル（Warp・iTerm など）から `para` コマンドを使えるようにします（試験的）。コマンド「シェルに para コマンドを入れる」で外のターミナルに `para` を入れ、`para auth login` を打つと Para Code に確認が出て、Touch ID で許可した端末だけがつながります。\n\nつないだ端末から、許可したウィンドウのスペースとターミナルの一覧と、ターミナルの画面を読めます（`para ide list-spaces`・`para terminal list`・`para terminal read`）。「操作」まで許可した端末は、スペースの作成と自分で作ったスペースの削除もでき、「エージェントに頼む」まで許可した端末はエージェントの起動もできます。ブラウザは、これから使えるようにします。オフにすると、外からの要求と新しい登録をすべて断ります。"),
		},
	},
});
