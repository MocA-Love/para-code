/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentModel, paradisVoiceAgentOverBudget, paradisVoiceAgentReadMonthlyUsage } from '../../common/paradisVoiceAgent.js';
import {
	paradisVoiceAgentLlmCostUsd,
	paradisVoiceAgentLlmFailure,
	paradisVoiceAgentLlmKeyHeaders,
	paradisVoiceAgentLlmReply,
	paradisVoiceAgentLlmRequest,
	paradisVoiceAgentRecentTurns,
} from '../../common/paradisVoiceAgentLlm.js';

suite('paradisVoiceAgentLlm', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const turns = [{ role: 'user', text: '止まってるのは？' }, { role: 'assistant', text: '2 つです。' }, { role: 'user', text: 'ありがとう' }] as const;

	test('builds one request per provider with the model, the effort and the conversation, and keeps the key out of it', () => {
		const requests = (['anthropic', 'gemini', 'openai'] as const).map(provider => {
			const request = paradisVoiceAgentLlmRequest(provider, paradisVoiceAgentModel(provider, undefined), 'low', turns, { system: 'SYSTEM' });
			return { url: request.url, headers: request.headers, body: JSON.parse(request.body) };
		});
		assert.deepStrictEqual(requests, [
			{
				url: 'https://api.anthropic.com/v1/messages',
				headers: { 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-dangerous-direct-browser-access': 'true' },
				body: { model: 'claude-haiku-5-5', max_tokens: 800, system: 'SYSTEM', output_config: { effort: 'low' }, messages: [{ role: 'user', content: '止まってるのは？' }, { role: 'assistant', content: '2 つです。' }, { role: 'user', content: 'ありがとう' }] },
			},
			{
				url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
				headers: { 'content-type': 'application/json' },
				body: {
					systemInstruction: { parts: [{ text: 'SYSTEM' }] },
					contents: [{ role: 'user', parts: [{ text: '止まってるのは？' }] }, { role: 'model', parts: [{ text: '2 つです。' }] }, { role: 'user', parts: [{ text: 'ありがとう' }] }],
					generationConfig: { thinkingConfig: { thinkingLevel: 'low' }, maxOutputTokens: 800 },
				},
			},
			{
				url: 'https://api.openai.com/v1/responses',
				headers: { 'content-type': 'application/json' },
				body: { model: 'gpt-6-luna', instructions: 'SYSTEM', input: [{ role: 'user', content: '止まってるのは？' }, { role: 'assistant', content: '2 つです。' }, { role: 'user', content: 'ありがとう' }], reasoning: { effort: 'low' }, max_output_tokens: 800 },
			},
		]);
		assert.deepStrictEqual([paradisVoiceAgentLlmKeyHeaders('anthropic', 'k'), paradisVoiceAgentLlmKeyHeaders('gemini', 'k'), paradisVoiceAgentLlmKeyHeaders('openai', 'k')],
			[{ 'x-api-key': 'k' }, { 'x-goog-api-key': 'k' }, { 'Authorization': 'Bearer k' }]);
	});

	test('reads the text and the billed tokens of each provider, skips thoughts, and reports refusals', () => {
		assert.deepStrictEqual([
			paradisVoiceAgentLlmReply('anthropic', JSON.stringify({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: ' 2 つです。 ' }], stop_reason: 'end_turn', usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 30 } })),
			paradisVoiceAgentLlmReply('anthropic', JSON.stringify({ content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 } })),
			paradisVoiceAgentLlmReply('gemini', JSON.stringify({ candidates: [{ content: { parts: [{ text: '考え', thought: true }, { text: 'はい。' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5, thoughtsTokenCount: 7 } })),
			paradisVoiceAgentLlmReply('openai', JSON.stringify({ output: [{ type: 'reasoning', content: [] }, { type: 'message', content: [{ type: 'output_text', text: 'どうぞ。' }] }], usage: { input_tokens: 40, output_tokens: 9 } })),
			paradisVoiceAgentLlmReply('openai', 'not json'),
			paradisVoiceAgentLlmReply('gemini', JSON.stringify({ candidates: [{ content: { parts: [] } }] })),
		], [
			{ kind: 'text', text: '2 つです。', inputTokens: 120, outputTokens: 30 },
			{ kind: 'refused', inputTokens: 10, outputTokens: 0 },
			{ kind: 'text', text: 'はい。', inputTokens: 50, outputTokens: 12 },
			{ kind: 'text', text: 'どうぞ。', inputTokens: 40, outputTokens: 9 },
			{ kind: 'unreadable' },
			{ kind: 'unreadable' },
		]);
	});

	test('names the failure, prices the reply and keeps the recent turns starting from the user', () => {
		const haiku = paradisVoiceAgentModel('anthropic', 'claude-haiku-5-5');
		assert.deepStrictEqual({
			failures: [paradisVoiceAgentLlmFailure(401, ''), paradisVoiceAgentLlmFailure(400, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}'), paradisVoiceAgentLlmFailure(400, '{}'), paradisVoiceAgentLlmFailure(429, ''), paradisVoiceAgentLlmFailure(503, ''), paradisVoiceAgentLlmFailure(undefined, undefined)],
			cost: paradisVoiceAgentLlmCostUsd(haiku, 1_000_000, 200_000),
			recent: paradisVoiceAgentRecentTurns(turns, 2).map(turn => turn.text),
		}, {
			failures: ['invalidKey', 'invalidKey', 'request', 'limited', 'server', 'network'],
			cost: 0.2,
			recent: ['ありがとう'],
		});
	});

	test('counts the monthly usage from zero in a new month and stops at the budget', () => {
		const december = new Date(2026, 11, 20);
		const january = new Date(2027, 0, 2);
		const stored = JSON.stringify({ month: '2026-12', usd: 19.5 });
		assert.deepStrictEqual([
			paradisVoiceAgentReadMonthlyUsage(stored, december),
			paradisVoiceAgentReadMonthlyUsage(stored, january),
			paradisVoiceAgentReadMonthlyUsage('broken', december),
			paradisVoiceAgentOverBudget({ month: '2026-12', usd: 20 }, 20),
			paradisVoiceAgentOverBudget({ month: '2026-12', usd: 19.99 }, 20),
			paradisVoiceAgentOverBudget({ month: '2026-12', usd: 500 }, 0),
		], [{ month: '2026-12', usd: 19.5 }, { month: '2027-01', usd: 0 }, { month: '2026-12', usd: 0 }, true, false, false]);
	});

	test('declares the tools, reads the calls, and sends each provider\'s own reply back with the results', () => {
		const tools = [{ name: 'list_terminals', description: 'List terminals', inputSchema: { type: 'object', properties: {} } }];
		const replies = {
			anthropic: { content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 2 } },
			gemini: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'list_terminals', args: {} }, thoughtSignature: 't' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } },
			openai: { output: [{ type: 'reasoning', id: 'rs_1', summary: [] }, { type: 'function_call', call_id: 'call_1', name: 'list_terminals', arguments: '{}' }], usage: { input_tokens: 10, output_tokens: 2 } },
		};
		const out = (['anthropic', 'gemini', 'openai'] as const).map(provider => {
			const reply = paradisVoiceAgentLlmReply(provider, JSON.stringify(replies[provider]));
			assert.ok(reply.kind === 'tools');
			const request = paradisVoiceAgentLlmRequest(provider, paradisVoiceAgentModel(provider, undefined), 'low', [turns[0]], {
				system: 'SYSTEM', tools, rounds: [{ raw: reply.raw, results: reply.calls.map(call => ({ id: call.id, name: call.name, text: '[]', isError: false })) }],
			});
			const body = JSON.parse(request.body);
			return { calls: reply.calls, tools: body.tools, history: body.messages ?? body.contents ?? body.input };
		});
		assert.deepStrictEqual(out, [
			{
				calls: [{ id: 'toolu_1', name: 'list_terminals', arguments: {} }],
				tools: [{ name: 'list_terminals', description: 'List terminals', input_schema: { type: 'object', properties: {} } }],
				history: [
					{ role: 'user', content: '止まってるのは？' },
					{ role: 'assistant', content: replies.anthropic.content },
					{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[]' }] },
				],
			},
			{
				calls: [{ id: 'list_terminals-0', name: 'list_terminals', arguments: {} }],
				tools: [{ functionDeclarations: [{ name: 'list_terminals', description: 'List terminals', parametersJsonSchema: { type: 'object', properties: {} } }] }],
				history: [
					{ role: 'user', parts: [{ text: '止まってるのは？' }] },
					{ role: 'model', parts: replies.gemini.candidates[0].content.parts },
					{ role: 'user', parts: [{ functionResponse: { id: 'list_terminals-0', name: 'list_terminals', response: { output: '[]' } } }] },
				],
			},
			{
				calls: [{ id: 'call_1', name: 'list_terminals', arguments: {} }],
				tools: [{ type: 'function', name: 'list_terminals', description: 'List terminals', parameters: { type: 'object', properties: {} } }],
				history: [
					{ role: 'user', content: '止まってるのは？' },
					...replies.openai.output,
					{ type: 'function_call_output', call_id: 'call_1', output: '[]' },
				],
			},
		]);
	});
});
