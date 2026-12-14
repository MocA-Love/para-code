/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments and agy screens)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisAntigravityApprovalPiece, paradisAntigravityPermissionPromptShows, paradisAntigravityQuestionKeyPlan, paradisAntigravityQuestionScreenShows, paradisReadAntigravityQuestionScreens } from '../../common/paradisAntigravityAnswerKeys.js';

/** agy 1.5.28 の画面の下端（HOME を分けた PTY で写したもの）。 */
const PERMISSION_SCREEN = 'Requesting permission for:\n   touch /tmp/agy-impl/marks/p1\nRun this command?\n> 1. Yes, run command\n  2. Yes, and always allow in this conversation for commands that start with \'touch\'\n  3. Yes, and always allow for commands that start with \'touch\' (Persist to settings.json)\n  4. No, cancel\n  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command\nesc to cancel                                                                                                           Gemini 3.1 Pro · low';
const QUESTION_SCREEN = '● Ran (touch /tmp/agy-impl/marks/p7b) (ctrl+o to expand)\n  Finished p7.\n────────────────────────────────────────────────────────────\n> q q1\n? Pick a color\nQuestion\n────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\nQuestion 1/1: Pick a color\n> 1. Red\n  2. Green\n  3. Blue\n  4. Write-in...\n  ↑/↓ Navigate · enter Select · esc Skip\nesc to cancel                                                                                                           Gemini 3.1 Pro · low';

suite('Para Mobile Antigravity CLI answer keys', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('sees the permission prompt of that command, and not a question screen or a screen without the prompt', () => {
		assert.deepStrictEqual([
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN),
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, 'touch/tmp/agy'),
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, 'rm-rf/'),
			paradisAntigravityPermissionPromptShows(QUESTION_SCREEN),
			paradisAntigravityPermissionPromptShows('> perm p1\n  Finished p1.\n? for shortcuts'),
		], [true, true, false, false, false]);
	});

	test('takes the piece to look for from the command or the last name of the path, and nothing from a short or missing target', () => {
		const long = 'touch /tmp/agy-impl/marks/p1 && echo done and more words';
		assert.deepStrictEqual({
			command: paradisAntigravityApprovalPiece({ command: 'touch /tmp/agy-impl/marks/p1' }),
			long: paradisAntigravityApprovalPiece({ command: long }),
			path: paradisAntigravityApprovalPiece({ path: '/tmp/agy-impl/notes/report.md' }),
			windowsPath: paradisAntigravityApprovalPiece({ path: 'C:\\work\\report.md' }),
			short: paradisAntigravityApprovalPiece({ command: 'ls' }),
			none: [paradisAntigravityApprovalPiece({}), paradisAntigravityApprovalPiece(undefined)],
		}, {
			command: 'touch/tmp/agy-impl/marks/p1',
			long: 'touch/tmp/agy-impl/marks/p1&\nandmorewords',
			path: 'report.md',
			windowsPath: 'report.md',
			short: undefined,
			none: [undefined, undefined],
		});
	});

	test('looks for the piece only just above the Yes line, so a command with the same start or text left above the prompt does not match', () => {
		const piece = (command: string) => paradisAntigravityApprovalPiece({ command })!;
		const echoedAbove = ['● Ran (touch /tmp/agy-impl/marks/p2)', ...Array.from({ length: 16 }, (_, index) => `  output line ${index}`), PERMISSION_SCREEN].join('\n');
		assert.deepStrictEqual([
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, piece('touch /tmp/agy-impl/marks/p1')),
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, piece('touch /tmp/agy-impl/marks/p2')),
			paradisAntigravityPermissionPromptShows(echoedAbove, piece('touch /tmp/agy-impl/marks/p2')),
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, 'touch/tmp/agy-impl\nmarks/p1'),
			paradisAntigravityPermissionPromptShows(PERMISSION_SCREEN, 'touch/tmp/agy-impl\nmarks/p9'),
		], [true, false, false, true, false]);
	});

	test('sees the question that is in front by its number and the start of its text', () => {
		assert.deepStrictEqual([
			paradisAntigravityQuestionScreenShows(QUESTION_SCREEN, { index: 1, count: 1, textHead: 'Pick a color' }),
			paradisAntigravityQuestionScreenShows(QUESTION_SCREEN, { index: 1, count: 2, textHead: 'Pick a color' }),
			paradisAntigravityQuestionScreenShows(QUESTION_SCREEN, { index: 1, count: 1, textHead: 'Pick a size' }),
			paradisAntigravityQuestionScreenShows(PERMISSION_SCREEN, { index: 1, count: 1, textHead: 'Run' }),
		], [true, false, false, false]);
	});

	test('types a digit for a single choice and toggles plus Enter for a multi choice, and refuses write-ins and wide lists', () => {
		const color = { text: 'Pick a color', optionCount: 3, multiSelect: false };
		const toppings = { text: 'Pick toppings', optionCount: 3, multiSelect: true };
		assert.deepStrictEqual({
			two: paradisAntigravityQuestionKeyPlan([toppings, color], [{ kind: 'multi', indices: [0, 2] }, { kind: 'option', index: 1 }]),
			writeIn: paradisAntigravityQuestionKeyPlan([color], [{ kind: 'text' }]),
			outOfRange: paradisAntigravityQuestionKeyPlan([color], [{ kind: 'option', index: 3 }]),
			emptyMulti: paradisAntigravityQuestionKeyPlan([toppings], [{ kind: 'multi', indices: [] }]),
			wide: paradisAntigravityQuestionKeyPlan([{ text: 'Many', optionCount: 9, multiSelect: false }], [{ kind: 'option', index: 0 }]),
			countMismatch: paradisAntigravityQuestionKeyPlan([color, color], [{ kind: 'option', index: 0 }]),
		}, {
			two: {
				parts: ['1', '3', '\r', '2'],
				screens: [
					{ index: 1, count: 2, textHead: 'Pick toppings' }, { index: 1, count: 2, textHead: 'Pick toppings' }, { index: 1, count: 2, textHead: 'Pick toppings' },
					{ index: 2, count: 2, textHead: 'Pick a color' },
				],
			},
			writeIn: undefined, outOfRange: undefined, emptyMulti: undefined, wide: undefined, countMismatch: undefined,
		});
	});

	test('reads the marks passed to the window only in the right shape and count', () => {
		const screen = { index: 1, count: 1, textHead: 'Pick a color' };
		assert.deepStrictEqual([
			paradisReadAntigravityQuestionScreens([screen], 1),
			paradisReadAntigravityQuestionScreens([screen], 2),
			paradisReadAntigravityQuestionScreens([{ ...screen, index: 2 }], 1),
			paradisReadAntigravityQuestionScreens('x', 1),
		], [[screen], undefined, undefined, undefined]);
	});
});
