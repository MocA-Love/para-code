/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisClaudeCommandPromptShows } from '../../common/paradisClaudeCommandPrompt.js';

suite('ParadisClaudeCommandPrompt', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a Claude Code command approval matches only a prompt that shows that command and its description', () => {
		const RULE = '\u2500'.repeat(60);
		const DASHES = '\u254c'.repeat(60);
		const options = [' Do you want to proceed?', ' \u276f 1. Yes', '   2. No', '', ' tab to amend \u00b7 esc to cancel'];
		// Claude Code 2.1.354 の形（説明 → 点線 → コマンド → 点線）と、それより前の形（コマンド → 説明）
		const current = (command: string, description?: string, warning?: string, title = 'Bash command') => ['\u23fa Running', RULE, ` ${title}`, ...(description !== undefined ? [` ${description}`] : []), '', DASHES, ...command.split('\n').map(line => ` ${line}`), DASHES, ...(warning !== undefined ? [` ${warning}`] : ['']), ...options].join('\n');
		const older = (command: string, description?: string) => [RULE, ' Bash command', '', ...command.split('\n').map(line => `   ${line}`), ...(description !== undefined ? [`   ${description}`] : []), '', ...options].join('\n');
		const shows = (card: { readonly command: string; readonly description?: string }, screen: string) => paradisClaudeCommandPromptShows(screen, card.command, card.description);
		const test = { command: 'cd /work/repo && npm test', description: 'Run the tests' };
		const short = { command: 'npm test', description: 'Run the tests' };
		const wrapped = { command: 'npm run build -- --target desktop --minify --out dist/desktop', description: 'Build the desktop app' };
		const lines = Array.from({ length: 30 }, (_, index) => `echo step-${index}`);
		const long = { command: lines.join('\n'), description: 'Print the steps' };
		const otherHead = ['echo other', ...lines.slice(1)].join('\n');
		// 枠の上端が画面の外へ出ている（端末の高さより長いコマンド）
		const scrolled = (screen: string, rows: number) => screen.split('\n').slice(-rows).join('\n');
		assert.deepStrictEqual({
			other: [
				shows(test, current('cd /work/repo && npm publish', 'Publish the package')),
				shows(test, older('cd /work/repo && npm publish', 'Publish the package')),
				shows(short, current('npm test\nnpm publish', 'Run the tests')),
				shows(short, older('npm test && npm publish', 'Run the tests')),
				shows({ command: 'npm test' }, older('npm test\n\nnpm publish')),
				shows(short, current('npm publish', 'Run the tests')),
				shows(short, older('npm publish', 'Run the tests')),
				shows(short, current('npm test', 'Publish the package')),
				shows({ command: 'git branch -d old' }, current('git branch -D old')),
				// 枠の中に別の枠の形が書かれていても、外側の枠の全体で照らす
				shows(short, current(`npm publish\n${RULE}\n Bash command\n Run the tests\n${DASHES}\n npm test`, 'Publish the package')),
				shows(long, current([...lines.slice(0, -1), 'echo other'].join('\n'), 'Print the steps')),
				shows(long, scrolled(older([...lines.slice(0, -1), 'echo other'].join('\n'), 'Print the steps'), 24)),
				shows(long, scrolled(older(long.command, 'Print other things'), 24)),
				// 枠の上端が画面の外にあれば、先頭を照らせないので同じコマンドでも打たない
				shows(long, scrolled(current(long.command, long.description), 24)),
				shows(long, scrolled(older(long.command, long.description), 24)),
				shows({ command: long.command }, scrolled(current(long.command), 24)),
				shows({ command: long.command }, scrolled(current(otherHead), 24)),
				shows({ command: long.command }, scrolled(older(otherHead), 24)),
				shows(long, scrolled(older(otherHead, long.description), 24)),
				// 古い形（点線なし）の枠で、コマンドの中に点線と同じ行がある
				shows({ command: 'npm test' }, older(`npm publish\n${DASHES}\nnpm test\n${DASHES}`)),
			],
			own: [
				shows(test, current(test.command, test.description)),
				shows(test, older(test.command, test.description)),
				shows({ command: 'npm test' }, current('npm test')),
				shows({ command: 'npm test' }, older('npm test')),
				shows(short, current('npm test', 'Run the tests', 'This command requires approval', 'Bash command \u00b7 from the general-purpose agent')),
				shows(wrapped, current('npm run build -- --target desktop\n--minify --out dist/desktop', 'Build the\n desktop app')),
				shows(wrapped, older('npm run build -- --target desktop\n--minify --out dist/desktop', 'Build the\n   desktop app')),
				shows(long, current(long.command, long.description)),
				shows(long, older(long.command, long.description)),
			],
		}, {
			other: Array.from({ length: 20 }, () => false),
			own: Array.from({ length: 9 }, () => true),
		});
	});
});
