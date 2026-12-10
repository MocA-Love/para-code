/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// チャネル越しに届いた値の形を確かめる。shared process はどのウィンドウからの呼び出しも
// 受けるので、型の上で正しくても実行時の形は信じない。

import {
	IParadisBotTaskOnce,
	IParadisScheduledRunDraft,
	IParadisScheduledRunPrecheck,
	IParadisScheduledRunReport,
	IParadisScheduledRunSpace,
	IParadisScheduledRunTarget,
	ParadisScheduledRunReason,
	PARADIS_BOT_TASK_STORED_TOOLS,
} from './paradisScheduledRuns.js';
import { isRecord } from '../../../common/paradisGuards.js';

const REPORT_STATUSES: ReadonlySet<string> = new Set(['running', 'needsAttention', 'completed', 'timedOut', 'failed', 'cancelled']);
const REASONS: ReadonlySet<string> = new Set<ParadisScheduledRunReason>([
	'dailyLimit', 'overlap', 'globalConcurrency', 'globalDailyLimit', 'tooSoon', 'missedTooOld', 'noWindowTooOld', 'disabled', 'deleted', 'appRestarted',
	'timeoutWhileWaiting', 'timeoutNoStatus', 'timeout', 'terminalClosed', 'windowClosed', 'userStopped',
	'repositoryMissing', 'launchFailed', 'heartbeatLost', 'precheckFailed', 'precheckUntrusted',
	'botsOff', 'botPaused', 'botUnsupported', 'botMissed', 'botNoWindow', 'botBusy', 'botConcurrency', 'botDailyLimit', 'botsTurnedOff',
]);

/** 記録に残す詳細文の上限。 */
const MAX_DETAIL_LENGTH = 500;
const MAX_ID_LENGTH = 200;
const MAX_TEXT_LENGTH = 10_000;

function optionalString(value: unknown, max = MAX_ID_LENGTH): string | undefined | false {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	return typeof value === 'string' && value.length <= max ? value : false;
}

function sanitizeTarget(value: unknown, allowBot: boolean): IParadisScheduledRunTarget | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const { kind, repositoryUri, repositoryName } = value;
	if (kind === 'bot') {
		// Bot の見回りは保存したファイルから読むときだけ通す（画面の汎用の保存・エージェントの道具からは作らせない）
		const botId = optionalString(value.botId);
		if (!allowBot || typeof botId !== 'string' || repositoryUri !== '' || typeof repositoryName !== 'string' || repositoryName.length > 200 || value.baseRef !== undefined) {
			return undefined;
		}
		// 定期実行（botTask）は道具の段だけを持つ。読めない段の定義は通さない
		if (value.botTask !== undefined) {
			const tools = isRecord(value.botTask) ? PARADIS_BOT_TASK_STORED_TOOLS.find(candidate => candidate === (value.botTask as Record<string, unknown>).tools) : undefined;
			// 一回きりのタイマーは時刻と済んだ印を持つ。形が違えば通さない
			const once = isRecord(value.botTask) ? sanitizeBotTaskOnce(value.botTask.once) : undefined;
			return tools !== undefined && once !== false ? { kind, repositoryUri, repositoryName, botId, botTask: { tools, ...(once !== undefined ? { once } : {}) } } : undefined;
		}
		return { kind, repositoryUri, repositoryName, botId };
	}
	const baseRef = optionalString(value.baseRef);
	if ((kind !== 'repository' && kind !== 'newSpace')
		|| typeof repositoryUri !== 'string' || repositoryUri.length === 0 || repositoryUri.length > 2000
		|| typeof repositoryName !== 'string' || repositoryName.length > 200
		|| baseRef === false) {
		return undefined;
	}
	return { kind, repositoryUri, repositoryName, ...(baseRef !== undefined ? { baseRef } : {}) };
}

/** 一回きりのタイマーの形。無ければ undefined、形が違えば false。 */
function sanitizeBotTaskOnce(value: unknown): IParadisBotTaskOnce | undefined | false {
	if (value === undefined) {
		return undefined;
	}
	if (!isRecord(value) || typeof value.at !== 'number' || !Number.isSafeInteger(value.at) || value.at <= 0
		|| (value.done !== undefined && typeof value.done !== 'boolean')
		|| (value.runId !== undefined && (typeof value.runId !== 'string' || value.runId.length === 0 || value.runId.length > MAX_ID_LENGTH))) {
		return false;
	}
	return { at: value.at, ...(value.done === true ? { done: true } : {}), ...(typeof value.runId === 'string' ? { runId: value.runId } : {}) };
}

/** 事前確認の形。無し（undefined・null）なら undefined、形が違えば false。中身の妥当性は検証で見る。 */
export function paradisSanitizeScheduledRunPrecheckShape(value: unknown): IParadisScheduledRunPrecheck | undefined | false {
	if (value === undefined || value === null) {
		return undefined;
	}
	if (!isRecord(value) || typeof value.command !== 'string' || value.command.length > MAX_TEXT_LENGTH || typeof value.timeoutSeconds !== 'number') {
		return false;
	}
	return { command: value.command, timeoutSeconds: value.timeoutSeconds };
}

/**
 * 画面から届いた下書き。形が違えば undefined（中身の妥当性は `paradisValidateScheduledRunDraft` で見る）。
 * @param options.allowBot Bot の見回り（`target.kind === 'bot'`）も通す。保存したファイルを読むときと、Bot のページの口だけ
 */
export function paradisSanitizeScheduledRunDraft(value: unknown, options: { readonly allowBot?: boolean } = {}): IParadisScheduledRunDraft | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const { name, schedule, agentId, prompt, dailyLimit } = value;
	const id = optionalString(value.id);
	const modelId = optionalString(value.modelId);
	const effortId = optionalString(value.effortId);
	const permissionId = optionalString(value.permissionId);
	const target = sanitizeTarget(value.target, options.allowBot === true);
	const precheck = paradisSanitizeScheduledRunPrecheckShape(value.precheck);
	const createdByAgent = value.createdByAgent;
	const closeWhenDone = value.closeWhenDone;
	if (typeof name !== 'string' || name.length > MAX_TEXT_LENGTH
		|| typeof schedule !== 'string' || schedule.length > 200
		|| typeof agentId !== 'string' || agentId.length > MAX_ID_LENGTH
		|| typeof prompt !== 'string' || prompt.length > MAX_TEXT_LENGTH
		|| typeof dailyLimit !== 'number'
		|| id === false || modelId === false || effortId === false || permissionId === false
		|| !target || precheck === false
		|| (createdByAgent !== undefined && typeof createdByAgent !== 'boolean')
		|| (closeWhenDone !== undefined && typeof closeWhenDone !== 'boolean')) {
		return undefined;
	}
	return {
		...(id !== undefined ? { id } : {}),
		name, schedule, agentId, prompt, dailyLimit, target,
		...(modelId !== undefined ? { modelId } : {}),
		...(effortId !== undefined ? { effortId } : {}),
		...(permissionId !== undefined ? { permissionId } : {}),
		...(precheck !== undefined ? { precheck } : {}),
		...(createdByAgent === true ? { createdByAgent } : {}),
		...(closeWhenDone !== undefined ? { closeWhenDone } : {}),
	};
}

function sanitizeSpace(value: unknown): IParadisScheduledRunSpace | undefined | false {
	if (value === undefined) {
		return undefined;
	}
	if (!isRecord(value)) {
		return false;
	}
	const { stateKey, name, branch, uri } = value;
	if (typeof stateKey !== 'string' || stateKey.length > 2000
		|| typeof name !== 'string' || name.length > 500
		|| typeof branch !== 'string' || branch.length > 500
		|| typeof uri !== 'string' || uri.length > 2000) {
		return false;
	}
	return { stateKey, name, branch, uri };
}

/** ウィンドウから届いた、止めた後に作り終えたスペース。 */
export function paradisSanitizeScheduledRunSpace(value: unknown): IParadisScheduledRunSpace | undefined {
	return sanitizeSpace(value) || undefined;
}

/** ウィンドウから届いた状態の報告。 */
export function paradisSanitizeScheduledRunReport(value: unknown): IParadisScheduledRunReport | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const { runId, status, reason, detail, sawAgentStatus, paneToken } = value;
	const space = sanitizeSpace(value.space);
	if (typeof runId !== 'string' || runId.length > MAX_ID_LENGTH
		|| typeof status !== 'string' || !REPORT_STATUSES.has(status)
		|| (reason !== undefined && (typeof reason !== 'string' || !REASONS.has(reason)))
		|| (detail !== undefined && typeof detail !== 'string')
		|| (sawAgentStatus !== undefined && typeof sawAgentStatus !== 'boolean')
		|| (paneToken !== undefined && (typeof paneToken !== 'string' || paneToken.length === 0 || paneToken.length > MAX_ID_LENGTH))
		|| space === false) {
		return undefined;
	}
	return {
		runId,
		status: status as IParadisScheduledRunReport['status'],
		...(reason !== undefined ? { reason: reason as ParadisScheduledRunReason } : {}),
		...(typeof detail === 'string' ? { detail: detail.slice(0, MAX_DETAIL_LENGTH) } : {}),
		...(space !== undefined ? { space } : {}),
		...(sawAgentStatus === true ? { sawAgentStatus } : {}),
		...(typeof paneToken === 'string' ? { paneToken } : {}),
	};
}
