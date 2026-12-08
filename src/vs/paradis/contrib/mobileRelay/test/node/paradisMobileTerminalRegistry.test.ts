/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisMobileWindowRoute, paradisResolveMobileTerminalStateKey } from '../../common/paradisMobileRelay.js';
import { ParadisMobileTerminalRegistry } from '../../node/paradisMobileTerminalRegistry.js';

class CountingParadisMobileTerminalRegistry extends ParadisMobileTerminalRegistry {
	callCount = 0;

	override desktopState() {
		this.callCount++;
		return super.desktopState();
	}
}

suite('ParadisMobileTerminalRegistry', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('通常のsyncWindowはdesktopStateを2回だけ構築し、登録terminalを返す', () => {
		const registry = new CountingParadisMobileTerminalRegistry('desktop-epoch');
		const state = registry.syncWindow(1, 'window-session', 3, {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo' }],
			terminals: [{ terminalKey: 'terminal-key', id: 7, title: 'Terminal', ws: 'repo' }],
		});

		assert.strictEqual(registry.callCount, 2);
		assert.strictEqual(state.revision, 1);
		assert.deepStrictEqual(state.terminals, [{
			terminalKey: 'terminal-key',
			id: 7,
			title: 'Terminal',
			ws: '1:repo',
			windowId: 1,
			rendererGeneration: 3,
		}]);
	});

	test('エージェントと確かめる前の Bot のペインにも botId を付け、paneToken はモバイルへ送らない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		// 見回りのペイン（patrol-pane-token）は、エージェントが動き出すまで Bot のペインと知らせない
		registry.setBots({
			bots: [],
			botOfToken: token => token === 'bot-pane-token' || token === 'bot-agent-token' || token === 'patrol-pane-token' ? 'bot-1' : undefined,
			botOfUnconfirmedToken: token => token === 'bot-pane-token' ? 'bot-1' : undefined,
			panesKey: 'bot-1',
		});
		const state = registry.syncWindow(1, 'window-session', 1, {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo' }],
			terminals: [
				{ terminalKey: 'bot-starting', id: 1, title: 'リリース係', ws: 'repo', paneToken: 'bot-pane-token' },
				{ terminalKey: 'bot-agent', id: 2, title: 'claude', ws: 'repo', agent: true, agentToken: 'bot-agent-token' },
				{ terminalKey: 'plain', id: 3, title: 'zsh', ws: 'repo', paneToken: 'other-pane-token' },
				{ terminalKey: 'patrol-starting', id: 4, title: 'zsh', ws: 'repo', paneToken: 'patrol-pane-token' },
			],
		});
		assert.deepStrictEqual(state.terminals.map(terminal => ({ ...terminal })), [
			{ terminalKey: 'bot-starting', id: 1, title: 'リリース係', ws: '1:repo', windowId: 1, rendererGeneration: 1, botId: 'bot-1' },
			{ terminalKey: 'bot-agent', id: 2, title: 'claude', ws: '1:repo', agent: true, agentToken: 'bot-agent-token', windowId: 1, rendererGeneration: 1, botId: 'bot-1' },
			{ terminalKey: 'plain', id: 3, title: 'zsh', ws: '1:repo', windowId: 1, rendererGeneration: 1 },
			{ terminalKey: 'patrol-starting', id: 4, title: 'zsh', ws: '1:repo', windowId: 1, rendererGeneration: 1 },
		]);
		// paneToken だけが変わっても、モバイルから見える State は同じなので revision は進めない
		const again = registry.syncWindow(1, 'window-session', 1, {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo' }],
			terminals: [
				{ terminalKey: 'bot-starting', id: 1, title: 'リリース係', ws: 'repo', paneToken: 'bot-pane-token' },
				{ terminalKey: 'bot-agent', id: 2, title: 'claude', ws: 'repo', agent: true, agentToken: 'bot-agent-token' },
				{ terminalKey: 'plain', id: 3, title: 'zsh', ws: 'repo', paneToken: 'other-pane-token-2' },
				{ terminalKey: 'patrol-starting', id: 4, title: 'zsh', ws: 'repo', paneToken: 'patrol-pane-token' },
			],
		});
		assert.strictEqual(again.revision, state.revision);
	});

	test('binary upload対応をDesktop Stateで通知する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		assert.strictEqual(registry.desktopState().fsUploadEncoding, 'fs-binary-v1');
	});

	test('pending terminal ownershipをactive spaceへ推測しない', () => {
		assert.strictEqual(paradisResolveMobileTerminalStateKey(undefined, { kind: 'pending' }, 'space-b'), undefined);
		assert.strictEqual(paradisResolveMobileTerminalStateKey('space-a', { kind: 'pending' }, 'space-b'), 'space-a');
		assert.strictEqual(paradisResolveMobileTerminalStateKey(undefined, { kind: 'unscoped' }, 'space-b'), 'space-b');
	});

	test('同じ数値IDを持つ別ウィンドウのターミナルをterminalKeyで分離する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'window-session-1', 1, {
			activeWs: 'repo-a',
			workspaces: [{ id: 'repo-a', name: 'A' }],
			terminals: [{ terminalKey: 'terminal-a', id: 1, title: 'Codex A', ws: 'repo-a' }],
		});
		registry.syncWindow(2, 'window-session-2', 2, {
			activeWs: 'repo-b',
			workspaces: [{ id: 'repo-b', name: 'B' }],
			terminals: [{ terminalKey: 'terminal-b', id: 1, title: 'Codex B', ws: 'repo-b' }],
		});

		assert.deepStrictEqual(registry.ownerOf('terminal-a'), { windowId: 1, windowSession: 'window-session-1', rendererGeneration: 1, terminalId: 1 });
		assert.deepStrictEqual(registry.ownerOf('terminal-b'), { windowId: 2, windowSession: 'window-session-2', rendererGeneration: 2, terminalId: 1 });
		assert.deepStrictEqual(registry.desktopState().terminals.map(terminal => terminal.terminalKey), ['terminal-a', 'terminal-b']);
	});

	test('交代済みRenderer sessionからの解除を無視する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'old-session', 1, {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo' }],
			terminals: [{ terminalKey: 'terminal-key', id: 1, title: 'Before', ws: 'repo' }],
		});
		registry.syncWindow(1, 'new-session', 2, {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo' }],
			terminals: [{ terminalKey: 'terminal-key', id: 8, title: 'After', ws: 'repo' }],
		});

		assert.strictEqual(registry.removeWindow(1, 'old-session', 1), false);
		assert.deepStrictEqual(registry.ownerOf('terminal-key'), { windowId: 1, windowSession: 'new-session', rendererGeneration: 2, terminalId: 8 });
	});

	test('同じterminalKeyが複数ウィンドウに現れた場合はルーティングしない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		for (const windowId of [1, 2]) {
			registry.syncWindow(windowId, `session-${windowId}`, windowId, {
				activeWs: `repo-${windowId}`,
				workspaces: [{ id: `repo-${windowId}`, name: `Repo ${windowId}` }],
				terminals: [{ terminalKey: 'duplicate-key', id: windowId, title: `Terminal ${windowId}`, ws: `repo-${windowId}` }],
			});
		}

		assert.strictEqual(registry.ownerOf('duplicate-key'), undefined);
		assert.deepStrictEqual(registry.conflictingTerminalKeys(), ['duplicate-key']);
		assert.deepStrictEqual(registry.desktopState().terminals, []);

		assert.strictEqual(registry.removeWindow(2, 'session-2', 2), true);
		assert.deepStrictEqual(registry.ownerOf('duplicate-key'), { windowId: 1, windowSession: 'session-1', rendererGeneration: 1, terminalId: 1 });
		assert.deepStrictEqual(registry.desktopState().terminals.map(terminal => terminal.terminalKey), ['duplicate-key']);
	});

	test('登録済みウィンドウだけを作成先として公開する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(3, 'session', 1, { activeWs: 'repo', workspaces: [{ id: 'repo', name: 'Repo' }], terminals: [] });

		assert.strictEqual(registry.hasWindow(3), true);
		assert.strictEqual(registry.hasWindow(4), false);
		assert.deepStrictEqual(registry.leaseOfWindow(3), { windowId: 3, windowSession: 'session', rendererGeneration: 1 });
		assert.deepStrictEqual(registry.ownerOfWorkspace(3, 'repo'), { windowId: 3, windowSession: 'session', rendererGeneration: 1 });
		assert.strictEqual(registry.ownerOfWorkspace(3, 'missing'), undefined);
	});

	test('windowのhostをdesktopStateのrenderersへそのまま載せる（「接続先セグメント」向け）', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session-local', 1, {
			activeWs: undefined, workspaces: [], terminals: [], host: { kind: 'local', id: 'local' },
		});
		registry.syncWindow(2, 'session-remote', 1, {
			activeWs: undefined, workspaces: [], terminals: [], host: { kind: 'remote', id: 'ssh-remote+myserver', label: 'myserver' },
		});

		assert.deepStrictEqual(registry.desktopState().renderers, [
			{ windowId: 1, rendererGeneration: 1, ready: true, host: { kind: 'local', id: 'local' } },
			{ windowId: 2, rendererGeneration: 1, ready: true, host: { kind: 'remote', id: 'ssh-remote+myserver', label: 'myserver' } },
		]);
	});

	// このPCの機械の印は desktop state と手元のウィンドウの host に載せる。SSH のウィンドウの印は renderer が
	// 接続先へ聞いて載せてきたものをそのまま通す（手元の印で上書きしない）。
	test('このPCの機械の印を desktop state と手元のウィンドウの host に載せる', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session-local', 1, {
			activeWs: undefined, workspaces: [], terminals: [], host: { kind: 'local', id: 'local' },
		});
		registry.syncWindow(2, 'session-remote', 1, {
			activeWs: undefined, workspaces: [], terminals: [], host: { kind: 'remote', id: 'ssh-remote+myserver', label: 'myserver', machineIdHash: 'r'.repeat(64) },
		});
		const before = registry.desktopState();
		const changed = registry.setMachineIdHash('p'.repeat(64));
		const unchanged = registry.setMachineIdHash('p'.repeat(64));
		const after = registry.desktopState();

		assert.deepStrictEqual({ before: before.machineIdHash, changed, unchanged, revisionAdvanced: after.revision > before.revision, machineIdHash: after.machineIdHash, renderers: after.renderers }, {
			before: undefined,
			changed: true,
			unchanged: false,
			revisionAdvanced: true,
			machineIdHash: 'p'.repeat(64),
			renderers: [
				{ windowId: 1, rendererGeneration: 1, ready: true, host: { kind: 'local', id: 'local', machineIdHash: 'p'.repeat(64) } },
				{ windowId: 2, rendererGeneration: 1, ready: true, host: { kind: 'remote', id: 'ssh-remote+myserver', label: 'myserver', machineIdHash: 'r'.repeat(64) } },
			],
		});
	});

	test('PC のおやすみモードを desktop state に載せ、変わったときだけ revision を進める', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session-local', 1, { activeWs: undefined, workspaces: [], terminals: [] });
		const before = registry.desktopState();
		const turnedOn = registry.setDoNotDisturb({ enabled: true, until: 1_800_000_000_000 });
		const sameAgain = registry.setDoNotDisturb({ enabled: true, until: 1_800_000_000_000 });
		const on = registry.desktopState();
		const turnedOff = registry.setDoNotDisturb({ enabled: false });
		const off = registry.desktopState();

		assert.deepStrictEqual({
			before: before.doNotDisturb, turnedOn, sameAgain, turnedOff,
			on: on.doNotDisturb, off: off.doNotDisturb,
			revisions: [on.revision - before.revision, off.revision - on.revision],
		}, {
			before: undefined, turnedOn: true, sameAgain: false, turnedOff: true,
			on: { enabled: true, until: 1_800_000_000_000 }, off: { enabled: false },
			revisions: [1, 1],
		});
	});

	test('host未配信のウィンドウ（旧PC・state未同期）はrenderersにhostを持たない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session', 1, { activeWs: undefined, workspaces: [], terminals: [] });

		assert.deepStrictEqual(registry.desktopState().renderers, [{ windowId: 1, rendererGeneration: 1, ready: true }]);
	});

	test('readyOwnerOfWindowはワークスペースを持たないウィンドウ宛のリクエストをrendererGeneration一致でだけ配送する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(3, 'session', 2, { activeWs: undefined, workspaces: [], terminals: [] });

		assert.deepStrictEqual(registry.readyOwnerOfWindow(3, 2), { windowId: 3, windowSession: 'session', rendererGeneration: 2 });
		// 世代不一致（reload後の古い宛先）は配送しない。
		assert.strictEqual(registry.readyOwnerOfWindow(3, 1), undefined);
		// 未登録のwindowIdも配送しない。
		assert.strictEqual(registry.readyOwnerOfWindow(4, 2), undefined);
	});

	test('readyOwnerOfWindowはpane同期完了前（未ready）のウィンドウへ配送しない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session', 1, { activeWs: undefined, workspaces: [], terminals: [] }, undefined, false);

		assert.strictEqual(registry.readyOwnerOfWindow(1, 1), undefined);
		assert.strictEqual(registry.markWindowReady(1, 'session', 1), true);
		assert.deepStrictEqual(registry.readyOwnerOfWindow(1, 1), { windowId: 1, windowSession: 'session', rendererGeneration: 1 });
	});

	test('交代済みRenderer sessionを現在のleaseとして返さない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(3, 'old-session', 1, { activeWs: undefined, workspaces: [], terminals: [] });
		registry.syncWindow(3, 'new-session', 2, { activeWs: undefined, workspaces: [], terminals: [] });

		assert.deepStrictEqual(registry.leaseOfWindow(3), { windowId: 3, windowSession: 'new-session', rendererGeneration: 2 });
		assert.strictEqual(paradisMobileWindowRoute(3, 'new-session', 2), 'window:3:2:new-session');
	});

	test('状態変更ごとにrevisionを増やしdesktopEpochを維持する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const before = registry.desktopState();
		registry.syncWindow(1, 'session', 1, { activeWs: undefined, workspaces: [], terminals: [] });
		const after = registry.desktopState();

		assert.strictEqual(before.desktopEpoch, 'desktop-epoch');
		assert.strictEqual(after.desktopEpoch, 'desktop-epoch');
		assert.strictEqual(after.revision, before.revision + 1);
	});

	test('同じleaseと同じWindow Stateの再同期ではrevisionを増やさない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const state = {
			activeWs: 'repo',
			workspaces: [{ id: 'repo', name: 'Repo', branch: 'main' }],
			terminals: [{ terminalKey: 'terminal', id: 1, title: 'Terminal', ws: 'repo', cols: 120, rows: 40 }],
		};
		const first = registry.syncWindow(1, 'session', 1, state);
		const second = registry.syncWindow(1, 'session', 1, state);

		assert.strictEqual(second.revision, first.revision);
		assert.deepStrictEqual(second, first);
	});

	test('validation metadataだけの更新ではrevisionを増やさない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const state = { activeWs: undefined, workspaces: [], terminals: [] };
		const first = registry.syncWindow(1, 'session', 1, state, { valid: true, manifestRevision: 1, windowRevision: 1 });
		const second = registry.syncWindow(1, 'session', 1, state, { valid: true, manifestRevision: 2, windowRevision: 2 });

		assert.strictEqual(second.revision, first.revision);
		assert.deepStrictEqual(second, first);
	});

	test('公開Stateの内容・順序・Renderer generationの変化ではrevisionを増やす', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const initial = registry.syncWindow(1, 'session', 1, {
			activeWs: 'repo-a',
			workspaces: [{ id: 'repo-a', name: 'A' }, { id: 'repo-b', name: 'B' }],
			terminals: [{ terminalKey: 'terminal', id: 1, title: 'Before', ws: 'repo-a' }],
		});
		const contentChanged = registry.syncWindow(1, 'session', 1, {
			activeWs: 'repo-a',
			workspaces: [{ id: 'repo-a', name: 'A' }, { id: 'repo-b', name: 'B' }],
			terminals: [{ terminalKey: 'terminal', id: 1, title: 'After', ws: 'repo-a' }],
		});
		const orderChanged = registry.syncWindow(1, 'session', 1, {
			activeWs: 'repo-a',
			workspaces: [{ id: 'repo-b', name: 'B' }, { id: 'repo-a', name: 'A' }],
			terminals: [{ terminalKey: 'terminal', id: 1, title: 'After', ws: 'repo-a' }],
		});
		const generationChanged = registry.syncWindow(1, 'new-session', 2, {
			activeWs: 'repo-a',
			workspaces: [{ id: 'repo-b', name: 'B' }, { id: 'repo-a', name: 'A' }],
			terminals: [{ terminalKey: 'terminal', id: 1, title: 'After', ws: 'repo-a' }],
		});

		assert.strictEqual(contentChanged.revision, initial.revision + 1);
		assert.strictEqual(orderChanged.revision, contentChanged.revision + 1);
		assert.strictEqual(generationChanged.revision, orderChanged.revision + 1);
	});

	test('validationでcompleteが変化する場合は同じWindow Stateでもrevisionを増やす', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const state = { activeWs: undefined, workspaces: [], terminals: [] };
		registry.syncWindow(1, 'session', 1, state, { valid: true, manifestRevision: 1, windowRevision: 1 });
		registry.reconcile({
			revision: 1,
			entries: [{ windowId: 1, windowSession: 'session', rendererGeneration: 1, windowRevision: 1, claimed: true }],
		});
		const complete = registry.desktopState();
		const pendingNewManifest = registry.syncWindow(1, 'session', 1, state, { valid: true, manifestRevision: 2, windowRevision: 2 });

		assert.strictEqual(complete.complete, true);
		assert.strictEqual(pendingNewManifest.complete, false);
		assert.strictEqual(pendingNewManifest.revision, complete.revision + 1);
	});

	test('新Rendererの後から届いた旧Rendererの初回syncで世代を巻き戻さない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'new-session', 2, {
			activeWs: undefined, workspaces: [], terminals: [{ terminalKey: 'new-terminal', id: 2, title: 'new' }],
		});
		registry.syncWindow(1, 'old-session', 1, {
			activeWs: undefined, workspaces: [], terminals: [{ terminalKey: 'old-terminal', id: 1, title: 'old' }],
		});

		assert.deepStrictEqual(registry.leaseOfWindow(1), { windowId: 1, windowSession: 'new-session', rendererGeneration: 2 });
		assert.strictEqual(registry.ownerOf('old-terminal'), undefined);
		assert.strictEqual(registry.ownerOf('new-terminal')?.rendererGeneration, 2);
	});

	test('active manifestの全leaseが同期済みの時だけdesktop stateをcompleteにする', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		// 起動直後（window未観測）のstateをcompleteにすると、PC再起動のたびに
		// 「complete:true・空」のstateがモバイルのキャッシュを破壊的に消してしまう。
		assert.strictEqual(registry.isComplete(), false);
		registry.syncWindow(1, 'one', 1, { activeWs: undefined, workspaces: [], terminals: [] });
		const manifest = {
			revision: 1, entries: [
				{ windowId: 1, windowSession: 'one', rendererGeneration: 1, windowRevision: 1, claimed: true },
				{ windowId: 2, windowSession: 'two', rendererGeneration: 2, windowRevision: 1, claimed: true },
			]
		};

		registry.reconcile(manifest);
		assert.strictEqual(registry.desktopState().complete, false);
		registry.syncWindow(2, 'two', 2, { activeWs: undefined, workspaces: [], terminals: [] });
		assert.strictEqual(registry.desktopState().complete, true);
		assert.deepStrictEqual(registry.desktopState().renderers, [
			{ windowId: 1, rendererGeneration: 1, ready: true },
			{ windowId: 2, rendererGeneration: 2, ready: true },
		]);
	});

	test('pending Rendererをcompleteに数えず古いmanifestで新stateを除去しない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		const validation = { valid: true, manifestRevision: 3, windowRevision: 3 };
		registry.syncWindow(1, 'new', 2, { activeWs: undefined, workspaces: [], terminals: [] }, validation);
		registry.reconcile({ revision: 2, entries: [{ windowId: 1, rendererGeneration: 1, windowRevision: 2, claimed: false }] });
		assert.deepStrictEqual(registry.leaseOfWindow(1), { windowId: 1, windowSession: 'new', rendererGeneration: 2 });

		registry.reconcile({ revision: 4, entries: [{ windowId: 1, rendererGeneration: 3, windowRevision: 4, claimed: false }] });
		assert.strictEqual(registry.leaseOfWindow(1), undefined);
		assert.strictEqual(registry.desktopState().complete, false);
		assert.deepStrictEqual(registry.desktopState().renderers, [{ windowId: 1, rendererGeneration: 3, ready: false }]);
	});

	test('pane同期完了まではRendererとterminal ownerをreadyにしない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'session', 2, {
			activeWs: undefined,
			workspaces: [],
			terminals: [{ terminalKey: 'terminal', id: 7, title: 'Terminal' }],
		}, undefined, false);

		assert.deepStrictEqual(registry.desktopState().renderers, [{ windowId: 1, rendererGeneration: 2, ready: false }]);
		assert.strictEqual(registry.ownerOf('terminal'), undefined);
		assert.strictEqual(registry.markWindowReady(1, 'session', 2), true);
		assert.deepStrictEqual(registry.desktopState().renderers, [{ windowId: 1, rendererGeneration: 2, ready: true }]);
		assert.strictEqual(registry.ownerOf('terminal')?.terminalId, 7);
	});

	test('新しいvalidation済みwindowを保持しながら古いfull manifestの別windowを統合する', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'new-a', 3, { activeWs: undefined, workspaces: [], terminals: [] }, { valid: true, manifestRevision: 3, windowRevision: 3 });
		registry.syncWindow(2, 'window-b', 2, { activeWs: undefined, workspaces: [], terminals: [] }, { valid: true, manifestRevision: 2, windowRevision: 2 });

		registry.reconcile({
			revision: 2, entries: [
				{ windowId: 1, rendererGeneration: 2, windowRevision: 2, claimed: false },
				{ windowId: 2, rendererGeneration: 2, windowRevision: 2, claimed: true, windowSession: 'window-b' },
			]
		});

		assert.deepStrictEqual(registry.leaseOfWindow(1), { windowId: 1, windowSession: 'new-a', rendererGeneration: 3 });
		assert.deepStrictEqual(registry.leaseOfWindow(2), { windowId: 2, windowSession: 'window-b', rendererGeneration: 2 });
		assert.strictEqual(registry.desktopState().complete, false);
	});

	test('最後のwindow破棄後は空のcomplete stateでモバイルの旧状態を削除できる', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.syncWindow(1, 'closed', 1, {
			activeWs: undefined,
			workspaces: [],
			terminals: [{ terminalKey: 'closed-terminal', id: 1, title: 'closed' }],
		});

		const removed = registry.reconcile({ revision: 1, entries: [] });
		assert.deepStrictEqual(removed, [{ windowId: 1, windowSession: 'closed', rendererGeneration: 1 }]);
		assert.strictEqual(registry.desktopState().complete, true);
		assert.deepStrictEqual(registry.desktopState().terminals, []);
	});

	test('新しいfull manifestで削除済みのwindowを遅延した古いmanifestから復活させない', () => {
		const registry = new ParadisMobileTerminalRegistry('desktop-epoch');
		registry.reconcile({
			revision: 2, entries: [
				{ windowId: 1, windowSession: 'old', rendererGeneration: 1, windowRevision: 2, claimed: true },
			]
		});
		registry.reconcile({ revision: 3, entries: [] });
		registry.reconcile({
			revision: 2, entries: [
				{ windowId: 1, windowSession: 'old', rendererGeneration: 1, windowRevision: 2, claimed: true },
			]
		});

		assert.deepStrictEqual(registry.desktopState().renderers, []);
		assert.strictEqual(registry.desktopState().complete, true);
	});
});
