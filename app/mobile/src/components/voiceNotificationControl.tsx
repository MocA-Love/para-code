// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppStore } from '../appState.js';
import { VoiceNotificationDrawer } from '../features/settings/voiceNotificationDrawer.js';
import { colors, radius, squircle } from '../theme.js';
import { haptic } from '../haptics.js';

/**
 * **今の画面（`app/`）からはたどれない。** 読むのは旧ホーム（`legacy-screens/`）と、テストからしか読まれない
 * `homeHeaderActions.tsx` だけ（0.12.43 の ST-03 で確認）。音声通知の入口は設定 →「通知と音声」の {@link VoiceNotificationDrawer}。
 *
 * 旧ホーム（`legacy-screens/`）のヘッダーの音声ボタン。押して開く中身は、設定 →「通知と音声」と同じ
 * {@link VoiceNotificationDrawer}（入口によって見た目と文言が変わらないよう、旧来のシートはここでは描かない）。
 * `visible` を渡すとボタンを出さず、ドロワーの見え隠れだけを呼び出し側が持つ。
 */
export function VoiceNotificationControl({ visible, onClose }: {
	visible?: boolean;
	onClose?: () => void;
} = {}) {
	const [internalVisible, setInternalVisible] = useState(false);
	const active = useAppStore(state => state.voiceNotifications.desired);
	const sheetVisible = visible ?? internalVisible;
	const closeSheet = () => {
		if (visible === undefined) {
			setInternalVisible(false);
		} else {
			onClose?.();
		}
	};

	return (
		<>
			{visible === undefined ? (
				<Pressable
					style={({ pressed }) => [styles.headerButton, active && styles.headerButtonActive, pressed && styles.headerButtonPressed]}
					hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
					onPress={() => { haptic('move'); setInternalVisible(true); }}
					accessibilityRole="button"
					accessibilityLabel={active ? '音声通知を受信中' : '音声通知を開始'}
				>
					<Ionicons name={active ? 'volume-high' : 'volume-high-outline'} size={17} color={active ? colors.accent : colors.text} />
					{active ? <View style={styles.liveBadge} /> : null}
				</Pressable>
			) : null}
			<VoiceNotificationDrawer visible={sheetVisible} onClose={closeSheet} />
		</>
	);
}

const styles = StyleSheet.create({
	headerButton: { width: 34, height: 34, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
	headerButtonActive: { backgroundColor: colors.accentWash },
	headerButtonPressed: { backgroundColor: colors.borderStrong },
	liveBadge: { position: 'absolute', top: 0, right: 0, width: 9, height: 9, borderRadius: radius.pill, ...squircle, backgroundColor: colors.green, borderWidth: 2, borderColor: colors.bg },
});
