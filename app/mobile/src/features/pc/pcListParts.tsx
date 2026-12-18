// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronRight, CircleArrowUp, Folder, KeyRound, Pin, Plus, SquareTerminal, TriangleAlert, Unplug } from 'lucide-react-native';
import { hitSlopToMinimum } from '../../components/hitSlop.js';
import { haptic } from '../../haptics.js';
import type { HomeStatusBucket } from '../../homeSort.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { colors, radius, space, type } from '../../theme.js';
import { EmptyState, Icon, agentDotColor, iconSize, useThemeColors } from '../../ui/index.js';
import { PAIRING_REJECTED_HINT, PAIRING_REJECTED_LABEL } from '../../pcStatus.js';
import { updateRequiredCopy, type UpdateTarget } from '../../pcCompat.js';

/** 状態のまとまり → 点の色（theme の状態の色。待機は薄めた灰）。 */
export function bucketDotColor(bucket: HomeStatusBucket): string {
	return agentDotColor(bucket === 'waiting' ? 'attention' : bucket === 'working' ? 'running' : bucket);
}

/**
 * 段の見出し（モックの `.secthdr`）。押すと段を畳む／開く。
 * 頭の印はピン留めならピン、スペースならスペースの色のフォルダ、状態なら状態の点。
 * `top` は PC のセクションの見出し（一段大きな文字。`dotColor` があれば名前の前に色の点）。
 * `tag` はスペースのセクションの名前（名前の右の小さな札）。
 * `terminal` の印と `indent` は Rex の節の中のセッションの小見出し（一段下げる）。
 */
export function SectionToggle({ title, count, collapsed, onToggle, icon, iconColor, bucket, top = false, dotColor, tag, indent = false }: {
	title: string;
	count: number;
	collapsed: boolean;
	onToggle: () => void;
	icon?: 'pin' | 'folder' | 'terminal';
	iconColor?: string;
	bucket?: HomeStatusBucket;
	top?: boolean;
	dotColor?: string;
	tag?: string;
	indent?: boolean;
}) {
	return (
		<Pressable
			style={[styles.section, top ? styles.sectionTop : undefined, indent ? styles.sectionIndent : undefined]}
			hitSlop={hitSlopToMinimum(SECTION_HEIGHT)}
			onPress={() => {
				haptic('move');
				onToggle();
			}}
			accessibilityRole="button"
			accessibilityState={{ expanded: !collapsed }}
			accessibilityLabel={tag !== undefined ? `${title}、${tag} ${count}件` : `${title} ${count}件`}
		>
			<Icon icon={collapsed ? ChevronRight : ChevronDown} size={iconSize.xs} color={colors.textMuted} />
			{icon === 'pin' ? <Icon icon={Pin} size={iconSize.xs} color={colors.textMuted} /> : null}
			{icon === 'folder' ? <Icon icon={Folder} size={iconSize.sm} color={iconColor ?? colors.textMuted} /> : null}
			{icon === 'terminal' ? <Icon icon={SquareTerminal} size={iconSize.sm} color={iconColor ?? colors.textMuted} /> : null}
			{bucket !== undefined ? <View style={[styles.sectionDot, { backgroundColor: bucketDotColor(bucket) }]} /> : null}
			{dotColor !== undefined ? <View style={[styles.sectionDot, { backgroundColor: dotColor }]} /> : null}
			{/* スペースの見出し（「リポジトリ / ワークツリー」）は狭い列で末尾が切れると同じリポジトリのワークツリーを見分けられないので、中を省く */}
			<Text style={[styles.sectionTitle, top ? styles.sectionTitleTop : undefined]} numberOfLines={1} ellipsizeMode={top ? 'tail' : 'middle'}>{title}</Text>
			{tag !== undefined ? <Text style={styles.sectionTag} numberOfLines={1}>{tag}</Text> : null}
			<Text style={styles.sectionCount}>{count}</Text>
		</Pressable>
	);
}

/** 右下の白い ＋（モックの `.fab`。48×48）。エージェントの起動シートを開く。色は設定 → 色の「主ボタン」。 */
export function LaunchFab({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
	const insets = useStableInsets();
	const theme = useThemeColors();
	return (
		<Pressable
			style={({ pressed }) => [
				styles.fab,
				{ bottom: insets.bottom + space.xl, backgroundColor: pressed ? theme.primaryPressed : theme.primary },
				disabled ? styles.fabDisabled : undefined,
			]}
			onPress={() => {
				haptic('move');
				onPress();
			}}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel="エージェントを起動"
			accessibilityState={{ disabled }}
		>
			<Icon icon={Plus} size={FAB_ICON} color={theme.onPrimary} strokeWidth={2.75} />
		</Pressable>
	);
}

/** ＋の大きさ（一覧の下を空ける量の計算にも使う）。 */
export const FAB_SIZE = 48;

/**
 * つながっていない PC を開いたときの中身（モックの Mac mini）。上に帯で「接続できません」、
 * 真ん中に「デスクトップに届きません」と再接続。
 */
export function PcOfflineState({ name, lastOnline, onReconnect, pairingRejected = false, onRepair }: {
	name: string;
	/** 最後につながっていた時刻の相対表記（「2時間前」）。分からなければ undefined。 */
	lastOnline: string | undefined;
	onReconnect: () => void;
	/**
	 * リレーがこの端末の資格を拒んだ（`isPairingRejected`）。再接続しても直らないので、
	 * 同じ形のまま文言とボタンを再ペアリングへ差し替える。
	 */
	pairingRejected?: boolean;
	onRepair?: () => void;
}) {
	return (
		<View style={styles.offline}>
			<View style={styles.banner}>
				<Icon icon={TriangleAlert} size={iconSize.sm} color={pairingRejected ? colors.red : colors.amber} />
				<Text style={styles.bannerText}>
					{pairingRejected ? `${name} とのペアリングが使えなくなっています。` : `${name} に接続できません。`}
					{!pairingRejected && lastOnline !== undefined ? `最後に接続したのは ${lastOnline}です。` : ''}
				</Text>
			</View>
			<EmptyState
				icon={pairingRejected ? KeyRound : Unplug}
				title={pairingRejected ? `${PAIRING_REJECTED_LABEL}です` : 'PC に届きません'}
				body={pairingRejected ? PAIRING_REJECTED_HINT : 'PC の電源と Para Code が起動しているかを確かめて、再接続してください。'}
				action={pairingRejected && onRepair !== undefined ? { label: 'ペアリングし直す', onPress: onRepair } : { label: '再接続', onPress: onReconnect }}
			/>
		</View>
	);
}

/**
 * PC と版が合わないときの中身（W2-17）。再接続しても直らないので、どちらを更新すべきかを言い分ける。
 * `target` が `app` ならこのアプリ、`pc` なら PC の Para Code を更新する。
 * 更新した後は「再確認」でつなぎ直せば、合う版の State が届いた時点で一覧に戻る。
 */
export function PcUpdateRequiredState({ name, target, onRecheck }: {
	name: string;
	target: UpdateTarget;
	onRecheck: () => void;
}) {
	const copy = updateRequiredCopy(target, name);
	return (
		<View style={styles.offline}>
			<View style={styles.banner}>
				<Icon icon={TriangleAlert} size={iconSize.sm} color={colors.amber} />
				<Text style={styles.bannerText}>{`${name} とは通信の版が合いません。`}</Text>
			</View>
			<EmptyState
				icon={CircleArrowUp}
				title={copy.title}
				body={copy.body}
				action={{ label: '再確認', onPress: onRecheck }}
			/>
		</View>
	);
}

/** モックの寸法（pt）。 */
const SECTION_HEIGHT = 30;
const FAB_ICON = 24;
const SECTION_DOT = 8;
/** スペースのセクションの札の幅の上限（長い名前でスペースの名前を押し出さない）。 */
const SECTION_TAG_MAX_WIDTH = 120;

const styles = StyleSheet.create({
	section: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingTop: space.md,
		paddingBottom: space.xs,
		paddingHorizontal: space.lg,
	},
	sectionDot: {
		width: SECTION_DOT,
		height: SECTION_DOT,
		borderRadius: radius.pill,
	},
	sectionTitle: {
		flexShrink: 1,
		fontSize: type.caption,
		fontWeight: '600',
		letterSpacing: 0.5,
		color: colors.textMuted,
	},
	sectionCount: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	sectionTop: {
		paddingTop: space.lg,
	},
	sectionIndent: {
		paddingLeft: space.lg + space.md,
		paddingTop: space.sm,
	},
	sectionTitleTop: {
		fontSize: type.label,
		letterSpacing: 0,
		color: colors.text,
	},
	sectionTag: {
		flexShrink: 2,
		maxWidth: SECTION_TAG_MAX_WIDTH,
		fontSize: type.badge,
		color: colors.textDim,
		paddingHorizontal: space.snug,
		paddingVertical: 1,
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
		overflow: 'hidden',
	},
	fab: {
		position: 'absolute',
		right: space.lg,
		width: FAB_SIZE,
		height: FAB_SIZE,
		borderRadius: radius.pill,
		alignItems: 'center',
		justifyContent: 'center',
		shadowColor: colors.shadow,
		shadowOffset: { width: 0, height: 2 },
		shadowOpacity: 0.25,
		shadowRadius: 4,
		elevation: 4,
	},
	fabDisabled: {
		opacity: 0.45,
	},
	offline: {
		flex: 1,
	},
	banner: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		marginTop: space.sm,
		marginHorizontal: space.lg,
		paddingVertical: space.sm,
		paddingHorizontal: space.md,
		borderRadius: radius.button,
		backgroundColor: colors.raised,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
	},
	bannerText: {
		flex: 1,
		fontSize: type.meta,
		color: colors.text,
	},
});
