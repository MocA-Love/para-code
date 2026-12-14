/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「終わったらタブを閉じる」の見張り（このウィンドウのタブ）。定期実行の見張り（runner）と、エージェントの道具の
// launch_agent（agentIde のチャネル）が、起動したタブのペイントークンを登録する。判断は
// `common/paradisCloseWhenDone.ts` の純関数で、ここは事実を集めて、閉じてよいと出たタブを閉じるだけ。
//
// - 見張りはペイントークンで持つ（タブを別のグループへ移すと、同じ PTY が新しいインスタンスに付け替わるため）
// - 閉じる直前に、エージェントの配下に裏の作業（Bash ツール・裏のコマンド・背景タスク）が残っていないかを shared process に
//   確かめる（休止と同じ確かめ方）。残っている・確かめられないときは閉じない。hook の帳簿は背景の Bash を 15 分までしか
//   作業中と数えず、端末の状態（OSC 7501）も裏の作業の行を読まないので、それだけで閉じると長いビルドを殺す
// - 閉じるのは確認ダイアログを出さない dispose（誰も PC の前にいないと止まるので safeDisposeTerminal は使わない）。
//   別のスペースへ退避中のタブは、退避の台帳から外してから閉じる（戻ったときに空のシェルで開き直さないように）
// - 見張りはウィンドウの中だけに持ち、保存しない（再読み込みの後は閉じない。残るだけで、消えすぎはしない）

import { IntervalTimer } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, IDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisLatestProgramStatus } from '../../agentBrowser/browser/paradisLatestProgramStatus.js';
import { PARADIS_AGENT_BROWSER_CHANNEL } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { paradisIsRemoteTerminalViewing } from '../../agentHibernation/browser/paradisAgentHibernationRemoteViews.js';
import { IParadisPaneBackgroundWork, paradisIsUserTypedInput, paradisNextPendingDraft, paradisParsePaneBackgroundWork } from '../../agentHibernation/common/paradisAgentHibernation.js';
import { paradisCloseParkedTerminalEditorInstance, paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisAgentStatusStore } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import {
	IParadisCloseWhenDoneFacts,
	IParadisCloseWhenDoneState,
	PARADIS_CLOSE_WHEN_DONE_INITIAL,
	PARADIS_CLOSE_WHEN_DONE_LOST_MS,
	PARADIS_CLOSE_WHEN_DONE_TICK_MS,
	ParadisCloseWhenDoneWaitReason,
	paradisCloseWhenDoneStep,
} from '../common/paradisCloseWhenDone.js';

export const IParadisCloseWhenDoneService = createDecorator<IParadisCloseWhenDoneService>('paradisCloseWhenDoneService');

export interface IParadisCloseWhenDoneService {
	readonly _serviceBrand: undefined;
	/** そのペインのタブを、終わったら閉じる。`label` はログに出す呼び名（定期実行の名前など）。 */
	watch(paneToken: string, label: string): void;
	/** そのペインが「終わったら閉じる」で見張られているか（launch_agent の子へ引き継ぐかに使う）。 */
	isWatched(paneToken: string): boolean;
}

interface IWatchedPane {
	readonly label: string;
	state: IParadisCloseWhenDoneState;
	/** 入力を聞いているインスタンス（付け替わったら聞き直す）。 */
	instanceId?: number;
	draft: boolean;
	lastInputAt?: number;
	/** タブが見つからなくなった時刻。 */
	lostSince?: number;
	/** 最後にログへ出した、閉じない理由（同じ理由を何度も出さない）。 */
	lastLoggedReason?: string;
	/** 閉じる前の確かめ（shared process への問い合わせ）をしている最中。 */
	checking: boolean;
}

export class ParadisCloseWhenDoneService extends Disposable implements IParadisCloseWhenDoneService {

	declare readonly _serviceBrand: undefined;

	private readonly watched = new Map<string, IWatchedPane>();
	private readonly inputListeners = this._register(new DisposableMap<string, IDisposable>());
	private readonly timer = this._register(new IntervalTimer());
	private ticking = false;

	constructor(
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IParadisAgentStatusStore private readonly statusStore: IParadisAgentStatusStore,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@IEditorService private readonly editorService: IEditorService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	watch(paneToken: string, label: string): void {
		if (this.watched.has(paneToken)) {
			return;
		}
		this.watched.set(paneToken, { label, state: PARADIS_CLOSE_WHEN_DONE_INITIAL, draft: false, checking: false });
		this.logService.info(`[ParadisCloseWhenDone] watching "${label}"`);
		if (!this.ticking) {
			this.ticking = true;
			this.timer.cancelAndSet(() => void this.tick(), PARADIS_CLOSE_WHEN_DONE_TICK_MS);
		}
	}

	isWatched(paneToken: string): boolean {
		return this.watched.has(paneToken);
	}

	private visibleInstanceIds(): Set<number> {
		const ids = new Set<number>();
		for (const editor of this.editorService.visibleEditors) {
			if (editor instanceof TerminalEditorInput && editor.terminalInstance !== undefined) {
				ids.add(editor.terminalInstance.instanceId);
			}
		}
		return ids;
	}

	private listenInput(paneToken: string, pane: IWatchedPane, instance: ITerminalInstance): void {
		if (pane.instanceId === instance.instanceId) {
			return;
		}
		if (pane.instanceId !== undefined) {
			// 同じ PTY が別のタブへ付け替わった。打ちかけは前のタブの入力から推し量ったものなので数え直す
			this.logService.trace(`[ParadisCloseWhenDone] "${pane.label}" moved to another tab`);
			pane.draft = false;
		}
		pane.instanceId = instance.instanceId;
		this.inputListeners.set(paneToken, instance.onDidInputData(data => {
			if (paradisIsUserTypedInput(data)) {
				pane.lastInputAt = Date.now();
			}
			pane.draft = paradisNextPendingDraft(pane.draft, data);
		}));
	}

	private forget(paneToken: string): void {
		this.watched.delete(paneToken);
		this.inputListeners.deleteAndDispose(paneToken);
		if (this.watched.size === 0 && this.ticking) {
			this.ticking = false;
			this.timer.cancel();
		}
	}

	/**
	 * 閉じない理由を、変わったときだけ info でログに出す（利用者のログだけで、なぜ閉じないのかが分かるように）。
	 * `quiet`（終わって待ち時間を数えている途中）は出さず、前の理由も上書きしない。裏の作業を確かめるたびに待ち時間を
	 * 数え直すので、出すと `quiet` と `background` が 1 分おきに交互に出続ける。
	 */
	private keep(pane: IWatchedPane, reason: ParadisCloseWhenDoneWaitReason | 'background' | 'backgroundUnknown', detail?: string): void {
		if (reason === 'quiet') {
			return;
		}
		const logged = detail !== undefined ? `${reason} (${detail})` : reason;
		if (logged !== pane.lastLoggedReason) {
			pane.lastLoggedReason = logged;
			this.logService.info(`[ParadisCloseWhenDone] keeping "${pane.label}" open: ${logged}`);
		}
	}

	/** 1 回分の判断（テストからは時刻を渡して回す）。 */
	tick(now = Date.now()): Promise<void> {
		const checks: Promise<void>[] = [];
		const visible = this.visibleInstanceIds();
		const instances = new Map(paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService).filter(instance => !instance.isDisposed).map(instance => [instance.instanceId, instance]));
		for (const [paneToken, pane] of [...this.watched]) {
			if (pane.checking) {
				continue;
			}
			const instanceId = this.paneTokenService.getInstanceForToken(paneToken);
			const instance = instanceId !== undefined ? instances.get(instanceId) : undefined;
			if (instance === undefined) {
				pane.lostSince ??= now;
				if (now - pane.lostSince >= PARADIS_CLOSE_WHEN_DONE_LOST_MS) {
					this.logService.info(`[ParadisCloseWhenDone] stopped watching "${pane.label}" (its tab is gone)`);
					this.forget(paneToken);
				}
				continue;
			}
			pane.lostSince = undefined;
			this.listenInput(paneToken, pane, instance);
			const step = paradisCloseWhenDoneStep(pane.state, this.facts(pane, instance, visible), now);
			pane.state = step.state;
			if (step.verdict.kind === 'close') {
				checks.push(this.closeIfNoBackgroundWork(paneToken, pane, instance, now));
			} else {
				this.keep(pane, step.verdict.reason);
			}
		}
		return Promise.all(checks).then(() => undefined);
	}

	private facts(pane: IWatchedPane, instance: ITerminalInstance, visible: ReadonlySet<number>): IParadisCloseWhenDoneFacts {
		return {
			status: this.statusStore.getInstanceStatus(instance.instanceId),
			acknowledged: this.statusStore.wasReviewAcknowledged?.(instance.instanceId) === true,
			stoppedForUser: this.statusStore.wasStoppedForUser?.(instance.instanceId) === true,
			failed: this.statusStore.isInstanceFailed?.(instance.instanceId) === true,
			programState: paradisLatestProgramStatus(instance.instanceId)?.state,
			visible: instance.isVisible || visible.has(instance.instanceId),
			focused: instance.hasFocus,
			remoteViewing: paradisIsRemoteTerminalViewing(instance.instanceId),
			draft: pane.draft,
			lastInputAt: pane.lastInputAt,
		};
	}

	private async closeIfNoBackgroundWork(paneToken: string, pane: IWatchedPane, instance: ITerminalInstance, now: number): Promise<void> {
		pane.checking = true;
		let work: IParadisPaneBackgroundWork;
		try {
			work = paradisParsePaneBackgroundWork(await this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call('paneBackgroundWork', [paneToken]));
		} catch (error) {
			this.logService.warn('[ParadisCloseWhenDone] could not check the background work of a pane', error);
			work = { work: 'unknown', reason: 'ipc-failed' };
		} finally {
			pane.checking = false;
		}
		if (this.watched.get(paneToken) !== pane || instance.isDisposed) {
			return;
		}
		// 問い合わせを待つ間に次のターンが始まった・入力があった・前に出されたなら閉じない（その回の判断をやり直す）
		const again = paradisCloseWhenDoneStep(pane.state, this.facts(pane, instance, this.visibleInstanceIds()), now);
		pane.state = again.state;
		if (again.verdict.kind !== 'close') {
			this.keep(pane, again.verdict.reason);
			return;
		}
		if (work.work !== 'none') {
			// 裏の作業が残っている（または確かめられない）。待ち時間を数え直して、次の回にまた確かめる
			pane.state = { ...pane.state, quietSince: now };
			this.keep(pane, work.work === 'busy' ? 'background' : 'backgroundUnknown', work.reason);
			return;
		}
		this.logService.info(`[ParadisCloseWhenDone] closing "${pane.label}" (the agent finished and nothing happened since)`);
		this.forget(paneToken);
		if (!paradisCloseParkedTerminalEditorInstance(instance)) {
			instance.dispose(TerminalExitReason.User);
		}
	}
}

registerSingleton(IParadisCloseWhenDoneService, ParadisCloseWhenDoneService, InstantiationType.Delayed);
