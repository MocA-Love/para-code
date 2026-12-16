/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisLogSpaceKey, paradisParkLogEntry, paradisRevealAllowedLogLine, paradisUnplacedReopenLogLine } from '../../common/paradisSwitchTraceLog.js';

suite('ParadisSwitchTraceLog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const nonceA = '059249e5-8294-486b-8a4f-203d66148e15';
	const nonceB = 'f58a78ce-24f6-4cbf-bb48-9bfbae56a7ec';
	const keyA = '2fd61415-0da5-474f-8a0a-cc72b4c7bf73';
	const keyB = '9e81c424-0000-4000-8000-000000000000';

	test('writes only nonces, space keys and group ids', () => {
		assert.deepStrictEqual({
			parkedInSource: paradisParkLogEntry(nonceA, keyA, keyA, false),
			parkedWithOwner: paradisParkLogEntry(nonceA, keyB, keyA, false),
			parkedOwnerUnknown: paradisParkLogEntry(undefined, keyA, keyA, true),
			unplaced: paradisUnplacedReopenLogLine(keyB, [nonceA], [{ nonce: nonceB, groupId: 70 }]),
			nothingUnplaced: paradisUnplacedReopenLogLine(keyB, [], []),
			revealUnknown: paradisRevealAllowedLogLine(nonceA, keyB, undefined, 'owner-unknown'),
			revealOpen: paradisRevealAllowedLogLine('not-a-nonce', keyB, keyA, 'already-open'),
			repositoryKey: paradisLogSpaceKey('9090cade-7685-4ed3-8db2-1c1583d78652'),
			worktreeKeyHidesPath: paradisLogSpaceKey('worktree:file:///Users/example/repo/.worktrees/feature').includes('example'),
			worktreeKeyShape: /^worktree#[0-9a-f]{12}$/.test(paradisLogSpaceKey('worktree:file:///Users/example/repo/.worktrees/feature')),
			noKey: paradisLogSpaceKey(undefined),
		}, {
			parkedInSource: `${nonceA} -> source`,
			parkedWithOwner: `${nonceA} -> ${keyB}`,
			parkedOwnerUnknown: 'no-nonce -> source (owner unknown, fell back to source)',
			unplaced: `[paradisTerminalScope] reopening parked terminal editors of ${keyB} in the active group, without a placement: ${nonceA}; placement group gone: ${nonceB} (group 70)`,
			nothingUnplaced: undefined,
			revealUnknown: `[ParadisWorkspaceSwitch] revealing terminal editor ${nonceA} in ${keyB}: owner unknown (owner-unknown)`,
			revealOpen: `[ParadisWorkspaceSwitch] revealing terminal editor other-nonce in ${keyB}: owner ${keyA} (already-open)`,
			repositoryKey: '9090cade-7685-4ed3-8db2-1c1583d78652',
			worktreeKeyHidesPath: false,
			worktreeKeyShape: true,
			noKey: 'none',
		});
	});
});
