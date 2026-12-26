/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { $, append } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { ParadisVisibleTextMark, paradisVisibleTextParts } from '../common/paradisAgentApprovalOperation.js';

function markLabel(mark: ParadisVisibleTextMark): string {
	switch (mark.kind) {
		case 'spaces': return localize('paradisAgentChat.markSpaces', "空白 {0} 個", mark.count);
		case 'blankLines': return localize('paradisAgentChat.markBlankLines', "空行 {0} 行", mark.count);
		case 'character': return mark.mixed
			? localize('paradisAgentChat.markMixed', "{0} など見えない文字 {1} 個", mark.code, mark.count)
			: mark.count > 1 ? `${mark.code} \u00d7${mark.count}` : mark.code;
	}
}

/** 文を足す。そのままでは見えない文字・長い空白・続く空行は、枠付きの印に替えて出す。 */
export function paradisAppendVisibleText(parent: HTMLElement, text: string): void {
	for (const part of paradisVisibleTextParts(text)) {
		if (part.mark === undefined) {
			parent.append(part.text);
		} else {
			append(parent, $('span.paradis-agent-chat-hidden-mark')).textContent = markLabel(part.mark);
		}
	}
}
