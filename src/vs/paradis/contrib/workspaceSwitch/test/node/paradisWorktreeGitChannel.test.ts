/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import * as cp from 'child_process';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { timeout } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ParadisCachedShellEnv } from '../../../../../platform/shell/node/paradisCachedShellEnv.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IPCServer } from '../../../../../base/parts/ipc/common/ipc.js';
import { NativeParsedArgs } from '../../../../../platform/environment/common/argv.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { paradisGitWithoutHooksArgs } from '../../../../common/paradisForkWorktreeHooks.js';
import { paradisClassifyDiffStatFailure, ParadisWorktreeGitChannel, ParadisWorktreeGitService, registerParadisWorktreeGit, registerParadisWorktreeGitForServer } from '../../node/paradisWorktreeGitChannel.js';
import { ParadisGithubCallLog, paradisClearGithubCallSink, paradisSetGithubCallSink } from '../../../githubMetrics/common/paradisGithubMetrics.js';
import { ParadisGithubRateLimitPause } from '../../../githubMetrics/common/paradisGithubRateLimitPause.js';
import { PARADIS_GITHUB_REFERENCE_QUERY } from '../../../../common/paradisIssueDetection.js';

interface IExecFileCall {
	command: string;
	args: string[];
	env: NodeJS.ProcessEnv | undefined;
}

function createExecFile(calls: IExecFileCall[]): typeof cp.execFile {
	return ((command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
		calls.push({ command, args: [...args], env: options.env });
		queueMicrotask(() => callback(null, '', ''));
		return {} as cp.ChildProcess;
	}) as typeof cp.execFile;
}

/** runGit が spawn する git の代わり。`respond` が子の終わり方を決める（呼ばなければ止められるまで動き続ける）。 */
class FakeGitChild extends EventEmitter {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly signals: string[] = [];
	constructor(private readonly onKill: (child: FakeGitChild, signal: string) => void = () => undefined) {
		super();
	}
	kill(signal: string): boolean {
		this.signals.push(signal);
		this.onKill(this, signal);
		return true;
	}
	finish(code: number | null, stdout = '', stderr = ''): void {
		this.stdout.end(stdout);
		this.stderr.end(stderr);
		this.emit('exit', code);
		setTimeout(() => this.emit('close', code), 0);
	}
}

interface ISpawnCall {
	readonly args: readonly string[];
	readonly options: cp.SpawnOptions;
	readonly child: FakeGitChild;
}

function createSpawn(calls: ISpawnCall[], start: (child: FakeGitChild, args: readonly string[]) => void, onKill?: (child: FakeGitChild, signal: string) => void): typeof cp.spawn {
	return ((_command: string, args: readonly string[], options: cp.SpawnOptions) => {
		const child = new FakeGitChild(onKill);
		calls.push({ args, options, child });
		queueMicrotask(() => start(child, args));
		return child as unknown as cp.ChildProcess;
	}) as unknown as typeof cp.spawn;
}

suite('ParadisWorktreeGitService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('runs git worktree commands with the resolved shell PATH', async () => {
		const calls: IExecFileCall[] = [];
		const service = new ParadisWorktreeGitService(
			new NullLogService(),
			undefined,
			undefined,
			createExecFile(calls),
			async () => ({ PATH: '/opt/homebrew/bin:/usr/bin', PARADIS_TEST_ENV: 'shell' }),
		);

		await service.addWorktree({
			repoPath: '/repo',
			worktreePath: '/repo-worktrees/feature-lfs',
			newBranch: 'feature-lfs',
			baseRef: 'main',
		});

		// 偽の git は `config --get` にも成功で答える（＝利用者が checkout.workers を決めている）ので、-c は足さない
		// 3 本目は、ベースブランチが fork から来た PR のものか（エージェントの信頼を先に書いてよいか）の確かめ
		assert.deepStrictEqual(calls.map(call => call.command), ['git', 'git', 'git', 'git']);
		assert.deepStrictEqual(calls.map(call => call.args), [
			['-C', '/repo', 'worktree', 'prune'],
			['-C', '/repo', 'config', '--get', 'checkout.workers'],
			['-C', '/repo', 'config', '-z', '--get-regexp', '^branch\\..*\\.paradisforkpullrequest$'],
			['-C', '/repo', 'worktree', 'add', '--no-track', '-b', 'feature-lfs', '/repo-worktrees/feature-lfs', 'main'],
		]);
		assert.strictEqual(calls[0].env?.PATH, '/opt/homebrew/bin:/usr/bin');
		assert.strictEqual(calls[3].env?.PATH, '/opt/homebrew/bin:/usr/bin');
		assert.strictEqual(calls[3].env?.PARADIS_TEST_ENV, 'shell');
	});

	test('checks out a new worktree with one worker per core only when checkout.workers is unset', async () => {
		// `git config --get` の終了コード: 1 は未設定、128 などは読めなかった（git の既定のまま作る）
		const addArgsWhenConfigExits = async (configExitCode: number) => {
			const added: string[][] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, ((_command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				if (args.includes('config')) {
					queueMicrotask(() => callback(Object.assign(new Error(`exit ${configExitCode}`), { code: configExitCode }), '', ''));
				} else {
					if (args.includes('add')) {
						added.push([...args]);
					}
					queueMicrotask(() => callback(null, '', ''));
				}
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile, async () => ({}));
			await service.addWorktree({ repoPath: '/repo', worktreePath: '/repo-worktrees/x', newBranch: 'x', baseRef: 'main' });
			return added;
		};

		assert.deepStrictEqual({ unset: await addArgsWhenConfigExits(1), unreadable: await addArgsWhenConfigExits(128) }, {
			unset: [['-C', '/repo', '-c', 'checkout.workers=0', 'worktree', 'add', '--no-track', '-b', 'x', '/repo-worktrees/x', 'main']],
			// 元のブランチが fork から来た PR のものかも読めないので、hook は使わせない
			unreadable: [['-C', '/repo', ...paradisGitWithoutHooksArgs(), 'worktree', 'add', '--no-track', '-b', 'x', '/repo-worktrees/x', 'main']],
		});
	});

	test('falls back to the inherited process env when shell resolution fails', async () => {
		const calls: IExecFileCall[] = [];
		let resolverCalls = 0;
		const service = new ParadisWorktreeGitService(
			new NullLogService(),
			undefined,
			undefined,
			createExecFile(calls),
			async () => {
				resolverCalls++;
				throw new Error('shell resolution timed out');
			},
		);

		await service.addWorktree({
			repoPath: '/repo',
			worktreePath: '/repo-worktrees/feature-lfs',
			newBranch: 'feature-lfs',
			baseRef: 'main',
		});

		assert.deepStrictEqual({ resolverCalls, paths: calls.map(call => call.env?.PATH) }, {
			resolverCalls: 1,
			paths: [process.env.PATH, process.env.PATH, process.env.PATH, process.env.PATH],
		});
	});

	test('retries shell resolution after the failure cooldown', async () => {
		let now = 0;
		let resolverCalls = 0;
		const cachedEnv = new ParadisCachedShellEnv(
			new NullLogService(),
			'ParadisWorktreeGitTest',
			async () => {
				resolverCalls++;
				if (resolverCalls === 1) {
					throw new Error('shell resolution timed out');
				}
				return { PATH: '/resolved/bin' };
			},
			() => now,
		);

		const first = await cachedEnv.getEnv();
		const cachedFallback = await cachedEnv.getEnv();
		now = 5_000;
		const retried = await cachedEnv.getEnv();

		assert.deepStrictEqual({ resolverCalls, first: first.PATH, cached: cachedFallback.PATH, retried: retried.PATH }, {
			resolverCalls: 2,
			first: process.env.PATH,
			cached: process.env.PATH,
			retried: '/resolved/bin',
		});
	});

	test('resolves the shell environment only once and reuses it across execs', async () => {
		const calls: IExecFileCall[] = [];
		let resolverCalls = 0;
		const service = new ParadisWorktreeGitService(
			new NullLogService(),
			undefined,
			undefined,
			createExecFile(calls),
			async () => {
				resolverCalls++;
				return { PATH: '/opt/homebrew/bin:/usr/bin' };
			},
		);

		// prune + config + add で execFile は3回呼ばれるが、シェル環境の解決は1回だけであるべき
		await service.addWorktree({
			repoPath: '/repo',
			worktreePath: '/repo-worktrees/feature-lfs',
			newBranch: 'feature-lfs',
			baseRef: 'main',
		});
		await service.listBranches('/repo');

		assert.strictEqual(resolverCalls, 1);
		assert.ok(calls.length > 2);
		for (const call of calls) {
			assert.strictEqual(call.env?.PATH, '/opt/homebrew/bin:/usr/bin');
		}
	});

	suite('WSL namespace dispatch', () => {
		const WSL_REPO = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo';
		const WSL_WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\u\\wt';
		const LOGIN_PATH = '/home/u/.local/bin:/usr/bin';
		/** ログインシェルの PATH を取りに行く一手。プロファイルの出力に紛れても目印で拾える。 */
		const isLoginPathProbe = (args: readonly string[]) => args.includes('-lc');
		const probeStdout = `Welcome to Ubuntu!\n__paracode_wsl_path__=${LOGIN_PATH}\n`;
		/** ディストロの中で実際に走るコマンドの部分だけを取り出す（前置きの env / sh は除く）。 */
		const runnerArgs = (args: readonly string[]) => args.slice(args.indexOf('cd -- "$0" && exec "$@"') + 1);

		/** Windows ホストを装ったサービス。wsl.exe への振り分けはホスト OS 判定で決まるため。 */
		function createWindowsHostService(handler: (command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => void): ParadisWorktreeGitService {
			return new ParadisWorktreeGitService(
				new NullLogService(),
				undefined,
				undefined,
				handler as unknown as typeof cp.execFile,
				async () => ({}),
				true,
			);
		}

		test('runs git inside the distro with distro-relative paths and the login PATH', async () => {
			const calls: Array<{ command: string; args: readonly string[]; cwd?: string; wslenv?: string }> = [];
			const service = createWindowsHostService((command, args, options, callback) => {
				calls.push({ command, args, cwd: options.cwd as string | undefined, wslenv: (options.env as NodeJS.ProcessEnv | undefined)?.WSLENV });
				callback(null, isLoginPathProbe(args) ? probeStdout : '3\t1\tsrc/a.ts\n', '');
			});

			assert.deepStrictEqual(await service.getDiffStat(WSL_REPO), { insertions: 3, deletions: 1 });
			assert.deepStrictEqual(calls, [
				// System32 が無い環境（CI の macOS/Linux）では PATH 解決へ委ねる
				{ command: 'wsl.exe', args: ['-d', 'Ubuntu', '-e', 'bash', '-lc', 'printf \'\\n%s%s\\n\' \'__paracode_wsl_path__=\' "$PATH"'], cwd: undefined, wslenv: undefined },
				{
					command: 'wsl.exe',
					// ログインシェルは通さない（プロファイルの出力が git の stdout に混ざるため）。
					// 代わりに env で PATH だけ被せ、作業ディレクトリは sh の cd で入る。
					args: ['-d', 'Ubuntu', '-e', 'env', `PATH=${LOGIN_PATH}`, 'sh', '-c', 'cd -- "$0" && exec "$@"', '/', 'git', '-C', '/home/u/repo', 'diff', 'HEAD', '--numstat'],
					cwd: undefined,
					// WSLENV を通さないと GIT_TERMINAL_PROMPT がディストロ内へ届かない
					wslenv: 'GIT_TERMINAL_PROMPT',
				},
			]);
		});

		test('runs gh inside the distro, anchored by cd instead of a UNC cwd', async () => {
			const calls: Array<{ command: string; args: readonly string[]; cwd?: string }> = [];
			const service = createWindowsHostService((command, args, options, callback) => {
				calls.push({ command, args, cwd: options.cwd as string | undefined });
				if (isLoginPathProbe(args)) { callback(null, probeStdout, ''); return; }
				callback(null, runnerArgs(args)[1] === 'git' ? 'feat/x\n' : JSON.stringify({
					number: 7, title: 'x', url: 'https://example.com/pr/7', state: 'OPEN', isDraft: true, headRefName: 'feat/x',
				}), '');
			});

			assert.deepStrictEqual(await service.getPrStatus(WSL_REPO), {
				number: 7, title: 'x', url: 'https://example.com/pr/7', state: 'draft',
			});
			// PATH の取得はディストロにつき一度だけで、以降の実行では再利用される
			assert.deepStrictEqual(calls.filter(call => isLoginPathProbe(call.args)).length, 1);
			assert.deepStrictEqual(calls.slice(1).map(call => ({ command: call.command, cwd: call.cwd, runner: runnerArgs(call.args) })), [
				{ command: 'wsl.exe', cwd: undefined, runner: ['/', 'git', '-C', '/home/u/repo', 'rev-parse', '--abbrev-ref', 'HEAD'] },
				{ command: 'wsl.exe', cwd: undefined, runner: ['/home/u/repo', 'gh', 'pr', 'view', '--json', 'number,title,url,state,isDraft,headRefName'] },
			]);
		});

		test('keeps a free-text lock reason that looks like a Windows path out of the namespace check', async () => {
			// `--reason` の値はユーザーの自由入力。ここをパスとして扱うと、ロックの掛け直しが
			// 名前空間の不一致として弾かれ、削除できていないのにロックだけ消える。
			const runners: string[][] = [];
			const service = createWindowsHostService((_command, args, _options, callback) => {
				if (isLoginPathProbe(args)) { callback(null, probeStdout, ''); return; }
				const runner = runnerArgs(args);
				runners.push([...runner]);
				if (runner.includes('list')) { callback(null, 'worktree /home/u/wt\0locked C:\\builds\\agent held\0\0', ''); return; }
				if (runner.includes('remove')) { callback(Object.assign(new Error('exit 1'), { code: 1 }), '', 'fatal: still in use'); return; }
				callback(null, '', '');
			});

			await assert.rejects(service.removeWorktree({ repoPath: WSL_REPO, worktreePath: WSL_WORKTREE, unlock: true, force: false }), /still in use/);
			// remove が失敗した以上、外したロックは理由ごと掛け直されていなければならない
			assert.deepStrictEqual(runners.at(-1), ['/', 'git', '-C', '/home/u/repo', 'worktree', 'lock', '--reason', 'C:\\builds\\agent held', '/home/u/wt']);
		});

		test('falls back to the default PATH when the login shell cannot be read', async () => {
			const calls: string[][] = [];
			const service = createWindowsHostService((_command, args, _options, callback) => {
				calls.push([...args]);
				if (isLoginPathProbe(args)) { callback(Object.assign(new Error('exit 1'), { code: 1 }), '', 'no bash'); return; }
				callback(null, '', '');
			});

			await service.getDiffStat(WSL_REPO);
			assert.deepStrictEqual(calls[1].slice(0, 4), ['-d', 'Ubuntu', '-e', 'sh']);
		});

		test('refuses to mix a Windows worktree target into a WSL repository', async () => {
			const service = createWindowsHostService((_command, _args, _options, callback) => callback(null, '', ''));

			await assert.rejects(
				service.addWorktree({ repoPath: WSL_REPO, worktreePath: 'C:\\worktrees\\x', newBranch: 'x', baseRef: 'main' }),
				/across the Windows and WSL namespaces/,
			);
		});

		test('leaves local repositories on the direct git invocation', async () => {
			const calls: Array<{ command: string; args: readonly string[] }> = [];
			const service = createWindowsHostService((command, args, _options, callback) => {
				calls.push({ command, args });
				callback(null, '', '');
			});

			await service.getDiffStat('C:\\repo');
			assert.deepStrictEqual(calls, [{ command: 'git', args: ['-C', 'C:\\repo', 'diff', 'HEAD', '--numstat'] }]);
		});
	});

	function createLifecycleService(handler: (command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: (cp.ExecFileException & { code?: number }) | null, stdout: string, stderr: string) => void) => void): ParadisWorktreeGitService {
		return new ParadisWorktreeGitService(
			new NullLogService(),
			undefined,
			undefined,
			handler as unknown as typeof cp.execFile,
			async () => ({}),
		);
	}

	test('sums insertions and deletions across files, skipping binary entries', async () => {
		const service = createLifecycleService((_command, args, _options, callback) => {
			assert.deepStrictEqual(args, ['-C', '/worktree', 'diff', 'HEAD', '--numstat']);
			// バイナリファイルは "-\t-\t<path>" で出力される (加算対象外)
			callback(null, '10\t2\tsrc/a.ts\n-\t-\tassets/logo.png\n0\t5\tsrc/b.ts\n', '');
		});

		assert.deepStrictEqual(await service.getDiffStat('/worktree'), { insertions: 10, deletions: 7 });
	});

	test('returns zero stats instead of throwing when git fails (removed worktree, not a repo, ...)', async () => {
		const service = createLifecycleService((_command, _args, _options, callback) => {
			callback(Object.assign(new Error('exit 128'), { code: 128 }), '', 'fatal: not a git repository');
		});

		assert.deepStrictEqual(await service.getDiffStat('/gone'), { insertions: 0, deletions: 0, failed: true, failure: 'missing' });
	});

	test('tells a folder outside git (usage exit 129) from a path that exists and fails for another reason', async () => {
		let exitCode = 129;
		const service = createLifecycleService((_command, _args, _options, callback) => {
			callback(Object.assign(new Error(`exit ${exitCode}`), { code: exitCode }), '', 'usage: git diff --no-index [<options>] <path> <path>');
		});
		const notRepository = await service.getDiffStat(tmpdir());
		exitCode = 128;

		assert.deepStrictEqual({ notRepository, noHead: await service.getDiffStat(tmpdir()) }, {
			notRepository: { insertions: 0, deletions: 0, failed: true, failure: 'notRepository' },
			noHead: { insertions: 0, deletions: 0, failed: true, failure: 'other' },
		});
	});

	test('classifies diff failures without reading the git message', () => {
		assert.deepStrictEqual({
			missing: paradisClassifyDiffStatFailure({ exitCode: 128, killed: false, pathExists: false }),
			notRepository: paradisClassifyDiffStatFailure({ exitCode: 129, killed: false, pathExists: true }),
			noHead: paradisClassifyDiffStatFailure({ exitCode: 128, killed: false, pathExists: true }),
			timeout: paradisClassifyDiffStatFailure({ exitCode: undefined, killed: true, pathExists: false }),
			notStarted: paradisClassifyDiffStatFailure({ exitCode: undefined, killed: false, pathExists: true }),
		}, {
			missing: 'missing',
			notRepository: 'notRepository',
			noHead: 'other',
			timeout: 'other',
			notStarted: 'other',
		});
	});

	test('runs lifecycle script in worktree with project root environment and a hang-protection timeout', async () => {
		const calls: Array<{ command: string; args: readonly string[]; cwd?: string; root?: string; timeout?: number }> = [];
		const service = createLifecycleService((command, args, options, callback) => {
			calls.push({ command, args, cwd: options.cwd as string, root: (options.env as NodeJS.ProcessEnv | undefined)?.PARACODE_PROJECT_ROOT_PATH, timeout: options.timeout });
			callback(null, '', '');
		});
		await service.runLifecycleScript({
			kind: 'setup', repoPath: '/repo', worktreePath: '/repo-worktrees/task', script: 'bun install'
		});
		assert.deepStrictEqual(calls, [{
			command: process.env.SHELL || '/bin/sh',
			args: ['-lc', 'bun install'],
			cwd: '/repo-worktrees/task',
			root: '/repo',
			timeout: 10 * 60_000
		}]);
	});

	test('rejects a non-zero lifecycle script exit', async () => {
		const service = createLifecycleService((_command, _args, _options, callback) => {
			callback(Object.assign(new Error('exit 7'), { code: 7 }), '', 'failed setup');
		});
		await assert.rejects(
			service.runLifecycleScript({ kind: 'setup', repoPath: '/repo', worktreePath: '/worktree', script: 'false' }),
			/setup スクリプトが失敗しました.*failed setup/
		);
	});

	test('reports an output-limit overflow as such instead of mislabeling it a timeout', async () => {
		const service = createLifecycleService((_command, _args, _options, callback) => {
			// maxBuffer 超過時も killed=true になるが、code に文字列エラーコードが入る
			callback(Object.assign(new Error('stdout maxBuffer length exceeded'), { killed: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' as unknown as number }), '', '');
		});
		await assert.rejects(
			service.runLifecycleScript({ kind: 'setup', repoPath: '/repo', worktreePath: '/worktree', script: 'yes' }),
			/setup スクリプトの出力が上限/
		);
	});

	test('reports a timed-out lifecycle script as timeout instead of a generic failure', async () => {
		const service = createLifecycleService((_command, _args, _options, callback) => {
			// Node は timeout 到達時に子プロセスを kill し、killed=true・code=null のエラーを返す
			callback(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' as NodeJS.Signals }), '', '');
		});
		await assert.rejects(
			service.runLifecycleScript({ kind: 'teardown', repoPath: '/repo', worktreePath: '/worktree', script: 'sleep infinity' }),
			/teardown スクリプトが 10 分以内に終了しなかった/
		);
	});

	suite('runGit', () => {
		test('runs an allowed subcommand with -C and core.quotepath=false in its own process group, returning exit code 0', async () => {
			const calls: ISpawnCall[] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile([]), async () => ({}), false, createSpawn(calls, child => child.finish(0, ' M a.ts\n')));

			const result = await service.runGit('/repo', ['status', '--porcelain=v1']);

			assert.deepStrictEqual({ args: calls.map(call => call.args), detached: calls[0].options.detached, env: `${calls[0].options.env?.GIT_TERMINAL_PROMPT}/${calls[0].options.env?.GCM_INTERACTIVE}`, result }, {
				args: [['-C', '/repo', '-c', 'core.quotepath=false', 'status', '--porcelain=v1']],
				detached: true,
				env: '0/never',
				result: { code: 0, stdout: ' M a.ts\n', stderr: '' },
			});
		});

		test('allows write-tree, which the phone commit uses to tell whether the PC changed the index during the hooks', async () => {
			const calls: ISpawnCall[] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile([]), async () => ({}), false, createSpawn(calls, child => child.finish(0, '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n')));

			const result = await service.runGit('/repo', ['write-tree']);

			assert.deepStrictEqual({ args: calls.map(call => call.args), result }, {
				args: [['-C', '/repo', '-c', 'core.quotepath=false', 'write-tree']],
				result: { code: 0, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '' },
			});
		});

		test('rejects a subcommand outside the allow list without spawning a process', async () => {
			const calls: IExecFileCall[] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile(calls));

			await assert.rejects(service.runGit('/repo', ['reset', '--hard']), /subcommand not allowed/);

			assert.strictEqual(calls.length, 0);
		});

		test('rejects force pushes, remote branch deletion and merging pulls without spawning a process (Orca W2-15)', async () => {
			const calls: IExecFileCall[] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile(calls));

			const rejected: string[] = [];
			for (const args of [
				['push', '--force', 'origin', 'HEAD:refs/heads/main'],
				['push', '-fu', 'origin', 'main'],
				['push', '--force-with-lease', 'origin', 'main'],
				['push', 'origin', '+main'],
				['push', 'origin', ':main'],
				['push', '--mirror'],
				['push', 'ext::sh -c evil', 'main'],
				['pull', 'origin', 'main'],
				['pull', '--ff-only', '--rebase'],
				['fetch', 'origin', '+refs/heads/*:refs/heads/*'],
				['read-tree', '-m', '-u', 'HEAD'],
			]) {
				await service.runGit('/repo', args).then(() => undefined, (error: Error) => rejected.push(args.join(' ')));
			}

			assert.deepStrictEqual({ rejected: rejected.length, spawned: calls.length }, { rejected: 11, spawned: 0 });
		});

		test('stops a timed-out git with SIGTERM then SIGKILL and reports it and a leftover index.lock, even while a grandchild holds the output', async () => {
			const dir = join(tmpdir(), `paradis-rungit-${generateUuid()}`);
			await fs.mkdir(dir, { recursive: true });
			const index = join(dir, 'index');
			await fs.writeFile(`${index}.lock`, '');
			const calls: ISpawnCall[] = [];
			// git の代わり。SIGTERM を無視し、SIGKILL で終わる。孫が出力のパイプを握っている想定で `close` は出さない
			const spawn = createSpawn(calls, (child, args) => {
				if (!args.includes('pull')) {
					child.finish(0);
				} else {
					child.stderr.write('remote: working');
				}
			}, (child, signal) => {
				if (signal === 'SIGKILL') {
					child.emit('exit', null);
				}
			});
			const execFile = ((_command: string, _args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				queueMicrotask(() => callback(null, `${index}\n`, ''));
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile;
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile, async () => ({}), false, spawn, { short: 1_000, long: 30, grace: 20 });

			try {
				await service.runGit('/repo', ['status', '--porcelain=v1']);
				const startedAt = Date.now();
				const timedOut = await service.runGit('/repo', ['pull', '--ff-only', '--no-rebase', '--quiet']);

				assert.deepStrictEqual({ signals: calls[1].child.signals, timedOut, quick: Date.now() - startedAt < 1_000 }, {
					signals: ['SIGTERM', 'SIGKILL'],
					timedOut: { code: 1, stdout: '', stderr: 'remote: working\nParadisWorktreeGit: timed out after 0.03s\nParadisWorktreeGit: index.lock remains' },
					quick: true,
				});
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});

		test('kills the hook grandchildren of a timed-out commit and answers within the limit plus the grace (real git)', async function () {
			if (isWindows) {
				this.skip();
			}
			const dir = join(tmpdir(), `paradis-rungit-hook-${generateUuid()}`);
			await fs.mkdir(dir, { recursive: true });
			const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
			await fs.writeFile(join(dir, 'gitconfig'), '[user]\n\tname = t\n\temail = t@example.com\n');
			const pidFile = join(dir, 'sleep.pid');
			try {
				cp.execFileSync('git', ['init', '-q', dir], { env: gitEnv });
				// post-commit フックが長い孫プロセス（sleep 30）を起こして待つ
				await fs.writeFile(join(dir, '.git', 'hooks', 'post-commit'), `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\nwait\n`, { mode: 0o755 });
			} catch {
				this.skip();
			}
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, cp.execFile, async () => gitEnv, false, cp.spawn, { short: 5_000, long: 1_000, grace: 300 });
			try {
				const startedAt = Date.now();
				const result = await service.runGit(dir, ['commit', '--allow-empty', '-m', 'x']);
				const elapsed = Date.now() - startedAt;
				const sleepPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
				await new Promise<void>(resolve => setTimeout(resolve, 200));
				let sleepAlive = true;
				try {
					process.kill(sleepPid, 0);
				} catch {
					sleepAlive = false;
				}
				if (sleepAlive) {
					process.kill(sleepPid, 'SIGKILL');
				}
				assert.deepStrictEqual({ timedOut: result.stderr.includes('timed out after 1s'), withinLimit: elapsed < 1_000 + 300 * 2 + 1_000, sleepAlive }, { timedOut: true, withinLimit: true, sleepAlive: false });
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});

		test('backs up the index file as it is and restores it under index.lock, refusing while another git holds the lock', async () => {
			const dir = join(tmpdir(), `paradis-index-${generateUuid()}`);
			await fs.mkdir(dir, { recursive: true });
			const index = join(dir, 'index');
			await fs.writeFile(index, 'before');
			// `--git-path index` はリポジトリからの相対パスを返す（`--path-format=absolute` は git 2.31 以降なので使わない）
			const gitArgs: string[][] = [];
			const execFile = ((_command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				gitArgs.push([...args]);
				queueMicrotask(() => callback(null, 'index\n', ''));
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile;
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile, async () => ({}));
			// 前に落ちたプロセスが残した古い控え（消される）
			const stale = `${index}.paradis-mobile-00000000-0000-0000-0000-000000000000`;
			await fs.writeFile(stale, 'old');
			await fs.utimes(stale, new Date(0), new Date(0));
			const originalTime = new Date(1_700_000_000_000);
			await fs.utimes(index, originalTime, originalTime);

			try {
				const first = await service.backupIndex(dir);
				await fs.writeFile(index, 'after add -A');
				await fs.writeFile(`${index}.lock`, '');
				const locked = await service.restoreIndex(dir, first.token);
				// ほかの git がすぐにロックを外せば、やり直して戻せる
				setTimeout(() => void fs.rm(`${index}.lock`), 200);
				const restored = await service.restoreIndex(dir, first.token);
				const content = await fs.readFile(index, 'utf8');
				const mtime = (await fs.stat(index)).mtimeMs;
				const again = await service.restoreIndex(dir, first.token);
				const second = await service.backupIndex(dir);
				await service.discardIndexBackup(dir, second.token);
				const leftovers = (await fs.readdir(dir)).sort();

				assert.deepStrictEqual({ locked, restored, content, mtime, again, leftovers, gitPath: gitArgs[0] }, {
					locked: { restored: false, reason: 'locked' },
					restored: { restored: true },
					content: 'before',
					mtime: originalTime.getTime(),
					again: { restored: false, reason: 'gone' },
					leftovers: ['index'],
					gitPath: ['-C', dir, 'rev-parse', '--git-path', 'index'],
				});
			} finally {
				await fs.rm(dir, { recursive: true, force: true });
			}
		});

		test('rejects a forbidden option even inside an allowed subcommand, without spawning a process', async () => {
			const calls: IExecFileCall[] = [];
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile(calls));

			await assert.rejects(service.runGit('/repo', ['log', '--upload-pack=evil']), /argument not allowed/);

			assert.strictEqual(calls.length, 0);
		});

		test('returns a non-zero exit code instead of rejecting when git itself fails', async () => {
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, createExecFile([]), async () => ({}), false, createSpawn([], child => child.finish(128, '', 'fatal: not a git repository')));

			const result = await service.runGit('/repo', ['status', '--porcelain=v1']);

			assert.deepStrictEqual(result, { code: 128, stdout: '', stderr: 'fatal: not a git repository' });
		});
	});

	suite('pull request (Orca W2-36)', () => {
		const HEAD_SHA = 'a'.repeat(40);

		function createGhService(respond: (command: string, args: readonly string[]) => { stdout?: string; error?: string }, calls: string[][]): ParadisWorktreeGitService {
			const execFile = ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				calls.push([command, ...args]);
				const response = respond(command, args);
				queueMicrotask(() => response.error !== undefined
					? callback(Object.assign(new Error('exit 1'), { code: 1 }), '', response.error)
					: callback(null, response.stdout ?? '', ''));
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile;
			return new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile);
		}

		test('reads the pull request of the current branch with its checks, and tells why it cannot', async () => {
			const calls: string[][] = [];
			let ghResponse: { stdout?: string; error?: string } = {
				stdout: JSON.stringify({
					number: 12, title: 'Add sync', url: 'https://github.com/o/r/pull/12', state: 'OPEN', isDraft: false, headRefName: 'feature', headRefOid: HEAD_SHA,
					baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
					statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/5/job/77', workflowName: 'CI' }],
				}),
			};
			const service = createGhService(command => command === 'git' ? { stdout: 'feature\n' } : ghResponse, calls);

			const found = await service.getPullRequestDetail('/repo');
			ghResponse = { error: 'no pull requests found for branch "feature"' };
			const none = await service.getPullRequestDetail('/repo');
			ghResponse = { error: 'To get started with GitHub CLI, please run:  gh auth login' };
			const auth = await service.getPullRequestDetail('/repo');

			assert.deepStrictEqual({
				found: found.kind === 'ok' ? { number: found.detail.number, repo: found.detail.repo, checks: found.detail.checks } : found,
				none, auth,
				ghArgs: calls[1].slice(1),
			}, {
				found: { number: 12, repo: 'o/r', checks: [{ name: 'build', workflow: 'CI', bucket: 'fail', url: 'https://github.com/o/r/actions/runs/5/job/77', jobId: '77', repo: 'o/r' }] },
				none: { kind: 'none', reason: 'no-pr' },
				auth: { kind: 'none', reason: 'no-auth' },
				ghArgs: ['pr', 'view', '--json', 'number,title,url,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup'],
			});
		});

		test('merges with the repository default method pinned to the head commit, and never with --admin or --delete-branch', async () => {
			const calls: string[][] = [];
			const service = createGhService((_command, args) => args[0] === 'repo'
				? { stdout: JSON.stringify({ viewerDefaultMergeMethod: 'REBASE', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true }) }
				: { stdout: '' }, calls);

			const result = await service.mergePullRequest('/repo', { repo: 'o/r', number: 12, headSha: HEAD_SHA });
			await assert.rejects(service.mergePullRequest('/repo', { repo: 'o/r; rm -rf ~', number: 12, headSha: HEAD_SHA }), /invalid merge request/);

			assert.deepStrictEqual({ result, merge: calls[1] }, {
				result: { method: 'rebase' },
				merge: ['gh', 'pr', 'merge', '12', '-R', 'o/r', '--rebase', '--match-head-commit', HEAD_SHA],
			});
		});

		test('keeps only the tail of each failed job log and skips malformed job ids', async () => {
			const calls: string[][] = [];
			const log = Array.from({ length: 300 }, (_, index) => `build\tRun tests\t2026-09-29T00:00:00.0000000Z line ${index}`).join('\n');
			const service = createGhService(() => ({ stdout: log }), calls);

			const results = await service.getFailedJobLogs('/repo', [{ jobId: '77', repo: 'o/r' }, { jobId: '1; echo', repo: 'o/r' }]);

			assert.deepStrictEqual({
				jobs: results.map(result => result.jobId),
				lines: results[0].log?.split('\n').length,
				first: results[0].log?.split('\n')[1],
				args: calls.map(call => call.slice(1)),
			}, {
				jobs: ['77'],
				// 見出し（--- Run tests ---）1 行と末尾 200 行
				lines: 201,
				first: 'line 100',
				args: [['run', 'view', '--job', '77', '--log-failed', '-R', 'o/r']],
			});
		});
	});

	// 各ウィンドウの一覧とスマホのリレーは同じ worktree を5分ごとに別々に問い合わせる。ここで束ね、
	// 枠を使い切ったら窓が回るまで gh を呼ばない（Q373）
	suite('GitHub status lookups', () => {
		const PR_JSON = JSON.stringify({ number: 12, title: 'Add sync', url: 'https://github.com/o/r/pull/12', state: 'OPEN', isDraft: false, headRefName: 'feature' });
		const RATE_LIMITED = 'GraphQL: API rate limit already exceeded for user ID 1.';

		function createHarness() {
			const state = {
				now: 1_000_000,
				branch: 'feature',
				ghCalls: [] as string[][],
				respond: (_args: readonly string[]): { stdout?: string; error?: string } => ({ stdout: PR_JSON }),
			};
			const pause = new ParadisGithubRateLimitPause(() => state.now);
			const execFile = ((command: string, args: readonly string[], _options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				const response = command === 'git' ? { stdout: `${state.branch}\n` } : state.respond(args);
				if (command !== 'git') {
					state.ghCalls.push([...args]);
				}
				queueMicrotask(() => response.error !== undefined
					? callback(Object.assign(new Error('exit 1'), { code: 1 }), '', response.error)
					: callback(null, response.stdout ?? '', ''));
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile;
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile, async () => ({}), false, undefined, undefined, pause, () => state.now);
			return { service, pause, state };
		}

		test('records pr view and issue view against the GraphQL budget, not REST', async () => {
			const log = new ParadisGithubCallLog(0);
			paradisSetGithubCallSink(log);
			try {
				const harness = createHarness();
				await harness.service.getPrStatus('/repo');
				harness.state.respond = () => ({ stdout: JSON.stringify({ number: 7, title: 'Bug', url: 'https://github.com/o/r/issues/7', state: 'OPEN' }) });
				await harness.service.getIssueStatuses('/repo', ['https://github.com/o/r/issues/7']);
			} finally {
				paradisClearGithubCallSink(log);
			}

			assert.deepStrictEqual(log.snapshot(Date.now()).operations.map(operation => [operation.callSite, operation.resource]).sort(), [
				['gh issue view', 'graphql'],
				['gh pr view', 'graphql'],
			]);
		});

		test('reuses a PR status (and the lack of one) across callers until it expires or the branch changes', async () => {
			const harness = createHarness();

			const [first, second] = await Promise.all([harness.service.getPrStatus('/repo'), harness.service.getPrStatus('/repo')]);
			await harness.service.getPrStatus('/repo');
			harness.state.branch = 'other';
			harness.state.respond = () => ({ error: 'no pull requests found for branch "other"' });
			const none = await harness.service.getPrStatus('/repo');
			await harness.service.getPrStatus('/repo');
			const callsBeforeExpiry = harness.state.ghCalls.length;
			harness.state.now += 270_000;
			await harness.service.getPrStatus('/repo');

			assert.deepStrictEqual({ first: first?.number, same: second === first, none, callsBeforeExpiry, callsAfterExpiry: harness.state.ghCalls.length }, {
				first: 12,
				same: true,
				none: undefined,
				// 同時の2本と期限内の1本で1回、ブランチを切り替えて1回（PR が無いことも使い回す）
				callsBeforeExpiry: 2,
				callsAfterExpiry: 3,
			});
		});

		test('stops calling gh for PRs and issues until the reset once the GraphQL budget runs out, keeping the last known state', async () => {
			const harness = createHarness();
			const known = await harness.service.getPrStatus('/repo');
			harness.state.now += 270_000;
			harness.state.respond = () => ({ error: RATE_LIMITED });

			const whileLimited = await harness.service.getPrStatus('/repo');
			const callsAfterLimit = harness.state.ghCalls.length;
			const otherWorktree = await harness.service.getPrStatus('/repo-2');
			const issues = await harness.service.getIssueStatuses('/repo', ['https://github.com/o/r/issues/7']);
			const pausedUntil = harness.pause.pausedUntilFor('', 'graphql');
			harness.state.now += 15 * 60_000;
			harness.state.respond = () => ({ stdout: PR_JSON });
			await harness.service.getPrStatus('/repo-2');

			assert.deepStrictEqual({
				keptChip: whileLimited?.number === known?.number,
				callsAfterLimit,
				otherWorktree,
				issues,
				pausedUntil,
				callsAfterResume: harness.state.ghCalls.length,
			}, {
				keptChip: true,
				callsAfterLimit: 2,
				// 止めている間は gh を呼ばない（取れたことのない worktree・Issue は空のまま）
				otherWorktree: undefined,
				issues: { resolved: {}, attempted: [] },
				// 残量のプローブがまだリセット時刻を知らないので、15分だけ止める
				pausedUntil: 1_000_000 + 270_000 + 15 * 60_000,
				callsAfterResume: 3,
			});
		});

		test('looks up a pasted issue or pull request once, telling why when it cannot, and never pauses on a missing one', async () => {
			const harness = createHarness();
			const url = 'https://github.com/acme/app/issues/2236';
			const node = { __typename: 'PullRequest', number: 2236, title: 'Fix the mapping', url: 'https://github.com/acme/app/pull/2236', state: 'OPEN', isDraft: false, headRefName: 'fix/mapping', isCrossRepository: false };
			harness.state.respond = () => ({ stdout: JSON.stringify({ data: { repository: { issueOrPullRequest: node } } }) });

			const [first, second] = await Promise.all([harness.service.lookupGithubReference(url, '/repo'), harness.service.lookupGithubReference(`${url}#issuecomment-1`)]);
			const reused = await harness.service.lookupGithubReference(url);
			const callsWhileFresh = harness.state.ghCalls.length;
			harness.state.respond = () => ({ error: 'gh: Could not resolve to a Repository with the name \'acme/private\'.' });
			const missing = await harness.service.lookupGithubReference('https://github.com/acme/private/issues/41');
			harness.state.respond = () => ({ error: 'To get started with GitHub CLI, please run:  gh auth login' });
			const loggedOut = await harness.service.lookupGithubReference('https://github.com/acme/app/issues/2');
			const notGithub = await harness.service.lookupGithubReference('https://example.com/acme/app/issues/2');
			const callsBeforeLimit = harness.state.ghCalls.length;
			harness.state.now += 61_000;
			harness.state.respond = () => ({ error: RATE_LIMITED });
			const limited = await harness.service.lookupGithubReference('https://github.com/acme/app/issues/3');
			// 枠を使い切っている間は gh を呼ばない。前に取れていた分は出す
			const whileLimited = [await harness.service.lookupGithubReference('https://github.com/acme/app/issues/4'), await harness.service.lookupGithubReference(url)];

			assert.deepStrictEqual({ first, sameAsFirst: second === first, reused: reused.kind, callsWhileFresh, args: harness.state.ghCalls[0], missing, loggedOut, notGithub, callsBeforeLimit, limited, whileLimited: whileLimited.map(result => result.kind === 'ok' ? result.info.number : result.reason), callsAfterLimit: harness.state.ghCalls.length }, {
				first: { kind: 'ok', info: { kind: 'pr', owner: 'acme', repo: 'app', number: 2236, title: 'Fix the mapping', url: 'https://github.com/acme/app/pull/2236', state: 'open', branch: 'fix/mapping' } },
				sameAsFirst: true,
				reused: 'ok',
				// 同時の 2 本と期限内の 1 本で 1 回
				callsWhileFresh: 1,
				// owner・name は文字のまま（-f）、番号だけ数として（-F）渡す。本文は問い合わせない
				args: ['api', 'graphql', '-f', `query=${PARADIS_GITHUB_REFERENCE_QUERY}`, '-f', 'owner=acme', '-f', 'name=app', '-F', 'number=2236'],
				missing: { kind: 'failed', reason: 'notFound' },
				loggedOut: { kind: 'failed', reason: 'noGh' },
				notGithub: { kind: 'failed', reason: 'notFound' },
				callsBeforeLimit: 3,
				limited: { kind: 'failed', reason: 'rateLimited' },
				whileLimited: ['rateLimited', 2236],
				callsAfterLimit: 4,
			});
			assert.ok(!PARADIS_GITHUB_REFERENCE_QUERY.includes('body'));
		});

		test('refetches the current space every 5 minutes and the others every 15, and only the new one after a switch', async () => {
			const harness = createHarness();
			const ACTIVE = 270_000;
			const OTHER = 870_000;
			const poll = async (activePath: string) => {
				for (const path of ['/repo-a', '/repo-b', '/repo-c']) {
					await harness.service.getPrStatus(path, path === activePath ? ACTIVE : OTHER);
				}
			};
			const fetchedPaths = () => harness.state.ghCalls.length;

			await poll('/repo-a');
			const initial = fetchedPaths();
			harness.state.now += 300_000;
			await poll('/repo-a');
			const after5 = fetchedPaths();
			// 切り替え: 切り替えた先 (b) は5分より古いので取り直し、元のスペース (a) は15分まで使い回す
			await poll('/repo-b');
			const afterSwitch = fetchedPaths();
			harness.state.now += 600_000;
			await poll('/repo-b');

			assert.deepStrictEqual({ initial, after5, afterSwitch, after15: fetchedPaths() }, {
				initial: 3,
				after5: 4,
				afterSwitch: 5,
				// 15分経った c と、今いるスペースの b。a は5分前に取ったばかりなので使い回す
				after15: 7,
			});
		});

		test('asks about closed issues only every two hours, so a reopened one comes back, and refreshes open ones after the lifetime', async () => {
			const harness = createHarness();
			const issue = (number: number, state: 'OPEN' | 'CLOSED') => JSON.stringify({ number, title: `Issue ${number}`, url: `https://github.com/o/r/issues/${number}`, state });
			let firstState: 'OPEN' | 'CLOSED' = 'CLOSED';
			harness.state.respond = args => ({ stdout: args[2] === '1' ? issue(1, firstState) : issue(2, 'OPEN') });
			const urls = ['https://github.com/o/r/issues/1', 'https://github.com/o/r/issues/2'];

			const first = await harness.service.getIssueStatuses('/repo', urls);
			await harness.service.getIssueStatuses('/repo-2', urls);
			harness.state.now += 270_000;
			const later = await harness.service.getIssueStatuses('/repo', urls);
			const callsBeforeReopen = harness.state.ghCalls.map(args => args[2]);
			// #1 が開き直された。2時間たてば取り直して開いた状態に戻る
			firstState = 'OPEN';
			harness.state.now += 2 * 60 * 60_000 - 270_000;
			const reopened = await harness.service.getIssueStatuses('/repo', urls);

			assert.deepStrictEqual({
				states: Object.values(first.resolved).map(status => status.state),
				attempted: later.attempted,
				callsBeforeReopen,
				reopened: reopened.resolved[urls[0]]?.state,
			}, {
				states: ['closed', 'open'],
				attempted: urls,
				// 閉じた #1 は1回だけ。開いている #2 は期限が過ぎてから取り直す
				callsBeforeReopen: ['1', '2', '2'],
				reopened: 'open',
			});
		});

		test('limits the lookups for the spaces nobody is looking at, and never makes the current one wait', async () => {
			const OTHER = 870_000;
			const waiting: { readonly cwd: string; readonly finish: (error?: string) => void }[] = [];
			const execFile = ((command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
				if (command === 'git') {
					queueMicrotask(() => callback(null, 'feature\n', ''));
				} else {
					waiting.push({ cwd: String(options.cwd), finish: error => error !== undefined ? callback(Object.assign(new Error('exit 1'), { code: 1 }), '', error) : callback(null, PR_JSON, '') });
				}
				return {} as cp.ChildProcess;
			}) as typeof cp.execFile;
			const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile, async () => ({}), false, undefined, undefined, new ParadisGithubRateLimitPause(() => 0), () => 0);
			const others = Array.from({ length: 20 }, (_, index) => service.getPrStatus(`/repo-${index}`, OTHER));
			await timeout(0);
			const atOnce = waiting.length;
			// 新しく開いたスペースと、列の最後で待っていたのを開いたスペース
			const opened = [service.getPrStatus('/opened'), service.getPrStatus('/repo-19')];
			await timeout(0);
			const urgent = waiting.slice(atOnce).map(call => call.cwd);
			waiting[0].finish();
			await timeout(0);
			const next = waiting.slice(atOnce + urgent.length).map(call => call.cwd);
			// 枠を使い切ったと分かったら、列に残った分は gh を呼ばない
			waiting[1].finish(RATE_LIMITED);
			await timeout(0);
			const total = waiting.length;
			for (const call of waiting.slice(2)) {
				call.finish();
			}

			assert.deepStrictEqual({ atOnce, urgent, next, total, opened: (await Promise.all(opened)).map(value => value?.number), known: (await Promise.all(others)).filter(value => value !== undefined).length }, {
				atOnce: 8, urgent: ['/opened', '/repo-19'], next: ['/repo-8'], total: 11, opened: [12, 12], known: 9,
			});
		});

		(isWindows ? test.skip : test)('kills a gh that hangs, together with its hold on the output, and moves on', async () => {
			const bin = await fs.mkdtemp(join(tmpdir(), 'paradis-fake-gh-'));
			try {
				// 子（sleep）が出力のパイプを握ったまま固まる gh
				await fs.writeFile(join(bin, 'gh'), '#!/bin/sh\nsleep 5 &\nwait\n', { mode: 0o755 });
				const timeouts = new Set<number | undefined>();
				let started = 0;
				const execFile = ((command: string, args: readonly string[], options: cp.ExecFileOptions, callback: (error: cp.ExecFileException | null, stdout: string, stderr: string) => void) => {
					if (command === 'git') {
						queueMicrotask(() => callback(null, 'feature\n', ''));
						return {} as cp.ChildProcess;
					}
					timeouts.add(options.timeout);
					started++;
					return cp.execFile(join(bin, command), args, { ...options, cwd: bin, encoding: 'utf8', timeout: 200 }, callback);
				}) as typeof cp.execFile;
				const service = new ParadisWorktreeGitService(new NullLogService(), undefined, undefined, execFile, async () => ({}), false, undefined, undefined, new ParadisGithubRateLimitPause(() => 0), () => 0);
				const at = Date.now();
				const statuses = await Promise.all(Array.from({ length: 12 }, (_, index) => service.getPrStatus(`/repo-${index}`, 870_000)));
				assert.deepStrictEqual({ statuses: statuses.filter(value => value !== undefined), started, timeouts: [...timeouts], beforeTheSleepEnds: Date.now() - at < 4_000 }, { statuses: [], started: 12, timeouts: [15_000], beforeTheSleepEnds: true });
			} finally {
				await fs.rm(bin, { recursive: true, force: true });
			}
		});

		test('refetches the PR of a worktree right after it was merged from the phone, and reuses what the PR screen read', async () => {
			const harness = createHarness();
			const merged = JSON.stringify({ number: 12, title: 'Add sync', url: 'https://github.com/o/r/pull/12', state: 'MERGED', isDraft: false, headRefName: 'feature' });
			const before = await harness.service.getPrStatus('/repo');
			harness.state.respond = args => args[0] === 'repo'
				? { stdout: JSON.stringify({ viewerDefaultMergeMethod: 'SQUASH', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true }) }
				: args[1] === 'merge' ? { stdout: '' } : { stdout: merged };
			await harness.service.mergePullRequest('/repo', { repo: 'o/r', number: 12, headSha: 'a'.repeat(40) });
			const afterMerge = await harness.service.getPrStatus('/repo');
			// スマホの PR の画面が読んだ状態は一覧でも使い回す（取り直さない）
			await harness.service.getPullRequestDetail('/repo-2');
			const callsBeforeList = harness.state.ghCalls.length;
			const fromDetail = await harness.service.getPrStatus('/repo-2');

			assert.deepStrictEqual({
				before: before?.state,
				afterMerge: afterMerge?.state,
				fromDetail: fromDetail?.state,
				listCallsAfterDetail: harness.state.ghCalls.length - callsBeforeList,
			}, { before: 'open', afterMerge: 'merged', fromDetail: 'merged', listCallsAfterDetail: 0 });
		});
	});

	// clone は他のコマンドと違って長く走り続けるうえ、進捗を見ている相手が居なくなっても
	// 自分では止まらない。畳む道を塞ぐと、接続先で git clone だけが走り続ける。
	suite('clone lifetime', () => {

		interface IFakeClone {
			readonly targetPath: string;
			readonly kills: string[];
			close(code: number): void;
		}

		function createSpawn(clones: IFakeClone[]): typeof cp.spawn {
			return ((_file: string, args: readonly string[]) => {
				const handlers = new Map<string, (arg: number) => void>();
				const child = {
					stderr: { setEncoding: () => { }, on: () => { } },
					kill: (signal: string) => { record.kills.push(signal); },
					on: (event: string, handler: (arg: number) => void) => { handlers.set(event, handler); },
				};
				const record: IFakeClone = {
					targetPath: args[args.length - 1],
					kills: [],
					close: (code: number) => handlers.get('close')?.(code),
				};
				clones.push(record);
				return child as unknown as cp.ChildProcess;
			}) as typeof cp.spawn;
		}

		/** spawn までには環境変数の解決と親ディレクトリ作成が挟まるので、実際に起動されるまで待つ。 */
		async function untilStarted(clones: IFakeClone[], count: number): Promise<void> {
			for (let i = 0; i < 200 && clones.length < count; i++) {
				await new Promise(resolve => setTimeout(resolve, 5));
			}
			assert.strictEqual(clones.length, count);
		}

		/** 実在しない (= clone が作ってよい) 置き場所。開始前の未存在チェックを通すため。 */
		function freshTarget(): string {
			return join(tmpdir(), `paradis-clone-test-${generateUuid()}`);
		}

		function createService(clones: IFakeClone[]): ParadisWorktreeGitService {
			return new ParadisWorktreeGitService(
				new NullLogService(),
				undefined,
				undefined,
				createExecFile([]),
				async () => ({}),
				false,
				createSpawn(clones),
			);
		}

		test('stops the clones a departed client started, and leaves the other clients alone', async () => {
			const clones: IFakeClone[] = [];
			const service = createService(clones);
			const channel = new ParadisWorktreeGitChannel<{ clientId: string }>(service);
			const leaving = { clientId: 'window-1' };
			const staying = { clientId: 'window-2' };

			// 1本ずつ起動を待つ。まとめて始めると、環境変数の解決とディレクトリ作成の
			// 終わる順で clones の並びが入れ替わり、どちらを見ているのか決まらない。
			const abandoned = channel.call<void>(leaving, 'cloneRepository', [{ url: 'https://example.invalid/big.git', targetPath: freshTarget(), cloneId: 'a' }]);
			await untilStarted(clones, 1);
			const kept = channel.call<void>(staying, 'cloneRepository', [{ url: 'https://example.invalid/other.git', targetPath: freshTarget(), cloneId: 'b' }]);
			await untilStarted(clones, 2);

			service.cancelClonesFor(leaving);
			clones[0].close(143);

			await assert.rejects(abandoned, error => isCancellationError(error));
			assert.deepStrictEqual([clones[0].kills, clones[1].kills], [['SIGTERM'], []]);

			// 残った側は最後まで走らせる
			clones[1].close(0);
			await kept;
		});

		test('stops the running clones when the service is torn down', async () => {
			const clones: IFakeClone[] = [];
			const service = createService(clones);

			const running = service.cloneRepository({ url: 'https://example.invalid/big.git', targetPath: freshTarget(), cloneId: 'a' });
			await untilStarted(clones, 1);

			service.dispose();
			clones[0].close(137);

			await assert.rejects(running, error => isCancellationError(error));
			assert.deepStrictEqual(clones[0].kills, ['SIGKILL']);
		});

		test('refuses a second clone with the same id while the first is still preparing to start', async () => {
			const clones: IFakeClone[] = [];
			const service = createService(clones);
			const request = { url: 'https://example.invalid/big.git', targetPath: freshTarget(), cloneId: 'a' };

			// 2 回目は 1 回目が起動する前（行き先の確認を待っている間）に呼ぶ
			const first = service.cloneRepository(request);
			const second = service.cloneRepository({ ...request, targetPath: freshTarget() });
			await assert.rejects(second, /Clone already running: a/);
			await untilStarted(clones, 1);

			clones[0].close(0);
			await first;
			assert.strictEqual(clones.length, 1);
		});

		test('still lets a client cancel its own clone by id', async () => {
			const clones: IFakeClone[] = [];
			const service = createService(clones);

			const running = service.cloneRepository({ url: 'https://example.invalid/big.git', targetPath: freshTarget(), cloneId: 'a' });
			await untilStarted(clones, 1);

			assert.deepStrictEqual([service.cancelClone('a'), service.cancelClone('nope')], [true, false]);
			clones[0].close(143);

			await assert.rejects(running, error => isCancellationError(error));
		});
	});

	// 「接続が消えた」の意味が REH と shared process で違う。REH は再接続の猶予が尽きたときに
	// しか来ないが、shared process のそれは MessagePort の close そのもので、**ウィンドウを
	// 再読み込みしただけでも来る**。両方で clone を畳むと、手元でのクローン中にリロードした
	// だけで作りかけのディレクトリごと消える（従来は完走していた）。
	suite('who gets to cancel clones on disconnect', () => {

		/**
		 * 接続の消滅を購読したかどうかだけを見る IPCServer。`IPCServer` は private フィールドを
		 * 持つので構造的には代入できず、ここだけ cast している。
		 */
		function createServer(): { server: IPCServer<string>; state: { channels: string[]; disconnectListeners: number } } {
			const state = { channels: [] as string[], disconnectListeners: 0 };
			const fake = {
				registerChannel: (name: string) => { state.channels.push(name); },
				onDidRemoveConnection: (): IDisposable => {
					state.disconnectListeners++;
					return { dispose: () => { } };
				},
			};
			return { server: fake as unknown as IPCServer<string>, state };
		}

		test('ties clones to the connection on the remote server, but not in the shared process', () => {
			const local = createServer();
			const remote = createServer();

			registerParadisWorktreeGit(local.server, new NullLogService(), new TestConfigurationService(), { _: [] } as NativeParsedArgs).dispose();
			registerParadisWorktreeGitForServer(remote.server, new NullLogService()).dispose();

			assert.deepStrictEqual({
				localChannels: local.state.channels.length,
				localDisconnectListeners: local.state.disconnectListeners,
				remoteChannels: remote.state.channels.length,
				remoteDisconnectListeners: remote.state.disconnectListeners,
			}, {
				localChannels: 1,
				localDisconnectListeners: 0,
				remoteChannels: 1,
				remoteDisconnectListeners: 1,
			});
		});
	});
});
