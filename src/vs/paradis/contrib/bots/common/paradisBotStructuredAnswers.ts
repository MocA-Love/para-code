/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話の質問への答えの形（PC の吹き出しの部品とスマホの会話タブで同じ規則にする）。

import type { IParadisAgentChatMessage } from '../../agentChat/common/paradisAgentChat.js';
import type { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';

/**
 * 構造化した会話の質問への答え（吹き出しの部品の形）を、質問の文 → 答えの文にする（AskUserQuestion の `answers`）。選択肢は
 * その文言、複数選択は「, 」でつなぎ、自分で書いた答えはその文。質問と答えの数が合わない・選択肢の番号が範囲の外なら
 * undefined（送らない）。
 */
export function paradisStructuredQuestionAnswers(questions: readonly Pick<IParadisAgentChatMessage, 'text' | 'options'>[], answers: readonly ParadisAgentQuestionAnswer[]): Record<string, string> | undefined {
	if (questions.length === 0 || questions.length !== answers.length) {
		return undefined;
	}
	const result: Record<string, string> = {};
	for (let index = 0; index < questions.length; index++) {
		const question = questions[index];
		const answer = answers[index];
		const labels = question.options?.map(option => option.label) ?? [];
		let value: string | undefined;
		if (answer.kind === 'option') {
			value = labels[answer.index];
		} else if (answer.kind === 'multi') {
			const picked = answer.indices.map(choice => labels[choice]);
			value = picked.length > 0 && picked.every(label => label !== undefined) ? picked.join(', ') : undefined;
		} else {
			value = answer.text.trim().length > 0 ? answer.text : undefined;
		}
		if (value === undefined) {
			return undefined;
		}
		result[question.text] = value;
	}
	return result;
}
