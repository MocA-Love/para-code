/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

import 'mocha';
import * as assert from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { paradisGitSpawnArgs } from '../paradisForkWorktreeGit';

(process.platform === 'win32' ? suite.skip : suite)('paradisForkWorktreeGit', function () {
	this.timeout(30_000);

	let root: string;
	let repo: string;
	let log: string;
	let touched = 0;
	const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
	const wt = (name: string) => path.join(root, name);
	/** hook を使わずに準備する。 */
	const git = (cwd: string, ...args: string[]) => cp.execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();

	/** Git 拡張と同じ引数で動かし、その間に動いた hook を返す。 */
	function hooksOf(binary: string, cwd: string, ...args: string[]): string[] {
		fs.rmSync(log, { force: true });
		const version = cp.execFileSync(binary, ['--version'], { encoding: 'utf8' }).replace(/^git version /, '').trim();
		const time = new Date(Date.now() - 60_000 - touched++ * 1000);
		fs.utimesSync(path.join(cwd, 'a.txt'), time, time);
		cp.execFileSync(binary, paradisGitSpawnArgs({ path: binary, version, env }, cwd, args), { cwd, env, stdio: 'pipe' });
		return fs.existsSync(log) ? [...new Set(fs.readFileSync(log, 'utf8').trim().split('\n'))].sort() : [];
	}

	setup(() => {
		root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'paradis-git-hooks-')));
		repo = wt('repo');
		log = wt('log');
		git(root, 'init', '-q', '--bare', '-b', 'main', wt('origin.git'));
		git(root, 'init', '-q', '-b', 'main', repo);
		fs.mkdirSync(path.join(repo, '.githooks'));
		for (const hook of ['post-index-change', 'reference-transaction', 'post-checkout']) {
			fs.writeFileSync(path.join(repo, '.githooks', hook), `#!/bin/sh\necho ${hook} >> '${log}'\n`, { mode: 0o755 });
		}
		fs.writeFileSync(path.join(repo, '.githooks', 'tool'), `#!/bin/sh\necho tool >> '${log}'\n`, { mode: 0o755 });
		fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
		git(repo, 'add', '.');
		git(repo, 'commit', '-q', '-m', 'init');
		git(repo, 'remote', 'add', 'origin', wt('origin.git'));
		git(repo, 'push', '-q', 'origin', 'main');
		git(repo, 'config', 'core.hooksPath', '.githooks');
		git(repo, 'config', 'hook.tool.command', './.githooks/tool');
		git(repo, 'config', 'hook.tool.event', 'post-index-change');
		git(repo, 'worktree', 'add', '-q', '-b', 'ours', wt('ours'));
		git(repo, 'config', 'branch.pr-7-x.paradisForkPullRequest', '7');
		git(repo, 'worktree', 'add', '-q', '-b', 'pr-7-x', wt('pr'));
	});

	teardown(() => fs.rmSync(root, { recursive: true, force: true }));

	test('the git that the extension runs by itself uses hooks only in worktrees of our own branches', () => {
		// macOS では /usr/bin/git が別の版のことがある（git 2.54 は設定の hook をイベントごとに切れない）
		const binaries = [...new Set(['git', '/usr/bin/git'].filter(binary => binary === 'git' || fs.existsSync(binary)))];
		for (const binary of binaries) {
			const run = (cwd: string) => ({
				diff: hooksOf(binary, cwd, 'diff', '--name-status', '-z', '--diff-filter=ADMR', 'HEAD').filter(hook => hook !== 'tool'),
				status: hooksOf(binary, cwd, 'status', '-z', '-uall').filter(hook => hook !== 'tool'),
				fetch: hooksOf(binary, cwd, 'fetch', 'origin').filter(hook => hook !== 'tool'),
			});
			assert.deepStrictEqual({ ours: run(wt('ours')), repo: run(repo), pr: run(wt('pr')), prTool: hooksOf(binary, wt('pr'), 'status') }, {
				ours: { diff: ['post-index-change'], status: ['post-index-change'], fetch: ['reference-transaction'] },
				repo: { diff: ['post-index-change'], status: ['post-index-change'], fetch: ['reference-transaction'] },
				pr: { diff: [], status: [], fetch: [] },
				prTool: [],
			}, binary);
		}
	});

	test('keeps to it by the mark of the worktree when the branch changes, and for git that writes out or removes such a worktree', () => {
		fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'pr', 'paradis-fork-pull-request'), '7\n');
		git(wt('pr'), 'switch', '-q', '-c', 'my-fix');
		const switched = hooksOf('git', wt('pr'), 'status');
		git(wt('pr'), 'switch', '-q', '--detach');
		const detached = hooksOf('git', wt('pr'), 'status');
		const added = hooksOf('git', repo, 'worktree', 'add', wt('again'), 'pr-7-x');
		const removed = hooksOf('git', repo, 'worktree', 'remove', wt('again'));
		const ownAdded = hooksOf('git', repo, 'worktree', 'add', '-b', 'own-2', wt('own-2'), 'main').includes('post-checkout');
		assert.deepStrictEqual({ switched, detached, added, removed, ownAdded }, { switched: [], detached: [], added: [], removed: [], ownAdded: true });
	});

	test('leaves the arguments alone outside a repository, for our own branches and for git that only reads refs', () => {
		const version = { path: 'git', version: '2.56.0', env };
		const unchanged = (cwd: string | undefined, ...args: string[]) => paradisGitSpawnArgs(version, cwd, args) === args;
		assert.deepStrictEqual([unchanged(root, 'status'), unchanged(undefined, 'status'), unchanged(wt('ours'), 'status'), unchanged(wt('pr'), 'for-each-ref'), unchanged(wt('pr'), 'status')], [true, true, true, true, false]);
	});
});
