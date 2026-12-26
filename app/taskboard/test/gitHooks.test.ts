// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { git } from '../server/workspaces.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();

let root: string;
beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), 'tb-hooks-'));
});
afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

test('フックは自分のブランチの作業場所でだけ動き、fork のプルリクエストの作業場所では動かない', async () => {
	const repo = path.join(root, 'repo');
	const log = path.join(root, 'log');
	mkdirSync(path.join(repo, '.githooks'), { recursive: true });
	writeFileSync(path.join(repo, '.githooks', 'pre-commit'), `#!/bin/sh\necho pre-commit >> '${log}'\n`, { mode: 0o755 });
	run(repo, 'init', '--quiet', '-b', 'main');
	run(repo, 'config', 'user.email', 'test@example.com');
	run(repo, 'config', 'user.name', 'test');
	run(repo, 'add', '.');
	run(repo, 'commit', '--quiet', '-m', 'init');
	run(repo, 'worktree', 'add', '--quiet', '-b', 'ours', path.join(root, 'ours'));
	run(repo, 'worktree', 'add', '--quiet', '-b', 'pr-7-x', path.join(root, 'pr'));
	run(repo, 'config', 'branch.pr-7-x.paradisForkPullRequest', '7');
	run(repo, 'config', 'core.hooksPath', '.githooks');
	const used = async (name: string) => {
		rmSync(log, { force: true });
		await git(path.join(root, name), ['commit', '--allow-empty', '-m', 'x']);
		return existsSync(log);
	};
	expect({ ours: await used('ours'), pr: await used('pr') }).toEqual({ ours: true, pr: false });
});
