/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisIsLiveAttachment, paradisIsLiveNonceAttachment } from '../../common/paradisTerminalReleaseBeforeStart.js';

suite('paradisTerminalReleaseBeforeStart (a terminal disposed while it attaches)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const nonce = '0123456789abcdef0123456789abcdef';
	const withNonce = { pid: 42, shellIntegrationNonce: nonce };
	const withoutNonce = { pid: 42, shellIntegrationNonce: '' };

	test('an attachment by a valid nonce to a running process is live; one without a nonce or without a pid is not', () => {
		assert.deepStrictEqual({
			nonce: paradisIsLiveNonceAttachment(withNonce),
			noNonce: paradisIsLiveNonceAttachment(withoutNonce),
			noPid: paradisIsLiveNonceAttachment({ pid: -1, shellIntegrationNonce: nonce }),
			none: paradisIsLiveNonceAttachment(undefined),
		}, { nonce: true, noNonce: false, noPid: false, none: false });
	});

	test('a nonce attachment is detached like upstream\'s live ones, but a revived pty that has not started never is', () => {
		assert.deepStrictEqual({
			upstreamLive: paradisIsLiveAttachment(true, withoutNonce, false),
			nonceLive: paradisIsLiveAttachment(false, withNonce, false),
			nonceUnknownRevived: paradisIsLiveAttachment(false, withNonce, undefined),
			revivedWithNonce: paradisIsLiveAttachment(false, withNonce, true),
			revivedEvenIfUpstreamSaysLive: paradisIsLiveAttachment(true, withNonce, true),
			started: paradisIsLiveAttachment(false, withoutNonce, false),
		}, {
			upstreamLive: true,
			nonceLive: true,
			nonceUnknownRevived: true,
			revivedWithNonce: false,
			revivedEvenIfUpstreamSaysLive: false,
			started: false,
		});
	});
});
