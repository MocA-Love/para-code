// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CircleAlert, CircleCheck, CircleHelp, Unplug } from 'lucide-react-native';
import type { NotifyKind, NotifyPayload } from '@para/protocol';
import { colors, radius, space, type } from '../../theme.js';
import { formatRelativeTime } from '../../time.js';
import { SwipeRow, swipeActionColors } from '../../components/swipeRow.js';
import { Icon, type LucideIcon } from '../../ui/index.js';
import { notificationBody, notificationTitle } from './notificationListModel.js';

/** 出来事ごとのアイコンと色（モックの通知の一覧。色は状態のときだけ: 要対応=赤、エラー=橙、完了=緑）。 */
const KIND_ICON: Record<NotifyKind, { readonly icon: LucideIcon; readonly color: string }> = {
	'agent-question': { icon: CircleHelp, color: colors.red },
	'agent-done': { icon: CircleCheck, color: colors.green },
	'agent-error': { icon: CircleAlert, color: colors.errorOrange },
	'disconnected': { icon: Unplug, color: colors.textMuted },
};

/** アイコンの台（pt。モックの `.nicon` 32×32）。 */
const ICON_TILE = 32;

/**
 * 通知の一覧の1行（モックの `.nrow`）。左に出来事のアイコンの台、見出し（出来事 · スペース）と本文、右に時刻。
 * 押すとそのエージェントのセッション（切断の通知はその PC の画面）を開く。PC が2台以上なら本文の上に PC の名前を添える。
 *
 * 1件だけ消す手段は3つ: 左へスワイプして「消す」、長押しのメニュー（`onMenu`。iPad のポインタでも届く）、
 * VoiceOver の操作「消す」。消すと PC とほかの端末からも消えて取り消せないので、引き切っただけでは消さない。
 */
export function NotificationRow({ notification, pcName, now, onPress, onMenu, onDismiss }: {
	notification: NotifyPayload;
	/** 通知の PC の名前（PC が1台なら undefined。`notificationPcName`）。 */
	pcName: string | undefined;
	now: number;
	onPress: () => void;
	onMenu: () => void;
	onDismiss: () => void;
}) {
	const kind = KIND_ICON[notification.kind] ?? KIND_ICON['agent-done'];
	const title = notificationTitle(notification);
	const body = notificationBody(notification);
	return (
		<SwipeRow
			direction="left"
			bottomInset={0}
			actions={[{ key: 'dismiss', label: '消す', icon: 'trash-outline', color: swipeActionColors.destructive, haptic: 'danger', onPress: onDismiss }]}
		>
			<Pressable
				onPress={onPress}
				delayLongPress={400}
				onLongPress={onMenu}
				style={({ pressed }) => [styles.row, pressed ? styles.pressed : undefined]}
				accessibilityRole="button"
				accessibilityLabel={[title, pcName, body].filter(part => part !== undefined).join('、')}
				accessibilityHint="操作から、この通知を消せます"
				accessibilityActions={[{ name: 'dismiss', label: '消す' }]}
				onAccessibilityAction={event => {
					if (event.nativeEvent.actionName === 'dismiss') {
						onDismiss();
					}
				}}
			>
				<View style={styles.icon}><Icon icon={kind.icon} color={kind.color} /></View>
				<View style={styles.body}>
					<Text style={styles.title} numberOfLines={1}>{title}</Text>
					{pcName !== undefined ? <Text style={styles.pc} numberOfLines={1}>{pcName}</Text> : null}
					<Text style={styles.text} numberOfLines={2}>{body}</Text>
				</View>
				<Text style={styles.time}>{formatRelativeTime(notification.at, now)}</Text>
			</Pressable>
		</SwipeRow>
	);
}

const styles = StyleSheet.create({
	row: {
		flexDirection: 'row',
		// スワイプで横へずらしたとき、下の「消す」が透けないように地を塗る。
		backgroundColor: colors.panel,
		alignItems: 'flex-start',
		gap: space.row,
		paddingVertical: space.md,
		paddingHorizontal: space.rowInset,
	},
	pressed: {
		backgroundColor: colors.raised,
	},
	icon: {
		width: ICON_TILE,
		height: ICON_TILE,
		borderRadius: radius.row,
		backgroundColor: colors.raised,
		alignItems: 'center',
		justifyContent: 'center',
	},
	body: {
		flex: 1,
		minWidth: 0,
	},
	title: {
		fontSize: type.label,
		fontWeight: '600',
		color: colors.text,
	},
	pc: {
		fontSize: type.caption,
		color: colors.textMuted,
		marginTop: 2,
	},
	text: {
		fontSize: type.meta,
		lineHeight: 16,
		color: colors.textDim,
		marginTop: 2,
	},
	time: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
});
