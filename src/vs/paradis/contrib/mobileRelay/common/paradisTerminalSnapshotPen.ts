/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

const ALT_BUFFER_START = '\x1b[?1049h\x1b[H';

/**
 * xterm の serialize の出力を、別の xterm に書いても色がずれないように直す。
 *
 * serialize は、代替画面に切り替える前に、そのときのカーソルの色（代替画面の側のもの）を書き出し、
 * 代替画面の中身をその色のまま書き始める。受け取った側では、代替画面の色の無い文字に色が付く
 * （vim の本文が `~` の色になる。2026-12-19 に Rex のペインとモバイルのターミナルで実測。
 * `@xterm/addon-serialize` の挙動）。代替画面の頭で色を戻す。カーソルの色は serialize が末尾で書き直す。
 */
export function paradisResetPenAtAltBuffer(serialized: string): string {
	const index = serialized.indexOf(ALT_BUFFER_START);
	return index === -1 ? serialized : `${serialized.slice(0, index + ALT_BUFFER_START.length)}\x1b[0m${serialized.slice(index + ALT_BUFFER_START.length)}`;
}
