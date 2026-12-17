/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { localize } from '../../../../nls.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { disposableTimeout, raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { basename, dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { EditorsOrder } from '../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { GroupDirection, GroupOrientation, GroupsOrder, IEditorGroup, IEditorGroupsService, IEditorWorkingSet } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IWorkspaceEditingService } from '../../../../workbench/services/workspaces/common/workspaceEditing.js';
import { ITerminalEditorService, ITerminalInstance } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { ITextFileService } from '../../../../workbench/services/textfile/common/textfiles.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { paradisRecoverWorkspaceFileAfterFailedSave } from '../common/paradisWorkspaceFileRecovery.js';
import { IParadisMainLoadService, IParadisMainLoopWindowSummary, IParadisStatRoundTrip, paradisGetMainLoadProbe, paradisSplitStatRoundTrip } from '../../mainLoad/common/paradisMainLoad.js';
import { IParadisLongTaskSummary, IParadisLongTaskWindow, paradisStartLongTaskWindow } from '../../mainLoad/browser/paradisLongTaskMonitor.js';
import { IParadisLongFrameSummary, IParadisLongFrameWindow, paradisDiffLongFrames, paradisLongFrameAttributes, paradisStartLongFrameWindow } from '../../mainLoad/browser/paradisLongFrameMonitor.js';
import { paradisBeginFolderUpdateTrace, paradisSafeSwitchAttributes } from '../common/paradisFolderUpdateTrace.js';
import { IParadisFileIoWindow, paradisBeginFileIoWindow, ParadisFileIoSide } from '../common/paradisFileIoWatch.js';
import { IParadisSlowSwitchSample, paradisFormatSlowSwitchLog, paradisFormatStuckSwitchLog, paradisShouldLogSlowSwitch } from '../common/paradisSlowSwitchLog.js';
import { IParadisWorkspaceFileFlush, paradisWhenWorkspaceFileFlushed } from '../common/paradisWorkspaceFileWriteCache.js';
import { IParadisAuxiliaryWindowScopeService, IParadisSwitchOptions, IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, isParadisManagedWorkspaceWindow, markParadisManagedWorkspaceWindow, PARADIS_WORKSPACE_ACTIVE_ENTRY_STORAGE_KEY, PARADIS_WORKSPACE_REPOSITORIES_STORAGE_KEY, paradisIsPresentWorktreeKey, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';
import { IParadisEditorScopeService, ParadisScopeRetirementPreparation } from '../common/paradisEditorScope.js';
import { ParadisScopeRetirementJournal, ParadisScopeRetirementJournalLoadState } from '../common/paradisScopeRetirementJournal.js';
import { paradisApplyDesiredOrder } from '../common/paradisWorkspaceTreeState.js';
import { paradisHoldTerminalLayout } from '../../terminalRenderer/browser/paradisTerminalLayoutHold.js';
import { paradisIsSpaceFreeEditor, paradisIsTerminalSpaceFree } from './paradisSpaceFreeTerminals.js';
import { paradisAreAllParkedForScope, paradisParkTerminalEditorInstance, paradisRegisterParkedTerminalEditorEndedListener, paradisRegisterTerminalEditorRevealGuard, paradisRetireParkedTerminalEditorInstances, paradisTerminalEditorOpening, paradisTerminalEditorOwnerScope } from './paradisTerminalEditorPark.js';
import { paradisTerminalIdentityNonce } from '../../mobileRelay/common/paradisTerminalPersistence.js';
import { IParadisTerminalEditorPlacement, PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, paradisUpdateTerminalEditorPlacements } from '../common/paradisTerminalEditorPlacement.js';
import { ParadisRevealAllowedReason, paradisLogSpaceKey, paradisParkLogEntry, paradisRevealAllowedLogLine } from '../common/paradisSwitchTraceLog.js';
import { paradisRefreshTerminalReviveIndex } from './paradisTerminalEditorRevive.js';
import { runInParadisSpan } from '../../sentry/common/paradisSentryDiagnostics.js';
import { paradisTimeBoundedTeardownStep } from '../../sentry/common/paradisTeardownTiming.js';
import { paradisClearVerifiedWorkspaceFolders, paradisMarkVerifiedWorkspaceFolder, paradisTakeVerifiedWorkspaceFolderHits } from '../common/paradisWorkspaceFolderVerification.js';
import { FileOperation, FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { paradisBlockTerminalInput } from './paradisTerminalInputGate.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { paradisSharedPanelEnabledAtStartup } from '../../terminalSharedPanel/common/paradisTerminalSharedPanel.js';
import { IParadisWorkspaceSwitchTransaction, PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY, ParadisWorkspaceSwitchPhase, paradisParseWorkspaceSwitchTransactions, paradisSerializeWorkspaceSwitchTransactions, paradisWorkspaceSwitchRecoveryEndpoint } from '../common/paradisWorkspaceSwitchTransaction.js';

interface ISerializedRepository {
	readonly id: string;
	readonly name: string;
	readonly uri: string;
	readonly color?: string;
}

interface ISerializedWorkingSetEntry {
	/** 状態キー (リポジトリID or worktree キー)。歴史的経緯でフィールド名は repositoryId */
	readonly repositoryId: string;
	readonly workingSet: IEditorWorkingSet;
	/**
	 * この working set を保存した時点で開いていたターミナルエディタの数。
	 *
	 * 復元時に孤児 PTY の索引を引く必要があるかの判定にだけ使う。**古いデータには無い**ので、
	 * 欠けている場合は「いるかもしれない」として索引を引く側（従来どおり）に倒すこと。
	 */
	readonly terminalEditors?: number;
	/** Exact terminal identities serialized in this Working Set, used to scope synchronous revive. */
	readonly terminalNonces?: readonly string[];
	/** そのうち、離れている間にプロセスが終わった端末（`terminalNonces` の部分集合）。 */
	readonly endedTerminalNonces?: readonly string[];
}

interface ISerializedActiveEntry {
	readonly stateKey: string;
	readonly uri: string;
}

/**
 * Applies a same-folder state-key correction and emits a stable scope switch only when the
 * effective key changed. Extracted so the URI fast path cannot silently skip scope consumers.
 */
export async function paradisApplySameUriScopeCorrection(
	previousStateKey: string | undefined,
	nextStateKey: string,
	setActiveEntry: () => void,
	onDidSwitchScope: (stateKey: string) => void,
	markManagedWorkspaceWindow: () => void,
	beforeEmit: () => Promise<void> = async () => { },
): Promise<void> {
	// The fast path returns before folder mutation, so it must establish the same durable
	// managed-window identity explicitly rather than relying on updateFolders side effects.
	markManagedWorkspaceWindow();
	setActiveEntry();
	await beforeEmit();
	if (previousStateKey !== nextStateKey) {
		onDidSwitchScope(nextStateKey);
	}
}

/** Runs every phase even when an earlier phase fails. */
export async function paradisRunBestEffortPhases(
	steps: readonly (() => void | Promise<void>)[],
	onError: (error: unknown) => void,
): Promise<void> {
	for (const step of steps) {
		try {
			await step();
		} catch (error) {
			onError(error);
		}
	}
}

/**
 * Commits data-bearing editor retirement before any irreversible window/UI cleanup.
 * Once editor retirement succeeds, cleanup is failureless from the caller's point of
 * view: every phase runs and a transient UI failure cannot turn a committed discard
 * into a misleading rollback.
 */
export async function paradisCommitPreparedScopeRetirement(
	retireEditors: () => Promise<boolean>,
	finalize: readonly (() => void | Promise<void>)[],
	onError: (error: unknown) => void,
): Promise<boolean> {
	if (!await retireEditors()) {
		return false;
	}
	await paradisRunBestEffortPhases(finalize, onError);
	return true;
}

/**
 * A prepared retirement can have detached editors from the main part. If the
 * repository removal switched to a fallback first, restore that source scope
 * before cancelling; otherwise those editors would leak into the fallback.
 * On rollback failure the prepared retention intentionally stays alive.
 */
export async function paradisCancelRetirementAfterScopeRollback(
	retirementSourceStateKey: string | undefined,
	currentStateKey: string | undefined,
	switchBack: (stateKey: string) => Promise<void>,
	cancelRetirement: () => Promise<void>,
	onError: (error: unknown) => void,
): Promise<boolean> {
	if (retirementSourceStateKey !== undefined && currentStateKey !== retirementSourceStateKey) {
		try {
			await switchBack(retirementSourceStateKey);
		} catch (error) {
			onError(error);
			return false;
		}
	}
	try {
		await cancelRetirement();
		return true;
	} catch (error) {
		onError(error);
		return false;
	}
}

/**
 * IParadisWorkspaceSwitchService の実装。
 *
 * リポジトリ登録リストは WORKSPACE スコープの storage に永続化する。workspace id は
 * .code-workspace の configPath のみから決まり folders 非依存 (workspaces.ts の
 * "IDENTIFIERS HAVE TO REMAIN STABLE" 参照) なので、folders を何度入れ替えても
 * 同じリストが読める。切り替えは updateFolders による folders の全入れ替えで行い、
 * Explorer / Git / tasks / debug は upstream の onDidChangeWorkspaceFolders 追従に任せる。
 */
/** `.code-workspace` の folders が遅れているかもしれない印（`noteWorkspaceFileBehind`）。 */
interface IParadisWorkspaceFileBehind {
	/**
	 * 印を書いたウィンドウ。起動のたびに振り直されるので、生きている別のウィンドウの印を消さない・使わない
	 * ためだけに使う（`renewedAt` と組で）。
	 */
	readonly ownerWindowId: number;
	/** folders を進める先。 */
	readonly stateKey: string;
	readonly uri: string;
	/** 書いたウィンドウが最後に書き直した時刻。生きている間は `WORKSPACE_FILE_BEHIND_RENEW_MS` ごとに進む。 */
	readonly renewedAt: number;
}

export class ParadisWorkspaceSwitchService extends Disposable implements IParadisWorkspaceSwitchService {

	declare readonly _serviceBrand: undefined;

	private static readonly WORKING_SETS_STORAGE_KEY = 'paradis.workspaceSwitch.workingSets';
	private static readonly RETIREMENT_JOURNAL_STORAGE_KEY = 'paradis.workspaceSwitch.scopeRetirementJournal';

	/**
	 * 進行表示を出すまでの待ち。ローカルの切り替えはこれより速く終わることが多く、
	 * 即座に出すと「一瞬光って消える」だけの雑音になる。遅い切り替え (SSH 越しなど)
	 * だけを掬うための下限。
	 */
	private static readonly SWITCH_PROGRESS_DELAY_MS = 300;

	/**
	 * 切り替え先フォルダの先行 stat を待つ上限。
	 *
	 * この待ちは**諦めても何も壊れない**。`verifyTargetFolder` は例外を握り潰して必ず解決し、
	 * 結果は「upstream の stat を1回省ける」という最適化にしか使われないので、間に合わなければ
	 * upstream が従来どおり自分で stat するだけ。SSH 越しで stat が固まったときに、切り替え全体が
	 * そこで止まるのを防ぐ。
	 */
	private static readonly FOLDER_VERIFY_TIMEOUT_MS = 1500;

	/**
	 * 切り替えの直前に作られたエディタターミナルの PTY 起動（と、別のスペースへ開いている途中なら
	 * 開き終わるの）を待つ上限。これを過ぎても PTY ID が無い端末は park できず、working set の
	 * 適用で閉じられる。
	 */
	private static readonly LATE_TERMINAL_PTY_ID_TIMEOUT_MS = 1500;
	/** 止めずに出した端末の判定の記録を、端末ごとに覚えておく上限 (同じ判定を繰り返し出さないため)。 */
	private static readonly MAX_REVEAL_ALLOWED_LOG_ENTRIES = 256;

	/**
	 * 切り替えが終わらないとユーザーに知らせるまでの待ち。**ロールバックはしない** (下記参照)。
	 */
	private static readonly SWITCH_WATCHDOG_MS = 20_000;

	/**
	 * Sequencer のスロットを諦めるまでの待ち。
	 *
	 * 1回の切り替えが解決も棄却もしないまま止まると、`Sequencer` は次の要求を永久に流さない。
	 * つまり**以後そのウィンドウでは二度とスペースを切り替えられない**。そこでスロットだけを
	 * 時間で解放する。**ロールバックは走らせないこと**: 止まっている側の `updateFolders` は
	 * キャンセル不能で後から完了しうるので、ここで戻しにいくと folders が不定になる。
	 *
	 * **解放するのはスロットだけで、呼び出し側へ返す promise は本体の完了を待たせること**
	 * (`switchToTarget` の末尾)。ここで呼び出し側まで解決させると、「解決＝成立」を前提にした
	 * 内部呼び出しが未成立のまま先へ進む。
	 */
	private static readonly SWITCH_SLOT_TIMEOUT_MS = 60_000;
	private static readonly SHUTDOWN_JOIN_TIMEOUT_MS = 5_000;
	/**
	 * `.code-workspace` の folders が遅れているかもしれない印（後ろの書き込みが終わる前に閉じた・失敗した）。
	 * キーはこれ + window id。`noteWorkspaceFileBehind` / `rollWorkspaceFileForward`。
	 */
	private static readonly WORKSPACE_FILE_BEHIND_STORAGE_PREFIX = 'paradis.workspaceSwitch.workspaceFileBehind.';
	/** 生きているウィンドウが自分の印を書き直す間隔と、書き直されなくなって古いとみなすまで。 */
	private static readonly WORKSPACE_FILE_BEHIND_RENEW_MS = 10_000;
	private static readonly WORKSPACE_FILE_BEHIND_STALE_MS = 30_000;
	/** 古くなった頃にもう一度見るときの余裕。 */
	private static readonly WORKSPACE_FILE_BEHIND_RETRY_MARGIN_MS = 1_000;
	private static readonly SWITCH_OWNER_LEASE_REFRESH_MS = 3_000;
	private static readonly SWITCH_OWNER_LEASE_STALE_MS = 10_000;
	private static readonly SWITCH_OWNER_LEASE_STORAGE_PREFIX = 'paradis.workspaceSwitch.ownerLease.';

	private readonly _onDidChangeRepositories = this._register(new Emitter<void>());
	readonly onDidChangeRepositories = this._onDidChangeRepositories.event;

	private readonly _onDidRetireScope = this._register(new Emitter<string>());
	readonly onDidRetireScope = this._onDidRetireScope.event;
	/**
	 * このウィンドウで削除を終えたスペース。持ち主がここに入っている端末は「持ち主のスペースが
	 * 無い」扱いにする (`isKnownScopeKey`)。同じキーのスペースへ切り替えたら外す (worktree を
	 * 同じ場所に作り直した等)。
	 */
	private readonly _retiredScopeKeys = new Set<string>();
	/** 止めずに出した端末ごとの、最後に記録した判定の行 (`logRevealAllowed`)。 */
	private readonly _lastRevealAllowedLog = new Map<number, string>();

	private readonly _onWillSwitchScope = this._register(new Emitter<string | undefined>());
	readonly onWillSwitchScope = this._onWillSwitchScope.event;

	private readonly _onDidSwitchScope = this._register(new Emitter<string>());
	readonly onDidSwitchScope = this._onDidSwitchScope.event;

	private readonly _onDidChangeSwitchState = this._register(new Emitter<void>());
	readonly onDidChangeSwitchState = this._onDidChangeSwitchState.event;
	private readonly _switchCompletionParticipants = new Set<(stateKey: string) => void | Promise<void>>();

	private readonly _repositories: IParadisWorkspaceRepository[];
	private readonly retirementJournal: ParadisScopeRetirementJournal;
	private recoveredRepositoriesChanged = false;

	/**
	 * リポジトリID → エディタ working set ハンドル。working set の実体 (グループレイアウト +
	 * シリアライズされたエディタ入力) は EditorParts が WORKSPACE スコープ storage に永続化する
	 * ('editor.workingSets')。ここではリポジトリとの対応だけを自前キーで永続化する。
	 */
	private readonly _workingSets = new Map<string, IEditorWorkingSet>();
	/**
	 * working set を保存した時点のターミナルエディタ数。キーが無い＝不明で、索引を引く側に倒す。
	 * `_workingSets` と生死を揃えるため、保存・削除は必ず同じ場所で行うこと。
	 */
	private readonly _workingSetTerminals = new Map<string, number>();
	/**
	 * 直前にこの手でパークした端末の nonce（スコープごと）。**永続化しない**。
	 * 復元時に「その顔ぶれがそのまま台帳に残っているか」を名指しで確かめるために使う。
	 * 再起動後は空＝孤児索引を必ず引く側へ倒れる（世代跨ぎの復元は索引が唯一の防波堤）。
	 */
	private readonly _workingSetTerminalNonces = new Map<string, ReadonlySet<string>>();
	/**
	 * 切り替えの間だけ外して握っている、どのスペースにも属さないターミナルのタブ（Bot の会話のペイン。
	 * paradisSpaceFreeTerminals.ts）。切り替えが済む（巻き戻しを含む）と、着いたスペースの画面へ開き直す。
	 */
	private readonly _carriedSpaceFreeEditors: { readonly editor: EditorInput; readonly sideGroupId: number | undefined; readonly side: GroupDirection | undefined; readonly index: number; readonly active: boolean; readonly activeGroup: boolean; readonly pinned: boolean }[] = [];
	private readonly _carriedSpaceFreeRetentions = new Map<EditorInput, IDisposable>();
	/** 開き直せなかった、どのスペースにも属さないタブの握り（放すと Bot のペインが終わる）。 */
	private readonly _strandedSpaceFreeRetentions = new Map<EditorInput, IDisposable>();
	/** Persisted identities of the terminal editor inputs that belong to each Working Set. */
	private readonly _workingSetRestoreNonces = new Map<string, ReadonlySet<string>>();
	/**
	 * working set に載ったまま、離れている間にプロセスが終わった端末の nonce（スコープごと）。永続化する。
	 *
	 * working set の中身（直列化されたエディタ入力）は upstream の持ち物で、ここからは1つだけ消せない。
	 * 代わりに「この入力はもう終わっている」と控え、戻ったときの解決役が空のシェルにせず閉じる
	 * （`paradisTerminalEditorRevive.ts`）。次にそのスペースを離れて保存し直せば、入力ごと消える。
	 * `_workingSets` と生死を揃えること。
	 */
	private readonly _workingSetEndedNonces = new Map<string, ReadonlySet<string>>();

	/** 切り替え処理の直列化 (連打時に退避と復元が交錯して状態が壊れるのを防ぐ) */
	private readonly _switchSequencer = new Sequencer();

	/**
	 * `coalesce` 付きの切り替え要求の世代。要求ごとに進み、実行開始時に自分の世代が最新でなければ
	 * その回を飛ばす（連打された中間スペースを経由しないため）。詳細は `switchToTarget`。
	 */
	private _coalesceGeneration = 0;
	/**
	 * このウィンドウで最後にファイルやフォルダを消した時刻（接続先と手元）。遅い切り替えのログに
	 * 「何秒前に消したか」を出すため。接続先の大きなフォルダの削除は、`delete` が返った後も
	 * 接続先のサーバーの中で消し続け、その間の切り替えのファイル操作を待たせる。
	 */
	private readonly _lastDeleteAt: Record<ParadisFileIoSide, number | undefined> = { remote: undefined, local: undefined };

	private _switching = false;
	private readonly _activeSwitchBodies = new Set<Promise<void>>();
	private readonly _shutdownOperations = new Set<Promise<void>>();
	private _switchRecovery: Promise<void> | undefined;
	/** `_switchRecovery` が予約から走った「folders を進めるだけ」の回か（`retryRollWorkspaceFileForward`）。 */
	private _switchRecoveryRollForwardOnly = false;
	private _shuttingDown = false;
	private readonly _liveSwitchTransactionIds = new Set<string>();
	/** `.code-workspace` の後ろの書き込みの終わりを待っている間の Promise。待つのは同時に 1 本だけ。 */
	private _workspaceFileFlushWatch: Promise<void> | undefined;
	/** 最後に送った後ろの書き込みの結果（失敗したまま残っている結果を何度も送らない・知らせない）。 */
	private _recordedWorkspaceFileFlush: IParadisWorkspaceFileFlush | undefined;
	/** 後ろの書き込みが書けない状態か（失敗の通知を 1 回だけにする）。 */
	private _workspaceFileWriteFailing = false;
	/** 起動時に folders を進められなかったことを知らせたか。 */
	private _rollForwardFailureNotified = false;
	/** このウィンドウの印（`noteWorkspaceFileBehind`）と、書き直しのタイマー。 */
	private _ownWorkspaceFileBehind: IParadisWorkspaceFileBehind | undefined;
	private _workspaceFileBehindRenewal: number | undefined;
	/** 別のウィンドウの印として飛ばした印を、古くなった頃にもう一度見る予約。 */
	private readonly _rollForwardRetry = this._register(new MutableDisposable());
	/** 印が古いとみなすまで（テストが短くする）。 */
	private workspaceFileBehindStaleMs = ParadisWorkspaceSwitchService.WORKSPACE_FILE_BEHIND_STALE_MS;
	private readonly _ownerWindowId = mainWindow.vscodeWindowId;
	private _switchOwnerLeaseTimer: number | undefined;
	get isSwitching(): boolean {
		return this._switching;
	}

	/**
	 * 進行中の切り替えの**行き先**の状態キー。`activeStateKey` (= 実際に folders が指している
	 * スペース) とは別物で、切り替えを始めた瞬間から完了通知を配り終えるまでの間だけ入る。
	 *
	 * `_switching` より**広い区間**を覆うのが要点。`_switching` は finally の先頭で false に
	 * 戻るが、パネル端末の park/unpark はその後の完了通知の中で走るため、`_switching` が
	 * false でも可視状態はまだ混ざっている。一覧のチェックはこちらを優先して見せることで、
	 * 「まだ前のスペースにチェックが付いているのに操作できてしまう」誤認を防ぐ。
	 */
	private _pendingSwitchKey: string | undefined;
	get pendingSwitchTargetKey(): string | undefined {
		return this._pendingSwitchKey;
	}

	/**
	 * 進行中の切り替えの行き先を差し替える。切り替えの開始時と終了時に必ず1回ずつ通り、
	 * 実際に変わったときだけ通知する (同じ値での再描画要求を配らない)。
	 */
	private setPendingSwitchKey(stateKey: string | undefined): void {
		if (this._pendingSwitchKey === stateKey) {
			return;
		}
		this._pendingSwitchKey = stateKey;
		this._onDidChangeSwitchState.fire();
	}

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ITerminalEditorService private readonly terminalEditorService: ITerminalEditorService,
		@IFileService private readonly fileService: IFileService,
		@IParadisEditorScopeService private readonly editorScopeService: IParadisEditorScopeService,
		@IParadisAuxiliaryWindowScopeService private readonly auxiliaryWindowScopeService: IParadisAuxiliaryWindowScopeService,
		@ILogService private readonly logService: ILogService,
		// スペース一覧を「今つながっている先のもの」だけに絞るために使う
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		// 切り替え中の進行表示。**省略可能な引数にはできない** (`registerSingleton` が要求する
		// `BrandedService[]` に `undefined` が混ざらないため)。DI を通さず手組みで new する
		// テストハーネスは素通しのスタブを渡すこと。
		@IProgressService private readonly progressService: IProgressService,
		// 切り替えが終わらないときの警告。進行表示 (`IProgressService`) と同じ理由で省略可能に
		// できないので、手組みのテストハーネスはスタブを渡すこと。
		@INotificationService private readonly notificationService: INotificationService,
		@ILifecycleService lifecycleService: ILifecycleService,
		// 下部パネルを共通ターミナルにしている間は、パネルの開閉をスペースごとに切り替えない。
		@IConfigurationService private readonly configurationService: IConfigurationService,
		// 切り替えの巻き戻しで、保存に失敗したワークスペースのファイルのモデルを直すために使う
		// (`paradisRecoverWorkspaceFileAfterFailedSave`)。
		@ITextFileService private readonly textFileService: ITextFileService,
		// folders の確認と、ワークスペースのファイルの folders の比較に使う (表記の揺れで食い違わないよう)。
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		this._sharedTerminalPanel = paradisSharedPanelEnabledAtStartup(configurationService);
		this._register(fileService.onDidRunOperation(event => {
			if (event.isOperation(FileOperation.DELETE)) {
				this._lastDeleteAt[event.resource.scheme === Schemas.vscodeRemote ? 'remote' : 'local'] = Date.now();
			}
		}));
		this._register(toDisposable(() => {
			for (const retention of [...this._carriedSpaceFreeRetentions.values(), ...this._strandedSpaceFreeRetentions.values()]) {
				retention.dispose();
			}
			this._carriedSpaceFreeRetentions.clear();
			this._strandedSpaceFreeRetentions.clear();
		}));
		this._register(toDisposable(() => {
			if (this._switchOwnerLeaseTimer !== undefined) {
				mainWindow.clearInterval(this._switchOwnerLeaseTimer);
				this._switchOwnerLeaseTimer = undefined;
			}
			if (this._workspaceFileBehindRenewal !== undefined) {
				mainWindow.clearInterval(this._workspaceFileBehindRenewal);
				this._workspaceFileBehindRenewal = undefined;
			}
		}));

		this._repositories = this.loadRepositories();
		this.loadWorkingSets();
		this._register(paradisRegisterParkedTerminalEditorEndedListener((nonce, stateKey) => this.noteWorkingSetTerminalEnded(nonce, stateKey)));
		this._activeEntry = this.loadActiveEntry();
		const loadedRetirementJournal = ParadisScopeRetirementJournal.load(
			this.storageService.get(ParadisWorkspaceSwitchService.RETIREMENT_JOURNAL_STORAGE_KEY, StorageScope.WORKSPACE)
		);
		this.retirementJournal = loadedRetirementJournal.journal;
		if (loadedRetirementJournal.state === ParadisScopeRetirementJournalLoadState.Corrupt) {
			this.logService.error('[ParadisWorkspaceSwitch] Scope retirement journal is corrupt; leaving registered scope state untouched');
		} else {
			try {
				this.recoverCommittedScopeRetirementCore();
			} catch (error) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to finalize committed scope retirement during startup', error);
			}
		}

		// リロード後も relauncher 側の再起動抑止を効かせる。登録済みリポジトリが
		// 読めた時点でこのウィンドウは Para Code 管理下のワークスペースと判断できる
		// (登録は switchRepository と同様マルチルート状態でのみ許可しているため)。
		if (this._repositories.length > 0 && this.contextService.getWorkbenchState() === WorkbenchState.WORKSPACE) {
			markParadisManagedWorkspaceWindow();
		}
		this.auxiliaryWindowScopeService.setMainScope(this.activeStateKey, this.isManagedWorkspaceWindow, false);
		this._register(lifecycleService.onWillShutdown(event => {
			this._shuttingDown = true;
			const activeOperations = [...this._shutdownOperations];
			if (activeOperations.length > 0) {
				// 所要時間を測る（W2-26）。上限は元からある SHUTDOWN_JOIN_TIMEOUT_MS。
				const boundedJoin = paradisTimeBoundedTeardownStep(
					'workspace-switch.finish-switch',
					Promise.all(activeOperations.map(operation => operation.catch(() => undefined))).then(() => undefined),
					ParadisWorkspaceSwitchService.SHUTDOWN_JOIN_TIMEOUT_MS,
					{ log: this.logService },
				).then(() => undefined);
				event.join(boundedJoin, {
					id: 'paradis.workspaceSwitch.complete',
					label: localize('paradis.workspaceSwitch.shutdownJoin', "Finishing space switch"),
				});
			}
		}));

		// 自分の枠を共有領域へ出しておく。保存はスペースを足し引きしたときにしか走らないので、
		// 開いただけで何も触らなかったウィンドウは相手側から「存在しない」ままになり、
		// 行き来しようとしても一覧に出てこない。
		if (this.isManagedWorkspaceWindow) {
			this.saveRepositories();
		}

		// 生きたエディタの預け先を持ち主で決めるための口と、別のスペースの端末を今のスペースへ
		// 出させない口。どちらも所属の答えは `availableOwnerScope` の1つだけを使う。
		this._register(this.onDidRetireScope(stateKey => this._retiredScopeKeys.add(stateKey)));
		this._register(this.editorScopeService.registerLiveEditorOwnerResolver(editor => this.liveEditorOwner(editor)));
		this._register(paradisRegisterTerminalEditorRevealGuard({
			shouldHoldBack: instance => this.shouldHoldBackTerminalEditorReveal(instance),
			replacementFor: heldBack => this.terminalEditorToActivateInstead(heldBack),
		}));
	}

	/**
	 * 生きたエディタ (子プロセスが動いているエディタのターミナル) の持ち主のスペース。
	 * ターミナル以外・所属不明・持ち主のスペースが既に無いときは undefined (預け先は今までどおり)。
	 */
	private liveEditorOwner(editor: EditorInput): string | undefined {
		const instance = this.terminalInstanceForEditor(editor);
		return instance === undefined ? undefined : this.availableOwnerScope(instance);
	}

	/**
	 * 端末の持ち主のスペースのうち、預けたり park したりしてよいもの。今もある (`isKnownScopeKey`) うえ、
	 * 削除の途中でない (`IParadisEditorScopeService.isRetiringScope`) こと。どれかを満たさなければ undefined
	 * (持ち主が分からない端末と同じく、今までどおりに扱う)。預け先・park 先・前に出してよいかの判定は
	 * すべてこの 1 つを使う。
	 */
	private availableOwnerScope(instance: ITerminalInstance): string | undefined {
		const owner = paradisTerminalEditorOwnerScope(instance);
		return owner !== undefined && this.isKnownScopeKey(owner) && !this.editorScopeService.isRetiringScope(owner) ? owner : undefined;
	}

	/** エディタのターミナルの入力から、その端末を引く。 */
	private terminalInstanceForEditor(editor: EditorInput): ITerminalInstance | undefined {
		if (editor.typeId !== TerminalEditorInput.ID) {
			return undefined;
		}
		if (editor instanceof TerminalEditorInput) {
			const instance = editor.terminalInstance;
			return instance === undefined || instance.isDisposed ? undefined : instance;
		}
		// 預けて画面から外した入力の端末も `terminalEditorService.instances` に残る (retain 中は
		// 一覧から外さない PARA-PATCH)。入力と端末は同じ resource を持つ。
		const resource = editor.resource?.toString();
		return resource === undefined ? undefined : this.terminalEditorService.instances.find(instance => !instance.isDisposed && instance.resource.toString() === resource);
	}

	/**
	 * 今もあるスペースのキーか。リポジトリは登録済みのもの、worktree は一覧にあって消えていない
	 * (missing でない) もの。このウィンドウで削除を終えたスペースは外れる。Para Code の外で消した
	 * worktree は切り替えでも行けない (`doSwitchToStateKey`) ので、その預け先へ入れると二度と届かない。
	 */
	private isKnownScopeKey(stateKey: string): boolean {
		if (this._retiredScopeKeys.has(stateKey)) {
			return false;
		}
		if (stateKey.startsWith('worktree:')) {
			return paradisIsPresentWorktreeKey(stateKey);
		}
		return this._repositories.some(repository => repository.id === stateKey);
	}

	/**
	 * 別のスペースが持つエディタのターミナルを、今見せているスペースのエディタへ出そうとしているか。
	 * 切り替えの最中は行き先を「今見せているスペース」とみなす (切り替え元の端末を行き先へ持ち込まない)。
	 * 所属不明・持ち主のスペースが既に無い端末は止めない (今までどおり出す)。
	 */
	private shouldHoldBackTerminalEditorReveal(instance: ITerminalInstance): boolean {
		// スペースを切り替えない (管理外の) ウィンドウでは止めない。
		if (!this.isManagedWorkspaceWindow) {
			return false;
		}
		const displayed = this.displayedStateKey();
		if (displayed === undefined) {
			return false;
		}
		const owner = this.availableOwnerScope(instance);
		if (owner === displayed) {
			return false;
		}
		if (owner === undefined) {
			// 持ち主が分からない (または持ち主のスペースがもう無い) 端末は今までどおり出す。今のスペースへ
			// 紛れ込む入口になりうるので、どちらだったかを残す。どのスペースにも属さない端末 (Bot) は記録しない。
			if (paradisIsTerminalSpaceFree(instance.instanceId)) {
				return false;
			}
			const rawOwner = paradisTerminalEditorOwnerScope(instance);
			this.logRevealAllowed(instance, displayed, rawOwner, rawOwner === undefined ? 'owner-unknown' : 'owner-unavailable');
			return false;
		}
		// 既にどこかのグループ (スペースに固定した補助ウィンドウを含む) で開いている端末は、前に出すだけで
		// 今のスペースへ新しく持ち込むわけではないので止めない。
		if (this.isTerminalEditorOpenInAnyGroup(instance)) {
			this.logRevealAllowed(instance, displayed, owner, 'already-open');
			return false;
		}
		this.logService.warn(`[ParadisWorkspaceSwitch] Did not open terminal ${instance.instanceId} in this space because it belongs to another space; switch to that space to see it`);
		return true;
	}

	/**
	 * 止めずに出した、持ち主が今のスペースでない端末の判定を記録する。フォーカスのたびに呼ばれるので、
	 * 同じ端末で同じ判定が続く間は 1 回だけ出す。
	 */
	private logRevealAllowed(instance: ITerminalInstance, displayed: string, owner: string | undefined, reason: ParadisRevealAllowedReason): void {
		const line = paradisRevealAllowedLogLine(instance.shellIntegrationNonce, displayed, owner, reason);
		if (this._lastRevealAllowedLog.get(instance.instanceId) === line) {
			return;
		}
		if (this._lastRevealAllowedLog.size >= ParadisWorkspaceSwitchService.MAX_REVEAL_ALLOWED_LOG_ENTRIES) {
			this._lastRevealAllowedLog.clear();
		}
		this._lastRevealAllowedLog.set(instance.instanceId, line);
		this.logService.info(line);
	}

	/**
	 * 今見せているスペース。切り替えの最中は行き先。ただし切り替えに失敗して元のスペースへ戻った後の
	 * 完了処理の間 (`_switching` は下りたが行き先の印がまだ残っている) は、実際に戻った元のスペース。
	 */
	private displayedStateKey(): string | undefined {
		const pending = this._pendingSwitchKey;
		if (pending !== undefined && !this._switching && this.activeStateKey !== pending) {
			return this.activeStateKey;
		}
		return pending ?? this.activeStateKey;
	}

	/** 今のアクティブなグループで開いているエディタの端末のうち、最後に使っていたもの。 */
	private terminalEditorToActivateInstead(heldBack: ITerminalInstance): ITerminalInstance | undefined {
		for (const editor of this.editorGroupsService.activeGroup.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE)) {
			const instance = this.terminalInstanceForEditor(editor);
			if (instance !== undefined && instance !== heldBack) {
				return instance;
			}
		}
		return undefined;
	}

	private isTerminalEditorOpenInAnyGroup(instance: ITerminalInstance): boolean {
		let input: EditorInput | undefined;
		try {
			input = this.terminalEditorService.getInputFromResource(instance.resource);
		} catch {
			return false;
		}
		return input !== undefined && this.editorGroupsService.groups.some(group => group.contains(input, { strictEquals: true }));
	}

	get repositories(): readonly IParadisWorkspaceRepository[] {
		return this._repositories;
	}

	get isManagedWorkspaceWindow(): boolean {
		return isParadisManagedWorkspaceWindow();
	}

	get pendingCommittedRetirementStateKeys(): readonly string[] {
		return this.retirementJournal.pendingStateKeys;
	}

	registerSwitchCompletionParticipant(participant: (stateKey: string) => void | Promise<void>): IDisposable {
		this._switchCompletionParticipants.add(participant);
		return toDisposable(() => this._switchCompletionParticipants.delete(participant));
	}

	/** 直近の切り替えで記録したアクティブエントリ (folders が一致する間だけ有効) */
	private _activeEntry: ISerializedActiveEntry | undefined;

	get activeStateKey(): string | undefined {
		const folders = this.contextService.getWorkspace().folders;
		if (folders.length !== 1) {
			return undefined;
		}

		// 切り替えサービス経由で記録したエントリが現在の folders と一致していればそれを使う
		// (worktree は登録リストに居ないため folders からは導出できない)
		if (this._activeEntry && isEqual(URI.parse(this._activeEntry.uri), folders[0].uri)) {
			return this._activeEntry.stateKey;
		}

		return this._repositories.find(repository => isEqual(repository.uri, folders[0].uri))?.id;
	}

	get activeRepository(): IParadisWorkspaceRepository | undefined {
		const stateKey = this.activeStateKey;
		return stateKey !== undefined ? this._repositories.find(repository => repository.id === stateKey) : undefined;
	}

	async addRepository(uri: URI, name?: string): Promise<IParadisWorkspaceRepository> {
		this.ensureMultiRootWorkspace();

		const existing = this._repositories.find(repository => isEqual(repository.uri, uri));
		if (existing) {
			return existing;
		}

		// 切り替え先が未信頼だと Restricted Mode 化して拡張機能が制限されるため、
		// 登録時点で信頼済みにしておく (ユーザー自身が明示的に追加したリポジトリリストなので妥当)。
		await this.trustUris(uri);

		const repository: IParadisWorkspaceRepository = {
			id: generateUuid(),
			name: name ?? basename(uri),
			uri
		};
		this._repositories.push(repository);
		this.saveRepositories();
		this._onDidChangeRepositories.fire();

		return repository;
	}

	async removeRepository(id: string, descendantStateKeys: readonly string[] = []): Promise<void> {
		const index = this._repositories.findIndex(repository => repository.id === id);
		if (index === -1) {
			return;
		}
		const retirementSourceStateKey = this.activeStateKey;
		const retirementStateKeys = [...new Set([id, ...descendantStateKeys])];
		const preparedStateKeys: string[] = [];
		const cancelPrepared = () => paradisRunBestEffortPhases(
			preparedStateKeys.map(stateKey => () => this.cancelScopeRetirement(stateKey)),
			error => this.logService.error('[ParadisWorkspaceSwitch] Failed to cancel prepared scope retirement', error)
		);
		const cancelPreparedAfterScopeRollback = () => paradisCancelRetirementAfterScopeRollback(
			retirementSourceStateKey,
			this.activeStateKey,
			// 取り消しのための戻りは、消しかけの worktree でも戻す（台帳の取り消しを必ず走らせる）
			stateKey => this.doSwitchToStateKey(stateKey, undefined, false),
			cancelPrepared,
			error => this.logService.error('[ParadisWorkspaceSwitch] Failed to restore source scope before cancelling retirement', error)
		);
		try {
			for (const stateKey of retirementStateKeys) {
				if (!await this.prepareScopeRetirement(stateKey)) {
					await cancelPrepared();
					return;
				}
				preparedStateKeys.push(stateKey);
			}
		} catch (error) {
			await cancelPrepared();
			this.logService.error('[ParadisWorkspaceSwitch] Failed to prepare scope retirement transaction', error);
			return;
		}

		const removesActiveScope = this.activeStateKey !== undefined && retirementStateKeys.includes(this.activeStateKey);
		const fallbackRepository = removesActiveScope ? this._repositories.find(repository => repository.id !== id) : undefined;
		if (fallbackRepository) {
			try {
				await this.switchRepository(fallbackRepository.id);
			} catch (error) {
				await cancelPreparedAfterScopeRollback();
				throw error;
			}
		}

		if (!await this.discardScopeStates(preparedStateKeys, false, id)) {
			await cancelPreparedAfterScopeRollback();
			return;
		}
		const currentIndex = this._repositories.findIndex(repository => repository.id === id);
		if (currentIndex !== -1) {
			this._repositories.splice(currentIndex, 1);
			this.saveRepositories();
		}
		if (removesActiveScope && !fallbackRepository) {
			this.clearActiveEntry();
			await this.editorScopeService.leaveManagedWorkspace();
			this.auxiliaryWindowScopeService.setMainScope(undefined, false, false);
		}
		this._onDidChangeRepositories.fire();
		this.completeRepositoryRetirement(id);
	}

	async hasScopeRetirementData(stateKey: string): Promise<boolean> {
		// 保存した working set（そのスペースを離れたときに開いていたエディタのタブ）も数える。エディタ側は
		// このウィンドウで切り替えたものしか覚えていないので、再起動の後に開いていないスペースのタブを見落とす
		return this._workingSets.has(stateKey) || this.editorScopeService.hasRetirementData(stateKey);
	}

	prepareScopeRetirement(stateKey: string): Promise<boolean> {
		return this.editorScopeService.prepareScopeRetirement(stateKey);
	}

	prepareScopeRetirementResult(stateKey: string): Promise<ParadisScopeRetirementPreparation> {
		return this.editorScopeService.prepareScopeRetirementResult(stateKey);
	}

	cancelScopeRetirement(stateKey: string): Promise<void> {
		return this.editorScopeService.cancelScopeRetirement(stateKey);
	}

	async discardScopeState(stateKey: string): Promise<boolean> {
		return this.discardScopeStates([stateKey]);
	}

	private async discardScopeStates(stateKeys: readonly string[], cancelOnFailure = true, repositoryId?: string): Promise<boolean> {
		const uniqueStateKeys = [...new Set(stateKeys)];
		let retirementTransactionId: string | undefined;
		const cancelPrepared = async () => {
			if (!cancelOnFailure) {
				return;
			}
			await paradisRunBestEffortPhases(
				uniqueStateKeys.map(stateKey => () => this.editorScopeService.cancelScopeRetirement(stateKey)),
				error => this.logService.error('[ParadisWorkspaceSwitch] Failed to cancel scope retirement', error)
			);
		};
		try {
			for (const stateKey of uniqueStateKeys) {
				if (!await this.editorScopeService.prepareScopeRetirement(stateKey)) {
					await cancelPrepared();
					return false;
				}
			}
			const finalize = uniqueStateKeys.flatMap(stateKey => [
				async () => {
					const closed = await this.auxiliaryWindowScopeService.closeScopeWindowsForRetirement(stateKey);
					// Even if a native window refuses to close, its deleted scope must no longer
					// own future editors, terminals, or backups.
					this.auxiliaryWindowScopeService.commitScopeRetirement(stateKey);
					if (!closed) {
						throw new Error(`Failed to close auxiliary editor window for retired scope: ${stateKey}`);
					}
				},
				() => this.deleteWorkingSetFor(stateKey),
				() => { this._panelVisibility.delete(stateKey); },
				// この scope の working set に載っていたエディタターミナルは park 台帳に生き続けている。
				// working set を消すと二度と revive されず PTY/xterm が孤児化するため、ここで実体ごと破棄する。
				// パネルグループの retireScope (onDidRetireScope 購読) と対をなすエディタ側の掃除。
				() => paradisRetireParkedTerminalEditorInstances(stateKey),
				() => { this._onDidRetireScope.fire(stateKey); },
			]);
			finalize.push(
				() => {
					if (retirementTransactionId !== undefined) {
						this.retirementJournal.completeEvents(retirementTransactionId);
						this.saveRetirementJournal();
					}
				},
				...uniqueStateKeys.map(stateKey => () => { this.editorScopeService.completeScopeRetirement(stateKey); })
			);
			if (!await paradisCommitPreparedScopeRetirement(
				async () => {
					const retired = await this.editorScopeService.retireScopes(uniqueStateKeys, () => {
						retirementTransactionId = this.stageScopeRetirement(uniqueStateKeys, repositoryId);
					});
					if (!retired && retirementTransactionId !== undefined) {
						this.abortScopeRetirement(retirementTransactionId);
						retirementTransactionId = undefined;
					}
					return retired;
				},
				finalize,
				error => this.logService.error('[ParadisWorkspaceSwitch] Failed to finalize retired scope phase', error)
			)) {
				await cancelPrepared();
				return false;
			}
		} catch (error) {
			await cancelPrepared();
			this.logService.error('[ParadisWorkspaceSwitch] Failed to retire scope transaction', error);
			return false;
		}
		return true;
	}

	acknowledgeScopeRetirement(stateKey: string): void {
		this.retirementJournal.acknowledgeStateKey(stateKey);
		try {
			this.saveRetirementJournal();
		} catch (error) {
			// The persisted entry remains a safe, idempotent retry point. Do not make a
			// successfully removed worktree appear to have failed after its own save.
			this.logService.error('[ParadisWorkspaceSwitch] Failed to persist a scope-retirement acknowledgement', error);
		}
	}

	async replayCommittedScopeRetirements(): Promise<void> {
		this.recoverCommittedScopeRetirementCore();
		await this.auxiliaryWindowScopeService.initializationBarrier;
		for (const transaction of this.retirementJournal.entries.filter(entry => entry.eventsPending)) {
			for (const stateKey of transaction.stateKeys) {
				try {
					await this.auxiliaryWindowScopeService.closeScopeWindowsForRetirement(stateKey);
				} catch (error) {
					this.logService.error('[ParadisWorkspaceSwitch] Failed to close a recovered retired auxiliary window', error);
				}
				this.auxiliaryWindowScopeService.commitScopeRetirement(stateKey);
				paradisRetireParkedTerminalEditorInstances(stateKey);
				this._onDidRetireScope.fire(stateKey);
				this.editorScopeService.completeScopeRetirement(stateKey);
			}
			this.retirementJournal.completeEvents(transaction.id);
			this.saveRetirementJournal();
		}
		if (this.recoveredRepositoriesChanged) {
			this.recoveredRepositoriesChanged = false;
			this._onDidChangeRepositories.fire();
		}
	}

	recoverInterruptedSwitch(): Promise<void> {
		if (this._switchRecovery !== undefined) {
			// 予約から走った「folders を進めるだけ」の回なら、終わってから（失敗しても）改めてジャーナルまで見る。
			const retry = () => this.recoverInterruptedSwitch();
			return this._switchRecoveryRollForwardOnly ? this._switchRecovery.then(retry, retry) : this._switchRecovery;
		}
		// A released sequencer slot can coexist with an older live body. Its journal is not
		// interrupted and must never be replayed underneath it by the next switch request.
		if (this._activeSwitchBodies.size > 0) {
			return Promise.resolve();
		}
		// **他ウィンドウのリースは起動時も尊重する。** 同一ワークスペースを1ウィンドウしか開けない
		// 前提は、この機能自身が WORKSPACE ストレージを複数ウィンドウで共有している事実と矛盾する
		// （active group 台帳・グリッド台帳・このジャーナルはいずれも共有前提で書かれている）。
		// クラッシュした renderer のリースは 3 秒ごとの更新が止まるため
		// `SWITCH_OWNER_LEASE_STALE_MS` (10 秒) で自然に stale になり、そこから復旧できる。
		// それまでの間に見送っても、復旧は次の切り替えでも試みるので取りこぼさない。
		const recovery = this.trackShutdownOperation(this.doRecoverInterruptedSwitch());
		this._switchRecovery = recovery;
		this._switchRecoveryRollForwardOnly = false;
		const clearRecovery = () => {
			if (this._switchRecovery === recovery) {
				this._switchRecovery = undefined;
			}
		};
		void recovery.then(clearRecovery, clearRecovery);
		return recovery;
	}

	/**
	 * 予約（`rollWorkspaceFileForward` の `_rollForwardRetry`）から、folders を進めることだけを試す。
	 * 利用者が何もしていない時刻に走るので、ジャーナルの復旧（working set を当てる）はしない。排他は
	 * `recoverInterruptedSwitch` と同じ（切り替え・復旧が走っていればそちら、またはその次の切り替えの
	 * 頭に任せる）。終了の待ちの最中には folders を書き換え始めない。
	 */
	private retryRollWorkspaceFileForward(): void {
		if (this._shuttingDown || this._switchRecovery !== undefined || this._activeSwitchBodies.size > 0) {
			return;
		}
		const recovery = this.trackShutdownOperation(this.rollWorkspaceFileForward());
		this._switchRecovery = recovery;
		this._switchRecoveryRollForwardOnly = true;
		const clearRecovery = () => {
			if (this._switchRecovery === recovery) {
				this._switchRecovery = undefined;
				this._switchRecoveryRollForwardOnly = false;
			}
		};
		void recovery.then(clearRecovery, error => {
			clearRecovery();
			this.logService.error('[ParadisWorkspaceSwitch] Failed to retry moving the workspace folders forward', error);
		});
	}

	private async doRecoverInterruptedSwitch(): Promise<void> {
		// 先に folders を最後に切り替えたスペースへ進める。途中で落ちた切り替えのジャーナルは、
		// 進めた後の folders で当てる側を決める。
		await this.rollWorkspaceFileForward();
		const transactions = paradisParseWorkspaceSwitchTransactions(
			this.storageService.get(PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY, StorageScope.WORKSPACE),
		);
		if (transactions.length === 0) {
			return;
		}
		const folders = this.contextService.getWorkspace().folders;
		const currentUri = folders.length === 1 ? folders[0].uri : undefined;
		const relevant: { transaction: IParadisWorkspaceSwitchTransaction; endpoint: 'from' | 'to'; fromUri: URI; toUri: URI }[] = [];
		for (const candidate of transactions) {
			try {
				const fromUri = URI.parse(candidate.fromUri);
				const toUri = URI.parse(candidate.toUri);
				if (currentUri !== undefined && isEqual(currentUri, fromUri)) {
					relevant.push({ transaction: candidate, endpoint: 'from', fromUri, toUri });
				} else if (currentUri !== undefined && isEqual(currentUri, toUri)) {
					relevant.push({ transaction: candidate, endpoint: 'to', fromUri, toUri });
				}
			} catch (error) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to parse an interrupted switch transaction', error);
			}
		}
		if (relevant.length === 0) {
			return;
		}
		const structurallyValid = relevant.filter(candidate => this.isValidStateKeyUri(candidate.transaction.fromStateKey, candidate.fromUri)
			&& this.isValidStateKeyUri(candidate.transaction.toStateKey, candidate.toUri));
		if (structurallyValid.some(candidate => !this.canClaimSwitchTransaction(candidate.transaction))) {
			// Do not replay an older journal underneath a live owner of the same current endpoint.
			return;
		}
		// **他ウィンドウが書いたジャーナルは「捨てるだけ」にする。**
		// 復旧は保存済み working set を**現在の状態を退避せずに**適用するので、別ウィンドウの
		// 中断を肩代わりすると、こちらのタブ集合が「そのスペースを最後に離れた時点」へ黙って
		// 巻き戻る。中断復旧はユーザーの状態を守るための機能なので、他人の中断を直すために
		// 自分の状態を捨てるのは目的と逆。リースが stale でも、適用してよいのは自分のものだけ。
		//
		// 再起動直後の window id は振り直されるため、単独ウィンドウのクラッシュ復旧
		// （最も普通の中断）は id が一致して従来どおり効く。
		const ownedByThisWindow = (transaction: IParadisWorkspaceSwitchTransaction): boolean =>
			transaction.ownerWindowId === undefined || transaction.ownerWindowId === this._ownerWindowId;
		const valid = structurallyValid.filter(candidate => ownedByThisWindow(candidate.transaction))
			.sort((left, right) => right.transaction.createdAt - left.transaction.createdAt);
		// 適用しないと決めたもの（構造不正・他ウィンドウ所有）は必ず捨てる。残すと storage 永続
		// なので、起動のたび・切り替えのたびに parse され続けて上限枠を食い潰す。
		const undeliverableTransactionIds = new Set(relevant
			.filter(candidate => !valid.includes(candidate))
			.map(candidate => candidate.transaction.id));
		// A newer `started` entry has not changed the UI and must not hide an older transaction that
		// proves target/source state was already applied.
		const selected = valid.find(candidate => paradisWorkspaceSwitchRecoveryEndpoint(candidate.transaction.phase, candidate.endpoint) !== undefined)
			?? valid[0];
		if (selected === undefined) {
			this.logService.warn('[ParadisWorkspaceSwitch] Discarding interrupted switch transactions this window cannot apply');
			this.clearSwitchTransactions(undeliverableTransactionIds);
			return;
		}
		const supersededTransactionIds = new Set(valid
			.filter(candidate => candidate.transaction.fromStateKey === selected.transaction.fromStateKey
				&& candidate.transaction.toStateKey === selected.transaction.toStateKey
				&& isEqual(candidate.fromUri, selected.fromUri)
				&& isEqual(candidate.toUri, selected.toUri)
				&& (candidate.transaction.createdAt <= selected.transaction.createdAt
					|| paradisWorkspaceSwitchRecoveryEndpoint(candidate.transaction.phase, candidate.endpoint) === undefined))
			.map(candidate => candidate.transaction.id)
			.concat([...undeliverableTransactionIds]));
		const recoveryEndpoint = paradisWorkspaceSwitchRecoveryEndpoint(selected.transaction.phase, selected.endpoint);
		if (recoveryEndpoint === undefined) {
			this.clearSwitchTransactions(supersededTransactionIds);
			return;
		}
		const stateKey = recoveryEndpoint === 'from' ? selected.transaction.fromStateKey : selected.transaction.toStateKey;
		const uri = recoveryEndpoint === 'from' ? selected.fromUri : selected.toUri;

		this._switching = true;
		this.setPendingSwitchKey(stateKey);
		this.editorScopeService.beginSwitch();
		// 途中で落ちても `activeStateKey` は既に切り替わっているので、通知は**必ず**配る。
		// `onDidSwitchScope` を受け皿にしている側（SCM入力の下書き復元、タブ上端のスペース色、
		// park 済みターミナルの復帰など）が古い表示のまま取り残されるのを防ぐ。通常の切り替えは
		// finally に同じ保険を持っているので、復旧側にだけ無いという非対称をなくす。
		let recoveredKey: string | undefined;
		try {
			markParadisManagedWorkspaceWindow();
			this.setActiveEntry(stateKey, uri);
			await this.editorScopeService.commitSwitch(stateKey, uri);
			this.auxiliaryWindowScopeService.setMainScope(stateKey, true, false);
			const restoreContext = await paradisRefreshTerminalReviveIndex(stateKey, { expectedNonces: this._workingSetRestoreNonces.get(stateKey) });
			try {
				await this.applyWorkingSetFor(stateKey);
			} finally {
				restoreContext.dispose();
			}
			await this.editorScopeService.restoreScope(stateKey);
			await this.editorScopeService.restoreBackups();
			// パネルの表示は完了参加者（パネル端末の入れ替え）の後で戻す（`restorePanelVisibilityAfterScope`）。
			recoveredKey = stateKey;
			// Older attempts for the same endpoint pair are superseded by this recovery. Transactions for
			// another pair may belong to another window sharing WORKSPACE storage and are left untouched.
			try {
				this.clearSwitchTransactions(supersededTransactionIds);
			} catch (clearError) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to clear recovered switch transactions', clearError);
			}
		} catch (error) {
			// **失敗した復旧を繰り返さない。** ジャーナルは storage 永続なので、残したままだと
			// 起動のたび・切り替えのたびに同じ場所で落ち続ける（フォルダは復旧では変わらないので
			// 選定条件が自然に解けることもない）。`restoreScope` が失敗した working set を
			// finally で捨てるのと同じ考え方で、再現する死んだ状態はここで手放す。
			this.logService.error('[ParadisWorkspaceSwitch] Discarding an interrupted switch transaction after a failed recovery', error);
			try {
				this.clearSwitchTransactions(supersededTransactionIds);
			} catch (clearError) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to discard a failed switch transaction', clearError);
			}
			throw error;
		} finally {
			this._switching = false;
			this.setPendingSwitchKey(undefined);
			const notifyKey = recoveredKey ?? stateKey;
			try {
				await this.runSwitchCompletionParticipants(notifyKey);
				this._onDidSwitchScope.fire(notifyKey);
			} catch (notifyError) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to notify listeners after an interrupted switch recovery', notifyError);
			} finally {
				this.restorePanelVisibilityAfterScope(recoveredKey);
			}
		}
	}

	private isValidStateKeyUri(stateKey: string, uri: URI): boolean {
		if (!this.belongsToThisHost(uri)) {
			return false;
		}
		const repository = this._repositories.find(candidate => candidate.id === stateKey);
		if (repository !== undefined) {
			return isEqual(repository.uri, uri);
		}
		return stateKey.startsWith('worktree:') && stateKey === paradisWorktreeStateKey(uri);
	}

	private switchOwnerLeaseStorageKey(ownerWindowId: number): string {
		return `${ParadisWorkspaceSwitchService.SWITCH_OWNER_LEASE_STORAGE_PREFIX}${ownerWindowId}`;
	}

	private canClaimSwitchTransaction(transaction: IParadisWorkspaceSwitchTransaction): boolean {
		if (transaction.ownerWindowId === undefined || transaction.ownerWindowId === this._ownerWindowId) {
			return true;
		}
		const renewedAt = this.storageService.getNumber(
			this.switchOwnerLeaseStorageKey(transaction.ownerWindowId),
			StorageScope.WORKSPACE,
		);
		return renewedAt === undefined || Date.now() - renewedAt > ParadisWorkspaceSwitchService.SWITCH_OWNER_LEASE_STALE_MS;
	}

	private renewSwitchOwnerLease(): void {
		try {
			this.storageService.store(
				this.switchOwnerLeaseStorageKey(this._ownerWindowId),
				Date.now(),
				StorageScope.WORKSPACE,
				StorageTarget.MACHINE,
			);
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to renew the switch owner lease', error);
		}
	}

	private trackLiveSwitchTransaction(transaction: IParadisWorkspaceSwitchTransaction): void {
		if (transaction.ownerWindowId !== this._ownerWindowId) {
			return;
		}
		this._liveSwitchTransactionIds.add(transaction.id);
		this.renewSwitchOwnerLease();
		if (this._switchOwnerLeaseTimer === undefined) {
			this._switchOwnerLeaseTimer = mainWindow.setInterval(
				() => this.renewSwitchOwnerLease(),
				ParadisWorkspaceSwitchService.SWITCH_OWNER_LEASE_REFRESH_MS,
			);
		}
	}

	private untrackLiveSwitchTransaction(transactionId: string): void {
		this._liveSwitchTransactionIds.delete(transactionId);
		if (this._liveSwitchTransactionIds.size > 0) {
			return;
		}
		if (this._switchOwnerLeaseTimer !== undefined) {
			mainWindow.clearInterval(this._switchOwnerLeaseTimer);
			this._switchOwnerLeaseTimer = undefined;
		}
		try {
			this.storageService.remove(
				this.switchOwnerLeaseStorageKey(this._ownerWindowId),
				StorageScope.WORKSPACE,
			);
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to clear the switch owner lease', error);
		}
	}

	private writeSwitchTransaction(transaction: IParadisWorkspaceSwitchTransaction): void {
		this.trackLiveSwitchTransaction(transaction);
		const stored = paradisParseWorkspaceSwitchTransactions(
			this.storageService.get(PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY, StorageScope.WORKSPACE),
		);
		const transactions = [...stored.filter(entry => entry.id !== transaction.id), transaction]
			.sort((left, right) => left.createdAt - right.createdAt)
			.slice(-128);
		this.storageService.store(
			PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY,
			paradisSerializeWorkspaceSwitchTransactions(transactions),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
	}

	private updateSwitchTransaction(transaction: IParadisWorkspaceSwitchTransaction | undefined, phase: ParadisWorkspaceSwitchPhase): void {
		if (transaction !== undefined) {
			this.writeSwitchTransaction({ ...transaction, phase });
		}
	}

	private clearSwitchTransaction(transactionId: string): void {
		this.clearSwitchTransactions(new Set([transactionId]));
	}

	/**
	 * 切り替え（巻き戻しを含む）が folders を変え終えたときに呼ぶ。`.code-workspace` の書き込みがまだ
	 * 後ろで続いていれば、「ディスクの folders が遅れている」印を storage に残し、書き終わったら消す。
	 *
	 * folders は書き込みを待たずに変わる（`paradisWorkspaceFileWriteCache.ts`）。書き終わる前にウィンドウが
	 * 落ちる・終了の待ち（`SHUTDOWN_JOIN_TIMEOUT_MS`）を超える・書き込みが失敗すると、次の起動はディスクの
	 * 古い folders で開くのに、復元されたタブとアクティブエントリは最後に切り替えたスペースのものになる。
	 * 印があれば、起動時の `rollWorkspaceFileForward` が folders を印に書いたスペースへ進めて揃える
	 * （タブは触らないので、切り替えた後に開いたタブも失わない）。
	 *
	 * WORKSPACE の storage は同じワークスペースの別のウィンドウと共有なので、印はウィンドウごとのキーに
	 * 書き（`WORKSPACE_FILE_BEHIND_STORAGE_PREFIX` + window id）、生きている間は書いた時刻を更新し続ける。
	 * window id は起動のたびに振り直されるので、起動時に進めてよいかの判定には使わない
	 * （`rollWorkspaceFileForward` はアクティブエントリとの一致で決める）。
	 */
	private noteWorkspaceFileBehind(): void {
		const flushed = paradisWhenWorkspaceFileFlushed();
		if (flushed === undefined) {
			if (this._workspaceFileFlushWatch === undefined) {
				this.clearOwnWorkspaceFileBehind();
			}
			return;
		}
		const entry = this._activeEntry;
		if (entry !== undefined) {
			this._ownWorkspaceFileBehind = { ownerWindowId: this._ownerWindowId, stateKey: entry.stateKey, uri: entry.uri, renewedAt: Date.now() };
			this.storeOwnWorkspaceFileBehind();
			if (this._workspaceFileBehindRenewal === undefined) {
				this._workspaceFileBehindRenewal = mainWindow.setInterval(() => this.storeOwnWorkspaceFileBehind(), ParadisWorkspaceSwitchService.WORKSPACE_FILE_BEHIND_RENEW_MS);
			}
		}
		if (this._workspaceFileFlushWatch !== undefined) {
			return;
		}
		const watch = this.trackShutdownOperation(flushed.then(result => {
			this._workspaceFileFlushWatch = undefined;
			this.reportWorkspaceFileFlush(result);
			// 書けたら印を下ろす。返ってこない書き込みは、返ってきて書き直すのを待ち続ける。失敗したら
			// 印は残す（次の起動で進める）。次に書けた切り替えの終わりにもう一度ここへ来る。
			if (result.ok || result.timedOut) {
				this.noteWorkspaceFileBehind();
			}
		}, error => {
			this._workspaceFileFlushWatch = undefined;
			this.logService.error('[ParadisWorkspaceSwitch] Failed to wait for the workspace file write', error);
		}));
		// 書き込みが既に終わっていても then は後で走るので、ここで代入してから抜ける。
		this._workspaceFileFlushWatch = watch;
	}

	private ownWorkspaceFileBehindKey(): string {
		return `${ParadisWorkspaceSwitchService.WORKSPACE_FILE_BEHIND_STORAGE_PREFIX}${this._ownerWindowId}`;
	}

	/** 自分の印を、書いた時刻を今にして書き直す（生きているウィンドウの印だと分かるように）。 */
	private storeOwnWorkspaceFileBehind(): void {
		const own = this._ownWorkspaceFileBehind;
		if (own === undefined) {
			return;
		}
		try {
			this._ownWorkspaceFileBehind = { ...own, renewedAt: Date.now() };
			this.storageService.store(this.ownWorkspaceFileBehindKey(), JSON.stringify(this._ownWorkspaceFileBehind), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to store the workspace-file-behind mark', error);
		}
	}

	/** このウィンドウの印だけを消す（別のウィンドウの印は、そのウィンドウが書き終えるまで残す）。 */
	private clearOwnWorkspaceFileBehind(): void {
		this._ownWorkspaceFileBehind = undefined;
		if (this._workspaceFileBehindRenewal !== undefined) {
			mainWindow.clearInterval(this._workspaceFileBehindRenewal);
			this._workspaceFileBehindRenewal = undefined;
		}
		this.storageService.remove(this.ownWorkspaceFileBehindKey(), StorageScope.WORKSPACE);
	}

	/** storage にある印（全ウィンドウ分）。読めないものは消す。 */
	private readWorkspaceFileBehinds(): { readonly key: string; readonly behind: IParadisWorkspaceFileBehind }[] {
		const prefix = ParadisWorkspaceSwitchService.WORKSPACE_FILE_BEHIND_STORAGE_PREFIX;
		const result: { readonly key: string; readonly behind: IParadisWorkspaceFileBehind }[] = [];
		for (const key of this.storageService.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)) {
			if (!key.startsWith(prefix)) {
				continue;
			}
			try {
				const value = JSON.parse(this.storageService.get(key, StorageScope.WORKSPACE) ?? '') as Partial<IParadisWorkspaceFileBehind>;
				if (typeof value.ownerWindowId === 'number' && typeof value.stateKey === 'string' && typeof value.uri === 'string' && typeof value.renewedAt === 'number') {
					result.push({ key, behind: { ownerWindowId: value.ownerWindowId, stateKey: value.stateKey, uri: value.uri, renewedAt: value.renewedAt } });
					continue;
				}
			} catch {
				// 下で捨てる
			}
			this.storageService.remove(key, StorageScope.WORKSPACE);
		}
		return result;
	}

	/**
	 * 前の回に `.code-workspace` を書き終える前に閉じた・落ちたウィンドウを、印に書いたスペースへ進める。
	 * 起動時と、毎回の切り替えの頭（`recoverInterruptedSwitch`）で試す。
	 *
	 * 進めてよいのは、**印の行き先がこのウィンドウが起動時に読んだアクティブエントリと一致する**ときだけ。
	 * 一致しない印は古い（その後で別のスペースへ切り替えて閉じた等）ので消す。window id は起動のたびに
	 * 振り直されるので判定に使わない。使うのは、生きている別のウィンドウの印（書いた時刻が新しい）を
	 * 消さない・使わないためだけ。進められなかったら印は残し、1 回知らせて、次の切り替えの頭で試し直す。
	 *
	 * working set は当てない。起動時に復元されたタブは閉じた時点のもの（最後に切り替えたスペースのタブ）
	 * なので、folders だけを合わせれば揃う。戻す（ディスクの古いスペースの working set を当てる）と、
	 * working set はスペースを離れるときしか保存しないため、切り替えた後に開いたタブを失う。
	 */
	private async rollWorkspaceFileForward(): Promise<void> {
		// このウィンドウで書いている途中（または失敗したまま）なら、folders はメモリの中身で正しい。
		if (paradisWhenWorkspaceFileFlushed() !== undefined) {
			return;
		}
		const behinds = this.readWorkspaceFileBehinds();
		if (behinds.length === 0) {
			return;
		}
		const now = Date.now();
		const entry = this._activeEntry;
		const matchesEntry = (behind: IParadisWorkspaceFileBehind) => entry !== undefined && behind.stateKey === entry.stateKey && behind.uri === entry.uri;
		let target: { readonly key: string; readonly behind: IParadisWorkspaceFileBehind } | undefined;
		let retryInMs: number | undefined;
		for (const candidate of behinds) {
			const { key, behind } = candidate;
			const age = now - behind.renewedAt;
			if (behind.ownerWindowId !== this._ownerWindowId && age <= this.workspaceFileBehindStaleMs) {
				// 生きている別のウィンドウの印かもしれない。ただし WORKSPACE の storage は別のウィンドウへ
				// 変更を配らないので、ここで見える時刻は起動時のまま。落ちてすぐ別の id で起動し直したときの
				// 自分の前回の印もここへ来るので、行き先がアクティブエントリと一致するなら、古くなった頃に
				// もう一度見る（そのときも書き直されて見えなければ、書いたウィンドウはもういない）。
				if (matchesEntry(behind)) {
					const wait = this.workspaceFileBehindStaleMs - age + ParadisWorkspaceSwitchService.WORKSPACE_FILE_BEHIND_RETRY_MARGIN_MS;
					retryInMs = Math.max(retryInMs ?? 0, wait);
				}
				continue;
			}
			if (!matchesEntry(behind)) {
				// その後で別のスペースへ切り替えて閉じた等の古い印。folders を書き換えない。
				this.storageService.remove(key, StorageScope.WORKSPACE);
				continue;
			}
			if (target === undefined || behind.renewedAt > target.behind.renewedAt) {
				if (target !== undefined) {
					this.storageService.remove(target.key, StorageScope.WORKSPACE);
				}
				target = candidate;
			} else {
				this.storageService.remove(key, StorageScope.WORKSPACE);
			}
		}
		if (target === undefined) {
			if (retryInMs !== undefined) {
				this._rollForwardRetry.value = disposableTimeout(() => this.retryRollWorkspaceFileForward(), retryInMs);
			}
			return;
		}
		const clear = () => this.storageService.remove(target.key, StorageScope.WORKSPACE);
		const folders = this.contextService.getWorkspace().folders;
		let uri: URI;
		try {
			uri = URI.parse(target.behind.uri);
		} catch {
			clear();
			return;
		}
		if (folders.length === 1 && isEqual(folders[0].uri, uri)) {
			clear();
			return;
		}
		const stateKey = target.behind.stateKey;
		if (!this.isValidStateKeyUri(stateKey, uri)) {
			this.logService.warn('[ParadisWorkspaceSwitch] Not moving the workspace folders forward to a space that no longer matches its entry');
			clear();
			return;
		}
		this.logService.info('[ParadisWorkspaceSwitch] The workspace file was not written before the window closed; moving the folders forward to the last space');
		this._switching = true;
		this.setPendingSwitchKey(stateKey);
		this.editorScopeService.beginSwitch();
		let movedKey: string | undefined;
		try {
			markParadisManagedWorkspaceWindow();
			await this.workspaceEditingService.updateFolders(0, folders.length, [{ uri }], { force: true });
			this.assertFoldersUpdatedTo(stateKey, uri);
			this.setActiveEntry(stateKey, uri);
			await this.editorScopeService.commitSwitch(stateKey, uri);
			this.auxiliaryWindowScopeService.setMainScope(stateKey, true, false);
			movedKey = stateKey;
		} catch (error) {
			// 印は残す（起動時は接続先がまだ繋がっていない等で失敗しうる）。次の切り替えの頭で試し直す。
			this.logService.error('[ParadisWorkspaceSwitch] Failed to move the workspace folders forward to the last space', error);
			const current = this.contextService.getWorkspace().folders;
			await this.editorScopeService.rollbackSwitch(this.activeStateKey, current.length === 1 ? current[0].uri : undefined);
			if (!this._rollForwardFailureNotified) {
				this._rollForwardFailureNotified = true;
				// allow-any-unicode-next-line
				this.notificationService.warn(localize('paradis.workspaceSwitch.rollForwardFailed', "前回閉じたときのスペースへフォルダを戻せませんでした。開いているタブは前回のスペースのものです。スペースを切り替えるともう一度試します。"));
			}
		} finally {
			this._switching = false;
			this.setPendingSwitchKey(undefined);
		}
		if (movedKey === undefined) {
			return;
		}
		// 進め終えた前の回の印を消し、書き込みが後ろへ回ったら自分の印を付ける（書き終わったら下ろす）。
		clear();
		this.noteWorkspaceFileBehind();
		try {
			await this.runSwitchCompletionParticipants(movedKey);
			this._onDidSwitchScope.fire(movedKey);
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to notify listeners after moving the workspace folders forward', error);
		}
	}

	/**
	 * 後ろの書き込みの結果を送り、失敗したら知らせる。**項目名に sensitiveFields の語を含めないこと**
	 * （`recordSwitchPhases` 参照）。
	 */
	private reportWorkspaceFileFlush(result: IParadisWorkspaceFileFlush): void {
		if (this._recordedWorkspaceFileFlush === result) {
			return;
		}
		this._recordedWorkspaceFileFlush = result;
		if (result.ok) {
			this._workspaceFileWriteFailing = false;
		} else {
			this.logService.error(`[ParadisWorkspaceSwitch] Could not write the workspace file after a space switch (${result.timedOut ? 'timed out' : 'failed'} after ${result.ms}ms)`);
		}
		// 知らせるのは書けていた状態から書けなくなったときの 1 回だけ（切り替えのたびに出さない）。
		if (!result.ok && !this._workspaceFileWriteFailing) {
			this._workspaceFileWriteFailing = true;
			// allow-any-unicode-next-line
			this.notificationService.warn(localize('paradis.workspaceSwitch.workspaceFileWriteFailed', "スペースの切り替えをワークスペースのファイルに保存できませんでした。次に切り替えたときにもう一度保存します。保存できるまで、このファイルの設定をほかで変えても反映されません。"));
		}
		try {
			const folders = this.contextService.getWorkspace().folders;
			runInParadisSpan('workspaceSwitch', 'workspace-file-flush', {
				safe_flush_ms: result.ms,
				safe_flush_writes: result.writes,
				safe_flush_fallback: result.fallback ? 1 : 0,
				safe_flush_ok: result.ok ? 1 : 0,
				safe_flush_timed_out: result.timedOut ? 1 : 0,
				...(folders.length === 1 ? { safe_target_remote: folders[0].uri.scheme === Schemas.vscodeRemote ? 1 : 0 } : {}),
			}, () => { });
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to record the workspace file write', error);
		}
	}

	private clearSwitchTransactions(transactionIds: ReadonlySet<string>): void {
		for (const transactionId of transactionIds) {
			this.untrackLiveSwitchTransaction(transactionId);
		}
		const transactions = paradisParseWorkspaceSwitchTransactions(
			this.storageService.get(PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY, StorageScope.WORKSPACE),
		).filter(transaction => !transactionIds.has(transaction.id));
		if (transactions.length === 0) {
			this.storageService.remove(PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}
		this.storageService.store(
			PARADIS_WORKSPACE_SWITCH_TRANSACTION_STORAGE_KEY,
			paradisSerializeWorkspaceSwitchTransactions(transactions),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
	}

	private stageScopeRetirement(stateKeys: readonly string[], repositoryId?: string): string {
		const transactionId = generateUuid();
		this.retirementJournal.stage(transactionId, stateKeys, repositoryId);
		try {
			this.saveRetirementJournal();
		} catch (error) {
			this.retirementJournal.abort(transactionId);
			try {
				this.saveRetirementJournal();
			} catch (rollbackError) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to roll back a partially persisted scope retirement journal', rollbackError);
			}
			throw error;
		}
		return transactionId;
	}

	private abortScopeRetirement(transactionId: string): void {
		this.retirementJournal.abort(transactionId);
		this.saveRetirementJournal();
	}

	private completeRepositoryRetirement(repositoryId: string): void {
		this.retirementJournal.completeRepository(repositoryId);
		// Worktree ownership is persisted by ParadisWorktreeService. It acknowledges
		// each state key only after its own known-worktree registry is durable.
		try {
			this.saveRetirementJournal();
		} catch (error) {
			// Repository storage is already committed. The old durable journal safely
			// repeats this idempotent completion after the next renderer start.
			this.logService.error('[ParadisWorkspaceSwitch] Failed to persist repository-retirement completion', error);
		}
	}

	private recoverCommittedScopeRetirementCore(): void {
		for (const transaction of this.retirementJournal.entries) {
			for (const stateKey of transaction.stateKeys) {
				try {
					this.deleteWorkingSetFor(stateKey);
				} catch (error) {
					this.logService.error('[ParadisWorkspaceSwitch] Failed to delete a recovered retired Working Set', error);
				}
				this._panelVisibility.delete(stateKey);
				paradisRetireParkedTerminalEditorInstances(stateKey);
			}

			if (transaction.repositoryPending && transaction.repositoryId !== undefined) {
				try {
					const previousLength = this._repositories.length;
					for (let index = this._repositories.length - 1; index >= 0; index--) {
						if (this._repositories[index].id === transaction.repositoryId) {
							this._repositories.splice(index, 1);
						}
					}
					this.saveRepositories();
					this.recoveredRepositoriesChanged ||= this._repositories.length !== previousLength;
					this.retirementJournal.completeRepository(transaction.repositoryId);
				} catch (error) {
					this.logService.error('[ParadisWorkspaceSwitch] Failed to finalize a recovered repository retirement', error);
				}
			}

			if (this._activeEntry && transaction.stateKeys.includes(this._activeEntry.stateKey)) {
				this.clearActiveEntry();
				if (this._repositories.length === 0) {
					void this.editorScopeService.leaveManagedWorkspace();
					this.auxiliaryWindowScopeService.setMainScope(undefined, false, false);
				}
			}
		}
		this.saveRetirementJournal();
	}

	private saveRetirementJournal(): void {
		if (this.retirementJournal.entries.length === 0) {
			this.storageService.remove(ParadisWorkspaceSwitchService.RETIREMENT_JOURNAL_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}
		this.storageService.store(
			ParadisWorkspaceSwitchService.RETIREMENT_JOURNAL_STORAGE_KEY,
			this.retirementJournal.serialize(),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE
		);
	}

	async renameRepository(id: string, name: string): Promise<void> {
		this.updateRepository(id, repository => ({ ...repository, name }));
	}

	async setRepositoryColor(id: string, color: string | undefined): Promise<void> {
		this.updateRepository(id, repository => ({ ...repository, color }));
	}

	reorderRepositories(orderedIds: readonly string[]): void {
		const reordered = paradisApplyDesiredOrder(this._repositories, repository => repository.id, orderedIds);
		if (!reordered) {
			return;
		}
		this._repositories.splice(0, this._repositories.length, ...reordered);
		this.saveRepositories();
		this._onDidChangeRepositories.fire();
	}

	private updateRepository(id: string, update: (repository: IParadisWorkspaceRepository) => IParadisWorkspaceRepository): void {
		const index = this._repositories.findIndex(repository => repository.id === id);
		if (index === -1) {
			return;
		}

		this._repositories[index] = update(this._repositories[index]);
		this.saveRepositories();
		this._onDidChangeRepositories.fire();
	}

	async switchRepository(id: string, options?: IParadisSwitchOptions): Promise<void> {
		const repository = this._repositories.find(candidate => candidate.id === id);
		if (!repository) {
			throw new Error(`Unknown Para Code repository: ${id}`);
		}

		return this.switchToTarget(repository.id, repository.uri, options);
	}

	async switchToWorktree(worktree: IParadisWorktree, options?: IParadisSwitchOptions): Promise<void> {
		if (worktree.missing) {
			throw new Error(`Para Code worktree is missing on disk: ${worktree.uri.fsPath}`);
		}

		return this.switchToTarget(paradisWorktreeStateKey(worktree.uri), worktree.uri, options);
	}

	async switchToStateKey(stateKey: string, options?: IParadisSwitchOptions): Promise<void> {
		return this.doSwitchToStateKey(stateKey, options, true);
	}

	/**
	 * @param rejectMissingWorktree 作業ツリーのディレクトリが消えている worktree へは切り替えない。
	 * 通知・固定した別ウィンドウ・セッション再開・ブラウザ共有などは古い状態キーを持ち続けるので、
	 * worktree を消した後にそれを押すと、無いフォルダへ切り替えてしまう（`switchToWorktree` が
	 * `missing` を拒むのと同じ判断を、状態キーから来た場合にも効かせる）。「無い」と言い切れる
	 * ときだけ拒み、接続先に繋がっていない等で確かめられないときは今までどおり進める。
	 */
	private async doSwitchToStateKey(stateKey: string, options: IParadisSwitchOptions | undefined, rejectMissingWorktree: boolean): Promise<void> {
		const repository = this._repositories.find(candidate => candidate.id === stateKey);
		if (repository) {
			return this.switchToTarget(repository.id, repository.uri, options);
		}
		if (stateKey.startsWith('worktree:')) {
			const uri = URI.parse(stateKey.slice('worktree:'.length));
			if (rejectMissingWorktree && await this.isMissingOnDisk(uri)) {
				throw new Error(`Para Code worktree is missing on disk: ${uri.fsPath}`);
			}
			return this.switchToTarget(stateKey, uri, options);
		}
		throw new Error(`Unknown Para Code space: ${stateKey}`);
	}

	/**
	 * 「無い」と確かめられたときだけ true。確かめられなかったときは false（切り替え側に任せる）。
	 *
	 * 切り替えの先行 stat（`verifyTargetFolder`）と同じ締め切りで打ち切る。接続先が詰まって stat が
	 * 答えないと、ここで切り替えそのものが止まってしまうため。時間切れも「確かめられない」扱い。
	 */
	private async isMissingOnDisk(uri: URI): Promise<boolean> {
		const missing = await raceTimeout(
			this.fileService.stat(uri).then(
				() => false,
				error => error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND,
			),
			ParadisWorkspaceSwitchService.FOLDER_VERIFY_TIMEOUT_MS,
		);
		return missing ?? false;
	}

	private switchToTarget(stateKey: string, uri: URI, options?: IParadisSwitchOptions): Promise<void> {
		if (this._shuttingDown) {
			return Promise.reject(new Error('Cannot start a space switch while the workbench is shutting down'));
		}
		this.ensureMultiRootWorkspace();

		// 連打の畳み込み。`coalesce` 付きの要求だけが世代を進め、実行開始時点で自分より新しい
		// `coalesce` 付きの要求が来ていたらこの回を丸ごと飛ばす。中間スペースの退避/復元を
		// 省けるので、待ち時間だけでなくエディタ・ターミナルの出し入れ回数も減る。
		//
		// **`coalesce` の無い要求 (内部呼び出し) は世代を進めず、飛ばされることもない。** 退役の
		// ロールバックや worktree 作成直後の切り替えは、成立を前提に後続処理が走るため。
		const coalesceGeneration = options?.coalesce ? ++this._coalesceGeneration : undefined;
		// 遅い切り替えのログの「待ち」。前の切り替えの終わりを待った時間も、ユーザーには
		// 「切り替え中…」の一部に見えるので、本体の時間と分けて出す。
		const requestedAt = Date.now();

		// 計測は sequencer の待ちを含めない位置から始める。キュー待ちは「切り替えが遅い」ではなく
		// 「連打された」なので、混ぜると分布が読めなくなる。件数は sample rate で絞られる。
		// 負荷の指標は**フェーズ内訳と同じイベントに載せる**（`recordSwitchPhases`）。別々の
		// トランザクションに分けると共通のIDが無く、「端末が多いときにどのフェーズが伸びるか」
		// という肝心の相関が取れない。
		const terminalEditors = this.terminalEditorService.instances.length;
		const editors = this.editorGroupsService.groups.reduce((total, group) => total + group.count, 0);
		// 切り替え本体への参照。**スロットの解放と、呼び出し側へ返す promise を分けるために持つ。**
		// スロットは締め切りで手放すが、`switchRepository` の解決は「切り替えが成立してから」で
		// なければならない (`paradisWorktreeHeadlessCreate` などの内部呼び出しは成立を前提に後続を
		// 走らせる)。締め切りで `undefined` を返して解決してしまうと、未成立のまま先へ進む。
		let switchBody: Promise<void> | undefined;
		const queued = this._switchSequencer.queue(async () => {
			if (this._shuttingDown) {
				throw new Error('Cancelled a queued space switch because the workbench is shutting down');
			}
			// 60秒の締め切りでスロットだけ解放された回は、キャンセル不能な本体がまだ生きている
			// ことがある。その上に別のフォルダ変更を重ねると共有状態が壊れるので、ここで**待つ**。
			//
			// **即 throw で弾かないこと。** 締め切りによるスロット解放は「本体が生きていても次を
			// 通す」ための仕組みなので、弾いてしまうと解放の意味が消える。1度ハングしただけで
			// そのウィンドウの切り替えが二度と成立しなくなり、リロードするまで直らない。
			if (this._activeSwitchBodies.size > 0) {
				await raceTimeout(
					Promise.all([...this._activeSwitchBodies].map(body => body.catch(() => undefined))),
					ParadisWorkspaceSwitchService.SWITCH_SLOT_TIMEOUT_MS,
				);
				if (this._activeSwitchBodies.size > 0) {
					// 待っている間に追い越された回は、失敗にせず黙って抜ける。押した本人はもう別の
					// スペースを選んでおり、ここで投げると選んでいない行き先の失敗が通知に出る。
					// **待ちは省かないこと。** 待つ前に抜けると、最後の要求が待ち始める時刻が早まり、
					// 最後の要求が諦めるまでの時間（待ちの上限）が短くなる。
					if (coalesceGeneration !== undefined && coalesceGeneration !== this._coalesceGeneration) {
						this.logService.trace(`[ParadisWorkspaceSwitch] Skipping superseded switch to ${stateKey}; the previous switch is still running`);
						return;
					}
					throw new Error('The previous space switch is still running');
				}
				// 待っている間にシャットダウンが始まっていることがある。**必ず取り直す。**
				// 上の判定は待機の前なので、ここで見ないと畳んでいる最中に updateFolders まで進む。
				if (this._shuttingDown) {
					throw new Error('Cancelled a queued space switch because the workbench is shutting down');
				}
			}
			// 復旧は best-effort。ここで投げると、壊れたジャーナルが残っている限り毎回同じ例外で
			// 切り替えが落ち続ける（ジャーナルは storage 永続なので再起動でも直らない）。
			try {
				await this.recoverInterruptedSwitch();
			} catch (recoveryError) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to recover an interrupted switch; continuing with the requested switch', recoveryError);
			}
			// 実行が始まる前に追い越されていたら、この回は何もしない。**span を張る前に判定する**：
			// 飛ばした回まで計測に載せると、フェーズ内訳の分布に 0ms 付近の山ができて読めなくなる。
			if (coalesceGeneration !== undefined && coalesceGeneration !== this._coalesceGeneration) {
				this.logService.trace(`[ParadisWorkspaceSwitch] Skipping superseded switch to ${stateKey}`);
				return Promise.resolve();
			}

			// ここから「切り替え中」。**一覧のチェックを行き先へ前倒しするのはこの1行**で、
			// 解除は下の finally が一手に引き受ける (途中のどの経路で抜けても必ず通る位置に置くこと。
			// 消し忘れると嘘のチェックが永久に残る)。
			this.setPendingSwitchKey(stateKey);

			// 同じ区間、ターミナルへの人間の入力を捨てる。可視状態が混ざっている間に打った
			// コマンドが**前のスペースの作業ディレクトリで走る**のを防ぐのが目的なので、寿命は
			// `_switching` ではなくこちらに揃える。`_switching` は下の finally の先頭で false に
			// 戻るが、パネル端末の park/unpark はその後の `notify_scope_switched` の中で走るため、
			// `_switching` に乗せると「一番混ざっている区間」が素通しになる。
			//
			// **ハンドルで受けること。** スロットを締め切りで手放すと切り替えが並走しうるので、
			// 素朴に「降ろす」と先行世代の後始末が現役のゲートまで開けてしまう。ハンドルは自分が
			// 現役のときだけ効く (`paradisTerminalInputGate.ts` の世代管理)。
			const inputGate = paradisBlockTerminalInput({
				onAutoRelease: () => this.logService.warn(`[ParadisWorkspaceSwitch] Terminal input gate auto-released; the switch to ${stateKey} never finished`),
			});
			// 遅い切り替えのログ用。ファイル IPC の返事待ちの数と待ち時間を、この切り替えの間だけ集める。
			// 締め切りの警告は本体の外から読むので、いまの段階も外に置く。
			const fileIoWindow = paradisBeginFileIoWindow();
			const liveProgress: { phase?: string; phaseStartedAt?: number; phaseMs: Record<string, number> } = { phaseMs: {} };
			const watchdog = setTimeout(() => {
				this.logStuckSwitch(liveProgress, fileIoWindow, requestedAt);
				this.onSwitchWatchdogFired(stateKey, uri, inputGate);
			}, ParadisWorkspaceSwitchService.SWITCH_WATCHDOG_MS);

			const switching = this.trackSwitchBody(this.withSwitchProgress(stateKey, uri, () => runInParadisSpan('workspaceSwitch', 'switch', {
				safe_terminal_editors: terminalEditors,
				safe_editors: editors,
			}, async () => {
				// フェーズの所要時間は**子spanではなく自前の計測**で取る。renderer の Sentry SDK には
				// AsyncContextStrategy が無く、`await` を跨ぐと active span を見失うため、await の後に
				// 作った子spanは親に繋がらず独立したトランザクションになり、それぞれが別々に
				// サンプリング抽選を受ける（本番で1件も届いていなかった一因）。数値を自分で持てば
				// 実行文脈にも await の位置にも一切依存しない。
				const switchStartedAt = Date.now();
				const phaseMs: Record<string, number> = liveProgress.phaseMs;
				// 段階ごとの renderer の長いタスクの合計 (ms)。`verify_folder_wait` と
				// `update_folders_write` の伸びは「main が返した後、renderer が返事を処理するまで」の
				// 待ちだったので、その間に renderer が自分の長い処理で塞がっていたかを段階ごとに見る。
				// 監視は下で `longTaskWindow` を始めてから入れる (同じ URI の近道では始めない)。
				const phaseLongTaskMs: Record<string, number> = {};
				const phaseLongTasks: { window?: IParadisLongTaskWindow; frames?: IParadisLongFrameWindow } = {};
				// 長いタスクが何から呼ばれた処理か (拡張ホスト・接続先・描画など) の段階ごとの内訳。
				// 区分が 9 つあるので、待ちの伸びが問題になっている段階 (`LONG_FRAME_PHASES`) だけ。
				const phaseLongFrames: Record<string, IParadisLongFrameSummary> = {};
				const timePhase = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
					const startedAt = Date.now();
					const tracked = ParadisWorkspaceSwitchService.LONG_TASK_PHASES.has(name) ? phaseLongTasks.window : undefined;
					const longTasksBefore = tracked?.snapshot();
					const framesTracked = ParadisWorkspaceSwitchService.LONG_FRAME_PHASES.has(name) ? phaseLongTasks.frames : undefined;
					const longFramesBefore = framesTracked?.snapshot();
					// 入れ子の段階が終わったら外側の段階へ戻す。戻さないと外側の途中で止まったときに
					// 止まった切り替えのログが「段階の合間」と出る。
					const outerPhase = liveProgress.phase;
					const outerPhaseStartedAt = liveProgress.phaseStartedAt;
					liveProgress.phase = name;
					liveProgress.phaseStartedAt = startedAt;
					try {
						return await run();
					} finally {
						phaseMs[name] = Date.now() - startedAt;
						liveProgress.phase = outerPhase;
						liveProgress.phaseStartedAt = outerPhaseStartedAt;
						const longTasksAfter = tracked?.snapshot();
						if (longTasksBefore !== undefined && longTasksAfter !== undefined) {
							phaseLongTaskMs[name] = Math.max(0, longTasksAfter.totalMs - longTasksBefore.totalMs);
						}
						const longFrames = paradisDiffLongFrames(longFramesBefore, framesTracked?.snapshot());
						if (longFrames !== undefined) {
							phaseLongFrames[name] = longFrames;
						}
					}
				};
				// 同期の重い区間（park ループ、退避、パネル復元）にも使う。切り替えの体感は
				// await の有無で決まらないので、非同期の区間だけ測っても遅さの説明にならない。
				const timeSyncPhase = <T>(name: string, run: () => T): T => {
					const startedAt = Date.now();
					try {
						return run();
					} finally {
						phaseMs[name] = Date.now() - startedAt;
					}
				};
				const previousKey = this.activeStateKey;
				const folders = this.contextService.getWorkspace().folders;
				const previousUri = folders.length === 1 ? folders[0].uri : undefined;
				if (folders.length === 1 && isEqual(folders[0].uri, uri)) {
					await paradisApplySameUriScopeCorrection(
						previousKey,
						stateKey,
						() => this.setActiveEntry(stateKey, uri),
						correctedStateKey => this._onDidSwitchScope.fire(correctedStateKey),
						markParadisManagedWorkspaceWindow,
						async () => {
							await this.editorScopeService.correctActiveScope(previousKey, stateKey, uri);
							this.auxiliaryWindowScopeService.setMainScope(stateKey, true, false);
							if (previousKey !== stateKey) {
								await this.runSwitchCompletionParticipants(stateKey);
							}
						},
					);
					return;
				}
				const switchTransaction: IParadisWorkspaceSwitchTransaction | undefined = previousKey !== undefined && previousUri !== undefined
					? {
						version: 1,
						id: generateUuid(),
						createdAt: Date.now(),
						ownerWindowId: this._ownerWindowId,
						fromStateKey: previousKey,
						fromUri: previousUri.toString(),
						toStateKey: stateKey,
						toUri: uri.toString(),
						phase: 'started',
					}
					: undefined;
				if (switchTransaction !== undefined) {
					// Store the recovery anchor before editor state can diverge from folders.
					this.writeSwitchTransaction(switchTransaction);
				}

				// updateFolders で folders[0] が変わる前に必ずフラグを立てる。
				// relauncher の RunOnceScheduler はフォルダ変更の 10ms 後に発火するため、
				// ここで立てておけば発火時点で確実にスキップされる。
				markParadisManagedWorkspaceWindow();

				this._switching = true;
				this.editorScopeService.beginSwitch();
				this.auxiliaryWindowScopeService.setMainScope(previousKey, true, true);
				let completed = false;
				let sourceCaptured = false;
				let switchError: unknown;
				// 所要時間は**この切り替えのローカル**へ受ける（インスタンスに置くと、先行 stat が
				// 解決する前に失敗した回で前回の値を今回の値として送ってしまう）。計測は finally から
				// 読むので、宣言は try の外に置くこと。
				let folderStatMs: number | undefined;
				// `update_folders_write` の内訳 (`paradisFolderUpdateTrace.ts`)。数と時間だけ。
				let folderUpdateAttributes: Record<string, number> | undefined;
				// main の混雑の計測 (M1〜M4、paradis/contrib/mainLoad)。Electron のウィンドウでだけ
				// 受け口が登録される。**切り替えを待たせないこと**: 開始も終了も投げっぱなしで、
				// 結果は計測の送信の直前にだけ待つ (`recordSwitchPhasesWithMainLoad`)。
				const mainLoadProbe = paradisGetMainLoadProbe();
				const mainLoopWindow = mainLoadProbe?.beginWindow().catch(() => undefined);
				const longTaskWindow = paradisStartLongTaskWindow();
				phaseLongTasks.window = longTaskWindow;
				const longFrameWindow = paradisStartLongFrameWindow();
				phaseLongTasks.frames = longFrameWindow;
				// renderer の待ちの候補を数える: 切り替えの間に届いたファイルの変更通知 (ファイル監視) と
				// 設定の変更 (フォルダの設定の入れ替え)。中身は見ない。
				const switchEventCounts = { fileEvents: 0, configEvents: 0 };
				const switchEventListeners = new DisposableStore();
				switchEventListeners.add(this.fileService.onDidFilesChange(() => { switchEventCounts.fileEvents++; }));
				switchEventListeners.add(this.configurationService.onDidChangeConfiguration(() => { switchEventCounts.configEvents++; }));
				const statRoundTrip = this.probeMainStat(mainLoadProbe, uri);
				try {
					// 切り替えの記録。スペースのキーだけを出す (パス・名前は出さない)。別のスペースのターミナルが
					// 紛れ込んだときに、どの切り替えの後だったかを並べるため。
					this.logService.info(`[ParadisWorkspaceSwitch] switching spaces: from ${paradisLogSpaceKey(previousKey)} to ${paradisLogSpaceKey(stateKey)}`);
					this._onWillSwitchScope.fire(previousKey);

					// 切り替え先フォルダの stat を先に投げておく。updateFolders はこの確認を内部で
					// 待つが、切り替えは park や PTY 問い合わせで数百ms使うので、その裏で済ませれば
					// 本流の待ち時間から消える (詳細は paradisWorkspaceFolderVerification.ts)。
					// await しないのが要点なので、ここで例外を外に出さないこと。
					// `.catch` は**外さないこと**。下の待ちには締め切りがあり、締め切った側はこの promise を
					// 持ったまま放置される。ハンドラが無いと、遅れて届いた失敗が未処理の rejection になる
					// (今の `verifyTargetFolder` は投げないが、投げるようになった瞬間に黙って壊れる場所)。
					const folderVerified = this.verifyTargetFolder(uri).then(ms => { folderStatMs = ms; }).catch(() => { });

					// 切り替え元のエディタ状態 (レイアウト + タブ集合) とパネル表示状態を退避する
					if (previousKey !== undefined) {
						// 外す間、隣のグループが全幅になってもターミナルの大きさを変えない (paradisTerminalLayoutHold.ts)。
						// どのスペースにも属さないターミナル（Bot）のタブは、退避・working set の保存より先に外して握る。
						// 切り替えの finally で、着いたスペースの画面へ開き直す（`reopenCarriedSpaceFreeEditors`）。
						this.carrySpaceFreeEditors();
						const terminalLayoutHold = paradisHoldTerminalLayout(this.mainAreaTerminalEditors());
						try {
							timeSyncPhase('capture_scope', () => {
								this.editorScopeService.captureScope(previousKey, excludedEditors => this.saveWorkingSetFor(previousKey, excludedEditors));
								// **`sourceCaptured` はここで立てる。** 退避が済んだ時点でロールバックの
								// 対象になる。パネル表示の保存まで含めた後ろへ動かすと、そちらが投げたときに
								// 退避済みのエディタ状態を復元しないまま戻ってしまう。
								sourceCaptured = true;
								this.updateSwitchTransaction(switchTransaction, 'sourceCaptured');
								this.savePanelVisibilityFor(previousKey);
							});

							// エディタターミナルは working set の保存後・適用前にインスタンスを input から
							// 切り離して生かしたままパークする。切り離さないと applyWorkingSet のエディタ close で
							// PTY ごと破棄され、戻ってきた際に死んだ pty への再接続で壊れたターミナルが復元される
							// (詳細は paradisTerminalEditorPark.ts のコメント参照)。working set を保存して
							// いない場合 (previousKey なし) は復元先が無くインスタンスが孤児化するためパークしない。
							// **端末数に比例する区間**。`safe_terminal_editors` を一緒に送っているのは、
							// ここの伸びと突き合わせるため。
							const parkedNonces = new Set<string>();
							timeSyncPhase('park_terminals', () => this.parkTerminalEditorsFor('first', previousKey, instance => {
								// 実際に park できた nonce だけを控える。復元時に「この顔ぶれが
								// そのまま台帳に残っているか」を名指しで確かめるための唯一の材料。
								// park に失敗した入力（PTY ID 未確定・nonce 不正）は載らないので、
								// 集合が working set の端末数に届かず、判定は「引く側」へ倒れる。
								// 持ち主のスペースへ park した端末は切り替え元の working set に載っていない
								// (`captureScope` が除外する) ので数えない。
								const parkedNonce = paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
								if (parkedNonce !== undefined && this.ownerParkScope(instance, previousKey) === previousKey) {
									parkedNonces.add(parkedNonce);
								}
							},
								// 持ち主が別のスペースだと分かっている端末はそちらへ park する。子プロセスのある端末は
								// `captureScope` が持ち主の預け先へ回すので、子プロセスの有無で行き先を変えない。
								instance => this.ownerParkScope(instance, previousKey),
								// 別のスペースへ開いている途中の端末は、ここでは行き先が分からない。後の2回
								// （開き終わるのを待つ回と適用直前の回）に任せる。
								instance => paradisTerminalEditorOpening(instance) !== undefined));
							// **永続化しない。** 再起動を跨ぐと台帳の中身は起動時の孤児復活で作られた別物に
							// なるので、「前回パークした顔ぶれ」として使ってはいけない。世代を跨いだ復元は
							// 索引が唯一の防波堤なので、集合が無い＝必ず引く、で正しい。
							this._workingSetTerminalNonces.set(previousKey, parkedNonces);
						} finally {
							// 外さずにエディタに残ったターミナルは layout を戻し、止めていた間の layout を受けていないので測り直す。
							if (terminalLayoutHold.end(this.mainAreaTerminalEditors())) {
								this.layoutService.layout();
							}
						}

						// 上のループが拾えなかったエディタターミナルを、待ってから拾い直す。適用は切り替え元の
						// エディタを全部閉じ、閉じられたターミナルは PTY ごと破棄される。拾えないのは、作った直後で
						// PTY ID がまだ無い端末（park できない）と、別のスペースへ開いている途中の端末（行き先が
						// まだ決まっていない）。待つのは索引のスナップショットより**前**にする。後ろに置くと、
						// スナップショットから適用までの間がこの待ちの分だけ伸びる。
						// どちらも working set には載っていないので、復路では `unparkEditorTerminals` が台帳の
						// 残りとして開き直す。この回の nonce 集合 (`parkedNonces`) には**足さない**。集合は
						// 「working set の端末を賄えたか」の証明で、working set に無い端末で数を埋めると件数比較と
						// 同じ穴になる。
						await timePhase('park_late_term_editors', () => this.parkLateTerminalEditors(previousKey));
					}

					// エディタの入れ替えは updateFolders より先に行う。Git 拡張はフォルダ削除時、
					// 「可視エディタが使用中のリポジトリ」を close しない (extensions/git/src/model.ts の
					// onDidChangeWorkspaceFolders)。updateFolders を先にすると旧リポジトリのエディタが
					// まだ開いているため SCM にリポジトリが残留してスコープが漏れる。
					// 未保存入力はcaptureScopeでretain/detach済みなので、ここでは保存済み入力だけが
					// upstream Working Setの通常挙動に従って切り替わる。
					// working set の deserialize から呼ばれる reviveInput は同期なので、その中から pty host へ
					// 問い合わせられない。park ループの直後・適用の直前という「park が確定していて、まだ
					// 誰も revive していない」唯一の窓で孤児 PTY のスナップショットを取り直しておく。
					// スナップショットはこの適用専用なので、終わったら必ず捨てる。残すとロールバックでの
					// 再適用や後続の revive が古い情報で attach 先を決めてしまう
					// (paradisTerminalEditorRevive.ts)。
					// 復元先の端末が**すべてこのウィンドウの park 台帳に載っている**なら、索引は誰も
					// 読まない。`reviveInput` は台帳を先に引き、当たれば
					// `paradisResolveRevivedTerminalEditorInput` まで到達しないため
					// （`terminalEditorService.ts` の PARA-PATCH）。
					//
					// 本番データがこの形をはっきり示していた: 締め切り(500ms)に到達した33件は**全件が
					// 孤児0件**で、待った末に得るものが何も無かった。一方で孤児が取れた12件のうち11件は
					// 応答が300ms超で、**締め切りを縮めると「索引が役に立つ回」だけを落とす**。
					// だから待ち時間は縮めず、「そもそも要らない回」を外す。
					//
					// **件数の比較で代用しないこと。** 台帳の母集団はそのスコープの working set に
					// 閉じていない（`assignInstanceScope` の付け替え park、起動時の孤児復活 park、
					// 切り替え失敗時の再 park で、working set に無い端末が同じスコープへ載る）。
					// 一方 park 中に PTY が死ねばエントリだけ消えるので、「1つ死んで1つ余計に載っている」
					// だけで件数は釣り合い、死んだ側は索引なしで危険な経路へ落ちる。
					//
					// **アプリ再起動後は台帳が空になる、とも思わないこと。** 起動時の
					// `reviveOrphanedScopedEditorTerminals` が孤児 PTY を台帳へ入れるうえ、
					// 端末数は working set と一緒に永続化されているので、件数比較だと
					// **索引が唯一の防波堤である世代跨ぎの復元でこそ skip が成立してしまう**。
					//
					// だから「前回この手で park した nonce の顔ぶれ」を控えておき、それが
					// そのまま台帳に残っているかを名指しで確かめる。この集合は永続化していないので、
					// 再起動後は必ず undefined ＝ 引く側へ倒れる。
					// 復元先にターミナルエディタが載っていないと分かっているなら、pty host への
					// 問い合わせ自体を飛ばす。判定は2段階で、混ぜないこと:
					//
					// - working set が無い（初訪問・破棄済み）→ `applyWorkingSetFor` は
					//   `applyWorkingSet('empty')` に落ちて `reviveInput` を一度も呼ばない。
					//   復元される端末入力が存在しないので 0 でよい。
					// - working set はあるが数が `undefined`（この計装より前に保存されたデータ、
					//   または保存時に数えられなかった回）→ **「無い」ではなく「不明」**。
					//   ここを 0 と扱うと、端末を含む working set を索引なしで復元してしまう。
					const restoreTerminals = this._workingSets.has(stateKey)
						? this._workingSetTerminals.get(stateKey)
						: 0;
					const restoreContext = await timePhase('revive_index', () => {
						// 判定は**使う直前で**取る。カウントを先に取って await を挟むと、その間に
						// pty exit が届いて台帳が縮んでも「引かない」が確定済みになってしまう。
						const expectedNonces = this._workingSetTerminalNonces.get(stateKey);
						const coveredByPark = restoreTerminals !== undefined
							&& expectedNonces !== undefined
							// park に失敗した入力があると集合が端末数に届かない＝賄えていない。
							&& expectedNonces.size >= restoreTerminals
							&& paradisAreAllParkedForScope(expectedNonces, stateKey);
						// 0件回は `no-terminals` を優先する。0 は `coveredByPark` も自明に満たすので、
						// 先に判定しないと新条件の効果が「もともと端末が無い回」に薄められて読めなくなる。
						const skipReason = restoreTerminals === 0 ? 'no-terminals'
							: coveredByPark ? 'covered-by-park' : undefined;
						// skip できなかったとき、4つある条件のどれで落ちたかを1つだけ選んで残す。
						// 本番では skip が3%しか成立しておらず、その理由が観測できていなかった。
						const blockReason = skipReason !== undefined ? undefined
							: restoreTerminals === undefined ? 'unknown-expected' as const
								: expectedNonces === undefined ? 'no-ledger' as const
									: expectedNonces.size < restoreTerminals ? 'count-short' as const
										: 'not-all-parked' as const;
						return paradisRefreshTerminalReviveIndex(stateKey, {
							skipLookup: skipReason !== undefined,
							skipReason,
							...(blockReason !== undefined ? { blockReason } : {}),
							// 判定の裏取り用。`parked > expected` が常態なら、working set に無い端末が
							// 同じスコープへ載っている＝件数比較が危険だった実態が本番で確認できる。
							parkedCount: expectedNonces?.size,
							expectedCount: restoreTerminals,
							expectedNonces: this._workingSetRestoreNonces.get(stateKey),
							endedNonces: this._workingSetEndedNonces.get(stateKey),
						});
					});
					// 索引の待ち（最大 500ms）の間に開かれた端末を、適用の直前にもう一度拾う。ここでは待たない。
					if (previousKey !== undefined) {
						timeSyncPhase('park_last_term_editors', () => this.parkTerminalEditorsFor('last', previousKey, undefined, instance => this.ownerParkScope(instance, previousKey)));
					}
					try {
						await timePhase('apply_working_set', () => this.applyWorkingSetFor(stateKey));
					} finally {
						restoreContext.dispose();
					}
					this.updateSwitchTransaction(switchTransaction, 'targetApplied');
					// 預けておいた生きたターミナル (子プロセスが動いているエディタのターミナル。working set
					// からは外してある) を、`restore_scope` まで待たずにここで開き直す。待つと
					// `update_folders` (p95 1086ms) の間、working set のアクティブなタブ (戻る前に見ていた
					// のとは別のタブ) が映ってから入れ替わる＝チカチカする。
					//
					// **作業コピーを持たない入力 (ターミナル) に限る。** 未保存のファイルはバックアップの
					// 持ち主の振り分けが `commitSwitch` を前提にしているので、従来どおり `restore_scope` で開く。
					// 巻き戻すときは catch の最初のフェーズで切り離し直す (`revertEarlyRestore`)。
					// 区間名に `terminal` を入れない (Sentry の sensitiveFields に部分一致して値が消える)。
					// その前に、退避の後から適用までに開かれて行き先へ持ち越された別のスペースの生きた端末を、
					// 持ち主の預け先へ戻す (適用は確認が要るエディタを閉じずに残すため)。
					timeSyncPhase('deposit_foreign_live', () => this.editorScopeService.depositForeignLiveEditors(stateKey));
					await timePhase('restore_live_early', () => this.editorScopeService.restoreScopeEarly(stateKey, editor => editor.typeId === TerminalEditorInput.ID));

					await timePhase('trust_uris', () => this.trustUris(uri));
					// 先行実行が終わっていなければここで待つ。切り替えの体感に効くのは
					// stat 自体の時間ではなく「本流が待たされた時間」なので、そちらを測る。
					// **締め切って構わない**。これは最適化の待ちで、間に合わなければ upstream が
					// 自分で stat するだけ (`verifyTargetFolder` の説明参照)。逆に締め切りが無いと、
					// リモートの stat が固まった回は切り替え全体がここで止まる。
					await timePhase('verify_folder_wait', () => raceTimeout(folderVerified, ParadisWorkspaceSwitchService.FOLDER_VERIFY_TIMEOUT_MS));
					// `update_folders` は本番の p95 で 1086ms、最遅群では 1〜2秒を占める最大の区間だが、
					// 中身は upstream の `workspaceEditingService` なので、そのままでは「何に使われた
					// 時間か」が分からない。upstream に手を入れずに切り分けるため、**upstream が公開して
					// いる2つのイベントの発火時刻**で3つに割る（`IWorkspaceContextService` の
					// `onWillChangeWorkspaceFolders` / `onDidChangeWorkspaceFolders`）。
					//
					//   呼び出し → willChange   … 設定ファイルの書き換えに加えて、**`toValidWorkspaceFolders`
					//                             の全フォルダ直列 stat** と各フォルダの設定読み込み
					//   willChange → didChange  … willChange 参加者に加えて、`onDidChangeConfiguration` の
					//                             ワークベンチ全体への同期配信
					//   didChange → 解決        … 残り
					//
					// 本番の実測では前半（呼び出し→didChange）が全体の 99% を占めていた。
					// **前半が重い＝「書き込みが遅い」と読まないこと。** `doUpdateFolders` 側の stat は
					// 既に PARA-PATCH で飛ばしているが、`toValidWorkspaceFolders` の stat は素通しで
					// 残っており（単発の実測中央値 322ms）、そちらが第一候補になる。
					const updateFoldersStartedAt = Date.now();
					let foldersWillChangeAt: number | undefined;
					let foldersChangedAt: number | undefined;
					const foldersEventListeners = new DisposableStore();
					// 書き込み・読み直し・フォルダの設定の読み込みの境目と、その間のファイル IPC の
					// 往復を数える。onWillChange の時点で締める (`update_folders_write` と同じ区間)。
					const folderUpdateTrace = paradisBeginFolderUpdateTrace();
					foldersEventListeners.add(toDisposable(() => folderUpdateTrace.end()));
					foldersEventListeners.add(this.contextService.onWillChangeWorkspaceFolders(() => {
						foldersWillChangeAt ??= Date.now();
						folderUpdateAttributes ??= folderUpdateTrace.summarize(foldersWillChangeAt);
					}));
					foldersEventListeners.add(this.contextService.onDidChangeWorkspaceFolders(() => {
						foldersChangedAt ??= Date.now();
					}));
					try {
						await timePhase('update_folders',
							() => this.workspaceEditingService.updateFolders(0, folders.length, [{ uri }], { force: true }));
					} finally {
						// onWillChange まで届かなかった回 (失敗・folders が変わらなかった) も、届いた境目までは送る。
						folderUpdateAttributes ??= folderUpdateTrace.summarize(undefined);
						foldersEventListeners.dispose();
						// 観測できなかった区間はキーごと落とす。0 を入れると「速かった」と
						// 区別がつかなくなり、集計が黙って歪む。
						// **すべて「区間の長さ」で揃える。** 累積と差分を混ぜると、Discover で
						// 積み上げたときに前半が二重に数えられる。既存の `update_folders_to_event` だけは
						// 開始からの累積のまま残す（前リリースのデータと比較できなくなるため）。
						if (foldersWillChangeAt !== undefined) {
							phaseMs.update_folders_write = foldersWillChangeAt - updateFoldersStartedAt;
						}
						if (foldersChangedAt !== undefined) {
							phaseMs.update_folders_to_event = foldersChangedAt - updateFoldersStartedAt;
							if (foldersWillChangeAt !== undefined) {
								phaseMs.update_folders_participants = foldersChangedAt - foldersWillChangeAt;
							}
						}
						// ロールバックの updateFolders は別のフォルダへ戻すので、確認結果を残さない。
						paradisClearVerifiedWorkspaceFolders();
					}

					// **folders が本当に行き先へ変わったかを確かめてから確定する。** upstream は
					// `.code-workspace` の保存の失敗 (ディスク満杯の ENOSPC 等) を握りつぶし、ディスクから
					// 読み直した古い folders のまま `updateFolders` を成功として返す。確かめずに確定すると
					// `activeStateKey` は行き先・folders は切り替え元に割れ、ターミナルが混ざる
					// (2026-10-02 の SSH ウィンドウのログで確認)。投げれば下の catch が元のスペースへ戻す。
					this.assertFoldersUpdatedTo(stateKey, uri);

					this.setActiveEntry(stateKey, uri);
					await timePhase('commit_switch', () => this.editorScopeService.commitSwitch(stateKey, uri));
					this.updateSwitchTransaction(switchTransaction, 'foldersCommitted');
					this.auxiliaryWindowScopeService.setMainScope(stateKey, true, false);
					await timePhase('restore_scope', () => this.editorScopeService.restoreScope(stateKey));
					await timePhase('restore_backups', () => this.editorScopeService.restoreBackups());
					// パネルの表示はここでは戻さない。下の finally で完了参加者の後に戻す
					// （`restorePanelVisibilityAfterScope` のコメント参照）。
					completed = true;
					if (switchTransaction !== undefined) {
						try {
							this.clearSwitchTransaction(switchTransaction.id);
						} catch (error) {
							// The switch is already committed. A journal cleanup failure must not enter the
							// source rollback path while completion events are emitted for the target.
							this.logService.error('[ParadisWorkspaceSwitch] Failed to clear a completed switch transaction', error);
						}
					}
					this.noteWorkspaceFileBehind();
				} catch (error) {
					switchError = error;
					let rollbackFailed = false;
					await paradisRunBestEffortPhases([
						// 前倒しで開いた行き先の生きたターミナルを、元の預け先へ切り離し直す。**下の
						// working set の再適用より先に。** 後にすると、再適用が行き先のタブとして閉じてしまう。
						() => this.editorScopeService.revertEarlyRestore(stateKey),
						async () => {
							const currentFolders = this.contextService.getWorkspace().folders;
							if (previousUri && (currentFolders.length !== 1 || !isEqual(currentFolders[0].uri, previousUri))) {
								await this.workspaceEditingService.updateFolders(0, currentFolders.length, [{ uri: previousUri }], { force: true });
							}
						},
						async () => {
							if (previousKey !== undefined && sourceCaptured) {
								await this.applyWorkingSetFor(previousKey);
							}
						},
						async () => {
							if (previousKey !== undefined && sourceCaptured) {
								await this.editorScopeService.restoreScope(previousKey);
							}
						},
						() => {
							if (previousKey !== undefined && sourceCaptured && previousUri) {
								this.setActiveEntry(previousKey, previousUri);
							} else if (previousKey === undefined) {
								this.clearActiveEntry();
							}
						},
						() => this.editorScopeService.rollbackSwitch(previousKey, previousUri),
						() => this.auxiliaryWindowScopeService.setMainScope(previousKey, this.isManagedWorkspaceWindow, false),
						() => this.editorScopeService.restoreBackups(),
					], rollbackError => {
						rollbackFailed = true;
						this.logService.error('[ParadisWorkspaceSwitch] Failed to roll back workspace switch phase', rollbackError);
					});
					// 保存に失敗して未保存 (エラー・競合) のまま残ったワークスペースのファイルのモデルを
					// 直す。直さないと、容量が空いた後も次の切り替えから保存が失敗し続ける。投げない。
					// **巻き戻しの folders の書き戻しの後に置く。** 書き戻しが同じモデルへ編集を足すので、
					// 先に読み直すと、ディスクが壊れていたときに正しい中身を捨ててしまう。
					await paradisRecoverWorkspaceFileAfterFailedSave(
						{
							configPath: this.contextService.getWorkspace().configuration ?? undefined,
							currentFolders: this.contextService.getWorkspace().folders.map(folder => folder.uri),
							extUri: this.uriIdentityService.extUri,
						},
						this.textFileService,
						this.fileService,
						this.logService,
					);
					// 巻き戻しの folders の書き戻しも後ろへ回る。アクティブエントリは元のスペースへ戻してある。
					this.noteWorkspaceFileBehind();
					const rolledBackFolders = this.contextService.getWorkspace().folders;
					if (!rollbackFailed && previousUri !== undefined && rolledBackFolders.length === 1 && isEqual(rolledBackFolders[0].uri, previousUri)) {
						if (switchTransaction !== undefined) {
							try {
								this.clearSwitchTransaction(switchTransaction.id);
							} catch (clearError) {
								this.logService.error('[ParadisWorkspaceSwitch] Failed to clear a rolled-back switch transaction', clearError);
							}
						}
					}
					throw error;
				} finally {
					this._switching = false;

					// **リースのタイマーだけは必ず止める。** ジャーナル自体は復旧のために残ってよいが、
					// ロールバックのどれか1フェーズが投げて `clearSwitchTransaction` に到達しなかった
					// 回に、3秒ごとの storage 書き込みがウィンドウを閉じるまで走り続けるのは別問題。
					// 既に消えている id を渡しても無害（Set の delete）。
					if (switchTransaction !== undefined) {
						this.untrackLiveSwitchTransaction(switchTransaction.id);
					}

					// 完了時は切り替え先スコープへ、途中で例外が起きた場合は元スコープへ発火する。
					// onWillSwitchScope で退避済みの状態 (SCM入力の下書き・park済みターミナル) は
					// onDidSwitchScope を受け皿として復元されるため、失敗時に発火しないと迷子のまま残る
					const restoreKey = completed ? stateKey : switchError !== undefined ? previousKey : undefined;
					// 失敗時にパネルの表示を戻すのは、切り替え元を退避し終えていた回だけ（従来のロールバックと同じ条件）。
					const panelKey = completed || sourceCaptured ? restoreKey : undefined;
					// 持ち越した Bot のタブを、着いたスペース（失敗なら元のスペース）の画面へ戻す。完了の知らせより先に戻し、
					// 知らせを受ける側には今の画面として見せる。
					await this.reopenCarriedSpaceFreeEditors();
					if (restoreKey !== undefined) {
						// 制御フローを担う非同期 participant を先に完走させてから、完了通知を配る。
						// この await 中も Sequencer のスロットは保持されるので、次の切り替えは始まらない。
						try {
							await timePhase('notify_scope_switched', async () => {
								await this.runSwitchCompletionParticipants(restoreKey);
								this._onDidSwitchScope.fire(restoreKey);
							});
						} finally {
							// パネル端末の入れ替えが済んでから開閉を戻す（`restorePanelVisibilityAfterScope`）。
							timeSyncPhase('restore_panels', () => this.restorePanelVisibilityAfterScope(panelKey));
						}
					}

					// 台帳の保険。破棄は `update_folders` の finally にあるが、そこへ到達する前に
					// 例外が出ると**セッション中ずっと残り**、切り替えと無関係な後続の判定が古い
					// 確認結果で stat を飛ばす。消費者が「フォルダを除外する側」にも増えた以上、
					// 残す危険のほうが大きい。`Set.clear()` なので二重呼び出しは無害。
					paradisClearVerifiedWorkspaceFolders();

					// 計測は**復元まで済ませた後**。completion participant と完了通知の処理も
					// ユーザーが感じる切り替え時間に含める。
					// 合計と長いタスクはここで締める。main の結果を待つ間を含めないため。
					const longTasks = longTaskWindow.stop();
					const longFrames = longFrameWindow.stop();
					switchEventListeners.dispose();
					const extraAttributes: Record<string, number> = {
						...folderUpdateAttributes,
						...paradisLongFrameAttributes('safe_', longFrames),
						safe_switch_file_events: switchEventCounts.fileEvents,
						safe_switch_config_events: switchEventCounts.configEvents,
					};
					for (const [phase, frames] of Object.entries(phaseLongFrames)) {
						Object.assign(extraAttributes, paradisLongFrameAttributes(`safe_${phase}_`, frames));
					}
					const mainLoop = mainLoopWindow?.then(id => id === undefined ? undefined : mainLoadProbe?.endWindow(id)).catch(() => undefined);
					const switchTotalMs = Date.now() - switchStartedAt;
					this.logSlowSwitch(() => ({
						queuedMs: Math.max(0, switchStartedAt - requestedAt),
						totalMs: switchTotalMs,
						completed,
						failed: switchError !== undefined,
						targetRemote: uri.scheme === Schemas.vscodeRemote,
						sourceRemote: previousUri === undefined ? undefined : previousUri.scheme === Schemas.vscodeRemote,
						phaseMs,
						io: fileIoWindow.summarize(),
						fileEvents: switchEventCounts.fileEvents,
						configEvents: switchEventCounts.configEvents,
						lastDeleteAgoMs: this.lastDeleteAgoMs(requestedAt),
					}));
					void this.recordSwitchPhasesWithMainLoad({
						startedAt: switchStartedAt,
						totalMs: switchTotalMs,
						phaseMs,
						completed,
						failed: switchError !== undefined,
						terminalEditors,
						editors,
						folderStatMs,
						folderStatSkipped: paradisTakeVerifiedWorkspaceFolderHits(),
						previousFolders: folders.length,
						longTasks,
						phaseLongTaskMs,
						extraAttributes,
						targetRemote: uri.scheme === Schemas.vscodeRemote,
						sourceRemote: previousUri === undefined ? undefined : previousUri.scheme === Schemas.vscodeRemote,
					}, mainLoop, statRoundTrip);
				}
			})).finally(() => {
				// 解除は**この1箇所**に集約する。ここは `notify_scope_switched` を待ち終えた後で、
				// かつ早期 return (同一URIの近道) や例外を含むどの経路も必ず通る唯一の場所。
				clearTimeout(watchdog);
				fileIoWindow.dispose();
				inputGate.dispose();
				this.setPendingSwitchKey(undefined);
			}));
			switchBody = switching;

			// スロットは時間で必ず手放す。**ここでロールバックを走らせないこと** (定数のコメント参照)。
			// 棄却は素通しする: `raceTimeout` は元の promise にハンドラを繋いだままなので、
			// 締め切り後に届いた失敗が未処理の rejection になることもない。
			return raceTimeout(switching, ParadisWorkspaceSwitchService.SWITCH_SLOT_TIMEOUT_MS, () => {
				this.logService.error(`[ParadisWorkspaceSwitch] Releasing the switch queue slot; the switch to ${stateKey} is still running after ${ParadisWorkspaceSwitchService.SWITCH_SLOT_TIMEOUT_MS}ms`);
			});
		});

		// **呼び出し側には本体の完了を返す。** 上の締め切りが解放するのは Sequencer のスロットだけで、
		// 「解決＝切り替えが成立した」という契約は変えない。ここを `queued` のまま返すと、締め切りで
		// 解決した回に未成立のまま後続処理が走る。
		return this.trackShutdownOperation(queued.then(() => switchBody ?? Promise.resolve()));
	}

	/**
	 * `updateFolders` の後、folders が行き先の1つだけになっているかを確かめる。違えば投げる。
	 *
	 * 比べ方は URI の同一性サービス (`IUriIdentityService.extUri`) に揃える。`.code-workspace` へ
	 * 書いて読み直した URI は別インスタンスなので、表記の揺れで切り替えが常に失敗する、という
	 * 壊れ方だけは避ける。
	 */
	private assertFoldersUpdatedTo(stateKey: string, uri: URI): void {
		const updatedFolders = this.contextService.getWorkspace().folders;
		if (updatedFolders.length === 1 && this.uriIdentityService.extUri.isEqual(updatedFolders[0].uri, uri)) {
			return;
		}
		this.logService.error(`[ParadisWorkspaceSwitch] Workspace folders did not change to ${uri.toString()} (now: ${updatedFolders.map(folder => folder.uri.toString()).join(', ') || 'none'}); rolling back`);
		throw new Error(localize(
			'paradis.workspaceSwitch.foldersNotUpdated',
			// allow-any-unicode-next-line
			"ワークスペースのファイルを保存できなかった可能性があるため、「{0}」への切り替えを取りやめ、元のスペースに戻しました。ディスクの空き容量を確かめてから、もう一度切り替えてください。",
			this.switchDisplayName(stateKey, uri)));
	}

	private trackSwitchBody(operation: Promise<void>): Promise<void> {
		this._activeSwitchBodies.add(operation);
		// The returned promise settles only after deleting the body, so the next Sequencer callback
		// cannot mistake a just-completed predecessor for a still-running one.
		return operation.finally(() => this._activeSwitchBodies.delete(operation));
	}

	private trackShutdownOperation<T>(operation: Promise<T>): Promise<T> {
		const tracked = operation.then(() => undefined, () => undefined);
		this._shutdownOperations.add(tracked);
		void tracked.then(() => this._shutdownOperations.delete(tracked));
		return operation;
	}

	/**
	 * 切り替えが所定時間で終わらなかったときの最終手段。
	 *
	 * **ロールバックはしない。** 止まっている区間の多くは `updateFolders` のようなキャンセル
	 * 不能な状態変更で、後から完了しうる。ここで元へ戻しにいくと、遅れて完了した本体と競合して
	 * folders が不定になる — 「切り替わらない」より確実に悪い壊れ方になる。
	 * やることは2つだけ: 入力ゲートを降ろして操作を返し、止まっている事実をユーザーへ伝える。
	 */
	private onSwitchWatchdogFired(stateKey: string, uri: URI, inputGate: IDisposable): void {
		// 自分が立てたゲートだけを降ろす。世代が進んでいれば (次の切り替えが始まっていれば)
		// このハンドルは何もしない。
		inputGate.dispose();
		// **`_pendingSwitchKey` は降ろさない。** 切り替えはまだ走っており行き先も変わっていないので、
		// 一覧のチェックは行き先を指したままが正しい。ここで降ろすと「終わったように見えるのに
		// 実際は進行中」という、この機能が消したかった誤認を自分で作る。
		this.logService.error(`[ParadisWorkspaceSwitch] Switch to ${stateKey} has not completed within ${ParadisWorkspaceSwitchService.SWITCH_WATCHDOG_MS}ms`);
		this.notificationService.warn(localize(
			'paradis.workspaceSwitch.stuck',
			// allow-any-unicode-next-line
			"「{0}」への切り替えに時間がかかっています。まだ処理中のため表示は前のスペースのままかもしれませんが、ターミナルの入力は使えるようにしました。作業中のスペースを確かめてから入力してください。",
			this.switchDisplayName(stateKey, uri)));
	}

	/** 切り替えの要求より前の、最後の削除からの経過。要求の後に消したものは数えない。 */
	private lastDeleteAgoMs(requestedAt: number): Record<ParadisFileIoSide, number | undefined> {
		const ago = (at: number | undefined) => at === undefined || at > requestedAt ? undefined : requestedAt - at;
		return { remote: ago(this._lastDeleteAt.remote), local: ago(this._lastDeleteAt.local) };
	}

	/**
	 * 遅かった切り替え（クリックから終わるまで 2 秒超）を、ウィンドウのログに 1 行で残す。
	 * Sentry が上限で使えない間も原因を追えるようにするため。投げない。
	 * 記録の組み立て（ファイル IPC の集計など）も投げうるので、ここの try の中で行う。
	 */
	private logSlowSwitch(buildSample: () => IParadisSlowSwitchSample): void {
		try {
			const sample = buildSample();
			if (paradisShouldLogSlowSwitch(sample)) {
				this.logService.warn(paradisFormatSlowSwitchLog(sample));
			}
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to log a slow space switch', error);
		}
	}

	/** 締め切りの警告のときに、いまどの段階で止まっているかとファイル IPC の様子を残す。投げない。 */
	private logStuckSwitch(progress: { readonly phase?: string; readonly phaseStartedAt?: number; readonly phaseMs: Readonly<Record<string, number>> }, fileIoWindow: IParadisFileIoWindow, requestedAt: number): void {
		try {
			const now = Date.now();
			this.logService.warn(paradisFormatStuckSwitchLog({
				elapsedMs: now - requestedAt,
				phase: progress.phase,
				phaseElapsedMs: progress.phase !== undefined && progress.phaseStartedAt !== undefined ? now - progress.phaseStartedAt : undefined,
				phaseMs: progress.phaseMs,
				io: fileIoWindow.summarize(),
				lastDeleteAgoMs: this.lastDeleteAgoMs(requestedAt),
			}));
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to log a stuck space switch', error);
		}
	}

	/** 進行表示と警告で見せるスペース名。登録済みなら付けた名前、そうでなければフォルダ名。 */
	private switchDisplayName(stateKey: string, uri: URI): string {
		return this._repositories.find(repository => repository.id === stateKey)?.name ?? basename(uri);
	}

	/**
	 * 切り替えの進行をステータスバーに出す。**モーダルにはしない**: 切り替えがハングしたときに
	 * ユーザーをダイアログへ閉じ込めるのが最悪の挙動になるため、出っぱなしで済む表示に留める。
	 * `ProgressLocation.Window` はコマンドを持たない場合 SILENT 通知として扱われ、トーストを
	 * 出さずステータスバーにだけ現れる (`progressService.ts` の `withProgress`)。
	 *
	 * `delay` はローカルの一瞬で終わる切り替えでちらつかせないためのもの。upstream の
	 * `IProgressWindowOptions` には宣言が無いが、実際に受けるのは `withNotificationProgress`
	 * なので尊重される (既定の 150ms を上書きしている)。
	 *
	 * **`withProgress` には決して拒否しない promise を渡すこと。** upstream は渡された promise から
	 * 派生させた `.finally()` を捨てており (`progressService.ts:227`)、進行表示の実体も catch の無い
	 * 即時実行 async (`:417-434`) なので、拒否をそのまま渡すと**1回の失敗で未処理の rejection が
	 * 2本**上がる。ハーネスのスタブは素通しなのでテストには出ないが、本番では Sentry に載る。
	 * そこで結果をいったん受け止め、`withProgress` の外で投げ直す。
	 */
	private withSwitchProgress<T>(stateKey: string, uri: URI, run: () => Promise<T>): Promise<T> {
		const name = this.switchDisplayName(stateKey, uri);
		let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };
		return this.progressService.withProgress({
			location: ProgressLocation.Window,
			// allow-any-unicode-next-line
			title: localize('paradis.workspaceSwitch.switchingProgress', "{0} に切り替えています…", name),
			delay: ParadisWorkspaceSwitchService.SWITCH_PROGRESS_DELAY_MS,
		}, async () => {
			try {
				outcome = { ok: true, value: await run() };
			} catch (error) {
				outcome = { ok: false, error };
			}
		}).then(() => {
			if (outcome.ok) {
				return outcome.value;
			}
			throw outcome.error;
		});
	}

	private async runSwitchCompletionParticipants(stateKey: string): Promise<void> {
		for (const participant of [...this._switchCompletionParticipants]) {
			try {
				await participant(stateKey);
			} catch (error) {
				this.logService.error('[ParadisWorkspaceSwitch] Switch completion participant failed', error);
			}
		}
	}

	/**
	 * 切り替え1回ぶんのフェーズ内訳を Sentry へ1本で送る。
	 *
	 * 子spanに分けないのは、renderer の Sentry SDK に AsyncContextStrategy が無く、`await` を
	 * 跨ぐと active span を見失うため。親に繋がらない子spanは独立したトランザクションになり、
	 * それぞれ別々にサンプリング抽選を受ける（本番で1件も届かなかった一因）。数値を自分で
	 * 持ち回れば実行文脈にも await の位置にも依存しない。
	 *
	 * 到達しなかったフェーズはキーごと落とす。`-1` のようなセンチネルを送ると `avg()` が黙って歪む。
	 *
	 * **ここで投げないこと。** 呼び出し元は切り替えの `finally` で、park 済みターミナルや
	 * SCM 下書きの復元と同じ経路にいる。計測の失敗で復元を巻き込むのは割に合わない。
	 */
	/**
	 * main の stat の往復を 3 つに割るための計測 (M4)。切り替え先の stat と同時に、同じフォルダを
	 * main から stat させる。**手元のフォルダだけ** (SSH の接続先のフォルダは main を通らない)。
	 * 投げない。
	 */
	private probeMainStat(probe: IParadisMainLoadService | undefined, uri: URI): Promise<IParadisStatRoundTrip | undefined> {
		if (probe === undefined || uri.scheme !== Schemas.file) {
			return Promise.resolve(undefined);
		}
		const sentAt = Date.now();
		return probe.probeStat(uri.toJSON()).then(
			reply => reply === undefined ? undefined : paradisSplitStatRoundTrip(sentAt, reply, Date.now()),
			() => undefined,
		);
	}

	/**
	 * main の要約と stat の往復の分割が届くのを待ってから、切り替えの計測を送る。待つのは計測の
	 * 送信だけで、切り替えは既に終わっている。main が詰まって答えないときも、締め切りで送る
	 * (main の数値だけ欠ける)。
	 */
	private async recordSwitchPhasesWithMainLoad(
		sample: Parameters<ParadisWorkspaceSwitchService['recordSwitchPhases']>[0],
		mainLoop: Promise<IParadisMainLoopWindowSummary | undefined> | undefined,
		statRoundTrip: Promise<IParadisStatRoundTrip | undefined>,
	): Promise<void> {
		const [loop, stat] = await Promise.all([
			mainLoop === undefined ? undefined : raceTimeout(mainLoop, ParadisWorkspaceSwitchService.MAIN_LOAD_RESULT_TIMEOUT_MS),
			raceTimeout(statRoundTrip, ParadisWorkspaceSwitchService.MAIN_LOAD_RESULT_TIMEOUT_MS),
		]);
		this.recordSwitchPhases({ ...sample, mainLoop: loop, statRoundTrip: stat });
	}

	/** main の計測結果を待つ上限。これを過ぎたら main の数値を欠いたまま送る。 */
	private static readonly MAIN_LOAD_RESULT_TIMEOUT_MS = 10_000;

	/**
	 * 長いタスクを段階ごとに数える区間 (`timePhase` の名前)。送る名前は `safe_<段階>_longtask_ms`。
	 * **名前に sensitiveFields の語 (terminal・session・env 等) を含む段階を足さないこと**
	 * (部分一致で値が消える。`park_terminals` だけは Sentry の safeFields に完全な名前で載せてある)。
	 * 同期の区間 (`timeSyncPhase`) は 1 つのタスクの中で終わり、長いタスクはその後で数えられるので、差が常に 0 になる。足さない。
	 */
	private static readonly LONG_TASK_PHASES: ReadonlySet<string> = new Set([
		'apply_working_set',
		'restore_live_early',
		'verify_folder_wait',
		'update_folders',
	]);

	/**
	 * 長いフレームを区分ごとに数える区間 (`paradisLongFrameMonitor.ts`)。送る名前は
	 * `safe_<段階>_busy_<区分>_ms`。本番で renderer の待ちが伸びていた 2 つだけ。
	 */
	private static readonly LONG_FRAME_PHASES: ReadonlySet<string> = new Set([
		'verify_folder_wait',
		'update_folders',
	]);

	private recordSwitchPhases(sample: {
		readonly startedAt: number;
		/** 締めた時点の合計。無ければ今の時刻から出す。 */
		readonly totalMs?: number;
		readonly phaseMs: Record<string, number>;
		readonly completed: boolean;
		readonly failed: boolean;
		readonly terminalEditors: number;
		readonly editors: number;
		readonly folderStatMs: number | undefined;
		readonly folderStatSkipped: number;
		readonly previousFolders: number;
		readonly longTasks?: IParadisLongTaskSummary;
		/** 段階ごとの renderer の長いタスクの合計 (ms)。測れた段階だけ。 */
		readonly phaseLongTaskMs?: Record<string, number>;
		/**
		 * `update_folders_write` の内訳・ファイル IPC の往復・長いフレームの区分・変更通知の数。
		 * 送る直前に `paradisSafeSwitchAttributes` で `safe_` の数値だけに絞る。
		 */
		readonly extraAttributes?: Record<string, number>;
		/** 切り替え先が SSH の接続先のフォルダか。 */
		readonly targetRemote?: boolean;
		/** 切り替え元が SSH の接続先のフォルダか。切り替え元が無い (初回) なら undefined。 */
		readonly sourceRemote?: boolean;
		readonly mainLoop?: IParadisMainLoopWindowSummary;
		readonly statRoundTrip?: IParadisStatRoundTrip;
	}): void {
		try {
			const durations: Record<string, number> = {};
			for (const [phase, ms] of Object.entries(sample.phaseMs)) {
				durations[`safe_${phase}_ms`] = ms;
			}
			// main の混雑 (M1〜M4)。**項目名に sensitiveFields の語 (token・session・command・
			// terminal・env 等) を含めないこと**。部分一致でサーバ側に消される
			// (メモ para-code-sentry-instrumentation-pitfalls の 1)。測れなかった項目は送らない
			// (0 を送ると「速かった」と区別がつかない)。
			const mainLoad: Record<string, number> = {};
			if (sample.mainLoop !== undefined) {
				mainLoad.safe_main_loop_p50_ms = sample.mainLoop.p50Ms;
				mainLoad.safe_main_loop_p99_ms = sample.mainLoop.p99Ms;
				mainLoad.safe_main_loop_max_ms = sample.mainLoop.maxMs;
				if (sample.mainLoop.busyPct !== undefined) {
					mainLoad.safe_main_busy_pct = sample.mainLoop.busyPct;
				}
				// Mac 全体の負荷 (切り替えを始めた時点)。main の返事に相乗りしている。
				// 1 分平均なので、コア数で割って「CPU が足りていたか」を読む。
				if (sample.mainLoop.hostLoad !== undefined) {
					mainLoad.safe_host_load_avg_1m = sample.mainLoop.hostLoad.loadAvg1m;
					mainLoad.safe_host_cpu_count = sample.mainLoop.hostLoad.cpuCount;
				}
			}
			if (sample.longTasks !== undefined) {
				mainLoad.safe_longtask_count = sample.longTasks.count;
				mainLoad.safe_longtask_total_ms = sample.longTasks.totalMs;
				mainLoad.safe_longtask_max_ms = sample.longTasks.maxMs;
			}
			for (const [phase, ms] of Object.entries(sample.phaseLongTaskMs ?? {})) {
				mainLoad[`safe_${phase}_longtask_ms`] = ms;
			}
			if (sample.statRoundTrip !== undefined) {
				mainLoad.safe_stat_probe_to_main_ms = sample.statRoundTrip.toMainMs;
				mainLoad.safe_stat_probe_in_main_ms = sample.statRoundTrip.mainMs;
				mainLoad.safe_stat_probe_fs_ms = sample.statRoundTrip.fsMs;
				mainLoad.safe_stat_probe_back_ms = sample.statRoundTrip.backMs;
			}
			runInParadisSpan('workspaceSwitch', 'phases', {
				safe_total_ms: sample.totalMs ?? Date.now() - sample.startedAt,
				...mainLoad,
				...paradisSafeSwitchAttributes(sample.extraAttributes ?? {}),
				...durations,
				safe_completed: sample.completed,
				// 失敗した切り替えは分布を歪めるので、集計時に分けられるようにしておく。
				safe_failed: sample.failed,
				// 負荷の指標。フェーズの伸びと突き合わせるために同じイベントへ載せる。
				safe_terminal_editors: sample.terminalEditors,
				safe_editors: sample.editors,
				// フォルダ1つの stat の実測。upstream の重複 stat を飛ばしたぶん、
				// `update_folders_write` からこの値と同じだけ消えているはず。
				// **センチネルを送らない**（この関数の doc のとおり、`-1` は avg() を黙って歪める）。
				...(sample.folderStatMs !== undefined ? { safe_folder_stat_ms: sample.folderStatMs } : {}),
				// **これが 0 なら最適化は空振りしている。** 台帳のキーは URI の生文字列で、
				// upstream 側が見る URI は再構成された別インスタンスなので、一致しなければ
				// 安全側に無言で倒れる。時間の差だけ見ていても空振りに気付けない。
				safe_folder_stat_skipped: sample.folderStatSkipped,
				// `update_folders_write` は p50 85ms に対し p95 761ms で、**常に遅いのではなく
				// 時々非常に遅い**。書き換えるフォルダ数が裾の説明になるかを見るために載せる
				// （なるなら .code-workspace の書き込み量、ならないなら reload() 側が疑わしい）。
				safe_previous_folders: sample.previousFolders,
				// ローカルか SSH か (1 = SSH の接続先)。遅い回が SSH に偏っていないかを分ける。
				// 接続先の名前は送らない。
				...(sample.targetRemote !== undefined ? { safe_target_remote: sample.targetRemote ? 1 : 0 } : {}),
				...(sample.sourceRemote !== undefined ? { safe_source_remote: sample.sourceRemote ? 1 : 0 } : {}),
			}, () => { });
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to record switch phases', error);
		}
	}

	/**
	 * 切り替え先がディレクトリであることを先に確かめ、確認できた場合だけ台帳へ登録する。
	 *
	 * 確認できなかった場合 (ファイルを指している / stat が失敗した) は**登録しない**。upstream 側が
	 * 従来どおり自分で stat し、それぞれの分岐へ進む。つまりこの先行実行は判定を置き換えるのでは
	 * なく、判定のタイミングを本流の外へ動かすだけ。
	 */
	private async verifyTargetFolder(uri: URI): Promise<number> {
		const startedAt = Date.now();
		try {
			const stat = await this.fileService.stat(uri);
			if (stat.isDirectory) {
				paradisMarkVerifiedWorkspaceFolder(uri.toString());
			}
		} catch (error) {
			// 確認できなければ upstream の stat に委ねる。ここで投げると切り替えごと失敗する。
		}
		// **これは切り替えを遅くしない**（本流の外で先行実行しており、待ち時間は
		// `verify_folder_wait` として別に測っている。実測 p50 は 0ms）。
		// ここで測るのは「フォルダ1つの stat が今この環境で何ms かかるか」そのもの。
		// **切り替えごとのローカルへ持たせること。** インスタンスに置くと、先行 stat の解決前に
		// 失敗した切り替えで前回の値（＝別スペース・別ボリュームの数字）を今回の値として送る。
		return Date.now() - startedAt;
	}

	private setActiveEntry(stateKey: string, uri: URI): void {
		this._retiredScopeKeys.delete(stateKey);
		this._activeEntry = { stateKey, uri: uri.toString() };
		this.storageService.store(PARADIS_WORKSPACE_ACTIVE_ENTRY_STORAGE_KEY, JSON.stringify(this._activeEntry), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private clearActiveEntry(): void {
		this._activeEntry = undefined;
		this.storageService.remove(PARADIS_WORKSPACE_ACTIVE_ENTRY_STORAGE_KEY, StorageScope.WORKSPACE);
	}

	private loadActiveEntry(): ISerializedActiveEntry | undefined {
		const raw = this.storageService.get(PARADIS_WORKSPACE_ACTIVE_ENTRY_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return undefined;
		}
		try {
			return JSON.parse(raw);
		} catch {
			return undefined;
		}
	}

	private saveWorkingSetFor(stateKey: string, excludedEditors: readonly EditorInput[] = []): void {
		const previousWorkingSet = this._workingSets.get(stateKey);
		if (this.editorGroupsService.mainPart.groups.some(group => !group.isEmpty)) {
			// 数えるのは working set を保存する**前**。`getInputFromResource` は未登録の resource で
			// 投げる API なので、保存の後に数えると「新しいハンドルと古い数」が組になって残る。
			// その組で復元すると、端末を含む working set を索引なしで復元する経路が開く。
			// 数えられなかった場合は台帳から消して「不明」にし、索引を引く側へ倒す。
			//
			// 除外された入力 (retain 中＝子プロセス実行中の端末) は working set に載らないので、
			// 復元時に索引を引く相手にもならない。数えるのは実際に載るものだけ。
			let terminalCount: number | undefined;
			let restoreNonces: ReadonlySet<string> | undefined;
			try {
				const terminalInstances = this.terminalEditorService.instances
					.filter(instance => {
						const input = this.terminalEditorService.getInputFromResource(instance.resource);
						if (excludedEditors.includes(input)) {
							return false;
						}
						const group = this.editorGroupsService.groups.find(candidate => candidate.contains(input));
						return group !== undefined && this.editorGroupsService.getPart(group) === this.editorGroupsService.mainPart;
					});
				terminalCount = terminalInstances.length;
				const terminalNonces = terminalInstances.map(instance => paradisTerminalIdentityNonce(instance.shellIntegrationNonce));
				if (terminalNonces.every((nonce): nonce is string => nonce !== undefined)
					&& new Set(terminalNonces).size === terminalNonces.length) {
					restoreNonces = new Set(terminalNonces);
				}
			} catch (error) {
				this.logService.warn('[ParadisWorkspaceSwitch] Failed to count terminal editors for the working set', error);
			}
			// working set に載せない生きた端末の置き場所は、working set と同じ瞬間に控える (グループの id が揃う)。
			// 入力はまだグループに残っている (外すのは保存の後)。
			const livePlacements = this.collectLiveTerminalEditorPlacements(stateKey, excludedEditors);
			const workingSet = this.editorGroupsService.saveWorkingSet(`paradis-workspace:${stateKey}`, {
				excludeEditors: excludedEditors,
				includeAuxiliaryWindows: false
			});
			this._workingSets.set(stateKey, workingSet);
			this._workingSetEndedNonces.delete(stateKey);
			this.storeTerminalEditorPlacements(stateKey, livePlacements);
			if (restoreNonces === undefined) {
				this._workingSetRestoreNonces.delete(stateKey);
			} else {
				this._workingSetRestoreNonces.set(stateKey, restoreNonces);
			}
			if (terminalCount === undefined) {
				this._workingSetTerminals.delete(stateKey);
			} else {
				this._workingSetTerminals.set(stateKey, terminalCount);
			}
			if (previousWorkingSet) {
				// 新しいスナップショットが確定してから古いものを捨てる。保存失敗時も、
				// 直前に成功した Working Set を失わないため。
				this.editorGroupsService.deleteWorkingSet(previousWorkingSet);
			}
		} else if (previousWorkingSet) {
			this.storeTerminalEditorPlacements(stateKey, undefined);
			this.editorGroupsService.deleteWorkingSet(previousWorkingSet);
			this._workingSets.delete(stateKey);
			this._workingSetTerminals.delete(stateKey);
			this._workingSetTerminalNonces.delete(stateKey);
			this._workingSetRestoreNonces.delete(stateKey);
			this._workingSetEndedNonces.delete(stateKey);
		}
		this.saveWorkingSets();
	}

	/**
	 * working set に載せない生きたエディタの端末 (子プロセスが動いているもの) の置き場所。
	 *
	 * 置き場所はメモリの預け先にしか残らないので、ウィンドウを閉じると失う。閉じた後に開き直すと、
	 * 端末は起動時の孤児の取り戻しでスペースへ戻るが、どこに開くかの手掛かりが無い。その手掛かりを
	 * ここで控える (`paradisTerminalEditorPlacement.ts`)。持ち主が別のスペースの端末は、そのスペースの
	 * 預け先へ回るので控えない (このスペースの working set のグループを指しても意味が無い)。
	 */
	private collectLiveTerminalEditorPlacements(stateKey: string, excludedEditors: readonly EditorInput[]): Map<string, IParadisTerminalEditorPlacement> {
		const placements = new Map<string, IParadisTerminalEditorPlacement>();
		for (const editor of excludedEditors) {
			const instance = this.terminalInstanceForEditor(editor);
			if (instance === undefined) {
				continue;
			}
			const owner = this.availableOwnerScope(instance);
			const nonce = paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
			const group = this.editorGroupsService.mainPart.groups.find(candidate => candidate.contains(editor, { strictEquals: true }));
			if ((owner !== undefined && owner !== stateKey) || nonce === undefined || group === undefined || placements.has(nonce)) {
				continue;
			}
			placements.set(nonce, {
				groupId: group.id,
				index: group.getIndexOfEditor(editor),
				active: group.activeEditor === editor,
				pinned: group.isPinned(editor),
				sticky: group.isSticky(editor),
			});
		}
		return placements;
	}

	/** スペースの置き場所の台帳を書き換える。undefined か空なら消す。書けなければ台帳ごと消す (古い置き場所を残さない)。 */
	private storeTerminalEditorPlacements(stateKey: string, placements: ReadonlyMap<string, IParadisTerminalEditorPlacement> | undefined): void {
		const current = this.storageService.get(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE);
		if (current === undefined && (placements === undefined || placements.size === 0)) {
			return;
		}
		const raw = paradisUpdateTerminalEditorPlacements(current, stateKey, placements);
		if (raw === undefined) {
			this.logService.warn('[ParadisWorkspaceSwitch] The terminal editor placements did not fit in storage; forgetting them');
			this.storageService.remove(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}
		this.storageService.store(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/**
	 * 切り替え元のメインのエディタエリアにあるターミナルを、入力から切り離して park する。
	 *
	 * captureScope が retain 済みの入力 (子プロセス実行中の端末 = closeHandler が確認を
	 * 要求する入力) は対象外とする。retain された入力は close 時も terminalEditorService の
	 * 一覧に残り続け (terminalEditorService.ts の PARA-PATCH)、restoreScope の再アタッチで
	 * そのまま復帰する。ここで detachInstance すると retain 中の入力を dispose してしまい
	 * 復元経路が壊れる上、park 台帳と一覧の二重管理になる。
	 */
	private parkTerminalEditorsFor(pass: 'first' | 'late' | 'last', stateKey: string, onParked?: (instance: ITerminalInstance) => void, scopeFor?: (instance: ITerminalInstance) => string, skip?: (instance: ITerminalInstance) => boolean): void {
		const parked: string[] = [];
		for (const instance of this.parkableTerminalEditors()) {
			if (skip?.(instance)) {
				continue;
			}
			const parkKey = scopeFor?.(instance) ?? stateKey;
			// 持ち主が分からず切り替え元へ落ちたかどうかも控える (`ownerParkScope` の `?? previousKey`)。
			// 持ち主の判定は park の前に取る (park した後は所属の引き方が変わりうる)。
			const ownerUnknown = scopeFor !== undefined && this.availableOwnerScope(instance) === undefined;
			if (paradisParkTerminalEditorInstance(instance, parkKey)) {
				onParked?.(instance);
				this.terminalEditorService.detachInstance(instance);
				parked.push(paradisParkLogEntry(instance.shellIntegrationNonce, parkKey, stateKey, ownerUnknown));
			}
		}
		if (parked.length > 0) {
			this.logService.info(`[ParadisWorkspaceSwitch] parked ${parked.length} terminal editor(s) leaving ${paradisLogSpaceKey(stateKey)} (${pass} pass): ${parked.join(', ')}`);
		}
	}

	/** メインのエディタ領域にあるエディタのターミナル (retain 済みのものも含む)。 */
	private mainAreaTerminalEditors(): ITerminalInstance[] {
		return this.terminalEditorService.instances.filter(instance => {
			const input = this.terminalEditorService.getInputFromResource(instance.resource);
			const containingGroup = this.editorGroupsService.groups.find(group => group.contains(input));
			return containingGroup !== undefined && this.editorGroupsService.getPart(containingGroup) === this.editorGroupsService.mainPart;
		});
	}

	private parkableTerminalEditors(): ITerminalInstance[] {
		return this.terminalEditorService.instances.filter(instance => {
			// どのスペースにも属さないターミナル（Bot）は退避しない。切り替えが外して持ち越す
			if (paradisIsTerminalSpaceFree(instance.instanceId)) {
				return false;
			}
			const input = this.terminalEditorService.getInputFromResource(instance.resource);
			if (this.editorGroupsService.isEditorInputRetained?.(input)) {
				return false;
			}
			// input.group はキャッシュで detach 後に古い値が残り得るため、実際に入力を
			// 含むグループを検索して補助ウィンドウ所属を判定する
			const containingGroup = this.editorGroupsService.groups.find(group => group.contains(input));
			return !containingGroup || this.editorGroupsService.getPart(containingGroup) === this.editorGroupsService.mainPart;
		});
	}

	/**
	 * 最初の park ループの後に、まだエディタに残っているターミナルを park し直す。
	 *
	 * PTY ID が未確定の端末は PTY の起動を、別のスペースへ開いている途中の端末は開き終わるのを
	 * 待ってから park する。待ちには上限を付ける（詰まった端末1本のために切り替え全体を止めない）。
	 * 上限を過ぎても ID が無い端末は従来どおり適用で閉じられる。
	 */
	private async parkLateTerminalEditors(previousKey: string): Promise<void> {
		const waits: Promise<unknown>[] = [];
		for (const instance of this.parkableTerminalEditors()) {
			if (instance.isDisposed) {
				continue;
			}
			if (typeof instance.persistentProcessId !== 'number') {
				waits.push(instance.processReady);
			}
			const opening = paradisTerminalEditorOpening(instance);
			if (opening !== undefined) {
				waits.push(opening.settled);
			}
		}
		if (waits.length > 0) {
			await raceTimeout(Promise.allSettled(waits), ParadisWorkspaceSwitchService.LATE_TERMINAL_PTY_ID_TIMEOUT_MS);
		}
		this.parkTerminalEditorsFor('late', previousKey, undefined, instance => this.ownerParkScope(instance, previousKey));
	}

	/**
	 * 切り替え元のエディタの端末の park 先 (3 回の park ループすべて)。切り替えの最中に作られて別のスペースへ
	 * 開いている途中の端末や、別のスペースへ割り当て済みの端末を切り替え元へ入れると、タブが行き先の
	 * スペースに出ず、切り替え元を削除したときに巻き添えで閉じられる。持ち主が今もあるスペースだと
	 * 分かればそちらへ、分からなければ切り替え元へ入れる。
	 *
	 * 判定は `captureScope` が切り替え元の working set から外す端末 (`liveEditorOwner`) と同じ
	 * `availableOwnerScope` に揃えること。食い違うと、working set に載らないのに切り替え元へ park される
	 * 端末 (戻っても出ない) や、working set に載ったまま別のスペースへ park される端末 (戻ると余分なタブが出る) ができる。
	 */
	private ownerParkScope(instance: ITerminalInstance, previousKey: string): string {
		return this.availableOwnerScope(instance) ?? previousKey;
	}

	/**
	 * どのスペースにも属さないタブ（Bot の会話のペインと、眠った Bot の会話）を、メインのエディタ領域から外して握る。外したタブは
	 * 切り替え元の working set にも預け先にも載らず、退避（park）もされない。同期で済ませる（直後の `captureScope` が
	 * 同じ画面を読むため）。
	 *
	 * 置き場所も控える。そのタブだけのグループ（分割の片側）なら、どちらの端の側だったかを控え、着いた先でも同じ側に分割して
	 * 開き直す。ほかのタブと同じグループにあったなら、着いた先の今のグループの後ろへ入れる（開いていたファイルの上に被せない）。
	 */
	private carrySpaceFreeEditors(): void {
		if (!this.editorGroupsService.retainEditor) {
			return;
		}
		this.releaseSettledStrandedSpaceFreeEditors();
		const mainPart = this.editorGroupsService.mainPart;
		const mainGroups = mainPart.getGroups(GroupsOrder.GRID_APPEARANCE);
		// どのスペースにも属さないターミナルのタブと、どのスペースにも属さない種類のタブ（眠った Bot の会話）
		const editors = new Set<EditorInput>();
		for (const instance of this.terminalEditorService.instances) {
			if (!instance.isDisposed && paradisIsTerminalSpaceFree(instance.instanceId)) {
				editors.add(this.terminalEditorService.getInputFromResource(instance.resource));
			}
		}
		for (const group of mainGroups) {
			for (const editor of group.editors) {
				if (paradisIsSpaceFreeEditor(editor)) {
					editors.add(editor);
				}
			}
		}
		const activeGroup = this.editorGroupsService.activeGroup;
		const carriable = [...editors].filter(editor => !this.editorGroupsService.isEditorInputRetained?.(editor));
		const placements = new Map<EditorInput, { readonly group: IEditorGroup; readonly side: GroupDirection | undefined }>();
		for (const editor of carriable) {
			const group = mainGroups.find(candidate => candidate.contains(editor, { strictEquals: true }));
			if (group === undefined || !group.detachEditor) {
				continue;
			}
			// グループのタブが全部持ち越すタブなら、分割の片側として控える（グループが 1 つだけなら側は無い）
			const alone = mainGroups.length > 1 && group.editors.every(candidate => carriable.includes(candidate));
			const horizontal = mainPart.orientation === GroupOrientation.HORIZONTAL;
			const first = mainGroups.indexOf(group) === 0;
			const side = !alone ? undefined : first ? (horizontal ? GroupDirection.LEFT : GroupDirection.UP) : (horizontal ? GroupDirection.RIGHT : GroupDirection.DOWN);
			placements.set(editor, { group, side });
		}
		for (const [editor, { group, side }] of placements) {
			this._carriedSpaceFreeEditors.push({
				editor,
				sideGroupId: side !== undefined ? group.id : undefined,
				side,
				index: group.getIndexOfEditor(editor),
				active: group.activeEditor === editor,
				activeGroup: group === activeGroup,
				pinned: group.isPinned(editor),
			});
			this._carriedSpaceFreeRetentions.set(editor, this.editorGroupsService.retainEditor(editor));
			group.detachEditor!(editor);
		}
		// 持ち出して空にした分割の片側は閉じる（`workbench.editor.closeEmptyGroups` が切ってあると残り、切り替えのたびに空の
		// グループが増える）。閉じるのはここで空にしたグループだけ。利用者が自分で空にしておいたグループには触らない
		for (const { group, side } of new Set(placements.values())) {
			if (side !== undefined && group.isEmpty && mainPart.groups.includes(group) && mainPart.count > 1) {
				mainPart.removeGroup(group);
			}
		}
	}

	/**
	 * {@link carrySpaceFreeEditors} で外したタブを、今のスペースのメインのエディタ領域へ開き直してから握りを放す。開き直せなかった
	 * タブは握ったまま残す（放すと Bot のペインが終わる）。帯から開けばそのまま今の画面に出る。
	 */
	private async reopenCarriedSpaceFreeEditors(): Promise<void> {
		const carried = this._carriedSpaceFreeEditors.splice(0);
		const mainPart = this.editorGroupsService.mainPart;
		// 分割の片側にあったタブは、元のグループごとに 1 つの新しいグループへまとめる
		const sideGroups = new Map<number, IEditorGroup>();
		for (const entry of carried) {
			const retention = this._carriedSpaceFreeRetentions.get(entry.editor);
			this._carriedSpaceFreeRetentions.delete(entry.editor);
			if (entry.editor.isDisposed()) {
				retention?.dispose();
				continue;
			}
			try {
				let group: IEditorGroup;
				if (entry.side !== undefined && entry.sideGroupId !== undefined) {
					let sideGroup = sideGroups.get(entry.sideGroupId);
					if (sideGroup === undefined) {
						const ordered = mainPart.getGroups(GroupsOrder.GRID_APPEARANCE);
						const reference = entry.side === GroupDirection.LEFT || entry.side === GroupDirection.UP ? ordered[0] : ordered[ordered.length - 1];
						// 着いた画面が空のグループ 1 つだけなら、そのグループを使う（空の分割を作らない）
						sideGroup = ordered.length === 1 && reference.isEmpty ? reference : mainPart.addGroup(reference, entry.side);
						sideGroups.set(entry.sideGroupId, sideGroup);
					}
					group = sideGroup;
				} else {
					group = mainPart.activeGroup;
				}
				const ownSide = entry.side !== undefined;
				await group.openEditor(entry.editor, {
					index: ownSide ? Math.min(entry.index, group.count) : group.count,
					pinned: entry.pinned,
					// 自分の側のグループでは見ていたタブを前に出す。今のグループへ入れるときは、前に出ているファイルを隠さない
					inactive: !(ownSide && entry.active) && !(group.isEmpty),
					preserveFocus: true,
				});
				if (!group.contains(entry.editor, { strictEquals: true })) {
					throw new Error('the editor did not open');
				}
				if (ownSide && entry.active && entry.activeGroup) {
					mainPart.activateGroup(group);
				}
				retention?.dispose();
			} catch (error) {
				this.logService.error('[ParadisWorkspaceSwitch] Failed to reopen a tab that belongs to no space after the switch; keeping it alive', error);
				if (retention !== undefined) {
					this._strandedSpaceFreeRetentions.set(entry.editor, retention);
				}
			}
		}
	}

	/** 開き直せずに握っていたタブのうち、その後どこかで開かれた・終わったものの握りを放す。 */
	private releaseSettledStrandedSpaceFreeEditors(): void {
		for (const [editor, retention] of [...this._strandedSpaceFreeRetentions]) {
			if (editor.isDisposed() || this.editorGroupsService.groups.some(group => group.contains(editor, { strictEquals: true }))) {
				this._strandedSpaceFreeRetentions.delete(editor);
				retention.dispose();
			}
		}
	}

	private async applyWorkingSetFor(stateKey: string): Promise<void> {
		const workingSet = this._workingSets.get(stateKey);

		let applied = false;
		if (workingSet) {
			applied = await this.editorGroupsService.applyWorkingSet(workingSet, { preserveFocus: false, preserveAuxiliaryWindows: true });
		}
		if (!applied) {
			// working set が無い (初訪問) か、ハンドルが失効している場合は空状態から始める
			await this.editorGroupsService.applyWorkingSet('empty', { preserveFocus: false, preserveAuxiliaryWindows: true });
		}
	}

	/** 状態キー → パネル(ターミナル等)の表示状態。切り替えを跨いでパネル開閉を保つ */
	private readonly _panelVisibility = new Map<string, boolean>();
	/** 共通ターミナルを使うか（ウィンドウの起動時の値。所属の判定側と同じ値を読む）。 */
	private readonly _sharedTerminalPanel: boolean;

	private savePanelVisibilityFor(stateKey: string): void {
		this._panelVisibility.set(stateKey, this.layoutService.isVisible(Parts.PANEL_PART));
	}

	/**
	 * パネルの開閉を、パネル端末の入れ替え（完了参加者の `applyScope`）が済んだ後で戻す。
	 *
	 * 先に戻すと、パネルが開く瞬間に並んでいるのは切り替え元のグループで、行き先のグループはまだ
	 * 待避中のまま。切り替え元にパネル端末が無ければ0件に見え、upstream のターミナルビューが空の
	 * シェルを自動で1本作る（`terminalView.ts` の `_initializeTerminal`）。作られたシェルは行き先の
	 * 持ち物になり、往復のたびに1本ずつ溜まっていた。閉じる側は順番に関係なく何も作らない。
	 *
	 * ロールバック・中断した切り替えの復旧も同じ順にする。投げない（切り替えの結果を変えない）。
	 */
	private restorePanelVisibilityAfterScope(stateKey: string | undefined): void {
		if (stateKey === undefined) {
			return;
		}
		try {
			this.restorePanelVisibilityFor(stateKey);
		} catch (error) {
			this.logService.error('[ParadisWorkspaceSwitch] Failed to restore the panel visibility after a switch', error);
		}
	}

	private restorePanelVisibilityFor(stateKey: string): void {
		// 共通ターミナルの置き場を、スペースを切り替えただけで閉じたり開いたりしない。
		// 設定は起動時の値で揃える（所属の判定側 `paradisTerminalScope` と同じ）。
		if (this._sharedTerminalPanel) {
			return;
		}
		const visible = this._panelVisibility.get(stateKey);
		if (visible !== undefined) {
			this.layoutService.setPartHidden(!visible, Parts.PANEL_PART);
		}
	}

	private deleteWorkingSetFor(repositoryId: string): void {
		this.storeTerminalEditorPlacements(repositoryId, undefined);
		const existing = this._workingSets.get(repositoryId);
		if (!existing) {
			return;
		}

		this.editorGroupsService.deleteWorkingSet(existing);
		this._workingSets.delete(repositoryId);
		this._workingSetTerminals.delete(repositoryId);
		this._workingSetTerminalNonces.delete(repositoryId);
		this._workingSetRestoreNonces.delete(repositoryId);
		this._workingSetEndedNonces.delete(repositoryId);
		this.saveWorkingSets();
	}

	/**
	 * 対象リポジトリと .code-workspace ファイルの場所を信頼済みにする。
	 * マルチルートワークスペースの信頼判定は「全フォルダ + ワークスペース設定ファイル自体」
	 * (workspaceTrust.ts の getWorkspaceUris) なので、リポジトリだけ信頼しても
	 * .code-workspace の場所が未信頼だと Restricted Mode のままになる。
	 */
	private async trustUris(repositoryUri: URI): Promise<void> {
		const urisToTrust = [repositoryUri];
		const configuration = this.contextService.getWorkspace().configuration;
		if (configuration) {
			urisToTrust.push(dirname(configuration));
		}
		await this.workspaceTrustManagementService.setUrisTrust(urisToTrust, true);
	}

	/**
	 * マルチルート (WORKSPACE) 状態であることを保証する。単一フォルダ / empty 状態から
	 * updateFolders を呼ぶと upstream の createAndEnterWorkspace が新規 untitled workspace
	 * (= 新しい workspace id = 別の WORKSPACE storage) を作ってしまい、状態共有の前提が壊れるため。
	 */
	private ensureMultiRootWorkspace(): void {
		if (this.contextService.getWorkbenchState() !== WorkbenchState.WORKSPACE) {
			throw new Error('Para Code workspace switching requires a multi-root workspace');
		}
	}

	/**
	 * このウィンドウが繋がっている先を表す鍵。手元は空文字。
	 *
	 * スペースの一覧は接続先ごとに分けて共有領域へ置く。丸ごと1つの配列にすると、
	 * 手元で消したスペースが接続先のウィンドウの保存で復活してしまう。
	 */
	private get hostKey(): string {
		return this.environmentService.remoteAuthority ?? '';
	}

	private parseRepositories(raw: string | undefined): IParadisWorkspaceRepository[] {
		if (!raw) {
			return [];
		}
		try {
			const serialized: ISerializedRepository[] = JSON.parse(raw);
			return serialized.map(repository => ({
				id: repository.id,
				name: repository.name,
				uri: URI.parse(repository.uri),
				color: repository.color
			}));
		} catch {
			return [];
		}
	}

	/**
	 * このウィンドウのスペース一覧。
	 *
	 * 1ウィンドウは1つの接続先しか見られない（リモートのファイルは、その接続を持つウィンドウに
	 * しか現れない）。手元のスペースと接続先のスペースを同じ一覧に並べると、開けないものが
	 * 混ざるうえ、ウィンドウを開き直すたびに見え方が変わる。**繋がっている先のものだけ**を出す。
	 */
	private loadRepositories(): IParadisWorkspaceRepository[] {
		return this.parseRepositories(this.storageService.get(PARADIS_WORKSPACE_REPOSITORIES_STORAGE_KEY, StorageScope.WORKSPACE))
			.filter(repository => this.belongsToThisHost(repository.uri));
	}

	private saveRepositories(): void {
		const serialized: ISerializedRepository[] = this._repositories
			.filter(repository => this.belongsToThisHost(repository.uri))
			.map(repository => ({
				id: repository.id,
				name: repository.name,
				uri: repository.uri.toString(),
				color: repository.color
			}));
		this.storageService.store(PARADIS_WORKSPACE_REPOSITORIES_STORAGE_KEY, JSON.stringify(serialized), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** その場所が、このウィンドウの繋がっている先のものか。 */
	private belongsToThisHost(uri: URI): boolean {
		const host = uri.scheme === Schemas.vscodeRemote ? uri.authority : '';
		return host === this.hostKey;
	}


	/**
	 * 離れている間に、working set に載っている端末のプロセスが終わった。戻ったときに空のシェルで
	 * 開き直さないよう控えて、保存し直す。今いるスペースの端末や、working set に載っていない端末
	 * （預け先へ退避した生きた端末など）は対象外。
	 */
	private noteWorkingSetTerminalEnded(nonce: string, stateKey: string): void {
		if (stateKey === this.activeStateKey || this._workingSetRestoreNonces.get(stateKey)?.has(nonce) !== true) {
			return;
		}
		const ended = this._workingSetEndedNonces.get(stateKey);
		if (ended?.has(nonce)) {
			return;
		}
		this._workingSetEndedNonces.set(stateKey, new Set([...(ended ?? []), nonce]));
		this.saveWorkingSets();
	}

	private loadWorkingSets(): void {
		const raw = this.storageService.get(ParadisWorkspaceSwitchService.WORKING_SETS_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return;
		}

		try {
			const serialized: ISerializedWorkingSetEntry[] = JSON.parse(raw);
			for (const entry of serialized) {
				this._workingSets.set(entry.repositoryId, entry.workingSet);
				if (entry.terminalEditors !== undefined) {
					this._workingSetTerminals.set(entry.repositoryId, entry.terminalEditors);
				}
				if (Array.isArray(entry.terminalNonces)) {
					const terminalNonces = entry.terminalNonces.map(paradisTerminalIdentityNonce);
					if (terminalNonces.every((nonce): nonce is string => nonce !== undefined)
						&& new Set(terminalNonces).size === terminalNonces.length
						&& (entry.terminalEditors === undefined || entry.terminalEditors === terminalNonces.length)) {
						this._workingSetRestoreNonces.set(entry.repositoryId, new Set(terminalNonces));
						const ended = Array.isArray(entry.endedTerminalNonces)
							? entry.endedTerminalNonces.map(paradisTerminalIdentityNonce).filter((nonce): nonce is string => nonce !== undefined && terminalNonces.includes(nonce))
							: [];
						if (ended.length > 0) {
							this._workingSetEndedNonces.set(entry.repositoryId, new Set(ended));
						}
					}
				}
			}
		} catch {
			// 壊れたデータは無視 (次の切り替えで作り直される)
		}
	}

	private saveWorkingSets(): void {
		const serialized: ISerializedWorkingSetEntry[] = [];
		for (const [repositoryId, workingSet] of this._workingSets) {
			const terminalNonces = this._workingSetRestoreNonces.get(repositoryId);
			const endedTerminalNonces = terminalNonces === undefined ? undefined : this._workingSetEndedNonces.get(repositoryId);
			serialized.push({
				repositoryId,
				workingSet,
				terminalEditors: this._workingSetTerminals.get(repositoryId),
				terminalNonces: terminalNonces === undefined ? undefined : [...terminalNonces],
				...(endedTerminalNonces !== undefined && endedTerminalNonces.size > 0 ? { endedTerminalNonces: [...endedTerminalNonces] } : {}),
			});
		}
		this.storageService.store(ParadisWorkspaceSwitchService.WORKING_SETS_STORAGE_KEY, JSON.stringify(serialized), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}
