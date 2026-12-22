/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mkdtemp, rename, rm } from 'fs/promises';
import { createRequire } from 'module';
// eslint-disable-next-line local/code-import-patterns
import type { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisCodexSpawnedThreads, paradisQueryCodexSpawnedThreads } from '../../node/paradisCodexSpawnedThreads.js';

const nodeRequire = createRequire(import.meta.url);
const SPAWNED = JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: 'root', depth: 1 } } });

suite('ParadisCodexSpawnedThreads', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let home: string;
	let writers: DatabaseSync[];
	let queries: number;
	let failing: boolean;
	/** 調べる側の時計の進み（書き込みから時間が経ったことにする）。 */
	let ahead: number;
	let threads: ParadisCodexSpawnedThreads;

	setup(async () => {
		home = await mkdtemp(join(tmpdir(), 'paradis-codex-threads-'));
		writers = [];
		queries = 0;
		failing = false;
		ahead = 60_000;
		threads = new ParadisCodexSpawnedThreads(path => {
			queries++;
			if (failing) {
				throw new Error('database is locked');
			}
			return paradisQueryCodexSpawnedThreads(path);
		}, () => Date.now() + ahead);
	});

	teardown(async () => {
		for (const writer of writers) {
			writer.close();
		}
		await rm(home, { recursive: true, force: true });
	});

	/** Codex と同じ WAL の DB。書く側の接続は開いたままにする（閉じると WAL が DB へ移って消える）。 */
	function openWriter(name: string): DatabaseSync {
		const { DatabaseSync: DatabaseSyncCtor } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
		const writer = new DatabaseSyncCtor(join(home, name));
		writers.push(writer);
		writer.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT, archived INTEGER, updated_at_ms INTEGER, updated_at INTEGER)');
		return writer;
	}

	function add(writer: DatabaseSync, id: string, at: number): void {
		writer.prepare('INSERT INTO threads VALUES (?, ?, ?, 0, ?, ?)').run(id, `/r/${id}.jsonl`, SPAWNED, at, Math.floor(at / 1000));
	}

	async function read(): Promise<{ readonly ids: string; readonly queries: number }> {
		const rows = await threads.read(home);
		return { ids: rows.map(row => String(row.id)).join(), queries };
	}

	test('reuses the rows while the database is unchanged and returns every write on the next read', async () => {
		const writer = openWriter('state_1.sqlite');
		add(writer, 'a', 1_000);
		const seen = [await read(), await read()];
		add(writer, 'b', 2_000);
		seen.push(await read(), await read());
		writer.exec(`UPDATE threads SET updated_at_ms = 3000 WHERE id = 'a'`);
		seen.push(await read());
		writer.exec(`UPDATE threads SET archived = 1 WHERE id = 'b'`);
		seen.push(await read(), await read());
		assert.deepStrictEqual(seen, [
			{ ids: 'a', queries: 1 }, { ids: 'a', queries: 1 },
			{ ids: 'b,a', queries: 2 }, { ids: 'b,a', queries: 2 },
			{ ids: 'a,b', queries: 3 },
			{ ids: 'a', queries: 4 }, { ids: 'a', queries: 4 },
		]);
	});

	test('notices writes that reuse the write-ahead log after a checkpoint', async () => {
		const writer = openWriter('state_1.sqlite');
		add(writer, 'a', 1_000);
		const seen: string[] = [];
		for (const [index, mode] of ['RESTART', 'TRUNCATE', 'RESTART'].entries()) {
			writer.exec(`PRAGMA wal_checkpoint(${mode})`);
			await read();
			seen.push((await read()).ids);
			// 巻き戻った WAL の先頭に上書きされるので、大きさは変わらないことがある
			writer.exec(`UPDATE threads SET id = 'w${index}'`);
			seen.push((await read()).ids);
		}
		assert.deepStrictEqual(seen, ['a', 'w0', 'w0', 'w1', 'w1', 'w2']);
	});

	test('follows a replaced database and a newer state file', async () => {
		add(openWriter('state_1.sqlite'), 'a', 1_000);
		const other = openWriter('other.sqlite');
		add(other, 'replaced', 1_000);
		const seen = [await read(), await read()];
		for (const writer of writers.splice(0)) {
			writer.close();
		}
		await rename(join(home, 'other.sqlite'), join(home, 'state_1.sqlite'));
		seen.push(await read());
		add(openWriter('state_10.sqlite'), 'newer', 1_000);
		seen.push(await read());
		assert.deepStrictEqual(seen, [{ ids: 'a', queries: 1 }, { ids: 'a', queries: 1 }, { ids: 'replaced', queries: 2 }, { ids: 'newer', queries: 3 }]);
	});

	test('does not remember a failed lookup or rows read right after a write', async () => {
		add(openWriter('state_1.sqlite'), 'a', 1_000);
		failing = true;
		await assert.rejects(read());
		failing = false;
		ahead = 0;
		const seen = [await read(), await read()];
		ahead = 60_000;
		seen.push(await read(), await read());
		assert.deepStrictEqual(seen.map(item => item.queries), [2, 3, 4, 4]);
	});

	test('does not remember rows when the database changed during the lookup', async () => {
		const writer = openWriter('state_1.sqlite');
		add(writer, 'a', 1_000);
		let interrupt = true;
		threads = new ParadisCodexSpawnedThreads(path => {
			const rows = paradisQueryCodexSpawnedThreads(path);
			if (interrupt) {
				interrupt = false;
				add(writer, 'b', 2_000);
			}
			return rows;
		}, () => Date.now() + ahead);
		assert.deepStrictEqual([(await read()).ids, (await read()).ids], ['a', 'b,a']);
	});
});
