/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { dirname } from '../../../../base/common/path.js';
import { ILogService } from '../../../../platform/log/common/log.js';

/** 控えの形か、要約の選び方（どの行を題・最初の依頼とするか）を変えたら上げる。版が違う控えは使わない。 */
const VERSION = 1;
const MAX_ENTRIES = 5_000;
/** 1 件は 200 バイトほど。これより大きいファイルは、壊れているとみなして読まない。 */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** 記録のファイルの中の 1 行の場所（バイト）。 */
export interface IParadisLinePlace {
	readonly offset: number;
	readonly length: number;
}

/** Claude の記録の要約を作り直すのに要るもの。題と最初の依頼は、文ではなく、記録の中の場所で持つ。 */
export interface IParadisClaudeSummaryPlaces {
	readonly prompt?: IParadisLinePlace;
	readonly title?: IParadisLinePlace;
	readonly createdAt?: number;
	readonly model?: string;
	readonly codeMode: boolean;
}

type StoredEntry = readonly [key: string, stamp: string, places: IParadisClaudeSummaryPlaces];

/**
 * Claude の記録の「どこに題と最初の依頼があるか」をディスクに控える。アプリを起動した後の 1 回目の一覧で、記録ごとに
 * 最大 768KB を読む代わりに、その行だけを読めるようにする。
 *
 * 会話の文と記録のパスは書かない（パスはハッシュにする）。控えが無い・壊れている・印が違うときは、記録を読み直して
 * 作り直す。
 */
export class ParadisClaudeSummaryPlaces {
	private entries: Promise<Map<string, { readonly stamp: string; readonly places: IParadisClaudeSummaryPlaces }>> | undefined;
	private changed = false;
	private saving: Promise<void> = Promise.resolve();

	/** `file` が無ければ、何も控えない。 */
	constructor(private readonly file: string | undefined, private readonly logService: ILogService) { }

	async get(path: string, stamp: string): Promise<IParadisClaudeSummaryPlaces | undefined> {
		const found = this.file === undefined ? undefined : (await this.load(this.file)).get(keyOf(path));
		return found?.stamp === stamp ? found.places : undefined;
	}

	async set(path: string, stamp: string, places: IParadisClaudeSummaryPlaces): Promise<void> {
		if (this.file === undefined) {
			return;
		}
		const entries = await this.load(this.file);
		const key = keyOf(path);
		entries.delete(key);
		entries.set(key, { stamp, places });
		if (entries.size > MAX_ENTRIES) {
			entries.delete(entries.keys().next().value!);
		}
		this.changed = true;
	}

	/** 変わっていれば書く。失敗しても一覧には影響しないので、記録だけして次の機会に書く。 */
	save(): Promise<void> {
		const file = this.file;
		if (file === undefined || !this.changed) {
			return this.saving;
		}
		this.changed = false;
		return this.saving = this.saving.then(async () => {
			const temporary = `${file}.${randomUUID()}.tmp`;
			try {
				const stored: StoredEntry[] = [...await this.load(file)].map(([key, { stamp, places }]) => [key, stamp, places]);
				await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
				await fs.writeFile(temporary, JSON.stringify({ version: VERSION, entries: stored }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
				await fs.rename(temporary, file);
			} catch (error) {
				this.changed = true;
				await fs.rm(temporary, { force: true }).catch(() => undefined);
				this.logService.debug('[ParadisSessionResume] unable to save the transcript places', error);
			}
		});
	}

	private load(file: string): NonNullable<typeof this.entries> {
		return this.entries ??= (async () => {
			try {
				const stat = await fs.lstat(file);
				if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
					return new Map();
				}
				const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { version?: unknown; entries?: unknown } | null;
				if (stored?.version !== VERSION || !Array.isArray(stored.entries)) {
					return new Map();
				}
				return new Map(stored.entries.filter(isStoredEntry).slice(-MAX_ENTRIES).map(([key, stamp, places]) => [key, { stamp, places }]));
			} catch (error) {
				// 初めて使うときは無いのが普通。壊れていたら、読み直した分で次の保存のときに置き換わる
				this.logService.debug('[ParadisSessionResume] no usable transcript places', error);
				return new Map();
			}
		})();
	}
}

function keyOf(path: string): string {
	return createHash('sha256').update(path).digest('base64url').slice(0, 22);
}

function isStoredEntry(value: unknown): value is StoredEntry {
	if (!Array.isArray(value) || typeof value[0] !== 'string' || typeof value[1] !== 'string' || typeof value[2] !== 'object' || value[2] === null) {
		return false;
	}
	const places = value[2] as { [K in keyof IParadisClaudeSummaryPlaces]: unknown };
	return isLinePlace(places.prompt) && isLinePlace(places.title) && typeof places.codeMode === 'boolean'
		&& (places.createdAt === undefined || typeof places.createdAt === 'number')
		&& (places.model === undefined || typeof places.model === 'string');
}

/** 長さの上限は、記録から一度に読む量（先頭の 512KB）。 */
function isLinePlace(value: unknown): boolean {
	if (value === undefined) {
		return true;
	}
	const place = value as { offset?: unknown; length?: unknown } | null;
	return Number.isSafeInteger(place?.offset) && Number.isSafeInteger(place?.length)
		&& (place!.offset as number) >= 0 && (place!.length as number) > 0 && (place!.length as number) <= 512 * 1024;
}
