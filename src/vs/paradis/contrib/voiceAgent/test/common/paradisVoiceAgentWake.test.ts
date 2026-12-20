/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	paradisVoiceAgentMatchWake,
	paradisVoiceAgentParseVoiceprint,
	paradisVoiceAgentSameSpeaker,
	paradisVoiceAgentVoiceprint,
	paradisVoiceAgentWakeKey,
	paradisVoiceAgentWakeRest,
} from '../../common/paradisVoiceAgentWake.js';

suite('Paradis voice agent: wake word and speaker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('turns transcripts into romaji keys and hears only the wake word itself', () => {
		assert.deepStrictEqual({
			keys: ['ねえパラ', 'ヘイ、パラ', 'パラちゃん', 'ネパール', 'Hey Para'].map(paradisVoiceAgentWakeKey),
			neepara: ['ねえパラ', 'ねえ、パラ、ビルドは？', 'ニーパラ', 'ねえパパ', 'ネパール', 'ねえ腹減った'].map(text => paradisVoiceAgentMatchWake(text, 'neepara')),
			heypara: ['ヘイ、パラ', 'へいぱら', 'ヘイ、パパ', '平原'].map(text => paradisVoiceAgentMatchWake(text, 'heypara')),
			parachan: ['パラちゃん', 'パパちゃん'].map(text => paradisVoiceAgentMatchWake(text, 'parachan')),
			rest: ['ねえパラ', 'ねえパラ、ビルドは終わった？', 'ねえパラ、うん'].map(text => paradisVoiceAgentWakeRest(text, 'neepara')),
		}, {
			keys: ['nepara', 'hepara', 'parachan', 'neparu', 'hepara'],
			neepara: [true, true, true, false, false, false],
			heypara: [true, true, false, false],
			parachan: [true, false],
			rest: [undefined, 'pirudohawata', undefined],
		});
	});

	test('keeps only the numbers of the voice, needs enough speech, and compares with the measured threshold', () => {
		const now = new Date('2026-12-20T00:00:00Z');
		const voiceprint = paradisVoiceAgentVoiceprint([[1, 0, 0], [0.8, 0.2, 0]], 6.04, 'campplus', now)!;
		assert.deepStrictEqual({
			voiceprint,
			tooShort: paradisVoiceAgentVoiceprint([[1, 0, 0]], 5.9, 'campplus', now),
			same: paradisVoiceAgentSameSpeaker(voiceprint, [0.9, 0.15, 0.05]),
			other: paradisVoiceAgentSameSpeaker(voiceprint, [0, 0.2, 1]),
			roundTrip: paradisVoiceAgentParseVoiceprint(JSON.stringify(voiceprint)) !== undefined,
			broken: paradisVoiceAgentParseVoiceprint('{"version":1,"model":"x","embedding":["a"]}'),
		}, {
			voiceprint: { version: 1, model: 'campplus', embedding: [0.9, 0.1, 0], segments: 2, seconds: 6, savedAt: '2026-12-20T00:00:00.000Z' },
			tooShort: undefined,
			same: { same: true, score: 0.997 },
			other: { same: false, score: 0.022 },
			roundTrip: true,
			broken: undefined,
		});
	});
});
