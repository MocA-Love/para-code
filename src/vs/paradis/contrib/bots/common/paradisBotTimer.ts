/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot が自分の会話から一回きりのタイマー（「30 分後に知らせて」）を頼む MCP の道具（bot_schedule_once）の定義と、引数の検め。
//
// タイマーは定期実行の台帳に、その Bot の「一回きり」の定期実行として置く（時刻が来たら Bot の会話とは別の新しい会話で
// 1 回走り、結果は Bot のページの「定期実行の結果」のカードとベルで知らせる）。どの Bot のタイマーかは引数で受けず、
// 呼び出したペインの Bot にする。道具の段は「Web だけ」に固定し（Bot が段を上げられないように）、Codex の Bot では
// 「読む＋Web」で無効のまま作って、利用者が確かめて有効にする。

import { isPlainRecord } from '../../../common/paradisGuards.js';
import type { IParadisMcpToolDefinition } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { PARADIS_BOT_ONCE_MAX_DELAY_DAYS, PARADIS_BOT_ONCE_MAX_PENDING_PER_BOT, PARADIS_BOT_ONCE_MIN_DELAY_MINUTES, PARADIS_BOT_TASK_MAX_PROMPT_LENGTH, PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH } from '../../scheduledRuns/common/paradisScheduledRuns.js';

export const PARADIS_BOT_SCHEDULE_ONCE_TOOL = 'bot_schedule_once';

const MAX_MINUTES = PARADIS_BOT_ONCE_MAX_DELAY_DAYS * 24 * 60;

export const PARADIS_BOT_SCHEDULE_ONCE_TOOL_DEFINITION: IParadisMcpToolDefinition = {
	name: PARADIS_BOT_SCHEDULE_ONCE_TOOL,
	description: `Para Code bots only, in your conversation. Set a one-time timer for yourself when your owner asks you to do or tell them something later ("remind me in 30 minutes"). At that time Para Code runs the request once in a new conversation of yours that can only fetch and search the web (no local files, no memory changes); your last message there shows on your page as a card and your owner is notified (bell). Give either minutes_from_now (${PARADIS_BOT_ONCE_MIN_DELAY_MINUTES} to ${MAX_MINUTES}) or at (local time of this computer, "YYYY-MM-DDTHH:MM", ${PARADIS_BOT_ONCE_MIN_DELAY_MINUTES} minutes to ${PARADIS_BOT_ONCE_MAX_DELAY_DAYS} days ahead; prefer minutes_from_now when you are not sure of the time, and check "now" and "utc_offset" in the result). At most ${PARADIS_BOT_ONCE_MAX_PENDING_PER_BOT} timers wait at a time. If the computer was asleep at that time, it runs when it wakes up (within 12 hours). Your owner can see, change and remove it in your settings tab.`,
	inputSchema: {
		type: 'object',
		properties: {
			request: { type: 'string', maxLength: PARADIS_BOT_TASK_MAX_PROMPT_LENGTH, description: 'What to do or say at that time, in your owner\'s words (for a reminder: what to remind them of).' },
			minutes_from_now: { type: 'integer', minimum: PARADIS_BOT_ONCE_MIN_DELAY_MINUTES, maximum: MAX_MINUTES },
			at: { type: 'string', maxLength: 40, description: 'Local date and time, "YYYY-MM-DDTHH:MM".' },
			name: { type: 'string', maxLength: PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH, description: 'Short name shown in the list and the notification.' },
		},
		required: ['request'],
		additionalProperties: false,
	},
	annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export const PARADIS_BOT_SCHEDULE_ONCE_INSTRUCTIONS = 'Bot timer (bot_schedule_once): when your owner asks you to do or tell them something later, set a one-time timer instead of waiting; the run that happens then can only use the web.';

/** 道具の引数を読んだ形。 */
export interface IParadisBotScheduleOnceArgs {
	readonly request: string;
	readonly name: string;
	/** 走らせる時刻（エポックミリ秒）。 */
	readonly at: number;
}

/**
 * `YYYY-MM-DDTHH:MM`（秒は任意）をローカル時刻として読む。タイムゾーンの付いた形（`Z`・`+09:00`）も受ける。
 * 読めない・存在しない日付（2 月 30 日など）は undefined。
 */
export function paradisParseBotLocalTime(value: string): number | undefined {
	const match = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[T ](?<hour>\d{2}):(?<minute>\d{2})(?::\d{2}(?:\.\d+)?)?(?<zone>Z|[+-]\d{2}:\d{2})?$/.exec(value.trim());
	if (!match?.groups) {
		return undefined;
	}
	const { year, month, day, hour, minute, zone } = match.groups;
	if (zone !== undefined) {
		const time = Date.parse(value.trim());
		return Number.isFinite(time) ? time : undefined;
	}
	const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
	if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 || date.getDate() !== Number(day) || date.getHours() !== Number(hour) || date.getMinutes() !== Number(minute)) {
		return undefined;
	}
	return date.getTime();
}

/** 引数を確かめる。時刻の幅（今から 5 分〜30 日）は定期実行のサービスが見る。 */
export function paradisParseBotScheduleOnceArgs(args: unknown, now: number): { readonly ok: true; readonly value: IParadisBotScheduleOnceArgs } | { readonly ok: false; readonly message: string } {
	const input = isPlainRecord(args) ? args : undefined;
	if (input === undefined || typeof input.request !== 'string' || input.request.trim().length === 0) {
		return { ok: false, message: 'Give "request": what to do or say at that time.' };
	}
	if (input.request.length > PARADIS_BOT_TASK_MAX_PROMPT_LENGTH) {
		return { ok: false, message: `"request" is longer than ${PARADIS_BOT_TASK_MAX_PROMPT_LENGTH} characters.` };
	}
	if (input.name !== undefined && (typeof input.name !== 'string' || input.name.length > PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH)) {
		return { ok: false, message: `"name" must be a string of at most ${PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH} characters.` };
	}
	const hasMinutes = input.minutes_from_now !== undefined;
	const hasAt = input.at !== undefined;
	if (hasMinutes === hasAt) {
		return { ok: false, message: 'Give exactly one of "minutes_from_now" and "at".' };
	}
	let at: number | undefined;
	if (hasMinutes) {
		const minutes = input.minutes_from_now;
		if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < PARADIS_BOT_ONCE_MIN_DELAY_MINUTES || minutes > MAX_MINUTES) {
			return { ok: false, message: `"minutes_from_now" must be a whole number from ${PARADIS_BOT_ONCE_MIN_DELAY_MINUTES} to ${MAX_MINUTES}.` };
		}
		at = now + minutes * 60_000;
	} else {
		at = typeof input.at === 'string' ? paradisParseBotLocalTime(input.at) : undefined;
		if (at === undefined) {
			return { ok: false, message: '"at" must be a local date and time like "2026-12-01T14:30".' };
		}
	}
	return { ok: true, value: { request: input.request, name: typeof input.name === 'string' ? input.name : '', at } };
}
