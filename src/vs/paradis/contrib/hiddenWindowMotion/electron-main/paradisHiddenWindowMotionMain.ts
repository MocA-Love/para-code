/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { app, BrowserWindow } from 'electron';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { paradisPauseMotionWhileHidden } from '../common/paradisHiddenWindowMotion.js';

/** これから開くウィンドウ（補助ウィンドウを含む）をすべて見張る。 */
export function paradisRegisterHiddenWindowMotion(): IDisposable {
	const onCreated = (_event: unknown, window: BrowserWindow) => paradisPauseMotionWhileHidden(window);
	app.on('browser-window-created', onCreated);
	return toDisposable(() => app.removeListener('browser-window-created', onCreated));
}
