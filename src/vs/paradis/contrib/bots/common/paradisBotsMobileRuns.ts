/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スマホの Bot のページの「定期実行」の節（`bots.runs.v1`）の fs の要求の形。スマホでは確かめることと切り替えるだけ
// （一覧・次の時刻・前の結果を読む、止める・再開する、一回きりのタイマーを取りやめる）。作る・中身を変える・今すぐ走らせる
// は PC だけ。処理は electron-browser/paradisBotsMobileRunRequests.ts。モバイルは信用しない相手として扱う。

import { localize } from '../../../../nls.js';
import { paradisSanitizeDisplayText } from '../../agentBrowser/common/paradisAgentBrowserTabs.js';
import type { IParadisBotTaskView } from '../../scheduledRuns/common/paradisScheduledRunBotTask.js';
import type { ParadisBotTaskTools, ParadisScheduledRunReason, ParadisScheduledRunStatus } from '../../scheduledRuns/common/paradisScheduledRuns.js';
import { paradisMobileBotId, paradisMobileBotOpId } from './paradisBotsMobileProtocol.js';

export const PARADIS_MOBILE_BOT_RUN_KINDS = Object.freeze({
	runs: 'botRuns',
	runAct: 'botRunAct',
});

export const PARADIS_MOBILE_BOT_RUN_LIMITS = Object.freeze({
	/** 一覧で返す定期実行の数（作った順の先頭から）。 */
	runs: 50,
	/** 頼むことの長さ（1 行にして切る）。 */
	prompt: 400,
	/** 前の結果（エージェントの最後の発言）の長さ。 */
	lastMessage: 4_000,
});

/** スマホへ送る定期実行の 1 行。 */
export interface IParadisMobileBotRun {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	/** 繰り返し（cron）か、一回きりのタイマーか。 */
	readonly kind: 'repeat' | 'once';
	/** 繰り返しの時刻を PC の言葉にしたもの（「毎日 9:00」）。一回きりのタイマーでは無し。 */
	readonly scheduleLabel?: string;
	/** 一回きりのタイマーの時刻（エポックミリ秒）。 */
	readonly at?: number;
	/** 一回きりのタイマーが、もう走った（または見送った）。 */
	readonly done?: true;
	/** 一回きりのタイマーが、無効のまま時刻を過ぎた（もう走らない）。 */
	readonly missed?: true;
	readonly tools: ParadisBotTaskTools;
	readonly prompt: string;
	/** エージェント（Bot 自身を含む）が作った。 */
	readonly createdByAgent?: true;
	/** エージェントが作り、利用者がまだ一度も有効にしていない（「Web だけ」でなければ、有効にするとき確かめる）。 */
	readonly agentReviewPending?: true;
	/** 次に走る時刻（無効・門が閉じているときは無し）。 */
	readonly nextRunAt?: number;
	/** 今動いている。 */
	readonly running?: true;
	readonly lastRun?: {
		readonly status: ParadisScheduledRunStatus;
		/** 状態か理由を PC の言葉にしたもの。 */
		readonly label: string;
		readonly finishedAt?: number;
		readonly lastMessage?: string;
	};
}

/** 行の文を作る PC の言葉（理由の文は browser の層にあるので、呼ぶ側が渡す）。 */
export interface IParadisMobileBotRunLabels {
	cron(expression: string): string;
	status(status: ParadisScheduledRunStatus): string;
	reason(reason: ParadisScheduledRunReason): string;
}

/** 前の結果の本文（改行は残し、制御文字を落として切る）。 */
function lastMessageText(text: string | undefined): string | undefined {
	if (typeof text !== 'string') {
		return undefined;
	}
	const cleaned = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
	if (cleaned.length === 0) {
		return undefined;
	}
	const characters = Array.from(cleaned);
	return characters.length > PARADIS_MOBILE_BOT_RUN_LIMITS.lastMessage ? `${characters.slice(0, PARADIS_MOBILE_BOT_RUN_LIMITS.lastMessage).join('')}\u2026` : cleaned;
}

/** 定期実行の画面の 1 行を、スマホへ送る形にする（送る欄を選び、長さを切る）。 */
export function paradisMobileBotRun(view: IParadisBotTaskView, labels: IParadisMobileBotRunLabels): IParadisMobileBotRun {
	const once = view.once;
	const last = view.lastRun;
	const message = lastMessageText(last?.lastMessage);
	return {
		id: view.id,
		name: paradisSanitizeDisplayText(view.name, 100) ?? '',
		enabled: view.enabled,
		kind: once !== undefined ? 'once' : 'repeat',
		...(once === undefined ? { scheduleLabel: labels.cron(view.cron) } : { at: once.at }),
		...(once?.done === true ? { done: true } : {}),
		...(view.missed === true ? { missed: true } : {}),
		tools: view.tools,
		prompt: paradisSanitizeDisplayText(view.prompt, PARADIS_MOBILE_BOT_RUN_LIMITS.prompt) ?? '',
		...(view.createdByAgent === true ? { createdByAgent: true } : {}),
		...(view.agentReviewPending === true ? { agentReviewPending: true } : {}),
		...(view.nextRunAt !== undefined ? { nextRunAt: view.nextRunAt } : {}),
		...(view.activeRunId !== undefined ? { running: true } : {}),
		...(last !== undefined ? {
			lastRun: {
				status: last.status,
				label: last.status !== 'completed' && last.reason !== undefined ? labels.reason(last.reason) : labels.status(last.status),
				...(last.finishedAt !== undefined ? { finishedAt: last.finishedAt } : {}),
				...(message !== undefined ? { lastMessage: message } : {}),
			},
		} : {}),
	};
}

export type ParadisMobileBotRunAction = 'enable' | 'disable' | 'cancel';

/** botRunAct の要求。書き込みなので opId が要る。 */
export function paradisParseMobileBotRunAct(request: Record<string, unknown>): { readonly botId: string; readonly id: string; readonly opId: string; readonly action: ParadisMobileBotRunAction; readonly confirmed: boolean } | undefined {
	const botId = paradisMobileBotId(request.botId);
	const id = paradisMobileBotId(request.runId);
	const opId = paradisMobileBotOpId(request.opId);
	const action = request.action;
	if (botId === undefined || id === undefined || opId === undefined || (action !== 'enable' && action !== 'disable' && action !== 'cancel')) {
		return undefined;
	}
	return { botId, id, opId, action, confirmed: request.confirmed === true };
}

/**
 * 操作がその行に当てられないなら、断る理由の印（アプリが文に直す）。取りやめは、まだ走っていない一回きりのタイマーだけ
 * （繰り返しの定期実行を消すのは PC だけ）。
 */
export function paradisMobileBotRunActProblem(view: IParadisBotTaskView, action: ParadisMobileBotRunAction): 'not_cancellable' | 'running' | undefined {
	if (action !== 'cancel') {
		return undefined;
	}
	if (view.once === undefined || view.once.done === true) {
		return 'not_cancellable';
	}
	return view.activeRunId !== undefined ? 'running' : undefined;
}

/** 有効にする前に、利用者に確かめる必要があるか（エージェントが作った「読む＋Web」「Bot の権限」の定期実行。PC と同じ規則）。 */
export function paradisMobileBotRunNeedsConfirmation(view: IParadisBotTaskView, action: ParadisMobileBotRunAction): boolean {
	return action === 'enable' && !view.enabled && view.agentReviewPending === true && view.tools !== 'web';
}

/** 有効にする前にスマホのシートで確かめる本文（PC の確認のダイアログと同じ中身）。 */
export function paradisMobileBotRunConfirmDetail(view: Pick<IParadisBotTaskView, 'name' | 'tools'>): string {
	return view.tools === 'readWeb'
		? localize('paradis.botRuns.mobile.confirmReadWeb', "エージェントが作った定期実行「{0}」は、誰も見ていない時刻に、Bot のフォルダのファイルと Web の両方を使います。読んだページの文に誘導されて、手元のファイルの中身が Web へ送られるおそれがあります。調べて知らせるだけなら「Web だけ」で足ります（段は PC で変えます）。", view.name)
		: localize('paradis.botRuns.mobile.confirmBot', "エージェントが作った定期実行「{0}」は、誰も見ていない時刻に、会話と同じ権限で動きます。Web から読んだ文に誘導されて、ファイルの書き換えやコマンドを使うおそれがあります。調べて知らせるだけなら「Web だけ」で足ります（段は PC で変えます）。", view.name);
}
