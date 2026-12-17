// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import { haptic } from '../haptics.js';
import { chartPointLabel, chartTimeLabels, nearestSampleIndex, timeAtX } from '../features/settings/systemChartModel.js';
import { isHorizontalScrub, isTap } from '../features/usage/voiceChartGesture.js';
import {
	axisMax,
	chartPaths,
	downsampleSamples,
	formatUsageValue,
	maxOf,
	type SystemUsageMetricSpec,
	type SystemUsageSample,
} from '../systemUsageHistory.js';
import { colors, radius, space, type } from '../theme.js';

/** 1 本目（面＋線）と 2 本目（線だけ）の色。 */
export const SYSTEM_USAGE_SERIES_COLORS = [colors.blue, colors.orange] as const;

const CHART_HEIGHT = 72;
/** 1pt あたりに描く点の数の上限（これより細かい点は見分けられない）。 */
const POINTS_PER_PT = 0.5;

export interface SystemUsageChartProps {
	readonly spec: SystemUsageMetricSpec;
	readonly samples: readonly SystemUsageSample[];
	readonly latest: SystemUsageSample | undefined;
	readonly windowStart: number;
	readonly windowEnd: number;
	readonly windowMs: number;
	readonly stepMs: number;
	/** この OS では取れない。 */
	readonly unsupported: boolean;
	/** 接続先の Para Code が古く、今の値しか無い。 */
	readonly legacy: boolean;
	readonly swapTotal: number | undefined;
	/** 2 行目に添える補足（CPU の「Para Code 1%」、メモリの「60.6 GB / 121.5 GB」など）。無ければ出さない。 */
	readonly detail?: string | undefined;
}

/**
 * 「システム」画面の 1 項目のグラフ（折れ線と面）。値が変わらない更新では描き直さない（`memo` と、点の時刻で決まる鍵）。
 * 幅は自分の `onLayout` で測る（画面の幅を本文の幅と思わない。iPad の詳細の列は左の列で幅が変わる）。
 */
export const SystemUsageChart = memo(function SystemUsageChart(props: SystemUsageChartProps) {
	const { spec, samples, latest, windowStart, windowEnd, windowMs, stepMs, unsupported, legacy, swapTotal, detail } = props;
	const [width, setWidth] = useState(0);
	const onLayout = (event: LayoutChangeEvent) => {
		const next = Math.round(event.nativeEvent.layout.width);
		if (next !== width) {
			setWidth(next);
		}
	};
	const fields = spec.series.map(series => series.field);
	const max = maxOf(samples, fields);
	const showLines = !unsupported && !legacy && samples.length >= 2 && width > 0;
	const yMax = axisMax(spec.unit, max, spec.id === 'swap' ? swapTotal : undefined);
	const paths = useMemo(() => {
		if (!showLines) {
			return [];
		}
		const maxPoints = Math.max(30, Math.floor(width * POINTS_PER_PT));
		const points = downsampleSamples(samples, maxPoints);
		// 間引いた 1 点の幅の 3 倍より空いていたら、測っていなかった（スリープ等）とみなして線を切る
		const gapMs = Math.max(stepMs, windowMs / maxPoints) * 3;
		return spec.series.map(series => chartPaths(points, series.field, windowStart, windowEnd, yMax, gapMs, width, CHART_HEIGHT));
	}, [showLines, width, samples, spec, yMax, stepMs, windowMs, windowStart, windowEnd]);

	// 指を置いた時点（時刻で持つ。点が増えても同じ時点を指し続ける）。範囲を変えたら外す。
	const [selectedAt, setSelectedAt] = useState<number | undefined>(undefined);
	// 触覚は、指した点（の番号）が変わったときだけ鳴らす（なぞる間に毎フレーム鳴らさない）
	const lastIndex = useRef<number | undefined>(undefined);
	useEffect(() => {
		setSelectedAt(undefined);
		lastIndex.current = undefined;
	}, [windowMs]);
	// PanResponder は一度だけ作るので、いまの幅・範囲・点は ref で読む
	const maxGapMs = Math.max(stepMs * 3, windowMs / 120);
	const geometry = useRef({ width, windowStart, windowEnd, samples, showLines, maxGapMs });
	useEffect(() => {
		geometry.current = { width, windowStart, windowEnd, samples, showLines, maxGapMs };
	}, [width, windowStart, windowEnd, samples, showLines, maxGapMs]);
	const selectAtX = useCallback((x: number) => {
		const current = geometry.current;
		if (!current.showLines) {
			return;
		}
		const t = timeAtX(x, current.width, current.windowStart, current.windowEnd);
		if (t === undefined) {
			return;
		}
		const index = nearestSampleIndex(current.samples, t, current.maxGapMs);
		if (index !== undefined && index !== lastIndex.current) {
			haptic('tick');
		}
		lastIndex.current = index;
		setSelectedAt(t);
	}, []);
	const responder = useMemo(() => {
		let startX = 0;
		let scrubbing = false;
		return PanResponder.create({
			// 触れた時点では選ばない（縦のスクロールの始まりかもしれない）
			onStartShouldSetPanResponder: () => true,
			onMoveShouldSetPanResponder: (_event, gesture) => isHorizontalScrub(gesture.dx, gesture.dy),
			onPanResponderGrant: event => {
				startX = event.nativeEvent.locationX;
				scrubbing = false;
			},
			onPanResponderMove: (_event, gesture) => {
				if (!scrubbing && isHorizontalScrub(gesture.dx, gesture.dy)) {
					scrubbing = true;
				}
				if (scrubbing) {
					selectAtX(startX + gesture.dx);
				}
			},
			onPanResponderTerminationRequest: () => !scrubbing,
			onPanResponderRelease: (_event, gesture) => {
				if (!scrubbing && isTap(gesture.dx, gesture.dy)) {
					selectAtX(startX);
				}
				scrubbing = false;
			},
			onPanResponderTerminate: () => {
				scrubbing = false;
			},
		});
	}, [selectAtX]);
	// 選んだ時刻にいちばん近い点（測っていない区間なら無し）
	const selectedIndex = showLines && selectedAt !== undefined ? nearestSampleIndex(samples, selectedAt, maxGapMs) : undefined;
	const selectedSample = selectedIndex !== undefined ? samples[selectedIndex] : undefined;
	const selectedX = selectedSample !== undefined && windowEnd > windowStart ? ((selectedSample.t - windowStart) / (windowEnd - windowStart)) * width : undefined;
	const tip = selectedSample !== undefined
		? `${chartPointLabel(selectedSample.t, windowStart, windowEnd)}　${spec.series.map(series => `${spec.series.length > 1 ? `${series.label} ` : ''}${formatUsageValue(selectedSample[series.field], spec.unit)}`).join('　')}`
		: undefined;
	const timeLabels = chartTimeLabels(windowStart, windowEnd);
	const onAccessibilityAction = useCallback((event: AccessibilityActionEvent) => {
		const span = windowEnd - windowStart;
		const step = span / 12;
		const current = selectedAt ?? windowEnd;
		const next = event.nativeEvent.actionName === 'increment' ? current + step : event.nativeEvent.actionName === 'decrement' ? current - step : current;
		const clamped = Math.max(windowStart, Math.min(windowEnd, next));
		if (!showLines) {
			return;
		}
		haptic('tick');
		setSelectedAt(clamped);
	}, [selectedAt, windowStart, windowEnd, showLines]);

	const current = spec.series.map(series => (unsupported ? '—' : formatUsageValue(latest?.[series.field], spec.unit)));
	const note = unsupported
		? 'このマシンでは取得できません'
		: legacy
			? '接続先の Para Code を更新すると推移が出ます'
			: samples.length < 2 ? '記録しています…' : undefined;
	const accessibilityLabel = `${spec.label} ${spec.series.map((series, index) => (spec.series.length > 1 ? `${series.label} ${current[index]}` : current[index])).join('、')}${detail !== undefined ? `、${detail}` : ''}${max !== undefined && !unsupported ? `、最大 ${formatUsageValue(max, spec.unit)}` : ''}`;

	return (
		// 読み上げはグラフ（調整できる要素）にまとめる。カードを1つの要素にすると、グラフの時点を動かせない
		<View style={styles.card}>
			{/* 見出しと補足はグラフの読み上げに含めているので、二重に読ませない */}
			<View style={styles.head} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
				<Text style={styles.label} numberOfLines={1}>{spec.label}</Text>
				{spec.series.length === 1 ? <Text style={styles.value}>{current[0]}</Text> : null}
			</View>
			<View style={styles.sub} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
				{spec.series.length > 1 ? spec.series.map((series, index) => (
					<View key={series.field} style={styles.legend}>
						<View style={[styles.dot, { backgroundColor: SYSTEM_USAGE_SERIES_COLORS[index] ?? colors.blue }]} />
						<Text style={styles.subText}>{series.label} {current[index]}</Text>
					</View>
				)) : null}
				{detail !== undefined ? <Text style={styles.subText}>{detail}</Text> : null}
				{max !== undefined && !unsupported && !legacy ? <Text style={styles.subText}>最大 {formatUsageValue(max, spec.unit)}</Text> : null}
			</View>
			{/* 選んだ時点の値。選んでいないときは使い方を出す（高さを変えない）。履歴の無いときは出さない */}
			<Text style={[styles.tip, tip === undefined ? styles.tipHint : undefined, !showLines ? styles.hidden : undefined]} numberOfLines={1}>
				{tip ?? 'グラフをタップすると、その時点の値を出します'}
			</Text>
			<View
				style={styles.chart}
				onLayout={onLayout}
				{...responder.panHandlers}
				accessible
				accessibilityRole={showLines ? 'adjustable' : undefined}
				accessibilityLabel={accessibilityLabel}
				// 履歴が無いときは動かせる時点が無いので、値と操作を持たせない
				accessibilityValue={showLines ? { text: tip ?? `${timeLabels.start} から ${timeLabels.end}` } : undefined}
				accessibilityActions={showLines ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
				onAccessibilityAction={showLines ? onAccessibilityAction : undefined}
			>
				{width > 0 ? (
					<Svg width={width} height={CHART_HEIGHT} pointerEvents="none">
						{[0.25, 0.5, 0.75].map(fraction => (
							<Line key={fraction} x1={0} x2={width} y1={CHART_HEIGHT * fraction} y2={CHART_HEIGHT * fraction} stroke={colors.border} strokeWidth={StyleSheet.hairlineWidth} strokeDasharray="2 3" />
						))}
						{paths[0] !== undefined && paths[0].area.length > 0 ? <Path d={paths[0].area} fill={SYSTEM_USAGE_SERIES_COLORS[0]} fillOpacity={0.18} /> : null}
						{paths.map((path, index) => (path.line.length > 0 ? (
							<Path key={index} d={path.line} fill="none" stroke={SYSTEM_USAGE_SERIES_COLORS[index] ?? colors.blue} strokeWidth={1.5} strokeLinejoin="round" />
						) : null))}
						{selectedX !== undefined ? <Line x1={selectedX} x2={selectedX} y1={0} y2={CHART_HEIGHT} stroke={colors.textDim} strokeWidth={1} /> : null}
					</Svg>
				) : null}
				{/* 縦の目盛（上端が軸の最大、下端が 0） */}
				<Text style={[styles.axisLabel, styles.axisTop, !showLines ? styles.hidden : undefined]} pointerEvents="none">{formatUsageValue(yMax, spec.unit)}</Text>
				<Text style={[styles.axisLabel, styles.axisBottom, !showLines ? styles.hidden : undefined]} pointerEvents="none">{formatUsageValue(0, spec.unit)}</Text>
			</View>
			<View style={[styles.timeAxis, !showLines ? styles.hidden : undefined]}>
				<Text style={styles.axisText}>{timeLabels.start}</Text>
				<Text style={styles.axisText}>{timeLabels.end}</Text>
			</View>
			{note !== undefined ? <Text style={styles.note}>{note}</Text> : null}
		</View>
	);
}, (prev, next) => (
	// 5 秒ごとの取り直しで点が増えていなければ描き直さない（配列は毎回作り直されるので中身の印で比べる）
	prev.spec === next.spec
	&& prev.unsupported === next.unsupported
	&& prev.legacy === next.legacy
	&& prev.swapTotal === next.swapTotal
	&& prev.detail === next.detail
	&& prev.windowMs === next.windowMs
	&& prev.windowStart === next.windowStart
	&& prev.windowEnd === next.windowEnd
	&& prev.samples.length === next.samples.length
	&& prev.samples[0]?.t === next.samples[0]?.t
	&& prev.latest?.t === next.latest?.t
));

const styles = StyleSheet.create({
	card: {
		paddingVertical: space.row,
		paddingHorizontal: space.md,
		borderRadius: radius.card,
		backgroundColor: colors.panel,
	},
	head: {
		flexDirection: 'row',
		alignItems: 'baseline',
		justifyContent: 'space-between',
		gap: space.sm,
	},
	label: {
		flex: 1,
		minWidth: 0,
		fontSize: type.label,
		fontWeight: '500',
		color: colors.text,
	},
	value: {
		fontSize: type.label,
		fontWeight: '600',
		color: colors.text,
		fontVariant: ['tabular-nums'],
	},
	sub: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		alignItems: 'center',
		columnGap: space.md,
		rowGap: 2,
		minHeight: 16,
		marginTop: 2,
	},
	legend: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
	},
	dot: {
		width: 6,
		height: 6,
		borderRadius: radius.pill,
	},
	subText: {
		fontSize: type.caption,
		color: colors.textMuted,
		fontVariant: ['tabular-nums'],
	},
	chart: {
		height: CHART_HEIGHT,
		marginTop: space.xs,
	},
	tip: {
		marginTop: space.xs,
		fontSize: type.caption,
		color: colors.text,
		fontVariant: ['tabular-nums'],
	},
	tipHint: {
		color: colors.textMuted,
	},
	hidden: {
		display: 'none',
	},
	// 目盛りは左端に地を塗らずに置く（右端は最新の値の線が通るので隠さない）
	axisLabel: {
		position: 'absolute',
		left: 0,
		fontSize: type.badge,
		color: colors.textMuted,
		fontVariant: ['tabular-nums'],
	},
	axisTop: {
		top: 0,
	},
	axisBottom: {
		bottom: 0,
	},
	timeAxis: {
		flexDirection: 'row',
		justifyContent: 'space-between',
		marginTop: 2,
	},
	axisText: {
		fontSize: type.badge,
		color: colors.textMuted,
		fontVariant: ['tabular-nums'],
	},
	note: {
		marginTop: space.xs,
		fontSize: type.caption,
		color: colors.textMuted,
	},
});
