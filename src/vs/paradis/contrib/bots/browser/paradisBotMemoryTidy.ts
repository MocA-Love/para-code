/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot のページの設定のタブの「記憶の整理」の欄。「今すぐ整理する」、定期で整理する設定（毎日・毎週の時刻）、最後の整理の様子、
// 整理の前の写しと今の MEMORY.md の差分、写しに戻す口を持つ。見回りの欄（paradisBotPatrol.ts）が定期実行の欄の下に描く。

import * as DOM from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { paradisSanitizeDisplayText } from '../../agentBrowser/common/paradisAgentBrowserTabs.js';
import { IParadisBotTidyView } from '../../scheduledRuns/common/paradisScheduledRunBotTask.js';
import { paradisDayOfWeekLabel } from '../../scheduledRuns/common/paradisScheduleCron.js';
import { paradisScheduledRunStatusLabel } from '../../scheduledRuns/common/paradisScheduledRuns.js';
import { IParadisBotDiffLine, IParadisBotMemoryTidyDiff, paradisBotLineDiff } from '../common/paradisBotMemoryTidy.js';
import { paradisBotPatrolTime } from '../common/paradisBotPatrolModel.js';
import type { IParadisBotPatrolServices } from './paradisBotPatrol.js';
import { paradisBotTaskReasonLabel } from './paradisBotTasks.js';

const $ = DOM.$;

type Result = Promise<{ readonly ok: boolean; readonly error?: string }>;

/** 記憶の整理の口（Bot のページの登録の側が渡す）。 */
export interface IParadisBotMemoryTidyPort {
	get(botId: string): Promise<IParadisBotTidyView>;
	set(botId: string, value: { readonly schedule: string; readonly enabled: boolean }): Result;
	runNow(botId: string): Result;
	stop(runId: string): Result;
	/** 整理の前の写しと今の MEMORY.md。まだ整理していなければ undefined。 */
	diff(botId: string): Promise<IParadisBotMemoryTidyDiff | undefined>;
	/** 写しに戻す（確かめてから。`changedSince` なら、整理の後の書き足しも消えると知らせる）。戻したら true。 */
	undo(botId: string, takenAt: number, changedSince: boolean): Promise<boolean>;
}

/** 定期の頻度。 */
type TidyEvery = 'daily' | 'weekly';

/** 欄の値から cron 式を作る（毎日・毎週の HH:MM）。 */
export function paradisBotTidyCron(every: TidyEvery, time: string, dayOfWeek: number): string | undefined {
	const match = /^(?<hour>\d{1,2}):(?<minute>\d{2})$/.exec(time);
	const hour = Number(match?.groups?.hour);
	const minute = Number(match?.groups?.minute);
	if (!match || hour > 23 || minute > 59) {
		return undefined;
	}
	return `${minute} ${hour} * * ${every === 'weekly' ? dayOfWeek : '*'}`;
}

/** cron 式を欄の値へ戻す（{@link paradisBotTidyCron} が作った形だけ。ほかは毎日 4:00）。 */
export function paradisBotTidyFields(cron: string): { readonly every: TidyEvery; readonly time: string; readonly dayOfWeek: number } {
	const match = /^(?<minute>\d{1,2}) (?<hour>\d{1,2}) \* \* (?<day>\*|[0-6])$/.exec(cron.trim());
	if (!match?.groups) {
		return { every: 'daily', time: '04:00', dayOfWeek: 0 };
	}
	const time = `${match.groups.hour.padStart(2, '0')}:${match.groups.minute.padStart(2, '0')}`;
	return match.groups.day === '*' ? { every: 'daily', time, dayOfWeek: 0 } : { every: 'weekly', time, dayOfWeek: Number(match.groups.day) };
}

/** 差分に出す行の数の上限（同じ行は前後 2 行だけ残して畳む）。 */
const DIFF_CONTEXT = 2;

/** 同じ行の続きを、変わった行の前後 {@link DIFF_CONTEXT} 行だけ残して畳む（畳んだ所は `undefined`）。 */
export function paradisBotFoldDiff(lines: readonly IParadisBotDiffLine[]): (IParadisBotDiffLine | undefined)[] {
	const keep = lines.map((line, index) => line.kind !== 'same' || lines.slice(Math.max(0, index - DIFF_CONTEXT), index + DIFF_CONTEXT + 1).some(near => near.kind !== 'same'));
	const result: (IParadisBotDiffLine | undefined)[] = [];
	keep.forEach((kept, index) => {
		if (kept) {
			result.push(lines[index]);
		} else if (result[result.length - 1] !== undefined || result.length === 0) {
			result.push(undefined);
		}
	});
	return result;
}

/** Bot 1 つ分の「記憶の整理」の欄。 */
export class ParadisBotMemoryTidySection {

	private view: IParadisBotTidyView | undefined;
	private diff: IParadisBotMemoryTidyDiff | null | undefined;
	private loading = false;
	private stale = false;
	/** 読めなかった（読み直しを繰り返さず、次の知らせまで「読めませんでした」を出す）。 */
	private failed = false;
	private busy = false;
	private draft: { enabled: boolean; every: TidyEvery; time: string; dayOfWeek: number } | undefined;

	constructor(
		private readonly botId: string,
		private readonly port: IParadisBotMemoryTidyPort,
		private readonly services: IParadisBotPatrolServices,
		private readonly rerender: () => void,
	) { }

	invalidate(): void {
		this.failed = false;
		void this.load();
	}

	forget(): void {
		if (this.loading) {
			this.stale = true;
		} else {
			this.view = undefined;
			this.diff = undefined;
		}
	}

	private async load(): Promise<void> {
		if (this.loading) {
			this.stale = true;
			return;
		}
		this.loading = true;
		try {
			do {
				this.stale = false;
				try {
					[this.view, this.diff] = await Promise.all([this.port.get(this.botId), this.port.diff(this.botId).then(value => value ?? null, () => null)]);
					this.failed = false;
				} catch {
					this.view = undefined;
					this.failed = true;
				}
			} while (this.stale);
		} finally {
			this.loading = false;
		}
		this.rerender();
	}

	renderSettings(body: HTMLElement, store: DisposableStore): void {
		if (this.view === undefined && !this.loading && !this.failed) {
			void this.load();
		}
		DOM.append(body, $('.paradis-bot-page-section')).textContent = localize('paradis.botTidy.section', "記憶の整理");
		const view = this.view;
		if (view === undefined) {
			DOM.append(body, $('.paradis-bot-page-hint')).textContent = this.failed ? localize('paradis.botTidy.failed', "記憶の整理の様子を読めませんでした。") : localize('paradis.botTidy.loading', "読み込んでいます…");
			return;
		}
		const now = Date.now();
		const fields = paradisBotTidyFields(view.cron);
		const draft = this.draft ??= { enabled: view.enabled, ...fields };
		const grid = DOM.append(body, $('.paradis-bot-settings.paradis-bot-patrol-settings'));
		const rowPair = (label: string): HTMLElement => {
			DOM.append(grid, $('span.paradis-bot-settings-key')).textContent = label;
			return DOM.append(grid, $('.paradis-bot-settings-value'));
		};
		const select = (parent: HTMLElement, options: readonly (readonly [string, string])[], value: string, ariaLabel: string): ParadisSelect =>
			store.add(new ParadisSelect(parent, this.services.contextViewService, this.services.configurationService, options.map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel })), value, { ariaLabel }));

		const enabledLabel = localize('paradis.botTidy.enabled', "定期で整理する");
		const enabled = store.add(new ParadisSwitch(rowPair(enabledLabel), { checked: draft.enabled, ariaLabel: enabledLabel }));
		store.add(enabled.onDidChange(checked => draft.enabled = checked));

		const whenLine = DOM.append(rowPair(localize('paradis.botTidy.when', "時刻")), $('.paradis-bot-patrol-range'));
		const every = select(whenLine, [
			['daily', localize('paradis.botTidy.daily', "毎日")],
			['weekly', localize('paradis.botTidy.weekly', "毎週")],
		], draft.every, localize('paradis.botTidy.aria.every', "整理の頻度"));
		const day = select(whenLine, [1, 2, 3, 4, 5, 6, 0].map(value => [String(value), paradisDayOfWeekLabel(value)] as const), String(draft.dayOfWeek), localize('paradis.botTidy.aria.day', "曜日"));
		const time = store.add(new ParadisInputField(whenLine, { ariaLabel: localize('paradis.botTidy.aria.time', "時刻"), value: draft.time }));
		time.element.classList.add('paradis-bot-patrol-time');
		time.inputElement.type = 'time';
		const updateDay = () => DOM.setVisibility(draft.every === 'weekly', day.element);
		store.add(every.onDidChange(value => {
			draft.every = value === 'weekly' ? 'weekly' : 'daily';
			updateDay();
		}));
		store.add(day.onDidChange(value => draft.dayOfWeek = Number(value)));
		store.add(time.onDidChange(value => draft.time = value));
		updateDay();

		const state = rowPair(localize('paradis.botTidy.state', "前回"));
		DOM.append(state, $('span.paradis-bot-task-result')).textContent = this.stateText(view, now);
		// エージェントの報告の 1 行目（文字として出す）
		const report = paradisSanitizeDisplayText(view.lastRun?.lastMessage?.split(/\r?\n/)[0], 200);
		if (report && view.activeRunId === undefined) {
			DOM.append(rowPair(localize('paradis.botTidy.report', "報告")), $('span.paradis-bot-task-result')).textContent = report;
		}

		const foot = DOM.append(body, $('.paradis-bot-settings-foot'));
		DOM.append(foot, $('span.paradis-bot-settings-help')).textContent = localize('paradis.botTidy.help', "Bot の会話とは別の新しい会話で、MEMORY.md を読んで書き直します。ほかのファイルと道具は使いません（Claude Code の Bot だけ）。整理の前に記憶の写しを取るので、差分を見て元に戻せます。整理の途中で会話が記憶を書き足したときは、書き足しを消さないように整理を書き込みません。");
		const save = store.add(new ParadisButton(foot, { kind: 'secondary', label: localize('paradis.botTidy.save', "保存") }));
		save.enabled = !this.busy;
		store.add(save.onDidClick(() => void this.save()));
		if (view.activeRunId !== undefined) {
			const runId = view.activeRunId;
			const stop = store.add(new ParadisButton(foot, { kind: 'secondary', label: localize('paradis.botTidy.stop', "止める") }));
			stop.enabled = !this.busy;
			store.add(stop.onDidClick(() => void this.act(() => this.port.stop(runId), error => localize('paradis.botTidy.stopFailed', "記憶の整理を止められませんでした: {0}", error))));
		} else {
			const run = store.add(new ParadisButton(foot, { kind: 'primary', label: localize('paradis.botTidy.runNow', "今すぐ整理する") }));
			run.enabled = !this.busy;
			store.add(run.onDidClick(() => void this.act(() => this.port.runNow(this.botId), error => localize('paradis.botTidy.runFailed', "記憶の整理を始められませんでした: {0}", error))));
		}
		this.renderDiff(body, store);
	}

	private stateText(view: IParadisBotTidyView, now: number): string {
		if (view.activeRunId !== undefined) {
			return localize('paradis.botTidy.running', "整理しています");
		}
		const next = view.nextRunAt !== undefined ? localize('paradis.botTidy.next', "次は {0}", paradisBotPatrolTime(view.nextRunAt, now)) : undefined;
		const last = view.lastRun;
		// 「整理しました」は、整理が MEMORY.md を書いたときだけ出す（書かなかった・断ったときはそう出す）
		const outcome = this.diff?.outcome;
		const lastText = last === undefined ? localize('paradis.botTidy.never', "まだ整理していません")
			: last.status === 'completed'
				? outcome === 'written' ? localize('paradis.botTidy.lastDone', "{0} に整理しました", paradisBotPatrolTime(last.finishedAt ?? now, now))
					: outcome === 'refused' ? localize('paradis.botTidy.lastRefused', "{0} に整理しましたが、途中で記憶が書き換わったので書き込みませんでした", paradisBotPatrolTime(last.finishedAt ?? now, now))
						: localize('paradis.botTidy.lastNoWrite', "{0} に整理しましたが、MEMORY.md は書き換えませんでした", paradisBotPatrolTime(last.finishedAt ?? now, now))
				: last.reason !== undefined ? paradisBotTaskReasonLabel(last.reason) : paradisScheduledRunStatusLabel(last.status);
		return next !== undefined ? localize('paradis.botTidy.lastAndNext', "{0} · {1}", lastText, next) : lastText;
	}

	/** 整理の前の写しと今の MEMORY.md の差分（変わった行の前後だけ）と、写しに戻す口。 */
	private renderDiff(body: HTMLElement, store: DisposableStore): void {
		const diff = this.diff;
		// 差分と戻す口は、整理が書いたときだけ（整理の前の写しと、整理が書いた文を比べる。その後の会話の書き足しは入れない）
		if (diff === undefined || diff === null || diff.outcome !== 'written' || diff.after === undefined) {
			return;
		}
		const after = diff.after;
		const lines = paradisBotLineDiff(diff.before, after);
		const details = DOM.append(body, $('details.paradis-bot-tidy-diff')) as HTMLDetailsElement;
		const summary = DOM.append(details, $('summary.paradis-bot-tidy-diff-summary'));
		const added = lines?.filter(line => line.kind === 'added').length ?? 0;
		const removed = lines?.filter(line => line.kind === 'removed').length ?? 0;
		const when = paradisBotPatrolTime(diff.startedAt, Date.now());
		summary.textContent = lines === undefined
			? localize('paradis.botTidy.diffTooLong', "{0} の整理の差分: 長すぎるので出せません", when)
			: added + removed === 0
				? localize('paradis.botTidy.diffNone', "{0} の整理は記憶を変えませんでした", when)
				: localize('paradis.botTidy.diffSummary', "{0} の整理の差分: {1} 行を足し、{2} 行を消しました", when, added, removed);
		if (lines !== undefined && added + removed > 0) {
			const list = DOM.append(details, $('.paradis-bot-tidy-diff-lines'));
			for (const line of paradisBotFoldDiff(lines)) {
				if (line === undefined) {
					DOM.append(list, $('.paradis-bot-tidy-diff-line.fold')).textContent = '…';
					continue;
				}
				const row = DOM.append(list, $(`.paradis-bot-tidy-diff-line.${line.kind}`));
				// 記憶の文は Bot が書いたものなので、文字として出す
				row.textContent = `${line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}${paradisSanitizeDisplayText(line.text, 2000) ?? ''}`;
			}
		}
		const foot = DOM.append(details, $('.paradis-bot-settings-foot'));
		DOM.append(foot, $('span.paradis-bot-settings-help')).textContent = diff.changedSince
			? localize('paradis.botTidy.undoHelpChanged', "整理の後に記憶が書き足されています。戻すと、その書き足しも整理の前に戻ります（戻す前の記憶も写しに残します）。")
			: localize('paradis.botTidy.undoHelp', "戻す前の記憶も写しに残すので、ファイルのタブの「記憶の写し」からまた戻せます。");
		const undo = store.add(new ParadisButton(foot, { kind: 'secondary', label: localize('paradis.botTidy.undo', "整理の前に戻す...") }));
		undo.enabled = !this.busy;
		store.add(undo.onDidClick(() => void this.undo(diff.takenAt, diff.changedSince === true)));
	}

	private async save(): Promise<void> {
		const draft = this.draft;
		if (draft === undefined) {
			return;
		}
		const schedule = paradisBotTidyCron(draft.every, draft.time, draft.dayOfWeek);
		if (schedule === undefined) {
			this.services.notificationService.warn(localize('paradis.botTidy.badTime', "時刻を入れてください。"));
			return;
		}
		await this.act(() => this.port.set(this.botId, { schedule, enabled: draft.enabled }), error => localize('paradis.botTidy.saveFailed', "記憶の整理の設定を保存できませんでした: {0}", error), () => this.draft = undefined);
	}

	private async undo(takenAt: number, changedSince: boolean): Promise<void> {
		this.busy = true;
		this.rerender();
		try {
			await this.port.undo(this.botId, takenAt, changedSince);
		} finally {
			this.busy = false;
		}
		await this.load();
	}

	private async act(work: () => Result, failure: (error: string) => string, succeeded?: () => void): Promise<void> {
		this.busy = true;
		this.rerender();
		try {
			const result = await work();
			if (result.ok) {
				succeeded?.();
			} else {
				this.services.notificationService.warn(failure(result.error ?? ''));
			}
		} catch (error) {
			this.services.notificationService.warn(failure(String(error)));
		} finally {
			this.busy = false;
		}
		await this.load();
	}
}
