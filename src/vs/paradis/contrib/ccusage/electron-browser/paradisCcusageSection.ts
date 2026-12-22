/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE コメント)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ccusage ダッシュボードの描画本体。ccusage CLI の集計結果(shared process 経由)を
// KPI カード・モデル別積み上げバー・トークン推移・プロジェクト/セッション一覧として描画する。
// ツールバーの Cost/Tokens セグメントでメトリックを切り替えられる。系列色は常にコスト降順で
// 固定割り当てし、メトリック切替で色が入れ替わらないようにしている。
// チャートは素の SVG DOM で構築し、workbench テーマのCSS変数+固定のカテゴリカルパレット
// (ダーク/ライト両方で色覚多様性・コントラスト検証済み)を使う。
//
// タブ(EditorPane)と統合ダイアログのどちらからも同じ中身を出せるよう、ここはホストに
// 依存しない。幅と可視状態はホストから layout()/setVisible() で渡してもらう。

import './media/paradisCcusage.css';
import * as dom from '../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { fromNow } from '../../../../base/common/date.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { basename } from '../../../../base/common/path.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { paradisButtonClasses } from '../../../browser/paradisButton.js';
import { attachParadisChartKeyboard, paradisChartAriaLabel, paradisChartPointText } from '../../../browser/paradisChartKeyboard.js';
import { PARADIS_TABLE_CLASS } from '../../../browser/paradisCard.js';
import { renderParadisProgress } from '../../../browser/paradisProgress.js';
import { ParadisSegmented } from '../../../browser/paradisSegmented.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { IParadisCostDay, IParadisRepoUsageResult, paradisActivityDayKey, paradisAllocateSpaceCosts } from '../../agentActivity/common/paradisAgentActivity.js';
import { PARADIS_REPO_OUTSIDE_KEY } from '../../agentActivity/common/paradisRepoIdentity.js';
import { ParadisAgentActivityClient } from '../../agentActivity/electron-browser/paradisAgentActivityClient.js';
import { IParadisClaudeContextBreakdown, IParadisClaudeContextPeriod } from '../../claudeMod/common/paradisClaudeContextBreakdown.js';
import { ParadisClaudeContextClient } from '../../claudeMod/electron-browser/paradisClaudeContextClient.js';
import { ColorScheme } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IParadisUsageSection } from '../../usageDashboard/electron-browser/paradisUsageSection.js';
import { ParadisCcusageAgent, paradisCcusageAgentForModel, paradisCcusageIsUnpriced, paradisCcusageUnpricedModels } from '../common/paradisCcusage.js';
import { PARADIS_CCUSAGE_OTHER_COLOR, PARADIS_CCUSAGE_SERIES_DARK, PARADIS_CCUSAGE_SERIES_LIGHT, paradisFormatPricedUsd, paradisFormatTokens, paradisFormatUsd } from '../common/paradisCcusageFormat.js';
import { IParadisContextViewOptions, paradisRenderContextBreakdown, paradisRenderContextPeriodCard } from './paradisCcusageContextView.js';
import { FETCH_WINDOW_DAYS, IParadisCcusageDashboardData, IParadisCcusageDayData, IParadisCcusageModelSlice, PARADIS_CCUSAGE_DESKTOP_DASHBOARD_REPORTS, ParadisCcusageClient } from './paradisCcusageClient.js';

const $ = dom.$;

/** カテゴリカルパレット(モデル系列)。並べ替えないこと（paradisCcusageFormat.ts）。 */
const SERIES_DARK = PARADIS_CCUSAGE_SERIES_DARK;
const SERIES_LIGHT = PARADIS_CCUSAGE_SERIES_LIGHT;
/** プロジェクト別(量の軸)用の順次パレット(濃い=大きい)。 */
const SEQ_DARK = ['#184f95', '#256abf', '#3987e5', '#6da7ec', '#9ec5f4'];
const SEQ_LIGHT = ['#0d366b', '#184f95', '#256abf', '#3987e5', '#86b6ef'];
/** 「その他」に畳んだ系列のニュートラル色。 */
const OTHER_COLOR = PARADIS_CCUSAGE_OTHER_COLOR;

/** 積み上げ対象のモデル数上限(超過分は「その他」へ畳む)。 */
const MAX_MODEL_SERIES = 7;
const MAX_PROJECT_ROWS = 5;
const MAX_SESSION_ROWS = 8;

type AgentFilter = 'all' | ParadisCcusageAgent;

/** ダッシュボードの表示メトリック。コスト換算(USD)か token 消費量か。 */
type ParadisCcusageMetric = 'cost' | 'tokens';

/** 期間プリセット。'custom' のときは常に customRange が設定されている。 */
type ParadisCcusagePresetKey = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | '7d' | '30d' | '90d' | 'custom';
/** チャートの表示単位。7日未満の期間では daily に強制される(effectiveGranularity 参照)。 */
type ParadisCcusageGranularity = 'daily' | 'weekly';

/** `YYYY-MM-DD` を「11/9」の形にする。 */
function formatMonthDay(value: string): string {
	const [, month, day] = value.split('-');
	return `${Number(month)}/${Number(day)}`;
}

/** 粒度のプルダウンの選択肢。 */
const GRANULARITY_OPTIONS = [
	{ value: 'daily', label: localize('paradis.ccusage.granularity.daily', "日別") },
	{ value: 'weekly', label: localize('paradis.ccusage.granularity.weekly', "週別") },
];

interface IDateRange {
	/** YYYY-MM-DD、この日を含む。 */
	readonly from: string;
	/** YYYY-MM-DD、この日を含む。 */
	readonly to: string;
}

/** 日別/週別チャートの1本のバー・ポイントに対応する集計単位。 */
interface IBucket {
	/** ソート用キー(バケット開始日、YYYY-MM-DD)。 */
	readonly key: string;
	/** X軸目盛り用の短いラベル(例: "7/4")。 */
	readonly axisLabel: string;
	/** ツールチップ見出し用のラベル(daily は正確な日付、weekly は "Week of 7/4" 形式)。 */
	readonly tooltipLabel: string;
	readonly models: IParadisCcusageModelSlice[];
}

interface IModelTotal {
	readonly model: string;
	readonly agent: ParadisCcusageAgent;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	cacheCreationTokens: number;
	cacheReadTokens: number;
	missingPricing?: boolean;
}

/**
 * ccusage ダッシュボードの中身一式。EditorPane タブと統合ダイアログの両方が
 * この1クラスを包む。
 */
export class ParadisCcusageSection extends Disposable implements IParadisUsageSection {

	readonly element: HTMLElement;

	private readonly body: HTMLElement;
	private readonly tooltip: HTMLElement;
	private readonly updatedLabel: HTMLElement;
	private readonly periodSeg: ParadisSegmented<ParadisCcusagePresetKey>;
	private readonly otherPeriodSelect: ParadisSelect;
	/** 適用したカスタムの期間（押すと日付の欄を開き直す）。 */
	private readonly customRangeButton: HTMLButtonElement;
	private readonly granularitySelect: ParadisSelect;
	private readonly metricSelect: ParadisSelect;
	private readonly agentSelect: ParadisSelect;
	private readonly customRangeRow: HTMLElement;
	private readonly customFromInput: HTMLInputElement;
	private readonly customToInput: HTMLInputElement;

	private readonly client: ParadisCcusageClient;
	/** リポジトリ別の束ね方（会話ログの作業フォルダ）を取る先。 */
	private readonly activityClient: ParadisAgentActivityClient;
	private repoData: IParadisRepoUsageResult | undefined;
	private repoError: string | undefined;
	private repoSequence = 0;
	/** 中身（クローン・ワークツリー）を開いているリポジトリ。 */
	private readonly expandedRepos = new Set<string>();
	/** コンテキストの内訳（同梱の mod が取り、shared process が会話ごとに保存したもの）を取る先。 */
	private readonly contextClient: ParadisClaudeContextClient;
	/** 選んでいる期間の内訳（会話ごとの一番大きかった時点で集計）。undefined は読み込み中。 */
	private periodContext: IParadisClaudeContextPeriod | undefined;
	private periodContextError: string | undefined;
	/** 内訳を取った期間（`from|to`）。期間を替えたら取り直す。 */
	private periodContextKey: string | undefined;
	private periodContextSequence = 0;
	/** 「最近のセッション」から開いた会話の保存した内訳（null は保存が無い）。 */
	private readonly savedContext = new Map<string, IParadisClaudeContextBreakdown | null>();
	/** 「最近のセッション」で内訳を開いている会話。 */
	private readonly expandedContext = new Set<string>();
	/** 見えている間だけ、内訳が変わったら取り直す。 */
	private readonly contextListener = this._register(new MutableDisposable<IDisposable>());
	private readonly warmLease = this._register(new MutableDisposable<IDisposable>());
	private readonly bodyDisposables = this._register(new DisposableStore());
	private readonly relayoutScheduler = this._register(new RunOnceScheduler(() => this.renderBody(), 100));

	private presetKey: ParadisCcusagePresetKey = '30d';
	private customRange: IDateRange | undefined;
	private granularity: ParadisCcusageGranularity = 'daily';
	private metric: ParadisCcusageMetric = 'cost';
	private agentFilter: AgentFilter = 'all';
	private data: IParadisCcusageDashboardData | undefined;
	private lastError: string | undefined;
	private loading = false;
	/** 今の読み込みがキャッシュを使わずに取り直しているか。 */
	private loadingBypassesCache = false;
	/** 読み込み中に「キャッシュを使わずに更新」が押された。終わったらもう一度取り直す。 */
	private pendingBypassRefresh = false;
	private lastRenderedWidth = 0;
	private lastTooltipSignature: string | undefined;
	/** ホストから layout() で渡された幅。DOM を実測できない場面のチャート幅に使う。 */
	private availableWidth = 900;
	private visible = false;

	constructor(
		@IThemeService private readonly themeService: IThemeService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
		@IContextViewService contextViewService: IContextViewService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		this.client = instantiationService.createInstance(ParadisCcusageClient);
		this.activityClient = instantiationService.createInstance(ParadisAgentActivityClient);
		this.contextClient = instantiationService.createInstance(ParadisClaudeContextClient);
		this._register(this.themeService.onDidColorThemeChange(() => this.renderBody()));

		this.element = $('.paradis-ccusage');

		// フィルター行(1行・下の全カードに適用)
		const toolbar = dom.append(this.element, $('.paradis-ccusage-toolbar'));

		// UI キットの段 4（Q600）: 毎日替える期間の 4 つだけを切り替えの組に残し、ほかの期間・粒度・単位・エージェントは
		// プルダウンにして 1 段に収める（以前は 5 組 18 個のボタン）。更新のボタンは統合のモーダルの見出しの帯の 1 つにまとめる。
		this.periodSeg = this._register(new ParadisSegmented<ParadisCcusagePresetKey>(toolbar, {
			ariaLabel: localize('paradis.ccusage.period.aria', "期間"),
			value: this.presetKey,
			items: [
				{ value: 'today', label: localize('paradis.ccusage.period.today', "今日") },
				{ value: '7d', label: localize('paradis.ccusage.period.7d', "7日間") },
				{ value: '30d', label: localize('paradis.ccusage.period.30d', "30日間") },
				{ value: '90d', label: localize('paradis.ccusage.period.90d', "90日間") },
			],
		}));
		this._register(this.periodSeg.onDidChange(key => this.setPreset(key)));

		this.otherPeriodSelect = this._register(new ParadisSelect(toolbar, contextViewService, configurationService, [
			{ value: '', label: localize('paradis.ccusage.period.other', "ほかの期間") },
			{ value: 'yesterday', label: localize('paradis.ccusage.period.yesterday', "昨日") },
			{ value: 'thisWeek', label: localize('paradis.ccusage.period.thisWeek', "今週") },
			{ value: 'lastWeek', label: localize('paradis.ccusage.period.lastWeek', "先週") },
			{ value: 'custom', label: localize('paradis.ccusage.period.custom', "カスタム…") },
		], '', { ariaLabel: localize('paradis.ccusage.period.otherAria', "ほかの期間") }));
		this._register(this.otherPeriodSelect.onDidChange(value => {
			if (value === 'custom') {
				this.openCustomRangePanel();
			} else if (value === 'yesterday' || value === 'thisWeek' || value === 'lastWeek') {
				this.setPreset(value);
			} else {
				this.updateFilterButtons();
			}
		}));
		// カスタムの期間を適用した後は、その範囲（「11/1〜11/9」）を押すと日付の欄を開き直せる。
		// プルダウンは同じ「カスタム…」を選び直しても知らせないので、開き直す入口はここ
		this.customRangeButton = dom.append(toolbar, $('button.paradis-ccusage-custom-range-button')) as HTMLButtonElement;
		this.customRangeButton.classList.add(...paradisButtonClasses('secondary', true));
		this.customRangeButton.type = 'button';
		this.customRangeButton.hidden = true;
		this._register(dom.addDisposableListener(this.customRangeButton, dom.EventType.CLICK, () => this.openCustomRangePanel()));

		this.granularitySelect = this._register(new ParadisSelect(toolbar, contextViewService, configurationService, GRANULARITY_OPTIONS, this.granularity, { ariaLabel: localize('paradis.ccusage.granularity.aria', "粒度") }));
		this._register(this.granularitySelect.onDidChange(value => this.setGranularity(value === 'weekly' ? 'weekly' : 'daily')));

		this.metricSelect = this._register(new ParadisSelect(toolbar, contextViewService, configurationService, [
			{ value: 'cost', label: localize('paradis.ccusage.metric.cost', "コスト") },
			{ value: 'tokens', label: localize('paradis.ccusage.metric.tokens', "トークン") },
		], this.metric, { ariaLabel: localize('paradis.ccusage.metric.aria', "単位") }));
		this._register(this.metricSelect.onDidChange(value => this.setMetric(value === 'tokens' ? 'tokens' : 'cost')));

		this.agentSelect = this._register(new ParadisSelect(toolbar, contextViewService, configurationService, [
			{ value: 'all', label: localize('paradis.ccusage.agent.all', "すべてのエージェント") },
			{ value: 'claude', label: 'Claude Code' },
			{ value: 'codex', label: 'Codex' },
			{ value: 'gemini', label: 'Gemini' },
		], this.agentFilter, { ariaLabel: localize('paradis.ccusage.agent.aria', "エージェント") }));
		this._register(this.agentSelect.onDidChange(value => this.setAgentFilter(value as AgentFilter)));

		dom.append(toolbar, $('.paradis-ccusage-toolbar-spacer'));
		this.updatedLabel = dom.append(toolbar, $('.paradis-ccusage-updated'));

		// 「カスタム…」選択時にツールバー下に開く日付範囲入力(常に取得済みの90日窓の中に制限)
		this.customRangeRow = dom.append(this.element, $('.paradis-ccusage-custom-range'));
		this.customFromInput = dom.append(this.customRangeRow, $('input')) as HTMLInputElement;
		this.customFromInput.type = 'date';
		dom.append(this.customRangeRow, $('span.arrow')).textContent = '→';
		this.customToInput = dom.append(this.customRangeRow, $('input')) as HTMLInputElement;
		this.customToInput.type = 'date';
		const applyButton = dom.append(this.customRangeRow, $('button')) as HTMLButtonElement;
		applyButton.classList.add(...paradisButtonClasses('secondary', true));
		applyButton.textContent = localize('paradis.ccusage.customRange.apply', "適用");
		this._register(dom.addDisposableListener(applyButton, dom.EventType.CLICK, () => this.applyCustomRange()));
		// 適用せずに閉じる（Esc でも）。期間は開く前のまま
		const closeButton = dom.append(this.customRangeRow, $('button.paradis-ccusage-custom-range-close')) as HTMLButtonElement;
		closeButton.classList.add(...paradisButtonClasses('ghost', true));
		closeButton.textContent = localize('paradis.ccusage.customRange.close', "閉じる");
		this._register(dom.addDisposableListener(closeButton, dom.EventType.CLICK, () => this.closeCustomRangePanel()));
		this._register(dom.addDisposableListener(this.customRangeRow, dom.EventType.KEY_DOWN, event => {
			if (new StandardKeyboardEvent(event).equals(KeyCode.Escape)) {
				dom.EventHelper.stop(event, true);
				this.closeCustomRangePanel();
			}
		}));

		this.body = dom.append(this.element, $('.paradis-ccusage-body'));
		this.tooltip = dom.append(this.element, $('.paradis-ccusage-tooltip'));

		this.updateFilterButtons();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.updateWarmLease();
		if (visible) {
			this.ensureLoaded();
			if (this.contextListener.value === undefined) {
				// 応答が終わって内訳が増えたら、今の期間の内訳と開いている保存した内訳を取り直す
				this.contextListener.value = this.contextClient.onDidChange(() => {
					this.savedContext.clear();
					for (const sessionId of this.expandedContext) {
						this.loadSavedContext(sessionId);
					}
					this.loadPeriodContext(this.currentRange(), true);
				});
			}
		} else {
			this.contextListener.clear();
		}
	}

	/**
	 * 期間の内訳を取る（期間を替えたとき・内訳が変わったとき）。期間は画面の期間の選択（日付、両端を含む）で、
	 * 内訳の側は最後の応答の時刻で入れる会話を決める。
	 */
	private loadPeriodContext(range: IDateRange, force = false): void {
		const key = `${range.from}|${range.to}`;
		if (!force && key === this.periodContextKey) {
			return;
		}
		if (key !== this.periodContextKey) {
			this.periodContext = undefined;
			this.periodContextError = undefined;
		}
		this.periodContextKey = key;
		const sequence = ++this.periodContextSequence;
		this.contextClient.period(parseLocalDate(range.from).getTime(), addDaysLocal(parseLocalDate(range.to), 1).getTime() - 1).then(period => {
			if (sequence !== this.periodContextSequence) {
				return;
			}
			this.periodContext = period;
			this.periodContextError = undefined;
			this.scheduleContextRender();
		}, (error: unknown) => {
			if (sequence !== this.periodContextSequence) {
				return;
			}
			this.periodContextError = error instanceof Error ? error.message : String(error);
			this.scheduleContextRender();
		});
	}

	/**
	 * この期間の Claude Code の会話の数（「最近のセッション」と同じく、最終アクティビティの日で数える。Claude のモデルを
	 * 使った会話だけ）。SSH の窓では ccusage は接続先で走り、内訳の保存は手元の Para Code がどのマシンの会話も持つので、
	 * 母数がそろわない。そのときは undefined を返し、カードは保存した会話の数だけを出す。
	 */
	private claudeConversationsIn(range: IDateRange): number | undefined {
		if (this.remoteAgentService.getConnection()) {
			return undefined;
		}
		return (this.data?.sessions ?? []).filter(session => {
			if (session.lastActivity === undefined || !session.models.some(model => paradisCcusageAgentForModel(model) === 'claude')) {
				return false;
			}
			const day = localDateString(new Date(session.lastActivity));
			return day >= range.from && day <= range.to;
		}).length;
	}

	private scheduleContextRender(): void {
		if (this.data) {
			this.relayoutScheduler.schedule();
		}
	}

	private toggleContext(sessionId: string): void {
		if (!this.expandedContext.delete(sessionId)) {
			this.expandedContext.add(sessionId);
			if (!this.savedContext.has(sessionId)) {
				this.loadSavedContext(sessionId);
			}
		}
		this.renderBody();
	}

	/** 「最近のセッション」で開いた会話の、保存した最後の内訳を取る。 */
	private loadSavedContext(sessionId: string): void {
		this.contextClient.session(sessionId).then(breakdown => {
			this.savedContext.set(sessionId, breakdown ?? null);
			this.scheduleContextRender();
		}, () => {
			this.savedContext.set(sessionId, null);
			this.scheduleContextRender();
		});
	}

	private get contextViewOptions(): IParadisContextViewOptions {
		return { palette: this.seriesPalette, otherColor: OTHER_COLOR, disposables: this.bodyDisposables };
	}

	/** まだ一度も取れていなければ初回取得を始める。取得中/取得済みなら何もしない。 */
	ensureLoaded(): void {
		if (!this.data && !this.loading) {
			this.refresh();
		}
	}

	layout(width: number): void {
		const changed = Math.abs(width - this.lastRenderedWidth) > 4;
		this.availableWidth = width;
		if (this.data && changed) {
			this.relayoutScheduler.schedule();
		}
	}

	focus(): void {
		this.body.focus();
	}

	private updateWarmLease(): void {
		if (this.visible) {
			this.warmLease.value ??= this.client.createDashboardWarmLease(PARADIS_CCUSAGE_DESKTOP_DASHBOARD_REPORTS);
		} else {
			this.warmLease.clear();
		}
	}

	private setPreset(key: ParadisCcusagePresetKey): void {
		if (this.presetKey === key && !this.customRange) {
			return;
		}
		this.presetKey = key;
		this.customRange = undefined;
		this.customRangeRow.classList.remove('open');
		this.updateFilterButtons();
		// データは常に90日分保持しているので、期間切り替えは再描画(日付スライス)だけで済む
		this.renderBody();
	}

	private setGranularity(granularity: ParadisCcusageGranularity): void {
		if (this.granularity === granularity) {
			return;
		}
		this.granularity = granularity;
		this.updateFilterButtons();
		this.renderBody();
	}

	private setMetric(metric: ParadisCcusageMetric): void {
		if (this.metric === metric) {
			return;
		}
		this.metric = metric;
		this.updateFilterButtons();
		// データは同じ90日窓を使い回すので、切替は再描画だけで済む
		this.renderBody();
	}

	/** 「カスタム…」を選んだとき、ツールバーの下に日付の欄を開く。適用するまで期間は替えない。 */
	private openCustomRangePanel(): void {
		// 開くたびに範囲(取得済みの90日窓)を最新化する。タブを長時間開きっぱなしでも日付がずれない。
		const today = new Date();
		const minStr = localDateString(addDaysLocal(today, -(FETCH_WINDOW_DAYS - 1)));
		const maxStr = localDateString(today);
		this.customFromInput.min = minStr;
		this.customFromInput.max = maxStr;
		this.customToInput.min = minStr;
		this.customToInput.max = maxStr;
		this.customFromInput.value ||= this.customRange?.from ?? minStr;
		this.customToInput.value ||= this.customRange?.to ?? maxStr;
		this.customRangeRow.classList.add('open');
		this.updateFilterButtons();
	}

	/** 日付の欄を適用せずに閉じ、フォーカスを開いた所（範囲のボタンかプルダウン）へ戻す。 */
	private closeCustomRangePanel(): void {
		if (!this.customRangeRow.classList.contains('open')) {
			return;
		}
		this.customRangeRow.classList.remove('open');
		this.updateFilterButtons();
		if (!this.customRangeButton.hidden) {
			this.customRangeButton.focus();
		} else {
			this.otherPeriodSelect.focus();
		}
	}

	private applyCustomRange(): void {
		if (!this.customFromInput.value || !this.customToInput.value) {
			return;
		}
		// <input type=date> の min/max はピッカー操作の補助でしかなく、値そのものは窓外でも
		// 確定しうる(特にタブを日をまたいで開きっぱなしにした場合)ため、取得済みの90日窓へ改めてクランプする。
		const today = new Date();
		const minStr = localDateString(addDaysLocal(today, -(FETCH_WINDOW_DAYS - 1)));
		const maxStr = localDateString(today);
		const clamp = (value: string) => value < minStr ? minStr : (value > maxStr ? maxStr : value);
		let from = clamp(this.customFromInput.value);
		let to = clamp(this.customToInput.value);
		if (from > to) {
			[from, to] = [to, from];
		}
		this.customRange = { from, to };
		this.presetKey = 'custom';
		this.customRangeRow.classList.remove('open');
		this.updateFilterButtons();
		this.renderBody();
	}

	/** 選択中のプリセット/カスタム範囲を日付レンジ(両端含む)として返す。 */
	private currentRange(): IDateRange {
		return this.customRange ?? presetRange(this.presetKey, new Date());
	}

	/** 週別表示は最低7日分ないと意味がないため、短い期間では強制的に daily にする。 */
	private effectiveGranularity(rangeDays: number): ParadisCcusageGranularity {
		return rangeDays < 7 ? 'daily' : this.granularity;
	}

	/** 選択中のプリセットに対応する期間の説明(「last 30 days」等)。 */
	private periodSuffix(): string {
		if (this.customRange) {
			return localize('paradis.ccusage.kpi.periodCustom', "カスタム範囲");
		}
		switch (this.presetKey) {
			case 'today': return localize('paradis.ccusage.kpi.periodToday', "今日");
			case 'yesterday': return localize('paradis.ccusage.kpi.periodYesterday', "昨日");
			case 'thisWeek': return localize('paradis.ccusage.kpi.periodThisWeek', "今週");
			case 'lastWeek': return localize('paradis.ccusage.kpi.periodLastWeek', "先週");
			case '7d': return localize('paradis.ccusage.kpi.periodDays', "直近{0}日間", 7);
			case '30d': return localize('paradis.ccusage.kpi.periodDays', "直近{0}日間", 30);
			case '90d': return localize('paradis.ccusage.kpi.periodDays', "直近{0}日間", 90);
			case 'custom': return localize('paradis.ccusage.kpi.periodCustom', "カスタム範囲");
		}
	}

	/** KPI カードの「コスト/token」見出しを選択中のプリセットに合わせて出し分ける。 */
	private periodLabel(noun: string): string {
		return localize('paradis.ccusage.kpi.labeled', "{0}（{1}）", noun, this.periodSuffix());
	}

	private setAgentFilter(agent: AgentFilter): void {
		if (this.agentFilter === agent) {
			return;
		}
		this.agentFilter = agent;
		this.updateFilterButtons();
		this.renderBody();
	}

	private updateFilterButtons(): void {
		const customOpen = this.customRangeRow.classList.contains('open');
		// 組の 4 つのどれかを選んでいるときだけ組に印を付け、ほかの期間はプルダウンに出す
		const inSeg = !this.customRange && !customOpen && (this.presetKey === 'today' || this.presetKey === '7d' || this.presetKey === '30d' || this.presetKey === '90d');
		this.periodSeg.value = inSeg ? this.presetKey : undefined;
		this.otherPeriodSelect.value = this.customRange || customOpen ? 'custom' : (inSeg ? '' : this.presetKey);
		this.customRangeButton.hidden = !this.customRange;
		if (this.customRange) {
			const label = localize('paradis.ccusage.customRange.label', "{0}〜{1}", formatMonthDay(this.customRange.from), formatMonthDay(this.customRange.to));
			this.customRangeButton.textContent = label;
			this.customRangeButton.setAttribute('aria-label', localize('paradis.ccusage.customRange.change', "カスタムの期間 {0} を変える", label));
		}

		const range = this.currentRange();
		const rangeDays = spanDaysInclusive(range.from, range.to);
		const effective = this.effectiveGranularity(rangeDays);
		// 週別は 7 日以上の期間でだけ選べる（短い期間では日別だけを出す）
		this.granularitySelect.setOptions(rangeDays < 7 ? GRANULARITY_OPTIONS.filter(option => option.value === 'daily') : GRANULARITY_OPTIONS, effective);
		this.granularitySelect.element.title = rangeDays < 7 ? localize('paradis.ccusage.granularity.tooShort', "選択した期間が短すぎるため、週別表示はできません") : '';
		this.agentSelect.value = this.agentFilter;
		this.metricSelect.value = this.metric;
	}

	async refresh(bypassCache = false): Promise<void> {
		if (this.loading) {
			// 初回の遅い集計中に更新ボタンが押されたら、捨てずに覚えておき、終わってから取り直す
			// （今の読み込みはキャッシュを使っているかもしれず、そのまま古い結果を見せてしまう）。
			if (bypassCache && !this.loadingBypassesCache) {
				this.pendingBypassRefresh = true;
			}
			return;
		}
		this.loading = true;
		this.loadingBypassesCache = bypassCache;
		this.lastError = undefined;
		if (this.data) {
			// 再取得中は前回の描画を薄く保持する(スケルトンやレイアウトジャンプを避ける)
			this.body.classList.add('stale');
		} else {
			dom.clearNode(this.body);
			const message = dom.append(this.body, $('.paradis-ccusage-message'));
			dom.append(message, $(`span${ThemeIcon.asCSSSelector(Codicon.loading)}.codicon-modifier-spin`));
			message.appendChild(this.body.ownerDocument.createTextNode(
				localize('paradis.ccusage.loading', "ccusage でデータを集計しています… 初回は少し時間がかかることがあります")));
		}
		void this.refreshRepos(bypassCache);
		try {
			this.data = await this.client.fetchDashboard(bypassCache, PARADIS_CCUSAGE_DESKTOP_DASHBOARD_REPORTS);
		} catch (error) {
			this.lastError = error instanceof Error ? error.message : String(error);
		} finally {
			this.loading = false;
			this.loadingBypassesCache = false;
			this.body.classList.remove('stale');
			this.renderBody();
		}
		if (this.pendingBypassRefresh && !this._store.isDisposed) {
			this.pendingBypassRefresh = false;
			await this.refresh(true);
		}
	}

	/**
	 * リポジトリ別の束ね方を取り直す（取れたら描き直す）。SSH の窓では会話ログが手元に無いので取らない。
	 * 期間の切り替えは描き直すだけで済むよう、ダッシュボードと同じ 90 日分を取る。
	 */
	private async refreshRepos(bypassCache: boolean): Promise<void> {
		if (this.remoteAgentService.getConnection()) {
			return;
		}
		const sequence = ++this.repoSequence;
		this.repoError = undefined;
		const today = new Date();
		const since = paradisActivityDayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (FETCH_WINDOW_DAYS - 1)));
		try {
			const result = await this.activityClient.repoUsage({ since, until: paradisActivityDayKey(today), bypassCache });
			if (sequence === this.repoSequence) {
				this.repoData = result;
			}
		} catch (error) {
			if (sequence === this.repoSequence) {
				this.repoError = error instanceof Error ? error.message : String(error);
			}
		} finally {
			if (sequence === this.repoSequence && !this._store.isDisposed) {
				if (this.data) {
					this.renderBody();
				}
			}
		}
	}

	// ---------- rendering ----------

	private get isLightTheme(): boolean {
		const type = this.themeService.getColorTheme().type;
		return type === ColorScheme.LIGHT || type === ColorScheme.HIGH_CONTRAST_LIGHT;
	}

	private get seriesPalette(): readonly string[] {
		return this.isLightTheme ? SERIES_LIGHT : SERIES_DARK;
	}

	private get seqPalette(): string[] {
		return this.isLightTheme ? SEQ_LIGHT : SEQ_DARK;
	}

	private renderBody(): void {
		this.bodyDisposables.clear();
		dom.clearNode(this.body);
		this.hideTooltip();
		this.lastRenderedWidth = this.availableWidth;

		this.updatedLabel.textContent = this.data
			? localize('paradis.ccusage.updatedAt', "更新: {0}", new Date(this.data.fetchedAt).toLocaleTimeString())
			: '';

		if (this.lastError && !this.data) {
			const message = dom.append(this.body, $('.paradis-ccusage-message'));
			dom.append(message, $(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`));
			message.appendChild(this.body.ownerDocument.createTextNode(
				localize('paradis.ccusage.error', "ccusage の実行に失敗しました: {0}\n\nccusage をインストールする（例: `npm i -g ccusage`）か、設定で \"paradis.ccusage.executablePath\" を指定してください。", this.lastError)));
			return;
		}
		if (!this.data) {
			return;
		}

		const range = this.currentRange();
		const days = this.filterDaysInRange(this.data.days, range);
		const totals = this.computeModelTotals(days);

		if (this.data.failedReports.length > 0) {
			const note = dom.append(this.body, $('.paradis-ccusage-note'));
			note.textContent = localize('paradis.ccusage.partial', "一部のレポートを読み込めませんでした: {0}", this.data.failedReports.join(', '));
		}
		if (this.lastError) {
			const note = dom.append(this.body, $('.paradis-ccusage-note'));
			note.textContent = localize('paradis.ccusage.refreshFailed', "更新に失敗しました（前回のデータを表示中）: {0}", this.lastError);
		}

		if (totals.length === 0) {
			const message = dom.append(this.body, $('.paradis-ccusage-message'));
			message.textContent = localize('paradis.ccusage.noData', "選択した期間・エージェントの利用データが見つかりません。");
			return;
		}

		const rangeDays = spanDaysInclusive(range.from, range.to);
		const granularity = this.effectiveGranularity(rangeDays);
		const buckets = computeBuckets(days, granularity);

		// ccusage の価格表がまだ知らないモデルは金額が 0 になる。合計が実際より少ないことを 1 行で知らせる
		// （価格は足さず ccusage の更新を待つ。q.html Q603）
		const unpricedNames = this.unpricedModelNames(totals);
		if (unpricedNames !== undefined) {
			const note = dom.append(this.body, $('.paradis-ccusage-note'));
			note.textContent = localize('paradis.ccusage.unpricedNote', "{0} は使用量の集計がまだ価格に対応していないため、金額に含まれていません", unpricedNames);
		}

		this.renderKpis(this.body, days, totals);
		this.renderBlockCard(this.body);

		// 左の列は時間の流れ（日別 → トークン推移 → 最近のセッション）、右の列は内訳（モデル別 → リポジトリ別）。
		// 列ごとに縦に積むので、片方が長くても途中に空きができない（Q537 の 13 A）
		const columns = dom.append(this.body, $('.paradis-ccusage-columns'));
		const left = dom.append(columns, $('.paradis-ccusage-col'));
		const right = dom.append(columns, $('.paradis-ccusage-col'));
		this.renderDailyChart(dom.append(left, $('.paradis-ccusage-card')), buckets, totals, granularity);
		this.renderTokenTrend(dom.append(left, $('.paradis-ccusage-card')), buckets, granularity);
		if (this.agentFilter === 'all' || this.agentFilter === 'claude') {
			this.renderSessions(dom.append(left, $('.paradis-ccusage-card')), range);
		}
		if (this.agentFilter === 'all' || this.agentFilter === 'claude') {
			// 選んでいる期間の Claude Code の会話のコンテキストの内訳（q.html Q576 案 A）
			this.loadPeriodContext(range);
			paradisRenderContextPeriodCard(dom.append(right, $('.paradis-ccusage-card')), {
				title: this.periodLabel(localize('paradis.ccusage.contextPeriod.title', "コンテキストの内訳")),
				period: this.periodContext,
				error: this.periodContextError,
				conversationsInRange: this.claudeConversationsIn(range),
			}, this.contextViewOptions);
		}
		this.renderModelBreakdown(dom.append(right, $('.paradis-ccusage-card')), totals);
		this.renderRepos(dom.append(right, $('.paradis-ccusage-card')), range);
	}

	private filterDaysInRange(days: IParadisCcusageDayData[], range: IDateRange): IParadisCcusageDayData[] {
		const inPeriod = days.filter(day => day.date >= range.from && day.date <= range.to);
		if (this.agentFilter === 'all') {
			return inPeriod;
		}
		return inPeriod.map(day => ({ date: day.date, models: day.models.filter(m => m.agent === this.agentFilter) }));
	}

	private computeModelTotals(days: IParadisCcusageDayData[]): IModelTotal[] {
		const byModel = new Map<string, IModelTotal>();
		for (const day of days) {
			for (const slice of day.models) {
				let total = byModel.get(slice.model);
				if (!total) {
					total = { model: slice.model, agent: slice.agent, cost: 0, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 };
					byModel.set(slice.model, total);
				}
				total.cost += slice.cost;
				total.inputTokens += slice.inputTokens;
				total.outputTokens += slice.outputTokens;
				total.cacheCreationTokens += slice.cacheCreationTokens;
				total.cacheReadTokens += slice.cacheReadTokens;
				// 日ごとに見る（単価の分かる日と分からない日が混ざると、合計では金額が 0 にならない）
				total.missingPricing ||= paradisCcusageIsUnpriced(slice);
			}
		}
		return [...byModel.values()].sort((a, b) => b.cost - a.cost);
	}

	/** コスト降順の上位モデルへ固定スロットで色を割り当てる(超過分は「その他」)。 */
	private buildModelColorMap(totals: IModelTotal[]): Map<string, string> {
		const palette = this.seriesPalette;
		const map = new Map<string, string>();
		totals.forEach((total, index) => {
			map.set(total.model, index < MAX_MODEL_SERIES ? palette[index % palette.length] : OTHER_COLOR);
		});
		return map;
	}

	/** 選択中メトリックでのスライス値(token 合計 or コスト)。 */
	private sliceValue(slice: IModelTotal): number {
		return this.metric === 'tokens' ? totalTokensOf(slice) : slice.cost;
	}

	/** 選択中メトリックでの値整形。 */
	private formatMetricValue(value: number): string {
		return this.metric === 'tokens' ? paradisFormatTokens(value) : paradisFormatUsd(value);
	}

	/** 渡したモデルの合計。金額のときは、単価の分からない分があることが分かるように書く。 */
	private formatTotal(slices: readonly IModelTotal[]): string {
		const value = slices.reduce((sum, slice) => sum + this.sliceValue(slice), 0);
		return this.metric === 'tokens' ? paradisFormatTokens(value) : paradisFormatPricedUsd(value, slices.some(paradisCcusageIsUnpriced));
	}

	/**
	 * 表示順(選択中メトリックの降順)。系列色は buildModelColorMap が常にコスト降順で
	 * 割り当てるため、メトリックを切り替えてもモデルの色が入れ替わらない。
	 */
	private sortTotalsForDisplay(totals: IModelTotal[]): IModelTotal[] {
		return [...totals].sort((a, b) => this.sliceValue(b) - this.sliceValue(a));
	}

	private renderKpis(container: HTMLElement, days: IParadisCcusageDayData[], totals: IModelTotal[]): void {
		const kpis = dom.append(container, $('.paradis-ccusage-kpis'));

		const totalCost = totals.reduce((sum, t) => sum + t.cost, 0);
		const inputTokens = totals.reduce((sum, t) => sum + t.inputTokens, 0);
		const outputTokens = totals.reduce((sum, t) => sum + t.outputTokens, 0);
		const cacheCreation = totals.reduce((sum, t) => sum + t.cacheCreationTokens, 0);
		const cacheRead = totals.reduce((sum, t) => sum + t.cacheReadTokens, 0);
		const allTokens = inputTokens + outputTokens + cacheCreation + cacheRead;
		const cacheDenominator = inputTokens + cacheCreation + cacheRead;
		const cacheRate = cacheDenominator > 0 ? (cacheRead / cacheDenominator) * 100 : 0;

		const agentCosts = new Map<ParadisCcusageAgent, { cost: number; unpriced: boolean }>();
		for (const total of totals) {
			const entry = agentCosts.get(total.agent);
			agentCosts.set(total.agent, { cost: (entry?.cost ?? 0) + total.cost, unpriced: entry?.unpriced === true || paradisCcusageIsUnpriced(total) });
		}
		const agentSplit = this.agentFilter === 'all' && agentCosts.size > 1
			? [...agentCosts.entries()].sort((a, b) => b[1].cost - a[1].cost).map(([agent, { cost, unpriced }]) => `${agentDisplayName(agent)} ${paradisFormatPricedUsd(cost, unpriced)}`).join(' · ')
			: undefined;

		const costNoun = localize('paradis.ccusage.kpi.cost', "コスト");
		const tokensNoun = localize('paradis.ccusage.kpi.tokens', "合計トークン数");

		if (this.metric === 'tokens') {
			// ヒーロー=Total tokens。コストは 2 枚目に回す(free モデルなど cost $0 の消費も見えるようにするため)。
			const tokensTile = dom.append(kpis, $('.paradis-ccusage-card'));
			dom.append(tokensTile, $('.paradis-ccusage-stat-label')).textContent = this.periodLabel(tokensNoun);
			dom.append(tokensTile, $('.paradis-ccusage-stat-value.hero')).textContent = paradisFormatTokens(allTokens);
			dom.append(tokensTile, $('.paradis-ccusage-stat-sub')).textContent =
				localize('paradis.ccusage.kpi.tokensSub', "入力 {0}・出力 {1}", paradisFormatTokens(inputTokens), paradisFormatTokens(outputTokens));

			const costTile = dom.append(kpis, $('.paradis-ccusage-card'));
			dom.append(costTile, $('.paradis-ccusage-stat-label')).textContent = this.periodLabel(costNoun);
			this.appendCostValue(costTile, totalCost, false, totals);
			if (agentSplit !== undefined) {
				dom.append(costTile, $('.paradis-ccusage-stat-sub')).textContent = agentSplit;
			}
		} else {
			// 期間コスト(ヒーロー数値) + エージェント内訳
			const costTile = dom.append(kpis, $('.paradis-ccusage-card'));
			dom.append(costTile, $('.paradis-ccusage-stat-label')).textContent = this.periodLabel(costNoun);
			this.appendCostValue(costTile, totalCost, true, totals);
			if (agentSplit !== undefined) {
				dom.append(costTile, $('.paradis-ccusage-stat-sub')).textContent = agentSplit;
			}

			const tokensTile = dom.append(kpis, $('.paradis-ccusage-card'));
			dom.append(tokensTile, $('.paradis-ccusage-stat-label')).textContent = tokensNoun;
			dom.append(tokensTile, $('.paradis-ccusage-stat-value')).textContent = paradisFormatTokens(allTokens);
			dom.append(tokensTile, $('.paradis-ccusage-stat-sub')).textContent =
				localize('paradis.ccusage.kpi.tokensSub', "入力 {0}・出力 {1}", paradisFormatTokens(inputTokens), paradisFormatTokens(outputTokens));
		}

		const cacheTile = dom.append(kpis, $('.paradis-ccusage-card'));
		dom.append(cacheTile, $('.paradis-ccusage-stat-label')).textContent = localize('paradis.ccusage.kpi.cacheRate', "キャッシュ読み取り率");
		dom.append(cacheTile, $('.paradis-ccusage-stat-value')).textContent = `${cacheRate.toFixed(1)}%`;
		dom.append(cacheTile, $('.paradis-ccusage-stat-sub')).textContent =
			localize('paradis.ccusage.kpi.cacheSub', "キャッシュ読み取り {0}", paradisFormatTokens(cacheRead));

		// 消費速度(アクティブブロックの burnRate。Claude Code のブロック概念に基づく)
		const burnTile = dom.append(kpis, $('.paradis-ccusage-card'));
		dom.append(burnTile, $('.paradis-ccusage-stat-label')).textContent = localize('paradis.ccusage.kpi.burnRate', "現在の消費ペース");
		const block = this.data?.block;
		const burnValue = dom.append(burnTile, $('.paradis-ccusage-stat-value'));
		if (block?.tokensPerMinute !== undefined) {
			burnValue.textContent = paradisFormatTokens(block.tokensPerMinute * 60);
			dom.append(burnValue, $('span.unit')).textContent = ' tok/h';
			if (block.costPerHour !== undefined) {
				dom.append(burnTile, $('.paradis-ccusage-stat-sub')).textContent = `≈ ${paradisFormatPricedUsd(block.costPerHour, block.unpriced === true)} / h`;
			}
		} else {
			burnValue.textContent = '—';
			dom.append(burnTile, $('.paradis-ccusage-stat-sub')).textContent = localize('paradis.ccusage.kpi.noActiveBlock', "進行中のブロックなし");
		}
	}

	/** 価格に未対応のモデル（トークンはあるのに金額が 0）の表示名を「・」でつないだもの。無ければ undefined。 */
	private unpricedModelNames(totals: IModelTotal[]): string | undefined {
		const models = paradisCcusageUnpricedModels(totals);
		return models.length > 0 ? models.map(prettyModelName).join('・') : undefined;
	}

	/** 合計の金額。価格に未対応のモデルがあれば、金額の横に印を置き、ホバーで説明する。 */
	private appendCostValue(tile: HTMLElement, totalCost: number, hero: boolean, totals: IModelTotal[]): void {
		const unpricedNames = this.unpricedModelNames(totals);
		const parent = unpricedNames !== undefined ? dom.append(tile, $('.paradis-ccusage-stat-value-row')) : tile;
		dom.append(parent, $(hero ? '.paradis-ccusage-stat-value.hero' : '.paradis-ccusage-stat-value')).textContent = totalCost > 0 ? paradisFormatUsd(totalCost) : paradisFormatPricedUsd(totalCost, unpricedNames !== undefined);
		if (unpricedNames === undefined) {
			return;
		}
		const description = localize('paradis.ccusage.unpricedMark', "{0} は使用量の集計がまだ価格に対応していないため、この金額に含まれていません", unpricedNames);
		const mark = dom.append(parent, $(`span.paradis-ccusage-unpriced-mark${ThemeIcon.asCSSSelector(Codicon.warning)}`));
		mark.setAttribute('role', 'img');
		mark.setAttribute('aria-label', description);
		this.bodyDisposables.add(this.hoverService.setupDelayedHover(mark, { content: description }));
	}

	private renderBlockCard(container: HTMLElement): void {
		const block = this.data?.block;
		if (!block || (this.agentFilter !== 'all' && this.agentFilter !== 'claude')) {
			return;
		}
		const card = dom.append(container, $('.paradis-ccusage-card.paradis-ccusage-block'));

		const meterWrap = dom.append(card, $('div'));
		const start = new Date(block.startTime);
		const end = new Date(block.endTime);
		const now = Date.now();
		// 枠が終わっているかどうかは、取得時のスナップショットではなく現在時刻から判断する。
		// 集計結果はキャッシュに載る（＝取得から時間が経ちうる）ので、`remainingMinutes` を
		// そのまま出すと、終わった枠を「進行中・残りN分」として見せてしまう。
		const ended = now >= block.endTime;
		const title = dom.append(meterWrap, $('.paradis-ccusage-stat-label'));
		title.textContent = ended
			? localize('paradis.ccusage.block.titleEnded', "直近の5時間ブロック（Claude Code・{0} – {1}）", formatClock(start), formatClock(end))
			: localize('paradis.ccusage.block.title', "現在の5時間ブロック（Claude Code・{0} – {1}）", formatClock(start), formatClock(end));
		// UI キットの段 4（Q600）: 4px の進み具合（アクセントの色）
		const ratio = Math.max(0, Math.min(1, (now - block.startTime) / Math.max(1, block.endTime - block.startTime)));
		renderParadisProgress(meterWrap, { ariaLabel: title.textContent ?? '', value: ratio });
		const scale = dom.append(meterWrap, $('.paradis-ccusage-meter-scale'));
		dom.append(scale, $('span')).textContent = formatClock(start);
		// 残り時間も現在時刻から出し直す（バーの進みとラベルが食い違わないようにする）。
		const remainingMinutes = Math.max(0, Math.ceil((block.endTime - now) / 60_000));
		dom.append(scale, $('span')).textContent = ended
			? localize('paradis.ccusage.block.ended', "終了")
			: localize('paradis.ccusage.block.remaining', "残り{0}", formatDuration(remainingMinutes));
		dom.append(scale, $('span')).textContent = formatClock(end);

		appendBlockStat(card, localize('paradis.ccusage.block.cost', "ブロックのコスト"), paradisFormatPricedUsd(block.costUSD, block.unpriced === true));
		if (block.projectedCost !== undefined) {
			appendBlockStat(card, localize('paradis.ccusage.block.projectedCost', "予測コスト"), paradisFormatPricedUsd(block.projectedCost, block.unpriced === true));
		}
		if (block.projectedTokens !== undefined) {
			appendBlockStat(card, localize('paradis.ccusage.block.projectedTokens', "予測トークン数"), paradisFormatTokens(block.projectedTokens));
		}
	}

	/** チャートの土台: カードの幅に合わせた svg を足し、描く領域の寸法を返す。 */
	private createChartFrame(card: HTMLElement, height: number, pad: { readonly padL: number; readonly padR: number; readonly padT: number; readonly padB: number }): IChartFrame {
		const doc = card.ownerDocument;
		const width = Math.max(320, card.clientWidth > 0 ? card.clientWidth - 34 : this.availableWidth * 0.55);
		const plotW = width - pad.padL - pad.padR;
		const plotH = height - pad.padT - pad.padB;
		const svg = svgEl(doc, 'svg', { width: String(width), height: String(height), viewBox: `0 0 ${width} ${height}` });
		card.appendChild(svg);
		return { doc, svg, width, height, ...pad, plotW, plotH };
	}

	// ---------- daily stacked bar ----------

	private renderDailyChart(card: HTMLElement, buckets: IBucket[], totals: IModelTotal[], granularity: ParadisCcusageGranularity): void {
		let chartTitle: string;
		if (granularity === 'weekly') {
			chartTitle = this.metric === 'tokens'
				? localize('paradis.ccusage.weekly.titleTokens', "週別トークン数")
				: localize('paradis.ccusage.weekly.title', "週別コスト");
		} else {
			chartTitle = this.metric === 'tokens'
				? localize('paradis.ccusage.daily.titleTokens', "日別トークン数")
				: localize('paradis.ccusage.daily.title', "日別コスト");
		}
		dom.append(card, $('h3')).textContent = chartTitle;
		dom.append(card, $('.desc')).textContent = this.metric === 'tokens'
			? localize('paradis.ccusage.daily.descTokens', "モデル別内訳（トークン数）。バーにカーソルを合わせるか、矢印キーで選ぶと詳細を表示します。")
			: localize('paradis.ccusage.daily.desc', "モデル別内訳（USD）。バーにカーソルを合わせるか、矢印キーで選ぶと詳細を表示します。");

		// 色と系列の両方を常にコスト降順トップ N で固定する。tokens モードで表示順だけ変える場合、
		// コスト圏外のモデルが OTHER_COLOR を拾って「その他」系列と同色衝突するため。
		// 積み上げ順・凡例順もコスト降順を維持し、メトリック切替で色が入れ替わらないようにする。
		const colorMap = this.buildModelColorMap(totals);
		const seriesModels = totals.slice(0, MAX_MODEL_SERIES).map(t => t.model);
		const hasOther = totals.length > MAX_MODEL_SERIES;

		const legend = dom.append(card, $('.paradis-ccusage-legend'));
		for (const model of seriesModels) {
			const item = dom.append(legend, $('.item'));
			const swatch = dom.append(item, $('.swatch'));
			swatch.style.background = colorMap.get(model) ?? OTHER_COLOR;
			item.appendChild(card.ownerDocument.createTextNode(prettyModelName(model)));
		}
		if (hasOther) {
			const item = dom.append(legend, $('.item'));
			dom.append(item, $('.swatch')).style.background = OTHER_COLOR;
			item.appendChild(card.ownerDocument.createTextNode(localize('paradis.ccusage.other', "その他")));
		}

		const frame = this.createChartFrame(card, 235, { padL: 44, padR: 8, padT: 14, padB: 20 });
		const { doc, svg, width, height, padL, padT, plotW, plotH } = frame;

		const barCosts = buckets.map(bucket => {
			const perModel = new Map<string, number>();
			let other = 0;
			for (const slice of bucket.models) {
				const value = this.sliceValue(slice);
				if (seriesModels.includes(slice.model)) {
					perModel.set(slice.model, (perModel.get(slice.model) ?? 0) + value);
				} else {
					other += value;
				}
			}
			const total = bucket.models.reduce((sum, slice) => sum + this.sliceValue(slice), 0);
			// 金額の無いモデルは棒に出ないので、吹き出しに「単価不明」の行を足す
			const unpriced = this.metric === 'cost' ? paradisCcusageUnpricedModels(bucket.models).filter(model => !((perModel.get(model) ?? 0) > 0)) : [];
			return { axisLabel: bucket.axisLabel, tooltipLabel: bucket.tooltipLabel, perModel, other, total, unpriced };
		});

		const maxTotal = Math.max(0.01, ...barCosts.map(d => d.total));
		const step = niceStep(maxTotal * 1.12 / 4);
		const maxY = step * 4;
		const y = (v: number) => padT + plotH - (v / maxY) * plotH;

		drawYAxis(frame, step, y, value => this.metric === 'tokens' ? paradisFormatTokens(value) : `$${formatAxisNumber(value)}`);

		const band = plotW / Math.max(1, barCosts.length);
		const barW = Math.max(2, Math.min(24, band * 0.6));
		const gap = band > 8 ? 2 : 1;
		const labelEvery = Math.max(1, Math.ceil(34 / band));
		const maxIndex = barCosts.reduce((best, d, i) => (d.total > barCosts[best].total ? i : best), 0);

		// キーボードで選んだ日の帯（棒の後ろ）
		const selection = svgEl(doc, 'rect', { x: String(padL), y: String(padT), width: String(band), height: String(plotH), class: 'paradis-ccusage-chart-selection', visibility: 'hidden' });
		svg.appendChild(selection);
		const tooltipRows = (bar: typeof barCosts[number]): ITooltipRow[] => {
			const rows: ITooltipRow[] = [];
			for (const model of seriesModels) {
				const value = bar.perModel.get(model);
				if (value !== undefined && value > 0) {
					rows.push({ color: colorMap.get(model), name: prettyModelName(model), value: this.formatMetricValue(value) });
				}
			}
			if (bar.other > 0) {
				rows.push({ color: OTHER_COLOR, name: localize('paradis.ccusage.other', "その他"), value: this.formatMetricValue(bar.other) });
			}
			for (const model of bar.unpriced) {
				rows.push({ color: colorMap.get(model), name: prettyModelName(model), value: paradisFormatPricedUsd(0, true) });
			}
			rows.push({ name: localize('paradis.ccusage.total', "合計"), value: bar.unpriced.length > 0 ? paradisFormatPricedUsd(bar.total, true) : this.formatMetricValue(bar.total), isTotal: true });
			return rows;
		};
		const keyboard = this.bodyDisposables.add(attachParadisChartKeyboard({
			svg,
			count: barCosts.length,
			ariaLabel: barCosts.length > 0 ? paradisChartAriaLabel({
				kind: 'bar',
				unit: granularity === 'weekly' ? 'week' : 'day',
				title: chartTitle,
				first: barCosts[0].tooltipLabel,
				last: barCosts[barCosts.length - 1].tooltipLabel,
				count: barCosts.length,
				total: this.formatMetricValue(barCosts.reduce((sum, d) => sum + d.total, 0)),
				maxLabel: barCosts[maxIndex].tooltipLabel,
				maxValue: this.formatMetricValue(barCosts[maxIndex].total),
			}) : '',
			select: index => {
				const bar = barCosts[index];
				selection.setAttribute('x', String(padL + band * index));
				selection.setAttribute('visibility', 'visible');
				const rows = tooltipRows(bar);
				const svgRect = svg.getBoundingClientRect();
				const scale = svgRect.width / width || 1;
				this.showTooltip({ clientX: svgRect.left + (padL + band * index + band / 2) * scale, clientY: svgRect.top + y(bar.total) * scale }, bar.tooltipLabel, rows);
				return paradisChartPointText(bar.tooltipLabel, rows);
			},
			clear: () => {
				selection.setAttribute('visibility', 'hidden');
				this.hideTooltip();
			},
		}));

		barCosts.forEach((bar, index) => {
			const cx = padL + band * index + band / 2;
			const x0 = cx - barW / 2;
			let acc = 0;
			const segments: { color: string; value: number }[] = [];
			for (const model of seriesModels) {
				const value = bar.perModel.get(model) ?? 0;
				if (value > 0) {
					segments.push({ color: colorMap.get(model) ?? OTHER_COLOR, value });
				}
			}
			if (bar.other > 0) {
				segments.push({ color: OTHER_COLOR, value: bar.other });
			}
			segments.forEach((segment, segmentIndex) => {
				const isTop = segmentIndex === segments.length - 1;
				const yTop = y(acc + segment.value);
				const yBottom = y(acc) - (segmentIndex === 0 ? 0 : gap);
				const h = Math.max(1, yBottom - yTop);
				if (isTop && barW >= 8) {
					// 最上段のみ 4px 丸め(データ端)、ベースラインは角のまま
					const r = Math.min(4, barW / 2, h);
					const path = svgEl(doc, 'path', {
						d: `M${x0},${yBottom} L${x0},${yTop + r} Q${x0},${yTop} ${x0 + r},${yTop} L${x0 + barW - r},${yTop} Q${x0 + barW},${yTop} ${x0 + barW},${yTop + r} L${x0 + barW},${yBottom} Z`
					});
					path.style.fill = segment.color;
					svg.appendChild(path);
				} else {
					const rect = svgEl(doc, 'rect', { x: String(x0), y: String(yTop), width: String(barW), height: String(h) });
					rect.style.fill = segment.color;
					svg.appendChild(rect);
				}
				acc += segment.value;
			});

			if (index % labelEvery === 0) {
				const label = svgEl(doc, 'text', { x: String(cx), y: String(height - 6), 'text-anchor': 'middle', class: 'paradis-ccusage-axis-text' });
				label.textContent = bar.axisLabel;
				svg.appendChild(label);
			}
			if (index === maxIndex && bar.total > 0) {
				const label = svgEl(doc, 'text', { x: String(cx), y: String(y(bar.total) - 5), 'text-anchor': 'middle', class: 'paradis-ccusage-direct-label' });
				label.textContent = this.formatMetricValue(bar.total);
				svg.appendChild(label);
			}

			// ヒットターゲットはバー本体より広く(バンド全体)
			const hit = svgEl(doc, 'rect', { x: String(padL + band * index), y: String(padT), width: String(band), height: String(plotH), fill: 'transparent' });
			this.bodyDisposables.add(dom.addDisposableListener(hit, dom.EventType.POINTER_MOVE, e => {
				// マウスで重ねた日から矢印キーで動けるようにし、キーボードで選んだ帯はマウスに譲って隠す
				keyboard.setCurrent(index);
				selection.setAttribute('visibility', 'hidden');
				this.showTooltip(e, bar.tooltipLabel, tooltipRows(bar));
			}));
			this.bodyDisposables.add(dom.addDisposableListener(hit, dom.EventType.POINTER_LEAVE, () => this.hideTooltip()));
			svg.appendChild(hit);
		});
	}

	// ---------- token trend line ----------

	private renderTokenTrend(card: HTMLElement, buckets: IBucket[], granularity: ParadisCcusageGranularity): void {
		const chartTitle = localize('paradis.ccusage.trend.title', "トークン推移");
		dom.append(card, $('h3')).textContent = chartTitle;
		dom.append(card, $('.desc')).textContent = granularity === 'weekly'
			? localize('paradis.ccusage.trend.descWeekly', "週別の入力+出力トークン数（キャッシュ除く）。カーソルを合わせるか、矢印キーで選ぶとキャッシュ読み取り数も表示します。")
			: localize('paradis.ccusage.trend.desc', "日別の入力+出力トークン数（キャッシュ除く）。カーソルを合わせるか、矢印キーで選ぶとキャッシュ読み取り数も表示します。");

		const frame = this.createChartFrame(card, 185, { padL: 46, padR: 10, padT: 12, padB: 20 });
		const { doc, svg, width, height, padL, padT, plotW, plotH } = frame;

		const points = buckets.map(bucket => ({
			axisLabel: bucket.axisLabel,
			tooltipLabel: bucket.tooltipLabel,
			io: bucket.models.reduce((sum, m) => sum + m.inputTokens + m.outputTokens, 0),
			cacheRead: bucket.models.reduce((sum, m) => sum + m.cacheReadTokens, 0),
		}));
		const maxIo = Math.max(1, ...points.map(p => p.io));
		const step = niceStep(maxIo * 1.15 / 4);
		const maxY = step * 4;

		const x = (i: number) => points.length > 1 ? padL + (i / (points.length - 1)) * plotW : padL + plotW / 2;
		const y = (v: number) => padT + plotH - (v / maxY) * plotH;

		drawYAxis(frame, step, y, paradisFormatTokens);
		const labelEvery = Math.max(1, Math.ceil(34 / (plotW / Math.max(1, points.length - 1))));
		points.forEach((point, index) => {
			if (index % labelEvery === 0) {
				const label = svgEl(doc, 'text', { x: String(x(index)), y: String(height - 6), 'text-anchor': 'middle', class: 'paradis-ccusage-axis-text' });
				label.textContent = point.axisLabel;
				svg.appendChild(label);
			}
		});

		const accent = this.seriesPalette[0];
		if (points.length > 1) {
			const coords = points.map((p, i) => `${x(i)},${y(p.io)}`).join(' ');
			const area = svgEl(doc, 'polygon', { points: `${padL},${y(0)} ${coords} ${x(points.length - 1)},${y(0)}`, opacity: '0.1' });
			area.style.fill = accent;
			svg.appendChild(area);
			const line = svgEl(doc, 'polyline', { points: coords, fill: 'none', 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
			line.style.stroke = accent;
			svg.appendChild(line);
		}
		if (points.length > 0) {
			const last = points.length - 1;
			const dot = svgEl(doc, 'circle', { cx: String(x(last)), cy: String(y(points[last].io)), r: '4.5', 'stroke-width': '2' });
			dot.style.fill = accent;
			dot.style.stroke = 'var(--vscode-editorWidget-background, var(--vscode-editor-background))';
			svg.appendChild(dot);
			const endLabel = svgEl(doc, 'text', { x: String(x(last) - 7), y: String(y(points[last].io) - 8), 'text-anchor': 'end', class: 'paradis-ccusage-direct-label' });
			endLabel.textContent = paradisFormatTokens(points[last].io);
			svg.appendChild(endLabel);
		}

		// クロスヘア: ポインタを最寄りの日にスナップし、全系列の値をツールチップで出す
		const crosshair = svgEl(doc, 'line', { y1: String(padT), y2: String(padT + plotH), 'stroke-width': '1', visibility: 'hidden' });
		crosshair.style.stroke = 'color-mix(in srgb, var(--vscode-foreground) 35%, transparent)';
		svg.appendChild(crosshair);
		const tooltipRows = (index: number): ITooltipRow[] => [
			{ color: accent, name: localize('paradis.ccusage.trend.io', "入力+出力"), value: paradisFormatTokens(points[index].io) },
			{ name: localize('paradis.ccusage.trend.cacheRead', "キャッシュ読み取り"), value: paradisFormatTokens(points[index].cacheRead) },
		];
		const showCrosshair = (index: number) => {
			crosshair.setAttribute('x1', String(x(index)));
			crosshair.setAttribute('x2', String(x(index)));
			crosshair.setAttribute('visibility', 'visible');
		};
		const maxPoint = points.reduce((best, point, i) => (point.io > points[best].io ? i : best), 0);
		const keyboard = this.bodyDisposables.add(attachParadisChartKeyboard({
			svg,
			count: points.length,
			ariaLabel: points.length > 0 ? paradisChartAriaLabel({
				kind: 'line',
				unit: granularity === 'weekly' ? 'week' : 'day',
				title: chartTitle,
				first: points[0].tooltipLabel,
				last: points[points.length - 1].tooltipLabel,
				count: points.length,
				total: paradisFormatTokens(points.reduce((sum, point) => sum + point.io, 0)),
				maxLabel: points[maxPoint].tooltipLabel,
				maxValue: paradisFormatTokens(points[maxPoint].io),
			}) : '',
			select: index => {
				showCrosshair(index);
				const rows = tooltipRows(index);
				const svgRect = svg.getBoundingClientRect();
				const scale = svgRect.width / width || 1;
				this.showTooltip({ clientX: svgRect.left + x(index) * scale, clientY: svgRect.top + y(points[index].io) * scale }, points[index].tooltipLabel, rows);
				return paradisChartPointText(points[index].tooltipLabel, rows);
			},
			clear: () => {
				crosshair.setAttribute('visibility', 'hidden');
				this.hideTooltip();
			},
		}));
		const hover = svgEl(doc, 'rect', { x: String(padL), y: String(padT), width: String(plotW), height: String(plotH), fill: 'transparent' });
		this.bodyDisposables.add(dom.addDisposableListener(hover, dom.EventType.POINTER_MOVE, e => {
			if (points.length === 0) {
				return;
			}
			const svgRect = svg.getBoundingClientRect();
			const relX = e.clientX - svgRect.left;
			const index = Math.max(0, Math.min(points.length - 1, Math.round((relX - padL) / Math.max(1, plotW) * (points.length - 1))));
			keyboard.setCurrent(index);
			showCrosshair(index);
			this.showTooltip(e, points[index].tooltipLabel, tooltipRows(index));
		}));
		this.bodyDisposables.add(dom.addDisposableListener(hover, dom.EventType.POINTER_LEAVE, () => {
			crosshair.setAttribute('visibility', 'hidden');
			this.hideTooltip();
		}));
		svg.appendChild(hover);
	}

	// ---------- model / project lists ----------

	private renderModelBreakdown(card: HTMLElement, totals: IModelTotal[]): void {
		dom.append(card, $('h3')).textContent = this.metric === 'tokens'
			? localize('paradis.ccusage.models.titleTokens', "モデル別トークン数")
			: localize('paradis.ccusage.models.title', "モデル別コスト");
		dom.append(card, $('.desc')).textContent = localize('paradis.ccusage.models.desc', "合計 {0}", this.formatTotal(totals));

		// 色はコスト降順の固定割り当て、表示順は選択中メトリックの降順(メトリック切替で色が動かないように)
		const colorMap = this.buildModelColorMap(totals);
		const displayTotals = this.sortTotalsForDisplay(totals);
		const maxValue = Math.max(0.01, ...displayTotals.map(t => this.sliceValue(t)));

		const agentOrder: ParadisCcusageAgent[] = ['claude', 'codex', 'gemini', 'other'];
		for (const agent of agentOrder) {
			const agentTotals = displayTotals.filter(t => t.agent === agent);
			if (agentTotals.length === 0) {
				continue;
			}
			if (this.agentFilter === 'all') {
				const head = dom.append(card, $('.paradis-ccusage-agent-head'));
				dom.append(head, $('span')).textContent = agentDisplayName(agent);
				dom.append(head, $('span.total')).textContent = this.formatTotal(agentTotals);
			}
			for (const total of agentTotals) {
				appendHBarRow(card, prettyModelName(total.model), total.model, this.sliceValue(total), maxValue, colorMap.get(total.model) ?? OTHER_COLOR, this.formatTotal([total]));
			}
		}
	}

	/**
	 * リポジトリ別（Q537 の 13 A。以前の「プロジェクト別」の置き換え）。会話ログの作業フォルダをリポジトリへ束ね
	 * （同じ remote の並列クローンとワークツリーをまとめる）、ccusage の金額を日・モデルごとのトークンの比で分けた目安。
	 */
	private renderRepos(card: HTMLElement, range: IDateRange): void {
		dom.append(card, $('h3')).textContent = this.metric === 'tokens'
			? localize('paradis.ccusage.repos.titleTokens', "リポジトリ別トークン数")
			: localize('paradis.ccusage.repos.title', "リポジトリ別コスト");
		dom.append(card, $('.desc')).textContent = localize('paradis.ccusage.repos.desc', "会話ログのトークンの比で分けた目安・クローンとワークツリーをまとめる");
		if (this.remoteAgentService.getConnection()) {
			dom.append(card, $('.paradis-ccusage-note')).textContent = localize('paradis.ccusage.repos.remote', "SSH で接続しているウィンドウでは出せません。手元のフォルダを開いたウィンドウで確認してください。");
			return;
		}
		const repoData = this.repoData;
		if (!repoData) {
			const message = dom.append(card, $('.paradis-ccusage-note'));
			message.textContent = this.repoError !== undefined
				? localize('paradis.ccusage.repos.error', "会話ログを集計できませんでした: {0}", this.repoError)
				: localize('paradis.ccusage.repos.loading', "会話ログを集計しています…");
			return;
		}

		// 選んでいるエージェントの金額だけを分ける
		const costDays: IParadisCostDay[] = (this.data?.days ?? []).map(day => ({
			date: day.date,
			models: day.models
				.filter(model => this.agentFilter === 'all' || model.agent === this.agentFilter)
				.map(model => ({ model: model.model, agent: model.agent, cost: model.cost, unpriced: paradisCcusageIsUnpriced(model) })),
		}));
		const allocation = paradisAllocateSpaceCosts(costDays, repoData.buckets, range.from, range.to, this.agentFilter === 'all' ? undefined : this.agentFilter);
		const byFolder = new Map(allocation.spaces.map(space => [space.key, space]));
		const valueOf = (folder: string) => {
			const entry = byFolder.get(folder);
			return this.metric === 'tokens' ? entry?.tokens ?? 0 : entry?.cost ?? 0;
		};
		// 単価の分からないモデルだけを使ったフォルダは金額が 0 でも出す（「単価不明」と書く）
		const isUnpriced = (folder: string) => this.metric === 'cost' && byFolder.get(folder)?.unpriced === true;
		const format = (value: number, unpriced = false) => this.metric === 'tokens' ? paradisFormatTokens(value) : paradisFormatPricedUsd(value, unpriced);

		const repos = repoData.repos
			.map(repo => ({ repo, value: repo.folders.reduce((sum, folder) => sum + valueOf(folder), 0), unpriced: repo.folders.some(isUnpriced) }))
			.filter(entry => entry.value > 0 || entry.unpriced)
			.sort((a, b) => b.value - a.value);
		const outside = valueOf(PARADIS_REPO_OUTSIDE_KEY);
		const unallocated = this.metric === 'tokens' ? 0 : allocation.unallocatedCost;
		const outsideUnpriced = isUnpriced(PARADIS_REPO_OUTSIDE_KEY);
		if (repos.length === 0 && outside <= 0 && !outsideUnpriced) {
			dom.append(card, $('.paradis-ccusage-note')).textContent = localize('paradis.ccusage.repos.none', "選択した期間の会話ログが見つかりません。");
			return;
		}

		const seq = this.seqPalette;
		const top = repos.slice(0, MAX_PROJECT_ROWS);
		const others = repos.slice(MAX_PROJECT_ROWS);
		const rest = others.reduce((sum, entry) => sum + entry.value, 0);
		const restUnpriced = others.some(entry => entry.unpriced);
		const maxValue = Math.max(0.01, ...top.map(entry => entry.value), rest, outside, unallocated);
		top.forEach(({ repo, value, unpriced }, index) => {
			const folders = repo.folders.filter(folder => valueOf(folder) > 0 || isUnpriced(folder));
			const label = folders.length > 1 ? localize('paradis.ccusage.repos.count', "{0} ×{1}", repo.name, folders.length) : repo.name;
			const row = appendHBarRow(card, label, folders.join('\n'), value, maxValue, seq[Math.min(index, seq.length - 1)], format(value, unpriced));
			if (folders.length > 1) {
				// 押すと中身（クローン・ワークツリー）を開く
				row.classList.add('expandable', 'paradis-focus-subtle');
				row.setAttribute('role', 'button');
				row.tabIndex = 0;
				row.setAttribute('aria-expanded', String(this.expandedRepos.has(repo.key)));
				const toggle = () => {
					if (!this.expandedRepos.delete(repo.key)) {
						this.expandedRepos.add(repo.key);
					}
					this.renderBody();
				};
				this.bodyDisposables.add(dom.addDisposableListener(row, dom.EventType.CLICK, toggle));
				this.bodyDisposables.add(dom.addDisposableListener(row, dom.EventType.KEY_DOWN, e => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						toggle();
					}
				}));
				if (this.expandedRepos.has(repo.key)) {
					for (const folder of folders.sort((a, b) => valueOf(b) - valueOf(a))) {
						const sub = appendHBarRow(card, basename(folder), folder, valueOf(folder), maxValue, seq[Math.min(index, seq.length - 1)], format(valueOf(folder), isUnpriced(folder)));
						sub.classList.add('sub');
					}
				}
			}
		});
		if (rest > 0 || restUnpriced) {
			appendHBarRow(card, localize('paradis.ccusage.repos.rest', "その他（{0}）", repos.length - MAX_PROJECT_ROWS), '', rest, maxValue, seq[seq.length - 1], format(rest, restUnpriced));
		}
		if (outside > 0 || outsideUnpriced) {
			appendHBarRow(card, localize('paradis.ccusage.repos.outside', "リポジトリ外"), localize('paradis.ccusage.repos.outsideTooltip', "git のリポジトリの外のフォルダでの会話"), outside, maxValue, OTHER_COLOR, format(outside, outsideUnpriced));
		}
		if (unallocated > 0.005) {
			appendHBarRow(card, localize('paradis.ccusage.repos.unallocated', "未割り当て"), localize('paradis.ccusage.repos.unallocatedTooltip', "ccusage には金額があるものの、この PC の会話ログに対応する記録が見つからなかった分"), unallocated, maxValue, OTHER_COLOR, format(unallocated));
		}
	}

	private renderSessions(card: HTMLElement, range: IDateRange): void {
		dom.append(card, $('h3')).textContent = localize('paradis.ccusage.sessions.title', "最近のセッション");
		dom.append(card, $('.desc')).textContent = localize('paradis.ccusage.sessions.desc', "Claude Codeのみ・新しい順");

		// filterDaysInRange と同じ「ローカル日付文字列の辞書順比較」で期間判定を揃える。
		// 活動日時が取れないセッションは判定不能なので表示に残す。
		const sessions = (this.data?.sessions ?? [])
			.filter(session => {
				if (session.lastActivity === undefined) {
					return true;
				}
				const activityDate = localDateString(new Date(session.lastActivity));
				return activityDate >= range.from && activityDate <= range.to;
			})
			.slice(0, MAX_SESSION_ROWS);
		if (sessions.length === 0) {
			dom.append(card, $('.paradis-ccusage-note')).textContent = localize('paradis.ccusage.sessions.none', "選択した期間内にセッションがありません。");
			return;
		}

		const colorMap = this.buildModelColorMap(this.computeModelTotals(this.filterDaysInRange(this.data?.days ?? [], range)));
		const table = dom.append(card, $('table.paradis-ccusage-sessions'));
		table.classList.add(PARADIS_TABLE_CLASS);
		const thead = dom.append(table, $('thead'));
		const headRow = dom.append(thead, $('tr'));
		dom.append(headRow, $('th')).textContent = localize('paradis.ccusage.sessions.project', "プロジェクト");
		dom.append(headRow, $('th')).textContent = localize('paradis.ccusage.sessions.models', "モデル");
		dom.append(headRow, $('th.num')).textContent = localize('paradis.ccusage.sessions.tokens', "トークン");
		dom.append(headRow, $('th.num')).textContent = localize('paradis.ccusage.sessions.cost', "コスト");
		dom.append(headRow, $('th')).textContent = localize('paradis.ccusage.sessions.lastActivity', "最終アクティビティ");
		const tbody = dom.append(table, $('tbody'));
		for (const session of sessions) {
			const row = dom.append(tbody, $('tr'));
			const projectCell = dom.append(row, $('td'));
			projectCell.textContent = session.project;
			this.bodyDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), projectCell, session.rawProject));
			const modelsCell = dom.append(row, $('td'));
			for (const model of session.models) {
				const dot = dom.append(modelsCell, $('span.model-dot'));
				dot.style.background = colorMap.get(model) ?? OTHER_COLOR;
				this.bodyDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), dot, prettyModelName(model)));
			}
			dom.append(row, $('td.num')).textContent = paradisFormatTokens(session.totalTokens);
			dom.append(row, $('td.num')).textContent = paradisFormatPricedUsd(session.totalCost, session.unpriced === true);
			dom.append(row, $('td')).textContent = session.lastActivity !== undefined ? fromNow(session.lastActivity, true) : '—';
			const sessionId = session.sessionId;
			if (sessionId !== undefined) {
				// 押すと、この会話で最後に取ったコンテキストの内訳を開く
				const open = this.expandedContext.has(sessionId);
				row.classList.add('expandable', 'paradis-focus-subtle');
				row.setAttribute('role', 'button');
				row.tabIndex = 0;
				row.setAttribute('aria-expanded', String(open));
				this.bodyDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), row, localize('paradis.ccusage.sessions.openContext', "押すとコンテキストの内訳を開きます")));
				const toggle = () => this.toggleContext(sessionId);
				this.bodyDisposables.add(dom.addDisposableListener(row, dom.EventType.CLICK, toggle));
				this.bodyDisposables.add(dom.addDisposableListener(row, dom.EventType.KEY_DOWN, e => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						toggle();
					}
				}));
				if (open) {
					const detailRow = dom.append(tbody, $('tr.paradis-ccusage-context-detail'));
					const cell = dom.append(detailRow, $('td')) as HTMLTableCellElement;
					cell.colSpan = 5;
					const saved = this.savedContext.get(sessionId);
					if (saved === undefined) {
						dom.append(cell, $('.paradis-ccusage-note')).textContent = localize('paradis.ccusage.context.loading', "読み込んでいます…");
					} else if (saved === null) {
						dom.append(cell, $('.paradis-ccusage-note')).textContent = localize('paradis.ccusage.context.notSaved', "この会話の内訳は保存されていません。内訳は Para Code のターミナルの Claude Code で、この機能が入った後に応答が終わった会話だけ残ります。");
					} else {
						paradisRenderContextBreakdown(cell, saved, this.contextViewOptions);
					}
				}
			}
		}
	}

	// ---------- tooltip ----------

	/** @param e 吹き出しを寄せる画面の座標（マウスの位置か、キーボードで選んだ棒の上端）。 */
	private showTooltip(e: { readonly clientX: number; readonly clientY: number }, title: string, rows: ITooltipRow[]): void {
		// pointermove ごとの DOM 再構築を避ける(同じ内容なら位置更新だけ)
		const signature = `${title}|${rows.map(row => `${row.name}=${row.value}`).join('|')}`;
		if (signature !== this.lastTooltipSignature) {
			this.lastTooltipSignature = signature;
			dom.clearNode(this.tooltip);
			const titleEl = dom.append(this.tooltip, $('.tt-title'));
			titleEl.textContent = title;
			for (const row of rows) {
				const rowEl = dom.append(this.tooltip, $(row.isTotal ? '.tt-row.total' : '.tt-row'));
				if (row.color) {
					const key = dom.append(rowEl, $('.tt-key'));
					key.style.background = row.color;
				}
				const name = dom.append(rowEl, $('.tt-name'));
				name.textContent = row.name;
				const value = dom.append(rowEl, $('.tt-val'));
				value.textContent = row.value;
			}
		}
		this.tooltip.style.display = 'block';
		const rootRect = this.element.getBoundingClientRect();
		const tipWidth = this.tooltip.offsetWidth;
		const tipHeight = this.tooltip.offsetHeight;
		let left = e.clientX - rootRect.left + 14;
		let top = e.clientY - rootRect.top + 14;
		left = Math.min(left, rootRect.width - tipWidth - 8);
		top = Math.min(top, rootRect.height - tipHeight - 8);
		this.tooltip.style.left = `${Math.max(0, left)}px`;
		this.tooltip.style.top = `${Math.max(0, top)}px`;
	}

	private hideTooltip(): void {
		this.tooltip.style.display = 'none';
		this.lastTooltipSignature = undefined;
	}
}

interface ITooltipRow {
	readonly color?: string;
	readonly name: string;
	readonly value: string;
	readonly isTotal?: boolean;
}

// ---------- helpers ----------

/** チャートの土台（createChartFrame）。 */
interface IChartFrame {
	readonly doc: Document;
	readonly svg: SVGElement;
	readonly width: number;
	readonly height: number;
	readonly padL: number;
	readonly padR: number;
	readonly padT: number;
	readonly padB: number;
	readonly plotW: number;
	readonly plotH: number;
}

/** 縦軸の目盛りの線 5 本（0 と step の 1〜4 倍）と、その左の数字を描く。 */
function drawYAxis(frame: IChartFrame, step: number, y: (value: number) => number, formatTick: (value: number) => string): void {
	const { doc, svg, width, padL, padR } = frame;
	for (let i = 0; i <= 4; i++) {
		const value = step * i;
		const line = svgEl(doc, 'line', { x1: String(padL), x2: String(width - padR), y1: String(y(value)), y2: String(y(value)), 'stroke-width': '1' });
		line.style.stroke = i === 0 ? 'color-mix(in srgb, var(--vscode-foreground) 28%, transparent)' : 'color-mix(in srgb, var(--vscode-foreground) 10%, transparent)';
		svg.appendChild(line);
		const tick = svgEl(doc, 'text', { x: String(padL - 6), y: String(y(value) + 3), 'text-anchor': 'end', class: 'paradis-ccusage-axis-text' });
		tick.textContent = formatTick(value);
		svg.appendChild(tick);
	}
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string>): SVGElement {
	const el = doc.createElementNS('http://www.w3.org/2000/svg', tag) as SVGElement;
	for (const [key, value] of Object.entries(attrs)) {
		el.setAttribute(key, value);
	}
	return el;
}

function appendBlockStat(card: HTMLElement, label: string, value: string): void {
	const kv = dom.append(card, $('.paradis-ccusage-block-kv'));
	dom.append(kv, $('.k')).textContent = label;
	dom.append(kv, $('.v')).textContent = value;
}

function appendHBarRow(container: HTMLElement, name: string, tooltip: string, value: number, maxValue: number, color: string, formatted: string): HTMLElement {
	const row = dom.append(container, $('.paradis-ccusage-hbar-row'));
	const nameEl = dom.append(row, $('span.name'));
	nameEl.textContent = name;
	if (tooltip) {
		nameEl.title = tooltip;
	}
	const track = dom.append(row, $('.track'));
	const bar = dom.append(track, $('.bar'));
	bar.style.width = `${Math.min(100, Math.max(1, (value / maxValue) * 100)).toFixed(1)}%`;
	bar.style.background = color;
	dom.append(row, $('span.val')).textContent = formatted;
	return row;
}

function agentDisplayName(agent: ParadisCcusageAgent): string {
	switch (agent) {
		case 'claude': return 'Claude Code';
		case 'codex': return 'Codex';
		case 'gemini': return 'Gemini';
		default: return localize('paradis.ccusage.agent.other', "その他");
	}
}

/** "claude-opus-5" → "Opus 5"、"gpt-5.5" → "GPT-5.5" のような表示名を作る。 */
function prettyModelName(modelName: string): string {
	let name = modelName;
	if (name.toLowerCase().startsWith('claude-')) {
		name = name.slice('claude-'.length).replace(/-\d{8}$/, '');
		const parts = name.split('-');
		const family = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
		const version = parts.slice(1).join('.');
		return version ? `${family} ${version}` : family;
	}
	if (name.toLowerCase().startsWith('gpt')) {
		return name.replace(/^gpt/i, 'GPT');
	}
	if (name.toLowerCase().startsWith('gemini')) {
		return name.split('-').map(part => /^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
	}
	return name;
}

/** input+output+cache(作成/読み) の合計 token 数。 */
function totalTokensOf(t: { readonly inputTokens: number; readonly outputTokens: number; readonly cacheCreationTokens: number; readonly cacheReadTokens: number }): number {
	return t.inputTokens + t.outputTokens + t.cacheCreationTokens + t.cacheReadTokens;
}


function formatAxisNumber(value: number): string {
	if (value >= 1000) {
		return `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)}k`;
	}
	if (Number.isInteger(value)) {
		return String(value);
	}
	return value.toFixed(value < 10 ? 1 : 0);
}

/** 4分割の軸目盛りがきれいな数(1/2/2.5/5 × 10^n)になるステップを選ぶ。 */
function niceStep(rawStep: number): number {
	let magnitude = 0.05;
	for (let i = 0; i < 12; i++) {
		for (const multiplier of [1, 2, 2.5, 5]) {
			const candidate = magnitude * multiplier;
			if (candidate >= rawStep) {
				return candidate;
			}
		}
		magnitude *= 10;
	}
	return magnitude;
}

/** ローカル時刻で YYYY-MM-DD を返す(daily の period と同じ基準)。 */
function localDateString(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** "YYYY-MM-DD" をローカル時刻の Date に変換する(タイムゾーン変換を避けるため Date.parse は使わない)。 */
function parseLocalDate(isoDate: string): Date {
	const [y, m, d] = isoDate.split('-').map(Number);
	return new Date(y, m - 1, d);
}

function addDaysLocal(date: Date, delta: number): Date {
	const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	d.setDate(d.getDate() + delta);
	return d;
}

/** 月曜始まりの週の開始日を返す。 */
function startOfWeekMonday(date: Date): Date {
	const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	const dow = d.getDay();
	const diff = dow === 0 ? -6 : 1 - dow;
	return addDaysLocal(d, diff);
}

/** 両端を含む日数。 */
function spanDaysInclusive(from: string, to: string): number {
	return Math.round((parseLocalDate(to).getTime() - parseLocalDate(from).getTime()) / 86400000) + 1;
}

/** プリセットキーを実際の日付レンジ(両端含む、YYYY-MM-DD)に変換する。 */
function presetRange(key: ParadisCcusagePresetKey, today: Date): IDateRange {
	const todayStr = localDateString(today);
	switch (key) {
		case 'today':
			return { from: todayStr, to: todayStr };
		case 'yesterday': {
			const y = localDateString(addDaysLocal(today, -1));
			return { from: y, to: y };
		}
		case 'thisWeek':
			return { from: localDateString(startOfWeekMonday(today)), to: todayStr };
		case 'lastWeek': {
			const thisStart = startOfWeekMonday(today);
			return { from: localDateString(addDaysLocal(thisStart, -7)), to: localDateString(addDaysLocal(thisStart, -1)) };
		}
		case '7d':
			return { from: localDateString(addDaysLocal(today, -6)), to: todayStr };
		case '30d':
			return { from: localDateString(addDaysLocal(today, -29)), to: todayStr };
		case '90d':
			return { from: localDateString(addDaysLocal(today, -89)), to: todayStr };
		case 'custom':
			// presetKey が 'custom' のときは currentRange() が customRange を先に見るため、ここには来ない。
			return { from: todayStr, to: todayStr };
	}
}

/**
 * 日別データを表示単位(daily/weekly)のバケットへ集計する。weekly は月曜始まりの週ごとに
 * モデル別スライスを合算する。バケットは日付昇順で返す。
 */
function computeBuckets(days: IParadisCcusageDayData[], granularity: ParadisCcusageGranularity): IBucket[] {
	if (granularity === 'daily') {
		return days.map(day => ({ key: day.date, axisLabel: shortDate(day.date), tooltipLabel: day.date, models: day.models }));
	}

	const byWeek = new Map<string, Map<string, IParadisCcusageModelSlice>>();
	for (const day of days) {
		const weekStart = localDateString(startOfWeekMonday(parseLocalDate(day.date)));
		let models = byWeek.get(weekStart);
		if (!models) {
			models = new Map();
			byWeek.set(weekStart, models);
		}
		for (const slice of day.models) {
			const existing = models.get(slice.model);
			models.set(slice.model, existing ? {
				model: slice.model,
				agent: slice.agent,
				cost: existing.cost + slice.cost,
				inputTokens: existing.inputTokens + slice.inputTokens,
				outputTokens: existing.outputTokens + slice.outputTokens,
				cacheCreationTokens: existing.cacheCreationTokens + slice.cacheCreationTokens,
				cacheReadTokens: existing.cacheReadTokens + slice.cacheReadTokens,
				...(paradisCcusageIsUnpriced(existing) || paradisCcusageIsUnpriced(slice) ? { missingPricing: true } : {}),
			} : { ...slice });
		}
	}
	return [...byWeek.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([weekStart, models]) => ({
			key: weekStart,
			axisLabel: shortDate(weekStart),
			tooltipLabel: localize('paradis.ccusage.weekOf', "{0}の週", shortDate(weekStart)),
			models: [...models.values()],
		}));
}

/** "2026-07-04" → "7/4"。 */
function shortDate(isoDate: string): string {
	const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(isoDate);
	if (!match) {
		return isoDate;
	}
	return `${Number(match[1])}/${Number(match[2])}`;
}

function formatClock(date: Date): string {
	return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatDuration(minutes: number): string {
	const h = Math.floor(minutes / 60);
	const m = Math.round(minutes % 60);
	return h > 0
		? localize('paradis.ccusage.duration.hoursMinutes', "{0}時間 {1}分", h, m)
		: localize('paradis.ccusage.duration.minutes', "{0}分", m);
}
