// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CircleAlert, CloudOff, History } from 'lucide-react-native';
import { AGENT_RESUME_CAPABILITY, parseAgentPastSessionPage, type AgentPastSession } from '../../../../../src/agentSessions.js';
import { sendPcRequest } from '../../../../../src/appState.js';
import { useAgentSendLive } from '../../../../../src/agentSendQueue.js';
import { CenterSpinner, useReadableColumn } from '../../../../../src/features/code/codeParts.js';
import { providerLabel } from '../../../../../src/features/activity/activityParts.js';
import { QueuedSendsBanner } from '../../../../../src/features/session/queuedSends.js';
import { haptic } from '../../../../../src/haptics.js';
import { pcRequestErrorText } from '../../../../../src/pcRequestErrorText.js';
import { usePcCapability } from '../../../../../src/hooks/usePcCapability.js';
import { useRouteSpace } from '../../../../../src/hooks/useRouteTargets.js';
import { useStableInsets } from '../../../../../src/hooks/useStableInsets.js';
import { routes } from '../../../../../src/routes.js';
import { colors, radius, space, type } from '../../../../../src/theme.js';
import { formatRelativeTime, useNow } from '../../../../../src/time.js';
import { Button, EmptyState, ListRow, Screen, ScreenHeader } from '../../../../../src/ui/index.js';

/** 検索の入力が止まってから一覧を引き直すまで。 */
const SEARCH_DEBOUNCE_MS = 350;
/** 前に読んでからこれ以上たった繋ぎ直しでは、一覧を読み直す（ms）。裏にいた間に PC で増えた会話を出すため。 */
const HISTORY_RELOAD_AFTER_MS = 2 * 60_000;

/**
 * スペースの過去の会話（`/pc/[pcId]/session/[spaceId]/history`、W2-29）。
 *
 * PC のセッション履歴と同じ一覧を新しい順に 30 件ずつ出す。押すと会話の中身を開き、そこから続きを頼める
 * （`history/[key]`）。PC で今開いている会話は、そのタブを開く（二重に再開しない）。
 */
export default function AgentHistoryScreen() {
	const router = useRouter();
	const insets = useStableInsets();
	const column = useReadableColumn();
	const now = useNow();
	const params = useLocalSearchParams<{ pcId?: string; spaceId?: string }>();
	const route = useRouteSpace(params.pcId, params.spaceId);
	const supported = usePcCapability(AGENT_RESUME_CAPABILITY);
	const [sessions, setSessions] = useState<readonly AgentPastSession[] | undefined>(undefined);
	const [nextOffset, setNextOffset] = useState<number | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [loadingMore, setLoadingMore] = useState(false);
	// 失敗の行の［再試行］で読み直している間（先頭からの読み直しは loadingMore を立てないため、別に持つ）
	const [retrying, setRetrying] = useState(false);
	const [query, setQuery] = useState('');
	const requestSeq = useRef(0);
	const pcId = route.pcId;
	const spaceId = route.spaceId;
	// つながっているかも見る（前面に戻った直後の繋ぎ直しの間に開くと、要求がすぐ失敗してそのまま残っていた）
	const live = useAgentSendLive();
	const ready = route.status === 'active' && route.spaceStatus === 'ready' && supported && live;
	// 最後に先頭から読めた一覧（検索語・PC・スペース・時刻）。繋がり直しただけで、読んでから間もなければ読み直さない
	const loaded = useRef<{ readonly query: string; readonly pcId: string; readonly spaceId: string; readonly at: number } | undefined>(undefined);
	const sessionsRef = useRef(sessions);
	sessionsRef.current = sessions;
	// 最後に失敗した読み込み。先頭（offset 0: 検索・繋ぎ直しの読み直し）の失敗は一覧の上に、「さらに読み込む」の失敗は一覧の下に出して再試行する
	const [retry, setRetry] = useState<{ readonly offset: number; readonly search: string; readonly fillTo: number | undefined; readonly received: number } | undefined>(undefined);

	/** `fillTo` を渡すと、その件数に届くまで続きのページも読む（読み進めた分を取り直す）。 */
	const load = useCallback((offset: number, search: string, fillTo?: number, received = 0) => {
		if (!ready || pcId === undefined || spaceId === undefined) {
			return;
		}
		const seq = ++requestSeq.current;
		if (offset > 0) {
			setLoadingMore(true);
		}
		sendPcRequest<Record<string, unknown>>(pcId, 'scm', { t: 'agentSessions', ws: spaceId, offset, ...(search.trim().length > 0 ? { query: search.trim() } : {}) })
			.then(reply => {
				if (seq !== requestSeq.current) {
					return;
				}
				const page = parseAgentPastSessionPage(reply);
				if (offset === 0) {
					loaded.current = { query: search, pcId, spaceId, at: Date.now() };
				}
				setSessions(previous => offset === 0 || previous === undefined ? page.sessions : [...previous, ...page.sessions]);
				setNextOffset(page.nextOffset);
				setError(undefined);
				setRetry(undefined);
				const total = received + page.sessions.length;
				if (fillTo !== undefined && total < fillTo && page.nextOffset !== undefined && page.sessions.length > 0) {
					load(page.nextOffset, search, fillTo, total);
				}
			})
			.catch((reason: unknown) => {
				if (seq === requestSeq.current) {
					setRetry({ offset, search, fillTo, received });
					setError(pcRequestErrorText(reason, '原因が分かりませんでした'));
				}
			})
			.finally(() => {
				if (seq === requestSeq.current) {
					setLoadingMore(false);
					setRetrying(false);
				}
			});
	}, [ready, pcId, spaceId]);

	useEffect(() => {
		const last = loaded.current;
		const same = last !== undefined && last.query === query && last.pcId === pcId && last.spaceId === spaceId;
		if (same && Date.now() - last.at < HISTORY_RELOAD_AFTER_MS) {
			return undefined;
		}
		// 間が空いた繋ぎ直しでは、裏にいた間に増えた会話を出すため読み直す（読み進めたページ数ぶん）
		const fillTo = same ? sessionsRef.current?.length : undefined;
		const timer = setTimeout(() => load(0, query, fillTo), query.length > 0 ? SEARCH_DEBOUNCE_MS : 0);
		return () => clearTimeout(timer);
	}, [load, query]);

	const open = (session: AgentPastSession) => {
		if (pcId === undefined || spaceId === undefined) {
			return;
		}
		haptic('move');
		router.push(session.terminalKey !== undefined
			? routes.session(pcId, spaceId, { tab: { kind: 'terminal', terminalKey: session.terminalKey } })
			: routes.agentHistorySession(pcId, spaceId, session.key));
	};

	// 先頭からの読み込みの失敗は、利用者がいる一覧の上に出す（下に出すと、前の検索語の一覧に紛れて気付けない）
	const failureAtTop = retry === undefined || retry.offset === 0;
	const failureRow = error !== undefined ? (
		<View style={[styles.failure, failureAtTop ? styles.failureTop : styles.failureBottom]}>
			<Text style={styles.failureText}>{ready ? `読み込めませんでした: ${error}` : `読み込めませんでした: ${error}。PC とつながると再試行できます`}</Text>
			<Button label="再試行" variant="secondary" size="sm" loading={retrying} disabled={!ready || loadingMore || retrying} onPress={() => {
				if (retry === undefined) {
					return;
				}
				setRetrying(true);
				// 失敗の後に検索語を変えていたら、古い検索語ではなく今の検索語で先頭から読み直す（古い語で読むと、今の検索の応答を捨ててしまう）
				if (retry.search !== query) {
					load(0, query);
				} else {
					load(retry.offset, retry.search, retry.fillTo, retry.received);
				}
			}} />
		</View>
	) : null;

	const body = (() => {
		if (!supported && route.status === 'active') {
			return <EmptyState icon={CircleAlert} title="PC の更新が必要です" body="過去の会話を開くには、PC の Para Code を最新にしてください。" />;
		}
		// つながっていないと読み込みは始まらない（再読み込みも届かない）。読み込み中の表示のまま止めず、つながれば読み込むと伝える
		if (!live && sessions === undefined) {
			return <EmptyState icon={CloudOff} title="PC に接続していません" body="PC とつながると、過去の会話を読み込みます。" />;
		}
		if (error !== undefined && sessions === undefined) {
			return <EmptyState icon={CircleAlert} title="一覧を読み込めませんでした" body={error} action={{ label: '再読み込み', onPress: () => load(0, query) }} />;
		}
		if (sessions === undefined) {
			return <CenterSpinner label="過去の会話を読み込んでいます…" />;
		}
		return (
			<FlatList
				data={sessions}
				keyExtractor={session => session.key}
				contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }, column]}
				keyboardShouldPersistTaps="handled"
				ItemSeparatorComponent={Separator}
				renderItem={({ item }) => (
					<View style={styles.row}>
						<ListRow
							label={item.title}
							hint={[providerLabel(item.agent), formatRelativeTime(item.updatedAt, now), item.terminalKey !== undefined ? 'PC で開いています' : undefined, item.preview].filter(part => part !== undefined).join(' · ')}
							onPress={() => open(item)}
						/>
					</View>
				)}
				ListHeaderComponent={
					<>
						{/* 切れている間は検索も「さらに読み込む」も PC へ届かない。前に読んだ一覧のままだと分かるようにする */}
						{!live && error === undefined ? <Text style={styles.offline} accessibilityLiveRegion="polite">PC に接続していません。表示は前に読んだときのままです。つながると、探す・続きを読み込むができます</Text> : null}
						{failureAtTop ? failureRow : null}
					</>
				}
				// 読み込めなかったときは「見つかりませんでした」「ありません」と言わない（失敗は一覧の上に出ている）
				ListEmptyComponent={error !== undefined ? null : <EmptyState icon={History} title={query.length > 0 ? '見つかりませんでした' : '過去の会話はありません'} body={query.length > 0 ? '別の言葉で探してください。' : 'このスペースでエージェントと話すと、ここに並びます。'} />}
				ListFooterComponent={
					<>
						{/* 「さらに読み込む」（続きのページ）の失敗は、読み進めた一覧の下に出す */}
						{failureAtTop ? null : failureRow}
						{/* 失敗の行が出ている間は、再試行と並べて「さらに読み込む」を出さない */}
						{nextOffset !== undefined && error === undefined ? (
							<Button label="さらに読み込む" variant="secondary" loading={loadingMore} disabled={!ready} onPress={() => load(nextOffset, query)} style={styles.more} />
						) : null}
					</>
				}
			/>
		);
	})();

	return (
		<Screen>
			<ScreenHeader title="過去の会話" subtitle={route.space?.name} backLabel="セッションへ戻る">
				<View style={[styles.searchWrap, column]}>
					{/* uncontrolled（value を渡さない）。描き直しで日本語の変換中の文字へ書き戻さない */}
					<TextInput
						style={styles.search}
						defaultValue=""
						onChangeText={setQuery}
						placeholder="題名や最後の発言で探す"
						placeholderTextColor={colors.textMuted}
						autoCorrect={false}
						autoCapitalize="none"
						clearButtonMode="while-editing"
						returnKeyType="search"
						accessibilityLabel="過去の会話を探す"
					/>
				</View>
			</ScreenHeader>
			<QueuedSendsBanner pcId={pcId} ws={route.space?.sourceId} />
			<View style={styles.fill}>{body}</View>
		</Screen>
	);
}

function Separator() {
	return <View style={styles.separator} />;
}

const styles = StyleSheet.create({
	fill: {
		flex: 1,
	},
	content: {
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
	},
	row: {
		borderRadius: radius.group,
		overflow: 'hidden',
		backgroundColor: colors.panel,
	},
	separator: {
		height: space.sm,
	},
	more: {
		marginTop: space.lg,
	},
	failure: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	failureTop: {
		marginBottom: space.sm,
	},
	failureBottom: {
		marginTop: space.lg,
	},
	offline: {
		marginBottom: space.sm,
		fontSize: type.meta,
		color: colors.textMuted,
	},
	failureText: {
		flex: 1,
		fontSize: type.meta,
		color: colors.red,
	},
	searchWrap: {
		paddingHorizontal: space.lg,
		paddingBottom: space.sm,
	},
	search: {
		minHeight: 36,
		paddingHorizontal: space.md,
		borderRadius: radius.control,
		backgroundColor: colors.panel,
		color: colors.text,
		fontSize: type.body,
	},
});
