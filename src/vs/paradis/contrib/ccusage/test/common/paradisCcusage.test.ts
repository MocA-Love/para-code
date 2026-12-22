/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisCcusageAgentForModel, paradisCcusageHasUnpriced, paradisCcusageUnpricedModels } from '../../common/paradisCcusage.js';
import { paradisFormatPricedUsd } from '../../common/paradisCcusageFormat.js';

suite('ParadisCcusage', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('classifies model names across every supported agent family', () => {
		assert.deepStrictEqual([
			paradisCcusageAgentForModel('Claude-3-7-Sonnet'),
			paradisCcusageAgentForModel('GPT-5'),
			paradisCcusageAgentForModel('codex-mini-latest'),
			paradisCcusageAgentForModel('vendor-codex-special'),
			paradisCcusageAgentForModel('o1-preview'),
			paradisCcusageAgentForModel('o3-mini'),
			paradisCcusageAgentForModel('o4-mini'),
			paradisCcusageAgentForModel('Gemini-2.5-Pro'),
			paradisCcusageAgentForModel('llama-3.3'),
		], [
			'claude',
			'codex',
			'codex',
			'codex',
			'codex',
			'codex',
			'codex',
			'gemini',
			'other',
		]);
	});

	test('lists models that used tokens but have no price', () => {
		const total = (model: string, cost: number, inputTokens: number, cacheReadTokens = 0) => ({ model, cost, inputTokens, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens });
		assert.deepStrictEqual(paradisCcusageUnpricedModels([
			total('claude-opus-5', 12.5, 1000),
			total('claude-mythos-5-2', 0, 2000),
			total('gpt-6', Number.NaN, 0, 500),
			total('claude-haiku-5', 0, 0),
			// 単価の分かる日と混ざって金額が 0 でなくても、ccusage の印があれば数える
			{ ...total('claude-opus-5-6', 3, 1000), missingPricing: true },
		]), ['claude-mythos-5-2', 'gpt-6', 'claude-opus-5-6']);
	});

	test('writes an unknown price instead of $0.00, and a partly known one as a lower bound', () => {
		assert.deepStrictEqual({
			amounts: [paradisFormatPricedUsd(0, true), paradisFormatPricedUsd(6, true), paradisFormatPricedUsd(0, false), paradisFormatPricedUsd(1234.5, false)],
			flagged: paradisCcusageHasUnpriced([{ modelName: 'a', cost: 6, inputTokens: 1 }, { modelName: 'b', cost: 0, missingPricing: true }]),
			priced: paradisCcusageHasUnpriced([{ modelName: 'a', cost: 6, inputTokens: 1 }, { modelName: 'b' }]),
			none: paradisCcusageHasUnpriced(undefined),
		}, {
			amounts: ['単価不明', '$6.00 以上', '$0.00', '$1,235'],
			flagged: true,
			priced: false,
			none: false,
		});
	});
});
