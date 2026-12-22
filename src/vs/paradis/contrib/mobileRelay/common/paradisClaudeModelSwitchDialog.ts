/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisClaudeModelDisplayName } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';

// Claude Code の「Switch model?」の画面の読み取り（paradisAgentModelSwitchGuard.ts が Enter を送ってよいかを決める）。
//
// 2.1.348・2.1.353・2.1.354 の実画面（2026-12-22、40 桁のペインを含む）:
//   Switch model?
//   Your next response will be slower and use more tokens
//   This conversation is cached for the current model. Switching to Sonnet 5.6 means the full history gets re-read.
//   ❯ 1. Yes, switch to Sonnet 5.6
//     2. No, go back
//   enter to confirm · esc to cancel
// 切り替え先は、CLI が知っているモデルなら名前（`Sonnet 4.6 (1M context)`・`Opus in plan mode, else Sonnet`）、知らない
// モデルなら渡した id のまま（2.1.353 の `claude-opus-5-6`）。

// workbench の起動バンドルに入るので、U+0100 以上の記号は番号で書く（元の形は上の行のコメント）。
const TITLE_LINE = /^\s*Switch model\?\s*$/i;
// /^\s*❯\s*1[.)]\s*Yes, switch to\s*(?<target>.*)$/
const YES_LINE = /^\s*\u276f\s*1[.)]\s*Yes, switch to\s*(?<target>.*)$/;
const NO_LINE = /^\s*2[.)]\s*No\b/;
/** 選択肢より下にあってよい行の数（操作の説明。狭いペインでは折り返す）。これより多ければ、会話の本文に残った文言。 */
const FOOTER_MAX_LINES = 3;
/** 「Yes」の行の折り返しと、見出しから「Yes」の行までの行数の上限（狭いペインで折り返す）。 */
const TARGET_MAX_LINES = 4;
const BODY_MAX_LINES = 20;

// /^\s*─{8,}/
const HORIZONTAL_RULE_LINE = /^\s*\u2500{8,}/;
// /^\s*❯(?!\s*\d+[.)])(?<text>.*)$/
const PROMPT_LINE = /^\s*\u276f(?!\s*\d+[.)])(?<text>.*)$/;

function filledLines(screen: string): string[] {
	return screen.split('\n').filter(line => line.trim().length > 0);
}

/**
 * 画面の最下部に「Switch model?」が出ていて、カーソルが「Yes」にあれば、切り替え先の表記。見出しか選択肢が欠けている・カーソルが
 * 「No」にある・下に入力欄が戻っているときは undefined。
 */
export function paradisClaudeModelSwitchTarget(screen: string): string | undefined {
	const lines = filledLines(screen);
	const no = lines.findLastIndex(line => NO_LINE.test(line));
	if (no < 0 || lines.length - 1 - no > FOOTER_MAX_LINES) {
		return undefined;
	}
	for (let yes = no - 1; yes >= Math.max(0, no - TARGET_MAX_LINES); yes--) {
		const target = YES_LINE.exec(lines[yes])?.groups?.target;
		if (target !== undefined) {
			return lines.slice(Math.max(0, yes - BODY_MAX_LINES), yes).some(line => TITLE_LINE.test(line))
				? [target, ...lines.slice(yes + 1, no)].map(line => line.trim()).join(' ').trim()
				: undefined;
		}
	}
	return undefined;
}

/** 系統の別名と、`opusplan` の表記。`best` は opus と同じモデル（Claude Code の文書）。 */
const ALIAS_TARGETS: ReadonlyMap<string, RegExp> = new Map([
	...['opus', 'sonnet', 'haiku', 'fable'].map((family): [string, RegExp] => [family, new RegExp(`^(?:${family} ?\\d|claude-${family}-\\d)`, 'i')]),
	['best', /^(?:opus ?\d|claude-opus-\d)/i],
	['opusplan', /^opus ?in ?plan ?mode/i],
]);

/**
 * 「Switch model?」の切り替え先（{@link paradisClaudeModelSwitchTarget}）が、`/model <値>` で頼んだモデルか。別名は会話の CLI の版で
 * 指すモデルが変わるので、系統までを比べる。指すモデルを決められない値（`default` など）は false。
 */
export function paradisClaudeModelSwitchTargetMatches(target: string, value: string): boolean {
	const requested = value.trim().toLowerCase().replace(/\[[a-z0-9]+\]$/, '');
	const alias = ALIAS_TARGETS.get(requested);
	if (alias !== undefined) {
		return alias.test(target);
	}
	// `(1M context)` などの添え書きと、折り返しで増えた空白は見ない
	const normalize = (text: string) => text.replace(/\([^()]*\)\s*$/, '').replace(/\[[a-z0-9]+\]\s*$/i, '').replace(/\s+/g, '').toLowerCase();
	const shown = normalize(target);
	const name = paradisClaudeModelDisplayName(requested);
	return shown.length > 0 && (shown === normalize(requested) || (name !== undefined && shown === normalize(name)));
}

/** 画面に入力欄（横罫線のすぐ下の `❯`）が出ているか。確認や一覧は、入力欄の代わりに出る。 */
export function paradisClaudeScreenShowsInputBox(screen: string): boolean {
	const lines = filledLines(screen);
	return lines.some((line, index) => index > 0 && PROMPT_LINE.test(line) && HORIZONTAL_RULE_LINE.test(lines[index - 1]));
}

/** 会話に出ている最後の利用者の発言（コマンドを含む）の 1 行目。入力欄の書きかけは数えない。無ければ undefined。 */
export function paradisClaudeLastSpokenLine(screen: string): string | undefined {
	const lines = filledLines(screen);
	for (let index = lines.length - 1; index >= 0; index--) {
		const text = PROMPT_LINE.exec(lines[index])?.groups?.text.trim();
		if (text !== undefined && text.length > 0 && !(index > 0 && HORIZONTAL_RULE_LINE.test(lines[index - 1]))) {
			return text;
		}
	}
	return undefined;
}
