/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisBuiltinCallerTier, paradisBuiltinCallerConfirmation, paradisBuiltinCallerTierAllows } from '../../common/paradisBuiltinCaller.js';

suite('paradisBuiltinCaller', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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
