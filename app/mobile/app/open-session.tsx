// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useRef } from 'react';
import { AccessibilityInfo, ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useNavigationContainerRef, useRouter } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';
import { createAgentLatestEntryToken } from '../src/agentNavigation.js';
import { useAppStore } from '../src/appState.js';
import { openSessionTarget, type OpenSessionTarget } from '../src/features/links/openSessionTarget.js';
import { isPcPath } from '../src/features/links/runningPcLink.js';
import { openPcRoute } from '../src/features/pc/openPcRoute.js';
import { firstParam, routes } from '../src/routes.js';
import { haptic } from '../src/haptics.js';
import { useParaToast } from '../src/paraToast.js';
import { colors, space, type } from '../src/theme.js';
import { Button, Screen } from '../src/ui/index.js';

/** PC の状態を待つ上限。過ぎたらホームへ（オフラインのまま開かれたときに止まらないように）。 */
const WAIT_LIMIT_MS = 8_000;

/**
 * 中継の画面（`/open-session?latest=…`）。Live Activity の旧 URL（`paracode-mobile:///agent`）は
 * `app/+native-intent.tsx` がここへ書き換える。台帳と PC の状態が揃うのを待って、要対応のエージェントの
 * セッション（無ければホーム）を開く。この画面は閉じるか行き先に置き換えるので、戻る履歴には残らない。
 * この画面の下が PC の画面なら、その中で開く（同じ PC の器は増やさない。規則は `src/features/pc/pcOpenPlan.ts`）。
 *
 * `latest`（会話を最新まで送る一度限りの印）は旧 `/agent` のクエリの意味のまま引き継ぐ。付いていなければ
 * 通知のタップと同じく新しく作る。
 *
 * `to`（PC の中の画面のパス）が付いていれば、待たずにそこを開く。アプリが起動している間に届いた
 * PC の中の画面へのリンクを、`app/+native-intent.tsx` がここ経由に書き換えたもの（`runningPcLink.ts`）。
 */
export default function OpenSessionScreen() {
	const router = useRouter();
	const container = useNavigationContainerRef();
	const params = useLocalSearchParams<{ latest?: string | string[]; to?: string | string[] }>();
	const latest = firstParam(params.latest);
	const relayTarget = firstParam(params.to);
	// 行き先だけを購読する（workspace 本体を購読すると PC の再送のたびに描き直す）。
	const target = useAppStore(useShallow((s): OpenSessionTarget => openSessionTarget({
		ready: s.ready,
		pcCount: s.pcs.length,
		activePcId: s.activePcId,
		workspace: s.workspace,
	})));
	const doneRef = useRef(false);

	useEffect(() => {
		if (doneRef.current || relayTarget === undefined) {
			return;
		}
		doneRef.current = true;
		if (isPcPath(relayTarget)) {
			// この画面の下が PC の画面ならその中で開き、同じ画面が出ていれば閉じるだけ（`openPcRoute`）。
			openPcRoute(router, container, relayTarget, 'overlay');
		} else {
			goHome(router);
		}
	}, [relayTarget, router, container]);

	useEffect(() => {
		if (doneRef.current || relayTarget !== undefined || target.kind === 'wait') {
			return;
		}
		doneRef.current = true;
		switch (target.kind) {
			case 'home':
				goHome(router);
				return;
			case 'pc':
				openPcRoute(router, container, routes.pc(target.pcId), 'overlay');
				return;
			case 'bot':
				openPcRoute(router, container, routes.bot(target.pcId, target.botId, 'chat'), 'overlay');
				return;
			case 'session': {
				// 旧来の部品やストアの操作が既定の対象にしている選択も合わせる（通知のタップと同じ）。
				// setSelectedWs は selectedTerminalKey を戻すので、この順を守る。
				const store = useAppStore.getState();
				store.setSelectedWs(target.spaceId);
				store.setSelectedTerminalKey(target.terminalKey);
				openPcRoute(router, container, routes.session(target.pcId, target.spaceId, {
					tab: { kind: 'terminal', terminalKey: target.terminalKey },
					latest: latest ?? createAgentLatestEntryToken(),
				}), 'overlay');
				return;
			}
		}
	}, [target, latest, relayTarget, router, container]);

	useEffect(() => {
		const timer = setTimeout(() => {
			if (!doneRef.current) {
				doneRef.current = true;
				// 何も言わずにホームへ戻すと、押したリンクが無視されたように見える。理由を一言添える。
				useParaToast.getState().show({ key: 'open-session-timeout', text: 'セッションを開けませんでした', sub: 'PC の状態が届くまでに時間がかかったため、ホームに戻りました', icon: 'time-outline', tone: 'info' }, 3_500);
				goHome(router);
			}
		}, WAIT_LIMIT_MS);
		return () => clearTimeout(timer);
	}, [router]);

	// VoiceOver に待っていることを伝える（accessibilityLiveRegion は iOS では効かない）。
	useEffect(() => {
		AccessibilityInfo.announceForAccessibility('セッションを開いています');
	}, []);

	const cancel = () => {
		if (doneRef.current) {
			return;
		}
		doneRef.current = true;
		haptic('move');
		goHome(router);
	};

	return (
		<Screen>
			<View style={styles.center}>
				<ActivityIndicator color={colors.textDim} />
				<Text style={styles.text}>セッションを開いています…</Text>
				<Button label="キャンセル" variant="ghost" onPress={cancel} />
			</View>
		</Screen>
	);
}

const styles = StyleSheet.create({
	center: {
		flex: 1,
		alignItems: 'center',
		justifyContent: 'center',
		gap: space.md,
		paddingHorizontal: space.xl,
	},
	text: {
		fontSize: type.body,
		color: colors.textDim,
		textAlign: 'center',
	},
});

/**
 * ホームへ戻す。下にホームがあれば（積まれた中継の画面なら）そこまで閉じる。`replace` だとホームの上に
 * もう 1 枚ホームが積まれ、スワイプで戻るとまたホームが出る。
 */
function goHome(router: ReturnType<typeof useRouter>): void {
	if (router.canDismiss()) {
		router.dismissTo(routes.home());
		return;
	}
	router.replace(routes.home());
}
