// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
	BotHeldChoice,
	appendBotDraft,
	botConfirmedItemAction,
	botConfirmMessage,
	botFaceState,
	botSendConfirmedChange,
	botAskFor,
	botChatAgentMessages,
	botChatFollow,
	botChatAnswerRequest,
	botChatCardKey,
	botChatHasNewBelow,
	botChatPermissionChoiceId,
	botChatPermissionChoices,
	botChatQuestionAnswer,
	botChatQuestionMessages,
	botChatNearBottom,
	botChatPendingSeen,
	botChatPlaceLine,
	botChatSame,
	botComposerAfterSend,
	botChatSendRequest,
	botRefusalText,
	parseBotChatAnswerReply,
	parseBotChatCard,
	parseBotChatReply,
	parseBotChatSendReply,
	botItemActRequest,
	botItemGroups,
	botPaneOf,
	botSectionRows,
	botFieldChange,
	botStatusLine,
	botSuggestionActRequest,
	botUpdateRequest,
	parseBotFileReply,
	parseBotItemReply,
	parseBotItemsReply,
	parseBotSuggestionsReply,
	parseBotUpdateReply,
	parseMobileBots,
	type BotChanges,
	type MobileBot,
} from './bots.js';
import { buildChatRows } from '../session/chatRows.js';

const bot = (id: string, patch: Partial<MobileBot> = {}): MobileBot => ({
	id, name: id, agent: 'claude', faceColor: 'blue', faceShape: 'circle', paused: false, pinned: false,
	needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'idle', lastActivityAt: 0, ...patch,
});

describe('Bot の State', () => {
	test('ゴールデンの State の bots を読み、壊れた 1 件・同じ id・知らない顔は落とすか既定にする', () => {
		const golden = JSON.parse(readFileSync(new URL('../../../../protocol/test/golden/state.json', import.meta.url), 'utf8')) as { current: { bots: unknown[]; terminals: { botId?: unknown }[] } };
		const parsed = parseMobileBots([...golden.current.bots, { id: 'x' }, golden.current.bots[0], { id: 'y', name: 'Y', faceColor: 'gold', faceShape: 'star', needsYou: -2 }]);
		expect({
			parsed: parsed?.map(entry => [entry.id, entry.name, entry.faceColor, entry.faceShape, entry.needsYou, entry.pinned]),
			notArray: parseMobileBots({}),
			botId: golden.current.terminals[0]?.botId,
		}).toEqual({
			parsed: [['bot-1', 'リリース係', 'blue', 'drop', 1, true], ['y', 'Y', 'blue', 'circle', 0, false]],
			notArray: undefined,
			botId: 'bot-1',
		});
	});

	test('節の並び（ピン留めが先、一時停止中は畳む側）と様子の文、検索語', () => {
		const bots = [bot('a'), bot('b', { pinned: true }), bot('c', { paused: true, needsYou: 2 }), bot('d', { needsYou: 3 }), bot('e', { activity: 'patrolling' })];
		const rows = botSectionRows(bots, '');
		expect({
			active: rows.active.map(entry => entry.id),
			paused: rows.paused.map(entry => entry.id),
			lines: bots.map(botStatusLine),
			query: botSectionRows(bots, 'D').active.map(entry => entry.id),
		}).toEqual({
			active: ['b', 'a', 'd', 'e'],
			paused: ['c'],
			lines: ['待機中', '待機中', '一時停止中', '3 件が要対応', '見回り中'],
			query: ['d'],
		});
	});

	test('眠っている・止まっている理由（bots.status.v1）を読み、PC の帯と同じ文と顔にする。広告しない PC の顔は今までのまま', () => {
		const parsed = parseMobileBots([
			{ id: 's', name: 's', activity: 'idle', sleeping: true },
			{ id: 'sp', name: 'sp', activity: 'patrolling', sleeping: true },
			{ id: 'so', name: 'so', activity: 'stopped', sleeping: true },
			{ id: 'o', name: 'o', activity: 'stopped' },
			{ id: 'e', name: 'e', activity: 'idle', halt: { kind: 'exited', exitCode: 2 } },
			{ id: 'e0', name: 'e0', activity: 'idle', halt: { kind: 'exited', exitCode: 0 } },
			{ id: 'n', name: 'n', activity: 'idle', halt: { kind: 'notFound' } },
			{ id: 'u', name: 'u', activity: 'idle', halt: { kind: 'needsUser' } },
			{ id: 'x', name: 'x', activity: 'idle', sleeping: 'yes', halt: { kind: 'boom' } },
			{ id: 'w', name: 'w', activity: 'working', sleeping: true },
			{ id: 'a', name: 'a', activity: 'stopped', sleeping: true, needsYou: 1 },
			{ id: 'p', name: 'p', activity: 'stopped', sleeping: true, paused: true },
		]) ?? [];
		expect(parsed.map(entry => [entry.id, botStatusLine(entry), botFaceState(entry, true), botFaceState(entry, false)])).toEqual([
			['s', '眠っています', 'sleep', undefined],
			['sp', '眠っています・見回り中', 'patrol', undefined],
			['so', '眠っています', 'sleep', undefined],
			['o', '起動していません', 'off', undefined],
			['e', '終了しました（コード 2）', 'halt', undefined],
			['e0', '終了しました', 'halt', undefined],
			['n', '見つかりません', 'halt', undefined],
			['u', '操作が要ります', 'need', undefined],
			['x', '待機中', 'idle', undefined],
			['w', '作業中', 'work', undefined],
			['a', '1 件が要対応', 'ask', undefined],
			['p', '一時停止中', 'paused', undefined],
		]);
	});
});

describe('設定の変更の確認の本文', () => {
	test('権限が広がるとき、PC の本文の先頭に同じ文があれば足さず、無ければ（古い PC）先頭に足す', () => {
		const now = '権限が広がります。Bot が確認なしでできることが増えます。\n権限: 既定 → すべて許可';
		expect([
			botConfirmMessage(now, true),
			botConfirmMessage('権限: 既定 → すべて許可', true),
			botConfirmMessage('モデル: opus → sonnet', false),
		]).toEqual([
			now,
			'権限が広がります。\n\n権限: 既定 → すべて許可',
			'モデル: opus → sonnet',
		]);
	});
});

describe('Bot の項目', () => {
	test('一覧の応答を群に分け、台帳の鍵で問いを探す', () => {
		const rows = parseBotItemsReply({
			t: 'botItems', items: [
				{ uid: 'u1', number: 1, title: '答えて', status: 'needs_you', waits: true, lastActivityAt: 5 },
				{ uid: 'u2', number: 2, title: '作業', status: 'working', waits: false, lastActivityAt: 4 },
				{ uid: 'u3', number: 3, title: '予定', status: 'planned', waits: false, lastActivityAt: 3 },
				{ uid: 'u4', number: 4, title: '後で', status: 'working', waits: false, snoozedUntil: 2_000, lastActivityAt: 2 },
				{ uid: 'u5', number: 5, title: '済み', status: 'done', waits: false, lastActivityAt: 1, closedAt: 1 },
				{ uid: 'bad' },
			],
		}) ?? [];
		const groups = botItemGroups(rows, 1_000);
		expect({
			groups: Object.fromEntries(Object.entries(groups).map(([key, list]) => [key, (list as { uid: string }[]).map(row => row.uid)])),
			ask: botAskFor([{ key: 'bot:u10.3' }, { key: 'bot:u1.7' }], 'u1')?.key,
		}).toEqual({
			groups: { you: ['u1'], working: ['u2'], planned: ['u3'], snoozed: ['u4'], closed: ['u5'] },
			ask: 'bot:u1.7',
		});
	});

	test('項目のページ・提案・ファイル・設定の応答を読む', () => {
		expect({
			page: parseBotItemReply({ item: { uid: 'u1', number: 42, botId: 'b', title: 'T', status: 'needs_you', ask: { eventId: 3, questions: [] }, links: [{ kind: 'pr', ref: 'o/r#1' }, { kind: 1 }], events: [{ id: 1, kind: 'made', actor: 'bot', at: 1 }, { id: 'x' }], lastActivityAt: 1, locked: true } }),
			suggestions: parseBotSuggestionsReply({ suggestions: [{ id: 's1', title: 'T', request: 'R', state: 'open', createdAt: 1 }, { id: 's2', title: 'T', request: 'R', state: 'dismissed', createdAt: 1 }] })?.map(entry => entry.id),
			file: [parseBotFileReply({ text: 'a', conflict: true }), parseBotFileReply({ duplicate: true }), parseBotFileReply({}), parseBotFileReply({ text: 'b', conflict: true, duplicate: true })],
			update: [parseBotUpdateReply({ applied: true }), parseBotUpdateReply({ duplicate: true }), parseBotUpdateReply({ needsConfirmation: true, detail: 'D', permission: 'wider' }), parseBotUpdateReply({ needsConfirmation: true })],
		}).toEqual({
			page: { uid: 'u1', number: 42, botId: 'b', title: 'T', status: 'needs_you', waits: true, lastActivityAt: 1, askEventId: 3, links: [{ kind: 'pr', ref: 'o/r#1' }], events: [{ id: 1, kind: 'made', actor: 'bot', at: 1 }], locked: true },
			suggestions: ['s1'],
			file: [{ text: 'a', conflict: true }, 'duplicate', undefined, { text: 'b', conflict: true }],
			update: [{ kind: 'applied' }, { kind: 'applied' }, { kind: 'confirm', detail: 'D', wider: true }, undefined],
		});
	});
});

describe('Bot の要求', () => {
	// PC の検め（paradisBotsMobileProtocol.ts の paradisParseMobileBotItemAct・paradisParseMobileBotUpdate）が読む欄の名前と同じ。
	// PC のモジュールはサービスの宣言まで読み込むので、ここでは形を値で固定する（PC 側は paradisBotsMobileRequests.test.ts）
	test('項目の操作と設定の変更は、PC が受け取る欄の名前で送る', () => {
		expect({
			comment: botItemActRequest('o1', 'u1', { action: 'comment', text: 'ok' }),
			snooze: botItemActRequest('o2', 'u1', { action: 'snooze', until: 5_000 }),
			name: botUpdateRequest('o3', 'b', { name: '新しい名前' }, false),
			agent: botUpdateRequest('o4', 'b', { agent: 'codex', permission: null }, true),
		}).toEqual({
			comment: { t: 'botItemAct', opId: 'o1', uid: 'u1', action: 'comment', text: 'ok' },
			snooze: { t: 'botItemAct', opId: 'o2', uid: 'u1', action: 'snooze', until: 5_000 },
			name: { t: 'botUpdate', botId: 'b', changes: { name: '新しい名前' }, opId: 'o3' },
			agent: { t: 'botUpdate', botId: 'b', changes: { agent: 'codex', permission: null }, opId: 'o4', confirmed: true },
		});
	});

	test('設定のタブは触った欄だけを送る（名前を変えても既定でない権限は送らない）', () => {
		const current = { name: 'リリース係', agent: 'claude', permissionId: 'bypass' };
		expect([
			botFieldChange(current, { name: ' リリース係 ' }),
			botFieldChange(current, { name: '  ' }),
			botFieldChange(current, { name: '係' }),
			botFieldChange(current, { permissionId: 'bypass' }),
			botFieldChange(current, { permissionId: 'default' }),
			botFieldChange({ ...current, permissionId: undefined }, { permissionId: 'default' }),
			botFieldChange(current, { agent: 'codex' }),
			botFieldChange(current, { agent: 'claude' }),
		]).toEqual([
			undefined,
			undefined,
			{ name: '係' },
			undefined,
			{ permission: null },
			undefined,
			{ agent: 'codex', permission: null },
			undefined,
		]);
	});
});

describe('確認のシート', () => {
	// ConfirmDrawer は閉じ切ってから onConfirm を呼ぶ。表示用の state を閉じるときに消しても、控えた操作で送る
	test('「完了にする」を確かめると done を送り、取り消して閉じたら何も送らない', () => {
		const held = new BotHeldChoice<'done' | 'cancel'>();
		let sheet: 'done' | 'cancel' | undefined = 'done';
		held.hold('done');
		sheet = undefined; // onClose が先に走る
		const confirmed = botConfirmedItemAction(held);
		held.hold('cancel');
		held.take(); // 取り消して閉じた
		expect({ sheet, confirmed, afterCancel: botConfirmedItemAction(held), request: botItemActRequest('o1', 'u1', confirmed!) }).toEqual({
			sheet: undefined,
			confirmed: { action: 'done' },
			afterCancel: undefined,
			request: { t: 'botItemAct', opId: 'o1', uid: 'u1', action: 'done' },
		});
	});

	test('権限の変更を確かめると、同じ opId で confirmed: true を送り直す（名前の変更に確認を求められても捨てない）', () => {
		const held = new BotHeldChoice<{ readonly changes: BotChanges; readonly opId: string }>();
		const sent: unknown[] = [];
		const send = (changes: BotChanges, confirmed: boolean, opId: string) => sent.push(botUpdateRequest(opId, 'b', changes, confirmed));
		held.hold({ changes: { permission: 'bypass' }, opId: 'o7' });
		botSendConfirmedChange(held, send);
		held.hold({ changes: { name: '係' }, opId: 'o8' });
		botSendConfirmedChange(held, send);
		botSendConfirmedChange(held, send);
		expect(sent).toEqual([
			{ t: 'botUpdate', botId: 'b', changes: { permission: 'bypass' }, opId: 'o7', confirmed: true },
			{ t: 'botUpdate', botId: 'b', changes: { name: '係' }, opId: 'o8', confirmed: true },
		]);
	});
});

describe('Bot の会話', () => {
	test('会話タブの発言はエージェントの会話の行に写し、ツールはまとめて 1 行にする（切れた印は全文の取り寄せにしない）', () => {
		const messages = [
			{ rev: 7, role: 'tool' as const, kind: 'tool_result', text: '{ "status": "working" }' },
			{ rev: 8, role: 'assistant' as const, kind: 'tool_use', tool: 'mcp__para-browser__bot_item_update', text: '{"number":4}' },
			{ rev: 9, role: 'tool' as const, kind: 'tool_result', text: '{ "status": "done" }', isError: true as const },
			{ rev: 10, role: 'assistant' as const, kind: 'tool_use', tool: 'mcp__para-browser__bot_inbox', text: '{}' },
			{ rev: 11, role: 'tool' as const, kind: 'tool_result', text: '{ "messages": [] }' },
			{ rev: 12, role: 'assistant' as const, kind: 'text', text: '| a | b |\n|---|---|\n| 1 | 2 |', cut: true as const },
			{ rev: 13, role: 'assistant' as const, kind: 'mystery', text: '知らない種類' },
			{ rev: 14, role: 'assistant' as const, kind: 'question', text: 'どちらにしますか?' },
			{ rev: 15, role: 'assistant' as const, kind: 'tool_use', tool: 'web_search', text: '下北沢 天気' },
			{ rev: 16, role: 'tool' as const, kind: 'tool_result', text: '検索結果' },
		];
		const converted = botChatAgentMessages(messages);
		const rows = buildChatRows(converted);
		// 読み直し: 中身の同じ発言は前の写しを使い回し、変わった発言だけ作り直す
		const again = botChatAgentMessages([...messages.slice(0, 6), { ...messages[6]!, text: '書き換わった' }, ...messages.slice(7)], new Map(converted.map(message => [message.rev, message])));
		expect({
			rows: rows.map(row => row.type === 'group' ? `group ${row.msgs.map(message => message.rev).join(',')}` : row.type === 'msg' ? `msg ${row.m.rev} ${row.m.kind}` : row.type),
			web: rows.filter(row => row.type === 'web').map(row => row.type === 'web' ? row.msgs.map(message => message.rev) : []),
			cut: converted[5]?.truncated,
			error: converted[2]?.isError,
			reused: again.slice(0, 6).every((message, index) => message === converted[index]),
			rebuilt: again[6] !== converted[6] && again[6]?.text,
		}).toEqual({
			rows: ['group 7,8,9,10,11', 'msg 12 text', 'msg 13 text', 'msg 14 text', 'web'],
			cut: undefined,
			error: true,
			reused: true,
			rebuilt: '書き換わった',
			web: [[15, 16]],
		});
	});

	test('会話タブは、伸びる前に一番下に居て新しいものが来たときだけ追い、ツールの行を開いて伸びただけなら追わない', () => {
		// 一覧の高さ 500、一番下（offset 500 = 内容 1000 - 500）に居る
		const base = { followNext: false, offsetY: 500, viewHeight: 500, previousContentHeight: 1000, contentHeight: 1400, keyChanged: false, sinceFollowMs: 10_000 };
		expect([
			botChatFollow({ ...base, keyChanged: true }),
			botChatFollow(base),
			botChatFollow({ ...base, sinceFollowMs: 100 }),
			botChatFollow({ ...base, offsetY: 0, keyChanged: true }),
			botChatFollow({ ...base, offsetY: 0, followNext: true }),
		]).toEqual([
			{ follow: true, atBottom: true },
			{ follow: false, atBottom: false },
			{ follow: true, atBottom: true },
			{ follow: false, atBottom: false },
			{ follow: true, atBottom: true },
		]);
	});

	test('ペインは botId で探し、下書きは書きかけの後ろへ空行を挟んで足す', () => {
		const terminals = [{ terminalKey: 't1', id: 1, windowId: 1, rendererGeneration: 1, title: 'a' }, { terminalKey: 't2', id: 2, windowId: 1, rendererGeneration: 1, title: 'b', botId: 'b' }];
		expect({
			pane: botPaneOf(terminals, 'b')?.terminalKey,
			none: botPaneOf(terminals, 'c'),
			drafts: [appendBotDraft('', 'X'), appendBotDraft('  \n', 'X'), appendBotDraft('書きかけ\n', 'X')],
		}).toEqual({ pane: 't2', none: undefined, drafts: ['X', 'X', '書きかけ\n\nX'] });
	});

	test('提案は「始める」で文を取り、入力欄へ入れた後の started で「始めた」にする', () => {
		expect([botSuggestionActRequest('o1', 's1', 'start'), botSuggestionActRequest('o2', 's1', 'started')]).toEqual([
			{ t: 'botSuggestionAct', opId: 'o1', id: 's1', action: 'start' },
			{ t: 'botSuggestionAct', opId: 'o2', id: 's1', action: 'started' },
		]);
	});

	test('会話タブ（bots.chat.v1）: 返事を読み、読めない行と知らない種類の会話は捨て、送る要求と断りの文を作る', () => {
		const reply = parseBotChatReply({
			t: 'botChat', kind: 'sleeping', truncated: true,
			messages: [
				{ rev: 1, role: 'user', kind: 'text', text: 'おはよう', ts: 5 },
				{ rev: 2, role: 'assistant', kind: 'tool_use', tool: 'Bash', text: 'ls', isError: true, cut: true },
				{ rev: 3, role: 'system', kind: 'text', text: 'x' },
				{ rev: 'x', role: 'assistant', kind: 'text', text: 'y' },
			],
		});
		expect({
			reply,
			unknownKind: parseBotChatReply({ kind: 'elsewhere', messages: [] }),
			send: botChatSendRequest('o1', 'b1', '起きて'),
			sent: [parseBotChatSendReply({ state: 'sent' }), parseBotChatSendReply({ state: 'started', duplicate: true }), parseBotChatSendReply({ ok: true })],
			place: botChatPlaceLine('structured'),
			refusal: botRefusalText('other_window'),
		}).toEqual({
			reply: {
				kind: 'sleeping', truncated: true, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: 'おはよう', ts: 5 },
					{ rev: 2, role: 'assistant', kind: 'tool_use', tool: 'Bash', text: 'ls', isError: true, cut: true },
				],
			},
			unknownKind: undefined,
			send: { t: 'botChatSend', opId: 'o1', botId: 'b1', text: '起きて' },
			sent: ['sent', 'started', undefined],
			place: 'PC の吹き出しで動いています',
			refusal: 'PC の別のウィンドウでこの Bot のペインが開いています',
		});
	});

	test('会話タブ: 送っている間に書き足した分は残し、一番下の近くに居るときだけ追いかけ、送った印は送った後の自分の発言で外す', () => {
		const chat = { kind: 'terminal' as const, truncated: false, unreadable: false, messages: [{ rev: 4, role: 'user' as const, kind: 'text', text: '続けて' }] };
		expect({
			composer: [botComposerAfterSend('続けて', '続けて'), botComposerAfterSend('続けて\nそれと', '続けて'), botComposerAfterSend('書き直した', '続けて')],
			follow: [
				botChatNearBottom({ offsetY: 920, viewHeight: 500, contentHeight: 1500 }),
				botChatNearBottom({ offsetY: 200, viewHeight: 500, contentHeight: 1500 }),
			],
			same: [botChatSame(chat, { ...chat, messages: [...chat.messages] }), botChatSame(chat, { ...chat, messages: [...chat.messages, { rev: 5, role: 'assistant', kind: 'text', text: 'はい' }] }), botChatSame(undefined, chat)],
			// 前に同じ文を送っていても、送る前の rev 4 より後の発言でだけ外す
			seen: [botChatPendingSeen(chat.messages, 4, '続けて'), botChatPendingSeen([...chat.messages, { rev: 6, role: 'user', kind: 'text', text: '続けて' }], 4, '続けて')],
		}).toEqual({
			composer: ['', 'それと', '書き直した'],
			follow: [true, false],
			same: [true, false, false],
			seen: [false, true],
		});
	});

	test('会話タブの「新しい発言」の印は、一番下で見た発言より新しい発言が増えたときだけ', () => {
		expect([botChatHasNewBelow(10, 10), botChatHasNewBelow(10, 9), botChatHasNewBelow(10, 12), botChatHasNewBelow(undefined, undefined), botChatHasNewBelow(undefined, 3)]).toEqual([false, false, true, false, true]);
	});

	test('会話タブのカード（bots.chat.cards.v1）: 返事のカードを読み、崩れたカードは出さない。答えは会話の印とカードの id を返し、質問は番号と文だけを送る', () => {
		const approval = { kind: 'approval', chat: 'c1', id: 'toolu_1', title: 'Bash', choices: [{ id: 'yes', label: '今回だけ許可', tone: 'approve' }, { id: 'always', label: 'この会話の間は許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }] };
		const question = { kind: 'question', chat: 'c1', id: 'structured:2', questions: [{ header: '単位', text: 'どちらで?', options: [{ label: '円' }, { label: 'ドル' }] }, { text: 'どれを?', options: [{ label: 'a' }, { label: 'b' }], multiSelect: true }] };
		const parsedQuestion = parseBotChatCard(question);
		expect({
			reply: parseBotChatReply({ t: 'botChat', kind: 'structured', messages: [], truncated: false, card: approval })?.card,
			noCard: 'card' in (parseBotChatReply({ t: 'botChat', kind: 'structured', messages: [], truncated: false }) ?? {}),
			broken: [
				parseBotChatCard({ ...approval, choices: [] }),
				parseBotChatCard({ ...approval, choices: [{ id: 'yes', label: '許可', tone: 'loud' }] }),
				parseBotChatCard({ ...approval, chat: undefined }),
				parseBotChatCard({ ...question, questions: [{ text: 'q', options: [{}] }] }),
				parseBotChatCard({ kind: 'other', chat: 'c', id: 'i' }),
			],
			messages: parsedQuestion?.kind === 'question' ? botChatQuestionMessages(parsedQuestion).map(message => [message.text, message.header, message.multiSelect, message.questionGroup === botChatCardKey(parsedQuestion), message.questionIndex, message.questionCount]) : undefined,
			request: botChatAnswerRequest('op', 'bot-1', { chat: 'c1', id: 'toolu_1' }, { kind: 'approval', choice: 'always' }),
			answers: [
				botChatQuestionAnswer({ kind: 'option', index: 1 }),
				botChatQuestionAnswer({ kind: 'multi', indices: [0, 1] }),
				botChatQuestionAnswer({ kind: 'text', optionCount: 2, text: '自分で書いた答え' }),
				botChatQuestionAnswer({ kind: 'text', optionCount: 2, text: '  ' }),
				botChatQuestionAnswer({ kind: 'option', index: 0, notes: 'メモ' }),
				botChatQuestionAnswer({ kind: 'notes', notes: 'メモ' }),
			],
			replies: [parseBotChatAnswerReply({ t: 'botChatAnswer', state: 'answered' }), parseBotChatAnswerReply({ t: 'botChatAnswer' })],
			gone: botRefusalText('gone'),
			// 許可のカードの部品は候補の無い `always` を隠すので、別の id で渡して送るときに戻す
			permission: [botChatPermissionChoices(approval.choices as never).map(choice => choice.id), ['yes', '__bot:session-allow', 'no'].map(botChatPermissionChoiceId)],
			// カードが替わったら読み直した会話を置き換える（吹き出しが同じでも）
			sameWithNewCard: botChatSame(parseBotChatReply({ kind: 'structured', messages: [], truncated: false }), parseBotChatReply({ kind: 'structured', messages: [], truncated: false, card: approval })!),
		}).toEqual({
			reply: approval,
			noCard: false,
			broken: [undefined, undefined, undefined, undefined, undefined],
			messages: [['どちらで?', '単位', undefined, true, 0, 2], ['どれを?', undefined, true, true, 1, 2]],
			request: { t: 'botChatAnswer', opId: 'op', botId: 'bot-1', chat: 'c1', id: 'toolu_1', kind: 'approval', choice: 'always' },
			answers: [{ kind: 'option', index: 1 }, { kind: 'multi', indices: [0, 1] }, { kind: 'text', text: '自分で書いた答え' }, undefined, undefined, undefined],
			replies: ['answered', undefined],
			gone: 'もう答えを待っていません。PC かほかの場所で答えたか、会話が終わりました',
			permission: [['yes', '__bot:session-allow', 'no'], ['yes', 'always', 'no']],
			sameWithNewCard: false,
		});
	});
});
