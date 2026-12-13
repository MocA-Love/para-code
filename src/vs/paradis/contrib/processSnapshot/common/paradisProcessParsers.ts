/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// main の paradisProcessDetailsMain.ts が読む出力の解釈（electron を読まずにテストできるようここに置く）。

/** `footprint --noCategories -f bytes` の出力から pid → バイトを読む。 */
export function paradisParseFootprintOutput(stdout: string): Map<number, number> {
	const result = new Map<number, number>();
	for (const line of stdout.split('\n')) {
		const match = /\[(\d+)\]:.*?Footprint:\s*(\d+)\s*B\b/.exec(line);
		if (match) {
			result.set(Number(match[1]), Number(match[2]));
		}
	}
	return result;
}

/** webview の URL（`vscode-webview://…/index.html?…&extensionId=…`）から拡張機能の ID を読む。 */
export function paradisWebviewExtensionId(url: string): string | undefined {
	const match = /[?&]extensionId=([^&#]+)/.exec(url);
	if (!match) {
		return undefined;
	}
	try {
		const id = decodeURIComponent(match[1]);
		return /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(id) ? id : undefined;
	} catch {
		return undefined;
	}
}
