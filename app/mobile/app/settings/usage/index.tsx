// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useRouter } from 'expo-router';
import { Activity, ChevronRight, Cpu, Cuboid, Eye, EyeOff, GitPullRequest, Scissors, User } from 'lucide-react-native';
import { useAppStore, usePcResources } from '../../../src/appState.js';
import { useIsRegularWidth } from '../../../src/hooks/useSizeClass.js';
import { USAGE_PROVIDER_COLUMN_GAP, usageMetersPerRowFor, usageProviderColumnWidthFor } from '../../../src/ipad/ipadLayout.js';
import { haptic } from '../../../src/haptics.js';
import { alpha, colors, radius, space, type } from '../../../src/theme.js';
import { useNow } from '../../../src/time.js';
import { resourceLevelColor, staleValueLabel, todayCost, updatedAtLabel } from '../../../src/usageFormat.js';
import { resourcePercentLevel } from '../../../src/systemResources.js';
import { HeaderButton, Icon, Meter, MeterRow, iconSize } from '../../../src/ui/index.js';
import { GroupHeader, SettingsScreen } from '../../../src/features/settings/settingsScaffold.js';
import { settingsRoutes, type UsageDetailPage } from '../../../src/features/settings/settingsRoutes.js';
import { UsageHostPicker } from '../../../src/features/settings/usageHost.js';
import { DetailMessage, DetailNotConnected, DetailRefreshButton } from '../../../src/features/settings/usageDetailParts.js';
import { aggregateModels, unpricedModelNote } from '../../../src/features/settings/usageDetailModel.js';
import { ProviderUsageSection, UsageBigValue, UsageRow, UsageRowTitle, UsageSection, UsageSeparator } from '../../../src/features/settings/usageSections.js';
import { accountNumbers, formatUsd, ratioPercent, recentDailyAverage, usageFootNote, withEmailMaskNote } from '../../../src/features/settings/usageSummary.js';
import {
	aggregateAccounts,
	aggregateHiddenAccounts,
	entryTitle,
	hasAnyLimits,
	hasProviderLimits,
	isOldValue,
	latestProviderSnapshot,
	providerSnapshotOf,
	scopeCountLabel,
	summarizeCost,
	summarizeGithub,
	type UsageKind,
} from '../../../src/features/usage/usageAggregate.js';
import {
	AggregatedFetchNotes,
	AggregatedProviderSection,
	SeenOnChips,
	UsageEntryRows,
	UsageFetchNote,
	fetchNoteItems,
} from '../../../src/features/usage/usageOverviewParts.js';
import { useUsageAutoRefresh, useUsageOverview, useUsageStore } from '../../../src/features/usage/usageStore.js';
import { useUsageEmailMask } from '../../../src/features/usage/usageEmailMask.js';
import { useUsageScope } from '../../../src/features/usage/useUsageScope.js';
import { VoiceUsageSection } from '../../../src/features/usage/voiceUsageSection.js';

interface DetailLink {
	readonly page: UsageDetailPage;
	readonly label: string;
	readonly hint: string;
	readonly icon: typeof Activity;
}

/**
 * 上にカードの無い詳細の画面への入り口（コスト・読み上げ・GitHub・PC の状態はカードを押して開くので、ここには
 * 並べない。同じ画面への入り口を2か所に置かない）。
 */
const RTK_LINK: DetailLink = { page: 'rtk', label: 'RTK の節約', hint: 'コマンドの出力から削ったトークン', icon: Scissors };
const SYSTEM_LINK: DetailLink = { page: 'system', label: 'システム', hint: 'CPU・メモリ・ディスクと、何が使っているか', icon: Cuboid };

const KINDS: readonly UsageKind[] = ['limits', 'cost', 'github', 'voice'];

/**
 * 使用量（`/settings/usage`。Orca の accounts、モックの「使用量」）。
 *
 * PC が2台以上なら全 PC の合計（案 B）: Claude / Codex はアカウントごとに1行（見えている PC をチップで添える）、
 * 今日のコストは足した値、GitHub のレート枠はアカウントごと、その下に「PC ごと」の行。行を押すとその PC だけの表示
 * （`?source=`）へ進む。PC が1台なら今までどおり、その PC の値を接続先（ローカル / SSH）を選んで見る。
 *
 * 値は `usageStore.ts` が全 PC（と SSH の接続先）から集め、最後に取れた値を 7 日残す。オフラインの PC は最後の値を
 * 薄く出して合計に入れる（今日のコストは今日取れた分だけ）。CPU・メモリ・SSD は desktop state の値だけを使う。
 */
export default function UsageScreen() {
	const { scope } = useUsageScope();
	return scope.kind === 'all' ? <UsageAllView /> : <UsageSourceView />;
}

function useRefreshControl(kinds: readonly UsageKind[], sourceKeys: readonly string[] | undefined) {
	const [pullRefreshing, setPullRefreshing] = useState(false);
	const sourcesKey = sourceKeys?.join('\u0000');
	const kindsKey = kinds.join(',');
	const onPullRefresh = useCallback(async () => {
		setPullRefreshing(true);
		try {
			await useUsageStore.getState().refresh(kindsKey.split(',') as UsageKind[], { bypassCache: true, ...(sourcesKey !== undefined ? { sourceKeys: sourcesKey.split('\u0000') } : {}) });
		} finally {
			setPullRefreshing(false);
		}
	}, [kindsKey, sourcesKey]);
	return { pullRefreshing, onPullRefresh };
}

/** 列の幅で決まる束の出し方（{@link ProviderColumns} が渡す）。 */
interface ProviderColumnLayout {
	/** リセットの期限の一覧を最初から開く（左右に並べたとき）。 */
	readonly expandResets: boolean;
	/** アカウントの行のメーターを1行に何個並べるか。 */
	readonly metersPerRow: 1 | 2;
}

/**
 * Claude と Codex の2つの束（と、Antigravity CLI を使う PC があれば Antigravity の束）。iPad の広い幅で本文に
 * 収まるときは左右に並べ、リセットの期限の一覧を最初から開く。Antigravity は折り返して左の列の2段目に置く。
 * 並べ方はスタイルだけで変え、木の形は変えない（幅は本文の実際の幅を測る。ウィンドウ幅ではない）。
 * 列の幅は `usageProviderColumnWidthFor` で決め、列の幅にメーター2つが収まらなければ1つずつ積む（`usageMetersPerRowFor`）。
 */
function ProviderColumns({ claude, codex, antigravity }: {
	claude: (layout: ProviderColumnLayout) => ReactNode;
	codex: (layout: ProviderColumnLayout) => ReactNode;
	/** Antigravity の束。出さないときは null を返す（列の箱は残し、木の形を変えない）。 */
	antigravity: (layout: ProviderColumnLayout) => ReactNode;
}) {
	const regular = useIsRegularWidth();
	const [width, setWidth] = useState(0);
	const columnWidth = usageProviderColumnWidthFor(regular, width);
	const twoColumns = columnWidth !== undefined;
	const onLayout = useCallback((event: LayoutChangeEvent) => {
		const next = Math.floor(event.nativeEvent.layout.width);
		setWidth(prev => (prev === next ? prev : next));
	}, []);
	// 列には測った幅から決めた幅をそのまま当てる（flex で割ると中身の幅で押し広げられて本文の外へはみ出す）
	const columnStyle = twoColumns ? { width: columnWidth } : undefined;
	const layout: ProviderColumnLayout = { expandResets: twoColumns, metersPerRow: usageMetersPerRowFor(columnWidth) };
	return (
		<View style={twoColumns ? styles.providerRow : undefined} onLayout={onLayout}>
			<View style={columnStyle}>{claude(layout)}</View>
			<View style={columnStyle}>{codex(layout)}</View>
			<View style={columnStyle}>{antigravity(layout)}</View>
		</View>
	);
}

/** メールを番号で出す切り替え（スクリーンショット用。保存しない。ホームのカードも従う）。 */
function EmailMaskButton() {
	const masked = useUsageEmailMask(s => s.masked);
	const toggle = useUsageEmailMask(s => s.toggle);
	return (
		<HeaderButton
			icon={masked ? EyeOff : Eye}
			label="メールを番号で表示"
			round
			active={masked}
			onPress={() => {
				haptic('tick');
				toggle();
			}}
		/>
	);
}

function useOpenDetail(source: string | undefined) {
	const router = useRouter();
	return (page: UsageDetailPage) => {
		haptic('move');
		router.push(settingsRoutes.usageDetail(page, source));
	};
}

/**
 * カードの無い詳細の画面への入り口を、押せるタイルで並べる（2つなら左右に、1つなら全幅）。
 * 中身の値はこの画面では取りに行かない（RTK の値は詳細の画面を開いたときに取る）。
 */
function DetailLinkTiles({ links, onOpen }: { links: readonly DetailLink[]; onOpen: (page: UsageDetailPage) => void }) {
	return (
		<View style={styles.linkTiles}>
			{links.map(link => (
				<Pressable
					key={link.page}
					onPress={() => onOpen(link.page)}
					accessibilityRole="button"
					accessibilityLabel={link.label}
					accessibilityHint={link.hint}
					style={({ pressed }) => [styles.linkTile, pressed ? styles.linkTilePressed : undefined]}
				>
					<View style={styles.linkTileHead}>
						<Icon icon={link.icon} size={iconSize.sm} color={colors.textDim} />
						<Text style={styles.linkTileLabel} numberOfLines={1}>{link.label}</Text>
						<Icon icon={ChevronRight} size={iconSize.sm} color={colors.textMuted} />
					</View>
					<Text style={styles.linkTileHint} numberOfLines={2}>{link.hint}</Text>
				</Pressable>
			))}
		</View>
	);
}

/** CPU・メモリ・SSD のメーターの色（値が無ければ undefined でメーターの既定に任せる）。 */
function resourceColor(kind: 'cpu' | 'memory' | 'disk', percent: number | undefined): string | undefined {
	return percent !== undefined ? resourceLevelColor(resourcePercentLevel(kind, percent)) : undefined;
}

// --- 全 PC の合計 ------------------------------------------------------------------

function UsageAllView() {
	const router = useRouter();
	const now = useNow();
	const overview = useUsageOverview();
	const entries = overview.entries;
	useUsageAutoRefresh(KINDS);
	const { pullRefreshing, onPullRefresh } = useRefreshControl(KINDS, undefined);
	const openDetail = useOpenDetail(undefined);
	const anyOnline = entries.some(entry => entry.online);

	const claude = aggregateAccounts(entries, 'claude', now);
	const codex = aggregateAccounts(entries, 'codex', now);
	const antigravity = aggregateAccounts(entries, 'antigravity', now);
	const hiddenClaude = aggregateHiddenAccounts(entries, 'claude');
	const hiddenCodex = aggregateHiddenAccounts(entries, 'codex');
	const hiddenAntigravity = aggregateHiddenAccounts(entries, 'antigravity');
	// Antigravity は、agy の分を送ってきた PC が1台でもあるときだけ出す（入れていない人に空の束を出さない）
	const showAntigravity = hasProviderLimits(entries, 'antigravity');
	const anyLimits = hasAnyLimits(entries);
	const cost = summarizeCost(entries, now);
	const github = summarizeGithub(entries, now);
	const average = cost.merged !== undefined ? recentDailyAverage(cost.merged, now) : undefined;
	// 今日のモデルに、価格に未対応（トークンはあるのに金額 0）のものがあれば合計の下に書く。
	const unpricedNote = cost.merged !== undefined ? unpricedModelNote(aggregateModels(cost.merged, 1, 'all', now)) : undefined;
	const limitsLoading = overview.isLoading('limits');
	const costLoading = overview.isLoading('cost');
	const githubLoading = overview.isLoading('github');
	const onlineCount = entries.filter(entry => entry.online).length;
	// いつの値かが分からないと取り直すべきか決められないので、オンラインの PC の値のうちいちばん古い取得時刻を添える
	// （オフラインの PC の値は行ごとに薄く出して時刻を添えているので、ここには入れない）
	const fetchedTimes = entries.filter(entry => entry.online).flatMap(entry => [entry.values.limits?.at, entry.values.cost?.at]).filter((at): at is number => at !== undefined);
	const subtitle = [
		`${scopeCountLabel(entries)}の合計${onlineCount < entries.length ? `（オフライン ${entries.length - onlineCount}）` : ''}`,
		fetchedTimes.length > 0 ? updatedAtLabel(Math.min(...fetchedTimes), now) : undefined,
	].filter((part): part is string => part !== undefined).join(' · ');
	const costValues = Object.fromEntries(cost.rows.map(row => [row.key, { value: row.today !== undefined ? formatUsd(row.today) : undefined, at: row.at }]));
	const emailMasked = useUsageEmailMask(s => s.masked);
	// 隠したアカウントの番号は、見えているアカウントの後ろに振る（見えているアカウントの番号はホームと同じ）
	const numbers = emailMasked ? accountNumbers([...claude, ...codex, ...antigravity, ...hiddenClaude, ...hiddenCodex, ...hiddenAntigravity].map(item => item.account)) : undefined;
	const nothing = !anyOnline && entries.every(entry => entry.values.limits === undefined && entry.values.cost === undefined && entry.values.github === undefined && entry.values.voice === undefined);

	return (
		<SettingsScreen
			title="使用量"
			subtitle={withEmailMaskNote(subtitle, emailMasked)}
			right={(
				<>
					<EmailMaskButton />
					<DetailRefreshButton onPress={() => { void onPullRefresh(); }} disabled={pullRefreshing || !anyOnline} />
				</>
			)}
			refreshControl={<RefreshControl refreshing={pullRefreshing} onRefresh={() => { haptic('edge'); void onPullRefresh(); }} tintColor={colors.textDim} />}
		>
			{nothing ? <DetailNotConnected /> : (
				<>
					<AggregatedFetchNotes items={fetchNoteItems(overview, 'limits')} now={now} />
					<ProviderColumns
						claude={layout => <AggregatedProviderSection provider="claude" title="Claude" accounts={claude} hidden={hiddenClaude} emptySnapshot={latestProviderSnapshot(entries, 'claude')} anyLimits={anyLimits} loading={limitsLoading} now={now} showChips numbers={numbers} {...layout} />}
						codex={layout => <AggregatedProviderSection provider="codex" title="Codex" accounts={codex} hidden={hiddenCodex} emptySnapshot={latestProviderSnapshot(entries, 'codex')} anyLimits={anyLimits} loading={limitsLoading} now={now} showChips numbers={numbers} {...layout} />}
						antigravity={layout => (showAntigravity
							? <AggregatedProviderSection provider="antigravity" title="Antigravity" accounts={antigravity} hidden={hiddenAntigravity} emptySnapshot={latestProviderSnapshot(entries, 'antigravity')} anyLimits={anyLimits} loading={limitsLoading} now={now} showChips numbers={numbers} {...layout} />
							: null)}
					/>

					<AggregatedFetchNotes items={fetchNoteItems(overview, 'cost')} now={now} />
					<UsageSection title="今日のコスト" icon={Activity} onPress={() => openDetail('cost')}>
						<UsageRow trailing="chevron">
							<UsageBigValue>{cost.today !== undefined ? formatUsd(cost.today) : '—'}</UsageBigValue>
							<Text style={styles.small}>
								{cost.today === undefined && cost.merged === undefined
									? (costLoading ? '取得しています…' : 'まだ取得していません')
									: `${average !== undefined ? `7日平均 ${formatUsd(average)} · ` : ''}全 PC・すべてのエージェントの合計`}
							</Text>
							{cost.missingToday.length > 0 && cost.missingToday.length < entries.length ? (
								<Text style={styles.small}>{`${cost.missingToday.join('・')} は今日の値を取れていないため、合計に入っていません`}</Text>
							) : null}
							{unpricedNote !== undefined ? <Text style={styles.small}>{unpricedNote}</Text> : null}
						</UsageRow>
					</UsageSection>

					<VoiceUsageSection entries={entries} overview={overview} now={now} onPress={() => openDetail('voice')} />

					<AggregatedFetchNotes items={fetchNoteItems(overview, 'github')} now={now} />
					<UsageSection title="GitHub" icon={GitPullRequest} onPress={() => openDetail('github')}>
						{github.accounts.length === 0 ? (
							<UsageRow trailing="chevron">
								<UsageRowTitle title={githubLoading ? '取得しています…' : 'まだ取得していません'} />
							</UsageRow>
						) : github.accounts.map((account, index) => {
							const core = account.rateLimits.find(entry => entry.resource === 'core');
							const graphql = account.rateLimits.find(entry => entry.resource === 'graphql');
							return (
								<View key={account.key}>
									{index > 0 ? <UsageSeparator /> : null}
									<UsageRow trailing={index === 0 ? 'chevron' : undefined}>
										<View style={[styles.githubBody, account.old ? styles.old : undefined]}>
											<UsageRowTitle
												title={account.label}
												hint={core === undefined && graphql === undefined
													? (!account.ghAvailable ? 'PC に gh が見つかりません' : account.rateLimitError ?? 'レート枠を取得できませんでした')
													: account.login === undefined ? 'アカウント名の届かない PC（PC ごとに表示）' : undefined}
											/>
											{core !== undefined || graphql !== undefined ? (
												<MeterRow>
													<Meter label="REST" percent={core !== undefined ? ratioPercent(core.used, core.limit) : undefined} />
													<Meter label="GraphQL" percent={graphql !== undefined ? ratioPercent(graphql.used, graphql.limit) : undefined} />
												</MeterRow>
											) : null}
										</View>
										<SeenOnChips chips={account.seenOn} />
									</UsageRow>
								</View>
							);
						})}
						{github.merged !== undefined ? (
							<>
								<UsageSeparator />
								<UsageRow>
									<Text style={styles.small}>{`直近5分の呼び出し ${github.merged.totals.rolling5mCalls.toLocaleString()} 件 · 全 PC の合計`}</Text>
								</UsageRow>
							</>
						) : null}
					</UsageSection>

					<GroupHeader title="PC ごと" first />
					<UsageEntryRows
						entries={entries}
						values={costValues}
						now={now}
						onOpen={entry => { haptic('move'); router.push(settingsRoutes.usageSource(entry.key)); }}
					/>

					<DetailLinkTiles links={[RTK_LINK, SYSTEM_LINK]} onOpen={openDetail} />

					<View style={styles.foot}>
						<Icon icon={User} size={iconSize.sm} color={colors.textMuted} />
						<Text style={styles.footText}>同じアカウントを複数の PC で使っていても、上限は1つにまとめて出します（足しません）。オフラインの PC は最後に取れた値を薄く出します。アカウントの追加や再ログインは、PC の Para Code から行います。</Text>
					</View>
				</>
			)}
		</SettingsScreen>
	);
}

// --- 1つの出どころ ---------------------------------------------------------------

function UsageSourceView() {
	const now = useNow();
	const { scope, host, showHostPicker, sourceParam } = useUsageScope();
	const key = scope.kind === 'source' ? scope.key : '';
	const pcs = useAppStore(s => s.pcs);
	// CPU・メモリ・SSD は一覧（PcSummary）に載せず、使用量の画面だけがこの別の値を読む
	const resourcesByPc = usePcResources(s => s.byPc);
	const overview = useUsageOverview();
	const source = overview.sources.find(item => item.key === key);
	const entry = overview.entries.find(item => item.sourceKeys.includes(key));
	const pc = pcs.find(item => item.id === source?.pcId);
	const values = overview.valuesOf(key);
	const online = source?.online === true;
	const isPc = source?.kind !== 'ssh';
	const kinds: readonly UsageKind[] = isPc ? KINDS : ['limits', 'cost'];
	useUsageAutoRefresh(kinds, [key]);
	const { pullRefreshing, onPullRefresh } = useRefreshControl(kinds, [key]);
	const openDetail = useOpenDetail(sourceParam);

	const limits = values?.limits;
	// この出どころが Antigravity CLI の分を送っているときだけ、その束を出す
	const antigravitySnapshot = limits !== undefined ? providerSnapshotOf(limits.value, 'antigravity') : undefined;
	const cost = values?.cost;
	const github = isPc ? values?.github : undefined;
	// 取りに行けない出どころ（オフラインの PC・応答しない接続先）の値は薄く残す。
	const dimmed = !online;
	const fetchedTimes = [limits?.at, cost?.at].filter((t): t is number => t !== undefined);
	const oldestFetchedAt = fetchedTimes.length > 0 ? Math.min(...fetchedTimes) : undefined;
	const label = source?.kind === 'ssh' ? `${source.hostLabel ?? ''}（${source.pcName} から SSH）` : entry !== undefined ? entryTitle(entry) : source?.pcName;
	const subtitle = [
		pcs.length > 1 || sourceParam !== undefined ? label : pc?.name,
		oldestFetchedAt !== undefined ? updatedAtLabel(oldestFetchedAt, now) : undefined,
	].filter((part): part is string => part !== undefined && part.length > 0).join(' · ') || undefined;

	const core = github?.value.rateLimits.find(item => item.resource === 'core');
	const graphql = github?.value.rateLimits.find(item => item.resource === 'graphql');
	const average = cost !== undefined ? recentDailyAverage(cost.value, now) : undefined;
	const resources = isPc && source !== undefined ? resourcesByPc[source.pcId] : undefined;
	const loadingLimits = overview.isLoading('limits', key);
	const loadingCost = overview.isLoading('cost', key);
	const loadingGithub = overview.isLoading('github', key);
	const notConnected = !online && limits === undefined && cost === undefined && github === undefined && values?.voice === undefined;
	// 番号は全 PC の合計と同じ（束ねた全アカウントの順）。合計に無いこの出どころのアカウントは後ろに足す
	const emailMasked = useUsageEmailMask(s => s.masked);
	const numbers = emailMasked
		? accountNumbers([
			...[...aggregateAccounts(overview.entries, 'claude', now), ...aggregateAccounts(overview.entries, 'codex', now), ...aggregateAccounts(overview.entries, 'antigravity', now)].map(item => item.account),
			...(limits?.value.claude?.accounts ?? []),
			...(limits?.value.codex?.accounts ?? []),
			...(antigravitySnapshot?.accounts ?? []),
			...[...aggregateHiddenAccounts(overview.entries, 'claude'), ...aggregateHiddenAccounts(overview.entries, 'codex'), ...aggregateHiddenAccounts(overview.entries, 'antigravity')].map(item => item.account),
			...(limits?.value.claude?.hiddenAccounts ?? []),
			...(limits?.value.codex?.hiddenAccounts ?? []),
			...(antigravitySnapshot?.hiddenAccounts ?? []),
		])
		: undefined;
	const staleNote = (value: { value: { stale?: boolean }; at: number } | undefined) => (value?.value.stale === true ? value.at : undefined);

	return (
		<SettingsScreen
			title="使用量"
			subtitle={withEmailMaskNote(subtitle, emailMasked)}
			right={(
				<>
					<EmailMaskButton />
					<DetailRefreshButton onPress={() => { void onPullRefresh(); }} disabled={pullRefreshing || !online} />
				</>
			)}
			refreshControl={<RefreshControl refreshing={pullRefreshing} onRefresh={() => { haptic('edge'); void onPullRefresh(); }} tintColor={colors.textDim} />}
		>
			{notConnected ? <DetailNotConnected /> : (
				<>
					{showHostPicker ? <UsageHostPicker host={host} /> : null}
					<UsageFetchNote error={overview.errorOf(key, 'limits')} hasPrevious={limits !== undefined} staleAt={staleNote(limits)} now={now} />
					{limits !== undefined && dimmed ? <DetailMessage tone="note">{staleValueLabel(limits.at, now)}</DetailMessage> : null}
					<ProviderColumns
						claude={layout => <ProviderUsageSection provider="claude" title="Claude" snapshot={limits?.value.claude} now={now} loading={loadingLimits} dimmed={dimmed || (entry !== undefined && isOldValue(entry, limits, now))} numbers={numbers} {...layout} />}
						codex={layout => <ProviderUsageSection provider="codex" title="Codex" snapshot={limits?.value.codex} now={now} loading={loadingLimits} dimmed={dimmed || (entry !== undefined && isOldValue(entry, limits, now))} numbers={numbers} {...layout} />}
						antigravity={layout => (antigravitySnapshot !== undefined
							? <ProviderUsageSection provider="antigravity" title="Antigravity" snapshot={antigravitySnapshot} now={now} loading={loadingLimits} dimmed={dimmed || (entry !== undefined && isOldValue(entry, limits, now))} numbers={numbers} {...layout} />
							: null)}
					/>

					<UsageFetchNote error={overview.errorOf(key, 'cost')} hasPrevious={cost !== undefined} staleAt={staleNote(cost)} now={now} />
					<UsageSection title="今日のコスト" icon={Activity} onPress={() => openDetail('cost')} dimmed={dimmed}>
						<UsageRow trailing="chevron">
							<UsageBigValue>{cost !== undefined ? formatUsd(todayCost(cost.value, now)) : '—'}</UsageBigValue>
							<Text style={styles.small}>
								{cost === undefined
									? (loadingCost ? '取得しています…' : 'まだ取得していません')
									: `${average !== undefined ? `7日平均 ${formatUsd(average)} · ` : ''}すべてのエージェントの合計`}
							</Text>
						</UsageRow>
					</UsageSection>

					{isPc ? (
						<>
							<VoiceUsageSection entries={entry !== undefined ? [entry] : []} overview={overview} now={now} onPress={() => openDetail('voice')} dimmed={dimmed} />

							<UsageFetchNote error={overview.errorOf(key, 'github')} hasPrevious={github !== undefined} staleAt={staleNote(github)} now={now} />
							<UsageSection title="GitHub" icon={GitPullRequest} onPress={() => openDetail('github')} dimmed={dimmed}>
								<UsageRow trailing="chevron">
									{core !== undefined || graphql !== undefined ? (
										<MeterRow>
											<Meter label="REST" percent={core !== undefined ? ratioPercent(core.used, core.limit) : undefined} />
											<Meter label="GraphQL" percent={graphql !== undefined ? ratioPercent(graphql.used, graphql.limit) : undefined} />
										</MeterRow>
									) : (
										<UsageRowTitle
											title={github === undefined ? (loadingGithub ? '取得しています…' : 'まだ取得していません') : 'レート枠を取得できませんでした'}
											hint={github !== undefined && !github.value.ghAvailable ? 'PC に gh が見つかりません' : github?.value.rateLimitError}
										/>
									)}
								</UsageRow>
							</UsageSection>

							<UsageSection title={`PC の状態${pc !== undefined && pcs.length > 1 ? `（${pc.name}）` : ''}`} icon={Cpu} onPress={() => openDetail('system')} dimmed={dimmed}>
								<UsageRow trailing="chevron">
									{resources !== undefined ? (
										<>
											{/* 3つを1段に並べる。色はシステムの画面と同じしきい値（systemResources.ts）で決める */}
											<MeterRow>
												<Meter stacked label="CPU" percent={resources.cpu} color={resourceColor('cpu', resources.cpu)} />
												<Meter stacked label="メモリ" percent={resources.memPercent} color={resourceColor('memory', resources.memPercent)} />
												<Meter stacked label="SSD" percent={resources.diskPercent} color={resourceColor('disk', resources.diskPercent)} />
											</MeterRow>
										</>
									) : (
										<UsageRowTitle title="値が届いていません" hint="この PC からはリソースの値が届いていません（PC 側の更新で出るようになります）" />
									)}
								</UsageRow>
							</UsageSection>
						</>
					) : null}

					<DetailLinkTiles links={[RTK_LINK]} onOpen={openDetail} />

					<View style={styles.foot}>
						<Icon icon={User} size={iconSize.sm} color={colors.textMuted} />
						<Text style={styles.footText}>{usageFootNote(limits?.value.claude)}</Text>
					</View>
				</>
			)}
		</SettingsScreen>
	);
}

const styles = StyleSheet.create({
	small: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	old: {
		opacity: alpha.strong,
	},
	githubBody: {
		gap: space.xs,
	},
	providerRow: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		alignItems: 'flex-start',
		// 段の間は束の下の余白（UsageSection の marginBottom）に任せ、列の間だけ空ける
		columnGap: USAGE_PROVIDER_COLUMN_GAP,
	},
	linkTiles: {
		flexDirection: 'row',
		gap: space.row,
		marginTop: space.xl,
	},
	linkTile: {
		flex: 1,
		minWidth: 0,
		backgroundColor: colors.panel,
		borderRadius: radius.card,
		paddingHorizontal: space.rowInset,
		paddingVertical: space.md,
		gap: space.xs,
	},
	linkTilePressed: {
		opacity: 0.7,
	},
	linkTileHead: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.snug,
	},
	linkTileLabel: {
		flex: 1,
		minWidth: 0,
		fontSize: type.body,
		fontWeight: '500',
		color: colors.text,
	},
	linkTileHint: {
		fontSize: type.meta,
		lineHeight: 17,
		color: colors.textDim,
	},
	foot: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.sm,
		marginTop: space.xl,
		paddingHorizontal: space.xs,
	},
	footText: {
		flex: 1,
		fontSize: type.meta,
		lineHeight: 17,
		color: colors.textMuted,
	},
});
