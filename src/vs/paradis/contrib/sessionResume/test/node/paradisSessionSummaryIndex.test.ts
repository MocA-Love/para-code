/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisSessionSummaryIndex } from '../../node/paradisSessionSummaryIndex.js';

suite('ParadisSessionSummaryIndex', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const stat = { dev: 1, ino: 1, size: 10, mtimeMs: 1, ctimeMs: 1 };

	test('reads again when any part of the file stamp changes, and never keeps a failed read', async () => {
		const index = new ParadisSessionSummaryIndex<number>();
		let reads = 0;
		const read = async () => ++reads;
		const seen = [await index.get('/a', stat, read), await index.get('/a', stat, read)];
		for (const change of [{ dev: 2 }, { ino: 2 }, { size: 11 }, { mtimeMs: 2 }, { ctimeMs: 2 }]) {
			seen.push(await index.get('/a', { ...stat, ...change }, read));
		}
		await assert.rejects(index.get('/b', stat, async () => { throw new Error('unreadable'); }));
		seen.push(await index.get('/b', stat, read), await index.get('/b', stat, read));
		assert.deepStrictEqual(seen, [1, 1, 2, 3, 4, 5, 6, 7, 7]);
	});

	test('drops the least recently used file over the limit', async () => {
		const index = new ParadisSessionSummaryIndex<string>(2);
		const reads: string[] = [];
		for (const path of ['/a', '/b', '/a', '/c', '/a', '/b']) {
			await index.get(path, stat, async () => { reads.push(path); return path; });
		}
		assert.deepStrictEqual(reads, ['/a', '/b', '/c', '/b']);
	});
});
