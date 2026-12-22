/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentConfirmAnswer, paradisVoiceAgentLiveButtonOnlyText, paradisVoiceAgentNeedsRestate, paradisVoiceAgentRestate, paradisVoiceAgentToolConfirmation } from '../../common/paradisVoiceAgentConfirm.js';

suite('Paradis voice agent: confirming actions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('asks before acting and delegating, leaves deleting to the dialog, and reads nothing out for reading', () => {
		assert.deepStrictEqual({
			tiers: ['list_terminals', 'create_space', 'launch_agent', 'remove_space', 'unknown_tool'].map(paradisVoiceAgentToolConfirmation),
			needs: [
				paradisVoiceAgentNeedsRestate([{ id: '1', name: 'list_spaces', arguments: {} }]),
				paradisVoiceAgentNeedsRestate([{ id: '1', name: 'list_spaces', arguments: {} }, { id: '2', name: 'launch_agent', arguments: {} }]),
			],
			question: paradisVoiceAgentRestate([
				{ id: '1', name: 'list_spaces', arguments: {} },
				{ id: '2', name: 'create_space', arguments: { name: 'fix-login', agent: 'claude', prompt: 'ログイン画面の不具合を直して' } },
				{ id: '3', name: 'launch_agent', arguments: { agent: 'codex', space: 'api' } },
			]),
		}, {
			tiers: ['none', 'restate', 'restate', 'screen', 'holdKey'],
			needs: [false, true],
			question: 'スペース「fix-login」を作ります。claude を起動して「ログイン画面の不具合を直して」と頼みます。api で codex を起動します。よろしいですか？',
		});
	});

	test('reads a terminal send back in full, with or without Enter, and names the key', () => {
		const long = 'ログイン画面のテストが落ちているので、原因を調べて直してください。直したらテストを全部流して結果を教えてください。';
		assert.deepStrictEqual([
			paradisVoiceAgentToolConfirmation('send_terminal_input'),
			paradisVoiceAgentRestate([{ id: '1', name: 'send_terminal_input', arguments: { terminal: 't_1', text: long, press_enter: true } }]),
			paradisVoiceAgentRestate([{ id: '1', name: 'send_terminal_input', arguments: { terminal: 't_1', text: 'y', press_enter: false } }]),
			paradisVoiceAgentRestate([{ id: '1', name: 'send_terminal_key', arguments: { terminal: 't_1', key: 'ctrl_c' } }]),
		], [
			'restate',
			`ターミナルに「${long}」と入れて Enter を押します。よろしいですか？`,
			'ターミナルに「y」と入れます（Enter は押しません）。よろしいですか？',
			'ターミナルで Control C キーを押します。よろしいですか？',
		]);
	});

	test('hears yes and no, and nothing else', () => {
		assert.deepStrictEqual(['はい', 'はい、お願いします', 'OK', 'うん、やって', 'いいえ', 'やっぱりやめて', 'キャンセル', 'ちょっと待って', 'その前にブラウザを見せて', ''].map(paradisVoiceAgentConfirmAnswer),
			['yes', 'yes', 'yes', 'yes', 'no', 'no', 'no', 'no', undefined, undefined]);
	});

	test('in Gemini Live, text for a terminal and a task for an agent need the window button', () => {
		const call = (name: string, args: object) => paradisVoiceAgentLiveButtonOnlyText({ id: '1', name, arguments: args });
		assert.deepStrictEqual([
			call('send_terminal_input', { text: 'npm test' }),
			call('send_terminal_input', {}),
			call('launch_agent', { agent: 'codex', prompt: '直して' }),
			call('launch_agent', { agent: 'codex' }),
			call('create_space', { prompt: '作って' }),
			call('send_terminal_key', { key: 'enter' }),
		], ['npm test', '', '直して', undefined, '作って', undefined]);
	});
});
