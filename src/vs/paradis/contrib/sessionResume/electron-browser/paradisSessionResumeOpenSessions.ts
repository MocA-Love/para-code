/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ITerminalGroupService, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisAgentPaneSession } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusSnapshotService } from '../../agentBrowser/electron-browser/paradisAgentStatusSnapshotService.js';
import { paradisTerminalCommandEvidence } from '../../agentIde/browser/paradisAgentIdeTerminalInput.js';
import { paradisAgentSessionKey } from '../../mobileRelay/common/paradisMobileAgentResume.js';
import { paradisCollectAllTerminalInstances } from '../../workspaceSwitch/browser/paradisTerminalEditorPark.js';
import { paradisOpenResumeSessionKeys } from '../common/paradisOpenResumeSessions.js';
import { IParadisResumeSession } from '../common/paradisSessionResume.js';

/** このウィンドウで今開いている会話を見張る（すべてのスペースのターミナルを見る）。 */
export class ParadisSessionResumeOpenSessions extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private paneSessions: readonly IParadisAgentPaneSession[] = [];
	private keys: ReadonlySet<string> = new Set();

	constructor(
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IParadisAgentStatusSnapshotService snapshotService: IParadisAgentStatusSnapshotService,
	) {
		super();
		// 状態の写しは 2 秒ごとに届く。実行中のコマンドの変化も、このときに合わせて見る
		this._register(snapshotService.subscribe(({ snapshot }) => {
			if (snapshot) {
				this.paneSessions = snapshot.paneSessions ?? [];
			}
			this.refresh();
		}));
		this.refresh();
	}

	/** 開いていると言い切れるときだけ true。 */
	isOpen(session: Pick<IParadisResumeSession, 'agent' | 'id'>): boolean {
		return this.keys.size > 0 && this.keys.has(paradisAgentSessionKey(session.agent, session.id));
	}

	/** 今のターミナルの様子で見直す。 */
	refresh(): void {
		const keys = paradisOpenResumeSessionKeys(this.paneSessions, paradisCollectAllTerminalInstances(this.terminalService, this.terminalGroupService).map(instance => ({
			instanceId: instance.instanceId,
			token: this.paneTokenService.getTokenForInstance(instance.instanceId),
			evidence: paradisTerminalCommandEvidence(instance),
		})));
		if (keys.size !== this.keys.size || [...keys].some(key => !this.keys.has(key))) {
			this.keys = keys;
			this._onDidChange.fire();
		}
	}
}
