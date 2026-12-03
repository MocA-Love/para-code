/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スマホの Bot の画面（設計の PR 16、`bots.page.v1`）の fs の要求を受ける。`paradisMobileRequestHandlerRegistrations.ts` から
// 副作用 import する。読み書きは PC の Bot のページと同じ口（IParadisBotsService）で、設定の変更は管理の道具 update_bot と
// 同じ規則（エージェント・権限・役割は、確かめる本文を返してアプリのシートで確かめてから `confirmed: true` で送り直す）。
// 設定 `paradis.bots.enabled` がオフなら、どの要求も `code: 'disabled'` で断る。書き込みは同じ端末の同じ opId を 2 回当てない。

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { hashAsync } from '../../../../base/common/hash.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ParadisMobileOpResults } from '../../mobileRelay/common/paradisMobileOpResults.js';
import { IParadisMobileRequest, IParadisMobileRequestContext, IParadisMobileRequestHandler, registerParadisMobileRequestHandler } from '../../mobileRelay/electron-browser/paradisMobileRequestHandlers.js';
import { paradisBotChangeDetail } from '../browser/paradisBotChangeDetail.js';
import { paradisApplyBotChange, paradisBotChangeRequest } from '../common/paradisBotManageTools.js';
import { PARADIS_BOTS_OPEN_COMMAND } from '../common/paradisBotsBandModel.js';
import { IParadisBotsService, PARADIS_BOTS_ENABLED_SETTING } from '../common/paradisBotsApi.js';
import { paradisStructuredQuestionAnswers } from '../common/paradisBotStructuredAnswers.js';
import { PARADIS_BOTS_WAKE_FROM_PHONE_COMMAND, PARADIS_MOBILE_BOT_FILES, PARADIS_MOBILE_BOT_KINDS, PARADIS_MOBILE_BOT_LIMITS, IParadisMobileBotChatCard, paradisMobileBotChatAnswerFor, paradisMobileBotChatCard, paradisMobileBotChatKind, paradisMobileBotChatReply, paradisMobileBotId, paradisMobileBotItemPage, paradisMobileBotItemRow, paradisMobileBotOpId, paradisMobileBotSuggestion, paradisParseMobileBotChatAnswer, paradisParseMobileBotChatSend, paradisParseMobileBotItemAct, paradisParseMobileBotUpdate } from '../common/paradisBotsMobileProtocol.js';

type Handle = (services: { readonly bots: IParadisBotsService; readonly commands: ICommandService }, request: IParadisMobileRequest, context: IParadisMobileRequestContext) => Promise<void>;

/** 起こせなかった理由（paradisOpenBot の error）を、アプリが文にできる code にする。 */
function chatSendRefusal(error: string): string {
	switch (error) {
		// 会話のペインが別のウィンドウにある（要求はこのウィンドウにしか届かない。アプリはペインの行へ送り直す）
		case 'already_open': return 'other_window';
		case 'launching':
		case 'detached_alive':
		case 'previous_may_appear':
		case 'remote':
			return error;
		default:
			return 'failed';
	}
}

/** 会話の身元のトークンから作る、カードの会話の印（トークンそのものはスマホへ送らない）。 */
async function chatRef(token: string): Promise<string> {
	return (await hashAsync(`paradis-bot-chat:${token}`)).slice(0, 24);
}

/**
 * 会話ごとに、前に写しを読んだ位置（epoch と rev）。会話タブは開いている間 4 秒ごとに読み直すので、2 回目からは位置を渡して
 * 差分だけを引く（使うのは interaction と pendingQuestions で、どちらも差分の返事にも全部載る）。会話は少ないので数で区切る。
 */
const cardCursors = new Map<string, { readonly epoch: string; readonly rev: number }>();
const CARD_CURSOR_LIMIT = 32;

/** 構造化した会話が今答えを待っているカード（写しを読めなければ undefined）。 */
async function pendingCard(bots: IParadisBotsService, token: string): Promise<{ readonly card: IParadisMobileBotChatCard | undefined; readonly questions: readonly { readonly text: string; readonly options?: readonly { readonly label: string }[] }[] }> {
	const view = await bots.structuredChatSource.getAgentChat(token, cardCursors.get(token)).catch(() => undefined);
	if (view !== undefined) {
		cardCursors.delete(token);
		if (cardCursors.size >= CARD_CURSOR_LIMIT) {
			cardCursors.delete(cardCursors.keys().next().value!);
		}
		cardCursors.set(token, { epoch: view.epoch, rev: view.rev });
	}
	return { card: paradisMobileBotChatCard(view, await chatRef(token)), questions: view?.pendingQuestions ?? [] };
}

/**
 * 持ち主の発言として数える。送った後なので、数えられなくても送ったことにする（例外で終えると opId の返事が覚えられず、
 * 同じ opId の送り直しで同じ文を二重に送る）。
 */
async function noteOwnerSpoke(bots: IParadisBotsService, botId: string): Promise<void> {
	await bots.noteOwnerSpokeToBot(botId).catch(() => undefined);
}

/** 書き込みの opId ごとの返事（端末と opId の組ごとに 1 回目の返事を覚え、再送には同じ返事を返す）。 */
const opResults = new ParadisMobileOpResults();

export function refuse(context: IParadisMobileRequestContext, code: string, error: string): void {
	context.reply({ error, code });
}

/**
 * 書き込みを 1 回だけ当てる。同じ端末の同じ opId の再送には、1 回目の返事をそのまま返す（1 回目を断っていれば同じ断り、
 * 当てていれば `duplicate: true` を足した同じ返事。アプリは duplicate を受けたら読み直して確かめる）。
 */
export async function writeOnce(context: IParadisMobileRequestContext, opId: string | undefined, work: (context: IParadisMobileRequestContext) => Promise<void>): Promise<void> {
	const mobileId = context.mobileId;
	if (mobileId === undefined) {
		return refuse(context, 'forbidden', 'unknown device');
	}
	if (opId === undefined) {
		return work(context);
	}
	const reply = await opResults.run(mobileId, opId, async () => {
		let captured: object | undefined;
		await work({ ...context, reply: body => { captured ??= body; } });
		return captured ?? { error: 'no reply', code: 'failed' };
	});
	context.reply(reply);
}

/** 設定を見て、オンなら処理へ渡す（サービスの取り出しは同期の先頭だけ）。 */
export function paradisCreateMobileBotHandler(kind: string, handle: Handle): IParadisMobileRequestHandler {
	return {
		handle(accessor: ServicesAccessor, request, context) {
			if (accessor.get(IConfigurationService).getValue(PARADIS_BOTS_ENABLED_SETTING) !== true) {
				refuse(context, 'disabled', 'bots are turned off on this PC');
				return;
			}
			const services = { bots: accessor.get(IParadisBotsService), commands: accessor.get(ICommandService) };
			return handle(services, request, context).catch(error => refuse(context, 'failed', `${kind} failed: ${String(error)}`));
		},
	};
}

export const PARADIS_MOBILE_BOT_HANDLERS: Readonly<Record<string, Handle>> = {
	[PARADIS_MOBILE_BOT_KINDS.items]: async ({ bots }, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		if (botId === undefined) {
			return refuse(context, 'invalid', 'botItems needs botId');
		}
		const items = await bots.listItems({ botId, ...(typeof request.open === 'boolean' ? { open: request.open } : {}) });
		const now = Date.now();
		context.reply({ t: PARADIS_MOBILE_BOT_KINDS.items, items: items.slice(0, PARADIS_MOBILE_BOT_LIMITS.items).map(item => paradisMobileBotItemRow(item, now)) });
	},
	[PARADIS_MOBILE_BOT_KINDS.item]: async ({ bots }, request, context) => {
		const uid = paradisMobileBotId(request.uid);
		const item = uid !== undefined ? await bots.getItem(uid) : undefined;
		if (item === undefined) {
			return refuse(context, 'not_found', 'no such item');
		}
		context.reply({ t: PARADIS_MOBILE_BOT_KINDS.item, item: paradisMobileBotItemPage(item) });
	},
	[PARADIS_MOBILE_BOT_KINDS.itemAct]: async ({ bots }, request, context) => {
		const parsed = paradisParseMobileBotItemAct(request, Date.now());
		if (parsed === undefined) {
			return refuse(context, 'invalid', 'invalid botItemAct');
		}
		return writeOnce(context, parsed.opId, async context => {
			const act = parsed.act;
			const result = act.action === 'comment' ? await bots.ownerComment(parsed.uid, { text: act.text, plain: true })
				: act.action === 'done' ? await bots.ownerSetStatus(parsed.uid, 'done')
					: act.action === 'cancel' ? await bots.ownerSetStatus(parsed.uid, 'canceled')
						: await bots.ownerSnooze(parsed.uid, act.action === 'snooze' ? act.until : undefined);
			if (!result.ok) {
				return refuse(context, result.code, result.message);
			}
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.itemAct, item: paradisMobileBotItemRow(result.value, Date.now()) });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.suggestions]: async ({ bots }, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		if (botId === undefined) {
			return refuse(context, 'invalid', 'botSuggestions needs botId');
		}
		context.reply({ t: PARADIS_MOBILE_BOT_KINDS.suggestions, suggestions: (await bots.listSuggestions(botId)).map(paradisMobileBotSuggestion) });
	},
	[PARADIS_MOBILE_BOT_KINDS.suggestionAct]: async ({ bots }, request, context) => {
		const id = paradisMobileBotId(request.id);
		const opId = paradisMobileBotOpId(request.opId);
		if (id === undefined || opId === undefined || (request.action !== 'start' && request.action !== 'started' && request.action !== 'dismiss')) {
			return refuse(context, 'invalid', 'invalid botSuggestionAct');
		}
		return writeOnce(context, opId, async context => {
			// 「始める」は依頼の文を返すだけ。アプリがその Bot の会話の入力欄へ、送らずに入れ、入れられたら `started` で
			// 「始めた」にする（入れ損ねた提案は一覧に残る）
			const result = request.action === 'start' ? await bots.startSuggestion(id)
				: request.action === 'started' ? await bots.markSuggestionStarted(id)
					: await bots.dismissSuggestion(id);
			if (!result.ok) {
				return refuse(context, result.code, result.message);
			}
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.suggestionAct, suggestion: paradisMobileBotSuggestion(result.value) });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.file]: async ({ bots }, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		const path = typeof request.path === 'string' ? request.path : '';
		const file = Object.prototype.hasOwnProperty.call(PARADIS_MOBILE_BOT_FILES, path) ? PARADIS_MOBILE_BOT_FILES[path] : undefined;
		if (botId === undefined || file === undefined) {
			return refuse(context, 'invalid', 'botFile reads SOUL.md or MEMORY.md');
		}
		const current = await bots.readHomeFile(botId, path);
		if (!current.ok) {
			return refuse(context, current.code, current.message);
		}
		if (request.text === undefined) {
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.file, path, text: current.value ?? '' });
			return;
		}
		if (!file.writable || typeof request.text !== 'string' || typeof request.base !== 'string') {
			return refuse(context, 'invalid', `${path} cannot be written from the phone`);
		}
		const opId = paradisMobileBotOpId(request.opId);
		if (opId === undefined) {
			return refuse(context, 'invalid', 'writing needs opId');
		}
		const text = request.text;
		const base = request.base;
		return writeOnce(context, opId, async context => {
			// 開いた後にほかの場所（Bot 自身・PC）が書き換えていたら上書きしない
			if ((current.value ?? '') !== base) {
				context.reply({ t: PARADIS_MOBILE_BOT_KINDS.file, path, text: current.value ?? '', conflict: true });
				return;
			}
			const written = await bots.writeHomeFile(botId, path, text);
			if (!written.ok) {
				return refuse(context, written.code, written.message);
			}
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.file, path, text });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.update]: async ({ bots }, request, context) => {
		const parsed = paradisParseMobileBotUpdate(request);
		if (!parsed.ok) {
			return refuse(context, 'invalid', parsed.message);
		}
		const bot = bots.snapshot.bots.find(candidate => candidate.id === parsed.args.botId);
		if (bot === undefined) {
			return refuse(context, 'not_found', 'no such bot');
		}
		const change = paradisBotChangeRequest(bot, parsed.args);
		if (parsed.args.needsConfirmation && !parsed.confirmed) {
			// 確かめる本文は PC と同じ。アプリが自分のシートに出し、確かめたら confirmed: true で送り直す
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.update, needsConfirmation: true, detail: paradisBotChangeDetail(change), ...(change.permission !== undefined ? { permission: change.permission } : {}) });
			return;
		}
		return writeOnce(context, parsed.opId, async context => {
			const applied = await paradisApplyBotChange(bots, change);
			if (!applied.ok) {
				return refuse(context, applied.code, applied.message);
			}
			if (parsed.args.patch.paused === true) {
				await bots.requestStop(bot.id);
			}
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.update, applied: true });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.open]: async ({ bots, commands }, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		if (botId === undefined || !bots.snapshot.bots.some(bot => bot.id === botId)) {
			return refuse(context, 'not_found', 'no such bot');
		}
		return writeOnce(context, paradisMobileBotOpId(request.opId), async context => {
			// PC で開く（このウィンドウにペインがあれば前に出し、無ければ起動する。#1207 のコマンド）
			await commands.executeCommand(PARADIS_BOTS_OPEN_COMMAND, botId);
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.open, ok: true });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.chat]: async ({ bots }, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		const bot = botId !== undefined ? bots.snapshot.bots.find(candidate => candidate.id === botId) : undefined;
		if (botId === undefined || bot === undefined) {
			return refuse(context, 'not_found', 'no such bot');
		}
		// 起きていても眠っていても、構造化した会話でも、最後の会話の記録のファイルから読む（ターミナルの行が無い会話も読める）
		const [token, chatPanes, chat] = await Promise.all([bots.structuredChatToken(botId), bots.paneHashesOf(botId, 'chat'), bots.chatHistory(botId)]);
		// 構造化した会話が許可・計画の確認・質問の答えを待っていれば、そのカードも載せる（ターミナルの会話のカードはセッションの画面で答える）
		const card = token !== undefined ? (await pendingCard(bots, token)).card : undefined;
		context.reply(paradisMobileBotChatReply(paradisMobileBotChatKind(bot, token !== undefined, chatPanes.length > 0), chat, card));
	},
	[PARADIS_MOBILE_BOT_KINDS.chatAnswer]: async ({ bots }, request, context) => {
		const parsed = paradisParseMobileBotChatAnswer(request);
		if (parsed === undefined) {
			return refuse(context, 'invalid', 'invalid botChatAnswer');
		}
		if (!bots.snapshot.bots.some(candidate => candidate.id === parsed.botId)) {
			return refuse(context, 'not_found', 'no such bot');
		}
		return writeOnce(context, parsed.opId, async context => {
			// PC の窓で答えるのと同じ口へ渡す（起こさない・ペインを開かない）。今の会話の今のカードと突き合わせ、会話が終わった・
			// 替わった（前の会話が現れうる間に起こし直したなど）・PC かほかの端末で答えた後なら gone で断る。同時に 2 か所から
			// 答えても、要求を待っている会話の側が 1 回目だけを受ける
			const token = await bots.structuredChatToken(parsed.botId);
			if (token === undefined) {
				return refuse(context, 'gone', 'the chat is not waiting for this answer');
			}
			const { card, questions } = await pendingCard(bots, token);
			const check = paradisMobileBotChatAnswerFor(card, parsed);
			if (!check.ok) {
				return refuse(context, check.code, check.code === 'gone' ? 'the chat is not waiting for this answer' : 'the answer does not fit the card');
			}
			let answered: boolean;
			if (parsed.kind === 'approval') {
				answered = await bots.structuredChatSource.answerAgentChatApproval(token, parsed.id, parsed.choice).catch(() => false);
			} else {
				const record = paradisStructuredQuestionAnswers(questions, parsed.answers);
				if (record === undefined) {
					return refuse(context, 'invalid', 'the answer does not fit the card');
				}
				answered = await bots.answerStructuredChatQuestion(parsed.botId, token, parsed.id, record).catch(() => false);
			}
			if (!answered) {
				return refuse(context, 'gone', 'the chat is not waiting for this answer');
			}
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.chatAnswer, state: 'answered' });
		});
	},
	[PARADIS_MOBILE_BOT_KINDS.chatSend]: async ({ bots, commands }, request, context) => {
		const parsed = paradisParseMobileBotChatSend(request);
		if (parsed === undefined) {
			return refuse(context, 'invalid', 'invalid botChatSend');
		}
		const bot = bots.snapshot.bots.find(candidate => candidate.id === parsed.botId);
		if (bot === undefined) {
			return refuse(context, 'not_found', 'no such bot');
		}
		if (bot.paused) {
			return refuse(context, 'paused', 'the bot is paused');
		}
		return writeOnce(context, parsed.opId, async context => {
			// 構造化した会話が開いていれば、そこへ話しかける（吹き出しのエディタは開かない）
			if (await bots.structuredChatToken(parsed.botId) !== undefined) {
				if (await bots.sendStructuredChat(parsed.botId, parsed.text)) {
					await noteOwnerSpoke(bots, parsed.botId);
					context.reply({ t: PARADIS_MOBILE_BOT_KINDS.chatSend, state: 'sent' });
					return;
				}
				// 開いたままなのに送れなかった: 起こしに回ると already_open → other_window（「セッションの画面から送って」）に
				// なるが、構造化した会話にはセッションの画面が無いので、送れなかったとだけ返す。送る前に閉じたなら起こしに進む
				if (await bots.structuredChatToken(parsed.botId) !== undefined) {
					return refuse(context, 'failed', 'the structured chat did not take the message');
				}
			}
			// 会話のペインのエージェントが許可・質問の答えを待っている: 文を打つと答えの画面へ入ってしまうので送らない
			if (bot.halt?.kind === 'needsUser') {
				return refuse(context, 'needs_user', 'the bot is waiting for an answer to a permission or a question');
			}
			// このウィンドウの会話のペインへ送るか、眠っていれば続きとして起こす。PC の窓を前に出さず、スペースを切り替えず、
			// 起動したペインは今のスペースのタブにもせず裏に回す（設計の D3。Bot はどのスペースにも属さないので、開いたときに
			// 今のスペースへ出る）。生きているペインへは、今ある場所のまま送る
			const result = await commands.executeCommand<{ readonly ok: true; readonly state: string } | { readonly ok: false; readonly error: string }>(PARADIS_BOTS_WAKE_FROM_PHONE_COMMAND, parsed.botId, parsed.text);
			if (result === undefined) {
				return refuse(context, 'failed', 'the bot could not be woken in this window');
			}
			if (!result.ok) {
				return refuse(context, chatSendRefusal(result.error), result.error);
			}
			// 持ち主の発言として数える（起こし合いの深さを外す。PC のペインで打ったときの noteOwnerSpoke と同じ扱い）。
			// 裏の起動は Para Code が打つ文として数えない印の中で打つので、ここで知らせる
			await noteOwnerSpoke(bots, parsed.botId);
			context.reply({ t: PARADIS_MOBILE_BOT_KINDS.chatSend, state: result.state === 'running' ? 'sent' : 'started' });
		});
	},
};

for (const [kind, handle] of Object.entries(PARADIS_MOBILE_BOT_HANDLERS)) {
	registerParadisMobileRequestHandler('fs', kind, paradisCreateMobileBotHandler(kind, handle));
}
