/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Paradis独自機能（通常ウィンドウ向け・Electron専用API依存）の集約import入り口。
// このファイルは workbench.desktop.main.ts からのみ読み込まれる（web workbenchでは読み込まれない）。
// INativeHostService 等、electron-main プロセスの実装を必要とする contribution はここに追加する。
// web/desktop 両対応の contribution は paradis.common.contribution.ts 側に追加すること。

import './contrib/sentry/electron-browser/paradisSentryRenderer.js';
import './contrib/sentry/electron-browser/paradisUnhandledErrorReporter.contribution.js';
import './contrib/sentry/electron-browser/paradisExtensionHostHangReporter.contribution.js';
// main プロセスの混雑の計測チャネルを、スペースの切り替えの計測へつなぐ（M1〜M4）
import './contrib/mainLoad/electron-browser/paradisMainLoadProbe.contribution.js';
import './contrib/cliExternal/electron-browser/paradisCliPairing.contribution.js';
import './contrib/cliExternal/electron-browser/paradisCliShellCommand.contribution.js';
// ターミナルの履歴の一覧（Q372）の、スペースに属さないターミナルの記録を本人だけが読めるファイルに置く
import './contrib/terminalHistoryPanel/electron-browser/paradisTerminalCommandRecordsFile.contribution.js';
import './contrib/windowTransparency/electron-browser/paradisWindowTransparency.contribution.js';
import './contrib/windowTransparency/electron-browser/paradisFrostedGlassTint.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentBrowser.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentPreview.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentBrowserTabs.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentBrowserOpenedTabs.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentBrowserBindingRestore.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentTabRestore.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentNotes.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentBrowserCursorSettings.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentPageScriptsBanner.contribution.js';
// Claude Code の OSC 7501（作業の状態）に答え、hook の届かないペインの状態の補助にする
import './contrib/agentBrowser/electron-browser/paradisProgramStatus.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisBrowserScope.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisAgentStatus.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisCreateWorktree.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisAddRepositoryFlow.contribution.js';
// モバイル端末⇔ターミナルペインのアタッチUIが使うモデル（registerSingletonを起動時に確実に走らせる）
import './contrib/simulator/electron-browser/paradisMobileCanvasModel.js';
import './contrib/simulator/electron-browser/paradisMobileCanvasLifecycle.contribution.js';
// エージェントの「この端末を使いたい」を承認ダイアログで受ける（B13）
import './contrib/simulator/electron-browser/paradisMobileDeviceRequest.contribution.js';
// シミュレータの作り直し（q.html Q585）: エディタのペイン・タブの復元・「シミュレータを開く」・開発用のコマンド
import './contrib/simulator/electron-browser/paradisSimulator.contribution.js';
import './contrib/browserButton/electron-browser/paradisOpenBrowserButton.contribution.js';
import './contrib/layoutPresets/electron-browser/paradisLayoutPresets.contribution.js';
import './contrib/notifications/electron-browser/paradisNotificationTrigger.contribution.js';
import './contrib/notifications/electron-browser/paradisNotificationSettingsDialog.contribution.js';
import './contrib/notifications/electron-browser/paradisDoNotDisturbStatusBar.contribution.js';
import './contrib/notifications/electron-browser/paradisAivisMuteSync.contribution.js';
import './contrib/notifications/electron-browser/paradisAgentDictionarySync.contribution.js';
import './contrib/notifications/electron-browser/paradisDictationAudioHold.contribution.js';
import './contrib/dictation/browser/paradisDictationAvailability.contribution.js';
import './contrib/dictation/electron-browser/paradisLocalTranscriptionService.js';
import './contrib/notificationInbox/electron-browser/paradisNotificationInbox.contribution.js';
import './contrib/humanAsk/electron-browser/paradisHumanAskService.js';
import './contrib/bots/electron-browser/paradisBotsService.js';
import './contrib/bots/electron-browser/paradisBotsBand.contribution.js';
import './contrib/bots/electron-browser/paradisBotsLaunch.contribution.js';
import './contrib/bots/electron-browser/paradisBotPage.contribution.js';
import './contrib/bots/electron-browser/paradisBotGroups.contribution.js';
import './contrib/humanAsk/electron-browser/paradisHumanAskPaneAnswer.contribution.js';
import './contrib/humanAsk/electron-browser/paradisAskHumanWindow.contribution.js';
import './contrib/menuBar/browser/paradisMenuBarSettings.contribution.js';
import './contrib/menuBar/electron-browser/paradisMenuBarFeed.contribution.js';
import './contrib/defaultExtensions/electron-browser/paradisDefaultExtensions.contribution.js';
import './contrib/fileViewers/electron-browser/paradisHtmlViewer.contribution.js';
import './contrib/fileViewers/electron-browser/paradisSpreadsheetViewer.contribution.js';
import './contrib/fileViewers/electron-browser/paradisPdfViewer.contribution.js';
import './contrib/fileViewers/electron-browser/paradisDocxViewer.contribution.js';
import './contrib/fileViewers/electron-browser/paradisOfficeDesktopSourceService.js';
import './contrib/browserBookmarks/electron-browser/paradisBrowserBookmarks.contribution.js';
import './contrib/browserProfiles/electron-browser/paradisBrowserProfiles.contribution.js';
import './contrib/browserLoadStall/electron-browser/paradisBrowserLoadStall.contribution.js';
import './contrib/browserProfiles/electron-browser/paradisBrowserProfileMcp.contribution.js';
import './contrib/browserSettings/electron-browser/paradisBrowserSettings.contribution.js';
import './contrib/browserExtensions/electron-browser/paradisBrowserExtensions.contribution.js';
import './contrib/browserDownloads/electron-browser/paradisBrowserDownloads.contribution.js';
import './contrib/releaseNotes/electron-browser/paradisReleaseNotes.contribution.js';
import './contrib/keepAwake/electron-browser/paradisKeepAwake.contribution.js';
import './contrib/mobileRelay/electron-browser/paradisMobileRelay.contribution.js';
import './contrib/mobileRelay/electron-browser/paradisMobileTab.contribution.js';
import './contrib/mobileRelay/electron-browser/paradisMobileLinkMetrics.contribution.js';
import './contrib/mobileRelay/electron-browser/paradisMobileViewportBanner.contribution.js';
import './contrib/mobileRelay/electron-browser/paradisMobileDoNotDisturbSync.contribution.js';
import './contrib/browserMirror/electron-browser/paradisBrowserMirrorSpike.contribution.js';
import './contrib/remoteHosts/electron-browser/paradisRemoteHostBrowser.js';
// 2 画面のファイル転送（このマシン ⇄ このウィンドウの接続先）。アクティビティバー左下のボタンは
// アクティビティバーが作られる前に登録する必要があるので、ここでの読み込みに頼る
import './contrib/fileTransfer/electron-browser/paradisFileTransfer.contribution.js';
import './contrib/paradisSettings/electron-browser/paradisSettingsDialog.contribution.js';
// 統合のモーダルの「権限」の領域（散らばった許可と macOS の権限を 1 か所で見る）
import './contrib/permissions/electron-browser/paradisPermissions.contribution.js';
import './contrib/usageDashboard/electron-browser/paradisUsageDashboard.contribution.js';
import './contrib/ccusage/electron-browser/paradisCcusage.contribution.js';
import './contrib/rtk/electron-browser/paradisRtk.contribution.js';
import './contrib/sessionResume/electron-browser/paradisSessionResume.contribution.js';
import './contrib/sessionResume/electron-browser/paradisAgentLaunchCapture.contribution.js';
import './contrib/sessionResume/electron-browser/paradisRemoteOpenCodeCliVerifier.contribution.js';
import './contrib/agentActivity/electron-browser/paradisSessionIndex.contribution.js';
import './contrib/githubMetrics/electron-browser/paradisGithubMetrics.contribution.js';
import './contrib/codexTerminalTitle/electron-browser/paradisCodexTerminalTitle.contribution.js';
import './contrib/codexAccounts/electron-browser/paradisCodexAccounts.contribution.js';
import './contrib/agentLiveWindow/electron-browser/paradisAgentLiveWindow.contribution.js';
import './contrib/agentInsights/electron-browser/paradisAgentInsights.contribution.js';
import './contrib/agentInsights/electron-browser/paradisContextUsage.contribution.js';
import './contrib/browserLiveWindow/electron-browser/paradisBrowserLiveWindow.contribution.js';
import './contrib/browserZoomIndicator/electron-browser/paradisBrowserZoomIndicator.contribution.js';
import './contrib/browserViewport/electron-browser/paradisBrowserViewport.contribution.js';
import './contrib/browserNewTab/electron-browser/paradisBrowserNewTab.contribution.js';
import './contrib/browserDesignMode/electron-browser/paradisDesignMode.contribution.js';
import './contrib/healthBeacon/electron-browser/paradisHealthBeacon.contribution.js';
import './contrib/heapSnapshot/electron-browser/paradisHeapSnapshot.contribution.js';
import './contrib/resourceMonitor/electron-browser/paradisSystemUsage.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisRemoteDefaultWorkspace.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisRemoteAgentTunnel.contribution.js';
// SSH の窓で本家の Copilot のエージェントホストを既定で起動しない（IAgentHostEnablementService の差し替え）
import './contrib/remoteCopilot/electron-browser/paradisRemoteCopilot.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisRemoteAgentHooks.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentHooksSettings.contribution.js';
import './contrib/agentBrowser/electron-browser/paradisAgentHookReplay.contribution.js';
import './contrib/agentHookTrust/electron-browser/paradisCodexHookTrust.contribution.js';
import './contrib/agentModelCatalog/electron-browser/paradisAgentModelCatalog.contribution.js';
import './contrib/agentIde/electron-browser/paradisAgentIde.contribution.js';
import './contrib/scheduledRuns/electron-browser/paradisScheduledRuns.contribution.js';
import './contrib/taskBoard/electron-browser/paradisTaskBoardBridgeWindow.contribution.js';
import './contrib/taskBoard/electron-browser/paradisTaskBoardEntry.contribution.js';
// 「タスク」の画面（GitHub の Issue・PR の一覧。src/vs/paradis/contrib/tasks/ 参照）
import './contrib/tasks/electron-browser/paradisTasks.contribution.js';
import './contrib/skillsManager/electron-browser/paradisSkillsManager.contribution.js';
import { registerParadisRemoteTranscriptMirrorContribution } from './contrib/mobileRelay/electron-browser/paradisRemoteTranscriptMirror.contribution.js';

registerParadisRemoteTranscriptMirrorContribution();
import './contrib/remoteTerminals/electron-browser/paradisRemoteTerminalShutdown.contribution.js';
import './contrib/ptyDaemon/electron-browser/paradisPtyDaemonStatusBar.contribution.js';
import './contrib/ptyDaemon/electron-browser/paradisPtyHandover.contribution.js';
import './contrib/ptyDaemon/electron-browser/paradisPtyDaemonShutdown.contribution.js';
import './contrib/updateTerminals/electron-browser/paradisUpdateTerminals.contribution.js';
import './contrib/updateTerminals/electron-browser/paradisStaleRemoteServer.contribution.js';
import './contrib/ptyDaemon/electron-browser/paradisTerminalScreens.contribution.js';
import './contrib/ptyDaemon/electron-browser/paradisReattachDiagnostics.contribution.js';
import './contrib/terminalCloseCleanup/electron-browser/paradisTerminalCloseCleanupQuit.contribution.js';
import './contrib/terminalRenderer/electron-browser/paradisRenderRepair.contribution.js';
import './contrib/terminalIme/browser/paradisTerminalImeInputGate.contribution.js';
import './contrib/unfocusedDimming/electron-browser/paradisUnfocusedDimming.contribution.js';
import './contrib/terminalResumeBanner/electron-browser/paradisTerminalResumeBanner.contribution.js';
import './contrib/agentChat/electron-browser/paradisAgentChat.contribution.js';
import './contrib/agentChat/electron-browser/paradisApprovalScreenSettle.contribution.js';
import './contrib/agentChat/electron-browser/paradisAntigravityPromptCard.contribution.js';
import './contrib/claudeMod/electron-browser/paradisClaudeModConfigDir.contribution.js';
import './contrib/computerUse/electron-browser/paradisComputerUseApproval.contribution.js';
import './contrib/computerUse/electron-browser/paradisComputerUseStatus.contribution.js';
import './contrib/computerUse/electron-browser/paradisComputerUseActivity.contribution.js';
import './contrib/agentTabTitle/electron-browser/paradisClaudeTabTitlePin.contribution.js';
import './contrib/editorDownload/electron-browser/paradisEditorDownload.contribution.js';
import './contrib/tabId/electron-browser/paradisTabId.contribution.js';
// Q592: ターミナルの本文とタブの右クリックの項目（エージェントの節・下に分割・リセット・タブの色の丸など）
import './contrib/terminalEditorMenu/electron-browser/paradisTerminalContextMenu.contribution.js';
// Q592-5: ターミナルの右クリックの「別の Agent に引き継ぐ」「Agent セッションをフォーク」
import './contrib/terminalEditorMenu/electron-browser/paradisTerminalAgentSession.contribution.js';
import './contrib/workspaceSwitch/electron-browser/paradisWorkspacesNativeWindowActivity.js';
// Q570: the editor tab strip's "+ ⌄" opens the fork's launcher (terminal, browser, Markdown, agents)
import './contrib/tabLauncher/electron-browser/paradisTabLauncher.contribution.js';
// メニューのアイコン・危険の赤（ターミナル・タブ・エディタの右クリック。HTML のメニューのときだけ。Q575-9 段階 2）
import './contrib/menuIcons/electron-browser/paradisContextMenuService.js';
// G-05: スペース・タブ・エージェントを 1 つの検索で移る（既定のキーは付けない）
import './contrib/crossJump/electron-browser/paradisCrossJump.contribution.js';
// G-02: ソース管理の失敗（git の操作の失敗・マージの衝突）を今のスペースのエージェントに直させる
import './contrib/scmAgentFix/electron-browser/paradisScmAgentFix.contribution.js';
// G-01: 差分の行にメモを付け、まとめて今のスペースのエージェントへ送る
import './contrib/diffReviewNotes/electron-browser/paradisDiffReviewNotes.contribution.js';
// ポートパネルの「張り直す」（SSH の窓で転送が一覧に残ったまま繋がらなくなったときの逃げ道）
import './contrib/portReforward/electron-browser/paradisPortReforward.contribution.js';
// para-browser MCP のポートの転送の道具（SSH の窓の転送の一覧・追加・停止・張り直し・片付け。変える操作は毎回確認）
import './contrib/portTools/electron-browser/paradisPortTools.contribution.js';
// ポートパネルの「…」: 番号を揃えて張り直す・動いていない転送を外す・CSV の書き出しと取り込み
import './contrib/portTools/electron-browser/paradisPortPanelActions.contribution.js';
// Q599: ファイル・フォルダの右クリックの共通の項目（ダウンロード・パスのコピー・ターミナルで開く・エージェントへ送る など）を足りない場所に足す
import './contrib/fileMenus/electron-browser/paradisFileMenus.contribution.js';
// HTML のファイルのタブとエクスプローラーの右クリックに「既定のブラウザーで開く」（「統合ブラウザーで開く」の隣）
import './contrib/openInDefaultBrowser/electron-browser/paradisOpenInDefaultBrowser.contribution.js';
// para-browser MCP の資料のツール（list_docs・adopt_doc）のウィンドウ側: ペインのスペースのフォルダ、ファイルの有無、引き取りの確認
import './contrib/agentDocs/electron-browser/paradisAgentDocs.contribution.js';
import './contrib/agentDocs/electron-browser/paradisDocComments.contribution.js';
// プレビューの「編集中」の印（Claude Code が書き換えようとしている資料の場所）
import './contrib/agentDocs/electron-browser/paradisDocEditing.contribution.js';
// 資料のコメントを、持ち主のエージェントのペインへ貼って Enter（届けてよいかは shared process が決める）
import './contrib/agentDocs/electron-browser/paradisDocCommentDelivery.contribution.js';
// 左サイドバーの「資料」ビュー（エージェントが作った資料の一覧）と、利用者がプレビューで開いた資料の登録
import './contrib/agentDocs/electron-browser/paradisAgentDocsView.contribution.js';
// コマンドで書かれた資料（html・md）を、開いているフォルダのファイルの変化から拾って資料の台帳へ知らせる
import './contrib/agentDocs/electron-browser/paradisAgentDocsWatch.contribution.js';
// 見つからなくなった資料を同じスペースの中の移動先へ追従させ、7 日見つからないままの資料を一覧から外す
import './contrib/agentDocs/electron-browser/paradisAgentDocsRelocate.contribution.js';
// プロセス エクスプローラー: 内蔵ブラウザのタブ・webview の描画プロセスに名前を付け、正しいメモリ（macOS は footprint）を出す。「Markdown としてコピー／保存」（伏せた形）
import './contrib/processSnapshot/electron-browser/paradisProcessSnapshot.contribution.js';
// 音声エージェント（試験中）の別ウィンドウ「声」とタイトルバーのボタン（試験の機能がオンの間だけ出す）
import './contrib/voiceAgent/electron-browser/paradisVoiceAgentWindow.contribution.js';
// 見張りの台帳（「終わったら教えて」「30 分後に教えて」）がなったとき、窓の 1 つが通知の読み上げと OS の通知を出す
import './contrib/watches/electron-browser/paradisWatchDelivery.contribution.js';
