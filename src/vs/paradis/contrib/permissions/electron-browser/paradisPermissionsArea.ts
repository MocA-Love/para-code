/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 統合のモーダルの「権限」の領域（案 D: 上に概要、その下に種類ごとの行）。
//
// 何が許されていて何ができないかを 1 か所で見せる。行の定義は ../common/paradisPermissionsModel.ts、macOS の権限は
// main のチャネル（../electron-main/paradisMacPermissionsMain.ts）と Computer Use の補助アプリの状態から読む。
// 設定の行は「設定」の領域と同じ設定キーを読み書きする（両方に出す）。台帳と決まりの行は見るだけで、変える場所へ移る。
// 本文・節・行の見た目は「設定」の領域のクラス（paradisSettingsDialog.css）をそのまま使う。
//
// 節は開いたときに 1 回だけ作り、値が変わったら節の中身だけを描き直す（左のナビのスクロール追従が節の要素を持つため）。

// 本文・節・行は「設定」の領域のクラスを使うので、その CSS も読む
import '../../paradisSettings/electron-browser/media/paradisSettingsDialog.css';
import './media/paradisPermissions.css';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { env } from '../../../../base/common/process.js';
import { context } from '../../../../base/parts/sandbox/electron-browser/globals.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ExtensionType } from '../../../../platform/extensions/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { getTelemetryLevel } from '../../../../platform/telemetry/common/telemetryUtils.js';
import type { INativeWindowConfiguration } from '../../../../platform/window/common/window.js';
import { INativeWorkbenchEnvironmentService } from '../../../../workbench/services/environment/electron-browser/environmentService.js';
import { isParadisSentryDevelopmentBuild } from '../../sentry/common/paradisSentryConfiguration.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchExtensionEnablementService, IWorkbenchExtensionManagementService } from '../../../../workbench/services/extensionManagement/common/extensionManagement.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { IParadisBotSummary, IParadisBotsService, PARADIS_BOTS_ENABLED_SETTING } from '../../bots/common/paradisBotsApi.js';
import { paradisBotPermissionOptions } from '../../bots/common/paradisBotSettingsModel.js';
import { PARADIS_BOTS_OPEN_COMMAND } from '../../bots/common/paradisBotsBandModel.js';
import { paradisRequestBotPageTab } from '../../bots/browser/paradisBotPageTabRequest.js';
import { paradisAgentDescriptor } from '../../agentChat/common/paradisAgentDescriptor.js';
import { IParadisComputerUseStatus, PARADIS_COMPUTER_USE_ENABLED_SETTING, PARADIS_COMPUTER_USE_REFRESH_METHOD, PARADIS_COMPUTER_USE_STATUS_CHANNEL, paradisParseComputerUseStatus } from '../../computerUse/common/paradisComputerUse.js';
import { IParadisHubAreaContainers, IParadisHubAreaView, IParadisHubAreaViewState, IParadisHubHost, PARADIS_HUB_CLOSE_AFTER_COMMAND, ParadisHubAreaId } from '../../paradisHub/electron-browser/paradisHub.js';
import { IParadisHubNavItem, paradisHubNavCaption, paradisHubNavItem, ParadisHubScrollSpy } from '../../paradisHub/electron-browser/paradisHubNav.js';
import { paradisMarkSettingsDialogOpen } from '../../paradisSettings/common/paradisSettingsDialogState.js';
import { paradisToggleChecked, paradisToggleValue } from '../../paradisSettings/common/paradisSettingsToggle.js';
import { paradisSettingsActionKind } from '../../paradisSettings/electron-browser/paradisSettingsDialog.js';
import { IParadisBotPatrolView } from '../../scheduledRuns/common/paradisScheduledRunBotPatrol.js';
import { IParadisBotTaskView } from '../../scheduledRuns/common/paradisScheduledRunBotTask.js';
import { IParadisScheduledRunsClient } from '../../scheduledRuns/electron-browser/paradisScheduledRunsClient.js';
import { IParadisMacPermissionsService, IParadisMacPermissionsSnapshot, PARADIS_MAC_PERMISSIONS_CHANNEL, paradisMacPermissionUrl, ParadisMacPermissionState, paradisParseMacPermissionsSnapshot } from '../common/paradisMacPermissions.js';
import {
	IParadisHelperPermissions,
	IParadisMacPermissionInfo,
	IParadisPermissionRow,
	IParadisPermissionValues,
	PARADIS_PERMISSION_CATEGORIES,
	PARADIS_PERMISSION_SETTING_KEYS,
	ParadisPermissionCategory,
	paradisMacPermissionInfos,
	paradisMacPermissionNeeded,
	paradisMacState,
	paradisEffectiveTelemetry,
	paradisPermissionOverview,
	paradisPermissionRows,
} from '../common/paradisPermissionsModel.js';

const $ = dom.$;

/** 概要の節の id。 */
export const PARADIS_PERMISSIONS_OVERVIEW_SECTION = 'ppm-sec-overview';

/** 種類の節の id。 */
export function paradisPermissionsSectionId(category: ParadisPermissionCategory): string {
	return `ppm-sec-${category}`;
}

// allow-any-unicode-next-line
const STR_SEARCH = localize('paradis.permissions.search', "権限を検索");
// allow-any-unicode-next-line
const STR_NOTE = localize('paradis.permissions.note', "macOS の権限は開くたびに読み直します");
// allow-any-unicode-next-line
const STR_CAN = localize('paradis.permissions.can', "できる:");
// allow-any-unicode-next-line
const STR_CANNOT = localize('paradis.permissions.cannot', "できない:");
// allow-any-unicode-next-line
const STR_FIXED = localize('paradis.permissions.chipFixed', "変更できません");
// allow-any-unicode-next-line
const STR_CONFIRM = localize('paradis.permissions.chipConfirm', "毎回確認");
// allow-any-unicode-next-line
const STR_LEDGER = localize('paradis.permissions.chipLedger', "覚えた許可");
// allow-any-unicode-next-line
const STR_VIEW = localize('paradis.permissions.chipView', "見るだけ");
// allow-any-unicode-next-line
const STR_WIDE = localize('paradis.permissions.chipWide', "広い許可");
// allow-any-unicode-next-line
const STR_ATTENTION = localize('paradis.permissions.chipAttention', "要対応");
// allow-any-unicode-next-line
const STR_EXPERIMENTAL = localize('paradis.permissions.chipExperimental', "試験中");
// allow-any-unicode-next-line
const STR_OPEN_SETTINGS = localize('paradis.permissions.openSettings', "設定で開く");
// allow-any-unicode-next-line
const STR_OPEN_SYSTEM_SETTINGS = localize('paradis.permissions.openSystemSettings', "システム設定を開く");
// allow-any-unicode-next-line
const STR_RESTART = localize('paradis.permissions.restart', "Para Code を再起動すると効きます。");
// allow-any-unicode-next-line
const STR_RESTART_ACTION = localize('paradis.permissions.restartAction', "再起動して反映");
// allow-any-unicode-next-line
const STR_NONE = localize('paradis.permissions.none', "ありません");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_KINDS = localize('paradis.permissions.navKinds', "種類");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_OTHER = localize('paradis.permissions.navOther', "ほかの領域");
// allow-any-unicode-next-line
const STR_NAV_SETTINGS = localize('paradis.permissions.navSettings', "設定");
// allow-any-unicode-next-line
const STR_NAV_NOTIFICATIONS = localize('paradis.permissions.navNotifications', "通知");

function categoryTitle(category: ParadisPermissionCategory | 'overview'): string {
	switch (category) {
		// allow-any-unicode-next-line
		case 'overview': return localize('paradis.permissions.cat.overview', "概要");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Mac: return localize('paradis.permissions.cat.mac', "macOS の権限");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.AgentIde: return localize('paradis.permissions.cat.agentIde', "エージェントに許すこと");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Cli: return localize('paradis.permissions.cat.cli', "CLI の接続先");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.VoiceAgent: return localize('paradis.permissions.cat.voiceAgent', "音声エージェント（試験中）");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Agent: return localize('paradis.permissions.cat.agent', "エージェントの起動と承認");
		case ParadisPermissionCategory.Bots: return localize('paradis.permissions.cat.bots', "Bot");
		case ParadisPermissionCategory.ComputerUse: return localize('paradis.permissions.cat.computerUse', "Computer Use");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Browser: return localize('paradis.permissions.cat.browser', "内蔵ブラウザ");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.BrowserExtensions: return localize('paradis.permissions.cat.browserExtensions', "ブラウザ拡張機能");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Upstream: return localize('paradis.permissions.cat.upstream', "拡張機能とワークスペースの信頼");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Mobile: return localize('paradis.permissions.cat.mobile', "モバイル・Rex");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Notifications: return localize('paradis.permissions.cat.notifications', "通知");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Outbound: return localize('paradis.permissions.cat.outbound', "更新と外への送信");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Files: return localize('paradis.permissions.cat.files', "ファイル");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Other: return localize('paradis.permissions.cat.other', "そのほか");
	}
}

function categoryDescription(category: ParadisPermissionCategory | 'overview'): string | undefined {
	switch (category) {
		// allow-any-unicode-next-line
		case 'overview': return localize('paradis.permissions.desc.overview', "オンなのに動けないものと、広い許可（あなたの権限のまま動くもの・この PC の外へ出るもの）を先に並べています。下の一覧には、すべての許可が種類ごとにあります。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Mac: return localize('paradis.permissions.desc.mac', "ターミナルで動くコマンドとエージェントは、Para Code 本体に付いた権限をそのまま使います。Computer Use の許可は本体ではなく「Para Code Computer Use」に付きます。状態は読むだけで、確認の画面は出しません。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.AgentIde: return localize('paradis.permissions.desc.agentIde', "エージェントが Para Code の MCP ツールと para コマンドでできることです。para コマンドは MCP と同じ道具なので、できることも同じです。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Cli: return localize('paradis.permissions.desc.cli', "Para Code の外のターミナルやスクリプトから para コマンドを使う接続先です。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.VoiceAgent: return localize('paradis.permissions.desc.voiceAgent', "声でエージェントを読み・動かす試験中の機能です。API キーとモデルは「設定」の「音声エージェント」で選びます。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Bots: return localize('paradis.permissions.desc.bots', "Bot ごとの権限・見回り・定期実行・GitHub の見張りと、すべての Bot に効く決まりです。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.ComputerUse: return localize('paradis.permissions.desc.computerUse', "「使う」がオンでも、補助アプリの macOS の許可と、アプリごとの承認がそろうまでは動きません。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Upstream: return localize('paradis.permissions.desc.upstream', "本家の拡張機能とワークスペースの信頼です。ここでは見るだけで、変えるときは本家の画面を開きます。");
		// allow-any-unicode-next-line
		case ParadisPermissionCategory.Mobile: return localize('paradis.permissions.desc.mobile', "ペアリングした端末からこの PC でできることです。");
		default: return undefined;
	}
}

function macStateChip(state: ParadisMacPermissionState, needed: boolean): { readonly label: string; readonly tone: 'success' | 'warning' | 'neutral' } {
	switch (state) {
		// allow-any-unicode-next-line
		case 'granted': return { label: localize('paradis.permissions.mac.granted', "許可済み"), tone: 'success' };
		// allow-any-unicode-next-line
		case 'denied': return { label: localize('paradis.permissions.mac.denied', "未許可"), tone: needed ? 'warning' : 'neutral' };
		// allow-any-unicode-next-line
		case 'not-determined': return { label: localize('paradis.permissions.mac.notDetermined', "まだ聞かれていない"), tone: 'neutral' };
		// allow-any-unicode-next-line
		case 'restricted': return { label: localize('paradis.permissions.mac.restricted', "制限されています"), tone: 'neutral' };
		// allow-any-unicode-next-line
		default: return { label: localize('paradis.permissions.mac.unknown', "確認できません"), tone: 'neutral' };
	}
}

/** Bot の定期実行の段の名前。 */
function botTaskTierLabel(tools: IParadisBotTaskView['tools']): string {
	switch (tools) {
		// allow-any-unicode-next-line
		case 'web': return localize('paradis.permissions.bot.tierWeb', "Web だけ");
		// allow-any-unicode-next-line
		case 'readWeb': return localize('paradis.permissions.bot.tierReadWeb', "Web と読む道具");
		// allow-any-unicode-next-line
		case 'bot': return localize('paradis.permissions.bot.tierBot', "会話と同じ権限");
		// allow-any-unicode-next-line
		default: return localize('paradis.permissions.bot.tierTidy', "記憶の整理");
	}
}

interface IBotSchedules {
	readonly patrol?: IParadisBotPatrolView;
	readonly tasks?: readonly IParadisBotTaskView[];
	/** 読めなかった（「なし」と区別する）。 */
	readonly failed?: true;
}

interface ISectionEntry {
	readonly element: HTMLElement;
	readonly head: HTMLElement;
	readonly body: HTMLElement;
	readonly nav: IParadisHubNavItem;
	/** 描いた行（検索で絞る）。描き直すたびに入れ替える。 */
	rows: HTMLElement[];
	/** 小見出しと「ありません」（検索中は隠す）。 */
	notes: HTMLElement[];
}

export class ParadisPermissionsArea extends Disposable implements IParadisHubAreaView {

	private readonly rows = paradisPermissionRows();
	private readonly macInfos = paradisMacPermissionInfos();
	private readonly content: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly sections = new Map<string, ISectionEntry>();
	private readonly scrollSpy: ParadisHubScrollSpy;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	/** 開いたときの値。再起動で効く設定が変わったかを見る。 */
	private readonly initialValues = new Map<string, unknown>();
	private activeSection = PARADIS_PERMISSIONS_OVERVIEW_SECTION;
	private visible = false;
	private mac: IParadisMacPermissionsSnapshot | undefined;
	private helper: IParadisHelperPermissions | undefined;
	private botSchedules: ReadonlyMap<string, IBotSchedules> = new Map();
	private refreshGeneration = 0;
	private scheduleGeneration = 0;
	/** 隠れている間に値が変わった（見えたら描く）。 */
	private dirty = false;
	/** 描いた Bot の権限に関わる欄（変わったときだけ描き直す。Bot の様子の変化では描き直さない）。 */
	private botSignature = '';
	private extensions: { readonly installed: number; readonly enabled: number } | undefined;
	private readonly macService: IParadisMacPermissionsService;
	/** 描いた部品（フォーカスの戻し先）。描き直すたびに入れ替える。 */
	private focusTargets = new Map<string, HTMLElement>();
	/** 今描いている節（行と小見出しをここへ記録する）。 */
	private current: ISectionEntry | undefined;

	constructor(
		containers: IParadisHubAreaContainers,
		private readonly host: IParadisHubHost,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IParadisBotsService private readonly botsService: IParadisBotsService,
		@IParadisScheduledRunsClient private readonly scheduledRunsClient: IParadisScheduledRunsClient,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkbenchExtensionManagementService private readonly extensionManagementService: IWorkbenchExtensionManagementService,
		@IWorkbenchExtensionEnablementService private readonly extensionEnablementService: IWorkbenchExtensionEnablementService,
		@ILogService private readonly logService: ILogService,
		@IProductService private readonly productService: IProductService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
	) {
		super();
		// 器が開いている間は、設定を切り替えたときの通知（器の裏に隠れる）を行の中の案内に任せる（設定の領域と同じ）
		this._register(paradisMarkSettingsDialogOpen());
		this.macService = ProxyChannel.toService<IParadisMacPermissionsService>(mainProcessService.getChannel(PARADIS_MAC_PERMISSIONS_CHANNEL));
		for (const row of this.rows) {
			if (row.restart && row.control?.kind === 'switch') {
				this.initialValues.set(row.control.key, this.configurationService.getValue(row.control.key));
			}
		}

		// ---- 見出しの行（検索欄と注記） ----
		const searchField = this._register(new ParadisInputField(containers.header, { ariaLabel: STR_SEARCH, placeholder: STR_SEARCH, icon: Codicon.search, small: true }));
		searchField.element.classList.add('psd-search');
		this.searchInput = searchField.inputElement;
		this._register(searchField.onDidChange(() => this.applySearch()));
		dom.append(containers.header, $('.psd-autosave')).textContent = STR_NOTE;

		// ---- 左のナビと本文 ----
		containers.content.classList.add('paradis-settings-area', 'paradis-permissions-area');
		this.content = dom.append(containers.content, $('.psd-content'));
		this.createSection(containers.nav, PARADIS_PERMISSIONS_OVERVIEW_SECTION, 'overview');
		paradisHubNavCaption(containers.nav, STR_NAV_CAPTION_KINDS);
		for (const category of PARADIS_PERMISSION_CATEGORIES) {
			this.createSection(containers.nav, paradisPermissionsSectionId(category), category);
		}
		paradisHubNavCaption(containers.nav, STR_NAV_CAPTION_OTHER);
		const settingsLink = paradisHubNavItem(containers.nav, STR_NAV_SETTINGS, { external: true });
		this._register(dom.addDisposableListener(settingsLink.element, dom.EventType.CLICK, () => this.host.open(ParadisHubAreaId.Settings)));
		const notificationsLink = paradisHubNavItem(containers.nav, STR_NAV_NOTIFICATIONS, { external: true });
		this._register(dom.addDisposableListener(notificationsLink.element, dom.EventType.CLICK, () => this.host.open(ParadisHubAreaId.Notifications)));

		this.scrollSpy = this._register(new ParadisHubScrollSpy({
			content: this.content,
			nav: containers.nav,
			sections: [...this.sections].map(([id, entry]) => ({ id, element: entry.element })),
			navItem: id => this.sections.get(id)?.nav.element,
			onDidSelect: id => this.activate(id),
		}));

		// ---- 値が変わったら描き直す ----
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (PARADIS_PERMISSION_SETTING_KEYS.some(key => e.affectsConfiguration(key)) || e.affectsConfiguration('security.workspace.trust.enabled')) {
				if (e.affectsConfiguration(PARADIS_COMPUTER_USE_ENABLED_SETTING) || e.affectsConfiguration(PARADIS_BOTS_ENABLED_SETTING)) {
					void this.refresh();
				} else {
					this.requestRender();
				}
			}
		}));
		this._register(this.botsService.onDidChange(() => {
			// Bot の様子（動いている・待っている）は頻繁に変わる。権限に関わる欄が変わったときだけ描き直す
			const signature = this.currentBotSignature();
			if (signature === this.botSignature) {
				return;
			}
			const idsChanged = signature.split('\n')[0] !== this.botSignature.split('\n')[0];
			this.botSignature = signature;
			if (idsChanged) {
				void this.refreshBotSchedules();
			} else {
				this.requestRender();
			}
		}));
		this._register(this.scheduledRunsClient.onDidChange(() => void this.refreshBotSchedules()));
		this._register(this.workspaceTrustManagementService.onDidChangeTrust(() => this.requestRender()));
		this.botSignature = this.currentBotSignature();
		this.activate(this.activeSection);
		this.render();
	}

	// ---- IParadisHubAreaView ----------------------------------------------------------------

	reveal(section: string | undefined): void {
		const target = section !== undefined && this.sections.has(section) ? section : this.activeSection;
		this.activate(target);
		if (section !== undefined && this.sections.has(section)) {
			this.scrollSpy.suppress(section);
			this.sections.get(section)?.element.scrollIntoView({ block: 'start' });
		}
	}

	setVisible(visible: boolean): void {
		const becameVisible = visible && !this.visible;
		this.visible = visible;
		if (becameVisible) {
			if (this.dirty) {
				this.render();
			}
			void this.refresh();
		}
	}

	layout(_width: number): void {
		// 幅は CSS に任せる
	}

	handleEscape(): boolean {
		if (this.searchInput.value.length > 0 && this.searchInput.ownerDocument.activeElement === this.searchInput) {
			this.searchInput.value = '';
			this.applySearch();
			return true;
		}
		return false;
	}

	saveViewState(): IParadisHubAreaViewState {
		return { section: this.activeSection, scrollTop: this.content.scrollTop };
	}

	restoreViewState(state: IParadisHubAreaViewState): void {
		if (state.section !== undefined && this.sections.has(state.section)) {
			this.activate(state.section);
		}
		if (state.scrollTop !== undefined) {
			this.content.scrollTop = state.scrollTop;
		}
	}

	// ---- 読み込み ----------------------------------------------------------------------------

	/** 外から読む値（macOS の権限・補助アプリ・Bot の予定・本家の拡張機能）を読み直して描く。 */
	private async refresh(): Promise<void> {
		const generation = ++this.refreshGeneration;
		const [mac, helper, schedules, extensions] = await Promise.all([this.readMac(), this.readHelper(), this.readBotSchedules(), this.readExtensions()]);
		// 後から始めた読み込みがあれば、古い結果で上書きしない
		if (this._store.isDisposed || generation !== this.refreshGeneration) {
			return;
		}
		this.mac = mac;
		this.helper = helper;
		this.botSchedules = schedules;
		this.extensions = extensions;
		this.render();
	}

	private async readMac(): Promise<IParadisMacPermissionsSnapshot | undefined> {
		try {
			return paradisParseMacPermissionsSnapshot(await this.macService.read());
		} catch (error) {
			this.logService.warn('[ParadisPermissions] could not read the macOS permissions', error);
			return undefined;
		}
	}

	/** Computer Use がオンのときだけ補助アプリに聞く（オフなら補助アプリを起こさない）。 */
	private async readHelper(): Promise<IParadisHelperPermissions | undefined> {
		if (this.configurationService.getValue(PARADIS_COMPUTER_USE_ENABLED_SETTING) !== true) {
			return undefined;
		}
		try {
			const status: IParadisComputerUseStatus | undefined = paradisParseComputerUseStatus(await this.sharedProcessService.getChannel(PARADIS_COMPUTER_USE_STATUS_CHANNEL).call<unknown>(PARADIS_COMPUTER_USE_REFRESH_METHOD));
			if (status?.availability === 'ok' && status.permissions) {
				return { ok: true, ...status.permissions };
			}
			if (status && status.availability !== 'unchecked' && status.availability !== 'ok') {
				// 部品が無い・起動できない・版が合わない など。macOS の許可は読めないが、使えないことは出す
				return { ok: false, accessibility: false, screenRecording: false };
			}
		} catch (error) {
			this.logService.warn('[ParadisPermissions] could not read the Computer Use status', error);
		}
		return undefined;
	}

	private async readBotSchedules(): Promise<ReadonlyMap<string, IBotSchedules>> {
		const schedules = new Map<string, IBotSchedules>();
		if (this.configurationService.getValue(PARADIS_BOTS_ENABLED_SETTING) !== true) {
			return schedules;
		}
		await Promise.all(this.botsService.snapshot.bots.map(async bot => {
			try {
				const [patrol, tasks] = await Promise.all([this.scheduledRunsClient.getBotPatrol(bot.id), this.scheduledRunsClient.getBotTasks(bot.id)]);
				schedules.set(bot.id, { patrol, tasks });
			} catch (error) {
				this.logService.warn('[ParadisPermissions] could not read the schedules of a bot', error);
				schedules.set(bot.id, { failed: true });
			}
		}));
		return schedules;
	}

	/** Bot の予定だけを読み直して描く（見回り・定期実行を変えたとき、Bot が増えたとき）。 */
	private async refreshBotSchedules(): Promise<void> {
		const generation = ++this.scheduleGeneration;
		const schedules = await this.readBotSchedules();
		if (!this._store.isDisposed && generation === this.scheduleGeneration) {
			this.botSchedules = schedules;
			this.requestRender();
		}
	}

	private async readExtensions(): Promise<{ readonly installed: number; readonly enabled: number } | undefined> {
		try {
			const installed = await this.extensionManagementService.getInstalled(ExtensionType.User);
			return { installed: installed.length, enabled: installed.filter(extension => this.extensionEnablementService.isEnabled(extension)).length };
		} catch (error) {
			this.logService.warn('[ParadisPermissions] could not read the installed extensions', error);
			return undefined;
		}
	}

	private values(): IParadisPermissionValues {
		return {
			setting: key => this.configurationService.getValue(key),
			mac: this.mac,
			computerUseHelper: this.helper,
			// Sentry の関門と同じ材料: 設定の段、--disable-telemetry、main がクラッシュの報告を止めたか、開発版か
			telemetry: paradisEffectiveTelemetry({
				level: getTelemetryLevel(this.configurationService),
				disableTelemetry: this.environmentService.disableTelemetry,
				crashReporterOff: (context.configuration() as INativeWindowConfiguration | undefined)?.paradisSentryDisabled === true,
				development: isParadisSentryDevelopmentBuild(env),
			}),
		};
	}

	// ---- 描く ----------------------------------------------------------------------------------

	private createSection(nav: HTMLElement, id: string, category: ParadisPermissionCategory | 'overview'): void {
		const navItem = paradisHubNavItem(nav, categoryTitle(category));
		this._register(dom.addDisposableListener(navItem.element, dom.EventType.CLICK, () => this.navigateTo(id)));
		const element = dom.append(this.content, $('section.psd-section'));
		element.id = id;
		const head = dom.append(element, $('h3.psd-section-head'));
		head.textContent = categoryTitle(category);
		const description = categoryDescription(category);
		if (description) {
			dom.append(element, $('.psd-section-desc')).textContent = description;
		}
		const body = dom.append(element, $('.ppm-section-body'));
		this.sections.set(id, { element, head, body, nav: navItem, rows: [], notes: [] });
	}

	private navigateTo(id: string): void {
		this.activate(id);
		this.scrollSpy.suppress(id);
		this.sections.get(id)?.element.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	private activate(id: string): void {
		this.activeSection = id;
		for (const [sectionId, entry] of this.sections) {
			entry.nav.setActive(sectionId === id);
		}
	}

	/** Bot の権限に関わる欄の署名。1 行目は Bot の id の並び（変われば予定を読み直す）。 */
	private currentBotSignature(): string {
		const bots = this.botsService.snapshot.bots;
		return [bots.map(bot => bot.id).join(','), ...bots.map(bot => JSON.stringify([bot.name, bot.agent, bot.permissionId, bot.paused, bot.watchGithub, bot.structuredChat, bot.needsYou]))].join('\n');
	}

	/** 見えていれば描き、隠れていれば見えたときに描く。 */
	private requestRender(): void {
		if (this.visible) {
			this.render();
		} else {
			this.dirty = true;
		}
	}

	/** 節の中身を描き直す。キーボードのフォーカスがあった部品へ、描いた後に戻す。 */
	private render(): void {
		if (this._store.isDisposed) {
			return;
		}
		const focused = this.content.ownerDocument.activeElement;
		const focusKey = dom.isHTMLElement(focused) && this.content.contains(focused) ? [...this.focusTargets].find(([, element]) => element === focused || element.contains(focused))?.[0] : undefined;
		this.focusTargets = new Map();
		this.dirty = false;
		const store = new DisposableStore();
		this.renderStore.value = store;
		const values = this.values();
		const overview = paradisPermissionOverview(this.rows, values);
		const bots = this.configurationService.getValue(PARADIS_BOTS_ENABLED_SETTING) === true ? this.botsService.snapshot.bots : [];
		const wideBots = bots.filter(bot => this.botPermissionDanger(bot));

		// 概要
		const overviewEntry = this.begin(PARADIS_PERMISSIONS_OVERVIEW_SECTION);
		const overviewBody = overviewEntry.body;
		// allow-any-unicode-next-line
		this.note(overviewBody, '.psd-group-head', localize('paradis.permissions.overviewAttention', "要対応 {0}", overview.attentionRows.length));
		if (overview.attentionRows.length === 0) {
			this.note(overviewBody, '.ppm-empty', STR_NONE);
		}
		for (const row of overview.attentionRows) {
			this.renderRow(overviewBody, row, values, store, 'overview');
		}
		// allow-any-unicode-next-line
		this.note(overviewBody, '.psd-group-head', localize('paradis.permissions.overviewWide', "広い許可 {0}", overview.wideRows.length + wideBots.length));
		if (overview.wideRows.length + wideBots.length === 0) {
			this.note(overviewBody, '.ppm-empty', STR_NONE);
		}
		for (const row of overview.wideRows) {
			this.renderRow(overviewBody, row, values, store, 'overview');
		}
		for (const bot of wideBots) {
			this.renderBotRow(overviewBody, bot, store, 'overview');
		}
		const totalAttention = overview.attentionRows.length;
		// allow-any-unicode-next-line
		this.setNavChip(PARADIS_PERMISSIONS_OVERVIEW_SECTION, totalAttention > 0 ? localize('paradis.permissions.navAttention', "要対応 {0}", totalAttention) : '');

		// 種類
		for (const category of PARADIS_PERMISSION_CATEGORIES) {
			const entry = this.begin(paradisPermissionsSectionId(category));
			let attention = 0;
			switch (category) {
				case ParadisPermissionCategory.Mac:
					attention = this.renderMac(entry, values, store);
					break;
				case ParadisPermissionCategory.Cli:
					// 外の para CLI の接続先（別の作業で足す）。接続先の一覧はここに描く
					// allow-any-unicode-next-line
					this.note(entry.body, '.ppm-empty', localize('paradis.permissions.cliEmpty', "まだ接続先はありません。"));
					break;
				case ParadisPermissionCategory.Upstream:
					this.renderUpstream(entry.body, store);
					break;
				default:
					break;
			}
			for (const row of this.rows.filter(candidate => candidate.category === category)) {
				this.renderRow(entry.body, row, values, store, 'list');
				if (row.attention?.(values) !== undefined) {
					attention++;
				}
			}
			if (category === ParadisPermissionCategory.Bots) {
				this.renderBots(entry.body, bots, store);
			}
			// allow-any-unicode-next-line
			this.setNavChip(paradisPermissionsSectionId(category), attention > 0 ? localize('paradis.permissions.navAttention', "要対応 {0}", attention) : '');
		}
		this.applySearch();
		if (focusKey) {
			this.focusTargets.get(focusKey)?.focus();
		}
	}

	/** 節の中身を空にして、これから描く行と小見出しをこの節に記録する。 */
	private begin(id: string): ISectionEntry {
		const entry = this.sections.get(id)!;
		dom.clearNode(entry.body);
		entry.rows = [];
		entry.notes = [];
		this.current = entry;
		return entry;
	}

	/** 小見出しか「ありません」を足す。 */
	private note(parent: HTMLElement, selector: '.psd-group-head' | '.ppm-empty', text: string): void {
		const element = dom.append(parent, $(selector));
		element.textContent = text;
		this.current?.notes.push(element);
	}

	private setNavChip(id: string, text: string): void {
		const nav = this.sections.get(id)?.nav;
		if (nav) {
			nav.chip.textContent = text;
			nav.chip.classList.toggle('ppm-nav-attention', text.length > 0);
		}
	}

	/** 行の名前・札・「できる / できない」と、要対応の案内。部品は呼ぶ側が足す。 */
	private renderRowShell(parent: HTMLElement, label: string, chips: readonly { readonly label: string; readonly tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }[], lines: readonly { readonly lead?: string; readonly text: string }[], warning: string | undefined): { readonly row: HTMLElement; readonly main: HTMLElement } {
		const row = dom.append(parent, $('.psd-row'));
		this.current?.rows.push(row);
		const main = dom.append(row, $('.psd-row-main'));
		const labelElement = dom.append(main, $('.psd-row-label'));
		dom.append(labelElement, $('span')).textContent = label;
		for (const chip of chips) {
			createParadisChip(labelElement, chip.label, chip.tone);
		}
		for (const line of lines) {
			const element = dom.append(main, $('.ppm-cando'));
			if (line.lead) {
				dom.append(element, $('span.ppm-cando-lead')).textContent = `${line.lead} `;
			}
			dom.append(element, $('span')).textContent = line.text;
		}
		if (warning) {
			const element = dom.append(main, $('.psd-row-warning'));
			element.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`));
			dom.append(element, $('span')).textContent = warning;
		}
		return { row, main };
	}

	private renderRow(parent: HTMLElement, spec: IParadisPermissionRow, values: IParadisPermissionValues, store: DisposableStore, place: 'overview' | 'list'): void {
		const chips: { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }[] = [];
		if (spec.experimental) {
			chips.push({ label: STR_EXPERIMENTAL, tone: 'info' });
		}
		switch (spec.kind) {
			case 'fixed': chips.push({ label: STR_FIXED, tone: 'neutral' }); break;
			case 'confirm': chips.push({ label: STR_CONFIRM, tone: 'neutral' }); break;
			case 'ledger': chips.push({ label: STR_LEDGER, tone: 'neutral' }); break;
			default: break;
		}
		const attention = spec.attention?.(values);
		if (attention && place === 'overview') {
			chips.push({ label: STR_ATTENTION, tone: 'warning' });
		} else if (spec.wide?.(values) && place === 'list') {
			chips.push({ label: STR_WIDE, tone: 'danger' });
		}
		const cannot = spec.cannot?.(values);
		const lines: { lead?: string; text: string }[] = [{ lead: STR_CAN, text: spec.can(values) }, ...(cannot ? [{ lead: STR_CANNOT, text: cannot }] : [])];
		const key = spec.control?.kind === 'switch' || spec.control?.kind === 'select' ? spec.control.key : undefined;
		const lock = key !== undefined ? this.settingLock(key) : undefined;
		if (lock === 'policy') {
			// allow-any-unicode-next-line
			lines.push({ text: localize('paradis.permissions.policy', "組織のポリシーで決まっているので、ここでは変えられません。") });
		}
		const { row, main } = this.renderRowShell(parent, spec.label, chips, lines, attention ?? (lock === 'workspace'
			// allow-any-unicode-next-line
			? localize('paradis.permissions.overridden', "ワークスペースの設定で上書きされています。ここで切り替えても、このウィンドウでは変わりません。")
			: undefined));
		row.dataset.ppmRow = spec.id;
		if (spec.restart && spec.control?.kind === 'switch' && this.configurationService.getValue(spec.control.key) !== this.initialValues.get(spec.control.key)) {
			const notice = dom.append(main, $('.psd-row-restart'));
			notice.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.info)}`));
			dom.append(notice, $('span.psd-row-restart-text')).textContent = STR_RESTART;
			const button = store.add(new ParadisButton(notice, { kind: 'primary', label: STR_RESTART_ACTION, small: true }));
			store.add(button.onDidClick(() => { void this.nativeHostService.relaunch(); }));
		}
		this.renderControl(row, spec, `${place}:${spec.id}`, store);
	}

	private renderControl(row: HTMLElement, spec: IParadisPermissionRow, focusKey: string, store: DisposableStore): void {
		const control = spec.control;
		if (!control) {
			return;
		}
		const holder = dom.append(row, $('.ppm-control'));
		switch (control.kind) {
			case 'switch': {
				const registered = this.isRegistered(control.key);
				const toggle = store.add(new ParadisSwitch(holder, { checked: paradisToggleChecked(this.configurationService.getValue(control.key), control.inverted === true), ariaLabel: spec.label, disabled: !registered || this.settingLock(control.key) === 'policy' }));
				this.focusTargets.set(focusKey, toggle.element);
				store.add(toggle.onDidChange(checked => void this.write(control.key, paradisToggleValue(checked, control.inverted === true))));
				break;
			}
			case 'select': {
				const value = this.configurationService.getValue(control.key);
				const select = store.add(new ParadisSelect(holder, this.contextViewService, this.configurationService, control.choices, typeof value === 'string' ? value : undefined, { ariaLabel: spec.label, className: 'psd-select' }));
				select.enabled = this.isRegistered(control.key) && this.settingLock(control.key) !== 'policy';
				const native = [...select.element.children].find((child): child is HTMLElement => dom.isHTMLElement(child) && child.tagName === 'SELECT');
				if (native) {
					this.focusTargets.set(focusKey, native);
				}
				store.add(select.onDidChange(next => void this.write(control.key, next)));
				break;
			}
			case 'settings': {
				const button = store.add(new ParadisButton(holder, { kind: 'secondary', label: STR_OPEN_SETTINGS, icon: Codicon.chevronRight, small: true }));
				this.focusTargets.set(focusKey, button.element);
				store.add(button.onDidClick(() => this.host.open(ParadisHubAreaId.Settings, control.section)));
				break;
			}
			case 'command': {
				const button = store.add(new ParadisButton(holder, { kind: 'secondary', label: control.label, small: true }));
				this.focusTargets.set(focusKey, button.element);
				store.add(button.onDidClick(() => void this.runCommand(control.commandId, ...(control.args ?? []))));
				break;
			}
		}
	}

	/** macOS の権限の行。要対応の数を返す。 */
	private renderMac(entry: ISectionEntry, values: IParadisPermissionValues, store: DisposableStore): number {
		// macOS ではない窓では、節ごと出さない
		const macintosh = this.mac?.macintosh ?? isMacintosh;
		entry.element.classList.toggle('ppm-not-mac', !macintosh);
		entry.nav.element.classList.toggle('hidden', !macintosh);
		entry.element.classList.toggle('hidden', !macintosh);
		if (!macintosh) {
			return 0;
		}
		let attention = 0;
		const computerUseOn = this.configurationService.getValue(PARADIS_COMPUTER_USE_ENABLED_SETTING) === true;
		for (const owner of ['app', 'helper'] as const) {
			this.note(entry.body, '.psd-group-head', owner === 'app'
				// allow-any-unicode-next-line
				? localize('paradis.permissions.mac.groupApp', "Para Code 本体（ターミナルのコマンドとエージェントも使う）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.mac.groupHelper', "Para Code Computer Use（Computer Use だけが使う）"));
			for (const info of this.macInfos.filter(candidate => candidate.owner === owner)) {
				const needed = paradisMacPermissionNeeded(values, info.id);
				if (needed) {
					attention++;
				}
				this.renderMacRow(entry.body, info, paradisMacState(values, info.id), needed, owner === 'helper' && !computerUseOn, owner === 'helper' && this.helper?.ok === false, store);
			}
		}
		return attention;
	}

	private renderMacRow(parent: HTMLElement, info: IParadisMacPermissionInfo, state: ParadisMacPermissionState, needed: boolean, helperOff: boolean, helperUnavailable: boolean, store: DisposableStore): void {
		const chip = macStateChip(state, needed);
		const lines: { lead?: string; text: string }[] = [{ text: info.use }];
		if (helperOff && this.helper === undefined) {
			// allow-any-unicode-next-line
			lines.push({ text: localize('paradis.permissions.mac.helperOff', "Computer Use がオフなので、補助アプリには聞いていません。") });
		} else if (helperUnavailable) {
			// allow-any-unicode-next-line
			lines.push({ text: localize('paradis.permissions.mac.helperUnavailable', "補助アプリが使える状態ではないので、許可を読めません。Computer Use の「状態を確認…」で理由を確かめます。") });
		} else if (state === 'unknown' && info.unreadable) {
			// allow-any-unicode-next-line
			lines.push({ text: localize('paradis.permissions.mac.unreadable', "この版では状態を読めません。システム設定で確かめてください。") });
		}
		const warning = needed
			// allow-any-unicode-next-line
			? localize('paradis.permissions.mac.neededWarning', "使う機能がオンですが、許可がありません。システム設定で許可します。")
			: undefined;
		const { row } = this.renderRowShell(parent, info.label, [chip], lines, warning);
		row.dataset.ppmRow = `mac-${info.id}`;
		const holder = dom.append(row, $('.ppm-control'));
		const button = store.add(new ParadisButton(holder, { kind: 'secondary', label: STR_OPEN_SYSTEM_SETTINGS, icon: Codicon.linkExternal, small: true }));
		this.focusTargets.set(`mac:${info.id}`, button.element);
		store.add(button.onDidClick(() => void this.nativeHostService.openExternal(paradisMacPermissionUrl(info.id, this.productService.darwinBundleIdentifier))));
	}

	/** 本家の拡張機能とワークスペースの信頼（見るだけ）。 */
	private renderUpstream(parent: HTMLElement, store: DisposableStore): void {
		const trustEnabled = this.configurationService.getValue('security.workspace.trust.enabled') !== false;
		const trusted = this.workspaceTrustManagementService.isWorkspaceTrusted();
		const trustText = !trustEnabled
			// allow-any-unicode-next-line
			? localize('paradis.permissions.trust.disabled', "信頼の確認を止めています。どのフォルダでも、拡張機能・タスク・デバッグがすべて動きます")
			: trusted
				// allow-any-unicode-next-line
				? localize('paradis.permissions.trust.trusted', "このウィンドウのフォルダは信頼済みです。拡張機能・タスク・デバッグがすべて動きます")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.trust.restricted', "このウィンドウのフォルダは制限モードです。信頼が要る機能は止まっています");
		const trustChips = [{ label: STR_VIEW, tone: 'neutral' as const }, ...(!trustEnabled ? [{ label: STR_WIDE, tone: 'danger' as const }] : [])];
		// allow-any-unicode-next-line
		const trustRow = this.renderRowShell(parent, localize('paradis.permissions.trust', "ワークスペースの信頼"), trustChips, [{ lead: STR_CAN, text: trustText }], undefined);
		// allow-any-unicode-next-line
		this.renderCommandButton(trustRow.row, localize('paradis.permissions.trust.action', "信頼を管理"), 'workbench.trust.manage', 'upstream:trust', store);

		const extensionsText = this.extensions
			// allow-any-unicode-next-line
			? localize('paradis.permissions.extensions.count', "入れた拡張機能 {0} 件のうち {1} 件が有効です。拡張機能はあなたの権限のまま、ファイル・ネットワーク・ターミナルを使えます", this.extensions.installed, this.extensions.enabled)
			// allow-any-unicode-next-line
			: localize('paradis.permissions.extensions.unknown', "拡張機能はあなたの権限のまま、ファイル・ネットワーク・ターミナルを使えます");
		// allow-any-unicode-next-line
		const extensionsRow = this.renderRowShell(parent, localize('paradis.permissions.extensions', "本家の拡張機能"), [{ label: STR_VIEW, tone: 'neutral' }], [{ lead: STR_CAN, text: extensionsText }], undefined);
		// allow-any-unicode-next-line
		this.renderCommandButton(extensionsRow.row, localize('paradis.permissions.extensions.action', "拡張機能を開く"), 'workbench.view.extensions', 'upstream:extensions', store);
	}

	private renderCommandButton(row: HTMLElement, label: string, commandId: string, focusKey: string, store: DisposableStore, ...args: unknown[]): void {
		const holder = dom.append(row, $('.ppm-control'));
		const button = store.add(new ParadisButton(holder, { kind: 'secondary', label, small: true }));
		this.focusTargets.set(focusKey, button.element);
		store.add(button.onDidClick(() => void this.runCommand(commandId, ...args)));
	}

	/** Bot ごとの行。 */
	private renderBots(parent: HTMLElement, bots: readonly IParadisBotSummary[], store: DisposableStore): void {
		if (this.configurationService.getValue(PARADIS_BOTS_ENABLED_SETTING) !== true) {
			return;
		}
		// allow-any-unicode-next-line
		this.note(parent, '.psd-group-head', localize('paradis.permissions.bot.group', "Bot ごと"));
		if (bots.length === 0) {
			// allow-any-unicode-next-line
			this.note(parent, '.ppm-empty', localize('paradis.permissions.bot.empty', "Bot はまだありません。"));
			return;
		}
		for (const bot of bots) {
			this.renderBotRow(parent, bot, store, 'list');
		}
	}

	private botPermissionDanger(bot: IParadisBotSummary): boolean {
		return paradisBotPermissionOptions(bot.agent).find(option => option.id === bot.permissionId)?.danger === true;
	}

	private renderBotRow(parent: HTMLElement, bot: IParadisBotSummary, store: DisposableStore, place: 'overview' | 'list'): void {
		const option = paradisBotPermissionOptions(bot.agent).find(candidate => candidate.id === (bot.permissionId ?? 'default'));
		// allow-any-unicode-next-line
		const permission = option?.label ?? localize('paradis.permissions.bot.permissionDefault', "既定");
		const agent = paradisAgentDescriptor(bot.agent)?.displayName ?? bot.agent;
		const schedules = this.botSchedules.get(bot.id);
		const chips: { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }[] = [{ label: agent, tone: 'neutral' }];
		if (bot.paused) {
			// allow-any-unicode-next-line
			chips.push({ label: localize('paradis.permissions.bot.paused', "一時停止中"), tone: 'neutral' });
		}
		if (this.botPermissionDanger(bot) && place === 'list') {
			chips.push({ label: STR_WIDE, tone: 'danger' });
		}
		const lines: { lead?: string; text: string }[] = [];
		// allow-any-unicode-next-line
		lines.push({ lead: localize('paradis.permissions.bot.permission', "権限:"), text: this.botPermissionText(permission, option?.danger === true) });
		// allow-any-unicode-next-line
		lines.push({ lead: localize('paradis.permissions.bot.schedule', "自動で動く:"), text: this.botScheduleText(bot, schedules) });
		// allow-any-unicode-next-line
		lines.push({ lead: localize('paradis.permissions.bot.approval', "承認:"), text: this.botApprovalText(bot) });
		// allow-any-unicode-next-line
		lines.push({ text: localize('paradis.permissions.bot.howToChange', "変えるときは Bot を開き、設定のタブで変えます。開くと、眠っていない Bot は会話を始めます。") });
		const { row } = this.renderRowShell(parent, bot.name, chips, lines, undefined);
		row.dataset.ppmRow = `bot-${bot.id}`;
		const holder = dom.append(row, $('.ppm-control'));
		// allow-any-unicode-next-line
		const button = store.add(new ParadisButton(holder, { kind: 'secondary', label: localize('paradis.permissions.bot.open', "Bot を開く"), small: true }));
		this.focusTargets.set(`${place}:bot:${bot.id}`, button.element);
		store.add(button.onDidClick(() => {
			// Bot のページは Bot の会話のタブに重なり、器の下に出る。閉じてから、次に出すタブを設定にして開く
			this.host.close();
			paradisRequestBotPageTab(bot.id, 'settings');
			void this.commandService.executeCommand(PARADIS_BOTS_OPEN_COMMAND, bot.id, { read: true });
		}));
	}

	private botPermissionText(permission: string, danger: boolean): string {
		return danger
			// allow-any-unicode-next-line
			? localize('paradis.permissions.bot.permissionDanger', "{0}。会話と「会話と同じ権限」の定期実行は、エージェントの確認なしで動きます", permission)
			// allow-any-unicode-next-line
			: localize('paradis.permissions.bot.permissionNormal', "{0}。見回りと絞った段の定期実行は、いつも読むだけで動きます", permission);
	}

	private botScheduleText(bot: IParadisBotSummary, schedules: IBotSchedules | undefined): string {
		const parts: string[] = [];
		if (schedules?.patrol?.enabled) {
			// allow-any-unicode-next-line
			parts.push(localize('paradis.permissions.bot.patrolOn', "見回り（読むだけ）"));
		}
		const tasks = (schedules?.tasks ?? []).filter(task => task.enabled);
		if (tasks.length > 0) {
			const tiers = [...new Set(tasks.map(task => botTaskTierLabel(task.tools)))].join(' / ');
			// allow-any-unicode-next-line
			parts.push(localize('paradis.permissions.bot.tasks', "定期実行 {0} 件（{1}）", tasks.length, tiers));
		}
		if (bot.watchGithub) {
			// allow-any-unicode-next-line
			parts.push(localize('paradis.permissions.bot.github', "GitHub の見張り（読むだけ・5 分ごと）"));
		}
		if (schedules?.failed) {
			// allow-any-unicode-next-line
			return localize('paradis.permissions.bot.scheduleFailed', "読めませんでした");
		}
		if (parts.length === 0) {
			return schedules === undefined
				// allow-any-unicode-next-line
				? localize('paradis.permissions.bot.scheduleUnknown', "読み込み中です")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.bot.scheduleNone', "なし（話しかけたときと、ほかの Bot の伝言で起きます）");
		}
		// allow-any-unicode-next-line
		return parts.join(localize('paradis.permissions.bot.separator', "、"));
	}

	private botApprovalText(bot: IParadisBotSummary): string {
		const structured = bot.structuredChat
			// allow-any-unicode-next-line
			? localize('paradis.permissions.bot.structured', "許可と質問は会話の画面とモバイルに出ます")
			// allow-any-unicode-next-line
			: localize('paradis.permissions.bot.terminal', "許可と質問はターミナルに出ます");
		return bot.needsYou > 0
			// allow-any-unicode-next-line
			? localize('paradis.permissions.bot.needsYou', "{0}。あなたの番 {1} 件", structured, bot.needsYou)
			: structured;
	}

	// ---- 操作 ----------------------------------------------------------------------------------

	private isRegistered(key: string): boolean {
		return Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[key] !== undefined;
	}

	/**
	 * 設定が、ここで書くユーザー設定より強いところで決まっているか。`policy` は組織のポリシー（変えられない）、
	 * `workspace` はワークスペースかフォルダの設定（書いても、このウィンドウの実際の値は変わらない）。
	 */
	private settingLock(key: string): 'policy' | 'workspace' | undefined {
		const inspected = this.configurationService.inspect(key);
		if (inspected.policyValue !== undefined) {
			return 'policy';
		}
		const overridden = (value: { readonly workspaceValue?: unknown; readonly workspaceFolderValue?: unknown }) => value.workspaceValue !== undefined || value.workspaceFolderValue !== undefined;
		return overridden(inspected) || this.workspaceContextService.getWorkspace().folders.some(folder => overridden(this.configurationService.inspect(key, { resource: folder.uri })))
			? 'workspace'
			: undefined;
	}

	private async write(key: string, value: unknown): Promise<void> {
		if (!this.isRegistered(key)) {
			return;
		}
		try {
			// スコープは設定スキーマの宣言に任せる（設定の領域と同じ）
			await this.configurationService.updateValue(key, value, ConfigurationTarget.USER);
		} catch (error) {
			// 書けなかった（ポリシー・壊れた settings.json など）。部品を今の値へ戻す
			this.logService.warn(`[ParadisPermissions] could not write ${key}`, error);
			this.requestRender();
		}
	}

	/** 行のボタンのコマンド。器の中の領域へ移るもの・器を開いたまま実行するもの・閉じてから実行するものを、設定の領域と同じ表で分ける。 */
	private async runCommand(commandId: string, ...args: unknown[]): Promise<void> {
		const action = paradisSettingsActionKind(commandId);
		if (action.kind === 'area') {
			this.host.open(action.area, action.section);
			return;
		}
		if (action.kind === 'keepOpen') {
			const result = await this.commandService.executeCommand(commandId, ...args);
			if (result === PARADIS_HUB_CLOSE_AFTER_COMMAND && !this._store.isDisposed) {
				this.host.close();
			}
			return;
		}
		this.host.close();
		void this.commandService.executeCommand(commandId, ...args);
	}

	/** 検索語で行を絞り、当たりの無い節は隠す。 */
	private applySearch(): void {
		const query = this.searchInput.value.trim().toLowerCase();
		for (const entry of this.sections.values()) {
			let hits = 0;
			for (const row of entry.rows) {
				const hit = query.length === 0 || (row.textContent ?? '').toLowerCase().includes(query);
				row.classList.toggle('hidden', !hit);
				if (hit) {
					hits++;
				}
			}
			for (const head of entry.notes) {
				head.classList.toggle('hidden', query.length > 0);
			}
			const notMac = entry.element.classList.contains('ppm-not-mac');
			const hidden = notMac || (query.length > 0 && hits === 0 && !(entry.head.textContent ?? '').toLowerCase().includes(query));
			entry.element.classList.toggle('hidden', hidden);
			entry.nav.element.classList.toggle('hidden', hidden);
		}
	}
}
