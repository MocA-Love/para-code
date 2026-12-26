/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// common/paradisForkWorktreeHooks.ts の判定を、このプロセスから見えるファイルで動かす（スペースの git と、SSH のタスクボード）。

import { promises as fs } from 'fs';
import { dirname, isAbsolute, join } from '../../base/common/path.js';
import { IParadisForkWorktreeResult, PARADIS_CONFIGURED_HOOKS_ARGS, paradisInspectForkWorktree, paradisParseConfiguredHooks } from '../common/paradisForkWorktreeHooks.js';

function isMissing(error: unknown): boolean {
	return ['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '');
}

export interface IParadisForkWorktreeGitHost {
	/** 管理フォルダーで git を動かし、標準出力を返す。 */
	readonly run: (gitDir: string, args: readonly string[]) => Promise<string>;
	/** そのエラーが、git が終了コード 1 で終わったことを表すか。 */
	readonly isExitCodeOne: (error: unknown) => boolean;
	/** git が書いたパス（`root` からの相対か絶対）を、このプロセスから開けるパスにする。 */
	readonly toHostPath?: (root: string, gitPath: string) => string;
}

/**
 * `cwd` で動く git（`args` は `-C` の後ろ）が、fork から来た PR のコードに触れるか。リポジトリでなければ false。
 * 読めないものがあれば true（hook を使わせない側に倒す）。
 */
export async function paradisInspectForkWorktreeGit(cwd: string, args: readonly unknown[], host: IParadisForkWorktreeGitHost): Promise<IParadisForkWorktreeResult> {
	const toHostPath = host.toHostPath ?? ((root: string, gitPath: string) => isAbsolute(gitPath) ? gitPath : join(root, gitPath));
	const steps = paradisInspectForkWorktree(cwd, args, { join, dirname, isAbsolute, toHostPath });
	let step = steps.next();
	while (!step.done) {
		const { kind, path } = step.value;
		let answer: string | undefined;
		if (kind === 'head') {
			answer = await host.run(path, ['symbolic-ref', '--quiet', 'HEAD']).catch(error => host.isExitCodeOne(error) ? '' : undefined);
		} else if (kind === 'realpath') {
			answer = await fs.realpath(path).catch(() => undefined);
		} else {
			try {
				answer = await fs.readFile(path, 'utf8');
			} catch (error) {
				if (!isMissing(error)) {
					return { foreign: true };
				}
			}
		}
		step = steps.next(answer);
	}
	return step.value;
}

const CONFIGURED_HOOKS_MAX_AGE_MS = 10 * 60_000;

/** 設定にある hook の名前。git を増やさないよう、しばらく使い回す（{@link PARADIS_CONFIGURED_HOOKS_ARGS}）。 */
export class ParadisConfiguredHooks {

	private readonly known = new Map<string, { readonly names: Promise<readonly string[]>; readonly readAt: number }>();

	/** @param run `cwd` で git を動かし、標準出力を返す。1 つも無い（終了コード 1）・読めないときは例外か空 */
	constructor(private readonly run: (cwd: string, args: readonly string[]) => Promise<string>) { }

	names(cwd: string): Promise<readonly string[]> {
		const known = this.known.get(cwd);
		if (known !== undefined && Date.now() - known.readAt < CONFIGURED_HOOKS_MAX_AGE_MS) {
			return known.names;
		}
		const names = this.run(cwd, PARADIS_CONFIGURED_HOOKS_ARGS).then(paradisParseConfiguredHooks, () => []);
		this.known.set(cwd, { names, readAt: Date.now() });
		return names;
	}
}
