/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisCoalescedRuns } from '../../node/paradisCoalescedRuns.js';

function unexpected(error: unknown): void {
	assert.fail(String(error));
}

suite('ParadisCoalescedRuns', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('waits for a quiet moment, but not longer than the limit while requests keep coming', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = Date.now();
		const runs: number[] = [];
		const coalesced = store.add(new ParadisCoalescedRuns(async () => { runs.push(Date.now() - started); }, unexpected, 1_000));
		coalesced.schedule('a', 350);
		await timeout(1_000);
		for (let index = 0; index < 15; index++) {
			coalesced.schedule('a', 350);
			await timeout(100);
		}
		await timeout(1_000);
		// 1 回目は静かになって 350ms。続けて頼まれた分は 1 秒で 1 回、最後に頼まれた後にもう 1 回
		assert.deepStrictEqual(runs, [350, 2_000, 2_750]);
	}));

	test('runs one at a time per key and once more after the run for everything asked meanwhile', async () => {
		const gates: DeferredPromise<void>[] = [];
		const log: string[] = [];
		const coalesced = store.add(new ParadisCoalescedRuns(async key => {
			log.push(`start ${key}`);
			const gate = new DeferredPromise<void>();
			gates.push(gate);
			await gate.p;
			log.push(`end ${key}`);
		}, unexpected, 1_000));
		const first = coalesced.run('a');
		const second = coalesced.run('a');
		const third = coalesced.run('a');
		const other = coalesced.run('b');
		gates[0].error(new Error('failed'));
		await assert.rejects(first);
		await timeout(0);
		gates[1].complete();
		gates[2].complete();
		await Promise.all([second, third, other]);
		assert.deepStrictEqual(log, ['start a', 'start b', 'start a', 'end b', 'end a']);
	});

	test('stays one at a time when a request arrives just as the previous run ends', async () => {
		let active = 0;
		let most = 0;
		let runs = 0;
		const coalesced = store.add(new ParadisCoalescedRuns(async () => {
			runs++;
			most = Math.max(most, ++active);
			await timeout(1);
			active--;
		}, unexpected, 1_000));
		const first = coalesced.run('a');
		const second = coalesced.run('a');
		// 予約した分が始まるより先に、終わりを待っていた側がまた頼む
		await Promise.all([first.then(() => coalesced.run('a')), second, first.finally(() => coalesced.run('a'))]);
		await coalesced.run('a');
		assert.deepStrictEqual({ most, active, ranAgain: runs >= 2 }, { most: 1, active: 0, ranAgain: true });
	});

	test('does not run what was cancelled or asked after dispose', async () => {
		const runs: string[] = [];
		const coalesced = new ParadisCoalescedRuns(async key => { runs.push(key); }, unexpected, 10);
		coalesced.schedule('cancelled', 0);
		coalesced.cancel('cancelled');
		coalesced.schedule('disposed', 0);
		coalesced.dispose();
		await coalesced.run('late');
		await timeout(5);
		assert.deepStrictEqual(runs, []);
	});
});
