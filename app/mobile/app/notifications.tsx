// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useMemo, useState } from 'react';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { BellOff, ExternalLink, Trash2 } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { createAgentLatestEntryToken } from '../src/agentNavigation.js';
import { useAppStore, usePcNotifications } from '../src/appState.js';
import { closeOpenedSwipeRow } from '../src/components/swipeRow.js';
import { haptic } from '../src/haptics.js';
import { useParaToast } from '../src/paraToast.js';
import { useNow } from '../src/time.js';
import { ActionSheet, Button, ConfirmDrawer, EmptyState, ListGroup } from '../src/ui/index.js';
import { GroupNote, SettingsScreen } from '../src/features/settings/settingsScaffold.js';
import { NotificationRow } from '../src/features/notifications/notificationRow.js';
import { mergeNotificationLists, notificationPcName, notificationTarget, notificationTitle, type NotificationListEntry } from '../src/features/notifications/notificationListModel.js';
import { openPcRoute } from '../src/features/pc/openPcRoute.js';

/**
 * 通知の一覧（`/notifications`。Orca に無い画面で、モックでは設定の部品で組んでいる）。
 *
 * この一覧に「既読」という状態は無い: 押して開いたもの・消したものは一覧から消え、PC と他の端末の
 * 一覧からも消える（`dismissNotification` / `clearNotifications`）。そのためモックの「すべて既読」は
 * 「すべて消す」にしている（取り消せないので一度確かめる）。
 *
 * 見ている PC の通知だけでなく、接続を保っているほかの PC の通知も新しい順に並べる（`mergeNotificationLists`）。
 * 行き先はその通知の PC の状態で確かめ、消すときもその PC へ伝える。
 *
 * 押したときの行き先は OS の通知のタップと同じ（`notificationDestination`）。この画面を閉じて行き先を開くので、
 * 戻ると一覧ではなく、この画面の下にあった画面へ戻る。下が PC の画面なら、その中で開く（`openPcRoute`。
 * 同じ PC の器は増やさない）。
 */
export default function NotificationsScreen() {
	const router = useRouter();
	const container = useNavigationContainerRef();
	const now = useNow();
	// workspace 本体と PC の一覧（State のたびに作り直される）は購読しない。PC の id と名前だけを選ぶ。
	const { activeNotifications, activePcId, setSelectedWs, setSelectedTerminalKey, clearNotifications, dismissNotification } = useAppStore(useShallow(s => ({
		activeNotifications: s.notifications,
		activePcId: s.activePcId,
		setSelectedWs: s.setSelectedWs,
		setSelectedTerminalKey: s.setSelectedTerminalKey,
		clearNotifications: s.clearNotifications,
		dismissNotification: s.dismissNotification,
	})));
	const pcIds = useAppStore(useShallow(s => s.pcs.map(pc => pc.id)));
	const pcNames = useAppStore(useShallow(s => s.pcs.map(pc => pc.name)));
	const byPc = usePcNotifications(s => s.byPc);
	const entries = useMemo(() => mergeNotificationLists(activeNotifications, activePcId, byPc, pcIds), [activeNotifications, activePcId, byPc, pcIds]);
	const pcs = useMemo(() => pcIds.map((id, index) => ({ id, name: pcNames[index] ?? '' })), [pcIds, pcNames]);
	const [confirming, setConfirming] = useState(false);
	// 長押しのメニュー。閉じる途中も中身を出し続けるよう、開いているかと対象を別に持つ。
	const [menuOpen, setMenuOpen] = useState(false);
	const [menuEntry, setMenuEntry] = useState<NotificationListEntry | undefined>(undefined);

	const dismiss = (entry: NotificationListEntry) => {
		dismissNotification(entry.notification.id, entry.pcId);
	};

	const open = (entry: NotificationListEntry) => {
		haptic('move');
		const { notification } = entry;
		const store = useAppStore.getState();
		// 行き先は通知の PC の状態で確かめる（見ている PC の状態で判定すると、別の PC の通知を「もう無い」と取り違える）。
		const target = notificationTarget(notification, {
			activePcId: store.activePcId,
			pcIds: store.pcs.map(pc => pc.id),
			// 見ている PC は画面の状態（これまでどおり）、見ていない PC はその PC から最後に届いた状態。
			workspaceOf: pcId => (pcId === store.activePcId ? store.workspace : store.pcWorkspaceFor(pcId)),
		}, createAgentLatestEntryToken());
		switch (target.kind) {
			case 'session':
				// 行き先を確かめられてから既読にする（状態が揃う前に有効な通知を消さない）。
				dismiss(entry);
				// 見ている PC のときだけ選択も合わせる（見ていない PC はセッションの画面を開くと切り替わる）。
				// setSelectedWs は selectedTerminalKey を戻すので、この順を守る
				if (target.select) {
					if (target.spaceId !== undefined) {
						setSelectedWs(target.spaceId);
					}
					setSelectedTerminalKey(target.terminalKey);
				}
				openPcRoute(router, container, target.href, 'overlay');
				return;
			case 'pc':
				if (target.dismiss) {
					dismiss(entry);
				}
				openPcRoute(router, container, target.href, 'overlay');
				return;
			case 'wait':
				useParaToast.getState().show({ key: 'notification-wait', text: 'PC から状態を受け取っています。少し待ってから開いてください', icon: 'time-outline', tone: 'info' }, 2_500);
				return;
			case 'missing':
				useParaToast.getState().show({
					key: 'notification-missing',
					text: 'このエージェントはもう見つかりません',
					icon: 'alert-circle-outline',
					tone: 'warn',
					action: { label: '通知を消す', onPress: () => dismiss(entry) },
				}, 4_000);
				return;
		}
	};

	const clearAll = () => {
		const owners = new Set(entries.map(entry => entry.pcId));
		for (const pcId of owners) {
			clearNotifications(pcId);
		}
	};

	return (
		<SettingsScreen
			title="通知"
			onScrollBeginDrag={closeOpenedSwipeRow}
			right={entries.length > 0 ? (
				<Button label="すべて消す" variant="ghost" size="sm" onPress={() => { haptic('move'); setConfirming(true); }} />
			) : undefined}
			footer={(
				<>
					<ConfirmDrawer
						visible={confirming}
						title="通知をすべて消しますか？"
						message={`${entries.length} 件の通知を消します。PC とほかの端末の一覧からも消え、取り消せません（まだ答えていない許可と質問は、PC とほかの端末では残ります）。`}
						confirmLabel="すべて消す"
						onConfirm={clearAll}
						onClose={() => setConfirming(false)}
					/>
					<ActionSheet
						visible={menuOpen}
						title={menuEntry !== undefined ? notificationTitle(menuEntry.notification) : undefined}
						actions={menuEntry === undefined ? [] : [
							{ label: '開く', icon: ExternalLink, onPress: () => open(menuEntry) },
							{ label: 'この通知を消す', icon: Trash2, destructive: true, hint: 'PC とほかの端末の一覧からも消えます', onPress: () => { haptic('danger'); dismiss(menuEntry); } },
						]}
						onClose={() => setMenuOpen(false)}
					/>
				</>
			)}
		>
			{entries.length === 0 ? (
				<EmptyState icon={BellOff} title="通知はありません" body="エージェントが作業を終えたときや、返事を待っているときにここへ届きます。" />
			) : (
				<>
					<ListGroup>
						{entries.map(entry => (
							<NotificationRow
								key={entry.notification.id}
								notification={entry.notification}
								pcName={notificationPcName(entry.notification, pcs, activePcId)}
								now={now}
								onPress={() => open(entry)}
								onMenu={() => { haptic('lift'); setMenuEntry(entry); setMenuOpen(true); }}
								onDismiss={() => dismiss(entry)}
							/>
						))}
					</ListGroup>
					<GroupNote after>通知を押すと、そのエージェントの会話か、その PC の画面を開きます。左へスワイプするか長押しすると、1件ずつ消せます。</GroupNote>
				</>
			)}
		</SettingsScreen>
	);
}
