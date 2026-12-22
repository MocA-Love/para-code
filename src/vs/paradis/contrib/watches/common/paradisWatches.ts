/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 見張りの台帳（「終わったら教えて」「30 分後に教えて」）。shared process に 1 つ置き、音声エージェント・Bot・外の CLI が
// 同じ台帳を使う。ここは型と、副作用の無い判定だけ。実体は ../node/paradisWatchesService.ts。
//
// この段で見張るのは、エージェントの状態（終わった・止まった・承認や質問を待っている）と時刻の 2 種類だけ。
// CI・PR、ボードの段、画面の文字は後の段で足す。なったときは「知らせる」だけ（今ある通知の読み上げとスマホの通知へ渡す）。
// Bot を起こす・Bot に一回きりの実行をさせる action は、Bot の側の PR で足す。

/** shared process のチャネル。 */
export const PARADIS_WATCHES_CHANNEL = 'paradisWatches';

/** 見張りを作った元。`voice` だけが音声エージェントの試験の機能に従う。 */
export type ParadisWatchOrigin = 'voice' | 'bot' | 'cli';

/** エージェントがどうなったら知らせるか。 */
export type ParadisWatchAgentEnd =
	/** 返事を終えて、人の番になった（作業の終わり） */
	| 'finished'
	/** 状態が無くなった（エージェントが終わった・ペインが閉じた） */
	| 'stopped'
	/** 承認を待っている */
	| 'permission'
	/** 質問の答えを待っている */
	| 'question';

/** 既定で見張る終わり方（「終わったら教えて」は、止まった・人を待っているも含める）。 */
export const PARADIS_WATCH_AGENT_ENDS_DEFAULT: readonly ParadisWatchAgentEnd[] = ['finished', 'stopped', 'permission', 'question'];

export type ParadisWatchTrigger =
	/** ペイン（ペインのトークン）のエージェントの状態 */
	| { readonly kind: 'agent'; readonly paneToken: string; readonly ends: readonly ParadisWatchAgentEnd[] }
	/** 時刻（`Date.now()` の値） */
	| { readonly kind: 'time'; readonly at: number };

/** なったら何をするか。この段は「知らせる」だけ（Bot の action は Bot の側で足す）。 */
export type ParadisWatchAction = { readonly kind: 'notify' };

/** 新しい見張り。 */
export interface IParadisWatchRequest {
	readonly origin: ParadisWatchOrigin;
	/** 知らせるときに読む対象の名前（「release-184 の Claude Code」）。代名詞は書かない。空なら既定の言い方 */
	readonly label: string;
	/** 知らせるときに添える一言（「30 分たちました。会議の準備」の「会議の準備」）。任意 */
	readonly note?: string;
	readonly trigger: ParadisWatchTrigger;
	readonly action: ParadisWatchAction;
	/** 期限（ミリ秒、今から）。無ければ既定。上限を超えたら上限に丸める */
	readonly expiresInMs?: number;
}

export interface IParadisWatch extends IParadisWatchRequest {
	readonly id: string;
	readonly createdAt: number;
	readonly expiresAt: number;
}

/** 見張りがなった（か、期限が切れた）。 */
export interface IParadisWatchFired {
	/** この知らせの番号（窓が 1 つだけ受け持つための印）。 */
	readonly fireId: string;
	readonly watch: IParadisWatch;
	readonly outcome: 'met' | 'expired';
	/** エージェントの見張りがなったときの、なった様子。 */
	readonly agentEnd?: ParadisWatchAgentEnd;
	/** 作ったときに、もうなっていた。 */
	readonly alreadyMet?: boolean;
	readonly at: number;
}

// ---------- 決まり（値は 1 か所にまとめる。Q717 の D12 が決まったらここだけ直す） ----------

/** 時刻の見張りの最短（ミリ秒）。知らせるだけなら 1 分、Bot を動かすものは 5 分（Bot の一回きりのタイマーと同じ）。 */
export const PARADIS_WATCH_TIME_MIN_MS: Readonly<Record<'notify' | 'bot', number>> = { notify: 60_000, bot: 5 * 60_000 };
/** 期限の既定と上限。 */
export const PARADIS_WATCH_EXPIRY_DEFAULT_MS = 24 * 60 * 60_000;
export const PARADIS_WATCH_EXPIRY_MAX_MS = 7 * 24 * 60 * 60_000;
/** 作った元ごとに、同時に持てる見張りの数。 */
export const PARADIS_WATCH_MAX_PER_ORIGIN = 20;
/** ラベルと一言の長さの上限。 */
export const PARADIS_WATCH_TEXT_MAX = 200;

/** 見張りを足せない理由。 */
export type ParadisWatchRejection = 'tooMany' | 'tooSoon' | 'tooLate' | 'invalid';

/** 要求を確かめて、台帳に置く形にする。足せなければ理由。 */
export function paradisWatchFromRequest(request: IParadisWatchRequest, id: string, now: number, pendingOfOrigin: number): IParadisWatch | ParadisWatchRejection {
	if (pendingOfOrigin >= PARADIS_WATCH_MAX_PER_ORIGIN) {
		return 'tooMany';
	}
	const label = typeof request.label === 'string' ? request.label.trim().slice(0, PARADIS_WATCH_TEXT_MAX) : '';
	const note = typeof request.note === 'string' ? request.note.trim().slice(0, PARADIS_WATCH_TEXT_MAX) : '';
	if (request.action?.kind !== 'notify' || (request.origin !== 'voice' && request.origin !== 'bot' && request.origin !== 'cli')) {
		return 'invalid';
	}
	const trigger = request.trigger;
	let expiresAt = now + Math.min(PARADIS_WATCH_EXPIRY_MAX_MS, Math.max(60_000, Number.isFinite(request.expiresInMs) ? request.expiresInMs! : PARADIS_WATCH_EXPIRY_DEFAULT_MS));
	if (trigger?.kind === 'time') {
		if (!Number.isFinite(trigger.at)) {
			return 'invalid';
		}
		if (trigger.at < now + PARADIS_WATCH_TIME_MIN_MS.notify) {
			return 'tooSoon';
		}
		if (trigger.at > now + PARADIS_WATCH_EXPIRY_MAX_MS) {
			return 'tooLate';
		}
		// 時刻の見張りは、その時刻が来るまで続ける
		expiresAt = Math.max(expiresAt, trigger.at);
	} else if (trigger?.kind === 'agent') {
		const ends = Array.isArray(trigger.ends) ? trigger.ends.filter(end => PARADIS_WATCH_AGENT_ENDS_DEFAULT.includes(end)) : [];
		if (typeof trigger.paneToken !== 'string' || trigger.paneToken.length === 0 || trigger.paneToken.length > 200 || ends.length === 0) {
			return 'invalid';
		}
		return { id, origin: request.origin, label, ...(note ? { note } : {}), trigger: { kind: 'agent', paneToken: trigger.paneToken, ends: [...new Set(ends)] }, action: { kind: 'notify' }, createdAt: now, expiresAt };
	} else {
		return 'invalid';
	}
	return { id, origin: request.origin, label, ...(note ? { note } : {}), trigger: { kind: 'time', at: trigger.at }, action: { kind: 'notify' }, createdAt: now, expiresAt };
}

/** エージェントの状態（ParadisAgentStatus と同じ値。状態が無いときは undefined）。 */
export type ParadisWatchPaneStatus = 'working' | 'permission' | 'question' | 'review' | undefined;

/** 状態から、なった様子を読む（作業中は何でもない）。 */
export function paradisWatchAgentEndOf(status: ParadisWatchPaneStatus): ParadisWatchAgentEnd | undefined {
	switch (status) {
		case 'working': return undefined;
		case 'review': return 'finished';
		case 'permission': return 'permission';
		case 'question': return 'question';
		case undefined: return 'stopped';
	}
}

/**
 * エージェントの見張りがなったか。`previous` は前に見た状態（作ったときの状態から始まる）。状態が変わって、
 * 変わった先が見張っている終わり方ならなった。作ったときにもう見張っている終わり方なら、最初の一回でなる（alreadyMet）。
 */
export function paradisWatchAgentVerdict(ends: readonly ParadisWatchAgentEnd[], previous: ParadisWatchPaneStatus | 'unseen', current: ParadisWatchPaneStatus): { readonly end: ParadisWatchAgentEnd; readonly alreadyMet: boolean } | undefined {
	const end = paradisWatchAgentEndOf(current);
	if (end === undefined || !ends.includes(end)) {
		return undefined;
	}
	if (previous === 'unseen') {
		return { end, alreadyMet: true };
	}
	return previous !== current ? { end, alreadyMet: false } : undefined;
}
