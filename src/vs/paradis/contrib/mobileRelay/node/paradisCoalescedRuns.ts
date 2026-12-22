/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Disposable } from '../../../../base/common/lifecycle.js';

interface IEntry {
	timer: ReturnType<typeof setTimeout> | undefined;
	/** 待ち始めた時刻（続けて頼まれても、ここから maxWaitMs を超えて待たせない）。 */
	since: number;
	running: Promise<void> | undefined;
	/** 実行中に頼まれた、終わった後のもう 1 回。 */
	next: Promise<void> | undefined;
}

/**
 * 鍵ごとに、続けて頼まれた仕事をまとめる。同じ鍵の仕事は同時に 1 本だけで、実行中に頼まれた分は終わった後に 1 回にまとめて
 * 必ず走らせる（最後に頼まれたときの状態を取りこぼさない）。
 */
export class ParadisCoalescedRuns extends Disposable {
	private readonly entries = new Map<string, IEntry>();

	constructor(
		private readonly work: (key: string) => Promise<void>,
		private readonly onError: (error: unknown) => void,
		private readonly maxWaitMs: number,
	) {
		super();
	}

	/** `delayMs` の間頼まれなくなったら走らせる。頼まれ続けても、最初から maxWaitMs で走らせる。 */
	schedule(key: string, delayMs: number): void {
		if (this._store.isDisposed) {
			return;
		}
		const entry = this.entry(key);
		const now = Date.now();
		if (entry.timer !== undefined) {
			clearTimeout(entry.timer);
		} else {
			entry.since = now;
		}
		entry.timer = setTimeout(() => {
			entry.timer = undefined;
			this.run(key).catch(this.onError);
		}, Math.max(0, Math.min(delayMs, entry.since + Math.max(delayMs, this.maxWaitMs) - now)));
	}

	/** 今すぐ走らせる。実行中なら、終わった後の 1 回を待つ（返る時には、頼んだ後に始まった仕事が終わっている）。 */
	run(key: string): Promise<void> {
		if (this._store.isDisposed) {
			return Promise.resolve();
		}
		const entry = this.entry(key);
		if (entry.running === undefined) {
			return this.start(key, entry);
		}
		return entry.next ??= entry.running.catch(() => undefined).then(() => {
			entry.next = undefined;
			return this._store.isDisposed ? undefined : this.start(key, this.entry(key));
		});
	}

	/** 待っている分をやめる（実行中のものは止めない）。 */
	cancel(key: string): void {
		const entry = this.entries.get(key);
		if (entry !== undefined) {
			clearTimeout(entry.timer);
			entry.timer = undefined;
			this.forgetIfIdle(key, entry);
		}
	}

	private start(key: string, entry: IEntry): Promise<void> {
		const running = this.work(key).finally(() => {
			entry.running = undefined;
			this.forgetIfIdle(key, entry);
		});
		entry.running = running;
		return running;
	}

	private entry(key: string): IEntry {
		let entry = this.entries.get(key);
		if (entry === undefined) {
			entry = { timer: undefined, since: 0, running: undefined, next: undefined };
			this.entries.set(key, entry);
		}
		return entry;
	}

	private forgetIfIdle(key: string, entry: IEntry): void {
		if (entry.timer === undefined && entry.running === undefined && entry.next === undefined && this.entries.get(key) === entry) {
			this.entries.delete(key);
		}
	}

	override dispose(): void {
		for (const entry of this.entries.values()) {
			clearTimeout(entry.timer);
		}
		this.entries.clear();
		super.dispose();
	}
}
