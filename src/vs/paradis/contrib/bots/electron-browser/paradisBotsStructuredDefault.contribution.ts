/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話の既定（`paradis.bots.structuredChat.default`）をオンにしたときに確かめる（Q693 の 6 本目）。設定の画面・
// 設定 (Para Code) のダイアログ・settings.json のどこで変えても、使う側（`off` 以外）へ変わったら、前面のウィンドウが 1 回だけ
// 規約の確認が済んでいないことを確かめ、やめたら `off` に戻す。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';
import { PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING } from '../common/paradisBotsApi.js';
import { paradisBotStructuredChatDefault, ParadisBotStructuredChatDefault, paradisBotStructuredDefaultNeedsConfirm } from '../common/paradisBots.js';

class ParadisBotsStructuredDefaultContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.paradisBotsStructuredDefault';

	private current: ParadisBotStructuredChatDefault;
	private asking = false;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IHostService private readonly hostService: IHostService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
	) {
		super();
		this.current = this.read();
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING)) {
				void this.onChange();
			}
		}));
	}

	private read(): ParadisBotStructuredChatDefault {
		return paradisBotStructuredChatDefault(this.configurationService.getValue(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING));
	}

	private async onChange(): Promise<void> {
		const previous = this.current;
		const next = this.read();
		this.current = next;
		// 確かめるのは前面のウィンドウだけ（ウィンドウの数だけ確かめを出さない）
		if (this.asking || !paradisBotStructuredDefaultNeedsConfirm(previous, next) || !this.hostService.hasFocus) {
			return;
		}
		this.asking = true;
		try {
			const { confirmed } = await this.paradisDialogService.confirm({
				message: localize('paradis.bots.structuredDefaultConfirm', "Bot の会話を吹き出しで受け取るのを既定にしますか?"),
				detail: localize('paradis.bots.structuredDefaultConfirmDetail', "試験中の機能です。Bot ごとに決めていない Bot（新しく作る Bot も）の会話を、Para Code が利用者の Claude Code（Agent SDK）・Codex（app-server）で起こし、許可・質問を吹き出しのカードで受け取ります。それぞれの規約でこの使い方が認められるかの確認が済むまでは試験としてお使いください。この版で使えないときは、今までどおりターミナルで動きます。"),
				primaryButton: localize('paradis.bots.structuredDefaultConfirmAction', "既定にする"),
			});
			if (!confirmed && this.read() === next) {
				await this.configurationService.updateValue(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING, previous === 'off' ? undefined : previous, ConfigurationTarget.USER);
			}
		} finally {
			this.asking = false;
		}
	}
}

registerWorkbenchContribution2(ParadisBotsStructuredDefaultContribution.ID, ParadisBotsStructuredDefaultContribution, WorkbenchPhase.AfterRestored);
