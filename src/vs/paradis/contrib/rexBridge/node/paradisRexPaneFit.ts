/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のペイン 1 つを、スマホの大きさに合わせる（`rex-fit`）。ブリッジがペインごとに 1 つ持つ。
 *
 * Rex は「ブロックの持ち主（owner）の寸法」をペインの寸法にする。持ち主になるのは `session.own_block`（take）で、
 * 手放すと（`disown_block`）、順番待ちの列で前に持っていたクライアントへ戻り、その人が最後に望んだ寸法になる。
 * 列が空なら持ち主なしになり、寸法はそのまま残る（2026-12-19 の実測）。そこで:
 *
 * - 合わせ始めるときに今の寸法を控え、望む寸法を頼んでから take する（持ち主でない間の resize は「望んだ寸法」に
 *   控えられ、take した時点で効くので、描き直しは 1 回）。
 * - 手放すときは、まだ自分が持ち主なら控えた寸法へ戻してから disown する（列が空でも小さいまま残さない）。
 * - ほかのクライアント（Mac の Rex.app など）に取られたら、取り返さずに disown して列から抜ける（残ると、Rex.app が
 *   閉じた瞬間に誰も見ていないスマホの寸法へ戻る）。合わせていた端末には譲った相手を知らせ、その端末が
 *   `takeover` を付けて頼み直すまで合わせ直さない（回転や列幅の変化で取り合わない）。
 * - Rex への呼び出しはペインごとに 1 本の鎖で順に待つ（Rex の応答は順不同なので、take → resize・resize → disown を
 *   並べて投げない）。続けて届いた寸法は最新だけを使う。
 * - 持ち主の判定は Rex の出来事の `owner` と、この接続の `client.id` を比べて行う（自分の take の出来事は応答より先に
 *   届く。持ち主なしのときは `owner` が無い）。
 *
 * 寸法は Rex のペインに 1 つなので、見ている間は Mac の Rex.app にも同じ小さい格子が出る。フォーカスは変えない。
 */

import type { ParadisRexFitHolder, ParadisRexFitReason, ParadisRexServerMessage } from '../common/paradisRexProtocol.js';
import { ParadisRexCallError, type ParadisRexControl } from './paradisRexConnection.js';

/** 譲った相手。 */
type YieldedTo = Extract<ParadisRexFitHolder, 'device' | 'mac' | 'other'>;

export interface IParadisRexPaneFitOptions {
	readonly control: ParadisRexControl;
	readonly sessionId: string;
	readonly blockId: string;
	readonly pane: string;
	/** モバイルへ送る。 */
	readonly send: (mobileId: string, message: ParadisRexServerMessage) => void;
	/** 鎖が空になり、合わせている端末もいない（ブリッジが台帳から外し、セッションから離れてよい）。 */
	readonly onIdle: () => void;
	readonly warn: (message: string, error?: unknown) => void;
}

interface ISize {
	readonly cols: number;
	readonly rows: number;
}

export class ParadisRexPaneFit {
	/** いま合わせている端末。 */
	private holder: string | undefined;
	/** その端末が望む寸法（続けて届いたら最新だけ）。 */
	private wanted: ISize | undefined;
	/** Para Code が Rex の持ち主になっている（と Rex の応答・出来事から分かっている）。 */
	private owned = false;
	/** 合わせる前の寸法（手放すときに戻す）。 */
	private original: ISize | undefined;
	/** 端末ごとに、今の epoch（`rex-fit-state` に載せる）。 */
	private readonly epochs = new Map<string, number>();
	/** 譲った端末と相手。`takeover` の要求が来るまで合わせ直さない。 */
	private readonly yielded = new Map<string, YieldedTo>();
	/** Rex の出来事から分かった最新の持ち主（take の応答より先に届くことがある）。 */
	private latestOwner: string | undefined;
	private chain: Promise<void> = Promise.resolve();
	private pending = 0;
	private disposed = false;

	constructor(private readonly options: IParadisRexPaneFitOptions) { }

	get pane(): string {
		return this.options.pane;
	}

	get sessionId(): string {
		return this.options.sessionId;
	}

	get blockId(): string {
		return this.options.blockId;
	}

	/**
	 * 鎖が動いている・合わせている端末がいる・Rex の持ち主のまま・譲った印が残っている（ブリッジはこの間台帳から
	 * 外さず、セッションからも離れない。外すと譲った印が消え、次の回転で取り返してしまう）。
	 */
	get busy(): boolean {
		return this.pending > 0 || this.holder !== undefined || this.owned || this.yielded.size > 0;
	}

	/** その端末が合わせている。 */
	isHolder(mobileId: string): boolean {
		return this.holder === mobileId;
	}

	/** 合わせている・譲った印のある端末（設定が変わったときに確かめ直す）。 */
	mobiles(): string[] {
		return [...new Set([...(this.holder !== undefined ? [this.holder] : []), ...this.yielded.keys()])];
	}

	/** 端末の大きさに合わせる（寸法が変わったら同じ口で送り直す）。 */
	fit(mobileId: string, epoch: number, size: ISize, takeover: boolean): void {
		if (this.disposed) {
			return;
		}
		this.epochs.set(mobileId, epoch);
		const yieldedTo = this.yielded.get(mobileId);
		if (yieldedTo !== undefined && !takeover) {
			// 譲った後の回転・列幅の変化では取り返さない
			this.sendState(mobileId, yieldedTo);
			return;
		}
		this.yielded.delete(mobileId);
		const previous = this.holder;
		if (previous !== undefined && previous !== mobileId) {
			// 1 つの Rex のクライアントなので、合わせる端末は 1 台。後から合わせた端末を優先する
			this.yielded.set(previous, 'device');
			this.sendState(previous, 'device');
		}
		this.holder = mobileId;
		this.wanted = size;
		this.enqueue(() => this.apply());
	}

	/** 合わせるのをやめる（`rex-unfit`）。控えた寸法へ戻して手放す。 */
	unfit(mobileId: string): void {
		this.yielded.delete(mobileId);
		if (this.holder !== mobileId) {
			this.sendState(mobileId, 'none');
			this.notifyIdleSoon();
			return;
		}
		this.holder = undefined;
		this.wanted = undefined;
		this.sendState(mobileId, 'none');
		this.enqueue(() => this.restore());
	}

	/**
	 * 端末が閉じた・切れた（`keepYield` なら裏へ行っただけ）。知らせは送らない。合わせていたなら控えた寸法へ戻して手放す。
	 * 裏へ行っただけなら、譲った印は残す（前面に戻っても Mac から取り返さない）。
	 */
	forget(mobileId: string, keepYield = false): void {
		if (!keepYield) {
			this.yielded.delete(mobileId);
			this.epochs.delete(mobileId);
		}
		if (this.holder !== mobileId) {
			this.notifyIdleSoon();
			return;
		}
		this.holder = undefined;
		this.wanted = undefined;
		this.enqueue(() => this.restore());
	}

	/** 設定がオフになった・見るだけにされた。合わせていたら戻して手放し、理由を知らせる。手放し終えたら解決する。 */
	revoke(mobileId: string, reason: ParadisRexFitReason): Promise<void> {
		const wasHolder = this.holder === mobileId;
		const wasYielded = this.yielded.delete(mobileId);
		if (wasHolder || wasYielded) {
			this.sendState(mobileId, 'none', reason);
		}
		if (!wasHolder) {
			this.notifyIdleSoon();
			return Promise.resolve();
		}
		this.holder = undefined;
		this.wanted = undefined;
		return this.enqueue(() => this.restore());
	}

	/**
	 * Rex の `block_owner_changed`。ほかのクライアントが持ち主になったら譲る（取り返さない）。
	 * `owner` が無いのは持ち主なしになったとき。
	 */
	onOwnerChanged(owner: string | undefined): void {
		this.latestOwner = owner;
		const self = this.options.control.clientId;
		if (!this.owned || owner === self) {
			return;
		}
		this.owned = false;
		this.original = undefined;
		const holder = this.holder;
		this.holder = undefined;
		this.wanted = undefined;
		if (owner === undefined) {
			// 持ち主が外れた（Rex 側の都合）。今の寸法のまま、合わせていないことだけ知らせる
			if (holder !== undefined) {
				this.sendState(holder, 'none', 'failed');
			}
			this.notifyIdleSoon();
			return;
		}
		this.enqueue(async () => {
			const kind = await this.classify(owner);
			if (holder !== undefined) {
				this.yielded.set(holder, kind);
				this.sendState(holder, kind);
			}
			// 列に残ると、取った人が手放した瞬間に、誰も見ていないスマホの寸法へ戻る。列から抜ける
			await this.call('session.disown_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId] }).catch(() => undefined);
		});
	}

	/** Rex との接続が切れた・ペインが閉じた（呼び出しはしない。Rex は切れた接続の持ち主を自分で外す）。 */
	dispose(): void {
		this.disposed = true;
		this.holder = undefined;
		this.wanted = undefined;
		this.owned = false;
		this.yielded.clear();
	}

	/**
	 * ブリッジの後片付けの前に、控えた寸法へ戻して手放す（配信をやめる・設定でオフにした）。終わったら解決する。
	 * 合わせている端末には `reason` を知らせる。
	 */
	releaseAll(reason?: ParadisRexFitReason): Promise<void> {
		const holder = this.holder;
		this.holder = undefined;
		this.wanted = undefined;
		if (holder !== undefined && reason !== undefined) {
			this.sendState(holder, 'none', reason);
		}
		for (const mobileId of [...this.yielded.keys()]) {
			if (reason !== undefined) {
				this.sendState(mobileId, 'none', reason);
			}
		}
		this.yielded.clear();
		return this.enqueue(() => this.restore());
	}

	// ---- 鎖 ----

	private enqueue(task: () => Promise<void>): Promise<void> {
		this.pending++;
		const next = this.chain.then(async () => {
			if (this.disposed) {
				return;
			}
			try {
				await task();
			} catch (error) {
				this.options.warn('[paradisRexBridge] fitting a pane failed', error instanceof ParadisRexCallError ? error.code : (error as Error)?.name);
			}
		}).finally(() => {
			this.pending--;
			if (!this.busy && !this.disposed) {
				this.options.onIdle();
			}
		});
		this.chain = next;
		return next;
	}

	private notifyIdleSoon(): void {
		if (!this.busy && !this.disposed) {
			this.options.onIdle();
		}
	}

	private call<T = Record<string, unknown>>(method: string, payload: Record<string, unknown>): Promise<T> {
		if (!this.options.blockId.startsWith('block:')) {
			// block_ids を空で渡すと、セッションの全ブロックが対象になる
			return Promise.reject(new Error('Rex pane fit has no block'));
		}
		return this.options.control.call<T>(method, payload);
	}

	private resize(size: ISize): Promise<unknown> {
		return this.call('block.method', { session_id: this.options.sessionId, block_id: this.options.blockId, method: 'resize', args: { columns: size.cols, rows: size.rows } });
	}

	/** 合わせている端末の寸法にする（初めてなら今の寸法を控えて持ち主になる）。 */
	private async apply(): Promise<void> {
		const holder = this.holder;
		const wanted = this.wanted;
		if (holder === undefined || wanted === undefined) {
			return;
		}
		const self = this.options.control.clientId;
		try {
			if (!this.owned) {
				const size = await this.call<{ columns?: unknown; rows?: unknown; owner?: unknown }>('block.method', { session_id: this.options.sessionId, block_id: this.options.blockId, method: 'size', args: {} });
				if (size.owner !== self && typeof size.columns === 'number' && typeof size.rows === 'number') {
					this.original = { cols: size.columns, rows: size.rows };
				}
				// 持ち主でない間の resize は「望んだ寸法」に控えられ、take した時点で効く（描き直しは 1 回）
				await this.resize(wanted);
				const result = await this.call<{ blocks?: { block_id?: unknown; owner?: unknown }[] }>('session.own_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId], mode: 'take' });
				const owner = result.blocks?.find(block => block.block_id === this.options.blockId)?.owner;
				if (owner !== self) {
					throw new Error('Rex did not make Para Code the owner');
				}
				// 待つ間に別のクライアントが取っていたら、出来事の方が新しい
				if (this.latestOwner !== undefined && this.latestOwner !== self) {
					this.owned = true;
					this.onOwnerChanged(this.latestOwner);
					return;
				}
				this.owned = true;
			} else {
				await this.resize(wanted);
			}
		} catch (error) {
			if (this.holder === holder) {
				this.holder = undefined;
				this.wanted = undefined;
				this.sendState(holder, 'none', 'failed');
			}
			throw error;
		}
		if (this.holder === holder && this.wanted === wanted) {
			this.sendState(holder, 'self', undefined, wanted);
		} else if (this.holder === undefined && this.owned) {
			// 待つ間にやめた
			await this.restore();
		}
	}

	/** 控えた寸法へ戻して手放す（自分が持ち主のときだけ。取られた後は何もしない）。 */
	private async restore(): Promise<void> {
		if (this.holder !== undefined || !this.owned) {
			return;
		}
		const original = this.original;
		this.owned = false;
		this.original = undefined;
		if (original !== undefined) {
			// 前の持ち主が列に残っていれば、disown の後に Rex がその人の寸法で上書きする（害はない）
			await this.resize(original).catch(() => undefined);
		}
		await this.call('session.disown_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId] });
	}

	/** 持ち主になった相手が、この Mac のクライアント（Rex.app など）か、ほかの機械のものか。 */
	private async classify(owner: string): Promise<YieldedTo> {
		try {
			const list = await this.options.control.call<{ clients?: { client_id?: unknown; info?: { platform?: unknown } }[] }>('client.list', {});
			const client = list.clients?.find(candidate => candidate.client_id === owner);
			return client?.info?.platform === 'macos' ? 'mac' : client === undefined ? 'mac' : 'other';
		} catch {
			return 'mac';
		}
	}

	private sendState(mobileId: string, holder: ParadisRexFitHolder, reason?: ParadisRexFitReason, size?: ISize): void {
		const epoch = this.epochs.get(mobileId);
		if (epoch === undefined) {
			return;
		}
		this.options.send(mobileId, {
			t: 'rex-fit-state', pane: this.options.pane, epoch, holder,
			...(size !== undefined ? { cols: size.cols, rows: size.rows } : {}),
			...(reason !== undefined ? { reason } : {}),
		});
	}
}
