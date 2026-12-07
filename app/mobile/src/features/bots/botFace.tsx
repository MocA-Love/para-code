// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { memo, useEffect, useRef, type ReactElement } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Polygon, Rect } from 'react-native-svg';
import { useReduceMotion } from '../../hooks/useReduceMotion.js';
import { botFaceMotion, botFacePhaseMs } from './botFaceMotion.js';
import { colors, status } from '../../theme.js';
import type { BotFaceColor, BotFaceShape, BotFaceState } from './bots.js';

/** 顔の色（PC の `.paradis-bot-face[data-color]` に当たるアプリの色）。 */
const FACE_COLORS: Record<BotFaceColor, string> = {
	blue: colors.blue,
	teal: colors.teal,
	green: colors.green,
	amber: colors.amber,
	pink: colors.pink,
	violet: colors.purple,
	red: colors.red,
	orange: colors.orange,
};

export function botFaceColor(color: BotFaceColor): string {
	return FACE_COLORS[color];
}

/** 体の薄さ（PC の帯の CSS と同じ: 起動していない・一時停止中は 0.5、終了した・見つからないは 0.6）。 */
function bodyOpacity(state: BotFaceState): number {
	switch (state) {
		case 'off':
		case 'paused': return 0.5;
		case 'halt': return 0.6;
		default: return 1;
	}
}

/** 目の位置のずれ（PC の帯と同じ: 作業中は右上、見回り中は左）。 */
function eyeShift(state: BotFaceState): { readonly x: number; readonly y: number } {
	switch (state) {
		case 'work': return { x: 7, y: -7 };
		case 'patrol': return { x: -8, y: 0 };
		default: return { x: 0, y: 0 };
	}
}

/** 小道具を出す大きさ（PC の帯と同じ: 「?」と汗は 18pt から、ほかは 22pt から）。 */
const PROPS_ATTENTION_MIN = 18;
const PROPS_ALL_MIN = 22;

/** 体の形（100×100 の枠）。 */
function faceBody(shape: BotFaceShape, fill: string): ReactElement {
	switch (shape) {
		case 'circle': return <Circle cx="50" cy="52" r="42" fill={fill} />;
		case 'squircle': return <Rect x="9" y="11" width="82" height="82" rx="30" fill={fill} />;
		case 'hex': return <Polygon points="50,12 86,31 86,69 50,88 14,69 14,31" fill={fill} stroke={fill} strokeWidth="14" strokeLinejoin="round" />;
		case 'blob': return <Path d="M50 8C78 6 94 30 92 56C90 82 66 94 44 92C20 90 8 70 10 46C12 22 30 10 50 8Z" fill={fill} />;
		case 'drop': return <Path d="M46 6C70 4 90 28 90 56C90 80 72 94 50 94C28 94 10 80 10 58C10 30 24 8 46 6Z" fill={fill} />;
		case 'penta': return <Polygon points="50,14 88,41 74,86 26,86 12,41" fill={fill} stroke={fill} strokeWidth="14" strokeLinejoin="round" />;
	}
}

const EYE_LINE = { fill: 'none', stroke: colors.bg, strokeWidth: 6, strokeLinecap: 'round' as const };
const PROP_LINE = { fill: 'none', stroke: colors.textMuted, strokeWidth: 5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

/** 目（`shifted` が偽なら、見る向きのずれを付けない。動く顔は向きを外の層で動かす）。 */
function faceEyes(state: BotFaceState, shifted: boolean): ReactElement {
	const narrowed = state === 'need' || state === 'halt';
	switch (state) {
		case 'sleep': return (
			<G {...EYE_LINE}>
				<Path d="M32 46Q38 53 44 46" />
				<Path d="M56 44Q62 51 68 44" />
			</G>
		);
		case 'off': return (
			<G {...EYE_LINE}>
				<Path d="M32 48H44" />
				<Path d="M56 46H68" />
			</G>
		);
		default: {
			const shift = shifted ? eyeShift(state) : { x: 0, y: 0 };
			return (
				<G transform={`translate(${shift.x} ${shift.y})`}>
					<Ellipse cx="38" cy="47" rx="5.5" ry={narrowed ? 4.5 : 10} fill={colors.bg} />
					<Ellipse cx="62" cy="45" rx="5.5" ry={narrowed ? 4.5 : 10} fill={colors.bg} />
				</G>
			);
		}
	}
}

/** 作業中の 3 つの点の 1 つ（動く顔は 1 つずつ別の層で光らせる）。 */
function workDot(index: number): ReactElement {
	return <Circle key={index} cx={36 + index * 14} cy="-6" r="4.5" fill={colors.textMuted} />;
}

/** 小道具（`size` が小さいときは出さない）。 */
function faceProps(state: BotFaceState, size: number): ReactElement | null {
	const attentionProps = size >= PROPS_ATTENTION_MIN;
	const allProps = size >= PROPS_ALL_MIN;
	switch (state) {
		case 'work': return allProps ? <G>{[0, 1, 2].map(workDot)}</G> : null;
		case 'patrol': return allProps ? (
			<G {...PROP_LINE}>
				<Circle cx="80" cy="16" r="9" />
				<Path d="M86.5 22.5L95 31" />
			</G>
		) : null;
		case 'sleep': return allProps ? (
			<G {...PROP_LINE} strokeWidth={4}>
				<Path d="M74 8H84L74 18H84" />
				<Path d="M88 -6H95L88 1H95" />
			</G>
		) : null;
		case 'paused': return allProps ? (
			<G fill={colors.textMuted}>
				<Rect x="78" y="2" width="6" height="18" rx="2" />
				<Rect x="89" y="2" width="6" height="18" rx="2" />
			</G>
		) : null;
		case 'ask': return attentionProps ? (
			<G>
				<Circle cx="86" cy="16" r="16" fill={colors.bg} />
				<Path d="M80 11Q80 4 86 4Q92 4 92 10Q92 14 86 17V20" {...PROP_LINE} stroke={status.attention.color} strokeWidth={5.5} />
				<Circle cx="86" cy="27" r="2.6" fill={status.attention.color} />
			</G>
		) : null;
		case 'need': return attentionProps ? (
			<Path d="M86 14C91 22 94 27 94 31A8 8 0 0 1 78 31C78 27 81 22 86 14Z" fill={colors.blue} stroke={colors.bg} strokeWidth={3} />
		) : null;
		default: return null;
	}
}

/** 小道具がはみ出すときは枠を上と右へ広げる（同じ置き場所では様子が変わっても体の大きさは変えない）。 */
function faceViewBox(size: number): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
	return size >= PROPS_ATTENTION_MIN ? { x: 0, y: -12, width: 108, height: 112 } : { x: 0, y: 0, width: 100, height: 100 };
}

/**
 * Bot の顔（PC の `renderParadisBotFace` と同じ形: 100×100 の枠に体と 2 つの目）。
 *
 * `state`（`bots.status.v1` の PC のときだけ。{@link botFaceState}）があれば、PC の帯の顔の止まった姿（動きを切ったときに残る
 * 形）を描く: 眠っている＝閉じた目と「z z」、起動していない＝横の線の目と薄い体、作業中＝上を見る目と 3 つの点、見回り中＝
 * 横を見る目と虫めがね、要対応＝「?」（アプリの要対応の色）、操作が要る＝細めた目と汗、終了した＝細めた目と薄い体、一時停止中＝薄い体と 2 本線。
 * 小道具が枠の外（上）にはみ出すので、そのときは枠を上と右へ広げる（同じ置き場所では様子が変わっても体の大きさは変えない）。
 * `state` が無いとき（古い PC）は今までどおり開いた目で、`dim` なら薄くする。
 *
 * `animated` なら、様子に合わせて動かす（{@link AnimatedBotFace}。PC の今の顔と同じく、見出しや会話の今の顔のように 1 つだけ
 * 出す場所に使う。一覧の顔は止めたまま）。`phaseKey`（Bot の id）で動きの始まりを Bot ごとにずらす。
 */
export const BotFace = memo(function BotFace({ color, shape, size, dim = false, state, animated = false, phaseKey = '' }: { color: BotFaceColor; shape: BotFaceShape; size: number; dim?: boolean; state?: BotFaceState | undefined; animated?: boolean; phaseKey?: string }) {
	const fill = FACE_COLORS[color];
	const body = faceBody(shape, fill);
	if (state === undefined) {
		return (
			<Svg width={size} height={size} viewBox="0 0 100 100" opacity={dim ? 0.45 : 1} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
				{body}
				<Ellipse cx="38" cy="47" rx="5.5" ry="10" fill={colors.bg} />
				<Ellipse cx="62" cy="45" rx="5.5" ry="10" fill={colors.bg} />
			</Svg>
		);
	}
	if (animated) {
		return <AnimatedBotFace fill={fill} shape={shape} size={size} state={state} phaseKey={phaseKey} />;
	}
	const box = faceViewBox(size);
	return (
		<Svg width={size} height={size} viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
			<G opacity={bodyOpacity(state)}>{body}</G>
			{faceEyes(state, true)}
			{faceProps(state, size)}
		</Svg>
	);
});

/**
 * 繰り返しの動きの値（0→1 を `periodMs` で繰り返す）。`enabled` が偽なら 0 のまま（止まった姿）。始まりを `delayMs` ずらす。
 * RN の Animated をネイティブで回す（worklet もコールバックも使わない。止めるのは片付けの `stop` だけ）。
 */
function useFaceLoop(enabled: boolean, periodMs: number, delayMs: number, easing: (value: number) => number): Animated.Value {
	const value = useRef(new Animated.Value(0)).current;
	useEffect(() => {
		value.setValue(0);
		if (!enabled) {
			return undefined;
		}
		const loop = Animated.loop(Animated.timing(value, { toValue: 1, duration: periodMs, easing, isInteraction: false, useNativeDriver: true }));
		const timer = setTimeout(() => loop.start(), delayMs % periodMs);
		return () => {
			clearTimeout(timer);
			loop.stop();
		};
	}, [enabled, periodMs, delayMs, easing, value]);
	return value;
}

const SMOOTH = Easing.inOut(Easing.sin);
const LINEAR = Easing.linear;
const DRIP = Easing.in(Easing.quad);

/**
 * 動く顔。体（目ごと）・目の向き・まばたき・小道具を別々の層（`Animated.View` の中の `Svg`）に描き、層ごとに動かす
 * （ネイティブで回す動きは SVG の属性を動かせないため）。どの様子でも層の形は同じで、止めるときは値を 0 に戻すだけ
 * （止まった姿は {@link BotFace} の止まった顔と同じ形）。動きを減らす設定が入っていれば動かさない。
 */
function AnimatedBotFace({ fill, shape, size, state, phaseKey }: { fill: string; shape: BotFaceShape; size: number; state: BotFaceState; phaseKey: string }) {
	const reduceMotion = useReduceMotion();
	const motion = reduceMotion ? {} : botFaceMotion(state);
	const phase = botFacePhaseMs(phaseKey);
	const box = faceViewBox(size);
	const viewBox = `${box.x} ${box.y} ${box.width} ${box.height}`;
	// 枠の単位から画面の pt へ（Svg は縦横の大きい方に合わせて真ん中に置く）
	const unit = size / Math.max(box.width, box.height);
	const at = (x: number, y: number): [number, number, number] => [(size - box.width * unit) / 2 + (x - box.x) * unit, (size - box.height * unit) / 2 + (y - box.y) * unit, 0];

	const bodyLoop = useFaceLoop(motion.body !== undefined, motion.body?.periodMs ?? 1_000, phase, motion.body?.kind === 'hop' ? LINEAR : SMOOTH);
	const eyesLoop = useFaceLoop(motion.eyes !== undefined, motion.eyes?.periodMs ?? 1_000, phase, SMOOTH);
	const blinkLoop = useFaceLoop(motion.blinkMs !== undefined, motion.blinkMs ?? 1_000, phase, LINEAR);
	const propLoop = useFaceLoop(motion.prop !== undefined && motion.prop.kind !== 'dots', motion.prop?.periodMs ?? 1_000, phase, motion.prop?.kind === 'drip' ? DRIP : SMOOTH);
	const dots = motion.prop?.kind === 'dots';
	const dot0 = useFaceLoop(dots, 1_000, phase, SMOOTH);
	const dot1 = useFaceLoop(dots, 1_000, phase + 200, SMOOTH);
	const dot2 = useFaceLoop(dots, 1_000, phase + 400, SMOOTH);

	const bodyTransform = (() => {
		switch (motion.body?.kind) {
			case 'breathe': return [
				{ scaleX: bodyLoop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.03, 1] }) },
				{ scaleY: bodyLoop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.98, 1] }) },
			];
			case 'nod': return [{ rotate: bodyLoop.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '3deg', '0deg'] }) }];
			// 4 秒に 1 回だけ跳ねる（PC の hop-sometimes: 5% で一番高く、15% で戻る）
			case 'hop': return [
				{ translateY: bodyLoop.interpolate({ inputRange: [0, 0.05, 0.15, 1], outputRange: [0, -10 * unit, 0, 0] }) },
				{ scaleY: bodyLoop.interpolate({ inputRange: [0, 0.05, 0.15, 1], outputRange: [1, 1.04, 1, 1] }) },
			];
			default: return [];
		}
	})();
	const shift = eyeShift(state);
	const eyesTransform = (() => {
		switch (motion.eyes?.kind) {
			case 'look': return [
				{ translateX: eyesLoop.interpolate({ inputRange: [0, 0.33, 0.66, 1], outputRange: [7 * unit, -7 * unit, 0, 7 * unit] }) },
				{ translateY: eyesLoop.interpolate({ inputRange: [0, 0.33, 0.66, 1], outputRange: [-7 * unit, -7 * unit, -8 * unit, -7 * unit] }) },
			];
			case 'scan': return [{ translateX: eyesLoop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-8 * unit, 8 * unit, -8 * unit] }) }];
			default: return [{ translateX: shift.x * unit }, { translateY: shift.y * unit }];
		}
	})();
	const blinkTransform = [{ scaleY: blinkLoop.interpolate({ inputRange: [0, 0.92, 0.96, 1], outputRange: [1, 1, 0.08, 1] }) }];
	const propStyle = (() => {
		switch (motion.prop?.kind) {
			case 'float': return { transform: [{ translateY: propLoop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, -14 * unit, 0] }) }] };
			case 'drip': return {
				opacity: propLoop.interpolate({ inputRange: [0, 0.8, 1], outputRange: [1, 1, 0] }),
				transform: [{ translateY: propLoop.interpolate({ inputRange: [0, 0.8, 1], outputRange: [0, 20 * unit, 25 * unit] }) }],
			};
			default: return undefined;
		}
	})();
	const dotOpacity = (value: Animated.Value) => value.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.35, 1, 0.35] });
	const props = state === 'work' ? null : faceProps(state, size);
	return (
		<View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
			{/* 体と目（体の動きは下端の真ん中を軸にする。PC の transform-origin: 50% 100%） */}
			<Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: at(50, 94), transform: bodyTransform }]}>
				<Svg width={size} height={size} viewBox={viewBox}>
					<G opacity={bodyOpacity(state)}>{faceBody(shape, fill)}</G>
				</Svg>
				<Animated.View style={[StyleSheet.absoluteFill, { transform: eyesTransform }]}>
					<Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: at(50, 46), transform: blinkTransform }]}>
						<Svg width={size} height={size} viewBox={viewBox}>{faceEyes(state, false)}</Svg>
					</Animated.View>
				</Animated.View>
			</Animated.View>
			{props !== null ? (
				<Animated.View style={[StyleSheet.absoluteFill, propStyle]}>
					<Svg width={size} height={size} viewBox={viewBox}>{props}</Svg>
				</Animated.View>
			) : null}
			{state === 'work' && size >= PROPS_ALL_MIN ? [dot0, dot1, dot2].map((value, index) => (
				<Animated.View key={index} style={[StyleSheet.absoluteFill, dots ? { opacity: dotOpacity(value) } : undefined]}>
					<Svg width={size} height={size} viewBox={viewBox}>{workDot(index)}</Svg>
				</Animated.View>
			)) : null}
		</View>
	);
}
