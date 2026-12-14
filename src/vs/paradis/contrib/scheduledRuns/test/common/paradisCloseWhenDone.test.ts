/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisCloseWhenDoneFacts, IParadisCloseWhenDoneState, PARADIS_CLOSE_WHEN_DONE_INITIAL, PARADIS_CLOSE_WHEN_DONE_QUIET_MS, paradisCloseWhenDoneStep } from '../../common/paradisCloseWhenDone.js';

/** 正常に終わって、誰も見ていないタブ。 */
const DONE: IParadisCloseWhenDoneFacts = {
	status: 'review', acknowledged: false, stoppedForUser: false, programState: 'done',
	visible: false, focused: false, remoteViewing: false, draft: false, lastInputAt: undefined,
};

/** 事実の列を時刻つきで流し、それぞれの判断（close か wait の理由）を返す。 */
function play(steps: readonly (readonly [number, Partial<IParadisCloseWhenDoneFacts>])[], initial: IParadisCloseWhenDoneState = PARADIS_CLOSE_WHEN_DONE_INITIAL): string[] {
	let state = initial;
	return steps.map(([at, facts]) => {
		const step = paradisCloseWhenDoneStep(state, { ...DONE, ...facts }, at);
		state = step.state;
		return step.verdict.kind === 'close' ? 'close' : step.verdict.reason;
	});
}

const Q = PARADIS_CLOSE_WHEN_DONE_QUIET_MS;

suite('paradisCloseWhenDone', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('closes only after the quiet time with nothing happening', () => {
		assert.deepStrictEqual(play([[0, {}], [Q - 1, {}], [Q, {}]]), ['quiet', 'quiet', 'close']);
	});

	test('keeps tabs that are working, waiting for a permission or an answer, and starts the wait over afterwards', () => {
		assert.deepStrictEqual(play([
			[0, {}],
			[Q - 10, { status: 'working' }],
			[Q, { status: 'permission' }],
			[Q + 1, { status: 'question' }],
			[Q + 2, {}],
			[2 * Q + 1, {}],
			[2 * Q + 2, {}],
		]), ['quiet', 'working', 'permission', 'question', 'quiet', 'quiet', 'close']);
	});

	test('keeps a tab that stopped because the user refused a permission', () => {
		assert.deepStrictEqual(play([[0, { stoppedForUser: true }], [2 * Q, { stoppedForUser: true }]]), ['stoppedForUser', 'stoppedForUser']);
	});

	test('keeps tabs whose terminal state says error, blocked or still working, and tabs where a normal end is not confirmed', () => {
		assert.deepStrictEqual(play([
			[0, { programState: 'error' }],
			[Q, { programState: 'blocked' }],
			[2 * Q, { programState: 'working' }],
			[3 * Q, { programState: undefined }],
			[4 * Q, { programState: 'clear' }],
		]), ['error', 'blocked', 'working', 'unconfirmed', 'unconfirmed']);
	});

	test('keeps a tab whose turn the hook reported as failed, even when the terminal state says idle (OpenCode writes idle for both)', () => {
		assert.deepStrictEqual(play([[0, { failed: true, programState: 'idle' }], [2 * Q, { failed: true, programState: 'done' }]]), ['error', 'error']);
	});

	test('accepts idle (Codex 0.163, Claude Code after a key) as a normal end', () => {
		assert.deepStrictEqual(play([[0, { programState: 'idle' }], [Q, { programState: 'idle' }]]), ['quiet', 'close']);
	});

	test('does not close before the agent reported anything, nor when the status vanished without an end', () => {
		assert.deepStrictEqual(play([[0, { status: undefined }], [Q, { status: undefined }]]), ['notStarted', 'notStarted']);
		assert.deepStrictEqual(play([[0, { status: 'working' }], [Q, { status: undefined }], [2 * Q, { status: undefined }]]), ['working', 'notStarted', 'notStarted']);
	});

	test('treats a review that was acknowledged or cleared after it was seen as the end', () => {
		assert.deepStrictEqual(play([[0, { status: undefined, acknowledged: true }], [Q, { status: undefined, acknowledged: true }]]), ['quiet', 'close']);
		assert.deepStrictEqual(play([[0, {}], [10, { status: undefined }], [Q, { status: undefined }]]), ['quiet', 'quiet', 'close']);
	});

	test('keeps a tab the user is looking at and counts the quiet time again after they leave', () => {
		assert.deepStrictEqual(play([
			[0, {}],
			[Q, { visible: true }],
			[Q + 1, { focused: true }],
			[Q + 2, { remoteViewing: true }],
			[2 * Q + 1, {}],
			[2 * Q + 2, {}],
		]), ['quiet', 'seen', 'seen', 'seen', 'quiet', 'close']);
	});

	test('counts the quiet time from the last input', () => {
		assert.deepStrictEqual(play([
			[0, {}],
			[Q, { lastInputAt: Q - 5 }],
			[2 * Q - 6, { lastInputAt: Q - 5 }],
			[2 * Q - 5, { lastInputAt: Q - 5 }],
		]), ['quiet', 'quiet', 'quiet', 'close']);
	});

	test('keeps a tab with an unsent draft', () => {
		assert.deepStrictEqual(play([[0, { draft: true }], [3 * Q, { draft: true }]]), ['draft', 'draft']);
	});
});
