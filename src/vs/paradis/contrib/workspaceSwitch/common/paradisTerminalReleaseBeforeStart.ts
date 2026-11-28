/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisTerminalIdentityNonce } from '../../../../platform/terminal/common/terminal.js';
import { IProcessDetails } from '../../../../platform/terminal/common/terminalProcess.js';

/**
 * Whether a terminal attached to a persistent process by a valid identity nonce: a nonce names a terminal the pty
 * host (or the pty daemon) still runs, a live shell (often an agent's) that the tab only re-attaches to after a window
 * reload or a quick space switch.
 */
export function paradisIsLiveNonceAttachment(attachTarget: Pick<IProcessDetails, 'pid' | 'shellIntegrationNonce'> | undefined): boolean {
	return attachTarget !== undefined && attachTarget.pid > 0 && paradisTerminalIdentityNonce(attachTarget.shellIntegrationNonce) !== undefined;
}

/**
 * Whether a terminal disposed before it started must detach the process it attached to (and leave it running) instead
 * of shutting it down. Upstream (1.148) decides `upstreamLive` from the attach result; the fork also counts an
 * attachment by its nonce as live. A revived pty (`revived`) is never live: it has not started yet, and only the
 * disposed terminal would ever have started it, so it is cancelled or shut down as upstream does.
 */
export function paradisIsLiveAttachment(upstreamLive: boolean, attachTarget: Pick<IProcessDetails, 'pid' | 'shellIntegrationNonce'> | undefined, revived: boolean | undefined): boolean {
	if (revived === true) {
		return false;
	}
	return upstreamLive || paradisIsLiveNonceAttachment(attachTarget);
}
