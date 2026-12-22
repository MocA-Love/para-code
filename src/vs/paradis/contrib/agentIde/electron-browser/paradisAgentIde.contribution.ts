/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// IDE 操作ツール（O1）とスキルの設置（O4）のウィンドウ側の登録。
//  - 設定 `paradis.agentIde.*` のスキーマ
//  - shared process の MCP サーバーから呼ばれるチャネル（paradisAgentIdeChannel.ts）
//  - 「設定 (Para Code)」のボタンから呼ぶ「スキルを設置」コマンド

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationNode, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import {
	PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING,
	PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING,
	PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING,
	PARADIS_AGENT_IDE_ELEVATE_WITH_TOUCH_ID_SETTING,
	PARADIS_AGENT_IDE_CHANNEL,
	PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING, PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING,
	PARADIS_AGENT_IDE_INSTALL_SKILLS_COMMAND_ID,
	PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING,
	PARADIS_AGENT_IDE_SKILLS_CHANNEL,
} from '../common/paradisAgentIde.js';
import { ParadisAgentIdeChannel } from './paradisAgentIdeChannel.js';
import { IParadisAgentIdeSkillInspection, IParadisAgentIdeSkillInstallRequest, IParadisAgentIdeSkillInstallResult, paradisAgentIdeSkillInstallPlan } from '../common/paradisAgentIdeSkillPlan.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';

const paradisConfigurationNodeBase = Object.freeze<IConfigurationNode>({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object'
});

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...paradisConfigurationNodeBase,
	properties: {
		[PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING]: {
			type: 'boolean',
			default: false,
			// リポジトリの .vscode/settings.json から勝手にオンにされないよう、利用者の設定でだけ変えられる
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.allowActions', "Para Code の MCP ツールを使って、エージェントが他のターミナルへ入力を送る・Claude Code や Codex を起動する・スペース（worktree）を作る・自分で作ったターミナルを閉じることを許可します。\n\nオフの間も、自分のスペースのターミナルの一覧・画面の読み取り・終わるまで待つことはできます。\n\n**起動されたエージェントや送った指示は、呼び出したエージェントのサンドボックスと許可設定の外で動きます。** Web ページなどに仕込まれた指示を読んだエージェントが、それを別のエージェントへ伝えてしまう危険もあります。許可待ち・質問中・作業中のエージェントへは Enter を送らず、送った文には「別のエージェントから」の印を付けます。"),
		},
		[PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING]: {
			type: 'string',
			enum: ['space', 'window'],
			default: 'space',
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			enumDescriptions: [
				// allow-any-unicode-next-line
				localize('paradis.agentIde.actionScope.space', "同じスペースのターミナルだけ。エージェント自身が作ったターミナルとスペースには、スペースが違っても送れます。"),
				// allow-any-unicode-next-line
				localize('paradis.agentIde.actionScope.window', "同じウィンドウのすべてのターミナル。別のウィンドウへは送れません。"),
			],
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.actionScope', "エージェントが入力を送れる範囲です。`#paradis.agentIde.allowActions#` がオンのときだけ使われます。「同じウィンドウ全体」にすると、別のスペースのターミナルの画面も読めるようになります。"),
		},
		[PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.readOtherSpaces', "エージェントが、同じウィンドウの別のスペースのターミナルの画面も読めるようにします。オフの間に読めるのは、そのエージェントのスペースのターミナルと、そのエージェントが作ったものだけです。\n\nオンにすると、Web ページなどに仕込まれた指示で、別のリポジトリで表示した秘密（`.env` の中身など）が外へ持ち出される危険があります。"),
		},
		[PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.allowShellCommands', "エージェントが、Claude Code / Codex の動いていないシェルへ Enter を送る（コマンドを実行する）こと、シェルのターミナルを開くこと、スペースを作るときに setup スクリプトと自動実行のコマンドを走らせることを許可します。`#paradis.agentIde.allowActions#` がオンのときだけ使われます。\n\n**これらのコマンドは、エージェント自身のサンドボックスと許可設定の外で、あなたの権限のまま実行されます。**"),
		},
		[PARADIS_AGENT_IDE_ELEVATE_WITH_TOUCH_ID_SETTING]: {
			type: 'boolean',
			default: false,
			// 窓と shared process（組み込みの呼び元の確かめ方）で同じ値を読むので、ウィンドウごとに変えない
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.elevateWithTouchId', "人だけの操作（声で確定した、シェルへの Enter など）を実行する前に、Touch ID でも確かめます。オフの間は、話しかけるキーを押しながらの「許可」か、画面のボタンだけで確定します。Touch ID を使えない環境（Windows・Linux と、Touch ID の無い Mac）では、オンにするとこれらの操作を断ります。"),
		},
		[PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.markAgentInput', "エージェントがほかのエージェントのターミナルへ送った文の先頭に、「別のエージェントからの文で、利用者が打ったものではない」という印を付けます。\n\n**オフにすると、受け取ったエージェントが、別のエージェントからの文をあなたの指示と取り違えるおそれがあります。** Web ページなどに仕込まれた指示が、あなたの指示として別のエージェントへ伝わりやすくなります。"),
		},
		[PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			restricted: true,
			// allow-any-unicode-next-line
			markdownDescription: localize('paradis.agentIde.forceRemoveOwnSpaces', "エージェントが自分で作ったスペース（ワークツリー）を、未コミットの変更や未追跡のファイルが残っていても、確認なしで削除できるようにします（`remove_space` の `force`）。オフの間は、変更の残ったスペースの削除は確認のダイアログを出します。変更ごと消すときは、git が無視しているファイル（`.env`・`node_modules` など）も一緒に消えます。`#paradis.agentIde.allowActions#` がオンのときだけ使われます。\n\n変更の無いスペースは、この設定に関係なく、作ったエージェントが確認なしで削除できます（あなたが開いているスペース、あなたのターミナルがあるスペースを除く）。"),
		},
	}
});

/** MCP サーバー（shared process）から呼ばれるチャネルを、このウィンドウの分だけ登録する。 */
class ParadisAgentIdeContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisAgentIde';

	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		sharedProcessService.registerChannel(PARADIS_AGENT_IDE_CHANNEL, this._register(instantiationService.createInstance(ParadisAgentIdeChannel)));
	}
}

registerWorkbenchContribution2(ParadisAgentIdeContribution.ID, ParadisAgentIdeContribution, WorkbenchPhase.AfterRestored);

// allow-any-unicode-next-line
const AGENT_LABEL: Record<IParadisAgentIdeSkillInspection['agent'], string> = { claude: 'Claude Code', codex: 'Codex' };

/**
 * Claude Code と Codex のスキルの置き場所へ、Para Code のスキルファイルを置く。
 * 押したときだけ書く。置く前に場所を見せて確かめ、中身の違うファイルがあれば上書きするかを別に聞く。
 */
class ParadisInstallAgentSkillsAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_AGENT_IDE_INSTALL_SKILLS_COMMAND_ID,
			// allow-any-unicode-next-line
			title: localize2('paradis.agentIde.installSkills', "Claude Code と Codex に Para Code のスキルを設置"),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const channel = accessor.get(ISharedProcessService).getChannel(PARADIS_AGENT_IDE_SKILLS_CHANNEL);
		const dialogService = accessor.get(IDialogService);
		const paradisDialogService = accessor.get(IParadisDialogService);
		const notificationService = accessor.get(INotificationService);
		const logService = accessor.get(ILogService);

		let inspections: IParadisAgentIdeSkillInspection[];
		try {
			inspections = await channel.call<IParadisAgentIdeSkillInspection[]>('inspect');
		} catch (error) {
			logService.warn('[ParadisAgentIde] skill inspection failed', error);
			// allow-any-unicode-next-line
			notificationService.notify({ severity: Severity.Error, message: localize('paradis.agentIde.skills.inspectFailed', "スキルの置き場所を確かめられませんでした。") });
			return;
		}
		const plan = paradisAgentIdeSkillInstallPlan(inspections);
		const describe = (inspection: IParadisAgentIdeSkillInspection) => {
			switch (inspection.state) {
				// allow-any-unicode-next-line
				case 'missing': return localize('paradis.agentIde.skills.stateMissing', "{0}: {1}（新しく作ります）", AGENT_LABEL[inspection.agent], inspection.path);
				// allow-any-unicode-next-line
				case 'same': return localize('paradis.agentIde.skills.stateSame', "{0}: {1}（同じ内容が既にあります）", AGENT_LABEL[inspection.agent], inspection.path);
				// allow-any-unicode-next-line
				case 'different': return localize('paradis.agentIde.skills.stateDifferent', "{0}: {1}（別の内容のファイルがあります）", AGENT_LABEL[inspection.agent], inspection.path);
				// allow-any-unicode-next-line
				case 'notAFile': return localize('paradis.agentIde.skills.stateNotAFile', "{0}: {1}（ファイルではないため触りません）", AGENT_LABEL[inspection.agent], inspection.path);
			}
		};
		const detail = inspections.map(describe).join('\n');

		if (plan.missing.length === 0 && plan.different.length === 0) {
			// allow-any-unicode-next-line
			await dialogService.info(localize('paradis.agentIde.skills.nothingToDo', "設置するものはありません。"), detail);
			return;
		}

		const { confirmed } = await paradisDialogService.confirm({
			// allow-any-unicode-next-line
			message: localize('paradis.agentIde.skills.confirm', "Para Code のスキルファイルを設置しますか？"),
			// allow-any-unicode-next-line
			detail: localize('paradis.agentIde.skills.confirmDetail', "{0}\n\nスキルファイルは「Para Code の MCP ツールでガイドを読む」ようエージェントに伝えるだけの短い文書です。", detail),
			// allow-any-unicode-next-line
			primaryButton: localize('paradis.agentIde.skills.confirmAction', "設置"),
		});
		if (!confirmed) {
			return;
		}

		let overwrite = false;
		if (plan.different.length > 0) {
			const { result } = await dialogService.prompt<'overwrite' | 'keep' | undefined>({
				type: Severity.Warning,
				// allow-any-unicode-next-line
				message: localize('paradis.agentIde.skills.overwriteConfirm', "別の内容の SKILL.md が既にあります。上書きしますか？"),
				detail: plan.different.map(describe).join('\n'),
				buttons: [
					// allow-any-unicode-next-line
					{ label: localize('paradis.agentIde.skills.overwrite', "上書きする"), run: () => 'overwrite' as const },
					// allow-any-unicode-next-line
					{ label: localize('paradis.agentIde.skills.keep', "上書きしない"), run: () => 'keep' as const },
				],
				cancelButton: true,
			});
			if (result === undefined) {
				return;
			}
			overwrite = result === 'overwrite';
		}

		const requests: IParadisAgentIdeSkillInstallRequest[] = [
			...plan.missing.map(inspection => ({ agent: inspection.agent, overwrite: false })),
			// 確かめたときの中身の指紋を添え、その後に書き換わっていたら上書きしない
			...plan.different.map(inspection => ({ agent: inspection.agent, overwrite, ...(inspection.fingerprint !== undefined ? { expectedFingerprint: inspection.fingerprint } : {}) })),
		];
		let results: IParadisAgentIdeSkillInstallResult[];
		try {
			results = await channel.call<IParadisAgentIdeSkillInstallResult[]>('install', [requests]);
		} catch (error) {
			logService.warn('[ParadisAgentIde] skill install failed', error);
			// allow-any-unicode-next-line
			notificationService.notify({ severity: Severity.Error, message: localize('paradis.agentIde.skills.installFailed', "スキルファイルを設置できませんでした。") });
			return;
		}
		const installed = results.filter(result => result.outcome === 'installed' || result.outcome === 'overwritten');
		const failed = results.filter(result => result.outcome === 'failed');
		if (failed.length > 0) {
			logService.warn('[ParadisAgentIde] some skill files were not written', failed);
		}
		notificationService.notify({
			severity: failed.length > 0 ? Severity.Warning : Severity.Info,
			message: failed.length > 0
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.skills.partial', "{0} 件を設置し、{1} 件は書き込めませんでした: {2}", installed.length, failed.length, failed.map(result => result.path).join(', '))
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.skills.done', "{0} 件のスキルファイルを設置しました。次に起動した Claude Code / Codex から使えます。", installed.length),
		});
	}
}

registerAction2(ParadisInstallAgentSkillsAction);
