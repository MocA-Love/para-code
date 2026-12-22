/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { Stats } from 'fs';

/** 覚える記録の数の上限（1 件は題・最初の依頼・モデルだけで、多くて 2KB ほど）。 */
const MAX_ENTRIES = 5_000;

export type ParadisSessionFileStat = Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>;

/** ファイルの印。これが同じなら、中身は前に読んだときのまま。 */
export function paradisSessionFileStamp(stat: ParadisSessionFileStat): string {
	return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/**
 * 記録のファイルから読み取った要約（題・最初の依頼・モデルなど）の索引。ファイルの印（場所・dev・ino・大きさ・更新時刻）が
 * 前に読んだときのままなら、開かずに前の要約を返す。
 *
 * 印は、読む前に取ったものを渡す。読んでいる間に書き足されても、覚えた印は古いままなので、次は読み直しになる。
 */
export class ParadisSessionSummaryIndex<T> {
	private readonly entries = new Map<string, { readonly stamp: string; readonly summary: T }>();

	constructor(private readonly maxEntries = MAX_ENTRIES) { }

	/** `read` が失敗したら覚えずに投げる（次に読み直す）。 */
	async get(path: string, stat: ParadisSessionFileStat, read: () => Promise<T>): Promise<T> {
		const stamp = paradisSessionFileStamp(stat);
		const known = this.entries.get(path);
		if (known?.stamp === stamp) {
			// 使った順に並べ直す（上限を超えたら、長く使っていないものから消す）
			this.entries.delete(path);
			this.entries.set(path, known);
			return known.summary;
		}
		// 切り出した文字列は元の長い文字列（読んだ記録や最初の依頼の全文）を抱え続けるので、写してから覚える
		const found = await read();
		const summary = found === undefined ? found : JSON.parse(JSON.stringify(found)) as T;
		this.entries.delete(path);
		this.entries.set(path, { stamp, summary });
		if (this.entries.size > this.maxEntries) {
			this.entries.delete(this.entries.keys().next().value!);
		}
		return summary;
	}
}
