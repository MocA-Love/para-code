/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェント（試験中）の別ウィンドウ「声」を開くコマンドと、タイトルバーのボタン。どちらも試験の機能が
// オンの間だけ出す（when 句。オフの間はコマンドパレットにも出ない）。ボタンはタイトルバー中央の「エージェントで開く」
// （order -1000）・「エージェント一覧」（-999）・「ブラウザ一覧」（-998）の右隣（-997）。

import './media/paradisVoiceAgentWindow.css';
import '../browser/paradisVoiceAgentWindowService.js';
import './paradisVoiceAgentVoiceService.js';
import './paradisVoiceAgentToolsService.js';
import './paradisVoiceAgentWakeService.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindings, KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { renderParadisActionButton } from '../../../browser/paradisActionButton.js';
import { IParadisVoiceAgentWindowService, ParadisVoiceAgentWindowFocusContext } from '../browser/paradisVoiceAgentWindowService.js';
import { PARADIS_VOICE_AGENT_ENABLED_SETTING } from '../common/paradisVoiceAgent.js';

const OPEN_COMMAND_ID = 'paradis.voiceAgent.open';
const CLOSE_COMMAND_ID = 'paradis.voiceAgent.closeWindow';
const BLOCK_COMMAND_ID = 'paradis.voiceAgent.blockEditorShortcut';
const ENABLED = ContextKeyExpr.equals(`config.${PARADIS_VOICE_AGENT_ENABLED_SETTING}`, true);

class ParadisOpenVoiceAgentAction extends Action2 {
	constructor() {
		super({
			id: OPEN_COMMAND_ID,
			title: localize2('paradis.voiceAgent.open', "音声エージェント"),
			category: localize2('paradis.voiceAgent.category', "Para Code"),
			icon: Codicon.mic,
			f1: true,
			precondition: ENABLED,
			menu: [{
				id: MenuId.TitleBarAdjacentCenter,
				order: -997,
				when: ContextKeyExpr.and(IsSessionsWindowContext.toNegated(), ENABLED),
			}],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IParadisVoiceAgentWindowService).open();
	}
}

/** タイトルバーのボタン本体（エージェント一覧と同じ UI キットの素のボタン。数のバッジは持たない）。 */
class ParadisVoiceAgentTitleBarWidget extends BaseActionViewItem {
	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('paradis-titlebar-button', 'paradis-voice-agent-titlebar-widget');
		container.setAttribute('role', 'button');
		const label = localize('paradis.voiceAgent.titleBar', "声");
		renderParadisActionButton(container, { icon: Codicon.mic, label });
		const hover = localize('paradis.voiceAgent.titleBarHover', "音声エージェント（試験中）");
		container.setAttribute('aria-label', hover);
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), container, hover));
	}
}

class ParadisVoiceAgentWindowContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisVoiceAgentWindow';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(actionViewItemService.register(
			MenuId.TitleBarAdjacentCenter,
			OPEN_COMMAND_ID,
			(action, options) => instantiationService.createInstance(ParadisVoiceAgentTitleBarWidget, action, options),
			undefined,
		));
	}
}

/**
 * 「声」の窓の中で押したとき、メインの窓のエディタを閉じてしまうキー（エージェント一覧の窓と同じ理由。
 * paradisAgentLiveWindowKeybindings.ts）。閉じるキーは「声」の窓を閉じ、ほかは何もしない。
 */
const WEIGHT = KeybindingWeight.WorkbenchContrib + 1;
const CLOSE_KEYBINDINGS: readonly IKeybindings[] = [
	{ primary: KeyMod.CtrlCmd | KeyCode.KeyW, win: { primary: KeyMod.CtrlCmd | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyCode.KeyW] } },
	{
		mac: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyW },
		linux: { primary: KeyMod.Alt | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyW] },
		win: { primary: KeyMod.Alt | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyW] },
	},
];
const BLOCKED_KEYBINDINGS: readonly IKeybindings[] = [
	{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.KeyW) },
	{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyW) },
	{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyW) },
	{ primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyCode.KeyU) },
	{ mac: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyT } },
];

CommandsRegistry.registerCommand(CLOSE_COMMAND_ID, accessor => accessor.get(IParadisVoiceAgentWindowService).close());
for (const keybinding of CLOSE_KEYBINDINGS) {
	KeybindingsRegistry.registerKeybindingRule({ id: CLOSE_COMMAND_ID, weight: WEIGHT, when: ParadisVoiceAgentWindowFocusContext, ...keybinding });
}
// 空のコマンドで打ち消すと macOS のメニューのアクセラレータへ流れるので、実体のあるコマンドで受ける
CommandsRegistry.registerCommand(BLOCK_COMMAND_ID, () => { });
for (const keybinding of BLOCKED_KEYBINDINGS) {
	KeybindingsRegistry.registerKeybindingRule({ id: BLOCK_COMMAND_ID, weight: WEIGHT, when: ParadisVoiceAgentWindowFocusContext, ...keybinding });
}

registerAction2(ParadisOpenVoiceAgentAction);
registerWorkbenchContribution2(ParadisVoiceAgentWindowContribution.ID, ParadisVoiceAgentWindowContribution, WorkbenchPhase.AfterRestored);
