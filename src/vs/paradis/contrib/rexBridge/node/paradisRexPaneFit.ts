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
 *   `takeover` を付けて頼み直すまで合わせ直さない（回転や列幅の変化で取り合わない）。Rex.app（1.0.1）が取るのは、前面に
 *   なったときとキーを打ったときで、表示しているだけでは取らない。背面に回っても手放さない（2026-12-23 の実測）。
 *   そこで、スマホで入力した・アプリが前面に戻ったときは、ブリッジが `takeover` で頼み直す（最後に操作した側の大きさにする。
 *   別の端末に譲っていたときも同じ）。
 *   つなぎ直し・画面の取り直し・エージェントの出力では頼み直さない。
 * - 合わせるのに失敗した・持ち主が外れたら、限られた回数だけやり直し、だめなら `failed` を知らせる。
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
	readonly sizes: IParadisRexPaneSizes;
	/** 試験用: やり直すまでの間隔。 */
	readonly retryDelaysMs?: readonly number[];
}

/** 失敗したときにやり直すまでの間隔（この回数だけやり直す）。 */
const RETRY_DELAYS_MS: readonly number[] = [500, 1_500];
/** 最初の試みからこれだけ経っていたら、もうやり直さない（返事の来ない Rex を待ち続けない）。 */
const RETRY_MAX_ELAPSED_MS = 10_000;
/** 持ち主が外れたときに取り直す回数。 */
const LOST_OWNER_RETRIES = 2;

interface ISize {
	readonly cols: number;
	readonly rows: number;
}

/**
 * ペインの寸法の控え（ブリッジがペインごとに持ち、画面を閉じても残す）。`phone` は Para Code が最後に頼んだスマホの寸法、
 * `mac` は合わせる前の寸法。Mac が寸法を変えずに持ち主だけを取ると、ペインはスマホの寸法のまま残る。次に合わせるときの寸法が
 * `phone` のままなら Mac は変えていないので、`mac` を「元の寸法」として使い続ける。
 */
export interface IParadisRexPaneSizes {
	phone?: ISize;
	mac?: ISize;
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
	/**
	 * 裏へ行ったので手放した端末。手放している間にほかのクライアントが持ち主を取ったら、その端末は譲った扱いにする
	 * （前面に戻っただけで Mac から取り返さない）。
	 */
	private readonly parked = new Set<string>();
	/** Rex の出来事から分かった最新の持ち主（take の応答より先に届くことがある）。 */
	private latestOwner: string | undefined;
	/** 届いた持ち主の出来事の数（take を待つ間に届いたかを見る）。 */
	private ownerEvents = 0;
	/** 失敗してやり直すのを待っている（この間に Mac が取ったら譲る）。 */
	private waitingRetry = false;
	/** 直前の take が失敗した（持ち主かどうか分からない）。やり直すときは、寸法だけでなく take からする。 */
	private takeFailed = false;
	/** 端末が頼んでから、持ち主が外れて取り直した回数。 */
	private lostOwner = 0;
	/** ほかのクライアントが持ち主なら取らない（つなぎ直しただけの端末）。 */
	private onlyIfFree = false;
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
	 * 鎖が動いている・合わせている端末がいる・Rex の持ち主のまま・譲った印や裏へ行った端末が残っている（ブリッジは
	 * この間台帳から外さず、セッションからも離れない。外すと印が消え、次の回転や前面に戻ったときに取り返してしまう）。
	 */
	get busy(): boolean {
		return this.pending > 0 || this.holder !== undefined || this.owned || this.yielded.size > 0 || this.parked.size > 0;
	}

	/** その端末の大きさに合わせている（合わせようとしている）か。 */
	isHolder(mobileId: string): boolean {
		return this.holder === mobileId;
	}

	/** 合わせている・譲った印のある・裏へ行った端末（設定が変わったときに確かめ直す）。 */
	mobiles(): string[] {
		return [...new Set([...(this.holder !== undefined ? [this.holder] : []), ...this.yielded.keys(), ...this.parked])];
	}

	/** 鎖が空になるまで待つ（後片付けの前に、手放し終えるのを待つ）。 */
	settled(): Promise<void> {
		return this.chain;
	}

	/**
	 * 端末の大きさに合わせる（寸法が変わったら同じ口で送り直す）。`onlyIfFree` なら、ほかのクライアントが持ち主のときは取らずに譲る。
	 */
	fit(mobileId: string, epoch: number, size: ISize, takeover: boolean, onlyIfFree = false): void {
		if (this.disposed) {
			return;
		}
		this.epochs.set(mobileId, epoch);
		this.parked.delete(mobileId);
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
		this.onlyIfFree = onlyIfFree && !takeover;
		this.lostOwner = 0;
		this.enqueue(() => this.apply());
	}

	/** 合わせるのをやめる（`rex-unfit`）。控えた寸法へ戻して手放す。 */
	unfit(mobileId: string): void {
		const wasHolder = this.holder === mobileId;
		this.yielded.delete(mobileId);
		this.parked.delete(mobileId);
		this.sendState(mobileId, 'none');
		if (wasHolder) {
			this.dropHolder();
		} else {
			this.notifyIdleSoon();
		}
	}

	/**
	 * 端末が閉じた・切れた（知らせは送らない）。合わせていたなら控えた寸法へ戻して手放す。
	 * `background`（裏へ行っただけ）は、譲った印を残し、手放している間に他のクライアントが取ったら譲った扱いにする。
	 * `disconnected`（切れたばかり）は、譲った印を残し、合わせていたなら合わせたまま待つ（ブリッジが少し待ってから、
	 * 改めて `keep` なしで呼ぶ）。手放すと、列に残っている Rex.app が持ち主に戻り、その後に Mac で使われても出来事が
	 * 届かない（2026-12-23 の実測）。持ち主のままなら、Mac で使われたことが分かる。
	 */
	forget(mobileId: string, keep?: 'background' | 'disconnected'): void {
		const wasHolder = this.holder === mobileId;
		if (keep !== undefined) {
			if (keep === 'disconnected') {
				// つながっていない間は知らせない（つなぎ直して頼まれたときに、譲った印を見て答える）
				this.epochs.delete(mobileId);
				if (this.yielded.get(mobileId) === 'device') {
					this.yielded.delete(mobileId);
				}
				if (!wasHolder || ![...this.yielded.values()].includes('device')) {
					this.notifyIdleSoon();
					return;
				}
				// 譲ったまま待っている別の端末がいる。待たせずに手放す
			} else if (wasHolder) {
				this.parked.add(mobileId);
			}
		} else {
			this.yielded.delete(mobileId);
			this.parked.delete(mobileId);
			this.epochs.delete(mobileId);
		}
		if (wasHolder) {
			this.dropHolder();
		} else {
			this.notifyIdleSoon();
		}
	}

	/** 利用者が画面を開き直した。譲った印を消す（次の `fit` で合わせる）。 */
	forgetYield(mobileId: string): void {
		this.yielded.delete(mobileId);
		this.parked.delete(mobileId);
		this.notifyIdleSoon();
	}

	/** 設定がオフになった・見るだけにされた。合わせていたら戻して手放し、理由を知らせる。手放し終えたら解決する。 */
	revoke(mobileId: string, reason: ParadisRexFitReason): Promise<void> {
		const wasHolder = this.holder === mobileId;
		const wasYielded = this.yielded.delete(mobileId);
		const wasParked = this.parked.delete(mobileId);
		if (wasHolder || wasYielded || wasParked) {
			this.sendState(mobileId, 'none', reason);
		}
		if (!wasHolder) {
			this.notifyIdleSoon();
			return this.chain;
		}
		return this.dropHolder();
	}

	/**
	 * Rex の `block_owner_changed`。ほかのクライアントが持ち主になったら譲る（取り返さない）。
	 * `owner` が無いのは持ち主なしになったとき。`reason` は Rex の理由（`take`・`request`・`disown` など）。
	 */
	onOwnerChanged(owner: string | undefined, reason: string | undefined): void {
		this.latestOwner = owner;
		this.ownerEvents++;
		const self = this.options.control.clientId;
		if (owner === self) {
			return;
		}
		if (!this.owned) {
			if (this.waitingRetry && this.holder !== undefined && owner !== undefined && (reason === 'take' || reason === 'request')) {
				// やり直すのを待つ間に、ほかのクライアントが自分から取った。取り返さない
				const holder = this.holder;
				this.holder = undefined;
				this.wanted = undefined;
				this.original = undefined;
				this.yieldTo([holder], owner);
				return;
			}
			// 裏へ行って手放している間に、ほかのクライアントが自分から取った（列から戻っただけではない）
			if (owner !== undefined && (reason === 'take' || reason === 'request') && this.parked.size > 0) {
				const parked = [...this.parked];
				this.parked.clear();
				this.yieldTo(parked, owner);
			}
			return;
		}
		this.owned = false;
		const holder = this.holder;
		if (owner === undefined && holder !== undefined && this.lostOwner < LOST_OWNER_RETRIES) {
			// 持ち主が外れた（Rex 側の都合）。ほかに使っている人はいないので取り直す（戻す寸法は控えたまま）
			this.lostOwner++;
			this.enqueue(() => this.apply());
			return;
		}
		const original = this.original;
		this.original = undefined;
		this.holder = undefined;
		this.wanted = undefined;
		if (owner === undefined) {
			// 持ち主なしの寸法の変更はすぐ効く。小さいまま残さず、合わせていないことを知らせる
			if (original !== undefined) {
				this.enqueue(async () => {
					await this.resize(original);
					this.options.sizes.phone = undefined;
				});
			}
			if (holder !== undefined) {
				this.sendState(holder, 'none', 'failed');
			}
			this.notifyIdleSoon();
			return;
		}
		this.yieldTo(holder !== undefined ? [holder] : [], owner);
		// 列に残ると、取った人が手放した瞬間に、誰も見ていないスマホの寸法へ戻る。列から抜ける
		this.enqueue(async () => {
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
		this.parked.clear();
	}

	/**
	 * ブリッジを捨てる（Para Code の終了など）。待てないので、持ち主のままなら元の寸法へ戻す要求と手放す要求を
	 * 送りっぱなしにしてから捨てる（接続を閉じる前に送れば Rex に届く）。
	 */
	abandon(): void {
		if (this.owned && !this.disposed) {
			const original = this.original;
			if (original !== undefined) {
				this.resize(original).catch(() => undefined);
			}
			this.call('session.disown_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId] }).catch(() => undefined);
		}
		this.dispose();
	}

	/**
	 * ブリッジの後片付けの前に、控えた寸法へ戻して手放す（配信をやめる）。終わったら解決する。
	 * 合わせている端末には `reason` を知らせる。
	 */
	releaseAll(reason?: ParadisRexFitReason): Promise<void> {
		const holder = this.holder;
		if (reason !== undefined) {
			for (const mobileId of new Set([...(holder !== undefined ? [holder] : []), ...this.yielded.keys(), ...this.parked])) {
				this.sendState(mobileId, 'none', reason);
			}
		}
		this.holder = undefined;
		this.wanted = undefined;
		this.yielded.clear();
		this.parked.clear();
		return this.enqueue(() => this.restore());
	}

	// ---- 鎖 ----

	/** 合わせている端末が抜けた。ほかの端末に譲っていた印（`device`）を外して知らせ、元の寸法へ戻して手放す。 */
	private dropHolder(): Promise<void> {
		this.holder = undefined;
		this.wanted = undefined;
		for (const [mobileId, to] of [...this.yielded]) {
			if (to === 'device') {
				this.yielded.delete(mobileId);
				this.sendState(mobileId, 'none');
			}
		}
		return this.enqueue(() => this.restore());
	}

	/** 譲った印を付けて知らせる（印はすぐ付ける。相手の種類は後で確かめて、まだ譲ったままなら直す）。 */
	private yieldTo(mobiles: readonly string[], owner: string): void {
		for (const mobileId of mobiles) {
			this.yielded.set(mobileId, 'mac');
		}
		if (mobiles.length === 0) {
			return;
		}
		void this.classify(owner).then(kind => {
			for (const mobileId of mobiles) {
				if (this.yielded.has(mobileId) && !this.disposed) {
					this.yielded.set(mobileId, kind);
					this.sendState(mobileId, kind);
				}
			}
		});
	}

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
			this.notifyIdleSoon();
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

	/** 合わせている端末の寸法にする。失敗したら限られた回数だけやり直し、だめなら知らせる。 */
	private async apply(): Promise<void> {
		const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
		const started = Date.now();
		for (let attempt = 0; ; attempt++) {
			const holder = this.holder;
			try {
				await this.applyOnce();
				return;
			} catch (error) {
				if (holder === undefined || this.holder !== holder) {
					// 待つ間にやめた・替わった。戻すのも合わせるのも、鎖の続きがする
					throw error;
				}
				const gone = error instanceof ParadisRexCallError && error.code === 'not_found';
				if (attempt < delays.length && !gone && this.options.control.isOpen && Date.now() - started < RETRY_MAX_ELAPSED_MS) {
					this.waitingRetry = true;
					await new Promise<void>(resolve => setTimeout(resolve, delays[attempt]));
					this.waitingRetry = false;
					if (this.disposed || this.holder !== holder) {
						return;
					}
					continue;
				}
				this.holder = undefined;
				this.wanted = undefined;
				this.sendState(holder, 'none', 'failed');
				await this.restore().catch(() => undefined);
				if (!this.owned) {
					this.original = undefined;
				}
				throw error;
			}
		}
	}

	/** 合わせている端末の寸法にする（初めてなら今の寸法を控えて持ち主になる）。 */
	private async applyOnce(): Promise<void> {
		const holder = this.holder;
		const wanted = this.wanted;
		if (holder === undefined || wanted === undefined) {
			return;
		}
		const self = this.options.control.clientId;
		if (!this.owned || this.takeFailed) {
			const size = await this.call<{ columns?: unknown; rows?: unknown; owner?: unknown }>('block.method', { session_id: this.options.sessionId, block_id: this.options.blockId, method: 'size', args: {} });
			if (this.onlyIfFree && !this.owned && typeof size.owner === 'string' && size.owner !== self && this.holder === holder) {
				this.holder = undefined;
				this.wanted = undefined;
				this.yieldTo([holder], size.owner);
				return;
			}
			if (typeof size.columns === 'number' && typeof size.rows === 'number' && this.original === undefined) {
				const { phone, mac } = this.options.sizes;
				const leftover = phone?.cols === size.columns && phone.rows === size.rows;
				this.original = leftover && mac !== undefined ? mac : { cols: size.columns, rows: size.rows };
				this.options.sizes.mac = this.original;
			}
			// 持ち主でない間の resize は「望んだ寸法」に控えられ、take した時点で効く（描き直しは 1 回）
			await this.resize(wanted);
			this.options.sizes.phone = wanted;
			const eventsBefore = this.ownerEvents;
			let result: { blocks?: { block_id?: unknown; owner?: unknown }[] };
			this.takeFailed = true;
			try {
				result = await this.call('session.own_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId], mode: 'take' });
			} finally {
				// 応答が来なくても Rex では持ち主になっているかもしれない。戻す・手放すを試みられるよう持ち主として扱う
				this.owned = true;
			}
			this.takeFailed = false;
			const owner = result.blocks?.find(block => block.block_id === this.options.blockId)?.owner;
			// 応答の持ち主が別人、または待つ間に届いた出来事の最新が別人なら、もう取られている
			const taken = owner !== self ? (typeof owner === 'string' ? owner : undefined)
				: this.ownerEvents !== eventsBefore && this.latestOwner !== self ? this.latestOwner : self;
			if (taken !== self) {
				this.onOwnerChanged(taken, 'take');
				return;
			}
		} else {
			await this.resize(wanted);
			this.options.sizes.phone = wanted;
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
		if (original !== undefined) {
			// 前の持ち主が列に残っていれば、disown の後に Rex がその人の寸法で上書きする（害はない）
			await this.resize(original).then(() => { this.options.sizes.phone = undefined; }, () => undefined);
		}
		// 自分の disown の出来事（持ち主なし）が応答より先に届くので、送る前に持ち主でなくする
		this.owned = false;
		this.original = undefined;
		try {
			await this.call('session.disown_block', { session_id: this.options.sessionId, block_ids: [this.options.blockId] });
		} catch (error) {
			// 手放せなかった。次の手放しでもう一度戻せるよう、持ち主のままにしておく
			if (!this.owned && this.holder === undefined) {
				this.owned = true;
				this.original = original;
			}
			throw error;
		}
	}

	/** 持ち主になった相手が、この Mac のクライアント（Rex.app など）か、ほかの機械のものか。 */
	private async classify(owner: string): Promise<YieldedTo> {
		try {
			const list = await this.options.control.call<{ clients?: { client_id?: unknown; info?: { platform?: unknown } }[] }>('client.list', {});
			const client = list.clients?.find(candidate => candidate.client_id === owner);
			return client === undefined || client.info?.platform === 'macos' ? 'mac' : 'other';
		} catch {
			return 'mac';
		}
	}

	private sendState(mobileId: string, holder: ParadisRexFitHolder, reason?: ParadisRexFitReason, size?: ISize): void {
		const epoch = this.epochs.get(mobileId);
		if (epoch === undefined || this.disposed) {
			return;
		}
		this.options.send(mobileId, {
			t: 'rex-fit-state', pane: this.options.pane, epoch, holder,
			...(size !== undefined ? { cols: size.cols, rows: size.rows } : {}),
			...(reason !== undefined ? { reason } : {}),
		});
	}
}
