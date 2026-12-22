/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// セッション履歴で会話を複数選び、まとめて再開する部分の画面と操作。
//
// - 行のエージェントのアイコンが、マウスを乗せた行と選んだ行でチェックボックスに変わる（同じ 16px の場所なので行は動かない）。
//   ⌘ クリック（mac 以外は Ctrl）・Shift クリック・Space・Shift+↑↓・⌘A でも選べる
// - 1 つでも選ぶと、一覧の下の帯が選んだ数に、右下のボタンが「N 件を再開」に変わる。1 つも選んでいない間は今までどおり
// - 選択が変わっても一覧と会話は描き直さず、印とボタンだけを書き換える（スクロールと読んでいる場所を動かさない）

import './media/paradisSessionResumeMultiSelect.css';
import * as dom from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { getBaseLayerHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate2.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { paradisButtonClasses } from '../../../browser/paradisButton.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisWorkspaceSwitchService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { paradisResumeAgentInWorkspace } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { IParadisResumeSession, paradisResumeCanBypassPermissions } from '../common/paradisSessionResume.js';
import { ParadisSessionResumeSelection, paradisResumeSelectionKey } from '../common/paradisSessionResumeSelection.js';
import { IParadisResumeBatchResult, PARADIS_RESUME_BATCH_CONFIRM_COUNT, paradisPlaceResumeTabAfter, paradisResumeBatchSingleOtherSpace, paradisRevealResumeBatch, paradisRunResumeBatch } from './paradisSessionResumeBatch.js';
import { IParadisResumeSpaceWithUri, ParadisSessionResumeClient } from './paradisSessionResumeClient.js';
import { ParadisSessionResumeOpenSessions } from './paradisSessionResumeOpenSessions.js';
import { ParadisResumeCodexAccount, paradisAskResumeCodexAccount, paradisResolveResumeCodexHome } from './paradisSessionResumeLaunch.js';

const $ = dom.$;

/** セッション履歴のダイアログから借りるもの。 */
export interface IParadisSessionResumeMultiSelectHost {
	readonly client: ParadisSessionResumeClient;
	/** もう開いている会話。まとめて再開の対象にしない（1 件の再開は今までどおり）。 */
	readonly openSessions: Pick<ParadisSessionResumeOpenSessions, 'isOpen' | 'refresh' | 'onDidChange'>;
	spaces(): readonly IParadisResumeSpaceWithUri[];
	/** 一覧に描いている会話（上から順。閉じたグループの中も含む）。 */
	listed(): readonly IParadisResumeSession[];
	/** そのうち見えている会話（閉じたグループの中を除く）。 */
	visible(): readonly IParadisResumeSession[];
	/** 右の欄に出している会話。 */
	previewed(): IParadisResumeSession | undefined;
	/** 行を選んで右の欄に出し、フォーカスを移す。 */
	preview(session: IParadisResumeSession): void;
	/** 一覧が古ければ取り直しを待つ（1 件の再開の直前と同じ）。 */
	freshen(): Promise<boolean>;
	/** 会話を今の一覧で引き直す。もう無ければ undefined。 */
	current(session: IParadisResumeSession): IParadisResumeSession | undefined;
	/** 1 件の再開が進んでいるか。その間はまとめて再開を始めない（同じ会話を 2 度起動しない）。 */
	busy(): boolean;
	showMessage(message: string, severity: 'info' | 'error'): void;
	close(): void;
}

interface IRun {
	readonly total: number;
	/** いま起動している会話。始める前（確認の間など）は undefined。 */
	current: IParadisResumeSession | undefined;
	index: number;
	stopping: boolean;
}

export class ParadisSessionResumeMultiSelect extends Disposable {

	private readonly selection = new ParadisSessionResumeSelection(session => !this.host.openSessions.isOpen(session));
	/** 再開できなかった会話と、その理由。 */
	private readonly failures = new Map<string, string>();
	private outcome: string | undefined;
	private run: IRun | undefined;
	/** 利用者が最後に押して選んだ行。最初の ⌘ クリックで、この行も一緒に選ぶ（開いた直後に自動で選ばれた行は入れない）。 */
	private clicked: IParadisResumeSession | undefined;

	private readonly rows: { readonly session: IParadisResumeSession; readonly row: HTMLElement; readonly slot: HTMLElement; readonly open: HTMLElement; readonly error: HTMLElement }[] = [];
	private readonly groups: { readonly sessions: readonly IParadisResumeSession[]; readonly count: HTMLElement }[] = [];
	private readonly rowDisposables = this._register(new DisposableStore());
	private strip: HTMLElement | undefined;
	private readonly stripDisposables = this._register(new DisposableStore());
	private bar: HTMLElement | undefined;
	private singleActions: HTMLElement | undefined;
	private readonly barDisposables = this._register(new DisposableStore());

	constructor(
		private readonly host: IParadisSessionResumeMultiSelectHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IDialogService private readonly dialogService: IDialogService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this._register(this.host.openSessions.onDidChange(() => {
			// 起動している間は、選んだ会話を減らさない（順番が来たときに確かめて、結果に数える）
			if (!this.run) {
				this.selection.dropUnpickable();
			}
			this.sync();
		}));
	}

	/** まとめて再開しているところか。その間、1 件の再開は始めない。 */
	get running(): boolean {
		return this.run !== undefined;
	}

	private get active(): boolean {
		return this.selection.size > 0 || this.run !== undefined;
	}

	// ---- 一覧 ----

	/** 一覧を描き直す前に呼ぶ（前の行を手放す）。 */
	resetRows(): void {
		this.rowDisposables.clear();
		this.rows.length = 0;
		this.groups.length = 0;
	}

	/** グループの見出しに、選んだ数の置き場所を足す。 */
	decorateGroup(countElement: HTMLElement, sessions: readonly IParadisResumeSession[]): void {
		const count = $('span.group-count.group-picked');
		countElement.before(count);
		this.groups.push({ sessions, count });
	}

	/** 行のアイコンの場所に、チェックボックスを重ねる。option の中にボタンは置けないので読み上げからは外し、行の aria-checked で伝える。 */
	decorateRow(row: HTMLElement, badge: HTMLElement, meta: HTMLElement, session: IParadisResumeSession): void {
		const slot = $('span.row-pick');
		badge.replaceWith(slot);
		slot.append(badge);
		const box = dom.append(slot, $(`span.row-pick-box${ThemeIcon.asCSSSelector(Codicon.check)}`));
		box.setAttribute('aria-hidden', 'true');
		dom.append(slot, $(`span.row-pick-spinner.codicon-modifier-spin${ThemeIcon.asCSSSelector(Codicon.loading)}`)).setAttribute('aria-hidden', 'true');
		this.rowDisposables.add(dom.addDisposableListener(slot, dom.EventType.CLICK, event => {
			if (this.host.openSessions.isOpen(session)) {
				// 選べない会話では、行のほかの場所と同じく右の欄に出すだけ
				return;
			}
			// 行の選択（右の会話の切り替え）は起こさない
			dom.EventHelper.stop(event, true);
			if (event.shiftKey) {
				this.change(() => this.selection.addRange(this.host.visible(), session));
			} else {
				this.change(() => this.selection.toggle(session));
			}
		}));
		const error = $('span.batch-error');
		const open = $('span.batch-open');
		meta.prepend(error, open);
		this.rows.push({ session, row, slot, open, error });
	}

	/** 取り直した一覧に合わせる。`keepMissing` は {@link ParadisSessionResumeSelection.update} のもの。 */
	update(sessions: readonly IParadisResumeSession[], keepMissing: (session: IParadisResumeSession) => boolean): void {
		this.selection.update(sessions, keepMissing);
	}

	/** 行のクリック。複数選択の操作（⌘・Shift）なら true。どちらでも、行は右の欄に出す。 */
	onRowClick(event: MouseEvent, session: IParadisResumeSession): boolean {
		const toggles = isMacintosh ? event.metaKey : event.ctrlKey;
		if (!toggles && !event.shiftKey) {
			this.clicked = session;
			this.selection.setAnchor(session);
			return false;
		}
		this.change(() => {
			if (event.shiftKey) {
				this.selection.addRange(this.host.visible(), session);
				return;
			}
			const first = this.clicked;
			if (this.selection.size === 0 && first && paradisResumeSelectionKey(first) !== paradisResumeSelectionKey(session)) {
				this.selection.set(first, true);
			}
			this.selection.toggle(session);
		});
		return true;
	}

	/** 行のキー操作。複数選択の操作として使ったら true（呼び出し側は何もしない）。 */
	onRowKeyDown(event: StandardKeyboardEvent, session: IParadisResumeSession): boolean {
		const previewed = this.host.previewed()?.catalogId === session.catalogId;
		if (event.keyCode === KeyCode.Space && previewed) {
			this.change(() => this.selection.toggle(session));
		} else if (event.shiftKey && (event.keyCode === KeyCode.UpArrow || event.keyCode === KeyCode.DownArrow)) {
			const visible = this.host.visible();
			const next = visible.at(Math.max(0, visible.findIndex(candidate => candidate.catalogId === session.catalogId) + (event.keyCode === KeyCode.UpArrow ? -1 : 1)));
			if (next) {
				this.host.preview(next);
			}
			this.change(() => {
				this.selection.set(session, true);
				if (next) {
					this.selection.set(next, true);
				}
			});
		} else if (event.keyCode === KeyCode.KeyA && (isMacintosh ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey) {
			this.change(() => {
				for (const candidate of this.host.visible()) {
					this.selection.set(candidate, true);
				}
			});
		} else if (event.keyCode === KeyCode.Enter && this.active) {
			void this.resume(true, false);
		} else {
			return false;
		}
		event.preventDefault();
		event.stopPropagation();
		return true;
	}

	/** Escape。起動しているなら止め、選んでいるなら選択を外す。どちらでもなければ false（ダイアログを閉じる）。 */
	onEscape(): boolean {
		if (this.run) {
			if (this.run.stopping) {
				return false;
			}
			this.stop();
			return true;
		}
		if (this.selection.size === 0) {
			return false;
		}
		this.change(() => this.selection.clear());
		return true;
	}

	/** 利用者の操作で選択を変える。起動している間は変えない。 */
	private change(edit: () => void): void {
		if (this.run) {
			return;
		}
		const before = this.selection.size;
		edit();
		this.outcome = undefined;
		this.failures.clear();
		this.sync();
		if (this.selection.size !== before) {
			status(localize('paradis.sessionResume.pickedStatus', "{0} 件を選択", this.selection.size));
		}
	}

	// ---- 表示 ----

	/** 一覧の下の帯（何も選んでいない間はキー操作の案内）。 */
	attachStrip(strip: HTMLElement): void {
		this.strip = strip;
		this.sync();
	}

	/** 右の欄を描き直すたびに呼ぶ。`single` は 1 件の再開のボタンの並びで、選んでいる間は隠してこちらを出す。 */
	attachActions(detail: HTMLElement, single: HTMLElement | undefined): void {
		this.singleActions = single;
		this.bar = dom.append(detail, $('.paradis-session-resume-actions.batch'));
		this.syncBar();
	}

	/** 選択と進み具合を、行・グループ・帯・ボタンに写す。 */
	sync(): void {
		for (const { session, row, open, error } of this.rows) {
			const isOpen = this.host.openSessions.isOpen(session);
			row.classList.toggle('already-open', isOpen);
			open.textContent = isOpen ? localize('paradis.sessionResume.alreadyOpen', "開いています") : '';
			const picked = this.selection.has(session);
			const key = paradisResumeSelectionKey(session);
			const reason = this.failures.get(key);
			row.classList.toggle('picked', picked);
			row.classList.toggle('launching', this.run?.current !== undefined && paradisResumeSelectionKey(this.run.current) === key);
			row.classList.toggle('batch-failed', reason !== undefined);
			row.setAttribute('aria-checked', String(picked));
			error.textContent = reason ?? '';
			error.title = reason ?? '';
		}
		for (const { sessions, count } of this.groups) {
			const picked = sessions.filter(session => this.selection.has(session)).length;
			count.textContent = picked > 0 ? localize('paradis.sessionResume.pickedInGroup', "{0} 件を選択", picked) : '';
		}
		this.syncStrip();
		this.syncBar();
	}

	private syncStrip(): void {
		const strip = this.strip;
		if (!strip) {
			return;
		}
		this.stripDisposables.clear();
		dom.clearNode(strip);
		strip.classList.toggle('picking', this.active);
		if (!this.active) {
			strip.textContent = localize('paradis.sessionResume.keyHintMulti', "↑↓ で選び、Enter で再開。Space で複数を選択");
			return;
		}
		dom.append(strip, $('span.picked-count')).textContent = localize('paradis.sessionResume.pickedCount', "{0} 件を選択", this.selection.size);
		const picked = this.picked();
		const listed = new Set(this.host.listed().map(paradisResumeSelectionKey));
		const hidden = picked.filter(session => !listed.has(paradisResumeSelectionKey(session))).length;
		const breakdown = dom.append(strip, $('span.picked-breakdown'));
		breakdown.textContent = hidden > 0 ? localize('paradis.sessionResume.pickedHidden', "うち {0} 件は絞り込みで隠れています", hidden) : this.breakdown(picked);
		this.stripDisposables.add(getBaseLayerHoverDelegate().setupManagedHover(getDefaultHoverDelegate('mouse'), breakdown, this.breakdown(picked)));
		if (this.run) {
			this.button(strip, this.stripDisposables, 'secondary', localize('paradis.sessionResume.stopRest', "残りをやめる"), () => this.stop(), true).classList.add('narrow-only');
			return;
		}
		const clear = dom.append(strip, $('button.picked-clear.paradis-focus-ring-inset')) as HTMLButtonElement;
		clear.type = 'button';
		clear.textContent = localize('paradis.sessionResume.clearPicked', "選択を解除");
		this.stripDisposables.add(dom.addDisposableListener(clear, dom.EventType.CLICK, () => this.change(() => this.selection.clear())));
		// 1 カラムの幅では右の欄が隠れているので、ここにも出す（CSS）
		this.button(strip, this.stripDisposables, 'primary', localize('paradis.sessionResume.resumeMany', "{0} 件を再開", this.selection.size), () => this.resume(true, false), true).classList.add('narrow-only');
	}

	private syncBar(): void {
		const bar = this.bar;
		if (!bar) {
			return;
		}
		this.barDisposables.clear();
		dom.clearNode(bar);
		bar.hidden = !this.active;
		if (this.singleActions) {
			this.singleActions.hidden = this.active;
		}
		if (!this.active) {
			return;
		}
		if (this.run) {
			const progress = dom.append(bar, $('span.batch-progress'));
			progress.setAttribute('role', 'status');
			progress.textContent = this.run.stopping
				? localize('paradis.sessionResume.stopping', "いま起動している 1 件が済んだら止めます…")
				: this.run.current === undefined
					? localize('paradis.sessionResume.preparing', "会話を確かめています…")
					: localize('paradis.sessionResume.launchingProgress', "{0} / {1} 件目を起動しています…", this.run.index + 1, this.run.total);
			this.button(bar, this.barDisposables, 'secondary', localize('paradis.sessionResume.stopRest', "残りをやめる"), () => this.stop()).disabled = this.run.stopping;
			return;
		}
		if (this.outcome) {
			const outcome = dom.append(bar, $('.batch-outcome'));
			outcome.setAttribute('role', 'alert');
			outcome.textContent = this.outcome;
		}
		const picked = this.picked();
		const count = picked.length;
		const bypassable = picked.filter(session => paradisResumeCanBypassPermissions(session.agent)).length;
		const moves = paradisResumeBatchSingleOtherSpace(picked, this.workspaceSwitchService.activeStateKey) !== undefined;
		if (bypassable > 0) {
			const group = dom.append(bar, $('.paradis-session-resume-dangerous'));
			const dangerous = this.button(group, this.barDisposables, 'danger', moves
				? localize('paradis.sessionResume.resumeDangerously', "権限確認なしで再開")
				: localize('paradis.sessionResume.resumeManyDangerously', "権限確認なしで {0} 件を再開", count), () => this.resume(true, true));
			const description = this.dangerousDescription(count, bypassable);
			dangerous.setAttribute('aria-description', description);
			this.barDisposables.add(getBaseLayerHoverDelegate().setupManagedHover(getDefaultHoverDelegate('mouse'), dangerous, description));
		}
		if (moves) {
			this.button(bar, this.barDisposables, 'secondary', localize('paradis.sessionResume.resumeWithoutMoving', "移動せずに再開"), () => this.resume(false, false));
		}
		this.button(bar, this.barDisposables, 'primary', moves
			? localize('paradis.sessionResume.moveAndResumeMany', "移動して {0} 件を再開", count)
			: localize('paradis.sessionResume.resumeMany', "{0} 件を再開", count), () => this.resume(true, false));
	}

	private button(parent: HTMLElement, store: DisposableStore, kind: 'primary' | 'secondary' | 'danger', label: string, run: () => void, small = false): HTMLButtonElement {
		const button = dom.append(parent, $(`button.${kind}`)) as HTMLButtonElement;
		button.type = 'button';
		button.classList.add(...paradisButtonClasses(kind, small));
		button.textContent = label;
		store.add(dom.addDisposableListener(button, dom.EventType.CLICK, run));
		return button;
	}

	private dangerousDescription(count: number, bypassable: number): string {
		return bypassable === count
			? localize('paradis.sessionResume.resumeManyDangerouslyDetail', "承認とサンドボックスを省略して再開します。")
			: localize('paradis.sessionResume.resumeManyDangerouslyPartly', "承認とサンドボックスを省略して再開します。{0} 件は確認の省略に対応していないので、確認ありで再開します。", count - bypassable);
	}

	private picked(): readonly IParadisResumeSession[] {
		return this.selection.list(this.host.listed());
	}

	/** スペースごとの件数（「app 2、docs 1」）。 */
	private breakdown(sessions: readonly IParadisResumeSession[]): string {
		const counts = new Map<string, { name: string; count: number }>();
		for (const session of sessions) {
			const entry = counts.get(session.spaceStateKey) ?? { name: session.spaceName, count: 0 };
			entry.count++;
			counts.set(session.spaceStateKey, entry);
		}
		return [...counts.values()].map(({ name, count }) => `${name} ${count}`).join(localize('paradis.sessionResume.breakdownSeparator', "、"));
	}

	// ---- 再開 ----

	private stop(): void {
		if (this.run && !this.run.stopping) {
			this.run.stopping = true;
			this.sync();
		}
	}

	/** 選んだ会話をまとめて再開する。`move` なら、全部が 1 つの別スペースの会話のとき、最後にそこへ移る。 */
	private async resume(move: boolean, dangerouslyBypassPermissions: boolean): Promise<void> {
		const sessions = this.picked();
		if (this.run || this.host.busy() || sessions.length === 0) {
			return;
		}
		const run: IRun = this.run = { total: sessions.length, current: undefined, index: 0, stopping: false };
		this.outcome = undefined;
		this.failures.clear();
		this.sync();
		const origin = this.workspaceSwitchService.activeStateKey;
		let result: IParadisResumeBatchResult | undefined;
		try {
			if (!await this.confirm(sessions, dangerouslyBypassPermissions)) {
				return;
			}
			await this.host.freshen();
			this.host.openSessions.refresh();
			const others = sessions.map(session => this.host.current(session)).filter(session => session?.agent === 'codex' && session.otherCodexAccount === true) as IParadisResumeSession[];
			let account: ParadisResumeCodexAccount = 'previous';
			if (others.length > 0 && !this.isStopped(run)) {
				const answer = await paradisAskResumeCodexAccount(this.dialogService, others);
				if (answer === undefined) {
					return;
				}
				account = answer;
			}
			let previousInstanceId: number | undefined;
			result = await paradisRunResumeBatch(sessions, dangerouslyBypassPermissions, {
				current: session => this.host.current(session),
				isOpen: session => {
					this.host.openSessions.refresh();
					return this.host.openSessions.isOpen(session);
				},
				spaces: () => this.host.spaces(),
				codexHome: session => paradisResolveResumeCodexHome(this.host.client, session, account),
				launch: async request => {
					const { instanceId } = await this.instantiationService.invokeFunction(paradisResumeAgentInWorkspace, request);
					// ほかのスペースのターミナルは今のタブの列に残らないので、並べるのは今のスペースの分だけ
					if (request.stateKey === this.workspaceSwitchService.activeStateKey) {
						if (previousInstanceId !== undefined) {
							paradisPlaceResumeTabAfter(this.editorGroupsService.groups, previousInstanceId, instanceId);
						}
						previousInstanceId = instanceId;
					}
					return instanceId;
				},
				onStart: (session, index) => {
					run.current = session;
					run.index = index;
					this.syncIfOpen();
				},
				onDone: (session, error) => {
					if (error === undefined) {
						this.selection.remove(session);
						return;
					}
					reportParadisDiagnosticError('owned', 'session-resume', 'resume-launch-failed', error, { safe_agent: session.agent });
				},
				stopped: () => this.isStopped(run),
			});
		} catch (error) {
			this.notificationService.error(error);
		} finally {
			this.run = undefined;
			this.selection.dropUnpickable();
			for (const { session, message } of result?.failed ?? []) {
				this.failures.set(paradisResumeSelectionKey(session), message);
			}
			this.syncIfOpen();
		}
		if (result) {
			await this.finish(result, sessions, origin, move);
		}
	}

	private isStopped(run: IRun): boolean {
		// 画面を閉じたら、止めたのと同じ（続きを知らせる場所も、止める場所も無くなるため）
		return run.stopping || this._store.isDisposed;
	}

	private syncIfOpen(): void {
		if (!this._store.isDisposed) {
			this.sync();
		}
	}

	/** 確認なしの権限で再開するときと、数が多いときに、件数を見せて確かめる。 */
	private async confirm(sessions: readonly IParadisResumeSession[], dangerouslyBypassPermissions: boolean): Promise<boolean> {
		const count = sessions.length;
		if (!dangerouslyBypassPermissions && count < PARADIS_RESUME_BATCH_CONFIRM_COUNT) {
			return true;
		}
		const bypassable = sessions.filter(session => paradisResumeCanBypassPermissions(session.agent)).length;
		const { confirmed } = await this.paradisDialogService.confirm({
			destructive: dangerouslyBypassPermissions,
			message: dangerouslyBypassPermissions
				? localize('paradis.sessionResume.confirmDangerousMany', "権限の確認なしで {0} 件を再開しますか？", count)
				: localize('paradis.sessionResume.confirmMany', "{0} 件の会話を再開しますか？", count),
			detail: [
				dangerouslyBypassPermissions
					? this.dangerousDescription(count, bypassable)
					: localize('paradis.sessionResume.confirmManyDetail', "会話ごとにエージェントを 1 つ起動するので、Mac が重くなることがあります。1 件ずつ順に起動し、途中で止められます。"),
				this.breakdown(sessions),
			].join('\n'),
			primaryButton: localize('paradis.sessionResume.resumeMany', "{0} 件を再開", count),
		});
		return confirmed;
	}

	private async finish(result: IParadisResumeBatchResult, sessions: readonly IParadisResumeSession[], origin: string | undefined, move: boolean): Promise<void> {
		const closed = this._store.isDisposed;
		if (closed) {
			// 利用者は画面を閉じて別のことを始めている。結果だけを知らせ、フォーカスを奪わない
			const message = this.outcomeMessage(result, sessions.length);
			if (result.failed.length > 0) {
				this.notificationService.error(message);
			} else {
				this.notificationService.info(message);
			}
			return;
		}
		if (result.failed.length > 0 || result.skipped.length > 0 || result.launched.length === 0) {
			const message = this.outcomeMessage(result, sessions.length);
			if (this.selection.size > 0) {
				this.outcome = message;
				this.sync();
			} else {
				this.host.showMessage(message, result.failed.length > 0 ? 'error' : 'info');
			}
			return;
		}
		this.host.close();
		const other = move ? paradisResumeBatchSingleOtherSpace(sessions, origin) : undefined;
		const destination = other ?? origin;
		const elsewhere = result.launched.map(({ session }) => session).filter(session => session.spaceStateKey !== destination);
		const notes = [
			...(elsewhere.length > 0 ? [localize('paradis.sessionResume.resumedElsewhere', "ほかのスペースで {0} 件を再開しました（{1}）。", elsewhere.length, this.breakdown(elsewhere))] : []),
			...this.alreadyOpenMessage(result),
		];
		if (notes.length > 0) {
			this.notificationService.info(notes.join(' '));
		}
		try {
			await paradisRevealResumeBatch({ workspaceSwitchService: this.workspaceSwitchService, terminalService: this.terminalService }, result.launched, destination, other !== undefined);
		} catch (error) {
			this.notificationService.error(error);
		}
	}

	private alreadyOpenMessage({ alreadyOpen }: IParadisResumeBatchResult): string[] {
		return alreadyOpen.length === 0 ? [] : [localize('paradis.sessionResume.batchAlreadyOpen', "もう開いていたので起動しなかった {0} 件: {1}", alreadyOpen.length, alreadyOpen.map(session => session.title).join(localize('paradis.sessionResume.breakdownSeparator', "、")))];
	}

	private outcomeMessage(result: IParadisResumeBatchResult, total: number): string {
		const parts = [localize('paradis.sessionResume.batchOutcome', "{0} 件中 {1} 件を再開しました。", total, result.launched.length)];
		if (result.failed.length === 1) {
			parts.push(localize('paradis.sessionResume.batchFailedOne', "「{0}」は再開できませんでした（{1}）。", result.failed[0].session.title, result.failed[0].message));
		} else if (result.failed.length > 1) {
			parts.push(localize('paradis.sessionResume.batchFailedMany', "再開できなかった {0} 件: {1}", result.failed.length, result.failed.map(({ session }) => session.title).join(localize('paradis.sessionResume.breakdownSeparator', "、"))));
		}
		parts.push(...this.alreadyOpenMessage(result));
		if (result.skipped.length > 0) {
			parts.push(localize('paradis.sessionResume.batchSkipped', "残りの {0} 件は止めました。", result.skipped.length));
		}
		return parts.join(' ');
	}
}
