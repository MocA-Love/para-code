/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの「文字の LLM」へ投げる要求の組み立てと、返事の読み方（3 社）。副作用の無い関数だけ。
// 形は試作（~/para-voice-proto、2026-12-20）で実際に通した要求に合わせた（Gemini は generateContent と
// thinkingConfig.thinkingLevel、Claude は Messages API と output_config.effort）。OpenAI は Responses API。
// 道具の呼び出しは後の PR で足す（この段は文字の往復だけ）。

import { IParadisVoiceAgentModel, PARADIS_ANTHROPIC_BROWSER_ACCESS_HEADER, ParadisVoiceAgentLlmProvider } from './paradisVoiceAgent.js';

/** 会話の 1 発言。`user` は利用者（声の書き起こしか文字の欄）、`assistant` は音声エージェント。 */
export interface IParadisVoiceAgentTurn {
	readonly role: 'user' | 'assistant';
	readonly text: string;
}

export interface IParadisVoiceAgentLlmRequest {
	readonly url: string;
	/** キーのヘッダーは含めない（呼ぶ側が {@link paradisVoiceAgentLlmKeyHeaders} で足す。ログや例外にキーを載せないため）。 */
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/** 返事 1 つ分の出力の上限（声で読むので短くてよい）。 */
const MAX_OUTPUT_TOKENS = 800;

/** 声で話す前提の決まり。後の PR で道具と段の説明を足す。 */
export const PARADIS_VOICE_AGENT_SYSTEM_PROMPT = [
	'You are the voice agent of Para Code, an editor where the user runs several coding agents (Claude Code, Codex and others) in terminals.',
	'The user talks to you by voice; your reply is read aloud. Answer in the language of the user (usually Japanese).',
	'Keep replies short: one to three sentences, no lists, no Markdown, no code blocks, no URLs read out character by character.',
	'You cannot see or operate the terminals yet in this version. If the user asks you to, say so briefly.',
].join('\n');

export function paradisVoiceAgentLlmKeyHeaders(provider: ParadisVoiceAgentLlmProvider, key: string): Record<string, string> {
	switch (provider) {
		case 'anthropic': return { 'x-api-key': key };
		case 'gemini': return { 'x-goog-api-key': key };
		case 'openai': return { 'Authorization': `Bearer ${key}` };
	}
}

/** 会話の続きから、その会社の要求を組み立てる。 */
export function paradisVoiceAgentLlmRequest(provider: ParadisVoiceAgentLlmProvider, model: IParadisVoiceAgentModel, effort: string, turns: readonly IParadisVoiceAgentTurn[], system = PARADIS_VOICE_AGENT_SYSTEM_PROMPT): IParadisVoiceAgentLlmRequest {
	switch (provider) {
		case 'anthropic':
			return {
				url: 'https://api.anthropic.com/v1/messages',
				headers: { 'anthropic-version': '2023-06-01', 'content-type': 'application/json', [PARADIS_ANTHROPIC_BROWSER_ACCESS_HEADER]: 'true' },
				body: JSON.stringify({
					model: model.id,
					max_tokens: MAX_OUTPUT_TOKENS,
					system,
					output_config: { effort },
					messages: turns.map(turn => ({ role: turn.role, content: turn.text })),
				}),
			};
		case 'gemini':
			return {
				url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.id)}:generateContent`,
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					systemInstruction: { parts: [{ text: system }] },
					contents: turns.map(turn => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] })),
					generationConfig: { thinkingConfig: { thinkingLevel: effort }, maxOutputTokens: MAX_OUTPUT_TOKENS },
				}),
			};
		case 'openai':
			return {
				url: 'https://api.openai.com/v1/responses',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					model: model.id,
					instructions: system,
					input: turns.map(turn => ({ role: turn.role, content: turn.text })),
					reasoning: { effort },
					max_output_tokens: MAX_OUTPUT_TOKENS,
				}),
			};
	}
}

/** 返事を読んだ結果。`usage` は課金されたトークン（考えた分は出力に含める）。 */
export type ParadisVoiceAgentLlmReply =
	| { readonly kind: 'text'; readonly text: string; readonly inputTokens: number; readonly outputTokens: number }
	/** 会社が断った（安全の判断など）。 */
	| { readonly kind: 'refused'; readonly inputTokens: number; readonly outputTokens: number }
	/** 読めない（形が違う・文字が無い）。 */
	| { readonly kind: 'unreadable' };

function num(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function asArray(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

/** 成功した応答（2xx）の本文を読む。 */
export function paradisVoiceAgentLlmReply(provider: ParadisVoiceAgentLlmProvider, body: string): ParadisVoiceAgentLlmReply {
	let json: Record<string, unknown> | undefined;
	try {
		json = asRecord(JSON.parse(body));
	} catch {
		return { kind: 'unreadable' };
	}
	if (!json) {
		return { kind: 'unreadable' };
	}
	let text = '';
	let inputTokens = 0;
	let outputTokens = 0;
	let refused = false;
	switch (provider) {
		case 'anthropic': {
			for (const block of asArray(json.content)) {
				const record = asRecord(block);
				if (record?.type === 'text' && typeof record.text === 'string') {
					text += record.text;
				}
			}
			const usage = asRecord(json.usage);
			inputTokens = num(usage?.input_tokens) + num(usage?.cache_creation_input_tokens) + num(usage?.cache_read_input_tokens);
			outputTokens = num(usage?.output_tokens);
			refused = json.stop_reason === 'refusal';
			break;
		}
		case 'gemini': {
			const candidate = asRecord(asArray(json.candidates)[0]);
			for (const part of asArray(asRecord(candidate?.content)?.parts)) {
				const record = asRecord(part);
				if (typeof record?.text === 'string' && record.thought !== true) {
					text += record.text;
				}
			}
			const usage = asRecord(json.usageMetadata);
			inputTokens = num(usage?.promptTokenCount);
			outputTokens = num(usage?.candidatesTokenCount) + num(usage?.thoughtsTokenCount);
			refused = candidate?.finishReason === 'SAFETY' || asRecord(json.promptFeedback)?.blockReason !== undefined;
			break;
		}
		case 'openai': {
			for (const item of asArray(json.output)) {
				for (const part of asArray(asRecord(item)?.content)) {
					const record = asRecord(part);
					if (record?.type === 'output_text' && typeof record.text === 'string') {
						text += record.text;
					}
					if (record?.type === 'refusal') {
						refused = true;
					}
				}
			}
			const usage = asRecord(json.usage);
			inputTokens = num(usage?.input_tokens);
			outputTokens = num(usage?.output_tokens);
			break;
		}
	}
	if (refused) {
		return { kind: 'refused', inputTokens, outputTokens };
	}
	text = text.trim();
	return text.length > 0 ? { kind: 'text', text, inputTokens, outputTokens } : { kind: 'unreadable' };
}

/** 失敗した応答の状態の番号から、利用者に出す理由の種類を決める。 */
export type ParadisVoiceAgentLlmFailure = 'invalidKey' | 'limited' | 'server' | 'request' | 'network';

export function paradisVoiceAgentLlmFailure(statusCode: number | undefined, body: string | undefined): ParadisVoiceAgentLlmFailure {
	if (statusCode === undefined) {
		return 'network';
	}
	if (statusCode === 401 || statusCode === 403 || (statusCode === 400 && body !== undefined && /API_KEY_INVALID|API key not valid/i.test(body))) {
		return 'invalidKey';
	}
	if (statusCode === 429) {
		return 'limited';
	}
	return statusCode >= 500 ? 'server' : 'request';
}

/** その返事の費用（米ドル）。モデルの表の単価から出す。 */
export function paradisVoiceAgentLlmCostUsd(model: IParadisVoiceAgentModel, inputTokens: number, outputTokens: number): number {
	return (inputTokens * model.inputUsdPerMTok + outputTokens * model.outputUsdPerMTok) / 1_000_000;
}

/** 会話の続きとして送る発言（古いものから捨てて、最後の `limit` 個だけにする。先頭は利用者の発言にする）。 */
export function paradisVoiceAgentRecentTurns(turns: readonly IParadisVoiceAgentTurn[], limit = 20): readonly IParadisVoiceAgentTurn[] {
	let recent = turns.slice(-limit);
	const firstUser = recent.findIndex(turn => turn.role === 'user');
	recent = firstUser < 0 ? [] : recent.slice(firstUser);
	return recent;
}
