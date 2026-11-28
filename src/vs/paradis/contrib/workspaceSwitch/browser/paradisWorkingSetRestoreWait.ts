/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { raceTimeout } from '../../../../base/common/async.js';

/** How long a space switch waits for the active editor of the space it switches to. */
export const PARADIS_SPACE_SWITCH_RESTORE_WAIT_MS = 1000;

/**
 * Since 1.148 `applyWorkingSet` waits until the active editor of the applied working set is shown, so that focus
 * reaches it. A space switch (`preserveAuxiliaryWindows`) waits at most {@link PARADIS_SPACE_SWITCH_RESTORE_WAIT_MS}:
 * a heavy viewer (Excel, Word) or a file on an SSH host would otherwise hold the whole switch, and one that never
 * loads would stop it. Every other caller waits as upstream does.
 */
export async function paradisWaitForRestoredEditor(whenRestored: Promise<void>, options: { readonly preserveAuxiliaryWindows?: boolean } | undefined, limitMs: number = PARADIS_SPACE_SWITCH_RESTORE_WAIT_MS): Promise<void> {
	if (!options?.preserveAuxiliaryWindows) {
		return whenRestored;
	}
	await raceTimeout(whenRestored, limitMs);
}
