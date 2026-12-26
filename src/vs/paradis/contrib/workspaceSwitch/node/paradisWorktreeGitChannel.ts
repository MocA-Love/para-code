/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// git worktree 操作（worktree add / ブランチ列挙）を実行するサービスと IPC チャネル。
// shared process と REH（接続先）の両方に同じチャネルを生やしてあり、workbench からは
// electron-browser/paradisWorktreeGitChannelClient.ts 経由で「そのリポジトリがあるマシン」へ
// 繋ぐ。実装方式は platform/git/node/localGitService.ts（upstream の低レベル git 実行）と
// 同じ execFile('git', ...) 直叩き。upstream サービスの改変を避けるため fork 側に独立させている。

import * as cp from 'child_process';
import { constants as fsConstants, promises as fs } from 'fs';
import { homedir } from 'os';
import { raceTimeout } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { basename, dirname, isAbsolute, join } from '../../../../base/common/path.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IPCServer, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Promises } from '../../../../base/node/pfs.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { NativeParsedArgs } from '../../../../platform/environment/common/argv.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { createParadisShellEnvResolver, ParadisCachedShellEnv, ParadisRawShellEnvResolver } from '../../../../platform/shell/node/paradisCachedShellEnv.js';
import { localize } from '../../../../nls.js';
import { paradisGrantClaudeWorktreeTrust, paradisReadClaudeTrustMarker, paradisRevokeClaudeWorktreeTrust } from './paradisClaudeFolderTrust.js';
import { paradisGrantCodexWorktreeTrust, paradisReadCodexTrustMarker, paradisRevokeCodexWorktreeTrust } from './paradisCodexFolderTrust.js';
import { paradisCodexConfigHomes } from '../../agentBrowser/node/paradisAgentHome.js';
import { reportParadisShellEnvDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisGithubCallResource, paradisGithubCallSiteFromArgs, paradisGithubResourceFromArgs, paradisIsGithubNoPullRequestMessage, paradisIsGithubRateLimitMessage, paradisRecordGithubCall, paradisRedactHomePath } from '../../githubMetrics/common/paradisGithubMetrics.js';
import { paradisGithubRateLimitPause, ParadisGithubRateLimitPause } from '../../githubMetrics/common/paradisGithubRateLimitPause.js';
import { ParadisGithubLookupQueue } from './paradisGithubLookupQueue.js';
import { PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS, PARADIS_GITHUB_CLOSED_ISSUE_MAX_AGE_MS, paradisCoerceGithubStatusMaxAge, ParadisGithubLookupCache } from '../common/paradisGithubLookupCache.js';
import { IParadisAddWorktreeRequest, IParadisDiffStat, IParadisGitBranches, paradisSanitizeBranchName, ParadisDiffStatFailure, IParadisPrStatus, IParadisRemoveWorktreeRequest, IParadisRemoveWorktreeResult, IParadisForceDeleteBranchesRequest, IParadisForceDeleteBranchesResult, IParadisRunLifecycleScriptRequest, IParadisWorktreeGitCommandResult, IParadisWorktreeLockInfo, IParadisWorktreeLockQuery, paradisFindWorktreeLock, paradisParseGhPrStatus, paradisParseWorktreeListPorcelain, paradisWorktreeListOverlaps, PARADIS_WORKTREE_GIT_CHANNEL } from '../common/paradisWorktreeCreate.js';
import { IParadisGithubReferenceInfo, IParadisIssueStatus, IParadisIssueStatusesResult, PARADIS_GITHUB_REFERENCE_QUERY, ParadisGithubReferenceLookup, paradisClassifyGithubReferenceFailure, paradisGithubReferenceKey, paradisParseGhIssueStatus, paradisParseGithubReferenceResponse, paradisParseGithubReferenceUrl, paradisParseGithubRemoteRepository, paradisParseIssueUrl } from '../../../common/paradisIssueDetection.js';
import { IParadisCloneProgressEvent, IParadisCloneRepositoryRequest, paradisCloneOverallPercent, paradisParseCloneProgressLine, paradisRedactCloneLogText } from '../common/paradisRepositoryClone.js';
import { paradisResolveLifecycleTimeoutMinutes } from '../common/paradisWorkspaceLifecycle.js';
import { IParadisFindGeneratedOutputsRequest, IParadisGeneratedOutputCandidate, IParadisRemoveGeneratedOutputsRequest, IParadisRemoveGeneratedOutputsResult, PARADIS_GENERATED_OUTPUT_MIN_AGE_DAYS } from '../common/paradisWorktreeGeneratedCleanup.js';
import { IParadisGeneratedCleanupHost, paradisFindGeneratedOutputs, paradisRemoveGeneratedOutputs } from './paradisWorktreeGeneratedCleanup.js';
import { IParadisCopyWorktreeIncludesRequest, IParadisWorktreeIncludeResult } from '../common/paradisWorktreeInclude.js';
import { IParadisAddBranchWorktreeRequest, IParadisAddBranchWorktreeResult, IParadisBranchCandidates, IParadisExistingBranchState, paradisExistingBranchSyncAllowed, paradisParseBranchRefs, paradisParseWorktreeBranchUse, paradisPlanExistingBranch, paradisWorktreeBranchArgs } from '../common/paradisWorktreeExistingBranch.js';
import { PARADIS_FORK_PULL_REQUEST_BRANCH_KEY, PARADIS_FORK_WORKTREE_MARKER_FILE, paradisGitMayRunHooks, paradisGitWithoutHooksArgs } from '../../../common/paradisForkWorktreeHooks.js';
import { ParadisConfiguredHooks, paradisInspectForkWorktreeGit } from '../../../node/paradisForkWorktreeGit.js';
import { IParadisWorktreeLinkRecord, PARADIS_WORKTREE_LINK_RECORD_FILE, paradisLiveRecordedWorktreeLinkPaths, paradisMaterializeWorktreeIncludes, paradisReadWorktreeIncludeDeclarations, paradisRestoreWorktreeLinks, paradisUnlinkRecordedWorktreeLinks } from './paradisWorktreeIncludeCopy.js';
import { PARADIS_GIT_NETWORK_SUBCOMMANDS, paradisRestrictedGitArgsError } from '../common/paradisGitRestrictedArgs.js';
import { PARADIS_PR_DETAIL_FIELDS, PARADIS_PR_FAILED_LOG_JOBS, ParadisPullRequestLookup, paradisParseGhPullRequestDetail, paradisPickMergeMethod, paradisTailFailedJobLog } from '../../mobileRelay/common/paradisMobilePullRequest.js';
import { PARADIS_PROJECT_ROOT_ENV_VAR } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { getWslExePath } from '../../../../platform/agentHost/node/wslRemoteAgentHostHelpers.js';
import { ParadisCommandArgument, paradisBuildWslInvocationArgs, paradisMergeWslEnvNames, paradisParseWslLoginPath, paradisParseWslUncPath, paradisPlanWslCommand, paradisWslLoginPathProbeArgs, paradisWslPathArg } from '../../../common/paradisWslPath.js';

/**
 * setup/teardown スクリプトの最長実行時間。スクリプトはユーザー任意のシェルコマンドのため、
 * 終了しないコマンド（対話待ち・フォアグラウンドの dev サーバー等の書き間違い）が混ざると
 * 呼び出し元の worktree 作成/削除フローが永久に完了しなくなる。上限で強制打ち切りする。
 *
 * 既定値と範囲は paradisResolveLifecycleTimeoutMinutes が持つ。リポジトリの .paracode.json が
 * setupTimeoutMinutes / teardownTimeoutMinutes を指定していればそちらを使う（イメージや
 * ボリュームまで落とす `docker compose down --rmi all --volumes` のように、既定では
 * 足りない後片付けがあるため）。
 */
function paradisLifecycleScriptTimeoutMs(request: IParadisRunLifecycleScriptRequest<string>): number {
	return paradisResolveLifecycleTimeoutMinutes(request.timeoutMinutes) * 60_000;
}

/** setup/teardown スクリプトの stdout/stderr 上限。超過時は打ち切ってエラーにする。 */
const PARADIS_LIFECYCLE_SCRIPT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * git clone の無進捗タイムアウト。総時間ではなく「stderr の進捗出力が途絶えてから」の時間で
 * 打ち切る (巨大リポジトリの正常な長時間クローンは進捗が出続けるので誤爆しない)。
 * ネットワークストール等で close が永久に来ないケースの保険。
 */
const PARADIS_CLONE_IDLE_TIMEOUT_MS = 5 * 60_000;

/** SIGTERM で終わらなかった clone を強制終了するまでの待ち時間。 */
const PARADIS_CLONE_KILL_GRACE_MS = 5_000;

/**
 * clone を始めた相手を見分ける印。
 *
 * IPC のチャネルは呼び出しごとに接続の `ctx` を渡してくる。`ctx` は接続の間ずっと同じ値
 * （同じオブジェクト）なので、そのまま「誰が始めたか」の印として使える。REH では
 * `RemoteAgentConnectionContext`、shared process ではクライアント ID の文字列。
 */
export type ParadisCloneOwner = object | string;

/** 走行中の clone 1本ぶん。 */
interface IParadisRunningClone {
	readonly child: cp.ChildProcess;
	/** この clone を始めた接続。接続が消えたときに、その接続のぶんだけを畳むのに使う。 */
	readonly owner: ParadisCloneOwner | undefined;
	canceled: boolean;
	/** SIGTERM で終わらなかったときの保険。先に終わったら引き取る。 */
	killTimer: Timeout | undefined;
}

/**
 * gh が見つからないと判断してから、次に試すまでの待ち時間。恒久的に諦めないのは、
 * ユーザーが gh を入れた直後にアプリ全体の再起動を強いないため（shared process は
 * アプリ寿命なので、ウィンドウの再読み込みでは状態が消えない）。
 */
const PARADIS_GH_UNAVAILABLE_RETRY_MS = 10 * 60_000;

/**
 * 1回の getIssueStatuses 呼び出しで解決する Issue の上限。gh issue view は番号ごとに1本
 * 実行するため、対話から大量のURLが検出された回でもレート枠を食い潰さないよう先着で丸める。
 */
const PARADIS_ISSUE_STATUS_LOOKUPS_PER_CALL = 8;

/**
 * 「新しいスペース」の指示に貼った Issue・PR を使い回す時間。打ち直すたび・下書きを開き直すたびに gh を呼ばないための短い時間で、
 * 題名の変更は次に貼ったときに拾えれば足りる。
 */
const PARADIS_GITHUB_REFERENCE_MAX_AGE_MS = 60_000;

/** gh の 1 回の時間切れ（既定）。過ぎたら SIGKILL で止める。 */
const PARADIS_GH_TIMEOUT_MS = 15_000;

/**
 * 見ていないスペースの PR を同時に問い合わせる数。64 本の `gh pr view` の測定（2026-12-23、2 回）で、一度に全部だと呼ぶ側が
 * 1.4〜2.4 秒止まり、8 本なら 0.1 秒以内で全体は 4.5〜6.4 秒だった。12 本にすると、止まる時間が 0.2〜0.4 秒に延びた。
 */
const PARADIS_GH_BACKGROUND_CONCURRENCY = 8;

/** PR の状態を使い回すキー（作業ツリーのパスと今のブランチ）。 */
function paradisPrStatusCacheKey(worktreePath: string, branch: string): string {
	return `${worktreePath}\n${branch}`;
}

/** 使い回す PR・Issue の件数の上限（worktree と Issue の数に対して十分大きく）。 */
const PARADIS_GITHUB_STATUS_CACHE_MAX_ENTRIES = 1000;

/** 印を読めなかったとき（fork のものとして扱う）の値。子のブランチへもこの値で引き継ぐ。 */
const FORK_PULL_REQUEST_UNKNOWN = 'unknown';

/**
 * git 実行の上限時間。WSL へ振り分けるようになって初めて必要になった。停止中のディストロへ
 * 最初の1本を打つと VM の起動を待つことになり、`/etc/wsl.conf` の boot.command 次第では
 * そのまま返ってこない。呼び出し側（Workspaces ビュー）は単一の in-flight ガードで守られて
 * いるため、1本詰まると diff も PR もアプリを再起動するまで止まる。
 */
const PARADIS_WSL_COMMAND_TIMEOUT_MS = 30_000;

/**
 * モバイルからの push / fetch / pull と commit（フックが動く）の上限時間。大きなリポジトリの push や、
 * lint・テストを走らせる pre-commit は 30 秒を超えることがある（Orca W2-15）。
 */
const PARADIS_GIT_LONG_COMMAND_TIMEOUT_MS = 120_000;

/**
 * `git worktree remove` の上限時間。作業ツリーを消すのは git 自身なので、node_modules のような
 * 何十万ものファイルがあると 30 秒（{@link PARADIS_WSL_COMMAND_TIMEOUT_MS}）では終わらない。
 * 打ち切ると途中まで消えた状態で止まり、押すたびに 30 秒分しか進まなかった。
 */
const PARADIS_WORKTREE_REMOVE_TIMEOUT_MS = 10 * 60_000;
/** Claude Code・Codex の信頼の書き込み・取り消しを待つ上限（それぞれ）。超えたら待たずに進む（書き込みは裏で続く）。 */
const PARADIS_AGENT_TRUST_TIMEOUT_MS = 5_000;

/** 時間切れの SIGTERM の後、SIGKILL するまでの猶予（git が index.lock を片付ける時間）。 */
const PARADIS_GIT_KILL_GRACE_MS = 5_000;

/** 控えたインデックスを捨てるまでの時間（コミットの待ち時間より十分長く）。 */
const PARADIS_INDEX_BACKUP_TTL_MS = 10 * 60_000;

/** runGit が集める出力の上限（標準出力と標準エラーの合計、文字）。 */
const PARADIS_RUN_GIT_MAX_OUTPUT = 4 * 1024 * 1024;

/** 控えのファイル名の印（`index.paradis-mobile-<uuid>`）。 */
const PARADIS_INDEX_BACKUP_INFIX = '.paradis-mobile-';

/** 戻すときに `index.lock` の取得をやり直す時間と間隔。 */
const PARADIS_INDEX_LOCK_RETRY_MS = 1_500;
const PARADIS_INDEX_LOCK_RETRY_INTERVAL_MS = 100;

/**
 * 子プロセスを止める。`group` なら（detached で起動した）プロセスグループごと止め、フックの孫プロセスも残さない。
 */
function paradisKillProcessTree(child: cp.ChildProcess | undefined, signal: NodeJS.Signals, group: boolean): void {
	const pid = child?.pid;
	if (group && typeof pid === 'number') {
		try {
			process.kill(-pid, signal);
			return;
		} catch {
			// グループが既に無い。子だけを止めてみる
		}
	}
	try {
		child?.kill?.(signal);
	} catch {
		// 既に終わっている
	}
}

/**
 * シェルが「そんなコマンドは無い」で終わるときの終了コード。WSL へ振り分けた実行では
 * 実行ファイル不在が spawn の ENOENT ではなくこの終了コードとして現れる（起動しているのは
 * 必ず存在する wsl.exe のため）。
 */
const PARADIS_SHELL_COMMAND_NOT_FOUND_EXIT_CODE = 127;

/**
 * 子プロセスの失敗を読める1行にする。
 *
 * wsl.exe 自身が出すメッセージ（ディストロが無い等）は UTF-16LE のことがあり、utf8 として
 * 読むとヌル混じりになる。ここで落とさないと、そのままエラーダイアログへ出てしまう。
 * `WSL_UTF8=1` で解決しないのは、それが子プロセスの出力まで再エンコードしてしまい、
 * gh が返す JSON を壊し得るため（同じ判断が wslRemoteAgentHostService.ts にもある）。
 */
function paradisReadableChildError(stderr: string | undefined, error: Error, viaWsl: boolean): string {
	const cleaned = viaWsl ? stderr?.replace(/\0/g, '') : stderr;
	return cleaned?.trim() || error.message;
}

/** git が使い方の誤りで終わるときの終了コード。git 管理外のフォルダーで `git diff HEAD` を打つと `--no-index` の扱いになり、これで終わる。 */
const PARADIS_GIT_USAGE_EXIT_CODE = 129;

/** `exec` が失敗したときに投げるエラー。差分の失敗の種類を見分けるため、終了コードとタイムアウトの別を持つ。 */
class ParadisGitExecError extends Error {
	constructor(
		message: string,
		/** git の終了コード。起動できなかったとき（ENOENT など）は undefined。 */
		readonly exitCode: number | undefined,
		/** タイムアウトで止めたか。 */
		readonly killed: boolean,
	) {
		super(message);
	}
}

/**
 * `git diff HEAD` の失敗の種類を決める。git のメッセージは利用者の言語で変わるので、文字列では見ない。
 * タイムアウトは一時的な失敗。終了コード 129 は git 管理外のフォルダー。それ以外はパスが無ければ `missing`、
 * あれば `other`（HEAD の無いリポジトリの 128 など）。
 */
export function paradisClassifyDiffStatFailure(failure: { readonly exitCode: number | undefined; readonly killed: boolean; readonly pathExists: boolean }): ParadisDiffStatFailure {
	if (failure.killed) {
		return 'other';
	}
	if (failure.exitCode === PARADIS_GIT_USAGE_EXIT_CODE) {
		return 'notRepository';
	}
	return failure.pathExists ? 'other' : 'missing';
}

/** 既存のブランチの名前として受け付けるか（git のオプションに読まれない・ref として正しい形）。違えば投げる。 */
function paradisCheckExistingBranchName(branch: unknown): asserts branch is string {
	if (typeof branch !== 'string' || branch.length === 0 || branch.length > 255 || branch.startsWith('-') || paradisSanitizeBranchName(branch) !== branch) {
		throw new Error(`Invalid argument: ${String(branch)}`);
	}
}

export class ParadisWorktreeGitService {

	private readonly cachedShellEnv: ParadisCachedShellEnv;
	/** worktree のパスと今のブランチ → PR の状態（PR が無いことも undefined として持つ）。 */
	private readonly prStatusCache: ParadisGithubLookupCache<IParadisPrStatus | undefined>;
	/** 見ていないスペースの PR の問い合わせの列。枠は時間切れの少し後に必ず空ける。 */
	private readonly prStatusQueue = new ParadisGithubLookupQueue(PARADIS_GH_BACKGROUND_CONCURRENCY, PARADIS_GH_TIMEOUT_MS + 5_000);
	/** `owner/repo#number`（小文字）→ Issue の状態。 */
	private readonly issueStatusCache: ParadisGithubLookupCache<IParadisIssueStatus | undefined>;
	/** 実行名前空間と `owner/repo#number`（小文字）→ 指示に貼った Issue・PR。一覧のチップ用の上の 2 つとは別に持つ（形も寿命も違う）。 */
	private readonly referenceCache: ParadisGithubLookupCache<IParadisGithubReferenceInfo>;
	/** 同じ Issue・PR の取得が進行中なら相乗りする（失敗の理由も同じものを返す）。 */
	private readonly referenceLookups = new Map<string, Promise<ParadisGithubReferenceLookup>>();

	constructor(
		private readonly logService: ILogService,
		configurationService?: IConfigurationService,
		args?: NativeParsedArgs,
		private readonly execFile: typeof cp.execFile = cp.execFile,
		shellEnvResolver?: ParadisRawShellEnvResolver,
		/** WSL への振り分けを行うか。既定はホスト OS 判定で、テストからのみ差し替える。 */
		private readonly isWindowsHost: boolean = isWindows,
		/** git clone の起動口。テストからのみ差し替える。 */
		private readonly spawn: typeof cp.spawn = cp.spawn,
		/** runGit の待ち時間（通常・長い操作・SIGTERM から SIGKILL までの猶予）。テストからのみ差し替える。 */
		private readonly gitTimeouts: { readonly short: number; readonly long: number; readonly grace: number } = { short: PARADIS_WSL_COMMAND_TIMEOUT_MS, long: PARADIS_GIT_LONG_COMMAND_TIMEOUT_MS, grace: PARADIS_GIT_KILL_GRACE_MS },
		/** 枠を使い切ったときに定期の PR・Issue の取得を止める台帳。テストからのみ差し替える。 */
		private readonly rateLimitPause: ParadisGithubRateLimitPause = paradisGithubRateLimitPause(),
		/** PR・Issue の状態を使い回す時間の基準になる時計。テストからのみ差し替える。 */
		now: () => number = Date.now,
		/** フォルダの信頼を書く Codex のホーム（config.toml の親）。テストからのみ差し替える（本物の ~/.codex* を読ませない）。 */
		private readonly codexTrustHomes: () => readonly string[] = () => paradisCodexConfigHomes(),
	) {
		this.prStatusCache = new ParadisGithubLookupCache<IParadisPrStatus | undefined>(PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS, PARADIS_GITHUB_STATUS_CACHE_MAX_ENTRIES, undefined, now);
		// 閉じた Issue はめったに変わらないので、開いているものより長く（数時間）使い回す
		this.issueStatusCache = new ParadisGithubLookupCache<IParadisIssueStatus | undefined>(PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS, PARADIS_GITHUB_STATUS_CACHE_MAX_ENTRIES, status => status?.state === 'closed' ? PARADIS_GITHUB_CLOSED_ISSUE_MAX_AGE_MS : undefined, now);
		this.referenceCache = new ParadisGithubLookupCache<IParadisGithubReferenceInfo>(PARADIS_GITHUB_REFERENCE_MAX_AGE_MS, PARADIS_GITHUB_STATUS_CACHE_MAX_ENTRIES, undefined, now);
		this.cachedShellEnv = new ParadisCachedShellEnv(
			logService,
			'ParadisWorktreeGit',
			shellEnvResolver ?? createParadisShellEnvResolver(logService, configurationService, args),
			Date.now,
			reportParadisShellEnvDiagnosticError,
		);
	}

	/** ディストロごとの、ログインシェルが組み立てた PATH（1プロセスにつき1回だけ取得する）。 */
	private readonly wslLoginPaths = new Map<string, Promise<string | undefined>>();

	/**
	 * ログインシェルの PATH を取り出す。`~/.local/bin`・mise・Linuxbrew などプロファイルで
	 * PATH に足す場所へ git / gh を入れている構成では、これが無いと「ターミナルでは動くのに
	 * 見つからない」になる。取得できなくても致命的ではない（既定の PATH で続行する）。
	 */
	private probeWslLoginPath(distro: string): Promise<string | undefined> {
		const cached = this.wslLoginPaths.get(distro);
		if (cached !== undefined) {
			return cached;
		}
		const probe = new Promise<string | undefined>(resolve => {
			this.execFile(getWslExePath(), paradisWslLoginPathProbeArgs(distro), { encoding: 'utf8', timeout: PARADIS_WSL_COMMAND_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true }, (err, stdout) => {
				const value = err ? undefined : paradisParseWslLoginPath(stdout);
				if (value === undefined) {
					this.logService.trace(`[ParadisWorktreeGit] could not read the login PATH of WSL distro ${distro}; falling back to the default one`);
				}
				resolve(value);
			});
		});
		this.wslLoginPaths.set(distro, probe);
		return probe;
	}

	/**
	 * 対象パスが WSL 名前空間（`\\wsl.localhost\<distro>\...`）なら、実行をディストロの中へ移す。
	 * リポジトリの実体が WSL 側にある場合、Windows 側に git / gh が入っている保証は無く、仮に
	 * 入っていても 9p 越しの実行になり所有者チェック（safe.directory）にも掛かりやすい。
	 *
	 * `envNamesForWsl` に挙げた変数だけが `WSLENV` 経由でディストロの中へ渡る。
	 */
	private async resolveInvocation(command: string, args: readonly ParadisCommandArgument[], cwd: string | undefined, envNamesForWsl: readonly string[], env: NodeJS.ProcessEnv):
		Promise<{ readonly file: string; readonly args: string[]; readonly cwd: string | undefined; readonly env: NodeJS.ProcessEnv; readonly viaWsl: boolean }> {
		const plan = paradisPlanWslCommand(args, cwd);
		if (plan.kind === 'conflict') {
			throw new Error(`Cannot run ${command} across the Windows and WSL namespaces: ${plan.detail}`);
		}
		if (plan.kind === 'local' || !this.isWindowsHost) {
			return { file: command, args: plan.kind === 'local' ? [...plan.args] : args.map(arg => typeof arg === 'string' ? arg : arg.paradisPath), cwd, env, viaWsl: false };
		}
		return {
			file: getWslExePath(),
			args: paradisBuildWslInvocationArgs(plan, command, await this.probeWslLoginPath(plan.distro)),
			// ディストロの中での作業ディレクトリは挟んだ `sh -c` の cd で入る。wsl.exe 自身の
			// cwd は触らない（UNC を cwd にすると Windows 側で扱えないプロセスがある）。
			cwd: undefined,
			env: { ...env, WSLENV: paradisMergeWslEnvNames(env.WSLENV, envNamesForWsl) },
			viaWsl: true,
		};
	}

	/** 実行名前空間の識別子。ローカルは空文字、WSL はディストロごとに分ける。 */
	private executionNamespaceKey(path: string): string {
		const location = this.isWindowsHost ? paradisParseWslUncPath(path) : undefined;
		return location === undefined ? '' : `wsl:${location.distro.toLowerCase()}`;
	}

	/**
	 * git を実行する。`quiet` は定期の見回り（差分・PR のチップのブランチの取得）向けで、失敗を warn ではなく trace に出す。
	 * 消えた worktree や git 管理外のフォルダーは見回りのたびに失敗し、ログを埋めるため。利用者の操作の失敗は warn のまま残す。
	 */
	private async exec(gitArgs: ParadisCommandArgument[], cwd?: string, options?: { /** true なら、`-C` のフォルダによらず hook を使わせない（これから作る・消すワークツリーのため）。 */ readonly withoutHooks?: boolean; readonly quiet?: boolean; readonly timeout?: number; /** 標準入力へ渡して閉じる文字列（`--stdin` を取るコマンド向け）。 */ readonly input?: string }): Promise<string> {
		const env = await this.cachedShellEnv.getEnv();
		const args = await this.withHookPolicy(gitArgs, options?.withoutHooks === true);
		const invocation = await this.resolveInvocation('git', args, cwd, ['GIT_TERMINAL_PROMPT'], { ...env, GIT_TERMINAL_PROMPT: '0' });
		const label = invocation.viaWsl ? `git (in WSL) ${invocation.args.join(' ')}` : `git ${invocation.args.join(' ')}`;
		return new Promise<string>((resolve, reject) => {
			// タイムアウトは WSL 対応で必須になった。停止中のディストロへ最初の1本を打つと VM の
			// 起動を待たされ、`/etc/wsl.conf` の boot.command 次第では返ってこない。呼び出し側は
			// 単一の in-flight ガードで守られているので、1本詰まると以降のポーリングが全部止まる。
			const child = this.execFile(invocation.file, invocation.args, { cwd: invocation.cwd, encoding: 'utf8', timeout: options?.timeout ?? PARADIS_WSL_COMMAND_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true, env: invocation.env }, (err, stdout, stderr) => {
				if (err) {
					const detail = paradisReadableChildError(stderr, err, invocation.viaWsl);
					if (options?.quiet) {
						this.logService.trace(`[ParadisWorktreeGit] ${label} failed: ${detail}`);
					} else {
						this.logService.warn(`[ParadisWorktreeGit] ${label} failed: ${detail}`);
					}
					reject(new ParadisGitExecError(detail, typeof err.code === 'number' ? err.code : undefined, err.killed === true));
				} else {
					resolve(stdout);
				}
			});
			if (options?.input !== undefined) {
				// git が読む前に終わる（起動できない・時間切れ）と書き込みが EPIPE になる。失敗は上の callback で伝わる
				child.stdin?.on('error', () => { });
				child.stdin?.end(options.input);
			}
		});
	}

	/** 設定にある hook の名前（fork から来た PR のワークツリーで git を動かすときだけ読む）。 */
	private readonly configuredHooks = new ParadisConfiguredHooks((path, args) => this.exec(['-C', paradisWslPathArg(path), ...args], undefined, { quiet: true }));

	/**
	 * fork から来た PR のコードに触れる git に、hook を使わせない指定を足す（`-C <フォルダ>` の直後）。ほかのワークツリーでは
	 * 何も足さず、hook は今までどおり動く。
	 */
	private async withHookPolicy(args: ParadisCommandArgument[], withoutHooks: boolean): Promise<ParadisCommandArgument[]> {
		const [flag, target, ...rest] = args;
		if (flag !== '-C' || target === undefined || !paradisGitMayRunHooks(rest)) {
			return args;
		}
		const path = typeof target === 'string' ? target : target.paradisPath;
		return withoutHooks || await this.touchesForkPullRequest(path, rest.map(arg => typeof arg === 'string' ? arg : arg.paradisPath))
			? [flag, target, ...paradisGitWithoutHooksArgs(await this.configuredHooks.names(path)), ...rest]
			: args;
	}

	/** `path` で動く git が、fork から来た PR のコードに触れるか。ブランチの印だけで分かったときは、ワークツリーの印も書く。 */
	private async touchesForkPullRequest(path: string, args: readonly string[]): Promise<boolean> {
		const inspect = paradisInspectForkWorktreeGit(path, args, {
			run: (gitDir, gitArgs) => this.readGit(gitDir, [...gitArgs]),
			isExitCodeOne: error => error instanceof ParadisGitExecError && error.exitCode === 1,
			toHostPath: (root, gitPath) => this.gitPathToHost(root, gitPath),
		});
		const result = this.isWindowsHost && paradisParseWslUncPath(path) !== undefined
			// 停止中のディストロのファイルは、いつまでも読めないことがある（git と同じ時間で打ち切る）
			? await raceTimeout(inspect, PARADIS_WSL_COMMAND_TIMEOUT_MS) ?? { foreign: true }
			: await inspect;
		if (result.missingMarker !== undefined) {
			await this.writeForkWorktreeMarker(result.missingMarker.gitDir, result.missingMarker.pullRequest);
		}
		return result.foreign;
	}

	/** ワークツリーの管理フォルダーに、fork から来た PR のものだという印を残す（中でブランチを切り替えても分かるように）。 */
	private async writeForkWorktreeMarker(gitDir: string, pullRequest: string): Promise<void> {
		if (pullRequest === FORK_PULL_REQUEST_UNKNOWN) {
			// ブランチの印を読めなかっただけ。自分のブランチかもしれないので、消えない印は残さない
			return;
		}
		try {
			await fs.writeFile(join(gitDir, PARADIS_FORK_WORKTREE_MARKER_FILE), `${pullRequest}\n`);
		} catch (error) {
			// ブランチの印があるので、そのブランチにいる間は見分けられる
			this.logService.warn('[ParadisWorktreeGit] could not mark the worktree as coming from a fork pull request', String(error));
		}
	}

	// push / fetch / pull（Orca W2-15 のスマホからの同期）は、許すオプションだけを列挙した追加の検査に掛ける
	// （paradisRestrictedGitArgsError）。強制 push（`--force` 系・`-f`・`+refspec`）とリモートのブランチの削除はそこで弾く。
	// `write-tree` はスマホからのコミットが失敗したとき、フックの間に PC でステージが変わったかを確かめるのに使う
	// （ツリーのオブジェクトを 1 つ書くだけで、作業ツリーや参照は変えない）。
	private static readonly RUN_GIT_ALLOWED_SUBCOMMANDS: ReadonlySet<string> = new Set(['status', 'diff', 'add', 'commit', 'log', 'rev-parse', 'branch', 'restore', 'remote', 'show', 'push', 'fetch', 'pull', 'write-tree']);
	// 外部コマンド実行やリポジトリ差し替えに繋がるオプションを拒否する。`-C`/`-c` は自前で
	// 先頭に足すので、呼び出し元が渡す args の側からは常に禁止する。`--output` は diff/log/show が
	// 受け付け、値に任意パスを渡せば任意ファイル書き込みに使える。
	// 既知の誤検出: このチェックは args 全体（オプションの「値」を含む）に掛かるため、例えば
	// `git commit -m` のメッセージがたまたま `--output=...` で始まると拒否される（git 自体は
	// `-m` の直後を常に値として扱うので危険はないが、区別せず一律拒否している）。安全側に倒した
	// 割り切りで、実害は「稀に操作が失敗してエラーが返る」程度（任意コマンド実行にはならない）。
	private static readonly RUN_GIT_FORBIDDEN_ARGUMENT = /^--(upload-pack|receive-pack|exec|git-dir|work-tree|config-env|output)\b|^-c$|^-C$/;

	/**
	 * モバイル中継・ソース管理タブ用の、許可リストで制限した任意 git サブコマンド実行。
	 * `exec` と異なり例外を投げず、常に exit code を含めて返す（呼び出し側が判定するため）。
	 *
	 * ここでのチェックはサブコマンドと危険なオプションの許可/禁止だけで、`args` の値
	 * （コミットハッシュ・ブランチ名等）の形式検証はしない。`git show <hash>` に不正な rev
	 * を渡してもコマンドとしては安全（任意コマンド実行にはならない）だが、呼び出し元が
	 * 意味のある値かどうかは呼び出し元の責任で確認すること（このチャネルの利用者が増えるたびに
	 * 個々の呼び出し元で検証すること — 例: 40桁以内の16進に絞る等）。
	 */
	async runGit(repoPath: string, args: readonly string[]): Promise<IParadisWorktreeGitCommandResult> {
		if (args.length === 0 || !ParadisWorktreeGitService.RUN_GIT_ALLOWED_SUBCOMMANDS.has(args[0])) {
			throw new Error(`ParadisWorktreeGit: git subcommand not allowed: ${args[0] ?? '(none)'}`);
		}
		for (const arg of args) {
			if (ParadisWorktreeGitService.RUN_GIT_FORBIDDEN_ARGUMENT.test(arg)) {
				throw new Error(`ParadisWorktreeGit: git argument not allowed: ${arg}`);
			}
		}
		const restricted = paradisRestrictedGitArgsError(args);
		if (restricted !== undefined) {
			throw new Error(`ParadisWorktreeGit: ${restricted}`);
		}
		const env = await this.cachedShellEnv.getEnv();
		// core.quotepath=false: 既定では非ASCIIパスが八進エスケープ+引用符("\345...")で出力され、
		// モバイルのソース管理タブで文字化け表示になるため無効化する。
		const gitArgs = await this.withHookPolicy(['-C', paradisWslPathArg(repoPath), '-c', 'core.quotepath=false', ...args], false);
		// GCM_INTERACTIVE=never: Git Credential Manager が PC の画面に認証のウィンドウを出して、誰もいない PC で
		// push / fetch を待たせ続けないようにする（端末の問い合わせは GIT_TERMINAL_PROMPT=0 で止めている）
		const invocation = await this.resolveInvocation('git', gitArgs, undefined, ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE'], { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
		// リモートとの通信とコミットのフック（lint やテストを走らせる pre-commit）は 30 秒では終わらないことがある
		const timeout = PARADIS_GIT_NETWORK_SUBCOMMANDS.has(args[0]) || args[0] === 'commit' ? this.gitTimeouts.long : this.gitTimeouts.short;
		// 時間切れは execFile の timeout（子の git だけを SIGKILL する）に任せない。SIGKILL だと git が index.lock を
		// 消せず、フックが起こした孫プロセス（lint・テスト・post-commit の sleep）も残る。execFile は `detached` を spawn へ
		// 渡さないのでプロセスグループも作られない。POSIX では spawn の `detached: true` で git を新しいプロセスグループの
		// 先頭にし、グループごと SIGTERM → 猶予の後 SIGKILL で止める（Windows は子を止めるだけ）
		const result = await this.spawnGitWithTimeout(invocation, timeout, !this.isWindowsHost);
		if (!result.timedOut) {
			return { code: result.code, stdout: result.stdout, stderr: result.stderr };
		}
		// 時間切れで止めたことと、ロックが残ったかを、呼び出し側（失敗の要約）が見分けられるように出力へ足す
		const lockRemains = await this.gitIndexHostPath(repoPath).then(async index => index !== undefined && await Promises.exists(`${index}.lock`), () => false);
		return {
			code: result.code === 0 ? 1 : result.code,
			stdout: result.stdout,
			stderr: `${result.stderr}\nParadisWorktreeGit: timed out after ${timeout / 1000}s${lockRemains ? '\nParadisWorktreeGit: index.lock remains' : ''}`,
		};
	}

	/**
	 * git を spawn し、出力を集め（合わせて {@link PARADIS_RUN_GIT_MAX_OUTPUT} 字まで）、時間切れならプロセスグループごと
	 * 止める。時間切れの後は、孫プロセスが出力のパイプを握ったままでも、子が終わるか SIGKILL の猶予が過ぎた時点で返す
	 * （応答は上限＋猶予の 2 倍までで返る）。
	 */
	private spawnGitWithTimeout(invocation: { readonly file: string; readonly args: readonly string[]; readonly cwd: string | undefined; readonly env: NodeJS.ProcessEnv }, timeout: number, ownGroup: boolean): Promise<IParadisWorktreeGitCommandResult & { readonly timedOut: boolean }> {
		return new Promise(resolve => {
			const stdout: string[] = [];
			const stderr: string[] = [];
			const timers: { main?: Timeout; kill?: Timeout; final?: Timeout } = {};
			let size = 0;
			let overflow = false;
			let timedOut = false;
			let settled = false;
			let child: cp.ChildProcess;
			const finish = (code: number, extra?: string) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timers.main);
				clearTimeout(timers.kill);
				clearTimeout(timers.final);
				child?.stdout?.destroy();
				child?.stderr?.destroy();
				resolve({ code, stdout: stdout.join(''), stderr: `${stderr.join('')}${overflow ? '\nParadisWorktreeGit: output exceeded the limit' : ''}${extra ?? ''}`, timedOut });
			};
			try {
				child = this.spawn(invocation.file, [...invocation.args], { cwd: invocation.cwd, env: invocation.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(ownGroup ? { detached: true } : {}) });
			} catch (error) {
				resolve({ code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), timedOut: false });
				return;
			}
			const collect = (sink: string[]) => (chunk: string | Buffer) => {
				const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
				if (overflow) {
					return;
				}
				size += text.length;
				if (size > PARADIS_RUN_GIT_MAX_OUTPUT) {
					overflow = true;
					paradisKillProcessTree(child, 'SIGTERM', ownGroup);
					return;
				}
				sink.push(text);
			};
			child.stdout?.setEncoding('utf8');
			child.stderr?.setEncoding('utf8');
			child.stdout?.on('data', collect(stdout));
			child.stderr?.on('data', collect(stderr));
			child.on('error', error => finish(1, `\n${error.message}`));
			// 普段は出力を読み切った `close` で返す。時間切れの後は `exit`（孫が出力のパイプを握っていても）で返す
			child.on('exit', (code) => {
				if (timedOut) {
					finish(typeof code === 'number' && code !== 0 ? code : 1);
				}
			});
			child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
			timers.main = setTimeout(() => {
				timedOut = true;
				paradisKillProcessTree(child, 'SIGTERM', ownGroup);
				timers.kill = setTimeout(() => {
					paradisKillProcessTree(child, 'SIGKILL', ownGroup);
					timers.final = setTimeout(() => finish(1), this.gitTimeouts.grace);
				}, this.gitTimeouts.grace);
			}, timeout);
		});
	}

	/**
	 * そのリポジトリ（worktree を含む）のインデックスのファイルを、このプロセスから触れるパスで返す。
	 * `--path-format=absolute`（git 2.31 以降）は使わず、`--git-path index` の相対パスをリポジトリのパスに繋ぐ
	 * （worktree では絶対パスが返る）。WSL のリポジトリは、ディストロの中のパスを UNC へ書き戻す。
	 */
	private async gitIndexHostPath(repoPath: string): Promise<string | undefined> {
		return this.gitHostPath(repoPath, 'index');
	}

	/** `git rev-parse --git-path <name>` のファイルを、このプロセスから触れるパスで返す（{@link gitIndexHostPath} と同じ規則）。 */
	private async gitHostPath(repoPath: string, name: string): Promise<string | undefined> {
		const indexPath = (await this.exec(['-C', paradisWslPathArg(repoPath), 'rev-parse', '--git-path', name])).trim();
		if (indexPath.length === 0) {
			return undefined;
		}
		return this.gitPathToHost(repoPath, indexPath);
	}

	/** git が書いたパス（`repoPath` からの相対か絶対）を、このプロセスから触れるパスにする。 */
	private gitPathToHost(repoPath: string, gitPath: string): string {
		const wsl = this.isWindowsHost ? paradisParseWslUncPath(repoPath) : undefined;
		if (wsl !== undefined) {
			const linuxPath = gitPath.startsWith('/') ? gitPath : `${wsl.linuxPath.replace(/\/+$/, '')}/${gitPath}`;
			return `\\\\${wsl.host}\\${wsl.distro}${linuxPath.replace(/\//g, '\\')}`;
		}
		return isAbsolute(gitPath) ? gitPath : join(repoPath, gitPath);
	}

	/** 控えたインデックス（token → 控えの場所と、控えたときの元の時刻）。コミットの間だけ持つので、古いものは捨てる。 */
	private readonly indexBackups = new Map<string, { readonly indexPath: string; readonly backupPath: string | undefined; readonly times: { readonly atime: Date; readonly mtime: Date } | undefined; readonly createdAt: number }>();

	/**
	 * インデックスのファイルをそのまま控える（モバイルの commitSafe が `git add -A` の前に呼ぶ。Orca W2-15 の Q114 A）。
	 * ツリー（write-tree / read-tree）で戻すと、sparse-checkout の skip-worktree や intent-to-add などの印が消えるため、
	 * ファイルごと控える。インデックスがまだ無ければ「無かった」ことを控える。
	 */
	async backupIndex(repoPath: string): Promise<{ readonly token: string }> {
		if (typeof repoPath !== 'string' || repoPath.length === 0) {
			throw new Error('invalid path');
		}
		const now = Date.now();
		for (const [token, entry] of this.indexBackups) {
			if (now - entry.createdAt > PARADIS_INDEX_BACKUP_TTL_MS) {
				this.indexBackups.delete(token);
			}
		}
		const indexPath = await this.gitIndexHostPath(repoPath);
		if (indexPath === undefined) {
			throw new Error('cannot locate the git index');
		}
		// 途中でプロセスが落ちるなどして残った古い控えを片付ける（このプロセスの台帳に無いものも含む）
		await this.removeStaleIndexBackups(indexPath, now);
		const token = generateUuid();
		const backupPath = `${indexPath}${PARADIS_INDEX_BACKUP_INFIX}${token}`;
		let existed = true;
		let times: { atime: Date; mtime: Date } | undefined;
		try {
			const stat = await fs.stat(indexPath);
			times = { atime: stat.atime, mtime: stat.mtime };
			await fs.copyFile(indexPath, backupPath, fsConstants.COPYFILE_EXCL);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || await Promises.exists(backupPath)) {
				throw error;
			}
			existed = false;
			times = undefined;
		}
		this.indexBackups.set(token, { indexPath, backupPath: existed ? backupPath : undefined, times, createdAt: now });
		return { token };
	}

	private async removeStaleIndexBackups(indexPath: string, now: number): Promise<void> {
		const prefix = `${basename(indexPath)}${PARADIS_INDEX_BACKUP_INFIX}`;
		const dir = dirname(indexPath);
		const names = await fs.readdir(dir).catch(() => [] as string[]);
		for (const name of names) {
			if (!name.startsWith(prefix)) {
				continue;
			}
			const path = join(dir, name);
			const stat = await fs.stat(path).catch(() => undefined);
			if (stat !== undefined && now - stat.mtimeMs > PARADIS_INDEX_BACKUP_TTL_MS) {
				await fs.rm(path, { force: true }).catch(() => undefined);
			}
		}
	}

	/**
	 * 控えたインデックスへ戻す。git と同じく `index.lock` を排他で作ってから差し替える。ほかの git がロックを
	 * 持っていれば短い間隔でやり直し、1.5 秒たっても取れなければ戻さずに `locked` を返す。戻したファイルの時刻は
	 * 控えたときの元の時刻にする（git の stat の情報と揃え、次の status で全ファイルを読み直させない）。
	 */
	async restoreIndex(repoPath: string, token: string): Promise<{ readonly restored: boolean; readonly reason?: 'locked' | 'gone' }> {
		const entry = typeof token === 'string' && /^[0-9a-f-]{36}$/.test(token) ? this.indexBackups.get(token) : undefined;
		if (entry === undefined || typeof repoPath !== 'string') {
			return { restored: false, reason: 'gone' };
		}
		const lockPath = `${entry.indexPath}.lock`;
		let lock: fs.FileHandle | undefined;
		const deadline = Date.now() + PARADIS_INDEX_LOCK_RETRY_MS;
		for (; ;) {
			try {
				lock = await fs.open(lockPath, 'wx');
				break;
			} catch {
				if (Date.now() >= deadline) {
					return { restored: false, reason: 'locked' };
				}
				await new Promise<void>(resolve => setTimeout(resolve, PARADIS_INDEX_LOCK_RETRY_INTERVAL_MS));
			}
		}
		try {
			if (entry.backupPath !== undefined) {
				await lock.writeFile(await fs.readFile(entry.backupPath));
				await lock.close();
				if (entry.times !== undefined) {
					await fs.utimes(lockPath, entry.times.atime, entry.times.mtime).catch(() => undefined);
				}
				await fs.rename(lockPath, entry.indexPath);
			} else {
				await lock.close();
				await fs.rm(entry.indexPath, { force: true });
				await fs.rm(lockPath, { force: true });
			}
		} catch (error) {
			await lock.close().catch(() => undefined);
			await fs.rm(lockPath, { force: true }).catch(() => undefined);
			throw error;
		}
		await this.discardIndexBackup(repoPath, token);
		return { restored: true };
	}

	/** 控えを捨てる（コミットできたとき）。 */
	async discardIndexBackup(_repoPath: string, token: string): Promise<void> {
		const entry = typeof token === 'string' ? this.indexBackups.get(token) : undefined;
		if (entry === undefined) {
			return;
		}
		this.indexBackups.delete(token);
		if (entry.backupPath !== undefined) {
			await fs.rm(entry.backupPath, { force: true });
		}
	}

	/**
	 * gh (GitHub CLI) が見つからなかった実行名前空間と、そう判断した時刻。以降の PR 状態取得を
	 * しばらく打ち切る (未インストール環境でポーリングのたびに spawn を繰り返さない)。
	 *
	 * 名前空間ごとに分けるのは、片方の失敗でもう片方まで止めないため。WSL のディストロが
	 * 停止していれば当然そのディストロ側は失敗するが、Windows 側のリポジトリには関係がない。
	 */
	private readonly ghUnavailableSince = new Map<string, number>();

	/** その名前空間の gh を今は呼ばない、と決めている最中か（待ち時間を過ぎていれば解除する）。 */
	private isGhUnavailable(path: string): boolean {
		const key = this.executionNamespaceKey(path);
		const since = this.ghUnavailableSince.get(key);
		if (since === undefined) {
			return false;
		}
		if (Date.now() - since < PARADIS_GH_UNAVAILABLE_RETRY_MS) {
			return true;
		}
		this.ghUnavailableSince.delete(key);
		return false;
	}

	/** その名前空間の gh が、枠を使い切ったためにその資源を止めている最中か。 */
	private isGithubPaused(path: string, resource: IParadisGithubCallResource): boolean {
		return this.rateLimitPause.pausedUntilFor(this.executionNamespaceKey(path), resource) !== undefined;
	}

	private async execGh(args: string[], cwd: string, options?: { readonly timeout?: number; readonly maxBuffer?: number }): Promise<string> {
		const env = await this.cachedShellEnv.getEnv();
		// GitHub API 利用状況ビュー用の計測。gh CLI 経由の呼び出しはすべてここを通るので、
		// 「どの処理がどれだけ gh を呼んでいるか」はこの1箇所で数えられる
		// (src/vs/paradis/contrib/githubMetrics/ 参照。拡張機能や他ツールの消費はレート枠側に現れる)
		const startedAt = Date.now();
		const callSite = paradisGithubCallSiteFromArgs(args);
		const resource = paradisGithubResourceFromArgs(args);
		// 記録はダッシュボードに出るうえデバッグバンドルとして共有されるためユーザー名を残さない
		const worktreePath = paradisRedactHomePath(cwd, homedir());
		const invocation = await this.resolveInvocation('gh', args, cwd, ['GH_PROMPT_DISABLED', 'GH_NO_UPDATE_NOTIFIER'], { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' });
		return new Promise<string>((resolve, reject) => {
			// gh はネットワーク I/O のためタイムアウト必須。無いとプロキシ環境等でハングしたとき
			// 呼び出し側 (Workspaces ビュー) の in-flight ガードが永久に解除されなくなる
			this.execFile(invocation.file, invocation.args, { cwd: invocation.cwd, encoding: 'utf8', timeout: options?.timeout ?? PARADIS_GH_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true, env: invocation.env, ...(options?.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}) }, (err, stdout, stderr) => {
				if (err) {
					// 「gh が入っていない」の現れ方は実行経路で違う。ローカルは spawn の ENOENT、
					// WSL へ振り分けた場合は（起動するのが必ず存在する wsl.exe なので）挟んだ
					// シェルの終了コード 127 になる。ENOENT だけを見ていると、本来の目的である
					// WSL 構成でスロットルが一度も効かない。
					// なお ENOENT は「実行ファイルが無い」と「cwd へ届かない」を区別できないため、
					// ローカル側は cwd が実在するときだけ不在と判断する（判定は非同期で行い、
					// 同期 I/O で shared process を止めない。反映は次のポーリングで間に合う）。
					const exitCode = (err as { code?: unknown }).code;
					if (invocation.viaWsl) {
						if (exitCode === PARADIS_SHELL_COMMAND_NOT_FOUND_EXIT_CODE) {
							this.ghUnavailableSince.set(this.executionNamespaceKey(cwd), Date.now());
						}
					} else if (exitCode === 'ENOENT') {
						void fs.stat(cwd).then(
							() => this.ghUnavailableSince.set(this.executionNamespaceKey(cwd), Date.now()),
							() => { /* cwd へ届かないだけかもしれないので、gh 不在とは判断しない */ },
						);
					}
					const message = paradisReadableChildError(stderr, err, invocation.viaWsl);
					const rateLimited = paradisIsGithubRateLimitMessage(message);
					if (rateLimited) {
						// 窓が回るまで、この名前空間・資源の定期の PR・Issue の取得を止める
						this.rateLimitPause.noteRateLimited(this.executionNamespaceKey(cwd), resource);
					}
					paradisRecordGithubCall({
						at: Date.now(),
						callSite,
						resource,
						durationMs: Date.now() - startedAt,
						// 「PR が無い」は gh が終了コード1で返すだけの正常系なので失敗に数えない
						success: paradisIsGithubNoPullRequestMessage(message),
						rateLimited,
						errorMessage: message,
						worktreePath,
					});
					reject(new Error(message));
				} else {
					paradisRecordGithubCall({
						at: Date.now(),
						callSite,
						resource,
						durationMs: Date.now() - startedAt,
						success: true,
						rateLimited: false,
						worktreePath,
					});
					resolve(stdout);
				}
			});
		});
	}

	/**
	 * 作業ツリーの現在ブランチに紐づく GitHub PR の状態を返す。
	 * gh CLI 未インストール・未認証・PR なし・detached HEAD などはすべて undefined を返す
	 * (Workspaces ビューのポーリング表示なので、失敗はチップ非表示として静かに縮退する)。
	 */
	async getPrStatus(worktreePath: string, maxAgeMs: number = PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS): Promise<IParadisPrStatus | undefined> {
		// IPC 境界の防御: 呼び出し元のバグ (undefined の文字列化等) を早期に無害化する
		if (typeof worktreePath !== 'string' || worktreePath.length === 0 || this.isGhUnavailable(worktreePath)) {
			return undefined;
		}
		let branch: string;
		try {
			// 定期の見回りなので、消えた worktree などの失敗は trace に出す
			branch = (await this.exec(['-C', paradisWslPathArg(worktreePath), 'rev-parse', '--abbrev-ref', 'HEAD'], undefined, { quiet: true })).trim();
		} catch {
			return undefined;
		}
		if (!branch || branch === 'HEAD') {
			// detached HEAD ではブランチ照合ができないため PR を紐づけない
			return undefined;
		}
		// ウィンドウごとの一覧とスマホのリレーが同じ worktree を別々に問い合わせるので、ここで使い回す。
		// ブランチをキーに含めるので、切り替えた worktree は期限を待たずに取り直す
		const key = paradisPrStatusCacheKey(worktreePath, branch);
		// 今いるスペースは5分、それ以外は15分ごとに取り直す（どちらかは呼び出し元が maxAgeMs で決める）
		const fresh = this.prStatusCache.getFresh(key, maxAgeMs);
		if (fresh !== undefined) {
			return fresh.value;
		}
		if (this.isGithubPaused(worktreePath, 'graphql')) {
			// 枠を使い切っている間は gh を呼ばず、最後に取れた状態を出し続ける（チップを消さない）
			return this.prStatusCache.getLast(key)?.value;
		}
		// 5分ごとに取り直すスペース（PC・スマホで開いている、または利用者の操作で尋ねた）は、列に入れずにすぐ問い合わせる
		const urgent = maxAgeMs <= PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS;
		if (urgent) {
			this.prStatusQueue.promote(key);
		}
		return this.prStatusCache.dedupe(key, () => this.prStatusQueue.run(key, urgent, async () => {
			// 列で待っている間に、枠を使い切った・gh が無いと分かったら呼ばない
			if (this.isGithubPaused(worktreePath, 'graphql')) {
				return this.prStatusCache.getLast(key)?.value;
			}
			if (this.isGhUnavailable(worktreePath)) {
				return undefined;
			}
			try {
				const stdout = await this.execGh(['pr', 'view', '--json', 'number,title,url,state,isDraft,headRefName'], worktreePath);
				const status = paradisParseGhPrStatus(stdout, branch);
				this.prStatusCache.set(key, status);
				return status;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (paradisIsGithubNoPullRequestMessage(message)) {
					// 「PR なし」は正常系なので、PR がある場合と同じく使い回す
					this.prStatusCache.set(key, undefined);
					return undefined;
				}
				// それ以外 (未認証・ネットワーク・枠切れ等) は使い回さない。調査の手がかりに trace へは残す
				this.logService.trace(`[ParadisWorktreeGit] gh pr view failed for ${worktreePath}: ${message}`);
				return paradisIsGithubRateLimitMessage(message) ? this.prStatusCache.getLast(key)?.value : undefined;
			}
		}));
	}

	/**
	 * 作業ツリーの現在ブランチの PR を、CI のチェックとマージの判断に要る項目まで含めて返す（スマホの PR の画面、
	 * Orca W2-36）。`getPrStatus` と違い、出せない理由（gh が無い・未ログイン・PR が無い）を返す。
	 * スマホが PR の画面を開いている間だけ呼ばれる（定期の取得は getPrStatus のまま）。
	 */
	async getPullRequestDetail(worktreePath: string): Promise<ParadisPullRequestLookup> {
		if (typeof worktreePath !== 'string' || worktreePath.length === 0) {
			return { kind: 'none', reason: 'error', message: 'invalid path' };
		}
		if (this.isGhUnavailable(worktreePath)) {
			return { kind: 'none', reason: 'no-gh' };
		}
		let branch: string;
		try {
			branch = (await this.exec(['-C', paradisWslPathArg(worktreePath), 'rev-parse', '--abbrev-ref', 'HEAD'])).trim();
		} catch (error) {
			return { kind: 'none', reason: 'error', message: error instanceof Error ? error.message : String(error) };
		}
		if (!branch || branch === 'HEAD') {
			return { kind: 'none', reason: 'detached' };
		}
		const statusKey = paradisPrStatusCacheKey(worktreePath, branch);
		try {
			const stdout = await this.execGh(['pr', 'view', '--json', PARADIS_PR_DETAIL_FIELDS], worktreePath);
			// 詳細の項目は一覧のチップの項目を含むので、取れた状態を一覧の使い回しにも書き込む
			this.prStatusCache.set(statusKey, paradisParseGhPrStatus(stdout, branch));
			const detail = paradisParseGhPullRequestDetail(stdout, branch);
			return detail !== undefined ? { kind: 'ok', detail } : { kind: 'none', reason: 'no-pr' };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (paradisIsGithubNoPullRequestMessage(message)) {
				this.prStatusCache.set(statusKey, undefined);
				return { kind: 'none', reason: 'no-pr' };
			}
			if (this.isGhUnavailable(worktreePath) || /\bENOENT\b|command not found/i.test(message)) {
				return { kind: 'none', reason: 'no-gh' };
			}
			if (/gh auth login|not logged in|authentication|GH_TOKEN/i.test(message)) {
				return { kind: 'none', reason: 'no-auth' };
			}
			return { kind: 'none', reason: 'error', message };
		}
	}

	/**
	 * 失敗した Actions のジョブのログの末尾（`gh run view --job <id> --log-failed`）。ジョブごとに成否を返し、
	 * 1 件の失敗で他を止めない。末尾を切るのはここ（IPC で大きなログを運ばない）。
	 */
	async getFailedJobLogs(worktreePath: string, jobs: readonly { readonly jobId: string; readonly repo: string }[]): Promise<{ readonly jobId: string; readonly log?: string; readonly error?: string }[]> {
		if (typeof worktreePath !== 'string' || worktreePath.length === 0 || !Array.isArray(jobs) || this.isGhUnavailable(worktreePath)) {
			return [];
		}
		const results: { jobId: string; log?: string; error?: string }[] = [];
		for (const job of jobs.slice(0, PARADIS_PR_FAILED_LOG_JOBS)) {
			// 呼び出し側（renderer）の値でも、gh に渡すのは数字の id と owner/repo の形のものだけ
			if (typeof job?.jobId !== 'string' || !/^\d{1,20}$/.test(job.jobId) || typeof job.repo !== 'string' || !/^(?:[A-Za-z0-9.-]+(?::\d+)?\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(job.repo)) {
				continue;
			}
			try {
				const stdout = await this.execGh(['run', 'view', '--job', job.jobId, '--log-failed', '-R', job.repo], worktreePath, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
				results.push({ jobId: job.jobId, log: paradisTailFailedJobLog(stdout) });
			} catch (error) {
				results.push({ jobId: job.jobId, error: error instanceof Error ? error.message : String(error) });
			}
		}
		return results;
	}

	/**
	 * PR をマージする（スマホの PR の画面、Orca W2-36）。`--match-head-commit` で、スマホが見た後に push された
	 * 内容を黙ってマージしない。方式はリポジトリの既定（`viewerDefaultMergeMethod`）。`--admin`（保護の規則を
	 * 飛ばす）と `--delete-branch`（作業ツリーがまだそのブランチを使っている）は使わない。
	 */
	async mergePullRequest(worktreePath: string, request: { readonly repo: string; readonly number: number; readonly headSha: string }): Promise<{ readonly method: 'merge' | 'squash' | 'rebase' }> {
		if (typeof worktreePath !== 'string' || worktreePath.length === 0 || typeof request?.repo !== 'string' || !/^(?:[A-Za-z0-9.-]+(?::\d+)?\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(request.repo)
			|| typeof request.number !== 'number' || !Number.isSafeInteger(request.number) || request.number <= 0 || typeof request.headSha !== 'string' || !/^[0-9a-f]{40}$/i.test(request.headSha)) {
			throw new Error('invalid merge request');
		}
		const repoJson = await this.execGh(['repo', 'view', request.repo, '--json', 'viewerDefaultMergeMethod,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed'], worktreePath);
		const method = paradisPickMergeMethod(repoJson);
		if (method === undefined) {
			throw new Error('このリポジトリで使えるマージの方式が分かりませんでした。');
		}
		await this.execGh(['pr', 'merge', String(request.number), '-R', request.repo, `--${method}`, '--match-head-commit', request.headSha], worktreePath, { timeout: 60_000 });
		// 一覧のチップが OPEN のまま残らないよう、この作業ツリーの使い回しを捨てて次の問い合わせで取り直させる
		const prefix = paradisPrStatusCacheKey(worktreePath, '');
		this.prStatusCache.deleteWhere(key => key.startsWith(prefix));
		return { method };
	}

	/**
	 * エージェントの対話から検出した GitHub Issue URL を番号・タイトル・状態へ解決する。
	 * `--repo` を明示するため worktreePath 自体のリポジトリと issueUrls の紐付け先が
	 * 別リポジトリでも正しく解決できる（cwd は gh 実行のためだけに使う）。
	 * gh CLI 未インストール・未認証・URL解釈失敗はその1件だけ resolved から欠落させる
	 * (Workspaces ビューのポーリング表示なので、個別の失敗で例外を伝播させない)。
	 * `attempted` には実際に gh へ問い合わせた URL を成否問わず入れる (呼び出し側が
	 * 「まだ結果が来ていない」と「試みたが解決できなかった」を区別するのに使う)。
	 */
	async getIssueStatuses(worktreePath: string, issueUrls: readonly string[], maxAgeMs: number = PARADIS_GITHUB_ACTIVE_SPACE_MAX_AGE_MS): Promise<IParadisIssueStatusesResult> {
		// IPC 境界の防御: 呼び出し元のバグ (undefined の文字列化等) を早期に無害化する
		if (typeof worktreePath !== 'string' || worktreePath.length === 0 || !Array.isArray(issueUrls) || this.isGhUnavailable(worktreePath)) {
			return { resolved: {}, attempted: [] };
		}
		const resolved: Record<string, IParadisIssueStatus> = {};
		const attempted: string[] = [];
		for (const url of issueUrls.slice(0, PARADIS_ISSUE_STATUS_LOOKUPS_PER_CALL)) {
			const parsed = typeof url === 'string' ? paradisParseIssueUrl(url) : undefined;
			if (parsed === undefined) {
				// URL自体が解釈できないのは呼び出し元のバグであり、gh へは問い合わせていないため
				// attempted には入れない (呼び出し側を「試行済み」と誤認させないため)。
				continue;
			}
			// 同じ Issue をウィンドウごとの一覧が別々に問い合わせるので使い回す。閉じた Issue は取り直さない
			const key = `${parsed.owner}/${parsed.repo}#${parsed.number}`.toLowerCase();
			const fresh = this.issueStatusCache.getFresh(key, maxAgeMs);
			if (fresh !== undefined) {
				attempted.push(url);
				if (fresh.value !== undefined) {
					resolved[url] = fresh.value;
				}
				continue;
			}
			if (this.isGithubPaused(worktreePath, 'graphql')) {
				// 枠を使い切っている間は gh を呼ばない。前に取れた分だけ返し、取れていないものは試みていない扱いにする
				const last = this.issueStatusCache.getLast(key)?.value;
				if (last !== undefined) {
					attempted.push(url);
					resolved[url] = last;
				}
				continue;
			}
			attempted.push(url);
			const status = await this.issueStatusCache.dedupe(key, async () => {
				try {
					const stdout = await this.execGh(['issue', 'view', String(parsed.number), '--repo', `${parsed.owner}/${parsed.repo}`, '--json', 'number,title,url,state'], worktreePath);
					const parsedStatus = paradisParseGhIssueStatus(stdout);
					if (parsedStatus !== undefined) {
						this.issueStatusCache.set(key, parsedStatus);
					}
					return parsedStatus;
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					this.logService.trace(`[ParadisWorktreeGit] gh issue view failed for ${url}: ${message}`);
					return paradisIsGithubRateLimitMessage(message) ? this.issueStatusCache.getLast(key)?.value : undefined;
				}
			});
			if (status !== undefined) {
				resolved[url] = status;
			}
		}
		return { resolved, attempted };
	}

	/**
	 * 「新しいスペース」の指示に貼った Issue・PR を 1 件取る（q.html Q684）。`getIssueStatuses` と違い、取れなかった理由を返す
	 * （届かない・枠切れ／見つからないか権限なし／gh が使えない）。投げない。
	 *
	 * `repoPath` は gh を動かす場所を決めるためだけに使う（WSL のリポジトリならそのディストロの gh）。問い合わせは URL の
	 * リポジトリを名指しするので、省いてもよい（SSH の窓で接続先の gh が駄目なとき、手元はリポジトリのパスを持たない）。
	 * 取るのは題名・状態・元のブランチまでで、本文は取らない。
	 */
	async lookupGithubReference(url: string, repoPath?: string): Promise<ParadisGithubReferenceLookup> {
		const reference = typeof url === 'string' ? paradisParseGithubReferenceUrl(url) : undefined;
		if (reference === undefined) {
			return { kind: 'failed', reason: 'notFound' };
		}
		const cwd = typeof repoPath === 'string' && repoPath.length > 0 ? repoPath : homedir();
		const key = `${this.executionNamespaceKey(cwd)}\n${paradisGithubReferenceKey(reference)}`;
		const fresh = this.referenceCache.getFresh(key);
		if (fresh !== undefined) {
			return { kind: 'ok', info: fresh.value };
		}
		if (this.isGhUnavailable(cwd)) {
			return { kind: 'failed', reason: 'noGh' };
		}
		if (this.isGithubPaused(cwd, 'graphql')) {
			// 枠を使い切っている間は gh を呼ばない。前に取れていればそれを使う
			const last = this.referenceCache.getLast(key);
			return last !== undefined ? { kind: 'ok', info: last.value } : { kind: 'failed', reason: 'rateLimited' };
		}
		const running = this.referenceLookups.get(key);
		if (running !== undefined) {
			return running;
		}
		const lookup = (async (): Promise<ParadisGithubReferenceLookup> => {
			try {
				// owner・name は `-f`（文字のまま）で渡す。`-F` は `true`・数字・`@file` を別の意味に読む
				const stdout = await this.execGh(['api', 'graphql', '-f', `query=${PARADIS_GITHUB_REFERENCE_QUERY}`, '-f', `owner=${reference.owner}`, '-f', `name=${reference.repo}`, '-F', `number=${reference.number}`], cwd);
				const info = paradisParseGithubReferenceResponse(stdout, reference.owner, reference.repo);
				if (info === undefined) {
					return { kind: 'failed', reason: 'notFound' };
				}
				this.referenceCache.set(key, info);
				return { kind: 'ok', info };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				this.logService.trace(`[ParadisWorktreeGit] looking up ${reference.owner}/${reference.repo}#${reference.number} failed: ${message}`);
				if (paradisIsGithubRateLimitMessage(message)) {
					return { kind: 'failed', reason: 'rateLimited' };
				}
				// WSL へ振り分けたときの「gh が無い」は終了コードでしか分からない（execGh が台帳に書く）
				return { kind: 'failed', reason: this.isGhUnavailable(cwd) ? 'noGh' : paradisClassifyGithubReferenceFailure(message) };
			}
		})().finally(() => this.referenceLookups.delete(key));
		this.referenceLookups.set(key, lookup);
		return lookup;
	}

	/** ローカルブランチ一覧（コミット日時の新しい順）と現在の HEAD ブランチ、origin の既定のブランチを返す。 */
	async listBranches(repoPath: string): Promise<IParadisGitBranches> {
		const raw = await this.exec(['-C', paradisWslPathArg(repoPath), 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/']);
		const branches = raw.split('\n').map(line => line.trim()).filter(line => line.length > 0);
		let head: string | undefined;
		try {
			const headRaw = (await this.exec(['-C', paradisWslPathArg(repoPath), 'rev-parse', '--abbrev-ref', 'HEAD'])).trim();
			head = headRaw && headRaw !== 'HEAD' ? headRaw : undefined;
		} catch {
			head = undefined;
		}
		// 「新しいスペース」のベースブランチの既定に使う（`origin/main` の形で返るので `origin/` を外す）
		const originDefault = (await this.originDefaultBranch(repoPath))?.replace(/^origin\//, '');
		return { branches, head, ...(originDefault ? { originDefault } : {}) };
	}

	/**
	 * 作業ツリーの未コミット差分 (staged + unstaged) の追加/削除行数を返す。
	 * git diff HEAD ベースのため、未追跡 (untracked) の新規ファイルは集計に含まれない (意図的な仕様)。
	 * git 管理外・HEAD 未作成・コマンド失敗時は { insertions: 0, deletions: 0, failed: true, failure } を返す
	 * (Workspaces ビューのポーリング表示なので、個別の失敗で例外を伝播させない。`failed` を見て前の値を残し、
	 * `failure` が `missing`・`notRepository` ならしばらく見回りから外す)。失敗は trace にだけ出す。
	 */
	async getDiffStat(worktreePath: string): Promise<IParadisDiffStat> {
		// IPC 境界の防御: 呼び出し元のバグ (undefined の文字列化等) を早期に無害化する
		if (typeof worktreePath !== 'string' || worktreePath.length === 0) {
			return { insertions: 0, deletions: 0 };
		}
		try {
			const raw = await this.exec(['-C', paradisWslPathArg(worktreePath), 'diff', 'HEAD', '--numstat'], undefined, { quiet: true });
			let insertions = 0;
			let deletions = 0;
			for (const line of raw.split('\n')) {
				const trimmed = line.trim();
				if (!trimmed) {
					continue;
				}
				// フォーマット: "<added>\t<deleted>\t<path>" (バイナリファイルは '-' '-')
				const [added, deleted] = trimmed.split('\t');
				insertions += Number.parseInt(added, 10) || 0;
				deletions += Number.parseInt(deleted, 10) || 0;
			}
			return { insertions, deletions };
		} catch (error) {
			const failure = error instanceof ParadisGitExecError
				? paradisClassifyDiffStatFailure({ exitCode: error.exitCode, killed: error.killed, pathExists: error.killed || await Promises.exists(worktreePath) })
				: 'other';
			return { insertions: 0, deletions: 0, failed: true, failure };
		}
	}

	/** git worktree add --no-track -b <newBranch> <worktreePath> <baseRef> を実行する（checkout は並列で書き出す）。 */
	// リクエスト型に `<string>` を明示しているのは、ここが電文を受け取る側だからで、意味がある。
	// 共有の型の既定は `ParadisHostPath`（送る側が綴りの規則を通したことの印）で、素の文字列を
	// 扱えるのは検証するこちら側だけ。詳細は src/vs/paradis/common/paradisHostPath.ts を参照。
	async addWorktree(request: IParadisAddWorktreeRequest<string>): Promise<void> {
		// IPC 境界の防御: 呼び出し側でサニタイズ済みだが、位置引数が git のオプションとして
		// 解釈されないことをここでも保証する（execFile なのでシェル注入は元々不可）
		for (const value of [request.newBranch, request.worktreePath, request.baseRef]) {
			if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
				throw new Error(`Invalid argument: ${String(value)}`);
			}
		}
		// stale なメタデータで add が失敗しないよう、先に prune しておく（Superset と同じ流儀）
		try {
			await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'prune']);
		} catch {
			// prune の失敗は致命的ではない
		}
		const checkoutWorkers = await this.checkoutWorkersArgs(request.repoPath);
		// fork から来た PR のブランチを元に切ったブランチも、他人のコードを含む。印を引き継ぎ、信頼は書かない。印はブランチを
		// 作る前に付ける（付けられなければ作らない。作った後に付け損なうと、後でそのブランチを開いたときに信頼が書かれる）
		const foreign = await this.forkPullRequestOfBase(request.repoPath, request.baseRef);
		if (foreign !== undefined) {
			// 親の印を読めなかっただけのとき（`unknown`）は、付けられなくても作る（信頼は書かない）
			await this.markForkPullRequestBranch(request.repoPath, request.newBranch, foreign, foreign !== FORK_PULL_REQUEST_UNKNOWN);
		}
		try {
			await this.exec(['-C', paradisWslPathArg(request.repoPath), ...checkoutWorkers, 'worktree', 'add', '--no-track', '-b', request.newBranch, paradisWslPathArg(request.worktreePath), request.baseRef], undefined, { withoutHooks: foreign !== undefined });
		} catch (error) {
			if (foreign !== undefined) {
				// 作れなかったブランチに印だけを残さない（`-b` は既にある名前では失敗するので、ここで消すのは今付けた印）
				await this.exec(['-C', paradisWslPathArg(request.repoPath), 'config', '--unset', `branch.${request.newBranch}.${PARADIS_FORK_PULL_REQUEST_BRANCH_KEY}`], undefined, { quiet: true }).catch(() => undefined);
			}
			throw error;
		}
		if (foreign !== undefined) {
			// 作ったブランチには印が付いているので、見に行けばワークツリーの印も書かれる
			await this.touchesForkPullRequest(request.worktreePath, []);
		}
		if (request.trustClaudeFolder === true && foreign === undefined) {
			await this.grantClaudeTrust(request.worktreePath);
			await this.grantCodexTrust(request.worktreePath);
		}
	}

	/**
	 * fork から来た PR を取ったローカルブランチに付ける印（`branch.<名前>.paradisforkpullrequest = <番号>`）を読む。
	 * 印のあるブランチ（と、それを元に切ったブランチ）のワークツリーには、エージェントのフォルダの信頼を書かない: 中身は
	 * リポジトリに push できない第三者が書いたもので、信頼済みにすると、その中の `.claude/settings.json` の hook などが
	 * 確認なしで動く。印はブランチの設定なので、ブランチを消せば一緒に消える。
	 * 読めないとき（`git config --get` の「未設定」= 終了コード 1 以外の失敗）は、印がある側に倒す（信頼を書かない）。
	 * @returns PR の番号の文字列（読めなかったときは `unknown`）。印が無ければ undefined
	 */
	private async forkPullRequestOfBranch(repoPath: string, branch: string): Promise<string | undefined> {
		if (branch.length === 0 || branch.startsWith('-')) {
			return undefined;
		}
		try {
			const value = (await this.exec(['-C', paradisWslPathArg(repoPath), 'config', '--get', `branch.${branch}.${PARADIS_FORK_PULL_REQUEST_BRANCH_KEY}`], undefined, { quiet: true })).trim();
			return value.length > 0 ? value : undefined;
		} catch (error) {
			return error instanceof ParadisGitExecError && error.exitCode === 1 ? undefined : FORK_PULL_REQUEST_UNKNOWN;
		}
	}

	/**
	 * 新しいブランチの元（ブランチ・SHA・`<ブランチ>~1` など、git が読める書き方すべて）が、fork から来た PR のコードか。
	 * 印の付いたブランチそのものか、そのコミットが印の付いたブランチにだけ入っているとき。印の無いブランチ（手元か、
	 * origin・upstream）にも入っているコミットなら、自分のものとして扱う。ほかのリモートは数えない。PR を取り込んだ追跡の ref（`origin/pr/7` など）は数えない。
	 */
	private async forkPullRequestOfBase(repoPath: string, baseRef: string): Promise<string | undefined> {
		const repo = paradisWslPathArg(repoPath);
		let marks: Map<string, string>;
		try {
			marks = new Map((await this.exec(['-C', repo, 'config', '-z', '--get-regexp', `^branch\\..*\\.${PARADIS_FORK_PULL_REQUEST_BRANCH_KEY.toLowerCase()}$`], undefined, { quiet: true })).split('\0').flatMap(entry => {
				const [key, value] = entry.split('\n');
				const branch = /^branch\.(?<branch>.+)\.[^.]+$/.exec(key)?.groups?.branch;
				return branch !== undefined && value ? [[branch, value] as const] : [];
			}));
		} catch (error) {
			return error instanceof ParadisGitExecError && error.exitCode === 1 ? undefined : FORK_PULL_REQUEST_UNKNOWN;
		}
		if (marks.size === 0) {
			return undefined;
		}
		const named = marks.get(baseRef.replace(/^(?:refs\/)?heads\//, ''));
		if (named !== undefined) {
			return named;
		}
		try {
			const read = async (args: string[]) => (await this.exec(['-C', repo, ...args], undefined, { quiet: true })).trim();
			const commit = await read(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
			const refs = (await read(['for-each-ref', '--format=%(refname)', '--contains', commit, 'refs/heads/', 'refs/remotes/origin/', 'refs/remotes/upstream/'])).split('\n').filter(ref => ref.length > 0 && !/^refs\/remotes\/.+\/(?:pr|pull)\/\d+(?:\/(?:head|merge))?$/.test(ref));
			const values = refs.map(ref => ref.startsWith('refs/heads/') ? marks.get(ref.slice('refs/heads/'.length)) : undefined);
			return values.includes(undefined) ? undefined : values[0];
		} catch {
			return FORK_PULL_REQUEST_UNKNOWN;
		}
	}

	/**
	 * {@link forkPullRequestOfBranch} の印を付ける。ブランチを作る・取る前に呼ぶ（git の設定は、まだ無いブランチの名前にも書ける）。
	 * 付けられなければ例外にして、作成を止める: 印の無い fork のブランチが残ると、後で PR のカードなしに開いたときや、
	 * 並行する別の作成がベースブランチにしたときに、信頼が書かれる。
	 */
	private async markForkPullRequestBranch(repoPath: string, branch: string, pullRequest: string, strict = true): Promise<void> {
		try {
			await this.exec(['-C', paradisWslPathArg(repoPath), 'config', `branch.${branch}.${PARADIS_FORK_PULL_REQUEST_BRANCH_KEY}`, pullRequest], undefined, { quiet: true });
		} catch (error) {
			if (!strict) {
				this.logService.warn('[ParadisWorktreeGit] could not mark the branch as coming from a fork pull request', String(error));
				return;
			}
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.worktree.forkPullRequestMarkFailed', "ブランチ「{0}」に、fork から来たプルリクエストの印を付けられなかったため、作りませんでした。{1}", branch, error instanceof Error ? error.message : String(error)));
		}
	}

	/**
	 * 「既存のブランチ」の候補（ローカルと origin、使用中、最後に fetch した時刻）。fetch はしない（呼ぶ側が runGit で済ませる）。
	 */
	async listBranchCandidates(repoPath: string): Promise<IParadisBranchCandidates> {
		const repo = paradisWslPathArg(repoPath);
		const refs = paradisParseBranchRefs(await this.exec(['-C', repo, 'for-each-ref', '--format=%(refname)%00%(committerdate:unix)', 'refs/heads/', 'refs/remotes/origin/']));
		let inUse: IParadisBranchCandidates['inUse'] = [];
		try {
			inUse = paradisParseWorktreeBranchUse(await this.exec(['-C', repo, 'worktree', 'list', '--porcelain', '-z'], undefined, { quiet: true }));
		} catch {
			// 使用中が分からなくても一覧は出す（作る直前に git の側で確かめ直す）
		}
		let hasOrigin = false;
		try {
			await this.exec(['-C', repo, 'config', '--get', 'remote.origin.url'], undefined, { quiet: true });
			hasOrigin = true;
		} catch {
			hasOrigin = false;
		}
		let lastFetchedAt: number | undefined;
		try {
			const fetchHead = await this.gitHostPath(repoPath, 'FETCH_HEAD');
			lastFetchedAt = fetchHead === undefined ? undefined : (await fs.stat(fetchHead)).mtimeMs;
		} catch {
			lastFetchedAt = undefined;
		}
		return { local: refs.local, remote: refs.remote, inUse, hasOrigin, ...(lastFetchedAt !== undefined ? { lastFetchedAt } : {}) };
	}

	/**
	 * origin が github.com のリポジトリなら、その `owner/repo`（小文字）。origin が無い・github.com でなければ undefined。
	 * 指示に貼った PR・Issue がこのリポジトリのものかを、ダイアログが確かめるのに使う。
	 */
	async getOriginRepository(repoPath: string): Promise<string | undefined> {
		try {
			return paradisParseGithubRemoteRepository(await this.exec(['-C', paradisWslPathArg(repoPath), 'config', '--get', 'remote.origin.url'], undefined, { quiet: true }));
		} catch {
			return undefined;
		}
	}

	/** 選んだ 1 本のローカルと origin の関係（先行・遅れ・使用中）。 */
	async inspectExistingBranch(repoPath: string, branch: string): Promise<IParadisExistingBranchState> {
		paradisCheckExistingBranchName(branch);
		const repo = paradisWslPathArg(repoPath);
		const sha = async (ref: string) => {
			try {
				return (await this.exec(['-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], undefined, { quiet: true })).trim() || undefined;
			} catch {
				return undefined;
			}
		};
		const localSha = await sha(`refs/heads/${branch}`);
		const remoteSha = await sha(`refs/remotes/origin/${branch}`);
		let ahead = 0;
		let behind = 0;
		if (localSha !== undefined && remoteSha !== undefined && localSha !== remoteSha) {
			const counts = (await this.exec(['-C', repo, 'rev-list', '--left-right', '--count', `${localSha}...${remoteSha}`])).trim().split(/\s+/);
			ahead = Number.parseInt(counts[0] ?? '', 10) || 0;
			behind = Number.parseInt(counts[1] ?? '', 10) || 0;
		}
		let inUse: IParadisExistingBranchState['inUse'];
		try {
			inUse = paradisParseWorktreeBranchUse(await this.exec(['-C', repo, 'worktree', 'list', '--porcelain', '-z'])).find(entry => entry.branch === branch);
		} catch (error) {
			// 使用中かが分からないまま作らない
			throw new Error(`cannot read the worktree list: ${error instanceof Error ? error.message : String(error)}`);
		}
		return { ...(localSha !== undefined ? { localSha } : {}), ...(remoteSha !== undefined ? { remoteSha } : {}), ahead, behind, ...(inUse !== undefined ? { inUse } : {}) };
	}

	/**
	 * 既存のブランチをワークツリーで開く（新しいブランチを切らない）。ダイアログで見た状態と今の状態はずれうるので、
	 * ここで判定し直す。`--force` はどの形にも使わない。ローカルを origin に合わせるときは、古い値を照合する `update-ref`
	 * で動かす（その間に足されたコミットを黙って捨てない。reflog に残る）。
	 */
	async addWorktreeFromBranch(request: IParadisAddBranchWorktreeRequest<string>): Promise<IParadisAddBranchWorktreeResult> {
		for (const value of [request.repoPath, request.worktreePath]) {
			if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
				throw new Error(`Invalid argument: ${String(value)}`);
			}
		}
		paradisCheckExistingBranchName(request.branch);
		if (request.source !== 'local' && request.source !== 'origin' && request.source !== 'auto') {
			throw new Error('Invalid argument: source');
		}
		if (request.source === 'auto' && request.sync !== undefined) {
			throw new Error('Invalid argument: sync');
		}
		if (request.sync !== undefined && request.sync !== 'fastForward' && request.sync !== 'reset') {
			throw new Error('Invalid argument: sync');
		}
		const pullRequestNumber = request.pullRequestNumber;
		if (pullRequestNumber !== undefined && (typeof pullRequestNumber !== 'number' || !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0 || request.source !== 'local' || request.sync !== undefined)) {
			throw new Error('Invalid argument: pullRequestNumber');
		}
		const repo = paradisWslPathArg(request.repoPath);
		try {
			await this.exec(['-C', repo, 'worktree', 'prune']);
		} catch {
			// prune の失敗は致命的ではない
		}
		// fork から来た PR: origin の `refs/pull/<番号>/head` をローカルブランチへ取る。`+` は付けない（ローカルに同じ名前があって
		// 早送りできなければ git が断り、ローカルをそのまま開く。別のワークツリーで開いていれば下の判定が使用中として止める）
		let pullRequestFetchError: string | undefined;
		if (pullRequestNumber !== undefined) {
			// 印は取る前に付ける（取ってから付けるまでの間に、並行する別の作成がこのブランチをベースにして信頼を書かないように）。
			// 後で PR のカードなしに「既存のブランチ」やベースブランチとして選んでも、fork のコードだと分かる
			await this.markForkPullRequestBranch(request.repoPath, request.branch, String(pullRequestNumber));
			try {
				await this.exec(['-C', repo, '-c', 'credential.interactive=false', 'fetch', '--no-tags', '--quiet', 'origin', `refs/pull/${pullRequestNumber}/head:refs/heads/${request.branch}`], undefined, { quiet: true, timeout: this.gitTimeouts.long });
			} catch (error) {
				pullRequestFetchError = error instanceof Error ? error.message : String(error);
			}
		}
		const state = await this.inspectExistingBranch(request.repoPath, request.branch);
		const source = request.source === 'auto' ? (state.localSha !== undefined ? 'local' : 'origin') : request.source;
		const plan = paradisPlanExistingBranch(source, state);
		if (plan.kind === 'missing' && pullRequestNumber !== undefined) {
			// 取れなかった（ブランチが無い）ので、先に付けた印を残さない
			await this.exec(['-C', repo, 'config', '--unset', `branch.${request.branch}.${PARADIS_FORK_PULL_REQUEST_BRANCH_KEY}`], undefined, { quiet: true }).catch(() => undefined);
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.worktree.existingBranch.pullRequestFetchFailed', "プルリクエスト #{0} のブランチを origin から取得できませんでした。{1}", pullRequestNumber, pullRequestFetchError ?? ''));
		}
		if (plan.kind === 'missing') {
			throw new Error(source === 'origin'
				// allow-any-unicode-next-line
				? localize('paradis.worktree.existingBranch.missingRemote', "origin にブランチ「{0}」がありません。一覧を取得し直してください。", request.branch)
				// allow-any-unicode-next-line
				: localize('paradis.worktree.existingBranch.missingLocal', "ローカルにブランチ「{0}」がありません。", request.branch));
		}
		if (plan.kind === 'inUse') {
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.worktree.existingBranch.inUse', "ブランチ「{0}」は {1} で開いています。git では 1 つのブランチを 2 か所で開けません。", request.branch, plan.inUse.path));
		}
		if (!paradisExistingBranchSyncAllowed(plan, request.sync)) {
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.worktree.existingBranch.stateChanged', "ブランチ「{0}」の状態が変わりました。ダイアログを開き直して確かめてください。", request.branch));
		}
		// fork から来た PR のブランチ（今回取ったもの・前に取って印の付いたもの）か。中のファイルを書き出す前に決める
		const foreign = pullRequestNumber !== undefined ? String(pullRequestNumber) : await this.forkPullRequestOfBranch(request.repoPath, request.branch);
		const addOptions = { withoutHooks: foreign !== undefined };
		const checkoutWorkers = await this.checkoutWorkersArgs(request.repoPath);
		const worktreePath = paradisWslPathArg(request.worktreePath);
		let synced = false;
		if (plan.kind === 'track') {
			await this.exec(['-C', repo, ...checkoutWorkers, 'worktree', 'add', ...paradisWorktreeBranchArgs('track', request.branch, worktreePath, undefined)], undefined, addOptions);
		} else {
			if (request.sync !== undefined && state.localSha !== undefined && state.remoteSha !== undefined) {
				if (request.sync === 'reset' && request.expectedLocalSha !== state.localSha) {
					// allow-any-unicode-next-line
					throw new Error(localize('paradis.worktree.existingBranch.localMoved', "ローカルのブランチ「{0}」に、確かめた後でコミットが足されました。捨てる件数が変わるので作りませんでした。ダイアログを開き直してください。", request.branch));
				}
				const reason = request.sync === 'reset' ? 'para: reset to origin when opening as a space' : 'para: fast-forward to origin when opening as a space';
				// 古い値を照合して動かす。その間に動いていれば git が断る
				await this.exec(['-C', repo, 'update-ref', '-m', reason, `refs/heads/${request.branch}`, state.remoteSha, state.localSha]);
				synced = true;
			}
			await this.exec(['-C', repo, ...checkoutWorkers, 'worktree', 'add', ...paradisWorktreeBranchArgs('existing', request.branch, worktreePath, undefined)], undefined, addOptions);
		}
		if (foreign !== undefined) {
			// 作ったブランチには印が付いているので、見に行けばワークツリーの印も書かれる
			await this.touchesForkPullRequest(request.worktreePath, []);
		}
		// fork から来た PR のブランチには、信頼を書かない。信頼するかは、起動したエージェントの確認に任せる（指示は起動コマンドの引数で渡すので、その確認に Enter が打たれることは無い）。
		// 【要確認】エージェントが確認を出すかは CLI しだい: 親のフォルダや本体のリポジトリを信頼済みにしていると、配下・
		// ワークツリーを信頼済みと見なす CLI では確認が出ない。ここで塞げるのは、Para Code が自分で信頼を書く分だけ。
		// 同じリポジトリのブランチは、origin に push できる人が書いたもので、リポジトリ本体と同じ扱い（信頼を書く）
		if (request.trustClaudeFolder === true && foreign === undefined) {
			await this.grantClaudeTrust(request.worktreePath);
			await this.grantCodexTrust(request.worktreePath);
		}
		return { plan: plan.kind, synced };
	}

	/**
	 * checkout を全コアで書き出すための `-c checkout.workers=0`（Orca #36559）。git の既定は 1 本の
	 * worker なので、ファイルの多いリポジトリでは `worktree add` の大半が 1 コアでの書き出しになる。
	 * 利用者が `checkout.workers` をどこかの設定で決めていればその値に任せ、何も足さない。
	 * `git config --get` は未設定のとき終了コード 1 で終わる。それ以外の失敗では git の既定のまま
	 * 作成を続ける（読めないだけで作成を止めない）。2.32 より古い git はこの設定を知らずに無視する。
	 */
	private async checkoutWorkersArgs(repoPath: string): Promise<string[]> {
		try {
			await this.exec(['-C', paradisWslPathArg(repoPath), 'config', '--get', 'checkout.workers'], undefined, { quiet: true });
			return [];
		} catch (error) {
			return error instanceof ParadisGitExecError && error.exitCode === 1 ? ['-c', 'checkout.workers=0'] : [];
		}
	}

	/**
	 * 作ったワークツリーを Claude Code に信頼済みとして書く（Orca 第三弾 G-04）。作成は止めない: 失敗・時間切れは
	 * ログに残すだけで、信頼の確認の画面は今までどおり検出される。WSL の中のワークツリーは、そこで動く Claude が
	 * ディストロ側のホームの設定を読むので書かない。
	 */
	private async grantClaudeTrust(worktreePath: string): Promise<void> {
		if (this.isWindowsHost && paradisParseWslUncPath(worktreePath) !== undefined) {
			return;
		}
		try {
			const env = await this.cachedShellEnv.getEnv();
			const outcome = await raceTimeout(paradisGrantClaudeWorktreeTrust(worktreePath, env), PARADIS_AGENT_TRUST_TIMEOUT_MS);
			this.logService.info(`[ParadisWorktreeGit] Claude Code folder trust for a new worktree: ${outcome ?? 'timed out'}`);
		} catch (error) {
			this.logService.warn('[ParadisWorktreeGit] could not pre-trust the new worktree for Claude Code', String(error));
		}
	}

	/**
	 * 作ったワークツリーを、Codex の config.toml（このホストのログイン済みの CODEX_HOME すべて）に信頼済みとして書く
	 * （Orca #33377）。作成は止めない。WSL の中のワークツリーは、そこで動く Codex がディストロ側のホームを読むので書かない。
	 */
	private async grantCodexTrust(worktreePath: string): Promise<void> {
		if (this.isWindowsHost && paradisParseWslUncPath(worktreePath) !== undefined) {
			return;
		}
		try {
			const outcomes = await raceTimeout(paradisGrantCodexWorktreeTrust(worktreePath, this.codexTrustHomes()), PARADIS_AGENT_TRUST_TIMEOUT_MS);
			this.logService.info(`[ParadisWorktreeGit] Codex folder trust for a new worktree: ${outcomes?.join(',') || (outcomes === undefined ? 'timed out' : 'no Codex home')}`);
		} catch (error) {
			this.logService.warn('[ParadisWorktreeGit] could not pre-trust the new worktree for Codex', String(error));
		}
	}

	/**
	 * リポジトリの宣言（.paracode.json の `worktree`・`.worktreeinclude`）にあるものを、作ったばかりのワークツリーへ持ち込む
	 * （G-06）。宣言は依頼で受け取らず、ここでリポジトリから読む。持ち込み先は、そのリポジトリの `git worktree list` に
	 * 載っている、リポジトリ自身ではないワークツリーだけ（任意のフォルダへ無視しているファイルを写させないため）。
	 * WSL の中のリポジトリへのリンクは作らない（Windows 側から 9P 越しのリンクは作れないことが多い）。
	 */
	async copyWorktreeIncludes(request: IParadisCopyWorktreeIncludesRequest<string>): Promise<IParadisWorktreeIncludeResult> {
		for (const value of [request?.repoPath, request?.worktreePath]) {
			if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
				throw new Error(`Invalid argument: ${String(value)}`);
			}
		}
		const declarations = await paradisReadWorktreeIncludeDeclarations(request.repoPath);
		if (declarations.include.length === 0 && declarations.sharedDirectories.length === 0) {
			return { copied: [], linked: [], skipped: [] };
		}
		if (!await this.isLinkedWorktreeOf(request.repoPath, request.worktreePath)) {
			throw new Error(`Not a worktree of the repository: ${request.worktreePath}`);
		}
		const viaWsl = this.isWindowsHost && paradisParseWslUncPath(request.repoPath) !== undefined;
		return paradisMaterializeWorktreeIncludes(request.repoPath, request.worktreePath, declarations, {
			linkRecordPath: await this.worktreeLinkRecordPath(request.worktreePath),
			checkIgnored: (repoPath, paths) => this.checkIgnored(repoPath, paths),
			canLink: !viaWsl,
			directoryLinkType: this.isWindowsHost ? 'junction' : 'dir',
		});
	}

	/**
	 * 持ち込みで作ったリンクの記録の置き場所。作業ツリーごとの git のフォルダ（`.git/worktrees/<名前>`）に置くので、
	 * 作業ツリーの中身には現れず、`git worktree remove` が記録ごと片付ける。読めなければ undefined（記録しない・外さない）。
	 */
	private async worktreeLinkRecordPath(worktreePath: string): Promise<string | undefined> {
		if (this.isWindowsHost && paradisParseWslUncPath(worktreePath) !== undefined) {
			// WSL の中ではリンクを作らないので記録も要らない（git の返すパスはディストロの中の名前で、こちらから開けない）
			return undefined;
		}
		try {
			const gitDir = (await this.exec(['-C', paradisWslPathArg(worktreePath), 'rev-parse', '--path-format=absolute', '--git-dir'], undefined, { quiet: true })).replace(/\r?\n$/, '');
			return gitDir.length > 0 ? join(gitDir, PARADIS_WORKTREE_LINK_RECORD_FILE) : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * `worktreePath` が `repoPath` と同じリポジトリの、リポジトリ自身ではないワークツリーのルートか。git に聞くので、
	 * WSL の中のリポジトリでもパスの名前空間の違いに左右されない。
	 */
	private async isLinkedWorktreeOf(repoPath: string, worktreePath: string): Promise<boolean> {
		const read = async (path: string, args: string[]) => (await this.exec(['-C', paradisWslPathArg(path), 'rev-parse', ...args])).replace(/\r?\n$/, '');
		try {
			const [worktreeCommon, repoCommon, worktreeGitDir, prefix] = await Promise.all([
				read(worktreePath, ['--path-format=absolute', '--git-common-dir']),
				read(repoPath, ['--path-format=absolute', '--git-common-dir']),
				read(worktreePath, ['--path-format=absolute', '--git-dir']),
				read(worktreePath, ['--show-prefix']),
			]);
			// 同じ共通の .git を使い、自分の .git が共通のものと別（＝追加のワークツリー）で、指したフォルダがそのルート
			return worktreeCommon.length > 0 && worktreeCommon === repoCommon && worktreeGitDir !== worktreeCommon && prefix === '';
		} catch {
			return false;
		}
	}

	/**
	 * 持ち込みで作り、今も記録と同じ先を指しているリンクの、作業ツリーのルートからの相対パス（タスクボードの返却で、
	 * 未コミットの変更の確かめから外すため）。記録が読めなければ空。
	 */
	async worktreeIncludeLinkPaths(worktreePath: string): Promise<string[]> {
		const recordPath = await this.worktreeLinkRecordPath(worktreePath);
		return recordPath === undefined ? [] : paradisLiveRecordedWorktreeLinkPaths(worktreePath, recordPath);
	}

	/** 持ち込みで作ったリンクを外す（削除の前）。外したものを返し、削除が断られたら {@link restoreWorktreeIncludeLinks} で戻す。 */
	async unlinkWorktreeIncludeLinks(worktreePath: string): Promise<IParadisWorktreeLinkRecord[]> {
		const recordPath = await this.worktreeLinkRecordPath(worktreePath);
		return recordPath === undefined ? [] : paradisUnlinkRecordedWorktreeLinks(worktreePath, recordPath);
	}

	restoreWorktreeIncludeLinks(worktreePath: string, records: readonly IParadisWorktreeLinkRecord[]): Promise<void> {
		return paradisRestoreWorktreeLinks(worktreePath, records);
	}

	/**
	 * タスクボードの返却（762-RES）。持ち込みのリンクを外し、未コミットの変更が無ければ `--force` 無しで作業ツリーを消す。
	 * 変更があるとき・git が断ったときは、外したリンクを作り直して残す。消すのは、そのリポジトリの追加のワークツリーだけ。
	 */
	async releaseCleanWorktree(request: IParadisCopyWorktreeIncludesRequest<string>): Promise<'removed' | 'dirty' | 'failed'> {
		for (const value of [request?.repoPath, request?.worktreePath]) {
			if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
				throw new Error(`Invalid argument: ${String(value)}`);
			}
		}
		if (!await this.isLinkedWorktreeOf(request.repoPath, request.worktreePath)) {
			throw new Error(`Not a worktree of the repository: ${request.worktreePath}`);
		}
		const unlinked = await this.unlinkWorktreeIncludeLinks(request.worktreePath);
		try {
			// 貸し出し中の作業場所でも走るので index.lock を取らない（ボードの isDirty と同じ）
			const status = await this.exec(['-C', paradisWslPathArg(request.worktreePath), '--no-optional-locks', 'status', '--porcelain']);
			if (status.trim().length > 0) {
				await paradisRestoreWorktreeLinks(request.worktreePath, unlinked);
				return 'dirty';
			}
			await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'remove', paradisWslPathArg(request.worktreePath)], undefined, { timeout: PARADIS_WORKTREE_REMOVE_TIMEOUT_MS });
			return 'removed';
		} catch (error) {
			this.logService.warn('[ParadisWorktreeGit] could not release a task board worktree', String(error));
			await paradisRestoreWorktreeLinks(request.worktreePath, unlinked);
			return 'failed';
		}
	}

	/** `git check-ignore` で、無視されているパスだけを返す。どれも無視されていなければ git は 1 で終わる。読めなければ空。 */
	private async checkIgnored(repoPath: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
		try {
			// パスは標準入力へ NUL 区切りで渡す（名前の引用に左右されず、数が多くても引数の長さの上限に当たらない）
			const stdout = await this.exec(['-C', paradisWslPathArg(repoPath), 'check-ignore', '--stdin', '-z'], undefined, { quiet: true, input: paths.map(path => `${path}\0`).join('') });
			const listed = new Set(stdout.split('\0'));
			return new Set(paths.filter(path => listed.has(path)));
		} catch {
			return new Set();
		}
	}

	/**
	 * git worktree remove [--force] <worktreePath> を実行する。
	 * 未コミット変更や未追跡ファイルがある場合、force なしだと git が失敗する（呼び出し側で
	 * force 付き再試行を確認する）。stale なメタデータで失敗しないよう先に prune する。
	 *
	 * `unlock` が立っている場合は先に `git worktree unlock` を試す。ロック済みの作業ツリーは
	 * `--force` を1つ付けても消えず、git は `-f -f` を要求するため（詳細は
	 * {@link IParadisRemoveWorktreeRequest<string>.unlock}）。`-f` を2つ渡す代わりに unlock を挟むのは、
	 * ロックの解除という取り消せない操作を、呼び出し側がユーザーの同意を得た場合だけに限るため。
	 */
	async removeWorktree(request: IParadisRemoveWorktreeRequest<string>): Promise<IParadisRemoveWorktreeResult> {
		// IPC 境界の防御: 位置引数が git のオプションとして解釈されないことを保証する
		if (typeof request.worktreePath !== 'string' || request.worktreePath.length === 0 || request.worktreePath.startsWith('-')) {
			throw new Error(`Invalid argument: ${String(request.worktreePath)}`);
		}
		try {
			await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'prune']);
		} catch {
			// prune の失敗は致命的ではない
		}
		// 前回の削除が途中で止まると、git の登録（`.git/worktrees/<name>`）は消えたのにフォルダーだけが
		// 残ることがある。この状態の git は `--force` でも「not a working tree」で断るので、残骸の行からの
		// 依頼（allowLeftoverCleanup）はフォルダーをこちらで消す。残骸と判定できないフォルダー（`.git` が
		// あるもの、一覧のワークツリーやリポジトリと重なるもの）は、git にも回さずに断る。生きている
		// ワークツリーを残骸と取り違えた依頼が `git worktree remove --force` まで進み、未コミットの変更を
		// 消さないようにするため。
		if (request.allowLeftoverCleanup === true) {
			if (!request.force || !await this.isLeftoverWorktreeDirectory(request)) {
				// allow-any-unicode-next-line
				throw new Error(localize('paradis.worktree.notLeftoverFolder', "「{0}」は削除の途中で残ったフォルダーではないため、削除しませんでした（ワークツリーとして使われているか、ほかのワークツリーやリポジトリと重なっています）。一覧を読み直してから、もう一度お試しください。", request.worktreePath));
			}
			await fs.rm(request.worktreePath, { recursive: true, force: true, maxRetries: 3 });
			return {};
		}
		// ロック解除は取り消せない副作用で、しかも「消せるかどうか」とは独立している。
		// remove が別の理由（ファイルを掴んでいるプロセス、権限、ネットワークボリューム等）で
		// 失敗すると、削除できていないのに他セッションの保護だけが消えた状態になる。
		// 解除する前に理由を控えておき、失敗したら掛け直す。
		let restoreLock: IParadisWorktreeLockInfo | undefined;
		if (request.unlock === true) {
			const lock = await this.readWorktreeLock(request);
			try {
				await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'unlock', paradisWslPathArg(request.worktreePath)]);
				// 掛け直すかどうかは **unlock が成功したこと** から決める。`git worktree unlock` は
				// ロックされていない相手には必ず失敗するので、成功＝確かにロックされていた。
				// 直前の読み取り結果を根拠にすると、`git worktree list` の spawn が一過性の理由で
				// 転けただけのときに「ロックされていなかった」と誤解し、掛け直さずに終わってしまう。
				// 理由が読めていなくても掛け直す（理由なしのロックとして戻すほうが、失うよりよい）。
				restoreLock = { locked: true, reason: lock.reason };
			} catch {
				// ロックされていなかった場合も失敗するので、ここでは中断しない（remove 側で判断する）
			}
		}
		// 順番は、信頼の控え（Claude Code・Codex）を読む → 消すブランチを決める → 共有のリンクを外す → git worktree remove →
		// 失敗したらリンクを作り直して投げる（信頼は残す）／成功したら Claude Code、Codex の順に信頼を取り消し、ブランチを消して
		// 結果を返す。Para Code が書いた Claude Code の信頼の控えは管理フォルダーにあり、削除で消えるので最初に読む（G-04）
		const claudeTrust = await paradisReadClaudeTrustMarker(request.worktreePath);
		const codexTrust = await paradisReadCodexTrustMarker(request.worktreePath);
		// 消すブランチは、画面の値ではなく作業ツリーの今の HEAD から決める（中でブランチを切り替えていることがあるため）
		const branchToDelete = typeof request.deleteBranch === 'string' ? await this.deletableWorktreeBranch(request.repoPath, request.worktreePath, request.deleteBranch) : undefined;
		// 持ち込みで作ったリンクは、git が未追跡と見て削除を断るので先に外す（G-06。リンク先の中身には触らない）。
		// 外すのは作成のときに記録したものだけで、今の宣言は見ない（宣言を変えた後でも前のリンクを外すため）。
		// 削除が断られたら作り直す（断られた作業ツリーからリンクだけが消えないように）
		const recordPath = await this.worktreeLinkRecordPath(request.worktreePath);
		const unlinked = recordPath === undefined ? [] : await paradisUnlinkRecordedWorktreeLinks(request.worktreePath, recordPath);
		const args: ParadisCommandArgument[] = ['-C', paradisWslPathArg(request.repoPath), 'worktree', 'remove'];
		if (request.force) {
			args.push('--force');
		}
		args.push(paradisWslPathArg(request.worktreePath));
		try {
			await this.exec(args, undefined, { timeout: PARADIS_WORKTREE_REMOVE_TIMEOUT_MS });
		} catch (error) {
			await paradisRestoreWorktreeLinks(request.worktreePath, unlinked);
			if (restoreLock !== undefined) {
				const relock: ParadisCommandArgument[] = ['-C', paradisWslPathArg(request.repoPath), 'worktree', 'lock'];
				if (restoreLock.reason) {
					relock.push('--reason', restoreLock.reason);
				}
				relock.push(paradisWslPathArg(request.worktreePath));
				try {
					await this.exec(relock);
				} catch {
					// 掛け直せなくても削除失敗そのものは伝える（呼び出し側がエラーを出す）
				}
			}
			if (error instanceof ParadisGitExecError && error.killed) {
				// 時間切れの git は何も出力しないので、そのままでは「Command failed: git ...」しか見えない。
				// allow-any-unicode-next-line
				throw new Error(localize('paradis.worktree.removeTimedOut', "ワークツリーの削除が {0} 分以内に終わらなかったため打ち切りました。もう一度削除すると、残りを続けて削除します。", PARADIS_WORKTREE_REMOVE_TIMEOUT_MS / 60_000));
			}
			throw error;
		}
		if (claudeTrust !== undefined) {
			try {
				const outcome = await raceTimeout(paradisRevokeClaudeWorktreeTrust(claudeTrust), PARADIS_AGENT_TRUST_TIMEOUT_MS);
				this.logService.info(`[ParadisWorktreeGit] Claude Code folder trust of a removed worktree: ${outcome ?? 'timed out'}`);
			} catch (error) {
				this.logService.warn('[ParadisWorktreeGit] could not revoke the Claude Code folder trust of a removed worktree', String(error));
			}
		}
		if (codexTrust !== undefined) {
			try {
				const outcomes = await raceTimeout(paradisRevokeCodexWorktreeTrust(codexTrust), PARADIS_AGENT_TRUST_TIMEOUT_MS);
				this.logService.info(`[ParadisWorktreeGit] Codex folder trust of a removed worktree: ${outcomes?.join(',') ?? 'timed out'}`);
			} catch (error) {
				this.logService.warn('[ParadisWorktreeGit] could not revoke the Codex folder trust of a removed worktree', String(error));
			}
		}
		return branchToDelete === undefined ? {} : this.deleteMergedBranch(request.repoPath, branchToDelete);
	}

	/** `git rev-parse` を読み、最後の改行を落とす。 */
	private async readGit(path: string, args: string[]): Promise<string> {
		return (await this.exec(['-C', paradisWslPathArg(path), ...args], undefined, { quiet: true })).replace(/\r?\n$/, '');
	}

	/**
	 * 作業ツリーを消すときに一緒に消してよいブランチ。確認で見せた名前（`expected`）と作業ツリーの今の HEAD が同じときだけ
	 * 返す（中でブランチを切り替えていたら、見せていないブランチを消さない）。次のときも undefined（消さない）:
	 * detached HEAD、ほかの作業ツリー（元のリポジトリを含む）で開いている、`main`・`master`・origin の既定のブランチと同じ名前。
	 */
	private async deletableWorktreeBranch(repoPath: string, worktreePath: string, expected: string): Promise<string | undefined> {
		let branch: string;
		try {
			branch = await this.readGit(worktreePath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
		} catch {
			return undefined;
		}
		return branch !== expected || await this.isProtectedBranch(repoPath, branch, worktreePath) ? undefined : branch;
	}

	/** 消してはいけないブランチか（{@link deletableWorktreeBranch} の規則。`exceptWorktree` で開いているのは数えない）。 */
	private async isProtectedBranch(repoPath: string, branch: string, exceptWorktree: string | undefined): Promise<boolean> {
		if (branch.length === 0 || branch.startsWith('-') || branch === 'main' || branch === 'master') {
			return true;
		}
		if ((await this.originDefaultBranch(repoPath)) === `origin/${branch}`) {
			return true;
		}
		let list: string;
		try {
			list = await this.exec(['-C', paradisWslPathArg(repoPath), 'worktree', 'list', '--porcelain', '-z'], undefined, { quiet: true });
		} catch {
			// 開いているかが分からないなら消さない
			return true;
		}
		const except = exceptWorktree === undefined ? undefined : await this.readGit(exceptWorktree, ['rev-parse', '--path-format=absolute', '--git-dir']).catch(() => undefined);
		for (const record of list.split('\0\0')) {
			const fields = record.split('\0');
			if (!fields.includes(`branch refs/heads/${branch}`)) {
				continue;
			}
			const path = fields.find(field => field.startsWith('worktree '))?.slice('worktree '.length);
			if (except === undefined || path === undefined) {
				return true;
			}
			// 消そうとしている作業ツリー自身で開いているのは数えない（git の一覧のパスと名前空間が違いうるので git のフォルダで比べる）
			const gitDir = await this.readGit(path, ['rev-parse', '--path-format=absolute', '--git-dir']).catch(() => undefined);
			if (gitDir !== except) {
				return true;
			}
		}
		return false;
	}

	/** origin の既定のブランチ（`origin/main` の形）。分からなければ undefined。 */
	private async originDefaultBranch(repoPath: string): Promise<string | undefined> {
		try {
			return await this.readGit(repoPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
		} catch {
			return undefined;
		}
	}

	/**
	 * マージ済みのブランチだけを消し、それ以外は残したブランチとして返す。マージ済みとは、先頭のコミットが元のリポジトリの
	 * 今の HEAD か origin の既定のブランチ（Orca と同じく、元のリポジトリが別のブランチにいる・pull していない場合のため）に
	 * 含まれること。squash でマージしたものは含まれないので残る。消えたかは文言でなく参照の有無で見る。
	 */
	private async deleteMergedBranch(repoPath: string, branch: string): Promise<IParadisRemoveWorktreeResult> {
		const ref = `refs/heads/${branch}`;
		let sha: string;
		try {
			sha = await this.readGit(repoPath, ['rev-parse', '--verify', '--quiet', ref]);
		} catch {
			return {};
		}
		// `git branch -d` は追跡先にマージ済みでも通すので、`push -u` しただけの未マージのブランチまで消える。
		// そこで -d は使わず、元のリポジトリの今の HEAD か origin の既定のブランチに先頭のコミットが含まれるときだけ消す
		const originDefault = await this.originDefaultBranch(repoPath);
		const targets = ['HEAD', ...(originDefault !== undefined ? [`refs/remotes/${originDefault}`] : [])];
		for (const target of targets) {
			try {
				await this.exec(['-C', paradisWslPathArg(repoPath), 'merge-base', '--is-ancestor', sha, target], undefined, { quiet: true });
			} catch {
				// 含まれていない（または比べられない）。次の比べ先へ
				continue;
			}
			try {
				await this.exec(['-C', paradisWslPathArg(repoPath), 'branch', '-D', '--', branch], undefined, { quiet: true });
			} catch {
				// 消せなかった。下で残っていることを確かめる
			}
			break;
		}
		try {
			await this.readGit(repoPath, ['rev-parse', '--verify', '--quiet', ref]);
			return { keptBranch: { name: branch, sha } };
		} catch {
			return { deletedBranch: branch };
		}
	}

	/**
	 * ほかのワークツリーに残った、30 日より古い依存とビルド出力を探す（消さない。G-07、Orca #32331）。
	 * 元のリポジトリ（一覧の先頭）・ロックされたもの・`excludePaths`（今のスペース）・30 日以内に使った（git の index が新しい）
	 * ものは見ない。WSL の中のリポジトリは扱わない。
	 */
	async findGeneratedOutputs(request: IParadisFindGeneratedOutputsRequest<string>): Promise<IParadisGeneratedOutputCandidate[]> {
		const worktrees = await this.cleanableWorktrees(request);
		return paradisFindGeneratedOutputs(worktrees, this.generatedOutputCutoff(), this.generatedCleanupHost());
	}

	/** {@link findGeneratedOutputs} の候補を消す。ワークツリーの一覧を読み直し、候補を 1 つずつ測り直してから消す。 */
	async removeGeneratedOutputs(request: IParadisRemoveGeneratedOutputsRequest<string>): Promise<IParadisRemoveGeneratedOutputsResult> {
		if (!Array.isArray(request?.candidates)) {
			throw new Error('Invalid argument');
		}
		const worktrees = await this.cleanableWorktrees(request);
		return paradisRemoveGeneratedOutputs(request.candidates, worktrees, this.generatedOutputCutoff(), this.generatedCleanupHost());
	}

	private generatedOutputCutoff(): number {
		return Date.now() - PARADIS_GENERATED_OUTPUT_MIN_AGE_DAYS * 86_400_000;
	}

	/** 掃除してよいワークツリー（git の一覧の 2 つ目以降で、ロックされておらず、`excludePaths` と重ならないもの）。 */
	private async cleanableWorktrees(request: IParadisFindGeneratedOutputsRequest<string>): Promise<string[]> {
		if (typeof request?.repoPath !== 'string' || request.repoPath.length === 0 || request.repoPath.startsWith('-') || !Array.isArray(request.excludePaths)) {
			throw new Error('Invalid argument');
		}
		if (this.isWindowsHost && paradisParseWslUncPath(request.repoPath) !== undefined) {
			return [];
		}
		const output = await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'list', '--porcelain', '-z']);
		const comparison = { ignoreCase: !isLinux, backslashIsSeparator: isWindows };
		const repository = await this.resolveWorktreePath(request.repoPath);
		const excluded = [{ path: repository }, ...await Promise.all(request.excludePaths.filter((path): path is string => typeof path === 'string').map(async path => ({ path: await this.resolveWorktreePath(path) })))];
		const result: string[] = [];
		for (const entry of paradisParseWorktreeListPorcelain(output).slice(1)) {
			if (entry.locked) {
				continue;
			}
			const resolved = await this.resolveWorktreePath(entry.path);
			if (!paradisWorktreeListOverlaps(excluded, resolved, comparison) && await this.isWorktreeIdle(entry.path)) {
				result.push(entry.path);
			}
		}
		return result;
	}

	/**
	 * しばらく使っていない作業ツリーか。`node_modules` のフォルダの日付は中の一番上が増減したときしか変わらず、毎日使う作業ツリー
	 * でも古く見えるので、作業ツリーごとの git の index（ステージ・切り替え・status で書き換わる）も 30 日より古いことを見る。
	 */
	private async isWorktreeIdle(worktreePath: string): Promise<boolean> {
		try {
			const gitDir = await this.readGit(worktreePath, ['rev-parse', '--path-format=absolute', '--git-dir']);
			return (await fs.stat(join(gitDir, 'index'))).mtimeMs <= this.generatedOutputCutoff();
		} catch {
			return false;
		}
	}

	private generatedCleanupHost(): IParadisGeneratedCleanupHost {
		return {
			isIgnoredAndUntracked: async (worktree, rel) => {
				try {
					const tracked = await this.exec(['-C', paradisWslPathArg(worktree), '--literal-pathspecs', 'ls-files', '--cached', '-z', '--', rel], undefined, { quiet: true });
					if (tracked.length > 0) {
						return false;
					}
					await this.exec(['-C', paradisWslPathArg(worktree), 'check-ignore', '-q', '--', `${rel}/`], undefined, { quiet: true });
					return true;
				} catch {
					return false;
				}
			},
		};
	}

	/**
	 * 残したブランチを強制的に消す（`git branch -D`。G-07 の「残したブランチを確かめる」で選んだものだけ）。
	 * 受け側でも、名前が `-` で始まらない・ローカルのブランチとして在る・どの作業ツリーでも開いていない・
	 * `main`・`master`・origin の既定のブランチでない、を確かめる。消せなかったものは `failed` に入れる。
	 */
	async forceDeleteBranches(request: IParadisForceDeleteBranchesRequest<string>): Promise<IParadisForceDeleteBranchesResult> {
		if (typeof request?.repoPath !== 'string' || request.repoPath.length === 0 || request.repoPath.startsWith('-') || !Array.isArray(request.branches)) {
			throw new Error('Invalid argument');
		}
		const deleted: string[] = [];
		const failed: string[] = [];
		for (const branch of request.branches) {
			if (typeof branch !== 'string') {
				continue;
			}
			try {
				if (await this.isProtectedBranch(request.repoPath, branch, undefined)) {
					throw new Error('protected');
				}
				await this.readGit(request.repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
				await this.exec(['-C', paradisWslPathArg(request.repoPath), 'branch', '-D', '--', branch]);
				deleted.push(branch);
			} catch {
				failed.push(branch);
			}
		}
		return { deleted, failed };
	}

	/**
	 * git に登録されていない作業ツリーの残骸か。次の全部を満たすときだけ true を返す。
	 *  - フォルダーがある
	 *  - 中に `.git` が無い（あれば作業ツリーか別のリポジトリなので、git に任せる）
	 *  - `git worktree list` が読めて、一覧のどの作業ツリー・リポジトリとも同じでも上位でもその中でもない
	 *    （親リポジトリの上位のフォルダーや、`repo/src` のような `.git` の無いフォルダーを消さないため）
	 * WSL の中のリポジトリは対象にしない（一覧のパスの名前空間が違い、突き合わせが確かでないため）。
	 */
	private async isLeftoverWorktreeDirectory(request: IParadisRemoveWorktreeRequest<string>): Promise<boolean> {
		if (this.isWindowsHost && paradisParseWslUncPath(request.repoPath) !== undefined) {
			return false;
		}
		try {
			if (!(await fs.stat(request.worktreePath)).isDirectory()) {
				return false;
			}
		} catch {
			return false;
		}
		if (await Promises.exists(join(request.worktreePath, '.git'))) {
			return false;
		}
		let output: string;
		try {
			output = await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'list', '--porcelain', '-z']);
		} catch {
			return false;
		}
		const target = await this.resolveWorktreePath(request.worktreePath);
		const repository = await this.resolveWorktreePath(request.repoPath);
		const comparison = { ignoreCase: !isLinux, backslashIsSeparator: isWindows };
		const entries = await Promise.all(paradisParseWorktreeListPorcelain(output).map(async entry => ({ ...entry, path: await this.resolveWorktreePath(entry.path) })));
		return !paradisWorktreeListOverlaps([...entries, { path: repository }], target, comparison);
	}

	/**
	 * 対象 worktree がロックされているかと、その理由を返す。
	 *
	 * 判定に git のエラー文言を使わないのは、それが翻訳対象で環境の locale に左右されるため。
	 * `--porcelain` は機械可読で翻訳されない。
	 */
	async readWorktreeLock(request: IParadisWorktreeLockQuery<string>): Promise<IParadisWorktreeLockInfo> {
		const notLocked: IParadisWorktreeLockInfo = { locked: false, reason: '' };
		if (typeof request.worktreePath !== 'string' || request.worktreePath.length === 0) {
			return notLocked;
		}
		let output: string;
		try {
			output = await this.exec(['-C', paradisWslPathArg(request.repoPath), 'worktree', 'list', '--porcelain', '-z']);
		} catch {
			return notLocked;
		}
		// WSL の中で実行した場合、git が返すのはディストロから見た絶対パスなので、Windows 側で
		// realpath をかけても噛み合わない（かけると UNC のまま返ってきて必ず不一致になる）。
		// 要求パスを同じ名前空間へ写して、解決なしで突き合わせる。ディストロ内の symlink は
		// 解決できないままだが、今のように必ず見逃すよりはよい。
		//
		// どちらで実行されたかを決めるのは `-C` に渡した repoPath なので、比較方法の分岐も
		// そちらを基準にする。worktreePath 側で判定すると、両者が別の名前空間だったときに
		// 「実行は一方、比較は他方の規則」になり、必ず不一致＝ロックの見逃しになる。
		const wslRepo = this.isWindowsHost ? paradisParseWslUncPath(request.repoPath) : undefined;
		if (wslRepo !== undefined) {
			const wslWorktree = paradisParseWslUncPath(request.worktreePath);
			if (wslWorktree === undefined || wslWorktree.distro.toLowerCase() !== wslRepo.distro.toLowerCase()) {
				return notLocked; // 別の名前空間の作業ツリーは、この一覧には出てこない
			}
			return paradisFindWorktreeLock(paradisParseWorktreeListPorcelain(output), wslWorktree.linuxPath, { ignoreCase: false, backslashIsSeparator: false });
		}
		// git は実体解決済みのパスを返す（macOS の /tmp → /private/tmp 等）ので、
		// 素の文字列比較では取り違える。両側を解決してから突き合わせる。
		const target = await this.resolveWorktreePath(request.worktreePath);
		const entries = await Promise.all(paradisParseWorktreeListPorcelain(output)
			.map(async entry => ({ ...entry, path: await this.resolveWorktreePath(entry.path) })));
		return paradisFindWorktreeLock(entries, target, { ignoreCase: !isLinux, backslashIsSeparator: isWindows });
	}

	/**
	 * 実体解決したパスを返す。
	 *
	 * 末尾（作業ツリー自身）は既に消えていることがある——ロック済みエントリは
	 * `git worktree prune` で刈られないので、実体だけ `rm -rf` された状態が普通に残る。
	 * そこで親ディレクトリだけを解決して名前を継ぎ足す。丸ごと realpath して失敗し、
	 * 生パスへ落ちると、途中に symlink が1つでもあるだけで（macOS の /tmp、symlink された
	 * home、/Volumes 配下）git 側の解決済みパスと噛み合わずロックを見逃す。
	 */
	private async resolveWorktreePath(path: string): Promise<string> {
		try {
			return await fs.realpath(path);
		} catch {
			// 葉が無いだけかもしれない。親が解決できるならそちらで組み立てる。
		}
		try {
			const parent = dirname(path);
			return parent === path ? path : join(await fs.realpath(parent), basename(path));
		} catch {
			return path;
		}
	}

	/**
	 * リポジトリ定義の setup/teardown スクリプトを、対象 worktree を cwd として解決済みシェルで実行する。
	 * 環境変数 PARACODE_PROJECT_ROOT_PATH に親リポジトリの絶対パスを渡す。
	 */
	async runLifecycleScript(request: IParadisRunLifecycleScriptRequest<string>): Promise<void> {
		if (!request.script.trim() || !request.repoPath || !request.worktreePath) {
			throw new Error('Invalid lifecycle script request.');
		}
		const env = await this.cachedShellEnv.getEnv();
		// Windows では SHELL が設定されていても（Git Bash 等）引数形式が /c 系と食い違うため、
		// プラットフォームごとにシェルと引数形式を対で選ぶ
		const shell = isWindows ? (env.ComSpec || 'cmd.exe') : (env.SHELL || '/bin/sh');
		const args = isWindows ? ['/d', '/s', '/c', request.script] : ['-lc', request.script];
		const timeoutMs = paradisLifecycleScriptTimeoutMs(request);
		// `detached` は execFile の型定義には無いが、ランタイムでは spawn へそのまま透過される。
		// POSIX ではスクリプトを独立したプロセスグループにし、タイムアウト時に
		// バックグラウンド化した孫プロセス（`some-daemon &` 等）ごと殺せるようにする
		const options: cp.ExecFileOptionsWithStringEncoding & { detached: boolean } = {
			cwd: request.worktreePath,
			encoding: 'utf8',
			timeout: timeoutMs,
			killSignal: 'SIGKILL',
			// bun install 等は 1MiB (Node 既定) を超える出力を吐き得る。上限は明示しつつ余裕を持たせる
			maxBuffer: PARADIS_LIFECYCLE_SCRIPT_MAX_BUFFER_BYTES,
			detached: !isWindows,
			env: { ...env, [PARADIS_PROJECT_ROOT_ENV_VAR]: request.repoPath }
		};
		await new Promise<void>((resolve, reject) => {
			// callback から child 自体を参照すると、テスト用モックの同期 callback 呼び出しで
			// 代入前参照 (TDZ) になるため、pid はホルダー経由で受け渡す
			const childRef: { pid?: number } = {};
			const child = this.execFile(shell, args, options, (error, _stdout, stderr) => {
				if (!error) { resolve(); return; }
				const label = request.kind === 'setup' ? 'setup' : 'teardown';
				// maxBuffer 超過でも killed=true になるため、タイムアウトと区別する (code が
				// 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' の文字列になる。タイムアウト時は null)
				if ((error as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
					// allow-any-unicode-next-line
					reject(new Error(localize('paradis.workspaceLifecycle.scriptOutputExceeded', "{0} スクリプトの出力が上限 ({1} MB) を超えたため中断しました。", request.kind, PARADIS_LIFECYCLE_SCRIPT_MAX_BUFFER_BYTES / (1024 * 1024))));
					return;
				}
				if ((error as { killed?: boolean }).killed) {
					if (!isWindows && typeof childRef.pid === 'number') {
						// execFile の timeout はシェル本体しか kill しないため、残った孫プロセスを
						// プロセスグループごと始末する（既に全滅していれば ESRCH で無視される）
						try { process.kill(-childRef.pid, 'SIGKILL'); } catch { /* グループが既に存在しない */ }
					}
					// allow-any-unicode-next-line
					reject(new Error(localize('paradis.workspaceLifecycle.scriptTimedOut', "{0} スクリプトが {1} 分以内に終了しなかったため、強制終了しました。", label, timeoutMs / 60_000)));
					return;
				}
				const exitCode = (error as { code?: number }).code;
				const detail = stderr?.trim() || error.message;
				reject(new Error(typeof exitCode === 'number'
					// allow-any-unicode-next-line
					? localize('paradis.workspaceLifecycle.scriptFailedWithExit', "{0} スクリプトが失敗しました (exit {1}): {2}", label, exitCode, detail)
					// allow-any-unicode-next-line
					: localize('paradis.workspaceLifecycle.scriptFailed', "{0} スクリプトが失敗しました: {1}", label, detail)));
			});
			childRef.pid = child?.pid;
		});
	}

	// --- git clone -----------------------------------------------------------------------------

	private readonly _onCloneProgress = new Emitter<IParadisCloneProgressEvent>();
	/** git clone の進捗。 */
	readonly onCloneProgress = this._onCloneProgress.event;

	/** 実行中の clone。cloneId → プロセス・依頼元・キャンセル済みフラグ。 */
	private readonly runningClones = new Map<string, IParadisRunningClone>();

	/**
	 * 受け付けたが、まだ起動していない clone の cloneId。起動前の確認（行き先・親ディレクトリ・環境変数）は
	 * await を挟むので、その間に同じ cloneId の 2 回目が {@link runningClones} だけを見て通らないよう、
	 * 受け付けた時点で席を取っておく。起動と同じターンで外す。
	 */
	private readonly startingClones = new Set<string>();

	/**
	 * プロセスが終わる直前に走行中の clone を始末する係。走行中の clone が1本も無い間は
	 * 取り付けない（テストや、clone を一度も使わないプロセスに listener を残さないため）。
	 */
	private exitGuard: (() => void) | undefined;

	/**
	 * このプロセス（または、このサービス）が終わろうとしているか。立っている間は作りかけの
	 * ディレクトリを消さない——削除を始めても最後まで走り切れる保証が無く、途中で止まると
	 * 中途半端に削られたディレクトリが残るため。
	 */
	private shuttingDown = false;

	/**
	 * git clone --progress を実行する。stderr のステージ進捗を onCloneProgress で配信し、
	 * 完了/失敗はこの呼び出しの resolve/reject で伝える。キャンセル時は CancellationError
	 * (name: 'Canceled') で reject する。失敗・キャンセル時は作りかけのディレクトリを削除する
	 * (開始前に未存在を確認しているので、消してよいのはこの clone が作ったものに限られる)。
	 *
	 * @param owner この clone を依頼した接続。渡しておくと、その接続が消えたときに
	 * {@link cancelClonesFor} で畳める。省略すると誰のものでもない clone になり、
	 * サービスが畳まれるまで走り続ける。
	 */
	async cloneRepository(request: IParadisCloneRepositoryRequest<string>, owner?: ParadisCloneOwner): Promise<void> {
		const { url, targetPath, cloneId } = request ?? {};
		// IPC 境界の防御: 位置引数が git のオプションとして解釈されないことを保証する
		// (url は '--' の後ろに置くが、多層防御として '-' 始まりも拒否する)
		for (const value of [url, targetPath, cloneId]) {
			if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
				throw new Error(`Invalid argument: ${String(value)}`);
			}
		}
		if (this.shuttingDown) {
			throw new CancellationError();
		}
		if (this.runningClones.has(cloneId) || this.startingClones.has(cloneId)) {
			throw new Error(`Clone already running: ${cloneId}`);
		}
		this.startingClones.add(cloneId);
		let env: NodeJS.ProcessEnv;
		try {
			if (await Promises.exists(targetPath)) {
				// allow-any-unicode-next-line
				throw new Error(localize('paradis.repositoryClone.targetExists', "フォルダが既に存在します: {0}", targetPath));
			}
			await fs.mkdir(dirname(targetPath), { recursive: true });
			env = await this.cachedShellEnv.getEnv();
		} finally {
			// ここから下の起動（trackClone）までは await を挟まないので、席は runningClones へ切れ目なく移る
			this.startingClones.delete(cloneId);
		}

		try {
			await new Promise<void>((resolve, reject) => {
				const child = this.spawn('git', ['clone', '--progress', '--', url, targetPath], {
					env: { ...env, GIT_TERMINAL_PROMPT: '0' },
					stdio: ['ignore', 'ignore', 'pipe'],
				});
				const entry: IParadisRunningClone = { child, owner, canceled: false, killTimer: undefined };
				this.trackClone(cloneId, entry);

				let idleTimedOut = false;
				let idleTimer: Timeout | undefined;
				const resetIdleTimer = () => {
					clearTimeout(idleTimer);
					idleTimer = setTimeout(() => {
						idleTimedOut = true;
						child.kill('SIGKILL');
					}, PARADIS_CLONE_IDLE_TIMEOUT_MS);
				};
				resetIdleTimer();

				let overallPercent = 0;
				let pendingChunk = '';
				let errorLines: string[] = [];
				const consumeLine = (line: string) => {
					const trimmed = line.trim();
					if (!trimmed) {
						return;
					}
					const progress = paradisParseCloneProgressLine(trimmed);
					if (progress) {
						overallPercent = Math.max(overallPercent, paradisCloneOverallPercent(progress.stage, progress.percent) ?? overallPercent);
					} else {
						// 進捗以外の行 ("Cloning into ...", fatal: 等)。失敗時のエラーメッセージ用に末尾を保持
						errorLines = [...errorLines, trimmed].slice(-8);
					}
					this._onCloneProgress.fire({ cloneId, message: trimmed.slice(0, 200), overallPercent });
				};
				child.stderr!.setEncoding('utf8');
				child.stderr!.on('data', (chunk: string) => {
					resetIdleTimer();
					pendingChunk += chunk;
					// git の進捗は \r で同一行を上書きしてくるため \r も行区切りとして扱う
					const lines = pendingChunk.split(/[\r\n]/);
					pendingChunk = lines.pop() ?? '';
					for (const line of lines) {
						consumeLine(line);
					}
				});

				let settled = false;
				const settle = (error?: Error) => {
					if (settled) {
						return;
					}
					settled = true;
					clearTimeout(idleTimer);
					this.untrackClone(cloneId);
					if (error) {
						reject(error);
					} else {
						resolve();
					}
				};
				child.on('error', error => {
					const enoent = (error as { code?: unknown }).code === 'ENOENT';
					// allow-any-unicode-next-line
					settle(enoent ? new Error(localize('paradis.repositoryClone.gitNotFound', "git コマンドが見つかりません。Git をインストールしてから再試行してください。")) : error);
				});
				child.on('close', code => {
					consumeLine(pendingChunk);
					if (entry.canceled) {
						settle(new CancellationError());
					} else if (idleTimedOut) {
						// allow-any-unicode-next-line
						settle(new Error(localize('paradis.repositoryClone.stalled', "git clone が {0} 分間進捗しなかったため中断しました。", PARADIS_CLONE_IDLE_TIMEOUT_MS / 60_000)));
					} else if (code === 0) {
						settle();
					} else {
						this.logService.warn(paradisRedactCloneLogText(`[ParadisWorktreeGit] git clone ${url} failed (exit ${code}): ${errorLines.join(' / ')}`));
						// allow-any-unicode-next-line
						settle(new Error(paradisRedactCloneLogText(errorLines.join('\n')) || localize('paradis.repositoryClone.failed', "git clone が失敗しました (exit {0})。", String(code))));
					}
				});
			});
		} catch (error) {
			// このプロセス自体が終わろうとしている間は消さない。数 GB の再帰削除は途中で
			// プロセスごと消えるほうが普通で、そうなると「中途半端に削られたディレクトリ」が
			// 残る——手を付けずに残すより悪い。畳む道 (dispose と exit ガード) が消さないのと
			// 同じ扱いに揃えてある。残骸は次の clone が「フォルダが既に存在します」として見せる。
			if (!this.shuttingDown) {
				// 開始前に targetPath の未存在を確認済みなので、残骸はこの clone が作ったもの。
				// git は kill 時にディレクトリを掃除しないことがあるため明示的に消す (ベストエフォート)
				try {
					await fs.rm(targetPath, { recursive: true, force: true });
				} catch {
					// 削除失敗は元のエラーを優先する
				}
			}
			throw error;
		}
	}

	/** 実行中の clone を中断する。該当があれば true。 */
	cancelClone(cloneId: string): boolean {
		const entry = this.runningClones.get(cloneId);
		if (!entry) {
			return false;
		}
		// 誰の clone かは記録しているが、ここでは照合しない（依頼元以外からの cancel を
		// 拒むのは別の話——このチャネルの権限分けとして扱う）。畳む側の入り口はここに集約して
		// あるので、照合を足すならこの1箇所で済む。
		this.stopClone(entry);
		return true;
	}

	/**
	 * ある接続が始めた clone をまとめて畳む。
	 *
	 * 接続が消えたということは、進捗を受け取る相手も、途中でやめる口も無くなったということ。
	 * 放っておくと `git clone` は最後まで走り切るか、無進捗タイムアウトまで居座る。巨大な
	 * リポジトリだと、その間ずっと接続先の帯域とディスクを使い続ける。
	 */
	cancelClonesFor(owner: ParadisCloneOwner): void {
		for (const [cloneId, entry] of this.runningClones) {
			if (entry.owner === owner) {
				this.logService.info(`[ParadisWorktreeGit] the client that started clone ${cloneId} is gone; stopping it`);
				this.stopClone(entry);
			}
		}
	}

	/**
	 * 走行中の clone を1本畳む。
	 *
	 * 先に `canceled` を立てるのは、close ハンドラがこれを見て CancellationError で settle し、
	 * 作りかけのディレクトリを消すため。ここで台帳から消さないのも同じ理由で、後始末は
	 * close の側に一本化してある。
	 */
	private stopClone(entry: IParadisRunningClone): void {
		if (entry.canceled) {
			return;
		}
		entry.canceled = true;
		entry.child.kill('SIGTERM');
		// SIGTERM で終了しない場合の保険。素直に終わったときは close 側で引き取る
		// （無進捗タイマーと同じ扱い。放っておくと 5 秒ぶんプロセスを終われなくする）。
		entry.killTimer = setTimeout(() => entry.child.kill('SIGKILL'), PARADIS_CLONE_KILL_GRACE_MS);
	}

	private trackClone(cloneId: string, entry: IParadisRunningClone): void {
		this.runningClones.set(cloneId, entry);
		if (this.exitGuard === undefined) {
			// このプロセスが終わるときに、走行中の clone を道連れにする。
			//
			// dispose 側の後始末だけでは足りない。REH のサーバーは寿命が尽きると
			// `serverLifetimeService` がその場で `process.exit(0)` を呼ぶだけで、
			// `setupServerServices` が積んだ DisposableStore は誰も畳まない
			// （src/vs/server/node/remoteExtensionHostAgentServer.ts の `disposables` は
			// 作られるだけで dispose される場所が無い）。POSIX では親が終わっても子は
			// 死なないので、ここで殺さないと `git clone` だけが接続先に残る。
			//
			// ここでは作りかけのディレクトリは消さない。終了処理の中で数 GB の再帰削除を
			// 同期で始めるほうが危ないので、残骸は次の clone が「フォルダが既に存在します」
			// として見せる側に倒す（外から SIGKILL された場合も同じ結果になる）。
			this.exitGuard = () => {
				this.shuttingDown = true;
				for (const running of this.runningClones.values()) {
					running.canceled = true;
					running.child.kill('SIGKILL');
				}
			};
			process.once('exit', this.exitGuard);
		}
	}

	private untrackClone(cloneId: string): void {
		const entry = this.runningClones.get(cloneId);
		if (entry !== undefined) {
			clearTimeout(entry.killTimer);
			entry.killTimer = undefined;
		}
		this.runningClones.delete(cloneId);
		if (this.runningClones.size === 0 && this.exitGuard !== undefined) {
			process.removeListener('exit', this.exitGuard);
			this.exitGuard = undefined;
		}
	}

	/**
	 * サービスを畳む。走行中の clone は、購読者がもう居ないので止める。
	 *
	 * SIGTERM ではなく SIGKILL なのは、畳むと決めた後に猶予を待つ相手が居ないため
	 * （猶予タイマーが動く前にプロセスごと終わることがある）。
	 *
	 * ここから先は作りかけのディレクトリを消さない（`shuttingDown` を立てる）。畳むのは
	 * プロセスが終わる直前で、数 GB の再帰削除は途中で打ち切られるほうが普通だから——
	 * 中途半端に削られたディレクトリは、手を付けずに残すより悪い。exit ガードと同じ扱い。
	 */
	dispose(): void {
		this.shuttingDown = true;
		for (const [cloneId, entry] of this.runningClones) {
			this.logService.info(`[ParadisWorktreeGit] shutting down while clone ${cloneId} is running; stopping it`);
			entry.canceled = true;
			clearTimeout(entry.killTimer);
			entry.killTimer = undefined;
			entry.child.kill('SIGKILL');
		}
		this.runningClones.clear();
		if (this.exitGuard !== undefined) {
			process.removeListener('exit', this.exitGuard);
			this.exitGuard = undefined;
		}
		this._onCloneProgress.dispose();
	}
}

// TContext をジェネリックにしてあるのは、shared process（IPCServer<string>）だけでなく
// リモートサーバー（REH の SocketServer<RemoteAgentConnectionContext>）にも同じチャネルを
// 登録するため。SSH 接続中に「接続先へクローンする」を選べるようにするのに必要。
export class ParadisWorktreeGitChannel<TContext extends ParadisCloneOwner = string> implements IServerChannel<TContext> {

	constructor(private readonly service: ParadisWorktreeGitService) { }

	listen<T>(_ctx: TContext, event: string): Event<T> {
		if (event === 'onCloneProgress') {
			return this.service.onCloneProgress as Event<T>;
		}
		throw new Error(`Event not found: ${event}`);
	}

	call<T>(ctx: TContext, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		switch (command) {
			// ctx をそのまま渡すのは、これが接続の間ずっと同じ値だから。接続が消えたときに
			// 「その接続が始めた clone」を選び出す印になる（登録側の onDidRemoveConnection 参照）。
			case 'cloneRepository': return this.service.cloneRepository(args[0] as IParadisCloneRepositoryRequest<string>, ctx) as Promise<T>;
			case 'cancelClone': return Promise.resolve(this.service.cancelClone(String(args[0]))) as Promise<T>;
			case 'listBranches': return this.service.listBranches(String(args[0])) as Promise<T>;
			case 'addWorktree': return this.service.addWorktree(args[0] as IParadisAddWorktreeRequest<string>) as Promise<T>;
			case 'listBranchCandidates': return this.service.listBranchCandidates(String(args[0])) as Promise<T>;
			case 'getOriginRepository': return this.service.getOriginRepository(String(args[0])) as Promise<T>;
			case 'inspectExistingBranch': return this.service.inspectExistingBranch(String(args[0]), String(args[1])) as Promise<T>;
			case 'addWorktreeFromBranch': return this.service.addWorktreeFromBranch(args[0] as IParadisAddBranchWorktreeRequest<string>) as Promise<T>;
			case 'getDiffStat': return this.service.getDiffStat(String(args[0])) as Promise<T>;
			case 'getPrStatus': return this.service.getPrStatus(String(args[0]), paradisCoerceGithubStatusMaxAge(args[1])) as Promise<T>;
			case 'getIssueStatuses': return this.service.getIssueStatuses(String(args[0]), Array.isArray(args[1]) ? args[1].filter((value): value is string => typeof value === 'string') : [], paradisCoerceGithubStatusMaxAge(args[2])) as Promise<T>;
			case 'lookupGithubReference': return this.service.lookupGithubReference(String(args[0]), typeof args[1] === 'string' ? args[1] : undefined) as Promise<T>;
			case 'findGeneratedOutputs': return this.service.findGeneratedOutputs(args[0] as IParadisFindGeneratedOutputsRequest<string>) as Promise<T>;
			case 'removeGeneratedOutputs': return this.service.removeGeneratedOutputs(args[0] as IParadisRemoveGeneratedOutputsRequest<string>) as Promise<T>;
			case 'forceDeleteBranches': return this.service.forceDeleteBranches(args[0] as IParadisForceDeleteBranchesRequest<string>) as Promise<T>;
			case 'copyWorktreeIncludes': return this.service.copyWorktreeIncludes(args[0] as IParadisCopyWorktreeIncludesRequest<string>) as Promise<T>;
			case 'removeWorktree': return this.service.removeWorktree(args[0] as IParadisRemoveWorktreeRequest<string>) as Promise<T>;
			case 'readWorktreeLock': return this.service.readWorktreeLock(args[0] as IParadisWorktreeLockQuery<string>) as Promise<T>;
			case 'runLifecycleScript': return this.service.runLifecycleScript(args[0] as IParadisRunLifecycleScriptRequest<string>) as Promise<T>;
			case 'runGit': return this.service.runGit(String(args[0]), Array.isArray(args[1]) ? args[1].filter((value): value is string => typeof value === 'string') : []) as Promise<T>;
			case 'getPullRequestDetail': return this.service.getPullRequestDetail(String(args[0])) as Promise<T>;
			case 'getFailedJobLogs': return this.service.getFailedJobLogs(String(args[0]), Array.isArray(args[1]) ? args[1] : []) as Promise<T>;
			case 'backupIndex': return this.service.backupIndex(String(args[0])) as Promise<T>;
			case 'restoreIndex': return this.service.restoreIndex(String(args[0]), String(args[1])) as Promise<T>;
			case 'discardIndexBackup': return this.service.discardIndexBackup(String(args[0]), String(args[1])) as Promise<T>;
			case 'mergePullRequest': return this.service.mergePullRequest(String(args[0]), args[1] as { repo: string; number: number; headSha: string }) as Promise<T>;
			default:
				throw new Error(`Method not found: ${command}`);
		}
	}
}

/**
 * 「このチャネルを畳んだら、走行中の clone も畳む」を両方の登録口で共通にする。
 *
 * @param cancelClonesOnDisconnect 接続が消えたら、その接続が始めた clone を止めるか。
 * **REH でだけ true にすること。** REH の接続が消えるのは再接続の猶予が尽きたときか
 * graceful disconnect のときで（`ManagementConnection.onClose`）、一瞬の回線断では消えない。
 * つまり「進捗を見ている人も、途中でやめる口も、もう無い」が本当に成り立つ。
 * 対して shared process の接続は MessagePort の `close` そのものなので、**ウィンドウを
 * 再読み込みしただけでも消える**。そこで止めると、手元での clone 中に Reload Window した
 * だけで作りかけのディレクトリごと消える（従来は完走していた）。手元は畳むのを dispose に
 * 任せる。
 */
function paradisRegisterWorktreeGitChannel<TContext extends ParadisCloneOwner>(server: IPCServer<TContext>, service: ParadisWorktreeGitService, cancelClonesOnDisconnect: boolean): IDisposable {
	const store = new DisposableStore();
	if (cancelClonesOnDisconnect) {
		store.add(server.onDidRemoveConnection(connection => service.cancelClonesFor(connection.ctx)));
	}
	server.registerChannel(PARADIS_WORKTREE_GIT_CHANNEL, new ParadisWorktreeGitChannel<TContext>(service));
	store.add(toDisposable(() => service.dispose()));
	return store;
}

/**
 * sharedProcessMain.ts の PARA-PATCH 点から1行で呼べるファクトリ。
 */
export function registerParadisWorktreeGit(server: IPCServer<string>, logService: ILogService, configurationService: IConfigurationService, args: NativeParsedArgs): IDisposable {
	return paradisRegisterWorktreeGitChannel(server, new ParadisWorktreeGitService(logService, configurationService, args), false);
}

/**
 * serverServices.ts（REH）の PARA-PATCH 点から1行で呼べるファクトリ。
 *
 * SSH 接続中に「接続先へクローンする」を選んだとき、git を動かすのは接続先でなければ
 * ならない。shared process 版は常に手元で動くため、同じチャネルを接続先にも生やす。
 *
 * configurationService / args を渡さないのは、どちらもログインシェルの環境変数を解決する
 * ためのオプションで（未指定でも既定の解決にフォールバックする）、サーバー側には対応する
 * 実体が無いため。ログインシェルを介する runLifecycleScript は接続先の ~/.profile 等で PATH が
 * 戻るが、execFile 直叩きの git / gh は接続先の PATH に載っている必要がある（gh を
 * ~/.local/bin などに入れている接続先では、PR 状態が取れないことがある）。
 */
export function registerParadisWorktreeGitForServer<TContext extends ParadisCloneOwner>(server: IPCServer<TContext>, logService: ILogService): IDisposable {
	return paradisRegisterWorktreeGitChannel(server, new ParadisWorktreeGitService(logService), true);
}
