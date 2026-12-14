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
// agy は Esc で拒否しても hook を出さないので、カードを作ったペインでその許可の画面が消えたのを 2 回続けて見たとき・ペインが
// 許可待ちでも作業中でもなくなったとき・次の許可のカードを作ったときに、表の承認に答えた印を付ける（settleAgentChatApprovalsOffScreen）。
// shared process も、次の発言とターンの終わりで、画面から作ったカードに印を付ける。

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
/** shared process へ渡す画面の下端の行数。 */
const PROMPT_LINES = 40;

class ParadisAntigravityPromptCardContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'paradis.antigravityPromptCard';

	private readonly source: IParadisAgentChatSource;
	/** カードを作ったペイン（token → その承認の id・画面で照らす一片と、その許可の画面が見えなかった回数）。 */
	private readonly carded = new Map<string, { readonly id: string; readonly piece: string; misses: number }>();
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
		for (const [token, carded] of [...this.carded]) {
			if (!seen.has(token)) {
				// 許可待ちでも作業中でもなくなった（Esc で拒否してターンが止まった等）
				this.carded.delete(token);
				await this.settle(token, carded.id);
			}
		}
		for (const { token, instance } of panes) {
			const screen = paradisVisibleTerminalText(instance);
			if (screen.trim().length === 0) {
				continue; // 画面を読めない（描かれる前・待避中）。消えたとは数えない
			}
			const carded = this.carded.get(token);
			if (carded !== undefined && paradisAntigravityPermissionPromptShows(screen, carded.piece)) {
				carded.misses = 0;
				continue;
			}
			if (paradisAntigravityPermissionPromptShows(screen)) {
				// 下端だけを渡す（許可の画面は常に最下部に出る）
				const created = await this.source.noteAgentChatAntigravityPrompt?.(token, screen.split('\n').slice(-PROMPT_LINES).join('\n')).catch(() => undefined);
				if (created !== undefined && typeof created.id === 'string' && typeof created.piece === 'string') {
					if (carded !== undefined) {
						// 前のカードの許可の画面はもう出ていない（端末で答えた後に次の許可が出た）
						await this.settle(token, carded.id);
					}
					this.carded.set(token, { id: created.id, piece: created.piece, misses: 0 });
					continue;
				}
			}
			if (carded === undefined || ++carded.misses < GONE_CHECKS) {
				continue;
			}
			// 端末で答えた（Esc の拒否は hook が来ない）。その承認に答えた印を付ける（答え済みなら何も変わらない）
			this.carded.delete(token);
			await this.settle(token, carded.id);
		}
	}

	private async settle(token: string, id: string): Promise<void> {
		await this.source.settleAgentChatApprovalsOffScreen?.(token, [id]).catch(error => this.logService.warn('[paradisAntigravityPromptCard] could not settle the approval answered in the terminal', error));
	}
}

registerWorkbenchContribution2(ParadisAntigravityPromptCardContribution.ID, ParadisAntigravityPromptCardContribution, WorkbenchPhase.AfterRestored);
