/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの「文字の LLM」へ投げる要求の組み立てと、返事の読み方（3 社）。副作用の無い関数だけ。
// 形は試作（~/para-voice-proto、2026-12-20）で実際に通した要求に合わせた（Gemini は generateContent と
// thinkingConfig.thinkingLevel、Claude は Messages API と output_config.effort）。OpenAI は Responses API。
// 道具（読むだけの道具）の呼び出しも、3 社それぞれの形で組み立てて読む。道具を呼んだ回の返事は、考えた跡（Claude の
// thinking ブロック、Gemini の thoughtSignature、OpenAI の reasoning の項目）ごと、そのまま次の要求へ戻す（崩すと断られるため）。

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

/** LLM に渡す道具（MCP の tools/list の 1 件の形）。 */
export interface IParadisVoiceAgentToolDeclaration {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
}

/** LLM が呼んだ道具。`id` は会社がつけた呼び出しの ID（Gemini で無ければ名前と順番から作る）。 */
export interface IParadisVoiceAgentToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: unknown;
}

export interface IParadisVoiceAgentToolResult {
	readonly id: string;
	readonly name: string;
	readonly text: string;
	readonly isError: boolean;
}

/** 道具を呼んだ 1 回分。`raw` はその回の返事の会社の形のまま（次の要求へそのまま戻す）。 */
export interface IParadisVoiceAgentToolRound {
	readonly raw: unknown;
	readonly results: readonly IParadisVoiceAgentToolResult[];
}

export interface IParadisVoiceAgentLlmRequestOptions {
	readonly system?: string;
	readonly tools?: readonly IParadisVoiceAgentToolDeclaration[];
	readonly rounds?: readonly IParadisVoiceAgentToolRound[];
	/** 返事を流しながら受ける（SSE） */
	readonly stream?: boolean;
}

/** その会社の返事を流しながら受けて読めるか。 */
export function paradisVoiceAgentLlmCanStream(_provider: ParadisVoiceAgentLlmProvider): boolean {
	return true;
}

/** 返事 1 つ分の出力の上限（声で読むので短くてよい）。 */
const MAX_OUTPUT_TOKENS = 800;

/** 声で話す前提の決まり。後の PR で道具と段の説明を足す。 */
export const PARADIS_VOICE_AGENT_SYSTEM_PROMPT = [
	'You are the voice agent of Para Code, an editor where the user runs several coding agents (Claude Code, Codex and others) in terminals.',
	'The user talks to you by voice; your reply is read aloud. Answer in the language of the user (usually Japanese).',
	'Keep replies short: one to three sentences, no lists, no Markdown, no code blocks, no URLs read out character by character.',
	'You can look at Para Code with read-only tools: list_spaces (repositories and worktrees), list_terminals (terminals and the agents in them, with their state) and read_terminal (the screen of one terminal, when the user allows sending screen text).',
	'Use them when the question is about the user\'s spaces, terminals or agents; do not guess. Summarize what you found in plain words; never read out paths, IDs or long output.',
	'When the user asks to be told later ("tell me when it is done", "let me know if it asks something", "remind me in 30 minutes"), use watch_terminal or remind_me. These keep going after this conversation. Find the terminal with list_terminals; if "it" or "that one" could mean more than one terminal, ask which one before watching. Use list_watches and cancel_watch for "what are you watching" and "never mind that one".',
	'You can also create a space (create_space), start an agent with a task (launch_agent) and remove a space (remove_space). Para Code reads the action back to the user and waits for a yes before doing it, and removing a space always shows a dialog; so call the tool directly instead of asking for confirmation yourself. If the user declines, accept it and do not retry.',
	'To give an agent an instruction, use send_terminal_input with press_enter true on that agent\'s terminal; Para Code reads the whole text back and sends it only after the user says to send it. Keep the text exactly what the user wants the agent to read. To an agent\'s terminal, send_terminal_key only sends escape or ctrl_c, and only to stop an agent that is working (once per working turn); answer approvals and questions with answer_agent_request. Running a command in a plain shell (not an agent) needs the user\'s confirmation and must be one line of 80 characters or less; Para Code refuses longer ones.',
	'When an agent waits for the user (an approval or a question), list_agent_requests shows it and answer_agent_request answers it. Read the request out in plain words first if the user has not heard it; then pass exactly the option the user chose. Para Code reads the answer back and the user confirms it.',
].join('\n');

export function paradisVoiceAgentLlmKeyHeaders(provider: ParadisVoiceAgentLlmProvider, key: string): Record<string, string> {
	switch (provider) {
		case 'anthropic': return { 'x-api-key': key };
		case 'gemini': return { 'x-goog-api-key': key };
		case 'openai': return { 'Authorization': `Bearer ${key}` };
	}
}

/** 会話の続きから、その会社の要求を組み立てる。 */
export function paradisVoiceAgentLlmRequest(provider: ParadisVoiceAgentLlmProvider, model: IParadisVoiceAgentModel, effort: string, turns: readonly IParadisVoiceAgentTurn[], options: IParadisVoiceAgentLlmRequestOptions = {}): IParadisVoiceAgentLlmRequest {
	const system = options.system ?? PARADIS_VOICE_AGENT_SYSTEM_PROMPT;
	const tools = options.tools ?? [];
	const rounds = options.rounds ?? [];
	switch (provider) {
		case 'anthropic': {
			const messages: unknown[] = turns.map(turn => ({ role: turn.role, content: turn.text }));
			for (const round of rounds) {
				messages.push({ role: 'assistant', content: round.raw });
				messages.push({ role: 'user', content: round.results.map(result => ({ type: 'tool_result', tool_use_id: result.id, content: result.text, ...(result.isError ? { is_error: true } : {}) })) });
			}
			return {
				url: 'https://api.anthropic.com/v1/messages',
				headers: { 'anthropic-version': '2023-06-01', 'content-type': 'application/json', [PARADIS_ANTHROPIC_BROWSER_ACCESS_HEADER]: 'true' },
				body: JSON.stringify({
					model: model.id,
					max_tokens: MAX_OUTPUT_TOKENS,
					system,
					output_config: { effort },
					...(tools.length ? { tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })) } : {}),
					messages,
					...(options.stream ? { stream: true } : {}),
				}),
			};
		}
		case 'gemini': {
			const contents: unknown[] = turns.map(turn => ({ role: turn.role === 'assistant' ? 'model' : 'user', parts: [{ text: turn.text }] }));
			for (const round of rounds) {
				contents.push({ role: 'model', parts: round.raw });
				contents.push({ role: 'user', parts: round.results.map(result => ({ functionResponse: { id: result.id, name: result.name, response: result.isError ? { error: result.text } : { output: result.text } } })) });
			}
			return {
				url: options.stream
					? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.id)}:streamGenerateContent?alt=sse`
					: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.id)}:generateContent`,
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					systemInstruction: { parts: [{ text: system }] },
					contents,
					...(tools.length ? { tools: [{ functionDeclarations: tools.map(tool => ({ name: tool.name, description: tool.description, parametersJsonSchema: tool.inputSchema })) }] } : {}),
					generationConfig: { thinkingConfig: { thinkingLevel: effort }, maxOutputTokens: MAX_OUTPUT_TOKENS },
				}),
			};
		}
		case 'openai': {
			const input: unknown[] = turns.map(turn => ({ role: turn.role, content: turn.text }));
			for (const round of rounds) {
				input.push(...asArray(round.raw));
				for (const result of round.results) {
					input.push({ type: 'function_call_output', call_id: result.id, output: result.text });
				}
			}
			return {
				url: 'https://api.openai.com/v1/responses',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					model: model.id,
					instructions: system,
					input,
					...(tools.length ? { tools: tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema })) } : {}),
					reasoning: { effort },
					max_output_tokens: MAX_OUTPUT_TOKENS,
					...(options.stream ? { stream: true } : {}),
				}),
			};
		}
	}
}

/** 返事を読んだ結果。`usage` は課金されたトークン（考えた分は出力に含める）。 */
export type ParadisVoiceAgentLlmReply =
	| { readonly kind: 'text'; readonly text: string; readonly inputTokens: number; readonly outputTokens: number }
	/** 道具を呼びたい。`raw` は次の要求へそのまま戻す返事の中身。`text` は呼ぶ前に言ったこと（無いことが多い） */
	| { readonly kind: 'tools'; readonly calls: readonly IParadisVoiceAgentToolCall[]; readonly raw: unknown; readonly text: string; readonly inputTokens: number; readonly outputTokens: number }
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
	const calls: IParadisVoiceAgentToolCall[] = [];
	let raw: unknown;
	switch (provider) {
		case 'anthropic': {
			for (const block of asArray(json.content)) {
				const record = asRecord(block);
				if (record?.type === 'text' && typeof record.text === 'string') {
					text += record.text;
				}
				if (record?.type === 'tool_use' && typeof record.id === 'string' && typeof record.name === 'string') {
					calls.push({ id: record.id, name: record.name, arguments: record.input ?? {} });
				}
			}
			raw = json.content;
			const usage = asRecord(json.usage);
			inputTokens = num(usage?.input_tokens) + num(usage?.cache_creation_input_tokens) + num(usage?.cache_read_input_tokens);
			outputTokens = num(usage?.output_tokens);
			refused = json.stop_reason === 'refusal';
			break;
		}
		case 'gemini': {
			const candidate = asRecord(asArray(json.candidates)[0]);
			const parts = asArray(asRecord(candidate?.content)?.parts);
			for (const part of parts) {
				const record = asRecord(part);
				if (typeof record?.text === 'string' && record.thought !== true) {
					text += record.text;
				}
				const call = asRecord(record?.functionCall);
				if (call && typeof call.name === 'string') {
					calls.push({ id: typeof call.id === 'string' ? call.id : `${call.name}-${calls.length}`, name: call.name, arguments: call.args ?? {} });
				}
			}
			raw = parts;
			const usage = asRecord(json.usageMetadata);
			inputTokens = num(usage?.promptTokenCount);
			outputTokens = num(usage?.candidatesTokenCount) + num(usage?.thoughtsTokenCount);
			refused = candidate?.finishReason === 'SAFETY' || asRecord(json.promptFeedback)?.blockReason !== undefined;
			break;
		}
		case 'openai': {
			for (const item of asArray(json.output)) {
				const record = asRecord(item);
				if (record?.type === 'function_call' && typeof record.call_id === 'string' && typeof record.name === 'string') {
					let args: unknown = {};
					try {
						args = typeof record.arguments === 'string' && record.arguments ? JSON.parse(record.arguments) : {};
					} catch {
						args = {};
					}
					calls.push({ id: record.call_id, name: record.name, arguments: args });
				}
				for (const part of asArray(record?.content)) {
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
			raw = json.output;
			break;
		}
	}
	if (refused) {
		return { kind: 'refused', inputTokens, outputTokens };
	}
	text = text.trim();
	if (calls.length > 0) {
		return { kind: 'tools', calls, raw, text, inputTokens, outputTokens };
	}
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
