// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Activity, Bell, Info, LayoutGrid, ListChecks, MessageSquare, MessageSquareReply, Monitor, Palette, ScrollText, Terminal, Vibrate } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../src/appState.js';
import { APP_VERSION } from '../../src/components/updateSheet.js';
import { haptic } from '../../src/haptics.js';
import { useHapticPreference } from '../../src/hapticPreference.js';
import { useParaToast } from '../../src/paraToast.js';
import { notificationSettingsSummary } from '../../src/notificationSettingsSummary.js';
import { routes, type RouteHref } from '../../src/routes.js';
import { ListGroup, ListRow, THEME_COLOR_SLOTS, isDefaultThemeColor, useThemeColorStore } from '../../src/ui/index.js';
import { effectiveSessionView, useSessionViewPreference } from '../../src/features/settings/onboardingStore.js';
import { useQuickReplyList } from '../../src/features/settings/quickRepliesStore.js';
import { GroupHeader, GroupNote, SettingsScreen, SettingsSwitch } from '../../src/features/settings/settingsScaffold.js';
import type { NotificationPermissionState } from '../../src/features/settings/onboardingPlan.js';
import { readNotificationPermissionOrUnknown } from '../../src/features/settings/onboardingStore.js';
import { terminalSettingsSummary } from '../../src/features/settings/settingsSummary.js';
import { useAppIsActive } from '../../src/hooks/useAppIsActive.js';
import { settingsRoutes } from '../../src/features/settings/settingsRoutes.js';

/**
 * 設定（`/settings`。Orca の settings のリスト、モックの「設定」）。
 * 各ページへの行を「表示・操作 / 通知 / PC・接続 / その他」の 4 つの束に分けて並べ、行の右に今の状態（実際に効いている値）を
 * 出して開かなくても分かるようにする（0.12.43 ST-04）。
 *
 * 並びはモックに合わせる（ターミナル → 会話の表示 → 通知と音声 → …）。会話の表示の下に、モックに無い
 * クイック返信（会話画面の入力欄の上のチップ）と色（主ボタン・自分の発言・リンクの色）と、ホーム画面・ロック画面の
 * ウィジェットの見た目を足している。モックの「音声」「通知」は
 * Para Code では1ページ（通知と音声）にまとまっている。Para Code に無いもの（プライバシーポリシー・
 * サポート）は置かず、トラブルシューティングは「接続の記録」（W2-22）として PC の下に置いている。モックに無いコマンドプリセットを足している。
 */
export default function SettingsScreenRoute() {
	const router = useRouter();
	const { notifyPrefs, notifyOtherPcs, voiceDesired, terminalPrefs, pcCount } = useAppStore(useShallow(s => ({
		notifyPrefs: s.notifyPrefs,
		notifyOtherPcs: s.notifyOtherPcs,
		voiceDesired: s.voiceNotifications.desired,
		terminalPrefs: s.terminalPrefs,
		pcCount: s.pcs.length,
	})));
	const sessionView = useSessionViewPreference(effectiveSessionView);
	const loadSessionView = useSessionViewPreference(s => s.load);
	useEffect(() => { void loadSessionView(); }, [loadSessionView]);
	const quickReplies = useQuickReplyList();
	const customColorCount = useThemeColorStore(s => THEME_COLOR_SLOTS.filter(slot => !isDefaultThemeColor(s.settings, slot)).length);
	const hapticsEnabled = useHapticPreference(s => s.enabled);
	// 通知の要約は OS の許可も見る（許可していなければスイッチがオンでも届かない）。設定アプリから戻ったときも読み直す
	const [permission, setPermission] = useState<NotificationPermissionState | 'unknown' | undefined>(undefined);
	const appActive = useAppIsActive();
	useFocusEffect(useCallback(() => {
		if (!appActive) {
			return undefined;
		}
		let cancelled = false;
		void readNotificationPermissionOrUnknown().then(next => {
			if (!cancelled) {
				setPermission(next);
			}
		});
		return () => { cancelled = true; };
	}, [appActive]));
	// 起動時に読めなかった（Keychain がロック中など）ときはここで読み直す
	useEffect(() => { void useHapticPreference.getState().load(); }, []);
	const open = (href: RouteHref) => {
		haptic('move');
		router.push(href);
	};
	const setHapticsEnabled = (enabled: boolean) => {
		useHapticPreference.getState().setEnabled(enabled).catch(() => {
			useParaToast.getState().show({ key: 'haptics-save', text: '保存できませんでした', icon: 'alert-circle-outline', tone: 'warn' }, 2_500);
		});
	};
	return (
		<SettingsScreen title="設定">
			<GroupHeader title="表示・操作" first />
			<ListGroup>
				<ListRow icon={Terminal} label="ターミナル" value={terminalSettingsSummary(terminalPrefs)} trailing="chevron" onPress={() => open(routes.settings('terminal'))} />
				<ListRow icon={MessageSquare} label="会話の表示" value={sessionView === 'chat' ? 'チャット' : 'ターミナル'} trailing="chevron" onPress={() => open(settingsRoutes.sessionView())} />
				<ListRow
					icon={MessageSquareReply}
					label="クイック返信"
					value={quickReplies === undefined ? undefined : quickReplies.length > 0 ? `${quickReplies.length} 件` : 'なし'}
					trailing="chevron"
					onPress={() => open(settingsRoutes.quickReplies())}
				/>
				<ListRow icon={ListChecks} label="コマンドプリセット" trailing="chevron" onPress={() => open(routes.settings('presets'))} />
				<ListRow
					icon={Palette}
					label="色"
					value={customColorCount > 0 ? `${customColorCount} か所を変更` : '既定'}
					trailing="chevron"
					onPress={() => open(settingsRoutes.colors())}
				/>
				<ListRow icon={LayoutGrid} label="ウィジェット" trailing="chevron" onPress={() => open(settingsRoutes.widgets())} />
				<ListRow
					icon={Vibrate}
					label="触覚フィードバック"
					trailing={<SettingsSwitch value={hapticsEnabled} onValueChange={setHapticsEnabled} accessibilityLabel="触覚フィードバック" />}
				/>
			</ListGroup>
			<GroupNote after>触覚フィードバックは、送信・長押し・画面の移動などで端末を軽く震わせます。iPad では動作しません。</GroupNote>
			<GroupHeader title="通知" />
			<ListGroup>
				<ListRow
					icon={Bell}
					label="通知と音声"
					value={notificationSettingsSummary({ agentDone: notifyPrefs.agentDone, agentQuestion: notifyPrefs.agentQuestion, notifyOtherPcs, voice: voiceDesired, ...(permission !== undefined ? { permission } : {}) })}
					trailing="chevron"
					onPress={() => open(routes.settings('notifications'))}
				/>
			</ListGroup>
			<GroupHeader title="PC・接続" />
			<ListGroup>
				<ListRow icon={Monitor} label="PC" value={pcCount > 0 ? `${pcCount} 台` : undefined} trailing="chevron" onPress={() => open(routes.settings('pcs'))} />
				<ListRow icon={ScrollText} label="接続の記録" trailing="chevron" onPress={() => open(settingsRoutes.connectionLog())} />
			</ListGroup>
			<GroupHeader title="その他" />
			<ListGroup>
				<ListRow icon={Activity} label="使用量" trailing="chevron" onPress={() => open(routes.settings('usage'))} />
				<ListRow icon={Info} label="このアプリについて" value={APP_VERSION} trailing="chevron" onPress={() => open(routes.settings('about'))} />
			</ListGroup>
		</SettingsScreen>
	);
}
