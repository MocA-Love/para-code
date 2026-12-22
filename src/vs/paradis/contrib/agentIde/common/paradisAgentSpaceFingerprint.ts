/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { StringSHA1 } from '../../../../base/common/hash.js';

/** 作業ツリーで git を 1 回動かす（標準出力。0 以外で終わった・読めないときは Error）。 */
export type ParadisAgentSpaceGit = (args: string[]) => Promise<string | Error>;
/** 作業ツリーの中のファイルの大きさと更新時刻（相対パス。無ければ undefined）。 */
export type ParadisAgentSpaceStat = (relativePath: string) => Promise<{ readonly size: number; readonly mtime: number } | undefined>;

/** 中身の指紋で比べる未追跡のファイルの数の上限（超えると比べきれないので消さずに断る）。 */
export const PARADIS_AGENT_SPACE_FINGERPRINT_MAX_UNTRACKED = 2000;

/**
 * 変更ごと消す前に、捨てる中身の指紋を作る（確かめている間に、同じ件数のまま中身が入れ替わったら消さないため）。
 * HEAD・変更されたファイルのパスと状態（ステージの状態を含む）・未追跡のファイルの大きさと更新時刻・`git diff HEAD` の内容から作る。
 * 比べきれない（git が 0 以外で終わった＝出力が上限を超えたときを含む・未追跡のファイルが多すぎる）ときは Error を返し、
 * 呼び出し側は消さずに断る。
 */
export async function paradisAgentSpaceFingerprint(git: ParadisAgentSpaceGit, stat: ParadisAgentSpaceStat): Promise<string | Error> {
	const head = await git(['rev-parse', 'HEAD']);
	const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
	const diff = await git(['diff', 'HEAD', '--binary', '--no-ext-diff', '--no-color']);
	for (const part of [head, status, diff]) {
		if (part instanceof Error) {
			return new Error(`Para Code could not compare the changes of the worktree (${part.message}), so it does not discard them.`);
		}
	}
	const untracked = paradisAgentSpaceStatusEntries(status as string).filter(entry => entry.startsWith('?? ')).map(entry => entry.slice(3));
	if (untracked.length > PARADIS_AGENT_SPACE_FINGERPRINT_MAX_UNTRACKED) {
		return new Error(`The worktree has more than ${PARADIS_AGENT_SPACE_FINGERPRINT_MAX_UNTRACKED} untracked files, too many to compare, so Para Code does not discard them.`);
	}
	const sha = new StringSHA1();
	sha.update(`${head}\0${status}\0${diff}\0`);
	for (const path of untracked) {
		const info = await stat(path);
		sha.update(info ? `${path}\0${info.size}\0${info.mtime}\0` : `${path}\0missing\0`);
	}
	return sha.digest();
}

/** 再生成できるので数えない、無視されたフォルダの名前。 */
const REGENERABLE_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', '.next', 'target', '.cache']);

/**
 * git が無視しているもののうち、`.env` で始まる名前の数（秘密を入れることが多いファイル）。再生成できるフォルダの中は数えない。
 * 中身は読まない。数えられないときは Error。
 */
export async function paradisAgentSpaceIgnoredSecrets(git: ParadisAgentSpaceGit): Promise<number | Error> {
	const status = await git(['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal']);
	if (status instanceof Error) {
		return status;
	}
	return paradisAgentSpaceStatusEntries(status)
		.filter(entry => entry.startsWith('!! '))
		.map(entry => entry.slice(3).replace(/\/$/, ''))
		.filter(path => {
			const parts = path.split('/');
			return parts[parts.length - 1].startsWith('.env') && !parts.slice(0, -1).some(part => REGENERABLE_DIRECTORIES.has(part));
		}).length;
}

/** `status -z` の出力の項目（名前の変更の元の名前は、状態の付かない別の項目として続く）。 */
function paradisAgentSpaceStatusEntries(status: string): string[] {
	return status.split('\0').filter(entry => entry.length > 0);
}
