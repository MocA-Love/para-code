/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// Keep this module free of imports: paradisBrowserMcpShimCore uses it, and the shim runs as a standalone node script.

// 道具の引数の別名（2026-11-29、para-browser の使われ方の調査の B1・B4・B5）。エージェントがよく取り違える名前
// （close_browser_tab の `tabId` と、ほかの道具の `tab_id` など）は、どちらでも受ける。Claude Code は
// `additionalProperties: false` のスキーマに無い引数を送る前に断るので、別名もスキーマに載せる。
// 別名の説明はこのファイルの決まった文にし、para CLI はこの文から別名と分かって、手引き（help）では本来の名前の
// 行にまとめる。読み替え（別名 → 本来の名前）は paradisToolArgumentAliases.ts が引数の突き合わせの前に行う。

/** 別名の引数の説明。`target` は本来の引数の名前。 */
export function paradisArgumentAliasDescription(target: string): string {
	return `Alias of "${target}" (the same argument under another name); pass only one of them.`;
}

const ALIAS_DESCRIPTION = /^Alias of "(?<target>[A-Za-z_][A-Za-z0-9_]*)" \(the same argument under another name\)/;

/** 引数のスキーマが {@link paradisArgumentAliasDescription} の別名なら、本来の引数の名前を返す。 */
export function paradisArgumentAliasTarget(schema: unknown): string | undefined {
	if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
		return undefined;
	}
	const description = (schema as { readonly description?: unknown }).description;
	return typeof description === 'string' ? ALIAS_DESCRIPTION.exec(description)?.groups?.target : undefined;
}

/**
 * 道具ごとの、別名 → 本来の名前。両方を渡されたら本来の名前を使う。
 * - タブを選ぶ・閉じる・プロファイルを切り替える道具は、ほかの道具と同じ `tab_id` を本来の名前にし、前の `tabId` も受ける
 * - take_screenshot の `filePath` と capture_screenshot の `saveTo` は、互いの名前も受ける
 * - write_site_note の本文は `text`。エージェントがよく渡す `note` も受ける（q.html Q681）
 */
export const PARADIS_TOOL_ARGUMENT_ALIASES: ReadonlyMap<string, readonly (readonly [alias: string, target: string])[]> = new Map<string, readonly (readonly [string, string])[]>([
	['select_browser_tab', [['tabId', 'tab_id']]],
	['close_browser_tab', [['tabId', 'tab_id']]],
	['switch_browser_profile', [['tabId', 'tab_id']]],
	['take_screenshot', [['saveTo', 'filePath']]],
	['capture_screenshot', [['filePath', 'saveTo']]],
	['write_site_note', [['note', 'text']]],
]);
