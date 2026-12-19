/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 見張りの台帳（shared process に 1 つ）。決まりは ../common/paradisWatches.ts。
// - 台帳はディスクにも書き、再起動の後も時刻とエージェントの見張りを続ける（期限が切れたものは知らせて外す）
// - エージェントの状態は、状態を持つ側（ParadisAgentBrowserService）の読む口を、見張っているペインの分だけ数秒ごとに読む
// - なったら台帳から外して onDidFire を出す。窓のどれか 1 つが受け持って読み上げと OS の通知を出し（claim）、
//   スマホへの通知はここから直接渡す（スマホへ出すかどうかは、今の通知と同じく中継の側が決める）

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import {
	IParadisWatch,
	IParadisWatchFired,
	IParadisWatchRequest,
	paradisWatchAgentVerdict,
	paradisWatchFromRequest,
	ParadisWatchOrigin,
	ParadisWatchPaneStatus,
	ParadisWatchRejection,
} from '../common/paradisWatches.js';
import { IParadisWatchMessage, paradisWatchMessage } from '../common/paradisWatchMessage.js';

/** 台帳を読む間隔（ミリ秒）。時刻の見張りの遅れもこの間隔まで。 */
export const PARADIS_WATCHES_TICK_MS = 3000;
/** 窓が受け持ったかを覚えておく数（古いものから捨てる）。 */
const CLAIM_MEMORY = 200;

export interface IParadisWatchesStore {
	read(): Promise<readonly IParadisWatch[]>;
	write(watches: readonly IParadisWatch[]): Promise<void>;
}

export interface IParadisWatchesHost {
	readonly now: () => number;
	/** ペインのエージェントの状態。状態が無ければ undefined、状態を読む口がまだ無ければ 'unknown'（見ない）。 */
	readonly paneStatus: (paneToken: string) => ParadisWatchPaneStatus | 'unknown';
	/** 繰り返しの時計。テストで差し替える。 */
	readonly setInterval?: (callback: () => void, ms: number) => IDisposable;
}

/** スマホへの通知の口（中継が登録する。同じ shared process の中だけ）。 */
export interface IParadisWatchMobileSink {
	notify(fired: IParadisWatchFired, message: IParadisWatchMessage): void;
}

let mobileSink: IParadisWatchMobileSink | undefined;

/** スマホへの通知の口を入れる（中継が、同じ shared process の中から起動時に 1 回だけ入れる）。 */
export function paradisSetWatchMobileSink(sink: IParadisWatchMobileSink): IDisposable {
	mobileSink = sink;
	return toDisposable(() => {
		if (mobileSink === sink) {
			mobileSink = undefined;
		}
	});
}

export class ParadisWatchesService extends Disposable {

	private readonly _onDidFire = this._register(new Emitter<IParadisWatchFired>());
	/** 見張りがなった・期限が切れた。窓は claim で 1 つだけが受け持つ。 */
	readonly onDidFire = this._onDidFire.event;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private watches: IParadisWatch[] = [];
	/** エージェントの見張りごとの、前に見た状態。 */
	private readonly seen = new Map<string, ParadisWatchPaneStatus | 'unseen'>();
	private readonly claimed: string[] = [];
	private readonly ready: Promise<void>;
	private ticker: IDisposable | undefined;
	private writing: Promise<void> = Promise.resolve();

	constructor(private readonly store: IParadisWatchesStore, private readonly host: IParadisWatchesHost) {
		super();
		this.ready = this.load();
		this._register(toDisposable(() => this.ticker?.dispose()));
	}

	whenReady(): Promise<void> {
		return this.ready;
	}

	list(origin?: ParadisWatchOrigin): readonly IParadisWatch[] {
		return origin === undefined ? [...this.watches] : this.watches.filter(watch => watch.origin === origin);
	}

	/** 見張りを足す。足せなければ理由を返す。 */
	async add(request: IParadisWatchRequest): Promise<IParadisWatch | ParadisWatchRejection> {
		await this.ready;
		const now = this.host.now();
		const watch = paradisWatchFromRequest(request, generateUuid(), now, this.watches.filter(candidate => candidate.origin === request?.origin).length);
		if (typeof watch === 'string') {
			return watch;
		}
		this.watches.push(watch);
		if (watch.trigger.kind === 'agent') {
			this.seen.set(watch.id, 'unseen');
		}
		this.changed();
		// 作ったときにもうなっているものは、次を待たずに知らせる
		this.tick();
		return watch;
	}

	/** 見張りを外す。`origin` を渡したら、その元が作ったものだけを外せる。外したら true。 */
	async cancel(id: string, origin?: ParadisWatchOrigin): Promise<boolean> {
		await this.ready;
		const index = this.watches.findIndex(watch => watch.id === id && (origin === undefined || watch.origin === origin));
		if (index < 0) {
			return false;
		}
		this.watches.splice(index, 1);
		this.seen.delete(id);
		this.changed();
		return true;
	}

	/** 知らせを受け持つ。最初に頼んだ窓だけが true を受け取る。 */
	claim(fireId: string): boolean {
		if (this.claimed.includes(fireId)) {
			return false;
		}
		this.claimed.push(fireId);
		if (this.claimed.length > CLAIM_MEMORY) {
			this.claimed.shift();
		}
		return true;
	}

	/** 台帳を 1 回見る（時計から呼ぶ。テストからも呼ぶ）。 */
	tick(): void {
		const now = this.host.now();
		const fired: IParadisWatchFired[] = [];
		const keep: IParadisWatch[] = [];
		for (const watch of this.watches) {
			const event = this.check(watch, now);
			if (event) {
				fired.push(event);
				this.seen.delete(watch.id);
			} else {
				keep.push(watch);
			}
		}
		if (fired.length === 0) {
			return;
		}
		this.watches = keep;
		this.changed();
		for (const event of fired) {
			this._onDidFire.fire(event);
			mobileSink?.notify(event, paradisWatchMessage(event));
		}
	}

	private check(watch: IParadisWatch, now: number): IParadisWatchFired | undefined {
		const fired = (outcome: IParadisWatchFired['outcome'], extra?: Pick<IParadisWatchFired, 'agentEnd' | 'alreadyMet'>): IParadisWatchFired => ({ fireId: generateUuid(), watch, outcome, at: now, ...extra });
		if (watch.trigger.kind === 'time') {
			if (now >= watch.trigger.at) {
				return fired('met');
			}
		} else {
			const current = this.host.paneStatus(watch.trigger.paneToken);
			if (current === 'unknown') {
				// 状態を読む口がまだ無い（起動の途中）。分からないまま「止まった」とは言わない
				return now >= watch.expiresAt ? fired('expired') : undefined;
			}
			const verdict = paradisWatchAgentVerdict(watch.trigger.ends, this.seen.get(watch.id) ?? 'unseen', current);
			this.seen.set(watch.id, current);
			if (verdict) {
				return fired('met', { agentEnd: verdict.end, ...(verdict.alreadyMet ? { alreadyMet: true } : {}) });
			}
		}
		return now >= watch.expiresAt ? fired('expired') : undefined;
	}

	private async load(): Promise<void> {
		try {
			const stored = await this.store.read();
			this.watches = stored.filter(watch => watch && typeof watch.id === 'string' && (watch.trigger?.kind === 'time' || watch.trigger?.kind === 'agent'));
		} catch {
			this.watches = [];
		}
		for (const watch of this.watches) {
			if (watch.trigger.kind === 'agent') {
				// 再起動の前の状態は分からない。今の状態から見始める（もうなっていれば知らせる）
				this.seen.set(watch.id, 'unseen');
			}
		}
		this.updateTicker();
	}

	private changed(): void {
		this.updateTicker();
		const snapshot = [...this.watches];
		this.writing = this.writing.then(() => this.store.write(snapshot)).catch(() => { /* 次の書き込みで直す */ });
		this._onDidChange.fire();
	}

	/** 見張りがある間だけ時計を回す。 */
	private updateTicker(): void {
		if (this.watches.length > 0 && !this.ticker) {
			const setIntervalFn = this.host.setInterval ?? ((callback: () => void, ms: number) => {
				const handle = setInterval(callback, ms);
				return toDisposable(() => clearInterval(handle));
			});
			this.ticker = setIntervalFn(() => this.tick(), PARADIS_WATCHES_TICK_MS);
		} else if (this.watches.length === 0 && this.ticker) {
			this.ticker.dispose();
			this.ticker = undefined;
		}
	}
}
