/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スマホの Bot の画面（設計の PR 16、`bots.page.v1`）の fs の要求の形。要求の検め・応答に載せる形をここに集め、
// 単体テストで値を確かめる（モバイルは信用しない相手として扱う）。処理は electron-browser/paradisBotsMobileRequests.ts。

import { isPlainRecord } from '../../../common/paradisGuards.js';
import { IParadisBotItem, paradisBotItemWaitsForOwner } from './paradisBotItems.js';
import { IParadisBotUpdateArgs, paradisParseBotUpdateArgs } from './paradisBotManageTools.js';
import type { IParadisBotSuggestion } from './paradisBotSuggestions.js';
import type { IParadisBotSleepingChat, IParadisBotSummary } from './paradisBotsApi.js';
import type { IParadisAgentChatMessage } from '../../agentChat/common/paradisAgentChat.js';

export const PARADIS_MOBILE_BOT_KINDS = Object.freeze({
	items: 'botItems',
	item: 'botItem',
	itemAct: 'botItemAct',
	suggestions: 'botSuggestions',
	suggestionAct: 'botSuggestionAct',
	file: 'botFile',
	update: 'botUpdate',
	open: 'botOpen',
	/** 会話を読む（`bots.chat.v1`）。 */
	chat: 'botChat',
	/** 会話へ文を送る。眠っていれば PC の窓を前に出さずに裏で起こす（`bots.chat.v1`）。 */
	chatSend: 'botChatSend',
});

/**
 * スマホから送った文で Bot を起こすコマンド（登録は electron-browser/paradisBotsLaunch.contribution.ts。引数は Bot の id と文、
 * 返りは paradisOpenBot の結果）。スマホの要求の処理は Bot を開く処理を直に import せず、このコマンドで呼ぶ（import すると
 * Bot の起動の contribution のコマンドが、それを読む側の全部で登録されてしまう）。
 */
export const PARADIS_BOTS_WAKE_FROM_PHONE_COMMAND = 'paradis.bots.wakeFromPhone';

export const PARADIS_MOBILE_BOT_LIMITS = Object.freeze({
	/** 一覧で返す項目の数（台帳の 1 Bot の開いている項目の上限と同じ）。 */
	items: 200,
	/** 項目のページで返す記録の数（新しい方から）。 */
	events: 100,
	/** 送る opId の長さ。 */
	opId: 100,
	/** 会話タブへ返す吹き出しの数（新しい方から）。 */
	chatMessages: 120,
	/** 吹き出し 1 つの本文の長さ（超えた分は切って `cut` を付ける）。 */
	chatText: 6_000,
	/** スマホから送る文の長さ。 */
	sendText: 8_000,
});

/** スマホで読み書きできる専用フォルダのファイル（SOUL.md は読むだけ。役割の書き換えは botUpdate で確かめてから）。 */
export const PARADIS_MOBILE_BOT_FILES: Readonly<Record<string, { readonly writable: boolean }>> = Object.freeze({
	'SOUL.md': { writable: false },
	'MEMORY.md': { writable: true },
});

function text(value: unknown, max: number): string | undefined {
	return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0') ? value : undefined;
}

/** id・opId のような短い文字列。 */
export function paradisMobileBotId(value: unknown): string | undefined {
	return text(value, 200);
}

export function paradisMobileBotOpId(value: unknown): string | undefined {
	return text(value, PARADIS_MOBILE_BOT_LIMITS.opId);
}

/** 一覧の 1 行（項目のページは botItem で取る）。 */
export interface IParadisMobileBotItemRow {
	readonly uid: string;
	readonly number: number;
	readonly title: string;
	readonly status: string;
	/** あなたの番（Bot の問いが待っている）。答えは PR 6 の「聞く・答える」の経路で送る。 */
	readonly waits: boolean;
	readonly snoozedUntil?: number;
	readonly lastActivityAt: number;
	readonly closedAt?: number;
}

export function paradisMobileBotItemRow(item: IParadisBotItem, now: number): IParadisMobileBotItemRow {
	return {
		uid: item.uid,
		number: item.number,
		title: item.title,
		status: item.status,
		waits: paradisBotItemWaitsForOwner(item, now),
		...(item.snoozedUntil !== undefined ? { snoozedUntil: item.snoozedUntil } : {}),
		lastActivityAt: item.lastActivityAt,
		...(item.closedAt !== undefined ? { closedAt: item.closedAt } : {}),
	};
}

/** 項目のページに送る形（読んだままの値 `preserved` は送らない。記録は新しい方から上限まで）。 */
export function paradisMobileBotItemPage(item: IParadisBotItem): Omit<IParadisBotItem, 'preserved'> & { readonly locked?: true } {
	const { preserved, events, ...rest } = item;
	return {
		...rest,
		events: events.slice(-PARADIS_MOBILE_BOT_LIMITS.events),
		...(preserved !== undefined ? { locked: true } : {}),
	};
}

/** 提案の 1 行（見回りのペインのハッシュ `run` は送らない）。 */
export function paradisMobileBotSuggestion(suggestion: IParadisBotSuggestion): { readonly id: string; readonly title: string; readonly request: string; readonly state: string; readonly createdAt: number } {
	return { id: suggestion.id, title: suggestion.title, request: suggestion.request, state: suggestion.state, createdAt: suggestion.createdAt };
}

export type ParadisMobileBotItemAction =
	| { readonly action: 'comment'; readonly text: string }
	| { readonly action: 'done' | 'cancel' }
	| { readonly action: 'snooze'; readonly until: number }
	| { readonly action: 'unsnooze' };

/** botItemAct の要求。コメントは問いへの答えにしない（答えは「聞く・答える」の台帳の経路）。 */
export function paradisParseMobileBotItemAct(request: Record<string, unknown>, now: number): { readonly opId: string; readonly uid: string; readonly act: ParadisMobileBotItemAction } | undefined {
	const opId = paradisMobileBotOpId(request.opId);
	const uid = paradisMobileBotId(request.uid);
	if (opId === undefined || uid === undefined) {
		return undefined;
	}
	switch (request.action) {
		case 'comment': {
			const body = text(request.text, 8_000);
			return body !== undefined && body.trim().length > 0 ? { opId, uid, act: { action: 'comment', text: body } } : undefined;
		}
		case 'done':
		case 'cancel':
			return { opId, uid, act: { action: request.action } };
		case 'snooze':
			return typeof request.until === 'number' && Number.isFinite(request.until) && request.until > now ? { opId, uid, act: { action: 'snooze', until: request.until } } : undefined;
		case 'unsnooze':
			return { opId, uid, act: { action: 'unsnooze' } };
		default:
			return undefined;
	}
}

/**
 * botUpdate の要求を、管理の道具 update_bot と同じ変更にする（同じ検め・同じ「確かめる」規則）。`changes` の欄の名前も
 * update_bot と同じ（name・agent・permission・role・model・effort・face_color・face_shape・pinned・paused）。
 */
export function paradisParseMobileBotUpdate(request: Record<string, unknown>): { readonly ok: true; readonly args: IParadisBotUpdateArgs; readonly confirmed: boolean; readonly opId?: string } | { readonly ok: false; readonly message: string } {
	const botId = paradisMobileBotId(request.botId);
	if (botId === undefined || !isPlainRecord(request.changes) || request.changes.bot !== undefined) {
		return { ok: false, message: 'botUpdate needs botId and changes.' };
	}
	const parsed = paradisParseBotUpdateArgs({ ...request.changes, bot: botId });
	if (!parsed.ok) {
		return { ok: false, message: parsed.message };
	}
	const opId = paradisMobileBotOpId(request.opId);
	return { ok: true, args: parsed.value, confirmed: request.confirmed === true, ...(opId !== undefined ? { opId } : {}) };
}

/**
 * 会話がどこで動いているか（会話タブの文の出し分け）。
 * - `terminal`: ターミナルの会話のペインがある
 * - `structured`: 構造化した会話（吹き出しのエディタ。ターミナルの行は無い）が開いている
 * - `sleeping`: 眠っている（話しかけると続きから起きる）
 * - `none`: 会話がまだ無い・止めている（話しかけると新しく起きる。一時停止中は断る）
 */
export type ParadisMobileBotChatKind = 'terminal' | 'structured' | 'sleeping' | 'none';

export function paradisMobileBotChatKind(bot: Pick<IParadisBotSummary, 'sleeping'>, structuredOpen: boolean, chatPane: boolean): ParadisMobileBotChatKind {
	if (structuredOpen) {
		return 'structured';
	}
	// 見回り・定期実行のペインが動いていても、会話のペインが無ければ会話は眠っている（PC の帯の「眠っています・見回り中」と同じ）
	if (bot.sleeping === true) {
		return 'sleeping';
	}
	return chatPane ? 'terminal' : 'none';
}

/** 会話タブへ送る吹き出し 1 つ（本文のほかは表示に要る欄だけ。画像・質問の選択肢はカードの PR で足す）。 */
export interface IParadisMobileBotChatMessage {
	readonly rev: number;
	readonly role: IParadisAgentChatMessage['role'];
	readonly kind: IParadisAgentChatMessage['kind'];
	readonly text: string;
	readonly tool?: string;
	readonly ts?: number;
	readonly isError?: true;
	/** 本文が長くて切った。 */
	readonly cut?: true;
}

function chatMessage(message: IParadisAgentChatMessage): IParadisMobileBotChatMessage {
	const limit = PARADIS_MOBILE_BOT_LIMITS.chatText;
	return {
		rev: message.rev,
		role: message.role,
		kind: message.kind,
		text: message.text.length > limit ? message.text.slice(0, limit) : message.text,
		...(message.tool !== undefined ? { tool: message.tool } : {}),
		...(message.ts !== undefined ? { ts: message.ts } : {}),
		...(message.isError === true ? { isError: true } : {}),
		...(message.text.length > limit ? { cut: true } : {}),
	};
}

/** botChat の返事（会話の id・記録のパス・ペインのトークンは載せない）。考え中（thinking）の吹き出しは送らない。 */
export function paradisMobileBotChatReply(kind: ParadisMobileBotChatKind, chat: IParadisBotSleepingChat | undefined): { readonly t: string; readonly kind: ParadisMobileBotChatKind; readonly messages: readonly IParadisMobileBotChatMessage[]; readonly truncated: boolean; readonly unreadable?: true } {
	const shown = (chat?.messages ?? []).filter(message => message.kind !== 'thinking');
	const limit = PARADIS_MOBILE_BOT_LIMITS.chatMessages;
	return {
		t: PARADIS_MOBILE_BOT_KINDS.chat,
		kind,
		messages: shown.slice(-limit).map(chatMessage),
		truncated: (chat?.truncated ?? false) || shown.length > limit,
		...(chat?.unreadable === true ? { unreadable: true } : {}),
	};
}

/** botChatSend の要求。文は空白だけ・長すぎ・NUL 入りを断る（送る文はそのまま会話へ渡す）。 */
export function paradisParseMobileBotChatSend(request: Record<string, unknown>): { readonly opId: string; readonly botId: string; readonly text: string } | undefined {
	const opId = paradisMobileBotOpId(request.opId);
	const botId = paradisMobileBotId(request.botId);
	const body = text(request.text, PARADIS_MOBILE_BOT_LIMITS.sendText);
	return opId !== undefined && botId !== undefined && body !== undefined && body.trim().length > 0 ? { opId, botId, text: body } : undefined;
}
