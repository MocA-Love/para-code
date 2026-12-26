/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// CLI の実行ファイルの探し方（limitsMonitor・ccusage・codexAccounts・Claude のアカウント追加・
// hook の信頼・モデル一覧が共有する）。実ファイルは見ず、有無を決めた偽の fileExists で確かめる。

import assert from 'assert';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../base/common/async.js';
import { join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { paradisCliWorkingDirectory } from '../../node/paradisCliWorkingDirectory.js';
import { paradisAbsolutePathEntries, paradisFindExecutableOnPath, paradisWithAbsolutePath } from '../../node/paradisExecutablePath.js';
import { ParadisAgentCliTimeoutError, paradisAgentCliFallbackDirs, paradisKillRunningAgentClis, paradisResolveAgentCli, paradisRunAgentCli } from '../../node/paradisAgentCli.js';

(isWindows ? suite.skip : suite)('Paradis agent CLI resolution', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const HOME = '/home/u';

	function existing(...paths: string[]): { fileExists: (path: string) => Promise<boolean>; asked: string[] } {
		const asked: string[] = [];
		return { asked, fileExists: async path => { asked.push(path); return paths.includes(path); } };
	}

	test('finds the CLI on PATH, skipping relative entries and the pane launcher directory', async () => {
		const files = existing('/launcher/codex', 'relative/codex', '/usr/bin/codex');
		const found = await paradisResolveAgentCli('codex', { PATH: '/launcher:relative:/usr/bin' }, { excludeDirs: ['/launcher'], homeDir: HOME, platform: 'linux', fileExists: files.fileExists });
		assert.deepStrictEqual({ found, asked: files.asked }, { found: '/usr/bin/codex', asked: ['/usr/bin/codex'] });
	});

	test('does not look in the working directory when PATH has no match, an empty entry or a relative entry', async () => {
		const before = process.env['VSCODE_CWD'];
		process.env['VSCODE_CWD'] = '/work';
		try {
			const inWorkingDirectory = ['/work/claude', '/work/tools/claude', 'claude', 'tools/claude'];
			const resolve = (PATH: string, ...installed: string[]) => paradisResolveAgentCli('claude', { PATH }, { homeDir: HOME, platform: 'linux', fileExists: existing(...inWorkingDirectory, ...installed).fileExists });
			assert.deepStrictEqual({
				noMatch: await resolve('/usr/bin'),
				emptyEntries: await resolve(':/usr/bin::/bin:'),
				relativeEntries: await resolve('.:tools:./tools:/usr/bin'),
				knownLocation: await resolve('/usr/bin', `${HOME}/.local/bin/claude`),
				laterEntry: await resolve('.::/usr/bin:/opt/homebrew/bin', '/opt/homebrew/bin/claude'),
			}, {
				noMatch: undefined,
				emptyEntries: undefined,
				relativeEntries: undefined,
				knownLocation: `${HOME}/.local/bin/claude`,
				laterEntry: '/opt/homebrew/bin/claude',
			});
		} finally {
			if (before === undefined) {
				delete process.env['VSCODE_CWD'];
			} else {
				process.env['VSCODE_CWD'] = before;
			}
		}
	});

	test('finds CLIs installed by the common package managers from PATH', async () => {
		const posixDirs = ['/opt/homebrew/bin', '/usr/local/bin', `${HOME}/.nvm/versions/node/v24.1.0/bin`, `${HOME}/.volta/bin`, `${HOME}/.local/share/mise/shims`];
		const posix = await Promise.all(posixDirs.map(dir => paradisFindExecutableOnPath('codex', { PATH: `/usr/bin:${dir}` }, { platform: 'darwin', fileExists: existing(`${dir}/codex`).fileExists })));
		const npm = 'C:\\Users\\u\\AppData\\Roaming\\npm';
		const windows = await paradisFindExecutableOnPath('codex', { Path: `C:\\Windows;.;;${npm}`, PATHEXT: '.EXE;.CMD' }, { platform: 'win32', fileExists: existing('codex.CMD', `${npm}\\codex`, `${npm}\\codex.CMD`).fileExists });
		assert.deepStrictEqual({ posix, windows }, { posix: posixDirs.map(dir => `${dir}/codex`), windows: `${npm}\\codex.CMD` });
	});

	test('keeps only absolute PATH entries in the environment of a CLI started in the background', () => {
		assert.deepStrictEqual({
			entries: paradisAbsolutePathEntries(':/a:.:b:/c:', 'linux'),
			mixed: paradisWithAbsolutePath({ PATH: './node_modules/.bin:/usr/bin::/bin', HOME }, 'linux'),
			nothingLeft: paradisWithAbsolutePath({ PATH: '', HOME }, 'linux'),
			windows: paradisWithAbsolutePath({ Path: 'C:\\Windows;tools;D:\\bin;"C:\\Program Files\\nodejs";"tools"' }, 'win32'),
		}, {
			entries: ['/a', '/c'],
			mixed: { PATH: '/usr/bin:/bin', HOME },
			nothingLeft: { HOME },
			windows: { Path: 'C:\\Windows;D:\\bin;C:\\Program Files\\nodejs' },
		});
	});

	test('a CLI started by name is not taken from its working directory', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const work = join(root, 'work');
			const bin = join(root, 'bin');
			for (const [dir, output] of [[work, 'working directory'], [bin, 'PATH']]) {
				mkdirSync(dir);
				writeFileSync(join(dir, 'paradis-test-cli'), `#!/bin/sh\necho '${output}'\n`);
				chmodSync(join(dir, 'paradis-test-cli'), 0o755);
			}
			const result = await paradisRunAgentCli('paradis-test-cli', [], { env: { PATH: `:.:${bin}` }, cwd: work, timeoutMs: 5_000 });
			assert.deepStrictEqual({ stdout: result.stdout, exitCode: result.exitCode }, { stdout: 'PATH\n', exitCode: 0 });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('a CLI started without a working directory runs in the folder Para Code keeps for it', async () => {
		const project = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		const before = process.cwd();
		try {
			writeFileSync(join(project, 'package.json'), '{ "name": "some-project" }');
			process.chdir(project);
			const result = await paradisRunAgentCli('/bin/sh', ['-c', 'pwd -P; cat package.json'], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 5_000 });
			assert.strictEqual(result.stdout, `${realpathSync(paradisCliWorkingDirectory())}\n{ "private": true }\n`);
		} finally {
			process.chdir(before);
			rmSync(project, { recursive: true, force: true });
		}
	});

	test('the working directory for background CLIs is recreated when it is gone and falls back when it cannot be created', () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const folder = paradisCliWorkingDirectory(root);
			rmSync(folder, { recursive: true });
			const again = paradisCliWorkingDirectory(root);
			const recreated = existsSync(join(again, 'package.json'));

			const blocked = join(root, 'blocked');
			mkdirSync(blocked);
			writeFileSync(join(blocked, '.para-code'), '');
			assert.deepStrictEqual({
				folder,
				again,
				recreated,
				blocked: paradisCliWorkingDirectory(blocked),
				noHome: paradisCliWorkingDirectory(join(blocked, '.para-code', 'home')),
			}, {
				folder: join(root, '.para-code', 'cli'),
				again: folder,
				recreated: true,
				blocked,
				noHome: '/',
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('falls back to the common install locations in one shared order', async () => {
		const claude = await paradisResolveAgentCli('claude', { PATH: '' }, { homeDir: HOME, platform: 'linux', fileExists: existing(`${HOME}/.claude/local/claude`).fileExists });
		const missing = await paradisResolveAgentCli('codex', {}, { homeDir: HOME, platform: 'linux', fileExists: existing().fileExists });
		assert.deepStrictEqual({
			claude,
			missing,
			dirs: {
				claude: paradisAgentCliFallbackDirs('claude', HOME, 'linux'),
				codex: paradisAgentCliFallbackDirs('codex', HOME, 'linux'),
				ccusage: paradisAgentCliFallbackDirs('ccusage', HOME, 'linux'),
			},
		}, {
			claude: `${HOME}/.claude/local/claude`,
			missing: undefined,
			dirs: {
				claude: [`${HOME}/.local/bin`, `${HOME}/.claude/local`, `${HOME}/.npm-global/bin`, `${HOME}/.bun/bin`, '/opt/homebrew/bin', '/usr/local/bin'],
				codex: [`${HOME}/.local/bin`, `${HOME}/.npm-global/bin`, `${HOME}/.bun/bin`, '/opt/homebrew/bin', '/usr/local/bin'],
				ccusage: [`${HOME}/.npm-global/bin`, `${HOME}/.bun/bin`, `${HOME}/.local/bin`, `${HOME}/.deno/bin`, '/opt/homebrew/bin', '/usr/local/bin'],
			},
		});
	});

	test('uses the PATH probe instead of scanning PATH when one is given, and returns the bare name', async () => {
		const probed: string[] = [];
		const onPath = await paradisResolveAgentCli('ccusage', { PATH: '/usr/bin' }, { homeDir: HOME, platform: 'linux', isOnPath: async name => { probed.push(name); return true; }, fileExists: existing('/usr/bin/ccusage').fileExists });
		const fallback = await paradisResolveAgentCli('ccusage', {}, { homeDir: HOME, platform: 'linux', isOnPath: async () => false, fileExists: existing(`${HOME}/.deno/bin/ccusage`).fileExists });
		assert.deepStrictEqual({ onPath, probed, fallback }, { onPath: 'ccusage', probed: ['ccusage'], fallback: `${HOME}/.deno/bin/ccusage` });
	});

	test('stops what the CLI started as well when it times out', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const pidFile = join(root, 'grandchild.pid');
			const script = join(root, 'slow-cli');
			writeFileSync(script, `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\nwait\n`);
			chmodSync(script, 0o755);
			const failure = await paradisRunAgentCli(script, [], { env: process.env, timeoutMs: 500 }).then(() => undefined, (error: Error) => error);
			const grandchild = Number(readFileSync(pidFile, 'utf8').trim());
			await timeout(300);
			let alive = true;
			try {
				process.kill(grandchild, 0);
			} catch {
				alive = false;
			}
			assert.deepStrictEqual({ timedOut: failure instanceof ParadisAgentCliTimeoutError, alive }, { timedOut: true, alive: false });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('stops what the CLI left running in its process group when it exits', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const pidFile = join(root, 'grandchild.pid');
			const script = join(root, 'leaky-cli');
			writeFileSync(script, `#!/bin/sh\nsleep 30 > /dev/null 2>&1 &\necho $! > '${pidFile}'\necho done\n`);
			chmodSync(script, 0o755);
			const result = await paradisRunAgentCli(script, [], { env: process.env, timeoutMs: 5_000 });
			const grandchild = Number(readFileSync(pidFile, 'utf8').trim());
			await timeout(300);
			let alive = true;
			try {
				process.kill(grandchild, 0);
			} catch {
				alive = false;
			}
			assert.deepStrictEqual({ stdout: result.stdout, exitCode: result.exitCode, alive }, { stdout: 'done\n', exitCode: 0, alive: false });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	// Para Code（shared process・REH サーバー）が終わるとき、時間切れを待っている CLI とその子を残さない
	test('stops a CLI that is still running, and what it started, when this process exits', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const pidFile = join(root, 'grandchild.pid');
			const script = join(root, 'hanging-cli');
			writeFileSync(script, `#!/bin/sh\nsleep 30 > /dev/null 2>&1 &\necho $! > '${pidFile}'\nsleep 30\n`);
			chmodSync(script, 0o755);
			const run = paradisRunAgentCli(script, [], { env: process.env, timeoutMs: 20_000 });
			for (let i = 0; i < 50; i++) {
				try {
					if (readFileSync(pidFile, 'utf8').trim().length > 0) {
						break;
					}
				} catch {
					// not written yet
				}
				await timeout(100);
			}
			const grandchild = Number(readFileSync(pidFile, 'utf8').trim());
			const started = Date.now();
			paradisKillRunningAgentClis();
			const failure = await run.then(() => undefined, (error: Error) => error.message);
			await timeout(300);
			let alive = true;
			try {
				process.kill(grandchild, 0);
			} catch {
				alive = false;
			}
			assert.deepStrictEqual({ failed: failure?.includes('shutting down'), alive, quick: Date.now() - started < 5_000 }, { failed: true, alive: false, quick: true });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	// ログインを待ち続ける CLI（agy）を、時間切れまで待たずに止める
	test('stops the CLI as soon as its output asks to stop, without waiting for the timeout', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-agent-cli-'));
		try {
			const script = join(root, 'waiting-cli');
			writeFileSync(script, `#!/bin/sh\necho 'Authentication required.' >&2\nsleep 30\n`);
			chmodSync(script, 0o755);
			const started = Date.now();
			const result = await paradisRunAgentCli(script, [], { env: process.env, timeoutMs: 20_000, stopWhen: (_stdout, stderr) => stderr.includes('Authentication required') });
			assert.deepStrictEqual({ stderr: result.stderr, stopped: result.stopped, exitCode: result.exitCode, quick: Date.now() - started < 5_000 }, { stderr: 'Authentication required.\n', stopped: true, exitCode: null, quick: true });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
