/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先（`para auth login` の端末）の要求の待ち時間。外側ほど長くする（CLI > shared process > 窓）。内側が先に諦め、
// 外側が内側の結果を受け取れるように。順は paradisCliClientTimeouts.test.ts が比べる。

/** 窓: 長い文を見せる確認の答えを待つ上限。 */
export const PARADIS_CLI_CLIENT_WINDOW_DIALOG_MS = 90_000;
/** 窓: Touch ID の答えを待つ上限。 */
export const PARADIS_CLI_CLIENT_WINDOW_TOUCH_ID_MS = 150_000;

/** shared process: 読むだけの道具で窓を待つ上限。 */
export const PARADIS_CLI_CLIENT_SHARED_READ_MS = 15_000;
/** shared process: Touch ID の要る道具で窓を待つ上限（窓の確認＋Touch ID より長く）。 */
export const PARADIS_CLI_CLIENT_SHARED_WRITE_MS = 270_000;
/** shared process: 変更ごとの削除で窓を待つ上限（Touch ID の後に消すのに時間がかかる）。 */
export const PARADIS_CLI_CLIENT_SHARED_FORCE_REMOVE_MS = 600_000;

/** CLI: 読むだけの道具と、道具以外（whoami など）の待ち。 */
export const PARADIS_CLI_CLIENT_CLI_READ_MS = 30_000;
/** CLI: 書く・Touch ID の要る道具の待ち。 */
export const PARADIS_CLI_CLIENT_CLI_WRITE_MS = 300_000;
/** CLI: 変更ごとの削除の待ち。 */
export const PARADIS_CLI_CLIENT_CLI_FORCE_REMOVE_MS = 620_000;

/** 読むだけの道具（窓を短く待つ）。 */
const READ_TOOLS: ReadonlySet<string> = new Set(['list_spaces', 'list_terminals', 'read_terminal']);

/** その要求の重さ。`read`: 読むだけ・道具以外、`forceRemove`: 変更ごとの削除、`write`: そのほか（Touch ID の要るもの）。 */
export function paradisCliClientRequestKind(method: string, params: unknown): 'read' | 'write' | 'forceRemove' {
	if (method !== 'tools/call' || !params || typeof params !== 'object') {
		return 'read';
	}
	const { name, arguments: args } = params as { readonly name?: unknown; readonly arguments?: unknown };
	if (typeof name !== 'string' || READ_TOOLS.has(name)) {
		return 'read';
	}
	if (name === 'remove_space' && args && typeof args === 'object' && (args as { readonly force?: unknown }).force === true) {
		return 'forceRemove';
	}
	return 'write';
}

/** CLI がその要求を待つ時間。 */
export function paradisCliClientCliTimeout(method: string, params: unknown): number {
	switch (paradisCliClientRequestKind(method, params)) {
		case 'read': return PARADIS_CLI_CLIENT_CLI_READ_MS;
		case 'write': return PARADIS_CLI_CLIENT_CLI_WRITE_MS;
		case 'forceRemove': return PARADIS_CLI_CLIENT_CLI_FORCE_REMOVE_MS;
	}
}

/** shared process が窓を待つ時間。 */
export function paradisCliClientSharedTimeout(method: string, params: unknown): number {
	switch (paradisCliClientRequestKind(method, params)) {
		case 'read': return PARADIS_CLI_CLIENT_SHARED_READ_MS;
		case 'write': return PARADIS_CLI_CLIENT_SHARED_WRITE_MS;
		case 'forceRemove': return PARADIS_CLI_CLIENT_SHARED_FORCE_REMOVE_MS;
	}
}
