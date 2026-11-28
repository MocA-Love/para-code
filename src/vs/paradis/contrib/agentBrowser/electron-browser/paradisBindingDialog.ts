/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ブラウザページ⇔ターミナルペイン紐付けのバインディングダイアログ（モーダル）。
// upstreamの Dialog ウィジェットには依存せず、workbenchコンテナへ自前のbackdrop+モーダルDOMを
// 重ねる方式。レイアウトは Settings Editor 型（幅880px・左ナビ + コンテンツ）で、
// 色はハードコードせず --vscode-* テーマトークンを使う。
// また、ペイン行の hover/focus を paradisPaneIndicator.ts のレジストリへ通知することで、
// 背面の対応ターミナル（グリッドセル/エディタタブ）を枠グローで強調する。

import './media/paradisBindingDialog.css';
import * as dom from '../../../../base/browser/dom.js';
import { status as ariaStatus } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { BugIndicatingError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IBrowserViewModel } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { appendParadisAgentLogoSvg } from '../../limitsMonitor/electron-browser/paradisLimitsLogos.js';
import { IParadisBrowserExtensionsService } from '../../browserExtensions/electron-browser/paradisBrowserExtensionsService.js';
import { IParadisMobileAttachment, IParadisMobileDevice, paradisMobileAttachmentIsFor } from '../../simulator/common/paradisMobileCanvas.js';
import { PARADIS_MOBILE_MAX_DEVICES_PER_PANE } from '../../simulator/common/paradisMobileAttachmentBook.js';
import { IParadisMobileCanvasModel } from '../../simulator/electron-browser/paradisMobileCanvasModel.js';
import { IParadisTerminalScopeService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { setParadisHoveredPaneInstanceId } from '../browser/paradisPaneIndicator.js';
import { IParadisMcpCliConfigStatus, IParadisMcpConfigStatus, IParadisMcpSetupResult, ParadisMcpCli } from '../common/paradisAgentBrowser.js';
import { PARADIS_USER_SHARED_PAGE_LIMIT, paradisIsSharedPageLimitError } from '../common/paradisAgentBrowserTabs.js';
import { IParadisAgentBrowserTabsService } from './paradisAgentBrowserTabsService.js';
import { IParadisAgentBrowserBindingModel, IParadisPaneDescriptor } from './paradisAgentBrowserBindingModel.js';
import { ParadisBindingDialogPaneListResources, ParadisBindingDialogTab, ParadisBindingDialogTabController } from './paradisBindingDialogResources.js';
import { paradisGetBindingErrorMessage, paradisGetPaneBindingAction, paradisRunDialogBind } from './paradisDialogPageResolver.js';
import { getParadisClaudeSetupSnippet, getParadisCodexSetupSnippet } from './paradisMcpSnippets.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { paradisModalClasses, ParadisModalSize, renderParadisModalHead } from '../../../browser/paradisModal.js';
import { paradisButtonClasses } from '../../../browser/paradisButton.js';
import { paradisCountLabel } from '../../../browser/paradisBadges.js';
import { ParadisModalFocus } from '../../paradisSettings/browser/paradisModalFocus.js';

const $ = dom.$;

// --- UI文字列（日本語。hygieneのunicodeチェック対策として1行ずつマーカーを付ける） ---
// allow-any-unicode-next-line
const STR_DIALOG_TITLE = localize('paradis.bindingDialog.title', "ブラウザページをエージェントと共有");
// allow-any-unicode-next-line
const STR_DIALOG_TITLE_DEVICES = localize('paradis.bindingDialog.titleDevices', "モバイル端末をエージェントと共有");
// allow-any-unicode-next-line
const STR_CLOSE_ARIA = localize('paradis.bindingDialog.closeAria', "閉じる");
// allow-any-unicode-next-line
const STR_COPY_ARIA = localize('paradis.bindingDialog.copyAria', "コマンドをコピー");
// allow-any-unicode-next-line
const STR_COPIED = localize('paradis.bindingDialog.copied', "コピーしました");
// allow-any-unicode-next-line
const STR_TAB_PANES = localize('paradis.bindingDialog.tabPanes', "ターミナルペイン");
// allow-any-unicode-next-line
const STR_TAB_MCP = localize('paradis.bindingDialog.tabMcp', "MCP接続設定");
// allow-any-unicode-next-line
const STR_TAB_MCP_WARN_ARIA = localize('paradis.bindingDialog.tabMcpWarnAria', "要対応の設定があります");
// allow-any-unicode-next-line
const STR_PAGE_PILL_SHARED = localize('paradis.bindingDialog.pagePillShared', "共有中");
// allow-any-unicode-next-line
const STR_PAGE_PILL_UNSHARED = localize('paradis.bindingDialog.pagePillUnshared', "未共有");
// allow-any-unicode-next-line
const STR_PAGE_PILL_AGENT_TAB = localize('paradis.bindingDialog.pagePillAgentTab', "エージェントのタブ");
// allow-any-unicode-next-line
const STR_SUB_AGENT_TAB_HERE = localize('paradis.bindingDialog.subAgentTabHere', "このペインのエージェントが開いたタブ（tab_id で使用中）");
// allow-any-unicode-next-line
const strSubAgentTabs = (sub: string, count: number) => localize('paradis.bindingDialog.subAgentTabs', "{0} · エージェントのタブ {1} 枚", sub, count);
// allow-any-unicode-next-line
const STR_SEARCH_PLACEHOLDER = localize('paradis.bindingDialog.searchPlaceholder', "ペインを検索…");
// allow-any-unicode-next-line
const STR_NO_PANES = localize('paradis.bindingDialog.noPanes', "共有できるターミナルペインがありません。新しいターミナルでエージェントCLIを起動してください。");
// allow-any-unicode-next-line
const STR_SCOPE_NOTE = localize('paradis.bindingDialog.scopeNote', "別のスペースにあるペインはここには表示されません（スペースを跨ぐ共有は未対応）");
// allow-any-unicode-next-line
const strSubBoundHere = (since: string) => localize('paradis.bindingDialog.subBoundHere', "このページを共有中 · {0}から", since);
// allow-any-unicode-next-line
const strSubSharedOtherOne = (title: string) => localize('paradis.bindingDialog.subSharedOtherOne', "ほかに 1 ページを共有中: {0}", title);
// allow-any-unicode-next-line
const strSubSharedOtherMany = (count: number, title: string) => localize('paradis.bindingDialog.subSharedOtherMany', "ほかに {0} ページを共有中: {1} ほか", count, title);
// allow-any-unicode-next-line
const strSubAlsoSharedOther = (sub: string, count: number) => localize('paradis.bindingDialog.subAlsoSharedOther', "{0} · ほかに {1} ページを共有中", sub, count);
// allow-any-unicode-next-line
const strSharedPageLimit = (limit: number) => localize('paradis.bindingDialog.sharedPageLimit', "1 つのペインへ共有できるページは {0} ページまでです。使わないページの共有を外してから共有してください。", limit);
// allow-any-unicode-next-line
const STR_SUB_READY = localize('paradis.bindingDialog.subReady', "接続済み・空き");
// allow-any-unicode-next-line
const STR_SUB_NEEDS_MCP = localize('paradis.bindingDialog.subNeedsMcp', "MCP未接続 — 共有は可能。接続はMCP接続設定タブから");
/** ペインの行の補足（MCP 未接続）。理由と行き先は一覧の下に 1 回だけ出す（Q537 の 7 章、案 B）。 */
// allow-any-unicode-next-line
const STR_SUB_NEEDS_MCP_SHORT = localize('paradis.bindingDialog.subNeedsMcpShort', "MCP 未接続");
// allow-any-unicode-next-line
const strMcpNote = (count: number) => localize('paradis.bindingDialog.mcpNote', "MCP 未接続のペインが {0} 個あります。共有はできます。", count);
// allow-any-unicode-next-line
const STR_MCP_NOTE_LINK = localize('paradis.bindingDialog.mcpNoteLink', "MCP接続設定を開く");
// allow-any-unicode-next-line
const STR_EXTENSIONS_CHECKING = localize('paradis.bindingDialog.extensionsChecking', "このタブに拡張機能が入っているか確かめています…");
// allow-any-unicode-next-line
const STR_FOOTER_HINT = localize('paradis.bindingDialog.footerHint', "エージェントは共有したページだけを読み取り・操作できます");
// allow-any-unicode-next-line
const STR_BTN_CLOSE = localize('paradis.bindingDialog.btnClose', "閉じる");
// allow-any-unicode-next-line
const strBindFailed = (detail: string) => localize('paradis.bindingDialog.bindFailed', "共有に失敗しました: {0}", detail);
// allow-any-unicode-next-line
const STR_META_SCOPE_PENDING = localize('paradis.bindingDialog.metaScopePending', "スペース情報の同期中です。しばらくしてから再試行してください。");
// allow-any-unicode-next-line
const STR_META_SCOPE_MISMATCH = localize('paradis.bindingDialog.metaScopeMismatch', "このページとは別のスペースにあるため共有できません。");
// allow-any-unicode-next-line
const strMinutesAgo = (minutes: number) => localize('paradis.bindingDialog.minutesAgo', "{0}分前", minutes);
// allow-any-unicode-next-line
const strHoursAgo = (hours: number) => localize('paradis.bindingDialog.hoursAgo', "{0}時間前", hours);
// allow-any-unicode-next-line
const strDaysAgo = (days: number) => localize('paradis.bindingDialog.daysAgo', "{0}日前", days);
// allow-any-unicode-next-line
const STR_JUST_NOW = localize('paradis.bindingDialog.justNow', "たった今");

// --- MCP接続設定タブ ---
// allow-any-unicode-next-line
const STR_MCP_PILL_CONFIGURED = localize('paradis.bindingDialog.mcpPillConfigured', "設定済み");
// allow-any-unicode-next-line
const STR_MCP_PILL_UNCONFIGURED = localize('paradis.bindingDialog.mcpPillUnconfigured', "未設定");
// allow-any-unicode-next-line
const STR_MCP_PILL_NEEDS_FIX = localize('paradis.bindingDialog.mcpPillNeedsFix', "要修正");
// allow-any-unicode-next-line
const STR_MCP_PILL_FAILED = localize('paradis.bindingDialog.mcpPillFailed', "判定できません");
// allow-any-unicode-next-line
const STR_MCP_PILL_LOADING = localize('paradis.bindingDialog.mcpPillLoading', "確認中");
// allow-any-unicode-next-line
const STR_BTN_AUTO_SETUP = localize('paradis.bindingDialog.btnAutoSetup', "自動セットアップ");
// allow-any-unicode-next-line
const STR_BTN_FIX = localize('paradis.bindingDialog.btnFix', "ワンクリックで修正");
// allow-any-unicode-next-line
const STR_BTN_REAPPLY = localize('paradis.bindingDialog.btnReapply', "設定を入れ直す");
// allow-any-unicode-next-line
const STR_SETUP_RUNNING = localize('paradis.bindingDialog.setupRunning', "実行中…");
// allow-any-unicode-next-line
const strMcpDetailConfigured = (path: string) => localize('paradis.bindingDialog.mcpDetailConfigured', "{0} に para-browser を検出しました。ターミナルごとに中継役のプロセスを立てる旧方式のままなら、下のボタンで Para Code へ直接つなぐ方式へ入れ直せます。", path);
// allow-any-unicode-next-line
const strMcpDetailUnconfigured = (path: string) => localize('paradis.bindingDialog.mcpDetailUnconfigured', "para-browser（MCPサーバー）が未登録です。自動セットアップで {0} に追加します。", path);
// allow-any-unicode-next-line
const strMcpDetailNeedsFix = (port: number) => localize('paradis.bindingDialog.mcpDetailNeedsFix', "古いポート（127.0.0.1:{0}）を固定参照している設定があります。今のエンドポイントには繋がりません。ワンクリックで今の番号へ書き換えます。", port);
// allow-any-unicode-next-line
const strMcpDetailManualOnly = (path: string) => localize('paradis.bindingDialog.mcpDetailManualOnly', "para-browser（MCPサーバー）が未登録です。{0} に既存のMCP設定があるため自動セットアップは行えません。下の「手動でセットアップする」からコマンドをコピーして追加してください。", path);
// allow-any-unicode-next-line
const STR_MCP_DETAIL_FAILED = localize('paradis.bindingDialog.mcpDetailFailed', "設定ファイルを読み取れませんでした。下の「手動でセットアップする」を参照してください。");
// allow-any-unicode-next-line
const STR_MCP_DETAIL_LOADING = localize('paradis.bindingDialog.mcpDetailLoading', "設定を確認しています…");
// allow-any-unicode-next-line
const STR_MANUAL_SUMMARY = localize('paradis.bindingDialog.manualSummary', "手動でセットアップする（コマンドを表示）");
// allow-any-unicode-next-line
const STR_SETUP_CLAUDE_LABEL = localize('paradis.bindingDialog.setupClaudeLabel', "Claude Code（初回のみ）");
// allow-any-unicode-next-line
const STR_SETUP_CODEX_LABEL = localize('paradis.bindingDialog.setupCodexLabel', "~/.codex/config.toml に追記");
// allow-any-unicode-next-line
const STR_SETUP_ANTIGRAVITY_UNAVAILABLE = localize('paradis.bindingDialog.setupAntigravityUnavailable', "Antigravity CLI の設定のフォルダ（~/.gemini/config）が見つかりませんでした。agy を一度起動してから、もう一度押してください。");
// allow-any-unicode-next-line
const STR_MCP_DETAIL_NEEDS_FIX_ANTIGRAVITY = localize('paradis.bindingDialog.mcpDetailNeedsFixAntigravity', "para-browser が、Antigravity CLI では動かない形か、別の場所の Para Code を指す形で登録されています。ワンクリックで、この Para Code を経由してつなぐ形へ書き換えます。");
// allow-any-unicode-next-line
const strMcpDetailConfiguredAntigravity = (path: string) => localize('paradis.bindingDialog.mcpDetailConfiguredAntigravity', "{0} に para-browser を検出しました。", path);
// allow-any-unicode-next-line
const strMcpDetailManualOnlyAntigravity = (path: string) => localize('paradis.bindingDialog.mcpDetailManualOnlyAntigravity', "{0} を JSON として読めないため、自動セットアップは行えません。ファイルの書き方を直してから、このダイアログを開き直してください。", path);
// allow-any-unicode-next-line
const STR_SETUP_CLAUDE_UNAVAILABLE = localize('paradis.bindingDialog.setupClaudeUnavailable', "claude CLI が PATH 上に見つかりませんでした。下のコマンドをターミナルにコピーして手動で登録してください。");
// allow-any-unicode-next-line
const strSetupChannelError = (detail: string) => localize('paradis.bindingDialog.setupChannelError', "実行に失敗しました: {0}", detail);
// allow-any-unicode-next-line
const strSetupCodexTarget = (path: string) => localize('paradis.bindingDialog.setupCodexTarget', "設定ファイル: {0}", path);
// allow-any-unicode-next-line
const strSetupServerSuccess = (server: string) => localize('paradis.bindingDialog.setupServerSuccess', "{0} を登録しました", server);
// allow-any-unicode-next-line
const strSetupServerAlready = (server: string) => localize('paradis.bindingDialog.setupServerAlready', "{0} は既に設定済みです", server);
// allow-any-unicode-next-line
const strSetupServerError = (server: string, detail: string) => localize('paradis.bindingDialog.setupServerError', "{0} の登録に失敗しました: {1}", server, detail);

/** エージェントCLIのユーザー向け表示名（製品名のため非localize）。 */
const CLI_DISPLAY_NAME: Readonly<Record<ParadisMcpCli, string>> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity CLI' };
/** 設定ファイルの表示用フレンドリーパス（未設定時は絶対パスが取れないため既定パスを出す）。 */
const CLI_CONFIG_PATH: Readonly<Record<ParadisMcpCli, string>> = { claude: '~/.claude.json', codex: '~/.codex/config.toml', antigravity: '~/.gemini/config/mcp_config.json' };

// allow-any-unicode-next-line
const STR_TAB_DEVICES = localize('paradis.bindingDialog.tabDevices', "モバイル端末");
// allow-any-unicode-next-line
const STR_DEVICES_EMPTY = localize('paradis.bindingDialog.devicesEmpty', "使えるiOSシミュレータ／Androidエミュレータが見つかりませんでした。iOSにはXcode、Androidには Android SDK（emulator・adb にPATHが通っていること）が必要です。");
// allow-any-unicode-next-line
const STR_DEVICES_LOADING = localize('paradis.bindingDialog.devicesLoading', "端末を探しています…");
// allow-any-unicode-next-line
const STR_DEVICE_RUNNING = localize('paradis.bindingDialog.deviceRunning', "起動中");
// allow-any-unicode-next-line
const STR_DEVICE_STOPPED = localize('paradis.bindingDialog.deviceStopped', "停止中");
// allow-any-unicode-next-line
const STR_BTN_ATTACH = localize('paradis.bindingDialog.btnAttach', "アタッチ");
// allow-any-unicode-next-line
const STR_BTN_DETACH = localize('paradis.bindingDialog.btnDetach', "解除");
// allow-any-unicode-next-line
const STR_DEVICE_UNATTACHED = localize('paradis.bindingDialog.deviceUnattached', "未アタッチ");
// allow-any-unicode-next-line
const strDeviceAttachedTo = (panes: string) => localize('paradis.bindingDialog.deviceAttachedTo', "アタッチ中 · {0}", panes);
// allow-any-unicode-next-line
const strPaneHoldsOtherDevices = (count: number, devices: string) => localize('paradis.bindingDialog.paneHoldsOtherDevices', "ほかに {0} 台をアタッチ中（{1}）— 渡すと足されます", count, devices);
// allow-any-unicode-next-line
const strPaneAlsoHolds = (count: number) => localize('paradis.bindingDialog.paneAlsoHolds', "ほかに {0} 台をアタッチ中", count);
// allow-any-unicode-next-line
const strPaneDefaultDevice = (count: number) => localize('paradis.bindingDialog.paneDefaultDevice', "エージェントが端末を指定しないときに使う端末 · ほかに {0} 台をアタッチ中", count);
// allow-any-unicode-next-line
const strPaneDevicesFull = (max: number) => localize('paradis.bindingDialog.paneDevicesFull', "上限の {0} 台をアタッチ中 — 先にどれかを解除してください", max);
// allow-any-unicode-next-line
const STR_BTN_CHOOSE_PANES = localize('paradis.bindingDialog.btnChoosePanes', "ペインを選ぶ");
// allow-any-unicode-next-line
const STR_BTN_CLOSE_PANES = localize('paradis.bindingDialog.btnClosePanes', "閉じる");
// allow-any-unicode-next-line
const STR_BTN_OPEN_SIMULATOR = localize('paradis.bindingDialog.btnOpenSimulator', "画面を開く");
// allow-any-unicode-next-line
const strDevicesPickPane = (max: number) => localize('paradis.bindingDialog.devicesPickPane2', "この端末を渡すターミナルペインを選んでください（同じ端末を複数のペインへ同時に渡せます。1 つのペインに {0} 台まで）", max);
// allow-any-unicode-next-line
const STR_DEVICES_NO_PANE = localize('paradis.bindingDialog.devicesNoPane', "アタッチできるターミナルペインがありません。新しいターミナルでエージェントCLIを起動してください。");
// allow-any-unicode-next-line
const STR_DEVICES_FOOTER_HINT = localize('paradis.bindingDialog.devicesFooterHint2', "エージェントは、そのペインにアタッチした端末だけを操作できます");
// allow-any-unicode-next-line
const strAttachFailed = (detail: string) => localize('paradis.bindingDialog.attachFailed', "アタッチに失敗しました: {0}", detail);

// --- 左ナビ / ステータスヘッダー（Settings Editor 型レイアウト） ---
// allow-any-unicode-next-line
const STR_NAV_CAP_PAGES = localize('paradis.bindingDialog.navCapPages', "ページ");
// allow-any-unicode-next-line
const STR_NAV_CAP_LINKS = localize('paradis.bindingDialog.navCapLinks', "連携設定");
// allow-any-unicode-next-line
const strSummaryShared = (n: number) => localize('paradis.bindingDialog.summaryShared', "共有中 {0} ペイン", n);
// allow-any-unicode-next-line
const STR_SUMMARY_UNSHARED = localize('paradis.bindingDialog.summaryUnshared', "未共有");
// allow-any-unicode-next-line
const strSummaryMcpFix = (n: number) => localize('paradis.bindingDialog.summaryMcpFix', "MCP 要修正 {0} 件", n);
// allow-any-unicode-next-line
const STR_SUMMARY_MCP_OK = localize('paradis.bindingDialog.summaryMcpOk', "MCP 設定済み");
// allow-any-unicode-next-line
const STR_SUMMARY_MCP_LOADING = localize('paradis.bindingDialog.summaryMcpLoading', "MCP 確認中");
// allow-any-unicode-next-line
const strNavBadgeShared = (n: number) => localize('paradis.bindingDialog.navBadgeShared', "共有中 {0}", n);
// allow-any-unicode-next-line
const strNavBadgeFix = (n: number) => localize('paradis.bindingDialog.navBadgeFix', "要修正 {0}", n);

/** 本文（タブで切り替わる所）の id。 */
const PANEL_ID = 'paradis-binding-dialog-panel';

/** 連携設定のタブの id。 */
function navTabId(tab: ParadisBindingDialogTab): string {
	return `paradis-binding-dialog-tab-${tab}`;
}

/** CLIごとの「自動セットアップ / 修正」実行状態。 */
interface IParadisSetupState {
	readonly busy: boolean;
	readonly result?: IParadisMcpSetupResult;
	/** IPC呼び出し自体が失敗したときのメッセージ（shared process未起動等）。 */
	readonly error?: string;
}

export interface IParadisBindingDialogOptions {
	/**
	 * 呼び出し元ペインの識別に使われていたが、行内アクションUIでは選択の概念がないため
	 * 現在は未使用。API互換のためフィールドは維持する。
	 */
	readonly selectInstanceId?: number;
	/** モバイル端末のタブで、この端末の渡し先ペインの一覧を開いた状態で出す。 */
	readonly focusDeviceId?: string;
	/**
	 * その端末の画面をエディタのタブに開けるなら、開く関数を返す（新しい仕組みのシミュレータ。
	 * simulator/electron-browser/paradisSimulator.contribution.ts）。開けなければ undefined。
	 */
	readonly deviceScreenOpener?: (deviceId: string) => (() => void) | undefined;
}

/**
 * バインディングダイアログ本体。1回のopenごとに生成し、閉じるとdisposeされる。
 */
export class ParadisBindingDialog extends Disposable {

	private readonly _backdrop: HTMLElement;
	private readonly _pageBar: HTMLElement;
	private readonly _nav: HTMLElement;
	private readonly _body: HTMLElement;
	private readonly _footer: HTMLElement;
	private readonly _headerPills: HTMLElement;
	private readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _paneListResources = this._register(new ParadisBindingDialogPaneListResources());
	private readonly _tabController: ParadisBindingDialogTabController;
	/** いま描いている連携設定のタブ（並び順のまま）。 */
	private readonly _navTabs = new Map<ParadisBindingDialogTab, HTMLElement>();

	private _filterText = '';
	/** いまの検索欄（描き直しの前に、キャレットの位置を読むのに使う）。 */
	private _searchInput: HTMLInputElement | undefined;
	/** 検索欄で日本語の変換中か。変換中に検索欄を作り直すと未確定の文字が消えるので、描き直しを確定まで待つ。 */
	private _composing = false;
	/** 変換中に描き直しを待たせたか。 */
	private _renderDeferred = false;
	/** MCP タブの「手動でセットアップする」を開いているか（描き直しても開いたままにする）。 */
	private _manualOpen = false;
	private _bindError: string | undefined;
	private _mcpStatus: IParadisMcpConfigStatus | undefined;
	private readonly _setupStates = new Map<ParadisMcpCli, IParadisSetupState>();
	/** 「アタッチ」を押して渡し先ペインの一覧を開いている端末（開いていなければ undefined）。 */
	private _attachTargetDeviceId: string | undefined;
	private readonly _deviceScreenOpener: ((deviceId: string) => (() => void) | undefined) | undefined;

	/** 共有の確認に出す、拡張機能についての知らせ（無ければ undefined）。 */
	private _extensionWarning: string | undefined;
	/** 知らせの答えが返ったか（返るまで共有のスイッチを押せない）。 */
	private _extensionWarningResolved = false;
	private readonly _extensionWarningReady: Promise<void>;
	private readonly _onDidDispose = this._register(new Emitter<void>());
	/** 閉じた（破棄された）ことを、開いた側が参照を手放すために知らせる。 */
	readonly onDidDispose = this._onDidDispose.event;

	constructor(
		// モバイル端末のアタッチだけを目的に開く場合はページが無い（ブラウザページを1枚も
		// 開いていなくても端末タブへ入れるようにするため）。ページ起点のタブからは _page を使う。
		private readonly pageModel: IBrowserViewModel | undefined,
		// 呼び出し元ペインの識別に使われていたが、行内アクションUIでは選択の概念がないため未使用。
		// API互換のため引数は維持する。
		options: IParadisBindingDialogOptions | undefined,
		@IParadisAgentBrowserBindingModel private readonly bindingModel: IParadisAgentBrowserBindingModel,
		@ILayoutService layoutService: ILayoutService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IParadisMobileCanvasModel private readonly mobileCanvasModel: IParadisMobileCanvasModel,
		@IParadisTerminalScopeService private readonly terminalScopeService: IParadisTerminalScopeService,
		@IParadisAgentBrowserTabsService private readonly agentTabsService: IParadisAgentBrowserTabsService,
		@IParadisBrowserExtensionsService browserExtensionsService: IParadisBrowserExtensionsService,
	) {
		super();
		this._attachTargetDeviceId = options?.focusDeviceId;
		this._deviceScreenOpener = options?.deviceScreenOpener;

		// このページに、ページの中身を読み書きできる拡張機能が入っていれば共有の前に知らせる（D4）
		// 答えが返るまでは共有のスイッチを押せない（知らせを見ないまま共有させない）。問い合わせは 1 秒で
		// 諦め、確かめられなければ「確かめられなかった」と知らせる
		this._extensionWarningResolved = pageModel === undefined;
		this._extensionWarningReady = pageModel
			? browserExtensionsService.getShareWarning({ kind: 'view', viewId: pageModel.id }).then(warning => {
				this._extensionWarning = warning;
				this._extensionWarningResolved = true;
				if (!this._store.isDisposed) {
					this._render();
				}
			})
			: Promise.resolve();

		this._tabController = this._register(new ParadisBindingDialogTabController(
			() => this.mobileCanvasModel.beginPolling(),
			() => this._render(),
		));

		// `paradis-modal-backdrop` は、内蔵ブラウザのページがこのダイアログより前に出ないための共通の印（overlayManager.ts）
		this._backdrop = $('.paradis-binding-dialog-backdrop.paradis-modal-backdrop');
		const modal = $('.paradis-binding-dialog');
		modal.classList.add(...paradisModalClasses(ParadisModalSize.Medium));
		this._backdrop.appendChild(modal);

		modal.setAttribute('role', 'dialog');
		modal.setAttribute('aria-modal', 'true');

		// --- header（fork のモーダル共通の帯: タイトル、右に要約の印と閉じる） ---
		const head = renderParadisModalHead(modal, this.pageModel ? STR_DIALOG_TITLE : STR_DIALOG_TITLE_DEVICES);
		head.title.id = 'paradis-binding-dialog-title';
		modal.setAttribute('aria-labelledby', head.title.id);
		this._headerPills = dom.append(head.actions, $('.pbd-header-pills'));
		// アイコンは中の span に置く（ボタンの要素に codicon を付けると、キットのボタンの font-family が字形を消す）
		const closeBtn = dom.append(head.actions, $<HTMLButtonElement>('button.pbd-close'));
		closeBtn.classList.add(...paradisButtonClasses('icon'));
		closeBtn.type = 'button';
		closeBtn.setAttribute('aria-label', STR_CLOSE_ARIA);
		dom.append(closeBtn, $(ThemeIcon.asCSSSelector(Codicon.close)));
		this._register(dom.addDisposableListener(closeBtn, 'click', () => this.close()));

		// --- ページの行（「ターミナルペイン」の本文の先頭に置く） ---
		this._pageBar = $('.pbd-pagebar');

		// --- nav + body ---
		const navwrap = dom.append(modal, $('.pbd-navwrap'));
		this._nav = dom.append(navwrap, $('.pbd-nav'));
		this._body = dom.append(navwrap, $('.pbd-body'));
		this._body.id = PANEL_ID;

		// --- footer ---
		this._footer = dom.append(modal, $('.pbd-footer'));

		// --- behavior ---
		modal.tabIndex = -1;
		this._register(dom.addDisposableListener(this._backdrop, 'mousedown', e => {
			if (e.target === this._backdrop) {
				this.close();
			}
		}));

		this._register(this.bindingModel.onDidChange(() => this._render()));
		this._register(this.mobileCanvasModel.onDidChange(() => this._render()));
		if (this.pageModel) {
			this._register(this.pageModel.onDidChangeTitle(() => this._render()));
			this._register(this.pageModel.onDidChangeSharingState(() => this._render()));
		}

		// フォーカス・Esc・重なり順は fork のモーダルに共通の扱いに乗せる（描き直しで検索欄からフォーカスが外れても戻す。
		// Esc は描き直しで BODY に落ちたフォーカスからも受ける）。どのウィンドウのキーを受けるかは箱の入ったウィンドウで
		// 決まるので DOM に入れた後に、開く前のフォーカスを覚えるので modal.focus() より前に作る
		layoutService.activeContainer.appendChild(this._backdrop);
		this._register(new ParadisModalFocus({ backdrop: this._backdrop, modal, onEscape: () => this.close(), close: () => this.close() }));
		// ページ無しで開いた場合（モバイル端末アタッチ目的）は端末ビュー、
		// ページ起点のダイアログはターミナルペインビューを初期表示にする。
		this._tabController.initialize(this.pageModel !== undefined);
		modal.focus();
		void this.bindingModel.refresh();
		void this._loadMcpStatus();
	}

	close(): void {
		this.dispose();
	}

	override dispose(): void {
		// 背面ハイライトの後始末。_setHoveredPane は disposed ガードを持つため直接外す。
		setParadisHoveredPaneInstanceId(undefined);
		this._backdrop.ownerDocument.body.classList.remove('paradis-pvh-glow');
		this._backdrop.remove();
		this._onDidDispose.fire();
		super.dispose();
	}

	// --- rendering ------------------------------------------------------

	/** 「いま指しているペイン」を背面（グリッドセル/エディタターミナル）側へ通知する。 */
	private _setHoveredPane(instanceId: number | undefined): void {
		if (this._store.isDisposed) {
			return;
		}
		setParadisHoveredPaneInstanceId(instanceId);
		dom.getWindow(this._backdrop).document.body.classList.toggle('paradis-pvh-glow', instanceId !== undefined);
	}

	private get _activeTab(): ParadisBindingDialogTab { return this._tabController.activeTab; }

	/** ペイン行に hover/focus での背面ハイライト通知を張る（a11y: キーボードフォーカスでも効く）。 */
	private _wireRowHighlight(row: HTMLElement, instanceId: number): void {
		row.tabIndex = 0;
		row.dataset.instanceId = String(instanceId);
		this._paneListResources.add(dom.addDisposableListener(row, dom.EventType.MOUSE_ENTER, () => this._setHoveredPane(instanceId)));
		this._paneListResources.add(dom.addDisposableListener(row, dom.EventType.MOUSE_LEAVE, () => this._setHoveredPane(undefined)));
		this._paneListResources.add(dom.addDisposableListener(row, 'focusin', () => this._setHoveredPane(instanceId)));
		this._paneListResources.add(dom.addDisposableListener(row, 'focusout', () => this._setHoveredPane(undefined)));
	}

	/**
	 * ペイン一覧の再描画後に、ポインタが乗っている行を検出してホバー状態を復元する。
	 * 行はポーリング更新などで頻繁に作り直されるため、mouseenter を待たず同期する。
	 */
	private _reconcileHoverAfterRender(): void {
		// querySelector is required here to read live :hover pseudo-state; dom.ts h() only builds
		// elements, it has no equivalent for querying which one the pointer is currently over.
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		const hoveredRow = this._body.querySelector<HTMLElement>('.pbd-pane-row[data-instance-id]:hover');
		const raw = hoveredRow?.dataset.instanceId;
		const instanceId = raw !== undefined ? Number(raw) : Number.NaN;
		this._setHoveredPane(Number.isFinite(instanceId) ? instanceId : undefined);
	}

	/** 現在ページ（無い場合は全バインディング）の共有ペイン数。 */
	private _sharedPaneCount(): number {
		return this.pageModel
			? this.bindingModel.getBindingsForPage(this.pageModel.id).length
			: this.bindingModel.bindings.length;
	}

	/** MCP設定のうち「設定済み」でないCLI数。未取得（確認中）は undefined。 */
	private _mcpAttentionCount(): number | undefined {
		const status = this._mcpStatus;
		if (!status) {
			return undefined;
		}
		let count = 0;
		for (const cli of this._mcpCards()) {
			const cliStatus = status[cli];
			if (cliStatus === undefined || cliStatus.failed || cliStatus.state !== 'configured') {
				count++;
			}
		}
		return count;
	}

	/**
	 * 左ナビ「ページ」に出す共有ページの一覧。現在ページが未共有でも先頭に出す（状態: 未共有）。
	 * ダイアログは1つのページを主語にするため、他ページの項目は状態表示のみ（クリック不可）。
	 */
	private _sharedPages(): { readonly pageId: string; readonly title: string; readonly url: string; readonly paneCount: number }[] {
		const byPage = new Map<string, { title: string; url: string; paneCount: number }>();
		for (const binding of this.bindingModel.bindings) {
			const entry = byPage.get(binding.pageId);
			if (entry) {
				entry.paneCount++;
				continue;
			}
			byPage.set(binding.pageId, { title: binding.pageInfo.title, url: binding.pageInfo.url, paneCount: 1 });
		}
		const result = [...byPage.entries()].map(([pageId, value]) => ({ pageId, ...value }));
		if (this.pageModel && !byPage.has(this.pageModel.id)) {
			result.unshift({ pageId: this.pageModel.id, title: this.pageModel.title, url: this.pageModel.url, paneCount: 0 });
		}
		return result;
	}

	private _render(): void {
		if (this._store.isDisposed) {
			return;
		}
		if (this._composing) {
			this._renderDeferred = true;
			return;
		}
		this._renderDeferred = false;
		// 検索欄にフォーカスがあれば、作り直した検索欄へキャレットの位置ごと戻す
		const previousSearch = this._searchInput;
		const searchSelection = previousSearch?.isConnected && previousSearch.ownerDocument.activeElement === previousSearch
			? { start: previousSearch.selectionStart, end: previousSearch.selectionEnd, direction: previousSearch.selectionDirection ?? undefined }
			: undefined;
		this._searchInput = undefined;
		// 連携設定のタブにフォーカスがあれば、作り直した同じタブへ戻す（描き直しでフォーカスが箱へ落ちないように）
		const activeElement = this._nav.ownerDocument.activeElement;
		const focusedTab = dom.isHTMLElement(activeElement) && this._nav.contains(activeElement) ? activeElement.dataset.paradisTab : undefined;
		this._paneListResources.beginRender();
		this._renderDisposables.clear();

		this._renderHeaderPills();
		this._renderNav();
		// 共有先のページを表す帯は「ターミナルペイン」ビューの文脈でしか意味を持たない。
		// モバイル端末/MCPビューは端末や設定が主語なので、出したままだと無関係な情報になる。
		if (this._activeTab === 'panes') {
			this._renderPageBar();
		}
		dom.clearNode(this._body);
		this._body.removeAttribute('aria-busy');
		if (this._activeTab === 'panes') {
			this._renderPanesTab();
		} else if (this._activeTab === 'devices') {
			this._renderDevicesTab();
		} else {
			this._renderMcpTab();
		}
		this._reconcileHoverAfterRender();
		this._renderFooter();
		const search = this._searchInput as HTMLInputElement | undefined;
		if (searchSelection && search) {
			search.focus();
			search.setSelectionRange(searchSelection.start, searchSelection.end, searchSelection.direction);
		}
		if (focusedTab !== undefined) {
			this._navTabs.get(focusedTab as ParadisBindingDialogTab)?.focus();
		}
	}

	private _renderHeaderPills(): void {
		dom.clearNode(this._headerPills);
		const sharedCount = this._sharedPaneCount();
		const pagesPill = dom.append(this._headerPills, $(`.pbd-pill.${sharedCount > 0 ? 'green' : 'gray'}`));
		dom.append(pagesPill, $(`.pbd-dot.${sharedCount > 0 ? 'green' : 'gray'}`));
		dom.append(pagesPill, $('span')).textContent = sharedCount > 0 ? strSummaryShared(sharedCount) : STR_SUMMARY_UNSHARED;

		const fixCount = this._mcpAttentionCount();
		const mcpPillClass = fixCount === undefined ? 'gray' : fixCount > 0 ? 'amber' : 'green';
		const mcpPill = dom.append(this._headerPills, $(`.pbd-pill.${mcpPillClass}`));
		dom.append(mcpPill, $(`.pbd-dot.${mcpPillClass}`));
		dom.append(mcpPill, $('span')).textContent =
			fixCount === undefined ? STR_SUMMARY_MCP_LOADING
				: fixCount > 0 ? strSummaryMcpFix(fixCount)
					: STR_SUMMARY_MCP_OK;
	}

	private _renderNav(): void {
		dom.clearNode(this._nav);
		this._navTabs.clear();

		// --- ページ ---
		const pages = this._sharedPages();
		if (pages.length > 0) {
			dom.append(this._nav, $('.pbd-nav-cap')).textContent = STR_NAV_CAP_PAGES;
			for (const page of pages) {
				const isCurrent = this.pageModel !== undefined && page.pageId === this.pageModel.id;
				const item = dom.append(this._nav, $('.pbd-nav-item.paradis-focus-ring-inset'));
				if (!isCurrent) {
					item.classList.add('static');
				} else if (this._activeTab === 'panes') {
					item.classList.add('active');
				}
				dom.append(item, $(`.pbd-dot.${page.paneCount > 0 ? 'green' : 'gray'}`));
				const label = dom.append(item, $('span.pbd-nav-label'));
				label.textContent = page.title || page.url;
				label.title = page.title ? page.url : '';
				const pageCount = paradisCountLabel(page.paneCount, 'inline');
				if (pageCount !== undefined) {
					const count = dom.append(item, $('span.pbd-nav-count.paradis-count'));
					count.textContent = pageCount;
					count.title = strNavBadgeShared(page.paneCount);
				}
				if (isCurrent) {
					this._renderDisposables.add(dom.addDisposableListener(item, 'click', () => {
						this._tabController.setActiveTab('panes');
					}));
				}
			}
		}

		// --- 連携設定（本文を切り替えるタブ。上下の矢印・Home・End で移って開き、Enter・Space でも開く） ---
		// 上の「ページ」の項目は同じ「ターミナルペイン」の本文を指すので、タブには含めない（同じ本文のタブを 2 つにしない）
		const capId = 'paradis-binding-dialog-nav-links';
		const cap = dom.append(this._nav, $('.pbd-nav-cap'));
		cap.id = capId;
		cap.textContent = STR_NAV_CAP_LINKS;
		const tablist = dom.append(this._nav, $('.pbd-nav-tabs'));
		tablist.setAttribute('role', 'tablist');
		tablist.setAttribute('aria-orientation', 'vertical');
		tablist.setAttribute('aria-labelledby', capId);
		// ページ無しで開いた場合、「ターミナルペイン」ビューは意味を持たないので出さない。
		if (this.pageModel) {
			const sharedCount = this._sharedPaneCount();
			this._createNavItem(tablist, STR_TAB_PANES, 'panes', sharedCount > 0
				? { text: paradisCountLabel(sharedCount, 'inline') ?? '', className: 'paradis-count', title: strNavBadgeShared(sharedCount) }
				: undefined);
		}
		const fixCount = this._mcpAttentionCount();
		if (fixCount !== undefined && fixCount > 0) {
			this._createNavItem(tablist, STR_TAB_MCP, 'mcp', undefined, { text: strNavBadgeFix(fixCount), className: 'amber', title: STR_TAB_MCP_WARN_ARIA });
		} else {
			this._createNavItem(tablist, STR_TAB_MCP, 'mcp');
		}
		const snapshot = this.mobileCanvasModel.snapshot;
		const attachedCount = snapshot.attachments.length;
		this._createNavItem(tablist, STR_TAB_DEVICES, 'devices', {
			// 0 件のときは数を出さない（ほかのナビの数と同じ扱い）
			text: this.mobileCanvasModel.loading ? '…' : paradisCountLabel(attachedCount, 'inline') ?? '',
			className: 'paradis-count',
			title: undefined,
		});
		this._renderDisposables.add(dom.addDisposableListener(tablist, dom.EventType.KEY_DOWN, e => this._onNavTabsKeyDown(e)));
		this._body.setAttribute('role', 'tabpanel');
		this._body.setAttribute('aria-labelledby', navTabId(this._activeTab));
	}

	private _createNavItem(
		tablist: HTMLElement,
		label: string,
		tab: ParadisBindingDialogTab,
		badge?: { readonly text: string; readonly className: string; readonly title?: string },
		warnBadge?: { readonly text: string; readonly className: string; readonly title?: string },
	): void {
		const item = dom.append(tablist, $('.pbd-nav-item.paradis-focus-ring-inset'));
		const selected = tab === this._activeTab;
		item.classList.toggle('active', selected);
		item.id = navTabId(tab);
		item.dataset.paradisTab = tab;
		this._navTabs.set(tab, item);
		item.setAttribute('role', 'tab');
		item.setAttribute('aria-selected', String(selected));
		item.setAttribute('aria-controls', PANEL_ID);
		// タブの列で Tab が止まるのは選んでいる 1 つだけ（ほかへは矢印で移る）
		item.tabIndex = selected ? 0 : -1;
		dom.append(item, $('span.pbd-nav-label')).textContent = label;
		const badgeInfo = warnBadge ?? badge;
		if (badgeInfo && badgeInfo.text.length > 0) {
			const element = dom.append(item, $(`span.pbd-nav-count.${badgeInfo.className}`));
			element.textContent = badgeInfo.text;
			if (badgeInfo.title) {
				element.title = badgeInfo.title;
			}
		}
		this._renderDisposables.add(dom.addDisposableListener(item, 'click', () => {
			this._tabController.setActiveTab(tab);
		}));
	}

	/** 連携設定のタブの上下の矢印・Home・End（移った先を開いてフォーカスも移す）と Enter・Space（開く）。 */
	private _onNavTabsKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		const tabs = [...this._navTabs.keys()];
		const current = tabs.findIndex(tab => this._navTabs.get(tab) === e.target);
		if (current < 0) {
			return;
		}
		let next: number;
		switch (event.keyCode) {
			case KeyCode.UpArrow: next = (current - 1 + tabs.length) % tabs.length; break;
			case KeyCode.DownArrow: next = (current + 1) % tabs.length; break;
			case KeyCode.Home: next = 0; break;
			case KeyCode.End: next = tabs.length - 1; break;
			case KeyCode.Enter:
			case KeyCode.Space: next = current; break;
			default: return;
		}
		event.preventDefault();
		event.stopPropagation();
		const tab = tabs[next];
		// 開くと一覧ごと描き直すので、描き直した同じタブへフォーカスを移す
		this._tabController.setActiveTab(tab);
		this._navTabs.get(tab)?.focus();
	}

	/**
	 * ページ起点のタブ（ターミナルペイン）専用のアクセサ。端末タブしか開けない状態では
	 * それらのコードパスに入らないため、ここに来たら呼び出し側の不具合。
	 */
	private get _page(): IBrowserViewModel {
		if (!this.pageModel) {
			throw new BugIndicatingError('The panes tab of the binding dialog requires a browser page.');
		}
		return this.pageModel;
	}

	private _panes(): IParadisPaneDescriptor[] {
		return this.pageModel ? this.bindingModel.getPanesForPage(this.pageModel) : this.bindingModel.getPanes();
	}

	private _paneDisplayName(pane: IParadisPaneDescriptor): string {
		// ページのスクリプトの一覧の持ち主（paradisAgentPageScriptsBanner.contribution.ts）と同じ書き方
		// allow-any-unicode-next-line
		return localize('paradis.bindingDialog.paneDisplayName', "{0} · ペイン {1}", pane.title, pane.instanceId);
	}

	private _paneMcpConnected(pane: IParadisPaneDescriptor): boolean {
		return !!pane.binding || !!pane.mcpConnected;
	}

	private _renderPageBar(): void {
		dom.clearNode(this._pageBar);
		const favicon = dom.append(this._pageBar, $('.pbd-favicon'));
		if (this._page.favicon) {
			const img = dom.append(favicon, $('img')) as HTMLImageElement;
			img.src = this._page.favicon;
			img.alt = '';
		} else {
			favicon.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.globe)}`));
		}
		const text = dom.append(this._pageBar, $('.pbd-pb-text'));
		dom.append(text, $('span.pbd-pb-title')).textContent = this._page.title || this._page.url;
		dom.append(text, $('span.pbd-pb-url')).textContent = this._page.url;

		const isShared = this.bindingModel.getBindingsForPage(this._page.id).length > 0;
		// エージェントが自分で開き、ペインが tab_id で使っているタブ（共有とは別の印）
		const isAgentTab = this.bindingModel.getAgentTabOwnersForPage(this._page.id).length > 0;
		const pill = dom.append(this._pageBar, $(`.pbd-page-pill.${isShared || isAgentTab ? 'shared' : 'unshared'}`));
		if (isShared) {
			dom.append(pill, $('.pbd-dot.green'));
			dom.append(pill, $('span')).textContent = STR_PAGE_PILL_SHARED;
		} else if (isAgentTab) {
			dom.append(pill, $('.pbd-dot.green'));
			dom.append(pill, $('span')).textContent = STR_PAGE_PILL_AGENT_TAB;
		} else {
			dom.append(pill, $('.pbd-dot.gray'));
			dom.append(pill, $('span')).textContent = STR_PAGE_PILL_UNSHARED;
		}
	}

	// --- panes tab ---

	private _visiblePanes(): IParadisPaneDescriptor[] {
		// スコープ外（別スペース）のペインは一覧に出さない。ただし現在このページに共有中の行は
		// 解除できるよう常に残す。
		return this._panes().filter(pane =>
			pane.bindEligibility?.eligible === true || this._isSharedHere(pane)
			|| this.bindingModel.getAgentTabsForToken(pane.token).includes(this._page.id));
	}

	/** このペインがこのページを共有しているか（1 つのペインは複数のページを共有できる）。 */
	private _isSharedHere(pane: IParadisPaneDescriptor): boolean {
		return this.bindingModel.getBindingsForToken(pane.token).some(binding => binding.pageId === this._page.id);
	}

	/** このペインが共有している、このページ以外のページ（current が先頭、残りは新しい順）。 */
	private _sharedElsewhere(pane: IParadisPaneDescriptor) {
		return this.bindingModel.getBindingsForToken(pane.token).filter(binding => binding.pageId !== this._page.id);
	}

	private _renderPanesTab(): void {
		this._body.appendChild(this._pageBar);
		this._body.setAttribute('aria-busy', String(!this._extensionWarningResolved));
		if (!this._extensionWarningResolved) {
			// 答えが返るまで共有のスイッチは押せない。その理由をここに出す
			const checking = dom.append(this._body, $('.pbd-extension-checking'));
			checking.setAttribute('role', 'status');
			checking.textContent = STR_EXTENSIONS_CHECKING;
		}
		if (this._extensionWarning) {
			// 知らせは縮めずに全文を折り返して出す（Q544 の 4）
			const warning = dom.append(this._body, $('.pbd-extension-warning'));
			warning.setAttribute('role', 'note');
			warning.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`));
			dom.append(warning, $('span.pbd-extension-warning-text')).textContent = this._extensionWarning;
		}
		const search = dom.append(this._body, $('.pbd-list-search.paradis-focus-subtle-within'));
		search.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.search)}`));
		const input = dom.append(search, $('input')) as HTMLInputElement;
		input.type = 'text';
		input.placeholder = STR_SEARCH_PLACEHOLDER;
		input.value = this._filterText;
		this._searchInput = input;

		const list = dom.append(this._body, $('.pbd-pane-list'));
		this._renderPaneList(list);
		this._renderMcpNote();
		this._renderDisposables.add(dom.addDisposableListener(input, 'input', () => {
			this._filterText = input.value;
			this._renderPaneList(list);
		}));
		this._renderDisposables.add(dom.addDisposableListener(input, 'compositionstart', () => this._composing = true));
		this._renderDisposables.add(dom.addDisposableListener(input, 'compositionend', () => {
			this._composing = false;
			this._filterText = input.value;
			if (this._renderDeferred) {
				this._render();
			}
		}));

		dom.append(this._body, $('.pbd-scope-note')).textContent = STR_SCOPE_NOTE;
	}

	/** MCP 未接続のペインがあるときだけ、一覧の下に理由と行き先を 1 回出す。 */
	private _renderMcpNote(): void {
		const count = this._visiblePanes().filter(pane => !this._paneMcpConnected(pane) && !this._isSharedHere(pane)).length;
		if (count === 0) {
			return;
		}
		const note = dom.append(this._body, $('.pbd-mcp-note'));
		dom.append(note, $('span')).textContent = strMcpNote(count);
		const link = dom.append(note, $<HTMLButtonElement>('button.pbd-link.paradis-focus-ring'));
		link.type = 'button';
		link.textContent = STR_MCP_NOTE_LINK;
		this._renderDisposables.add(dom.addDisposableListener(link, 'click', () => this._tabController.setActiveTab('mcp')));
	}

	private _renderPaneList(container: HTMLElement): void {
		this._paneListResources.beginRender();
		dom.clearNode(container);
		const filter = this._filterText.trim().toLowerCase();
		const visible = this._visiblePanes()
			.filter(pane => filter.length === 0 || this._paneDisplayName(pane).toLowerCase().includes(filter))
			.sort((a, b) => Number(this._paneMcpConnected(b)) - Number(this._paneMcpConnected(a)));
		if (visible.length === 0) {
			dom.append(container, $('.pbd-empty')).textContent = STR_NO_PANES;
			// 検索で絞り込まれて行が消えた場合、ホバー状態は無効なので背面ハイライトも外す。
			this._reconcileHoverAfterRender();
			return;
		}
		for (const pane of visible) {
			container.appendChild(this._renderPaneRow(pane));
		}
		this._reconcileHoverAfterRender();
	}

	private _renderPaneRow(pane: IParadisPaneDescriptor): HTMLElement {
		const row = $('.pbd-pane-row.paradis-focus-subtle');
		const boundHere = this._isSharedHere(pane);

		const dotClass = (pane.binding || pane.mcpConnected) ? 'green' : 'amber';
		dom.append(row, $(`.pbd-dot.${dotClass}`));

		const main = dom.append(row, $('.pbd-row-main'));
		const title = dom.append(main, $('.pbd-row-title'));
		title.textContent = this._paneDisplayName(pane);
		// スイッチの読み上げ名は行の題（どのペインのスイッチか分かるように）
		title.id = `paradis-binding-pane-title-${pane.instanceId}`;
		dom.append(main, $('.pbd-row-sub')).textContent = this._paneSubText(pane, boundHere);

		// 行内アクションは、このページの共有/解除を表す switch（ページごとに独立。ほかのページの共有は
		// 付け替えずに残す）。eligibility 対象外の行は disabled のまま維持する。このページに共有中の行は
		// ON 表示にし、OFF への切替でこのページの共有だけが外れる。
		const action = paradisGetPaneBindingAction(boundHere ? this._page.id : undefined, this._page.id, pane.bindEligibility);
		const isUnshareVerb = action === 'unbind';
		const switchEl = this._paneListResources.add(new ParadisSwitch(row, {
			checked: isUnshareVerb,
			ariaLabelledBy: title.id,
			// 拡張機能の知らせの答えが返るまで押せない（返ったら描き直す）
			disabled: action === 'disabled' || (!isUnshareVerb && !this._extensionWarningResolved),
		}));
		switchEl.element.classList.add('pbd-switch');
		if (action !== 'disabled') {
			this._paneListResources.add(switchEl.onDidChange(checked => void this._runRowToggle(pane, checked)));
		}
		this._wireRowHighlight(row, pane.instanceId);
		return row;
	}

	/** 行の switch 操作を受ける。成功/失敗どちらでも描画し直して switch の見た目を実状態へ戻す。 */
	private async _runRowToggle(pane: IParadisPaneDescriptor, wantShared: boolean): Promise<void> {
		if (wantShared) {
			if (!this._isSharedHere(pane) && this.bindingModel.getBindingsForToken(pane.token).length >= PARADIS_USER_SHARED_PAGE_LIMIT) {
				this._bindError = strSharedPageLimit(PARADIS_USER_SHARED_PAGE_LIMIT);
				this._render();
				return;
			}
			await this._bindPane(pane.token);
			return;
		}
		// 止める共有先が、承認を得て開いたユーザーのプロファイルのタブなら、エージェントの台帳から外す
		// （エージェントが選び直しても承認なしでは共有し直されないように）
		this.agentTabsService.revokeApprovedProfileTab(this._page.id);
		try {
			// このページの共有だけを外す（ほかに共有しているページは残る）
			await this.bindingModel.unbindPane(this._page, pane.token);
			this._bindError = undefined;
		} catch (error) {
			this._bindError = strBindFailed(error instanceof Error ? error.message : String(error));
		}
		this._render();
	}

	private _paneSubText(pane: IParadisPaneDescriptor, boundHere: boolean): string {
		// エージェントが自分で開いて tab_id で使っているタブ（共有とは別に、ペインごとに最大 PARADIS_AGENT_TAB_LIMIT 枚）
		// 共有中のページと同じタブは数えない（同じタブが共有と許可の両方に載ることがある）
		const sharedPageIds = new Set(this.bindingModel.getBindingsForToken(pane.token).map(binding => binding.pageId));
		const agentTabs = this.bindingModel.getAgentTabsForToken(pane.token).filter(pageId => !sharedPageIds.has(pageId));
		if (!boundHere && agentTabs.includes(this._page.id)) {
			return STR_SUB_AGENT_TAB_HERE;
		}
		const sub = this._paneBindingSubText(pane, boundHere);
		return agentTabs.length > 0 ? strSubAgentTabs(sub, agentTabs.length) : sub;
	}

	private _paneBindingSubText(pane: IParadisPaneDescriptor, boundHere: boolean): string {
		const elsewhere = this._sharedElsewhere(pane);
		if (boundHere) {
			const here = this.bindingModel.getBindingsForToken(pane.token).find(binding => binding.pageId === this._page.id);
			const sub = strSubBoundHere(here ? formatRelativeTime(here.boundAt) : STR_JUST_NOW);
			return elsewhere.length > 0 ? strSubAlsoSharedOther(sub, elsewhere.length) : sub;
		}
		if (elsewhere.length > 0) {
			const title = elsewhere[0].pageInfo.title || elsewhere[0].pageInfo.url;
			return elsewhere.length === 1 ? strSubSharedOtherOne(title) : strSubSharedOtherMany(elsewhere.length, title);
		}
		if (pane.mcpConnected) {
			return STR_SUB_READY;
		}
		return STR_SUB_NEEDS_MCP_SHORT;
	}

	// --- MCP接続設定 tab ---

	private _renderMcpTab(): void {
		const wrap = dom.append(this._body, $('.pbd-mcp'));
		for (const cli of this._mcpCards()) {
			this._renderMcpCard(wrap, cli);
		}
		this._renderMcpManual(wrap);
	}

	/** 出すカード。Antigravity CLI は、状態が届いたとき（agy を使っている手元の PC・SSH の接続先）だけ出す。 */
	private _mcpCards(): readonly ParadisMcpCli[] {
		return this._mcpStatus?.antigravity !== undefined ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex'];
	}

	private _renderMcpCard(container: HTMLElement, cli: ParadisMcpCli): void {
		const status = this._mcpStatus?.[cli];
		const state = status?.failed ? 'failed' : status?.state;
		const cardKind = state === 'configured' ? 'ok' : state === 'needsFix' ? 'warn' : 'off';
		const card = dom.append(container, $(`.pbd-mcp-card.${cardKind}`));

		const head = dom.append(card, $('.pbd-mc-head'));
		const logo = dom.append(head, $(`.pbd-mcp-logo.${cli}`));
		appendParadisAgentLogoSvg(logo, cli);
		dom.append(head, $('.pbd-mc-name')).textContent = CLI_DISPLAY_NAME[cli];
		this._appendMcpPill(head, state);

		dom.append(card, $('.pbd-mc-detail')).textContent = this._mcpDetailText(cli, status, state);

		const setupState = this._setupStates.get(cli);
		// manualOnly のとき（Codexで既存MCP設定があり自動追記が失敗する場合）は自動ボタンを出さず、
		// 下部の「手動でセットアップする」だけに誘導する。
		// 設定済みでも押せるようにしておく。旧方式（ターミナルごとに中継役のプロセスを立てる）の
		// 登録はそのまま動くので設定済みと判定されるが、押し直さないと新方式へ移れない。
		// 確認中（state が未確定）は押させない。
		const actionable = state !== undefined && (state !== 'unconfigured' || status?.manualOnly !== true);
		if (actionable) {
			this._renderMcpAction(card, cli, state, setupState?.busy === true);
		}
		if (setupState && !setupState.busy) {
			this._renderSetupResult(card, setupState);
		}
	}

	private _appendMcpPill(head: HTMLElement, state: string | undefined): void {
		let pillClass: string;
		let dotClass: string;
		let label: string;
		switch (state) {
			case 'configured': pillClass = 'green'; dotClass = 'green'; label = STR_MCP_PILL_CONFIGURED; break;
			case 'needsFix': pillClass = 'amber'; dotClass = 'amber'; label = STR_MCP_PILL_NEEDS_FIX; break;
			case 'unconfigured': pillClass = 'gray'; dotClass = 'gray'; label = STR_MCP_PILL_UNCONFIGURED; break;
			case 'failed': pillClass = 'red'; dotClass = 'red'; label = STR_MCP_PILL_FAILED; break;
			default: pillClass = 'gray'; dotClass = 'gray'; label = STR_MCP_PILL_LOADING; break;
		}
		const pill = dom.append(head, $(`.pbd-pill.${pillClass}`));
		dom.append(pill, $(`.pbd-dot.${dotClass}`));
		dom.append(pill, $('span')).textContent = label;
	}

	private _mcpDetailText(cli: ParadisMcpCli, status: IParadisMcpCliConfigStatus | undefined, state: string | undefined): string {
		switch (state) {
			case 'configured': return (cli === 'antigravity' ? strMcpDetailConfiguredAntigravity : strMcpDetailConfigured)(status?.configPath ?? CLI_CONFIG_PATH[cli]);
			case 'needsFix': return cli === 'antigravity' ? STR_MCP_DETAIL_NEEDS_FIX_ANTIGRAVITY : strMcpDetailNeedsFix(status?.detectedPort ?? 0);
			case 'unconfigured': return status?.manualOnly
				? (cli === 'antigravity' ? strMcpDetailManualOnlyAntigravity : strMcpDetailManualOnly)(CLI_CONFIG_PATH[cli])
				: strMcpDetailUnconfigured(CLI_CONFIG_PATH[cli]);
			case 'failed': return STR_MCP_DETAIL_FAILED;
			default: return STR_MCP_DETAIL_LOADING;
		}
	}

	private _renderMcpAction(card: HTMLElement, cli: ParadisMcpCli, state: string, busy: boolean): void {
		const actions = dom.append(card, $('.pbd-mc-actions'));
		const button = this._renderDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: state === 'configured', supportIcons: true }));
		button.element.classList.add('pbd-small');
		const icon = busy ? `${Codicon.loading.id}~spin` : (state === 'needsFix' ? Codicon.wrench.id : Codicon.zap.id);
		const text = busy
			? STR_SETUP_RUNNING
			: state === 'needsFix' ? STR_BTN_FIX
				: state === 'configured' ? STR_BTN_REAPPLY : STR_BTN_AUTO_SETUP;
		button.label = `$(${icon}) ${text}`;
		button.enabled = !busy;
		const kind = state === 'needsFix' ? 'fix' : 'setup';
		this._renderDisposables.add(button.onDidClick(() => void this._runCliAction(cli, kind)));
	}

	private _renderMcpManual(container: HTMLElement): void {
		const details = dom.append(container, $('details.pbd-mcp-manual')) as HTMLDetailsElement;
		details.open = this._manualOpen;
		this._renderDisposables.add(dom.addDisposableListener(details, 'toggle', () => this._manualOpen = details.open));
		dom.append(details, $('summary')).textContent = STR_MANUAL_SUMMARY;
		const port = this._mcpStatus?.gatewayPort;
		this._appendManualSnippet(details, STR_SETUP_CLAUDE_LABEL, getParadisClaudeSetupSnippet(port));
		this._appendManualSnippet(details, STR_SETUP_CODEX_LABEL, getParadisCodexSetupSnippet(port));
	}

	private _appendManualSnippet(container: HTMLElement, label: string, snippet: string): void {
		dom.append(container, $('.pbd-field-label')).textContent = label;
		const codeBlock = dom.append(container, $('.pbd-code-block'));
		dom.append(codeBlock, $('pre')).textContent = snippet.trimEnd();
		this._appendCopyButton(codeBlock, snippet, 'pbd-copy-btn');
	}

	private _renderSetupResult(card: HTMLElement, state: IParadisSetupState): void {
		const container = dom.append(card, $('.pbd-setup-result'));
		if (state.error !== undefined) {
			this._appendSetupResultRow(container, 'error', strSetupChannelError(state.error));
			return;
		}
		const result = state.result;
		if (!result) {
			return;
		}
		if (!result.cliAvailable && (result.cli === 'claude' || result.cli === 'antigravity')) {
			this._appendSetupResultRow(container, 'error', result.cli === 'claude' ? STR_SETUP_CLAUDE_UNAVAILABLE : STR_SETUP_ANTIGRAVITY_UNAVAILABLE);
			return;
		}
		if (result.target) {
			dom.append(container, $('.pbd-setup-result-target')).textContent = strSetupCodexTarget(result.target);
		}
		for (const server of result.servers) {
			if (server.outcome === 'success') {
				this._appendSetupResultRow(container, 'success', strSetupServerSuccess(server.server));
			} else if (server.outcome === 'already') {
				this._appendSetupResultRow(container, 'already', strSetupServerAlready(server.server));
			} else {
				this._appendSetupResultRow(container, 'error', strSetupServerError(server.server, server.detail ?? ''));
			}
		}
	}

	private _appendSetupResultRow(container: HTMLElement, kind: 'success' | 'already' | 'error', text: string): void {
		const row = dom.append(container, $(`.pbd-setup-result-row.${kind}`));
		const icon = kind === 'success' ? Codicon.check : kind === 'already' ? Codicon.info : Codicon.error;
		row.appendChild($(`span${ThemeIcon.asCSSSelector(icon)}`));
		dom.append(row, $('span')).textContent = text;
	}

	private async _runCliAction(cli: ParadisMcpCli, kind: 'setup' | 'fix'): Promise<void> {
		if (this._setupStates.get(cli)?.busy) {
			return;
		}
		this._setupStates.set(cli, { busy: true });
		this._render();
		try {
			const result = kind === 'fix'
				? await this.bindingModel.fixMcp(cli)
				: await this.bindingModel.setupMcp(cli);
			if (this._store.isDisposed) {
				return;
			}
			this._setupStates.set(cli, { busy: false, result });
		} catch (error) {
			if (this._store.isDisposed) {
				return;
			}
			this._setupStates.set(cli, { busy: false, error: error instanceof Error ? error.message : String(error) });
		}
		this._render();
		// 実行結果を反映するためステータスを取り直す（ピル・タブの黄色ドットを更新）。
		void this._loadMcpStatus();
	}

	private async _loadMcpStatus(): Promise<void> {
		try {
			const status = await this.bindingModel.getMcpConfigStatus();
			if (this._store.isDisposed) {
				return;
			}
			this._mcpStatus = status;
		} catch {
			if (this._store.isDisposed) {
				return;
			}
			// 取得失敗時は両CLIを「判定できません」で表示する。
			this._mcpStatus = {
				claude: { cli: 'claude', state: 'unconfigured', failed: true },
				codex: { cli: 'codex', state: 'unconfigured', failed: true },
			};
		}
		this._render();
	}

	private _appendCopyButton(container: HTMLElement, text: string, className: string): void {
		// UI キットの 24 のアイコンのボタン。アイコンは中の span に置く（ボタンの要素に codicon を付けると字形が消える）
		const button = dom.append(container, $<HTMLButtonElement>(`button.${className}`));
		button.classList.add(...paradisButtonClasses('icon', true));
		button.type = 'button';
		button.setAttribute('aria-label', STR_COPY_ARIA);
		const icon = button.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.copy)}`));
		this._renderDisposables.add(dom.addDisposableListener(button, 'click', () => {
			void this.clipboardService.writeText(text);
			ariaStatus(STR_COPIED);
			button.classList.add('copied');
			icon.className = ThemeIcon.asClassName(Codicon.check);
			this._renderDisposables.add(disposableTimeout(() => {
				button.classList.remove('copied');
				icon.className = ThemeIcon.asClassName(Codicon.copy);
			}, 1200));
		}));
	}

	// --- モバイル端末タブ ---

	/**
	 * 端末を主語にした一覧。行のボタンでアタッチ／解除する。
	 * 「アタッチ」を押すと、その行の下に渡し先ペインの一覧をその場で開く（別ウィンドウの
	 * QuickPickを重ねるとこのモーダルのフォーカスとEscape処理を奪い合うため、中で完結させる）。
	 */
	private _renderDevicesTab(): void {
		const snapshot = this.mobileCanvasModel.snapshot;
		const list = dom.append(this._body, $('.pbd-pane-list'));

		if (snapshot.devices.length === 0) {
			const empty = dom.append(list, $('.pbd-empty'));
			if (this.mobileCanvasModel.loading) {
				empty.textContent = STR_DEVICES_LOADING;
			} else {
				const reason = snapshot.unavailableReason ?? snapshot.notice;
				empty.textContent = reason
					? `${STR_DEVICES_EMPTY}\n\n${reason}`
					: STR_DEVICES_EMPTY;
			}
			return;
		}

		// 一部の端末を出せなかった理由（adb が無いので Android が出ない、など）は、端末があっても見せる
		if (snapshot.notice) {
			dom.append(list, $('.pbd-scope-note')).textContent = snapshot.notice;
		}

		const panes = this.bindingModel.getPanes();
		for (const device of snapshot.devices) {
			// 1台の端末を複数のペインへ同時にアタッチできる（1つのペインにも 10 台までアタッチできる）ので、
			// ここは配列で受ける。
			// 起動前の AVD で割り当てた Android は、起動すると id が替わる（同じ端末として引く）
			const attached = snapshot.attachments.filter(entry => paradisMobileAttachmentIsFor(snapshot.devices, entry.deviceId, device.id));

			const row = dom.append(list, $('.pbd-pane-row.paradis-focus-subtle'));
			const main = dom.append(row, $('.pbd-row-main'));
			const title = dom.append(main, $('.pbd-row-title'));
			dom.append(title, $('span')).textContent = device.name;
			const statePill = dom.append(title, $(`span.pbd-pill.${device.isRunning ? 'green' : 'gray'}`));
			dom.append(statePill, $(`.pbd-dot.${device.isRunning ? 'green' : 'gray'}`));
			dom.append(statePill, $('span')).textContent = device.isRunning ? STR_DEVICE_RUNNING : STR_DEVICE_STOPPED;

			const status = attached.length === 0
				? STR_DEVICE_UNATTACHED
				: strDeviceAttachedTo(attached.map(entry => this._attachmentPaneLabel(entry, panes)).join('、'));
			dom.append(main, $('.pbd-row-sub')).textContent = device.runtime ? `${device.runtime} · ${status}` : status;

			// 新しい仕組みのシミュレータ（設定がオンの macOS）は、その画面をエディタのタブに開ける
			const openScreen = this._deviceScreenOpener?.(device.id);
			if (openScreen) {
				const open = this._renderDisposables.add(new Button(row, { ...defaultButtonStyles, secondary: true }));
				open.element.classList.add('pbd-small', 'pbd-row-btn');
				open.label = STR_BTN_OPEN_SIMULATOR;
				this._renderDisposables.add(open.onDidClick(() => {
					openScreen();
					this.close();
				}));
			}

			// アタッチも解除も渡し先ペインごとの操作なので、行のボタンはペイン一覧の開閉に徹する。
			const button = this._renderDisposables.add(new Button(row, { ...defaultButtonStyles, secondary: true }));
			button.element.classList.add('pbd-small', 'pbd-row-btn');
			button.label = this._attachTargetDeviceId === device.id ? STR_BTN_CLOSE_PANES : STR_BTN_CHOOSE_PANES;
			this._renderDisposables.add(button.onDidClick(() => {
				this._attachTargetDeviceId = this._attachTargetDeviceId === device.id ? undefined : device.id;
				this._render();
			}));

			if (this._attachTargetDeviceId === device.id) {
				this._renderAttachTargets(list, device.id, panes, snapshot.attachments, snapshot.devices);
			}
		}
	}

	/** 台帳のエントリを、実在するペイン名（無ければ生のトークン）で表す。 */
	private _attachmentPaneLabel(attachment: IParadisMobileAttachment, panes: readonly IParadisPaneDescriptor[]): string {
		const pane = panes.find(candidate => candidate.token === attachment.paneToken);
		return pane ? this._paneDisplayName(pane) : attachment.paneToken;
	}

	/**
	 * 端末の直下に出す、渡し先ペインの一覧。この端末を既に持っているペインは「解除」になり、
	 * 持っていないペインは「アタッチ」になる。アタッチと解除の両方がここで完結する。
	 */
	private _renderAttachTargets(
		list: HTMLElement,
		deviceId: string,
		panes: readonly IParadisPaneDescriptor[],
		attachments: readonly IParadisMobileAttachment[],
		devices: readonly IParadisMobileDevice[],
	): void {
		if (panes.length === 0) {
			dom.append(list, $('.pbd-empty')).textContent = STR_DEVICES_NO_PANE;
			return;
		}
		dom.append(list, $('.pbd-scope-note')).textContent = strDevicesPickPane(PARADIS_MOBILE_MAX_DEVICES_PER_PANE);
		for (const pane of panes) {
			// 1 つのペインに 10 台までアタッチできる。この端末の割り当てと、ほかの端末の割り当てを分けて見る
			const held = attachments.filter(entry => entry.paneToken === pane.token);
			const thisDevice = held.find(entry => paradisMobileAttachmentIsFor(devices, entry.deviceId, deviceId));
			const holdsThisDevice = thisDevice !== undefined;
			const others = held.filter(entry => entry !== thisDevice);
			const full = !holdsThisDevice && held.length >= PARADIS_MOBILE_MAX_DEVICES_PER_PANE;

			const row = dom.append(list, $('.pbd-pane-row.paradis-focus-subtle'));
			const main = dom.append(row, $('.pbd-row-main'));
			dom.append(main, $('.pbd-row-title')).textContent = this._paneDisplayName(pane);
			// ほかの端末を持っているペインへ渡すと足される（入れ替わらない）。何を持っているかを先に見せる。
			const sub = full
				? strPaneDevicesFull(PARADIS_MOBILE_MAX_DEVICES_PER_PANE)
				: others.length > 0
					? holdsThisDevice
						// 複数台を持つペインでは、エージェントが端末を指定しないときにどれが使われるかも見せる
						? (thisDevice.current ? strPaneDefaultDevice(others.length) : strPaneAlsoHolds(others.length))
						: strPaneHoldsOtherDevices(others.length, others.map(entry => entry.deviceName).join('、'))
					: (this._paneMcpConnected(pane) ? STR_SUB_READY : STR_SUB_NEEDS_MCP);
			dom.append(main, $('.pbd-row-sub')).textContent = sub;

			const button = this._renderDisposables.add(new Button(row, { ...defaultButtonStyles, secondary: holdsThisDevice }));
			button.element.classList.add('pbd-small', 'pbd-row-btn');
			if (holdsThisDevice) {
				button.label = STR_BTN_DETACH;
				this._renderDisposables.add(button.onDidClick(() => {
					// このペインの、この端末だけを外す（ほかの端末の割り当ては残す）
					void this._runDeviceAction(() => this.mobileCanvasModel.detach(pane.token, thisDevice.deviceId));
				}));
			} else {
				button.label = STR_BTN_ATTACH;
				// 上限まで持っているペインには足せない
				button.enabled = !full;
				this._renderDisposables.add(button.onDidClick(() => {
					// どのスペースのペインへ渡したかを残しておく（表示と将来の後始末のため）。
					const stateKey = this.terminalScopeService.getStateKeyForInstance(pane.instanceId);
					void this._runDeviceAction(() => this.mobileCanvasModel.attach(pane.token, deviceId, stateKey));
				}));
			}
			// 渡し先の行でも背面ハイライトを効かせる（ペイン行と同じ経路）。
			this._wireRowHighlight(row, pane.instanceId);
		}
	}

	private async _runDeviceAction(action: () => Promise<void>): Promise<void> {
		try {
			await action();
			this._bindError = undefined;
			this._attachTargetDeviceId = undefined;
		} catch (error) {
			this._bindError = strAttachFailed(error instanceof Error ? error.message : String(error));
		}
		this._render();
	}

	private _renderFooter(): void {
		dom.clearNode(this._footer);
		const hint = dom.append(this._footer, $('.pbd-hint'));
		hint.appendChild($(`span${ThemeIcon.asCSSSelector(this._bindError ? Codicon.error : Codicon.shield)}`));
		const defaultHint = this._activeTab === 'devices' ? STR_DEVICES_FOOTER_HINT : STR_FOOTER_HINT;
		dom.append(hint, $('span')).textContent = this._bindError ?? defaultHint;

		const closeButton = this._renderDisposables.add(new Button(this._footer, { ...defaultButtonStyles, secondary: true }));
		closeButton.element.classList.add('pbd-btn');
		closeButton.label = STR_BTN_CLOSE;
		this._renderDisposables.add(closeButton.onDidClick(() => this.close()));
	}

	private async _bindPane(token: string): Promise<void> {
		if (!this._extensionWarningResolved) {
			// 知らせを見る前に押された（キー操作など）。答えを待ち、知らせがあれば今回は共有せず見せるだけにする
			await this._extensionWarningReady;
			if (this._store.isDisposed) {
				return;
			}
			if (this._extensionWarning !== undefined) {
				this._render();
				return;
			}
		}
		const bound = await paradisRunDialogBind(
			() => this.bindingModel.bindPageToPane(this._page, token),
			error => this._bindError = paradisIsSharedPageLimitError(error) ? strSharedPageLimit(PARADIS_USER_SHARED_PAGE_LIMIT) : paradisGetBindingErrorMessage(error, {
				pending: STR_META_SCOPE_PENDING,
				differentScope: STR_META_SCOPE_MISMATCH,
				generic: strBindFailed,
			}),
		);
		if (this._store.isDisposed) {
			return;
		}
		if (bound) {
			this._bindError = undefined;
		}
		this._render();
	}
}

// --- helpers -------------------------------------------------------------

/**
 * 共有した時刻の「N分前」「N時間前」「N日前」（共有は再起動をまたいで残るので、24 時間からは日で出す）。
 * base/common/date.ts の fromNow は訳を言語パックに頼り、日本語が原文のこの文に英語が混ざりうるので使わない。
 */
function formatRelativeTime(epochMs: number): string {
	const deltaMinutes = Math.floor((Date.now() - epochMs) / 60000);
	if (deltaMinutes < 1) {
		return STR_JUST_NOW;
	}
	if (deltaMinutes < 60) {
		return strMinutesAgo(deltaMinutes);
	}
	if (deltaMinutes < 24 * 60) {
		return strHoursAgo(Math.floor(deltaMinutes / 60));
	}
	return strDaysAgo(Math.floor(deltaMinutes / (24 * 60)));
}
