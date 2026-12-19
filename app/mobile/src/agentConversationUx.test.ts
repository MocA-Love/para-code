// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import { appendQuickReply, findPendingQuestion, nextAttentionAgent, pinnedQuestionIndex, QUOTE_REPLY_LIMIT, quickReplyTapAction, quoteReplyText, shouldShowQuickReplies, USER_TURN_ROW } from './agentConversationUx.js';
import type { AgentChatMessage } from './store.js';

describe('shouldShowQuickReplies', () => {
	const base = { agentStatus: 'done', working: false, hasPinnedCard: false, chatReady: true, answering: false };

	it('shows chips only while the agent is finished (unreviewed or idle)', () => {
		expect(shouldShowQuickReplies(base)).toBe(true);
		expect(shouldShowQuickReplies({ ...base, agentStatus: undefined })).toBe(true);
		expect(shouldShowQuickReplies({ ...base, agentStatus: 'working' })).toBe(false);
		expect(shouldShowQuickReplies({ ...base, agentStatus: 'permission' })).toBe(false);
		expect(shouldShowQuickReplies({ ...base, agentStatus: 'question' })).toBe(false);
		// エラーで止まった直後こそ「続けて」を使う
		expect(shouldShowQuickReplies({ ...base, agentStatus: 'error' })).toBe(true);
	});

	it('hides chips while working, answering, or with a pinned card', () => {
		expect(shouldShowQuickReplies({ ...base, working: true })).toBe(false);
		expect(shouldShowQuickReplies({ ...base, hasPinnedCard: true })).toBe(false);
		expect(shouldShowQuickReplies({ ...base, chatReady: false })).toBe(false);
		expect(shouldShowQuickReplies({ ...base, answering: true })).toBe(false);
	});
});

describe('appendQuickReply', () => {
	it('fills an empty draft and appends to an existing one', () => {
		expect(appendQuickReply('', '続けて')).toBe('続けて');
		expect(appendQuickReply('  ', '続けて')).toBe('続けて');
		expect(appendQuickReply('ありがとう', '続けて')).toBe('ありがとう 続けて');
		expect(appendQuickReply('ありがとう\n', '続けて')).toBe('ありがとう\n続けて');
	});
});

describe('quickReplyTapAction', () => {
	const base = { sendOnTap: true, draft: '', attachmentCount: 0, sendBlocked: false };

	it('sends only when the setting is on and nothing else is in the composer', () => {
		expect([
			quickReplyTapAction(base),
			quickReplyTapAction({ ...base, draft: '  \n' }),
			quickReplyTapAction({ ...base, sendOnTap: false }),
			quickReplyTapAction({ ...base, draft: 'ここも' }),
			quickReplyTapAction({ ...base, attachmentCount: 1 }),
			quickReplyTapAction({ ...base, sendBlocked: true }),
		]).toEqual(['send', 'send', 'insert', 'insert', 'insert', 'insert']);
	});
});

describe('pinnedQuestionIndex', () => {
	const rows = [
		undefined,
		{ interactionId: 'q1', answered: true },
		undefined,
		{ interactionId: 'q2', answered: false },
		{ interactionId: 'q3', answered: false },
	];

	it('pins the unanswered row the PC is currently asking', () => {
		expect(pinnedQuestionIndex(rows, { kind: 'question', id: 'q2' }, 'question')).toBe(3);
		expect(pinnedQuestionIndex(rows, { kind: 'question', id: 'q1' }, 'question')).toBe(-1);
		expect(pinnedQuestionIndex(rows, { kind: 'question', id: 'missing' }, 'question')).toBe(-1);
	});

	it('pins nothing while an approval is pending', () => {
		expect(pinnedQuestionIndex(rows, { kind: 'approval', id: 'a1' }, 'permission')).toBe(-1);
	});

	it('falls back to the latest unanswered question only when no interaction arrived', () => {
		expect(pinnedQuestionIndex(rows, undefined, 'question')).toBe(4);
		expect(pinnedQuestionIndex(rows, undefined, 'done')).toBe(-1);
	});

	it('does not fall back to a question from before the last user turn', () => {
		expect(pinnedQuestionIndex([...rows, USER_TURN_ROW, undefined], undefined, 'question')).toBe(-1);
		expect(pinnedQuestionIndex([...rows, USER_TURN_ROW, { interactionId: 'q4', answered: false }], undefined, 'question')).toBe(6);
		// PC の要求があれば、その ID の質問はターンをまたいでも選ぶ
		expect(pinnedQuestionIndex([...rows, USER_TURN_ROW], { kind: 'question', id: 'q2' }, 'question')).toBe(3);
	});
});

describe('findPendingQuestion', () => {
	let rev = 0;
	const message = (kind: AgentChatMessage['kind'], extra: Partial<AgentChatMessage> = {}): AgentChatMessage => ({ rev: ++rev, role: kind === 'text' ? 'assistant' : 'tool', kind, text: `${kind}-${rev}`, ...extra });
	const old = message('question', { toolUseId: 'live:e:0', questionGroup: 'liveg:e:0' });
	const current = message('question', { toolUseId: 'live:e:1', questionGroup: 'liveg:e:1' });

	it('picks the question the PC is waiting for, not an older one that only looks unanswered', () => {
		const messages = [old, message('text', { role: 'user' }), current, message('text')];
		expect(findPendingQuestion({ messages }, 'liveg:e:1')).toBe(current);
		expect(findPendingQuestion({ messages }, 'liveg:e:0')).toBe(old);
		expect(findPendingQuestion({ messages: [old, message('text', { role: 'user' })] }, 'liveg:e:1')).toBeUndefined();
	});

	it('without the PC request, falls back only to a question after the last user turn', () => {
		expect(findPendingQuestion({ messages: [old, message('text', { role: 'user' })] })).toBeUndefined();
		expect(findPendingQuestion({ messages: [old, message('text', { role: 'user' }), current] })).toBe(current);
		expect(findPendingQuestion({ messages: [message('text', { role: 'user' }), current, message('tool_result', { toolUseId: 'live:e:1' })] })).toBeUndefined();
	});
});

describe('nextAttentionAgent', () => {
	const terminals = [
		{ terminalKey: 'a', agent: true, agentStatus: 'question' },
		{ terminalKey: 'b', agent: true, agentStatus: 'working' },
		{ terminalKey: 'c', agent: true, agentStatus: 'permission' },
		{ terminalKey: 'd', agent: false, agentStatus: 'permission' },
		{ terminalKey: 'e', agent: true, agentStatus: 'question' },
	];

	it('counts the other waiting agents and picks the next one in home order', () => {
		// 並びは c（許可待ち）→ a → e（質問）。
		expect(nextAttentionAgent(terminals, 'c')).toEqual({ count: 2, next: terminals[0] });
		expect(nextAttentionAgent(terminals, 'a')).toEqual({ count: 2, next: terminals[4] });
		expect(nextAttentionAgent(terminals, 'e')).toEqual({ count: 2, next: terminals[2] });
	});

	it('starts from the first waiting agent when the current one is not waiting', () => {
		expect(nextAttentionAgent(terminals, 'b')).toEqual({ count: 3, next: terminals[2] });
	});

	it('reports nothing when no other agent is waiting', () => {
		expect(nextAttentionAgent([terminals[2]!], 'c')).toEqual({ count: 0, next: undefined });
		expect(nextAttentionAgent(undefined, 'c')).toEqual({ count: 0, next: undefined });
	});
});

describe('quoteReplyText', () => {
	it('quotes each line and keeps the draft in front', () => {
		expect([
			quoteReplyText('', '一行目\r\n\n三行目'),
			quoteReplyText('書きかけ  ', 'ok'),
			quoteReplyText('そのまま', '   '),
		]).toStrictEqual([
			'> 一行目\n>\n> 三行目\n\n',
			'書きかけ\n\n> ok\n\n',
			'そのまま',
		]);
	});

	it('clips long messages', () => {
		const text = quoteReplyText('', 'あ'.repeat(QUOTE_REPLY_LIMIT + 5));
		expect(text).toBe(`> ${'あ'.repeat(QUOTE_REPLY_LIMIT)}…\n\n`);
	});
});
