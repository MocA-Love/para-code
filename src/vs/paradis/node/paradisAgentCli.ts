/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// shared process から Claude Code / Codex / Antigravity CLI の CLI を短時間だけ起こすための共通部品。
//
// - 実行ファイルの解決: GUI 起動ではログインシェルの PATH が継承されないことがあるので、
//   PATH で見つからなければ、よくあるインストール先を直接見る。limitsMonitor・ccusage・codexAccounts・
//   Claude のアカウント追加・hook の信頼・モデル一覧がここを使う（候補の場所はここだけで決める）。
// - Para Code のペイン用ランチャー（`resources/paradis/bin/codex`）は PATH から外して探す。
//   あれはターミナルの中で使う入口で、裏で CLI を起こす用途に挟む意味が無い。
// - 起動した子プロセスは、時間切れでも、このプロセスが終わるときでも、必ずツリーごと止める。

import * as cp from 'child_process';
import * as fs from 'fs';
import { homedir } from 'os';
import { delimiter, isAbsolute, join } from '../../base/common/path.js';
import { findExecutable } from '../../base/node/processes.js';
import { paradisWrapWindowsScriptShim } from '../common/paradisWindowsScriptShim.js';
import { paradisWatchChildOwner } from './paradisChildOwnerWatch.js';
import { paradisKillChildProcessTree, paradisKillExitedProcessGroup } from './paradisKillChildProcess.js';

export type ParadisAgentCliName = 'claude' | 'codex' | 'ccusage' | 'agy';

export interface IParadisResolveAgentCliOptions {
	/** PATH から外すディレクトリ（Para Code のペイン用ランチャーの置き場所など）。 */
	readonly excludeDirs?: readonly string[];
	/**
	 * PATH 上にあるかを、ファイルを探す代わりにこの関数で確かめる（`<名前> --version` を動かして
	 * 確かめる limitsMonitor・ccusage 用）。true ならその名前（パスではなく）を返す。
	 */
	readonly isOnPath?: (name: string) => Promise<boolean>;
	/** 既定は実行できるファイルか（Windows はファイルがあるか）。 */
	readonly fileExists?: (path: string) => Promise<boolean>;
	/** テスト用。既定は `os.homedir()`。 */
	readonly homeDir?: string;
	readonly platform?: NodeJS.Platform;
}

function defaultFileExists(path: string): Promise<boolean> {
	const mode = process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
	return new Promise(resolve => fs.access(path, mode, error => resolve(!error)));
}

/** 探すファイル名（Windows は拡張子つきを先に）。 */
export function paradisAgentCliFileNames(name: ParadisAgentCliName, platform: NodeJS.Platform = process.platform): string[] {
	if (platform !== 'win32') {
		return [name];
	}
	// ccusage は npm のシム（.cmd）で入ることがほとんどなので、それを先に見る
	return name === 'ccusage' ? [`${name}.cmd`, `${name}.exe`, name] : [`${name}.exe`, `${name}.cmd`, name];
}

/** PATH に無いときに直接見る、よくあるインストール先（見る順）。 */
export function paradisAgentCliFallbackDirs(name: ParadisAgentCliName, home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
	const isWindows = platform === 'win32';
	if (name === 'ccusage') {
		return isWindows
			? [join(home, 'AppData', 'Roaming', 'npm'), join(home, '.bun', 'bin')]
			: [join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.local', 'bin'), join(home, '.deno', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
	}
	const dirs = isWindows
		? [join(home, '.local', 'bin'), join(home, 'AppData', 'Roaming', 'npm')]
		: [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
	if (name === 'claude') {
		// 旧来の「ローカルインストール」（`claude migrate-installer` 以前）の置き場所。ネイティブ版の
		// `~/.local/bin` の次に見る（Homebrew や `/usr/local/bin` に古い版が残っていても、こちらを先に採る）
		dirs.splice(1, 0, join(home, '.claude', 'local'));
	} else if (isWindows) {
		// Windows の Codex のインストーラーの置き場所
		dirs.push(join(home, '.codex', 'bin'));
	}
	return dirs;
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
	const normalize = (value: string) => {
		const trimmed = value.replace(/[\\/]+$/, '');
		return platform === 'win32' ? trimmed.replace(/\\/g, '/').toLowerCase() : trimmed;
	};
	return normalize(a) === normalize(b);
}

/**
 * CLI の実行ファイルを探す。見つからなければ undefined。
 */
export async function paradisResolveAgentCli(name: ParadisAgentCliName, env: NodeJS.ProcessEnv, options: IParadisResolveAgentCliOptions = {}): Promise<string | undefined> {
	const platform = options.platform ?? process.platform;
	const fileExists = options.fileExists ?? defaultFileExists;
	const names = paradisAgentCliFileNames(name, platform);
	if (options.isOnPath !== undefined) {
		for (const candidate of names) {
			if (await options.isOnPath(candidate)) {
				return candidate;
			}
		}
	} else {
		const excludeDirs = (options.excludeDirs ?? []).filter(dir => dir.length > 0);
		const pathValue = env.PATH ?? env.Path ?? '';
		// 相対パスの要素は除く（確かめる場所と、別の作業ディレクトリで起動する場所で指す先がずれるため）。
		const paths = pathValue.split(delimiter).filter(entry => entry.length > 0 && isAbsolute(entry) && !excludeDirs.some(dir => samePath(entry, dir, platform)));
		const found = paths.length > 0 ? await findExecutable(name, undefined, paths, env, fileExists) : undefined;
		if (found !== undefined) {
			return found;
		}
	}
	for (const dir of paradisAgentCliFallbackDirs(name, options.homeDir ?? homedir(), platform)) {
		for (const candidate of names) {
			const fullPath = join(dir, candidate);
			if (await fileExists(fullPath)) {
				return fullPath;
			}
		}
	}
	return undefined;
}

/**
 * 裏で CLI を起こすときの環境変数。Para Code のペインに結び付く変数（`PARA_CODE_*`）は外す。
 * これが残っていると、CLI が起動した hook が「どこかのペインの出来事」として通知へ流れうる。
 */
export function paradisDetachedAgentCliEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (!key.startsWith('PARA_CODE_')) {
			result[key] = value;
		}
	}
	return result;
}

/**
 * {@link paradisSpawnAgentCli} で起こして（POSIX は自分のプロセスグループで）、まだ終わっていない子。
 * 値は、終わるときに SIGTERM の後すぐ SIGKILL まで送ってよいか（{@link paradisRunAgentCli} の版・一覧を読むだけの CLI）。
 */
const runningAgentClis = new Map<cp.ChildProcess, boolean>();
/** {@link paradisKillRunningAgentClis} で止めた子。{@link paradisRunAgentCli} は途中の出力を結果にせず失敗にする。 */
const stoppedForShutdown = new WeakSet<cp.ChildProcess>();
let exitListenerInstalled = false;

/**
 * {@link paradisSpawnAgentCli} で起こして、まだ終わっていない子をグループ（Windows はツリー）ごと止める
 * （{@link paradisRunAgentCli} の版・一覧の確認と、モデル一覧などの codex app-server）。
 * このプロセス（shared process・REH サーバー）が終わるときに呼ぶ（fork の登録の後始末と、process の `exit`）。
 * 子は親と一緒には終わらないので、呼ばないと時間切れを待っていた CLI とその子孫が launchd の子として残る。
 * shared process は終わる合図で後始末をした後、Electron に止められて `exit` が来ないことがあるので、後始末からも呼ぶ。
 *
 * 終わる間際でタイマーは動かないので、POSIX は SIGTERM を送り、{@link paradisRunAgentCli} の子（版・一覧を読むだけの
 * CLI）にだけ猶予を置かず SIGKILL も送る。設定を書きうる `codex app-server`（hook の信頼など）は SIGTERM だけにし、
 * 自分で後始末して終わらせる。Windows は taskkill を同期で待つ。
 */
export function paradisKillRunningAgentClis(platform: NodeJS.Platform = process.platform): void {
	for (const [child, force] of [...runningAgentClis]) {
		runningAgentClis.delete(child);
		const pid = child.pid;
		if (typeof pid !== 'number' || child.exitCode !== null || child.signalCode !== null) {
			continue;
		}
		stoppedForShutdown.add(child);
		try {
			if (platform === 'win32') {
				cp.execFileSync(join(process.env['WINDIR'] || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 5_000 });
			} else {
				process.kill(-pid, 'SIGTERM');
				if (force) {
					process.kill(-pid, 'SIGKILL');
				}
			}
		} catch {
			// もう終わっている
		}
	}
}

function trackRunningAgentCli(child: cp.ChildProcess, force: boolean): void {
	runningAgentClis.set(child, force);
	const untrack = () => runningAgentClis.delete(child);
	child.once('exit', untrack);
	child.once('error', untrack);
	if (!exitListenerInstalled) {
		exitListenerInstalled = true;
		process.on('exit', () => paradisKillRunningAgentClis());
	}
}

/**
 * 子プロセスを起こす。Windows の .cmd/.bat シムは cmd.exe で包む
 * （包まずに spawn すると CVE-2024-27980 対策後の Node では EINVAL になる）。
 *
 * `args` は固定文字列だけを渡すこと（{@link paradisWrapWindowsScriptShim} の注意を参照）。
 */
export function paradisSpawnAgentCli(command: string, args: readonly string[], options: { readonly env: NodeJS.ProcessEnv; readonly cwd?: string; readonly processGroup?: boolean; readonly forceStopOnShutdown?: boolean }): cp.ChildProcessWithoutNullStreams {
	const shim = process.platform === 'win32' ? paradisWrapWindowsScriptShim(command, args) : undefined;
	const child = cp.spawn(shim?.file ?? command, shim?.args ?? [...args], {
		env: options.env,
		cwd: options.cwd,
		// POSIX で自分のプロセスグループを持たせる（止めるときにグループごと止めるため。
		// paradisKillChildProcessTree の processGroup）。Windows はツリーごと止めるので要らない。
		detached: options.processGroup === true && process.platform !== 'win32',
		stdio: ['pipe', 'pipe', 'pipe'],
		windowsHide: true,
		windowsVerbatimArguments: shim !== undefined,
	});
	// このプロセスが終わるときに止められるよう覚える（POSIX はグループで止めるので、グループの先頭にしたものだけ）
	if (options.processGroup === true || process.platform === 'win32') {
		trackRunningAgentCli(child, options.forceStopOnShutdown === true);
	}
	// このプロセスが終了の合図も `exit` も出さずに終わったとき（main を SIGTERM で止めた・落ちた）は上の後始末が動かないので、
	// 別のプロセス（sh）の見張りがグループごと止める。Windows には見張りが無い
	if (options.processGroup === true) {
		// 版・一覧を読むだけの CLI 以外（設定を書きうる `codex app-server`）には SIGTERM だけを送り、自分で後始末させる
		paradisWatchChildOwner(child.pid, 'paradis-agent-cli-watch', { termOnly: options.forceStopOnShutdown !== true });
	}
	return child;
}

export interface IParadisRunAgentCliResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number | null;
	/** {@link IParadisRunAgentCliOptions.stopWhen} が true を返したので、終わるのを待たずに止めた。 */
	readonly stopped?: boolean;
}

export interface IParadisRunAgentCliOptions {
	readonly env: NodeJS.ProcessEnv;
	readonly cwd?: string;
	/** 書き込んだあと stdin を閉じる。 */
	readonly stdin?: string;
	readonly timeoutMs: number;
	/** stdout / stderr それぞれの上限。超えた分は捨てる。 */
	readonly maxOutputBytes?: number;
	/**
	 * 出力が届くたびに、ここまでの stdout / stderr で呼ぶ。true を返したら、終わるのを待たずにグループごと止め、
	 * そこまでの出力を `stopped: true` で返す（ログインを待ち続ける CLI を時間切れまで待たないため）。
	 */
	readonly stopWhen?: (stdout: string, stderr: string) => boolean;
}

const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** {@link paradisRunAgentCli} が時間切れで止めたときの例外。 */
export class ParadisAgentCliTimeoutError extends Error {
	constructor(command: string, timeoutMs: number) {
		super(`${command} timed out after ${timeoutMs}ms`);
		this.name = 'ParadisAgentCliTimeoutError';
	}
}

/**
 * CLI を1回だけ動かして出力を集める。起動できない・時間切れのときは例外にする。
 * 終了コードが 0 以外でも例外にはしない（呼び出し側が出力を見て判断する）。
 */
export function paradisRunAgentCli(command: string, args: readonly string[], options: IParadisRunAgentCliOptions): Promise<IParadisRunAgentCliResult> {
	return new Promise((resolve, reject) => {
		const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
		let child: cp.ChildProcessWithoutNullStreams;
		try {
			// 自分のプロセスグループで起こし、時間切れのときはグループごと止める（CLI が起こした子まで残さない）。
			child = paradisSpawnAgentCli(command, args, { env: options.env, cwd: options.cwd, processGroup: true, forceStopOnShutdown: true });
		} catch (error) {
			reject(error);
			return;
		}
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let settled = false;
		const finish = (error: Error | undefined, exitCode: number | null) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			if (error) {
				reject(error);
				return;
			}
			resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode });
		};
		const timer = setTimeout(() => {
			paradisKillChildProcessTree(child, undefined, { processGroup: true });
			finish(new ParadisAgentCliTimeoutError(command, options.timeoutMs), null);
		}, options.timeoutMs);
		const checkStop = () => {
			if (settled || options.stopWhen === undefined) {
				return;
			}
			const out = Buffer.concat(stdout).toString('utf8');
			const err = Buffer.concat(stderr).toString('utf8');
			if (options.stopWhen(out, err)) {
				settled = true;
				clearTimeout(timer);
				paradisKillChildProcessTree(child, undefined, { processGroup: true });
				resolve({ stdout: out, stderr: err, exitCode: null, stopped: true });
			}
		};
		child.stdout.on('data', (chunk: Buffer) => {
			if (stdoutBytes < maxBytes) {
				stdout.push(chunk);
				stdoutBytes += chunk.length;
			}
			checkStop();
		});
		child.stderr.on('data', (chunk: Buffer) => {
			if (stderrBytes < maxBytes) {
				stderr.push(chunk);
				stderrBytes += chunk.length;
			}
			checkStop();
		});
		child.on('error', error => finish(error, null));
		// CLI が終わった時点で、グループに残した子（裏で起こしたものなど）も止める。
		child.on('exit', () => paradisKillExitedProcessGroup(child));
		// 終わるときに止めた CLI の途中の出力は結果にしない（空の一覧などを正しい答えとして扱わせない）
		child.on('close', code => finish(stoppedForShutdown.has(child) ? new Error(`${command} was stopped because this process is shutting down`) : undefined, code));
		// 子が先に終わると stdin への書き込みは EPIPE になる。そのときは close の結果で判断する
		child.stdin.on('error', () => { /* handled by close */ });
		if (options.stdin !== undefined) {
			child.stdin.write(options.stdin);
		}
		child.stdin.end();
	});
}
