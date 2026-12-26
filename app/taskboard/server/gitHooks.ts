// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { PARADIS_CONFIGURED_HOOKS_ARGS, paradisGitMayRunHooks, paradisGitWithoutHooksArgs, paradisInspectForkWorktree, paradisParseConfiguredHooks } from '../../../src/vs/paradis/common/paradisForkWorktreeHooks.js';
import { commandPath } from './executables.js';

/*
 * fork から来たプルリクエストのワークツリーでボードが動かす git に、hook を使わせない（スペースの git と同じ指定）。
 * ほかの作業場所では何も足さず、hook は今までどおり動く。
 */

function run(cwd: string, args: readonly string[]): Promise<{ readonly code: number | undefined; readonly stdout: string }> {
	return new Promise(resolve => {
		execFile(commandPath('git'), ['-C', cwd, ...args], { timeout: 5000 }, (err, stdout) => resolve({ code: err ? typeof err.code === 'number' ? err.code : undefined : 0, stdout }));
	});
}

async function touchesForkPullRequest(cwd: string, args: readonly string[]): Promise<boolean> {
	const steps = paradisInspectForkWorktree(path.resolve(cwd), args, { join: path.join, dirname: path.dirname, isAbsolute: path.isAbsolute, toHostPath: (root, gitPath) => path.resolve(root, gitPath) });
	let step = steps.next();
	while (!step.done) {
		const { kind, path: target } = step.value;
		let answer: string | undefined;
		if (kind === 'head') {
			const head = await run(target, ['symbolic-ref', '--quiet', 'HEAD']);
			answer = head.code === 0 ? head.stdout : head.code === 1 ? '' : undefined;
		} else if (kind === 'realpath') {
			answer = await fs.realpath(target).catch(() => undefined);
		} else {
			try {
				answer = await fs.readFile(target, 'utf8');
			} catch (err) {
				if (!['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes((err as NodeJS.ErrnoException).code ?? '')) {
					// 読めないので、hook を使わせない側に倒す
					return true;
				}
			}
		}
		step = steps.next(answer);
	}
	return step.value.foreign;
}

/** `git -C <cwd>` の後ろ、サブコマンドの前に置く指定。 */
export async function gitHookOptions(cwd: string, args: readonly string[]): Promise<string[]> {
	if (!paradisGitMayRunHooks(args) || !await touchesForkPullRequest(cwd, args)) {
		return [];
	}
	return paradisGitWithoutHooksArgs(paradisParseConfiguredHooks((await run(cwd, PARADIS_CONFIGURED_HOOKS_ARGS)).stdout));
}
