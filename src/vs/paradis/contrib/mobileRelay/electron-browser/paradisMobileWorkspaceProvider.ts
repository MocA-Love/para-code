/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisResetPenAtAltBuffer } from '../common/paradisTerminalSnapshotPen.js';
import type { Terminal as RawXtermTerminal } from '@xterm/xterm';
import { IntervalTimer, raceTimeout, RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { paradisResolveExternalPath } from '../../../common/paradisPathUri.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { TokenizationRegistry } from '../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { generateTokensCSSForColorMap } from '../../../../editor/common/languages/supports/tokenization.js';
import { tokenizeToString } from '../../../../editor/common/languages/textToHtmlTokenizer.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { readParadisFileHead } from '../../../../platform/files/common/paradisReadFileHead.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { editorBackground, editorForeground } from '../../../../platform/theme/common/colorRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { TerminalExitReason, TerminalLocation, TitleEventSource } from '../../../../platform/terminal/common/terminal.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { XtermAddonImporter } from '../../../../workbench/contrib/terminal/browser/xterm/xtermAddonImporter.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensions.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisCollectLivePaneInstances } from '../../agentBrowser/browser/paradisLivePaneInstances.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisTerminalIdentityService } from '../browser/paradisTerminalIdentityService.js';
import { IParadisSpaceNotesService } from '../../workspaceSwitch/common/paradisSpaceNotes.js';
import { paradisResolveHostPath } from '../../../common/paradisHostPath.js';
import { IParadisAgentStatusStore, IParadisTerminalScopeService, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, paradisWorktreeStateKey } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisSpaceSection, IParadisSpaceSectionsService } from '../../workspaceSwitch/common/paradisSpaceSections.js';
import { IParadisWorkspaceSectionsService } from '../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { IParadisMobileSpaceSection, paradisMobileProjectSectionOf, paradisOnDidChangeMobileSections, paradisMobileSpaceSectionOf, paradisMobileWorkspaceColor } from '../common/paradisMobileSections.js';
import { IParadisPrStatus, paradisMobileAgentRefusal } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { renderSpreadsheetDiffMobileHtml, renderSpreadsheetMobileSheet } from './paradisMobileSpreadsheetHtml.js';
import { loadParadisMobileWordDiffBundle, renderParadisMobileWordDiffHtml } from './paradisMobileWordDiffHtml.js';
import { paradisNegotiateMobileOfficeHost } from './paradisMobileOfficeHost.js';
import { Channels, decodeParadisMobileWarmLeaseRequest, encodeNotify, NotifyKind, NotifyPayload, ParadisMobileWarmLeaseRequest } from '../common/paradisMobileProtocol.js';
import { decodeParadisMobileOfficeRequest, getParadisMobileOfficeHostFeatureBits, paradisMobileOfficeCapabilities, PARADIS_MOBILE_OFFICE_PROTOCOL_VERSION, type ParadisMobileOfficeRequest, type ParadisMobileOfficeResponse } from '../common/paradisMobileOfficeProtocol.js';
import { paradisNotifySubtitleCandidate, paradisNotifyTitle } from '../common/paradisNotifyPresentation.js';
import { paradisPickNotifyInstance } from '../common/paradisNotifySource.js';
import { PARADIS_MOBILE_RELAY_CHANNEL, IParadisGitResult, IParadisMobileDesktopBattery, IParadisMobileInboundFrame, IParadisMobileInboundFrame as InboundFrame, IParadisMobileWindowStateV2, IParadisMobileWindowWorkspaceV2, ParadisMobileTerminalOperationStatus, paradisResolveMobileTerminalStateKey } from '../common/paradisMobileRelay.js';
import { IParadisMobileWindowHost } from '../common/paradisMobileHost.js';
import { IParadisMobileLimitsSnapshot, paradisMobileLimitsClaudeFromLocal } from '../common/paradisMobileLimitsScope.js';
import { IParadisCcusageDashboardData } from '../../ccusage/electron-browser/paradisCcusageClient.js';
// PARA-PATCH: RTK節約データのモバイル配信
import { localize } from '../../../../nls.js';
import { isParadisRtkNotFoundError } from '../../rtk/common/paradisRtk.js';
import { IParadisRtkDashboardData } from '../../rtk/electron-browser/paradisRtkClient.js';
import { IParadisGithubMetricsSnapshot } from '../../githubMetrics/common/paradisGithubMetrics.js';
import { IParadisResourceMonitorMobileReport } from '../../resourceMonitor/common/paradisResourceMonitor.js';
import { IParadisSpaceDiskResult } from '../../spaceDisk/common/paradisSpaceDisk.js';
import { hash } from '../../../../base/common/hash.js';
import { IParadisPresetService, IParadisResolvedPreset, paradisGetPresetTasks, paradisPresetAction, paradisPresetApprovalSignature, paradisPresetConfirmLevel, ParadisPresetConfirmLevel, paradisPresetQualifiers } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { PARADIS_AGENT_BROWSER_CHANNEL } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisAgentModelSwitchGuard } from './paradisAgentModelSwitchGuard.js';
import { paradisCreateTerminalOutputConsumer, paradisQueueTerminalRelayOutput } from '../common/paradisTerminalOutputHotPath.js';
import { paradisTerminalEscapeTail } from '../common/paradisTerminalEscapeTail.js';
import { paradisMobileTerminalViewportStatus } from '../common/paradisMobileTerminalViewportStatus.js';
import { type ParadisBinaryFsResponseType, paradisEncodeNegotiatedBinaryFsResponse, paradisLooksBinary } from '../common/paradisMobileFileResponse.js';
import { paradisDecodeBinaryFsUpload } from '../common/paradisMobileFileUpload.js';
import { PARADIS_TERMINAL_BINARY_DATA_ENCODING, paradisEncodeNegotiatedBinaryTerminalData } from '../common/paradisMobileTerminalData.js';
import { IParadisMobileTerminalViewport, paradisIsValidTerminalViewportMessage, paradisReadTerminalViewport, paradisResolveTerminalViewport } from '../common/paradisMobileTerminalViewport.js';
import { paradisEncodeJsonResponsePayload } from '../common/paradisMobileGzipJson.js';
import { ParadisMobileCapability, paradisHasMobileCapability, paradisIsAcceptedMobileWireVersion } from '../common/paradisMobileCompat.js';
import { type IParadisMobileRequestHost, paradisDispatchMobileRequest } from './paradisMobileRequestHandlers.js';
import { paradisContentHashResponse } from '../common/paradisMobileContentHash.js';
import { ParadisMobileFileTiming } from '../common/paradisMobileFileTiming.js';
import { paradisSendAgentMessageToTui } from '../common/paradisAgentMessageSender.js';
import type { ParadisCodexAutoContinuePhase } from '../common/paradisCodexOverloadContinue.js';
import { ParadisCodexAutoContinueWindow, paradisReadCodexAutoContinueRequest } from './paradisCodexAutoContinueWindow.js';
import { PARADIS_COMPOSER_NOT_EMPTY_CODE, PARADIS_COMPOSER_NOT_EMPTY_MESSAGE, PARADIS_SLASH_COMMAND_REJECTED_CODE, paradisClaudeConfigModelCommand, paradisClaudeModelAlias, paradisClaudeModelNotListedMessage, paradisFindListedClaudeModel, PARADIS_SLASH_REJECTION_POLL_MS, PARADIS_SLASH_LEFT_IN_COMPOSER, PARADIS_SLASH_REJECTION_WAIT_MS, paradisCodexComposerHoldsCommand, paradisReadSlashCheck, paradisSlashCommandRejected, paradisSlashRejectionMessage } from '../common/paradisAgentSlashCommand.js';
import { paradisDecodeMobileAgentAction } from '../common/paradisMobileAgentAction.js';

import { paradisMobileNoteGet, paradisMobileNoteSet } from '../common/paradisMobileSpaceNoteSet.js';
import { paradisStatMobileWorkspaceFiles } from '../common/paradisMobileWorkspaceFileStats.js';
import { paradisRemoteAbsolutePath } from '../common/paradisMobileRemotePath.js';
import { PARADIS_MOBILE_HTML_IMAGES_SOURCE_LIMIT, paradisIsMobileHtmlPath, paradisPrepareMobileHtmlImages } from './paradisMobileHtmlImageRequests.js';
import { PARADIS_MOBILE_SHOW_PREFIX_ARGS, ParadisMobileIgnoredRuns, paradisMarkMobileIgnoredEntries, paradisMobileIgnoredRepoDir, paradisMobileIgnoredStatusArgs, paradisParseMobileIgnoredNames } from '../common/paradisMobileIgnoredEntries.js';
import { paradisReadMobileScmStatus } from '../common/paradisMobileScmStatusRead.js';
import { PARADIS_MOBILE_DIFF_UNTRACKED_READ_BYTES, paradisIsRunGitOutputTruncated, paradisLimitMobileDiff } from '../common/paradisMobileDiffLimit.js';
import { paradisRedactMobileReplyError } from '../common/paradisMobileOutputRedaction.js';
import { PARADIS_MOBILE_FILE_READ_DEADLINE_MS, PARADIS_MOBILE_HOST_NO_RESPONSE_CODE, PARADIS_MOBILE_READ_DEADLINE_MS, PARADIS_MOBILE_STATUS_OPTIONAL_GRACE_MS, PARADIS_MOBILE_USAGE_DEADLINE_MS, paradisIsMobileHostNoResponse, paradisMobileHostErrorReply, paradisMobileUsageErrorReply, paradisSettleWithin, paradisWithCancellableHostDeadline, paradisWithHostDeadline } from '../common/paradisMobileHostDeadline.js';
import { IParadisAgentQuestionKeyCheck, paradisCodexMobileApprovalKeys, paradisConfirmQuestionChecks, paradisReadQuestionKeyChecks } from '../common/paradisAgentQuestionKeys.js';
import { IParadisAgentApprovalOption, PARADIS_APPROVAL_OPTIONS_WAIT_MS, paradisApprovalOptionsForMobile, paradisClaudeApprovalAllowKey, paradisCodexApprovalFormShown, paradisMobileApprovalOptionKey, paradisParseApprovalOptions, paradisParsePermissionWarning, paradisReadExpectedApprovalOption } from '../common/paradisAgentApprovalOptions.js';
import { PARADIS_ANTIGRAVITY_ALLOW_KEY, PARADIS_ANTIGRAVITY_DENY_KEY, paradisAntigravityPermissionPromptShows, paradisAntigravityQuestionScreenShows, paradisReadAntigravityQuestionScreens } from '../common/paradisAntigravityAnswerKeys.js';
import { PARADIS_ANTIGRAVITY_ANSWER_ON_PC_MESSAGE, PARADIS_ANTIGRAVITY_OTHER_CONVERSATION_MESSAGE, PARADIS_ANTIGRAVITY_SEND_BLOCK_MESSAGES, paradisAntigravityPaneStatus, paradisAntigravitySendBlock } from '../../agentChat/common/paradisAgentChatActionSupport.js';
import { paradisLatestProgramStatus } from '../../agentBrowser/browser/paradisLatestProgramStatus.js';
import { IParadisAntigravityPaneSession, paradisAntigravityPaneHoldsConversation } from '../common/paradisMobileAgentResume.js';
import { paradisTerminalCommandEvidence, paradisTerminalRunsAntigravity } from '../../agentIde/browser/paradisAgentIdeTerminalInput.js';
import { paradisPermissionPromptHash, paradisPermissionPromptParts, paradisClaudeResumeScreenPrompt, paradisScreenShowsClaudeYesNoPlanPrompt, paradisScreenShowsClaudeDraftHold, paradisPromptRegionShows, paradisScreenShowsPermissionPrompt, PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES, type ParadisClaudeResumeScreenPrompt, paradisSendAgentInteractionKeys, paradisVisibleTerminalLogicalText, paradisVisibleTerminalText } from '../../agentChat/browser/paradisAgentTuiInput.js';
import { paradisCreateMobileUploadTarget, paradisResolveMobileWorkspacePath } from '../common/paradisMobileWorkspacePath.js';
import { paradisIsInSearchDir, paradisSanitizeSearchDir } from '../common/paradisRemoteSearch.js';
import { paradisResolveMobileUploadHome } from './paradisMobileUploadHome.js';
import type { IParadisAgentLaunchInWorkspaceRequest, IParadisHeadlessWorktreeRequest, IParadisHeadlessWorktreeResult, IParadisWorktreeCreateFormData } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { PARADIS_OFFICE_CHANNEL, marshalParadisOfficeRequest, unmarshalParadisOfficeResponse, type ParadisOfficeV1Negotiation } from '../../fileViewers/common/paradisOfficeChannel.js';
import type { ParadisOfficeSourceDescriptor } from '../../fileViewers/common/paradisOfficeProtocol.js';
import { paradisIsQuietReplayedPane } from '../../agentBrowser/browser/paradisQuietReplayedPanes.js';
import { ParadisMobileEchoTracker } from '../common/paradisMobileLinkMetrics.js';
import { paradisMobileLinkMetrics } from '../common/paradisMobileLinkMetricsRecorder.js';
import { paradisNoteRemoteTerminalViewing } from '../../agentHibernation/browser/paradisAgentHibernationRemoteViews.js';

/** Codex の入力欄に残った文字の印を持つ上限（PC で消した後に確かめる機会が無くても、いつまでも断り続けない）。 */
const CODEX_COMPOSER_RESIDUE_MAX_MS = 10 * 60_000;
/**
 * PC の Claude Code に、会話を開き直した直後の確認（再開の確認・古いセッションの確認・モデルの確認）が出ている間に届いた
 * 発言への断り（code と文）。キーで打つと文字は捨てられ、Enter が選択肢を選んで、送れた扱いのまま文が消える
 * （Claude Code 2.1.306・2.1.309 の実画面で確かめた）。
 */
const CLAUDE_RESUME_PROMPT_CODE = 'resume-prompt';
// 子エージェントの計画の承認（番号の無い Yes / No。paradisScreenShowsClaudeYesNoPlanPrompt）は、キーでは答えられない
/** Claude Code の「許可」で、画面の選択肢から許可にあたる行を読めなかったときの断り。 */
const CLAUDE_ALLOW_ON_PC_CODE = 'approval-on-pc';
const CLAUDE_ALLOW_ON_PC_MESSAGE = 'PC の画面で、許可にあたる選択肢を確かめられなかったため送りませんでした。PC のターミナルで選んでください';
const CLAUDE_PLAN_APPROVAL_ON_PC_CODE = 'plan-approval-on-pc';
/** 通知の「承認」で、普通の承認の選択肢（編集を自動で受け入れない行）を画面で見つけられなかったときの断り。 */
const CLAUDE_PLAIN_ALLOW_UNAVAILABLE_MESSAGE = 'PC の画面で普通の承認の選択肢を確かめられなかったため送りませんでした。アプリで答えてください';
const CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE = 'PC のターミナルに子エージェントの計画の承認が出ています。PC で選んでください';
/** PC の Claude Code の入力欄の書きかけのために、質問・許可の確認が止まっているときの断り（code は入力欄に文が残っているときと同じ）。 */
const PARADIS_PC_DRAFT_HOLD_MESSAGE = 'PC の Claude Code の入力欄に書きかけの文があります。その文を送るか消すまで質問・許可には答えられないので、何も打っていません。PC で送るか消してから答えてください';
function claudeResumePromptMessage(kind: ParadisClaudeResumeScreenPrompt): string {
	return `PC の Claude Code で${PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES[kind]}が出ています。PC で選んでから送り直してください`;
}
/** 同じ確認が出ている間の「閉じる」（Esc）への断り。Esc も選択の 1 つ（再開の確認・古いセッションの確認では、そのまま全部を読み直して再開する）。 */
function claudeResumePromptCloseMessage(kind: ParadisClaudeResumeScreenPrompt): string {
	return `PC の Claude Code で${PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES[kind]}が出ています。Esc もこの確認への答えになるので、PC で選んでください`;
}

// 画面の目印の照合は、デスクトップのチャット表示と共有するため agentChat/browser へ切り出した。
export { paradisScreenShowsMarker } from '../../agentChat/browser/paradisAgentTuiInput.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type StateSnapshot = IParadisMobileWindowStateV2;

/** Battery Status API（Chromium実装）。lib.domに型が無いため最小限を自前定義する。 */
interface INavigatorBatteryManager {
	readonly level: number;
	readonly charging: boolean;
	addEventListener(type: 'levelchange' | 'chargingchange', listener: () => void): void;
	removeEventListener(type: 'levelchange' | 'chargingchange', listener: () => void): void;
}

const MOBILE_WARM_LEASE_EXPIRY_MS = 15 * 60 * 1000;
const MOBILE_WARM_LEASE_MAX_OWNERS = 128;

export interface IParadisMobileWarmLeaseScheduler extends IDisposable {
	schedule(delay: number): void;
	cancel(): void;
}

type ParadisMobileWarmLeaseResource = 'ccusage' | 'spaceDisk';

interface IParadisMobileWarmLeaseOperation {
	readonly ownerId: string;
	readonly resource: ParadisMobileWarmLeaseResource;
	desiredActive: boolean;
	version: number;
	processedVersion: number;
	running: Promise<void> | undefined;
	abortPendingAcquire: (() => void) | undefined;
}

/**
 * Mobile wire の lease を renderer client の one-shot owner API へ橋渡しする。
 * provider 自身は renew を生成せず、mobile から届いた heartbeat と release だけを owner ごとに直列化する。
 */
export class ParadisMobileWarmLeaseProvider implements IDisposable {
	private readonly leases = new Map<string, { readonly ownerId: string; readonly resource: ParadisMobileWarmLeaseResource; expiresAt: number }>();
	private readonly operations = new Map<string, IParadisMobileWarmLeaseOperation>();
	private readonly expiryScheduler: IParadisMobileWarmLeaseScheduler;
	private disposed = false;

	constructor(
		private readonly setUsageWarmLease: (ownerId: string, active: boolean) => Promise<void>,
		private readonly setSpaceDiskWarmLease: (ownerId: string, active: boolean, cancellation?: AbortSignal) => Promise<void>,
		private readonly now: () => number = Date.now,
		schedulerFactory: (runner: () => void) => IParadisMobileWarmLeaseScheduler = runner => new RunOnceScheduler(runner, MOBILE_WARM_LEASE_EXPIRY_MS),
	) {
		this.expiryScheduler = schedulerFactory(() => this.purgeExpired());
	}

	setLease(mobileId: string, request: ParadisMobileWarmLeaseRequest): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		this.purgeExpired();
		const resource: ParadisMobileWarmLeaseResource = request.t === 'usageWarmLease' ? 'ccusage' : 'spaceDisk';
		const ownerId = `${mobileId}:${resource}:${request.leaseId}`;
		if (!request.active) {
			if (!this.leases.delete(ownerId)) {
				return Promise.resolve();
			}
			this.scheduleExpiry();
			return this.requestOperation(ownerId, resource, false);
		}
		if (!this.operations.has(ownerId) && this.operationCount(resource) >= MOBILE_WARM_LEASE_MAX_OWNERS) {
			return Promise.resolve();
		}
		this.leases.set(ownerId, { ownerId, resource, expiresAt: this.now() + MOBILE_WARM_LEASE_EXPIRY_MS });
		this.scheduleExpiry();
		return this.requestOperation(ownerId, resource, true);
	}

	private operationCount(resource: ParadisMobileWarmLeaseResource): number {
		let count = 0;
		for (const operation of this.operations.values()) {
			if (operation.resource === resource) {
				count++;
			}
		}
		return count;
	}

	private purgeExpired(): void {
		if (this.disposed) {
			return;
		}
		const now = this.now();
		for (const [ownerId, lease] of this.leases) {
			if (lease.expiresAt <= now) {
				this.leases.delete(ownerId);
				void this.requestOperation(ownerId, lease.resource, false);
			}
		}
		this.scheduleExpiry();
	}

	private scheduleExpiry(): void {
		this.expiryScheduler.cancel();
		let earliest = Number.POSITIVE_INFINITY;
		for (const lease of this.leases.values()) {
			earliest = Math.min(earliest, lease.expiresAt);
		}
		if (Number.isFinite(earliest)) {
			this.expiryScheduler.schedule(Math.max(0, earliest - this.now()));
		}
	}

	private requestOperation(ownerId: string, resource: ParadisMobileWarmLeaseResource, active: boolean): Promise<void> {
		let operation = this.operations.get(ownerId);
		if (operation === undefined) {
			operation = { ownerId, resource, desiredActive: active, version: 0, processedVersion: 0, running: undefined, abortPendingAcquire: undefined };
			this.operations.set(ownerId, operation);
		}
		if (!active) {
			operation.abortPendingAcquire?.();
		}
		operation.desiredActive = active;
		operation.version++;
		operation.running ??= this.reconcile(operation);
		return operation.running;
	}

	private async reconcile(operation: IParadisMobileWarmLeaseOperation): Promise<void> {
		try {
			while (operation.processedVersion !== operation.version) {
				const version = operation.version;
				const active = operation.desiredActive;
				try {
					if (operation.resource === 'ccusage') {
						await this.setUsageWarmLease(operation.ownerId, active);
					} else if (active) {
						const cancellation = new AbortController();
						const abortPendingAcquire = () => cancellation.abort();
						operation.abortPendingAcquire = abortPendingAcquire;
						try {
							await this.setSpaceDiskWarmLease(operation.ownerId, true, cancellation.signal);
						} finally {
							if (operation.abortPendingAcquire === abortPendingAcquire) {
								operation.abortPendingAcquire = undefined;
							}
						}
					} else {
						await this.setSpaceDiskWarmLease(operation.ownerId, false);
					}
				} catch (error) {
					const action = active ? 'acquire' : 'release';
					reportParadisDiagnosticError('owned', 'mobile-warm-lease', `backend-${action}`, error, {
						safe_action: action,
						safe_resource: operation.resource,
						// ownerId はスマホの端末 ID を含むので送らない
					}, active ? 'error' : 'warning');
					// release は best-effort、acquire は local lease を残して次の mobile heartbeat で再試行する。
				}
				operation.processedVersion = version;
			}
		} finally {
			operation.running = undefined;
			if (!operation.desiredActive && operation.processedVersion === operation.version && !this.leases.has(operation.ownerId)) {
				this.operations.delete(operation.ownerId);
			}
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.expiryScheduler.dispose();
		const leases = [...this.leases.values()];
		this.leases.clear();
		for (const lease of leases) {
			void this.requestOperation(lease.ownerId, lease.resource, false);
		}
	}
}

/**
 * Resolves the best local cwd available for agent command discovery. CwdDetection
 * is authoritative when present; local terminals then fall back to the terminal's
 * speculative resolver, which also includes NaiveCwdDetection and the initial cwd.
 *
 * 接続先のターミナルには手元の作業フォルダが無いので、何も調べずに undefined を返す。upstream の
 * `getCwdResource` は接続先のターミナルでも cwd を `file:` の URI にして手元で exists するため、
 * SSH のウィンドウでは接続先のパスを手元の Mac で stat し続けていた（`/home` は autofs で 1 回が
 * 数十〜千ミリ秒かかり、main のファイル操作のスレッドを埋めてダウンロードや転送を止めていた）。
 */
export async function paradisResolveLocalAgentPaneCwd(instance: Pick<ITerminalInstance, 'remoteAuthority' | 'getCwdResource' | 'getSpeculativeCwd'>): Promise<string | undefined> {
	if (instance.remoteAuthority !== undefined) {
		return undefined;
	}
	try {
		const detected = await instance.getCwdResource();
		if (detected !== undefined) {
			return detected.scheme === 'file' ? detected.fsPath : undefined;
		}
	} catch {
		// A local speculative cwd can still be available without shell integration.
	}
	try {
		const speculative = await instance.getSpeculativeCwd();
		return speculative.length > 0 ? speculative : undefined;
	} catch {
		return undefined;
	}
}

/**
 * ターミナルの作業フォルダを、そのターミナルが動いている機械のリソースとして返す。
 * 接続先のターミナルは shell integration が知らせた cwd を接続先の URI へ写すだけで、存在は確かめない
 * （upstream の `getCwdResource` は接続先の cwd も `file:` にして手元で exists してしまう）。
 */
async function paradisTerminalCwdResource(instance: Pick<ITerminalInstance, 'remoteAuthority' | 'capabilities' | 'getCwdResource'>): Promise<URI | undefined> {
	const remoteAuthority = instance.remoteAuthority;
	if (remoteAuthority === undefined) {
		return instance.getCwdResource();
	}
	const cwd = instance.capabilities.get(TerminalCapability.CwdDetection)?.getCwd();
	return cwd ? paradisResolveExternalPath(URI.from({ scheme: Schemas.vscodeRemote, authority: remoteAuthority, path: '/' }), cwd) : undefined;
}

/** ターミナルのサブプロトコル（termチャネルのペイロード、JSON）。 */
type TermInboundBase = { protocolVersion: number; desktopEpoch: string; operationId: string };
type TermInbound = TermInboundBase & (
	// epoch はモバイルが attach ごとに採番する世代番号。指定があると同期プロトコル
	// （seq 付与・ACKフロー制御・リサイズ時スナップショット再同期）が有効になる。
	// viewCols/viewRows はモバイル画面が読める寸法。指定があると PTY 自体をその寸法へ
	// 寄せる（setOverrideDimensions）。省略時は従来どおり PC 側の寸法のまま。
	| { t: 'attach'; terminalKey: string; epoch: number; dataEncoding?: string; viewCols?: number; viewRows?: number }
	| { t: 'detach'; terminalKey: string }
	// attach 済みのまま画面寸法だけ変わったとき（回転・キーボード開閉・設定変更）。
	// 両方省略すると寸法の寄せをやめて PC 側の寸法へ戻す。
	// reclaim（任意、W2-19）: PC で［PC の幅に戻す］を押された後に、スマホで［再び合わせる］が押された。
	| { t: 'viewport'; terminalKey: string; viewCols?: number; viewRows?: number; reclaim?: boolean }
	// 受信済み最終 seq の確認応答（epoch 対応クライアントのみ）。フロー制御の材料。
	| { t: 'ack'; terminalKey: string; epoch: number; seq: number }
	// input は3形態:
	// - key: 矢印キー等のセマンティック指定。PC側が端末モード（application cursor keys）に
	//   合わせて CSI / SS3 へエンコードする
	// - text: コンポーザーからのテキスト入力。sendText の bracketed paste 対応を通し、
	//   複数行貼り付けがTUIで1行目から実行されてしまう問題を防ぐ。execute=true で実行（Enter）
	// - data: Esc/Tab/^C 等の生のエスケープシーケンス
	| { t: 'input'; terminalKey: string; data?: string; key?: TermSemanticKey; text?: string; execute?: boolean }
	// モバイルでターミナルを指でなぞったときのスクロール要求。
	// 「どのシーケンスを送るか」はPC側で決める。モバイルの xterm は PC のモードを
	// スナップショット越しにミラーしているだけで、再同期の谷間では古い値を持ちうるし、
	// マウスレポートのエンコーディング（SGR かどうか）は公開APIから読めない。
	// 意図（どちらへ何行）だけを受け取り、本物の端末を持っているPC側で組み立てる。
	| { t: 'scroll'; terminalKey: string; dir: 'up' | 'down'; lines: number }
	| { t: 'create'; windowId: number; ws: string }
	// モバイルからのターミナル名変更。PC側の実インスタンスへ反映し、stateの再送で
	// 他モバイル端末（およびPC自身のタブ表示）にも波及させる。
	| { t: 'rename'; terminalKey: string; title: string }
	// モバイルからのターミナル削除（ホーム長押しメニュー）。モバイル側で確認済みの前提で
	// PC側の実インスタンスを閉じる。onDidChangeInstances経由でstateが自動再送され、
	// 他モバイル端末・PC自身のタブ表示からも消える。
	| { t: 'close'; terminalKey: string }
	// モバイルからのエージェント状態の既読（ホームのステータスバッジタップ→「確認済みにする」）。
	// PCのフォーカス中自動既読と同じ acknowledgePaneStatus 経路を通すため、'review' 状態のみ
	// クリアされ、通知履歴のdismiss等の後続処理も自動で走る。
	| { t: 'ackStatus'; terminalKey: string }
);
type TermSemanticKey = 'up' | 'down' | 'right' | 'left';
type TermOutbound =
	// snapshot=true は画面復元用フレーム（VTシーケンス込み）。モバイルは追記せず
	// バッファ全体を置き換える（attach 時・リサイズ時・フロー制御の追いつき時）。
	// epoch/seq は同期プロトコル有効時のみ付与（seq は送信順に1ずつ増える。モバイルは
	// ギャップ検出で再attachする）。snapshot には適用すべき cols/rows と unicode 幅版も同梱する。
	| { t: 'data'; data: string; snapshot?: boolean; epoch: number; seq: number; cols?: number; rows?: number; unicode?: string }
	| { t: 'exit'; epoch?: number }
	// W2-19: PC で［PC の幅に戻す］が押された。スマホは開き直すか［再び合わせる］を押すまで寸法を申告しない
	// （申告しても PC は使わない）。知らない t は旧アプリが黙って捨てる（0.2.0〜0.9.0 の term の分岐で確認済み）。
	| { t: 'viewport-revoked' };

/** scm チャネルのサブプロトコル（JSON、リクエスト/レスポンス）。 */
type ScmInbound =
	| { t: 'status'; id: string; ws: string }
	| { t: 'diff'; id: string; ws: string; path?: string; staged?: boolean; responseEncoding?: string }
	| { t: 'xlsxDiff'; id: string; ws: string; path: string; responseEncoding?: string }
	| { t: 'commit'; id: string; ws: string; message: string; all?: boolean }
	| { t: 'log'; id: string; ws: string; limit?: number; skip?: number }
	| { t: 'commitFiles'; id: string; ws: string; hash: string }
	// worktree（スペース）作成のフォーム材料と作成本体。他のscmメッセージと違い特定の
	// ワークスペースに紐づかないため ws を持たない（repo はリポジトリid）。
	// model/effort/permission はエージェント定義（worktreeForm の agents）の各オプションid。
	// agentsOnly: モデル候補だけでよい（モバイルのチャットのモデル選択）。古いモバイルは付けない
	| { t: 'worktreeForm'; id: string; ws?: undefined; agentsOnly?: boolean }
	| { t: 'createWorktree'; id: string; ws?: undefined; repo: string; name?: string; branch?: string; base?: string; prompt?: string; agent?: string; model?: string; effort?: string; permission?: string; runSetup?: boolean }
	// 既存ワークスペース（スペース）でのエージェント起動（モバイルのホーム＋ボタン）。
	// 新しいターミナルを作ってエージェントCLIコマンドを送る。
	| { t: 'launchAgent'; id: string; ws: string; agent: string; prompt?: string; model?: string; effort?: string; permission?: string }
	// スペースのメモ（PC版 Workspaces ビュー下部のメモ欄と同じ本文）の取得・更新。
	// git 実行を伴わないが、ws 単位のリクエストという点で他の scm メッセージと同じ扱いにする。
	| { t: 'noteGet'; id: string; ws: string }
	// base（読んだときの版）と op（切り替え・追加）は任意。無ければ今までどおり text で上書きする
	| { t: 'noteSet'; id: string; ws: string; text: string; base?: number; op?: unknown }
	// コマンドプリセット（PC版のターミナルタブバー右のボタンと同じもの）の一覧と実行。
	// launchAgent と同じく「そのスペースで新しいターミナルを作る」操作なので ws 単位。
	| { t: 'presets'; id: string; ws: string }
	// signature は一覧で受け取った承認署名。実行の直前に PC 側で計算し直して突き合わせる
	// （詳細は paradisPresetMobileSignature）。
	| { t: 'runPreset'; id: string; ws: string; key: string; signature: string; confirmed?: boolean };

/** モバイルへ渡すコマンドの最大長。プレビューではなく実行される本文をそのまま見せるための上限。 */
const PRESET_COMMAND_MAX_LENGTH = 500;
/** モバイルへ渡すタスク（＝ターミナル）とコマンドの最大数。異常に大きい定義で state を膨らませない。 */
const PRESET_MAX_TASKS = 12;
const PRESET_MAX_COMMANDS_PER_TASK = 20;
/** モバイルへ渡すプリセットの最大件数。1リクエストの応答サイズを定義の書き方に委ねない。 */
const PRESET_MAX_ENTRIES = 60;

/**
 * 予約済みでなければ予約する（間引き）。素の `schedule()` は既存のタイマーを張り直す＝デバウンスになり、
 * 呼ばれ続ける間は 1 回も走らなくなる。
 */
function scheduleUnlessScheduled(scheduler: RunOnceScheduler): void {
	if (!scheduler.isScheduled()) {
		scheduler.schedule();
	}
}

/**
 * 承認の突き合わせに使う署名。
 *
 * **モバイルが組み立てた署名を信じない。** モバイルへ渡す tasks は表示のために切り詰めてあり
 * （上の3つの上限）、切り詰めた形から署名を作ると「シートに出ない13番目のタスク」や
 * 「500文字目より後ろのコマンド」を書き足しても署名が変わらず、一度承認したプリセットが
 * その中身のまま黙って実行される。cwd も同じ理由で表示に含めていない。
 *
 * そこで PC 側が完全な定義から署名を作り、モバイルはそれを預かって実行時に返すだけにする。
 * 実体は PC 版の autoRun 承認と同じ paradisPresetApprovalSignature（cwd も含む）。
 */
function paradisPresetMobileSignature(preset: IParadisResolvedPreset): string {
	return String(hash(paradisPresetApprovalSignature(preset)));
}

/**
 * モバイルへ渡すプリセット1件の形（app/mobile/src/store.ts の PresetDef と対）。
 * 定義を明示するのは、この形がそのままスマホの表示と承認の材料になるため。
 */
interface IParadisMobilePreset {
	readonly key: string;
	readonly name: string;
	readonly source: 'user' | 'workspace';
	readonly layout: string;
	readonly signature: string;
	readonly description?: string;
	readonly icon?: string;
	/**
	 * 同じ名前のプリセットが並ぶときに、その1件を他と分けている語（対象リポジトリなど）。
	 * **PC側で一覧全体を見て決める。** スマホには一覧の一部しか届かない（上限で切り詰める）ので、
	 * 手元で名前を数えると「同名なのに区別語が出ない」ことが起きる。
	 */
	readonly qualifier?: string;
	/** 上限で切り詰めた表示であること（実行される内容はこれより多い）。 */
	readonly truncated?: boolean;
	/**
	 * 実行の前に確認する段階（Q613）。付いているものは、端末が毎回この段階の確認を出す（初回だけの承認を使わない）。
	 * 実行の要求に `confirmed: true` が無ければ PC は走らせない（この項目を知らない古いアプリから押されたとき）。
	 */
	readonly confirm?: ParadisPresetConfirmLevel;
	readonly tasks: readonly { readonly name?: string; readonly commands: readonly string[] }[];
}

/**
 * プリセット定義を、モバイルが一覧・確認ダイアログに出せる形へ落とす。
 * 実行に必要なのは key と signature だけだが、押す前に「どの端末で何が走るか」を
 * 見せるため、タスクの分かれ方とコマンド本文も一緒に渡す。
 * 上限で切り詰めた場合は truncated を立て、モバイル側が「全部は出せていない」と言えるようにする。
 */
function paradisDescribePresetForMobile(preset: IParadisResolvedPreset, qualifiers?: ReadonlyMap<string, string>): IParadisMobilePreset {
	const { tasks, layout } = paradisGetPresetTasks(preset);
	const shown = tasks.slice(0, PRESET_MAX_TASKS).map(task => ({
		...(task.name ? { name: task.name } : {}),
		commands: task.commands.slice(0, PRESET_MAX_COMMANDS_PER_TASK).map(command => command.slice(0, PRESET_COMMAND_MAX_LENGTH)),
	}));
	const truncated = tasks.length > PRESET_MAX_TASKS
		|| tasks.some(task => task.commands.length > PRESET_MAX_COMMANDS_PER_TASK
			|| task.commands.some(command => command.length > PRESET_COMMAND_MAX_LENGTH));
	return {
		key: preset.key,
		name: preset.name,
		source: preset.source,
		layout,
		signature: paradisPresetMobileSignature(preset),
		...(preset.description ? { description: preset.description } : {}),
		...(preset.icon ? { icon: preset.icon } : {}),
		...(qualifiers?.get(preset.key) ? { qualifier: qualifiers.get(preset.key) } : {}),
		...(truncated ? { truncated: true } : {}),
		...(paradisPresetConfirmLevel(preset) ? { confirm: paradisPresetConfirmLevel(preset) } : {}),
		tasks: shown,
	};
}

/** fs チャネルのサブプロトコル（JSON、リクエスト/レスポンス）。 */
type FsInbound =
	| { t: 'list'; id: string; ws: string; path: string }
	// terminalKey（任意、W2-31）: スマホのターミナルで押したパス。そのターミナルの作業フォルダを基準に相対パスを解く。
	| { t: 'resolveLink'; id: string; ws: string; path: string; terminalKey?: string }
	// htmlImages: HTML の埋め込み画像を抜いた本文を返してよい（fs.html-images.v1 のアプリだけが付ける）
	| { t: 'read'; id: string; ws: string; path: string; highlight?: boolean; htmlImages?: boolean; responseEncoding?: string; cacheEncoding?: string; ifContentHash?: string }
	| { t: 'xlsx'; id: string; ws: string; path: string; sheet?: number; responseEncoding?: string; cacheEncoding?: string; ifContentHash?: string }
	| { t: 'pdf'; id: string; ws: string; path: string; responseEncoding?: string }
	| { t: 'docx'; id: string; ws: string; path: string; responseEncoding?: string }
	| { t: 'media'; id: string; ws: string; path: string; responseEncoding?: string }
	// dir: 検索をこのフォルダ（根からの相対）の中に絞る（fs.find-dir.v1 の PC だけに付けてくる）
	| { t: 'find'; id: string; ws: string; query: string; dir?: string }
	| { t: 'grep'; id: string; ws: string; query: string; dir?: string }
	| { t: 'upload'; id: string; name: string; data: string | Uint8Array; base64Length?: number }
	| { t: 'usage'; id: string; bypassCache?: boolean }
	// PARA-PATCH: RTK節約データのモバイル配信（PC版のRTKダッシュボードと同じデータ）
	| { t: 'rtk'; id: string; bypassCache?: boolean }
	// Rate Limit(AIリミット)スナップショット（PC版タイトルバーのリミットモニターと同じデータ）
	| { t: 'limits'; id: string; bypassCache?: boolean; ws?: string; rendererGeneration?: number; claudeHost?: boolean }
	// GitHub API利用状況（PC版のGitHub API Usageダッシュボードと同じデータ）
	| { t: 'github'; id: string; bypassCache?: boolean }
	// PC本体のリソース使用量（マシン全体のCPU/メモリ/ディスク＋Para Code内訳）
	// history（任意）: マシン全体の使用率の時系列を差分で取る（capability `system.history.v1`）
	| { t: 'sysres'; id: string; bypassCache?: boolean; history?: unknown }
	| { t: 'spacedisk'; id: string; bypassCache?: boolean }
	// テキスト断片のシンタックスハイライト（エージェントチャットのコードブロック用）。
	// lang はMarkdownフェンスの言語名（ts / typescript / python 等）。
	| { t: 'hl'; id: string; text: string; lang?: string }
	| ParadisMobileOfficeRequest;

// ファイル読み取り上限（バイト）。旧上限（1MiB）では単一ページに完結した大きめのHTMLレポート/
// ダッシュボード出力が先頭で打ち切られ、`.html`のレンダー表示（生HTMLをそのままWebViewへ
// 渡す唯一の経路）で途中から表示が壊れる不具合の原因になっていたため、バイナリと同じ
// BINARY_READ_LIMIT まで引き上げた。
//
// 注意: gzip圧縮（store.ts の fsRead が指定する JSON_GZIP_RESPONSE_ENCODING）が効くのは
// クライアントが対応を交渉し、かつJSON化後が32MiB以下のときだけで、無条件には効かない。
// また非UTF-8バイト列は `content.value.toString()` でU+FFFDへ置換されて3倍、制御文字は
// JSONエスケープで最大6倍に膨らみうる（base64膨張は無いという主張は本文には正しいが、
// JSONエスケープ膨張は別に効く）。20MiB読んだテキストがJSON化・エスケープでFrameMuxの
// 再結合上限（FRAME_REASSEMBLY_LIMIT = 32MiB）を超えないよう、下の FS_RESPONSE_PAYLOAD_LIMIT
// で送信直前に実サイズを検査している。
const FS_READ_LIMIT = 20 * 1024 * 1024;
// fsチャンネルの応答（gzip交渉が効かない場合は無圧縮のJSON）が FrameMux の再結合上限
// （FRAME_REASSEMBLY_LIMIT = 32MiB）を超えないよう、安全マージンを残して送信前に弾く値。
// 超えた場合、黙って送って接続を切断させる（`onFatal`でソケットが閉じ再ハンドシェイクになる）
// より、エラー応答を返すほうがユーザーへの影響が小さい。
const FS_RESPONSE_PAYLOAD_LIMIT = 24 * 1024 * 1024;
// バイナリ（PDF・Word・画像・動画・音声）の読み取り上限。base64 で約1.37倍に膨らむため、
// FrameMux の再結合上限（FRAME_REASSEMBLY_LIMIT = 32MiB）に収まるようここで抑える（20MiB → base64 約27MiB）。
const BINARY_READ_LIMIT = 20 * 1024 * 1024;
/** fs の `list` の無視の印を待つ上限（ms）。超えたら印を付けずに一覧を返す（fs.ignored.v1）。 */
const LIST_IGNORED_TIMEOUT_MS = 1500;
const UPLOAD_LIMIT = 10 * 1024 * 1024; // モバイルからの添付アップロード上限（バイト）
const UPLOAD_BASE64_LIMIT = Math.ceil(UPLOAD_LIMIT * 4 / 3) + 4; // 同、base64文字列長での事前判定用
const UPLOAD_DECODED_LIMIT = Math.floor(UPLOAD_BASE64_LIMIT * 3 / 4); // unpadded Base64を含む従来許容範囲のraw上限
const HIGHLIGHT_SOURCE_LIMIT = 128 * 1024; // ハイライト対象の上限（HTML化で数倍に膨らむため読み取り上限より絞る）
const TERM_SCROLLBACK_LIMIT = 16 * 1024; // attach時に送る直近バッファ上限（文字。serialize不可時のフォールバック用）
/**
 * xterm.js が今まさにSGR拡張座標（DECSET 1006）でマウスイベントを符号化しているか。
 *
 * 公開APIには無いが、`_core` 経由で内部サービスを覗くのは upstream 自身が既に使っている
 * パターン（`workbench/contrib/terminal/browser/xterm/xtermTerminal.ts:299-302` の
 * `ITerminalWithCore`/`IXtermCore`）。ここで覗く `_inputHandler._mouseStateService` は
 * `IXtermCore` にまだ無いフィールドなので、このファイル内だけの狭い構造型で受ける
 * （`IXtermCore` 自体は書き換えない＝差し替え点を1つに保つ）。
 *
 * `@xterm/headless` で実測して到達可能なことを確認済み: DECSET 1000/1002/1003/1006 を
 * 流すと `activeEncoding` は `'SGR'`。1006 抜き（`mouse=a` だが legacy encoding の vim 相当）
 * だと `'DEFAULT'` のまま。読めない・想定外の形のときは `false`（矢印キーへのフォールバック
 * 側）に倒す。
 */
export function paradisIsSgrMouseEncodingActive(raw: RawXtermTerminal): boolean {
	interface IXtermCoreWithMouseState {
		_inputHandler?: {
			_mouseStateService?: {
				activeEncoding?: unknown;
			};
		};
	}
	const core = (raw as unknown as { _core?: IXtermCoreWithMouseState })._core;
	return core?._inputHandler?._mouseStateService?.activeEncoding === 'SGR';
}

/**
 * VTスナップショットで通常バッファから含めるスクロールバック行数（代替バッファ=TUIは常に全体）。attach・リサイズ・
 * フロー制御の追いつきのどれでも同じ行数を載せる。モバイルはスナップショットを受けると必ず端末をリセットしてから
 * 書き戻すので、ここに載らなかった履歴はその場で失われる（遡れなくなる）。
 *
 * 以前はリサイズで 200 行・追いつきで 0 行に減らしていた（1000 行は実測16万文字で、未ACKの水位を超えて suspend を
 * 誘発するため）。スナップショットを未ACKの文字数に数えなくなったので（設計書 4 章の着手順 13）、減らす理由は無い。
 */
const TERM_SNAPSHOT_SCROLLBACK_ROWS = 1000;
/**
 * スナップショットの大きさの上限（文字）。1000 行でもこれを超える（長い行・色の多い出力）ときは
 * {@link TERM_SNAPSHOT_FALLBACK_SCROLLBACK_ROWS} 行で撮り直す。未ACKの水位からは外したが、スマホが一度に受けて
 * 書き戻す量の上限は残す。
 */
const TERM_SNAPSHOT_MAX_CHARS = 512 * 1024;
const TERM_SNAPSHOT_FALLBACK_SCROLLBACK_ROWS = 200;
// --- ターミナル同期プロトコル（epoch対応クライアント向け）の定数 ---
const TERM_COALESCE_MS = 16; // onData のまとめ送り間隔（1フレーム=1暗号化+relay往復のため細切れ送信を避ける）
// フロー制御: 未ACK文字数が HIGH を超えたら生ストリーム転送を止め（ptyは止めない）、
// ACK が LOW まで追いついたらスナップショット1発で最新画面へ追いつく（mosh の
// 「中間状態スキップ」方式）。renderer↔ptyHost間の FlowControlConstants はその後
// 100K/5K → 1M/50K に引き上げられており（14bdbc18461）、こちらは追随せず維持している。
const TERM_HIGH_WATERMARK_CHARS = 100_000;
const TERM_LOW_WATERMARK_CHARS = 5_000;
const TERM_RESIZE_SNAPSHOT_DELAY_MS = 200; // リサイズ確定からスナップショット再同期までのデバウンス
const TERMINAL_CREATE_READY_TIMEOUT_MS = 10_000; // 非表示スペース向け作成時にPTY起動を待つ上限（park に persistentProcessId が要る）
// モバイル画面幅に合わせた寸法申告のリース。
//
// PTYを細くしたまま戻せなくなる事故を根本から防ぐための仕組み。「モバイルがオフラインに
// なった」通知に頼ると、アプリのタスクキルや圏外でソケットが half-open のまま残った場合に
// 復帰できない（リレーはモバイルソケットの生死を監視していない。キープアライブpingを
// 送っているのはPCだけで、DOはエッジ自動応答で寝たままハイバネートする）。
// そこでモバイルには申告を定期更新させ、更新が途絶えたらPC側の判断で寸法を戻す。
const TERM_VIEWPORT_LEASE_MS = 60_000;       // この時間更新が無ければ申告を捨てる
const TERM_VIEWPORT_SWEEP_MS = 15_000;       // 満了チェックの周期
// スマホがターミナルを離れた（detach・申告の取り下げ）後も、この間は縮めた寸法を保つ（W2-19）。タブを
// 行き来するたびに PC のターミナルが伸び縮みし、TUI が全画面を描き直すのを避ける。戻る前に同じ寸法で
// 申告し直されれば、PTY には何も起きない。
const TERM_VIEWPORT_RELEASE_GRACE_MS = 4_000;
// スワイプ1回で送れるスクロール行数の上限。速くなぞったときに大量のキーを撃ち込まない。
const TERM_SCROLL_MAX_LINES = 40;
// マウスホイール1刻みで進む行数の目安（多くのTUIが採用する慣習値）。モバイル側は行数で
// 申告してくるため、ホイールで送るときはこの値で割ってホイール刻み数へ変換する。
// 割らずに1行=1刻みで送ると、同じスワイプでも矢印キー経路の約3倍スクロールしてしまう。
const TERM_SCROLL_LINES_PER_WHEEL_TICK = 3;

/** VTスナップショットを送る理由（計測でどの経路が転送量を占めるか切り分けるため）。 */
type TermSnapshotReason = 'attach' | 'flow' | 'resize';

/** epoch対応クライアントがattach中のターミナル1つ分の同期プロトコル状態。 */
interface TermSyncState {
	/** モバイルが attach 時に採番した世代番号（送信フレームへ毎回付与する）。 */
	epoch: number;
	/** 現在のattachが明示交渉したdata encoding。別epochへ持ち越さない。 */
	dataEncoding?: string;
	/** 直近に送信したseq（送信直前にインクリメント。snapshotも消費する）。 */
	seq: number;
	/** 送信済み・未ACKのフレーム（フロー制御の残量計算用）。 */
	inflight: { seq: number; chars: number; sentAt?: number }[];
	unackedChars: number;
	/** まとめ送りバッファへ最初の 1 チャンクを入れた時刻（通信の計測がオンのときだけ）。 */
	coalesceStartedAt?: number;
	/** フロー制御で生ストリーム転送を停止中（ptyは止めない。ACKが追いつくとsnapshotで再同期）。 */
	suspended: boolean;
	/** suspend中に出力を破棄した（=再開時にsnapshot再同期が必要）。 */
	droppedWhileSuspended: boolean;
	/** onData のまとめ送りバッファ。 */
	pending: string[];
	pendingChars: number;
	coalesceTimer: ReturnType<typeof setTimeout> | undefined;
	resizeTimer: ReturnType<typeof setTimeout> | undefined;
	/**
	 * resizeTimer が送るスナップショットの理由。attach で寸法が変わったときは attach のスナップショットをリサイズの
	 * 再同期にまとめるので（1 回だけ送る）、続くリサイズの通知で予約し直しても `attach` のまま残す。
	 */
	resizeReason?: TermSnapshotReason;
}

/**
 * shared process のリレーサービスと、このウィンドウのワークスペース/ターミナルを橋渡しする。
 * - state: ワークスペース・ターミナル・エージェント状態のスナップショットを push
 * - term: モバイルからの attach/input を処理し、ターミナル出力を stream 送信
 *
 * scm / fs チャネルは本クラスが処理する（handleScmInbound / handleFsInbound）。browser
 * チャネルは shared process 側（paradisMobileBrowserMirror.ts）と renderer 側の
 * contribution（paradisMobileRelay.contribution.ts）で実装している。
 */
export class ParadisMobileWorkspaceProvider extends Disposable {
	readonly initialAgentPanesReady: Promise<void>;
	private readonly markInitialAgentPanesReady: () => void;
	private agentPanesRevision = 0;
	private confirmedAgentPaneTokens = new Set<string>();
	private readonly provisionalAgentPaneTokens = new Set<string>();
	// ターミナルID → PC側出力listener（全モバイル購読者へ分配するため1端末1本）。
	private readonly attachedTerminals = this._register(new DisposableMap<number>());
	// ターミナルID → 出力を購読中のモバイルID。
	private readonly terminalSubscribers = new Map<number, Set<string>>();
	// エージェント状態の遷移検知用（stateKey → 直近の状態）。
	private readonly previousScopeStatus = new Map<string, string>();
	/** ペインごとの前回の状態（通知の送り主を「今回その状態へ変わったペイン」にするため）。 */
	private readonly previousInstanceStatus = new Map<number, string>();
	// attach時のVTスナップショット生成に使う serialize addon（PC側xtermの現画面を
	// エスケープシーケンス込みでシリアライズし、モバイルのxtermで完全再現するため）。
	private readonly xtermAddonImporter = new XtermAddonImporter();
	// raw xterm → その端末に一度だけ load した serialize addon（端末ごとに1つ）。
	private readonly serializeAddons = new WeakMap<object, { serialize(options?: { scrollback?: number }): string }>();
	// mobileId + ターミナルID → 独立したepoch/seq/ACK状態。
	private readonly termSyncStates = new Map<string, TermSyncState>();
	/** 通信の計測（F0）: モバイルの入力を PTY へ書いてから、そのターミナルの最初の出力まで。 */
	private readonly linkEchoTracker = new ParadisMobileEchoTracker();
	// ターミナルID → これまでに流れた出力の末尾で閉じていない制御シーケンス（W2-18）。snapshot の後の
	// 最初のチャンクの前に付けて送る（snapshot には PC の xterm の解析途中の状態が載らないため）。
	// 出力を購読している間だけ追う（購読を始める前に読まれた分は分からない）。
	private readonly termEscapeTails = new Map<number, string>();
	// mobileId + ターミナルID → そのモバイルが読める画面寸法（申告があったものだけ）と、
	// 最後に申告を受け取った時刻。申告はリース制で、更新が途絶えたら期限切れで捨てる。
	// instanceId を値に持たせているのは、期限切れの掃除でキー文字列を再パースしないため
	// （パースに失敗すると台帳からは消えるのに override は解除されず、この機能が防ごうと
	// している「細いまま戻らない」がそのまま残る）。
	private readonly termViewports = new Map<string, { instanceId: number; viewport: IParadisMobileTerminalViewport; renewedAt: number }>();
	// ターミナルID → 最後に適用した寸法。リースの更新（同じ値の再申告）で毎回
	// setOverrideDimensions を叩かないためのガード。同値でも PTY への IPC は走るため、
	// 20秒ごとの更新が端末数ぶん積み上がる（ConPTY は同値リサイズでも再レイアウトする）。
	private readonly termAppliedDimensions = new Map<number, { cols: number; rows: number }>();
	// リース満了を掃く周期タイマー（申告が1つも無い間は動かさない）。
	private readonly viewportLeaseSweeper = this._register(new IntervalTimer());
	private viewportLeaseSweeperRunning = false;
	// 寸法の上書きを「自分が」掛けているターミナルID。拡張機能が握っている override を
	// 解除時に巻き込まないよう、自分で掛けた分だけを覚えておく。
	private readonly termOverriddenInstanceIds = new Set<number>();
	// mobileId + ターミナルID → PC で［PC の幅に戻す］が押された購読（W2-19）。その購読の申告は、
	// スマホが detach する（ターミナルを開き直す）か reclaim 付きで申告し直すまで使わない。
	private readonly termViewportRevoked = new Set<string>();
	// ターミナルID → 離れた後に PC の寸法へ戻すまでの猶予のタイマー（W2-19）。
	private readonly termViewportReleaseTimers = new Map<number, ReturnType<typeof setTimeout>>();
	// モバイル発の /model・/effort 切替でClaude TUIが出す確認ダイアログを自動確定するガード。
	// 注入された logService を使うので、作るのは constructor の中（define-class-fields-check）。
	private readonly modelSwitchGuard: ParadisAgentModelSwitchGuard;
	// PC本体のバッテリー状態（Battery Status API）。未対応環境ではundefinedのまま＝state未配信。
	private battery: IParadisMobileDesktopBattery | undefined;
	private readonly mobileWarmLeases: ParadisMobileWarmLeaseProvider;
	/** mobileId/requestId → 現在のWord Diff世代。新世代・cancel・disposeで即座に打ち切る。 */
	private readonly mobileOfficeOperations = new Map<string, { readonly generation: number; readonly cancellation: CancellationTokenSource }>();
	constructor(
		private readonly sendFrame: (frame: IParadisMobileInboundFrame) => void,
		private readonly windowId: number,
		private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		private readonly terminalService: ITerminalService,
		private readonly terminalGroupService: ITerminalGroupService,
		private readonly terminalEditorService: ITerminalEditorService,
		private readonly terminalScopeService: IParadisTerminalScopeService,
		private readonly worktreeService: IParadisWorktreeService,
		private readonly spaceNotesService: IParadisSpaceNotesService,
		private readonly agentStatusStore: IParadisAgentStatusStore,
		private readonly logService: ILogService,
		private readonly fileService: IFileService,
		private readonly environmentService: IEnvironmentService,
		private readonly languageService: ILanguageService,
		private readonly extensionService: IExtensionService,
		private readonly themeService: IThemeService,
		private readonly sharedProcessService: ISharedProcessService,
		/**
		 * その URI が「このウィンドウから触れてよい場所」か。file はローカルなので常に true、
		 * vscode-remote は接続中の authority と一致する場合だけ true。
		 *
		 * 別ホストで登録した古い vscode-remote や、未接続中の vscode-remote を「手元」として
		 * 扱ってしまうと、たまたま絶対パスが一致する手元の無関係なリポジトリ/フォルダへ誤って
		 * 到達できてしまう（`runGit` は書き込みを伴うため実害が大きい。PR状態・ブランチ表示・
		 * 検索も、無関係な手元の内容を返す事故になる）。file/vscode-remote の許可判定は
		 * すべてこの関数を通すこと。
		 */
		private readonly isReachableWorkspaceUri: (uri: URI) => boolean,
		// 対象リポジトリ/worktree の URI から、git を動かすマシンを解決するのは呼び出し元
		// （paradisChannelHostResolver）の役目。ここは file・vscode-remote どちらの URI も
		// そのまま受け取れる。unresolved: 'reject' で解決できない場合は reject する。
		private readonly runGit: (repoUri: URI, args: readonly string[]) => Promise<IParadisGitResult>,
		private readonly paneTokenService: IParadisPaneTokenService,
		private readonly terminalIdentityService: IParadisTerminalIdentityService,
		private readonly syncTerminalState: (state: IParadisMobileWindowStateV2) => void,
		private readonly syncAgentPanes: (revision: number, entries: readonly { terminalId: number; token: string; cwd?: string; ws?: string }[]) => Promise<void>,
		private readonly completeTerminalOperation: (mobileId: string, operationId: string, status: ParadisMobileTerminalOperationStatus) => Promise<void>,
		private readonly claimAgentAction: (mobileId: string, requestId: string, token: string, epoch: string) => Promise<'claimed' | 'stale' | 'expired'>,
		private readonly continueAgentInteraction: (mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, windowId: number) => Promise<'valid' | 'completed' | 'stale'>,
		private readonly finalizeAgentInteraction: (mobileId: string, requestId: string, token: string, outcome: 'accepted' | 'failed') => Promise<void>,
		private readonly validateAgentAction: (mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, windowId: number) => Promise<boolean>,
		// search対象がどのマシンにあるかは呼び出し元（paradisRemoteSearchHostResolver）が
		// root の scheme/authority から解決する。
		private readonly searchFiles: (root: URI, query: string, maxResults: number, dir?: string) => Promise<{ files: string[]; truncated: boolean }>,
		private readonly searchText: (root: URI, query: string, maxResults: number, dir?: string) => Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }>,
		private readonly fetchUsageDashboard: (bypassCache: boolean) => Promise<IParadisCcusageDashboardData>,
		setUsageWarmLease: (ownerId: string, active: boolean) => Promise<void>,
		// PARA-PATCH: RTK節約データのモバイル配信。実体は rtk のバックエンド(接続中は接続先の REH)
		private readonly fetchRtkSavings: (bypassCache: boolean) => Promise<IParadisRtkDashboardData>,
		// AIリミット(Rate Limit)スナップショット。実体は limitsMonitor のクライアント。claudeFromLocal は
		// SSH のウィンドウでも Claude を手元のアカウントで返す（paradisMobileLimitsClaudeFromLocal）。
		// 返す値はモバイルへ送る形（paradisMobileLimitsSnapshot。PC で隠したアカウントは除いてある）
		private readonly fetchLimitsSnapshot: (bypassCache: boolean, claudeFromLocal: boolean) => Promise<IParadisMobileLimitsSnapshot>,
		// GitHub API利用状況。実体は githubMetrics の shared process バックエンド（PC版と同じクライアント）
		private readonly fetchGithubMetrics: (bypassCache: boolean) => Promise<IParadisGithubMetricsSnapshot>,
		// worktree（スペース）作成。実体は paradisWorktreeHeadlessCreate.ts（contribution側で
		// instantiationService.invokeFunction に束ねて渡される。runGit等と同じコールバック方式）
		// agentsOnly: モバイルのチャットがモデルの候補だけを取りに来たとき（リポジトリ一覧は空で返す）
		private readonly getWorktreeCreateForm: (options?: { readonly agentsOnly?: boolean }) => Promise<IParadisWorktreeCreateFormData>,
		// 会話の途中で切り替えてよい Claude のモデル。実体は paradisGetSwitchableClaudeModels（新しいスペースの候補と違い、
		// 別名の無い系統の古い版（Mythos 5.2 が出た後の claude-mythos-5-1 など）も含む）
		private readonly getSwitchableClaudeModels: () => readonly { readonly id: string; readonly resolvedModel?: string }[],
		private readonly createWorktree: (request: IParadisHeadlessWorktreeRequest) => Promise<IParadisHeadlessWorktreeResult>,
		// 既存ワークスペースへのエージェント起動。実体は paradisLaunchAgentInWorkspace
		private readonly launchAgentInWorkspace: (request: IParadisAgentLaunchInWorkspaceRequest) => Promise<void>,
		// 各リポジトリ/worktree の現在ブランチに紐づく PR 状態。実体は PC 版 Workspaces ビューと同じ
		// paradis.workspaceSwitch.getPrStatuses コマンド（contribution側で束ねて渡される）。
		// SSH 接続先のリポジトリでも正しいマシンの gh を使えるよう、URI をそのまま渡す
		// （コマンド側で paradisWorktreeGitHostResolver がホストを解決する）。
		// activeUris は今いるスペース（PC で開いている・スマホで開いている）。それは5分、ほかは15分ごとに取り直される。
		private readonly getPrStatuses: (uris: readonly URI[], activeUris: readonly URI[]) => Promise<Record<string, IParadisPrStatus> | undefined>,
		// PC本体のCPU/メモリ/ディスクと Para Code 内訳。実体は resourceMonitor のクライアント
		// （収集はメインプロセス。モバイルの「システム」画面が開いている間だけ呼ばれる）
		private readonly fetchResourceReport: (force: boolean, history?: unknown) => Promise<IParadisResourceMonitorMobileReport>,
		// スペース(リポジトリ/worktree)ごとのディスク使用量。実体は spaceDisk のクライアント
		// （計測は shared process。1周に数十秒かかるので裏で温めた結果が即座に返る）
		private readonly fetchSpaceDisk: (bypassCache: boolean) => Promise<IParadisSpaceDiskResult>,
		setSpaceDiskWarmLease: (ownerId: string, active: boolean, cancellation?: AbortSignal) => Promise<void>,
		// コマンドプリセット（PC版と同一の定義・同一の実行経路）。モバイルの一覧と実行はここを通す
		private readonly presetService: IParadisPresetService,
		// SSH 接続先の環境を引くのに使う。モバイルからの添付は「エージェントが実際に動いている側」
		// へ置かないと、接続先のエージェントが開けないパスを渡すことになる（未指定なら常に手元へ置く）
		private readonly remoteAgentService?: IRemoteAgentService,
		// このウィンドウの接続先（ローカル/SSHリモート等）を都度解決する。モバイルの「接続先セグメント」
		// (rtk/ccusage/rate limit/GitHub API)向け。ラベルは拡張機能のフォーマッタ登録が遅れて届くため、
		// 呼び出し元（contribution）が onDidChangeFormatters で pushState() を呼び直す前提のコールバック。
		private readonly resolveWindowHost?: () => IParadisMobileWindowHost,
		// 登録表（paradisMobileRequestHandlers.ts）で受ける新しい種類に、サービスとモバイルの capability を渡す口。
		// 未指定（テスト等）なら登録表は引かない。
		private readonly requestHandlerServices?: Pick<IParadisMobileRequestHost, 'invokeFunction' | 'getMobileCapabilities' | 'getMobileWireVersion'>,
		// 「スペース」の一覧のセクション（Q601・Q683）。State の項目に所属を埋める（state.sections.v1）。未指定（テスト等）なら載せない
		private readonly sectionServices?: { readonly workspaceSections: IParadisWorkspaceSectionsService; readonly spaceSections: IParadisSpaceSectionsService },
	) {
		super();
		this.modelSwitchGuard = this._register(new ParadisAgentModelSwitchGuard(this.logService));
		this.mobileWarmLeases = this._register(new ParadisMobileWarmLeaseProvider(setUsageWarmLease, setSpaceDiskWarmLease));
		let markInitialAgentPanesReady!: () => void;
		this.initialAgentPanesReady = new Promise<void>(resolve => { markInitialAgentPanesReady = resolve; });
		this.markInitialAgentPanesReady = markInitialAgentPanesReady;
		// PC の画面の［PC の幅に戻す］（W2-19、paradisMobileViewportBanner.contribution.ts）を受ける。
		this._register(paradisMobileTerminalViewportStatus.setController({ takeBack: instanceId => this.takeBackTerminalViewport(instanceId) }));

		// 状態が変わったらスナップショットを再送。エージェント状態の変化は通知判定も行う。
		// 再送はイベント起点では100msに集約する（特にウィンドウリサイズ中の
		// onDidChangeInstanceDimensions はインスタンス数×フレーム数で連射されるため、
		// そのまま送るとリレー帯域を浪費する）。
		this._register(this.workspaceSwitchService.onDidChangeRepositories(() => { this.refreshBranches(); this.kickPrStatusRefresh(); this.pushStateSoon(); }));
		// 切替はエディタターミナルのpark/unpark（allInstances の増減）を伴うため、agentペイン対応表も同期し直す
		this._register(this.workspaceSwitchService.onDidSwitchScope(() => { this.pushStateSoon(); this.pushAgentPanesSoon(); }));
		this._register(this.agentStatusStore.onDidChangeAgentStatuses(() => { this.detectAndNotify(); this.pushStateUrgentSoon(); }));
		this._register(this.terminalService.onDidChangeInstances(() => this.pushStateSoon()));
		this._register(this.terminalService.onDidDisposeInstance(instance => this.codexComposerResidue.delete(instance)));
		this.codexAutoContinue = this._register(new ParadisCodexAutoContinueWindow(this.terminalService, (instanceId, token) => this.findAuthoritativePaneInstance(instanceId, token),
			(token, requestId, phase) => this.codexAutoContinueReport?.(token, requestId, phase) ?? Promise.resolve(false)));
		this._register(this.terminalIdentityService.onDidChange(() => this.pushStateSoon()));
		// タイトル変更（F2手動リネーム、モバイルからのrename、プロセス由来の自動タイトルなど）を
		// 他のペアリング端末・他ウィンドウへも伝播する。名前の変更（F2・モバイルからの rename）は
		// 通知の見出しに使われるので、オフラインでも 5 秒のまとめを通さずに送る。
		this._register(this.terminalService.onAnyInstanceTitleChange(instance => instance.titleSource === TitleEventSource.Api ? this.pushStateUrgentSoon() : this.pushStateCosmeticSoon()));
		// park/unpark（ワークスペース切り替えでの退避/復帰）は instances イベントに乗らないため groups 変化でも再送する
		this._register(this.terminalGroupService.onDidChangeGroups(() => this.pushStateSoon()));
		// PC側のリサイズで cols/rows が変わったら再送（モバイルのxtermが同寸法に追従する）
		this._register(this.terminalService.onDidChangeInstanceDimensions(() => this.pushStateCosmeticSoon()));
		// attach中ターミナルのリサイズは、寸法確定後にVTスナップショットで再同期する。
		// 生ストリームだけだと「新寸法向けの再描画がモバイルの旧寸法xtermへ書かれる」レースが
		// 構造的に残り、特に代替バッファ（TUI）はリサイズでリフローされないため崩れたままになる。
		this._register(this.terminalService.onDidChangeInstanceDimensions(instance => this.scheduleResizeResync(instance)));
		// worktree（スペース）の増減もワークスペース一覧に反映する（PR 状態も前倒しで取り直す）
		this._register(this.worktreeService.onDidChangeWorktrees(() => { this.kickPrStatusRefresh(); this.pushStateSoon(); }));
		// メモの未完了件数はワークスペース一覧に載るため、PC側で編集されたらモバイルへも反映する
		this._register(this.spaceNotesService.onDidChangeNotes(() => this.pushStateSoon()));
		// セクションの名前・色・割り当てだけを変えたときは並び（onDidChangeRepositories / onDidChangeWorktrees）が動かないので、
		// ここで送り直す。開閉だけの変更でも通知は来るが、State は変わらないので pushStateNow が送らずに済ませる
		if (this.sectionServices !== undefined) {
			this._register(paradisOnDidChangeMobileSections(this.sectionServices, () => this.pushStateSoon()));
		}
		// agentチャネル用: terminalId ⇔ ペイントークンの対応を shared process へ同期する
		// （チャットミラーが attach(id) を transcript へ解決するのに使う）。
		this._register(this.paneTokenService.onDidChange(() => { this.pushStateSoon(); this.pushAgentPanesSoon(); }));
		// 起動時の孤児エディタターミナル復活（reviveOrphanedScopedEditorTerminals）等、
		// park台帳への登録はterminalServiceのイベントに乗らない。スコープ確定の変化を
		// 再送のトリガーにして、復活したペインが state / agentペイン対応表へ確実に載るようにする。
		this._register(this.terminalScopeService.onDidChangeStableScope(() => { this.pushStateSoon(); this.pushAgentPanesSoon(); }));
		// イベント起点の対応表の同期は 500ms に 1 回へまとめる（同期は全ペインの cwd を調べ直すので、起動時の
		// 復元のように 1 ペインで何度も発火する間に毎回走らせない）。すぐ要る同期（shared process からの要求・
		// coordinator）は syncAgentPaneRegistry() を直接呼ぶ。
		this._register(this.terminalService.onDidChangeInstances(() => this.pushAgentPanesSoon()));
		this._register(this.terminalService.onAnyInstanceProcessIdReady(() => this.pushAgentPanesSoon()));
		this._register(this.terminalService.onDidChangeInstanceCapability(() => this.pushAgentPanesSoon()));
		void this.pushAgentPanes();
		this.refreshBranches();
		void this.trackBattery();
	}

	/**
	 * Mobile relayが有効な間だけstate push計測タイマーを動かす。
	 *
	 * 無効化時は、停止済みタイマーのキュー済みcallbackが実行されても古い集計を報告しないよう、
	 * 集計も同時に捨てる。
	 */
	setStatePushMetricsEnabled(enabled: boolean): void {
		if (this.statePushMetricsEnabled === enabled) {
			return;
		}
		this.statePushMetricsEnabled = enabled;
		const generation = ++this.statePushMetricsGeneration;
		if (!enabled) {
			this.statePushMetricsTimer.cancel();
			this.resetStatePushMetrics();
			return;
		}
		this.resetStatePushMetrics();
		this.statePushMetricsTimer.cancelAndSet(() => {
			if (this.statePushMetricsEnabled && generation === this.statePushMetricsGeneration) {
				this.reportStatePushMetrics();
			}
		}, 60_000);
	}

	/**
	 * モバイル連携の設定の有効・無効を受ける（`ParadisMobileRelayRendererLifecycle` が構築直後と設定変更で呼ぶ）。
	 * 無効の間に溜めた変化は、有効へ転じたときに 1 回だけ送る。
	 */
	setStateSyncEnabled(enabled: boolean): void {
		if (this.stateSyncEnabled === enabled) {
			return;
		}
		this.stateSyncEnabled = enabled;
		if (!enabled) {
			if (this.offlineStatePushScheduler.isScheduled()) {
				// 送り損ねた変化は、有効へ戻したときに送る
				this.offlineStatePushScheduler.cancel();
				this.statePendingWhileDisabled = true;
			}
			return;
		}
		if (this.branchesStale) {
			this.refreshBranches();
		}
		if (this.statePendingWhileDisabled) {
			this.statePendingWhileDisabled = false;
			this.pushStateSoon();
		}
	}

	private reportStatePushMetrics(): void {
		if (this.pushStateCalls === 0 && this.snapshotMetrics.size === 0) {
			return;
		}
		const { pushStateCalls: calls, pushStateSkipped: skipped } = this;
		const snapshots = [...this.snapshotMetrics].map(([reason, m]) => `${reason}=${m.count}/max${m.maxChars}/total${m.totalChars}`).join(' ');
		this.resetStatePushMetrics();
		this.logService.info(`[paradisMobileRelay][metrics] state push: ${calls} calls, ${skipped} skipped (no change), ${calls - skipped} forwarded, terminals=${this.allInstances().length}, stateBytes=${this.lastPushedSnapshot?.length ?? 0}${snapshots.length > 0 ? ` | terminal snapshots: ${snapshots}` : ''}`);
	}

	private resetStatePushMetrics(): void {
		this.pushStateCalls = 0;
		this.pushStateSkipped = 0;
		this.snapshotMetrics.clear();
	}

	/**
	 * PC本体のバッテリー状態を購読してstateへ載せる（モバイルのLive Activity表示用）。
	 * levelは5%刻みへ量子化し、1%ごとのstate全体再送でリレー帯域を浪費しないようにする。
	 */
	private async trackBattery(): Promise<void> {
		const getBattery = (navigator as Partial<{ getBattery(): Promise<INavigatorBatteryManager> }>).getBattery;
		if (typeof getBattery !== 'function') {
			return;
		}
		let manager: INavigatorBatteryManager;
		try {
			manager = await getBattery.call(navigator);
		} catch (err) {
			this.logService.trace('[paradisMobileRelay] battery status unavailable', err);
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const apply = () => {
			const level = Math.max(0, Math.min(100, Math.round(manager.level * 100 / 5) * 5));
			const next: IParadisMobileDesktopBattery = { level, charging: manager.charging };
			if (this.battery?.level === next.level && this.battery.charging === next.charging) {
				return;
			}
			this.battery = next;
			this.pushStateCosmeticSoon();
		};
		manager.addEventListener('levelchange', apply);
		manager.addEventListener('chargingchange', apply);
		this._register(toDisposable(() => {
			manager.removeEventListener('levelchange', apply);
			manager.removeEventListener('chargingchange', apply);
		}));
		apply();
	}

	/**
	 * terminalId ⇔ ペイントークン対応表を shared process のチャットミラーへ同期する。
	 * cwd はhook未発火時のセッション探索フォールバック（~/.claude/projects の逆引き）に使う。
	 */
	syncAgentPaneRegistry(): Promise<void> {
		this.refreshAgentPaneCwdListeners();
		const revision = ++this.agentPanesRevision;
		const livePanes = paradisCollectLivePaneInstances(this.terminalService, this.terminalGroupService, this.paneTokenService);
		const result = Promise.all(livePanes.map(async ({ instance: inst, token }) => {
			const cwd = await paradisResolveLocalAgentPaneCwd(inst);
			const ws = this.resolveTerminalStateKey(inst.instanceId);
			return { terminalId: inst.instanceId, token, ...(cwd !== undefined ? { cwd } : {}), ...(ws !== undefined ? { ws } : {}) };
		})).then(entries => this.syncAgentPanes(revision, entries.filter(entry =>
			this.paneTokenService.getInstanceForToken(entry.token) === entry.terminalId
			&& this.paneTokenService.getTokenForInstance(entry.terminalId) === entry.token,
		))).then(() => this.markInitialAgentPanesReady());
		void result.catch(err => this.logService.warn('[paradisMobileRelay] pushAgentPanes failed', err));
		return result;
	}

	private pushAgentPanes(): Promise<void> {
		return this.syncAgentPaneRegistry();
	}

	/** イベント起点の対応表の同期。cwd の変化と同じ 500ms の間引き（`agentPaneCwdSyncScheduler`）に乗せる。 */
	private pushAgentPanesSoon(): void {
		scheduleUnlessScheduled(this.agentPaneCwdSyncScheduler);
	}

	private readonly agentPaneCwdListeners = this._register(new DisposableMap<number>());
	/**
	 * 作業フォルダの変化による同期は 500ms に 1 回へまとめる（同期は全ペインを調べ直すので、cd が続く
	 * たびに走らせない）。`isScheduled()` のガードで間引くので、cd が続いても 500ms ごとに 1 回は流れる。
	 */
	private readonly agentPaneCwdSyncScheduler = this._register(new RunOnceScheduler(() => { void this.pushAgentPanes(); }, 500));

	private refreshAgentPaneCwdListeners(): void {
		const instances = paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService);
		const liveInstanceIds = new Set(instances.map(instance => instance.instanceId));
		for (const instanceId of [...this.agentPaneCwdListeners.keys()]) {
			if (!liveInstanceIds.has(instanceId)) {
				this.agentPaneCwdListeners.deleteAndDispose(instanceId);
			}
		}

		for (const instance of instances) {
			if (this.agentPaneCwdListeners.has(instance.instanceId)) {
				continue;
			}
			const listeners = new DisposableStore();
			const cwdListener = listeners.add(new MutableDisposable());
			const bindCwdListener = () => {
				const capability = instance.capabilities.get(TerminalCapability.CwdDetection)
					?? instance.capabilities.get(TerminalCapability.NaiveCwdDetection);
				cwdListener.value = capability?.onDidChangeCwd(() => {
					this.pushAgentPanesSoon();
				});
			};
			bindCwdListener();
			listeners.add(instance.capabilities.onDidAddCapability(() => {
				bindCwdListener();
				this.pushAgentPanesSoon();
			}));
			listeners.add(instance.capabilities.onDidRemoveCapability(() => bindCwdListener()));
			listeners.add(instance.onDisposed(() => this.agentPaneCwdListeners.deleteAndDispose(instance.instanceId)));
			this.agentPaneCwdListeners.set(instance.instanceId, listeners);
		}
	}

	private readonly pushStateScheduler = this._register(new RunOnceScheduler(() => this.pushState(), 100));
	/** オンラインのモバイルが居ない間の再送（5 秒に 1 回。`pushState` の説明を参照）。 */
	private readonly offlineStatePushScheduler = this._register(new RunOnceScheduler(() => this.pushStateNow(false), 5_000));
	/**
	 * モバイル連携の設定が有効か。無効（既定）の間は、イベント起点のスナップショットの組み立てと
	 * shared process への送信、ブランチ名の取得をしない。`force` の送信（起動時の初回同期など）は止めない。
	 */
	private stateSyncEnabled = false;
	private statePendingWhileDisabled = false;
	/**
	 * 通知の材料（エージェントの状態・エージェント端末のトークン・名前の変更）が変わったか。
	 * shared process は通知の見出しと飛び先を state から引くので、オフラインでも 5 秒のまとめを通さずに送る。
	 */
	private stateUrgentPending = false;
	private branchesStale = false;
	/**
	 * 見た目だけの変化（タイトル・cols/rows・バッテリー）専用の遅いスケジューラ。
	 * これらは表示が少し遅れても実害がない一方、TUIはタイトルを連射するため、構造変化と
	 * 同じ100msで流すと state がほぼ絶え間なく飛ぶ。
	 */
	private readonly pushStateCosmeticScheduler = this._register(new RunOnceScheduler(() => this.pushState(), 500));

	/**
	 * イベント起点のスナップショット再送（100msに集約）。
	 * public: contribution側の外部イベント（例: `ILabelService.onDidChangeFormatters`）からも
	 * 合流させたいため。呼び出し元を増やす場合も、この100ms集約に乗せることを優先すること
	 * （`pushState()`を直接呼ぶと、連続発火時にフルスナップショット構築が都度走る）。
	 */
	pushStateSoon(): void {
		// 構造変化のスナップショットには見た目の変化も入るので、待たせていたぶんは取り下げる。
		this.pushStateCosmeticScheduler.cancel();
		scheduleUnlessScheduled(this.pushStateScheduler);
	}

	/** 通知の材料が変わったときの再送。100ms の集約には乗せ、オフラインの 5 秒のまとめは通さない。 */
	private pushStateUrgentSoon(): void {
		this.stateUrgentPending = true;
		this.pushStateSoon();
	}

	/**
	 * 見た目だけの変化の再送（500msに集約）。
	 *
	 * **`isScheduled()` のガードは絶対に外さないこと。** 素の `schedule()` は既存タイマーを
	 * 張り直す＝デバウンスになるため、タイトルを連射するTUIが動いている間、state が永久に
	 * 更新されなくなる（スロットルなら必ず500msごとに1回は流れる）。
	 */
	private pushStateCosmeticSoon(): void {
		// 構造変化が既に予約されていれば、そちらが見た目の変化ごと運ぶので何もしない。
		if (!this.pushStateCosmeticScheduler.isScheduled() && !this.pushStateScheduler.isScheduled()) {
			this.pushStateCosmeticScheduler.schedule();
		}
	}

	/** 直近に shared process へ渡したスナップショットのJSON（無変化再送の打ち切り用）。 */
	private lastPushedSnapshot: string | undefined;
	/** 計測用: pushState の呼び出し回数と、そのうち無変化で打ち切った回数。 */
	private pushStateCalls = 0;
	private pushStateSkipped = 0;
	// state push計測は有効時だけ動かし、無効なworkbenchではrendererの定期起床を作らない。
	private readonly statePushMetricsTimer = this._register(new IntervalTimer());
	private statePushMetricsEnabled = false;
	private statePushMetricsGeneration = 0;
	/**
	 * 計測用: VTスナップショットの送信実績（理由別の件数と最大文字数）。
	 * 1件ごとに出すとフロー制御の追いつきが連発する状況——まさに測りたい場面——で
	 * ログが溢れるため、集計して1分ごとの1行に畳み込む。
	 */
	private readonly snapshotMetrics = new Map<TermSnapshotReason, { count: number; maxChars: number; totalChars: number }>();

	private recordSnapshotMetric(reason: TermSnapshotReason, chars: number): void {
		const entry = this.snapshotMetrics.get(reason) ?? { count: 0, maxChars: 0, totalChars: 0 };
		entry.count++;
		entry.totalChars += chars;
		entry.maxChars = Math.max(entry.maxChars, chars);
		this.snapshotMetrics.set(reason, entry);
	}

	// リポジトリID → 現在のブランチ名（state スナップショット用の非同期キャッシュ）。
	private readonly branchCache = new Map<string, string>();

	// ---- PR 状態（ワークスペースid → 現在ブランチの GitHub PR）のポーリング ----
	// PC版 Workspaces ビューと同じ間隔。gh の GitHub API 呼び出しを伴うため、
	// モバイルが1台もオンラインでない間はポーリングを止める。
	private static readonly PR_STATUS_POLL_INTERVAL_MS = 300_000;
	private readonly prStatusCache = new Map<string, IParadisPrStatus>();
	/**
	 * スマホが最後に名指ししたスペース（scm・ファイル・ターミナルの要求の ws）。スマホで開いているスペースとして、
	 * PC で開いているスペースと同じく PR を5分ごとに取り直させる（ほかは15分）。
	 */
	private mobileOpenedWs: string | undefined;
	private mobileOnline = false;
	private prStatusesInFlight = false;
	private readonly prStatusScheduler = this._register(new RunOnceScheduler(() => { this.refreshPrStatuses().catch(() => { /* refreshPrStatuses内で処理済み */ }); }, ParadisMobileWorkspaceProvider.PR_STATUS_POLL_INTERVAL_MS));

	/** リポジトリ/worktree 構成が変わった直後の前倒し取得（オンライン時のみ）。 */
	private kickPrStatusRefresh(): void {
		if (this.mobileOnline) {
			this.prStatusScheduler.schedule(0);
		}
	}

	/** contribution が relay の接続状態（オンラインのモバイル台数 > 0）を反映する。 */
	setMobileOnline(online: boolean): void {
		if (this.mobileOnline === online) {
			return;
		}
		this.mobileOnline = online;
		if (online) {
			// 待たせていたオフラインの再送は、100ms の集約へ移して送る。contribution の pushState(true) は
			// getStatus() を待つ前に送られるので、その間の変化はこの再送でしか運ばれない。
			if (this.offlineStatePushScheduler.isScheduled()) {
				this.offlineStatePushScheduler.cancel();
				this.pushStateSoon();
			}
			// オンラインへ転じた瞬間に1回即時取得し、以後は間隔ポーリング
			this.prStatusScheduler.schedule(0);
		} else {
			this.prStatusScheduler.cancel();
		}
	}

	/** 各ワークスペース（リポジトリ本体 + worktree）の PR 状態を取得し、変化があれば state を再送する。 */
	private async refreshPrStatuses(): Promise<void> {
		if (!this.mobileOnline) {
			return;
		}
		if (this.prStatusesInFlight) {
			this.prStatusScheduler.schedule();
			return;
		}
		// fsPath → ワークスペースid（stateスナップショットの workspaces[].id と同じキー体系）。
		// キーは呼び出し先 (paradis.workspaceSwitch.getPrStatuses コマンド) が結果を返す際の
		// キーと揃える必要があり、そちらは常に resource.fsPath (URI.revive 後、呼び出し元
		// =このウィンドウの OS でのパス表記) を使う。SSH 接続先のリポジトリでも scheme を
		// vscode-remote のまま渡す — git を動かすマシンの解決はコマンド側 (paradisWorktreeGitHostResolver)
		// に任せる。
		const pathToWsId = new Map<string, string>();
		const uris: URI[] = [];
		const activeWs = new Set([this.workspaceSwitchService.activeStateKey, this.mobileOpenedWs]);
		const activeUris: URI[] = [];
		for (const repo of this.workspaceSwitchService.repositories) {
			if (!this.isReachableWorkspaceUri(repo.uri)) {
				continue;
			}
			pathToWsId.set(repo.uri.fsPath, repo.id);
			uris.push(repo.uri);
			if (activeWs.has(repo.id)) {
				activeUris.push(repo.uri);
			}
			for (const worktree of this.worktreeService.getWorktrees(repo.id)) {
				if (!worktree.missing && this.isReachableWorkspaceUri(worktree.uri)) {
					pathToWsId.set(worktree.uri.fsPath, paradisWorktreeStateKey(worktree.uri));
					uris.push(worktree.uri);
					if (activeWs.has(paradisWorktreeStateKey(worktree.uri))) {
						activeUris.push(worktree.uri);
					}
				}
			}
		}
		if (uris.length === 0) {
			this.prStatusScheduler.schedule();
			return;
		}
		this.prStatusesInFlight = true;
		try {
			// 全件を渡すが、gh が走るのは期限切れ・ブランチが変わったものだけ（ウィンドウの一覧と git チャネルで使い回す）
			const result = await this.getPrStatuses(uris, activeUris);
			if (result) {
				const next = new Map<string, IParadisPrStatus>();
				for (const [path, status] of Object.entries(result)) {
					const wsId = pathToWsId.get(path);
					if (wsId !== undefined) {
						next.set(wsId, status);
					}
				}
				const changed = next.size !== this.prStatusCache.size
					|| [...next].some(([wsId, status]) => {
						const prev = this.prStatusCache.get(wsId);
						return !prev || prev.number !== status.number || prev.state !== status.state || prev.url !== status.url;
					});
				if (changed) {
					this.prStatusCache.clear();
					for (const [wsId, status] of next) {
						this.prStatusCache.set(wsId, status);
					}
					this.pushStateSoon();
				}
			}
		} catch (err) {
			// gh 未認証・コマンド未登録等は PR ピルを出さないだけで安全に縮退する
			this.logService.trace('[paradisMobileRelay] refreshPrStatuses failed', String(err));
		} finally {
			this.prStatusesInFlight = false;
			// 取得中にモバイルが全切断された場合はここで止める（setMobileOnlineのcancelは
			// スケジューラにしか効かないため、実行中だった1回分の再スケジュールを防ぐ）
			if (this.mobileOnline) {
				this.prStatusScheduler.schedule();
			}
		}
	}

	/** stateスナップショットの workspaces[].pr 用に必要最小限のフィールドへ絞る。 */
	private prForWs(wsId: string): { pr: { number: number; state: IParadisPrStatus['state']; url: string } } | Record<string, never> {
		const status = this.prStatusCache.get(wsId);
		return status ? { pr: { number: status.number, state: status.state, url: status.url } } : {};
	}

	/**
	 * stateスナップショットの workspaces[].note 用の集計。本文は載せず（毎回のpushを太らせないため）、
	 * チェックリストが1件も無いスペースではフィールドごと省略する。
	 */
	private noteForWs(wsId: string): { note: { open: number; done: number } } | Record<string, never> {
		const summary = this.spaceNotesService.summary(wsId);
		return summary.open > 0 || summary.done > 0 ? { note: { open: summary.open, done: summary.done } } : {};
	}

	/** 各リポジトリのブランチ名を非同期に更新し、変化があれば state を再送する。 */
	private refreshBranches(): void {
		if (!this.stateSyncEnabled) {
			// 無効の間はブランチ名を誰にも送らないので git を動かさない。有効へ転じたときに取り直す。
			this.branchesStale = true;
			return;
		}
		this.branchesStale = false;
		for (const repo of this.workspaceSwitchService.repositories) {
			if (!this.isReachableWorkspaceUri(repo.uri)) {
				continue;
			}
			this.runGit(repo.uri, ['rev-parse', '--abbrev-ref', 'HEAD']).then(result => {
				const branch = result.stdout.trim();
				if (branch && this.branchCache.get(repo.id) !== branch) {
					this.branchCache.set(repo.id, branch);
					// リポジトリの数だけ結果が届くので、ほかのイベントと同じ 100ms の集約に乗せる
					this.pushStateSoon();
				}
			}).catch(() => { /* gitが無い等は無視 */ });
		}
	}

	/**
	 * park 中（他ワークスペースへ退避中）のグループも含めた全ターミナルインスタンス。
	 * terminalService.instances はアクティブワークスペースの表示中グループしか含まないため、
	 * これを使わないとモバイル側は「PCで選択中のワークスペースのターミナル」しか見えない。
	 */
	private allInstances(): ITerminalInstance[] {
		return paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService);
	}

	private resolveTerminalStateKey(instanceId: number): string | undefined {
		const recordedStateKey = this.terminalScopeService.getStateKeyForInstance(instanceId);
		return paradisResolveMobileTerminalStateKey(
			recordedStateKey,
			this.terminalScopeService.resolveScope(instanceId),
			this.workspaceSwitchService.activeStateKey,
		);
	}

	/** Agent復元・Hint購読向けに、表示中/背景/park済みを含む全live terminalを返す。 */
	getAllTerminalInstancesForAgentRecovery(): readonly ITerminalInstance[] {
		return paradisCollectLivePaneInstances(this.terminalService, this.terminalGroupService, this.paneTokenService).map(({ instance }) => instance);
	}

	/**
	 * ペインの前面の Antigravity CLI が、shared process のチャットの控えの会話を開いていると言えるか
	 * （{@link paradisAntigravityPaneHoldsConversation}）。控えを聞けなかったときは false（打たない）。
	 */
	private async antigravityPaneHoldsConversation(instance: ITerminalInstance, token: string): Promise<boolean> {
		let sessions: readonly IParadisAntigravityPaneSession[];
		try {
			sessions = await this.sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL).call<readonly IParadisAntigravityPaneSession[]>('listAntigravityPaneSessions');
		} catch {
			return false;
		}
		return paradisAntigravityPaneHoldsConversation(sessions.find(session => session.token === token), paradisTerminalCommandEvidence(instance));
	}

	private findAuthoritativePaneInstance(instanceId: number, token: string): ITerminalInstance | undefined {
		if (this.paneTokenService.getInstanceForToken(token) !== instanceId) {
			return undefined;
		}
		return this.allInstances().find(candidate => candidate.instanceId === instanceId
			&& !candidate.isDisposed
			&& this.paneTokenService.getTokenForInstance(instanceId) === token);
	}

	/**
	 * エージェント状態の遷移を検知して notify フレームを送る。
	 * - permission（質問/許可要求）への遷移 → agent-question
	 * - review（作業完了）への遷移 → agent-done
	 * これがモバイルの「エージェントの質問通知」の供給源。全オンラインモバイルへ届ける。
	 */
	private detectAndNotify(): void {
		const instances = this.allInstances();
		const candidates = instances.map(candidate => ({
			instanceId: candidate.instanceId,
			stateKey: this.terminalScopeService.getStateKeyForInstance(candidate.instanceId),
			status: this.agentStatusStore.getInstanceStatus(candidate.instanceId),
			previousStatus: this.previousInstanceStatus.get(candidate.instanceId),
		}));
		for (const inst of instances) {
			const stateKey = this.terminalScopeService.getStateKeyForInstance(inst.instanceId);
			if (!stateKey) {
				continue;
			}
			const status = this.agentStatusStore.getScopeStatus(stateKey);
			const prev = this.previousScopeStatus.get(stateKey);
			if (status && status !== prev) {
				// 'question' (AskUserQuestion) はここでは通知しない: shared process の
				// transcript ミラーが質問本文・選択肢つきの通知を別経路で全モバイルへ
				// 送るため、状態遷移ベースの汎用通知と二重になるのを防ぐ。
				if (status === 'permission' || status === 'review') {
					// スコープの状態は配下のまとめなので、実際にその状態になったペインを送り主にする
					// （同じスペースの別のエージェントのトークンで通知しない。paradisPickNotifyInstance）。
					const sourceId = paradisPickNotifyInstance(candidates, stateKey, status);
					const source = instances.find(candidate => candidate.instanceId === sourceId) ?? inst;
					// Para Code が止まっている間の完了を流し直したもの（W2-20）は、印だけでプッシュしない。
					if (status !== 'review' || !paradisIsQuietReplayedPane(this.paneTokenService.getTokenForInstance(source.instanceId))) {
						this.emitNotify(status === 'permission' ? 'agent-question' : 'agent-done', source.instanceId, stateKey, source.title);
					}
				}
			}
			if (status) {
				this.previousScopeStatus.set(stateKey, status);
			} else {
				this.previousScopeStatus.delete(stateKey);
			}
		}
		this.previousInstanceStatus.clear();
		for (const candidate of candidates) {
			if (candidate.status !== undefined) {
				this.previousInstanceStatus.set(candidate.instanceId, candidate.status);
			}
		}
	}

	private emitNotify(kind: NotifyKind, terminalId: number, ws: string, terminalTitle: string): void {
		// タイトルはワークツリー名だけに使い、細い行にはターミナル名を回す。
		// ここからはエージェント種別（Claude/Codex）を引けないため、shared process 側の
		// 質問通知（notifyAgentQuestion）が入れる呼び名の代わりにターミナル名を使う。
		// ワークツリー名が引けずタイトルがターミナル名へ落ちたときは、同じ名前が2行並ぶので出さない。
		const title = paradisNotifyTitle(this.wsNotifyName(ws), terminalTitle);
		const subtitle = paradisNotifySubtitleCandidate(terminalTitle, title);
		const body = kind === 'agent-question'
			? 'エージェントが確認を求めています'
			: 'エージェントが作業を完了しました';
		// agentToken: PC側でこのペインが確認済みになった際に、対応するモバイル通知を
		// 一括で既読化する識別子として使う（dispatchAgentDismiss、notifyPrefsとは別用途）。
		const agentToken = this.paneTokenService.getTokenForInstance(terminalId);
		const terminalKey = this.terminalIdentityService.getTerminalKey(terminalId);
		const payload: NotifyPayload = {
			kind, id: `n${generateUuid()}`, title, body,
			...(subtitle !== undefined ? { subtitle } : {}),
			ws: `${this.windowId}:${ws}`,
			terminalId,
			...(terminalKey !== undefined ? { terminalKey } : {}),
			windowId: this.windowId,
			...(agentToken !== undefined ? { agentToken } : {}),
			at: Date.now(),
		};
		this.sendFrame({ ch: Channels.Notify, ws: undefined, seq: 0, payload: VSBuffer.wrap(encodeNotify(payload)) });
	}

	/**
	 * 接続確立直後などに全状態を送る。現在のスナップショットを shared process へ渡す。
	 *
	 * 内容が前回と同一なら打ち切る。この先には IPC・main プロセスへのlease検証RPC・
	 * manifest取得・Desktop Stateの再構築と深い比較・JSON化が並んでおり、無変化でも
	 * 全部走ってしまう（重複除去は最終段のバイト比較しかなく、電波に出ないだけで
	 * 経路の代金は払っている）。タイトル変更やリサイズは中身が変わらないまま
	 * 連射されるため、ここで止めるのが最も効く。
	 *
	 * `force` は「送信内容ではなく、送ること自体に意味がある」呼び出し用。
	 * モバイルがオンラインへ転じた瞬間や、モバイルからのstate要求への応答では、
	 * 内容が同一でも lease メタデータの更新と応答そのものが要る。
	 */
	pushState(force = false): void {
		if (force) {
			this.statePendingWhileDisabled = false;
		} else if (!this.stateSyncEnabled) {
			// モバイル連携が無効の間は送り先が無い。最新の状態は有効へ転じたときにまとめて送る。
			this.statePendingWhileDisabled = true;
			return;
		} else if (!this.mobileOnline && !this.stateUrgentPending) {
			// オンラインのモバイルが居ない間も、プッシュ通知の見出し（スペース名・ターミナル名）のために
			// shared process の状態は追わせる。ただしイベントのたびには組み立てず、5 秒に 1 回へまとめる。
			// モバイルが繋がった瞬間には contribution が pushState(true) で最新を送る。
			scheduleUnlessScheduled(this.offlineStatePushScheduler);
			return;
		}
		// 待たせていたオフラインの再送は、この送信が運ぶ
		this.offlineStatePushScheduler.cancel();
		this.pushStateNow(force);
	}

	private pushStateNow(force: boolean): void {
		this.stateUrgentPending = false;
		const snapshot = this.buildSnapshot();
		const json = JSON.stringify(snapshot);
		this.pushStateCalls++;
		if (!force && json === this.lastPushedSnapshot) {
			this.pushStateSkipped++;
			return;
		}
		this.lastPushedSnapshot = json;
		this.syncTerminalState(snapshot);
	}

	private buildSnapshot(): StateSnapshot {
		// リポジトリの直後にそのworktree（スペース）を並べる。idはターミナルスコープ等と
		// 同じ状態キー（worktree:<uri>）なので、モバイル側のフィルタがそのまま効く。
		const workspaces: IParadisMobileWindowWorkspaceV2[] = [];
		const projectSections = this.sectionServices?.workspaceSections.state;
		// 並びは PC の一覧と同じ組み方で送る。台帳は普段セクション順に揃っているが、別の窓がセクションを変えた直後などは
		// 揃っていないことがある（アプリは届いた順でセクションの見出しを作る）
		const repositories = this.sectionServices?.workspaceSections.orderedRepositories() ?? this.workspaceSwitchService.repositories;
		for (const r of repositories) {
			// 色はパレット id のままだとアプリが色名として描いて外れる（slate は色が出ない）ので hex にする
			const repositoryColor = paradisMobileWorkspaceColor(r.color);
			const projectSection = projectSections !== undefined ? paradisMobileProjectSectionOf(projectSections, r.id) : undefined;
			workspaces.push({
				id: r.id,
				name: r.name,
				...(repositoryColor !== undefined ? { color: repositoryColor } : {}),
				...(this.branchCache.has(r.id) ? { branch: this.branchCache.get(r.id) } : {}),
				...this.prForWs(r.id),
				...this.noteForWs(r.id),
				...(this.worktreeService.isPinned(r.id) ? { pinned: true } : {}),
				...(projectSection !== undefined ? { section: projectSection } : {}),
			});
			const spaceSections = this.sectionServices?.spaceSections.sectionsOf(r.id) ?? [];
			const worktrees = this.sectionServices?.spaceSections.orderedWorktrees(r.id) ?? this.worktreeService.getWorktrees(r.id);
			for (const worktree of worktrees) {
				if (worktree.missing) {
					continue;
				}
				workspaces.push({
					id: paradisWorktreeStateKey(worktree.uri),
					// 「✦ 」接頭辞は旧アプリ（フラット表示）互換のため残す。新アプリはparentで
					// グルーピングし、表示時に接頭辞を取り除く
					name: `✦ ${worktree.name}`,
					...(repositoryColor !== undefined ? { color: repositoryColor } : {}),
					...(worktree.branch ? { branch: worktree.branch } : {}),
					parent: r.id,
					...this.prForWs(paradisWorktreeStateKey(worktree.uri)),
					...this.noteForWs(paradisWorktreeStateKey(worktree.uri)),
					...(this.worktreeService.isPinned(paradisWorktreeStateKey(worktree.uri)) ? { pinned: true } : {}),
					...this.spaceSectionField(spaceSections, worktree),
				});
			}
		}
		const terminals = this.allInstances().flatMap(inst => {
			const terminalKey = this.terminalIdentityService.getTerminalKey(inst.instanceId);
			if (terminalKey === undefined) {
				return [];
			}
			// 確定した未スコープ端末だけをactiveへフォールバックする。切替・再attach中の
			// pending端末をactiveへ誤配送せず、次の確定スナップショットまで所属を保留する。
			const stateKey = this.resolveTerminalStateKey(inst.instanceId);
			// 状態はペイン単位の値を使う。スコープ集約値（getScopeStatus）を付けると、
			// 同スコープで別のエージェントが動いているだけで無関係なプレーンターミナルまで
			// 「実行中」に見えてしまう（ホーム一覧・Live Activity の誤表示の原因）。
			const agentStatus = this.agentStatusStore.getInstanceStatus(inst.instanceId);
			// agent: そのターミナルでエージェントCLIの実在セッションが確認できたか。
			// 通常はhook発火、共有daemon利用時は鮮度検証済みtranscript探索で確定する。
			// モバイル側はホーム一覧・Live Activity をこのフラグで絞る。
			const paneToken = this.getPaneTokenForTerminalHint(inst.instanceId);
			const agent = this.agentStatusStore.isAgentInstance(inst.instanceId)
				|| (paneToken !== undefined && (this.confirmedAgentPaneTokens.has(paneToken) || this.provisionalAgentPaneTokens.has(paneToken)));
			return {
				terminalKey,
				id: inst.instanceId,
				title: inst.title,
				...(stateKey ? { ws: stateKey } : {}),
				...(agent ? { agent } : {}),
				...(agent && paneToken !== undefined ? { agentToken: paneToken } : {}),
				// エージェントと確かめる前も、shared process が Bot のペインを引けるようにトークンを渡す（モバイルへは送られない）
				...(!agent && paneToken !== undefined ? { paneToken } : {}),
				// 失敗で終わった確認待ちは `error`（アプリ 0.12.42 からエラーの色の点。古いアプリは知らない値を「未確認」として出す）
				...(agentStatus ? { agentStatus: agentStatus === 'review' && this.agentStatusStore.isInstanceFailed?.(inst.instanceId) === true ? 'error' : agentStatus } : {}),
				...(inst.cols > 0 && inst.rows > 0 ? { cols: inst.cols, rows: inst.rows } : {}),
			};
		});
		return {
			activeWs: this.workspaceSwitchService.activeStateKey,
			workspaces,
			terminals,
			...(this.battery !== undefined ? { battery: this.battery } : {}),
			...(this.resolveWindowHost !== undefined ? { host: this.resolveWindowHost() } : {}),
		};
	}

	private spaceSectionField(sections: readonly IParadisSpaceSection[], worktree: IParadisWorktree): { spaceSection?: IParadisMobileSpaceSection } {
		if (sections.length === 0 || this.sectionServices === undefined) {
			return {};
		}
		const spaceSection = paradisMobileSpaceSectionOf(sections, this.sectionServices.spaceSections.sectionOf(worktree));
		return spaceSection !== undefined ? { spaceSection } : {};
	}

	/** shared processがhookまたは検証済みtranscriptから確定したエージェント端末を反映する。 */
	setConfirmedAgentPaneTokens(tokens: readonly string[]): void {
		const next = new Set(tokens);
		if (next.size === this.confirmedAgentPaneTokens.size
			&& [...next].every(token => this.confirmedAgentPaneTokens.has(token))) {
			return;
		}
		this.confirmedAgentPaneTokens = next;
		this.pushStateUrgentSoon();
	}

	/** shell integrationが検知した対話型Agent CLIを、session確定前からホームへ反映する。 */
	setProvisionalAgentPaneToken(token: string, active: boolean): void {
		const changed = active ? !this.provisionalAgentPaneTokens.has(token) : this.provisionalAgentPaneTokens.has(token);
		if (!changed) { return; }
		if (active) { this.provisionalAgentPaneTokens.add(token); } else { this.provisionalAgentPaneTokens.delete(token); }
		this.pushStateUrgentSoon();
	}

	/** Terminal Hintの高頻度出力経路を、実行中世代またはworking状態のexact ownerへ限定する。 */
	isTerminalHintActive(token: string): boolean {
		if (this.provisionalAgentPaneTokens.has(token)) {
			return true;
		}
		const instanceId = this.paneTokenService.getInstanceForToken(token);
		return instanceId !== undefined
			&& this.paneTokenService.getTokenForInstance(instanceId) === token
			&& this.agentStatusStore.getInstanceStatus(instanceId) === 'working';
	}

	/** Terminal Hint対象判定用に、instanceへ現在割り当てられたpane tokenを返す。 */
	getPaneTokenForTerminalHint(instanceId: number): string | undefined {
		const token = this.paneTokenService.getTokenForInstance(instanceId);
		return token !== undefined && this.paneTokenService.getInstanceForToken(token) === instanceId ? token : undefined;
	}

	/** オンラインのモバイルが居なくなったら、全ターミナル購読を解放する（M-2: 購読リーク防止）。 */
	detachAll(): void {
		for (const key of this.termSyncStates.keys()) {
			this.clearTermSync(key);
		}
		this.termSyncStates.clear();
		this.attachedTerminals.clearAndDisposeAll();
		for (const id of this.terminalSubscribers.keys()) {
			paradisNoteRemoteTerminalViewing(id, false);
		}
		this.terminalSubscribers.clear();
		// 購読が全部無くなったので、PC で戻された印（W2-19）も外す。
		this.termViewportRevoked.clear();
		// detach が届かないまま切れた場合でも、ここでPTY寸法をPC側へ戻す。
		this.clearAllTerminalViewports();
	}

	override dispose(): void {
		// setTimeout ベースのタイマー（coalesce/resize）を確実に止める。
		for (const key of this.termSyncStates.keys()) {
			this.clearTermSync(key);
		}
		this.termSyncStates.clear();
		this.clearAllTerminalViewports();
		for (const operation of this.mobileOfficeOperations.values()) {
			operation.cancellation.cancel();
			operation.cancellation.dispose();
		}
		this.mobileOfficeOperations.clear();
		super.dispose();
	}

	/** shared process から届いたモバイル→PCフレームを処理する。 */
	handleInbound(frame: InboundFrame): void {
		if (frame.ch === Channels.State) {
			// モバイルからの state 要求（空ペイロード）には現在のスナップショットで応答。
			// 要求への応答なので、内容が前回と同一でも必ず送る。
			this.pushState(true);
			return;
		}
		if (frame.ch === Channels.Terminal) {
			this.handleTerminalInbound(frame.payload, frame.mobileId).catch(err => this.logService.warn('[paradisMobileRelay] terminal operation failed', err));
			return;
		}
		if (frame.ch === Channels.Agent) {
			this.handleAgentAction(frame.payload, frame.mobileId).catch(err => this.logService.warn('[paradisMobileRelay] agent action failed', err));
			return;
		}
		if (frame.ch === Channels.Scm) {
			this.handleScmInbound(frame.payload, frame.mobileId).catch(err => this.logService.warn('[paradisMobileRelay] scm request failed', err));
			return;
		}
		if (frame.ch === Channels.Fs) {
			const warmLease = decodeParadisMobileWarmLeaseRequest(frame.payload.buffer);
			if (warmLease.kind !== 'not-warm') {
				if (warmLease.kind === 'valid' && frame.mobileId !== undefined) {
					void this.mobileWarmLeases.setLease(frame.mobileId, warmLease.request);
				}
				return;
			}
			this.handleFsInbound(frame.payload, frame.mobileId).catch(err => this.logService.warn('[paradisMobileRelay] fs request failed', err));
		}
	}

	/**
	 * 既存の分岐で処理しなかった要求を、別ファイルで登録した新しい種類（W2-17 の登録表）へ回す。
	 * 既存の種類は登録できない（PARADIS_MOBILE_BUILTIN_REQUEST_KINDS）ので、既存の処理を置き換えることはない。
	 */
	private dispatchRegisteredRequest(channel: 'scm' | 'fs', message: unknown, mobileId: string | undefined): boolean {
		const services = this.requestHandlerServices;
		if (services === undefined) {
			return false;
		}
		return paradisDispatchMobileRequest(channel, message, mobileId, {
			invokeFunction: fn => services.invokeFunction(fn),
			getMobileCapabilities: mobileId => services.getMobileCapabilities(mobileId),
			getMobileWireVersion: mobileId => services.getMobileWireVersion(mobileId),
			resolveRoot: ws => this.repoUriForWs(ws),
			runGit: (root, args) => this.runGit(root, args),
			resolvePath: async (ws, relativePath) => {
				const root = this.repoUriForWs(ws);
				return root !== undefined ? paradisResolveMobileWorkspacePath(this.fileService, root, relativePath) : undefined;
			},
			send: (ch, mobileId, payload) => this.sendFrame({ ch: ch === 'scm' ? Channels.Scm : Channels.Fs, ws: undefined, seq: 0, payload: VSBuffer.wrap(payload), mobileId: mobileId || undefined }),
			pushState: () => this.pushState(),
			refreshBranches: () => this.refreshBranches(),
		});
	}

	private async handleAgentAction(payload: VSBuffer, mobileId: string | undefined): Promise<void> {
		if (mobileId === undefined) {
			// モバイルを介さない shared process 自身の頼み（今は Codex の自動の continue だけ）
			let request: unknown;
			try {
				request = JSON.parse(payload.toString());
			} catch {
				return;
			}
			const autoContinue = paradisReadCodexAutoContinueRequest(request);
			if (autoContinue !== undefined) {
				await this.codexAutoContinue.handle(autoContinue);
			}
			return;
		}
		let raw: unknown;
		let interactionAccepted = false;
		// 発言の Enter を打ち終えた（この後の例外は「送れなかった」と返さない。送信 ID を忘れさせて二重に送らせないため）
		let messageTyped = false;
		try {
			raw = JSON.parse(payload.toString());
		} catch {
			return;
		}
		if (typeof raw === 'object' && raw !== null && (raw as { t?: unknown }).t === 'action/approvalOptions') {
			await this.replyApprovalOptions(raw, mobileId);
			return;
		}
		// 種類ごとの形に読む（形が合わなければ捨てる）。closePanel は PC で開いている画面（/config など）を Esc で閉じる。
		// 開いているかは shared process が mod に聞いてから回してくる
		const msg = paradisDecodeMobileAgentAction(raw);
		if (msg === undefined) {
			return;
		}
		const sendMessage = msg.kind === 'sendMessage';
		const claudeSetting = msg.kind === 'claudeSetting';
		const closePanel = msg.kind === 'closePanel';
		const interaction = msg.kind === 'interaction';
		const instance = this.findAuthoritativePaneInstance(msg.id, msg.token);
		if (instance === undefined) {
			// shared processのイベントは全windowへ届く。対象ペインを所有しないwindowは
			// 拒否を返さず、tokenが一致する所有windowだけに処理を任せる。
			return;
		}
		const result = (status: 'accepted' | 'rejected', code?: string, message?: string, consumed?: boolean) =>
			this.sendAgentActionResult(mobileId, msg.id, msg.token, msg.requestId, status, code, message, consumed);
		const claim = await this.claimAgentAction(mobileId, msg.requestId, msg.token, msg.epoch);
		if (claim === 'expired') {
			return; // shared process側のtimeout応答がすでに要求元へ送られている
		}
		if (claim === 'stale') {
			result('rejected', 'stale-session', '操作対象のエージェントセッションが変わりました');
			return;
		}
		try {
			if (sendMessage) {
				// スラッシュコマンドは Enter の後の画面で「そのコマンドは無い」を探す（送る前の画面と比べる）
				const slashCheck = paradisReadSlashCheck(msg.slashCheck);
				// 前に断られたコマンドの文字が Codex の入力欄に残っているなら、貼り付けない（つながってモデルへ届く）。
				// 残りが消えていたら印を外す
				const residue = msg.agent === 'codex' ? this.codexComposerResidue.get(instance) : undefined;
				if (residue !== undefined) {
					if (Date.now() - residue.at < CODEX_COMPOSER_RESIDUE_MAX_MS && paradisCodexComposerHoldsCommand(paradisVisibleTerminalText(instance), residue.command)) {
						result('rejected', PARADIS_COMPOSER_NOT_EMPTY_CODE, PARADIS_COMPOSER_NOT_EMPTY_MESSAGE);
						return;
					}
					this.codexComposerResidue.delete(instance);
				}
				const resumePrompt = msg.agent === 'claude' ? paradisClaudeResumeScreenPrompt(paradisVisibleTerminalText(instance)) : undefined;
				if (resumePrompt !== undefined) {
					result('rejected', CLAUDE_RESUME_PROMPT_CODE, claudeResumePromptMessage(resumePrompt));
					return;
				}
				// 子エージェントの計画の承認が出ている間に貼り付けた文と Enter は捨てられる（Claude Code 2.1.326 で実測）
				if (msg.agent === 'claude' && paradisScreenShowsClaudeYesNoPlanPrompt(paradisVisibleTerminalText(instance))) {
					result('rejected', CLAUDE_PLAN_APPROVAL_ON_PC_CODE, CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE);
					return;
				}
				// Antigravity CLI は、入力欄で待っていると確かめられるときだけ打つ（キーの働きを実機で測っていない）。
				// 貼り付けた後の Enter の直前にも確かめ直す
				const antigravity = msg.agent === 'antigravity';
				const antigravityBlock = () => antigravity ? paradisAntigravitySendBlock({
					agyInForeground: paradisTerminalRunsAntigravity(instance),
					status: paradisAntigravityPaneStatus(this.agentStatusStore.getInstanceStatus(instance.instanceId), paradisLatestProgramStatus(instance.instanceId)),
					pendingInteraction: false,
					multiline: msg.text.includes('\n'),
					bracketedPaste: instance.xterm?.raw.modes.bracketedPasteMode === true,
				}) : undefined;
				const blockedBefore = antigravityBlock();
				if (blockedBefore !== undefined) {
					result('rejected', 'agent-busy', PARADIS_ANTIGRAVITY_SEND_BLOCK_MESSAGES[blockedBefore]);
					return;
				}
				// 同じターミナルで agy を始め直した後は、前面が別の会話かもしれない（新しい会話の hook は最初の発言まで来ない）。
				// アプリは控えの会話を見せているので、前面が控えの会話だと確かめられるときだけ打つ
				if (antigravity && !(await this.antigravityPaneHoldsConversation(instance, msg.token))) {
					result('rejected', 'agent-busy', PARADIS_ANTIGRAVITY_OTHER_CONVERSATION_MESSAGE);
					return;
				}
				// 確かめている間に状態が変わっていないか、貼り付ける直前にもう一度見る
				const blockedAfter = antigravityBlock();
				if (blockedAfter !== undefined) {
					result('rejected', 'agent-busy', PARADIS_ANTIGRAVITY_SEND_BLOCK_MESSAGES[blockedAfter]);
					return;
				}
				const screenBefore = slashCheck !== undefined ? paradisVisibleTerminalText(instance) : '';
				const outcome = await paradisSendAgentMessageToTui(
					msg.text,
					(text, execute, bracketedPasteMode) => instance.sendText(text, execute ?? false, bracketedPasteMode),
					async () => {
						const currentInstance = this.findAuthoritativePaneInstance(msg.id, msg.token);
						return currentInstance === instance && antigravityBlock() === undefined && this.validateAgentAction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId);
					},
				);
				messageTyped = outcome.executed;
				if (!outcome.executed) {
					result('rejected', 'stale-session', outcome.consumed ? 'メッセージの貼り付け後にエージェントセッションが変わりました' : '送信前にエージェントセッションが変わりました', outcome.consumed);
					return;
				}
				const slashRejected = slashCheck !== undefined ? await this.slashCommandRejected(instance, slashCheck, screenBefore) : 'no';
				if (slashCheck !== undefined && slashRejected !== 'no') {
					const left = slashRejected === 'left-in-composer';
					if (left) {
						this.codexComposerResidue.set(instance, { command: slashCheck.command, at: Date.now() });
					}
					result('rejected', left ? PARADIS_COMPOSER_NOT_EMPTY_CODE : PARADIS_SLASH_COMMAND_REJECTED_CODE,
						`${paradisSlashRejectionMessage(slashCheck.agent, slashCheck.command)}${left ? PARADIS_SLASH_LEFT_IN_COMPOSER : ''}`);
					return;
				}
			} else if (closePanel) {
				// 会話を開き直した直後の確認では Esc も答えになる（再開の確認では「Resume」を選び、5 時間の使用量を大きく使う）。
				// 打たずに PC で選んでもらう
				const resumePrompt = paradisClaudeResumeScreenPrompt(paradisVisibleTerminalText(instance));
				if (resumePrompt !== undefined) {
					result('rejected', CLAUDE_RESUME_PROMPT_CODE, claudeResumePromptCloseMessage(resumePrompt));
					return;
				}
				await instance.sendText('\x1b', false);
			} else if (claudeSetting) {
				const validate = () => this.validateAgentAction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId);
				const modelAlias = msg.setting === 'model' ? paradisClaudeModelAlias(msg.value) : undefined;
				if (modelAlias !== undefined) {
					// モデルは確認（Switch model?）を出さない `/config model=<別名>` で切り替える（Claude Code 2.1.289 で実測）。
					// 確認が出ないので Enter を送るガードは使わない。結果は transcript の出力から会話の知らせの行になる
					const outcome = await paradisSendAgentMessageToTui(paradisClaudeConfigModelCommand(modelAlias), (text, execute, bracketedPasteMode) => instance.sendText(text, execute ?? false, bracketedPasteMode), validate);
					if (!outcome.executed) {
						throw new Error('Claude setting session changed before submission');
					}
				} else if (msg.setting === 'model') {
					// 別名でないモデル（`claude-mythos-5-1` など版付きの id。`/config` は別名しか受け付けない）は、PC が CLI から
					// 取ったモデルの一覧に載っているものだけを `/model <id>` で送り、確認（Switch model?）に Enter を送るガードで切り替える。
					// 照合は新しいスペースの候補（系統ごとに最新の版だけ）ではなく、絞る前の CLI の一覧も見る
					const listed = paradisFindListedClaudeModel(msg.value, this.getSwitchableClaudeModels());
					if (listed === undefined) {
						result('rejected', PARADIS_SLASH_COMMAND_REJECTED_CODE, paradisClaudeModelNotListedMessage(msg.value));
						return;
					}
					await this.modelSwitchGuard.execute(instance, `/model ${listed}`, validate, undefined, () => paradisVisibleTerminalText(instance));
				} else {
					// effort（`/effort <段階>` は会話の途中だと「Change effort level?」を出すことがある）は、今までどおり確認に Enter を送るガードで切り替える
					await this.modelSwitchGuard.execute(instance, `/${msg.setting} ${msg.value}`, validate, undefined, () => paradisVisibleTerminalText(instance));
				}
				if (!(await this.validateAgentAction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId))) {
					result('rejected', 'stale-session', '設定変更中にClaude Codeセッションが変わりました');
					return;
				}
			} else {
				// Antigravity CLI の許可・質問は、測ったキー（paradisAntigravityAnswerKeys.ts）だけを、画面がその許可・質問の画面だと
				// 確かめてから打つ。形の分からないもの（古い shared process から届いた・目印が無い）は打たずに PC で答えてもらう
				if (msg.agent === 'antigravity') {
					const kind = typeof msg.interaction === 'object' && msg.interaction !== null ? (msg.interaction as { kind?: unknown }).kind : undefined;
					const piece = typeof msg.approvalPiece === 'string' && msg.approvalPiece.length <= 500 ? msg.approvalPiece : undefined;
					const screens = kind === 'question' ? paradisReadAntigravityQuestionScreens(msg.antigravityScreens, msg.parts.length) : undefined;
					// 許可はどの許可の画面かを確かめる一片が要る（無ければ打たない）
					const approval = kind === 'approval' && piece !== undefined && msg.parts.length === 1 && (msg.parts[0] === PARADIS_ANTIGRAVITY_ALLOW_KEY || msg.parts[0] === PARADIS_ANTIGRAVITY_DENY_KEY);
					if (!approval && screens === undefined) {
						result('rejected', 'agent-unsupported', PARADIS_ANTIGRAVITY_ANSWER_ON_PC_MESSAGE);
						return;
					}
					const shows = (screen: string, index: number) => approval ? paradisAntigravityPermissionPromptShows(screen, piece) : screens !== undefined && paradisAntigravityQuestionScreenShows(screen, screens[index]);
					const stoppedAgy: { reason?: { readonly code: string; readonly message: string } } = {};
					let agyIndex = -1;
					const agySent = await paradisSendAgentInteractionKeys(instance, msg.parts, msg.delayMs, {
						readScreen: () => paradisVisibleTerminalText(instance),
						// 許可の画面は hook が終わってから描かれる。出るまで待ち、出なければ直前の確かめで断る
						ready: (screen: string) => shows(screen, 0),
						strict: false,
						source: 'mobile',
					}, async () => {
						agyIndex++;
						if (this.findAuthoritativePaneInstance(msg.id, msg.token) !== instance) {
							stoppedAgy.reason = { code: 'stale-session', message: '操作対象のターミナルが変わりました' };
							return false;
						}
						const continuation = await this.continueAgentInteraction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId);
						if (continuation !== 'valid') {
							stoppedAgy.reason = continuation === 'completed'
								? { code: 'interaction-completed', message: '回答対象は別の操作で完了しました' }
								: { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
							return false;
						}
						if (!shows(paradisVisibleTerminalText(instance), agyIndex)) {
							stoppedAgy.reason = { code: 'stale-interaction', message: 'PC の画面でこの確認を確かめられなかったため送りませんでした。PC の画面で答えてください' };
							return false;
						}
						return true;
					});
					if (agySent !== 'sent') {
						if (stoppedAgy.reason !== undefined) {
							result('rejected', stoppedAgy.reason.code, stoppedAgy.reason.message);
						}
						return;
					}
					interactionAccepted = true;
					result('accepted');
					return;
				}
				let parts = [...msg.parts];
				// Codex の承認の「拒否」は版でキーが違う（0.155.1 は Esc、それより前は `d`）。中継は画面を
				// 見られないので `d` を送ってくる。画面の選択肢の表記に合わせて差し替える（`d` の版はそのまま）。
				// MCP のツールの許可のフォームには近道が無いので、カードの承認の確認だと確かめられたら `y` も `1` に差し替える
				// （拒否は Esc）。差し替えは最初のキーの直前に、そのときの画面で行う（paradisCodexMobileApprovalKeys）。
				const interactionKind = typeof msg.interaction === 'object' && msg.interaction !== null ? (msg.interaction as { kind?: unknown }).kind : undefined;
				const expectOption = interactionKind === 'approval' ? paradisReadExpectedApprovalOption(msg.expectOption) : undefined;
				const expectPromptHash = typeof msg.expectPromptHash === 'string' && /^[0-9a-f]{40}$/.test(msg.expectPromptHash) ? msg.expectPromptHash : undefined;
				if (msg.expectOption !== undefined && (expectOption === undefined || parts.length !== 1)) {
					// 番号の選択肢の回答は 1 打鍵だけ（L3）。形が違うものは送らない。
					result('rejected', 'invalid-answer', '承認の選択肢が更新されました');
					return;
				}
				const optionAgent = msg.agent === 'codex' ? 'codex' : 'claude';
				// PC の入力欄の書きかけのために Claude Code が質問・許可を止めている（2.1.339 から）。キーを打つと書きかけの末尾に入り、
				// 続く Enter で書きかけごと発言として送られる。打たずに断る（承認・拒否・質問・番号の選択肢のどれも）
				const draftHold = optionAgent === 'claude' ? paradisScreenShowsClaudeDraftHold : undefined;
				if (draftHold !== undefined && draftHold(paradisVisibleTerminalText(instance))) {
					result('rejected', PARADIS_COMPOSER_NOT_EMPTY_CODE, PARADIS_PC_DRAFT_HOLD_MESSAGE);
					return;
				}
				// 子エージェントの計画の承認は番号が無く、承認の `1` はフォーカスを No へ移すだけ（Claude Code 2.1.326 で実測）。打たずに PC で選んでもらう
				if (optionAgent === 'claude' && interactionKind === 'approval' && paradisScreenShowsClaudeYesNoPlanPrompt(paradisVisibleTerminalText(instance))) {
					result('rejected', CLAUDE_PLAN_APPROVAL_ON_PC_CODE, CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE);
					return;
				}
				const approvalPiece = typeof msg.approvalPiece === 'string' && msg.approvalPiece.length <= 500 ? msg.approvalPiece : undefined;
				const codexApprovalKey = interactionKind === 'approval' && expectOption === undefined && optionAgent === 'codex' && parts.length === 1
					&& (parts[0] === 'd' || parts[0] === 'y') ? parts[0] : undefined;
				// Claude Code の「許可」（番号の選択肢でない yes。中継は画面を見られないので `1` を送ってくる）は、送る直前の画面の
				// 選択肢から番号を決める（{@link paradisClaudeApprovalAllowKey}）。2.1.332 の計画の確定は 1 番が auto mode に入る行で、
				// 承認が保留された計画は 1 番が自由入力の行。読めなければ打たずに、PC で確かめてもらう
				const claudeAllow = interactionKind === 'approval' && expectOption === undefined && optionAgent === 'claude' && parts.length === 1 && parts[0] === '1';
				// 選択肢は、許可の確認の見出しより後の行から読む（上に残った本文の番号付きの箇条書きを拾わない）。見出しを知らない形の
				// 確認は、画面の下端の並びから読む（今まで `1` で通っていた確認を断らない）
				// 通知の「承認」は普通の許可の行だけを選ぶ（編集を自動で受け入れる行を選ばない）
				const plainAllow = msg.plainAllow === true;
				const claudeAllowKeyOn = (screen: string): string | undefined => paradisClaudeApprovalAllowKey(paradisPermissionPromptParts(screen)?.options ?? screen, plainAllow);
				// 画面の番号付きの選択肢で答えたとき（W2-21）は、送る直前に画面を読み直し、その番号が同じ文言のままかを
				// 確かめる。違えば送らない（押したものと違う選択肢を確定させないため）。キーもここで画面から決める。
				let optionCheckPending = expectOption !== undefined;
				const checkExpectedOption = (): boolean => {
					if (expectOption === undefined || !optionCheckPending) {
						return true;
					}
					optionCheckPending = false;
					// 許可の確認が出ていて（M1）、見出しまでが選択肢を見せたときと同じで（M2）、その番号が同じ文言のときだけ送る。
					const screen = paradisVisibleTerminalLogicalText(instance);
					const prompt = paradisPermissionPromptParts(screen);
					if (prompt === undefined || (expectPromptHash !== undefined && paradisPermissionPromptHash(prompt.context) !== expectPromptHash)) {
						return false;
					}
					const key = paradisMobileApprovalOptionKey(optionAgent, screen, prompt.options, expectOption, approvalPiece);
					if (key === undefined) {
						return false;
					}
					parts = [key];
					return true;
				};
				// 先頭の打鍵の前に画面を確かめ、各キーの直前に作り直しと差し替えを確かめる
				// （paradisSendAgentInteractionKeys。待ちの間に PC で答えられた・別の質問に変わった場合に、
				// 消えた質問の跡地へ打鍵しないため）。
				const stopped: { reason?: { readonly code: string; readonly message: string } } = {};
				// 複数選択の問いは、送信ボタンへ降りる前にチェックを画面で確かめる（paradisAgentQuestionKeyPlan）
				const questionChecks = interactionKind === 'question' ? paradisReadQuestionKeyChecks(msg.questionChecks, parts.length) : [];
				let keyIndex = -1;
				const sendTarget = expectOption === undefined && codexApprovalKey === undefined && !claudeAllow ? instance : {
					// 送る直前に確かめたキー（Codex は行末の近道・フォームの番号）へ差し替えて送る。
					sendText: (_text: string, shouldExecute: boolean) => instance.sendText(parts[0], shouldExecute),
				};
				const sent = await paradisSendAgentInteractionKeys(sendTarget, parts, msg.delayMs, {
					// 番号の選択肢で答えるときは、折り返しをつないだ画面で見る（選択肢の読み取りと同じ画面）
					readScreen: () => expectOption !== undefined || claudeAllow ? paradisVisibleTerminalLogicalText(instance) : paradisVisibleTerminalText(instance),
					// 選択肢が画面に出るまで待つ（出なければ待ちの上限の後、直前の確かめで断る）。
					ready: expectOption !== undefined
						? (screen: string) => {
							const prompt = paradisPermissionPromptParts(screen);
							return prompt !== undefined && paradisParseApprovalOptions(prompt.options)?.some(candidate => candidate.n === expectOption.n) === true;
						}
						: claudeAllow
							// 許可にあたる `Yes` の行が読めるまで待つ（出なければ待ちの上限の後、直前の確かめで断る）
							? (screen: string) => claudeAllowKeyOn(screen) !== undefined
							: codexApprovalKey !== undefined && approvalPiece !== undefined
								// どの承認の確認かを確かめる一片が見えるまで待つ（出なければ待ちの上限の後、そのときの画面でキーを決める）
								? (screen: string) => paradisScreenShowsPermissionPrompt(screen) && paradisPromptRegionShows(screen, approvalPiece)
								: msg.readyMarker,
					strict: false,
					source: 'mobile',
					...(draftHold !== undefined ? { blocked: draftHold } : {}),
				}, async () => {
					keyIndex++;
					const currentInstance = this.findAuthoritativePaneInstance(msg.id, msg.token);
					if (currentInstance !== instance) {
						stopped.reason = { code: 'stale-session', message: '操作対象のターミナルが変わりました' };
						return false;
					}
					const continuation = await this.continueAgentInteraction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId);
					if (continuation === 'completed') {
						stopped.reason = { code: 'interaction-completed', message: '回答対象は別の操作で完了しました' };
						return false;
					}
					if (continuation === 'stale') {
						stopped.reason = { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
						return false;
					}
					if (!checkExpectedOption()) {
						stopped.reason = { code: 'options-changed', message: 'PC の選択肢が変わっていたため送りませんでした。選択肢を確かめてから選び直してください' };
						return false;
					}
					if (claudeAllow) {
						const key = claudeAllowKeyOn(paradisVisibleTerminalLogicalText(instance));
						if (key === undefined) {
							stopped.reason = plainAllow
								? { code: CLAUDE_ALLOW_ON_PC_CODE, message: CLAUDE_PLAIN_ALLOW_UNAVAILABLE_MESSAGE }
								: { code: CLAUDE_ALLOW_ON_PC_CODE, message: CLAUDE_ALLOW_ON_PC_MESSAGE };
							return false;
						}
						parts = [key];
					}
					if (codexApprovalKey !== undefined) {
						const screen = paradisVisibleTerminalText(instance);
						// どの承認の確認かを確かめる一片が届いていて、確認に見えない（待ちの上限を過ぎた・別の確認に変わった）なら送らない
						if (approvalPiece !== undefined && !(paradisScreenShowsPermissionPrompt(screen) && paradisPromptRegionShows(screen, approvalPiece))) {
							stopped.reason = { code: 'stale-interaction', message: 'PC の画面でこの承認の確認を確かめられなかったため送りませんでした。PC の画面で確かめてください' };
							return false;
						}
						parts = paradisCodexMobileApprovalKeys(codexApprovalKey, screen, approvalPiece);
					}
					// 答える相手がまだこの質問だと確かめてから、画面のチェックを見る（打ち直しが別の画面へ落ちないように）
					const check = questionChecks.find(candidate => candidate.beforePart === keyIndex);
					if (check !== undefined) {
						// 書きかけの待ちの画面へ変わったら、チェックを打ち直さない（数字が書きかけに入る）
						const stillCurrent = async () => this.findAuthoritativePaneInstance(msg.id, msg.token) === instance
							&& await this.continueAgentInteraction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, msg.windowId) === 'valid'
							&& !(draftHold?.(paradisVisibleTerminalText(instance)) ?? false);
						const confirmed = await this.confirmQuestionChecks(instance, check, msg.delayMs, stillCurrent);
						if (confirmed === 'stale') {
							stopped.reason = { code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' };
							return false;
						}
						if (!confirmed) {
							stopped.reason = { code: 'checks-mismatch', message: '複数選択のチェックが PC の画面と合わなかったため、送信の手前で止めました。PC の画面で確かめて回答してください' };
							return false;
						}
					}
					return true;
				});
				if (sent === 'blocked') {
					result('rejected', PARADIS_COMPOSER_NOT_EMPTY_CODE, PARADIS_PC_DRAFT_HOLD_MESSAGE);
					return;
				}
				if (sent !== 'sent') {
					if (stopped.reason !== undefined) {
						result('rejected', stopped.reason.code, stopped.reason.message);
					}
					return;
				}
				interactionAccepted = true;
			}
			result('accepted');
		} catch {
			if (messageTyped) {
				// 文は Enter まで届いている（後の画面の確かめで失敗した）。断りを返すと送り直しで二重に送られる
				result('accepted');
				return;
			}
			result('rejected', claudeSetting ? 'confirmation-failed' : 'send-failed', claudeSetting ? 'Claude Codeの設定変更を確認できませんでした' : closePanel ? 'PC の画面を閉じられませんでした' : 'メッセージを送信できませんでした');
		} finally {
			// Claude Code の設定も終わりを知らせる（shared process が、よけていた PC の入力欄の書きかけを戻す）
			if (interaction || claudeSetting) {
				await this.finalizeAgentInteraction(mobileId, msg.requestId, msg.token, interactionAccepted ? 'accepted' : 'failed').catch(err => this.logService.warn('[paradisMobileRelay] finalize agent interaction failed', err));
			}
		}
	}

	/**
	 * 複数選択の問いのチェックを画面で確かめる（paradisConfirmQuestionChecks）。送信ボタンへ降りてよいときだけ true。
	 * 打ち直す直前に答える相手が変わっていたら 'stale'。
	 */
	private async confirmQuestionChecks(instance: ITerminalInstance, check: IParadisAgentQuestionKeyCheck, delayMs: number, stillCurrent: () => Promise<boolean>): Promise<boolean | 'stale'> {
		const outcome = await paradisConfirmQuestionChecks({
			read: () => paradisVisibleTerminalText(instance),
			send: key => instance.sendText(key, false),
			wait: ms => timeout(ms),
			stillCurrent,
		}, check, delayMs);
		if (outcome === 'stale') {
			this.logService.info('[paradisMobileRelay] the question changed while checking the multi-select checks; not retyping');
			return 'stale';
		}
		if (outcome === 'unreadable') {
			this.logService.warn('[paradisMobileRelay] could not read the multi-select checks on the screen; sending as before');
		} else if (outcome === 'retyped') {
			this.logService.info('[paradisMobileRelay] retyped multi-select checks the TUI did not take');
		} else if (outcome !== 'ok') {
			this.logService.warn(`[paradisMobileRelay] multi-select checks did not match the screen (${outcome}); stopped before the submit button`);
		}
		return outcome === 'ok' || outcome === 'retyped' || outcome === 'unreadable';
	}

	/**
	 * Enter の後、Codex が「そのコマンドは無い」と画面に出したかを少し待って確かめる。残った文字は消さない
	 * （消すキーが無い。paradisAgentSlashCommand.ts 参照）。残っていれば `left-in-composer` を返し、アプリへ伝える。
	 */
	/**
	 * ペイン → Codex の入力欄に残っている、断られたコマンドの名前と、残ったと分かった時刻。消えたと確かめたとき・ペインを
	 * 閉じたとき・{@link CODEX_COMPOSER_RESIDUE_MAX_MS} を過ぎたときに外す。
	 */
	private readonly codexComposerResidue = new Map<ITerminalInstance, { readonly command: string; readonly at: number }>();
	/** Codex のモデルが混み合って止まったターンの、自動の continue を打つ（shared process から頼まれる）。 */
	private readonly codexAutoContinue: ParadisCodexAutoContinueWindow;
	private codexAutoContinueReport: ((token: string, requestId: string, phase: ParadisCodexAutoContinuePhase) => Promise<boolean>) | undefined;

	/** 自動の continue の引き受け・断りを shared process へ知らせる口（contribution がウィンドウの lease を添えて渡す）。 */
	setCodexAutoContinueReporter(report: (token: string, requestId: string, phase: ParadisCodexAutoContinuePhase) => Promise<boolean>): void {
		this.codexAutoContinueReport = report;
	}

	private async slashCommandRejected(instance: ITerminalInstance, check: { readonly agent: 'claude' | 'codex'; readonly command: string }, screenBefore: string): Promise<'no' | 'rejected' | 'left-in-composer'> {
		const deadline = Date.now() + PARADIS_SLASH_REJECTION_WAIT_MS;
		for (; ;) {
			await timeout(PARADIS_SLASH_REJECTION_POLL_MS);
			const screen = paradisVisibleTerminalText(instance);
			if (paradisSlashCommandRejected(check.agent, check.command, screenBefore, screen)) {
				return check.agent === 'codex' && paradisCodexComposerHoldsCommand(screen, check.command) ? 'left-in-composer' : 'rejected';
			}
			if (Date.now() >= deadline) {
				return 'no';
			}
		}
	}

	/**
	 * 承認の画面の番号付きの選択肢を読んでモバイルへ返す（W2-21）。shared process が求めの新しさを確かめてから
	 * 回してくる。確認の画面が出るまで少し待ち（hook は画面より先に届く）、読めなければ `error` を返す
	 * （アプリは「許可 / 拒否」のまま）。
	 */
	private async replyApprovalOptions(msg: { id?: unknown; token?: unknown; requestId?: unknown; interactionId?: unknown; agent?: unknown; windowId?: unknown }, mobileId: string): Promise<void> {
		if (typeof msg.id !== 'number' || typeof msg.token !== 'string' || typeof msg.requestId !== 'string' || typeof msg.interactionId !== 'string'
			|| typeof msg.windowId !== 'number') {
			return;
		}
		const instance = this.findAuthoritativePaneInstance(msg.id, msg.token);
		if (instance === undefined) {
			return; // 所有していないウィンドウは黙る（所有ウィンドウが答える）
		}
		const agent = msg.agent === 'codex' ? 'codex' : 'claude';
		let options: readonly IParadisAgentApprovalOption[] | undefined;
		let promptHash: string | undefined;
		let warning: string | undefined;
		const deadline = Date.now() + PARADIS_APPROVAL_OPTIONS_WAIT_MS;
		for (; ;) {
			// 選択肢は許可の確認の見出しより後の行からだけ読む（レビュー M1）。見出しまでの指紋を添え、回答で返させる（M2）。
			const screen = paradisVisibleTerminalLogicalText(instance);
			const prompt = paradisPermissionPromptParts(screen);
			// Codex の MCP のツールの許可のフォームは近道が無く、数字で選ぶ（paradisApprovalOptionKey）
			options = prompt !== undefined ? paradisApprovalOptionsForMobile(agent, paradisParseApprovalOptions(prompt.options), paradisCodexApprovalFormShown(screen)) : undefined;
			promptHash = prompt !== undefined ? paradisPermissionPromptHash(prompt.context) : undefined;
			// 見出しの上の警告の行（Claude Code だけ。hook には来ない。agent.approval.detail.v1）
			warning = prompt !== undefined && agent === 'claude' ? paradisParsePermissionWarning(prompt.context) : undefined;
			if (options !== undefined || Date.now() >= deadline || this.findAuthoritativePaneInstance(msg.id, msg.token) !== instance) {
				break;
			}
			await timeout(200);
		}
		this.sendFrame({
			ch: Channels.Agent, ws: undefined, seq: 0, mobileId,
			payload: VSBuffer.fromString(JSON.stringify({
				t: 'approval-options', id: msg.id, token: msg.token, requestId: msg.requestId, interactionId: msg.interactionId,
				...(options !== undefined && promptHash !== undefined ? { options, promptHash, ...(warning !== undefined ? { warning } : {}) } : { error: 'unreadable' }),
			})),
		});
	}

	private sendAgentActionResult(mobileId: string, id: number, token: string, requestId: string, status: 'accepted' | 'rejected', code?: string, message?: string, consumed?: boolean): void {
		this.sendFrame({
			ch: Channels.Agent, ws: undefined, seq: 0, mobileId,
			payload: VSBuffer.fromString(JSON.stringify({ t: 'action-result', id, token, requestId, status, ...(code !== undefined ? { code } : {}), ...(message !== undefined ? { message } : {}), ...(consumed === true ? { consumed: true } : {}) })),
		});
	}

	// --- ws（状態キー）の解決 ------------------------------------------------------

	/**
	 * ワークスペースID（リポジトリID or worktree状態キー）をルートURIへ解決する。
	 * scm / fs / ターミナル作成の全チャネルで共通に使う。
	 */
	private resolveWsRoot(ws: string): URI | undefined {
		const root = this.findWsRoot(ws);
		if (root !== undefined) {
			this.noteMobileOpenedWs(ws);
		}
		return root;
	}

	private findWsRoot(ws: string): URI | undefined {
		const repo = this.workspaceSwitchService.repositories.find(r => r.id === ws);
		if (repo) {
			return repo.uri;
		}
		return ws.startsWith('worktree:') ? this.findWorktreeByStateKey(ws)?.uri : undefined;
	}

	/** 状態キー（`worktree:<uri>`）が指す worktree を、全リポジトリから探す（PC に無い worktree も含む）。 */
	private findWorktreeByStateKey(ws: string) {
		for (const r of this.workspaceSwitchService.repositories) {
			for (const worktree of this.worktreeService.getWorktrees(r.id)) {
				if (paradisWorktreeStateKey(worktree.uri) === ws) {
					return worktree;
				}
			}
		}
		return undefined;
	}

	/**
	 * スマホがスペースを名指しした（そのスペースを開いている）。別のスペースに移ったら、そのスペースの PR を
	 * 5分の間隔で取り直させる（ほかのスペースは使い回しのまま）。
	 */
	private noteMobileOpenedWs(ws: string): void {
		if (this.mobileOpenedWs === ws) {
			return;
		}
		this.mobileOpenedWs = ws;
		this.kickPrStatusRefresh();
	}

	/**
	 * ワークスペースID → 通知タイトルに出す名前。
	 *
	 * worktree はリポジトリ名を冠さず worktree 名だけを返す。タイトルはロック画面で
	 * 太字1行しか与えられず、頭にリポジトリ名を置くと肝心の worktree 名が先に切れるため
	 * （どのリポジトリかは本文と遷移先で分かる）。
	 */
	private wsNotifyName(ws: string): string | undefined {
		const repo = this.workspaceSwitchService.repositories.find(r => r.id === ws);
		if (repo) {
			return repo.name;
		}
		// 状態キー（`worktree:file:///…`）をそのまま見出しにはしない。呼び出し側が
		// ターミナル名へ落とすので、名前が引けなかったときは undefined をそのまま伝える。
		return this.findWorktreeByStateKey(ws)?.name;
	}

	// --- scm チャネル -----------------------------------------------------------

	/**
	 * SCM 操作 (git 実行) の対象リポジトリ/worktree の URI。
	 *
	 * scheme は file・vscode-remote のどちらでもよい — git を実際にどのマシンで動かすかは
	 * `runGit` コールバック側 (paradisChannelHostResolver) が URI の scheme/authority から
	 * 解決する。ここで file に絞ると SSH 接続先のリポジトリが SCM 操作から丸ごと外れてしまう。
	 * ただし別ホスト・未接続中の vscode-remote まで通すと、絶対パスが一致する手元の無関係な
	 * フォルダへ誤って到達しうるため、`isReachableWorkspaceUri` で弾く。
	 */
	private repoUriForWs(ws: string): URI | undefined {
		const root = this.resolveWsRoot(ws);
		return root && this.isReachableWorkspaceUri(root) ? root : undefined;
	}

	/**
	 * scm・fs の応答の出口を作る。`reply` は JSON をそのまま送り、`replyCompressed` は交渉できていれば圧縮して送る
	 * （再結合の上限を超えたら、代わりに `tooLarge` を返す）。所要時間（`timing`）を測るのは fs のファイルビューアの要求だけ。
	 */
	private createMobileReplier(
		ch: typeof Channels.Scm | typeof Channels.Fs,
		channel: 'scm' | 'fs',
		msg: { readonly id: unknown; readonly t: string },
		mobileId: string | undefined,
		responseEncoding: unknown,
		tooLarge: object,
		timing?: ParadisMobileFileTiming,
	): { readonly reply: (body: object) => void; readonly replyCompressed: (body: object) => Promise<void> } {
		const sendReply = (replyPayload: Uint8Array) => {
			this.sendFrame({ ch, ws: undefined, seq: 0, payload: VSBuffer.wrap(replyPayload), mobileId: mobileId || undefined });
			timing?.sent(replyPayload.byteLength);
		};
		// 応答の出口で error に伏せ字を当てる（git の stderr や例外の文に資格情報が混ざりうる）
		const jsonReply = (body: object) => encoder.encode(JSON.stringify({ id: msg.id, ...paradisRedactMobileReplyError(body) }));
		const reply = (body: object) => {
			if ((body as { readonly error?: unknown }).error !== undefined) {
				timing?.setOutcome('error');
			}
			sendReply(jsonReply(body));
		};
		const replyCompressed = async (body: object) => {
			const json = jsonReply(body);
			timing?.mark('json');
			const encoded = await paradisEncodeJsonResponsePayload(channel, msg.t, responseEncoding, json);
			timing?.mark('gzip');
			timing?.set({ safe_json_bytes: json.byteLength, safe_gzip: encoded !== json });
			if (encoded.length > FS_RESPONSE_PAYLOAD_LIMIT) {
				timing?.setOutcome('too-large');
				sendReply(jsonReply(tooLarge));
				return;
			}
			sendReply(encoded);
		};
		return { reply, replyCompressed };
	}

	private async handleScmInbound(payload: VSBuffer, mobileId: string | undefined): Promise<void> {
		let msg: ScmInbound;
		try {
			msg = JSON.parse(decoder.decode(payload.buffer)) as ScmInbound;
		} catch {
			return;
		}
		// 再結合の上限を超える応答は送れない（送るとアプリは期限まで待つ）。明示的に too-large を返す
		const { reply, replyCompressed } = this.createMobileReplier(Channels.Scm, 'scm', msg, mobileId, msg.t === 'diff' || msg.t === 'xlsxDiff' ? msg.responseEncoding : undefined,
			// allow-any-unicode-next-line
			{ error: `差分が大きすぎてスマホへ送れません（上限 ${FS_RESPONSE_PAYLOAD_LIMIT / 1024 / 1024}MB）。PC で開いてください。`, code: 'too-large' });
		// worktree作成系は特定ワークスペースに紐づかない（wsを持たない）ため、repoPath解決より先に処理する
		if (msg.t === 'worktreeForm' || msg.t === 'createWorktree') {
			try {
				if (msg.t === 'worktreeForm') {
					reply({ t: 'worktreeForm', ...(await this.getWorktreeCreateForm({ agentsOnly: msg.agentsOnly === true })) });
				} else {
					if (typeof msg.repo !== 'string' || msg.repo.length === 0) {
						reply({ error: 'repo is required' });
						return;
					}
					const refusal = paradisMobileAgentRefusal(typeof msg.agent === 'string' ? msg.agent : undefined);
					if (refusal !== undefined) {
						reply({ error: refusal });
						return;
					}
					const result = await this.createWorktree({
						repositoryId: msg.repo,
						...(typeof msg.name === 'string' ? { name: msg.name } : {}),
						...(typeof msg.branch === 'string' ? { branch: msg.branch } : {}),
						...(typeof msg.base === 'string' ? { baseRef: msg.base } : {}),
						...(typeof msg.prompt === 'string' ? { prompt: msg.prompt } : {}),
						...(typeof msg.agent === 'string' ? { agentId: msg.agent } : {}),
						...(typeof msg.model === 'string' ? { modelId: msg.model } : {}),
						...(typeof msg.effort === 'string' ? { effortId: msg.effort } : {}),
						...(typeof msg.permission === 'string' ? { permissionId: msg.permission } : {}),
						...(typeof msg.runSetup === 'boolean' ? { runSetup: msg.runSetup } : {}),
					});
					reply({ t: 'createWorktree', ...result });
				}
			} catch (err) {
				reply({ error: String(err) });
			}
			return;
		}
		// スペースのメモ。git実行を伴わないため repoPath 解決より先に処理する
		if (msg.t === 'noteGet' || msg.t === 'noteSet') {
			if (typeof msg.ws !== 'string' || msg.ws.length === 0) {
				reply({ error: 'ws is required' });
				return;
			}
			// 未知のワークスペースキーでメモ領域を増やされないよう、実在するスペースだけを受ける
			// （launchAgent 等と同じく resolveWsRoot で確認する）
			if (this.resolveWsRoot(msg.ws) === undefined) {
				reply({ error: `unknown workspace: ${msg.ws}` });
				return;
			}
			// 版（updatedAt）と、base / op による上書きの確認は paradisMobileSpaceNoteSet.ts（Orca W2-16）
			reply(msg.t === 'noteSet' ? paradisMobileNoteSet(this.spaceNotesService, msg.ws, msg) : paradisMobileNoteGet(this.spaceNotesService, msg.ws));
			return;
		}
		// 既存ワークスペースへのエージェント起動。git実行を伴わないため repoPath 解決より先に処理する
		if (msg.t === 'launchAgent') {
			try {
				if (typeof msg.agent !== 'string' || msg.agent.length === 0) {
					reply({ error: 'agent is required' });
					return;
				}
				const refusal = paradisMobileAgentRefusal(msg.agent);
				if (refusal !== undefined) {
					reply({ error: refusal });
					return;
				}
				const root = this.resolveWsRoot(msg.ws);
				if (root === undefined) {
					reply({ error: `unknown workspace: ${msg.ws}` });
					return;
				}
				await this.launchAgentInWorkspace({
					rootUri: root,
					stateKey: msg.ws,
					agentId: msg.agent,
					...(typeof msg.prompt === 'string' ? { prompt: msg.prompt } : {}),
					...(typeof msg.model === 'string' ? { modelId: msg.model } : {}),
					...(typeof msg.effort === 'string' ? { effortId: msg.effort } : {}),
					...(typeof msg.permission === 'string' ? { permissionId: msg.permission } : {}),
				});
				this.pushState();
				reply({ t: 'launchAgent' });
			} catch (err) {
				reply({ error: String(err) });
			}
			return;
		}
		// コマンドプリセットの一覧と実行。git 実行を伴わないため repoPath 解決より先に処理する
		if (msg.t === 'presets' || msg.t === 'runPreset') {
			// IPC 境界の防御。隣の noteGet / launchAgent と同じ厳しさで受ける
			// （型が違うと resolveWsRoot の中で例外になり、応答を返さないまま終わってしまう）。
			if (typeof msg.ws !== 'string' || msg.ws.length === 0) {
				reply({ error: 'ws is required' });
				return;
			}
			if (msg.t === 'runPreset' && (typeof msg.key !== 'string' || msg.key.length === 0 || typeof msg.signature !== 'string')) {
				reply({ error: 'key and signature are required' });
				return;
			}
			try {
				const root = this.resolveWsRoot(msg.ws);
				if (root === undefined) {
					reply({ error: `unknown workspace: ${msg.ws}` });
					return;
				}
				// キャッシュではなく毎回読み直す（getPresetsForFolder）。モバイルが見ているスペースは
				// PC 側でアクティブとは限らず、キャッシュはアクティブなフォルダの解決結果を指すため。
				// hosts 条件が現在の接続先と一致しないもの（envInactive）は PC 側のタブバーと同じく
				// 一覧・実行の両方から外す。
				// 挿入だけ・エージェント向けは PC の「今のターミナル」へ入れるもので、モバイルからは
				// 入れ先が見えない（モバイルは必ず新しいターミナルで実行する）ので一覧にも出さない。
				const presets = (await this.presetService.getPresetsForFolder(root)).filter(preset => !preset.envInactive && paradisPresetAction(preset) === 'run');
				// 区別語は切り詰める前の一覧全体で決める（PC版の一覧・ボタンと同じ見え方にする）
				const qualifiers = paradisPresetQualifiers(presets);
				if (msg.t === 'presets') {
					reply({
						t: 'presets', ws: msg.ws,
						presets: presets.slice(0, PRESET_MAX_ENTRIES).map(preset => paradisDescribePresetForMobile(preset, qualifiers)),
						...(presets.length > PRESET_MAX_ENTRIES ? { truncated: true } : {}),
					});
					return;
				}
				const preset = presets.find(candidate => candidate.key === msg.key);
				if (preset === undefined) {
					// 一覧を撮ってから実行するまでの間に PC 側で消された・改名された場合。
					// モバイルは一覧を取り直せば追従できるので、その旨だけ返す。
					reply({ error: `unknown preset: ${msg.key}` });
					return;
				}
				// **実行の直前に、いまディスクにある定義から署名を作り直して突き合わせる。**
				// 一覧を見せてから押されるまでの間に .paracode.json が書き換わっていれば、
				// 手元で確認した内容とは別物なので走らせない（PC 版の autoRun と同じ考え方）。
				// モバイル側の承認記録もこの署名なので、承認を経ていない実行もここで落ちる。
				if (paradisPresetMobileSignature(preset) !== msg.signature) {
					reply({ error: 'preset changed', code: 'signature-mismatch' });
					return;
				}
				// 確認付きのプリセット（Q613）は、端末で確認したと言ってきた要求だけ走らせる。確認の段階を知らない
				// 古いアプリは初回だけの承認で押せてしまうので、ここで断る（PC の前には確認する人がいない）。
				if (paradisPresetConfirmLevel(preset) !== undefined && msg.confirmed !== true) {
					reply({ error: 'confirmation required', code: 'confirm-required' });
					return;
				}
				// 実行で増えたターミナルを拾ってモバイルへ返す（実行後にそこへ切り替えるため）。
				// **前後の差分では見ない。** 1タスクごとにプロセスの起動を待つので実行は実時間で
				// 数秒かかり、その間にPCの操作や別のモバイル要求が作ったターミナルまで混ざる。
				// 作った本人（runPreset）に教えてもらう。
				const createdIds: number[] = [];
				await this.presetService.runPreset(preset, {
					cwd: root,
					stateKey: msg.ws,
					// モバイルからは必ず新しいターミナルで実行する。layout: current のプリセットは
					// 「PC 側でアクティブなターミナル」へ送る挙動だが、そのターミナルはモバイルからは
					// 見えていないので、手元で見えていない作業中の端末を汚す事故になる。
					forceNewTerminal: true,
					// 端末で確認させた（上で確かめた）。PC には確認の画面を出さない
					confirmed: true,
					onDidCreateTerminal: instanceId => createdIds.push(instanceId),
				});
				const created = createdIds
					.map(instanceId => this.terminalIdentityService.getTerminalKey(instanceId))
					.filter((key): key is string => key !== undefined);
				this.pushState();
				// 手元を離れた PC で任意のコマンドが走る操作なので、成功も記録に残す
				// （失敗だけを残すと、あとから「誰がいつ何を流したか」がターミナルの
				// スクロールバックにしか無い状態になる）。コマンド本文はログに書かない。
				this.logService.info(`[paradisMobileRelay] ran preset ${preset.key} in ${msg.ws} (${created.length} terminals)`);
				reply({ t: 'runPreset', ws: msg.ws, created, ...paradisDescribePresetForMobile(preset, qualifiers) });
			} catch (err) {
				this.logService.warn('[paradisMobileRelay] preset request failed', err);
				reply({ error: String(err) });
			}
			return;
		}
		// ここまでで ws を持たない既存の種類は処理済み。残りの既存の種類は登録できないので、登録表が
		// 受けるのは新しい種類だけ（ws を持たない新しい種類が下の unknown workspace に捕まらないよう、ここで回す）。
		if (this.dispatchRegisteredRequest('scm', msg, mobileId)) {
			return;
		}
		const repoUri = this.repoUriForWs(msg.ws);
		if (!repoUri) {
			reply({ error: `unknown workspace: ${msg.ws}` });
			return;
		}
		try {
			if (msg.t === 'status') {
				// 必須（status・rev-parse・行数・未追跡の大きさ）は上限つきで待ち、任意（先行と遅れ）だけを
				// 短い上限で打ち切って省く。接続先が返さなければ「接続先が応答しません」を返す
				reply(await paradisReadMobileScmStatus({
					runGit: args => this.runGit(repoUri, args),
					statFiles: paths => paradisStatMobileWorkspaceFiles(this.fileService, repoUri, paths),
				}).catch(error => paradisIsMobileHostNoResponse(error) ? { error: error.message, code: PARADIS_MOBILE_HOST_NO_RESPONSE_CODE } : Promise.reject(error)));
			} else if (msg.t === 'diff') {
				const args = msg.staged ? ['diff', '--cached'] : ['diff'];
				if (msg.path) {
					args.push('--', msg.path);
				}
				const result = await paradisWithHostDeadline(this.runGit(repoUri, args), PARADIS_MOBILE_READ_DEADLINE_MS);
				// 未追跡ファイルは diff に出ないため、空なら内容そのものを差分風に返す。大きいファイルは先頭だけ読む
				let diff = result.stdout;
				let sourceTruncated = paradisIsRunGitOutputTruncated(result.stderr);
				if (!diff && msg.path) {
					const read = await paradisWithHostDeadline(this.readWorkspaceFile(msg.ws, msg.path, PARADIS_MOBILE_DIFF_UNTRACKED_READ_BYTES), PARADIS_MOBILE_READ_DEADLINE_MS);
					if (read !== undefined) {
						diff = read.text.split('\n').map(l => `+${l}`).join('\n');
						sourceTruncated = read.truncated;
					}
				}
				// 上限を超えたら行の境目で切り、truncated を付ける（古いアプリは読まずに先頭だけを出す）
				const limited = paradisLimitMobileDiff(diff, sourceTruncated);
				await replyCompressed({ t: 'diff', diff: limited.diff, ...(limited.truncated ? { truncated: true } : {}) });
			} else if (msg.t === 'commit') {
				if (!msg.message.trim()) {
					reply({ error: 'empty commit message' });
					return;
				}
				if (msg.all) {
					const addResult = await this.runGit(repoUri, ['add', '-A']);
					if (addResult.code !== 0) {
						reply({ error: addResult.stderr || 'git add failed' });
						return;
					}
				}
				const result = await this.runGit(repoUri, ['commit', '-m', msg.message]);
				if (result.code !== 0) {
					reply({ error: result.stderr || result.stdout || 'git commit failed' });
				} else {
					reply({ t: 'commit', output: result.stdout.trim() });
					this.refreshBranches();
				}
			} else if (msg.t === 'xlsxDiff') {
				// Excel差分: HEAD(git:スキーマ、git拡張のFSプロバイダ経由) vs 作業ツリーを
				// PC版差分ビューアと同じ計算・描画でHTML化して返す。
				const modified = await paradisWithHostDeadline(this.resolveWorkspacePathReal(msg.ws, msg.path), PARADIS_MOBILE_READ_DEADLINE_MS);
				if (!modified) {
					reply({ error: `invalid path: ${msg.path}` });
					return;
				}
				// git: スキームの FileSystemProvider は git 拡張（workspace kind）が処理するため、
				// SSH 接続中はリモート側で解決される。fsPath は常にこのウィンドウ（ローカル）の
				// OS で区切りを付け替えるため、接続先へ渡すと区切りが化ける。綴りは
				// paradisResolveHostPath に一本化してある。
				const resolvedModified = paradisResolveHostPath(modified, this.remoteAgentService?.getConnection() ?? undefined);
				if (!resolvedModified) {
					reply({ error: `unreachable path: ${msg.path}` });
					return;
				}
				const original = modified.with({ scheme: 'git', query: JSON.stringify({ path: resolvedModified.path, ref: 'HEAD' }) });
				const html = await paradisWithHostDeadline(renderSpreadsheetDiffMobileHtml(this.fileService, this.sharedProcessService, original, modified, 'HEAD', '作業ツリー'), PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				await replyCompressed({ t: 'xlsxDiff', html });
			} else if (msg.t === 'log') {
				const limit = Math.min(Math.max(Math.trunc(msg.limit ?? 10), 1), 100);
				const skip = Math.max(Math.trunc(msg.skip ?? 0), 0);
				// limit+1件取得して切り詰めることで、追加ページの有無(hasMore)を1回のgit logで判定する
				// %ct(committer dateのepoch秒)が相対時刻表示の主データ。モバイル側が表示のたびに
				// 再計算するので取得時点のスナップショットが古くならない（%arだと整形済み文字列が
				// 固定される上、author date基準のためrebaseしたコミットが実際より古く見える）。
				// %arは旧バージョンのモバイルアプリ向けフォールバックとして当面残す。
				const result = await paradisWithHostDeadline(this.runGit(repoUri, ['log', '--skip', String(skip), '-n', String(limit + 1), '--pretty=format:%H%x09%ct%x09%ar%x09%s']), PARADIS_MOBILE_READ_DEADLINE_MS);
				// コミット0件のリポジトリも exit 128 になるため、実エラーは「非ゼロ かつ stderr あり」で判定する
				if (result.code !== 0 && result.stderr.trim() && !/does not have any commits yet/.test(result.stderr)) {
					reply({ error: result.stderr.trim() });
					return;
				}
				const all = result.stdout.split('\n').filter(l => l.includes('\t')).map(line => {
					const [hash, ct, when, ...subject] = line.split('\t');
					const at = Number(ct) * 1000;
					return { hash, when, subject: subject.join('\t'), ...(Number.isFinite(at) && at > 0 ? { at } : {}) };
				});
				const hasMore = all.length > limit;
				const commits = hasMore ? all.slice(0, limit) : all;
				// リモートのWeb URLが分かればモバイル側でコミットページへ飛べるようにする。
				// remoteが無い/失敗してもログ本体の応答は返す（履歴表示を巻き添えにしない）。
				const remote = await paradisSettleWithin(this.runGit(repoUri, ['remote', 'get-url', 'origin']), PARADIS_MOBILE_STATUS_OPTIONAL_GRACE_MS);
				const webUrl = remote && remote.code === 0 ? remoteToWebUrl(remote.stdout.trim()) : undefined;
				reply({ t: 'log', commits, hasMore, ...(webUrl ? { webUrl } : {}) });
			} else if (msg.t === 'commitFiles') {
				// ハッシュ以外（オプションやrev式）を渡させない。`git show` は引数次第で
				// ファイル内容も出せるサブコマンドなので、40桁以内の16進に厳格に絞る
				if (!/^[0-9a-f]{4,40}$/i.test(msg.hash)) {
					reply({ error: 'invalid commit hash' });
					return;
				}
				const result = await paradisWithHostDeadline(this.runGit(repoUri, ['show', '--name-status', '--pretty=format:', msg.hash]), PARADIS_MOBILE_READ_DEADLINE_MS);
				if (result.code !== 0) {
					reply({ error: result.stderr.trim() || 'git show failed' });
					return;
				}
				const files = result.stdout.split('\n').filter(l => l.includes('\t')).map(line => {
					const parts = line.split('\t');
					// リネーム(R100等)は "R100<TAB>old<TAB>new" なので新パスを採用する
					return { status: parts[0][0] ?? '?', path: parts[parts.length - 1] };
				});
				reply({ t: 'commitFiles', files });
			} else {
				// 新しいモバイルアプリが古いPCへ未知のサブタイプを送った場合に、無応答のまま
				// タイムアウトさせず即座にエラーを返す（将来の互換フェイルセーフ）
				reply({ error: `unsupported request: ${(msg as { t: string }).t}` });
			}
		} catch (err) {
			// 読み取りの打ち切り（接続先が応答しない）は code: 'no-response' を付ける
			reply(paradisMobileHostErrorReply(err));
		}
	}

	// --- fs チャネル ------------------------------------------------------------

	/**
	 * スマホのターミナルで押した相対パスを、そのターミナルの作業フォルダ（cd した先）を基準に解く（W2-31）。
	 * 作業フォルダがワークスペースの中にあり、解いた先がワークスペースの中の既存のファイルのときだけ、
	 * ワークスペースの根からの相対パスを返す。それ以外は `undefined`（呼び出し側が根からの解決に落とす）。
	 */
	private async resolveTerminalRelativeLink(ws: string, root: URI, terminalKey: unknown, rawPath: string): Promise<string | undefined> {
		if (typeof terminalKey !== 'string' || terminalKey.length === 0 || terminalKey.length > 200) {
			return undefined;
		}
		const instanceId = this.terminalIdentityService.getInstanceId(terminalKey);
		const instance = instanceId === undefined ? undefined : this.allInstances().find(candidate => candidate.instanceId === instanceId);
		if (instance === undefined) {
			return undefined;
		}
		try {
			const cwd = await paradisTerminalCwdResource(instance);
			if (cwd === undefined || !extUriBiasedIgnorePathCase.isEqualOrParent(cwd, root)) {
				return undefined;
			}
			const candidate = extUriBiasedIgnorePathCase.resolvePath(cwd, rawPath.replace(/\\/g, '/'));
			if (!extUriBiasedIgnorePathCase.isEqualOrParent(candidate, root)) {
				return undefined;
			}
			const relative = extUriBiasedIgnorePathCase.relativePath(root, candidate);
			if (relative === undefined || relative.length === 0) {
				return undefined;
			}
			const resolved = await this.resolveWorkspacePathReal(ws, relative);
			if (resolved === undefined || (await this.fileService.stat(resolved)).isDirectory) {
				return undefined;
			}
			return relative;
		} catch {
			return undefined;
		}
	}

	/**
	 * 相対パスに加え、シンボリックリンク経由でのワークスペース外脱出も検査する
	 * （設計書 §8）。'list'の子要素フィルタだけでは対象自体やパス途中のシンボリックリンクを
	 * 防げないため、実パスを解決してリポジトリルート配下に収まっているかを確認する。
	 */
	private async resolveWorkspacePathReal(ws: string, relPath: string): Promise<URI | undefined> {
		const root = this.resolveWsRoot(ws);
		if (!root) {
			return undefined;
		}
		return paradisResolveMobileWorkspacePath(this.fileService, root, relPath);
	}

	/** fs の `list` の無視の印を調べる git（スペースごとに 1 本）と、スペースの根のリポジトリの中の位置。 */
	private readonly ignoredRuns = new ParadisMobileIgnoredRuns<ReadonlySet<string> | 'all'>();
	private readonly ignoredPrefixes = new Map<string, string>();

	/**
	 * fs の `list` に付ける無視の印（`fs.ignored.v1`）。git のリポジトリでない・git が遅い（{@link LIST_IGNORED_TIMEOUT_MS}
	 * を超えた）・失敗したときは undefined（印を付けずに一覧を返す）。
	 */
	private async listIgnoredNames(ws: string, relPath: string): Promise<ReadonlySet<string> | 'all' | undefined> {
		const repoUri = this.repoUriForWs(ws);
		if (!repoUri) {
			return undefined;
		}
		// スペースごとに 1 本だけ走らせ、少しの間は結果を覚える（時間切れの後も git は走り続けるので、溜めない）
		const run = this.ignoredRuns.lookup(ws, relPath, async () => {
			let prefix = this.ignoredPrefixes.get(ws);
			if (prefix === undefined) {
				const shown = await this.runGit(repoUri, PARADIS_MOBILE_SHOW_PREFIX_ARGS);
				if (shown.code !== 0) {
					return undefined;
				}
				prefix = shown.stdout;
				this.ignoredPrefixes.set(ws, prefix);
			}
			const result = await this.runGit(repoUri, paradisMobileIgnoredStatusArgs(relPath));
			return result.code === 0 ? paradisParseMobileIgnoredNames(result.stdout, paradisMobileIgnoredRepoDir(prefix, relPath)) : undefined;
		});
		return raceTimeout(run, LIST_IGNORED_TIMEOUT_MS);
	}

	private async readWorkspaceFile(ws: string, relPath: string, length = FS_READ_LIMIT): Promise<{ readonly text: string; readonly truncated: boolean } | undefined> {
		const uri = await this.resolveWorkspacePathReal(ws, relPath);
		if (!uri) {
			return undefined;
		}
		try {
			const content = await readParadisFileHead(this.fileService, uri, { length });
			return { text: content.value.toString(), truncated: content.size > length };
		} catch {
			return undefined;
		}
	}

	/**
	 * PCの現行カラーテーマそのままのシンタックスハイライトHTMLを生成する。
	 * トークン色は tokenizeToString が付ける mtk クラス + カラーマップCSSで再現し、
	 * 背景/前景はテーマのエディタ色を添える。失敗時は undefined（モバイル側はプレーン表示）。
	 */
	private async highlightFile(uri: URI, text: string, timing?: ParadisMobileFileTiming): Promise<{ html: string; css: string; bg?: string; fg?: string; highlightTruncated?: boolean } | undefined> {
		try {
			// TextMate文法は拡張機構経由で登録されるため、登録完了を待ってから言語解決する
			await this.extensionService.whenInstalledExtensionsRegistered();
			timing?.mark('highlight_wait');
			const truncated = text.length > HIGHLIGHT_SOURCE_LIMIT;
			const source = truncated ? text.slice(0, HIGHLIGHT_SOURCE_LIMIT) : text;
			const newlineIndex = source.indexOf('\n');
			const firstLine = newlineIndex === -1 ? source : source.slice(0, newlineIndex);
			const languageId = this.languageService.guessLanguageIdByFilepathOrFirstLine(uri, firstLine);
			const html = await tokenizeToString(this.languageService, source, languageId);
			// `tokenize` は Sentry の既定のスクラブ (キーに token を含む) で値が消えるので、この名前にしている
			timing?.mark('highlight_colorize');
			const colorMap = TokenizationRegistry.getColorMap();
			const css = colorMap ? generateTokensCSSForColorMap(colorMap) : '';
			const theme = this.themeService.getColorTheme();
			timing?.mark('highlight_theme');
			return {
				html,
				css,
				bg: theme.getColor(editorBackground)?.toString(),
				fg: theme.getColor(editorForeground)?.toString(),
				...(truncated ? { highlightTruncated: true } : {}),
			};
		} catch (err) {
			timing?.mark('highlight_failed');
			this.logService.warn('[paradisMobileRelay] highlight failed', err);
			return undefined;
		}
	}

	/**
	 * Markdownフェンスのコード断片をPCの現行テーマでハイライトする（highlightFile の断片版）。
	 * 言語はフェンスの言語名（`ts` / `typescript` 等）から解決する。名前で引けない場合は
	 * 拡張子として解釈し、それでも不明ならプレーンテキスト扱い（着色なしのHTMLが返る）。
	 */
	private async highlightSnippet(text: string, lang: string | undefined): Promise<{ html: string; css: string; bg?: string; fg?: string } | undefined> {
		if (typeof text !== 'string' || text.length === 0 || text.length > HIGHLIGHT_SOURCE_LIMIT) {
			return undefined;
		}
		await this.extensionService.whenInstalledExtensionsRegistered();
		let languageId: string | null = null;
		if (typeof lang === 'string' && lang.length > 0 && lang.length < 32) {
			const cleaned = lang.trim().toLowerCase();
			languageId = this.languageService.getLanguageIdByLanguageName(cleaned);
			if (!languageId) {
				// フェンス名が言語名でない場合は拡張子として解決する（`ts` → typescript 等）
				languageId = this.languageService.guessLanguageIdByFilepathOrFirstLine(URI.file(`/snippet.${cleaned.replace(/[^a-z0-9+#-]/g, '')}`), undefined);
			}
		}
		const html = await tokenizeToString(this.languageService, text, languageId);
		const colorMap = TokenizationRegistry.getColorMap();
		const css = colorMap ? generateTokensCSSForColorMap(colorMap) : '';
		const theme = this.themeService.getColorTheme();
		return {
			html,
			css,
			bg: theme.getColor(editorBackground)?.toString(),
			fg: theme.getColor(editorForeground)?.toString(),
		};
	}

	/**
	 * モバイルからの添付の置き場と、エージェントへ渡す絶対パスを決める。
	 *
	 * 添付を読むのはこのウィンドウのペインで動くエージェントなので、SSH 接続中は接続先へ置く。
	 * 置き場はローカルと同じ「userData 配下の専用ディレクトリ」に揃える（ワークスペースを汚さず、
	 * 掃除の対象も一箇所にまとまる）。置き場の決め方は読み取り（`fs.attachment.v1`）と共有する
	 * （`paradisMobileUploadHome.ts`。接続先を確かめられないときは手元へ落とさず例外にする）。
	 */
	private async resolveUploadTarget(name: string): Promise<{ uri: URI; path: string }> {
		const home = await paradisResolveMobileUploadHome(this.environmentService, this.remoteAgentService);
		const uri = paradisCreateMobileUploadTarget(home.userData, name);
		return { uri, path: home.remoteOs !== undefined ? paradisRemoteAbsolutePath(uri, home.remoteOs) : uri.fsPath };
	}

	private mobileOfficeOperationKey(mobileId: string, requestId: string): string {
		return `${mobileId}\0${requestId}`;
	}

	private negotiateMobileOfficeHost(): Promise<ParadisOfficeV1Negotiation | undefined> {
		return paradisNegotiateMobileOfficeHost(this.sharedProcessService);
	}

	/**
	 * Re-fences an untrusted mobile descriptor to the requested workspace. Handles and spool IDs are
	 * not part of the public descriptor contract and therefore cannot enter this path.
	 */
	private async resolveMobileOfficeSourceDescriptor(ws: string, descriptor: ParadisOfficeSourceDescriptor): Promise<ParadisOfficeSourceDescriptor | undefined> {
		const root = this.resolveWsRoot(ws);
		if (!root || !this.isReachableWorkspaceUri(root)) {
			return undefined;
		}
		if (descriptor.kind === 'sideMissing') {
			return descriptor;
		}
		if (!descriptor.uri) {
			return undefined;
		}
		let resource: URI;
		try {
			resource = URI.parse(descriptor.uri, true);
		} catch {
			return undefined;
		}
		if (descriptor.kind === 'file' || descriptor.kind === 'remote' || descriptor.kind === 'workingTree') {
			if (resource.scheme !== root.scheme || resource.authority.toLowerCase() !== root.authority.toLowerCase()
				|| !extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)) {
				return undefined;
			}
			const relative = extUriBiasedIgnorePathCase.relativePath(root, resource);
			if (!relative) {
				return undefined;
			}
			const resolved = await this.resolveWorkspacePathReal(ws, relative);
			if (!resolved || resolved.scheme !== root.scheme || resolved.authority.toLowerCase() !== root.authority.toLowerCase()) {
				return undefined;
			}
			const kind = root.scheme === Schemas.file
				? descriptor.kind === 'workingTree' ? 'workingTree' as const : 'file' as const
				: descriptor.kind === 'workingTree' ? 'workingTree' as const : 'remote' as const;
			return { ...descriptor, kind, uri: resolved.toString(true) };
		}
		if (descriptor.kind !== 'gitCommit' && descriptor.kind !== 'gitIndex') {
			return undefined;
		}
		if (resource.scheme !== 'git' || resource.authority.toLowerCase() !== root.authority.toLowerCase()) {
			return undefined;
		}
		try {
			const query = JSON.parse(resource.query) as { readonly path?: unknown; readonly ref?: unknown };
			if (Object.keys(query).length !== 2 || typeof query.path !== 'string' || typeof query.ref !== 'string'
				|| descriptor.kind === 'gitCommit' && query.ref !== 'HEAD' && !/^[a-f\d]{40,64}$/i.test(query.ref)
				|| descriptor.kind === 'gitIndex' && query.ref !== '') {
				return undefined;
			}
			const source = paradisResolveExternalPath(root, query.path);
			if (!source || !extUriBiasedIgnorePathCase.isEqualOrParent(source, root)) {
				return undefined;
			}
			return descriptor;
		} catch {
			return undefined;
		}
	}

	private async handleMobileOfficeInbound(msg: ParadisMobileOfficeRequest, mobileId: string | undefined, reply: (body: object) => void): Promise<void> {
		if (msg.t === 'office/hello') {
			const negotiation = await this.negotiateMobileOfficeHost();
			const body: ParadisMobileOfficeResponse = negotiation
				? paradisMobileOfficeCapabilities(getParadisMobileOfficeHostFeatureBits(msg.featureBits))
				: { t: 'office/capabilities', version: 0, featureBits: 0, warnings: ['office.capability.mobileHostV0'] };
			reply(body);
			return;
		}
		if (mobileId === undefined) {
			reply({ error: 'mobile Office request has no device owner' });
			return;
		}
		if (msg.t === 'office/cancel') {
			const key = this.mobileOfficeOperationKey(mobileId, msg.targetId);
			const operation = this.mobileOfficeOperations.get(key);
			if (operation?.generation === msg.generation) {
				operation.cancellation.cancel();
			}
			const body: ParadisMobileOfficeResponse = { t: 'office/cancelled', version: PARADIS_MOBILE_OFFICE_PROTOCOL_VERSION, targetId: msg.targetId, generation: msg.generation };
			reply(body);
			return;
		}
		const key = this.mobileOfficeOperationKey(mobileId, msg.id);
		const previous = this.mobileOfficeOperations.get(key);
		if (previous && previous.generation >= msg.generation) {
			reply({ error: 'stale mobile Office generation' });
			return;
		}
		previous?.cancellation.cancel();
		previous?.cancellation.dispose();
		const cancellation = new CancellationTokenSource();
		const operation = { generation: msg.generation, cancellation };
		this.mobileOfficeOperations.set(key, operation);
		try {
			const [negotiation, original, modified] = await Promise.all([
				this.negotiateMobileOfficeHost(),
				this.resolveMobileOfficeSourceDescriptor(msg.ws, msg.original),
				this.resolveMobileOfficeSourceDescriptor(msg.ws, msg.modified),
			]);
			if (!negotiation) {
				reply({ error: 'office.capability.mobileHostV0', action: 'updatePc' });
				return;
			}
			if (!original || !modified) {
				reply({ error: 'invalid mobile Office source' });
				return;
			}
			const channel = this.sharedProcessService.getChannel(PARADIS_OFFICE_CHANNEL);
			const authority = negotiation.ownerCapability && negotiation.connectionEpoch
				? { ownerCapability: negotiation.ownerCapability, connectionEpoch: negotiation.connectionEpoch }
				: undefined;
			const bundle = await loadParadisMobileWordDiffBundle({
				request: async (request, token) => unmarshalParadisOfficeResponse(await channel.call('request', marshalParadisOfficeRequest(request, authority), token)),
			}, { original, modified, generation: msg.generation, requestIdPrefix: `mobile-word:${generateUuid()}` }, cancellation.token);
			if (this.mobileOfficeOperations.get(key) !== operation || cancellation.token.isCancellationRequested) {
				return;
			}
			const html = renderParadisMobileWordDiffHtml(bundle, generateUuid());
			const body: ParadisMobileOfficeResponse = { t: 'office/wordDiff', version: PARADIS_MOBILE_OFFICE_PROTOCOL_VERSION, generation: msg.generation, html, outcome: bundle.outcome, warnings: bundle.warnings };
			reply(body);
		} catch (error) {
			if (this.mobileOfficeOperations.get(key) === operation && !cancellation.token.isCancellationRequested) {
				this.logService.warn('[paradisMobileRelay] Word diff relay failed', error);
				reply({ error: localize('paradis.mobile.wordDiff.unavailable', "Word Diff relay is unavailable."), action: 'retryOnPc' });
			}
		} finally {
			if (this.mobileOfficeOperations.get(key) === operation) {
				this.mobileOfficeOperations.delete(key);
			}
			cancellation.dispose();
		}
	}

	private async handleFsInbound(payload: VSBuffer, mobileId: string | undefined): Promise<void> {
		const receivedAt = Date.now();
		let msg: FsInbound;
		const binaryUpload = paradisDecodeBinaryFsUpload(payload.buffer);
		if (binaryUpload !== undefined) {
			msg = binaryUpload;
		} else {
			try {
				const parsed = JSON.parse(decoder.decode(payload.buffer)) as unknown;
				msg = decodeParadisMobileOfficeRequest(parsed) ?? parsed as FsInbound;
			} catch {
				return;
			}
		}
		// ファイルビューアの要求（read/xlsx/pdf/docx/media）だけ、各区間の所要時間を Sentry へ送る。
		const timing = binaryUpload === undefined ? ParadisMobileFileTiming.start(msg, receivedAt) : undefined;
		// gzip交渉が効かない場合や、非UTF-8バイト/制御文字のJSONエスケープ膨張で
		// FrameMuxの再結合上限を超えると、フレームが再結合されずソケットごと切断される
		// （黙って表示が乱れるだけでは済まない）。実サイズを応答の出口で検査して弾く。
		const { reply, replyCompressed } = this.createMobileReplier(Channels.Fs, 'fs', msg, mobileId, msg.t === 'read' || msg.t === 'xlsx' ? msg.responseEncoding : undefined,
			// allow-any-unicode-next-line
			{ error: `このファイルは転送できる上限（${FS_RESPONSE_PAYLOAD_LIMIT / 1024 / 1024}MB）を超えています。テキストとして扱えない内容の可能性があります。` }, timing);
		const replyCacheable = async (body: { readonly t: string } & Record<string, unknown>) => {
			const cacheEncoding = msg.t === 'read' || msg.t === 'xlsx' ? msg.cacheEncoding : undefined;
			const ifContentHash = msg.t === 'read' || msg.t === 'xlsx' ? msg.ifContentHash : undefined;
			const response = await paradisContentHashResponse(cacheEncoding, ifContentHash, body);
			timing?.mark('content_hash');
			if ((response as { readonly notModified?: unknown }).notModified === true) {
				timing?.setOutcome('not-modified');
			}
			await replyCompressed(response);
		};
		const replyBinary = (type: ParadisBinaryFsResponseType, size: number, data: Uint8Array): boolean => {
			const responseEncoding = msg.t === 'pdf' || msg.t === 'docx' || msg.t === 'media' ? msg.responseEncoding : undefined;
			const encoded = paradisEncodeNegotiatedBinaryFsResponse(responseEncoding, type, msg.id, size, data);
			timing?.mark('binary_encode');
			timing?.set({ safe_binary_wire: encoded !== undefined });
			if (encoded === undefined) {
				return false;
			}
			this.sendFrame({ ch: Channels.Fs, ws: undefined, seq: 0, payload: VSBuffer.wrap(encoded), mobileId: mobileId || undefined });
			timing?.sent(encoded.byteLength);
			return true;
		};
		if (msg.t === 'office/hello' || msg.t === 'office/wordDiff' || msg.t === 'office/cancel') {
			await this.handleMobileOfficeInbound(msg, mobileId, reply);
			return;
		}
		// 画像アップロード（エージェントへの添付用）。ワークスペースを汚さないよう
		// userData 配下の専用ディレクトリへ保存し、フルパスを返す（モバイル側がPTYへ
		// パスを貼り付け、エージェントCLIがそのパスの画像を読む）。SSH 接続中のウィンドウでは
		// エージェントも接続先で動いているので、置き場もパスも接続先のものにする（手元へ置くと
		// 「ファイルが無い」と返るだけで、モバイル側には成功として見える）。パスは取らないため
		// パス解決の前に処理する。ファイル名はサニタイズし、脱出の余地を残さない。
		if (msg.t === 'upload') {
			try {
				const encodedLength = typeof msg.data === 'string' ? msg.data.length : msg.base64Length;
				if (encodedLength === undefined || encodedLength > UPLOAD_BASE64_LIMIT || (msg.data instanceof Uint8Array && msg.data.byteLength > UPLOAD_DECODED_LIMIT)) {
					// allow-any-unicode-next-line
					reply({ error: `ファイルが大きすぎます。添付は ${Math.round(UPLOAD_LIMIT / 1024 / 1024)}MB までです。` });
					return;
				}
				const content = typeof msg.data === 'string' ? decodeBase64(msg.data) : VSBuffer.wrap(msg.data);
				// 同ミリ秒の連続アップロードで上書きしないよう乱数サフィックスを付ける
				const target = await this.resolveUploadTarget(msg.name);
				await this.fileService.writeFile(target.uri, content);
				reply({ t: 'upload', path: target.path });
			} catch (err) {
				reply({ error: String(err) });
			}
			return;
		}
		// ワークスペースに紐付かない閲覧用のデータ（下の 6 種類）は、取れたら { t, data }、失敗したら種類ごとの断りを返す。
		const replyHostData = async (t: string, fetch: () => Promise<unknown>, errorReply: (err: unknown) => object) => {
			try {
				const data = await fetch();
				reply({ t, data });
			} catch (err) {
				reply(errorReply(err));
			}
		};
		// ccusage 使用量ダッシュボード。ワークスペースに紐付かないため、パス解決の前に処理する。
		// usage・rtk・limits・github は 50 秒で打ち切り、{ error, code: 'no-response' } を返す（裏の実行は続け、
		// 終わればキャッシュに入る）。打ち切らないと、ccusage が数分かかる PC ではアプリが自分の上限まで待たされる。
		if (msg.t === 'usage') {
			await replyHostData('usage', () => paradisWithHostDeadline(this.fetchUsageDashboard(!!msg.bypassCache), PARADIS_MOBILE_USAGE_DEADLINE_MS), paradisMobileUsageErrorReply);
			return;
		}
		// PARA-PATCH: RTK節約データのモバイル配信。usage と同じくワークスペース非依存。
		if (msg.t === 'rtk') {
			// 未インストールは内部マーカー入りの英文で来る。そのまま見せない。
			await replyHostData('rtk', () => paradisWithHostDeadline(this.fetchRtkSavings(!!msg.bypassCache), PARADIS_MOBILE_USAGE_DEADLINE_MS), err => isParadisRtkNotFoundError(err)
				? { error: localize('paradis.mobile.rtkNotFound', "rtk が見つかりません。PC（SSH 接続中は接続先）にインストールすると節約量を見られます。") }
				: paradisMobileUsageErrorReply(err));
			return;
		}
		// AIリミット(Rate Limit)。usage と同じくワークスペース非依存(閲覧専用。追加・再ログインはPC側のみ)。
		if (msg.t === 'limits') {
			await replyHostData('limits', () => paradisWithHostDeadline(this.fetchLimitsSnapshot(!!msg.bypassCache, paradisMobileLimitsClaudeFromLocal(msg)), PARADIS_MOBILE_USAGE_DEADLINE_MS), paradisMobileUsageErrorReply);
			return;
		}
		// GitHub API利用状況。usage/limits と同じくワークスペース非依存(閲覧専用)。
		if (msg.t === 'github') {
			await replyHostData('github', () => paradisWithHostDeadline(this.fetchGithubMetrics(!!msg.bypassCache), PARADIS_MOBILE_USAGE_DEADLINE_MS), paradisMobileUsageErrorReply);
			return;
		}
		// PC本体のリソース使用量(「システム」画面)。usage/limits/github と同じくワークスペース非依存。
		// ドロワーに常時出る3値は desktop state 経由で別途届くので、こちらは内訳を見るときだけ呼ばれる。
		if (msg.t === 'sysres') {
			await replyHostData('sysres', () => this.fetchResourceReport(!!msg.bypassCache, msg.history), err => ({ error: String(err) }));
			return;
		}
		// スペースごとのディスク使用量（「システム」画面のボリューム内訳）。
		// sysres の6秒ポーリングとは別系統。あちらへ混ぜると、数十秒かかる計測の完了待ちで
		// CPU/メモリの表示まで固まる。
		if (msg.t === 'spacedisk') {
			await replyHostData('spacedisk', () => this.fetchSpaceDisk(!!msg.bypassCache), err => ({ error: String(err) }));
			return;
		}
		// テキスト断片のハイライト（エージェントチャットのコードブロック用）。ファイルの
		// highlight と同じく Monaco トークナイザ + 現行テーマのカラーマップで生成する。
		// 失敗はエラーでなく空応答（モバイル側はプレーン表示にフォールバック）。
		if (msg.t === 'hl') {
			try {
				const result = await this.highlightSnippet(msg.text, msg.lang);
				reply({ t: 'hl', ...(result ?? {}) });
			} catch (err) {
				this.logService.warn('[paradisMobileRelay] snippet highlight failed', err);
				reply({ t: 'hl' });
			}
			return;
		}
		// 検索（find/grep）はパスでなくクエリを取るため、パス解決の前に処理する。
		// 実行は ripgrep（shared process、または SSH 接続先なら REH サーバー）。
		// ワークスペースルート起点なので脱出の余地はない。
		if (msg.t === 'find' || msg.t === 'grep') {
			const root = this.resolveWsRoot(msg.ws);
			if (!root || !this.isReachableWorkspaceUri(root)) {
				reply({ error: `unknown workspace: ${msg.ws}` });
				return;
			}
			try {
				// フォルダで絞るとき（fs.find-dir.v1）: 形を検めたうえで、realpath でスペースの中の既存のフォルダか確かめる
				// （シンボリックリンクでスペースの外へ出るフォルダは断る）。古い REH が絞らずに返しても、ここで中だけに落とす
				let dir: string | undefined;
				if (msg.dir !== undefined) {
					dir = paradisSanitizeSearchDir(msg.dir);
					const real = dir !== undefined ? await paradisWithHostDeadline(this.resolveWorkspacePathReal(msg.ws, dir), PARADIS_MOBILE_READ_DEADLINE_MS) : undefined;
					const isDirectory = real !== undefined && (await paradisWithHostDeadline(this.fileService.stat(real), PARADIS_MOBILE_READ_DEADLINE_MS)).isDirectory;
					if (dir === undefined || !isDirectory) {
						reply({ error: `invalid path: ${String(msg.dir)}` });
						return;
					}
				}
				const scope = dir;
				if (msg.t === 'find') {
					const result = await this.searchFiles(root, msg.query, 100, scope);
					const files = scope !== undefined ? result.files.filter(path => paradisIsInSearchDir(path, scope)) : result.files;
					reply({ t: 'find', files, truncated: result.truncated });
				} else {
					const result = await this.searchText(root, msg.query, 200, scope);
					const matches = scope !== undefined ? result.matches.filter(match => paradisIsInSearchDir(match.path, scope)) : result.matches;
					reply({ t: 'grep', matches, truncated: result.truncated });
				}
			} catch (err) {
				reply({ error: String(err) });
			}
			return;
		}
		if (msg.t === 'resolveLink') {
			const root = this.resolveWsRoot(msg.ws);
			// paradisResolveExternalPath・fileService は vscode-remote を素通しするので、
			// file に限定する理由はない。
			if (!root || !this.isReachableWorkspaceUri(root) || typeof msg.path !== 'string' || msg.path.length === 0 || msg.path.length > 4_096 || msg.path.includes('\0')) {
				reply({ error: 'invalid file link' });
				return;
			}
			// 作業フォルダからの解決・stat・根からの解決のどれでも接続先が返さなければ、全体で 1 つの期限
			// （PARADIS_MOBILE_READ_DEADLINE_MS）で打ち切る。段ごとに期限を付けると、最悪その数だけ待たせる
			const resolveLink = async (): Promise<object> => {
				const normalizeRelative = (input: string): string | undefined => {
					const segments: string[] = [];
					for (const segment of input.replace(/\\/g, '/').split('/')) {
						if (segment.length === 0 || segment === '.') { continue; }
						if (segment === '..') {
							if (segments.length === 0) { return undefined; }
							segments.pop();
						} else {
							segments.push(segment);
						}
					}
					return segments.join('/');
				};
				const rawPath = msg.path.trim();
				const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(rawPath) || /^\\\\/.test(rawPath);
				const posixAbsolute = rawPath.startsWith('/');
				let relativePath: string | undefined;
				if (windowsAbsolute || posixAbsolute) {
					// ワークスペースと同じ名前空間へ写してから比較する。URI.file だと UNC で開いた
					// ワークスペースに対して常に不一致になり、相対候補へ落ちてしまう
					const absoluteUri = paradisResolveExternalPath(root, rawPath);
					if (absoluteUri && extUriBiasedIgnorePathCase.isEqualOrParent(absoluteUri, root)) {
						relativePath = extUriBiasedIgnorePathCase.relativePath(root, absoluteUri);
					}
					// `/src/file.ts` はワークスペースルート基準で生成されることもある。
					// 実絶対パスがroot外の場合だけ、先頭/を外した相対候補として扱う。
					if (relativePath === undefined && posixAbsolute) {
						relativePath = normalizeRelative(rawPath.slice(1));
					}
				} else {
					relativePath = await this.resolveTerminalRelativeLink(msg.ws, root, msg.terminalKey, rawPath)
						?? normalizeRelative(rawPath);
				}
				if (relativePath === undefined || relativePath.length === 0) {
					return { error: 'file link is outside the workspace' };
				}
				const uri = await this.resolveWorkspacePathReal(msg.ws, relativePath);
				if (uri === undefined || (await this.fileService.stat(uri)).isDirectory) {
					return { error: 'file link does not point to a file' };
				}
				return { t: 'resolveLink', path: relativePath };
			};
			try {
				reply(await paradisWithHostDeadline(resolveLink(), PARADIS_MOBILE_READ_DEADLINE_MS));
			} catch (err) {
				// 接続先が応答しないときは「接続先が応答しません」（code: 'no-response'）を返す
				reply(paradisIsMobileHostNoResponse(err) ? paradisMobileHostErrorReply(err) : { error: 'file link could not be resolved' });
			}
			return;
		}
		// 別ファイルで登録した新しい種類（W2-17 の登録表）。残りの既存の種類は登録できないので置き換えは起きない。
		if (binaryUpload === undefined && this.dispatchRegisteredRequest('fs', msg, mobileId)) {
			return;
		}
		// ここまでで処理されなかった = このPCが知らないサブタイプ。パス解決へ落とすと
		// `invalid path: undefined` という無関係なエラーが出るため、scmチャネルと同じ形で
		// 「対応していない」と返す（新しいモバイルアプリ × 古いPC の組み合わせ用のフェイルセーフ）。
		// 判定に `ws` を混ぜてはいけない。モバイル側は fs チャネルの全リクエストへ
		// `ws` を必ず注入するため、`ws === undefined` は成立せずガードが死ぬ。
		// ここへ落ちてくる正規のサブタイプは必ず `path` を持つので、path だけで判る。
		if (msg.path === undefined) {
			reply({ error: `unsupported request: ${(msg as { t: string }).t}` });
			return;
		}
		// パスの解決（realpath）も、失敗（一覧の後に消えたファイル）・応答なし（接続先）で返事を返す。
		// 外で待つと、投げたときも止まったときもアプリへ何も返らない
		let uri: URI | undefined;
		try {
			uri = await paradisWithHostDeadline(this.resolveWorkspacePathReal(msg.ws, msg.path), PARADIS_MOBILE_READ_DEADLINE_MS);
		} catch (err) {
			reply(paradisMobileHostErrorReply(err));
			return;
		}
		timing?.mark('resolve_path');
		if (!uri) {
			reply({ error: `invalid path: ${msg.path}` });
			return;
		}
		try {
			if (msg.t === 'xlsx') {
				// シート単位の遅延読み込み(sheet省略時は先頭)。シート一覧はモバイルの
				// ネイティブタブに使われ、切替時に該当sheetだけ再要求される。
				const result = await paradisWithHostDeadline(renderSpreadsheetMobileSheet(this.fileService, this.sharedProcessService, uri, typeof msg.sheet === 'number' ? msg.sheet : 0), PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				timing?.mark('xlsx_render');
				timing?.set({ safe_html_chars: result.html.length });
				await replyCacheable({ t: 'xlsx', html: result.html, sheets: result.sheets, sheet: result.sheet });
			} else if (msg.t === 'pdf') {
				// PDF はバイナリのまま base64 で返す（'read' の UTF-8 デコード経路はバイナリを壊すため使えない）。
				const stat = await paradisWithHostDeadline(this.fileService.stat(uri), PARADIS_MOBILE_READ_DEADLINE_MS);
				timing?.mark('stat');
				timing?.set({ safe_source_bytes: stat.size ?? 0 });
				if ((stat.size ?? 0) > BINARY_READ_LIMIT) {
					// allow-any-unicode-next-line
					reply({ error: `PDF が大きすぎます（${Math.round((stat.size ?? 0) / 1024 / 1024)}MB）。モバイル表示は ${BINARY_READ_LIMIT / 1024 / 1024}MB までです。` });
					return;
				}
				const content = await paradisWithCancellableHostDeadline(token => readParadisFileHead(this.fileService, uri, { length: BINARY_READ_LIMIT }, token), PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				timing?.mark('read');
				// 標準base64（パディング付き）。モバイル側は expo-file-system の Base64 エンコーディング指定で
				// ネイティブデコードしながらファイルへ書くため、JSでのデコードは発生しない。
				const size = stat.size ?? 0;
				if (!replyBinary('pdf', size, content.value.buffer)) {
					reply({ t: 'pdf', data: encodeBase64(content.value), size });
				}
			} else if (msg.t === 'docx') {
				// Word文書もバイナリのまま base64 で返す（レンダリングはモバイル側の WebView が
				// PC版ビューアと同じ vendored docx-preview で行う。PC側でHTML化しないのは、
				// docx-preview がDOM前提でタブストップ計算等が表示環境のフォント計測に依存するため）。
				const stat = await paradisWithHostDeadline(this.fileService.stat(uri), PARADIS_MOBILE_READ_DEADLINE_MS);
				timing?.mark('stat');
				timing?.set({ safe_source_bytes: stat.size ?? 0 });
				if ((stat.size ?? 0) > BINARY_READ_LIMIT) {
					// allow-any-unicode-next-line
					reply({ error: `Word 文書が大きすぎます（${Math.round((stat.size ?? 0) / 1024 / 1024)}MB）。モバイル表示は ${BINARY_READ_LIMIT / 1024 / 1024}MB までです。` });
					return;
				}
				const content = await paradisWithCancellableHostDeadline(token => readParadisFileHead(this.fileService, uri, { length: BINARY_READ_LIMIT }, token), PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				timing?.mark('read');
				const size = stat.size ?? 0;
				if (!replyBinary('docx', size, content.value.buffer)) {
					reply({ t: 'docx', data: encodeBase64(content.value), size });
				}
			} else if (msg.t === 'media') {
				// 画像・動画・音声もバイナリのまま base64 で返す（表示はモバイル側。画像は data URI、
				// 動画/音声はキャッシュファイル経由で WKWebView のネイティブ再生を使う）。
				const stat = await paradisWithHostDeadline(this.fileService.stat(uri), PARADIS_MOBILE_READ_DEADLINE_MS);
				timing?.mark('stat');
				timing?.set({ safe_source_bytes: stat.size ?? 0 });
				if ((stat.size ?? 0) > BINARY_READ_LIMIT) {
					// allow-any-unicode-next-line
					reply({ error: `ファイルが大きすぎます（${Math.round((stat.size ?? 0) / 1024 / 1024)}MB）。モバイル表示は ${BINARY_READ_LIMIT / 1024 / 1024}MB までです。` });
					return;
				}
				const content = await paradisWithCancellableHostDeadline(token => readParadisFileHead(this.fileService, uri, { length: BINARY_READ_LIMIT }, token), PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				timing?.mark('read');
				const size = stat.size ?? 0;
				if (!replyBinary('media', size, content.value.buffer)) {
					reply({ t: 'media', data: encodeBase64(content.value), size });
				}
			} else if (msg.t === 'list') {
				// 無視の印（fs.ignored.v1）は一覧と並べて調べる。遅い・失敗したときは印なしで返す（一覧を待たせない）
				const ignored = this.listIgnoredNames(msg.ws, msg.path);
				const stat = await paradisWithHostDeadline(this.fileService.resolve(uri), PARADIS_MOBILE_READ_DEADLINE_MS);
				const entries = (stat.children ?? [])
					.filter(c => !c.isSymbolicLink) // シンボリックリンク越えの読み取りを防止（設計書 §8）
					.map(c => ({ name: c.name, dir: c.isDirectory, size: c.size }))
					.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
				reply({ t: 'list', entries: paradisMarkMobileIgnoredEntries(entries, await ignored) });
			} else if (msg.t === 'read') {
				const stat = await paradisWithHostDeadline(this.fileService.stat(uri), PARADIS_MOBILE_READ_DEADLINE_MS);
				timing?.mark('stat');
				// HTML の埋め込み画像を抜く（fs.html-images.v1）。抜くために全体を読み、抜いた本文に 20 MiB の上限を掛ける。
				// ハイライト（ソースの表示）では抜かない（ソースは元のまま見せる）。
				const splitImages = msg.htmlImages === true && msg.highlight !== true && paradisIsMobileHtmlPath(msg.path)
					&& (stat.size ?? 0) <= PARADIS_MOBILE_HTML_IMAGES_SOURCE_LIMIT;
				const readLimit = splitImages ? PARADIS_MOBILE_HTML_IMAGES_SOURCE_LIMIT : FS_READ_LIMIT;
				// 画像の抜き出しも読み出しと同じ時間で打ち切る（打ち切ったら、抜き出しは手を離した区切りで止まる）
				const { whole, split } = await paradisWithCancellableHostDeadline(async token => {
					const read = await readParadisFileHead(this.fileService, uri, { length: readLimit }, token);
					timing?.mark('read');
					return {
						whole: read,
						split: splitImages && !paradisLooksBinary(read.value.buffer) ? await paradisPrepareMobileHtmlImages(read.value.toString(), token) : undefined,
					};
				}, PARADIS_MOBILE_FILE_READ_DEADLINE_MS);
				if (split !== undefined && VSBuffer.fromString(split.html).byteLength <= FS_READ_LIMIT) {
					timing?.set({ safe_source_bytes: stat.size ?? 0, safe_text_chars: split.html.length, safe_html_images: split.count });
					await replyCacheable({ t: 'read', content: split.html, truncated: false, size: stat.size ?? 0, htmlImages: { token: split.token, count: split.count } });
					return;
				}
				// 抜けない・抜いても大きいときは、今までどおり先頭の 20 MiB を送る
				const content = whole.value.byteLength > FS_READ_LIMIT ? { value: whole.value.slice(0, FS_READ_LIMIT) } : whole;
				// 先頭に NUL がある＝テキストではない（pptx・zip・画像など）。文字化けした本文を送らず、そう返す
				// （古いアプリにもそのまま文が出る。新しいアプリは表示の分岐が無い形式をそもそも読まない）
				if (paradisLooksBinary(content.value.buffer)) {
					timing?.setOutcome('error');
					// allow-any-unicode-next-line
					reply({ error: 'この形式はテキストとして表示できません。PC で開いてください。', code: 'not-text', size: stat.size ?? 0 });
					return;
				}
				const text = content.value.toString();
				timing?.mark('decode');
				timing?.set({ safe_source_bytes: stat.size ?? 0, safe_text_chars: text.length, safe_truncated: (stat.size ?? 0) > FS_READ_LIMIT });
				const body: { t: 'read' } & Record<string, unknown> = { t: 'read', content: text, truncated: (stat.size ?? 0) > FS_READ_LIMIT, size: stat.size ?? 0 };
				if (msg.highlight) {
					const highlighted = await this.highlightFile(uri, text, timing);
					timing?.set({
						safe_highlighted: highlighted !== undefined,
						...(highlighted !== undefined ? { safe_highlight_html_chars: highlighted.html.length, safe_highlight_truncated: highlighted.highlightTruncated === true } : {}),
					});
					if (highlighted) {
						Object.assign(body, highlighted);
					}
				}
				await replyCacheable(body);
			}
		} catch (err) {
			// 読み取りの打ち切り（接続先が応答しない）は code: 'no-response' を付ける
			reply(paradisMobileHostErrorReply(err));
		}
	}

	private async handleTerminalInbound(payload: VSBuffer, mobileId: string | undefined): Promise<void> {
		let msg: TermInbound;
		try {
			msg = JSON.parse(decoder.decode(payload.buffer)) as TermInbound;
		} catch {
			return;
		}
		if (!paradisIsAcceptedMobileWireVersion(msg.protocolVersion) || typeof msg.desktopEpoch !== 'string' || typeof msg.operationId !== 'string' || mobileId === undefined) {
			return;
		}
		// ack と viewport は shared process が操作台帳に通さない（結果を待つ相手がいない）ので、完了も知らせない
		const ledgerFree = msg.t === 'ack' || msg.t === 'viewport';
		const complete = async (status: ParadisMobileTerminalOperationStatus) => {
			if (!ledgerFree) {
				await this.completeTerminalOperation(mobileId, msg.operationId, status);
			}
		};
		if (msg.t === 'create') {
			// モバイルからの新規ターミナル作成。ws指定時はそのリポジトリ/worktreeをcwdにする。
			const ws = msg.ws;
			if (typeof ws !== 'string' || ws.length === 0) {
				await complete('terminal-not-found');
				return;
			}
			const root = this.resolveWsRoot(ws);
			if (root === undefined) {
				await complete('terminal-not-found');
				return;
			}
			// 作成時点でのPC側アクティブスコープ。指定wsがこれと一致（または未指定）なら
			// PCの現在の作業ワークスペース宛なので、そのままエディタタブとして見える。
			const activeStateKey = this.workspaceSwitchService.activeStateKey;
			try {
				// モバイル発の端末は常にエディタ領域に作る（PC側の手動作成分とパネルで混ざらないようにする）。
				const instance = await this.terminalService.createTerminal({ cwd: root, location: TerminalLocation.Editor });
				if (ws !== activeStateKey) {
					// PC側で非表示のワークスペース向け: 既定のタグ付け（アクティブスコープ所属）を
					// 指定wsへ付け替える。アクティブ外なので assignInstanceScope が即 park し、
					// そのワークスペースへ切り替えたときにだけ表示される。
					// エディタターミナルの park は persistentProcessId を鍵に台帳へ載せるため、
					// PTY が起動し切る前に assign すると park されずタブが現スコープに残ってしまう
					// （パネルのグループ park はIDに依存しないので従来は不要だった）。
					// あわせて createTerminal は openEditor の完了を待たないため、先に開き切ってから
					// park させる（detachInstance が先行すると、進行中の openEditor が
					// 実体のない入力を開いてしまう）。
					// PTY 起動が失敗すると processReady は解決しないため、待ち切れなくても操作は
					// 成功として返す（未完了だとモバイルが再試行して二重作成になる）。ただし
					// 黙って進むと、PTY が遅い環境で park 台帳に載らず端末が見えなくなる過去の
					// 症状が再発しても記録が残らない。
					if (await raceTimeout(instance.processReady, TERMINAL_CREATE_READY_TIMEOUT_MS) === undefined) {
						reportParadisDiagnosticError('owned', 'mobile-terminal', 'create-not-ready', new Error('PTY was not ready before parking the terminal'), {
							phase: 'create',
							duration_ms: TERMINAL_CREATE_READY_TIMEOUT_MS,
						});
					}
					await this.terminalEditorService.openEditor(instance);
					this.terminalScopeService.assignInstanceScope(instance.instanceId, ws);
				} else {
					// PCのアクティブws向け: 既定タグ付けのままアクティブに残る。
					this.terminalService.setActiveInstance(instance);
				}
				this.pushState();
				await complete('accepted');
			} catch (err) {
				this.logService.warn('[paradisMobileRelay] createTerminal failed', err);
				reportParadisDiagnosticError('owned', 'mobile-terminal', 'create-failed', err, { phase: 'create' });
				await complete('failed');
			}
			return;
		}
		// 寸法の申告が不正でも attach 自体は通す（寸法合わせが効かないだけで済ませる）。
		// ここで attach ごと失敗させると、モバイル・PCの上下限がずれた将来の版で
		// 「ターミナルが一切見えない」という壊れ方をする。単独の viewport だけは弾く。
		if (typeof msg.terminalKey !== 'string'
			|| (msg.t === 'scroll' && !(['up', 'down'].includes(msg.dir)
				&& typeof msg.lines === 'number' && Number.isSafeInteger(msg.lines)
				&& msg.lines > 0 && msg.lines <= TERM_SCROLL_MAX_LINES))
			|| (msg.t === 'viewport' && !paradisIsValidTerminalViewportMessage(msg))
			|| (msg.t === 'attach' && (typeof msg.epoch !== 'number' || !Number.isInteger(msg.epoch)))
			|| (msg.t === 'ack' && (typeof msg.epoch !== 'number' || !Number.isInteger(msg.epoch) || typeof msg.seq !== 'number' || !Number.isInteger(msg.seq)))
			|| (msg.t === 'input'
				&& typeof msg.data !== 'string'
				&& typeof msg.text !== 'string'
				&& !(typeof msg.key === 'string' && ['up', 'down', 'right', 'left'].includes(msg.key)))) {
			await complete('failed');
			return;
		}
		// park 中（他ワークスペースのターミナル）にもモバイルからattach/入力できるようにする
		const instanceId = this.terminalIdentityService.getInstanceId(msg.terminalKey);
		const instance = instanceId === undefined ? undefined : this.allInstances().find(i => i.instanceId === instanceId);
		if (!instance) {
			await complete('terminal-not-found');
			return;
		}
		const id = instance.instanceId;
		const subscriptionKey = this.termSubscriptionKey(id, mobileId);
		try {
			if (msg.t === 'attach') {
				// モバイルごとに独立した同期状態を持ち、同じ端末の購読を奪い合わない。
				let subscribers = this.terminalSubscribers.get(id);
				if (subscribers === undefined) {
					subscribers = new Set();
					this.terminalSubscribers.set(id, subscribers);
				}
				subscribers.add(mobileId);
				// スマホが見ている間は休止（G-03）させない。休止中なら、ここで起こす（同じ会話で再開する）
				paradisNoteRemoteTerminalViewing(id, true);
				// epoch付きattach（同期プロトコル対応クライアント）は世代状態を作り直す。
				this.clearTermSync(subscriptionKey);
				this.termSyncStates.delete(subscriptionKey);
				this.termSyncStates.set(subscriptionKey, {
					epoch: msg.epoch, seq: 0, inflight: [], unackedChars: 0,
					...(msg.dataEncoding === PARADIS_TERMINAL_BINARY_DATA_ENCODING ? { dataEncoding: PARADIS_TERMINAL_BINARY_DATA_ENCODING } : {}),
					suspended: false, droppedWhileSuspended: false,
					pending: [], pendingChars: 0, coalesceTimer: undefined, resizeTimer: undefined,
				});
				// 画面寸法の申告はスナップショットより先に反映する。ここで PTY を細くしておくと、
				// 直後のスナップショットが既に新しい寸法で撮られ、モバイルが一度も
				// 「PC幅のまま潰れた画面」を描かずに済む。
				const attachViewport = paradisIsValidTerminalViewportMessage(msg) ? paradisReadTerminalViewport(msg) : undefined;
				// 離れてから猶予のうちに戻ってきた（W2-19）。スマホは画面を測り直すまで寸法を付けずに attach するので、
				// ここで戻すと PC の幅へ広げた直後にまた縮むことになる。猶予中の寸法を保ったまま猶予を数え直し、
				// 測り直した寸法（viewport）が届くのを待つ（届かなければ猶予が切れた時点で戻す）。
				const keepDuringGrace = attachViewport === undefined && this.termViewportReleaseTimers.has(id);
				if (keepDuringGrace) {
					this.cancelTerminalViewportRelease(id);
				}
				const colsBefore = instance.cols;
				const rowsBefore = instance.rows;
				this.setTerminalViewport(instance, id, mobileId, attachViewport, { grace: keepDuringGrace });
				if (instance.cols !== colsBefore || instance.rows !== rowsBefore) {
					// 寸法を変えた。直後にリサイズの再同期も走るので、attach のスナップショットはそれにまとめて 1 回だけ送る
					// （以前は attach で送った直後にリサイズの分でもう 1 回送り、履歴を 200 行に縮めていた）。リサイズの
					// 通知が来なくても、ここで予約したタイマーが送る
					this.scheduleTerminalSnapshot(instance, id, mobileId, 'attach');
				} else {
					this.sendTerminalSnapshot(instance, id, mobileId, 'attach');
				}
				if (this.attachedTerminals.has(id)) {
					await complete('accepted');
					return;
				}
				const store = new DisposableStore();
				const relayConsumer = (data: string) => this.sendTermData(id, data);
				store.add(instance.onData(paradisCreateTerminalOutputConsumer(relayConsumer, undefined)!));
				store.add(toDisposable(() => this.termEscapeTails.delete(id)));
				store.add(instance.onExit(() => {
					for (const subscriber of this.terminalSubscribers.get(id) ?? []) {
						const key = this.termSubscriptionKey(id, subscriber);
						const epoch = this.termSyncStates.get(key)?.epoch;
						this.clearTermSync(key);
						this.termSyncStates.delete(key);
						this.termViewports.delete(key);
						this.termViewportRevoked.delete(key);
						this.sendTerm(id, subscriber, { t: 'exit', ...(epoch !== undefined ? { epoch } : {}) });
					}
					this.attachedTerminals.deleteAndDispose(id);
					this.terminalSubscribers.delete(id);
					paradisNoteRemoteTerminalViewing(id, false);
					// 終了しても instance が生き続ける経路がある（waitOnExit 付きの端末、
					// タスクの再実行など）。台帳から消すだけだと、その端末は細い override を
					// 抱えたまま二度と解除されないため、必ず解除してから消す。
					this.clearTerminalViewport(instance, id);
					this.updateViewportLeaseSweeper();
				}));
				this.attachedTerminals.set(id, store);
			} else if (msg.t === 'viewport') {
				// attach したまま画面寸法だけ変わった（回転・キーボード開閉・設定変更）。
				// 申告の取り下げ（ターミナルの画面を離れた）は、猶予を置いてから戻す。
				const viewport = paradisReadTerminalViewport(msg);
				this.setTerminalViewport(instance, id, mobileId, viewport, { reclaim: msg.reclaim === true, grace: viewport === undefined });
			} else if (msg.t === 'detach') {
				this.clearTermSync(subscriptionKey);
				this.termSyncStates.delete(subscriptionKey);
				const subscribers = this.terminalSubscribers.get(id);
				subscribers?.delete(mobileId);
				if (subscribers?.size === 0) {
					this.attachedTerminals.deleteAndDispose(id);
					this.terminalSubscribers.delete(id);
					paradisNoteRemoteTerminalViewing(id, false);
				}
				// 開き直したら縮めてよい（W2-19。PC で戻された印はここで外す）。
				this.termViewportRevoked.delete(subscriptionKey);
				// 見るのをやめたら PC 側の寸法へ戻す（残る購読者が居ればその寸法で決め直す）。すぐには戻さず猶予を置く。
				this.setTerminalViewport(instance, id, mobileId, undefined, { grace: true });
			} else if (msg.t === 'ack') {
				this.handleTerminalAck(instance, id, mobileId, msg);
			} else if (msg.t === 'input') {
				const metrics = paradisMobileLinkMetrics;
				const inputStartedAt = metrics.enabled ? metrics.now() : 0;
				await this.handleTerminalInput(instance, msg);
				if (metrics.enabled && inputStartedAt > 0) {
					// 受けてから PTY へ書き終えるまで
					metrics.observeSince('renderer.term.input.writeMs', inputStartedAt);
					this.linkEchoTracker.mark(String(id), metrics.now());
				}
			} else if (msg.t === 'scroll') {
				await this.handleTerminalScroll(instance, msg);
			} else if (msg.t === 'rename') {
				if (typeof msg.title !== 'string') {
					await complete('failed');
					return;
				}
				// 制御文字（改行・Bidi override等）はタブ表示のなりすまし・崩れの元になるため除去する。
				const title = msg.title.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e]/g, '').trim().slice(0, 200);
				if (title.length > 0) {
					await instance.rename(title);
					// モバイルには楽観更新が無く、この再送が届くまで古い名前が出たままになる。
					// タイトル変更イベントは見た目用の遅い経路（500ms）へ振ってあるので、
					// ユーザーが自分で押した操作についてはここで構造変化と同じ速さに戻す。
					this.pushStateSoon();
				} else {
					await complete('failed');
					return;
				}
			} else if (msg.t === 'close') {
				// モバイル側で既に破壊的操作の確認ダイアログを経ているため、PC側の
				// confirmOnKill確認（safeDisposeTerminal）は挟まず直接閉じる。挟むと、
				// PCが無人の間はモバイルから応答できない確認ダイアログで永久にハングする。
				instance.dispose(TerminalExitReason.User);
			} else if (msg.t === 'ackStatus') {
				// PCのフォーカス中自動既読（paradisAgentStatus.contribution.ts）と同じ経路。
				// shared processの_paneStatusesがクリアされ、ポーラー経由でホーム一覧の表示も
				// アイドルへ戻り、通知履歴のdismiss（dispatchAgentDismiss）も自動で走る。
				const token = this.getPaneTokenForTerminalHint(instance.instanceId);
				if (token !== undefined) {
					await this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call('acknowledgePaneStatus', [token]);
				} else {
					await complete('failed');
					return;
				}
			} else {
				await complete('failed');
				return;
			}
			await complete('accepted');
		} catch (err) {
			this.logService.warn('[paradisMobileRelay] terminal execution failed', err);
			await complete('failed');
		}
	}

	/**
	 * モバイルからのターミナル入力を端末モードに合わせて送る。
	 * - key: application cursor keys モード中は SS3（ESC O A 等）、通常は CSI（ESC [ A 等）。
	 *   モバイル側は端末モードを知らないため、モード判定はPC側で行う（vim / less 等で矢印が
	 *   効かなくなる問題の対策）
	 * - text: bracketed paste モード中は ESC[200~...ESC[201~ で包む（sendText が判定）。
	 *   複数行テキストが1行目で実行されるのを防ぐ
	 * - data: 生のまま送る（従来動作）
	 */
	private async handleTerminalInput(instance: ITerminalInstance, msg: { data?: string; key?: TermSemanticKey; text?: string; execute?: boolean }): Promise<void> {
		if (msg.key !== undefined) {
			const finalChar = { up: 'A', down: 'B', right: 'C', left: 'D' }[msg.key];
			if (finalChar !== undefined) {
				const applicationMode = instance.xterm?.raw.modes.applicationCursorKeysMode === true;
				await instance.sendText(applicationMode ? `\x1bO${finalChar}` : `\x1b[${finalChar}`, false);
				return;
			}
			// 未知のキー名（将来の拡張）は data フォールバックへ落とす（モバイルは key と
			// 等価な生シーケンスを data に常時併載する契約）。
		}
		if (msg.text !== undefined) {
			await instance.sendText(msg.text, msg.execute === true, true);
		} else if (msg.data !== undefined) {
			// 生入力を送る（改行はモバイル側が明示的に送る）。
			// /model・/effort 切替の注入時は確認ダイアログ自動確定ウォッチを張る。
			this.modelSwitchGuard.maybeArm(instance, msg.data, () => paradisVisibleTerminalText(instance));
			await instance.sendText(msg.data, false);
		}
	}

	/**
	 * あるモバイルの画面寸法の申告を差し替え、その端末のPTY寸法を決め直す。
	 *
	 * PTYの寸法は1組しか持てないので、同じ端末を複数のモバイルが見ているときは最小へ倒す
	 * （`paradisResolveTerminalViewport`）。申告が1つも無くなったら PC 側の寸法へ戻す。
	 *
	 * 寸法を渡す手段に `setFixedDimensions()` ではなく `setOverrideDimensions()` を使うのは、
	 * 前者が QuickInput で対話的に値を聞く実装で外から値を渡せないため。後者は
	 * `ITerminalInstance` の公開APIで、`forceExactSize` を立てると `cols`/`rows` の getter が
	 * レイアウト幅を無視して指定値を返し、そこから `_resize()` → PTY の TIOCSWINSZ まで流れる。
	 * パネル／エディタ領域のどちらに居ても同じ経路なので、置き場所による分岐は要らない。
	 */
	private setTerminalViewport(instance: ITerminalInstance, id: number, mobileId: string, viewport: IParadisMobileTerminalViewport | undefined, options?: { readonly reclaim?: boolean; readonly grace?: boolean }): void {
		const subscriptionKey = this.termSubscriptionKey(id, mobileId);
		if (options?.reclaim === true) {
			this.termViewportRevoked.delete(subscriptionKey);
		}
		// 購読していないモバイルの申告は保持しない（誰にも読まれないまま台帳に残るのを防ぐ）。
		// PC で戻された購読の申告も使わない（W2-19。旧アプリは戻されたことを知らずに申告し続ける）。
		if (viewport === undefined || this.terminalSubscribers.get(id)?.has(mobileId) !== true || this.termViewportRevoked.has(subscriptionKey)) {
			this.termViewports.delete(subscriptionKey);
		} else {
			// 同じ値の再申告（リースの更新）でも時刻だけは必ず進める。
			this.termViewports.set(subscriptionKey, { instanceId: id, viewport, renewedAt: Date.now() });
		}
		this.updateViewportLeaseSweeper();
		this.applyTerminalViewport(instance, id, options?.grace === true);
	}

	/**
	 * いま購読中のモバイル全員の申告からPTY寸法を決め、instanceへ反映する。
	 * `grace` のときは、申告が無くなっても {@link TERM_VIEWPORT_RELEASE_GRACE_MS} の間は今の寸法を保つ。
	 */
	private applyTerminalViewport(instance: ITerminalInstance, id: number, grace = false): void {
		const subscribers = this.terminalSubscribers.get(id) ?? [];
		const resolved = paradisResolveTerminalViewport(
			[...subscribers].map(subscriber => this.termViewports.get(this.termSubscriptionKey(id, subscriber))?.viewport),
		);
		if (resolved === undefined) {
			if (grace && this.termOverriddenInstanceIds.has(id)) {
				if (!this.termViewportReleaseTimers.has(id) && !this._store.isDisposed) {
					this.termViewportReleaseTimers.set(id, setTimeout(() => {
						this.termViewportReleaseTimers.delete(id);
						const current = this.allInstances().find(candidate => candidate.instanceId === id);
						if (current !== undefined) {
							this.applyTerminalViewport(current, id);
						} else {
							this.forgetTerminalViewport(id);
						}
					}, TERM_VIEWPORT_RELEASE_GRACE_MS));
				}
				return;
			}
			this.clearTerminalViewport(instance, id);
			return;
		}
		this.cancelTerminalViewportRelease(id);
		// 拡張機能のPseudoterminalは自分で寸法を配信する（ProcessPropertyType.OverrideDimensions が
		// 同じ口を使う）。奪うと拡張側の表示が壊れるため触らない。
		if (instance.shellLaunchConfig.customPtyImplementation !== undefined) {
			return;
		}
		// PC側でその端末に「固定寸法」（Set Fixed Dimensions）を設定してある場合、cols/rows の
		// getter が _fixedCols/_fixedRows を先に返すため、この申告は無言で無視される。
		// PC側の明示設定を尊重する側なので、これは意図した挙動。
		// rows に 0 を渡すと `ITerminalInstance` の rows getter が override を無視して
		// レイアウト由来の行数へフォールバックする（terminalInstance.ts の `_dimensionsOverride.rows`
		// 判定が falsy を通す）。「桁だけ合わせる」設定はこの性質を使い、PC側のターミナルが
		// 表示領域より縦に長くなって下が切れるのを避ける。
		const dimensions = { cols: resolved.cols, rows: resolved.rows ?? 0 };
		this.termOverriddenInstanceIds.add(id);
		// リースの更新は同じ寸法で届く。値が変わっていなければ触らない（同値でも
		// setOverrideDimensions は PTY への IPC まで走るため、20秒ごとに端末数ぶん積み上がる）。
		const applied = this.termAppliedDimensions.get(id);
		if (applied?.cols === dimensions.cols && applied.rows === dimensions.rows) {
			return;
		}
		this.termAppliedDimensions.set(id, dimensions);
		instance.setOverrideDimensions({ ...dimensions, forceExactSize: true }, true);
		paradisMobileTerminalViewportStatus.set(id, resolved);
	}

	/** 自分が掛けた寸法の上書きだけを解除する（拡張機能が握っている override は触らない）。 */
	private clearTerminalViewport(instance: ITerminalInstance, id: number): void {
		this.cancelTerminalViewportRelease(id);
		if (this.termOverriddenInstanceIds.delete(id)) {
			this.restoreInstanceDimensions(instance);
		}
		paradisMobileTerminalViewportStatus.set(id, undefined);
	}

	private cancelTerminalViewportRelease(id: number): void {
		const timer = this.termViewportReleaseTimers.get(id);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.termViewportReleaseTimers.delete(id);
		}
	}

	/** 端末自体が消えたときに、寸法の上書きの追跡をすべて終える。 */
	private forgetTerminalViewport(id: number): void {
		this.cancelTerminalViewportRelease(id);
		this.termOverriddenInstanceIds.delete(id);
		this.termAppliedDimensions.delete(id);
		paradisMobileTerminalViewportStatus.set(id, undefined);
	}

	/**
	 * PC の画面の［PC の幅に戻す］（W2-19）。今そのターミナルを縮めているスマホの購読に「PC で戻された」
	 * 印を付けて申告を捨て、すぐに PC の寸法へ戻し、スマホへ `viewport-revoked` を送る。印はスマホが
	 * ターミナルを開き直す（detach）か［再び合わせる］（reclaim）まで残る。
	 */
	takeBackTerminalViewport(id: number): void {
		const instance = this.allInstances().find(candidate => candidate.instanceId === id);
		const revokedMobiles: string[] = [];
		for (const mobileId of this.terminalSubscribers.get(id) ?? []) {
			const key = this.termSubscriptionKey(id, mobileId);
			if (this.termViewports.delete(key)) {
				this.termViewportRevoked.add(key);
				revokedMobiles.push(mobileId);
			}
		}
		this.updateViewportLeaseSweeper();
		if (instance !== undefined) {
			this.clearTerminalViewport(instance, id);
		} else {
			this.forgetTerminalViewport(id);
		}
		// 知らせるのは受け取れるアプリだけ（旧アプリも知らない t は捨てるが、送らずに済むなら送らない）。
		for (const mobileId of revokedMobiles) {
			void this.requestHandlerServices?.getMobileCapabilities(mobileId).then(capabilities => {
				if (paradisHasMobileCapability(capabilities, ParadisMobileCapability.TermViewportTakeback) && this.terminalSubscribers.get(id)?.has(mobileId)) {
					this.sendTerm(id, mobileId, { t: 'viewport-revoked' });
				}
			}, () => { /* 相手の機能が分からなければ送らない */ });
		}
		this.logService.info(`[paradisMobileRelay] terminal ${id} taken back to PC dimensions (${revokedMobiles.length} phone(s) revoked)`);
	}

	/**
	 * 申告のリースを掃く周期タイマーを、申告の有無に合わせて開始／停止する。
	 * 申告が1つも無い間はタイマーを回さない（常時起動のプロセスなので、無駄な起床を作らない）。
	 */
	private updateViewportLeaseSweeper(): void {
		// dispose 済みに cancelAndSet すると BugIndicatingError を投げる（IntervalTimer の仕様）。
		// dispose 後に in-flight のterminalメッセージが着地する経路があるため、ここで止める。
		if (this._store.isDisposed) {
			return;
		}
		const shouldRun = this.termViewports.size > 0;
		if (shouldRun === this.viewportLeaseSweeperRunning) {
			return;
		}
		this.viewportLeaseSweeperRunning = shouldRun;
		if (shouldRun) {
			this.viewportLeaseSweeper.cancelAndSet(() => this.sweepExpiredViewports(), TERM_VIEWPORT_SWEEP_MS);
		} else {
			this.viewportLeaseSweeper.cancel();
		}
	}

	/**
	 * 更新が途絶えた申告を捨て、その端末の寸法を決め直す。
	 *
	 * これが「PCのターミナルが細いまま戻らない」に対する最後の砦。モバイルの
	 * オフライン検知は half-open ソケットで働かないことがあるため、そちらには依存しない。
	 */
	private sweepExpiredViewports(): void {
		const deadline = Date.now() - TERM_VIEWPORT_LEASE_MS;
		const staleInstanceIds = new Set<number>();
		for (const [key, entry] of [...this.termViewports]) {
			if (entry.renewedAt > deadline) {
				continue;
			}
			this.termViewports.delete(key);
			staleInstanceIds.add(entry.instanceId);
		}
		if (staleInstanceIds.size === 0) {
			this.updateViewportLeaseSweeper();
			return;
		}
		this.logService.info(`[paradisMobileRelay] terminal viewport lease expired for ${staleInstanceIds.size} terminal(s); restoring PC dimensions`);
		const byId = new Map(this.allInstances().map(instance => [instance.instanceId, instance]));
		for (const instanceId of staleInstanceIds) {
			const instance = byId.get(instanceId);
			if (instance !== undefined) {
				this.applyTerminalViewport(instance, instanceId);
			} else {
				// 端末自体が消えている。台帳だけ落として override の追跡も終わらせる。
				this.forgetTerminalViewport(instanceId);
			}
		}
		this.updateViewportLeaseSweeper();
	}

	/**
	 * 端末をPC側のレイアウト由来の寸法へ戻す。
	 *
	 * 2段階で解除する。`setOverrideDimensions(undefined)` は「forceExactSize の override が
	 * 掛かっていて、かつ実寸を一度も持っていない端末（`_cols`/`_rows` が 0）」のとき、直前の
	 * override の値を実寸として焼き付ける（terminalInstance.ts の分岐）。そのまま解除すると、
	 * 一度も表示されていない端末にスマホの桁数と `rows: 0` が焼き付き、自己修復しない。
	 * forceExactSize を外した無害な override を一度挟むと、この分岐を踏まずに済む。
	 */
	private restoreInstanceDimensions(instance: ITerminalInstance): void {
		// 適用済みの記録も必ず落とす。残すと、次に同じ寸法を申告されたときに
		// 「変わっていない」と判定して二度と適用しなくなる。
		this.termAppliedDimensions.delete(instance.instanceId);
		instance.setOverrideDimensions({ cols: instance.maxCols, rows: instance.maxRows }, false);
		instance.setOverrideDimensions(undefined, true);
	}

	/**
	 * 全ターミナルの寸法上書きを解除する。切断・dispose の経路から必ず通す。
	 * detach が届かないまま切れた場合（アプリの強制終了・圏外・バックグラウンド落ち）に
	 * PC のターミナルが細いまま取り残されるのを防ぐ、最後の砦。
	 */
	clearAllTerminalViewports(): void {
		// PC で戻された印（W2-19）はここでは外さない。スマホが 1 台減っただけのときにも呼ばれ、
		// 残ったスマホの購読の印まで消すと、戻したターミナルがまた縮む。印は購読が消えたとき
		// （detach・exit・detachAll）だけ外す。
		this.termViewports.clear();
		for (const timer of this.termViewportReleaseTimers.values()) {
			clearTimeout(timer);
		}
		this.termViewportReleaseTimers.clear();
		this.updateViewportLeaseSweeper();
		if (this.termOverriddenInstanceIds.size === 0) {
			return;
		}
		const overridden = [...this.termOverriddenInstanceIds];
		this.termOverriddenInstanceIds.clear();
		const byId = new Map(this.allInstances().map(instance => [instance.instanceId, instance]));
		for (const id of overridden) {
			const instance = byId.get(id);
			if (instance !== undefined) {
				this.restoreInstanceDimensions(instance);
			}
			paradisMobileTerminalViewportStatus.set(id, undefined);
		}
	}

	/**
	 * モバイルのスワイプによるスクロール。
	 *
	 * 代替スクリーン（TUI）にはスクロールバックが無いので、端末を巻き戻すのではなく
	 * アプリへ「上/下」を伝える必要がある。
	 *
	 * アプリが実際にSGRマウスホイール（DECSET 1006）で待ち受けているときだけ、実物のホイール
	 * イベント（`CSI < 64/65 ; col ; row M`）を送る。矢印キーで代用しないのは、Claude Code
	 * 実機で確認済みの実測（node-pty + 生バイト注入、SGRマウストラッキング有効時に上矢印×5を
	 * 送ってもPTY出力が1バイトも変化しなかった）のとおり、マウストラッキング中のTUIは矢印キー
	 * でのスクロールを実装していないことが多いため。
	 *
	 * SGRが有効かどうかは `instance.xterm.raw.modes.mouseTrackingMode`（公開API）だけでは
	 * 判定できない。マウストラッキングそのものは有効でもSGR拡張座標（1006）は別のDECSETで、
	 * 例えば vim の `mouse=a` は、接続先の xterm.js が DA2 応答で報告するバージョン
	 * （このリポジトリが同梱する版は 276）が 277 未満だと legacy encoding のまま SGR を
	 * 使わない。ncurses系（htop等）の既定 terminfo も同様。この状態でSGRを送ると
	 * Esc+`[<64;...M` がそのまま生のキー入力として解釈され、無関係な操作（vimなら中央行
	 * ジャンプ、htopならソート切替）を引き起こす。
	 *
	 * そこで xterm.js 内部（`_core._inputHandler._mouseStateService.activeEncoding`）を覗いて
	 * 実際に 'SGR' が有効なときだけホイールを送る。公開APIではないが、upstream 自身が同じ
	 * `_core` 経由のアクセスを既存パターンとして持っている
	 * （`browser/xterm/xtermTerminal.ts:299-302` の `ITerminalWithCore`/`IXtermCore`）。
	 * `@xterm/headless` で実測して到達可能なことを確認済み（1000/1002/1003/1006を流すと
	 * `activeEncoding` は `'SGR'`、1006無しの `mouse=a` 相当だと `'DEFAULT'` のまま）。
	 * 読めない・想定と違う値のときは安全側（矢印キー）へ倒す。
	 *
	 * 座標はカーソル位置を使わない。Claude Code のカーソルは下部の入力欄にあり、そこを指すと
	 * 「入力欄の上でホイールを回した」ことになりかねないため、画面中央付近を指す固定値にする。
	 *
	 * 行数はモバイルの申告（スワイプ量から逆算した「行数」）をそのままホイール刻み数として
	 * 送らない。ホイール1刻みは多くのTUIで数行分（慣習的に3行）進むため、そのまま送ると
	 * 矢印キー経路の約3倍スクロールしてしまう（`TERM_SCROLL_LINES_PER_WHEEL_TICK` で割る）。
	 *
	 * SGRが確認できない（マウストラッキング無し、`x10` 等）ときは、`less`/`vim` など従来どおり
	 * 矢印キー変換に倣う（本家のマウスホイールも代替バッファでは同じことをしている＝xterm の
	 * MouseService が矢印キーへ変換する）。
	 */
	private async handleTerminalScroll(instance: ITerminalInstance, msg: { dir: 'up' | 'down'; lines: number }): Promise<void> {
		const lines = Math.min(msg.lines, TERM_SCROLL_MAX_LINES);
		const xterm = instance.xterm;
		if (xterm !== undefined && paradisIsSgrMouseEncodingActive(xterm.raw)) {
			const buttonCode = msg.dir === 'up' ? 64 : 65;
			const row = Math.max(1, Math.floor(xterm.raw.rows / 2));
			const wheelTicks = Math.max(1, Math.ceil(lines / TERM_SCROLL_LINES_PER_WHEEL_TICK));
			const sequence = `\x1b[<${buttonCode};1;${row}M`;
			await instance.sendText(sequence.repeat(wheelTicks), false);
			return;
		}
		const finalChar = msg.dir === 'up' ? 'A' : 'B';
		const applicationMode = xterm?.raw.modes.applicationCursorKeysMode === true;
		const sequence = applicationMode ? `\x1bO${finalChar}` : `\x1b[${finalChar}`;
		await instance.sendText(sequence.repeat(lines), false);
	}

	/** まとめ送りタイマーと保留バッファのみ破棄する（snapshot送信時用。resizeTimerは別ライフサイクル）。 */
	private clearTermCoalesce(sync: TermSyncState): void {
		if (sync.coalesceTimer !== undefined) {
			clearTimeout(sync.coalesceTimer);
			sync.coalesceTimer = undefined;
		}
		sync.pending = [];
		sync.pendingChars = 0;
	}

	/**
	 * 同期プロトコル状態のタイマー・保留バッファを全て破棄する（map のエントリ自体は
	 * 消さない。detach/exit 側で必要に応じて delete する）。
	 */
	private termSubscriptionKey(id: number, mobileId: string): string {
		return `${mobileId}\0${id}`;
	}


	private clearTermSync(key: string): void {
		const sync = this.termSyncStates.get(key);
		if (!sync) {
			return;
		}
		this.clearTermCoalesce(sync);
		if (sync.resizeTimer !== undefined) {
			clearTimeout(sync.resizeTimer);
			sync.resizeTimer = undefined;
		}
	}

	/**
	 * pty出力1チャンクの転送。同期プロトコル有効時はまとめ送り＋フロー制御を通す。
	 * suspend中は破棄し（ptyは止めない）、ACKが追いついた時点のスナップショットで追いつく。
	 */
	private sendTermData(id: number, data: string): void {
		const metrics = paradisMobileLinkMetrics;
		if (metrics.enabled) {
			// PTY へ書いてから、そのターミナルの最初の出力（エコー）が xterm を通って出てくるまで
			const echo = this.linkEchoTracker.take(String(id), metrics.now());
			if (echo !== undefined) {
				metrics.observe('renderer.term.echo.ptyMs', echo);
			}
		}
		// PC の xterm はこのチャンクを読み終えてから onData を出すので、ここで追う末尾は
		// 次に撮る snapshot の時点の解析途中の状態と一致する（snapshot は書き込みのバリアを待ってから撮る）。
		const previousTail = this.termEscapeTails.get(id) ?? '';
		const tail = paradisTerminalEscapeTail(previousTail, data);
		if (tail.length > 0) {
			this.termEscapeTails.set(id, tail);
		} else if (previousTail.length > 0) {
			this.termEscapeTails.delete(id);
		}
		for (const mobileId of this.terminalSubscribers.get(id) ?? []) {
			this.queueTermData(id, mobileId, data);
		}
	}

	private queueTermData(id: number, mobileId: string, data: string): void {
		const sync = this.termSyncStates.get(this.termSubscriptionKey(id, mobileId));
		if (!sync) {
			return;
		}
		if (sync.pendingChars === 0 && paradisMobileLinkMetrics.enabled) {
			sync.coalesceStartedAt = paradisMobileLinkMetrics.now();
		}
		paradisQueueTerminalRelayOutput(
			sync,
			data,
			() => this.flushTermData(id, mobileId),
			() => { sync.coalesceTimer = setTimeout(() => this.flushTermData(id, mobileId), TERM_COALESCE_MS); },
		);
	}

	/** まとめ送りバッファを1フレームとして送信し、未ACK残量が閾値を超えたらsuspendする。 */
	private flushTermData(id: number, mobileId: string): void {
		const sync = this.termSyncStates.get(this.termSubscriptionKey(id, mobileId));
		if (!sync) {
			return;
		}
		if (sync.coalesceTimer !== undefined) {
			clearTimeout(sync.coalesceTimer);
			sync.coalesceTimer = undefined;
		}
		if (sync.pendingChars === 0 || !this.terminalSubscribers.get(id)?.has(mobileId)) {
			sync.pending = [];
			sync.pendingChars = 0;
			return;
		}
		const data = sync.pending.join('');
		sync.pending = [];
		sync.pendingChars = 0;
		const seq = ++sync.seq;
		const metrics = paradisMobileLinkMetrics;
		let sentAt: number | undefined;
		if (metrics.enabled) {
			sentAt = metrics.now();
			if (sync.coalesceStartedAt !== undefined) {
				// 最初の出力をまとめ送りバッファへ入れてから送り出すまで
				metrics.observe('renderer.term.out.coalesceMs', sentAt - sync.coalesceStartedAt);
			}
			metrics.observe('renderer.term.out.flushChars', data.length);
			metrics.observe('renderer.term.out.unackedChars', sync.unackedChars);
		}
		sync.coalesceStartedAt = undefined;
		sync.inflight.push({ seq, chars: data.length, ...(sentAt !== undefined ? { sentAt } : {}) });
		sync.unackedChars += data.length;
		this.sendTerm(id, mobileId, { t: 'data', data, epoch: sync.epoch, seq });
		if (sync.unackedChars > TERM_HIGH_WATERMARK_CHARS) {
			sync.suspended = true;
			metrics.count('renderer.term.out.suspended');
		}
	}

	/** モバイルからのACK。未ACK残量を減らし、suspend中でLOWまで追いついたらsnapshotで再同期する。 */
	private handleTerminalAck(instance: ITerminalInstance, id: number, mobileId: string, msg: { epoch: number; seq: number }): void {
		const sync = this.termSyncStates.get(this.termSubscriptionKey(id, mobileId));
		if (!sync || sync.epoch !== msg.epoch) {
			return; // 旧世代のACKは無視（再attach直後の混在で正常に起きる）
		}
		const metrics = paradisMobileLinkMetrics;
		const ackedAt = metrics.enabled ? metrics.now() : 0;
		while (sync.inflight.length > 0 && sync.inflight[0].seq <= msg.seq) {
			const sentAt = sync.inflight[0].sentAt;
			if (sentAt !== undefined) {
				// 送り出してから、その分の ack が戻るまで（往復 ＋ アプリが ack を返すまでの遅れ）
				metrics.observe('renderer.term.ack.delayMs', ackedAt - sentAt);
			}
			sync.unackedChars -= sync.inflight[0].chars;
			sync.inflight.shift();
		}
		if (sync.suspended && sync.unackedChars <= TERM_LOW_WATERMARK_CHARS) {
			sync.suspended = false;
			if (sync.droppedWhileSuspended) {
				sync.droppedWhileSuspended = false;
				// 破棄していた間の出力はもう送れないので、最新画面のスナップショットで追いつく
				// （moshの「中間状態スキップ」に相当。スクロールバックの完全性より最新画面を優先）。
				this.sendTerminalSnapshot(instance, id, mobileId, 'flow');
			}
		}
	}

	/**
	 * attach中ターミナルのリサイズ後の再同期をスケジュールする（ドラッグ中の連射を
	 * デバウンスし、寸法確定後にスナップショット1回へ収斂させる）。
	 */
	private scheduleResizeResync(instance: ITerminalInstance): void {
		const id = instance.instanceId;
		for (const mobileId of this.terminalSubscribers.get(id) ?? []) {
			this.scheduleTerminalSnapshot(instance, id, mobileId, 'resize');
		}
	}

	/**
	 * スナップショットを {@link TERM_RESIZE_SNAPSHOT_DELAY_MS} 後に送る（予約済みなら数え直す）。attach の予約は
	 * 後から来たリサイズの予約に上書きされても `attach` のまま送る（計測の理由を取り違えない）。
	 */
	private scheduleTerminalSnapshot(instance: ITerminalInstance, id: number, mobileId: string, reason: TermSnapshotReason): void {
		const sync = this.termSyncStates.get(this.termSubscriptionKey(id, mobileId));
		if (!sync) {
			return;
		}
		const scheduledReason = sync.resizeTimer !== undefined && sync.resizeReason === 'attach' ? 'attach' : reason;
		if (sync.resizeTimer !== undefined) {
			clearTimeout(sync.resizeTimer);
		}
		sync.resizeReason = scheduledReason;
		sync.resizeTimer = setTimeout(() => {
			sync.resizeTimer = undefined;
			sync.resizeReason = undefined;
			if (this.terminalSubscribers.get(id)?.has(mobileId)) {
				this.sendTerminalSnapshot(instance, id, mobileId, scheduledReason);
			}
		}, TERM_RESIZE_SNAPSHOT_DELAY_MS);
	}

	/**
	 * attach したモバイルへ、現在の端末画面をVTスナップショットとして送る。
	 * serialize addon が使えない場合はプレーンテキスト末尾へフォールバックする（従来動作）。
	 * 同期プロトコル有効時は epoch/seq と適用すべき cols/rows・unicode幅版を同梱し、
	 * モバイルが「reset→resize→write」を原子的に適用できるようにする。
	 */
	private sendTerminalSnapshot(instance: ITerminalInstance, id: number, mobileId: string, reason: TermSnapshotReason): void {
		const subscriptionKey = this.termSubscriptionKey(id, mobileId);
		const expectedSync = this.termSyncStates.get(subscriptionKey);
		if (expectedSync === undefined) {
			return;
		}
		// モバイルはスナップショットを受けるたびに端末をリセットして書き戻すので、**ここに載せなかった履歴は
		// モバイル側から失われる**。どの理由でも同じ行数を載せる（大きすぎるときだけ行数を減らして撮り直す）
		this.serializeTerminalSnapshot(instance, TERM_SNAPSHOT_SCROLLBACK_ROWS).then(async full => {
			const snapshot = full !== undefined && full.length > TERM_SNAPSHOT_MAX_CHARS
				? await this.serializeTerminalSnapshot(instance, TERM_SNAPSHOT_FALLBACK_SCROLLBACK_ROWS)
				: full;
			// serialize解決を待つ間に detach された場合は送らない。
			if (!this.terminalSubscribers.get(id)?.has(mobileId)) {
				return;
			}
			let data = snapshot;
			if (data === undefined) {
				const contents = instance.xterm?.getContentsAsText();
				if (!contents) {
					return;
				}
				const tail = contents.length > TERM_SCROLLBACK_LIMIT ? contents.slice(-TERM_SCROLLBACK_LIMIT) : contents;
				data = tail.endsWith('\n') ? tail : tail + '\r\n';
			}
			const sync = this.termSyncStates.get(subscriptionKey);
			if (sync !== expectedSync) {
				return;
			}
			// snapshotはバッファ全体を置き換えるため、まとめ送り待ちの生データは破棄してよい
			// （serialize前の書き込みバリアでPC側xtermに反映済み＝snapshotに含まれている。
			// 送るだけ帯域の無駄になる）。resizeTimer はここでは触らない（serialize待ちの間に
			// 発生した新しいリサイズの再同期予約を消してしまうため）。
			this.clearTermCoalesce(sync);
			// 直前のチャンクが制御シーケンスの途中で終わっていたら、その断片を次のチャンクの前に付ける
			// （モバイルの xterm は snapshot で reset するので、続きだけが文字として出てしまう）。
			// まとめ送りの保留の先頭に置くだけで、送るのは次の出力と一緒（出力が来なければ送らない）。
			const carry = this.termEscapeTails.get(id);
			if (carry !== undefined) {
				sync.pending.push(carry);
				sync.pendingChars += carry.length;
			}
			// スナップショットは未ACKの文字数に数えない（設計書 4 章の着手順 13）。数えると 1000 行で水位を超え、
			// 送った直後に必ず suspend して、追いつきの再スナップショットを呼んでいた。seq は消費して境目を保つ
			// （後続の出力はこの seq より後。ACK は seq の順に inflight を外す）
			const seq = ++sync.seq;
			sync.inflight.push({ seq, chars: 0 });
			const dims = instance.cols > 0 && instance.rows > 0 ? { cols: instance.cols, rows: instance.rows } : {};
			const unicode = instance.xterm?.raw.unicode.activeVersion;
			this.recordSnapshotMetric(reason, data.length);
			this.sendTerm(id, mobileId, { t: 'data', data, snapshot: true, epoch: sync.epoch, seq, ...dims, ...(unicode ? { unicode } : {}) });
		}).catch(err => this.logService.warn('[paradisMobileRelay] scrollback sync failed', err));
	}

	/**
	 * PC側xtermの現画面をVTシーケンスへシリアライズする。代替バッファ（TUIの全画面）・
	 * カーソル位置・色・モードを復元できる。serialize addon は端末ごとに一度だけ load する。
	 */
	private async serializeTerminalSnapshot(instance: ITerminalInstance, scrollback: number = TERM_SNAPSHOT_SCROLLBACK_ROWS): Promise<string | undefined> {
		const xterm = instance.xterm;
		if (!xterm) {
			return undefined;
		}
		const raw = xterm.raw;
		let addon = this.serializeAddons.get(raw);
		if (!addon) {
			const Ctor = await this.xtermAddonImporter.importAddon('serialize');
			const loaded = new Ctor();
			raw.loadAddon(loaded);
			addon = loaded;
			this.serializeAddons.set(raw, loaded);
		}
		// 書き込みキューのバリア: onData で届いたがPC側xtermがまだパースしていない出力を
		// 反映しきってからシリアライズする。これが無いと「直前の1チャンクがsnapshotにも
		// 後続ストリームにも含まれない」欠落窓ができる（snapshot送信時にまとめ送り待ちの
		// 生データを破棄する前提条件でもある）。
		// 端末dispose等でコールバックが発火しない場合に備え、上限付きで待つ
		// （タイムアウト時は現時点のバッファでシリアライズする＝従来動作相当）。
		await Promise.race([
			new Promise<void>(resolve => raw.write('', () => resolve())),
			timeout(1000),
		]);
		// 通常バッファのスクロールバックは行数で抑える（代替バッファ=TUIは常に全体が含まれる）。
		// 代替画面の本文にカーソルの色が持ち越されないよう直す（paradisTerminalSnapshotPen.ts）。
		return paradisResetPenAtAltBuffer(addon.serialize({ scrollback }));
	}

	private sendTerm(id: number, mobileId: string, msg: TermOutbound): void {
		const terminalKey = this.terminalIdentityService.getTerminalKey(id);
		if (terminalKey === undefined) {
			return;
		}
		const binaryPayload = msg.t === 'data'
			? paradisEncodeNegotiatedBinaryTerminalData(
				this.termSyncStates.get(this.termSubscriptionKey(id, mobileId))?.dataEncoding,
				{
					terminalKey, epoch: msg.epoch, seq: msg.seq,
					...(msg.snapshot === true ? { snapshot: true } : {}),
					...(msg.cols !== undefined ? { cols: msg.cols } : {}),
					...(msg.rows !== undefined ? { rows: msg.rows } : {}),
					...(msg.unicode !== undefined ? { unicode: msg.unicode } : {}),
				},
				msg.data,
			)
			: undefined;
		const payload = binaryPayload ?? encoder.encode(JSON.stringify({ ...msg, terminalKey }));
		this.sendFrame({ ch: Channels.Terminal, ws: undefined, seq: 0, payload: VSBuffer.wrap(payload), mobileId });
	}
}

/**
 * git remote のURLをブラウザで開けるWeb URLへ変換する。
 * 例: git@github.com:owner/repo.git → https://github.com/owner/repo
 */
function remoteToWebUrl(remote: string): string | undefined {
	if (!remote) {
		return undefined;
	}
	let url = remote;
	const scpMatch = url.match(/^(?:ssh:\/\/)?git@(?<host>[^:/]+)[:/](?<repoPath>.+)$/);
	if (scpMatch?.groups) {
		url = `https://${scpMatch.groups.host}/${scpMatch.groups.repoPath}`;
	}
	if (!/^https?:\/\//.test(url)) {
		return undefined;
	}
	// リモートURLに認証情報が埋まっていることがある（x-access-token:<token>@github.com 等）。
	// トークンをモバイルへ送らない・ブラウザURLに露出させないため必ず除去する。
	try {
		const parsed = new URL(url);
		parsed.username = '';
		parsed.password = '';
		url = parsed.toString();
	} catch {
		return undefined;
	}
	return url.replace(/\/$/, '').replace(/\.git$/, '');
}
