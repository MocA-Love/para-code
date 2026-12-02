// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowUp, Monitor } from 'lucide-react-native';
import { haptic } from '../../haptics.js';
import { useKeyboardCoverage } from '../../hooks/useKeyboardVisible.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { useShortcutSlot } from '../../ipad/shortcutRegistry.js';
import { useContentColumnStyle } from '../../ipad/useContentColumn.js';
import { monoFamily } from '../../monoFont.js';
import { useParaToast } from '../../paraToast.js';
import { colors, radius, space, type } from '../../theme.js';
import { EmptyState, Icon, iconSize, useThemeColors } from '../../ui/index.js';
import { useBotConversation } from './botConversation.js';
import { botChatPlaceLine, botRefusalText, botStatusLine, newBotOpId, type BotChatMessage, type MobileBot } from './bots.js';
import { botKey, refreshBotChat, sendBotChat, useBotPages } from './botStore.js';

/** 作業中・送った直後に会話を読み直す間隔。 */
const POLL_MS = 4_000;
/** 送った後に読み直し続ける長さ（起こしてから返事が記録に出るまで）。 */
const AFTER_SEND_MS = 90_000;
/** 送ったまま記録に出てこない文を、送った印として出しておく長さ。 */
const PENDING_MS = 60_000;

/**
 * Bot のページの「会話」タブ（`bots.chat.v1` の PC だけ）。その Bot の最後の会話を、起きていても眠っていても PC の
 * 吹き出しで受け取る会話でも、同じ場所で読む。入力欄から送ると、眠っていれば PC の画面を前に出さずに裏で起こす（PC が
 * 持ち主の発言として扱う）。許可・質問のカードは後の版で足す（今はセッションの画面か PC で答える）。
 */
export function BotChatTab({ pcId, bot, active, connected }: { pcId: string; bot: MobileBot; active: boolean; connected: boolean }) {
	const router = useRouter();
	const theme = useThemeColors();
	const insets = useStableInsets();
	const keyboardCover = useKeyboardCoverage();
	const column = useContentColumnStyle();
	const conversation = useBotConversation(router, pcId, bot.id, active);
	const chat = useBotPages(s => s.chats[botKey(pcId, bot.id)]);
	const [failed, setFailed] = useState(false);
	const [text, setText] = useState('');
	const [sending, setSending] = useState(false);
	const [focused, setFocused] = useState(false);
	const [pending, setPending] = useState<{ readonly text: string; readonly at: number } | undefined>(undefined);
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

	// 作業中と、送った直後は少しずつ読み直す（記録に返事が出るまで State の時刻が動かないことがある）
	const polling = active && connected && (bot.activity === 'working' || Date.now() - sentAt < AFTER_SEND_MS);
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
		if (chat?.messages.some(message => message.role === 'user' && message.text.includes(pending.text.trim())) === true) {
			setPending(undefined);
			return undefined;
		}
		const timer = setTimeout(() => setPending(undefined), Math.max(0, pending.at + PENDING_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [chat, pending]);

	const trimmed = text.trim();
	const sendDisabled = sending || trimmed.length === 0 || bot.paused || !connected;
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
				setText('');
				setPending({ text: body, at: Date.now() });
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
	const empty = messages.length === 0 && pending === undefined;
	const place = chat !== undefined ? botChatPlaceLine(chat.kind) : undefined;
	return (
		<View style={styles.fill}>
			<View style={[styles.strip, column]}>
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
			<ScrollView
				ref={scroll}
				style={styles.fill}
				contentContainerStyle={[styles.list, column, empty && styles.listEmpty]}
				keyboardShouldPersistTaps="handled"
				onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
			>
				{empty ? (
					<EmptyState
						title={chat === undefined ? (failed ? '会話を読めませんでした' : '会話を読んでいます…') : chat.unreadable ? '前の会話を読めません' : 'まだ会話がありません'}
						body={chat?.unreadable === true ? '話しかけると続きから起きます。' : failed ? 'PC との接続を確かめてください。' : undefined}
					/>
				) : (
					<>
						{chat?.truncated === true ? <Text style={styles.cut}>前の会話は省いています</Text> : null}
						{messages.map(message => <ChatLine key={message.rev} message={message} bubble={theme.bubble} onBubble={theme.onBubble} />)}
						{pending !== undefined ? (
							<View style={styles.userRow}>
								<View style={[styles.bubble, styles.pendingBubble, { backgroundColor: theme.bubble }]}>
									<Text style={[styles.bubbleText, { color: theme.onBubble }]}>{pending.text}</Text>
								</View>
								<Text style={styles.pendingNote}>送りました</Text>
							</View>
						) : null}
					</>
				)}
			</ScrollView>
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
						<Icon icon={ArrowUp} size={iconSize.sm} color={sendDisabled ? colors.textMuted : theme.onBubble} />
					</Pressable>
				</View>
			</View>
		</View>
	);
}

/** 吹き出し 1 つ。自分の発言は右の吹き出し、Bot の文は左の地の文、道具は 1〜2 行の小さな行。 */
function ChatLine({ message, bubble, onBubble }: { message: BotChatMessage; bubble: string; onBubble: string }) {
	if (message.role === 'user' && message.kind === 'text') {
		return (
			<View style={styles.userRow}>
				<View style={[styles.bubble, { backgroundColor: bubble }]}>
					<Text style={[styles.bubbleText, { color: onBubble }]} selectable>{message.text}</Text>
				</View>
			</View>
		);
	}
	if (message.kind === 'tool_use' || message.kind === 'tool_result') {
		const head = message.kind === 'tool_use' ? (message.tool ?? '道具') : '結果';
		return (
			<View style={styles.toolRow}>
				<Text style={[styles.toolHead, message.isError === true && styles.toolError]}>{head}</Text>
				<Text style={styles.toolText} numberOfLines={2}>{message.text.replace(/\s+/g, ' ').trim()}</Text>
			</View>
		);
	}
	return (
		<View style={styles.botRow}>
			{message.kind === 'question' ? <Text style={styles.toolHead}>質問</Text> : null}
			<Text style={styles.botText} selectable>{message.text}</Text>
			{message.cut === true ? <Text style={styles.cut}>長いので途中までです</Text> : null}
		</View>
	);
}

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
	list: {
		paddingHorizontal: space.lg,
		paddingTop: space.md,
		paddingBottom: space.lg,
		gap: space.md,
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
	botRow: {
		gap: space.xs,
	},
	botText: {
		fontSize: type.chat,
		lineHeight: 23,
		color: colors.text,
	},
	toolRow: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.sm,
	},
	toolHead: {
		fontSize: type.caption,
		fontWeight: '600',
		color: colors.textMuted,
		fontFamily: monoFamily,
	},
	toolError: {
		color: colors.red,
	},
	toolText: {
		flex: 1,
		minWidth: 0,
		fontSize: type.caption,
		color: colors.textMuted,
		fontFamily: monoFamily,
	},
	cut: {
		fontSize: type.caption,
		color: colors.textMuted,
		textAlign: 'center',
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
