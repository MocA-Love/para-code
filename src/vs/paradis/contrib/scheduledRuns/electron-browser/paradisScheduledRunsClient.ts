/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 定期実行の shared process チャネルを画面から使うための薄い窓口。

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IParadisBotPatrolInput, IParadisBotPatrolView } from '../common/paradisScheduledRunBotPatrol.js';
import { IParadisBotTaskInput, IParadisBotTaskView, IParadisBotTidyView } from '../common/paradisScheduledRunBotTask.js';
import {
	IParadisScheduledRunDraft,
	IParadisScheduledRunPrecheck,
	IParadisScheduledRunPrecheckResult,
	IParadisScheduledRunReport,
	IParadisScheduledRunRequest,
	IParadisScheduledRunSpace,
	IParadisScheduledRunsResult,
	IParadisScheduledRunsState,
	PARADIS_SCHEDULED_RUNS_CHANNEL,
} from '../common/paradisScheduledRuns.js';

export const IParadisScheduledRunsClient = createDecorator<IParadisScheduledRunsClient>('paradisScheduledRunsClient');

export interface IParadisScheduledRunsClient {
	readonly _serviceBrand: undefined;
	/** 定義・記録が変わった。 */
	readonly onDidChange: Event<void>;
	/** 開始待ちの実行（どのウィンドウにも届く）。 */
	readonly onDidRequestRun: Event<IParadisScheduledRunRequest>;
	/** このウィンドウが受け持つ実行の停止依頼（実行の id）。 */
	readonly onDidRequestStop: Event<string>;
	getState(): Promise<IParadisScheduledRunsState>;
	save(draft: IParadisScheduledRunDraft): Promise<IParadisScheduledRunsResult>;
	setEnabled(id: string, enabled: boolean): Promise<IParadisScheduledRunsResult>;
	delete(id: string): Promise<IParadisScheduledRunsResult>;
	runNow(id: string): Promise<IParadisScheduledRunsResult>;
	stop(runId: string): Promise<IParadisScheduledRunsResult>;
	forgetSpace(runId: string): Promise<IParadisScheduledRunsResult>;
	getPendingRequests(): Promise<IParadisScheduledRunRequest[]>;
	claim(runId: string): Promise<IParadisScheduledRunRequest | undefined>;
	report(report: IParadisScheduledRunReport): Promise<boolean>;
	/** 起動の途中で止めた回に、後から作り終えたスペースを記録する（片付け候補に載せるため）。 */
	recordSpace(runId: string, space: IParadisScheduledRunSpace): Promise<boolean>;
	/** 受け付けられなかった実行の id を返す（もう終わった・不明にされたもの）。 */
	heartbeat(runIds: readonly string[]): Promise<string[]>;
	/** 受け持った実行の事前確認を走らせる。false ならエージェントを起動しない（記録は shared process が書いた）。 */
	runPrecheck(runId: string, trusted: boolean): Promise<boolean>;
	/** 保存する前に事前確認を 1 回だけ試す（記録には残さない）。`token` を取り消すとコマンドを止める。 */
	testPrecheck(precheck: IParadisScheduledRunPrecheck, repositoryUri: string, token?: CancellationToken): Promise<{ readonly result?: IParadisScheduledRunPrecheckResult; readonly error?: string }>;
	/** Bot の見回りの次の時刻・最後の結果（Bot のページの「定期実行」の節）。 */
	getBotPatrol(botId: string): Promise<IParadisBotPatrolView>;
	/** Bot の見回りを作る・変える（1 つの Bot に 1 つ）。 */
	setBotPatrol(botId: string, input: IParadisBotPatrolInput): Promise<IParadisScheduledRunsResult>;
	/** 「今すぐ見回る」。 */
	runBotPatrolNow(botId: string): Promise<IParadisScheduledRunsResult>;
	/** Bot の定期実行の一覧（Bot のページの設定のタブ）。 */
	getBotTasks(botId: string): Promise<IParadisBotTaskView[]>;
	/** Bot の定期実行を作る・変える。「Bot の権限」の段は `confirmedBotTools` が要る。 */
	setBotTask(botId: string, input: IParadisBotTaskInput): Promise<IParadisScheduledRunsResult>;
	deleteBotTask(botId: string, id: string): Promise<IParadisScheduledRunsResult>;
	getBotMemoryTidy(botId: string): Promise<IParadisBotTidyView>;
	setBotMemoryTidy(botId: string, value: { readonly schedule: string; readonly enabled: boolean }): Promise<IParadisScheduledRunsResult>;
	runBotMemoryTidyNow(botId: string): Promise<IParadisScheduledRunsResult>;
}

class ParadisScheduledRunsClient implements IParadisScheduledRunsClient {

	declare readonly _serviceBrand: undefined;

	private readonly channel: IChannel;
	readonly onDidChange: Event<void>;
	readonly onDidRequestRun: Event<IParadisScheduledRunRequest>;
	readonly onDidRequestStop: Event<string>;

	constructor(@ISharedProcessService sharedProcessService: ISharedProcessService) {
		this.channel = sharedProcessService.getChannel(PARADIS_SCHEDULED_RUNS_CHANNEL);
		this.onDidChange = this.channel.listen<void>('onDidChange');
		this.onDidRequestRun = this.channel.listen<IParadisScheduledRunRequest>('onDidRequestRun');
		this.onDidRequestStop = this.channel.listen<string>('onDidRequestStop');
	}

	getState(): Promise<IParadisScheduledRunsState> { return this.channel.call('getState'); }
	save(draft: IParadisScheduledRunDraft): Promise<IParadisScheduledRunsResult> { return this.channel.call('save', [draft]); }
	setEnabled(id: string, enabled: boolean): Promise<IParadisScheduledRunsResult> { return this.channel.call('setEnabled', [id, enabled]); }
	delete(id: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('delete', [id]); }
	runNow(id: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('runNow', [id]); }
	stop(runId: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('stop', [runId]); }
	forgetSpace(runId: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('forgetSpace', [runId]); }
	getPendingRequests(): Promise<IParadisScheduledRunRequest[]> { return this.channel.call('getPendingRequests'); }
	claim(runId: string): Promise<IParadisScheduledRunRequest | undefined> { return this.channel.call('claim', [runId]); }
	report(report: IParadisScheduledRunReport): Promise<boolean> { return this.channel.call('report', [report]); }
	recordSpace(runId: string, space: IParadisScheduledRunSpace): Promise<boolean> { return this.channel.call('recordSpace', [runId, space]); }
	heartbeat(runIds: readonly string[]): Promise<string[]> { return this.channel.call('heartbeat', [runIds]); }
	runPrecheck(runId: string, trusted: boolean): Promise<boolean> { return this.channel.call('runPrecheck', [runId, trusted]); }
	testPrecheck(precheck: IParadisScheduledRunPrecheck, repositoryUri: string, token?: CancellationToken): Promise<{ readonly result?: IParadisScheduledRunPrecheckResult; readonly error?: string }> { return this.channel.call('testPrecheck', [precheck, repositoryUri], token); }
	getBotPatrol(botId: string): Promise<IParadisBotPatrolView> { return this.channel.call('getBotPatrol', [botId]); }
	setBotPatrol(botId: string, input: IParadisBotPatrolInput): Promise<IParadisScheduledRunsResult> { return this.channel.call('setBotPatrol', [botId, input]); }
	runBotPatrolNow(botId: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('runBotPatrolNow', [botId]); }
	getBotTasks(botId: string): Promise<IParadisBotTaskView[]> { return this.channel.call('getBotTasks', [botId]); }
	setBotTask(botId: string, input: IParadisBotTaskInput): Promise<IParadisScheduledRunsResult> { return this.channel.call('setBotTask', [botId, input]); }
	deleteBotTask(botId: string, id: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('deleteBotTask', [botId, id]); }
	getBotMemoryTidy(botId: string): Promise<IParadisBotTidyView> { return this.channel.call('getBotMemoryTidy', [botId]); }
	setBotMemoryTidy(botId: string, value: { readonly schedule: string; readonly enabled: boolean }): Promise<IParadisScheduledRunsResult> { return this.channel.call('setBotMemoryTidy', [botId, value]); }
	runBotMemoryTidyNow(botId: string): Promise<IParadisScheduledRunsResult> { return this.channel.call('runBotMemoryTidyNow', [botId]); }
}

registerSingleton(IParadisScheduledRunsClient, ParadisScheduledRunsClient, InstantiationType.Delayed);
