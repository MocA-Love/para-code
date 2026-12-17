/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isLinux } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { paradisResolveExternalPath, paradisWorktreePathFromGitdir } from '../../../common/paradisPathUri.js';
import { paradisIsSameWorktreePath } from '../common/paradisWorktreeCreate.js';
import { paradisIsOrphanTerminalRevivalComplete, paradisOnDidCompleteOrphanTerminalRevival } from './paradisTerminalEditorPark.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, paradisRegisterWorktreePresenceLookup, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';
import { PARADIS_PINNED_WORKTREES_STORAGE_KEY, paradisParsePinnedWorktreeKeys, paradisRemoveStaleIds, paradisSerializePinnedWorktreeKeys } from '../common/paradisWorkspaceTreeState.js';
import { ParadisCoalescedRun } from '../../../common/paradisCoalescedRun.js';
import { paradisMapLimited } from '../../../common/paradisMapLimited.js';
import { IParadisWorktreeOrigin, paradisParseWorktreeOrigin } from '../common/paradisWorktreeOrigin.js';
import { IParadisSpaceNotesService } from '../common/paradisSpaceNotes.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';

/**
 * 1リポジトリ分のスキャン結果。
 *
 * `complete` が false のときは「worktree が無かった」ではなく「読めなかった」。接続先の
 * ファイルシステムは接続断・再接続中・サーバー再起動で普通に失敗するので、この2つを
 * 混同すると、つないでいないあいだに既知の worktree を「消えた」と判定して台帳から削ってしまう。
 */
interface IParadisWorktreeScan {
	readonly worktrees: IParadisWorktree[];
	readonly complete: boolean;
	/**
	 * git の登録（`.git/worktrees/<name>/gitdir`）はあるのに、フォルダーが見つからなかった worktree の URI 文字列。
	 * 外付けのボリュームが外れている間もここに入る。登録が残っている間は「消えた」と言い切らない。
	 */
	readonly registeredWithoutFolder: ReadonlySet<string>;
	/**
	 * 中身を読めない・解釈できない登録（`.git/worktrees/<name>` に gitdir が無い等）があったか。どの worktree の
	 * 登録か分からないので、この回はこのリポジトリの行を「登録も無い」と言い切らない。
	 */
	readonly unresolvedRegistrations: boolean;
}

interface ISerializedKnownWorktree {
	readonly repositoryId: string;
	/** worktree ディレクトリの URI 文字列 */
	readonly path: string;
	readonly name: string;
	/** スペースを作った元の Issue・PR（作成の流れが書く。読むときは paradisParseWorktreeOrigin を通す）。 */
	readonly origin?: IParadisWorktreeOrigin;
}

/** 既知の 1 件の作成元を、一覧の 1 件へ写すための形（無ければ何も足さない）。 */
function originOf(known: ISerializedKnownWorktree): { readonly origin?: IParadisWorktreeOrigin } {
	return known.origin ? { origin: known.origin } : {};
}

/**
 * worktree のスペースが今もあるか (`ParadisWorktreeService.isPresentWorktreeStateKey` の中身)。登録中の
 * リポジトリの一覧 (`listed`) に載っていれば missing でないこと、載っていなければ既知 (`known`) に
 * あること。一覧は refresh でしか作り直されないので、作った直後の worktree は既知にだけ載っている。
 */
export function paradisIsPresentWorktree(stateKey: string, repositoryIds: readonly string[], listed: (repositoryId: string) => readonly IParadisWorktree[], known: readonly { readonly repositoryId: string; readonly path: string }[]): boolean {
	for (const repositoryId of repositoryIds) {
		const worktree = listed(repositoryId).find(candidate => paradisWorktreeStateKey(candidate.uri) === stateKey);
		if (worktree !== undefined) {
			return !worktree.missing;
		}
		if (known.some(entry => entry.repositoryId === repositoryId && paradisWorktreeStateKey(URI.parse(entry.path)) === stateKey)) {
			return true;
		}
	}
	return false;
}

/** {@link paradisLeftoverWorktreeEntry} に渡す、ディスクを確かめた結果。undefined は確かめられなかった。 */
export interface IParadisLeftoverProbe {
	/** 記録したパスにフォルダーがあるか。 */
	readonly folderExists: boolean | undefined;
	/** そのフォルダーの中に `.git` があるか。生きているワークツリーには必ずある。 */
	readonly gitEntryExists: boolean | undefined;
	/** 実体のパス（シンボリックリンク・大文字小文字を揃えたもの）で、git の一覧のワークツリーと同じか。 */
	readonly matchesListedWorktree: boolean;
}

/**
 * git の一覧から消えた既知のワークツリーのうち、途中で止まった削除の残骸のフォルダーを、自動で外さずに
 * 一覧へ残す行にする。Workspaces ビューが「残ったフォルダーを削除」を出し、確認 1 回で中身ごと消せる行なので、
 * 生きているワークツリーを決して取り違えないよう、次の全部が確かなときだけ行を作る。
 *  - フォルダーがある
 *  - 中に `.git` が無い（作成の途中で gitdir がまだ書かれていない間も `.git` はあるので、この行にならない）
 *  - 実体のパスで比べても、git の一覧のどのワークツリーとも同じでない
 * それ以外は undefined（従来どおり missing の扱い）。
 */
export function paradisLeftoverWorktreeEntry(repositoryId: string, known: { readonly path: string; readonly name: string }, probe: IParadisLeftoverProbe): IParadisWorktree | undefined {
	return probe.folderExists === true && probe.gitEntryExists === false && !probe.matchesListedWorktree
		? { repositoryId, name: known.name, uri: URI.parse(known.path), missing: true, leftoverFolder: true }
		: undefined;
}

/** Auto-removal is safe only for an inactive missing worktree with no retained scope data. */
export function paradisShouldAutoRetireMissingWorktree(autoRemove: boolean, hasRetirementData: boolean, isActive: boolean): boolean {
	return autoRemove && !hasRetirementData && !isActive;
}

/** {@link paradisClassifyMissingWorktree} に渡す、ディスクと git を確かめた結果。undefined は確かめられなかった。 */
export interface IParadisMissingWorktreeProbe {
	/** git の登録（`.git/worktrees/<name>`）がまだあるか。 */
	readonly registered: boolean;
	/** 記録したパスにフォルダーがあるか。 */
	readonly folderExists: boolean | undefined;
	/** パスの載っているボリューム（`/Volumes/<名前>` など）が見えているか。ボリュームの下でなければ true。 */
	readonly volumeVisible: boolean | undefined;
	/**
	 * worktree の親フォルダーが見えているか。`git worktree remove` は親を残すので、消した worktree では true になる。
	 * リンク切れ・外れたドライブ・マウント点の下では見えないので、ここで止まる。
	 */
	readonly parentVisible: boolean | undefined;
}

/**
 * git の一覧（読み切れた回）から消えた既知の worktree を、確かに無くなったもの（`stale`）と、
 * 戻ってくるかもしれないもの（`unconfirmed`）に分ける。外付けの SSD が一時的に外れていたり、
 * 登録だけ残っていたりする行を、自動の片付けやエージェントの remove_space で外さないため。
 */
export function paradisClassifyMissingWorktree(probe: IParadisMissingWorktreeProbe): 'stale' | 'unconfirmed' {
	return !probe.registered && probe.volumeVisible === true && probe.parentVisible === true && probe.folderExists === false ? 'stale' : 'unconfirmed';
}

/**
 * 台帳の worktree が、フォルダーの無い git の登録のどれかに当たるか。台帳のパスと gitdir のパスはリンク越しや
 * 大文字小文字で綴りが揃わないことがあるので、同じパス（大文字小文字は Linux 以外で無視）か、フォルダー名が
 * 同じなら当たったとみなす（外さない側へ倒す）。
 */
export function paradisMatchesRegistration(known: URI, registered: Iterable<string>, ignoreCase: boolean): boolean {
	const comparison = { ignoreCase, backslashIsSeparator: false };
	const name = basename(known);
	for (const candidate of registered) {
		const uri = URI.parse(candidate);
		if (paradisIsSameWorktreePath(uri.path, known.path, comparison) || (ignoreCase ? basename(uri).toLowerCase() === name.toLowerCase() : basename(uri) === name)) {
			return true;
		}
	}
	return false;
}

/**
 * パスの載っているボリュームの根（macOS の `/Volumes/<名前>`、Linux の `/media/<利用者>/<名前>`・
 * `/run/media/<利用者>/<名前>`・`/mnt/<名前>`）。ボリュームの下でなければ undefined。
 * ボリュームが外れていると、その下のフォルダーは「無い」と答えるので、根が見えるかを先に確かめる。
 */
export function paradisVolumeRootOf(uri: URI): URI | undefined {
	const match = /^(?<root>\/Volumes\/[^/]+|\/media\/[^/]+\/[^/]+|\/run\/media\/[^/]+\/[^/]+|\/mnt\/[^/]+)(?:\/|$)/.exec(uri.path);
	const root = match?.groups?.root;
	return root !== undefined && root !== uri.path ? uri.with({ path: root }) : undefined;
}

/** Keeps the durable known-worktree entry reachable until all scoped state was retired. */
export async function paradisDiscardScopeBeforeRemovingKnownWorktree(discardScope: () => Promise<boolean>, removeKnown: () => void): Promise<boolean> {
	if (!await discardScope()) {
		return false;
	}
	removeKnown();
	return true;
}

/**
 * IParadisWorktreeService の実装。
 *
 * `git worktree list` は呼ばず、upstream の git 拡張 (extensions/git/src/git.ts の
 * getWorktreesFS) と同じアルゴリズムで `<repo>/.git/worktrees/<name>/gitdir` を直接読む。
 * `.git/worktrees` を correlated watcher で監視し、worktree の作成/削除に自動追従する。
 *
 * 自動反映は Para Code 設定で制御できる:
 * - `paradis.workspaceSwitch.autoImportWorktrees`: 新しく検出した worktree をリストへ自動追加
 * - `paradis.workspaceSwitch.autoRemoveMissingWorktrees`: 消えた worktree をリストから自動削除
 *   (OFF の場合は missing フラグ付きで残り、手動で removeKnownWorktree できる)
 * 既知リストは WORKSPACE スコープ storage に永続化する。
 */
/** 1 つのリポジトリの worktree を同時に読む数。 */
const WORKTREE_SCAN_PARALLEL = 8;
/** 同時に走査するリポジトリの数（リポジトリごとにさらに {@link WORKTREE_SCAN_PARALLEL} 件まで読む）。 */
const REPOSITORY_SCAN_PARALLEL = 4;

export class ParadisWorktreeService extends Disposable implements IParadisWorktreeService {

	declare readonly _serviceBrand: undefined;
	readonly initializationBarrier: Promise<void>;

	private static readonly KNOWN_WORKTREES_STORAGE_KEY = 'paradis.workspaceSwitch.knownWorktrees';
	private static readonly WORKTREE_ORDER_STORAGE_KEY = 'paradis.workspaceSwitch.worktreeOrder';

	private readonly _onDidChangeWorktrees = this._register(new Emitter<void>());
	readonly onDidChangeWorktrees = this._onDidChangeWorktrees.event;

	private _worktrees = new Map<string, IParadisWorktree[]>();
	private _detectedWorktrees = new Map<string, IParadisWorktree[]>();
	/** リポジトリID → main checkout のブランチ名 (.git/HEAD 由来) */
	private _branches = new Map<string, string>();
	private _known: ISerializedKnownWorktree[];
	/** リポジトリID → 表示順 (worktree の uri.toString() の配列)。手動並び替え (Move Up/Down) で更新される */
	private _order: Map<string, string[]>;
	/** ピン留めされた状態キー (リポジトリ本体は repositoryId、worktree は worktree:<uri>)。 */
	private _pinned: Set<string>;

	/** リポジトリID → .git/worktrees 監視の disposable */
	private readonly _watchers = this._register(new DisposableMap<string>());

	private readonly _refreshScheduler = this._register(new RunOnceScheduler(() => this.refresh(), 500));
	/**
	 * refresh は 1 本ずつ走らせ、走っている間に来た分は終わった後の 1 回にまとめる（並べて走らせると、遅い走査の
	 * 古い結果が後から新しい一覧を上書きする）。
	 */
	private readonly _refreshRun = new ParadisCoalescedRun(() => this.runRefresh());

	/** 直近の refresh で .git/worktrees を最後まで読めたリポジトリ（isWorktreeListComplete）。 */
	private _completeScans: ReadonlySet<string> = new Set<string>();

	/** 初回 refresh を終えたか。起動直後は端末の復元前なので missing の自動退役を見送る。 */
	private _initialRefreshDone = false;

	/** フォーカスでの見直しの最小の間隔。 */
	private static readonly FOCUS_REFRESH_INTERVAL_MS = 30_000;
	private _lastFocusRefresh = 0;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IParadisSpaceNotesService private readonly spaceNotesService: IParadisSpaceNotesService,
		@IHostService hostService: IHostService,
	) {
		super();

		this._known = this.loadKnown();
		this._order = this.loadOrder();
		this._pinned = paradisParsePinnedWorktreeKeys(this.storageService.get(PARADIS_PINNED_WORKTREES_STORAGE_KEY, StorageScope.WORKSPACE));
		const recoveredStateKeys = new Set(this.workspaceSwitchService.pendingCommittedRetirementStateKeys);
		if (recoveredStateKeys.size > 0) {
			const previousLength = this._known.length;
			this._known = this._known.filter(known => !recoveredStateKeys.has(paradisWorktreeStateKey(URI.parse(known.path))));
			if (this._known.length !== previousLength) {
				this.saveKnown();
			}
			for (const stateKey of recoveredStateKeys) {
				this.workspaceSwitchService.acknowledgeScopeRetirement(stateKey);
			}
		}

		this._register(this.workspaceSwitchService.onDidChangeRepositories(() => {
			this.installWatchers();
			this.pruneOrderForRemovedRepositories();
			this._refreshScheduler.schedule();
		}));
		this._register(this.workspaceSwitchService.onDidSwitchScope(() => this._refreshScheduler.schedule()));
		// 窓に戻ってきたときにも見直す。エージェントが別の窓やシェルで `git worktree remove` したものは、
		// 監視が拾えない場合（リンク越しのパスなど）や、そのときはターミナルが残っていて外せなかった場合がある
		this._register(hostService.onDidChangeFocus(focused => {
			// 窓を行き来するたびに全リポジトリを読まないよう、フォーカスでの見直しは間を空ける
			if (focused && Date.now() - this._lastFocusRefresh >= ParadisWorktreeService.FOCUS_REFRESH_INTERVAL_MS) {
				this._lastFocusRefresh = Date.now();
				this._refreshScheduler.schedule();
			}
		}));
		// 起動直後は端末の復元を待って片付けを見送るので、復元が一巡したらもう一度見る
		// （窓のフォーカスや git の変化を待つと、それまで消えた行が残る）
		this._register(paradisOnDidCompleteOrphanTerminalRevival(() => this._refreshScheduler.schedule()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('paradis.workspaceSwitch')) {
				this._refreshScheduler.schedule();
			}
		}));

		this.installWatchers();
		this.initializationBarrier = this.refresh();
		// このサービスより先に復元が済んでいたら、通知は来ない。初回の後にもう一度見る
		void this.initializationBarrier.then(() => {
			if (!this._store.isDisposed && paradisIsOrphanTerminalRevivalComplete()) {
				this._refreshScheduler.schedule();
			}
		});
		// 切り替えサービスが「持ち主の worktree が今もあるか」を引く口 (DI では循環するため)。
		this._register(paradisRegisterWorktreePresenceLookup(stateKey => this.isPresentWorktreeStateKey(stateKey)));
	}

	/**
	 * その worktree のスペースが今もあるか。一覧 (`_worktrees`) にあって missing でなければある。一覧は
	 * refresh のときしか作り直されないので、一覧にまだ載っていなくても、既知の worktree (`_known`。
	 * `addKnownWorktree` で作った直後のものを含む) で missing と確定していなければあるとみなす。
	 * 一覧で missing と確定したもの、登録が外れたリポジトリのものは無い。
	 */
	private isPresentWorktreeStateKey(stateKey: string): boolean {
		return paradisIsPresentWorktree(stateKey, this.workspaceSwitchService.repositories.map(repository => repository.id), repositoryId => this.getWorktrees(repositoryId), this._known);
	}

	refreshNow(): Promise<void> {
		return this.refresh();
	}

	getWorktrees(repositoryId: string): readonly IParadisWorktree[] {
		return this._worktrees.get(repositoryId) ?? [];
	}

	getDetectedWorktrees(repositoryId: string): readonly IParadisWorktree[] {
		return this._detectedWorktrees.get(repositoryId) ?? [];
	}

	getKnownWorktreeStateKeys(repositoryId: string): readonly string[] {
		return this._known
			.filter(known => known.repositoryId === repositoryId)
			.map(known => paradisWorktreeStateKey(URI.parse(known.path)));
	}

	getRepositoryBranch(repositoryId: string): string | undefined {
		return this._branches.get(repositoryId);
	}

	isWorktreeListComplete(repositoryId: string): boolean {
		return this._completeScans.has(repositoryId);
	}

	addKnownWorktree(worktree: IParadisWorktree): void {
		const path = worktree.uri.toString();
		const index = this._known.findIndex(known => known.repositoryId === worktree.repositoryId && known.path === path);
		// 名前の変更など、作成元を持たない値で書き直すときは、前に残した作成元を引き継ぐ
		const origin = paradisParseWorktreeOrigin(worktree.origin) ?? (index >= 0 ? this._known[index].origin : undefined);
		const entry: ISerializedKnownWorktree = { repositoryId: worktree.repositoryId, path, name: worktree.name, ...(origin ? { origin } : {}) };
		if (index >= 0) {
			this._known[index] = entry;
		} else {
			this._known.push(entry);
		}
		this.saveKnown();
		this._refreshScheduler.schedule();
	}

	async removeKnownWorktree(worktree: IParadisWorktree): Promise<boolean> {
		const before = this._known.length;
		if (!this._known.some(known => known.repositoryId === worktree.repositoryId && known.path === worktree.uri.toString())) {
			return false;
		}

		const stateKey = paradisWorktreeStateKey(worktree.uri);
		if (this.workspaceSwitchService.activeStateKey === stateKey) {
			await this.workspaceSwitchService.switchRepository(worktree.repositoryId);
		}
		if (!await this.workspaceSwitchService.discardScopeState(stateKey)) {
			return false;
		}

		this._known = this._known.filter(known => !(known.repositoryId === worktree.repositoryId && known.path === worktree.uri.toString()));
		if (this._known.length !== before) {
			// この worktree の切り替えスコープ状態 (working set / パネル / SCM入力 / park 中ターミナル)
			// を破棄する。二度と開かれないキーの状態が WORKSPACE ストレージに残り続けるのを防ぐ。
			this.saveKnown();
			this.workspaceSwitchService.acknowledgeScopeRetirement(stateKey);
			this._refreshScheduler.schedule();
		}
		// 手動並び順からも消しておく (残っても末尾フォールバックで無害だが、蓄積を防ぐ)
		const order = this._order.get(worktree.repositoryId);
		if (order?.includes(worktree.uri.toString())) {
			this._order.set(worktree.repositoryId, order.filter(uri => uri !== worktree.uri.toString()));
			this.saveOrder();
		}
		return true;
	}

	setWorktreeOrder(repositoryId: string, orderedUris: readonly string[]): void {
		this._order.set(repositoryId, [...orderedUris]);
		this.saveOrder();
		this._refreshScheduler.schedule();
	}

	isPinned(stateKey: string): boolean {
		return this._pinned.has(stateKey);
	}

	setPinned(stateKey: string, pinned: boolean): void {
		if (pinned) {
			if (this._pinned.has(stateKey)) {
				return;
			}
			this._pinned.add(stateKey);
		} else if (!this._pinned.delete(stateKey)) {
			return;
		}
		this.savePinned();
		// 一覧の見え方だけが変わるので、ディスク再スキャン (refresh) は挟まず即座に通知する
		this._onDidChangeWorktrees.fire();
	}

	/** リポジトリ一覧から消えた repositoryId の手動並び順を掃除する (ストレージ肥大化防止) */
	private pruneOrderForRemovedRepositories(): void {
		const alive = new Set(this.workspaceSwitchService.repositories.map(repository => repository.id));
		let changed = false;
		for (const repositoryId of [...this._order.keys()]) {
			if (!alive.has(repositoryId)) {
				this._order.delete(repositoryId);
				changed = true;
			}
		}
		if (changed) {
			this.saveOrder();
		}
	}

	private installWatchers(): void {
		const seen = new Set<string>();
		for (const repository of this.workspaceSwitchService.repositories) {
			seen.add(repository.id);
			if (this._watchers.has(repository.id)) {
				continue;
			}

			const gitDir = joinPath(repository.uri, '.git');
			const worktreesDir = joinPath(gitDir, 'worktrees');
			const store = new DisposableStore();
			// worktree の追加/削除 (= worktrees/ 直下のディレクトリ増減) を監視。
			// correlated watcher は非再帰限定なので、worktrees/ 自体の作成/削除は
			// 親の .git/ の監視で拾う
			const worktreesWatcher = this.fileService.createWatcher(worktreesDir, { recursive: false, excludes: [] });
			store.add(worktreesWatcher);
			store.add(worktreesWatcher.onDidChange(() => this._refreshScheduler.schedule()));
			const headFile = joinPath(gitDir, 'HEAD');
			const gitDirWatcher = this.fileService.createWatcher(gitDir, { recursive: false, excludes: [] });
			store.add(gitDirWatcher);
			store.add(gitDirWatcher.onDidChange(e => {
				// worktrees/ の増減に加え、main checkout のブランチ切り替え (.git/HEAD) にも追従する
				if (e.affects(worktreesDir) || e.affects(headFile)) {
					this._refreshScheduler.schedule();
				}
			}));
			this._watchers.set(repository.id, store);
		}

		// 登録解除されたリポジトリの監視を破棄
		for (const key of [...this._watchers.keys()]) {
			if (!seen.has(key)) {
				this._watchers.deleteAndDispose(key);
			}
		}
	}

	/**
	 * 初期化バリアとスケジューラの両方がこれを await する。ここで例外を漏らすと
	 * `initializationBarrier` が reject し、購読側の成功ハンドラが丸ごと飛ぶ
	 * (端末スコープの隔離マッピングが採用されないまま残り、その端末はスコープ無しになる)。
	 * 購読側は失敗をログに出すだけで回復しないので、ここで必ず正常終了させる。
	 */
	private refresh(): Promise<void> {
		return this._refreshRun.trigger();
	}

	private async runRefresh(): Promise<void> {
		try {
			await this.doRefresh();
		} catch (error) {
			this.logService.error('[ParadisWorktreeService] refresh failed', error);
		}
	}

	private async doRefresh(): Promise<void> {
		const autoImport = this.configurationService.getValue<boolean>('paradis.workspaceSwitch.autoImportWorktrees') !== false;
		const autoRemove = this.configurationService.getValue<boolean>('paradis.workspaceSwitch.autoRemoveMissingWorktrees') !== false;
		// 起動直後は端末の復元がまだ走っておらず、park 台帳も working set も空なので
		// 「退避データ無し」と誤判定する。ここで自動退役させると、直後に復元される端末が
		// 到達不能な stateKey に取り残される。復元が一巡するまで missing の退役は見送り、
		// 見送った分は次の refresh で判定する
		const canAutoRetire = this._initialRefreshDone && paradisIsOrphanTerminalRevivalComplete();

		const repositories = this.workspaceSwitchService.repositories;
		const result = new Map<string, IParadisWorktree[]>();
		const detectedWorktrees = new Map<string, IParadisWorktree[]>();
		const branches = new Map<string, string>();
		const completeScans = new Set<string>();
		let knownChanged = false;
		const retiredStateKeys = new Set<string>();

		// リポジトリごとの走査とブランチ名の読み取りは、先にまとめて並べて待つ（接続先では 1 件ごとに往復する）
		const reads = await paradisMapLimited(repositories, REPOSITORY_SCAN_PARALLEL, repository => Promise.all([this.scanWorktrees(repository), this.readRepositoryBranch(repository)]));
		for (let index = 0; index < repositories.length; index++) {
			const repository = repositories[index];
			const [scan, repositoryBranch] = reads[index];
			const scanned = scan.worktrees;
			if (scan.complete) {
				completeScans.add(repository.id);
			}
			// .git を読めなかった回は、ブランチ名も「無い」ではなく「分からない」。前回の値を
			// 引き継がないと、接続が不安定なあいだブランチ表示だけが点滅する
			const branch = repositoryBranch ?? (scan.complete ? undefined : this._branches.get(repository.id));
			if (branch !== undefined) {
				branches.set(repository.id, branch);
			}
			// 読めなかった回の欠けた一覧で上書きすると、名前解決 (paradisWorktreeStateKey の逆引き)
			// まで一時的に外れる。前回の見え方を残す
			detectedWorktrees.set(repository.id, scan.complete ? scanned : (this._detectedWorktrees.get(repository.id) ?? scanned));
			const scannedPaths = new Set(scanned.map(worktree => worktree.uri.toString()));
			const knownForRepository = this._known.filter(known => known.repositoryId === repository.id);
			const list: IParadisWorktree[] = [];

			// ディスク上に存在するもの: 既知なら常に表示、新規は autoImport 時のみ追加
			for (const worktree of scanned) {
				const known = knownForRepository.find(known => known.path === worktree.uri.toString());
				if (known || autoImport) {
					list.push(known ? { ...worktree, name: known.name, ...originOf(known) } : worktree);
					if (!known) {
						this._known.push({ repositoryId: repository.id, path: worktree.uri.toString(), name: worktree.name });
						knownChanged = true;
					}
				}
			}

			// 既知だがディスクから消えたもの: autoRemove ならリストから外し、
			// OFF なら missing として残す (手動 removeKnownWorktree 可能)
			for (const known of knownForRepository) {
				if (!scannedPaths.has(known.path)) {
					if (!scan.complete) {
						// ディスクを読めていないので「消えた」とは言えない。missing にすると
						// switchToWorktree も弾かれるため、前回どおり使える扱いで残す。
						// ブランチ名も前回の値を引き継ぐ (読めない間だけ表示が消えるのを防ぐ)
						const previous = this._worktrees.get(repository.id)?.find(worktree => worktree.uri.toString() === known.path);
						list.push({ repositoryId: repository.id, name: known.name, uri: URI.parse(known.path), branch: previous?.branch, ...originOf(known) });
						continue;
					}
					if (paradisMatchesRegistration(URI.parse(known.path), scan.registeredWithoutFolder, !isLinux)) {
						// git の登録は残っているのにフォルダーが見えない（外付けのボリュームが外れている等）。戻ってくる
						// かもしれないので外さず、印だけ付ける（git worktree list に載っている間は一覧から外さない）
						list.push({ repositoryId: repository.id, name: known.name, uri: URI.parse(known.path), missing: true, folderNotFound: true, ...originOf(known) });
						continue;
					}
					const missingStateKey = paradisWorktreeStateKey(URI.parse(known.path));
					// git の登録は無いのにフォルダーが残っている（途中で止まった削除の残骸）。自動で外すと
					// 消す入口が無くなるので、一覧に残して「フォルダーを削除」を出せるようにする。
					const leftoverProbe = await this.probeLeftover(URI.parse(known.path), scanned);
					const leftover = paradisLeftoverWorktreeEntry(repository.id, known, leftoverProbe);
					if (leftover) {
						list.push(leftover);
						continue;
					}
					const knownUri = URI.parse(known.path);
					const volumeRoot = paradisVolumeRootOf(knownUri);
					const classification = paradisClassifyMissingWorktree({
						registered: scan.unresolvedRegistrations,
						folderExists: leftoverProbe.folderExists,
						volumeVisible: volumeRoot ? await this.probeExists(volumeRoot) : true,
						parentVisible: await this.probeExists(dirname(knownUri)),
					});
					if (classification !== 'stale') {
						// フォルダーが無いと確かめられなかった（ボリューム・親フォルダーが見えない・読めない）。外さずに印だけ付ける
						list.push({ repositoryId: repository.id, name: known.name, uri: knownUri, missing: true, ...(leftoverProbe.folderExists === false ? { folderNotFound: true } : {}), ...originOf(known) });
						continue;
					}
					const staleEntry: IParadisWorktree = { repositoryId: repository.id, name: known.name, uri: knownUri, missing: true, stale: true, folderNotFound: true, ...originOf(known) };
					// 生きているターミナル・エディタのタブ・未保存の変更があるスペースは外さず、印を付けて残す。
					// メモは外すと戻せない（退役でいっしょに消える）ので、書いてあるうちは外さない
					const hasRetirementData = autoRemove
						? (this.spaceNotesService.read(missingStateKey).trim().length > 0 || await this.workspaceSwitchService.hasScopeRetirementData(missingStateKey))
						: false;
					if (canAutoRetire && paradisShouldAutoRetireMissingWorktree(autoRemove, hasRetirementData, this.workspaceSwitchService.activeStateKey === missingStateKey)) {
						const removed = await paradisDiscardScopeBeforeRemovingKnownWorktree(
							() => this.workspaceSwitchService.discardScopeState(missingStateKey),
							() => { this._known = this._known.filter(candidate => candidate !== known); }
						);
						if (removed) {
							knownChanged = true;
							retiredStateKeys.add(missingStateKey);
						} else {
							list.push(staleEntry);
						}
					} else {
						list.push(staleEntry);
					}
				}
			}

			const order = this._order.get(repository.id);
			const orderIndex = new Map((order ?? []).map((uri, index) => [uri, index]));
			list.sort((a, b) => {
				const indexA = orderIndex.get(a.uri.toString()) ?? Number.MAX_SAFE_INTEGER;
				const indexB = orderIndex.get(b.uri.toString()) ?? Number.MAX_SAFE_INTEGER;
				return indexA !== indexB ? indexA - indexB : a.name.localeCompare(b.name);
			});
			result.set(repository.id, list);
		}

		// 登録解除されたリポジトリの既知エントリを掃除 (親リポジトリごと消えた worktree も
		// スコープ状態を破棄する。リポジトリ削除で連鎖的に到達不能になるため)
		const repositoryIds = new Set(repositories.map(repository => repository.id));
		const orphanedKnown = this._known.filter(known => !repositoryIds.has(known.repositoryId));
		for (const known of orphanedKnown) {
			const stateKey = paradisWorktreeStateKey(URI.parse(known.path));
			if (!canAutoRetire || this.spaceNotesService.read(stateKey).trim().length > 0 || await this.workspaceSwitchService.hasScopeRetirementData(stateKey)) {
				continue;
			}
			if (await paradisDiscardScopeBeforeRemovingKnownWorktree(
				() => this.workspaceSwitchService.discardScopeState(stateKey),
				() => { this._known = this._known.filter(candidate => candidate !== known); }
			)) {
				knownChanged = true;
				retiredStateKeys.add(stateKey);
			}
		}

		if (knownChanged) {
			this.saveKnown();
			for (const stateKey of retiredStateKeys) {
				this.workspaceSwitchService.acknowledgeScopeRetirement(stateKey);
			}
		}
		this._worktrees = result;
		this._detectedWorktrees = detectedWorktrees;
		this._branches = branches;
		this._completeScans = completeScans;
		this.pruneStalePinned();
		this.acknowledgeAbsentCommittedRetirements();
		// 冒頭ではなくここで立てる。初回が await 中に2本目が走っても、初回の完了までは
		// 「起動直後」として扱いたいため
		this._initialRefreshDone = true;
		this._onDidChangeWorktrees.fire();
	}

	private acknowledgeAbsentCommittedRetirements(): void {
		const knownStateKeys = new Set(this._known.map(known => paradisWorktreeStateKey(URI.parse(known.path))));
		for (const stateKey of this.workspaceSwitchService.pendingCommittedRetirementStateKeys) {
			if (!knownStateKeys.has(stateKey)) {
				this.workspaceSwitchService.acknowledgeScopeRetirement(stateKey);
			}
		}
	}

	/**
	 * リポジトリ本体 (main checkout) の `.git/HEAD` からブランチ名を読む。
	 * worktree の HEAD (.git/worktrees/<name>/HEAD) と同じパース。
	 * git 管理外や `.git` がファイル (このリポジトリ自体が worktree 等) の場合は undefined
	 */
	private async readRepositoryBranch(repository: IParadisWorkspaceRepository): Promise<string | undefined> {
		try {
			const head = (await this.fileService.readFile(joinPath(repository.uri, '.git', 'HEAD'))).value.toString().trim();
			return head.startsWith('ref: refs/heads/') ? head.substring('ref: refs/heads/'.length) : head.substring(0, 8);
		} catch {
			return undefined;
		}
	}

	/**
	 * 「無い」と言い切れる失敗か。それ以外 (接続断・サーバー再起動など) は結果を信用しない。
	 *
	 * FILE_NOT_DIRECTORY も「無い」側に入れる。リポジトリとして登録したものが worktree だと
	 * `.git` はディレクトリではなくファイルなので、`.git/worktrees` の解決はこちらで返る。
	 * ここを取りこぼすと恒久的に「読めなかった」扱いになり、自動 prune が二度と効かなくなる。
	 */
	private static isMissingError(error: unknown): boolean {
		if (!(error instanceof Error)) {
			return false;
		}
		const result = toFileOperationResult(error);
		return result === FileOperationResult.FILE_NOT_FOUND || result === FileOperationResult.FILE_NOT_DIRECTORY;
	}

	/**
	 * 存在確認。判断できなかった場合は undefined を返す。
	 * `fileService.exists` は理由を問わず false になるため、接続断が「消えた」に化ける。
	 */
	private async probeExists(uri: URI): Promise<boolean | undefined> {
		try {
			await this.fileService.stat(uri);
			return true;
		} catch (error) {
			return ParadisWorktreeService.isMissingError(error) ? false : undefined;
		}
	}

	/** 記録したパスが残骸のフォルダーかを確かめる（{@link paradisLeftoverWorktreeEntry}）。 */
	private async probeLeftover(uri: URI, scanned: readonly IParadisWorktree[]): Promise<IParadisLeftoverProbe> {
		const folderExists = await this.probeExists(uri);
		if (folderExists !== true) {
			return { folderExists, gitEntryExists: undefined, matchesListedWorktree: false };
		}
		const gitEntryExists = await this.probeExists(joinPath(uri, '.git'));
		if (gitEntryExists !== false) {
			return { folderExists, gitEntryExists, matchesListedWorktree: false };
		}
		// 記録したパスと git の一覧のパスは、シンボリックリンク越しや大文字小文字の違いで綴りが揃わないことがある。
		// 実体のパスを、node 側の削除と同じ比べ方で突き合わせる。
		const realPath = async (candidate: URI) => (await this.fileService.realpath(candidate).catch(() => undefined) ?? candidate).path;
		const target = await realPath(uri);
		const comparison = { ignoreCase: !isLinux, backslashIsSeparator: false };
		for (const worktree of scanned) {
			if (worktree.uri.scheme === uri.scheme && paradisIsSameWorktreePath(await realPath(worktree.uri), target, comparison)) {
				return { folderExists, gitEntryExists, matchesListedWorktree: true };
			}
		}
		return { folderExists, gitEntryExists, matchesListedWorktree: false };
	}

	private async scanWorktrees(repository: IParadisWorkspaceRepository): Promise<IParadisWorktreeScan> {
		const result: IParadisWorktree[] = [];
		const registeredWithoutFolder = new Set<string>();
		let unresolvedRegistrations = false;
		let complete = true;
		try {
			const worktreesDir = joinPath(repository.uri, '.git', 'worktrees');
			const stat = await this.fileService.resolve(worktreesDir);
			// worktree ごとの読み取り（gitdir・在処の確認・HEAD）は互いに関わらないので、件数を絞って並べる
			// （1 件ずつ待つと、接続先では件数ぶん往復が積み重なる）。並びは元の順のまま
			const scanned = await paradisMapLimited((stat.children ?? []).filter(child => child.isDirectory), WORKTREE_SCAN_PARALLEL, async (child): Promise<IParadisWorktree | undefined> => {
				try {
					// gitdir の中身は "<worktree>/.git"。末尾の /.git を落として作業ツリーパスを復元し、
					// リポジトリと同じ名前空間 (WSL を UNC で開いている場合やリモート) へ写す。
					// git 2.48 以降の worktree.useRelativePaths では相対パスが書かれ、その基準は
					// gitdir ファイルのあるディレクトリなので、リポジトリではなく child.resource を渡す
					const gitdirContent = (await this.fileService.readFile(joinPath(child.resource, 'gitdir'))).value.toString();
					const worktreePath = paradisWorktreePathFromGitdir(gitdirContent);
					const uri = worktreePath ? paradisResolveExternalPath(child.resource, worktreePath) : undefined;
					if (!uri) {
						unresolvedRegistrations = true;
						// 破損した gitdir はそのまま埋めるとログ1行が肥大するので切り詰める
						this.logService.warn(`[ParadisWorktreeService] Could not resolve a worktree path against ${child.resource.toString()}: ${gitdirContent.trim().slice(0, 200)}`);
						return undefined;
					}
					const exists = await this.probeExists(uri);
					if (exists === undefined) {
						// 作業ツリーの在処を確かめられなかった。無いことにはできない
						complete = false;
						return undefined;
					}
					if (!exists) {
						// prune 可能な残骸。git worktree prune 前は毎 refresh で通る正常な状態なので
						// warn では騒がしすぎる。名前空間の取り違えを追うときだけ見られればよい。
						// 外付けのボリュームが外れている間もここへ来るので、登録が残っていることは覚えておく
						this.logService.trace(`[ParadisWorktreeService] Resolved worktree does not exist: ${uri.toString()}`);
						registeredWithoutFolder.add(uri.toString());
						return undefined;
					}

					let branch: string | undefined;
					try {
						const head = (await this.fileService.readFile(joinPath(child.resource, 'HEAD'))).value.toString().trim();
						branch = head.startsWith('ref: refs/heads/') ? head.substring('ref: refs/heads/'.length) : head.substring(0, 8);
					} catch {
						// HEAD 未書込みは branch なしで続行
					}

					return { repositoryId: repository.id, name: basename(uri), branch, uri, gitDir: child.resource };
				} catch (error) {
					// worktree 作成直後で gitdir 未書込み等はスキップ (upstream 同様)。
					// 「無い」以外の理由で読めなかったなら、この回の結果は当てにしない。
					// gitdir が無い登録も、どの worktree のものか分からないので「登録なし」とは言い切らない
					unresolvedRegistrations = true;
					if (!ParadisWorktreeService.isMissingError(error)) {
						complete = false;
					}
				}
				return undefined;
			});
			result.push(...scanned.filter((worktree): worktree is IParadisWorktree => worktree !== undefined));
		} catch (error) {
			// .git/worktrees が存在しない (worktree なし)。それ以外は読めなかっただけ。
			// ただしリポジトリ自体（外付けの SSD が外れている等）や `.git` が見えないときも「無い」で返るので、
			// リポジトリと `.git` があると確かめられた回だけ「worktree なし」と読む（でないと既知の worktree が
			// 全部「消えた」ことになり、片付けで一覧から外れる）
			if (!ParadisWorktreeService.isMissingError(error)
				|| await this.probeExists(repository.uri) !== true
				|| await this.probeExists(joinPath(repository.uri, '.git')) !== true) {
				complete = false;
			}
		}
		return { worktrees: result, complete, registeredWithoutFolder, unresolvedRegistrations };
	}

	private loadKnown(): ISerializedKnownWorktree[] {
		const raw = this.storageService.get(ParadisWorktreeService.KNOWN_WORKTREES_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return [];
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				return [];
			}
			// 作成元は台帳を手で書き換えても外のブラウザで開く URL になるので、読むときに確かめ直す
			return parsed.map((entry: ISerializedKnownWorktree) => {
				if (entry?.origin === undefined) {
					return entry;
				}
				const origin = paradisParseWorktreeOrigin(entry.origin);
				return { repositoryId: entry.repositoryId, path: entry.path, name: entry.name, ...(origin ? { origin } : {}) };
			});
		} catch {
			return [];
		}
	}

	private saveKnown(): void {
		this.storageService.store(ParadisWorktreeService.KNOWN_WORKTREES_STORAGE_KEY, JSON.stringify(this._known), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private loadOrder(): Map<string, string[]> {
		const raw = this.storageService.get(ParadisWorktreeService.WORKTREE_ORDER_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return new Map();
		}
		try {
			const parsed: Record<string, string[]> = JSON.parse(raw);
			return new Map(Object.entries(parsed));
		} catch {
			return new Map();
		}
	}

	private saveOrder(): void {
		this.storageService.store(ParadisWorktreeService.WORKTREE_ORDER_STORAGE_KEY, JSON.stringify(Object.fromEntries(this._order)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private savePinned(): void {
		const serialized = paradisSerializePinnedWorktreeKeys(this._pinned);
		if (serialized === undefined) {
			// 上限超過。既存の保存内容をそのまま残す (collapsed 状態の永続化と同じ方針)
			return;
		}
		this.storageService.store(PARADIS_PINNED_WORKTREES_STORAGE_KEY, serialized, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** 一覧から消えたリポジトリ/worktree のピン留めを落とす (到達不能なキーの蓄積を防ぐ)。 */
	private pruneStalePinned(): void {
		const live = new Set<string>();
		for (const [repositoryId, worktrees] of this._worktrees) {
			live.add(repositoryId);
			for (const worktree of worktrees) {
				live.add(paradisWorktreeStateKey(worktree.uri));
			}
		}
		if (paradisRemoveStaleIds(this._pinned, live)) {
			this.savePinned();
		}
	}
}
