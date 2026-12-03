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
import type { IParadisAgentApprovalChoice, IParadisAgentChatMessage, IParadisAgentChatView } from '../../agentChat/common/paradisAgentChat.js';
import type { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';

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
	/** 構造化した会話の許可・計画の確認・質問のカードに答える（`bots.chat.cards.v1`）。 */
	chatAnswer: 'botChatAnswer',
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
	/** カードの見出し・本文・選択肢の文の長さ（超えた分は切る）。 */
	cardText: 4_000,
	/** 質問のカード 1 枚の質問の数・選択肢の数。 */
	cardQuestions: 10,
	cardOptions: 20,
	/** スマホから文で答える質問の答えの長さ。 */
	answerText: 4_000,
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

/** 会話タブへ送る吹き出し 1 つ（本文のほかは表示に要る欄だけ。画像は送らない。答えを待っている質問の選択肢は返事の `card` で送る）。 */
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

/**
 * 構造化した会話が答えを待っているカード（会話の写しの今の interaction。1 度に 1 枚）。`chat` は会話の身元のトークンから作った
 * 印で、トークンそのものは送らない。要求 id は会話ごとに数え直すので、答えるときに `chat` を返してもらい、今の会話と違えば断る
 * （前の会話の同じ番号のカードへ答えを渡さない）。
 * - `approval`: 許可・計画の確認。`choices` は PC が出した選択肢そのまま（「この会話の間は許可」を出せない要求には無い）
 * - `question`: 質問（AskUserQuestion）。`id` は質問の群
 */
export type IParadisMobileBotChatCard =
	| {
		readonly kind: 'approval'; readonly chat: string; readonly id: string; readonly title?: string; readonly detail?: string;
		readonly choices: readonly IParadisAgentApprovalChoice[];
	}
	| {
		readonly kind: 'question'; readonly chat: string; readonly id: string;
		readonly questions: readonly { readonly header?: string; readonly text: string; readonly options: readonly { readonly label: string; readonly description?: string }[]; readonly multiSelect?: true }[];
	};

function cut(value: string): string {
	const limit = PARADIS_MOBILE_BOT_LIMITS.cardText;
	return value.length > limit ? value.slice(0, limit) : value;
}

/**
 * 会話の写し（構造化した会話の `getAgentChat`）から、答えを待っているカードを作る。待っていない・選択肢の無い許可（時間切れ・
 * PC でしか答えられない）・質問の中身が読めないときは undefined。伏せて答える質問（Codex の `isSecret`）は会話を持つ側が
 * カードにせずに断るので、ここへは来ない（paradisBotStructuredCodex.ts）。
 */
export function paradisMobileBotChatCard(view: Pick<IParadisAgentChatView, 'interaction' | 'pendingQuestions'> | undefined, chat: string): IParadisMobileBotChatCard | undefined {
	const interaction = view?.interaction ?? null;
	if (interaction === null) {
		return undefined;
	}
	if (interaction.kind === 'approval') {
		const choices = interaction.choices ?? [];
		if (choices.length === 0 || interaction.expired === true || interaction.answerOn === 'pc') {
			return undefined;
		}
		return {
			kind: 'approval', chat, id: interaction.id,
			...(interaction.title !== undefined ? { title: cut(interaction.title) } : {}),
			...(interaction.detail !== undefined ? { detail: cut(interaction.detail) } : {}),
			choices: choices.map(choice => ({ id: choice.id, label: cut(choice.label), tone: choice.tone })),
		};
	}
	const questions = (view?.pendingQuestions ?? []).filter(message => message.kind === 'question');
	if (questions.length === 0 || questions.length > PARADIS_MOBILE_BOT_LIMITS.cardQuestions) {
		return undefined;
	}
	return {
		kind: 'question', chat, id: interaction.id,
		questions: questions.map(question => ({
			...(question.header !== undefined ? { header: cut(question.header) } : {}),
			text: cut(question.text),
			options: (question.options ?? []).slice(0, PARADIS_MOBILE_BOT_LIMITS.cardOptions).map(option => ({ label: cut(option.label), ...(option.description !== undefined ? { description: cut(option.description) } : {}) })),
			...(question.multiSelect === true ? { multiSelect: true } : {}),
		})),
	};
}

/** botChatAnswer の要求（答えの中身の検めは {@link paradisMobileBotChatAnswerFor} で今のカードと突き合わせて行う）。 */
export type IParadisMobileBotChatAnswer = { readonly opId: string; readonly botId: string; readonly chat: string; readonly id: string } & (
	| { readonly kind: 'approval'; readonly choice: string }
	| { readonly kind: 'question'; readonly answers: readonly ParadisAgentQuestionAnswer[] }
);

function questionAnswer(value: unknown): ParadisAgentQuestionAnswer | undefined {
	if (typeof value !== 'object' || value === null) {
		return undefined;
	}
	const answer = value as Record<string, unknown>;
	const index = (candidate: unknown) => typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 0 && candidate < PARADIS_MOBILE_BOT_LIMITS.cardOptions;
	if (answer.kind === 'option' && index(answer.index)) {
		return { kind: 'option', index: answer.index as number };
	}
	if (answer.kind === 'multi' && Array.isArray(answer.indices) && answer.indices.length > 0 && answer.indices.length <= PARADIS_MOBILE_BOT_LIMITS.cardOptions && answer.indices.every(index)) {
		return { kind: 'multi', indices: [...new Set(answer.indices as number[])] };
	}
	const body = text(answer.text, PARADIS_MOBILE_BOT_LIMITS.answerText);
	if (answer.kind === 'text' && body !== undefined && body.trim().length > 0) {
		return { kind: 'text', optionCount: 0, text: body };
	}
	return undefined;
}

/** botChatAnswer の要求の形を検める。 */
export function paradisParseMobileBotChatAnswer(request: Record<string, unknown>): IParadisMobileBotChatAnswer | undefined {
	const opId = paradisMobileBotOpId(request.opId);
	const botId = paradisMobileBotId(request.botId);
	const chat = paradisMobileBotId(request.chat);
	const id = paradisMobileBotId(request.id);
	if (opId === undefined || botId === undefined || chat === undefined || id === undefined) {
		return undefined;
	}
	if (request.kind === 'approval') {
		const choice = paradisMobileBotId(request.choice);
		return choice !== undefined ? { opId, botId, chat, id, kind: 'approval', choice } : undefined;
	}
	if (request.kind === 'question' && Array.isArray(request.answers) && request.answers.length > 0 && request.answers.length <= PARADIS_MOBILE_BOT_LIMITS.cardQuestions) {
		const answers = request.answers.map(questionAnswer);
		return answers.every(answer => answer !== undefined) ? { opId, botId, chat, id, kind: 'question', answers: answers as ParadisAgentQuestionAnswer[] } : undefined;
	}
	return undefined;
}

/**
 * 答えを今のカードと突き合わせる。会話が違う（前の会話のカード）・カードが替わった・もう待っていない・PC が出していない選択肢
 * （「この会話の間は許可」を出せない要求への `always` など）・質問の数が合わないときは undefined（`gone` か `invalid` で断る）。
 */
export function paradisMobileBotChatAnswerFor(card: IParadisMobileBotChatCard | undefined, answer: IParadisMobileBotChatAnswer): { readonly ok: true } | { readonly ok: false; readonly code: 'gone' | 'invalid' } {
	if (card === undefined || card.chat !== answer.chat || card.id !== answer.id) {
		return { ok: false, code: 'gone' };
	}
	if (card.kind !== answer.kind) {
		return { ok: false, code: 'gone' };
	}
	if (answer.kind === 'approval') {
		return card.kind === 'approval' && card.choices.some(choice => choice.id === answer.choice) ? { ok: true } : { ok: false, code: 'invalid' };
	}
	// 複数選択の答えは複数選択の質問だけ（単一選択に「, 」でつないだ答えを渡さない）。選んだ番号はカードに出した選択肢の中
	const fits = card.kind === 'question' && card.questions.length === answer.answers.length && answer.answers.every((reply, index) => {
		const question = card.questions[index];
		return reply.kind === 'multi' ? question.multiSelect === true && reply.indices.every(choice => choice < question.options.length)
			: reply.kind === 'option' ? reply.index < question.options.length
				: true;
	});
	return fits ? { ok: true } : { ok: false, code: 'invalid' };
}

/** botChat の返事（会話の id・記録のパス・ペインのトークンは載せない）。考え中（thinking）の吹き出しは送らない。 */
export function paradisMobileBotChatReply(kind: ParadisMobileBotChatKind, chat: IParadisBotSleepingChat | undefined, card?: IParadisMobileBotChatCard): { readonly t: string; readonly kind: ParadisMobileBotChatKind; readonly messages: readonly IParadisMobileBotChatMessage[]; readonly truncated: boolean; readonly unreadable?: true; readonly card?: IParadisMobileBotChatCard } {
	const shown = (chat?.messages ?? []).filter(message => message.kind !== 'thinking');
	const limit = PARADIS_MOBILE_BOT_LIMITS.chatMessages;
	return {
		t: PARADIS_MOBILE_BOT_KINDS.chat,
		kind,
		messages: shown.slice(-limit).map(chatMessage),
		truncated: (chat?.truncated ?? false) || shown.length > limit,
		...(chat?.unreadable === true ? { unreadable: true } : {}),
		...(card !== undefined ? { card } : {}),
	};
}

/** botChatSend の要求。文は空白だけ・長すぎ・NUL 入りを断る（送る文はそのまま会話へ渡す）。 */
export function paradisParseMobileBotChatSend(request: Record<string, unknown>): { readonly opId: string; readonly botId: string; readonly text: string } | undefined {
	const opId = paradisMobileBotOpId(request.opId);
	const botId = paradisMobileBotId(request.botId);
	const body = text(request.text, PARADIS_MOBILE_BOT_LIMITS.sendText);
	return opId !== undefined && botId !== undefined && body !== undefined && body.trim().length > 0 ? { opId, botId, text: body } : undefined;
}
