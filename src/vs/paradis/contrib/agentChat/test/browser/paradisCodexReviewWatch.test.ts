/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisCodexReviewWatch } from '../../browser/paradisCodexReviewWatch.js';
import { paradisScreenShowsAgentWorking, paradisScreenShowsCodexReview } from '../../browser/paradisApprovalScreenSettle.js';

// 0.180.0 の画面（代役の接続先で動かして写した。2026-12-27）
const frame = (...status: string[]) => ['  >_ OpenAI Codex (v0.180.0)', '     ~/work', '', '› please run it', '', ...status, '', '› Ask Codex to do anything', '', '  GPT-6.3 Astra default · ~/work', '  ← for agents · ? for shortcuts', ''].join('\n');
const REVIEW = frame('    ▸ Running sleep 9', '', '◦ Reviewing approval request (1s • esc to interrupt)', '  └ /bin/zsh -lc \'sleep 9\'');
const REVIEW_TWO = frame('• Reviewing 2 approval requests (0s • esc to interrupt)', '  └ • rm -rf \'/tmp/guardian target 1\'', '    • rm -rf \'/tmp/guardian target 2\'');
const WORKING = frame('    ▸ Running sleep 9', '', '◦ Working (5s • esc to interrupt)');
const IDLE = frame('✗ Request denied for codex to run touch /tmp/a');
const PROMPT = ['  Would you like to run the following command?', '', '  Reason: Create a marker?', '', '  $ touch /tmp/a', '', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel', ''].join('\n');

suite('ParadisCodexReviewWatch', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function run(screens: readonly (string | undefined)[], phase: 'held' | 'overdue' | 'released' = 'held'): string[] {
		let now = 0;
		const watch = new ParadisCodexReviewWatch(() => now);
		const log: string[] = [];
		for (const screen of screens) {
			now += 1_000;
			log.push(...watch.update([{ token: 'pane', since: 0, phase, screen }]).map(({ verdict }) => `${verdict} at ${now}`));
		}
		return log;
	}

	test('tells the review from plain work', () => {
		assert.deepStrictEqual([REVIEW, REVIEW_TWO, WORKING, IDLE, PROMPT, frame('• I am reviewing approval requests (3 files)')].map(screen => [paradisScreenShowsCodexReview(screen), paradisScreenShowsAgentWorking(screen)]),
			[[true, true], [true, true], [false, true], [false, false], [false, false], [false, false]]);
	});

	test('lets go only after the review ended, and reports a prompt at once', () => {
		assert.deepStrictEqual({
			allowed: run([WORKING, REVIEW, REVIEW, REVIEW, WORKING]),
			longReview: run([REVIEW, REVIEW, REVIEW, REVIEW, REVIEW, REVIEW, REVIEW, REVIEW]),
			endedLate: run([REVIEW, WORKING], 'overdue'),
			reviewNotSeen: run([WORKING, WORKING, WORKING, WORKING]),
			prompt: run([WORKING, PROMPT]),
			handedToUser: run([REVIEW, PROMPT]),
			lateAfterLettingGo: run([WORKING, WORKING, WORKING, WORKING, PROMPT], 'released'),
			unreadable: run([undefined, undefined, undefined, undefined, undefined]),
			interrupted: run([WORKING, WORKING, WORKING, undefined, WORKING, IDLE]),
		}, {
			allowed: ['settled at 5000'],
			longReview: [],
			endedLate: ['settled at 2000'],
			reviewNotSeen: ['settled at 4000'],
			prompt: ['prompt at 2000'],
			handedToUser: ['prompt at 2000'],
			lateAfterLettingGo: ['prompt at 5000'],
			unreadable: [],
			interrupted: [],
		});
	});
});
