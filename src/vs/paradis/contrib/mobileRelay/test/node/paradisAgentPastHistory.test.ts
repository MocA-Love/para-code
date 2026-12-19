/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisAgentPastHistory } from '../../node/paradisAgentPastHistory.js';

suite('paradisAgentPastHistory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps a list for a short while for the same spaces, and asks again for other spaces or after the time', async () => {
		let lists = 0;
		let time = 0;
		const past = paradisAgentPastHistory(() => ({ list: async () => { lists++; return []; }, transcriptPathOf: () => undefined, launchedInParaCode: async () => false }), () => time);
		const spaces = [{ stateKey: 's1', name: 'a', cwd: '/a', current: true }];
		await past.list(spaces);
		await past.list(spaces);
		await past.list([{ stateKey: 's2', name: 'b', cwd: '/b', current: true }]);
		time = 31_000;
		await past.list([{ stateKey: 's2', name: 'b', cwd: '/b', current: true }]);
		assert.strictEqual(lists, 3);
	});

	test('reads a past Claude Code log from the end, pages back with the older position, and gives up on an unknown session', async () => {
		const folder = await fs.mkdtemp(join(tmpdir(), 'paradis-past-'));
		try {
			const transcript = join(folder, 'session.jsonl');
			const lines = ['first', 'second', 'third'].map((text, index) => JSON.stringify({ type: index % 2 === 0 ? 'user' : 'assistant', uuid: `u${index}`, timestamp: '2026-12-19T00:00:00.000Z', message: { role: index % 2 === 0 ? 'user' : 'assistant', content: index % 2 === 0 ? text : [{ type: 'text', text }] } }));
			await fs.writeFile(transcript, `${lines.join('\n')}\n`);
			const past = paradisAgentPastHistory(() => ({
				list: async () => [],
				transcriptPathOf: catalogId => catalogId === 'c1' ? transcript : undefined,
				launchedInParaCode: async () => true,
			}));
			const latest = await past.read('c1', 'claude', undefined, 2);
			const older = latest?.older !== undefined ? await past.read('c1', 'claude', latest.older, 2) : undefined;
			assert.deepStrictEqual({
				latest: latest?.messages.map(message => message.text),
				hasOlder: latest?.older !== undefined,
				older: older?.messages.map(message => message.text),
				olderEnd: older?.older,
				unknown: await past.read('c2', 'claude', undefined, 2),
				badCursor: await past.read('c1', 'claude', 'nonsense', 2),
			}, {
				latest: ['second', 'third'],
				hasOlder: true,
				older: ['first'],
				olderEnd: undefined,
				unknown: undefined,
				badCursor: undefined,
			});
		} finally {
			await fs.rm(folder, { recursive: true, force: true });
		}
	});
});
