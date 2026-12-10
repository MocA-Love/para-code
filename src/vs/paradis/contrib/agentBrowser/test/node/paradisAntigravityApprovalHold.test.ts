/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAntigravityApprovalHold } from '../../node/paradisAntigravityApprovalHold.js';

suite('Para Browser Antigravity CLI approval hold', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { present?: boolean; gate?: boolean } = {}) {
		let now = 1_000;
		let seq = 0;
		const hold = new ParadisAntigravityApprovalHold({ now: () => now, newId: () => (++seq).toString(16).padStart(32, '0'), manualSweep: true });
		const state = { present: options.present ?? true, gate: options.gate ?? true, waitMs: 120_000 };
		const unanswered: string[] = [];
		hold.setPresence(() => state.present);
		hold.setGate(() => state.gate);
		hold.setWaitLimit(() => state.waitMs);
		hold.setOnUnanswered((token, toolUseId) => unanswered.push(`${token}:${toolUseId}`));
		return { hold, state, unanswered, advance: (ms: number) => { now += ms; hold.sweep(); } };
	}
	const request = (toolUseId: string, toolName = 'run_command') => ({ sessionId: 'c1', toolUseId, toolName });

	test('waits only while the mobile app watches the main conversation, for tools that may ask', () => {
		const watched = setup();
		const away = setup({ present: false });
		const notGated = setup({ gate: false });
		const id = watched.hold.register('pane', request('call_1'));
		assert.deepStrictEqual({
			id,
			again: watched.hold.register('pane', request('call_1')),
			readOnlyTool: watched.hold.register('pane', request('call_2', 'read_file')),
			badId: watched.hold.register('pane', { sessionId: 'c1', toolUseId: 'call 3', toolName: 'run_command' }),
			noSession: watched.hold.register('pane', { sessionId: undefined, toolUseId: 'call_4', toolName: 'run_command' }),
			away: away.hold.register('pane', request('call_1')),
			canHold: [watched.hold.canHold('pane', request('call_5')), away.hold.canHold('pane', request('call_1')), notGated.hold.canHold('pane', request('call_1'))],
			notGated: notGated.hold.register('pane', request('call_1')),
			waiting: [watched.hold.isWaiting('pane', 'call_1'), watched.hold.isWaiting('other', 'call_1')],
		}, {
			id: '00000000000000000000000000000001',
			again: undefined,
			readOnlyTool: undefined,
			badId: undefined,
			noSession: undefined,
			away: undefined,
			canHold: [true, false, false],
			notGated: undefined,
			waiting: [true, false],
		});
		watched.hold.dispose();
		away.hold.dispose();
		notGated.hold.dispose();
	});

	test('returns the card answer to the waiting script, also when the answer comes first', async () => {
		const { hold } = setup();
		const first = hold.register('pane', request('call_1'))!;
		const second = hold.register('pane', request('call_2'))!;
		const waiting = hold.wait('pane', first);
		const answers = [hold.answer('pane', 'call_1', 'allow'), hold.answer('other', 'call_2', 'deny'), hold.answer('pane', 'call_2', 'deny'), hold.answer('pane', 'call_2', 'allow')];
		assert.deepStrictEqual({
			answers,
			first: await waiting,
			second: await hold.wait('pane', second),
			wrongPane: await hold.wait('other', first),
			afterwards: [hold.isWaiting('pane', 'call_1'), hold.isWaiting('pane', 'call_2')],
		}, {
			answers: [true, false, true, false],
			first: 'allow',
			second: 'deny',
			wrongPane: undefined,
			afterwards: [false, false],
		});
		hold.dispose();
	});

	test('releases a wait without a decision so agy shows its own prompt, and leaves the card pressable', async () => {
		const { hold, unanswered } = setup();
		const id = hold.register('pane', request('call_1'))!;
		const waiting = hold.wait('pane', id);
		assert.deepStrictEqual({
			released: [hold.release('other', 'call_1'), hold.release('pane', 'call_1'), hold.release('pane', 'call_1')],
			outcome: await waiting,
			waiting: hold.isWaiting('pane', 'call_1'),
			unanswered,
		}, { released: [false, true, false], outcome: undefined, waiting: false, unanswered: [] });
		hold.dispose();
	});

	test('gives up without an answer at the limit, when the mobile app leaves or stops watching the pane, when no wait comes, or when the script hangs up', async () => {
		const limit = setup();
		const atLimit = limit.hold.wait('pane', limit.hold.register('pane', request('call_1'))!);
		limit.advance(120_000);

		const leaving = setup();
		const left = leaving.hold.wait('pane', leaving.hold.register('pane', request('call_1'))!);
		leaving.state.present = false;
		leaving.advance(10_000);
		const stillWaiting = leaving.hold.isWaiting('pane', 'call_1');
		leaving.advance(30_000);

		// 裏に回った・ペインから離れた（gate が外れた）。一時的なら待ち続ける
		const unwatched = setup();
		const unwatchedWait = unwatched.hold.wait('pane', unwatched.hold.register('pane', request('call_1'))!);
		unwatched.state.gate = false;
		unwatched.advance(10_000);
		unwatched.state.gate = true;
		unwatched.advance(25_000);
		const backAgain = unwatched.hold.isWaiting('pane', 'call_1');
		unwatched.state.gate = false;
		unwatched.advance(5_000);
		unwatched.advance(30_000);

		const orphan = setup();
		const orphanId = orphan.hold.register('pane', request('call_1'))!;
		orphan.advance(20_000);

		const hangUp = setup();
		const controller = new AbortController();
		const hungUp = hangUp.hold.wait('pane', hangUp.hold.register('pane', request('call_1'))!, controller.signal);
		controller.abort();

		assert.deepStrictEqual({
			atLimit: await atLimit,
			stillWaiting,
			left: await left,
			unwatched: [backAgain, await unwatchedWait],
			orphan: [await orphan.hold.wait('pane', orphanId), orphan.hold.answer('pane', 'call_1', 'allow')],
			hungUp: [await hungUp, hangUp.hold.answer('pane', 'call_1', 'allow')],
			// どれもカードを「時間切れ」にする知らせが 1 回ずつ
			unanswered: [limit, leaving, unwatched, orphan, hangUp].map(({ unanswered }) => unanswered),
		}, {
			atLimit: undefined,
			stillWaiting: true,
			left: undefined,
			unwatched: [true, undefined],
			orphan: [undefined, false],
			hungUp: [undefined, false],
			unanswered: [['pane:call_1'], ['pane:call_1'], ['pane:call_1'], ['pane:call_1'], ['pane:call_1']],
		});
		for (const { hold } of [limit, leaving, unwatched, orphan, hangUp]) {
			hold.dispose();
		}
	});

	test('follows the wait setting and the hook timeout the script reports, and does not hold when the setting is 0', async () => {
		const { hold, state, unanswered, advance } = setup();
		const shortHook = hold.wait('pane', hold.register('pane', { ...request('call_1'), hookTimeoutSeconds: 90 })!);
		advance(59_000);
		const beforeLimit = hold.isWaiting('pane', 'call_1');
		advance(1_000);
		state.waitMs = 0;
		const off = [hold.canHold('pane', request('call_2')), hold.register('pane', request('call_2'))];
		state.waitMs = 120_000;
		const answered = hold.wait('pane', hold.register('pane', request('call_3'))!);
		hold.answer('pane', 'call_3', 'deny');
		assert.deepStrictEqual({ beforeLimit, shortHook: await shortHook, off, answered: await answered, unanswered }, {
			beforeLimit: true,
			shortHook: undefined,
			off: [false, undefined],
			answered: 'deny',
			// 答えた待ちでは知らせない
			unanswered: ['pane:call_1'],
		});
		hold.dispose();
	});
});
