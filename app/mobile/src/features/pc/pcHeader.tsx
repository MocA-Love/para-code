// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { createContext, useContext, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Bell, ChevronLeft, Ellipsis, Funnel, Layers, PanelLeftClose, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { hitSlopToMinimum } from '../../components/hitSlop.js';
import { haptic } from '../../haptics.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { PointerHover } from '../../ipad/pointerHover.js';
import { useWindowControlsInset } from '../../ipad/windowControls.js';
import { colors, radius, space, type } from '../../theme.js';
import { Icon, connectionColor, iconSize, useThemeColors, type ConnectionKind, type LucideIcon } from '../../ui/index.js';

/**
 * PC の画面の2段のヘッダー（Orca の host-screen-header。モックの `.chrome`）。
 *  - 上段: 戻る（32）・状態の点と PC 名（15/600）・その下の補足（12）・切れているときの「再接続」
 *  - 下段（ツールバー）: 絞り込みのチップ・並び順・グループ・右端のアイコン（通知・検索・その他）
 */
export function PcHeader({ name, kind, detail, pairingRejected = false, onReconnect, onBack, onCollapse, toolbar, search }: {
	name: string;
	kind: ConnectionKind;
	detail: string;
	/** リレーがこの端末の資格を拒んだ（`isPairingRejected`）。定期的な再確認の間も点を赤のままにする。 */
	pairingRejected?: boolean;
	/** 渡すと右上に「再接続」を出す（つながっていないとき）。 */
	onReconnect?: () => void;
	/** 戻る（PC の一覧へ）。省略すると前の画面へ。 */
	onBack?: () => void;
	/** 渡すと右上に「サイドバーを隠す」を出す（iPad の2列でセッションを開いているとき）。 */
	onCollapse?: () => void;
	toolbar: ReactNode;
	/** 検索欄（開いているときだけ渡す）。 */
	search?: ReactNode;
}) {
	const router = useRouter();
	const insets = useStableInsets();
	// iPad のウィンドウアプリで左上に出る操作ボタンの右から始める（上段だけ。下段のツールバーはボタンより下）。
	const controlsInset = useWindowControlsInset();
	// ツールバーが狭い（iPad の2列の左の列など）ときは、並び順・グループの今の値の文字を隠してアイコンだけにする。
	// 要素は出し入れせず、文字のスタイルだけを変える（ツリーの形を幅で変えない）。
	const [toolbarWidth, setToolbarWidth] = useState(0);
	const compact = toolbarWidth > 0 && toolbarWidth < COMPACT_TOOLBAR_WIDTH;
	const goBack = () => {
		haptic('move');
		if (onBack !== undefined) {
			onBack();
			return;
		}
		if (router.canGoBack()) {
			router.back();
		} else {
			router.replace('/');
		}
	};
	return (
		<View style={[styles.chrome, { paddingTop: insets.top }]}>
			<View style={[styles.status, controlsInset > 0 ? { paddingLeft: space.lg + controlsInset } : undefined]}>
				<Pressable
					style={({ pressed }) => [styles.back, pressed ? styles.pressed : undefined]}
					hitSlop={hitSlopToMinimum(BACK_SIZE, BACK_SIZE)}
					onPress={goBack}
					accessibilityRole="button"
					accessibilityLabel="PC の一覧へ戻る"
				>
					<Icon icon={ChevronLeft} size={iconSize.back} color={colors.text} />
				</Pressable>
				<View style={styles.identity}>
					<View style={styles.nameLine}>
						<View style={[styles.dot, { backgroundColor: kind === 'connected' ? connectionColor(kind) : kind === 'connecting' && !pairingRejected ? colors.amber : colors.red }]} />
						<Text style={styles.name} numberOfLines={1} accessibilityRole="header">{name}</Text>
					</View>
					<Text style={styles.detail} numberOfLines={1}>{detail}</Text>
				</View>
				{onReconnect !== undefined ? (
					<Pressable
						style={({ pressed }) => [styles.reconnect, pressed ? styles.pressed : undefined]}
						hitSlop={hitSlopToMinimum(RECONNECT_HEIGHT)}
						onPress={onReconnect}
						accessibilityRole="button"
						accessibilityLabel="再接続"
					>
						<Text style={styles.reconnectText}>再接続</Text>
					</Pressable>
				) : null}
				{onCollapse !== undefined ? (
					<PointerHover effect="highlight" cornerRadius={radius.button}>
						<Pressable
							style={({ pressed }) => [styles.collapse, pressed ? styles.pressed : undefined]}
							hitSlop={hitSlopToMinimum(COLLAPSE_SIZE, COLLAPSE_SIZE)}
							onPress={() => { haptic('move'); onCollapse(); }}
							accessibilityRole="button"
							accessibilityLabel="サイドバーを隠す"
							accessibilityHint={'⌘\\ でも隠せます'}
						>
							<Icon icon={PanelLeftClose} size={iconSize.sm} color={colors.textDim} />
						</Pressable>
					</PointerHover>
				) : null}
			</View>
			<View style={styles.toolbar} onLayout={event => setToolbarWidth(event.nativeEvent.layout.width)}>
				<ToolbarCompact.Provider value={compact}>{toolbar}</ToolbarCompact.Provider>
			</View>
			{search}
		</View>
	);
}

/**
 * ツールバーの左端の「絞り込み」のチップ（選んでいる数を添える）。種類を絞っているときは
 * 「絞り込み」の代わりに種類の名前を出し、何で絞っているかを一覧から分かるようにする（例「エージェント・2」）。
 */
export function FilterChip({ count, kind, onPress }: { count: number; kind?: string; onPress: () => void }) {
	const on = count > 0 || kind !== undefined;
	const label = kind !== undefined ? (count > 0 ? `${kind} · ${count}` : kind) : (count > 0 ? `絞り込み ${count}` : '絞り込み');
	return (
		<Pressable
			style={({ pressed }) => [styles.chip, on ? styles.chipOn : undefined, pressed ? styles.pressed : undefined]}
			hitSlop={hitSlopToMinimum(CHIP_HEIGHT)}
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={on ? `絞り込み、${[kind, count > 0 ? `${count}件選択中` : undefined].filter(part => part !== undefined).join('、')}` : '絞り込み'}
		>
			<Icon icon={Funnel} size={iconSize.xs} color={on ? colors.text : colors.textDim} />
			<Text style={[styles.chipText, on ? styles.chipTextOn : undefined]} numberOfLines={1}>{label}</Text>
		</Pressable>
	);
}

/** ツールバーが狭いか（`PcHeader` が幅から決める）。 */
const ToolbarCompact = createContext(false);

/** 並び順・グループの切り替え（アイコンと今の値）。ツールバーが狭いときは今の値の文字を隠す。 */
export function ModeButton({ kind, label, onPress }: { kind: 'sort' | 'group'; label: string; onPress: () => void }) {
	const compact = useContext(ToolbarCompact);
	return (
		<Pressable
			style={({ pressed }) => [styles.mode, pressed ? styles.pressed : undefined]}
			hitSlop={hitSlopToMinimum(CHIP_HEIGHT)}
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={kind === 'sort' ? `並び順、${label}` : `グループ、${label}`}
		>
			<Icon icon={kind === 'sort' ? SlidersHorizontal : Layers} size={iconSize.sm} color={colors.textDim} />
			<Text style={[styles.modeText, compact ? styles.hidden : undefined]} numberOfLines={1}>{label}</Text>
		</Pressable>
	);
}

/** ツールバーの右端のアイコン（枠 32×32pt、当たり判定は 44pt）。 */
export function ToolbarIcon({ icon, label, onPress, badge, badgeTone = 'alert', badgeLabel = '件', disabled = false }: {
	icon: LucideIcon;
	label: string;
	onPress: () => void;
	badge?: number;
	/** `alert` は未読などの赤、`neutral` はしまってある数など注意を引かない灰。 */
	badgeTone?: 'alert' | 'neutral';
	/** 読み上げで数の後に続ける語（「その他、3件をアーカイブ中」）。 */
	badgeLabel?: string;
	disabled?: boolean;
}) {
	return (
		<PointerHover effect="highlight" cornerRadius={radius.button}>
		<Pressable
			style={({ pressed }) => [styles.toolIcon, pressed ? styles.pressed : undefined, disabled ? styles.disabled : undefined]}
			hitSlop={hitSlopToMinimum(TOOL_ICON_HEIGHT, TOOL_ICON_WIDTH)}
			onPress={onPress}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={badge !== undefined && badge > 0 ? `${label}、${badge}${badgeLabel}` : label}
			accessibilityState={{ disabled }}
		>
			<Icon icon={icon} size={iconSize.md} color={colors.textDim} />
			{badge !== undefined && badge > 0 ? (
				<View style={[styles.badge, badgeTone === 'neutral' ? styles.badgeNeutral : undefined]}><Text style={[styles.badgeText, badgeTone === 'neutral' ? styles.badgeTextNeutral : undefined]}>{badge > 99 ? '99+' : badge}</Text></View>
			) : null}
		</Pressable>
		</PointerHover>
	);
}

/**
 * ツールバーの右端のアイコンの並び（左から 通知・検索・その他）。アーカイブと使用量は「その他」のメニューに入れる
 * （右端に4つ並べると当たり判定が重なり、押し間違えるため）。
 *
 * 1つの枠は 32pt 幅で間を 12pt 空ける。当たり判定を 44pt まで広げても（左右 6pt ずつ）隣と重ならない。
 * 未読の数は通知に、しまってある数は「その他」に添え、メニューを開かなくても分かるようにする。
 */
export function ToolbarRight({ archivedCount, unread, searching, onMore, onNotifications, onToggleSearch }: {
	archivedCount: number;
	unread: number;
	searching: boolean;
	/** 「その他」のメニュー（アーカイブ・使用量）を開く。 */
	onMore: () => void;
	onNotifications: () => void;
	onToggleSearch: () => void;
}) {
	return (
		<>
			<View style={styles.spacer} />
			<View style={styles.toolIcons}>
				<ToolbarIcon icon={Bell} label="通知" badge={unread} onPress={onNotifications} />
				<ToolbarIcon icon={searching ? X : Search} label={searching ? '検索を閉じる' : '検索'} onPress={onToggleSearch} />
				<ToolbarIcon icon={Ellipsis} label="その他" badge={archivedCount} badgeTone="neutral" badgeLabel="件をアーカイブ中" onPress={onMore} />
			</View>
		</>
	);
}

/**
 * ヘッダーの下の検索欄（モックの `.searchbar`）。`autoFocus` は検索を開いた操作のときだけ渡す
 * （開いたまま画面が作り直されたとき、例えば iPad の2列 ⇄ 1列 でキーボードを出さないため）。
 */
export function PcSearchBar({ value, onChange, autoFocus = true }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
	const theme = useThemeColors();
	return (
		<View style={styles.searchBar}>
			<View style={styles.searchField}>
				<Icon icon={Search} size={iconSize.md} color={colors.textMuted} />
				<TextInput
					style={styles.searchInput}
					value={value}
					onChangeText={onChange}
					placeholder="エージェントやスペースを検索…"
					placeholderTextColor={colors.textMuted}
					selectionColor={theme.accent}
					autoFocus={autoFocus}
					autoCapitalize="none"
					autoCorrect={false}
					keyboardAppearance="dark"
					returnKeyType="search"
					clearButtonMode="while-editing"
					accessibilityLabel="検索"
				/>
			</View>
		</View>
	);
}

/** モックの寸法（pt）。 */
const BACK_SIZE = 32;
const RECONNECT_HEIGHT = 26;
const CHIP_HEIGHT = 26;
/** 右端のアイコンの枠（幅・高さ）と間。幅 + 間 = 44 にして、広げた当たり判定を隣と重ねない。 */
const TOOL_ICON_WIDTH = 32;
const TOOL_ICON_HEIGHT = 32;
const TOOL_ICON_GAP = space.md;
/** 「サイドバーを隠す」の見た目の大きさ（pt。モックの `.sbcollapse`）。当たり判定は 44 に広げる。 */
const COLLAPSE_SIZE = 28;
const SEARCH_HEIGHT = 36;
/**
 * これより狭いツールバー（pt）では、並び順・グループの文字を隠す。375pt 以上の iPhone では出し、
 * iPad の2列の左の列（280〜560。既定の幅で 340 前後）では隠す。
 */
const COMPACT_TOOLBAR_WIDTH = 360;
const DOT_SIZE = 8;

const styles = StyleSheet.create({
	chrome: {
		backgroundColor: colors.panel,
		borderBottomWidth: 1,
		borderBottomColor: colors.border,
	},
	status: {
		flexDirection: 'row',
		alignItems: 'center',
		minHeight: 34,
		paddingTop: space.xs,
		paddingHorizontal: space.lg,
		paddingBottom: space.xs,
	},
	back: {
		width: BACK_SIZE,
		height: BACK_SIZE,
		borderRadius: radius.pill,
		alignItems: 'center',
		justifyContent: 'center',
		marginRight: space.xs,
	},
	identity: {
		flex: 1,
		minWidth: 0,
		marginRight: space.md,
	},
	nameLine: {
		flexDirection: 'row',
		alignItems: 'center',
		minWidth: 0,
	},
	dot: {
		width: DOT_SIZE,
		height: DOT_SIZE,
		borderRadius: radius.pill,
		marginRight: space.sm,
	},
	name: {
		flex: 1,
		fontSize: type.input,
		fontWeight: '600',
		color: colors.text,
	},
	detail: {
		marginLeft: space.lg,
		fontSize: type.meta,
		color: colors.textDim,
	},
	collapse: {
		width: COLLAPSE_SIZE,
		height: COLLAPSE_SIZE,
		borderRadius: radius.button,
		alignItems: 'center',
		justifyContent: 'center',
		marginLeft: space.xs,
	},
	reconnect: {
		minHeight: RECONNECT_HEIGHT,
		justifyContent: 'center',
		paddingHorizontal: space.sm,
		borderRadius: radius.button,
		backgroundColor: colors.panel,
		borderWidth: 1,
		borderColor: colors.border,
	},
	reconnectText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.text,
	},
	toolbar: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.snug,
		paddingVertical: space.snug,
		paddingHorizontal: space.md,
		borderTopWidth: 1,
		borderTopColor: colors.border,
	},
	chip: {
		// 種類の名前（「エージェント・2」）で伸びたとき、iPad の狭い左の列でも並び替え・グループのボタンを押し出さない。
		flexShrink: 1,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		minHeight: CHIP_HEIGHT,
		paddingHorizontal: space.row,
		borderRadius: radius.group,
		borderWidth: 1,
		borderColor: colors.border,
	},
	chipOn: {
		borderColor: colors.textDim,
		backgroundColor: colors.raised,
	},
	chipText: {
		flexShrink: 1,
		fontSize: type.meta,
		color: colors.textDim,
	},
	chipTextOn: {
		color: colors.text,
	},
	mode: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		minHeight: CHIP_HEIGHT,
		paddingHorizontal: space.snug,
		flexShrink: 1,
	},
	modeText: {
		flexShrink: 1,
		fontSize: type.meta,
		color: colors.textDim,
	},
	spacer: {
		flex: 1,
	},
	hidden: {
		display: 'none',
	},
	toolIcons: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: TOOL_ICON_GAP,
	},
	toolIcon: {
		width: TOOL_ICON_WIDTH,
		height: TOOL_ICON_HEIGHT,
		borderRadius: radius.button,
		alignItems: 'center',
		justifyContent: 'center',
	},
	badge: {
		position: 'absolute',
		top: 0,
		right: 2,
		minWidth: 16,
		height: 16,
		borderRadius: radius.pill,
		backgroundColor: colors.red,
		alignItems: 'center',
		justifyContent: 'center',
		paddingHorizontal: space.xs,
	},
	badgeText: {
		fontSize: type.badge,
		fontWeight: '700',
		color: colors.onRed,
	},
	badgeNeutral: {
		backgroundColor: colors.raised,
		borderWidth: 1,
		borderColor: colors.border,
	},
	badgeTextNeutral: {
		color: colors.textDim,
	},
	pressed: {
		backgroundColor: colors.raised,
	},
	disabled: {
		opacity: 0.45,
	},
	searchBar: {
		paddingVertical: space.sm,
		paddingHorizontal: space.md,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: colors.border,
	},
	searchField: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		height: SEARCH_HEIGHT,
		borderRadius: radius.tile,
		backgroundColor: colors.raised,
		paddingHorizontal: space.row,
	},
	searchInput: {
		flex: 1,
		minWidth: 0,
		fontSize: type.input,
		color: colors.text,
		paddingVertical: 0,
	},
});
