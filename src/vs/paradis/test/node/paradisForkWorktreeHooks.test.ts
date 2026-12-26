/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { promises as fs } from 'fs';
import { join } from '../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { paradisGitMayRunHooks, paradisGitWithoutHooksArgs, paradisParseConfiguredHooks, paradisParseForkBranchMarks } from '../../common/paradisForkWorktreeHooks.js';

suite('Paradis fork worktree hooks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the Git extension uses the same rules as the rest of Para Code', async () => {
		const [ours, extension] = await Promise.all(['src/vs/paradis/common', 'extensions/git/src'].map(folder => fs.readFile(join(process.cwd(), folder, 'paradisForkWorktreeHooks.ts'), 'utf8')));
		assert.strictEqual(extension, ours);
	});

	test('reads the branch marks from a git config file', () => {
		const config = [
			'[core]', '\tbare = false',
			'[branch "main"]', '\tremote = origin',
			'[branch "pr-7-x"]', '\tremote = origin', '\tparadisForkPullRequest = 7',
			'[Branch "with \\"quotes\\""]\r', '\tparadisforkpullrequest = 8\r',
			'[branch "one-line"] paradisForkPullRequest = 9',
			'[other "x"]', '\tparadisForkPullRequest = 10',
		].join('\n');
		assert.deepStrictEqual([...paradisParseForkBranchMarks(config)], [['pr-7-x', '7'], ['with "quotes"', '8'], ['one-line', '9']]);
	});

	test('names hooks from the config only when git can take the name on its command line', () => {
		const names = paradisParseConfiguredHooks('hook.lint.command\0hook.lint.event\0hook.a.b c.event\0hook.x=y.command\0');
		const args = paradisGitWithoutHooksArgs(names);
		assert.deepStrictEqual({ names, tail: args.slice(-4), known: args.includes('hook.reference-transaction.enabled=false') }, {
			names: ['lint', 'a.b c', 'x=y'], tail: ['-c', 'hook.lint.enabled=false', '-c', 'hook.a.b c.enabled=false'], known: true,
		});
	});

	test('treats every git that reads the index as one that may run a program', () => {
		assert.deepStrictEqual(['ls-files', 'check-ignore', 'status', 'worktree', 'rev-parse', 'config'].map(name => paradisGitMayRunHooks(['-c', 'a=b', '--no-optional-locks', name])), [true, true, true, true, false, false]);
	});
});
