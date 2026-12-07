// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowDown, ArrowUp, Monitor } from 'lucide-react-native';
import { haptic } from '../../haptics.js';
import { useKeyboardCoverage } from '../../hooks/useKeyboardVisible.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { useShortcutSlot } from '../../ipad/shortcutRegistry.js';
import { useContentColumnStyle } from '../../ipad/useContentColumn.js';
import { useParaToast } from '../../paraToast.js';
import { colors, radius, space, type } from '../../theme.js';
import type { AgentChatMessage } from '../../store.js';
import { EmptyState, Icon, iconSize, useThemeColors } from '../../ui/index.js';
import { ChatRowView } from '../session/chatItems.js';
import { buildChatRows, chatRowKey, type ChatRow } from '../session/chatRows.js';
import { BotChatCardView } from './botChatCard.js';
import { BotFace } from './botFace.js';
import { useBotConversation } from './botConversation.js';
import { botChatAgentMessages, botChatCardKey, botChatFollow, botChatHasNewBelow, botFaceState, botChatNearBottom, botChatPendingSeen, botChatPlaceLine, botComposerAfterSend, botRefusalText, botStatusLine, newBotOpId, type MobileBot } from './bots.js';
import { botKey, refreshBotChat, sendBotChat, useBotPages } from './botStore.js';

/** 作業中・送った直後に会話を読み直す間隔。 */
const POLL_MS = 4_000;
/** 送った後に読み直し続ける長さ（起こしてから返事が記録に出るまで）。 */
const AFTER_SEND_MS = 90_000;
/** 送ったまま記録に出てこない文を、送った印として出しておく長さ。 */
const PENDING_MS = 60_000;
/** 送れる文の長さ（PC の `PARADIS_MOBILE_BOT_LIMITS.sendText`）。 */
const SEND_MAX = 8_000;

/**
 * Bot のページの「会話」タブ（`bots.chat.v1` の PC だけ）。その Bot の最後の会話を、起きていても眠っていても PC の
 * 吹き出しで受け取る会話でも、同じ場所で読む。入力欄から送ると、眠っていれば PC の画面を前に出さずに裏で起こす（PC が
 * 持ち主の発言として扱う）。吹き出しで受け取る会話（構造化した会話）が許可・計画の確認・質問の答えを待っていれば、そのカードを
 * 会話の下に出してここで答えられる（`cards`。`bots.chat.cards.v1` の PC だけ）。ターミナルの会話のカードはセッションの画面か PC で答える。
 *
 * 発言はエージェントの会話の画面と同じ行の部品（`ChatRowView`）で描く: Bot の返事は Markdown、続いたツールの呼び出しと結果は
 * 「N× 名前」の 1 行に畳み、押すと開く。上の帯の左には、様子に合わせて動く Bot の顔を出す（PC の会話の今の顔に当たる）。
 */
export function BotChatTab({ pcId, bot, active, connected, cards, statusKnown }: { pcId: string; bot: MobileBot; active: boolean; connected: boolean; cards: boolean; statusKnown: boolean }) {
	const router = useRouter();
	const theme = useThemeColors();
	const insets = useStableInsets();
	const keyboardCover = useKeyboardCoverage();
	const column = useContentColumnStyle();
	const conversation = useBotConversation(router, pcId, bot.id, active);
	const chat = useBotPages(s => s.chats[botKey(pcId, bot.id)]);
	const [failed, setFailed] = useState(false);
	/** ここで答えたカード（読み直しでカードが替わる・消えるまで「答えました」を出す）。 */
	const [answeredKey, setAnsweredKey] = useState<string | undefined>(undefined);
	const [text, setText] = useState('');
	const [sending, setSending] = useState(false);
	const [focused, setFocused] = useState(false);
	const [pending, setPending] = useState<{ readonly text: string; readonly at: number; readonly afterRev: number } | undefined>(undefined);
	// 一番下に居る間だけ新しい発言を追いかける。上を読んでいる間に増えたら、下への印を出す
	const atBottom = useRef(true);
	const followNext = useRef(true);
	const [newBelow, setNewBelow] = useState(false);
	/** 一番下で最後に見た発言の番号（PC が記録の中の位置から作る、変わらない番号）。 */
	const seenRev = useRef<number | undefined>(undefined);
	const [sentAt, setSentAt] = useState(0);
	// 同じ文の押し直しは同じ opId で送る（PC が 2 回送らない）。文を変えたら新しくする
	const opId = useRef<{ readonly text: string; readonly id: string } | undefined>(undefined);
	const scroll = useRef<ScrollView>(null);

	const load = async () => {
		const result = await refreshBotChat(pcId, bot.id);
		setFailed(!result.ok);
	};

	// 開いたとき・会話の様子が変わったときに読み直す
	const signature = `${bot.activity}:${bot.sleeping === true}:${bot.lastActivityAt}:${bot.needsYou}`;
	useEffect(() => {
		if (active && connected) {
			void load();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- load は最新の値を読む
	}, [pcId, bot.id, active, connected, signature]);

	// 作業中と、送った直後は少しずつ読み直す（記録に返事が出るまで State の時刻が動かないことがある）。吹き出しで受け取る会話は、
	// 許可・質問のカードが出た・PC で答えられたのを State の様子では知れないので、開いている間は読み直し続ける
	const card = cards ? chat?.card : undefined;
	const watchesCards = cards && chat?.kind === 'structured';
	const polling = active && connected && (bot.activity === 'working' || watchesCards || Date.now() - sentAt < AFTER_SEND_MS);
	useEffect(() => {
		if (!polling) {
			return undefined;
		}
		const timer = setInterval(() => {
			void load();
			// 送った後の読み直しの時間が過ぎたら止める（作業中なら続ける）
			if (sentAt !== 0 && Date.now() - sentAt >= AFTER_SEND_MS) {
				setSentAt(0);
			}
		}, POLL_MS);
		return () => clearInterval(timer);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- load は最新の値を読む
	}, [polling, pcId, bot.id, sentAt]);

	// 送った文が記録に出たら、送った印を外す
	useEffect(() => {
		if (pending === undefined) {
			return undefined;
		}
		if (chat !== undefined && botChatPendingSeen(chat.messages, pending.afterRev, pending.text)) {
			setPending(undefined);
			return undefined;
		}
		const timer = setTimeout(() => setPending(undefined), Math.max(0, pending.at + PENDING_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [chat, pending]);

	// 答えたカードが PC で片付いた（替わった・消えた）ら、「答えました」を外す
	useEffect(() => {
		if (answeredKey !== undefined && (card === undefined || botChatCardKey(card) !== answeredKey)) {
			setAnsweredKey(undefined);
		}
	}, [card, answeredKey]);

	const trimmed = text.trim();
	// 許可・質問の答えを待っている会話へは送らない（PC も needs_user で断る。答えはセッションの画面か PC で）
	const waitsForAnswer = bot.halt?.kind === 'needsUser';
	const sendDisabled = sending || trimmed.length === 0 || bot.paused || !connected || waitsForAnswer;
	const submit = async () => {
		if (sendDisabled) {
			return;
		}
		const body = text;
		if (opId.current?.text !== body) {
			opId.current = { text: body, id: newBotOpId() };
		}
		setSending(true);
		try {
			const result = await sendBotChat(pcId, bot.id, body, opId.current.id);
			if (result.ok) {
				haptic('commit');
				opId.current = undefined;
				// 送っている間に書き足した分は残す（送った文だけを外す）
				setText(current => botComposerAfterSend(current, body));
				setPending({ text: body, at: Date.now(), afterRev: chat?.messages.at(-1)?.rev ?? -1 });
				followNext.current = true;
				setSentAt(Date.now());
				return;
			}
			// PC が理由を付けて断った: PC は同じ opId に同じ断りを返し続けるので、押し直しは新しい opId で送る。
			// 時間切れ・届かなかった（code が無い）ときは、PC で当たっているかもしれないので同じ opId のまま
			if (result.code !== undefined) {
				opId.current = undefined;
			}
			useParaToast.getState().show({
				key: `bot-chat-${bot.id}`,
				text: '送れませんでした',
				sub: result.code === 'other_window' ? '上の「セッションの画面」から送ってください' : botRefusalText(result.code),
				icon: 'alert-circle-outline',
				tone: 'warn',
			}, 3_500);
		} finally {
			setSending(false);
		}
	};
	useShortcutSlot('send', focused ? { send: () => void submit() } : undefined);

	const messages = chat?.messages ?? [];
	// エージェントの会話の行へ写す。前の写しを使い回し、読み直しで中身の変わらない行を描き直さない
	const converted = useRef(new Map<number, AgentChatMessage>());
	const rows = useMemo(() => {
		const next = botChatAgentMessages(messages, converted.current);
		converted.current = new Map(next.map(message => [message.rev, message]));
		return buildChatRows(next);
	}, [messages]);
	const cutRevs = useMemo(() => new Set(messages.filter(message => message.cut === true).map(message => message.rev)), [messages]);
	const empty = messages.length === 0 && pending === undefined && card === undefined;
	const cardWaiting = card !== undefined && answeredKey !== botChatCardKey(card);
	const place = cardWaiting ? '答えを待っています。下のカードで答えてください'
		: waitsForAnswer ? '許可や質問の答えを待っています。セッションの画面か PC で答えてください'
			: chat !== undefined ? botChatPlaceLine(chat.kind) : undefined;
	const lastRev = chat?.messages.at(-1)?.rev;
	// 一番下に居ても、追いかけるのは発言・送った印・カードが増えた・替わったときだけ（botChatFollow）。ツールの行を開いて
	// 伸びただけなら位置を保つ（開いた行が上へ逃げない）
	const followKey = `${lastRev}:${pending?.at}:${card !== undefined ? botChatCardKey(card) : ''}`;
	const followedKey = useRef<string | undefined>(undefined);
	const followedAt = useRef(0);
	const viewHeight = useRef(0);
	// 一番下かを、内容が伸びたときにも測り直すための最後の位置と高さ
	const scrollY = useRef(0);
	const contentHeight = useRef(0);
	const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
		const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
		scrollY.current = contentOffset.y;
		atBottom.current = botChatNearBottom({ offsetY: contentOffset.y, viewHeight: layoutMeasurement.height, contentHeight: contentSize.height });
		if (atBottom.current) {
			seenRev.current = chat?.messages.at(-1)?.rev;
			followedKey.current = followKey;
			setNewBelow(false);
		}
	};
	const onContentSizeChange = (_width: number, height: number) => {
		const previousContentHeight = contentHeight.current;
		contentHeight.current = height;
		// 初めて読んだとき・自分が送った直後・一番下に居て新しいものが来たときだけ一番下へ送る。上を読んでいるときは位置を保つ
		const decision = botChatFollow({
			followNext: followNext.current,
			offsetY: scrollY.current,
			viewHeight: viewHeight.current,
			previousContentHeight,
			contentHeight: height,
			keyChanged: followedKey.current !== followKey,
			sinceFollowMs: Date.now() - followedAt.current,
		});
		atBottom.current = decision.atBottom;
		if (decision.follow) {
			followNext.current = false;
			if (followedKey.current !== followKey) {
				followedAt.current = Date.now();
			}
			followedKey.current = followKey;
			seenRev.current = lastRev;
			scroll.current?.scrollToEnd({ animated: false });
		} else if (botChatHasNewBelow(seenRev.current, lastRev)) {
			// 印は発言が増えたときだけ（送った印が消えて縮んだ・道具の行が書き換わっただけでは出さない）
			setNewBelow(true);
		}
	};
	// キーボードが出ると、下の入力欄の外枠の余白（keyboardCover）の分だけ一覧が下から縮む。内容の高さは変わらないので
	// onContentSizeChange は走らない。縮んだときに、一番下に居た・カードの入力欄で書こうとしている（下の入力欄に
	// フォーカスが無いのにキーボードが出た。会話タブで文を書けるのはこの 2 つだけ）なら一番下へ送り、書いている欄を
	// キーボードと下の入力欄の上に出す
	const onListLayout = (event: LayoutChangeEvent) => {
		const height = event.nativeEvent.layout.height;
		const shrank = height < viewHeight.current;
		viewHeight.current = height;
		if (shrank && (atBottom.current || (keyboardCover > 0 && !focused && cardWaiting))) {
			scroll.current?.scrollToEnd({ animated: true });
		}
	};
	const toBottom = () => {
		followedKey.current = followKey;
		setNewBelow(false);
		scroll.current?.scrollToEnd({ animated: true });
	};
	return (
		<View style={styles.fill}>
			<View style={[styles.strip, column]}>
				<BotFace color={bot.faceColor} shape={bot.faceShape} size={STRIP_FACE} dim={bot.paused} state={botFaceState(bot, statusKnown)} animated phaseKey={bot.id} />
				<View style={styles.stripText}>
					<Text style={styles.status} numberOfLines={1}>{botStatusLine(bot)}</Text>
					{place !== undefined ? <Text style={styles.place} numberOfLines={2}>{place}</Text> : null}
				</View>
				{/* ペインのある会話は、許可や質問にも答えられるセッションの画面へ移れる */}
				{conversation.pane !== undefined ? (
					<Pressable accessibilityRole="button" onPress={() => void conversation.open()} hitSlop={8} style={({ pressed }) => [styles.sessionButton, pressed && styles.pressed]}>
						<Icon icon={Monitor} size={iconSize.sm} color={colors.textDim} />
						<Text style={styles.sessionLabel}>セッションの画面</Text>
					</Pressable>
				) : null}
			</View>
			<View style={styles.fill}>
				<ScrollView
					ref={scroll}
					style={styles.fill}
					contentContainerStyle={[styles.list, column, empty && styles.listEmpty]}
					keyboardShouldPersistTaps="handled"
					onScroll={onScroll}
					scrollEventThrottle={100}
					onContentSizeChange={onContentSizeChange}
					onLayout={onListLayout}
				>
					{empty ? (
						<EmptyState
							title={chat === undefined ? (failed ? '会話を読めませんでした' : '会話を読んでいます…') : chat.unreadable ? '前の会話を読めません' : 'まだ会話がありません'}
							body={chat?.unreadable === true ? '話しかけると続きから起きます。' : failed ? 'PC との接続を確かめてください。' : undefined}
							{...(failed && chat === undefined ? { action: { label: '読み直す', onPress: () => void load() } } : {})}
						/>
					) : (
						<>
							{chat?.truncated === true ? <Text style={[styles.cut, styles.inset]}>前の会話は省いています</Text> : null}
							{rows.map(row => (
								<View key={chatRowKey(row, bot.id)}>
									<ChatRowView row={row} terminalKey="" allToolsOpen={false} />
									{botChatRowRevs(row).some(rev => cutRevs.has(rev)) ? <Text style={[styles.cut, styles.inset]}>長いので途中までです</Text> : null}
								</View>
							))}
							{pending !== undefined ? (
								<View style={[styles.userRow, styles.inset]}>
									<View style={[styles.bubble, styles.pendingBubble, { backgroundColor: theme.bubble }]}>
										<Text style={[styles.bubbleText, { color: theme.onBubble }]}>{pending.text}</Text>
									</View>
									<Text style={styles.pendingNote}>送りました</Text>
								</View>
							) : null}
							{card !== undefined ? (
								<View style={[styles.inset, styles.cardWrap]}>
									<BotChatCardView key={botChatCardKey(card)} pcId={pcId} botId={bot.id} card={card} answered={answeredKey === botChatCardKey(card)} onAnswered={setAnsweredKey} disabled={!connected} />
								</View>
							) : null}
						</>
					)}
				</ScrollView>
				{/* 上を読んでいる間に新しい発言が増えた。押すと一番下へ */}
				{newBelow ? (
					<Pressable accessibilityRole="button" accessibilityLabel="新しい発言へ" onPress={toBottom} style={({ pressed }) => [styles.newBelow, pressed && styles.pressed]}>
						<Icon icon={ArrowDown} size={iconSize.sm} color={colors.text} />
						<Text style={styles.newBelowLabel}>新しい発言</Text>
					</Pressable>
				) : null}
			</View>
			<View style={[styles.composerWrap, { paddingBottom: keyboardCover > 0 ? keyboardCover + space.sm : insets.bottom + space.sm }]}>
				<View style={[styles.composer, column]}>
					<TextInput
						style={styles.input}
						value={text}
						onChangeText={setText}
						onFocus={() => setFocused(true)}
						onBlur={() => setFocused(false)}
						placeholder={bot.paused ? '一時停止中です' : `${bot.name} に話しかける`}
						placeholderTextColor={colors.textMuted}
						editable={!bot.paused}
						maxLength={SEND_MAX}
						multiline
						accessibilityLabel="Bot への文"
					/>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel="送る"
						disabled={sendDisabled}
						onPress={() => void submit()}
						hitSlop={6}
						style={({ pressed }) => [styles.send, { backgroundColor: sendDisabled ? colors.raised : theme.bubble }, pressed && !sendDisabled && styles.pressed]}
					>
						{sending ? <ActivityIndicator size="small" color={colors.textDim} /> : <Icon icon={ArrowUp} size={iconSize.sm} color={sendDisabled ? colors.textMuted : theme.onBubble} />}
					</Pressable>
				</View>
			</View>
		</View>
	);
}

/** 行に入っている発言の rev（切れた発言を含む行に「長いので途中までです」を出す）。 */
function botChatRowRevs(row: ChatRow): readonly number[] {
	switch (row.type) {
		case 'msg':
		case 'question': return [row.m.rev];
		case 'group':
		case 'web':
		case 'questionGroup': return row.msgs.map(message => message.rev);
		default: return [];
	}
}

/** 上の帯の顔の大きさ（小道具まで出す大きさ。PC の Bot のページの帯の顔より、スマホでは一回り大きく）。 */
const STRIP_FACE = 32;

const styles = StyleSheet.create({
	fill: {
		flex: 1,
	},
	strip: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.md,
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	stripText: {
		flex: 1,
		minWidth: 0,
	},
	status: {
		fontSize: type.label,
		fontWeight: '600',
		color: colors.text,
	},
	place: {
		fontSize: type.meta,
		color: colors.textMuted,
		marginTop: 2,
	},
	sessionButton: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingHorizontal: space.sm,
		paddingVertical: space.xs,
		borderRadius: radius.button,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
	},
	sessionLabel: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	pressed: {
		backgroundColor: colors.raised,
	},
	// 行の部品が自分で左右と上下の余白を持つので、一覧は左右に余白を付けない（送った印・カードなどは inset で揃える）
	list: {
		paddingTop: space.sm,
		paddingBottom: space.lg,
	},
	inset: {
		paddingHorizontal: space.lg,
	},
	cardWrap: {
		marginTop: space.sm,
	},
	listEmpty: {
		flexGrow: 1,
		justifyContent: 'center',
	},
	userRow: {
		alignItems: 'flex-end',
		gap: space.xs,
	},
	bubble: {
		maxWidth: 520,
		flexShrink: 1,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
		borderRadius: radius.composer,
	},
	pendingBubble: {
		opacity: 0.7,
	},
	bubbleText: {
		fontSize: type.chat,
		lineHeight: 23,
		fontWeight: '500',
	},
	pendingNote: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	cut: {
		fontSize: type.caption,
		color: colors.textMuted,
		textAlign: 'center',
	},
	newBelow: {
		position: 'absolute',
		alignSelf: 'center',
		bottom: space.sm,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingHorizontal: space.md,
		paddingVertical: space.snug,
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
		backgroundColor: colors.panel,
	},
	newBelowLabel: {
		fontSize: type.meta,
		color: colors.text,
	},
	composerWrap: {
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: colors.border,
		paddingTop: space.sm,
		paddingHorizontal: space.lg,
		backgroundColor: colors.bg,
	},
	composer: {
		flexDirection: 'row',
		alignItems: 'flex-end',
		gap: space.sm,
	},
	input: {
		flex: 1,
		minWidth: 0,
		maxHeight: 140,
		minHeight: 40,
		paddingHorizontal: space.md,
		paddingTop: 10,
		paddingBottom: 10,
		borderRadius: radius.input,
		backgroundColor: colors.raised,
		color: colors.text,
		fontSize: type.input,
	},
	send: {
		width: 40,
		height: 40,
		borderRadius: radius.pill,
		alignItems: 'center',
		justifyContent: 'center',
	},
});
