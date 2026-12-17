// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CircleAlert } from 'lucide-react-native';
import { AGENT_RESUME_CAPABILITY, AGENT_RESUME_PROMPT_LIMIT, parseAgentPastSessionPreview, type AgentPastSessionPreview } from '../../../../../../src/agentSessions.js';
import { enqueueAgentSend, resumeAndSend, useAgentSendLive, type AgentResumeCodexAccount } from '../../../../../../src/agentSendQueue.js';
import { sendPcRequest, useAppStore } from '../../../../../../src/appState.js';
import { scaleChatStyles } from '../../../../../../src/chatTextScale.js';
import { MarkdownText } from '../../../../../../src/components/markdownText.js';
import { ChatTextScaleProvider, useChatTextScaleFor } from '../../../../../../src/ui/chatTextScale.js';
import { useParaToast } from '../../../../../../src/paraToast.js';
import { providerLabel } from '../../../../../../src/features/activity/activityParts.js';
import { CenterSpinner, useReadableColumn } from '../../../../../../src/features/code/codeParts.js';
import { MessageContextMenu, chatTextSelectable } from '../../../../../../src/features/session/messageContextMenu.js';
import { QueuedSendsBanner } from '../../../../../../src/features/session/queuedSends.js';
import { haptic } from '../../../../../../src/haptics.js';
import { paraAlert } from '../../../../../../src/paraAlert.js';
import { pcRequestErrorText } from '../../../../../../src/pcRequestErrorText.js';
import { usePcCapability } from '../../../../../../src/hooks/usePcCapability.js';
import { useRouteSpace } from '../../../../../../src/hooks/useRouteTargets.js';
import { useKeyboardCoverage } from '../../../../../../src/hooks/useKeyboardVisible.js';
import { useStableInsets } from '../../../../../../src/hooks/useStableInsets.js';
import { firstParam, routes } from '../../../../../../src/routes.js';
import { colors, radius, space, type } from '../../../../../../src/theme.js';
import { formatRelativeTime, useNow } from '../../../../../../src/time.js';
import { Button, EmptyState, Screen, ScreenHeader } from '../../../../../../src/ui/index.js';

/**
 * 過去の会話 1 つ（`/pc/[pcId]/session/[spaceId]/history/[key]`、W2-29）。
 *
 * 会話の中身を読み、下の入力欄から続きを頼める。［再開して送る］で PC が裏で会話を再開し（PC の画面のスペースは
 * 切り替えない。権限は PC の既定）、準備ができたら依頼を渡す。PC に届かないときは、この端末に預かり
 * （24 時間まで）、つながった後に「再開して送る」を確かめてから送る。
 */
/** PC で選んでいる Codex のアカウントに無い会話を、どちらのアカウントで開くか尋ねる。やめたら undefined。 */
function chooseCodexAccount(message: string | undefined): Promise<Exclude<AgentResumeCodexAccount, 'ask'> | undefined> {
	return new Promise(resolve => {
		paraAlert.alert('前のアカウントの会話です', message, [
			{ text: '選んでいるアカウントで続ける', onPress: () => resolve('selected') },
			{ text: '前のアカウントで開く', onPress: () => resolve('previous') },
			{ text: 'やめる', style: 'cancel', onPress: () => resolve(undefined) },
		], { cancelable: true, onDismiss: () => resolve(undefined) });
	});
}

export default function AgentHistorySessionScreen() {
	const router = useRouter();
	const insets = useStableInsets();
	const keyboardCover = useKeyboardCoverage();
	const column = useReadableColumn();
	const params = useLocalSearchParams<{ pcId?: string; spaceId?: string; key?: string }>();
	const route = useRouteSpace(params.pcId, params.spaceId);
	const key = firstParam(params.key);
	const supported = usePcCapability(AGENT_RESUME_CAPABILITY);
	const live = useAgentSendLive();
	// 会話の文字サイズ（設定 → チャット UI）を、発言と続きの依頼の入力欄にもかける（会話の画面と同じ倍率）。
	const chatFontSize = useAppStore(s => s.chatFontSize);
	const textStyles = scaleChatStyles(styles, useChatTextScaleFor(chatFontSize));
	const [preview, setPreview] = useState<AgentPastSessionPreview | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	// 続きの依頼の入力欄は uncontrolled。文字は ref に控え、送れるかどうかだけを state に持つ
	const inputRef = useRef<TextInput>(null);
	const textRef = useRef('');
	const [hasText, setHasText] = useState(false);
	const updateText = (next: string) => {
		textRef.current = next;
		setHasText(next.trim().length > 0);
	};
	const clearText = () => {
		textRef.current = '';
		setHasText(false);
		inputRef.current?.clear();
	};
	const [sending, setSending] = useState(false);
	const [notice, setNotice] = useState<string | undefined>(undefined);
	// 読み直しの失敗の行の［再試行］で読んでいる間
	const [reloading, setReloading] = useState(false);
	const pcId = route.pcId;
	const spaceId = route.spaceId;
	const sourceId = route.space?.sourceId;
	const ready = route.status === 'active' && route.spaceStatus === 'ready' && supported && live;

	const load = useCallback(() => {
		if (!ready || pcId === undefined || spaceId === undefined || key === undefined) {
			return;
		}
		sendPcRequest<Record<string, unknown>>(pcId, 'scm', { t: 'agentSessionPreview', ws: spaceId, key })
			.then(reply => {
				const parsed = parseAgentPastSessionPreview(reply);
				if (parsed === undefined) {
					// 理由の欄に入る文。見出し（読み込めませんでした／読み直せませんでした）と同じ意味を重ねない
					setError('PC の応答を解釈できませんでした');
					return;
				}
				setPreview(parsed);
				setError(undefined);
			})
			// 既定の文も理由の欄に入るので、見出し（読み込めませんでした／読み直せませんでした）と同じ意味を重ねない
			.catch((reason: unknown) => setError(pcRequestErrorText(reason, '原因が分かりませんでした')))
			.finally(() => setReloading(false));
	}, [ready, pcId, spaceId, key]);
	useEffect(load, [load]);

	const openTerminal = (terminalKey: string) => {
		if (pcId !== undefined && spaceId !== undefined) {
			router.replace(routes.session(pcId, spaceId, { tab: { kind: 'terminal', terminalKey } }));
		}
	};

	const send = async () => {
		const prompt = textRef.current.trim();
		if (prompt.length === 0 || pcId === undefined || sourceId === undefined || key === undefined || sending) {
			return;
		}
		setSending(true);
		setNotice(undefined);
		try {
			if (!live) {
				// PC に届かない。預かって、つながった後に「再開して送る」を確かめる（黙って再開しない）。
				await enqueueAgentSend(pcId, prompt, { kind: 'resume', ws: sourceId, key, ...(preview !== undefined ? { title: preview.session.title, agent: preview.session.agent } : {}) });
				haptic('warning');
				clearText();
				setNotice('PC に届かないため預かりました。つながったら、再開して送るか確かめます（24 時間まで）');
				return;
			}
			let result = await resumeAndSend(pcId, sourceId, key, prompt, undefined, 'ask');
			if (result.status === 'choose-account') {
				// PC で選んでいる Codex のアカウントに無い会話。どちらのアカウントで開くかを選んでから送り直す
				const choice = await chooseCodexAccount(result.message);
				if (choice === undefined) {
					return;
				}
				result = await resumeAndSend(pcId, sourceId, key, prompt, undefined, choice);
			}
			// 依頼まで渡せたときだけ完了。会話は開けたが渡せなかった・確認待ちなどは注意として返す
			haptic(result.delivered === true ? 'success' : 'warning');
			const movedToTerminal = result.terminalKey !== undefined && result.status !== 'needs-trust';
			// 届かなかった（フォルダの信頼の確認待ちなど）ときは、入力欄の文を残す（PC で答えてから送り直せるように）
			if (result.delivered === true || movedToTerminal) {
				clearText();
			}
			if (result.terminalKey !== undefined && result.status !== 'needs-trust') {
				if (result.delivered !== true) {
					// 会話は開けたが依頼を渡せなかった・既に開いていた。開いた先の入力欄へ移して送り直してもらう。
					useAppStore.getState().setAgentDraft(result.terminalKey, prompt);
					useParaToast.getState().show({ key: `agent-resume-${key}`, text: result.message ?? '依頼は入力欄に残しました。送り直してください', icon: 'information-circle-outline', tone: 'warn' }, 6_000);
				}
				openTerminal(result.terminalKey);
				return;
			}
			setNotice(result.message ?? '会話を再開しました');
		} catch (reason) {
			haptic('error');
			setNotice(reason instanceof Error ? reason.message : '送れませんでした');
		} finally {
			setSending(false);
		}
	};

	const session = preview?.session;
	const body = (() => {
		if (!supported && route.status === 'active') {
			return <EmptyState icon={CircleAlert} title="PC の更新が必要です" body="過去の会話を開くには、PC の Para Code を最新にしてください。" />;
		}
		if (!live && preview === undefined) {
			return <EmptyState icon={CircleAlert} title="PC に接続していません" body="つながると会話の中身を読めます。続きの依頼は、下から送っておくと預かります。" />;
		}
		// 読めた会話があるときは、繋ぎ直しの読み直しに失敗しても会話を出したまま（失敗は入力欄の上に出す）
		if (error !== undefined && preview === undefined) {
			return <EmptyState icon={CircleAlert} title="会話を読み込めませんでした" body={error} action={{ label: '再読み込み', onPress: load }} />;
		}
		if (preview === undefined) {
			return <CenterSpinner label="会話を読み込んでいます…" />;
		}
		return <HistoryMessages preview={preview} chatFontSize={chatFontSize} column={column} />;
	})();

	return (
		<ChatTextScaleProvider size={chatFontSize}>
			<Screen>
				<ScreenHeader
					title={session?.title ?? '過去の会話'}
					subtitle={[session !== undefined ? providerLabel(session.agent) : undefined, route.space?.name].filter(part => part !== undefined).join(' · ')}
					backLabel="過去の会話へ戻る"
				/>
				<QueuedSendsBanner pcId={pcId} ws={sourceId} />
				{/* KeyboardAvoidingView はナビゲーションバーの下に置くとバーの高さぶんずれるので、覆われた高さを直接測って空ける */}
				<View style={[styles.fill, { paddingBottom: keyboardCover }]}>
					<View style={styles.fill}>{body}</View>
					{supported ? (
						// キーボードが出ている間は、ホームインジケーターの余白は要らない（キーボードの上に余白が残っていた）
						<View style={[styles.composer, { paddingBottom: (keyboardCover > 0 ? 0 : insets.bottom) + space.sm }, column]}>
							{error !== undefined && preview !== undefined ? (
								<View style={styles.reloadFailure}>
									<Text style={styles.reloadError}>最新の中身を読み直せませんでした（{error}）。表示は前に読んだときのままです{ready ? '' : '。PC とつながると読み直します'}</Text>
									<Button label="再試行" variant="secondary" size="sm" loading={reloading} disabled={!ready || reloading} onPress={() => {
										setReloading(true);
										load();
									}} />
								</View>
							) : null}
							{notice !== undefined ? <Text style={styles.notice}>{notice}</Text> : null}
							{session?.terminalKey !== undefined ? (
								<Button label="PC で開いている会話を開く" onPress={() => openTerminal(session.terminalKey!)} />
							) : (
								<>
									{/* uncontrolled（value を渡さない）。描き直しで日本語の変換中の文字へ値が書き戻されないように */}
									<TextInput
										ref={inputRef}
										style={textStyles.input}
										defaultValue=""
										onChangeText={updateText}
										placeholder="続きの依頼を書く"
										placeholderTextColor={colors.textMuted}
										multiline
										maxLength={AGENT_RESUME_PROMPT_LIMIT}
										accessibilityLabel="続きの依頼"
									/>
									<Button
										label={live ? '再開して送る' : 'PC に届き次第送る'}
										loading={sending}
										disabled={!hasText || sourceId === undefined || key === undefined}
										onPress={() => { void send(); }}
									/>
									<Text style={styles.hint}>PC で会話を裏で再開します（PC の画面は切り替えません）。権限は PC の既定のままです。</Text>
								</>
							)}
						</View>
					) : null}
				</View>
			</Screen>
		</ChatTextScaleProvider>
	);
}

/**
 * 過去の会話の発言の一覧（最大 200 件）。入力欄と別の部品にして memo し、続きの依頼を 1 文字打つたびに
 * 全部の発言（MarkdownText）を描き直さない。経過時間の 1 分ごとの描き直しもここだけで済ませる。
 */
const HistoryMessages = memo(function HistoryMessages({ preview, chatFontSize, column }: {
	preview: AgentPastSessionPreview;
	chatFontSize: Parameters<typeof useChatTextScaleFor>[0];
	column: StyleProp<ViewStyle>;
}) {
	const now = useNow();
	const textStyles = scaleChatStyles(styles, useChatTextScaleFor(chatFontSize));
	const session = preview.session;
	// 新しい発言から見せる（続きを頼む画面なので、最後のやり取りが入力欄のすぐ上に来るようにする）。
	// 逆さの一覧（inverted）にはしない。発言の長押しメニューのプレビューや文字の選択が、上下を反転したセルの中で崩れるおそれがあるため。
	// 代わりに、中身の高さが初めて分かったとき 1 回だけ末尾へ送る（読み直しで発言が増えても、読んでいる位置は動かさない）
	const listRef = useRef<FlatList<AgentPastSessionPreview['messages'][number]>>(null);
	const scrolledToEnd = useRef(false);
	return (
		<FlatList
			ref={listRef}
			data={preview.messages}
			keyExtractor={(_message, index) => String(index)}
			contentContainerStyle={[styles.content, column]}
			keyboardShouldPersistTaps="handled"
			keyboardDismissMode="on-drag"
			// 末尾から見せるので、はじめに描く件数を末尾まで届く数にする（途中までしか描かないと末尾へ送れない）
			initialNumToRender={preview.messages.length}
			ItemSeparatorComponent={MessageGap}
			ListHeaderComponent={preview.truncated ? <Text style={textStyles.truncated}>古い発言は省略しています</Text> : null}
			onContentSizeChange={() => {
				if (!scrolledToEnd.current && preview.messages.length > 0) {
					scrolledToEnd.current = true;
					listRef.current?.scrollToEnd({ animated: false });
				}
			}}
			renderItem={({ item: message }) => (
				<View style={[textStyles.message, message.role === 'user' ? styles.user : undefined]}>
					<Text style={textStyles.role}>{message.role === 'user' ? 'あなた' : providerLabel(session.agent)}{message.ts !== undefined ? ` · ${formatRelativeTime(message.ts, now)}` : ''}</Text>
					{/* 長押しで会話と同じ発言のメニュー（コピー・範囲を選んでコピー・共有）。ここには入力欄への引用は無い */}
					<MessageContextMenu text={message.text} markdown={message.role === 'assistant'} plain="body" speaker={message.role === 'user' ? '自分の発言' : 'エージェントの発言'}>
						{message.role === 'assistant' ? <MarkdownText text={message.text} selectable={chatTextSelectable} /> : <Text style={textStyles.text} selectable={chatTextSelectable}>{message.text}</Text>}
					</MessageContextMenu>
				</View>
			)}
		/>
	);
});

function MessageGap() {
	return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
	gap: {
		height: space.sm,
	},
	fill: {
		flex: 1,
	},
	content: {
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
	},
	truncated: {
		marginVertical: space.xs,
		textAlign: 'center',
		fontSize: type.caption,
		color: colors.textMuted,
	},
	message: {
		gap: space.xs,
		padding: space.md,
		borderRadius: radius.group,
		backgroundColor: colors.panel,
	},
	user: {
		backgroundColor: colors.raised,
	},
	role: {
		fontSize: type.caption,
		fontWeight: '600',
		color: colors.textMuted,
	},
	text: {
		fontSize: type.body,
		color: colors.text,
	},
	composer: {
		gap: space.sm,
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: colors.border,
	},
	input: {
		minHeight: 44,
		maxHeight: 160,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
		borderRadius: radius.control,
		backgroundColor: colors.panel,
		color: colors.text,
		fontSize: type.body,
	},
	notice: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	hint: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	reloadFailure: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	reloadError: {
		flex: 1,
		fontSize: type.meta,
		color: colors.red,
	},
});
