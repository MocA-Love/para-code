/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentConfirmAnswer, paradisVoiceAgentNeedsRestate, paradisVoiceAgentRestate, paradisVoiceAgentToolConfirmation } from '../../common/paradisVoiceAgentConfirm.js';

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

	test('hears yes and no, and nothing else', () => {
		assert.deepStrictEqual(['はい', 'はい、お願いします', 'OK', 'うん、やって', 'いいえ', 'やっぱりやめて', 'キャンセル', 'ちょっと待って', 'その前にブラウザを見せて', ''].map(paradisVoiceAgentConfirmAnswer),
			['yes', 'yes', 'yes', 'yes', 'no', 'no', 'no', 'no', undefined, undefined]);
	});
});
