/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// IDE 操作ツール（O1）のウィンドウ側の受け口。shared process の MCP サーバーが「呼び出し元ペインを
// 所有するウィンドウ」だけへ振り分けて呼ぶので、ここに来る要求はこのウィンドウのペインからのもの。
//
// ここで決めること:
//  - 対象のターミナルの特定（ID はペイントークンのハッシュ。トークンそのものはエージェントへ出さない）
//  - 範囲: 読み取りは同じスペースと呼び出し元が作ったもの（設定でウィンドウ全体）。送信は同じスペース
//    （設定でウィンドウ全体）と呼び出し元が作ったもの。閉じる・削除は呼び出し元が作ったものだけ。
//    所属は台帳の記録だけで決める（記録の無いターミナルを今のスペースとみなさない）
//  - 「誰が作ったか」「誰が子か」の台帳。ワークスペースの保存領域に ID（トークンのハッシュ）だけで残し、
//    ターミナルが閉じたら消す。子（エージェントのツールで起動したペイン）はさらに起動・作成できない
//  - 作成の上限と、送信・起動の利用者への知らせ
//
// 設定（送信・作成の可否）は shared process でも見ているが、ここでも見る（どちらか片方の
// 取りこぼしで送らないように）。

import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ParadisCliTouchIdMethod, ParadisCliTouchIdResult, PARADIS_CLI_TOUCH_ID_CHANNEL } from '../../cliExternal/common/paradisCliTouchId.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { disposableTimeout, raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { getActiveWindow } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { PromptInputState } from '../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, NotificationPriority, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IPathService } from '../../../../workbench/services/path/common/pathService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisCollectLivePaneInstances } from '../../agentBrowser/browser/paradisLivePaneInstances.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisAgentModelCatalogService } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import {
	IParadisAgentStatusStore,
	IParadisSpaceEntry,
	IParadisTerminalScopeService,
	IParadisWorkspaceRepository,
	IParadisWorkspaceSwitchService,
	IParadisWorktree,
	IParadisWorktreeService,
	PARADIS_REMOVE_WORKTREE_COMMAND_ID,
	paradisListSpaces,
	paradisResolveInstanceSpace,
	paradisWorktreeStateKey,
} from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisAgentCommandTemplate, ParadisAgentPromptQuotingError } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { paradisDefaultWorktreeParent, paradisLaunchAgentInWorkspace, paradisOpenEditorTerminalInSpace, paradisRunWorktreeCreateFlow } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { paradisAgentIdeCanPasteMultiline, paradisTerminalRunsAgentCli } from '../browser/paradisAgentIdeTerminalInput.js';
import {
	PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING,
	PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING,
	PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING,
	PARADIS_AGENT_IDE_CONTEXT_LINES,
	PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING,
	PARADIS_AGENT_IDE_LAUNCH_GRACE_MS,
	PARADIS_AGENT_IDE_MAX_CREATED_PER_CALLER,
	PARADIS_AGENT_IDE_MAX_CREATED_PER_WINDOW,
	PARADIS_AGENT_IDE_MAX_SCROLLBACK_LINES,
	PARADIS_AGENT_IDE_MAX_SPACES_PER_CALLER,
	PARADIS_AGENT_IDE_METHOD,
	PARADIS_AGENT_IDE_OUT_OF_READ_SCOPE_MESSAGE,
	PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING,
	PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE,
	ParadisAgentIdeKey,
	ParadisAgentIdeRequest,
	ParadisAgentIdeResult,
	ParadisAgentIdeTerminalStatus,
	paradisAgentIdeActionScope,
	paradisAgentIdeActionsAllowed,
	paradisAgentIdeKeySequence,
	paradisAgentIdeAgentMessageBody,
	paradisAgentIdeBuiltinMessagePrefix,
	paradisAgentIdeClientMessagePrefix,
	paradisAgentIdeMarkAgentInput,
	PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING,
	paradisAgentIdeChoiceMenuOf,
	paradisAgentIdeFolderUri,
	paradisAgentIdeNeedsHuman,
	paradisAgentIdeScreenShowsPrompt,
	paradisAgentIdeSpacePath,
	paradisAgentIdeStatusLabel,
	paradisAgentIdeTailLines,
	paradisAgentIdeUntrustedTitle,
	paradisAgentIdeWorktreeLocationRefusal,
	paradisAgentIdeTerminalId,
	paradisAgentIdeClientTierAllows,
	ParadisAgentIdeClientTier,
	PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX,
	PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX,
	PARADIS_AGENT_IDE_BUILTIN_ID_PREFIX,
	PARADIS_AGENT_IDE_BUILTIN_IDS,
	PARADIS_AGENT_IDE_CLIENT_KEYS,
	paradisAgentIdeConfirmLabel,
	paradisAgentIdeClientTextRefusal,
	PARADIS_AGENT_IDE_TOUCH_ID_REASON_MAX_LENGTH,
	PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE,
	PARADIS_AGENT_IDE_CLIENT_ACTIONS_DISABLED_MESSAGE,
	paradisAgentIdeBuiltinCommandForDisplay,
	paradisAgentIdeBuiltinCommandRefusal,
	PARADIS_AGENT_IDE_BUILTIN_OUT_OF_READ_SCOPE_MESSAGE,
	PARADIS_AGENT_IDE_BUILTIN_WRITE_OPS,
	PARADIS_AGENT_IDE_CLIENT_METHOD,
	PARADIS_AGENT_IDE_CLIENT_OPS,
} from '../common/paradisAgentIde.js';
import { IParadisAgentChoiceMenu, paradisAgentChoiceMenuMessage } from '../common/paradisAgentChoiceMenu.js';
import { ParadisAgentIdeSections, ParadisAgentIdeSectionScope } from '../browser/paradisAgentIdeSections.js';
import { ParadisAgentIdeStaleSpaces } from '../browser/paradisAgentIdeStaleSpaces.js';
import { PARADIS_CLI_CLIENT_WINDOW_DIALOG_MS, PARADIS_CLI_CLIENT_WINDOW_TOUCH_ID_MS } from '../../agentBrowser/common/paradisCliClientTimeouts.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { PARADIS_BUILTIN_CALLER_CHANNEL, ParadisBuiltinCallerMethod } from '../../agentBrowser/common/paradisBuiltinCaller.js';
import { IParadisDialogService, paradisNotifyConfirmation } from '../../confirmDialog/browser/paradisDialogService.js';
import { IParadisSpaceSectionsService } from '../../workspaceSwitch/common/paradisSpaceSections.js';
import { IParadisWorkspaceSectionsService } from '../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { PARADIS_AGENT_TRUST_DIALOG_MESSAGE, paradisAgentStartupScreenState } from '../common/paradisAgentStartupScreen.js';
import { IParadisCloseWhenDoneService } from '../../scheduledRuns/electron-browser/paradisCloseWhenDone.js';
import { IParadisProcessSnapshotRestriction, paradisProcessSnapshotToMarkdown } from '../../processSnapshot/common/paradisProcessSnapshot.js';
import { IParadisProcessSnapshotService } from '../../processSnapshot/electron-browser/paradisProcessSnapshotService.js';
import { paradisCountAgentSpaceIgnoredSecrets, paradisFingerprintAgentSpace, paradisInspectAgentSpace, paradisRemoveAgentSpace } from './paradisAgentIdeRemoveSpace.js';

/** ワークツリーのスペースのキーの頭（`paradisWorktreeStateKey`）。 */
const WORKTREE_KEY_PREFIX = 'worktree:';
/** 台帳の保存先（ワークスペースの保存領域）。中身はターミナル ID とスペースのキーだけで、トークンは入れない。 */
const LEDGER_STORAGE_KEY = 'paradis.agentIde.ledger';
/** 台帳に残す呼び出し元の数・子の数の上限（古いものから捨てる）。 */
const MAX_LEDGER_CALLERS = 200;
const MAX_LEDGER_CHILDREN = 500;
/** 起動・再読み込みの後、台帳を生きているペインと突き合わせるまでの時間（常駐ターミナルの再接続を待つ）。 */
const LEDGER_PRUNE_DELAY_MS = 60_000;

// 端末の ID は shared process（会話の履歴の道具）でも作るので common に置いた（paradisAgentIde.ts）
export { paradisAgentIdeTerminalId };

interface IResolvedTerminal {
	readonly id: string;
	readonly token: string;
	readonly instance: ITerminalInstance;
	/** 所属スペース（台帳の記録）。共通ターミナル・所属が未確定のものは undefined。 */
	readonly space: string | undefined;
}

/** create_space で作ったスペースの控え（確認なしで消してよいかの判断に使う）。 */
interface ICreatedSpaceInfo {
	/** create_space が新しく作ったブランチ。既存のブランチ（existing_branch）を開いたときは undefined（消さない）。 */
	readonly newBranch?: string;
	/** setup スクリプトを走らせて作った。 */
	readonly setup: boolean;
	/** 作った先のリポジトリ（別名の付け替えを、同じリポジトリのワークツリーに限るため）。 */
	readonly repositoryId?: string;
}

interface ICallerLedger {
	readonly terminals: Set<string>;
	readonly spaces: Set<string>;
	/** スペースのキー → 作ったときの控え。控えの無いスペース（この版より前に作ったもの）は確認なしでは消さない。 */
	readonly spaceInfo: Map<string, ICreatedSpaceInfo>;
}

interface IStoredLedger {
	readonly callers?: Record<string, { readonly terminals?: unknown; readonly spaces?: unknown; readonly spaceInfo?: unknown }>;
	readonly children?: unknown;
}

function storedSpaceInfo(value: unknown): Map<string, ICreatedSpaceInfo> {
	const info = new Map<string, ICreatedSpaceInfo>();
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return info;
	}
	for (const [space, entry] of Object.entries(value as Record<string, unknown>)) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const { newBranch, setup, repositoryId } = entry as { newBranch?: unknown; setup?: unknown; repositoryId?: unknown };
		info.set(space, { ...(typeof newBranch === 'string' && newBranch.length > 0 ? { newBranch } : {}), setup: setup !== false, ...(typeof repositoryId === 'string' ? { repositoryId } : {}) });
	}
	return info;
}

type Failure = { readonly ok: false; readonly error: string };

function fail(error: string): Failure {
	return { ok: false, error };
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

const UNKNOWN_TERMINAL = (id: string) => `There is no terminal with id "${id}" in this Para Code window (it may have been closed). Call list_terminals for the current ids.`;
const UNKNOWN_SPACE = (space: string) => `Unknown space "${space}". Call list_spaces for the space keys.`;
/** 1 回の要求に付いてくる、呼び元の段と確かめ方（外の接続先・組み込みの呼び元から runForClient で届く）。 */
interface IParadisAgentIdeCallContext {
	readonly clientTier?: ParadisAgentIdeClientTier;
	/** 組み込みの呼び元: 人が押して確かめた印。 */
	readonly humanPressed?: boolean;
	/** 組み込みの呼び元: エージェントを起こす前・ターミナルへ書く前に Touch ID を求める。 */
	readonly requireTouchId?: boolean;
	/** 組み込みの呼び元: shared process が送り先を見て決めた書き込みの段（素のシェルへの Enter は human）。 */
	readonly decidedTier?: 'act' | 'human';
	/** 外の接続先の種類（shared process が台帳から渡す）。人だけの操作は `person` のときだけ。 */
	readonly clientKind?: string;
	/** 組み込みの呼び元: 呼び元の取り消し（声の窓を閉じた）。Touch ID の後に見て、取り消されていれば何もしない。 */
	readonly cancellation?: CancellationToken;
}

/** 外の接続先の要求が取り消された（ターミナルで中断した）ときの答え。 */
const CLIENT_CANCELLED = 'The request was cancelled by the outside terminal.';
/** 組み込みの呼び元が要求を取り消した（声の窓を閉じた）ときの答え。 */
const BUILTIN_CANCELLED = 'The request was cancelled because the voice window was closed.';

/** 外の接続先の長い文を見せるダイアログの答えを待つ上限（Touch ID と合わせて、shared process の待ちより短く）。 */
const PARADIS_AGENT_IDE_CLIENT_DIALOG_TIMEOUT_MS = PARADIS_CLI_CLIENT_WINDOW_DIALOG_MS;

/** Touch ID の答えを待つ上限（shared process が窓を待つ時間より短く。外の接続先は確認＋Touch ID で 270 秒、組み込みの呼び元は 180 秒）。 */
const PARADIS_AGENT_IDE_TOUCH_ID_TIMEOUT_MS = PARADIS_CLI_CLIENT_WINDOW_TOUCH_ID_MS;

const CALLER_UNKNOWN = 'Para Code cannot find your own terminal in this window yet (it may still be restoring). Retry in a few seconds.';
const OUT_OF_SCOPE = 'That terminal is in a different space from yours. Agents can only send input to terminals in their own space and to terminals and spaces they created themselves (the user can widen this to the whole window in Para Code settings).';
const CALLER_NO_SPACE = 'Para Code cannot tell which space your terminal belongs to (it may be the shared panel terminal or still restoring), so it only lets you reach terminals and spaces you created yourself.';
const NEEDS_HUMAN = 'That terminal is waiting for the user to answer a permission request or a question, so Para Code does not send anything to it. Tell the user instead.';
const CHILD_CANNOT_CREATE = 'You were started by another agent through Para Code, so you cannot launch agents, open terminals or create spaces yourself. Report back to the agent or the user instead.';
const ADD_REPOSITORY_OUT_OF_SCOPE = 'Registering a folder as a new repository space changes the space list of the whole window and makes the folder trusted, so Para Code only allows it when the user widened the action scope to the whole window in Para Code settings. Tell the user which folders you wanted to add; they can add them with "Add Repository" in the sidebar.';

export class ParadisAgentIdeChannel extends Disposable implements IServerChannel {

	/** 呼び出し元のターミナル ID → その呼び出し元が作ったもの。 */
	private readonly _ledgers = new Map<string, ICallerLedger>();
	/** エージェントのツールで起動したペインの ID（子。さらに起動・作成はできない）。 */
	private readonly _children = new Set<string>();
	/** エージェントのツールで作ったペインを作った時刻（起動待ちの猶予に使う。保存しない）。 */
	private readonly _launchedAt = new Map<string, number>();
	/** プロンプト無しで起動したエージェントのターミナル（準備ができたら、それ以上は動き出さない）。 */
	private readonly _launchedIdle = new Set<string>();
	/** ペイントークン → ID の計算結果。 */
	private readonly _idCache = new Map<string, string>();
	/** 外の接続先ごとの、起動中のエージェントの数（上限を同時の要求で越えさせない）。 */
	private readonly _clientLaunching = new Map<string, number>();
	/** 組み込みの呼び元・外の接続先が中断（Esc・Ctrl+C）を送ったエージェントのターミナル。作業中が終わるまで次の中断を断る。 */
	private readonly _interruptedInstances = new Set<number>();
	/** 外の接続先ごとの、作成中のスペースの数。 */
	private readonly _clientCreating = new Map<string, number>();
	/** 外の接続先の名前（呼び出し元の印 → 名前。通知と確認の文に使う）。 */
	private readonly _clientNames = new Map<string, string>();
	/** インスタンス → ID（閉じたときに台帳を掃除するため。閉じた後はトークンを引けない）。 */
	private readonly _instanceIds = new Map<number, string>();
	/** worktree の作成は同じリポジトリで重なると名前の重複回避がずれるので、1本ずつ流す。 */
	private readonly _createSequencer = new Sequencer();
	/** フォルダの登録は「一覧に無いか」を見てから足すので、重なると同じフォルダを二度足す。1本ずつ流す。 */
	private readonly _addRepositorySequencer = new Sequencer();
	/**
	 * 台帳のスペースのキーの別名（一覧のキー → 作ったときのキー）。一覧（git worktree list）はシンボリックリンクを解いた
	 * パスで持ち直すことがある（macOS の /tmp、リンクで開いたリポジトリ）ので、作ったときのキーと後の一覧のキーがずれる。
	 */
	private readonly _spaceAliases = new Map<string, Set<string>>();
	/** 利用者に確認を出している削除の依頼（同時に1件まで）。 */
	private _pendingRemoval = false;
	/** 「スペース」の一覧のセクションの道具。 */
	private readonly _sections: ParadisAgentIdeSections;
	/** フォルダーも git の登録も無くなったワークツリーのスペース（remove_space で一覧から外せる）。 */
	private readonly _staleSpaces: ParadisAgentIdeStaleSpaces;

	constructor(
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@ITerminalEditorService private readonly terminalEditorService: ITerminalEditorService,
		@IParadisTerminalScopeService private readonly terminalScopeService: IParadisTerminalScopeService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@IParadisAgentStatusStore private readonly agentStatusStore: IParadisAgentStatusStore,
		@IParadisAgentModelCatalogService private readonly modelCatalogService: IParadisAgentModelCatalogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@ILogService private readonly logService: ILogService,
		@IParadisWorkspaceSectionsService sectionsService: IParadisWorkspaceSectionsService,
		@IParadisSpaceSectionsService spaceSectionsService: IParadisSpaceSectionsService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
		@IHostService private readonly hostService: IHostService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IParadisCloseWhenDoneService private readonly closeWhenDoneService: IParadisCloseWhenDoneService,
		@IParadisProcessSnapshotService private readonly processSnapshotService: IParadisProcessSnapshotService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
	) {
		super();
		this._sections = new ParadisAgentIdeSections(workspaceSwitchService, worktreeService, sectionsService, spaceSectionsService, paradisDialogService, hostService, logService);
		this._staleSpaces = new ParadisAgentIdeStaleSpaces(() => workspaceSwitchService.repositories, worktreeService, paradisDialogService, hostService, logService);
		this._loadLedger();
		// 再読み込みの直後は、前のセッションで作ったターミナルがまだ一覧に戻っていない（常駐から再接続する）。
		// 端末の接続（SSH の再接続を含む）が済んでから、さらに少し待って、もう居ないものを台帳から掃除する
		// （ツールを一度も呼ばないまま閉じた子など）。子の印は掃除では消さない（遅れて戻った子が作成の
		// 制限から外れないように）。子の印は件数の上限だけで絞る
		void this.terminalService.whenConnected.then(() => {
			if (!this._store.isDisposed) {
				this._register(disposableTimeout(() => this._pruneLedger(), LEDGER_PRUNE_DELAY_MS));
			}
		});
		// 中断を送った相手の作業中が終わったら、次の作業中にはまた 1 回だけ中断を送れる
		this._register(this.agentStatusStore.onDidChangeAgentStatuses(() => {
			for (const instanceId of [...this._interruptedInstances]) {
				if (paradisAgentIdeStatusLabel(this.agentStatusStore.getInstanceStatus(instanceId)) !== 'working') {
					this._interruptedInstances.delete(instanceId);
				}
			}
		}));
		this._register(this.terminalService.onDidDisposeInstance(instance => {
			// ウィンドウを閉じる・再読み込みするときの破棄では消さない（ターミナルは常駐して戻ってくる）
			if (this.lifecycleService.willShutdown) {
				return;
			}
			const id = this._instanceIds.get(instance.instanceId);
			this._instanceIds.delete(instance.instanceId);
			if (id !== undefined) {
				this._forgetTerminal(id);
			}
		}));
		this._register(this.workspaceSwitchService.onDidRetireScope(stateKey => {
			this._spaceAliases.delete(stateKey);
			let changed = false;
			for (const ledger of this._ledgers.values()) {
				ledger.spaceInfo.delete(stateKey);
				changed = ledger.spaces.delete(stateKey) || changed;
			}
			if (changed) {
				this._saveLedger();
			}
		}));
	}

	listen<T>(_ctx: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: unknown, command: string, arg?: unknown, cancellationToken?: CancellationToken): Promise<T> {
		if (command !== PARADIS_AGENT_IDE_METHOD && command !== PARADIS_AGENT_IDE_CLIENT_METHOD) {
			throw new Error(`Method not found: ${command}`);
		}
		const args = Array.isArray(arg) ? arg : [];
		const first = typeof args[0] === 'string' ? args[0] : undefined;
		const request = args[1] as ParadisAgentIdeRequest | undefined;
		if (!first || !request || typeof request !== 'object' || typeof request.op !== 'string') {
			return fail('Malformed request.') as T;
		}
		// 外の接続先は、段の足りる要求だけを窓のすべての範囲で受ける。ペインの口からは接続先の印を名乗らせない
		const clientTier: ParadisAgentIdeClientTier = args[3] === 'act' || args[3] === 'delegate' ? args[3] : 'read';
		const builtinCaller = command === PARADIS_AGENT_IDE_CLIENT_METHOD && first.startsWith(PARADIS_AGENT_IDE_BUILTIN_ID_PREFIX);
		// 組み込みの呼び元（声など）だけ、ターミナルへ書く op も受ける（外の接続先には開かない）
		const requiredTier = builtinCaller
			? PARADIS_AGENT_IDE_BUILTIN_WRITE_OPS.get(request.op) ?? PARADIS_AGENT_IDE_CLIENT_OPS.get(request.op)
			: PARADIS_AGENT_IDE_CLIENT_OPS.get(request.op);
		if (command === PARADIS_AGENT_IDE_CLIENT_METHOD && (requiredTier === undefined || !paradisAgentIdeClientTierAllows(clientTier, requiredTier))) {
			return fail(builtinCaller ? `The built-in caller cannot run ${request.op}.` : `Outside terminals cannot run ${request.op} yet.`) as T;
		}
		// 外の接続先は、許可したワークスペースの窓でだけ受ける（3 つ目の引数。shared process が窓を選んでから届くまでの間に、
		// 同じ窓が別のフォルダを開き直したときに読ませない）
		if (command === PARADIS_AGENT_IDE_CLIENT_METHOD && args[2] !== this.workspaceContextService.getWorkspace().id) {
			return fail('This window is no longer the one this terminal was allowed for. Run the command again.') as T;
		}
		if (command === PARADIS_AGENT_IDE_CLIENT_METHOD && typeof args[4] === 'string') {
			// 名前は通知（リンクを読む）と確認の文に出るので、リンクや括弧に使う文字を除く
			const name = args[4].replace(/[\[\]()<>`\u300c\u300d"]/g, '').trim().slice(0, 60);
			this._clientNames.set(`${PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX}${first}`, name.length > 0 ? name : 'terminal');
		}
		// 組み込みの呼び元（shared process が許可リストと確かめ方を決めて送る。知っている ID だけ受ける）。
		// 段・人の印・Touch ID の要否はこの 1 回の要求のものなので、呼び元ごとの記録に置かず run へ渡す
		let context: IParadisAgentIdeCallContext = { clientTier };
		if (builtinCaller) {
			if (!PARADIS_AGENT_IDE_BUILTIN_IDS.has(first)) {
				return fail('Unknown built-in caller.') as T;
			}
			const options = (args[5] && typeof args[5] === 'object' ? args[5] : {}) as { readonly humanPressed?: unknown; readonly requireTouchId?: unknown; readonly decidedTier?: unknown };
			context = { clientTier, humanPressed: options.humanPressed === true, requireTouchId: options.requireTouchId === true, decidedTier: options.decidedTier === 'human' ? 'human' : 'act', ...(cancellationToken ? { cancellation: cancellationToken } : {}) };
		} else if (command === PARADIS_AGENT_IDE_CLIENT_METHOD) {
			// 外の接続先の書き込み: Touch ID の要否と、shared process が送り先を見て決めた段（人の印は無い）
			const options = (args[5] && typeof args[5] === 'object' ? args[5] : {}) as { readonly requireTouchId?: unknown; readonly decidedTier?: unknown; readonly kind?: unknown };
			// 書き込みの最初の要求（貼り付けと、貼った後の Enter でないキー）は、shared process の指定に関係なく Touch ID を求める
			const firstWrite = request.op === 'sendInput' || (request.op === 'sendKey' && request.typedText === undefined);
			context = { clientTier, requireTouchId: options.requireTouchId === true || firstWrite, decidedTier: options.decidedTier === 'human' ? 'human' : 'act', ...(typeof options.kind === 'string' ? { clientKind: options.kind } : {}), ...(cancellationToken ? { cancellation: cancellationToken } : {}) };
		}
		if (command === PARADIS_AGENT_IDE_METHOD && first.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX)) {
			return fail('Malformed request.') as T;
		}
		const callerToken = command === PARADIS_AGENT_IDE_CLIENT_METHOD ? `${PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX}${first}` : first;
		try {
			return await this.run(callerToken, request, context) as T;
		} catch (error) {
			this.logService.warn(`[ParadisAgentIde] ${request.op} failed`, error);
			// エージェント向けの文は英語。利用者向けに日本語の文言を持つエラーは、英文の側を返す
			if (error instanceof ParadisAgentPromptQuotingError) {
				return fail(error.agentMessage) as T;
			}
			return fail(`Para Code failed to run the operation: ${error instanceof Error ? error.message : String(error)}`) as T;
		}
	}

	async run(callerToken: string, request: ParadisAgentIdeRequest, context: IParadisAgentIdeCallContext = {}): Promise<ParadisAgentIdeResult> {
		await this._reconcileLedgerSpaces();
		switch (request.op) {
			case 'listSpaces': return this._listSpaces(callerToken);
			case 'getProcessSnapshot': return this._getProcessSnapshot(callerToken, request.format);
			case 'listTerminals': return this._listTerminals(callerToken, request.space, context);
			case 'readTerminal': return this._readTerminal(callerToken, request.terminal, request.scrollbackLines);
			case 'probeTerminal': return this._probeTerminal(callerToken, request.terminal);
		}
		// ここから下は書き込み系。shared process が門番をしていても、ここでも設定を確かめる
		if (!this._setting(PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING)) {
			return fail(this._isOutsideClient(callerToken) ? PARADIS_AGENT_IDE_CLIENT_ACTIONS_DISABLED_MESSAGE : 'Agent actions are turned off in Para Code settings.');
		}
		switch (request.op) {
			case 'resolveWriteTarget': {
				const target = this._resolveWritable(callerToken, request.terminal);
				return target.ok
					? { ok: true, data: { terminal: target.value.id }, internal: { paneToken: target.value.token, status: this._status(target.value), agent: this._runsAgent(target.value), screen: this._screen(target.value.instance, 0), ...(target.value.instance.remoteAuthority ? { remote: true } : {}) } }
					: target;
			}
			case 'sendInput': return this._sendInput(callerToken, request.terminal, request.text, context, request.pressEnter === true);
			case 'sendKey': return this._sendKey(callerToken, request.terminal, request.key, request.typedText, context);
			case 'launchAgent': return this._launchAgent(callerToken, request, context);
			case 'createTerminal': return this._createTerminal(callerToken, request.space, context);
			case 'createSpace': return this._createSpace(callerToken, request, context);
			case 'closeTerminal': return this._closeTerminal(callerToken, request.terminal);
			case 'removeSpace': return this._removeSpace(callerToken, request, context);
			case 'addRepositorySpace': return this._addRepositorySpace(callerToken, request);
			case 'createSection':
			case 'updateSection':
			case 'removeSection':
			case 'moveSpaceToSection': return this._runSectionOperation(callerToken, request);
			default:
				return fail(`Unsupported operation: ${String((request as { op?: unknown }).op)}`);
		}
	}

	/**
	 * セクションの作成・変更・削除・出し入れ。範囲の設定（actionScope）が「同じスペースだけ」なら、create_space と
	 * 同じく呼び出し元のスペースのリポジトリ（と自分が作ったスペース）だけに触れる。判定はセクションの側で行う。
	 */
	private _runSectionOperation(callerToken: string, request: Extract<ParadisAgentIdeRequest, { op: 'createSection' | 'updateSection' | 'removeSection' | 'moveSpaceToSection' }>): ParadisAgentIdeResult {
		const caller = this._caller(callerToken);
		if (!caller) {
			return fail(CALLER_UNKNOWN);
		}
		const scope = this._sectionScope(callerToken, caller);
		switch (request.op) {
			case 'createSection': return this._sections.create(request, scope);
			case 'updateSection': return this._sections.update(request, scope);
			case 'removeSection': return this._sections.remove(request, this._describeCaller(callerToken), scope);
			case 'moveSpaceToSection': return this._sections.move(request, scope);
		}
	}

	/** セクションの道具が触れてよい範囲。 */
	private _sectionScope(callerToken: string, caller: IResolvedTerminal): ParadisAgentIdeSectionScope {
		return this._windowScope()
			? 'window'
			: { repository: this._callerRepository(caller), createdSpaces: this._createdBy(callerToken)?.spaces ?? new Set() };
	}

	/** 呼び出し元のスペースのリポジトリ。スペースが分からなければ undefined。 */
	private _callerRepository(caller: IResolvedTerminal, spaces: readonly IParadisSpaceEntry[] = this._spaces()): string | undefined {
		return caller.space !== undefined ? spaces.find(entry => entry.space === caller.space)?.repositoryId : undefined;
	}

	// --- 設定 ----------------------------------------------------------------------------------

	private _setting(key: string): boolean {
		return paradisAgentIdeActionsAllowed(this.configurationService.getValue(key));
	}

	private _windowScope(): boolean {
		return paradisAgentIdeActionScope(this.configurationService.getValue(PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING)) === 'window';
	}

	/** 別のスペースも読めるか。読み取り専用の設定か、ウィンドウ全体へ送れる設定（送れるなら読めて当然）で開く。 */
	private _readWindowWide(): boolean {
		return this._setting(PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING)
			|| (this._setting(PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING) && this._windowScope());
	}

	// --- 台帳 ----------------------------------------------------------------------------------

	private _loadLedger(): void {
		let stored: IStoredLedger | undefined;
		try {
			stored = JSON.parse(this.storageService.get(LEDGER_STORAGE_KEY, StorageScope.WORKSPACE, '{}')) as IStoredLedger;
		} catch {
			stored = undefined;
		}
		for (const [callerId, entry] of Object.entries(stored?.callers ?? {})) {
			this._ledgers.set(callerId, { terminals: new Set(stringArray(entry?.terminals)), spaces: new Set(stringArray(entry?.spaces)), spaceInfo: storedSpaceInfo(entry?.spaceInfo) });
		}
		for (const id of stringArray(stored?.children)) {
			this._children.add(id);
		}
	}

	/**
	 * 台帳のうち一覧に無いワークツリーのキーを、同じフォルダ（シンボリックリンクを解いて比べる）の一覧のキーへ付け替える。
	 * 作ったときのキーは別名として覚え、そのスペースのターミナル（作ったときのキーで記録される）を探すのに使う。
	 */
	private async _reconcileLedgerSpaces(): Promise<void> {
		const listed = new Set(this._spaces().map(entry => entry.space));
		const stray = new Set([...this._ledgers.values()].flatMap(ledger => [...ledger.spaces]).filter(space => !listed.has(space) && space.startsWith(WORKTREE_KEY_PREFIX)));
		if (stray.size === 0) {
			return;
		}
		let changed = false;
		for (const key of stray) {
			const repositoryId = [...this._ledgers.values()].map(ledger => ledger.spaceInfo.get(key)?.repositoryId).find(id => id !== undefined);
			const canonical = await this._findWorktreeSpaceOfFolder(URI.parse(key.slice(WORKTREE_KEY_PREFIX.length)), repositoryId);
			if (canonical === undefined || canonical === key) {
				continue;
			}
			let aliases = this._spaceAliases.get(canonical);
			if (!aliases) {
				aliases = new Set();
				this._spaceAliases.set(canonical, aliases);
			}
			aliases.add(key);
			for (const ledger of this._ledgers.values()) {
				if (ledger.spaces.delete(key)) {
					ledger.spaces.add(canonical);
					const info = ledger.spaceInfo.get(key);
					ledger.spaceInfo.delete(key);
					if (info) {
						ledger.spaceInfo.set(canonical, info);
					}
					changed = true;
				}
			}
		}
		if (changed) {
			this._saveLedger();
		}
	}

	/** 別名（作ったときのキー）なら一覧のキー、それ以外はそのまま。 */
	private _canonicalSpace(space: string): string {
		for (const [canonical, aliases] of this._spaceAliases) {
			if (aliases.has(space)) {
				return canonical;
			}
		}
		return space;
	}

	/**
	 * 同じフォルダ（シンボリックリンクを解いて比べる）のワークツリーのスペースのキー。リポジトリのスペースと、作った先と
	 * 違うリポジトリのワークツリーには付け替えない（付け替えると、利用者のスペースを自分のものとして扱ってしまう）。
	 */
	private async _findWorktreeSpaceOfFolder(uri: URI, repositoryId: string | undefined): Promise<string | undefined> {
		const candidates = this._spaces().filter(entry => entry.kind === 'worktree' && (repositoryId === undefined || entry.repositoryId === repositoryId));
		const target = await this.fileService.realpath(uri).catch(() => undefined);
		if (!target) {
			return undefined;
		}
		const extUri = this.uriIdentityService.extUri;
		for (const entry of candidates) {
			const resolved = await this.fileService.realpath(entry.uri).catch(() => undefined);
			if (resolved && extUri.isEqual(resolved, target)) {
				return entry.space;
			}
		}
		return undefined;
	}

	/** スペースのキーと、その別名（作ったときのキー）。 */
	private _spaceKeys(space: string): ReadonlySet<string> {
		return new Set([space, ...(this._spaceAliases.get(space) ?? [])]);
	}

	private _saveLedger(): void {
		const callers: Record<string, { terminals: string[]; spaces: string[]; spaceInfo?: Record<string, ICreatedSpaceInfo> }> = {};
		const entries = [...this._ledgers].filter(([, ledger]) => ledger.terminals.size > 0 || ledger.spaces.size > 0).slice(-MAX_LEDGER_CALLERS);
		for (const [callerId, ledger] of entries) {
			const spaceInfo = [...ledger.spaceInfo].filter(([space]) => ledger.spaces.has(space));
			callers[callerId] = { terminals: [...ledger.terminals], spaces: [...ledger.spaces], ...(spaceInfo.length > 0 ? { spaceInfo: Object.fromEntries(spaceInfo) } : {}) };
		}
		this.storageService.store(LEDGER_STORAGE_KEY, JSON.stringify({ callers, children: [...this._children].slice(-MAX_LEDGER_CHILDREN) }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private _ledger(callerId: string): ICallerLedger {
		let ledger = this._ledgers.get(callerId);
		if (!ledger) {
			ledger = { terminals: new Set(), spaces: new Set(), spaceInfo: new Map() };
			this._ledgers.set(callerId, ledger);
		}
		return ledger;
	}

	private _createdBy(callerToken: string): ICallerLedger | undefined {
		return this._ledgers.get(this._id(callerToken));
	}

	/** 閉じたターミナルを台帳から消す（作ったものの一覧・呼び出し元としての台帳・子の印）。 */
	private _forgetTerminal(id: string): void {
		let changed = this._ledgers.delete(id);
		changed = this._children.delete(id) || changed;
		this._launchedAt.delete(id);
		this._launchedIdle.delete(id);
		for (const ledger of this._ledgers.values()) {
			changed = ledger.terminals.delete(id) || changed;
		}
		if (changed) {
			this._saveLedger();
		}
	}

	/** 生きているペインに居ない ID を台帳から消す。 */
	private _pruneLedger(): void {
		const live = new Set(this._terminals().map(terminal => terminal.id));
		let changed = false;
		for (const [callerId, ledger] of [...this._ledgers]) {
			for (const id of [...ledger.terminals]) {
				if (!live.has(id)) {
					ledger.terminals.delete(id);
					changed = true;
				}
			}
			// 外の接続先（c_）の台帳は、ペインと違って生きているかを確かめられないので残す（作ったスペースを後で消せるように。作ったスペースが
			// 無くなれば空になり、保存の対象から外れる）
			if (!callerId.startsWith('c_') && !callerId.startsWith('b_') && !live.has(callerId) && ledger.terminals.size === 0) {
				// 呼び出し元のペインが居なくなり、作ったターミナルも残っていない（スペースは残すと閉じられないだけ）
				this._ledgers.delete(callerId);
				changed = true;
			}
		}
		if (changed) {
			this._saveLedger();
		}
	}

	private _recordCreatedTerminal(callerToken: string, id: string, child: boolean, idleAgent = false): void {
		this._ledger(this._id(callerToken)).terminals.add(id);
		if (child) {
			this._children.add(id);
		}
		if (idleAgent) {
			this._launchedIdle.add(id);
		}
		this._launchedAt.set(id, Date.now());
		this._saveLedger();
	}

	// --- 対象の解決 ----------------------------------------------------------------------------

	private _id(token: string): string {
		let id = this._idCache.get(token);
		if (id === undefined) {
			// 外の接続先は c_、組み込みの呼び元は b_ で始まる ID（台帳の片付けで、居なくなったペインと取り違えない）
			if (token.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
				id = `b_${paradisAgentIdeTerminalId(token).slice(2)}`;
			} else if (token.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX)) {
				id = `c_${paradisAgentIdeTerminalId(token).slice(2)}`;
			} else {
				id = paradisAgentIdeTerminalId(token);
			}
			if (this._idCache.size > 1000) {
				this._idCache.clear();
			}
			this._idCache.set(token, id);
		}
		return id;
	}

	private _terminals(): IResolvedTerminal[] {
		return paradisCollectLivePaneInstances(this.terminalService, this.terminalGroupService, this.paneTokenService)
			.map(({ instance, token }) => {
				const id = this._id(token);
				this._instanceIds.set(instance.instanceId, id);
				return { id, token, instance, space: this._spaceOf(instance.instanceId) };
			});
	}

	private _findTerminal(id: string): IResolvedTerminal | undefined {
		return this._terminals().find(candidate => candidate.id === id);
	}

	private _caller(callerToken: string): IResolvedTerminal | undefined {
		return this._terminals().find(candidate => candidate.token === callerToken);
	}

	/** 権限の判断に使う所属。記録の無いものを今のスペースで埋めない（strict）。 */
	private _spaceOf(instanceId: number): string | undefined {
		return paradisResolveInstanceSpace(this.terminalScopeService, this.workspaceSwitchService.activeStateKey, instanceId, { strict: true });
	}

	private _spaces(): IParadisSpaceEntry[] {
		return paradisListSpaces(this.workspaceSwitchService.repositories, this.worktreeService);
	}

	private _status(terminal: IResolvedTerminal): ParadisAgentIdeTerminalStatus {
		const status = paradisAgentIdeStatusLabel(this.agentStatusStore.getInstanceStatus(terminal.instance.instanceId));
		// フォルダの信頼の確認は hook が届く前に出る。利用者の答え待ちとして扱う
		if (this._showsTrustDialog(terminal, status)) {
			return 'waiting_for_permission';
		}
		// Codex の選択画面（Plan メニューは Stop hook の後、更新の案内は hook の前に出る）は人の選択待ち
		return this._choiceMenu(terminal, status) !== undefined ? 'waiting_for_choice' : status;
	}

	/** 前面のエージェントが出している選択画面（Codex の Plan メニュー・更新の案内など）。 */
	private _choiceMenu(terminal: IResolvedTerminal, status = paradisAgentIdeStatusLabel(this.agentStatusStore.getInstanceStatus(terminal.instance.instanceId))): IParadisAgentChoiceMenu | undefined {
		// 作業中・素のシェルでは画面を読まない（一覧のたびに全ペインの画面を読まないため）
		if (status === 'working' || !this._runsAgent(terminal)) {
			return undefined;
		}
		return paradisAgentIdeChoiceMenuOf(this._screen(terminal.instance, 0), true, status);
	}

	/**
	 * 起動直後の信頼の確認が画面に出ているか（作業中・答え待ちと分かっているときは見ない）。
	 * 画面の文字は中のプログラムが書けるので、hook の状態をまだ一度も受け取っていないペインか、
	 * エージェントのツールで起動してから猶予の間のペインでだけ見る。
	 */
	private _showsTrustDialog(terminal: IResolvedTerminal, status = paradisAgentIdeStatusLabel(this.agentStatusStore.getInstanceStatus(terminal.instance.instanceId))): boolean {
		if (status === 'working' || paradisAgentIdeNeedsHuman(status) || !this._runsAgent(terminal)) {
			return false;
		}
		const launchedAt = this._launchedAt.get(terminal.id);
		const justLaunched = launchedAt !== undefined && Date.now() - launchedAt <= PARADIS_AGENT_IDE_LAUNCH_GRACE_MS;
		if (!justLaunched && this.agentStatusStore.isAgentInstance(terminal.instance.instanceId)) {
			return false;
		}
		return paradisAgentStartupScreenState(this._screen(terminal.instance, 0)) === 'trust_dialog';
	}

	private _runsAgent(terminal: IResolvedTerminal): boolean {
		return paradisTerminalRunsAgentCli(terminal.instance);
	}

	/** 通知で「エージェント「…」」でなく名前で書く呼び元か（組み込みの呼び元と外の接続先）。 */
	private _namedCaller(callerToken: string): boolean {
		return callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX);
	}

	/** そのペインの Claude Code の入力欄に、利用者の書きかけがあると mod が知らせているか（分からなければ false）。 */
	private async _paneHasDraft(paneToken: string): Promise<boolean> {
		try {
			const state = await raceTimeout(this.sharedProcessService.getChannel(PARADIS_BUILTIN_CALLER_CHANNEL).call<string>(ParadisBuiltinCallerMethod.DraftState, paneToken), 2_000);
			return state === 'text' || state === 'cut';
		} catch {
			return false;
		}
	}

	/** 外の接続先（`para auth login` の端末）か。組み込みの呼び元は含めない（読む範囲が設定に従う）。 */
	private _isOutsideClient(callerToken: string): boolean {
		return callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX) && !callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX);
	}

	/** 自分自身・自分が作ったもの・自分のスペースのもの（設定でウィンドウ全体）だけ読める。 */
	private _checkReadable(callerToken: string, target: IResolvedTerminal): string | undefined {
		if (target.token === callerToken) {
			return undefined;
		}
		// 組み込みの呼び元にはペインが無い。「自分のスペース」は今ウィンドウで開いているスペースと読む（設定で窓全体）
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			return this._readWindowWide() || (target.space !== undefined && target.space === this.workspaceSwitchService.activeStateKey) ? undefined : PARADIS_AGENT_IDE_BUILTIN_OUT_OF_READ_SCOPE_MESSAGE;
		}
		// 外の接続先の読み取りは、一覧（{@link _listTerminals}）と画面（{@link _readTerminal}）が自分で窓のすべてを扱う。ほかには通さない
		if (callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX)) {
			return PARADIS_AGENT_IDE_OUT_OF_READ_SCOPE_MESSAGE;
		}
		const ledger = this._createdBy(callerToken);
		if (ledger && (ledger.terminals.has(target.id) || (target.space !== undefined && ledger.spaces.has(this._canonicalSpace(target.space))))) {
			return undefined;
		}
		if (this._readWindowWide()) {
			return undefined;
		}
		const caller = this._caller(callerToken);
		if (!caller) {
			return CALLER_UNKNOWN;
		}
		return caller.space !== undefined && target.space === caller.space ? undefined : PARADIS_AGENT_IDE_OUT_OF_READ_SCOPE_MESSAGE;
	}

	/**
	 * 入力を送ってよい相手か。自分自身には送らない。自分が作ったターミナル・スペースは
	 * 範囲の外でも送れる。それ以外は同じスペース（設定でウィンドウ全体）。
	 */
	private _checkWritable(callerToken: string, target: IResolvedTerminal): string | undefined {
		// 外の接続先は、許可した窓のすべてに送れる（登録の範囲 window。毎回 Touch ID で確かめる）
		if (this._isOutsideClient(callerToken)) {
			return undefined;
		}
		// 組み込みの呼び元にはペインが無い。「自分のスペース」は今ウィンドウで開いているスペースと読む
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			if (this._windowScope()) {
				return undefined;
			}
			return target.space !== undefined && target.space === this.workspaceSwitchService.activeStateKey ? undefined : OUT_OF_SCOPE;
		}
		const caller = this._caller(callerToken);
		if (!caller) {
			return CALLER_UNKNOWN;
		}
		if (target.token === callerToken) {
			return 'That is your own terminal. Agents cannot send input to themselves.';
		}
		const ledger = this._createdBy(callerToken);
		if (ledger && (ledger.terminals.has(target.id) || (target.space !== undefined && ledger.spaces.has(this._canonicalSpace(target.space))))) {
			return undefined;
		}
		if (this._windowScope()) {
			return undefined;
		}
		if (caller.space === undefined) {
			return CALLER_NO_SPACE;
		}
		return target.space === caller.space ? undefined : OUT_OF_SCOPE;
	}

	private _resolveReadable(callerToken: string, id: string): { readonly ok: true; readonly value: IResolvedTerminal } | Failure {
		const target = this._findTerminal(id);
		if (!target) {
			return fail(UNKNOWN_TERMINAL(id));
		}
		const refusal = this._checkReadable(callerToken, target);
		return refusal === undefined ? { ok: true, value: target } : fail(refusal);
	}

	private _resolveWritable(callerToken: string, id: string): { readonly ok: true; readonly value: IResolvedTerminal } | Failure {
		const target = this._findTerminal(id);
		if (!target) {
			return fail(UNKNOWN_TERMINAL(id));
		}
		const refusal = this._checkWritable(callerToken, target);
		return refusal === undefined ? { ok: true, value: target } : fail(refusal);
	}

	/** 作成先のスペース。省略時は呼び出し元のスペース。範囲外なら断る。 */
	private _resolveTargetSpace(callerToken: string, space: string | undefined): { readonly ok: true; readonly value: IParadisSpaceEntry } | Failure {
		// 外の接続先は、許可した窓のどのスペースでも（範囲 window）。スペースは必ず名指しする
		if (callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX)) {
			if (space === undefined) {
				return fail('Pass "space" (a space key from list_spaces).');
			}
			const key = this._canonicalSpace(space);
			const entry = this._spaces().find(candidate => candidate.space === key);
			return entry ? { ok: true, value: entry } : fail(UNKNOWN_SPACE(key));
		}
		const caller = this._caller(callerToken);
		if (!caller) {
			return fail(CALLER_UNKNOWN);
		}
		const given = space ?? caller.space;
		// create_space が返したキーが、後で一覧のキー（シンボリックリンクを解いたパス）に変わっていても引けるようにする
		const key = given !== undefined ? this._canonicalSpace(given) : undefined;
		if (key === undefined) {
			return fail('Para Code cannot tell which space your terminal belongs to. Pass "space" explicitly (from list_spaces).');
		}
		const entry = this._spaces().find(candidate => candidate.space === key);
		if (!entry) {
			return fail(UNKNOWN_SPACE(key));
		}
		if (key !== (caller.space !== undefined ? this._canonicalSpace(caller.space) : undefined) && !this._windowScope() && !this._createdBy(callerToken)?.spaces.has(key)) {
			return fail('That space is not yours. Agents can only open terminals in their own space and in spaces they created themselves (the user can widen this to the whole window in Para Code settings).');
		}
		return { ok: true, value: entry };
	}

	/** 子（エージェントのツールで起動したペイン）は作れない。作れる数にも上限がある。 */
	private _checkCanCreate(callerToken: string, terminals: IResolvedTerminal[]): string | undefined {
		const callerId = this._id(callerToken);
		if (this._children.has(callerId)) {
			return CHILD_CANNOT_CREATE;
		}
		const live = new Set(terminals.map(terminal => terminal.id));
		// 外の接続先が起動中のものも数える（起動し終えるまで台帳に載らないため）
		const launching = (id: string) => this._clientLaunching.get(id) ?? 0;
		const allLaunching = [...this._clientLaunching.values()].reduce((sum, count) => sum + count, 0);
		const mine = [...(this._ledgers.get(callerId)?.terminals ?? [])].filter(id => live.has(id)).length + launching(callerId);
		if (mine >= PARADIS_AGENT_IDE_MAX_CREATED_PER_CALLER) {
			return `You already have ${mine} terminals you created open (limit: ${PARADIS_AGENT_IDE_MAX_CREATED_PER_CALLER}). Close ones you no longer need with close_terminal first.`;
		}
		const total = new Set([...this._ledgers.values()].flatMap(ledger => [...ledger.terminals]).filter(id => live.has(id))).size + allLaunching;
		if (total >= PARADIS_AGENT_IDE_MAX_CREATED_PER_WINDOW) {
			return `Agents already have ${total} terminals they created open in this window (limit: ${PARADIS_AGENT_IDE_MAX_CREATED_PER_WINDOW}). Ask the user to close some first.`;
		}
		return undefined;
	}

	/**
	 * 外の接続先がエージェントを起こす前に、利用者の Touch ID で確かめる（main プロセスのチャネル）。断るときは理由の文。
	 * Touch ID を使えない Mac では断る（窓の中の確認はエージェントでも押せるため）。
	 */
	private async _confirmClientDelegation(reason: string, refusedAction = 'start the agent'): Promise<string | undefined> {
		// main は長い文を切って出す。切れた文で許させないよう、入らない文は Touch ID を出さずに断る
		if (reason.length > PARADIS_AGENT_IDE_TOUCH_ID_REASON_MAX_LENGTH) {
			return `The confirmation is too long to show in full with Touch ID, so Para Code did not ${refusedAction}.`;
		}
		const channel = this.mainProcessService.getChannel(PARADIS_CLI_TOUCH_ID_CHANNEL);
		let result: ParadisCliTouchIdResult;
		try {
			// shared process の待ち（外の接続先 270 秒・組み込みの呼び元 180 秒）より先に諦める。諦めた後に指が触れても、何もしない
			result = await raceTimeout(channel.call<ParadisCliTouchIdResult>(ParadisCliTouchIdMethod.Prompt, reason), PARADIS_AGENT_IDE_TOUCH_ID_TIMEOUT_MS) ?? 'failed';
		} catch {
			result = 'failed';
		}
		switch (result) {
			case 'ok': return undefined;
			case 'unavailable': return `This request needs Touch ID on this Mac, which is not available, so Para Code did not ${refusedAction}. Do it in Para Code instead.`;
			default: return `The user did not confirm with Touch ID, so Para Code did not ${refusedAction}.`;
		}
	}

	/**
	 * 書く相手を引く。Touch ID を求められていれば（組み込みの呼び元は shared process が段で決めたとき、外の接続先は毎回）、
	 * ほかの確かめより先に、送り先と送る文を見せて Touch ID を求め、指を待った後でもう一度引き直す（待つ間に端末やスペースが
	 * 変わりうる）。シェルで実行するコマンドは全文を Touch ID に出せるものだけ。外の接続先がエージェントへ送る長い文は、先に
	 * Para Code のダイアログに全文を出して確かめてから Touch ID を求める。
	 * @param key 送るキー（send_terminal_key）。文の代わりに見せる
	 */
	private async _resolveWritableAfterTouchId(callerToken: string, id: string, context: IParadisAgentIdeCallContext, text: string | undefined, key?: ParadisAgentIdeKey): Promise<{ readonly ok: true; readonly value: IResolvedTerminal } | Failure> {
		const resolved = this._resolveWritable(callerToken, id);
		const builtin = callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX);
		const outside = this._isOutsideClient(callerToken);
		if (!resolved.ok || (!builtin && !outside) || context.requireTouchId !== true) {
			return resolved;
		}
		const cancelled = builtin ? BUILTIN_CANCELLED : CLIENT_CANCELLED;
		const title = paradisAgentIdeConfirmLabel(resolved.value.instance.title);
		const caller = this._confirmCaller(callerToken, context);
		let reason: string;
		if (builtin || context.decidedTier === 'human') {
			const humanOnly = this._clientHumanOnlyRefusal(callerToken, context);
			if (humanOnly !== undefined) {
				return fail(humanOnly);
			}
			// シェルで実行するコマンドは全文を見せる（長いもの・制御文字を含むものは、見せた文と実行する文がずれるので断る）
			const commandRefusal = paradisAgentIdeBuiltinCommandRefusal(text ?? '');
			if (commandRefusal !== undefined) {
				return fail(commandRefusal);
			}
			// 本文を先に置く（名前が長くても本文が切れないように）
			// allow-any-unicode-next-line
			reason = localize('paradis.agentIde.touchIdBuiltinWrite', "「{2}」を、ターミナル「{1}」で実行します（{0}）", caller, title, paradisAgentIdeBuiltinCommandForDisplay(text ?? ''));
		} else {
			const spaceName = this._spaceName(resolved.value);
			if (key !== undefined) {
				// allow-any-unicode-next-line
				reason = localize('paradis.agentIde.touchIdClientKey', "キー「{3}」を、ターミナル「{1}」（スペース「{2}」）へ送ります（{0}）", caller, title, spaceName, key);
			} else if (paradisAgentIdeBuiltinCommandRefusal(text ?? '') === undefined) {
				// allow-any-unicode-next-line
				reason = localize('paradis.agentIde.touchIdClientSend', "「{3}」を、ターミナル「{1}」（スペース「{2}」）へ送ります（{0}）", caller, title, spaceName, paradisAgentIdeBuiltinCommandForDisplay(text ?? ''));
			} else {
				// Touch ID の文に入らない文は、切れたまま許させない。先にダイアログで全文を見せる（見た目と中身が違う文字は断る）
				const textRefusal = paradisAgentIdeClientTextRefusal(text ?? '');
				if (textRefusal !== undefined) {
					return fail(textRefusal);
				}
				if (context.cancellation?.isCancellationRequested) {
					return fail(cancelled);
				}
				// 確認は今前面の窓に出る。その窓を知らせ、取り消し・期限で確認ごと閉じる（後から押しても送ったと思わせない）
				paradisNotifyConfirmation(this.hostService, getActiveWindow());
				const dialogCancellation = new CancellationTokenSource(context.cancellation);
				const dialogTimer = disposableTimeout(() => dialogCancellation.cancel(), PARADIS_AGENT_IDE_CLIENT_DIALOG_TIMEOUT_MS);
				const shown = await this.paradisDialogService.confirm({
					// allow-any-unicode-next-line
					message: localize('paradis.agentIde.clientSendDialog', "ターミナル「{1}」（スペース「{2}」）へ次の文を送ろうとしています（{0}）", caller, title, spaceName),
					detail: text ?? '',
					// allow-any-unicode-next-line
					primaryButton: localize('paradis.agentIde.clientSendDialogButton', "Touch ID で確かめて送る"),
					focusCancel: true,
					token: dialogCancellation.token,
				}).finally(() => {
					dialogTimer.dispose();
				});
				const timedOut = dialogCancellation.token.isCancellationRequested && context.cancellation?.isCancellationRequested !== true;
				dialogCancellation.dispose();
				if (!shown.confirmed) {
					return fail(timedOut ? 'The user did not answer in time, so Para Code did not send anything.' : 'The user did not allow sending the text, so Para Code did not send anything.');
				}
				if (context.cancellation?.isCancellationRequested) {
					return fail(cancelled);
				}
				// allow-any-unicode-next-line
				reason = localize('paradis.agentIde.touchIdClientSendLong', "ダイアログで見た文を、ターミナル「{1}」（スペース「{2}」）へ送ります（{0}）", caller, title, spaceName);
			}
		}
		const refused = await this._confirmClientDelegation(reason, 'send anything');
		if (refused !== undefined) {
			return fail(refused);
		}
		return context.cancellation?.isCancellationRequested ? fail(cancelled) : this._resolveWritable(callerToken, id);
	}

	/**
	 * 外の接続先の人だけの操作（シェルを開く・setup・変更ごとの削除・シェルでのコマンド実行）を、人の接続先でなければ断る理由。
	 * shared process でも断るが、窓でも Touch ID を出す前に比べ直す（種類が届かなければ人と見なさない）。
	 */
	private _clientHumanOnlyRefusal(callerToken: string, context: IParadisAgentIdeCallContext): string | undefined {
		return this._isOutsideClient(callerToken) && context.clientKind !== 'person'
			? 'This runs commands or discards changes, which only a person may do. This terminal was not connected as a person, so Para Code does not ask the user for it.'
			: undefined;
	}

	/** Touch ID の確認の文に出す呼び元の名前（短く、書式文字と囲みの括弧を除く）。 */
	private _confirmCaller(callerToken: string, context: IParadisAgentIdeCallContext): string {
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			return this._describeCaller(callerToken, context);
		}
		const clientName = this._clientNames.get(callerToken);
		// allow-any-unicode-next-line
		return clientName !== undefined ? localize('paradis.agentIde.confirmClientCaller', "外のターミナル {0}", paradisAgentIdeConfirmLabel(clientName)) : paradisAgentIdeConfirmLabel(this._describeCaller(callerToken));
	}

	/** 確認の文に出す、そのターミナルのスペースの名前（無ければキー）。 */
	private _spaceName(terminal: IResolvedTerminal): string {
		if (terminal.space === undefined) {
			// allow-any-unicode-next-line
			return localize('paradis.agentIde.noSpace', "なし");
		}
		return paradisAgentIdeConfirmLabel(this._spaces().find(entry => entry.space === terminal.space)?.name ?? terminal.space);
	}

	/**
	 * 組み込みの呼び元が素のシェルで Enter を押してよいか。shared process が human と決めた（人の印あり）要求で、
	 * 同じ要求で貼った文が今の入力行そのものであるときだけ通す（前もって置いた文字や、間に挟まった別の書き込みを
	 * 人の確認で実行しないように）。シェル統合で入力行を読めなければ断る。
	 */
	private _builtinShellEnterRefusal(callerToken: string, context: IParadisAgentIdeCallContext, target: IResolvedTerminal, typedText: string | undefined): string | undefined {
		const builtin = callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX);
		if (!builtin && !this._isOutsideClient(callerToken)) {
			return undefined;
		}
		// 外の接続先は、shared process が人の接続先のコマンド実行と決め、貼る前に Touch ID を済ませた要求だけ
		if (context.decidedTier !== 'human' || (builtin && context.humanPressed !== true)) {
			return builtin
				? 'That terminal is a plain shell, so pressing Enter there runs a command, which needs the user to confirm it (hold the talk key and say allow, or press the button).'
				: 'That terminal is a plain shell, so pressing Enter there runs a command. Send the whole command with send_terminal_input and press_enter in one call.';
		}
		if (typedText === undefined || typedText.trim().length === 0) {
			return 'To run a command in a plain shell, send the whole command with send_terminal_input and press_enter in one call.';
		}
		const commandRefusal = paradisAgentIdeBuiltinCommandRefusal(typedText);
		if (commandRefusal !== undefined) {
			return commandRefusal;
		}
		const detection = target.instance.capabilities.get(TerminalCapability.CommandDetection);
		const model = detection?.promptInputModel;
		if (!model || model.state !== PromptInputState.Input) {
			return 'Para Code cannot read the command line of that shell, so it does not run the command. Ask the user to run it.';
		}
		if (`${model.prefix}${model.suffix}`.trim() !== typedText.trim()) {
			return 'The command line of that shell is not exactly the text that was sent, so Para Code did not press Enter. Ask the user to check the terminal.';
		}
		return undefined;
	}

	/** この要求でエージェントを起こす前に Touch ID が要るか。外の接続先は毎回、組み込みの呼び元は shared process の指定どおり。 */
	private _needsTouchId(callerToken: string, context: IParadisAgentIdeCallContext): boolean {
		return callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) ? context.requireTouchId === true : true;
	}

	/** 利用者への知らせに使う、呼び出し元の名乗り。タイトルはプログラムが書けるので短く均す。 */
	private _describeCaller(callerToken: string, context?: IParadisAgentIdeCallContext): string {
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			// 呼び元は今 1 つ（PARADIS_AGENT_IDE_BUILTIN_IDS）。増やすときは ID から名前を引く
			// allow-any-unicode-next-line
			const name = localize('paradis.agentIde.builtinVoice', "音声エージェント");
			return context?.humanPressed === true
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.builtinCallerConfirmed', "{0}（声で確かめた）", name)
				: name;
		}
		const clientName = this._clientNames.get(callerToken);
		if (clientName !== undefined) {
			// allow-any-unicode-next-line
			return localize('paradis.agentIde.clientCaller', "{0}（外のターミナル）", clientName);
		}
		const caller = this._caller(callerToken);
		const id = this._id(callerToken);
		return caller ? `${paradisAgentIdeUntrustedTitle(caller.instance.title)} (${id})` : id;
	}

	// --- 読み取り ------------------------------------------------------------------------------

	private _listSpaces(callerToken: string): ParadisAgentIdeResult {
		const caller = this._caller(callerToken);
		const created = this._createdBy(callerToken);
		const active = this.workspaceSwitchService.activeStateKey;
		const spaces = this._spaces().map(entry => ({
			space: entry.space,
			name: entry.name,
			kind: entry.kind,
			path: paradisAgentIdeSpacePath(entry.uri),
			...(entry.kind === 'worktree' ? { repository: entry.repositoryId, branch: entry.worktree?.branch } : {}),
			...(entry.space === caller?.space ? { current: true } : {}),
			...(entry.space === active ? { on_screen: true } : {}),
			...(created?.spaces.has(entry.space) ? { created_by_you: true } : {}),
		}));
		// フォルダーも git の登録も無くなったワークツリー。切り替え先にはならないので spaces とは分け、remove_space で外せることを示す
		const missingSpaces = this._staleSpaces.list().map(stale => ({
			space: stale.space,
			name: stale.worktree.name,
			path: paradisAgentIdeSpacePath(stale.worktree.uri),
			repository: stale.repository.id,
			folder_missing: true,
		}));
		const agents = this.modelCatalogService.getAgentTemplates().map(agent => this._describeAgent(agent));
		return { ok: true, data: { spaces, ...(missingSpaces.length > 0 ? { missing_spaces: missingSpaces } : {}), sections: this._sections.list(), agents } };
	}

	private _describeAgent(agent: IParadisAgentCommandTemplate): object {
		return {
			id: agent.id,
			name: agent.label,
			...(agent.models && agent.models.length > 0 ? { models: agent.models.map(model => model.id) } : {}),
			...(agent.efforts && agent.efforts.length > 0 ? { efforts: agent.efforts.map(effort => effort.id) } : {}),
		};
	}

	/**
	 * プロセス エクスプローラーと同じ一覧（伏せた形）。読める範囲は list_terminals と同じ: 読めないターミナルの中の
	 * プロセスは実行ファイルの名前だけ、読めないスペースの内蔵ブラウザのタブは host とスペースを伏せる。
	 */
	private async _getProcessSnapshot(callerToken: string, format: 'markdown' | 'json'): Promise<ParadisAgentIdeResult> {
		const readableShellPids = new Set<number>();
		for (const terminal of this._terminals()) {
			const pid = terminal.instance.processId;
			// SSH の接続先のターミナルの pid は手元の pid と重なりうるので数えない
			if (typeof pid === 'number' && !terminal.instance.remoteAuthority && this._checkReadable(callerToken, terminal) === undefined) {
				readableShellPids.add(pid);
			}
		}
		const caller = this._caller(callerToken);
		const created = this._createdBy(callerToken);
		const windowWide = this._readWindowWide();
		const restriction: IParadisProcessSnapshotRestriction = {
			readableShellPids,
			canReadSpace: space => space !== undefined && (windowWide || space.key === caller?.space || created?.spaces.has(this._canonicalSpace(space.key)) === true),
		};
		const snapshot = await this.processSnapshotService.capture(restriction);
		return format === 'json'
			? { ok: true, data: { format: 'json', ...snapshot } }
			: { ok: true, data: { format: 'markdown', markdown: paradisProcessSnapshotToMarkdown(snapshot) } };
	}

	private _listTerminals(callerToken: string, space: string | undefined, context: IParadisAgentIdeCallContext = {}): ParadisAgentIdeResult {
		const spaces = this._spaces();
		if (space !== undefined && !spaces.some(entry => entry.space === space)) {
			return fail(UNKNOWN_SPACE(space));
		}
		const names = new Map(spaces.map(entry => [entry.space, entry.name]));
		const created = this._createdBy(callerToken);
		const active = this.workspaceSwitchService.activeStateKey;
		const actionsAllowed = this._setting(PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING);
		const all = this._terminals().filter(terminal => space === undefined || terminal.space === space);
		// 外の接続先は、登録で許した範囲（今は窓のすべて）を一覧できる
		const readable = this._isOutsideClient(callerToken) ? all : all.filter(terminal => this._checkReadable(callerToken, terminal) === undefined);
		const terminals = readable.map(terminal => {
			const status = this._status(terminal);
			// 外の接続先が送れるのは「エージェントに頼む」の段だけ
			const tierAllows = !this._isOutsideClient(callerToken) || context.clientTier === 'delegate';
			const canSend = actionsAllowed && tierAllows && !paradisAgentIdeNeedsHuman(status) && this._checkWritable(callerToken, terminal) === undefined;
			return {
				id: terminal.id,
				title: paradisAgentIdeUntrustedTitle(terminal.instance.title),
				space: terminal.space ?? null,
				space_name: terminal.space !== undefined ? names.get(terminal.space) ?? null : null,
				status,
				agent: this._runsAgent(terminal),
				...(terminal.token === callerToken ? { self: true } : {}),
				...(created?.terminals.has(terminal.id) ? { created_by_you: true } : {}),
				...(terminal.space !== undefined && terminal.space === active ? { on_screen: true } : {}),
				can_send: canSend,
			};
		});
		const hidden = all.length - readable.length;
		return {
			ok: true,
			data: {
				terminals,
				...(hidden > 0 ? { not_listed: callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) ? `${hidden} terminal(s) in other spaces are not shown. ${PARADIS_AGENT_IDE_BUILTIN_OUT_OF_READ_SCOPE_MESSAGE}` : `${hidden} terminal(s) in other spaces are not shown: agents can only read their own space unless the user allows more.` } : {}),
			},
		};
	}

	/** 見えている画面とその上 `extraLines` 行。折り返しでできた行は元の1行へつなぐ。 */
	private _screen(instance: ITerminalInstance, extraLines: number): string | undefined {
		const raw = instance.xterm?.raw;
		if (!raw) {
			return undefined;
		}
		const buffer = raw.buffer.active;
		const limit = raw.rows + Math.min(extraLines, PARADIS_AGENT_IDE_MAX_SCROLLBACK_LINES + PARADIS_AGENT_IDE_CONTEXT_LINES);
		// 折り返しをつなぐと行数が減るので、多めに読んでから末尾を切る
		const start = Math.max(0, buffer.length - limit * 4);
		const logical: string[] = [];
		for (let y = start; y < buffer.length; y++) {
			const line = buffer.getLine(y);
			if (!line) {
				continue;
			}
			const text = line.translateToString(true);
			if (line.isWrapped && logical.length > 0) {
				logical[logical.length - 1] += text;
			} else {
				logical.push(text);
			}
		}
		return paradisAgentIdeTailLines(logical, limit);
	}

	private _readTerminal(callerToken: string, id: string, scrollbackLines: number): ParadisAgentIdeResult {
		// 外の呼び元は、許した窓のどのターミナルでも読める（範囲 window。_checkReadable は一覧と同じく素通しにしない）
		const client = this._isOutsideClient(callerToken);
		const found = client ? this._findTerminal(id) : undefined;
		const resolved: { readonly ok: true; readonly value: IResolvedTerminal } | Failure = client
			? (found ? { ok: true, value: found } : fail(UNKNOWN_TERMINAL(id)))
			: this._resolveReadable(callerToken, id);
		if (!resolved.ok) {
			return resolved;
		}
		const terminal = resolved.value;
		const screen = this._screen(terminal.instance, PARADIS_AGENT_IDE_CONTEXT_LINES + scrollbackLines);
		return {
			ok: true,
			data: {
				id: terminal.id,
				title: paradisAgentIdeUntrustedTitle(terminal.instance.title),
				status: this._status(terminal),
				agent: this._runsAgent(terminal),
				text: screen ?? '',
				...(screen === undefined ? { note: 'The terminal has not drawn its screen yet (it may have just been created). Retry in a moment.' } : {}),
			},
			internal: { paneToken: terminal.token },
		};
	}

	private _probeTerminal(callerToken: string, id: string): ParadisAgentIdeResult {
		const target = this._findTerminal(id);
		if (!target) {
			// 待機を「閉じられた」として終えられるよう、失敗ではなく gone を返す
			return { ok: true, data: { id }, internal: { gone: true } };
		}
		const refusal = this._checkReadable(callerToken, target);
		if (refusal !== undefined) {
			return fail(refusal);
		}
		const launchedAt = this._launchedAt.get(target.id);
		return {
			ok: true,
			data: { id: target.id },
			internal: {
				paneToken: target.token,
				status: this._status(target),
				agent: this._runsAgent(target),
				screen: this._screen(target.instance, 0) ?? '',
				...(launchedAt !== undefined ? { launchedAt } : {}),
				...(this._launchedIdle.has(target.id) ? { launchedIdle: true } : {}),
			},
		};
	}

	// --- 送信 ----------------------------------------------------------------------------------

	/** 貼り付けだけ行う。Enter は shared process が状態を確かめ直してから `sendKey` で送る。 */
	private async _sendInput(callerToken: string, id: string, text: string, context: IParadisAgentIdeCallContext = {}, pressEnter = false): Promise<ParadisAgentIdeResult> {
		// 組み込みの呼び元の Touch ID は、ほかの確かめより先に済ませ、指を待った後の状態で確かめ直す
		const resolved = await this._resolveWritableAfterTouchId(callerToken, id, context, text);
		if (!resolved.ok) {
			return resolved;
		}
		const target = resolved.value;
		// 信頼の確認へ文字を貼ると、数字が選択肢を選んでしまう
		if (this._showsTrustDialog(target)) {
			return fail(PARADIS_AGENT_TRUST_DIALOG_MESSAGE);
		}
		// Codex の選択画面では、Enter・数字・矢印・Esc のどれもが答えになる
		const menu = this._choiceMenu(target);
		if (menu !== undefined) {
			return fail(paradisAgentChoiceMenuMessage(menu));
		}
		if (paradisAgentIdeNeedsHuman(this._status(target))) {
			return fail(NEEDS_HUMAN);
		}
		// 貼り付けを受け付けないプログラム（素のシェルなど）へ複数行を送ると、行ごとに実行される
		if (text.includes('\n') && !paradisAgentIdeCanPasteMultiline(target.instance)) {
			return fail('That terminal does not run an agent CLI (Claude Code, Codex, OpenCode, Antigravity CLI) in the foreground, so pasted lines could run one by one as commands. Send one line at a time.');
		}
		// 受け取ったエージェントが「利用者の指示」と取り違えないよう、エージェントからだと印を付ける
		// 印は利用者が設定で外せる（外すと、受け取ったエージェントが利用者の指示と取り違えうる）
		const agent = this._runsAgent(target);
		const builtin = callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX);
		const outside = this._isOutsideClient(callerToken);
		// 組み込みの呼び元と外の接続先は、エージェントへ文だけを残せない（後の送信で、見せていない文ごと送らせない）
		if (agent && (builtin || outside) && !pressEnter) {
			return fail('Text is sent to an agent together with Enter (press_enter=true), so that no text is left waiting in its input box.');
		}
		// 貼る直前に、利用者の書きかけをもう一度確かめる（Touch ID を待つ間に打ち始めたかもしれない）
		if (agent && (builtin || outside) && await this._paneHasDraft(target.token)) {
			return fail('The input box of that agent has text the user is typing, so Para Code did not send anything. Ask the user to send or clear it first.');
		}
		// 組み込みの呼び元と外の接続先の文には、設定に関係なく必ず印を付ける（先頭の `!` がエージェントのシェル実行にならないように。
		// 印の文も、どこから届いたか分かるものにする）
		const marked = agent && (builtin || outside || paradisAgentIdeMarkAgentInput(this.configurationService.getValue(PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING)));
		const body = !agent
			? text
			: builtin
				? `${paradisAgentIdeBuiltinMessagePrefix()}${text}`
				: outside
					? `${paradisAgentIdeClientMessagePrefix(this._clientNames.get(callerToken) ?? 'terminal')}${text}`
					: paradisAgentIdeAgentMessageBody(text, this._id(callerToken), marked);
		await target.instance.sendText(body, false, true);
		this.notificationService.notify({
			severity: Severity.Info,
			priority: NotificationPriority.SILENT,
			// allow-any-unicode-next-line
			message: this._namedCaller(callerToken)
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.sentByBuiltin', "{0}がターミナル「{1}」へ入力しました。", this._describeCaller(callerToken, context), paradisAgentIdeUntrustedTitle(target.instance.title))
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.sent', "エージェント「{0}」がターミナル「{1}」へ入力しました。", this._describeCaller(callerToken), paradisAgentIdeUntrustedTitle(target.instance.title)),
		});
		return { ok: true, data: { terminal: id, typed: true, pressed_enter: false, ...(marked ? { marked_as_agent_message: true } : {}) } };
	}

	private async _sendKey(callerToken: string, id: string, key: ParadisAgentIdeKey, typedText?: string, context: IParadisAgentIdeCallContext = {}): Promise<ParadisAgentIdeResult> {
		// 外の接続先は、本文の無い Enter を押せない（行に何があるかを見せられないため。前もって置いた文や呼び戻した文を送らせない）
		if (key === 'enter' && typedText === undefined && this._isOutsideClient(callerToken)) {
			return fail('Outside terminals cannot press Enter on its own. Send the text with send_terminal_input and press_enter in one call.');
		}
		// 外の接続先は、入力欄に見せていない文を作れるキー（上下・Tab・編集）を送れない
		if (key !== 'enter' && this._isOutsideClient(callerToken) && !PARADIS_AGENT_IDE_CLIENT_KEYS.has(key)) {
			return fail(`Outside terminals can only send the keys ${[...PARADIS_AGENT_IDE_CLIENT_KEYS].join(', ')} (keys that recall, complete or edit text could send text the user did not see).`);
		}
		const resolved = await this._resolveWritableAfterTouchId(callerToken, id, context, typedText, key);
		if (!resolved.ok) {
			return resolved;
		}
		const target = resolved.value;
		// 信頼の確認では Esc も矢印も答えになる（Esc は終了を選ぶ）
		if (this._showsTrustDialog(target)) {
			return fail(PARADIS_AGENT_TRUST_DIALOG_MESSAGE);
		}
		// Codex の選択画面では、Enter・数字・矢印・Esc のどれもが答えになる
		const menu = this._choiceMenu(target);
		if (menu !== undefined) {
			return fail(paradisAgentChoiceMenuMessage(menu));
		}
		const status = this._status(target);
		if (paradisAgentIdeNeedsHuman(status)) {
			return fail(NEEDS_HUMAN);
		}
		// 組み込みの呼び元と外の接続先からエージェントへは、作業中の相手を止める Esc・Ctrl+C と、貼った文の Enter だけ。
		// 作業中かは、Touch ID の後・送る直前のこの状態で確かめる
		if (this._runsAgent(target) && (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) || this._isOutsideClient(callerToken))) {
			if (key === 'enter') {
				if (typedText === undefined) {
					return fail('Enter is not sent to an agent on its own. Send the message with send_terminal_input and press_enter=true.');
				}
			} else if (!PARADIS_AGENT_IDE_CLIENT_KEYS.has(key)) {
				return fail(`Only escape and ctrl_c can be sent to an agent. To send a message, use send_terminal_input with press_enter=true. ${callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) ? 'To answer a permission or a question, use answer_agent_request.' : 'Permissions and questions can only be answered in Para Code.'}`);
			} else if (status !== 'working') {
				return fail('The agent is not working right now, so there is nothing to stop. Escape and Ctrl+C are only sent to stop a working agent.');
			} else if (this._interruptedInstances.has(target.instance.instanceId)) {
				// 1 回の作業中に中断は 1 回だけ（待ちに戻った相手への 2 回目の Esc は前の発言を選ぶ画面を開き、Ctrl+C は終了させる）
				return fail('Para Code already asked this agent to stop during this turn. Wait until it stops; it is not sent again.');
			} else {
				this._interruptedInstances.add(target.instance.instanceId);
			}
		}
		if (key === 'enter') {
			// 画面の確認はシェルかエージェントかによらず掛ける。読めないときは確かめられないので送らない。
			// 貼った本文が確認の文言に似ている場合の見逃しは shared process 側が扱う（こちらは Enter の直前の最後の見張り）
			const screen = this._screen(target.instance, 0);
			if (screen === undefined) {
				return fail('Para Code cannot read that terminal\'s screen right now, so it does not press Enter there. Retry in a moment.');
			}
			// Enter の直前の最後の見張り（shared process の確認から Enter までの間に出た確認を拾う）。
			// 直前に貼った本文の部分は除いて探す
			if (paradisAgentIdeScreenShowsPrompt(screen, typedText)) {
				return fail('That terminal shows a confirmation prompt on screen, so Para Code does not press Enter there. Tell the user instead.');
			}
			if (!this._runsAgent(target)) {
				if (!this._setting(PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING)) {
					return fail(PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE);
				}
				const builtinRefusal = this._builtinShellEnterRefusal(callerToken, context, target, typedText);
				if (builtinRefusal !== undefined) {
					return fail(builtinRefusal);
				}
			} else if (status === 'working') {
				return fail('The agent in that terminal is working right now, so Para Code does not press Enter there.');
			}
		}
		const applicationMode = target.instance.xterm?.raw.modes.applicationCursorKeysMode === true;
		await target.instance.sendText(paradisAgentIdeKeySequence(key, applicationMode), false);
		// Enter（指示の送信・コマンドの実行）と中断は、利用者の目に見える形で知らせる
		if (key === 'enter' || key === 'ctrl_c') {
			this.notificationService.notify({
				severity: Severity.Info,
				message: key === 'enter'
					// allow-any-unicode-next-line
					? this._namedCaller(callerToken)
						// allow-any-unicode-next-line
						? localize('paradis.agentIde.notify.enterByBuiltin', "{0}がターミナル「{1}」で Enter を押しました。", this._describeCaller(callerToken, context), paradisAgentIdeUntrustedTitle(target.instance.title))
						// allow-any-unicode-next-line
						: localize('paradis.agentIde.notify.enter', "エージェント「{0}」がターミナル「{1}」で Enter を押しました。", this._describeCaller(callerToken), paradisAgentIdeUntrustedTitle(target.instance.title))
					// allow-any-unicode-next-line
					: this._namedCaller(callerToken)
						// allow-any-unicode-next-line
						? localize('paradis.agentIde.notify.interruptByBuiltin', "{0}がターミナル「{1}」を中断しました（Ctrl+C）。", this._describeCaller(callerToken, context), paradisAgentIdeUntrustedTitle(target.instance.title))
						// allow-any-unicode-next-line
						: localize('paradis.agentIde.notify.interrupt', "エージェント「{0}」がターミナル「{1}」を中断しました（Ctrl+C）。", this._describeCaller(callerToken), paradisAgentIdeUntrustedTitle(target.instance.title)),
			});
		}
		return { ok: true, data: { terminal: id, key } };
	}

	// --- 作成 ----------------------------------------------------------------------------------

	private _findAgent(agentId: string, model: string | undefined, effort: string | undefined): { readonly ok: true; readonly value: IParadisAgentCommandTemplate } | Failure {
		const agents = this.modelCatalogService.getAgentTemplates();
		const agent = agents.find(candidate => candidate.id === agentId);
		if (!agent) {
			return fail(`Unknown agent "${agentId}". Available: ${agents.map(candidate => candidate.id).join(', ')}.`);
		}
		// モデル・エフォートを選べないエージェント（OpenCode など）には、その引数を受けない（黙って捨てない）
		if (model !== undefined && (agent.models ?? []).length === 0) {
			return fail(`${agent.label} (${agent.id}) cannot choose a model when Para Code starts it. Omit "model".`);
		}
		if (model !== undefined && !(agent.models ?? []).some(candidate => candidate.id === model)) {
			return fail(`Unknown model "${model}" for ${agent.id}. Available: ${(agent.models ?? []).map(candidate => candidate.id).join(', ')}.`);
		}
		if (effort !== undefined && (agent.efforts ?? []).length === 0) {
			return fail(`${agent.label} (${agent.id}) has no effort setting. Omit "effort".`);
		}
		if (effort !== undefined && !(agent.efforts ?? []).some(candidate => candidate.id === effort)) {
			return fail(`Unknown effort "${effort}" for ${agent.id}. Available: ${(agent.efforts ?? []).map(candidate => candidate.id).join(', ')}.`);
		}
		// モデルごとに選べるエフォートが決まっているもの（Antigravity の -low・-high の付いたモデルは空）は、そのモデルの一覧で見る
		const modelEfforts = model !== undefined ? agent.models?.find(candidate => candidate.id === model)?.efforts : undefined;
		if (effort !== undefined && modelEfforts !== undefined && !modelEfforts.includes(effort)) {
			return fail(modelEfforts.length === 0
				? `The model "${model}" of ${agent.id} has no effort setting (its id already names one). Omit "effort".`
				: `The model "${model}" of ${agent.id} does not take effort "${effort}". Available: ${modelEfforts.join(', ')}.`);
		}
		return { ok: true, value: agent };
	}

	private _notifyCreated(message: string): void {
		this.notificationService.notify({ severity: Severity.Info, message });
	}

	private async _launchAgent(callerToken: string, request: Extract<ParadisAgentIdeRequest, { op: 'launchAgent' }>, context: IParadisAgentIdeCallContext): Promise<ParadisAgentIdeResult> {
		const limit = this._checkCanCreate(callerToken, this._terminals());
		if (limit !== undefined) {
			return fail(limit);
		}
		const agent = this._findAgent(request.agent, request.model, request.effort);
		if (!agent.ok) {
			return agent;
		}
		const space = this._resolveTargetSpace(callerToken, request.space);
		if (!space.ok) {
			return space;
		}
		const client = callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX);
		const callerId = this._id(callerToken);
		if (client) {
			// 外の接続先からの起動は、毎回利用者の指で確かめる（鍵は同じ利用者のプロセスが読めるので、鍵だけでは人と言えない）。
			// 組み込みの呼び元は、shared process が段と人の印で決めたとき（requireTouchId）だけ確かめる
			if (this._needsTouchId(callerToken, context)) {
				// allow-any-unicode-next-line
				const refused = await this._confirmClientDelegation(localize('paradis.agentIde.touchIdLaunch', "スペース「{2}」で {1} を起動します（{0}）", this._confirmCaller(callerToken, context), paradisAgentIdeConfirmLabel(agent.value.label), paradisAgentIdeConfirmLabel(space.value.name)));
				if (refused !== undefined) {
					return fail(refused);
				}
				if (context.cancellation?.isCancellationRequested) {
					return fail(BUILTIN_CANCELLED);
				}
			}
			// 確かめている間に上限へ届いていないか、もう一度見る
			const again = this._checkCanCreate(callerToken, this._terminals());
			if (again !== undefined) {
				return fail(again);
			}
			this._clientLaunching.set(callerId, (this._clientLaunching.get(callerId) ?? 0) + 1);
		}
		// 権限モードは渡さない（既定のまま）。エージェントが子を「確認なし」で起動して権限を広げないため。
		// 利用者の入力を横取りしないよう、フォーカスを奪わずに開く
		let launched: Awaited<ReturnType<typeof paradisLaunchAgentInWorkspace>>;
		try {
			launched = await this.instantiationService.invokeFunction(paradisLaunchAgentInWorkspace, {
				rootUri: space.value.uri,
				stateKey: space.value.space,
				agentId: agent.value.id,
				...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
				...(request.model !== undefined ? { modelId: request.model } : {}),
				...(request.effort !== undefined ? { effortId: request.effort } : {}),
				preserveFocus: true,
			});
		} finally {
			if (client) {
				const left = (this._clientLaunching.get(callerId) ?? 1) - 1;
				if (left > 0) {
					this._clientLaunching.set(callerId, left);
				} else {
					this._clientLaunching.delete(callerId);
				}
			}
		}
		const id = launched.paneToken !== undefined ? this._id(launched.paneToken) : undefined;
		if (id !== undefined) {
			this._instanceIds.set(launched.instanceId, id);
			this._recordCreatedTerminal(callerToken, id, true, !request.prompt);
		}
		// 終わったらタブを閉じる。指定が無ければ、呼び出し元のタブの決まり（「終わったら閉じる」の定期実行など）を引き継ぐ。
		// 閉じられるのは、この呼び出し元が作ったこのタブだけ（close_terminal と同じ範囲）
		const closeWhenDone = request.closeWhenDone ?? this.closeWhenDoneService.isWatched(callerToken);
		if (closeWhenDone && launched.paneToken !== undefined) {
			this.closeWhenDoneService.watch(launched.paneToken, `${agent.value.label} (${space.value.name})`);
		}
		this._notifyCreated(callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)
			// allow-any-unicode-next-line
			? localize('paradis.agentIde.notify.launchedByBuiltin', "{0}が {1} を起動しました（{2}）。", this._describeCaller(callerToken, context), agent.value.label, space.value.name)
			// allow-any-unicode-next-line
			: localize('paradis.agentIde.notify.launched', "エージェント「{0}」が {1} を起動しました（{2}）。", this._describeCaller(callerToken), agent.value.label, space.value.name));
		return {
			ok: true,
			data: {
				terminal: id ?? null,
				space: space.value.space,
				agent: agent.value.id,
				close_when_done: closeWhenDone && launched.paneToken !== undefined,
				...(id === undefined ? { note: 'The agent was started, but Para Code could not assign an id to its terminal. Call list_terminals to find it.' } : {}),
			},
		};
	}

	private async _createTerminal(callerToken: string, space: string | undefined, context: IParadisAgentIdeCallContext): Promise<ParadisAgentIdeResult> {
		// 組み込みの呼び元にはシェルを開かせない（人だけの操作。声の経路にはまだ開いていない）
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			return fail('The built-in caller cannot open shells.');
		}
		// シェルを開いても、コマンドを実行する許可が無ければ使い道が無い（開くだけで断る）
		if (!this._setting(PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING)) {
			return fail(this._isOutsideClient(callerToken) ? PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE : PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE);
		}
		const outside = this._isOutsideClient(callerToken);
		if (outside) {
			const humanOnly = this._clientHumanOnlyRefusal(callerToken, context);
			if (humanOnly !== undefined) {
				return fail(humanOnly);
			}
		}
		const limit = this._checkCanCreate(callerToken, this._terminals());
		if (limit !== undefined) {
			return fail(limit);
		}
		// 外の接続先は要求を並べて送れるので、確かめた直後に開く途中の数を足す（終わったら戻す）
		const callerId = this._id(callerToken);
		if (outside) {
			this._clientLaunching.set(callerId, (this._clientLaunching.get(callerId) ?? 0) + 1);
		}
		try {
			return await this._createTerminalChecked(callerToken, space, context, outside);
		} finally {
			if (outside) {
				const left = (this._clientLaunching.get(callerId) ?? 1) - 1;
				if (left > 0) {
					this._clientLaunching.set(callerId, left);
				} else {
					this._clientLaunching.delete(callerId);
				}
			}
		}
	}

	private async _createTerminalChecked(callerToken: string, space: string | undefined, context: IParadisAgentIdeCallContext, outside: boolean): Promise<ParadisAgentIdeResult> {
		let target = this._resolveTargetSpace(callerToken, space);
		if (!target.ok) {
			return target;
		}
		// 外の接続先がシェルを開くのは人だけの操作。開くたびに Touch ID で確かめ、待った後の状態で確かめ直す
		if (outside) {
			// allow-any-unicode-next-line
			const refused = await this._confirmClientDelegation(localize('paradis.agentIde.touchIdCreateTerminal', "スペース「{1}」でシェルのターミナルを開きます（{0}）", this._confirmCaller(callerToken, context), paradisAgentIdeConfirmLabel(target.value.name)), 'open the terminal');
			if (refused !== undefined) {
				return fail(refused);
			}
			if (context.cancellation?.isCancellationRequested) {
				return fail(CLIENT_CANCELLED);
			}
			// 上限は開く途中の数として先に取ってある。待つ間にスペースが無くなっていないかだけ確かめ直す
			target = this._resolveTargetSpace(callerToken, space);
			if (!target.ok) {
				return target;
			}
		}
		const instance = await paradisOpenEditorTerminalInSpace({ terminalService: this.terminalService, terminalEditorService: this.terminalEditorService, terminalScopeService: this.terminalScopeService }, target.value.uri, target.value.space, true);
		const token = this.paneTokenService.getTokenForInstance(instance.instanceId);
		const id = token !== undefined ? this._id(token) : undefined;
		if (id !== undefined) {
			this._instanceIds.set(instance.instanceId, id);
			this._recordCreatedTerminal(callerToken, id, true);
		}
		this._notifyCreated(this._isOutsideClient(callerToken)
			// allow-any-unicode-next-line
			? localize('paradis.agentIde.notify.terminalByClient', "{0}がシェルのターミナルを開きました（{1}）。", this._describeCaller(callerToken, context), target.value.name)
			// allow-any-unicode-next-line
			: localize('paradis.agentIde.notify.terminal', "エージェント「{0}」がターミナルを開きました（{1}）。", this._describeCaller(callerToken), target.value.name));
		return { ok: true, data: { terminal: id ?? null, space: target.value.space } };
	}

	private async _createSpace(callerToken: string, request: Extract<ParadisAgentIdeRequest, { op: 'createSpace' }>, context: IParadisAgentIdeCallContext): Promise<ParadisAgentIdeResult> {
		const client = callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX);
		const caller = this._caller(callerToken);
		if (!caller && !client) {
			return fail(CALLER_UNKNOWN);
		}
		if (client) {
			// エージェントを起こすのは「エージェントに頼む」まで許した接続先だけ。setup スクリプトは人だけの操作
			if ((request.agent !== undefined || request.prompt !== undefined) && context.clientTier !== 'delegate') {
				return fail(callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)
					? 'This caller is not allowed to start agents. Create the space without agent and prompt.'
					: 'This terminal was not allowed to start agents. Create the space without --agent and --prompt, or log in again and allow "act and delegate to agents".');
			}
			if (request.repository === undefined) {
				return fail('Pass "repository" (a space key of kind "repository" from list_spaces).');
			}
			// setup スクリプトは人だけの操作（コマンドがあなたの権限で走る）。組み込みの呼び元にはまだ開かない
			if (request.runSetup === true && callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
				return fail('The built-in caller cannot run setup scripts.');
			}
			if (request.runSetup === true && !this._setting(PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING)) {
				return fail(PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE);
			}
			// エージェントの起動と setup は、どのリポジトリかを確かめてから、1 回の Touch ID にまとめて中身を見せる
			const runsSetup = request.runSetup === true;
			const setupHumanOnly = runsSetup ? this._clientHumanOnlyRefusal(callerToken, context) : undefined;
			if (setupHumanOnly !== undefined) {
				return fail(setupHumanOnly);
			}
			if ((request.agent !== undefined || runsSetup) && this._needsTouchId(callerToken, context)) {
				const clientRepository = this.workspaceSwitchService.repositories.find(candidate => candidate.id === request.repository);
				if (!clientRepository) {
					return fail(`Unknown repository "${request.repository}". Pass a space key of kind "repository" from list_spaces.`);
				}
				const caller = this._confirmCaller(callerToken, context);
				const repositoryName = paradisAgentIdeConfirmLabel(clientRepository.name);
				const agentName = paradisAgentIdeConfirmLabel(request.agent ?? '');
				const reason = request.agent !== undefined && runsSetup
					// allow-any-unicode-next-line
					? localize('paradis.agentIde.touchIdCreateWithAgentAndSetup', "リポジトリ「{1}」にスペースを作って setup スクリプトを実行し、{2} を起動します（{0}）", caller, repositoryName, agentName)
					: request.agent !== undefined
						// allow-any-unicode-next-line
						? localize('paradis.agentIde.touchIdCreateWithAgent', "リポジトリ「{1}」にスペースを作り、{2} を起動します（{0}）", caller, repositoryName, agentName)
						// allow-any-unicode-next-line
						: localize('paradis.agentIde.touchIdCreateWithSetup', "リポジトリ「{1}」にスペースを作り、setup スクリプトを実行します（{0}）", caller, repositoryName);
				const refused = await this._confirmClientDelegation(reason, request.agent !== undefined ? 'start the agent' : 'create the space');
				if (refused !== undefined) {
					return fail(refused);
				}
				if (context.cancellation?.isCancellationRequested) {
					return fail(callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) ? BUILTIN_CANCELLED : CLIENT_CANCELLED);
				}
			}
		}
		const callerId = this._id(callerToken);
		if (this._children.has(callerId)) {
			return fail(CHILD_CANNOT_CREATE);
		}
		const spaces = this._spaces();
		const existingSpaces = new Set(spaces.map(entry => entry.space));
		const mySpaces = [...(this._ledgers.get(callerId)?.spaces ?? [])].filter(space => existingSpaces.has(space)).length;
		// 外の接続先は要求を並べて送れるので、作成中のものも数に入れる（上限を同時の要求で越えさせない）
		if (mySpaces + (this._clientCreating.get(callerId) ?? 0) >= PARADIS_AGENT_IDE_MAX_SPACES_PER_CALLER) {
			return fail(`You already created ${mySpaces} spaces that still exist (limit: ${PARADIS_AGENT_IDE_MAX_SPACES_PER_CALLER}). Ask the user to remove ones that are done (remove_space).`);
		}
		if (request.agent !== undefined) {
			const limit = this._checkCanCreate(callerToken, this._terminals());
			if (limit !== undefined) {
				return fail(limit);
			}
		}
		if (request.runSetup === true && !this._setting(PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING)) {
			return fail(`run_setup=true runs the repository's setup script outside your sandbox. ${PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE}`);
		}
		const callerRepository = caller ? this._callerRepository(caller, spaces) : undefined;
		const repositoryId = request.repository ?? callerRepository;
		if (repositoryId === undefined) {
			return fail('Para Code cannot tell which repository your terminal belongs to. Pass "repository" (a space key of kind "repository" from list_spaces).');
		}
		const repository = this.workspaceSwitchService.repositories.find(candidate => candidate.id === repositoryId);
		if (!repository) {
			return fail(`Unknown repository "${repositoryId}". Pass a space key of kind "repository" from list_spaces.`);
		}
		if (!client && repositoryId !== callerRepository && !this._windowScope()) {
			return fail('Agents can only create spaces in the repository of their own space (the user can widen this to the whole window in Para Code settings).');
		}
		let agentLabel: string | undefined;
		if (request.agent !== undefined) {
			const agent = this._findAgent(request.agent, request.model, request.effort);
			if (!agent.ok) {
				return agent;
			}
			agentLabel = agent.value.label;
		}
		let worktreeParent: URI | undefined;
		if (request.location !== undefined) {
			const location = await this._resolveWorktreeLocation(request.location, repository);
			if (typeof location === 'string') {
				return fail(location);
			}
			worktreeParent = location;
		}
		const runSetup = request.runSetup === true;
		if (client) {
			this._clientCreating.set(callerId, (this._clientCreating.get(callerId) ?? 0) + 1);
		}
		const result = await this._createSequencer.queue(() => this.instantiationService.invokeFunction(paradisRunWorktreeCreateFlow, {
			repositoryId,
			...(worktreeParent !== undefined ? { worktreeParent } : {}),
			...(request.name !== undefined ? { name: request.name } : {}),
			...(request.branch !== undefined ? { branch: request.branch } : {}),
			...(request.baseBranch !== undefined ? { baseRef: request.baseBranch } : {}),
			// 既存のブランチ: ローカルにあればローカル、無ければ origin を追跡して開く（捨てる・早送りはエージェントからは受けない）
			...(request.existingBranch !== undefined ? { existingBranch: { branch: request.existingBranch, source: 'auto' as const } } : {}),
			...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
			agentId: request.agent ?? 'none',
			...(request.model !== undefined ? { modelId: request.model } : {}),
			...(request.effort !== undefined ? { effortId: request.effort } : {}),
			runSetup,
		}, { switchToCreated: false, preserveFocus: true, runAutoRunPresets: runSetup })).finally(() => {
			if (client) {
				const left = (this._clientCreating.get(callerId) ?? 1) - 1;
				if (left > 0) {
					this._clientCreating.set(callerId, left);
				} else {
					this._clientCreating.delete(callerId);
				}
			}
		});
		// 呼び出しが時間切れになっていても、作ったことは台帳に残す（後から閉じる・削除できるように）
		const space = paradisWorktreeStateKey(result.worktree.uri);
		const ledger = this._ledger(callerId);
		ledger.spaces.add(space);
		// 新しく作ったブランチだけを控える（既存のブランチを開いたスペースでは、ブランチを消さない）
		ledger.spaceInfo.set(space, { ...(request.existingBranch === undefined && result.branch ? { newBranch: result.branch } : {}), setup: runSetup, repositoryId });
		const agentTerminal = result.agent?.paneToken !== undefined ? this._id(result.agent.paneToken) : undefined;
		if (agentTerminal !== undefined && result.agent) {
			this._instanceIds.set(result.agent.instanceId, agentTerminal);
			this._recordCreatedTerminal(callerToken, agentTerminal, true, !request.prompt);
		} else {
			this._saveLedger();
		}
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			this._notifyCreated(agentLabel !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.spaceWithAgentByBuiltin', "{0}がスペース「{1}」を作り、{2} を起動しました。", this._describeCaller(callerToken, context), result.name, agentLabel)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.spaceByBuiltin', "{0}がスペース「{1}」を作りました。", this._describeCaller(callerToken, context), result.name));
		} else if (client) {
			// allow-any-unicode-next-line
			this._notifyCreated(agentLabel !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.spaceWithAgentByClient', "外のターミナル「{0}」がスペース「{1}」を作り、{2} を起動しました。", this._clientNames.get(callerToken) ?? callerId, result.name, agentLabel)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.spaceByClient', "外のターミナル「{0}」がスペース「{1}」を作りました。", this._clientNames.get(callerToken) ?? callerId, result.name));
		} else {
			this._notifyCreated(agentLabel !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.spaceWithAgent', "エージェント「{0}」がスペース「{1}」を作り、{2} を起動しました。", this._describeCaller(callerToken), result.name, agentLabel)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.space', "エージェント「{0}」がスペース「{1}」を作りました。", this._describeCaller(callerToken), result.name));
		}
		return {
			ok: true,
			data: {
				space,
				name: result.name,
				path: paradisAgentIdeSpacePath(result.worktree.uri),
				branch: result.branch,
				...(agentTerminal !== undefined ? { agent_terminal: agentTerminal } : {}),
				...(result.warning !== undefined ? { warning: `The worktree was created, but a later step failed: ${result.warning}` } : {}),
			},
		};
	}

	/**
	 * create_space の location を、このウィンドウのマシンのフォルダにして、置いてよい場所か確かめる。シンボリックリンクで
	 * 範囲の外へ出られないよう、在る部分（いちばん深い在るフォルダ）はリンクを解いてから比べる。断るときは理由の文。
	 */
	private async _resolveWorktreeLocation(input: string, repository: IParadisWorkspaceRepository): Promise<URI | string> {
		const [home, pathLibrary] = await Promise.all([this.pathService.userHome(), this.pathService.path]);
		const uri = paradisAgentIdeFolderUri(input, home, pathLibrary.sep === '\\');
		if (uri instanceof Error) {
			return uri.message.replace('Registering it would trust every folder under it; pass the folder of one repository.', 'Pass a folder inside it.');
		}
		const stat = await this.fileService.stat(uri).catch(() => undefined);
		if (stat && !stat.isDirectory) {
			return `"${input}" is a file, not a folder.`;
		}
		const extUri = this.uriIdentityService.extUri;
		const defaultParent = paradisDefaultWorktreeParent(this.configurationService, repository);
		const repositories = this.workspaceSwitchService.repositories.map(candidate => candidate.uri);
		const isEqualOrParent = (resource: URI, base: URI) => extUri.isEqualOrParent(resource, base);
		// 書いたとおりの形と、リンクを解いた形の両方で確かめる（どちらかで外れたら断る）
		const written = paradisAgentIdeWorktreeLocationRefusal(uri, home, defaultParent, repositories, isEqualOrParent);
		if (written !== undefined) {
			return written;
		}
		const real = (resource: URI) => this._realpathOfNearest(resource);
		const resolved = paradisAgentIdeWorktreeLocationRefusal(await real(uri), await real(home), await real(defaultParent), await Promise.all(repositories.map(real)), isEqualOrParent);
		return resolved !== undefined ? `"${input}" leads through a symbolic link to a place Para Code does not allow. ${resolved}` : uri;
	}

	/** いちばん深い在るフォルダまでのシンボリックリンクを解いた形（在らない残りはそのまま付ける）。 */
	private async _realpathOfNearest(uri: URI): Promise<URI> {
		const rest: string[] = [];
		let current = uri;
		for (let depth = 0; depth < 64; depth++) {
			const real = await this.fileService.realpath(current).catch(() => undefined);
			if (real) {
				return rest.length > 0 ? joinPath(real, ...rest.reverse()) : real;
			}
			const parent = dirname(current);
			if (parent.path === current.path) {
				break;
			}
			rest.push(basename(current));
			current = parent;
		}
		return uri;
	}

	// --- フォルダの登録 -----------------------------------------------------------------------

	/**
	 * フォルダをリポジトリのスペースとして一覧へ足す。画面の「リポジトリを追加」でローカルのフォルダを選んだときと同じ
	 * `addRepository` を通す（空のワークスペースで最初の登録先へ切り替える動きは、利用者の画面を動かすので真似ない）。
	 * 既に一覧にあるフォルダなら足さずにそのスペースを返す。足すのは範囲の設定がウィンドウ全体のときだけ。
	 * 足したリポジトリは台帳の「作ったスペース」に入れない（create_space の上限と、範囲外でも届く扱いに混ぜない）。
	 */
	private async _addRepositorySpace(callerToken: string, request: Extract<ParadisAgentIdeRequest, { op: 'addRepositorySpace' }>): Promise<ParadisAgentIdeResult> {
		const caller = this._caller(callerToken);
		if (!caller) {
			return fail(CALLER_UNKNOWN);
		}
		const [home, pathLibrary] = await Promise.all([this.pathService.userHome(), this.pathService.path]);
		const uri = paradisAgentIdeFolderUri(request.path, home, pathLibrary.sep === '\\');
		if (uri instanceof Error) {
			return fail(uri.message);
		}
		const stat = await this.fileService.stat(uri).catch(() => undefined);
		if (!stat) {
			return fail(`"${request.path}" does not exist, or Para Code cannot read it. Pass the absolute path of an existing folder.`);
		}
		if (!stat.isDirectory) {
			return fail(`"${request.path}" is a file, not a folder. Pass the folder of the repository.`);
		}
		return this._addRepositorySequencer.queue(async () => {
			const existing = await this._findSpaceOfFolder(uri);
			const gitRepository = await this.fileService.exists(joinPath(existing?.uri ?? uri, '.git')).catch(() => false);
			if (existing) {
				const placed = request.section !== undefined ? this._placeInSection(callerToken, caller, existing.space, request.section) : undefined;
				return {
					ok: true,
					data: {
						space: existing.space,
						name: existing.name,
						kind: existing.kind,
						...(existing.kind === 'worktree' ? { repository: existing.repositoryId } : {}),
						path: paradisAgentIdeSpacePath(existing.uri),
						already_registered: true,
						git_repository: gitRepository,
						...placed,
						...(request.name !== undefined && request.name !== existing.name ? { note: `The folder was already a space named "${existing.name}"; its name was not changed.` } : {}),
					},
				};
			}
			if (this._children.has(this._id(callerToken))) {
				return fail(CHILD_CANNOT_CREATE);
			}
			if (!this._windowScope()) {
				return fail(ADD_REPOSITORY_OUT_OF_SCOPE);
			}
			// セクションは足す前に確かめる（足した後で断ると、セクションの外に足しただけになる）
			if (request.section !== undefined) {
				const sectionError = this._sections.checkRepositorySection(request.section);
				if (sectionError !== undefined) {
					return fail(sectionError);
				}
			}
			const repository = await this.workspaceSwitchService.addRepository(uri, request.name);
			// allow-any-unicode-next-line
			this._notifyCreated(localize('paradis.agentIde.notify.repository', "エージェント「{0}」がフォルダ「{1}」をスペースの一覧に追加しました（{2}）。", this._describeCaller(callerToken), repository.name, paradisAgentIdeSpacePath(repository.uri)));
			const placed = request.section !== undefined ? this._placeInSection(callerToken, caller, repository.id, request.section) : undefined;
			return {
				ok: true,
				data: {
					space: repository.id,
					name: repository.name,
					kind: 'repository',
					path: paradisAgentIdeSpacePath(repository.uri),
					already_registered: false,
					git_repository: gitRepository,
					...placed,
				},
			};
		});
	}

	/**
	 * 一覧にあるスペースのうち、同じフォルダのもの。まず書き方を揃えて比べ（大文字小文字はファイルシステムに従う）、
	 * 見つからなければシンボリックリンクを解いて比べる。リポジトリ本体を worktree より先に見る。
	 */
	private async _findSpaceOfFolder(uri: URI): Promise<IParadisSpaceEntry | undefined> {
		const spaces = this._spaces();
		const extUri = this.uriIdentityService.extUri;
		const direct = spaces.find(entry => extUri.isEqual(entry.uri, uri));
		if (direct) {
			return direct;
		}
		const realpath = (resource: URI) => this.fileService.realpath(resource).catch(() => undefined);
		const target = await realpath(uri);
		if (!target) {
			return undefined;
		}
		const resolved = await Promise.all(spaces.map(entry => realpath(entry.uri)));
		const index = resolved.findIndex(candidate => candidate !== undefined && extUri.isEqual(candidate, target));
		return index >= 0 ? spaces[index] : undefined;
	}

	/** 登録したスペースをセクションへ入れる。入れられなかったら理由を `warning` で返す（登録は済んでいる）。 */
	private _placeInSection(callerToken: string, caller: IResolvedTerminal, space: string, section: string): { readonly section: string | null } | { readonly warning: string } {
		const moved = this._sections.move({ op: 'moveSpaceToSection', space, section }, this._sectionScope(callerToken, caller));
		return moved.ok
			? { section: (moved.data as { section: string | null }).section }
			: { warning: `The space is in the list, but it was not put into the section: ${moved.error}` };
	}

	// --- 閉じる・削除 -------------------------------------------------------------------------

	private async _closeTerminal(callerToken: string, id: string): Promise<ParadisAgentIdeResult> {
		if (!this._createdBy(callerToken)?.terminals.has(id)) {
			return fail('You can only close terminals that you created with launch_agent, create_terminal or create_space.');
		}
		const terminal = this._findTerminal(id);
		if (!terminal) {
			this._forgetTerminal(id);
			return { ok: true, data: { terminal: id, closed: true, note: 'It was already closed.' } };
		}
		await this._disposeTerminal(terminal);
		return { ok: true, data: { terminal: id, closed: true } };
	}

	private async _disposeTerminal(terminal: IResolvedTerminal): Promise<void> {
		if (this.terminalService.instances.includes(terminal.instance)) {
			await this.terminalService.safeDisposeTerminal(terminal.instance);
		} else {
			// 別のスペースへ退避（park）中のものは一覧に居ないので、直接閉じる
			terminal.instance.dispose(TerminalExitReason.User);
		}
		this._forgetTerminal(terminal.id);
	}

	private async _removeSpace(callerToken: string, request: Extract<ParadisAgentIdeRequest, { op: 'removeSpace' }>, context: IParadisAgentIdeCallContext): Promise<ParadisAgentIdeResult> {
		const space = request.space;
		// フォルダーも git の登録も無くなったスペースは、作った人に関係なく一覧から外す依頼を受ける（利用者の確認を通す）
		const stale = this._staleSpaces.find(space);
		if (stale && callerToken.startsWith(PARADIS_AGENT_IDE_CLIENT_CALLER_PREFIX)) {
			return fail('Outside terminals cannot remove missing spaces yet. Remove it in Para Code.');
		}
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX) && request.force === true) {
			return fail('The built-in caller cannot remove a space together with its uncommitted changes.');
		}
		if (stale) {
			const caller = this._caller(callerToken);
			if (!caller) {
				return fail(CALLER_UNKNOWN);
			}
			// 呼び出し元が、その無くなったスペースのターミナル自身のこともある（一覧の spaces には載らない）
			const scope: ParadisAgentIdeSectionScope = this._windowScope()
				? 'window'
				: { repository: this._callerRepository(caller) ?? this._staleSpaces.find(caller.space ?? '')?.repository.id, createdSpaces: this._createdBy(callerToken)?.spaces ?? new Set() };
			return this._staleSpaces.requestRemoval(stale, this._describeCaller(callerToken), scope, this._pendingRemoval);
		}
		const ledger = this._createdBy(callerToken);
		// 作ったときのキー（create_space の返り値）で頼まれても、一覧のキーへ付け替え済みなら引けるようにする
		const canonical = this._canonicalSpace(space);
		if (!ledger?.spaces.has(canonical)) {
			return fail('You can only ask to remove spaces that you created with create_space, or spaces listed in missing_spaces of list_spaces.');
		}
		const entry = this._spaces().find(candidate => candidate.space === canonical);
		const worktree = entry?.worktree;
		const repository = worktree !== undefined ? this.workspaceSwitchService.repositories.find(candidate => candidate.id === worktree.repositoryId) : undefined;
		if (!worktree || !repository) {
			return fail(UNKNOWN_SPACE(space));
		}
		// 組み込みの呼び元（声など）の削除は、取り返せないので必ず窓の確認を通す
		if (callerToken.startsWith(PARADIS_AGENT_IDE_BUILTIN_CALLER_PREFIX)) {
			return this._askUserToRemove(callerToken, canonical, worktree, 'a built-in caller asked for it', '', context);
		}
		let decision = await this._removalDecision(callerToken, ledger, canonical, repository, worktree, request.force === true);
		// 外の接続先は、変更ごと消すのを設定ではなく Touch ID で確かめる（変更の数を見せる）。確かめた後に判定をやり直す
		if (decision.kind === 'ask' && decision.discards !== undefined && this._isOutsideClient(callerToken)) {
			const humanOnly = this._clientHumanOnlyRefusal(callerToken, context);
			if (humanOnly !== undefined) {
				return fail(humanOnly);
			}
			// 捨てる中身の指紋を先に取る（確かめている間に、同じ件数のまま中身が入れ替わったら消さない）
			const before = await this.instantiationService.invokeFunction(paradisFingerprintAgentSpace, repository, worktree.uri);
			if (before instanceof Error) {
				return fail(before.message);
			}
			// git が無視しているファイル（.env・node_modules など）も一緒に消える。秘密を入れがちな .env で始まるものの数を添える
			// （中身は読まない）。数えられなければ、消えることだけを書く
			const secrets = await this.instantiationService.invokeFunction(paradisCountAgentSpaceIgnoredSecrets, repository, worktree.uri);
			const caller = this._confirmCaller(callerToken, context);
			const spaceLabel = paradisAgentIdeConfirmLabel(worktree.name);
			const reason = typeof secrets === 'number' && secrets > 0
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.touchIdForceRemoveWithSecrets', "コミットしていない変更 {2} 件と、git が無視しているファイル（.env で始まるもの少なくとも {3} 件を含む）ごと、スペース「{1}」を削除します（{0}）", caller, spaceLabel, decision.discards, secrets)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.touchIdForceRemove', "コミットしていない変更 {2} 件と、git が無視しているファイルごと、スペース「{1}」を削除します（{0}）", caller, spaceLabel, decision.discards);
			const refused = await this._confirmClientDelegation(reason, 'remove the space');
			if (refused !== undefined) {
				return fail(refused);
			}
			if (context.cancellation?.isCancellationRequested) {
				return fail(CLIENT_CANCELLED);
			}
			// 確かめている間に変更の数が変わったら、見せた数と違うので消さない（判定の中で比べる）
			decision = await this._removalDecision(callerToken, ledger, canonical, repository, worktree, true, decision.discards);
			if (decision.kind === 'remove') {
				const after = await this.instantiationService.invokeFunction(paradisFingerprintAgentSpace, repository, worktree.uri);
				if (after instanceof Error) {
					return fail(after.message);
				}
				if (after !== before) {
					return fail('The uncommitted changes (or HEAD) of the space changed while Para Code was asking for Touch ID, so it did not remove the space. Ask again.');
				}
				// 見せた .env の数より増えていたら、見せていないものまで消すので止める
				const secretsAfter = await this.instantiationService.invokeFunction(paradisCountAgentSpaceIgnoredSecrets, repository, worktree.uri);
				if (typeof secrets === 'number' && (typeof secretsAfter !== 'number' || secretsAfter > secrets)) {
					return fail('More ignored files starting with .env appeared in the space while Para Code was asking for Touch ID, so it did not remove the space. Ask again.');
				}
				// 取り消しは消し始める前まで（ここから先は、取り消されても結果が出るまで進める）
				if (context.cancellation?.isCancellationRequested) {
					return fail(CLIENT_CANCELLED);
				}
			}
		}
		switch (decision.kind) {
			case 'refuse': return fail(decision.error);
			case 'ask': return this._askUserToRemove(callerToken, canonical, worktree, decision.reason);
		}
		// 確認なしで消す。削除の台帳を取った後で、呼び出し元が作ったそのスペースのターミナルを閉じ（エディタのターミナルが
		// 生きていると、片付けの準備が「終了してよいか」の確認を出す）、利用者が見ていない・使っていないことを確かめ直す
		// （判定から今までの待ちの間に、利用者が切り替えたりターミナルを開いたりしたかもしれない）
		const keys = this._spaceKeys(canonical);
		const closed: string[] = [];
		const info = ledger.spaceInfo.get(canonical);
		const branch = request.deleteBranch === true ? info?.newBranch : undefined;
		const removal = await this.instantiationService.invokeFunction(paradisRemoveAgentSpace, repository, worktree, keys, decision.force, branch, async () => {
			const blocked = this._userPresenceIn(callerToken, ledger, keys);
			if (blocked !== undefined) {
				return blocked;
			}
			for (const terminal of this._terminals().filter(candidate => candidate.space !== undefined && keys.has(candidate.space) && ledger.terminals.has(candidate.id))) {
				await this._disposeTerminal(terminal);
				closed.push(terminal.id);
			}
			return undefined;
		});
		const closedNote = closed.length > 0 ? ' The terminals you created in it were closed.' : '';
		switch (removal.kind) {
			case 'busy':
				return fail(`Para Code is already removing that space (the user or another request started it), so it did not touch it. Call list_spaces later to see the result.`);
			case 'ask':
				return this._askUserToRemove(callerToken, canonical, worktree, removal.reason, closedNote);
			case 'notPrepared':
				return fail(`Para Code did not remove the space: ${removal.reason}. Nothing was deleted.${closedNote}`);
			case 'failed':
				return fail(`Para Code could not remove the worktree, so the space is still there: ${removal.error}${closedNote}`);
		}
		ledger.spaces.delete(canonical);
		ledger.spaceInfo.delete(canonical);
		this._spaceAliases.delete(canonical);
		this._saveLedger();
		let removedMessage: string;
		if (this._namedCaller(callerToken)) {
			removedMessage = removal.deletedBranch !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.removedWithBranchByClient', "{0}が、自分で作ったスペース「{1}」とブランチ「{2}」を削除しました。", this._describeCaller(callerToken, context), worktree.name, removal.deletedBranch)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.removedByClient', "{0}が、自分で作ったスペース「{1}」を削除しました。", this._describeCaller(callerToken, context), worktree.name);
		} else {
			removedMessage = removal.deletedBranch !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.agentIde.notify.removedWithBranch', "エージェント「{0}」が、自分で作ったスペース「{1}」とブランチ「{2}」を削除しました。", this._describeCaller(callerToken), worktree.name, removal.deletedBranch)
				// allow-any-unicode-next-line
				: localize('paradis.agentIde.notify.removed', "エージェント「{0}」が、自分で作ったスペース「{1}」を削除しました。", this._describeCaller(callerToken), worktree.name);
		}
		this._notifyCreated(removedMessage);
		const notes: string[] = [];
		if (request.deleteBranch === true && info?.newBranch === undefined) {
			notes.push('The branch was not deleted: create_space opened an existing branch for this space, and Para Code only deletes branches it created.');
		}
		if (removal.keptBranch !== undefined) {
			notes.push(`The branch "${removal.keptBranch}" was kept: it is not merged into the repository's current branch or origin's default branch (or it is protected or checked out elsewhere). Its commits are still in the repository; the user can delete it from Para Code.`);
		}
		return {
			ok: true,
			data: {
				space: canonical,
				removed: true,
				discarded_changes: decision.force,
				closed_terminals: closed,
				deleted_branch: removal.deletedBranch ?? null,
				...(removal.keptBranch !== undefined ? { kept_branch: removal.keptBranch } : {}),
				...(notes.length > 0 ? { note: notes.join(' ') } : {}),
			},
		};
	}

	/**
	 * 確認なしで消してよいか。消してよければ `remove`（`force` は未コミットの変更を捨てるか）、利用者に任せるなら `ask`、
	 * 断るなら `refuse`。確認なしで消すのは、呼び出し元がこの版の create_space で作り、利用者が見ておらず、利用者の
	 * ターミナルが無く、ロックも teardown も無いスペースだけ。未コミットの変更があれば force が要り、force で確認を省くのは
	 * 設定がオンのときだけ。
	 */
	/**
	 * @param confirmedDiscards 外の接続先が Touch ID で確かめた、捨てる変更の数。今の数と同じときだけ変更ごと消す
	 * @returns `ask` の `discards` は、変更ごと消すかを確かめれば消せるときの変更の数（外の接続先は Touch ID で確かめる）
	 */
	private async _removalDecision(callerToken: string, ledger: ICallerLedger, space: string, repository: IParadisWorkspaceRepository, worktree: IParadisWorktree, force: boolean, confirmedDiscards?: number): Promise<{ readonly kind: 'remove'; readonly force: boolean } | { readonly kind: 'ask'; readonly reason: string; readonly discards?: number } | { readonly kind: 'refuse'; readonly error: string }> {
		const info = ledger.spaceInfo.get(space);
		if (!info) {
			return { kind: 'ask', reason: 'it was created by an older Para Code, which did not record its branch' };
		}
		if (worktree.missing === true) {
			return { kind: 'ask', reason: 'its folder is missing' };
		}
		const blocked = this._userPresenceIn(callerToken, ledger, this._spaceKeys(space));
		if (blocked !== undefined) {
			return { kind: 'ask', reason: blocked };
		}
		const inspection = await this.instantiationService.invokeFunction(paradisInspectAgentSpace, repository, worktree.uri);
		if (inspection instanceof Error) {
			return { kind: 'ask', reason: inspection.message };
		}
		if (inspection.locked) {
			return { kind: 'ask', reason: 'git has locked the worktree' };
		}
		if (inspection.teardownScript) {
			// setup を走らせずに作っても、エージェントが自分でコンテナなどを起こしているかもしれない。後片付けを飛ばして消さない
			return { kind: 'ask', reason: 'the repository has a teardown script, which the user decides whether to run' };
		}
		if (inspection.changedFiles === 0) {
			return { kind: 'remove', force: false };
		}
		if (!force) {
			return { kind: 'refuse', error: `The worktree has ${inspection.changedFiles} uncommitted change(s) or untracked file(s), so Para Code did not remove it. Commit what should be kept (or read it first), or pass force=true to discard them.` };
		}
		if (confirmedDiscards !== undefined) {
			return confirmedDiscards === inspection.changedFiles
				? { kind: 'remove', force: true }
				: { kind: 'refuse', error: `The number of uncommitted changes changed (${confirmedDiscards} -> ${inspection.changedFiles}) while Para Code was asking for Touch ID, so it did not remove the space. Ask again.` };
		}
		// 外の接続先は、設定で確認を省けない（毎回 Touch ID で確かめる）
		return this._setting(PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING) && !this._isOutsideClient(callerToken)
			? { kind: 'remove', force: true }
			: { kind: 'ask', reason: `it has ${inspection.changedFiles} uncommitted change(s) or untracked file(s) and the user did not allow agents to discard changes without asking (setting ${PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING})`, discards: inspection.changedFiles };
	}

	/**
	 * 利用者がそのスペースを見ている・使っているなら、その理由。見ている（画面に出ている）か、呼び出し元自身のターミナルが
	 * あるか、呼び出し元が作っていないターミナルがある（ペイントークンの無いターミナルや、退避中のものも数える）。
	 */
	private _userPresenceIn(callerToken: string, ledger: ICallerLedger, keys: ReadonlySet<string>): string | undefined {
		if (keys.has(this.workspaceSwitchService.activeStateKey ?? '')) {
			return 'the user is looking at it';
		}
		const callerInstance = this._caller(callerToken)?.instance.instanceId;
		const own = new Set(this._terminals().filter(terminal => ledger.terminals.has(terminal.id)).map(terminal => terminal.instance.instanceId));
		let foreign = 0;
		for (const instance of paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService)) {
			const space = this._spaceOf(instance.instanceId);
			if (space === undefined || !keys.has(space)) {
				continue;
			}
			if (instance.instanceId === callerInstance) {
				return 'your own terminal runs in it';
			}
			if (!own.has(instance.instanceId)) {
				foreign++;
			}
		}
		return foreign > 0 ? `${foreign} terminal(s) that you did not create are open in it` : undefined;
	}

	/** 削除を利用者の確認ダイアログに任せる。ダイアログを待つとツールの呼び出しが時間切れになるので、出したところで返す。 */
	private _askUserToRemove(callerToken: string, space: string, worktree: IParadisWorktree, reason: string, extraNote = '', context?: IParadisAgentIdeCallContext): ParadisAgentIdeResult {
		if (this._pendingRemoval || this._staleSpaces.pending) {
			return fail(`Para Code is already asking the user about another removal, so it did not ask about this one (it needs the user because ${reason}). Wait until they answer.`);
		}
		// 削除は利用者の確認ダイアログを通す（エージェントからの依頼だと出し、未コミットの変更の強制削除も利用者が決める）
		this._pendingRemoval = true;
		this.commandService.executeCommand(PARADIS_REMOVE_WORKTREE_COMMAND_ID, worktree, { requestedByAgent: this._describeCaller(callerToken, context) })
			.catch(error => this.logService.warn('[ParadisAgentIde] remove worktree failed', error))
			.finally(() => { this._pendingRemoval = false; });
		return { ok: true, data: { space, requested: true, note: `Para Code asked the user to confirm the deletion, because ${reason}. It is deleted only if they agree; call list_spaces later to see the result.${extraNote}` } };
	}
}
