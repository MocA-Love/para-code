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
// - 閉じるのは確認ダイアログを出さない dispose（誰も PC の前にいないと止まるので safeDisposeTerminal は使わない）
// - 見張りはウィンドウの中だけに持ち、保存しない（再読み込みの後は閉じない。残るだけで、消えすぎはしない）

import { IntervalTimer } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, IDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisLatestProgramStatus } from '../../agentBrowser/browser/paradisLatestProgramStatus.js';
import { paradisIsRemoteTerminalViewing } from '../../agentHibernation/browser/paradisAgentHibernationRemoteViews.js';
import { paradisIsUserTypedInput, paradisNextPendingDraft } from '../../agentHibernation/common/paradisAgentHibernation.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisAgentStatusStore } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import {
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
	lastReason?: ParadisCloseWhenDoneWaitReason;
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
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	watch(paneToken: string, label: string): void {
		if (this.watched.has(paneToken)) {
			return;
		}
		this.watched.set(paneToken, { label, state: PARADIS_CLOSE_WHEN_DONE_INITIAL, draft: false });
		this.logService.info(`[ParadisCloseWhenDone] watching "${label}"`);
		if (!this.ticking) {
			this.ticking = true;
			this.timer.cancelAndSet(() => this.tick(), PARADIS_CLOSE_WHEN_DONE_TICK_MS);
		}
	}

	isWatched(paneToken: string): boolean {
		return this.watched.has(paneToken);
	}

	private findInstance(paneToken: string): ITerminalInstance | undefined {
		const instanceId = this.paneTokenService.getInstanceForToken(paneToken);
		if (instanceId === undefined) {
			return undefined;
		}
		return paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService).find(instance => instance.instanceId === instanceId && !instance.isDisposed);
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

	private tick(): void {
		const now = Date.now();
		const visible = this.visibleInstanceIds();
		for (const [paneToken, pane] of [...this.watched]) {
			const instance = this.findInstance(paneToken);
			if (instance === undefined) {
				pane.lostSince ??= now;
				if (now - pane.lostSince >= PARADIS_CLOSE_WHEN_DONE_LOST_MS) {
					this.forget(paneToken);
				}
				continue;
			}
			pane.lostSince = undefined;
			this.listenInput(paneToken, pane, instance);
			const step = paradisCloseWhenDoneStep(pane.state, {
				status: this.statusStore.getInstanceStatus(instance.instanceId),
				acknowledged: this.statusStore.wasReviewAcknowledged?.(instance.instanceId) === true,
				programState: paradisLatestProgramStatus(instance.instanceId)?.state,
				visible: instance.isVisible || visible.has(instance.instanceId),
				focused: instance.hasFocus,
				remoteViewing: paradisIsRemoteTerminalViewing(instance.instanceId),
				draft: pane.draft,
				lastInputAt: pane.lastInputAt,
			}, now);
			pane.state = step.state;
			if (step.verdict.kind === 'close') {
				this.logService.info(`[ParadisCloseWhenDone] closing "${pane.label}" (the agent finished and nothing happened since)`);
				this.forget(paneToken);
				instance.dispose(TerminalExitReason.User);
			} else if (step.verdict.reason !== pane.lastReason) {
				pane.lastReason = step.verdict.reason;
				this.logService.trace(`[ParadisCloseWhenDone] keeping "${pane.label}": ${step.verdict.reason}`);
			}
		}
	}
}

registerSingleton(IParadisCloseWhenDoneService, ParadisCloseWhenDoneService, InstantiationType.Delayed);
