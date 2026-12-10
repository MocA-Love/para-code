/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAgentSessionStatusTracker } from '../../../agentChat/common/paradisAgentSessionStatus.js';
import { paradisReadOpenCodeStatus } from '../../common/paradisOpenCodeStatus.js';

suite('ParadisOpenCodeStatus', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the model and the request the OpenCode plugin reports, and drops malformed values', () => {
		assert.deepStrictEqual([
			paradisReadOpenCodeStatus({ model: 'big-pickle', variant: 'default', step: { id: 'msg_1', at: 1796917988788, input: 3499, cacheRead: 1408, cacheWrite: 0, window: 200000 } }),
			paradisReadOpenCodeStatus({ model: 'gpt-5', variant: 'high' }),
			paradisReadOpenCodeStatus({ compactedAt: 1796917999000 }),
			paradisReadOpenCodeStatus({ model: 'bad model name with spaces', step: { id: 'msg_2', at: 10, input: -1 } }),
			paradisReadOpenCodeStatus('not an object'),
		], [
			{ model: 'big-pickle', step: { id: 'msg_1', at: 1796917988788, inputTokens: 3499, cacheReadTokens: 1408, cacheWriteTokens: 0, window: 200000 } },
			{ model: 'gpt-5 (high)' },
			{ compactedAt: 1796917999000 },
			undefined,
			undefined,
		]);
	});

	test('counts each OpenCode request once and shows the context against the model limit', () => {
		const tracker = new ParadisAgentSessionStatusTracker('opencode');
		const first = { id: 'msg_1', at: 10, inputTokens: 3499, cacheReadTokens: 1408, cacheWriteTokens: 0, window: 200_000 };
		const changes = [
			tracker.observeOpenCodeStep(first),
			tracker.observeOpenCodeStep(first),
			tracker.observeOpenCodeStep({ id: 'msg_2', at: 20, inputTokens: 73, cacheReadTokens: 4864, cacheWriteTokens: 0, window: 200_000 }),
		];
		const status = tracker.snapshot({ model: 'big-pickle' });
		const unknownLimit = new ParadisAgentSessionStatusTracker('opencode');
		unknownLimit.observeOpenCodeStep({ id: 'msg_1', at: 10, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 });
		assert.deepStrictEqual({
			changes,
			context: status.context,
			requests: status.cache?.requests,
			unknownLimit: unknownLimit.snapshot().context,
			otherAgent: new ParadisAgentSessionStatusTracker('claude').observeOpenCodeStep(first),
		}, {
			changes: [true, false, true],
			context: { tokens: 4937, window: 200_000, percent: 2, source: 'transcript' },
			requests: 2,
			unknownLimit: undefined,
			otherAgent: false,
		});
	});
});
