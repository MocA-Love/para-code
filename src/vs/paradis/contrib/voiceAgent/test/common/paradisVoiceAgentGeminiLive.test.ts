/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentLiveCloseFailure, paradisVoiceAgentLiveCostUsd, paradisVoiceAgentLiveParse, paradisVoiceAgentLiveSchema } from '../../common/paradisVoiceAgentGeminiLive.js';

suite('Paradis voice agent: Gemini Live messages', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads one message into the events in the order they are handled, and ignores what it cannot read', () => {
		const message = JSON.stringify({
			usageMetadata: { promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1000 }, { modality: 'AUDIO', tokenCount: 200 }], responseTokensDetails: [{ modality: 'TEXT', tokenCount: 10 }, { modality: 'AUDIO', tokenCount: 100 }], thoughtsTokenCount: 50 },
			sessionResumptionUpdate: { newHandle: 'h' },
			toolCall: { functionCalls: [{ id: 'a', name: 'list_spaces', args: { query: 'x' } }, { name: 'read_terminal' }, { id: 'z' }] },
			serverContent: {
				inputTranscription: { text: 'こんにちは' },
				interrupted: true,
				modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }, { text: 'thought', thought: true }] },
				outputTranscription: { text: 'はい' },
				turnComplete: true,
			},
		});
		assert.deepStrictEqual({ parsed: paradisVoiceAgentLiveParse(message), broken: paradisVoiceAgentLiveParse('{'), array: paradisVoiceAgentLiveParse('[]') }, {
			parsed: [
				{ type: 'usage', usage: { audioIn: 200, textIn: 1000, audioOut: 100, textOut: 60 } },
				{ type: 'resumeHandle', handle: 'h' },
				{ type: 'toolCall', calls: [{ id: 'a', name: 'list_spaces', args: { query: 'x' } }, { id: 'read_terminal-1', name: 'read_terminal', args: {} }] },
				{ type: 'input', text: 'こんにちは' },
				{ type: 'interrupted' },
				{ type: 'audio', data: 'AAAA' },
				{ type: 'output', text: 'はい' },
				{ type: 'turnComplete' },
			],
			broken: [],
			array: [],
		});
	});

	test('prices the tokens and sorts out why a connection closed', () => {
		assert.deepStrictEqual({
			usd: Number(paradisVoiceAgentLiveCostUsd({ audioIn: 1e6, textIn: 1e6, audioOut: 1e6, textOut: 1e6 }).toFixed(2)),
			closes: [
				paradisVoiceAgentLiveCloseFailure(1007, 'API key not valid', false),
				paradisVoiceAgentLiveCloseFailure(1011, 'RESOURCE_EXHAUSTED: quota', true),
				paradisVoiceAgentLiveCloseFailure(1008, 'idle', true),
				paradisVoiceAgentLiveCloseFailure(1006, '', false),
				paradisVoiceAgentLiveCloseFailure(1011, 'internal', false),
			],
		}, {
			usd: 20.25,
			closes: ['invalidKey', 'limited', 'reconnect', 'network', 'server'],
		});
	});

	test('turns a JSON Schema into the parameters Gemini accepts, dropping what it does not know', () => {
		assert.deepStrictEqual(paradisVoiceAgentLiveSchema({
			$schema: 'http://json-schema.org/draft-07/schema#',
			type: 'object',
			additionalProperties: false,
			properties: {
				terminal_id: { type: 'string', description: 'id', minLength: 1 },
				press_enter: { type: ['boolean', 'null'], default: false },
				agent: { const: 'codex' },
				keys: { type: 'array', items: { type: 'string', enum: ['enter', 1, 'tab'], examples: ['enter'] } },
				target: { oneOf: [{ type: 'string' }, { type: 'number', exclusiveMinimum: 0 }] },
			},
			required: ['terminal_id', 'missing'],
		}), {
			type: 'object',
			properties: {
				terminal_id: { type: 'string', description: 'id', minLength: 1 },
				press_enter: { type: 'boolean', nullable: true, default: false },
				agent: { enum: ['codex'] },
				keys: { type: 'array', items: { type: 'string', enum: ['enter', 'tab'] } },
				target: { anyOf: [{ type: 'string' }, { type: 'number' }] },
			},
			required: ['terminal_id'],
		});
	});
});
