/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 裏で起こす CLI の作業フォルダ。使用量や版を読むだけの CLI はどのプロジェクトとも関係が無いので、
// Para Code が持つ専用のフォルダで動かす。プロジェクトの中で動かす意味がある CLI は、呼び出し側が cwd を渡す。

import * as fs from 'fs';
import { homedir } from 'os';
import { join, parse } from '../../base/common/path.js';

/**
 * 裏で起こす CLI に渡す作業フォルダ（`~/.para-code/cli`）。無ければ作り、消されていれば作り直す。
 * npm などは親のフォルダへ向かって `package.json` を探すので、最小の `package.json` を置いてここで止める。
 * 起こす直前に同期で呼ぶ（確かめてから起こすまでの間にフォルダが消えないように）。
 * 作れないときはホーム、ホームも無いときはルートを返す（無いフォルダを渡すと、CLI が見つからないときと同じ失敗になるため）。
 */
export function paradisCliWorkingDirectory(home: string = homedir()): string {
	const folder = join(home, '.para-code', 'cli');
	try {
		// eslint-disable-next-line local/code-no-sync-fs -- The folder must exist when the CLI is spawned right after this, so this must not yield; it touches one small local folder.
		fs.mkdirSync(folder, { recursive: true });
	} catch {
		return isDirectory(home) ? home : parse(home).root || parse(process.execPath).root;
	}
	try {
		// eslint-disable-next-line local/code-no-sync-fs -- The folder must exist when the CLI is spawned right after this, so this must not yield; it touches one small local folder.
		fs.writeFileSync(join(folder, 'package.json'), '{ "private": true }\n', { flag: 'wx' });
	} catch {
		// もうある。書けないときも、フォルダはそのまま使える
	}
	return folder;
}

function isDirectory(path: string): boolean {
	try {
		// eslint-disable-next-line local/code-no-sync-fs -- The folder must exist when the CLI is spawned right after this, so this must not yield; it touches one small local folder.
		return fs.statSync(path).isDirectory();
	} catch {
		return false;
	}
}
