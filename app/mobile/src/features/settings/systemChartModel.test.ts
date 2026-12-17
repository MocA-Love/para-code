// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import { chartPointLabel, chartTimeLabels, formatChartClock, nearestSampleIndex, timeAtX } from './systemChartModel.js';

describe('グラフの時点の選び方', () => {
	it('左端からの距離を時刻に直す（範囲外は端に寄せる）', () => {
		expect([timeAtX(50, 100, 1000, 2000), timeAtX(-10, 100, 1000, 2000), timeAtX(150, 100, 1000, 2000), timeAtX(10, 0, 1000, 2000)]).toEqual([1500, 1000, 2000, undefined]);
	});

	it('いちばん近い点を選び、離れすぎた点（測っていない区間）は選ばない', () => {
		const samples = [{ t: 100 }, { t: 200 }, { t: 300 }, { t: 1000 }];
		expect([
			nearestSampleIndex(samples, 140, 50),
			nearestSampleIndex(samples, 160, 50),
			nearestSampleIndex(samples, 5000, 50),
			nearestSampleIndex(samples, 650, 100),
			nearestSampleIndex(samples, 990, 100),
			nearestSampleIndex([], 1, 1),
		]).toEqual([0, 1, undefined, undefined, 3, undefined]);
	});

	it('時刻の両端は 24 時間のときだけ日付を添える', () => {
		const end = new Date(2026, 11, 18, 14, 5).getTime();
		expect(formatChartClock(end)).toBe('14:05');
		expect(chartTimeLabels(end - 3_600_000, end)).toEqual({ start: '13:05', end: '14:05' });
		expect(chartTimeLabels(end - 24 * 3_600_000, end)).toEqual({ start: '12/17 14:05', end: '12/18 14:05' });
		expect([chartPointLabel(end - 60_000, end - 3_600_000, end), chartPointLabel(end - 60_000, end - 24 * 3_600_000, end)]).toEqual(['14:04', '12/18 14:04']);
	});
});
