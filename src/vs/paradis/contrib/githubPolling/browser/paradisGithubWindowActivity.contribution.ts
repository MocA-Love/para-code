/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { paradisPublishGithubWindowActivity, SessionGithubWindowActivity } from './sessionGithubWindowActivity.js';

/**
 * Publishes whether this window is active for the GitHub pollers of the Agents features in a normal window.
 * Since 1.148 the editor window loads the session attention service, the input banners and the archive nudge too
 * (`editorWindowSessions.contribution.ts`), but the GitHub contribution that published the window activity only runs
 * in the Agents window, so in a normal window those pollers kept polling while the window sat in the background.
 */
class ParadisGithubWindowActivityContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'paradis.githubWindowActivity';

	constructor(@IHostService hostService: IHostService) {
		super();
		const activity = this._register(new SessionGithubWindowActivity(hostService));
		this._register(paradisPublishGithubWindowActivity(activity.isActive));
	}
}

registerWorkbenchContribution2(ParadisGithubWindowActivityContribution.ID, ParadisGithubWindowActivityContribution, WorkbenchPhase.AfterRestored);
