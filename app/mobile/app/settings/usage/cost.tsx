// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { haptic } from '../../../src/haptics.js';
import { useAppStore } from '../../../src/appState.js';
import { useAppIsActive } from '../../../src/hooks/useAppIsActive.js';
import { MobileWarmLeaseLifecycle, type UsageAgent, type UsageBlockData } from '../../../src/store.js';
import { colors, space, type } from '../../../src/theme.js';
import { formatRelativeTime, useNow } from '../../../src/time.js';
import { localDateKey, dayCost, dayUnpriced, staleValueLabel, updatedAtLabel } from '../../../src/usageFormat.js';
import { Icon, ListGroup, ListRow, iconSize } from '../../../src/ui/index.js';
import { GroupHeader, SettingsScreen } from '../../../src/features/settings/settingsScaffold.js';
import { UsageHostPicker } from '../../../src/features/settings/usageHost.js';
import { settingsRoutes } from '../../../src/features/settings/settingsRoutes.js';
import { scopeCountLabel, summarizeCost, type UsageKind } from '../../../src/features/usage/usageAggregate.js';
import { AggregatedFetchNotes, UsageEntryRows, UsageFetchNote, fetchNoteItems } from '../../../src/features/usage/usageOverviewParts.js';
import { useUsageAutoRefresh, useUsageOverview, useUsageStore } from '../../../src/features/usage/usageStore.js';
import { useUsageScope } from '../../../src/features/usage/useUsageScope.js';
import { voiceDayLabel, voiceShortDate } from '../../../src/features/usage/voiceUsageModel.js';
import { formatPricedUsd, formatUsd } from '../../../src/features/settings/usageSummary.js';
import {
	AGENT_LABEL,
	agentsInData,
	aggregateModels,
	aggregateProjects,
	barPercent,
	formatTokens,
	prettyModelName,
	unpricedModelNote,
	updateCostWarmLeaseLifecycle,
	type AgentFilter,
} from '../../../src/features/settings/usageDetailModel.js';
import {
	COST_PERIOD_OPTIONS,
	activeBlock,
	blockProgress,
	costChartDays,
	costPeriodDays,
	costPeriodLabel,
	costTotals,
	dailyStacks,
	failedReportsLabel,
	formatClock,
	formatDurationMinutes,
	groupProjects,
	modelSeriesColors,
	projectDisplayName,
	seriesLegend,
	sessionsInPeriod,
	sharePercent,
	type CostPeriod,
	type ProjectGroup,
} from '../../../src/features/settings/usageCostModel.js';
import { CostDailyChart, SeriesDot } from '../../../src/features/settings/costDailyChart.js';
import {
	Bar,
	BarItem,
	ChoiceChips,
	DetailCard,
	DetailEmptyLine,
	DetailLoading,
	DetailMessage,
	DetailNotConnected,
	DetailRefreshButton,
	StatTile,
	StatTiles,
	staleStyle,
} from '../../../src/features/settings/usageDetailParts.js';

/** モデル・リポジトリ・セッションの表示上限。 */
const TOP_MODELS = 6;
const TOP_PROJECTS = 6;
const TOP_SESSIONS = 10;

const COST_KINDS: readonly UsageKind[] = ['cost'];

/**
 * コスト（`/settings/usage/cost`）。ccusage が集計したトークンとコストを、PC の AI コストのタブと同じ形で見る。
 * 最上部の期間（今日・7日・30日・90日）とエージェントの絞り込みを、KPI の4枚・日別の積み上げ・モデル別・
 * リポジトリ別・セッションに効かせる。5時間ブロックは進行中のものだけを出す（算出は `usageCostModel.ts`）。
 *
 * PC が2台以上なら全 PC の合計（日付・モデルごとに足したもの）と「PC ごとの今日のコスト」を出し、行を押すと
 * その PC だけの値（`?source=`）へ進む。PC が1台なら今までどおり接続先（ローカル / SSH）を選んで見る。
 * 値は `usageStore.ts` が出どころごとに持つ（オフラインの PC は最後の値を薄く出す）。開いている間は、見ている
 * PC の PC 側のキャッシュを温める（warm lease。全 PC へは送らない）。
 */
export default function CostScreen() {
	const now = useNow();
	const router = useRouter();
	const { warmLeaseReady, activePcId, controllerRevision, acquireUsageWarmLease } = useAppStore(useShallow(s => ({
		warmLeaseReady: s.connection === 'online' && s.pcOnline && s.sessionProtocolReady,
		activePcId: s.activePcId,
		controllerRevision: s.controllerRevision,
		acquireUsageWarmLease: s.acquireUsageWarmLease,
	})));
	const isFocused = useIsFocused();
	const isAppActive = useAppIsActive();
	const { scope, host, showHostPicker, sourceParam } = useUsageScope();
	const overview = useUsageOverview();
	const sourceKey = scope.kind === 'source' ? scope.key : undefined;
	const source = sourceKey !== undefined ? overview.sources.find(item => item.key === sourceKey) : undefined;
	// 全 PC の合計では、見ている PC のキャッシュだけを温める（全 PC へは温めの要求を送らない）。
	const leasePc = scope.kind === 'all' || scope.pcId === activePcId;
	const windowId = showHostPicker ? host.selectedHost?.windowId : undefined;

	const warmLeaseLifecycle = useRef<MobileWarmLeaseLifecycle | undefined>(undefined);
	warmLeaseLifecycle.current ??= new MobileWarmLeaseLifecycle();
	useEffect(() => {
		const lifecycle = warmLeaseLifecycle.current;
		if (lifecycle === undefined) {
			return undefined;
		}
		updateCostWarmLeaseLifecycle(lifecycle, {
			focused: isFocused,
			appActive: isAppActive,
			online: warmLeaseReady && leasePc,
			activePcId,
			controllerRevision,
		}, () => acquireUsageWarmLease(windowId));
		// active=false の update は factory を呼ばない（既存の lease を手放すだけ）ので、何も取らないものを渡す。
		return () => lifecycle.update(false, () => ({ dispose: () => { } }));
	}, [isFocused, isAppActive, warmLeaseReady, leasePc, activePcId, controllerRevision, acquireUsageWarmLease, windowId]);

	const sourceKeys = sourceKey !== undefined ? [sourceKey] : undefined;
	useUsageAutoRefresh(COST_KINDS, sourceKeys);
	const [pullRefreshing, setPullRefreshing] = useState(false);
	const [period, setPeriod] = useState<CostPeriod>('30');
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	const [agentFilter, setAgentFilter] = useState<AgentFilter>('all');

	// 全 PC の合計（日付・モデルごとに足したもの）か、1つの出どころの値。
	const summary = scope.kind === 'all' ? summarizeCost(overview.entries, now, agentFilter) : undefined;
	const timed = sourceKey !== undefined ? overview.valuesOf(sourceKey)?.cost : undefined;
	const data = summary !== undefined ? summary.merged : timed?.value;
	const fetchedAt = summary !== undefined ? summary.merged?.fetchedAt : timed?.at;
	const loading = overview.isLoading('cost', sourceKey);
	const online = scope.kind === 'all' ? overview.entries.some(entry => entry.online) : source?.online === true;
	// 取りに行けない出どころの値は薄く残す（いつの値かを文字で添える）。
	const stale = scope.kind === 'source' && !online;

	const onPullRefresh = useCallback(async () => {
		setPullRefreshing(true);
		try {
			await useUsageStore.getState().refresh(COST_KINDS, { bypassCache: true, ...(sourceKey !== undefined ? { sourceKeys: [sourceKey] } : {}) });
		} finally {
			setPullRefreshing(false);
		}
	}, [sourceKey]);

	const availableAgents = useMemo(() => (data !== undefined ? agentsInData(data) : []), [data]);
	// データからそのエージェントが消える（90日の縁など）と選択肢が出なくなる。選択だけが残ると
	// 全部 0 円の画面から戻れなくなるので「すべて」へ落とす。
	useEffect(() => {
		if (agentFilter !== 'all' && data !== undefined && !availableAgents.includes(agentFilter)) {
			setAgentFilter('all');
		}
	}, [agentFilter, availableAgents, data]);

	const windowDays = costPeriodDays(period);
	const periodLabel = costPeriodLabel(period);
	const agentFiltered = agentFilter !== 'all';
	const todayCost = summary !== undefined
		? summary.today
		: data !== undefined
			? (() => {
				const row = data.days.find(d => d.date === localDateKey(new Date(now)));
				return row !== undefined ? dayCost(row, agentFilter) : 0;
			})()
			: undefined;
	const todayIsUnpriced = summary !== undefined
		? summary.todayUnpriced
		: dayUnpriced(data?.days.find(d => d.date === localDateKey(new Date(now))), agentFilter);
	const totals = data !== undefined ? costTotals(data, windowDays, agentFilter, now) : undefined;
	const allModels = data !== undefined ? aggregateModels(data, windowDays, agentFilter, now) : [];
	const models = allModels.slice(0, TOP_MODELS);
	// 金額 0 のモデルは並びの最後に来るので、上位に切る前の一覧で判定する。
	const unpricedNote = unpricedModelNote(allModels);
	const maxModelCost = Math.max(0.01, ...models.map(m => m.cost));
	// 色はグラフの期間の合計で決め、グラフ・凡例・モデル別の点で同じものを使う。
	const chartDays = costChartDays(period);
	const chartModels = chartDays === windowDays ? allModels : (data !== undefined ? aggregateModels(data, chartDays, agentFilter, now) : []);
	const seriesColors = modelSeriesColors(chartModels);
	const stacks = data !== undefined ? dailyStacks(data, chartDays, agentFilter, now, seriesColors) : [];
	const chartBars = stacks.map(day => ({
		key: day.date,
		total: day.total,
		segments: day.segments,
		dayLabel: voiceDayLabel(day.date),
		valueLabel: day.topModel !== undefined && day.total > 0
			? `${formatPricedUsd(day.total, day.unpriced)} · ${prettyModelName(day.topModel.model)} ${formatUsd(day.topModel.cost)}`
			: formatPricedUsd(day.total, day.unpriced),
	}));
	const legend = seriesLegend(chartModels, seriesColors).map(item => ({ key: item.key, color: item.color, label: item.model !== undefined ? prettyModelName(item.model) : 'その他' }));
	const projectGroups = data !== undefined ? groupProjects(aggregateProjects(data, windowDays, now)).slice(0, TOP_PROJECTS) : [];
	const maxProjectCost = Math.max(0.01, ...projectGroups.map(p => p.cost));
	const sessions = data !== undefined ? sessionsInPeriod(data.sessions, windowDays, now).slice(0, TOP_SESSIONS) : [];
	// 5時間ブロックは Claude Code のもの。終わったブロックは出さない（取得から時間が経っていることがある）。
	const block = activeBlock(data?.block, now);
	// 全 PC の合計で進行中のブロックが2台以上にあると、時刻の範囲は PC ごとに違う（足した範囲は5時間を超える）。
	const blockSources = scope.kind === 'all'
		? overview.entries.filter(entry => activeBlock(entry.values.cost?.value.block, now) !== undefined).length
		: 1;
	const blockApplies = agentFilter === 'all' || agentFilter === 'claude';
	const agentSplit = !agentFiltered && totals !== undefined && totals.agentCosts.length > 1
		? totals.agentCosts.map(item => `${AGENT_LABEL[item.agent]} ${formatPricedUsd(item.cost, item.unpriced)}`).join(' · ')
		: undefined;
	const costSub = [
		period !== 'today' && todayCost !== undefined ? `今日 ${formatPricedUsd(todayCost, todayIsUnpriced)}` : undefined,
		agentFiltered ? `${AGENT_LABEL[agentFilter]}のみ` : agentSplit,
	].filter((part): part is string => part !== undefined).join('\n') || undefined;
	const label = scope.kind === 'all'
		? `${scopeCountLabel(overview.entries)}の合計`
		: sourceParam !== undefined ? (source?.kind === 'ssh' ? source.hostLabel : source?.pcName) : undefined;
	// PC 側は30分ごとに裏で集計し直す。いつの数字かが分からないと更新すべきか判断できないので、取得時刻を必ず添える。
	const subtitle = [
		label,
		fetchedAt !== undefined ? updatedAtLabel(fetchedAt, now) : undefined,
	].filter((part): part is string => part !== undefined && part.length > 0).join(' · ') || undefined;
	const toggleGroup = (key: string) => {
		haptic('tick');
		setExpanded(prev => {
			const next = new Set(prev);
			if (!next.delete(key)) {
				next.add(key);
			}
			return next;
		});
	};

	return (
		<SettingsScreen
			title="コスト"
			subtitle={subtitle}
			right={<DetailRefreshButton onPress={() => { void onPullRefresh(); }} disabled={pullRefreshing || loading} />}
			refreshControl={<RefreshControl refreshing={pullRefreshing} onRefresh={() => { haptic('edge'); void onPullRefresh(); }} tintColor={colors.textDim} />}
		>
			{showHostPicker ? <UsageHostPicker host={host} /> : null}
			{loading && data === undefined ? <DetailLoading /> : null}
			{scope.kind === 'all' ? (
				<AggregatedFetchNotes items={fetchNoteItems(overview, 'cost')} now={now} />
			) : (
				<UsageFetchNote error={overview.errorOf(sourceKey ?? '', 'cost')} hasPrevious={timed !== undefined} staleAt={timed?.value.stale === true ? timed.at : undefined} now={now} />
			)}
			{data !== undefined && data.failedReports.length > 0 ? (
				<DetailMessage tone="warn">一部のレポートを取得できませんでした（{failedReportsLabel(data.failedReports)}）</DetailMessage>
			) : null}
			{/* 薄くするだけだと読み込み中と見分けが付かないので、いつの値かを文字で添える。 */}
			{timed !== undefined && stale ? <DetailMessage tone="note">{staleValueLabel(timed.at, now)}</DetailMessage> : null}
			{data === undefined && !online ? <DetailNotConnected /> : null}

			{data !== undefined && totals !== undefined ? (
				<View style={stale ? staleStyle : undefined}>
					{/* 絞り込みは画面の最上部にまとめ、下のすべての数字に効かせる（押すと上の数字から変わる）。 */}
					<View style={styles.filters}>
						<ChoiceChips options={COST_PERIOD_OPTIONS} selected={period} onSelect={setPeriod} />
						{availableAgents.length > 1 ? (
							<ChoiceChips
								options={[{ value: 'all' as AgentFilter, label: 'すべてのエージェント' }, ...availableAgents.map(agent => ({ value: agent as AgentFilter, label: AGENT_LABEL[agent] }))]}
								selected={agentFilter}
								onSelect={setAgentFilter}
							/>
						) : null}
					</View>

					<View style={styles.kpis}>
						<StatTiles>
							<StatTile label={`コスト（${periodLabel}）`} value={formatPricedUsd(totals.cost, totals.unpriced)} sub={costSub} />
							<StatTile label="合計トークン" value={formatTokens(totals.totalTokens)} sub={`入力 ${formatTokens(totals.inputTokens)} · 出力 ${formatTokens(totals.outputTokens)}`} />
						</StatTiles>
						<StatTiles>
							<StatTile
								label="キャッシュ読み取り率"
								value={totals.cacheReadRate !== undefined ? `${totals.cacheReadRate.toFixed(1)}%` : '—'}
								sub={`読み取り ${formatTokens(totals.cacheReadTokens)} トークン`}
							/>
							<StatTile
								label="今の消費ペース"
								value={blockApplies && block?.tokensPerMinute !== undefined ? `${formatTokens(block.tokensPerMinute * 60)}/時` : '—'}
								sub={!blockApplies
									? 'Claude Code だけの値です'
									: block === undefined
										? '進行中のブロックはありません'
										: block.costPerHour !== undefined ? `約 ${formatPricedUsd(block.costPerHour, block.unpriced)}/時` : undefined}
							/>
						</StatTiles>
					</View>
					{unpricedNote !== undefined ? <DetailMessage tone="note">{unpricedNote}</DetailMessage> : null}

					{block !== undefined && blockApplies ? <BlockCard block={block} now={now} sources={blockSources} /> : null}

					{summary !== undefined && overview.entries.length > 1 ? (
						<>
							<GroupHeader title={`PC ごとの今日のコスト${agentFiltered ? `（${AGENT_LABEL[agentFilter as UsageAgent]}のみ）` : ''}`} />
							<UsageEntryRows
								entries={overview.entries}
								values={Object.fromEntries(summary.rows.map(row => [row.key, { value: row.today !== undefined ? formatPricedUsd(row.today, row.unpriced) : '—', at: row.at }]))}
								now={now}
								showResources={false}
								onOpen={entry => { haptic('move'); router.push(settingsRoutes.usageDetail('cost', entry.key)); }}
							/>
							{summary.missingToday.length > 0 && summary.missingToday.length < overview.entries.length ? (
								<DetailMessage tone="note">{`${summary.missingToday.join('・')} は今日の値を取れていないため、今日のコストに入っていません`}</DetailMessage>
							) : null}
						</>
					) : null}

					<GroupHeader title={`日別（直近${chartDays}日）`} />
					<CostDailyChart
						bars={chartBars}
						legend={legend}
						firstLabel={stacks[0] !== undefined ? voiceShortDate(stacks[0].date) : undefined}
						lastLabel={stacks.length > 0 ? voiceShortDate(stacks[stacks.length - 1]!.date) : undefined}
						emptyHint="棒をタップするとその日の内訳を出します"
						// 日付が変わると同じ位置が別の日を指すので、最初の日も選択を外す条件に入れる
						selectionKey={`${period}:${agentFilter}:${stacks[0]?.date ?? ''}`}
					/>

					<GroupHeader title={`モデル別（${periodLabel}）`} />
					<DetailCard>
						{models.length === 0 ? <DetailEmptyLine>データがありません</DetailEmptyLine> : null}
						{models.map(model => {
							const color = seriesColors.get(model.model) ?? colors.textDim;
							return (
								<BarItem
									key={model.model}
									leading={<SeriesDot color={color} />}
									name={prettyModelName(model.model)}
									value={formatPricedUsd(model.cost, model.unpriced)}
									valueNote={model.cost > 0 ? `(${sharePercent(model.cost, totals.cost).toFixed(1)}%)` : undefined}
									sub={`${AGENT_LABEL[model.agent]} · ${formatTokens(model.tokens)} トークン`}
									segments={[{ percent: barPercent(model.cost, maxModelCost), color }]}
								/>
							);
						})}
					</DetailCard>

					<GroupHeader title={`リポジトリ別（${periodLabel}）`} />
					<DetailCard>
						{projectGroups.length === 0 ? <DetailEmptyLine>データがありません</DetailEmptyLine> : null}
						{projectGroups.map(group => (
							<ProjectGroupItem
								key={group.key}
								group={group}
								percent={barPercent(group.cost, maxProjectCost)}
								expanded={expanded.has(group.key)}
								onToggle={() => toggleGroup(group.key)}
							/>
						))}
					</DetailCard>
					{agentFiltered && projectGroups.length > 0 ? (
						<DetailMessage tone="note">リポジトリ別はエージェントの内訳を持たないため、すべてのエージェントの合計を出しています。</DetailMessage>
					) : null}

					{/* セッションは PC が「直近のもの」を選んで送ってくる。期間は最後の動きで絞るが、エージェントは効かない。 */}
					<GroupHeader title={`直近のセッション${agentFiltered ? '（すべてのエージェント）' : ''}`} />
					{sessions.length === 0 ? (
						<DetailCard><DetailEmptyLine>データがありません</DetailEmptyLine></DetailCard>
					) : (
						<ListGroup>
							{sessions.map((session, index) => (
								<ListRow
									key={`${session.rawProject}-${index}`}
									label={session.rawProject.startsWith('-') ? projectDisplayName(session.rawProject) : session.project}
									hint={`${session.models.map(prettyModelName).join('・') || '—'} · ${formatTokens(session.totalTokens)} トークン · ${session.lastActivity !== undefined ? formatRelativeTime(session.lastActivity, now) : '—'}`}
									value={formatPricedUsd(session.totalCost, session.unpriced)}
								/>
							))}
						</ListGroup>
					)}
				</View>
			) : null}
		</SettingsScreen>
	);
}

/**
 * 進行中の5時間ブロック（Claude Code）。進み具合と残り時間は今の時刻から出し直す。
 * 2台以上の PC のブロックを足したとき（`sources > 1`）は、時刻の範囲と進み具合が PC ごとに違うので出さず、
 * コストと予測の合計だけを出す。
 */
function BlockCard({ block, now, sources }: { block: UsageBlockData; now: number; sources: number }) {
	const progress = blockProgress(block, now);
	const combined = sources > 1;
	return (
		<>
			<GroupHeader title={combined ? `今の5時間ブロック（Claude Code・PC ${sources}台の合計）` : '今の5時間ブロック（Claude Code）'} />
			<DetailCard>
				<View style={styles.block}>
					<View style={[styles.blockHead, combined ? styles.hidden : undefined]}>
						<Text style={styles.blockRange}>{`${formatClock(block.startTime)} – ${formatClock(block.endTime)}`}</Text>
						<Text style={styles.blockRemaining}>{`残り ${formatDurationMinutes(progress.remainingMinutes)}`}</Text>
					</View>
					<View style={combined ? styles.hidden : undefined}>
						<Bar segments={[{ percent: progress.ratio * 100, color: colors.blue }]} />
					</View>
					<View style={styles.blockStats}>
						<BlockStat label="今のコスト" value={formatPricedUsd(block.costUSD, block.unpriced)} />
						{block.projectedCost !== undefined ? <BlockStat label="予測コスト" value={formatPricedUsd(block.projectedCost, block.unpriced)} /> : null}
						{block.projectedTokens !== undefined ? <BlockStat label="予測トークン" value={formatTokens(block.projectedTokens)} /> : null}
					</View>
				</View>
			</DetailCard>
		</>
	);
}

function BlockStat({ label, value }: { label: string; value: string }) {
	return (
		<View style={styles.blockStat} accessible accessibilityLabel={`${label} ${value}`}>
			<Text style={styles.blockStatLabel} numberOfLines={1}>{label}</Text>
			<Text style={styles.blockStatValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
		</View>
	);
}

/** リポジトリ1つ（worktree を束ねたものはタップで開く）。 */
function ProjectGroupItem({ group, percent, expanded, onToggle }: { group: ProjectGroup; percent: number; expanded: boolean; onToggle: () => void }) {
	const expandable = group.children.length > 1;
	const name = expandable ? `${group.name}（worktree ${group.children.length}件）` : group.name;
	const item = (
		<BarItem
			leading={expandable ? <Icon icon={expanded ? ChevronDown : ChevronRight} size={iconSize.sm} color={colors.textMuted} /> : undefined}
			name={name}
			value={formatPricedUsd(group.cost, group.unpriced)}
			sub={group.parent}
			segments={[{ percent, color: colors.blue }]}
		/>
	);
	if (!expandable) {
		return item;
	}
	return (
		<View>
			<Pressable
				onPress={onToggle}
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				accessibilityLabel={`${name} ${formatPricedUsd(group.cost, group.unpriced)}`}
				accessibilityHint={expanded ? 'worktree ごとの内訳を閉じます' : 'worktree ごとの内訳を開きます'}
				style={({ pressed }) => (pressed ? styles.pressed : undefined)}
			>
				{item}
			</Pressable>
			{expanded ? (
				<View style={styles.children}>
					{group.children.map((child, index) => (
						<View key={`${child.rawName}:${index}`} style={styles.childRow}>
							<Text style={styles.childName} numberOfLines={1}>{child.label}</Text>
							<Text style={styles.childValue} numberOfLines={1}>{formatPricedUsd(child.cost, child.unpriced)}</Text>
						</View>
					))}
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	filters: {
		gap: space.xs,
		marginTop: space.sm,
	},
	kpis: {
		gap: space.row,
		marginTop: space.md,
	},
	block: {
		paddingVertical: space.row,
		gap: space.sm,
	},
	blockHead: {
		flexDirection: 'row',
		alignItems: 'baseline',
		justifyContent: 'space-between',
		gap: space.sm,
	},
	blockRange: {
		fontSize: type.label,
		fontWeight: '500',
		color: colors.text,
		fontVariant: ['tabular-nums'],
	},
	blockRemaining: {
		fontSize: type.meta,
		color: colors.textDim,
		fontVariant: ['tabular-nums'],
	},
	blockStats: {
		flexDirection: 'row',
		gap: space.md,
	},
	blockStat: {
		flex: 1,
		minWidth: 0,
		gap: 2,
	},
	blockStatLabel: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	blockStatValue: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
		fontVariant: ['tabular-nums'],
	},
	pressed: {
		opacity: 0.7,
	},
	// 木の形を変えずに隠す（条件で要素を出し入れしない）
	hidden: {
		display: 'none',
	},
	children: {
		paddingBottom: space.row,
		paddingLeft: space.lg,
		gap: space.xs,
	},
	childRow: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	childName: {
		flex: 1,
		minWidth: 0,
		fontSize: type.meta,
		color: colors.textDim,
	},
	childValue: {
		fontSize: type.meta,
		color: colors.textDim,
		fontVariant: ['tabular-nums'],
	},
});
