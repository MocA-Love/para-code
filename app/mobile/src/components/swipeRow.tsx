// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Extrapolation, interpolate, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { CARD_GAP, CARD_WIDTH, cardEdgeIndex, swipeGeometry } from './swipeRowGeometry.js';
import { colors, radius, squircle, type } from '../theme.js';
import { spring } from '../motion.js';
import { EDGE_RELEASE, haptic, prepareHaptic, type HapticToken } from '../haptics.js';

/**
 * 一覧の行を横スワイプして操作するための包み。
 *
 * RNGHの`ReanimatedSwipeable`は使わない。あれは動く幅をアクション面の`measure()`から
 * 決めるため、この一覧では幅が取れずに**指を横に動かしても行が1pxも動かない**うえ、
 * 横方向のジェスチャだけは掴んでしまい、ホームの全画面スワイプ（ドロワーを開く）まで
 * 効かなくなった。ここでは幅を定数で持ち、自前のPanで動かす。
 *
 * **`direction`の向きにしか反応しない**のが要点。ホームは左スワイプだけを取るので、
 * 右スワイプはそのままドロワーへ抜ける（アーカイブ画面はドロワーの対象外なので逆向き）。
 *
 * 動きは2段階。浅く引くと**開いたまま止まり**、カードを狙って押せる。深く引き切ると
 * `fullSwipe` を付けたものが横に伸びてそのまま実行される。**取り返しのつかない操作
 * （削除）には `fullSwipe` を付けない**。勢いよく払っただけで消えてしまうため。
 *
 * カードは行の端に近いものから1枚ずつ、小さく淡い状態（scale 0.55, opacity 0）から実寸
 * （scale 1, opacity 1）へポップして生える。引いた距離が`cardStep`ぶんの区間を通過する間だけ
 * 対応するカードを動かす（LINEのスワイプアクションと同じ見え方）。窓でクリップすると全カードが
 * 同じ場所で急に切り替わって見えるため、ここは幾何ではなく透明度・拡大率で見せる。
 */

export interface SwipeAction {
	key: string;
	label: string;
	icon: keyof typeof Ionicons.glyphMap;
	/** カードの地の色。 */
	color: string;
	onPress: () => void;
	/** 引き切ったときに伸びて実行されるか。破壊的な操作には付けないこと。 */
	fullSwipe?: boolean;
	/** 実行したときの触覚（既定は `commit`。取り消せない操作なら `danger`）。 */
	haptic?: HapticToken;
}

/**
 * 開いている行は常に1つだけにする。
 *
 * 段階1（開いたまま止まる）を入れると「指を離せば必ず閉じる」という前提が崩れるので、
 * 何もしないと開きっぱなしの行が一覧に散らばる。次を開くとき前のを閉じることで、
 * 画面のどこかに押し忘れたカードが残っている状態を作らない。
 */
let openedRowCloser: (() => void) | undefined;

/**
 * 開いている行があれば閉じる。スクロール開始（`onScrollBeginDrag`）など、一覧全体の操作の
 * 契機で呼ぶ。開いたままのアクションカードは「押し忘れ」であり、その近くを狙ったタップが
 * カードの即時実行（ack/archive）を踏んでしまうため、スクロールし始めたら畳ませる。
 */
export function closeOpenedSwipeRow(): void {
	openedRowCloser?.();
}

export function SwipeRow({ direction, actions, children, panLocked, bottomInset = ROW_BOTTOM_MARGIN }: {
	/** 'left' は指を左へ引く（右側からアクションが出る）。'right' はその逆。 */
	direction: 'left' | 'right';
	actions: readonly SwipeAction[];
	children: ReactNode;
	/** 長押しメニュー表示中など、この行のPanを一時的に無効化したいときに立てる。 */
	panLocked?: boolean;
	/**
	 * カードの下端を行の下端からどれだけ上げるか（pt）。既定はエージェントの行の下マージンぶん。
	 * 下マージンの無い行（`ListGroup` の中の行など）は 0 を渡す。
	 */
	bottomInset?: number;
}) {
	const dx = useSharedValue(0);
	const toLeft = direction === 'left';
	const { openDistance, fullSwipeAt, limit, cardStep } = swipeGeometry(actions.length);
	const fullSwipeAction = actions.find(action => action.fullSwipe === true);
	// 開いている間は逆向きにも掴む。そうしないと閉じる手段が「カードを押す＝何か実行する」
	// しか無くなる（行本体を押すとエージェント詳細へ行ってしまう）。
	const [opened, setOpened] = useState(false);

	const close = useCallback(() => { setOpened(false); dx.value = withSpring(0, spring.swipe); }, [dx]);
	const closeRef = useRef(close);
	closeRef.current = close;
	// 画面から消えるときは台帳からも外す。消えた行の閉じる処理を後から呼ぶと、
	// 別の行が閉じられないまま残る。
	useEffect(() => () => { if (openedRowCloser === closeRef.current) { openedRowCloser = undefined; } }, []);

	/** 台帳から自分を外す。**自分が登録者のときだけ**外すこと（他の行の記録を消すと、
	    その行が開いたまま誰にも閉じられなくなる）。 */
	const unregister = useCallback(() => {
		if (openedRowCloser === closeRef.current) {
			openedRowCloser = undefined;
		}
	}, []);

	const settle = useCallback((next: 'open' | 'closed' | 'full') => {
		if (next === 'open') {
			if (openedRowCloser !== undefined && openedRowCloser !== closeRef.current) {
				openedRowCloser();
			}
			openedRowCloser = closeRef.current;
			setOpened(true);
			haptic('tick');
			dx.value = withSpring(toLeft ? -openDistance : openDistance, spring.swipe);
			return;
		}
		unregister();
		setOpened(false);
		dx.value = withSpring(0, spring.swipe);
		if (next === 'full' && fullSwipeAction !== undefined) {
			haptic(fullSwipeAction.haptic ?? 'commit');
			fullSwipeAction.onPress();
		}
	}, [dx, fullSwipeAction, openDistance, toLeft, unregister]);

	const runAction = useCallback((action: SwipeAction) => {
		haptic(action.haptic ?? 'commit');
		close();
		setOpened(false);
		unregister();
		action.onPress();
	}, [close, unregister]);

	const startX = useSharedValue(0);
	const passedFull = useSharedValue(false);

	const pan = useMemo(() => Gesture.Pan()
		// 判定も含めてJSスレッドで走らせる。worklet から `runOnJS` で予約した処理は、
		// 予約した側が木から外れた後に走ると解放済みの参照を触って落ちる（worklets の
		// 既知の不具合）。片付けた行はまさにその場で消えるので、ここが最も踏みやすい。
		.runOnJS(true)
		// 長押しメニューの表示中は掴まない。メニュー成立後に指が横へずれると、背面の
		// 行だけが動いて浮かせたクローン（メニュー側で固定描画）とズレるため。
		.enabled(!panLocked)
		// 閉じている間はこの向きのときだけ掴む。逆向きは触らないので、ドロワーや縦スクロールを
		// 妨げない。開いている間だけ両方向を掴んで、引き戻して閉じられるようにする。
		.activeOffsetX(opened ? [-14, 14] : toLeft ? -14 : 14)
		.failOffsetY([-12, 12])
		.onBegin(() => {
			startX.value = dx.value;
			passedFull.value = false;
			// 引き切りの手応え（edge）に備えて温めておく
			if (fullSwipeAction !== undefined) {
				prepareHaptic('edge');
				// 戻ったときの 1 打は Core Haptics なので、エンジンも非同期に起こしておく
				prepareHaptic('edge', EDGE_RELEASE);
			}
		})
		.onUpdate(event => {
			const next = startX.value + event.translationX;
			dx.value = toLeft ? Math.min(0, Math.max(next, -limit)) : Math.max(0, Math.min(next, limit));
			if (fullSwipeAction !== undefined) {
				const past = Math.abs(dx.value) >= fullSwipeAt;
				if (past !== passedFull.value) {
					passedFull.value = past;
					// 引き切ったことを、指を離す前に手応えで返す。離してから初めて分かると
					// 「やめる」判断ができない。戻ったときは弱く返す。
					haptic('edge', past ? undefined : EDGE_RELEASE);
				}
			}
		})
		.onEnd((event, success) => {
			// success=false はシステムに奪われた終了（着信バナー等による CANCELLED）。
			// 指を離した判断ではないので fullSwipe は発火させない——アーカイブが「押して
			// もいないのに実行される」より、開いたまま止まるほうが被害が小さい。
			if (!success) {
				settle(Math.abs(dx.value) > openDistance * 0.5 ? 'open' : 'closed');
				return;
			}
			const travelled = Math.abs(dx.value);
			const flung = toLeft ? event.velocityX < -700 : event.velocityX > 700;
			if (fullSwipeAction !== undefined && travelled >= fullSwipeAt) {
				settle('full');
				return;
			}
			settle(travelled > openDistance * 0.5 || flung ? 'open' : 'closed');
		}), [dx, startX, passedFull, toLeft, opened, panLocked, limit, fullSwipeAt, fullSwipeAction, openDistance, settle]);

	const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: dx.value }] }));
	// 引き切ったときに窓いっぱいへ広がる面。ここだけは従来どおり幅そのものを引いた距離に
	// 合わせて伸ばす（カードのポップとは別の見せ方）。
	const fullStyle = useAnimatedStyle(() => {
		const travelled = Math.abs(dx.value);
		return { width: travelled, opacity: travelled >= fullSwipeAt ? 1 : 0 };
	});

	// 出すものが無いなら掴まない。掴むと、動かないのに他の行を閉じてしまう。
	if (actions.length === 0) {
		return <View style={styles.wrap}>{children}</View>;
	}

	return (
		<View style={styles.wrap}>
			{/* opacity 0のカードも指を拾ってしまうので、閉じている間は触れさせない。
			    ツリーの形は変えず、pointerEventsの値だけを開閉に合わせて切り替える。
			    VoiceOverにも同じ理屈が要る——pointerEventsは読み上げ対象からは外さないので、
			    閉じている間は明示的にアクセシビリティツリーからも隠す。 */}
			<View
				style={[styles.cards, toLeft ? styles.cardsRight : styles.cardsLeft, { bottom: bottomInset }]}
				pointerEvents={opened ? 'auto' : 'none'}
				accessibilityElementsHidden={!opened}
				importantForAccessibility={opened ? 'auto' : 'no-hide-descendants'}
			>
				{actions.map((action, i) => (
					<SwipeCard
						key={action.key}
						action={action}
						// 端に近いカードほど先に生える。並び順の反転はテスト済みの純関数に任せる。
						edgeIndex={cardEdgeIndex(direction, i, actions.length)}
						step={cardStep}
						dx={dx}
						onPress={() => runAction(action)}
					/>
				))}
			</View>
			{fullSwipeAction !== undefined ? (
				<Animated.View
					style={[styles.full, toLeft ? styles.fullRight : styles.fullLeft, { bottom: bottomInset, backgroundColor: fullSwipeAction.color }, fullStyle]}
					pointerEvents="none"
				>
					<Ionicons name={fullSwipeAction.icon} size={17} color="#fff" />
					<Text style={styles.cardText}>{fullSwipeAction.label}</Text>
				</Animated.View>
			) : null}
			<GestureDetector gesture={pan}>
				<Animated.View style={rowStyle}>{children}</Animated.View>
			</GestureDetector>
		</View>
	);
}

/**
 * アクションカード1枚。端からの並び順`edgeIndex`と引いた距離`dx`から、自分に割り当てられた
 * 区間`[edgeIndex*step, (edgeIndex+1)*step]`の中でのみ`opacity`/`scale`を動かす。
 * worklet内で完結させ、`runOnJS`は呼び出し元のPanと同じ理由で使わない。
 */
function SwipeCard({ action, edgeIndex, step, dx, onPress }: {
	action: SwipeAction;
	edgeIndex: number;
	step: number;
	dx: SharedValue<number>;
	onPress: () => void;
}) {
	const style = useAnimatedStyle(() => {
		const progress = interpolate(
			Math.abs(dx.value),
			[edgeIndex * step, (edgeIndex + 1) * step],
			[0, 1],
			Extrapolation.CLAMP,
		);
		return { opacity: progress, transform: [{ scale: interpolate(progress, [0, 1], [0.55, 1]) }] };
	});
	return (
		<Animated.View style={style}>
			<Pressable
				style={({ pressed }) => [styles.card, { backgroundColor: action.color }, pressed && styles.cardPressed]}
				onPress={onPress}
				accessibilityRole="button"
				accessibilityLabel={action.label}
			>
				<Ionicons name={action.icon} size={17} color="#fff" />
				<Text style={styles.cardText}>{action.label}</Text>
			</Pressable>
		</Animated.View>
	);
}

/** エージェントの行（agentRowStyles.container）の下マージン（pt）。カードの既定の下端。 */
const ROW_BOTTOM_MARGIN = 8;

const styles = StyleSheet.create({
	wrap: { position: 'relative' },
	// 行（agentRowStyles.container）の下マージン8ぶんを避け、行と同じ高さに揃える。
	// カードはここに定位置で置く。窓クリップは廃止したので、この位置がそのままカードの実位置になる。
	cards: { position: 'absolute', top: 0, bottom: ROW_BOTTOM_MARGIN, flexDirection: 'row', gap: CARD_GAP },
	cardsRight: { right: 0 },
	cardsLeft: { left: 0 },
	card: {
		// ポップ用のラッパー（Animated.View）の中に入ったので、高さはflexで親いっぱいまで
		// 伸ばす。書かないと中身の高さ（アイコン+ラベル）まで縮んで行より小さい札になる。
		flex: 1,
		width: CARD_WIDTH, alignItems: 'center', justifyContent: 'center', gap: 5,
		borderRadius: radius.card, ...squircle,
	},
	cardPressed: { opacity: 0.72 },
	cardText: { color: '#fff', fontSize: type.caption, fontWeight: '700' },
	// 引き切ったときに窓いっぱいへ広がる面。幅はfullStyleで引いた距離に合わせて伸ばすので、
	// ここでは行に近い側（right/left）へ寄せる位置決めだけを持つ。中身はその面のさらに
	// 行に近い側へ寄せる（指の先に付いてくる）。
	full: { position: 'absolute', top: 0, bottom: ROW_BOTTOM_MARGIN, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: radius.card, ...squircle },
	fullRight: { right: 0, justifyContent: 'flex-end', paddingRight: 26 },
	fullLeft: { left: 0, justifyContent: 'flex-start', paddingLeft: 26 },
});

/** スワイプのアクション面の色。危険なものだけ赤で、他は地の濃さで段階を付ける。 */
export const swipeActionColors = {
	neutral: '#3a3a44',
	strong: '#4a4a56',
	// 面としての赤。文字色の red をそのまま地に使うと明るすぎて、白抜きの文字が読めない。
	destructive: colors.redStrong,
} as const;
