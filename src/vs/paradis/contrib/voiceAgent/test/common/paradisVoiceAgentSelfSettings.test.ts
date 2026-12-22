/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisVoiceAgentSelfSettingPlan, paradisVoiceAgentSettingsSnapshot, ParadisVoiceAgentSelfSettingRequest } from '../../common/paradisVoiceAgentSelfSettings.js';

suite('paradisVoiceAgentSelfSettings', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** 既定に近い設定: Scribe、Claude Haiku 5.5 の low、速さ 1.0、上限 $20。 */
	const settings: Record<string, unknown> = { 'paradis.voiceAgent.playbackRate': 1, 'paradis.voiceAgent.monthlyBudgetUsd': 20 };
	const current = paradisVoiceAgentSettingsSnapshot(key => settings[key], 'scribe', 'anthropic');
	const plan = (request: ParadisVoiceAgentSelfSettingRequest) => {
		const result = paradisVoiceAgentSelfSettingPlan(current, request);
		return [result.confirmation, result.reason, result.costRatio ?? null, result.writes.map(write => `${write.key.replace('paradis.voiceAgent.', '')}=${String(write.value)}`).join(' ')];
	};

	test('restates changes that cost more and applies the rest at once', () => {
		assert.deepStrictEqual({
			sonnet: plan({ kind: 'model', value: 'claude-sonnet-5-6' }),
			sameModel: plan({ kind: 'model', value: 'claude-haiku-5-5' }),
			// 別の会社のモデルの名前は会社ごと替える
			flashLite: plan({ kind: 'model', value: 'gemini-3.5-flash-lite' }),
			luna: plan({ kind: 'provider', value: 'openai' }),
			unknownModel: plan({ kind: 'model', value: 'gpt-4' }),
			live: plan({ kind: 'listening', value: 'live' }),
		}, {
			sonnet: ['restate', 'costUp', 20, 'llm.model=claude-sonnet-5-6 llm.effort=undefined'],
			sameModel: ['none', 'same', null, ''],
			flashLite: ['restate', 'costUp', 4.7, 'llm.provider=gemini llm.model=gemini-3.5-flash-lite llm.effort=undefined'],
			luna: ['none', 'same', null, 'llm.provider=openai llm.model=gpt-6-luna llm.effort=undefined'],
			unknownModel: ['none', 'unknown', null, ''],
			live: ['restate', 'costUp', 3.7, 'listening=live'],
		});
	});

	test('steps the effort and the playback rate, and stops at the ends', () => {
		assert.deepStrictEqual({
			effortUp: plan({ kind: 'effortStep', direction: 'up' }),
			effortDown: plan({ kind: 'effortStep', direction: 'down' }),
			effortNamed: plan({ kind: 'effort', value: 'minimal' }),
			slower: plan({ kind: 'playbackStep', direction: 'slower' }),
			faster: plan({ kind: 'playbackStep', direction: 'faster' }),
		}, {
			effortUp: ['restate', 'costUp', null, 'llm.effort=medium'],
			effortDown: ['none', 'limit', null, ''],
			// Claude のモデルは minimal を受けない
			effortNamed: ['none', 'unknown', null, ''],
			slower: ['none', 'same', null, 'playbackRate=0.9'],
			faster: ['none', 'same', null, 'playbackRate=1.1'],
		});
	});

	test('changes the voice at once, and an empty voice goes back to the notification voice', () => {
		const custom = paradisVoiceAgentSettingsSnapshot(key => ({ ...settings, 'paradis.voiceAgent.voiceId': ' voice-b ' })[key], 'scribe', 'anthropic');
		assert.deepStrictEqual({
			pick: plan({ kind: 'voice', value: 'voice-b' }),
			followAlready: plan({ kind: 'voice', value: '' }),
			snapshot: custom.voiceId,
			same: paradisVoiceAgentSelfSettingPlan(custom, { kind: 'voice', value: 'voice-b' }).reason,
			back: paradisVoiceAgentSelfSettingPlan(custom, { kind: 'voice', value: '' }).writes,
		}, {
			pick: ['none', 'same', null, 'voiceId=voice-b'],
			followAlready: ['none', 'same', null, ''],
			snapshot: 'voice-b',
			same: 'same',
			back: [{ key: 'paradis.voiceAgent.voiceId', value: undefined }],
		});
	});

	test('raising the monthly budget needs the held key, lowering it does not, and keys are never taken by voice', () => {
		assert.deepStrictEqual({
			raise: plan({ kind: 'monthlyBudget', value: 30 }),
			lower: plan({ kind: 'monthlyBudget', value: 10 }),
			unlimited: plan({ kind: 'monthlyBudget', value: 0 }),
			apiKey: plan({ kind: 'apiKey' }),
		}, {
			raise: ['holdKey', 'budgetUp', null, 'monthlyBudgetUsd=30'],
			lower: ['none', 'budgetDown', null, 'monthlyBudgetUsd=10'],
			unlimited: ['holdKey', 'budgetUp', null, 'monthlyBudgetUsd=0'],
			apiKey: ['refuse', 'secret', null, ''],
		});
	});
});
