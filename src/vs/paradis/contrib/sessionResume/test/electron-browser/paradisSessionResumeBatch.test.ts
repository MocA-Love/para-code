/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { PosixShellType } from '../../../../../platform/terminal/common/terminal.js';
import { ITerminalEditorService, ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { IEditorGroup } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IRemoteAgentService } from '../../../../../workbench/services/remote/common/remoteAgentService.js';
import { IParadisPaneTokenService } from '../../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisTerminalScopeService, IParadisWorkspaceSwitchService } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { paradisResumeAgentInWorkspace } from '../../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { IParadisResumeSession } from '../../common/paradisSessionResume.js';
import { IParadisResumeBatchHost, paradisPlaceResumeTabAfter, paradisRevealResumeBatch, paradisRunResumeBatch } from '../../electron-browser/paradisSessionResumeBatch.js';

suite('paradisRunResumeBatch', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const session = (id: string, space: string): IParadisResumeSession => ({
		catalogId: `catalog-${id}`, id, agent: 'claude', title: id, preview: id, cwd: `/${space}`, spaceStateKey: space, spaceName: space, currentSpace: space === 'here', updatedAt: 1, archived: false,
	});
	const host = (launch: IParadisResumeBatchHost['launch'], change: Partial<IParadisResumeBatchHost> = {}): IParadisResumeBatchHost => ({
		current: candidate => candidate,
		isOpen: () => false,
		spaces: () => ['here', 'there', 'far'].map(id => ({ stateKey: id, name: id, uri: URI.file(`/${id}`), current: id === 'here' })),
		codexHome: async () => undefined,
		launch,
		onStart: () => { },
		onDone: () => { },
		stopped: () => false,
		...change,
	});

	// 前に、切り替えの途中で別のスペースにターミナルが混ざる不具合があった。本物の起動の処理で、起動の途中にスペースが
	// 切り替わっても、どのターミナルも会話のスペースの持ち物になり、作業フォルダとコマンドも会話のものになることを確かめる。
	test('gives every terminal to the space of its session even when the space changes in the middle', async () => {
		const terminals: { id: number; cwd: string; location: unknown; space?: string; sent?: string }[] = [];
		let activeStateKey = 'here';
		const activated: number[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ITerminalService, {
			createTerminal: async (options?: { cwd?: unknown; location?: unknown }) => {
				const terminal: typeof terminals[number] = { id: terminals.length + 1, cwd: (options?.cwd as URI).path, location: options?.location };
				terminals.push(terminal);
				// 1 つ開くたびに、利用者（またはスマホ）が別のスペースへ切り替えたことにする
				activeStateKey = ['there', 'far', 'here'][terminals.length % 3];
				return upcastPartial<ITerminalInstance>({
					instanceId: terminal.id, isDisposed: false, onDisposed: Event.None, processReady: Promise.resolve(), shellType: PosixShellType.Zsh, onDidChangeShellType: Event.None,
					sendText: async (text: string) => { terminal.sent = text; },
				});
			},
			setActiveInstance: (instance: ITerminalInstance | undefined) => { activated.push(instance!.instanceId); },
		});
		instantiationService.stub(ITerminalEditorService, { openEditor: async () => { } });
		instantiationService.stub(IParadisTerminalScopeService, { assignInstanceScope: (id: number, stateKey: string) => { terminals[id - 1].space = stateKey; } });
		instantiationService.stub(IParadisWorkspaceSwitchService, upcastPartial<IParadisWorkspaceSwitchService>({ get activeStateKey() { return activeStateKey; } }));
		instantiationService.stub(IParadisPaneTokenService, { getTokenForInstance: () => 'token' });
		instantiationService.stub(IRemoteAgentService, { getConnection: () => null });
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(ISharedProcessService, upcastPartial<ISharedProcessService>({ getChannel: () => upcastPartial<IChannel>({ call: async () => { throw new Error('Method not found'); } }) }));

		const result = await paradisRunResumeBatch([session('a', 'here'), session('b', 'there'), session('c', 'far'), session('d', 'here')], false, host(
			async request => (await instantiationService.invokeFunction(paradisResumeAgentInWorkspace, request)).instanceId));

		const background = { viewColumn: -1, preserveFocus: true, paradisInactive: true };
		assert.deepStrictEqual({ terminals, activated, launched: result.launched.map(entry => [entry.session.id, entry.instanceId]) }, {
			terminals: [
				{ id: 1, cwd: '/here', location: background, sent: 'claude --permission-mode manual --resume a', space: 'here' },
				{ id: 2, cwd: '/there', location: background, sent: 'claude --permission-mode manual --resume b', space: 'there' },
				{ id: 3, cwd: '/far', location: background, sent: 'claude --permission-mode manual --resume c', space: 'far' },
				{ id: 4, cwd: '/here', location: background, sent: 'claude --permission-mode manual --resume d', space: 'here' },
			],
			activated: [],
			launched: [['a', 1], ['b', 2], ['c', 3], ['d', 4]],
		});
	});

	test('launches one at a time and does not launch a session that is already being launched', async () => {
		const gate = new DeferredPromise<void>();
		const events: string[] = [];
		const launch: IParadisResumeBatchHost['launch'] = async request => { events.push(`start:${request.sessionId}`); await gate.p; events.push(`end:${request.sessionId}`); return 1; };
		const first = paradisRunResumeBatch([session('a', 'here'), session('b', 'here')], false, host(launch));
		const second = await paradisRunResumeBatch([session('a', 'here')], false, host(launch));
		await gate.complete();
		await first;
		assert.deepStrictEqual({ events, second: second.failed.map(entry => entry.message) }, { events: ['start:a', 'end:a', 'start:b', 'end:b'], second: ['この会話は起動しているところです。'] });
	});

	test('reports a session or a space that is gone as a failure and goes on', async () => {
		const launched: string[] = [];
		const result = await paradisRunResumeBatch([session('gone', 'here'), session('a', 'removed'), session('b', 'here')], false, host(
			async request => { launched.push(request.sessionId); return 1; },
			{ current: candidate => candidate.id === 'gone' ? undefined : candidate },
		));
		assert.deepStrictEqual({ launched, failed: result.failed.map(entry => [entry.session.id, entry.message]) }, {
			launched: ['b'],
			failed: [['gone', 'この会話はセッション履歴に見つかりませんでした。'], ['a', 'このセッションのスペースは現在利用できません。']],
		});
	});

	test('puts the tabs in the order of the list although a background tab opens right after the active one', () => {
		const tab = (instanceId: number): TerminalEditorInput => Object.create(TerminalEditorInput.prototype, { terminalInstance: { value: upcastPartial<ITerminalInstance>({ instanceId }) } });
		const order = (active: number, others: number[]) => {
			const editors: EditorInput[] = [tab(active), ...others.map(tab)];
			const group = upcastPartial<IEditorGroup>({
				editors,
				// 本家の `doMoveEditorInsideGroup` と同じく、抜いてから入れる
				moveEditor: (editor, _target, options) => { editors.splice(editors.indexOf(editor), 1); editors.splice(options!.index!, 0, editor); return true; },
			});
			for (const id of [1, 2, 3]) {
				if (id !== active) { editors.splice(1, 0, tab(id)); }
				if (id > 1) { paradisPlaceResumeTabAfter([group], id - 1, id); }
			}
			return editors.map(editor => (editor as TerminalEditorInput).terminalInstance?.instanceId);
		};
		assert.deepStrictEqual({ withTabs: order(8, [9]), empty: order(1, []) }, { withTabs: [8, 1, 2, 3, 9], empty: [1, 2, 3] });
	});

	// 着けなかったのに前に出すと、ターミナルが今のスペースのタブとして紛れ込む
	test('brings nothing to the front when the move did not arrive or the space changed meanwhile', async () => {
		const run = async (active: string, arrives: boolean, destination: string, move: boolean) => {
			const events: string[] = [];
			let activeStateKey = active;
			await paradisRevealResumeBatch({
				workspaceSwitchService: {
					get activeStateKey() { return activeStateKey; }, pendingSwitchTargetKey: undefined,
					switchToStateKey: async stateKey => { events.push(`switch:${stateKey}`); if (arrives) { activeStateKey = stateKey; } },
				},
				terminalService: {
					getInstanceFromId: instanceId => upcastPartial<ITerminalInstance>({ instanceId, isDisposed: false }),
					focusInstance: async instance => { events.push(`focus:${instance.instanceId}`); },
				},
			}, [{ session: session('a', 'there'), instanceId: 1 }, { session: session('b', 'here'), instanceId: 2 }], destination, move);
			return events;
		};
		assert.deepStrictEqual({
			arrived: await run('here', true, 'there', true),
			interrupted: await run('here', false, 'there', true),
			stayed: await run('here', true, 'here', false),
			leftMeanwhile: await run('far', true, 'here', false),
			nothingThere: await run('far', true, 'far', false),
		}, { arrived: ['switch:there', 'focus:1'], interrupted: ['switch:there'], stayed: ['focus:2'], leftMeanwhile: [], nothingThere: [] });
	});
});
