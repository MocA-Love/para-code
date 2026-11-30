/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisSleepingChatGuide, paradisSleepingChatView, paradisStructuredQuestionAnswers } from '../../browser/paradisBotSleepingChatEditor.js';

suite('Paradis bot sleeping chat editor', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('読めた会話は読むだけの写し（動いていない・許可も質問も無い）にし、読めなければ写しを出さず「話しかけると起きる」案内で入力欄は止めない', () => {
		const message = { rev: 1, role: 'assistant' as const, kind: 'text' as const, text: '降りません。' };
		assert.deepStrictEqual({
			read: paradisSleepingChatView('sleeping:b', { agent: 'claude', messages: [message], truncated: true }),
			readGuide: paradisSleepingChatGuide({ agent: 'claude', messages: [message], truncated: false }),
			unreadable: paradisSleepingChatView('sleeping:b', { agent: 'codex', messages: [], truncated: false, unreadable: true }),
			unreadableGuide: paradisSleepingChatGuide({ agent: 'codex', messages: [], truncated: false, unreadable: true }),
		}, {
			read: { token: 'sleeping:b', agent: 'claude', epoch: 'sleeping', rev: 1, reset: true, messages: [message], truncated: true, live: null, interaction: null, busy: false },
			readGuide: undefined,
			unreadable: undefined,
			unreadableGuide: { notice: '前の会話を読めません。話しかけると続きから起きます', sendable: true },
		});
	});

	test('構造化した会話の質問の答えは、質問の文 → 選んだ文言（複数は「, 」）・書いた文にする。数が合わない・範囲の外・空の文は送らない', () => {
		const questions = [
			{ text: '進め方は?', options: [{ label: '小さく' }, { label: '大きく' }] },
			{ text: '確かめるもの', options: [{ label: 'テスト' }, { label: '型' }, { label: '見た目' }] },
			{ text: 'ほかに', options: [] },
		];
		assert.deepStrictEqual([
			paradisStructuredQuestionAnswers(questions, [{ kind: 'option', index: 1 }, { kind: 'multi', indices: [0, 2] }, { kind: 'text', optionCount: 0, text: '急ぎで' }]),
			paradisStructuredQuestionAnswers(questions, [{ kind: 'option', index: 0 }]),
			paradisStructuredQuestionAnswers(questions, [{ kind: 'option', index: 5 }, { kind: 'multi', indices: [0] }, { kind: 'text', optionCount: 0, text: 'x' }]),
			paradisStructuredQuestionAnswers(questions, [{ kind: 'option', index: 0 }, { kind: 'multi', indices: [0] }, { kind: 'text', optionCount: 0, text: '  ' }]),
		], [{ '進め方は?': '大きく', '確かめるもの': 'テスト, 見た目', 'ほかに': '急ぎで' }, undefined, undefined, undefined]);
	});
});
