/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisRexAgentOfProcess, paradisRexAgentState, paradisRexReadClaudePidSession, paradisRexReadProcess } from '../../common/paradisRexAgent.js';
import { paradisParseRexServerMessage } from '../../common/paradisRexProtocol.js';

suite('ParadisRexAgent', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('手前のプロセスから Claude Code・Codex を見分ける', () => {
		const cases: [string, Record<string, unknown>][] = [
			// Rex の実測の形（試験のダミー）
			['dummy claude', { pid: 66744, name: 'claude', path: '/private/tmp/rex-chat-test/bin/claude', argv0: '/tmp/rex-chat-test/bin/claude', cwd: '/private/tmp/w' }],
			// 自前の配布（実体のファイル名が版の番号）
			['versioned', { pid: 10, name: '2.1.353', path: '/Users/example/.local/share/claude/versions/2.1.353', argv0: 'claude' }],
			['versioned without argv0', { pid: 10, name: '2.1.353', path: '/Users/example/.local/share/claude/versions/2.1.353' }],
			// 新しい配布（bundles の下の app）
			['bundle', { pid: 11, name: 'claude', path: '/Users/example/.local/share/claude/versions/bundles/2.1.348@x/claude.app/Contents/MacOS/claude' }],
			// npm の配布
			['npm claude', { pid: 12, name: 'node', path: '/opt/homebrew/bin/node', script: '/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js' }],
			['codex', { pid: 13, name: 'codex', path: '/opt/homebrew/bin/codex' }],
			['codex native', { pid: 14, name: 'codex-aarch64-apple-darwin', path: '/opt/homebrew/lib/node_modules/@openai/codex/vendor/codex-aarch64-apple-darwin' }],
			['npm codex', { pid: 15, name: 'node', script: '/usr/local/lib/node_modules/@openai/codex/bin/codex.js' }],
			['login shell', { pid: 16, name: 'zsh', path: '/bin/zsh', argv0: '-zsh' }],
			['vim', { pid: 17, name: 'vim', path: '/usr/bin/vim', cwd: '/Users/example/claude' }],
			['claude-like name', { pid: 18, name: 'claude-helper', path: '/usr/local/bin/claude-helper' }],
			['opencode', { pid: 19, name: 'opencode', path: '/Users/example/.opencode/bin/opencode' }],
			['npm opencode', { pid: 20, name: 'node', script: '/opt/homebrew/lib/node_modules/opencode-ai/bin/opencode' }],
			['agy', { pid: 21, name: 'agy', path: '/opt/homebrew/bin/agy', argv0: 'agy' }],
		];
		assert.deepStrictEqual(Object.fromEntries(cases.map(([label, value]) => [label, paradisRexAgentOfProcess(paradisRexReadProcess(value))])), {
			'dummy claude': 'claude',
			'versioned': 'claude',
			'versioned without argv0': 'claude',
			'bundle': 'claude',
			'npm claude': 'claude',
			'codex': 'codex',
			'codex native': 'codex',
			'npm codex': 'codex',
			'login shell': undefined,
			'vim': undefined,
			'claude-like name': undefined,
			'opencode': 'opencode',
			'npm opencode': 'opencode',
			'agy': 'antigravity',
		});
	});

	test('状態の点は Rex の知らせ → 写しの待ち → Claude Code の status → ターンの順に信じる', () => {
		assert.deepStrictEqual([
			paradisRexAgentState({ running: true, program: { state: 'blocked', waitKind: 'question' }, interaction: 'approval', claudeStatus: 'busy' }),
			paradisRexAgentState({ running: true, interaction: 'approval', claudeStatus: 'busy' }),
			paradisRexAgentState({ running: true, claudeStatus: 'busy' }),
			paradisRexAgentState({ running: true, claudeStatus: 'waiting' }),
			paradisRexAgentState({ running: true, claudeStatus: 'idle', turnActive: true }),
			paradisRexAgentState({ running: true, turnActive: true }),
			paradisRexAgentState({ running: true, bound: true }),
			paradisRexAgentState({ running: true }),
			paradisRexAgentState({ running: false, bound: true, claudeStatus: 'busy' }),
		], [
			{ state: 'blocked', waitKind: 'question' },
			{ state: 'blocked', waitKind: 'permission' },
			{ state: 'working' },
			{ state: 'blocked' },
			{ state: 'idle' },
			{ state: 'working' },
			{ state: 'idle' },
			undefined,
			undefined,
		]);
	});

	test('Claude Code の pid ごとのファイルは、pid が合い会話の id の形が正しいときだけ読む', () => {
		const id = '851eb9de-24a7-4fa2-88bb-b112d0d06fb0';
		assert.deepStrictEqual([
			paradisRexReadClaudePidSession(JSON.stringify({ pid: 5, sessionId: id, cwd: '/w', status: 'busy', extra: 1 }), 5),
			paradisRexReadClaudePidSession(JSON.stringify({ pid: 6, sessionId: id }), 5),
			paradisRexReadClaudePidSession(JSON.stringify({ pid: 5, sessionId: '../x' }), 5),
			paradisRexReadClaudePidSession('not json', 5),
		], [
			{ sessionId: id, status: 'busy', cwd: '/w' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('一覧のペインのエージェントは、形が合うものだけ読む（古いアプリは知らない項目として捨てる）', () => {
		const pane = (agent: unknown) => ({ pane: 'rex:local|block:01a28921-8d77-7a6b-a8a5-054e9765bc9f', blockId: 'block:01a28921-8d77-7a6b-a8a5-054e9765bc9f', label: 'shell', focused: true, agent });
		const list = paradisParseRexServerMessage({
			t: 'rex-list', rev: 1, status: 'ok', access: 'input',
			hosts: [{
				hostId: 'local', label: '', sessions: [{
					sessionId: 's', label: 'work', windows: [{
						windowId: 'w', label: 'editor', active: true, panes: [
							pane({ kind: 'claude', running: true, state: 'blocked', waitKind: 'permission', chat: { id: 1_000_000_000, token: 'rex-agent-x' } }),
							pane({ kind: 'codex', state: 'idle', waitKind: 'question', chat: { id: 1, token: 'rex-agent-y' } }),
							pane({ kind: 'vim', chat: { id: 1, token: 't' } }),
							pane({ kind: 'claude', chat: { id: -1, token: 't' } }),
							pane({ kind: 'claude', chat: { id: 1, token: '' } }),
							pane({ kind: 'opencode', running: true, unavailable: 'unsupported' }),
							pane({ kind: 'codex', unavailable: 'ambiguous' }),
							pane({ kind: 'antigravity' }),
							pane({ kind: 'codex', unavailable: 'other' }),
						],
					}],
				}],
			}],
		});
		assert.ok(list?.t === 'rex-list');
		assert.deepStrictEqual(list.hosts[0].sessions[0].windows[0].panes.map(item => item.agent), [
			{ kind: 'claude', chat: { id: 1_000_000_000, token: 'rex-agent-x' }, running: true, state: 'blocked', waitKind: 'permission' },
			{ kind: 'codex', chat: { id: 1, token: 'rex-agent-y' }, state: 'idle' },
			undefined,
			undefined,
			undefined,
			{ kind: 'opencode', unavailable: 'unsupported', running: true },
			{ kind: 'codex', unavailable: 'ambiguous' },
			undefined,
			undefined,
		]);
	});
});
