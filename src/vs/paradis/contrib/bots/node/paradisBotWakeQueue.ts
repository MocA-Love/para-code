/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 利用者の操作以外で Bot を起こす待ち行列（shared process。決まりは common/paradisBotWake.ts）。
//
// 決めるのはここ、起こすのはウィンドウ。知らせを Bot ごとに少し待ってまとめ、会話が作業中・許可や質問の答え待ちの間は
// 持ったまま待つ（作業中なら次の番に送る）。送れる様子になったら全ウィンドウへ「起こしてほしい」を出し、最初に引き受けた
// ウィンドウにだけ文を渡す。そのウィンドウは今ある会話へ送るか、眠っていれば続きとして起こし（paradisOpenBot）、結果を返す。
// 引き受けたまま返事が無い・送れなかったときは、間を空けて試し直す。

import { TimeoutTimer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IParadisBotWakeClaim, IParadisBotWakeRequest, PARADIS_BOT_WAKE_LIMITS, ParadisBotWakeNotice, ParadisBotWakeOutcome, paradisBotWakeAddNotice, paradisBotWakeDepthAfter, paradisBotWakeDepthAllowed, paradisBotWakeDepthOf, paradisBotWakePrompt, paradisBotWakesLeft, paradisBotWakeSpend } from '../common/paradisBotWake.js';

/** 今その Bot を起こせるか。`hold` は待つ（作業中・答え待ち・起動中）、`drop` は捨てる（一時停止・機能オフ・消した）。 */
export type ParadisBotWakeGate = 'ok' | 'hold' | 'drop';

export interface IParadisBotWakeQueueHost {
	readonly now: () => number;
	readonly uuid: () => string;
	readonly gate: (botId: string) => ParadisBotWakeGate;
	readonly paneHashes: (botId: string) => readonly string[];
	/** その Bot の会話のペインが今ある（続きの起こし直しは、もう会話が動いていれば送らない）。 */
	readonly liveChat: (botId: string) => boolean;
	/** ウィンドウが引き受けた（続きの起こし直しの印を、起こす前に消すため）。 */
	readonly claimed: (botId: string, notices: readonly ParadisBotWakeNotice[]) => void;
	/** 続きの起こし直しを送らずに捨てた（会話がもう動いていた）。印だけ消す。 */
	readonly resumeDropped: (botId: string) => void;
}

interface IPending {
	notices: ParadisBotWakeNotice[];
	notBefore: number;
	attempts: number;
	/** 出した依頼（引き受けを待っている・引き受けられた）。 */
	request?: { readonly wakeId: string; readonly at: number; claimed: boolean; notices: readonly ParadisBotWakeNotice[]; previousDepth?: IParadisBotWokenDepth; setDepth?: IParadisBotWokenDepth };
}

/** 起こした番の深さと、立てた時刻。 */
interface IParadisBotWokenDepth {
	readonly depth: number;
	readonly at: number;
}

/** {@link ParadisBotWakeQueue.spend} の控え（戻すときに渡す）。 */
export interface IParadisBotWakeSpent {
	readonly botId: string;
	readonly at: number;
	/** 立てる前の深さ（戻すときの値）と、立てた深さ（今もこれのときだけ戻す）。 */
	readonly previousDepth: IParadisBotWokenDepth | undefined;
	readonly setDepth: IParadisBotWokenDepth;
}

export class ParadisBotWakeQueue extends Disposable {

	private readonly pending = new Map<string, IPending>();
	/** Bot ごとの、起こした時刻（1 時間あたりの上限）。 */
	private readonly spent = new Map<string, number[]>();
	/** 起こした番の深さ（その番が終わるまで。持ち主の番では無い）。 */
	private readonly woken = new Map<string, IParadisBotWokenDepth>();
	private readonly timer = this._register(new TimeoutTimer());

	private readonly _onDidRequestWake = this._register(new Emitter<IParadisBotWakeRequest>());
	/** 起こしてほしい（全ウィンドウへ）。 */
	readonly onDidRequestWake: Event<IParadisBotWakeRequest> = this._onDidRequestWake.event;

	constructor(private readonly host: IParadisBotWakeQueueHost, private readonly logService: ILogService) {
		super();
	}

	/** 知らせを足す。`board` は連鎖の深さが上限を超えていれば足さない（項目のコメントには残っている）。足したら true。 */
	add(botId: string, notice: ParadisBotWakeNotice, immediate = false): boolean {
		if (notice.kind === 'board' && !paradisBotWakeDepthAllowed(notice.depth)) {
			this.logService.info(`[ParadisBots] not waking a bot: the chain of wakes reached ${PARADIS_BOT_WAKE_LIMITS.chain}`);
			return false;
		}
		const now = this.host.now();
		const existing = this.pending.get(botId);
		if (existing !== undefined) {
			existing.notices = paradisBotWakeAddNotice(existing.notices, notice);
			if (immediate) {
				existing.notBefore = Math.min(existing.notBefore, now);
			}
		} else {
			this.pending.set(botId, { notices: [notice], notBefore: immediate ? now : now + PARADIS_BOT_WAKE_LIMITS.gatherMs, attempts: 0 });
		}
		this.tick();
		return true;
	}

	/**
	 * ほかの経路（伝言で起こす、など）が起こしてよいか。`depth` は起こす番の深さ（{@link causeDepth} + 1）。
	 * 1 時間の上限なら `hour`、連鎖の上限なら `chain`。数えるのは {@link spend}。
	 */
	check(botId: string, depth: number): 'ok' | 'hour' | 'chain' {
		if (depth > PARADIS_BOT_WAKE_LIMITS.chain) {
			return 'chain';
		}
		return paradisBotWakesLeft(this.spent.get(botId) ?? [], this.host.now()) === 0 ? 'hour' : 'ok';
	}

	/**
	 * ほかの経路が Bot を起こすと決めた。起こせたかを待たずに 1 時間の回数に数え、起こした番の深さを立てる（深い方を残す）。
	 * 起こせなかったと分かったら、返した控えを {@link refund} に渡して戻す。
	 */
	spend(botId: string, depth: number): IParadisBotWakeSpent {
		const at = this.host.now();
		const previousDepth = this.current(botId);
		this.spent.set(botId, paradisBotWakeSpend(this.spent.get(botId) ?? [], at));
		return { botId, at, previousDepth, setDepth: this.raiseDepth(botId, depth) };
	}

	/**
	 * {@link spend} で数えた 1 回を戻す（起こせなかったと分かったとき）。回数から 1 つ外す。深さは、今もその控えで立てた値のときだけ
	 * 前の値へ戻す（後から別の経路が立てた深い値は消さない）。
	 */
	refund(spent: IParadisBotWakeSpent): void {
		const times = this.spent.get(spent.botId) ?? [];
		const index = times.lastIndexOf(spent.at);
		if (index >= 0) {
			this.spent.set(spent.botId, [...times.slice(0, index), ...times.slice(index + 1)]);
		}
		this.restoreDepth(spent.botId, spent.setDepth, spent.previousDepth);
	}

	/** 起こした番の深さを立てる。もっと深い番がもう立っていれば、そちらを残す（連鎖を緩めない）。立った値を返す。 */
	private raiseDepth(botId: string, depth: number): IParadisBotWokenDepth {
		const entry = { depth: Math.max(depth, this.current(botId)?.depth ?? 0), at: this.host.now() };
		this.woken.set(botId, entry);
		return entry;
	}

	/** 今も `set` のままなら `previous` へ戻す。 */
	private restoreDepth(botId: string, set: IParadisBotWokenDepth | undefined, previous: IParadisBotWokenDepth | undefined): void {
		if (set === undefined || this.woken.get(botId) !== set) {
			return;
		}
		if (previous === undefined) {
			this.woken.delete(botId);
		} else {
			this.woken.set(botId, previous);
		}
	}

	/** 今の深さ（{@link PARADIS_BOT_WAKE_LIMITS.wokenDepthMs} を過ぎたものは外す）。 */
	private current(botId: string): IParadisBotWokenDepth | undefined {
		const entry = this.woken.get(botId);
		if (entry !== undefined && this.host.now() - entry.at >= PARADIS_BOT_WAKE_LIMITS.wokenDepthMs) {
			this.woken.delete(botId);
			return undefined;
		}
		return entry;
	}

	/** その Bot が今の番の中で何かを始めたときの深さ（持ち主の番なら 0）。それで相手を起こす番は、この深さ + 1。 */
	causeDepth(botId: string): number {
		return paradisBotWakeDepthAfter(this.current(botId)?.depth);
	}

	/** 起こした番の深さ（持ち主の番なら undefined）。その番の中で始めた作業の深さを決めるのに使う。 */
	wokenDepth(botId: string): number | undefined {
		return this.current(botId)?.depth;
	}

	/**
	 * 起こし合いの連鎖をやり直す（持ち主がその Bot に話しかけた）。深さを外す。ターンの終わりの合図（agent-hook の HTTP の Stop・
	 * ペインの出力の OSC）では呼ばない。どちらもエージェントが出せて、深さを外して連鎖の上限をすり抜けられるため。
	 */
	turnEnded(botId: string): void {
		this.woken.delete(botId);
	}

	/**
	 * その Bot の会話のペインのプロセスが本当に終わった（ウィンドウが知らせた終了。#1264 と同じ）。深さを外す。ただし起こすと
	 * 決めてから {@link PARADIS_BOT_WAKE_LIMITS.handoffMs} の内に閉じたペインは、起こすために閉じたもの（終わったペインを閉じて
	 * 起こし直す）なので、深さを新しく起こした番へ引き継ぐ。
	 */
	paneClosed(botId: string): void {
		const entry = this.current(botId);
		if (entry !== undefined && this.host.now() - entry.at >= PARADIS_BOT_WAKE_LIMITS.handoffMs) {
			this.woken.delete(botId);
		}
	}

	/** 持っている知らせのうち、その種類のものを捨てる（利用者が止めた Bot の続きの起こし直しなど）。 */
	discard(botId: string, kind?: ParadisBotWakeNotice['kind']): void {
		const entry = this.pending.get(botId);
		if (entry === undefined) {
			return;
		}
		entry.notices = kind === undefined ? [] : entry.notices.filter(notice => notice.kind !== kind);
		if (entry.notices.length === 0 && entry.request?.claimed !== true) {
			this.pending.delete(botId);
		}
	}

	/** 待っている Bot（テストと記録用）。 */
	pendingBots(): string[] {
		return [...this.pending.keys()];
	}

	/** ウィンドウが（新しく）つながった。引き受けを待っている依頼を出し直す。 */
	refire(): void {
		for (const [botId, entry] of this.pending) {
			if (entry.request !== undefined && !entry.request.claimed) {
				this._onDidRequestWake.fire({ wakeId: entry.request.wakeId, botId, paneHashes: this.host.paneHashes(botId) });
			}
		}
		this.tick();
	}

	/** ウィンドウが引き受ける。最初の 1 つにだけ文を渡す。 */
	claim(wakeId: string): IParadisBotWakeClaim | undefined {
		for (const [botId, entry] of this.pending) {
			if (entry.request?.wakeId === wakeId && !entry.request.claimed) {
				// 引き受けた後もまだ送れる様子か確かめ直す（出してから引き受けるまでに作業が始まっていたら待ちへ戻す）
				const gate = this.host.gate(botId);
				if (gate !== 'ok') {
					entry.request = undefined;
					if (gate === 'drop') {
						this.pending.delete(botId);
					}
					this.tick();
					return undefined;
				}
				// 依頼を出してから引き受けるまでに届いた知らせも、この回で送る。引き受けた後に届いた知らせは次の回へ回す。
				// 続きの起こし直しは、もう会話が動いている（持ち主が先に話しかけた）なら送らない（印は消す）
				const live = this.host.liveChat(botId);
				const notices = entry.notices.filter(notice => notice.kind !== 'resume' || !live);
				if (notices.length < entry.notices.length) {
					this.host.resumeDropped(botId);
				}
				entry.notices = [];
				if (notices.length === 0) {
					entry.request = undefined;
					this.pending.delete(botId);
					this.tick();
					return undefined;
				}
				entry.request.claimed = true;
				entry.request.notices = notices;
				// 起こした番の深さは引き受けた時点で立てる（窓の返事より先に起こした番が始まることがあるため）。深い方を残す
				entry.request.previousDepth = this.current(botId);
				entry.request.setDepth = this.raiseDepth(botId, paradisBotWakeDepthOf(notices));
				this.host.claimed(botId, entry.request.notices);
				this.schedule();
				return { botId, prompt: paradisBotWakePrompt(entry.request.notices) };
			}
		}
		return undefined;
	}

	/** 引き受けたウィンドウが起こし終えた。 */
	finish(wakeId: string, outcome: ParadisBotWakeOutcome): void {
		for (const [botId, entry] of this.pending) {
			if (entry.request?.wakeId !== wakeId || !entry.request.claimed) {
				continue;
			}
			const request = entry.request;
			entry.request = undefined;
			const now = this.host.now();
			if (outcome !== 'done') {
				// 起こせなかった: 引き受けたときに立てた深さを、その前の値へ戻す
				this.restoreDepth(botId, request.setDepth, request.previousDepth);
			}
			if (outcome === 'done') {
				this.spent.set(botId, paradisBotWakeSpend(this.spent.get(botId) ?? [], now));
				entry.attempts = 0;
				entry.notBefore = now + PARADIS_BOT_WAKE_LIMITS.gatherMs;
			} else if (outcome === 'wait') {
				// 前の会話のペインが現れるのを待つ（起動し直してから 2 分で必ず解ける）。回数に数えず、続きの起こし直しも戻す
				for (const notice of request.notices) {
					entry.notices = paradisBotWakeAddNotice(entry.notices, notice);
				}
				entry.notBefore = now + PARADIS_BOT_WAKE_LIMITS.retryMs;
			} else if (outcome === 'retry' && entry.attempts + 1 < PARADIS_BOT_WAKE_LIMITS.attempts) {
				// 送れなかった分を戻す（続きの起こし直しは、もう印を消したので戻さない。会話は眠ったまま話しかければ続く）
				entry.attempts++;
				for (const notice of request.notices) {
					if (notice.kind !== 'resume') {
						entry.notices = paradisBotWakeAddNotice(entry.notices, notice);
					}
				}
				entry.notBefore = now + PARADIS_BOT_WAKE_LIMITS.retryMs;
			} else {
				this.logService.info(`[ParadisBots] gave up waking a bot (${outcome})`);
				entry.attempts = 0;
			}
			if (entry.notices.length === 0) {
				this.pending.delete(botId);
			}
			this.tick();
			return;
		}
	}

	/** Bot の様子が変わった・時刻が来た。送れる Bot へ依頼を出す。 */
	tick(): void {
		const now = this.host.now();
		for (const [botId, entry] of [...this.pending]) {
			if (entry.request !== undefined) {
				// 引き受けが無い・引き受けたまま返事が無い: 外して試し直す
				if (now - entry.request.at >= PARADIS_BOT_WAKE_LIMITS.claimMs) {
					const request = entry.request;
					entry.request = undefined;
					if (request.claimed) {
						for (const notice of request.notices) {
							if (notice.kind !== 'resume') {
								entry.notices = paradisBotWakeAddNotice(entry.notices, notice);
							}
						}
					}
					entry.attempts++;
					entry.notBefore = now + PARADIS_BOT_WAKE_LIMITS.retryMs;
					if (entry.attempts >= PARADIS_BOT_WAKE_LIMITS.attempts || entry.notices.length === 0) {
						this.pending.delete(botId);
					}
				}
				continue;
			}
			if (entry.notices.length === 0) {
				this.pending.delete(botId);
				continue;
			}
			if (entry.notBefore > now) {
				continue;
			}
			const gate = this.host.gate(botId);
			if (gate === 'drop') {
				this.pending.delete(botId);
				continue;
			}
			if (gate === 'hold') {
				continue;
			}
			const spent = this.spent.get(botId) ?? [];
			if (paradisBotWakesLeft(spent, now) === 0) {
				// 1 時間の上限: いちばん古い回が 1 時間を過ぎるまで待つ
				const oldest = Math.min(...spent.filter(at => at > now - 60 * 60_000));
				entry.notBefore = oldest + 60 * 60_000 + 1;
				continue;
			}
			const wakeId = this.host.uuid();
			entry.request = { wakeId, at: now, claimed: false, notices: entry.notices };
			this._onDidRequestWake.fire({ wakeId, botId, paneHashes: this.host.paneHashes(botId) });
		}
		this.schedule();
	}

	/** 次に見直す時刻にタイマーを掛ける。 */
	private schedule(): void {
		const now = this.host.now();
		let next: number | undefined;
		for (const entry of this.pending.values()) {
			const at = entry.request !== undefined ? entry.request.at + PARADIS_BOT_WAKE_LIMITS.claimMs : entry.notBefore;
			next = next === undefined ? at : Math.min(next, at);
		}
		if (next === undefined) {
			this.timer.cancel();
			return;
		}
		this.timer.cancelAndSet(() => this.tick(), Math.max(0, next - now) + 10);
	}
}
