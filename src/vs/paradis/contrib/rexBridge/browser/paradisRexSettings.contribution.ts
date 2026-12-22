/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { PARADIS_REX_DEVICES_SETTING, PARADIS_REX_ENABLED_SETTING, PARADIS_REX_FIT_SETTING } from '../common/paradisRexModel.js';

// Rex 連携の設定。値は shared process の Rex ブリッジが読む（paradisRexBridge.ts）。
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object',
	properties: {
		[PARADIS_REX_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('paradis.rex.enabled', "この Mac で動いている Rex のターミナルを、ペアリングしたモバイル端末から一覧し、開いたペインの画面を見て入力できるようにします。モバイル連携と同じ暗号化リレーを通り、新しいポートは開きません。端末ごとの許可は `#paradis.rex.devices#` で決めます。"),
		},
		[PARADIS_REX_DEVICES_SETTING]: {
			type: 'object',
			default: {},
			scope: ConfigurationScope.APPLICATION,
			additionalProperties: { type: 'string', enum: ['input', 'view'] },
			markdownDescription: localize('paradis.rex.devices', "Rex を見せるモバイル端末（端末の ID ごとに `input` は見る・入力する、`view` は見るだけ）。載っていない端末には見せません。「設定 (Para Code)」の「Rex 連携」で選べます。"),
		},
		[PARADIS_REX_FIT_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('paradis.rex.fitToPhone', "モバイルで Rex のペインを開いている間、そのペインの桁数と行数をモバイルの画面に合わせます。閉じた・離れた・接続が切れたときは元の大きさに戻します。合わせている間は Mac の Rex にも同じ大きさで表示されます。Mac で Rex を使い始めたら Mac 側へ譲り、モバイルで入力するかアプリを開き直すと、またモバイルの大きさになります。入力を許可した端末（`#paradis.rex.devices#` が `input`）だけが合わせられます。モバイルのアプリは 0.12.45 以降が必要です。"),
		},
	},
});
