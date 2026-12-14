/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Antigravity CLI の許可の hook が待たなかった許可（モバイルが見ていない間に出た許可）にも、カードを出す。
//
// その許可は agy の TUI の許可の画面にしか出ない（hook は許可を求めていることを知らせない）。状態の取り直し（約 2 秒ごと）の
// たびに、このウィンドウの agy のペインの画面を読み、許可の画面が出ていれば shared process へ渡す。shared process は、許可を
// 求めうるツールの最後の呼び出しの対象（コマンド・ファイル名）が画面のその許可に出ているときだけカードを作る
// （ParadisMobileAgentChat.noteDesktopAntigravityPrompt）。カードの答えは画面へのキー（許可は `1`、拒否は Esc）。
//
// agy は Esc で拒否しても hook を出さないので、カードを作ったペインで許可の画面が消えたのを 2 回続けて見たら、表の承認に
// 答えた印を付ける（settleAgentChatApprovalsOffScreen）。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisAgentStatusSnapshot } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusSnapshotService } from '../../agentBrowser/electron-browser/paradisAgentStatusSnapshotService.js';
import { PARADIS_MOBILE_RELAY_CHANNEL } from '../../mobileRelay/common/paradisMobileRelay.js';
import { paradisAntigravityPermissionPromptShows } from '../../mobileRelay/common/paradisAntigravityAnswerKeys.js';
import { IParadisAgentChatSource } from '../common/paradisAgentChat.js';
import { paradisVisibleTerminalText } from '../browser/paradisAgentTuiInput.js';
import { paradisTerminalRunsAntigravity } from '../../agentIde/browser/paradisAgentIdeTerminalInput.js';

/** 許可の画面が消えたと見なすまでに、続けて見る回数。 */
const GONE_CHECKS = 2;

class ParadisAntigravityPromptCardContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'paradis.antigravityPromptCard';

	private readonly source: IParadisAgentChatSource;
	/** カードを作ったペイン（token → その承認の id と、許可の画面が見えなかった回数）。 */
	private readonly carded = new Map<string, { readonly id: string; misses: number }>();
	private checking = false;

	constructor(
		@IParadisAgentStatusSnapshotService snapshotService: IParadisAgentStatusSnapshotService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.source = ProxyChannel.toService<IParadisAgentChatSource>(sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL));
		this._register(snapshotService.subscribe(outcome => {
			if (outcome.snapshot !== undefined && !this.checking) {
				this.checking = true;
				this.check(outcome.snapshot)
					.catch(error => this.logService.warn('[paradisAntigravityPromptCard] check failed', error))
					.finally(() => this.checking = false);
			}
		}));
	}

	private async check(snapshot: IParadisAgentStatusSnapshot): Promise<void> {
		let instances: readonly ITerminalInstance[] | undefined;
		// 許可待ち（OSC 7501 の blocked）と、7501 が届かないペイン（SSH・WSL）の作業中を見る。agy のペインかは前面のプロセスと
		// シェル統合の実行中のコマンドで絞る（会話の種類は shared process がもう一度確かめる）
		const panes = snapshot.paneStatuses.filter(pane => pane.status === 'permission' || pane.status === 'working' || this.carded.has(pane.token)).flatMap(pane => {
			const instanceId = this.paneTokenService.getInstanceForToken(pane.token);
			if (instanceId === undefined) {
				return []; // このウィンドウのペインではない
			}
			instances ??= paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService);
			const instance = instances.find(candidate => candidate.instanceId === instanceId);
			return instance !== undefined && !instance.isDisposed && (instance.processName.trim() === 'agy' || paradisTerminalRunsAntigravity(instance)) ? [{ token: pane.token, instance }] : [];
		});
		const seen = new Set(panes.map(pane => pane.token));
		for (const token of [...this.carded.keys()]) {
			if (!seen.has(token)) {
				this.carded.delete(token);
			}
		}
		for (const { token, instance } of panes) {
			const screen = paradisVisibleTerminalText(instance);
			if (paradisAntigravityPermissionPromptShows(screen)) {
				const id = await this.source.noteAgentChatAntigravityPrompt?.(token, screen).catch(() => undefined);
				const carded = this.carded.get(token);
				if (typeof id === 'string') {
					this.carded.set(token, { id, misses: 0 });
				} else if (carded !== undefined) {
					carded.misses = 0;
				}
				continue;
			}
			const carded = this.carded.get(token);
			if (carded === undefined) {
				continue;
			}
			if (++carded.misses < GONE_CHECKS) {
				continue;
			}
			// 端末で答えた（Esc の拒否は hook が来ない）。その承認に答えた印を付ける（答え済みなら何も変わらない）
			this.carded.delete(token);
			await this.source.settleAgentChatApprovalsOffScreen?.(token, [carded.id]).catch(error => this.logService.warn('[paradisAntigravityPromptCard] could not settle the approval answered in the terminal', error));
		}
	}
}

registerWorkbenchContribution2(ParadisAntigravityPromptCardContribution.ID, ParadisAntigravityPromptCardContribution, WorkbenchPhase.AfterRestored);
