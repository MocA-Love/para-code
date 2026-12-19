// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { CircleArrowUp, Ellipsis, Lock, MessageSquare, PanelLeftOpen, RefreshCw, Server, SquareTerminal, Unplug } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../appState.js';
import { haptic } from '../../haptics.js';
import { useRoutePc } from '../../hooks/useRouteTargets.js';
import { useIsRegularWidth } from '../../hooks/useSizeClass.js';
import { useKeyboardCoverage } from '../../hooks/useKeyboardVisible.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { useDetailColumnKey, useDetailColumnOpen } from '../../ipad/detailColumn.js';
import { PointerHover } from '../../ipad/pointerHover.js';
import { pcHasCapability } from '../../pcCompat.js';
import { firstParam } from '../../routes.js';
import { HIT_SIZE, colors, radius, space, type } from '../../theme.js';
import { ActionSheet, EmptyState, HeaderButton, HeaderMetaText, Icon, Screen, ScreenHeader, type LucideIcon } from '../../ui/index.js';
import { findRexPane, rexDraftKey, rexHostLabel, rexNoticeFor, rexPaneState, rexPaneSubtitle, rexPaneTitle, rexSessionRows, rexShowsTerminal, type RexPaneRow, type RexPaneState, type RexRelayStatus } from './rex.js';
import { holdRexPane, markRexPaneShown, refreshRexState, resyncRexPane, rexStreamStatusOf, useRexStore } from './rexStore.js';
import type { RexPaneRef } from './rexStream.js';
import { RexTerminal } from './rexTerminal.js';
import { AgentChatPane } from '../session/agentChatPane.js';
import { useSessionView } from '../session/useSessionView.js';
import { otherSessionView } from '../session/sessionViewMode.js';
import { AgentLogo } from '../pc/agentLogo.js';
import { REX_CAPABILITY, REX_FIT_CAPABILITY, holdRexWatch } from './rexWire.js';

/** 見出しの状態の点の色（ライブは緑、つなぎ直しは琥珀、切断は灰）。 */
function dotColorOf(state: RexPaneState): string {
	switch (state) {
		case 'live':
		case 'view':
			return colors.green;
		case 'retry':
		case 'connecting':
			return colors.amber;
		default:
			return colors.textMuted;
	}
}

function metaTextOf(state: RexPaneState, subtitle: string | undefined): string {
	switch (state) {
		case 'retry': return 'つなぎ直しています';
		case 'down': return '切断中';
		case 'connecting': return '接続しています…';
		default: return subtitle ?? 'Rex';
	}
}

const NOTICE_ICON: Partial<Record<RexPaneState, LucideIcon>> = {
	'closed': SquareTerminal,
	'off': Unplug,
	'deny': Lock,
	'not-running': Server,
	'rex-too-old': CircleArrowUp,
	'rex-error': Server,
	'pc-too-old': CircleArrowUp,
};

/**
 * Rex のペインの画面（`/pc/[pcId]/rex/[hostId]/[paneId]`。モックの 3 章）。iPad の 2 列では詳細の列に入る。
 *
 *  - 見出し: ペインの名前、状態の点と「Rex · セッション › ウィンドウ」、⋯（画面を取り直す）
 *  - 見出しの下のタブの列: 同じセッションのペイン。押すとこの画面のままペインを替える（積まない）
 *  - 本文: ライブ表示と入力（`rexTerminal.tsx`）。連携がオフ・未許可・Rex が動いていない・PC が古い・
 *    ペインが閉じた、は本文を案内に差し替える
 *
 * 配信を頼むのは、この画面が出ていて PC とつながっている間だけ（つながり直したら新しい初期画面を取り直す）。
 *
 * Claude Code・Codex が動いているペイン（PC の一覧の `agent`）は、今のターミナルのエージェントと同じく会話表示
 * （`AgentChatPane`）とターミナル表示を切り替えられる（見出しのボタンと ⋯）。既定と保存はセッションの画面と同じ
 * （`useSessionView`）。切り替えてもターミナル表示は外さない（隠すだけ。配信と入力欄の文字を保つ）。
 */
export function RexPaneScreen() {
	const router = useRouter();
	const params = useLocalSearchParams<{ pcId?: string | string[]; hostId?: string | string[]; paneId?: string | string[] }>();
	const hostId = firstParam(params.hostId);
	const paneId = firstParam(params.paneId);
	const { pcId, pc, status } = useRoutePc(firstParam(params.pcId));
	const active = status === 'active';
	const focused = useIsFocused();
	const insets = useStableInsets();
	const keyboardCover = useKeyboardCoverage();
	const keyboardVisible = keyboardCover > 0;
	const bottomInset = keyboardVisible ? 0 : insets.bottom;
	const regular = useIsRegularWidth();

	const { connection, pcOnline, connectRelay, sidebarCollapsed, setSidebarCollapsed } = useAppStore(useShallow(s => ({
		connection: s.connection,
		pcOnline: s.pcOnline,
		connectRelay: s.connectRelay,
		sidebarCollapsed: s.sidebarCollapsed,
		setSidebarCollapsed: s.setSidebarCollapsed,
	})));
	// 最後に届いた広告で判断する（切断中も同じ PC なら同じ機能を持っている）
	const pcSupported = useAppStore(s => active && pcHasCapability(s.workspace, REX_CAPABILITY));
	const pcSupportsFit = useAppStore(s => active && pcHasCapability(s.workspace, REX_FIT_CAPABILITY));
	const loaded = useAppStore(s => active && s.workspace !== undefined);
	const rexState = useRexStore(s => (pcId !== undefined ? s.states[pcId] : undefined));
	const location = hostId !== undefined && paneId !== undefined ? findRexPane(rexState, hostId, paneId) : undefined;
	const paneRef = useMemo<RexPaneRef | undefined>(() => (pcId !== undefined && hostId !== undefined && paneId !== undefined ? { pcId, hostId, paneId } : undefined), [pcId, hostId, paneId]);
	const stream = useRexStore(s => (paneRef !== undefined ? rexStreamStatusOf(s.streams, paneRef) : undefined));
	const relay: RexRelayStatus = !active ? 'connecting'
		: connection === 'online' ? (pcOnline ? 'online' : 'offline')
			: connection === 'connecting' || connection === 'handshaking' ? 'connecting' : 'offline';
	const state = rexPaneState({
		// 届く前（State を待っている間）は古い PC と決めつけない
		pcSupported: pcSupported || !loaded,
		state: rexState,
		relay,
		paneListed: location !== undefined,
		phase: stream?.phase ?? 'idle',
		hadSnapshot: stream?.hadSnapshot ?? false,
	});

	// 配信を頼む条件: つながっていて、連携が使えて、一覧にこのペインがある間（閉じたペインは頼まない）
	const wantsStream = relay === 'online' && rexState !== undefined && rexState.enabled && rexState.access !== 'none' && rexState.server === 'running' && location !== undefined;
	// スマホの大きさに合わせてよいか（PC が対応・設定がオン・入力できる端末）
	const fitAllowed = pcSupportsFit && rexState?.fit === true && rexState.access === 'input';
	// 閉じた・案内に替わった後も表示の購読（最後の画面）を残すため、頼むのは条件の間だけにする
	useEffect(() => (paneRef !== undefined && wantsStream ? holdRexPane(paneRef) : undefined), [paneRef, wantsStream]);
	useEffect(() => (focused && pcId !== undefined && paneId !== undefined ? markRexPaneShown(pcId, paneId) : undefined), [focused, pcId, paneId]);
	// 一覧（ペインの名前・閉じたか・連携の様子）を見ている間だけ購読する
	useEffect(() => (pcId !== undefined && pcSupported ? holdRexWatch(pcId) : undefined), [pcId, pcSupported]);

	const pcName = pc?.name ?? 'PC';
	const notice = rexNoticeFor(state, pcName);
	const title = location !== undefined ? rexPaneTitle(location.pane) : 'Rex';
	const subtitle = location !== undefined ? rexPaneSubtitle(location) : undefined;
	const tabs = useMemo(() => (location !== undefined ? rexSessionRows(location.host.id, location.session) : []), [location]);
	// 会話を開けるペイン（PC が Rex のペインの Claude Code・Codex を見分けたもの）
	const agentTerminal = useAppStore(s => (active && paneId !== undefined ? s.rexAgentTerminals.find(terminal => terminal.terminalKey === paneId) : undefined));
	const { view, setView } = useSessionView(pcId, agentTerminal?.terminalKey);
	const showChat = agentTerminal !== undefined && view === 'chat';
	const toggleView = () => {
		haptic('move');
		setView(otherSessionView(view));
	};

	// 2列で左の列を隠しているときは、見出しの左端に戻すボタンを出す（セッションの画面と同じ）
	const detailOwned = useDetailColumnOpen(useDetailColumnKey());
	const sidebarHidden = sidebarCollapsed && regular && detailOwned;
	const [moreOpen, setMoreOpen] = useState(false);

	const reconnect = () => {
		haptic('move');
		if (relay === 'online' && paneRef !== undefined) {
			resyncRexPane(paneRef);
		} else {
			connectRelay();
		}
	};
	const backToList = () => {
		haptic('move');
		if (router.canGoBack()) {
			router.back();
		} else if (pcId !== undefined) {
			router.replace({ pathname: '/pc/[pcId]', params: { pcId } });
		}
	};
	const selectPane = (row: RexPaneRow) => {
		if (row.pane.id === paneId) {
			return;
		}
		haptic('move');
		// 同じセッションの中は積まずにペインだけ替える（前のペインは画面の購読ごと手放す）
		router.setParams({ hostId: row.hostId, paneId: row.pane.id });
	};

	const meta = (
		<View style={styles.metaRow}>
			<View style={[styles.dot, { backgroundColor: dotColorOf(state) }]} />
			<HeaderMetaText>{metaTextOf(state, subtitle)}</HeaderMetaText>
			{/* 見るだけの端末は見出しでも分かるようにする（入力欄の代わりの案内と同じ言葉） */}
			{state === 'view' ? <Text style={styles.tag}>見るだけ</Text> : null}
		</View>
	);

	const noticeAction = state === 'closed'
		? { label: 'Rex の一覧へ戻る', onPress: backToList }
		: (state === 'not-running' || state === 'rex-error') && pcId !== undefined
			? { label: 'もう一度確かめる', onPress: () => { haptic('move'); refreshRexState(pcId); } }
			: undefined;

	return (
		<Screen style={{ paddingBottom: keyboardCover }}>
			<ScreenHeader
				variant="session"
				surface="panel"
				title={notice !== undefined && state !== 'closed' ? 'Rex' : title}
				backLabel="一覧へ戻る"
				meta={notice !== undefined && state !== 'closed' ? <HeaderMetaText>{rexHostLabel(location?.host)}</HeaderMetaText> : meta}
				{...(sidebarHidden ? {
					leading: (
						<HeaderButton icon={PanelLeftOpen} label="サイドバーを出す" round onPress={() => { haptic('move'); setSidebarCollapsed(false); }} />
					),
				} : {})}
				right={rexShowsTerminal(state) ? (
					<View style={styles.headerRight}>
						{agentTerminal !== undefined ? (
							<HeaderButton
								icon={showChat ? SquareTerminal : MessageSquare}
								label={showChat ? 'ターミナル表示に切り替え' : 'チャット表示に切り替え'}
								onPress={toggleView}
							/>
						) : null}
						<HeaderButton icon={Ellipsis} label="その他の操作" onPress={() => { haptic('move'); setMoreOpen(true); }} />
					</View>
				) : undefined}
			>
				{rexShowsTerminal(state) && tabs.length > 0 ? <RexPaneTabStrip rows={tabs} activeId={paneId} onSelect={selectPane} /> : null}
			</ScreenHeader>
			{notice !== undefined ? (
				<EmptyState
					style={styles.notice}
					{...(NOTICE_ICON[state] !== undefined ? { icon: NOTICE_ICON[state] } : {})}
					title={notice.title}
					body={notice.body}
					{...(noticeAction !== undefined ? { action: noticeAction } : {})}
				/>
			) : paneRef !== undefined && draftKeyOf(pcId, hostId, paneId) !== undefined ? (
				<View style={styles.body}>
					<View style={showChat ? styles.kept : styles.body} {...keptProps(!showChat)}>
						<RexTerminal
							paneRef={paneRef}
							state={state}
							fitAllowed={fitAllowed}
							draftKey={draftKeyOf(pcId, hostId, paneId)!}
							keyboardVisible={keyboardVisible}
							bottomInset={bottomInset}
							onReconnect={reconnect}
						/>
					</View>
					{agentTerminal !== undefined ? (
						<View style={showChat ? styles.body : styles.kept} {...keptProps(showChat)}>
							<AgentChatPane key={agentTerminal.terminalKey} terminal={agentTerminal} latest={undefined} active={focused && showChat} bottomInset={bottomInset} />
						</View>
					) : null}
				</View>
			) : (
				<EmptyState title="このペインは見つかりません" />
			)}
			<ActionSheet
				visible={moreOpen}
				title={title}
				actions={[
					...(agentTerminal !== undefined ? [showChat
						? { label: 'ターミナル表示に切り替え', icon: SquareTerminal, onPress: toggleView, immediate: true }
						: { label: 'チャット表示に切り替え', icon: MessageSquare, onPress: toggleView, immediate: true }] : []),
					{
						label: '画面を取り直す',
						icon: RefreshCw,
						hint: 'Rex から最新の画面を受け取り直します',
						disabled: relay !== 'online',
						onPress: () => { if (paneRef !== undefined) { resyncRexPane(paneRef); } },
					},
				]}
				onClose={() => setMoreOpen(false)}
			/>
		</Screen>
	);
}

/** 隠した表示は触れず、読み上げにも出さない。 */
function keptProps(shown: boolean) {
	return {
		pointerEvents: shown ? 'auto' as const : 'none' as const,
		accessibilityElementsHidden: !shown,
		importantForAccessibility: shown ? 'auto' as const : 'no-hide-descendants' as const,
	};
}

function draftKeyOf(pcId: string | undefined, hostId: string | undefined, paneId: string | undefined): string | undefined {
	return hostId !== undefined && paneId !== undefined ? rexDraftKey(pcId, hostId, paneId) : undefined;
}

/** タブの大きさ（セッションの画面のタブの列と同じ 128×44）。 */
const TAB_WIDTH = 128;

/**
 * 同じセッションのペインのタブの列（セッションの画面の `SessionTabStrip` と同じ見た目）。＋とクイックコマンドは
 * 出さない（Rex のペインはここから作らない）。
 */
function RexPaneTabStrip({ rows, activeId, onSelect }: { rows: readonly RexPaneRow[]; activeId: string | undefined; onSelect: (row: RexPaneRow) => void }) {
	const scrollRef = useRef<ScrollView>(null);
	const activeIndex = rows.findIndex(row => row.pane.id === activeId);
	useEffect(() => {
		if (activeIndex >= 0) {
			scrollRef.current?.scrollTo({ x: Math.max(0, activeIndex * TAB_WIDTH - TAB_WIDTH / 2), animated: true });
		}
	}, [activeIndex]);
	return (
		<ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs} accessibilityRole="tablist">
			{rows.map(row => {
				const on = row.pane.id === activeId;
				const label = rexPaneTitle(row.pane);
				return (
					<PointerHover key={row.pane.id} effect="highlight" cornerRadius={radius.button}>
						<Pressable
							style={({ pressed }) => [styles.tab, on ? styles.tabOn : undefined, pressed ? styles.tabPressed : undefined]}
							onPress={() => onSelect(row)}
							accessibilityRole="tab"
							accessibilityState={{ selected: on }}
							accessibilityLabel={`${label}、${row.meta}`}
						>
							{row.pane.agent !== undefined
								? <AgentLogo kind={row.pane.agent.kind} size={13} />
								: <Icon icon={SquareTerminal} size={13} color={on ? colors.text : colors.textMuted} />}
							<Text style={[styles.tabText, on ? styles.tabTextOn : undefined]} numberOfLines={1}>{label}</Text>
						</Pressable>
					</PointerHover>
				);
			})}
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	metaRow: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.snug,
		minWidth: 0,
		flexShrink: 1,
	},
	dot: {
		width: 8,
		height: 8,
		borderRadius: 4,
	},
	tag: {
		fontSize: type.badge,
		color: colors.textDim,
		paddingHorizontal: space.snug,
		paddingVertical: 1,
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
		overflow: 'hidden',
	},
	notice: {
		flex: 1,
	},
	body: {
		flex: 1,
	},
	// 隠した方も外さず、同じ大きさのまま後ろに置く（セッションの画面の隠したターミナルと同じ）
	kept: {
		position: 'absolute',
		top: 0,
		right: 0,
		bottom: 0,
		left: 0,
		opacity: 0,
	},
	headerRight: {
		flexDirection: 'row',
		alignItems: 'center',
	},
	tabs: {
		alignItems: 'stretch',
	},
	tab: {
		width: TAB_WIDTH,
		height: HIT_SIZE,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingHorizontal: space.md,
		borderBottomWidth: 2,
		borderBottomColor: 'transparent',
	},
	tabOn: {
		borderBottomColor: colors.text,
	},
	tabPressed: {
		backgroundColor: colors.raised,
	},
	tabText: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textMuted,
	},
	tabTextOn: {
		color: colors.text,
		fontWeight: '600',
	},
});

