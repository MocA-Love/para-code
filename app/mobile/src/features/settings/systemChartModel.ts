// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { SystemUsageSample } from '../../systemUsageHistory.js';

/**
 * 「システム」画面のグラフ（`systemUsageChart.tsx`）で、指を置いた位置の時点を選ぶための純関数と、軸のラベル。
 * 指の動きの判定（タップかなぞりか）は読み上げのグラフと同じ `voiceChartGesture.ts` を使う。
 */

/** グラフの左端からの距離 `x` が指す時刻。幅が無ければ undefined。 */
export function timeAtX(x: number, width: number, start: number, end: number): number | undefined {
	if (!(width > 0) || !Number.isFinite(x) || !(end > start)) {
		return undefined;
	}
	const ratio = Math.max(0, Math.min(1, x / width));
	return start + ratio * (end - start);
}

/**
 * 時刻 `t` にいちばん近い点の位置。`maxGapMs` より離れた点しか無ければ（測っていなかった区間）undefined。
 * 点は古い順に並んでいる前提（二分探索）。
 */
export function nearestSampleIndex(samples: readonly SystemUsageSample[], t: number, maxGapMs: number): number | undefined {
	if (samples.length === 0 || !Number.isFinite(t)) {
		return undefined;
	}
	let low = 0;
	let high = samples.length - 1;
	while (low < high) {
		const mid = (low + high) >> 1;
		if ((samples[mid]?.t ?? 0) < t) {
			low = mid + 1;
		} else {
			high = mid;
		}
	}
	let best = low;
	const previous = samples[low - 1];
	const current = samples[low];
	if (previous !== undefined && current !== undefined && Math.abs(previous.t - t) <= Math.abs(current.t - t)) {
		best = low - 1;
	}
	const chosen = samples[best];
	return chosen !== undefined && Math.abs(chosen.t - t) <= maxGapMs ? best : undefined;
}

/** `14:05`（24 時間表記）。 */
export function formatChartClock(at: number): string {
	const date = new Date(at);
	return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * 時刻の軸の両端のラベル。24 時間を見ているときは日付も添える（`12/17 14:05`）。
 */
export function chartTimeLabels(start: number, end: number): { readonly start: string; readonly end: string } {
	return { start: chartPointLabel(start, start, end), end: chartPointLabel(end, start, end) };
}

/** 範囲の中の 1 時点のラベル。軸の両端と同じく、6 時間より長い範囲では日付を添える。 */
export function chartPointLabel(at: number, start: number, end: number): string {
	if (end - start <= 6 * 3_600_000) {
		return formatChartClock(at);
	}
	const date = new Date(at);
	return `${date.getMonth() + 1}/${date.getDate()} ${formatChartClock(at)}`;
}
