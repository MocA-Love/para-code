// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, FoldVertical, TextCursorInput } from 'lucide-react-native';
import { formatToolName } from '../../agentToolMeta.js';
import { hitSlopToMinimum } from '../../components/hitSlop.js';
import { haptic } from '../../haptics.js';
import { useAppIsActive } from '../../hooks/useAppIsActive.js';
import { useQuickReplies, useQuickReplyList } from '../settings/quickRepliesStore.js';
import type { PendingAgentMessage } from '../../pendingAgentMessages.js';
import type { AgentActivityState, AgentChatMessage, AgentLiveState } from '../../store.js';
import { runningCompactionSince } from './compaction.js';
import { alpha, colors, radius, space, squircle, tint, type } from '../../theme.js';
import { BottomDrawer, DrawerCaption, DrawerTitle, Icon, iconSize, useThemeColors } from '../../ui/index.js';
import { advisorLiveLabel, isAdvisorLive } from './advisor.js';
import type { InplaceSelectNotice } from './inplaceSelectNotice.js';
import { displaySentText } from '../../asyncQuestions.js';

/** 行の中の小さな操作（見た目 28）。当たり判定は 44 に広げる。 */
const SMALL_SLOP = hitSlopToMinimum(28);
/** 3つの点（モックの `.dots i`: 5×5）。 */
const DOT = 5;

/**
 * 会話とコンポーザーの間の行（モックの `.chromerow`）。
 * 左に「エージェントが作業中」と3つの点（Orca の MobileAgentWorkingIndicator）と経過時間・いまの段階、
 * その右に「ツール／たたむ」（すべてのツール実行を開閉）。右端に送信予定の件数。
 * コンテキストを圧縮している間は、この行ではなく {@link CompactingRow} が出す。
 */
export function ChatChromeRow({ working, live, allToolsOpen, onToggleTools, pendingCount, onOpenPending }: {
	working: boolean;
	live: AgentLiveState | undefined;
	allToolsOpen: boolean;
	onToggleTools: () => void;
	pendingCount: number;
	onOpenPending: () => void;
}) {
	return (
		<View style={styles.chrome}>
			<View style={styles.left}>
				{working ? <WorkingIndicator live={live} /> : null}
				<Pressable
					onPress={() => { haptic('tick'); onToggleTools(); }}
					hitSlop={SMALL_SLOP}
					style={styles.toggle}
					accessibilityRole="button"
					accessibilityLabel={allToolsOpen ? 'すべてのツール実行をたたむ' : 'すべてのツール実行を開く'}
				>
					<Icon icon={allToolsOpen ? ChevronsDownUp : ChevronsUpDown} size={iconSize.sm} color={colors.textMuted} />
					<Text style={styles.toggleText}>{allToolsOpen ? 'たたむ' : 'ツール'}</Text>
				</Pressable>
			</View>
			{pendingCount > 0 ? (
				<Pressable
					onPress={() => { haptic('move'); onOpenPending(); }}
					hitSlop={SMALL_SLOP}
					style={styles.pending}
					accessibilityRole="button"
					accessibilityLabel={`処理待ち ${pendingCount}件（送信済み）。開いて内容を確かめる`}
				>
					<View style={styles.pendingDot} />
					<Text style={styles.pendingText}>{`処理待ち ${pendingCount}`}</Text>
					<Icon icon={ChevronRight} size={iconSize.xs} color={colors.textMuted} />
				</Pressable>
			) : null}
		</View>
	);
}

/** 経過時間の文言（旧画面の WorkingIndicator と同じ）。 */
function elapsedLabel(seconds: number): string {
	return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`;
}

/** 1 秒ごとに描き直す（経過時間の表示用）。 */
function useSecondTick(enabled: boolean): void {
	const active = useAppIsActive();
	const [, setClock] = useState(0);
	useEffect(() => {
		if (!enabled || !active) {
			return undefined;
		}
		const timer = setInterval(() => setClock(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [enabled, active]);
}

/**
 * コンテキストを圧縮している間、会話の末尾に出す紫の行（モックの A6-2）。始まりは PreCompact の hook、終わりは
 * 区切り線（compact_boundary）か PostCompact。1 秒ごとに描き直すたびに確かめ直すので、終わりの知らせが落ちて古くなった
 * 「圧縮中」もここで消える。圧縮していなければ何も描かない。
 */
export function CompactingRow({ activity, messages }: { activity: AgentActivityState | undefined; messages: readonly AgentChatMessage[] | undefined }) {
	const since = runningCompactionSince(activity, messages, Date.now());
	useSecondTick(since !== undefined);
	if (since === undefined) {
		return null;
	}
	const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
	const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	return (
		<View style={styles.compacting} accessibilityRole="progressbar" accessibilityLabel={`会話を要約しています。${elapsedLabel(seconds)}`}>
			<Icon icon={FoldVertical} size={iconSize.sm} color={colors.purple} />
			<Text style={styles.compactingText} numberOfLines={1}>会話を要約しています…</Text>
			<Text style={styles.compactingClock}>{clock}</Text>
		</View>
	);
}

function WorkingIndicator({ live }: { live: AgentLiveState | undefined }) {
	const dots = useRef([new Animated.Value(0.3), new Animated.Value(0.3), new Animated.Value(0.3)]).current;
	const active = useAppIsActive();
	useEffect(() => {
		if (!active) {
			return undefined;
		}
		const loops = dots.map((dot, index) => Animated.loop(Animated.sequence([
			Animated.delay(index * 160),
			Animated.timing(dot, { toValue: 1, duration: 320, useNativeDriver: true }),
			Animated.timing(dot, { toValue: 0.3, duration: 320, useNativeDriver: true }),
		])));
		loops.forEach(loop => loop.start());
		return () => loops.forEach(loop => loop.stop());
	}, [active, dots]);
	// 依存は「live があるか」だけにする（差分のたびにタイマーを張り直さない）。
	useSecondTick(live !== undefined);
	const seconds = live !== undefined
		? Math.max(live.elapsedSeconds ?? 0, Math.max(0, Math.floor((Date.now() - live.startedAt) / 1000)))
		: undefined;
	// Advisor を待つ間は「Advisor（Opus 5.5）に相談中」（親の会話の相談だけ。サブエージェントの中の相談は上がらない）
	const phase = isAdvisorLive(live) ? advisorLiveLabel(live)
		: live?.phase === 'tool' ? `実行中: ${formatToolName(live.tool ?? 'tool')}`
			: live?.phase === 'message' ? '応答を生成中'
				: live?.phase === 'permission' ? '許可待ち' : undefined;
	const label = ['エージェントが作業中', seconds !== undefined ? elapsedLabel(seconds) : undefined, phase].filter(Boolean).join(' · ');
	return (
		<View style={styles.working} accessibilityRole="progressbar" accessibilityLabel={label}>
			<Text style={styles.workingText} numberOfLines={1}>{label}</Text>
			<View style={styles.dots}>
				{dots.map((dot, index) => <Animated.View key={index} style={[styles.dot, { opacity: dot }]} />)}
			</View>
		</View>
	);
}

/**
 * 処理待ち（送信済みでエージェントがまだ読んでいない発言）の中身（旧部品 `components/pendingMessages.tsx` のシートと同じ内容）。読まれる順に並べる。
 * すでにエージェントへ渡っているので、ここから取り消すことはできない。
 */
export function PendingMessagesDrawer({ visible, messages, onClose }: {
	visible: boolean;
	messages: readonly PendingAgentMessage[];
	onClose: () => void;
}) {
	return (
		<BottomDrawer visible={visible} onClose={onClose} accessibilityLabel="処理待ち">
			<DrawerTitle title={`処理待ち ${messages.length}件`} />
			<DrawerCaption message="PC へは送信済みです。エージェントの手が空くと、この順で処理されます。ここからは取り消せません。" />
			<View style={styles.pendingList}>
				{messages.map((message, index) => (
					<View key={message.id} style={styles.pendingRow}>
						<Text style={styles.pendingNumber}>{index + 1}</Text>
						<Text style={styles.pendingBody} selectable>{displaySentText(message.text)}</Text>
					</View>
				))}
			</View>
		</BottomDrawer>
	);
}

/**
 * 作業を終えたエージェントへの短い返信。一覧は設定の「クイック返信」で変えられる（既定は
 * 旧部品 `components/agentQuickReplies.tsx` と同じ文言）。0件にしたら行ごと出さない。
 * 押すと入力欄へ入る。設定の「押したらすぐ送る」がオンなら、入力欄が空のときはそのまま送る（`quickReplyTapAction`）。
 * 出すかどうかは既存の `shouldShowQuickReplies`。
 *
 * 左右の余白は会話の本文（`chatItems` の行の `space.lg`）に揃える。先頭のチップの左端を
 * 画面の縁に寄せすぎない。
 */
export function QuickReplies({ onPick }: { onPick: (text: string) => void }) {
	const replies = useQuickReplyList();
	const sendOnTap = useQuickReplies(s => s.sendOnTap);
	// 読み込む前（既定をちらっと見せない）と、0件にしたときは行ごと出さない。
	if (replies === undefined || replies.length === 0) {
		return null;
	}
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			keyboardShouldPersistTaps="always"
			contentInsetAdjustmentBehavior="never"
			style={styles.repliesScroll}
			contentContainerStyle={styles.replies}
		>
			{replies.map(reply => (
				<Pressable
					key={reply}
					onPress={() => { haptic('tick'); onPick(reply); }}
					hitSlop={REPLY_SLOP}
					style={({ pressed }) => [styles.reply, pressed ? styles.replyPressed : undefined]}
					accessibilityRole="button"
					accessibilityLabel={sendOnTap ? `「${reply}」を送信（入力欄が空のとき）` : `「${reply}」を入力欄に入れる`}
					{...(sendOnTap ? { accessibilityHint: '書きかけがあるときは送らずに入力欄の後ろに足します' } : {})}
				>
					<Text style={styles.replyText} numberOfLines={1}>{reply}</Text>
				</Pressable>
			))}
		</ScrollView>
	);
}

/**
 * その場で範囲を選んでいる間に、クイック返信の帯の位置へ置く帯（`inplaceSelectNotice.ts`）。高さはクイック返信の帯と
 * 同じ（チップ 32 + 上下 6）にして、差し替えても一覧の高さが変わらないようにする。
 */
export function InplaceSelectBar({ notice }: { notice: InplaceSelectNotice }) {
	const theme = useThemeColors();
	return (
		<View style={styles.selectBar} accessibilityLiveRegion="polite">
			<Icon icon={TextCursorInput} size={iconSize.md} color={theme.accent} />
			<Text style={styles.selectBarText} numberOfLines={1}>
				<Text style={styles.selectBarTitle}>範囲を選んでコピー</Text>
				{`  ${notice.speaker}・外を押すと元に戻ります`}
			</Text>
			<Pressable
				onPress={() => { haptic('commit'); notice.done(); }}
				hitSlop={REPLY_SLOP}
				style={({ pressed }) => [styles.reply, pressed ? styles.replyPressed : undefined]}
				accessibilityRole="button"
				accessibilityLabel="範囲の選択を終える"
			>
				<Text style={[styles.replyText, styles.selectBarDone, { color: theme.accent }]}>完了</Text>
			</Pressable>
		</View>
	);
}

/** クイック返信のチップ（見た目 32。スクロールの内側で上下 6 ずつ広げる）。 */
const REPLY_HEIGHT = 32;
const REPLY_SLOP = { top: 6, bottom: 6, left: 0, right: 0 };

const styles = StyleSheet.create({
	chrome: {
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'space-between',
		minHeight: 28,
		paddingHorizontal: space.md,
	},
	left: {
		flex: 1,
		minWidth: 0,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	working: {
		flexShrink: 1,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.sm,
	},
	workingText: {
		flexShrink: 1,
		fontSize: type.meta,
		fontStyle: 'italic',
		color: colors.textMuted,
	},
	dots: {
		flexDirection: 'row',
		gap: space.xs,
	},
	dot: {
		width: DOT,
		height: DOT,
		borderRadius: radius.pill,
		backgroundColor: colors.textDim,
	},
	toggle: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		padding: space.xs,
	},
	toggleText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.textMuted,
	},
	compacting: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		marginHorizontal: space.lg,
		marginBottom: space.xs,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
		borderRadius: radius.control,
		...squircle,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(colors.purple, alpha.line),
		backgroundColor: tint(colors.purple, alpha.wash),
	},
	compactingText: {
		flex: 1,
		fontSize: type.meta,
		color: colors.purple,
	},
	compactingClock: {
		fontSize: type.caption,
		fontVariant: ['tabular-nums'],
		color: colors.textMuted,
	},
	pending: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		padding: space.xs,
	},
	pendingDot: {
		width: DOT,
		height: DOT,
		borderRadius: radius.pill,
		backgroundColor: colors.yellow,
	},
	pendingText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.textDim,
	},
	pendingList: {
		gap: space.sm,
	},
	pendingRow: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.sm,
		padding: space.md,
		borderRadius: radius.group,
		...squircle,
		backgroundColor: colors.panel,
	},
	pendingNumber: {
		minWidth: 16,
		fontSize: type.meta,
		fontWeight: '700',
		color: colors.textMuted,
	},
	pendingBody: {
		flex: 1,
		fontSize: type.body,
		lineHeight: 20,
		color: colors.text,
	},
	repliesScroll: {
		flexGrow: 0,
	},
	selectBar: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingHorizontal: space.lg,
		paddingVertical: 6,
	},
	selectBarText: {
		flex: 1,
		minWidth: 0,
		fontSize: type.meta,
		color: colors.textDim,
	},
	selectBarTitle: {
		color: colors.text,
		fontWeight: '600',
	},
	selectBarDone: {
		fontWeight: '600',
	},
	replies: {
		gap: space.sm,
		paddingHorizontal: space.lg,
		paddingVertical: 6,
	},
	reply: {
		height: REPLY_HEIGHT,
		justifyContent: 'center',
		paddingHorizontal: space.md,
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
		backgroundColor: colors.raised,
	},
	replyPressed: {
		opacity: 0.7,
	},
	replyText: {
		fontSize: type.label,
		color: colors.text,
	},
});
