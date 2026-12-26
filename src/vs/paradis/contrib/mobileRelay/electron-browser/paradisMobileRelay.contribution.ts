/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { localize, localize2 } from '../../../../nls.js';
import * as dom from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { timeout } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensions.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../../workbench/services/statusbar/browser/statusbar.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisTerminalIdentityService } from '../browser/paradisTerminalIdentityService.js';
import { encodeQrCode, qrToSvg } from '../common/paradisQrCode.js';
import { IParadisSpaceNotesService } from '../../workspaceSwitch/common/paradisSpaceNotes.js';
import { IParadisSpaceSectionsService } from '../../workspaceSwitch/common/paradisSpaceSections.js';
import { IParadisWorkspaceSectionsService } from '../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { IParadisAgentStatusStore, IParadisTerminalScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisConfirmedAgentPanes, IParadisGitResult, IParadisMobileRelayService, IParadisMobileStatus, PARADIS_MOBILE_ENABLED_KEY, PARADIS_MOBILE_PC_NAME_KEY, PARADIS_MOBILE_RELAY_CHANNEL, PARADIS_MOBILE_RELAY_URL_KEY, paradisMobileWindowRoute } from '../common/paradisMobileRelay.js';
import { ParadisMobilePairingDialog, ParadisPairingCloseGuard } from './paradisMobilePairingDialog.js';
import { PARADIS_MOBILE_CONNECT_DEVICE_COMMAND_ID, PARADIS_MOBILE_OPEN_COMMAND_ID, PARADIS_MOBILE_RETRY_STORE_COMMAND_ID, PARADIS_MOBILE_REVOKE_DEVICE_COMMAND_ID } from './paradisMobileEditorInput.js';
import { ParadisMobileWorkspaceProvider } from './paradisMobileWorkspaceProvider.js';
import { ParadisMobileWebrtcStreamer } from './paradisMobileWebrtcStreamer.js';
import { ParadisMobileBrowserScopeSync } from './paradisMobileBrowserScopeSync.js';
import { ParadisAgentTerminalHintParser, paradisShouldAcceptAgentTerminalHint } from '../common/paradisAgentTerminalHints.js';
import { Channels } from '../common/paradisMobileProtocol.js';
import { paradisInteractiveAgentCommand, paradisResolveRunningAgentCommand } from '../common/paradisAgentCliCommand.js';
import { ParadisCcusageClient } from '../../ccusage/electron-browser/paradisCcusageClient.js';
// PARA-PATCH: RTK節約データのモバイル配信
import { ParadisRtkClient } from '../../rtk/electron-browser/paradisRtkClient.js';
import { ParadisLimitsMonitorClient } from '../../limitsMonitor/electron-browser/paradisLimitsMonitorClient.js';
import { PARADIS_CODEX_MOBILE_RESET_READ_DEADLINE_MS, ParadisCodexMobileLimitsFields } from '../../codexAccounts/electron-browser/paradisCodexMobileLimitsFields.js';
import { paradisReadLimitsHiddenAccounts } from '../../limitsMonitor/common/paradisLimitsHiddenAccounts.js';
import { paradisMobileLimitsSnapshot } from '../common/paradisMobileLimitsScope.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ParadisGithubMetricsClient } from '../../githubMetrics/electron-browser/paradisGithubMetricsClient.js';
import { ParadisResourceMonitorClient } from '../../resourceMonitor/electron-browser/paradisResourceMonitorClient.js';
import { ParadisSpaceDiskClient } from '../../spaceDisk/electron-browser/paradisSpaceDiskClient.js';
import { IParadisPresetService } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { paradisCreateWorktreeHeadless, paradisGetSwitchableClaudeModels, paradisGetWorktreeCreateForm, paradisLaunchAgentInWorkspace } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { paradisChannelHostResolver } from '../../workspaceSwitch/electron-browser/paradisWorktreeGitChannelClient.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IParadisMobileWindowHost, paradisIsMachineIdHash, paradisResolveMobileWindowHost } from '../common/paradisMobileHost.js';
import { PARADIS_HOST_MACHINE_ID_HASH_COMMAND, PARADIS_HOST_RESOURCES_CHANNEL } from '../../resourceMonitor/common/paradisResourceMonitor.js';
import { Schemas } from '../../../../base/common/network.js';
import { PARADIS_REMOTE_SEARCH_CHANNEL } from '../common/paradisRemoteSearch.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { PARADIS_GET_PR_STATUSES_COMMAND_ID } from '../../workspaceSwitch/electron-browser/paradisCreateWorktree.contribution.js';
import { IParadisPrStatus, PARADIS_WORKTREE_GIT_CHANNEL } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { IParadisMobileWindowLease, PARADIS_MOBILE_WINDOW_LEASE_CHANNEL, ParadisMobileWindowLeaseClient } from '../common/paradisMobileWindowLease.js';
import { ParadisAgentCommandDeliveryCoordinator, paradisShouldRetireAgentToken } from '../common/paradisAgentCommandLifecycle.js';
import { ParadisAgentTerminalRecoveryTracker } from '../common/paradisAgentTerminalRecovery.js';
import { ParadisTerminalInputModeGuard } from '../common/paradisTerminalArmedInputModes.js';
import { IParadisAgentTerminalHintConsumer, paradisCreateAgentTerminalHintConsumer, paradisCreateTerminalOutputConsumer } from '../common/paradisTerminalOutputHotPath.js';
import { setParadisDiagnosticCorrelationTag } from '../../sentry/common/paradisSentryDiagnostics.js';
import { ParadisMobilePcFocusHeartbeatCoordinator } from './paradisMobilePcFocusHeartbeat.js';
import { ParadisMobileRelayRendererLifecycle } from './paradisMobileRelayRendererLifecycle.js';
import { ParadisRemoteCodexRolloutDiscovery } from './paradisRemoteCodexRolloutDiscovery.js';
import { paradisRemoteCodexHomes } from '../../agentHookTrust/browser/paradisRemoteCodexHomes.js';
import { ParadisMobileBackgroundThrottlingKeeper, paradisCreateMobileBackgroundThrottlingKeeper } from './paradisMobileBackgroundThrottling.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
// モバイルの scm / fs の新しい種類を別ファイルで受ける処理（登録表。W2-17）
import './paradisMobileRequestHandlerRegistrations.js';
import { IParadisDialogService, paradisNotifyConfirmation } from '../../confirmDialog/browser/paradisDialogService.js';

const STATUSBAR_ID = 'paradis.mobile.relay';
/** PCフォーカス状態のハートビート間隔。shared process側のTTL（WINDOW_FOCUS_TTL_MS=90秒）より十分短く保つ。 */
const PC_FOCUS_HEARTBEAT_INTERVAL_MS = 25_000;
/** SSH の接続先の機械の印を聞く回数と間隔（接続の確立待ちで失敗したときだけ聞き直す）。 */
const REMOTE_MACHINE_ID_ATTEMPTS = 3;
const REMOTE_MACHINE_ID_RETRY_MS = 30_000;

/**
 * renderer 側のモバイルリレー contribution。
 * - shared process のリレーサービス(IPC)へ接続
 * - ペアリングコマンド + SAS確認ダイアログ
 * - 接続状態のステータスバー表示（押すと「モバイル」のタブを開く）
 * - ParadisMobileWorkspaceProvider を通じて state/term を提供
 */
class ParadisMobileRelayContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.paradisMobileRelay';

	// ペアリングコマンド(Action2)から到達するための参照。1ウィンドウ1インスタンス。
	static instance: ParadisMobileRelayContribution | undefined;

	private readonly service: IParadisMobileRelayService;
	private readonly provider: ParadisMobileWorkspaceProvider;
	/** SSH の接続先の機械の印（{@link loadRemoteMachineIdHash}）。聞けるまでは undefined。 */
	private remoteMachineIdHash: { readonly authority: string; readonly hash: string } | undefined;
	private readonly statusbarEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	/** 相関タグを設定済みの deviceId（同じ値で毎回ハッシュし直さないため）。 */
	private correlationDeviceId: string | undefined;
	private readonly terminalHintListeners = this._register(new DisposableMap<number, DisposableStore>());
	private readonly terminalHintConsumers = new Map<number, IParadisAgentTerminalHintConsumer>();
	/** 落ちたエージェントが残した入力モードを戻す見張り（エージェントを起動したターミナルだけ）。 */
	private readonly inputModeGuards = this._register(new DisposableMap<number, ParadisTerminalInputModeGuard>());
	private readonly terminalHintTokens = new Map<number, string>();
	private readonly terminalPaneTokens = new Map<number, string>();
	private readonly agentCommandsByInstance = new Map<number, { readonly token: string; readonly commandLine: string }>();
	private agentCommandCoordinator: ParadisAgentCommandDeliveryCoordinator | undefined;
	private readonly windowLeasePromise: Promise<IParadisMobileWindowLease>;
	private readonly rendererReadyPromise: Promise<void>;
	private previousOnlineMobiles = 0;
	/** このウィンドウで案内済みの「鍵と台帳を読めない」理由（同じ理由で何度も出さない）。 */
	private announcedStoreProblem: IParadisMobileStatus['storeProblem'];
	private readonly backgroundThrottling: ParadisMobileBackgroundThrottlingKeeper;
	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@ILogService private readonly logService: ILogService,
		@IParadisWorkspaceSwitchService workspaceSwitchService: IParadisWorkspaceSwitchService,
		@ITerminalService terminalService: ITerminalService,
		@ITerminalGroupService terminalGroupService: ITerminalGroupService,
		@ITerminalEditorService terminalEditorService: ITerminalEditorService,
		@IParadisTerminalScopeService terminalScopeService: IParadisTerminalScopeService,
		@IParadisWorktreeService worktreeService: IParadisWorktreeService,
		@IParadisSpaceNotesService spaceNotesService: IParadisSpaceNotesService,
		@IParadisAgentStatusStore private readonly agentStatusStore: IParadisAgentStatusStore,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IFileService fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILanguageService languageService: ILanguageService,
		@IExtensionService extensionService: IExtensionService,
		@IThemeService themeService: IThemeService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IParadisTerminalIdentityService terminalIdentityService: IParadisTerminalIdentityService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IHostService private readonly hostService: IHostService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@ICommandService commandService: ICommandService,
		@IParadisPresetService presetService: IParadisPresetService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@ILabelService private readonly labelService: ILabelService,
		@IChatService chatService: IChatService,
		@IStorageService storageService: IStorageService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
		@IParadisWorkspaceSectionsService workspaceSectionsService: IParadisWorkspaceSectionsService,
		@IParadisSpaceSectionsService spaceSectionsService: IParadisSpaceSectionsService,
	) {
		super();
		// モバイルがオンラインの間は、隠れたウィンドウでもモバイルの要求の処理を間引かせない
		this.backgroundThrottling = this._register(paradisCreateMobileBackgroundThrottlingKeeper(this.nativeHostService, chatService));

		ParadisMobileRelayContribution.instance = this;
		this._register({ dispose: () => { if (ParadisMobileRelayContribution.instance === this) { ParadisMobileRelayContribution.instance = undefined; } } });

		this.service = ProxyChannel.toService<IParadisMobileRelayService>(sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL));
		const windowSession = generateUuid();
		this.windowLeasePromise = new ParadisMobileWindowLeaseClient(mainProcessService.getChannel(PARADIS_MOBILE_WINDOW_LEASE_CHANNEL))
			.claim(windowSession)
			.then(lease => {
				if (lease === undefined) {
					throw new Error('Electron Main did not issue a mobile Renderer lease');
				}
				return lease;
			});
		let markRendererReady!: () => void;
		this.rendererReadyPromise = new Promise<void>(resolve => { markRendererReady = resolve; });
		let markTerminalStateReady!: () => void;
		const terminalStateReady = new Promise<void>(resolve => { markTerminalStateReady = resolve; });
		let agentPanesSyncChain = Promise.resolve();
		const withWindowLease = <T>(callback: (lease: IParadisMobileWindowLease) => Promise<T>): Promise<T> => this.withWindowLease(callback);
		const withCurrentRendererLease = <T>(callback: (lease: IParadisMobileWindowLease) => Promise<T>): Promise<T> => this.withCurrentRendererLease(callback);
		// SSH の接続先で動く Codex の rollout を、hook が届かなくても接続先のディスクから見つける
		const remoteAuthority = this.remoteAgentService.getConnection()?.remoteAuthority;
		const remoteCodexDiscovery = remoteAuthority?.startsWith('ssh-remote+') === true
			? this._register(new ParadisRemoteCodexRolloutDiscovery({
				fileService,
				resolveCodexHomes: () => paradisRemoteCodexHomes(this.remoteAgentService),
				report: (token, remotePath, commandStartedAt) => withCurrentRendererLease(lease => this.service.noteRemoteAgentTranscript(lease, token, remoteAuthority, remotePath, commandStartedAt)),
				// 写しはモバイルのためのもの。モバイル連携が無効なら探さない
				isActive: () => this.isEnabled(),
			}))
			: undefined;
		if (remoteCodexDiscovery !== undefined) {
			this._register(this.configurationService.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration(PARADIS_MOBILE_ENABLED_KEY) && !this.isEnabled()) {
					remoteCodexDiscovery.stopAll();
				}
			}));
		}

		// ウィンドウを閉じるとき、terminal leaseと同時にこのsessionのペイン対応表も破棄する。
		this._register({ dispose: () => { withWindowLease(lease => this.service.removeTerminalWindow(lease)).catch(() => { }); } });

		// PC操作中はスマホのバナーを抑制する機能（pcFocusQuiet）用に、このウィンドウの
		// フォーカス状態を shared process へ報告する。
		//
		// ここは paradisNotificationTrigger の抑制判定（paradisIsWorkbenchWindowFocused）とは
		// 意味が違うので、意図的に hostService.hasFocus のままにしている。あちらは「その
		// ターミナルを見ているか」だが、こちらは「PCの前に居るか」。補助ウィンドウ（別窓に
		// 出したエディタ、エージェント・ライブウィンドウ）で作業している間もPCの前には
		// 居るので、スマホを鳴らす必要はない。
		// イベント駆動の即時報告に加え、定期ハートビートでも再送する
		// （shared process側はWINDOW_FOCUS_TTL_MSより古い報告を無視する。rendererがクラッシュ等で
		// disposeを経ずに落ちても、このハートビートが途絶えることで自然に「フォーカス無し」に
		// 復帰させ、通知が恒久的にサイレント抑制され続けることを防ぐ）。
		//
		// フォーカスだけでは足りない: macOSは画面をロックしてもディスプレイをスリープさせても
		// ウィンドウのフォーカスが外れないため、席を外している間ずっと「PC操作中」に見える。
		// この抑制は既定オンなので、それは「離席中こそ鳴ってほしい」通知を恒久的に潰すことになる。
		//
		// 離席の判定にOSのアイドル時間を使う。renderer内の操作イベントで代用してはいけない:
		// workbench の `IUserActivityService` は mousedown/keydown/touchstart しか見ず、しかも
		// `withProgress` が実行中ずっと active ロックを保持するため、長時間走る拡張が1つあるだけで
		// 「操作中」に張り付く。`getSystemIdleTime()` はOSが持つ本物の無操作時間なので、
		// バックグラウンド処理では動かず、画面ロックもディスプレイスリープも正しく積算される。
		const focusHeartbeat = this._register(new ParadisMobilePcFocusHeartbeatCoordinator({
			heartbeatIntervalMs: PC_FOCUS_HEARTBEAT_INTERVAL_MS,
			isVisiblyFocused: () => !mainWindow.document.hidden && this.hostService.hasFocus,
			getSystemIdleTime: () => this.nativeHostService.getSystemIdleTime(),
			resolveCurrentRendererLease: () => withCurrentRendererLease(async lease => lease),
			resolveWindowLease: () => withWindowLease(async lease => lease),
			setPcFocus: (lease, focused) => this.service.setPcFocus(lease, focused),
			setSharedProcessEnabled: enabled => this.service.setEnabled(enabled),
			onDidLockScreen: this.nativeHostService.onDidLockScreen,
			onDidUnlockScreen: this.nativeHostService.onDidUnlockScreen,
			onDidChangeFocus: listener => this.hostService.onDidChangeFocus(() => listener()),
			onDidChangeVisibility: listener => dom.addDisposableListener(mainWindow.document, 'visibilitychange', () => listener()),
			onError: (operation, error) => this.logService.warn(`[paradisMobileRelay] ${operation} failed`, error),
		}));

		// ccusage ダッシュボードデータ取得（PC版と同じ shared process 経由のクライアントを再利用する）
		const ccusageClient = instantiationService.createInstance(ParadisCcusageClient);
		// PARA-PATCH: RTK節約データのモバイル配信（PC版のRTKダッシュボードと同じクライアントを再利用する）
		const rtkClient = instantiationService.createInstance(ParadisRtkClient);
		// AIリミット(Rate Limit)スナップショット取得（PC版タイトルバーのリミットモニターと同じクライアント）
		const limitsClient = instantiationService.createInstance(ParadisLimitsMonitorClient);
		// Codex の使用中アカウント（active）とリセットの残り・1件ごとの期限（resetCredits）を任意項目として足す（既存の項目は変えない）。
		// リセットは要求のたびに読む（3分のキャッシュつき）ので、PC で使用量パネルを開いていなくても届く
		const codexLimitsFields = instantiationService.createInstance(ParadisCodexMobileLimitsFields, PARADIS_CODEX_MOBILE_RESET_READ_DEADLINE_MS);
		// GitHub API利用状況取得（PC版のGitHub API Usageダッシュボードと同じクライアント）
		const githubClient = instantiationService.createInstance(ParadisGithubMetricsClient);
		// PC本体のCPU/メモリ/ディスク取得（PC版タイトルバーのリソースモニタと同じクライアント）
		const resourceMonitorClient = instantiationService.createInstance(ParadisResourceMonitorClient);
		const spaceDiskClient = instantiationService.createInstance(ParadisSpaceDiskClient);
		// git 実行・find/grep とも、モバイルから触っているスペースが SSH 接続先にあるなら
		// そちらの REH サーバーへ、手元にあるなら shared process へ振り分ける。
		// unresolved: 'reject' — 別ホストの古い登録や未接続中の vscode-remote スペースを、
		// 手元へ流してはいけない（同じ絶対パスの手元リポジトリへ誤って git commit する事故になる。
		// PR状態のような読み取り専用チャネルの既定 'local' とは意図的に区別している）。
		const gitHostResolver = instantiationService.invokeFunction(accessor => paradisChannelHostResolver(accessor, PARADIS_WORKTREE_GIT_CHANNEL, 'reject'));
		const searchHostResolver = instantiationService.invokeFunction(accessor => paradisChannelHostResolver(accessor, PARADIS_REMOTE_SEARCH_CHANNEL, 'reject'));

		const createProvider = () => this._register(new ParadisMobileWorkspaceProvider(
			frame => { withCurrentRendererLease(lease => this.service.sendFrame(lease, frame.ch, frame.ws, frame.mobileId, frame.payload)).catch(err => this.logService.warn('[paradisMobileRelay] sendFrame failed', err)); },
			mainWindow.vscodeWindowId,
			workspaceSwitchService,
			terminalService,
			terminalGroupService,
			terminalEditorService,
			terminalScopeService,
			worktreeService,
			spaceNotesService,
			agentStatusStore,
			this.logService,
			fileService,
			environmentService,
			languageService,
			extensionService,
			themeService,
			sharedProcessService,
			uri => {
				if (uri.scheme === Schemas.file) {
					return true;
				}
				if (uri.scheme !== Schemas.vscodeRemote) {
					return false;
				}
				const connection = this.remoteAgentService.getConnection();
				return connection !== null && uri.authority.toLowerCase() === connection.remoteAuthority.toLowerCase();
			},
			(repoUri, args) => {
				const host = gitHostResolver(repoUri);
				if (!host) {
					return Promise.reject(new Error('This workspace is not reachable from this window.'));
				}
				return host.channel.call<IParadisGitResult>('runGit', [host.path(repoUri), args]);
			},
			paneTokenService,
			terminalIdentityService,
			state => { withWindowLease(lease => this.service.syncTerminalWindow(lease, state)).then(markTerminalStateReady, err => this.logService.warn('[paradisMobileRelay] syncTerminalWindow failed', err)); },
			(revision, entries) => {
				const sync = agentPanesSyncChain.then(() => terminalStateReady).then(() => withWindowLease(lease => this.service.syncAgentPanes(lease, revision, entries)));
				agentPanesSyncChain = sync.catch(() => { /* 次のsnapshotは継続する */ });
				return sync;
			},
			(mobileId, operationId, status) => withWindowLease(lease => this.service.completeTerminalOperation(lease, mobileId, operationId, status)),
			(mobileId, requestId, token, epoch) => withWindowLease(lease => this.service.claimAgentAction(mobileId, requestId, token, epoch, lease)),
			(mobileId, requestId, token, epoch, terminalId) => withWindowLease(lease => this.service.continueAgentInteraction(mobileId, requestId, token, epoch, terminalId, lease)),
			(mobileId, requestId, token, outcome) => withWindowLease(lease => this.service.finalizeAgentInteraction(mobileId, requestId, token, outcome, lease)),
			(mobileId, requestId, token, epoch, terminalId) => withWindowLease(lease => this.service.validateAgentAction(mobileId, requestId, token, epoch, terminalId, lease)),
			(root, query, maxResults, dir) => {
				const host = searchHostResolver(root);
				if (!host) {
					return Promise.reject(new Error('This workspace is not reachable from this window.'));
				}
				return host.channel.call<{ files: string[]; truncated: boolean }>('searchFiles', [host.path(root), query, maxResults, ...(dir !== undefined ? [dir] : [])]);
			},
			(root, query, maxResults, dir) => {
				const host = searchHostResolver(root);
				if (!host) {
					return Promise.reject(new Error('This workspace is not reachable from this window.'));
				}
				return host.channel.call<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }>('searchText', [host.path(root), query, maxResults, ...(dir !== undefined ? [dir] : [])]);
			},
			bypassCache => ccusageClient.fetchDashboard(bypassCache),
			(ownerId, active) => ccusageClient.setDashboardWarmLease(ownerId, active),
			bypassCache => rtkClient.fetchDashboard(bypassCache),
			// SSH のウィンドウの Claude は、接続先のいまのログインだけ（スマホは表示するだけで切り替えない）。
			// PC の使用量のパネルで隠したアカウントは、送るたびに台帳を読んで除く（パネルと同じ判定）
			async (bypassCache, claudeFromLocal) => paradisMobileLimitsSnapshot(
				await codexLimitsFields.addTo(await limitsClient.getSnapshot(bypassCache, claudeFromLocal, true)),
				paradisReadLimitsHiddenAccounts(storageService),
			),
			bypassCache => githubClient.getSnapshot(bypassCache),
			// worktree（スペース）作成。実体はヘッドレス版のPC作成ダイアログ相当処理
			options => instantiationService.invokeFunction(paradisGetWorktreeCreateForm, options),
			() => instantiationService.invokeFunction(paradisGetSwitchableClaudeModels),
			request => instantiationService.invokeFunction(paradisCreateWorktreeHeadless, request),
			// 既存スペースへのエージェント起動（モバイルのホーム＋ボタン）
			// 起動したペインの識別子（ペイントークンを含む）はモバイルへ渡さないので捨てる
			async request => { await instantiationService.invokeFunction(paradisLaunchAgentInWorkspace, request); },
			// PR 状態はPC版 Workspaces ビューと同じコマンド経由（gh 実行は shared process へ委譲）
			// コマンドは UriComponents[] を期待する。文字列パス（fsPath 等）をそのまま渡すと
			// URI.revive がパースに失敗する（このバグで PR 状態がずっと出ていなかった）。
			// URI.prototype.toJSON() は自身をそのまま返すだけなので、この map の役目は
			// 「URI を渡す」ことそのもの（文字列を渡さないこと）であり、変換の意味はない。
			(uris, activeUris) => commandService.executeCommand<Record<string, IParadisPrStatus>>(PARADIS_GET_PR_STATUSES_COMMAND_ID, uris.map(uri => uri.toJSON()), activeUris.map(uri => uri.toJSON())),
			// モバイルの「システム」画面。PC版タイトルバーのCPU/RAMモニタと同じクライアントを再利用し、
			// ホストマシン全体の使用量とPara Code内訳をまとめて返す
			(force, history) => resourceMonitorClient.getMobileReport(force, history),
			// スペースごとのディスク使用量。計測は shared process で1時間ごとに走っているので、
			// ここは基本的に温まったキャッシュを返すだけになる
			bypassCache => spaceDiskClient.measure(bypassCache),
			(ownerId, active, cancellation) => spaceDiskClient.setWarmLease(ownerId, active, cancellation),
			// コマンドプリセット。PC版のピン留めボタンと同じサービスをそのまま使う
			// （定義の解決も実行経路も1つに保ち、PCとスマホで挙動が割れないようにする）
			presetService,
			// モバイルからの添付は、エージェントが実際に動いている側（SSH 接続中は接続先）へ置く
			this.remoteAgentService,
			// 「接続先セグメント」(rtk/ccusage/rate limit/GitHub API)向け。SSH接続中は remoteAuthority から
			// ホストラベルを解決する。拡張機能のフォーマッタ登録が遅れて届く間、getHostLabel は authority
			// をそのまま返す（未整形）ので、その場合は undefined を渡して paradisResolveMobileWindowHost の
			// フォールバック整形に任せる（下の onDidChangeFormatters 購読で、フォーマッタが届いたら再送する）。
			() => this.resolveWindowHost(),
			// 登録表（paradisMobileRequestHandlers.ts）で受ける新しい種類へ、サービスと送信元モバイルの capability を渡す
			{
				invokeFunction: fn => instantiationService.invokeFunction(fn),
				getMobileCapabilities: mobileId => this.service.getMobileCapabilities(mobileId),
				getMobileWireVersion: mobileId => this.service.getMobileWireVersion(mobileId),
			},
			// 「スペース」の一覧のセクション（state.sections.v1）
			{ workspaceSections: workspaceSectionsService, spaceSections: spaceSectionsService },
		));
		const rendererLifecycle = new ParadisMobileRelayRendererLifecycle(
			focusHeartbeat,
			createProvider,
			this.isEnabled(),
		);
		this.provider = rendererLifecycle.provider;
		// Codex の自動の continue（モデルが混み合って止まったターン）の引き受けと断りを、このウィンドウの lease を添えて伝える
		this.provider.setCodexAutoContinueReporter((token, requestId, phase) => withWindowLease(lease => this.service.reportCodexAutoContinue(token, requestId, phase, lease)));
		// 初回同期。この push の完了が terminalStateReady（=markRendererReady の前提）を
		// 解決するため、無変化打ち切りの対象にしない。
		this.provider.pushState(true);
		// SSH接続先のホストラベルは、対応する拡張機能（open-remote-ssh 等）のフォーマッタ登録が
		// 起動後に遅れて届く。`resolveWindowHost` は届く前は authority のままの値を返しているので、
		// 届いた時点で再送し、モバイルの「接続先セグメント」の表示名を整形済みへ差し替える。
		// 起動時に複数回発火しうるため、他のイベントと同じく100ms集約（pushStateSoon）に乗せる。
		this._register(this.labelService.onDidChangeFormatters(() => this.provider.pushStateSoon()));
		// SSH の接続先の機械の印（モバイルが使用量を合計するとき、接続先が別にペアリングしたPCと同じ機械かを
		// 見分ける）。接続先へ1度だけ聞き、届いたら再送する。
		void this.loadRemoteMachineIdHash();
		this._register(this.service.onDidRequestAgentPaneSync(request => {
			withCurrentRendererLease(async lease => {
				if (lease.windowId === request.windowId
					&& lease.windowSession === request.windowSession
					&& lease.rendererGeneration === request.rendererGeneration) {
					await this.provider.syncAgentPaneRegistry();
					// shared process が対応表を受け取り直したので、受け付けられずに待っている通知をすぐ送り直す
					this.agentCommandCoordinator?.kick();
				}
			}).catch(err => this.logService.warn('[paradisMobileRelay] requested agent pane sync failed', err));
		}));
		Promise.all([terminalStateReady, this.provider.initialAgentPanesReady]).then(
			() => {
				markRendererReady();
				// 準備が整う前に検知したコマンドの通知は受け付けられずに待っているので、すぐ送り直す
				this.agentCommandCoordinator?.kick();
			},
			err => this.logService.warn('[paradisMobileRelay] initial renderer state sync failed', err),
		);
		// shared process側では、daemon利用時にhookプロセスがターミナル固有envを継承できなくても、
		// shell integration後の鮮度検証済みtranscript探索で実在セッションを確定できる。
		// その確定結果をホーム一覧のagentフラグへ反映する。
		let confirmedAgentPanesRevision = -1;
		// スマホのホームと、PC側の「動いているエージェント」一覧へ、同じ根拠を配る。
		// 一覧は本来 hook 由来の状態だけを見ているが、WSL のディストロの中で動いている
		// エージェントからは hook が届かない。そのままだと「スマホには出ているのに
		// PC の一覧は空」という食い違いになる（ssh の先で動いているぶんは、記録が
		// 相手のディスクにあるので、そもそもこの経路に乗らない）。
		const confirmedTokens = new Set<string>();
		const publishDiscoveredAgentPanes = () => this.agentStatusStore.setDiscoveredAgentPaneTokens(confirmedTokens);
		const applyConfirmedAgentPanes = (state: IParadisConfirmedAgentPanes) => {
			// リビジョンは shared process の寿命ローカルで 0 から採番される。あちらが落ちて
			// 上がり直すと巻き戻るので、単調増加だけを見ていると以後の更新を全部捨ててしまい、
			// ウィンドウを再読み込みするまで表示が凍る。巻き戻りは再起動とみなして追従する。
			if (state.revision < confirmedAgentPanesRevision) {
				confirmedAgentPanesRevision = -1;
			}
			if (state.revision > confirmedAgentPanesRevision) {
				confirmedAgentPanesRevision = state.revision;
				this.provider.setConfirmedAgentPaneTokens(state.tokens);
				// 一覧へ足すのは hook が届かない場所のぶんだけ。hook が正常に働く環境では
				// 従来どおり hook 由来の状態だけを根拠にする（弱い根拠を持ち込むと、外部の
				// ターミナルで動かしているエージェントを取り違えて並べてしまう）。
				confirmedTokens.clear();
				for (const token of state.tokensOutsideHookReach) {
					confirmedTokens.add(token);
				}
				publishDiscoveredAgentPanes();
			}
		};
		this._register(this.service.onDidChangeConfirmedAgentPanes(applyConfirmedAgentPanes));
		this.service.getConfirmedAgentPanes()
			// 在庫スナップショットなので購読イベントより古いことがある。巻き戻りを再起動と
			// みなす判定と噛み合うと、古い集合で上書きしてしまうため、まだ何も受けていない
			// ときだけ適用する。
			.then(state => { if (confirmedAgentPanesRevision === -1) { applyConfirmedAgentPanes(state); } })
			.catch(err => this.logService.warn('[paradisMobileRelay] confirmed agent terminals initial sync failed', err));

		// エージェントCLI (`claude` / `codex`) コマンドの実行開始を shell integration で検知し、
		// shared process のセッション探索を前倒しするトリガーとして通知する。起動の確定情報には
		// 使わない (探索側の鮮度ガードで `claude --help` 等の空振りは自然に弾かれる)。
		// hookがまだ届かない環境 (Codex の hook 未trust等) での検知の主経路になる。
		this.agentCommandCoordinator = this._register(new ParadisAgentCommandDeliveryCoordinator({
			syncRegistry: async () => this.provider.syncAgentPaneRegistry(),
			onProvisionalChange: (token, active) => {
				this.provider.setProvisionalAgentPaneToken(token, active);
				this.updateTerminalHintTracking();
			},
			onGenerationEnded: token => {
				for (const [instanceId, running] of this.agentCommandsByInstance) {
					if (running.token === token) {
						this.agentCommandsByInstance.delete(instanceId);
						this.terminalHintConsumers.get(instanceId)?.reset();
					}
				}
			},
		}));
		this._register({
			dispose: () => {
				for (const consumer of this.terminalHintConsumers.values()) {
					consumer.dispose();
				}
				this.terminalHintConsumers.clear();
				this.terminalHintTokens.clear();
				this.terminalPaneTokens.clear();
				this.agentCommandsByInstance.clear();
			}
		});
		const detectAgentCommand = (instance: ITerminalInstance, commandLine: string) => {
			const paneToken = this.provider.getPaneTokenForTerminalHint(instance.instanceId);
			const running = paradisResolveRunningAgentCommand(commandLine, paneToken);
			if (running === undefined) { return; }
			const { paneToken: runningPaneToken, commandLine: normalizedCommandLine, command } = running;
			const cwd = instance.capabilities.get(TerminalCapability.CommandDetection)?.cwd;
			this.agentCommandCoordinator?.start(runningPaneToken, normalizedCommandLine, generation => withCurrentRendererLease(lease => this.service.notifyAgentCliCommand(
				// `codex fork X` は mode 'fork' と X を渡す（受け手は X を元の会話として扱い、X そのものには結ばない）
				lease, runningPaneToken, generation, normalizedCommandLine, command.agent, command.mode, cwd, command.cwd, command.sessionId ?? command.forkedFromId,
			)));
			this.agentCommandsByInstance.set(instance.instanceId, { token: runningPaneToken, commandLine: normalizedCommandLine });
			if (command.agent === 'codex' && cwd !== undefined) {
				// `codex -C <dir>` の作業ディレクトリは、シェルの cwd から見たもの（接続先は POSIX）
				const codexCwd = command.cwd === undefined ? cwd : command.cwd.startsWith('/') ? command.cwd : `${cwd.replace(/\/+$/, '')}/${command.cwd}`;
				remoteCodexDiscovery?.start(runningPaneToken, codexCwd, command.mode, command.sessionId);
			}
			this.terminalPaneTokens.set(instance.instanceId, runningPaneToken);
			this.inputModeGuardFor(instance)?.commandStarted();
		};
		const finishAgentCommand = (instance: ITerminalInstance, commandLineValue: string, exitCode?: number) => {
			const commandLine = commandLineValue.trim();
			if (paradisInteractiveAgentCommand(commandLine) === undefined) { return; }
			// 133;D でシェルに戻ったと分かったので、落ちたエージェントが残した入力モードを戻す
			this.inputModeGuards.get(instance.instanceId)?.commandFinished(exitCode);
			const running = this.agentCommandsByInstance.get(instance.instanceId);
			const paneToken = this.provider.getPaneTokenForTerminalHint(instance.instanceId) ?? running?.token;
			if (paneToken === undefined) { return; }
			// Ctrl+Z で止めただけ（シェルの終了コードが 128 + SIGSTOP・SIGTSTP・SIGTTIN・SIGTTOU。macOS と Linux で番号が違う）
			// なら、許可待ち・質問中は解かない（`fg` で同じ画面に戻る）
			const suspended = exitCode !== undefined && exitCode >= 145 && exitCode <= 150;
			if (!suspended) {
				remoteCodexDiscovery?.stop(paneToken);
			}
			this.agentCommandCoordinator?.finish(paneToken, commandLine, generation => withCurrentRendererLease(lease => this.service.notifyAgentCliCommandFinished(lease, paneToken, generation, suspended)));
		};
		const recoveryTracker = this._register(new ParadisAgentTerminalRecoveryTracker(
			() => this.provider.getAllTerminalInstancesForAgentRecovery(),
			{
				getAuthorityKey: instance => this.provider.getPaneTokenForTerminalHint(instance.instanceId),
				onCommandExecuted: detectAgentCommand,
				onCommandFinished: finishAgentCommand,
			},
		));
		const reconcileTerminalTracking = () => {
			recoveryTracker.reconcile();
			this.updateTerminalHintTracking();
		};
		// 永続ターミナル再接続ではCommandDetectionよりpane token復元が遅い場合がある。
		// token割当時に実行中コマンドを再評価し、起動済みAgentの取りこぼしを回収する。
		this._register(paneTokenService.onDidChange(() => {
			for (const [instanceId, token] of this.terminalPaneTokens) {
				const reverseOwner = paneTokenService.getInstanceForToken(token);
				if (reverseOwner === instanceId) {
					continue;
				}
				this.terminalPaneTokens.delete(instanceId);
				this.agentCommandsByInstance.delete(instanceId);
				this.terminalHintConsumers.get(instanceId)?.reset();
				if (reverseOwner === undefined) {
					this.agentCommandCoordinator?.disposeToken(token);
				}
			}
			reconcileTerminalTracking();
		}));
		// panel park/unparkはgroup event、editor park/unparkはscope switch完了、通常生成/破棄は
		// terminal service eventでexact authority集合へ収束させる。capability add/removeはtrackerが
		// 各live instanceへ直接一度だけ購読する。
		this._register(terminalService.onDidCreateInstance(reconcileTerminalTracking));
		this._register(terminalService.onDidDisposeInstance(instance => {
			const discoveryToken = this.terminalPaneTokens.get(instance.instanceId) ?? this.agentCommandsByInstance.get(instance.instanceId)?.token;
			if (discoveryToken !== undefined) {
				remoteCodexDiscovery?.stop(discoveryToken);
			}
			this.cleanupTerminalTracking(instance);
			reconcileTerminalTracking();
		}));
		this._register(terminalGroupService.onDidChangeGroups(reconcileTerminalTracking));
		this._register(workspaceSwitchService.onDidSwitchScope(reconcileTerminalTracking));
		this._register(agentStatusStore.onDidChangeAgentStatuses(() => this.updateTerminalHintTracking()));
		reconcileTerminalTracking();

		// モバイルのブラウザのページ一覧をスペースで絞るための台帳（browser.space.v1）。shared process は
		// このウィンドウの lease を terminal state の初回同期で知るので、それを待ってから送る。
		// モバイル機能を無効にしている間は作らない（全ウィンドウで台帳を作って送り続けないため）。
		const browserScopeSync = this._register(new MutableDisposable<ParadisMobileBrowserScopeSync>());
		const updateBrowserScopeSync = () => {
			if (!this.isEnabled()) {
				browserScopeSync.clear();
			} else if (browserScopeSync.value === undefined) {
				browserScopeSync.value = instantiationService.createInstance(
					ParadisMobileBrowserScopeSync,
					snapshot => terminalStateReady.then(() => withWindowLease(lease => this.service.syncBrowserScopes(lease, snapshot))),
				);
			}
		};
		updateBrowserScopeSync();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_MOBILE_ENABLED_KEY)) {
				updateBrowserScopeSync();
			}
		}));

		// WebRTCミラーのストリーマ（browser チャネルの webrtc-* シグナリングを処理）。
		const webrtcStreamer = this._register(new ParadisMobileWebrtcStreamer(
			frame => { withCurrentRendererLease(lease => this.service.sendFrame(lease, frame.ch, frame.ws, frame.mobileId, frame.payload)).catch(err => this.logService.warn('[paradisMobileRelay] webrtc sendFrame failed', err)); },
			this.logService,
		));
		// shared process が復号したモバイル→PCフレームを provider へ。
		// browser チャネルは webrtc シグナリングだけが renderer に転送されてくる
		// （それ以外の browser 要求は shared process 内で処理される）。
		this._register(this.service.onInboundFrame(([ch, ws, seq, payload, mobileId]) => {
			if ((ch === Channels.Agent || ch === Channels.Terminal || ch === Channels.Scm || ch === Channels.Fs || ch === Channels.Browser)
				&& ws !== undefined) {
				void this.windowLeasePromise.then(lease => {
					if (ws === paradisMobileWindowRoute(lease.windowId, lease.windowSession, lease.rendererGeneration)) {
						if (ch === Channels.Browser) {
							webrtcStreamer.handleInbound({ ch, ws, seq, payload, mobileId });
						} else {
							this.provider.handleInbound({ ch, ws, seq, payload, mobileId });
						}
					}
				}).catch(err => this.logService.warn('[paradisMobileRelay] inbound route lease failed', err));
				return;
			}
			if (ch === Channels.Browser) {
				webrtcStreamer.handleInbound({ ch, ws, seq, payload, mobileId });
				return;
			}
			this.provider.handleInbound({ ch, ws, seq, payload, mobileId });
		}));

		// 接続状態をステータスバーに反映。オンラインのモバイルが0になったら端末購読を解放。
		// 0 → 非0 に転じた（新規ペアリングに限らず、PC再起動後の自動再接続なども含む）
		// 瞬間には、そのモバイルはまだ最新状態を持っていないため改めて1回 push する。
		this._register(this.service.onDidChangeStatus(status => {
			this.renderStatusbar(status);
			this.provider.setMobileOnline(status.onlineMobiles > 0);
			if (status.onlineMobiles === 0) {
				this.provider.detachAll();
				webrtcStreamer.stopAll();
			} else if (status.onlineMobiles < this.previousOnlineMobiles) {
				// 何台か減った。どのモバイルが落ちたかはここまで届かない（件数しか来ない）ため、
				// 落ちた端末の「画面幅に合わせる」申告だけを外すことができない。放置すると
				// 死んだ端末の細い寸法がPTYを縛り続けるので、いったん全部PC側の寸法へ戻す。
				// まだ見ているモバイルは、次に寸法を申告し直した時点で再び効く（安全側に倒す）。
				this.provider.clearAllTerminalViewports();
			} else if (this.previousOnlineMobiles === 0) {
				// 繋がったモバイルはまだ何も持っていないので、内容が同一でも必ず送る。
				this.provider.pushState(true);
			}
			this.previousOnlineMobiles = status.onlineMobiles;
		}));

		// ペアリング成立時に通知 + 状態を1回送る。
		this._register(this.service.onPairingEvent(() => { /* ダイアログ側で処理。ここではno-op */ }));

		// shared process を現在の設定で初期化。
		const enabled = this.isEnabled();
		const relayUrl = this.configurationService.getValue<string>(PARADIS_MOBILE_RELAY_URL_KEY);
		this.initialize(enabled, relayUrl);
		this.syncPcName();

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_MOBILE_PC_NAME_KEY)) {
				this.syncPcName();
			}
			if (e.affectsConfiguration(PARADIS_MOBILE_ENABLED_KEY)) {
				const enabled = this.isEnabled();
				rendererLifecycle.setEnabled(enabled);
				if (!enabled) {
					this.provider.detachAll();
					// ペイン同期を止めるので shared process からの更新はもう来ない。ここで
					// 自分で掃除しないと、無効にした直後の一覧に項目が残り続ける。
					this.agentStatusStore.setDiscoveredAgentPaneTokens(new Set());
				}
				this.updateTerminalHintTracking();
				// 有効/無効の切り替えは shared process の状態変化を待たずに即座に表示へ反映する
				// （無効化直後の項目消去・有効化直後の項目表示を確実にするため）。
				this.service.getStatus().then(status => this.renderStatusbar(status)).catch(() => { /* ignore */ });
			}
		}));

		this.service.getStatus().then(status => this.renderStatusbar(status)).catch(() => { /* ignore */ });
	}

	private isEnabled(): boolean {
		return this.configurationService.getValue<boolean>(PARADIS_MOBILE_ENABLED_KEY) === true;
	}

	/**
	 * このウィンドウの接続先（ローカル/SSHリモート等）。モバイルの「接続先セグメント」
	 * (rtk/ccusage/rate limit/GitHub API) 向け。`getHostLabel` は対応するフォーマッタ
	 * （open-remote-ssh 等の拡張機能が起動後に登録）が届くまで authority をそのまま返すため、
	 * その場合は未整形とみなして undefined を渡し、`paradisResolveMobileWindowHost` 側の
	 * フォールバック整形に任せる。
	 */
	private resolveWindowHost(): IParadisMobileWindowHost {
		const connection = this.remoteAgentService.getConnection();
		if (connection === null) {
			return paradisResolveMobileWindowHost(undefined, undefined);
		}
		const rawLabel = this.labelService.getHostLabel(Schemas.vscodeRemote, connection.remoteAuthority);
		const machineIdHash = this.remoteMachineIdHash?.authority === connection.remoteAuthority ? this.remoteMachineIdHash.hash : undefined;
		return paradisResolveMobileWindowHost(connection.remoteAuthority, rawLabel === connection.remoteAuthority ? undefined : rawLabel, machineIdHash);
	}

	/**
	 * SSH の接続先の機械の印を聞く。この版より古い接続先は答えない（Method not found）ので、そのときは
	 * 印を載せない（モバイルは「同じ機械か分からない」として扱う）。届く前の失敗（接続の確立待ち等）だけ
	 * 間隔を空けて数回聞き直す。
	 */
	private async loadRemoteMachineIdHash(): Promise<void> {
		const connection = this.remoteAgentService.getConnection();
		if (connection === null) {
			return;
		}
		for (let attempt = 0; attempt < REMOTE_MACHINE_ID_ATTEMPTS; attempt++) {
			if (attempt > 0) {
				await timeout(REMOTE_MACHINE_ID_RETRY_MS);
			}
			if (this._store.isDisposed) {
				return;
			}
			try {
				const hash = await connection.getChannel(PARADIS_HOST_RESOURCES_CHANNEL).call<unknown>(PARADIS_HOST_MACHINE_ID_HASH_COMMAND);
				if (this._store.isDisposed || !paradisIsMachineIdHash(hash)) {
					return;
				}
				this.remoteMachineIdHash = { authority: connection.remoteAuthority, hash };
				this.provider.pushStateSoon();
				return;
			} catch (error) {
				const message = (error as Error | undefined)?.message ?? '';
				if (message.includes(PARADIS_HOST_MACHINE_ID_HASH_COMMAND)) {
					return;
				}
				this.logService.trace('[paradisMobileRelay] could not read the machine id of the remote host', error);
			}
		}
	}

	/**
	 * モバイルのPC一覧に出す表示名を shared process へ渡す。空欄のときのホスト名への
	 * フォールバックは shared process 側が行う（renderer からはホスト名を読めない）。
	 */
	private syncPcName(): void {
		const configured = this.configurationService.getValue<string>(PARADIS_MOBILE_PC_NAME_KEY);
		this.service.setPcName(typeof configured === 'string' ? configured : undefined)
			.catch(err => this.logService.warn('[paradisMobileRelay] setPcName failed', err));
	}

	private withWindowLease<T>(callback: (lease: IParadisMobileWindowLease) => Promise<T>): Promise<T> {
		return this.windowLeasePromise.then(callback);
	}

	private withCurrentRendererLease<T>(callback: (lease: IParadisMobileWindowLease) => Promise<T>): Promise<T> {
		return this.rendererReadyPromise.then(() => this.windowLeasePromise).then(callback);
	}

	private updateTerminalHintTracking(): void {
		const desired = new Map<number, { readonly instance: ITerminalInstance; readonly token: string }>();
		if (this.isEnabled()) {
			for (const instance of this.provider.getAllTerminalInstancesForAgentRecovery()) {
				const token = this.provider.getPaneTokenForTerminalHint(instance.instanceId);
				if (token !== undefined && paradisShouldAcceptAgentTerminalHint(true, token, this.provider.isTerminalHintActive(token))) {
					desired.set(instance.instanceId, { instance, token });
				}
			}
		}
		for (const instanceId of [...this.terminalHintListeners.keys()]) {
			if (desired.get(instanceId)?.token !== this.terminalHintTokens.get(instanceId)) {
				this.stopTerminalHints(instanceId);
			}
		}
		for (const { instance, token } of desired.values()) {
			this.trackTerminalHints(instance, token);
		}
	}

	private trackTerminalHints(instance: ITerminalInstance, paneToken: string): void {
		if (this.terminalHintListeners.has(instance.instanceId) && this.terminalHintTokens.get(instance.instanceId) === paneToken) {
			return;
		}
		this.stopTerminalHints(instance.instanceId);
		const parser = new ParadisAgentTerminalHintParser();
		this.terminalHintTokens.set(instance.instanceId, paneToken);
		const store = new DisposableStore();
		const hintConsumer = paradisCreateAgentTerminalHintConsumer(parser, hint => {
			this.withCurrentRendererLease(lease => this.service.notifyAgentTerminalHint(lease, instance.instanceId, hint)).catch(err => this.logService.trace('[paradisMobileRelay] terminal hint failed', String(err)));
		});
		this.terminalHintConsumers.set(instance.instanceId, hintConsumer);
		store.add(hintConsumer);
		store.add(instance.onData(paradisCreateTerminalOutputConsumer(undefined, hintConsumer.accept)!));
		store.add(instance.onDisposed(() => this.cleanupTerminalTracking(instance)));
		this.terminalHintListeners.set(instance.instanceId, store);
	}

	private stopTerminalHints(instanceId: number): void {
		this.terminalHintTokens.delete(instanceId);
		this.terminalHintListeners.deleteAndDispose(instanceId);
		this.terminalHintConsumers.delete(instanceId);
	}

	private cleanupTerminalTracking(instance: ITerminalInstance): void {
		const instanceId = instance.instanceId;
		const paneToken = this.terminalPaneTokens.get(instanceId)
			?? this.agentCommandsByInstance.get(instanceId)?.token
			?? this.paneTokenService.getTokenForInstance(instanceId);
		if (paneToken !== undefined && paradisShouldRetireAgentToken(instanceId, this.paneTokenService.getInstanceForToken(paneToken))) {
			this.agentCommandCoordinator?.disposeToken(paneToken);
		}
		this.agentCommandsByInstance.delete(instanceId);
		this.terminalPaneTokens.delete(instanceId);
		this.stopTerminalHints(instanceId);
		this.inputModeGuards.deleteAndDispose(instanceId);
	}

	/**
	 * エージェントを起動したターミナルに、入力モードの見張りを掛ける（最初の1回だけ）。
	 * 133;C の処理の中で呼ばれるので、この後に届くエージェントの出力から見張れる。
	 */
	private inputModeGuardFor(instance: ITerminalInstance): ParadisTerminalInputModeGuard | undefined {
		const existing = this.inputModeGuards.get(instance.instanceId);
		if (existing) {
			return existing;
		}
		const raw = instance.xterm?.raw;
		if (!raw) {
			return undefined;
		}
		const guard = new ParadisTerminalInputModeGuard(raw, sequence => {
			this.logService.info(`[paradisMobileRelay] reset input modes left by an agent in terminal ${instance.instanceId}: ${JSON.stringify(sequence)}`);
		});
		this.inputModeGuards.set(instance.instanceId, guard);
		return guard;
	}

	private async initialize(enabled: boolean, relayUrl: string | undefined): Promise<void> {
		try {
			await this.service.initialize(enabled, relayUrl);
			// オンラインになったら状態を1回 push（設定変更での再初期化を含むので必ず送る）。
			this.provider.pushState(true);
			// 初期化完了時点の状態でステータスバーを描き直す。onDidChangeStatus は状態が
			// 「変化」したときしか発火しないため、shared process が既に目的の状態だった場合に
			// 初回描画を取りこぼさないよう、ここでも明示的に反映する（件3: 表示が出ない対策）。
			const status = await this.service.getStatus();
			this.renderStatusbar(status);
			// 既にモバイルが接続済みだった場合（ウィンドウリロード直後など）、
			// onDidChangeStatus が発火しなくても PR ポーリングを開始できるようにする
			this.provider.setMobileOnline(status.onlineMobiles > 0);
		} catch (err) {
			this.logService.warn('[paradisMobileRelay] initialize failed', err);
		}
	}

	/**
	 * renderer 側の計装（モバイル発のターミナル作成など）にもPC⇄モバイルの相関IDを付ける。
	 *
	 * shared process では同じ値をリレーサービスが設定しているが、tag はプロセスごとに独立
	 * しているため、renderer で起きた事象は相関IDを持たないままだった。deviceId は status に
	 * 載っているのでここで拾える。生の deviceId ではなくハッシュ断片だけを送る（PC/モバイル
	 * 双方と同じ規則: SHA-256 先頭8桁）。
	 */
	private applyDiagnosticCorrelation(deviceId: string | undefined): void {
		if (deviceId === undefined || this.correlationDeviceId === deviceId) {
			return;
		}
		this.correlationDeviceId = deviceId;
		crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceId)).then(digest => {
			const hex = Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
			setParadisDiagnosticCorrelationTag('para.pairing', hex.slice(0, 8));
		}).catch(() => { /* 相関IDは補助情報なので失敗しても機能に影響しない */ });
	}

	private renderStatusbar(status: IParadisMobileStatus): void {
		// 状態の変化・設定の切り替え・初期化のどれもここを通るので、背景スロットリングの要否もここで決め直す
		this.backgroundThrottling.update(this.isEnabled(), status);
		this.applyDiagnosticCorrelation(status.deviceId);
		this.announceStoreProblem(status);
		// 表示可否は「設定でリレーが有効か」だけで決める。shared process の state に依存すると、
		// 初期化前・再接続中・ウィンドウリロード直後などに一瞬 'disabled'/'disconnected' が
		// 返ってきた時に項目が消えてしまう（「接続状態表示が出ない時がある」の原因）。
		// リレーが有効な間は常に項目を出し、現在の接続状態はラベル側で表す。
		if (!this.isEnabled()) {
			this.statusbarEntry.clear();
			return;
		}
		const online = status.onlineMobiles > 0;
		let label: string;
		let icon: string;
		let tooltip = localize('paradis.mobile.statusbar.tooltip', "Para Code Mobile のリレー接続状態。クリックで「モバイル」のタブを開きます。");
		// 認証切れは待っても復帰しない（再ペアリングが要る）。「切断中」と同じ見た目にすると
		// 30秒ごとに切断中↔接続中…を往復するだけで、何をすればよいか分からなかった。
		if (status.storeProblem === 'unreadable' || status.storeProblem === 'undecryptable') {
			label = localize('paradis.mobile.statusbar.storeUnreadable', "モバイル: 鍵を読み込めません");
			icon = '$(warning)';
			tooltip = status.storeProblem === 'undecryptable'
				? localize('paradis.mobile.statusbar.storeUndecryptableTooltip', "保存したペアリングの鍵を復号できないため、接続を止めています。キーチェーンへのアクセスを許可してから Para Code を再起動するか、クリックして「モバイル」のタブからペアリングし直してください。")
				: localize('paradis.mobile.statusbar.storeUnreadableTooltip', "保存したペアリングの鍵を読み込めないため、接続を止めています。クリックして「モバイル」のタブから読み込み直すか、ペアリングし直してください。");
		} else if (status.unauthorized === true) {
			label = localize('paradis.mobile.statusbar.unauthorized', "モバイル: 再ペアリングが必要");
			icon = '$(warning)';
			tooltip = localize('paradis.mobile.statusbar.unauthorizedTooltip', "リレーがこのPCの資格情報を受け付けませんでした。クリックして「モバイル」のタブから再度ペアリングしてください。");
		} else if (status.state === 'online') {
			label = online
				? localize('paradis.mobile.statusbar.active', "モバイル接続中 ({0})", status.onlineMobiles)
				: localize('paradis.mobile.statusbar.ready', "モバイル待機中");
			icon = '$(radio-tower)';
		} else if (status.state === 'disconnected') {
			label = localize('paradis.mobile.statusbar.disconnected', "モバイル切断中");
			icon = '$(debug-disconnect)';
		} else {
			label = localize('paradis.mobile.statusbar.connecting', "モバイル接続中…");
			icon = '$(sync~spin)';
		}
		const entry = {
			name: localize('paradis.mobile.statusbar.name', "Para Code Mobile"),
			text: `${icon} ${label}`,
			ariaLabel: label,
			tooltip,
			command: PARADIS_MOBILE_OPEN_COMMAND_ID,
		};
		if (this.statusbarEntry.value) {
			this.statusbarEntry.value.update(entry);
		} else {
			this.statusbarEntry.value = this.statusbarService.addEntry(entry, STATUSBAR_ID, StatusbarAlignment.RIGHT, 47);
		}
	}

	/**
	 * 保存した鍵とペアリング台帳を読めなかったことを、理由が変わったときに一度だけ知らせる。
	 * 以前は黙って作り直していたので、スマホが全部外れた理由が利用者には分からなかった。
	 * 通知を出すのはウィンドウ1つだけ（shared process が役を1回だけ渡す）。
	 */
	private announceStoreProblem(status: IParadisMobileStatus): void {
		const problem = status.storeProblem;
		if (problem === undefined) {
			this.announcedStoreProblem = undefined;
			return;
		}
		if (problem === this.announcedStoreProblem || !this.isEnabled()) {
			return;
		}
		this.service.claimStoreProblemNotice(problem).then(claimed => {
			if (!claimed) {
				return;
			}
			this.announcedStoreProblem = problem;
			this.showStoreProblemNotice(problem, status.pairedDevices.length);
		}).catch(err => this.logService.warn('[paradisMobileRelay] store problem notice failed', err));
	}

	private showStoreProblemNotice(problem: NonNullable<IParadisMobileStatus['storeProblem']>, pairedDevices: number): void {
		const repair = { label: localize('paradis.mobile.storeRepair', "ペアリングし直す"), run: () => { void this.runPairing(); } };
		if (problem === 'corrupt') {
			this.notificationService.prompt(
				Severity.Warning,
				localize('paradis.mobile.storeCorrupt', "モバイル連携の保存データが壊れていたため、別名で退避しました。モバイルデバイスをペアリングし直してください。"),
				[{ label: localize('paradis.mobile.storeCorrupt.pair', "ペアリングする"), run: () => { void this.runPairing(); } }],
			);
			return;
		}
		if (problem === 'undecryptable') {
			// macOS の safeStorage（Chromium の OSCrypt）は、キーチェーンから鍵を取れなかった結果を
			// プロセスが終わるまで覚えていて、二度と問い合わせない（components/os_crypt の DeriveKey）。
			// 復号は main プロセスで行うので、読み直すには Para Code ごと再起動するしかない。
			this.notificationService.prompt(
				Severity.Warning,
				localize('paradis.mobile.storeUndecryptable', "モバイル連携の鍵を復号できないため、接続を止めています。キーチェーンへのアクセスを許可してから Para Code を再起動してください（再起動するまで読み直せません）。直らない場合はペアリングし直してください（接続済みのモバイル {0} 台はすべて解除されます）。", pairedDevices),
				[{ label: localize('paradis.mobile.storeRestart', "再起動"), run: () => { void this.hostService.restart(); } }, repair],
			);
			return;
		}
		this.notificationService.prompt(
			Severity.Warning,
			localize('paradis.mobile.storeUnreadable', "モバイル連携の保存データを読み込めないため、接続を止めています。再試行するか、ペアリングし直してください（接続済みのモバイルはすべて解除されます）。"),
			[{ label: localize('paradis.mobile.storeRetry', "再試行"), run: () => { void this.retryStoreLoad(); } }, repair],
		);
	}

	/** 読めなかった鍵と台帳を読み直す（通知の「再試行」と、タブのお知らせの「読み込み直す」）。 */
	async retryStoreLoad(): Promise<void> {
		try {
			await this.service.retryLoadState();
		} catch (err) {
			this.logService.warn('[paradisMobileRelay] retry of the pairing state failed', err);
		}
		const status = await this.service.getStatus();
		if (status.storeProblem === 'unreadable' || status.storeProblem === 'undecryptable') {
			// 同じ理由のままなら通知は出し直さないので、結果だけ伝える。
			this.notificationService.warn(status.storeProblem === 'undecryptable'
				? localize('paradis.mobile.storeRetryFailedRestart', "まだ読み込めません。キーチェーンへのアクセスを許可してから Para Code を再起動するか、ペアリングし直してください。")
				: localize('paradis.mobile.storeRetryFailed', "まだ読み込めません。保存データのファイルの権限を確かめるか、ペアリングし直してください。"));
		}
	}

	/** ペアリングフロー（コマンドから呼ばれる）。 */
	async runPairing(): Promise<void> {
		// 有効化されていなければ先に有効化する。
		if (!this.isEnabled()) {
			await this.configurationService.updateValue(PARADIS_MOBILE_ENABLED_KEY, true);
		}

		// 保存した鍵を読めないまま新しい鍵を作ると、その鍵でペアリングした端末が全部外れる。
		// 黙って作り直さず、退避して作り直すことに同意を取る。
		const storeStatus = await this.service.getStatus();
		if (storeStatus.storeProblem === 'unreadable' || storeStatus.storeProblem === 'undecryptable') {
			const { confirmed } = await this.paradisDialogService.confirm({
				destructive: true,
				type: 'warning',
				message: localize('paradis.mobile.discardStore', "モバイル連携の鍵を作り直しますか？"),
				detail: storeStatus.pairedDevices.length > 0
					? localize('paradis.mobile.discardStoreDetail', "保存した鍵を読み込めません。作り直すと、接続済みのモバイル {0} 台はすべて解除され、各端末で再ペアリングが必要になります。読めなかったデータは消さずに別名で残します。", storeStatus.pairedDevices.length)
					: localize('paradis.mobile.discardStoreDetailEmpty', "保存した鍵を読み込めません。作り直してからペアリングします。読めなかったデータは消さずに別名で残します。"),
				primaryButton: localize('paradis.mobile.discardStoreConfirm', "作り直す"),
			});
			if (!confirmed) {
				return;
			}
			try {
				await this.service.discardUnreadableState();
			} catch (err) {
				this.notificationService.error(localize('paradis.mobile.discardStoreFailed', "読み込めなかったデータを退避できなかったため、作り直しを中止しました: {0}", String(err)));
				return;
			}
		}

		// リレーがこのPCの資格情報を拒否している場合、同じ資格情報のままでは何度試しても
		// 失敗する。登録をやり直すしかないが、それは接続済みモバイルを全て失う操作なので
		// 明示的に同意を取る（2台目を追加するつもりの操作で既存端末を失わせない）。
		let resetRegistration = false;
		const status = await this.service.getStatus();
		if (status.unauthorized === true) {
			const { confirmed } = await this.paradisDialogService.confirm({
				destructive: true,
				type: 'warning',
				message: localize('paradis.mobile.resetRegistration', "このPCの登録をやり直しますか？"),
				detail: status.pairedDevices.length > 0
					? localize('paradis.mobile.resetRegistrationDetail', "リレーが現在の資格情報を受け付けていません。登録をやり直すと、接続済みのモバイル {0} 台はすべて解除され、各端末で再ペアリングが必要になります。", status.pairedDevices.length)
					: localize('paradis.mobile.resetRegistrationDetailEmpty', "リレーが現在の資格情報を受け付けていません。登録をやり直してから、あらためてペアリングします。"),
				primaryButton: localize('paradis.mobile.resetRegistrationConfirm', "登録をやり直す"),
			});
			if (!confirmed) {
				return;
			}
			resetRegistration = true;
		}

		let session;
		try {
			session = await this.service.beginPairing(resetRegistration);
		} catch (err) {
			this.notificationService.error(localize('paradis.mobile.pairFailed', "ペアリングを開始できませんでした: {0}", String(err)));
			return;
		}

		// QR を小さいモーダルで表示（QR生成は自前の paradisQrCode.ts、依存ゼロ）。
		// ペアリング成立/失敗でモーダルは自動で閉じる。
		const pairingPanel = this.openPairingPanel(session.deviceId, session.pairingUri, session.expiresAt);
		// 成立も失敗もしないまま小窓が閉じられたら（閉じるボタン・Esc・別のモーダル）、待ち受けを取り消す。
		// 取り消さないと、期限（5 分）まで待ち受けが残る。確認コードのダイアログが出ている間は、その答えに任せる。
		const pairingFlow = new ParadisPairingCloseGuard();

		// SAS確認を待つ。onPairingEvent の 'awaiting-approval' で確認ダイアログを出す。
		// awaiting-approval を受けてもリスナーは維持する（confirm dialog 表示中に届く
		// paired/failed まで拾い切る必要があるため）。一連のペアリングフローの終端
		// （paired または failed）でのみ clear する。
		const pairingListener = this._register(new MutableDisposable());
		if (pairingPanel) {
			const closed = pairingPanel.onDidClose(() => {
				closed.dispose();
				if (pairingFlow.shouldCancelOnClose()) {
					pairingListener.clear();
					void this.service.cancelPairing(session.pairId);
				}
			});
			// 期限が切れた小窓の「新しい QR を作る」: 切れた待ち受けを取り消してから閉じ、接続をやり直す
			const requested = pairingPanel.onDidRequestNewCode(async () => {
				requested.dispose();
				if (pairingFlow.shouldCancelOnClose()) {
					pairingListener.clear();
					await this.service.cancelPairing(session.pairId).catch(err => this.logService.warn('[paradisMobileRelay] failed to cancel the expired pairing', err));
				}
				pairingPanel.dispose();
				await this.runPairing();
			});
		}
		pairingListener.value = this.service.onPairingEvent(async event => {
			// 別のウィンドウや、やり直した後の別のペアリングの知らせには応えない
			if (event.pairId !== session.pairId) {
				return;
			}
			if (event.kind === 'awaiting-approval') {
				pairingFlow.beginConfirm();
				// スマホからの求めは窓が後ろにあっても来るので、Dock で知らせる（フォーカスは奪わない）
				paradisNotifyConfirmation(this.hostService, mainWindow);
				const { confirmed } = await this.paradisDialogService.confirm({
					// スマホから求められた承認なので、Enter では通さない
					focusCancel: true,
					type: 'info',
					message: localize('paradis.mobile.confirmSas', "モバイルデバイス「{0}」を接続しますか？", event.proposedName),
					detail: localize('paradis.mobile.confirmSasDetail', "モバイルアプリに表示されている確認コードが次の6桁と一致することを確認してください:\n\n    {0}\n\n一致しない場合は接続を拒否してください（第三者による中間者攻撃の可能性があります）。", event.sasCode),
					primaryButton: localize('paradis.mobile.approve', "接続を承認"),
					cancelButton: localize('paradis.mobile.reject', "拒否"),
				});
				if (confirmed) {
					// 承認した時点で決着とみなす。成立の知らせが届く前に小窓を閉じても、承認を取り消さない
					pairingFlow.settle();
					try {
						await this.service.approvePairing(event.pairId);
					} catch (err) {
						this.logService.warn('[paradisMobileRelay] failed to approve the pairing', err);
						pairingListener.clear();
						pairingPanel?.dispose();
						this.service.cancelPairing(session.pairId).catch(error => this.logService.warn('[paradisMobileRelay] failed to cancel the pairing', error));
						this.notificationService.error(localize('paradis.mobile.approveFailed', "モバイルデバイス「{0}」を接続できませんでした。QR コードの期限が切れたか、リレーとの接続が切れています。もう一度ペアリングを始めて、新しい QR コードを読み取ってください。", event.proposedName));
					}
				} else {
					pairingFlow.endConfirm();
					await this.service.cancelPairing(session.pairId);
				}
			} else if (event.kind === 'paired') {
				pairingFlow.settle();
				pairingListener.clear();
				pairingPanel?.dispose();
				// ペアリング直後の端末は何も持っていないので必ず送る。
				this.provider.pushState(true);
				this.notificationService.info(localize('paradis.mobile.paired', "モバイルデバイス「{0}」を接続しました。", event.deviceName));
			} else if (event.kind === 'failed') {
				pairingFlow.settle();
				pairingListener.clear();
				pairingPanel?.dispose();
				this.notificationService.warn(localize('paradis.mobile.pairFailed2', "ペアリングに失敗しました: {0}", event.reason));
			}
		});
	}

	/** ペアリングの QR を小さいモーダルで開く。失敗時はダイアログにフォールバック。 */
	private openPairingPanel(deviceId: string, pairingUri: string, expiresAt: number): ParadisMobilePairingDialog | undefined {
		try {
			const svg = qrToSvg(encodeQrCode(pairingUri), 6);
			return this.instantiationService.createInstance(ParadisMobilePairingDialog, svg, pairingUri, expiresAt);
		} catch (err) {
			// QR生成/表示に失敗した場合はURIテキストのダイアログにフォールバック
			this.logService.warn('[paradisMobileRelay] failed to open pairing QR dialog', err);
			this.dialogService.info(
				localize('paradis.mobile.pairingTitle', "モバイルデバイスを接続"),
				localize('paradis.mobile.pairingDetail', "Para Code Mobile アプリを開き、次のリンクを読み取るか貼り付けてください。5分間有効です。\n\nデバイスID: {0}\n\n{1}", deviceId, pairingUri),
			);
			return undefined;
		}
	}

	/** ペアリング済みデバイスの一覧から選んで解除する（コマンドパレットの「Manage Mobile Devices」）。 */
	async manageDevices(): Promise<void> {
		const status = await this.service.getStatus();
		if (status.pairedDevices.length === 0) {
			this.notificationService.info(localize('paradis.mobile.noDevices', "ペアリング済みのモバイルデバイスはありません。"));
			return;
		}
		const picked = await this.quickInputService.pick(
			this.revokableDevices(status).map(device => ({
				label: device.name,
				device,
				description: localize('paradis.mobile.revokeDesc', "選択すると解除します"),
			})),
			{ placeHolder: localize('paradis.mobile.managePlaceholder', "解除するモバイルデバイスを選択（Escで閉じる）") },
		);
		if (picked) {
			await this.confirmAndRevoke(picked.device);
		}
	}

	/** 「モバイル」のタブの行の「解除…」。端末は mobileId で指す（旧い状態で id が無ければ名前で）。 */
	async revokeDeviceById(mobileId: string): Promise<void> {
		const status = await this.service.getStatus();
		const device = this.revokableDevices(status).find(candidate => (candidate.mobileId ?? candidate.name) === mobileId);
		if (!device) {
			// 確かめている間に別の窓・モバイルから解除された
			this.notificationService.info(localize('paradis.mobile.revokeGone', "このモバイルデバイスは既に解除されています。"));
			return;
		}
		await this.confirmAndRevoke(device);
	}

	/** 名前は重なりうるので、解除は id で指す（id を返さない古い状態なら従来どおり名前で）。表示はタブと同じく別名を優先する。 */
	private revokableDevices(status: IParadisMobileStatus): readonly { readonly mobileId: string | undefined; readonly name: string; readonly label: string }[] {
		return status.pairedMobiles?.map(mobile => ({ mobileId: mobile.mobileId, name: mobile.name, label: mobile.alias ?? mobile.name }))
			?? status.pairedDevices.map(name => ({ mobileId: undefined, name, label: name }));
	}

	/** 解除の確認と実行（一覧から選んだときと、タブの行から選んだときで共通）。 */
	private async confirmAndRevoke(device: { readonly mobileId: string | undefined; readonly name: string; readonly label: string }): Promise<void> {
		const { confirmed } = await this.paradisDialogService.confirm({
			destructive: true,
			type: 'warning',
			message: localize('paradis.mobile.revokeConfirm', "モバイルデバイス「{0}」のペアリングを解除しますか？", device.label),
			detail: localize('paradis.mobile.revokeDetail', "解除すると、このデバイスからは接続できなくなります。もう一度使うには、ペアリングし直してください。"),
			primaryButton: localize('paradis.mobile.revoke', "解除"),
		});
		if (!confirmed) {
			return;
		}
		try {
			await this.service.revokeDevice(device.name, device.mobileId);
		} catch (err) {
			this.notificationService.error(localize('paradis.mobile.revokeFailed', "モバイルデバイス「{0}」のペアリングを解除できませんでした: {1}", device.label, String(err)));
			return;
		}
		this.notificationService.info(localize('paradis.mobile.revoked', "モバイルデバイス「{0}」のペアリングを解除しました。", device.label));
	}
}

registerWorkbenchContribution2(ParadisMobileRelayContribution.ID, ParadisMobileRelayContribution, WorkbenchPhase.AfterRestored);

class ParadisConnectMobileDeviceAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_MOBILE_CONNECT_DEVICE_COMMAND_ID,
			title: localize2('paradis.mobile.connectDevice', "Connect Mobile Device"),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
		});
	}

	async run(_accessor: ServicesAccessor): Promise<void> {
		await ParadisMobileRelayContribution.instance?.runPairing();
	}
}
registerAction2(ParadisConnectMobileDeviceAction);

class ParadisManageMobileDevicesAction extends Action2 {
	constructor() {
		super({
			id: 'paradis.mobile.manageDevices',
			title: localize2('paradis.mobile.manageDevices', "Manage Mobile Devices"),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
		});
	}

	async run(_accessor: ServicesAccessor): Promise<void> {
		await ParadisMobileRelayContribution.instance?.manageDevices();
	}
}
registerAction2(ParadisManageMobileDevicesAction);

class ParadisRetryMobileStoreAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_MOBILE_RETRY_STORE_COMMAND_ID,
			title: localize2('paradis.mobile.retryStoreLoad', "Reload Mobile Pairing Keys"),
			category: localize2('paradis.category', "Para Code"),
			f1: false,
		});
	}

	async run(_accessor: ServicesAccessor): Promise<void> {
		await ParadisMobileRelayContribution.instance?.retryStoreLoad();
	}
}
registerAction2(ParadisRetryMobileStoreAction);

class ParadisRevokeMobileDeviceAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_MOBILE_REVOKE_DEVICE_COMMAND_ID,
			title: localize2('paradis.mobile.revokeDevice', "Revoke Mobile Device"),
			category: localize2('paradis.category', "Para Code"),
			f1: false,
		});
	}

	async run(_accessor: ServicesAccessor, mobileId: unknown): Promise<void> {
		if (typeof mobileId === 'string' && mobileId.length > 0) {
			await ParadisMobileRelayContribution.instance?.revokeDeviceById(mobileId);
		}
	}
}
registerAction2(ParadisRevokeMobileDeviceAction);
