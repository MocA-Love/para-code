/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisPrStatusRefresher } from '../../browser/paradisPrStatusRefresher.js';
import { IParadisPrStatus } from '../../common/paradisWorktreeCreate.js';

suite('ParadisPrStatusRefresher', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const space = (name: string | number) => URI.file(`/spaces/${name}`);
	const status = (number: number): IParadisPrStatus => ({ number, title: `PR ${number}`, url: `https://example.com/${number}`, state: 'open' });

	function createHarness() {
		const requests: { readonly names: string[]; readonly result: DeferredPromise<Record<string, IParadisPrStatus> | undefined> }[] = [];
		const updates: Record<string, number>[] = [];
		const refresher = store.add(new ParadisPrStatusRefresher(targets => {
			const result = new DeferredPromise<Record<string, IParadisPrStatus> | undefined>();
			requests.push({ names: targets.map(target => target.path.slice('/spaces/'.length)), result });
			return result.p;
		}, statuses => updates.push(Object.fromEntries([...statuses].map(([path, value]) => [URI.file(path).path.slice('/spaces/'.length), value.number])))));
		const answer = async (index: number, numbers: Record<string, number>) => {
			await requests[index].result.complete(Object.fromEntries(Object.entries(numbers).map(([name, number]) => [space(name).fsPath, status(number)])));
			await timeout(0);
		};
		return { refresher, requests, updates, answer };
	}

	test('asks about the current space on its own and shows each part as it arrives', async () => {
		const { refresher, requests, updates, answer } = createHarness();
		const targets = Array.from({ length: 20 }, (_, index) => space(index));
		const running = refresher.refresh(targets, [space(18)]);
		const asked = requests.map(request => request.names.length);
		await answer(0, { 18: 180 });
		await answer(2, { 19: 190 });
		await answer(1, {});
		await running;
		const again = refresher.refresh(targets.slice(0, 19), [space(18)]);
		await answer(3, { 18: 180 });
		await answer(4, {});
		await answer(5, {});
		await again;

		assert.deepStrictEqual({ asked, first: requests[0].names, updates, current: refresher.current.size, refreshing: refresher.isRefreshing }, {
			asked: [1, 16, 3], first: ['18'],
			// 変わったときだけ知らせる。対象から外れたスペース（19）は忘れる
			updates: [{ 18: 180 }, { 18: 180, 19: 190 }], current: 1, refreshing: false,
		});
	});

	test('does not let an older answer overwrite the space asked about later, and keeps the rest when one part fails', async () => {
		const { refresher, requests, updates, answer } = createHarness();
		const running = refresher.refresh([space('a'), space('b')], [space('a')]);
		const switched = refresher.refreshActive([space('b')]);
		await answer(2, { b: 2 });
		await switched;
		await answer(1, { b: 1 });
		await requests[0].result.error(new Error('offline'));
		await assert.rejects(running, /offline/);

		assert.deepStrictEqual({ updates, refreshing: refresher.isRefreshing }, { updates: [{ b: 2 }], refreshing: false });
	});
});
