/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録（`para auth login`）の確認を、shared process の受け口（agentBrowser/node/paradisCliPairing.ts）から
// 受けて出すチャネル。前面かどうかを答え、確認のダイアログ（paradisCliPairingDialog.ts）を出し、Touch ID は main プロセスの
// チャネル（electron-main/paradisCliTouchIdMain.ts）で求める。

import { getWindow } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IParadisCliClientWindow, IParadisCliPairingAnswer, IParadisCliPairingPrompt, PARADIS_CLI_PAIRING_CHANNEL, ParadisCliPairingMethod } from '../../agentBrowser/common/paradisCliClientProtocol.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ParadisCliTouchIdMethod, ParadisCliTouchIdResult, PARADIS_CLI_TOUCH_ID_CHANNEL } from '../common/paradisCliTouchId.js';
import { IParadisCliPairingDialog, paradisShowCliPairingDialog } from './paradisCliPairingDialog.js';

/** 確認の中身として受けてよい形か（shared process から来るが、形は確かめてから出す）。 */
function isPrompt(value: unknown): value is IParadisCliPairingPrompt {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const prompt = value as Record<string, unknown>;
	return typeof prompt.requestId === 'string' && typeof prompt.name === 'string' && typeof prompt.code === 'string'
		&& Array.isArray(prompt.ancestry) && prompt.ancestry.every(name => typeof name === 'string')
		&& (prompt.agent === undefined || typeof prompt.agent === 'string') && (prompt.ancestryUnknown === undefined || typeof prompt.ancestryUnknown === 'boolean')
		&& typeof prompt.ssh === 'boolean' && typeof prompt.timeoutMs === 'number' && prompt.timeoutMs > 0 && prompt.timeoutMs <= 10 * 60_000;
}

class ParadisCliPairingChannel implements IServerChannel {
	private _dialog: { readonly requestId: string; readonly dialog: IParadisCliPairingDialog } | undefined;
	/** 確認を出す前に取り消された要求（Touch ID の可否を聞いている間に Dismiss が届いたとき）。 */
	private readonly _dismissed = new Set<string>();
	/** 最後に窓を前面に出した時刻（確認のたびに出し続けない）。 */
	private _lastFocusAt = 0;

	constructor(
		private readonly hostService: IHostService,
		private readonly layoutService: ILayoutService,
		private readonly contextViewService: IContextViewService,
		private readonly configurationService: IConfigurationService,
		private readonly mainProcessService: IMainProcessService,
		private readonly workspaceContextService: IWorkspaceContextService,
	) { }

	listen<T>(_ctx: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: unknown, command: string, arg?: unknown): Promise<T> {
		switch (command) {
			case ParadisCliPairingMethod.HasFocus:
				return this.hostService.hasFocus as T;
			case ParadisCliPairingMethod.Workspace: {
				const workspace = this.workspaceContextService.getWorkspace();
				const name = workspace.folders[0]?.name ?? workspace.configuration?.path.split('/').pop() ?? workspace.id;
				return { id: workspace.id, name } satisfies IParadisCliClientWindow as T;
			}
			case ParadisCliPairingMethod.Dismiss:
				if (this._dialog && this._dialog.requestId === arg) {
					this._dialog.dialog.close();
				} else if (typeof arg === 'string') {
					if (this._dismissed.size > 32) {
						this._dismissed.clear();
					}
					this._dismissed.add(arg);
				}
				return undefined as T;
			case ParadisCliPairingMethod.Confirm:
				return await this._confirm(arg) as T;
		}
		throw new Error(`Method not found: ${command}`);
	}

	private async _confirm(arg: unknown): Promise<IParadisCliPairingAnswer> {
		if (!isPrompt(arg)) {
			return { approved: false };
		}
		const touchId = this.mainProcessService.getChannel(PARADIS_CLI_TOUCH_ID_CHANNEL);
		let canPromptTouchId = false;
		try {
			canPromptTouchId = await touchId.call<boolean>(ParadisCliTouchIdMethod.CanPrompt) === true;
		} catch {
			canPromptTouchId = false;
		}
		if (this._dismissed.delete(arg.requestId)) {
			return { approved: false };
		}
		this._dialog?.dialog.close();
		const dialog = paradisShowCliPairingDialog(this.layoutService.activeContainer, arg, {
			contextViewService: this.contextViewService,
			configurationService: this.configurationService,
			canPromptTouchId,
			promptTouchId: async reason => {
				try {
					return await touchId.call<ParadisCliTouchIdResult>(ParadisCliTouchIdMethod.Prompt, reason) === 'ok';
				} catch {
					return false;
				}
			},
		});
		this._dialog = { requestId: arg.requestId, dialog };
		// 確認が出たことに気付けるよう、窓を前面に出す（続けて頼まれても 1 分に 1 回まで）
		if (Date.now() - this._lastFocusAt > 60_000) {
			this._lastFocusAt = Date.now();
			void this.hostService.focus(getWindow(this.layoutService.activeContainer)).catch(() => undefined);
		}
		try {
			return await dialog.answer;
		} finally {
			if (this._dialog?.dialog === dialog) {
				this._dialog = undefined;
			}
		}
	}
}

class ParadisCliPairingContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisCliPairing';

	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@IHostService hostService: IHostService,
		@ILayoutService layoutService: ILayoutService,
		@IContextViewService contextViewService: IContextViewService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();
		sharedProcessService.registerChannel(PARADIS_CLI_PAIRING_CHANNEL, new ParadisCliPairingChannel(hostService, layoutService, contextViewService, configurationService, mainProcessService, workspaceContextService));
	}
}

registerWorkbenchContribution2(ParadisCliPairingContribution.ID, ParadisCliPairingContribution, WorkbenchPhase.AfterRestored);
