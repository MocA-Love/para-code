/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_BUILTIN_CALLERS, ParadisBuiltinCallerTier, paradisBuiltinCallerConfirmation, paradisBuiltinCallerTierAllows } from '../../common/paradisBuiltinCaller.js';
import { PARADIS_AGENT_IDE_BUILTIN_ID_PREFIX, PARADIS_AGENT_IDE_BUILTIN_IDS, paradisAgentIdeBuiltinCommandRefusal } from '../../../agentIde/common/paradisAgentIde.js';

suite('paradisBuiltinCaller', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the window accepts exactly the built-in callers the shared process knows', () => {
		assert.deepStrictEqual([...PARADIS_AGENT_IDE_BUILTIN_IDS].sort(), [...PARADIS_BUILTIN_CALLERS.keys()].map(id => `${PARADIS_AGENT_IDE_BUILTIN_ID_PREFIX}${id}`).sort());
	});

	test('a shell command is refused unless it can be shown as it runs: control, invisible formatting and separator characters, or more than 80 characters', () => {
		const refused = (text: string) => paradisAgentIdeBuiltinCommandRefusal(text) !== undefined;
		assert.deepStrictEqual([
			refused('ls -la'),
			refused('ls\trm'),
			refused('echo \u202eexe.txt'),
			refused('rm\u200b -rf build'),
			refused('ls\u2060'),
			refused('ls\u2028rm'),
			refused(`ls${' '.repeat(90)}; rm -rf ~`),
			refused(`  ${'a'.repeat(80)}  `),
		], [false, true, true, true, true, true, true, false]);
	});

	test('the confirmation follows the tier and the human mark, and Touch ID is added to human only with the elevate setting', () => {
		const tiers: ParadisBuiltinCallerTier[] = ['read', 'act', 'delegate', 'human', 'delete'];
		const table = Object.fromEntries(tiers.map(tier => [tier, [
			paradisBuiltinCallerConfirmation(tier, false, false),
			paradisBuiltinCallerConfirmation(tier, true, false),
			paradisBuiltinCallerConfirmation(tier, true, true),
		]]));
		assert.deepStrictEqual({
			table,
			allows: [paradisBuiltinCallerTierAllows('human', 'delete'), paradisBuiltinCallerTierAllows('delegate', 'human'), paradisBuiltinCallerTierAllows('act', 'read')],
		}, {
			table: {
				read: ['none', 'none', 'none'],
				act: ['none', 'none', 'none'],
				delegate: ['touchId', 'none', 'none'],
				human: ['refuse', 'none', 'touchId'],
				delete: ['screen', 'screen', 'screen'],
			},
			allows: [true, false, true],
		});
	});
});
