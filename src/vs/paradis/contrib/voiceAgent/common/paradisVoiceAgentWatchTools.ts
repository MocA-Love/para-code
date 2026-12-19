/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの見張りの道具（「終わったら教えて」「30 分後に教えて」「今何を見張ってる？」「さっきのはもういい」）。
// 道具は Para Code の中だけで動き（見張りの台帳、watches）、LLM の会社へ出るのは結果の文だけ。ここは宣言と引数の読み方。
// 見張るペインはターミナルの ID（list_terminals の `id`）で受け、ペインのトークン（秘密）は窓の側で引く。

import type { IParadisWatch, IParadisWatchRequest, ParadisWatchAgentEnd, ParadisWatchRejection } from '../../watches/common/paradisWatches.js';
import { PARADIS_WATCH_AGENT_ENDS_DEFAULT } from '../../watches/common/paradisWatches.js';
import type { IParadisVoiceAgentToolDeclaration } from './paradisVoiceAgentLlm.js';

export const PARADIS_VOICE_AGENT_WATCH_TERMINAL_TOOL = 'watch_terminal';
export const PARADIS_VOICE_AGENT_REMIND_TOOL = 'remind_me';
export const PARADIS_VOICE_AGENT_LIST_WATCHES_TOOL = 'list_watches';
export const PARADIS_VOICE_AGENT_CANCEL_WATCH_TOOL = 'cancel_watch';

export const PARADIS_VOICE_AGENT_WATCH_TOOLS: readonly IParadisVoiceAgentToolDeclaration[] = [
	{
		name: PARADIS_VOICE_AGENT_WATCH_TERMINAL_TOOL,
		description: 'Tell the user later when the agent in a terminal finishes, stops, or starts waiting for an approval or an answer. Keeps watching after this conversation ends (up to 24 hours). Get the terminal id from list_terminals first; if more than one terminal could be meant, ask the user which one instead of guessing.',
		inputSchema: {
			type: 'object',
			properties: {
				terminal: { type: 'string', description: 'The terminal id from list_terminals.' },
				label: { type: 'string', description: 'How to name it when telling the user, in the user\'s language, e.g. "release-184 の Claude Code". Never a pronoun.' },
				until: { type: 'array', items: { type: 'string', enum: [...PARADIS_WATCH_AGENT_ENDS_DEFAULT] }, description: 'Which changes to report. Default: all of them.' },
				note: { type: 'string', description: 'Optional short note to add when telling the user.' },
			},
			required: ['terminal', 'label'],
		},
	},
	{
		name: PARADIS_VOICE_AGENT_REMIND_TOOL,
		description: 'Remind the user after some minutes (at least 1, at most 7 days). Keeps going after this conversation ends.',
		inputSchema: {
			type: 'object',
			properties: {
				minutes: { type: 'number', description: 'Minutes from now.' },
				about: { type: 'string', description: 'What it is about, in the user\'s language, e.g. "会議". Read out as "〇〇の時間です".' },
			},
			required: ['minutes', 'about'],
		},
	},
	{
		name: PARADIS_VOICE_AGENT_LIST_WATCHES_TOOL,
		description: 'List what the voice agent is currently watching or will remind the user about, with ids for cancel_watch.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: PARADIS_VOICE_AGENT_CANCEL_WATCH_TOOL,
		description: 'Stop one watch or reminder. Get the id from list_watches; if more than one could be meant, ask the user.',
		inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The id from list_watches.' } }, required: ['id'] },
	},
];

const PARADIS_VOICE_AGENT_WATCH_ENDS_SET: ReadonlySet<string> = new Set(PARADIS_WATCH_AGENT_ENDS_DEFAULT);

export const PARADIS_VOICE_AGENT_WATCH_TOOL_NAMES: ReadonlySet<string> = new Set(PARADIS_VOICE_AGENT_WATCH_TOOLS.map(tool => tool.name));

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** watch_terminal の引数。ペインのトークンは呼ぶ側が `terminal` から引いて渡す。 */
export function paradisVoiceAgentWatchTerminalArgs(args: unknown): { readonly terminal: string; readonly label: string; readonly ends: readonly ParadisWatchAgentEnd[]; readonly note?: string } | string {
	const raw = record(args);
	if (typeof raw.terminal !== 'string' || !raw.terminal.trim()) {
		return 'terminal is required (the id from list_terminals).';
	}
	if (typeof raw.label !== 'string' || !raw.label.trim()) {
		return 'label is required.';
	}
	const ends = Array.isArray(raw.until) ? raw.until.filter((end): end is ParadisWatchAgentEnd => typeof end === 'string' && PARADIS_VOICE_AGENT_WATCH_ENDS_SET.has(end)) : [];
	return { terminal: raw.terminal.trim(), label: raw.label.trim(), ends: ends.length ? ends : PARADIS_WATCH_AGENT_ENDS_DEFAULT, ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note.trim() } : {}) };
}

/** remind_me の引数から、見張りの要求を作る。 */
export function paradisVoiceAgentRemindRequest(args: unknown, now: number): IParadisWatchRequest | string {
	const raw = record(args);
	const minutes = typeof raw.minutes === 'number' ? raw.minutes : Number(raw.minutes);
	if (!Number.isFinite(minutes) || minutes <= 0) {
		return 'minutes must be a positive number.';
	}
	if (typeof raw.about !== 'string' || !raw.about.trim()) {
		return 'about is required.';
	}
	return { origin: 'voice', label: raw.about.trim(), trigger: { kind: 'time', at: now + Math.round(minutes * 60_000) }, action: { kind: 'notify' } };
}

/** 台帳が断った理由を、LLM に返す文にする。 */
export function paradisVoiceAgentWatchRejectionText(rejection: ParadisWatchRejection): string {
	switch (rejection) {
		case 'tooMany': return 'Too many watches are active (20). Ask the user to cancel one first.';
		case 'tooSoon': return 'The time is too soon. Reminders must be at least 1 minute from now.';
		case 'tooLate': return 'The time is too far. Reminders can be at most 7 days from now.';
		case 'invalid': return 'The watch could not be created.';
	}
}

/** 台帳の見張りを、LLM に返す形にする（ペインのトークンは出さない）。 */
export function paradisVoiceAgentWatchSummary(watch: IParadisWatch, now: number): object {
	return watch.trigger.kind === 'time'
		? { id: watch.id, kind: 'reminder', about: watch.label, in_minutes: Math.max(0, Math.round((watch.trigger.at - now) / 60_000)) }
		: { id: watch.id, kind: 'terminal', label: watch.label, until: watch.trigger.ends, expires_in_hours: Math.max(0, Math.round((watch.expiresAt - now) / 3_600_000)) };
}
