/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IParadisMobileRequest, IParadisMobileRequestContext } from '../../../mobileRelay/electron-browser/paradisMobileRequestHandlers.js';
import type { IParadisBotTaskView } from '../../../scheduledRuns/common/paradisScheduledRunBotTask.js';
import { IParadisScheduledRunsClient } from '../../../scheduledRuns/electron-browser/paradisScheduledRunsClient.js';
import { PARADIS_BOTS_ENABLED_SETTING } from '../../common/paradisBotsApi.js';
import { paradisMobileBotRun } from '../../common/paradisBotsMobileRuns.js';
import { paradisCreateMobileBotRunHandler, PARADIS_MOBILE_BOT_RUN_HANDLERS } from '../../electron-browser/paradisBotsMobileRunRequests.js';

const NOW = 1_800_000_000_000;

const DAILY: IParadisBotTaskView = {
	id: 'task-daily', name: '毎朝のまとめ', enabled: true, cron: '0 9 * * *', prompt: '昨日マージされた PR をまとめて', tools: 'web', nextRunAt: NOW + 3_600_000,
	lastRun: { id: 'run-1', status: 'completed', finishedAt: NOW - 60_000, lastMessage: '昨日マージされた PR は 4 本です。\n#1298 は…' },
};
const TIMER: IParadisBotTaskView = {
	id: 'task-once', name: 'CI を見る', enabled: true, cron: '30 15 1 1 *', once: { at: NOW + 1_800_000 }, prompt: 'CI を見て知らせて', tools: 'web', createdByAgent: true, nextRunAt: NOW + 1_800_000,
};
const REVIEW: IParadisBotTaskView = {
	id: 'task-review', name: '依存の確認', enabled: false, cron: '0 10 * * 1', prompt: '依存を読む', tools: 'readWeb', createdByAgent: true, agentReviewPending: true,
};

suite('Paradis bots mobile scheduled runs', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(enabled = true) {
		const calls: string[] = [];
		const tasks = new Map<string, IParadisBotTaskView[]>([['bot-1', [DAILY, TIMER, REVIEW]], ['bot-2', [{ ...DAILY, id: 'task-other' }]]]);
		const refuseNext = { value: undefined as string | undefined };
		const runs = {
			getBotTasks: async (botId: string) => tasks.get(botId) ?? [],
			setEnabled: async (id: string, on: boolean) => {
				calls.push(`setEnabled ${id} ${on}`);
				if (refuseNext.value !== undefined) {
					return { ok: false, error: refuseNext.value };
				}
				tasks.set('bot-1', tasks.get('bot-1')!.map(view => view.id === id ? { ...view, enabled: on, agentReviewPending: undefined } : view));
				return { ok: true };
			},
			deleteBotTask: async (botId: string, id: string) => {
				calls.push(`delete ${botId} ${id}`);
				tasks.set(botId, (tasks.get(botId) ?? []).filter(view => view.id !== id));
				return { ok: true };
			},
			runNow: async (id: string) => { calls.push(`runNow ${id}`); return { ok: true }; },
			runBotPatrolNow: async (id: string) => { calls.push(`runBotPatrolNow ${id}`); return { ok: true }; },
		} as unknown as IParadisScheduledRunsClient;
		const services = new Map<unknown, unknown>([
			[IConfigurationService, new TestConfigurationService({ [PARADIS_BOTS_ENABLED_SETTING]: enabled })],
			[IParadisScheduledRunsClient, runs],
		]);
		const accessor = { get: (id: unknown) => services.get(id) } as unknown as ServicesAccessor;
		const replies: Record<string, unknown>[] = [];
		const context = { mobileId: 'phone', reply: (body: Record<string, unknown>) => replies.push(body) } as unknown as IParadisMobileRequestContext;
		const send = async (kind: string, body: Record<string, unknown>) => {
			await paradisCreateMobileBotRunHandler(kind, PARADIS_MOBILE_BOT_RUN_HANDLERS[kind]).handle(accessor, { t: kind, id: 'r', ...body } as IParadisMobileRequest, context);
		};
		return { send, replies, calls, refuseNext, tasks };
	}

	test('設定がオフならどの要求も断る', async () => {
		const { send, replies, calls } = setup(false);
		await send('botRuns', { botId: 'bot-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'disable', opId: 'runs-t0-1' });
		assert.deepStrictEqual({ replies, calls }, {
			replies: [{ error: 'bots are turned off on this PC', code: 'disabled' }, { error: 'bots are turned off on this PC', code: 'disabled' }],
			calls: [],
		});
	});

	test('一覧は送る欄を選び、時刻は PC の言葉、理由・状態は文にして送る', () => {
		const labels = { cron: (cron: string) => `cron:${cron}`, status: (status: string) => `status:${status}`, reason: (reason: string) => `reason:${reason}` };
		const skipped: IParadisBotTaskView = { ...REVIEW, missed: true, activeRunId: 'run-9', lastRun: { id: 'run-2', status: 'skipped', reason: 'botPaused', lastMessage: '\u0007' } };
		assert.deepStrictEqual([paradisMobileBotRun(DAILY, labels as never), paradisMobileBotRun(TIMER, labels as never), paradisMobileBotRun(skipped, labels as never)], [
			{
				id: 'task-daily', name: '毎朝のまとめ', enabled: true, kind: 'repeat', scheduleLabel: 'cron:0 9 * * *', tools: 'web', prompt: '昨日マージされた PR をまとめて', nextRunAt: NOW + 3_600_000,
				lastRun: { status: 'completed', label: 'status:completed', finishedAt: NOW - 60_000, lastMessage: '昨日マージされた PR は 4 本です。\n#1298 は…' },
			},
			{ id: 'task-once', name: 'CI を見る', enabled: true, kind: 'once', at: NOW + 1_800_000, tools: 'web', prompt: 'CI を見て知らせて', createdByAgent: true, nextRunAt: NOW + 1_800_000 },
			{
				id: 'task-review', name: '依存の確認', enabled: false, kind: 'repeat', scheduleLabel: 'cron:0 10 * * 1', missed: true, tools: 'readWeb', prompt: '依存を読む', createdByAgent: true, agentReviewPending: true, running: true,
				lastRun: { status: 'skipped', label: 'reason:botPaused' },
			},
		]);
	});

	test('ほかの Bot の定期実行・知らない id は切り替えず、繰り返しの定期実行は取りやめられない', async () => {
		const { send, replies, calls } = setup();
		await send('botRunAct', { botId: 'bot-1', runId: 'task-other', action: 'disable', opId: 'runs-t2-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'cancel', opId: 'runs-t2-2' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'runNow', opId: 'runs-t2-3' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'disable' });
		assert.deepStrictEqual({ codes: replies.map(reply => reply.code), calls }, { codes: ['not_found', 'not_cancellable', 'invalid', 'invalid'], calls: [] });
	});

	test('止める・再開する・タイマーを取りやめる。同じ opId は 2 回当てず、どの操作も走らせない', async () => {
		const { send, replies, calls } = setup();
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'disable', opId: 'runs-t3-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'disable', opId: 'runs-t3-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-daily', action: 'enable', opId: 'runs-t3-2' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-once', action: 'cancel', opId: 'runs-t3-3' });
		assert.deepStrictEqual({
			replies: replies.map(reply => [reply.applied, reply.duplicate, (reply.run as { enabled?: boolean } | undefined)?.enabled]),
			calls,
		}, {
			replies: [[true, undefined, false], [true, true, false], [true, undefined, true], [true, undefined, undefined]],
			calls: ['setEnabled task-daily false', 'setEnabled task-daily true', 'delete bot-1 task-once'],
		});
	});

	test('エージェントが作った「読む＋Web」の定期実行は、確かめる本文を返し、確かめた後だけ有効にする。PC が断った文はそのまま返す', async () => {
		const { send, replies, calls, refuseNext } = setup();
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t4-1' });
		refuseNext.value = '1 つの Bot の定期実行は、合わせて 1 日 24 回までです。';
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t4-1', confirmed: true });
		refuseNext.value = undefined;
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t4-2' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t4-2', confirmed: true });
		assert.deepStrictEqual({
			first: [replies[0].needsConfirmation, typeof replies[0].detail === 'string' && (replies[0].detail as string).includes('依存の確認')],
			refused: replies[1],
			applied: [replies[2].needsConfirmation, replies[3].applied],
			calls,
		}, {
			first: [true, true],
			refused: { error: '1 つの Bot の定期実行は、合わせて 1 日 24 回までです。', code: 'refused' },
			applied: [true, true],
			calls: ['setEnabled task-review true', 'setEnabled task-review true'],
		});
	});

	test('確かめの本文を見ている間に PC で段を変えたら、確かめ直させる。本文を出していない opId の confirmed も当てない', async () => {
		const { send, replies, calls, tasks } = setup();
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t5-0', confirmed: true });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t5-1' });
		tasks.set('bot-1', tasks.get('bot-1')!.map(view => view.id === 'task-review' ? { ...view, tools: 'bot' } : view));
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t5-1', confirmed: true });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-review', action: 'enable', opId: 'runs-t5-1', confirmed: true });
		assert.deepStrictEqual({
			replies: replies.map(reply => reply.needsConfirmation === true ? `confirm ${(reply.detail as string).includes('会話と同じ権限') ? 'bot' : 'readWeb'}` : reply.applied === true ? 'applied' : reply.code),
			calls,
		}, {
			replies: ['confirm readWeb', 'confirm readWeb', 'confirm bot', 'applied'],
			calls: ['setEnabled task-review true'],
		});
	});

	test('取りやめを当てた後の送り直しには、当てた返事を返す（行はもう無いが not_found にしない）', async () => {
		const { send, replies, calls } = setup();
		await send('botRunAct', { botId: 'bot-1', runId: 'task-once', action: 'cancel', opId: 'runs-t6-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-once', action: 'cancel', opId: 'runs-t6-1' });
		await send('botRunAct', { botId: 'bot-1', runId: 'task-once', action: 'cancel', opId: 'runs-t6-2' });
		assert.deepStrictEqual({ replies: replies.map(reply => [reply.applied, reply.duplicate, reply.code]), calls }, {
			replies: [[true, undefined, undefined], [true, true, undefined], [undefined, undefined, 'not_found']],
			calls: ['delete bot-1 task-once'],
		});
	});
});
