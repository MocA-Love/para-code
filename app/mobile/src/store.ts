// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * モバイルアプリの状態ストア（UI非依存の中核）。RelayClient/PairingClient を束ね、
 * PCから届く state スナップショットと接続状態を保持する。Zustand から購読する。
 *
 * 永続化（identity/credentials）は KeyStore インターフェースで注入する
 * （本番は expo-secure-store、テストはメモリ実装）。
 */

import { BROWSER_JPEG_BINARY_ENCODING, FS_BINARY_RESPONSE_ENCODING, FS_BINARY_UPLOAD_ENCODING, JSON_GZIP_RESPONSE_ENCODING, TERMINAL_BINARY_DATA_ENCODING, type Frame, type Identity, type NotifyPayload, decodeBinaryBrowserJpegFrame, decodeBinaryFsResponse, decodeBinaryTerminalData, decodeGzipJsonResponse, decodeUtf8, decodeNotify, decodeNotifyControl, decodeNotifyDismissLog, decodeNotifyVisibility, deriveNotifyKey, encodeBinaryFsUpload, encodeNotifyDismiss, encodeNotifyDismissSync, encodeNotifyVisibility, generateIdentity, isBinaryBrowserJpegFrame, isGzipJsonResponse, openNotify, paradisIsRexMessageType, paradisIsRexPaneKey, paradisParseRexServerMessage, randomToken, sealNotify, toBase64, toBase64Url } from '@para/protocol';
import { AGENT_LIVE_APPEND_ENCODING, AGENT_LIVE_APPEND_V2_ENCODING, applyAgentLiveAppendPatch } from './agentLivePatch.js';
import { ContentHashResponseCache, type PreparedContentHashRequest } from './contentHashCache.js';
import { SpeculativeAgentAttaches } from './speculativeAgentAttaches.js';
import { FsRequestTimings } from './fsRequestTiming.js';
import { terminalViewportEquals, type TerminalViewport } from './terminalViewport.js';
import { isValidPresetDef } from './presets.js';
import { RelayClient, encodeRelayControl, type ConnectionState, type PairedCredentials, type RelayConnectionEvent, type SocketFactory } from './relayClient.js';
import { reuseWorkspaceState } from './workspaceIdentity.js';
import { EMPTY_NOTIFY_DISMISS_OUTBOX, addNotifyDismissOutbox, parseNotifyDismissOutbox, removeNotifyDismissOutbox, serializeNotifyDismissOutbox, type NotifyDismissOutboxState } from './notifyDismissOutbox.js';
import { ResumeFrameBuffer } from './resumeFrameBuffer.js';
import type { RelayWindowHost } from './relayHosts.js';
import { BACKGROUND_GRACE_CAPABILITY } from './backgroundGraceCapability.js';
import type { BrowserInput } from './browserKeys.js';
import { localizeAgentMonitors, parseAgentMonitors, type AgentMonitor } from './agentMonitors.js';
import { localizeAgentWorkflows, parseAgentWorkflows, type AgentWorkflow } from './agentWorkflows.js';
import { localizeAgentTeams, parseAgentTeams, type AgentTeam } from './agentTeams.js';
import { parseAsyncQuestions, type AsyncQuestion } from './asyncQuestions.js';
import { localizeAgentSessionStatus, parseAgentSessionStatus, type AgentSessionStatus } from './agentSessionStatus.js';
import { ShellOutputBusyError, isShellStoppable, localizeAgentShells, parseAgentShells, parseAgentShellsAccess, parseShellOutputReply, type AgentShell, type AgentShellOutput, type AgentShellsAccess } from './agentShells.js';
import { agentHasModelControl, agentHasPanel, agentInterruptsViaApi } from './agentKind.js';
import { APP_PROTOCOL_VERSION, PcCapability, evaluatePcCompat, parseCapabilities, pcHasCapability, stateRequestFields, updateTargetOf, type UpdateTarget } from './pcCompat.js';
import { parsePcDoNotDisturb, type PcDoNotDisturb } from './features/doNotDisturb/pcDoNotDisturb.js';
import { parseHumanAskSummary, type HumanAskSummary } from './features/humanAsks/humanAsks.js';
import { parseMobileBots, parseTerminalBotId, type MobileBot } from './features/bots/bots.js';
import { VoiceUsageUnsupportedError, parseVoiceUsageResult, type VoiceUsageResult } from './features/usage/voiceUsageWire.js';
import { PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT, paradisParseAgentApprovalRequest, paradisSanitizeApprovalInstruction, paradisParseApprovalSuggestionScope, type IParadisAgentApprovalRequest, type ParadisAgentApprovalSuggestionScope } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisAgentApprovalRequest.js';
import { paradisClampVoiceGainDb, paradisDecodeVoiceStreamChunk, paradisIsVoiceStreamChunk, paradisParseVoiceStreamEnd, paradisParseVoiceStreamStart } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileVoiceStream.js';
import { paradisIsMetricsPongPayload, paradisParseMetricsPong } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileLinkMetrics.js';
import { appLinkMetrics } from './linkMetricsRuntime.js';
import type { VoiceDelivery } from './voiceLifecycle.js';
import { applyBrowserCursor, EMPTY_BROWSER_CURSORS, pruneBrowserCursors, type BrowserCursors } from './browserCursors.js';
import { isRexAgentTerminal, rexAgentRendererTarget, rexAgentTerminalsFromList, sameRexAgentTerminals, type RexAgentTerminal } from './features/rex/rexAgentTerminals.js';
import { paradisParseMobileBookmarks, paradisParseMobileBrowserCursor, paradisParseMobileBrowserFocus, paradisParseMobileBrowserInputRejected, paradisParseMobileBrowserPage, type IParadisMobileBookmarks, type IParadisMobileBrowserFocus, type IParadisMobileBrowserInputRejected, type IParadisMobileBrowserPage } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileBrowserProtocol.js';

/** ワークスペースの現在ブランチに紐づくGitHub PRの状態（PC版WorkspacesビューのPRチップと同じ供給源）。 */
export interface WorkspacePrStatus {
	number: number;
	state: 'open' | 'draft' | 'merged' | 'closed';
	url: string;
}

/** スペースのメモに含まれるチェックリストの集計（open=未完了、done=完了）。 */
export interface WorkspaceNoteSummary {
	open: number;
	done: number;
}

/** リポジトリが入っている PC のプロジェクトのセクション（`state.sections.v1`。色は `#rrggbb`）。 */
export interface WorkspaceProjectSection {
	readonly id: string;
	readonly name: string;
	readonly color?: string;
}

/** ワークツリーが入っている PC のスペースのセクション（`state.sections.v1`）。 */
export interface WorkspaceSpaceSection {
	readonly id: string;
	readonly name: string;
}

/** PCから届くワークスペース状態（stateチャネルのJSON）。 */
export interface WorkspaceState {
	/** PCが話す公開ワイヤの版。アプリの版と窓が合うかは pcCompat.ts（PCと同じ判定）で決める。 */
	protocolVersion: number;
	/** PCが受け入れるいちばん古いアプリの版（W2-17。旧PCでは未配信＝版の完全一致しか受けない）。 */
	minCompatibleMobile?: number;
	/**
	 * PCが実装している機能（W2-17。旧PCでは未配信＝何も持っていない扱い）。
	 * 画面は直接読まず pcHasCapability / usePcCapability を通す。
	 */
	capabilities?: readonly string[];
	/** 新PCだけが通知する任意能力。旧PCではundefined。 */
	fsUploadEncoding?: 'fs-binary-v1';
	/** 音声通知（PCが作ったMP3のリレー配信）。旧PCではundefined。 */
	voiceClips?: 'relay-v1';
	desktopEpoch: string;
	revision: number;
	complete: boolean;
	// host: そのウィンドウが繋がっている接続先（ローカル/SSHリモート等）。「接続先セグメント」
	// (rtk/ccusage/rate limit)向け。旧PCや、まだ state を同期していないウィンドウでは未配信。
	renderers: { windowId: number; rendererGeneration: number; ready: boolean; host?: RelayWindowHost }[];
	activeWs: string | undefined;
	// parent: worktree（スペース）の親リポジトリid。ドロワーの親子グルーピング（開閉表示）に使う。
	// 旧PC（parent未配信）ではundefinedのままフラット表示にフォールバックする。
	// pr: 現在ブランチに紐づくGitHub PR（PC側がghでポーリング）。旧PCでは未配信。
	// note: スペースのメモ（PC版 Workspaces ビュー下部のメモ欄）のチェックリスト集計。
	// 本文は含まず、必要になった時点で scmNoteGet で取りに行く。旧PCでは未配信。
	// pinned: PC側でピン留めされたスペース。親リポジトリを折りたたんでもドロワーに残す。旧PCでは未配信。
	workspaces: { id: string; sourceId: string; windowId: number; name: string; color?: string; branch?: string; parent?: string; pr?: WorkspacePrStatus; note?: WorkspaceNoteSummary; pinned?: boolean; section?: WorkspaceProjectSection; spaceSection?: WorkspaceSpaceSection }[];
	// agent: そのターミナルでエージェントCLI（claude/codex）が動いた実績があるか（PC側のhook発火実績）。
	// ホーム一覧・Live Activity はこのフラグで「エージェントのターミナル」だけに絞る。
	// botId: そのペインが Bot のペインなら Bot の id（`bots.page.v1` の PC で、PC の設定で Bot がオンの間だけ）。
	terminals: { terminalKey: string; id: number; windowId: number; rendererGeneration: number; title: string; ws?: string; agent?: boolean; agentToken?: string; agentStatus?: string; cols?: number; rows?: number; botId?: string }[];
	// PC本体のバッテリー（旧PCでは未配信）。Live Activityのバッテリーピル表示に使う。levelは0〜100。
	battery?: { level: number; charging: boolean };
	// PC本体（マシン全体）のCPU/メモリ/ディスク（旧PCでは未配信）。ドロワーのPCカードに出す。
	// バッテリーと違い引き継がない。バッテリーはrendererのepochが変われば必ず再報告されるが、
	// こちらはshared process所有でrenderer epochと無関係なため、届かない＝「もうすぐ来る」ではなく
	// 「このPCはもう配信しない」を意味する。引き継ぐと何時間前の値でも「今のPC」として出てしまう。
	resources?: DesktopResources;
	// このPCの表示名（旧PCでは未配信）。複数のPCとペアリングしているときの見分けに使う。
	// PC側の設定が空ならホスト名が入る。ユーザーがアプリ側で名前を付け直していれば、そちらが優先。
	pcName?: string;
	/**
	 * この機械を見分けるハッシュ（`usage.machine-id.v1` の PC だけ）。SSH の接続先の機械は `renderers[].host.machineIdHash`。
	 * ペアリング済みの PC へ SSH でも繋いでいるとき、全 PC の合計で同じ機械を二重に数えないために使う。
	 */
	machineIdHash?: string;
	/**
	 * PC のおやすみモード（`notify.dnd-remote.v1` の PC だけ。PC のどのウィンドウもまだ報告していなければ未配信）。
	 * PC で切り替えても、スマホから切り替えても、期限が来ても、PC が送り直す。
	 */
	doNotDisturb?: PcDoNotDisturb;
	/** 要対応に出す「人が答えるもの」の台帳の件数と印（`human-ask.v1` の PC だけ。0 件のときは届かない）。 */
	humanAsks?: HumanAskSummary;
	/** Bot の一覧（`bots.page.v1` の PC で、PC の設定で Bot がオンの間だけ。並びは PC の台帳のまま）。 */
	bots?: MobileBot[];
}

/** PC が `id` を付けずに scm / fs で送ってくるメッセージ（`MobileController.onPcMessage`）。 */
export interface PcPushMessage {
	readonly t: string;
	readonly [key: string]: unknown;
}

interface RendererRequestTarget {
	readonly desktopEpoch: string;
	readonly windowId: number;
	readonly rendererGeneration: number;
}

export type MobileWarmLeaseResource = 'ccusage' | 'spaceDisk';

export interface MobileDisposable {
	dispose(): void;
}

export interface MobileWarmLeaseController {
	createWarmLease(resource: MobileWarmLeaseResource, windowId?: number): MobileDisposable;
	releaseAllWarmLeases(): void;
}

/** controller lookup は1回だけ行い、cleanupを取得時点の controller へ固定する。 */
export function acquireCapturedWarmLease(getCurrentController: () => MobileWarmLeaseController | undefined, resource: MobileWarmLeaseResource, windowId?: number): MobileDisposable {
	const captured = getCurrentController();
	return captured?.createWarmLease(resource, windowId) ?? { dispose: () => { } };
}

/** AppState の active controller と、同一PC再pairを含む交代世代を一緒に管理する。 */
export class MobileWarmLeaseControllerRegistry {
	private current: MobileWarmLeaseController | undefined;
	private currentRevision = 0;

	get revision(): number {
		return this.currentRevision;
	}

	replace(next: MobileWarmLeaseController | undefined): number {
		if (this.current === next) {
			return this.currentRevision;
		}
		try {
			this.current?.releaseAllWarmLeases();
		} catch {
			// PC switch は best-effort release の失敗後も新controllerへ進める。
		}
		this.current = next;
		return ++this.currentRevision;
	}

	acquire(resource: MobileWarmLeaseResource, windowId?: number): MobileDisposable {
		return acquireCapturedWarmLease(() => this.current, resource, windowId);
	}
}

export function shouldMaintainMobileWarmLease(
	resource: MobileWarmLeaseResource,
	state: { readonly focused: boolean; readonly appActive: boolean; readonly online: boolean; readonly volumeAxis: boolean },
): boolean {
	return state.focused && state.appActive && state.online && (resource !== 'spaceDisk' || state.volumeAxis);
}

/** screen effect がPC identityと同一PC再pair revisionのどちらの交代も同じowner handoffとして扱うkey。 */
export function mobileWarmLeaseOwnerRevision(activePcId: string | undefined, controllerRevision: number): string {
	return JSON.stringify([activePcId ?? null, controllerRevision]);
}

/** React effect の条件遷移を同期的な acquire/release へ落とす小さな lifecycle seam。 */
export class MobileWarmLeaseLifecycle implements MobileDisposable {
	private lease: MobileDisposable | undefined;
	private ownerRevision: unknown;

	update(active: boolean, acquire: () => MobileDisposable, ownerRevision?: unknown): void {
		if (active) {
			if (this.lease !== undefined && Object.is(this.ownerRevision, ownerRevision)) {
				return;
			}
			this.lease?.dispose();
			this.lease = acquire();
			this.ownerRevision = ownerRevision;
			return;
		}
		this.lease?.dispose();
		this.lease = undefined;
		this.ownerRevision = undefined;
	}

	dispose(): void {
		this.update(false, () => ({ dispose: () => { } }));
	}
}

interface MobileWarmLease {
	readonly leaseId: string;
	readonly resource: MobileWarmLeaseResource;
	readonly timer: ReturnType<typeof setInterval>;
	target: RendererRequestTarget | undefined;
	disposed: boolean;
	/**
	 * 「接続先セグメント」で選んだウィンドウに固定する（未指定時は既存どおり
	 * activeWs のウィンドウ→最初の ready ウィンドウ）。ccusage 画面が選択ホストを
	 * 切り替えたときに、温めておくキャッシュもそのホストへ追従させるために使う。
	 */
	fixedWindowId: number | undefined;
}

/** partial stateはready windowだけを置換し、pending windowの最後の表示を保持する。 */
export function mergeWorkspaceState(previous: WorkspaceState | undefined, incoming: WorkspaceState): WorkspaceState {
	if (previous === undefined || incoming.complete) {
		return incoming;
	}
	// desktopEpochが変わった = PC(shared process)が再起動した。起動直後の部分state
	// （windowがまだclaim/syncしていない）で旧表示を破壊すると、PC再起動のたびにホームの
	// ワークスペース・ターミナル・エージェントが全消えする。新epochのwindowが1つでも
	// readyになるまでは旧表示を保持し、以降は「未観測のwindow=pending」として扱う。
	if (previous.desktopEpoch !== incoming.desktopEpoch) {
		if (!incoming.renderers.some(renderer => renderer.ready)) {
			// 表示データは旧epochを保持してちらつきを防ぐが、能力bitは新PCの値を即採用する。
			// ここで旧new-PCのbitを残すと、ダウングレード直後の旧PCへ未知の音声購読を送ってしまう。
			// 版と機能の広告（W2-17）も同じ理由で新PCの値を即採用する（新PCが送らなければ消す）。
			const kept: WorkspaceState = { ...previous, voiceClips: incoming.voiceClips, protocolVersion: incoming.protocolVersion };
			delete kept.minCompatibleMobile;
			delete kept.capabilities;
			return {
				...kept,
				...(incoming.minCompatibleMobile !== undefined ? { minCompatibleMobile: incoming.minCompatibleMobile } : {}),
				...(incoming.capabilities !== undefined ? { capabilities: incoming.capabilities } : {}),
			};
		}
		const readyWindows = new Set(incoming.renderers.filter(renderer => renderer.ready).map(renderer => renderer.windowId));
		const workspaces = new Map(previous.workspaces.filter(workspace => !readyWindows.has(workspace.windowId)).map(workspace => [workspace.id, workspace]));
		for (const workspace of incoming.workspaces) {
			workspaces.set(workspace.id, workspace);
		}
		const terminals = new Map(previous.terminals.filter(terminal => !readyWindows.has(terminal.windowId)).map(terminal => [terminal.terminalKey, terminal]));
		for (const terminal of incoming.terminals) {
			terminals.set(terminal.terminalKey, terminal);
		}
		return {
			...incoming,
			workspaces: [...workspaces.values()],
			terminals: [...terminals.values()],
			// バッテリーは新epochのrendererが報告し直すまで直前の値を保持する（表示のちらつき防止）
			...(incoming.battery === undefined && previous.battery !== undefined ? { battery: previous.battery } : {}),
		};
	}
	const pendingWindows = new Set(incoming.renderers.filter(renderer => !renderer.ready).map(renderer => renderer.windowId));
	const workspaces = new Map(previous.workspaces.filter(workspace => pendingWindows.has(workspace.windowId)).map(workspace => [workspace.id, workspace]));
	for (const workspace of incoming.workspaces) {
		workspaces.set(workspace.id, workspace);
	}
	const terminals = new Map(previous.terminals.filter(terminal => pendingWindows.has(terminal.windowId)).map(terminal => [terminal.terminalKey, terminal]));
	for (const terminal of incoming.terminals) {
		terminals.set(terminal.terminalKey, terminal);
	}
	const previousActiveWorkspace = previous.activeWs === undefined
		? undefined
		: previous.workspaces.find(workspace => workspace.id === previous.activeWs);
	return {
		...incoming,
		activeWs: incoming.activeWs ?? (previousActiveWorkspace !== undefined && pendingWindows.has(previousActiveWorkspace.windowId) ? previous.activeWs : undefined),
		workspaces: [...workspaces.values()],
		terminals: [...terminals.values()],
		...(incoming.battery === undefined && previous.battery !== undefined ? { battery: previous.battery } : {}),
	};
}

/** scm noteGet / noteSet 応答（更新後の本文をそのまま返す）。 */
export interface SpaceNoteResult {
	ws: string;
	text: string;
	/** メモの版（書くたびに増える。メモが無ければ 0）。`note.cas.v1` より前の PC は送らない。 */
	updatedAt?: number;
	/** 版が合わない・切り替える行がもう無いので書かなかった。`text` / `updatedAt` は PC の最新。 */
	conflict?: boolean;
	/** 行を指す op を当てた、当てる前の本文の行（0 始まり。remove なら PC が実際に消した位置。`note.task-ops.v1`）。 */
	opLine?: number;
}
/**
 * noteSet の任意項目（`note.cas.v1` を広告する PC だけが見る。古い PC は無視して `text` で上書きする）。
 * - `op`: チェックの切り替え・1件の追加を、PC のいまの本文に当てる（読んだ後の PC の書き足しを消さない）
 * - `base`: 読んだときの版。PC の版と違えば書かずに最新を返す
 */
export interface SpaceNoteSetOptions {
	base?: number;
	// `baseText` は読んだときの本文（任意）。PC は行単位の差分で行の位置を対応づける（古い PC は読み飛ばす）
	op?: { kind: 'toggle'; line: number; lineText: string; baseText?: string } | { kind: 'append'; entry: string }
		// `remove` / `edit` は `note.task-ops.v1` を広告する PC にだけ送る（古い PC は invalid op で断る）
		| { kind: 'remove'; line: number; lineText: string; baseText?: string } | { kind: 'edit'; line: number; lineText: string; text: string; baseText?: string };
}
/** コマンドプリセットの1タスク（＝PC側で1つ作られるターミナル）。 */
export interface PresetTask {
	name?: string;
	commands: string[];
}
/**
 * PC が持つコマンドプリセット1件。中身の編集はPC側でしかできないので、ここは表示と実行に
 * 必要なものだけを持つ。`key` は出所と名前から作られる安定キーで、実行時の指定にも使う。
 */
export interface PresetDef {
	key: string;
	name: string;
	/** user = PCの設定 / workspace = リポジトリの .paracode.json。 */
	source: 'user' | 'workspace';
	/** tabs / split はターミナルが複数できる。current / smart はPCのアクティブ端末向けの指定。 */
	layout: 'tabs' | 'split' | 'current' | 'smart';
	/**
	 * PCが出した承認署名（コマンド本文と作業ディレクトリから作られる）。この端末は中身から
	 * 署名を作らない——ここに届く tasks は表示のために切り詰められており、切り詰めた形から
	 * 作った署名では「出ていない部分の書き換え」を見抜けないため。実行時にそのまま返し、
	 * PCが実行の直前に作り直して突き合わせる。
	 */
	signature: string;
	description?: string;
	/** PC側の codicon 名（スマホは対応するIoniconsへ寄せる）。 */
	icon?: string;
	/**
	 * 同じ名前のプリセットが並ぶときに、その1件を他と分けている語（対象リポジトリなど）。
	 * PCが一覧全体を見て決めるので、ここでは受け取って出すだけ（手元で名前を数えない——
	 * 一覧は件数の上限で切り詰められて届くため、数えると同名を見落とす）。
	 */
	qualifier?: string;
	/** 上限で切り詰めた表示であること（実行される内容はこれより多い）。 */
	truncated?: boolean;
	/**
	 * 実行の前に確認する段階（confirm / details / type-name）。付いているものは毎回この端末で確認させ、
	 * 実行の要求に confirmed を付ける（付けないと PC が断る）。読むときは presets.ts の presetConfirmLevel を通す。
	 */
	confirm?: string;
	tasks: PresetTask[];
}
/** scm presets 応答。truncated は件数の上限で一覧を切り詰めたこと。 */
export interface PresetListResult {
	ws: string;
	presets: PresetDef[];
	truncated?: boolean;
}
/** scm runPreset 応答（実行したプリセットの内容と、その実行で増えたターミナル）。 */
export interface PresetRunResult extends PresetDef {
	ws: string;
	/** 実行で新しくできたターミナル。PC側が拾えなかった場合は空になりうる。 */
	created?: string[];
}
/** PC が `{ error, code? }` で返した失敗（`code` は判定用。例: `no-response`・`staged-unverified`）。 */
export class PcReplyError extends Error {
	constructor(message: string, readonly code: string | undefined) {
		super(message);
		this.name = 'PcReplyError';
	}
}

/**
 * PC に届かなかった・応答が来なかった要求の失敗（切断・再接続待ち・PC 画面の入れ替わり・時間切れ）。
 * 文は従来どおりで、呼び出し側は型で「つながっていない」を見分けられる（`instanceof` か `isPcUnreachableError`）。
 */
export class PcUnreachableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PcUnreachableError';
	}
}

/** つながっていないための失敗か（{@link PcUnreachableError}）。 */
export function isPcUnreachableError(error: unknown): boolean {
	return error instanceof PcUnreachableError || (error instanceof Error && error.name === 'PcUnreachableError');
}

/** 失敗に PC が付けた `code`（無ければ undefined）。 */
export function pcReplyErrorCode(error: unknown): string | undefined {
	return error instanceof PcReplyError ? error.code : undefined;
}

/** scm status 応答。 */
export interface ScmStatusResult {
	branch: string;
	/**
	 * `oldPath` と行数（`added` / `removed` は作業ツリー側、`staged*` はインデックス側。バイナリは -1）、
	 * 未追跡のファイルの `size` / `mtime` は任意項目で、W2-14 より前の PC は送らない（差分レビューの
	 * 「確認後に変更あり」の判定に使う）。
	 */
	files: { x: string; y: string; path: string; oldPath?: string; added?: number; removed?: number; stagedAdded?: number; stagedRemoved?: number; size?: number; mtime?: number }[];
	/** パスから git の引用（`"a b.txt"` など）を外して送っている（新しい PC だけが付ける。無ければアプリが外す）。 */
	pathsUnquoted?: boolean;
}
/** scm diff 応答。 */
export interface ScmDiffResult {
	diff: string;
	/** 差分が大きすぎて先頭だけ（行の境目で切ってある）。古い PC は付けない。 */
	truncated?: boolean;
}
/** scm log 応答。 */
export interface ScmLogResult {
	/** at: committer dateのepoch ms（相対時刻はモバイル側が表示のたびに計算する）。
	 *  when: PC側で整形済みの相対時刻文字列。旧バージョンのPCはatを送らないため
	 *  フォールバック用に残っている。 */
	commits: { hash: string; when: string; subject: string; at?: number }[];
	/** skip+limitの先にまだコミットが残っているか（追加読み込みボタンの表示判定）。 */
	hasMore?: boolean;
	/** リモート(origin)から導出したWeb URL（コミットページへのリンク用）。 */
	webUrl?: string;
}
/** scm commit 応答。 */
export interface ScmCommitResult {
	output: string;
}
/** scm commitFiles 応答（1コミットの変更ファイル一覧）。 */
export interface ScmCommitFilesResult {
	files: { status: string; path: string }[];
}
/** エージェント定義のモデル選択肢（PC側 IParadisAgentModelOption と同形）。 */
export interface WorktreeAgentModel {
	id: string;
	label?: string;
	/** 選択時にコマンドへ付くフラグ（例: --model opus）。コマンドプレビューの組み立てに使う。 */
	flag: string;
	/** このモデルで選べるエフォートid。空配列=エフォート非対応。未定義=エージェント共通語彙を許可。 */
	efforts?: string[];
	/** 「既定」表示に添える、そのモデルの実際の既定エフォート。 */
	defaultEffort?: string;
	/** id が別名のとき、PCの CLI でそれが指す正式なモデルid（例: opus → claude-opus-5-5）。CLI から取れた候補にだけ付く（旧PCは未配信）。 */
	resolvedModel?: string;
}
/** エージェント定義の権限モード選択肢（PC側 IParadisAgentPermissionOption と同形）。 */
export interface WorktreeAgentPermission {
	id: string;
	label: string;
	flag: string;
	danger?: boolean;
	hint?: string;
}
/** エージェント定義（PC側 IParadisAgentCommandTemplate と同形。旧PCは id/label のみ配信）。 */
export interface WorktreeAgentDef {
	id: string;
	label: string;
	command?: string;
	/** 指示があるときだけ指示の直前に付けるフラグ（Antigravity CLI の `-i`。旧PCでは未配信）。PC側 IParadisAgentCommandTemplate.promptFlag と同じ。 */
	promptFlag?: string;
	models?: WorktreeAgentModel[];
	efforts?: { id: string; flag: string }[];
	permissions?: WorktreeAgentPermission[];
}
/** worktree（スペース）作成フォームの材料（scm worktreeForm 応答）。 */
export interface WorktreeFormResult {
	/** setupScript: リポジトリの .paracode.json 定義（旧PCは未配信）。 */
	repos: { id: string; name: string; branches: string[]; head?: string; setupScript?: string }[];
	agents: WorktreeAgentDef[];
}
/** worktree（スペース）作成の応答。warning は「作成はできたが後続処理が失敗した」場合。 */
export interface WorktreeCreateResult {
	name: string;
	branch: string;
	warning?: string;
}
/** fs list 応答。`ignored` は .gitignore で無視されている印（`fs.ignored.v1` の PC だけが付ける）。 */
export interface FsListResult {
	entries: { name: string; dir: boolean; size?: number; ignored?: boolean }[];
}
/** Markdown内のファイルリンクを、選択ワークスペース内の相対パスへ安全に解決した結果。 */
export interface FsResolveLinkResult {
	path: string;
}
/** fs read 応答。 */
export interface FsReadResult {
	content: string;
	truncated: boolean;
	size: number;
	/** highlight要求時: PCの現行テーマでトークン化されたHTML（.monaco-tokenized-source）。 */
	html?: string;
	/** highlight要求時: トークン色のカラーマップCSS。 */
	css?: string;
	/** highlight要求時: エディタ背景色/前景色。 */
	bg?: string;
	fg?: string;
	/** ハイライトがサイズ上限で先頭のみになっている。 */
	highlightTruncated?: boolean;
	/**
	 * HTML の埋め込み画像を抜いた本文のとき（fs.html-images.v1）。`content` の画像は空の仮の画像に置き換わっていて、
	 * 元の画像は `fsHtmlImage(ws, path, token, 番号)` で 1 枚ずつ取り寄せる。抜く画像が無ければ付かない。
	 */
	htmlImages?: { token: string; count: number };
}
/** fs htmlImage 応答（抜いた画像 1 枚の、元の `data:` の文字列）。 */
export interface FsHtmlImageResult {
	data: string;
}

/** fs xlsx 応答（PC側でレンダリングされたExcelの1シート分の静的HTML + シート一覧）。 */
export interface FsXlsxResult {
	html: string;
	/** ブックの全シート名（ネイティブのシートタブ表示用）。 */
	sheets?: string[];
	/** 今回レンダリングされたシートのインデックス。 */
	sheet?: number;
}
/** fs pdf 応答（PDFバイナリの base64。WKWebView のネイティブPDF表示に使う）。 */
export interface FsPdfResult {
	data: string;
	size: number;
}
/** fs docx 応答（Word文書バイナリの base64。WebView 内の docx-preview でレンダリングする）。 */
export interface FsDocxResult {
	data: string;
	size: number;
}
/** fs media 応答（画像・動画・音声バイナリの base64）。 */
export interface FsMediaResult {
	data: string;
	size: number;
}
/** fs find 応答（ファイル名検索、ルート相対パスのランク順）。 */
export interface FsFindResult {
	files: string[];
	truncated: boolean;
}
/** fs grep 応答（テキスト全文検索）。 */
export interface FsGrepResult {
	matches: { path: string; line: number; text: string }[];
	truncated: boolean;
}
/** fs upload 応答（PC側に保存された添付ファイルのフルパス）。 */
export interface FsUploadResult {
	path: string;
}

/** Agent message submission outcome. `consumed` means pasted into the TUI but not executed. */
export type AgentMessageSendResult =
	| { readonly status: 'accepted' }
	/** `code: 'unknown-command'`: エージェントがそのスラッシュコマンドを実行しなかった（`message` に理由）。 */
	| { readonly status: 'rejected'; readonly message?: string; readonly code?: string }
	| { readonly status: 'consumed'; readonly message?: string };

/** OpenCode の停止を頼んだが、PC ではもう終わっていた（PC の `PARADIS_OPENCODE_EXITED_CODE`）。 */
const AGENT_OPENCODE_EXITED_CODE = 'agent-exited';
/**
 * 送った回答のカードが残っているかを確かめる時点（送ってからの ms）。1 回目はカードが「PC は受け付けました」
 * 「PC から応答がありません」に変わるのと同じ頃、2 回目は PC が同じ回答の送り直しを受け付けるようになる頃（60 秒）の後。
 */
const ANSWERED_INTERACTION_RECHECK_MS: readonly number[] = [15_000, 70_000];
/** 送ったスラッシュコマンドをエージェントが断ったときの code（PC の `PARADIS_SLASH_COMMAND_REJECTED_CODE`）。 */
export const AGENT_SLASH_COMMAND_REJECTED_CODE = 'unknown-command';
/** モバイルから開いた Claude Code の画面が PC で開いたまま（端末を開いて Esc で閉じる）。 */
export const AGENT_PANEL_OPEN_CODE = 'panel-open';
/** Codex の入力欄に、前に断られたコマンドの文字が残っている（端末を開いて消す）。 */
export const AGENT_COMPOSER_NOT_EMPTY_CODE = 'composer-not-empty';

/** 受け付けより先に届いた遅い断りを覚えておく時間。 */
const EARLY_LATE_REJECTION_MS = 15_000;

/** 受け付けた後で断られたと分かったスラッシュコマンド。 */
export interface AgentSlashRejection {
	readonly requestId: string;
	/** 送った文（入力欄へ戻す）。 */
	readonly text: string;
	readonly message: string;
}

export function toAgentMessageSendResult(status: 'accepted' | 'rejected', consumed: boolean, message?: string, code?: string): AgentMessageSendResult {
	return status === 'accepted'
		? { status: 'accepted' }
		: consumed
			? { status: 'consumed', ...(message !== undefined ? { message } : {}) }
			: { status: 'rejected', ...(message !== undefined ? { message } : {}), ...(code !== undefined && code.length > 0 && code.length <= 64 ? { code } : {}) };
}
/** fs hl 応答（コード断片のPCテーマハイライト。失敗時は全フィールド欠落＝プレーン表示）。 */
export interface FsHighlightResult {
	/** `.monaco-tokenized-source` 形式のHTML（span.mtkN と <br/> のみ）。 */
	html?: string;
	/** `.mtkN { color: ... }` のカラーマップCSS。 */
	css?: string;
	/** エディタ背景色/前景色。 */
	bg?: string;
	fg?: string;
}
/** scm xlsxDiff 応答（PC側でレンダリングされたExcel差分の静的HTML）。 */
export interface ScmXlsxDiffResult {
	html: string;
}

/** ccusage: エージェント軸（ccusage のソース名に対応）。 */
export type UsageAgent = 'claude' | 'codex' | 'gemini' | 'other';
/** ccusage: 1日×1モデルのスライス。 */
export interface UsageModelSlice {
	model: string;
	agent: UsageAgent;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	cacheCreationTokens: number;
	cacheReadTokens: number;
	/** PC の ccusage がこのモデルの単価を知らず、金額に入っていない分がある（旧PCでは未配信）。 */
	missingPricing?: boolean;
}
export interface UsageDayData {
	/** YYYY-MM-DD。 */
	date: string;
	models: UsageModelSlice[];
}
/** ccusage: 現在アクティブな5時間ブロック。 */
export interface UsageBlockData {
	startTime: number;
	endTime: number;
	costUSD: number;
	/** 単価の分からないモデルを使っていて、金額に入っていない分がある（旧PCでは未配信）。 */
	unpriced?: boolean;
	remainingMinutes?: number;
	projectedCost?: number;
	projectedTokens?: number;
	costPerHour?: number;
	tokensPerMinute?: number;
}
export interface UsageSessionData {
	project: string;
	rawProject: string;
	lastActivity?: number;
	models: string[];
	totalTokens: number;
	totalCost: number;
	/** 単価の分からないモデルを使っていて、金額に入っていない分がある（旧PCでは未配信）。 */
	unpriced?: boolean;
}
export interface UsageProjectData {
	name: string;
	rawName: string;
	/** `unpriced` は単価の分からないモデルの分が `cost` に入っていないとき true（旧PCでは未配信）。 */
	dailyCosts: { date: string; cost: number; unpriced?: boolean }[];
}
/** ccusage usage 応答（PC側で正規化済みのダッシュボードデータ一式）。 */
export interface UsageDashboardResult {
	days: UsageDayData[];
	block?: UsageBlockData;
	sessions: UsageSessionData[];
	projects: UsageProjectData[];
	failedReports: string[];
	/** 4 つのレポートのうち最も古い取得時刻。 */
	fetchedAt: number;
	/** PC 側の集計が間に合わず、前回の値を返した（旧PCでは未配信）。 */
	stale?: boolean;
}

/** RTK: 1日分の節約量。PC側 IParadisRtkDayData と同形（出力トークン・所要時間はモバイルでは使わない）。 */
export interface RtkDayData {
	/** YYYY-MM-DD。 */
	date: string;
	commands: number;
	inputTokens: number;
	savedTokens: number;
}
/** RTK: 全期間の合計。PC側 IParadisRtkTotals と同形。 */
export interface RtkTotals {
	commands: number;
	inputTokens: number;
	savedTokens: number;
}
/** RTK: コマンド別内訳の1行。PC側 IParadisRtkCommandRow と同形。 */
export interface RtkCommandRow {
	/** 表示幅で切り詰められて末尾が "..." になっていることがある（PC側がそのまま渡す）。 */
	command: string;
	count: number;
	savedTokens: number;
	avgSavingsPct: number;
}
/** RTK: 直近に実行されたコマンドの1行。PC側 IParadisRtkHistoryEntry と同形。 */
export interface RtkHistoryEntry {
	/** rtk の表示そのまま（例: "08-15 09:10"）。年を持たないため Date へは変換しない。 */
	timestampLabel: string;
	command: string;
	/** 節約率(%)。符号は持たず大きさだけ。 */
	savingsPct: number;
	tokens: number;
}
/** rtk 応答（PC側で正規化済みの節約データ一式）。PC側 IParadisRtkDashboardData と同形。 */
export interface RtkSavingsResult {
	days: RtkDayData[];
	totals: RtkTotals;
	commands: RtkCommandRow[];
	history: RtkHistoryEntry[];
	failedReports: string[];
	fetchedAt: number;
}

/** Rate Limit(AIリミット)の1ウィンドウ(5時間/7日/モデル別)。PC側 IParadisLimitsWindow と同形。 */
export interface RateLimitWindow {
	usedPercent: number;
	/** epoch ms。 */
	resetsAt?: number;
	label?: string;
}
// PC側 ParadisLimitsAccountStatus と同形。'refreshing'（PC側のCLIが自動で更新する）と
// 'unavailable'（今は使用状況を読めないだけ。制限に達したアカウントは枠のリセットまで再取得が
// 止まる）は認証の問題ではないので、再ログインを促してはいけない。
export type RateLimitAccountStatus = 'ok' | 'refreshing' | 'relogin_required' | 'no_credentials' | 'unavailable' | 'error';
/**
 * Codex の枠のリセット（リセットクレジット）の残り。PC側 IParadisCodexMobileResetCredits と同形。
 * 旧PCでは未配信（`credits` は今回から）。PC はモバイルが使用量を要求するたびに読む。
 */
export interface RateLimitResetCredits {
	availableCount: number;
	/** 使えるリセットのうち最も早い期限（epoch ms）。 */
	nextExpiresAt?: number;
	/**
	 * 使えるリセット1件ごとの期限（期限の早い順。期限の無いものは `expiresAt` が無い）。明細の無いときは
	 * 項目ごと無い。明細は上限付きのことがあり、件数が `availableCount` より少ないことがある。
	 */
	credits?: { expiresAt?: number }[];
}
/** Claude のリミットリセットの種類。PC側 ParadisClaudeResetKind と同形（知らない値は表示で捨てる）。 */
export type ClaudeResetKind = 'fiveHour' | 'weekly' | 'fable' | 'full';
/**
 * Claude のリミットリセットの束（同じ種類・同じ期限の券）。PC側 IParadisClaudeResetGrant と同形。
 * PC が使用量の取得に合わせて 30 分に 1 回まで読む。
 */
export interface ClaudeResetGrant {
	kind: ClaudeResetKind;
	/** 残りの回数。 */
	left: number;
	/** 期限（epoch ms）。分からなければ無い。 */
	endsAt?: number;
}
/** 'unavailable' の内訳。PC側 ParadisLimitsUnavailableReason と同形。 */
export type RateLimitUnavailableReason = 'not_fetched' | 'api_key' | 'keychain_unavailable' | 'rate_limited' | 'host_not_logged_in' | 'host_fetch_failed';
/** 上限を出すサービス。PC側 ParadisLimitsProvider と同形（Antigravity CLI は `antigravity` を送る PC だけ）。 */
export type RateLimitProvider = 'claude' | 'codex' | 'antigravity';
/** Rate Limitの1アカウント。PC側 IParadisLimitsAccount と同形。 */
export interface RateLimitAccount {
	provider: RateLimitProvider;
	id: string;
	email?: string;
	active?: boolean;
	homeLabel?: string;
	slot?: number;
	status: RateLimitAccountStatus;
	unavailableReason?: RateLimitUnavailableReason;
	statusDetail?: string;
	planType?: string;
	/** Codex のアカウント ID（PC をまたいで同じアカウントを束ねる鍵。旧PCでは未配信）。 */
	accountId?: string;
	/** Claude の組織名（同じメールの個人と組織を分ける。旧PCでは未配信）。 */
	organizationName?: string;
	/** このアカウントの値を取った時刻（epoch ms。PC がアカウントごとに付ける。無い PC では応答の `fetchedAt` を使う）。 */
	fetchedAt?: number;
	fiveHour?: RateLimitWindow;
	sevenDay?: RateLimitWindow;
	scoped?: RateLimitWindow[];
	/** Codex の枠のリセットの残り（旧PCでは未配信）。 */
	resetCredits?: RateLimitResetCredits;
	/** Claude のリミットリセットの束（旧PCでは未配信。PC が読めないときは無く、読めて券が無ければ空の配列。空はそのPCの最新として採る）。 */
	claudeResetGrants?: ClaudeResetGrant[];
	/**
	 * Claude: PC がログインの更新を控えている間（'unavailable' の 'not_fetched'）に残している前の値（旧PCでは未配信）。
	 * 取れていないアカウントの `fiveHour` などは今までどおり空で届く（古いアプリが今の値と取り違えないように）。
	 */
	previousWindows?: { fiveHour?: RateLimitWindow; sevenDay?: RateLimitWindow; scoped?: RateLimitWindow[] };
	/** `previousWindows` を取った時刻（epoch ms。旧PCでは未配信）。 */
	previousFetchedAt?: number;
}
/**
 * PC の使用量のパネルで隠したアカウント（名前を出すのと、ほかの PC と束ねるための項目だけ）。
 * PC側 IParadisMobileLimitsHiddenAccount と同形。
 */
export type RateLimitHiddenAccount = Pick<RateLimitAccount, 'provider' | 'id' | 'email' | 'organizationName' | 'accountId' | 'homeLabel'>;
export interface RateLimitProviderSnapshot {
	/** PC で隠したアカウントは含まない（PC が除いて送る）。 */
	accounts: RateLimitAccount[];
	/** PC で隠したアカウント（隠したものが無い PC・旧PCでは未配信）。 */
	hiddenAccounts?: RateLimitHiddenAccount[];
	sourceError?: string;
	cswapMissing?: boolean;
	/**
	 * Claude: PC の接続先（SSH など）のウィンドウで、接続先の Claude Code がいまログインしている
	 * アカウントだけを出している（読み取り専用）。PC側 IParadisLimitsRemoteHost と同形。古い PC は付けない。
	 * このときの「ログインしていない」「取得できない」は 'unavailable' の 'host_not_logged_in' /
	 * 'host_fetch_failed' で届く（接続先では Claude を使っていないことも多いので、赤い表示にしない）。
	 */
	remoteHost?: { label?: string };
}
/** limits 応答（PC側で正規化済みのRate Limitスナップショット）。 */
export interface RateLimitsResult {
	claude: RateLimitProviderSnapshot;
	codex: RateLimitProviderSnapshot;
	/**
	 * Antigravity CLI（agy）の分。枠は `scoped`（モデルのグループごと）だけで、5時間・7日の枠は無い。
	 * agy を入れていない・サインインしていない PC と旧PCでは未配信（その PC では出さない）。
	 */
	antigravity?: RateLimitProviderSnapshot;
	fetchedAt: number;
	/** PC 側の取得が間に合わず、前回の値を返した（旧PCでは未配信）。 */
	stale?: boolean;
}

/** GitHub API利用状況の資源区分。PC側 IParadisGithubCallResource と同形。 */
export type GithubCallResource = 'core' | 'graphql';
/** worktreeに紐付かない呼び出し（Agent Sessionsウィンドウ自身のGitHub APIクライアント経由）を束ねる仮想スペースID。PC側 PARADIS_GITHUB_UNSCOPED_SPACE と同じ値。 */
export const GITHUB_UNSCOPED_SPACE = '\u0000agent-sessions';

/** レート枠を読むためのプローブを束ねる仮想スペースID。PC側 PARADIS_GITHUB_MONITOR_SPACE と同じ値。 */
export const GITHUB_MONITOR_SPACE = '\u0000rate-limit-monitor';
/** レート枠1資源分。PC側 IParadisGithubRateLimitEntry と同形。 */
export interface GithubRateLimitEntry {
	resource: string;
	limit: number;
	used: number;
	remaining: number;
	resetAt: number;
}
/** 呼び出し件数の集計。PC側 IParadisGithubCallCounts と同形。 */
export interface GithubCallCounts {
	calls: number;
	failures: number;
	rateLimited: number;
	avgDurationMs: number;
	maxDurationMs: number;
	lastRunAt?: number;
}
/** 呼び出し元ごとの集計行。PC側 IParadisGithubOperationStat と同形。 */
export interface GithubOperationStat {
	callSite: string;
	resource: GithubCallResource;
	session: GithubCallCounts;
	rolling5m: GithubCallCounts;
	rolling1h: GithubCallCounts;
	lastRunAt?: number;
	lastErrorAt?: number;
	lastErrorMessage?: string;
	topWorktreePath?: string;
}
/** スペース（worktree、またはGITHUB_UNSCOPED_SPACE）ごとの集計行。PC側 IParadisGithubSpaceStat と同形。 */
export interface GithubSpaceStat {
	space: string;
	session: GithubCallCounts;
	rolling5m: GithubCallCounts;
	rolling1h: GithubCallCounts;
	topCallSite?: string;
	coreRatio: number;
	rolling5mCoreRatio: number;
	rolling1hCoreRatio: number;
}
/** レート枠の消費(アカウント全体)。PC側 IParadisGithubConsumption と同形。 */
export interface GithubConsumption {
	resource: string;
	rolling5m?: number;
	rolling1h?: number;
	perMinute?: number;
	exhaustionEtaMs?: number;
	series: number[];
}
export interface GithubErrorEntry {
	at: number;
	callSite: string;
	message: string;
	worktreePath?: string;
}
/** github 応答（PC版のGitHub API Usageダッシュボードと同じスナップショット）。PC側 IParadisGithubMetricsSnapshot と同形。 */
export interface GithubUsageResult {
	generatedAt: number;
	sessionStartedAt: number;
	ghAvailable: boolean;
	rateLimitError?: string;
	rateLimitFetchedAt?: number;
	rateLimits: GithubRateLimitEntry[];
	consumption: GithubConsumption[];
	operations: GithubOperationStat[];
	spaces: GithubSpaceStat[];
	totals: { sessionCalls: number; sessionFailures: number; rolling5mCalls: number; rolling5mFailures: number; rolling5mRateLimited: number };
	lastErrors: GithubErrorEntry[];
	/** レート枠を読んだ GitHub のアカウント（PC をまたいで同じ枠を束ねる鍵。旧PCでは未配信）。 */
	account?: { login: string };
	/** 取得した時刻（旧PCでは未配信。無ければ `generatedAt`）。 */
	fetchedAt?: number;
	/** PC 側の取得が間に合わず、前回の値を返した（旧PCでは未配信）。 */
	stale?: boolean;
}

/**
 * PC本体（マシン全体）のリソース使用量。desktop state に常時乗って届く（旧PCでは未配信）。
 * ドロワーのPCカードがバッテリーと並べて出す。値はPC側で丸め済み（CPUは5%刻み）。
 */
export interface DesktopResources {
	/** マシン全体のCPU使用率（0〜100）。PC側でまだ算出できていない間は未配信。 */
	cpu?: number;
	/** 物理メモリの使用中（バイト）。 */
	memUsed: number;
	memTotal: number;
	/** 主ボリューム（ホームのある側）の空き（バイト）。 */
	diskFree?: number;
	diskTotal?: number;
}

/** 「システム」画面のボリューム1件。 */
export interface SystemDiskVolume {
	path: string;
	label: string;
	total: number;
	free: number;
}

/** Para Code本体・ターミナルのプロセスツリー1件分の使用量。 */
export interface SystemProcessUsage {
	cpu: number;
	/** 常駐メモリ（バイト）。 */
	memory: number;
}

export interface SystemSessionMetrics extends SystemProcessUsage {
	name: string;
	pid: number;
}

export interface SystemScopeMetrics extends SystemProcessUsage {
	stateKey: string;
	scopeName: string;
	sessions: SystemSessionMetrics[];
}

/**
 * 「システム」画面が取る詳細レポート（PC側 IParadisResourceMonitorMobileReport と一致）。
 * host はマシン全体、snapshot は Para Code 本体＋ターミナルの内訳。対象が違うので必ず両方を見る。
 */
export interface SystemResourcesResult {
	host: {
		cpu?: number;
		cores: number;
		memory: { total: number; used: number };
		disks: SystemDiskVolume[];
		collectedAt: number;
	};
	snapshot: {
		app: SystemProcessUsage & { main: SystemProcessUsage; renderer: SystemProcessUsage; other: SystemProcessUsage };
		scopes: SystemScopeMetrics[];
		totalCpu: number;
		totalMemory: number;
		hostTotalMemory: number;
		collectedAt: number;
	};
	/**
	 * 時系列の履歴（`system.history.v1` の PC に `history` を付けて頼んだときだけ）。形は `systemUsageHistory.ts` の
	 * `parseSystemUsageResponse` で読む（相手は信用しない）。
	 */
	history?: unknown;
	/** 履歴を返せなかった理由。`remote-outdated` は SSH の接続先の Para Code が古い（host の今の値だけが届く）。 */
	historyUnavailable?: 'remote-outdated' | 'failed';
	/** `history`・`historyUnavailable`・`host` がどのマシンの値か（`history.machine` を知っている PC だけ）。 */
	historyMachine?: 'local' | 'remote';
}

/** `systemResources` の任意の指定（`system.history.v1` の PC にだけ付ける）。 */
export interface SystemResourcesOptions {
	/** 送り先のウィンドウ（手元、または SSH の接続先のウィンドウ）。 */
	readonly windowId?: number;
	/** 履歴の要求（`systemUsageHistory.ts` の `historyRequestFor`）。 */
	readonly history?: { readonly machine: 'local' | 'remote'; readonly tier: 'fine' | 'coarse'; readonly since?: number; readonly instanceId?: string; readonly maxPoints?: number };
}

/**
 * スペース（リポジトリ/worktree）のディスク使用量。PC側 IParadisSpaceDiskResult と同形。
 *
 * `sysres` と違い6秒ごとには取らない。計測は1周で数十秒かかるので、PC側が1時間ごとに
 * 裏で測っておき、ここでは温まった結果を受け取るだけになる（手動更新は bypassCache）。
 */
export interface SpaceDiskWorktree {
	stateKey: string;
	name: string;
	bytes: number;
	/** 親フォルダの外に置かれている worktree。 */
	outside: boolean;
	error?: string;
	/** 上限に達して数え切れなかった（値は「少なくともこれだけ」）。 */
	truncated?: boolean;
}
export interface SpaceDiskEntry {
	stateKey: string;
	name: string;
	/** worktree を除いた本体のバイト数（親の中にある worktree はここから引かれている）。 */
	ownBytes: number;
	worktrees: SpaceDiskWorktree[];
	error?: string;
	truncated?: boolean;
}
export interface SpaceDiskResult {
	spaces: SpaceDiskEntry[];
	/** 計測が終わった時刻（epoch ms）。「〇分前に計測」の表示に使う。 */
	measuredAt: number;
	durationMs: number;
}

/** browser targets 応答。sharedToken はそのページを共有中のターミナルペインのトークン（PC側 agentBrowser のバインディング由来）。 */
export interface BrowserTargetsResult {
	targets: { targetId: string; title: string; url: string; sharedToken?: string }[];
	/** そのスペースのページだけに絞った一覧か（`browser.space.v1` の PC がスペースを知っていたとき）。 */
	scoped?: boolean;
}
/** ページの一覧を絞るスペース（`windowId` と、スペースの `sourceId`）。 */
export interface BrowserTargetsScope {
	readonly windowId: number;
	readonly ws: string;
}
/** browser の直近 screencast フレーム。 */
export interface BrowserFrame {
	/** JPEG の base64。 */
	data: string;
	w: number;
	h: number;
}

/** kind==='question' の選択肢1件。 */
export interface AgentQuestionOption {
	label: string;
	description?: string;
	/**
	 * 選択肢にフォーカスしたとき TUI が枠で囲んで描く下書き（AskUserQuestion の `preview`。Markdown の文字列。
	 * `agent.question.notes.v1` の PC だけが送る。PC 側で 4,000 文字ほどで切ってある）。
	 */
	preview?: string;
}

/** agent チャネルの正規化済みチャットメッセージ（PC側 paradisMobileAgentChat.ts と一致）。 */
export interface AgentChatMessage {
	rev: number;
	role: 'user' | 'assistant' | 'tool';
	kind: 'text' | 'thinking' | 'tool_use' | 'tool_result' | 'question' | 'peer_message';
	text: string;
	tool?: string;
	ts?: number;
	/** kind==='question': タブ見出し。 */
	header?: string;
	/** kind==='question': 選択肢（表示順 = TUIの番号キー割り当て順）。 */
	options?: AgentQuestionOption[];
	/** kind==='question': 複数選択可能な質問か（TUIではトグル選択 + Enter確定）。 */
	multiSelect?: boolean;
	/** kind==='question': false なら自分で書いて答えられない（「その他」を出さない）。要対応の台帳の質問だけが付ける。 */
	allowFreeText?: boolean;
	/** kind==='question' | 'tool_result': 対応付け用ID。同IDの tool_result が後続にあれば回答済み。 */
	toolUseId?: string;
	/** kind==='question': 同一 AskUserQuestion 呼び出しのグループキー（複数質問の集約表示用）。 */
	questionGroup?: string;
	/** kind==='question': グループ内の位置（0起点）。 */
	questionIndex?: number;
	/** kind==='question': グループの総質問数。 */
	questionCount?: number;
	/** kind==='peer_message': Claude Code Agent Teamsの送信元と要約。 */
	peerName?: string;
	peerSummary?: string;
	/** kind==='tool_result': ツールがエラーを返した（transcriptの is_error）。 */
	isError?: boolean;
	/** text がPC側で切り詰められている。requestAgentToolFullText で全文を取り寄せられる。 */
	truncated?: boolean;
	/**
	 * Para Code からの知らせ（Claude Mods で送った発言が後から届かなかった等。transcript には無い）。エージェントの
	 * 発言ではないので、小さな灰色の 1 行で出し、最後の発言にも数えない。古い PC は送らない。
	 */
	notice?: boolean;
	/**
	 * 知らせの出どころ。無ければ Para Code からの知らせ。`command` はスラッシュコマンドの出力（読み上げの文言を分ける）、
	 * `compaction` はコンテキストの圧縮の区切り、`compact-summary` は圧縮で作られた要約（本文は先頭だけ。全文は
	 * requestAgentToolFullText で取り寄せる）。古い PC は送らない。
	 */
	noticeSource?: string;
	/** `noticeSource: 'compaction' | 'compact-summary'` の中身（{@link parseAgentCompactionInfo} で確かめたもの）。 */
	compaction?: AgentCompactionInfo;
	/**
	 * Claude Code の Advisor の呼び出し（tool_use、`tool:'Advisor'`）と結果（tool_result）に PC が付ける印。
	 * 届いたまま検証せずに入るので、使うときは `parseAgentAdvisorInfo()` を通す。
	 */
	advisor?: AgentAdvisorInfo;
	/**
	 * kind==='tool_result': サブエージェントの起動・報告の結果の子の ID（PC が transcript の構造化した結果から添える）。
	 * 本文の末尾の `agentId:` が切り詰めで落ちても会話のカードを一覧の項目へ結べる。古い PC は送らない。
	 */
	agentId?: string;
	/**
	 * SubAgent 詳細の本文が PC で切り詰められている。詳細の rev は親の会話と無関係なので全文は取り寄せられず、
	 * `truncated` とは分けて持つ（本文の末尾の `agentId:` を当てにしない判定にだけ使う）。
	 */
	detailTruncated?: boolean;
	/** kind==='tool_result': 結果に含まれていた画像のメタ情報。実体は requestAgentToolImage で取り寄せる。 */
	images?: AgentChatImage[];
	/**
	 * role==='user': Codex の非同期の質問への返信の発言を PC が読んだもの（agent.async-questions.v1）。`text` は元の発言のまま。
	 * 届いたまま検証せずに入るので、使うときは `questionRepliesOf()`（asyncQuestions.ts）を通す。
	 */
	questionReplies?: readonly { readonly question: string; readonly answer: string }[];
}

/** コンテキストの圧縮の中身（PC の `IParadisAgentCompactionInfo`）。取れた項目だけ。 */
export interface AgentCompactionInfo {
	trigger?: 'manual' | 'auto';
	tokensBefore?: number;
	tokensAfter?: number;
	summaryChars?: number;
}

/** PC が送ってきた圧縮の中身を確かめる。形が違う項目は落とす（何も残らなければ undefined）。 */
export function parseAgentCompactionInfo(value: unknown): AgentCompactionInfo | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const count = (item: unknown): number | undefined => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 ? item : undefined;
	const tokensBefore = count(raw['tokensBefore']);
	const tokensAfter = count(raw['tokensAfter']);
	const summaryChars = count(raw['summaryChars']);
	const info: AgentCompactionInfo = {
		...(raw['trigger'] === 'manual' || raw['trigger'] === 'auto' ? { trigger: raw['trigger'] } : {}),
		...(tokensBefore !== undefined && tokensAfter !== undefined ? { tokensBefore, tokensAfter } : {}),
		...(summaryChars !== undefined ? { summaryChars } : {}),
	};
	return Object.keys(info).length > 0 ? info : undefined;
}

/**
 * 承認・質問以外の画面（`/config` など）が PC の Claude Code で開いている（agent.panel.v1）。`command` はモバイルから送って
 * 開いたコマンドの名前（分からなければ無い）。
 */
export interface AgentPanel {
	command?: string;
	since: number;
}

/** PC が送ってきた `panel` を確かめる。`null` は閉じた。形が違えば undefined（届かなかったものとして扱う）。 */
export function parseAgentPanel(value: unknown): AgentPanel | null | undefined {
	if (value === null) {
		return null;
	}
	if (typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw['since'] !== 'number' || !Number.isFinite(raw['since'])) {
		return undefined;
	}
	const command = typeof raw['command'] === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(raw['command']) ? raw['command'] : undefined;
	return { since: raw['since'], ...(command !== undefined ? { command } : {}) };
}

/**
 * PC の Claude Code の入力欄に書きかけている文（agent.pc-draft.v1。Claude Code 2.1.300 以降で、書きかけがある間だけ）。
 * 手元には保存しない（会話の状態と一緒にメモリにだけ持つ）。`truncated` は長すぎて先頭だけ届いた。
 */
export interface AgentPcDraft {
	text: string;
	truncated: boolean;
}

/** 書きかけの文の上限（PC と同じ）。 */
const AGENT_PC_DRAFT_MAX_CHARS = 20_000;

/** PC が送ってきた `pcDraft` を確かめる。`null` は書きかけが無い。形が違えば undefined（届かなかったものとして扱う）。 */
export function parseAgentPcDraft(value: unknown): AgentPcDraft | null | undefined {
	if (value === null) {
		return null;
	}
	if (typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw['text'] !== 'string' || raw['text'].length === 0) {
		return raw['text'] === '' ? null : undefined;
	}
	return { text: raw['text'].slice(0, AGENT_PC_DRAFT_MAX_CHARS), truncated: raw['truncated'] === true || raw['text'].length > AGENT_PC_DRAFT_MAX_CHARS };
}

/** tool_result に含まれていた画像1枚のメタ情報（実体は含まない）。 */
export interface AgentChatImage {
	/** 同一メッセージ内での並び順。rev と組で1枚を指す。 */
	index: number;
	/** 'image/png' 等。data URI の組み立てに使う。 */
	mediaType: string;
	/** デコード後のおおよそのバイト数（容量表示用）。 */
	bytes: number;
	/** PC側が大きすぎて実体を保持していない（取り寄せても返らない）。 */
	oversize?: true;
}

/** requestAgentToolImage の結果（PCが保持していた画像の実体）。 */
export interface AgentToolImage {
	mediaType: string;
	/** base64（data URI のペイロード部分そのもの）。 */
	data: string;
}

/** セッションのメタ情報（PC側 transcript から学習した最新値）。 */
export interface AgentSessionInfo {
	/** モデル名（Claude: assistant行の model、Codex: turn_context.model）。 */
	model?: string;
	/** reasoning effort（Codex: turn_context、Claude: settings.json の既定値 + /effort の実行記録）。 */
	effort?: string;
	/** 会話の指紋（W2-29）。ターミナルが閉じた後に「再開して送る」ときの宛先。 */
	resumeKey?: string;
	/**
	 * `none`: このセッションのモデルと effort はモバイルから変えられない（Codex。PC がライブ連携を
	 * やめたため。PC のターミナルの /model で変える）。無ければ従来どおり（古い PC）。
	 */
	modelControl?: 'none';
	/**
	 * SSH の接続先の会話を PC が手元へ写せていない（会話の表示が古いままのことがある）。写せるようになると消える。
	 * 古い PC は送らない。
	 */
	transcriptStale?: true;
}

/** Codexモデルが広告するreasoning effort 1件。 */
export interface AgentReasoningEffortOption {
	value: string;
	description: string;
}

/** Codex app-serverのmodel/listから正規化したモデル候補。 */
export interface AgentModelOption {
	id: string;
	model: string;
	displayName: string;
	description: string;
	efforts: AgentReasoningEffortOption[];
	defaultEffort: string;
	isDefault: boolean;
}

/** モデルカタログ取得と次ターン設定変更の状態。 */
export interface AgentModelControlState {
	status: 'idle' | 'loading' | 'ready' | 'updating' | 'error';
	requestId?: string;
	models: AgentModelOption[];
	pending?: { model: string; effort: string };
	errorCode?: string;
	errorMessage?: string;
}

/**
 * PC側で正規化し、モバイル側でも再検証したコマンド候補。並びは実際に効く順で、同じ名前が 2 件あれば先の方が動く
 * （`agent.commands.v2`。古い PC は同じ名前を 1 件にして送る）。
 */
export interface AgentCommandOption {
	name: string;
	insertText: string;
	description: string;
	argumentHint?: string;
	kind: 'command' | 'skill' | 'prompt';
	/** `plugin` と `mcp` は `agent.commands.v2` の PC だけが送る。 */
	source: 'built-in' | 'user' | 'project' | 'plugin' | 'mcp';
	/** `source: 'plugin'` のとき、足したプラグインの名前。 */
	plugin?: string;
}

/** コマンドカタログの取得状態と直近の検証済み候補。 */
export interface AgentCommandCatalogState {
	status: 'loading' | 'ready' | 'error';
	requestId?: string;
	commands: AgentCommandOption[];
	errorMessage?: string;
}

/** `format: 2`（`agent.commands.v2`）の一覧の上限と名前の形。 */
const AGENT_COMMANDS_V2_MAX = 500;
const AGENT_COMMAND_NAME_V2 = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const AGENT_COMMAND_SOURCES_V2: readonly string[] = ['built-in', 'user', 'project', 'plugin', 'mcp'];

/**
 * PC が送ってきたコマンド候補を検証する。`format: 2` は同じ名前の重なり（先の方が動く）と出どころ plugin / mcp を含む。
 * 形の合わない候補が 1 件でもあれば一覧ごと捨てる（PC の不具合を一覧の欠けとして隠さない）。
 */
export function parseAgentCommandOptions(value: unknown, format?: unknown): AgentCommandOption[] {
	if (format === 2) {
		return parseAgentCommandOptionsV2(value);
	}
	if (!Array.isArray(value) || value.length === 0 || value.length > 200) {
		return [];
	}
	const commands: AgentCommandOption[] = [];
	const names = new Set<string>();
	for (const candidate of value) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
			return [];
		}
		const raw = candidate as Record<string, unknown>;
		if (typeof raw['name'] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(raw['name'])
			|| raw['insertText'] !== `/${raw['name']}` || typeof raw['description'] !== 'string' || raw['description'].length > 240
			|| (raw['argumentHint'] !== undefined && (typeof raw['argumentHint'] !== 'string' || raw['argumentHint'].length > 120))
			|| (raw['kind'] !== 'command' && raw['kind'] !== 'skill' && raw['kind'] !== 'prompt')
			|| (raw['source'] !== 'built-in' && raw['source'] !== 'user' && raw['source'] !== 'project')) {
			return [];
		}
		const key = raw['name'].toLocaleLowerCase();
		if (names.has(key)) {
			return [];
		}
		names.add(key);
		commands.push({
			name: raw['name'], insertText: raw['insertText'], description: raw['description'],
			...(typeof raw['argumentHint'] === 'string' ? { argumentHint: raw['argumentHint'] } : {}),
			kind: raw['kind'], source: raw['source'],
		});
	}
	return commands;
}

function parseAgentCommandOptionsV2(value: unknown): AgentCommandOption[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > AGENT_COMMANDS_V2_MAX) {
		return [];
	}
	const commands: AgentCommandOption[] = [];
	for (const candidate of value) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
			return [];
		}
		const raw = candidate as Record<string, unknown>;
		const name = raw['name'];
		const description = raw['description'];
		const argumentHint = raw['argumentHint'];
		const kind = raw['kind'];
		const source = raw['source'];
		const plugin = raw['plugin'];
		if (typeof name !== 'string' || !AGENT_COMMAND_NAME_V2.test(name) || raw['insertText'] !== `/${name}`
			|| typeof description !== 'string' || description.length > 240
			|| (argumentHint !== undefined && (typeof argumentHint !== 'string' || argumentHint.length > 120))
			|| (kind !== 'command' && kind !== 'skill' && kind !== 'prompt')
			|| typeof source !== 'string' || !AGENT_COMMAND_SOURCES_V2.includes(source)
			|| (plugin !== undefined && (typeof plugin !== 'string' || plugin.length === 0 || plugin.length > 100))) {
			return [];
		}
		commands.push({
			name, insertText: `/${name}`, description,
			...(typeof argumentHint === 'string' ? { argumentHint } : {}),
			kind, source: source as AgentCommandOption['source'],
			...(typeof plugin === 'string' ? { plugin } : {}),
		});
	}
	return commands;
}

/**
 * チャットメッセージに載ってくる画像メタを正規化する。ここだけ構造が深く、値をそのまま
 * `mediaType.replace(...)` のように使うため、壊れた形で行のレンダリングごと落ちないようにする。
 */
function parseAgentChatImages(value: unknown): AgentChatImage[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const images: AgentChatImage[] = [];
	for (const candidate of value.slice(0, 100)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
			continue;
		}
		const raw = candidate as Record<string, unknown>;
		const index = raw['index'];
		const mediaType = raw['mediaType'];
		const bytes = raw['bytes'];
		if (typeof index !== 'number' || !Number.isInteger(index) || index < 0
			|| typeof mediaType !== 'string' || !/^image\/[a-zA-Z0-9.+-]{1,60}$/.test(mediaType)
			|| typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
			continue;
		}
		images.push({ index, mediaType, bytes, ...(raw['oversize'] === true ? { oversize: true as const } : {}) });
	}
	return images.length > 0 ? images : undefined;
}

/** relay境界で受けたチャットメッセージ配列の、検証が必要な部分だけを差し替える。 */
/**
 * 届いた発言が描画で使う形をしているか（rev・text・role・kind）。型注釈は relay の境界では信用しない。
 * text の無い発言が 1 件でも店に入ると、会話の画面が描画の途中で落ちる。
 */
function isAgentChatMessageShape(value: unknown): value is AgentChatMessage {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return false;
	}
	const raw = value as Record<string, unknown>;
	return typeof raw['rev'] === 'number' && Number.isSafeInteger(raw['rev']) && typeof raw['text'] === 'string'
		&& typeof raw['role'] === 'string' && typeof raw['kind'] === 'string';
}

function normalizeAgentChatMessages(value: AgentChatMessage[] | undefined): AgentChatMessage[] {
	return (Array.isArray(value) ? value : []).filter(isAgentChatMessageShape).map(message => {
		let normalized = message;
		if (normalized?.compaction !== undefined) {
			const compaction = parseAgentCompactionInfo(normalized.compaction);
			normalized = compaction !== undefined ? { ...normalized, compaction } : (({ compaction: _compaction, ...rest }) => rest)(normalized);
		}
		if (normalized?.images === undefined) {
			return normalized;
		}
		const images = parseAgentChatImages(normalized.images);
		return images !== undefined ? { ...normalized, images } : (({ images: _images, ...rest }) => rest)(normalized);
	});
}

/** relay境界では型注釈を信用せず、UIへ渡す動的カタログを上限つきで正規化する。 */
function parseAgentModelOptions(value: unknown): AgentModelOption[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const models: AgentModelOption[] = [];
	for (const candidate of value.slice(0, 128)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
			continue;
		}
		const raw = candidate as Record<string, unknown>;
		if (typeof raw['id'] !== 'string' || typeof raw['model'] !== 'string' || typeof raw['displayName'] !== 'string'
			|| typeof raw['defaultEffort'] !== 'string' || !Array.isArray(raw['efforts'])) {
			continue;
		}
		const efforts: AgentReasoningEffortOption[] = [];
		for (const candidateEffort of raw['efforts'].slice(0, 16)) {
			if (candidateEffort !== null && typeof candidateEffort === 'object' && !Array.isArray(candidateEffort)) {
				const effort = candidateEffort as Record<string, unknown>;
				if (typeof effort['value'] === 'string' && typeof effort['description'] === 'string') {
					efforts.push({ value: effort['value'].slice(0, 100), description: effort['description'].slice(0, 500) });
				}
			}
		}
		if (efforts.length === 0) {
			continue;
		}
		const id = raw['id'].slice(0, 500);
		const model = raw['model'].slice(0, 500);
		if (models.some(existing => existing.id === id || existing.model === model)) {
			continue;
		}
		models.push({
			id,
			model,
			displayName: raw['displayName'].slice(0, 200),
			description: typeof raw['description'] === 'string' ? raw['description'].slice(0, 1_000) : '',
			efforts,
			defaultEffort: raw['defaultEffort'].slice(0, 100),
			isDefault: raw['isDefault'] === true,
		});
	}
	return models;
}

/** transcript確定前の一時的な実行状況（PC側の最新値で置換され、履歴には残らない）。 */
export interface AgentLiveState {
	phase: 'thinking' | 'tool' | 'message' | 'permission';
	source: 'hook' | 'transcript' | 'codex-daemon' | 'pty';
	startedAt: number;
	updatedAt: number;
	tool?: string;
	detail?: string;
	text?: string;
	/** `text` の前に PC が落とした字数（agent.live-append.v2 の窓の始まり。0 のときは無い）。 */
	textOffset?: number;
	final?: boolean;
	elapsedSeconds?: number;
	tokenCount?: number;
}

export type AgentActivityStatus = 'running' | 'idle' | 'completed' | 'failed' | 'interrupted' | 'unknown';
/**
 * `toolUseIds` はこの子を起動・再開した呼び出しの toolUseId（先頭が起動）。会話のサブエージェントのカードが
 * これで項目を引く。古い PC は送らない。
 */
export interface AgentActivityAgent { id: string; label: string; role: 'subagent' | 'teammate'; provider?: 'claude' | 'codex'; detail?: string; parentId?: string; depth?: number; status: AgentActivityStatus; startedAt: number; updatedAt: number; toolUseIds?: string[] }
export interface AgentActivityTask { id: string; label: string; detail?: string; assignee?: string; agentId?: string; status: AgentActivityStatus; startedAt: number; updatedAt: number }
export interface AgentActivityCompaction { id: string; trigger?: string; status: 'running' | 'completed'; startedAt: number; updatedAt: number }
/** Advisor の呼び出し・結果の印（PC の IParadisAgentAdvisorInfo）。 */
export interface AgentAdvisorInfo {
	/** 例 `claude-opus-4-7`。 */
	model?: string;
	/** 結果の種別。`redacted` は暗号化されて読めない返答、`text` は平文（旧世代）、`error` は失敗。 */
	outcome?: 'redacted' | 'text' | 'error';
	/** 失敗の `error_code`（言い換えずに出す）。 */
	errorCode?: string;
}
/** Advisor への相談 1 回（サブエージェントの画面の「アドバイザー」）。 */
export interface AgentActivityAdvisor {
	id: string;
	model?: string;
	status: 'running' | 'completed' | 'failed' | 'interrupted';
	outcome?: 'redacted' | 'text' | 'error';
	errorCode?: string;
	/** サブエージェントの中で呼んだときの、その子の ID。 */
	ownerId?: string;
	startedAt: number;
	updatedAt: number;
}
export interface AgentActivityState {
	agents: AgentActivityAgent[];
	tasks: AgentActivityTask[];
	compactions: AgentActivityCompaction[];
	/** Advisor への相談（新しい順。古い PC は送らない）。 */
	advisors?: AgentActivityAdvisor[];
	startedAt: number;
	updatedAt: number;
}
export interface AgentActivityDetailMessage {
	role: 'user' | 'assistant' | 'tool';
	kind: 'text' | 'thinking' | 'tool';
	text: string;
	/** kind==='tool': 呼び出しか結果か（親画面と同じタイムラインを組むために使う）。 */
	toolKind?: 'tool_use' | 'tool_result';
	tool?: string;
	toolUseId?: string;
	ts?: number;
	isError?: boolean;
	/** text が PC で切り詰められている（本文の末尾の `agentId:` を当てにしない）。 */
	truncated?: boolean;
	/** {@link AgentChatMessage.agentId} */
	agentId?: string;
	/** {@link AgentChatMessage.advisor} */
	advisor?: AgentAdvisorInfo;
}

const ADVISOR_ID_PATTERN = /^[A-Za-z0-9._:@-]{1,200}$/;

/** Advisor の印を、届いた値を信用せずに読む（形が違えば undefined）。 */
export function parseAgentAdvisorInfo(value: unknown): AgentAdvisorInfo | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	return {
		...(typeof raw['model'] === 'string' && ADVISOR_ID_PATTERN.test(raw['model']) ? { model: raw['model'] } : {}),
		...(raw['outcome'] === 'redacted' || raw['outcome'] === 'text' || raw['outcome'] === 'error' ? { outcome: raw['outcome'] } : {}),
		...(typeof raw['errorCode'] === 'string' && ADVISOR_ID_PATTERN.test(raw['errorCode']) ? { errorCode: raw['errorCode'] } : {}),
	};
}

/** 一覧の Advisor への相談を、届いた値を信用せずに読む（平文の返答は一覧には載らない。詳細で取り寄せる）。 */
export function parseAgentActivityAdvisors(value: unknown): AgentActivityAdvisor[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const advisors: AgentActivityAdvisor[] = [];
	for (const candidate of value.slice(0, 50)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { continue; }
		const item = candidate as Record<string, unknown>;
		const status = item['status'];
		if (typeof item['id'] !== 'string' || !ADVISOR_ID_PATTERN.test(item['id']) || typeof item['startedAt'] !== 'number' || typeof item['updatedAt'] !== 'number'
			|| (status !== 'running' && status !== 'completed' && status !== 'failed' && status !== 'interrupted')) {
			continue;
		}
		advisors.push({
			id: item['id'], status, startedAt: item['startedAt'], updatedAt: item['updatedAt'], ...parseAgentAdvisorInfo(item),
			...(typeof item['ownerId'] === 'string' && item['ownerId'].length <= 500 ? { ownerId: item['ownerId'] } : {}),
		});
	}
	return advisors.length > 0 ? advisors : undefined;
}

function parseAgentActivityState(value: unknown): AgentActivityState | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) { return undefined; }
	const raw = value as Record<string, unknown>;
	if (!Array.isArray(raw['agents']) || !Array.isArray(raw['tasks']) || !Array.isArray(raw['compactions']) || typeof raw['startedAt'] !== 'number' || typeof raw['updatedAt'] !== 'number') { return undefined; }
	const statuses = new Set<AgentActivityStatus>(['running', 'idle', 'completed', 'failed', 'interrupted', 'unknown']);
	const agents: AgentActivityAgent[] = [];
	for (const candidate of raw['agents'].slice(0, 100)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { continue; }
		const item = candidate as Record<string, unknown>;
		if (typeof item['id'] === 'string' && typeof item['label'] === 'string' && (item['role'] === 'subagent' || item['role'] === 'teammate') && statuses.has(item['status'] as AgentActivityStatus) && typeof item['startedAt'] === 'number' && typeof item['updatedAt'] === 'number') {
			const parentId = typeof item['parentId'] === 'string' && item['parentId'] !== item['id'] ? item['parentId'].slice(0, 500) : undefined;
			const depth = typeof item['depth'] === 'number' && Number.isFinite(item['depth']) ? Math.min(5, Math.max(1, Math.trunc(item['depth']))) : undefined;
			const toolUseIds = Array.isArray(item['toolUseIds']) ? item['toolUseIds'].filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 20).map(id => id.slice(0, 200)) : [];
			agents.push({ id: item['id'].slice(0, 500), label: item['label'].slice(0, 1_000), role: item['role'], ...(item['provider'] === 'claude' || item['provider'] === 'codex' ? { provider: item['provider'] } : {}), ...(typeof item['detail'] === 'string' ? { detail: item['detail'].slice(0, 4_000) } : {}), ...(parentId !== undefined ? { parentId } : {}), ...(depth !== undefined ? { depth } : {}), status: item['status'] as AgentActivityStatus, startedAt: item['startedAt'], updatedAt: item['updatedAt'], ...(toolUseIds.length > 0 ? { toolUseIds } : {}) });
		}
	}
	const tasks: AgentActivityTask[] = [];
	for (const candidate of raw['tasks'].slice(0, 100)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { continue; }
		const item = candidate as Record<string, unknown>;
		if (typeof item['id'] === 'string' && typeof item['label'] === 'string' && statuses.has(item['status'] as AgentActivityStatus) && typeof item['startedAt'] === 'number' && typeof item['updatedAt'] === 'number') {
			tasks.push({ id: item['id'].slice(0, 500), label: item['label'].slice(0, 1_000), ...(typeof item['detail'] === 'string' ? { detail: item['detail'].slice(0, 2_000) } : {}), ...(typeof item['assignee'] === 'string' ? { assignee: item['assignee'].slice(0, 500) } : {}), ...(typeof item['agentId'] === 'string' ? { agentId: item['agentId'].slice(0, 500) } : {}), status: item['status'] as AgentActivityStatus, startedAt: item['startedAt'], updatedAt: item['updatedAt'] });
		}
	}
	const compactions: AgentActivityCompaction[] = [];
	for (const candidate of raw['compactions'].slice(0, 5)) {
		if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { continue; }
		const item = candidate as Record<string, unknown>;
		if (typeof item['id'] === 'string' && (item['status'] === 'running' || item['status'] === 'completed') && typeof item['startedAt'] === 'number' && typeof item['updatedAt'] === 'number') {
			compactions.push({ id: item['id'].slice(0, 500), ...(typeof item['trigger'] === 'string' ? { trigger: item['trigger'].slice(0, 100) } : {}), status: item['status'], startedAt: item['startedAt'], updatedAt: item['updatedAt'] });
		}
	}
	const advisors = parseAgentActivityAdvisors(raw['advisors']);
	return { agents, tasks, compactions, ...(advisors !== undefined ? { advisors } : {}), startedAt: raw['startedAt'], updatedAt: raw['updatedAt'] };
}

function isNonNegativeSafeInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** ターミナル1つ分のエージェントチャット状態。 */
export interface AgentChatState {
	/** 'claude' | 'codex'。 */
	agent: string;
	/** PC側tailerのepoch（再接続時の差分同期に使う）。 */
	epoch: string;
	/** 受信済み最終rev。 */
	rev: number;
	messages: AgentChatMessage[];
	/** 古い履歴が省略されている。 */
	truncated: boolean;
	/** PC側にセッションが見つからなかった（エージェント未起動等）。 */
	none?: boolean;
	/** `none` の理由。`ambiguous` は、同じフォルダで会話が 2 つ以上動いていて、どれがこのターミナルの会話か決められない。 */
	unavailable?: 'ambiguous';
	/** セッションのメタ情報（model / effort）。 */
	info?: AgentSessionInfo;
	/** 生成中本文・実行中ツール等の一時状態。 */
	live?: AgentLiveState;
	/** live差分を厳密に適用するためのPC側改訂番号。 */
	liveRevision?: number;
	/** SubAgent、タスク、圧縮のプロバイダー非依存な最新状態。 */
	activity?: AgentActivityState;
	/** Claude Code の Monitor の一覧（PC が `monitors` を送るときだけ。古い PC では無い）。 */
	monitors?: AgentMonitor[];
	/** Claude Code のバックグラウンドのシェルの一覧（PC が `shells` を送るときだけ。agent.shells.v1）。 */
	shells?: AgentShell[];
	/** シェルの出力と停止をこの構成で使えるか（`shellsAccess`）。 */
	shellsAccess?: AgentShellsAccess;
	/** Claude Code の Workflow の実行（PC が `workflows` を送るときだけ。agent.workflows.v1）。 */
	workflows?: AgentWorkflow[];
	/** Claude Code のエージェントチーム（PC が `teams` を送るときだけ。agent.teams.v1）。 */
	teams?: AgentTeam[];
	/** 会話のキャッシュの hit / miss と残り時間の期限、コンテキストの使用率（PC が送るときだけ。agent.session-status.v1）。 */
	sessionStatus?: AgentSessionStatus;
	/** Codex の非同期の質問のうち、まだ答えていないもの（PC が送るときだけ。agent.async-questions.v1）。 */
	asyncQuestions?: AsyncQuestion[];
	/** Codex app-server由来の動的モデルカタログと設定更新状態。 */
	modelControl?: AgentModelControlState;
	/** PC側でプロバイダーとcwdを検証して構築したスラッシュコマンド一覧。 */
	commandCatalog?: AgentCommandCatalogState;
	/**
	 * 受け付けた後で PC が「そのコマンドは無い」と知らせてきたスラッシュコマンド（`late: true` の断り）。入力欄が
	 * 理由を出して文を戻したら {@link MobileController.clearAgentSlashRejection} で消す。
	 */
	slashRejection?: AgentSlashRejection;
	/** PC で開いている画面（agent.panel.v1。開いている間だけ）。入力欄の上に帯を出し、閉じるまで送信を止める。 */
	panel?: AgentPanel;
	/** PC の入力欄の書きかけ（agent.pc-draft.v1。ある間だけ）。入力欄の上に帯で見せる。保存しない。 */
	pcDraft?: AgentPcDraft;
	/** PC側がsession検証付きAgent Actionを受け付ける。 */
	capabilities?: { agentActions: true; claudeSettings?: true };
	interaction?: AgentInteraction;
	/**
	 * PC からこの会話の snapshot / delta / none を最後に受け取った時刻。つながり直した後に、切れる前の古い状態で判断しない
	 * ために使う（預かった送信の宛先の確かめ。W2-29 のシミュレータ確認の NG-2）。
	 */
	syncedAt?: number;
	/**
	 * 直近の差分で 500 件からはみ出して切った発言（切る前の結合結果の古い側）。さかのぼって読んだ古い発言へ繰り入れるために
	 * 1 回だけ渡す（受け取る側は、前の状態と同じものなら使わない）。次の差分で置き換わる。
	 */
	trimmedByDelta?: { readonly epoch: string; readonly messages: readonly AgentChatMessage[] };
	/**
	 * 再取得を要求した直後で、表示中の内容がPC側の現状と一致している保証がない。
	 * カードは描いたまま操作だけを止めるための印で、PCからの応答（snapshot/delta/none）で落ちる。
	 */
	stale?: true;
}

export interface AgentInteraction {
	kind: 'question' | 'approval';
	id: string;
	/**
	 * kind==='question': この質問に答える経路。`mod` なら PC の Claude Code の mod が値で受け取れる（メモと「質問に答えずに話す」が
	 * 使える）。`keys` は TUI へのキー注入だけ。古い PC は付けない。
	 */
	answerVia?: 'mod' | 'keys';
	title?: string;
	detail?: string;
	choices?: AgentApprovalChoice[];
	/** hook の「今後は確認しない」の候補を短くしたもの（表示の補助。W2-21）。 */
	suggestions?: string[];
	/**
	 * kind==='approval'（`agent.approval.detail.v1`。古い PC は付けない）: 操作の中身（ツールごとに分けたもの・サブエージェント）と、
	 * 「以後は確認しない」で足されるものの残り方。`answerVia: 'mod'` なら拒否に指示を添えられる。
	 */
	request?: IParadisAgentApprovalRequest;
	suggestionScope?: ParadisAgentApprovalSuggestionScope;
	/** kind==='approval': `pc` なら PC の端末の確認の画面でしか許可できない（PC は拒否だけを選択肢に載せる。古い PC は付けない）。 */
	answerOn?: 'pc';
	/** kind==='approval': 読むだけの呼び出し（古い PC は付けない）。 */
	readOnly?: true;
	/** kind==='approval': 答えを待つのが終わった（Antigravity CLI の許可の待ちの上限を過ぎた。`choices` は空で、端末で答える。古い PC は付けない）。 */
	expired?: true;
}

export interface AgentApprovalChoice {
	id: string;
	label: string;
	tone: 'approve' | 'neutral' | 'deny';
}

/**
 * 1 問ぶんの回答。`notes`（メモ）と `kind: 'notes'`（選ばずにメモだけ）は、preview のある質問で、PC の mod が待っているとき
 * （`answerVia: 'mod'`）だけ送る。
 */
export type AgentQuestionAnswer =
	| { kind: 'option'; index: number; notes?: string }
	| { kind: 'multi'; indices: number[]; notes?: string }
	| { kind: 'text'; optionCount: number; text: string; notes?: string }
	| { kind: 'notes'; notes: string };

/**
 * 「人間の対応が必要」なエージェント状態か（赤表示・応答待ちバッジの判定）。
 * permission = ツール実行の許可待ち、question = 選択式質問（AskUserQuestion）への回答待ち。
 */
export function isAgentWaiting(status: string | undefined): boolean {
	return status === 'permission' || status === 'question';
}

function parseAgentInteraction(value: unknown): AgentInteraction | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) { return undefined; }
	const raw = value as Record<string, unknown>;
	if ((raw['kind'] !== 'question' && raw['kind'] !== 'approval') || typeof raw['id'] !== 'string' || raw['id'].length === 0 || raw['id'].length > 500) {
		return undefined;
	}
	if (raw['kind'] === 'question') {
		const answerVia = raw['answerVia'] === 'mod' || raw['answerVia'] === 'keys' ? raw['answerVia'] : undefined;
		return { kind: 'question', id: raw['id'], ...(answerVia !== undefined ? { answerVia } : {}) };
	}
	const title = typeof raw['title'] === 'string' && raw['title'].length <= 200 ? raw['title'] : undefined;
	const detail = typeof raw['detail'] === 'string' && raw['detail'].length <= 6_000 ? raw['detail'] : undefined;
	let choices: AgentApprovalChoice[] | undefined;
	if (Array.isArray(raw['choices']) && raw['choices'].length <= 12) {
		const parsed: AgentApprovalChoice[] = [];
		for (const candidate of raw['choices']) {
			if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { parsed.length = 0; break; }
			const choice = candidate as Record<string, unknown>;
			if (typeof choice['id'] !== 'string' || !/^[A-Za-z0-9._:-]{1,100}$/.test(choice['id'])
				|| typeof choice['label'] !== 'string' || choice['label'].length === 0 || choice['label'].length > 200
				|| (choice['tone'] !== 'approve' && choice['tone'] !== 'neutral' && choice['tone'] !== 'deny')
				|| parsed.some(value => value.id === choice['id'])) {
				parsed.length = 0;
				break;
			}
			parsed.push({ id: choice['id'], label: choice['label'], tone: choice['tone'] });
		}
		choices = parsed;
	}
	const suggestions = Array.isArray(raw['suggestions'])
		? raw['suggestions'].filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 200).slice(0, 5)
		: undefined;
	const request = paradisParseAgentApprovalRequest(raw['request']);
	const suggestionScope = paradisParseApprovalSuggestionScope(raw['suggestionScope']);
	return {
		kind: 'approval', id: raw['id'], ...(title !== undefined ? { title } : {}), ...(detail !== undefined ? { detail } : {}), ...(choices !== undefined ? { choices } : {}),
		...(suggestions !== undefined && suggestions.length > 0 ? { suggestions } : {}),
		...(request !== undefined ? { request } : {}),
		...(suggestionScope !== undefined ? { suggestionScope } : {}),
		...(raw['answerVia'] === 'mod' ? { answerVia: 'mod' as const } : {}),
		...(raw['answerOn'] === 'pc' ? { answerOn: 'pc' as const } : {}),
		...(raw['readOnly'] === true ? { readOnly: true as const } : {}),
		...(raw['expired'] === true ? { expired: true as const } : {}),
	};
}

/**
 * ピン留めの識別キー。instanceIdはPC再起動・ウィンドウreloadで再採番される揮発値のため、
 * エージェント確定済みのターミナルは比較的安定なagentTokenを優先して使う。
 */
export function pinKeyForTerminal(terminal: { terminalKey: string }): string {
	return terminal.terminalKey;
}

/**
 * 同期プロトコル（epoch/seq）のターミナルストリームイベント。
 * snapshot はバッファ全体の置き換え（適用すべき cols/rows・unicode幅版を伴う）、
 * data は追記、exit は端末終了。
 */
export interface TermStreamEvent {
	kind: 'snapshot' | 'data' | 'exit';
	data?: string;
	cols?: number;
	rows?: number;
	unicode?: string;
}

/** attach中ターミナル1つ分の同期ストリーム状態。 */
interface TermStreamState {
	/** attach時に採番した世代番号。これと一致しない受信フレームは捨てる。 */
	epoch: number;
	/** 受信済み最終seq。snapshot受信前は undefined（ライブ出力はsnapshotに含まれるので捨てる）。 */
	lastSeq: number | undefined;
	/** 前回ACKからの受信文字数。 */
	unackedChars: number;
	listeners: Set<(ev: TermStreamEvent) => void>;
	/** タブ再訪時の即時再描画用（snapshot起点のイベント列）。 */
	cache: { events: TermStreamEvent[]; chars: number } | undefined;
	/** 最後にattachしたPC側配送先。Renderer reload/PTY再採番を検出する。 */
	rendererTarget: string | undefined;
}

/** 秘密情報の永続化。 */
export interface KeyStore {
	getItem(key: string): Promise<string | null>;
	setItem(key: string, value: string): Promise<void>;
	deleteItem(key: string): Promise<void>;
}

/** 暗号化済みoutbox blobの永続ストア。実装はアプリsandbox内ファイル。 */
export interface TerminalOperationOutboxStore {
	loadCandidates(): Promise<readonly string[]>;
	save(encrypted: string): Promise<void>;
	clear(): Promise<void>;
}

interface PersistedTerminalOperation {
	readonly operationId: string;
	readonly operationRun: number;
	readonly operationSeq: number;
	readonly payload: string;
	readonly state: 'pending' | 'unknown';
}

const MAX_TERMINAL_OPERATION_OUTBOX = 256;
/** 矢印キーの生のシーケンス（PC がキーの名前を読めないときの予備。端末のモードに合わせるのは PC 側）。 */
const ARROW_KEY_SEQUENCES = { up: '\u001b[A', down: '\u001b[B', right: '\u001b[C', left: '\u001b[D' } as const;

export interface StoreState {
	connection: ConnectionState;
	pcOnline: boolean;
	/**
	 * リレーがこの端末の資格を拒んだ（PCでペアリングを解除された、PCがリレーへ登録し直した等）。
	 * 待っても直らないので、画面は「再ペアリングが必要」を出す。旧リレーは理由を返さないので
	 * その組み合わせでは立たない（従来どおり再接続中に見える）。
	 */
	pairingRejected: boolean;
	/** 現在の暗号セッションでv3 State handshakeまで完了した。 */
	sessionProtocolReady: boolean;
	workspace: WorkspaceState | undefined;
	/** PC/モバイルの公開プロトコル不一致。黙って操作不能にせず更新案内へ使う。 */
	protocolError: string | undefined;
	/** 版が合わないとき、どちらを更新すべきか（`app` はこのアプリ、`pc` はPCのPara Code）。 */
	updateRequired: UpdateTarget | undefined;
	/** 結果不明になったmutation。新IDで自動再実行せずUIへ明示する。 */
	terminalOperationIssue: string | undefined;
	unknownTerminalOperationCount: number;
	/** 受信した通知（新しい順、最大50件）。 */
	notifications: NotifyPayload[];
	/**
	 * この端末がAPNsプッシュを受け取れるか。`undefined` は未判定（まだトークンを問い合わせて
	 * いない）。PCが「プッシュで鳴らすからフレームでは鳴らすな」と言ってきたとき、
	 * 受け取れないと分かっている端末だけは自分で鳴らす（notificationPolicy.ts）。
	 */
	pushRegistered: boolean | undefined;
	/** browser ミラーの直近フレーム（未開始は undefined）。 */
	browserFrame: BrowserFrame | undefined;
	/** ミラー中のページの状態（`browser.page.v1` の PC だけが送る。張り直すと消す）。 */
	browserPage: IParadisMobileBrowserPage | undefined;
	/** ミラー中のページの入力欄のフォーカス（`browser.focus.v1` の PC だけが送る。張り直すと消す）。 */
	browserFocus: IParadisMobileBrowserFocus | undefined;
	/** PC が入力を断った知らせ（`inputRejected`）。`n` は届くたびに増える（同じ中身が続いても画面が気づけるように）。 */
	browserInputRejected: (IParadisMobileBrowserInputRejected & { readonly n: number }) | undefined;
	/** ミラー中のページのエージェントのカーソル（`browser.cursor.v1`。持ち主ごと。張り直すと消す）。 */
	browserCursors: BrowserCursors;
	/** ターミナルID → エージェントチャット状態（agentチャネル）。 */
	agentChats: Map<string, AgentChatState>;
	/**
	 * Rex のペインで動く Claude Code・Codex（PC の `rex-list` の `agent`）。会話表示はこれを今のターミナルと同じ形の
	 * 宛先として使う（`terminalKey` は Rex のペインの鍵）。PC の一覧が届くたびに置き換える。
	 */
	rexAgentTerminals: readonly RexAgentTerminal[];
	/** アプリ起動処理（init）が走っている間。コールドスタート直後に誤った「未接続」を
	    出さないための準備中表示（connectionGate で消費する）。 */
	initializing: boolean;
	/** 起動処理が失敗したときの理由。ゲートに「再試行」付きで出す。 */
	initError: string | undefined;
}

/**
 * 表示状態の初期値。コントローラの初期化・`reset()`・PC切り替え（appState）の3箇所が
 * 同じ形を必要とするので、ここを唯一の定義にする（別々に書くとフィールド追加時に
 * どれかが取り残される）。
 */
export function createEmptyStoreState(): StoreState {
	return {
		connection: 'offline',
		pcOnline: false,
		pairingRejected: false,
		sessionProtocolReady: false,
		workspace: undefined,
		protocolError: undefined,
		updateRequired: undefined,
		terminalOperationIssue: undefined,
		unknownTerminalOperationCount: 0,
		notifications: [],
		pushRegistered: undefined,
		initializing: false,
		initError: undefined,
		browserFrame: undefined,
		browserPage: undefined,
		browserFocus: undefined,
		browserInputRejected: undefined,
		browserCursors: EMPTY_BROWSER_CURSORS,
		agentChats: new Map(),
		rexAgentTerminals: [],
	};
}

const IDENTITY_KEY = 'para.identity';
const OPERATION_RUN_KEY = 'para.operationRun';
/**
 * stale の印を自動で落とすまでの猶予。PC側は attach を解決できないと15秒で黙って捨てるので、
 * その倍を待ってから諦める（短すぎると、遅れて届いた応答の直前に印が外れて誤操作を許す）。
 */
const AGENT_STALE_WATCHDOG_MS = 30_000;

// --- ターミナル同期プロトコル（epoch/seq対応PC向け）の定数 ---
// 受信文字数がこの閾値を超えるたびにACKを返す（PC側フロー制御の材料。本家
// FlowControlConstants.CharCountAckSize と同値）。
const TERM_ACK_CHARS = 5_000;
// エージェント応答ストリーミング中の delta emit を coalesce する窓（ms）。leading + trailing。
const AGENT_STREAM_EMIT_MS = 120;
// タブ再訪時に即時再描画するためのリプレイキャッシュ上限（snapshot+後続dataの合計文字数）。
// 超過したら丸ごと捨てる（途中で切るとエスケープシーケンスが壊れるため、部分保持はしない）。
const TERM_REPLAY_CACHE_LIMIT = 150_000;
// 画面幅の申告を更新する間隔（ms）。PC側は最後の更新から60秒で申告を捨てるので、
// 2回落としても切れない余裕を取ってある（PC側 TERM_VIEWPORT_LEASE_MS と対）。
const TERM_VIEWPORT_RENEW_MS = 20_000;
const encoder = new TextEncoder();

/**
 * 覚えておく既読IDの上限。再接続のたびに全件をPCへ送り直すので、際限なく増えると
 * 長く使うほど再接続時の送信が膨らむ。一覧の保持数（50）より十分大きく取る。
 */
const MAX_PENDING_NOTIFICATION_DISMISSALS = 200;

/** identity を KeyStore から読み込む。無ければ生成して保存する。 */
export async function loadOrCreateIdentity(keyStore: KeyStore): Promise<{ identity: Identity; created: boolean }> {
	const raw = await keyStore.getItem(IDENTITY_KEY);
	if (raw) {
		const parsed = JSON.parse(raw) as { pub: string; sec: string };
		return {
			identity: {
				publicKey: fromB64(parsed.pub),
				secretKey: fromB64(parsed.sec),
			},
			created: false,
		};
	}
	const identity = generateIdentity();
	await keyStore.setItem(IDENTITY_KEY, JSON.stringify({ pub: toB64(identity.publicKey), sec: toB64(identity.secretKey) }));
	return { identity, created: true };
}

/** アプリprocess起動ごとのterminal operation世代をSecureStore上で単調増加させる。 */
export async function reserveOperationRun(keyStore: KeyStore): Promise<number> {
	const raw = await keyStore.getItem(OPERATION_RUN_KEY);
	const previous = raw === null ? 0 : Number(raw);
	const next = Number.isSafeInteger(previous) && previous >= 0 ? previous + 1 : 1;
	if (!Number.isSafeInteger(next)) {
		throw new Error('terminal operation run exhausted');
	}
	await keyStore.setItem(OPERATION_RUN_KEY, String(next));
	return next;
}

/**
 * リレー上の自分の資格情報を失効させる（ペアリング解除）。mobileToken 本人認証なので
 * 自分の分しか消せない。ネットワーク断などの失敗は false を返す（ローカル解除は続行してよい）。
 * RNのfetchは既定タイムアウトを持たないため、ハーフオープン接続で unpair() 全体が
 * ハングしないよう AbortController で上限を切る。
 */
export async function revokeSelfOnRelay(creds: PairedCredentials, fetchImpl: typeof fetch = fetch, timeoutMs = 5_000): Promise<boolean> {
	const httpBase = creds.relayUrl.replace(/\/$/, '').replace(/^ws/, 'http');
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), timeoutMs);
	try {
		const res = await fetchImpl(`${httpBase}/device/${creds.deviceId}/mobile/self-revoke`, {
			method: 'POST',
			headers: { authorization: `Bearer ${creds.mobileToken}`, 'content-type': 'application/json' },
			body: JSON.stringify({ mobileId: creds.mobileId }),
			signal: abort.signal,
		});
		return res.ok;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

export function terminalOperationPairingScope(creds: PairedCredentials): string {
	return JSON.stringify({
		relayUrl: creds.relayUrl.replace(/\/+$/, ''),
		deviceId: creds.deviceId,
		mobileId: creds.mobileId,
		pcPublicKey: toB64(creds.pcPublicKey),
	});
}

/**
 * 接続と受信フレームを状態に反映するコントローラ。UIフレームワーク非依存で、
 * onChange コールバックで購読側（Zustand set 等）へ通知する。
 */
export class MobileController {
	private client: RelayClient | undefined;
	private lastCredentials: PairedCredentials | undefined;
	readonly state: StoreState = createEmptyStoreState();

	/**
	 * agentチャットの購読中ターミナルID → 購読者数（参照カウント）。
	 * ホーム画面のアテンションカードとエージェント画面が同じターミナルを同時に
	 * 購読しうる（別ターミナルの場合は2件同時）ため単一IDでは表現できない。
	 * 再接続時はここに残っている全IDを再attachする。
	 */
	private attachedAgents = new Map<string, number>();
	private readonly attachedAgentTargets = new Map<string, string>();
	/**
	 * state の交渉が済むまでの間に届いたライブ系フレームの預かり所。
	 * 投機attach（state を待たずに送る attach）の応答を取りこぼさないために持つ。
	 */
	private readonly resumeFrames = new ResumeFrameBuffer();
	/** stale を立てたまま応答が来なかったときに印を落とすためのタイマー（terminalKey 単位）。 */
	private readonly staleWatchdogs = new Map<string, ReturnType<typeof setTimeout>>();
	/** relay瞬断で制御応答だけ失われても、モデルUIを永久にbusyへ固定しない。 */
	private readonly agentControlTimers = new Map<string, { requestId: string; rendererTarget: string; timer: ReturnType<typeof setTimeout> }>();
	/** 送った回答の、カードが消えたかの確かめ（`terminalKey\0interactionId` → タイマー）。{@link watchAnsweredInteraction}。 */
	private readonly answeredInteractionChecks = new Map<string, ReturnType<typeof setTimeout>[]>();
	private readonly agentCommandCatalogTimers = new Map<string, { requestId: string; rendererTarget: string; timer: ReturnType<typeof setTimeout> }>();
	private readonly pendingAgentActions = new Map<string, { readonly terminalKey: string; readonly rendererTarget: string; readonly resolve: (result: AgentMessageSendResult) => void; readonly timer: ReturnType<typeof setTimeout>; readonly slashText?: string }>();
	/** 受け付けられたスラッシュコマンド（requestId → 中身）。後から断り（`late: true`）が届いたら文を入力欄へ戻すのに使う。 */
	private readonly acceptedSlashSends = new Map<string, { readonly terminalKey: string; readonly text: string; readonly at: number }>();
	/** 受け付けより先に届いた遅い断り（requestId → 理由）。受け付けが来たら断りに差し替える。 */
	private readonly earlyLateRejections = new Map<string, { readonly terminalKey: string; readonly message: string; readonly at: number }>();
	private readonly pendingActivityDetails = new Map<string, { readonly terminalKey: string; readonly rendererTarget: string; readonly activityId: string; readonly resolve: (messages: AgentActivityDetailMessage[]) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	/** ツール出力の全文取得（展開時オンデマンド）。rev単位で1件だけ在庫させる。 */
	private readonly pendingToolFulls = new Map<string, { readonly terminalKey: string; readonly rendererTarget: string; readonly rev: number; readonly resolve: (text: string) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	private readonly pendingToolImages = new Map<string, { readonly terminalKey: string; readonly rendererTarget: string; readonly rev: number; readonly index: number; readonly resolve: (image: AgentToolImage) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	/** {@link requestAgentReply} の返事待ち（requestId → 待ち）。 */
	private readonly pendingAgentReplies = new Map<string, { readonly terminalKey: string; readonly rendererTarget: string; readonly replyType: string; readonly resolve: (reply: Record<string, unknown>) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();
	private readonly pendingAgentLiveResyncs = new Set<string>();
	private readonly terminalOperationOutbox = new Map<string, { readonly operationRun: number; readonly operationSeq: number; readonly payload: Uint8Array; state: 'pending' | 'unknown'; durable: boolean }>();
	private terminalOperationSeq = 0;
	private operationOutboxKey: Uint8Array | undefined;
	private operationOutboxScope: string | undefined;
	private operationOutboxDirty = false;
	private resetting = false;
	/**
	 * 個々の操作（term / scm / fs）に書く版。窓の中で PC と版が違うときは古い方の版で話す
	 * （paradisEvaluateMobileCompat の wireVersion）。State を受け入れるたびに更新する。
	 */
	private wireProtocolVersion: number = APP_PROTOCOL_VERSION;
	/** `onPcMessage` の購読者（チャネルごと）。 */
	private readonly pcMessageListeners = { scm: new Set<(message: PcPushMessage) => void>(), fs: new Set<(message: PcPushMessage) => void>() };
	/** 最後に何らかのframeを受信した時刻。presence欠落時のPC再起動検出（死活監視）に使う。 */
	private lastFrameAt = 0;
	private livenessTimer: ReturnType<typeof setInterval> | undefined;
	/** 通信の計測の往復時間の ping の送り口（`linkMetrics.ts`）。計測していない間は何も送らない。 */
	private unregisterLinkPinger: (() => void) | undefined;
	/**
	 * PCから受け取った有効なStateの数。通知センターの突き合わせ（notificationTray.ts）が
	 * 「頼んだあとに届いた、いまのPCの状態」を待つための目印。
	 */
	stateFramesReceived = 0;
	/**
	 * PCが「その通知はもう処理された」と知らせてきた（`dismissed` / `dismissed-token`）。
	 * アプリ内の一覧は store 自身が消す。これは通知センターに残ったものを消すための口。
	 */
	onNotifyHandled: ((handled: { readonly ids: readonly string[]; readonly tokens: readonly string[]; readonly keepPrompts?: boolean }) => void) | undefined;
	/** 接続の出来事（W2-22 の「接続の記録」へ残す口。記録するだけ）。 */
	onConnectionEvent: ((event: RelayConnectionEvent) => void) | undefined;
	/** 「裏に回った」の確認待ち（W2-34。id → 結果を返す関数）。 */
	private readonly visibilityAcks = new Map<string, (acked: boolean) => void>();
	private visibilityCounter = 0;
	/** この接続で PC へ「裏に回った」を送ったか（前面に戻ったら取り消しを送る）。 */
	private backgroundVisibilitySent = false;
	/**
	 * 音声通知のために裏でもソケットを保っている（設計 4 章 #4）。この間は、つながり直すたびに
	 * 「裏に回った（keep: voice）」を送り直す（PC は新しいセッションを前面として始めるため）。
	 */
	private voiceBackground = false;
	/** 通知のボタンの答えを送るために、裏でつないでいる（{@link announceBackground}）。 */
	private actionBackground = false;
	private static readonly LIVENESS_IDLE_MS = 45_000;
	private static readonly LIVENESS_CHECK_INTERVAL_MS = 20_000;
	private outboxReplayEpoch: string | undefined;
	private terminalOperationStorageIssue: string | undefined;
	private terminalOperationCapacityIssue: string | undefined;
	private terminalOperationEnqueueIssue: string | undefined;
	private lastNotifyPrefs: { agentDone: boolean; agentQuestion: boolean; suppressWhenPcFocused: boolean; includeContent: boolean } | undefined;
	private readonly pendingNotificationDismissals = new Set<string>();
	/**
	 * 片付けの預かり（PC が受け取ったと分かっていないもの）と、PC の片付けの台帳をどこまで受け取ったかの印
	 * （Q241 A・Q242 A。`notifyDismissOutbox.ts`）。appState がファイルへ残す（{@link onNotifyDismissOutboxChanged}）。
	 */
	private notifyDismissOutbox: NotifyDismissOutboxState = EMPTY_NOTIFY_DISMISS_OUTBOX;
	/** 片付けの預かりと同期の印が変わった（中身はファイルへそのまま書く文字列）。 */
	onNotifyDismissOutboxChanged: (() => void) | undefined;
	/**
	 * 消した通知を PC へどう伝えるか（W2-27）。`opened` は ID で指定して開いた・消した（PC はほかの端末の
	 * ロック画面からも消してよい）。`local` は「すべて消去」で消した許可・質問で、PC へは伝えない
	 * （ほかの端末では未回答のまま残す）。無ければ `opened` を付けずに伝える。
	 */
	private readonly notificationDismissalModes = new Map<string, 'opened' | 'local'>();
	private readonly fsContentHashCache = new ContentHashResponseCache();
	/** ファイルビューアの要求の区間計測（Sentry の `para.mobileFileViewer.fetch`）。 */
	private readonly fsTimings = new FsRequestTimings();
	private operationOutboxWrite = Promise.resolve();
	private terminalOperationDispatchChain = Promise.resolve();
	private terminalOperationDispatchDepth = 0;
	/** 現在の暗号接続で受信したStateだけから確定する。画面保持Stateからは復元しない。 */
	private liveFsUploadEncoding: string | undefined;
	private readonly warmLeases = new Map<string, MobileWarmLease>();
	private warmLeaseCounter = 0;
	private static readonly WARM_LEASE_HEARTBEAT_MS = 300_000;

	constructor(
		private readonly identity: Identity,
		private readonly socketFactory: SocketFactory,
		private readonly onChange: (state: StoreState) => void,
		/** 通知受信時のフック（expo-notifications によるローカル通知表示など）。 */
		private readonly onNotify?: (payload: NotifyPayload) => void,
		/** APNsデバイストークンの取得（iOS実機のみ値を返す）。接続確立ごとにリレーへ登録する。 */
		private readonly getPushToken?: () => Promise<string | undefined>,
		/** aps-environment（開発ビルド='dev'、TestFlight/App Store='prod'）。 */
		private readonly pushEnv: 'dev' | 'prod' = 'prod',
		/** 通知鍵(hex)の永続化（NSEと共有するKeychainへ。iOSのみ）。 */
		private readonly persistNotifyKey?: (hex: string) => Promise<void>,
		/** SecureStoreで予約済みのアプリ起動世代。 */
		private readonly operationRun = 1,
		private readonly operationOutboxStore?: TerminalOperationOutboxStore,
		persistedOperationOutbox?: readonly string[],
		initialCredentials?: PairedCredentials,
	) {
		if (initialCredentials !== undefined) {
			this.activatePairScope(initialCredentials, persistedOperationOutbox ?? []);
		}
	}

	private activatePairScope(creds: PairedCredentials, candidates: readonly string[]): void {
		this.operationOutboxScope = terminalOperationPairingScope(creds);
		this.operationOutboxKey = deriveNotifyKey(this.identity.secretKey, creds.pcPublicKey);
		this.restoreTerminalOperationOutbox(candidates);
	}

	private static bytesToHexStatic(bytes: Uint8Array): string {
		let out = '';
		for (const b of bytes) {
			out += b.toString(16).padStart(2, '0');
		}
		return out;
	}

	/** この端末がAPNsプッシュを受け取れるかだけを確かめる（リレーへの登録は行わない）。 */
	private resolvePushAvailability(): void {
		if (!this.getPushToken) {
			return;
		}
		this.getPushToken()
			.then(token => this.setPushRegistered(token !== undefined))
			.catch(() => this.setPushRegistered(false));
	}

	/** 接続確立時にAPNsトークンをリレーへ登録する（アプリ未起動時のプッシュ配送先）。 */
	private registerPushToken(): void {
		if (!this.getPushToken) {
			return;
		}
		this.getPushToken().then(token => {
			// トークンが取れない端末（シミュレータ、通知許可なし、aps entitlement 無しのビルド）は
			// プッシュが一切届かない。PCはプッシュの成否を知らないまま「プッシュで鳴らすから
			// フレームでは鳴らすな（quiet: 'pushed'）」と言ってくるので、それを無視して自分で
			// 鳴らすかの判断材料としてここで覚えておく。
			this.setPushRegistered(token !== undefined);
			if (token !== undefined) {
				this.client?.sendControl(encodeRelayControl({ type: 'register-push', token, env: this.pushEnv }));
			}
		}).catch(() => {
			this.setPushRegistered(false);
		});
	}

	private setPushRegistered(registered: boolean): void {
		if (this.state.pushRegistered === registered) {
			return;
		}
		this.state.pushRegistered = registered;
		this.emit();
	}

	createWarmLease(resource: MobileWarmLeaseResource, windowId?: number): MobileDisposable {
		const leaseId = `mobile-${++this.warmLeaseCounter}-${toBase64Url(randomToken(9))}`;
		const lease: MobileWarmLease = {
			leaseId,
			resource,
			target: undefined,
			disposed: false,
			fixedWindowId: windowId,
			timer: setInterval(() => this.sendWarmLease(lease, true), MobileController.WARM_LEASE_HEARTBEAT_MS),
		};
		this.warmLeases.set(leaseId, lease);
		this.sendWarmLease(lease, true);
		return {
			dispose: () => this.releaseWarmLease(lease),
		};
	}

	releaseAllWarmLeases(): void {
		for (const lease of [...this.warmLeases.values()]) {
			try {
				this.releaseWarmLease(lease);
			} catch {
				// Teardown is best-effort: one failed socket send must not block the remaining owners or transport close.
			}
		}
	}

	private releaseWarmLease(lease: MobileWarmLease): void {
		if (lease.disposed) {
			return;
		}
		try {
			this.sendWarmLease(lease, false);
		} finally {
			lease.disposed = true;
			clearInterval(lease.timer);
			this.warmLeases.delete(lease.leaseId);
		}
	}

	private sendWarmLease(lease: MobileWarmLease, active: boolean): void {
		const client = this.client;
		if (client === undefined) {
			return;
		}
		let target = lease.target;
		if (active) {
			if (!this.isLiveAvailable()) {
				return;
			}
			const current = this.warmLeaseTarget(lease.fixedWindowId);
			if (current === undefined) {
				return;
			}
			if (target !== undefined && !this.sameWarmLeaseTarget(target, current)) {
				this.sendWarmLeasePayload(client, lease, false, target);
			}
			target = current;
			lease.target = current;
		}
		if (target !== undefined) {
			this.sendWarmLeasePayload(client, lease, active, target);
		}
	}

	private sendWarmLeasePayload(client: RelayClient, lease: MobileWarmLease, active: boolean, target: RendererRequestTarget): void {
		try {
			client.send('fs', encoder.encode(JSON.stringify({
				t: lease.resource === 'ccusage' ? 'usageWarmLease' : 'spaceDiskWarmLease',
				leaseId: lease.leaseId,
				active,
				desktopEpoch: target.desktopEpoch,
				windowId: target.windowId,
				rendererGeneration: target.rendererGeneration,
			})));
		} catch {
			// Warm leases are best-effort. Keep active leases registered so the next heartbeat can retry.
		}
	}

	/**
	 * `fixedWindowId` を渡すと、そのウィンドウが ready な間だけそこへ固定する
	 * （「接続先セグメント」で選んだホストへ ccusage warm lease を追従させるため）。
	 * 未指定時は既存どおり、いま見ているワークスペース(activeWs)のウィンドウを優先する。
	 */
	private warmLeaseTarget(fixedWindowId?: number): RendererRequestTarget | undefined {
		const desktop = this.state.workspace;
		if (desktop === undefined) {
			return undefined;
		}
		if (fixedWindowId !== undefined) {
			const renderer = desktop.renderers.find(candidate => candidate.ready && candidate.windowId === fixedWindowId);
			return renderer === undefined ? undefined : {
				desktopEpoch: desktop.desktopEpoch,
				windowId: renderer.windowId,
				rendererGeneration: renderer.rendererGeneration,
			};
		}
		const activeWindowId = desktop.activeWs === undefined
			? undefined
			: desktop.workspaces.find(workspace => workspace.id === desktop.activeWs)?.windowId;
		const renderer = desktop.renderers.find(candidate => candidate.ready && candidate.windowId === activeWindowId)
			?? desktop.renderers.find(candidate => candidate.ready);
		return renderer === undefined ? undefined : {
			desktopEpoch: desktop.desktopEpoch,
			windowId: renderer.windowId,
			rendererGeneration: renderer.rendererGeneration,
		};
	}

	private sameWarmLeaseTarget(a: RendererRequestTarget | undefined, b: RendererRequestTarget | undefined): boolean {
		return a?.desktopEpoch === b?.desktopEpoch && a?.windowId === b?.windowId && a?.rendererGeneration === b?.rendererGeneration;
	}

	private refreshWarmLeaseTargets(): void {
		const current = this.warmLeaseTarget();
		for (const lease of this.warmLeases.values()) {
			if (!this.sameWarmLeaseTarget(lease.target, current)) {
				this.sendWarmLease(lease, true);
			}
		}
	}

	connect(creds: PairedCredentials): void {
		const scope = terminalOperationPairingScope(creds);
		if (this.operationOutboxScope !== scope) {
			this.terminalOperationOutbox.clear();
			this.operationOutboxDirty = false;
			this.terminalOperationStorageIssue = undefined;
			this.terminalOperationCapacityIssue = undefined;
			this.terminalOperationEnqueueIssue = undefined;
			this.refreshTerminalOperationIssue();
			this.operationOutboxScope = scope;
			this.operationOutboxKey = deriveNotifyKey(this.identity.secretKey, creds.pcPublicKey);
		}
		this.lastCredentials = creds;
		// プッシュを受け取れる端末かは接続完了を待たずに確かめる。'online' まで未判定のままだと、
		// 繋がった直後に届く1件だけ「PCはプッシュを送ったつもり・端末には届かない」で無音になる。
		this.resolvePushAvailability();
		// アプリ未起動時のプッシュ本文を Notification Service Extension が復号できるよう、
		// 長期鍵ペアから導出した通知鍵を共有Keychainへ保存しておく（設計書 §5.2）。
		if (this.persistNotifyKey) {
			try {
				const notifyKey = deriveNotifyKey(this.identity.secretKey, creds.pcPublicKey);
				void this.persistNotifyKey(MobileController.bytesToHexStatic(notifyKey)).catch(() => { /* シミュレータ等では失敗してよい */ });
			} catch { /* 導出失敗時はプッシュ本文が固定文になるだけ（致命的でない） */ }
		}
		this.releaseAllWarmLeases();
		this.client?.close();
		this.client = new RelayClient(this.identity, creds, this.socketFactory, {
			onStateChange: s => {
				if (s !== 'online') {
					this.releaseAllWarmLeases();
				}
				this.state.connection = s;
				if (s === 'online') {
					// 繋がった＝資格は通った（作り直したクライアントは前の拒否を知らないので、ここで落とす）。
					this.state.pairingRejected = false;
				}
				if (s !== 'online') {
					this.settleVisibilityAcks();
					this.backgroundVisibilitySent = false;
					this.state.sessionProtocolReady = false;
					this.liveFsUploadEncoding = undefined;
					this.outboxReplayEpoch = undefined;
					this.cancelPendingAgentActions();
					this.cancelPendingRequests();
					const agentChatsChanged = this.cancelStaleRendererRequests();
					this.emit(agentChatsChanged ? { agentChats: true } : undefined);
				} else {
					this.emit();
				}
				// 再接続完了時: 購読中のagentチャットがあれば手元のepoch/revで再attachする
				// （PC側はepoch一致なら差分のみ、不一致なら全量スナップショットを返す）。
				if (s === 'online') {
					this.requestState();
					// state の返信を待たずに同じフラッシュで送る。ここで分けて待つと復帰が2往復になる。
					this.sendSpeculativeAgentAttaches();
					this.registerPushToken();
				}
			},
			onPcPresence: online => {
				if (!online) {
					this.releaseAllWarmLeases();
				}
				this.state.pcOnline = online;
				let agentChatsChanged = false;
				if (!online) {
					this.state.sessionProtocolReady = false;
					this.liveFsUploadEncoding = undefined;
					this.outboxReplayEpoch = undefined;
					this.cancelPendingAgentActions();
					this.cancelPendingRequests();
					agentChatsChanged = this.cancelStaleRendererRequests();
				} else if (this.state.connection === 'online' && this.client?.restartingForPc !== true) {
					this.requestState();
					this.sendSpeculativeAgentAttaches();
				}
				this.emit(agentChatsChanged ? { agentChats: true } : undefined);
			},
			onFrame: frame => {
				this.lastFrameAt = Date.now();
				if (appLinkMetrics.enabled) {
					appLinkMetrics.noteFrame(frame.ch, frame.payload.length);
				}
				this.handleFrame(frame);
			},
			onFrameChunk: chunk => {
				this.fsTimings.chunk(chunk);
				appLinkMetrics.noteChunk(chunk);
			},
			onAuthRejected: rejected => {
				this.state.pairingRejected = rejected;
				this.emit();
			},
			onConnectionEvent: event => this.onConnectionEvent?.(event),
		});
		this.client.connect();
		this.unregisterLinkPinger?.();
		this.unregisterLinkPinger = appLinkMetrics.registerPinger(text => {
			// PC が ping を知っている（`metrics.ping.v1`）ときだけ送る。古い PC は知らない `t` を受けない
			if (this.client === undefined || this.state.connection !== 'online' || !this.state.sessionProtocolReady || !this.hasPcCapability(PcCapability.MetricsPing)) {
				return false;
			}
			this.client.send('browser', encoder.encode(text));
			return true;
		});
		// presence遷移が届かないPC再起動（リレーがPC切断を検知し損ねた場合等）でも自己修復する
		// 死活監視。'online' 表示のまま一定時間何も受信していなければ、応答が必ず返るstate要求を
		// 送り、無応答なら接続を作り直す（フォアグラウンド復帰時のensureConnectedと同じ経路）。
		if (this.livenessTimer !== undefined) {
			clearInterval(this.livenessTimer);
		}
		this.lastFrameAt = Date.now();
		this.livenessTimer = setInterval(() => {
			if (this.client !== undefined && this.state.connection === 'online' && Date.now() - this.lastFrameAt > MobileController.LIVENESS_IDLE_MS) {
				this.ensureConnected();
			}
		}, MobileController.LIVENESS_CHECK_INTERVAL_MS);
		// 切断前に幅を申告していたなら、更新も一緒に再開する。再attachが値を載せ直すので
		// 送信自体は繋がった時点で足りているが、更新を止めたままだと60秒後にPC側が
		// リース満了と判断して寸法を戻してしまう（見ているのに元の幅へ戻る）。
		this.startTerminalViewportRenew();
	}

	disconnect(): void {
		this.releaseAllWarmLeases();
		this.unregisterLinkPinger?.();
		this.unregisterLinkPinger = undefined;
		if (this.livenessTimer !== undefined) {
			clearInterval(this.livenessTimer);
			this.livenessTimer = undefined;
		}
		// 画面幅の申告の更新は止める（切れている相手へ送っても意味が無く、PC側は更新が
		// 途絶えた時点でリース満了として自分で寸法を戻す）。ただし**申告した値は捨てない**。
		// 捨てると、再接続してもこの値を送り直す契機がどこにも無く（申告を作るのは
		// ターミナル画面のeffectだけで、その依存は接続状態を見ていない）、回転か設定変更まで
		// 幅合わせが効かなくなる。値を残しておけば再attachが自動で載せ直す。
		this.stopTerminalViewportRenew();
		this.client?.close();
		this.client = undefined;
		this.cancelPendingAgentActions();
		this.cancelPendingRequests();
		this.flushAgentEmit();
		this.state.connection = 'offline';
		this.state.pcOnline = false;
		this.state.sessionProtocolReady = false;
		this.liveFsUploadEncoding = undefined;
		const agentChatsChanged = this.cancelStaleRendererRequests();
		this.emit(agentChatsChanged ? { agentChats: true } : undefined);
	}

	/** ペアリング解除時: 接続を閉じ、保持している資格情報と表示状態をすべて初期化する。 */
	async reset(): Promise<void> {
		if (this.resetting) {
			throw new Error('reset is already in progress');
		}
		const previousCredentials = this.lastCredentials;
		this.resetting = true;
		this.releaseAllWarmLeases();
		// 生存確認のインターバルも止める。resetしたコントローラはそのまま捨てられるので、
		// 残すとタイマーごとコントローラ一式がGCされずに残り続ける。
		if (this.livenessTimer !== undefined) {
			clearInterval(this.livenessTimer);
			this.livenessTimer = undefined;
		}
		this.stopTerminalViewportRenew();
		this.terminalViewport = undefined;
		this.client?.close();
		this.client = undefined;
		this.cancelPendingAgentActions();
		this.cancelPendingRequests();
		this.cancelStaleRendererRequests();
		this.flushAgentEmit();
		try {
			// journal mutationと同じ排他列にclearを積む。reset開始後のframe/discardは
			// resetting guardで拒否されるため、clear後に旧pair snapshotが再生成されない。
			await this.enqueueTerminalOperationDispatch(async () => {
				await this.operationOutboxWrite;
				await this.operationOutboxStore?.clear();
				this.terminalOperationOutbox.clear();
				this.operationOutboxDirty = false;
			});
			this.lastCredentials = undefined;
			this.attachedAgents.clear();
			this.attachedAgentTargets.clear();
			// 預かっていたライブフレームも捨てる。ペアリングを解いた後に持ち越すと、次のPCへ
			// 繋いだ最初の state 適用で前のPCのフレームが再生される。
			this.resumeFrames.clear();
			this.pendingAgentLiveResyncs.clear();
			this.fsContentHashCache.clear();
			for (const pending of this.agentControlTimers.values()) {
				clearTimeout(pending.timer);
			}
			this.agentControlTimers.clear();
			for (const timers of this.answeredInteractionChecks.values()) {
				timers.forEach(clearTimeout);
			}
			this.answeredInteractionChecks.clear();
			this.clearStaleWatchdogs();
			for (const pending of this.agentCommandCatalogTimers.values()) {
				clearTimeout(pending.timer);
			}
			this.agentCommandCatalogTimers.clear();
			this.termStreams.clear();
			this.attachedTerminalKeys.clear();
			this.operationOutboxKey = undefined;
			this.operationOutboxScope = undefined;
			this.outboxReplayEpoch = undefined;
			this.terminalOperationStorageIssue = undefined;
			this.terminalOperationCapacityIssue = undefined;
			this.terminalOperationEnqueueIssue = undefined;
			this.state.connection = 'offline';
			this.state.pcOnline = false;
			this.state.sessionProtocolReady = false;
			this.liveFsUploadEncoding = undefined;
			this.state.workspace = undefined;
			this.state.protocolError = undefined;
			this.state.updateRequired = undefined;
			this.wireProtocolVersion = APP_PROTOCOL_VERSION;
			this.refreshTerminalOperationIssue();
			this.state.notifications = [];
			this.pendingNotificationDismissals.clear();
			this.notificationDismissalModes.clear();
			this.setNotifyDismissOutbox(EMPTY_NOTIFY_DISMISS_OUTBOX);
			this.state.browserFrame = undefined;
			this.state.browserPage = undefined;
			this.state.browserFocus = undefined;
			this.state.browserCursors = EMPTY_BROWSER_CURSORS;
			this.state.agentChats = new Map();
			this.state.rexAgentTerminals = [];
			this.emit({ notifications: true, agentChats: true });
		} catch (error) {
			// durable clearに失敗した場合は旧pairとcached stateを維持し、再試行できる状態へ戻す。
			this.resetting = false;
			if (previousCredentials !== undefined) {
				this.connect(previousCredentials);
			}
			throw error;
		} finally {
			this.resetting = false;
		}
	}

	/** 手動切断後などに、保存済み資格情報で接続し直す。 */
	reconnect(): void {
		if (this.client) {
			this.client.ensureConnected();
		} else if (this.lastCredentials) {
			this.connect(this.lastCredentials);
		}
	}

	/** バックグラウンド通知をAPNsへ一本化するため、フォアグラウンド用ソケットを止める。 */
	suspendForBackground(): void {
		this.actionBackground = false;
		this.releaseAllWarmLeases();
		if (!this.client) {
			return;
		}
		this.state.pcOnline = false;
		this.cancelPendingAgentActions();
		this.cancelPendingRequests();
		this.client.suspend();
	}

	/**
	 * 裏に回っても接続を保てるか（W2-34）。つながっていて、PC が `conn.background-grace.v1` を広告しているときだけ。
	 * 接続が本当に生きているかは、この後の確認の往復（2秒）で確かめる。
	 */
	canHoldInBackground(): boolean {
		return this.client !== undefined && this.state.connection === 'online' && this.state.pcOnline && this.state.sessionProtocolReady
			&& this.hasPcCapability(BACKGROUND_GRACE_CAPABILITY);
	}

	/**
	 * 「裏に回った」を PC へ送り、確認を待つ（W2-34）。送る前に RelayClient を保持に入れる
	 * （待っている間に張り直すと、新しい接続は PC から前面のアプリに見えるため）。確認が来たら true。
	 * 来なければ false で、呼び出し側は今までどおり閉じる。
	 */
	requestBackgroundGrace(timeoutMs: number): Promise<boolean> {
		const client = this.client;
		if (client === undefined || !this.canHoldInBackground() || !client.holdInBackground()) {
			return Promise.resolve(false);
		}
		const id = `v${++this.visibilityCounter}`;
		return new Promise<boolean>(resolve => {
			const timer = setTimeout(() => settle(false), timeoutMs);
			const settle = (acked: boolean) => {
				clearTimeout(timer);
				this.visibilityAcks.delete(id);
				resolve(acked);
			};
			this.visibilityAcks.set(id, settle);
			this.backgroundVisibilitySent = true;
			client.send('notify', encodeNotifyVisibility('background', id));
		});
	}

	/**
	 * 音声通知のためにソケットを保ったまま裏に回った（設計 4 章 #4）。PC へ「裏に回った（keep: voice）」を送り、
	 * 通知をプッシュで出させる。送らないと PC はアプリを前面と信じて、バナーが出ない。広告していない PC には送らない
	 * （旧 PC は保持の期限でセッションを捨て、音声が止まる）。
	 */
	enterVoiceBackground(): void {
		this.voiceBackground = true;
		this.sendVoiceBackgroundVisibility();
	}

	/**
	 * 通知のボタンの答えを送るために、裏にいるままつないだ。PC へ「裏に回った」を送り、その間の通知をプッシュで
	 * 出させる（送らないと PC はアプリを前面と信じて、バナーが出ない）。まだつながっていなければ、つながったときに送る。
	 * W2-34 を広告していない古い PC には送らない（つないでいる数秒の通知はアプリの通知一覧にだけ入る）。
	 */
	announceBackground(): void {
		this.actionBackground = true;
		this.sendActionBackgroundVisibility();
	}

	/** 裏でつないでいる間に前面へ戻った。「前面に戻った」を送る。 */
	leaveActionBackground(): void {
		if (!this.actionBackground) {
			return;
		}
		this.actionBackground = false;
		this.sendForegroundVisibility();
	}

	private sendActionBackgroundVisibility(): void {
		const client = this.client;
		if (!this.actionBackground || this.backgroundVisibilitySent || client === undefined || this.state.connection !== 'online'
			|| !this.state.sessionProtocolReady || !this.hasPcCapability(BACKGROUND_GRACE_CAPABILITY)) {
			return;
		}
		this.backgroundVisibilitySent = true;
		client.send('notify', encodeNotifyVisibility('background'));
	}

	/** 音声通知のために保っていた裏から前面へ戻った。 */
	leaveVoiceBackground(): void {
		if (!this.voiceBackground) {
			return;
		}
		this.voiceBackground = false;
		this.sendForegroundVisibility();
	}

	private sendVoiceBackgroundVisibility(): void {
		const client = this.client;
		if (!this.voiceBackground || this.backgroundVisibilitySent || client === undefined || this.state.connection !== 'online'
			|| !this.state.sessionProtocolReady || !this.hasPcCapability(PcCapability.NotifyVisibilityVoice)) {
			return;
		}
		this.backgroundVisibilitySent = true;
		client.send('notify', encodeNotifyVisibility('background', undefined, 'voice'));
	}

	/** 前面に戻ったことを PC へ伝える（「裏に回った」を送っていたときだけ。W2-34）。 */
	sendForegroundVisibility(): void {
		if (!this.backgroundVisibilitySent) {
			return;
		}
		this.backgroundVisibilitySent = false;
		this.client?.send('notify', encodeNotifyVisibility('foreground'));
	}

	private settleVisibilityAcks(): void {
		for (const settle of [...this.visibilityAcks.values()]) {
			settle(false);
		}
	}

	/** 復帰時は旧ソケットを再利用せず、新しい接続から購読中データだけを再同期する。 */
	resumeFromBackground(): void {
		if (this.client) {
			this.client.resume();
		} else if (this.lastCredentials) {
			this.connect(this.lastCredentials);
		}
	}

	dispose(): void {
		this.releaseAllWarmLeases();
		this.disconnect();
	}

	/**
	 * 未接続なら即座に接続、'online' 表示中は生存確認する（フォアグラウンド復帰時用）。
	 * `fromHeartbeat` は25秒おきの心拍から呼ぶとき（再試行の回数を戻さない）。
	 */
	/** 続けて呼ばれた ensureConnected（接続済み）を 1 回にまとめる幅（ms）。 */
	private static readonly ONLINE_PROBE_COALESCE_MS = 1_000;
	private lastOnlineProbeAt = 0;

	ensureConnected(fromHeartbeat = false): void {
		const client = this.client;
		if (!client) {
			return;
		}
		if (client.connectionState === 'online') {
			// 前面に戻ったときは複数の経路（見える状態の知らせ・通知センターの突き合わせ）から同時に呼ばれる。
			// 続けて呼ばれたら 1 回にまとめる（state 要求と生存確認を 2 回ずつ送らない）
			const now = Date.now();
			if (now - this.lastOnlineProbeAt < MobileController.ONLINE_PROBE_COALESCE_MS) {
				return;
			}
			this.lastOnlineProbeAt = now;
			// zombie検出: 応答が必ず返るstate要求を送り、無応答なら接続を作り直す
			this.requestState();
			client.probeLiveness();
		} else {
			client.ensureConnected({ keepBackoff: fromHeartbeat });
		}
	}

	/**
	 * ターミナルにアタッチ（出力購読を要求）。attachごとに新しい epoch を採番し、
	 * PC側は epoch/seq 付きの同期ストリーム（snapshot→data...）で応答する。
	 * seq欠落検出時・再接続時の再同期もこのメソッドで行う（新epochで取り直し）。
	 */
	attachTerminal(terminalKey: string): void {
		this.attachedTerminalKeys.add(terminalKey);
		const stream = this.ensureTermStream(terminalKey);
		stream.epoch = ++this.termEpochCounter;
		stream.lastSeq = undefined;
		stream.unackedChars = 0;
		// 旧画面は新snapshot到着まで保持する。reload中に空画面へ退行させない。
		stream.rendererTarget = this.rendererTargetFor(terminalKey);
		void this.sendTerm(terminalKey, {
			t: 'attach', epoch: stream.epoch, dataEncoding: TERMINAL_BINARY_DATA_ENCODING,
			// 再attach（再接続・seq欠落からの復旧）でも申告し直す。attachは複数箇所から
			// 呼ばれるため、寸法は呼び出し側ではなくここ1箇所で載せる。PC で戻されたターミナルには載せない。
			...(this.revokedViewportTerminals.has(terminalKey) ? {} : this.terminalViewportFields()),
		});
	}

	detachTerminal(terminalKey: string): void {
		this.attachedTerminalKeys.delete(terminalKey);
		// 開き直したら、また PC の幅を合わせてよい（PC も detach で戻された印を外す。W2-19）。
		this.revokedViewportTerminals.delete(terminalKey);
		// ストリーム状態は消さない（cache をタブ再訪時の即時再描画に使う）。
		// epoch はattach時に必ず更新されるため、detach後に届く残りフレームは無害。
		void this.sendTerm(terminalKey, { t: 'detach' });
	}

	/**
	 * モバイル画面が読める寸法をPCへ申告する（PTY自体をこの寸法へ寄せてもらう）。
	 * `undefined` を渡すと申告を取り下げ、PC側の寸法へ戻る（設定OFF・ターミナル画面を離れた等）。
	 *
	 * 申告は「いま購読中の全ターミナル」に効かせる。画面寸法はアプリ全体で1つなので、
	 * 端末ごとに別々の値を持たせる意味がない。
	 */
	setTerminalViewport(viewport: TerminalViewport | undefined): void {
		if (terminalViewportEquals(this.terminalViewport, viewport)) {
			return;
		}
		this.terminalViewport = viewport;
		this.sendTerminalViewport();
		// 申告はPC側でリース制（一定時間更新が無ければ捨てられる）。見ている間は更新し続ける。
		// これがあるおかげで、アプリのタスクキル・クラッシュ・圏外でPCへ「やめる」を
		// 送れなかった場合でも、PC側のターミナルが細いまま取り残されない。
		this.startTerminalViewportRenew();
	}

	/** 申告があるときだけ更新タイマーを回す（多重起動しない）。 */
	private startTerminalViewportRenew(): void {
		if (this.terminalViewport === undefined) {
			this.stopTerminalViewportRenew();
			return;
		}
		if (this.terminalViewportRenewTimer === undefined) {
			this.terminalViewportRenewTimer = setInterval(() => this.sendTerminalViewport(), TERM_VIEWPORT_RENEW_MS);
		}
	}

	/**
	 * attach しているターミナル（detach していないもの）。画面はターミナルの表示を隠したまま残すことがあり
	 * （`terminalPane.tsx` の `shown`）、隠している間も表示はストリームを購読し続けるが、PC の購読は解いている。
	 * 寸法の申告・繋がり直したときの attach し直しは、購読（listeners）ではなくこれで決める。
	 */
	private readonly attachedTerminalKeys = new Set<string>();

	private wantsTerminal(terminalKey: string, stream: TermStreamState): boolean {
		return stream.listeners.size > 0 && this.attachedTerminalKeys.has(terminalKey);
	}

	/** いまの申告を、attach 中の全ターミナルへ送る（更新も同じ経路を通す）。PC で戻されたターミナルには送らない。 */
	private sendTerminalViewport(): void {
		for (const [terminalKey, stream] of this.termStreams) {
			if (this.wantsTerminal(terminalKey, stream) && !this.revokedViewportTerminals.has(terminalKey)) {
				void this.sendTerm(terminalKey, { t: 'viewport', ...this.terminalViewportFields() });
			}
		}
	}

	private stopTerminalViewportRenew(): void {
		if (this.terminalViewportRenewTimer !== undefined) {
			clearInterval(this.terminalViewportRenewTimer);
			this.terminalViewportRenewTimer = undefined;
		}
	}

	/** attach / viewport に載せる寸法フィールド（申告なしのときは何も載せない）。 */
	private terminalViewportFields(): { viewCols?: number; viewRows?: number } {
		return this.terminalViewport === undefined
			? {}
			: { viewCols: this.terminalViewport.cols, viewRows: this.terminalViewport.rows };
	}

	private terminalViewport: TerminalViewport | undefined;
	private terminalViewportRenewTimer: ReturnType<typeof setInterval> | undefined;

	// --- PC の［PC の幅に戻す］（W2-19） ---
	//
	// PC で戻されたターミナル（`viewport-revoked` を受けた）には、開き直す（detach）か［再び合わせる］を
	// 押すまで寸法を申告しない（申告しても PC は使わない）。画面はこの印を見て案内を出す。
	private readonly revokedViewportTerminals = new Set<string>();
	private readonly viewportRevokedListeners = new Set<(terminalKey: string, revoked: boolean) => void>();

	private handleTerminalViewportRevoked(terminalKey: string): void {
		if (this.revokedViewportTerminals.has(terminalKey)) {
			return;
		}
		this.revokedViewportTerminals.add(terminalKey);
		for (const listener of this.viewportRevokedListeners) {
			listener(terminalKey, true);
		}
	}

	/** PC で幅を戻されたターミナルか。 */
	isTerminalViewportRevoked(terminalKey: string): boolean {
		return this.revokedViewportTerminals.has(terminalKey);
	}

	/** PC で幅を戻された・［再び合わせる］で戻した、を知らせる。返り値の dispose で外す。 */
	onTerminalViewportRevoked(listener: (terminalKey: string, revoked: boolean) => void): MobileDisposable {
		this.viewportRevokedListeners.add(listener);
		return { dispose: () => { this.viewportRevokedListeners.delete(listener); } };
	}

	/**
	 * ［再び合わせる］。いまの申告を reclaim 付きで送り、PC に戻された印を外してもらう。寸法が無いとき
	 * （いま申告していない）も reclaim だけは必ず送る（送らないと PC の印が残り、次の申告も使われない）。
	 */
	reclaimTerminalViewport(terminalKey: string): void {
		if (!this.revokedViewportTerminals.delete(terminalKey)) {
			return;
		}
		for (const listener of this.viewportRevokedListeners) {
			listener(terminalKey, false);
		}
		void this.sendTerm(terminalKey, { t: 'viewport', ...this.terminalViewportFields(), reclaim: true });
	}

	/**
	 * ターミナルの同期ストリームを購読する。購読時点のリプレイキャッシュ
	 * （最後のsnapshot＋後続data）を同期的に再生してから、以後のライブイベントを流す。
	 */
	subscribeTerminal(terminalKey: string, listener: (ev: TermStreamEvent) => void): () => void {
		const stream = this.ensureTermStream(terminalKey);
		stream.listeners.add(listener);
		if (stream.cache) {
			for (const ev of stream.cache.events) {
				listener(ev);
			}
		}
		return () => {
			stream.listeners.delete(listener);
		};
	}

	private termEpochCounter = 0;
	private readonly termStreams = new Map<string, TermStreamState>();

	private ensureTermStream(terminalKey: string): TermStreamState {
		let stream = this.termStreams.get(terminalKey);
		if (!stream) {
			stream = { epoch: 0, lastSeq: undefined, unackedChars: 0, listeners: new Set(), cache: undefined, rendererTarget: undefined };
			this.termStreams.set(terminalKey, stream);
		}
		return stream;
	}

	/**
	 * Interrupt the exact OpenCode session through its API; never send Ctrl+C to its prompt. When OpenCode has already
	 * exited (no session on the PC, or the PC answers `agent-exited`), the Ctrl+C goes to the shell left in the terminal.
	 */
	private async interruptOpenCodeAgent(terminalKey: string, sendToShell: () => Promise<boolean>): Promise<boolean> {
		const chat = this.state.agentChats.get(terminalKey);
		if (chat?.none === true) {
			return sendToShell();
		}
		if (!this.isLiveAvailable() || !agentInterruptsViaApi(chat?.agent) || chat?.capabilities?.agentActions !== true) {
			return false;
		}
		const result = await this.sendAgentActionResult(terminalKey, { t: 'action/interrupt', token: this.agentToken(terminalKey), epoch: chat.epoch }, 30_000);
		if (result.status === 'rejected' && result.code === AGENT_OPENCODE_EXITED_CODE) {
			return sendToShell();
		}
		return result.status === 'accepted';
	}

	/** ターミナルへ入力を送る。 */
	sendInput(terminalKey: string, data: string): Promise<boolean> {
		if (data === '\u0003' && agentInterruptsViaApi(this.state.agentChats.get(terminalKey)?.agent)) { return this.interruptOpenCodeAgent(terminalKey, () => this.sendTerm(terminalKey, { t: 'input', data })); }
		return this.sendTerm(terminalKey, { t: 'input', data });
	}

	/**
	 * TUI（代替スクリーン）上のスワイプによるスクロール要求。
	 *
	 * durable な操作にはしない。スクロールは「失っても構わないが、遅れて届いてはいけない」
	 * 入力で、アウトボックスへ積むと (1) 上限256に達して本来の入力まで止まる
	 * (2) 再接続時に過去の矢印キーがまとめて再送され、当時とは別の状態のTUIへ流れ込む、
	 * という壊れ方をする。届かなければ指を動かし直せば済む。
	 */
	scrollTerminal(terminalKey: string, dir: 'up' | 'down', lines: number): void {
		void this.sendTerm(terminalKey, { t: 'scroll', dir, lines }, false);
	}

	sendLiveInput(terminalKey: string, data: string): boolean {
		if (data === '\u0003' && agentInterruptsViaApi(this.state.agentChats.get(terminalKey)?.agent) && this.state.agentChats.get(terminalKey)?.none !== true) {
			if (!this.isLiveAvailable()) { return false; }
			// 停止を頼んだ後で OpenCode がもう終わっていたと分かったら、Ctrl+C は下と同じ確かめ方でシェルへ渡す
			void this.interruptOpenCodeAgent(terminalKey, async () => this.sendLiveInputToTerminal(terminalKey, data));
			return true;
		}
		return this.sendLiveInputToTerminal(terminalKey, data);
	}

	private sendLiveInputToTerminal(terminalKey: string, data: string): boolean {
		const rendererTarget = this.rendererTargetFor(terminalKey);
		// legacy TUI fallbackのキー列は遅延配送しない。durable outbox処理が先行中なら
		// 新しいinteractionへ誤注入するよりfail closedで呼び出し側に再試行させる。
		if (this.terminalOperationDispatchDepth !== 0 || !this.isLiveAvailable() || this.outboxReplayEpoch !== this.state.workspace?.desktopEpoch || rendererTarget === undefined) {
			return false;
		}
		void this.sendTerm(terminalKey, { t: 'input', data }, false, rendererTarget, this.agentInputContextFor(terminalKey));
		return true;
	}

	/**
	 * 矢印キーをセマンティック名で送る。PC側が端末モード（application cursor keys）に
	 * 合わせて CSI / SS3 へエンコードする（vim / less 等で矢印が効かない問題の対策）。
	 * data には同じ操作の生シーケンスも併載する。
	 */
	sendArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left'): void {
		void this.sendTerm(terminalKey, { t: 'input', data: ARROW_KEY_SEQUENCES[key], key });
	}

	/**
	 * ターミナルへ打鍵をそのまま送る（ライブ入力の1打鍵・キーの列の Esc や Ctrl など。Q144 A）。
	 *
	 * durable な操作にはしない。アウトボックスへ積むと、切断中の打鍵が再接続のときにまとめて再送され、そのときの
	 * 別のプロンプトへ流れ込む（Enter まで押していると古い入力が実行される）。つながっていなければ送らずに false を
	 * 返す（届かなかった打鍵は捨てる）。呼び出し側は false のとき入力欄を作り直し、PC に届いていない文字を前提に
	 * 続きを写さない。送るのは durable な操作と同じ列なので、先に積んだ操作を追い越さない。
	 * `sendLiveInput`（エージェントの操作のキー列）と違い、durable な操作が保存を待っている間も捨てずに列で待つ。
	 */
	sendLiveKeys(terminalKey: string, data: string): Promise<boolean> {
		if (data === '\u0003' && agentInterruptsViaApi(this.state.agentChats.get(terminalKey)?.agent)) { return this.interruptOpenCodeAgent(terminalKey, () => this.sendTerm(terminalKey, { t: 'input', data }, false)); }
		return this.sendTerm(terminalKey, { t: 'input', data }, false);
	}

	/** 矢印キーを {@link sendLiveKeys} と同じく durable にせずに送る（届かなければ false）。 */
	sendLiveArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left'): Promise<boolean> {
		return this.sendTerm(terminalKey, { t: 'input', data: ARROW_KEY_SEQUENCES[key], key }, false);
	}

	/**
	 * コンポーザーからのテキスト入力を送る。PC側は bracketed paste モード中なら
	 * ESC[200~...ESC[201~ で包み、複数行テキストが1行目で実行されるのを防ぐ。
	 * execute=true で末尾にEnterを付けて実行する。data には改行をEnterへ正規化した
	 * 生入力も併載する。
	 */
	sendTextInput(terminalKey: string, text: string, execute: boolean): Promise<boolean> {
		const normalized = text.replace(/\r?\n/g, '\r');
		const fallback = execute && !normalized.endsWith('\r') ? normalized + '\r' : normalized;
		return this.sendTerm(terminalKey, { t: 'input', data: fallback, text, execute });
	}

	/** session検証付きAgent Action。 */
	sendAgentMessage(terminalKey: string, text: string, sendId?: string): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (chat === undefined || chat.none || chat.capabilities?.agentActions !== true) {
			return Promise.resolve({ status: 'rejected', message: 'エージェントセッションを準備中です。少し待ってから再送してください。' });
		}
		return this.sendAgentActionResult(terminalKey, {
			t: 'action/sendMessage', token: this.agentToken(terminalKey), epoch: chat.epoch, text,
			...(sendId !== undefined ? { sendId } : {}),
		}, undefined, text.trimStart().startsWith('/') ? text : undefined);
	}

	// 回答系は sendAgentMessage と同じく理由付きの結果を返す。boolean だけを返していた頃は、
	// 接続断・対象変更・PC側の stale-interaction のどれで失敗しても画面上は「押したのに
	// 何も起きない」としか見えず、ユーザーが切り分けられなかった。
	answerAgentQuestion(terminalKey: string, interactionId: string, answers: readonly AgentQuestionAnswer[]): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (chat?.capabilities?.agentActions !== true) {
			return Promise.resolve({ status: 'rejected', message: 'エージェントセッションを準備中です。少し待ってから試してください。' });
		}
		if (chat.interaction?.kind !== 'question' || chat.interaction.id !== interactionId) {
			return Promise.resolve({ status: 'rejected', message: '回答の対象が変わりました。最新の内容を確認してください。' });
		}
		return this.watchAnsweredInteraction(terminalKey, interactionId, this.sendAgentActionResult(terminalKey, {
			t: 'action/answerQuestion', token: this.agentToken(terminalKey), epoch: chat.epoch, interactionId, answers,
		}, 60_000));
	}

	/**
	 * 「質問に答えずに話す」（`agent.question.chat.v1`）。全問を取り下げる。`response` があればそれを返事として渡し、無ければ
	 * 途中までの回答（`answers`、未回答は null）とメモを添えて「何を確かめたいか」を聞き返してもらう。
	 */
	clarifyAgentQuestion(terminalKey: string, interactionId: string, response: string | undefined, answers: readonly (AgentQuestionAnswer | null)[]): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (chat?.capabilities?.agentActions !== true) {
			return Promise.resolve({ status: 'rejected', message: 'エージェントセッションを準備中です。少し待ってから試してください。' });
		}
		if (chat.interaction?.kind !== 'question' || chat.interaction.id !== interactionId) {
			return Promise.resolve({ status: 'rejected', message: '回答の対象が変わりました。最新の内容を確認してください。' });
		}
		const text = response?.trim();
		return this.watchAnsweredInteraction(terminalKey, interactionId, this.sendAgentActionResult(terminalKey, {
			t: 'action/clarifyQuestion', token: this.agentToken(terminalKey), epoch: chat.epoch, interactionId,
			...(text !== undefined && text.length > 0 ? { response: text } : answers.length > 0 ? { answers } : {}),
		}, 60_000));
	}

	/**
	 * 承認に答える。`option` は画面の番号付きの選択肢（`opt:<n>`、W2-21）で答えるときだけ付ける（押したときの文言と、
	 * 選択肢を読んだときの確認の見出しまでの指紋）。PC は送る直前に画面が同じ確認で、その番号が同じ文言かを確かめ、
	 * 違えば送らずに断る。
	 */
	/**
	 * 承認に答える。`denyMessage` は拒否（`no`）に添える指示（`agent.approval.detail.v1`。承認の `answerVia: 'mod'` のときだけ）。
	 */
	answerAgentApproval(terminalKey: string, interactionId: string, choice: string, option?: { readonly label: string; readonly promptHash?: string }, denyMessage?: string, plain?: boolean): Promise<AgentMessageSendResult> {
		const optionLabel = option?.label;
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (chat?.capabilities?.agentActions !== true) {
			return Promise.resolve({ status: 'rejected', message: 'エージェントセッションを準備中です。少し待ってから試してください。' });
		}
		if (chat.interaction?.kind !== 'approval' || chat.interaction.id !== interactionId) {
			return Promise.resolve({ status: 'rejected', message: '確認の対象が変わりました。最新の内容を確認してください。' });
		}
		const screenOption = /^opt:[1-9]$/.test(choice) && optionLabel !== undefined && optionLabel.length > 0 && optionLabel.length <= 500;
		const choiceIsValid = screenOption || (chat.interaction.choices !== undefined
			? chat.interaction.choices.some(candidate => candidate.id === choice)
			: choice === 'yes' || choice === 'no');
		if (!choiceIsValid) {
			return Promise.resolve({ status: 'rejected', message: 'この選択肢は送信できません' });
		}
		// 制御文字（改行とタブ以外）は送らない（PC も同じ関数で除く）
		const message = denyMessage !== undefined ? paradisSanitizeApprovalInstruction(denyMessage) : undefined;
		if (denyMessage !== undefined && denyMessage.length > PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT) {
			return Promise.resolve({ status: 'rejected', message: `指示が長すぎます。添付した画像のパスも含めて ${PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT.toLocaleString('en-US')} 字までにしてください` });
		}
		if (denyMessage !== undefined && (choice !== 'no' || chat.interaction.answerVia !== 'mod' || message === undefined || message.length === 0
			|| !this.hasPcCapability(PcCapability.AgentApprovalDetail))) {
			return Promise.resolve({ status: 'rejected', message: '指示を添えて拒否できません。拒否だけを送るか、PC の画面で回答してください。' });
		}
		return this.watchAnsweredInteraction(terminalKey, interactionId, this.sendAgentActionResult(terminalKey, {
			t: 'action/answerApproval', token: this.agentToken(terminalKey), epoch: chat.epoch, interactionId, choice,
			...(screenOption ? { optionLabel, ...(option?.promptHash !== undefined && /^[0-9a-f]{40}$/.test(option.promptHash) ? { promptHash: option.promptHash } : {}) } : {}),
			...(message !== undefined ? { message } : {}),
			// 普通の許可の行だけを選ばせる（通知の計画の確認の「承認」。編集を自動で受け入れる行を選ばない）
			...(plain === true && choice === 'yes' ? { plain: true } : {}),
		}, 60_000));
	}

	/**
	 * 送った回答のカードが、しばらくしても残っていたら、会話と一覧を PC から取り直す。
	 *
	 * カードが消えるのは、PC が「回答待ちが終わった」と知らせる差分（本文の無い delta）を受けたときだけで、その 1 通を
	 * 取りこぼすと、次の発言が届くまで手元のカードと「質問」「許可待ち」の表示が残る。取り直して PC の今の状態に合わせる
	 * （PC でも残っていれば、カードは残る）。PC の返事が来ない（受け付けたかも分からない）ときも取り直す。PC が断ったら
	 * やめる。確かめは送ってから {@link ANSWERED_INTERACTION_RECHECK_MS} の各時点で 1 回ずつ。
	 */
	private watchAnsweredInteraction(terminalKey: string, interactionId: string, sending: Promise<AgentMessageSendResult>): Promise<AgentMessageSendResult> {
		const key = `${terminalKey}\0${interactionId}`;
		const stop = () => {
			this.answeredInteractionChecks.get(key)?.forEach(clearTimeout);
			this.answeredInteractionChecks.delete(key);
		};
		stop();
		this.answeredInteractionChecks.set(key, ANSWERED_INTERACTION_RECHECK_MS.map((delay, index) => setTimeout(() => {
			if (this.state.agentChats.get(terminalKey)?.interaction?.id !== interactionId) {
				stop();
				return;
			}
			if (index === ANSWERED_INTERACTION_RECHECK_MS.length - 1) {
				this.answeredInteractionChecks.delete(key);
			}
			if (this.attachedAgents.has(terminalKey)) {
				this.sendAgentAttach(terminalKey);
			}
			this.requestState();
		}, delay)));
		return sending.then(result => {
			if (result.status === 'rejected') {
				stop();
			}
			return result;
		});
	}

	// 回答系と同じく理由付きで返す。ここは「Claude Codeが入力待ちの時だけ変更できます」という
	// 最も説明が要る失敗が起きる経路で、boolean だけだと固定文言しか出せない。
	updateClaudeSetting(terminalKey: string, setting: 'model' | 'effort', value: string): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (!agentHasModelControl(chat?.agent) || chat?.capabilities?.claudeSettings !== true) {
			return Promise.resolve({ status: 'rejected', message: 'このセッションでは設定を変更できません' });
		}
		if (chat.interaction !== undefined) {
			return Promise.resolve({ status: 'rejected', message: '質問や許可への回答が先に必要です' });
		}
		// `opus[1m]` のような `[1m]` 付きの別名は、受け付ける PC（agent.panel.v1 と同じ版）にだけ送る
		const valuePattern = this.hasPcCapability(PcCapability.AgentPanel) ? /^[A-Za-z0-9._:-]{1,200}(?:\[[a-z0-9]{1,8}\])?$/ : /^[A-Za-z0-9._:-]{1,200}$/;
		if (!valuePattern.test(value)) {
			return Promise.resolve({ status: 'rejected', message: '指定された値は送信できません' });
		}
		return this.sendAgentActionResult(terminalKey, {
			t: 'action/claudeSetting', token: this.agentToken(terminalKey), epoch: chat.epoch, setting, value,
		});
	}

	/**
	 * PC で開いている画面（`/config` など）を Esc で閉じる（agent.panel.v1。入力欄の上の帯の「閉じる」）。PC は打つ直前に
	 * 画面が開いているかを確かめ、作業中や承認・質問を待っているときは断る。
	 */
	closeAgentPanel(terminalKey: string): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC との接続が切れています' });
		}
		if (!agentHasPanel(chat?.agent) || chat?.panel === undefined || !this.hasPcCapability(PcCapability.AgentPanel)) {
			return Promise.resolve({ status: 'rejected', message: 'PC で開いている画面はありません' });
		}
		return this.sendAgentActionResult(terminalKey, { t: 'action/closePanel', token: this.agentToken(terminalKey), epoch: chat.epoch }, 15_000);
	}

	requestAgentActivityDetail(terminalKey: string, activityId: string): Promise<AgentActivityDetailMessage[]> {
		const chat = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		// サブエージェントの会話か、Advisor の平文の返答（同じ要求で PC に頼む）
		const known = chat?.activity?.agents.some(agent => agent.id === activityId && agent.role === 'subagent') === true
			|| chat?.activity?.advisors?.some(advisor => advisor.id === activityId && advisor.outcome === 'text') === true;
		if (!this.isLiveAvailable() || rendererTarget === undefined || chat === undefined || terminal === undefined || !known) {
			return Promise.reject(new Error('SubAgent が見つかりません'));
		}
		const requestId = `${this.requestPrefix}-agent-detail-${this.requestCounter++}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingActivityDetails.delete(requestId);
				reject(new Error('SubAgent 詳細の取得がタイムアウトしました'));
			}, 15_000);
			this.pendingActivityDetails.set(requestId, { terminalKey, rendererTarget, activityId, resolve, reject, timer });
			this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'activity-detail', id: terminal.id, token: this.agentToken(terminalKey), requestId, epoch: chat.epoch, activityId })));
		});
	}

	/**
	 * ツール出力の全文を取り寄せる（タイムラインでステップを展開したときだけ呼ぶ）。
	 * PC側は切り詰め時に退避した全文を返す。保持期限を過ぎていればエラーになるので、
	 * 呼び出し側は切り詰め表示のままにする。
	 */
	requestAgentToolFullText(terminalKey: string, rev: number): Promise<string> {
		const chat = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || chat === undefined || terminal === undefined) {
			return Promise.reject(new Error('PC へ再接続してから開いてください'));
		}
		const requestId = `${this.requestPrefix}-tool-full-${this.requestCounter++}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingToolFulls.delete(requestId);
				reject(new Error('全文の取得がタイムアウトしました'));
			}, 15_000);
			this.pendingToolFulls.set(requestId, { terminalKey, rendererTarget, rev, resolve, reject, timer });
			this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'tool-full', id: terminal.id, token: this.agentToken(terminalKey), requestId, epoch: chat.epoch, rev })));
		});
	}

	/**
	 * ツール結果に含まれていた画像を取り寄せる（ステップを展開したときだけ呼ぶ）。
	 * PC側は transcript を読み直さず、退避しておいた実体だけを返す。全文より1件が大きいので
	 * タイムアウトも長めに取る。保持期限切れはエラーになるので、呼び出し側は枠だけ残す。
	 */
	requestAgentToolImage(terminalKey: string, rev: number, index: number): Promise<AgentToolImage> {
		const chat = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || chat === undefined || terminal === undefined) {
			return Promise.reject(new Error('PC へ再接続してから開いてください'));
		}
		const requestId = `${this.requestPrefix}-tool-image-${this.requestCounter++}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingToolImages.delete(requestId);
				reject(new Error('画像の取得がタイムアウトしました'));
			}, 30_000);
			this.pendingToolImages.set(requestId, { terminalKey, rendererTarget, rev, index, resolve, reject, timer });
			this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'tool-image', id: terminal.id, token: this.agentToken(terminalKey), requestId, epoch: chat.epoch, rev, index })));
		});
	}

	/**
	 * バックグラウンドのシェルの出力の末尾を取り寄せる（agent.shells.v1。シートを開いている間だけ呼ぶ）。
	 * 送るのはシェルの ID だけで、PC は transcript で覚えたファイルだけを読む。
	 */
	async requestAgentShellOutput(terminalKey: string, shellIds: readonly string[], lines: number): Promise<{ readonly outputs: ReadonlyMap<string, AgentShellOutput>; readonly readAt?: number }> {
		const chat = this.state.agentChats.get(terminalKey);
		if (chat === undefined || chat.shells === undefined || shellIds.length === 0) {
			throw new Error('シェルが見つかりません');
		}
		const reply = parseShellOutputReply(await this.requestAgentReply(terminalKey, { t: 'shell-output', epoch: chat.epoch, shellIds: shellIds.slice(0, 20), lines }, 'shell-output'));
		if (reply === undefined) {
			throw new Error('出力の応答が不正です');
		}
		if (reply.error !== undefined) {
			if (reply.error === 'busy') {
				throw new ShellOutputBusyError();
			}
			throw new Error(reply.error === 'unavailable' ? 'この PC からは出力を読めません' : 'セッションが変わりました');
		}
		return reply;
	}

	/** バックグラウンドのシェルを止める（PC が Claude Mods の TaskStop を呼ぶ。agent.shells.v1）。 */
	stopAgentShell(terminalKey: string, shellId: string): Promise<AgentMessageSendResult> {
		const chat = this.state.agentChats.get(terminalKey);
		if (chat?.shellsAccess?.stop !== true || chat.shells?.some(shell => shell.id === shellId && isShellStoppable(shell)) !== true) {
			return Promise.resolve({ status: 'rejected', message: 'このシェルはここからは止められません' });
		}
		return this.sendAgentActionResult(terminalKey, { t: 'action/stopShell', token: this.agentToken(terminalKey), epoch: chat.epoch, shellId }, 30_000);
	}

	/**
	 * agent チャネルへ要求を送り、同じ `requestId` の `replyType` の返事の本文で resolve する（W2-21 以降の新しい種類の
	 * 送信口）。返事の中身の検査は呼び出し側で行う。切断・PC 画面の再接続・時間切れでは reject する。
	 */
	requestAgentReply(terminalKey: string, body: { readonly t: string; readonly [key: string]: unknown }, replyType: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
		const chat = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || chat === undefined || terminal === undefined) {
			return Promise.reject(new Error('PC へ再接続してから開いてください'));
		}
		const requestId = `${this.requestPrefix}-agent-reply-${this.requestCounter++}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingAgentReplies.delete(requestId);
				reject(new Error('PC からの応答がありませんでした'));
			}, timeoutMs);
			this.pendingAgentReplies.set(requestId, { terminalKey, rendererTarget, replyType, resolve, reject, timer });
			this.client?.send('agent', encoder.encode(JSON.stringify({ ...body, id: terminal.id, token: this.agentToken(terminalKey), requestId })));
		});
	}

	/** {@link requestAgentReply} の返事なら渡して true。 */
	private settleAgentReply(terminalKey: string, rendererTarget: string, msg: Record<string, unknown>): boolean {
		const requestId = msg['requestId'];
		const pending = typeof requestId === 'string' ? this.pendingAgentReplies.get(requestId) : undefined;
		if (pending === undefined || pending.replyType !== msg['t'] || pending.terminalKey !== terminalKey || pending.rendererTarget !== rendererTarget) {
			return false;
		}
		clearTimeout(pending.timer);
		this.pendingAgentReplies.delete(requestId as string);
		pending.resolve(msg);
		return true;
	}

	private rejectAgentReplies(message: string, filter: (pending: { readonly terminalKey: string; readonly rendererTarget: string }) => boolean): void {
		for (const [requestId, pending] of this.pendingAgentReplies) {
			if (filter(pending)) {
				clearTimeout(pending.timer);
				this.pendingAgentReplies.delete(requestId);
				pending.reject(new Error(message));
			}
		}
	}

	private sendAgentActionResult(terminalKey: string, body: Record<string, unknown>, timeoutMs = 30_000, slashText?: string): Promise<AgentMessageSendResult> {
		if (!this.isLiveAvailable()) {
			return Promise.resolve({ status: 'rejected', message: 'PC へ再接続してから操作してください' });
		}
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (terminal === undefined || rendererTarget === undefined) {
			return Promise.resolve({ status: 'rejected', message: 'PC 画面の再接続が完了してから再送してください' });
		}
		const requestId = `${this.requestPrefix}-agent-action-${this.requestCounter++}`;
		return new Promise(resolve => {
			const timer = setTimeout(() => {
				if (this.pendingAgentActions.delete(requestId)) {
					resolve({ status: 'rejected' });
				}
			}, timeoutMs);
			this.pendingAgentActions.set(requestId, { terminalKey, rendererTarget, resolve, timer, ...(slashText !== undefined ? { slashText } : {}) });
			this.client?.send('agent', encoder.encode(JSON.stringify({ ...body, id: terminal.id, requestId })));
		});
	}

	private rememberAcceptedSlashSend(requestId: string, terminalKey: string, text: string): void {
		const now = Date.now();
		for (const [candidate, entry] of this.acceptedSlashSends) {
			if (now - entry.at > 60_000) {
				this.acceptedSlashSends.delete(candidate);
			}
		}
		this.acceptedSlashSends.set(requestId, { terminalKey, text, at: now });
	}

	/**
	 * 受け付けた後で届いた断り（`late: true`。キーで送った Claude Code のスラッシュコマンドへの `Unknown command`）。
	 * 受け付けたときの文を覚えていれば、会話の状態に載せて入力欄へ戻させる。
	 */
	private handleLateSlashRejection(terminalKey: string, requestId: string, status: unknown, code: unknown, message: unknown): void {
		if (status !== 'rejected' || code !== AGENT_SLASH_COMMAND_REJECTED_CODE) {
			return;
		}
		const reason = typeof message === 'string' ? message.slice(0, 500) : 'エージェントがこのコマンドを実行しませんでした';
		// 受け付けより先に届いた（届く順は保証されない）: 待っている送信を断りで終える。入力欄は断りとして文を戻す
		const pending = this.pendingAgentActions.get(requestId);
		if (pending !== undefined && pending.terminalKey === terminalKey) {
			clearTimeout(pending.timer);
			this.pendingAgentActions.delete(requestId);
			pending.resolve({ status: 'rejected', code: AGENT_SLASH_COMMAND_REJECTED_CODE, message: reason });
			return;
		}
		const sent = this.acceptedSlashSends.get(requestId);
		const chat = this.state.agentChats.get(terminalKey);
		if (sent === undefined) {
			// まだ送っていない・受け付けが来る前に待ちが消えた: 少しだけ覚えておき、受け付けが来たら断りに差し替える
			this.rememberEarlyLateRejection(requestId, terminalKey, reason);
			return;
		}
		if (sent.terminalKey !== terminalKey || chat === undefined) {
			return;
		}
		this.acceptedSlashSends.delete(requestId);
		this.state.agentChats.set(terminalKey, {
			...chat,
			slashRejection: { requestId, text: sent.text, message: reason },
		});
		this.emit({ agentChats: true });
	}

	private rememberEarlyLateRejection(requestId: string, terminalKey: string, message: string): void {
		const now = Date.now();
		for (const [candidate, entry] of this.earlyLateRejections) {
			if (now - entry.at > EARLY_LATE_REJECTION_MS) {
				this.earlyLateRejections.delete(candidate);
			}
		}
		this.earlyLateRejections.set(requestId, { terminalKey, message, at: now });
	}

	/** 受け付けより先に届いていた遅い断り（{@link EARLY_LATE_REJECTION_MS} 以内のもの）を取り出す。 */
	private takeEarlyLateRejection(requestId: string, terminalKey: string): string | undefined {
		const entry = this.earlyLateRejections.get(requestId);
		this.earlyLateRejections.delete(requestId);
		return entry !== undefined && entry.terminalKey === terminalKey && Date.now() - entry.at <= EARLY_LATE_REJECTION_MS ? entry.message : undefined;
	}

	/** 入力欄が {@link AgentChatState.slashRejection} を受け取った（理由を出して文を戻した）。 */
	clearAgentSlashRejection(terminalKey: string, requestId: string): void {
		const chat = this.state.agentChats.get(terminalKey);
		if (chat?.slashRejection?.requestId !== requestId) {
			return;
		}
		const { slashRejection: _handled, ...rest } = chat;
		this.state.agentChats.set(terminalKey, rest);
		this.emit({ agentChats: true });
	}

	private cancelPendingAgentActions(): void {
		for (const pending of this.pendingAgentActions.values()) {
			clearTimeout(pending.timer);
			pending.resolve({ status: 'rejected' });
		}
		this.pendingAgentActions.clear();
		for (const pending of this.pendingActivityDetails.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error('接続が切断されました'));
		}
		this.pendingActivityDetails.clear();
		for (const pending of this.pendingToolFulls.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error('接続が切断されました'));
		}
		this.pendingToolFulls.clear();
		for (const pending of this.pendingToolImages.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error('接続が切断されました'));
		}
		this.pendingToolImages.clear();
		this.rejectAgentReplies('接続が切断されました', () => true);
	}

	/** PC側に新規ターミナルを作成する（ws指定でそのリポジトリをcwdに）。 */
	createTerminal(ws?: string): void {
		const workspace = ws !== undefined ? this.state.workspace?.workspaces.find(item => item.id === ws) : this.state.workspace?.workspaces[0];
		const desktop = this.state.workspace;
		if (workspace === undefined || desktop === undefined) {
			return;
		}
		void this.sendTerminalOperation({
			protocolVersion: this.wireProtocolVersion,
			desktopEpoch: desktop.desktopEpoch,
			t: 'create',
			windowId: workspace.windowId,
			ws: workspace.sourceId,
		});
	}

	/** ターミナル名を変更する。表示更新はPC側の権威的なstate再送で確定する。 */
	renameTerminal(terminalKey: string, title: string): void {
		void this.sendTerm(terminalKey, { t: 'rename', title });
	}

	/**
	 * ターミナルを削除する。PC側の実インスタンスも閉じる（instance.dispose）破壊的操作のため、
	 * 呼び出し側（ホーム長押しメニュー）で確認ダイアログを経てから呼ぶ想定。
	 * 表示更新はPC側の権威的なstate再送で確定する。
	 */
	closeTerminal(terminalKey: string): void {
		void this.sendTerm(terminalKey, { t: 'close' });
	}

	/**
	 * エージェントの「レビュー」状態を確認済みにする（ホームのステータスバッジタップ）。
	 * PC側のフォーカス中自動既読と同じ経路を通り、関連通知のdismissも走る。
	 * 表示更新はPC側の権威的なstate再送で確定する。
	 */
	/** 確認済みを PC へ送る。送る列に載せられなかった（未確認の操作が多い・ターミナルが無い）ら false。 */
	ackAgentStatus(terminalKey: string): Promise<boolean> {
		return this.sendTerm(terminalKey, { t: 'ackStatus' });
	}

	/**
	 * 現在の状態スナップショットを要求する。
	 * `stateEncoding` は圧縮の交渉。**PCは要求されたときだけ圧縮する**（この申告を知らない
	 * 旧アプリへ gzip を送ると、JSON.parse の例外が握り潰されてホームが空のまま固まるため）。
	 */
	requestState(full = false): void {
		// 版と、受け入れる PC の最低版・このアプリの機能を広告する（W2-17。旧PCは知らない項目を読まない）。
		// この接続で全量を受け取った後は、手元の版を `known` で添える。PC は変わっていなければ全量の代わりに
		// `unchanged` を返す（state.unchanged.v1。25 秒ごとの生存確認で毎回全量を送らせない。設計 4 章 #14）
		const workspace = this.state.workspace;
		const known = !full && this.state.sessionProtocolReady && workspace?.complete === true && this.hasPcCapability(PcCapability.StateUnchanged)
			? { known: { desktopEpoch: workspace.desktopEpoch, revision: workspace.revision } }
			: {};
		this.client?.send('state', encoder.encode(JSON.stringify({ ...stateRequestFields(), stateEncoding: JSON_GZIP_RESPONSE_ENCODING, ...known })));
	}

	/**
	 * PC が「手元の State から変わっていない」と答えた（state.unchanged.v1）。手元の版と一致すれば、同じ版の
	 * 全量を受け取ったときと同じ後処理をする。一致しなければ（取り違え・途中で変わった）全量を求め直す。
	 */
	private applyUnchangedState(desktopEpoch: unknown, revision: unknown): void {
		const workspace = this.state.workspace;
		if (!this.state.sessionProtocolReady || workspace?.complete !== true || workspace.desktopEpoch !== desktopEpoch || workspace.revision !== revision) {
			this.requestState(true);
			return;
		}
		this.stateFramesReceived++;
		this.state.pcOnline = true;
		this.emit();
		this.reconcileTerminalOperationOutbox(workspace.desktopEpoch);
		this.refreshWarmLeaseTargets();
		this.replayResumeFrames();
	}

	private resumeLiveSessionSubscriptions(): void {
		const resends = this.speculativeAgentAttaches.takeResends(this.attachedAgents.keys(), key => this.rendererTargetFor(key), key => this.attachedAgentTargets.get(key));
		for (const terminalKey of resends) {
			this.sendAgentAttach(terminalKey);
		}
		for (const [terminalKey, stream] of this.termStreams) {
			if (this.wantsTerminal(terminalKey, stream)) {
				this.attachTerminal(terminalKey);
			}
		}
		if (this.lastNotifyPrefs !== undefined) {
			// sendNotifyPrefs と同じワイヤ形式を使う（旧キーの扱いが1箇所に収まるように）。
			this.sendNotifyPrefs(this.lastNotifyPrefs);
		}
		for (const id of this.pendingNotificationDismissals) {
			this.sendNotificationDismissal(id);
		}
		// 預かりを送った後に同期を頼む（返事に自分の片付けが載れば、PC が受け取ったと分かる）。
		this.sendNotifyDismissSync();
	}

	/**
	 * PC の片付けの台帳のうち、最後に受け取った番号より後を頼む（notify.dismiss-sync.v1。持っていない PC には送らない）。
	 * つながっていなかった間に、ほかの端末や PC で片付いた通知を一覧と通知センターから消すため（Q242 A）。
	 */
	private sendNotifyDismissSync(): void {
		if (this.hasPcCapability(PcCapability.NotifyDismissSync)) {
			this.client?.send('notify', encodeNotifyDismissSync(this.notifyDismissOutbox.cursor));
		}
	}

	/**
	 * ファイルから読んだ預かりと同期の印を取り込む（起動時に 1 回。appState が呼ぶ）。読み込みより前に預かったものは残す。
	 * 取り込んだ預かりは、つながっていればすぐ送る（次につながったときにも送り直す）。
	 */
	restoreNotifyDismissOutbox(raw: string | null): void {
		const restored = parseNotifyDismissOutbox(raw, Date.now());
		let next: NotifyDismissOutboxState = { cursor: this.notifyDismissOutbox.cursor ?? restored.cursor, entries: restored.entries };
		for (const entry of this.notifyDismissOutbox.entries) {
			next = addNotifyDismissOutbox(next, entry);
		}
		this.notifyDismissOutbox = next;
		for (const entry of restored.entries) {
			if (this.pendingNotificationDismissals.has(entry.id)) {
				continue;
			}
			this.rememberNotificationDismissal(entry.id, entry.opened ? 'opened' : undefined, { restoring: true });
			if (this.isLiveAvailable()) {
				this.sendNotificationDismissal(entry.id);
			}
		}
		this.onNotifyDismissOutboxChanged?.();
	}

	/** 片付けの預かりと同期の印の、ファイルへ書く中身（いまの全体）。 */
	serializedNotifyDismissOutbox(): string {
		return serializeNotifyDismissOutbox(this.notifyDismissOutbox);
	}

	private setNotifyDismissOutbox(next: NotifyDismissOutboxState): void {
		if (next === this.notifyDismissOutbox) {
			return;
		}
		this.notifyDismissOutbox = next;
		this.onNotifyDismissOutboxChanged?.();
	}

	/** PC の片付けを一覧と通知センターに反映する（`dismissed`・`dismiss-log` の共通部分）。 */
	private applyPcDismissals(ids: readonly string[]): void {
		if (ids.length === 0) {
			return;
		}
		for (const id of ids) {
			this.pendingNotificationDismissals.delete(id);
		}
		this.setNotifyDismissOutbox(removeNotifyDismissOutbox(this.notifyDismissOutbox, ids));
		this.onNotifyHandled?.({ ids, tokens: [] });
		const done = new Set(ids);
		if (this.state.notifications.some(n => done.has(n.id))) {
			this.state.notifications = this.state.notifications.filter(n => !done.has(n.id));
			this.emit({ notifications: true });
		}
	}

	/**
	 * state の返信を待たずに agent の attach を先出しする（復帰の往復を2回から1回へ減らす）。
	 *
	 * 対象と token は前回のセッションで受け取った workspace から組む。アプリがバックグラウンドに
	 * いる間も手元に残っているので、state を待つ必要はない。対象が既に消えていた場合、PC側は
	 * `none` を返すか、token を解決できなければ保留の末に捨てるだけで害はない。
	 *
	 * **ターミナル(`term`)は投機送信しない。** そちらの送信は `outboxReplayEpoch` の確定を
	 * 要求し、それが決まるのは state 受信時なので、先に送ると操作台帳の再送順が壊れる。
	 */
	private sendSpeculativeAgentAttaches(): void {
		this.speculativeAgentAttaches.reset();
		for (const terminalKey of this.attachedAgents.keys()) {
			if (this.sendAgentAttach(terminalKey, true)) {
				this.speculativeAgentAttaches.add(terminalKey);
			}
		}
	}

	/**
	 * 今回の繋ぎ直しで先出しした attach（{@link sendSpeculativeAgentAttaches}）。state が届いた後の
	 * {@link resumeLiveSessionSubscriptions} は、同じ PC のウィンドウ宛てに先出し済みのものを送り直さない
	 * （送り直すと PC は先出しの分を捨てて同じ応答をもう一度作る。epoch が変わった直後なら全量の snapshot が 2 回届く）。
	 */
	private readonly speculativeAgentAttaches = new SpeculativeAgentAttaches();

	/**
	 * state 適用までの間に預かっていたフレームを、届いた順に流し直す。
	 *
	 * 取りこぼしがあったときは**1件も再生しない**。欠けたまま繋ぐと、画面は更新されている
	 * のに中身に穴が空き、しかもそれが分からないため。代わりに attach の記録を捨てて購読を
	 * やり直す（`attachTerminal` は毎回新しい epoch を採番するので再購読は常に安全）。
	 */
	private replayResumeFrames(): void {
		const drained = this.resumeFrames.drain();
		if (drained.overflowed) {
			// **この2つを同じ同期ブロックに置くこと。** 間に await を挟むと、記録だけ消えて
			// 再購読が走らない瞬間ができ、その画面はアプリを再起動するまで古いまま固まる。
			this.attachedAgentTargets.clear();
			try {
				this.resumeLiveSessionSubscriptions();
			} catch { /* 張り直せなくても、次の state 変化でもう一度機会がある */ }
			return;
		}
		for (const frame of drained.frames) {
			// **1件の失敗で残りを道連れにしない。** drain() は取り出した時点でキューを空に
			// するので、ここで例外が上へ抜けると残りは戻せず永久に失われる（しかもこの
			// 呼び出しは state 処理の「壊れたJSONを無視する」catch の内側にあるため、
			// 呼び出し側の後続処理まで巻き添えで飛ぶ）。
			try {
				this.handleFrame(frame);
			} catch { /* 1フレーム落ちても次の state と再attachで追いつく */ }
		}
	}

	/**
	 * 通知設定をPCへ同期する（notifyチャネル M→PC）。PC側はオフライン端末への
	 * APNsフォールバックプッシュの抑制判定に使う（設定画面参照）。
	 */
	sendNotifyPrefs(prefs: { agentDone: boolean; agentQuestion: boolean; suppressWhenPcFocused: boolean; includeContent: boolean }): void {
		this.lastNotifyPrefs = prefs;
		if (!this.isLiveAvailable()) {
			return;
		}
		// 「PC作業中は鳴らさない」は `pcFocusQuiet` で送り、旧キーには常に false を入れる。
		//
		// 旧PC（この設定を「バナーを出さない」ではなく「配信そのものを止める」と解釈する版）に
		// true を送ると、PCウィンドウにフォーカスがある限り通知がバナーも一覧も含めて完全に
		// 消える。アプリはApp Storeで自動更新される一方PCは手動更新なので、「新アプリ×旧PC」は
		// 普通に起こる。旧キーを false に固定しておけば、その組み合わせでは抑制が効かない
		// だけで済む（鳴りすぎる側＝安全側に倒れる）。
		this.client?.send('notify', encoder.encode(JSON.stringify({
			t: 'prefs',
			agentDone: prefs.agentDone,
			agentQuestion: prefs.agentQuestion,
			suppressWhenPcFocused: false,
			pcFocusQuiet: prefs.suppressWhenPcFocused,
			// 「通知に内容を含める」（notify.content.v1）。旧 PC は読まずに捨てる。PC はこの項目があることを
			// 「長押しの画面を描けるアプリ」の印にも使う（プッシュで Markdown の詳細を残す）。
			includeContent: prefs.includeContent,
		})));
	}

	private sendTerm(terminalKey: string, msg: { t: string; data?: string; dataEncoding?: string; key?: string; text?: string; execute?: boolean; epoch?: number; seq?: number; title?: string; viewCols?: number; viewRows?: number; reclaim?: boolean; dir?: 'up' | 'down'; lines?: number }, durableMutation = true, expectedRendererTarget?: string, expectedAgentInputContext?: string): Promise<boolean> {
		const workspace = this.state.workspace;
		if (workspace === undefined || !workspace.terminals.some(terminal => terminal.terminalKey === terminalKey)) {
			return Promise.resolve(false);
		}
		return this.sendTerminalOperation({
			protocolVersion: this.wireProtocolVersion,
			desktopEpoch: workspace.desktopEpoch,
			terminalKey,
			...msg,
		}, durableMutation, expectedRendererTarget, expectedAgentInputContext);
	}

	private sendTerminalOperation(body: Record<string, unknown>, durableMutation = true, expectedRendererTarget?: string, expectedAgentInputContext?: string): Promise<boolean> {
		if (this.resetting || this.operationOutboxScope === undefined || this.state.protocolError !== undefined) {
			return Promise.resolve(false);
		}
		const operationSeq = this.terminalOperationSeq++;
		const operationId = `${this.requestPrefix}-term-${this.operationRun}-${operationSeq}`;
		// 通信の計測: 入力を送ると決めてからソケットへ渡すまで（送り直し用の保存を含む）と、エコーまで
		const inputAt = body.t === 'input' ? appLinkMetrics.noteInput() : undefined;
		const payload = encoder.encode(JSON.stringify({
			...body,
			operationId,
			operationRun: this.operationRun,
			operationSeq,
		}));
		if (durableMutation && typeof body.t === 'string' && ['input', 'create', 'rename', 'close', 'ackStatus'].includes(body.t)) {
			if (this.terminalOperationOutbox.size >= MAX_TERMINAL_OPERATION_OUTBOX) {
				this.terminalOperationCapacityIssue = '未確認の操作が多いため、新しい操作を送信しませんでした。PC の状態を確認してからもう一度お試しください。';
				this.terminalOperationEnqueueIssue = this.terminalOperationCapacityIssue;
				this.refreshTerminalOperationIssue();
				this.emit();
				return Promise.resolve(false);
			}
			const operation = { operationRun: this.operationRun, operationSeq, payload, state: 'pending' as const, durable: false };
			this.terminalOperationOutbox.set(operationId, operation);
			this.operationOutboxDirty = true;
			return this.enqueueTerminalOperationDispatch(async () => {
				this.operationOutboxDirty = true;
				try {
					await this.persistTerminalOperationOutbox(() => {
						if (this.terminalOperationOutbox.get(operationId) === operation) {
							this.terminalOperationOutbox.delete(operationId);
						}
					});
					const hadEnqueueIssue = this.terminalOperationEnqueueIssue !== undefined || this.terminalOperationCapacityIssue !== undefined;
					this.terminalOperationEnqueueIssue = undefined;
					this.terminalOperationCapacityIssue = undefined;
					this.refreshTerminalOperationIssue();
					if (hadEnqueueIssue) {
						this.emit();
					}
					if (this.terminalOperationOutbox.get(operationId) === operation && operation.state === 'pending' && operation.durable && this.canDispatchTerminalOperation(operation, true)) {
						this.client?.send('term', payload);
						if (inputAt !== undefined) {
							appLinkMetrics.noteInputSent(inputAt);
						}
					}
					return true;
				} catch {
					this.terminalOperationEnqueueIssue = '操作を安全に保存できなかったため、PC へ送信しませんでした。入力内容を確認して、もう一度お試しください。';
					this.refreshTerminalOperationIssue();
					this.emit();
					return false;
				}
			});
		}
		if (this.isLiveAvailable()) {
			return this.enqueueTerminalOperationDispatch(() => {
				if ((expectedRendererTarget === undefined || (typeof body.terminalKey === 'string' && this.rendererTargetFor(body.terminalKey) === expectedRendererTarget))
					&& (expectedAgentInputContext === undefined || (typeof body.terminalKey === 'string' && this.agentInputContextFor(body.terminalKey) === expectedAgentInputContext))
					&& this.canDispatchTerminalOperation({ payload })) {
					this.client?.send('term', payload);
					if (inputAt !== undefined) {
						appLinkMetrics.noteInputSent(inputAt);
					}
					return true;
				}
				return false;
			});
		}
		return Promise.resolve(false);
	}

	private async resendTerminalOperationOutboxWithinDispatch(): Promise<void> {
		await this.operationOutboxWrite;
		for (const operation of [...this.terminalOperationOutbox.values()]
			.filter(operation => operation.state === 'pending' && operation.durable && this.canDispatchTerminalOperation(operation, true))
			.sort((a, b) => a.operationRun - b.operationRun || a.operationSeq - b.operationSeq)) {
			this.client?.send('term', operation.payload);
		}
	}

	private canDispatchTerminalOperation(operation: { readonly payload: Uint8Array }, allowAuthoritativeMissing = false): boolean {
		if (!this.isLiveAvailable() || this.outboxReplayEpoch === undefined) {
			return false;
		}
		try {
			const message = JSON.parse(decodeUtf8(operation.payload)) as { desktopEpoch?: unknown; t?: unknown; terminalKey?: unknown; windowId?: unknown; ws?: unknown };
			if (message.desktopEpoch !== this.outboxReplayEpoch) {
				return false;
			}
			const workspace = this.state.workspace;
			if (workspace === undefined) {
				return false;
			}
			if (message.t === 'create') {
				const targetWorkspace = typeof message.windowId === 'number' && typeof message.ws === 'string'
					? workspace.workspaces.find(candidate => candidate.windowId === message.windowId && candidate.sourceId === message.ws)
					: undefined;
				return targetWorkspace === undefined
					? allowAuthoritativeMissing && workspace.complete
					: workspace.renderers.some(renderer => renderer.windowId === targetWorkspace.windowId && renderer.ready);
			}
			const terminal = typeof message.terminalKey === 'string'
				? workspace.terminals.find(candidate => candidate.terminalKey === message.terminalKey)
				: undefined;
			return terminal === undefined
				? allowAuthoritativeMissing && workspace.complete
				: workspace.renderers.some(renderer => renderer.windowId === terminal.windowId
					&& renderer.rendererGeneration === terminal.rendererGeneration && renderer.ready);
		} catch {
			return false;
		}
	}

	/**
	 * ライブ系フレームを送れるか。
	 *
	 * `speculative` のときだけ「protocol交渉が済んでいる」条件を外す。これは**送信側だけの
	 * 緩和**で、受信側の不変条件は変えていない。安全な理由は2つ:
	 *  - 早く着いた応答は適用されず預かられ、v3 の state を適用した後でしか流れない
	 *  - 相手が v3 でなければ預かりごと捨てる（`resumeFrames.clear()`）
	 *
	 * それ以外の条件（接続・PC生存・protocolError なし・reset 中でない）は投機送信でも必要。
	 */
	private isLiveAvailable(speculative = false): boolean {
		return this.operationOutboxScope !== undefined && this.state.connection === 'online' && this.state.pcOnline
			&& (speculative || this.state.sessionProtocolReady) && this.state.protocolError === undefined && !this.resetting;
	}

	private agentInputContextFor(terminalKey: string): string {
		const chat = this.state.agentChats.get(terminalKey);
		const interaction = chat?.interaction;
		return JSON.stringify([
			chat !== undefined && !chat.none ? chat.epoch : null,
			interaction?.kind ?? null,
			interaction?.id ?? null,
		]);
	}

	private reconcileTerminalOperationOutbox(desktopEpoch: string): void {
		void this.enqueueTerminalOperationDispatch(async () => {
			if (this.resetting) {
				return;
			}
			if (this.outboxReplayEpoch === desktopEpoch) {
				try {
					if (this.operationOutboxDirty) {
						await this.persistTerminalOperationOutbox();
					}
					// 同じdesktop epochでもRenderer ready遷移後に保留操作を再評価する。
					await this.resendTerminalOperationOutboxWithinDispatch();
				} catch {
					this.setTerminalOperationStorageIssue('操作状態を安全に保存できなかったため、再送を停止しました。');
					this.emit();
				}
				return;
			}
			// 永続化が失敗した同じepochのStateで再試行できるよう、成功するまで確定しない。
			this.outboxReplayEpoch = undefined;
			let changed = false;
			for (const operation of this.terminalOperationOutbox.values()) {
				if (operation.state !== 'pending') {
					continue;
				}
				try {
					const payload = JSON.parse(decodeUtf8(operation.payload)) as { desktopEpoch?: unknown };
					if (payload.desktopEpoch !== desktopEpoch) {
						operation.state = 'unknown';
						this.operationOutboxDirty = true;
						changed = true;
					}
				} catch {
					operation.state = 'unknown';
					this.operationOutboxDirty = true;
					changed = true;
				}
			}
			this.refreshTerminalOperationIssue();
			try {
				if (changed || this.operationOutboxDirty) {
					await this.persistTerminalOperationOutbox();
				}
				this.outboxReplayEpoch = desktopEpoch;
				this.refreshTerminalOperationIssue();
				this.emit();
				await this.resendTerminalOperationOutboxWithinDispatch();
			} catch {
				this.setTerminalOperationStorageIssue('操作状態を安全に保存できなかったため、再送を停止しました。');
				this.emit();
			}
		});
	}

	private refreshTerminalOperationIssue(): void {
		const count = [...this.terminalOperationOutbox.values()].filter(operation => operation.state === 'unknown').length;
		this.state.unknownTerminalOperationCount = count;
		const unknownIssue = count > 0
			? `結果を確認できなかった操作が${count}件あります。PC の状態を確認し、必要な操作だけ手動でやり直してください。`
			: undefined;
		this.state.terminalOperationIssue = this.terminalOperationEnqueueIssue ?? this.terminalOperationStorageIssue ?? this.terminalOperationCapacityIssue ?? unknownIssue;
	}

	private setTerminalOperationStorageIssue(issue: string | undefined): void {
		this.terminalOperationStorageIssue = issue;
		this.refreshTerminalOperationIssue();
	}

	private handleTerminalOperationResult(operationId: string | undefined, status: string | undefined): void {
		if (typeof operationId !== 'string' || typeof status !== 'string') {
			return;
		}
		void this.enqueueTerminalOperationDispatch(async () => {
			if (this.resetting) {
				return;
			}
			const pending = this.terminalOperationOutbox.get(operationId);
			let changed = false;
			if (pending !== undefined && (status === 'outcome-unknown' || status === 'stale-epoch')) {
				pending.state = 'unknown';
				this.operationOutboxDirty = true;
				changed = true;
			} else if (pending !== undefined && ['accepted', 'terminal-not-found', 'failed', 'stale-renderer'].includes(status)) {
				this.terminalOperationOutbox.delete(operationId);
				this.operationOutboxDirty = true;
				changed = true;
			}
			if (changed) {
				this.refreshTerminalOperationIssue();
				try {
					await this.persistTerminalOperationOutbox();
				} catch {
					// memory上の保守的状態（unknown/削除）は維持する。同じIDの再出現はPC ledgerが
					// final/unknownを再応答し、PC再起動時はdesktopEpoch gateが再実行を止める。
					this.setTerminalOperationStorageIssue('操作結果を安全に保存できませんでした。再接続後に PC の状態を確認してください。');
				}
				this.emit();
			}
			if (status !== 'accepted') {
				this.requestState();
			}
		});
	}

	async discardUnknownTerminalOperations(): Promise<boolean> {
		return this.enqueueTerminalOperationDispatch(async () => {
			if (this.resetting) {
				return false;
			}
			const removed = [...this.terminalOperationOutbox].filter(([, operation]) => operation.state === 'unknown');
			if (removed.length === 0) {
				return true;
			}
			for (const [operationId] of removed) {
				this.terminalOperationOutbox.delete(operationId);
			}
			this.operationOutboxDirty = true;
			try {
				await this.persistTerminalOperationOutbox();
				this.refreshTerminalOperationIssue();
				this.emit();
				return true;
			} catch {
				for (const [operationId, operation] of removed) {
					this.terminalOperationOutbox.set(operationId, operation);
				}
				this.operationOutboxDirty = true;
				this.setTerminalOperationStorageIssue('結果不明の操作記録を削除できませんでした。もう一度お試しください。');
				this.emit();
				return false;
			}
		});
	}

	private enqueueTerminalOperationDispatch<T>(callback: () => T | Promise<T>): Promise<T> {
		this.terminalOperationDispatchDepth++;
		const run = this.terminalOperationDispatchChain.then(callback);
		const tracked = run.then(
			value => { this.terminalOperationDispatchDepth--; return value; },
			error => { this.terminalOperationDispatchDepth--; throw error; },
		);
		this.terminalOperationDispatchChain = tracked.then(() => undefined, () => undefined);
		return tracked;
	}

	private restoreTerminalOperationOutbox(candidates: readonly string[]): void {
		const key = this.operationOutboxKey;
		const scope = this.operationOutboxScope;
		if (key === undefined || scope === undefined) {
			return;
		}
		for (const encrypted of candidates) {
			try {
				const decoded = decodeUtf8(openNotify(key, fromB64(encrypted)));
				const parsed = JSON.parse(decoded) as { version?: unknown; pairingScope?: unknown; operations?: unknown };
				if (parsed.version !== 2 || parsed.pairingScope !== scope || !Array.isArray(parsed.operations)) {
					continue;
				}
				const restored = new Map<string, { readonly operationRun: number; readonly operationSeq: number; readonly payload: Uint8Array; state: 'pending' | 'unknown'; durable: boolean }>();
				for (const raw of parsed.operations.slice(0, MAX_TERMINAL_OPERATION_OUTBOX)) {
					const operation = raw as Partial<PersistedTerminalOperation>;
					if (typeof operation.operationId !== 'string' || operation.operationId.length === 0 || operation.operationId.length > 200
						|| !Number.isSafeInteger(operation.operationRun) || (operation.operationRun ?? 0) < 1
						|| !Number.isSafeInteger(operation.operationSeq) || (operation.operationSeq ?? -1) < 0
						|| typeof operation.payload !== 'string' || operation.payload.length > 500_000
						|| (operation.state !== 'pending' && operation.state !== 'unknown')) {
						continue;
					}
					const payload = encoder.encode(operation.payload);
					const message = JSON.parse(operation.payload) as { operationId?: unknown; operationRun?: unknown; operationSeq?: unknown };
					if (message.operationId !== operation.operationId || message.operationRun !== operation.operationRun || message.operationSeq !== operation.operationSeq) {
						continue;
					}
					restored.set(operation.operationId, {
						operationRun: operation.operationRun!, operationSeq: operation.operationSeq!, payload, state: operation.state, durable: true,
					});
				}
				for (const [operationId, operation] of restored) {
					this.terminalOperationOutbox.set(operationId, operation);
				}
				this.refreshTerminalOperationIssue();
				return;
			} catch {
				// 改ざん・破損候補は次のjournal候補へフォールバックする。
			}
		}
	}

	private persistTerminalOperationOutbox(onFailure?: () => void): Promise<void> {
		if (this.operationOutboxStore === undefined) {
			for (const operation of this.terminalOperationOutbox.values()) {
				operation.durable = true;
			}
			this.operationOutboxDirty = false;
			const recovered = this.terminalOperationStorageIssue !== undefined;
			this.setTerminalOperationStorageIssue(undefined);
			if (recovered) {
				this.emit();
			}
			return Promise.resolve();
		}
		const write = this.operationOutboxWrite.then(async () => {
			const key = this.operationOutboxKey;
			const pairingScope = this.operationOutboxScope;
			if (key === undefined || pairingScope === undefined) {
				throw new Error('operation outbox pair scope is unavailable');
			}
			const snapshot = [...this.terminalOperationOutbox];
			const operations: PersistedTerminalOperation[] = snapshot.map(([operationId, operation]) => ({
				operationId,
				operationRun: operation.operationRun,
				operationSeq: operation.operationSeq,
				payload: decodeUtf8(operation.payload),
				state: operation.state,
			}));
			const encrypted = toBase64Url(sealNotify(key, encoder.encode(JSON.stringify({ version: 2, pairingScope, operations }))));
			await this.operationOutboxStore!.save(encrypted);
			for (const [operationId, operation] of snapshot) {
				if (this.terminalOperationOutbox.get(operationId) === operation) {
					operation.durable = true;
				}
			}
			this.operationOutboxDirty = false;
			const recovered = this.terminalOperationStorageIssue !== undefined;
			this.setTerminalOperationStorageIssue(undefined);
			if (recovered) {
				this.emit();
			}
		});
		const handled = write.catch(error => {
			onFailure?.();
			throw error;
		});
		this.operationOutboxWrite = handled.catch(() => { });
		return handled;
	}

	// --- agent チャット（エージェントセッションのチャットミラー） ----------------

	/**
	 * エージェントチャットの購読を開始する（切断→再接続時は自動で再attachされる）。
	 * 参照カウント方式: 同じidに対する2件目以降の呼び出しはPCへの再送信をせず
	 * カウントのみ増やす（ホーム画面とエージェント画面が同時に同じターミナルを
	 * 購読するケースで、片方のdetachがもう片方の購読を切らないようにするため）。
	 */
	attachAgent(terminalKey: string): void {
		const count = (this.attachedAgents.get(terminalKey) ?? 0) + 1;
		this.attachedAgents.set(terminalKey, count);
		if (count === 1) {
			// 前に開いたときの interaction が残っている場合、それが今もPC側の要求である保証はない。
			// 回答APIを持たない古いPCへは選択肢の番号が生のキーとして飛ぶため、応答
			// （snapshot/delta/none）で stale が落ちるまで操作を止める。interaction を持たない
			// チャットには印を付けない（通常の再開で操作不能の窓を作らないため）。
			const existing = this.state.agentChats.get(terminalKey);
			if (existing !== undefined && existing.interaction !== undefined && existing.stale !== true) {
				this.markAgentStale(terminalKey, existing);
				this.emit({ agentChats: true });
			}
			this.sendAgentAttach(terminalKey);
		}
	}

	detachAgent(terminalKey: string): void {
		const count = this.attachedAgents.get(terminalKey);
		if (count === undefined) {
			return;
		}
		if (count <= 1) {
			this.attachedAgents.delete(terminalKey);
			this.attachedAgentTargets.delete(terminalKey);
			this.pendingAgentLiveResyncs.delete(terminalKey);
			const terminal = this.terminalForKey(terminalKey);
			if (terminal !== undefined && this.isLiveAvailable() && this.rendererTargetFor(terminalKey) !== undefined) {
				this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'detach', id: terminal.id, token: this.agentToken(terminalKey) })));
			}
		} else {
			this.attachedAgents.set(terminalKey, count - 1);
		}
	}

	/**
	 * このPCに対する購読（エージェントチャット・ターミナル）をすべて畳む。
	 * 見るPCを切り替えるときに呼ぶ。画面側の購読解除は「いま見ているPC」へ届いてしまうため、
	 * 切り替え前のPCはここでまとめて解放しないと、再接続のたびに再attachされ続ける。
	 */
	detachAll(): void {
		for (const terminalKey of [...this.attachedAgents.keys()]) {
			const terminal = this.terminalForKey(terminalKey);
			if (terminal !== undefined && this.isLiveAvailable() && this.rendererTargetFor(terminalKey) !== undefined) {
				this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'detach', id: terminal.id, token: this.agentToken(terminalKey) })));
			}
		}
		this.attachedAgents.clear();
		this.attachedAgentTargets.clear();
		this.pendingAgentLiveResyncs.clear();
		for (const terminalKey of [...this.termStreams.keys()]) {
			void this.sendTerm(terminalKey, { t: 'detach' });
		}
	}

	/** 保留中のウォッチドッグを全部止める（セッションやepochが替わって印の意味が無くなったとき）。 */
	private clearStaleWatchdogs(): void {
		for (const timer of this.staleWatchdogs.values()) {
			clearTimeout(timer);
		}
		this.staleWatchdogs.clear();
	}

	/**
	 * 「表示が古いかもしれない」印を立て、応答が来なかった場合に自力で解けるようにする。
	 *
	 * PC側は attach の宛先を解決できないと**何も返さずに捨てる**経路が複数ある（owner交代、
	 * authorize失敗、世代の入れ替わり、15秒の保留切れ）。モバイル側の再attachのきっかけは
	 * renderer切替・再接続・購読数0→1しかなく、ホームが同じ端末を購読し続けている間は
	 * どれも起きない。印を立てっぱなしにすると、操作できないカードがアプリを再起動するまで
	 * 残ることになるので、応答が無ければ印だけ落として通常の操作に戻す。
	 */
	private markAgentStale(terminalKey: string, existing: AgentChatState): void {
		this.state.agentChats.set(terminalKey, { ...existing, stale: true });
		const pending = this.staleWatchdogs.get(terminalKey);
		if (pending !== undefined) {
			clearTimeout(pending);
		}
		this.staleWatchdogs.set(terminalKey, setTimeout(() => {
			this.staleWatchdogs.delete(terminalKey);
			const current = this.state.agentChats.get(terminalKey);
			if (current?.stale !== true) {
				return;
			}
			this.state.agentChats.set(terminalKey, (({ stale: _stale, ...rest }) => rest)(current));
			this.emit({ agentChats: true });
		}, AGENT_STALE_WATCHDOG_MS));
	}

	/** チャット表示の再読み込み（セッションが見つからなかった後の再試行にも使う）。 */
	refreshAgent(terminalKey: string): void {
		if (!this.isLiveAvailable()) {
			return;
		}
		// 消さずに「古い」印を付ける。消すとカードごと画面から消えて再取得まで空白になるうえ、
		// 誤操作を「消えている間は押せない」という偶発に頼ることになる。stale 中は
		// useAgentActions が明示的に拒否するので、表示を保ったまま誤送信だけを止められる。
		//
		// 印を付けるのは**回答できる要求が出ているときだけ**。interaction を送ってこないPCの
		// チャットに付けると、stale を落とす delta も来ないため永久に操作できなくなる
		// （落とせるのは interaction を伴う応答だけ、という上の規則と対になっている）。
		const existing = this.state.agentChats.get(terminalKey);
		if (existing !== undefined && existing.interaction !== undefined) {
			this.markAgentStale(terminalKey, existing);
		}
		this.pendingAgentLiveResyncs.delete(terminalKey);
		this.emit({ agentChats: true });
		if (this.attachedAgents.has(terminalKey)) {
			this.sendAgentAttach(terminalKey);
		}
	}

	/** 対象Codexセッションの最新モデルカタログをPCへ要求する。 */
	requestAgentModelCatalog(terminalKey: string): void {
		const existing = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || existing === undefined || existing.none || existing.agent !== 'codex'
			|| terminal === undefined || existing.modelControl?.status === 'loading' || existing.modelControl?.status === 'updating') {
			return;
		}
		const requestId = `${this.requestPrefix}-agent-models-${this.requestCounter++}`;
		this.state.agentChats.set(terminalKey, {
			...existing,
			modelControl: { status: 'loading', requestId, models: existing.modelControl?.models ?? [] },
		});
		this.emit({ agentChats: true });
		this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'model-catalog', id: terminal.id, token: this.agentToken(terminalKey), requestId })));
		this.scheduleAgentControlTimeout(terminalKey, requestId, rendererTarget, 'Codex のモデル一覧取得がタイムアウトしました');
	}

	/**
	 * 対象セッションのプロバイダー別スラッシュコマンドとスキル一覧をPCへ要求する（`/` を打つたびに呼ぶ。PC が短く覚えている）。
	 * 要求を出せなかったら false（送信を一覧待ちで止めないこと）。取得中なら出さずに true。
	 */
	requestAgentCommandCatalog(terminalKey: string): boolean {
		const existing = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || existing === undefined || existing.none || terminal === undefined) {
			return false;
		}
		if (existing.commandCatalog?.status === 'loading') {
			return true;
		}
		const requestId = `${this.requestPrefix}-agent-commands-${this.requestCounter++}`;
		this.state.agentChats.set(terminalKey, {
			...existing,
			commandCatalog: { status: 'loading', requestId, commands: existing.commandCatalog?.commands ?? [] },
		});
		this.emit({ agentChats: true });
		// 古い PC は知らない項目のある要求を捨てるので、`agent.commands.v2` を広告している PC にだけ format を付ける
		const format = this.hasPcCapability(PcCapability.AgentCommandsV2) ? { format: 2 } : {};
		this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'command-catalog', id: terminal.id, token: this.agentToken(terminalKey), requestId, ...format })));
		this.clearAgentCommandCatalogTimeout(terminalKey);
		const timer = setTimeout(() => {
			const current = this.state.agentChats.get(terminalKey);
			if (current?.commandCatalog?.requestId === requestId) {
				this.state.agentChats.set(terminalKey, {
					...current,
					commandCatalog: { status: 'error', commands: current.commandCatalog.commands, errorMessage: 'コマンド一覧の取得がタイムアウトしました' },
				});
				this.emit({ agentChats: true });
			}
			this.agentCommandCatalogTimers.delete(terminalKey);
		}, 15_000);
		this.agentCommandCatalogTimers.set(terminalKey, { requestId, rendererTarget, timer });
		return true;
	}

	private clearAgentCommandCatalogTimeout(terminalKey: string, requestId?: string): void {
		const pending = this.agentCommandCatalogTimers.get(terminalKey);
		if (pending !== undefined && (requestId === undefined || pending.requestId === requestId)) {
			clearTimeout(pending.timer);
			this.agentCommandCatalogTimers.delete(terminalKey);
		}
	}

	/** 検証済みカタログのモデルとEffortを、Codexの次ターン設定へ同時適用する。 */
	updateAgentSettings(terminalKey: string, model: string, effort: string): void {
		const existing = this.state.agentChats.get(terminalKey);
		const terminal = this.terminalForKey(terminalKey);
		const rendererTarget = this.rendererTargetFor(terminalKey);
		if (!this.isLiveAvailable() || rendererTarget === undefined || existing === undefined || existing.none || existing.agent !== 'codex' || terminal === undefined || existing.modelControl?.status === 'updating') {
			return;
		}
		const selected = existing.modelControl?.models.find(option => option.model === model);
		if (selected === undefined || !selected.efforts.some(option => option.value === effort)) {
			return;
		}
		const requestId = `${this.requestPrefix}-agent-settings-${this.requestCounter++}`;
		this.state.agentChats.set(terminalKey, {
			...existing,
			modelControl: {
				status: 'updating', requestId, models: existing.modelControl?.models ?? [],
				pending: { model, effort },
			},
		});
		this.emit({ agentChats: true });
		this.client?.send('agent', encoder.encode(JSON.stringify({ t: 'settings-update', id: terminal.id, token: this.agentToken(terminalKey), requestId, model, effort })));
		this.scheduleAgentControlTimeout(terminalKey, requestId, rendererTarget, 'Codex の設定変更がタイムアウトしました');
	}

	private scheduleAgentControlTimeout(terminalKey: string, requestId: string, rendererTarget: string, message: string): void {
		this.clearAgentControlTimeout(terminalKey);
		const timer = setTimeout(() => {
			const existing = this.state.agentChats.get(terminalKey);
			if (existing?.modelControl?.requestId === requestId) {
				this.state.agentChats.set(terminalKey, {
					...existing,
					modelControl: { status: 'error', models: existing.modelControl.models, errorCode: 'timeout', errorMessage: message },
				});
				this.emit({ agentChats: true });
			}
			this.agentControlTimers.delete(terminalKey);
		}, 30_000);
		this.agentControlTimers.set(terminalKey, { requestId, rendererTarget, timer });
	}

	private clearAgentControlTimeout(terminalKey: string, requestId?: string): void {
		const pending = this.agentControlTimers.get(terminalKey);
		if (pending !== undefined && (requestId === undefined || pending.requestId === requestId)) {
			clearTimeout(pending.timer);
			this.agentControlTimers.delete(terminalKey);
		}
	}

	/** 送ったら true。 */
	private sendAgentAttach(terminalKey: string, speculative = false): boolean {
		if (!this.isLiveAvailable(speculative)) {
			return false;
		}
		const terminal = this.terminalForKey(terminalKey);
		if (terminal === undefined) {
			return false;
		}
		const target = this.rendererTargetFor(terminalKey);
		if (target === undefined) {
			return false;
		}
		this.attachedAgentTargets.set(terminalKey, target);
		// 手元に同ターミナルの受信済み状態があれば epoch/afterRev を申告して差分だけ受け取る。
		// afterRev は「最後に受信したメッセージの rev」を申告する。PC側の rev フィールドは
		// 「次に採番される値」（最後のメッセージ+1）で、PC側の差分フィルタは m.rev > afterRev の
		// ため、これをそのまま送ると切断中に届いた最初のメッセージ (rev = afterRev) が毎回
		// 除外されてしまう（バックグラウンド復帰のたびにPCで打ったプロンプトが1件消えるバグ）。
		const existing = this.state.agentChats.get(terminalKey);
		const lastMessageRev = existing !== undefined
			? existing.messages[existing.messages.length - 1]?.rev ?? existing.rev - 1
			: undefined;
		// responseEncoding: 大きい応答（snapshot・古い発言・サブエージェントの詳細）を gzip で受ける。知らない古い PC は無視する
		// liveEncoding: 生成中の文の追記。v2（6,000 字で切らない）を知っている PC にだけ v2 を求める（古い PC は v1 しか合わせない）
		const liveEncoding = this.hasPcCapability(PcCapability.AgentLiveAppendV2) ? AGENT_LIVE_APPEND_V2_ENCODING : AGENT_LIVE_APPEND_ENCODING;
		const body = existing !== undefined && !existing.none && lastMessageRev !== undefined
			? { t: 'attach', id: terminal.id, token: this.agentToken(terminalKey), epoch: existing.epoch, afterRev: lastMessageRev, liveEncoding, responseEncoding: JSON_GZIP_RESPONSE_ENCODING }
			: { t: 'attach', id: terminal.id, token: this.agentToken(terminalKey), liveEncoding, responseEncoding: JSON_GZIP_RESPONSE_ENCODING };
		this.client?.send('agent', encoder.encode(JSON.stringify(body)));
		return this.client !== undefined;
	}

	private terminalForKey(terminalKey: string): WorkspaceState['terminals'][number] | undefined {
		return this.state.workspace?.terminals.find(terminal => terminal.terminalKey === terminalKey)
			?? this.state.rexAgentTerminals.find(terminal => terminal.terminalKey === terminalKey);
	}

	/**
	 * PC の `rex-list` から、会話を開ける Rex のペインを控える。宛先（id・token）が替わったペインは購読し直し、
	 * 一覧から消えたペインの会話は片付ける（今のターミナルが State から消えたときと同じ）。
	 */
	private receiveRexAgentTerminals(raw: unknown): void {
		const message = paradisParseRexServerMessage(raw);
		if (message?.t !== 'rex-list') {
			return;
		}
		const next = rexAgentTerminalsFromList(message);
		if (sameRexAgentTerminals(this.state.rexAgentTerminals, next)) {
			return;
		}
		this.state.rexAgentTerminals = next;
		const live = new Set(next.map(terminal => terminal.terminalKey));
		let chatsChanged = false;
		for (const terminalKey of [...this.state.agentChats.keys()]) {
			if (paradisIsRexPaneKey(terminalKey) && !live.has(terminalKey)) {
				this.state.agentChats.delete(terminalKey);
				chatsChanged = true;
			}
		}
		for (const terminalKey of [...this.attachedAgents.keys()]) {
			if (!paradisIsRexPaneKey(terminalKey)) {
				continue;
			}
			if (!live.has(terminalKey)) {
				// 画面はまだ購読しているかもしれない（ペインが戻れば購読し直す）。送った先の印だけ外す
				this.attachedAgentTargets.delete(terminalKey);
				continue;
			}
			const target = this.rendererTargetFor(terminalKey);
			if (target !== undefined && target !== this.attachedAgentTargets.get(terminalKey)) {
				this.sendAgentAttach(terminalKey);
			}
		}
		this.emit(chatsChanged ? { agentChats: true } : undefined);
	}

	private rendererTargetFor(terminalKey: string): string | undefined {
		const terminal = this.terminalForKey(terminalKey);
		if (terminal !== undefined && isRexAgentTerminal(terminal)) {
			return rexAgentRendererTarget(terminal as RexAgentTerminal);
		}
		const desktopEpoch = this.state.workspace?.desktopEpoch;
		if (terminal === undefined || desktopEpoch === undefined) {
			return undefined;
		}
		const renderer = this.state.workspace?.renderers.find(candidate => candidate.windowId === terminal.windowId);
		return renderer?.ready === true && renderer.rendererGeneration === terminal.rendererGeneration
			? JSON.stringify([desktopEpoch, terminal.windowId, terminal.rendererGeneration, terminal.id, terminal.agentToken ?? null])
			: undefined;
	}

	private agentToken(terminalKey: string): string | undefined {
		return this.terminalForKey(terminalKey)?.agentToken;
	}

	private terminalKeyForAgentFrame(terminalId: number, agentToken: string | undefined): string | undefined {
		if (agentToken === undefined) {
			return undefined;
		}
		return (this.state.workspace?.terminals.find(terminal => terminal.id === terminalId && terminal.agentToken === agentToken)
			?? this.state.rexAgentTerminals.find(terminal => terminal.id === terminalId && terminal.agentToken === agentToken))?.terminalKey;
	}

	// --- scm / fs（リクエスト/レスポンス） ------------------------------------

	private readonly requestPrefix = toBase64Url(randomToken(12));
	private requestCounter = 0;
	private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; rendererTarget?: RendererRequestTarget; contentHash?: { readonly key: string; readonly prepared: PreparedContentHashRequest } }>();

	/**
	 * `targetWindowId` を渡すと、ワークスペースの解決を行わずそのウィンドウへ直接配送する
	 * （「接続先セグメント」— usage/rtk/limits のように、ワークスペースに紐付かないリクエスト向け）。
	 * PC側は ws の代わりに rendererGeneration で対象ウィンドウを検証する
	 * (`paradisMobileRelayService.ts` の `readyOwnerOfWindow`)。
	 */
	private request<T>(channel: 'scm' | 'fs' | 'browser', body: object, timeoutMs = 30_000, encodePayload?: (id: string, requestBody: object) => Uint8Array | undefined, contentHashCacheKey?: string, targetWindowId?: number): Promise<T> {
		const client = this.client;
		if (!client || !this.isLiveAvailable()) {
			return Promise.reject(new PcUnreachableError('PC へ再接続してから操作してください'));
		}
		const contentHash = contentHashCacheKey !== undefined
			? { key: contentHashCacheKey, prepared: this.fsContentHashCache.prepare(contentHashCacheKey) }
			: undefined;
		let requestBody = contentHash !== undefined ? { ...body, ...contentHash.prepared.fields } : body;
		let rendererTarget: RendererRequestTarget | undefined;
		if (targetWindowId !== undefined) {
			const desktop = this.state.workspace;
			const renderer = desktop?.renderers.find(candidate => candidate.windowId === targetWindowId);
			if (desktop === undefined || renderer?.ready !== true) {
				return Promise.reject(new PcUnreachableError('この接続先の PC 画面はいま応答していません'));
			}
			rendererTarget = { desktopEpoch: desktop.desktopEpoch, windowId: renderer.windowId, rendererGeneration: renderer.rendererGeneration };
			requestBody = {
				...requestBody,
				protocolVersion: this.wireProtocolVersion,
				desktopEpoch: desktop.desktopEpoch,
				windowId: renderer.windowId,
				rendererGeneration: renderer.rendererGeneration,
			};
		} else if (channel === 'scm' || channel === 'fs') {
			const desktop = this.state.workspace;
			const requestedWs = (body as { ws?: unknown }).ws;
			const workspace = typeof requestedWs === 'string'
				? desktop?.workspaces.find(candidate => candidate.id === requestedWs)
				: desktop?.workspaces.find(candidate => desktop.renderers.some(renderer => renderer.windowId === candidate.windowId && renderer.ready));
			if (desktop === undefined || workspace === undefined) {
				return Promise.reject(new Error('workspace not found'));
			}
			const renderer = desktop.renderers.find(candidate => candidate.windowId === workspace.windowId);
			if (renderer?.ready !== true) {
				return Promise.reject(new PcUnreachableError('PC 画面の再接続が完了してから操作してください'));
			}
			rendererTarget = { desktopEpoch: desktop.desktopEpoch, windowId: renderer.windowId, rendererGeneration: renderer.rendererGeneration };
			requestBody = {
				...requestBody,
				protocolVersion: this.wireProtocolVersion,
				desktopEpoch: desktop.desktopEpoch,
				windowId: workspace.windowId,
				ws: workspace.sourceId,
			};
		}
		const id = `${this.requestPrefix}-r-${this.requestCounter++}`;
		if (channel === 'fs') {
			this.fsTimings.begin(id, requestBody);
		}
		const payload = encodePayload?.(id, requestBody) ?? encoder.encode(JSON.stringify({ ...requestBody, id }));
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				this.fsTimings.abort(id, 'timeout');
				reject(new PcUnreachableError('request timeout'));
			}, timeoutMs);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, ...(rendererTarget !== undefined ? { rendererTarget } : {}), ...(contentHash !== undefined ? { contentHash } : {}) });
			client.send(channel, payload);
			this.fsTimings.sent(id, payload.length);
		});
	}

	/**
	 * 新しい種類の要求を PC へ送る公開口（W2-17 の土台）。store 本体を触らずに、別ファイルの機能が
	 * PC の登録表（`paradisMobileRequestHandlers.ts` の `registerParadisMobileRequestHandler`）へ届く要求を送れる。
	 *
	 * - `ws` を付けるとそのスペースの PC 画面へ届く。付けなければスペースを選ばずに、いま前面のスペースの
	 *   PC 画面（無ければ応答できるどれか）へ届き、PC 側の処理にはスペースが渡らない（`root` が undefined）
	 * - PC の応答 `{ id, ...body }` の body で resolve、`{ error }` なら reject、`timeoutMs`（既定30秒）で reject
	 * - 古い PC は知らない種類に答えないので、送る前に {@link hasPcCapability} で確かめること
	 */
	requestPc<T = Record<string, unknown>>(channel: 'scm' | 'fs', body: { readonly t: string; readonly ws?: string; readonly [key: string]: unknown }, options?: { readonly timeoutMs?: number }): Promise<T> {
		const timeoutMs = options?.timeoutMs ?? 30_000;
		if (body.ws !== undefined) {
			return this.request<T>(channel, body, timeoutMs);
		}
		// ws を付けないと request() は任意のスペースを選んで ws を足してしまうので、ウィンドウ宛てで送る
		// （PC の shared process は rendererGeneration でウィンドウを検証する）。
		const desktop = this.state.workspace;
		const activeWindowId = desktop?.workspaces.find(workspace => workspace.id === desktop.activeWs)?.windowId;
		const renderer = desktop?.renderers.find(candidate => candidate.ready && candidate.windowId === activeWindowId)
			?? desktop?.renderers.find(candidate => candidate.ready);
		if (renderer === undefined) {
			return Promise.reject(new PcUnreachableError('PC 画面の再接続が完了してから操作してください'));
		}
		return this.request<T>(channel, body, timeoutMs, undefined, undefined, renderer.windowId);
	}

	/**
	 * PC が `id` を付けずに scm / fs で送ってくるメッセージ（登録表の処理の `push`）を購読する。
	 * 返り値の dispose で外す。接続が切れても購読は残り、つながり直した後のメッセージも届く。
	 */
	/** Rex 連携の term のメッセージ（`t` が `rex-` で始まる JSON と、鍵が `rex:` で始まる出力）の購読者。 */
	private readonly rexListeners = new Set<(message: unknown) => void>();

	/** Rex 連携の term のメッセージを受ける（features/rex/rexWire.ts）。返り値の dispose で外す。 */
	onRexMessage(listener: (message: unknown) => void): MobileDisposable {
		this.rexListeners.add(listener);
		return { dispose: () => { this.rexListeners.delete(listener); } };
	}

	/**
	 * Rex 連携のメッセージを term で送る。操作の台帳（アウトボックス）を通さず、つながっていなければ送らずに false
	 * （切断中の入力を再接続の後に送らない。Rex のペインの決まり）。
	 */
	sendRexMessage(message: { readonly t: string; readonly [key: string]: unknown }): boolean {
		if (!this.isLiveAvailable() || this.client === undefined) {
			return false;
		}
		this.client.send('term', encoder.encode(JSON.stringify(message)));
		return true;
	}

	onPcMessage(channel: 'scm' | 'fs', listener: (message: PcPushMessage) => void): MobileDisposable {
		const listeners = this.pcMessageListeners[channel];
		listeners.add(listener);
		return { dispose: () => { listeners.delete(listener); } };
	}

	/** このPCがその機能を広告しているか（切断中は最後に届いた State の広告）。 */
	hasPcCapability(name: string): boolean {
		return pcHasCapability(this.state.workspace, name);
	}

	private settleResponse(payload: Uint8Array, channel?: 'scm' | 'fs'): void {
		// ファイルビューアの要求なら各区間を測る（測っていない id なら finish は何もしない）。
		const timing = channel === 'fs' ? this.fsTimings.response() : undefined;
		const binary = decodeBinaryFsResponse(payload);
		timing?.mark('binary_decode');
		if (binary !== undefined) {
			const entry = this.pending.get(binary.id);
			if (!entry) {
				return;
			}
			this.pending.delete(binary.id);
			clearTimeout(entry.timer);
			const data = toBase64(binary.data);
			timing?.mark('base64');
			timing?.set({ safe_binary_bytes: binary.data.length });
			entry.resolve({ id: binary.id, t: binary.t, data, size: binary.size });
			timing?.finish(binary.id, 'ok');
			return;
		}
		const gunzipped = decodeGzipJsonResponse(payload);
		timing?.mark('gunzip');
		const jsonPayload = gunzipped ?? payload;
		try {
			const text = decodeUtf8(jsonPayload);
			timing?.mark('utf8_decode');
			const msg = JSON.parse(text) as { id?: string; error?: string; code?: unknown; t?: unknown };
			timing?.mark('json_parse');
			timing?.set({ safe_gzip: gunzipped !== undefined, safe_json_bytes: jsonPayload.length });
			if (!msg.id) {
				// id の無いメッセージは PC からの知らせ（登録表の処理の push）。種類を持つものだけ配る。
				if (channel !== undefined && typeof msg.t === 'string') {
					for (const listener of [...this.pcMessageListeners[channel]]) {
						try {
							listener(msg as PcPushMessage);
						} catch { /* 購読者の失敗で他の購読者と受信を止めない */ }
					}
				}
				return;
			}
			const entry = this.pending.get(msg.id);
			if (!entry) {
				return;
			}
			this.pending.delete(msg.id);
			clearTimeout(entry.timer);
			if (msg.error) {
				// PC が付けた判定用の `code` も渡す（文は今までどおり message）
				entry.reject(new PcReplyError(msg.error, typeof msg.code === 'string' ? msg.code : undefined));
				timing?.finish(msg.id, 'error');
			} else if (entry.contentHash !== undefined) {
				const resolved = this.fsContentHashCache.resolve(entry.contentHash.key, entry.contentHash.prepared, msg, text.length);
				timing?.mark('cache_resolve');
				if (resolved.ok) {
					entry.resolve(resolved.value);
					timing?.finish(msg.id, (msg as { notModified?: unknown }).notModified === true ? 'not-modified' : 'ok');
				} else {
					entry.reject(new Error(resolved.error));
					timing?.finish(msg.id, 'error');
				}
			} else {
				entry.resolve(msg);
				timing?.finish(msg.id, 'ok');
			}
		} catch { /* ignore */ }
	}

	private cancelPendingRequests(): void {
		for (const entry of this.pending.values()) {
			clearTimeout(entry.timer);
			entry.reject(new PcUnreachableError('接続が切断されました'));
		}
		this.pending.clear();
		this.fsTimings.abortAll('disconnected');
	}

	private cancelStaleRendererRequests(): boolean {
		let agentChatsChanged = false;
		for (const [id, entry] of this.pending) {
			if (entry.rendererTarget !== undefined && !this.isCurrentRendererRequestTarget(entry.rendererTarget)) {
				clearTimeout(entry.timer);
				this.pending.delete(id);
				this.fsTimings.abort(id, 'renderer-changed');
				entry.reject(new PcUnreachableError('PC 画面が再接続されたため操作を中断しました'));
			}
		}
		for (const [requestId, pending] of this.pendingAgentActions) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(pending.terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.pendingAgentActions.delete(requestId);
				pending.resolve({ status: 'rejected', message: 'PC 画面が再接続されたため操作を中断しました' });
			}
		}
		for (const [requestId, pending] of this.pendingActivityDetails) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(pending.terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.pendingActivityDetails.delete(requestId);
				pending.reject(new Error('PC 画面が再接続されたため取得を中断しました'));
			}
		}
		for (const [requestId, pending] of this.pendingToolFulls) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(pending.terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.pendingToolFulls.delete(requestId);
				pending.reject(new Error('PC 画面が再接続されたため取得を中断しました'));
			}
		}
		for (const [requestId, pending] of this.pendingToolImages) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(pending.terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.pendingToolImages.delete(requestId);
				pending.reject(new Error('PC 画面が再接続されたため取得を中断しました'));
			}
		}
		this.rejectAgentReplies('PC 画面が再接続されたため取得を中断しました', pending => !this.isLiveAvailable() || this.rendererTargetFor(pending.terminalKey) !== pending.rendererTarget);
		for (const [terminalKey, pending] of this.agentControlTimers) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.agentControlTimers.delete(terminalKey);
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.modelControl?.requestId === pending.requestId) {
					this.state.agentChats.set(terminalKey, {
						...existing,
						modelControl: { status: 'error', models: existing.modelControl.models, errorCode: 'renderer-restarting', errorMessage: 'PC 画面の再接続後にもう一度お試しください' },
					});
					agentChatsChanged = true;
				}
			}
		}
		for (const [terminalKey, pending] of this.agentCommandCatalogTimers) {
			if (!this.isLiveAvailable() || this.rendererTargetFor(terminalKey) !== pending.rendererTarget) {
				clearTimeout(pending.timer);
				this.agentCommandCatalogTimers.delete(terminalKey);
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.commandCatalog?.requestId === pending.requestId) {
					this.state.agentChats.set(terminalKey, {
						...existing,
						commandCatalog: { status: 'error', commands: existing.commandCatalog.commands, errorMessage: 'PC 画面の再接続後にもう一度お試しください' },
					});
					agentChatsChanged = true;
				}
			}
		}
		return agentChatsChanged;
	}

	private isCurrentRendererRequestTarget(target: RendererRequestTarget): boolean {
		const desktop = this.state.workspace;
		const renderer = desktop?.renderers.find(candidate => candidate.windowId === target.windowId);
		return desktop?.desktopEpoch === target.desktopEpoch && renderer?.ready === true && renderer.rendererGeneration === target.rendererGeneration;
	}

	/**
	 * 通知一覧を全消去する（通知一覧画面のクリアボタン用）。
	 * 1件ずつと同じくPCへも伝える。伝えないと、PC側が取り置いている分が次の再接続で
	 * 流し直され、消したはずの通知が一覧に戻る（他端末の一覧とも食い違う）。
	 */
	clearNotifications(): void {
		if (this.state.notifications.length === 0) {
			return;
		}
		const cleared = this.state.notifications;
		this.state.notifications = [];
		this.emit({ notifications: true });
		for (const notification of cleared) {
			// 許可・質問はこの端末の一覧からだけ消す。ほかの端末（ロック画面を含む）では未回答のまま残す（W2-27）。
			this.rememberNotificationDismissal(notification.id, notification.kind === 'agent-question' ? 'local' : undefined);
			if (this.isLiveAvailable()) {
				this.sendNotificationDismissal(notification.id);
			}
		}
	}

	/**
	 * 通知一覧から単一項目を消す（タップして遷移した時に呼ぶ）。PCへも通知して
	 * 他のペアリング済み端末の一覧からも同じ項目を消す（notifyチャネル M→PC→他M）。
	 */
	dismissNotification(id: string): void {
		const notification = this.state.notifications.find(n => n.id === id);
		if (notification === undefined) {
			return;
		}
		this.state.notifications = this.state.notifications.filter(n => n.id !== id);
		this.emit({ notifications: true });
		// 許可・質問は開いただけでは片付けない（Q241 A。答えずに閉じても、ほかの端末に残す）。回答が成立したら PC が片付ける。
		// 回答で片付けられない旧 PC には、今までどおり開いたことを伝える。
		const promptKeptElsewhere = notification.kind === 'agent-question' && this.hasPcCapability(PcCapability.NotifyDismissSync);
		this.rememberNotificationDismissal(id, promptKeptElsewhere ? 'local' : 'opened');
		if (this.isLiveAvailable()) {
			this.sendNotificationDismissal(id);
		}
	}

	/**
	 * この端末でその通知を見た（バナー・ロック画面の通知のタップで開いた、トークを開いた、通知のボタンで答えた）ことを
	 * PC へ伝え、ほかの端末からも消してもらう（Q241 A）。一覧に無い通知（プッシュだけで届いた・アプリを落とした後）でも
	 * 送る。つながっていなければ預かって、つながったら送る。完了・エラーか、回答した許可・質問だけを渡すこと。
	 */
	markNotificationSeen(id: string): void {
		if (this.state.notifications.some(n => n.id === id)) {
			this.state.notifications = this.state.notifications.filter(n => n.id !== id);
			this.emit({ notifications: true });
		}
		if (this.notificationDismissalModes.get(id) === 'opened' && !this.notifyDismissOutbox.entries.some(entry => entry.id === id)) {
			return; // もう伝えて、PC が受け取ったと分かっている
		}
		this.rememberNotificationDismissal(id, 'opened');
		if (this.isLiveAvailable()) {
			this.sendNotificationDismissal(id);
		}
	}

	/** そのエージェントの、これらの ID（`interactionId`）を持つ質問の通知（Codex の非同期の質問を閉じたときに片付ける）。 */
	notificationIdsForInteractions(terminalKey: string, agentToken: string | undefined, interactionIds: ReadonlySet<string>): string[] {
		return this.state.notifications
			.filter(n => n.kind === 'agent-question' && n.interactionId !== undefined && interactionIds.has(n.interactionId)
				&& (n.terminalKey === terminalKey || (agentToken !== undefined && n.agentToken === agentToken)))
			.map(n => n.id);
	}

	/** 一覧にある、そのエージェントの完了・エラーの通知 ID（トークを開いたときに見たことにする）。 */
	settledNotificationIdsFor(terminalKey: string, agentToken: string | undefined): string[] {
		return this.state.notifications
			.filter(n => (n.kind === 'agent-done' || n.kind === 'agent-error')
				&& (n.terminalKey === terminalKey || (agentToken !== undefined && n.agentToken === agentToken)))
			.map(n => n.id);
	}

	private sendNotificationDismissal(id: string): void {
		const mode = this.notificationDismissalModes.get(id);
		if (mode !== 'local') {
			this.client?.send('notify', encodeNotifyDismiss(id, { opened: mode === 'opened' }));
		}
	}

	/**
	 * 自分が消した通知IDを覚えておく（取り置きの再送で蘇らせないため）。
	 * PCは送信元へは `dismissed` を返さないのでこの記録は自然には減らない。再接続のたびに
	 * 全件送り直す作りなので、際限なく増えないよう古い順に落とす。
	 */
	private rememberNotificationDismissal(id: string, mode?: 'opened' | 'local', options?: { readonly restoring?: boolean }): void {
		this.pendingNotificationDismissals.delete(id);
		this.pendingNotificationDismissals.add(id);
		if (mode !== undefined) {
			this.notificationDismissalModes.set(id, mode);
		} else {
			this.notificationDismissalModes.delete(id);
		}
		// PC へ伝えるものは、受け取ったと分かるまでファイルにも預ける（アプリを落としても送り直す）。
		if (options?.restoring !== true) {
			this.setNotifyDismissOutbox(mode === 'local'
				? removeNotifyDismissOutbox(this.notifyDismissOutbox, [id])
				: addNotifyDismissOutbox(this.notifyDismissOutbox, { id, opened: mode === 'opened', at: Date.now() }));
		}
		while (this.pendingNotificationDismissals.size > MAX_PENDING_NOTIFICATION_DISMISSALS) {
			const oldest = this.pendingNotificationDismissals.values().next();
			if (oldest.done === true) {
				break;
			}
			this.pendingNotificationDismissals.delete(oldest.value);
			this.notificationDismissalModes.delete(oldest.value);
		}
	}

	/** git status（変更ファイル一覧 + ブランチ名）。 */
	scmStatus(ws: string): Promise<ScmStatusResult> {
		return this.request<ScmStatusResult>('scm', { t: 'status', ws });
	}

	/** git diff（path省略で全体、staged=trueでステージ済み）。 */
	scmDiff(ws: string, path?: string, staged?: boolean): Promise<ScmDiffResult> {
		return this.request<ScmDiffResult>('scm', { t: 'diff', ws, path, staged, responseEncoding: JSON_GZIP_RESPONSE_ENCODING });
	}

	/** コミット（all=trueで git add -A してから）。 */
	scmCommit(ws: string, message: string, all: boolean): Promise<ScmCommitResult> {
		return this.request<ScmCommitResult>('scm', { t: 'commit', ws, message, all });
	}

	/** 直近コミット一覧。 */
	scmLog(ws: string, opts?: { limit?: number; skip?: number }): Promise<ScmLogResult> {
		return this.request<ScmLogResult>('scm', { t: 'log', ws, ...(opts?.limit !== undefined ? { limit: opts.limit } : {}), ...(opts?.skip !== undefined ? { skip: opts.skip } : {}) });
	}

	scmCommitFiles(ws: string, hash: string): Promise<ScmCommitFilesResult> {
		return this.request<ScmCommitFilesResult>('scm', { t: 'commitFiles', ws, hash });
	}

	/**
	 * worktree（スペース）作成フォームの材料（リポジトリ一覧・ブランチ・エージェント定義）。
	 * agentsOnly はエージェント定義だけでよいとき（PCはリポジトリごとの git を動かさず repos を空で返す。旧PCは無視して全部返す）。
	 * ws を渡すと、そのスペースを開いている PC の画面に聞く（SSH の画面なら接続先の CLI から取ったモデルの一覧が返る）。
	 * 渡さなければ、応答できる最初の画面に聞く。
	 */
	worktreeForm(options?: { agentsOnly?: boolean; ws?: string }): Promise<WorktreeFormResult> {
		return this.request<WorktreeFormResult>('scm', { t: 'worktreeForm', ...(options?.agentsOnly === true ? { agentsOnly: true } : {}), ...(options?.ws !== undefined ? { ws: options.ws } : {}) });
	}

	/**
	 * worktree（スペース）を作成する。PC版の作成ダイアログと同じ処理（ブランチ自動命名・
	 * スペース切り替え・setupスクリプト・エージェント起動）がPC側で走るため、タイムアウトは
	 * かなり長め（setupスクリプト次第で数分かかりうる。超過時もPC側の作成処理自体は継続する）。
	 */
	createWorktree(opts: { repo: string; name?: string; branch?: string; base?: string; prompt?: string; agent?: string; model?: string; effort?: string; permission?: string; runSetup?: boolean }): Promise<WorktreeCreateResult> {
		return this.request<WorktreeCreateResult>('scm', { t: 'createWorktree', ...opts }, 300_000);
	}

	/**
	 * 既存ワークスペース（スペース）で新しいターミナルを作ってエージェントCLIを起動する
	 * （ホームの＋ボタン）。model/effort/permission は worktreeForm の agents 定義の各オプションid。
	 */
	launchAgent(opts: { ws: string; agent: string; prompt?: string; model?: string; effort?: string; permission?: string }): Promise<void> {
		return this.request<void>('scm', { t: 'launchAgent', ...opts }, 60_000);
	}

	/**
	 * そのスペースで使えるコマンドプリセット一覧（PC版のターミナルタブバー右のボタンと同じ定義）。
	 * PC側はキャッシュを使わず定義を読み直すので、PCで編集した直後でも取り直せば追いつく。
	 */
	async presetList(ws: string): Promise<PresetListResult> {
		const result = await this.request<PresetListResult>('scm', { t: 'presets', ws });
		// 形の違う1件で一覧全体が落ちないよう、表示と実行に必要な形のものだけ通す。
		const presets = Array.isArray(result?.presets) ? result.presets.filter(isValidPresetDef) : [];
		return { ...result, presets };
	}

	/**
	 * コマンドプリセットを実行する。PC側は必ず新しいターミナルを作る（プリセットが
	 * layout: current でも、手元から見えていない作業中の端末へは送らない）。
	 * タイムアウトが長めなのは、タスクの数だけターミナルの起動を待つため。
	 */
	presetRun(ws: string, key: string, signature: string, confirmed?: boolean): Promise<PresetRunResult> {
		return this.request<PresetRunResult>('scm', { t: 'runPreset', ws, key, signature, ...(confirmed === true ? { confirmed: true } : {}) }, 60_000);
	}

	/** スペースのメモ本文（PC版 Workspaces ビュー下部のメモ欄と同じ内容）。 */
	noteGet(ws: string): Promise<SpaceNoteResult> {
		return this.request<SpaceNoteResult>('scm', { t: 'noteGet', ws });
	}

	/** スペースのメモ本文を更新する。PC側の表示・未完了バッジにも即反映される。 */
	noteSet(ws: string, text: string, options?: SpaceNoteSetOptions): Promise<SpaceNoteResult> {
		return this.request<SpaceNoteResult>('scm', {
			t: 'noteSet', ws, text,
			...(options?.base !== undefined ? { base: options.base } : {}),
			...(options?.op !== undefined ? { op: options.op } : {}),
		});
	}

	/** ディレクトリ一覧（ワークスペースルート相対パス）。 */
	fsList(ws: string, path: string): Promise<FsListResult> {
		return this.request<FsListResult>('fs', { t: 'list', ws, path });
	}

	/** Markdown内の相対・絶対ファイルリンクをワークスペース内の実在ファイルへ解決する。 */
	fsResolveLink(ws: string, path: string): Promise<FsResolveLinkResult> {
		return this.request<FsResolveLinkResult>('fs', { t: 'resolveLink', ws, path });
	}

	/**
	 * ファイル読み取り（上限つき、PC側は20MBまで）。highlight=trueでPCテーマのハイライトHTMLも返る。
	 * 大きいファイルはモバイル回線での受信に時間がかかるため、fsXlsxと同じ長めのタイムアウトにする。
	 */
	fsRead(ws: string, path: string, highlight?: boolean, htmlImages?: boolean): Promise<FsReadResult> {
		// HTML の画像を抜いてもらうのは、PC が対応しているときだけ（古い PC は今までどおり先頭の 20 MiB を返す）
		const splitImages = htmlImages === true && highlight !== true && this.hasPcCapability(PcCapability.FsHtmlImages);
		const cacheKey = JSON.stringify(splitImages ? ['read', ws, path, false, 'htmlImages'] : ['read', ws, path, highlight === true]);
		return this.request<FsReadResult>('fs', { t: 'read', ws, path, ...(highlight ? { highlight: true } : {}), ...(splitImages ? { htmlImages: true } : {}), responseEncoding: JSON_GZIP_RESPONSE_ENCODING }, 120_000, undefined, cacheKey);
	}

	/** HTML から抜いた画像を 1 枚取り寄せる（fs.html-images.v1。`token` は `fsRead` の応答の `htmlImages.token`）。 */
	fsHtmlImage(ws: string, path: string, token: string, index: number): Promise<FsHtmlImageResult> {
		return this.request<FsHtmlImageResult>('fs', { t: 'htmlImage', ws, path, token, index }, 120_000);
	}

	/** xlsx の1シートをPC側でレンダリングした静的HTMLを取得する（重いブックはPC側の生成に時間がかかるため長め）。 */
	fsXlsx(ws: string, path: string, sheet?: number): Promise<FsXlsxResult> {
		const cacheKey = JSON.stringify(['xlsx', ws, path, sheet ?? 0]);
		return this.request<FsXlsxResult>('fs', { t: 'xlsx', ws, path, ...(sheet !== undefined ? { sheet } : {}), responseEncoding: JSON_GZIP_RESPONSE_ENCODING }, 120_000, undefined, cacheKey);
	}

	/** PDF バイナリを base64 で取得する（大きい PDF はチャンク転送で時間がかかるため長め）。 */
	fsPdf(ws: string, path: string): Promise<FsPdfResult> {
		return this.request<FsPdfResult>('fs', { t: 'pdf', ws, path, responseEncoding: FS_BINARY_RESPONSE_ENCODING }, 120_000);
	}

	/** Word(.docx) バイナリを base64 で取得する（レンダリングはモバイルの WebView 内で行う）。 */
	fsDocx(ws: string, path: string): Promise<FsDocxResult> {
		return this.request<FsDocxResult>('fs', { t: 'docx', ws, path, responseEncoding: FS_BINARY_RESPONSE_ENCODING }, 120_000);
	}

	/** 画像・動画・音声バイナリを base64 で取得する（大きいファイルはチャンク転送で時間がかかるため長め）。 */
	fsMedia(ws: string, path: string): Promise<FsMediaResult> {
		return this.request<FsMediaResult>('fs', { t: 'media', ws, path, responseEncoding: FS_BINARY_RESPONSE_ENCODING }, 120_000);
	}

	/**
	 * 画像等をPCへアップロードし、保存先フルパスを受け取る（エージェントへの添付用。
	 * PC側は userData 配下の専用ディレクトリに保存し、モバイルはパスをPTYへ貼り付ける）。
	 * `ws`（スペースの id）を渡すと、そのスペースの PC 画面へ届ける。SSH 接続中のウィンドウは接続先に置くので、
	 * エージェントのいるウィンドウへ上げないと、エージェントから読めないパスになる。省くと応答できるどれかの画面。
	 */
	fsUpload(name: string, dataBase64: string, ws?: string): Promise<FsUploadResult> {
		const binaryEncoder = this.liveFsUploadEncoding === FS_BINARY_UPLOAD_ENCODING
			? (id: string, requestBody: object) => {
				// 2進アップロードの枠は版 3 の形で固定（app/protocol の fileUpload.ts と PC の複製）。
				// 版を上げるときはこの枠の検査も合わせて直す（NOTES.md「PC とアプリの互換の窓」）。
				const request = requestBody as { protocolVersion: 4; desktopEpoch: string; windowId: number; ws: string };
				return encodeBinaryFsUpload({ id, protocolVersion: request.protocolVersion, desktopEpoch: request.desktopEpoch, windowId: request.windowId, ws: request.ws, name }, dataBase64);
			}
			: undefined;
		return this.request<FsUploadResult>('fs', { t: 'upload', name, data: dataBase64, ...(ws !== undefined ? { ws } : {}) }, 120_000, binaryEncoder);
	}

	/** ファイル名検索（ワークスペース全体、.gitignore尊重、PC側ripgrep）。`dir` はフォルダで絞るとき（fs.find-dir.v1 の PC だけ）。 */
	fsFind(ws: string, query: string, dir?: string): Promise<FsFindResult> {
		return this.request<FsFindResult>('fs', { t: 'find', ws, query, ...(dir !== undefined ? { dir } : {}) });
	}

	/** テキスト全文検索（ワークスペース全体、PC側ripgrep）。`dir` はフォルダで絞るとき（fs.find-dir.v1 の PC だけ）。 */
	fsGrep(ws: string, query: string, dir?: string): Promise<FsGrepResult> {
		return this.request<FsGrepResult>('fs', { t: 'grep', ws, query, ...(dir !== undefined ? { dir } : {}) });
	}

	/** xlsx の差分(HEAD vs 作業ツリー)をPC側でレンダリングした静的HTMLを取得する。 */
	scmXlsxDiff(ws: string, path: string): Promise<ScmXlsxDiffResult> {
		return this.request<ScmXlsxDiffResult>('scm', { t: 'xlsxDiff', ws, path, responseEncoding: JSON_GZIP_RESPONSE_ENCODING }, 120_000);
	}

	/** コード断片のシンタックスハイライト（PCの現行テーマ。エージェントチャットのコードブロック用）。 */
	fsHighlight(text: string, lang?: string): Promise<FsHighlightResult> {
		return this.request<FsHighlightResult>('fs', { t: 'hl', text, ...(lang !== undefined && lang.length > 0 ? { lang } : {}) }, 15_000);
	}

	/**
	 * ccusage 使用量ダッシュボード（PC版フッターの Ccusage と同じ集計データ）。
	 * `windowId` を指定すると、その接続先（ローカル/SSHリモート）で取得した値を返す
	 * （「接続先セグメント」向け。未指定時は既定のウィンドウ）。
	 */
	usageDashboard(bypassCache?: boolean, windowId?: number): Promise<UsageDashboardResult> {
		// PC側は他のfs応答と違い結果を data フィールドにネストして返す（reply({ t: 'usage', data })）。
		// 応答オブジェクトをそのまま結果として扱うと days/failedReports が undefined になり
		// 画面側の参照でクラッシュするため、ここで必ず剥がす。
		return this.request<{ data?: UsageDashboardResult }>('fs', { t: 'usage', ...(bypassCache ? { bypassCache: true } : {}) }, 60_000, undefined, undefined, windowId)
			.then(response => {
				if (!response.data) {
					throw new Error('empty usage response');
				}
				return response.data;
			});
	}

	/**
	 * RTK(Rust Token Killer)の節約状況（PC版のRTKダッシュボードと同じ集計データ）。
	 * `windowId` を指定すると、その接続先（ローカル/SSHリモート）で取得した値を返す
	 * （rtkはコマンドを実行したホストのローカルDBに記録するため、接続先ごとに値が異なる）。
	 */
	rtkSavings(bypassCache?: boolean, windowId?: number): Promise<RtkSavingsResult> {
		// usageDashboard と同じく、PC側は結果を data フィールドにネストして返すためここで剥がす
		return this.request<{ data?: RtkSavingsResult }>('fs', { t: 'rtk', ...(bypassCache ? { bypassCache: true } : {}) }, 60_000, undefined, undefined, windowId)
			.then(response => {
				if (!response.data) {
					throw new Error('empty rtk response');
				}
				return response.data;
			});
	}

	/**
	 * Rate Limit(AIリミット)スナップショット（PC版タイトルバーのリミットモニターと同じデータ）。
	 * `windowId` を指定すると、その接続先（ローカル/SSHリモート）で取得した値を返す。
	 * `claudeHost` は、使用量の画面で接続先（SSH など）を選んだときだけ付ける。付けたときだけ、新しい PC は
	 * Claude をその接続先のログインで返す（付けない問い合わせは、どのウィンドウに届いてもこの PC のアカウント）。
	 */
	rateLimits(bypassCache?: boolean, windowId?: number, claudeHost?: boolean): Promise<RateLimitsResult> {
		// usageDashboard と同じく、PC側は結果を data フィールドにネストして返すためここで剥がす
		return this.request<{ data?: RateLimitsResult }>('fs', { t: 'limits', ...(bypassCache ? { bypassCache: true } : {}), ...(claudeHost === true && windowId !== undefined ? { claudeHost: true } : {}) }, 60_000, undefined, undefined, windowId)
			.then(response => {
				if (!response.data) {
					throw new Error('empty limits response');
				}
				return response.data;
			});
	}

	/** GitHub API利用状況（PC版のGitHub API Usageダッシュボードと同じデータ）。 */
	githubUsage(bypassCache?: boolean): Promise<GithubUsageResult> {
		// usageDashboard/rateLimits と同じく、PC側は結果を data フィールドにネストして返すためここで剥がす
		return this.request<{ data?: GithubUsageResult }>('fs', { t: 'github', ...(bypassCache ? { bypassCache: true } : {}) }, 60_000)
			.then(response => {
				if (!response.data) {
					throw new Error('empty github response');
				}
				return response.data;
			});
	}

	/**
	 * 読み上げ（Aivis・ElevenLabs）の使用量（PC の通知の設定の「使用量 (日別)」と同じ値。`usage.voice.v1`）。
	 * キーは届かず、キーの印（`keyId`）だけが届く。広告しない古い PC には送らずに {@link VoiceUsageUnsupportedError} で失敗する。
	 */
	async voiceUsage(bypassCache?: boolean): Promise<VoiceUsageResult> {
		if (!this.hasPcCapability(PcCapability.VoiceUsage)) {
			throw new VoiceUsageUnsupportedError();
		}
		// usage/limits/github と同じく、PC側は結果を data フィールドにネストして返すためここで剥がす
		const response = await this.requestPc<{ data?: unknown }>('fs', { t: 'voiceUsage', ...(bypassCache ? { bypassCache: true } : {}) }, { timeoutMs: 60_000 });
		// 壊れた要素は捨てて読む（画面が欠けた値で落ちないように）
		const data = parseVoiceUsageResult(response.data);
		if (data === undefined) {
			throw new Error('empty voiceUsage response');
		}
		return data;
	}

	/** PC本体のリソース内訳（「システム」画面）。ドロワーの3値と違い、開いている間だけ取りに行く。 */
	systemResources(bypassCache?: boolean, options?: SystemResourcesOptions): Promise<SystemResourcesResult> {
		// usage/limits/github と同じく、PC側は結果を data フィールドにネストして返すためここで剥がす
		return this.request<{ data?: SystemResourcesResult }>('fs', {
			t: 'sysres',
			...(bypassCache ? { bypassCache: true } : {}),
			...(options?.history !== undefined ? { history: options.history } : {}),
		}, 60_000, undefined, undefined, options?.windowId)
			.then(response => {
				if (!response.data) {
					throw new Error('empty sysres response');
				}
				return response.data;
			});
	}

	/**
	 * スペースごとのディスク使用量。
	 *
	 * 通常はPC側が1時間ごとに測っておいた結果が即座に返る。`bypassCache` で測り直すと
	 * スペースの数と大きさ次第で数十秒〜数分かかるため、他の要求より待ち時間を長く取る。
	 */
	spaceDisk(bypassCache?: boolean): Promise<SpaceDiskResult> {
		return this.request<{ data?: SpaceDiskResult }>('fs', { t: 'spacedisk', ...(bypassCache ? { bypassCache: true } : {}) }, 300_000)
			.then(response => {
				if (!response.data) {
					throw new Error('empty spacedisk response');
				}
				return response.data;
			});
	}

	// --- browser（para-browser ミラー、設計書 M3） ------------------------------

	/**
	 * ミラー可能なブラウザページ一覧。`scope` を渡すと、PC が `browser.space.v1` を持っていればそのスペースの
	 * ページだけを返してもらう（応答の `scoped`）。持たない PC には付けない（全スペースのページが返る）。
	 */
	browserTargets(scope?: BrowserTargetsScope): Promise<BrowserTargetsResult> {
		const scoped = scope !== undefined && this.hasPcCapability(PcCapability.BrowserSpace);
		return this.request<BrowserTargetsResult>('browser', { t: 'targets', ...(scoped ? { windowId: scope.windowId, ws: scope.ws } : {}) })
			.then(result => ({ targets: Array.isArray(result.targets) ? result.targets : [], ...(scoped && result.scoped === true ? { scoped: true } : {}) }));
	}

	/**
	 * PC の内蔵ブラウザのブックマーク（`browser.bookmarks.v1`）。PC はこの要求を、10 分間の変更の購読として
	 * 覚え、変わったら fs で `{ t: 'bookmarksChanged' }` を送ってくる（`onPcMessage('fs', …)` で受ける）。
	 */
	async browserBookmarks(): Promise<IParadisMobileBookmarks> {
		const response = await this.requestPc<Record<string, unknown>>('fs', { t: 'bookmarks' });
		const bookmarks = paradisParseMobileBookmarks(response);
		if (bookmarks === undefined) {
			throw new Error('invalid bookmarks response');
		}
		return bookmarks;
	}

	/**
	 * JPEGフレームの受信処理を一時停止するフラグ（WebRTCミラー表示中）。
	 * PC側はWebRTC確立中もJPEG screencastを並行して送り続ける（継ぎ目なしフォールバック
	 * のため）が、表示に使わないフレームを毎回フルパース（数百KBのJSON.parse）すると
	 * JSスレッドが飽和しタップ・画面切替が遅延する。suspend中は handleFrame の先頭で
	 * プレフィックス判定だけして読み捨てる。
	 */
	private jpegFramesSuspended = false;
	/** browserStop 後、次の browserStart までフレームを読み捨てる（停止が効くまでのフレーム洪水対策）。 */
	private browserStopping = false;

	setJpegFramesSuspended(suspended: boolean): void {
		if (this.jpegFramesSuspended === suspended) {
			return;
		}
		this.jpegFramesSuspended = suspended;
		// browser.frame-pause.v1 の PC には、送ること自体を止めてもらう（WebRTC の映像が流れている間だけ。
		// 画面が呼ぶのは最初の 1 枚を確かめてから。映像が止まった・WebRTC が切れたら再開を送る）。古い PC には
		// 送らない（今どおり JPEG が並行して届き、ここで読み捨てる）
		if (this.hasPcCapability(PcCapability.BrowserFramePause) && this.isLiveAvailable()) {
			this.client?.send('browser', encoder.encode(JSON.stringify({ t: suspended ? 'frame-pause' : 'frame-resume' })));
		}
	}

	/** screencast を開始する（フレームは state.browserFrame に流れ込む）。 */
	browserStart(targetId: string, scope?: BrowserTargetsScope): Promise<void> {
		this.browserStopping = false;
		this.clearBrowserPageState();
		// browser.space.v1 の PC は、スペースを付けると「そのスペースのページでなければ断る」。
		const scoped = scope !== undefined && this.hasPcCapability(PcCapability.BrowserSpace);
		return this.request<void>('browser', { t: 'start', targetId, frameEncoding: BROWSER_JPEG_BINARY_ENCODING, ...(scoped ? { windowId: scope.windowId, ws: scope.ws } : {}) });
	}

	/**
	 * screencast を停止する。keepFrame=true のときは最後のフレームを残したまま停止する
	 * （タブのblur等で一時停止する用途。再フォーカス時に静止画→最新画面へ自然に切り替わる）。
	 */
	async browserStop(keepFrame = false): Promise<void> {
		// PC側で停止が効くまでに届く残フレームは読み捨てる（切替直後のJSスレッド飽和対策）
		this.browserStopping = true;
		// オフライン中の画面遷移ではPCへstopを送れないため、最後のframeも消さない。
		// pair解除/resetだけがcached browser stateを明示的に破棄する。
		if (!keepFrame && this.isLiveAvailable()) {
			this.state.browserFrame = undefined;
			this.emit();
		}
		this.clearBrowserPageState();
		try {
			await this.request<void>('browser', { t: 'stop' });
		} catch { /* 接続断などは無視 */ }
	}

	/** ページの状態とフォーカスを消す（ミラーを張り直す・止めるとき。PC の通知の番号もやり直しになる）。 */
	private clearBrowserPageState(): void {
		if (this.state.browserPage !== undefined || this.state.browserFocus !== undefined || this.state.browserCursors.size > 0) {
			this.state.browserPage = undefined;
			this.state.browserFocus = undefined;
			this.state.browserCursors = EMPTY_BROWSER_CURSORS;
			this.emit();
		}
	}

	/** 入力イベントを送る（正規化座標）。 */
	browserInput(input: BrowserInput): void {
		if (this.isLiveAvailable()) {
			this.client?.send('browser', encoder.encode(JSON.stringify({ t: 'input', ...input })));
		}
	}

	// --- browser WebRTC ミラー（app/design/webrtc-mirror-design.md） ---------------

	/**
	 * PC→mobile の ICE candidate 受信ハンドラ（webrtcMirror.ts が登録する。単一スロット）。
	 * sid（セッションID）を持ち、別セッション宛のICEを現行ハンドラへ流さない。
	 * 確立フェーズ（TURN取得＋offer応答のawait）が長く、素早い切替では新旧セッションが
	 * 過渡的に共存するため、sidで宛先を識別する。
	 */
	webrtcIceHandler: { sid: string; fn: (candidate: object) => void } | undefined;
	/** PCから届いた音声（1 本まるごとの MP3 と、voice.stream.v1 の流れ）の受信先。開始中だけ登録される。 */
	voiceClipHandler: { sid: string; fn: (delivery: VoiceDelivery) => void } | undefined;

	/** WebRTC offer を送り、PC側ストリーマの answer SDP を待つ。 */
	webrtcOffer(targetId: string, sdp: string, sid: string): Promise<{ sdp?: string }> {
		return this.request<{ sdp?: string }>('browser', { t: 'webrtc-offer', targetId, sdp, sid }, 20_000);
	}

	/** 自分の ICE candidate をPCへ送る（fire-and-forget）。 */
	webrtcSendIce(candidate: object, sid: string): void {
		if (this.isLiveAvailable()) {
			this.client?.send('browser', encoder.encode(JSON.stringify({ t: 'webrtc-ice', candidate, sid })));
		}
	}

	/** PC側のピアを畳ませる（sid が現行セッションと違えばPC側で無視される）。 */
	webrtcStop(sid: string): void {
		if (this.isLiveAvailable()) {
			this.client?.send('browser', encoder.encode(JSON.stringify({ t: 'webrtc-stop', sid })));
		}
	}

	/**
	 * 音声通知の受信を開始すると宣言する。PCは接続が切れると購読を忘れるため、
	 * 受信中は同じ sid で定期的に送り直す（PC側は同じ sid の再宣言を上書きするだけ）。
	 */
	voiceSubscribe(sid: string): Promise<{ ok?: boolean }> {
		return this.request<{ ok?: boolean }>('browser', { t: 'voice-start', sid }, 15_000);
	}

	/** 音声通知の受信をやめる（PC側の配信対象から外れる）。 */
	voiceUnsubscribe(sid: string): void {
		if (this.isLiveAvailable()) {
			this.client?.send('browser', encoder.encode(JSON.stringify({ t: 'voice-stop', sid })));
		}
	}

	/**
	 * TURN短期資格情報をリレーから取得する（Cloudflare Realtime）。リレー側にシークレットが
	 * 未設定の場合や失敗時は空配列（STUNのみで続行）。対称NAT越え（キャリア回線⇔自宅PC等）に必要。
	 */
	async fetchTurnIceServers(timeoutMs = 5_000): Promise<object[]> {
		const creds = this.lastCredentials;
		if (!creds) {
			return [];
		}
		const httpBase = creds.relayUrl.replace(/\/$/, '').replace(/^ws/, 'http');
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), timeoutMs);
		try {
			const res = await fetch(`${httpBase}/device/${creds.deviceId}/turn`, {
				method: 'POST',
				headers: { authorization: `Bearer ${creds.mobileToken}`, 'content-type': 'application/json' },
				body: JSON.stringify({ mobileId: creds.mobileId }),
				signal: abort.signal,
			});
			if (!res.ok) {
				return [];
			}
			const data = await res.json() as { iceServers?: object[] };
			return Array.isArray(data.iceServers) ? data.iceServers : [];
		} catch {
			return [];
		} finally {
			clearTimeout(timer);
		}
	}

	private handleFrame(frame: Frame): void {
		// Stateは現在の暗号セッションでprotocol v3を交渉する唯一のhandshake frame。
		// それ以外は交渉完了前・不一致後・reset中に一切取り込まず、旧PCのpushでcached stateを汚染しない。
		if (frame.ch !== 'state' && (!this.state.sessionProtocolReady || this.state.protocolError !== undefined || this.resetting)) {
			// 交渉待ちの間に届いたライブ系フレームは捨てずに預かり、state を適用した直後に
			// 同じ順序で流し直す（投機attachの応答は state より先に着きうるため）。
			// 版数不一致中と reset 中はセッションそのものが無効なので預からない。
			if (!this.state.sessionProtocolReady && this.state.protocolError === undefined && !this.resetting) {
				this.resumeFrames.push(frame);
			}
			return;
		}
		if (frame.ch === 'scm' || frame.ch === 'fs') {
			this.settleResponse(frame.payload, frame.ch);
			return;
		}
		if (frame.ch === 'agent') {
			this.handleAgentFrame(frame.payload);
			return;
		}
		if (frame.ch === 'browser') {
			// 通信の計測の往復時間の返事（`metrics.ping.v1`）。ほかの処理へ回さない
			if (paradisIsMetricsPongPayload(frame.payload)) {
				const id = paradisParseMetricsPong(decodeUtf8(frame.payload));
				if (id !== undefined) {
					appLinkMetrics.notePong(id);
				}
				return;
			}
			// 音声の流れの 2 進の断片（`PVS\x01`）。JSON として読まない。sid を持たないので、今の受信先へ渡す
			// （ネイティブは開始を受けていない streamId の断片を捨てる）。
			if (paradisIsVoiceStreamChunk(frame.payload)) {
				const chunk = paradisDecodeVoiceStreamChunk(frame.payload);
				const handler = this.voiceClipHandler;
				if (chunk !== undefined && handler) {
					handler.fn({ kind: 'stream-chunk', streamId: chunk.streamId, seq: chunk.seq, data: chunk.data });
				}
				return;
			}
			// screencastフレーム（id無しのストリーム）と要求応答（id有り）が混在する。
			// フレームは数百KBのbase64を含むため、表示に使わない間（WebRTCミラー表示中・
			// 停止処理中）は先頭バイトのプレフィックス判定だけでフルパース前に読み捨てる
			// （PC側のシリアライズは常に t が先頭キー）。
			if (this.jpegFramesSuspended || this.browserStopping) {
				if (isBinaryBrowserJpegFrame(frame.payload)) {
					return;
				}
				const head = decodeUtf8(frame.payload.subarray(0, 12));
				if (head.startsWith('{"t":"frame"')) {
					return;
				}
			}
			const binaryFrame = decodeBinaryBrowserJpegFrame(frame.payload);
			if (binaryFrame !== undefined) {
				this.state.browserFrame = binaryFrame;
				this.emit();
				return;
			}
			try {
				const msg = JSON.parse(decodeUtf8(frame.payload)) as { t?: string; id?: string; data?: string; w?: number; h?: number; candidate?: object; sid?: string };
				if (msg.t === 'page' && msg.id === undefined) {
					// ページの状態（browser.page.v1）。止めている間（stop の後）に届いた分は捨てる。
					const page = this.browserStopping ? undefined : paradisParseMobileBrowserPage(msg);
					if (page !== undefined) {
						this.state.browserPage = page;
						this.emit();
					}
				} else if (msg.t === 'focus' && msg.id === undefined) {
					// 入力欄のフォーカス（browser.focus.v1）。同じページの古い通知は番号で捨てる。
					const focus = this.browserStopping ? undefined : paradisParseMobileBrowserFocus(msg);
					const previous = this.state.browserFocus;
					if (focus !== undefined && !(previous !== undefined && previous.targetId === focus.targetId && previous.seq >= focus.seq)) {
						this.state.browserFocus = focus;
						this.emit();
					}
				} else if (msg.t === 'cursor' && msg.id === undefined) {
					// エージェントのカーソル（browser.cursor.v1）。止めている間に届いた分は捨てる
					const cursor = this.browserStopping ? undefined : paradisParseMobileBrowserCursor(msg);
					if (cursor !== undefined) {
						const now = Date.now();
						const next = applyBrowserCursor(pruneBrowserCursors(this.state.browserCursors, now), cursor, now);
						if (next !== this.state.browserCursors) {
							this.state.browserCursors = next;
							this.emit();
						}
					}
				} else if (msg.t === 'inputRejected' && msg.id === undefined) {
					const rejected = this.browserStopping ? undefined : paradisParseMobileBrowserInputRejected(msg);
					if (rejected !== undefined) {
						this.state.browserInputRejected = { ...rejected, n: (this.state.browserInputRejected?.n ?? 0) + 1 };
						this.emit();
					}
				} else if (msg.t === 'frame' && typeof msg.data === 'string') {
					this.state.browserFrame = { data: msg.data, w: msg.w ?? 0, h: msg.h ?? 0 };
					this.emit();
				} else if (msg.t === 'webrtc-ice' && msg.candidate) {
					// sid未設定（旧PC）は互換のため受理。設定時は現行セッション宛のみ通す
					const handler = this.webrtcIceHandler;
					if (handler && (msg.sid === undefined || msg.sid === handler.sid)) {
						handler.fn(msg.candidate);
					}
				} else if (msg.t === 'voice-clip' && typeof msg.data === 'string') {
					const handler = this.voiceClipHandler;
					if (handler && msg.sid === handler.sid) {
						handler.fn({ kind: 'clip', base64: msg.data, gainDb: paradisClampVoiceGainDb((msg as { gainDb?: unknown }).gainDb) });
					}
				} else if (msg.t === 'voice-stream-start') {
					const start = paradisParseVoiceStreamStart(msg);
					const handler = this.voiceClipHandler;
					if (start !== undefined && handler && start.sid === handler.sid) {
						handler.fn({ kind: 'stream-start', streamId: start.streamId, gainDb: start.gainDb });
					}
				} else if (msg.t === 'voice-stream-end') {
					const end = paradisParseVoiceStreamEnd(msg);
					const handler = this.voiceClipHandler;
					if (end !== undefined && handler) {
						handler.fn({ kind: 'stream-end', streamId: end.streamId, aborted: end.aborted });
					}
				} else if (msg.id) {
					this.settleResponse(frame.payload);
				}
			} catch { /* ignore */ }
			return;
		}
		if (frame.ch === 'state') {
			try {
				// 新しいPCは requestState の交渉に応じて gzip で返してくる。magic を持たない
				// 従来のJSONはそのまま通す（PCを更新していない場合の経路）。
				const decodeStartedAt = appLinkMetrics.enabled ? appLinkMetrics.metrics.now() : 0;
				const raw = isGzipJsonResponse(frame.payload) ? decodeGzipJsonResponse(frame.payload) : frame.payload;
				if (raw === undefined) {
					// 壊れた圧縮フレームは捨てる。stateは常に全量なので次の再送で自動的に追いつく。
					return;
				}
				const incoming = JSON.parse(decodeUtf8(raw)) as WorkspaceState;
				appLinkMetrics.noteState(frame.payload.length, decodeStartedAt);
				const unchanged = incoming as unknown as { t?: unknown; desktopEpoch?: unknown; revision?: unknown };
				if (unchanged.t === 'unchanged') {
					this.applyUnchangedState(unchanged.desktopEpoch, unchanged.revision);
					return;
				}
				// 版の窓の判定は PC と同じ関数（pcCompat.ts → paradisMobileCompat.ts）。
				// minCompatibleMobile を送らない旧PCは、これまでどおり版の完全一致だけが通る。
				const verdict = evaluatePcCompat(incoming);
				if (verdict.kind === 'blocked') {
					this.state.sessionProtocolReady = false;
					this.liveFsUploadEncoding = undefined;
					this.state.updateRequired = updateTargetOf(verdict);
					// どちらを更新すべきかを言い分ける（画面は updateRequired を見て案内する。これは文章で要る場所向け）。
					this.state.protocolError = verdict.reason === 'mobile-too-old'
						? 'PC 版と通信バージョンが合いません。このアプリを最新版へ更新してください（PC はそのままで大丈夫です）。'
						: 'PC 版と通信バージョンが合いません。PC の Para Code を最新版へ更新してください（このアプリはそのままで大丈夫です）。';
					// 版数が合わないPCから預かったぶんは適用先が無い。抱えたままにしない。
					this.resumeFrames.clear();
					this.state.workspace = undefined;
					this.state.agentChats.clear();
					this.state.rexAgentTerminals = [];
					this.pendingAgentLiveResyncs.clear();
					this.state.browserFrame = undefined;
					this.state.browserPage = undefined;
					this.state.browserFocus = undefined;
					this.state.browserCursors = EMPTY_BROWSER_CURSORS;
					this.state.notifications = [];
					this.cancelPendingAgentActions();
					this.cancelPendingRequests();
					this.cancelStaleRendererRequests();
					this.attachedAgentTargets.clear();
					for (const stream of this.termStreams.values()) {
						stream.epoch = 0;
						stream.lastSeq = undefined;
						stream.unackedChars = 0;
						stream.cache = undefined;
						stream.rendererTarget = undefined;
					}
					this.emit({ agentChats: true, notifications: true });
					return;
				}
				if (typeof incoming.desktopEpoch !== 'string' || typeof incoming.revision !== 'number' || typeof incoming.complete !== 'boolean'
					|| !Array.isArray(incoming.renderers) || !Array.isArray(incoming.workspaces) || !Array.isArray(incoming.terminals)
					|| incoming.renderers.some(renderer => typeof renderer.windowId !== 'number' || !Number.isInteger(renderer.windowId)
						|| typeof renderer.rendererGeneration !== 'number' || !Number.isSafeInteger(renderer.rendererGeneration) || typeof renderer.ready !== 'boolean')
					|| incoming.workspaces.some(workspace => typeof workspace.id !== 'string' || workspace.id.length === 0 || typeof workspace.sourceId !== 'string' || workspace.sourceId.length === 0 || typeof workspace.windowId !== 'number')
					|| incoming.terminals.some(terminal => typeof terminal.terminalKey !== 'string' || terminal.terminalKey.length === 0 || terminal.terminalKey.length > 200 || typeof terminal.id !== 'number' || typeof terminal.windowId !== 'number' || typeof terminal.rendererGeneration !== 'number')
					|| new Set(incoming.renderers.map(renderer => renderer.windowId)).size !== incoming.renderers.length
					|| new Set(incoming.workspaces.map(workspace => workspace.id)).size !== incoming.workspaces.length
					|| new Set(incoming.terminals.map(terminal => terminal.terminalKey)).size !== incoming.terminals.length) {
					return;
				}
				this.state.protocolError = undefined;
				this.state.updateRequired = undefined;
				this.wireProtocolVersion = verdict.wireVersion;
				// 機能の広告は後から足した任意項目。形の合わない値は捨て、配列でなければ「持っていない」にする。
				const capabilities = parseCapabilities((incoming as { capabilities?: unknown }).capabilities);
				if (capabilities !== undefined) {
					incoming.capabilities = capabilities;
				} else {
					delete incoming.capabilities;
				}
				this.stateFramesReceived++;
				// PC名は後から足したフィールド。文字列でない値が来ても表示側で落ちないよう、
				// ここで型を確かめて捨てる（PCは信用しない相手として扱う）。
				if (incoming.pcName !== undefined && typeof incoming.pcName !== 'string') {
					delete (incoming as { pcName?: unknown }).pcName;
				}
				// 機械のハッシュも後から足した任意項目。文字列でなければ「届いていない」にする（別の機械として扱われる）。
				if (incoming.machineIdHash !== undefined && (typeof incoming.machineIdHash !== 'string' || incoming.machineIdHash.length === 0 || incoming.machineIdHash.length > 256)) {
					delete (incoming as { machineIdHash?: unknown }).machineIdHash;
				}
				// おやすみモードも後から足した任意項目。形が合わなければ「届いていない」にする（行は「不明」になる）。
				const doNotDisturb = parsePcDoNotDisturb((incoming as { doNotDisturb?: unknown }).doNotDisturb);
				if (doNotDisturb !== undefined) {
					incoming.doNotDisturb = doNotDisturb;
				} else {
					delete incoming.doNotDisturb;
				}
				// 台帳の件数と印も後から足した任意項目。形が合わなければ「0 件」と同じにする。
				const humanAsks = parseHumanAskSummary((incoming as { humanAsks?: unknown }).humanAsks);
				if (humanAsks !== undefined) {
					incoming.humanAsks = humanAsks;
				} else {
					delete incoming.humanAsks;
				}
				// Bot の一覧とペインの Bot も後から足した任意項目。形の合わない Bot・botId は捨てる。
				const bots = parseMobileBots((incoming as { bots?: unknown }).bots);
				if (bots !== undefined) {
					incoming.bots = bots;
				} else {
					delete incoming.bots;
				}
				for (const terminal of incoming.terminals) {
					if (terminal.botId !== undefined && parseTerminalBotId(terminal.botId) === undefined) {
						delete terminal.botId;
					}
				}
				this.liveFsUploadEncoding = incoming.fsUploadEncoding === FS_BINARY_UPLOAD_ENCODING ? FS_BINARY_UPLOAD_ENCODING : undefined;
				// 有効なv3 Stateそのものがpresenceより強い生存証拠。同一revisionでも
				// 新しい暗号sessionのgate確立と再attach処理には必ず使う。
				this.state.pcOnline = true;
				const firstReadyState = !this.state.sessionProtocolReady;
				this.state.sessionProtocolReady = true;
				if (firstReadyState) {
					// 音声のために裏で保っている間につながり直した。新しいセッションへも「裏に回った」を送る
					this.sendVoiceBackgroundVisibility();
					// 通知のボタンの答えのために裏でつないだ（つながる前に頼まれていた）
					this.sendActionBackgroundVisibility();
				}
				const previous = this.state.workspace;
				if (previous?.desktopEpoch === incoming.desktopEpoch
					&& (incoming.revision < previous.revision || (incoming.revision === previous.revision && (previous.complete || !incoming.complete)))) {
					this.emit();
					this.reconcileTerminalOperationOutbox(incoming.desktopEpoch);
					this.refreshWarmLeaseTargets();
					if (firstReadyState) {
						this.resumeLiveSessionSubscriptions();
					}
					// 変化なしの「暖かい復帰」。**最も多く通る経路なので、ここの再生を忘れると
					// 投機attachの応答がほぼ毎回捨てられる。**
					this.replayResumeFrames();
					return;
				}
				// PC再起動直後の部分state（新epochだがwindow未ready）はmergeWorkspaceStateが旧表示を
				// 保持する。その間はterminal出力・agentチャットのキャッシュも道連れに消さないよう、
				// 「実際に適用されたworkspaceのepochが変わったか」で判定する。
				// 値が等しい部分は前回の参照を据え置く（構造共有）。complete:true の state は
				// JSON.parse 由来で全要素が新品参照になるため、これが無いとターミナル1件の
				// タイトル変更でも全画面が最大10Hzで再レンダーされる。
				const applied = reuseWorkspaceState(previous, mergeWorkspaceState(previous, incoming));
				const epochChanged = previous !== undefined && applied.desktopEpoch !== previous.desktopEpoch;
				this.state.workspace = applied;
				this.refreshWarmLeaseTargets();
				this.cancelStaleRendererRequests();
				if (epochChanged) {
					this.state.agentChats.clear();
					this.pendingAgentLiveResyncs.clear();
					// Rex のペインの会話の宛先（rexAgentRendererTarget）は desktopEpoch を含まない。会話を消したので、下の付け直しで
					// 取り直させる（今のターミナルは宛先に desktopEpoch が入るので、何もしなくても付け直される）
					for (const terminalKey of [...this.attachedAgentTargets.keys()]) {
						if (paradisIsRexPaneKey(terminalKey)) {
							this.attachedAgentTargets.delete(terminalKey);
						}
					}
					for (const stream of this.termStreams.values()) {
						stream.epoch = 0;
						stream.lastSeq = undefined;
						stream.unackedChars = 0;
						stream.cache = undefined;
						stream.rendererTarget = undefined;
					}
					this.cancelPendingAgentActions();
					this.cancelPendingRequests();
					for (const pending of this.agentControlTimers.values()) {
						clearTimeout(pending.timer);
					}
					this.agentControlTimers.clear();
					this.clearStaleWatchdogs();
					for (const pending of this.agentCommandCatalogTimers.values()) {
						clearTimeout(pending.timer);
					}
					this.agentCommandCatalogTimers.clear();
				}
				// 切断中に exit 通知を取り逃したケースに備え、現存しないターミナルの
				// agentChats エントリを掃除する。
				// Rex のペインの会話（rexAgentTerminals）は State ではなく Rex の一覧で片付ける
				const live = new Set([...this.state.workspace.terminals, ...this.state.rexAgentTerminals].map(terminal => terminal.terminalKey));
				for (const terminalKey of this.state.agentChats.keys()) {
					if (!live.has(terminalKey)) {
						this.state.agentChats.delete(terminalKey);
					}
				}
				for (const terminalKey of this.attachedAgents.keys()) {
					if (!live.has(terminalKey)) {
						this.attachedAgents.delete(terminalKey);
						this.attachedAgentTargets.delete(terminalKey);
						this.pendingAgentLiveResyncs.delete(terminalKey);
					}
				}
				for (const [terminalKey, pending] of this.agentControlTimers) {
					if (!live.has(terminalKey)) {
						clearTimeout(pending.timer);
						this.agentControlTimers.delete(terminalKey);
					}
				}
				for (const [terminalKey, pending] of this.agentCommandCatalogTimers) {
					if (!live.has(terminalKey)) {
						clearTimeout(pending.timer);
						this.agentCommandCatalogTimers.delete(terminalKey);
					}
				}
				for (const terminalKey of this.termStreams.keys()) {
					if (!live.has(terminalKey)) {
						this.termStreams.delete(terminalKey);
						this.attachedTerminalKeys.delete(terminalKey);
					}
				}
				// agentChats は上の掃除でミューテートしうるため、常に新参照へ
				// 差し替える（掃除が空振りでも安全側に倒す）。workspace 本体は revision が毎回
				// 進むので参照も毎回変わる。構造共有で据え置かれるのは配下の配列と要素なので、
				// 購読側が「必要な部分だけを購読する」前提は今も変わらない。
				this.emit({ agentChats: true });
				this.reconcileTerminalOperationOutbox(incoming.desktopEpoch);
				if (firstReadyState) {
					this.resumeLiveSessionSubscriptions();
				}
				this.replayResumeFrames();
				for (const [terminalKey, stream] of this.termStreams) {
					const target = this.rendererTargetFor(terminalKey);
					if (this.wantsTerminal(terminalKey, stream) && target !== undefined && target !== stream.rendererTarget) {
						this.attachTerminal(terminalKey);
					}
				}
				for (const terminalKey of this.attachedAgents.keys()) {
					const target = this.rendererTargetFor(terminalKey);
					if (target !== undefined && target !== this.attachedAgentTargets.get(terminalKey)) {
						this.sendAgentAttach(terminalKey);
					}
				}
			} catch { /* ignore malformed */ }
		} else if (frame.ch === 'term') {
			try {
				const msg = decodeBinaryTerminalData(frame.payload)
					?? JSON.parse(decodeUtf8(frame.payload)) as { t: string; operationId?: string; terminalKey?: string; data?: string; snapshot?: boolean; epoch?: number; seq?: number; cols?: number; rows?: number; unicode?: string; status?: string };
				if (msg.t === 'operation-result') {
					this.handleTerminalOperationResult(msg.operationId, msg.status);
					return;
				}
				// Rex 連携（rex.terminal.v1）の一覧・配信は Rex の受け口へ（features/rex/rexWire.ts）。Para Code のターミナルとは混ぜない
				if (paradisIsRexMessageType(msg.t) || paradisIsRexPaneKey(msg.terminalKey)) {
					if (msg.t === 'rex-list') {
						this.receiveRexAgentTerminals(msg);
					}
					for (const listener of [...this.rexListeners]) {
						listener(msg);
					}
					return;
				}
				if (typeof msg.terminalKey !== 'string' || !this.state.workspace?.terminals.some(terminal => terminal.terminalKey === msg.terminalKey)) {
					return;
				}
				if (msg.t === 'data' && typeof msg.data === 'string' && typeof msg.epoch === 'number' && typeof msg.seq === 'number') {
					if (!this.handleTermSyncData({ terminalKey: msg.terminalKey, data: msg.data, snapshot: msg.snapshot === true, epoch: msg.epoch, seq: msg.seq, cols: msg.cols, rows: msg.rows, unicode: msg.unicode })) {
						return;
					}
					// 出力は購読しているターミナルの表示（TermView）へ handleTermSyncData が直接渡す。店には持たない
					// （1 フレームごとに店全体を配り直すと、出力が多い間すべての画面の購読が走り続ける）。
					appLinkMetrics.noteTermData(msg.data.length);
				} else if (msg.t === 'viewport-revoked') {
					this.handleTerminalViewportRevoked(msg.terminalKey);
				} else if (msg.t === 'exit') {
					const stream = this.termStreams.get(msg.terminalKey);
					if (stream === undefined || typeof msg.epoch !== 'number' || msg.epoch !== stream.epoch) {
						return;
					}
					this.revokedViewportTerminals.delete(msg.terminalKey);
					for (const listener of stream.listeners) {
						listener({ kind: 'exit' });
					}
					this.termStreams.delete(msg.terminalKey);
					this.attachedTerminalKeys.delete(msg.terminalKey);
					// 閉じたターミナルは二度と再attachされないため、チャット履歴も掃除する。
					// （放置すると agentChats に使い捨てターミナル分のチャットが蓄積し続ける）
					this.state.agentChats.delete(msg.terminalKey);
					this.attachedAgents.delete(msg.terminalKey);
					this.attachedAgentTargets.delete(msg.terminalKey);
					this.pendingAgentLiveResyncs.delete(msg.terminalKey);
					this.emit({ agentChats: true });
				}
			} catch { /* ignore */ }
		} else if (frame.ch === 'notify') {
			// 「裏に回った」の確認（W2-34）。通知の一覧には入れない。
			const visibility = decodeNotifyVisibility(frame.payload);
			if (visibility !== undefined) {
				if (visibility.t === 'visibility-ack' && visibility.id !== undefined) {
					this.visibilityAcks.get(visibility.id)?.(visibility.state === 'background');
				}
				return;
			}
			// PC の片付けの台帳の、前に受け取った番号より後（notify.dismiss-sync.v1。Q242 A）。
			const dismissLog = decodeNotifyDismissLog(frame.payload);
			if (dismissLog !== undefined) {
				this.applyPcDismissals(dismissLog.ids);
				this.setNotifyDismissOutbox({ cursor: { ledger: dismissLog.ledger, seq: dismissLog.seq }, entries: this.notifyDismissOutbox.entries });
				return;
			}
			const control = decodeNotifyControl(frame.payload);
			if (control?.t === 'dismissed') {
				// 他端末・PC がこの通知を処理済みにした（本機の一覧からも消す。無ければ何もしない）。
				this.applyPcDismissals([control.id]);
				return;
			}
			if (control?.t === 'dismissed-token') {
				// PC自身がそのエージェント(agentToken)のペインを確認済みにした。同じagentTokenを持つ通知をまとめて一覧から消す。
				// 許可・質問は残す（Q243 A。PC で見ただけでは片付けず、回答が成立したら PC が ID で知らせる）。
				// 回答で片付けを知らせない旧 PC（notify.dismiss-sync.v1 なし）では、今までどおり許可・質問も消す。
				const keepPrompts = this.hasPcCapability(PcCapability.NotifyDismissSync);
				this.onNotifyHandled?.({ ids: [], tokens: [control.token], ...(keepPrompts ? { keepPrompts } : {}) });
				const handledByToken = (n: { readonly agentToken?: string; readonly kind: string }) => n.agentToken === control.token && (!keepPrompts || n.kind !== 'agent-question');
				if (this.state.notifications.some(handledByToken)) {
					this.state.notifications = this.state.notifications.filter(n => !handledByToken(n));
					this.emit({ notifications: true });
				}
				return;
			}
			try {
				const payload = decodeNotify(frame.payload);
				// 重複IDは無視。新しい順に最大50件保持。
				if (!this.pendingNotificationDismissals.has(payload.id) && !this.state.notifications.some(n => n.id === payload.id)) {
					this.state.notifications = [payload, ...this.state.notifications].slice(0, 50);
					this.emit({ notifications: true });
					this.onNotify?.(payload);
				}
			} catch { /* ignore */ }
		}
	}

	/**
	 * 同期プロトコルのターミナルデータ1フレームを処理する。
	 * - epoch不一致（再attach前の旧世代）は捨てる
	 * - snapshot はリプレイキャッシュを起点から作り直し、購読者へ「バッファ置き換え」として流す
	 * - data は seq 連続性を検証し、欠落を検出したら新epochで再attachしてsnapshotから復旧する
	 * - 受信文字数に応じてACKを返す（PC側フロー制御の材料。snapshotは大きいので即ACK）
	 */
	private handleTermSyncData(msg: { terminalKey: string; data: string; snapshot: boolean; epoch: number; seq: number; cols?: number; rows?: number; unicode?: string }): boolean {
		const stream = this.termStreams.get(msg.terminalKey);
		if (!stream || msg.epoch !== stream.epoch) {
			return false;
		}
		if (msg.snapshot) {
			stream.lastSeq = msg.seq;
			const ev: TermStreamEvent = {
				kind: 'snapshot', data: msg.data,
				...(msg.cols !== undefined ? { cols: msg.cols } : {}),
				...(msg.rows !== undefined ? { rows: msg.rows } : {}),
				...(msg.unicode !== undefined ? { unicode: msg.unicode } : {}),
			};
			stream.cache = { events: [ev], chars: msg.data.length };
			for (const listener of stream.listeners) {
				listener(ev);
			}
			this.sendTermAck(msg.terminalKey, stream);
			return true;
		}
		if (stream.lastSeq === undefined) {
			// snapshot受信前のライブ出力。この後に届くsnapshotへ反映済みなので捨てる。
			return false;
		}
		if (msg.seq !== stream.lastSeq + 1) {
			// seq欠落（リレー再接続時の取りこぼし等）。新epochで再attachし、snapshotから復旧する。
			this.attachTerminal(msg.terminalKey);
			return false;
		}
		stream.lastSeq = msg.seq;
		const ev: TermStreamEvent = { kind: 'data', data: msg.data };
		if (stream.cache) {
			stream.cache.events.push(ev);
			stream.cache.chars += msg.data.length;
			if (stream.cache.chars > TERM_REPLAY_CACHE_LIMIT) {
				// 上限超過は丸ごと捨てる（部分保持はエスケープシーケンスを壊す）。次のsnapshotで再構築。
				stream.cache = undefined;
			}
		}
		for (const listener of stream.listeners) {
			listener(ev);
		}
		stream.unackedChars += msg.data.length;
		if (stream.unackedChars >= TERM_ACK_CHARS) {
			this.sendTermAck(msg.terminalKey, stream);
		}
		return true;
	}

	private sendTermAck(terminalKey: string, stream: TermStreamState): void {
		stream.unackedChars = 0;
		if (stream.lastSeq !== undefined) {
			void this.sendTerm(terminalKey, { t: 'ack', epoch: stream.epoch, seq: stream.lastSeq });
		}
	}

	private handleAgentFrame(frame: Uint8Array): void {
		// attach で交渉した gzip の応答（magic 付き）。壊れていれば捨てる（rev の飛びで attach し直して追いつく）
		const payload = isGzipJsonResponse(frame) ? decodeGzipJsonResponse(frame) : frame;
		if (payload === undefined) {
			return;
		}
		try {
			const msg = JSON.parse(decodeUtf8(payload)) as {
				t: string; id: number; token?: string; reason?: string; agent?: string; epoch?: string; rev?: number; index?: number;
				messages?: AgentChatMessage[]; truncated?: boolean; info?: AgentSessionInfo; live?: AgentLiveState | null; liveRevision?: number; liveAppend?: unknown; activity?: AgentActivityState | null;
				requestId?: string; activityId?: string; error?: string; models?: AgentModelOption[]; commands?: unknown; format?: unknown; late?: unknown; status?: string; code?: string; message?: string; consumed?: boolean; capabilities?: { agentActions?: unknown; claudeSettings?: unknown }; interaction?: AgentInteraction | null;
			};
			if (typeof msg.id !== 'number') {
				return;
			}
			const terminalKey = this.terminalKeyForAgentFrame(msg.id, msg.token);
			if (terminalKey === undefined) {
				return; // 別ウィンドウで同じterminalIdを持つペインからの応答
			}
			const rendererTarget = this.rendererTargetFor(terminalKey);
			if (rendererTarget === undefined || this.attachedAgentTargets.get(terminalKey) !== rendererTarget) {
				return; // pending/交代済みRendererから遅れて届いた応答
			}
			if (typeof msg.requestId === 'string' && this.settleAgentReply(terminalKey, rendererTarget, msg as unknown as Record<string, unknown>)) {
				return;
			}
			const parsedActivity = msg.activity !== null ? parseAgentActivityState(msg.activity) : undefined;
			const parsedInteraction = msg.interaction !== null ? parseAgentInteraction(msg.interaction) : undefined;
			// PC で開いている画面（agent.panel.v1）。delta では届いたときだけ置き換える（null は閉じた）。attach の応答
			// （capabilities 付き）は今の状態を丸ごと運ぶので、無ければ閉じている
			const panelPresent = Object.prototype.hasOwnProperty.call(msg, 'panel');
			const parsedPanel = panelPresent ? parseAgentPanel((msg as { panel?: unknown }).panel) : undefined;
			// PC の入力欄の書きかけ（agent.pc-draft.v1）も同じ。delta では届いたときだけ置き換え（null は無くなった）、attach の応答に
			// 無ければ書きかけは無い
			const pcDraftPresent = Object.prototype.hasOwnProperty.call(msg, 'pcDraft');
			const parsedPcDraft = pcDraftPresent ? parseAgentPcDraft((msg as { pcDraft?: unknown }).pcDraft) : undefined;
			// 任意項目。届いたときだけ丸ごと置き換える（delta で無ければ手元のまま）。
			// 時刻は PC の時計で届くので、PC の送信時刻（monitorsAt）との差で手元の時計へ直す。
			const rawMonitors = parseAgentMonitors((msg as { monitors?: unknown }).monitors);
			const parsedMonitors = rawMonitors !== undefined ? localizeAgentMonitors(rawMonitors, (msg as { monitorsAt?: unknown }).monitorsAt, Date.now()) : undefined;
			// バックグラウンドのシェル（agent.shells.v1）も同じく、届いたときだけ丸ごと置き換える。
			const rawShells = parseAgentShells((msg as { shells?: unknown }).shells);
			const parsedShells = rawShells !== undefined ? localizeAgentShells(rawShells, (msg as { shellsAt?: unknown }).shellsAt, Date.now()) : undefined;
			const parsedShellsAccess = rawShells !== undefined ? parseAgentShellsAccess((msg as { shellsAccess?: unknown }).shellsAccess) : undefined;
			// Workflow の実行（agent.workflows.v1）も届いたときだけ丸ごと置き換える（PC は変わったときだけ載せる）。
			const rawWorkflows = parseAgentWorkflows((msg as { workflows?: unknown }).workflows);
			const parsedWorkflows = rawWorkflows !== undefined ? localizeAgentWorkflows(rawWorkflows, (msg as { workflowsAt?: unknown }).workflowsAt, Date.now()) : undefined;
			// チーム（agent.teams.v1）も届いたときだけ丸ごと置き換える（PC は変わったときだけ載せる）。
			const rawTeams = parseAgentTeams((msg as { teams?: unknown }).teams);
			const parsedTeams = rawTeams !== undefined ? localizeAgentTeams(rawTeams, (msg as { teamsAt?: unknown }).teamsAt, Date.now()) : undefined;
			// 会話の状態（agent.session-status.v1）も届いたときだけ置き換える（PC は snapshot では必ず、それ以外は変わったときだけ載せる）
			const rawSessionStatus = parseAgentSessionStatus((msg as { sessionStatus?: unknown }).sessionStatus);
			const parsedSessionStatus = rawSessionStatus !== undefined ? localizeAgentSessionStatus(rawSessionStatus, (msg as { sessionStatusAt?: unknown }).sessionStatusAt, Date.now()) : undefined;
			// Codex の非同期の質問（agent.async-questions.v1）も届いたときだけ丸ごと置き換える（全部答えたら空の配列が届く）
			const parsedAsyncQuestions = parseAsyncQuestions((msg as { asyncQuestions?: unknown }).asyncQuestions);
			if (msg.t === 'activity-detail' && typeof msg.requestId === 'string' && typeof msg.activityId === 'string') {
				const pending = this.pendingActivityDetails.get(msg.requestId);
				if (pending === undefined || pending.terminalKey !== terminalKey || pending.rendererTarget !== rendererTarget || pending.activityId !== msg.activityId) { return; }
				clearTimeout(pending.timer);
				this.pendingActivityDetails.delete(msg.requestId);
				if (typeof msg.error === 'string') { pending.reject(new Error(msg.error)); return; }
				const rawMessages = (msg as unknown as { messages?: unknown }).messages;
				if (!Array.isArray(rawMessages)) { pending.reject(new Error('SubAgent 詳細の応答が不正です')); return; }
				const messages: AgentActivityDetailMessage[] = [];
				for (const candidate of rawMessages.slice(-200)) {
					if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) { continue; }
					const item = candidate as Record<string, unknown>;
					if ((item['role'] === 'user' || item['role'] === 'assistant' || item['role'] === 'tool') && (item['kind'] === 'text' || item['kind'] === 'thinking' || item['kind'] === 'tool') && typeof item['text'] === 'string') {
						const advisor = parseAgentAdvisorInfo(item['advisor']);
						messages.push({
							role: item['role'], kind: item['kind'], text: item['text'].slice(0, 6_000),
							...(item['truncated'] === true || item['text'].length > 6_000 ? { truncated: true } : {}),
							...(typeof item['agentId'] === 'string' && item['agentId'].length <= 200 ? { agentId: item['agentId'] } : {}),
							...(advisor !== undefined ? { advisor } : {}),
							...(item['toolKind'] === 'tool_use' || item['toolKind'] === 'tool_result' ? { toolKind: item['toolKind'] } : {}),
							...(typeof item['tool'] === 'string' && item['tool'].length <= 200 ? { tool: item['tool'] } : {}),
							...(typeof item['toolUseId'] === 'string' && item['toolUseId'].length <= 500 ? { toolUseId: item['toolUseId'] } : {}),
							...(typeof item['ts'] === 'number' && Number.isFinite(item['ts']) ? { ts: item['ts'] } : {}),
							...(item['isError'] === true ? { isError: true } : {}),
						});
					}
				}
				pending.resolve(messages);
				return;
			}
			if (msg.t === 'tool-full' && typeof msg.requestId === 'string') {
				const pending = this.pendingToolFulls.get(msg.requestId);
				if (pending === undefined || pending.terminalKey !== terminalKey || pending.rendererTarget !== rendererTarget || pending.rev !== msg.rev) { return; }
				clearTimeout(pending.timer);
				this.pendingToolFulls.delete(msg.requestId);
				if (typeof msg.error === 'string') { pending.reject(new Error(msg.error)); return; }
				const text = (msg as unknown as { text?: unknown }).text;
				if (typeof text !== 'string') { pending.reject(new Error('全文の応答が不正です')); return; }
				pending.resolve(text);
				return;
			}
			if (msg.t === 'tool-image' && typeof msg.requestId === 'string') {
				const pending = this.pendingToolImages.get(msg.requestId);
				if (pending === undefined || pending.terminalKey !== terminalKey || pending.rendererTarget !== rendererTarget || pending.rev !== msg.rev || pending.index !== msg.index) { return; }
				clearTimeout(pending.timer);
				this.pendingToolImages.delete(msg.requestId);
				if (typeof msg.error === 'string') { pending.reject(new Error(msg.error)); return; }
				const raw = msg as unknown as { mediaType?: unknown; data?: unknown };
				// data URI へそのまま埋めるため、base64 と mediaType の形をここで確かめる。
				if (typeof raw.mediaType !== 'string' || !/^image\/[a-zA-Z0-9.+-]{1,60}$/.test(raw.mediaType)
					|| typeof raw.data !== 'string' || raw.data.length === 0 || !/^[A-Za-z0-9+/=]+$/.test(raw.data)) {
					pending.reject(new Error('画像の応答が不正です'));
					return;
				}
				pending.resolve({ mediaType: raw.mediaType, data: raw.data });
				return;
			}
			if (msg.t === 'none') {
				this.clearAgentControlTimeout(terminalKey);
				this.clearAgentCommandCatalogTimeout(terminalKey);
				this.pendingAgentLiveResyncs.delete(terminalKey);
				this.state.agentChats.set(terminalKey, { agent: '', epoch: '', rev: -1, messages: [], truncated: false, none: true, ...(msg.reason === 'ambiguous' ? { unavailable: 'ambiguous' as const } : {}), syncedAt: Date.now() });
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'snapshot') {
				const previous = this.state.agentChats.get(terminalKey);
				this.pendingAgentLiveResyncs.delete(terminalKey);
				if (previous?.epoch !== msg.epoch) {
					this.clearAgentControlTimeout(terminalKey);
					this.clearAgentCommandCatalogTimeout(terminalKey);
				}
				this.state.agentChats.set(terminalKey, {
					syncedAt: Date.now(),
					agent: msg.agent ?? 'claude',
					epoch: msg.epoch ?? '',
					rev: msg.rev ?? -1,
					messages: normalizeAgentChatMessages(msg.messages),
					truncated: msg.truncated === true,
					...(msg.info !== undefined ? { info: msg.info } : {}),
					...(msg.live !== undefined && msg.live !== null ? { live: msg.live } : {}),
					...(isNonNegativeSafeInteger(msg.liveRevision) ? { liveRevision: msg.liveRevision } : {}),
					...(parsedActivity !== undefined ? { activity: parsedActivity } : {}),
					...(parsedMonitors !== undefined ? { monitors: parsedMonitors } : {}),
					...(parsedShells !== undefined ? { shells: parsedShells, ...(parsedShellsAccess !== undefined ? { shellsAccess: parsedShellsAccess } : {}) } : {}),
					...(parsedWorkflows !== undefined ? { workflows: parsedWorkflows } : {}),
					...(parsedTeams !== undefined ? { teams: parsedTeams } : {}),
					...(parsedSessionStatus !== undefined ? { sessionStatus: parsedSessionStatus } : {}),
					...(parsedAsyncQuestions !== undefined ? { asyncQuestions: parsedAsyncQuestions } : {}),
					...(msg.capabilities?.agentActions === true ? { capabilities: { agentActions: true as const, ...(msg.capabilities.claudeSettings === true ? { claudeSettings: true as const } : {}) } } : {}),
					...(parsedInteraction !== undefined ? { interaction: parsedInteraction } : {}),
					...(parsedPanel !== undefined && parsedPanel !== null ? { panel: parsedPanel } : {}),
					...(parsedPcDraft !== undefined && parsedPcDraft !== null ? { pcDraft: parsedPcDraft } : {}),
					...(previous?.modelControl !== undefined && previous.epoch === msg.epoch ? { modelControl: previous.modelControl } : {}),
					...(previous?.commandCatalog !== undefined && previous.epoch === msg.epoch ? { commandCatalog: previous.commandCatalog } : {}),
					...(previous?.slashRejection !== undefined ? { slashRejection: previous.slashRejection } : {}),
				});
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'delta') {
				const existing = this.state.agentChats.get(terminalKey);
				if (!existing || existing.epoch !== msg.epoch) {
					// epoch不一致の差分は適用できない → 全量を取り直す（欠落したまま表示しない）。
					if (this.attachedAgents.has(terminalKey)) {
						this.sendAgentAttach(terminalKey);
					}
					return;
				}
				const appliedLiveAppend = msg.liveAppend !== undefined
					? applyAgentLiveAppendPatch(existing.live, existing.liveRevision, msg.liveAppend)
					: undefined;
				if (msg.liveAppend !== undefined && appliedLiveAppend === undefined) {
					// 表示中の全文は保持し、壊れた差分ごとにattachを連打しない。
					if (this.attachedAgents.has(terminalKey) && !this.pendingAgentLiveResyncs.has(terminalKey)) {
						this.pendingAgentLiveResyncs.add(terminalKey);
						this.sendAgentAttach(terminalKey);
					}
					return;
				}
				if (msg.live !== undefined || appliedLiveAppend !== undefined) {
					this.pendingAgentLiveResyncs.delete(terminalKey);
				}
				// rev の飛び（リレーのフレーム落ち等）を検出したら、黙って継ぎ足さず差分を
				// 取り直す（sendAgentAttach が afterRev 付きで欠落分から再取得する）。
				const incoming = normalizeAgentChatMessages(msg.messages);
				const lastKnownRev = existing.messages[existing.messages.length - 1]?.rev ?? existing.rev - 1;
				const minIncomingRev = incoming.length > 0 ? Math.min(...incoming.map(m => m.rev)) : undefined;
				if (minIncomingRev !== undefined && minIncomingRev > lastKnownRev + 1) {
					if (this.attachedAgents.has(terminalKey)) {
						this.sendAgentAttach(terminalKey);
					}
					return;
				}
				// 重複revは捨てる（再attach応答と押し出しdeltaの競合対策）。
				const fresh = incoming.filter(m => !existing.messages.some(e => e.rev === m.rev));
				const withoutLive = msg.live !== undefined
					? (({ live: _live, liveRevision: _liveRevision, ...rest }) => rest)(existing)
					: existing;
				const withoutActivity = msg.activity === null ? (({ activity: _activity, ...rest }) => rest)(withoutLive) : withoutLive;
				const withoutInteraction = msg.interaction === null ? (({ interaction: _interaction, ...rest }) => rest)(withoutActivity) : withoutActivity;
				// stale を落としてよいのは、PCが「今の要求」を一緒に運んできた delta だけ。
				//
				// PCはライブ本文や info の押し出しでも delta を送るが、それらは `messages: []` で
				// `interaction` を持たない。エージェントが走行中は最大10Hzで流れるうえ、購読登録は
				// attach の応答生成より先に済むため、これらは**再attachの応答を追い越す**。無条件に
				// 落とすと、追い越された瞬間に古い interaction のままガードだけが外れ、回答APIを
				// 持たない旧PCへ走行中のPTYへ選択肢のキーが入る（delete をやめた分の退行になる）。
				const base = msg.interaction !== undefined
					? (({ stale: _stale, ...rest }) => rest)(withoutInteraction)
					: withoutInteraction;
				const merged = [...existing.messages, ...fresh];
				// 前の差分で切った分は持ち越さない（1 回だけ渡す）。
				const { trimmedByDelta: _previousTrim, ...keptAll } = base;
				const keptPanel = panelPresent || msg.capabilities?.agentActions === true ? (({ panel: _panel, ...rest }) => rest)(keptAll) : keptAll;
				const kept = pcDraftPresent ? (({ pcDraft: _pcDraft, ...rest }) => rest)(keptPanel) : keptPanel;
				this.state.agentChats.set(terminalKey, {
					...kept,
					rev: msg.rev ?? existing.rev,
					// 新しい発言が無い差分（ライブ本文・info だけ）では配列を作り直さない。会話の画面が行を組み直さずに済む
					messages: fresh.length === 0 && existing.messages.length <= 500 ? existing.messages : merged.slice(-500),
					syncedAt: Date.now(),
					// 500 件で切ったら、前が省略されていることを示す（さかのぼって読む案内を出すため。レビュー M5）。切った分は
					// 古い発言へ繰り入れられるように渡す（差分 1 回に 500 件を超える発言が載ると、差分自身の古い側も切れるため）。
					...(merged.length > 500 ? { truncated: true, trimmedByDelta: { epoch: existing.epoch, messages: merged.slice(0, merged.length - 500) } } : {}),
					...(msg.info !== undefined ? { info: msg.info } : {}),
					...(msg.live !== undefined && msg.live !== null ? { live: msg.live } : {}),
					...(msg.live !== undefined && isNonNegativeSafeInteger(msg.liveRevision) ? { liveRevision: msg.liveRevision } : {}),
					...(appliedLiveAppend !== undefined ? appliedLiveAppend : {}),
					...(parsedActivity !== undefined ? { activity: parsedActivity } : {}),
					...(parsedMonitors !== undefined ? { monitors: parsedMonitors } : {}),
					...(parsedShells !== undefined ? { shells: parsedShells, ...(parsedShellsAccess !== undefined ? { shellsAccess: parsedShellsAccess } : {}) } : {}),
					...(parsedWorkflows !== undefined ? { workflows: parsedWorkflows } : {}),
					...(parsedTeams !== undefined ? { teams: parsedTeams } : {}),
					...(parsedSessionStatus !== undefined ? { sessionStatus: parsedSessionStatus } : {}),
					...(parsedAsyncQuestions !== undefined ? { asyncQuestions: parsedAsyncQuestions } : {}),
					...(msg.capabilities?.agentActions === true ? { capabilities: { agentActions: true as const, ...(msg.capabilities.claudeSettings === true ? { claudeSettings: true as const } : {}) } } : {}),
					...(parsedInteraction !== undefined ? { interaction: parsedInteraction } : {}),
					...(parsedPanel !== undefined && parsedPanel !== null ? { panel: parsedPanel } : {}),
					...(parsedPcDraft !== undefined && parsedPcDraft !== null ? { pcDraft: parsedPcDraft } : {}),
				});
				// ターン継続中（live あり）の高頻度な delta だけ throttle でまとめる。ターン終了
				// （live === null）や live 情報を伴わない確定 delta は即時反映する（追従の遅延・
				// 取りこぼしを避ける）。
				if ((msg.live !== undefined && msg.live !== null) || appliedLiveAppend !== undefined) {
					this.emitAgentStreamThrottled();
				} else {
					this.flushAgentEmit();
					this.emit({ agentChats: true });
				}
				return;
			}
			if (msg.t === 'action-result' && typeof msg.requestId === 'string' && msg.late === true) {
				this.handleLateSlashRejection(terminalKey, msg.requestId, msg.status, msg.code, msg.message);
				return;
			}
			if (msg.t === 'action-result' && typeof msg.requestId === 'string') {
				const pending = this.pendingAgentActions.get(msg.requestId);
					if (pending === undefined || pending.terminalKey !== terminalKey || pending.rendererTarget !== rendererTarget || (msg.status !== 'accepted' && msg.status !== 'rejected')) {
					return;
				}
				clearTimeout(pending.timer);
				this.pendingAgentActions.delete(msg.requestId);
				const earlyRejection = msg.status === 'accepted' ? this.takeEarlyLateRejection(msg.requestId, terminalKey) : undefined;
				if (earlyRejection !== undefined) {
					// 受け付けより先に遅い断りが届いていた: 受け付けを断りに差し替える
					pending.resolve({ status: 'rejected', code: AGENT_SLASH_COMMAND_REJECTED_CODE, message: earlyRejection });
					return;
				}
				if (msg.status === 'accepted' && pending.slashText !== undefined) {
					this.rememberAcceptedSlashSend(msg.requestId, terminalKey, pending.slashText);
				}
				pending.resolve(toAgentMessageSendResult(msg.status, msg.consumed === true, typeof msg.message === 'string' ? msg.message : undefined, typeof msg.code === 'string' ? msg.code : undefined));
				return;
			}
			if (msg.t === 'model-catalog' && typeof msg.requestId === 'string' && Array.isArray(msg.models)) {
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.modelControl?.requestId !== msg.requestId) {
					return;
				}
				const models = parseAgentModelOptions(msg.models);
				this.clearAgentControlTimeout(terminalKey, msg.requestId);
				this.state.agentChats.set(terminalKey, {
					...existing,
					modelControl: models.length > 0
						? { status: 'ready', models }
						: { status: 'error', models: [], errorCode: 'invalid-response', errorMessage: 'Codex のモデル一覧レスポンスが不正です' },
				});
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'command-catalog' && typeof msg.requestId === 'string' && Array.isArray(msg.commands)) {
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.commandCatalog?.requestId !== msg.requestId) {
					return;
				}
				const commands = parseAgentCommandOptions(msg.commands, msg.format);
				this.clearAgentCommandCatalogTimeout(terminalKey, msg.requestId);
				this.state.agentChats.set(terminalKey, {
					...existing,
					commandCatalog: commands.length > 0
						? { status: 'ready', commands }
						: { status: 'error', commands: [], errorMessage: 'コマンド一覧のレスポンスが不正です' },
				});
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'command-catalog-error' && typeof msg.requestId === 'string') {
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.commandCatalog?.requestId !== msg.requestId) {
					return;
				}
				this.clearAgentCommandCatalogTimeout(terminalKey, msg.requestId);
				this.state.agentChats.set(terminalKey, {
					...existing,
					commandCatalog: { status: 'error', commands: existing.commandCatalog.commands, errorMessage: typeof msg.message === 'string' ? msg.message.slice(0, 500) : 'コマンド一覧を取得できませんでした' },
				});
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'model-control-error' && typeof msg.requestId === 'string') {
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.modelControl?.requestId !== msg.requestId) {
					return;
				}
				this.clearAgentControlTimeout(terminalKey, msg.requestId);
				this.state.agentChats.set(terminalKey, {
					...existing,
					modelControl: {
						status: 'error', models: existing.modelControl.models,
						errorCode: msg.code ?? 'unavailable', errorMessage: msg.message ?? 'モデル一覧を取得できませんでした',
					},
				});
				this.emit({ agentChats: true });
				return;
			}
			if (msg.t === 'settings-update' && typeof msg.requestId === 'string') {
				const existing = this.state.agentChats.get(terminalKey);
				if (existing?.modelControl?.requestId !== msg.requestId) {
					return;
				}
				if (msg.status === 'pending') {
					return; // 送信時点ですでにupdatingへ遷移済み
				}
				if (msg.status !== 'confirmed' && msg.status !== 'failed') {
					return;
				}
				this.clearAgentControlTimeout(terminalKey, msg.requestId);
				if (msg.status === 'confirmed') {
					this.state.agentChats.set(terminalKey, {
						...existing,
						...(msg.info !== undefined ? { info: msg.info } : {}),
						modelControl: { status: 'ready', models: existing.modelControl.models },
					});
				} else if (msg.status === 'failed') {
					this.state.agentChats.set(terminalKey, {
						...existing,
						modelControl: {
							status: 'error', models: existing.modelControl.models,
							errorCode: msg.code ?? 'unavailable', errorMessage: msg.message ?? '設定を更新できませんでした',
						},
					});
				}
				this.emit({ agentChats: true });
			}
		} catch { /* ignore */ }
	}

	/** 直近に onChange へ渡したスナップショット（未変更コレクションの参照据え置きに使う）。 */
	private lastEmitted: StoreState | undefined;

	/** ストリーミング delta の emit を coalesce するためのタイマー／保留フラグ。 */
	private agentEmitTimer: ReturnType<typeof setTimeout> | undefined;
	private agentEmitPending = false;

	/**
	 * エージェント応答のストリーミング中（ターン継続中の delta）専用の emit。1文字ごとに
	 * emit すると購読側（チャット画面）が過剰に再レンダリングし、入力欄のIME変換が
	 * 妨げられたり描画が重くなる。そこで leading + trailing の throttle（AGENT_STREAM_EMIT_MS）で
	 * まとめる。最初の delta は即時反映し、以後 window 内の更新は末尾の1回にまとめる。
	 * trailing を必ず発火させるため、最後の delta を取りこぼさない。ターン終了・スナップショット等の
	 * 重要フレームは呼び出し側が flushAgentEmit + 即時 emit で確実に反映すること。
	 */
	private emitAgentStreamThrottled(): void {
		if (this.agentEmitTimer !== undefined) {
			this.agentEmitPending = true;
			return;
		}
		this.emit({ agentChats: true });
		this.agentEmitTimer = setTimeout(() => {
			this.agentEmitTimer = undefined;
			if (this.agentEmitPending) {
				this.agentEmitPending = false;
				this.emitAgentStreamThrottled();
			}
		}, AGENT_STREAM_EMIT_MS);
	}

	/** 保留中のストリーミング emit を破棄する（即時 emit する重要フレームの直前に呼ぶ）。 */
	private flushAgentEmit(): void {
		if (this.agentEmitTimer !== undefined) {
			clearTimeout(this.agentEmitTimer);
			this.agentEmitTimer = undefined;
		}
		this.agentEmitPending = false;
	}

	/**
	 * 状態変化を購読側へ通知する。notifications / agentChats の2コレクションは
	 * ミューテートしても参照は変わらないため、明示的に新しい参照へ差し替えないと Zustand の
	 * useShallow セレクタが変化を検知できない。逆に「毎回すべて new し直す」と、どのチャネルの
	 * 更新でも全画面が再レンダーされてしまう（バッテリー・描画コスト）。
	 *
	 * そこで changed で「今回中身を書き換えたコレクション」だけを新しい参照にし、書き換えていない
	 * ものは前回 emit した参照をそのまま渡す。これにより変更と参照更新が機械的に1対1で対応する。
	 * コレクションをミューテートした呼び出し元は、対応するフラグを必ず立てること
	 * （立て忘れると「更新したのに画面が変わらない」表示バグになる）。
	 *
	 * connection / pcOnline / workspace / browserFrame は常に丸ごと再代入されるスカラ相当なので、
	 * this.state の現在値をそのまま渡せば参照比較が正しく働く（changed で管理する必要はない）。
	 */
	private emit(changed?: { notifications?: boolean; agentChats?: boolean }): void {
		const prev = this.lastEmitted;
		const next: StoreState = {
			connection: this.state.connection,
			pcOnline: this.state.pcOnline,
			pairingRejected: this.state.pairingRejected,
			sessionProtocolReady: this.state.sessionProtocolReady,
			pushRegistered: this.state.pushRegistered,
			workspace: this.state.workspace,
			protocolError: this.state.protocolError,
			updateRequired: this.state.updateRequired,
			terminalOperationIssue: this.state.terminalOperationIssue,
			unknownTerminalOperationCount: this.state.unknownTerminalOperationCount,
			browserFrame: this.state.browserFrame,
			browserPage: this.state.browserPage,
			browserFocus: this.state.browserFocus,
			browserInputRejected: this.state.browserInputRejected,
			browserCursors: this.state.browserCursors,
			initializing: this.state.initializing,
			initError: this.state.initError,
			notifications: (!prev || changed?.notifications) ? [...this.state.notifications] : prev.notifications,
			agentChats: (!prev || changed?.agentChats) ? new Map(this.state.agentChats) : prev.agentChats,
			rexAgentTerminals: this.state.rexAgentTerminals,
		};
		this.lastEmitted = next;
		this.onChange(next);
	}
}

// base64（依存を足さず、@para/protocol の base64url を使う）。
import { fromBase64Url as fromB64, toBase64Url as toB64 } from '@para/protocol';
