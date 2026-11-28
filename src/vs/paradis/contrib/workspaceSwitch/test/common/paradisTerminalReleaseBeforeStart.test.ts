/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisReleasableProcess, paradisIsLiveNonceAttachment, paradisReleaseProcessBeforeStart } from '../../common/paradisTerminalReleaseBeforeStart.js';

suite('paradisTerminalReleaseBeforeStart (a terminal disposed while it attaches)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const nonce = '0123456789abcdef0123456789abcdef';

	test('an attachment by a valid nonce to a running process is live; one without a nonce or without a pid is not', () => {
		assert.deepStrictEqual({
			nonce: paradisIsLiveNonceAttachment({ pid: 42, shellIntegrationNonce: nonce }),
			noNonce: paradisIsLiveNonceAttachment({ pid: 42, shellIntegrationNonce: '' }),
			noPid: paradisIsLiveNonceAttachment({ pid: -1, shellIntegrationNonce: nonce }),
			none: paradisIsLiveNonceAttachment(undefined),
		}, { nonce: true, noNonce: false, noPid: false, none: false });
	});

	test('a live nonce attachment is detached and keeps running; anything else, or a failed detach, is shut down', async () => {
		const run = async (live: boolean, detach: 'ok' | 'fails' | 'missing') => {
			const calls: string[] = [];
			const process: IParadisReleasableProcess = {
				shutdown: immediate => calls.push(`shutdown ${immediate}`),
				...(detach === 'missing' ? {} : { detach: async () => { calls.push('detach'); if (detach === 'fails') { throw new Error('gone'); } } }),
			};
			await paradisReleaseProcessBeforeStart(process, live);
			return calls;
		};
		assert.deepStrictEqual({
			live: await run(true, 'ok'),
			started: await run(false, 'ok'),
			detachFails: await run(true, 'fails'),
			cannotDetach: await run(true, 'missing'),
		}, {
			live: ['detach'],
			started: ['shutdown false'],
			detachFails: ['detach', 'shutdown false'],
			cannotDetach: ['shutdown false'],
		});
	});
});
