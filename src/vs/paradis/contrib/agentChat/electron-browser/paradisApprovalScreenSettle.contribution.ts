/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Codex のペインが許可待ちのまま、許可の確認が画面から消えて作業を続けている（ターミナルのキーで答えた）のを
// 見つけ、shared process へ伝える（判断は ParadisApprovalScreenSettle）。状態の取り直し（約 2 秒ごと）のたびに見る。
// 伝える先は 2 つ: 中継の承認（画面で見た承認に答えた印を付ける）と、ペインの状態（許可待ちを作業中へ戻す）。

import { disposableWindowInterval } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableMap, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisCodexApprovalReviewPane } from '../../agentBrowser/common/paradisCodexApprovalReview.js';
import { IParadisAgentStatusSnapshot, PARADIS_AGENT_BROWSER_CHANNEL } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusSnapshotService } from '../../agentBrowser/electron-browser/paradisAgentStatusSnapshotService.js';
import { PARADIS_MOBILE_RELAY_CHANNEL } from '../../mobileRelay/common/paradisMobileRelay.js';
import { IParadisAgentChatSource } from '../common/paradisAgentChat.js';
import { ParadisAgentChatSession } from '../browser/paradisAgentChatSession.js';
import { PARADIS_CODEX_REVIEW_WATCH_INTERVAL_MS, ParadisCodexReviewWatch } from '../browser/paradisCodexReviewWatch.js';
import { ParadisSandboxAskSettle } from '../browser/paradisSandboxAskSettle.js';
import { IParadisApprovalSettlePane, IParadisApprovalSettleTargets, ParadisApprovalScreenSettle, paradisNotifyApprovalSettlement } from '../browser/paradisApprovalScreenSettle.js';
import { paradisVisibleTerminalText } from '../browser/paradisAgentTuiInput.js';

class ParadisApprovalScreenSettleContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'paradis.approvalScreenSettle';

	private readonly settle = new ParadisApprovalScreenSettle();
	private readonly sandboxAsks = new ParadisSandboxAskSettle();
	private readonly source: IParadisAgentChatSource;
	/** 許可待ちのペインの会話の写し（表に出ている承認を読むため。許可待ちでなくなったら捨てる）。 */
	private readonly sessions = this._register(new DisposableMap<string, ParadisAgentChatSession>());
	private checking = false;
	/** Codex の承認を知らせるのを待っているペインの画面を見る（スナップショットは約 2 秒ごとなので、待つ間は自分の時計で見る）。 */
	private readonly reviewWatch = new ParadisCodexReviewWatch();
	private readonly reviewTimer = this._register(new MutableDisposable());
	private reviews: readonly IParadisCodexApprovalReviewPane[] = [];

	constructor(
		@IParadisAgentStatusSnapshotService private readonly snapshotService: IParadisAgentStatusSnapshotService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.source = ProxyChannel.toService<IParadisAgentChatSource>(sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL));
		this._register(snapshotService.subscribe(outcome => {
			if (outcome.snapshot !== undefined) {
				this.reviews = outcome.snapshot.codexApprovalReviews ?? [];
				if (this.reviews.length === 0) {
					this.reviewTimer.clear();
					this.reviewWatch.update([]);
				} else if (this.reviewTimer.value === undefined) {
					this.checkCodexReviews();
					this.reviewTimer.value = disposableWindowInterval(mainWindow, () => this.checkCodexReviews(), PARADIS_CODEX_REVIEW_WATCH_INTERVAL_MS);
				}
			}
			if (outcome.snapshot !== undefined && !this.checking) {
				this.checking = true;
				this.check(outcome.snapshot)
					.catch(error => this.logService.warn('[paradisApprovalScreenSettle] check failed', error))
					.finally(() => this.checking = false);
			}
		}));
	}

	/** 待っているペインの画面を 1 度見て、確認が出た・審査が終わったと決まったものを shared process へ返す。 */
	private checkCodexReviews(): void {
		const instances = paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService);
		const panes = this.reviews.flatMap(review => {
			const instanceId = this.paneTokenService.getInstanceForToken(review.token);
			const instance = instanceId !== undefined ? instances.find(candidate => candidate.instanceId === instanceId) : undefined;
			// 別のスペースへ退避中などで画面を読めないペインは、何も決めない（待つ上限を過ぎたら知らせる）
			return instance !== undefined ? [{ ...review, screen: instance.isDisposed || instance.xterm === undefined ? undefined : paradisVisibleTerminalText(instance) }] : [];
		});
		for (const { token, since, verdict } of this.reviewWatch.update(panes)) {
			this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call<boolean>('noteCodexApprovalScreen', [token, since, verdict])
				.then(changed => {
					if (changed) {
						this.snapshotService.requestRefresh();
					}
				}, error => this.logService.warn('[paradisApprovalScreenSettle] could not report the Codex approval seen on screen', error));
		}
	}

	private async check(snapshot: IParadisAgentStatusSnapshot): Promise<void> {
		await this.checkSandboxAsks(snapshot);
		// Codex だけ（Claude Code は答えた直後に OSC 7501 が許可の確認から抜けるので、shared process がそれで解く。
		// paradisAgentBrowserService の _noteClaudeHookPaneProgramStatus）
		const codex = new Set((snapshot.paneSessions ?? []).filter(session => session.agent === 'codex').map(session => session.token));
		let instances: readonly ITerminalInstance[] | undefined;
		const waiting = snapshot.paneStatuses.filter(pane => pane.status === 'permission' && codex.has(pane.token)).flatMap(pane => {
			const instanceId = this.paneTokenService.getInstanceForToken(pane.token);
			if (instanceId === undefined) {
				return []; // このウィンドウのペインではない
			}
			instances ??= paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService);
			const instance = instances.find(candidate => candidate.instanceId === instanceId);
			return instance !== undefined ? [{ pane, instance }] : [];
		});
		for (const token of [...this.sessions.keys()]) {
			if (!waiting.some(({ pane }) => pane.token === token)) {
				this.sessions.deleteAndDispose(token);
			}
		}
		const panes: IParadisApprovalSettlePane[] = await Promise.all(waiting.map(async ({ pane, instance }) => {
			let session = this.sessions.get(pane.token);
			if (session === undefined) {
				session = new ParadisAgentChatSession(pane.token, this.source, this.logService);
				this.sessions.set(pane.token, session);
			}
			await session.refresh().catch(error => this.logService.trace('[paradisApprovalScreenSettle] could not read the pending approval', String(error)));
			const interaction = session.state?.interaction;
			// 画面は承認を読んだ後に読む（読んだ承認より古い画面で、その承認を見たことにしない）
			return {
				token: pane.token,
				since: pane.changedAt,
				screen: instance.isDisposed ? undefined : paradisVisibleTerminalText(instance),
				...(interaction?.kind === 'approval' ? { approval: { id: interaction.id, ...(interaction.detail !== undefined ? { detail: interaction.detail } : {}) } } : {}),
			};
		}));
		if (this._store.isDisposed) {
			return;
		}
		const targets: IParadisApprovalSettleTargets = {
			// 古い shared process（口が無い）なら残りが分からないので、残っているとみなす
			settleApprovals: async (token, interactionIds) => await this.source.settleAgentChatApprovalsOffScreen?.(token, interactionIds) ?? true,
			settlePane: (token, since) => this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call<boolean>('settlePanePermissionOffScreen', [token, since]),
			onError: (what, error) => this.logService.warn(`[paradisApprovalScreenSettle] could not settle the ${what} answered in the terminal`, error),
		};
		for (const settlement of this.settle.update(panes)) {
			await paradisNotifyApprovalSettlement(settlement, targets);
		}
	}

	/** Claude Code のサンドボックスの許可の確認が画面から消えたら、待つ前の状態へ戻す（断ったときは hook が来ない）。 */
	private async checkSandboxAsks(snapshot: IParadisAgentStatusSnapshot): Promise<void> {
		const claude = new Set((snapshot.paneSessions ?? []).filter(session => session.agent === 'claude').map(session => session.token));
		const waiting = snapshot.paneStatuses.filter(pane => pane.status === 'permission' && claude.has(pane.token));
		const instances = waiting.length > 0 ? paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService) : [];
		const panes = waiting.flatMap(pane => {
			const instanceId = this.paneTokenService.getInstanceForToken(pane.token);
			const instance = instanceId !== undefined ? instances.find(candidate => candidate.instanceId === instanceId) : undefined;
			// 別のスペースへ退避中で画面を読めないペインは、消えたと数えない
			return instance !== undefined ? [{ token: pane.token, since: pane.changedAt, screen: instance.isDisposed || instance.xterm === undefined ? undefined : paradisVisibleTerminalText(instance) }] : [];
		});
		for (const { token, since } of this.sandboxAsks.update(panes)) {
			await this.sharedProcessService.getChannel(PARADIS_AGENT_BROWSER_CHANNEL).call<boolean>('settleSandboxAskOffScreen', [token, since])
				.catch(error => this.logService.warn('[paradisApprovalScreenSettle] could not settle the sandbox prompt answered in the terminal', error));
		}
	}
}

registerWorkbenchContribution2(ParadisApprovalScreenSettleContribution.ID, ParadisApprovalScreenSettleContribution, WorkbenchPhase.AfterRestored);
