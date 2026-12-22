// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it, vi } from 'vitest';

// usageFormat → time.ts がフックのために react-native を読む（vitest は Flow 構文を読めない）。純関数だけを使うので差し替える。
vi.mock('../../hooks/useAppIsActive.js', () => ({ useAppIsActive: () => true }));

import type { UsageDashboardResult, UsageModelSlice } from '../../store.js';
import { chartOther, chartSeries } from '../../theme.js';
import {
	activeBlock,
	blockProgress,
	costChartDays,
	costPeriodDays,
	costTotals,
	dailyStacks,
	failedReportsLabel,
	formatClock,
	formatDurationMinutes,
	groupProjects,
	modelSeriesColors,
	projectDisplayName,
	projectParentLabel,
	seriesLegend,
	sessionsInPeriod,
	sharePercent,
} from './usageCostModel.js';
import { aggregateProjects } from './usageDetailModel.js';
import { formatPricedUsd } from './usageSummary.js';
import { aggregateModels } from './usageDetailModel.js';

const NOW = new Date(2026, 8, 26, 12, 0, 0).getTime();
const HOUR = 3_600_000;

function slice(model: string, cost: number, extra: Partial<UsageModelSlice> = {}): UsageModelSlice {
	return { model, agent: model.startsWith('gpt') ? 'codex' : 'claude', cost, inputTokens: 10, outputTokens: 5, cacheCreationTokens: 5, cacheReadTokens: 80, ...extra };
}

const DASHBOARD: UsageDashboardResult = {
	days: [
		{ date: '2026-09-26', models: [slice('claude-opus-5-5', 4), slice('gpt-6.3-astra', 1)] },
		{ date: '2026-09-24', models: [slice('claude-opus-5-5', 2), slice('claude-sonnet-5-5', 3), slice('qwen', 0)] },
		{ date: '2026-08-01', models: [slice('claude-opus-5-5', 50)] },
	],
	sessions: [],
	projects: [],
	failedReports: [],
	fetchedAt: NOW,
};

describe('期間', () => {
	it('今日は 1 日、グラフは少なくとも 7 日', () => {
		expect([costPeriodDays('today'), costPeriodDays('30'), costChartDays('today'), costChartDays('90')]).toEqual([1, 30, 7, 90]);
	});
});

describe('KPI', () => {
	it('期間内の合計とキャッシュ読み取り率、エージェントごとのコストを出す', () => {
		const totals = costTotals(DASHBOARD, 7, 'all', NOW);
		expect(totals).toEqual({
			cost: 10,
			inputTokens: 50,
			outputTokens: 25,
			cacheCreationTokens: 25,
			cacheReadTokens: 400,
			totalTokens: 500,
			cacheReadRate: (400 / 475) * 100,
			agentCosts: [{ agent: 'claude', cost: 9, unpriced: true }, { agent: 'codex', cost: 1 }],
			// 単価の分からない qwen の分がある
			unpriced: true,
		});
		expect(costTotals(DASHBOARD, 1, 'codex', NOW).cost).toBe(1);
		expect(costTotals({ ...DASHBOARD, days: [] }, 7, 'all', NOW).cacheReadRate).toBeUndefined();
	});
});

describe('5時間ブロック', () => {
	const block = { startTime: NOW - HOUR, endTime: NOW + 4 * HOUR - 11 * 60_000, costUSD: 1 };

	it('終わったブロックは出さない（now >= endTime）', () => {
		expect([activeBlock(block, NOW), activeBlock(block, block.endTime), activeBlock(undefined, NOW)]).toEqual([block, undefined, undefined]);
	});

	it('進み具合と残り時間を今の時刻から出す', () => {
		const progress = blockProgress(block, NOW);
		expect(progress.remainingMinutes).toBe(229);
		expect(progress.ratio).toBeCloseTo(60 / 289);
		expect([formatDurationMinutes(229), formatDurationMinutes(25), formatDurationMinutes(180)]).toEqual(['3時間49分', '25分', '3時間']);
		expect(formatClock(new Date(2026, 8, 26, 6, 5).getTime())).toBe('6:05');
	});
});

describe('モデルの色と日別の積み上げ', () => {
	const models = aggregateModels(DASHBOARD, 7, 'all', NOW);
	const colors = modelSeriesColors(models, 2);

	it('多い順に色を割り当て、上位より後ろと金額の無いモデルは「その他」の色', () => {
		expect([...colors.entries()]).toEqual([
			['claude-opus-5-5', chartSeries[0]],
			['claude-sonnet-5-5', chartSeries[1]],
			['gpt-6.3-astra', chartOther],
			['qwen', chartOther],
		]);
		expect(seriesLegend(models, colors).map(item => item.model ?? 'その他')).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'その他']);
	});

	it('古い日から並べ、系列の順に積み、残りを「その他」にまとめる', () => {
		const stacks = dailyStacks(DASHBOARD, 3, 'all', NOW, colors);
		expect(stacks.map(day => [day.date, day.total, day.segments.map(segment => [segment.key, segment.cost]), day.topModel?.model])).toEqual([
			['2026-09-24', 5, [['claude-opus-5-5', 2], ['claude-sonnet-5-5', 3]], 'claude-sonnet-5-5'],
			['2026-09-25', 0, [], undefined],
			['2026-09-26', 5, [['claude-opus-5-5', 4], ['\u0000other', 1]], 'claude-opus-5-5'],
		]);
		expect(dailyStacks(DASHBOARD, 1, 'codex', NOW, colors)[0]?.total).toBe(1);
		expect([sharePercent(3, 12), sharePercent(1, 0)]).toEqual([25, 0]);
	});
});

describe('リポジトリ別', () => {
	it('前置きを除いた表示名と、推定の親のフォルダを作る', () => {
		expect([
			projectDisplayName('-Volumes-SSD-github-ai-zyusetu-2'),
			projectDisplayName('-Users-example-projects-para-code'),
			projectDisplayName('-home-example-work-api'),
			projectDisplayName('plain'),
		]).toEqual(['ai-zyusetu-2', 'para-code', 'api', 'plain']);
		expect([
			projectParentLabel('-Volumes-SSD-github-ai-zyusetu-2', 'ai-zyusetu-2'),
			projectParentLabel('-Users-example-github-para-code', 'para-code'),
			projectParentLabel('plain', 'plain'),
		]).toEqual(['/Volumes/SSD/github', '~/github', undefined]);
	});

	it('worktree を束ね、末尾が数字の名前は同じ名前が2つ以上あるときだけ束ねる', () => {
		const groups = groupProjects([
			{ name: 'x', rawName: '-Volumes-SSD-github-ai-zyusetu-2', cost: 9 },
			{ name: 'x', rawName: '-Volumes-SSD-github-ai-zyusetu', cost: 1 },
			{ name: 'x', rawName: '-Volumes-SSD-github-ai-zyusetu-4', cost: 4 },
			{ name: 'x', rawName: '-Volumes-SSD-github-para-code', cost: 8 },
			{ name: 'x', rawName: '-Volumes-SSD-para-code-worktrees-ux-cost', cost: 2 },
			{ name: 'x', rawName: '-Users-example-github-tool--claude-worktrees-fix-a', cost: 3 },
			{ name: 'x', rawName: '-Users-example-github-app-2', cost: 5 },
			{ name: 'legacy', rawName: 'legacy', cost: 0.5 },
			{ name: 'x', rawName: '-Users-example-github-git-worktrees-manager', cost: 0.4 },
			// 表示名の規則が古い PC と新しい PC から同じ rawName が別の名前で届く
			{ name: 'docs', rawName: '-Volumes-SSD-github-docs', cost: 0.2 },
			{ name: '-Volumes-SSD-github-docs', rawName: '-Volumes-SSD-github-docs', cost: 0.1 },
		]);
		expect(groups.map(group => [group.name, group.parent, group.cost, group.children.map(child => child.label)])).toEqual([
			['ai-zyusetu', '/Volumes/SSD/github', 14, ['ai-zyusetu-2', 'ai-zyusetu-4', 'ai-zyusetu']],
			['para-code', '/Volumes/SSD/github', 10, ['para-code', 'ux-cost']],
			['app-2', '~/github', 5, ['app-2']],
			['tool', '~/github', 3, ['fix-a']],
			['legacy', undefined, 0.5, ['legacy']],
			['git-worktrees-manager', '~/github', 0.4, ['git-worktrees-manager']],
			['docs', '/Volumes/SSD/github', expect.closeTo(0.3), ['docs']],
		]);
	});
});

describe('取得できなかったレポート', () => {
	it('名前を日本語にし、知らない名前はそのまま', () => {
		expect(failedReportsLabel(['daily', 'blocks', 'other'])).toBe('日別・5時間ブロック・other');
	});
});

describe('単価不明', () => {
	it('単価の分からないモデルだけのリポジトリも残し、束ねた行へ印を渡す', () => {
		const data: UsageDashboardResult = { ...DASHBOARD, projects: [
			{ name: 'x', rawName: '-Volumes-SSD-github-app', dailyCosts: [{ date: '2026-09-26', cost: 3 }] },
			{ name: 'x', rawName: '-Volumes-SSD-github-app-2', dailyCosts: [{ date: '2026-09-26', cost: 0, unpriced: true }] },
			{ name: 'x', rawName: '-Volumes-SSD-github-zero', dailyCosts: [{ date: '2026-09-26', cost: 0 }] },
		] };
		expect(groupProjects(aggregateProjects(data, 1, NOW)).map(group => [group.name, group.cost, group.unpriced, group.children.map(child => [child.label, child.unpriced])]))
			.toEqual([['app', 3, true, [['app', undefined], ['app-2', true]]]]);
	});

	it('単価の分からない分を、合計・エージェント・日ごとに印で残す', () => {
		const data: UsageDashboardResult = { ...DASHBOARD, days: [{ date: '2026-09-26', models: [slice('claude-opus-5-5', 4), slice('claude-opus-5-6', 0, { missingPricing: true }), slice('gpt-7', 0)] }] };
		const totals = costTotals(data, 1, 'all', NOW);
		expect({
			totals: [totals.cost, totals.unpriced, totals.agentCosts],
			codexOnly: costTotals(data, 1, 'codex', NOW).unpriced,
			day: dailyStacks(data, 1, 'all', NOW, new Map()).map(day => [day.total, day.unpriced]),
			labels: [formatPricedUsd(4, true), formatPricedUsd(0, true), formatPricedUsd(0, undefined)],
		}).toEqual({
			totals: [4, true, [{ agent: 'claude', cost: 4, unpriced: true }, { agent: 'codex', cost: 0, unpriced: true }]],
			codexOnly: true,
			day: [[4, true]],
			labels: ['$4.00 以上', '単価不明', '$0.00'],
		});
	});
});

describe('セッション', () => {
	it('期間より前に最後に動いたセッションは出さない（時刻の無いものは残す）', () => {
		const sessions = [
			{ project: 'a', rawProject: 'a', lastActivity: NOW - HOUR, models: [], totalTokens: 1, totalCost: 1 },
			{ project: 'b', rawProject: 'b', lastActivity: NOW - 3 * 24 * HOUR, models: [], totalTokens: 1, totalCost: 1 },
			{ project: 'c', rawProject: 'c', models: [], totalTokens: 1, totalCost: 1 },
		];
		expect(sessionsInPeriod(sessions, 1, NOW).map(session => session.project)).toEqual(['a', 'c']);
		expect(sessionsInPeriod(sessions, 7, NOW)).toHaveLength(3);
	});
});
