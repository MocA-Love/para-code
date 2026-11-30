/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IParadisScheduledRunRequest } from '../../common/paradisScheduledRuns.js';
import { ParadisBotPatrolGateState } from '../../common/paradisScheduledRunBotPatrol.js';
import { IParadisBotTaskInput, paradisBotOnceCron, paradisBotTaskPrompt, paradisSanitizeBotTaskInput } from '../../common/paradisScheduledRunBotTask.js';
import { paradisScheduledRunDefinitionDigest } from '../../node/paradisScheduledRunsChannel.js';
import { IParadisScheduledRunsStoredState, ParadisScheduledRunsService } from '../../node/paradisScheduledRunsService.js';
import { paradisParseBotLocalTime, paradisParseBotScheduleOnceArgs } from '../../../bots/common/paradisBotTimer.js';
import { ParadisBotTimerToolProvider } from '../../../bots/node/paradisBotTimerToolProvider.js';
import type { IParadisMcpToolCallContext } from '../../../agentBrowser/common/paradisMcpToolProvider.js';
import type { IParadisBot } from '../../../bots/common/paradisBots.js';

function at(year: number, month: number, day: number, hour = 0, minute = 0): number {
	return new Date(year, month - 1, day, hour, minute).getTime();
}

const MINUTE = 60_000;

suite('ParadisScheduledRunsService: bot one-time timers', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	// 2026-11-27 は金曜日
	function setup(startAt = at(2026, 11, 27, 9, 0), initial?: IParadisScheduledRunsStoredState) {
		const state = { now: startAt, stored: initial };
		const gate = { task: 'ok' as ParadisBotPatrolGateState | undefined, bots: new Map([['b1', '天気係'], ['b2', 'ほか']]) };
		const service = disposables.add(new ParadisScheduledRunsService({
			read: async () => state.stored,
			write: async value => { state.stored = value; },
		}, { now: () => state.now }, new NullLogService(), { startTimer: false, hookEvents: disposables.add(new Emitter<never>()).event }));
		disposables.add(service.setBotPatrolGate({
			check: botId => gate.bots.has(botId) ? 'ok' : 'missing',
			botName: botId => gate.bots.get(botId),
			closeIdlePatrolPanes: () => { },
			checkTask: botId => gate.bots.has(botId) ? gate.task : 'missing',
		}));
		const requests: IParadisScheduledRunRequest[] = [];
		disposables.add(service.onDidRequestRun(request => requests.push(request)));
		return { state, gate, service, requests };
	}

	function once(atTime: number, extra?: Partial<IParadisBotTaskInput>): IParadisBotTaskInput {
		return { name: '会議', schedule: '', once: { at: atTime }, prompt: '会議の時間だと知らせて', tools: 'web', enabled: true, ...extra };
	}

	test('作る: 今から 5 分〜30 日の時刻だけ。まだ走っていないものは 1 体 5 件まで。Bot 自身は一回きりだけ作れ、「Web だけ」は有効のまま作る', async () => {
		const { service } = setup();
		await service.whenReady();
		const now = at(2026, 11, 27, 9, 0);
		const created = await service.setBotTask('b1', once(now + 30 * MINUTE));
		const tooSoon = await service.setBotTask('b1', once(now + 2 * MINUTE));
		const tooLate = await service.setBotTask('b1', once(now + 31 * 24 * 60 * MINUTE));
		for (let index = 0; index < 4; index++) {
			await service.setBotTask('b1', once(now + (60 + index) * MINUTE));
		}
		const sixth = await service.setBotTask('b1', once(now + 120 * MINUTE));
		const otherBot = await service.setBotTask('b2', once(now + 120 * MINUTE), true, { fromBot: true });
		const botRepeat = await service.setBotTask('b2', { ...once(now + 120 * MINUTE), schedule: '30 0 * * *', once: undefined }, true, { fromBot: true });
		const botReadWeb = await service.setBotTask('b2', once(now + 120 * MINUTE, { tools: 'readWeb' }), true, { fromBot: true });
		const views = await service.getBotTasks('b1');
		assert.deepStrictEqual({
			target: created.definition?.target.botTask,
			schedule: created.definition?.schedule,
			tooSoon: tooSoon.ok,
			tooLate: tooLate.ok,
			sixth: sixth.ok,
			first: [views[0].once, views[0].nextRunAt, views[0].enabled],
			fromBot: [otherBot.definition?.enabled, otherBot.definition?.createdByAgent, otherBot.definition?.agentReviewPending],
			botRepeat: botRepeat.ok,
			botReadWeb: [botReadWeb.definition?.enabled, botReadWeb.definition?.agentReviewPending],
		}, {
			target: { tools: 'web', once: { at: now + 30 * MINUTE } },
			schedule: '30 9 27 11 *',
			tooSoon: false,
			tooLate: false,
			sixth: false,
			first: [{ at: now + 30 * MINUTE }, now + 30 * MINUTE, true],
			fromBot: [true, true, undefined],
			botRepeat: false,
			botReadWeb: [false, true],
		});
	});

	test('時刻が来たら 1 回だけ頼み、済みにする（定義と記録は残り、有効にし直せない）', async () => {
		const { state, service, requests } = setup();
		await service.whenReady();
		const created = (await service.setBotTask('b1', once(at(2026, 11, 27, 9, 30)))).definition!;
		state.now = at(2026, 11, 27, 9, 20);
		service.tick();
		state.now = at(2026, 11, 27, 9, 30) + 20_000;
		service.tick();
		state.now = at(2026, 11, 27, 9, 31);
		service.tick();
		const reEnable = await service.setEnabled(created.id, true);
		const edit = await service.setBotTask('b1', { ...once(at(2026, 11, 28, 9, 0)), id: created.id });
		const views = await service.getBotTasks('b1');
		assert.deepStrictEqual({
			requested: requests.map(request => [request.run.trigger, request.run.scheduledFor, request.definition.target.botTask?.once?.done]),
			view: [views[0].enabled, views[0].once?.done, views[0].once?.runId === requests[0].run.id, views[0].activeRunId === requests[0].run.id],
			reEnable: reEnable.ok,
			edit: edit.ok,
		}, {
			requested: [['schedule', at(2026, 11, 27, 9, 30), true], ['schedule', at(2026, 11, 27, 9, 30), true]],
			view: [false, true, true, true],
			reEnable: false,
			edit: false,
		});
	});

	test('時刻を過ぎていたら: 12 時間以内なら起きた後に 1 回走らせ、それより古ければ見送って済みにする', async () => {
		const { state, service, requests } = setup();
		await service.whenReady();
		await service.setBotTask('b1', once(at(2026, 11, 27, 10, 0), { name: '遅れ' }));
		await service.setBotTask('b1', once(at(2026, 11, 27, 10, 0), { name: '古い' }));
		// 2 つ目は時刻を変えずに、12 時間より前にしておく（手で書き換えたのと同じ）
		state.now = at(2026, 11, 27, 13, 0);
		const stored = state.stored!;
		state.stored = { ...stored, definitions: stored.definitions.map(definition => definition.name === '古い' ? { ...definition, target: { ...definition.target, botTask: { tools: 'web', once: { at: at(2026, 11, 26, 20, 0) } } } } : definition) };
		const { service: reopened, requests: reopenedRequests } = setup(at(2026, 11, 27, 13, 0), state.stored);
		await reopened.whenReady();
		await reopened.flush();
		const views = await reopened.getBotTasks('b1');
		assert.deepStrictEqual({
			before: requests.length,
			requested: reopenedRequests.map(request => [request.definition.name, request.run.trigger]),
			views: views.map(view => [view.name, view.once?.done, view.lastRun?.status ?? 'none', view.lastRun?.reason ?? '']),
		}, {
			before: 0,
			requested: [['遅れ', 'catchUp']],
			views: [['遅れ', true, 'none', ''], ['古い', true, 'skipped', 'botMissed']],
		});
	});

	test('会話が開いている間は見送らずに待ち、閉じたら走らせる。アプリを閉じて開始待ちが取りやめになったら、開き直して走らせ直す', async () => {
		const { state, gate, service, requests } = setup();
		await service.whenReady();
		await service.setBotTask('b1', once(at(2026, 11, 27, 9, 30)));
		gate.task = 'busy';
		state.now = at(2026, 11, 27, 9, 30);
		service.tick();
		const whileBusy = requests.length;
		gate.task = 'ok';
		state.now = at(2026, 11, 27, 9, 40);
		service.tick();
		await service.flush();
		const { service: reopened, requests: reopenedRequests } = setup(at(2026, 11, 27, 9, 45), state.stored);
		await reopened.whenReady();
		assert.deepStrictEqual({
			whileBusy,
			requested: requests.map(request => request.run.trigger),
			reopened: reopenedRequests.map(request => request.run.trigger),
		}, { whileBusy: 0, requested: ['catchUp'], reopened: ['catchUp'] });
	});

	test('済んだタイマーは Bot ごとに 5 件まで残し、古いものから記録ごと消す', async () => {
		const { state, gate, service } = setup();
		await service.whenReady();
		// 一時停止で見送らせて、どの回もすぐ終わった記録にする
		gate.task = 'paused';
		for (let index = 0; index < 7; index++) {
			state.now = at(2026, 11, 27, 9, 0) + index * 10 * MINUTE;
			await service.setBotTask('b1', once(state.now + 5 * MINUTE, { name: `t${index}` }));
			state.now += 5 * MINUTE;
			service.tick();
		}
		await service.flush();
		const views = await service.getBotTasks('b1');
		assert.deepStrictEqual({
			names: views.map(view => view.name),
			runs: state.stored!.runs.length,
			// 消した 2 件は控えに残る（見送りの回なので 1 日の回数には数えない）
			tombstones: state.stored!.onceTombstones?.map(tombstone => [tombstone.botId, tombstone.ran]),
		}, { names: ['t2', 't3', 't4', 't5', 't6'], runs: 5, tombstones: [['b1', false], ['b1', false]] });
	});

	test('受け持つウィンドウが無い間は、予定から 12 時間まで開始待ちのまま待ち、過ぎたらウィンドウが無かったと見送る', async () => {
		const { state, service, requests } = setup();
		await service.whenReady();
		await service.setBotTask('b1', once(at(2026, 11, 27, 9, 30)));
		state.now = at(2026, 11, 27, 9, 30);
		service.tick();
		state.now = at(2026, 11, 27, 9, 45);
		service.tick();
		const waiting = (await service.getBotTasks('b1'))[0].activeRunId !== undefined;
		state.now = at(2026, 11, 27, 21, 31);
		service.tick();
		await service.flush();
		assert.deepStrictEqual({
			waiting,
			resent: requests.length,
			runs: state.stored?.runs.map(run => [run.status, run.reason]),
		}, { waiting: true, resent: 2, runs: [['skipped', 'botNoWindow']] });
	});

	test('消したタイマーの控えも数える: 24 時間に作れる数と、Bot の枠の 1 日の回数', async () => {
		const now = at(2026, 11, 27, 9, 0);
		const created = Array.from({ length: 24 }, (_, index) => ({ botId: 'b1', createdAt: now - (index + 1) * MINUTE, scheduledFor: now - index * MINUTE, ran: false }));
		const ran = Array.from({ length: 100 }, (_, index) => ({ botId: 'b2', createdAt: now - 30 * 60 * MINUTE, scheduledFor: at(2026, 11, 27, 0, 0) + index * MINUTE, ran: true }));
		const { state, service } = setup(now, { version: 1, definitions: [], runs: [], lastEvaluatedAt: {}, onceTombstones: [...created, ...ran] });
		await service.whenReady();
		const tooMany = await service.setBotTask('b1', once(now + 30 * MINUTE));
		const other = await service.setBotTask('b2', once(now + 30 * MINUTE));
		state.now = now + 30 * MINUTE;
		service.tick();
		await service.flush();
		assert.deepStrictEqual({
			tooMany: tooMany.ok,
			other: other.ok,
			runs: state.stored?.runs.map(run => [run.status, run.reason]),
		}, { tooMany: false, other: true, runs: [['skipped', 'botDailyLimit']] });
	});

	test('無効のまま時刻を過ぎたタイマーは未実行の 5 件に数えず、一覧に時刻を過ぎたと出す', async () => {
		const { state, service } = setup();
		await service.whenReady();
		const now = at(2026, 11, 27, 9, 0);
		for (let index = 0; index < 5; index++) {
			await service.setBotTask('b1', once(now + (30 + index) * MINUTE, { enabled: false }));
		}
		const whileWaiting = await service.setBotTask('b1', once(now + 60 * MINUTE));
		state.now = now + 2 * 60 * MINUTE;
		const afterPast = await service.setBotTask('b1', once(state.now + 60 * MINUTE));
		const views = await service.getBotTasks('b1');
		assert.deepStrictEqual({
			whileWaiting: whileWaiting.ok,
			afterPast: afterPast.ok,
			missed: views.map(view => view.missed === true),
		}, { whileWaiting: false, afterPast: true, missed: [true, true, true, true, true, false] });
	});

	test('指紋は一回きりの時刻も見分け、一回きりでない定義の指紋は前と同じ', async () => {
		const { service } = setup();
		await service.whenReady();
		const created = (await service.setBotTask('b1', once(at(2026, 11, 27, 10, 0)))).definition!;
		const moved = { ...created, target: { ...created.target, botTask: { tools: 'web' as const, once: { at: at(2026, 11, 27, 11, 0) } } } };
		const plain = { ...created, target: { ...created.target, botTask: { tools: 'web' as const } } };
		const { once: _once, ...withoutOnce } = created.target.botTask!;
		assert.deepStrictEqual([
			paradisScheduledRunDefinitionDigest(created) !== paradisScheduledRunDefinitionDigest(moved),
			paradisScheduledRunDefinitionDigest(plain) === paradisScheduledRunDefinitionDigest({ ...created, target: { ...created.target, botTask: withoutOnce } }),
		], [true, true]);
	});
});

suite('Paradis bot one-time timers: rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('入力の検め: 時刻は分の頭へ切り上げ、式は時刻から作る。読めない時刻は断る', () => {
		const base = { name: 'x', schedule: '', prompt: 'p', tools: 'web', enabled: true };
		assert.deepStrictEqual([
			paradisSanitizeBotTaskInput({ ...base, once: { at: at(2026, 12, 1, 14, 29) + 10_000 } }),
			paradisSanitizeBotTaskInput({ ...base, once: { at: 'soon' } }),
			paradisBotOnceCron(at(2026, 1, 5, 7, 3)),
		], [
			{ name: 'x', schedule: '30 14 1 12 *', once: { at: at(2026, 12, 1, 14, 30) }, prompt: 'p', tools: 'web', enabled: true },
			undefined,
			'3 7 5 1 *',
		]);
	});

	test('道具の引数: 分数か日時のどちらか 1 つ。日時はローカル時刻として読み、無い日付は断る', () => {
		const now = at(2026, 11, 27, 9, 0);
		const value = (args: unknown) => {
			const parsed = paradisParseBotScheduleOnceArgs(args, now);
			return parsed.ok ? parsed.value.at : 'error';
		};
		assert.deepStrictEqual([
			value({ request: 'r', minutes_from_now: 30 }),
			value({ request: 'r', at: '2026-12-01T14:30' }),
			value({ request: 'r', minutes_from_now: 3 }),
			value({ request: 'r', minutes_from_now: 30, at: '2026-12-01T14:30' }),
			value({ request: 'r' }),
			value({ request: '', minutes_from_now: 30 }),
			paradisParseBotLocalTime('2026-02-30T10:00'),
			paradisParseBotLocalTime('2026-12-01T05:30Z'),
		], [now + 30 * MINUTE, at(2026, 12, 1, 14, 30), 'error', 'error', 'error', 'error', undefined, Date.UTC(2026, 11, 1, 5, 30)]);
	});

	test('指示文: 一回きりは「一回きりのタイマー」として頼む', () => {
		assert.deepStrictEqual([
			paradisBotTaskPrompt('会議', 'p', 'web', true).includes('one-time timer "会議"'),
			paradisBotTaskPrompt('会議', 'p', 'web').includes('scheduled task "会議"'),
		], [true, true]);
	});

	test('道具: Bot の会話のペインだけで、そのペインの Bot のタイマーとして作る。Codex の Bot は「読む＋Web」で無効のまま', async () => {
		const calls: unknown[] = [];
		const bots = new Map<string, Partial<IParadisBot>>([['chat', { id: 'b1', agent: 'claude', paused: false }], ['codex', { id: 'b2', agent: 'codex', paused: false }], ['patrol', { id: 'b1', agent: 'claude' }], ['paused', { id: 'b3', agent: 'claude', paused: true }]]);
		const provider = new ParadisBotTimerToolProvider({
			ready: Promise.resolve(),
			botOfPane: token => bots.get(token) as IParadisBot | undefined,
			purposeOfPane: token => token === 'patrol' ? 'patrol' : bots.has(token) ? 'chat' : undefined,
			isReadOnlyPane: token => token === 'patrol',
		}, () => true, async (botId, input) => {
			calls.push([botId, input]);
			return { ok: true, definition: { id: 't1', name: '会議', enabled: (input as { enabled: boolean }).enabled } };
		}, () => at(2026, 11, 27, 9, 0));
		const context = { classifyCaller: async () => 'pane' } as unknown as IParadisMcpToolCallContext;
		const text = (result: unknown) => JSON.parse((result as { content: { text: string }[] }).content[0].text) as Record<string, unknown>;
		const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;
		const chat = await provider.callTool('chat', 'bot_schedule_once', { request: '会議', minutes_from_now: 30 }, undefined, context);
		const codex = await provider.callTool('codex', 'bot_schedule_once', { request: '会議', at: '2026-11-27T12:00' }, undefined, context);
		const patrol = await provider.callTool('patrol', 'bot_schedule_once', { request: '会議', minutes_from_now: 30 }, undefined, context);
		const paused = await provider.callTool('paused', 'bot_schedule_once', { request: '会議', minutes_from_now: 30 }, undefined, context);
		const { now: _now, utc_offset: _offset, ...chatRest } = text(chat);
		assert.deepStrictEqual([typeof _now, typeof _offset, Object.keys(chatRest).length > 0], ['string', 'string', true]);
		assert.deepStrictEqual({
			listed: [provider.listTools('chat').length, provider.listTools('patrol').length, provider.listTools('other').length],
			chat: [text(chat).at, text(chat).enabled],
			codex: text(codex).enabled,
			refused: [isError(patrol), isError(paused)],
			calls,
		}, {
			listed: [1, 0, 0],
			chat: ['2026-11-27T09:30', true],
			codex: false,
			refused: [true, true],
			calls: [
				['b1', { name: '', schedule: '', once: { at: at(2026, 11, 27, 9, 30) }, prompt: '会議', tools: 'web', enabled: true }],
				['b2', { name: '', schedule: '', once: { at: at(2026, 11, 27, 12, 0) }, prompt: '会議', tools: 'readWeb', enabled: false }],
			],
		});
	});
});
