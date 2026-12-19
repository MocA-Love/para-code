/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisIsInteractiveOpenCodeCommand } from '../../browser/paradisAgentIdeTerminalInput.js';

suite('paradisAgentIdeTerminalInput', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('recognizes the OpenCode TUI, not its subcommands, help or version', () => {
		assert.deepStrictEqual([
			'opencode', 'opencode --prompt \'fix the test\'', '/opt/homebrew/bin/opencode ./repo', 'X=1 opencode -s abc', 'opencode --prompt models',
			'opencode models', 'opencode run "x"', 'opencode --help', 'opencode -v', 'opencodex', 'claude',
		].map(paradisIsInteractiveOpenCodeCommand), [true, true, true, true, true, false, false, false, false, false, false]);
	});
});
