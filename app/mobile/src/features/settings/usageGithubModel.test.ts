// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import {
	formatEtaMinutes,
	githubCallSiteLabel,
	githubConsumptionRows,
	githubErrorRows,
	githubOtherRateLimits,
	githubWorktreeLabel,
} from './usageGithubModel.js';

const NOW = 1_800_000_000_000;

describe('呼び出し元と worktree の表示名', () => {
	it('分かる呼び出し元は人向けの名前にし、元の識別子を残す。分からないものはそのまま', () => {
		expect([
			githubCallSiteLabel('gh pr view'),
			githubCallSiteLabel('gh api user (rate limit probe)'),
			githubCallSiteLabel('GraphQL githubPRFetcher.reviewThreads'),
			githubCallSiteLabel('REST GET /repos/{owner}/{repo}/commits'),
			githubCallSiteLabel('githubPRFetcher.checkRuns'),
			githubCallSiteLabel('mystery.op'),
		]).toEqual([
			{ label: 'プルリクエスト（gh）', raw: 'gh pr view' },
			{ label: 'レート枠の確認（gh）', raw: 'gh api user (rate limit probe)' },
			{ label: 'レビューとコメント（GraphQL）', raw: 'GraphQL githubPRFetcher.reviewThreads' },
			{ label: 'コミット（REST）', raw: 'REST GET /repos/{owner}/{repo}/commits' },
			{ label: 'CI の状態', raw: 'githubPRFetcher.checkRuns' },
			{ label: 'mystery.op', raw: undefined },
		]);
	});

	it('worktree は最後のフォルダ名', () => {
		expect([githubWorktreeLabel('/Users/example/github/app-wt'), githubWorktreeLabel('C:\\work\\repo\\'), githubWorktreeLabel('/')]).toEqual(['app-wt', 'repo', '/']);
	});
});

describe('消費ペース', () => {
	it('REST・GraphQL・Search の順に並べ、使い切る見込みは取得からの経過を差し引く', () => {
		const rows = githubConsumptionRows([
			{ resource: 'search', perMinute: 0.5, series: [] },
			{ resource: 'core', rolling5m: 30, rolling1h: 1200, perMinute: 20, exhaustionEtaMs: 30 * 60_000, series: [1, 2] },
			{ resource: 'graphql', exhaustionEtaMs: 60_000, series: [] },
		], NOW - 10 * 60_000, NOW);
		expect(rows.map(row => [row.name, row.pace, row.detail, row.exhaustion])).toEqual([
			['REST', '20件/分', '直近5分 30件 · 直近1時間 1,200件', 'このペースだと約20分で使い切ります'],
			['GraphQL', '—', undefined, 'このペースだと、もう使い切っている見込みです'],
			['Search', '0.5件/分', undefined, undefined],
		]);
		expect([formatEtaMinutes(30_000), formatEtaMinutes(65 * 60_000), formatEtaMinutes(120 * 60_000)]).toEqual(['1分未満', '1時間5分', '2時間']);
	});

	it('同じ資源のリセットの時刻を過ぎたら、使い切る見込みを出さない', () => {
		const consumption = [{ resource: 'core', perMinute: 20, exhaustionEtaMs: 60_000, series: [] }];
		const limit = (resetAt: number) => [{ resource: 'core', limit: 5000, used: 4990, remaining: 10, resetAt }];
		expect([
			githubConsumptionRows(consumption, NOW, NOW, limit(NOW + 1))[0]?.exhaustion,
			githubConsumptionRows(consumption, NOW, NOW, limit(NOW))[0]?.exhaustion,
			githubConsumptionRows(consumption, NOW - 120_000, NOW, limit(NOW - 1))[0]?.exhaustion,
		]).toEqual(['このペースだと約1分で使い切ります', undefined, undefined]);
	});

	it('上の2枚に出ないレート枠だけを返す', () => {
		const entry = (resource: string) => ({ resource, limit: 1, used: 0, remaining: 1, resetAt: 0 });
		expect(githubOtherRateLimits([entry('core'), entry('search'), entry('graphql'), entry('code_search')]).map(item => item.resource)).toEqual(['search', 'code_search']);
	});
});

describe('直近のエラー', () => {
	it('新しい順に上限まで出し、元の識別子と worktree を補足にする', () => {
		const rows = githubErrorRows([
			{ at: NOW - 2, callSite: 'mystery', message: 'a' },
			{ at: NOW - 1, callSite: 'gh pr view', message: 'API rate limit exceeded', worktreePath: '/w/app' },
			{ at: NOW - 3, callSite: 'x', message: 'old' },
		], 2);
		expect(rows.map(row => [row.title, row.meta, row.message])).toEqual([
			['プルリクエスト（gh）', 'gh pr view · app', 'API rate limit exceeded'],
			['mystery', undefined, 'a'],
		]);
	});
});
