/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as fs from 'fs/promises';
import { createRequire } from 'module';
// eslint-disable-next-line local/code-import-patterns
import type { DatabaseSync } from 'node:sqlite';
import { join } from '../../../../base/common/path.js';

const nodeRequire = createRequire(import.meta.url);

/*
 * Codex の子の一覧は、state DB（<Codex のホーム>/state_N.sqlite）の threads を全件調べて作る。hook のたびに、子が見つかるまで
 * すべてのホームを調べるので、会話の多い DB では 1 回 10ms を超え、その間 shared process が止まる。ここでは、DB が前に調べた
 * ときのままなら前の行を使う。使ってよいかは毎回ファイルの印で確かめ、時間では決めない（書き込みの直後の 1 回から新しい行を返す）。
 */

/** state DB の 1 行（子の会話だけ。新しい順）。 */
export interface IParadisCodexSpawnedThreadRow {
	readonly id: unknown;
	readonly rollout_path: unknown;
	readonly source: unknown;
	readonly mtime: unknown;
}

/**
 * 最後の書き込みからこれだけ経つまで、調べた行を覚えない。書く側は WAL に書いた後で読む側に見えるようにするので、その間に調べると、
 * 新しい印で古い行を覚えてしまう。時刻の粗いファイルシステムで、続けて書かれた 2 回目を見落とすのも防ぐ。
 */
const SETTLED_AFTER_MS = 2_000;

interface IStateDbRows {
	readonly stamp: string;
	readonly rows: readonly IParadisCodexSpawnedThreadRow[];
}

/** DB と WAL の印。書き込みは WAL に入り、checkpoint で DB に移る。`-shm` は読むだけで変わるので見ない。印が取れなければ undefined（覚えずに毎回調べる）。 */
async function stampOf(path: string): Promise<{ readonly stamp: string; readonly writtenAt: number } | undefined> {
	let failed = false;
	const files = await Promise.all([path, `${path}-wal`].map(file => fs.stat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
		failed ||= error.code !== 'ENOENT';
		return undefined;
	})));
	return failed ? undefined : {
		stamp: JSON.stringify([path, ...files.map(stat => stat === undefined ? null : [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String))]),
		writtenAt: Math.max(...files.map(stat => stat === undefined ? 0 : Number(stat.mtimeNs / 1_000_000n))),
	};
}

/**
 * state DB から、子の会話の行を新しい順にすべて調べる（同期で、その間このプロセスは止まる）。件数で切ると、ほかの会話の子が
 * 増えただけで、古い会話の子が一覧から消える。1 会話に出す数は、呼び出し側が親をたどってから絞る。
 */
export function paradisQueryCodexSpawnedThreads(path: string): readonly IParadisCodexSpawnedThreadRow[] {
	let database: DatabaseSync | undefined;
	try {
		const { DatabaseSync: DatabaseSyncCtor } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
		database = new DatabaseSyncCtor(path, { readOnly: true });
		return database.prepare(`
			SELECT id, rollout_path, source, COALESCE(updated_at_ms, updated_at * 1000) AS mtime
			FROM threads
			WHERE archived = 0 AND source LIKE '%"thread_spawn"%'
			ORDER BY mtime DESC
		`).all() as unknown as readonly IParadisCodexSpawnedThreadRow[];
	} finally {
		database?.close();
	}
}

/** Codex のホームごとに、state DB にある子の会話の行を返す。DB が変わっていなければ、前に調べた行を使う。 */
export class ParadisCodexSpawnedThreads {
	private readonly byHome = new Map<string, IStateDbRows>();

	constructor(
		private readonly query: (path: string) => readonly IParadisCodexSpawnedThreadRow[] = paradisQueryCodexSpawnedThreads,
		private readonly now: () => number = Date.now,
	) { }

	/** 調べられないとき（DB が使用中・壊れている・SQLite が使えない）は投げる。その結果は覚えない。 */
	async read(codexHome: string): Promise<readonly IParadisCodexSpawnedThreadRow[]> {
		const names = await fs.readdir(codexHome);
		const stateDb = names.filter(name => /^state_\d+\.sqlite$/.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
		if (stateDb === undefined) {
			this.byHome.delete(codexHome);
			return [];
		}
		const path = join(codexHome, stateDb);
		// 印は調べる前に取る（間に書かれたら次の印が違うので、次の 1 回で調べ直す）。後に取ると、読んでいない書き込みを読んだことにする
		const before = await stampOf(path);
		const known = this.byHome.get(codexHome);
		if (known !== undefined && known.stamp === before?.stamp) {
			return known.rows;
		}
		this.byHome.delete(codexHome);
		const settled = before !== undefined && this.now() - before.writtenAt >= SETTLED_AFTER_MS;
		const rows = this.query(path);
		if (settled) {
			this.byHome.set(codexHome, { stamp: before.stamp, rows });
		}
		return rows;
	}
}
