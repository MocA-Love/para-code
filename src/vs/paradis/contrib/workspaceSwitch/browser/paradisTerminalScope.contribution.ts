/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { disposableTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { BugIndicatingError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { getActiveWindow } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { TerminalExitReason, TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { IProcessDetails } from '../../../../platform/terminal/common/terminalProcess.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { ITerminalEditorService, ITerminalGroup, ITerminalGroupService, ITerminalInstance, ITerminalInstanceService, ITerminalService, TerminalConnectionState } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { ACTIVE_GROUP } from '../../../../workbench/services/editor/common/editorService.js';
import { TerminalGroupService } from '../../../../workbench/contrib/terminal/browser/terminalGroupService.js';
import { paradisRegisterTerminalCreationScopeProvider, paradisTakeTerminalCreationScopeLease } from './paradisTerminalCreationScope.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IParadisAuxiliaryWindowScopeService, IParadisTerminalScopeService, IParadisTerminalStableScopeChangeEvent, IParadisWorkspaceSwitchService, IParadisWorktreeService, ParadisBindingScope, ParadisTerminalInstanceRetirementTracker, ParadisTerminalStableScopeTracker, paradisResolveTerminalBindingScope, paradisScopeRootPath, paradisWorktreeStateKey, PARADIS_UNATTRIBUTED_TERMINAL_SCOPE } from '../common/paradisWorkspaceSwitch.js';
import { paradisWaitForProcessReady } from '../../../common/paradisProcessReady.js';
import { IParadisScopedTerminalInstanceLike, IParadisTerminalScopeRoot, paradisCollectRetiringTerminalInstanceIds, paradisLookupInstanceScope, paradisMergePersistentProcessScopesForStorage, paradisParseTerminalProcessScopeStorage, paradisPartitionPersistentProcessScopesByKnownScope, paradisPrunePersistentProcessScopes, paradisRecordInstanceScopes, paradisRecordPersistentProcessScopes, paradisResolveInitialCwdScope, paradisShouldMoveGuessedScopeToCwdScope, paradisResolveTerminalScopeCandidate, paradisShouldParkUnattributedGroup, paradisRestorePersistentProcessScope, paradisRetireInstanceScope, paradisRetireTerminalScope, paradisSerializeTerminalProcessScopeStorage } from '../common/paradisTerminalProcessScope.js';
import { IParadisTerminalNonceScopeDisagreement, paradisLookupProcessDetailScope, paradisMigrateProcessScopesToNonceScopes, paradisProcessDetailScopeLookupId, paradisParseTerminalNonceScopeStorage, paradisPruneNonceScopes, paradisResolveNonceScope, paradisRetireScopeFromNonceScopeStorage, paradisSerializeTerminalNonceScopeStorage } from '../common/paradisTerminalNonceScope.js';
import { ParadisPtyAdoptionState, paradisOrphanListingIsComplete, paradisPtyAdoptionState } from '../../ptyDaemon/common/paradisPtyHandover.js';
import { onDidMarkTerminalSpaceFree, paradisIsTerminalSpaceFree } from './paradisSpaceFreeTerminals.js';
import { paradisGetParkedTerminalEditorStateKey, paradisIsOrphanTerminalRevivalComplete, paradisListParkedTerminalEditorInstances, paradisMarkOrphanTerminalRevivalComplete, paradisParkTerminalEditorInstance, paradisRegisterParkedTerminalGroupProbe, paradisRegisterTerminalEditorOwnerProbe, paradisUnparkTerminalEditorInstance, paradisTakeParkedTerminalEditorInstancesForScope } from './paradisTerminalEditorPark.js';
import { IParadisTerminalOrphanPty, paradisDuplicatedNonces, paradisOrphanAttachTarget, paradisRegisterTerminalReviveIndexSource, paradisTerminalRestoreStateKey } from './paradisTerminalEditorRevive.js';
import { ParadisTerminalInstanceRecords } from './paradisTerminalInstanceRecords.js';
import { paradisTerminalIdentityNonce } from '../../mobileRelay/common/paradisTerminalPersistence.js';
import { setParadisSpanAttributes } from '../../sentry/common/paradisSentryDiagnostics.js';
import { paradisParseTerminalActiveGroups, paradisTerminalGroupIdentity, paradisUpdateTerminalActiveGroup } from '../common/paradisTerminalActiveGroup.js';
import { paradisUnplacedReopenLogLine } from '../common/paradisSwitchTraceLog.js';
import { IParadisTerminalEditorPlacement, PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, ParadisTerminalEditorPlacements, paradisOrderTerminalEditorPlacements, paradisParseTerminalEditorPlacements, paradisUpdateTerminalEditorPlacements } from '../common/paradisTerminalEditorPlacement.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { paradisForgetSharedPanelNonce, paradisIsIdleEmptyShell, paradisIsSharedPanelShell, paradisParseSharedPanelNonces, paradisRememberSharedPanelNonce, paradisSharedPanelEnabledAtStartup, paradisShouldReviveSharedPanelOrphan } from '../../terminalSharedPanel/common/paradisTerminalSharedPanel.js';
import { paradisIsPromptInputEmptyFor } from '../../terminalPromptInput/browser/paradisPromptInputEmpty.js';
import { paradisForgetRestartedTerminal, paradisWasTerminalShellRestarted } from '../common/paradisTerminalLaunchPreparers.js';
import { paradisPickRestartedShellScope, paradisRegisterRestartedShellScopeLookup, paradisRestartedShellRecordScope } from '../common/paradisTerminalSpaceFolder.js';

/**
 * ターミナルグループをリポジトリ単位でスコープする (機能1 Phase 2)。
 *
 * - 新しいグループは生成時のアクティブリポジトリでタグ付けする
 * - リポジトリ切り替え時、他リポジトリのグループを park (TerminalGroupService の
 *   PARA-PATCH メソッド。groups から外れタブリスト/パネルから消えるが PTY は生存)、
 *   切り替え先のグループを unpark する
 * - ウィンドウリロードを跨ぐ永続化: park 中のグループも terminalService のレイアウト
 *   永続化に含まれる (terminalService.ts の PARA-PATCH) ため、リロード後は全グループが
 *   一旦復元される。{persistentProcessId → repositoryId} の保存済みマッピングから
 *   再接続完了時に再タグ付け・再 park する
 */
/** 読み取り専用の突き合わせで「live 台帳は見ない」ことを表すための空台帳。 */
const EMPTY_INSTANCE_SCOPES: ReadonlyMap<number, string> = new Map<number, string>();

export class ParadisTerminalWorkspaceScope extends Disposable implements IParadisTerminalScopeService {

	declare readonly _serviceBrand: undefined;

	private static readonly MAPPING_STORAGE_KEY = 'paradis.workspaceSwitch.terminalRepositories';
	/** nonce をキーにした所属台帳。旧 MAPPING_STORAGE_KEY とは別に持ち、当面は併存させる。 */
	private static readonly NONCE_MAPPING_STORAGE_KEY = 'paradis.workspaceSwitch.terminalScopesByNonce';
	private static readonly ACTIVE_GROUPS_STORAGE_KEY = 'paradis.workspaceSwitch.activeTerminalGroups';

	/**
	 * park の保留を打ち切るまでの上限 (詳細は `_parkDeferralReleased`)。
	 *
	 * 「復元が遅いだけ」の間に打ち切ると、まさに保留が防いでいる split の失敗を自分で起こすため、
	 * 現実の復元時間 (数秒) から大きく離して取る。逆に打ち切りが遅いことの実害は「他スペースの
	 * ターミナルが一覧に見えたまま」だけで、台帳は正しいまま (解除時に引き直す)。
	 */
	private static readonly PARK_DEFERRAL_TIMEOUT_MS = 300_000;

	/** グループ → 所属リポジトリID (park 中も保持)。untagged のグループはスコープ外 (常に表示) */
	private readonly _groupRepositories = new Map<ITerminalGroup, string>();

	/**
	 * スコープの stateKey → park 中のグループ。リポジトリ本体は stateKey が repositoryId と
	 * 一致するので取り違えても表に出なかったが、worktree では別物になる。退役してよいかの
	 * 判定 (paradisRegisterParkedTerminalGroupProbe) がこのキーを stateKey として引くため、
	 * 入れる側も必ず stateKey を渡すこと。
	 */
	private readonly _parkedGroups = new Map<string, ITerminalGroup[]>();

	/**
	 * スコープ復帰の最中は active group の記録を止める。復帰そのものが発火させる
	 * `onDidChangeActiveGroup` で台帳を上書きさせないため（`applyScope` のコメント参照）。
	 */
	private _suppressActiveGroupTracking = false;

	/** 孤児復活のやり直しが走っている最中か（切り替えのたびに多重起動しないため）。 */
	private _orphanRevivalRetrying = false;
	/** 引き取りの終わりを待つ聞き直し（{@link retryOrphanRevivalAfterAdoption}）。 */
	private readonly _adoptionRetry = this._register(new MutableDisposable());
	private _adoptionRetryAttempts = 0;
	/** 聞き直しの間隔と回数。合わせて 5 分。pty ホストの待ちの上限（30 秒）を十分に超える。 */
	private static readonly ADOPTION_RETRY_INTERVAL_MS = 5_000;
	private static readonly MAX_ADOPTION_RETRY_ATTEMPTS = 60;

	/**
	 * 前回セッションのレイアウト復元が終わるまで park を保留しているグループ → 所属リポジトリID。
	 *
	 * upstream のレイアウト復元は、1つのタブ (グループ) の2枚目以降のペインを
	 * `{ parentTerminal: 直前のインスタンス }` として作り、split 先のグループを
	 * `TerminalGroupService.getGroupForInstance` で引く。これは **`groups` しか見ない**ため、
	 * 1枚目のペインが現れた瞬間に park (= groups から外す) すると、2枚目の復元が
	 * `Cannot split a terminal without a group` で落ちる。結果として非アクティブスペースの
	 * グループはペインが1枚しか復元されず、残りの PTY は孤児のまま取り残され、さらに
	 * `_recreateTerminalGroups` の Promise が reject して `terminalService.whenConnected` が
	 * 永久に完了しなくなる (= 下の復元後処理も upstream の backend.setReady も走らない)。
	 *
	 * そのため復元中はタグ付けだけ行い、park はここへ溜めて復元完了後にまとめて実行する。
	 *
	 * 保留は park の全経路 (applyScope によるユーザーのスペース切り替えを含む) に効くため、解除まで
	 * の間は切り替えても他スペースのグループがタブ一覧に残る。台帳は正しいまま (解除時に実行時点の
	 * 所属とアクティブスコープで引き直す) なので、見え方だけが遅れて追いつく。
	 */
	private readonly _deferredParkGroups = new Map<ITerminalGroup, string>();

	/**
	 * park の保留を解除したか。`whenConnected` の完了で立てるが、復元経路が例外で落ちると
	 * それは二度と来ない (まさに上のコメントが説明している壊れ方)。保留したままだと他スペースの
	 * ターミナルがアクティブスペースに見え続けるため、上限時間でも必ず解除する。
	 *
	 * リモート接続時は `whenConnected` を待たず、接続完了 (`connectionState === Connected`) で
	 * 先に解除する。理由と、local に広げてはいけない理由はコンストラクタのコメントを参照。
	 */
	private _parkDeferralReleased = false;

	/**
	 * instanceId → 所属リポジトリID。このセッション中にタグ付けしたグループの
	 * インスタンスを常に記録する（グループの生存中を通じて更新され続ける）。
	 *
	 * `_groupRepositories` はグループ「オブジェクト」の参照をキーにしているため、同じ
	 * ターミナルプロセスを表す新しいグループオブジェクトが作られる（例: TerminalService の
	 * moveToBackground → showBackgroundTerminal による一時非表示→再表示。最後の1インスタンスが
	 * 抜けた時点で旧グループは dispose され、再表示時に createGroup で新しいグループが作られる）
	 * と、旧オブジェクトへの対応は discardGroup で消え、新オブジェクトは tagUntaggedGroups から見て
	 * 「未タグ (常に表示)」になってしまう。instanceId は同じ ITerminalInstance がグループの
	 * 生成し直しを跨いで持ち回る安定な同期採番のため、ここに記録しておけば tagUntaggedGroups が
	 * 「今アクティブなスコープ」への決め打ちより先にこちらを優先でき、正しい所属へ復元できる。
	 * （persistentProcessId はプロセス起動後に非同期で確定するため、生成直後のタグ付け時点では
	 * まだ undefined で記録できないことがあり、ライブ記録のキーには使えない。）
	 *
	 * エントリはグループ dispose では消さない（moveToBackground による一時的な dispose を
	 * 跨いで引けることがこのマップの存在意義）。スコープ退役時に retireScope でまとめて掃除する。
	 */
	private readonly _instanceScopes = new Map<number, string>();
	/** instanceId ごとの台帳をまとめたもの。下の `map` / `flag` の見え方を通して使い、端末が閉じたら `retire` 1 回で消す。 */
	private readonly _instanceRecords = new ParadisTerminalInstanceRecords();
	private readonly _persistentProcessIdByInstance = this._instanceRecords.map('persistentProcessId');
	private readonly _instanceIdByPersistentProcessId = new Map<number, number>();
	private readonly _stableScopeTracker = this._register(new ParadisTerminalStableScopeTracker());
	private readonly _instanceRetirementTracker = this._register(new ParadisTerminalInstanceRetirementTracker());
	private readonly _activeScopeCandidates = this._instanceRecords.map('activeScopeCandidate');
	/**
	 * 端末を初めて見た時点で working set の復元中だったスペース。
	 *
	 * エディタ領域の端末はスペースごとの working set の中にしか居ないので、「どの working set から
	 * 出てきたか」がそのまま所属の根拠になる（パネルのグループは全スペース分がまとめて復元される
	 * ため、同じことが言えない）。切り替え以外の経路では未設定で、その場合は起動時のアクティブ
	 * スペース（= 復元される working set の持ち主）を根拠にする。
	 */
	private readonly _restoreScopeCandidates = this._instanceRecords.map('restoreScopeCandidate');
	/**
	 * 初めて見た時点で「前セッションから復元された端末」だったもの。
	 *
	 * `shellLaunchConfig.attachPersistentProcess` を毎回読んではいけない。attach に失敗すると
	 * terminalProcessManager がその場で undefined に書き換えるので、復元端末が新規端末に化け、
	 * しかも書き換えが非同期なため判定を引く時刻次第で答えが変わる。
	 */
	private readonly _restoredInstances = this._instanceRecords.flag('restored');
	/**
	 * 繋ぎ直しに失敗してシェルを起こし直した端末 → そのとき根拠から引けた持ち主。
	 * 起こし直したシェルはこのスペースのフォルダで起きている（`paradisTerminalSpaceCwd.contribution.ts`）。
	 */
	private readonly _restartedShellScopes = this._instanceRecords.map('restartedShellScope');
	/** 孤児 PTY（nonce、無ければ ID）ごとの、繋ぎ直しに失敗した回数。 */
	private readonly _orphanReattachFailures = new Map<string, number>();
	/** 切り替えの最中に届いたため、park の判定を見送ったエディタターミナル。 */
	private readonly _editorAssignmentsDuringSwitch = new Set<ITerminalInstance>();
	private readonly _candidateCapturedInstances = this._instanceRecords.flag('candidateCaptured');
	private readonly _initialCwds = this._instanceRecords.map('initialCwd');
	private readonly _initialCwdResolvedInstances = this._instanceRecords.flag('initialCwdResolved');
	/**
	 * 作られた時のスペースを根拠にしただけの端末。cwd が判明したら訂正する前提で、nonce 台帳
	 * （revive をまたいで不変＝訂正の機会が二度と来ない）には書かない。
	 *
	 * pid 台帳には書く。書かないと、cwd を引けない構成（リモート、worktree 列挙が遅い起動）で
	 * ユーザー自身が作った端末がリロードのたびに所属不明へ戻って隠れてしまう。その代わり、
	 * 同じ pty host 世代のリロードでは pid 台帳から印の無い確定値として読み戻される
	 * （`recordRecoveredScopeIfUnassigned`）＝**推測は1度のリロードで確定に昇格する**。
	 * 昇格するのは「ユーザーがそのスペースで作った端末」に限られるので許容している。
	 */
	private readonly _activeFallbackInstances = this._instanceRecords.flag('activeFallback');
	/**
	 * 同居しているグループから所属を借りているだけで、自分の根拠は無い端末。
	 *
	 * `_activeFallbackInstances`（作られた時のスペースという自前の根拠がある推測）とは分けて持つ。
	 * あちらは pid 台帳へ書いてよい——書かないと、リロードのたびに「どこのものか分からない端末」に
	 * 戻って隠れてしまう。こちらは自前の根拠がゼロなので、**どの台帳にも書かない**。書くと1度の
	 * リロードで pid 台帳から確定値として読み戻され、cwd による訂正の機会が永久に来なくなる。
	 */
	private readonly _inheritedGroupScopes = this._instanceRecords.flag('inheritedGroupScope');
	/** nonce 台帳と ID 台帳が食い違った回数。0 のままなら nonce を信頼してよい。 */
	private _nonceScopeDisagreements = 0;
	/** グループの所属と構成員の自前の根拠が食い違った回数。 */
	private _groupScopeDisagreements = 0;
	/**
	 * 所属が分からないまま待避しているグループ。`_groupRepositories` とは別に持つ
	 * （あちらへ入れると目印が所属として台帳へ焼き付き、cwd による自己修復を殺す）。
	 */
	private readonly _unattributedGroups = new Set<ITerminalGroup>();
	/**
	 * 直前の引き取りで今のスペースへ入れたグループ。取り消しの対象はこの1回分だけ持つ
	 * （何回でも遡れる履歴にすると、間にユーザーが並べ替えた結果を巻き戻すことになる）。
	 */
	private _lastAdoption: { readonly groups: ITerminalGroup[]; readonly stateKey: string; readonly instanceIds: ReadonlySet<number> } | undefined;
	/**
	 * 表示中の「待避しました」通知。閉じられたら捨てて、次に待避が起きたらまた知らせる。
	 * 出しっぱなしを1つに抑えるだけで、1ウィンドウにつき1回きりにはしない
	 * （2回目以降に隠れた端末は、ユーザーからは黙って消えたようにしか見えない）。
	 */
	private _unattributedNotice: INotificationHandle | undefined;
	/** 出しっぱなしの案内があるか。ハンドルを受け取る前に閉じられても取りこぼさないための印。 */
	private _unattributedNoticeOpen = false;
	private readonly _unattributedNoticeListener = this._register(new MutableDisposable());
	private readonly _initialCwdResolutions = new WeakMap<ITerminalInstance, Promise<void>>();
	private _terminalRestoreComplete = false;
	private _worktreeSnapshotReady = false;
	readonly onDidChangeStableScope: Event<IParadisTerminalStableScopeChangeEvent> = this._stableScopeTracker.onDidChange;
	get revision(): number { return this._stableScopeTracker.revision; }

	/**
	 * {persistentProcessId → repositoryId} の永続台帳。起動時に前回値を読み込み、今セッション中の
	 * process ID確定・所属変更・破棄に合わせて更新する。
	 */
	private readonly _persistentProcessScopes: Map<number, string>;
	/**
	 * 起動時に読み込んだ復元専用snapshot。完全再起動ではPTY IDが振り直されるため、
	 * revived attach targetが保持する前回IDは、今セッションのIDを書き込む可変台帳と分離して引く。
	 * current processの確定では更新せず、起動時worktree検証とscope退役だけを反映する。
	 */
	private readonly _restoredPersistentProcessScopes: Map<number, string>;
	private readonly _quarantinedPersistentProcessScopes: Map<number, string>;

	// 所属スペースを nonce で引く台帳。PTY ID の台帳と違い、キーは端末の構築時に同期で決まり
	// revive をまたいでも変わらないので、「ID 未確定のまま落ちて漏れる」「revive で対応が切れる」
	// が起きない。ID 台帳より先に引くが、食い違ったら ID 台帳を採る（nonce の不変性はコードで
	// 追った内容で実機未検証のため、先に引く方を信じて誤ったスペースへ寄せることを避ける）。
	//
	// ID 台帳と同じく読み側と書き側を分ける。非アクティブスペースの端末は、そのスペースへ
	// 切り替えるまで live にならない＝起動時の prune では消せない。1枚で兼ねると、まさに
	// この台帳が拾うはずの端末を起動のたびに自分で捨てることになる。

	/** 書き側。今セッションで確定した分だけを持ち、live でなくなった分は prune される。 */
	private readonly _nonceScopes: Map<string, string>;
	/** 読み側。前セッションから復元した対応で、prune しない。 */
	private readonly _restoredNonceScopes: Map<string, string>;

	/**
	 * 下部パネルのターミナルを「どのスペースにも属さない共通ターミナル」として扱うか。
	 * 起動時の設定値で固定する。途中で切り替えると、park 中のグループと台帳の扱いが食い違う。
	 *
	 * 有効なとき、パネルのターミナル（`target === TerminalLocation.Panel`）は
	 * - タグ付けしない（= スペース切り替えで park しない）
	 * - 所属台帳（instance / pid / nonce）に載せない。前のバージョンが載せた分も初見で消す
	 * - スペースの退役で破棄しない
	 * - 外から所属を尋ねられたら「今のスペース」と答える（`resolveScope` / `getStateKeyForInstance`）。
	 *   台帳には書かない。こう答えるのは、共通ターミナルで動くエージェントの許可待ち・完了の通知、
	 *   スペース一覧の状態、Para Browser の共有を、今見ているスペースのものとして働かせるため。
	 *   スペースを切り替えると答えが変わるので、ブラウザの共有はそこで解ける（別のスペースの
	 *   ブラウザは裏に隠れるため）
	 * 対象はユーザーが開いたシェルだけ（`paradisIsSharedPanelShell`）。タスク・拡張機能・隠しの
	 * ターミナルは従来どおりスペースに属する。エディタのタブへ移したら、その時点のスペースの持ち物になる。
	 */
	private readonly _sharedPanel: boolean;
	/** 共通ターミナルとして一度でも見たインスタンス。エディタへ移されたことを見分けるために持つ。 */
	private readonly _sharedPanelInstanceIds = this._instanceRecords.flag('sharedPanel');
	/**
	 * 共通ターミナル以外（エディタのタブ等）として見たことのあるインスタンス。エディタのタブから
	 * パネルへ移しただけの端末を、更新による移行として数えないために持つ。
	 */
	private readonly _seenOutsideSharedPanel = this._instanceRecords.flag('seenOutsideSharedPanel');
	/** このウィンドウで共通ターミナルへ移した（元の所属を消した）ターミナルの数。1度だけ知らせる。 */
	private _sharedPanelMigratedCount = 0;
	/** 共通ターミナルへ移したターミナル。知らせから空のシェルを片付けるときの対象（これ以外は閉じない）。 */
	private readonly _sharedPanelMigratedInstanceIds = this._instanceRecords.flag('sharedPanelMigrated');
	private readonly _sharedPanelMigrationNotice = this._register(new RunOnceScheduler(() => this.notifySharedPanelMigration(), 3_000));
	/** 共通ターミナルへ移す前の所属（nonce → stateKey）。設定をオフに戻したときに戻す。 */
	private static readonly SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY = 'paradis.workspaceSwitch.sharedPanelFormerScopes';
	private static readonly SHARED_PANEL_MIGRATION_NOTICE_STORAGE_KEY = 'paradis.terminal.sharedPanel.migrationNoticeShown';
	private static readonly SHARED_PANEL_FORMER_SCOPES_MAX = 500;
	/**
	 * 共通ターミナルだった端末の nonce。どのスペースにも属さないので所属の台帳では引けず、常駐
	 * ターミナルに孤児として残ったときにパネルへ戻す手掛かりがこれしか無い（Q146）。
	 */
	private static readonly SHARED_PANEL_NONCES_STORAGE_KEY = 'paradis.workspaceSwitch.sharedPanelNonces';
	/** {@link SHARED_PANEL_NONCES_STORAGE_KEY} の写し。共通ターミナルを使わないウィンドウでは空。 */
	private _sharedPanelNonces: readonly string[] = [];
	/** 孤児 PTY への繋ぎ直しを試す回数の上限（起動時の1回と、切り替え完了時のやり直し1回）。 */
	private static readonly MAX_ORPHAN_REATTACH_ATTEMPTS = 2;

	constructor(
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalEditorService private readonly terminalEditorService: ITerminalEditorService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisAuxiliaryWindowScopeService private readonly auxiliaryWindowScopeService: IParadisAuxiliaryWindowScopeService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@IStorageService private readonly storageService: IStorageService,
		@ITerminalInstanceService private readonly terminalInstanceService: ITerminalInstanceService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		// 下の購読（runAndSubscribe を含む）より先に決めておく。
		this._sharedPanel = paradisSharedPanelEnabledAtStartup(configurationService);
		if (this._sharedPanel) {
			this._sharedPanelNonces = paradisParseSharedPanelNonces(this.storageService.get(ParadisTerminalWorkspaceScope.SHARED_PANEL_NONCES_STORAGE_KEY, StorageScope.WORKSPACE));
		} else {
			// パネルの端末がスペースに戻るので、控えはもう要らない。
			this.storageService.remove(ParadisTerminalWorkspaceScope.SHARED_PANEL_NONCES_STORAGE_KEY, StorageScope.WORKSPACE);
		}
		// 復元は数秒で終わる。ここまで待っても完了しないなら復元経路が落ちていると見なし、
		// 他スペースのターミナルが見え続けないよう park の保留を打ち切る。
		this._register(disposableTimeout(() => this.releaseParkDeferral(), ParadisTerminalWorkspaceScope.PARK_DEFERRAL_TIMEOUT_MS));
		this._register(paradisRegisterTerminalCreationScopeProvider(() => {
			const scope = this.auxiliaryWindowScopeService.resolveWindow(getActiveWindow().vscodeWindowId);
			return scope.kind === 'managed' ? scope.stateKey : undefined;
		}));

		// working set の復元が「正体の確認できない PTY ID へ attach する」のを防ぐための索引。
		// 供給できるのはこのサービスだけ（backend と live インスタンス台帳の両方を持っている）。
		this._register(paradisRegisterTerminalReviveIndexSource({
			listOrphanPtyIdsByNonce: () => this.listOrphanPtyIdsByNonce(),
			listHeldPtyIds: () => this.listHeldPtyIds(),
		}));
		// 繋ぎ直しに失敗した復元タブのシェルを、持ち主のスペースのフォルダで起こすための問い合わせ口。
		this._register(paradisRegisterRestartedShellScopeLookup((instanceId, nonce) => this.resolveRestartedShellScope(instanceId, nonce)));

		const loadedMapping = this.loadMapping();
		const initialPartition = paradisPartitionPersistentProcessScopesByKnownScope(loadedMapping, this.knownStateKeys());
		this._persistentProcessScopes = new Map(initialPartition.accepted);
		this._restoredPersistentProcessScopes = new Map(initialPartition.accepted);
		this._quarantinedPersistentProcessScopes = initialPartition.quarantined;
		const loadedNonceMapping = this.loadNonceMapping();
		this._nonceScopes = new Map(loadedNonceMapping);
		this._restoredNonceScopes = new Map(loadedNonceMapping);
		if (!this._sharedPanel) {
			this.restoreFormerSharedPanelScopes();
		}

		this._register(Event.runAndSubscribe(this.terminalGroupService.onDidChangeGroups, () => this.tagUntaggedGroups()));
		this._register(this.terminalGroupService.onDidChangeActiveGroup(group => this.rememberActiveGroup(group)));
		this._register(this.workspaceSwitchService.onWillSwitchScope(stateKey => this.rememberActiveGroup(this.terminalGroupService.activeGroup, stateKey, true)));
		this._register(this.terminalService.onDidChangeInstances(() => {
			this.refreshAllStableScopes();
			// Split add/remove changes the nonce set that forms the identity without necessarily changing
			// the active group. Refresh the ledger at the same event that exposes the new instance list.
			this.rememberActiveGroup(this.terminalGroupService.activeGroup);
		}));
		this._register(this.terminalService.onDidChangeConnectionState(() => this.refreshAllStableScopes()));

		// リモート接続 (SSH 等) のときだけ、接続完了の時点で park の保留を打ち切る。
		// 下の `whenConnected` は復元した全端末の replay 完了まで待つため、リモートでは数分単位で
		// 遅れる。その間ユーザーはスペースを切り替えたつもりなのに前のスペースのターミナルが
		// 見えて操作できてしまい、前のスペースの作業ディレクトリでコマンドを打つ事故になる。
		//
		// local を除外しているのは upstream の復元経路の作りが左右で違うため。
		// `_reconnectToRemoteTerminals` は `_recreateTerminalGroups` を await してから接続完了を
		// 立てるので、Connected の時点で split を含むグループ構築は終わっている。対して
		// `_reconnectToLocalTerminals` は `_recreateTerminalGroups` を await せずに進む
		// (await するのは background 端末の復活だけ) ため、Connected はグループ構築の実行中に
		// 立つ。local でここを解除すると、まさに `_deferredParkGroups` が防いでいる split 崩れ
		// (`Cannot split a terminal without a group`) を自分で起こす。local は従来どおり
		// `whenConnected` と上限時間に任せる。**この非対称を確認せずに local へ広げないこと。**
		if (this.environmentService.remoteAuthority) {
			const releaseParkDeferralWhenConnected = () => {
				if (this.terminalService.connectionState !== TerminalConnectionState.Connected) {
					return;
				}
				// どちらも冪等。タグ付けを直してから保留分を流す順序は `whenConnected` 側と揃える。
				this.sweepRestoredGroups();
				this.releaseParkDeferral();
			};
			this._register(this.terminalService.onDidChangeConnectionState(releaseParkDeferralWhenConnected));
			// この contribution が作られた時点で既に Connected のことがある。購読だけだと
			// 発火済みのイベントを取りこぼし、結局上限時間まで保留が続く。
			releaseParkDeferralWhenConnected();
		}

		this._register(this.worktreeService.onDidChangeWorktrees(() => {
			if (this._worktreeSnapshotReady) {
				this.reevaluateActiveFallbackScopes();
				this.refreshAllStableScopes();
				this.tagUntaggedGroups();
			}
		}));

		// persistMapping は persistentProcessId が確定済みのインスタンスしか書き出せない。
		// タグ付け直後はまだ pid 未確定のことがあり、その後どのトリガーも走らないまま
		// リロードすると復元マッピングから漏れる（非アクティブスコープのターミナルが
		// リロード後にアクティブスコープへ誤って出現する）。pid 確定のたびに書き直して塞ぐ
		this._register(this.terminalService.onAnyInstanceProcessIdReady(instance => {
			// pid が確定して初めて、前のバージョンが pid 台帳へ書いた共通ターミナルの所属を引ける。
			this.syncSharedPanelInstance(instance);
			this.recordRecoveredScopeIfUnassigned(instance);
			this.recordPersistentProcessScopes([instance]);
			this.parkExplicitlyScopedEditorIfInactive(instance);
			this.persistMapping();
		}));
		// スコープを捨ててよいかの判定は park 中の端末を見る必要があるが、DI では循環するので
		// パネル側の台帳を引く口だけ渡しておく
		this._register(paradisRegisterParkedTerminalGroupProbe(stateKey => this._parkedGroups.has(stateKey)));
		// 切り替えの最中に別のスペースへ割り当てられたエディタターミナルを、切り替え元へ park させない
		this._register(paradisRegisterTerminalEditorOwnerProbe(instance => this.explicitEditorScope(instance)));
		// どのスペースにも属さないターミナル（Bot の会話のペイン）として控えられたら、付いていた所属を捨てる
		this._register(onDidMarkTerminalSpaceFree(instanceId => this.releaseSpaceFreeInstance(instanceId)));

		this._register(this.workspaceSwitchService.registerSwitchCompletionParticipant(async stateKey => {
			await this.applyScope(stateKey);
			// 切り替えの最中に控えられて、別のスペースに退避されたままのどのスペースにも属さないターミナルを今の画面へ戻す
			this.reopenParkedSpaceFreeInstances(stateKey);
			// 起動時の孤児復活は切り替えが始まると途中で降りる。降りた分は誰も拾わないので、
			// 切り替えが終わったここでやり直す。完走済みなら何もしない。この再探索は従来どおり
			// バックグラウンドで行い、PTY バックエンドの応答を次のスペース切り替えの待機条件にしない
			void this.retryOrphanRevivalIfInterrupted();
		}));
		this._register(this.terminalGroupService.onDidDisposeGroup(group => this.discardGroup(group)));

		// リポジトリ/worktree がリストから恒久的に消えたら、そのスコープの park 中グループは
		// 二度と unpark されない (applyScope の復帰は切り替え先キーのみ対象)。放置すると PTY が
		// UI から不可視のまま生き続け、レイアウト永続化でリロードを跨いで復元・再park され続ける。
		// ブラウザスコープの cleanupRemovedRepositories と同じ思想で、退役スコープの実体を破棄する。
		this._register(this.workspaceSwitchService.onDidRetireScope(stateKey => this.retireScope(stateKey)));

		// park 中のグループも terminalService のレイアウト永続化に含まれる (PARA-PATCH) ため、
		// リロード後は全グループが一旦 groups に復元され、出現し次第 tagUntaggedGroups が
		// マッピングに基づいて park し直す。再接続完了後に取りこぼし (persistentProcessId が
		// タグ付け時点で未確定だったグループ) を掃除する
		void terminalService.whenConnected.then(async () => {
			if (this._store.isDisposed) {
				return;
			}
			this._terminalRestoreComplete = true;
			this.sweepRestoredGroups();
			// 復元中に保留した park はここで実行する。sweep でタグ付けを直した後に流すこと。
			this.releaseParkDeferral();
			// 非アクティブスコープのエディタターミナルは working set (シリアライズ済みエディタ入力)
			// の中にしか存在せず、リロード後はそのスコープへ切り替えるまで live インスタンスに
			// ならない。この間、PTY は生きているのに端末はどの一覧にも現れず、モバイルからは
			// 存在ごと消える。pty host の孤児プロセスから所属スコープ既知のものを再接続して
			// park 台帳へ戻し、prune がマッピングを失う前に live へ復帰させる。
			// マッピングは await 中に別の起動ハンドラ (worktree 初期化バリア等) の prune で
			// 消され得るため、ここで同期的に確定した写しを渡す。worktree スコープ分は
			// バリア完了まで quarantine 側に居るので、両方を合わせて引けるようにする。
			const scopeSnapshot = new Map([...this._quarantinedPersistentProcessScopes, ...this._restoredPersistentProcessScopes]);
			// 一巡し切ったときだけ記録する。中断した場合は「台帳が空 = 端末が無い」とは言えず、
			// worktree 側の missing 自動退役がそれを根拠にすると生きた PTY を巻き添えにする
			const revivalComplete = await this.reviveOrphanedScopedEditorTerminals(scopeSnapshot);
			if (revivalComplete) {
				paradisMarkOrphanTerminalRevivalComplete();
			}
			if (this._store.isDisposed) {
				return;
			}
			const liveInstances = this.refreshAllStableScopes();
			paradisPrunePersistentProcessScopes(this._persistentProcessScopes, liveInstances.map(instance => this.toScopedInstance(instance)));
			// 復活が中断していたら prune しない。非アクティブスペースの端末はまだ live になって
			// おらず、ここで落とすと「この台帳が拾うべきエントリ」を保存から消してしまう
			// （読み側は残るのでこの世代は無事だが、次回起動で失う）。
			if (revivalComplete) {
				this.pruneNonceScopes(liveInstances);
			}
			this.persistMapping();
		});
		void this.worktreeService.initializationBarrier.then(() => {
			if (this._store.isDisposed) {
				return;
			}
			this._worktreeSnapshotReady = true;
			// バリア後は、この時点でまだ登録一覧に現れない stateKey も含めて隔離分を全件採用する。
			// 未知のまま捨てると、その端末はスコープ無しになり initial cwd も登録ルートに一致しない
			// ため「起動時のアクティブスペース」へ恒久的に吸収され、別スペース (別ディレクトリ) の
			// 端末が現スペースに紛れ込む。worktree の列挙が遅れた・一時的に失敗した起動で顕在化し、
			// 一度吸収されると台帳が上書きされて元に戻らない。通常のスコープ退役 (ユーザーによる
			// worktree/リポジトリの削除) は onDidRetireScope → retireScope が両台帳から実体ごと消す。
			//
			// トレードオフ: アプリ終了中に外部から worktree を消された等でこのキーが二度と現れない
			// 場合、その端末は park されたままどのスペースからも見えなくなる (PTY は生存し、レイアウト
			// 永続化で復元され続ける)。「知らない端末が現スペースに混ざる」より「見えない」方を選んだ。
			// 見えない側は台帳を消せば回復できるが、混ざった側は所属が上書きされて回復手段が無い。
			for (const [persistentProcessId, stateKey] of this._quarantinedPersistentProcessScopes) {
				if (!this._persistentProcessScopes.has(persistentProcessId)) {
					this._persistentProcessScopes.set(persistentProcessId, stateKey);
				}
				this._restoredPersistentProcessScopes.set(persistentProcessId, stateKey);
			}
			this._quarantinedPersistentProcessScopes.clear();
			// 一覧が確定する前に付いた推測・借り物のうち、cwd が別のスペースを指すものをここで移す。
			// （初回の `onDidChangeWorktrees` はこの then より先に来て `_worktreeSnapshotReady` で捨てられる）
			this.correctGuessedScopesFromInitialCwd(this.collectLiveInstances().values());
			const liveInstances = this.refreshAllStableScopes();
			if (this._terminalRestoreComplete) {
				paradisPrunePersistentProcessScopes(this._persistentProcessScopes, liveInstances.map(instance => this.toScopedInstance(instance)));
				// 孤児復活が一巡していなければ、まだ live になっていない端末が居る。上と同じ理由で
				// その状態の live 一覧を根拠に nonce 台帳を削ってはいけない。
				if (paradisIsOrphanTerminalRevivalComplete()) {
					this.pruneNonceScopes(liveInstances);
				}
			}
			this.tagUntaggedGroups();
			this.persistMapping();
		}, onUnexpectedError);
		this.refreshAllStableScopes();
	}

	getStateKeyForInstance(instanceId: number): string | undefined {
		if (this.isSharedPanelInstanceId(instanceId) || paradisIsTerminalSpaceFree(instanceId)) {
			// 台帳には書かず、今のスペースとして答える（`_sharedPanel` のコメント参照）。
			return this.workspaceSwitchService.isSwitching ? undefined : this.workspaceSwitchService.activeStateKey;
		}
		const recordedStateKey = this._instanceScopes.get(instanceId);
		if (recordedStateKey !== undefined) {
			return recordedStateKey;
		}
		const groupStateKey = this.getGroupStateKey(instanceId);
		if (groupStateKey !== undefined) {
			return groupStateKey;
		}
		// エディタエリアのターミナルはパネルのグループ台帳に乗らない。ここで解決できないと
		// エージェント状態・通知・モバイル同期がすべて「スコープ外」として捨ててしまう
		// （エディタターミナルで動くエージェントが常にアイドル表示になる実バグの原因）。
		// park中なら park 台帳の stateKey を返す。
		const parkedStateKey = this.getParkedEditorStateKey(instanceId);
		if (parkedStateKey !== undefined) {
			return parkedStateKey;
		}
		return undefined;
	}

	resolveScope(instanceId: number): ParadisBindingScope {
		// 待避中の端末は「どのスペースの持ち物でもない」ので、所属を尋ねられても
		// アクティブスペースを答えない（下の解決は所属不明なら最後にそこへ落ちる）。
		// ここで答えてしまうと、モバイル・通知・binding authority が一度その所属で観測し、
		// 実在しないスペースの持ち物として扱われる。
		if (this.isUnattributedInstance(instanceId)) {
			return { kind: 'pending' };
		}
		// 共通ターミナルは今のスペースとして答える。起動中・切り替え中の未確定だけは通常の端末と
		// 同じく pending にする（binding authority がその間の操作を止める前提のため）。
		if (this.isSharedPanelInstanceId(instanceId) || paradisIsTerminalSpaceFree(instanceId)) {
			const activeStateKey = this.workspaceSwitchService.activeStateKey;
			if (this.workspaceSwitchService.isSwitching || !this._terminalRestoreComplete || this.terminalService.connectionState !== TerminalConnectionState.Connected) {
				return { kind: 'pending' };
			}
			return activeStateKey === undefined ? { kind: 'unscoped' } : { kind: 'managed', stateKey: activeStateKey };
		}
		const groupStateKey = this.getGroupStateKey(instanceId);
		const parkedEditorStateKey = this.getParkedEditorStateKey(instanceId);
		const isLiveInstance = groupStateKey !== undefined
			|| parkedEditorStateKey !== undefined
			|| this.terminalService.instances.some(instance => instance.instanceId === instanceId && !instance.isDisposed);
		return paradisResolveTerminalBindingScope({
			isSwitching: this.workspaceSwitchService.isSwitching,
			isTerminalConnected: this._terminalRestoreComplete && this.terminalService.connectionState === TerminalConnectionState.Connected,
			isIdentityReady: this.isScopeIdentityReady(instanceId),
			isManagedWorkspace: this.workspaceSwitchService.isManagedWorkspaceWindow,
			recordedStateKey: this._instanceScopes.get(instanceId),
			groupStateKey,
			parkedEditorStateKey,
			isLiveInstance,
			activeStateKey: this._activeScopeCandidates.get(instanceId),
		});
	}

	private isScopeIdentityReady(instanceId: number): boolean {
		if (this._instanceScopes.has(instanceId)) {
			return true;
		}
		return this._initialCwdResolvedInstances.has(instanceId) && this._worktreeSnapshotReady;
	}

	private getGroupStateKey(instanceId: number): string | undefined {
		for (const [group, stateKey] of this._groupRepositories) {
			if (group.terminalInstances.some(instance => instance.instanceId === instanceId && !instance.isDisposed)) {
				return stateKey;
			}
		}
		return undefined;
	}

	private getParkedEditorStateKey(instanceId: number): string | undefined {
		if (!paradisListParkedTerminalEditorInstances().some(instance => instance.instanceId === instanceId && !instance.isDisposed)) {
			return undefined;
		}
		return paradisGetParkedTerminalEditorStateKey(instanceId);
	}

	assignInstanceScope(instanceId: number, stateKey: string): void {
		const instance = this.findLiveInstance(instanceId);
		if (instance === undefined) {
			return;
		}
		// 共通ターミナルには所属を付けない。付けるとそのスペースを離れた時点で park され、
		// スペースの削除で破棄される＝共通の置き場ではなくなる。
		if (this.isSharedPanelInstance(instance) || paradisIsTerminalSpaceFree(instanceId)) {
			this.logService.trace(`[paradisTerminalScope] ignored a space assignment for the terminal ${instanceId} that belongs to no space`);
			return;
		}
		this._instanceScopes.set(instanceId, stateKey);
		this._activeFallbackInstances.delete(instanceId);
		this._inheritedGroupScopes.delete(instanceId);
		this.recordPersistentProcessScopes([instance]);
		this.trackInstanceRetirement(instance);
		this._stableScopeTracker.observe(instanceId, { kind: 'managed', stateKey });

		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			this.persistMapping();
			return;
		}
		const group = groupService.groups.find(g => g.terminalInstances.some(instance => instance.instanceId === instanceId));
		if (group !== undefined && this._groupRepositories.get(group) !== stateKey) {
			this._groupRepositories.set(group, stateKey);
			// ここだけは構成員の根拠と突き合わせない。ユーザー（またはモバイル）が明示的に指定した
			// 移動で、表示単位はグループなので、同居している端末も一緒に動くのが期待どおり。
			// 突き合わせを挟むと「指定したのに動かない端末がある」ことになる。
			this.recordInstanceScopes(group, stateKey, true);
			if (stateKey !== this.workspaceSwitchService.activeStateKey) {
				this.parkGroup(groupService, group, stateKey);
			}
		} else if (group === undefined && !this.reassignParkedEditorTerminal(instance, stateKey)) {
			if (this.workspaceSwitchService.isSwitching) {
				this._editorAssignmentsDuringSwitch.add(instance);
			}
			this.parkExplicitlyScopedEditorIfInactive(instance);
		}
		this.persistMapping();
	}

	private parkExplicitlyScopedEditorIfInactive(instance: ITerminalInstance): void {
		// 切り替えの最中は「所属＝復元先」「アクティブ＝切り替え元」がずれている区間があり、
		// そのまま比べると復元したばかりの端末を detach してしまう。切り替え側の復元経路に任せる。
		// 明示的な割り当て（`assignInstanceScope`）だけは控えておき、切り替えが終わってから改めて
		// 判定する（`settleEditorAssignmentsMadeDuringSwitch`）。
		if (this.workspaceSwitchService.isSwitching) {
			return;
		}
		const stateKey = this._instanceScopes.get(instance.instanceId);
		// エディタターミナル以外 (パネル端末等) で getInputFromResource を呼ぶと例外になり、
		// 呼び出し元リスナーの後続処理 (persistMapping 等) まで巻き添えで中断してしまう。
		if (!this.terminalEditorService.instances.includes(instance)) {
			return;
		}
		const input = this.terminalEditorService.getInputFromResource(instance.resource);
		// スペース切替の captureScope が retain 済みの入力は、エディタから detach されたまま
		// terminalEditorService の一覧に残る (terminalEditorService.ts の PARA-PATCH)。ここで
		// park + detachInstance すると retain 中の入力を dispose してしまい restoreScope の
		// 復元経路が壊れるため、retain が解除されるまで park 対象にしない。
		if (this.editorGroupsService.isEditorInputRetained?.(input)) {
			return;
		}
		// 裏のタブとして開いた入力（エージェントや定期実行の起動）は一度もアクティブにならないので
		// `input.group` が付かない。そのときは入力を含むグループを探す（補助ウィンドウに見えているスペースを park しない）
		const group = input.group ?? this.editorGroupsService.groups?.find(candidate => candidate.contains(input));
		const visibleScope = group ? this.auxiliaryWindowScopeService.resolveGroup(group) : undefined;
		if (stateKey === undefined
			|| stateKey === this.workspaceSwitchService.activeStateKey
			|| (visibleScope?.kind === 'managed' && visibleScope.stateKey === stateKey)
			// スコープが未確定 (pending) のウィンドウに見えているターミナルは park しない。
			// ウィンドウ移動直後などにスコープ解決が一瞬 pending になるだけで、実際には
			// 表示中のターミナルを detach してしまうと復元経路が無い（誤 park の防止）。
			|| visibleScope?.kind === 'pending') {
			return;
		}
		if (paradisParkTerminalEditorInstance(instance, stateKey)) {
			this.terminalEditorService.detachInstance(instance);
		}
	}

	private findLiveInstance(instanceId: number): ITerminalInstance | undefined {
		return this.collectLiveInstances().get(instanceId);
	}

	/**
	 * グループの構成インスタンスの instanceId に、このタグ付けを記録する。
	 * @param derivedFromGroup 所属を「同居している誰か」から引いた場合は true。構成員ごとに
	 * 自前の根拠と突き合わせ、食い違いを黙って上書きしない（`reconcileGroupScope`）。
	 * ユーザーやモバイルの明示指定は false のまま全員へ確定させる。
	 */
	private recordInstanceScopes(group: ITerminalGroup, stateKey: string, clearGuessMarks = false, derivedFromGroup = false): void {
		// 同時には立たない。突き合わせて付けた印をその場で消すと、書き出しの1回ぶんしか
		// 守れず、直後の `refreshAllStableScopes` などで借り物が台帳へ入る。
		//
		// 投げない。この関数は復元完了後の一連の処理 (`whenConnected` の then) から呼ばれ、
		// そこには catch が無い。投げると park の保留解除も孤児復活も台帳の掃除も丸ごと飛び、
		// 「印を1回消す」より遥かに悪い状態（他スペースの端末が見え続ける）になる。
		// 報告だけして、安全な側 (`derivedFromGroup`) の意味で続行する。
		if (clearGuessMarks && derivedFromGroup) {
			onUnexpectedError(new BugIndicatingError('paradisTerminalScope: a derived group scope must not clear the guess marks it just made'));
			clearGuessMarks = false;
		}
		// 所属が決まったグループは、もう「所属不明」ではない。印を残すと台帳には所属があるのに
		// `resolveScope` は pending を返し続ける、という食い違いになる。
		this._unattributedGroups.delete(group);
		const liveInstances = group.terminalInstances.filter(instance => !instance.isDisposed);
		if (derivedFromGroup) {
			for (const instance of liveInstances) {
				this.reconcileGroupScope(instance, stateKey);
			}
		} else {
			paradisRecordInstanceScopes(this._instanceScopes, liveInstances, stateKey);
		}
		this.recordPersistentProcessScopes(liveInstances);
		for (const instance of liveInstances) {
			if (clearGuessMarks) {
				this._activeFallbackInstances.delete(instance.instanceId);
				this._inheritedGroupScopes.delete(instance.instanceId);
			}
			this.trackInstanceRetirement(instance);
			this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
		}
	}

	private collectLiveInstances(): Map<number, ITerminalInstance> {
		const instances = new Map<number, ITerminalInstance>();
		const add = (instance: ITerminalInstance): void => {
			if (!instance.isDisposed) {
				instances.set(instance.instanceId, instance);
			}
		};
		for (const instance of this.terminalService.instances) {
			add(instance);
		}
		for (const instance of this.terminalEditorService.instances) {
			add(instance);
		}
		for (const group of this._groupRepositories.keys()) {
			for (const instance of group.terminalInstances) {
				add(instance);
			}
		}
		for (const group of this.terminalGroupService.paradisParkedGroups ?? []) {
			for (const instance of group.terminalInstances) {
				add(instance);
			}
		}
		for (const instance of paradisListParkedTerminalEditorInstances()) {
			add(instance);
		}
		return instances;
	}

	/**
	 * 中断された孤児復活をやり直す。切り替えの最中に呼ばれても意味が無いので、
	 * 次の切り替え完了時に改めて試す（多重実行は _orphanRevivalRetrying で防ぐ）。
	 */
	private async retryOrphanRevivalIfInterrupted(): Promise<void> {
		if (paradisIsOrphanTerminalRevivalComplete() || this._orphanRevivalRetrying || this._store.isDisposed) {
			return;
		}
		if (this.workspaceSwitchService.isSwitching) {
			return;
		}
		this._orphanRevivalRetrying = true;
		try {
			const scopeSnapshot = new Map([...this._quarantinedPersistentProcessScopes, ...this._restoredPersistentProcessScopes]);
			if (await this.reviveOrphanedScopedEditorTerminals(scopeSnapshot)) {
				paradisMarkOrphanTerminalRevivalComplete();
			}
		} catch (error) {
			onUnexpectedError(error);
		} finally {
			this._orphanRevivalRetrying = false;
		}
	}

	/**
	 * 所属スコープが分かっている pty host の孤児プロセス (どのウィンドウにも接続されていない
	 * 永続プロセス) を再接続し、park 台帳へ登録する。
	 *
	 * 対象は実質「非アクティブスコープの working set に閉じ込められたエディタターミナル」。
	 * パネルターミナルは park 中グループもレイアウト永続化で復元される (PARA-PATCH) が、
	 * エディタターミナルの復元は working set の適用 (= そのスコープへの切り替え) まで起きない。
	 * ここで park 台帳へ戻しておけば、切り替え時は reviveInput の台帳ルックアップがそのまま
	 * 再利用し、モバイルからもスペースを問わず一覧・操作できる。
	 *
	 * @returns 孤児を一巡し切ったか。中断した場合は台帳が不完全なので、これを
	 * 「このスコープに端末は無い」の根拠に使ってはいけない。
	 */
	private async reviveOrphanedScopedEditorTerminals(persistentProcessScopes: ReadonlyMap<number, string>): Promise<boolean> {
		let details;
		let adoption: ParadisPtyAdoptionState = 'settled';
		try {
			const backend = await this.terminalInstanceService.getBackend(this.environmentService.remoteAuthority);
			// 一覧の前と後の両方で聞く。後だけだと、期限切れで返った一覧を受け取った直後に引き取りが
			// 終わると「済んだ」と読んでしまう。前で「まだ」なら、一覧は引き取りの途中で返った
			// かもしれない（pty ホストは一覧を返す前に引き取りの終わりを待つが、待つのは期限まで）。
			const before = backend ? await paradisPtyAdoptionState() : 'settled';
			details = await backend?.listProcesses();
			if (details !== undefined) {
				adoption = before === 'pending' ? 'pending' : await paradisPtyAdoptionState();
			}
		} catch (error) {
			onUnexpectedError(error);
			return false;
		}
		if (details === undefined) {
			// バックエンドが無い = 復活してくる端末そのものが存在しない
			return true;
		}
		if (this._store.isDisposed) {
			return false;
		}
		const workspaceId = this.workspaceContextService.getWorkspace().id;
		// 旧 ID 台帳から nonce 台帳への翻訳は、ここで既に取れている一覧を使い回す。
		// `listProcesses()` は pty host が孤児判定のためレンダラーへ問い合わせて返事を待つので
		// 安くない。別途もう1往復すると、その分だけ孤児復活の開始が遅れ、ユーザーのスペース
		// 切り替えと競合して完走フラグに届かなくなる確率が上がる。
		this.migrateProcessScopesToNonceScopes(details, workspaceId, persistentProcessScopes);
		// 1件でも取りこぼしたら完走扱いにしない。フラグが保証したいのは「台帳がもう増えない」
		// ではなく「台帳が空ならそのスコープに端末は無い」の方で、復活に失敗した PTY は
		// pty host に生きたまま台帳へ入らないため、両者がずれる。
		// 常駐からの引き取りが終わる前の一覧も同じ。そこに無い端末は、後から pty host に現れる。
		// 完走にすると nonce 台帳が削られ、次の起動でもスペースを引けずに拾われなくなる
		// （SSH 先の更新で 28 本の引き取りが待ちの期限を超えたときに起きた）。
		let complete = paradisOrphanListingIsComplete(adoption, details.length);
		const sharedPanelNonces = this.sharedPanelOrphanNonces();
		const duplicatedNonces = paradisDuplicatedNonces(details);
		for (const detail of details) {
			// ループは1件ごとに `await instance.processReady` を挟むので、その間にユーザーの
			// スペース切替が走り、同じ PTY を working set 側の revive が先に掴むことがある。
			// 起点で1度だけ作ったスナップショットを使い回すと、その窓で二重アタッチを自分で作る。
			// 毎回引き直し、切替中はそもそも手を出さない（切替側の復元経路に任せる）。
			if (this.workspaceSwitchService.isSwitching) {
				return false;
			}
			const livePersistentProcessIds = this.listHeldPtyIds();
			// 台帳 (`_restoredPersistentProcessScopes`) のキーは「前セッションの PTY ID」だが
			// `detail.id` は今セッションの ID。旧表を新 ID で引くと別スコープのタグを拾い、
			// 誤った stateKey で park されて `…ForScope` / `retireScope` の全経路へ伝播する。
			// **引く ID を先に選んでから1回だけ引く**こと。ルックアップ結果に `??` を掛けると、
			// revive 元 ID が分かっているのに引けなかった時に生 ID へ落ちてしまい、
			// 塞いだはずの「旧表を新 ID で引く」誤りがそのまま復活する
			// (同じ意図の純粋関数 common/paradisTerminalProcessScope.ts の paradisLookupInstanceScope と同型)。
			// 常駐から引き取った端末は**今世代の ID しか持たない**（前世代の ID は常駐に預けて
			// いないので復元しようがない）。それを旧表へ当てるのは、すぐ上が禁じている
			// 「旧表を新 ID で引く」そのもので、当たれば別スコープのタグを拾う。引く ID の選び方と
			// nonce への退避は `paradisLookupProcessDetailScope` に寄せてある。
			const stateKey = paradisLookupProcessDetailScope(detail, persistentProcessScopes, this._restoredNonceScopes);
			// 共通ターミナルだった孤児はスペースに属さないので、所属が引けなくてもパネルへ戻す（Q146）。
			const sharedPanelOrphan = paradisShouldReviveSharedPanelOrphan({
				sharedPanel: this._sharedPanel,
				stateKey,
				nonce: paradisTerminalIdentityNonce(detail.shellIntegrationNonce),
				sharedPanelNonces,
				detail,
			});
			if (!detail.isOrphan
				|| detail.workspaceId !== workspaceId
				|| detail.isFeatureTerminal === true
				|| detail.hideFromUser === true
				|| livePersistentProcessIds.has(detail.id)
				|| (stateKey === undefined && !sharedPanelOrphan)
				|| (stateKey !== undefined && stateKey === this.workspaceSwitchService.activeStateKey)) {
				continue;
			}
			// 繋ぎ直しに失敗し続ける PTY は、上限の回数で諦める。諦めないと完走扱いにならず
			// （消えたスペースの自動退役が見送られたまま）、切り替えのたびに空のシェルを起こしては
			// 閉じることになる。nonce 台帳の prune は起動時の1回だけなので、後から完走しても走らない。
			const reattachKey = paradisTerminalIdentityNonce(detail.shellIntegrationNonce) ?? `id:${detail.id}`;
			if ((this._orphanReattachFailures.get(reattachKey) ?? 0) >= ParadisTerminalWorkspaceScope.MAX_ORPHAN_REATTACH_ATTEMPTS) {
				continue;
			}
			const recordReattachFailure = () => {
				this._orphanReattachFailures.set(reattachKey, (this._orphanReattachFailures.get(reattachKey) ?? 0) + 1);
				complete = false;
			};
			try {
				if (stateKey === undefined) {
					// 所属が引けずにここまで来るのは共通ターミナルの孤児だけ（上の条件）。
					if (!await this.reviveSharedPanelOrphan(detail, duplicatedNonces)) {
						if (this._store.isDisposed) {
							return false;
						}
						recordReattachFailure();
					}
					continue;
				}
				// `detail.id` は listProcesses 由来＝**今世代の ID**。ここで findRevivedId を立てると
				// `getRevivedPtyNewId` が旧 ID をキーにした `_revivedPtyIdMap` を引き、旧 ID 空間と
				// 新 ID 空間の衝突で別の PTY へリダイレクトされ得る（この修正が塞いだ穴と同じもの）。
				// 初回は今世代の番号のまま繋ぐ（照合付きにすると、同じ nonce の別の PTY へ繋ぎ替わることがある。
				// 繋いでいる PTY は孤児の一覧に出ないので、重複を数え切れない）。繋げた後で、pty host の再起動後の
				// relaunch 用に照合付きの attach 先へ差し替える（paradisOrphanAttachTarget）。
				const instance = this.terminalInstanceService.createInstance({ attachPersistentProcess: { ...detail, findRevivedId: false } }, TerminalLocation.Editor);
				// 起動の前に閉じられた端末の processReady は解決しないので、閉じられたら待つのをやめる
				// （下の ID の確かめで失敗として扱う）。期限は付けない。遅れて元の PTY に繋がる相手を
				// 期限で畳むと、その PTY を手放すことになる。
				await paradisWaitForProcessReady(instance, Infinity);
				// 繋ぎ直しに失敗すると、upstream は黙って新しいシェルを起こす（`terminalProcessManager`）。
				// `processReady` はそれでも成功するので、ID を確かめないと空のシェルをこのスペースへ
				// 入れてしまう。元の PTY は取り戻せていないので、完走扱いにもしない。
				if (this._store.isDisposed || instance.persistentProcessId !== detail.id || !paradisParkTerminalEditorInstance(instance, stateKey)) {
					// 再接続に失敗した (persistentProcessId が確定しなかった) インスタンスは
					// どの一覧にも属さないため、放置すると不可視のままリークする。
					instance.dispose(TerminalExitReason.Shutdown);
					// 起こし直したシェルの控え（どのスペースのフォルダで起こしたか）も捨てる。この端末は
					// どの一覧にも載らないので、破棄時の掃除（`trackInstanceRetirement`）が走らない。
					this._restartedShellScopes.delete(instance.instanceId);
					paradisForgetRestartedTerminal(instance.instanceId);
					if (this._store.isDisposed) {
						return false;
					}
					recordReattachFailure();
					continue;
				}
				// pty host が再起動したときの relaunch は、この attach 先をそのまま使う。照合付きへ差し替える
				instance.shellLaunchConfig.attachPersistentProcess = paradisOrphanAttachTarget(detail, !duplicatedNonces.has(detail.shellIntegrationNonce));
				// 次の周回で listHeldPtyIds() を引き直すので、手元の集合へ足す必要は無い
				// （park 台帳に入った時点で collectLiveInstances から見えるようになる）。
				// park台帳への登録はterminalServiceのイベントに乗らないため、スコープ確定の
				// 変更イベントで購読側（モバイルリレー等）へ「新しいliveペインが増えた」ことを伝える。
				this._instanceScopes.set(instance.instanceId, stateKey);
				this._stableScopeTracker.observe(instance.instanceId, { kind: 'managed', stateKey });
			} catch (error) {
				onUnexpectedError(error);
				recordReattachFailure();
			}
		}
		if (adoption === 'pending') {
			this.retryOrphanRevivalAfterAdoption();
		}
		return complete;
	}

	/**
	 * 引き取りが終わるのを待って、拾い直しをやり直す。
	 *
	 * 引き取りの途中の一覧で回った拾い直しは「済んだ」にならず、何もしなければ次のスペースの
	 * 切り替えまでやり直さない。その間、ほかのスペースの端末はモバイルにも出ない。pty ホストからは
	 * 終わりの知らせが来ないので、間を置いて聞き直す（上限つき）。
	 */
	private retryOrphanRevivalAfterAdoption(): void {
		if (this._adoptionRetry.value !== undefined || this._adoptionRetryAttempts >= ParadisTerminalWorkspaceScope.MAX_ADOPTION_RETRY_ATTEMPTS || this._store.isDisposed) {
			return;
		}
		this._adoptionRetry.value = disposableTimeout(async () => {
			this._adoptionRetry.clear();
			this._adoptionRetryAttempts++;
			if (await paradisPtyAdoptionState() === 'pending') {
				this.retryOrphanRevivalAfterAdoption();
				return;
			}
			// 終わったのを見たら回数を戻す。窓を開いたまま pty ホストが起き直すと、次の引き取りでまた
			// 聞き直しが要る。前の回の残りで上限に届いていると、そのときに一度も聞き直さない。
			this._adoptionRetryAttempts = 0;
			void this.retryOrphanRevivalIfInterrupted();
		}, ParadisTerminalWorkspaceScope.ADOPTION_RETRY_INTERVAL_MS);
	}

	/**
	 * 共通ターミナルだった孤児 PTY を、パネルの端末として繋ぎ直す（Q146）。
	 *
	 * 繋ぎ直しに失敗すると upstream は黙って新しいシェルを起こすので、ID を確かめて、別物なら畳む
	 * （エディタのタブへ戻す経路と同じ）。
	 *
	 * @returns 元の PTY に繋ぎ直せたか。
	 */
	private async reviveSharedPanelOrphan(detail: IProcessDetails, duplicatedNonces: ReadonlySet<string>): Promise<boolean> {
		const instance = await this.terminalService.createTerminal({ config: { attachPersistentProcess: { ...detail, findRevivedId: false } }, location: TerminalLocation.Panel });
		// 閉じられたら待つのをやめる（上のエディタのタブへ戻す経路と同じく、期限は付けない）。
		await paradisWaitForProcessReady(instance, Infinity);
		if (!this._store.isDisposed && instance.persistentProcessId === detail.id) {
			// pty host が再起動したときの relaunch は、この attach 先をそのまま使う。照合付きへ差し替える
			instance.shellLaunchConfig.attachPersistentProcess = paradisOrphanAttachTarget(detail, !duplicatedNonces.has(detail.shellIntegrationNonce));
			return true;
		}
		instance.dispose(TerminalExitReason.Shutdown);
		this._restartedShellScopes.delete(instance.instanceId);
		paradisForgetRestartedTerminal(instance.instanceId);
		return false;
	}

	/**
	 * 孤児のうち、共通ターミナルだったと分かるものの nonce。
	 *
	 * 前のバージョンからパネルの端末を共通ターミナルへ移したときの控え（元の所属）にある nonce も
	 * 共通ターミナルのもの。この控えの仕組みより前に常駐へ取り残された端末は、そちらでしか見分けられない。
	 */
	private sharedPanelOrphanNonces(): ReadonlySet<string> {
		if (!this._sharedPanel) {
			return new Set();
		}
		const former = paradisParseTerminalNonceScopeStorage(this.storageService.get(ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY, StorageScope.WORKSPACE) ?? '') ?? new Map<string, string>();
		return new Set([...this._sharedPanelNonces, ...former.keys()]);
	}

	/** 共通ターミナルの nonce を控える。控え済みなら書かない。 */
	private rememberSharedPanelNonce(instance: ITerminalInstance): void {
		const nonce = this.instanceNonce(instance);
		const next = nonce === undefined ? undefined : paradisRememberSharedPanelNonce(this._sharedPanelNonces, nonce);
		if (next !== undefined) {
			this.storeSharedPanelNonces(next);
		}
	}

	/**
	 * エディタのタブへ移した端末は、共通ターミナルの控えから外す（スペースの持ち物になる）。
	 *
	 * 移行時に控えた元の所属（`SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY`）からも外す。孤児の復活は
	 * そちらの nonce も共通ターミナルの印として読む（`sharedPanelOrphanNonces`）ので、残すと
	 * エディタへ移した端末を後でパネルが取りに来る。
	 */
	private forgetSharedPanelNonce(instance: ITerminalInstance): void {
		const nonce = this.instanceNonce(instance);
		if (nonce === undefined) {
			return;
		}
		const next = paradisForgetSharedPanelNonce(this._sharedPanelNonces, nonce);
		if (next !== undefined) {
			this.storeSharedPanelNonces(next);
		}
		const formerKey = ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY;
		const former = paradisParseTerminalNonceScopeStorage(this.storageService.get(formerKey, StorageScope.WORKSPACE) ?? '');
		if (!former?.delete(nonce)) {
			return;
		}
		if (former.size === 0) {
			this.storageService.remove(formerKey, StorageScope.WORKSPACE);
			return;
		}
		const raw = paradisSerializeTerminalNonceScopeStorage(former);
		if (raw !== undefined) {
			this.storageService.store(formerKey, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	private storeSharedPanelNonces(nonces: readonly string[]): void {
		this._sharedPanelNonces = nonces;
		const key = ParadisTerminalWorkspaceScope.SHARED_PANEL_NONCES_STORAGE_KEY;
		if (nonces.length === 0) {
			this.storageService.remove(key, StorageScope.WORKSPACE);
		} else {
			this.storageService.store(key, JSON.stringify(nonces), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/**
	 * 孤児 PTY を nonce で引けるようにする。`listProcesses()` は最後に `isOrphan` で絞っているので、
	 * 返ってくるのは「今どの renderer も掴んでいない = 安全に attach してよい」ものだけになる。
	 */
	private async listOrphanPtyIdsByNonce(): Promise<ReadonlyMap<string, IParadisTerminalOrphanPty>> {
		const result = new Map<string, IParadisTerminalOrphanPty>();
		try {
			const backend = await this.terminalInstanceService.getBackend(this.environmentService.remoteAuthority);
			const details = await backend?.listProcesses();
			if (details === undefined || this._store.isDisposed) {
				return result;
			}
			// pty host 側の orphan 判定は「まだ分からない」PTY についてレンダラーへ問い合わせて
			// 返事を待つ (ptyService の _isOrphaned)。所要時間がこの件数に比例するなら、孤児候補
			// だけを判定する方向で往復を減らせる。手元の計測では件数が動かず確かめられなかった。
			setParadisSpanAttributes({ safe_pty_processes: details.length });
			const workspaceId = this.workspaceContextService.getWorkspace().id;
			// 同じ nonce が2件返ることは無い想定だが、万一あれば同一性を証明できないので両方捨てる。
			const seen = new Set<string>();
			const duplicated = new Set<string>();
			for (const detail of details) {
				const nonce = paradisTerminalIdentityNonce(detail.shellIntegrationNonce);
				if (nonce === undefined || detail.workspaceId !== workspaceId) {
					continue;
				}
				if (seen.has(nonce)) {
					duplicated.add(nonce);
					result.delete(nonce);
					continue;
				}
				seen.add(nonce);
				const restoredStateKey = paradisLookupProcessDetailScope(
					detail,
					this._restoredPersistentProcessScopes,
					this._restoredNonceScopes,
				);
				const currentNonceStateKey = this._nonceScopes.get(nonce);
				// A stale/colliding ledger cannot prove ownership. Unknown and disagreeing owners are both
				// excluded rather than allowing nonce identity alone to move a terminal across spaces.
				if (restoredStateKey !== undefined && currentNonceStateKey !== undefined
					&& restoredStateKey !== currentNonceStateKey) {
					continue;
				}
				const stateKey = currentNonceStateKey ?? restoredStateKey;
				if (stateKey === undefined) {
					continue;
				}
				result.set(nonce, { id: detail.id, stateKey });
			}
			for (const nonce of duplicated) {
				result.delete(nonce);
			}
		} catch (error) {
			onUnexpectedError(error);
		}
		return result;
	}

	/**
	 * 旧 ID 台帳を nonce 台帳へ翻訳する。
	 *
	 * この版で初めて nonce 台帳を持つので、翻訳しないと前セッションから引き継いだ端末が
	 * 「nonce では引けない」状態から始まる。ID 台帳がまだ prune される前に橋を架けておく。
	 *
	 * 対応表にできるのは、渡された一覧に居る PTY だけ。`listProcesses()` は孤児だけを返すので、
	 * 既に attach 済みの端末はここには来ない。そちらは live なので `recordNonceScopes` が
	 * 通常経路で書く。この関数が埋めるのは「まだ誰も掴んでいない前セッションの端末」の分。
	 */
	private migrateProcessScopesToNonceScopes(
		details: readonly IProcessDetails[],
		workspaceId: string,
		persistentProcessScopes: ReadonlyMap<number, string>,
	): void {
		const nonceByPtyId = new Map<number, string>();
		// `scopeLookupId` には「旧 ID 空間の revive 元」と「新 ID 空間の生 ID」が混ざる。どちらも
		// 同じ小さな整数空間なので衝突しうる。Map のキーにする以上、衝突を放置すると片方の nonce が
		// 黙って捨てられ、残った nonce に別端末の stateKey が結びつく。nonce は不変なので、その
		// 誤対応は永久に固定される。同一性を証明できない以上、両方見送る
		// （`listOrphanPtyIdsByNonce` が同じ nonce の重複に対して取っている防御と同じ形）。
		const duplicated = new Set<number>();
		for (const detail of details) {
			const nonce = paradisTerminalIdentityNonce(detail.shellIntegrationNonce);
			// 母集団は孤児ループと揃える。機能端末やユーザーに見せない端末は所属を持たない。
			if (nonce === undefined || detail.workspaceId !== workspaceId
				|| detail.isFeatureTerminal === true || detail.hideFromUser === true) {
				continue;
			}
			// 台帳のキーは「前セッションの PTY ID」で、`detail.id` は今世代の ID。revive 元が
			// 分かっているならそちらで引く（引く ID を先に1つ選ぶ形。ルックアップ結果へ `??` を
			// 掛けるのは別の誤りで、孤児ループのコメントが禁じているのはそちら）。
			// 引き取った端末の nonce は既に台帳の鍵そのものなので、翻訳する相手が居ない。それどころか
			// 今世代の ID を旧表の鍵として登録すると、別端末の記録に nonce を結び付けてしまい、
			// nonce は不変なのでその誤対応は永久に残る。`paradisProcessDetailScopeLookupId` が
			// そういう端末に `undefined` を返す。
			const scopeLookupId = paradisProcessDetailScopeLookupId(detail);
			if (scopeLookupId === undefined) {
				continue;
			}
			if (nonceByPtyId.has(scopeLookupId)) {
				duplicated.add(scopeLookupId);
				continue;
			}
			nonceByPtyId.set(scopeLookupId, nonce);
		}
		for (const scopeLookupId of duplicated) {
			nonceByPtyId.delete(scopeLookupId);
		}
		if (nonceByPtyId.size === 0) {
			return;
		}
		// 読み側にだけ入れる。前セッションの対応であって、今セッションで live になったわけではない。
		const migrated = paradisMigrateProcessScopesToNonceScopes(this._restoredNonceScopes, persistentProcessScopes, nonceByPtyId);
		if (migrated.size === 0) {
			return;
		}
		// 保存するのは書き側なので、**今回足した分だけ**をそちらへ写す。読み側の全件を写すと
		// prune で落とした死んだ記録まで復活してしまう。
		for (const [nonce, stateKey] of migrated) {
			this._nonceScopes.set(nonce, stateKey);
		}
		this.persistNonceMapping();
	}

	/** このウィンドウのインスタンスが掴んでいる PTY ID（park 中・background 含む）。 */
	private listHeldPtyIds(): ReadonlySet<number> {
		const ids = new Set<number>();
		for (const instance of this.collectLiveInstances().values()) {
			const persistentProcessId = this.getPersistentProcessId(instance);
			if (persistentProcessId !== undefined) {
				ids.add(persistentProcessId);
			}
		}
		return ids;
	}

	private refreshAllStableScopes(): readonly ITerminalInstance[] {
		const instances = [...this.collectLiveInstances().values()];
		for (const instance of instances) {
			this.syncSharedPanelInstance(instance);
			this.ensureScopeCandidate(instance);
			this.recordRecoveredScopeIfUnassigned(instance);
			this.trackInstanceRetirement(instance);
			this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
		}
		this.recordPersistentProcessScopes(instances);
		return instances;
	}

	private trackInstanceRetirement(instance: ITerminalInstance): void {
		this._instanceRetirementTracker.track(instance, instanceId => {
			const persistentProcessId = this.getPersistentProcessId(instance);
			paradisRetireInstanceScope(
				this._instanceScopes,
				this._persistentProcessScopes,
				this.toScopedInstance(instance),
				this._instanceIdByPersistentProcessId,
				instance.exitReason === TerminalExitReason.Shutdown,
			);
			if (persistentProcessId !== undefined && this._instanceIdByPersistentProcessId.get(persistentProcessId) === instanceId) {
				this._instanceIdByPersistentProcessId.delete(persistentProcessId);
			}
			this._instanceRecords.retire(instanceId);
			paradisForgetRestartedTerminal(instanceId);
			this._stableScopeTracker.retire(instanceId);
			this.persistMapping();
		});
	}

	private ensureScopeCandidate(instance: ITerminalInstance): void {
		if (!this._candidateCapturedInstances.has(instance.instanceId)) {
			this._candidateCapturedInstances.add(instance.instanceId);
			this._activeScopeCandidates.set(
				instance.instanceId,
				paradisTakeTerminalCreationScopeLease(instance.shellLaunchConfig) ?? this.workspaceSwitchService.activeStateKey,
			);
			// 端末が現れた瞬間にしか読めない。スペース切り替えの復元区間を抜けると消えるため、
			// 後から「この端末はどの working set から出てきたのか」を引き直すことはできない。
			const restoreStateKey = paradisTerminalRestoreStateKey(instance.shellIntegrationNonce);
			if (restoreStateKey !== undefined) {
				this._restoreScopeCandidates.set(instance.instanceId, restoreStateKey);
			}
			if (instance.shellLaunchConfig.attachPersistentProcess !== undefined) {
				this._restoredInstances.add(instance.instanceId);
			}
		}
		if (this._initialCwdResolutions.has(instance)) {
			return;
		}
		const resolution = instance.processReady
			.then(() => instance.getInitialCwd())
			.then(initialCwd => {
				if (instance.isDisposed) {
					return;
				}
				if (initialCwd.length > 0) {
					this._initialCwds.set(instance.instanceId, initialCwd);
				}
				this._initialCwdResolvedInstances.add(instance.instanceId);
				this.recordRecoveredScopeIfUnassigned(instance);
				// cwd より先に所属が入っていた端末（タグ付け済みのグループへ後から入った分）は、
				// 上の呼び出しでは「所属あり」で素通りする。cwd が別のスペースを指していればここで移す。
				this.correctGuessedScopesFromInitialCwd([instance]);
				this.tagUntaggedGroups();
				this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
				this.recordPersistentProcessScopes([instance]);
				this.persistMapping();
			}, () => {
				if (!instance.isDisposed) {
					this._initialCwdResolvedInstances.add(instance.instanceId);
					this.recordRecoveredScopeIfUnassigned(instance);
					this.tagUntaggedGroups();
					this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
					this.recordPersistentProcessScopes([instance]);
					this.persistMapping();
				}
			});
		this._initialCwdResolutions.set(instance, resolution);
	}

	private recordPersistentProcessScopes(instances: readonly ITerminalInstance[]): void {
		// nonce 台帳は pid の確定を待たない。ID 台帳が「pid 未確定のうちは書けない」せいで
		// 漏らしていた端末を、同じ呼び出し地点から取りこぼさずに拾うため先に書く。
		this.recordNonceScopes(instances);
		for (const instance of instances) {
			const persistentProcessId = this.getPersistentProcessId(instance);
			if (persistentProcessId === undefined) {
				continue;
			}
			const previousPersistentProcessId = this._persistentProcessIdByInstance.get(instance.instanceId);
			if (previousPersistentProcessId !== undefined && previousPersistentProcessId !== persistentProcessId) {
				if (this._instanceIdByPersistentProcessId.get(previousPersistentProcessId) === instance.instanceId) {
					this._instanceIdByPersistentProcessId.delete(previousPersistentProcessId);
					this._persistentProcessScopes.delete(previousPersistentProcessId);
				}
			}
			this._persistentProcessIdByInstance.set(instance.instanceId, persistentProcessId);
			this._instanceIdByPersistentProcessId.set(persistentProcessId, instance.instanceId);
		}
		// 借り物の所属は pid 台帳にも書かない。書くと1度のリロードで確定値として読み戻され
		// （pid は同じ pty host 世代なら変わらない）、cwd による訂正の機会が永久に来なくなる。
		paradisRecordPersistentProcessScopes(
			this._instanceScopes,
			this._persistentProcessScopes,
			instances.filter(instance => !this._inheritedGroupScopes.has(instance.instanceId)).map(instance => this.toScopedInstance(instance)),
		);
	}

	private getPersistentProcessId(instance: ITerminalInstance): number | undefined {
		const persistentProcessId = instance.persistentProcessId
			?? this._persistentProcessIdByInstance.get(instance.instanceId)
			?? instance.shellLaunchConfig.attachPersistentProcess?.id;
		// 正体を証明できない入力は、attach させないために存在しない負の ID へ潰されている
		// (paradisTerminalEditorRevive.ts)。attach 失敗が確定するまでの窓でこれを拾うと、
		// 負の ID が scope 台帳に入り persistMapping で永続化されてしまう。
		return persistentProcessId !== undefined && persistentProcessId >= 0 ? persistentProcessId : undefined;
	}

	private toScopedInstance(instance: ITerminalInstance): { readonly instanceId: number; readonly persistentProcessId?: number } {
		const persistentProcessId = this.getPersistentProcessId(instance);
		return persistentProcessId === undefined
			? { instanceId: instance.instanceId }
			: { instanceId: instance.instanceId, persistentProcessId };
	}

	private toRestoredScopedInstance(instance: ITerminalInstance): IParadisScopedTerminalInstanceLike {
		const attachTarget = instance.shellLaunchConfig.attachPersistentProcess;
		return attachTarget === undefined
			? { instanceId: instance.instanceId }
			: {
				instanceId: instance.instanceId,
				persistentProcessId: attachTarget.id,
				restoredPersistentProcessId: attachTarget.paradisRevivedFromPersistentProcessId,
				currentPersistentProcessIdOnly: attachTarget.paradisAdopted === true || attachTarget.paradisResolvedToCurrentPtyId === true,
			};
	}

	/**
	 * このグループの所属リポジトリを、構成インスタンスから引く。
	 * 今セッション中に一度でもタグ付けしたことがあれば `_instanceScopes` が最新の対応を持つ
	 * (グループオブジェクトが作り直されても instanceId は安定するため)。
	 * 今セッションでまだ一度もタグ付けしていない (リロード直後の復元グループ) 場合のみ、
	 * persistent process台帳にフォールバックする。
	 */
	private resolveGroupScope(group: ITerminalGroup): string | undefined {
		return paradisLookupInstanceScope(this._instanceScopes, this._restoredPersistentProcessScopes, group.terminalInstances.map(instance => this.toRestoredScopedInstance(instance)));
	}

	private resolveGroupInitialCwdScope(group: ITerminalGroup): string | undefined {
		for (const instance of group.terminalInstances) {
			const stateKey = this.resolveInstanceInitialCwdScope(instance);
			if (stateKey !== undefined) {
				return stateKey;
			}
		}
		return undefined;
	}

	private resolveInstanceInitialCwdScope(instance: ITerminalInstance): string | undefined {
		if (!this._initialCwdResolvedInstances.has(instance.instanceId) || !this._worktreeSnapshotReady) {
			return undefined;
		}
		return paradisResolveInitialCwdScope(this._initialCwds.get(instance.instanceId), this.collectScopeRoots());
	}

	/** 登録済みのリポジトリと、一覧に載っている worktree の root。 */
	private collectScopeRoots(): IParadisTerminalScopeRoot[] {
		const roots: IParadisTerminalScopeRoot[] = [];
		const connectedAuthority = this.remoteAgentService.getConnection()?.remoteAuthority;
		for (const repository of this.workspaceSwitchService.repositories) {
			const repositoryRoot = paradisScopeRootPath(repository.uri, connectedAuthority);
			if (repositoryRoot !== undefined) {
				roots.push({ root: repositoryRoot, stateKey: repository.id });
			}
			for (const worktree of this.worktreeService.getWorktrees(repository.id)) {
				const worktreeRoot = worktree.missing ? undefined : paradisScopeRootPath(worktree.uri, connectedAuthority);
				if (worktreeRoot !== undefined) {
					roots.push({ root: worktreeRoot, stateKey: paradisWorktreeStateKey(worktree.uri) });
				}
			}
		}
		return roots;
	}

	private recordRecoveredScopeIfUnassigned(instance: ITerminalInstance): void {
		this.ensureScopeCandidate(instance);
		if (this._instanceScopes.has(instance.instanceId) || this.isSharedPanelInstance(instance) || paradisIsTerminalSpaceFree(instance.instanceId)) {
			return;
		}
		// タグ付け済みのグループへ後から加わった端末（split、background からの復帰、park 台帳から
		// 開き直された端末）はここを通る。`tagUntaggedGroups` はタグ付け済みのグループを丸ごと
		// 飛ばすので、ここで突き合わせないと、グループの所属が印も突き合わせも無しに確定して
		// 台帳へ焼き付く（cwd 解決前に通ると訂正の機会も無くなる）。
		const groupStateKey = this.getGroupStateKey(instance.instanceId);
		if (groupStateKey !== undefined) {
			this.reconcileGroupScope(instance, groupStateKey);
			return;
		}
		// park 台帳の stateKey は「そのスペースの持ち物として明示的に待避した」履歴なので、
		// 同居しているだけのグループとは違い、そのまま確定として扱ってよい。
		const parkedEditorStateKey = this.getParkedEditorStateKey(instance.instanceId);
		if (parkedEditorStateKey !== undefined) {
			this._instanceScopes.set(instance.instanceId, parkedEditorStateKey);
			this._activeFallbackInstances.delete(instance.instanceId);
			return;
		}
		// nonce 台帳を ID 台帳より先に引く。ID 台帳が漏らした端末（pid 未確定のまま落ちた、
		// revive で ID が振り直された）をここで拾えるのが狙い。食い違いは ID 台帳を採るので、
		// 従来引けていた端末の結果は変わらない。
		const processStateKey = paradisRestorePersistentProcessScope(this._instanceScopes, this._restoredPersistentProcessScopes, this.toRestoredScopedInstance(instance));
		const restoredStateKey = paradisResolveNonceScope(
			this._restoredNonceScopes,
			this.instanceNonce(instance),
			processStateKey,
			disagreement => this.reportNonceScopeDisagreement(instance, disagreement),
		);
		if (restoredStateKey !== undefined) {
			this._instanceScopes.set(instance.instanceId, restoredStateKey);
			this._activeFallbackInstances.delete(instance.instanceId);
			return;
		}
		// 繋ぎ直しに失敗して起こし直したシェルの cwd は、持ち主ではなく「そのとき開いていたフォルダ」
		// （切り替え中なら切り替え元）で決まっている。cwd を証拠に採る前に、出てきた working set と
		// 固定した補助ウィンドウを引く。どちらも無いとき（起動時のメインウィンドウ）だけ従来どおり cwd へ進む。
		if (this._restoredInstances.has(instance.instanceId) && paradisWasTerminalShellRestarted(instance.instanceId)) {
			const restartedStateKey = paradisRestartedShellRecordScope({
				restartOwner: this._restartedShellScopes.get(instance.instanceId),
				workingSet: this.editorContainerStateKey(instance),
				pinnedWindow: this.pinnedWindowStateKey(instance),
			});
			if (restartedStateKey !== undefined) {
				this._instanceScopes.set(instance.instanceId, restartedStateKey);
				this._activeFallbackInstances.delete(instance.instanceId);
				return;
			}
		}
		const initialCwdStateKey = this.resolveInstanceInitialCwdScope(instance);
		const candidate = paradisResolveTerminalScopeCandidate({
			initialCwdResolved: this._initialCwdResolvedInstances.has(instance.instanceId),
			worktreeSnapshotReady: this._worktreeSnapshotReady,
			initialCwdStateKey,
			activeStateKeyCandidate: this._activeScopeCandidates.get(instance.instanceId),
			// 復元された端末かどうか。新しく開かれた端末は今までどおり作成時のスペースへ寄せる。
			// 初出時に控えた値を見る（生の `attachPersistentProcess` は attach 失敗で消える）。
			// ここだけ生読みすると、attach に失敗した復元端末が新規端末として扱われて
			// アクティブスペースの推測が入り、待避の判定材料 (`hasScope`) まで崩れる。
			restoredFromPersistentProcess: this._restoredInstances.has(instance.instanceId),
		});
		if (candidate.status === 'resolved' && candidate.stateKey !== undefined) {
			this._instanceScopes.set(instance.instanceId, candidate.stateKey);
			if (initialCwdStateKey === undefined && candidate.stateKey === this._activeScopeCandidates.get(instance.instanceId)) {
				this._activeFallbackInstances.add(instance.instanceId);
			} else {
				this._activeFallbackInstances.delete(instance.instanceId);
			}
			return;
		}
		// ここまでで所属が出なかった端末でも、エディタ領域のものは容れ物が根拠になる（下記参照）。
		// 判定材料が揃う前 (pending) に確定させないよう、resolved まで待ってから引く。
		const containerStateKey = candidate.status === 'resolved' ? this.editorContainerStateKey(instance) : undefined;
		if (containerStateKey !== undefined) {
			this._instanceScopes.set(instance.instanceId, containerStateKey);
			this._activeFallbackInstances.delete(instance.instanceId);
		}
	}

	/**
	 * エディタ領域の端末が「どのスペースの持ち物か」を、それが入っている容れ物から引く。
	 *
	 * パネルのグループは全スペース分がまとめて復元されるので、「今そこに在る」ことは所属の根拠に
	 * ならない（だから根拠の無い復元グループは待避させる）。エディタ領域は事情が逆で、端末は
	 * スペースごとの working set の中にしか存在せず、別スペースのものは切り替えるまで復元すら
	 * されない。つまり「今この working set から出てきた」こと自体が根拠になる。
	 *
	 * **根拠にできるのは復元先スペースが分かっている経路だけ**。分からない経路（起動時のエディタ
	 * 復元、補助ウィンドウの復元など）で「今アクティブなスペース」に落とすのは根拠ではなく推測で、
	 * それを確定として記録すると台帳へ焼き付いて park と退役時の破棄の対象になる。別スペースに
	 * 固定した補助ウィンドウの端末が、起動時にメインウィンドウのスペースへ吸い込まれ、そのスペース
	 * を離れた瞬間に見えていたタブごと detach される、という壊れ方をする。記録しなければ従来どおり
	 * `paradisResolveTerminalBindingScope` が最後にアクティブスペースへ落とすだけで済む
	 * （見え方は同じで、台帳に残らないぶん後から直せる）。
	 */
	private editorContainerStateKey(instance: ITerminalInstance): string | undefined {
		if (!this.terminalEditorService.instances.includes(instance)) {
			return undefined;
		}
		return this._restoreScopeCandidates.get(instance.instanceId);
	}

	/**
	 * エディタのタブが、別のスペースに固定した補助ウィンドウに居るならそのスペース。
	 * メインウィンドウは「今アクティブなスペース」を答えるだけで根拠にならないので除く。
	 */
	private pinnedWindowStateKey(instance: ITerminalInstance): string | undefined {
		if (!this.terminalEditorService.instances.includes(instance)) {
			return undefined;
		}
		// 入力の登録と一覧の更新がずれる瞬間は引けない（upstream は投げる）。そのときは根拠なしとして扱う。
		try {
			const input = this.terminalEditorService.getInputFromResource(instance.resource);
			const group = input.group ?? this.editorGroupsService.groups?.find(candidate => candidate.contains(input));
			if (group === undefined || group.windowId === this.editorGroupsService.mainPart.windowId) {
				return undefined;
			}
			const scope = this.auxiliaryWindowScopeService.resolveGroup(group);
			return scope.kind === 'managed' ? scope.stateKey : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * 繋ぎ直しに失敗した復元タブの持ち主を、推測を交えずに引く（無ければ undefined）。
	 * 起こし直すシェルの開始フォルダを決めるために、PTY を起こす直前に呼ばれる。
	 */
	private resolveRestartedShellScope(instanceId: number, nonce: string): string | undefined {
		const instance = this.findLiveInstance(instanceId);
		if (instance !== undefined) {
			if (this.isSharedPanelInstance(instance)) {
				// 共通ターミナルに持ち主は無い。開始フォルダは upstream（共通ターミナルの設定）に任せる。
				return undefined;
			}
			// 端末が一覧に現れた直後で、まだ誰も控えていないことがある。容れ物はこの瞬間にしか読めない。
			this.ensureScopeCandidate(instance);
		}
		const guessed = this._activeFallbackInstances.has(instanceId) || this._inheritedGroupScopes.has(instanceId);
		// pid 台帳は引かない（`IParadisRestartedShellScopeEvidence.ledger` の注意を参照）。
		const stateKey = paradisPickRestartedShellScope({
			restoreContext: paradisTerminalRestoreStateKey(nonce),
			workingSet: this._restoreScopeCandidates.get(instanceId),
			parked: this.getParkedEditorStateKey(instanceId),
			ledger: this._restoredNonceScopes.get(nonce) ?? this._nonceScopes.get(nonce),
			recorded: guessed ? undefined : this._instanceScopes.get(instanceId),
			pinnedWindow: instance === undefined ? undefined : this.pinnedWindowStateKey(instance),
		});
		if (stateKey !== undefined) {
			this._restartedShellScopes.set(instanceId, stateKey);
		}
		// 復元の直後に pid 台帳から付けた所属は、attach に失敗した古い ID で引いた値であり得る。
		// タブが出てきた working set が分かっていて食い違うなら、そちらへ直す（容れ物の方が確かな根拠）。
		const containerStateKey = paradisTerminalRestoreStateKey(nonce) ?? this._restoreScopeCandidates.get(instanceId);
		const recordedStateKey = this._instanceScopes.get(instanceId);
		if (instance !== undefined && containerStateKey !== undefined && recordedStateKey !== undefined && recordedStateKey !== containerStateKey) {
			this.logService.warn(`[paradisTerminalScope] terminal ${instanceId} could not reattach and was recorded in another space than the working set it came from; keeping the working set's space`);
			this._instanceScopes.set(instanceId, containerStateKey);
			this._activeFallbackInstances.delete(instanceId);
			this._inheritedGroupScopes.delete(instanceId);
			// pid 台帳はここでは書かない。この時点の ID は失敗した古い番号で、新しいシェルの ID が
			// 決まったとき（`onAnyInstanceProcessIdReady`）に書き直される。
			this.recordNonceScopes([instance]);
			this._stableScopeTracker.observe(instanceId, this.resolveScope(instanceId));
		}
		return stateKey;
	}

	/**
	 * 確定していない所属（作られた時のスペースという推測、同居グループからの借り物）を、
	 * cwd が判明した時点で引き直す。どちらの印もここで訂正されることを前提に、台帳への
	 * 書き出しを控えている。
	 */
	private reevaluateActiveFallbackScopes(): void {
		let promoted = false;
		for (const instanceId of new Set([...this._activeFallbackInstances, ...this._inheritedGroupScopes])) {
			const instance = this.findLiveInstance(instanceId);
			if (instance === undefined) {
				this._activeFallbackInstances.delete(instanceId);
				this._inheritedGroupScopes.delete(instanceId);
				continue;
			}
			// cwd が主だが、worktree 一覧の確定で台帳が引けるようになることもある。
			// どちらでも「自前の根拠が出た」ことに変わりはないので、両方見る。
			const resolved = this.resolveInstanceInitialCwdScope(instance) ?? this.ownScopeEvidence(instance);
			if (resolved === undefined) {
				continue;
			}
			// 値が同じでも印は外す（自前の根拠へ昇格させる）。外し忘れると借り物のままどの台帳にも
			// 書かれず、次のセッションで根拠ゼロから始まってしまう。
			//
			// ここで `assignInstanceScope` を使ってはいけない。あれは「ユーザーの明示指定なので
			// グループごと動かす」経路で、同居している端末の所属まで突き合わせ無しに上書きする。
			// これは自動訂正なので、直したい1本だけを動かし、グループの扱いはタグ付けに任せる。
			this.promoteGuessedScope(instance, resolved);
			promoted = true;
		}
		if (promoted) {
			this.settlePromotedScopes();
		}
	}

	/**
	 * 推測・借り物の所属が入っている端末のうち、初期 cwd が**別のスペース**を指しているものを、
	 * そのスペースへ移す。その端末の cwd と worktree の一覧が揃った時点（初期 cwd の解決、
	 * 初期化バリアの通過）で呼ぶ。
	 *
	 * 動かすのは、cwd の最長一致で出たスペースが今入っている値と違い、かつ今の値より粗くない端末だけ
	 * （`paradisShouldMoveGuessedScopeToCwdScope`）。
	 * - 今の値が入れ子の worktree で、cwd の一致がそれを含む外側のリポジトリだった端末には触らない。
	 *   worktree が一覧にまだ載っていないだけかもしれず、載った通知でその worktree に確定する。
	 * - 一致しなかった端末と、値が同じだった端末には触らない。印を残し、確定への昇格・nonce 台帳への
	 *   書き出し・グループの置き直しは worktree の一覧の通知（`reevaluateActiveFallbackScopes`）に
	 *   任せる。ここで確定させると、一覧が欠けたままバリアを通った起動や、直後に入れ子の worktree が
	 *   現れる場面で、外側のリポジトリが確定値として台帳に残り、通知による自己修復が効かなくなる。
	 * - 値が違った端末は、通知の経路と同じく印を外して確定させる（cwd は自前の根拠で、cwd が
	 *   分かってから所属を入れる単独の新しい端末もこの時点の一覧で確定する）。
	 *
	 * 投げない。呼び出し元の後続（タグ付け・台帳の保存）は、ここが失敗しても走らせる。
	 */
	private correctGuessedScopesFromInitialCwd(instances: Iterable<ITerminalInstance>): void {
		try {
			let corrected = false;
			for (const instance of instances) {
				if (!this._activeFallbackInstances.has(instance.instanceId) && !this._inheritedGroupScopes.has(instance.instanceId)) {
					continue;
				}
				// cwd か worktree の一覧のどちらかが未確定なら undefined（揃った側の契機でやり直す）。
				const resolved = this.resolveInstanceInitialCwdScope(instance);
				if (resolved === undefined
					|| !paradisShouldMoveGuessedScopeToCwdScope(this._instanceScopes.get(instance.instanceId), resolved, this.collectScopeRoots())) {
					continue;
				}
				this.promoteGuessedScope(instance, resolved);
				corrected = true;
			}
			if (corrected) {
				this.settlePromotedScopes();
			}
		} catch (error) {
			onUnexpectedError(error);
		}
	}

	/** 推測・借り物だった1本の所属を、自前の根拠で確定させる（同居している端末は動かさない）。 */
	private promoteGuessedScope(instance: ITerminalInstance, stateKey: string): void {
		this._instanceScopes.set(instance.instanceId, stateKey);
		this._activeFallbackInstances.delete(instance.instanceId);
		this._inheritedGroupScopes.delete(instance.instanceId);
		this.recordPersistentProcessScopes([instance]);
		this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
	}

	private settlePromotedScopes(): void {
		this.rehomeGroupsWithoutAClaimingMember();
		// 昇格をここで保存する。呼び出し元はタグ付けが動いたときしか保存しないので、
		// 任せると「次のセッションで根拠ゼロから始まらないようにする」という目的に届かない。
		this.persistMapping();
	}

	/**
	 * 所属を主張する構成員が1人も居なくなったグループを、置き場所ごと計算し直す。
	 *
	 * 訂正は端末1本だけを動かす（グループごと動かすのはユーザーの明示指定のときだけ）。ところが
	 * `tagUntaggedGroups` はタグ付け済みのグループを丸ごと飛ばすので、放っておくとグループの
	 * 置き場所を直す契機がセッション中2度と来ない。1本しか入っていないグループでこれが起きると、
	 * 台帳は正しいのに**別のスペースの端末が今のスペースに出続ける**——避けたかった状態そのもの。
	 *
	 * まだその所属を主張する構成員が残っているグループは触らない（`chooseGroupStateKey` と同じ、
	 * 見えているものを勝手に隠さない側の判断）。
	 */
	private rehomeGroupsWithoutAClaimingMember(): void {
		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			return;
		}
		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		for (const [group, stateKey] of [...this._groupRepositories]) {
			const liveInstances = group.terminalInstances.filter(instance => !instance.isDisposed);
			if (liveInstances.length === 0
				|| liveInstances.some(instance => this.ownScopeEvidence(instance) === stateKey)) {
				continue;
			}
			const resolved = this.resolveGroupScope(group) ?? this.resolveGroupInitialCwdScope(group);
			const next = this.chooseGroupStateKey(group, resolved, activeStateKey);
			if (next === undefined || next === stateKey) {
				continue;
			}
			this.rehomeGroup(groupService, group, next, activeStateKey);
		}
	}

	/** グループを別のスペースへ移す（台帳と、実際に見えているかの両方を合わせる）。 */
	private rehomeGroup(groupService: TerminalGroupService, group: ITerminalGroup, stateKey: string, activeStateKey: string | undefined): void {
		const wasVisible = groupService.groups.includes(group);
		this.removeFromParkLedger(group);
		this._deferredParkGroups.delete(group);
		this._groupRepositories.set(group, stateKey);
		if (stateKey === activeStateKey) {
			if (!wasVisible) {
				groupService.paradisUnparkGroup(group);
			}
			return;
		}
		if (wasVisible) {
			this.parkGroup(groupService, group, stateKey);
			return;
		}
		// 既に隠れている。実体はそのままでよいので、待避先の台帳だけ付け替える。
		this.addToParkLedger(stateKey, group);
	}

	private tagUntaggedGroups(): void {
		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			return;
		}

		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		let changed = false;
		for (const group of [...groupService.groups]) {
			if (this._groupRepositories.has(group)) {
				continue;
			}
			// 共通ターミナルのグループはどのスペースにも置かない（park も待避もしない）。
			if (this.isSharedPanelGroup(group)) {
				for (const instance of group.terminalInstances) {
					this.syncSharedPanelInstance(instance);
				}
				continue;
			}
			for (const instance of group.terminalInstances) {
				this.ensureScopeCandidate(instance);
				this.recordRecoveredScopeIfUnassigned(instance);
			}

			// 既知の対応 (今セッション中のタグ付け実績、またはリロード前の保存済みマッピング) を
			// 優先する。initial cwd/worktree snapshotが未確定ならタグ付け自体を保留する。
			const resolvedStateKey = this.resolveGroupScope(group) ?? this.resolveGroupInitialCwdScope(group);
			const stateKey = this.chooseGroupStateKey(group, resolvedStateKey, activeStateKey);
			if (!stateKey) {
				// 所属が分からない復元グループは、アクティブスペースに置いたままにしない。
				// 台帳にも cwd にも根拠が無いのに表示すると、それは「今開いているスペースの
				// 持ち物」に見えてしまう＝混ざる。判定がまだ途中のもの（cwd や worktree 一覧の
				// 確定待ち）は対象外で、次の呼び出しでやり直す。
				if (this.isSettledUnattributedRestoredGroup(group)) {
					this.parkUnattributedGroup(groupService, group);
					changed = true;
				}
				continue;
			}

			this._groupRepositories.set(group, stateKey);
			this.recordInstanceScopes(group, stateKey, false, true);
			if (group === groupService.activeGroup && stateKey === activeStateKey) {
				this.rememberActiveGroup(group, stateKey);
			}
			changed = true;

			if (stateKey !== activeStateKey) {
				this.parkGroup(groupService, group, stateKey);
			}
		}
		if (changed) {
			this.persistMapping();
		}
	}

	/**
	 * その端末単体で言える所属（同居している他の端末からの伝播を除いた、自前の根拠）。
	 *
	 * どれも読むだけ。`paradisRestorePersistentProcessScope` は引くついでに `_instanceScopes` へ
	 * 書いてしまうので、ここでは使わない。
	 */
	private ownScopeEvidence(instance: ITerminalInstance): string | undefined {
		const recorded = this._instanceScopes.get(instance.instanceId);
		// 借り物・推測として入った値は自前の根拠ではないので、その場合だけ引き直す。
		if (recorded !== undefined
			&& !this._inheritedGroupScopes.has(instance.instanceId)
			&& !this._activeFallbackInstances.has(instance.instanceId)) {
			return recorded;
		}
		// 新しく開かれた端末は「作られた時のスペース」が自分の根拠。復元された端末にはそれが無い。
		if (!this._restoredInstances.has(instance.instanceId)) {
			return this._activeScopeCandidates.get(instance.instanceId);
		}
		// 優先順位は `recordRecoveredScopeIfUnassigned` と揃える。台帳と cwd が食い違う端末
		// （worktree を移した、入れ子のリポジトリで cwd が別スコープの root に最長一致した等）で
		// 答えが経路によって変わると、グループの突き合わせのたびに所属が書き換わる。
		// live 台帳は渡さない。渡すと上で除いたはずの借り物をここで拾い直してしまう。
		const processStateKey = paradisLookupInstanceScope(EMPTY_INSTANCE_SCOPES, this._restoredPersistentProcessScopes, [this.toRestoredScopedInstance(instance)]);
		return paradisResolveNonceScope(this._restoredNonceScopes, this.instanceNonce(instance), processStateKey)
			?? this.resolveInstanceInitialCwdScope(instance)
			?? this.editorContainerStateKey(instance);
	}

	/**
	 * グループを「どのスペースに置くか」を決める。
	 *
	 * `resolveGroupScope` は構成員の**配列順で最初に引けた1本**を採る。構成員の根拠が割れている
	 * グループでは、これはユーザーにもコードを読む人にも予測できない基準になる。表示単位が
	 * グループである以上どちらか一方は間違った場所に出るので、せめて基準を決めておく:
	 * **今見えているスペースを主張する構成員が居るなら、そちらに置く。**
	 *
	 * 隠す方に倒すと、ユーザーがたった今この分割ペインに開いた端末が、スペースを切り替えても
	 * いないのに画面から消える（隠れた先のスペースへ切り替えれば戻るが、消えた側からは
	 * どこへ行ったか分からない）。一方こちらに倒しても、各端末の所属は `reconcileGroupScope` が
	 * 自分の根拠のまま保つので、台帳が混ざることはない。混ざるのは見た目だけで、しかも既に
	 * そう見えていた状態が続くだけになる。
	 *
	 * この選択はタグ付けした瞬間の状況（どのスペースがアクティブか、どの構成員が先に根拠を
	 * 得たか）で決まるので、**同じ混在グループでもセッションごとに置き場所が変わりうる**。
	 * どちらへ倒したかは warn に残してある。
	 */
	private chooseGroupStateKey(group: ITerminalGroup, resolvedStateKey: string | undefined, activeStateKey: string | undefined): string | undefined {
		if (resolvedStateKey === undefined || activeStateKey === undefined || resolvedStateKey === activeStateKey) {
			return resolvedStateKey;
		}
		const claimsActive = group.terminalInstances.some(instance => !instance.isDisposed
			&& this.ownScopeEvidence(instance) === activeStateKey);
		if (!claimsActive) {
			return resolvedStateKey;
		}
		this.logService.warn(`[paradisTerminalScope] a group holds terminals from more than one space; showing it in the active space (${activeStateKey}) instead of ${resolvedStateKey} so nothing disappears from under the user`);
		return activeStateKey;
	}

	/**
	 * グループから所属を引き継ぐときに、構成員それぞれの自前の根拠と突き合わせる。
	 *
	 * グループの所属は「最初に根拠の引けた1本」から決まり、表示も待避もグループ単位でしかできない
	 * ので、同居している端末へ所属が伝わること自体は避けられない。避けられるのは、それを**確定**
	 * として台帳へ焼き付けることの方。
	 * - 自前の根拠が無い構成員: 借り物の印を付ける（どの台帳にも書かず、cwd が判明したら訂正する）
	 * - 自前の根拠がグループと食い違う構成員: 上書きしない。自分の根拠の方を残す
	 *   （グループの見た目は1つでも、どのスペースの持ち物かという答えまで混ぜる理由は無い）
	 */
	private reconcileGroupScope(instance: ITerminalInstance, stateKey: string): void {
		const own = this.ownScopeEvidence(instance);
		if (own === undefined) {
			this._inheritedGroupScopes.add(instance.instanceId);
			this._instanceScopes.set(instance.instanceId, stateKey);
			return;
		}
		this._inheritedGroupScopes.delete(instance.instanceId);
		if (own !== stateKey) {
			this.reportGroupScopeDisagreement(instance, own, stateKey);
		}
		this._instanceScopes.set(instance.instanceId, own);
		// 新しく開かれた端末の「作られた時のスペース」は根拠ではあるが確定ではない。
		// 通常の解決経路 (`recordRecoveredScopeIfUnassigned`) と同じ印を付けておかないと、
		// グループ経由で入った分だけが台帳へ焼き付き、cwd による訂正も効かなくなる。
		if (!this._restoredInstances.has(instance.instanceId)
			&& this.resolveInstanceInitialCwdScope(instance) === undefined
			&& own === this._activeScopeCandidates.get(instance.instanceId)) {
			this._activeFallbackInstances.add(instance.instanceId);
		}
	}

	/**
	 * グループの所属と、構成員が自前で言える所属が食い違ったことを記録する。
	 * これが鳴るのは「別スペースの端末が1つのグループに同居している」ときだけなので、
	 * 頻度が読めれば表示単位そのものを分ける必要があるかの判断材料になる。
	 */
	private reportGroupScopeDisagreement(instance: ITerminalInstance, ownStateKey: string, groupStateKey: string): void {
		this._groupScopeDisagreements++;
		// 台帳はこの端末自身の答えを残すが、表示と待避はグループ側に従う（グループ単位でしか
		// 出し入れできないため）。つまりこの端末は「所属は Y、見えるのは X のとき」になる。
		this.logService.warn(`[paradisTerminalScope] a terminal disagrees with the space of the group it sits in (instance ${instance.instanceId}, total ${this._groupScopeDisagreements}); keeping the terminal's own space in the ledger while the group keeps deciding where it is shown`, {
			ownStateKey,
			groupStateKey,
		});
	}

	/** 所属不明として待避しているターミナルの本数。コマンドの表示に使う。 */
	countUnattributedTerminals(): number {
		// park 保留中のグループも `_unattributedGroups` に入っているので、ここだけ数えれば足りる
		// （`_deferredParkGroups` も見ると同じ端末を二重に数えることになる）。
		let count = 0;
		for (const group of this._unattributedGroups) {
			count += group.terminalInstances.filter(instance => !instance.isDisposed).length;
		}
		return count;
	}

	/**
	 * 所属不明として待避しているターミナルを、今のスペースの持ち物として引き取る。
	 *
	 * 引き取った時点で所属が決まるので、以後は通常の端末と同じ扱いになる（台帳にも載る）。
	 * @returns 引き取ったターミナルの本数。
	 */
	adoptUnattributedTerminals(): number {
		const groupService = this.terminalGroupService;
		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		if (!(groupService instanceof TerminalGroupService) || activeStateKey === undefined || this._unattributedGroups.size === 0) {
			return 0;
		}
		let adopted = 0;
		const adoptedGroups: ITerminalGroup[] = [];
		const adoptedInstanceIds = new Set<number>();
		const countAdopted = (group: ITerminalGroup): number => {
			const live = group.terminalInstances.filter(instance => !instance.isDisposed);
			for (const instance of live) {
				adoptedInstanceIds.add(instance.instanceId);
			}
			return live.length;
		};
		// park 保留中の分は、保留を解いた先で今のスペースへ入るように差し替えるだけでよい。
		for (const [group, stateKey] of this._deferredParkGroups) {
			if (stateKey === PARADIS_UNATTRIBUTED_TERMINAL_SCOPE) {
				this._deferredParkGroups.set(group, activeStateKey);
				// 印を外すのを忘れると `resolveScope` が永久に pending を返し続け、
				// 台帳には所属があるのにモバイル・通知・binding authority から見えなくなる。
				this._unattributedGroups.delete(group);
				this._groupRepositories.set(group, activeStateKey);
				// ユーザーが選んだ引き取り先なので確定させる（取り消しは undo が受け持つ）。
				this.recordInstanceScopes(group, activeStateKey, true);
				adoptedGroups.push(group);
				adopted += countAdopted(group);
			}
		}
		const parked = this._parkedGroups.get(PARADIS_UNATTRIBUTED_TERMINAL_SCOPE) ?? [];
		const stillParked: ITerminalGroup[] = [];
		for (const group of parked) {
			// グループ単位で確定させる。まとめて台帳から外してから失敗すると、park は解けて
			// いないのに待避先の台帳からも消え、どの経路からも辿れないグループが残る。
			try {
				groupService.paradisUnparkGroup(group);
			} catch (error) {
				stillParked.push(group);
				onUnexpectedError(error);
				continue;
			}
			this._unattributedGroups.delete(group);
			this._groupRepositories.set(group, activeStateKey);
			this.recordInstanceScopes(group, activeStateKey, true);
			adoptedGroups.push(group);
			adopted += countAdopted(group);
		}
		if (stillParked.length > 0) {
			this._parkedGroups.set(PARADIS_UNATTRIBUTED_TERMINAL_SCOPE, stillParked);
		} else {
			this._parkedGroups.delete(PARADIS_UNATTRIBUTED_TERMINAL_SCOPE);
		}
		// 引き取りは所属を確定させる操作で、確定した所属は nonce 台帳に残って次のセッションへ
		// 伝わる。間違ったスペースで引き取ったことに後から気付いても戻せない、を避けるために
		// 直前の1回分だけ覚えておく。
		this._lastAdoption = adoptedGroups.length > 0 ? { groups: adoptedGroups, stateKey: activeStateKey, instanceIds: adoptedInstanceIds } : undefined;
		// 待つものが無くなったら、出しっぱなしの案内は閉じる（コマンドから引き取った場合も）。
		if (this._unattributedGroups.size === 0) {
			this._unattributedNotice?.close();
			this._unattributedNotice = undefined;
			this._unattributedNoticeOpen = false;
		}
		this.persistMapping();
		this.refreshAllStableScopes();
		return adopted;
	}

	/**
	 * 直前の引き取りを取り消し、待避していた状態へ戻す。
	 *
	 * 台帳から所属を消してから待避し直す。消さずに待避だけすると、次の起動で台帳から
	 * 「引き取り先のスペースの持ち物」として復活し、取り消したはずの誤りが戻ってくる。
	 *
	 * 引き取った後に起きたことは巻き戻さない。所属を付け替えられたグループと、引き取った後に
	 * 端末が足されたグループは対象外にする（待避は丸ごとしかできないので、戻すとユーザーが
	 * 今作った端末まで一緒に隠れてしまう）。
	 * @returns 戻したターミナルの本数。
	 */
	undoLastTerminalAdoption(): number {
		const groupService = this.terminalGroupService;
		const adoption = this._lastAdoption;
		this._lastAdoption = undefined;
		if (!(groupService instanceof TerminalGroupService) || adoption === undefined) {
			return 0;
		}
		let released = 0;
		for (const group of adoption.groups) {
			// 引き取り以降に所属が変わったグループ（モバイルからの付け替え等）は触らない。
			if (this._groupRepositories.get(group) !== adoption.stateKey) {
				continue;
			}
			const instances = group.terminalInstances.filter(instance => !instance.isDisposed);
			// 引き取った後にこのグループへ足された端末が1本でもあれば、そのグループは触らない。
			// 待避は丸ごとしかできないので、戻すとユーザーが今作った端末まで一緒に隠れる。
			if (instances.length === 0 || instances.some(instance => !adoption.instanceIds.has(instance.instanceId))) {
				continue;
			}
			for (const instance of instances) {
				this.forgetInstanceScope(instance);
			}
			this._groupRepositories.delete(group);
			this.reparkAsUnattributed(groupService, group);
			released += instances.length;
		}
		this.persistMapping();
		this.refreshAllStableScopes();
		return released;
	}

	/**
	 * 所属を取り消したグループを、待避中の状態へ戻す。
	 *
	 * 先に全ての park 台帳から外す。外さずに待避先へ足すと、切り替えで park 済みだったグループが
	 * 元のスペースと待避先の両方に載り、そのスペースへ戻ると画面には出るのに `resolveScope` は
	 * 待避中として pending を返し続ける（モバイル・通知から消える）。本数の二重計上も起きる。
	 */
	private reparkAsUnattributed(groupService: TerminalGroupService, group: ITerminalGroup): void {
		this._deferredParkGroups.delete(group);
		this.removeFromParkLedger(group);
		if (groupService.groups.includes(group)) {
			this.parkUnattributedGroup(groupService, group, false);
			return;
		}
		// 既に park 済み。実体はそのままでよいので、待避先の台帳へ付け替えるだけにする
		// （`paradisParkGroup` は groups に居ないグループを黙って無視するため、呼んでも台帳が
		// ずれるだけになる）。
		this._unattributedGroups.add(group);
		this.addToParkLedger(PARADIS_UNATTRIBUTED_TERMINAL_SCOPE, group);
	}

	/** 端末の所属を全台帳から消し、「所属不明」の状態へ戻す。 */
	private forgetInstanceScope(instance: ITerminalInstance): void {
		this._instanceScopes.delete(instance.instanceId);
		this._activeFallbackInstances.delete(instance.instanceId);
		this._inheritedGroupScopes.delete(instance.instanceId);
		// 容れ物からの根拠も捨てる。残すと直後の引き直しでその場から所属が付き、取り消せない。
		this._restoreScopeCandidates.delete(instance.instanceId);
		this._stableScopeTracker.retire(instance.instanceId);
		// 現世代の ID が確定しているときだけ消す。`getPersistentProcessId` は前世代の attach 先へ
		// フォールバックするので、それで消すと別の端末の現世代エントリを巻き添えにしうる。
		const persistentProcessId = instance.persistentProcessId;
		if (persistentProcessId !== undefined && persistentProcessId >= 0) {
			this._persistentProcessScopes.delete(persistentProcessId);
			this._restoredPersistentProcessScopes.delete(persistentProcessId);
			// worktree バリア前の隔離分も消す。残すとバリア完了時に両方の pid 台帳へ復活し、
			// 待避中なのに所属だけある（どのスペースへ切り替えても戻らない）状態になる。
			this._quarantinedPersistentProcessScopes.delete(persistentProcessId);
		}
		const nonce = this.instanceNonce(instance);
		if (nonce === undefined) {
			return;
		}
		// 読み側も必ず消す。書き側だけ消すと、この端末は次に所属を引かれたときに読み側から
		// 元の所属で復活し、取り消したはずの引き取りがそのまま戻る。
		this._restoredNonceScopes.delete(nonce);
		if (this._nonceScopes.delete(nonce)) {
			this.persistNonceMapping();
		}
	}

	/**
	 * 所属が「まだ分からない」ではなく「分からないまま確定した」復元グループか。
	 *
	 * 判定材料が揃う前（initial cwd の解決待ち、worktree 一覧の確定待ち）に待避させると、
	 * 後から cwd で正しいスペースが分かる端末まで隠してしまう。全インスタンスについて
	 * 材料が揃い、それでも所属が出なかったものだけを対象にする。
	 * 新しく開かれた端末は作成時のスペースへ寄せられるので、ここには来ない。
	 */
	private isSettledUnattributedRestoredGroup(group: ITerminalGroup): boolean {
		return paradisShouldParkUnattributedGroup({
			isManagedWorkspaceWindow: this.workspaceSwitchService.isManagedWorkspaceWindow,
			activeStateKey: this.workspaceSwitchService.activeStateKey,
			worktreeSnapshotReady: this._worktreeSnapshotReady,
			hasResolvableScopeRoots: this.hasResolvableScopeRoots(),
			instances: group.terminalInstances.map(instance => ({
				// 初出時に控えた値を見る。`attachPersistentProcess` は attach 失敗で消されるため、
				// 都度読むと復元端末が新規端末に化けて、グループごと待避の対象から外れてしまう。
				restoredFromPersistentProcess: this._restoredInstances.has(instance.instanceId),
				// 取得に失敗した端末も含める。根拠が無いまま表示すると結局混ざるうえ、
				// タグ付けも待避もされない端末はどのスペースでも出続けてしまう。
				initialCwdSettled: this._initialCwdResolvedInstances.has(instance.instanceId),
				hasScope: this._instanceScopes.get(instance.instanceId) !== undefined,
			})),
		});
	}

	/** 待避中のグループに属する端末か。 */
	private isUnattributedInstance(instanceId: number): boolean {
		for (const group of this._unattributedGroups) {
			if (group.terminalInstances.some(instance => instance.instanceId === instanceId)) {
				return true;
			}
		}
		return false;
	}

	/** cwd から所属を引ける土台があるか（照合先の root が1つでもあるか）。 */
	private hasResolvableScopeRoots(): boolean {
		const connectedAuthority = this.remoteAgentService.getConnection()?.remoteAuthority;
		for (const repository of this.workspaceSwitchService.repositories) {
			if (paradisScopeRootPath(repository.uri, connectedAuthority) !== undefined) {
				return true;
			}
			for (const worktree of this.worktreeService.getWorktrees(repository.id)) {
				if (!worktree.missing && paradisScopeRootPath(worktree.uri, connectedAuthority) !== undefined) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * 所属の分からない復元グループの待避先。
	 *
	 * どのスペースにも属さないので、スペースを切り替えても戻ってこない。戻す手段は
	 * 待避時に出す通知のボタンか、コマンド「所属スペースのないターミナルを復元」から引き取る。
	 * 表示したまま混ぜるより隠す方を選んでいるのは、混ざった側は所属が上書きされて
	 * 元がどこだったか分からなくなるのに対し、隠れた側は引き取れば戻せるため。
	 */
	private parkUnattributedGroup(groupService: TerminalGroupService, group: ITerminalGroup, notify = true): void {
		// `_groupRepositories` には入れない。あそこへ入れると `getGroupStateKey` がこの目印を
		// 所属として返し、そこから `_instanceScopes` → pid 台帳 → nonce 台帳と自動で伝播して
		// 永続化される。所属スコープとして焼き付いた目印は cwd より優先して引かれるので、
		// 一時的な理由で1度隠れた端末が cwd で自己修復する道を永久に塞いでしまう。
		// 実在しない stateKey がモバイルや通知など外部の消費者にも漏れる。
		this._unattributedGroups.add(group);
		this.parkGroup(groupService, group, PARADIS_UNATTRIBUTED_TERMINAL_SCOPE);
		this.logService.warn(`[paradisTerminalScope] parked a restored terminal group with no resolvable space (${group.terminalInstances.length} terminals); use the unattributed terminals command to bring it back`);
		if (notify) {
			this.notifyUnattributedTerminals();
		}
	}

	/**
	 * 隠したことを知らせる。ログだけだと、ユーザーからは端末が黙って消えたようにしか
	 * 見えず、戻せることも分からない（エージェントを走らせていた端末なら事故と区別できない）。
	 *
	 * 出しっぱなしの通知が1つある間は重ねない。閉じられた後にまた待避が起きたら、改めて知らせる。
	 */
	private notifyUnattributedTerminals(): void {
		if (this._unattributedNoticeOpen) {
			return;
		}
		// 「出しっぱなしが1つある」印はハンドルとは別に持つ。`onDidClose` が `prompt` から戻る前に
		// 発火しないことに依存している（実装はモデルへ足してハンドルを返すだけで、通知フィルタも
		// 見せ方を変えるだけで閉じない）。もしそこが変わると、印が立ったままになって以後この
		// ウィンドウでは知らせられなくなる——ハンドルを問い合わせる口が無いので、そこは防いでいない。
		this._unattributedNoticeOpen = true;
		const forget = () => {
			this._unattributedNoticeOpen = false;
			this._unattributedNotice = undefined;
		};
		const handle = this.notificationService.prompt(
			Severity.Info,
			localize('paradis.unattributedTerminals.parked', "復元されたターミナルの一部はスペースを特定できなかったため、ここには表示されず待避されています。"),
			[{
				label: localize('paradis.unattributedTerminals.recover', "このスペースへ移動"),
				run: () => {
					const adopted = this.adoptUnattributedTerminals();
					if (adopted === 0) {
						this.notificationService.warn(localize('paradis.unattributedTerminals.recoverFailed', "このスペースへターミナルを移動できませんでした。先にスペースを開いてから「所属スペースのないターミナルを復元」を実行してください。"));
						return;
					}
					// 引き取り先が正しいかはユーザーにしか分からない。戻し口をその場で出す。
					// 自動で消してはいけない（取り消せる間だけが価値なので、消えると戻し口も消える）。
					this.notificationService.prompt(
						Severity.Info,
						localize('paradis.unattributedTerminals.adopted', "{0} 個のターミナルをこのスペースへ移動しました。", adopted),
						[{
							label: localize('paradis.unattributedTerminals.undo', "元に戻す"),
							run: () => this.undoLastTerminalAdoption(),
						}],
						{ sticky: true },
					);
				},
			}],
			// 復元直後、ユーザーが画面を見ていない時間帯に出る。自動で消えると、端末が黙って
			// 消えたようにしか見えないという、この通知が防ぎたかった状態に戻ってしまう。
			{ sticky: true },
		);
		if (this._unattributedNoticeOpen) {
			this._unattributedNotice = handle;
			// 購読を溜めないよう毎回1つに置き換える。
			this._unattributedNoticeListener.value = Event.once(handle.onDidClose)(forget);
		}
	}

	/** @param stateKey park 先スコープの stateKey (リポジトリ本体では repositoryId と同値)。 */
	private parkGroup(groupService: TerminalGroupService, group: ITerminalGroup, stateKey: string): void {
		// 復元中の park は split を壊す (詳細は _deferredParkGroups のコメント)。保留して復元完了後に行う。
		if (!this._parkDeferralReleased) {
			this._deferredParkGroups.set(group, stateKey);
			return;
		}
		groupService.paradisParkGroup(group);
		this.addToParkLedger(stateKey, group);
	}

	private addToParkLedger(stateKey: string, group: ITerminalGroup): void {
		let parked = this._parkedGroups.get(stateKey);
		if (!parked) {
			parked = [];
			this._parkedGroups.set(stateKey, parked);
		}
		if (!parked.includes(group)) {
			parked.push(group);
		}
	}

	/** park 台帳の全スコープから、このグループを外す（実体の park 状態は変えない）。 */
	private removeFromParkLedger(group: ITerminalGroup): void {
		for (const [stateKey, groups] of this._parkedGroups) {
			const index = groups.indexOf(group);
			if (index !== -1) {
				groups.splice(index, 1);
				if (groups.length === 0) {
					// 空配列でキーを残すと「park 中の端末がある」と誤判定される (probe は has() で引く)
					this._parkedGroups.delete(stateKey);
				}
			}
		}
	}

	/**
	 * park の保留を解除し、溜まっている分をまとめて実行する。復元の完了 (`whenConnected`)、
	 * リモート接続時の接続完了、それらが来ない場合の上限時間のうち最も早いもので一度だけ実行される
	 * (二度目以降は先頭のガードで落ちる)。
	 * 保留中にタグ付けが変わったり (sweepRestoredGroups)、グループごと破棄されたりするため、
	 * 溜めた時点の値ではなく実行時点の台帳とアクティブスコープで引き直す。
	 */
	private releaseParkDeferral(): void {
		if (this._parkDeferralReleased || this._store.isDisposed) {
			return;
		}
		this._parkDeferralReleased = true;
		const deferred = [...this._deferredParkGroups];
		this._deferredParkGroups.clear();
		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			return;
		}
		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		for (const [group, deferredStateKey] of deferred) {
			// 印を付けてから park するまでの間、グループは画面に見えたままなので、その窓で
			// split されることがある。ユーザーが今作った端末を巻き添えに隠さないよう、
			// 実際に隠す直前にもう一度判定し直す。条件から外れていれば待避を取り消す。
			if (deferredStateKey === PARADIS_UNATTRIBUTED_TERMINAL_SCOPE && !this.isSettledUnattributedRestoredGroup(group)) {
				this._unattributedGroups.delete(group);
				continue;
			}
			const stateKey = this._groupRepositories.get(group) ?? deferredStateKey;
			if (!groupService.groups.includes(group) || stateKey === activeStateKey) {
				continue;
			}
			this.parkGroup(groupService, group, stateKey);
		}
	}

	private async applyScope(targetStateKey: string): Promise<void> {
		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			return;
		}

		// **入れ替えの間は active group の記録を止める。** park も unpark も
		// `onDidChangeActiveGroup` を発火しうる（`paradisUnparkGroup` は groups が1件になった
		// 時点で `setActiveGroupByIndex(0, true)` を呼ぶ）。このとき `isSwitching` は既に false
		// （`_switching` は switch 本体の finally で戻り、applyScope はその後の完了参加者から
		// 走る）なので、記録側のガードを素通りして「たまたま最初に並んだグループ」で台帳を
		// 上書きしてしまい、直後の `restoreActiveGroup` がその値を読んで復元が無意味になる。
		//
		// 抑止は**入れ替えの開始から**かける。unpark 直前からでは、target のタグを持つ可視
		// グループが残っている状態で他スコープを park したときに同じ上書きが起きる。
		this._suppressActiveGroupTracking = true;
		try {
			// 他エントリのグループを退避
			for (const group of [...groupService.groups]) {
				const stateKey = this._groupRepositories.get(group);
				if (stateKey !== undefined && stateKey !== targetStateKey) {
					this.parkGroup(groupService, group, stateKey);
				}
			}

			// 切り替え先のグループを復帰。グループ単位で確定させる（`adoptUnattributedTerminals` と
			// 同じ理由）。1件の失敗で残りを諦めると、台帳から外したのに park が解けていないグループが
			// どの経路からも辿れなくなり、PTY だけが生きたまま見えなくなる。戻せなかった分は待避台帳へ
			// 戻し、次にこのスペースへ切り替えたときにやり直す。
			const parked = this._parkedGroups.get(targetStateKey);
			if (parked) {
				this._parkedGroups.delete(targetStateKey);
				for (const group of parked) {
					try {
						groupService.paradisUnparkGroup(group);
					} catch (error) {
						// 途中まで戻っている（見えている）なら台帳へは戻さない。戻すと見えているのに
						// park 中扱いになり、次の切り替えで二重に扱われる。
						if (!groupService.groups.includes(group)) {
							this.addToParkLedger(targetStateKey, group);
						}
						onUnexpectedError(error);
					}
				}
			}
			this.restoreActiveGroup(groupService, targetStateKey);
		} finally {
			this._suppressActiveGroupTracking = false;
		}

		// エディタターミナルの復元は working set の deserialize → reviveInput が担うが、
		// 復路の working set が park 世代と一致しない等でルックアップに到達しないと、
		// インスタンスが台帳に残り PTY だけが不可視のまま生き続ける（タブは復元されない）。
		// 切り替え完了時点で台帳に残っている切り替え先スコープの分を明示的に開き直す。
		// 正常に revive された分は台帳から取り出し済みのため二重復元にはならない
		this.settleEditorAssignmentsMadeDuringSwitch();
		await this.unparkEditorTerminals(targetStateKey);

		this.persistMapping();
		this.refreshAllStableScopes();
	}

	/** 明示的に割り当てられた所属。推測（今のスペースへ寄せた分）や同居からの借り物は返さない。 */
	private explicitEditorScope(instance: ITerminalInstance): string | undefined {
		if (paradisIsTerminalSpaceFree(instance.instanceId) || this._activeFallbackInstances.has(instance.instanceId) || this._inheritedGroupScopes.has(instance.instanceId)) {
			return undefined;
		}
		return this._instanceScopes.get(instance.instanceId);
	}

	/**
	 * 切り替えの最中に見送ったエディタターミナルの割り当てを、切り替えが終わったここで反映する。
	 *
	 * 切り替えの最中に `assignInstanceScope` が来ると、切り替えとの競合を避けて park を見送る
	 * （`parkExplicitlyScopedEditorIfInactive`）。その間に切り替えがこの端末を切り替え元の台帳へ
	 * 入れていると、所属は行き先・台帳は切り替え元に割れる。タブは行き先に出ず、切り替え元を削除
	 * すると巻き添えで閉じられる。見送った端末だけを所属の方へ揃える（それ以外の端末の台帳は
	 * 触らない。所属とタブの場所が食い違ったまま残っている端末を勝手に動かさないため）。
	 */
	private settleEditorAssignmentsMadeDuringSwitch(): void {
		const deferred = [...this._editorAssignmentsDuringSwitch];
		this._editorAssignmentsDuringSwitch.clear();
		for (const instance of deferred) {
			if (instance.isDisposed) {
				continue;
			}
			const owner = this.explicitEditorScope(instance);
			const parkedStateKey = paradisGetParkedTerminalEditorStateKey(instance.instanceId);
			if (parkedStateKey === undefined) {
				this.parkExplicitlyScopedEditorIfInactive(instance);
			} else if (owner !== undefined && owner !== parkedStateKey) {
				paradisParkTerminalEditorInstance(instance, owner);
			}
		}
	}

	/**
	 * park 中のエディタターミナルへの割り当てを反映する。park 中でなければ false。
	 * 切り替えの最中は控えるだけ（完了時の `settleEditorAssignmentsMadeDuringSwitch` が揃える）。
	 */
	private reassignParkedEditorTerminal(instance: ITerminalInstance, stateKey: string): boolean {
		const parkedStateKey = paradisGetParkedTerminalEditorStateKey(instance.instanceId);
		if (parkedStateKey === undefined) {
			return false;
		}
		if (this.workspaceSwitchService.isSwitching) {
			this._editorAssignmentsDuringSwitch.add(instance);
			return true;
		}
		if (parkedStateKey === stateKey) {
			return true;
		}
		if (stateKey !== this.workspaceSwitchService.activeStateKey) {
			paradisParkTerminalEditorInstance(instance, stateKey);
			return true;
		}
		// 今のスペースの持ち物になった。台帳に置いたままだと、次にこのスペースへ戻るまで見えない。
		// この端末だけを、利用者の操作を乱さない裏のタブとして開く（割り当てはプログラムからの
		// 操作なので、フォーカスを奪わない）。
		if (paradisUnparkTerminalEditorInstance(instance)) {
			void this.reopenReassignedEditorTerminal(instance, stateKey);
		}
		return true;
	}

	private async reopenReassignedEditorTerminal(instance: ITerminalInstance, stateKey: string): Promise<void> {
		try {
			await this.terminalEditorService.openEditor(instance, { viewColumn: ACTIVE_GROUP, preserveFocus: true, paradisInactive: true });
		} catch (error) {
			// 開けなかった端末は台帳へ戻す。戻さないとどの一覧にも属さず、PTY だけが見えないまま残る。
			if (!instance.isDisposed) {
				paradisParkTerminalEditorInstance(instance, stateKey);
			}
			onUnexpectedError(error);
		}
	}

	private rememberActiveGroup(group: ITerminalGroup | undefined, stateKey = this.workspaceSwitchService.activeStateKey, allowDuringSwitch = false): void {
		if (this._suppressActiveGroupTracking
			|| (!allowDuringSwitch && this.workspaceSwitchService.isSwitching)
			|| group === undefined || stateKey === undefined || this._groupRepositories.get(group) !== stateKey) {
			return;
		}
		const identity = paradisTerminalGroupIdentity(group.terminalInstances);
		if (identity === undefined) {
			return;
		}
		const persisted = paradisParseTerminalActiveGroups(
			this.storageService.get(ParadisTerminalWorkspaceScope.ACTIVE_GROUPS_STORAGE_KEY, StorageScope.WORKSPACE),
		).get(stateKey);
		if (persisted === identity) {
			return;
		}
		this.persistActiveGroup(stateKey, identity);
	}

	private restoreActiveGroup(groupService: TerminalGroupService, stateKey: string): void {
		// Another window may have selected a different group since this contribution was constructed.
		// Refresh this scope before using the ledger, not only before writing it.
		const identity = paradisParseTerminalActiveGroups(
			this.storageService.get(ParadisTerminalWorkspaceScope.ACTIVE_GROUPS_STORAGE_KEY, StorageScope.WORKSPACE),
		).get(stateKey);
		if (identity === undefined) {
			return;
		}
		const group = groupService.groups.find(candidate => paradisTerminalGroupIdentity(candidate.terminalInstances) === identity);
		if (group !== undefined) {
			groupService.activeGroup = group;
		}
	}

	private persistActiveGroup(stateKey: string, identity: string | undefined): void {
		// Re-read immediately before every write so another window's independently owned scope is not
		// erased by the constructor snapshot. Only this scope is changed in the merged ledger.
		const raw = paradisUpdateTerminalActiveGroup(
			this.storageService.get(ParadisTerminalWorkspaceScope.ACTIVE_GROUPS_STORAGE_KEY, StorageScope.WORKSPACE),
			stateKey,
			identity,
		);
		if (raw !== undefined) {
			this.storageService.store(ParadisTerminalWorkspaceScope.ACTIVE_GROUPS_STORAGE_KEY, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/** 切り替え先スコープの park 台帳に残留したエディタターミナルをエディタとして開き直す */
	private async unparkEditorTerminals(targetStateKey: string): Promise<void> {
		const instances = paradisTakeParkedTerminalEditorInstancesForScope(targetStateKey);
		if (instances.length === 0) {
			return;
		}
		// この処理は workspace switch の completion participant として await されるため、通常の
		// スペース切り替えは openEditor の完了まで次へ進まない。activeStateKey の確認は、終了処理や
		// 同一URI補正など切り替えシーケンサー外から状態が変わる場合にも誤表示しないための防御。
		// 取り出したまま開けない・開き損ねたインスタンスは台帳へ戻し、次の切り替えか
		// スコープ退役で必ず回収されるようにする（戻さないと PTY がどこからも参照されず漏れる）。
		// 取り出し後に dispose されたインスタンスは開かず・戻さず捨てる（take で台帳の
		// onDisposed 掃除が外れているため、戻すと死んだエントリが残り続ける）
		// park は「同じ nonce の別インスタンスが既に居る」場合に false を返す。戻り値を捨てると
		// そのインスタンスは park 台帳にも terminalEditorService.instances にも属さなくなり、
		// 上のコメントが避けようとしている不可視の漏れがこの経路から再発する。断られたら
		// スコープの正確さより「一覧に出ていること」を優先し、エディタとして開いてしまう。
		const parkOrReopen = async (instance: ITerminalInstance): Promise<void> => {
			if (paradisParkTerminalEditorInstance(instance, targetStateKey)) {
				return;
			}
			onUnexpectedError(new Error('Para Code could not park a terminal editor; reopening it so it stays visible'));
			await this.terminalEditorService.openEditor(instance);
		};
		// 預けたときに置き場所を控えてあれば (ウィンドウを閉じる前に預けた生きた端末)、元のグループの元の位置へ
		// 開く。控えが無い・グループが無いものは今までどおり今のグループへ開く。位置は小さい順に差し込む。
		const placements = this.takeTerminalEditorPlacements(targetStateKey);
		const placed: { readonly instance: ITerminalInstance; readonly placement: IParadisTerminalEditorPlacement }[] = [];
		const unplaced: ITerminalInstance[] = [];
		for (const instance of instances) {
			const nonce = paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
			const placement = nonce === undefined ? undefined : placements.get(nonce);
			if (placement === undefined) {
				unplaced.push(instance);
			} else {
				placed.push({ instance, placement });
			}
		}
		const open = async (instance: ITerminalInstance, placement: IParadisTerminalEditorPlacement | undefined): Promise<void> => {
			if (instance.isDisposed) {
				return;
			}
			let group: IEditorGroup | undefined;
			try {
				if (this.workspaceSwitchService.activeStateKey !== targetStateKey) {
					await parkOrReopen(instance);
					return;
				}
				group = placement === undefined ? undefined : this.editorGroupsService.mainPart.getGroup(placement.groupId);
				await this.terminalEditorService.openEditor(instance, group === undefined
					? undefined
					: { viewColumn: group.id, paradisExactEditorGroup: group, preserveFocus: true, paradisInactive: true });
			} catch (error) {
				if (!instance.isDisposed) {
					paradisParkTerminalEditorInstance(instance, targetStateKey);
				}
				onUnexpectedError(error);
				return;
			}
			if (group === undefined || placement === undefined) {
				return;
			}
			// 開いた後で位置・ピン留め・アクティブを戻す (既に開いている入力に index を渡すと、その位置へ動く)。
			// ここで失敗しても端末は開けているので、待避へ戻さない (戻すと開いたタブと待避の両方に居ることになる)。
			try {
				await group.openEditor(this.terminalEditorService.getInputFromResource(instance.resource), {
					index: placement.index,
					pinned: placement.pinned,
					sticky: placement.sticky,
					inactive: !placement.active,
					preserveFocus: true,
				});
			} catch (error) {
				onUnexpectedError(error);
			}
		};
		// 今のグループへ開く端末 (控えが無い・控えのグループが無い) を記録する。別のスペースの端末が紛れ込む入口なので、
		// どの切り替えで誰を開いたかを後から並べられるようにする (nonce とキーとグループの番号だけ)。
		const unplacedLog = paradisUnplacedReopenLogLine(
			targetStateKey,
			unplaced.map(instance => instance.shellIntegrationNonce),
			placed.filter(({ placement }) => this.editorGroupsService.mainPart.getGroup(placement.groupId) === undefined)
				.map(({ instance, placement }) => ({ nonce: instance.shellIntegrationNonce, groupId: placement.groupId })),
		);
		if (unplacedLog !== undefined) {
			this.logService.info(unplacedLog);
		}
		for (const instance of unplaced) {
			await open(instance, undefined);
		}
		for (const { instance, placement } of paradisOrderTerminalEditorPlacements(placed)) {
			await open(instance, placement);
		}
	}

	/**
	 * スペースの置き場所の控えを取り出して消す (使うのは閉じる前に預けた端末を開き直す 1 回だけ)。
	 * 次に預けるときに書き直されるので、消しても失うものは無い。
	 */
	private takeTerminalEditorPlacements(stateKey: string): ParadisTerminalEditorPlacements {
		const raw = this.storageService.get(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE);
		if (raw === undefined) {
			return new Map();
		}
		const placements = paradisParseTerminalEditorPlacements(raw).get(stateKey) ?? new Map();
		if (placements.size > 0) {
			const remaining = paradisUpdateTerminalEditorPlacements(raw, stateKey, undefined);
			if (remaining === undefined) {
				this.storageService.remove(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, StorageScope.WORKSPACE);
			} else {
				this.storageService.store(PARADIS_TERMINAL_EDITOR_PLACEMENTS_STORAGE_KEY, remaining, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
		}
		return placements;
	}

	/**
	 * 退役したスコープ (リポジトリ削除 / worktree 削除) の park 中グループを実体ごと破棄する。
	 * 各インスタンスを User 破棄すると PTY が停止し、最後のインスタンス破棄でグループが onDisposed
	 * を発火する。それを受けて terminalGroupService 側が paradisParkedGroups から外し (レイアウト
	 * 永続化から除外)、こちらの discardGroup が _groupRepositories / _parkedGroups を掃除する。
	 */
	private retireScope(stateKey: string): void {
		this.persistActiveGroup(stateKey, undefined);
		// 共通ターミナルはスペースを消しても閉じない。前のバージョンの台帳に所属が残っていても
		// 巻き添えにしないよう、突き合わせの対象から先に外す。
		const liveInstances = [...this.collectLiveInstances().values()].filter(instance => !this.isSharedPanelInstance(instance) && !paradisIsTerminalSpaceFree(instance.instanceId));
		const retiringInstanceIds = paradisCollectRetiringTerminalInstanceIds(
			this._instanceScopes,
			this._persistentProcessScopes,
			stateKey,
			liveInstances.map(instance => this.toScopedInstance(instance)),
		);
		const retiringInstanceIdSet = new Set(retiringInstanceIds);
		const retiringInstances = new Map(liveInstances
			.filter(instance => retiringInstanceIdSet.has(instance.instanceId))
			.map(instance => [instance.instanceId, instance] as const));
		paradisRetireTerminalScope(this._instanceScopes, this._persistentProcessScopes, stateKey);
		for (const [persistentProcessId, assignedStateKey] of this._restoredPersistentProcessScopes) {
			if (assignedStateKey === stateKey) {
				this._restoredPersistentProcessScopes.delete(persistentProcessId);
			}
		}
		for (const [persistentProcessId, assignedStateKey] of this._quarantinedPersistentProcessScopes) {
			if (assignedStateKey === stateKey) {
				this._quarantinedPersistentProcessScopes.delete(persistentProcessId);
			}
		}
		// nonce 台帳も一緒に掃除する。ここを残すと、ID 台帳から消えた端末が退役済みのスペースへ
		// nonce で寄せられ、二度と unpark されない場所へ park されて PTY ごと不可視になる。
		let retiredNonces = false;
		for (const ledger of [this._nonceScopes, this._restoredNonceScopes]) {
			for (const [nonce, assignedStateKey] of ledger) {
				if (assignedStateKey === stateKey) {
					ledger.delete(nonce);
					retiredNonces = true;
				}
			}
		}
		if (retiredNonces) {
			this.persistNonceMapping();
		}
		this.retireFormerSharedPanelScopes(stateKey);
		for (const instanceId of retiringInstanceIds) {
			const persistentProcessId = this._persistentProcessIdByInstance.get(instanceId);
			if (persistentProcessId !== undefined && this._instanceIdByPersistentProcessId.get(persistentProcessId) === instanceId) {
				this._instanceIdByPersistentProcessId.delete(persistentProcessId);
			}
			this._persistentProcessIdByInstance.delete(instanceId);
			this._activeScopeCandidates.delete(instanceId);
			this._restoreScopeCandidates.delete(instanceId);
			this._candidateCapturedInstances.delete(instanceId);
			this._initialCwds.delete(instanceId);
			this._initialCwdResolvedInstances.delete(instanceId);
			this._activeFallbackInstances.delete(instanceId);
			this._inheritedGroupScopes.delete(instanceId);
			this._restoredInstances.delete(instanceId);
			this._stableScopeTracker.retire(instanceId);
		}

		// 台帳削除前にexact ownerとして捕捉したvisible/background/parked instanceだけを破棄する。
		for (const instance of retiringInstances.values()) {
			if (!instance.isDisposed) {
				instance.dispose(TerminalExitReason.User);
			}
		}
		this.releaseSurvivorsOfRetiredScope(stateKey);
		this.persistMapping();
	}

	/**
	 * 退役したスコープに park していたグループを片付ける。
	 *
	 * 全滅したグループは `onDidDisposeGroup` → `discardGroup` が台帳から外すので、ここで見るのは
	 * **生き残った端末が居るグループ**の方。グループの所属と構成員の所属は食い違うことがあり
	 * （`reconcileGroupScope`）、その場合ここには「退役したスコープに park されているが、中の端末は
	 * 別のスペースの持ち物」というグループが残る。バケツごと捨てると `applyScope` の復帰は
	 * `_parkedGroups.get(切り替え先)` しか見ないため二度と引っかからず、PTY は生きているのに
	 * どのスペースにも出てこない端末になる。park を解いてタグ付けからやり直させる。
	 */
	private releaseSurvivorsOfRetiredScope(stateKey: string): void {
		const groupService = this.terminalGroupService;
		// 起点は park 台帳ではなく「所属が退役キーのグループ」全部。park 台帳だけを見ると、
		// 表示中のグループと park 保留中のグループの所属が退役キーのまま残り、次の切り替えで
		// そのキーへ park される。そのキーへ切り替わることは二度と無いので、台帳には載って
		// いるのにどこからも辿り着けないグループになる。
		const candidates = new Set<ITerminalGroup>(this._parkedGroups.get(stateKey) ?? []);
		this._parkedGroups.delete(stateKey);
		for (const [group, assignedStateKey] of this._groupRepositories) {
			if (assignedStateKey === stateKey) {
				candidates.add(group);
			}
		}
		for (const [group, assignedStateKey] of this._deferredParkGroups) {
			if (assignedStateKey === stateKey) {
				candidates.add(group);
			}
		}
		let released = false;
		for (const group of candidates) {
			this._groupRepositories.delete(group);
			this._deferredParkGroups.delete(group);
			if (!group.terminalInstances.some(instance => !instance.isDisposed)
				|| !(groupService instanceof TerminalGroupService)) {
				continue;
			}
			this.removeFromParkLedger(group);
			// 表示中（park 保留中を含む）のグループは、所属を外すだけでよい。
			if (groupService.groups.includes(group)) {
				released = true;
				continue;
			}
			try {
				groupService.paradisUnparkGroup(group);
				released = true;
			} catch (error) {
				// 退役したキーのバケツへは戻さない（上と同じ理由）。待避扱いにすれば、通知と
				// コマンドから引き取れる回路に乗る。
				this._unattributedGroups.add(group);
				this.addToParkLedger(PARADIS_UNATTRIBUTED_TERMINAL_SCOPE, group);
				onUnexpectedError(error);
			}
		}
		if (released) {
			// 根拠があれば正しいスペースへ、無ければ待避へ落ちる。
			this.tagUntaggedGroups();
		}
	}

	private discardGroup(group: ITerminalGroup): void {
		this._groupRepositories.delete(group);
		this._deferredParkGroups.delete(group);
		// 消し忘れるとグループ（とその配下の端末）の参照がウィンドウの寿命ぶん残り、
		// 所属判定のたびにその死骸を走査することになる。
		this._unattributedGroups.delete(group);
		if (this._lastAdoption !== undefined) {
			const remaining = this._lastAdoption.groups.filter(adopted => adopted !== group);
			this._lastAdoption = remaining.length > 0 ? { ...this._lastAdoption, groups: remaining } : undefined;
		}
		this.removeFromParkLedger(group);
	}

	/**
	 * 再接続完了後の掃除。タグ付け時点で persistentProcessId が未確定でマッピングを
	 * 引けず、誤ってアクティブリポジトリ扱いになった復元グループを正しい対応に直す。
	 */
	private sweepRestoredGroups(): void {
		const groupService = this.terminalGroupService;
		if (!(groupService instanceof TerminalGroupService)) {
			return;
		}

		if (this._persistentProcessScopes.size === 0) {
			return;
		}

		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		let changed = false;
		for (const group of [...groupService.groups]) {
			if (this.isSharedPanelGroup(group)) {
				continue;
			}
			const restoredStateKey = this.resolveGroupScope(group);
			if (!restoredStateKey || this._groupRepositories.get(group) === restoredStateKey) {
				continue;
			}

			this._groupRepositories.set(group, restoredStateKey);
			// `chooseGroupStateKey`（今見えているスペースを主張する構成員が居ればそちらへ置く）は
			// 通さない。ここは接続完了直後で全員が復元端末＝今のスペースを主張する構成員が居ない
			// 場面であり、台帳が言う場所へ素直に置くのが正しい。
			//
			// 印は消さない。ここは「pid 未確定で誤タグされた復元グループを直す」経路＝借り物が
			// 最も出やすい場所なので、消すと直後の書き出しで両台帳へ焼き付く。
			this.recordInstanceScopes(group, restoredStateKey, false, true);
			changed = true;

			if (restoredStateKey !== activeStateKey) {
				this.parkGroup(groupService, group, restoredStateKey);
			}
		}
		if (changed) {
			this.persistMapping();
		}
	}

	/** 下部パネルの共通ターミナルか（`_sharedPanel` のコメント参照）。 */
	private isSharedPanelInstance(instance: ITerminalInstance): boolean {
		return this._sharedPanel && !instance.isDisposed && instance.target === TerminalLocation.Panel
			&& paradisIsSharedPanelShell(instance.shellLaunchConfig);
	}

	isSharedPanelTerminal(instanceId: number): boolean {
		// どのスペースにも属さないターミナル（Bot の会話のペイン）も、スペースへ紐付ける処理から外す
		return this.isSharedPanelInstanceId(instanceId) || paradisIsTerminalSpaceFree(instanceId);
	}

	/**
	 * どのスペースにも属さないターミナルとして控えられた端末の所属を捨てる（起動したときに付いた今のスペースの所属）。
	 * 別のスペースに退避されていれば、今のスペースの裏のタブとして開き直す（退避されたままだと、どのスペースからも見えない）。
	 */
	private releaseSpaceFreeInstance(instanceId: number): void {
		const instance = this.findLiveInstance(instanceId);
		this._instanceScopes.delete(instanceId);
		this._activeFallbackInstances.delete(instanceId);
		this._inheritedGroupScopes.delete(instanceId);
		const nonce = instance !== undefined ? this.instanceNonce(instance) : undefined;
		if (nonce !== undefined && this._nonceScopes.delete(nonce)) {
			this.persistNonceMapping();
		}
		const persistentProcessId = instance !== undefined ? this.getPersistentProcessId(instance) : undefined;
		if (persistentProcessId !== undefined) {
			this._persistentProcessScopes.delete(persistentProcessId);
		}
		this.persistMapping();
		this._stableScopeTracker.observe(instanceId, this.resolveScope(instanceId));
		// 切り替えの最中は、切り替えが済んだところ（完了の participant）で戻す
		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		if (!this.workspaceSwitchService.isSwitching && activeStateKey !== undefined) {
			this.reopenParkedSpaceFreeInstances(activeStateKey);
		}
	}

	/** 別のスペースに退避されている、どのスペースにも属さないターミナルを、今のスペースの裏のタブとして開き直す。 */
	private reopenParkedSpaceFreeInstances(stateKey: string): void {
		for (const instance of paradisListParkedTerminalEditorInstances()) {
			if (!instance.isDisposed && paradisIsTerminalSpaceFree(instance.instanceId) && paradisUnparkTerminalEditorInstance(instance)) {
				void this.reopenReassignedEditorTerminal(instance, stateKey);
			}
		}
	}

	private isSharedPanelInstanceId(instanceId: number): boolean {
		if (!this._sharedPanel) {
			return false;
		}
		// 共通ターミナルは park されないので、表示中・背景の一覧に必ず居る。
		const instance = this.terminalService.instances.find(candidate => candidate.instanceId === instanceId);
		return instance !== undefined && this.isSharedPanelInstance(instance);
	}

	/** パネルのグループか。パネルのグループの構成員は全員 `TerminalLocation.Panel` を持つ。 */
	private isSharedPanelGroup(group: ITerminalGroup): boolean {
		return group.terminalInstances.some(instance => this.isSharedPanelInstance(instance));
	}

	/**
	 * 共通ターミナルとエディタのタブの間の移動に合わせて、所属を付け外しする。
	 *
	 * - パネルに居る: 所属を全台帳から消す。前のバージョンでタグ付けされた端末や、エディタの
	 *   タブからパネルへ移した端末がここに来る。残すと、スペースの退役で破棄されたり、次の起動で
	 *   台帳から所属が付き直ったりする。
	 * - パネルから出てエディタのタブへ移った: 今そのタブが見えているスペースの持ち物にする。
	 *   作られた時のスペース（`_activeScopeCandidates`）へ寄せると、別のスペースで開いた共通
	 *   ターミナルを移した場合に、見えている場所と所属が食い違う。
	 */
	private syncSharedPanelInstance(instance: ITerminalInstance): void {
		if (!this._sharedPanel || instance.isDisposed) {
			return;
		}
		if (!this.isSharedPanelInstance(instance)) {
			this._seenOutsideSharedPanel.add(instance.instanceId);
		}
		if (this.isSharedPanelInstance(instance)) {
			this._sharedPanelInstanceIds.add(instance.instanceId);
			this.rememberSharedPanelNonce(instance);
			this.trackInstanceRetirement(instance);
			const former = this.formerScope(instance);
			if (former !== undefined) {
				this.rememberFormerSharedPanelScope(instance, former);
				this.forgetInstanceScope(instance);
				// 前のセッションの pid で引ける読み側の記録も消す（残すと次に引いたときにまた見つかる）。
				// 書き側は今の世代の pid も入るので、別の端末のものを巻き添えにしないよう触らない
				// （前の世代の分は復元完了時の prune で消える）。
				const attach = instance.shellLaunchConfig.attachPersistentProcess;
				for (const previousId of [attach?.id, attach?.paradisRevivedFromPersistentProcessId]) {
					if (previousId !== undefined) {
						this._restoredPersistentProcessScopes.delete(previousId);
						this._quarantinedPersistentProcessScopes.delete(previousId);
					}
				}
				this.persistMapping();
			}
			this._stableScopeTracker.observe(instance.instanceId, this.resolveScope(instance.instanceId));
			return;
		}
		if (!this._sharedPanelInstanceIds.delete(instance.instanceId) || instance.target !== TerminalLocation.Editor) {
			return;
		}
		this.forgetSharedPanelNonce(instance);
		const input = this.terminalEditorService.instances.includes(instance) ? this.terminalEditorService.getInputFromResource(instance.resource) : undefined;
		const visibleScope = input?.group ? this.auxiliaryWindowScopeService.resolveGroup(input.group) : undefined;
		const stateKey = visibleScope?.kind === 'managed' ? visibleScope.stateKey : this.workspaceSwitchService.activeStateKey;
		if (stateKey !== undefined) {
			this.assignInstanceScope(instance.instanceId, stateKey);
		}
	}

	/**
	 * 共通ターミナルへ移す前の所属を、別の台帳へ控える。設定をオフに戻したときに、元のスペースへ
	 * 戻せるようにするため（作業フォルダで判定できないホーム等の端末は、控えが無いと今のスペースへ
	 * まとめて入ってしまう）。
	 */
	private rememberFormerSharedPanelScope(instance: ITerminalInstance, former: string): void {
		// 知らせるのは、前のバージョンがスペースに入れていたパネルの端末だけ。このウィンドウで
		// エディタのタブからパネルへ移した端末は、ユーザー自身の操作なので数えない。
		// 同じ端末がここへ何度も来ることがある。PTY ID が決まる前は pid 台帳の所属を消し切れず
		// (`forgetInstanceScope`)、タグ付けと ID 確定のたびに前の所属がまた見つかるため。
		// 1本を二度数えると、知らせる本数が実際より多くなる。
		if (!this._seenOutsideSharedPanel.has(instance.instanceId) && !this._sharedPanelMigratedInstanceIds.has(instance.instanceId)) {
			this._sharedPanelMigratedCount++;
			this._sharedPanelMigratedInstanceIds.add(instance.instanceId);
			this._sharedPanelMigrationNotice.schedule();
		}
		const nonce = this.instanceNonce(instance);
		if (nonce === undefined) {
			return;
		}
		const key = ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY;
		const stored = paradisParseTerminalNonceScopeStorage(this.storageService.get(key, StorageScope.WORKSPACE) ?? '') ?? new Map<string, string>();
		stored.delete(nonce);
		stored.set(nonce, former);
		const entries = [...stored].slice(-ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_MAX);
		const raw = paradisSerializeTerminalNonceScopeStorage(new Map(entries));
		if (raw !== undefined) {
			this.storageService.store(key, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/**
	 * 退役したスペースへの控えを消す。残すと、設定をオフに戻したときに消えたスペースへ所属が
	 * 戻り、二度と切り替えられない場所へ park されて PTY ごと見えなくなる。
	 *
	 * 読み戻すとき（`restoreFormerSharedPanelScopes`）に今あるスペースと突き合わせる形にはしない。
	 * 起動直後は worktree がまだ列挙されておらず、worktree のスペースへの控えまで捨ててしまう。
	 */
	private retireFormerSharedPanelScopes(stateKey: string): void {
		const key = ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY;
		const raw = this.storageService.get(key, StorageScope.WORKSPACE);
		const retired = raw === undefined ? undefined : paradisRetireScopeFromNonceScopeStorage(raw, stateKey);
		if (retired === '') {
			this.storageService.remove(key, StorageScope.WORKSPACE);
		} else if (retired !== undefined) {
			this.storageService.store(key, retired, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/** 設定をオフに戻したウィンドウで、控えておいた元の所属を nonce 台帳へ戻す。 */
	private restoreFormerSharedPanelScopes(): void {
		const key = ParadisTerminalWorkspaceScope.SHARED_PANEL_FORMER_SCOPES_STORAGE_KEY;
		const raw = this.storageService.get(key, StorageScope.WORKSPACE);
		if (raw === undefined) {
			return;
		}
		const former = paradisParseTerminalNonceScopeStorage(raw) ?? new Map<string, string>();
		for (const [nonce, stateKey] of former) {
			if (!this._restoredNonceScopes.has(nonce)) {
				this._restoredNonceScopes.set(nonce, stateKey);
				this._nonceScopes.set(nonce, stateKey);
			}
		}
		this.persistNonceMapping();
		this.storageService.remove(key, StorageScope.WORKSPACE);
	}

	/** 更新直後に、パネルのターミナルが一度に並んだ理由と戻し方を1度だけ知らせる。 */
	private notifySharedPanelMigration(): void {
		const key = ParadisTerminalWorkspaceScope.SHARED_PANEL_MIGRATION_NOTICE_STORAGE_KEY;
		if (this._sharedPanelMigratedCount === 0 || this.storageService.getBoolean(key, StorageScope.APPLICATION, false)) {
			return;
		}
		this.storageService.store(key, true, StorageScope.APPLICATION, StorageTarget.USER);
		const message = localize('paradis.sharedPanel.migrated', "下部パネルの {0} 個のターミナルを、どのスペースにも属さない共通ターミナルにしました。元に戻すには、Para Code の設定の「ターミナル」で「下部パネルのターミナルをスペース共通にする」をオフにして、ウィンドウを再読み込みします。", this._sharedPanelMigratedCount);
		const idle = this.idleMigratedSharedPanelShells();
		if (idle.length === 0) {
			this.notificationService.info(message);
			return;
		}
		// 前のバージョンでは、スペースを行き来するたびにパネルへ空のシェルが作られて溜まっていた。
		// 移した直後に一度に並ぶので、使われていないものだけをまとめて閉じる口を添える。
		this.notificationService.prompt(Severity.Info, message, [{
			label: localize('paradis.sharedPanel.closeIdleShells', "使われていない空のシェル {0} 個を閉じる", idle.length),
			run: () => this.closeIdleMigratedSharedPanelShells(),
		}]);
	}

	/**
	 * 共通ターミナルへ移したもののうち、一度も使われていない空のシェル。
	 * 判定は `paradisIsIdleEmptyShell`（分からないものは閉じない側へ倒す）。
	 */
	private idleMigratedSharedPanelShells(): ITerminalInstance[] {
		return this.terminalService.instances.filter(instance => {
			if (!this._sharedPanelMigratedInstanceIds.has(instance.instanceId) || !this.isSharedPanelInstance(instance)) {
				return false;
			}
			const commandDetection = instance.capabilities.get(TerminalCapability.CommandDetection);
			const attach = instance.shellLaunchConfig.attachPersistentProcess;
			const shellReplaced = attach === undefined
				|| attach.paradisRevivedFromPersistentProcessId !== undefined
				|| paradisWasTerminalShellRestarted(instance.instanceId)
				|| (attach.paradisAdopted !== true && attach.pid !== undefined && instance.processId !== undefined && attach.pid !== instance.processId);
			const buffer = this.readBufferShape(instance, commandDetection?.currentCommand?.promptStartMarker?.line);
			return paradisIsIdleEmptyShell({
				hasShellIntegration: commandDetection !== undefined,
				hasChildProcesses: instance.hasChildProcesses,
				commandCount: commandDetection?.commands.length ?? 0,
				isExecuting: commandDetection?.executingCommand !== undefined,
				hasPendingInput: commandDetection !== undefined && !paradisIsPromptInputEmptyFor(commandDetection),
				title: instance.title,
				reattachedToSameShell: !shellReplaced,
				nonEmptyLinesBeforePrompt: buffer?.beforePrompt,
				nonEmptyLines: buffer?.total,
			});
		});
	}

	/** 画面の空でない行を数える。読めなければ undefined（閉じない側へ倒れる）。 */
	private readBufferShape(instance: ITerminalInstance, promptStartLine: number | undefined): { readonly total: number; readonly beforePrompt: number | undefined } | undefined {
		const buffer = instance.xterm?.raw.buffer.normal;
		if (buffer === undefined) {
			return undefined;
		}
		let total = 0;
		let beforePrompt = 0;
		for (let y = 0; y < buffer.length; y++) {
			if ((buffer.getLine(y)?.translateToString(true).trim().length ?? 0) > 0) {
				total++;
				if (promptStartLine !== undefined && y < promptStartLine) {
					beforePrompt++;
				}
			}
		}
		return { total, beforePrompt: promptStartLine !== undefined && promptStartLine >= 0 ? beforePrompt : undefined };
	}

	/** ボタンを押した時点で改めて判定し直し、その時点でも空のものだけを閉じる。 */
	private closeIdleMigratedSharedPanelShells(): void {
		const idle = this.idleMigratedSharedPanelShells();
		for (const instance of idle) {
			void this.terminalService.safeDisposeTerminal(instance);
		}
		this.logService.info(`[paradisTerminalScope] closed ${idle.length} idle shell(s) that were moved into the shared panel`);
	}

	/**
	 * この端末にまだ残っている所属（今セッションの記録、nonce 台帳、pid 台帳）。前のセッションの
	 * pid（復元時の attach 先）でも引く。再起動で pid が振り直されるので、今の pid だけでは
	 * 前のバージョンが書いた所属を見落とす。
	 */
	private formerScope(instance: ITerminalInstance): string | undefined {
		const nonce = this.instanceNonce(instance);
		const persistentProcessId = this.getPersistentProcessId(instance);
		return this._instanceScopes.get(instance.instanceId)
			?? (nonce === undefined ? undefined : this._restoredNonceScopes.get(nonce) ?? this._nonceScopes.get(nonce))
			?? paradisLookupInstanceScope(EMPTY_INSTANCE_SCOPES, this._restoredPersistentProcessScopes, [this.toRestoredScopedInstance(instance)])
			?? paradisLookupInstanceScope(EMPTY_INSTANCE_SCOPES, this._quarantinedPersistentProcessScopes, [this.toRestoredScopedInstance(instance)])
			?? (persistentProcessId === undefined ? undefined : this._persistentProcessScopes.get(persistentProcessId));
	}

	private persistMapping(): void {
		// 初回worktree snapshot前の未知scopeは採用しないが、barrier確定前の別イベントで
		// storageから失われないよう隔離状態のまま保存対象には残す。今セッション確定値を優先する。
		const persistedScopes = paradisMergePersistentProcessScopesForStorage(this._quarantinedPersistentProcessScopes, this._persistentProcessScopes);
		const raw = paradisSerializeTerminalProcessScopeStorage(persistedScopes);
		if (raw !== undefined) {
			this.storageService.store(ParadisTerminalWorkspaceScope.MAPPING_STORAGE_KEY, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	private loadMapping(): Map<number, string> {
		const raw = this.storageService.get(ParadisTerminalWorkspaceScope.MAPPING_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return new Map();
		}
		return paradisParseTerminalProcessScopeStorage(raw) ?? new Map();
	}

	private persistNonceMapping(): void {
		const raw = paradisSerializeTerminalNonceScopeStorage(this._nonceScopes);
		if (raw === undefined) {
			// 上限を超えると保存できない。黙って止まると「台帳が効かない」だけの状態が続くので残す。
			this.logService.warn(`[paradisTerminalScope] the nonce scope ledger is too large to persist (${this._nonceScopes.size} entries); keeping the previous one`);
			return;
		}
		this.storageService.store(ParadisTerminalWorkspaceScope.NONCE_MAPPING_STORAGE_KEY, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/**
	 * live でなくなった端末の記録を書き側から落とし、結果を保存する。
	 *
	 * 読み側（`_restoredNonceScopes`）は落とさない。非アクティブスペースの端末はそのスペースへ
	 * 切り替えるまで live にならないので、ここで消すとこの台帳が拾うはずの端末を毎起動で
	 * 自分から捨てることになる。ID 台帳が読み書きを分けているのと同じ理由。
	 */
	private pruneNonceScopes(liveInstances: readonly ITerminalInstance[]): void {
		const before = this._nonceScopes.size;
		paradisPruneNonceScopes(this._nonceScopes, liveInstances.map(instance => this.instanceNonce(instance)));
		if (this._nonceScopes.size !== before) {
			this.persistNonceMapping();
		}
	}

	private loadNonceMapping(): Map<string, string> {
		const raw = this.storageService.get(ParadisTerminalWorkspaceScope.NONCE_MAPPING_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return new Map();
		}
		return paradisParseTerminalNonceScopeStorage(raw) ?? new Map();
	}

	/**
	 * nonce 台帳と ID 台帳の食い違いを記録する。
	 *
	 * nonce が revive をまたいで不変であることはコードを追って確認したが実機では未検証で、
	 * ここが鳴るならその前提が崩れている。第2段階（所属不明を推測で埋めるのをやめる）は
	 * nonce 台帳を信頼できることが前提なので、進める前にこのログを見て判断する。
	 */
	private reportNonceScopeDisagreement(instance: ITerminalInstance, disagreement: IParadisTerminalNonceScopeDisagreement): void {
		this._nonceScopeDisagreements++;
		this.logService.warn(`[paradisTerminalScope] nonce scope disagreed with the process ledger (instance ${instance.instanceId}, total ${this._nonceScopeDisagreements}); keeping the process ledger value`, {
			nonceStateKey: disagreement.nonceStateKey,
			processStateKey: disagreement.processStateKey,
		});
	}

	/** 端末の nonce。台帳のキーに使えない形（切り離された端末の空文字など）は undefined。 */
	private instanceNonce(instance: ITerminalInstance): string | undefined {
		return paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
	}

	/**
	 * 今わかっている所属を nonce 台帳へ書き足す。ID 台帳と違い pid の確定を待たない。
	 *
	 * 推測（active fallback）由来の値は書かない。そういう端末は cwd が判明したら
	 * `reevaluateActiveFallbackScopes` が訂正する前提で `_activeFallbackInstances` に居るが、
	 * nonce は revive をまたいでも変わらないので、一度書くと次セッションでは復元経路が
	 * cwd 解決より先に確定させてしまい、訂正の機会が永久に来なくなる。
	 * ID 台帳は pid が振り直されれば対応が切れて再評価できるが、こちらは切れない。
	 */
	private recordNonceScopes(instances: readonly ITerminalInstance[]): void {
		let changed = false;
		for (const instance of instances) {
			const nonce = this.instanceNonce(instance);
			const stateKey = this._instanceScopes.get(instance.instanceId);
			if (nonce === undefined || stateKey === undefined || paradisIsTerminalSpaceFree(instance.instanceId)
				|| this._activeFallbackInstances.has(instance.instanceId)
				|| this._inheritedGroupScopes.has(instance.instanceId)
				|| this._nonceScopes.get(nonce) === stateKey) {
				continue;
			}
			// 書き側にだけ入れる。読み側は「前セッションから引き継いだ対応」に閉じておく
			// （生きた端末が同一セッション中に復元経路へ戻る経路は無く、`recordRecoveredScopeIfUnassigned`
			// は `_instanceScopes` があれば早期 return する）。prune できない側を太らせない。
			this._nonceScopes.set(nonce, stateKey);
			changed = true;
		}
		if (changed) {
			this.persistNonceMapping();
		}
	}

	/**
	 * 起動時点で確実に既知と言える stateKey (登録済みリポジトリ)。worktree は初期化バリアが
	 * 終わるまで列挙されないため、ここには含めず隔離して扱う (バリア完了時に全件採用する)。
	 */
	private knownStateKeys(): Set<string> {
		const result = new Set<string>();
		for (const repository of this.workspaceSwitchService.repositories) {
			result.add(repository.id);
		}
		return result;
	}
}

registerSingleton(IParadisTerminalScopeService, ParadisTerminalWorkspaceScope, InstantiationType.Delayed);

/** シングルトンを AfterRestored で確実に起動させるためのスターター */
class ParadisTerminalScopeStarter implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisTerminalScopeStarter';
	constructor(@IParadisTerminalScopeService _service: IParadisTerminalScopeService) { }
}

registerWorkbenchContribution2(ParadisTerminalScopeStarter.ID, ParadisTerminalScopeStarter, WorkbenchPhase.AfterRestored);
