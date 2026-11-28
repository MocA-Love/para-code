/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisTerminalIdentityNonce } from '../../../../platform/terminal/common/terminal.js';
import { IProcessDetails } from '../../../../platform/terminal/common/terminalProcess.js';

/** The parts of a terminal process the release before start uses. */
export interface IParadisReleasableProcess {
	shutdown(immediate: boolean): void;
	detach?(forcePersist?: boolean): Promise<void>;
}

/**
 * Whether a terminal that attached to a persistent process by its identity nonce must leave the process running when
 * the terminal is disposed before it started. A nonce names a terminal the pty host (or the pty daemon) still runs:
 * a live shell, often an agent's, that the tab only re-attaches to (a window reload, a quick space switch). Upstream
 * (1.148) detaches live attachments and shuts down only what it started; without this, the fork's nonce path shut
 * down the live process.
 */
export function paradisIsLiveNonceAttachment(attachTarget: Pick<IProcessDetails, 'pid' | 'shellIntegrationNonce'> | undefined): boolean {
	return attachTarget !== undefined && attachTarget.pid > 0 && paradisTerminalIdentityNonce(attachTarget.shellIntegrationNonce) !== undefined;
}

/**
 * Lets go of a process whose terminal was disposed before it started: a live nonce attachment is detached (the pty
 * host keeps it for the next attach), anything else is shut down as before. A process that cannot detach is shut down.
 */
export async function paradisReleaseProcessBeforeStart(process: IParadisReleasableProcess, liveNonceAttachment: boolean): Promise<void> {
	if (liveNonceAttachment && process.detach) {
		try {
			await process.detach();
			return;
		} catch {
			// fall through: a process that cannot be detached must not outlive its terminal unnoticed
		}
	}
	process.shutdown(false);
}
