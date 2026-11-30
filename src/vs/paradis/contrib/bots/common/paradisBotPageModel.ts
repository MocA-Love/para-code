/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot のページ（paradisBotPage.ts）の、DOM を持たない決まり。項目の群の分け方、状態と記録の名前を
// ここに集め、単体テストで値を確かめる（問いのカードは受信箱のカードそのものを使う）。

import { localize } from '../../../../nls.js';
import type { IParadisAgentChatHeaderState } from '../../agentChat/common/paradisAgentChatHeader.js';
import type { IParadisAgentChatGuide } from '../../agentChat/common/paradisAgentChat.js';
import { paradisAgentDescriptor } from '../../agentChat/common/paradisAgentDescriptor.js';
import type { IParadisBotSummary } from './paradisBotsApi.js';
import type { IParadisBotGithubView } from './paradisBotGithub.js';
import { paradisBotFaceState, paradisBotStatusLine } from './paradisBotsBandModel.js';
import { IParadisBotItem, paradisBotItemStatus, paradisBotItemWaitsForOwner, paradisIsBotItemClosed, paradisIsBotItemSnoozed } from './paradisBotItems.js';

/** ページの上のタブ。`chat` は下にある会話（チャット表示かターミナル）をそのまま見せる。 */
export type ParadisBotPageTab = 'chat' | 'items' | 'files' | 'settings';

export const PARADIS_BOT_PAGE_TABS: readonly ParadisBotPageTab[] = ['chat', 'items', 'files', 'settings'];

/** 項目の一覧の群（上から順に並べる）。 */
export interface IParadisBotItemGroups {
	/** あなたの番（Bot が問いを出して待っているもの）。 */
	readonly you: readonly IParadisBotItem[];
	/** 進行中（作業中・外の返事待ち・問いの無い Needs you）。 */
	readonly working: readonly IParadisBotItem[];
	readonly planned: readonly IParadisBotItem[];
	/** 後回し中（期限まで群から外す）。 */
	readonly snoozed: readonly IParadisBotItem[];
	/** 終了（完了と取りやめ）。 */
	readonly closed: readonly IParadisBotItem[];
}

/** 項目を群に分ける。どの群も動きの新しい順。 */
export function paradisBotItemGroups(items: readonly IParadisBotItem[], now: number): IParadisBotItemGroups {
	const sorted = [...items].sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.number - a.number);
	const you: IParadisBotItem[] = [];
	const working: IParadisBotItem[] = [];
	const planned: IParadisBotItem[] = [];
	const snoozed: IParadisBotItem[] = [];
	const closed: IParadisBotItem[] = [];
	for (const item of sorted) {
		if (paradisIsBotItemClosed(item)) {
			closed.push(item);
		} else if (paradisIsBotItemSnoozed(item, now)) {
			snoozed.push(item);
		} else if (paradisBotItemWaitsForOwner(item, now)) {
			you.push(item);
		} else if (item.status === 'planned') {
			planned.push(item);
		} else {
			working.push(item);
		}
	}
	return { you, working, planned, snoozed, closed };
}

/** 項目の状態の名前（知らない状態はそのまま）。 */
export function paradisBotItemStatusLabel(item: Pick<IParadisBotItem, 'status'>): string {
	switch (paradisBotItemStatus(item)) {
		case 'planned': return localize('paradis.botPage.status.planned', "予定");
		case 'working': return localize('paradis.botPage.status.working', "進行中");
		case 'waiting': return localize('paradis.botPage.status.waiting', "外の返事待ち");
		case 'needs_you': return localize('paradis.botPage.status.needsYou', "あなたの番");
		case 'done': return localize('paradis.botPage.status.done', "完了");
		case 'canceled': return localize('paradis.botPage.status.canceled', "取りやめ");
		default: return item.status;
	}
}

/** 記録の 1 行の文。Bot の書き込みは Bot の名前で書く。 */
export function paradisBotItemEventLabel(event: IParadisBotItem['events'][number], botName: string): string {
	const who = event.actor === 'owner' ? localize('paradis.botPage.event.owner', "あなた") : event.actor === 'bot' ? botName : localize('paradis.botPage.event.system', "Para Code");
	switch (event.kind) {
		case 'made': return localize('paradis.botPage.event.made', "{0}が作りました", who);
		case 'edited': return localize('paradis.botPage.event.edited', "{0}が書き換えました", who);
		case 'status': return localize('paradis.botPage.event.status', "{0}が「{1}」にしました", who, paradisBotItemStatusLabel({ status: event.to ?? '' }));
		case 'commented':
			if (event.skipped) {
				return localize('paradis.botPage.event.skipped', "{0}が問いを飛ばしました", who);
			}
			if (event.answers !== undefined) {
				return localize('paradis.botPage.event.answered', "{0}が答えました: {1}", who, event.text ?? '');
			}
			// Para Code が書いたコメントに添えた言葉（ほかの Bot の伝言・タスクボードの要約）も読めるようにする
			return event.actor === 'system' && event.note !== undefined
				? localize('paradis.botPage.event.commentedNote', "{0}: {1}「{2}」", who, event.text ?? '', event.note)
				: localize('paradis.botPage.event.commented', "{0}: {1}", who, event.text ?? '');
		case 'linked': return localize('paradis.botPage.event.linked', "{0}がリンクを足しました", who);
		case 'snoozed': return event.until !== undefined
			? localize('paradis.botPage.event.snoozed', "{0}が後回しにしました", who)
			: localize('paradis.botPage.event.unsnoozed', "{0}が後回しを解きました", who);
		default: return localize('paradis.botPage.event.other', "{0}: {1}", who, event.kind);
	}
}

/**
 * 帯の状態・モデル。`header` はチャット表示の見出しの値（チャット表示を見ている間だけ渡す）。見出しの状態の文があれば
 * それ（許可待ち・質問待ちは attention）、無ければ Bot の台帳の 1 行。モデルは見出しの値だけ（台帳には実際のモデルが無い）。
 * 台帳でも利用者を待っている（操作が要ります・あなたの番）なら attention にする。待ちの文は、狭い幅でも最後まで残す（#1240）。
 */
export function paradisBotStripHeader(bot: IParadisBotSummary, header: Pick<IParadisAgentChatHeaderState, 'status' | 'attention' | 'busy' | 'model'> | undefined): { readonly status: string; readonly attention: boolean; readonly busy: boolean; readonly model: string } {
	const line = paradisBotStatusLine(bot);
	const face = paradisBotFaceState(bot);
	const waiting = face === 'need' || face === 'ask';
	if (header === undefined) {
		return { status: line, attention: waiting, busy: false, model: '' };
	}
	// 見出しに文が無く台帳の 1 行を出すときは、台帳の待ちで決める
	const attention = header.status ? header.attention : header.attention || waiting;
	return { status: header.status || line, attention, busy: header.busy && !attention, model: header.model };
}

/**
 * Bot の会話のペインで、会話がまだ見つからない間にチャット表示へ出す案内（会話はいつも吹き出しで見せ、ターミナルは勝手に開かない）。
 * 止まっている理由（`halt`）があれば「ターミナルを開く」の帯を出す。`waitedLong` は、チャット表示にしてからしばらく会話が
 * 見つからない（会話の記録を読めないエージェント・起動の画面で止まっていて hook も出ない）とき。
 */
export function paradisBotChatGuide(bot: Pick<IParadisBotSummary, 'agent' | 'halt'>, waitedLong: boolean): IParadisAgentChatGuide {
	const empty = localize('paradis.botPage.chat.empty', "まだ会話はありません");
	const inTerminal = localize('paradis.botPage.chat.checkInTerminal', "ターミナルで確かめてください");
	switch (bot.halt?.kind) {
		case 'notFound':
			return { notice: empty, band: { title: localize('paradis.botPage.chat.notFound', "{0} が見つかりません", paradisAgentDescriptor(bot.agent)?.displayName ?? bot.agent), detail: inTerminal } };
		case 'exited':
			return { notice: empty, band: { title: localize('paradis.botPage.chat.exited', "エージェントは終了しました"), detail: inTerminal } };
		case 'needsUser':
			return { notice: empty, band: { title: localize('paradis.botPage.chat.needsUser', "ターミナルで操作が要ります"), detail: localize('paradis.botPage.chat.needsUserDetail', "初回設定・ログイン・許可の画面で止まっています") } };
	}
	// Claude Code は起動の hook が来なければ止まっている理由（needsUser）が付くので、ここでは出さない。Codex は起動の hook が無い
	// ので、しばらく会話が見つからなければ帯を出す（更新の案内・信頼の確認で止まっていることがある）。最初の発言まで会話の記録を
	// 作らないだけのこともあるので、入力欄は止めない（送る文は、入力欄が受け付ける状態になってから渡す）
	if (waitedLong && bot.agent !== 'claude') {
		return { notice: empty, band: { title: localize('paradis.botPage.chat.needsUser', "ターミナルで操作が要ります"), detail: localize('paradis.botPage.chat.unreadable', "会話を吹き出しで読めません。起動の画面で止まっていないか確かめてください") }, ...(bot.agent === 'codex' ? { sendable: true } : {}) };
	}
	// 会話が見つかる前でも入力欄から最初の 1 文を送れる（エージェントの入力欄の準備ができてから送る）
	return { notice: localize('paradis.botPage.chat.waking', "起こしています…"), sendable: true };
}

/**
 * 設定のタブの「GitHub を見張る」の下に出す様子（止まっている理由）。見張っていない Bot には出さない。`time` は再開の時刻を
 * 文にする（テストで固定するため渡す）。`attention` は止まっていて人の手が要るもの。
 */
export function paradisBotGithubStatusText(bot: Pick<IParadisBotSummary, 'watchGithub' | 'paused'>, view: IParadisBotGithubView | undefined, time: (at: number) => string): { readonly text: string; readonly attention: boolean } | undefined {
	if (bot.watchGithub !== true) {
		return undefined;
	}
	if (bot.paused) {
		return { text: localize('paradis.botPage.github.paused', "一時停止中は見張りません。"), attention: false };
	}
	const status = view?.status;
	switch (status?.state) {
		case 'ok': return { text: localize('paradis.botPage.github.ok', "5 分ごとに確かめています。"), attention: false };
		case 'no-gh': return { text: localize('paradis.botPage.github.noGh', "gh が見つからないため止まっています。gh を入れてから、見張りを入れ直すか Para Code を再起動してください。"), attention: true };
		case 'auth': return { text: localize('paradis.botPage.github.auth', "gh にログインしていないため止まっています。ターミナルで gh auth login を実行してから、見張りを入れ直してください。"), attention: true };
		case 'rate-limited': return { text: localize('paradis.botPage.github.rateLimited', "GitHub の枠を使い切ったため、{0} まで止まっています。", time(status.retryAt)), attention: true };
		case 'failed': return { text: localize('paradis.botPage.github.failed', "読めませんでした。{0} に読み直します。", time(status.retryAt)), attention: true };
		default: return { text: localize('paradis.botPage.github.starting', "見張りを始めています。"), attention: false };
	}
}

/**
 * 提案の依頼の文を、入力欄・ターミナルへ入れる形にする。端末を操作する制御文字（ESC の列・CR など）は落とす
 * （`ESC[201~` で貼り付けの囲いを閉じて、残りを打ち込ませない）。`multiline` が false（ターミナルが bracketed paste の
 * モードでない）なら改行を空白にする（改行が Enter になり、1 行目から実行されるため）。
 */
export function paradisBotSuggestionText(text: string, multiline: boolean): string {
	const plain = text
		.replace(/\r\n?/g, '\n')
		// CSI・OSC などのエスケープの列を丸ごと落とし、残りの制御文字（改行とタブは残す）も落とす
		.replace(/\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])?/g, '')
		.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
	return multiline ? plain : plain.replace(/\s*\n\s*/g, ' ').trim();
}

// ---- 会話の表示（吹き出し・ターミナル）の記憶 ----------------------------------------------------------

/** Bot の会話をどちらで見るか。既定は吹き出し（`chat`）。 */
export type ParadisBotConversationView = 'chat' | 'terminal';

/** Bot ごとに選んだ表示を覚えるキー（APPLICATION。どの窓でも、再起動の後も同じ表示にする）。 */
export const PARADIS_BOT_VIEWS_STORAGE_KEY = 'paradis.bots.conversationView.v1';

/** 保存した値を読む。壊れた値・知らない値は捨てる（覚えているのはターミナルを選んだ Bot だけ）。 */
export function paradisBotViewsParse(raw: string | undefined): ReadonlyMap<string, ParadisBotConversationView> {
	const views = new Map<string, ParadisBotConversationView>();
	if (raw === undefined) {
		return views;
	}
	try {
		const value: unknown = JSON.parse(raw);
		if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
			for (const [botId, view] of Object.entries(value)) {
				if (view === 'terminal') {
					views.set(botId, view);
				}
			}
		}
	} catch {
		// 壊れていれば、すべて既定（吹き出し）に戻す
	}
	return views;
}

/**
 * その Bot の表示を替えた後に保存する値。既定（吹き出し）に戻した Bot と、もういない Bot は消す（`liveBotIds`）。
 * 何も覚えていなければ undefined（キーごと消す）。
 */
export function paradisBotViewsStringify(views: ReadonlyMap<string, ParadisBotConversationView>, botId: string, view: ParadisBotConversationView, liveBotIds: readonly string[]): string | undefined {
	const live = new Set(liveBotIds);
	const next: Record<string, ParadisBotConversationView> = {};
	for (const [id, value] of views) {
		if (id !== botId && live.has(id) && value === 'terminal') {
			next[id] = value;
		}
	}
	if (view === 'terminal' && live.has(botId)) {
		next[botId] = view;
	}
	return Object.keys(next).length > 0 ? JSON.stringify(next) : undefined;
}

/**
 * その Bot の会話を構造化して起こすか（Agent SDK）。Bot の設定で選んだ Claude Code の Bot で、この版で使え（配布版は使えない。
 * Q695）、見出しでターミナルを選んでいない（{@link paradisBotLaunchShowsChat}）、呼んだ側がターミナルを頼んでいない（ターミナルへ
 * 移す・落ちて戻す）とき。
 */
export function paradisBotUsesStructuredChat(bot: { readonly structuredChat?: boolean; readonly agent: string } | undefined, available: boolean, showsChat: boolean, terminalRequested: boolean): boolean {
	return bot?.structuredChat === true && (bot.agent === 'claude' || bot.agent === 'codex') && available && showsChat && !terminalRequested;
}

/**
 * Bot を起こしたペインを吹き出しで見せるか（起こす経路の `pinChatMode` の `show`）。ターミナルを選んだ Bot だけ false で、
 * 吹き出しを選んだ Bot・選んでいない Bot・壊れた値は true。`raw` は {@link PARADIS_BOT_VIEWS_STORAGE_KEY} の保存の値。
 */
export function paradisBotLaunchShowsChat(raw: string | undefined, botId: string): boolean {
	return paradisBotViewsParse(raw).get(botId) !== 'terminal';
}
