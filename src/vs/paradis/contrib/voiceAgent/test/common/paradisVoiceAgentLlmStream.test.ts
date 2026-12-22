/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAnthropicStreamAccumulator, paradisEstimateTokens, ParadisGeminiStreamAccumulator, ParadisOpenAiStreamAccumulator, ParadisSseReader, ParadisVoiceAgentSpeechGate } from '../../common/paradisVoiceAgentLlmStream.js';
import { paradisVoiceAgentLlmReply } from '../../common/paradisVoiceAgentLlm.js';

/** Messages API のストリーミングの見本（考えた跡・文字・道具の呼び出し）。 */
function sse(events: readonly object[]): string {
	return events.map(event => `event: ${(event as { type: string }).type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('');
}

const TOOL_TURN = sse([
	{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 50 } } },
	{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
	{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '一覧を' } },
	{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '見る' } },
	{ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
	{ type: 'content_block_stop', index: 0 },
	{ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
	{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '見てみます。' } },
	{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ターミナルは三つで' } },
	{ type: 'content_block_stop', index: 1 },
	{ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} } },
	{ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"include_' } },
	{ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'idle": true}' } },
	{ type: 'content_block_stop', index: 2 },
	{ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 40 } },
	{ type: 'message_stop' },
]);

suite('Paradis voice agent: streaming replies', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('rebuilds the same message as a non-streaming reply, from chunks split anywhere, and passes the text and the tool start on', () => {
		const heard: string[] = [];
		const accumulator = new ParadisAnthropicStreamAccumulator({ text: delta => heard.push(delta), toolStart: () => heard.push('<tool>') });
		const reader = new ParadisSseReader();
		// 7 文字ずつに割って渡す（行の途中・\r と \n の間でも割れる）
		for (let i = 0; i < TOOL_TURN.length; i += 7) {
			for (const event of reader.push(TOOL_TURN.slice(i, i + 7))) {
				accumulator.accept(event);
			}
		}
		const result = accumulator.result();
		assert.deepStrictEqual({
			heard,
			result,
			reply: result.kind === 'message' ? paradisVoiceAgentLlmReply('anthropic', JSON.stringify(result.message)) : undefined,
		}, {
			heard: ['見てみます。', 'ターミナルは三つで', '<tool>'],
			result: {
				kind: 'message', message: {
					id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'tool_use', stop_sequence: null,
					usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 50 },
					content: [
						{ type: 'thinking', thinking: '一覧を見る', signature: 'sig-1' },
						{ type: 'text', text: '見てみます。ターミナルは三つで' },
						{ type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: { include_idle: true } },
					],
				},
			},
			reply: {
				kind: 'tools',
				calls: [{ id: 'toolu_1', name: 'list_terminals', arguments: { include_idle: true } }],
				raw: [
					{ type: 'thinking', thinking: '一覧を見る', signature: 'sig-1' },
					{ type: 'text', text: '見てみます。ターミナルは三つで' },
					{ type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: { include_idle: true } },
				],
				text: '見てみます。ターミナルは三つで',
				inputTokens: 150,
				outputTokens: 40,
			},
		});
	});

	test('reports a failure in the middle of the stream, and a stream that stops before message_stop', () => {
		const failing = new ParadisAnthropicStreamAccumulator({ text: () => { }, toolStart: () => { } });
		const cut = new ParadisAnthropicStreamAccumulator({ text: () => { }, toolStart: () => { } });
		const reader = new ParadisSseReader();
		for (const event of reader.push(sse([{ type: 'message_start', message: { content: [], usage: {} } }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]))) {
			failing.accept(event);
		}
		for (const event of new ParadisSseReader().push(sse([{ type: 'message_start', message: { content: [], usage: {} } }]))) {
			cut.accept(event);
		}
		assert.deepStrictEqual([failing.result(), cut.result()], [
			{ kind: 'error', body: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' },
			{ kind: 'incomplete' },
		]);
	});

	test('reads only a short first sentence before a tool, drops the rest at the tool, and reads a long or finished reply', () => {
		const said: string[] = [];
		const gate = new ParadisVoiceAgentSpeechGate(text => said.push(text));
		// 1 往復目: 短い最初の 1 文はすぐ読む。続きは溜め、道具で捨てる
		gate.startRound();
		gate.text('見てみます。');
		gate.text('ターミナルは三つで');
		const dropped = gate.toolStart();
		// 2 往復目: 道具の後の返事。短くても、道具を呼ばずに終わったら読む
		gate.startRound();
		gate.text('三つです。');
		const beforeRelease = [...said];
		gate.release();
		// 長い返事は溜めずに読み始める
		const long: string[] = [];
		const longGate = new ParadisVoiceAgentSpeechGate(text => long.push(text));
		longGate.startRound();
		// 最初の 1 文が長い（24 文字以上）ので、すぐには読まない。溜めた分が 60 文字を超えたら読み始める
		longGate.text('このご質問については、全体の流れを先に説明してから、細かいところを順番に見ていきます。');
		const longBefore = [...long];
		longGate.text('まず、ビルドの設定を確かめたところ、テストの段で時間がかかっているようでした。');
		longGate.text('続き');
		assert.deepStrictEqual({ said, dropped, beforeRelease, spoken: gate.spoken, longBefore, long }, {
			said: ['見てみます。', '三つです。'],
			dropped: 9,
			beforeRelease: ['見てみます。'],
			spoken: '見てみます。三つです。',
			longBefore: [],
			long: ['このご質問については、全体の流れを先に説明してから、細かいところを順番に見ていきます。まず、ビルドの設定を確かめたところ、テストの段で時間がかかっているようでした。', '続き'],
		});
	});

	test('counts the tokens so far: input from message_start, output from message_delta or an estimate from what arrived', () => {
		const start = { type: 'message_start', message: { content: [], usage: { input_tokens: 800, cache_creation_input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 1 } } };
		const text = [
			{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '三つです。ok fine' } },
		];
		const midway = new ParadisAnthropicStreamAccumulator({ text: () => { }, toolStart: () => { } });
		const counted = new ParadisAnthropicStreamAccumulator({ text: () => { }, toolStart: () => { } });
		for (const event of new ParadisSseReader().push(sse([start, ...text]))) {
			midway.accept(event);
		}
		for (const event of new ParadisSseReader().push(sse([start, ...text, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }]))) {
			counted.accept(event);
		}
		assert.deepStrictEqual({
			estimate: [paradisEstimateTokens('三つです。'), paradisEstimateTokens('ok fine'), paradisEstimateTokens('')],
			midway: midway.usageSoFar(),
			counted: counted.usageSoFar(),
			nothing: new ParadisAnthropicStreamAccumulator({ text: () => { }, toolStart: () => { } }).usageSoFar(),
		}, {
			estimate: [5, 2, 0],
			midway: { inputTokens: 950, outputTokens: 7 },
			counted: { inputTokens: 950, outputTokens: 12 },
			nothing: { inputTokens: 0, outputTokens: 0 },
		});
	});

	test('a \\r\\n split between two chunks, even one character at a time, does not cut an event in two', () => {
		const text = 'data: {"a":1}\r\n\r\ndata: {"b":"\u3042"}\r\n\r\n: comment\r\n\r\nevent: x\r\ndata: 2\r\n\r\n';
		const reader = new ParadisSseReader();
		const events = [];
		for (const char of text) {
			events.push(...reader.push(char));
		}
		assert.deepStrictEqual(events, [
			{ event: undefined, data: '{"a":1}' },
			{ event: undefined, data: '{"b":"\u3042"}' },
			{ event: 'x', data: '2' },
		]);
	});

	test('Gemini and OpenAI: counts the tokens so far from their usage, or estimates input from the request and output from the text', () => {
		const noop = { text: () => { }, toolStart: () => { } };
		const gemini = new ParadisGeminiStreamAccumulator(noop, 'abcdefgh');
		gemini.accept({ event: undefined, data: JSON.stringify({ candidates: [{ content: { parts: [{ text: '三つ' }] } }] }) });
		const geminiCounted = new ParadisGeminiStreamAccumulator(noop, '');
		geminiCounted.accept({ event: undefined, data: JSON.stringify({ candidates: [{ content: { parts: [{ text: '三つ' }] } }], usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 9, thoughtsTokenCount: 3 } }) });
		const openAi = new ParadisOpenAiStreamAccumulator(noop, 'abcdefgh');
		openAi.accept({ event: 'response.output_text.delta', data: JSON.stringify({ type: 'response.output_text.delta', delta: '三つ' }) });
		const failed = new ParadisOpenAiStreamAccumulator(noop, '');
		failed.accept({ event: 'response.failed', data: '{"type":"response.failed"}' });
		assert.deepStrictEqual({
			gemini: gemini.usageSoFar(),
			geminiCounted: geminiCounted.usageSoFar(),
			openAi: openAi.usageSoFar(),
			openAiResult: openAi.result(),
			failed: failed.result(),
		}, {
			gemini: { inputTokens: 2, outputTokens: 2 },
			geminiCounted: { inputTokens: 500, outputTokens: 12 },
			openAi: { inputTokens: 2, outputTokens: 2 },
			openAiResult: { kind: 'incomplete' },
			failed: { kind: 'error', body: '{"type":"response.failed"}' },
		});
	});
});
