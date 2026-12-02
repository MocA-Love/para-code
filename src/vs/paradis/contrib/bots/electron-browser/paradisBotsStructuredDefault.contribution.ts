/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話の既定（`paradis.bots.structuredChat.default`）への同意を聞く（Q693 の 6 本目、#1300 のレビュー MEDIUM-1）。
// 同意は shared process の記録で持ち、設定の値と記録の両方が含む範囲だけが使われる。この窓は、起動したとき・前面に出たとき・
// 設定が変わったときに、設定が記録を超えていれば聞く（paradisBotStructuredConsent.ts）。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';
import { IParadisBotsService, PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING } from '../common/paradisBotsApi.js';
import { paradisBotStructuredChatDefault } from '../common/paradisBots.js';
import { ParadisBotStructuredConsentPrompter } from '../common/paradisBotStructuredConsent.js';

class ParadisBotsStructuredDefaultContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.paradisBotsStructuredDefault';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IHostService hostService: IHostService,
		@IParadisDialogService paradisDialogService: IParadisDialogService,
		@IParadisBotsService botsService: IParadisBotsService,
	) {
		super();
		const prompter = new ParadisBotStructuredConsentPrompter({
			setting: () => paradisBotStructuredChatDefault(configurationService.getValue(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING)),
			writeSetting: value => configurationService.updateValue(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING, value === 'off' ? undefined : value, ConfigurationTarget.USER),
			consent: () => botsService.structuredChatConsent().catch(() => []),
			grant: agents => botsService.grantStructuredChatConsent(agents).catch(() => false),
			confirm: async agents => {
				const names = agents.map(agent => agent === 'claude' ? 'Claude Code' : 'Codex').join(localize('paradis.bots.structuredDefaultConfirmAnd', "・"));
				const { confirmed } = await paradisDialogService.confirm({
					message: localize('paradis.bots.structuredDefaultConfirm', "{0} の Bot の会話を吹き出しで受け取るのを既定にしますか?", names),
					detail: localize('paradis.bots.structuredDefaultConfirmDetail', "試験中の機能です。Bot ごとに決めていない Bot（新しく作る Bot も）の会話を、Para Code が利用者の Claude Code（Agent SDK）・Codex（app-server）で起こし、許可・質問を吹き出しのカードで受け取ります。それぞれの規約でこの使い方が認められるかの確認が済むまでは試験としてお使いください。承認するまでは今までどおりターミナルで動きます。"),
					primaryButton: localize('paradis.bots.structuredDefaultConfirmAction', "既定にする"),
				});
				return confirmed;
			},
			hasFocus: () => hostService.hasFocus,
		});
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING)) {
				void prompter.check();
			}
		}));
		// 前面の窓が無いときに変わった・起動する前に書かれた・確かめの途中で窓を閉じた値も、次に前面に出た窓が聞く
		this._register(hostService.onDidChangeFocus(focused => {
			if (focused) {
				void prompter.check();
			}
		}));
		void prompter.check();
	}
}

registerWorkbenchContribution2(ParadisBotsStructuredDefaultContribution.ID, ParadisBotsStructuredDefaultContribution, WorkbenchPhase.AfterRestored);
