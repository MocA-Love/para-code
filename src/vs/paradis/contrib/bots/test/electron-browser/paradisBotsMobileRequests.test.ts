/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IParadisMobileRequest, IParadisMobileRequestContext } from '../../../mobileRelay/electron-browser/paradisMobileRequestHandlers.js';
import { IParadisBotSummary, IParadisBotsService, PARADIS_BOTS_ENABLED_SETTING } from '../../common/paradisBotsApi.js';
import { paradisCreateMobileBotHandler, PARADIS_MOBILE_BOT_HANDLERS } from '../../electron-browser/paradisBotsMobileRequests.js';

const BOT: IParadisBotSummary = {
	id: 'bot-1', name: 'リリース係', folder: 'release', agent: 'claude', paused: false, pinned: false, faceColor: 'blue', faceShape: 'drop',
	createdAt: 1, updatedAt: 1, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'idle', lastActivityAt: 1,
};

suite('Paradis bots mobile requests', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(enabled = true) {
		const calls: string[] = [];
		const files = new Map<string, string>([['MEMORY.md', '# Memory\n']]);
		const failUpdate = { value: false };
		const chat = { structuredToken: undefined as string | undefined, structuredSends: true, open: { ok: true, state: 'started' } as object };
		// 構造化した会話の写し（今の interaction）と、答えの口が受ける答え（1 回目だけ受ける。会話を持つ側と同じ）
		const view = { current: undefined as object | undefined, accepts: true, cursors: [] as string[] };
		const bots = {
			structuredChatSource: {
				getAgentChat: async (token: string, cursor: { epoch: string; rev: number } | undefined) => { view.cursors.push(`${token} ${cursor === undefined ? '-' : `${cursor.epoch}:${cursor.rev}`}`); return view.current; },
				answerAgentChatApproval: async (token: string, id: string, choice: string) => {
					calls.push(`approval ${token} ${id} ${choice}`);
					const accepted = view.accepts;
					view.accepts = false;
					return accepted;
				},
			},
			answerStructuredChatQuestion: async (bot: string, token: string, id: string, answers: object) => {
				calls.push(`question ${bot} ${token} ${id} ${JSON.stringify(answers)}`);
				const accepted = view.accepts;
				view.accepts = false;
				return accepted;
			},
			structuredChatToken: async () => chat.structuredToken,
			paneHashesOf: async () => ['hash'],
			sendStructuredChat: async (_bot: string, text: string) => { calls.push(`structured ${text}`); return chat.structuredSends; },
			noteOwnerSpokeToBot: async (bot: string) => { calls.push(`owner ${bot}`); },
			chatHistory: async () => ({ agent: 'claude', messages: [{ rev: 1, role: 'assistant', kind: 'text', text: '前の返事' }, { rev: 2, role: 'assistant', kind: 'thinking', text: '考え' }], truncated: false }),
			snapshot: { revision: 1, readOnly: false, bots: [BOT] },
			readHomeFile: async (_bot: string, path: string) => ({ ok: true, value: files.get(path) }),
			writeHomeFile: async (_bot: string, path: string, text: string) => { calls.push(`write ${path}`); files.set(path, text); return { ok: true, value: undefined }; },
			updateBot: async (_bot: string, patch: object) => {
				calls.push(`update ${JSON.stringify(patch)}`);
				return failUpdate.value ? { ok: false, code: 'busy', message: 'the ledger is busy' } : { ok: true, value: BOT };
			},
			requestStop: async () => { calls.push('stop'); return true; },
			startSuggestion: async (id: string) => { calls.push(`start ${id}`); return { ok: true, value: { id, botId: 'bot-1', title: 't', request: '依頼', run: 'r', state: 'open', createdAt: 1 } }; },
			markSuggestionStarted: async (id: string) => { calls.push(`started ${id}`); return { ok: true, value: { id, botId: 'bot-1', title: 't', request: '依頼', run: 'r', state: 'started', createdAt: 1 } }; },
		} as unknown as IParadisBotsService;
		const services = new Map<unknown, unknown>([
			[IConfigurationService, new TestConfigurationService({ [PARADIS_BOTS_ENABLED_SETTING]: enabled })],
			[IParadisBotsService, bots],
			// 起こすコマンド（登録は Bot の起動の contribution）は呼ばずに、渡された引数を控える
			[ICommandService, {
				executeCommand: async (id: string, ...args: unknown[]) => {
					if (id === 'paradis.bots.wakeFromPhone') {
						calls.push(`wake ${args.join(' ')}`);
						return chat.open;
					}
					calls.push(`command ${id} ${args[0]}`);
					return undefined;
				},
			}],
		]);
		const accessor = { get: (id: unknown) => services.get(id) } as unknown as ServicesAccessor;
		const replies: object[] = [];
		const context = { mobileId: 'phone', reply: (body: object) => replies.push(body) } as unknown as IParadisMobileRequestContext;
		const send = async (kind: string, body: Record<string, unknown>) => {
			await paradisCreateMobileBotHandler(kind, PARADIS_MOBILE_BOT_HANDLERS[kind]).handle(accessor, { t: kind, id: 'r', ...body } as IParadisMobileRequest, context);
		};
		return { send, replies, calls, files, failUpdate, chat, view, bots: bots as unknown as { snapshot: { bots: IParadisBotSummary[] } } };
	}

	test('設定がオフならどの要求も断る', async () => {
		const { send, replies } = setup(false);
		await send('botOpen', { botId: 'bot-1' });
		assert.deepStrictEqual(replies, [{ error: 'bots are turned off on this PC', code: 'disabled' }]);
	});

	test('権限の変更は PC と同じ本文で確かめさせ、確かめた後だけ当てる。同じ opId は 2 回当てず、1 回目と同じ返事に duplicate を足す', async () => {
		const { send, replies, calls } = setup();
		await send('botUpdate', { botId: 'bot-1', changes: { permission: 'skip-permissions' } });
		await send('botUpdate', { botId: 'bot-1', changes: { permission: 'skip-permissions' }, confirmed: true, opId: 'op-1' });
		await send('botUpdate', { botId: 'bot-1', changes: { permission: 'skip-permissions' }, confirmed: true, opId: 'op-1' });
		await send('botUpdate', { botId: 'bot-1', changes: { paused: true }, opId: 'op-2' });
		const preview = replies[0] as { needsConfirmation?: boolean; detail?: string; permission?: string };
		assert.deepStrictEqual([
			[preview.needsConfirmation, preview.permission, preview.detail?.includes('依頼'), preview.detail?.includes('skip-permissions')],
			replies.slice(1),
			calls,
		], [
			[true, 'wider', false, true],
			[{ t: 'botUpdate', applied: true }, { t: 'botUpdate', applied: true, duplicate: true }, { t: 'botUpdate', applied: true }],
			['update {"permissionId":"skip-permissions"}', 'update {"paused":true}', 'stop'],
		]);
	});

	test('記憶は開いた後に書き換わっていたら上書きせず、SOUL.md は書かせない', async () => {
		const { send, replies, calls, files } = setup();
		files.set('MEMORY.md', '# Memory\n- Bot が足した行\n');
		await send('botFile', { botId: 'bot-1', path: 'MEMORY.md', text: '自分の編集', base: '# Memory\n', opId: 'w1' });
		await send('botFile', { botId: 'bot-1', path: 'SOUL.md', text: '書き換え', base: '', opId: 'w2' });
		await send('botFile', { botId: 'bot-1', path: '../secret', opId: 'w3' });
		await send('botOpen', { botId: 'bot-1' });
		assert.deepStrictEqual([replies, calls], [[
			{ t: 'botFile', path: 'MEMORY.md', text: '# Memory\n- Bot が足した行\n', conflict: true },
			{ error: 'SOUL.md cannot be written from the phone', code: 'invalid' },
			{ error: 'botFile reads SOUL.md or MEMORY.md', code: 'invalid' },
			{ t: 'botOpen', ok: true },
		], ['command paradis.bots.open bot-1']]);
	});

	test('提案の「始める」は文を返すだけで、アプリが入力欄へ入れた後の started で「始めた」にする', async () => {
		const { send, replies, calls } = setup();
		await send('botSuggestionAct', { id: 's1', action: 'start', opId: 'a1' });
		await send('botSuggestionAct', { id: 's1', action: 'started', opId: 'a2' });
		await send('botSuggestionAct', { id: 's1', action: 'other', opId: 'a3' });
		assert.deepStrictEqual([calls, replies.map(reply => (reply as { suggestion?: { state: string }; code?: string }).suggestion?.state ?? (reply as { code?: string }).code)], [
			['start s1', 'started s1'],
			['open', 'started', 'invalid'],
		]);
	});

	test('1 回目が断られた opId の再送には、同じ断りを返して当て直さない', async () => {
		const { send, replies, calls, failUpdate } = setup();
		failUpdate.value = true;
		await send('botUpdate', { botId: 'bot-1', changes: { paused: true }, opId: 'op-fail' });
		failUpdate.value = false;
		await send('botUpdate', { botId: 'bot-1', changes: { paused: true }, opId: 'op-fail' });
		assert.deepStrictEqual([replies, calls], [
			[{ error: 'the ledger is busy', code: 'busy' }, { error: 'the ledger is busy', code: 'busy' }],
			['update {"paused":true}'],
		]);
	});

	test('会話を読む: 最後の会話を記録から読み、考え中は送らず、構造化した会話が開いていれば種類で知らせる', async () => {
		const { send, replies, chat } = setup();
		await send('botChat', { botId: 'bot-1' });
		chat.structuredToken = 'token';
		await send('botChat', { botId: 'bot-1' });
		await send('botChat', { botId: 'nobody' });
		assert.deepStrictEqual(replies, [
			{ t: 'botChat', kind: 'terminal', messages: [{ rev: 1, role: 'assistant', kind: 'text', text: '前の返事' }], truncated: false },
			{ t: 'botChat', kind: 'structured', messages: [{ rev: 1, role: 'assistant', kind: 'text', text: '前の返事' }], truncated: false },
			{ error: 'no such bot', code: 'not_found' },
		]);
	});

	test('文を送る: 構造化した会話へはそのまま送り、そうでなければ前に出さず、起動したペインを今のスペースのタブにしない裏の起動（起こすコマンド）で起こし、どちらも持ち主の発言に数える。同じ opId は 2 回送らない。別の窓のペインは other_window で断る', async () => {
		const { send, replies, calls, chat, bots } = setup();
		await send('botChatSend', { botId: 'bot-1', text: 'おはよう', opId: 's1' });
		await send('botChatSend', { botId: 'bot-1', text: 'おはよう', opId: 's1' });
		chat.open = { ok: true, state: 'running', focused: false };
		await send('botChatSend', { botId: 'bot-1', text: '続き', opId: 's2' });
		chat.structuredToken = 'token';
		await send('botChatSend', { botId: 'bot-1', text: '構造化へ', opId: 's3' });
		// 構造化した会話が送る前に閉じた: 裏で起こす経路へ進む
		chat.structuredSends = false;
		chat.structuredToken = undefined;
		chat.open = { ok: false, error: 'already_open' };
		await send('botChatSend', { botId: 'bot-1', text: '別の窓', opId: 's4' });
		await send('botChatSend', { botId: 'bot-1', text: '   ', opId: 's5' });
		// 許可・質問の答えを待っているペインへは打たない
		chat.open = { ok: true, state: 'running', focused: false };
		bots.snapshot.bots[0] = { ...BOT, halt: { kind: 'needsUser' } };
		await send('botChatSend', { botId: 'bot-1', text: '待ち', opId: 's6' });
		bots.snapshot.bots[0] = BOT;
		// 構造化した会話が開いたままなのに送れなかった: 起こしに回らず（other_window にせず）、送れなかったと返す
		chat.structuredToken = 'token';
		await send('botChatSend', { botId: 'bot-1', text: '届かない', opId: 's7' });
		chat.structuredToken = undefined;
		assert.deepStrictEqual([replies, calls], [
			[
				{ t: 'botChatSend', state: 'started' },
				{ t: 'botChatSend', state: 'started', duplicate: true },
				{ t: 'botChatSend', state: 'sent' },
				{ t: 'botChatSend', state: 'sent' },
				{ error: 'already_open', code: 'other_window' },
				{ error: 'invalid botChatSend', code: 'invalid' },
				{ error: 'the bot is waiting for an answer to a permission or a question', code: 'needs_user' },
				{ error: 'the structured chat did not take the message', code: 'failed' },
			],
			[
				'wake bot-1 おはよう', 'owner bot-1',
				'wake bot-1 続き', 'owner bot-1',
				'structured 構造化へ', 'owner bot-1',
				'wake bot-1 別の窓',
				'structured 届かない',
			],
		]);
	});

	test('カードに答える: 会話の写しの今のカードを返事に載せ（トークンは送らない。2 回目からは差分を引く）、答えは PC の窓と同じ口へ渡す。前の会話のカード・答え済み・会話が終わった・出していない選択肢は断り、同じ opId は 2 回当てない', async () => {
		const { send, replies, calls, chat, view } = setup();
		const choices = [{ id: 'yes', label: '今回だけ許可', tone: 'approve' }, { id: 'always', label: 'この会話の間は許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }];
		view.current = { epoch: 'e1', rev: 5, interaction: { kind: 'approval', id: 'toolu_1', title: 'Bash', choices } };
		// 構造化した会話が開いていなければカードは無い
		await send('botChat', { botId: 'bot-1' });
		chat.structuredToken = 'token-A';
		await send('botChat', { botId: 'bot-1' });
		const card = (replies[1] as { card: { chat: string } }).card;
		const answer = (body: object) => send('botChatAnswer', { botId: 'bot-1', chat: card.chat, id: 'toolu_1', kind: 'approval', choice: 'always', ...body });
		await answer({ opId: 'card-a1' });
		// 再送は同じ返事で、口へは 2 回渡さない
		await answer({ opId: 'card-a1' });
		// PC で先に答えた（口が受けない）
		await answer({ opId: 'card-a2' });
		await answer({ opId: 'card-a3', choice: 'maybe' });
		// 会話が替わった（同じ id でも前の会話の印）
		chat.structuredToken = 'token-B';
		view.accepts = true;
		await answer({ opId: 'card-a4' });
		chat.structuredToken = undefined;
		await answer({ opId: 'card-a5' });
		// 質問: PC の写しの質問の文で答えの組を作る
		chat.structuredToken = 'token-A';
		view.current = { epoch: 'e1', rev: 7, interaction: { kind: 'question', id: 'structured:3' }, pendingQuestions: [{ rev: 1, role: 'assistant', kind: 'question', text: 'どちらで?', options: [{ label: 'A' }, { label: 'B' }] }] };
		await send('botChatAnswer', { botId: 'bot-1', chat: card.chat, id: 'structured:3', kind: 'question', answers: [{ kind: 'option', index: 1 }], opId: 'card-q1' });
		await send('botChatAnswer', { botId: 'bot-1', chat: card.chat, id: 'structured:3', kind: 'question', answers: [{ kind: 'option', index: 5 }], opId: 'card-q2' });
		// 2 回目からは前に読んだ位置を渡して差分だけを引く
		assert.deepStrictEqual([replies.map(reply => (reply as { card?: unknown }).card ?? reply), card.chat.includes('token'), calls, view.cursors], [
			[
				{ t: 'botChat', kind: 'terminal', messages: [{ rev: 1, role: 'assistant', kind: 'text', text: '前の返事' }], truncated: false },
				{ kind: 'approval', chat: card.chat, id: 'toolu_1', title: 'Bash', choices },
				{ t: 'botChatAnswer', state: 'answered' },
				{ t: 'botChatAnswer', state: 'answered', duplicate: true },
				{ error: 'the chat is not waiting for this answer', code: 'gone' },
				{ error: 'the answer does not fit the card', code: 'invalid' },
				{ error: 'the chat is not waiting for this answer', code: 'gone' },
				{ error: 'the chat is not waiting for this answer', code: 'gone' },
				{ t: 'botChatAnswer', state: 'answered' },
				{ error: 'the answer does not fit the card', code: 'invalid' },
			],
			false,
			['approval token-A toolu_1 always', 'approval token-A toolu_1 always', 'question bot-1 token-A structured:3 {"どちらで?":"B"}'],
			['token-A -', 'token-A e1:5', 'token-A e1:5', 'token-A e1:5', 'token-B -', 'token-A e1:5', 'token-A e1:7'],
		]);
	});
});
