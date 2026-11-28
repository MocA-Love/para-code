/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * What the fork's Para Browser MCP decided for a tab it holds, read by upstream's `BrowserView` (PARA-PATCH lines in
 * browserView.ts). Since 1.148 upstream manages a tab's background throttling and its HTTP sign-in itself, and both
 * would otherwise undo or duplicate what the fork's agent tools did.
 */

const throttlingWishes = new WeakMap<object, boolean>();

/**
 * Record the background throttling the fork set on a tab while its agent holds it (`undefined` when the agent lets
 * go). Upstream re-applies its own value on every `dom-ready` and audience change, which would turn throttling back on
 * for a held tab whose page navigates.
 */
export function paradisSetAgentBackgroundThrottling(webContents: object, enabled: boolean | undefined): void {
	if (enabled === undefined) {
		throttlingWishes.delete(webContents);
	} else {
		throttlingWishes.set(webContents, enabled);
	}
}

/**
 * The background throttling a tab gets: upstream's choice (`upstreamEnabled`), except that while the fork's agent
 * holds the tab, the agent's choice counts too (throttled only when both allow it).
 */
export function paradisEffectiveBackgroundThrottling(webContents: object, upstreamEnabled: boolean): boolean {
	const wish = throttlingWishes.get(webContents);
	return wish === undefined ? upstreamEnabled : wish && upstreamEnabled;
}

const loginsAnsweredByAgent = new WeakSet<object>();

/** The fork answered this `login` event with the credentials an agent set (`set_http_credentials`). */
export function paradisMarkLoginAnsweredByAgent(event: object): void {
	loginsAnsweredByAgent.add(event);
}

/**
 * Whether the fork already answered this `login` event. Upstream then must not queue its own sign-in dialog, which
 * would stay on screen and answer the same request a second time.
 */
export function paradisIsLoginAnsweredByAgent(event: object): boolean {
	return loginsAnsweredByAgent.has(event);
}
