// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import {
	buildRexSection,
	findRexPane,
	rexCanSend,
	rexDraftKey,
	rexNoticeFor,
	rexPaneState,
	rexPaneSubtitle,
	rexPaneTitle,
	rexShowsTerminal,
	type RexPaneStateInput,
	type RexState,
} from './rex.js';

const STATE: RexState = {
	enabled: true,
	access: 'input',
	server: 'running',
	version: '1.0.1',
	hosts: [{
		id: 'local',
		name: 'Mac',
		local: true,
		sessions: [
			{
				id: 's-build', name: 'build', windows: [
					{ id: 'w-editor', name: 'editor', panes: [{ id: 'p1', title: 'vim src/app.ts', command: 'vim' }, { id: 'p2', title: 'zsh', command: 'zsh' }] },
					{ id: 'w-server', name: 'server', panes: [{ id: 'p3', title: 'npm run dev', command: 'node' }] },
				],
			},
			{ id: 's-agents', name: 'agents', windows: [{ id: 'w-main', name: 'main', panes: [{ id: 'p4', title: '', command: 'claude' }] }] },
			{ id: 's-empty', name: 'empty', windows: [] },
		],
	}],
};

describe('buildRexSection', () => {
	test('セッションごとの段に、ウィンドウが複数のときだけウィンドウ名を補足に付ける', () => {
		const model = buildRexSection(STATE, '');
		expect(model.kind === 'list' ? {
			hostLabel: model.hostLabel,
			total: model.total,
			blocks: model.blocks.map(block => ({ key: block.key, rows: block.rows.map(row => `${row.pane.id}:${row.meta}`) })),
		} : model).toEqual({
			hostLabel: 'この Mac',
			total: 4,
			blocks: [
				{ key: 'rex:local:s-build', rows: ['p1:editor · ペイン 1', 'p2:editor · ペイン 2', 'p3:server · ペイン 1'] },
				{ key: 'rex:local:s-agents', rows: ['p4:ペイン 1'] },
			],
		});
	});

	test('出さない・案内・検索の絞り込み', () => {
		expect({
			none: buildRexSection(undefined, '').kind,
			off: buildRexSection({ ...STATE, enabled: false }, '').kind,
			deny: buildRexSection({ ...STATE, access: 'none' }, '').kind,
			notRunning: buildRexSection({ ...STATE, server: 'not-found' }, ''),
			tooOld: buildRexSection({ ...STATE, server: 'too-old' }, ''),
			notRunningSearched: buildRexSection({ ...STATE, server: 'not-found' }, 'vim').kind,
			error: buildRexSection({ ...STATE, server: 'error' }, '').kind,
			empty: buildRexSection({ ...STATE, hosts: [{ id: 'local', name: 'Mac', local: true, sessions: [] }] }, ''),
			query: (() => {
				const model = buildRexSection(STATE, ' CLAUDE ');
				return model.kind === 'list' ? model.blocks.map(block => block.rows.map(row => row.pane.id)) : model.kind;
			})(),
			noMatch: buildRexSection(STATE, 'nothing').kind,
		}).toEqual({
			none: 'hidden',
			off: 'hidden',
			deny: 'hidden',
			notRunning: { kind: 'notice', notice: 'not-running', hostLabel: 'この Mac' },
			tooOld: { kind: 'notice', notice: 'too-old', hostLabel: 'この Mac' },
			notRunningSearched: 'hidden',
			error: 'notice',
			empty: { kind: 'notice', notice: 'empty', hostLabel: 'この Mac' },
			query: [['p4']],
			noMatch: 'hidden',
		});
	});
});

describe('ペインの居場所と表示名', () => {
	test('findRexPane と見出しの補足', () => {
		const editor = findRexPane(STATE, 'local', 'p2');
		const agents = findRexPane(STATE, 'local', 'p4');
		expect({
			editor: editor !== undefined ? { session: editor.session.id, window: editor.window.id, index: editor.paneIndex, subtitle: rexPaneSubtitle(editor) } : undefined,
			agents: agents !== undefined ? rexPaneSubtitle(agents) : undefined,
			missing: findRexPane(STATE, 'local', 'gone'),
			otherHost: findRexPane(STATE, 'remote', 'p1'),
			titles: [rexPaneTitle({ id: 'a', title: '  ', command: 'claude' }), rexPaneTitle({ id: 'b', title: '' }), rexPaneTitle({ id: 'c', title: 'vim' })],
			draft: rexDraftKey('pc1', 'local', 'p1'),
		}).toEqual({
			editor: { session: 's-build', window: 'w-editor', index: 1, subtitle: 'Rex · build › editor' },
			agents: 'Rex · agents',
			missing: undefined,
			otherHost: undefined,
			titles: ['claude', 'ペイン', 'vim'],
			draft: 'pc1:rex:local:p1',
		});
	});
});

describe('rexPaneState', () => {
	const base: RexPaneStateInput = { pcSupported: true, state: STATE, relay: 'online', paneListed: true, phase: 'live', hadSnapshot: true };
	const cases: Record<string, Partial<RexPaneStateInput>> = {
		live: {},
		view: { state: { ...STATE, access: 'view' } },
		firstAttach: { phase: 'attaching', hadSnapshot: false },
		reattach: { phase: 'attaching' },
		relayConnecting: { relay: 'connecting' },
		relayOffline: { relay: 'offline' },
		relayOfflineBeforeSnapshot: { relay: 'offline', hadSnapshot: false },
		failed: { phase: 'failed' },
		failedBeforeSnapshot: { phase: 'failed', hadSnapshot: false },
		closedByStream: { phase: 'closed' },
		closedByList: { paneListed: false },
		listStaleWhileOffline: { paneListed: false, relay: 'offline' },
		off: { state: { ...STATE, enabled: false }, relay: 'offline' },
		deny: { state: { ...STATE, access: 'none' } },
		notRunning: { state: { ...STATE, server: 'not-found' } },
		rexTooOld: { state: { ...STATE, server: 'too-old' } },
		rexError: { state: { ...STATE, server: 'error' } },
		pcTooOld: { pcSupported: false, state: undefined },
		notYet: { state: undefined, phase: 'idle', hadSnapshot: false },
	};
	test('状態の優先順', () => {
		expect(Object.fromEntries(Object.entries(cases).map(([name, patch]) => [name, rexPaneState({ ...base, ...patch })]))).toEqual({
			live: 'live',
			view: 'view',
			firstAttach: 'connecting',
			reattach: 'retry',
			relayConnecting: 'retry',
			relayOffline: 'down',
			relayOfflineBeforeSnapshot: 'down',
			failed: 'down',
			failedBeforeSnapshot: 'down',
			closedByStream: 'closed',
			closedByList: 'closed',
			listStaleWhileOffline: 'down',
			off: 'off',
			deny: 'deny',
			notRunning: 'not-running',
			rexTooOld: 'rex-too-old',
			rexError: 'rex-error',
			pcTooOld: 'pc-too-old',
			notYet: 'connecting',
		});
	});

	test('入力できるのはライブだけ。ターミナルを残すのは配信の状態だけ', () => {
		const all = ['connecting', 'live', 'view', 'down', 'retry', 'closed', 'off', 'deny', 'not-running', 'rex-too-old', 'rex-error', 'pc-too-old'] as const;
		expect({
			send: all.filter(rexCanSend),
			terminal: all.filter(rexShowsTerminal),
			notices: all.filter(state => rexNoticeFor(state, 'Mac') !== undefined),
		}).toEqual({
			send: ['live'],
			terminal: ['connecting', 'live', 'view', 'down', 'retry'],
			notices: ['closed', 'off', 'deny', 'not-running', 'rex-too-old', 'rex-error', 'pc-too-old'],
		});
	});
});
