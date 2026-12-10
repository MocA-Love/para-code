/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { IParadisPaneTokenService } from '../../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisForgetLatestProgramStatus, paradisNoteLatestProgramStatus } from '../../../agentBrowser/browser/paradisLatestProgramStatus.js';
import { ParadisAgentStatus } from '../../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusStore } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { PARADIS_CLOSE_WHEN_DONE_LOST_MS, PARADIS_CLOSE_WHEN_DONE_QUIET_MS } from '../../common/paradisCloseWhenDone.js';
import { ParadisCloseWhenDoneService } from '../../electron-browser/paradisCloseWhenDone.js';

interface IFakeTab {
	readonly instance: ITerminalInstance;
	readonly input: Emitter<string>;
	disposed: boolean;
}

suite('ParadisCloseWhenDoneService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const store = disposables.add(new DisposableStore());
		const tabs: IFakeTab[] = [];
		const owner = new Map<string, number>();
		const statuses = new Map<number, ParadisAgentStatus>();
		let background: 'none' | 'busy' | 'unknown' = 'none';
		const addTab = (instanceId: number, token: string): IFakeTab => {
			const input = store.add(new Emitter<string>());
			const tab: IFakeTab = {
				input, disposed: false,
				instance: upcastPartial<ITerminalInstance>({
					instanceId, isVisible: false, hasFocus: false, onDidInputData: input.event,
					get isDisposed() { return tab.disposed; },
					dispose: () => { tab.disposed = true; },
				}),
			};
			tabs.push(tab);
			owner.set(token, instanceId);
			statuses.set(instanceId, 'review');
			paradisNoteLatestProgramStatus(instanceId, { state: 'done' });
			store.add({ dispose: () => paradisForgetLatestProgramStatus(instanceId) });
			return tab;
		};
		const service = store.add(new ParadisCloseWhenDoneService(
			upcastPartial<IParadisPaneTokenService>({ getInstanceForToken: (token: string) => owner.get(token) }),
			upcastPartial<IParadisAgentStatusStore>({ getInstanceStatus: (instanceId: number) => statuses.get(instanceId) }),
			upcastPartial<ITerminalService>({ get instances() { return tabs.map(tab => tab.instance); } }),
			upcastPartial<ITerminalGroupService>({ paradisParkedGroups: [] }),
			upcastPartial<IEditorService>({ visibleEditors: [] }),
			upcastPartial<ISharedProcessService>({ getChannel: () => upcastPartial<IChannel>({ call: async <T>() => background as T }) }),
			new NullLogService(),
		));
		return { service, addTab, owner, statuses, setBackground: (value: typeof background) => { background = value; } };
	}

	test('closes a finished tab after the quiet time, and stops watching it', async () => {
		const { service, addTab } = setup();
		const tab = addTab(1, 'a');
		service.watch('a', 'run');
		const start = Date.now();
		await service.tick(start);
		const early = tab.disposed;
		await service.tick(start + PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		assert.deepStrictEqual({ early, closed: tab.disposed, watched: service.isWatched('a') }, { early: false, closed: true, watched: false });
	});

	test('keeps the tab while background work is running or cannot be checked, and closes it once it is gone', async () => {
		const { service, addTab, setBackground } = setup();
		const tab = addTab(1, 'a');
		service.watch('a', 'run');
		const start = Date.now();
		const seen: boolean[] = [];
		await service.tick(start);
		setBackground('busy');
		await service.tick(start + PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		seen.push(tab.disposed);
		setBackground('unknown');
		await service.tick(start + 2 * PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		seen.push(tab.disposed);
		setBackground('none');
		await service.tick(start + 3 * PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		seen.push(tab.disposed);
		assert.deepStrictEqual(seen, [false, false, true]);
	});

	test('keeps a tab that is waiting for a permission and one with an unsent draft', async () => {
		const { service, addTab, statuses } = setup();
		const waiting = addTab(1, 'a');
		const drafted = addTab(2, 'b');
		service.watch('a', 'waiting');
		service.watch('b', 'drafted');
		statuses.set(1, 'permission');
		const start = Date.now();
		await service.tick(start);
		drafted.input.fire('half a sentence');
		await service.tick(start + 2 * PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		assert.deepStrictEqual([waiting.disposed, drafted.disposed], [false, false]);
	});

	test('follows the pane to its new tab, and forgets a pane that stays gone', async () => {
		const { service, addTab, owner } = setup();
		const first = addTab(1, 'a');
		service.watch('a', 'moved');
		service.watch('gone', 'gone');
		const start = Date.now();
		await service.tick(start);
		// 同じ PTY が別のタブへ付け替わった
		first.disposed = true;
		const moved = addTab(2, 'a');
		owner.set('a', 2);
		await service.tick(start + PARADIS_CLOSE_WHEN_DONE_LOST_MS);
		const goneWatched = service.isWatched('gone');
		await service.tick(start + PARADIS_CLOSE_WHEN_DONE_LOST_MS + PARADIS_CLOSE_WHEN_DONE_QUIET_MS);
		assert.deepStrictEqual({ goneWatched, movedClosed: moved.disposed }, { goneWatched: false, movedClosed: true });
	});
});
