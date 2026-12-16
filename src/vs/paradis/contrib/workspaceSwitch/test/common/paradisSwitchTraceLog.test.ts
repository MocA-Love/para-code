/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisParkLogEntry, paradisRevealAllowedLogLine, paradisUnplacedReopenLogLine } from '../../common/paradisSwitchTraceLog.js';

suite('ParadisSwitchTraceLog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const nonceA = '059249e5-8294-486b-8a4f-203d66148e15';
	const nonceB = 'f58a78ce-24f6-4cbf-bb48-9bfbae56a7ec';

	test('writes only nonces, space keys and group ids', () => {
		assert.deepStrictEqual({
			parkedInSource: paradisParkLogEntry(nonceA, 'space-a', 'space-a', false),
			parkedWithOwner: paradisParkLogEntry(nonceA, 'space-b', 'space-a', false),
			parkedOwnerUnknown: paradisParkLogEntry(undefined, 'space-a', 'space-a', true),
			unplaced: paradisUnplacedReopenLogLine('space-b', [nonceA], [{ nonce: nonceB, groupId: 70 }]),
			nothingUnplaced: paradisUnplacedReopenLogLine('space-b', [], []),
			revealUnknown: paradisRevealAllowedLogLine(nonceA, 'space-b', undefined, 'owner-unknown'),
			revealOpen: paradisRevealAllowedLogLine('not-a-nonce', 'space-b', 'space-a', 'already-open'),
		}, {
			parkedInSource: `${nonceA} -> source`,
			parkedWithOwner: `${nonceA} -> space-b`,
			parkedOwnerUnknown: 'no-nonce -> source (owner unknown, fell back to source)',
			unplaced: `[paradisTerminalScope] reopening parked terminal editors of space-b in the active group, without a placement: ${nonceA}; placement group gone: ${nonceB} (group 70)`,
			nothingUnplaced: undefined,
			revealUnknown: `[ParadisWorkspaceSwitch] revealing terminal editor ${nonceA} in space-b: owner unknown (owner-unknown)`,
			revealOpen: '[ParadisWorkspaceSwitch] revealing terminal editor other-nonce in space-b: owner space-a (already-open)',
		});
	});
});
