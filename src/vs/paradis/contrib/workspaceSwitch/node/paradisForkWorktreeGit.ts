/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// fork から来たプルリクエストのワークツリーで、Para Code が動かす git に hook を使わせないための部品。
//
// 印は 2 つを併用する。どちらも git の管理フォルダーにあり、ブランチの中身には含まれない。
// - ブランチの印: git の設定 `branch.<名前>.paradisForkPullRequest`（paradisWorktreeGitChannel.ts）
// - ワークツリーの印: `.git/worktrees/<名前>/paradis-fork-pull-request`。中でブランチを切り替えても残り、
//   `git worktree remove` がワークツリーと一緒に片付ける

import { promises as fs } from 'fs';
import { dirname, isAbsolute, join } from '../../../../base/common/path.js';

/** ワークツリーの印のファイル名。 */
export const PARADIS_FORK_WORKTREE_MARKER_FILE = 'paradis-fork-pull-request';

/** git に hook を使わせない指定（`core.fsmonitor` もプログラムを指せるので切る）。 */
export const PARADIS_GIT_WITHOUT_HOOKS_ARGS: readonly string[] = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** 読むだけで hook を動かさないサブコマンド。 */
const HOOK_FREE_SUBCOMMANDS: ReadonlySet<string> = new Set(['check-ignore', 'config', 'for-each-ref', 'ls-files', 'merge-base', 'rev-list', 'rev-parse', 'symbolic-ref']);

/** その git が hook を動かしうるか。`args` は `-C <フォルダ>` の後ろ（文字列でないものはパス）。 */
export function paradisGitMayRunHooks(args: readonly unknown[]): boolean {
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '-c') {
			index++;
		} else if (typeof arg !== 'string' || !arg.startsWith('-')) {
			return typeof arg !== 'string' || !HOOK_FREE_SUBCOMMANDS.has(arg);
		}
	}
	return true;
}

/** `path` を含む作業ツリーの一番上と、その `.git` がファイルならそこに書かれた管理フォルダー。無ければ undefined。 */
async function findDotGit(path: string): Promise<{ readonly root: string; readonly gitDir: string | undefined } | undefined> {
	for (let root = path; ; root = dirname(root)) {
		const dotGit = join(root, '.git');
		try {
			if ((await fs.stat(dotGit)).isDirectory()) {
				return { root, gitDir: undefined };
			}
			const gitDir = /^gitdir:\s*(?<dir>.+?)\s*$/m.exec(await fs.readFile(dotGit, 'utf8'))?.groups?.dir;
			if (gitDir !== undefined) {
				return { root, gitDir };
			}
		} catch {
			// このフォルダーには無い
		}
		if (dirname(root) === root) {
			return undefined;
		}
	}
}

/**
 * `path` の作業ツリーの git の管理フォルダー（ワークツリーなら `.git/worktrees/<名前>`）。git を動かさずに読む。
 * @param toHostPath `.git` ファイルに書かれたパスを、このプロセスから開けるパスにする（WSL の中のリポジトリのため）
 */
export async function paradisFindGitDir(path: string, toHostPath: (root: string, gitPath: string) => string): Promise<string | undefined> {
	if (!isAbsolute(path)) {
		return undefined;
	}
	const found = await findDotGit(path) ?? await findDotGit(await fs.realpath(path).catch(() => path));
	if (found === undefined) {
		return undefined;
	}
	return found.gitDir === undefined ? join(found.root, '.git') : toHostPath(found.root, found.gitDir);
}

/** 管理フォルダーの HEAD が指すブランチ。`detached` はブランチにいない、`unknown` は読めない・この形では持っていない。 */
export async function paradisReadHeadBranch(gitDir: string): Promise<{ readonly branch: string } | 'detached' | 'unknown'> {
	let head: string;
	try {
		head = (await fs.readFile(join(gitDir, 'HEAD'), 'utf8')).trim();
	} catch {
		return 'unknown';
	}
	const branch = /^ref: refs\/heads\/(?<branch>.+)$/.exec(head)?.groups?.branch;
	if (branch === undefined) {
		return /^[0-9a-f]{40,64}$/.test(head) ? 'detached' : 'unknown';
	}
	// reftable のリポジトリの HEAD は、いつも `refs/heads/.invalid`
	return branch === '.invalid' ? 'unknown' : { branch };
}
