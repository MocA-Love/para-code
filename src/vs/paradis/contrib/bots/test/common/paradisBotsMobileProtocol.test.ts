/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisBotItem } from '../../common/paradisBotItems.js';
import { PARADIS_MOBILE_BOT_LIMITS, paradisMobileBotChatKind, paradisMobileBotChatReply, paradisMobileBotItemPage, paradisMobileBotItemRow, paradisMobileBotSuggestion, paradisParseMobileBotChatSend, paradisParseMobileBotItemAct, paradisParseMobileBotUpdate } from '../../common/paradisBotsMobileProtocol.js';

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

	test('会話タブの返事: 考え中は送らず、新しい方から上限まで、長い本文は切って印を付ける。会話の種類は構造化 > ペイン > 眠り', () => {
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
				paradisMobileBotChatKind({ activity: 'idle' }, true),
				paradisMobileBotChatKind({ activity: 'working' }, false),
				paradisMobileBotChatKind({ activity: 'stopped', sleeping: true }, false),
				paradisMobileBotChatKind({ activity: 'stopped' }, false),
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
});
