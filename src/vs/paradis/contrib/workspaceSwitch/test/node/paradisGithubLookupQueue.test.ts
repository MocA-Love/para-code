/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisGithubLookupQueue } from '../../node/paradisGithubLookupQueue.js';

suite('ParadisGithubLookupQueue', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(limit: number, slotMs = 60_000) {
		const queue = new ParadisGithubLookupQueue(limit, slotMs);
		const started: string[] = [];
		const tasks = new Map<string, DeferredPromise<string>>();
		const run = (key: string, urgent = false) => queue.run(key, urgent, () => {
			started.push(key);
			const task = new DeferredPromise<string>();
			tasks.set(key, task);
			return task.p;
		});
		return { queue, started, tasks, run };
	}

	test('runs a limited number in order, while urgent lookups start at once and take no slot', async () => {
		const { queue, started, tasks, run } = createHarness(2);
		const results = [run('a'), run('b'), run('c'), run('d'), run('e'), run('now', true)];
		const first = [...started];
		// 待っている問い合わせが急ぎになったら、枠の空きを待たずに始める（走っているものは二重に始めない）
		queue.promote('e');
		queue.promote('a');
		const promoted = started.slice(first.length);
		await tasks.get('b')!.error(new Error('b failed'));
		await assert.rejects(results[1]);
		await timeout(0);
		const afterFailure = started.slice(first.length + promoted.length);
		for (const key of ['a', 'c', 'e', 'now']) {
			await tasks.get(key)!.complete(key);
		}
		await timeout(0);
		await tasks.get('d')!.complete('d');

		assert.deepStrictEqual({ first, promoted, afterFailure, results: await Promise.all([0, 2, 3, 4, 5].map(index => results[index])) }, {
			first: ['a', 'b', 'now'], promoted: ['e'], afterFailure: ['c'], results: ['a', 'c', 'd', 'e', 'now'],
		});
	});

	test('gives the slot to the next lookup when one never ends', async () => {
		const { started, tasks, run } = createHarness(1, 20);
		const stuck = run('stuck');
		const next = run('next');
		await timeout(60);
		const startedMeanwhile = [...started];
		await tasks.get('next')!.complete('next');
		await tasks.get('stuck')!.complete('stuck');

		assert.deepStrictEqual({ startedMeanwhile, results: await Promise.all([stuck, next]) }, { startedMeanwhile: ['stuck', 'next'], results: ['stuck', 'next'] });
	});
});
