// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../appState.js';
import { useAppLocked } from '../appLock.js';
import { useParaToast, type ParaToast } from '../paraToast.js';
import { useStableInsets } from '../hooks/useStableInsets.js';
import { haptic } from '../haptics.js';
import { alpha, colors, HIT_SIZE, radius, space, type, withAlpha } from '../theme.js';
import { useThemeColors } from './themeColorsStore.js';
import { toastPlacement, useToastAnchor } from './toastAnchor.js';
import { toastToneColor } from './toastTone.js';

/**
 * 一時的なお知らせ（モックの `.toast`）。画面の下寄りに浮かぶ小さな札で、数秒で消える。
 * 下に帯（クイック返信・入力欄）を持つ画面では、その帯のすぐ上に出す（帯に重ねない。`toastAnchor.ts`）。
 *
 * 出すのは既存のストア（`src/paraToast.ts` の `useParaToast().show(...)`）で、表示はルートに1つだけ置く
 * {@link ToastHost} が受け持つ。画面から直接この部品を描かない。
 *
 * ```ts
 * useParaToast.getState().show({ key: 'copied', text: 'コピーしました', icon: 'copy-outline', tone: 'done' }, 1_900);
 * ```
 * `tone` の色（`toastTone.ts`）で左のアイコンと縁を描き分ける。面は染めない。`spinner` のときはアイコンの代わりに回る輪を出す。
 */
export function Toast({ toast, onAction }: { toast: ParaToast; onAction?: () => void }) {
	const theme = useThemeColors();
	const toneColor = toastToneColor(toast.tone, theme.accent);
	return (
		<View style={[styles.toast, toast.tone !== 'info' ? { borderColor: withAlpha(toneColor, alpha.line) ?? toneColor } : null]}>
			<View style={styles.iconCol}>
				{toast.spinner === true
					? <ActivityIndicator size="small" color={toneColor} />
					: <Ionicons name={toast.icon} size={18} color={toneColor} />}
			</View>
			<View style={styles.textCol}>
				<Text style={styles.text} numberOfLines={2} accessibilityLiveRegion="polite">{toast.text}</Text>
				{toast.sub !== undefined && toast.sub.length > 0 ? <Text style={styles.sub} numberOfLines={1}>{toast.sub}</Text> : null}
			</View>
			{toast.action !== undefined ? (
				<Pressable onPress={onAction} style={styles.actionHit} accessibilityRole="button" accessibilityLabel={toast.action.label}>
					<Text style={[styles.action, { color: theme.accent }]}>{toast.action.label}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

/**
 * 「別のPCへ切り替わりました」をお知らせに流す（通知のタップなどで自動で切り替わったとき）。
 * 旧 `src/components/paraToast.tsx` の同名の処理を引き継いだもの。旧ファイルは段階8で消す。
 */
function usePcSwitchToast(): void {
	const { notice, pcs, switchPc, dismissNotice } = useAppStore(useShallow(s => ({
		notice: s.pcSwitchNotice, pcs: s.pcs, switchPc: s.switchPc, dismissNotice: s.dismissPcSwitchNotice,
	})));
	const show = useParaToast(s => s.show);
	useEffect(() => {
		if (notice === undefined) {
			return;
		}
		const previous = notice.previousPcId !== undefined ? pcs.find(pc => pc.id === notice.previousPcId) : undefined;
		show({
			key: `pc-switch:${notice.pcId}`,
			text: `${notice.name} に切り替えました`,
			icon: 'desktop-outline',
			tone: 'info',
			...(previous !== undefined ? { action: { label: '戻る', onPress: () => switchPc(previous.id) } } : {}),
		}, 6_000);
		dismissNotice();
	}, [notice, pcs, show, switchPc, dismissNotice]);
}

/**
 * お知らせを VoiceOver で読み上げる。`accessibilityLiveRegion` は Android でしか効かないので、iOS ではここで知らせる。
 * 表示の層は Modal の中にも置くので、二重に読まないようルートの {@link ToastHost} だけが呼ぶ。ロック中は描かないので読まない。
 */
function useToastAnnouncement(): void {
	const current = useParaToast(s => s.current);
	const locked = useAppLocked();
	useEffect(() => {
		if (Platform.OS !== 'ios' || current === undefined || locked) {
			return;
		}
		AccessibilityInfo.announceForAccessibility(current.sub !== undefined && current.sub.length > 0 ? `${current.text}、${current.sub}` : current.text);
	}, [current, locked]);
}

/** 出入りの時間（ms。モックの `tin` は 0.2 秒）。 */
const IN_MS = 200;
const OUT_MS = 160;

/** お知らせを出す唯一の場所。ルートレイアウト（`app/_layout.tsx`）に1つだけ置く。 */
export function ToastHost() {
	usePcSwitchToast();
	useToastAnnouncement();
	return <ToastLayer followAnchor />;
}

/**
 * RN の `Modal` の中で出したお知らせを見せる層（ファイルのビューアなど）。ルートの {@link ToastHost} は Modal の下に隠れるので、
 * Modal の木の中にこれを 1 つ置く。中身は同じストアを読むだけで、PC の切り替えの知らせは出さない（ルートが受け持つ）。
 * Modal は下の画面の帯を覆うので、帯の手がかり（`toastAnchor.ts`）は使わない。
 */
export function ModalToastHost() {
	return <ToastLayer followAnchor={false} />;
}

function ToastLayer({ followAnchor }: { followAnchor: boolean }) {
	const insets = useStableInsets();
	const window = useWindowDimensions();
	const anchor = useToastAnchor(s => s.rect);
	const placement = toastPlacement(followAnchor ? anchor : undefined, window, insets.bottom);
	const { current, hide } = useParaToast(useShallow(s => ({ current: s.current, hide: s.hide })));
	// ロック中は出さない（画面はロック画面の下に残るので、ここで止める）。
	const locked = useAppLocked();
	const anim = useRef(new Animated.Value(0)).current;
	// 消える動きの間も中身を描き続けるため、消え切るまで直前の内容を持つ。
	const [shown, setShown] = useState<ParaToast | undefined>(current);
	if (current !== undefined && current !== shown) {
		setShown(current);
	}

	useEffect(() => {
		if (current !== undefined) {
			const enter = Animated.timing(anim, { toValue: 1, duration: IN_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true });
			enter.start();
			return () => enter.stop();
		}
		const leave = Animated.timing(anim, { toValue: 0, duration: OUT_MS, easing: Easing.in(Easing.cubic), useNativeDriver: true });
		leave.start();
		// 完了のコールバックで捨てると、木から外れた後に走ったときに落ちる経路を踏むのでタイマーにする。
		const timer = setTimeout(() => setShown(undefined), OUT_MS + 40);
		return () => {
			leave.stop();
			clearTimeout(timer);
		};
	}, [current, anim]);

	if (shown === undefined || locked) {
		return null;
	}
	const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [6, 0] });
	return (
		<View style={[styles.host, placement.width !== undefined ? { left: placement.left, width: placement.width, right: undefined } : null, { bottom: placement.bottom }]} pointerEvents={current !== undefined && shown.action !== undefined ? 'box-none' : 'none'}>
			<Animated.View style={{ opacity: anim, transform: [{ translateY }] }}>
				<Toast
					toast={shown}
					onAction={() => {
						haptic('commit');
						shown.action?.onPress();
						hide();
					}}
				/>
			</Animated.View>
		</View>
	);
}


/** 札の最大幅（pt）。iPhone SE の 320pt でも左右に余白が残る。 */
const TOAST_MAX_WIDTH = 300;

const styles = StyleSheet.create({
	host: {
		position: 'absolute',
		left: 0,
		right: 0,
		alignItems: 'center',
	},
	toast: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.md,
		maxWidth: TOAST_MAX_WIDTH,
		backgroundColor: colors.raised,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
		borderRadius: radius.button,
		paddingVertical: space.sm,
		paddingHorizontal: space.lg,
		shadowColor: colors.shadow,
		shadowOffset: { width: 0, height: 4 },
		// 浮いている面の影はシート（bottomDrawer.tsx）と同じ濃さと半径にする。
		shadowOpacity: 0.2,
		shadowRadius: 10,
		elevation: 6,
	},
	/** 左のアイコン（種別の色）。2 行の札では 2 行の真ん中に置く。 */
	iconCol: {
		width: 20,
		alignItems: 'center',
		justifyContent: 'center',
	},
	textCol: {
		flexShrink: 1,
	},
	text: {
		fontSize: type.label,
		color: colors.text,
	},
	sub: {
		fontSize: type.meta,
		color: colors.textMuted,
		marginTop: 2,
	},
	/**
	 * 「戻る」の当たり判定。hitSlop では足りない（Fabric の iOS は親の札の枠の外の点を子へ渡さない）ので、押せる要素自体を
	 * 縦 44pt にする。札の上下の余白（space.sm）を負の余白で打ち消し、押せる範囲は札の高さいっぱい（札は 44pt になる）、
	 * 右は札の端まで広げる。
	 */
	actionHit: {
		minHeight: HIT_SIZE,
		justifyContent: 'center',
		marginVertical: -space.sm,
		marginRight: -space.lg,
		paddingRight: space.lg,
		paddingLeft: space.md,
		marginLeft: -space.md,
	},
	action: {
		fontSize: type.label,
		fontWeight: '600',
		color: colors.accent,
	},
});
