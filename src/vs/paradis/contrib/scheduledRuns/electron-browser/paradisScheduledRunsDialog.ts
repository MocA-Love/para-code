/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 歯車メニュー →「定期実行」で開くモーダル（Q78 案A）。左に定期実行の一覧、右に中身と実行履歴。
// 形は使用量ダイアログ（左ナビ＋本文）に揃えている。
//
// 内蔵ブラウザの裏に隠れないよう、backdrop に共通の印 `paradis-modal-backdrop`（overlayManager.ts に登録済み）を付ける。
// 重ね順はワークベンチのモーダル（2575）より下に置く。削除の確認に IParadisDialogService を使うため
// （UI キットの確認は本家のダイアログと同じ 2575 に出る）。

import './media/paradisScheduledRuns.css';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { safeIntl } from '../../../../base/common/date.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { language } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { URI } from '../../../../base/common/uri.js';
import { IParadisAgentModelCatalogService } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { IParadisCcusageSessionRow, PARADIS_CCUSAGE_CHANNEL, paradisCcusageHasUnpriced } from '../../ccusage/common/paradisCcusage.js';
import { paradisFormatPricedUsd } from '../../ccusage/common/paradisCcusageFormat.js';
import { FETCH_WINDOW_DAYS, PARADIS_CCUSAGE_SETTING_EXECUTABLE_PATH, paradisCcusageDateArg } from '../../ccusage/electron-browser/paradisCcusageClient.js';
import { IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, paradisWorktreeStateKey } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisAgentCommandTemplate } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { ParadisCheck } from '../../../browser/paradisCheck.js';
import { PARADIS_CLOSE_WHEN_DONE_DEFAULT_FOR_NEW, PARADIS_CLOSE_WHEN_DONE_QUIET_MS } from '../common/paradisCloseWhenDone.js';
import { PARADIS_REMOVE_WORKTREE_COMMAND_ID } from '../../workspaceSwitch/electron-browser/paradisCreateWorktree.contribution.js';
import {
	paradisCronLegacyWarning,
	paradisCronToSchedulePreset,
	paradisDayOfWeekLabel,
	paradisDescribeCron,
	paradisNextCronOccurrence,
	paradisParseCron,
	ParadisSchedulePreset,
	paradisScheduleFieldsToCron,
	PARADIS_SCHEDULE_EVERY_HOURS,
} from '../common/paradisScheduleCron.js';
import {
	IParadisScheduledRunDefinition,
	IParadisScheduledRunDraft,
	IParadisScheduledRunPrecheckResult,
	IParadisScheduledRunRecord,
	IParadisScheduledRunsState,
	ParadisScheduledRunTargetKind,
	paradisCleanupCandidateSpaces,
	paradisIsActiveRunStatus,
	PARADIS_SCHEDULED_RUN_DEFAULT_DAILY_LIMIT,
	PARADIS_SCHEDULED_RUN_KEEP_SPACES,
	PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT,
	PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES,
	PARADIS_SCHEDULED_RUN_PRECHECK_DEFAULT_TIMEOUT_SECONDS,
	PARADIS_SCHEDULED_RUN_PRECHECK_TIMEOUT_CHOICES,
	paradisScheduledRunPrecheckPassed,
	paradisScheduledRunPrecheckSummary,
	paradisScheduledRunReasonLabel,
	paradisScheduledRunRecordStatusLabel,
	paradisValidateScheduledRunDraft,
} from '../common/paradisScheduledRuns.js';
import { IParadisScheduledRunsClient } from './paradisScheduledRunsClient.js';
import { ParadisModalFocus } from '../../paradisSettings/browser/paradisModalFocus.js';
import { PARADIS_MODAL_DRAFT_RESTORED, ParadisModalDrafts } from '../../paradisSettings/browser/paradisModalDrafts.js';
import { paradisAppendAgentListLockNotice } from '../../agentModelCatalog/browser/paradisAgentListLockNotice.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { paradisButtonClasses, ParadisButtonKind } from '../../../browser/paradisButton.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { paradisModalClasses, ParadisModalSize } from '../../../browser/paradisModal.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';

const $ = dom.$;

/** 履歴に出す件数。 */
const HISTORY_ROWS = 30;

type ScheduleKind = ParadisSchedulePreset['kind'];

/** 編集中のフォームの値。 */
interface IFormValues {
	id?: string;
	name: string;
	scheduleKind: ScheduleKind;
	time: string;
	dayOfWeek: number;
	everyHours: number;
	minute: number;
	cron: string;
	targetKind: ParadisScheduledRunTargetKind;
	repositoryUri: string;
	repositoryName: string;
	baseRef: string;
	agentId: string;
	modelId: string;
	effortId: string;
	permissionId: string;
	prompt: string;
	dailyLimit: number;
	/** 事前確認のコマンド。空なら事前確認なし。 */
	precheckCommand: string;
	precheckTimeoutSeconds: number;
	/** 終わったらタブを閉じる。 */
	closeWhenDone: boolean;
}

interface IRunUsage {
	readonly tokens?: number;
	readonly cost?: number;
	/** 単価の分からないモデルの分が `cost` に入っていない。 */
	readonly unpriced?: boolean;
}

function formatClock(date: Date): string {
	return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 今年の日付（2月26日(木)）と、年の違う日付（2025年12月25日(木)）の書き方。言語の設定に従う。 */
const sameYearDateFormat = safeIntl.DateTimeFormat(language, { month: 'short', day: 'numeric', weekday: 'short' });
const otherYearDateFormat = safeIntl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' });

/**
 * 近い日付は「今日」「明日」「昨日」で書く。それ以外は曜日を付け、年が今年と違うときだけ年を付ける
 * （履歴は 30 行・片付け候補の行は 1 行ずつなので、並びから年を推し量れないことがある）。
 */
export function paradisFormatScheduledTime(time: number, now: number = Date.now()): string {
	const date = new Date(time);
	const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
	const dayDiff = Math.round((startOfDay(date) - startOfDay(new Date(now))) / 86_400_000);
	const clock = formatClock(date);
	switch (dayDiff) {
		case 0: return localize('paradis.scheduledRuns.time.today', "今日 {0}", clock);
		case 1: return localize('paradis.scheduledRuns.time.tomorrow', "明日 {0}", clock);
		case -1: return localize('paradis.scheduledRuns.time.yesterday', "昨日 {0}", clock);
		default: {
			const format = date.getFullYear() === new Date(now).getFullYear() ? sameYearDateFormat : otherYearDateFormat;
			return `${format.value.format(date)} ${clock}`;
		}
	}
}

function statusTone(run: IParadisScheduledRunRecord): 'ok' | 'warn' | 'error' | 'busy' | 'muted' {
	switch (run.status) {
		case 'completed': return 'ok';
		case 'needsAttention':
		case 'timedOut': return 'warn';
		case 'failed':
		case 'lost': return 'error';
		case 'pending':
		case 'starting':
		case 'running': return 'busy';
		default: return 'muted';
	}
}

function formValuesFromDefinition(definition: IParadisScheduledRunDefinition): IFormValues {
	const preset = paradisCronToSchedulePreset(definition.schedule);
	const values = emptyFormValues();
	values.id = definition.id;
	values.name = definition.name;
	values.scheduleKind = preset.kind;
	values.cron = definition.schedule;
	if (preset.kind === 'daily' || preset.kind === 'weekdays' || preset.kind === 'weekly') {
		values.time = `${String(preset.hour).padStart(2, '0')}:${String(preset.minute).padStart(2, '0')}`;
	}
	if (preset.kind === 'weekly') {
		values.dayOfWeek = preset.dayOfWeek;
	}
	if (preset.kind === 'hourly') {
		values.everyHours = preset.everyHours;
		values.minute = preset.minute;
	}
	values.targetKind = definition.target.kind;
	values.repositoryUri = definition.target.repositoryUri;
	values.repositoryName = definition.target.repositoryName;
	values.baseRef = definition.target.baseRef ?? '';
	values.agentId = definition.agentId;
	values.modelId = definition.modelId ?? '';
	values.effortId = definition.effortId ?? '';
	values.permissionId = definition.permissionId ?? '';
	values.prompt = definition.prompt;
	values.dailyLimit = definition.dailyLimit;
	values.precheckCommand = definition.precheck?.command ?? '';
	values.precheckTimeoutSeconds = definition.precheck?.timeoutSeconds ?? PARADIS_SCHEDULED_RUN_PRECHECK_DEFAULT_TIMEOUT_SECONDS;
	// 項目の無い定義（この設定を足す前に作ったもの）は閉じない。新規の既定（オン）を引き継がない
	values.closeWhenDone = definition.closeWhenDone === true;
	return values;
}

function emptyFormValues(): IFormValues {
	return {
		name: '', scheduleKind: 'weekdays', time: '09:00', dayOfWeek: 1, everyHours: 3, minute: 0, cron: '0 9 * * 1-5',
		targetKind: 'repository', repositoryUri: '', repositoryName: '', baseRef: '',
		agentId: '', modelId: '', effortId: '', permissionId: '', prompt: '',
		dailyLimit: PARADIS_SCHEDULED_RUN_DEFAULT_DAILY_LIMIT,
		precheckCommand: '', precheckTimeoutSeconds: PARADIS_SCHEDULED_RUN_PRECHECK_DEFAULT_TIMEOUT_SECONDS,
		closeWhenDone: PARADIS_CLOSE_WHEN_DONE_DEFAULT_FOR_NEW,
	};
}

/** 制限時間の選択肢の表示（30 秒・1 分・2 分…）。 */
function precheckTimeoutLabel(seconds: number): string {
	return seconds < 60
		? localize('paradis.scheduledRuns.precheckSeconds', "{0} 秒", seconds)
		: localize('paradis.scheduledRuns.precheckMinutes', "{0} 分", seconds / 60);
}

/** 事前確認の結果の表示（説明の 1 行と、出力の末尾）。 */
function precheckResultText(result: IParadisScheduledRunPrecheckResult): string {
	const summary = paradisScheduledRunPrecheckSummary(result);
	return result.output ? `${summary}\n${result.output}` : summary;
}

/** フォームの時刻の欄から cron 式を作る（Bot の見回りの欄と同じ決まり）。 */
export function paradisFormScheduleToCron(values: Pick<IFormValues, 'scheduleKind' | 'time' | 'dayOfWeek' | 'everyHours' | 'minute' | 'cron'>): string {
	return paradisScheduleFieldsToCron(values);
}

/**
 * 保存せずに閉じた編集のフォーム（`edit:<定期実行の id>` または新規の `new:<スペース>` → 値）。別のモーダルを開いたとき、
 * 閉じるボタン・外側の押下・Esc・左の一覧・「新規作成」で離れたときに打ちかけの入力を覚えておき、次に同じ定期実行の
 * 編集（新規なら新規作成）を始めたときに戻す。捨てるのは「キャンセル」（入力があれば確かめてから）と保存だけ。新規の
 * 下書きはスペースごとに分ける（分けないと、あるスペースのリポジトリを選んだ下書きが、別のスペースの新規作成に戻る）。
 */
const formDrafts = new ParadisModalDrafts<IFormValues>();
const NEW_FORM_DRAFT_KEY = 'new';

/** 下書きのキー。新規はスペース（`activeStateKey`）ごとに分ける。 */
export function paradisScheduledRunFormDraftKey(id: string | undefined, spaceKey: string | undefined): string {
	return id === undefined ? `${NEW_FORM_DRAFT_KEY}:${spaceKey ?? ''}` : `edit:${id}`;
}

function draftFromForm(values: IFormValues): IParadisScheduledRunDraft {
	return {
		...(values.id ? { id: values.id } : {}),
		name: values.name,
		schedule: paradisFormScheduleToCron(values),
		target: {
			kind: values.targetKind,
			repositoryUri: values.repositoryUri,
			repositoryName: values.repositoryName,
			...(values.targetKind === 'newSpace' && values.baseRef.trim() ? { baseRef: values.baseRef.trim() } : {}),
		},
		agentId: values.agentId,
		...(values.modelId ? { modelId: values.modelId } : {}),
		...(values.effortId ? { effortId: values.effortId } : {}),
		...(values.permissionId ? { permissionId: values.permissionId } : {}),
		prompt: values.prompt,
		dailyLimit: values.dailyLimit,
		...(values.precheckCommand.trim() ? { precheck: { command: values.precheckCommand, timeoutSeconds: values.precheckTimeoutSeconds } } : {}),
		closeWhenDone: values.closeWhenDone,
	};
}

/** ボタンを押せなくする。UI キットのボタンは押せない見た目を `disabled` のクラスで描くので、両方を合わせる。 */
function setButtonDisabled(button: HTMLButtonElement, disabled: boolean): void {
	button.disabled = disabled;
	button.classList.toggle('disabled', disabled);
}

export class ParadisScheduledRunsDialog extends Disposable {

	private readonly backdrop: HTMLElement;
	private readonly modal: HTMLElement;
	private readonly navList: HTMLElement;
	private readonly content: HTMLElement;
	private readonly message: HTMLElement;
	private readonly contentDisposables = this._register(new DisposableStore());
	private readonly navDisposables = this._register(new DisposableStore());
	/** 事前確認の「試す」で走らせているコマンド。画面を閉じたら止める（制限時間まで残さない）。 */
	private readonly precheckTry = this._register(new MutableDisposable());
	private readonly _onDidDispose = this._register(new Emitter<void>());
	/** 閉じた（破棄した）ときに 1 回だけ鳴る。開いた側が参照を外すのに使う。 */
	readonly onDidDispose: Event<void> = this._onDidDispose.event;

	private state: IParadisScheduledRunsState | undefined;
	private selectedId: string | undefined;
	/** 編集中（新規は id なし）。編集中は記録が変わっても本文を作り直さない。 */
	private editing: IFormValues | undefined;
	/** 編集のフォームで何か入力したか（開いた直後の選択肢の補正は数えない）。下書きを戻したときは最初から true。 */
	private editingDirty = false;
	/** 今の編集の下書きのキー。編集を始めたときのスペースで決め、閉じる・取り消す・保存するときも同じキーを使う。 */
	private editingDraftKey = '';
	/** 編集のフォームに下書きを戻したか（描き直しても注記を出し続ける）。 */
	private editingRestored = false;
	private usage: Map<string, IRunUsage> | undefined;
	private usageRequested = false;

	constructor(
		@ILayoutService layoutService: ILayoutService,
		@IParadisScheduledRunsClient private readonly client: IParadisScheduledRunsClient,
		@IParadisWorkspaceSwitchService private readonly switchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@IParadisAgentModelCatalogService private readonly modelCatalogService: IParadisAgentModelCatalogService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
		@ICommandService private readonly commandService: ICommandService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.backdrop = $('.paradis-scheduled-runs-backdrop.paradis-modal-backdrop');
		this.modal = dom.append(this.backdrop, $('.paradis-scheduled-runs'));
		this.modal.classList.add(...paradisModalClasses(ParadisModalSize.Large));
		this.modal.setAttribute('role', 'dialog');
		this.modal.setAttribute('aria-modal', 'true');

		const header = dom.append(this.modal, $('.psr-header'));
		const title = dom.append(header, $('h2'));
		title.id = 'paradis-scheduled-runs-title';
		title.textContent = localize('paradis.scheduledRuns.title', "定期実行");
		this.modal.setAttribute('aria-labelledby', title.id);
		dom.append(header, $('.psr-spacer'));
		const createButton = this.button(header, localize('paradis.scheduledRuns.create', "新規作成"), 'primary', Codicon.add);
		this._register(dom.addDisposableListener(createButton, 'click', () => this.startEdit(undefined)));
		const close = dom.append(header, $('button.psr-close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('paradis.scheduledRuns.close', "閉じる"));
		close.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.close)}`));
		this._register(dom.addDisposableListener(close, 'click', () => this.dispose()));

		const body = dom.append(this.modal, $('.psr-body'));
		const nav = dom.append(body, $('nav.psr-nav'));
		dom.append(nav, $('.psr-nav-caption')).textContent = localize('paradis.scheduledRuns.navCaption', "定期実行");
		this.navList = dom.append(nav, $('.psr-nav-list'));
		const main = dom.append(body, $('.psr-main'));
		this.message = dom.append(main, $('.psr-message'));
		this.message.setAttribute('role', 'status');
		this.content = dom.append(main, $('.psr-content'));

		this.modal.tabIndex = -1;
		this._register(dom.addDisposableListener(this.backdrop, 'mousedown', e => {
			if (e.target === this.backdrop) {
				this.dispose();
			}
		}));

		this._register(this.client.onDidChange(() => this.reload()));
		this._register(this.modelCatalogService.onDidChange(() => {
			if (this.editing) {
				this.renderContent();
			}
		}));
		this.modelCatalogService.refresh();
		layoutService.activeContainer.appendChild(this.backdrop);
		// 開く前のフォーカスを覚えて閉じたら戻す・Esc はモーダル全体で受ける・描き直しで外れたフォーカスを
		// 押していたボタンへ戻す・後から開いたモーダルを前に出す（「設定 (Para Code)」と同じ仕組み）
		this._register(new ParadisModalFocus({
			backdrop: this.backdrop,
			modal: this.modal,
			onEscape: () => {
				if (this.editing) {
					// 閉じるボタンと同じく、入力は下書きに残す（捨てるのは「キャンセル」だけ）
					this.leaveEdit();
					this.renderNav();
					this.renderContent();
				} else {
					this.dispose();
				}
			},
			close: () => this.dispose(),
		}));
		this.modal.focus();
		this.reload();
	}

	override dispose(): void {
		if (this._store.isDisposed) {
			return;
		}
		// 編集の途中で閉じられたら（別のモーダル・閉じるボタン・外側の押下）、入力を下書きとして残す
		this.keepEditingDraft();
		this.backdrop.remove();
		this._onDidDispose.fire();
		super.dispose();
	}

	/** 編集のフォームで入力していれば、下書きとして残す（閉じる・別の定期実行へ移る・新規作成へ切り替えるとき）。 */
	private keepEditingDraft(): boolean {
		if (this.editing && this.editingDirty) {
			formDrafts.keep(this.editingDraftKey, this.editing);
			return true;
		}
		return false;
	}

	/** 編集をやめて一覧へ戻る（Esc・左の一覧）。入力していれば下書きに残し、そのことを知らせる。描き直しは呼ぶ側がする。 */
	private leaveEdit(): void {
		const isNew = !this.editing?.id;
		const kept = this.keepEditingDraft();
		this.editing = undefined;
		if (kept) {
			this.showMessage(isNew
				? localize('paradis.scheduledRuns.newDraftKept', "入力中の内容を下書きに残しました。もう一度「新規作成」を押すと戻ります。")
				: localize('paradis.scheduledRuns.draftKept', "編集中の内容を下書きに残しました。もう一度「編集」を押すと戻ります。"), 'info');
		} else {
			this.clearMessage();
		}
	}

	// ---------- 読み込み ----------

	private async reload(): Promise<void> {
		try {
			const state = await this.client.getState();
			if (this._store.isDisposed) {
				return;
			}
			this.state = state;
		} catch (error) {
			this.logService.warn('[ParadisScheduledRuns] could not read the state', error);
			this.showMessage(localize('paradis.scheduledRuns.loadFailed', "定期実行の一覧を読めませんでした。"), 'error');
			return;
		}
		if (this.selectedId === undefined || !this.state.definitions.some(definition => definition.id === this.selectedId)) {
			this.selectedId = this.state.definitions[0]?.id;
		}
		this.renderNav();
		if (!this.editing) {
			this.renderContent();
		}
	}

	private definition(id: string | undefined): IParadisScheduledRunDefinition | undefined {
		return id === undefined ? undefined : this.state?.definitions.find(definition => definition.id === id);
	}

	private runsOf(id: string): IParadisScheduledRunRecord[] {
		return (this.state?.runs ?? []).filter(run => run.definitionId === id).sort((a, b) => b.createdAt - a.createdAt);
	}

	// ---------- 左の一覧 ----------

	private renderNav(): void {
		this.navDisposables.clear();
		dom.clearNode(this.navList);
		const definitions = this.state?.definitions ?? [];
		const drafts = new Set(formDrafts.keys());
		if (definitions.length === 0) {
			dom.append(this.navList, $('.psr-nav-empty')).textContent = localize('paradis.scheduledRuns.navEmpty', "まだありません。「新規作成」から作ります。");
			return;
		}
		for (const definition of definitions) {
			const item = dom.append(this.navList, $('button.psr-nav-item.paradis-focus-ring-inset')) as HTMLButtonElement;
			item.type = 'button';
			const active = this.editing ? this.editing.id === definition.id : definition.id === this.selectedId;
			item.classList.toggle('active', active);
			if (active) {
				// 選んでいる項目を読み上げにも伝える（項目は描くたびに作り直すので、他の項目には付いていない）
				item.setAttribute('aria-current', 'true');
			}
			const latest = this.runsOf(definition.id)[0];
			const dot = dom.append(item, $('span.psr-dot'));
			dot.classList.add(definition.enabled ? (latest ? `tone-${statusTone(latest)}` : 'tone-idle') : 'tone-off');
			const main = dom.append(item, $('span.psr-nav-main'));
			const title = dom.append(main, $('span.psr-nav-title'));
			dom.append(title, $('span.psr-nav-name')).textContent = definition.name;
			if (drafts.has(paradisScheduledRunFormDraftKey(definition.id, undefined))) {
				createParadisChip(title, localize('paradis.scheduledRuns.draftChip', "下書き"), 'warning');
			}
			if (definition.createdByAgent) {
				dom.append(main, $('span.psr-chip')).textContent = localize('paradis.scheduledRuns.createdByAgent', "エージェントが作成");
			}
			const sub = dom.append(main, $('span.psr-nav-sub'));
			const next = this.state?.nextRuns[definition.id];
			sub.textContent = !definition.enabled
				? (definition.disabledReason ? localize('paradis.scheduledRuns.navDisabledChecked', "無効（要確認）") : localize('paradis.scheduledRuns.navDisabled', "無効"))
				: next !== undefined
					? localize('paradis.scheduledRuns.navNext', "次回 {0}", paradisFormatScheduledTime(next))
					: paradisDescribeCron(definition.schedule);
			if (paradisCronLegacyWarning(definition.schedule) !== undefined) {
				createParadisChip(title, localize('paradis.scheduledRuns.legacyChip', "式を確認"), 'warning');
			}
			this.navDisposables.add(dom.addDisposableListener(item, 'click', () => {
				if (this.editing) {
					this.leaveEdit();
				} else {
					this.clearMessage();
				}
				this.selectedId = definition.id;
				this.renderNav();
				this.renderContent();
			}));
		}
	}

	// ---------- 右の本文 ----------

	private renderContent(): void {
		this.contentDisposables.clear();
		dom.clearNode(this.content);
		if (this.editing) {
			this.renderForm(this.editing);
			return;
		}
		const definition = this.definition(this.selectedId);
		if (!definition) {
			this.renderEmpty();
			return;
		}
		this.renderDetail(definition);
	}

	private renderEmpty(): void {
		const empty = dom.append(this.content, $('.psr-empty'));
		dom.append(empty, $('.psr-empty-title')).textContent = localize('paradis.scheduledRuns.emptyTitle', "決まった時刻にエージェントを動かせます");
		dom.append(empty, $('p')).textContent = localize('paradis.scheduledRuns.emptyBody', "作った定期実行は無効の状態で始まります。中身を確かめてから有効にしてください。同じものは同時に 1 つだけ動き、1 回 30 分で打ち切ります。PC がスリープ中やアプリを終了している間は実行できません。");
		const button = this.button(empty, localize('paradis.scheduledRuns.create', "新規作成"), 'primary', Codicon.add);
		this.contentDisposables.add(dom.addDisposableListener(button, 'click', () => this.startEdit(undefined)));
	}

	private renderDetail(definition: IParadisScheduledRunDefinition): void {
		const head = dom.append(this.content, $('.psr-detail-head'));
		dom.append(head, $('h3')).textContent = definition.name;
		if (definition.createdByAgent) {
			dom.append(head, $('span.psr-chip')).textContent = localize('paradis.scheduledRuns.createdByAgent', "エージェントが作成");
		}
		const toggleLabel = dom.append(head, $('label.psr-toggle-label'));
		const toggle = this.contentDisposables.add(new ParadisSwitch(toggleLabel, { checked: definition.enabled }));
		dom.append(toggleLabel, $('span')).textContent = definition.enabled ? localize('paradis.scheduledRuns.enabled', "有効") : localize('paradis.scheduledRuns.disabled', "無効");
		this.contentDisposables.add(toggle.onDidChange(async checked => {
			toggle.enabled = false;
			// エージェントが作ったものを初めて有効にするときは、時刻で走る中身（指示と事前確認のコマンド）を見せて確かめる
			if (checked && definition.agentReviewPending && !await this.confirmAgentCreated(definition)) {
				if (!this._store.isDisposed) {
					this.renderContent();
				}
				return;
			}
			const result = await this.client.setEnabled(definition.id, checked);
			if (!result.ok) {
				this.showMessage(result.error ?? '', 'error');
			} else {
				this.clearMessage();
			}
		}));
		dom.append(head, $('.psr-spacer'));
		const runNow = this.button(head, localize('paradis.scheduledRuns.runNow', "今すぐ実行"), 'secondary', Codicon.play);
		this.contentDisposables.add(dom.addDisposableListener(runNow, 'click', () => this.runNow(definition)));
		const edit = this.button(head, localize('paradis.scheduledRuns.edit', "編集"), 'secondary', Codicon.edit);
		this.contentDisposables.add(dom.addDisposableListener(edit, 'click', () => this.startEdit(definition)));
		const remove = this.button(head, localize('paradis.scheduledRuns.delete', "削除"), 'danger', Codicon.trash);
		this.contentDisposables.add(dom.addDisposableListener(remove, 'click', () => this.deleteDefinition(definition)));

		if (!definition.enabled && definition.disabledReason) {
			const warning = dom.append(this.content, $('.psr-message.visible.error'));
			warning.textContent = definition.disabledReason === 'modifiedOutside'
				? localize('paradis.scheduledRuns.disabledModified', "保存ファイルの中身が Para Code の外で書き換えられていたため、無効に戻しました。指示と設定を確かめてから有効にしてください。")
				: localize('paradis.scheduledRuns.disabledInvalid', "保存ファイルの中身が規則（間隔・回数など）を満たしていなかったため、無効に戻しました。編集して保存し直してください。");
		}
		const legacyWarning = paradisCronLegacyWarning(definition.schedule);
		if (legacyWarning !== undefined) {
			dom.append(this.content, $('.psr-message.visible.error')).textContent = legacyWarning;
		}
		const summary = dom.append(this.content, $('.psr-summary'));
		const next = this.state?.nextRuns[definition.id];
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.schedule', "スケジュール"), (value => {
			dom.append(value, $('span')).textContent = paradisDescribeCron(definition.schedule);
			dom.append(value, $('code.psr-cron')).textContent = definition.schedule;
			if (definition.enabled && next !== undefined) {
				dom.append(value, $('span.psr-muted')).textContent = localize('paradis.scheduledRuns.nextAt', "次回 {0}", paradisFormatScheduledTime(next));
			}
		}));
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.target', "実行先"), value => {
			value.textContent = definition.target.kind === 'newSpace'
				? localize('paradis.scheduledRuns.target.newSpaceIn', "毎回新しいスペースを作成（{0}）", definition.target.repositoryName)
				: localize('paradis.scheduledRuns.target.repositoryIn', "リポジトリ本体（{0}）", definition.target.repositoryName);
			if (!this.switchService.repositories.some(repository => repository.uri.toString() === definition.target.repositoryUri)) {
				dom.append(value, $('span.psr-warn')).textContent = localize('paradis.scheduledRuns.repositoryElsewhere', "このウィンドウでは開いていません。開いているウィンドウで実行されます。");
			}
		});
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.agent', "エージェント"), value => {
			const agent = this.agents().find(candidate => candidate.id === definition.agentId);
			const parts = [agent?.label ?? definition.agentId];
			const model = agent?.models?.find(option => option.id === definition.modelId);
			if (definition.modelId) {
				parts.push(model?.label ?? definition.modelId);
			}
			if (definition.effortId) {
				parts.push(definition.effortId);
			}
			const permission = agent?.permissions?.find(option => option.id === definition.permissionId);
			if (definition.permissionId) {
				parts.push(permission?.label ?? definition.permissionId);
			}
			value.textContent = parts.join(' / ');
			if (permission?.danger) {
				value.classList.add('psr-danger-text');
			}
		});
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.prompt', "指示"), value => {
			dom.append(value, $('pre.psr-prompt')).textContent = definition.prompt;
		});
		if (definition.precheck) {
			const precheck = definition.precheck;
			this.summaryRow(summary, localize('paradis.scheduledRuns.field.precheck', "事前確認"), value => {
				dom.append(value, $('pre.psr-prompt.psr-mono')).textContent = precheck.command;
				dom.append(value, $('span.psr-muted')).textContent = localize('paradis.scheduledRuns.precheckDetail', "{0} で打ち切り。0 で終わったときだけ起動します（手動の実行では走らせません）。", precheckTimeoutLabel(precheck.timeoutSeconds));
			});
		}
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.closeWhenDone', "終わったら"), value => {
			value.textContent = definition.closeWhenDone === true
				? localize('paradis.scheduledRuns.closeWhenDone.on', "タブを閉じる（許可待ち・質問中・エラーのときは残す）")
				: localize('paradis.scheduledRuns.closeWhenDone.off', "タブを残す");
		});
		this.summaryRow(summary, localize('paradis.scheduledRuns.field.guards', "安全装置"), value => {
			value.textContent = localize('paradis.scheduledRuns.guards', "同時実行 1 / 1 日 {0} 回まで / 最短 {1} 分間隔 / 1 回 30 分で停止", definition.dailyLimit, PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES);
		});

		const runs = this.runsOf(definition.id);
		this.renderHistory(runs);
		if (definition.target.kind === 'newSpace' || runs.some(run => run.space)) {
			this.renderCleanup(definition);
		}
	}

	private renderHistory(runs: readonly IParadisScheduledRunRecord[]): void {
		const section = dom.append(this.content, $('.psr-section'));
		dom.append(section, $('h4')).textContent = localize('paradis.scheduledRuns.history', "実行履歴");
		if (runs.length === 0) {
			dom.append(section, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.historyEmpty', "まだ実行していません。");
			return;
		}
		this.requestUsage(runs);
		const table = dom.append(section, $('table.psr-table'));
		const headRow = dom.append(dom.append(table, $('thead')), $('tr'));
		for (const label of [
			localize('paradis.scheduledRuns.col.start', "開始"),
			localize('paradis.scheduledRuns.col.status', "状態"),
			localize('paradis.scheduledRuns.col.output', "最後の出力"),
			localize('paradis.scheduledRuns.col.tokens', "トークン"),
			localize('paradis.scheduledRuns.col.cost', "推定コスト"),
			'',
		]) {
			dom.append(headRow, $('th')).textContent = label;
		}
		const tbody = dom.append(table, $('tbody'));
		for (const run of runs.slice(0, HISTORY_ROWS)) {
			const row = dom.append(tbody, $('tr'));
			const time = run.startedAt ?? run.scheduledFor ?? run.createdAt;
			const startCell = dom.append(row, $('td.psr-nowrap'));
			startCell.textContent = paradisFormatScheduledTime(time);
			if (run.trigger === 'manual') {
				dom.append(startCell, $('span.psr-chip')).textContent = localize('paradis.scheduledRuns.trigger.manual', "手動");
			} else if (run.trigger === 'catchUp' && run.status !== 'skipped') {
				dom.append(startCell, $('span.psr-chip')).textContent = localize('paradis.scheduledRuns.trigger.catchUp', "後から");
			}
			const statusCell = dom.append(row, $('td.psr-nowrap'));
			dom.append(statusCell, $(`span.psr-dot.tone-${statusTone(run)}`));
			dom.append(statusCell, $('span')).textContent = paradisScheduledRunRecordStatusLabel(run);
			const outputCell = dom.append(row, $('td.psr-output'));
			// 事前確認で見送った回は、終了コードと出力の末尾を出す（記録はファイルから読むので形を確かめる）
			const precheck = run.status === 'skipped' && run.precheck && typeof run.precheck.durationMs === 'number' ? run.precheck : undefined;
			const output = run.lastMessage
				?? run.detail
				?? (precheck ? paradisScheduledRunPrecheckSummary(precheck) : undefined)
				?? (run.reason ? paradisScheduledRunReasonLabel(run.reason, run) : undefined)
				?? '';
			outputCell.textContent = output;
			outputCell.title = precheck ? precheckResultText(precheck) : output;
			if (run.coalesced) {
				dom.append(outputCell, $('span.psr-muted')).textContent = localize('paradis.scheduledRuns.coalesced', "（逃した {0} 回分をまとめて実行）", run.coalesced);
			}
			const usage = run.sessionId ? this.usage?.get(run.sessionId) : undefined;
			dom.append(row, $('td.psr-num')).textContent = usage?.tokens !== undefined ? usage.tokens.toLocaleString() : '—';
			dom.append(row, $('td.psr-num')).textContent = usage?.cost !== undefined ? (usage.unpriced ? paradisFormatPricedUsd(usage.cost, true) : `$${usage.cost.toFixed(2)}`) : '—';
			const actions = dom.append(row, $('td.psr-actions'));
			if (paradisIsActiveRunStatus(run.status)) {
				const stop = this.button(actions, localize('paradis.scheduledRuns.stop', "停止"), 'secondary', Codicon.debugStop, true);
				this.contentDisposables.add(dom.addDisposableListener(stop, 'click', async () => {
					setButtonDisabled(stop, true);
					const result = await this.client.stop(run.id);
					if (!result.ok) {
						this.showMessage(result.error ?? '', 'error');
					}
				}));
			}
			if (run.space && this.findWorktree(run.space.stateKey)) {
				const open = this.button(actions, localize('paradis.scheduledRuns.openSpace', "スペースを開く"), 'secondary', Codicon.goToFile, true);
				this.contentDisposables.add(dom.addDisposableListener(open, 'click', () => this.openSpace(run)));
			}
		}
		if (runs.length > HISTORY_ROWS) {
			dom.append(section, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.historyMore', "ほか {0} 件（古い順に 100 件まで残します）", runs.length - HISTORY_ROWS);
		}
		dom.append(section, $('.psr-note')).textContent = localize('paradis.scheduledRuns.usageNote', "トークンと推定コストは Claude Code の会話だけを ccusage から引いています。Codex の回は表示しません。");
	}

	private renderCleanup(definition: IParadisScheduledRunDefinition): void {
		const section = dom.append(this.content, $('.psr-section'));
		dom.append(section, $('h4')).textContent = localize('paradis.scheduledRuns.cleanup', "片付け候補のスペース");
		dom.append(section, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.cleanupDesc', "この定期実行が作ったスペースのうち、新しい {0} 件より古いものです。自動では消しません。", PARADIS_SCHEDULED_RUN_KEEP_SPACES);
		const alive = paradisCleanupCandidateSpaces(definition.id, this.state?.runs ?? [], space => this.findWorktree(space.stateKey) !== undefined);
		if (alive.length === 0) {
			dom.append(section, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.cleanupEmpty', "今はありません。");
			return;
		}
		const list = dom.append(section, $('.psr-cleanup-list'));
		for (const run of alive) {
			const space = run.space!;
			const row = dom.append(list, $('.psr-cleanup-row'));
			const main = dom.append(row, $('.psr-cleanup-main'));
			dom.append(main, $('.psr-cleanup-name')).textContent = space.name;
			dom.append(main, $('.psr-muted')).textContent = `${space.branch} · ${paradisFormatScheduledTime(run.createdAt)}`;
			const open = this.button(row, localize('paradis.scheduledRuns.openSpace', "スペースを開く"), 'secondary', undefined, true);
			this.contentDisposables.add(dom.addDisposableListener(open, 'click', () => this.openSpace(run)));
			const remove = this.button(row, localize('paradis.scheduledRuns.removeSpace', "削除…"), 'secondary', undefined, true);
			this.contentDisposables.add(dom.addDisposableListener(remove, 'click', () => this.removeSpace(run)));
			const forget = this.button(row, localize('paradis.scheduledRuns.forgetSpace', "一覧から外す"), 'secondary', undefined, true);
			this.contentDisposables.add(dom.addDisposableListener(forget, 'click', () => this.client.forgetSpace(run.id)));
		}
	}

	private summaryRow(container: HTMLElement, label: string, fill: (value: HTMLElement) => void): void {
		const row = dom.append(container, $('.psr-summary-row'));
		dom.append(row, $('.psr-summary-label')).textContent = label;
		fill(dom.append(row, $('.psr-summary-value')));
	}

	// ---------- 操作 ----------

	private async runNow(definition: IParadisScheduledRunDefinition): Promise<void> {
		const result = await this.client.runNow(definition.id);
		if (!result.ok) {
			this.showMessage(result.error ?? '', 'error');
			return;
		}
		const here = this.switchService.repositories.some(repository => repository.uri.toString() === definition.target.repositoryUri);
		this.showMessage(here
			? localize('paradis.scheduledRuns.runNowStarted', "実行を始めました。30 分で打ち切ります。")
			: localize('paradis.scheduledRuns.runNowElsewhere', "開始待ちにしました。リポジトリ「{0}」を開いているウィンドウで実行されます。", definition.target.repositoryName), 'info');
	}

	/** エージェントが作った定期実行を初めて有効にする前の確認。 */
	private async confirmAgentCreated(definition: IParadisScheduledRunDefinition): Promise<boolean> {
		const lines = [
			localize('paradis.scheduledRuns.agentReviewPrompt', "指示:\n{0}", definition.prompt),
			definition.precheck
				? localize('paradis.scheduledRuns.agentReviewPrecheck', "事前確認のコマンド（時刻ごとにこの PC で実行します）:\n{0}", definition.precheck.command)
				: localize('paradis.scheduledRuns.agentReviewNoPrecheck', "事前確認: なし"),
			localize('paradis.scheduledRuns.agentReviewSchedule', "スケジュール: {0}（{1}）", paradisDescribeCron(definition.schedule), definition.schedule),
		];
		const { confirmed } = await this.paradisDialogService.confirm({
			// エージェントが作ったものの承認なので、Enter では通さない
			focusCancel: true,
			type: 'warning',
			message: localize('paradis.scheduledRuns.agentReviewTitle', "エージェントが作った定期実行「{0}」を有効にしますか？", definition.name),
			detail: lines.join('\n\n'),
			primaryButton: localize('paradis.scheduledRuns.agentReviewEnable', "有効にする"),
		});
		return confirmed;
	}

	private async deleteDefinition(definition: IParadisScheduledRunDefinition): Promise<void> {
		const { confirmed } = await this.paradisDialogService.confirm({
			destructive: true,
			type: 'warning',
			message: localize('paradis.scheduledRuns.deleteConfirm', "定期実行「{0}」を削除しますか？", definition.name),
			detail: localize('paradis.scheduledRuns.deleteDetail', "実行履歴も消えます。作成したスペースはそのまま残ります。動いている回は止めます。"),
			primaryButton: localize('paradis.scheduledRuns.deleteButton', "削除"),
		});
		if (!confirmed || this._store.isDisposed) {
			return;
		}
		const result = await this.client.delete(definition.id);
		if (!result.ok) {
			this.showMessage(result.error ?? '', 'error');
			return;
		}
		formDrafts.discard(paradisScheduledRunFormDraftKey(definition.id, undefined));
	}

	private findWorktree(stateKey: string): IParadisWorktree | undefined {
		for (const repository of this.switchService.repositories) {
			const found = this.worktreeService.getDetectedWorktrees(repository.id).find(worktree => paradisWorktreeStateKey(worktree.uri) === stateKey && !worktree.missing);
			if (found) {
				return found;
			}
		}
		return undefined;
	}

	private async openSpace(run: IParadisScheduledRunRecord): Promise<void> {
		const worktree = run.space && this.findWorktree(run.space.stateKey);
		if (!worktree) {
			return;
		}
		this.dispose();
		await this.switchService.switchToWorktree(worktree);
	}

	private async removeSpace(run: IParadisScheduledRunRecord): Promise<void> {
		const worktree = run.space && this.findWorktree(run.space.stateKey);
		if (!worktree) {
			return;
		}
		// 削除の確認・後始末（teardown スクリプト、開いていれば親へ戻る）は既存の削除コマンドに任せる
		await this.commandService.executeCommand(PARADIS_REMOVE_WORKTREE_COMMAND_ID, worktree);
		if (!this._store.isDisposed && run.space && !this.findWorktree(run.space.stateKey)) {
			await this.client.forgetSpace(run.id);
		}
	}

	// ---------- トークンと金額 ----------

	/** Claude Code の会話だけ、ccusage のセッション一覧から引く（ダイアログを開いている間に1回）。 */
	private requestUsage(runs: readonly IParadisScheduledRunRecord[]): void {
		if (this.usageRequested || !runs.some(run => run.sessionId && run.agent !== 'codex')) {
			return;
		}
		this.usageRequested = true;
		const executablePath = this.configurationService.getValue<string>(PARADIS_CCUSAGE_SETTING_EXECUTABLE_PATH);
		const since = new Date();
		since.setDate(since.getDate() - (FETCH_WINDOW_DAYS - 1));
		const options = {
			...(typeof executablePath === 'string' && executablePath.trim() ? { executablePath: executablePath.trim() } : {}),
			since: paradisCcusageDateArg(since),
		};
		this.sharedProcessService.getChannel(PARADIS_CCUSAGE_CHANNEL).call<IParadisCcusageSessionRow[]>('fetchRecentSessions', [options]).then(rows => {
			if (this._store.isDisposed) {
				return;
			}
			const usage = new Map<string, IRunUsage>();
			for (const row of rows) {
				if (row.sessionId) {
					usage.set(row.sessionId, { tokens: row.totalTokens, cost: row.totalCost, unpriced: paradisCcusageHasUnpriced(row.modelBreakdowns) });
				}
			}
			this.usage = usage;
			if (!this.editing) {
				this.renderContent();
			}
		}, error => this.logService.info('[ParadisScheduledRuns] ccusage sessions unavailable', error));
	}

	// ---------- 編集 ----------

	private agents(): readonly IParadisAgentCommandTemplate[] {
		return this.modelCatalogService.getAgentTemplates().filter(agent => agent.id !== 'none');
	}

	private startEdit(definition: IParadisScheduledRunDefinition | undefined): void {
		this.keepEditingDraft();
		this.editingDraftKey = paradisScheduledRunFormDraftKey(definition?.id, this.switchService.activeStateKey);
		const draft = formDrafts.take(this.editingDraftKey);
		this.editingDirty = this.editingRestored = draft !== undefined;
		const values = draft ?? (definition ? formValuesFromDefinition(definition) : emptyFormValues());
		if (!definition && !draft) {
			const repository = this.switchService.repositories[0];
			if (repository) {
				values.repositoryUri = repository.uri.toString();
				values.repositoryName = repository.name;
			}
			values.agentId = this.agents()[0]?.id ?? '';
		}
		this.editing = values;
		this.clearMessage();
		this.renderNav();
		this.renderContent();
	}

	/** 「キャンセル」: 入力していれば確かめてから、入力と下書きを捨てて一覧へ戻る。 */
	private async confirmCancelEdit(values: IFormValues): Promise<void> {
		if (this.editingDirty) {
			const { confirmed } = await this.paradisDialogService.confirm({
				destructive: true,
				message: localize('paradis.scheduledRuns.discardConfirm', "未保存の変更を破棄しますか？"),
				primaryButton: localize('paradis.scheduledRuns.discardButton', "破棄"),
			});
			// 確かめている間に閉じた・別の編集へ移ったときは何もしない
			if (!confirmed || this._store.isDisposed || this.editing !== values) {
				return;
			}
		}
		this.cancelEdit();
	}

	private cancelEdit(): void {
		if (this.editing) {
			formDrafts.discard(this.editingDraftKey);
		}
		this.editing = undefined;
		this.clearMessage();
		this.renderNav();
		this.renderContent();
	}

	private renderForm(values: IFormValues): void {
		const form = dom.append(this.content, $('form.psr-form'));
		dom.append(form, $('h3')).textContent = values.id
			? localize('paradis.scheduledRuns.editTitle', "定期実行を編集")
			: localize('paradis.scheduledRuns.createTitle', "定期実行を作成");
		if (!values.id) {
			dom.append(form, $('.psr-note')).textContent = localize('paradis.scheduledRuns.createNote', "作成直後は無効です。中身を確かめてから一覧の右上で有効にしてください。");
		}
		if (this.editingRestored) {
			dom.append(form, $('.psr-note')).textContent = PARADIS_MODAL_DRAFT_RESTORED;
		}
		const error = dom.append(form, $('.psr-form-error'));
		error.setAttribute('role', 'alert');
		// 入力欄・選択肢のどれかを触ったら、閉じられたときに下書きとして残す
		const markDirty = () => { this.editingDirty = true; };
		this.contentDisposables.add(dom.addDisposableListener(form, 'input', markDirty));
		this.contentDisposables.add(dom.addDisposableListener(form, 'change', markDirty));

		// 名前
		const name = this.input(this.formRow(form, localize('paradis.scheduledRuns.field.name', "名前")), values.name);
		name.maxLength = 80;
		this.contentDisposables.add(dom.addDisposableListener(name, 'input', () => { values.name = name.value; update(); }));

		// スケジュール
		const scheduleCell = this.formRow(form, localize('paradis.scheduledRuns.field.schedule', "スケジュール"));
		const scheduleLine = dom.append(scheduleCell, $('.psr-inline'));
		const kind = this.select(scheduleLine, [
			['daily', localize('paradis.scheduledRuns.kind.daily', "毎日")],
			['weekdays', localize('paradis.scheduledRuns.kind.weekdays', "平日（月〜金）")],
			['weekly', localize('paradis.scheduledRuns.kind.weekly', "毎週")],
			['hourly', localize('paradis.scheduledRuns.kind.hourly', "数時間ごと")],
			['cron', localize('paradis.scheduledRuns.kind.cron', "cron 式")],
		], values.scheduleKind, localize('paradis.scheduledRuns.aria.kind', "スケジュールの種類"));
		const dayOfWeek = this.select(scheduleLine, [1, 2, 3, 4, 5, 6, 0].map(day => [String(day), paradisDayOfWeekLabel(day)] as [string, string]), String(values.dayOfWeek), localize('paradis.scheduledRuns.aria.dayOfWeek', "曜日"));
		const time = this.input(scheduleLine, values.time);
		time.type = 'time';
		const everyHours = this.select(scheduleLine, PARADIS_SCHEDULE_EVERY_HOURS.map(hours => [String(hours), hours === 1
			? localize('paradis.scheduledRuns.everyHour', "1 時間ごと")
			: localize('paradis.scheduledRuns.everyHours', "{0} 時間ごと", hours)] as [string, string]), String(values.everyHours), localize('paradis.scheduledRuns.aria.everyHours', "間隔"));
		const minuteLabel = dom.append(scheduleLine, $('span.psr-muted'));
		minuteLabel.textContent = localize('paradis.scheduledRuns.atMinute', "の");
		const minute = this.input(scheduleLine, String(values.minute));
		minute.type = 'number';
		minute.min = '0';
		minute.max = '59';
		minute.classList.add('psr-narrow');
		const minuteSuffix = dom.append(scheduleLine, $('span.psr-muted'));
		minuteSuffix.textContent = localize('paradis.scheduledRuns.minuteSuffix', "分");
		const cron = this.input(scheduleLine, values.cron);
		cron.classList.add('psr-mono');
		cron.placeholder = '0 9 * * 1-5';
		const schedulePreview = dom.append(scheduleCell, $('.psr-muted'));
		// 保存済みの式が意図どおりに動いていない（`*\/90` など）ときは、編集を始めた時点の式で注意を出す
		const storedSchedule = values.id !== undefined ? this.state?.definitions.find(candidate => candidate.id === values.id)?.schedule : undefined;
		const legacyWarning = storedSchedule !== undefined ? paradisCronLegacyWarning(storedSchedule) : undefined;
		if (legacyWarning !== undefined) {
			dom.append(scheduleCell, $('.psr-danger-text')).textContent = legacyWarning;
		}

		// 実行先
		const targetCell = this.formRow(form, localize('paradis.scheduledRuns.field.target', "実行先"));
		const targetLine = dom.append(targetCell, $('.psr-inline'));
		const repositories = this.switchService.repositories.map(repository => [repository.uri.toString(), repository.name] as [string, string]);
		if (values.repositoryUri && !repositories.some(([uri]) => uri === values.repositoryUri)) {
			repositories.unshift([values.repositoryUri, localize('paradis.scheduledRuns.repositoryNotHere', "{0}（このウィンドウに無し）", values.repositoryName)]);
		}
		const repository = this.select(targetLine, repositories, values.repositoryUri, localize('paradis.scheduledRuns.aria.repository', "リポジトリ"));
		const targetKind = this.select(targetLine, [
			['repository', localize('paradis.scheduledRuns.target.repository', "リポジトリ本体で実行")],
			['newSpace', localize('paradis.scheduledRuns.target.newSpace', "毎回新しいスペースを作る")],
		], values.targetKind, localize('paradis.scheduledRuns.aria.targetKind', "実行のしかた"));
		const baseRefLine = dom.append(targetCell, $('.psr-inline'));
		dom.append(baseRefLine, $('span.psr-muted')).textContent = localize('paradis.scheduledRuns.baseRef', "元のブランチ");
		const baseRef = this.input(baseRefLine, values.baseRef);
		baseRef.placeholder = localize('paradis.scheduledRuns.baseRefPlaceholder', "空なら今のブランチ");
		const targetNote = dom.append(targetCell, $('.psr-muted'));

		// エージェント
		const agentCell = this.formRow(form, localize('paradis.scheduledRuns.field.agent', "エージェント"));
		const agentLine = dom.append(agentCell, $('.psr-inline'));
		const agents = this.agents();
		const agent = this.select(agentLine, agents.map(candidate => [candidate.id, candidate.label] as [string, string]), values.agentId, localize('paradis.scheduledRuns.aria.agent', "エージェント"));
		const model = this.select(agentLine, [], values.modelId, localize('paradis.scheduledRuns.aria.model', "モデル"));
		const effort = this.select(agentLine, [], values.effortId, localize('paradis.scheduledRuns.aria.effort', "エフォート"));
		const permission = this.select(agentLine, [], values.permissionId, localize('paradis.scheduledRuns.aria.permission', "権限"));
		const permissionHint = dom.append(agentCell, $('.psr-muted'));
		// settings.json を開くときはこのダイアログを閉じる（開いたエディタが背面に隠れないように）
		this.contentDisposables.add(paradisAppendAgentListLockNotice(agentCell, this.modelCatalogService, () => this.dispose()));

		// 指示
		const prompt = dom.append(this.formRow(form, localize('paradis.scheduledRuns.field.prompt', "指示")), $('textarea.psr-textarea')) as HTMLTextAreaElement;
		prompt.value = values.prompt;
		prompt.rows = 6;
		prompt.placeholder = localize('paradis.scheduledRuns.promptPlaceholder', "例: 依存パッケージの更新を確認して、必要なら PR を作って");
		this.contentDisposables.add(dom.addDisposableListener(prompt, 'input', () => { values.prompt = prompt.value; update(); }));

		// 事前確認
		const precheckCell = this.formRow(form, localize('paradis.scheduledRuns.field.precheck', "事前確認"));
		const precheckInput = dom.append(precheckCell, $('textarea.psr-textarea.psr-mono')) as HTMLTextAreaElement;
		precheckInput.value = values.precheckCommand;
		precheckInput.rows = 2;
		precheckInput.placeholder = localize('paradis.scheduledRuns.precheckPlaceholder', "例: test -n \"$(gh pr list --search 'review-requested:@me' --json number -q '.[0].number')\"（Windows ではコマンドプロンプトで実行）");
		this.contentDisposables.add(dom.addDisposableListener(precheckInput, 'input', () => { values.precheckCommand = precheckInput.value; update(); }));
		const precheckLine = dom.append(precheckCell, $('.psr-inline'));
		const precheckTimeout = this.select(precheckLine, PARADIS_SCHEDULED_RUN_PRECHECK_TIMEOUT_CHOICES.map(seconds => [String(seconds), precheckTimeoutLabel(seconds)] as [string, string]), String(values.precheckTimeoutSeconds), localize('paradis.scheduledRuns.aria.precheckTimeout', "事前確認の時間切れ"));
		this.contentDisposables.add(precheckTimeout.onDidChange(() => { values.precheckTimeoutSeconds = Number(precheckTimeout.value); update(); }));
		const precheckTry = this.button(precheckLine, localize('paradis.scheduledRuns.precheckTry', "試す"), 'secondary', Codicon.play);
		dom.append(precheckCell, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.precheckNote', "コマンドが 0 で終わったときだけエージェントを起動します。0 以外・時間切れなら、その回は見送ります。手動の「今すぐ実行」では走らせません。出力はエージェントには渡しません。リポジトリのフォルダで、macOS・Linux ではログインシェルの環境の sh、Windows ではコマンドプロンプト（cmd.exe）で実行します。");
		const precheckResult = dom.append(precheckCell, $('pre.psr-prompt.psr-mono'));
		precheckResult.style.display = 'none';
		this.contentDisposables.add(dom.addDisposableListener(precheckTry, 'click', () => this.tryPrecheck(values, precheckTry, precheckResult)));

		// 回数
		const limitCell = this.formRow(form, localize('paradis.scheduledRuns.field.limit', "1 日の回数"));
		const limitLine = dom.append(limitCell, $('.psr-inline'));
		const limit = this.input(limitLine, String(values.dailyLimit));
		limit.type = 'number';
		limit.min = '1';
		limit.max = String(PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT);
		limit.classList.add('psr-narrow');
		dom.append(limitLine, $('span.psr-muted')).textContent = localize('paradis.scheduledRuns.limitSuffix', "回まで（手動の実行は止めませんが回数に数えます）");

		// 終わったらタブを閉じる
		const closeCell = this.formRow(form, localize('paradis.scheduledRuns.field.closeWhenDone', "終わったら"));
		const closeWhenDone = this.contentDisposables.add(new ParadisCheck(closeCell, { label: localize('paradis.scheduledRuns.closeWhenDoneLabel', "タブを閉じる"), checked: values.closeWhenDone }));
		dom.append(closeCell, $('.psr-muted')).textContent = localize('paradis.scheduledRuns.closeWhenDoneNote', "エージェントが作業を終えて {0} 秒たっても入力も作業も無ければ、そのターミナルのタブを閉じます。許可待ち・質問中・エラーで止まったタブ、裏でコマンドが動いているタブ、開いて見ているタブは残します。この定期実行から起動されたエージェントのタブも、同じ決まりで閉じます。", PARADIS_CLOSE_WHEN_DONE_QUIET_MS / 1000);
		this.contentDisposables.add(closeWhenDone.onDidChange(checked => { values.closeWhenDone = checked; this.editingDirty = true; }));

		const footer = dom.append(form, $('.psr-form-footer'));
		const cancel = this.button(footer, localize('paradis.scheduledRuns.cancel', "キャンセル"), 'secondary');
		const save = this.button(footer, values.id ? localize('paradis.scheduledRuns.save', "保存") : localize('paradis.scheduledRuns.createButton', "作成"), 'primary');
		save.type = 'submit';

		const fillAgentOptions = () => {
			const template = agents.find(candidate => candidate.id === values.agentId);
			this.fillSelect(model, [['', localize('paradis.scheduledRuns.defaultModel', "既定のモデル")], ...(template?.models ?? []).map(option => [option.id, option.label ?? option.id] as [string, string])], values.modelId);
			model.element.style.display = template?.models?.length ? '' : 'none';
			const modelOption = template?.models?.find(option => option.id === values.modelId);
			const effortIds = (modelOption?.efforts ?? template?.efforts?.map(option => option.id) ?? []);
			this.fillSelect(effort, [['', localize('paradis.scheduledRuns.defaultEffort', "既定のエフォート")], ...effortIds.map(id => [id, id] as [string, string])], values.effortId);
			effort.element.style.display = effortIds.length ? '' : 'none';
			this.fillSelect(permission, (template?.permissions ?? []).map(option => [option.id, option.label] as [string, string]), values.permissionId || template?.permissions?.[0]?.id || '');
			permission.element.style.display = template?.permissions?.length ? '' : 'none';
			values.modelId = model.value;
			values.effortId = effort.value;
			values.permissionId = permission.value === template?.permissions?.[0]?.id ? '' : permission.value;
		};

		const update = () => {
			const showTime = values.scheduleKind === 'daily' || values.scheduleKind === 'weekdays' || values.scheduleKind === 'weekly';
			time.style.display = showTime ? '' : 'none';
			dayOfWeek.element.style.display = values.scheduleKind === 'weekly' ? '' : 'none';
			for (const element of [everyHours.element, minuteLabel, minute, minuteSuffix]) {
				element.style.display = values.scheduleKind === 'hourly' ? '' : 'none';
			}
			cron.style.display = values.scheduleKind === 'cron' ? '' : 'none';
			baseRefLine.style.display = values.targetKind === 'newSpace' ? '' : 'none';
			targetNote.textContent = values.targetKind === 'newSpace'
				? localize('paradis.scheduledRuns.newSpaceNote', "実行のたびにスペース（worktree）を作ります。新しい {0} 件より古いものは片付け候補として一覧に出します（自動では消しません）。", PARADIS_SCHEDULED_RUN_KEEP_SPACES)
				: localize('paradis.scheduledRuns.repositoryNote', "リポジトリのメインのチェックアウトで、新しいターミナルを開いて起動します。");
			const template = agents.find(candidate => candidate.id === values.agentId);
			const permissionOption = template?.permissions?.find(option => option.id === (values.permissionId || template.permissions?.[0]?.id));
			permissionHint.textContent = permissionOption?.danger
				? localize('paradis.scheduledRuns.dangerPermission', "この権限では、エージェントが確認なしでコマンドを実行します。誰も見ていない時刻に動くことに注意してください。")
				: localize('paradis.scheduledRuns.permissionNote', "許可待ちで止まったときは「要対応」として通知し、30 分で打ち切ります。");
			permissionHint.classList.toggle('psr-danger-text', !!permissionOption?.danger);

			const draft = draftFromForm(values);
			const problem = paradisValidateScheduledRunDraft(draft);
			const parsed = paradisParseCron(draft.schedule);
			if (parsed.schedule) {
				const next = paradisNextCronOccurrence(parsed.schedule, Date.now());
				schedulePreview.textContent = next !== undefined
					? localize('paradis.scheduledRuns.preview', "{0}（{1}）· 有効にすると次回 {2}", paradisDescribeCron(draft.schedule), draft.schedule, paradisFormatScheduledTime(next))
					: draft.schedule;
			} else {
				schedulePreview.textContent = '';
			}
			error.textContent = problem ?? '';
			setButtonDisabled(save, problem !== undefined);
			setButtonDisabled(precheckTry, values.precheckCommand.trim().length === 0);
		};

		this.contentDisposables.add(kind.onDidChange(() => { values.scheduleKind = kind.value as ScheduleKind; update(); }));
		this.contentDisposables.add(dayOfWeek.onDidChange(() => { values.dayOfWeek = Number(dayOfWeek.value); update(); }));
		this.contentDisposables.add(dom.addDisposableListener(time, 'input', () => { values.time = time.value; update(); }));
		this.contentDisposables.add(everyHours.onDidChange(() => { values.everyHours = Number(everyHours.value); update(); }));
		this.contentDisposables.add(dom.addDisposableListener(minute, 'input', () => { values.minute = Number(minute.value) || 0; update(); }));
		this.contentDisposables.add(dom.addDisposableListener(cron, 'input', () => { values.cron = cron.value; update(); }));
		this.contentDisposables.add(repository.onDidChange(() => {
			values.repositoryUri = repository.value;
			values.repositoryName = this.switchService.repositories.find(candidate => candidate.uri.toString() === repository.value)?.name ?? values.repositoryName;
			update();
		}));
		this.contentDisposables.add(targetKind.onDidChange(() => { values.targetKind = targetKind.value as ParadisScheduledRunTargetKind; update(); }));
		this.contentDisposables.add(dom.addDisposableListener(baseRef, 'input', () => { values.baseRef = baseRef.value; }));
		this.contentDisposables.add(agent.onDidChange(() => {
			values.agentId = agent.value;
			values.modelId = '';
			values.effortId = '';
			values.permissionId = '';
			fillAgentOptions();
			update();
		}));
		this.contentDisposables.add(model.onDidChange(() => { values.modelId = model.value; values.effortId = ''; fillAgentOptions(); update(); }));
		this.contentDisposables.add(effort.onDidChange(() => { values.effortId = effort.value; }));
		this.contentDisposables.add(permission.onDidChange(() => {
			const template = agents.find(candidate => candidate.id === values.agentId);
			values.permissionId = permission.value === template?.permissions?.[0]?.id ? '' : permission.value;
			update();
		}));
		this.contentDisposables.add(dom.addDisposableListener(limit, 'input', () => { values.dailyLimit = Number(limit.value); update(); }));
		this.contentDisposables.add(dom.addDisposableListener(cancel, 'click', e => { e.preventDefault(); this.confirmCancelEdit(values); }));
		this.contentDisposables.add(dom.addDisposableListener(form, 'submit', async e => {
			e.preventDefault();
			setButtonDisabled(save, true);
			const result = await this.client.save(draftFromForm(values));
			if (this._store.isDisposed) {
				return;
			}
			if (!result.ok) {
				error.textContent = result.error ?? '';
				setButtonDisabled(save, false);
				return;
			}
			formDrafts.discard(this.editingDraftKey);
			this.editing = undefined;
			this.selectedId = result.definition?.id ?? this.selectedId;
			this.showMessage(values.id
				? localize('paradis.scheduledRuns.saved', "保存しました。")
				: localize('paradis.scheduledRuns.created', "作成しました。無効のままです。中身を確かめてから有効にしてください。"), 'info');
			await this.reload();
		}));

		fillAgentOptions();
		update();
		name.focus();
	}

	/** 事前確認を 1 回だけ試し、終了コードと出力をフォームの下に出す（保存はしない）。 */
	private async tryPrecheck(values: IFormValues, button: HTMLButtonElement, output: HTMLElement): Promise<void> {
		setButtonDisabled(button, true);
		output.style.display = '';
		output.classList.remove('psr-danger-text');
		output.textContent = localize('paradis.scheduledRuns.precheckRunning', "事前確認を実行しています…");
		const show = (text: string, failed: boolean) => {
			if (this._store.isDisposed) {
				return;
			}
			setButtonDisabled(button, false);
			output.textContent = text;
			output.classList.toggle('psr-danger-text', failed);
		};
		try {
			// 時刻で走るときと同じく、信頼していないリポジトリではコマンドを走らせない
			const trusted = (await this.workspaceTrustManagementService.getUriTrustInfo(URI.parse(values.repositoryUri))).trusted;
			if (!trusted) {
				show(paradisScheduledRunReasonLabel('precheckUntrusted'), true);
				return;
			}
			const cancellation = new CancellationTokenSource();
			this.precheckTry.value = toDisposable(() => cancellation.dispose(true));
			const response = await this.client.testPrecheck({ command: values.precheckCommand, timeoutSeconds: values.precheckTimeoutSeconds }, values.repositoryUri, cancellation.token);
			if (response.error !== undefined || !response.result) {
				show(response.error ?? '', true);
				return;
			}
			const passed = paradisScheduledRunPrecheckPassed(response.result);
			show(`${passed
				? localize('paradis.scheduledRuns.precheckWouldRun', "通りました。この回はエージェントを起動します。")
				: localize('paradis.scheduledRuns.precheckWouldSkip', "通りませんでした。この回は見送ります。")}\n${precheckResultText(response.result)}`, !passed);
		} catch (error) {
			if (isCancellationError(error)) {
				// 画面を閉じて止めた
				return;
			}
			this.logService.warn('[ParadisScheduledRuns] trying the precheck failed', error);
			show(localize('paradis.scheduledRuns.precheckTryFailed', "事前確認を試せませんでした。"), true);
		}
	}

	private formRow(form: HTMLElement, label: string): HTMLElement {
		const row = dom.append(form, $('.psr-form-row'));
		dom.append(row, $('label.psr-form-label')).textContent = label;
		return dom.append(row, $('.psr-form-field'));
	}

	private input(container: HTMLElement, value: string): HTMLInputElement {
		const input = dom.append(container, $('input.psr-input')) as HTMLInputElement;
		input.type = 'text';
		input.value = value;
		return input;
	}

	private select(container: HTMLElement, options: readonly (readonly [string, string])[], value: string, ariaLabel: string): ParadisSelect {
		const select = this.contentDisposables.add(new ParadisSelect(container, this.contextViewService, this.configurationService, options.map(([id, label]) => ({ value: id, label })), value, { ariaLabel, className: 'psr-select' }));
		// 描いた一覧で選んでも form の change は来ないので、下書きの印はここで付ける
		this.contentDisposables.add(select.onDidChange(() => { this.editingDirty = true; }));
		return select;
	}

	private fillSelect(select: ParadisSelect, options: readonly (readonly [string, string])[], value: string): void {
		select.setOptions(options.map(([id, label]) => ({ value: id, label })), value);
	}

	/** UI キットのボタン。見出し・本文の頭・フッターは標準（28px）、表と片付け候補の行の中は `small`（24px）。 */
	private button(container: HTMLElement, label: string, kind: Extract<ParadisButtonKind, 'primary' | 'secondary' | 'danger'>, icon?: ThemeIcon, small?: boolean): HTMLButtonElement {
		const button = dom.append(container, $('button')) as HTMLButtonElement;
		button.classList.add(...paradisButtonClasses(kind, small));
		button.type = 'button';
		if (icon) {
			button.appendChild($(`span${ThemeIcon.asCSSSelector(icon)}`));
		}
		dom.append(button, $('span')).textContent = label;
		return button;
	}

	private showMessage(text: string, severity: 'info' | 'error'): void {
		this.message.textContent = text;
		this.message.classList.toggle('error', severity === 'error');
		this.message.classList.toggle('visible', text.length > 0);
	}

	private clearMessage(): void {
		this.showMessage('', 'info');
	}
}
