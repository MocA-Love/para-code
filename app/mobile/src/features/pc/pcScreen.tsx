// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Fragment, memo, useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused, useNavigation, useRouter } from 'expo-router';
import { Archive, ChartColumn, Layers, SlidersHorizontal } from 'lucide-react-native';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../appState.js';
import { unreadQuestionNotificationCount } from '../../components/notificationCount.js';
import { batteryLine, pcConnectionLine } from '../home/homeSummary.js';
import { useLastSession } from '../home/lastSessionStore.js';
import { LaunchDrawer, type LaunchPreset } from '../launch/launchDrawer.js';
import { BotSection } from '../bots/botSection.js';
import { botSectionRows } from '../bots/bots.js';
import { withoutBotPanes } from '../bots/botPanes.js';
import { botPageHrefOf } from '../bots/botPaneRoute.js';
import { buildRexSection, type RexPaneRow } from '../rex/rex.js';
import { RexSection } from '../rex/rexSection.js';
import { useRexStore } from '../rex/rexStore.js';
import { REX_CAPABILITY, holdRexWatch } from '../rex/rexWire.js';
import { AgentListRow, EmptySpaceRow, RowSeparator } from './agentListRow.js';
import { ArchiveDrawer } from './archiveDrawer.js';
import { LastKnownPcList } from './lastKnownPcList.js';
import { FilterDrawer } from './filterDrawer.js';
import { openSession } from './openSession.js';
import { usePcRouteId } from './pcRouteContext.js';
import { FilterChip, ModeButton, PcHeader, PcSearchBar, ToolbarRight } from './pcHeader.js';
import {
	EMPTY_PC_LIST_FILTER,
	PC_LIST_SORT_OPTIONS,
	archivedTerminals,
	buildPcList,
	effectivePcListGroup,
	filterCount,
	groupShortLabel,
	isHiddenBySection,
	kindLabel,
	pcListGroupOptions,
	resolveTerminalSpace,
	sortShortLabel,
	withSort,
	type PcListFilter,
	type PcListGroup,
} from './pcList.js';
import { EMPTY_PC_LIST_VIEW_OF_PC, chosenPcListGroup, effectivePcListFilter, pcListViewOf } from './pcListView.js';
import { EMPTY_PC_LIST_TRANSIENT, ensurePcListViewLoaded, usePcListView } from './pcListViewStore.js';
import { FAB_SIZE, LaunchFab, PcOfflineState, PcUpdateRequiredState, SectionToggle } from './pcListParts.js';
import { RowActions, type RowActionTarget } from './rowActions.js';
import { spaceColor } from './spaceColor.js';
import { startStatusSinceTracking } from './statusSinceStore.js';
import type { HomeSortKey } from '../../homeSort.js';
import { haptic } from '../../haptics.js';
import { useRoutePc } from '../../hooks/useRouteTargets.js';
import { useStableInsets } from '../../hooks/useStableInsets.js';
import { useContentColumnStyle } from '../../ipad/useContentColumn.js';
import { useShortcutSlot } from '../../ipad/shortcutRegistry.js';
import { stepKey } from '../../ipad/shortcuts.js';
import { useParaToast } from '../../paraToast.js';
import { isPairingRejected, shouldShowBattery } from '../../pcStatus.js';
import { PcCapability, pcHasCapability } from '../../pcCompat.js';
import { resetDetailColumnFor } from '../../ipad/detailColumn.js';
import { QueuedSendsBanner } from '../session/queuedSends.js';
import { routes } from '../../routes.js';
import type { WorkspaceState } from '../../store.js';
import { space } from '../../theme.js';
import { formatRelativeTime, useNow } from '../../time.js';
import { ActionSheet, EmptyState, PickerDrawer, Screen, connectionKind } from '../../ui/index.js';

// 行の経過時間の元（状態が変わった時刻）を早めに見張り始める（ホームと同じ。何度呼んでも1回だけ）。
startStatusSinceTracking();
// 一覧の表示条件（絞り込み・グループ・畳んだ段）の保存値を早めに読んでおく（何度呼んでも1回だけ）。
ensurePcListViewLoaded();

type Terminal = WorkspaceState['terminals'][number];
type Space = WorkspaceState['workspaces'][number];

const NO_TERMINALS: Terminal[] = [];
const NO_SPACES: Space[] = [];
/** Bot の節の開閉の鍵（段の開閉と同じ保存先）。 */
const BOT_SECTION_KEY = 'bots';

type Sheet = 'filter' | 'sort' | 'group' | 'archive' | 'more' | 'launch';

/**
 * PC の画面（`/pc/[pcId]`。Orca の host-screen、モックの「PC の画面（スペース一覧）」）。
 *
 *  - 2段のヘッダー: 戻る・状態の点と PC 名・再接続 ／ 絞り込み・並び順・グループ・アーカイブ・使用量・通知・検索
 *  - 一覧: 既定はスペースごとの段で、段の中は「エージェントの状態」順（要対応 → 実行中 → 未確認 → 待機）。
 *    行を押すとそのセッション、長押しと ⋯ で操作のシート。**要対応にはここでは答えない**（押すとセッションへ）
 *  - 右下の白い ＋ でエージェントを起動
 *  - つながっていない PC は「デスクトップに届きません」と再接続
 *
 * 一覧の組み立て（絞り込み・並び・グループ）は `src/features/pc/pcList.ts` の純関数。
 *
 * 置き場所は2つ（`placement`）:
 *  - `page`: 1列（iPhone、狭い iPad）。詳細の列の根（`app/pc/[pcId]/index.tsx`）に全面で出し、行を押すと押し進む
 *  - `column`: iPad の2列の左の列（`app/pc/[pcId]/_layout.tsx`）。行を押すと右の列の中身を入れ替える
 */
export const PcScreen = memo(function PcScreen({ placement, onCollapse }: {
	placement: 'page' | 'column';
	/** 渡すと見出しに「サイドバーを隠す」を出す（2列でセッションを開いているとき）。 */
	onCollapse?: () => void;
}) {
	const router = useRouter();
	// 左の列（`column`）はルートの Stack の画面（`pc/[pcId]`）の中にあるので、ここでの navigation は PC の画面ごと
	// 閉じる向きになる。1列（`page`）では詳細の列の根なので、戻ると親（ルートの Stack）へ伝わって同じく閉じる。
	// `router.back()` を使わないのは、2列で右にセッションが開いていると、そちらを閉じてしまうため。
	const navigation = useNavigation();
	const focused = useIsFocused();
	const insets = useStableInsets();
	const column = useContentColumnStyle();
	const now = useNow();
	const { pcId, pc, status } = useRoutePc(usePcRouteId());
	const active = status === 'active';
	// **`s.workspace` 本体は購読しない**（PC からの再送のたびに作り直される）。必要な部分だけを選ぶ。
	const terminals = useAppStore(s => (active ? s.workspace?.terminals ?? NO_TERMINALS : NO_TERMINALS));
	const spaces = useAppStore(s => (active ? s.workspace?.workspaces ?? NO_SPACES : NO_SPACES));
	const activeWs = useAppStore(s => (active ? s.workspace?.activeWs : undefined));
	const loaded = useAppStore(s => active && s.workspace !== undefined);
	// Bot の一覧（`bots.page.v1` の PC で、PC の設定で Bot がオンの間だけ届く）。古い PC・オフでは節を出さない
	const bots = useAppStore(s => (active && pcHasCapability(s.workspace, PcCapability.BotsPage) ? s.workspace?.bots : undefined));
	// Rex 連携（rex.v1 の PC で、PC の設定でオン・この端末を許可している間だけ節を出す。rex.ts の buildRexSection）
	const rexSupported = useAppStore(s => active && pcHasCapability(s.workspace, REX_CAPABILITY));
	const rexState = useRexStore(s => (pcId !== undefined ? s.states[pcId] : undefined));
	const shownRexPane = useRexStore(s => (pcId !== undefined ? s.shown[pcId] : undefined));
	// 画面が見えている間だけ Rex の一覧を購読する（PC は変わるたびに全量で送り直す）。iPhone で上にセッションを
	// 積んでいる間は止める。iPad の左の列は詳細の列を開いていても見えているので止めない
	const rexListVisible = focused || placement === 'column';
	useEffect(() => (pcId !== undefined && rexSupported && rexListVisible ? holdRexWatch(pcId) : undefined), [pcId, rexSupported, rexListVisible]);
	const { archivedKeys, pinnedKeys, preferences, setPreferences, notifications, setArchived, connectRelay } = useAppStore(useShallow(s => ({
		archivedKeys: s.archivedKeys, pinnedKeys: s.pinnedKeys, preferences: s.homePreferences, setPreferences: s.setHomePreferences,
		notifications: s.notifications, setArchived: s.setArchived, connectRelay: s.connectRelay,
	})));
	const lastTerminalKey = useLastSession(s => (s.value?.pcId === pcId ? s.value?.terminalKey : undefined));
	const toast = useParaToast(s => s.show);

	// 一覧の表示条件は画面の外（`pcListViewStore.ts`）に置く。アプリを終了しても残し、iPad の2列 ⇄ 1列で
	// この画面が作り直されても消さないため。
	// PC の「スペース」の一覧のセクション（state.sections.v1）。広告の無い古い PC には「セクション」の選択肢を出さない。
	// グループを選んでいなければ、セクションを使っている PC では「セクション」で出す（Q700）
	const sectionsSupported = useAppStore(s => active && pcHasCapability(s.workspace, PcCapability.StateSections));
	const chosenGroup = usePcListView(s => chosenPcListGroup(s.saved));
	const group = effectivePcListGroup(chosenGroup, sectionsSupported, spaces);
	const view = usePcListView(s => (pcId !== undefined ? pcListViewOf(s.saved, pcId) : EMPTY_PC_LIST_VIEW_OF_PC));
	const { query, searching } = usePcListView(s => (pcId !== undefined ? s.transient[pcId] : undefined) ?? EMPTY_PC_LIST_TRANSIENT);
	const { setGroup, setListFilter, setListQuery, setListSearching, toggleListSection } = usePcListView(useShallow(s => ({
		setGroup: s.setGroup, setListFilter: s.setFilter, setListQuery: s.setQuery, setListSearching: s.setSearching, toggleListSection: s.toggleSection,
	})));
	const filter = effectivePcListFilter(view, query, spaces.map(candidate => candidate.id));
	const collapsed = new Set(view.collapsed);
	const setFilter = (next: Pick<PcListFilter, 'kind' | 'states' | 'spaces'>) => {
		if (pcId !== undefined) {
			setListFilter(pcId, next);
		}
	};
	const [sheet, setSheet] = useState<Sheet | undefined>(undefined);
	const [menuKey, setMenuKey] = useState<string | undefined>(undefined);
	// 検索欄をこの画面で開いたか（開いたときだけ入力欄に合わせる。作り直しで開いたままのときは合わせない）。
	const [openedSearchHere, setOpenedSearchHere] = useState(false);

	const kind = pc !== undefined ? connectionKind(pc.connection, pc.pcOnline) : 'offline';
	// 資格を拒まれた PC は、1〜15分おきの確認の間だけ「接続しています…」になる。そこで一覧や
	// 読み込み中の表示へ揺れないよう、繋がるまでは再ペアリングの案内に固定する。
	const rejected = pc !== undefined && isPairingRejected(pc);
	// 版が合わない PC（W2-17）。再接続しても直らないので、どちらを更新するかの案内に固定する。
	const updateRequired = pc?.updateRequired;
	// 一時的に再接続している間は一覧を消さない（行が点滅すると押し間違える）。
	const showList = active && loaded && !rejected && updateRequired === undefined && (kind === 'connected' || kind === 'connecting');
	// Bot のペインは一覧に出さない（上の Bot の節から開く。要対応のものだけ残し、押すと Bot のページを開く。botPanes.ts）
	const listedTerminals = withoutBotPanes(terminals);
	const sections = buildPcList({ terminals: listedTerminals, spaces, activeWs, archivedKeys, pinnedKeys, preferences, group, filter });
	const archived = archivedTerminals(listedTerminals, archivedKeys);
	const unread = unreadQuestionNotificationCount(notifications);
	const detail = [
		pcConnectionLine(kind, pc?.lastOnlineAt, now, rejected, updateRequired),
		pc !== undefined && shouldShowBattery(pc) && pc.battery !== undefined ? batteryLine(pc.battery) : undefined,
	].filter((part): part is string => part !== undefined).join(' · ');

	const spaceOf = (terminal: Terminal) => resolveTerminalSpace(terminal, spaces, activeWs);
	const openTerminal = (terminalKey: string) => {
		const terminal = terminals.find(candidate => candidate.terminalKey === terminalKey);
		const owner = terminal !== undefined ? spaceOf(terminal) : undefined;
		if (pcId === undefined || terminal === undefined) {
			return;
		}
		const botPage = botPageHrefOf(useAppStore.getState().workspace, pcId, terminal);
		if (botPage !== undefined) {
			haptic('move');
			resetDetailColumnFor(pcId);
			router.push(botPage);
			return;
		}
		if (owner === undefined) {
			return;
		}
		openSession(router, {
			pcId,
			spaceId: owner.id,
			spaceName: owner.name,
			color: spaceColor(owner),
			terminalKey,
			title: terminal.title,
			...(owner.branch !== undefined ? { branch: owner.branch } : {}),
		});
	};
	// 行は memo で止めるので、渡す関数の参照は固定する（中身は最新の一覧を見る）。
	const openTerminalRef = useRef(openTerminal);
	openTerminalRef.current = openTerminal;
	const onOpenRow = useCallback((terminalKey: string) => openTerminalRef.current(terminalKey), []);
	const openSpace = (target: Space) => {
		if (pcId === undefined) {
			return;
		}
		openSession(router, { pcId, spaceId: target.id, spaceName: target.name, color: spaceColor(target), ...(target.branch !== undefined ? { branch: target.branch } : {}) });
	};
	const reconnect = () => {
		connectRelay();
		toast({ key: 'pc-reconnect', text: `${pc?.name ?? 'PC'} に再接続しています…`, icon: 'refresh-outline', tone: 'info' }, 2_500);
	};
	// 絞り込み（状態・スペース・種類）をしている間は Bot の節を出さない（検索語は Bot の名前にも効かせる）
	const botsShown = bots !== undefined && filterCount(filter) === 0 && filter.kind === 'all' && (() => {
		const rows = botSectionRows(bots, filter.query);
		return rows.active.length + rows.paused.length > 0;
	})();
	// 絞り込み（状態・スペース・種類）をしている間は Rex の節も出さない（検索語はペインの名前に効かせる）
	const rexModel = rexSupported && filterCount(filter) === 0 && filter.kind === 'all' ? buildRexSection(rexState, filter.query) : undefined;
	const openRexPane = (row: RexPaneRow) => {
		if (pcId === undefined) {
			return;
		}
		// iPad の 2 列では詳細の列の中身を入れ替える（Bot の行と同じ開き方）
		resetDetailColumnFor(pcId);
		router.push(routes.rexPane(pcId, row.hostId, row.pane.id));
	};
	const openBot = (botId: string) => {
		if (pcId === undefined) {
			return;
		}
		// iPad の 2 列では詳細の列の中身を入れ替える（行の「ソース管理」「メモ」と同じ開き方）
		resetDetailColumnFor(pcId);
		router.push(routes.bot(pcId, botId));
	};
	const toggleSection = (key: string) => {
		if (pcId !== undefined) {
			toggleListSection(pcId, key);
		}
	};

	const menuTerminal = menuKey !== undefined ? terminals.find(candidate => candidate.terminalKey === menuKey) : undefined;
	const menuSpace = menuTerminal !== undefined ? spaceOf(menuTerminal) : undefined;
	const menuTarget: RowActionTarget | undefined = menuTerminal !== undefined ? {
		terminalKey: menuTerminal.terminalKey,
		title: menuTerminal.title,
		agent: menuTerminal.agent === true,
		agentStatus: menuTerminal.agentStatus,
		pinned: pinnedKeys.has(menuTerminal.terminalKey),
		spaceId: menuSpace?.id,
		spaceName: menuSpace?.name,
		branch: menuSpace?.branch,
	} : undefined;
	// 絞り込みでスペースを1つだけ選んでいれば、そこへ起動する形でシートを開く。
	const onlySpace = filter.spaces.length === 1 ? filter.spaces[0] : undefined;
	const launchPreset: LaunchPreset | undefined = onlySpace !== undefined ? { kind: 'space', spaceId: onlySpace } : undefined;

	// 外付けキーボード: ⌥⌘↑↓ で一覧の前後のエージェントを開く、⌘N で起動のシート。
	const orderedKeys = sections.flatMap(section => (collapsed.has(section.key) || isHiddenBySection(section, collapsed) ? [] : section.rows.map(row => row.terminal.terminalKey)));
	const canLaunch = showList && kind === 'connected';
	useShortcutSlot('list', focused && showList ? {
		stepAgent: delta => {
			const next = stepKey(orderedKeys, lastTerminalKey, delta);
			if (next !== undefined) {
				openTerminal(next);
			}
		},
	} : undefined);
	useShortcutSlot('launch', focused && canLaunch ? { launch: () => setSheet('launch') } : undefined);
	const leave = () => {
		if (navigation.canGoBack()) {
			navigation.goBack();
		} else {
			router.replace('/');
		}
	};

	const botBlock = botsShown && bots !== undefined ? (
		<BotSection
			bots={bots}
			query={filter.query}
			collapsed={collapsed.has(BOT_SECTION_KEY)}
			onToggle={() => toggleSection(BOT_SECTION_KEY)}
			onOpen={openBot}
		/>
	) : null;
	// Rex の節は一覧の一番下（モックの案 A）
	const rexBlock = rexModel !== undefined && rexModel.kind !== 'hidden' ? (
		<RexSection model={rexModel} collapsed={collapsed} onToggle={toggleSection} currentPaneId={placement === 'column' ? shownRexPane : undefined} onOpen={openRexPane} />
	) : null;
	// スペースや一致する行が無くても、Bot と Rex の節は出す（空の案内はその間）
	const withBots = (empty: ReactElement) => (botBlock === null && rexBlock === null ? empty : (
		<ScrollView contentContainerStyle={[{ paddingBottom: insets.bottom + space.xl + FAB_SIZE + space.lg }, column]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
			{botBlock}
			{empty}
			{rexBlock}
		</ScrollView>
	));

	const renderBody = () => {
		if (status === 'unknown') {
			return <EmptyState title="この PC は見つかりません" body="ペアリングを解除した PC かもしれません。" />;
		}
		if (!showList) {
			if (updateRequired !== undefined) {
				return <PcUpdateRequiredState name={pc?.name ?? 'PC'} target={updateRequired} onRecheck={reconnect} />;
			}
			const connectingNow = kind === 'connecting' || status === 'inactive' || (active && !loaded && kind === 'connected');
			// 前回の一覧があれば、つながるまでそれを読み取り専用で出す（W2-25）。資格を拒まれた PC には出さない。
			if (!rejected && pc?.lastKnown !== undefined) {
				return <LastKnownPcList snapshot={pc.lastKnown} now={now} connecting={connectingNow} onReconnect={reconnect} />;
			}
			if (!rejected && connectingNow) {
				return <EmptyState title="接続中…" body={`${pc?.name ?? 'PC'} の状態を読み込んでいます。`} />;
			}
			return (
				<PcOfflineState
					name={pc?.name ?? 'PC'}
					lastOnline={pc?.lastOnlineAt !== undefined ? formatRelativeTime(pc.lastOnlineAt, now) : undefined}
					onReconnect={reconnect}
					pairingRejected={rejected}
					onRepair={() => { haptic('move'); router.push(routes.pair()); }}
				/>
			);
		}
		if (spaces.length === 0 && terminals.length === 0) {
			return withBots(<EmptyState title="スペースはまだありません" body="PC の Para Code でフォルダやリポジトリを開くと、ここに表示されます。右下の ＋ から新しいスペースも作れます。" />);
		}
		if (sections.length === 0) {
			return withBots(
				<EmptyState
					title="該当するエージェント・ターミナルがありません"
					body="検索語や絞り込みを変えてください。"
					action={{
						label: '絞り込みをクリア',
						onPress: () => {
							setFilter(EMPTY_PC_LIST_FILTER);
							if (pcId !== undefined) {
								setListQuery(pcId, '');
							}
						},
					}}
				/>,
			);
		}
		return (
			<ScrollView
				contentContainerStyle={[{ paddingBottom: insets.bottom + space.xl + FAB_SIZE + space.lg }, column]}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
			>
				{botBlock}
				{sections.map(section => {
					// 畳んだ PC のセクションの中のスペースは、見出しごと隠す（段の形は変えず、描かないだけ）
					if (isHiddenBySection(section, collapsed)) {
						return null;
					}
					const isCollapsed = collapsed.has(section.key);
					const hideSpace = section.kind === 'space';
					return (
						<View key={section.key}>
							{section.title !== undefined ? (
								<SectionToggle
									title={section.title}
									count={section.count ?? section.rows.length}
									collapsed={isCollapsed}
									onToggle={() => toggleSection(section.key)}
									{...(section.kind === 'section' ? { top: true, ...(section.color !== undefined ? { dotColor: section.color } : {}) } : {})}
									{...(section.tag !== undefined ? { tag: section.tag } : {})}
									{...(section.kind === 'pinned' ? { icon: 'pin' as const } : {})}
									{...(section.space !== undefined ? { icon: 'folder' as const, iconColor: spaceColor(section.space) } : {})}
									{...(section.bucket !== undefined ? { bucket: section.bucket } : {})}
								/>
							) : null}
							{isCollapsed ? null : section.emptySpace === true && section.space !== undefined ? (
								<EmptySpaceRow onPress={() => { const target = spaces.find(candidate => candidate.id === section.space?.id); if (target !== undefined) { openSpace(target); } }} />
							) : section.rows.map((row, index) => (
								<Fragment key={row.terminal.terminalKey}>
									{index > 0 ? <RowSeparator /> : null}
									<AgentListRow
										terminalKey={row.terminal.terminalKey}
										title={row.terminal.title}
										agent={row.terminal.agent === true}
										agentStatus={row.terminal.agentStatus}
										spaceName={row.space?.name}
										spaceColor={row.space !== undefined ? spaceColor(row.space) : spaceColor({ id: row.terminal.terminalKey })}
										branch={row.space?.branch}
										hideSpace={hideSpace}
										pinned={row.pinned}
										current={row.terminal.terminalKey === lastTerminalKey}
										now={now}
										onOpen={onOpenRow}
										onMenu={setMenuKey}
									/>
								</Fragment>
							))}
						</View>
					);
				})}
				{rexBlock}
			</ScrollView>
		);
	};

	return (
		<Screen>
			<PcHeader
				name={pc?.name ?? 'PC'}
				kind={kind}
				detail={detail}
				{...(kind !== 'connected' && status !== 'unknown' && !rejected ? { onReconnect: reconnect } : {})}
				pairingRejected={rejected}
				onBack={leave}
				{...(placement === 'column' && onCollapse !== undefined ? { onCollapse } : {})}
				toolbar={(
					<>
						<FilterChip count={filterCount(filter)} kind={kindLabel(filter.kind)} onPress={() => { haptic('move'); setSheet('filter'); }} />
						<ModeButton kind="sort" label={sortShortLabel(preferences.sort)} onPress={() => { haptic('move'); setSheet('sort'); }} />
						<ModeButton kind="group" label={groupShortLabel(group)} onPress={() => { haptic('move'); setSheet('group'); }} />
						<ToolbarRight
							archivedCount={archived.length}
							unread={unread}
							searching={searching}
							onMore={() => { haptic('move'); setSheet('more'); }}
							onNotifications={() => { haptic('move'); router.push(routes.notifications()); }}
							onToggleSearch={() => {
								haptic('move');
								if (pcId !== undefined) {
									setOpenedSearchHere(!searching);
									setListSearching(pcId, !searching);
								}
							}}
						/>
					</>
				)}
				{...(searching ? { search: <PcSearchBar value={query} onChange={next => { if (pcId !== undefined) { setListQuery(pcId, next); } }} autoFocus={openedSearchHere} /> } : {})}
			/>
			{/* PC に届かない間に預かったエージェントへの送信（W2-29）。確かめが要るものもここから開ける */}
			<QueuedSendsBanner pcId={pcId} />
			<View style={styles.body}>{renderBody()}</View>
			<LaunchFab disabled={!canLaunch} onPress={() => setSheet('launch')} />
			<FilterDrawer
				visible={sheet === 'filter'}
				filter={filter}
				spaces={spaces}
				onChange={setFilter}
				onClose={() => setSheet(undefined)}
			/>
			<PickerDrawer<HomeSortKey>
				visible={sheet === 'sort'}
				title="並び順"
				options={PC_LIST_SORT_OPTIONS.map(option => ({ value: option.value, label: option.label, hint: option.hint, icon: SlidersHorizontal }))}
				selected={preferences.sort}
				onSelect={value => setPreferences(withSort(preferences, value))}
				onClose={() => setSheet(undefined)}
			/>
			<PickerDrawer<PcListGroup>
				visible={sheet === 'group'}
				title="グループ"
				options={pcListGroupOptions(sectionsSupported).map(option => ({ value: option.value, label: option.label, icon: Layers }))}
				selected={group}
				onSelect={setGroup}
				onClose={() => setSheet(undefined)}
			/>
			<ActionSheet
				visible={sheet === 'more'}
				title="その他"
				actions={[
					{
						label: 'アーカイブ',
						icon: Archive,
						hint: archived.length > 0 ? `${archived.length}件をしまっています` : 'しまってあるものはありません',
						disabled: archived.length === 0,
						onPress: () => setSheet('archive'),
					},
					{
						label: '使用量',
						icon: ChartColumn,
						hint: kind === 'connected' ? 'アカウントの使用量と PC の状態' : 'PC がオンラインのときに見られます',
						disabled: kind !== 'connected',
						onPress: () => router.push(routes.settings('usage')),
					},
				]}
				onClose={() => setSheet(current => (current === 'more' ? undefined : current))}
			/>
			<ArchiveDrawer
				visible={sheet === 'archive'}
				rows={archived.map(terminal => {
					const owner = spaceOf(terminal);
					return { terminalKey: terminal.terminalKey, title: terminal.title, agentStatus: terminal.agentStatus, spaceName: owner?.name, branch: owner?.branch };
				})}
				onRestore={key => setArchived(key, false)}
				onOpen={openTerminal}
				onClose={() => setSheet(undefined)}
			/>
			<LaunchDrawer visible={sheet === 'launch'} {...(launchPreset !== undefined ? { preset: launchPreset } : {})} onClose={() => setSheet(undefined)} />
			<RowActions pcId={pcId} target={menuTarget} onClose={() => setMenuKey(undefined)} />
		</Screen>
	);
});

const styles = StyleSheet.create({
	body: {
		flex: 1,
	},
});
