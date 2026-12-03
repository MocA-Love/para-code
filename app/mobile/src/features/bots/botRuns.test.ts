// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import {
	botRunActRequest,
	botRunCanCancel,
	botRunCanToggle,
	botRunGroups,
	botRunLastLine,
	botRunRefusalText,
	botRunWhenLine,
	parseBotRunActReply,
	parseBotRunsReply,
	type BotRun,
} from './botRuns.js';

const NOW = new Date(2026, 11, 3, 12, 0).getTime();
const at = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime();

describe('Bot の定期実行（bots.runs.v1）', () => {
	test('PC の返事は形を確かめて読み、読めない行だけ落とす', () => {
		const runs = parseBotRunsReply({
			t: 'botRuns',
			runs: [
				{ id: 'a', name: '毎朝のまとめ', enabled: true, kind: 'repeat', scheduleLabel: '毎日 9:00', tools: 'web', prompt: 'まとめて', nextRunAt: at(4, 9, 0), lastRun: { status: 'completed', label: '完了', finishedAt: at(3, 9, 1), lastMessage: '4 本です' } },
				{ id: 'b', name: 'CI を見る', enabled: true, kind: 'once', at: at(3, 15, 30), tools: 'web', prompt: '', createdByAgent: true },
				{ id: 'c', name: '段が分からない', enabled: true, kind: 'repeat', tools: 'tidy', prompt: '' },
				{ id: 'd', name: '時刻の無いタイマー', enabled: true, kind: 'once', tools: 'web', prompt: '' },
				'壊れた行',
			],
		});
		expect(runs).toEqual([
			{
				id: 'a', name: '毎朝のまとめ', enabled: true, kind: 'repeat', scheduleLabel: '毎日 9:00', done: false, missed: false, tools: 'web', prompt: 'まとめて', createdByAgent: false, agentReviewPending: false, nextRunAt: at(4, 9, 0), running: false,
				lastRun: { status: 'completed', label: '完了', finishedAt: at(3, 9, 1), lastMessage: '4 本です' },
			},
			{ id: 'b', name: 'CI を見る', enabled: true, kind: 'once', at: at(3, 15, 30), done: false, missed: false, tools: 'web', prompt: '', createdByAgent: true, agentReviewPending: false, running: false },
		]);
		expect(parseBotRunsReply({ runs: 'x' })).toBeUndefined();
	});

	test('操作の返事: 当たった・再送・確かめる本文を見分ける', () => {
		expect([
			parseBotRunActReply({ t: 'botRunAct', applied: true }),
			parseBotRunActReply({ t: 'botRunAct', applied: true, duplicate: true }),
			parseBotRunActReply({ t: 'botRunAct', needsConfirmation: true, detail: '確かめてください' }),
			parseBotRunActReply({ t: 'botRunAct' }),
		]).toEqual([{ kind: 'applied' }, { kind: 'applied' }, { kind: 'confirm', detail: '確かめてください' }, undefined]);
		expect([botRunActRequest('op', 'bot-1', 'a', 'enable', false), botRunActRequest('op', 'bot-1', 'a', 'enable', true)]).toEqual([
			{ t: 'botRunAct', opId: 'op', botId: 'bot-1', runId: 'a', action: 'enable' },
			{ t: 'botRunAct', opId: 'op', botId: 'bot-1', runId: 'a', action: 'enable', confirmed: true },
		]);
	});

	test('行の文と、切り替え・取りやめを出す条件（取りやめはまだ走っていないタイマーだけ）', () => {
		const base: BotRun = { id: 'a', name: 'n', enabled: true, kind: 'repeat', scheduleLabel: '毎日 9:00', done: false, missed: false, tools: 'web', prompt: '', createdByAgent: false, agentReviewPending: false, running: false };
		const rows: BotRun[] = [
			{ ...base, nextRunAt: at(4, 9, 0), lastRun: { status: 'completed', label: '完了', finishedAt: at(3, 9, 1) } },
			{ ...base, enabled: false, agentReviewPending: true },
			{ ...base, kind: 'once', at: at(3, 15, 30), running: true },
			{ ...base, kind: 'once', at: at(2, 18, 0), done: true, enabled: false },
			{ ...base, kind: 'once', at: at(3, 8, 0), missed: true, enabled: false },
		];
		expect(rows.map(run => [botRunWhenLine(run, NOW), botRunLastLine(run, NOW), botRunCanToggle(run), botRunCanCancel(run)])).toEqual([
			['毎日 9:00 · 次は 12/4 9:00', '前回 9:01 完了', true, false],
			['毎日 9:00 · エージェントが作成・未確認', undefined, true, false],
			['一回きり · 15:30 · 実行中', undefined, true, false],
			['一回きり · 12/2 18:00 · 済み', undefined, false, false],
			['一回きり · 8:00 · 無効のまま時刻を過ぎました', undefined, false, true],
		]);
		expect(botRunGroups(rows).done.map(run => run.at)).toEqual([at(2, 18, 0)]);
	});

	test('断られた文: PC が断った文はそのまま出す', () => {
		expect([botRunRefusalText('refused', '1 日 24 回までです'), botRunRefusalText('not_cancellable', undefined), botRunRefusalText(undefined, undefined)]).toEqual([
			'1 日 24 回までです', '取りやめられるのは、まだ走っていない一回きりのタイマーだけです', 'PC に届きませんでした',
		]);
	});
});
