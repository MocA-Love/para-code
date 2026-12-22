/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import './media/paradisSessionResume.css';
import * as dom from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { getBaseLayerHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate2.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorMarkdownCodeBlockRenderer } from '../../../../editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { paradisButtonClasses } from '../../../browser/paradisButton.js';
import { ParadisCheck } from '../../../browser/paradisCheck.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { PARADIS_MODAL_COMPACT_CLASS, paradisModalClasses, ParadisModalSize, renderParadisModalHead } from '../../../browser/paradisModal.js';
import '../../../browser/media/paradisSegmented.css';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { IChatOutputRendererService } from '../../../../workbench/contrib/chat/browser/chatOutputItemRenderer.js';
import { ParadisSessionIndexController } from '../../agentActivity/electron-browser/paradisSessionIndexController.js';
import { ParadisModalFocus } from '../../paradisSettings/browser/paradisModalFocus.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisWorkspaceSwitchService, IParadisWorktreeService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisResumeMessage, IParadisResumePreview, IParadisResumeSearchResult, IParadisResumeSession, ParadisResumeAgent, paradisResumeAgentLabel, paradisResumeCanBypassPermissions, paradisResumeModelLabel } from '../common/paradisSessionResume.js';
import {
	IParadisResumeListOptions,
	PARADIS_RESUME_LIST_OPTIONS_STORAGE_KEY,
	ParadisResumeGrouping,
	ParadisResumeSortOrder,
	paradisGroupResumeSessions,
	paradisParseResumeListOptions,
	paradisResumeGroupLabel,
	paradisResumeSortLabel,
	paradisSortResumeSessions,
} from '../common/paradisSessionResumeListOptions.js';
import { appendParadisAgentLogoSvg } from '../../limitsMonitor/electron-browser/paradisLimitsLogos.js';
import { IParadisResumeSpaceWithUri, ParadisSessionResumeClient } from './paradisSessionResumeClient.js';
import { IParadisSessionResumeEditorOptions, paradisSessionResumeEditorActionOptions } from './paradisSessionResumeOrchestration.js';
import { paradisLastResumeList, paradisRememberResumeList } from './paradisSessionResumeLastList.js';
import { paradisCollectResumeSpaces, paradisLaunchResumeSession, paradisResumeSpaceMissingMessage } from './paradisSessionResumeLaunch.js';
import { paradisResumeSessionGoneMessage } from './paradisSessionResumeBatch.js';
import { ParadisSessionResumeMultiSelect } from './paradisSessionResumeMultiSelect.js';
import { ParadisSessionResumeOpenSessions } from './paradisSessionResumeOpenSessions.js';
import { ParadisSessionResumeRefreshController } from './paradisSessionResumeRefreshController.js';
import { ParadisSessionResumeRowMenu } from './paradisSessionResumeRowMenu.js';
import { paradisSearchResumeSessions } from './paradisSessionResumeSearch.js';

const $ = dom.$;
// allow-any-unicode-next-line
const STR_DIALOG_TITLE = localize('paradis.sessionResume.dialogTitle', "セッション履歴");
// allow-any-unicode-next-line
const STR_DIALOG_CLOSE = localize('paradis.sessionResume.dialogClose', "閉じる");
type AgentFilter = 'all' | ParadisResumeAgent;
type PeriodFilter = 'all' | 'day' | 'week' | 'month';
const SPACE_FILTER_PREFIX = 'space:';
/** 再開の直前に取り直さずに使ってよい、一覧の古さ（中央のパレットの「履歴」と同じ）。 */
const FRESH_LIST_MS = 30_000;
/** 再開の直前に、一覧の取り直しを待つ上限（SSH 先が答えないときに、手元の会話の再開まで止めない）。 */
const CONFIRM_LIMIT_MS = 5_000;

/** 同時に2枚出さないための、いま開いているダイアログ。 */
let activeDialog: ParadisSessionResumeDialog | undefined;

/** {@link paradisOpenSessionResumeDialog} の指定。 */
export interface IParadisSessionResumeDialogOptions {
	/** 開いたときに選んでおく会話（中央のパレットの「履歴」から開くとき）。一覧に無ければ先頭を選ぶ。 */
	readonly select?: IParadisSessionResumeSelection;
}

/** 選ぶ会話。`catalogId`（会話ログの場所から作る）があればそれで合わせ、無ければエージェントと ID で合わせる。 */
export interface IParadisSessionResumeSelection {
	readonly agent: ParadisResumeAgent;
	readonly id: string;
	readonly catalogId?: string;
}

/** セッション履歴を開く。既に開いていればそれを前面に出すだけ（会話の指定があれば、その会話を選ぶ）。 */
export function paradisOpenSessionResumeDialog(instantiationService: IInstantiationService, options?: IParadisSessionResumeDialogOptions): void {
	if (activeDialog) {
		// 会話を選べたらその行にフォーカスがある（Enter で再開できる）。選べなければ検索欄へ
		if (!options?.select || !activeDialog.select(options.select)) {
			activeDialog.focus();
		}
		return;
	}
	activeDialog = instantiationService.createInstance(ParadisSessionResumeDialog, options);
}

export class ParadisSessionResumeDialog extends Disposable {

	private readonly backdrop: HTMLElement;
	private readonly modal: HTMLElement;
	// 「!:」の欄は、constructor が呼ぶ buildContent（と、そこから呼ぶ renderListBar）で必ず代入する
	private root!: HTMLElement;
	private list!: HTMLElement;
	/** 一覧の行（描いた順）。↑↓ で隣の行へ移るときに使う。 */
	private readonly rowElements: HTMLElement[] = [];
	/** グループの見出し（summary）と行を一覧の並びのまま持つ（↑↓ の移動先）。 */
	private readonly listItems: HTMLElement[] = [];
	private readonly groupElements: { readonly key: string; readonly details: HTMLDetailsElement; readonly summary: HTMLElement }[] = [];
	private transcript: HTMLElement | undefined;
	private detail!: HTMLElement;
	private searchInput!: HTMLInputElement;
	/** 左フィルタナビの項目(ボタン化した旧 select)。render() から updateRailSelection() 経由で aria-pressed と件数を同期する(初回ローディング中のプレースホルダ表示時は未同期)。 */
	private readonly agentNavButtons = new Map<AgentFilter, { button: HTMLButtonElement; count: HTMLElement }>();
	private spaceNavCurrent!: { button: HTMLButtonElement; count: HTMLElement };
	private spaceNavAll!: { button: HTMLButtonElement; count: HTMLElement };
	/** 一覧上部のツールバー（並び・グループ・空を隠す・全文索引の状態）。 */
	private listBar!: HTMLElement;
	/** 行メニューの操作結果を出す、ダイアログ内の一時的な表示。 */
	private inlineMessage: HTMLElement | undefined;
	private readonly inlineMessageTimer = this._register(new MutableDisposable());
	/** 一覧上部に出す全文索引の状態。索引の状態が変わったときは、この要素だけを書き換える。 */
	private indexStatus!: HTMLElement;
	private listOptions: IParadisResumeListOptions;
	private readonly indexController: ParadisSessionIndexController;
	private readonly rowMenu: ParadisSessionResumeRowMenu;
	/** 今の一覧が、アーカイブ済みも含めて取ったものか。 */
	private listedArchived = false;
	/** 複数選んでまとめて再開する部分。 */
	private readonly multiSelect: ParadisSessionResumeMultiSelect;
	private railSpaceTree!: HTMLElement;
	private readonly spaceNavButtons = new Map<string, { button: HTMLButtonElement; count: HTMLElement }>();
	/** ワークツリーを展開しているリポジトリの stateKey。updateSpaceNavOptions() は refresh() のたびに
	 * ツリーを作り直す(DOMのクラスだけでは状態が消える)ため、開閉状態はここに持って復元する。 */
	private readonly expandedRepositories = new Set<string>();
	/** 利用者が開いた「他のスペース」のグループ（spaceStateKey）。render() は一覧を作り直すので、開閉はここに持って復元する。 */
	private readonly expandedOtherSpaces = new Set<string>();
	private readonly periodNavButtons = new Map<PeriodFilter, { button: HTMLButtonElement; count: HTMLElement }>();
	private railSummary!: HTMLElement;
	private archivedInput!: ParadisCheck;
	/** 更新ボタン（見出しの帯の 1 つ）。読み込み中は loading の印を付ける。 */
	private readonly refreshButton: HTMLButtonElement;
	/** 狭い幅で折りたたんだ左ナビを出し入れするトグル。広い幅では CSS で隠れる。 */
	private railToggleButton!: HTMLButtonElement;
	/** 一覧の行の分。会話の欄（{@link detailDisposables}）とは別に作り直す。 */
	private readonly listDisposables = this._register(new DisposableStore());
	private readonly detailDisposables = this._register(new DisposableStore());
	private readonly searchScheduler = this._register(new RunOnceScheduler(() => this.searchTranscripts(), 250));
	private readonly client: ParadisSessionResumeClient;
	private spaces: readonly IParadisResumeSpaceWithUri[] = [];
	private sessions: readonly IParadisResumeSession[] = [];
	private selected: IParadisResumeSession | undefined;
	private previewMessages: readonly IParadisResumeMessage[] | undefined;
	private previewTruncated = false;
	private loading = false;
	private previewLoading = false;
	/** 前の一覧の会話を読めなかった（一覧の取り直しが済んだら読み直す）。 */
	private previewRetry = false;
	/** 一覧を最後に取れた時刻。開いた直後に出す前の一覧のままなら undefined。 */
	private listedAt: number | undefined;
	private refreshing: Promise<void> | undefined;
	private previewSequence = 0;
	private query = '';
	private searchMatches: ReadonlyMap<string, IParadisResumeSearchResult> | undefined;
	private searchSequence = 0;
	private renderSequence = 0;
	private currentSearchMatchIndex = 0;
	private renderedSearchMatches: HTMLElement[] = [];
	private agentFilter: AgentFilter = 'all';
	private spaceFilter = 'all';
	private periodFilter: PeriodFilter = 'all';
	private readonly resumingCatalogIds = new Set<string>();
	private readonly markdownCodeBlockRenderer: EditorMarkdownCodeBlockRenderer;
	private readonly refreshController: ParadisSessionResumeRefreshController;
	/** 一覧が届いたら選ぶ会話（パレットから開いたとき）。選んだら外す。 */
	private pendingSelection: IParadisSessionResumeSelection | undefined;

	constructor(
		options: IParadisSessionResumeDialogOptions | undefined,
		@ILayoutService layoutService: ILayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@INotificationService private readonly notificationService: INotificationService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
		@IChatOutputRendererService private readonly chatOutputRendererService: IChatOutputRendererService,
		@IStorageService private readonly storageService: IStorageService,
		@IDialogService private readonly dialogService: IDialogService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this.pendingSelection = options?.select;
		this.client = instantiationService.createInstance(ParadisSessionResumeClient);
		this.listOptions = paradisParseResumeListOptions(this.storageService.get(PARADIS_RESUME_LIST_OPTIONS_STORAGE_KEY, StorageScope.APPLICATION));
		this.indexController = this._register(instantiationService.createInstance(ParadisSessionIndexController));
		this.rowMenu = instantiationService.createInstance(ParadisSessionResumeRowMenu, this.client, (message: string, severity: 'info' | 'error') => this.showInlineMessage(message, severity));
		this.multiSelect = this._register(instantiationService.createInstance(ParadisSessionResumeMultiSelect, {
			client: this.client,
			openSessions: this._register(instantiationService.createInstance(ParadisSessionResumeOpenSessions)),
			spaces: () => this.spaces,
			listed: () => this.sessionsOf(this.rowElements),
			visible: () => this.sessionsOf(this.visibleRows()),
			previewed: () => this.selected,
			preview: (session: IParadisResumeSession) => {
				const row = this.rowElements.find(candidate => candidate.dataset.catalogId === session.catalogId);
				if (row) {
					this.selectRow(row);
				}
			},
			freshen: () => this.freshen(),
			current: (session: IParadisResumeSession) => this.currentSession(session) ?? (this.isHiddenArchive(session) ? session : undefined),
			busy: () => this.resumingCatalogIds.size > 0,
			showMessage: (message: string, severity: 'info' | 'error') => this.showInlineMessage(message, severity),
			close: () => this.close(),
		}));
		this._register(this.indexController.onDidChange(() => {
			// ツールバーは作り直さず、状態の表示だけを書き換える（開いている select やフォーカスを奪わない）。
			this.indexController.renderStatus(this.indexStatus);
			if (this.query) {
				this.searchScheduler.schedule();
			}
		}));
		this.markdownCodeBlockRenderer = instantiationService.createInstance(EditorMarkdownCodeBlockRenderer);
		this.refreshController = this._register(new ParadisSessionResumeRefreshController(() => this.refreshing = this.refresh()));
		this.refreshController.start();
		this._register(this.workspaceSwitchService.onDidSwitchScope(() => this.refreshController.invalidate()));
		this._register(this.workspaceSwitchService.onDidChangeRepositories(() => this.refreshController.invalidate()));
		this._register(this.worktreeService.onDidChangeWorktrees(() => this.refreshController.invalidate()));

		// ダイアログの殻。寸法は media/paradisSessionResume.css 側で指定する（3カラムの最小 936px を
		// 満たす幅を既定にし、狭い画面では 94vw/92vh で頭打ちにして段階的に畳む）。
		this.backdrop = $('.paradis-session-resume-backdrop.paradis-modal-backdrop');
		this.modal = dom.append(this.backdrop, $('.paradis-session-resume-modal'));
		// UI キットの段 4（Q600）: 箱は L 段（寸法・面・角丸・影は paradisModal.css）、見出しは 52 の帯
		this.modal.classList.add(...paradisModalClasses(ParadisModalSize.Large));
		this.modal.tabIndex = -1;
		this.modal.setAttribute('role', 'dialog');
		this.modal.setAttribute('aria-modal', 'true');
		this.modal.setAttribute('aria-label', STR_DIALOG_TITLE);

		const head = renderParadisModalHead(this.modal, STR_DIALOG_TITLE);
		head.element.classList.add('paradis-session-resume-modal-header');
		// 「履歴を更新」は見出しの帯の素のボタン（以前は左の列の下と検索欄の横の 2 か所）
		this.refreshButton = this.createRefreshButton(head.actions, localize('paradis.sessionResume.refreshShort', "履歴を更新"));
		this.refreshButton.classList.remove('paradis-focus-ring-inset');
		this.refreshButton.classList.add(...paradisButtonClasses('ghost', true), PARADIS_MODAL_COMPACT_CLASS);
		const closeBtn = dom.append(head.actions, $('button.paradis-session-resume-modal-close')) as HTMLButtonElement;
		closeBtn.classList.add(...paradisButtonClasses('icon'));
		closeBtn.type = 'button';
		closeBtn.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.close)}`));
		closeBtn.setAttribute('aria-label', STR_DIALOG_CLOSE);
		this._register(dom.addDisposableListener(closeBtn, dom.EventType.CLICK, () => this.close()));

		// 前に取れた一覧があれば、取り直しを待たずに出す
		this.spaces = paradisCollectResumeSpaces(this.workspaceSwitchService, this.worktreeService);
		this.sessions = paradisLastResumeList(this.client, this.spaces);
		this.selected = this.filteredSessions()[0];
		this.buildContent(this.modal);

		// 背景クリックで閉じる
		this._register(dom.addDisposableListener(this.backdrop, dom.EventType.MOUSE_DOWN, e => {
			if (e.target === this.backdrop) {
				this.close();
			}
		}));

		layoutService.activeContainer.appendChild(this.backdrop);
		// fork のモーダルと同じフォーカスの扱い（閉じたら開く前の場所へ戻す・描き直しで外れたら戻す・別のモーダルが開いたら閉じる）。
		// 中へフォーカスを移す前に作る（開く前の場所を覚えるため）。Escape は、検索欄に入力があるときは
		// 「検索語を消す」を優先する（通知設定ダイアログと同じ約束）
		this._register(new ParadisModalFocus({
			backdrop: this.backdrop,
			modal: this.modal,
			onEscape: () => {
				if (this.searchInput.value.length > 0) {
					this.searchInput.value = '';
					this.onSearchInput();
					return;
				}
				if (this.multiSelect.onEscape()) {
					return;
				}
				this.close();
			},
			close: () => this.close(),
		}));
		this.refreshController.setVisible(true);
		void this.refreshController.requestImmediate();
		this.focus();
		const opened = this.selected;
		if (opened && !(this.pendingSelection && this.select(this.pendingSelection) && this.selected !== opened)) {
			void this.loadPreview(opened);
		}
	}

	/**
	 * 会話を選び、その行へフォーカスを移す（Enter で再開できるように）。選べたら true。一覧がまだ無ければ、届いたときに
	 * 選ぶ。絞り込み（エージェント・スペース・期間・検索）で隠れているときは、絞り込みを外して見せる。ただし一覧が届くのを
	 * 待つ間に利用者が検索欄に打ち始めていたら（`afterLoad`）、打った文字と絞り込みとフォーカスには触れず、見えているときだけ選ぶ。
	 */
	select(target: IParadisSessionResumeSelection, afterLoad = false): boolean {
		const session = (target.catalogId !== undefined ? this.sessions.find(candidate => candidate.catalogId === target.catalogId) : undefined)
			?? this.sessions.find(candidate => candidate.agent === target.agent && candidate.id === target.id);
		if (!session) {
			// 一覧がまだ届いていなければ、届いたときに選ぶ（届いた一覧に無ければ先頭のまま）
			this.pendingSelection = this.loading || this.sessions.length === 0 ? target : undefined;
			return false;
		}
		this.pendingSelection = undefined;
		const userTyping = afterLoad && this.searchInput.value.length > 0;
		if (!this.filteredSessions().some(candidate => candidate.catalogId === session.catalogId)) {
			if (userTyping) {
				return false;
			}
			this.agentFilter = 'all';
			this.spaceFilter = 'all';
			this.periodFilter = 'all';
			if (this.searchInput.value.length > 0) {
				this.searchInput.value = '';
				this.onSearchInput();
			}
		}
		if (this.selected?.catalogId !== session.catalogId) {
			this.selected = session;
			this.previewMessages = undefined;
			this.previewTruncated = false;
			void this.loadPreview(session);
		}
		this.render();
		const row = this.rowElements.find(candidate => candidate.dataset.catalogId === session.catalogId);
		if (!row) {
			return false;
		}
		// 閉じたグループ（他のスペース）の中なら開く
		const details = row.closest('details');
		if (details && !details.open) {
			details.open = true;
		}
		if (!userTyping) {
			row.focus();
		}
		row.scrollIntoView({ block: 'nearest' });
		return true;
	}

	/** 検索欄の内容を取り込んで再描画する。Escape による消去からも同じ経路を通す。 */
	private onSearchInput(): void {
		this.query = this.searchInput.value.trim().toLocaleLowerCase();
		this.searchMatches = undefined;
		this.currentSearchMatchIndex = 0;
		this.searchScheduler.schedule();
		this.render();
	}

	/**
	 * 行メニューの操作結果（コピーした、見つからない、失敗した）をダイアログの中に数秒出す。
	 */
	private showInlineMessage(message: string, severity: 'info' | 'error'): void {
		if (this._store.isDisposed) {
			return;
		}
		this.inlineMessage ??= dom.append(this.modal, $('.paradis-session-resume-inline-message'));
		this.inlineMessage.textContent = message;
		this.inlineMessage.setAttribute('role', severity === 'error' ? 'alert' : 'status');
		this.inlineMessage.classList.toggle('error', severity === 'error');
		this.inlineMessage.classList.add('visible');
		const handle = setTimeout(() => this.inlineMessage?.classList.remove('visible'), severity === 'error' ? 8000 : 3000);
		this.inlineMessageTimer.value = toDisposable(() => clearTimeout(handle));
	}

	/** 既に開いているダイアログを前面へ。入力位置も戻す。 */
	focus(): void {
		this.searchInput.focus();
	}

	close(): void {
		this.dispose();
	}

	override dispose(): void {
		if (activeDialog === this) {
			activeDialog = undefined;
		}
		this.backdrop.remove();
		super.dispose();
	}

	private buildContent(parent: HTMLElement): void {
		this.root = dom.append(parent, $('.paradis-session-resume'));
		const content = dom.append(this.root, $('.paradis-session-resume-content'));

		// 左カラム: フィルタナビ(旧 toolbar の select ×3・checkbox・refresh をここへ移設)
		const rail = dom.append(content, $('nav.paradis-session-resume-nav'));
		rail.setAttribute('aria-label', localize('paradis.sessionResume.filterRail', "セッション履歴のフィルター"));

		dom.append(rail, $('.nav-cap')).textContent = localize('paradis.sessionResume.spaceLabel', "スペース");
		const allSpacesEntry = this.createNavItem(rail, localize('paradis.sessionResume.allSpacesFilter', "すべてのスペース"),
			button => dom.append(button, $(`span${ThemeIcon.asCSSSelector(Codicon.globe)}`)));
		allSpacesEntry.button.dataset.spaceFilter = 'all';
		this._register(dom.addDisposableListener(allSpacesEntry.button, dom.EventType.CLICK, () => {
			this.spaceFilter = 'all';
			this.currentSearchMatchIndex = 0;
			this.ensureSelectedSessionIsVisible();
			this.render();
		}));
		this.spaceNavAll = allSpacesEntry;
		const currentSpaceEntry = this.createNavItem(rail, localize('paradis.sessionResume.currentSpaceFilter', "現在のスペース"),
			button => dom.append(button, $(`span${ThemeIcon.asCSSSelector(Codicon.home)}`)));
		currentSpaceEntry.button.dataset.spaceFilter = 'current';
		this._register(dom.addDisposableListener(currentSpaceEntry.button, dom.EventType.CLICK, () => {
			this.spaceFilter = 'current';
			this.currentSearchMatchIndex = 0;
			this.ensureSelectedSessionIsVisible();
			this.render();
		}));
		this.spaceNavCurrent = currentSpaceEntry;
		// スペース一覧は refresh のたびに差し替わるため、クリックはツリー側で委譲して受ける。
		this.railSpaceTree = dom.append(rail, $('.nav-tree'));
		this._register(dom.addDisposableListener(this.railSpaceTree, dom.EventType.CLICK, event => {
			const target = event.target as HTMLElement | null;
			// ワークツリーの開閉トグルはフィルタ選択とは独立に扱う（updateSpaceNavOptions() が
			// refresh() のたびにツリーを作り直すため、専用リスナーではなくここで委譲して受ける）。
			const twistie = target?.closest<HTMLButtonElement>('button.nav-twistie[data-space-toggle]');
			if (twistie) {
				const stateKey = twistie.dataset.spaceToggle!;
				const expanded = twistie.closest('.nav-tree-repo')?.classList.toggle('expanded') === true;
				twistie.setAttribute('aria-expanded', String(expanded));
				if (expanded) {
					this.expandedRepositories.add(stateKey);
				} else {
					this.expandedRepositories.delete(stateKey);
				}
				return;
			}
			const button = target?.closest<HTMLButtonElement>('button[data-space-filter]');
			if (!button) { return; }
			this.spaceFilter = button.dataset.spaceFilter ?? 'all';
			this.currentSearchMatchIndex = 0;
			this.ensureSelectedSessionIsVisible();
			this.render();
		}));

		this.archivedInput = this._register(new ParadisCheck(rail, { label: localize('paradis.sessionResume.archived', "アーカイブ済みを含む"), checked: false }));
		this.archivedInput.element.classList.add('paradis-session-resume-check');
		this._register(this.archivedInput.onDidChange(() => this.refreshController.requestImmediate()));

		const footer = dom.append(rail, $('.rail-footer'));
		this.railSummary = dom.append(footer, $('span.rail-summary'));

		// 中央カラム: 検索ヘッダー + リスト
		const listColumn = dom.append(content, $('.paradis-session-resume-listcolumn'));
		const searchWrap = dom.append(listColumn, $('.paradis-session-resume-search'));
		const searchPlaceholder = localize('paradis.sessionResume.searchPlaceholder', "タイトル、会話、パス、セッションIDを検索");
		const searchField = this._register(new ParadisInputField(searchWrap, { ariaLabel: searchPlaceholder, placeholder: searchPlaceholder, icon: Codicon.search }));
		searchField.element.classList.add('paradis-session-resume-search-field');
		this.searchInput = searchField.inputElement;
		this.searchInput.type = 'search';
		this.searchInput.maxLength = 200;
		this._register(dom.addDisposableListener(this.searchInput, dom.EventType.INPUT, () => this.onSearchInput()));
		// 狭い幅では左ナビ(rail)が折りたたまれるため、検索バー右端にも開閉トグルと更新を置く。
		const headActions = dom.append(searchWrap, $('.search-head-actions'));
		this.railToggleButton = dom.append(headActions, $('button.paradis-session-resume-rail-toggle')) as HTMLButtonElement;
		this.railToggleButton.classList.add(...paradisButtonClasses('icon'));
		this.railToggleButton.type = 'button';
		this.railToggleButton.title = localize('paradis.sessionResume.toggleFilterRail', "フィルターレールの表示を切り替え");
		this.railToggleButton.setAttribute('aria-label', this.railToggleButton.title);
		this.railToggleButton.setAttribute('aria-expanded', 'false');
		dom.append(this.railToggleButton, $(`span${ThemeIcon.asCSSSelector(Codicon.layoutSidebarLeft)}`));
		this._register(dom.addDisposableListener(this.railToggleButton, dom.EventType.CLICK, () => {
			const open = this.root.classList.toggle('rail-open') === true;
			this.railToggleButton.setAttribute('aria-expanded', String(open));
		}));
		// エージェントの絞り込み（押せるチップ）と期間（切り替えの組）は、一覧の上に置く（UI キットの段 4）
		const filters = dom.append(listColumn, $('.paradis-session-resume-filters'));
		const agentChips = dom.append(filters, $('.agent-chips'));
		agentChips.setAttribute('role', 'group');
		agentChips.setAttribute('aria-label', localize('paradis.sessionResume.agentLabel', "エージェント"));
		for (const [value, label] of [
			['all', localize('paradis.sessionResume.allAgents', "すべて")],
			['claude', 'Claude Code'],
			['codex', 'Codex'],
			['opencode', 'OpenCode'],
			['antigravity', 'Antigravity CLI'],
		] as const) {
			const button = dom.append(agentChips, $('button.paradis-chip.paradis-focus-ring')) as HTMLButtonElement;
			button.type = 'button';
			if (value !== 'all') {
				this.renderAgentIcon(button, value);
			}
			dom.append(button, $('span.paradis-chip-label')).textContent = label;
			const count = dom.append(button, $('span.chip-count'));
			button.dataset.agentFilter = value;
			this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => {
				this.agentFilter = value;
				this.ensureSelectedSessionIsVisible();
				this.render();
			}));
			this.agentNavButtons.set(value, { button, count });
		}
		const periodSeg = dom.append(filters, $('.paradis-seg'));
		periodSeg.setAttribute('role', 'group');
		periodSeg.setAttribute('aria-label', localize('paradis.sessionResume.periodLabel', "期間"));
		for (const [value, label] of [
			['all', localize('paradis.sessionResume.periodAll', "すべて")],
			['day', localize('paradis.sessionResume.periodDay', "過去24時間")],
			['week', localize('paradis.sessionResume.periodWeek', "過去7日")],
			['month', localize('paradis.sessionResume.periodMonth', "過去30日")],
		] as const) {
			const button = dom.append(periodSeg, $('button.paradis-focus-ring-inset')) as HTMLButtonElement;
			button.type = 'button';
			button.textContent = label;
			button.dataset.periodFilter = value;
			this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => {
				this.periodFilter = value;
				this.ensureSelectedSessionIsVisible();
				this.render();
			}));
			// 組には件数を出さない（読み上げの名前に含めない、見えない要素）
			this.periodNavButtons.set(value, { button, count: $('span') });
		}
		this.listBar = dom.append(listColumn, $('.paradis-session-resume-listbar'));
		this.renderListBar();
		this.list = dom.append(listColumn, $('.paradis-session-resume-list'));
		this.list.setAttribute('aria-label', localize('paradis.sessionResume.listLabel', "セッション"));
		this.multiSelect.attachStrip(dom.append(listColumn, $('.paradis-session-resume-keyhint')));

		// 右カラム: 詳細
		this.detail = dom.append(content, $('.paradis-session-resume-detail'));
		this.updateSpaceNavOptions();
		this.previewLoading = this.selected !== undefined;
		this.render();
	}

	/**
	 * 一覧上部のツールバー（並び・グループ・空を隠す・全文索引の状態）を作る。ダイアログを開いたときに1回だけ作り、
	 * 一覧の再描画（render）や索引の状態の変化では作り直さない（select を開いている最中に閉じないように）。
	 */
	private renderListBar(): void {
		const addSelect = <T extends string>(label: string, values: readonly T[], current: T, text: (value: T) => string, onChange: (value: T) => void) => {
			const wrap = dom.append(this.listBar, $('span.listbar-field'));
			dom.append(wrap, $('span.listbar-label')).textContent = label;
			const select = this._register(new ParadisSelect(wrap, this.contextViewService, this.configurationService, values.map(value => ({ value, label: text(value) })), current, { ariaLabel: label }));
			this._register(select.onDidChange(value => onChange(value as T)));
		};
		addSelect<ParadisResumeSortOrder>(localize('paradis.sessionResume.sortLabel', "並び"), ['updated', 'created', 'title'], this.listOptions.sort, paradisResumeSortLabel,
			sort => this.setListOptions({ ...this.listOptions, sort }));
		addSelect<ParadisResumeGrouping>(localize('paradis.sessionResume.groupLabel', "グループ"), ['space', 'folder', 'agent'], this.listOptions.group, paradisResumeGroupLabel,
			group => this.setListOptions({ ...this.listOptions, group }));
		const hideEmpty = this._register(new ParadisCheck(this.listBar, { label: localize('paradis.sessionResume.hideEmpty', "空を隠す"), checked: this.listOptions.hideEmpty }));
		hideEmpty.element.classList.add('listbar-check');
		hideEmpty.labelElement.title = localize('paradis.sessionResume.hideEmptyTitle', "依頼が1つも無いセッション（起動しただけで閉じたもの）を隠します");
		this._register(hideEmpty.onDidChange(checked => this.setListOptions({ ...this.listOptions, hideEmpty: checked })));
		dom.append(this.listBar, $('span.listbar-spacer'));
		this.indexStatus = dom.append(this.listBar, $('span.paradis-session-index-status'));
		this.indexController.renderStatus(this.indexStatus);
	}

	private setListOptions(options: IParadisResumeListOptions): void {
		this.listOptions = options;
		this.storageService.store(PARADIS_RESUME_LIST_OPTIONS_STORAGE_KEY, JSON.stringify(options), StorageScope.APPLICATION, StorageTarget.USER);
		this.ensureSelectedSessionIsVisible();
		this.render();
	}

	private createNavItem(parent: HTMLElement, label: string, decorate?: (button: HTMLButtonElement) => void): { button: HTMLButtonElement; count: HTMLElement } {
		const button = dom.append(parent, $('button.nav-item.paradis-focus-ring-inset')) as HTMLButtonElement;
		button.type = 'button';
		decorate?.(button);
		dom.append(button, $('span.nav-label')).textContent = label;
		return { button, count: dom.append(button, $('span.nav-count')) };
	}

	/** 更新ボタンを作る。ラベル省略時はアイコンのみのコンパクト表示(リスト列ヘッダー用)。 */
	private createRefreshButton(parent: HTMLElement, label?: string): HTMLButtonElement {
		const button = dom.append(parent, $('button.paradis-session-resume-refresh.paradis-focus-ring-inset')) as HTMLButtonElement;
		button.type = 'button';
		button.title = localize('paradis.sessionResume.refresh', "セッション履歴を更新");
		button.setAttribute('aria-label', button.title);
		dom.append(button, $(`span${ThemeIcon.asCSSSelector(Codicon.refresh)}`));
		if (label) {
			dom.append(button, $('span')).textContent = label;
		}
		this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => this.refreshController.requestImmediate()));
		return button;
	}

	/** ワークツリーをその親リポジトリへぶら下げる。repositoryStateKey で紐付けるため、collectSpaces() の並び順には依存しない
	 * （将来 this.spaces がソートされても、親が見つからない孤児ワークツリーとして単独表示されるだけで消えない）。 */
	private groupSpacesByRepository(): { repo: IParadisResumeSpaceWithUri; children: IParadisResumeSpaceWithUri[] }[] {
		const groups = new Map<string, { repo: IParadisResumeSpaceWithUri; children: IParadisResumeSpaceWithUri[] }>();
		for (const space of this.spaces) {
			if (space.repositoryStateKey === undefined) {
				groups.set(space.stateKey, { repo: space, children: [] });
			}
		}
		for (const space of this.spaces) {
			if (space.repositoryStateKey === undefined) {
				continue;
			}
			const group = groups.get(space.repositoryStateKey);
			if (group) {
				group.children.push(space);
			} else {
				groups.set(space.stateKey, { repo: space, children: [] });
			}
		}
		return [...groups.values()];
	}

	/** ワークツリーが多いリポジトリで一覧が埋まらないよう、既定で折りたたんだツリーとして描画する。開閉は railSpaceTree のクリック委譲で受ける。 */
	private updateSpaceNavOptions(): void {
		dom.clearNode(this.railSpaceTree);
		this.spaceNavButtons.clear();
		for (const group of this.groupSpacesByRepository()) {
			const hasChildren = group.children.length > 0;
			// 現在選択中のワークツリーが畳まれた中に隠れて「何で絞り込まれているか見えない」ことがないよう、
			// そのグループだけは開閉状態(expandedRepositories)によらず強制的に展開する。
			const selectedInGroup = group.children.some(child => `${SPACE_FILTER_PREFIX}${child.stateKey}` === this.spaceFilter);
			const expanded = hasChildren && (this.expandedRepositories.has(group.repo.stateKey) || selectedInGroup);
			const wrapper = dom.append(this.railSpaceTree, $('.nav-tree-repo'));
			wrapper.classList.toggle('expanded', expanded);
			const row = dom.append(wrapper, $('.nav-repo-row'));
			const twistie = dom.append(row, $(`button.nav-twistie.paradis-focus-ring-inset${hasChildren ? '' : '.spacer'}`)) as HTMLButtonElement;
			twistie.type = 'button';
			twistie.tabIndex = hasChildren ? 0 : -1;
			twistie.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`));
			if (hasChildren) {
				twistie.dataset.spaceToggle = group.repo.stateKey;
				twistie.title = localize('paradis.sessionResume.toggleSpaceChildren', "ワークツリーの表示を切り替え");
				twistie.setAttribute('aria-label', twistie.title);
				twistie.setAttribute('aria-expanded', String(expanded));
			}
			const value = `${SPACE_FILTER_PREFIX}${group.repo.stateKey}`;
			const entry = this.createNavItem(row, group.repo.name);
			entry.button.title = group.repo.name;
			entry.button.dataset.spaceFilter = value;
			this.spaceNavButtons.set(value, entry);
			if (hasChildren) {
				const children = dom.append(wrapper, $('.nav-tree-children'));
				children.id = `paradis-session-resume-space-children-${group.repo.stateKey}`;
				twistie.setAttribute('aria-controls', children.id);
				for (const child of group.children) {
					const childValue = `${SPACE_FILTER_PREFIX}${child.stateKey}`;
					const childEntry = this.createNavItem(children, child.name);
					childEntry.button.title = child.name;
					childEntry.button.dataset.spaceFilter = childValue;
					this.spaceNavButtons.set(childValue, childEntry);
				}
			}
		}
		const available = this.spaces.some(space => `${SPACE_FILTER_PREFIX}${space.stateKey}` === this.spaceFilter);
		if (!available && this.spaceFilter !== 'all' && this.spaceFilter !== 'current') {
			this.spaceFilter = 'all';
		}
	}

	/** 左ナビの選択状態(aria-pressed)・件数・サマリを現在のフィルタ結果へ同期する。render() から呼ぶ(初回ローディング中のプレースホルダ表示時は未呼び出し)。 */
	private updateRailSelection(filteredCount: number): void {
		const setPressed = (entry: { button: HTMLButtonElement; count: HTMLElement }, pressed: boolean, count: number): void => {
			entry.button.classList.toggle('on', pressed);
			entry.button.setAttribute('aria-pressed', String(pressed));
			entry.count.textContent = String(count);
		};
		const sessions = this.sessions;
		for (const [value, entry] of this.agentNavButtons) {
			setPressed(entry, this.agentFilter === value, value === 'all' ? sessions.length : sessions.filter(session => session.agent === value).length);
		}
		setPressed(this.spaceNavAll, this.spaceFilter === 'all', sessions.length);
		setPressed(this.spaceNavCurrent, this.spaceFilter === 'current', sessions.filter(session => session.currentSpace).length);
		for (const [value, entry] of this.spaceNavButtons) {
			setPressed(entry, this.spaceFilter === value, sessions.filter(session => session.spaceStateKey === value.slice(SPACE_FILTER_PREFIX.length)).length);
		}
		for (const [value, entry] of this.periodNavButtons) {
			const periodMs = value === 'day' ? 86_400_000 : value === 'week' ? 7 * 86_400_000 : value === 'month' ? 30 * 86_400_000 : undefined;
			const threshold = periodMs ? Date.now() - periodMs : undefined;
			setPressed(entry, this.periodFilter === value, threshold === undefined ? sessions.length : sessions.filter(session => session.updatedAt >= threshold).length);
		}
		this.railSummary.textContent = localize('paradis.sessionResume.filterSummary', "{0} / {1} 件表示", filteredCount, sessions.length);
	}

	private ensureSelectedSessionIsVisible(): boolean {
		const filtered = this.filteredSessions();
		if (this.selected && filtered.some(session => session.catalogId === this.selected?.catalogId)) {
			return false;
		}
		this.selected = filtered[0];
		this.previewMessages = undefined;
		this.previewTruncated = false;
		if (this.selected) {
			void this.loadPreview(this.selected);
		}
		return true;
	}

	private async refresh(): Promise<void> {
		if (this._store.isDisposed || this.loading) {
			return;
		}
		this.loading = true;
		this.refreshButton.classList.add('loading');
		if (this.sessions.length === 0) {
			this.render();
		}
		try {
			await this.worktreeService.initializationBarrier;
			if (this._store.isDisposed) {
				return;
			}
			const spaces = paradisCollectResumeSpaces(this.workspaceSwitchService, this.worktreeService);
			if (JSON.stringify(spaces) !== JSON.stringify(this.spaces)) {
				const spaceFilter = this.spaceFilter;
				this.spaces = spaces;
				this.updateSpaceNavOptions();
				if (this.spaceFilter !== spaceFilter) {
					// 絞り込んでいたスペースが無くなった
					this.renderList(true);
				} else {
					this.updateRailSelection(this.filteredSessions().length);
				}
			}
			const includeArchived = this.archivedInput.checked === true;
			const sessions = await this.client.list({ spaces, includeArchived });
			if (this._store.isDisposed) {
				return;
			}
			if (!includeArchived) {
				paradisRememberResumeList(this.client, sessions);
			}
			// 全文索引がオンなら、会話ログの増減に合わせて索引も更新しておく（バックグラウンド）。
			this.indexController.requestUpdate();
			this.listedArchived = includeArchived;
			this.applySessions(sessions);
		} catch (error) {
			if (!this._store.isDisposed) {
				this.notificationService.error(error);
			}
		} finally {
			if (!this._store.isDisposed) {
				this.loading = false;
				this.refreshButton.classList.remove('loading');
				if (this.sessions.length === 0) {
					this.render();
				}
				if (this.pendingSelection) {
					this.select(this.pendingSelection, true);
				}
				if (this.previewRetry && this.selected) {
					void this.loadPreview(this.selected);
				}
				if (this.query) {
					this.searchScheduler.schedule();
				}
			}
		}
	}

	/**
	 * 取り直した一覧に差し替える。選んでいる会話・スクロールの位置・グループの開閉・読んでいる会話は動かさない。
	 * 前と同じ一覧なら、描き直しもしない。
	 */
	private applySessions(sessions: readonly IParadisResumeSession[]): void {
		// 差し替える前の会話に対する検索の結果が、後から届いて新しい会話を隠さないようにする（検索は refresh の最後でやり直す）
		this.searchSequence++;
		const reopened = this.listedAt === undefined && this.sessions.length > 0;
		this.listedAt = Date.now();
		const changed = JSON.stringify(sessions) !== JSON.stringify(this.sessions);
		this.sessions = sessions;
		// アーカイブの表示を消して外れただけの会話と、答えなかったマシンの会話は、選択から外さない
		this.multiSelect.update(sessions, session => this.isHiddenArchive(session) || this.client.mayStillExist(session.catalogId));
		const previous = this.selected;
		const wanted = this.pendingSelection ?? previous;
		this.selected = sessions.find(session => session.catalogId === wanted?.catalogId)
			?? sessions.find(session => session.id === wanted?.id && session.agent === wanted.agent) ?? sessions[0];
		const filtered = this.filteredSessions();
		if (!filtered.some(session => session.catalogId === this.selected?.catalogId)) {
			this.selected = filtered[0];
		}
		const selected = this.selected;
		if (changed) {
			this.renderList(true);
		}
		this.multiSelect.sync();
		if (!selected || selected.catalogId !== previous?.catalogId) {
			this.previewMessages = undefined;
			this.previewTruncated = false;
			this.renderDetail();
			if (selected) {
				void this.loadPreview(selected);
			}
			return;
		}
		if (JSON.stringify(selected) !== JSON.stringify(previous)) {
			this.renderDetail(true);
		}
		// 開いた直後の会話は、いま読んだばかり。更新されていなければ読み直さない
		if (!reopened || selected.updatedAt !== previous.updatedAt) {
			void this.loadPreview(selected, this.previewMessages !== undefined);
		}
	}

	private filteredSessions(): readonly IParadisResumeSession[] {
		const periodMs = this.periodFilter === 'day' ? 86_400_000 : this.periodFilter === 'week' ? 7 * 86_400_000 : this.periodFilter === 'month' ? 30 * 86_400_000 : undefined;
		const threshold = periodMs ? Date.now() - periodMs : undefined;
		const sessions = paradisSortResumeSessions(this.sessions, this.listOptions.sort);
		return sessions.filter(session => {
			if (this.listOptions.hideEmpty && session.empty === true) { return false; }
			if (this.agentFilter !== 'all' && session.agent !== this.agentFilter) { return false; }
			if (this.spaceFilter === 'current' && !session.currentSpace) { return false; }
			if (this.spaceFilter.startsWith(SPACE_FILTER_PREFIX) && session.spaceStateKey !== this.spaceFilter.slice(SPACE_FILTER_PREFIX.length)) { return false; }
			if (threshold !== undefined && session.updatedAt < threshold) { return false; }
			if (!this.query) { return true; }
			if (this.searchMatches !== undefined) { return this.searchMatches.has(session.catalogId); }
			const haystack = `${session.title}\n${session.preview}\n${session.cwd}\n${session.id}\n${session.spaceName}`.toLocaleLowerCase();
			return this.query.split(/\s+/).every(term => haystack.includes(term));
		});
	}

	private async searchTranscripts(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		const query = this.query;
		const sequence = ++this.searchSequence;
		if (!query) {
			this.searchMatches = undefined;
			if (this.selected) {
				this.previewMessages = undefined;
				void this.loadPreview(this.selected);
			}
			this.render();
			return;
		}
		try {
			const matches = await this.searchSessions(query);
			if (!this._store.isDisposed && sequence === this.searchSequence && query === this.query) {
				this.searchMatches = new Map(matches.map(match => [match.catalogId, match]));
				const selectionChanged = this.ensureSelectedSessionIsVisible();
				if (!selectionChanged && this.selected) {
					this.previewMessages = undefined;
					void this.loadPreview(this.selected);
				}
				this.render();
			}
		} catch (error) {
			// 検索失敗時もmetadata検索は利用できる。入力内容を外部へ送ったり記録したりしない。
			reportParadisDiagnosticError('owned', 'session-resume', 'transcript-search-failed', error, undefined, 'warning');
		}
	}

	/**
	 * 会話の中身まで探す。全文索引がオンなら索引で探し、索引に入っていない会話（保存日数より古いもの、
	 * SSH 先のもの、作成中でまだ入っていないもの）だけを従来の方法（会話の先頭と末尾を読む）で探す。
	 *
	 * 従来の方法と同じく「どの語も、セッション情報（タイトル・パス・ID など）か会話の本文のどちらかに含まれる」
	 * ものを一致とする。語ごとにセッション情報か本文かを判定するので、スペース名と会話の語を混ぜても見つかる。
	 */
	private async searchSessions(query: string): Promise<readonly IParadisResumeSearchResult[]> {
		return await paradisSearchResumeSessions(this.indexController, this.client, this.sessions, query, {
			onLegacyError: error => reportParadisDiagnosticError('owned', 'session-resume', 'transcript-search-failed', error, undefined, 'warning'),
		}) ?? [];
	}

	private render(): void {
		this.renderList();
		this.renderDetail();
	}

	/** `keepPosition` なら、見えている行の位置とグループの開閉も保つ（裏の取り直しで一覧を動かさない）。 */
	private renderList(keepPosition = false): void {
		const position = keepPosition ? this.captureListPosition() : undefined;
		if (keepPosition) {
			this.list.classList.add('laid-out');
		}
		// 一覧を作り直すと、フォーカスしていた行が DOM から外れる。同じ会話の行へ戻す（↑↓ で続けて動けるように）
		const active = this.list.ownerDocument.activeElement;
		const focusedRow = dom.isHTMLElement(active) && this.list.contains(active) ? active.closest<HTMLElement>('.paradis-session-resume-row') : null;
		const focusedCatalogId = focusedRow?.dataset.catalogId;
		this.listDisposables.clear();
		this.rowElements.length = 0;
		this.listItems.length = 0;
		this.groupElements.length = 0;
		this.multiSelect.resetRows();
		dom.clearNode(this.list);
		if (this.loading && this.sessions.length === 0) {
			this.renderState(this.list, Codicon.loading, localize('paradis.sessionResume.loading', "セッション履歴を読み込んでいます…"), true);
			return;
		}
		const filtered = this.filteredSessions();
		this.updateRailSelection(filtered.length);
		if (filtered.length === 0) {
			this.renderState(this.list, Codicon.search, this.sessions.length === 0
				? localize('paradis.sessionResume.noSessions', "登録されたスペースにエージェントのセッションが見つかりません。")
				: localize('paradis.sessionResume.noMatches', "条件に一致するセッションがありません。"));
		} else if (this.listOptions.group !== 'space') {
			for (const group of paradisGroupResumeSessions(filtered, this.listOptions.group)) {
				this.renderGroup(this.list, group.title, group.sessions, true, group.tooltip);
			}
		} else {
			const current = filtered.filter(session => session.currentSpace);
			const other = filtered.filter(session => !session.currentSpace);
			if (current.length > 0) {
				this.renderGroup(this.list, localize('paradis.sessionResume.currentSpace', "現在のスペース"), current, true);
			}
			if (other.length > 0) {
				const bySpace = new Map<string, IParadisResumeSession[]>();
				for (const session of other) {
					const sessions = bySpace.get(session.spaceStateKey) ?? [];
					sessions.push(session);
					bySpace.set(session.spaceStateKey, sessions);
				}
				const otherHeading = dom.append(this.list, $('.paradis-session-resume-superheading'));
				otherHeading.textContent = localize('paradis.sessionResume.otherSpaces', "他のスペース");
				// listbox の子に見出しは置けないので読み上げから外し、各グループの名前に「他のスペース」を含める
				otherHeading.setAttribute('aria-hidden', 'true');
				for (const sessions of bySpace.values()) {
					const stateKey = sessions[0].spaceStateKey;
					// 検索中と、選んでいる行を含むグループは常に開く。それ以外は利用者が開いたかどうかを保つ
					const forced = this.query.length > 0 || sessions.some(session => session.catalogId === this.selected?.catalogId);
					const groupLabel = localize('paradis.sessionResume.otherSpaceGroup', "他のスペース: {0}", sessions[0].spaceName);
					const details = this.renderGroup(this.list, sessions[0].spaceName, sessions, forced || this.expandedOtherSpaces.has(stateKey), undefined, groupLabel);
					this.listDisposables.add(dom.addDisposableListener(details, 'toggle', () => {
						// toggle は open を代入しただけでも（あとから）飛ぶ。強制的に開いたグループは覚えない
						if (forced) {
							return;
						}
						if (details.open) {
							this.expandedOtherSpaces.add(stateKey);
						} else {
							this.expandedOtherSpaces.delete(stateKey);
						}
					}));
				}
			}
		}
		// 行があるときだけ選択の一覧として読み上げる（読み込み中・0 件の知らせは一覧ではない）
		if (this.rowElements.length > 0) {
			this.list.setAttribute('role', 'listbox');
		} else {
			this.list.removeAttribute('role');
		}
		this.updateRowTabStops();
		this.multiSelect.sync();
		if (focusedCatalogId !== undefined) {
			// 裏の再読み込みで一覧が勝手にスクロールしないよう、位置は動かさない（↑↓ の移動先は moveSelection が見せる）
			this.rowElements.find(row => row.dataset.catalogId === focusedCatalogId)?.focus({ preventScroll: true });
		}
		position?.();
	}

	/** 今の一覧の見え方を覚え、描き直した後に戻す関数を返す。 */
	private captureListPosition(): () => void {
		const open = new Map(this.groupElements.map(group => [group.key, group.details.open]));
		const active = this.list.ownerDocument.activeElement;
		const focusedGroup = this.groupElements.find(group => group.summary === active)?.key;
		const scrollTop = this.list.scrollTop;
		const top = this.list.getBoundingClientRect().top;
		// いちばん上に見えている行を目印にする。先頭まで戻してあるときは先頭のままにし、増えた会話を見せる
		const anchor = scrollTop > 0 ? this.visibleRows().find(row => row.getBoundingClientRect().bottom > top) : undefined;
		const anchorTop = anchor?.getBoundingClientRect().top ?? 0;
		return () => {
			for (const { key, details, summary } of this.groupElements) {
				details.open = open.get(key) ?? details.open;
				if (key === focusedGroup) {
					summary.focus({ preventScroll: true });
				}
			}
			this.updateRowTabStops();
			this.list.scrollTop = scrollTop;
			const row = anchor && this.rowElements.find(candidate => candidate.dataset.catalogId === anchor.dataset.catalogId);
			if (row) {
				this.list.scrollTop += row.getBoundingClientRect().top - anchorTop;
			}
		};
	}

	private renderState(parent: HTMLElement, icon: ThemeIcon, label: string, spinning = false): void {
		const state = dom.append(parent, $('.paradis-session-resume-state'));
		const iconElement = dom.append(state, $(`span${ThemeIcon.asCSSSelector(icon)}`));
		if (spinning) { iconElement.classList.add('codicon-modifier-spin'); }
		dom.append(state, $('span')).textContent = label;
	}

	private renderAgentIcon(parent: HTMLElement, agent: ParadisResumeAgent): HTMLElement {
		// Antigravity CLI は codicon に無いので、ほかの画面と同じロゴの SVG を描く
		const badge = agent === 'antigravity'
			? dom.append(parent, $(`span.agent-badge.${agent}`))
			: dom.append(parent, $(`span.agent-badge.${agent}${ThemeIcon.asCSSSelector(agent === 'claude' ? Codicon.claude : agent === 'codex' ? Codicon.openai : Codicon.terminal)}`));
		if (agent === 'antigravity') {
			appendParadisAgentLogoSvg(badge, agent);
		}
		const label = paradisResumeAgentLabel(agent);
		badge.title = label;
		badge.setAttribute('role', 'img');
		badge.setAttribute('aria-label', label);
		return badge;
	}

	/** transcript 中の発話者の表示名。一覧プレビューと詳細の両方で使う。 */
	private speakerName(session: IParadisResumeSession, role: 'user' | 'assistant'): string {
		return role === 'user' ? localize('paradis.sessionResume.you', "あなた") : paradisResumeAgentLabel(session.agent);
	}

	private searchTerms(): readonly string[] {
		return [...new Set(this.query.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
	}

	private highlightSearchMatches(parent: HTMLElement): void {
		const terms = this.searchTerms();
		if (terms.length === 0) {
			return;
		}
		const pattern = new RegExp(terms.map(escapeRegExpCharacters).join('|'), 'gi');
		const walker = parent.ownerDocument.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
		const nodes: Text[] = [];
		let node: Node | null;
		while ((node = walker.nextNode())) {
			const textNode = node as Text;
			if (!textNode.parentElement?.closest('mark.search-match')) {
				nodes.push(textNode);
			}
		}
		for (const textNode of nodes) {
			const value = textNode.data;
			pattern.lastIndex = 0;
			let cursor = 0;
			let match: RegExpExecArray | null;
			const fragment = parent.ownerDocument.createDocumentFragment();
			let matched = false;
			while ((match = pattern.exec(value))) {
				matched = true;
				fragment.append(value.slice(cursor, match.index));
				const mark = parent.ownerDocument.createElement('mark');
				mark.className = 'search-match';
				mark.textContent = match[0];
				this.renderedSearchMatches.push(mark);
				fragment.append(mark);
				cursor = match.index + match[0].length;
			}
			if (matched) {
				fragment.append(value.slice(cursor));
				textNode.replaceWith(fragment);
			}
		}
	}

	private appendHighlightedText(parent: HTMLElement, value: string): void {
		parent.textContent = value;
		this.highlightSearchMatches(parent);
	}

	private renderGroup(parent: HTMLElement, title: string, sessions: readonly IParadisResumeSession[], expanded: boolean, tooltip?: string, ariaLabel = title): HTMLDetailsElement {
		const details = dom.append(parent, $('details.paradis-session-resume-group')) as HTMLDetailsElement;
		details.open = expanded;
		// 開閉は Tab で止めず（Tab は選んでいる行の 1 か所だけ。updateRowTabStops）、↑↓ で行と同じ並びに入れて ←/→ で開け閉めする
		const summary = dom.append(details, $('summary.paradis-focus-subtle'));
		summary.tabIndex = -1;
		this.listItems.push(summary);
		this.groupElements.push({ key: ariaLabel, details, summary });
		summary.setAttribute('aria-label', localize('paradis.sessionResume.groupSummaryLabel', "{0}（{1} 件）", ariaLabel, sessions.length));
		this.listDisposables.add(dom.addDisposableListener(summary, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.keyCode === KeyCode.UpArrow || keyboardEvent.keyCode === KeyCode.DownArrow) {
				keyboardEvent.preventDefault();
				this.moveSelection(summary, keyboardEvent.keyCode === KeyCode.UpArrow ? -1 : 1);
			} else if (keyboardEvent.keyCode === KeyCode.RightArrow) {
				keyboardEvent.preventDefault();
				if (!details.open) {
					this.setGroupOpen(details, ariaLabel, true);
				} else {
					// 開いているグループでは先頭の行へ進む（ツリーと同じ）
					const first = this.rowElements.find(row => details.contains(row));
					if (first) {
						this.selectRow(first);
					}
				}
			} else if (keyboardEvent.keyCode === KeyCode.LeftArrow && details.open) {
				keyboardEvent.preventDefault();
				this.setGroupOpen(details, ariaLabel, false);
			}
		}));
		const titleEl = dom.append(summary, $('span.group-title'));
		titleEl.textContent = title;
		if (tooltip) {
			titleEl.title = tooltip;
		}
		const groupCount = dom.append(summary, $('span.group-count'));
		groupCount.textContent = String(sessions.length);
		this.multiSelect.decorateGroup(groupCount, sessions);
		// グループを開け閉めすると見えている行が変わるので、Tab の止まる行を選び直す
		this.listDisposables.add(dom.addDisposableListener(details, 'toggle', () => this.updateRowTabStops()));
		const rows = dom.append(details, $('.group-rows'));
		rows.setAttribute('role', 'group');
		rows.setAttribute('aria-label', ariaLabel);
		for (const session of sessions) {
			// 一覧は listbox、行は option（Tab は選んでいる行の 1 か所だけに止まる。updateRowTabStops）
			const row = dom.append(rows, $('.paradis-session-resume-row.paradis-focus-subtle'));
			row.setAttribute('role', 'option');
			row.tabIndex = -1;
			row.dataset.catalogId = session.catalogId;
			this.rowElements.push(row);
			this.listItems.push(row);
			row.classList.toggle('selected', session.catalogId === this.selected?.catalogId);
			row.setAttribute('aria-selected', String(session.catalogId === this.selected?.catalogId));
			row.setAttribute('aria-haspopup', 'menu');
			row.setAttribute('aria-keyshortcuts', 'Shift+F10');
			const top = dom.append(row, $('.row-top'));
			const badge = this.renderAgentIcon(top, session.agent);
			this.appendHighlightedText(dom.append(top, $('span.row-title')), session.title);
			dom.append(top, $('span.row-time')).textContent = fromNow(session.updatedAt, true);
			// 行末の「…」。マウスを乗せた行と選択中の行にだけ出す（CSS）。行の中に置くので、
			// 押したときに行の選択まで起きないよう伝播を止める。option の中にボタンは置けないので読み上げからは外し、
			// キーボードでは行の Shift+F10・ContextMenu キーで同じメニューを開く。
			const more = dom.append(top, $(`span.row-more${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`));
			more.title = localize('paradis.sessionResume.moreActions', "その他の操作");
			more.setAttribute('aria-hidden', 'true');
			const showMenu = (anchor: HTMLElement | { x: number; y: number }) => {
				row.classList.add('menu-open');
				this.rowMenu.show(anchor, session, () => row.classList.remove('menu-open'));
			};
			this.listDisposables.add(dom.addDisposableListener(more, dom.EventType.CLICK, event => {
				dom.EventHelper.stop(event, true);
				showMenu(more);
			}));
			this.listDisposables.add(dom.addDisposableListener(row, dom.EventType.CONTEXT_MENU, event => {
				dom.EventHelper.stop(event, true);
				showMenu({ x: event.clientX, y: event.clientY });
			}));
			this.listDisposables.add(dom.addDisposableListener(row, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				if (this.multiSelect.onRowKeyDown(keyboardEvent, session)) {
					return;
				}
				if (keyboardEvent.keyCode === KeyCode.ContextMenu || (keyboardEvent.shiftKey && keyboardEvent.keyCode === KeyCode.F10)) {
					keyboardEvent.preventDefault();
					showMenu(more);
				} else if (keyboardEvent.keyCode === KeyCode.UpArrow || keyboardEvent.keyCode === KeyCode.DownArrow) {
					// UI キットの段 4（Q600）: ↑↓ で一覧の選択と右の会話を替える
					keyboardEvent.preventDefault();
					this.moveSelection(row, keyboardEvent.keyCode === KeyCode.UpArrow ? -1 : 1);
				} else if (keyboardEvent.keyCode === KeyCode.LeftArrow) {
					// ← で行のグループを閉じ、フォーカスはグループの見出し（summary）へ移す（閉じた中の行は見えなくなる）
					keyboardEvent.preventDefault();
					this.setGroupOpen(details, ariaLabel, false);
					summary.focus();
				} else if (keyboardEvent.keyCode === KeyCode.Enter && session.catalogId === this.selected?.catalogId) {
					// 選んでいる行で Enter を押すと、主のボタン（再開）と同じ動き。選んでいない行では今までどおり選ぶ
					keyboardEvent.preventDefault();
					if (!this.resumingCatalogIds.has(session.catalogId)) {
						void this.resume(session, paradisSessionResumeEditorActionOptions('primary'));
					}
				} else if (keyboardEvent.keyCode === KeyCode.Enter || keyboardEvent.keyCode === KeyCode.Space) {
					// 行はボタンではないので、Enter・Space で選ぶ動きを自分で付ける（Space で一覧が動かないよう止める）
					keyboardEvent.preventDefault();
					this.selectRow(row);
				}
			}));
			const searchMatch = this.searchMatches?.get(session.catalogId);
			// プレビューの優先規則: 検索ヒット時は一致スニペット、なければ「最新(最後)の会話メッセージ」、
			// それも採取できていない場合は最初のプロンプト(preview)へフォールバックする。
			const rowPreview = dom.append(row, $('.row-preview'));
			if (searchMatch?.snippet) {
				this.appendHighlightedText(rowPreview, searchMatch.snippet);
			} else if (session.latestMessage) {
				dom.append(rowPreview, $('span.row-speaker')).textContent = `${this.speakerName(session, session.latestMessage.role)}:`;
				this.appendHighlightedText(dom.append(rowPreview, $('span.row-text')), session.latestMessage.text);
			} else {
				this.appendHighlightedText(rowPreview, session.preview);
			}
			if (this.query && searchMatch) {
				const matchInfo = dom.append(row, $('.row-match-info'));
				dom.append(matchInfo, $('span.match-source')).textContent = searchMatch.source === 'conversation'
					? localize('paradis.sessionResume.conversationMatch', "会話に一致")
					: localize('paradis.sessionResume.metadataMatch', "セッション情報に一致");
				dom.append(matchInfo, $('span.match-count')).textContent = localize('paradis.sessionResume.matchCount', "{0}件一致", searchMatch.matchCount);
			}
			const meta = dom.append(row, $('.row-meta'));
			dom.append(meta, $('span')).textContent = session.spaceName;
			dom.append(meta, $('span')).textContent = basename(URI.file(session.cwd));
			// 最後に使ったモデル（取れない会話は何も出さない。詳細の欄だけ「モデル不明」と書く）
			const modelLabel = paradisResumeModelLabel(session);
			if (modelLabel !== undefined) {
				dom.append(meta, $('span.model')).textContent = modelLabel;
			}
			if (session.archived) {
				// Codex 0.171（alpha）から、アーカイブした会話を TUI が読み取り専用で開く（TUI で U を押すと戻して再開できる）。
				// 再開の前に勝手に unarchive すると利用者の整理を崩すので、一覧で知らせるだけにする
				dom.append(meta, $('span.archived')).textContent = session.agent === 'codex'
					? localize('paradis.sessionResume.archivedCodexBadge', "アーカイブ済み（Codex 0.171 以降は読み取り専用で開きます）")
					: localize('paradis.sessionResume.archivedBadge', "アーカイブ済み");
			}
			this.multiSelect.decorateRow(row, badge, meta, session);
			this.listDisposables.add(dom.addDisposableListener(row, dom.EventType.CLICK, event => {
				const picking = this.multiSelect.onRowClick(event, session);
				this.selected = session;
				this.previewMessages = undefined;
				this.currentSearchMatchIndex = 0;
				// 1カラムまで狭いときは一覧を隠して詳細を出す(CSS 側の @container で効く)。
				// 広い幅では一覧と詳細が並ぶのでこのクラスは何もしない。
				if (!picking) {
					this.root.classList.add('detail-open');
				}
				this.render();
				void this.loadPreview(session);
			}));
		}
		return details;
	}

	/** グループを開け閉めし、読み上げに知らせる（summary の開閉と同じ。toggle で Tab の止まる行も選び直る）。 */
	private setGroupOpen(details: HTMLDetailsElement, label: string, open: boolean): void {
		details.open = open;
		status(open
			? localize('paradis.sessionResume.groupExpanded', "{0} を開きました", label)
			: localize('paradis.sessionResume.groupCollapsed', "{0} を閉じました", label));
	}

	/**
	 * ↑↓ の隣へ進む。並びはグループの見出し（summary）と見えている行で、行なら選び（作り直した一覧でその行にフォーカスを戻す）、
	 * 見出しならフォーカスだけ移す。
	 */
	private moveSelection(from: HTMLElement, delta: -1 | 1): void {
		// 閉じたグループの中の行（見えていない行）は飛ばす
		const visible = new Set(this.visibleRows());
		const items = this.listItems.filter(item => item.tagName === 'SUMMARY' || visible.has(item));
		const next = items[items.indexOf(from) + delta];
		if (!next) {
			return;
		}
		if (next.tagName === 'SUMMARY') {
			next.focus();
		} else {
			this.selectRow(next);
		}
	}

	/** 行を選び（クリックと同じ）、作り直した一覧でその行にフォーカスを戻す。 */
	private selectRow(row: HTMLElement): void {
		const catalogId = row.dataset.catalogId;
		row.click();
		this.rowElements.find(candidate => candidate.dataset.catalogId === catalogId)?.focus();
	}

	private sessionsOf(rows: readonly HTMLElement[]): readonly IParadisResumeSession[] {
		const sessions = new Map(this.sessions.map(session => [session.catalogId, session]));
		return rows.map(row => sessions.get(row.dataset.catalogId ?? '')).filter(session => session !== undefined);
	}

	/** 閉じたグループの中の行（見えていない行）を除いた行。 */
	private visibleRows(): HTMLElement[] {
		return this.rowElements.filter(row => row.closest('details')?.open !== false);
	}

	/**
	 * ローヴィングの tabindex: 選んでいる行だけを Tab の止まる場所にする。選んでいる行が見えていない（無い・閉じた
	 * グループの中）ときは、見えている先頭の行にする（Tab で一覧に入れなくならないように）。グループが全部閉じていて
	 * 見えている行が無いときは、先頭のグループの見出しにする。
	 */
	private updateRowTabStops(): void {
		const rows = this.visibleRows();
		const stop = rows.find(row => row.dataset.catalogId === this.selected?.catalogId) ?? rows[0] ?? this.listItems[0];
		for (const item of this.listItems) {
			item.tabIndex = item === stop ? 0 : -1;
		}
	}

	/** `keepScroll` なら、読んでいる位置を保つ（同じ会話を描き直すとき）。 */
	private renderDetail(keepScroll = false): void {
		const scrollTop = keepScroll ? this.transcript?.scrollTop : undefined;
		this.transcript = undefined;
		this.renderSequence++;
		this.renderedSearchMatches = [];
		this.detailDisposables.clear();
		dom.clearNode(this.detail);
		if (this.loading && this.sessions.length === 0) {
			this.renderState(this.detail, Codicon.history, localize('paradis.sessionResume.selectAfterLoad', "セッションを選択すると会話を確認できます。"));
			return;
		}
		const session = this.selected;
		if (!session) {
			this.renderState(this.detail, Codicon.history, localize('paradis.sessionResume.selectSession', "セッションを選択すると会話を確認できます。"));
			this.multiSelect.attachActions(this.detail, undefined);
			return;
		}
		const renderSequence = this.renderSequence;
		const renderCancellation = this.detailDisposables.add(new CancellationTokenSource());
		const header = dom.append(this.detail, $('.paradis-session-resume-detail-header'));
		// 1カラムまで狭いときだけ CSS で出る戻るボタン。広い幅では一覧が常に見えているので隠れる。
		const backButton = dom.append(header, $('button.paradis-session-resume-detail-back')) as HTMLButtonElement;
		backButton.type = 'button';
		backButton.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.arrowLeft)}`));
		dom.append(backButton, $('span')).textContent = localize('paradis.sessionResume.backToList', "一覧へ");
		this.detailDisposables.add(dom.addDisposableListener(backButton, dom.EventType.CLICK, () => {
			this.root.classList.remove('detail-open');
		}));
		const heading = dom.append(header, $('.detail-heading'));
		this.renderAgentIcon(heading, session.agent);
		dom.append(heading, $('h2')).textContent = session.title;
		const meta = dom.append(header, $('.detail-meta'));
		dom.append(meta, $('span')).textContent = session.cliLabel !== undefined ? `${paradisResumeAgentLabel(session.agent)} (${session.cliLabel})` : paradisResumeAgentLabel(session.agent);
		dom.append(meta, $('span')).textContent = session.spaceName;
		dom.append(meta, $('span')).textContent = session.cwd;
		dom.append(meta, $('span.model')).textContent = paradisResumeModelLabel(session) ?? localize('paradis.sessionResume.modelUnknown', "モデル不明");
		dom.append(meta, $('span.monospace')).textContent = session.id;
		let searchMatchLabel: HTMLElement | undefined;
		let previousSearchMatch: HTMLButtonElement | undefined;
		let nextSearchMatch: HTMLButtonElement | undefined;
		if (this.query) {
			const navigator = dom.append(header, $('.detail-search-navigator'));
			searchMatchLabel = dom.append(navigator, $('span.match-position'));
			searchMatchLabel.setAttribute('role', 'status');
			searchMatchLabel.setAttribute('aria-live', 'polite');
			// UI キットの小さいアイコンのボタン（24px・地なし）。codicon は子の span に入れる（paradisButton.ts）
			const iconButton = (icon: ThemeIcon, label: string) => {
				const button = dom.append(navigator, $('button')) as HTMLButtonElement;
				button.type = 'button';
				button.classList.add(...paradisButtonClasses('icon', true));
				button.setAttribute('aria-label', label);
				this.detailDisposables.add(getBaseLayerHoverDelegate().setupManagedHover(getDefaultHoverDelegate('mouse'), button, label));
				button.appendChild(renderIcon(icon));
				return button;
			};
			previousSearchMatch = iconButton(Codicon.chevronUp, localize('paradis.sessionResume.previousMatch', "前の一致箇所"));
			nextSearchMatch = iconButton(Codicon.chevronDown, localize('paradis.sessionResume.nextMatch', "次の一致箇所"));
		}

		const transcript = this.transcript = dom.append(this.detail, $('.paradis-session-resume-transcript'));
		if (this.previewLoading && this.previewMessages === undefined) {
			this.renderState(transcript, Codicon.loading, localize('paradis.sessionResume.previewLoading', "会話を読み込んでいます…"), true);
		} else if (!this.previewMessages || this.previewMessages.length === 0) {
			this.renderState(transcript, Codicon.comment, localize('paradis.sessionResume.noPreview', "表示できるユーザーまたはアシスタントのメッセージがありません。"));
		} else {
			if (this.previewTruncated) {
				const note = dom.append(transcript, $('.preview-note'));
				note.textContent = this.query && this.searchMatches?.get(session.catalogId)?.source === 'conversation'
					? localize('paradis.sessionResume.searchPreviewTruncated', "検索に一致したメッセージと、その前後の会話だけを表示しています。")
					: localize('paradis.sessionResume.previewTruncated', "この会話の最新部分を表示しています。以前のメッセージは省略されています。");
			}
			for (const message of this.previewMessages) {
				const article = dom.append(transcript, $(`article.message.${message.role}`));
				const label = dom.append(article, $('.message-role'));
				label.textContent = this.speakerName(session, message.role);
				const messageText = dom.append(article, $('.message-text'));
				const sourceMatch = message.rawSearchMatch ? dom.append(article, $('.message-source-match')) : undefined;
				if (sourceMatch) {
					const mark = dom.append(sourceMatch, $('mark.search-match.raw-search-match'));
					mark.textContent = localize('paradis.sessionResume.markdownSourceMatch', "Markdownソースに一致");
					this.renderedSearchMatches.push(mark);
				}
				const rendered = this.markdownRendererService.render(new MarkdownString(message.text, {
					isTrusted: false,
					supportHtml: false,
					supportThemeIcons: true,
					supportAlertSyntax: true,
				}), {
					codeBlockRenderer: (language, value) => this.renderCodeBlock(session, language, value, renderSequence, renderCancellation.token),
					asyncRenderCallback: () => {
						if (renderSequence !== this.renderSequence) {
							return;
						}
						this.highlightSearchMatches(messageText);
						sourceMatch?.classList.toggle('hidden', this.hasRenderedSearchMatch(messageText));
						this.updateSearchMatchNavigator(transcript, searchMatchLabel, previousSearchMatch, nextSearchMatch);
					},
					sanitizerConfig: { remoteImageIsAllowed: () => false },
				});
				this.detailDisposables.add(rendered);
				messageText.appendChild(rendered.element);
				this.highlightSearchMatches(messageText);
				sourceMatch?.classList.toggle('hidden', this.hasRenderedSearchMatch(messageText));
			}
		}
		this.updateSearchMatchNavigator(transcript, searchMatchLabel, previousSearchMatch, nextSearchMatch);
		if (previousSearchMatch && nextSearchMatch) {
			this.detailDisposables.add(dom.addDisposableListener(previousSearchMatch, dom.EventType.CLICK, () => this.moveSearchMatch(transcript, searchMatchLabel, previousSearchMatch, nextSearchMatch, -1)));
			this.detailDisposables.add(dom.addDisposableListener(nextSearchMatch, dom.EventType.CLICK, () => this.moveSearchMatch(transcript, searchMatchLabel, previousSearchMatch, nextSearchMatch, 1)));
		}

		const actions = dom.append(this.detail, $('.paradis-session-resume-actions'));
		this.multiSelect.attachActions(this.detail, actions);
		const primaryLabel = session.currentSpace
			? localize('paradis.sessionResume.resumeTerminal', "ターミナルで再開")
			: localize('paradis.sessionResume.switchAndResume', "{0}へ移動して再開", session.spaceName);
		const canBypass = paradisResumeCanBypassPermissions(session.agent);
		const dangerousFlag = session.agent === 'claude'
			? '--dangerously-skip-permissions'
			: '--dangerously-bypass-approvals-and-sandbox';
		// 権限確認なしの再開は左端へ離す（押し間違えないように）。付くフラグはツールチップと読み上げの説明だけで伝え、
		// 3 つのボタンの上端と高さを揃える（Q651 3-C）
		const dangerousGroup = dom.append(actions, $('.paradis-session-resume-dangerous'));
		dangerousGroup.hidden = !canBypass;
		const dangerous = dom.append(dangerousGroup, $('button.danger')) as HTMLButtonElement;
		dangerous.classList.add(...paradisButtonClasses('danger'));
		dangerous.hidden = !canBypass;
		dangerous.disabled = this.resumingCatalogIds.has(session.catalogId);
		dangerous.textContent = session.currentSpace
			? localize('paradis.sessionResume.resumeDangerously', "権限確認なしで再開")
			: localize('paradis.sessionResume.switchAndResumeDangerously', "権限確認なしで移動・再開");
		const dangerousDescription = localize(
			'paradis.sessionResume.resumeDangerouslyTitle',
			"{0}を付け、承認とサンドボックスを省略して再開します",
			dangerousFlag,
		);
		dangerous.setAttribute('aria-description', dangerousDescription);
		this.detailDisposables.add(getBaseLayerHoverDelegate().setupManagedHover(getDefaultHoverDelegate('mouse'), dangerous, dangerousDescription));
		this.detailDisposables.add(dom.addDisposableListener(dangerous, dom.EventType.CLICK, () => this.resume(session, paradisSessionResumeEditorActionOptions('dangerous'))));

		if (!session.currentSpace) {
			const background = dom.append(actions, $('button.secondary')) as HTMLButtonElement;
			background.classList.add(...paradisButtonClasses('secondary'));
			background.disabled = this.resumingCatalogIds.has(session.catalogId);
			background.textContent = localize('paradis.sessionResume.backgroundResume', "バックグラウンドで再開");
			this.detailDisposables.add(dom.addDisposableListener(background, dom.EventType.CLICK, () => this.resume(session, paradisSessionResumeEditorActionOptions('background'))));
		}

		const primary = dom.append(actions, $('button.primary')) as HTMLButtonElement;
		primary.classList.add(...paradisButtonClasses('primary'));
		primary.disabled = this.resumingCatalogIds.has(session.catalogId);
		primary.textContent = primaryLabel;
		this.detailDisposables.add(dom.addDisposableListener(primary, dom.EventType.CLICK, () => this.resume(session, paradisSessionResumeEditorActionOptions('primary'))));
		if (scrollTop !== undefined) {
			transcript.scrollTop = scrollTop;
		}
	}

	private async renderCodeBlock(session: IParadisResumeSession, language: string | undefined, value: string, renderSequence: number, token: CancellationToken): Promise<HTMLElement> {
		if ((language ?? '').toLocaleLowerCase() !== 'mermaid') {
			return this.markdownCodeBlockRenderer.renderCodeBlock(language, value, {});
		}
		const container = $('.paradis-session-resume-mermaid');
		try {
			const rendered = await this.chatOutputRendererService.renderCodeBlock('mermaid', new TextEncoder().encode(value), container, {
				title: localize('paradis.sessionResume.mermaidDiagram', "Mermaid図"),
				chatSessionResource: URI.from({ scheme: 'paradis-session-resume', path: `/sessions/${session.catalogId}` }),
			}, token);
			if (renderSequence !== this.renderSequence) {
				rendered.dispose();
			} else {
				this.detailDisposables.add(rendered);
			}
			return container;
		} catch {
			if (token.isCancellationRequested) {
				return container;
			}
			return this.markdownCodeBlockRenderer.renderCodeBlock(language, value, {});
		}
	}

	private updateSearchMatchNavigator(transcript: HTMLElement, label: HTMLElement | undefined, previous: HTMLButtonElement | undefined, next: HTMLButtonElement | undefined): void {
		if (!label || !previous || !next) {
			return;
		}
		const matches = this.visibleSearchMatches(transcript);
		this.currentSearchMatchIndex = matches.length === 0 ? 0 : Math.min(this.currentSearchMatchIndex, matches.length - 1);
		matches.forEach((match, index) => match.classList.toggle('current', index === this.currentSearchMatchIndex));
		label.textContent = matches.length === 0
			? localize('paradis.sessionResume.noConversationMatches', "会話内の一致なし")
			: localize('paradis.sessionResume.matchPosition', "会話内の一致 {0} / {1}", this.currentSearchMatchIndex + 1, matches.length);
		previous.disabled = matches.length === 0;
		next.disabled = matches.length === 0;
	}

	private moveSearchMatch(transcript: HTMLElement, label: HTMLElement | undefined, previous: HTMLButtonElement | undefined, next: HTMLButtonElement | undefined, delta: -1 | 1): void {
		const matches = this.visibleSearchMatches(transcript);
		if (matches.length === 0) {
			return;
		}
		this.currentSearchMatchIndex = (this.currentSearchMatchIndex + delta + matches.length) % matches.length;
		this.updateSearchMatchNavigator(transcript, label, previous, next);
		matches[this.currentSearchMatchIndex].scrollIntoView({ block: 'center', behavior: 'smooth' });
	}

	private visibleSearchMatches(transcript: HTMLElement): readonly HTMLElement[] {
		return this.renderedSearchMatches
			.filter(match => match.isConnected && transcript.contains(match) && !match.parentElement?.classList.contains('hidden'))
			.sort((a, b) => a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
	}

	private hasRenderedSearchMatch(parent: HTMLElement): boolean {
		return this.renderedSearchMatches.some(match => match.isConnected && parent.contains(match));
	}

	/** 会話を読んで右の欄に出す。`keepShown` なら、読めるまで今出ている会話を残し、中身が同じなら描き直さない。 */
	private async loadPreview(session: IParadisResumeSession, keepShown = false): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		const sequence = ++this.previewSequence;
		const query = this.query;
		const current = () => !this._store.isDisposed && sequence === this.previewSequence && this.selected?.catalogId === session.catalogId && query === this.query;
		this.previewRetry = false;
		if (!keepShown) {
			this.previewLoading = true;
			this.renderDetail();
		}
		let preview: IParadisResumePreview;
		try {
			preview = await this.client.preview(session.catalogId, query || undefined);
		} catch (error) {
			if (!current()) {
				return;
			}
			if (this.loading) {
				// 前の一覧の会話は、もう無いことがある。一覧の取り直しが済んでも残っていれば、そのとき読み直す
				this.previewRetry = true;
				return;
			}
			this.notificationService.error(error);
			preview = { messages: [], truncated: false };
		}
		if (!current()) {
			return;
		}
		this.previewLoading = false;
		if (keepShown && this.previewTruncated === preview.truncated && JSON.stringify(this.previewMessages) === JSON.stringify(preview.messages)) {
			return;
		}
		this.previewMessages = preview.messages;
		this.previewTruncated = preview.truncated;
		this.renderDetail(keepShown);
	}

	/**
	 * 再開の直前に、会話が今もあるかを確かめる。一覧が前に取ったままか古ければ、取り直しを待って今の会話を返す。もう無ければ
	 * undefined。取り直せない・時間がかかりすぎるときは、持っている会話で続ける（無ければ CLI が知らせる）。
	 */
	private async confirmSession(session: IParadisResumeSession): Promise<IParadisResumeSession | undefined> {
		return await this.freshen() ? this.currentSession(session) : session;
	}

	/** 一覧が前に取ったままか古ければ、取り直しを待つ。取り直せたら true。 */
	private async freshen(): Promise<boolean> {
		if (!this.loading && this.listedAt !== undefined && Date.now() - this.listedAt < FRESH_LIST_MS) {
			return false;
		}
		const before = this.listedAt;
		await raceTimeout(this.loading && this.refreshing ? this.refreshing : this.refreshController.requestImmediate(), CONFIRM_LIMIT_MS);
		return this.listedAt !== before;
	}

	/** 会話を今の一覧で引き直す。もう無ければ undefined。 */
	private currentSession(session: IParadisResumeSession): IParadisResumeSession | undefined {
		// 答えなかったマシン（切れている SSH 先など）の会話と、上限の件数から押し出された会話は、一覧に無くても消えたとは限らない
		return this.sessions.find(candidate => candidate.catalogId === session.catalogId) ?? (this.client.mayStillExist(session.catalogId) ? session : undefined);
	}

	/** アーカイブ済みを含めずに取った一覧なので出ていないだけの会話か（消えたとは限らない）。 */
	private isHiddenArchive(session: IParadisResumeSession): boolean {
		return session.archived && !this.listedArchived;
	}

	private async resume(picked: IParadisResumeSession, options: IParadisSessionResumeEditorOptions): Promise<void> {
		if (this.resumingCatalogIds.has(picked.catalogId) || this.multiSelect.running) {
			return;
		}
		this.resumingCatalogIds.add(picked.catalogId);
		this.renderDetail(true);
		try {
			const session = await this.confirmSession(picked);
			if (this._store.isDisposed) {
				return;
			}
			if (!session) {
				this.notificationService.error(paradisResumeSessionGoneMessage());
				return;
			}
			if (!this.spaces.some(candidate => candidate.stateKey === session.spaceStateKey)) {
				this.notificationService.error(paradisResumeSpaceMissingMessage());
				return;
			}
			const outcome = await paradisLaunchResumeSession({ instantiationService: this.instantiationService, workspaceSwitchService: this.workspaceSwitchService, dialogService: this.dialogService }, this.client, session, this.spaces, options);
			if (outcome !== 'launched') {
				return;
			}
			// 再開できたらこのダイアログの役目は終わり。開いたままだと再開先の作業を隠してしまう。
			this.close();
			return;
		} catch (error) {
			reportParadisDiagnosticError('owned', 'session-resume', 'resume-launch-failed', error, {
				safe_agent: picked.agent,
			});
			this.notificationService.error(error);
		} finally {
			this.resumingCatalogIds.delete(picked.catalogId);
			if (!this._store.isDisposed) {
				this.renderDetail(true);
			}
		}
	}
}
