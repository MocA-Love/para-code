/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentMaskSecrets, paradisVoiceAgentOfferedTools, paradisVoiceAgentToolResultText } from '../../common/paradisVoiceAgentTools.js';

suite('Paradis voice agent: tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const declaration = (name: string) => ({ name, description: '', inputSchema: {} });

	test('offers the read, act, delegate and delete tools, and the screen only when screen text may be sent', () => {
		const offered = ['list_spaces', 'list_terminals', 'read_terminal', 'create_space', 'remove_space', 'launch_agent'].map(declaration);
		assert.deepStrictEqual([
			paradisVoiceAgentOfferedTools([...offered, declaration('computer_click'), declaration('unknown_tool')], true).map(tool => tool.name),
			paradisVoiceAgentOfferedTools(offered, false).map(tool => tool.name),
		], [['list_spaces', 'list_terminals', 'read_terminal', 'create_space', 'remove_space', 'launch_agent'], ['list_spaces', 'list_terminals', 'create_space', 'remove_space', 'launch_agent']]);
	});

	test('masks home paths and tokens, keeps IDs in lists, and keeps the end of long screens', () => {
		const id = 'a'.repeat(40);
		const long = `${'x'.repeat(7000)}END`;
		assert.deepStrictEqual({
			list: paradisVoiceAgentMaskSecrets(`/Users/someone/repo C:\\Users\\someone\\repo sk-abcdefghijklmnopqrst ${id}`, false),
			screen: paradisVoiceAgentMaskSecrets(`key ${id}`, true),
			unmasked: paradisVoiceAgentToolResultText('list_spaces', '/Users/someone/repo', false),
			cut: paradisVoiceAgentToolResultText('read_terminal', long, false).slice(0, 30),
			endKept: paradisVoiceAgentToolResultText('read_terminal', long, false).endsWith('END'),
		}, {
			list: `~/repo ~\\repo [secret] ${id}`,
			screen: 'key [secret]',
			unmasked: '/Users/someone/repo',
			cut: '[... 1003 characters cut ...]\n',
			endKept: true,
		});
	});
});
