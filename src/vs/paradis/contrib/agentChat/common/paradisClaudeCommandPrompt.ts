/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// Claude Code のコマンドの許可の画面が、カードに出したコマンドのものかを確かめる。副作用の無い関数だけを置く。

import { paradisPermissionPromptBox } from './paradisAgentTuiScreen.js';

/** コマンドの上下の点線（{@link paradisClaudeCommandPromptShows} の新しい形）。行の先頭から始まる。コマンドの行は字下げされるので、中に同じ文字が並んでいても数えない。 */
const DASHED_LINE = /^\u254C{8,}\s*$/;
const HEADING = 'Doyouwanttoproceed?';
/** 理由を言わない定型の行。点線の無い形では、コマンドの続きと見分けられる文言だけを除く。 */
const GENERIC_WARNING = 'Thiscommandrequiresapproval';
/** 枠の題名（`Bash command`・`PowerShell command`）。後ろに `· from the <名前> agent` が付くことがある。 */
const TITLE = /^\s*\S+ command(?:\s*$|\s+\u00B7)/;

/** 行の両端の枠の縦線を除き、空白を除いてつなぐ（折り返しの位置を見ない）。大文字と小文字は区別する。 */
function joined(lines: readonly string[]): string {
	return lines.map(line => line.replace(/^[\s\u2502\u2503]+|[\s\u2502\u2503]+$/g, '').replace(/\s+/g, '')).join('');
}

function withoutEnd(text: string, end: string): string | undefined {
	return text.endsWith(end) ? text.slice(0, text.length - end.length) : undefined;
}

/**
 * 画面の下端に出ている Claude Code の許可の確認が、このコマンド（と説明）のものか。
 *
 * 枠は「題名 / 説明 / 点線 / コマンド / 点線 / 警告 / 見出し」（2.1.289 以降）か「題名 / コマンド / 説明 / 見出し」の形。
 * 枠の全体が見えていて、コマンドの全文がちょうど一致し、説明があれば説明も一致したときだけ true。枠の上端が画面の外に
 * あるとき（画面に収まらない長いコマンド）は、先頭を照らせないので false。
 *
 * false なら、呼び出し側は打たずに、ターミナルで答えてもらう。
 */
export function paradisClaudeCommandPromptShows(screen: string, command: string, description: string | undefined): boolean {
	const box = paradisPermissionPromptBox(screen);
	const expected = joined(command.split('\n'));
	const note = description !== undefined ? joined(description.split('\n')) : '';
	if (box === undefined || !box.whole || expected.length === 0) {
		return false;
	}
	const lines = box.lines;
	const title = lines.findIndex(line => line.replace(/[\s\u2502\u2503]+/g, '').length > 0);
	if (title < 0 || !TITLE.test(lines[title].replace(/^[\s\u2502\u2503]+|[\s\u2502\u2503]+$/g, ''))) {
		return false;
	}
	const first = lines.findIndex(line => DASHED_LINE.test(line));
	if (first >= 0) {
		const last = lines.findLastIndex(line => DASHED_LINE.test(line));
		// 題名が折り返すことがあるので、説明は題名の行からの末尾で見る
		return last > first && joined(lines.slice(first + 1, last)) === expected && joined(lines.slice(title, first)).endsWith(note);
	}
	const body = withoutEnd(joined(lines.slice(title + 1)), HEADING);
	if (body === undefined) {
		return false;
	}
	return [body, withoutEnd(body, GENERIC_WARNING)].some(text => text !== undefined && withoutEnd(text, note) === expected);
}
