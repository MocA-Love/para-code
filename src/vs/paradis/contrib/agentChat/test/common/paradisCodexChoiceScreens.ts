/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { IParadisAgentChatMessage } from '../../common/paradisAgentChat.js';

// codex-cli 0.174.0 の実画面の下端（HOME と CODEX_HOME を分け、代役の Responses API で 2026-12-14 に写したもの）。

/** 質問が 1 つの `request_user_input`。 */
export const CODEX_174_QUESTION_SCREEN = [
	'  Question 1/1 (1 unanswered)',
	'  Which environment should I deploy to?',
	'',
	'  \u203a 1. Development (Recommended)  dev',
	'    2. Staging                    stage',
	'    3. Production                 prod',
	'    4. None of the above          Optionally, add details in notes (tab)',
	'',
	'  tab to add notes | enter to submit answer | esc to interrupt',
].join('\n');

/** 質問が 2 つの `request_user_input` の 1 問目。 */
export const CODEX_174_TWO_QUESTIONS_FIRST_SCREEN = [
	'  Question 1/2 (2 unanswered)',
	'  Pick a color for the badge',
	'',
	'  \u203a 1. Red                warm',
	'    2. Blue               cool',
	'    3. None of the above  Optionally, add details in notes (tab)',
	'',
	'  tab to add notes | enter to submit answer | \u2190/\u2192 to navigate questions | esc to interrupt',
].join('\n');

/** 同じ質問の 2 問目（1 問目で数字を打った後）。 */
export const CODEX_174_TWO_QUESTIONS_SECOND_SCREEN = [
	'  Question 2/2 (1 unanswered)',
	'  Pick a size for the badge',
	'',
	'  \u203a 1. Small              s',
	'    2. Medium             m',
	'    3. Large              l',
	'    4. None of the above  Optionally, add details in notes (tab)',
	'',
	'  tab to add notes | enter to submit all | \u2190/\u2192 to navigate questions | esc to interrupt',
].join('\n');

/** Plan モードの後の「Implement this plan?」。 */
export const CODEX_174_PLAN_MENU_SCREEN = [
	'  Implement this plan?',
	'',
	'',
	'\u203a 1. Yes, implement this plan          Switch to Default and start coding',
	'  2. Yes, clear context and implement  Fresh thread with this plan',
	'  3. No, stay in Plan mode             Continue planning with the model',
	'',
	'  enter select \u00b7 esc back',
].join('\n');

export const CODEX_ONE_QUESTION_ARGUMENTS = JSON.stringify({ questions: [{ id: 'env', header: 'Env', question: 'Which environment should I deploy to?', options: [{ label: 'Development (Recommended)', description: 'dev' }, { label: 'Staging', description: 'stage' }, { label: 'Production', description: 'prod' }] }] });
export const CODEX_TWO_QUESTIONS_ARGUMENTS = JSON.stringify({
	questions: [
		{ id: 'color', header: 'Color', question: 'Pick a color for the badge', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] },
		{ id: 'size', header: 'Size', question: 'Pick a size for the badge', options: [{ label: 'Small', description: 's' }, { label: 'Medium', description: 'm' }, { label: 'Large', description: 'l' }] },
	]
});

export function codexQuestionCall(text: string, callId = 'call_1', truncated = false): IParadisAgentChatMessage {
	return { rev: 0, role: 'assistant', kind: 'tool_use', tool: 'request_user_input', text, toolUseId: callId, ...(truncated ? { truncated: true } : {}) };
}
