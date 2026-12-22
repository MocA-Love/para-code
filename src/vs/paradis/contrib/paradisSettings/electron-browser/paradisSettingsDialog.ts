/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 統合のモーダルの「設定」の領域（以前の「設定 (Para Code)」ダイアログ）。fork が足した設定 (paradis.*) だけを、機能ごとの
// セクションへまとめて出す。標準の設定エディタで `@id:paradis.*` を検索しても同じ項目には
// 辿り着けるが、そちらは「どの機能の設定か」「どのダイアログから細かく設定するのか」が
// 並び順からは読み取れない。ここでは機能単位のセクション + 専用ダイアログへの導線を持たせる。
//
// 値の読み書きは IConfigurationService へ直接行い、変更は即保存する (フッターの保存ボタンなし)。
// 器（上段の切り替え・左のナビ・見出しの行）は統合のモーダル（paradisHub）が持ち、ここは左のナビの項目と本文を描く。
// 使用量と通知の行は、それぞれ統合のモーダルの「使用量」「通知」の領域へ移し、ここには入口（ほかの領域）だけを置く（Q537 の 35 A）。

import './media/paradisSettingsDialog.css';
import * as dom from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { paradisCanUseWindowTransparency } from '../../../../platform/window/common/paradisWindowTransparency.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { INativeWorkbenchEnvironmentService } from '../../../../workbench/services/environment/electron-browser/environmentService.js';
import { paradisMarkSettingsDialogOpen } from '../common/paradisSettingsDialogState.js';
import { paradisToggleChecked, paradisToggleValue } from '../common/paradisSettingsToggle.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisCheck } from '../../../browser/paradisCheck.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { IParadisHubAreaContainers, IParadisHubAreaView, IParadisHubAreaViewState, IParadisHubHost, PARADIS_HUB_CLOSE_AFTER_COMMAND, ParadisHubAreaId } from '../../paradisHub/electron-browser/paradisHub.js';
import { paradisHubNavCaption, paradisHubNavItem, ParadisHubScrollSpy } from '../../paradisHub/electron-browser/paradisHubNav.js';
import { PARADIS_AGENT_IDE_INSTALL_SKILLS_COMMAND_ID } from '../../agentIde/common/paradisAgentIde.js';
import { PARADIS_SHOW_CODEX_HOOK_STATUS_COMMAND_ID } from '../../agentHookTrust/common/paradisCodexHookTrust.js';
import { PARADIS_CLAUDE_MOD_APPROVAL_WAIT_SETTING, PARADIS_CLAUDE_MOD_ENABLED_SETTING } from '../../claudeMod/common/paradisClaudeMod.js';
import { PARADIS_ANTIGRAVITY_APPROVAL_WAIT_SETTING } from '../../agentBrowser/common/paradisAntigravityApproval.js';
import { PARADIS_COMPUTER_USE_ALLOW_OPERATING_READ_ONLY_APPS_SETTING, PARADIS_COMPUTER_USE_BLOCK_SYSTEM_SURFACES, PARADIS_COMPUTER_USE_CONFIRM_FOREGROUND_SETTING, PARADIS_COMPUTER_USE_ENABLED_SETTING, PARADIS_COMPUTER_USE_SHOW_CURSOR_SETTING, PARADIS_COMPUTER_USE_SHOW_STATUS_COMMAND_ID } from '../../computerUse/common/paradisComputerUse.js';
import { PARADIS_PRESET_FOLDERS_SETTING } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { PARADIS_BROWSER_HOME_PAGE_SETTING, PARADIS_BROWSER_IMPORT_LOGINS_COMMAND_ID, PARADIS_BROWSER_SITE_PERMISSIONS_COMMAND_ID } from '../../browserSettings/common/paradisBrowserSettings.js';
import { paradisResourceTitleBarFormatTitle, paradisResourceTitleBarItemLabel } from '../../resourceMonitor/common/paradisResourceTitleBar.js';
import { PARADIS_TRANSPARENCY_ENABLED_KEY, paradisTransparencyRestartPending } from '../../windowTransparency/common/paradisTransparency.js';
import { PARADIS_REX_ENABLED_SETTING, PARADIS_REX_FIT_SETTING } from '../../rexBridge/common/paradisRexModel.js';
import { ParadisRexSettingsPanel } from '../../rexBridge/electron-browser/paradisRexSettingsPanel.js';
import { PARADIS_VOICE_AGENT_ENABLED_SETTING } from '../../voiceAgent/common/paradisVoiceAgent.js';
import { ParadisVoiceAgentSettingsPanel } from '../../voiceAgent/electron-browser/paradisVoiceAgentSettingsPanel.js';
import { PARADIS_BOTS_ENABLED_SETTING, PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING } from '../../bots/common/paradisBotsApi.js';
import { PARADIS_AGENT_HIBERNATION_ENABLED_SETTING, PARADIS_AGENT_HIBERNATION_IDLE_MINUTES_SETTING } from '../../agentHibernation/common/paradisAgentHibernation.js';
import {
	PARADIS_MENU_BAR_INCLUDE_REMOTE_SETTING,
	PARADIS_MENU_BAR_MENU_USAGE_SETTING,
	PARADIS_MENU_BAR_MENU_WORKING_COUNT_SETTING,
	PARADIS_MENU_BAR_MULTIPLE_ACCOUNTS_SETTING,
	PARADIS_MENU_BAR_PLAIN_MENU_SETTING,
	PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
	PARADIS_MENU_BAR_TITLE_SETTING,
	PARADIS_MENU_BAR_USAGE_STYLE_SETTING,
	PARADIS_MENU_BAR_USAGE_WINDOW_SETTING,
} from '../../menuBar/common/paradisMenuBar.js';

const $ = dom.$;

/** 表示のオン/オフをまとめた節（Q537 の 35 A）。 */
export const PARADIS_SETTINGS_TITLEBAR_SECTION_ID = 'psd-sec-titlebar';
/** 「Rex 連携」の節（行の下に Rex サーバーの様子と許可する端末の表を描く）。 */
const PARADIS_REX_SETTINGS_SECTION_ID = 'psd-sec-rex';
/** 「音声エージェント」の節（入り切りの行の下に、オンの間だけ作り・モデル・API キーなどを描く）。 */
const PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID = 'psd-sec-voiceagent';
/** 以前の「使用量」「通知」の節。いまは統合のモーダルの「使用量」「通知」の領域を開く。 */
export const PARADIS_SETTINGS_LEGACY_USAGE_SECTION_ID = 'psd-sec-usage';
export const PARADIS_SETTINGS_LEGACY_NOTIFICATIONS_SECTION_ID = 'psd-sec-notif';

// allow-any-unicode-next-line
const STR_SEARCH_PLACEHOLDER = localize('paradis.settings.searchPlaceholder', "設定を検索");
// allow-any-unicode-next-line
const STR_AUTOSAVE = localize('paradis.settings.autosave', "変更は即保存されます");
// allow-any-unicode-next-line
const STR_SEARCH_EMPTY = localize('paradis.settings.searchEmpty', "一致する設定はありません");
/** 検索の件数を読み上げるまでの待ち。打つたびに読まれないようにする。 */
const SEARCH_STATUS_DELAY_MS = 500;
// allow-any-unicode-next-line
const STR_NAV_CAPTION_AGENTS = localize('paradis.settings.navCaptionAgents', "エージェント");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_SPACES = localize('paradis.settings.navCaptionSpacesTerminal', "スペースとターミナル");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_BROWSER = localize('paradis.settings.navCaptionBrowserFiles', "ブラウザとファイル");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_SCREEN = localize('paradis.settings.navCaptionScreen', "画面");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_CONNECTIONS = localize('paradis.settings.navCaptionConnections', "接続");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_OTHER_AREAS = localize('paradis.settings.navCaptionOtherAreas', "ほかの領域");
// allow-any-unicode-next-line
const STR_NAV_USAGE_SETTINGS = localize('paradis.settings.navUsageSettings', "使用量の表示と取得元");
// allow-any-unicode-next-line
const STR_NAV_NOTIFICATIONS = localize('paradis.settings.navNotifications', "通知");
// allow-any-unicode-next-line
const STR_EXPERIMENTAL = localize('paradis.settings.experimentalBadge', "試験中");
// allow-any-unicode-next-line
const STR_OPEN_SETTINGS_EDITOR = localize('paradis.settings.openSettingsEditor', "設定エディタで開く");
// allow-any-unicode-next-line
const STR_OVERRIDDEN_BY_WORKSPACE = localize('paradis.settings.overriddenByWorkspace', "ワークスペースの設定で上書きされています。");

/** セクション見出しと、ナビ項目のラベル。 */
interface IParadisSettingsSectionSpec {
	readonly id: string;
	readonly navLabel: string;
	readonly heading: string;
	readonly description?: string;
	readonly caption?: string;
}

const SECTIONS: readonly IParadisSettingsSectionSpec[] = [
	{
		id: 'psd-sec-agent',
		caption: STR_NAV_CAPTION_AGENTS,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navAgent', "エージェント"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headAgent', "エージェント"),
	},
	{
		id: 'psd-sec-agentide',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navAgentIde', "エージェントに許すこと"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headAgentIde', "エージェントに許すこと"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.descAgentIde', "エージェントが Para Code の MCP ツールで、ほかのターミナルの画面を読んだり入力を送ったりできます。自分のスペースのターミナルの一覧・画面の読み取り・待機はいつでも使えます。"),
	},
	{
		id: 'psd-sec-computeruse',
		navLabel: localize('paradis.settings.navComputerUse', "Computer Use"),
		heading: localize('paradis.settings.headComputerUse', "Computer Use"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.descComputerUse', "エージェントが MCP ツールで、この Mac のほかのアプリの画面を読み、クリックや文字入力で操作できるようにします（macOS 14 以降）。アプリごとに、初めて使うときに「読み取りのみ」か「操作も」かの承認を求めます。"),
	},
	{
		id: 'psd-sec-history',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navHistory', "会話の履歴の検索"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headHistory', "会話の履歴の検索"),
	},
	{
		id: PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navVoiceAgent', "音声エージェント"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headVoiceAgent', "音声エージェント"),
	},
	{
		id: 'psd-sec-space',
		caption: STR_NAV_CAPTION_SPACES,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navSpace', "スペース"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headSpace', "スペース"),
	},
	{
		id: 'psd-sec-terminal',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navTerminal', "ターミナル"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headTerminal', "ターミナル"),
	},
	{
		id: 'psd-sec-preset',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navPreset', "プリセット"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headPreset', "プリセット"),
	},
	{
		id: 'psd-sec-browser',
		caption: STR_NAV_CAPTION_BROWSER,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navBrowser', "内蔵ブラウザ・拡張機能"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headBrowser', "内蔵ブラウザ・拡張機能"),
	},
	{
		id: 'psd-sec-office',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navOffice', "ファイルビューア"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headOffice', "ファイルビューア"),
	},
	{
		id: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		caption: STR_NAV_CAPTION_SCREEN,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navTitleBar', "タイトルバーとステータスバー"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headTitleBar', "タイトルバーとステータスバー"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.descTitleBar', "タイトルバーとステータスバーに出す項目のオン/オフをまとめています。"),
	},
	{
		id: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navMenuBar', "メニューバー"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headMenuBar', "メニューバー"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.descMenuBar', "画面の上端のメニューバーに Para Code のマークを出し、確認が必要なペインや使用量をウィンドウを開かずに見られるようにします。Windows では通知領域に出ます。タイトルバーの使用量を非表示にしていても、メニューバーに使用量を出している間は数分ごとに使用量を取りに行きます。"),
	},
	{
		id: 'psd-sec-window',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navWindow', "ウィンドウ・動作"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headWindow', "ウィンドウ・動作"),
	},
	{
		id: 'psd-sec-mobile',
		caption: STR_NAV_CAPTION_CONNECTIONS,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navMobile', "モバイル連携"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headMobile', "モバイル連携"),
	},
	{
		id: PARADIS_REX_SETTINGS_SECTION_ID,
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navRex', "Rex 連携"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headRex', "Rex 連携"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.descRex', "この Mac で動いている Rex のターミナルを、ペアリングしたモバイル端末から一覧し、開いたペインの画面を見て入力できるようにします。モバイル連携と同じ暗号化リレーを通り、新しいポートは開きません。「スマホの大きさに合わせる」をオンにしない限り、モバイルで見ているだけでは Mac 側のペインの大きさとフォーカスは変えません。"),
	},
	{
		id: 'psd-sec-remote',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navRemote', "リモート (SSH)"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headRemote', "リモート (SSH)"),
	},
	{
		id: 'psd-sec-upstreamai',
		// allow-any-unicode-next-line
		navLabel: localize('paradis.settings.navUpstreamAI', "本家の AI 機能"),
		// allow-any-unicode-next-line
		heading: localize('paradis.settings.headUpstreamAI', "本家の AI 機能"),
	},
];

/**
 * Para Code 独自設定の一覧。ここに並べたキーだけがダイアログに出る
 * (paradis.* すべてを機械的に出すと、内部向けの細かい調整値まで並んでしまうため、
 * 「ユーザーが触って意味がある」ものを明示的に選んでいる)。
 */
interface IParadisSettingRowSpec {
	readonly sectionId: string;
	/** 節の中の小見出し。直前の行と違うときに見出しを出す。見出しの語も検索の対象になる。 */
	readonly group?: string;
	/** 試験中の機能。名前の横に札を出す。 */
	readonly experimental?: boolean;
	/** 設定キー。専用ダイアログを開くだけの行では undefined。 */
	readonly key?: string;
	readonly label: string;
	readonly description?: string;
	/** 検索用の追加キーワード (キー・ラベル・説明は自動で対象になる)。 */
	readonly keywords?: string;
	/** 文字列設定の入力欄プレースホルダ。 */
	readonly placeholder?: string;
	/** 数値 select の選択肢 (値 → 表示ラベル)。 */
	readonly choices?: readonly { readonly value: string | number; readonly label: string }[];
	// allow-any-unicode-next-line
	/**
	 * enum 選択肢の表示名だけを差し替える (値 → 表示名)。
	 * choices と違い一覧そのものはスキーマ側が持ち続けるので、後から enum に値が増えても
	 * ここに書き忘れた値が画面から消えることがない (その値はスキーマの説明で出る)。
	 */
	readonly choiceLabels?: Readonly<Record<string, string>>;
	/** 行の右端に置くボタン。押すとコマンドを実行してこのダイアログは閉じる。 */
	readonly action?: { readonly label: string; readonly commandId: string; readonly primary?: boolean };
	/**
	 * オン/オフの設定がオフの間、行の中に出す警告。
	 *
	 * オフにしたときの警告を通知で出す機能は、このダイアログが開いている間は通知を出さない
	 * （通知はダイアログの背景より下の層にあり、裏に隠れて「元に戻す」が押せないため）。
	 * 代わりにここで、その行の中に何が起きるかを出す。
	 */
	readonly offWarning?: string;
	/**
	 * 値の型。拡張機能の設定 (git.*) は登録されるまで値が読めず、型から
	 * コントロールを選べない (オン/オフの設定が文字の入力欄になる) ので明示する。
	 */
	readonly valueType?: 'boolean' | 'stringList';
	/**
	 * resource スコープの設定 (オン/オフのみ対応)。ワークスペースやフォルダの設定がユーザー設定より
	 * 優先されるので、ダイアログがユーザー設定へ書いても実際の値が変わらないことがある。
	 * 表示はフォルダごとに実際に効いている値から作り、上書きされているときは説明にその旨を出す。
	 */
	readonly resourceScoped?: boolean;
	/**
	 * オン/オフの設定を裏返して見せる（本家の `chat.disableAIFeatures` のように true で止まる設定を「使う」の行にする）。
	 * チェックを外すと true、付けると false を明示して書く。offWarning・resourceScoped とは組み合わせない。
	 */
	readonly inverted?: boolean;
	/** オン/オフの設定をチェックの並びで 1 行にまとめる（メニューに出す項目など）。`key` は持たない。 */
	readonly checks?: readonly { readonly key: string; readonly label: string }[];
	/**
	 * 切り替えがアプリの再起動で効く設定で、まだ再起動していない間だけ行の下に出す案内（「再起動して反映」のボタン付き）。
	 * 今はウィンドウの透過だけ（ダイアログが開いている間は再起動を促す通知が裏に隠れるため）。
	 */
	readonly restartNotice?: string;
}

/** 節の中の小見出し（行の group）。 */
// allow-any-unicode-next-line
// allow-any-unicode-next-line
const GROUP_AGENT_NOTIFY_ENTRY = localize('paradis.settings.groupAgentNotifyEntry', "通知");
// allow-any-unicode-next-line
const GROUP_TITLEBAR = localize('paradis.settings.groupTitleBar', "タイトルバー");
// allow-any-unicode-next-line
const GROUP_STATUSBAR = localize('paradis.settings.groupStatusBar', "ステータスバー");
const GROUP_SPACE_LOCATION = localize('paradis.settings.groupSpaceLocation', "作る場所");
// allow-any-unicode-next-line
const GROUP_SPACE_LIST = localize('paradis.settings.groupSpaceList', "スペースの一覧");
// allow-any-unicode-next-line
const GROUP_SPACE_SCM = localize('paradis.settings.groupSpaceScm', "ソース管理");
// allow-any-unicode-next-line
const GROUP_AGENT_NEW_SPACE = localize('paradis.settings.groupAgentNewSpace', "新しいスペースで使うもの");
// allow-any-unicode-next-line
const GROUP_AGENT_VIEW = localize('paradis.settings.groupAgentView', "ターミナルでの見え方");
// allow-any-unicode-next-line
const GROUP_AGENT_HOOKS = localize('paradis.settings.groupAgentHooks', "状態を受け取るしくみ");
// allow-any-unicode-next-line
const GROUP_TERMINAL_KEEP = localize('paradis.settings.groupTerminalKeep', "閉じても残す");
// allow-any-unicode-next-line
const GROUP_TERMINAL_PANEL = localize('paradis.settings.groupTerminalPanel', "下部パネル");
// allow-any-unicode-next-line
const GROUP_TERMINAL_INPUT = localize('paradis.settings.groupTerminalInput', "入力と履歴");
// allow-any-unicode-next-line
const GROUP_TERMINAL_CLEANUP = localize('paradis.settings.groupTerminalCleanup', "片付けと描画");
// allow-any-unicode-next-line
const GROUP_PRESET_COMMAND = localize('paradis.settings.groupPresetCommand', "コマンド");
// allow-any-unicode-next-line
const GROUP_PRESET_LAYOUT = localize('paradis.settings.groupPresetLayout', "レイアウト");
// allow-any-unicode-next-line
const GROUP_BROWSER_VIEW = localize('paradis.settings.groupBrowserView', "表示");
// allow-any-unicode-next-line
const GROUP_BROWSER_NEW_TAB = localize('paradis.settings.groupBrowserNewTab', "新しいタブ");
// allow-any-unicode-next-line
const GROUP_BROWSER_SITES = localize('paradis.settings.groupBrowserSites', "サイトの権限");
// allow-any-unicode-next-line
const GROUP_BROWSER_PROFILES = localize('paradis.settings.groupBrowserProfiles', "データとログイン");
// allow-any-unicode-next-line
const GROUP_BROWSER_DOWNLOADS = localize('paradis.settings.groupBrowserDownloads', "ダウンロード");
// allow-any-unicode-next-line
const GROUP_BROWSER_EXTENSIONS = localize('paradis.settings.groupBrowserExtensions', "Chrome 拡張機能");
// allow-any-unicode-next-line
const GROUP_BROWSER_AGENT = localize('paradis.settings.groupBrowserAgent', "エージェントとの共有");
// allow-any-unicode-next-line
const GROUP_BROWSER_EXPERIMENTAL = localize('paradis.settings.groupBrowserExperimental', "試験中の機能（エージェント向け）");
// allow-any-unicode-next-line
const GROUP_OFFICE_WORD_EXCEL = localize('paradis.settings.groupOfficeWordExcel', "Word・Excel");
// allow-any-unicode-next-line
const GROUP_OFFICE_OTHER = localize('paradis.settings.groupOfficeOther', "CSV・画像");
// allow-any-unicode-next-line
const GROUP_OFFICE_MARKDOWN = localize('paradis.settings.groupOfficeMarkdown', "Markdown・HTML");
// allow-any-unicode-next-line
const GROUP_WINDOW_LOOK = localize('paradis.settings.groupWindowLook', "見た目");
// allow-any-unicode-next-line
const GROUP_WINDOW_BEHAVIOR = localize('paradis.settings.groupWindowBehavior', "動作");
// allow-any-unicode-next-line
const GROUP_WINDOW_UPDATES = localize('paradis.settings.groupWindowUpdates', "起動と更新");

const ROWS: readonly IParadisSettingRowSpec[] = [
	// --- スペース ---
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LOCATION,
		key: 'paradis.workspaceSwitch.worktreeRoot',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.worktreeRoot', "スペースの作成先"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.worktreeRootDesc', "空欄なら、リポジトリの隣に「{リポジトリ名}-worktrees」を作ってその中に置きます。"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.unset', "(未設定)"),
		keywords: 'worktree root space path',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LOCATION,
		key: 'paradis.workspaceSwitch.trustClaudeFolder',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.trustClaudeFolder', "Para が作ったスペースでは、エージェントのフォルダの信頼を済ませておく"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.trustClaudeFolderDesc', "Claude Code の ~/.claude.json と Codex の config.toml に、このスペースを信頼済みとして書きます。スペースを削除すると取り消します。fork から来たプルリクエストを開いたスペースには書きません。"),
		keywords: 'claude codex trust folder worktree space agent',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LOCATION,
		key: 'paradis.workspaceSwitch.cloneParentDirectory',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.cloneParentDir', "リポジトリのクローン先"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.cloneParentDirDesc', "空欄なら、クローンのたびに保存先を尋ねます。"),
		placeholder: '~/github',
		keywords: 'clone parent directory repository add url',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LIST,
		key: 'paradis.workspaceSwitch.autoImportWorktrees',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.autoImport', "既にある worktree を一覧に取り込む"),
		keywords: 'auto import worktree detect',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LIST,
		key: 'paradis.workspaceSwitch.autoRemoveMissingWorktrees',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.autoRemove', "無くなったスペースを一覧から外す"),
		keywords: 'auto remove missing worktree prune',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LIST,
		key: 'paradis.workspaceSwitch.rowMeta',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.rowMeta', "スペース一覧に表示する情報"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.rowMetaDesc', "行を右クリックした「表示する情報」からも変えられます。"),
		keywords: 'workspaces view row meta pull request issue origin diff notes order prompt cache',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LIST,
		experimental: true,
		key: PARADIS_BOTS_ENABLED_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.botsEnabled', "Bot の帯を出す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.botsEnabledDesc', "スペースの一覧の「プロジェクト」の上に Bot の帯を出し、名前と役割を持って動き続ける Bot を作れるようにします。試験中です。"),
		keywords: 'bot bots band agent create pin',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_LIST,
		experimental: true,
		key: PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.botsStructuredDefault', "Bot の会話を吹き出しで受け取る"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.botsStructuredDefaultDesc', "Bot ごとに決めていない Bot（新しく作る Bot も）の会話を、ターミナルではなく吹き出しで受け取り、許可や質問にその場で答えます。Claude Code・Codex の規約の確認が済むまでは「使わない」のままにしてください。"),
		choiceLabels: {
			// allow-any-unicode-next-line
			off: localize('paradis.settings.botsStructuredDefault.off', "使わない"),
			claude: 'Claude Code',
			codex: 'Codex',
			// allow-any-unicode-next-line
			both: localize('paradis.settings.botsStructuredDefault.both', "Claude Code と Codex"),
		},
		keywords: 'bot structured chat default bubble card approval claude codex agent sdk app-server',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_SCM,
		key: 'paradis.workspaceSwitch.scopeScmRepositories',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.scopeScm', "ソース管理を今のスペースだけに絞る"),
		keywords: 'scm git scope repository filter',
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_SCM,
		// Git 拡張機能の設定 (extensions/git/package.json に PARA-PATCH で登録)。拡張機能の設定が
		// 登録されるまでは書き込めないので、その間はコントロールを無効にしておく (_isRegistered)
		key: 'git.paraParkedRepositoryLimit',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.parkedRepositoryLimit', "Git リポジトリを預けておく数"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.parkedRepositoryLimitDesc', "スペースを切り替えたとき、離れたスペースの Git リポジトリを閉じずに預けておきます。戻ったときにソース管理が速く出ますが、預けた分だけメモリを使います。"),
		keywords: 'git scm repository park parked limit space switch memory',
		choices: [
			// allow-any-unicode-next-line
			{ value: 0, label: localize('paradis.settings.parkedRepositoryLimit0', "無制限") },
			// allow-any-unicode-next-line
			{ value: 4, label: localize('paradis.settings.parkedRepositoryLimit4', "4件") },
			// allow-any-unicode-next-line
			{ value: 8, label: localize('paradis.settings.parkedRepositoryLimit8', "8件") },
			// allow-any-unicode-next-line
			{ value: 16, label: localize('paradis.settings.parkedRepositoryLimit16', "16件（既定）") },
			// allow-any-unicode-next-line
			{ value: 32, label: localize('paradis.settings.parkedRepositoryLimit32', "32件") },
			// allow-any-unicode-next-line
			{ value: 64, label: localize('paradis.settings.parkedRepositoryLimit64', "64件") },
		],
	},
	{
		sectionId: 'psd-sec-space',
		group: GROUP_SPACE_SCM,
		// Git 拡張機能の resource スコープの設定。登録前は無効にし (_isRegistered)、
		// ワークスペースやフォルダの設定で上書きされていればその旨を出す (resourceScoped)
		key: 'git.paraBranchDiff.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.branchDiff', "ソース管理に「ブランチの変更点」を表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.branchDiffDesc', "現在のブランチが分岐元から積み上げた変更を、ソース管理にまとめて表示します。"),
		keywords: 'git scm branch diff changes base compare view',
		valueType: 'boolean',
		resourceScoped: true,
	},
	// --- エージェント ---
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_NEW_SPACE,
		key: 'paradis.workspaceSwitch.defaultAgent',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.defaultAgent', "既定のエージェント"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.defaultAgentDesc', "空欄なら、前回選んだものを覚えて使います。"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.defaultAgentPlaceholder', "(前回選択を記憶)"),
		keywords: 'default agent last selected claude codex',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_NEW_SPACE,
		key: 'paradis.workspaceSwitch.agents',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agents', "エージェントの一覧"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentsDesc', "新しいスペースで選べるエージェントと、モデル・エフォート・権限の候補を編集します。書き換えると、インストール済みの Claude Code と Codex から取るモデルの一覧は使わなくなります。"),
		keywords: 'agents claude codex antigravity agy gemini model effort permission',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		key: 'paradis.agentChat.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentChat', "エージェントのターミナルをチャット表示に切り替える"),
		// allow-any-unicode-next-line
		description: isMacintosh
			// allow-any-unicode-next-line
			? localize('paradis.settings.agentChatDescMac', "Claude Code / Codex が動いているターミナルタブを、⌘⇧J かタブ列の吹き出しのボタンで同じ会話のチャット表示に切り替えます。試験中の機能の会話は、この設定に関わらずいつもチャット表示です。")
			// allow-any-unicode-next-line
			: localize('paradis.settings.agentChatDescOther', "Claude Code / Codex が動いているターミナルタブを、Ctrl+Shift+J かタブ列の吹き出しのボタンで同じ会話のチャット表示に切り替えます。試験中の機能の会話は、この設定に関わらずいつもチャット表示です。"),
		keywords: 'agent chat claude codex terminal toggle cmd shift j',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		key: 'paradis.agentChat.sendKey',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentChatSendKey', "チャット表示の送信キー"),
		keywords: 'agent chat send enter newline shift cmd',
		choiceLabels: {
			// allow-any-unicode-next-line
			enter: localize('paradis.settings.agentChatSendKeyEnter', "Enter で送信（Shift+Enter で改行）"),
			// allow-any-unicode-next-line
			modEnter: isMacintosh
				// allow-any-unicode-next-line
				? localize('paradis.settings.agentChatSendKeyModEnterMac', "⌘Enter で送信（Enter で改行）")
				// allow-any-unicode-next-line
				: localize('paradis.settings.agentChatSendKeyModEnterOther', "Ctrl+Enter で送信（Enter で改行）"),
		},
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		key: 'paradis.agentChat.collapseSteps',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentChatCollapseSteps', "チャット表示の手順を最初は閉じておく"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentChatCollapseStepsDesc', "エージェントが使った道具と考えた内容を、閉じた 1 行にまとめて出します。押すと開きます。オフにすると今までどおり開いて出します。許可や質問は閉じません。"),
		keywords: 'agent chat collapse fold tool steps thinking expand',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		key: 'paradis.codex.terminalTitle.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.codexTerminalTitle', "Codex の会話からタブ名を付ける"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.codexTerminalTitleDesc', "手動で変更したタブ名や Codex の /rename は常に優先されます。"),
		keywords: 'codex terminal title tab name rename',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		key: 'paradis.agentChat.codexAutoContinueOnOverload',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.codexAutoContinue', "Codex がモデルの混み合いで止まったら自動で続ける"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.codexAutoContinueDesc', "Codex がサーバーの混み合いで止まったとき（「Selected model is at capacity」など）、少し待ってから自動で continue を送ります。3 回続けても止まるときはやめて知らせます。"),
		keywords: 'codex capacity overloaded continue retry auto',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		experimental: true,
		key: PARADIS_AGENT_HIBERNATION_ENABLED_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentHibernation', "終わったエージェントを休止する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentHibernationDesc', "作業を終えて放ってある Claude Code・Codex を止めてメモリを空けます。タブはそのまま残り、タブを開くと同じ会話で自動的に再開します。許可待ち・質問中のものは止めません。"),
		keywords: 'agent hibernation sleep hibernate idle stop memory resume claude codex',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_VIEW,
		experimental: true,
		key: PARADIS_AGENT_HIBERNATION_IDLE_MINUTES_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentHibernationIdle', "休止までの時間"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentHibernationIdleDesc', "作業を終えてから休止するまで。タブを見たり入力したりすると、そこから数え直します。上の項目がオンのときだけ有効です。"),
		keywords: 'agent hibernation sleep idle minutes timeout',
		choices: [
			// allow-any-unicode-next-line
			{ value: 5, label: localize('paradis.settings.agentHibernationIdle5', "5分") },
			// allow-any-unicode-next-line
			{ value: 15, label: localize('paradis.settings.agentHibernationIdle15', "15分") },
			// allow-any-unicode-next-line
			{ value: 30, label: localize('paradis.settings.agentHibernationIdle30', "30分（既定）") },
			// allow-any-unicode-next-line
			{ value: 60, label: localize('paradis.settings.agentHibernationIdle60', "60分") },
			// allow-any-unicode-next-line
			{ value: 120, label: localize('paradis.settings.agentHibernationIdle120', "2時間") },
			// allow-any-unicode-next-line
			{ value: 480, label: localize('paradis.settings.agentHibernationIdle480', "8時間") },
		],
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.agentLiveWindow.titleBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentLiveTitleBar', "タイトルバーに「エージェント一覧」ボタンを表示"),
		keywords: 'agent live window titlebar list',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.taskBoard.titleBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.taskBoardTitleBar', "タイトルバーに「タスク」ボタンを表示"),
		keywords: 'task board taskboard kanban tasks issues titlebar',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: 'paradis.agentHooks.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentHooks', "Claude Code・Codex・Antigravity CLI に Para Code の hook を自動で入れる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentHooksDesc', "オフにすると、Para Code が設置した hook だけをその場で取り外します（自分で書いた hook は残ります）。エージェントの状態表示、完了・許可待ちの通知、モバイルへの通知、読み上げが弱くなります。"),
		keywords: 'agent hooks claude codex antigravity agy hook status notification',
		// allow-any-unicode-next-line
		offWarning: localize('paradis.settings.agentHooksOffWarning', "オフの間は、Para Code が設置した hook を取り外し、置き直しません。エージェントの状態表示（実行中・許可待ち・完了）、完了や許可待ちの通知、モバイルへの通知とチャットの表示、読み上げが弱くなるか、働かなくなります。元に戻すには、このスイッチをオンにします。"),
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: 'paradis.agentCli.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentCli', "Claude Code・Codex に para コマンドの手引きを置く（試験的）"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentCliDesc', "エージェントが Para Code のブラウザやターミナルを、ターミナルの para コマンドで使えるようになります。オンにすると ~/.claude と ~/.agents に手引きを、~/.codex/rules に para を通す規則を置きます（SSH で接続中は接続先にも）。オフにすると Para Code が置いた分だけ消します。"),
		keywords: 'agent cli para command skill codex rules claude browser mcp',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: 'paradis.agentHooks.codexTrust',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.codexHookTrust', "Codex の hook に信頼を付ける"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.codexHookTrustDesc', "Codex は hook を使う前に信頼の確認を求めます。Para Code が設置した hook にだけ、Para Code が代わりに信頼を付けます。SSH の接続先の hook には、「付けない」以外なら確かめずに付けます。"),
		keywords: 'codex hook trust hooks.state config.toml',
		choiceLabels: {
			// allow-any-unicode-next-line
			ask: localize('paradis.settings.codexHookTrust.ask', "初回に確かめる"),
			// allow-any-unicode-next-line
			auto: localize('paradis.settings.codexHookTrust.auto', "自動で付ける"),
			// allow-any-unicode-next-line
			off: localize('paradis.settings.codexHookTrust.off', "付けない"),
		},
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.codexHookStatus', "Codex の hook の状態"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.codexHookStatusDesc', "この PC と SSH の接続先で、Para Code が設置した Codex の hook に信頼が付いているかと、接続先から hook が届く経路が張れているかを確かめます。"),
		keywords: 'codex hook trust status ssh remote tunnel',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.codexHookStatusAction', "状態を確認…"),
			commandId: PARADIS_SHOW_CODEX_HOOK_STATUS_COMMAND_ID,
		},
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: PARADIS_CLAUDE_MOD_ENABLED_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.claudeMod', "Claude Code に Para Code の連携 mod を読み込ませる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.claudeModDesc', "会話がモバイルへ速く届き、モバイルからの回答・承認・送信をキーの入力ではなく値で渡せます。上の hook の自動設置がオンのときだけ働き、新しく開いたターミナルから反映されます。macOS と Linux の手元のターミナルが対象です。"),
		keywords: 'claude mod mods plugin mobile approval answer send hook',
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: PARADIS_CLAUDE_MOD_APPROVAL_WAIT_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.claudeModApprovalWait', "モバイルから許可の確認に答えられる時間"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.claudeModApprovalWaitDesc', "モバイルが接続している間、この時間まではモバイルからも答えられます。PC のターミナルでも答えられ、先に答えた方が使われます。上の項目がオンのときだけ有効です。"),
		keywords: 'claude mod mods mobile approval permission wait minutes timeout',
		choices: [
			// allow-any-unicode-next-line
			{ value: 0, label: localize('paradis.settings.claudeModApprovalWait0', "使わない（キーの入力で答える）") },
			// allow-any-unicode-next-line
			{ value: 1, label: localize('paradis.settings.claudeModApprovalWait1', "1分") },
			// allow-any-unicode-next-line
			{ value: 3, label: localize('paradis.settings.claudeModApprovalWait3', "3分") },
			// allow-any-unicode-next-line
			{ value: 5, label: localize('paradis.settings.claudeModApprovalWait5', "5分") },
			// allow-any-unicode-next-line
			{ value: 10, label: localize('paradis.settings.claudeModApprovalWait10', "10分（既定）") },
			// allow-any-unicode-next-line
			{ value: 30, label: localize('paradis.settings.claudeModApprovalWait30', "30分") },
			// allow-any-unicode-next-line
			{ value: 60, label: localize('paradis.settings.claudeModApprovalWait60', "60分") },
		],
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_HOOKS,
		key: PARADIS_ANTIGRAVITY_APPROVAL_WAIT_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.antigravityApprovalWait', "Antigravity CLI の許可の確認にモバイルから答えられる時間"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.antigravityApprovalWaitDesc', "モバイルがそのペインを開いている間、この時間まではモバイルと PC のチャット欄から答えられます。待っている間は PC のターミナルに確認が出ず、過ぎるとターミナルで答えます。"),
		keywords: 'antigravity agy gemini mobile approval permission wait minutes timeout',
		choices: [
			// allow-any-unicode-next-line
			{ value: 0, label: localize('paradis.settings.antigravityApprovalWait0', "使わない（ターミナルで答える）") },
			// allow-any-unicode-next-line
			{ value: 1, label: localize('paradis.settings.antigravityApprovalWait1', "1分") },
			// allow-any-unicode-next-line
			{ value: 2, label: localize('paradis.settings.antigravityApprovalWait2', "2分（既定）") },
			// allow-any-unicode-next-line
			{ value: 3, label: localize('paradis.settings.antigravityApprovalWait3', "3分") },
			// allow-any-unicode-next-line
			{ value: 5, label: localize('paradis.settings.antigravityApprovalWait5', "5分") },
			// allow-any-unicode-next-line
			{ value: 10, label: localize('paradis.settings.antigravityApprovalWait10', "10分") },
			// allow-any-unicode-next-line
			{ value: 30, label: localize('paradis.settings.antigravityApprovalWait30', "30分") },
			// allow-any-unicode-next-line
			{ value: 60, label: localize('paradis.settings.antigravityApprovalWait60', "60分") },
		],
	},
	{
		sectionId: 'psd-sec-agent',
		group: GROUP_AGENT_NOTIFY_ENTRY,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.notifyMessageEntry', "デスクトップ通知にエージェントの最後の発言を載せる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.notifyMessageEntryDesc', "通知の領域の「デスクトップ通知」にあります。発言の冒頭が OS の通知に出るので、ロック画面や画面共有中に見えるのを避けたい場合はそこでオフにします。"),
		keywords: 'paradis.notifications.osIncludeMessage notification message last agent os desktop lock screen secret',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.notifyMessageEntryAction', "通知の設定を開く"),
			commandId: 'paradis.notifications.openSettings',
		},
	},
	// --- エージェントに許すこと ---
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.allowActions',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeAllowActions', "エージェントがターミナルとスペースを操作できるようにする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeAllowActionsDesc', "ほかのターミナルへの入力、Claude Code / Codex の起動、スペースの作成、自分で作ったターミナルを閉じることを許可します。起動されたエージェントは、呼び出したエージェントのサンドボックスと許可設定の外で動きます。許可待ち・質問中・作業中のエージェントへは Enter を送りません。Web ページなどに仕込まれた指示が別のエージェントへ伝わる危険があるので、必要なときだけオンにしてください。"),
		keywords: 'agent mcp terminal send input launch space worktree orchestration',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.actionScope',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeActionScope', "入力を送れる範囲"),
		keywords: 'agent scope space window',
		choiceLabels: {
			// allow-any-unicode-next-line
			space: localize('paradis.settings.agentIdeActionScope.space', "同じスペースだけ"),
			// allow-any-unicode-next-line
			window: localize('paradis.settings.agentIdeActionScope.window', "同じウィンドウ全体"),
		},
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.readOtherSpaces',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeReadOtherSpaces', "別のスペースのターミナルも読めるようにする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeReadOtherSpacesDesc', "オフの間、エージェントが読めるのは自分のスペースのターミナルと、自分が作ったものだけです。オンにすると、別のリポジトリで表示した秘密が外へ持ち出される危険があります。"),
		keywords: 'agent read screen other space window',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.allowShellCommands',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeAllowShellCommands', "エージェントがシェルでコマンドを実行できるようにする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeAllowShellCommandsDesc', "Claude Code / Codex の動いていないシェルへの Enter、シェルのターミナルを開くこと、スペース作成時の setup スクリプトと自動実行を許可します。これらのコマンドはエージェントのサンドボックスと許可設定の外で、あなたの権限のまま実行されます。"),
		keywords: 'agent shell command enter sandbox setup script',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.elevateWithTouchId',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeElevateWithTouchId', "人だけの操作に Touch ID を重ねる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeElevateWithTouchIdDesc', "声で確定したシェルへの Enter など、人だけに許す操作を実行する前に Touch ID でも確かめます。Touch ID を使えない環境（Windows・Linux と、Touch ID の無い Mac）では、オンにするとこれらの操作を断ります。"),
		keywords: 'agent touch id elevate confirm human voice shell enter',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.forceRemoveOwnSpaces',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeForceRemoveOwnSpaces', "自分で作ったスペースを、変更が残っていても確認なしで削除できるようにする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeForceRemoveOwnSpacesDesc', "エージェントが自分で作ったワークツリーを消すとき、未コミットの変更や未追跡のファイルがあっても確認を出さずに消します。git が無視しているファイル（.env・node_modules など）も一緒に消えます。オフの間は確認のダイアログが出ます。変更の無いスペースは、この設定に関係なく確認なしで消せます（あなたが開いているもの、あなたのターミナルがあるものを除く）。"),
		keywords: 'agent remove delete space worktree force uncommitted',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.agentIde.markAgentInput',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeMarkAgentInput', "エージェントが送った文に「別のエージェントから」の印を付ける"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeMarkAgentInputDesc', "エージェントがほかのエージェントへ送った文の先頭に、あなたが打った文ではないことを示す印を付けます。オフにすると、受け取ったエージェントが、別のエージェントからの文をあなたの指示と取り違えるおそれがあります。"),
		keywords: 'agent send input marker prefix message another agent prompt injection',
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.cliExternal.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.cliExternalEnabled', "Para Code の外のターミナルから para を使えるようにする（試験的）"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.cliExternalEnabledDesc', "Warp や iTerm など外のターミナルで para auth login を打つと、Para Code に確認が出ます。Touch ID で許可した端末だけがつながります。つないだ端末から、許可したウィンドウのスペースとターミナルの一覧を読めます。「操作」まで許可した端末は、スペースの作成と自分で作ったスペースの削除もでき、「エージェントに頼む」まで許可した端末はエージェントの起動もできます。オフにすると、外からの要求と新しい登録をすべて断ります。"),
		keywords: 'cli para outside terminal external login touch id',
	},
	{
		sectionId: 'psd-sec-agentide',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentIdeSkills', "Claude Code と Codex にスキルを設置"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentIdeSkillsDesc', "エージェントが Para Code の使い方を思い出しやすくなる短いスキルファイルを置きます（~/.claude/skills と ~/.agents/skills）。置く前に場所を確かめ、既にあるファイルは上書きするかを聞きます。"),
		keywords: 'skill skills claude codex SKILL.md guide',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.agentIdeSkillsAction', "スキルを設置…"),
			commandId: PARADIS_AGENT_IDE_INSTALL_SKILLS_COMMAND_ID,
		},
	},
	{
		sectionId: 'psd-sec-agentide',
		key: 'paradis.taskBoard.bridge.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.taskBoardBridge', "タスクボードからエージェントを動かす"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.taskBoardBridgeDesc', "タスクボードが、この PC でエージェントを起動し、質問や許可に答えられるようにします。つなげるのは Para Code が起動したタスクボードだけです。"),
		keywords: 'task board taskboard bridge agent launch kanban',
	},
	// --- Computer Use ---
	{
		sectionId: 'psd-sec-computeruse',
		key: PARADIS_COMPUTER_USE_ENABLED_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseEnabled', "Computer Use を使う"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseEnabledDesc', "Computer Use は、エージェントの作業フォルダやサンドボックス、許可設定の制限の外で、あなたの権限で動きます。操作を許可したアプリでは、ファイルの移動や削除、ログイン済みのサイトの操作、ターミナルへのコマンド入力もできます。読み取りを許可したアプリの画面（メール本文やチャットなど）はエージェントへ渡り、エージェントの提供元へ送られます。画面に表示された Web ページやメールに仕込まれた指示をエージェントが読む危険もあります。マウスポインタとキーボードを実際に動かす操作は、あなたがキーボードやマウスを使っている間は送りません。ボタンを押す・値を変える・欄へ文字を入れるなどアクセシビリティで送る操作は、あなたがキーを打っている間だけ止まります。オンにした後は、エージェント側で MCP の再接続が必要です。"),
		keywords: 'computer use macos accessibility screen recording screenshot app',
	},
	{
		sectionId: 'psd-sec-computeruse',
		key: PARADIS_COMPUTER_USE_CONFIRM_FOREGROUND_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseConfirmForeground', "マウスとキーボードを動かす前に確認する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseConfirmForegroundDesc', "エージェントがアプリを前面に出して、あなたのマウスポインタやキーボードを実際に動かす前に確認します。ポインタを動かさずに済む操作（ボタンを押す・欄へ文字を入れるなど）では確認は出ません。"),
		keywords: 'computer use confirm foreground mouse pointer keyboard approval accessibility',
	},
	{
		sectionId: 'psd-sec-computeruse',
		key: PARADIS_COMPUTER_USE_ALLOW_OPERATING_READ_ONLY_APPS_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseAllowReadOnlyApps', "ブラウザ・リモートデスクトップ・取引アプリも操作させる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseAllowReadOnlyAppsDesc', "オフの間、これらのアプリはエージェントに画面を読ませるだけで、クリックや文字入力はさせません。オンにすると操作もさせられ、ログイン中のサイトでの送信や購入、遠隔先のパソコンの操作、取り消せない注文や送金もできるようになります。オンでも、アプリごとの「操作も許可」の承認は必ず求めます。"),
		keywords: 'computer use browser safari chrome remote desktop screen sharing trading read only operate',
	},
	{
		sectionId: 'psd-sec-computeruse',
		key: PARADIS_COMPUTER_USE_SHOW_CURSOR_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseShowCursor', "エージェントのカーソルを出す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseShowCursorDesc', "エージェントが操作した場所に、名前の札つきのカーソルを出します。クリックを妨げず、エージェントに渡るウィンドウの撮影には写りません（あなた自身の画面収録・画面共有・スクリーンショットには写ります）。"),
		keywords: 'computer use cursor overlay label agent',
	},
	{
		sectionId: 'psd-sec-computeruse',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseStatus', "状態と OS の許可"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseStatusDesc', "部品の状態と、アクセシビリティ・画面収録の許可を確かめます。許可は Para Code 本体ではなく「Para Code Computer Use」に付けます。"),
		keywords: 'computer use status permission accessibility screen recording tcc',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.computerUseStatusAction', "状態を確認…"),
			commandId: PARADIS_COMPUTER_USE_SHOW_STATUS_COMMAND_ID,
		},
	},
	{
		sectionId: 'psd-sec-computeruse',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseRemote', "SSH 接続先のターミナルからの要求"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.computerUseRemoteDesc', "拒否します（変更できません）。"),
		keywords: 'computer use ssh remote',
	},
	{
		sectionId: 'psd-sec-computeruse',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.computerUseBlocked', "常に使わせないアプリ"),
		description: PARADIS_COMPUTER_USE_BLOCK_SYSTEM_SURFACES
			// allow-any-unicode-next-line
			? localize('paradis.settings.computerUseBlockedWithSystem', "パスワードマネージャー、2 段階認証のアプリ、キーチェーンアクセス、Para Code 自身、システム設定、認証のダイアログ（変更できません）。")
			// allow-any-unicode-next-line
			: localize('paradis.settings.computerUseBlockedDesc', "パスワードマネージャー、2 段階認証のアプリ、キーチェーンアクセス、Para Code 自身（変更できません）。"),
		keywords: 'computer use blocked password manager keychain authenticator two-factor 2fa otp',
	},
	// --- 会話の履歴の検索 ---
	{
		sectionId: 'psd-sec-history',
		key: 'paradis.sessionIndex.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sessionIndex', "セッション履歴で会話の全文を検索する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.sessionIndexDesc', "会話ログの全文を検索用に Para Code 内へ保存します（会話に貼った秘密情報もコピーされます）。オフにすると保存した索引は消えます。"),
		keywords: 'session history full text search index sqlite fts trigram',
	},
	{
		sectionId: 'psd-sec-history',
		key: 'paradis.sessionIndex.retentionDays',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sessionIndexRetention', "全文索引に入れる会話の日数"),
		keywords: 'session history index retention days',
		choices: [
			// allow-any-unicode-next-line
			{ value: 30, label: localize('paradis.settings.sessionIndexRetention30', "30日") },
			// allow-any-unicode-next-line
			{ value: 90, label: localize('paradis.settings.sessionIndexRetention90', "90日（既定）") },
			// allow-any-unicode-next-line
			{ value: 180, label: localize('paradis.settings.sessionIndexRetention180', "180日") },
			// allow-any-unicode-next-line
			{ value: 365, label: localize('paradis.settings.sessionIndexRetention365', "1年") },
		],
	},
	{
		sectionId: 'psd-sec-history',
		key: 'paradis.sessionIndex.includeToolOutput',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sessionIndexToolOutput', "ツールの出力も全文索引に入れる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.sessionIndexToolOutputDesc', "コマンドの実行結果なども検索できるようになりますが、索引が大きくなり、出力に含まれた秘密情報も残ります。"),
		keywords: 'session history index tool output',
	},
	{
		sectionId: 'psd-sec-history',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sessionIndexDelete', "会話の全文索引"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.sessionIndexDeleteDesc', "この PC に保存した索引を削除し、全文検索をオフにします。会話のログそのものは消えません。"),
		keywords: 'session history index delete remove clear',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.sessionIndexDeleteAction', "削除…"),
			commandId: 'paradis.sessionIndex.delete',
		},
	},
	// --- 音声エージェント ---
	{
		sectionId: PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID,
		key: PARADIS_VOICE_AGENT_ENABLED_SETTING,
		experimental: true,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.voiceAgentEnabled', "音声エージェントを使う"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.voiceAgentEnabledDesc', "声でエージェントの状況を聞き、指示や承認を出します。オンにすると、この下に聞き取りの作り・API キーなどの設定が出ます。オフにしても API キーは消えません。"),
		keywords: 'voice agent speech experimental elevenlabs gemini anthropic openai api key',
	},
	// --- ターミナル ---
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_KEEP,
		key: 'paradis.terminal.daemon.reattachAcrossUpdates',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.daemonReattach', "ターミナルをアプリの終了・更新の後も残す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.daemonReattachDesc', "Para Code を閉じても更新しても、走っているコマンドが止まらず、次に開いたときに同じターミナルに繋がります。SSH 接続先では、接続先の設定でオンにします。再起動の後に効きます。"),
		keywords: 'terminal daemon pty keep alive persistent reattach update pty host',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_KEEP,
		key: 'paradis.terminal.daemon.keepAliveOnClose',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.daemonKeepAlive', "ウィンドウを閉じるときの動き"),
		keywords: 'terminal daemon keep alive close',
		// allow-any-unicode-next-line
		// スキーマの説明をそのまま出すと長いので、この 3 値だけ短い表示名にする
		choiceLabels: {
			// allow-any-unicode-next-line
			ask: localize('paradis.settings.keepAliveAsk', "毎回尋ねる"),
			// allow-any-unicode-next-line
			always: localize('paradis.settings.keepAliveAlways', "尋ねずに残す"),
			// allow-any-unicode-next-line
			never: localize('paradis.settings.keepAliveNever', "尋ねずに終了する"),
		},
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_KEEP,
		key: 'paradis.terminal.daemon.saveScreens',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.daemonSaveScreens', "PC を再起動しても画面を戻す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.daemonSaveScreensDesc', "ターミナルを残しているとき、画面とシェルの環境変数をディスクに保存しておき、PC の再起動後に直前の画面とタブを戻します。本人だけが読めるファイルに書き、30日で消えます。"),
		keywords: 'terminal daemon save screen restore reboot scrollback disk',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_PANEL,
		key: 'paradis.terminal.sharedPanel.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sharedPanel', "下部パネルのターミナルをスペース共通にする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.sharedPanelDesc', "スペースを切り替えても入れ替わらず、スペースを削除しても閉じません。変更はウィンドウの再読み込み後に反映されます。"),
		keywords: 'terminal panel shared common space workspace',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_PANEL,
		key: 'paradis.terminal.sharedPanel.cwd',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.sharedPanelCwd', "共通ターミナルを開くフォルダ"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.sharedPanelCwdDesc', "空のときはホームフォルダで開きます。フォルダが無いときもホームフォルダで開きます。"),
		placeholder: '~',
		keywords: 'terminal panel shared cwd folder home start',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_INPUT,
		key: 'paradis.terminal.historyPerSpace.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.historyPerSpace', "シェルの履歴をスペースごとに分ける"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.historyPerSpaceDesc', "↑ キーで出る履歴がスペースごとになります。スペースを削除すると履歴も消えます（fish でデータフォルダを変えている場合は消えません）。下部パネルの共通ターミナルは対象外です。"),
		keywords: 'terminal shell history histfile space zsh bash fish',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_INPUT,
		key: 'paradis.terminal.historyPanel.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.historyPanel', "文字を打った後の ↓ で履歴の一覧を出す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.historyPanelDesc', "打った文字で始まる履歴が、時刻・場所・終了コードと一緒に並びます。何も打っていないときと、↑ で履歴を遡っている間の ↑↓ はシェルの履歴のままです。時刻などのために Para Code が実行したコマンドを記録します。シェルの履歴に残さない設定（HISTIGNORE など）のコマンドも記録に残るので、残したくないコマンドは先頭に空白を入れて実行してください。"),
		keywords: 'terminal shell history panel down arrow recent command search',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_INPUT,
		key: 'paradis.terminal.shiftEnterNewline',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.shiftEnter', "Shift+Enter で改行を入力する"),
		keywords: 'terminal shift enter newline',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_CLEANUP,
		key: 'paradis.terminal.stopBackgroundProcessesOnClose',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.stopBackgroundProcessesOnClose', "ターミナルを閉じたら裏で動くプロセスも止める"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.stopBackgroundProcessesOnCloseDesc', "閉じたターミナルから起動されて残っている開発サーバーなどを止めます。nohup で起動したものと screen・tmux などの中のものは残し、disown・&!・NO_HUP で残したものは止めます。タブやウィンドウを閉じたときに働き（終了や exit では働きません）、macOS と Linux が対象です。変更は新しく開いたターミナルから反映されます。"),
		keywords: 'terminal close background process kill stop nohup dev server port orphan',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_CLEANUP,
		key: 'paradis.terminal.renderRepair.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.renderRepair', "ターミナルの文字の欠けを自動で直す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.renderRepairDesc', "スペースを切り替えて戻ったときやスリープから復帰したときに検査し、欠けていれば描き直します。"),
		keywords: 'terminal render repair glyph webgl desync missing characters',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_CLEANUP,
		key: 'paradis.terminal.renderRepair.recordScreen',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.renderRepairRecord', "描き直したときの画面を記録する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.renderRepairRecordDesc', "不具合の調査用です。ログのフォルダに前後の画面の画像と欠けていた場所を最大4件・7日まで残します。画像には秘密情報が写ることがあります。"),
		keywords: 'terminal render repair record screenshot logs evidence',
	},
	{
		sectionId: 'psd-sec-terminal',
		group: GROUP_TERMINAL_CLEANUP,
		key: 'paradis.terminal.releaseHiddenGpu',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.releaseHiddenGpu', "見えていないターミナルの GPU のメモリを手放す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.releaseHiddenGpuDesc', "裏のタブや待避中のスペースのターミナルは、数秒たつと描画用の GPU のメモリを返します。見えるようになったときに描き直すので、文字が出るまで一瞬だけ空白になることがあります。"),
		keywords: 'terminal gpu webgl memory hidden background release renderer',
	},
	// --- プリセット ---
	{
		sectionId: 'psd-sec-preset',
		group: GROUP_PRESET_COMMAND,
		key: 'paradis.terminal.presets',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.presets', "コマンドプリセット"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.presetsDesc', "よく使うコマンドを登録して、ターミナルからすぐ実行できます。"),
		keywords: 'terminal presets command manage',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.presetsAction', "コマンドプリセットを管理…"),
			commandId: 'paradis.terminal.configurePresets',
			primary: true,
		},
	},
	{
		sectionId: 'psd-sec-preset',
		group: GROUP_PRESET_COMMAND,
		key: PARADIS_PRESET_FOLDERS_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.presetFolders', "プリセットのフォルダ"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.presetFoldersDesc', "空のフォルダも一覧に残しておくためのフォルダ名の一覧です。プリセットを入れたフォルダは、ここに書かなくても一覧に出ます。"),
		keywords: 'terminal presets folders folder group empty',
	},
	{
		sectionId: 'psd-sec-preset',
		group: GROUP_PRESET_LAYOUT,
		key: 'paradis.editor.layoutPresets',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.layoutPresets', "レイアウトプリセット"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.layoutPresetsDesc', "エディタ内のターミナル・ブラウザ・ファイルの並べ方を保存して呼び出せます。"),
		keywords: 'layout presets editor area terminal browser file split',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.layoutPresetsAction', "レイアウトプリセットを管理…"),
			commandId: 'paradis.editor.showLayoutPresets',
			primary: true,
		},
	},
	// --- 内蔵ブラウザ・拡張機能 ---
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'paradis.browser.bookmarkBar.visible',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.bookmarkBar', "ブックマークバーを表示"),
		keywords: 'browser bookmark bar visible',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.browserLiveWindow.titleBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserLiveTitleBar', "タイトルバーに「ブラウザ一覧」ボタンを表示"),
		keywords: 'browser live window titlebar list',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'paradis.browser.viewport.default',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserViewportDefault', "新しいタブのページの大きさ"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserViewportDefaultDesc', "保存した大きさの名前（例: ノート PC）か 1366x768 の形で書きます。空欄ならエディタの大きさに合わせます。スペースごとの既定は、アドレスバーの大きさの表示から付けられます。"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.browserViewportDefaultPlaceholder', "(エディタに合わせる)"),
		keywords: 'browser viewport size resolution device emulation width height default',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'paradis.browser.userAgent.includeParaCodeToken',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.userAgentParaCodeToken', "サイトに Para Code だと名乗る"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.userAgentParaCodeTokenDesc', "オフのときは通常の Chrome と同じ User-Agent を送ります。変更は開いているタブにも反映されます。"),
		keywords: 'browser user agent useragent paracode token chrome',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'workbench.browser.searchEngine',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserSearchEngine', "アドレスバーで検索するときの検索エンジン"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserSearchEngineDesc', "アドレスバーに URL 以外を打ったときに使います。「使わない」にすると、アドレスバーから検索しません。"),
		keywords: 'browser search engine address bar google bing duckduckgo yahoo',
		choiceLabels: {
			// allow-any-unicode-next-line
			none: localize('paradis.settings.browserSearchEngineNone', "使わない"),
			bing: 'Bing',
			google: 'Google',
			yahoo: 'Yahoo!',
			duckduckgo: 'DuckDuckGo',
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'paradis.browser.freezeHiddenTabs',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserFreezeHiddenTabs', "隠して 30 分たったタブを一時停止する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserFreezeHiddenTabsDesc', "オンにすると、隠して 30 分たったタブの処理を止めて CPU を減らし、表示すると再開します。読み込み直さないので、スクロール位置や入力中の文字は残ります。止めている間は処理が進まないため、裏で処理を進めたいページや、つなぎっぱなしのページ（チャット・監視画面など）は接続が切れることがあります。通知を許可したサイト、エージェントに渡しているタブ、音を鳴らしているタブ、ライブウィンドウに出ているタブは止めません。"),
		keywords: 'browser tab freeze sleep suspend hidden cpu memory performance',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_VIEW,
		key: 'workbench.browser.pageZoom',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserPageZoom', "ページの倍率の既定"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserPageZoomDesc', "まだ倍率を変えていないサイトに使います。サイトごとの倍率は、アドレスバーの「− 100% ＋」で変えます。"),
		keywords: 'browser zoom page default level',
		choiceLabels: {
			// allow-any-unicode-next-line
			'Match Window': localize('paradis.settings.browserPageZoomMatchWindow', "ウィンドウに合わせる（既定）"),
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_NEW_TAB,
		key: PARADIS_BROWSER_HOME_PAGE_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserHomePage', "新しいタブで開くページ"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserHomePageDesc', "URL を決めずに新しいタブを開いたときに読み込みます（http・https）。空欄なら、このスペースで動いているサーバーの一覧を出します。エージェントが開くタブには使いません。"),
		placeholder: localize('paradis.settings.browserHomePagePlaceholder', "(新しいタブの画面)"),
		keywords: 'browser home page homepage new tab start url',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_SITES,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserSitePermissions', "サイトごとの許可とブロック"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserSitePermissionsDesc', "位置情報・カメラ・マイク・通知などを、サイトごとに許可・ブロックした内容の一覧です。開いているタブの保存先に記録された分を出し、毎回確認に戻せます。"),
		keywords: 'browser site permissions camera microphone location notifications allow block',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.browserSitePermissionsAction', "一覧を開く…"),
			commandId: PARADIS_BROWSER_SITE_PERMISSIONS_COMMAND_ID,
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_PROFILES,
		key: 'workbench.browser.dataStorage',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserDataStorage', "ブラウザのデータの置き場所"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserDataStorageDesc', "Cookie・キャッシュ・保存データを、どのタブと共有するかです。名前付きのプロファイルのタブはこの設定に関係なく、そのプロファイルに置きます。スペースごとの既定は、アドレスバーのプロファイルの表示から付けられます。「エージェントのタブと共有」にすると、Cookie・ローカルストレージを含む全部のデータにエージェントが触れます。"),
		keywords: 'browser data storage cookies session profile global workspace ephemeral',
		choiceLabels: {
			// allow-any-unicode-next-line
			default: localize('paradis.settings.browserDataStorageDefault', "ウィンドウで決める（手元はすべてのワークスペースで共有、SSH はワークスペースごと。既定）"),
			// allow-any-unicode-next-line
			global: localize('paradis.settings.browserDataStorageGlobal', "すべてのワークスペースで共有"),
			// allow-any-unicode-next-line
			workspace: localize('paradis.settings.browserDataStorageWorkspace', "ワークスペースごと"),
			// allow-any-unicode-next-line
			ephemeral: localize('paradis.settings.browserDataStorageEphemeral', "タブごとに使い捨て"),
			// allow-any-unicode-next-line
			agent: localize('paradis.settings.browserDataStorageAgent', "エージェントのタブと共有（注意: Cookie・ローカルストレージを含む全部のデータにエージェントが触れます。アプリを閉じると消える）"),
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_PROFILES,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserImportLogins', "ほかのブラウザのログインを取り込む"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserImportLoginsDesc', "Chrome・Edge・Brave・Arc・Vivaldi・Chromium から、サイトを選んで名前付きのプロファイルへ取り込みます。Google のログインは取り込みません（macOS だけ）。"),
		keywords: 'browser import cookies login chrome edge brave arc vivaldi',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.browserImportLoginsAction', "取り込む…"),
			commandId: PARADIS_BROWSER_IMPORT_LOGINS_COMMAND_ID,
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_PROFILES,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserProfiles', "ブラウザのプロファイル"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserProfilesDesc', "名前ごとに Cookie と LocalStorage を残すプロファイルを作る・名前を変える・消すことができます。"),
		keywords: 'browser profiles manage named profile cookies',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.browserProfilesAction', "プロファイルを管理…"),
			commandId: 'paradis.browser.manageProfiles',
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_DOWNLOADS,
		key: 'paradis.browser.downloads.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.downloads', "ダウンロードを確認せずに受け取る"),
		keywords: 'browser downloads auto save',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_DOWNLOADS,
		key: 'paradis.browser.downloads.path',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.downloadsPath', "ダウンロードの保存先"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.downloadsPathDesc', "空欄なら、OS のダウンロードフォルダの中の Paracode に保存します。絶対パスで指定してください。"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.unset', "(未設定)"),
		keywords: 'browser downloads path folder save',
	},
	{
		sectionId: 'psd-sec-browser',
		experimental: true,
		group: GROUP_BROWSER_EXTENSIONS,
		key: 'paradis.browser.extensions.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserExtensions', "内蔵ブラウザで Chrome 拡張機能を使う"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserExtensionsDesc', "展開済みの拡張機能のフォルダを読み込めるようにします。エージェントのタブ・使い捨てのタブには入りません。SSH 先のページには、「SSH 先のページでも使う」をオンにした拡張機能だけが入ります。変更は再起動の後に効きます。"),
		keywords: 'browser chrome extensions experimental 1password unpacked',
	},
	{
		sectionId: 'psd-sec-browser',
		experimental: true,
		group: GROUP_BROWSER_EXTENSIONS,
		key: 'paradis.browser.extensions.allowWhileShared',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserExtensionsAllowWhileShared', "エージェントと共有中のタブでも拡張機能の画面を出す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserExtensionsAllowWhileSharedDesc', "共有中のタブでも、拡張機能のサイドパネルや、パスワード管理の候補などの小さな画面を出します。オンにすると、エージェントが撮るスクリーンショットに候補（アカウント名など）が写ることがあり、エージェントが画面の位置を指定してクリックすると候補を選べてしまいます。オフに戻した後、ページの中に出ている小さな画面は、ページを読み込み直すと消えます。オンにしても、共有中のタブでは、ユーザースクリプト、ページを拡張機能のページへ移すこと、ストアのページの「Para Code に追加」、新しいタブの置き換えは止めたままです。"),
		keywords: 'browser chrome extensions experimental side panel iframe shared agent 1password',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_EXTENSIONS,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.browserExtensionsManage', "ブラウザの拡張機能"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.browserExtensionsManageDesc', "入れた拡張機能の一覧です。プロファイルごとに有効にする・読み込み直す・削除する、ができます。"),
		keywords: 'browser chrome extensions manage list remove profile',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.browserExtensionsManageAction', "拡張機能を管理…"),
			commandId: 'paradis.browserExtensions.manage',
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.binding', "エージェントとの接続状態"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.bindingDesc', "内蔵ブラウザのページをエージェントへ渡すための設定を確認します。"),
		keywords: 'browser share mcp para-browser binding',
		action: {
			// allow-any-unicode-next-line
			label: localize('paradis.settings.bindingAction', "接続状態を確認…"),
			commandId: 'paradis.agentBrowser.openBindingDialog',
			primary: true,
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		key: 'paradis.agentBrowser.showCursorOverlay',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.cursorOverlay', "エージェントの操作をカーソルで見せる"),
		keywords: 'agent browser cursor overlay',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		key: 'paradis.agentBrowser.agentTabMinSplitWidth',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.agentTabMinSplitWidth', "エージェントが開いたタブを横に並べる幅"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.agentTabMinSplitWidthDesc', "エージェントが自分でタブを開くとき、ブラウザがこの幅を取れるならターミナルの横に分割して開きます。取れないときは、ほかのグループにタブとして足します。"),
		keywords: 'agent browser tab open split width placement terminal',
		choices: [
			{ value: 400, label: '400px' },
			{ value: 500, label: '500px' },
			// allow-any-unicode-next-line
			{ value: 600, label: localize('paradis.settings.agentTabMinSplitWidth600', "600px（既定）") },
			{ value: 800, label: '800px' },
			{ value: 1000, label: '1000px' },
		],
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		key: 'paradis.agentBrowser.profileAccess',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.profileAccess', "エージェントにプロファイルを使わせるとき"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.profileAccessDesc', "ログインしたままのプロファイルをエージェントが使う前に、確認するかどうかです。聞かずに使わせると、ページに仕込まれた指示でログイン中のサイトを操作されるおそれが増えます。許可は「プロファイルを管理」から外せます。"),
		keywords: 'agent browser profile login cookie approval ask permission',
		choiceLabels: {
			// allow-any-unicode-next-line
			ask: localize('paradis.settings.profileAccessAsk', "毎回聞く"),
			// allow-any-unicode-next-line
			remembered: localize('paradis.settings.profileAccessRemembered', "許可したものは聞かない（既定）"),
			// allow-any-unicode-next-line
			all: localize('paradis.settings.profileAccessAll', "すべて聞かずに使わせる"),
		},
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		key: 'paradis.agentBrowser.settleAfterAction',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.settleAfterAction', "操作の後にページが落ち着くのを待つ"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.settleAfterActionDesc', "エージェントがクリックや入力をした後、ページの表示が落ち着くまで最大 2 秒待ち、何が変わったかを伝えます。すべてが効くのは、オンにした後に起動したエージェントからです。"),
		keywords: 'agent browser settle wait changes',
	},
	{
		sectionId: 'psd-sec-browser',
		group: GROUP_BROWSER_AGENT,
		key: 'paradis.agentBrowser.siteNotes',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.siteNotes', "サイトのコツをメモして次のエージェントに伝える"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.siteNotesDesc', "エージェントが内蔵ブラウザで使ったサイトについて短いメモを残し、同じリポジトリの次のエージェントへヒントとして渡します。"),
		keywords: 'agent browser site notes memo hint',
	},
	{
		sectionId: 'psd-sec-browser',
		experimental: true,
		group: GROUP_BROWSER_EXPERIMENTAL,
		key: 'paradis.agentBrowser.reportBrowserState',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.reportBrowserState', "新しいページやダウンロードを伝える"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.reportBrowserStateDesc', "新しいページやダウンロード、開いたダイアログなどを、エージェントに伝えます。"),
		keywords: 'agent browser experimental tabs downloads dialog state',
	},
	{
		sectionId: 'psd-sec-browser',
		experimental: true,
		group: GROUP_BROWSER_EXPERIMENTAL,
		key: 'paradis.agentBrowser.siteRecipes',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.siteRecipes', "サイトの操作を手順として保存する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.siteRecipesDesc', "エージェントが内蔵ブラウザで決まった画面まで進む操作を手順として保存し、同じリポジトリの次のエージェントが 1 回の呼び出しでやり直せるようにします。"),
		keywords: 'agent browser experimental recipe replay steps save',
	},

	// --- ファイルビューア ---
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_WORD_EXCEL,
		key: 'paradis.officeViewer.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.officeEnabled', "Word・Excel を新しいビューアで開く"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.officeEnabledDesc', "Word・Excel の変更点パネル・検索・印刷が使えるようになります。オフのときは従来の表示のみになります。"),
		keywords: 'office excel word xlsx docx viewer engine',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_WORD_EXCEL,
		key: 'paradis.officeViewer.semanticWord',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.officeSemanticWord', "Word で変更点パネルを表示する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.officeSemanticWordDesc', "Word 文書の変更点を一覧するパネルを表示します。上の項目がオンのときだけ有効です。"),
		keywords: 'office word docx semantic diff',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_WORD_EXCEL,
		key: 'paradis.officeViewer.semanticSpreadsheet',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.officeSemanticSpreadsheet', "Excel で変更点パネルを表示する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.officeSemanticSpreadsheetDesc', "Excel ブックの変更点を一覧するパネルを表示します。上の項目がオンのときだけ有効です。"),
		keywords: 'office excel xlsx spreadsheet semantic diff',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_WORD_EXCEL,
		key: 'paradis.officeViewer.virtualizedSpreadsheet',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.officeVirtualizedSpreadsheet', "大きな表を高速に表示する"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.officeVirtualizedSpreadsheetDesc', "画面に見えている範囲だけを描画して、行数の多いシートを軽くします。上の項目がオンのときだけ有効です。"),
		keywords: 'office excel xlsx spreadsheet virtualized rows performance',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_WORD_EXCEL,
		key: 'paradis.officeViewer.searchPrint',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.officeSearchPrint', "検索と印刷を有効にする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.officeSearchPrintDesc', "変更点パネルから文書の検索と印刷ができるようにします。上の項目がオンのときだけ有効です。"),
		keywords: 'office excel word search print find',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_OTHER,
		key: 'paradis.csvViewer.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.csvViewerEnabled', "CSV・TSV を表で開く"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.csvViewerEnabledDesc', "開くとすぐ表で表示し、上部の「表 | テキスト」で切り替えられます。テキストを選んだファイルは次もテキストで開きます。オフのときは従来どおりテキストで開きます。"),
		keywords: 'csv tsv table viewer spreadsheet text',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_OTHER,
		key: 'paradis.imageViewer.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.imageViewerEnabled', "画像を Para Code の画像ビューアで開く"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.imageViewerEnabledDesc', "PNG・JPEG・GIF・WebP・SVG などの画像を Para Code の画像ビューアで開き、オフのときは従来の画像プレビューで開きます。"),
		keywords: 'image viewer png jpeg gif webp svg preview',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_MARKDOWN,
		key: 'paradis.markdownViewer.width',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.markdownWidth', "Markdown のプレビューの本文の幅"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.markdownWidthDesc', "開いたときの本文の幅です。プレビューの上の帯の「読みやすい | 広い | 全幅」で替えた幅は、ファイルごとに覚えて次もその幅で開きます。"),
		keywords: 'markdown preview width wide full readable md',
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_MARKDOWN,
		key: 'paradis.markdownViewer.diffView',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.markdownDiffView', "Markdown の差分を開いたときの表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.markdownDiffViewDesc', "プレビュー差分は描いた見た目で比べ、変わった所に色を付けます。差分の上の帯でいつでもテキスト差分に切り替えられます。"),
		keywords: 'markdown diff preview rendered text compare md',
		choiceLabels: {
			// allow-any-unicode-next-line
			rendered: localize('paradis.settings.markdownDiffView.rendered', "プレビュー差分"),
			// allow-any-unicode-next-line
			text: localize('paradis.settings.markdownDiffView.text', "テキスト差分"),
			// allow-any-unicode-next-line
			remember: localize('paradis.settings.markdownDiffView.remember', "前回のまま"),
		},
	},
	{
		sectionId: 'psd-sec-office',
		group: GROUP_OFFICE_MARKDOWN,
		key: 'paradis.htmlViewer.diffView',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.htmlDiffView', "HTML の差分を開いたときの表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.htmlDiffViewDesc', "プレビュー差分はスクリプトを止めて描き、変わった文字と要素に色を付けます。CSS だけの変更には色が付きません。"),
		keywords: 'html diff preview rendered text compare',
		choiceLabels: {
			// allow-any-unicode-next-line
			rendered: localize('paradis.settings.htmlDiffView.rendered', "プレビュー差分"),
			// allow-any-unicode-next-line
			text: localize('paradis.settings.htmlDiffView.text', "テキスト差分"),
			// allow-any-unicode-next-line
			remember: localize('paradis.settings.htmlDiffView.remember', "前回のまま"),
		},
	},
	// --- 使用量 ---
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_STATUSBAR,
		key: 'paradis.ccusage.statusBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.ccusageStatusBar', "今日の AI コストをステータスバーに表示"),
		keywords: 'ccusage status bar today cost',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.limitsMonitor.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.limitsMonitor', "利用上限の残りをタイトルバーに表示"),
		keywords: 'limits monitor claude codex antigravity agy usage titlebar',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.resourceMonitor.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.resourceMonitor', "CPU・メモリをタイトルバーに表示"),
		keywords: 'resource monitor cpu memory titlebar',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.resourceMonitorItems', "タイトルバーに出す項目"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.resourceMonitorItemsDesc', "タイトルバーの使用率の表示を右クリックしても選べます。押して開く一覧には、選ばなかった項目も出ます。"),
		keywords: 'resource monitor titlebar items cpu memory disk swap network io ssh host',
		checks: [
			{
				key: 'paradis.resourceMonitor.titleBar.cpu',
				label: paradisResourceTitleBarItemLabel('cpu'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.memory',
				label: paradisResourceTitleBarItemLabel('memory'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.disk',
				label: paradisResourceTitleBarItemLabel('disk'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.swap',
				label: paradisResourceTitleBarItemLabel('swap'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.diskIo',
				label: paradisResourceTitleBarItemLabel('diskIo'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.network',
				label: paradisResourceTitleBarItemLabel('network'),
			},
			{
				key: 'paradis.resourceMonitor.titleBar.machineName',
				label: paradisResourceTitleBarItemLabel('machineName'),
			},
		],
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.resourceMonitor.titleBar.memoryFormat',
		label: paradisResourceTitleBarFormatTitle('memory'),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.resourceMonitorFormat.memory', "メモリをタイトルバーに割合・使用量 / 全体・使用量・空きのどれで出すかを選びます。右クリックでも選べ、ホバーにはいつも詳しい数字が出ます。"),
		keywords: 'resource monitor titlebar format percent used total free gb memory ram',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.resourceMonitor.titleBar.diskFormat',
		label: paradisResourceTitleBarFormatTitle('disk'),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.resourceMonitorFormat.disk', "ディスクをタイトルバーに割合・使用量 / 全体・使用量・空きのどれで出すかを選びます。右クリックでも選べ、ホバーにはいつも詳しい数字が出ます。"),
		keywords: 'resource monitor titlebar format percent used total free gb disk storage',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.resourceMonitor.titleBar.swapFormat',
		label: paradisResourceTitleBarFormatTitle('swap'),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.resourceMonitorFormat.swap', "スワップをタイトルバーに割合・使用量 / 全体・使用量・空きのどれで出すかを選びます。右クリックでも選べ、ホバーにはいつも詳しい数字が出ます。"),
		keywords: 'resource monitor titlebar format percent used total free gb swap',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_STATUSBAR,
		key: 'paradis.githubMetrics.statusBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.ghStatusBar', "GitHub API の残量をステータスバーに表示"),
		keywords: 'github metrics rate limit status bar remaining',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_STATUSBAR,
		key: 'paradis.rtk.statusBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.rtkStatusBar', "今日 rtk が減らしたトークン数をステータスバーに表示"),
		keywords: 'rtk status bar saved tokens today',
	},
	// --- 通知 ---
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.notifications.inbox.titleBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.inboxTitleBar', "タイトルバーに通知の受信箱（ベル）を表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.inboxTitleBarDesc', "全スペースの完了・許可待ち・質問をまとめて見られます。数字はあなたの番（答えを待っている質問・許可）の数で、未読の通知は点で知らせます。"),
		keywords: 'notification inbox bell title bar unread',
	},
	// --- メニューバー ---
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: 'paradis.notifications.menuBarIcon.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarIcon', "メニューバーに Para Code のアイコンを表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarIconDesc', "確認が必要なペインがあると点が付きます。Linux では表示されません。"),
		keywords: 'menu bar tray status item icon',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_TITLE_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarTitle', "アイコンの横に出すもの"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarTitleDesc', "使用量は Claude Code（C）と Codex（X）の使用率です。"),
		keywords: 'menu bar title usage attention count',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_USAGE_STYLE_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarUsageStyle', "使用量の出し方"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarUsageStyleDesc', "「上限に近いときだけ」は 80% を超えたときだけ数字を出します。"),
		keywords: 'menu bar usage text bars ring near limit',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_USAGE_WINDOW_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarUsageWindow', "横に出す枠"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarUsageWindowDesc', "メニューの中には 5 時間と週の両方を出します。"),
		keywords: 'menu bar usage five hour weekly window',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_MULTIPLE_ACCOUNTS_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarMultipleAccounts', "アカウントが複数あるとき"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarMultipleAccountsDesc', "余裕のあるアカウントは、5 時間と週のどちらも 80% 未満のものです。メニューの中には全アカウントを出します。"),
		keywords: 'menu bar accounts multiple available active',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_INCLUDE_REMOTE_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarIncludeRemote', "SSH の接続先の使用量も合わせる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarIncludeRemoteDesc', "開いている接続先の分を手元と合わせて出します。同じアカウントは 1 つにまとめ、コストは足します。"),
		keywords: 'menu bar ssh remote merge usage',
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarItems', "メニューに出す項目"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarItemsDesc', "要対応のペインはいつも出ます。"),
		keywords: 'menu bar items usage cost working agents',
		checks: [
			{
				key: PARADIS_MENU_BAR_MENU_USAGE_SETTING,
				// allow-any-unicode-next-line
				label: localize('paradis.settings.menuBarItemUsage', "使用量と今日のコスト"),
			},
			{
				key: PARADIS_MENU_BAR_MENU_WORKING_COUNT_SETTING,
				// allow-any-unicode-next-line
				label: localize('paradis.settings.menuBarItemWorking', "作業中のエージェントの数"),
			},
		],
	},
	{
		sectionId: PARADIS_MENU_BAR_SETTINGS_SECTION_ID,
		key: PARADIS_MENU_BAR_PLAIN_MENU_SETTING,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.menuBarPlain', "メニューを簡単な表示にする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.menuBarPlainDesc', "行の 2 行目・小さなバー・数字の色を使いません。メニューの表示が崩れるときにオンにします。"),
		keywords: 'menu bar plain simple fallback sublabel icon color',
	},
	// --- モバイル連携 ---
	{
		sectionId: 'psd-sec-mobile',
		key: 'paradis.mobile.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.mobileEnabled', "モバイルアプリからの接続を許可する"),
		keywords: 'mobile relay iphone ipad remote',
	},
	{
		sectionId: 'psd-sec-mobile',
		key: 'paradis.mobile.pcName',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.mobilePcName', "モバイルに表示する PC 名"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.mobilePcNamePlaceholder', "(ホスト名)"),
		keywords: 'mobile pc name display',
	},
	{
		sectionId: 'psd-sec-mobile',
		key: 'paradis.mobile.relayUrl',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.mobileRelayUrl', "リレーサーバー URL"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.mobileRelayUrlDesc', "自分でリレーを運用する場合だけ指定します。"),
		// allow-any-unicode-next-line
		placeholder: localize('paradis.settings.mobileRelayUrlPlaceholder', "(既定のリレー)"),
		keywords: 'mobile relay url server',
	},
	// --- Rex 連携 ---
	{
		sectionId: PARADIS_REX_SETTINGS_SECTION_ID,
		key: PARADIS_REX_ENABLED_SETTING,
		experimental: true,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.rexEnabled', "Rex のターミナルをモバイルから使えるようにする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.rexEnabledDesc', "オフの間は、Rex の一覧も画面もモバイルへ送りません。"),
		keywords: 'rex terminal multiplexer mobile iphone ipad remote',
	},
	{
		sectionId: PARADIS_REX_SETTINGS_SECTION_ID,
		key: PARADIS_REX_FIT_SETTING,
		experimental: true,
		// allow-any-unicode-next-line
		label: localize('paradis.settings.rexFitToPhone', "スマホの大きさに合わせる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.rexFitToPhoneDesc', "モバイルでペインを開いている間、ペインの桁数と行数をモバイルの画面に合わせます。閉じたら元の大きさに戻します。合わせている間は Mac の Rex も同じ大きさになり、Mac で Rex を使い始めたら Mac に譲り、モバイルで入力するかアプリを開き直すと、またモバイルの大きさになります。入力を許可した端末だけが合わせます。モバイルのアプリは 0.12.45 以降が必要です。"),
		keywords: 'rex resize fit phone size columns rows mobile iphone ipad',
	},
	// --- リモート (SSH) ---
	{
		sectionId: 'psd-sec-remote',
		key: 'paradis.remote.openDefaultWorkspace',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.remoteOpenDefaultWorkspace', "接続先のリポジトリ一覧を自動で開く"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.remoteOpenDefaultWorkspaceDesc', "一覧は接続先ごとに独立します。"),
		keywords: 'remote ssh default workspace open multi repo',
	},
	{
		sectionId: 'psd-sec-remote',
		key: 'paradis.remote.agentReturnTunnel',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.remoteAgentReturnTunnel', "SSH 接続先からの通知経路を開く"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.remoteAgentReturnTunnelDesc', "オフにすると、実行状態のドットやモバイルへの会話の転送が接続先からは届きません。"),
		keywords: 'remote ssh agent return tunnel notification mobile mirror hook mcp',
	},
	{
		sectionId: 'psd-sec-remote',
		key: 'paradis.remote.copilotAgentHost',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.remoteCopilotAgentHost', "SSH の窓で本家の Copilot のエージェントを動かす"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.remoteCopilotAgentHostDesc', "「本家の AI 機能を使う」もオンのときだけ動きます。変更は窓を再読み込みすると反映されます。"),
		keywords: 'remote ssh copilot agent host cli runtime memory',
	},
	{
		sectionId: 'psd-sec-remote',
		key: 'paradis.remote.keepTerminalsAliveOnClose',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.remoteKeepTerminals', "接続先でウィンドウを閉じるときの動き"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.remoteKeepTerminalsDesc', "残したターミナルは、次に同じ接続先へつなぎ直したときにタブや分割ごと戻ります。"),
		keywords: 'remote ssh terminal keep alive close ask always never',
		// allow-any-unicode-next-line
		// スキーマの説明は長いので、ローカル側 (daemon.keepAliveOnClose) と同じ短い表示名にする
		choiceLabels: {
			// allow-any-unicode-next-line
			ask: localize('paradis.settings.remoteKeepAsk', "毎回尋ねる"),
			// allow-any-unicode-next-line
			always: localize('paradis.settings.remoteKeepAlways', "尋ねずに残す"),
			// allow-any-unicode-next-line
			never: localize('paradis.settings.remoteKeepNever', "尋ねずに終了する"),
		},
	},
	{
		sectionId: 'psd-sec-remote',
		key: 'paradis.fileTransfer.directConnectionIdleSeconds',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.fileTransferDirectIdle', "ファイル転送の直接接続を閉じるまでの時間"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.fileTransferDirectIdleDesc', "接続せずに開いたホストへの SSH 接続を、使い終わってから閉じるまでの時間です。"),
		keywords: 'file transfer sftp ssh direct connection idle seconds close',
		choices: [
			// allow-any-unicode-next-line
			{ value: 60, label: localize('paradis.settings.fileTransferDirectIdle60', "1分") },
			// allow-any-unicode-next-line
			{ value: 300, label: localize('paradis.settings.fileTransferDirectIdle300', "5分（既定）") },
			// allow-any-unicode-next-line
			{ value: 900, label: localize('paradis.settings.fileTransferDirectIdle900', "15分") },
			// allow-any-unicode-next-line
			{ value: 1800, label: localize('paradis.settings.fileTransferDirectIdle1800', "30分") },
			// allow-any-unicode-next-line
			{ value: 3600, label: localize('paradis.settings.fileTransferDirectIdle3600', "1時間") },
		],
	},
	// --- 本家の AI 機能 ---
	{
		sectionId: 'psd-sec-upstreamai',
		// 本家の設定をそのまま唯一のスイッチにする（同じ意味の fork の設定は作らない）。true で止まる設定なので裏返して見せる
		key: 'chat.disableAIFeatures',
		inverted: true,
		valueType: 'boolean',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.upstreamAIEnabled', "本家の AI 機能（チャット・エージェント・コミットメッセージの生成）を使う"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.upstreamAIEnabledDesc', "オフにすると、チャット欄・Copilot Chat・インラインチャット・エージェントの実行部品（Agent Host）・Agents ウィンドウ・コミットメッセージの生成が止まります。ターミナルで動かす Claude Code や Codex には影響しません。オンでも、SSH の窓の Copilot のエージェントは「SSH の窓で本家の Copilot のエージェントを動かす」もオンのときだけ動きます。"),
		keywords: 'upstream ai copilot chat agent host sessions agents window commit message inline chat disableAIFeatures',
	},
	// --- ウィンドウ・動作 ---
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		key: 'paradis.window.transparency.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.transparency', "ウィンドウを透過させる"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.transparencyDesc', "オンにすると、エディタ・サイドバー・パネル・タイトルバーの地が透けてデスクトップが見えます。メニュー・ホバー・通知・ダイアログは透けません。Windows でオンにすると、Win+矢印や画面の端へのドラッグでのスナップと、縁をつかんでのリサイズが効かなくなります（Windows では既定でオフです）。"),
		// allow-any-unicode-next-line
		restartNotice: localize('paradis.settings.transparencyRestart', "切り替えはアプリを再起動すると効きます（ウィンドウの再読み込みでは効きません）。"),
		keywords: 'window transparency transparent',
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		key: 'paradis.window.transparency.opacity',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.opacity', "不透明度"),
		keywords: 'window opacity level transparency',
		choices: [
			{ value: 1, label: '100%' },
			{ value: 0.96, label: '96%' },
			{ value: 0.9, label: '90%' },
			{ value: 0.85, label: '85%' },
			{ value: 0.8, label: '80%' },
			{ value: 0.7, label: '70%' },
		],
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		key: 'workbench.modernUIFrostedGlass',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.frostedGlass', "すりガラス（メニュー・コマンドパレット・ホバーの後ろをぼかす）"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.frostedGlassDesc', "本家の設定 workbench.modernUIFrostedGlass をここでも切り替えます。"),
		keywords: 'frosted glass blur modern ui transparency',
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		key: 'workbench.modernUIFrostedGlassOpacity',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.frostedGlassOpacity', "ぼかしの面の濃さ"),
		keywords: 'frosted glass opacity blur',
		choices: [
			{ value: 100, label: '100%' },
			{ value: 90, label: '90%' },
			{ value: 80, label: '80%' },
			{ value: 70, label: '70%' },
			{ value: 60, label: '60%' },
			{ value: 50, label: '50%' },
		],
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		key: 'accessibility.dimUnfocused.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.dimUnfocused', "操作していないエディタとターミナルを薄くする"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.dimUnfocusedDesc', "エディタを分割して並べたとき、いま文字が入る場所を見分けやすくなります。"),
		keywords: 'dim unfocused opacity terminal editor focus accessibility',
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		// 本家の設定をそのまま書き換える（同じ意味の fork の設定は作らない）
		key: 'workbench.editor.tabActionLocation',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.tabActionLocation', "タブの閉じるボタン（×）の位置"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.tabActionLocationDesc', "「左」にすると、ターミナルやファイルのタブの × をタブの左端に置きます。タブを並べて出しているときに効きます（タブを 1 つだけ出す表示では効きません）。"),
		keywords: 'tab close button left right position editor terminal tabActionLocation',
		choiceLabels: {
			// allow-any-unicode-next-line
			left: localize('paradis.settings.tabActionLocationLeft', "左"),
			// allow-any-unicode-next-line
			right: localize('paradis.settings.tabActionLocationRight', "右（既定）"),
		},
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_LOOK,
		// 本家の設定をそのまま書き換える（同じ意味の fork の設定は作らない）
		key: 'workbench.activityBar.location',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.activityBarLocation', "アイコンの位置"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.activityBarLocationDesc', "左右のサイドバーを切り替えるアイコン（エクスプローラー・検索など）を置く場所です。「上」「下」ではサイドバーの中に横に並び、アカウントと歯車はタイトルバーの右へ移ります。「縦の列」では窓の左右の端に縦に並びます。「隠す」ではアイコンを出しません。"),
		keywords: 'activity bar icons position location top bottom side hidden sidebar activityBar',
		choiceLabels: {
			// allow-any-unicode-next-line
			default: localize('paradis.settings.activityBarLocationDefault', "縦の列"),
			// allow-any-unicode-next-line
			top: localize('paradis.settings.activityBarLocationTop', "上（既定）"),
			// allow-any-unicode-next-line
			bottom: localize('paradis.settings.activityBarLocationBottom', "下"),
			// allow-any-unicode-next-line
			hidden: localize('paradis.settings.activityBarLocationHidden', "隠す"),
		},
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_BEHAVIOR,
		key: 'paradis.editor.openTerminalOnSplit',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.openTerminalOnSplit', "エディタを分割したらターミナルを開く"),
		keywords: 'editor split terminal',
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_BEHAVIOR,
		key: 'paradis.palette.preview',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.palettePreview', "中央のパレットの右にプレビューを出す"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.palettePreviewDesc', "「エージェント・タブ・スペースへ移動」とコマンドパレットで、窓が広いときにパレットを広げ、選んだ行の中身（エージェントの最後の発言、スペースの差分、ファイルの先頭など）を右に出します。パレットの中のボタンか Alt+P（macOS は Cmd+Option+P）でも切り替えられます。"),
		keywords: 'palette quick open command preview cross jump',
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_BEHAVIOR,
		key: 'paradis.power.keepAwake',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.keepAwake', "PC のスリープ防止"),
		keywords: 'power keep awake sleep prevent agent auto',
		choiceLabels: {
			// allow-any-unicode-next-line
			off: localize('paradis.settings.keepAwakeOff', "防がない"),
			// allow-any-unicode-next-line
			auto: localize('paradis.settings.keepAwakeAuto', "エージェントの作業中だけ防ぐ"),
			// allow-any-unicode-next-line
			system: localize('paradis.settings.keepAwakeSystem', "常にシステムのスリープを防ぐ"),
			// allow-any-unicode-next-line
			display: localize('paradis.settings.keepAwakeDisplay', "常に画面のスリープも防ぐ"),
		},
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_BEHAVIOR,
		key: 'paradis.typescript.idleStopMinutes',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.typescriptIdleStop', "使っていない TypeScript の言語サーバーを止める"),
		// allow-any-unicode-next-line
		description: localize('paradis.settings.typescriptIdleStopDesc', "TypeScript・JavaScript のファイルを 1 つも開いていない時間がこれだけ続いたら止めて、メモリを空けます。ファイルを開けば自動で起動し直します。止まっている間は、TypeScript・JavaScript のファイルを 1 つ開くまで、ワークスペースの記号の検索が空になります。"),
		keywords: 'typescript javascript tsserver language server memory idle stop',
		choices: [
			// allow-any-unicode-next-line
			{ value: 0, label: localize('paradis.settings.typescriptIdleStop0', "止めない") },
			// allow-any-unicode-next-line
			{ value: 5, label: localize('paradis.settings.typescriptIdleStop5', "5分（既定）") },
			// allow-any-unicode-next-line
			{ value: 15, label: localize('paradis.settings.typescriptIdleStop15', "15分") },
			// allow-any-unicode-next-line
			{ value: 30, label: localize('paradis.settings.typescriptIdleStop30', "30分") },
			// allow-any-unicode-next-line
			{ value: 60, label: localize('paradis.settings.typescriptIdleStop60', "60分") },
		],
	},
	{
		sectionId: 'psd-sec-window',
		group: GROUP_WINDOW_UPDATES,
		key: 'paradis.releaseNotes.showOnUpdate',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.releaseNotes', "更新のあとに更新履歴を表示する"),
		keywords: 'release notes changelog update',
	},
	{
		sectionId: PARADIS_SETTINGS_TITLEBAR_SECTION_ID,
		group: GROUP_TITLEBAR,
		key: 'paradis.serviceStatus.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.settings.serviceStatus', "サービスの稼働状況を表示する"),
		keywords: 'service status incident chip',
	},
];

/** paradis.* の外にある設定キー。変更の通知を拾うときに paradis 以外も見る必要がある。 */
const ROW_KEYS_OUTSIDE_PARADIS: readonly string[] = ROWS
	.map(row => row.key)
	.filter((key): key is string => key !== undefined && !key.startsWith('paradis.'));

/** 行のボタンのコマンドのうち、統合のモーダルの中の領域を開くもの（器を閉じずに移る）。 */
const HUB_TARGETS = new Map<string, { readonly area: ParadisHubAreaId; readonly section?: string }>([
	['paradis.usage.showDashboard', { area: ParadisHubAreaId.Usage }],
	['paradis.notifications.openSettings', { area: ParadisHubAreaId.Notifications, section: 'pns-sec-desktop' }],
	['paradis.browserExtensions.manage', { area: ParadisHubAreaId.Extensions }],
]);

/**
 * 行のボタンのコマンドのうち、本家のダイアログ（確認・状態の表示）だけを出すもの。器を閉じずに実行し、ダイアログは
 * 器より上に出す（paradisHub.css）。コマンドが {@link PARADIS_HUB_CLOSE_AFTER_COMMAND} を返したら、そのときだけ閉じる。
 * これ以外のコマンド（エディタのタブ・クイックピック・fork の別のモーダルを開くもの）は器の下に出るので、閉じてから実行する。
 */
const KEEP_OPEN_COMMANDS: ReadonlySet<string> = new Set([
	PARADIS_SHOW_CODEX_HOOK_STATUS_COMMAND_ID,
	PARADIS_AGENT_IDE_INSTALL_SKILLS_COMMAND_ID,
	PARADIS_COMPUTER_USE_SHOW_STATUS_COMMAND_ID,
	'paradis.sessionIndex.delete',
]);

/**
 * 行のボタンのコマンドを、器の中でどう実行するか。`area` は器の中の領域へ移る、`keepOpen` は器を開いたまま実行する、
 * `close` は器を閉じてから実行する。
 */
export function paradisSettingsActionKind(commandId: string): { readonly kind: 'area'; readonly area: ParadisHubAreaId; readonly section?: string } | { readonly kind: 'keepOpen' | 'close' } {
	const target = HUB_TARGETS.get(commandId);
	if (target) {
		return { kind: 'area', ...target };
	}
	return { kind: KEEP_OPEN_COMMANDS.has(commandId) ? 'keepOpen' : 'close' };
}

/**
 * 節の行を、小見出しごとにまとめて並べる（小見出しの順は最初に出てきた順、同じ小見出しの中は元の順）。
 * ほかの節から集めた行（タイトルバーとステータスバー）が、小見出しの間で入り混じらないようにする。
 */
export function paradisRowsGroupedInOrder<T extends { readonly group?: string }>(rows: readonly T[]): T[] {
	const order: (string | undefined)[] = [];
	for (const row of rows) {
		if (!order.includes(row.group)) {
			order.push(row.group);
		}
	}
	return order.flatMap(group => rows.filter(row => row.group === group));
}

export class ParadisSettingsArea extends Disposable implements IParadisHubAreaView {

	private readonly _searchInput: HTMLInputElement;
	private readonly _contentEl: HTMLElement;
	private readonly _navItems = new Map<string, { item: HTMLElement; chip: HTMLElement; setActive(active: boolean): void }>();
	private readonly _sections = new Map<string, HTMLElement>();
	/** 節の ID → その節が属するナビの見出し。検索で中の節が全部消えたら見出しも隠す。 */
	private readonly _navCaptions = new Map<string, HTMLElement>();
	private readonly _rows: { spec: IParadisSettingRowSpec; el: HTMLElement; searchText: string; groupHead?: HTMLElement }[] = [];
	private readonly _searchEmptyEl: HTMLElement;
	/** 検索の件数の読み上げ。打ち終えてから 1 回だけ読む。 */
	private readonly _searchStatus = this._register(new RunOnceScheduler(() => this._announceSearchHits(), SEARCH_STATUS_DELAY_MS));
	private _searchHits = 0;
	/** 設定キーごとのコントロール更新関数 (外部変更を画面へ反映するため)。 */
	private readonly _refreshers: (() => void)[] = [];
	/** 最後に開いた節。領域を開き直したときはここへ戻る。 */
	private _activeSectionId = SECTIONS[0].id;
	private readonly _scrollSpy: ParadisHubScrollSpy;

	constructor(
		containers: IParadisHubAreaContainers,
		private readonly host: IParadisHubHost,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this._register(paradisMarkSettingsDialogOpen());

		// ---------- 見出しの行（検索欄と「変更は即保存されます」） ----------
		const searchField = this._register(new ParadisInputField(containers.header, { ariaLabel: STR_SEARCH_PLACEHOLDER, placeholder: STR_SEARCH_PLACEHOLDER, icon: Codicon.search, small: true }));
		searchField.element.classList.add('psd-search');
		this._searchInput = searchField.inputElement;
		this._register(searchField.onDidChange(() => this._applySearchFilter()));
		dom.append(containers.header, $('.psd-autosave')).textContent = STR_AUTOSAVE;

		// ---------- 左ナビ + 右コンテンツ ----------
		containers.content.classList.add('paradis-settings-area');
		this._contentEl = dom.append(containers.content, $('.psd-content'));
		this._buildSections(containers.nav);
		this._buildOtherAreaLinks(containers.nav);
		this._searchEmptyEl = dom.append(this._contentEl, $('.psd-search-empty'));
		this._searchEmptyEl.textContent = STR_SEARCH_EMPTY;
		this._searchEmptyEl.setAttribute('role', 'status');
		this._searchEmptyEl.classList.add('hidden');
		// 本文のスクロールに合わせて左のナビの選択を切り替える
		this._scrollSpy = this._register(new ParadisHubScrollSpy({
			content: this._contentEl,
			nav: containers.nav,
			sections: SECTIONS.map(spec => ({ id: spec.id, element: this._sections.get(spec.id)! })),
			navItem: id => this._navItems.get(id)?.item,
			onDidSelect: id => this._activateNavItem(id),
		}));

		// 別ウィンドウ・設定エディタ側からの変更にも追従させる。paradis.* の外の設定
		// (git.* や accessibility.* など) も載せているので、それらのキーも見る
		const refreshAll = () => {
			for (const refresh of this._refreshers) {
				refresh();
			}
		};
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('paradis') || ROW_KEYS_OUTSIDE_PARADIS.some(key => e.affectsConfiguration(key))) {
				refreshAll();
			}
		}));
		// 拡張機能の設定 (git.*) は、拡張機能の一覧を読み終えるまで登録されていない。
		// 登録されたらコントロールを有効にし直す
		this._register(Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).onDidUpdateConfiguration(e => {
			if (ROW_KEYS_OUTSIDE_PARADIS.some(key => e.properties.has(key))) {
				refreshAll();
			}
		}));
		// resource スコープの設定は、フォルダが増減すると実際に効いている値も変わる
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => refreshAll()));
		this._activateNavItem(this._activeSectionId);
	}

	saveViewState(): IParadisHubAreaViewState {
		return { section: this._activeSectionId, scrollTop: this._contentEl.scrollTop };
	}

	restoreViewState(state: IParadisHubAreaViewState): void {
		if (state.section !== undefined && this._sections.has(state.section)) {
			this._activateNavItem(state.section);
		}
		if (state.scrollTop !== undefined) {
			this._contentEl.scrollTop = state.scrollTop;
		}
	}

	reveal(sectionId: string | undefined): void {
		const section = SECTIONS.find(spec => spec.id === sectionId);
		if (!section) {
			this._activateNavItem(this._activeSectionId);
			return;
		}
		this._activateNavItem(section.id);
		this._scrollSpy.suppress(section.id);
		this._sections.get(section.id)?.scrollIntoView({ block: 'start' });
	}

	setVisible(_visible: boolean): void {
		// 取りに行くものは無い（値は開いている間ずっと設定に追従している）
	}

	layout(_width: number): void {
		// 幅は CSS に任せる
	}

	/** 検索欄に文字があれば Esc は「検索語のクリア」、空なら器を閉じる。 */
	handleEscape(): boolean {
		if (this._searchInput.value.length > 0 && this._searchInput.ownerDocument.activeElement === this._searchInput) {
			this._searchInput.value = '';
			this._applySearchFilter();
			return true;
		}
		return false;
	}

	/** 行のボタンが開く先。統合のモーダルの中にあるものは、閉じずにその領域へ移る。 */
	private async _runAction(commandId: string): Promise<void> {
		const action = paradisSettingsActionKind(commandId);
		if (action.kind === 'area') {
			this.host.open(action.area, action.section);
			return;
		}
		if (action.kind === 'keepOpen') {
			const result = await this.commandService.executeCommand(commandId);
			if (result === PARADIS_HUB_CLOSE_AFTER_COMMAND && !this._store.isDisposed) {
				this.host.close();
			}
			return;
		}
		// 開く先が器より下の層（エディタのタブ・クイックピック・fork の別のモーダル）なので、こちらを閉じてから開く。
		// 閉じたときの節とスクロール位置は器が覚え、次に設定を開いたときに戻す
		this.host.close();
		void this.commandService.executeCommand(commandId);
	}

	/** ナビの「ほかの領域」。使用量と通知の行は、統合のモーダルのそれぞれの領域にある。 */
	private _buildOtherAreaLinks(nav: HTMLElement): void {
		paradisHubNavCaption(nav, STR_NAV_CAPTION_OTHER_AREAS);
		for (const [label, area, section] of [
			[STR_NAV_USAGE_SETTINGS, ParadisHubAreaId.Usage, 'settings'],
			[STR_NAV_NOTIFICATIONS, ParadisHubAreaId.Notifications, undefined],
		] as const) {
			const link = paradisHubNavItem(nav, label, { external: true });
			this._register(dom.addDisposableListener(link.element, 'click', () => this.host.open(area, section)));
		}
	}

	// ==========================================================================================

	private _buildSections(nav: HTMLElement): void {
		let captionEl: HTMLElement | undefined;
		for (const spec of SECTIONS) {
			if (spec.caption) {
				captionEl = paradisHubNavCaption(nav, spec.caption);
			}
			if (captionEl) {
				this._navCaptions.set(spec.id, captionEl);
			}
			const navItem = paradisHubNavItem(nav, spec.navLabel);
			this._navItems.set(spec.id, { item: navItem.element, chip: navItem.chip, setActive: navItem.setActive });
			this._register(dom.addDisposableListener(navItem.element, 'click', () => this._navigateTo(spec.id)));

			const section = dom.append(this._contentEl, $('section.psd-section'));
			section.id = spec.id;
			// ダイアログの題（paradisHubDialog.ts の h2）の下の段。読み上げで節ごとに飛べるようにする
			dom.append(section, $('h3.psd-section-head')).textContent = spec.heading;
			if (spec.description) {
				dom.append(section, $('.psd-section-desc')).textContent = spec.description;
			}
			this._sections.set(spec.id, section);

			let group: string | undefined;
			let groupHead: HTMLElement | undefined;
			for (const row of paradisRowsGroupedInOrder(ROWS.filter(candidate => candidate.sectionId === spec.id))) {
				if (row.group !== group) {
					group = row.group;
					groupHead = undefined;
					if (group) {
						groupHead = dom.append(section, $('h4.psd-group-head'));
						groupHead.textContent = group;
					}
				}
				this._buildRow(section, row, [spec.heading, group ?? ''].join(' '), groupHead);
			}
			if (spec.id === PARADIS_REX_SETTINGS_SECTION_ID) {
				this._register(this.instantiationService.createInstance(ParadisRexSettingsPanel, section));
			}
			if (spec.id === PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID) {
				this._register(this.instantiationService.createInstance(ParadisVoiceAgentSettingsPanel, section));
			}
		}
	}

	/** @param headings 行が入る節と小見出しの名前。検索で、見出しの語でも行が当たるようにする。 */
	private _buildRow(section: HTMLElement, spec: IParadisSettingRowSpec, headings: string, groupHead: HTMLElement | undefined): void {
		const row = dom.append(section, $('.psd-row'));
		const main = dom.append(row, $('.psd-row-main'));
		const label = dom.append(main, $('.psd-row-label'));
		dom.append(label, $('span')).textContent = spec.label;
		if (spec.experimental) {
			createParadisChip(label, STR_EXPERIMENTAL);
		}
		// allow-any-unicode-next-line
		// 設定キー (paradis.*) は画面に出さない。行が名前だけになって読みやすくなるため。
		// 下の searchText には key を残してあるので、キーを知っている人はそれで引ける。
		// settings.json を直接編集したいときのために、ホバーでは読めるようにしておく。
		if (spec.key) {
			this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), row, spec.key));
		}
		if (spec.description) {
			dom.append(main, $('.psd-row-desc')).textContent = spec.description;
		}
		if (spec.key && spec.resourceScoped) {
			this._buildOverrideNote(main, spec.key);
		}

		if (spec.action) {
			const button = this._register(new ParadisButton(row, { kind: spec.action.primary ? 'primary' : 'secondary', label: spec.action.label }));
			const commandId = spec.action.commandId;
			this._register(button.onDidClick(() => void this._runAction(commandId)));
		} else if (spec.key) {
			this._buildControl(row, spec.key, spec);
			if (spec.offWarning) {
				this._buildOffWarning(main, spec.key, spec.offWarning);
			}
			if (spec.restartNotice) {
				this._buildRestartNotice(main, spec.restartNotice);
			}
		} else if (spec.checks) {
			this._buildChecks(main, spec.checks);
		}

		this._rows.push({
			spec,
			el: row,
			searchText: [spec.label, spec.experimental ? STR_EXPERIMENTAL : '', spec.description ?? '', spec.key ?? '', spec.keywords ?? '', headings, ...(spec.checks ?? []).flatMap(check => [check.label, check.key])].join(' ').toLowerCase(),
			groupHead,
		});
	}

	/**
	 * 設定スキーマに enum が宣言されていれば、その選択肢を拾う。
	 * ここを見ずに型だけで判断すると、enum の文字列設定 (スリープ防止のモード等) が
	 * 自由入力のテキスト欄になり、綴りを間違えた値をそのまま書けてしまう。
	 */
	private _enumChoices(key: string): readonly { value: string; label: string }[] | undefined {
		const schema = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[key];
		const values = schema?.enum;
		if (!Array.isArray(values) || values.length === 0) {
			return undefined;
		}
		const descriptions = schema?.enumDescriptions;
		return values.map((value, index) => {
			const raw = String(value);
			const description = descriptions?.[index];
			// 説明があれば短く添える (設定エディタと違い1行なので、先頭の一文だけ)
			const summary = description?.split(/[\u3002\n]/)[0]?.trim();
			// allow-any-unicode-next-line
			// 生の設定値 (ask / off など) は利用者に意味がないので出さない。
			// 説明が無いスキーマのときだけ、やむを得ず値そのものを出す。
			return { value: raw, label: summary || raw };
		});
	}

	/** 設定値の型 (と choices 指定・スキーマの enum) を見てコントロールを選ぶ。 */
	private _buildControl(row: HTMLElement, key: string, spec: IParadisSettingRowSpec): void {
		const value = this.configurationService.getValue(key);
		const enumChoices = spec.choices ? undefined : this._enumChoices(key);
		if (enumChoices) {
			const overrides = spec.choiceLabels;
			spec = {
				...spec,
				choices: overrides
					? enumChoices.map(choice => ({ value: choice.value, label: overrides[choice.value] ?? choice.label }))
					: enumChoices,
			};
		}

		if (spec.choices) {
			const choices = spec.choices.map(choice => ({ value: String(choice.value), label: choice.label }));
			const select = this._register(new ParadisSelect(row, this.contextViewService, this.configurationService, choices, undefined, { ariaLabel: spec.label, className: 'psd-select' }));
			// 用意した刻み (不透明度の 96% など) に載らない値が既に入っていることがある。
			// そのときはプルダウンが実際の値を選択肢へ足して選ぶ（開いただけで設定が変わったように見せない）。
			const sync = () => {
				select.setOptions(choices, String(this.configurationService.getValue(key) ?? ''));
				select.enabled = this._isRegistered(key);
			};
			sync();
			this._refreshers.push(sync);
			this._register(select.onDidChange(raw => {
				const numeric = Number(raw);
				void this._write(key, Number.isFinite(numeric) && raw.trim() !== '' ? numeric : raw);
			}));
			return;
		}

		if (spec.valueType === 'boolean' || typeof value === 'boolean') {
			const toggle = this._register(new ParadisSwitch(row, { checked: false, ariaLabel: spec.label }));
			const sync = () => {
				toggle.checked = spec.resourceScoped
					// Git 拡張機能と同じく、どれか 1 つのフォルダでオンなら表示される (paraBranchDiffView.ts)
					? this._effectiveResourceValues(key).some(effective => effective === true)
					: paradisToggleChecked(this.configurationService.getValue(key), spec.inverted === true);
				toggle.enabled = this._isRegistered(key);
			};
			sync();
			this._refreshers.push(sync);
			this._register(toggle.onDidChange(checked => void this._write(key, paradisToggleValue(checked, spec.inverted === true))));
			return;
		}

		if (spec.valueType === 'stringList') {
			// 文字列の配列（パスの一覧など）は、カンマ区切りの 1 行で見せて書く
			const field = this._register(new ParadisInputField(row, { ariaLabel: spec.label, placeholder: spec.placeholder, small: true }));
			field.element.classList.add('psd-input');
			const sync = () => {
				const current = this.configurationService.getValue<unknown>(key);
				field.value = Array.isArray(current) ? current.join(', ') : '';
				field.enabled = this._isRegistered(key);
			};
			sync();
			this._refreshers.push(sync);
			this._register(dom.addDisposableListener(field.inputElement, 'change', () => void this._write(key, field.value.split(',').map(item => item.trim()).filter(item => item.length > 0))));
			return;
		}

		if (typeof value === 'string' || value === undefined) {
			const field = this._register(new ParadisInputField(row, { ariaLabel: spec.label, placeholder: spec.placeholder, small: true }));
			field.element.classList.add('psd-input');
			const sync = () => {
				field.value = this.configurationService.getValue<string>(key) ?? '';
				field.enabled = this._isRegistered(key);
			};
			sync();
			this._refreshers.push(sync);
			// 入力途中で毎回書かない (設定ファイルが1文字ごとに書き変わるのを避ける)
			this._register(dom.addDisposableListener(field.inputElement, 'change', () => void this._write(key, field.value)));
			return;
		}

		// 配列・オブジェクト設定 (エージェント定義・プリセット等) はここでは編集させず、
		// 標準の設定エディタへ送る
		const button = this._register(new ParadisButton(row, { kind: 'secondary', label: STR_OPEN_SETTINGS_EDITOR }));
		this._register(button.onDidClick(() => {
			this.host.close();
			void this.commandService.executeCommand('workbench.action.openSettings', `@id:${key}`);
		}));
	}

	/** オン/オフの設定をチェックの並びで出す。 */
	private _buildChecks(main: HTMLElement, checks: readonly { readonly key: string; readonly label: string }[]): void {
		const list = dom.append(main, $('.psd-checks'));
		for (const check of checks) {
			const item = this._register(new ParadisCheck(list, { label: check.label, checked: false }));
			item.labelElement.title = check.key;
			const sync = () => {
				item.checked = this.configurationService.getValue<boolean>(check.key) === true;
				item.enabled = this._isRegistered(check.key);
			};
			sync();
			this._refreshers.push(sync);
			this._register(item.onDidChange(checked => void this._write(check.key, checked)));
		}
	}

	/** オン/オフの設定がオフの間だけ、行の中に警告を出す。 */
	private _buildOffWarning(main: HTMLElement, key: string, text: string): void {
		const warning = dom.append(main, $('.psd-row-warning'));
		warning.setAttribute('role', 'status');
		warning.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`));
		dom.append(warning, $('span')).textContent = text;
		const sync = () => warning.classList.toggle('hidden', this.configurationService.getValue(key) !== false);
		sync();
		this._refreshers.push(sync);
	}

	/**
	 * 再起動しないと効かない切り替え（ウィンドウの透過）をしたままの間だけ、行の下に案内と「再起動して反映」を出す。
	 * 透過はウィンドウを作るときにしか決まらないので、いまのウィンドウが透過で作られたかと設定を比べる。
	 */
	private _buildRestartNotice(main: HTMLElement, text: string): void {
		const notice = dom.append(main, $('.psd-row-restart'));
		notice.setAttribute('role', 'status');
		notice.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.info)}`));
		dom.append(notice, $('span.psd-row-restart-text')).textContent = text;
		// allow-any-unicode-next-line
		const button = this._register(new ParadisButton(notice, { kind: 'primary', small: true, label: localize('paradis.settings.restartToApply', "再起動して反映") }));
		this._register(button.onDidClick(() => { void this.nativeHostService.relaunch(); }));
		const sync = () => notice.classList.toggle('hidden', !paradisTransparencyRestartPending(
			this.configurationService.getValue<boolean>(PARADIS_TRANSPARENCY_ENABLED_KEY),
			paradisCanUseWindowTransparency(this.configurationService),
			this.environmentService.window.paradisTransparentWindow === true,
		));
		sync();
		this._refreshers.push(sync);
	}

	/** resource スコープの設定がワークスペースやフォルダの設定で上書きされている間だけ、説明に出す。 */
	private _buildOverrideNote(main: HTMLElement, key: string): void {
		const note = dom.append(main, $('.psd-row-desc'));
		note.textContent = STR_OVERRIDDEN_BY_WORKSPACE;
		const sync = () => note.classList.toggle('hidden', !this._isOverriddenByWorkspace(key));
		sync();
		this._refreshers.push(sync);
	}

	/** フォルダごとに実際に効いている値。フォルダが無ければ、フォルダを指定しないときの値。 */
	private _effectiveResourceValues(key: string): unknown[] {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			return [this.configurationService.inspect(key).value];
		}
		return folders.map(folder => this.configurationService.inspect(key, { resource: folder.uri }).value);
	}

	/** ワークスペースかいずれかのフォルダの設定に値があり、ユーザー設定より優先されているか。 */
	private _isOverriddenByWorkspace(key: string): boolean {
		const overridden = (inspected: { readonly workspaceValue?: unknown; readonly workspaceFolderValue?: unknown }) =>
			inspected.workspaceValue !== undefined || inspected.workspaceFolderValue !== undefined;
		return overridden(this.configurationService.inspect(key))
			|| this.workspaceContextService.getWorkspace().folders.some(folder => overridden(this.configurationService.inspect(key, { resource: folder.uri })));
	}

	/**
	 * 設定が登録済みか。拡張機能の設定 (git.*) は拡張機能の一覧を読み終えるまで登録されず、
	 * その間に書くと設定の書き込みが「登録されていない設定」として失敗する。
	 */
	private _isRegistered(key: string): boolean {
		return Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[key] !== undefined;
	}

	private async _write(key: string, value: unknown): Promise<void> {
		if (!this._isRegistered(key)) {
			return;
		}
		// スコープは設定スキーマ側の宣言 (APPLICATION/MACHINE/WINDOW) に任せる。
		// USER を明示すると WINDOW スコープの設定が意図しない側へ書かれる
		await this.configurationService.updateValue(key, value, ConfigurationTarget.USER);
	}

	private _navigateTo(sectionId: string): void {
		this._activateNavItem(sectionId);
		// 押した節へ着くまでの途中の節で選択が揺れないよう、スクロールが止まるまで追従を止める
		this._scrollSpy.suppress(sectionId);
		this._sections.get(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	private _activateNavItem(sectionId: string): void {
		this._activeSectionId = sectionId;
		for (const [id, entry] of this._navItems) {
			entry.setActive(id === sectionId);
		}
	}

	/** 検索語で行を絞り、ヒットが 0 のセクションは丸ごと隠す。 */
	private _applySearchFilter(): void {
		const query = this._searchInput.value.trim().toLowerCase();
		const hitsPerSection = new Map<string, number>();

		for (const row of this._rows) {
			const hit = query.length === 0 || row.searchText.includes(query);
			row.el.classList.toggle('hidden', !hit);
			if (hit) {
				hitsPerSection.set(row.spec.sectionId, (hitsPerSection.get(row.spec.sectionId) ?? 0) + 1);
			}
		}

		// 小見出しは、その下の行が 1 つでも見えているときだけ出す
		const visibleGroups = new Set<HTMLElement>();
		for (const row of this._rows) {
			if (row.groupHead && !row.el.classList.contains('hidden')) {
				visibleGroups.add(row.groupHead);
			}
		}
		for (const row of this._rows) {
			row.groupHead?.classList.toggle('hidden', !visibleGroups.has(row.groupHead));
		}

		let totalHits = 0;
		for (const spec of SECTIONS) {
			const hits = hitsPerSection.get(spec.id) ?? 0;
			totalHits += hits;
			this._sections.get(spec.id)?.classList.toggle('hidden', hits === 0);
			const nav = this._navItems.get(spec.id);
			if (nav) {
				nav.item.classList.toggle('hidden', query.length > 0 && hits === 0);
				nav.chip.textContent = query.length > 0 && hits > 0 ? String(hits) : '';
			}
		}

		const visibleCaptions = new Set<HTMLElement>();
		for (const [sectionId, caption] of this._navCaptions) {
			if (!this._navItems.get(sectionId)?.item.classList.contains('hidden')) {
				visibleCaptions.add(caption);
			}
		}
		for (const caption of this._navCaptions.values()) {
			caption.classList.toggle('hidden', !visibleCaptions.has(caption));
		}

		this._searchEmptyEl.classList.toggle('hidden', totalHits > 0);
		// 0 件は上の文言（role="status"）が読まれるので、件数は 1 件以上のときだけ読む
		this._searchHits = totalHits;
		if (query.length > 0 && totalHits > 0) {
			this._searchStatus.schedule();
		} else {
			this._searchStatus.cancel();
		}
	}

	private _announceSearchHits(): void {
		status(localize('paradis.settings.searchHits', "{0} 件の設定が見つかりました", this._searchHits));
	}
}
