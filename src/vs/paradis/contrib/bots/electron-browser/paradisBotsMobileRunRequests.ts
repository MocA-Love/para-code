/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スマホの Bot のページの「定期実行」の節（`bots.runs.v1`）の fs の要求を受ける。`paradisMobileRequestHandlerRegistrations.ts`
// から副作用 import する。読み書きは PC の Bot のページと同じ定期実行の口（IParadisScheduledRunsClient）で、スマホから
// できるのは、その Bot の定期実行・一回きりのタイマーを読む、止める・再開する、まだ走っていないタイマーを取りやめる、だけ。
// どの操作も Bot を起こさない（今すぐ走らせる口は開けない）。エージェントが作った「読む＋Web」「Bot の権限」の定期実行を
// 有効にするときは、botUpdate と同じく確かめる本文を返し、アプリのシートで確かめてから `confirmed: true` で送り直させる。
// 設定 `paradis.bots.enabled` がオフなら、どの要求も `code: 'disabled'` で断る。書き込みは同じ端末の同じ opId を 2 回当てない。

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IParadisMobileRequest, IParadisMobileRequestContext, IParadisMobileRequestHandler, registerParadisMobileRequestHandler } from '../../mobileRelay/electron-browser/paradisMobileRequestHandlers.js';
import { paradisScheduledRunStatusLabel } from '../../scheduledRuns/common/paradisScheduledRuns.js';
import { IParadisScheduledRunsClient } from '../../scheduledRuns/electron-browser/paradisScheduledRunsClient.js';
import { paradisBotTaskReasonLabel } from '../browser/paradisBotTasks.js';
import { paradisBotPatrolCronLabel } from '../common/paradisBotPatrolModel.js';
import { PARADIS_BOTS_ENABLED_SETTING } from '../common/paradisBotsApi.js';
import { paradisMobileBotId } from '../common/paradisBotsMobileProtocol.js';
import { IParadisMobileBotRunLabels, paradisMobileBotRun, paradisMobileBotRunActProblem, paradisMobileBotRunConfirmDetail, paradisMobileBotRunNeedsConfirmation, paradisParseMobileBotRunAct, PARADIS_MOBILE_BOT_RUN_KINDS, PARADIS_MOBILE_BOT_RUN_LIMITS } from '../common/paradisBotsMobileRuns.js';
import { refuse, writeOnce } from './paradisBotsMobileRequests.js';

type Handle = (runs: IParadisScheduledRunsClient, request: IParadisMobileRequest, context: IParadisMobileRequestContext) => Promise<void>;

const LABELS: IParadisMobileBotRunLabels = {
	cron: paradisBotPatrolCronLabel,
	status: paradisScheduledRunStatusLabel,
	reason: paradisBotTaskReasonLabel,
};

/** 設定を見て、オンなら処理へ渡す（サービスの取り出しは同期の先頭だけ）。 */
export function paradisCreateMobileBotRunHandler(kind: string, handle: Handle): IParadisMobileRequestHandler {
	return {
		handle(accessor: ServicesAccessor, request, context) {
			if (accessor.get(IConfigurationService).getValue(PARADIS_BOTS_ENABLED_SETTING) !== true) {
				refuse(context, 'disabled', 'bots are turned off on this PC');
				return;
			}
			const runs = accessor.get(IParadisScheduledRunsClient);
			return handle(runs, request, context).catch(error => refuse(context, 'failed', `${kind} failed: ${String(error)}`));
		},
	};
}

/**
 * 確かめる本文を返したときの段（端末と opId の組ごと）。`confirmed: true` の送り直しは、確かめた本文の段が今の段と同じときだけ
 * 当てる（本文を見ている間に PC で段を変えたら、新しい段の本文でもう一度確かめさせる）。送り直しは数分以内なので数で区切る。
 */
const shownTools = new Map<string, string>();
const SHOWN_TOOLS_LIMIT = 64;

function rememberShownTools(key: string, tools: string): void {
	shownTools.delete(key);
	if (shownTools.size >= SHOWN_TOOLS_LIMIT) {
		shownTools.delete(shownTools.keys().next().value!);
	}
	shownTools.set(key, tools);
}

export const PARADIS_MOBILE_BOT_RUN_HANDLERS: Readonly<Record<string, Handle>> = {
	[PARADIS_MOBILE_BOT_RUN_KINDS.runs]: async (runs, request, context) => {
		const botId = paradisMobileBotId(request.botId);
		if (botId === undefined) {
			return refuse(context, 'invalid', 'botRuns needs botId');
		}
		const views = await runs.getBotTasks(botId);
		context.reply({ t: PARADIS_MOBILE_BOT_RUN_KINDS.runs, runs: views.slice(0, PARADIS_MOBILE_BOT_RUN_LIMITS.runs).map(view => paradisMobileBotRun(view, LABELS)) });
	},
	[PARADIS_MOBILE_BOT_RUN_KINDS.runAct]: async (runs, request, context) => {
		const parsed = paradisParseMobileBotRunAct(request);
		if (parsed === undefined) {
			return refuse(context, 'invalid', 'invalid botRunAct');
		}
		// その Bot の定期実行（記憶の整理・見回り・ほかの定期実行は入らない）の中から探す。setEnabled は id だけで当たるので、
		// ここで Bot に縛らないと、スマホからほかの定期実行まで切り替えられてしまう
		const view = (await runs.getBotTasks(parsed.botId)).find(candidate => candidate.id === parsed.id);
		if (view === undefined) {
			// 取りやめを当てた後の送り直し（返事が届く前に切れた）では行がもう無い。同じ opId の 1 回目の返事があればそれを返し、
			// 初めての opId なら not_found を返す（どちらも writeOnce が端末と opId の組で覚える）
			return writeOnce(context, parsed.opId, async context => refuse(context, 'not_found', 'no such scheduled task'));
		}
		const problem = paradisMobileBotRunActProblem(view, parsed.action);
		if (problem !== undefined) {
			return refuse(context, problem, problem === 'running' ? 'the timer is running now' : 'only a one-time timer that has not run can be cancelled from the phone');
		}
		const shownKey = `${context.mobileId ?? ''}\u0000${parsed.opId}`;
		if (paradisMobileBotRunNeedsConfirmation(view, parsed.action) && (!parsed.confirmed || shownTools.get(shownKey) !== view.tools)) {
			// 確かめる本文は PC の確認と同じ中身。アプリが自分のシートに出し、確かめたら同じ opId で confirmed: true を送る。
			// 確かめた段と今の段が違う（本文を見ている間に PC で変えた）か、この opId で本文を出していなければ、出し直す
			rememberShownTools(shownKey, view.tools);
			context.reply({ t: PARADIS_MOBILE_BOT_RUN_KINDS.runAct, needsConfirmation: true, detail: paradisMobileBotRunConfirmDetail(view) });
			return;
		}
		return writeOnce(context, parsed.opId, async context => {
			const result = parsed.action === 'cancel' ? await runs.deleteBotTask(parsed.botId, parsed.id) : await runs.setEnabled(parsed.id, parsed.action === 'enable');
			if (!result.ok) {
				// 時刻を過ぎた・上限・Bot がオフなど。文は PC の言葉のまま返し、アプリがそのまま出す
				return refuse(context, 'refused', result.error ?? 'refused');
			}
			const after = parsed.action === 'cancel' ? undefined : (await runs.getBotTasks(parsed.botId)).find(candidate => candidate.id === parsed.id);
			context.reply({ t: PARADIS_MOBILE_BOT_RUN_KINDS.runAct, applied: true, ...(after !== undefined ? { run: paradisMobileBotRun(after, LABELS) } : {}) });
		});
	},
};

for (const [kind, handle] of Object.entries(PARADIS_MOBILE_BOT_RUN_HANDLERS)) {
	registerParadisMobileRequestHandler('fs', kind, paradisCreateMobileBotRunHandler(kind, handle));
}
