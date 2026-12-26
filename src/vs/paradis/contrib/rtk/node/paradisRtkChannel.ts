/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE コメント)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// shared process 上(および SSH 接続先の REH 上)で rtk (Rust Token Killer) CLI を実行し、
// 節約量の集計を返すサービスと IPC チャネル。workbench からは接続状態に応じて
// shared process / 接続先のどちらかのチャネルへ呼ぶ(electron-browser/paradisRtkClient.ts)。
// 実装方式は paradisCcusageChannel.ts と同じ execFile 直叩き(shell は使わない)。
// 引数はここでレポート種別ごとに固定構築し、renderer から任意の CLI 引数は渡させない。
//
// rtk が JSON を出せるのは `gain -f json -d`(summary + daily)だけで、コマンド別内訳と
// 直近の履歴は人間向けのテキスト表しか無い。テキスト側は列幅で切り詰められる・単位が混在する
// といった崩れやすい入力なので、行単位で読み捨てる方針にしてある(1行の解釈に失敗しても
// その行を飛ばすだけで、セクション全体が壊れていれば空配列を返す)。

import * as cp from 'child_process';
import { PARADIS_REPO_OUTSIDE_KEY } from '../../agentActivity/common/paradisRepoIdentity.js';
import { ParadisRepoIdentityResolver } from '../../agentActivity/node/paradisRepoIdentityResolver.js';
import { paradisFindRtkHistoryDb, paradisReadRtkHistoryStats } from './paradisRtkHistoryDb.js';
import { Event } from '../../../../base/common/event.js';
import * as path from '../../../../base/common/path.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IPCServer, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { paradisCliWorkingDirectory } from '../../../node/paradisCliWorkingDirectory.js';
import { paradisWithAbsolutePath } from '../../../node/paradisExecutablePath.js';
import { IParadisTrackedChildProcess, ParadisChildProcessTreeTracker } from '../../../node/paradisKillChildProcess.js';
import { NativeParsedArgs } from '../../../../platform/environment/common/argv.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { createParadisShellEnvResolver, ParadisCachedShellEnv } from '../../../../platform/shell/node/paradisCachedShellEnv.js';
import { reportParadisShellEnvDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { paradisWrapWindowsScriptShim } from '../../../common/paradisWindowsScriptShim.js';
import {
	IParadisRtkCommandRow,
	IParadisRtkDailyRow,
	IParadisRtkExecOptions,
	IParadisRtkHistoryEntry,
	IParadisRtkHistoryStats,
	IParadisRtkHistoryStatsOptions,
	IParadisRtkMissedCommand,
	IParadisRtkMissedOptions,
	IParadisRtkService,
	IParadisRtkSummary,
	paradisRtkLocalDateString,
	PARADIS_RTK_CHANNEL,
	PARADIS_RTK_NOT_FOUND_MARKER
} from '../common/paradisRtk.js';

/** rtk 実行のタイムアウト。ローカルの集計だけなので ccusage ほど時間はかからない。 */
const EXEC_TIMEOUT_MS = 60_000;
/** 出力の最大サイズ(履歴が長いと大きくなる)。 */
const EXEC_MAX_BUFFER = 64 * 1024 * 1024;
/** バックグラウンドで取り直す周期。ステータスバーのポーリング間隔に合わせてある。 */
const WARM_INTERVAL_MS = 10 * 60 * 1000;
/**
 * 直前に取り直したばかりのエントリを、周回が来たからといってもう一度走らせないための猶予。
 * `WARM_INTERVAL_MS + この猶予 <= CACHE_TTL_MS` を保つこと(破れるとキャッシュが切れる窓ができる)。
 */
const WARM_SKIP_IF_FRESHER_THAN_MS = 2 * 60 * 1000;
/** 結果キャッシュのTTL。ダッシュボードとステータスバーで同じ実行結果を共有する。 */
const CACHE_TTL_MS = WARM_INTERVAL_MS + WARM_SKIP_IF_FRESHER_THAN_MS + 2 * 60 * 1000;
/**
 * 最後に要求されてからこの時間を過ぎたエントリは温めるのをやめる。ステータスバー・メニューバーが 10 分ごとに
 * 要求する今日の分（`gain -f json`）の上限。
 */
const WARM_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000;
/**
 * 使用量の画面だけが要求する分（`gain`・`gain -H`）の上限。画面を閉じた後まで、誰も見ていないのに 10 分ごとに
 * rtk を起こし続けない（開き直したときは、切れていれば取り直す）。
 */
const DASHBOARD_WARM_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
/** 連続で失敗し続ける対象を諦める回数(rtk が入っていない環境で永久に走らせない)。 */
const WARM_MAX_CONSECUTIVE_FAILURES = 3;

/** summary と daily は同じ1回の実行から取れるので、引数もキャッシュも共有する。 */
const GAIN_JSON_ARGS = ['gain', '-f', 'json', '-d'];
/** "By Command" の表。`-f json` は未対応なのでテキストを読む。 */
const GAIN_TEXT_ARGS = ['gain'];
/** "Recent Commands" の一覧。同じくテキストのみ。 */
const GAIN_HISTORY_ARGS = ['gain', '-H'];
/** rtk を通さずに打ったコマンド。会話ログを全部読むので重い（手元で数千の会話・数十秒）。 */
const DISCOVER_LIMIT = '10';
/** `rtk discover` の結果を覚えておく時間。重いので開くたびには走らせない。 */
const MISSED_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** `rtk discover` の待ち時間の上限。 */
const DISCOVER_TIMEOUT_MS = 120_000;

interface IParadisRtkGainJson {
	readonly summary?: IParadisRtkSummary;
	readonly daily?: IParadisRtkDailyRow[];
}

/** バックグラウンド更新の対象。要求のたびに登録・更新する。 */
interface IWarmTarget {
	readonly args: string[];
	readonly options: IParadisRtkExecOptions;
	readonly parse: (stdout: string) => unknown;
	/** 最後の要求からこの時間で温めるのをやめる。 */
	readonly idleTimeoutMs: number;
	lastRequestedAt: number;
	/** 連続失敗回数。上限に達した対象は温めをやめる(次に要求されたら0に戻る)。 */
	failures: number;
}

export class ParadisRtkService implements IParadisRtkService {

	/** レポート結果のTTLキャッシュ(キー: 実行引数+実行ファイルパス)。 */
	private readonly cache = new Map<string, { at: number; value: unknown }>();
	/** 実行中リクエストの共有(同一キーの同時要求を1本にまとめる)。 */
	private readonly inflight = new Map<string, Promise<unknown>>();
	/** `rtk discover` の結果（温め直しの対象にしない別の入れ物）。 */
	private readonly missedCache = new Map<string, { at: number; value: readonly IParadisRtkMissedCommand[] }>();
	private readonly missedInflight = new Map<string, Promise<readonly IParadisRtkMissedCommand[]>>();
	/** 作業フォルダのリポジトリの鍵（AI コストのリポジトリ別と同じ）。 */
	private readonly repoResolver = new ParadisRepoIdentityResolver();
	/** 実行のdeadlineと子プロセスツリーの停止を所有する。 */
	private readonly childProcesses: ParadisChildProcessTreeTracker;
	/** バックグラウンドで温め続ける対象(キーは cache と同じ)。 */
	private readonly warmTargets = new Map<string, IWarmTarget>();
	/** 温め直しのタイマー。最初の要求が来て初めて回り始める。 */
	private warmTimer: ReturnType<typeof setInterval> | undefined;
	/** dispose 後にタイマーが再起動しないようにする。 */
	private disposed = false;
	/**
	 * ログインシェル由来の解決済み環境(PATH 等)。shared process は Dock/Spotlight 起動の
	 * electron-main から process.env を継承するだけなので、GUI 起動では ~/.zshrc 等が足す PATH が
	 * 反映されず、PATH 上にあるはずの 'rtk' が ENOENT になりうる。
	 */
	private readonly cachedShellEnv: ParadisCachedShellEnv;

	constructor(
		private readonly logService: ILogService,
		configurationService?: IConfigurationService,
		args?: NativeParsedArgs,
		private readonly execFile: typeof cp.execFile = cp.execFile,
		private readonly now: () => number = Date.now,
		/**
		 * バックグラウンドでの取り直しを行うか。接続先(REH)では false にする —
		 * サーバーは孤児ターミナルのために接続が切れた後も延命されることがあり、
		 * 誰も見ていない間まで10分ごとに rtk を回し続ける理由が無いため。
		 */
		private readonly backgroundWarm: boolean = true,
	) {
		this.childProcesses = new ParadisChildProcessTreeTracker(
			error => this.logService.trace('[ParadisRtk] failed to stop child process: ' + error),
		);
		this.cachedShellEnv = new ParadisCachedShellEnv(
			logService,
			'ParadisRtk',
			createParadisShellEnvResolver(logService, configurationService, args),
			this.now,
			reportParadisShellEnvDiagnosticError,
		);
	}

	/** rtk を実行するこのマシンにとっての今日。CLI は動かさないのでキャッシュもしない。 */
	async fetchToday(): Promise<string> {
		return paradisRtkLocalDateString(new Date(this.now()));
	}

	async fetchSummary(options: IParadisRtkExecOptions): Promise<IParadisRtkSummary> {
		const result = await this.fetchGainJson(options);
		return result.summary ?? {};
	}

	async fetchDaily(options: IParadisRtkExecOptions): Promise<IParadisRtkDailyRow[]> {
		const result = await this.fetchGainJson(options);
		return Array.isArray(result.daily) ? result.daily.filter(row => typeof row?.date === 'string') : [];
	}

	fetchByCommand(options: IParadisRtkExecOptions): Promise<IParadisRtkCommandRow[]> {
		return this.execCached(GAIN_TEXT_ARGS, options, parseParadisRtkByCommand, DASHBOARD_WARM_IDLE_TIMEOUT_MS);
	}

	fetchRecentHistory(options: IParadisRtkExecOptions): Promise<IParadisRtkHistoryEntry[]> {
		return this.execCached(GAIN_HISTORY_ARGS, options, parseParadisRtkHistory, DASHBOARD_WARM_IDLE_TIMEOUT_MS);
	}

	/**
	 * 期間のコマンド別・リポジトリ別の集計（Q537 の 15 B）。rtk の履歴の DB を読み取り専用で読む。
	 * DB が無い・読めない・形が違うときは undefined（renderer は従来の `rtk gain` の表に戻す）。
	 */
	async fetchHistoryStats(options: IParadisRtkHistoryStatsOptions): Promise<IParadisRtkHistoryStats | undefined> {
		const since = typeof options?.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.since) ? options.since : undefined;
		const until = typeof options?.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.until) ? options.until : undefined;
		if (!since || !until || since > until) {
			return undefined;
		}
		const dbPath = await paradisFindRtkHistoryDb();
		const raw = dbPath ? await paradisReadRtkHistoryStats(dbPath, since, until) : undefined;
		if (!raw) {
			return undefined;
		}
		// 作業フォルダを、AI コストのリポジトリ別と同じ束ね方でリポジトリへまとめる
		const repos = new Map<string, { name: string; folders: Set<string>; count: number; savedTokens: number }>();
		const outside = { count: 0, savedTokens: 0 };
		for (const project of raw.projects) {
			const identity = project.path ? await this.repoResolver.resolve(project.path) : undefined;
			if (!identity || identity.key === PARADIS_REPO_OUTSIDE_KEY) {
				outside.count += project.count;
				outside.savedTokens += project.savedTokens;
				continue;
			}
			let repo = repos.get(identity.key);
			if (!repo) {
				repo = { name: identity.name, folders: new Set(), count: 0, savedTokens: 0 };
				repos.set(identity.key, repo);
			}
			repo.folders.add(project.path);
			repo.count += project.count;
			repo.savedTokens += project.savedTokens;
		}
		return {
			totals: raw.totals,
			commands: raw.commands,
			repos: [...repos.values()]
				.map(repo => ({ name: repo.name, folders: repo.folders.size, count: repo.count, savedTokens: repo.savedTokens }))
				.sort((a, b) => b.savedTokens - a.savedTokens),
			outside,
		};
	}

	/** rtk を通さずに打ったコマンド（`rtk discover -a -s <日数> -f json`）。重いので 6 時間覚えておき、温め直しもしない。 */
	async fetchMissed(options: IParadisRtkMissedOptions): Promise<readonly IParadisRtkMissedCommand[]> {
		const days = Math.max(1, Math.min(90, Math.round(Number(options?.days) || 7)));
		const args = ['discover', '-a', '-s', String(days), '-l', DISCOVER_LIMIT, '-f', 'json'];
		const key = this.cacheKeyFor(args, options);
		const cached = this.missedCache.get(key);
		if (!options.bypassCache && cached && this.now() - cached.at < MISSED_CACHE_TTL_MS) {
			return cached.value;
		}
		let running = this.missedInflight.get(key);
		if (!running) {
			running = this.exec(options.executablePath, args, DISCOVER_TIMEOUT_MS)
				.then(stdout => parseParadisRtkDiscover(stdout))
				.then(value => {
					this.missedCache.set(key, { at: this.now(), value });
					return value;
				})
				.finally(() => this.missedInflight.delete(key));
			this.missedInflight.set(key, running);
		}
		return running;
	}

	private fetchGainJson(options: IParadisRtkExecOptions): Promise<IParadisRtkGainJson> {
		return this.execCached(GAIN_JSON_ARGS, options, stdout => {
			try {
				return JSON.parse(stdout) as IParadisRtkGainJson;
			} catch (error) {
				this.logService.warn(`[ParadisRtk] failed to parse JSON output of 'rtk ${GAIN_JSON_ARGS.join(' ')}': ${error}`);
				throw new Error('rtk returned invalid JSON output');
			}
		});
	}

	/**
	 * 呼び出し側からの要求。ここを通ったものだけを「温め続ける対象」として覚える
	 * (バックグラウンドの取り直しはこの経路を通さないので、自分で自分を延命しない)。
	 */
	private execCached<T>(args: string[], options: IParadisRtkExecOptions, parse: (stdout: string) => T, idleTimeoutMs = WARM_IDLE_TIMEOUT_MS): Promise<T> {
		this.rememberWarmTarget(args, options, parse, idleTimeoutMs);
		return this.execCachedInternal(args, options, parse);
	}

	private rememberWarmTarget(args: string[], options: IParadisRtkExecOptions, parse: (stdout: string) => unknown, idleTimeoutMs: number): void {
		if (this.disposed || !this.backgroundWarm) {
			return;
		}
		const key = this.cacheKeyFor(args, options);
		const existing = this.warmTargets.get(key);
		if (existing) {
			existing.lastRequestedAt = this.now();
			// 実際に要求が来たなら、諦めていた対象も温め直す価値がある。
			existing.failures = 0;
		} else {
			// bypassCache は要求ごとの都合なので覚えない(温め直しは常に実行する)。
			const { bypassCache: _ignored, ...rest } = options;
			this.warmTargets.set(key, { args, options: rest, parse, idleTimeoutMs, lastRequestedAt: this.now(), failures: 0 });
		}
		if (this.warmTimer === undefined) {
			const timer = setInterval(() => { void this.runWarmPass(); }, WARM_INTERVAL_MS);
			// shared process の終了を、この定期処理だけのために引き止めない。
			(timer as { unref?: () => void }).unref?.();
			this.warmTimer = timer;
		}
	}

	/**
	 * 一度使われたレポートを定期的に取り直し、キャッシュが切れた状態を作らない。
	 * 直列に回すのは、誰も待っていない裏の処理で一時的にCPUを占めるのを避けるため。
	 */
	private async runWarmPass(): Promise<void> {
		for (const [key, target] of [...this.warmTargets]) {
			if (this.disposed) {
				return;
			}
			const now = this.now();
			if (now - target.lastRequestedAt >= target.idleTimeoutMs || target.failures >= WARM_MAX_CONSECUTIVE_FAILURES) {
				this.warmTargets.delete(key);
				continue;
			}
			// 直前に手動更新された等で十分新しいものは飛ばす(同じ実行を続けて2回しない)。
			const cached = this.cache.get(key);
			if (cached && now - cached.at < WARM_SKIP_IF_FRESHER_THAN_MS) {
				continue;
			}
			if (this.inflight.has(key)) {
				continue;
			}
			try {
				// 鮮度判定はここで済ませているので、キャッシュを見に行かせず必ず実行させる。
				await this.execCachedInternal(target.args, { ...target.options, bypassCache: true }, target.parse);
				target.failures = 0;
			} catch (error) {
				// 失敗してもキャッシュは壊さない(古い値が残るだけ)。
				target.failures++;
				this.logService.trace(`[ParadisRtk] background refresh failed for 'rtk ${target.args.join(' ')}': ${error}`);
				if (target.failures >= WARM_MAX_CONSECUTIVE_FAILURES) {
					this.warmTargets.delete(key);
				}
			}
		}
		if (this.warmTargets.size === 0 && this.warmTimer !== undefined) {
			clearInterval(this.warmTimer);
			this.warmTimer = undefined;
		}
	}

	private cacheKeyFor(args: string[], options: IParadisRtkExecOptions): string {
		return JSON.stringify([args, options.executablePath ?? '']);
	}

	private execCachedInternal<T>(args: string[], options: IParadisRtkExecOptions, parse: (stdout: string) => T): Promise<T> {
		const cacheKey = this.cacheKeyFor(args, options);
		if (!options.bypassCache) {
			const cached = this.cache.get(cacheKey);
			if (cached && this.now() - cached.at < CACHE_TTL_MS) {
				return Promise.resolve(cached.value as T);
			}
		}
		// bypassCache でも実行中の同一リクエストには相乗りする(結果はどのみち今まさに取り直したもの)。
		const inflight = this.inflight.get(cacheKey);
		if (inflight) {
			return inflight as Promise<T>;
		}

		const promise = this.exec(options.executablePath, args)
			.then(stdout => {
				const value = parse(stdout);
				if (!this.disposed) {
					this.pruneCache();
					this.cache.set(cacheKey, { at: this.now(), value });
				}
				return value;
			})
			.finally(() => {
				if (this.inflight.get(cacheKey) === promise) {
					this.inflight.delete(cacheKey);
				}
			});
		this.inflight.set(cacheKey, promise);
		return promise;
	}

	private pruneCache(): void {
		const now = this.now();
		for (const [key, entry] of this.cache) {
			if (now - entry.at >= CACHE_TTL_MS) {
				this.cache.delete(key);
			}
		}
	}

	/**
	 * rtk は PATH 上のものだけを見る(ccusage のような npx フォールバックは無い)。
	 * 明示パスが設定されている場合のみ、そのバイナリを直接実行する。
	 */
	private resolveCommand(explicitPath: string | undefined): string {
		if (explicitPath) {
			if (!path.isAbsolute(explicitPath)) {
				throw new Error(`paradis.rtk.executablePath must be an absolute path: ${explicitPath}`);
			}
			return explicitPath;
		}
		return 'rtk';
	}

	private async exec(explicitPath: string | undefined, args: string[], timeoutMs: number = EXEC_TIMEOUT_MS): Promise<string> {
		const command = this.resolveCommand(explicitPath);
		const env = paradisWithAbsolutePath(await this.cachedShellEnv.getEnv());
		// 明示パスが Windows の .cmd/.bat シムを指す場合は cmd.exe 経由にラップする
		// (shell 指定なしの execFile は CVE-2024-27980 対策後の Node では EINVAL になる)。
		// PATH 上の素のコマンド名 'rtk' は拡張子を持たないため対象外(npm 由来の rtk.cmd は
		// execFile('rtk') の解決対象にならない=従来どおり未インストール扱い)。
		const shimInvocation = process.platform === 'win32' ? paradisWrapWindowsScriptShim(command, args) : undefined;
		return new Promise<string>((resolve, reject) => {
			const execution: { child?: cp.ChildProcess; tracked?: IParadisTrackedChildProcess; completed: boolean } = { completed: false };
			execution.child = this.execFile(shimInvocation?.file ?? command, shimInvocation?.args ?? args, {
				encoding: 'utf8',
				maxBuffer: EXEC_MAX_BUFFER,
				windowsHide: true,
				windowsVerbatimArguments: shimInvocation !== undefined,
				cwd: paradisCliWorkingDirectory(),
				env: { ...env, NO_COLOR: '1' }
			}, (err, stdout, stderr) => {
				execution.completed = true;
				const timedOut = execution.tracked?.timedOut === true;
				execution.tracked?.dispose();
				if (err || timedOut) {
					if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
						// renderer 側はこの目印で「未インストール」の案内へ切り替える。
						this.logService.trace(`[ParadisRtk] rtk executable not found (${command})`);
						reject(new Error(`${PARADIS_RTK_NOT_FOUND_MARKER}: ${command} was not found on PATH`));
						return;
					}
					const message = stderr?.trim() || (timedOut ? `command timed out after ${timeoutMs}ms` : err!.message);
					this.logService.warn(`[ParadisRtk] ${command} ${args.join(' ')} failed: ${message}`);
					reject(new Error(message));
				} else {
					resolve(stdout);
				}
			});
			if (!execution.completed && execution.child) {
				execution.tracked = this.childProcesses.track(execution.child, timeoutMs);
			}
		});
	}

	dispose(): void {
		this.disposed = true;
		if (this.warmTimer !== undefined) {
			clearInterval(this.warmTimer);
			this.warmTimer = undefined;
		}
		this.warmTargets.clear();
		this.childProcesses.dispose();
	}
}

// ---------- text output parsing ----------

/** インパクトバーに使われる文字(列の末尾に付く装飾なので読み飛ばす)。 */
const IMPACT_BAR_PATTERN = /^[█░]+$/;
/** "Recent Commands" 行の先頭に付く記号(装飾)。ASCII しか含まないコマンド名とは衝突しない。 */
const HISTORY_ICON_PATTERN = /^[^\x00-\x7F]+\s+/;

/**
 * "1405.9M" のような接尾辞付きの数を数値へ直す。接尾辞が無い場合はそのままの数として読む。
 * 解釈できない場合は undefined(呼び出し側はその行を捨てる)。
 */
export function parseParadisRtkTokenAmount(raw: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?)([KMB])?$/.exec(raw);
	if (!match) {
		return undefined;
	}
	const value = Number(match[1]);
	switch (match[2]) {
		case 'K': return Math.round(value * 1e3);
		case 'M': return Math.round(value * 1e6);
		case 'B': return Math.round(value * 1e9);
		default: return value;
	}
}

/**
 * "3.9s" / "78ms" / "2m3s" のような単位混在の所要時間をミリ秒へ直す。
 * 解釈できない場合は undefined。
 */
export function parseParadisRtkDurationMs(raw: string): number | undefined {
	if (!/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(raw)) {
		return undefined;
	}
	const unitPattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
	let total = 0;
	let match: RegExpExecArray | null;
	while ((match = unitPattern.exec(raw)) !== null) {
		const value = Number(match[1]);
		switch (match[2]) {
			case 'ms': total += value; break;
			case 's': total += value * 1000; break;
			case 'm': total += value * 60_000; break;
			case 'h': total += value * 3_600_000; break;
		}
	}
	return total;
}

/**
 * 見出し行から次の見出し(装飾でも表の行でもない、英字だけの行)までを切り出す。
 * 見出しが無ければ空配列(＝セクションごと壊れていれば呼び出し側は空を返す)。
 */
function sliceSection(stdout: string, heading: string): string[] {
	const lines = stdout.split(/\r?\n/);
	const start = lines.findIndex(line => line.trim() === heading);
	if (start < 0) {
		return [];
	}
	const section: string[] = [];
	for (const line of lines.slice(start + 1)) {
		if (/^[A-Za-z][A-Za-z ]*$/.test(line.trim())) {
			break;
		}
		section.push(line);
	}
	return section;
}

/**
 * `rtk gain` の "By Command" 表をパースする。
 *
 * 列は幅で右寄せ・切り詰めされるため、桁数が増えると列同士の隙間が1文字まで詰まりうる。
 * 位置ではなく右端から数えて読む(末尾のインパクトバー → Time → Avg% → Saved → Count の順に
 * 取り除き、残りをコマンド名とする)ことで、幅の変化に影響されないようにしている。
 */
export function parseParadisRtkByCommand(stdout: string): IParadisRtkCommandRow[] {
	const rows: IParadisRtkCommandRow[] = [];
	for (const line of sliceSection(stdout, 'By Command')) {
		const tokens = line.trim().split(/\s+/);
		// 表の行は必ず "N." で始まる(区切り線・ヘッダーはここで落ちる)。
		if (!/^\d+\.$/.test(tokens[0] ?? '')) {
			continue;
		}
		while (tokens.length > 0 && IMPACT_BAR_PATTERN.test(tokens[tokens.length - 1])) {
			tokens.pop();
		}
		if (tokens.length < 6) {
			continue;
		}
		const avgTimeMs = parseParadisRtkDurationMs(tokens.pop()!);
		const percent = /^(\d+(?:\.\d+)?)%$/.exec(tokens.pop()!);
		const savedTokens = parseParadisRtkTokenAmount(tokens.pop()!);
		// Count は現行の rtk では常に生整数だが、将来 "1,234" や "1.2K" になっても読めるよう
		// savedTokens と同じパーサーを通す(桁区切りだけ先に剥がす)。
		const count = parseParadisRtkTokenAmount((tokens[tokens.length - 1] ?? '').replace(/,/g, ''));
		if (count !== undefined) {
			tokens.pop();
		}
		const command = tokens.slice(1).join(' ');
		if (avgTimeMs === undefined || !percent || savedTokens === undefined || count === undefined || command.length === 0) {
			continue;
		}
		rows.push({ command, count, savedTokens, avgSavingsPct: Number(percent[1]), avgTimeMs });
	}
	return rows;
}

/**
 * `rtk gain -H` の "Recent Commands" をパースする。
 * 形式は `MM-DD HH:MM <記号> <コマンド> -N% (<トークン>)`。記号は装飾なので捨てる。
 */
export function parseParadisRtkHistory(stdout: string): IParadisRtkHistoryEntry[] {
	const entries: IParadisRtkHistoryEntry[] = [];
	for (const line of sliceSection(stdout, 'Recent Commands')) {
		// トークン数は "(924)" のときも "(48.5K)" のときもある。節約率はほぼ常に "-N%" だが、
		// 増加(悪化)側を "+N%" で出す可能性も考えて符号は両方受け付ける。
		const match = /^(\d{2}-\d{2} \d{2}:\d{2})\s+(.*?)\s+[-+]?(\d+(?:\.\d+)?)%\s+\((\d+(?:\.\d+)?[KMB]?)\)$/.exec(line.trim());
		if (!match) {
			continue;
		}
		const command = match[2].replace(HISTORY_ICON_PATTERN, '').trim();
		const tokens = parseParadisRtkTokenAmount(match[4]);
		if (command.length === 0 || tokens === undefined) {
			continue;
		}
		// 節約率は "-42%"(42%削減)の形で出るので、大きさだけを持つ。
		entries.push({ timestampLabel: match[1], command, savingsPct: Number(match[3]), tokens });
	}
	return entries;
}

// ccusage と同じく、shared process と REH の双方へ同じ形で生やす。
export class ParadisRtkChannel<TContext = string> implements IServerChannel<TContext> {

	constructor(private readonly service: ParadisRtkService) { }

	listen<T>(_ctx: TContext, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	call<T>(_ctx: TContext, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		const options = (args[0] ?? {}) as IParadisRtkExecOptions;
		switch (command) {
			case 'fetchToday': return this.service.fetchToday() as Promise<T>;
			case 'fetchSummary': return this.service.fetchSummary(options) as Promise<T>;
			case 'fetchDaily': return this.service.fetchDaily(options) as Promise<T>;
			case 'fetchByCommand': return this.service.fetchByCommand(options) as Promise<T>;
			case 'fetchRecentHistory': return this.service.fetchRecentHistory(options) as Promise<T>;
			case 'fetchHistoryStats': return this.service.fetchHistoryStats(args[0] as IParadisRtkHistoryStatsOptions) as Promise<T>;
			case 'fetchMissed': return this.service.fetchMissed(args[0] as IParadisRtkMissedOptions) as Promise<T>;
			default:
				throw new Error(`Method not found: ${command}`);
		}
	}
}

/**
 * serverServices.ts(REH)から1行で呼べるファクトリ。
 * rtk はコマンドを実行したマシンのローカルDBに記録するため、SSH/WSL で接続している間の
 * 節約量は接続先に貯まる。手元の shared process だけを見ているとその分がまるごと欠けるので、
 * 同じチャネルを接続先にも生やして、クライアントから繋いでいる先へ聞けるようにする。
 * サーバー側は configurationService/args を持たないため、シェル環境の解決は行わず
 * サーバープロセスが継承した PATH をそのまま使う(ccusage の server 版と同じ)。
 */
export function registerParadisRtkForServer<TContext>(server: IPCServer<TContext>, logService: ILogService): IDisposable {
	const service = new ParadisRtkService(logService, undefined, undefined, cp.execFile, Date.now, false);
	server.registerChannel(PARADIS_RTK_CHANNEL, new ParadisRtkChannel<TContext>(service));
	return { dispose: () => service.dispose() };
}

/**
 * sharedProcessMain.ts の PARA-PATCH 点から1行で呼べるファクトリ。
 */
export function registerParadisRtk(server: IPCServer<string>, logService: ILogService, configurationService: IConfigurationService, args: NativeParsedArgs): IDisposable {
	const service = new ParadisRtkService(logService, configurationService, args);
	server.registerChannel(PARADIS_RTK_CHANNEL, new ParadisRtkChannel<string>(service));
	// バックグラウンド更新のタイマーを止める(unref 済みだが、明示的に畳んでおく)。
	return { dispose: () => service.dispose() };
}

const RTK_COMMAND_WORD = /^[a-z][a-z0-9_-]*$/;
const RTK_THREE_WORD_TOOLS = new Set(['git', 'gh', 'cargo', 'npm', 'pnpm', 'yarn', 'docker', 'kubectl', 'go']);

/**
 * コマンドの先頭の語（2 語、git・gh などは 3 語）だけを返す。語は `^[a-z][a-z0-9_-]*$` に当たるものだけ残し、
 * 引数（URL・パス・`TOKEN=...` など）は画面に出さない。先頭の語が当たらなければ空文字。履歴の DB の側は
 * paradisRtkHistoryDb.ts の SQL が同じ規則でまとめる。
 */
export function paradisRtkCommandHead(command: string): string {
	const words = command.trim().split(/\s+/);
	const head: string[] = [];
	const max = RTK_THREE_WORD_TOOLS.has(words[1] ?? '') ? 3 : 2;
	for (const word of words) {
		if (head.length >= max || !RTK_COMMAND_WORD.test(word)) {
			break;
		}
		head.push(word);
	}
	return head.join(' ');
}

/** `rtk discover -f json` の supported を読む。形が違う行・コマンドの名前が読めない行は飛ばす。 */
export function parseParadisRtkDiscover(stdout: string): IParadisRtkMissedCommand[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		throw new Error('rtk returned invalid JSON output');
	}
	const supported = (parsed as { supported?: unknown } | undefined)?.supported;
	if (!Array.isArray(supported)) {
		return [];
	}
	const result: IParadisRtkMissedCommand[] = [];
	for (const row of supported) {
		const command = typeof row?.command === 'string' ? paradisRtkCommandHead(row.command) : '';
		if (!command) {
			continue;
		}
		result.push({
			command,
			rtkEquivalent: typeof row.rtk_equivalent === 'string' ? row.rtk_equivalent : '',
			count: typeof row.count === 'number' ? row.count : 0,
			estimatedSavedTokens: typeof row.estimated_savings_tokens === 'number' ? row.estimated_savings_tokens : 0,
		});
	}
	return result.sort((a, b) => b.estimatedSavedTokens - a.estimatedSavedTokens);
}
