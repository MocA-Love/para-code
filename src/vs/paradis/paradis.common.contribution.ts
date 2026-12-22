/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Paradis独自機能（通常ウィンドウ向け）の集約import入り口。
// ここに置けるのは web/desktop 両方の workbench で安全にロードできる contribution のみ
// （このファイルは workbench.common.main.ts 経由で desktop / web 両方から読み込まれるため）。
// Electron専用API（INativeHostService 経由の BrowserWindow 操作等）に依存する contribution は
// ここではなく paradis.electron-browser.contribution.ts に追加すること。

import './contrib/tokens/browser/paradisTokens.contribution.js';
import './contrib/windowTransparency/browser/paradisSettings.contribution.js';
import './contrib/workspaceSwitch/browser/paradisWorkspaceSwitch.contribution.js';
import './contrib/workspaceSwitch/browser/paradisTerminalSpaceCwd.contribution.js';
import './contrib/workspaceSwitch/browser/paradisTerminalUnattendedRestart.contribution.js';
import './contrib/terminalPromptInput/browser/paradisPromptInputEmpty.contribution.js';
import './contrib/remoteHosts/browser/paradisRemoteHosts.contribution.js';
import './contrib/terminalHistorySuggest/browser/paradisTerminalHistoryCompletion.contribution.js';
import './contrib/terminalHistorySuggest/browser/paradisTerminalSuggestDownKey.contribution.js';
import './contrib/terminalHistoryPanel/browser/paradisTerminalCommandRecordService.js';
import './contrib/terminalHistoryPanel/browser/paradisTerminalHistoryPanel.contribution.js';
import './contrib/watermark/browser/paradisWatermark.contribution.js';
import './contrib/focusRing/browser/paradisFocusRing.contribution.js';
import './contrib/notifications/browser/paradisNotificationsSettings.js';
import './contrib/resourceMonitor/browser/paradisResourceMonitorSettings.contribution.js';
import './contrib/limitsMonitor/browser/paradisLimitsMonitorSettings.contribution.js';
import './contrib/codexAccounts/browser/paradisCodexAccountsSettings.contribution.js';
import './contrib/serviceStatus/browser/paradisServiceStatusSettings.contribution.js';
import './contrib/typescriptIdleStop/browser/paradisTypeScriptIdleStopSettings.contribution.js';
import './contrib/agentHibernation/browser/paradisAgentHibernationSettings.contribution.js';
import './contrib/defaultExtensions/browser/paradisDefaultSettings.contribution.js';
import './contrib/defaultExtensions/browser/paradisSuppressExtensionWelcomeTabs.contribution.js';
import './contrib/defaultExtensions/browser/paradisSeedUserSettings.contribution.js';
import './contrib/defaultExtensions/browser/paradisDefaultNotificationFilters.contribution.js';
import './contrib/fileWatcherExclude/browser/paradisWatcherExcludeDefaults.contribution.js';
import './contrib/terminalPresets/browser/paradisTerminalPresets.contribution.js';
import './contrib/fileViewers/browser/paradisMarkdownViewer.contribution.js';
import './contrib/fileViewers/browser/csv/paradisCsvViewer.contribution.js';
import './contrib/fileViewers/browser/image/paradisImageViewer.contribution.js';
import './contrib/fileViewers/browser/paradisOfficeConfiguration.js';
import './contrib/fileViewers/browser/paradisOfficeDiagnosticEditor.js';
import './contrib/viewLayout/browser/paradisViewLayout.contribution.js';
import './contrib/keepAwake/browser/paradisKeepAwakeSettings.contribution.js';
import './contrib/mobileRelay/browser/paradisMobileRelaySettings.contribution.js';
import './contrib/rexBridge/browser/paradisRexSettings.contribution.js';
import './contrib/claudeMod/browser/paradisClaudeModSettings.contribution.js';
import './contrib/terminalShiftEnter/browser/paradisTerminalShiftEnter.contribution.js';
import './contrib/terminalRenderer/browser/paradisHiddenGpuRelease.contribution.js';
import './contrib/codexTerminalTitle/browser/paradisCodexTerminalTitleSettings.contribution.js';
import './contrib/browserDownloads/browser/paradisBrowserDownloadsSettings.contribution.js';
import './contrib/browserUserAgent/browser/paradisBrowserUserAgentSettings.contribution.js';
import './contrib/browserExtensions/browser/paradisBrowserExtensionsSettings.contribution.js';
import './contrib/browserFreeze/browser/paradisBrowserFreezeSettings.contribution.js';
import './contrib/browserSettings/browser/paradisBrowserSettings.contribution.js';
import './contrib/terminalDiagnostics/browser/paradisTerminalCountDiagnostics.contribution.js';
import './contrib/settingsMenu/browser/paradisSettingsMenu.contribution.js';
import './contrib/themeColorEditor/browser/paradisThemeColorEditor.contribution.js';
import './contrib/terminalWordSeparators/browser/paradisTerminalWordSeparators.contribution.js';
import './contrib/ptyDaemon/browser/paradisPtyDaemonSettings.contribution.js';
import './contrib/terminalCloseCleanup/browser/paradisTerminalCloseCleanupSettings.contribution.js';
import './contrib/spaceAccent/browser/paradisSpaceAccent.contribution.js';
import './contrib/auxiliaryActivityBar/browser/paradisAuxiliaryActivityBar.contribution.js';
import './contrib/terminalEditorMenu/browser/paradisTerminalEditorMenu.contribution.js';
import './contrib/terminalFontZoom/browser/paradisTerminalFontZoom.contribution.js';
import './contrib/terminalLinkMenu/browser/paradisTerminalLinkMenu.contribution.js';
import './contrib/terminalReopen/browser/paradisReopenClosedTerminal.contribution.js';
import './contrib/agentInsights/browser/paradisAgentInsights.contribution.js';
import './contrib/agentActivity/browser/paradisSessionIndexSettings.contribution.js';
import './contrib/terminalSharedPanel/browser/paradisTerminalSharedPanel.contribution.js';
import './contrib/terminalSpaceHistory/browser/paradisTerminalSpaceHistory.contribution.js';
import './contrib/terminalTabStatus/browser/paradisTerminalTabStatus.contribution.js';
import './contrib/agentChat/browser/paradisAgentChatSettings.contribution.js';
import './contrib/computerUse/browser/paradisComputerUseSettings.contribution.js';
import './contrib/cliExternal/browser/paradisCliExternalSettings.contribution.js';
// 音声エージェント（試験中）の設定と API キー（キーチェーン）のサービス
import './contrib/voiceAgent/browser/paradisVoiceAgentSettings.contribution.js';
import './contrib/taskBoard/browser/paradisTaskBoardSettings.contribution.js';
import './contrib/findWidget/browser/paradisFindWidget.contribution.js';
import './contrib/quickInputPosition/browser/paradisQuickInputPosition.contribution.js';
// GitHub のポーリングを背面の窓で止めるための窓の状態（1.148 から通常ウィンドウにも Agents のポーリングが載ったため）
import './contrib/githubPolling/browser/paradisGithubWindowActivity.contribution.js';
