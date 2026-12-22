/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import './media/paradisWorkspaceSwitch.css';
import './media/paradisSpaceSections.css';
import * as DOM from '../../../../base/browser/dom.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IListVirtualDelegate, ListDragOverEffectPosition, ListDragOverEffectType } from '../../../../base/browser/ui/list/list.js';
import { ElementsDragAndDropData, ListViewTargetSector } from '../../../../base/browser/ui/list/listView.js';
import { IDragAndDropData } from '../../../../base/browser/dnd.js';
import { ITreeDragAndDrop, ITreeDragOverReaction, ITreeElementRenderDetails, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { Action, IAction, Separator, SubmenuAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { FuzzyScore } from '../../../../base/common/filters.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { createMarkdownLink, escapeMarkdownSyntaxTokens, MarkdownString } from '../../../../base/common/htmlContent.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { isEqual, joinPath } from '../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { hasNativeContextMenu } from '../../../../platform/window/common/window.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../../workbench/browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../../workbench/common/views.js';
import { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusStore, IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, PARADIS_CLEAR_AGENT_WAIT_COMMAND_ID, PARADIS_GET_DIFF_STATS_COMMAND_ID, PARADIS_WORKSPACE_COLORS, paradisSortAgentStatuses, paradisWorkspaceColorHex, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';
import { IParadisSpaceNotesService, IParadisSpaceNoteSummary } from '../common/paradisSpaceNotes.js';
import { IParadisSpaceSectionsService } from '../common/paradisSpaceSections.js';
import { IParadisWorkspaceSectionsService } from '../common/paradisWorkspaceSections.js';
import { ICreatingSpaceElement, isCreating, isPinnedKeep, isRepository, isSectionEmpty, isSectionHeader, ISectionEmptyElement, ISectionHeaderElement, isSpaceSectionEmpty, isSpaceSectionHeader, ISpaceSectionEmptyElement, ISpaceSectionHeaderElement, isWorktree, PARADIS_SECTION_TREE_INDENT, ParadisDraggedElement, paradisKeepBelongsTo, paradisPinnedKeepAriaLevel, paradisBuildWorkspaceTree, paradisCollectTreeWorktrees, ParadisWorkspaceDrop, paradisWorkspaceDropDecision, paradisWorkspaceTreeElementId, SECTION_DRAFT_KEY, SPACE_SECTION_DRAFT_KEY, worktreeStateKeyFor, WorkspaceTreeElement } from './paradisWorkspaceSectionTree.js';
import { ParadisCountBadge } from '../../../browser/paradisBadges.js';
import { ParadisCollapsedRepositoryStateController } from './paradisCollapsedRepositoryStateController.js';
import { ParadisWorkspacesNav } from './paradisWorkspacesNav.js';
import { IParadisWorkspacesBand, paradisWorkspacesBands } from './paradisWorkspacesBands.js';
import { ParadisSpaceNotesPanel } from './paradisSpaceNotesPanel.js';
import { ParadisPrStatusRefresher } from './paradisPrStatusRefresher.js';
import { paradisGithubTargetsFingerprint, ParadisWorkspacesPollingController } from './paradisWorkspacesPollingLifecycle.js';
import { IParadisDiffStatsTarget, ParadisWorkspacesDiffStatsTracker } from './paradisWorkspacesDiffStatsTracker.js';
import { IParadisWorkspacesWindowActivity } from './paradisWorkspacesWindowActivity.js';
import { IParadisDiffStat, IParadisPrStatus, IParadisWorktreeCreateProgressStore, ParadisPrState } from '../common/paradisWorktreeCreate.js';
import { IParadisIssueStatus, IParadisIssueStatusesResult, paradisSelectIssueLookupBatch, ParadisIssueState } from '../../../common/paradisIssueDetection.js';
import { IParadisAgentInsightsService, IParadisAgentScopePane } from '../../agentInsights/common/paradisAgentInsights.js';
import { paradisScopeSubagentsHoverMarkdown } from '../../agentInsights/browser/paradisAgentInsightsPresentation.js';
import { IParadisPromptCacheChip, ParadisPromptCacheChips } from '../../agentInsights/browser/paradisPromptCacheChips.js';
import { ParadisSpaceDetailsDialog } from './paradisSpaceDetailsDialog.js';
import { IParadisWorktreeMetaEntry, IParadisWorktreeMetaPresence, PARADIS_DEFAULT_WORKTREE_ROW_META, PARADIS_REPOSITORY_ROW_HEIGHT, PARADIS_WORKTREE_ROW_HEIGHT, PARADIS_WORKTREE_ROW_META_SETTING_ID, ParadisWorktreeMetaId, paradisCanMoveWorktreeMeta, paradisMoveWorktreeMeta, paradisNormalizeWorktreeRowMeta, paradisSetWorktreeMetaAlign, paradisSetWorktreeMetaVisible, paradisWorktreeMetaLabel, paradisWorktreeMetaOrder, paradisWorktreeMetaShown, paradisWorktreeRowHasMeta, paradisWorktreeRowHeight } from '../common/paradisWorktreeRowMeta.js';
import { IParadisWorktreeOrigin, paradisIssueUrlsWithoutOrigin, paradisWorktreeOriginToShow } from '../common/paradisWorktreeOrigin.js';

/** browser 層は electron-browser 層のコマンドIDを直接 import できないため、既存の
 * createWorktree/removeWorktree コマンドと同様に ID 文字列を直書きする (web ビルドでは
 * 未登録 = executeCommand が undefined を返すだけで安全に無効化される)。 */
const GET_PR_STATUSES_COMMAND_ID = 'paradis.workspaceSwitch.getPrStatuses';
const GET_ISSUE_STATUSES_COMMAND_ID = 'paradis.workspaceSwitch.getIssueStatuses';
/**
 * 1回のポーリングで解決を試みる Issue の上限 — **全 worktree 合計**であって worktree ごとではない。
 * paradisWorktreeGitChannel.ts の PARADIS_ISSUE_STATUS_LOOKUPS_PER_CALL と値を揃えること。
 *
 * worktree ごとにこの件数を割り当てると、サーバー側 (ParadisGetIssueStatusesAction) が
 * ホスト単位で複数 worktree ぶんの URL を1回の gh 呼び出しへ集約してから同じ上限で丸めるため、
 * 分母が「worktreeごと」と「ホスト全体」でズレる。3スペースが4件ずつ (合計12件) のような
 * ごく普通の構成でも、先行 worktree が予算を食い切って後続 worktree の URL が一度もサーバーへ
 * 送られない状態が固定化し、hasUnresolvedIssueUrls() が恒久的に真を返し続けて即時ポーリングが
 * 無限に再発火する不具合が実際にあった。paradisSelectIssueLookupBatch で全 target 横断の
 * 合計としてこの上限を適用すること。
 */
const ISSUE_STATUS_LOOKUPS_PER_CALL = 8;

export const PARADIS_WORKSPACES_VIEW_ID = 'workbench.view.paradisWorkspaces.repositories';

/** listService がツリーの indent を決めるのと同じ設定キー (と、未設定時の既定値)。 */
const TREE_INDENT_CONFIGURATION_KEY = 'workbench.tree.indent';
const DEFAULT_TREE_INDENT = 8;

/** 見出しの高さ（paradisTokens.css の --paradis-height-lg）と、空のセクションの案内の行（--paradis-height-md）。 */
const PARADIS_SECTION_HEADER_HEIGHT = 32;
const PARADIS_SECTION_EMPTY_HEIGHT = 28;
/** スペースのセクションの見出し（Q683 案 A の仕切りの見出し）。空の案内の行は PARADIS_SECTION_EMPTY_HEIGHT と同じ */
const PARADIS_SPACE_SECTION_HEADER_HEIGHT = 26;

// allow-any-unicode-next-line
const STR_UNCATEGORIZED = localize('paradis.workspaceSections.uncategorized', "未分類");

function sectionHeaderLabel(element: ISectionHeaderElement): string {
	return element.section?.name ?? (element.key === SECTION_DRAFT_KEY ? '' : STR_UNCATEGORIZED);
}

// allow-any-unicode-next-line
const STR_CREATING_UNNAMED = localize('paradis.workspaceSwitch.creatingUnnamed', "(名前を生成中…)");

function creatingElementLabel(element: ICreatingSpaceElement): string {
	return element.creatingJob.name ?? STR_CREATING_UNNAMED;
}

/** パレットIDの表示名 (Superset の12色) */
function colorLabel(colorId: string): string {
	switch (colorId) {
		case 'red': return localize('paradis.color.red', "Red");
		case 'orange': return localize('paradis.color.orange', "Orange");
		case 'yellow': return localize('paradis.color.yellow', "Yellow");
		case 'lime': return localize('paradis.color.lime', "Lime");
		case 'green': return localize('paradis.color.green', "Green");
		case 'teal': return localize('paradis.color.teal', "Teal");
		case 'cyan': return localize('paradis.color.cyan', "Cyan");
		case 'blue': return localize('paradis.color.blue', "Blue");
		case 'indigo': return localize('paradis.color.indigo', "Indigo");
		case 'purple': return localize('paradis.color.purple', "Purple");
		case 'pink': return localize('paradis.color.pink', "Pink");
		case 'slate': return localize('paradis.color.slate', "Slate");
		default: return colorId;
	}
}

/** リポジトリ本体 (main checkout) を表す合成 worktree 行の表示名。 */
const STR_MAIN_CHECKOUT_NAME = localize('paradis.workspaceSwitch.mainCheckoutName', "local");

/** OSごとの「Finder/Explorerで表示」ラベル (upstream の revealFileInOS と同じ出し分け) */
function revealLabel(): string {
	return isWindows
		// allow-any-unicode-next-line
		? localize('paradis.workspaceSwitch.revealWindows', "エクスプローラーで表示する")
		: isMacintosh
			// allow-any-unicode-next-line
			? localize('paradis.workspaceSwitch.revealMac', "Finder で表示する")
			// allow-any-unicode-next-line
			: localize('paradis.workspaceSwitch.revealLinux', "含まれているフォルダーを開く");
}

/** ドット列に並べる上限。これを超えた分は「+n」に畳む (狭いサイドバーで溢れさせない) */
const MAX_STATUS_DOTS = 5;

/**
 * エージェント実行状態に応じたアイコンを適用する (Superset の WorkspaceIcon 相当)。
 * working = 橙のゆっくり明滅 / permission = 赤の脈動ドット / review = 緑ドット / なし = 通常アイコン
 *
 * working を回転 (codicon-modifier-spin) ではなくゆっくりした明滅にしているのは、
 * 複数スペースが同時に動く使い方では回転が常時視界に入り続けて疲れるため。
 * 速い脈動は「人間の対応待ち」だけに残し、動作中とは速度で区別する。
 */
function applyStatusIcon(iconElement: HTMLElement, status: ParadisAgentStatus | undefined, fallback: ThemeIcon): void {
	const icon = status === undefined ? fallback : Codicon.circleFilled;
	iconElement.className = `codicon ${ThemeIcon.asClassName(icon).replace('codicon ', '')}`;
	if (status !== undefined) {
		iconElement.classList.add(statusColorClass(status));
	}
}

/**
 * 状態 → ドット/アイコンに付ける色クラス。
 * 質問(AskUserQuestion)も許可要求と同じ「人間の対応が必要」= 赤の脈動表示にする。
 * default を置かず網羅させることで、状態の種類が増えたときにコンパイラが漏れを教える。
 */
function statusColorClass(status: ParadisAgentStatus): string {
	switch (status) {
		case 'working': return 'paradis-status-working';
		case 'review': return 'paradis-status-review';
		case 'permission':
		case 'question': return 'paradis-status-permission';
	}
}

/** 位相合わせの対象にする keyframes 名 (paradisWorkspaceSwitch.css と対応)。 */
const PARADIS_STATUS_BLINK_ANIMATIONS = new Set(['paradis-status-breathe', 'paradis-status-pulse']);

/** animationName → 周期(ms)。CSS の duration を唯一の情報源にするための読み取りキャッシュ。 */
const paradisStatusBlinkPeriods = new Map<string, number>();

/**
 * 明滅の位相を、いつ生えた要素でも揃える。
 *
 * CSS アニメーションは「そのアニメーションが開始した瞬間」を起点に走るため、素直に書くと
 * ドットが生えた時刻・状態が変わった時刻・行がスクロールで DOM を出入りした時刻の差が
 * そのまま位相差になり、同じ「動作中」でも濃い橙と薄い黄に割れて見える。開始時点の位相ぶんを
 * 負の delay として与えると、どの時刻に始まった要素も共有の時計上の同じ位相から走り出す。
 *
 * **`animationstart` で呼ぶこと。** 開始時刻は後から動く: 要素が DOM から外れる (リストの行の
 * 使い回し)、`display: none` になる (ドット列やサマリの `.hidden`、ビュー自体の非表示) と
 * アニメーションは cancel され、復帰時に「その時刻」から新規に開始する。このとき状態クラスは
 * 変わらないので、クラス変更を起点にすると貼り直せず、古い delay が残って位相がずれる。
 * 開始のたびに必ず1回発火するこのイベントなら、その全経路を取りこぼさない。
 *
 * delay は常に負なので現在時刻が待機フェーズへ戻ることはなく、貼り直しで再発火もしない。
 */
function syncStatusBlinkPhase(element: HTMLElement, animationName: string): void {
	if (!PARADIS_STATUS_BLINK_ANIMATIONS.has(animationName)) {
		return;
	}
	let periodMs = paradisStatusBlinkPeriods.get(animationName);
	if (periodMs === undefined) {
		// 周期は CSS 側だけが決める (ここで定数を持つと duration との二重管理になる)。
		const seconds = parseFloat(DOM.getWindow(element).getComputedStyle(element).animationDuration);
		if (!isFinite(seconds) || seconds <= 0) {
			return;
		}
		periodMs = Math.round(seconds * 1000);
		paradisStatusBlinkPeriods.set(animationName, periodMs);
	}
	// アニメーションの時計は document ごと (補助ウィンドウは別の time origin を持つ) なので、
	// その document のタイムラインで測る。
	const timelineTime = element.ownerDocument.timeline.currentTime;
	if (typeof timelineTime !== 'number') {
		return;
	}
	element.style.animationDelay = `${-Math.round(timelineTime % periodMs)}ms`;
}

/** ドット1個を、既にある要素を使い回して更新する (無ければ作る)。`failed` は失敗で終わった確認待ち（エラーの色）。 */
function updateStatusDot(container: HTMLElement, index: number, status: ParadisAgentStatus, failed: boolean): void {
	const existing = container.children.item(index);
	const dot = DOM.isHTMLElement(existing) ? existing : DOM.append(container, DOM.$('.paradis-agent-dot'));
	dot.className = `paradis-agent-dot ${failed ? PARADIS_STATUS_ERROR_CLASS : statusColorClass(status)}`;
}

/**
 * 失敗で終わった確認待ち（API のエラーなどで止まった）の点の色クラス。赤は許可待ち・質問、黄は作業中に使っているので、
 * チャット表示のエラーの枠と同じ橙（charts.orange）。明滅させない。
 */
const PARADIS_STATUS_ERROR_CLASS = 'paradis-status-error';

/**
 * スコープ内の各エージェントの状態を、1体につき1つのドットとして描く。
 * 集約アイコン (行の左) だけでは「1体終わっても他が動いている限り完了が見えない」ため、
 * 内訳をここで出す。並びは優先度の降順で、上限を超えた分は「+n」に畳む。
 *
 * 要素は作り直さず使い回す: clearNode してから作り直すと、再描画のたびに
 * 明滅アニメーションが先頭へ巻き戻り、無関係なスペースの状態が変わるだけで
 * 一覧全体のドットが明るさを飛ばしてしまう (落ち着いた明滅という狙いと逆になる)。
 */
function renderStatusDots(container: HTMLElement, statuses: readonly ParadisAgentStatus[], failedCount = 0): void {
	container.classList.toggle('hidden', statuses.length === 0);
	const shown = Math.min(statuses.length, MAX_STATUS_DOTS);
	// 確認待ち（review）のうち先頭の failedCount 個を、失敗で終わったものとしてエラーの色にする
	const firstReview = statuses.indexOf('review');
	for (let index = 0; index < shown; index++) {
		updateStatusDot(container, index, statuses[index], firstReview >= 0 && index >= firstReview && index < firstReview + failedCount && statuses[index] === 'review');
	}
	// 余った分 (ドット / 「+n」ラベル) だけを取り除く
	while (container.childElementCount > shown) {
		container.lastElementChild?.remove();
	}
	if (statuses.length > shown) {
		DOM.append(container, DOM.$('span.paradis-agent-dot-more')).textContent = `+${statuses.length - shown}`;
	}
}

/** 状態ごとの件数 (優先度の高い順)。0件の種別は含めない。 */
function statusCounts(statuses: readonly ParadisAgentStatus[]): [ParadisAgentStatus, number][] {
	const counts = new Map<ParadisAgentStatus, number>();
	for (const status of paradisSortAgentStatuses(statuses)) {
		counts.set(status, (counts.get(status) ?? 0) + 1);
	}
	return [...counts];
}

/** ドット列・見出し要約のホバー説明 (「動作中 2 / 完了 1」)。`failedCount` は完了のうち失敗で終わった数（「エラー n」に分ける）。 */
function agentStatusSummaryTooltip(statuses: readonly ParadisAgentStatus[], failedCount = 0): string {
	const parts = statusCounts(statuses).flatMap(([status, count]) => {
		const failed = status === 'review' ? Math.min(failedCount, count) : 0;
		return [
			// allow-any-unicode-next-line
			...(failed > 0 ? [localize('paradis.agentStatus.countEntry', "{0} {1}", localize('paradis.agentStatus.error', "エラー"), failed)] : []),
			...(count - failed > 0 ? [localize('paradis.agentStatus.countEntry', "{0} {1}", statusLabel(status), count - failed)] : []),
		];
	});
	return parts.join(localize('paradis.agentStatus.separator', " / "));
}

function statusLabel(status: ParadisAgentStatus): string {
	switch (status) {
		// allow-any-unicode-next-line
		case 'working': return localize('paradis.agentStatus.working', "動作中");
		// allow-any-unicode-next-line
		case 'review': return localize('paradis.agentStatus.review', "完了");
		// allow-any-unicode-next-line
		case 'question': return localize('paradis.agentStatus.question', "質問中");
		// allow-any-unicode-next-line
		case 'permission': return localize('paradis.agentStatus.permission', "許可待ち");
	}
}

interface IRepositoryTemplateData {
	readonly row: HTMLElement;
	readonly name: HTMLElement;
	/** SSH で繋いだ先のスペースであることを示すアイコン。手元のスペースでは隠す。 */
	readonly remote: HTMLElement;
	readonly remoteHover: IManagedHover;
	readonly count: HTMLElement;
	/**
	 * 折りたたみ中に配下のエージェント状態を件数で示すバッジ。折りたたむと子行ごと
	 * 状態が見えなくなるため、見出し行だけで中の様子が分かるようにする。
	 */
	readonly summary: HTMLElement;
	readonly summaryHover: IManagedHover;
	readonly actionBar: ActionBar;
	readonly templateDisposables: DisposableStore;
}

/**
 * 状態ごとの件数を「● 1 ● 3」の形で描く (優先度の高い順、0件の種別は出さない)。
 * renderStatusDots と同じ理由で、要素は作り直さず使い回す。
 */
function renderStatusCounts(container: HTMLElement, statuses: readonly ParadisAgentStatus[], failedCount = 0): void {
	container.classList.toggle('hidden', statuses.length === 0);
	// 完了（review）のうち失敗で終わった分は、エラーの色の組に分ける（ドット列と同じく完了の手前に並べる）
	const counts = statusCounts(statuses).flatMap(([status, count]): [string, number][] => {
		const failed = status === 'review' ? Math.min(failedCount, count) : 0;
		return [
			...(failed > 0 ? [[PARADIS_STATUS_ERROR_CLASS, failed] as [string, number]] : []),
			...(count - failed > 0 ? [[statusColorClass(status), count - failed] as [string, number]] : []),
		];
	});
	counts.forEach(([colorClass, count], index) => {
		const existing = container.children.item(index);
		const group = DOM.isHTMLElement(existing) ? existing : DOM.append(container, DOM.$('.paradis-workspace-summary-group'));
		if (group.childElementCount === 0) {
			DOM.append(group, DOM.$('.paradis-agent-dot'));
			DOM.append(group, DOM.$('span.paradis-workspace-summary-count'));
		}
		group.children[0].className = `paradis-agent-dot ${colorClass}`;
		group.children[1].textContent = String(count);
	});
	while (container.childElementCount > counts.length) {
		container.lastElementChild?.remove();
	}
}

interface IWorktreeTemplateData {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly branch: HTMLElement;
	/**
	 * 案E のメタ専用段。PR・Issue・差分・メモをユーザー設定の順序で並べ、left 寄せの
	 * ものを spacer の前、right 寄せのものを spacer の後ろへ置く。表示対象の情報を
	 * 1つも持たない行ではこの段ごと隠れ、行は従来どおりの2段 (44px) に戻る。
	 */
	readonly meta: HTMLElement;
	readonly metaSpacer: HTMLElement;
	/** メタ段に並べる要素の実体。並べ替えは要素を作り直さず、この対応表から順に append し直す */
	readonly metaElements: ReadonlyMap<ParadisWorktreeMetaId, HTMLElement>;
	/**
	 * エージェント1体につき1つのドット。1段目 (名前の右) に置き、幅を食う情報とは
	 * 場所を奪い合わせない。要素を作り直すと明滅アニメが巻き戻るため使い回す。
	 */
	readonly dots: HTMLElement;
	readonly dotsHover: IManagedHover;
	readonly pr: HTMLElement;
	readonly prIcon: HTMLElement;
	readonly prNumber: HTMLElement;
	readonly prHover: IManagedHover;
	/** クリックリスナーが renderElement 後の最新 PR URL を参照するためのホルダー */
	readonly prContext: { url?: string };
	/**
	 * そのスペースのペインでエージェントが対話から検出した GitHub Issue のマーク。ペインが
	 * 生きている限り（一時的にアイドルでも）出る。PR と違い個々の番号は出さず、アイコン＋
	 * 検出件数のみ（.paradis-worktree-note と同じ語彙）。ホバーまたはクリックで一覧を出す。
	 */
	readonly issue: HTMLElement;
	readonly issueCount: HTMLElement;
	readonly issueHover: IManagedHover;
	/** スペースを作った元の Issue（PR）のチップ（q.html Q691）。押すと PR のチップと同じく開く */
	readonly origin: HTMLElement;
	readonly originIcon: HTMLElement;
	readonly originNumber: HTMLElement;
	readonly originHover: IManagedHover;
	readonly originContext: { url?: string };
	/** メモの未完了件数バッジ (paradisSpaceNotesPanel と同じ内容の要約表示) */
	readonly note: HTMLElement;
	readonly noteCount: HTMLElement;
	readonly noteHover: IManagedHover;
	readonly diff: HTMLElement;
	readonly diffAdded: HTMLElement;
	readonly diffRemoved: HTMLElement;
	/** プロンプトキャッシュの残り時間 (炎アイコン + 4:12)。数字は時計の合図で書き換わる */
	readonly promptCache: IParadisPromptCacheChip;
	/** ピン留めの留め外しボタン。未ピンは行のホバー時のみ、ピン済みは常に見える (CSS) */
	readonly pin: HTMLElement;
	readonly pinIcon: HTMLElement;
	readonly pinHover: IManagedHover;
	/** クリックリスナーが renderElement 後の最新の行を参照するためのホルダー */
	readonly pinContext: { worktree?: IParadisWorktree };
	/** 行の「…」。押すと右クリックと同じメニューを出す（ホバーとフォーカスのときだけ見える）。 */
	readonly more: HTMLElement;
	readonly templateDisposables: DisposableStore;
}

/** PR 状態 → チップ表示に使う codicon。GitHub 本家のアイコンに合わせる。 */
function prStateIcon(state: ParadisPrState): ThemeIcon {
	switch (state) {
		case 'merged': return Codicon.gitMerge;
		case 'closed': return Codicon.gitPullRequestClosed;
		case 'draft': return Codicon.gitPullRequestDraft;
		default: return Codicon.gitPullRequest;
	}
}

function issueStateLabel(state: ParadisIssueState): string {
	switch (state) {
		case 'closed': return localize('paradis.issue.closed', "Closed");
		default: return localize('paradis.issue.open', "Open");
	}
}

/**
 * Issueマーク用の低遅延ホバーdelegate。既存の共有 'mouse' delegate (getDefaultHoverDelegate)
 * の showHover をそのまま使い、delay だけ固定の短い値へ差し替える。呼び出しごとに new する
 * だけで dispose 不要 (中身は使い回しの共有インスタンスへの薄いラッパーのため)。
 */
function lowDelayHoverDelegate(): IHoverDelegate {
	const base = getDefaultHoverDelegate('mouse');
	return {
		showHover: (options, focus) => base.showHover(options, focus),
		placement: base.placement,
		delay: 200,
	};
}

/**
 * Issueマークのホバー内容。番号をクリック可能なリンクにする (createMarkdownLink)。まだ
 * gh 解決が終わっていない URL はタイトル抜きで番号だけの行になる。ネイティブホバー
 * (title属性、markdown非対応) 用に同じ内容のプレーンテキスト版も一緒に組み立てる。
 */
function issueHoverContent(issueUrls: readonly string[], getIssueStatus: (url: string) => IParadisIssueStatus | undefined): { markdown: MarkdownString; markdownNotSupportedFallback: string } {
	// allow-any-unicode-next-line
	const header = localize('paradis.issue.hoverHeader', "検出されたIssue · {0}件", issueUrls.length);
	const markdownLines = [`**${escapeMarkdownSyntaxTokens(header)}**`, ''];
	const plainLines = [header];
	for (const url of issueUrls) {
		const status = getIssueStatus(url);
		if (status === undefined) {
			markdownLines.push(`- ${createMarkdownLink('#…', url)}`);
			plainLines.push('#…');
			continue;
		}
		const label = `${issueStateLabel(status.state)} — ${status.title}`;
		markdownLines.push(`- ${createMarkdownLink(`#${status.number}`, url)} ${escapeMarkdownSyntaxTokens(label)}`);
		plainLines.push(`#${status.number} ${label}`);
	}
	return {
		markdown: new MarkdownString(markdownLines.join('\n'), { supportThemeIcons: false, isTrusted: false }),
		markdownNotSupportedFallback: plainLines.join('\n'),
	};
}

function prStateLabel(state: ParadisPrState): string {
	switch (state) {
		case 'merged': return localize('paradis.pr.merged', "Merged");
		case 'closed': return localize('paradis.pr.closed', "Closed");
		case 'draft': return localize('paradis.pr.draft', "Draft");
		default: return localize('paradis.pr.open', "Open");
	}
}

/** メタを1つも持たない行の presence (毎回オブジェクトを作らないよう共有する)。 */
const PARADIS_NO_WORKTREE_META: IParadisWorktreeMetaPresence = Object.freeze({ pr: false, origin: false, issues: false, diff: false, notes: false, promptCache: false });

class WorkspaceTreeDelegate implements IListVirtualDelegate<WorkspaceTreeElement> {

	/**
	 * 案E (メタ専用段): worktree 行は「名前 + ドット列」「ブランチ名」の2段が基本で、
	 * 表示対象のメタ情報 (PR / Issue / 差分 / メモ) を1つでも持つ行だけ3段目が生えて高くなる。
	 * ListView は行の高さをここでしか決められないため、可変高の入口はこの1箇所に集約する。
	 */
	constructor(private readonly getWorktreeHeight: (worktree: IParadisWorktree) => number) { }

	getHeight(element: WorkspaceTreeElement): number {
		if (isSectionHeader(element)) {
			return PARADIS_SECTION_HEADER_HEIGHT;
		}
		if (isSectionEmpty(element) || isSpaceSectionEmpty(element)) {
			return PARADIS_SECTION_EMPTY_HEIGHT;
		}
		if (isSpaceSectionHeader(element)) {
			return PARADIS_SPACE_SECTION_HEADER_HEIGHT;
		}
		// リポジトリ行は純粋なグルーピング見出し (main checkout も worktree 行として
		// 子要素に含まれる)。worktree 行・作成中行は名前の下に2段目を重ねる表示のため高くする
		if (isWorktree(element)) {
			return this.getWorktreeHeight(element);
		}
		// リポジトリの見出しは 30px（paracode-179 の段組み）
		return isCreating(element) ? PARADIS_WORKTREE_ROW_HEIGHT : PARADIS_REPOSITORY_ROW_HEIGHT;
	}

	getTemplateId(element: WorkspaceTreeElement): string {
		if (isSectionHeader(element)) {
			return SectionHeaderRenderer.TEMPLATE_ID;
		}
		if (isSectionEmpty(element)) {
			return SectionEmptyRenderer.TEMPLATE_ID;
		}
		if (isSpaceSectionHeader(element)) {
			return SpaceSectionHeaderRenderer.TEMPLATE_ID;
		}
		if (isSpaceSectionEmpty(element)) {
			return SpaceSectionEmptyRenderer.TEMPLATE_ID;
		}
		if (isCreating(element)) {
			return CreatingSpaceRenderer.TEMPLATE_ID;
		}
		return isWorktree(element) ? WorktreeRenderer.TEMPLATE_ID : RepositoryRenderer.TEMPLATE_ID;
	}
}

interface ICreatingSpaceTemplateData {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly stage: HTMLElement;
}

/**
 * バックグラウンド作成中のジョブを表す「作成中」行。worktree 行と同じ2段構成で、
 * 上段に（仮）表示名、下段に現在の工程を出す。クリック・コンテキストメニューは無効。
 */
class CreatingSpaceRenderer implements ITreeRenderer<ICreatingSpaceElement, FuzzyScore, ICreatingSpaceTemplateData> {

	static readonly TEMPLATE_ID = 'paradisCreatingSpace';
	readonly templateId = CreatingSpaceRenderer.TEMPLATE_ID;

	constructor(
		private readonly getRepositoryColorHex: (repositoryId: string) => string | undefined,
	) { }

	renderTemplate(container: HTMLElement): ICreatingSpaceTemplateData {
		const row = DOM.append(container, DOM.$('.paradis-worktree-row.paradis-creating-row'));
		const icon = DOM.append(row, DOM.$('.codicon'));
		const labels = DOM.append(row, DOM.$('.paradis-worktree-labels'));
		const name = DOM.append(labels, DOM.$('.paradis-worktree-name'));
		const stage = DOM.append(labels, DOM.$('.paradis-worktree-branch.paradis-creating-stage'));
		return { row, icon, name, stage };
	}

	renderElement(node: ITreeNode<ICreatingSpaceElement, FuzzyScore>, _index: number, templateData: ICreatingSpaceTemplateData): void {
		const element = node.element;
		applyStatusIcon(templateData.icon, 'working', Codicon.gitBranch);
		templateData.name.textContent = creatingElementLabel(element);
		templateData.stage.textContent = element.creatingJob.stageLabel;
		// リポジトリ見出し行と同じ色を継続させる (WorktreeRenderer.renderElement 参照)
		const colorHex = this.getRepositoryColorHex(element.creatingJob.repositoryId);
		templateData.row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', colorHex ?? 'transparent');
	}

	disposeTemplate(_templateData: ICreatingSpaceTemplateData): void { }
}

/**
 * リポジトリ行は「グループ見出し」専用 (Superset と異なり、main checkout もリスト内の1行として
 * WorktreeRenderer 側に混ぜ込むため)。クリックでの切り替えは行わず、展開/折りたたみと
 * 件数バッジ・ホバー時の「新規worktree作成」ボタンのみを持つ。
 */
class RepositoryRenderer implements ITreeRenderer<IParadisWorkspaceRepository, FuzzyScore, IRepositoryTemplateData> {

	static readonly TEMPLATE_ID = 'paradisRepository';
	readonly templateId = RepositoryRenderer.TEMPLATE_ID;

	constructor(
		private readonly onCreateWorktree: (repository: IParadisWorkspaceRepository) => void,
		/** 配下スペースのエージェント状態をまとめたもの (折りたたみ中の要約に使う) */
		private readonly getRepositoryBreakdown: (repository: IParadisWorkspaceRepository) => readonly ParadisAgentStatus[],
		private readonly hoverService: IHoverService,
		/** セクションの見出しの直下の行か（見出しの区切り線と二重にならないよう、上の線を引かない） */
		private readonly isFirstInSection: (repository: IParadisWorkspaceRepository) => boolean,
		/** 中のスペースの総数（local・作成中を含む。スペースのセクションの見出しは数えない） */
		private readonly getSpaceCount: (repository: IParadisWorkspaceRepository) => number,
		/** 配下スペースの確認待ちのうち、失敗で終わったものの数 (折りたたみ中の要約に使う) */
		private readonly getRepositoryFailedCount: (repository: IParadisWorkspaceRepository) => number = () => 0,
	) { }

	renderTemplate(container: HTMLElement): IRepositoryTemplateData {
		const templateDisposables = new DisposableStore();
		const row = DOM.append(container, DOM.$('.paradis-workspace-row'));
		const name = DOM.append(row, DOM.$('.paradis-workspace-name'));
		// 接続先のスペースだけに付く印。名前のすぐ後ろに置いて、どのマシンのものか一目で分かるようにする
		const remote = DOM.append(row, DOM.$('.paradis-workspace-remote.codicon.codicon-remote'));
		const remoteHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), remote, ''));
		const count = DOM.append(row, DOM.$('.paradis-workspace-count'));
		const summary = DOM.append(row, DOM.$('.paradis-workspace-summary'));
		const summaryHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), summary, ''));
		const actionsContainer = DOM.append(row, DOM.$('.paradis-workspace-actions'));
		const actionBar = new ActionBar(actionsContainer);
		return { row, name, remote, remoteHover, count, summary, summaryHover, actionBar, templateDisposables };
	}

	renderElement(node: ITreeNode<IParadisWorkspaceRepository, FuzzyScore>, _index: number, templateData: IRepositoryTemplateData): void {
		const repository = node.element;
		templateData.name.textContent = repository.name;
		templateData.count.textContent = String(this.getSpaceCount(repository));
		templateData.row.classList.toggle('paradis-section-first-repository', this.isFirstInSection(repository));

		// 接続先のスペースかどうか。手元のものには何も足さない（大半はこちらなので、
		// 印を付けるのは「いつもと違う方」だけにする）
		const remoteHost = repository.uri.scheme === Schemas.vscodeRemote ? repository.uri.authority.replace(/^ssh-remote\+/, '') : undefined;
		templateData.remote.classList.toggle('hidden', remoteHost === undefined);
		templateData.remoteHover.update(remoteHost === undefined
			? ''
			// allow-any-unicode-next-line
			: localize('paradis.workspaces.onRemoteHost', "{0} 上のスペース", remoteHost));

		// 展開中は各行がドット列を持っているので、要約は折りたたみ中だけ出す
		const breakdown = node.collapsed ? this.getRepositoryBreakdown(repository) : [];
		const failedCount = node.collapsed ? this.getRepositoryFailedCount(repository) : 0;
		renderStatusCounts(templateData.summary, breakdown, failedCount);
		const summaryTooltip = agentStatusSummaryTooltip(breakdown, failedCount);
		templateData.summaryHover.update(summaryTooltip);
		// ドットは色と明滅だけで状態を表すので、支援技術向けに同じ内容を文字でも持たせる
		templateData.summary.ariaLabel = summaryTooltip;

		// Superset と同じ固定パレットの色を行左端の色バーに反映する。
		// 色バーは chevron より左に置くため .monaco-tl-row の ::before で描画し、
		// 色はカスタムプロパティで渡す (media/paradisWorkspaceSwitch.css 参照)。
		// worktree 行 (WorktreeRenderer) 側にも同じ色を継続させ、リポジトリ内で
		// 色の帯が途切れないようにする (getRepositoryColorHex 経由)
		const colorHex = paradisWorkspaceColorHex(repository.color);
		templateData.row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', colorHex ?? 'transparent');

		templateData.actionBar.clear();
		templateData.actionBar.push(new Action(
			'paradis.workspaceSwitch.createWorktreeInline',
			localize('paradis.workspaceSwitch.createWorktreeContext', "新しいワークツリースペース..."),
			ThemeIcon.asClassName(Codicon.add),
			true,
			() => this.onCreateWorktree(repository)
		), { icon: true, label: false });
	}

	disposeTemplate(templateData: IRepositoryTemplateData): void {
		templateData.actionBar.dispose();
		templateData.templateDisposables.dispose();
	}
}

/**
 * 行の中のボタン（PR・ピン・「…」）のクリックを、行のクリック (切り替え・開閉) へ届く前に止め、クリックで run を呼ぶ。
 * テンプレートは使い回されるので、対象は押されたときに target で引く。対象が無い間は何もしない (行のクリックのまま)。
 */
function addRowButtonListeners<T>(store: DisposableStore, button: HTMLElement, target: () => T | undefined, run: (target: T) => void): void {
	for (const eventType of [DOM.EventType.MOUSE_DOWN, DOM.EventType.CLICK]) {
		store.add(DOM.addDisposableListener(button, eventType, event => {
			const current = target();
			if (!current) {
				return;
			}
			DOM.EventHelper.stop(event, true);
			if (eventType === DOM.EventType.CLICK) {
				run(current);
			}
		}));
	}
}

/** メニューの「上へ移動」「下へ移動」の組。 */
function moveActions(upId: string, downId: string, canMoveUp: boolean, canMoveDown: boolean, move: (direction: -1 | 1) => unknown): [IAction, IAction] {
	return [
		new Action(
			upId,
			// allow-any-unicode-next-line
			localize('paradis.workspaceSwitch.moveUp', "上へ移動"),
			'paradis-menu-icon codicon codicon-arrow-up',
			canMoveUp,
			() => move(-1)
		),
		new Action(
			downId,
			// allow-any-unicode-next-line
			localize('paradis.workspaceSwitch.moveDown', "下へ移動"),
			'paradis-menu-icon codicon codicon-arrow-down',
			canMoveDown,
			() => move(1)
		),
	];
}

/** 数え上げの 1 件: リポジトリの本体 (worktree は undefined) か、実体のある worktree。 */
interface ILiveSpace {
	readonly repository: IParadisWorkspaceRepository;
	readonly worktree: IParadisWorktree | undefined;
	readonly uri: URI;
	/** 本体は repository.id、worktree は worktreeStateKeyFor */
	readonly stateKey: string;
}

/** 見出しの行のその場の名前の欄（プロジェクトのセクションとスペースのセクションで同じ部品）。 */
interface ISectionRenameBox {
	/** 欄を出しているか */
	readonly active: boolean;
	/** 行を描くたびに呼ぶ。renamingKey があれば欄を出し、その鍵で初めて出すときだけ label を入れてフォーカスを移す */
	render(renamingKey: string | undefined, label: string): void;
}

interface ISectionRenameCallbacks {
	/** 名前の欄を閉じる。value が undefined なら取り消し。restoreFocus は Enter・Escape のとき（欄から外れたときは false） */
	endRename(value: string | undefined, restoreFocus: boolean): void;
	/** 名前の欄に入力のフォーカスが入った・外れた（入っている間は一覧を描き直さない） */
	setRenameFocused(focused: boolean): void;
}

/** その場の名前の欄を row に足す。文字の入力欄なので、枠は土台のフォーカスの決まり（paradisFocusRing.css）の灰の印で描く。 */
function appendSectionRenameBox(row: HTMLElement, store: DisposableStore, callbacks: ISectionRenameCallbacks): ISectionRenameBox {
	const box = DOM.append(row, DOM.$('.paradis-section-rename.paradis-focus-subtle-within.hidden'));
	const input = DOM.append(box, DOM.$<HTMLInputElement>('input'));
	input.type = 'text';
	input.spellcheck = false;
	// allow-any-unicode-next-line
	const inputLabel = localize('paradis.workspaceSections.nameInput', "セクションの名前");
	input.placeholder = inputLabel;
	input.setAttribute('aria-label', inputLabel);
	let activeKey: string | undefined;
	const finish = (value: string | undefined, restoreFocus: boolean) => {
		if (activeKey === undefined) {
			return;
		}
		// 先に外す。確定で一覧が描き直されると欄が外れて blur が来るが、そこで二度目を確定させない
		activeKey = undefined;
		callbacks.endRename(value, restoreFocus);
	};
	store.add(DOM.addDisposableListener(input, DOM.EventType.KEY_DOWN, (event: KeyboardEvent) => {
		// 矢印・Space・Enter をツリーの操作（移動・開閉・切り替え）に渡さない
		event.stopPropagation();
		// 日本語の変換を確定する Enter は名前の確定にしない
		if (event.isComposing || event.keyCode === 229) {
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			finish(input.value, true);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			finish(undefined, true);
		}
	}));
	store.add(DOM.addDisposableListener(input, DOM.EventType.FOCUS, () => callbacks.setRenameFocused(true)));
	store.add(DOM.addDisposableListener(input, DOM.EventType.BLUR, () => {
		callbacks.setRenameFocused(false);
		finish(input.value, false);
	}));
	// 欄の中のクリックを、行の選択・開閉・ドラッグに渡さない
	for (const eventType of [DOM.EventType.MOUSE_DOWN, DOM.EventType.CLICK, DOM.EventType.DBLCLICK]) {
		store.add(DOM.addDisposableListener(input, eventType, event => event.stopPropagation()));
	}
	return {
		get active() { return activeKey !== undefined; },
		render: (renamingKey, label) => {
			box.classList.toggle('hidden', renamingKey === undefined);
			if (renamingKey === undefined) {
				activeKey = undefined;
				return;
			}
			if (activeKey === renamingKey) {
				return;
			}
			activeKey = renamingKey;
			input.value = label;
			// 行が DOM に入ってから欄へフォーカスを移す
			DOM.getWindow(input).setTimeout(() => {
				if (activeKey === renamingKey) {
					input.focus();
					input.select();
				}
			}, 0);
		},
	};
}

interface ISectionHeaderTemplateData {
	readonly row: HTMLElement;
	readonly dot: HTMLElement;
	readonly name: HTMLElement;
	readonly rename: ISectionRenameBox;
	readonly count: HTMLElement;
	readonly attention: ParadisCountBadge;
	readonly attentionHover: IManagedHover;
	readonly more: HTMLElement;
	/** リスナーが今の行を引くための入れ物（テンプレートは使い回される） */
	readonly context: { element?: ISectionHeaderElement };
	readonly templateDisposables: DisposableStore;
}

/** 見出しの行が呼び返す口（ビューが実装する）。 */
interface ISectionHeaderDelegate extends ISectionRenameCallbacks {
	/** 中の要対応（許可待ち・質問）の数。閉じているときだけ見出しに出す */
	attentionCount(element: ISectionHeaderElement): number;
	isRenaming(element: ISectionHeaderElement): boolean;
	showMenu(element: ISectionHeaderElement, anchor: HTMLElement): void;
	/** 見出しのダブルクリックで名前を変える */
	startRename(element: ISectionHeaderElement): void;
}

/**
 * セクションの見出し（Q601 で作り、Q607 案 B で帯にした）: 開閉の矢印（ツリーの twistie）・色の点・名前・件数・閉じたときの要対応の数・「…」。
 * 左端の色の線はプロジェクトの色なので、見出しには引かない（Q601-3）。
 */
class SectionHeaderRenderer implements ITreeRenderer<ISectionHeaderElement, FuzzyScore, ISectionHeaderTemplateData> {

	static readonly TEMPLATE_ID = 'paradisSectionHeader';
	readonly templateId = SectionHeaderRenderer.TEMPLATE_ID;
	/** 見出しの行の器を面の色の帯にする（Q607 案 B。media/paradisWorkspaceSwitch.css） */
	readonly rowClassName = 'paradis-section-band';

	constructor(
		private readonly delegate: ISectionHeaderDelegate,
		private readonly hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): ISectionHeaderTemplateData {
		const templateDisposables = new DisposableStore();
		const context: { element?: ISectionHeaderElement } = {};
		const row = DOM.append(container, DOM.$('.paradis-section-row'));
		const dot = DOM.append(row, DOM.$('span.paradis-section-dot'));
		dot.setAttribute('aria-hidden', 'true');
		const name = DOM.append(row, DOM.$('span.paradis-section-name'));
		const rename = appendSectionRenameBox(row, templateDisposables, this.delegate);
		// ダブルクリックで名前を変える。開閉は 1 打目（open）と 2 打目（ツリーの既製のダブルクリック）で 2 回起きて元に戻る
		templateDisposables.add(DOM.addDisposableListener(row, DOM.EventType.DBLCLICK, () => {
			if (context.element?.section && !rename.active) {
				this.delegate.startRename(context.element);
			}
		}));
		const count = DOM.append(row, DOM.$('span.paradis-section-count'));
		const attention = new ParadisCountBadge(row, 'inline');
		attention.element.classList.add('paradis-section-attention');
		const attentionHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), attention.element, ''));
		// 「…」。リポジトリの行の「…」と同じく、ホバーとフォーカスのときだけ見える
		const more = DOM.append(row, DOM.$('.paradis-section-more'));
		more.setAttribute('role', 'button');
		more.tabIndex = -1;
		more.setAttribute('aria-haspopup', 'true');
		// allow-any-unicode-next-line
		const moreLabel = localize('paradis.workspaceSections.more', "セクションの操作");
		more.setAttribute('aria-label', moreLabel);
		DOM.append(more, DOM.$(ThemeIcon.asCSSSelector(Codicon.ellipsis)));
		templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), more, moreLabel));
		addRowButtonListeners(templateDisposables, more, () => context.element, element => this.delegate.showMenu(element, more));
		return { row, dot, name, rename, count, attention, attentionHover, more, context, templateDisposables };
	}

	renderElement(node: ITreeNode<ISectionHeaderElement, FuzzyScore>, _index: number, templateData: ISectionHeaderTemplateData): void {
		const element = node.element;
		templateData.context.element = element;
		// 左端の線はプロジェクトの色。見出しの行には引かない（行の器は使い回されるので毎回消す）
		templateData.row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', 'transparent');
		templateData.row.classList.toggle('paradis-section-first', element.first);
		// 帯が続くときの 1px の切れ目は、一覧の先頭の帯には入れない
		templateData.row.closest<HTMLElement>('.monaco-list-row')?.classList.toggle('paradis-section-band-first', element.first);
		templateData.row.classList.toggle('paradis-section-uncategorized', element.section === undefined);

		const colorHex = paradisWorkspaceColorHex(element.section?.color);
		templateData.dot.classList.toggle('hidden', colorHex === undefined);
		templateData.dot.style.backgroundColor = colorHex ?? '';

		const label = sectionHeaderLabel(element);
		templateData.name.textContent = label;
		templateData.count.textContent = String(element.repositories.length);

		const attention = node.collapsed ? this.delegate.attentionCount(element) : 0;
		templateData.attention.update(attention, 'attention');
		// allow-any-unicode-next-line
		templateData.attentionHover.update(attention > 0 ? localize('paradis.workspaceSections.attention', "要対応 {0} 件", attention) : '');

		// 名前の変更・削除ができるのは自分で作ったセクションだけ（未分類は開閉だけ）
		templateData.more.classList.toggle('hidden', element.section === undefined);

		const renaming = this.delegate.isRenaming(element);
		templateData.name.classList.toggle('hidden', renaming);
		templateData.count.classList.toggle('hidden', renaming);
		templateData.rename.render(renaming ? element.key : undefined, label);
	}

	disposeTemplate(templateData: ISectionHeaderTemplateData): void {
		templateData.templateDisposables.dispose();
	}
}

interface ISectionRowState {
	/** セクションの中の行（見出しの矢印の下から罫線を引く） */
	readonly member: boolean;
	/** セクションの中で最後に見えている行（罫線を少し手前で止める） */
	readonly last: boolean;
	/** スペースのセクションの中の行（ツリーが足す 1 段の字下げを戻す。Q683 案 A は字下げを足さない） */
	readonly spaceMember: boolean;
}

const SECTION_ROW_OUTSIDE: ISectionRowState = Object.freeze({ member: false, last: false, spaceMember: false });

interface ISectionMemberRowTemplateData<TTemplateData> {
	readonly container: HTMLElement;
	readonly inner: TTemplateData;
}

/**
 * 見出し以外の行のレンダラを包み、行の器（.monaco-list-row）にセクションの中の行の印を付ける（Q607 案 B の罫線）。
 * 行は仮想化で絶対配置なので、「最後の行」は隣のセレクタではなく updateTree の結果から知らせる。器は使い回されるので毎回付け外しする。
 */
class SectionMemberRowMarker<T extends WorkspaceTreeElement, TTemplateData> implements ITreeRenderer<T, FuzzyScore, ISectionMemberRowTemplateData<TTemplateData>> {

	readonly templateId: string;
	readonly rowClassName: string | undefined;

	constructor(
		private readonly inner: ITreeRenderer<T, FuzzyScore, TTemplateData>,
		private readonly rowState: (element: T) => ISectionRowState,
		/** いまツリーが使う 1 段の字下げ（スペースのセクションの中の行が戻す幅） */
		private readonly getTreeIndent: () => number,
	) {
		this.templateId = inner.templateId;
		this.rowClassName = inner.rowClassName;
	}

	renderTemplate(container: HTMLElement): ISectionMemberRowTemplateData<TTemplateData> {
		return { container, inner: this.inner.renderTemplate(container) };
	}

	renderElement(node: ITreeNode<T, FuzzyScore>, index: number, templateData: ISectionMemberRowTemplateData<TTemplateData>, details?: ITreeElementRenderDetails): void {
		this.inner.renderElement(node, index, templateData.inner, details);
		const state = this.rowState(node.element);
		const row = templateData.container.closest<HTMLElement>('.monaco-list-row');
		row?.classList.toggle('paradis-section-member', state.member);
		row?.classList.toggle('paradis-section-last', state.last);
		row?.classList.toggle('paradis-space-section-member', state.spaceMember);
		// スペースのセクションの中の行は、ツリーが足す 1 段の字下げを戻す（Q683 案 A）。本家は矢印の左の余白（padding-left）を
		// 行の中のスタイルで入れるので、同じ矢印の margin-left で打ち消す（本家はこの値に触らない）
		// 矢印は行の中身（.monaco-tl-contents）のすぐ前に並ぶ
		const twistie = templateData.container.previousElementSibling;
		if (DOM.isHTMLElement(twistie) && twistie.classList.contains('monaco-tl-twistie')) {
			twistie.style.marginLeft = state.spaceMember ? `-${this.getTreeIndent()}px` : '';
		}
	}

	disposeElement(node: ITreeNode<T, FuzzyScore>, index: number, templateData: ISectionMemberRowTemplateData<TTemplateData>, details?: ITreeElementRenderDetails): void {
		this.inner.disposeElement?.(node, index, templateData.inner, details);
	}

	disposeTemplate(templateData: ISectionMemberRowTemplateData<TTemplateData>): void {
		this.inner.disposeTemplate(templateData.inner);
	}
}

/** 空のセクションの「ここへプロジェクトをドラッグ」の行。 */
class SectionEmptyRenderer implements ITreeRenderer<ISectionEmptyElement, FuzzyScore, HTMLElement> {

	static readonly TEMPLATE_ID = 'paradisSectionEmpty';
	readonly templateId = SectionEmptyRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): HTMLElement {
		const row = DOM.append(container, DOM.$('.paradis-section-empty'));
		// allow-any-unicode-next-line
		row.textContent = localize('paradis.workspaceSections.emptyDrop', "ここへプロジェクトをドラッグ");
		return row;
	}

	renderElement(_node: ITreeNode<ISectionEmptyElement, FuzzyScore>, _index: number, row: HTMLElement): void {
		row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', 'transparent');
	}

	disposeTemplate(): void { }
}

interface ISpaceSectionHeaderTemplateData {
	readonly row: HTMLElement;
	readonly name: HTMLElement;
	readonly rename: ISectionRenameBox;
	readonly count: HTMLElement;
	readonly rule: HTMLElement;
	readonly summary: HTMLElement;
	readonly summaryHover: IManagedHover;
	readonly attention: ParadisCountBadge;
	readonly attentionHover: IManagedHover;
	readonly actions: HTMLElement;
	readonly addHover: IManagedHover;
	/** リスナーが今の行を引くための入れ物（テンプレートは使い回される） */
	readonly context: { element?: ISpaceSectionHeaderElement };
	readonly templateDisposables: DisposableStore;
}

/** スペースのセクションの見出しの行が呼び返す口（ビューが実装する）。 */
interface ISpaceSectionHeaderDelegate extends ISectionRenameCallbacks {
	/** 中のスペースのエージェントの状態。閉じているときだけ見出しに集計を出す */
	breakdown(element: ISpaceSectionHeaderElement): readonly ParadisAgentStatus[];
	/** 中のスペースの確認待ちのうち、失敗で終わったものの数。 */
	failedCount?(element: ISpaceSectionHeaderElement): number;
	isRenaming(element: ISpaceSectionHeaderElement): boolean;
	getRepositoryColorHex(repositoryId: string): string | undefined;
	showMenu(element: ISpaceSectionHeaderElement, anchor: HTMLElement): void;
	startRename(element: ISpaceSectionHeaderElement): void;
	/** 「+」: そのセクションを選んだ状態で「新しいスペース」を開く */
	createSpace(element: ISpaceSectionHeaderElement): void;
}

/** 状態の列のうち、人の対応が要るもの（許可待ち・質問）の数。 */
function attentionCountOf(statuses: readonly ParadisAgentStatus[]): number {
	return statuses.filter(status => status === 'permission' || status === 'question').length;
}

/** 見出しの右端の小さいボタン（「+」「…」）。行のクリック（開閉）へは届けない。 */
function appendSectionRowButton<T>(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, target: () => T | undefined, run: (target: T, button: HTMLElement) => void): HTMLElement {
	const button = DOM.append(parent, DOM.$('.paradis-space-section-button'));
	button.setAttribute('role', 'button');
	button.tabIndex = -1;
	DOM.append(button, DOM.$(ThemeIcon.asCSSSelector(icon)));
	addRowButtonListeners(store, button, target, element => run(element, button));
	return button;
}

/**
 * スペースのセクションの見出し（Q683 案 A の仕切りの見出し）: 開閉の矢印（ツリーの twistie）・名前・件数・右へ伸びる細い線、
 * 閉じたときだけ中の状態ごとの数と要対応の数、ポインタを重ねたときとフォーカスのときだけ「+」「…」。
 * 面は塗らず、字下げも足さない。左端の色の線はリポジトリの色を続ける。
 */
class SpaceSectionHeaderRenderer implements ITreeRenderer<ISpaceSectionHeaderElement, FuzzyScore, ISpaceSectionHeaderTemplateData> {

	static readonly TEMPLATE_ID = 'paradisSpaceSectionHeader';
	readonly templateId = SpaceSectionHeaderRenderer.TEMPLATE_ID;
	/** 矢印の大きさと色を見出し用にする印（media/paradisSpaceSections.css） */
	readonly rowClassName = 'paradis-space-section-head';

	constructor(
		private readonly delegate: ISpaceSectionHeaderDelegate,
		private readonly hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): ISpaceSectionHeaderTemplateData {
		const templateDisposables = new DisposableStore();
		const context: { element?: ISpaceSectionHeaderElement } = {};
		const row = DOM.append(container, DOM.$('.paradis-space-section-row'));
		const name = DOM.append(row, DOM.$('span.paradis-space-section-name'));
		const rename = appendSectionRenameBox(row, templateDisposables, this.delegate);
		// ダブルクリックで名前を変える（プロジェクトのセクションの見出しと同じ）
		templateDisposables.add(DOM.addDisposableListener(row, DOM.EventType.DBLCLICK, () => {
			if (context.element?.section && !rename.active) {
				this.delegate.startRename(context.element);
			}
		}));
		const count = DOM.append(row, DOM.$('span.paradis-space-section-count'));
		const rule = DOM.append(row, DOM.$('span.paradis-space-section-rule'));
		rule.setAttribute('aria-hidden', 'true');
		const summary = DOM.append(row, DOM.$('.paradis-workspace-summary.paradis-space-section-summary'));
		const summaryHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), summary, ''));
		const attention = new ParadisCountBadge(row, 'inline');
		attention.element.classList.add('paradis-space-section-attention');
		const attentionHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), attention.element, ''));
		const actions = DOM.append(row, DOM.$('.paradis-space-section-actions'));
		const add = appendSectionRowButton(actions, templateDisposables, Codicon.add, () => context.element?.section ? context.element : undefined, element => this.delegate.createSpace(element));
		const addHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), add, ''));
		const more = appendSectionRowButton(actions, templateDisposables, Codicon.ellipsis, () => context.element?.section ? context.element : undefined, (element, button) => this.delegate.showMenu(element, button));
		more.setAttribute('aria-haspopup', 'true');
		// allow-any-unicode-next-line
		const moreLabel = localize('paradis.spaceSections.more', "スペースのセクションの操作");
		more.setAttribute('aria-label', moreLabel);
		templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), more, moreLabel));
		return { row, name, rename, count, rule, summary, summaryHover, attention, attentionHover, actions, addHover, context, templateDisposables };
	}

	renderElement(node: ITreeNode<ISpaceSectionHeaderElement, FuzzyScore>, _index: number, templateData: ISpaceSectionHeaderTemplateData): void {
		const element = node.element;
		templateData.context.element = element;
		// 左端の線はリポジトリの色を続ける（行の器は使い回されるので毎回入れる）
		templateData.row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', this.delegate.getRepositoryColorHex(element.ownerRepositoryId) ?? 'transparent');

		const label = element.section?.name ?? '';
		templateData.name.textContent = label;
		templateData.count.textContent = String(element.spaces.length + element.creatingCount);

		const renaming = this.delegate.isRenaming(element);
		// 開いている間は各行がドット列を持っているので、集計は閉じているときだけ出す（名前の欄を出している間は欄に幅を譲る）
		const breakdown = node.collapsed && !renaming ? this.delegate.breakdown(element) : [];
		const failedCount = node.collapsed && !renaming ? this.delegate.failedCount?.(element) ?? 0 : 0;
		renderStatusCounts(templateData.summary, breakdown, failedCount);
		const summaryTooltip = agentStatusSummaryTooltip(breakdown, failedCount);
		templateData.summaryHover.update(summaryTooltip);
		templateData.summary.ariaLabel = summaryTooltip;
		const attention = attentionCountOf(breakdown);
		templateData.attention.update(attention, 'attention');
		// allow-any-unicode-next-line
		templateData.attentionHover.update(attention > 0 ? localize('paradis.workspaceSections.attention', "要対応 {0} 件", attention) : '');

		// allow-any-unicode-next-line
		const addLabel = localize('paradis.spaceSections.createSpace', "「{0}」に新しいスペース...", label);
		templateData.addHover.update(addLabel);
		templateData.actions.firstElementChild?.setAttribute('aria-label', addLabel);

		for (const part of [templateData.name, templateData.count, templateData.rule, templateData.actions]) {
			part.classList.toggle('hidden', renaming);
		}
		templateData.rename.render(renaming ? element.key : undefined, label);
	}

	disposeTemplate(templateData: ISpaceSectionHeaderTemplateData): void {
		templateData.templateDisposables.dispose();
	}
}

// allow-any-unicode-next-line
const STR_SPACE_SECTION_EMPTY = localize('paradis.spaceSections.emptyDrop', "ここへスペースをドラッグ、または + で作成");

/** 空のスペースのセクションの「ここへスペースをドラッグ」の行（ドロップ先）。 */
class SpaceSectionEmptyRenderer implements ITreeRenderer<ISpaceSectionEmptyElement, FuzzyScore, HTMLElement> {

	static readonly TEMPLATE_ID = 'paradisSpaceSectionEmpty';
	readonly templateId = SpaceSectionEmptyRenderer.TEMPLATE_ID;

	constructor(private readonly getRepositoryColorHex: (repositoryId: string) => string | undefined) { }

	renderTemplate(container: HTMLElement): HTMLElement {
		const row = DOM.append(container, DOM.$('.paradis-space-section-empty'));
		// 字は span に包む（flex の箱が字を直に持つと、幅が足りないときに省略記号が出ずに切れる）
		DOM.append(row, DOM.$('span')).textContent = STR_SPACE_SECTION_EMPTY;
		return row;
	}

	renderElement(node: ITreeNode<ISpaceSectionEmptyElement, FuzzyScore>, _index: number, row: HTMLElement): void {
		row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', this.getRepositoryColorHex(node.element.ownerRepositoryId) ?? 'transparent');
	}

	disposeTemplate(): void { }
}

/** worktree の行が呼び返す口（ビューが実装する）。 */
interface IWorktreeRowDelegate {
	isActive(worktree: IParadisWorktree): boolean;
	getBreakdown(stateKey: string): readonly ParadisAgentStatus[];
	/** スコープの確認待ちのうち、失敗で終わったものの数。 */
	getFailedCount(stateKey: string): number;
	getDiffStat(worktree: IParadisWorktree): IParadisDiffStat | undefined;
	getPrStatus(worktree: IParadisWorktree): IParadisPrStatus | undefined;
	/** そのスペースのペインでエージェントが対話から検出した Issue URL (未検出なら空配列)。 */
	getIssueUrls(worktree: IParadisWorktree): readonly string[];
	getIssueStatus(url: string): IParadisIssueStatus | undefined;
	/** 行に出す作成元（作成元が無い、または PR のチップが同じ PR を出しているなら undefined）。 */
	getOrigin(worktree: IParadisWorktree): IParadisWorktreeOrigin | undefined;
	getNoteSummary(worktree: IParadisWorktree): IParadisSpaceNoteSummary;
	getRepositoryColorHex(repositoryId: string): string | undefined;
	/** バックグラウンド作成が進行中なら、その工程ラベル (ブランチ名の代わりに出す) */
	getPendingStage(worktree: IParadisWorktree): string | undefined;
	isPinned(worktree: IParadisWorktree): boolean;
	togglePin(worktree: IParadisWorktree): void;
	/** ツリーのインデント1段ぶんの幅 (控え行を子行の位置に揃えるのに使う) */
	getTreeIndent(): number;
	openPrUrl(url: string): void;
	/** そのスペースへの切り替えが進行中か (チェックの代わりにスピナーを出す) */
	isSwitchTarget(worktree: IParadisWorktree): boolean;
	/** メタ段の表示/並び順/寄せの現在設定 (paradis.workspaceSwitch.rowMeta) */
	getMetaEntries(): readonly IParadisWorktreeMetaEntry[];
	/**
	 * その行が実際にどのメタ情報を持っているか。行の高さを決める WorkspaceTreeDelegate と
	 * **同じ Map** を読む。既定値を持たせない (片方だけ渡した実装が高さと中身を食い違わせ、
	 * 3段の中身が2段の高さに押し込まれる形で静かに壊れるため)。
	 */
	getMetaPresence(worktree: IParadisWorktree): IParadisWorktreeMetaPresence;
	/** ドットのホバーに足すサブエージェント一覧の材料 (スペースに確実に属するペインだけ) */
	getScopePanes(stateKey: string): readonly IParadisAgentScopePane[];
	/** 行の「…」を押したとき、右クリックと同じメニューをその下に出す */
	showWorktreeMenu(worktree: IParadisWorktree, anchor: HTMLElement): void;
}

class WorktreeRenderer implements ITreeRenderer<IParadisWorktree, FuzzyScore, IWorktreeTemplateData> {

	static readonly TEMPLATE_ID = 'paradisWorktree';
	readonly templateId = WorktreeRenderer.TEMPLATE_ID;

	constructor(
		private readonly delegate: IWorktreeRowDelegate,
		private readonly hoverService: IHoverService,
		/** メタ段の「プロンプトキャッシュの残り時間」の枠を作る係 (agentInsights) */
		private readonly promptCacheChips: ParadisPromptCacheChips,
	) { }

	/**
	 * メタ段の子要素を設定どおりの並びへ揃える。要素は作り直さず append で移動するだけ
	 * (使い回しの原則)。順序が既に一致していれば DOM には触らない。
	 */
	private applyMetaOrder(templateData: IWorktreeTemplateData, entries: readonly IParadisWorktreeMetaEntry[]): void {
		const { left, right } = paradisWorktreeMetaOrder(entries);
		const desired: HTMLElement[] = [
			...left.map(id => templateData.metaElements.get(id)!),
			templateData.metaSpacer,
			...right.map(id => templateData.metaElements.get(id)!),
		];
		const current = templateData.meta.children;
		if (desired.length === current.length && desired.every((element, index) => current.item(index) === element)) {
			return;
		}
		// replaceChildren は既にある要素をそのまま使い回す (再マウントしない) ので、
		// チップのホバーや状態は保たれる。append の繰り返しと違い、desired に無い子が
		// 置き去りにならない点も明示的
		templateData.meta.replaceChildren(...desired);
	}

	renderTemplate(container: HTMLElement): IWorktreeTemplateData {
		const templateDisposables = new DisposableStore();
		const row = DOM.append(container, DOM.$('.paradis-worktree-row'));
		const icon = DOM.append(row, DOM.$('.codicon'));
		// 案E: 1段目 = 名前 + エージェントのドット列、2段目 = ブランチ名 (行幅をいっぱいに使える)、
		// 3段目 = メタ段 (表示対象の情報を持つ行にだけ生える)
		const body = DOM.append(row, DOM.$('.paradis-worktree-body'));
		const line1 = DOM.append(body, DOM.$('.paradis-worktree-line1'));
		const name = DOM.append(line1, DOM.$('.paradis-worktree-name'));
		const line2 = DOM.append(body, DOM.$('.paradis-worktree-line2'));
		const branch = DOM.append(line2, DOM.$('.paradis-worktree-branch'));
		const meta = DOM.append(body, DOM.$('.paradis-worktree-meta'));
		const metaSpacer = DOM.append(meta, DOM.$('.paradis-worktree-meta-spacer'));
		// スコープ内のエージェント1体につき1つのドット (集約アイコンでは消えてしまう内訳を出す)
		const dots = DOM.append(line1, DOM.$('.paradis-worktree-dots'));
		const dotsHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), dots, ''));
		// ブランチに紐づく GitHub PR のチップ (Superset の WorkspaceStatusBadge 相当)。
		// クリックは行の切り替えではなく PR ページを開くため、リスト側のハンドラへ届く前に止める
		const pr = DOM.append(meta, DOM.$('.paradis-worktree-pr'));
		const prIcon = DOM.append(pr, DOM.$('.codicon'));
		const prNumber = DOM.append(pr, DOM.$('span.paradis-worktree-pr-number'));
		const prContext: { url?: string } = {};
		addRowButtonListeners(templateDisposables, pr, () => prContext.url, url => this.delegate.openPrUrl(url));
		const prHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), pr, ''));
		// 作成元の Issue のチップ。形は PR のチップ、色は下の Issue のマークと同じ青。押すと PR のチップと同じ開き方で開く
		const origin = DOM.append(meta, DOM.$('.paradis-worktree-issue.paradis-worktree-origin'));
		origin.setAttribute('role', 'button');
		const originIcon = DOM.append(origin, DOM.$('.codicon'));
		const originNumber = DOM.append(origin, DOM.$('span.paradis-worktree-origin-number'));
		const originContext: { url?: string } = {};
		addRowButtonListeners(templateDisposables, origin, () => originContext.url, url => this.delegate.openPrUrl(url));
		const originHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), origin, ''));
		// 検出済み Issue のマーク。PR チップのすぐ隣 (同じ下段) に置く。番号は持たず、
		// アイコン＋件数のみ（メモ件数バッジと同じ語彙）。行の切り替えには繋げず、
		// クリックでホバーカードを即時表示する (ホバー待ちが長いというフィードバックへの対応。
		// 複数件を束ねているため、開くリンクの選択はホバー内の各番号で行う)。
		const issue = DOM.append(meta, DOM.$('.paradis-worktree-issue'));
		issue.setAttribute('role', 'button');
		const issueIcon = DOM.append(issue, DOM.$('.codicon'));
		issueIcon.className = `codicon ${ThemeIcon.asClassName(Codicon.issueOpened).replace('codicon ', '')}`;
		const issueCount = DOM.append(issue, DOM.$('span.paradis-worktree-issue-count'));
		// 通常のホバー遅延 (workbench.hover.delay、macOS既定で1500ms) だと「検出されているのか
		// 反応が無いのか」が分かりにくいというフィードバックがあったため、他の行内ホバー
		// (dots/pr/note/pin) とは別に短い固定遅延にする。createInstantHoverDelegate() は
		// 「直前のホバーが隠れてから200ms以内」だけ delay=0 になる仕組みで、単発の初回ホバーには
		// 効かないため使わない (lowDelayHoverDelegate 参照)。
		const issueHover = templateDisposables.add(this.hoverService.setupManagedHover(lowDelayHoverDelegate(), issue, ''));
		templateDisposables.add(DOM.addDisposableListener(issue, DOM.EventType.CLICK, event => {
			DOM.EventHelper.stop(event, true);
			issueHover.show(true);
		}));
		// メモの未完了件数。行の情報量を増やしすぎないよう、未完了が1件以上あるときだけ出す
		const note = DOM.append(meta, DOM.$('.paradis-worktree-note'));
		const noteIcon = DOM.append(note, DOM.$('.codicon'));
		noteIcon.className = `codicon ${ThemeIcon.asClassName(Codicon.checklist).replace('codicon ', '')}`;
		const noteCount = DOM.append(note, DOM.$('span.paradis-worktree-note-count'));
		const noteHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), note, ''));
		const diff = DOM.append(meta, DOM.$('.paradis-worktree-diff'));
		const diffAdded = DOM.append(diff, DOM.$('span.paradis-worktree-diff-added'));
		const diffRemoved = DOM.append(diff, DOM.$('span.paradis-worktree-diff-removed'));
		const promptCache = this.promptCacheChips.create(meta, templateDisposables);
		// ピンの留め外し。PR チップと同じく、行のクリック (切り替え) へ届く前に止める
		const pinContext: { worktree?: IParadisWorktree } = {};
		const pin = DOM.append(row, DOM.$('.paradis-worktree-pin'));
		const pinIcon = DOM.append(pin, DOM.$('.codicon'));
		addRowButtonListeners(templateDisposables, pin, () => pinContext.worktree, worktree => this.delegate.togglePin(worktree));
		const pinHover = templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), pin, ''));
		// 行の「…」。1 段目の点の右に置き、ピンと同じく行のクリック (切り替え) へ届く前に止める
		const more = DOM.append(line1, DOM.$('.paradis-worktree-more'));
		more.setAttribute('role', 'button');
		more.tabIndex = -1;
		more.setAttribute('aria-haspopup', 'true');
		// allow-any-unicode-next-line
		const moreLabel = localize('paradis.workspaceSwitch.worktreeMore', "その他の操作");
		more.setAttribute('aria-label', moreLabel);
		DOM.append(more, DOM.$(ThemeIcon.asCSSSelector(Codicon.ellipsis)));
		templateDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), more, moreLabel));
		addRowButtonListeners(templateDisposables, more, () => pinContext.worktree, worktree => this.delegate.showWorktreeMenu(worktree, more));
		return { more, row, icon, name, branch, meta, metaSpacer, metaElements: new Map<ParadisWorktreeMetaId, HTMLElement>([['pr', pr], ['origin', origin], ['issues', issue], ['diff', diff], ['notes', note], ['promptCache', promptCache.element]]), dots, dotsHover, pr, prIcon, prNumber, prHover, prContext, origin, originIcon, originNumber, originHover, originContext, issue, issueCount, issueHover, note, noteCount, noteHover, diff, diffAdded, diffRemoved, promptCache, pin, pinIcon, pinHover, pinContext, templateDisposables };
	}

	renderElement(node: ITreeNode<IParadisWorktree, FuzzyScore>, _index: number, templateData: IWorktreeTemplateData): void {
		const worktree = node.element;
		const active = this.delegate.isActive(worktree);
		// 案E のメタ段。並びは設定 (rowMeta) が、出す/出さないは「設定で表示 かつ その行が実際に持っている」
		// の両方が揃ったときだけ。1つも残らなければ段ごと隠れ、行は2段 (44px) に戻る
		// (高さ側の判定は WorkspaceTreeDelegate.getHeight が同じ getMetaPresence で行う)
		const metaEntries = this.delegate.getMetaEntries();
		const metaPresence = worktree.missing ? PARADIS_NO_WORKTREE_META : this.delegate.getMetaPresence(worktree);
		this.applyMetaOrder(templateData, metaEntries);
		templateData.meta.classList.toggle('hidden', !paradisWorktreeRowHasMeta(metaEntries, metaPresence));
		// この行への切り替えが進行中。チェックはもう付いている (active) が、まだ着いていないことを
		// 同時に伝える必要があるので、アイコンだけスピナーに差し替える
		const switching = !worktree.missing && this.delegate.isSwitchTarget(worktree);
		// 作成直後で setup 等がまだ走っている間は、エージェント状態の有無に関わらず稼働中として見せる
		const pendingStage = worktree.missing ? undefined : this.delegate.getPendingStage(worktree);
		// 作成中は実際のエージェント状態がまだ無いので、1体が動いている扱いで見せる
		const breakdown: readonly ParadisAgentStatus[] = worktree.missing ? []
			: pendingStage !== undefined ? ['working']
				: this.delegate.getBreakdown(worktreeStateKeyFor(worktree));
		const fallback = worktree.missing ? Codicon.warning : active ? Codicon.check : worktree.isMainCheckout ? Codicon.repo : Codicon.gitBranch;
		// 左のアイコンは行の種類（今いる・本体・ワークツリー・消えた）だけを出し、エージェントの状態は右の点に
		// まとめる（Q537 の 51 A）。切り替え中だけは回転を許す。常時動くエージェント状態と違って、ユーザーが
		// 今起こした一過性の待ちであり、同時に回るのも1行だけなので、明滅より「まだ待ち」が伝わる
		// (回転を避けている理由は applyStatusIcon のコメント参照)
		applyStatusIcon(templateData.icon, undefined, switching ? Codicon.loading : fallback);
		templateData.icon.classList.toggle('codicon-modifier-spin', switching);
		const failedCount = worktree.missing || pendingStage !== undefined ? 0 : this.delegate.getFailedCount(worktreeStateKeyFor(worktree));
		renderStatusDots(templateData.dots, breakdown, failedCount);
		const dotsTooltip = agentStatusSummaryTooltip(breakdown, failedCount);
		// サブエージェントはホバーしたときだけ一覧で出す (常時表示はしない)。中身は出す直前に組み立てる
		const stateKey = worktreeStateKeyFor(worktree);
		templateData.dotsHover.update(worktree.missing || breakdown.length === 0 ? dotsTooltip : {
			markdown: async () => paradisScopeSubagentsHoverMarkdown(dotsTooltip, this.delegate.getScopePanes(stateKey), Date.now()) ?? dotsTooltip,
			markdownNotSupportedFallback: dotsTooltip,
		});
		// ドットは色と明滅だけで状態を表すので、支援技術向けに同じ内容を文字でも持たせる
		templateData.dots.ariaLabel = dotsTooltip;
		templateData.name.textContent = worktree.name;
		// 2段目は「今この行に起きていること」の欄。切り替えは作成の工程より前に出す
		// (ユーザーが今起こした操作なので、待たされている理由として先に読まれるべき)
		const rowStage = switching
			// allow-any-unicode-next-line
			? localize('paradis.workspaceSwitch.switchingStage', "切り替えています…")
			: pendingStage;
		templateData.branch.textContent = worktree.missing
			? (worktree.folderNotFound
				// allow-any-unicode-next-line
				? localize('paradis.workspaceSwitch.worktreeFolderNotFound', "フォルダが見つかりません")
				: localize('paradis.workspaceSwitch.worktreeMissing', "missing"))
			: rowStage ?? worktree.branch ?? '';
		templateData.branch.classList.toggle('paradis-creating-stage', rowStage !== undefined);
		templateData.row.classList.toggle('active', active);
		templateData.row.classList.toggle('missing', !!worktree.missing);
		// 折りたたまれたリポジトリ・セクションの下に残している控え行 (updateTree が閉じた行の兄弟として差し込む)。
		// ツリーは兄弟の深さで字下げするため、本来の深さとの差 (keepLevels 段) だけ自分で寄せる
		const keep = isPinnedKeep(worktree);
		templateData.row.classList.toggle('paradis-pinned-keep', keep);
		templateData.row.style.paddingLeft = keep ? `${worktree.keepLevels * this.delegate.getTreeIndent()}px` : '';

		const pinned = this.delegate.isPinned(worktree);
		templateData.pinContext.worktree = worktree;
		templateData.pin.classList.toggle('pinned', pinned);
		templateData.pinIcon.className = ThemeIcon.asClassName(pinned ? Codicon.pinned : Codicon.pin);
		templateData.pinHover.update(pinned
			// allow-any-unicode-next-line
			? localize('paradis.workspaceSwitch.unpinTooltip', "ピン留めを解除")
			// allow-any-unicode-next-line
			: localize('paradis.workspaceSwitch.pinTooltip', "ピン留めする（リポジトリを折りたたんでも表示したままにする）"));

		// リポジトリ見出し行と同じ色を worktree 行にも継続させる (RepositoryRenderer.renderElement 参照)。
		// 別要素の .monaco-tl-row なのでカスタムプロパティは継承されず、ここで明示的に設定する必要がある
		const colorHex = this.delegate.getRepositoryColorHex(worktree.repositoryId);
		templateData.row.closest<HTMLElement>('.monaco-tl-row')?.style.setProperty('--paradis-workspace-color', colorHex ?? 'transparent');

		const diffStat = worktree.missing ? undefined : this.delegate.getDiffStat(worktree);
		const hasDiff = !!diffStat && (diffStat.insertions > 0 || diffStat.deletions > 0);
		templateData.diff.classList.toggle('hidden', !paradisWorktreeMetaShown(metaEntries, metaPresence, 'diff'));
		if (hasDiff && diffStat) {
			templateData.diffAdded.textContent = diffStat.insertions > 0 ? `+${diffStat.insertions}` : '';
			templateData.diffRemoved.textContent = diffStat.deletions > 0 ? `-${diffStat.deletions}` : '';
		} else {
			// テンプレートは使い回されるので、消さないと前にこの枠を使っていた行の増減が残る
			// (メモ・PR と同じ後始末)。
			templateData.diffAdded.textContent = '';
			templateData.diffRemoved.textContent = '';
		}

		const promptCacheShown = paradisWorktreeMetaShown(metaEntries, metaPresence, 'promptCache');
		templateData.promptCache.element.classList.toggle('hidden', !promptCacheShown);
		templateData.promptCache.setScope(promptCacheShown ? stateKey : undefined);

		const noteSummary = worktree.missing ? undefined : this.delegate.getNoteSummary(worktree);
		const hasOpenTasks = !!noteSummary && noteSummary.open > 0;
		templateData.note.classList.toggle('hidden', !paradisWorktreeMetaShown(metaEntries, metaPresence, 'notes'));
		if (hasOpenTasks && noteSummary) {
			templateData.noteCount.textContent = String(noteSummary.open);
			// allow-any-unicode-next-line
			templateData.noteHover.update(localize('paradis.spaceNotes.badgeTooltip', "メモ: 未完了 {0} 件 / 全 {1} 件", noteSummary.open, noteSummary.open + noteSummary.done));
		} else {
			templateData.noteCount.textContent = '';
			templateData.noteHover.update('');
		}

		const prStatus = worktree.missing ? undefined : this.delegate.getPrStatus(worktree);
		templateData.pr.classList.toggle('hidden', !paradisWorktreeMetaShown(metaEntries, metaPresence, 'pr'));
		templateData.prContext.url = prStatus?.url;
		for (const state of ['open', 'draft', 'merged', 'closed'] as const) {
			templateData.pr.classList.toggle(`paradis-pr-${state}`, prStatus?.state === state);
		}
		if (prStatus) {
			templateData.prIcon.className = ThemeIcon.asClassName(prStateIcon(prStatus.state));
			templateData.prNumber.textContent = `#${prStatus.number}`;
			templateData.prHover.update(prStatus.title
				// allow-any-unicode-next-line
				? localize('paradis.pr.tooltip', "#{0} {1} — {2}", prStatus.number, prStateLabel(prStatus.state), prStatus.title)
				: localize('paradis.pr.tooltipNoTitle', "#{0} {1}", prStatus.number, prStateLabel(prStatus.state)));
		} else {
			// テンプレート再利用時に前回行のアイコン/番号が残らないようリセットする
			templateData.prIcon.className = 'codicon';
			templateData.prNumber.textContent = '';
			templateData.prHover.update('');
		}

		// 作成元の Issue（PR）。状態は会話から拾った Issue と同じ gh の問い合わせで取れていれば使い、
		// 取れていなければ開いている扱いで出す（題名は作ったときに残したもの）
		const origin = worktree.missing ? undefined : this.delegate.getOrigin(worktree);
		templateData.origin.classList.toggle('hidden', !paradisWorktreeMetaShown(metaEntries, metaPresence, 'origin'));
		templateData.originContext.url = origin?.url;
		if (origin) {
			const status = origin.kind === 'issue' ? this.delegate.getIssueStatus(origin.url) : undefined;
			const closed = status?.state === 'closed';
			templateData.origin.classList.toggle('paradis-worktree-origin-closed', closed);
			templateData.originIcon.className = ThemeIcon.asClassName(origin.kind === 'pr' ? Codicon.gitPullRequest : closed ? Codicon.issueClosed : Codicon.issueOpened);
			templateData.originNumber.textContent = `#${origin.number}`;
			const title = status?.title ?? origin.title;
			const tooltip = origin.kind === 'pr'
				// allow-any-unicode-next-line
				? (title ? localize('paradis.workspaceSwitch.originPrTooltip', "このスペースを作った PR #{0} — {1}", origin.number, title) : localize('paradis.workspaceSwitch.originPrTooltipNoTitle', "このスペースを作った PR #{0}", origin.number))
				// allow-any-unicode-next-line
				: (title ? localize('paradis.workspaceSwitch.originIssueTooltip', "このスペースを作った Issue #{0} {1} — {2}", origin.number, issueStateLabel(status?.state ?? 'open'), title) : localize('paradis.workspaceSwitch.originIssueTooltipNoTitle', "このスペースを作った Issue #{0}", origin.number));
			templateData.originHover.update(tooltip);
			templateData.origin.ariaLabel = tooltip;
		} else {
			// テンプレート再利用時に前の行の番号・状態が残らないようにする（PR のチップと同じ後始末）
			templateData.origin.classList.remove('paradis-worktree-origin-closed');
			templateData.originIcon.className = 'codicon';
			templateData.originNumber.textContent = '';
			templateData.originHover.update('');
			templateData.origin.ariaLabel = '';
		}

		// Issueマーク: そのスペースにペイン(生存中、一時的なアイドルも含む)があるときだけ出す。
		// 件数の変化がなくても getIssueUrls は毎回配列を作るため、空配列との比較で
		// hidden の付け外しだけ行う。
		const issueUrls = worktree.missing ? [] : this.delegate.getIssueUrls(worktree);
		templateData.issue.classList.toggle('hidden', !paradisWorktreeMetaShown(metaEntries, metaPresence, 'issues'));
		if (issueUrls.length > 0) {
			templateData.issueCount.textContent = String(issueUrls.length);
			const content = issueHoverContent(issueUrls, url => this.delegate.getIssueStatus(url));
			templateData.issueHover.update(content);
			// マークはアイコン＋件数のみで文字情報が乏しいので、支援技術向けに同じ内容を
			// aria-label でも持たせる (dots.ariaLabel と同じ考え方)。
			templateData.issue.ariaLabel = content.markdownNotSupportedFallback;
		} else {
			templateData.issueCount.textContent = '';
			templateData.issueHover.update('');
			templateData.issue.ariaLabel = '';
		}
	}

	disposeTemplate(templateData: IWorktreeTemplateData): void {
		templateData.templateDisposables.dispose();
	}
}

/**
 * ツリーのドラッグ&ドロップ並び替え (案B)。
 * - リポジトリ行同士: 並べ替え。セクションをまたいだら所属も変える (Q601)
 * - リポジトリ行をセクションの見出し・空のセクションの案内の行へ: そのセクションの最後へ移す
 * - セクションの見出し同士: セクションの並べ替え (未分類・作りかけは動かさない)
 * - worktree 行同士: 同一リポジトリ内でのみ並べ替え。別のスペースのセクションの行へ落とすと所属も変わる (Q683)
 * - worktree 行をスペースのセクションの見出し・空の案内の行へ: そのセクションの最後へ移す。local の行へ落とすとセクションから外す
 * - スペースのセクションの見出し同士: 同じリポジトリの中での並べ替え
 * - main checkout (isMainCheckout) 行・「作成中」(isCreating) 行はドラッグ不可・ドロップ先不可
 *   (main checkout は常に先頭固定を維持する)
 * targetSector の上寄り/下寄りで挿入位置 (before/after) を判定する。
 */
class ParadisWorkspacesDragAndDrop implements ITreeDragAndDrop<WorkspaceTreeElement> {

	constructor(
		private readonly spaceSectionsService: IParadisSpaceSectionsService,
		private readonly sectionsService: IParadisWorkspaceSectionsService,
		/** 行のまとまりとしてその行の下に今見えている行の数（開いた中身と、閉じた行の控え） */
		private readonly visibleRowsBelow: (element: WorkspaceTreeElement) => number,
	) { }

	getDragURI(element: WorkspaceTreeElement): string | null {
		if (isSectionHeader(element)) {
			return element.section ? `section:${element.section.id}` : null;
		}
		if (isSpaceSectionHeader(element)) {
			return element.section ? `spaceSection:${element.section.id}` : null;
		}
		// 折りたたみ中の控え行は実体の写しなので、並び替えの対象にしない
		if (isSectionEmpty(element) || isSpaceSectionEmpty(element) || isCreating(element) || isPinnedKeep(element)) {
			return null;
		}
		if (isWorktree(element)) {
			// main checkout (リポジトリ本体) は常に先頭固定のためドラッグ不可
			return element.isMainCheckout ? null : `worktree:${worktreeStateKeyFor(element)}`;
		}
		return `repo:${element.id}`;
	}

	getDragLabel(elements: WorkspaceTreeElement[]): string | undefined {
		const element = elements[0];
		if (!element || isCreating(element) || isSectionEmpty(element) || isSpaceSectionEmpty(element)) {
			return undefined;
		}
		if (isSpaceSectionHeader(element)) {
			return element.section?.name;
		}
		return isSectionHeader(element) ? sectionHeaderLabel(element) : element.name;
	}

	onDragOver(data: IDragAndDropData, targetElement: WorkspaceTreeElement | undefined, targetIndex: number | undefined, targetSector: ListViewTargetSector | undefined): boolean | ITreeDragOverReaction {
		const dragged = this.singleDragged(data);
		if (!dragged || !targetElement) {
			return false;
		}
		const decision = this.decide(dragged, targetElement, targetSector);
		if (!decision) {
			return false;
		}
		if (decision.kind === 'intoSection' || decision.kind === 'intoSpaceSection') {
			return { accept: true, effect: { type: ListDragOverEffectType.Move, position: ListDragOverEffectPosition.Over }, feedback: [targetIndex ?? -1] };
		}
		if (!decision.after) {
			return { accept: true, effect: { type: ListDragOverEffectType.Move, position: ListDragOverEffectPosition.Before }, feedback: [targetIndex ?? -1] };
		}
		// 開いたセクション・プロジェクトの「後」は、中身ごと後ろへ置く。線は行の直下ではなく、そのまとまりの
		// 最後に見えている行（閉じていれば控えの行）の下に引く（落とした結果と線の位置を合わせる）
		const below = isSectionHeader(targetElement) || isSpaceSectionHeader(targetElement) || isRepository(targetElement) ? this.visibleRowsBelow(targetElement) : 0;
		return { accept: true, effect: { type: ListDragOverEffectType.Move, position: ListDragOverEffectPosition.After }, feedback: [targetIndex === undefined ? -1 : targetIndex + below] };
	}

	drop(data: IDragAndDropData, targetElement: WorkspaceTreeElement | undefined, _targetIndex: number | undefined, targetSector: ListViewTargetSector | undefined): void {
		const dragged = this.singleDragged(data);
		if (!dragged || !targetElement) {
			return;
		}
		const decision = this.decide(dragged, targetElement, targetSector);
		if (!decision) {
			return;
		}
		if (decision.kind === 'intoSection') {
			if (isRepository(dragged)) {
				this.sectionsService.moveRepositoryToSection(dragged.id, decision.sectionId);
			}
			return;
		}
		if (decision.kind === 'intoSpaceSection') {
			if (isWorktree(dragged)) {
				// セクションから外すときは local のすぐ下（セクションなしの先頭）へ、入れるときはそのセクションの最後へ
				this.spaceSectionsService.moveSpaceToSection(dragged, decision.sectionId, decision.sectionId === undefined ? 'first' : undefined);
			}
			return;
		}
		const placeAfter = decision.after;

		if (isSpaceSectionHeader(dragged) && isSpaceSectionHeader(targetElement)) {
			if (dragged.section && targetElement.section) {
				this.spaceSectionsService.reorderSection(dragged.ownerRepositoryId, dragged.section.id, targetElement.section.id, placeAfter);
			}
			return;
		}

		if (isSectionHeader(dragged) && isSectionHeader(targetElement)) {
			if (dragged.section && targetElement.section) {
				this.sectionsService.reorderSection(dragged.section.id, targetElement.section.id, placeAfter);
			}
			return;
		}

		if (isWorktree(dragged) && isWorktree(targetElement)) {
			// 落とした先のスペースと同じ所属（セクション・セクションなし）へ入れ、その前（後）へ置く。セクションが 0 個なら並べ替えだけ
			this.spaceSectionsService.moveSpaceToSection(dragged, this.spaceSectionsService.sectionOf(targetElement), { worktree: targetElement, after: placeAfter });
			return;
		}

		if (isRepository(dragged) && isRepository(targetElement)) {
			// 落とした先のリポジトリと同じセクションへ入れ、その前（後）へ置く。セクションが 0 個なら並べ替えだけ
			this.sectionsService.moveRepositoryToSection(dragged.id, this.sectionsService.sectionOf(targetElement.id), { repositoryId: targetElement.id, after: placeAfter });
		}
	}

	dispose(): void { }

	private decide(dragged: ParadisDraggedElement, targetElement: WorkspaceTreeElement, targetSector: ListViewTargetSector | undefined): ParadisWorkspaceDrop | undefined {
		const draggedInSpaceSection = isWorktree(dragged) && this.spaceSectionsService.sectionOf(dragged) !== undefined;
		return paradisWorkspaceDropDecision(dragged, targetElement, isAfterSector(targetSector), draggedInSpaceSection);
	}

	/** 単一要素のドラッグのみ扱う (複数選択の並び替えは非対応)。 */
	private singleDragged(data: IDragAndDropData): ParadisDraggedElement | undefined {
		if (!(data instanceof ElementsDragAndDropData)) {
			return undefined;
		}
		const elements = (data as ElementsDragAndDropData<WorkspaceTreeElement>).elements;
		if (elements.length !== 1) {
			return undefined;
		}
		const dragged = elements[0];
		if (isCreating(dragged) || isSectionEmpty(dragged) || isSpaceSectionEmpty(dragged) || ((isSectionHeader(dragged) || isSpaceSectionHeader(dragged)) && !dragged.section) || (isWorktree(dragged) && dragged.isMainCheckout)) {
			return undefined;
		}
		return dragged;
	}
}

/** ドロップ位置が行の下寄りか（下寄りなら後ろへ置く）。 */
function isAfterSector(targetSector: ListViewTargetSector | undefined): boolean {
	return targetSector === ListViewTargetSector.CENTER_BOTTOM || targetSector === ListViewTargetSector.BOTTOM;
}

/**
 * FleetView 風のリポジトリ一覧ビュー (機能1 Phase 4 / Phase B)。
 * リポジトリを親、git worktree を子とする2階層ツリー。クリックで即座に切り替える。
 */
export class ParadisWorkspacesView extends ViewPane {

	private tree: WorkbenchObjectTree<WorkspaceTreeElement, FuzzyScore> | undefined;
	/** worktree の uri.fsPath → 未コミット差分統計。取り直した対象の分だけ上書きする (refreshDiffStats 参照) */
	private readonly _diffStats = new Map<string, IParadisDiffStat>();
	/** worktree の uri.fsPath → 現在ブランチに紐づく PR 状態。ポーリングでのみ更新する (refreshPrStatuses 参照) */
	private _prStatuses: ReadonlyMap<string, IParadisPrStatus> = new Map();
	private readonly _prStatusRefresher: ParadisPrStatusRefresher;
	/**
	 * Issue URL → 解決済みの番号・タイトル・状態。ポーリングでのみ更新する (refreshIssueStatuses 参照)。
	 * PR/差分と違い worktree のパスではなく URL をキーにする (同じ Issue を複数のスペースが
	 * 参照していても gh 呼び出しは1回で済み、解決結果もどちらの行からも同じ内容で引ける)。
	 */
	private readonly _issueStatuses = new Map<string, IParadisIssueStatus>();
	/**
	 * サーバーが実際に gh へ問い合わせ済みと確認した Issue URL（成功・失敗を問わない）。
	 * ループ防止には使わない（下の _issueLookupRequested の役目）。ここは
	 * paradisSelectIssueLookupBatch が「次にどの未解決 URL を優先して送るか」を決めるための
	 * 優先度情報としてのみ使う。
	 */
	private readonly _issueLookupAttempted = new Set<string>();
	/**
	 * クライアントが実際に送信を決めた（=リクエストへ含めた）Issue URL。hasUnresolvedIssueUrls()
	 * のループ防止判定はこちらで行う。**「試みた (_issueLookupAttempted)」ではなくこちらで
	 * 判定すること** — サーバー側 (ParadisGetIssueStatusesAction) はホスト単位で複数 worktree
	 * ぶんの URL を1回の gh 呼び出しへ集約するため、クライアントが送った URL の一部だけが
	 * 実際に gh へ問い合わせられ、残りは attempted に含まれないまま返ってくることがある。
	 * この区別を怠ると、複数スペースの合計が1回あたりの上限を超える (ごく普通の) 構成で
	 * 一部 URL が二度と送られないまま「未解決」扱いが固定化し、即時ポーリングが無限に
	 * 再発火して gh レート枠を枯渇させる (実際に再発した)。
	 */
	private readonly _issueLookupRequested = new Set<string>();
	private readonly _pollingController: ParadisWorkspacesPollingController;
	/** 差分を取り直す対象（変更の印が付いたもの・保険の時間を過ぎたもの）を選ぶ台帳 */
	private readonly _diffStatsTracker: ParadisWorkspacesDiffStatsTracker;
	/** PR・Issue の問い合わせ対象（worktree・ブランチ・今いるスペース）が実際に変わったときだけ鳴る。 */
	private readonly _onDidChangeGithubTargets = this._register(new Emitter<void>());
	private _githubTargetsFingerprint: string | undefined;
	private readonly _collapsedRepositoryState: ParadisCollapsedRepositoryStateController;
	/** 折りたたみ操作の最中にツリーを組み直さないための遅延実行 (onDidChangeCollapseState 参照) */
	private readonly _updateTreeScheduler: RunOnceScheduler;
	/** ツリーのインデント1段ぶんの幅 (workbench.tree.indent に追従する) */
	private treeIndent = DEFAULT_TREE_INDENT;
	/** メタ段 (案E) の表示/並び順/寄せ。設定 paradis.workspaceSwitch.rowMeta に追従する */
	private rowMeta = PARADIS_DEFAULT_WORKTREE_ROW_META;
	/** メタ段のプロンプトキャッシュ残り時間。出る・消えるときだけツリーを組み直す (renderBody で作る) */
	private promptCacheChips: ParadisPromptCacheChips | undefined;
	/** ビュー上端の Orca 風のナビ（検索・タスク・定期実行・モバイル）と「プロジェクト」の見出し */
	private nav: ParadisWorkspacesNav | undefined;
	/** ナビの高さ。レイアウトのたびに測らないよう控え、行を隠した・戻したときだけ捨てる */
	private navHeight: number | undefined;
	/** 「プロジェクト」の見出しの上の帯（Bot の帯など。高さはナビの高さに含まれる） */
	private bands: readonly IParadisWorkspacesBand[] = [];
	/** ビュー下端に固定される「いま開いているスペースのメモ」欄 */
	private notesPanel: ParadisSpaceNotesPanel | undefined;
	/** メモ欄の高さが変わったときにツリーを再レイアウトするため、直近のレイアウト値を覚えておく */
	private lastLayout: { height: number; width: number } | undefined;
	/**
	 * その場で名前を入れている見出し（key は SECTION_DRAFT_KEY かセクションの id）。作りかけは台帳に入れず、
	 * 確定したときに作る（取り消したら何も書かない）。repositoryId は「新しいセクションへ移す」の元のリポジトリ。
	 */
	private renamingSection: { readonly key: string; readonly repositoryId?: string } | undefined;
	/**
	 * その場で名前を入れているスペースのセクションの見出し（key は SPACE_SECTION_DRAFT_KEY かセクションの id）。
	 * worktree は「新しいセクションへ移す」の元のスペース。プロジェクトのセクションの名前の欄とは同時に出さない。
	 */
	private renamingSpaceSection: { readonly repositoryId: string; readonly key: string; readonly worktree?: IParadisWorktree } | undefined;
	/** 名前の欄にフォーカスがある間は一覧を描き直さない（エージェントの状態で数秒ごとに描き直すと欄が消えるため） */
	private renameInputFocused = false;
	/** セクションの見出しの直下にあるリポジトリ（見出しの区切り線と二重にしない）。updateTree が作る */
	private sectionFirstRepositoryIds: ReadonlySet<string> = new Set<string>();
	/** セクションの中で最後に見えている行の identity（罫線をそこで止める）。updateTree が作る */
	private sectionLastRowIds: ReadonlySet<string> = new Set<string>();
	/** 今の一覧の見出し（鍵 → 要素）。名前の変更の後に行へフォーカスを戻すのに使う */
	private sectionHeaders: ReadonlyMap<string, ISectionHeaderElement> = new Map<string, ISectionHeaderElement>();
	/** セクションの見出しを出しているか（字下げ 12・帯・罫線） */
	private sectioned = false;
	/** 今の一覧のスペースのセクションの見出し（鍵 → 要素）。updateTree が作る */
	private spaceSectionHeaders: ReadonlyMap<string, ISpaceSectionHeaderElement> = new Map<string, ISpaceSectionHeaderElement>();
	/** スペースのセクションの中の行の identity（1 段の字下げを戻す印）。updateTree が作る */
	private spaceSectionMemberIds: ReadonlySet<string> = new Set<string>();
	/** ツリーへ最後に渡した字下げ。設定が変わるとツリーが自分で設定の値に戻すので、そのときは捨てる */
	private appliedTreeIndent: number | undefined;
	private treeContainer: HTMLElement | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@IParadisAgentStatusStore private readonly agentStatusStore: IParadisAgentStatusStore,
		@IParadisWorktreeCreateProgressStore private readonly createProgressStore: IParadisWorktreeCreateProgressStore,
		@IParadisSpaceNotesService private readonly spaceNotesService: IParadisSpaceNotesService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ICommandService private readonly commandService: ICommandService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IParadisAgentInsightsService private readonly agentInsightsService: IParadisAgentInsightsService,
		@IFileService fileService: IFileService,
		@IParadisWorkspacesWindowActivity windowActivity: IParadisWorkspacesWindowActivity,
		@IParadisWorkspaceSectionsService private readonly sectionsService: IParadisWorkspaceSectionsService,
		@IParadisSpaceSectionsService private readonly spaceSectionsService: IParadisSpaceSectionsService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this._prStatusRefresher = this._register(new ParadisPrStatusRefresher(
			(targets, active) => this.commandService.executeCommand<Record<string, IParadisPrStatus>>(GET_PR_STATUSES_COMMAND_ID, targets, active),
			statuses => {
				this._prStatuses = statuses;
				this._updateTreeScheduler.schedule();
			},
		));
		this._pollingController = this._register(new ParadisWorkspacesPollingController(
			{
				isBodyVisible: () => this.isBodyVisible(),
				onDidChangeVisibility: this.onDidChangeBodyVisibility,
				onDidChangeRepositories: this.workspaceSwitchService.onDidChangeRepositories,
				onDidChangeWorktrees: this.worktreeService.onDidChangeWorktrees,
				onDidChangeGithubTargets: this._onDidChangeGithubTargets.event,
				// ほかのアプリへフォーカスが移る・最小化すると止まる（デスクトップはネイティブのウィンドウのフォーカスで決める）
				isWindowActive: () => windowActivity.isActive,
				onDidChangeWindowActive: windowActivity.onDidChange,
			},
			() => this.refreshDiffStats(),
			() => this.refreshPrStatuses(),
			undefined,
			undefined,
			() => this.refreshIssueStatuses(),
		));
		// 一覧・worktree・スペースの通知は中身が変わらなくても来るので、問い合わせ対象が変わったときだけ PR・Issue を取り直す
		this._githubTargetsFingerprint = this.githubTargetsFingerprint();
		const checkGithubTargets = () => {
			const fingerprint = this.githubTargetsFingerprint();
			if (fingerprint !== this._githubTargetsFingerprint) {
				this._githubTargetsFingerprint = fingerprint;
				this._onDidChangeGithubTargets.fire();
				// 前の全件の取得が続いていても、切り替えた先の PR は待たせない
				const active = this.activePollTarget();
				if (this._prStatusRefresher.isRefreshing && active !== undefined) {
					this._prStatusRefresher.refreshActive([active]).catch(error => this.logService.trace('[ParadisWorkspaces] pull request lookup failed', String(error)));
				}
			}
		};
		this._register(this.workspaceSwitchService.onDidChangeRepositories(checkGithubTargets));
		this._register(this.worktreeService.onDidChangeWorktrees(checkGithubTargets));
		this._register(this.workspaceSwitchService.onDidSwitchScope(checkGithubTargets));
		this._diffStatsTracker = this._register(new ParadisWorkspacesDiffStatsTracker(fileService, () => this._pollingController.requestDiffStatsRefreshForChange()));
		const updateDiffStatsTargets = () => {
			this._diffStatsTracker.setTargets(this.diffStatsTargets());
			this.noteAgentStatusesForDiffStats();
		};
		updateDiffStatsTargets();
		this._register(Event.any(this.workspaceSwitchService.onDidChangeRepositories, this.worktreeService.onDidChangeWorktrees)(updateDiffStatsTargets));
		this._collapsedRepositoryState = this._register(new ParadisCollapsedRepositoryStateController(this.storageService, this.logService));
		this._updateTreeScheduler = this._register(new RunOnceScheduler(() => this.updateTree(), 0));

		this._register(this.workspaceSwitchService.onDidChangeRepositories(() => { this.updateTree(); this.updateNotesPanelSpace(); }));
		// セクションの台帳・開閉。開閉はツリーの開閉の通知の中から来るので、次のタスクで組み直す
		this._register(this.sectionsService.onDidChange(() => this._updateTreeScheduler.schedule()));
		this._register(this.spaceSectionsService.onDidChange(() => this._updateTreeScheduler.schedule()));
		this._register(this.workspaceSwitchService.onDidSwitchScope(() => { this.updateTree(); this.updateNotesPanelSpace(); }));
		// 切り替えの開始・終了。チェックを行き先へ前倒しし、進行中の行にスピナーを出すため、
		// 完了 (onDidSwitchScope) を待たずにここでも描き直す
		this._register(this.workspaceSwitchService.onDidChangeSwitchState(() => this.updateTree()));
		// メモの未完了バッジは行の表示内容なので、メモが変わったらツリーを描き直す
		this._register(this.spaceNotesService.onDidChangeNotes(() => this.updateTree()));
		this._register(this.worktreeService.onDidChangeWorktrees(() => { this.updateTree(); this.updateNotesPanelSpace(); }));
		// 注意: 引数なしの tree.rerender() は行の renderElement を再実行しないため、
		// setChildren で作り直す (identityProvider により選択/折りたたみ状態は保持される)
		this._register(this.agentStatusStore.onDidChangeAgentStatuses(() => {
			this.updateTree();
			this.noteAgentStatusesForDiffStats();
			// 新規に検出された (まだ番号・タイトルを解決していない) Issue があれば、通常の300秒
			// 周期を待たずに解決を前倒しする。件数バッジ自体は即座に出せるが、ホバー内容が
			// 長時間「#…」のままだと検出が効いているのか分かりにくいため。
			if (this.hasUnresolvedIssueUrls()) {
				this._pollingController.requestImmediateIssueStatusRefresh();
			}
		}));
		// バックグラウンド作成の進行状況（「作成中」行の追加・工程更新・完了時の除去）
		this._register(this.createProgressStore.onDidChangeJobs(() => this.updateTree()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		// ツリーとメモ欄を縦に積む (メモ欄は下端固定、ツリーが残りを占める)
		container.classList.add('paradis-workspaces-pane-body');
		const nav = this.nav = this._register(this.instantiationService.createInstance(ParadisWorkspacesNav, container, {
			openSearch: () => this.pickSpace(),
			agentCounts: () => this.agentCounts(),
			onDidChangeAgentCounts: Event.any(this.agentStatusStore.onDidChangeAgentStatuses, this.createProgressStore.onDidChangeJobs, this.workspaceSwitchService.onDidChangeRepositories, this.worktreeService.onDidChangeWorktrees),
			optionsActions: () => [...this.buildRowMetaSubmenuAction().actions, new Separator(), this.newSectionAction()],
		}));
		nav.setHeightChangeListener(() => {
			this.navHeight = undefined;
			this.relayout();
		});
		this.bands = paradisWorkspacesBands().map(ctor => this._register(this.instantiationService.createInstance(ctor, nav.bandsContainer)));
		for (const band of this.bands) {
			this._register(band.onDidChangeHeight(() => {
				this.navHeight = undefined;
				this.relayout();
			}));
		}
		const treeContainer = this.treeContainer = DOM.append(container, DOM.$('.paradis-workspaces-list.paradis-focus-subtle-list'));
		// 明滅の位相合わせ。個々のドットではなくルート1箇所で受ける (行は使い回されるので、
		// 要素ごとに張ると付け外しの管理が要る)。詳細は syncStatusBlinkPhase を参照。
		this._register(DOM.addDisposableListener(treeContainer, 'animationstart', (event: AnimationEvent) => {
			const target = event.target;
			if (DOM.isHTMLElement(target)) {
				syncStatusBlinkPhase(target, event.animationName);
			}
		}));
		// ピン留めの控え行を子行と同じ位置に見せるため、ツリーと同じインデント幅を持っておく
		// (listService が同じ設定値でツリーの indent を決めている)
		this.updateTreeIndent();
		this.updateRowMeta();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(TREE_INDENT_CONFIGURATION_KEY)) {
				this.updateTreeIndent();
				// ツリーはこの後の自分のリスナーで字下げを設定の値に戻す。セクションの 12 はその後で入れ直す
				this.appliedTreeIndent = undefined;
				this._updateTreeScheduler.schedule();
			}
			// メタ段の設定は行の中身だけでなく高さも変えるため、必ずツリーを組み直す
			// (setChildren を通さないと ListView が高さを測り直さない)
			if (e.affectsConfiguration(PARADIS_WORKTREE_ROW_META_SETTING_ID)) {
				this.updateRowMeta();
				this.updateTree();
			}
		}));
		const getBreakdown = (stateKey: string) => this.agentStatusStore.getScopeBreakdown(stateKey);
		const promptCacheChips = this.promptCacheChips = this._register(this.instantiationService.createInstance(ParadisPromptCacheChips));
		this._register(promptCacheChips.onDidChangeVisibility(() => this.updateTree()));
		const repositoryRenderer = new RepositoryRenderer(
			repository => this.commandService.executeCommand('paradis.workspaceSwitch.createWorktree', repository.id),
			repository => this.repositoryBreakdown(repository),
			this.hoverService,
			repository => this.sectionFirstRepositoryIds.has(repository.id),
			repository => this.repositoryChildren(repository).length,
			repository => [...this.liveSpacesOf(repository)].reduce((sum, { stateKey }) => sum + this.spaceFailedCount(stateKey), 0),
		);
		const sectionHeaderRenderer = new SectionHeaderRenderer({
			attentionCount: element => this.sectionAttentionCount(element),
			isRenaming: element => this.renamingSection?.key === element.key,
			endRename: (value, restoreFocus) => this.endSectionRename(value, restoreFocus),
			setRenameFocused: focused => { this.renameInputFocused = focused; },
			showMenu: (element, anchor) => this.contextMenuService.showContextMenu({
				getAnchor: () => anchor,
				getActions: () => this.buildSectionContextMenuActions(element),
			}),
			startRename: element => {
				if (element.section) {
					this.startSectionRename(element.section.id);
				}
			},
		}, this.hoverService);
		const getRepositoryColorHex = (repositoryId: string) => paradisWorkspaceColorHex(this.workspaceSwitchService.repositories.find(repository => repository.id === repositoryId)?.color);
		const spaceSectionHeaderRenderer = new SpaceSectionHeaderRenderer({
			breakdown: element => this.spaceSectionBreakdown(element),
			failedCount: element => element.spaces.reduce((sum, space) => sum + (space.missing ? 0 : this.spaceFailedCount(worktreeStateKeyFor(space))), 0),
			isRenaming: element => this.renamingSpaceSection?.key === element.key,
			endRename: (value, restoreFocus) => this.endSpaceSectionRename(value, restoreFocus),
			setRenameFocused: focused => { this.renameInputFocused = focused; },
			getRepositoryColorHex,
			showMenu: (element, anchor) => this.contextMenuService.showContextMenu({
				getAnchor: () => anchor,
				getActions: () => this.buildSpaceSectionContextMenuActions(element),
			}),
			startRename: element => {
				if (element.section) {
					this.startSpaceSectionRename(element.ownerRepositoryId, element.section.id);
				}
			},
			createSpace: element => this.createSpaceInSection(element),
		}, this.hoverService);
		const worktreeRenderer = new WorktreeRenderer({
			// 切り替えの最中は行き先を「今ここ」として見せる。activeStateKey は folders が
			// 入れ替わるまで切り替え元を指したままなので、そのまま使うと**遅い切り替えの間ずっと
			// 前のスペースにチェックが付いたまま**になり、もう切り替わったものとして操作されてしまう
			isActive: worktree => (this.workspaceSwitchService.pendingSwitchTargetKey ?? this.workspaceSwitchService.activeStateKey) === worktreeStateKeyFor(worktree),
			getBreakdown,
			getFailedCount: stateKey => this.agentStatusStore.getScopeFailedCount?.(stateKey) ?? 0,
			getDiffStat: worktree => this._diffStats.get(worktree.uri.fsPath),
			getPrStatus: worktree => this._prStatuses.get(worktree.uri.fsPath),
			getIssueUrls: worktree => this.detectedIssueUrls(worktree),
			getIssueStatus: url => this._issueStatuses.get(url),
			getOrigin: worktree => this.originToShow(worktree),
			getNoteSummary: worktree => this.spaceNotesService.summary(worktreeStateKeyFor(worktree)),
			getRepositoryColorHex,
			getPendingStage: worktree => this.pendingStageFor(worktree),
			isPinned: worktree => this.worktreeService.isPinned(worktreeStateKeyFor(worktree)),
			togglePin: worktree => this.togglePin(worktree),
			getTreeIndent: () => this.effectiveTreeIndent(),
			openPrUrl: url => { this.openerService.open(URI.parse(url)).catch(error => this.notificationService.error(error)); },
			isSwitchTarget: worktree => this.workspaceSwitchService.pendingSwitchTargetKey === worktreeStateKeyFor(worktree),
			getMetaEntries: () => this.rowMeta,
			getMetaPresence: worktree => this.worktreeMetaPresence(worktree),
			getScopePanes: stateKey => this.agentInsightsService.getScopePanes(stateKey),
			showWorktreeMenu: (worktree, anchor) => this.contextMenuService.showContextMenu({
				getAnchor: () => anchor,
				getActions: () => this.buildWorktreeContextMenuActions(worktree),
			}),
		}, this.hoverService, promptCacheChips);
		const creatingRenderer = new CreatingSpaceRenderer(getRepositoryColorHex);

		this.tree = this._register(this.instantiationService.createInstance(
			WorkbenchObjectTree<WorkspaceTreeElement, FuzzyScore>,
			'ParadisWorkspaces',
			treeContainer,
			new WorkspaceTreeDelegate(worktree => paradisWorktreeRowHeight(this.rowMeta, this.worktreeMetaPresence(worktree))),
			[
				new SectionMemberRowMarker(repositoryRenderer, element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
				new SectionMemberRowMarker(worktreeRenderer, element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
				new SectionMemberRowMarker(creatingRenderer, element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
				sectionHeaderRenderer,
				new SectionMemberRowMarker(new SectionEmptyRenderer(), element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
				new SectionMemberRowMarker(spaceSectionHeaderRenderer, element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
				new SectionMemberRowMarker(new SpaceSectionEmptyRenderer(getRepositoryColorHex), element => this.sectionRowState(element), () => this.effectiveTreeIndent()),
			],
			{
				identityProvider: {
					getId: (element: WorkspaceTreeElement) => paradisWorkspaceTreeElementId(element)
				},
				horizontalScrolling: false,
				// ドラッグ&ドロップ並び替え (案B)。リポジトリ同士・同一リポジトリ内 worktree 同士のみ許可
				dnd: new ParadisWorkspacesDragAndDrop(this.spaceSectionsService, this.sectionsService, element => this.visibleRowsBelow(element)),
				// worktree 行本体のクリックは「切り替え」専用にし、リポジトリ見出しの開閉は
				// 左端の chevron でのみ行う (見出し行本体のクリックは何もしない)
				expandOnlyOnTwistieClick: true,
				accessibilityProvider: {
					// 左のアイコンが種類だけになった（51 A）ので、エージェントの様子は名前の後ろに要約して読み上げる
					getAriaLabel: (element: WorkspaceTreeElement) => {
						if (isSectionHeader(element)) {
							return this.sectionAriaLabel(element);
						}
						if (isSectionEmpty(element)) {
							// allow-any-unicode-next-line
							return localize('paradis.workspaceSections.emptyDrop', "ここへプロジェクトをドラッグ");
						}
						if (isSpaceSectionHeader(element)) {
							return this.spaceSectionAriaLabel(element);
						}
						if (isSpaceSectionEmpty(element)) {
							return STR_SPACE_SECTION_EMPTY;
						}
						if (isCreating(element)) {
							return creatingElementLabel(element);
						}
						const summary = isWorktree(element) && !element.missing ? agentStatusSummaryTooltip(getBreakdown(worktreeStateKeyFor(element)), this.agentStatusStore.getScopeFailedCount?.(worktreeStateKeyFor(element)) ?? 0) : '';
						const label = summary ? localize('paradis.workspaceSwitch.worktreeAriaLabel', "{0}、{1}", element.name, summary) : element.name;
						// 2 段目とメタ段に見えているもの（ブランチ・PR・差分・メモ）も、見えている順に後ろへ足す
						return isWorktree(element) ? this.worktreeMetaAriaParts(element).reduce((head, part) => localize('paradis.workspaceSwitch.worktreeAriaLabel', "{0}、{1}", head, part), label) : label;
					},
					getWidgetAriaLabel: () => localize('paradisWorkspaces', "スペース"),
					// 控えの行は閉じた行の兄弟なのでツリーの深さが見た目より浅い。見た目の段にそろえる（ほかはツリーの深さのまま）
					getAriaLevel: (element: WorkspaceTreeElement) => isPinnedKeep(element)
						? paradisPinnedKeepAriaLevel(element, this.sectioned)
						: this.treeDepth(element)
				}
			}
		));

		// ツリーは設定 workbench.tree.indent の値で作られる（セクションがあれば updateTree が 12 へ広げる）
		this.appliedTreeIndent = this.treeIndent;

		// クリック / Enter で切り替え。リポジトリ行は純粋なグルーピング見出しのため何もしない
		// (main checkout も worktree 行として子要素に含まれ、そちらのクリックで切り替わる)
		this._register(this.tree.onDidOpen(e => {
			const element = e.element;
			if (element && (isSectionHeader(element) || isSpaceSectionHeader(element))) {
				this.openSectionHeader(element, e.browserEvent);
				return;
			}
			if (!element || !isWorktree(element)) {
				return;
			}
			this.openWorktree(element);
		}));

		// 見出しで F2 を押すと、その場で名前を変える（←→・Space の開閉はツリーの既製の動き）
		this._register(this.tree.onKeyDown(e => {
			if (e.key !== 'F2' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
				return;
			}
			const focused = this.tree?.getFocus()[0];
			if (focused && isSectionHeader(focused) && focused.section) {
				DOM.EventHelper.stop(e, true);
				this.startSectionRename(focused.section.id);
			} else if (focused && isSpaceSectionHeader(focused) && focused.section) {
				DOM.EventHelper.stop(e, true);
				this.startSpaceSectionRename(focused.ownerRepositoryId, focused.section.id);
			}
		}));

		this._register(this.tree.onContextMenu(e => {
			const element = e.element;
			if (!element || isCreating(element) || isSectionEmpty(element) || isSpaceSectionEmpty(element)) {
				return;
			}
			if (isSectionHeader(element)) {
				if (element.key !== SECTION_DRAFT_KEY) {
					this.contextMenuService.showContextMenu({
						getAnchor: () => e.anchor,
						getActions: () => this.buildSectionContextMenuActions(element),
					});
				}
				return;
			}
			if (isSpaceSectionHeader(element)) {
				if (element.section) {
					this.contextMenuService.showContextMenu({
						getAnchor: () => e.anchor,
						getActions: () => this.buildSpaceSectionContextMenuActions(element),
					});
				}
				return;
			}
			this.contextMenuService.showContextMenu({
				getAnchor: () => e.anchor,
				getActions: () => isWorktree(element)
					? this.buildWorktreeContextMenuActions(element)
					: this.buildRepositoryContextMenuActions(element)
			});
		}));

		this._register(this.tree.onDidChangeCollapseState(e => {
			const element = e.node.element;
			if (!element || isCreating(element) || isSectionEmpty(element) || isSpaceSectionEmpty(element)) {
				return;
			}
			// スペースのセクションの開閉は自分の台帳（spaceSectionsCollapsed.v1）へ。閉じたときのピン留めの控えは台帳の通知で組み直す
			if (isSpaceSectionHeader(element)) {
				if (element.section) {
					this.spaceSectionsService.setCollapsed(element.section.id, e.node.collapsed);
				}
				return;
			}
			// セクションの開閉は collapsedRepositories.v1 に混ぜない（あちらは描き直しで今のリポジトリに無い id を刈る）
			if (isSectionHeader(element)) {
				if (element.key !== SECTION_DRAFT_KEY) {
					this.sectionsService.setCollapsed(element.key, e.node.collapsed);
				}
				return;
			}
			if (this._collapsedRepositoryState.recordTreeCollapse(element, e.node.collapsed)) {
				// ピン留めの控え行は折りたたみ中だけ差し込むので、状態が変わったら組み直す。
				// ツリー自身の折りたたみ処理の途中で setChildren を呼び返さないよう、次のタスクへ回す
				this._updateTreeScheduler.schedule();
			}
		}));

		this.notesPanel = this._register(this.instantiationService.createInstance(ParadisSpaceNotesPanel, container));
		this._register(this.notesPanel.onDidChangeHeight(() => this.relayout()));

		this.updateTree();
		this.updateNotesPanelSpace();
	}

	/** メモ欄の対象を、いま開いているスペースに追従させる。 */
	private updateNotesPanelSpace(): void {
		if (!this.notesPanel) {
			return;
		}
		const stateKey = this.workspaceSwitchService.activeStateKey;
		if (stateKey === undefined) {
			this.notesPanel.setSpace(undefined, '', undefined);
			return;
		}
		for (const repository of this.workspaceSwitchService.repositories) {
			const colorHex = paradisWorkspaceColorHex(repository.color);
			if (repository.id === stateKey) {
				this.notesPanel.setSpace(stateKey, `${repository.name} / ${STR_MAIN_CHECKOUT_NAME}`, colorHex);
				return;
			}
			for (const worktree of this.worktreeService.getWorktrees(repository.id)) {
				if (paradisWorktreeStateKey(worktree.uri) === stateKey) {
					this.notesPanel.setSpace(stateKey, worktree.name, colorHex);
					return;
				}
			}
		}
		// 登録リポジトリの外にあるスペース (固定された補助ウィンドウ等) でもメモは書ける
		this.notesPanel.setSpace(stateKey, '', undefined);
	}

	/** メモ欄の高さが変わったときに、直近のレイアウト値でツリーを配分し直す。 */
	private relayout(): void {
		if (this.lastLayout) {
			this.layoutContents(this.lastLayout.height, this.lastLayout.width);
		}
	}

	/** ビューの高さをメモ欄とツリーへ配分する (layoutBody とメモ欄の高さ変更の共通処理)。 */
	private layoutContents(height: number, width: number): void {
		for (const band of this.bands) {
			if (band.layout(height)) {
				this.navHeight = undefined;
			}
		}
		if (this.navHeight === undefined && this.nav) {
			// 見えていない間は 0 になるので控えない（次のレイアウトで測り直す）
			const measured = this.nav.element.offsetHeight;
			this.navHeight = measured > 0 ? measured : undefined;
		}
		const navHeight = this.navHeight ?? 0;
		const notesHeight = this.notesPanel?.layout(Math.max(0, height - navHeight)) ?? 0;
		this.tree?.layout(Math.max(0, height - navHeight - notesHeight), width);
	}

	/** 見出しのベルの数。許可待ち・質問 (attention) と作業中 (working) を、一覧の要約と同じ数え方で数える。 */
	private agentCounts(): { attention: number; working: number } {
		let attention = 0;
		let working = 0;
		for (const repository of this.workspaceSwitchService.repositories) {
			for (const status of this.repositoryBreakdown(repository)) {
				if (status === 'permission' || status === 'question') {
					attention++;
				} else if (status === 'working') {
					working++;
				}
			}
		}
		return { attention, working };
	}

	/** ナビの「検索」: リポジトリ本体とワークツリーを 1 つの一覧から探して切り替える。 */
	private async pickSpace(): Promise<void> {
		interface ISpacePickItem extends IQuickPickItem { readonly worktree: IParadisWorktree }
		const items: (ISpacePickItem | IQuickPickSeparator)[] = [];
		const activeKey = this.workspaceSwitchService.activeStateKey;
		// 一覧と同じ順（セクションの順）。閉じたセクションの中のスペースも出す
		for (const repository of this.sectionsService.orderedRepositories()) {
			items.push({ type: 'separator', label: repository.name });
			const mainCheckout: IParadisWorktree = {
				repositoryId: repository.id,
				name: STR_MAIN_CHECKOUT_NAME,
				branch: this.worktreeService.getRepositoryBranch(repository.id),
				uri: repository.uri,
				isMainCheckout: true
			};
			for (const worktree of [mainCheckout, ...this.worktreeService.getWorktrees(repository.id)]) {
				if (worktree.missing) {
					continue;
				}
				items.push({
					worktree,
					label: worktree.isMainCheckout ? `${repository.name} / ${worktree.name}` : worktree.name,
					description: worktree.branch,
					iconClass: ThemeIcon.asClassName(activeKey === worktreeStateKeyFor(worktree) ? Codicon.check : worktree.isMainCheckout ? Codicon.repo : Codicon.gitBranch),
				});
			}
		}
		const pick = await this.quickInputService.pick(items, {
			placeHolder: localize('paradis.workspaceSwitch.searchSpaces', "スペースを名前やブランチで探す"),
			matchOnDescription: true,
		});
		if (pick) {
			this.openWorktree(pick.worktree);
		}
	}

	/** worktree 行 (main checkout の合成行を含む) のクリックで、その作業ツリーへ切り替える。 */
	private openWorktree(worktree: IParadisWorktree): void {
		if (worktree.missing) {
			return;
		}
		// 切り替えは updateFolders / ディスク状態の変化で reject しうる。握り潰さず通知する
		// (放置すると unhandled rejection になりビュー上は「無反応」に見える)。
		// ユーザー起点の切り替えは連打を畳み込む (中間スペースを経由しない)。
		const promise = worktree.isMainCheckout
			? this.workspaceSwitchService.switchRepository(worktree.repositoryId, { coalesce: true })
			: this.workspaceSwitchService.switchToWorktree(worktree, { coalesce: true });
		promise.catch(error => this.notificationService.error(error));
	}

	/**
	 * 一覧に出ているリポジトリと作業ツリーの URI。git を動かすマシンは URI にしか書かれていない
	 * ため、パス文字列ではなく URI のまま渡す（手元と接続先に同じ絶対パスがありうる）。
	 */
	private pollTargets(): URI[] {
		const targets = new ResourceMap<URI>();
		for (const { uri } of this.liveSpaces()) {
			targets.set(uri, uri);
		}
		return [...targets.values()];
	}

	/**
	 * 差分を集計する対象と、その git のメタデータのディレクトリ（変更の監視に使う）。対象は pollTargets と同じ。
	 */
	private diffStatsTargets(): IParadisDiffStatsTarget[] {
		const targets = new ResourceMap<IParadisDiffStatsTarget>();
		for (const { worktree, uri } of this.liveSpaces()) {
			if (!worktree) {
				targets.set(uri, { uri, gitDir: joinPath(uri, '.git') });
			} else if (!targets.has(uri)) {
				targets.set(uri, { uri, gitDir: worktree.isMainCheckout ? joinPath(uri, '.git') : worktree.gitDir });
			}
		}
		return [...targets.values()];
	}

	/**
	 * エージェントの状態が変わったスペースの差分を取り直させる。エージェントが開いていないスペースで編集しても、
	 * ウィンドウの監視には映らないため（stage していなければ git のメタデータも書かれない）。
	 */
	private noteAgentStatusesForDiffStats(): void {
		for (const { worktree, uri, stateKey } of this.liveSpaces()) {
			if (!worktree?.isMainCheckout) {
				this._diffStatsTracker.markDirtyWhenChanged(uri, this.agentStatusStore.getScopeBreakdown(stateKey).join(','));
			}
		}
	}

	/**
	 * 今いるスペース（このウィンドウで開いているリポジトリ・worktree）の URI。PR・Issue の取得では、これだけを
	 * 5分ごとに、ほかは15分ごとに取り直させる（使い回しは git チャネル側。paradisGithubLookupCache.ts）。
	 */
	private activePollTarget(): URI | undefined {
		const activeStateKey = this.workspaceSwitchService.activeStateKey;
		if (activeStateKey === undefined) {
			return undefined;
		}
		for (const { uri, stateKey } of this.liveSpaces()) {
			if (stateKey === activeStateKey) {
				return uri;
			}
		}
		return undefined;
	}

	/** PR・Issue の問い合わせ対象の指紋（paradisGithubTargetsFingerprint）。 */
	private githubTargetsFingerprint(): string {
		const targets: { uri: string; branch: string | undefined }[] = [];
		for (const { repository, worktree, uri } of this.liveSpaces()) {
			targets.push({ uri: uri.toString(), branch: worktree ? worktree.branch : this.worktreeService.getRepositoryBranch(repository.id) });
		}
		return paradisGithubTargetsFingerprint(targets, this.activePollTarget()?.toString());
	}

	/**
	 * diff 統計 (+N/-N) を取り直す。取り直すのは変更の印が付いた対象と、保険の時間を過ぎた対象だけで、
	 * どれも無ければ git を投げない。非表示中・ウィンドウが裏にいる間の実行・再スケジュールは lifecycle が抑止する。
	 */
	private async refreshDiffStats(): Promise<void> {
		const targets = this._diffStatsTracker.takeDueTargets();
		if (targets.length === 0) {
			return;
		}
		let result: Record<string, IParadisDiffStat> | undefined;
		try {
			result = await this.commandService.executeCommand<Record<string, IParadisDiffStat>>(PARADIS_GET_DIFF_STATS_COMMAND_ID, targets);
		} catch (error) {
			this._diffStatsTracker.restoreDirty(targets);
			throw error;
		}
		// 取り直した対象だけを上書きする。数えられなかった対象（SSH の再接続中など）は前の値を残し、次の機会に取り直す
		this._diffStatsTracker.applyRefreshResult(targets, result ?? undefined, this._diffStats);
		this.updateTree();
	}

	/** 各 worktree の現在ブランチに紐づく PR 状態をポーリングで取得する。仕組みは refreshDiffStats と同じ。 */
	private async refreshPrStatuses(): Promise<void> {
		const targets = this.pollTargets();
		if (targets.length === 0) {
			return;
		}
		// スペースの切り替えや worktree の変化でも全件を渡すが、gh が走るのは期限切れ・ブランチが変わったものだけ
		// （今いるスペースは5分、ほかは15分。切り替えた先は5分より古ければその場で取り直す）
		const active = this.activePollTarget();
		await this._prStatusRefresher.refresh(targets, active !== undefined ? [active] : []);
	}

	/**
	 * ペインが存在するスペースぶんだけ「そのworktree(main checkout含む)で検出済みのIssue URL」を
	 * まとめる(一時的なアイドルでは対象から外れない)。pollTargets と同じく main checkout も
	 * 対象に含める(main checkout も1つのスペースであり、
	 * そこで動くエージェントの対話からも Issue を検出するため)。
	 */
	private pollIssueTargets(): { resource: UriComponents; issueUrls: readonly string[] }[] {
		const targets: { resource: UriComponents; issueUrls: readonly string[] }[] = [];
		// main checkout は getWorktrees() に含まれず、updateTree() が毎回合成行として描き足す
		// (WorktreeRenderer 参照)。ここでも本体を含めないと、main checkout での対話から
		// 検出した Issue が一覧には表示されるのに永遠に番号・タイトルへ解決されなくなる
		// (実機で確認: 表示側は worktreeStateKeyFor(合成行) を見るのに、ポーリング側は
		// getWorktrees() だけを見ていて main checkout を素通りしていた)。liveSpaces() は本体も返す。
		for (const { uri, stateKey, worktree } of this.liveSpaces()) {
			// 作成元の Issue も、開いているか閉じたかを同じ問い合わせで取る（会話に出ていなくても）
			const origin = worktree?.origin?.kind === 'issue' ? worktree.origin.url : undefined;
			const detected = this.agentStatusStore.getScopeIssueUrls(stateKey);
			const issueUrls = origin !== undefined && !detected.includes(origin) ? [origin, ...detected] : detected;
			if (issueUrls.length > 0) {
				targets.push({ resource: uri, issueUrls });
			}
		}
		return targets;
	}

	/**
	 * リポジトリの本体 (worktree は undefined、鍵は repository.id) と、実体のある (missing でない) worktree を、本体を先に返す。
	 * main checkout は getWorktrees() に含まれないので、スペースを数え上げる所はこれを通して本体を含め忘れないようにする。
	 */
	private *liveSpacesOf(repository: IParadisWorkspaceRepository): Iterable<ILiveSpace> {
		yield { repository, worktree: undefined, uri: repository.uri, stateKey: repository.id };
		for (const worktree of this.worktreeService.getWorktrees(repository.id)) {
			if (!worktree.missing) {
				yield { repository, worktree, uri: worktree.uri, stateKey: worktreeStateKeyFor(worktree) };
			}
		}
	}

	/** 登録済みの全リポジトリの liveSpacesOf を、一覧の順に続けて返す。 */
	private *liveSpaces(): Iterable<ILiveSpace> {
		for (const repository of this.workspaceSwitchService.repositories) {
			yield* this.liveSpacesOf(repository);
		}
	}

	/**
	 * 現在の一覧に、まだ送信していない検出済み Issue URL があるか。「試みた
	 * (_issueLookupAttempted、サーバーが実際に gh を呼んだか)」ではなく「送った
	 * (_issueLookupRequested、クライアントがリクエストに含めたか)」で判定する。この違いが
	 * 重要な理由は _issueLookupRequested のコメント参照。
	 */
	private hasUnresolvedIssueUrls(): boolean {
		return this.pollIssueTargets().some(target => target.issueUrls.some(url => !this._issueLookupRequested.has(url)));
	}

	/** 検出済みの Issue URL を番号・タイトル・状態へ解決する。仕組みは refreshPrStatuses と同じ。 */
	private async refreshIssueStatuses(): Promise<void> {
		const targets = this.pollIssueTargets();
		if (targets.length === 0) {
			return;
		}
		// 全 worktree 横断で ISSUE_STATUS_LOOKUPS_PER_CALL 件までに絞ってから worktree ごとへ
		// 再分配する (worktree ごとに個別へこの件数を割り当てては絶対にいけない — 理由は
		// ISSUE_STATUS_LOOKUPS_PER_CALL のコメント参照)。まだ一度も gh へ問い合わせていない
		// URL を優先することで、会話が長引いて合計件数が上限を超えても、直近に検出した分から
		// 遅れて解決されていく。
		const activeTarget = this.activePollTarget();
		const requestTargets = paradisSelectIssueLookupBatch(targets, this._issueLookupAttempted, ISSUE_STATUS_LOOKUPS_PER_CALL)
			// 今いるスペースの Issue は5分、ほかは15分より古ければ取り直す
			.map(target => ({ ...target, active: activeTarget !== undefined && isEqual(URI.revive(target.resource), activeTarget) }));
		if (requestTargets.length === 0) {
			return;
		}
		// クライアントが実際に送信を決めた URL は、この後の成否やサーバー側のホスト集約・
		// 丸めの結果に関わらず、全経路で「送った」ことを記録する。ここが Critical#2 の本質的な
		// 修正: サーバー応答 (attempted) を待ってから記録すると、ホスト単位の集約で
		// 弾かれた分が「送っていないのに未送信のまま」で残り続け、即時ポーリングが無限に
		// 再発火してしまう。
		for (const target of requestTargets) {
			for (const url of target.issueUrls) {
				this._issueLookupRequested.add(url);
			}
		}
		let response: IParadisIssueStatusesResult | undefined;
		try {
			response = await this.commandService.executeCommand<IParadisIssueStatusesResult>(GET_ISSUE_STATUSES_COMMAND_ID, requestTargets);
		} catch {
			// コマンド自体が失敗した (未登録・チャネル未接続等)。上の requested マーキングだけで
			// ループ防止には十分 (attempted は優先度付けにのみ使うため、更新しなくても安全。
			// 次回ホストが復旧すれば通常の300秒周期で再試行される)。
		}
		if (response) {
			for (const url of response.attempted) {
				this._issueLookupAttempted.add(url);
			}
			// clear しない: PR/差分と違い解決に時間差がある (新規URLはgh呼び出しが終わるまで
			// 空のまま)。ここで毎回クリアすると、他worktreeの解決待ちの間に既知分の
			// タイトル・状態までホバーから一瞬消えてしまう。
			for (const [url, status] of Object.entries(response.resolved)) {
				this._issueStatuses.set(url, status);
			}
			this.updateTree();
		}
		// 参照されなくなった (エージェントが対話でもう触れていない、かつどのworktreeの
		// 検出一覧にも無い) URLは3つの台帳全部から溜め込まない
		const referenced = new Set(targets.flatMap(target => target.issueUrls));
		for (const url of this._issueStatuses.keys()) {
			if (!referenced.has(url)) {
				this._issueStatuses.delete(url);
			}
		}
		for (const url of this._issueLookupAttempted) {
			if (!referenced.has(url)) {
				this._issueLookupAttempted.delete(url);
			}
		}
		for (const url of this._issueLookupRequested) {
			if (!referenced.has(url)) {
				this._issueLookupRequested.delete(url);
			}
		}
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.lastLayout = { height, width };
		this.layoutContents(height, width);
	}

	override shouldShowWelcome(): boolean {
		return this.workspaceSwitchService.repositories.length === 0;
	}

	private updateTree(): void {
		if (!this.tree) {
			return;
		}
		// その場の名前の欄に入力中は描き直さない（行が作り直されると欄が消える）。確定・取り消しのときにまとめて描く
		if ((this.renamingSection || this.renamingSpaceSection) && this.renameInputFocused) {
			return;
		}

		const repositoryIds = new Set(this.workspaceSwitchService.repositories.map(repository => repository.id));
		this._collapsedRepositoryState.removeStaleRepositories(repositoryIds);

		// セクションが 0 個なら見出しを 1 つも出さない（今までと全く同じ一覧）。あれば見出しの子にプロジェクトを入れる
		const built = paradisBuildWorkspaceTree({
			repositories: this.workspaceSwitchService.repositories,
			groups: this.sectionsService.groups(),
			sectionCount: this.sectionsService.state.sections.length,
			drafting: this.renamingSection?.key === SECTION_DRAFT_KEY,
			isSectionCollapsed: key => this.sectionsService.isCollapsed(key),
			isRepositoryCollapsed: repositoryId => this._collapsedRepositoryState.isRepositoryCollapsed(repositoryId),
			repositoryChildren: repository => this.repositoryChildren(repository),
			isPinned: worktree => this.worktreeService.isPinned(worktreeStateKeyFor(worktree)),
			spaceSections: repositoryId => this.spaceSectionsService.sectionsOf(repositoryId),
			// 「作成中」の行は、作るときに選んだセクションの中に出す（消えたセクションならセクションなし）
			spaceSectionOf: child => isWorktree(child) ? this.spaceSectionsService.sectionOf(child) : child.creatingJob.sectionId,
			isSpaceSectionCollapsed: sectionId => this.spaceSectionsService.isCollapsed(sectionId),
			spaceSectionDraftRepositoryId: this.renamingSpaceSection?.key === SPACE_SECTION_DRAFT_KEY ? this.renamingSpaceSection.repositoryId : undefined,
		});
		this.spaceSectionHeaders = built.spaceSectionHeaders;
		this.spaceSectionMemberIds = built.spaceSectionMemberIds;
		// スペースのセクションの中の行は、ツリーが足す 1 段の字下げを CSS で戻す。本家の案内線は位置がずれるので消す
		this.treeContainer?.classList.toggle('paradis-workspaces-space-sectioned', built.spaceSectionHeaders.size > 0);
		this.sectionFirstRepositoryIds = built.sectionFirstRepositoryIds;
		this.sectionLastRowIds = built.sectionLastRowIds;
		this.sectionHeaders = built.headers;
		this.applySectionedLayout(built.sectioned);
		// 高さ (delegate) と中身 (renderer) が同じ判定を読むよう、setChildren の前に作り直す。
		// 全階層を集める（セクションの下のスペースは深さ 3 にいる。paradisCollectTreeWorktrees 参照）
		this.rebuildMetaPresence(paradisCollectTreeWorktrees(built.elements));
		this.tree.setChildren(null, built.elements);
		this._onDidChangeViewWelcomeState.fire();
	}

	/**
	 * セクションの有無で一覧の見せ方を切り替える。あるときは 1 段の字下げを 12（設定がそれより広ければ設定）にし、
	 * 本家の案内線を消して（CSS）、見出しの矢印の下から引く罫線に任せる。0 個のときは設定のまま（今と同じ）。
	 * ツリーは設定 workbench.tree.indent が変わると自分で設定の値に戻すので、そのときは appliedTreeIndent を捨てて入れ直す。
	 */
	private applySectionedLayout(sectioned: boolean): void {
		if (!this.tree) {
			return;
		}
		this.sectioned = sectioned;
		this.treeContainer?.classList.toggle('paradis-workspaces-sectioned', sectioned);
		const indent = this.effectiveTreeIndent();
		if (this.appliedTreeIndent !== indent) {
			this.appliedTreeIndent = indent;
			this.tree.updateOptions({ indent });
		}
	}

	/** 行がセクションの中か・セクションの最後に見えている行か（罫線の印。セクションが 0 個なら常に外）。 */
	private sectionRowState(element: WorkspaceTreeElement): ISectionRowState {
		if (!this.sectioned && this.spaceSectionMemberIds.size === 0) {
			return SECTION_ROW_OUTSIDE;
		}
		const id = paradisWorkspaceTreeElementId(element);
		return { member: this.sectioned, last: this.sectioned && this.sectionLastRowIds.has(id), spaceMember: this.spaceSectionMemberIds.has(id) };
	}

	/**
	 * 行のまとまり（開いていれば中身、閉じていればその下の控え）として、その行の下に今見えている行の数。
	 * ドラッグで「後」に落とすときの線を、まとまりの最後の行の下に引くのに使う。
	 */
	private visibleRowsBelow(element: WorkspaceTreeElement): number {
		if (!this.tree?.hasElement(element)) {
			return 0;
		}
		const count = (node: ITreeNode<WorkspaceTreeElement | null, FuzzyScore>): number => {
			if (node.collapsed) {
				return 0;
			}
			let rows = 0;
			for (const child of node.children) {
				if (child.visible) {
					rows += 1 + count(child);
				}
			}
			return rows;
		};
		let rows = count(this.tree.getNode(element));
		// 閉じた行の控えは兄弟として直後に並ぶので、続く控えのうちその行のものも数える
		const siblings = this.tree.getNode(this.tree.getParentElement(element)).children;
		const index = siblings.findIndex(sibling => sibling.element === element);
		for (let i = index + 1; i < siblings.length; i++) {
			const sibling = siblings[i].element;
			if (!sibling || !isPinnedKeep(sibling) || !paradisKeepBelongsTo(sibling, element)) {
				break;
			}
			rows++;
		}
		return rows;
	}

	/** ツリーの深さ（本家の既定の aria-level と同じ値）。 */
	private treeDepth(element: WorkspaceTreeElement): number {
		return this.tree?.hasElement(element) ? this.tree.getNode(element).depth : 1;
	}

	/** いまツリーが使う 1 段の字下げ（控えの行の寄せにも使う）。 */
	private effectiveTreeIndent(): number {
		return this.sectioned ? Math.max(this.treeIndent, PARADIS_SECTION_TREE_INDENT) : this.treeIndent;
	}

	/** main checkout の合成行。リポジトリ行は純粋なグルーピング見出しなので、本体も worktree 行として並べる */
	private mainCheckoutOf(repository: IParadisWorkspaceRepository): IParadisWorktree {
		return {
			repositoryId: repository.id,
			name: STR_MAIN_CHECKOUT_NAME,
			branch: this.worktreeService.getRepositoryBranch(repository.id),
			uri: repository.uri,
			isMainCheckout: true
		};
	}

	/** リポジトリの子（main checkout・worktree・作成中）。 */
	private repositoryChildren(repository: IParadisWorkspaceRepository): (IParadisWorktree | ICreatingSpaceElement)[] {
		// リポジトリ行は純粋なグルーピング見出しにしたため、main checkout (リポジトリ本体) も
		// worktree 行として先頭に混ぜ込む。これにより「今開いているのはどれか」の表示・切り替え・
		// diff統計バッジがすべて worktree 行側のロジックだけで完結する
		// バックグラウンド作成中のジョブは「作成中」プレースホルダ行として末尾に混ぜ込む。
		// `git worktree add` が済んだジョブは実体の行が既に一覧にあるため、同じ名前の行が
		// 2つ並ばないようここでは出さず、工程は実体の行の2段目に出す (pendingStageFor)
		const creatingJobs: ICreatingSpaceElement[] = this.createProgressStore.jobs
			.filter(job => job.repositoryId === repository.id && job.stateKey === undefined)
			.map(job => ({ creatingJob: job }));
		return [this.mainCheckoutOf(repository), ...this.worktreeService.getWorktrees(repository.id), ...creatingJobs];
	}

	/** セクションの中の要対応（許可待ち・質問）の数。見出しのベル（agentCounts）と同じ数え方。 */
	private sectionAttentionCount(element: ISectionHeaderElement): number {
		let attention = 0;
		for (const repository of element.repositories) {
			for (const status of this.repositoryBreakdown(repository)) {
				if (status === 'permission' || status === 'question') {
					attention++;
				}
			}
		}
		return attention;
	}

	/** 見出しの読み上げ。開閉は aria-expanded（ツリー）が持つので、名前・件数・閉じたときの要対応を読む。 */
	private sectionAriaLabel(element: ISectionHeaderElement): string {
		const label = sectionHeaderLabel(element);
		const attention = this.sectionsService.isCollapsed(element.key) ? this.sectionAttentionCount(element) : 0;
		return attention > 0
			// allow-any-unicode-next-line
			? localize('paradis.workspaceSections.ariaLabelAttention', "{0}、プロジェクト {1} 件、要対応 {2} 件", label, element.repositories.length, attention)
			// allow-any-unicode-next-line
			: localize('paradis.workspaceSections.ariaLabel', "{0}、プロジェクト {1} 件", label, element.repositories.length);
	}

	/**
	 * 見出しのクリック・Enter で開閉する。矢印（twistie）の上とダブルクリックの 2 打目はツリーが自分で開閉するので、
	 * ここでは何もしない（ダブルクリックの名前の変更は SectionHeaderRenderer の dblclick が受ける）。
	 */
	private openSectionHeader(element: ISectionHeaderElement | ISpaceSectionHeaderElement, browserEvent: UIEvent | undefined): void {
		if (!this.tree || element.key === SECTION_DRAFT_KEY || element.key === SPACE_SECTION_DRAFT_KEY) {
			return;
		}
		const target = browserEvent?.target;
		if (DOM.isHTMLElement(target) && target.closest('.monaco-tl-twistie')) {
			return;
		}
		if (browserEvent?.type === 'dblclick' || (DOM.isMouseEvent(browserEvent) && browserEvent.detail > 1)) {
			return;
		}
		this.tree.toggleCollapsed(element);
	}

	/** その場の名前の欄を出す。key が undefined なら新しいセクションの作りかけ（repositoryId があれば確定時にそこへ移す）。 */
	private startSectionRename(key: string | undefined, repositoryId?: string): void {
		if (!this.tree) {
			return;
		}
		this.renamingSection = { key: key ?? SECTION_DRAFT_KEY, repositoryId };
		this.renamingSpaceSection = undefined;
		this.renameInputFocused = false;
		this.updateTree();
		const header = this.sectionHeaders.get(this.renamingSection.key);
		if (header) {
			this.tree.reveal(header);
			this.tree.setFocus([header]);
		}
	}

	private endSectionRename(value: string | undefined, restoreFocus: boolean): void {
		const renaming = this.renamingSection;
		if (!renaming) {
			return;
		}
		this.renamingSection = undefined;
		this.renameInputFocused = false;
		let key: string | undefined = renaming.key;
		if (value !== undefined) {
			if (renaming.key === SECTION_DRAFT_KEY) {
				key = this.sectionsService.createSection(value, renaming.repositoryId);
			} else {
				this.sectionsService.renameSection(renaming.key, value);
			}
		}
		this.updateTree();
		const header = key !== undefined ? this.sectionHeaders.get(key) : undefined;
		if (restoreFocus && this.tree) {
			this.tree.domFocus();
			if (header) {
				this.tree.setFocus([header]);
			}
		}
	}

	/**
	 * リポジトリ配下 (main checkout + 各 worktree + 作成中ジョブ) のエージェント状態をまとめる。
	 * 折りたたみ中の見出し行に出す要約用。
	 *
	 * ピン留めの控え行として見えているスペースも数に含める。要約は「このリポジトリ全体で
	 * 何体動いているか」を示すものなので、控え行のドットと重複して見えるのは意図どおり
	 * (除外すると、見出しの合計と展開後の内訳が食い違って読み手が混乱する)。
	 */
	private repositoryBreakdown(repository: IParadisWorkspaceRepository): readonly ParadisAgentStatus[] {
		const statuses: ParadisAgentStatus[] = [];
		const collect = (stateKey: string) => statuses.push(...this.spaceStatuses(stateKey));
		// worktree は行側と同じキー導出 (worktreeStateKeyFor) を使う (getWorktrees は main checkout を含まないが、
		// 将来含むようになったときに要約だけが別のキーを引いてズレないようにする)
		for (const { stateKey } of this.liveSpacesOf(repository)) {
			collect(stateKey);
		}
		// まだ実体が無い作成中ジョブ (専用の「作成中」行として出ているもの)
		for (const job of this.createProgressStore.jobs) {
			if (job.repositoryId === repository.id && job.stateKey === undefined) {
				statuses.push('working');
			}
		}
		return paradisSortAgentStatuses(statuses);
	}

	/** 1 つのスペースの確認待ちのうち、失敗で終わったものの数（作成中の行は数えない。各行の表示と同じ判定）。 */
	private spaceFailedCount(stateKey: string): number {
		return this.createProgressStore.jobs.some(job => job.stateKey === stateKey) ? 0 : this.agentStatusStore.getScopeFailedCount?.(stateKey) ?? 0;
	}

	/** 1 つのスペースの状態。各行の表示と同じ判定にする (作成中の行は実状態の代わりに「動作中1体」として数える)。 */
	private spaceStatuses(stateKey: string): readonly ParadisAgentStatus[] {
		return this.createProgressStore.jobs.some(job => job.stateKey === stateKey) ? ['working'] : this.agentStatusStore.getScopeBreakdown(stateKey);
	}

	/** スペースのセクションの中のエージェントの状態をまとめる（閉じた見出しの集計用。リポジトリの見出しと同じ数え方）。 */
	private spaceSectionBreakdown(element: ISpaceSectionHeaderElement): readonly ParadisAgentStatus[] {
		const statuses: ParadisAgentStatus[] = [];
		for (const space of element.spaces) {
			if (!space.missing) {
				statuses.push(...this.spaceStatuses(worktreeStateKeyFor(space)));
			}
		}
		for (let i = 0; i < element.creatingCount; i++) {
			statuses.push('working');
		}
		return paradisSortAgentStatuses(statuses);
	}

	/** スペースのセクションの見出しの読み上げ。名前・件数・閉じたときの要対応を読む。 */
	private spaceSectionAriaLabel(element: ISpaceSectionHeaderElement): string {
		const label = element.section?.name ?? '';
		const count = element.spaces.length + element.creatingCount;
		const attention = element.section && this.spaceSectionsService.isCollapsed(element.section.id) ? attentionCountOf(this.spaceSectionBreakdown(element)) : 0;
		return attention > 0
			// allow-any-unicode-next-line
			? localize('paradis.spaceSections.ariaLabelAttention', "スペースのセクション {0}、スペース {1} 件、要対応 {2} 件", label, count, attention)
			// allow-any-unicode-next-line
			: localize('paradis.spaceSections.ariaLabel', "スペースのセクション {0}、スペース {1} 件", label, count);
	}

	/**
	 * スペースのセクションのその場の名前の欄を出す。key が undefined なら新しいセクションの作りかけで、
	 * そのリポジトリの最後に並ぶ（worktree があれば確定時にそこへ移す）。リポジトリが閉じていれば開く。
	 */
	private startSpaceSectionRename(repositoryId: string, key: string | undefined, worktree?: IParadisWorktree): void {
		const repository = this.workspaceSwitchService.repositories.find(candidate => candidate.id === repositoryId);
		if (!this.tree || !repository) {
			return;
		}
		if (this.tree.hasElement(repository) && this.tree.isCollapsed(repository)) {
			this.tree.expand(repository);
		}
		this.renamingSpaceSection = { repositoryId, key: key ?? SPACE_SECTION_DRAFT_KEY, worktree };
		this.renamingSection = undefined;
		this.renameInputFocused = false;
		this.updateTree();
		const header = this.spaceSectionHeaders.get(this.renamingSpaceSection.key);
		if (header) {
			this.tree.reveal(header);
			this.tree.setFocus([header]);
		}
	}

	private endSpaceSectionRename(value: string | undefined, restoreFocus: boolean): void {
		const renaming = this.renamingSpaceSection;
		if (!renaming) {
			return;
		}
		this.renamingSpaceSection = undefined;
		this.renameInputFocused = false;
		let key: string | undefined = renaming.key;
		if (value !== undefined) {
			if (renaming.key === SPACE_SECTION_DRAFT_KEY) {
				key = this.spaceSectionsService.createSection(renaming.repositoryId, value, renaming.worktree);
			} else {
				this.spaceSectionsService.renameSection(renaming.repositoryId, renaming.key, value);
			}
		}
		this.updateTree();
		const header = key !== undefined ? this.spaceSectionHeaders.get(key) : undefined;
		if (restoreFocus && this.tree) {
			this.tree.domFocus();
			if (header) {
				this.tree.setFocus([header]);
			}
		}
	}

	/** 見出しの「+」: そのセクションを選んだ状態で「新しいスペース」を開く。コマンド実体は electron-browser 層。 */
	private createSpaceInSection(element: ISpaceSectionHeaderElement): void {
		// 2 番目の引数は IParadisHeadlessWorktreeRequest（electron-browser 層の型）。リポジトリとセクションだけを入れて渡すと、
		// ダイアログは書きかけの下書きを戻したうえで、押した「+」のセクションを選ぶ
		this.commandService.executeCommand('paradis.workspaceSwitch.createWorktree', element.ownerRepositoryId, { repositoryId: element.ownerRepositoryId, sectionId: element.section?.id });
	}

	/**
	 * その worktree でバックグラウンド作成の続き (setup・エージェント起動) がまだ走っていれば、
	 * 現在の工程ラベルを返す。実体ができた後は専用の「作成中」行を出さず、この工程を
	 * 実体の行の2段目 (ブランチ名の位置) に出す。
	 */
	private pendingStageFor(worktree: IParadisWorktree): string | undefined {
		const stateKey = worktreeStateKeyFor(worktree);
		return this.createProgressStore.jobs.find(job => job.stateKey === stateKey)?.stageLabel;
	}

	/** ツリーのインデント幅 (workbench.tree.indent) を控え行の字下げ用に控えておく。 */
	private updateRowMeta(): void {
		this.rowMeta = paradisNormalizeWorktreeRowMeta(this.configurationService.getValue(PARADIS_WORKTREE_ROW_META_SETTING_ID));
	}

	/**
	 * 描画と高さが読む presence を、setChildren の直前に1回だけ作る。
	 *
	 * 行の描画 (WorktreeRenderer) と行の高さ (WorkspaceTreeDelegate) が食い違うと、3段ぶんの
	 * 中身が2段の高さに押し込まれる。同じ関数を2回呼ぶ約束にしていると、片方だけ条件が
	 * 変わったときに黙って崩れるので、**同じ Map を両方が引く**形にして構造で担保する。
	 *
	 * ついでに、メモの件数は本文を毎回パースして求めている (キャッシュ無し)。行ごとに
	 * 2回呼ぶと、2秒ごとのエージェント状態更新でスペース数×2回のパースが定常的に走る。
	 */
	private rebuildMetaPresence(worktrees: readonly IParadisWorktree[]): void {
		this._metaPresence.clear();
		for (const worktree of worktrees) {
			this._metaPresence.set(worktreeStateKeyFor(worktree), this.computeMetaPresence(worktree));
		}
	}

	/** 行に見えているブランチとメタ段の項目を、読み上げ用の短い句にする（並びは設定 rowMeta の順）。 */
	private worktreeMetaAriaParts(worktree: IParadisWorktree): string[] {
		if (worktree.missing) {
			return [];
		}
		const parts: string[] = [];
		if (worktree.branch) {
			// allow-any-unicode-next-line
			parts.push(localize('paradis.workspaceSwitch.ariaBranch', "ブランチ {0}", worktree.branch));
		}
		const presence = this.worktreeMetaPresence(worktree);
		for (const entry of this.rowMeta) {
			if (!paradisWorktreeMetaShown(this.rowMeta, presence, entry.id)) {
				continue;
			}
			if (entry.id === 'pr') {
				const pr = this._prStatuses.get(worktree.uri.fsPath);
				if (pr) {
					parts.push(localize('paradis.workspaceSwitch.ariaPr', "PR #{0} {1}", pr.number, prStateLabel(pr.state)));
				}
			} else if (entry.id === 'origin') {
				const origin = this.originToShow(worktree);
				if (origin) {
					// allow-any-unicode-next-line
					parts.push(origin.kind === 'pr' ? localize('paradis.workspaceSwitch.ariaOriginPr', "作成元 PR #{0}", origin.number) : localize('paradis.workspaceSwitch.ariaOriginIssue', "作成元 Issue #{0}", origin.number));
				}
			} else if (entry.id === 'issues') {
				const issues = this.detectedIssueUrls(worktree).length;
				// allow-any-unicode-next-line
				parts.push(localize('paradis.workspaceSwitch.ariaIssues', "Issue {0} 件", issues));
			} else if (entry.id === 'diff') {
				const diff = this._diffStats.get(worktree.uri.fsPath);
				if (diff) {
					parts.push(localize('paradis.workspaceSwitch.ariaDiff', "+{0} -{1}", diff.insertions, diff.deletions));
				}
			} else if (entry.id === 'notes') {
				const open = this.spaceNotesService.summary(worktreeStateKeyFor(worktree)).open;
				// allow-any-unicode-next-line
				parts.push(localize('paradis.workspaceSwitch.ariaNotes', "メモ {0} 件未完了", open));
			}
		}
		return parts;
	}

	/** 行に出す作成元。PR のチップが同じ PR を出しているときは出さない。 */
	private originToShow(worktree: IParadisWorktree): IParadisWorktreeOrigin | undefined {
		return paradisWorktreeOriginToShow(worktree.origin, this._prStatuses.get(worktree.uri.fsPath)?.number);
	}

	/** 会話から拾った Issue の URL。作成元と同じ Issue は「作成元」のチップが出すので数えない。 */
	private detectedIssueUrls(worktree: IParadisWorktree): readonly string[] {
		return paradisIssueUrlsWithoutOrigin(this.agentStatusStore.getScopeIssueUrls(worktreeStateKeyFor(worktree)), worktree.origin);
	}

	/** 作った Map を引く。まだ無い行 (作成中など) は「メタ無し」= 2段扱い。 */
	private worktreeMetaPresence(worktree: IParadisWorktree): IParadisWorktreeMetaPresence {
		return this._metaPresence.get(worktreeStateKeyFor(worktree)) ?? PARADIS_NO_WORKTREE_META;
	}

	/** 行ごとの presence。updateTree のたびに作り直し、delegate と renderer の両方が引く。 */
	private readonly _metaPresence = new Map<string, IParadisWorktreeMetaPresence>();

	private computeMetaPresence(worktree: IParadisWorktree): IParadisWorktreeMetaPresence {
		if (worktree.missing) {
			return PARADIS_NO_WORKTREE_META;
		}
		const stateKey = worktreeStateKeyFor(worktree);
		const diffStat = this._diffStats.get(worktree.uri.fsPath);
		const noteSummary = this.spaceNotesService.summary(stateKey);
		return {
			pr: this._prStatuses.has(worktree.uri.fsPath),
			origin: this.originToShow(worktree) !== undefined,
			issues: this.detectedIssueUrls(worktree).length > 0,
			diff: !!diffStat && (diffStat.insertions > 0 || diffStat.deletions > 0),
			notes: noteSummary.open > 0,
			promptCache: this.promptCacheChips?.hasScope(stateKey) ?? false,
		};
	}

	private updateTreeIndent(): void {
		const configured = this.configurationService.getValue(TREE_INDENT_CONFIGURATION_KEY);
		this.treeIndent = typeof configured === 'number' ? configured : DEFAULT_TREE_INDENT;
	}

	private togglePin(worktree: IParadisWorktree): void {
		const stateKey = worktreeStateKeyFor(worktree);
		this.worktreeService.setPinned(stateKey, !this.worktreeService.isPinned(stateKey));
	}

	/**
	 * 「色を設定」サブメニュー。12色 + Default を縦並びで出し、現在色にチェックを付ける。
	 * 色ドットは Action の cssClass (paradis-color-*) 経由で media/paradisWorkspaceSwitch.css が
	 * 描画する。HTML コンテキストメニュー (window.menuStyle: custom) のみ色が見える —
	 * ネイティブメニューでは以前と同様に CSS が効かないため色名のみ表示される。
	 */
	private buildColorSubmenuActions(currentColor: string | undefined, setColor: (color: string | undefined) => unknown, swatches = false): IAction[] {
		const swatchClass = swatches ? ' paradis-menu-swatch' : '';
		const colorActions = PARADIS_WORKSPACE_COLORS.map(color => {
			const action = new Action(
				`paradis.workspaceSwitch.color.${color.id}`,
				colorLabel(color.id),
				`paradis-menu-icon paradis-menu-color paradis-color-${color.id}${swatchClass}`,
				true,
				() => setColor(color.id)
			);
			action.checked = currentColor === color.id;
			return action;
		});
		const defaultAction = new Action(
			'paradis.workspaceSwitch.color.default',
			localize('paradis.workspaceSwitch.colorDefault', "既定"),
			`paradis-menu-icon paradis-menu-color paradis-color-default${swatchClass}`,
			true,
			() => setColor(undefined)
		);
		// パレット外の colorId (削済みID等) が残っている場合は Default 側にチェックを置く
		defaultAction.checked = currentColor === undefined ||
			!PARADIS_WORKSPACE_COLORS.some(color => color.id === currentColor);
		// 横一列の丸では区切りを挟まず、既定（破線の丸）を末尾に並べる
		return swatches ? [...colorActions, defaultAction] : [...colorActions, new Separator(), defaultAction];
	}

	/** 色の選び方（HTML のメニューでは丸の横一列、ネイティブのメニューでは名前の縦並びのサブメニュー）。 */
	private buildColorActions(currentColor: string | undefined, setColor: (color: string | undefined) => unknown): IAction[] {
		return hasNativeContextMenu(this.configurationService)
			? [new SubmenuAction(
				'paradis.workspaceSwitch.setColor',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.setColorPick', "色を設定"),
				this.buildColorSubmenuActions(currentColor, setColor)
			)]
			: [...this.buildColorSubmenuActions(currentColor, setColor, true), new Separator()];
	}

	/** 「新しいセクション...」。repositoryId があれば、作ったセクションへそのリポジトリを移す。 */
	private newSectionAction(repositoryId?: string): IAction {
		return new Action(
			'paradis.workspaceSections.new',
			// allow-any-unicode-next-line
			repositoryId === undefined
				// allow-any-unicode-next-line
				? localize('paradis.workspaceSections.newProject', "新しいプロジェクトのセクション...")
				// allow-any-unicode-next-line
				: localize('paradis.workspaceSections.new', "新しいセクション..."),
			'paradis-menu-icon codicon codicon-new-folder',
			true,
			() => this.startSectionRename(undefined, repositoryId)
		);
	}

	/** リポジトリの「セクションへ移動」。各セクション・未分類（今の所属にチェック）と「新しいセクション...」。 */
	private buildMoveToSectionAction(repository: IParadisWorkspaceRepository): SubmenuAction {
		const current = this.sectionsService.sectionOf(repository.id);
		const sections = this.sectionsService.state.sections;
		const targets: IAction[] = sections.map(section => {
			const action = new Action(
				`paradis.workspaceSections.moveTo.${section.id}`,
				section.name,
				undefined,
				true,
				() => this.sectionsService.moveRepositoryToSection(repository.id, section.id)
			);
			action.checked = current === section.id;
			return action;
		});
		if (sections.length > 0) {
			const uncategorized = new Action(
				'paradis.workspaceSections.moveTo.uncategorized',
				STR_UNCATEGORIZED,
				undefined,
				true,
				() => this.sectionsService.moveRepositoryToSection(repository.id, undefined)
			);
			uncategorized.checked = current === undefined;
			targets.push(uncategorized, new Separator());
		}
		targets.push(this.newSectionAction(repository.id));
		return new SubmenuAction(
			'paradis.workspaceSections.moveTo',
			// allow-any-unicode-next-line
			localize('paradis.workspaceSections.moveToProject', "プロジェクトのセクションへ移動"),
			targets
		);
	}

	/** 「スペースのセクションを追加...」。worktree があれば、作ったセクションへそのスペースを移す。 */
	private newSpaceSectionAction(repositoryId: string, worktree?: IParadisWorktree): IAction {
		return new Action(
			'paradis.spaceSections.new',
			worktree
				// allow-any-unicode-next-line
				? localize('paradis.spaceSections.newFromSpace', "新しいセクション...")
				// allow-any-unicode-next-line
				: localize('paradis.spaceSections.new', "スペースのセクションを追加..."),
			'paradis-menu-icon codicon codicon-new-folder',
			true,
			() => this.startSpaceSectionRename(repositoryId, undefined, worktree)
		);
	}

	/** スペースの「スペースのセクションへ移動」。各セクション・セクションなし（今の所属にチェック）と「新しいセクション...」。 */
	private buildMoveToSpaceSectionAction(worktree: IParadisWorktree): SubmenuAction {
		const current = this.spaceSectionsService.sectionOf(worktree);
		const sections = this.spaceSectionsService.sectionsOf(worktree.repositoryId);
		const targets: IAction[] = sections.map(section => {
			const action = new Action(
				`paradis.spaceSections.moveTo.${section.id}`,
				section.name,
				undefined,
				true,
				() => this.spaceSectionsService.moveSpaceToSection(worktree, section.id)
			);
			action.checked = current === section.id;
			return action;
		});
		if (sections.length > 0) {
			const none = new Action(
				'paradis.spaceSections.moveTo.none',
				// allow-any-unicode-next-line
				localize('paradis.spaceSections.none', "セクションなし"),
				undefined,
				true,
				() => this.spaceSectionsService.moveSpaceToSection(worktree, undefined)
			);
			none.checked = current === undefined;
			targets.push(none, new Separator());
		}
		targets.push(this.newSpaceSectionAction(worktree.repositoryId, worktree));
		return new SubmenuAction(
			'paradis.spaceSections.moveTo',
			// allow-any-unicode-next-line
			localize('paradis.spaceSections.moveTo', "スペースのセクションへ移動"),
			targets
		);
	}

	/** スペースのセクションの見出しの右クリックと「…」。 */
	private buildSpaceSectionContextMenuActions(element: ISpaceSectionHeaderElement): IAction[] {
		const section = element.section;
		if (!section) {
			return [];
		}
		const repositoryId = element.ownerRepositoryId;
		const sections = this.spaceSectionsService.sectionsOf(repositoryId);
		const index = sections.findIndex(candidate => candidate.id === section.id);
		return [
			...this.clearWaitActions(element.spaces.filter(space => !space.missing).map(space => worktreeStateKeyFor(space))),
			new Action(
				'paradis.spaceSections.createSpace',
				localize('paradis.workspaceSwitch.createWorktreeContext', "新しいワークツリースペース..."),
				'paradis-menu-icon codicon codicon-add',
				true,
				() => this.createSpaceInSection(element)
			),
			new Separator(),
			new Action(
				'paradis.spaceSections.rename',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSections.rename', "名前を変更"),
				'paradis-menu-icon codicon codicon-edit',
				true,
				() => this.startSpaceSectionRename(repositoryId, section.id)
			),
			...moveActions('paradis.spaceSections.moveUp', 'paradis.spaceSections.moveDown', index > 0, index >= 0 && index < sections.length - 1,
				direction => this.spaceSectionsService.moveSection(repositoryId, section.id, direction)),
			new Separator(),
			this.newSpaceSectionAction(repositoryId),
			new Separator(),
			new Action(
				'paradis.spaceSections.remove',
				// allow-any-unicode-next-line
				localize('paradis.spaceSections.remove', "セクションを削除（中のスペースはセクションなしへ）"),
				'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
				true,
				() => this.spaceSectionsService.removeSection(repositoryId, section.id)
			),
		];
	}

	/** セクションの見出しの右クリックと「…」。未分類は「新しいセクション...」だけ。 */
	private buildSectionContextMenuActions(element: ISectionHeaderElement): IAction[] {
		const section = element.section;
		if (!section) {
			return [this.newSectionAction()];
		}
		const sections = this.sectionsService.state.sections;
		const index = sections.findIndex(candidate => candidate.id === section.id);
		return [
			new Action(
				'paradis.workspaceSections.rename',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSections.rename', "名前を変更"),
				'paradis-menu-icon codicon codicon-edit',
				true,
				() => this.startSectionRename(section.id)
			),
			new Separator(),
			// 色は名前の前の点にだけ使う（左端の線はプロジェクトの色のまま、Q601-3）
			...this.buildColorActions(section.color, color => this.sectionsService.setSectionColor(section.id, color)),
			...moveActions('paradis.workspaceSections.moveUp', 'paradis.workspaceSections.moveDown', index > 0, index >= 0 && index < sections.length - 1,
				direction => this.sectionsService.moveSection(section.id, direction)),
			new Separator(),
			this.newSectionAction(),
			new Separator(),
			new Action(
				'paradis.workspaceSections.remove',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSections.remove', "セクションを削除（中のプロジェクトは未分類へ）"),
				'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
				true,
				() => this.sectionsService.removeSection(section.id)
			),
		];
	}

	/**
	 * 「要対応を消す」。許可待ち・質問中のペインがあるときだけ出す（点・見出しの数と同じ数え方）。作業中・完了は
	 * エージェントの動きから決まるので触らない。実体は electron-browser 層のコマンド（web ビルドでは登録されず出さない）。
	 */
	private clearWaitActions(stateKeys: readonly string[]): IAction[] {
		const tokens = stateKeys.flatMap(stateKey => this.agentStatusStore.getScopeWaitTokens?.(stateKey) ?? []);
		if (tokens.length === 0 || CommandsRegistry.getCommand(PARADIS_CLEAR_AGENT_WAIT_COMMAND_ID) === undefined) {
			return [];
		}
		return [
			new Action(
				'paradis.workspaceSwitch.clearAgentWait',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.clearAgentWait', "要対応を消す"),
				`paradis-menu-icon ${ThemeIcon.asClassName(Codicon.bellSlash)}`,
				true,
				() => this.commandService.executeCommand(PARADIS_CLEAR_AGENT_WAIT_COMMAND_ID, tokens)
			),
			new Separator(),
		];
	}

	private buildRepositoryContextMenuActions(repository: IParadisWorkspaceRepository): IAction[] {
		return [
			...this.clearWaitActions([...this.liveSpacesOf(repository)].map(space => space.stateKey)),
			new Action(
				'paradis.workspaceSwitch.createWorktreeContext',
				localize('paradis.workspaceSwitch.createWorktreeContext', "新しいワークツリースペース..."),
				'paradis-menu-icon codicon codicon-add',
				true,
				// コマンド実体は electron-browser 層 (paradisCreateWorktree.contribution.ts)。
				// browser 層のこのビューからは ID 経由で呼ぶ (web ビルドでは未登録のため no-op)
				() => this.commandService.executeCommand('paradis.workspaceSwitch.createWorktree', repository.id)
			),
			new Separator(),
			// 色選択。HTML のメニュー（window.menuStyle: custom）では先頭に色の丸を横一列に並べ（Q575-8 案b、
			// paradisWorkspaceSwitch.css の .paradis-menu-swatch）、ネイティブのメニューでは丸を描けないので
			// 今までどおり色の名前の縦並びのサブメニュー (buildColorSubmenuActions 参照) にする
			...this.buildColorActions(repository.color, color => this.workspaceSwitchService.setRepositoryColor(repository.id, color)),
			new Action(
				'paradis.workspaceSwitch.rename',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.renameContext', "名前を変更..."),
				'paradis-menu-icon codicon codicon-edit',
				true,
				() => this.promptRename(repository)
			),
			// ドラッグの代わりにキーボードでも移せるように、所属先をここでも選べる
			this.buildMoveToSectionAction(repository),
			this.newSpaceSectionAction(repository.id),
			new Separator(),
			// 上へ・下へは同じセクションの中だけで動かす（境目を越えると台帳だけが動いて見た目が変わらない）
			...moveActions('paradis.workspaceSwitch.repository.moveUp', 'paradis.workspaceSwitch.repository.moveDown',
				this.sectionsService.canMoveRepositoryWithinSection(repository.id, -1), this.sectionsService.canMoveRepositoryWithinSection(repository.id, 1),
				direction => this.sectionsService.moveRepositoryWithinSection(repository.id, direction)),
			new Separator(),
			new Action(
				'paradis.workspaceSwitch.reveal',
				revealLabel(),
				'paradis-menu-icon codicon codicon-folder-opened',
				true,
				() => this.commandService.executeCommand('revealFileInOS', repository.uri)
			),
			new Action(
				'paradis.workspaceSwitch.copyPath',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.copyPath', "パスのコピー"),
				'paradis-menu-icon codicon codicon-link',
				true,
				() => this.clipboardService.writeText(repository.uri.fsPath)
			),
			new Separator(),
			new Action(
				'paradis.workspaceSwitch.configureLifecycleScripts',
				localize('paradis.workspaceSwitch.configureLifecycleScriptsContext', "Setup / Teardown スクリプト..."),
				'paradis-menu-icon codicon codicon-tools',
				true,
				// コマンド実体は electron-browser 層 (paradisCreateWorktree.contribution.ts)。
				// browser 層のこのビューからは ID 経由で呼ぶ (web ビルドでは未登録のため no-op)
				() => this.commandService.executeCommand('paradis.workspaceSwitch.configureLifecycleScripts', repository.id)
			),
			// ワークツリーの削除で残したブランチと、古い依存・ビルド出力の掃除（Orca W3 の G-07）。コマンド実体は electron-browser 層
			new Action(
				'paradis.workspaceSwitch.reviewKeptBranches',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.reviewKeptBranchesContext', "残したブランチを確かめる..."),
				'paradis-menu-icon codicon codicon-git-branch',
				true,
				() => this.commandService.executeCommand('paradis.workspaceSwitch.reviewKeptBranches', repository.id)
			),
			new Action(
				'paradis.workspaceSwitch.cleanGeneratedOutputs',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.cleanGeneratedOutputsContext', "古い依存とビルド出力を掃除..."),
				'paradis-menu-icon codicon codicon-clear-all',
				true,
				() => this.commandService.executeCommand('paradis.workspaceSwitch.cleanGeneratedOutputs', repository.id)
			),
			new Separator(),
			new Action(
				'paradis.workspaceSwitch.removeFromList',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.removeContext', "リストから削除"),
				'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
				true,
				() => this.workspaceSwitchService.removeRepository(
					repository.id,
					this.worktreeService.getKnownWorktreeStateKeys(repository.id)
				).catch(error => this.notificationService.error(error))
			)
		];
	}


	/**
	 * 「表示する情報」サブメニュー (案E のメタ段の設定)。上半分が各情報の表示/非表示、
	 * 下半分が情報ごとの並び順・寄せ方。VS Code のメニューは SubmenuAction にチェック状態を
	 * 持てないため、トグルは平のアクション (checked) で並べ、並び順と寄せだけを情報ごとの
	 * サブメニューへ1段下げている。既存のリポジトリ行「色を設定」と同じ作り。
	 */
	private buildRowMetaSubmenuAction(): SubmenuAction {
		const entries = this.rowMeta;
		const setEntries = (next: readonly IParadisWorktreeMetaEntry[]) =>
			this.configurationService.updateValue(PARADIS_WORKTREE_ROW_META_SETTING_ID, next);

		const toggles: IAction[] = entries.map(entry => {
			const action = new Action(
				`paradis.workspaceSwitch.rowMeta.toggle.${entry.id}`,
				paradisWorktreeMetaLabel(entry.id),
				undefined,
				true,
				() => setEntries(paradisSetWorktreeMetaVisible(entries, entry.id, !entry.visible))
			);
			action.checked = entry.visible;
			return action;
		});

		const arrangements: IAction[] = entries.map((entry, index) => {
			const left = new Action(
				`paradis.workspaceSwitch.rowMeta.align.left.${entry.id}`,
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.rowMeta.alignLeft', "左に寄せる"),
				undefined,
				true,
				() => setEntries(paradisSetWorktreeMetaAlign(entries, entry.id, 'left'))
			);
			left.checked = entry.align === 'left';
			const right = new Action(
				`paradis.workspaceSwitch.rowMeta.align.right.${entry.id}`,
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.rowMeta.alignRight', "右に寄せる"),
				undefined,
				true,
				() => setEntries(paradisSetWorktreeMetaAlign(entries, entry.id, 'right'))
			);
			right.checked = entry.align === 'right';
			return new SubmenuAction(
				`paradis.workspaceSwitch.rowMeta.arrange.${entry.id}`,
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.rowMeta.arrange', "{0}の並び", paradisWorktreeMetaLabel(entry.id)),
				[
					// 動かせるのは同じ寄せの中だけ。押しても見た目が変わらない状態では出さない
					...moveActions(`paradis.workspaceSwitch.rowMeta.moveUp.${entry.id}`, `paradis.workspaceSwitch.rowMeta.moveDown.${entry.id}`,
						paradisCanMoveWorktreeMeta(entries, entry.id, -1), paradisCanMoveWorktreeMeta(entries, entry.id, 1),
						direction => setEntries(paradisMoveWorktreeMeta(entries, entry.id, direction))),
					new Separator(),
					left,
					right
				]
			);
		});

		return new SubmenuAction(
			'paradis.workspaceSwitch.rowMeta',
			// allow-any-unicode-next-line
			localize('paradis.workspaceSwitch.rowMetaMenu', "表示する情報"),
			[
				...toggles,
				new Separator(),
				...arrangements,
				new Separator(),
				new Action(
					'paradis.workspaceSwitch.rowMeta.reset',
					// allow-any-unicode-next-line
					localize('paradis.workspaceSwitch.rowMetaReset', "既定に戻す"),
					'paradis-menu-icon codicon codicon-discard',
					// 設定を消して既定へ戻す (すべて非表示にした状態からも必ずここで戻れる)
					true,
					() => this.configurationService.updateValue(PARADIS_WORKTREE_ROW_META_SETTING_ID, undefined)
				)
			]
		);
	}

	private buildWorktreeContextMenuActions(worktree: IParadisWorktree): IAction[] {
		const pinned = this.worktreeService.isPinned(worktreeStateKeyFor(worktree));
		const actions: IAction[] = [
			// UI キット（Q600）: 表示名・リンクした作業・メモをまとめた「スペースの詳細」
			new Action(
				'paradis.workspaceSwitch.worktree.details',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.worktreeDetailsContext', "詳細..."),
				`paradis-menu-icon ${ThemeIcon.asClassName(Codicon.info)}`,
				true,
				() => this.openSpaceDetails(worktree)
			),
			new Separator(),
			...(worktree.missing ? [] : this.clearWaitActions([worktreeStateKeyFor(worktree)])),
			new Action(
				'paradis.workspaceSwitch.worktree.togglePin',
				pinned
					// allow-any-unicode-next-line
					? localize('paradis.workspaceSwitch.unpinContext', "ピン留めを解除")
					// allow-any-unicode-next-line
					: localize('paradis.workspaceSwitch.pinContext', "ピン留め"),
				`paradis-menu-icon ${ThemeIcon.asClassName(pinned ? Codicon.pinned : Codicon.pin)}`,
				// 実体が消えた (missing) 行でもピンは外せるようにする。外せないと、リストから
				// 消すまでピン留めが残り続けてしまう
				true,
				() => this.togglePin(worktree)
			),
			new Separator(),
			new Action(
				'paradis.workspaceSwitch.worktree.copyBranchName',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.copyBranchName', "ブランチ名をコピー"),
				'paradis-menu-icon codicon codicon-git-branch',
				!!worktree.branch,
				() => this.clipboardService.writeText(worktree.branch ?? '')
			),
			new Action(
				'paradis.workspaceSwitch.worktree.copyPath',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.copyPath', "パスのコピー"),
				'paradis-menu-icon codicon codicon-link',
				true,
				() => this.clipboardService.writeText(worktree.uri.fsPath)
			),
			new Action(
				'paradis.workspaceSwitch.worktree.reveal',
				revealLabel(),
				'paradis-menu-icon codicon codicon-folder-opened',
				!worktree.missing,
				() => this.commandService.executeCommand('revealFileInOS', worktree.uri)
			),
			new Separator(),
			// リポジトリの行と同じ。スクリプトはリポジトリ単位 (.paracode.json) なので、行の持ち主のリポジトリを開く
			new Action(
				'paradis.workspaceSwitch.worktree.configureLifecycleScripts',
				localize('paradis.workspaceSwitch.configureLifecycleScriptsContext', "Setup / Teardown スクリプト..."),
				'paradis-menu-icon codicon codicon-tools',
				true,
				() => this.commandService.executeCommand('paradis.workspaceSwitch.configureLifecycleScripts', worktree.repositoryId)
			)
		];

		// main checkout (リポジトリ本体) は並び替え・削除の対象外。常に先頭固定で、
		// 削除相当の操作はリポジトリ行側の「Remove from List」で行う
		if (worktree.isMainCheckout) {
			return [...actions, new Separator(), this.buildRowMetaSubmenuAction()];
		}

		actions.push(
			new Separator(),
			new Action(
				'paradis.workspaceSwitch.worktree.rename',
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.worktreeRenameContext', "名前を変更..."),
				'paradis-menu-icon codicon codicon-edit',
				!worktree.missing,
				() => this.promptRenameWorktree(worktree)
			),
			// ドラッグの代わりにキーボードでも移せるように、スペースのセクションをここでも選べる
			this.buildMoveToSpaceSectionAction(worktree),
			// 行の見え方の設定。取り消せない操作 (削除) より上に置く
			this.buildRowMetaSubmenuAction()
		);

		// 折りたたみ中の控え行から並び替えても、動いた結果はリポジトリを開くまで見えない。
		// 何も起きていないように見えるので、控え行では並び替えを出さない
		if (!isPinnedKeep(worktree)) {
			actions.push(
				new Separator(),
				// 上へ・下へは同じ所属（同じセクション・セクションなし）の中だけで動かす（境目を越えると並びの台帳だけが動いて見た目が変わらない）
				...moveActions('paradis.workspaceSwitch.worktree.moveUp', 'paradis.workspaceSwitch.worktree.moveDown',
					this.spaceSectionsService.canMoveSpaceWithinSection(worktree, -1), this.spaceSectionsService.canMoveSpaceWithinSection(worktree, 1),
					direction => this.spaceSectionsService.moveSpaceWithinSection(worktree, direction))
			);
		}

		if (worktree.missing) {
			actions.push(new Separator());
			if (worktree.leftoverFolder) {
				// 途中で止まった削除の残骸のフォルダー。削除コマンドが同じ確認・安全の判定を通して消す。
				actions.push(new Action(
					'paradis.workspaceSwitch.worktree.removeLeftoverFolder',
					// allow-any-unicode-next-line
					localize('paradis.workspaceSwitch.removeLeftoverFolderContext', "残ったフォルダーを削除"),
					'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
					true,
					() => this.commandService.executeCommand('paradis.workspaceSwitch.removeWorktree', worktree)
				));
			}
			actions.push(
				new Action(
					'paradis.workspaceSwitch.worktree.removeFromList',
					// allow-any-unicode-next-line
					localize('paradis.workspaceSwitch.removeContext', "リストから削除"),
					'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
					true,
					async () => this.worktreeService.removeKnownWorktree(worktree)
				)
			);
		} else {
			actions.push(
				new Separator(),
				new Action(
					'paradis.workspaceSwitch.worktree.remove',
					// allow-any-unicode-next-line
					localize('paradis.workspaceSwitch.worktreeRemoveContext', "ワークツリーを削除"),
					'paradis-menu-icon codicon codicon-trash paradis-menu-danger',
					true,
					// コマンド実体は electron-browser 層 (paradisCreateWorktree.contribution.ts)。
					// browser 層のこのビューからは ID 経由で呼ぶ (web ビルドでは未登録のため no-op)
					() => this.commandService.executeCommand('paradis.workspaceSwitch.removeWorktree', worktree)
				)
			);
		}

		return actions;
	}

	private async promptRename(repository: IParadisWorkspaceRepository): Promise<void> {
		const name = await this.promptName(repository.name, localize('paradis.workspaceSwitch.renamePrompt', "このリポジトリの新しい名前を入力してください"));
		if (name !== undefined) {
			await this.workspaceSwitchService.renameRepository(repository.id, name);
		}
	}

	/** 名前を変える入力欄。今の名前を全選択で出し、空でない入力を前後の空白を除いて返す (取り消しは undefined)。 */
	private async promptName(current: string, prompt: string): Promise<string | undefined> {
		const name = await this.quickInputService.input({
			value: current,
			valueSelection: [0, current.length],
			prompt,
			validateInput: async value => value.trim()
				? undefined
				: localize('paradis.workspaceSwitch.renameEmpty', "名前を空にすることはできません")
		});
		return name !== undefined && name.trim() ? name.trim() : undefined;
	}

	/**
	 * worktree の表示名を変更する。専用の rename API は用意せず、既存の
	 * addKnownWorktree (同一 path があれば name を上書きする実装) をそのまま使う
	 * (paradisWorktreeService.ts 参照)。main checkout (isMainCheckout) はこの
	 * 台帳の管理外の合成エントリのため対象外 (呼び出し元でメニュー自体を出さない)。
	 */
	private openSpaceDetails(worktree: IParadisWorktree): void {
		const stateKey = worktreeStateKeyFor(worktree);
		this.instantiationService.createInstance(ParadisSpaceDetailsDialog, {
			worktree,
			stateKey,
			pullRequest: worktree.missing ? undefined : this._prStatuses.get(worktree.uri.fsPath),
			issues: (worktree.missing ? [] : this.agentStatusStore.getScopeIssueUrls(stateKey)).map(url => ({ url, status: this._issueStatuses.get(url) })),
		});
	}

	private async promptRenameWorktree(worktree: IParadisWorktree): Promise<void> {
		const name = await this.promptName(worktree.name, localize('paradis.workspaceSwitch.worktreeRenamePrompt', "このワークツリーの新しい名前を入力してください"));
		if (name !== undefined) {
			this.worktreeService.addKnownWorktree({ ...worktree, name });
		}
	}
}
