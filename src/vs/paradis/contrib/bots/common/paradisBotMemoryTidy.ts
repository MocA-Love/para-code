/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 記憶の整理（Bot のページの「記憶を整理する」と、その定期の設定）の、副作用の無い規則。
//
// 整理は定期実行の台帳に、その Bot の `tidy` の段の定義として置く（1 つの Bot に 1 つ）。起動は見回りと同じ読むだけの引数
// （Web も無し）で、Bot の専用フォルダを読める。書けるのは、この道具（bot_memory_tidy_write）で渡す MEMORY.md の全文だけで、
// Para Code が書く（エージェントはファイルを書けない）。起動の前に Para Code が記憶の写し（「整理の前」）を取り、利用者は
// Bot のページで写しと今の MEMORY.md の差分を見て、写しに戻せる。Orca の Tidy-up（道具なしの実行が下書きを返し、Orca が
// 確かめて書く）と同じ考え方。

import type { IParadisMcpToolDefinition } from '../../agentBrowser/common/paradisMcpToolProvider.js';

export const PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL = 'bot_memory_tidy_write';
export const PARADIS_BOT_MEMORY_TIDY_READ_TOOL = 'bot_memory_tidy_read';
/** 記憶の整理のペインに渡す道具の全部（これ以外は渡さず、呼ばれても断る）。 */
export const PARADIS_BOT_MEMORY_TIDY_TOOLS: readonly string[] = [PARADIS_BOT_MEMORY_TIDY_READ_TOOL, PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL];

/** 書き直した MEMORY.md の長さの上限（文字）。 */
export const PARADIS_BOT_TIDY_MEMORY_LIMIT = 64 * 1024;
/** 前の行がこれより多いときだけ、行が減りすぎていないかを見る。 */
const SHRINK_CHECK_FROM_LINES = 8;

export const PARADIS_BOT_MEMORY_TIDY_READ_TOOL_DEFINITION: IParadisMcpToolDefinition = {
	name: PARADIS_BOT_MEMORY_TIDY_READ_TOOL,
	description: 'Para Code bots only, in a memory tidy-up. Read your MEMORY.md as it was when this tidy-up started. This and bot_memory_tidy_write are the only tools of a tidy-up.',
	inputSchema: { type: 'object', properties: {}, additionalProperties: false },
	annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export const PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL_DEFINITION: IParadisMcpToolDefinition = {
	name: PARADIS_BOT_MEMORY_TIDY_WRITE_TOOL,
	description: 'Para Code bots only, in a memory tidy-up (a run Para Code started to tidy your memory). Give the whole new MEMORY.md; Para Code writes it in place of the old one (which it already copied, so your owner can see the difference and undo it). It refuses an empty file, a file over 64 KiB, one much longer than the old one, one that keeps fewer than half of the old non-empty lines, and a line that starts with "@". You cannot change other files.',
	inputSchema: {
		type: 'object',
		properties: {
			memory: { type: 'string', maxLength: PARADIS_BOT_TIDY_MEMORY_LIMIT, description: 'The whole new MEMORY.md.' },
		},
		required: ['memory'],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** 最後の記憶の整理（Bot のチャネルの `memoryTidyDiff` の値）。 */
export interface IParadisBotMemoryTidyDiff {
	/** 整理の前の写しを取った時刻（写しに戻すときに渡す）。 */
	readonly takenAt: number;
	/** 整理を始めた時刻。 */
	readonly startedAt: number;
	/** 書いた・途中で書き換わったので書かなかった・まだ書いていない（書かずに終わった）。 */
	readonly outcome: 'started' | 'written' | 'refused';
	/** 写しの MEMORY.md。 */
	readonly before: string;
	/** 整理が書いた MEMORY.md（書いたときだけ）。差分はこれと写しで見せる（その後の会話の書き足しを整理の結果に見せない）。 */
	readonly after?: string;
	/** 整理が書いた後に、MEMORY.md が書き換わっている（戻すとその書き足しも消える）。 */
	readonly changedSince?: boolean;
}

/** 空でない行の数。 */
export function paradisBotMemoryLineCount(text: string): number {
	return text.split(/\r?\n/).filter(line => line.trim().length > 0).length;
}

/** 書き直した MEMORY.md そのものの問題（空・大きすぎる）。無ければ undefined。 */
export function paradisBotTidiedMemoryProblem(text: string): string | undefined {
	if (text.trim().length === 0) {
		return 'The new MEMORY.md is empty. Give the whole tidied file.';
	}
	if (text.length > PARADIS_BOT_TIDY_MEMORY_LIMIT) {
		return `The new MEMORY.md is longer than ${PARADIS_BOT_TIDY_MEMORY_LIMIT} characters. Keep the index short and leave details in memory/<topic>.md.`;
	}
	return undefined;
}

/**
 * 前の MEMORY.md と比べた問題: 行が減りすぎている（半分より少ない）・長くなりすぎている（整理は短くするもの。前の 1.2 倍と
 * 200 文字を超える分）・行の頭に `@`（Claude Code が別のファイルを読み込む書き方）がある。無ければ undefined。
 */
export function paradisBotTidyShrinkProblem(previous: string, next: string): string | undefined {
	const before = paradisBotMemoryLineCount(previous);
	const after = paradisBotMemoryLineCount(next);
	if (next.split(/\r?\n/).some(line => /^\s*@/.test(line))) {
		return 'A line of the new MEMORY.md starts with "@", which would make the agent read another file. Write facts only.';
	}
	if (next.length > previous.length * 1.2 + 200) {
		return 'The new MEMORY.md is much longer than the old one. A tidy-up merges and shortens; it does not add new text.';
	}
	if (before >= SHRINK_CHECK_FROM_LINES && after * 2 < before) {
		return `The new MEMORY.md keeps ${after} of ${before} non-empty lines. A tidy-up merges and drops a few lines; it does not remove most of the memory. Keep the facts and try again.`;
	}
	return undefined;
}

/** 差分の 1 行。 */
export interface IParadisBotDiffLine {
	readonly kind: 'same' | 'added' | 'removed';
	readonly text: string;
}

/** 差分を求める行の数の上限（両方の合計。超えたら差分を出さずに件数だけ見せる）。 */
export const PARADIS_BOT_DIFF_LINE_LIMIT = 2000;

/**
 * 行ごとの差分（最長共通部分列）。行が多すぎるときは undefined。同じ行は `same`、消えた行は `removed`、増えた行は
 * `added` で、消えた行を先に並べる。
 */
export function paradisBotLineDiff(before: string, after: string): IParadisBotDiffLine[] | undefined {
	const a = before.split(/\r?\n/);
	const b = after.split(/\r?\n/);
	if (a.length + b.length > PARADIS_BOT_DIFF_LINE_LIMIT) {
		return undefined;
	}
	const width = b.length + 1;
	const table = new Uint16Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
		}
	}
	const lines: IParadisBotDiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			lines.push({ kind: 'same', text: a[i] });
			i++;
			j++;
		} else if (j >= b.length || (i < a.length && table[(i + 1) * width + j] >= table[i * width + j + 1])) {
			lines.push({ kind: 'removed', text: a[i] });
			i++;
		} else {
			lines.push({ kind: 'added', text: b[j] });
			j++;
		}
	}
	return lines;
}
