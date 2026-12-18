// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { haptic } from '../../haptics.js';
import { alpha, colors, radius, space, type } from '../../theme.js';
import { barIndexAt, isHorizontalScrub, isTap } from '../usage/voiceChartGesture.js';

/** 棒 1 本（1 日）。区切りは下から積む順。 */
export interface CostChartBar {
	readonly key: string;
	readonly total: number;
	readonly segments: readonly { readonly key: string; readonly color: string; readonly cost: number }[];
	/** 押したときに上に出す日付（`12/4（木）`）。 */
	readonly dayLabel: string;
	/** 押したときに上に出す値（`$4,665 · Opus 5.5 $2,810`）。 */
	readonly valueLabel: string;
}

export interface CostChartLegendItem {
	readonly key: string;
	readonly label: string;
	readonly color: string;
}

const CHART_HEIGHT = 112;
/** 値が 0 の日も見えるようにする最低の高さ（%）。 */
const MIN_BAR_PERCENT = 2;
/** 棒の間。本数が多い（90日）ときは詰める。 */
const BAR_GAP = 2;
const BAR_GAP_DENSE = 1;
const DENSE_BARS = 31;

/**
 * コストの日別の積み上げ棒グラフ（モデルごとの色）。棒をタップするか横になぞると、その日の合計といちばん使った
 * モデルをグラフの上に出す。指の動きの判定は読み上げのグラフと同じ（`voiceChartGesture.ts`）。
 * 指を離しても選んだ日は残し、`selectionKey`（期間・エージェント）が変わったら外す。幅は自分の `onLayout` で測る。
 */
export const CostDailyChart = memo(function CostDailyChart({ bars, legend, firstLabel, lastLabel, emptyHint, selectionKey }: {
	bars: readonly CostChartBar[];
	legend: readonly CostChartLegendItem[];
	firstLabel: string | undefined;
	lastLabel: string | undefined;
	/** 選んでいないときに上に出す一文。 */
	emptyHint: string;
	selectionKey: string;
}) {
	const [width, setWidth] = useState(0);
	const [selected, setSelected] = useState<number | undefined>(undefined);
	const selectedRef = useRef<number | undefined>(undefined);
	// PanResponder は一度だけ作るので、いまの幅と本数は ref で読む
	const sizeRef = useRef({ width: 0, count: bars.length });
	useEffect(() => {
		sizeRef.current = { width, count: bars.length };
	}, [width, bars.length]);
	useEffect(() => {
		selectedRef.current = undefined;
		setSelected(undefined);
	}, [selectionKey]);
	const onLayout = useCallback((event: LayoutChangeEvent) => {
		const next = Math.round(event.nativeEvent.layout.width);
		setWidth(prev => (prev === next ? prev : next));
	}, []);
	const select = useCallback((index: number | undefined) => {
		if (index === undefined || index === selectedRef.current) {
			return;
		}
		selectedRef.current = index;
		haptic('tick');
		setSelected(index);
	}, []);
	const responder = useMemo(() => {
		let startX = 0;
		let scrubbing = false;
		const indexAt = (x: number) => barIndexAt(x, sizeRef.current.width, sizeRef.current.count);
		return PanResponder.create({
			// 触れた時点では応答者になるだけで、選ばない（タップか、なぞりかを見てから決める）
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
					select(indexAt(startX + gesture.dx));
				}
			},
			// なぞっている間だけ縦のスクロールへ渡さない
			onPanResponderTerminationRequest: () => !scrubbing,
			onPanResponderRelease: (_event, gesture) => {
				if (!scrubbing && isTap(gesture.dx, gesture.dy)) {
					select(indexAt(startX));
				}
				scrubbing = false;
			},
			onPanResponderTerminate: () => {
				scrubbing = false;
			},
		});
	}, [select]);
	const onAccessibilityAction = useCallback((event: AccessibilityActionEvent) => {
		const current = selectedRef.current ?? bars.length - 1;
		const next = event.nativeEvent.actionName === 'increment' ? current + 1 : event.nativeEvent.actionName === 'decrement' ? current - 1 : current;
		select(Math.max(0, Math.min(bars.length - 1, next)));
	}, [select, bars.length]);

	// 期間を変えて本数が減ったら選択を外す
	const shown = selected !== undefined && selected < bars.length ? bars[selected] : undefined;
	const max = Math.max(0.01, ...bars.map(bar => bar.total));
	const gap = bars.length > DENSE_BARS ? BAR_GAP_DENSE : BAR_GAP;
	const dimOthers = shown !== undefined;

	return (
		<View style={styles.box}>
			<Text style={[styles.tip, shown === undefined ? styles.tipHint : undefined]} numberOfLines={1}>
				{shown !== undefined ? <>{`${shown.dayLabel}　`}<Text style={styles.tipValue}>{shown.valueLabel}</Text></> : emptyHint}
			</Text>
			<View
				style={[styles.chart, { gap }]}
				onLayout={onLayout}
				{...responder.panHandlers}
				accessible
				accessibilityRole="adjustable"
				accessibilityLabel="日別のコストのグラフ"
				accessibilityValue={{ text: shown !== undefined ? `${shown.dayLabel} ${shown.valueLabel}` : emptyHint }}
				accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
				onAccessibilityAction={onAccessibilityAction}
			>
				{bars.map((bar, index) => {
					const height = Math.max(MIN_BAR_PERCENT, (bar.total / max) * 100);
					const faded = dimOthers && index !== selected;
					return (
						<View key={bar.key} style={styles.slot} pointerEvents="none">
							<View style={[styles.bar, { height: `${height}%` }, faded ? styles.barFaded : undefined]}>
								{bar.total > 0 ? [...bar.segments].reverse().map(segment => (
									// 合計が 1 未満の日でも棒の高さを埋めるよう、比率で配る（flexGrow の和が 1 未満だと余りが残る）
									<View key={segment.key} style={{ flex: segment.cost / bar.total, backgroundColor: segment.color }} />
								)) : <View style={styles.zero} />}
							</View>
						</View>
					);
				})}
			</View>
			<View style={styles.caption}>
				<Text style={styles.captionText}>{firstLabel ?? ''}</Text>
				<Text style={styles.captionText}>{lastLabel ?? ''}</Text>
			</View>
			{legend.length > 0 ? (
				<View style={styles.legend}>
					{legend.map(item => (
						<View key={item.key} style={styles.legendItem}>
							<View style={[styles.dot, { backgroundColor: item.color }]} />
							<Text style={styles.legendText} numberOfLines={1}>{item.label}</Text>
						</View>
					))}
				</View>
			) : null}
		</View>
	);
});

/** モデルの色の点（モデル別の行・凡例）。 */
export function SeriesDot({ color }: { color: string }) {
	return <View style={[styles.dot, { backgroundColor: color }]} />;
}

const DOT_SIZE = 8;

const styles = StyleSheet.create({
	box: {
		paddingVertical: space.row,
		paddingHorizontal: space.md,
		borderRadius: radius.card,
		backgroundColor: colors.panel,
	},
	tip: {
		fontSize: type.meta,
		color: colors.textDim,
		marginBottom: space.snug,
		fontVariant: ['tabular-nums'],
	},
	tipHint: {
		color: colors.textMuted,
	},
	tipValue: {
		fontWeight: '600',
		color: colors.text,
	},
	chart: {
		height: CHART_HEIGHT,
		flexDirection: 'row',
		alignItems: 'flex-end',
	},
	slot: {
		flex: 1,
		height: '100%',
		justifyContent: 'flex-end',
	},
	bar: {
		width: '100%',
		borderTopLeftRadius: 2,
		borderTopRightRadius: 2,
		overflow: 'hidden',
	},
	barFaded: {
		opacity: alpha.strong,
	},
	zero: {
		flex: 1,
		backgroundColor: colors.raised,
	},
	caption: {
		flexDirection: 'row',
		justifyContent: 'space-between',
		marginTop: space.xs,
	},
	captionText: {
		fontSize: type.caption,
		color: colors.textMuted,
		fontVariant: ['tabular-nums'],
	},
	legend: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		columnGap: space.md,
		rowGap: space.xs,
		marginTop: space.sm,
	},
	legendItem: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.snug,
		maxWidth: '100%',
	},
	legendText: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textDim,
	},
	dot: {
		width: DOT_SIZE,
		height: DOT_SIZE,
		borderRadius: DOT_SIZE / 2,
	},
});
