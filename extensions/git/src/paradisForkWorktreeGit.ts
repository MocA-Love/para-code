/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)
// Kept free of any `vscode` import so it can be unit tested outside the extension host.

// fork から来たプルリクエストのワークツリーで Git 拡張が動かす git に、hook を使わせない（スペースの git と同じ指定。
// paradisForkWorktreeHooks.ts）。Git.spawn は同期で子プロセスを返すので、ここも同期で読む。読むのは管理フォルダーの
// 小さいファイルだけで、自分のブランチの作業ツリーでは git を足さない。

import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { IParadisForkWorktreeRead, PARADIS_CONFIGURED_HOOKS_ARGS, paradisGitMayRunHooks, paradisGitWithoutHooksArgs, paradisInspectForkWorktree, paradisParseConfiguredHooks } from './paradisForkWorktreeHooks';

/** git をもう 1 回動かすときの上限時間（reftable の HEAD と、git 2.54 の設定の hook の名前。どちらもまれ）。 */
const EXTRA_GIT_TIMEOUT_MS = 5_000;
/** 設定にある hook の名前を使い回す時間。 */
const CONFIGURED_HOOKS_MAX_AGE_MS = 10 * 60_000;

export interface IParadisGitProcess {
	readonly path: string;
	readonly version: string;
	readonly env: NodeJS.ProcessEnv;
}

const configuredHooks = new Map<string, { readonly names: readonly string[]; readonly readAt: number }>();

function runGit(git: IParadisGitProcess, cwd: string, args: readonly string[]): { readonly code: number | null; readonly stdout: string } {
	const result = cp.spawnSync(git.path, ['-C', cwd, ...args], { env: git.env, encoding: 'utf8', timeout: EXTRA_GIT_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
	return { code: result.status, stdout: result.stdout ?? '' };
}

/** {@link IParadisForkWorktreeRead} に答える。読めないもの（無いのとは別）は例外にする。 */
function answer(git: IParadisGitProcess, request: IParadisForkWorktreeRead): string | undefined {
	if (request.kind === 'head') {
		const head = runGit(git, request.path, ['symbolic-ref', '--quiet', 'HEAD']);
		return head.code === 0 ? head.stdout : head.code === 1 ? '' : undefined;
	}
	try {
		// eslint-disable-next-line local/code-no-sync-fs -- Git.spawn returns the child process synchronously, so its arguments cannot wait; these are a few small files in the git folder.
		return request.kind === 'realpath' ? fs.realpathSync(request.path) : fs.readFileSync(request.path, 'utf8');
	} catch (error) {
		if (request.kind === 'realpath' || ['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
			return undefined;
		}
		throw error;
	}
}

function touchesForkPullRequest(git: IParadisGitProcess, cwd: string, args: readonly string[]): boolean {
	const steps = paradisInspectForkWorktree(cwd, args, {
		join: path.join,
		dirname: path.dirname,
		isAbsolute: path.isAbsolute,
		toHostPath: (root, gitPath) => path.resolve(root, gitPath),
	});
	try {
		let step = steps.next();
		while (!step.done) {
			step = steps.next(answer(git, step.value));
		}
		return step.value.foreign;
	} catch {
		// 読めないので、hook を使わせない側に倒す
		return true;
	}
}

/** git 2.54 は設定の hook をイベントごとに切れないので、名前を読む。 */
function namesToDisable(git: IParadisGitProcess, cwd: string): readonly string[] {
	if (!/^2\.54\./.test(git.version)) {
		return [];
	}
	const known = configuredHooks.get(cwd);
	if (known !== undefined && Date.now() - known.readAt < CONFIGURED_HOOKS_MAX_AGE_MS) {
		return known.names;
	}
	const names = paradisParseConfiguredHooks(runGit(git, cwd, PARADIS_CONFIGURED_HOOKS_ARGS).stdout);
	configuredHooks.set(cwd, { names, readAt: Date.now() });
	return names;
}

/** Git 拡張が動かす git の引数。fork から来たプルリクエストのコードに触れるときだけ、hook を使わせない指定を前に足す。 */
export function paradisGitSpawnArgs(git: IParadisGitProcess, cwd: string | undefined, args: string[]): string[] {
	if (cwd === undefined || !paradisGitMayRunHooks(args) || !touchesForkPullRequest(git, cwd, args)) {
		return args;
	}
	return [...paradisGitWithoutHooksArgs(namesToDisable(git, cwd)), ...args];
}
