// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import type { WorkspaceState } from '../../store.js';
import { mergeNotificationLists, notificationBody, notificationKindLabel, notificationPcName, notificationTarget, notificationTitle } from './notificationListModel.js';

const workspace: WorkspaceState = {
	protocolVersion: 4,
	desktopEpoch: 'epoch',
	revision: 1,
	complete: true,
	renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }],
	activeWs: '1:w1',
	workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'app' }, { id: '1:w2', sourceId: 'w2', windowId: 1, name: 'docs' }],
	terminals: [{ terminalKey: 'terminal-a', id: 1, windowId: 1, rendererGeneration: 1, title: 'claude', ws: '1:w2', agent: true, agentStatus: 'question' }],
};

describe('notificationTitle / notificationBody', () => {
	it('出来事の名前をスペースの名前の頭に付ける', () => {
		expect(notificationKindLabel('agent-question')).toBe('要対応');
		expect(notificationTitle({ kind: 'agent-done', title: 'docs' })).toBe('完了 · docs');
	});

	it('エージェントの種類があれば本文の頭に付ける', () => {
		expect(notificationBody({ subtitle: 'Claude', body: '終わりました' })).toBe('Claude · 終わりました');
		expect(notificationBody({ body: '終わりました' })).toBe('終わりました');
	});
});

/** 見ている PC は pc-a。pc-b は別の PC（状態を受けている）、pc-c は状態がまだ届いていない PC。 */
function context(workspaces: Record<string, WorkspaceState | undefined>) {
	return { activePcId: 'pc-a' as string | undefined, pcIds: ['pc-a', 'pc-b', 'pc-c'], workspaceOf: (pcId: string) => workspaces[pcId] };
}

const otherWorkspace: WorkspaceState = {
	...workspace,
	workspaces: [{ id: '2:w9', sourceId: 'w9', windowId: 2, name: 'relay' }],
	terminals: [{ terminalKey: 'terminal-b', id: 9, windowId: 2, rendererGeneration: 1, title: 'codex', ws: '2:w9', agent: true, agentStatus: 'done' }],
};

describe('notificationPcName', () => {
	const pcs = [{ id: 'pc-a', name: 'Mac Studio' }, { id: 'pc-b', name: 'MacBook Pro' }];

	it('PC が2台以上のときだけ、通知の PC の名前を出す', () => {
		expect([
			notificationPcName({ pcId: 'pc-b' }, pcs, 'pc-a'),
			notificationPcName({}, pcs, 'pc-a'),
			notificationPcName({ pcId: 'pc-x' }, pcs, 'pc-a'),
			notificationPcName({ pcId: 'pc-a' }, pcs.slice(0, 1), 'pc-a'),
		]).toEqual(['MacBook Pro', 'Mac Studio', undefined, undefined]);
	});
});

describe('notificationTarget', () => {
	it('見ている PC のエージェントの通知は、選択も合わせてそのスペースのセッションを開く', () => {
		expect(notificationTarget({ kind: 'agent-question', terminalKey: 'terminal-a', ws: '1:w1' }, context({ 'pc-a': workspace }), 'tok')).toEqual({
			kind: 'session',
			href: { pathname: '/pc/[pcId]/session/[spaceId]', params: { pcId: 'pc-a', spaceId: '1:w2', tab: 'terminal:terminal-a', latest: 'tok' } },
			spaceId: '1:w2',
			terminalKey: 'terminal-a',
			select: true,
		});
	});

	it('見ていない PC の通知は、その PC の状態で判定し、選択は書き換えない', () => {
		const ctx = context({ 'pc-a': workspace, 'pc-b': otherWorkspace });
		expect([
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-b', pcId: 'pc-b' }, ctx, 'tok'),
			// 見ている PC にあるエージェントでも、通知の PC に無ければもう無い
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-a', pcId: 'pc-b' }, ctx, 'tok'),
		]).toEqual([
			{
				kind: 'session',
				href: { pathname: '/pc/[pcId]/session/[spaceId]', params: { pcId: 'pc-b', spaceId: '2:w9', tab: 'terminal:terminal-b', latest: 'tok' } },
				spaceId: '2:w9',
				terminalKey: 'terminal-b',
				select: false,
			},
			{ kind: 'missing' },
		]);
	});

	it('状態が届いていない見ていない PC は、通知を残してその PC の画面を開く', () => {
		expect(notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-b', pcId: 'pc-c' }, context({ 'pc-a': workspace }), 'tok')).toEqual({
			kind: 'pc',
			href: { pathname: '/pc/[pcId]', params: { pcId: 'pc-c' } },
			dismiss: false,
		});
	});

	it('ペアリングを解除した PC の通知は missing', () => {
		expect([
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-a', pcId: 'pc-gone' }, context({ 'pc-a': workspace }), 'tok'),
			notificationTarget({ kind: 'disconnected', pcId: 'pc-gone' }, context({ 'pc-a': workspace }), 'tok'),
		]).toEqual([{ kind: 'missing' }, { kind: 'missing' }]);
	});

	it('PC の切断の通知は、その PC の画面を開く', () => {
		expect(notificationTarget({ kind: 'disconnected', pcId: 'pc-b' }, context({ 'pc-a': workspace }), 'tok')).toEqual({
			kind: 'pc',
			href: { pathname: '/pc/[pcId]', params: { pcId: 'pc-b' } },
			dismiss: true,
		});
	});

	it('見ている PC の状態が揃うまでは待ち、もう無いエージェントは missing', () => {
		expect([
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-a' }, context({}), 'tok'),
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-x' }, context({ 'pc-a': workspace }), 'tok'),
			notificationTarget({ kind: 'agent-done', terminalKey: 'terminal-a' }, { ...context({ 'pc-a': workspace }), activePcId: undefined }, 'tok'),
		]).toEqual([{ kind: 'wait' }, { kind: 'missing' }, { kind: 'missing' }]);
	});
});

describe('mergeNotificationLists', () => {
	const n = (id: string, at: number, pcId?: string) => ({ kind: 'agent-done' as const, id, title: 'app', body: 'done', at, ...(pcId !== undefined ? { pcId } : {}) });

	it('全部の PC の通知を新しい順にまとめ、PC の載っていない通知には届いた PC を入れる。台帳に無い PC は出さない', () => {
		const merged = mergeNotificationLists(
			[n('a1', 10), n('a2', 30, 'pc-a')],
			'pc-a',
			{ 'pc-a': [n('stale', 99, 'pc-a')], 'pc-b': [n('b1', 20), n('a2', 30, 'pc-a')], 'pc-gone': [n('g1', 50)] },
			['pc-a', 'pc-b'],
		);
		expect(merged.map(entry => [entry.notification.id, entry.pcId, entry.notification.pcId])).toEqual([
			['a2', 'pc-a', 'pc-a'],
			['b1', 'pc-b', 'pc-b'],
			['a1', 'pc-a', 'pc-a'],
		]);
	});
});
