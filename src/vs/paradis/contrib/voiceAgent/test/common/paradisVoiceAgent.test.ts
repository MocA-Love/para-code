/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	PARADIS_VOICE_AGENT_KEY_PROVIDERS,
	paradisVoiceAgentCleanKey,
	paradisVoiceAgentEffort,
	paradisVoiceAgentKeyCheckRequest,
	paradisVoiceAgentKeyVerdict,
	paradisVoiceAgentListening,
	paradisVoiceAgentLlmProvider,
	paradisVoiceAgentModel,
	paradisVoiceAgentMonthlyBudget,
	paradisVoiceAgentPlaybackRate,
	paradisVoiceAgentRequiredKeys,
} from '../../common/paradisVoiceAgent.js';

suite('paradisVoiceAgent', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the listening mode and provider, falling back to the defaults', () => {
		assert.deepStrictEqual(
			[paradisVoiceAgentListening('live'), paradisVoiceAgentListening('scribe'), paradisVoiceAgentListening('duplex'), paradisVoiceAgentListening(undefined),
			paradisVoiceAgentLlmProvider('gemini'), paradisVoiceAgentLlmProvider('openai'), paradisVoiceAgentLlmProvider('mistral'), paradisVoiceAgentLlmProvider(3)],
			['live', 'scribe', 'scribe', 'scribe', 'gemini', 'openai', 'anthropic', 'anthropic'],
		);
	});

	test('picks the model and an effort the model accepts', () => {
		const flashLite = paradisVoiceAgentModel('gemini', 'gemini-3.5-flash-lite');
		const flash = paradisVoiceAgentModel('gemini', 'gemini-3.8-flash');
		const leftover = paradisVoiceAgentModel('gemini', 'claude-haiku-5-5');
		assert.deepStrictEqual(
			[flashLite.id, flash.id, leftover.id, paradisVoiceAgentModel('anthropic', '').id,
			paradisVoiceAgentEffort(flashLite, 'minimal'), paradisVoiceAgentEffort(flash, 'minimal'), paradisVoiceAgentEffort(flash, 'high'), paradisVoiceAgentEffort(paradisVoiceAgentModel('anthropic', undefined), 'max')],
			['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'claude-haiku-5-5', 'minimal', 'low', 'high', 'max'],
		);
	});

	test('moves a saved Claude version that left the table to the current one of the same family', () => {
		assert.deepStrictEqual(
			['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-fable-5-2', 'gemini-3.8-flash'].map(id => paradisVoiceAgentModel('anthropic', id).id),
			['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-haiku-5-5', 'claude-haiku-5-5'],
		);
	});

	test('rounds the playback rate and the monthly budget', () => {
		assert.deepStrictEqual(
			[paradisVoiceAgentPlaybackRate(0.85), paradisVoiceAgentPlaybackRate(2), paradisVoiceAgentPlaybackRate('fast'), paradisVoiceAgentPlaybackRate(Number.NaN),
			paradisVoiceAgentMonthlyBudget(19.6), paradisVoiceAgentMonthlyBudget(-5), paradisVoiceAgentMonthlyBudget(50000), paradisVoiceAgentMonthlyBudget('20')],
			[0.8, 1.2, 1, 1, 20, 0, 1000, 20],
		);
	});

	test('lists the keys the chosen mode needs', () => {
		assert.deepStrictEqual(
			[paradisVoiceAgentRequiredKeys('live', 'openai'), paradisVoiceAgentRequiredKeys('scribe', 'anthropic'), paradisVoiceAgentRequiredKeys('scribe', 'gemini')],
			[['gemini'], ['elevenlabs', 'anthropic'], ['elevenlabs', 'gemini']],
		);
	});

	test('cleans a pasted key and refuses text that cannot be a key', () => {
		assert.deepStrictEqual(
			['  abc-123_XYZ\n', '', '   ', 'two words', 'tab\tkey', 'キー', 'a'.repeat(513), 'a'.repeat(512)].map(value => paradisVoiceAgentCleanKey(value)?.length ?? null),
			[11, null, null, null, null, null, null, 512],
		);
	});

	test('builds a free read-only request per provider that carries the key only in a header', () => {
		const requests = PARADIS_VOICE_AGENT_KEY_PROVIDERS.map(provider => paradisVoiceAgentKeyCheckRequest(provider, 'k'));
		assert.deepStrictEqual(requests, [
			{ url: 'https://api.elevenlabs.io/v1/models', headers: { 'xi-api-key': 'k' } },
			{ url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers: { 'x-goog-api-key': 'k' } },
			{ url: 'https://api.anthropic.com/v1/models?limit=1', headers: { 'x-api-key': 'k', 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } },
			{ url: 'https://api.openai.com/v1/models', headers: { 'Authorization': 'Bearer k' } },
		]);
	});

	test('reads the verdict from the response the providers gave for a fake key', () => {
		assert.deepStrictEqual(
			[
				paradisVoiceAgentKeyVerdict(200, undefined),
				paradisVoiceAgentKeyVerdict(401, undefined),
				paradisVoiceAgentKeyVerdict(403, undefined),
				// Gemini（2026-12-20 に偽のキーで返った本文の形）
				paradisVoiceAgentKeyVerdict(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'),
				paradisVoiceAgentKeyVerdict(400, '{"error":{"message":"bad request"}}'),
				paradisVoiceAgentKeyVerdict(429, undefined),
				paradisVoiceAgentKeyVerdict(503, undefined),
				paradisVoiceAgentKeyVerdict(undefined, undefined),
			],
			['valid', 'invalid', 'invalid', 'invalid', 'error', 'limited', 'error', 'error'],
		);
	});
});
