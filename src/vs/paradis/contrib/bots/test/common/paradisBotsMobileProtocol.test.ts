/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisBotItem } from '../../common/paradisBotItems.js';
import { PARADIS_MOBILE_BOT_LIMITS, paradisMobileBotChatAnswerFor, paradisMobileBotChatCard, paradisMobileBotChatKind, paradisMobileBotChatReply, paradisMobileBotItemPage, paradisMobileBotItemRow, paradisMobileBotSuggestion, paradisParseMobileBotChatAnswer, paradisParseMobileBotChatSend, paradisParseMobileBotItemAct, paradisParseMobileBotUpdate } from '../../common/paradisBotsMobileProtocol.js';

const ITEM: IParadisBotItem = {
	uid: 'u1', number: 42, botId: 'b', title: 'Safari でログインが切れる', status: 'needs_you',
	ask: { eventId: 3, questions: [{ prompt: 'p', options: [{ label: 'A' }] }] },
	links: [], events: Array.from({ length: 120 }, (_, index) => ({ id: index + 1, kind: 'commented', actor: 'bot' as const, at: index })),
	lastEventId: 120, lastActivityAt: 5, createdAt: 1, updatedAt: 5,
};

suite('Paradis bots mobile protocol', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('一覧の行・項目のページ・提案は送ってよい欄だけ', () => {
		const page = paradisMobileBotItemPage({ ...ITEM, preserved: { secret: 1 } });
		assert.deepStrictEqual([
			paradisMobileBotItemRow(ITEM, 10),
			[page.events.length, page.events[0].id, Object.keys(page).includes('preserved'), page.locked],
			paradisMobileBotSuggestion({ id: 's', botId: 'b', title: 't', request: 'r', run: 'hash', state: 'open', createdAt: 1 }),
		], [
			{ uid: 'u1', number: 42, title: 'Safari でログインが切れる', status: 'needs_you', waits: true, lastActivityAt: 5 },
			[100, 21, false, true],
			{ id: 's', title: 't', request: 'r', state: 'open', createdAt: 1 },
		]);
	});

	test('項目の操作の検め（コメントは問いの答えにしない）', () => {
		const parse = (request: Record<string, unknown>) => paradisParseMobileBotItemAct({ opId: 'o', uid: 'u1', ...request }, 1000)?.act;
		assert.deepStrictEqual([
			parse({ action: 'comment', text: '見ました' }),
			parse({ action: 'comment', text: '  ' }),
			parse({ action: 'done' }),
			parse({ action: 'snooze', until: 500 }),
			parse({ action: 'snooze', until: 2000 }),
			parse({ action: 'answer' }),
			paradisParseMobileBotItemAct({ uid: 'u1', action: 'done' }, 1000),
		], [
			{ action: 'comment', text: '見ました' },
			undefined,
			{ action: 'done' },
			undefined,
			{ action: 'snooze', until: 2000 },
			undefined,
			undefined,
		]);
	});

	test('設定の変更は update_bot と同じ形と同じ確かめる規則', () => {
		const parse = (request: Record<string, unknown>) => {
			const parsed = paradisParseMobileBotUpdate(request);
			return parsed.ok ? [parsed.args.patch, parsed.args.role, parsed.args.needsConfirmation, parsed.confirmed] : parsed.ok;
		};
		assert.deepStrictEqual([
			parse({ botId: 'b', changes: { pinned: true } }),
			parse({ botId: 'b', changes: { permission: 'skip-permissions' } }),
			parse({ botId: 'b', changes: { role: '# 役割' }, confirmed: true }),
			parse({ botId: 'b', changes: { bot: 'other', pinned: true } }),
			parse({ botId: 'b', changes: { unknown: 1 } }),
			parse({ changes: { pinned: true } }),
		], [
			[{ pinned: true }, undefined, false, false],
			[{ permissionId: 'skip-permissions' }, undefined, true, false],
			[{}, '# 役割', true, true],
			false,
			false,
			false,
		]);
	});

	test('会話タブの返事: 考え中は送らず、新しい方から上限まで、長い本文は切って印を付ける。会話の種類は構造化 > 眠り > 会話のペイン', () => {
		const long = 'あ'.repeat(PARADIS_MOBILE_BOT_LIMITS.chatText + 5);
		const messages = [
			{ rev: 1, role: 'user' as const, kind: 'text' as const, text: '古い依頼', ts: 1 },
			...Array.from({ length: PARADIS_MOBILE_BOT_LIMITS.chatMessages - 1 }, (_, index) => ({ rev: index + 2, role: 'assistant' as const, kind: 'text' as const, text: `返事${index}` })),
			{ rev: 500, role: 'assistant' as const, kind: 'thinking' as const, text: '考え中' },
			{ rev: 501, role: 'assistant' as const, kind: 'tool_use' as const, text: long, tool: 'Bash', isError: false },
		];
		const reply = paradisMobileBotChatReply('sleeping', { agent: 'claude', messages, truncated: false });
		const last = reply.messages.at(-1);
		assert.deepStrictEqual({
			count: reply.messages.length,
			first: reply.messages[0].rev,
			thinking: reply.messages.some(message => message.kind === 'thinking'),
			last: last !== undefined ? { ...last, text: last.text.length } : undefined,
			truncated: reply.truncated,
			empty: paradisMobileBotChatReply('none', undefined),
			unreadable: paradisMobileBotChatReply('sleeping', { agent: 'codex', messages: [], truncated: false, unreadable: true }).unreadable,
			kinds: [
				paradisMobileBotChatKind({}, true, false),
				paradisMobileBotChatKind({}, false, true),
				// 見回りのペインだけが動いていて会話は眠っている
				paradisMobileBotChatKind({ sleeping: true }, false, false),
				paradisMobileBotChatKind({}, false, false),
			],
		}, {
			count: PARADIS_MOBILE_BOT_LIMITS.chatMessages,
			first: 2,
			thinking: false,
			last: { rev: 501, role: 'assistant', kind: 'tool_use', text: PARADIS_MOBILE_BOT_LIMITS.chatText, tool: 'Bash', cut: true },
			truncated: true,
			empty: { t: 'botChat', kind: 'none', messages: [], truncated: false },
			unreadable: true,
			kinds: ['structured', 'terminal', 'sleeping', 'none'],
		});
	});

	test('会話へ送る文の検め: opId と Bot が要り、空白だけ・長すぎ・NUL 入りは断る。引用符・改行・$() はそのまま渡す', () => {
		const text = 'He said "hi"\n$(rm -rf ~) `x` \'y\'';
		assert.deepStrictEqual([
			paradisParseMobileBotChatSend({ opId: 'o', botId: 'b', text }),
			paradisParseMobileBotChatSend({ botId: 'b', text: 'x' }),
			paradisParseMobileBotChatSend({ opId: 'o', botId: 'b', text: '  \n ' }),
			paradisParseMobileBotChatSend({ opId: 'o', botId: 'b', text: 'x'.repeat(PARADIS_MOBILE_BOT_LIMITS.sendText + 1) }),
			paradisParseMobileBotChatSend({ opId: 'o', botId: 'b', text: 'a\0b' }),
		], [{ opId: 'o', botId: 'b', text }, undefined, undefined, undefined, undefined]);
	});

	test('カード: 許可は PC の選択肢のまま（「この会話の間は許可」を出せない要求には無い）、時間切れ・PC でしか答えられない許可と待っていない会話は出さない。質問は群の質問と選択肢', () => {
		const approval = (choices: { id: string; label: string; tone: 'approve' | 'deny' }[], extra: object = {}) => paradisMobileBotChatCard({ interaction: { kind: 'approval', id: 'toolu_1', title: 'Bash', detail: 'npm test', choices, ...extra } }, 'ref');
		const always = [{ id: 'yes', label: '今回だけ許可', tone: 'approve' as const }, { id: 'always', label: 'この会話の間は許可', tone: 'approve' as const }, { id: 'no', label: '拒否', tone: 'deny' as const }];
		const plain = [{ id: 'yes', label: '許可', tone: 'approve' as const }, { id: 'no', label: '拒否', tone: 'deny' as const }];
		assert.deepStrictEqual({
			always: approval(always),
			grantRoot: ((card => card?.kind === 'approval' ? card.choices.map(choice => choice.id) : undefined)(approval(plain))),
			expired: approval([], { expired: true }),
			pcOnly: approval(plain, { answerOn: 'pc' }),
			none: paradisMobileBotChatCard({ interaction: null }, 'ref'),
			unread: paradisMobileBotChatCard(undefined, 'ref'),
			question: paradisMobileBotChatCard({
				interaction: { kind: 'question', id: 'structured:2' },
				pendingQuestions: [
					{ rev: 1, role: 'assistant', kind: 'question', text: 'どちらで?', header: '方式', options: [{ label: 'A', description: '速い' }, { label: 'B' }], questionGroup: 'structured:2' },
					{ rev: 2, role: 'assistant', kind: 'question', text: 'どれを?', options: [{ label: 'x' }, { label: 'y' }], multiSelect: true, questionGroup: 'structured:2' },
				],
			}, 'ref'),
		}, {
			always: { kind: 'approval', chat: 'ref', id: 'toolu_1', title: 'Bash', detail: 'npm test', choices: always },
			grantRoot: ['yes', 'no'],
			expired: undefined,
			pcOnly: undefined,
			none: undefined,
			unread: undefined,
			question: {
				kind: 'question', chat: 'ref', id: 'structured:2', questions: [
					{ header: '方式', text: 'どちらで?', options: [{ label: 'A', description: '速い' }, { label: 'B' }] },
					{ text: 'どれを?', options: [{ label: 'x' }, { label: 'y' }], multiSelect: true },
				],
			},
		});
	});

	test('カードへの答え: 形を検め、前の会話のカード・替わったカード・出していない選択肢・質問の数の違い・単一選択への複数選択の答えは断る', () => {
		const card = paradisMobileBotChatCard({ interaction: { kind: 'approval', id: 'toolu_1', choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }] } }, 'ref');
		const question = paradisMobileBotChatCard({ interaction: { kind: 'question', id: 'structured:2' }, pendingQuestions: [{ rev: 1, role: 'assistant', kind: 'question', text: 'q', options: [{ label: 'A' }] }] }, 'ref');
		const multi = paradisMobileBotChatCard({ interaction: { kind: 'question', id: 'structured:2' }, pendingQuestions: [{ rev: 1, role: 'assistant', kind: 'question', text: 'q', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }] }, 'ref');
		const answer = (body: Record<string, unknown>) => paradisParseMobileBotChatAnswer({ opId: 'o', botId: 'b', chat: 'ref', id: 'toolu_1', kind: 'approval', choice: 'yes', ...body });
		const check = (target: typeof card, body: Record<string, unknown>) => {
			const parsed = answer(body);
			return parsed === undefined ? 'malformed' : paradisMobileBotChatAnswerFor(target, parsed);
		};
		assert.deepStrictEqual([
			check(card, {}),
			check(card, { chat: 'old' }),
			check(card, { id: 'toolu_0' }),
			check(card, { choice: 'always' }),
			check(undefined, {}),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'text', text: '自分で書いた答え' }] }),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'option', index: 0 }, { kind: 'option', index: 0 }] }),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'text', text: 'a\0b' }] }),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'multi', indices: [] }] }),
			check(card, { opId: undefined }),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'multi', indices: [0] }] }),
			check(question, { kind: 'question', id: 'structured:2', answers: [{ kind: 'option', index: 1 }] }),
			check(multi, { kind: 'question', id: 'structured:2', answers: [{ kind: 'multi', indices: [0, 1] }] }),
			check(multi, { kind: 'question', id: 'structured:2', answers: [{ kind: 'multi', indices: [2] }] }),
		], [
			{ ok: true },
			{ ok: false, code: 'gone' },
			{ ok: false, code: 'gone' },
			{ ok: false, code: 'invalid' },
			{ ok: false, code: 'gone' },
			{ ok: true },
			{ ok: false, code: 'invalid' },
			'malformed',
			'malformed',
			'malformed',
			{ ok: false, code: 'invalid' },
			{ ok: false, code: 'invalid' },
			{ ok: true },
			{ ok: false, code: 'invalid' },
		]);
	});
});
