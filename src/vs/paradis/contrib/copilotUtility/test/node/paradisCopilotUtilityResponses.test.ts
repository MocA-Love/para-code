/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { ICopilotApiService } from '../../../../../platform/agentHost/node/shared/copilotApiService.js';
import { type ParadisCopilotModel, paradisBuildUtilityResponsesBody, paradisCompleteWithResponses, paradisReadUtilityResponsesText, paradisSelectUtilityModel } from '../../node/paradisCopilotUtilityResponses.js';

function model(id: string, family: string, options: { endpoints?: string[]; premium?: boolean; state?: string } = {}): ParadisCopilotModel {
	return {
		id,
		name: id,
		capabilities: { family, type: 'chat' },
		supported_endpoints: options.endpoints ?? ['/chat/completions', '/responses'],
		billing: { is_premium: options.premium ?? false },
		policy: { state: options.state ?? 'enabled' },
	} as unknown as ParadisCopilotModel;
}

suite('Paradis Copilot utility over /responses', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('selects a small non-premium model that supports /responses', () => {
		const pick = (models: ParadisCopilotModel[]) => paradisSelectUtilityModel(models)?.id;
		assert.deepStrictEqual({
			preferred: pick([model('big', 'gpt-5'), model('mini5', 'gpt-5-mini'), model('mini4o', 'gpt-4o-mini')]),
			noResponses: pick([model('mini4o', 'gpt-4o-mini', { endpoints: ['/chat/completions'] }), model('mini5', 'gpt-5-mini')]),
			premiumSkipped: pick([model('mini4o', 'gpt-4o-mini', { premium: true }), model('other-mini', 'acme-mini')]),
			disabledSkipped: pick([model('mini4o', 'gpt-4o-mini', { state: 'disabled' })]),
			none: pick([model('big', 'gpt-5'), model('claude', 'claude-sonnet', { endpoints: ['/v1/messages'] })]),
		}, {
			preferred: 'mini4o',
			noResponses: 'mini5',
			premiumSkipped: 'other-mini',
			disabledSkipped: undefined,
			none: undefined,
		});
	});

	test('builds the body and sends temperature only to gpt-4 models', () => {
		const messages = [{ role: 'system' as const, content: 'rules' }, { role: 'user' as const, content: 'task' }];
		assert.deepStrictEqual({
			gpt4: JSON.parse(paradisBuildUtilityResponsesBody(model('m4', 'gpt-4o-mini'), messages, 0.2)),
			gpt5: JSON.parse(paradisBuildUtilityResponsesBody(model('m5', 'gpt-5-mini'), messages, 0.2)),
		}, {
			gpt4: { model: 'm4', input: messages, stream: false, store: false, temperature: 0.2 },
			gpt5: { model: 'm5', input: messages, stream: false, store: false },
		});
	});

	test('reads the text of a response', () => {
		assert.deepStrictEqual([
			paradisReadUtilityResponsesText({ output_text: 'feat-a' }),
			paradisReadUtilityResponsesText({ output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'feat' }, { type: 'output_text', text: '-b' }] }] }),
			paradisReadUtilityResponsesText({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }),
			paradisReadUtilityResponsesText(undefined),
		], ['feat-a', 'feat-b', undefined, undefined]);
	});

	test('throws so the caller falls back when no model, a failed request or no text', async () => {
		const service = (models: ParadisCopilotModel[], response: Response): Pick<ICopilotApiService, 'models' | 'responses'> => ({
			models: async () => models,
			responses: async () => response,
		});
		const signal = new AbortController().signal;
		const messages = [{ role: 'user' as const, content: 'task' }];
		const outcome = async (models: ParadisCopilotModel[], response: Response) => {
			try {
				return await paradisCompleteWithResponses(service(models, response), 'token', messages, undefined, signal);
			} catch {
				return 'threw';
			}
		};
		assert.deepStrictEqual([
			await outcome([model('m', 'gpt-4o-mini')], new Response(JSON.stringify({ output_text: 'name' }), { status: 200 })),
			await outcome([], new Response('{}', { status: 200 })),
			await outcome([model('m', 'gpt-4o-mini')], new Response('nope', { status: 500 })),
			await outcome([model('m', 'gpt-4o-mini')], new Response(JSON.stringify({ output: [] }), { status: 200 })),
		], ['name', 'threw', 'threw', 'threw']);
	});
});
