/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントの承認・質問に声で答える道具（人の段、human）。受信箱・スマホと同じ「人が答えるもの」の台帳
// （humanAsk）を読み、答えも台帳へ渡す（届けるのは台帳の持ち主。古い・別の場所が答えている最中なら断られる）。
// 答える前は、台帳の中身から Para Code が作った文を読み上げ、窓の「許可」か、押して話すで「はい」と言ったときだけ行う。
// ここは宣言と、台帳の 1 件を LLM に見せる形・答えの読み方・読み上げる文だけ。

import { localize } from '../../../../nls.js';
import { IParadisHumanAskEntry, ParadisHumanAskAnswer } from '../../humanAsk/common/paradisHumanAsk.js';
import type { IParadisVoiceAgentToolDeclaration } from './paradisVoiceAgentLlm.js';

export const PARADIS_VOICE_AGENT_LIST_REQUESTS_TOOL = 'list_agent_requests';
export const PARADIS_VOICE_AGENT_ANSWER_REQUEST_TOOL = 'answer_agent_request';

export const PARADIS_VOICE_AGENT_ASK_TOOLS: readonly IParadisVoiceAgentToolDeclaration[] = [
	{
		name: PARADIS_VOICE_AGENT_LIST_REQUESTS_TOOL,
		description: 'List what agents are waiting for from the user right now: permission requests (allow or deny) and questions with options. Each has a key for answer_agent_request.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: PARADIS_VOICE_AGENT_ANSWER_REQUEST_TOOL,
		description: 'Answer one waiting request from list_agent_requests. For a permission pass action "yes" or "no" (or another action id it lists). For a question pass answers with the option ids, or text where free text is allowed. Para Code reads the answer back and the user confirms it with the window button or by saying yes while holding the talk key, so call this directly; if the user declines, do not retry.',
		inputSchema: {
			type: 'object',
			properties: {
				key: { type: 'string', description: 'The key from list_agent_requests.' },
				action: { type: 'string', description: 'For a permission: an action id, usually "yes" or "no".' },
				answers: {
					type: 'array',
					description: 'For a question: one item per question.',
					items: {
						type: 'object',
						properties: {
							question: { type: 'string', description: 'The question id.' },
							options: { type: 'array', items: { type: 'string' }, description: 'Chosen option ids.' },
							text: { type: 'string', description: 'Free text, only where allowed.' },
						},
						required: ['question'],
					},
				},
			},
			required: ['key'],
		},
	},
];

export const PARADIS_VOICE_AGENT_ASK_TOOL_NAMES: ReadonlySet<string> = new Set(PARADIS_VOICE_AGENT_ASK_TOOLS.map(tool => tool.name));

/** 声から答えられる待ち（ペインのエージェントの承認・質問で、まだ待っていて、ほかの場所が届けている最中でないもの）。 */
export function paradisVoiceAgentAnswerableRequests(entries: readonly IParadisHumanAskEntry[]): IParadisHumanAskEntry[] {
	return entries.filter(entry => entry.source === 'pane' && entry.state === 'waiting' && !entry.pending && !entry.foldedInto && (entry.kind === 'permission' || entry.kind === 'question') && (entry.questions.length > 0 || entry.actions.length > 0));
}

/** LLM に見せる 1 件。`preface`（コマンドや道具の中身）は、画面の文字を送ってよいときだけ載せる。 */
export function paradisVoiceAgentRequestSummary(entry: IParadisHumanAskEntry, includePreface: boolean): object {
	return {
		key: entry.key,
		kind: entry.kind,
		from: entry.from.detail ? `${entry.from.title} / ${entry.from.detail}` : entry.from.title,
		...(includePreface && entry.preface ? { what: entry.preface } : {}),
		...(entry.actions.length ? { actions: entry.actions.map(action => ({ id: action.id, label: action.label })) } : {}),
		...(entry.questions.length ? {
			questions: entry.questions.map(question => ({
				id: question.id,
				text: question.text,
				options: question.options.map(option => ({ id: option.id, label: option.label })),
				...(question.allowText ? { free_text: true } : {}),
				...(question.multiSelect ? { multiple: true } : {}),
			})),
		} : {}),
	};
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** 引数を台帳の答えにする。台帳の 1 件と合わなければ、LLM へ返す理由の文。 */
export function paradisVoiceAgentRequestAnswer(entry: IParadisHumanAskEntry, args: unknown): ParadisHumanAskAnswer | string {
	const raw = record(args);
	if (entry.actions.length > 0) {
		const action = typeof raw.action === 'string' ? entry.actions.find(candidate => candidate.id === raw.action) : undefined;
		return action ? { type: 'action', actionId: action.id } : `Pass action as one of: ${entry.actions.map(candidate => candidate.id).join(', ')}.`;
	}
	const given = Array.isArray(raw.answers) ? raw.answers.map(record) : [];
	const answers: { questionId: string; optionIds?: string[]; text?: string }[] = [];
	for (const question of entry.questions) {
		const item = given.find(candidate => candidate.question === question.id);
		if (!item) {
			return `Answer every question (missing question ${question.id}).`;
		}
		const optionIds = Array.isArray(item.options) ? item.options.filter((id): id is string => typeof id === 'string') : [];
		if (optionIds.some(id => !question.options.some(option => option.id === id)) || (!question.multiSelect && optionIds.length > 1)) {
			return `Question ${question.id} takes ${question.multiSelect ? 'option ids' : 'one option id'} from: ${question.options.map(option => option.id).join(', ')}.`;
		}
		const text = typeof item.text === 'string' && item.text.trim() ? item.text.trim() : undefined;
		if (text && !question.allowText) {
			return `Question ${question.id} does not take free text.`;
		}
		if (!optionIds.length && !text) {
			return `Question ${question.id} needs an option${question.allowText ? ' or text' : ''}.`;
		}
		answers.push({ questionId: question.id, ...(optionIds.length ? { optionIds } : {}), ...(text ? { text } : {}) });
	}
	return { type: 'answers', answers };
}

/** 答える前に読み上げる文（台帳の中身から作る。LLM の言い換えは使わない）。 */
export function paradisVoiceAgentRestateAnswer(entry: IParadisHumanAskEntry, answer: ParadisHumanAskAnswer): string {
	const who = entry.from.detail ? `${entry.from.title}（${entry.from.detail}）` : entry.from.title;
	if (answer.type === 'action') {
		const label = entry.actions.find(action => action.id === answer.actionId)?.label ?? answer.actionId;
		return entry.preface
			? localize('paradis.voiceAgent.ask.restateAction', "{0} の「{1}」に「{2}」と答えます", who, entry.preface, label)
			: localize('paradis.voiceAgent.ask.restateActionNoPreface', "{0} の承認に「{1}」と答えます", who, label);
	}
	if (answer.type === 'answers') {
		const parts = answer.answers.map(item => {
			const question = entry.questions.find(candidate => candidate.id === item.questionId);
			const chosen = [
				...(item.optionIds ?? []).map(id => question?.options.find(option => option.id === id)?.label ?? id),
				...(item.text ? [item.text] : []),
			].join('、');
			return localize('paradis.voiceAgent.ask.restateQuestion', "「{0}」に「{1}」", question?.text ?? item.questionId, chosen);
		});
		return localize('paradis.voiceAgent.ask.restateAnswers', "{0} の質問の {1} と答えます", who, parts.join('、'));
	}
	return localize('paradis.voiceAgent.ask.restateSkip', "{0} の質問を飛ばします", who);
}
