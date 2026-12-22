/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Claude Code のモデルの別名。PC（paradisAgentSlashCommand.ts）とモバイルアプリ（app/mobile の agentBuiltinCommands.ts）で
// 共有する（アプリの tsconfig は noUncheckedIndexedAccess なので、ここは添字で読まない書き方にしておく）。

/**
 * `/config model=<値>` が受け付ける Claude Code のモデルの別名（2.1.289 で実測。ほかの値は `Model takes one of: …` で断られる）。
 * `/config model=` は `/model <値>` と違って会話の途中でも確認（Switch model?）を出さない。どちらも既定値（settings.json の
 * model）を書き換える。版を固定した id（`claude-mythos-5-1` など）は `/config` では受け付けられない（2.1.319 の `/config` の
 * model 行は別名の選択肢だけを持ち、「For a specific model ID, use /model.」と案内する）。
 */
export const PARADIS_CLAUDE_MODEL_ALIASES: readonly string[] = ['default', 'sonnet', 'opus', 'haiku', 'fable', 'best', 'sonnet[1m]', 'opus[1m]', 'fable[1m]', 'opusplan'];

/** モデルの別名なら小文字にしたもの。別名でなければ undefined。 */
export function paradisClaudeModelAlias(value: string): string | undefined {
	const lower = value.trim().toLowerCase();
	return PARADIS_CLAUDE_MODEL_ALIASES.includes(lower) ? lower : undefined;
}

/** モバイルから受け付けるモデルの値の形（別名・`[1m]` の付いた別名・版付きの id。キーで打つので、ほかの文字は通さない）。 */
export const PARADIS_CLAUDE_SETTING_VALUE_PATTERN = /^[A-Za-z0-9._:-]{1,200}(?:\[[a-z0-9]{1,8}\])?$/;

/**
 * `/model <値>` の値の扱い。
 * - `alias`: 別名（`/config model=<別名>` で送る）
 * - `id`: 別名ではないが形は正しい値（版付きの id など）。PC が持つモデルの一覧に載っていれば `/model <id>` で送る
 * - undefined: 形が違う（空白・記号を含む）。送らない
 */
export function paradisClaudeModelValue(value: string): { readonly kind: 'alias' | 'id'; readonly value: string } | undefined {
	const alias = paradisClaudeModelAlias(value);
	if (alias !== undefined) {
		return { kind: 'alias', value: alias };
	}
	const trimmed = value.trim();
	return PARADIS_CLAUDE_SETTING_VALUE_PATTERN.test(trimmed) ? { kind: 'id', value: trimmed } : undefined;
}

/** 会話の途中で切り替えてよいモデル 1 つ。`cliVersion` は、一覧を取った CLI の `--version`（CLI から取った行だけ）。 */
export interface IParadisSwitchableModel {
	readonly id: string;
	readonly resolvedModel?: string;
	readonly cliVersion?: string;
}

/** `2.1.354 (Claude Code)` の数の部分。読めなければ undefined。 */
function versionNumbers(version: string | undefined): readonly number[] | undefined {
	const match = version !== undefined ? /^\s*v?(\d+(?:\.\d+)+)/.exec(version) : null;
	return match?.[1]?.split('.').map(Number);
}

/** `a` が `b` より古い版か。どちらかが読めなければ false。 */
function isOlderVersion(a: string | undefined, b: string | undefined): boolean {
	const left = versionNumbers(a);
	const right = versionNumbers(b);
	if (left === undefined || right === undefined) {
		return false;
	}
	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		const difference = (left[index] ?? 0) - (right[index] ?? 0);
		if (difference !== 0) {
			return difference < 0;
		}
	}
	return false;
}

/**
 * 一覧を取った CLI より古い版で動いている会話で、別名の代わりに送る正式な id。別名のままでよければ undefined。
 *
 * 一覧はディスクの CLI から取るが、別名を解くのは会話で動いている CLI。Claude Code は自分を更新しても、動いている会話は古い版の
 * まま残るので、一覧の「Opus 5.6」（別名 `opus`）を選んでも、2.1.353 までの会話では Opus 5.5 になる。正式な id なら、その版が
 * 知らない id でも切り替わる（2.1.348・2.1.353 で `claude-opus-5-6` を実測、2026-12-22）。
 */
export function paradisClaudeModelIdForOlderSession(alias: string, sessionVersion: string | undefined, models: readonly IParadisSwitchableModel[]): string | undefined {
	const listed = models.find(model => model.id.toLowerCase() === alias.toLowerCase() && model.resolvedModel !== undefined && model.cliVersion !== undefined);
	return listed?.resolvedModel !== undefined && PARADIS_CLAUDE_SETTING_VALUE_PATTERN.test(listed.resolvedModel) && isOlderVersion(sessionVersion, listed.cliVersion)
		? listed.resolvedModel
		: undefined;
}

/**
 * PC が持つモデルの一覧（`--model` に渡す id と、別名が指す正式な id）から、`value` に当たる id を探す（大文字小文字は問わない）。
 * 一覧に無ければ undefined（任意の文字列を打たないため、一覧に載っている id だけを切り替えの対象にする）。
 */
export function paradisFindListedClaudeModel(value: string, models: readonly { readonly id: string; readonly resolvedModel?: string }[]): string | undefined {
	const lower = value.trim().toLowerCase();
	for (const model of models) {
		for (const candidate of [model.id, model.resolvedModel]) {
			if (candidate !== undefined && candidate.toLowerCase() === lower && PARADIS_CLAUDE_SETTING_VALUE_PATTERN.test(candidate)) {
				return candidate;
			}
		}
	}
	return undefined;
}
