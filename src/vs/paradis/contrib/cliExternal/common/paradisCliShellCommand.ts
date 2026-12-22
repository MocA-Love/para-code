/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外のターミナルで `para` を打てるようにする小さなスクリプト（シェルコマンド）の中身と置き場所の決め（純関数）。
// 実際に書くのは main プロセス（electron-main/paradisCliShellCommandMain.ts）。

/** main プロセスのチャネル。 */
export const PARADIS_CLI_SHELL_COMMAND_CHANNEL = 'paradisCliShellCommand';

export const enum ParadisCliShellCommandMethod {
	Install = 'install',
	Uninstall = 'uninstall',
}

/** 置いたスクリプトの印（Para Code が置いたものだけを上書き・削除する）。 */
export const PARADIS_CLI_SHELL_COMMAND_MARK = '# PARA-CODE: para shell command placed by Para Code';

export type ParadisCliShellCommandResult =
	| {
		readonly ok: true; readonly path: string; readonly onPath: boolean;
		/** 先に見つかる場所に、Para Code の置いたものではない `para` がある（そちらが動く）。 */
		readonly shadowedBy?: string;
	}
	| { readonly ok: false; readonly reason: 'unsupported' | 'not-ours' | 'not-writable' | 'not-installed' | 'development-build' };

/** シェルの単一引用符の中へ入れる。 */
function quote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * 置くスクリプト。アプリの中の `para` のランチャーを、アプリの実行ファイルを Node.js として使って動かす
 * （外のターミナルには `PARA_CODE_CLI_NODE` も Node.js も無いことがあるため）。
 */
export function paradisCliShellCommandScript(launcher: string, executable: string): string {
	return [
		'#!/bin/sh',
		PARADIS_CLI_SHELL_COMMAND_MARK,
		'# Runs the para command of Para Code from outside terminals. Remove it with the Para Code',
		'# command that removes the para command from the shell.',
		// 既定値は単一引用符で別の変数に入れてから渡す（`${X:-word}` の word の中の `'` や `}` は、シェルによって壊れる）
		`para_code_node=${quote(executable)}`,
		`PARA_CODE_CLI_NODE="\${PARA_CODE_CLI_NODE:-$para_code_node}" exec ${quote(launcher)} "$@"`,
		'',
	].join('\n');
}

/**
 * 置き場所の候補（先頭から試す）。`/usr/local/bin` に書けなければ `~/.local/bin`。
 */
export function paradisCliShellCommandTargets(home: string): readonly string[] {
	return ['/usr/local/bin/para', `${home}/.local/bin/para`];
}

/** 置いたスクリプトか（2 行目が印と一致する）。 */
export function paradisIsCliShellCommandScript(content: string | undefined): boolean {
	return content?.split('\n')[1] === PARADIS_CLI_SHELL_COMMAND_MARK;
}

/** `PATH` にそのフォルダがあるか（`:` 区切り。末尾の `/` は無視）。 */
export function paradisPathIncludes(pathValue: string | undefined, folder: string): boolean {
	const normalize = (value: string) => value.replace(/\/+$/, '');
	return (pathValue ?? '').split(':').some(entry => entry.length > 0 && normalize(entry) === normalize(folder));
}
