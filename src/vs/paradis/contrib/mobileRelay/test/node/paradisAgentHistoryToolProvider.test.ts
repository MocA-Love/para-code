/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisAgentChatMessage, IParadisAgentChatView } from '../../../agentChat/common/paradisAgentChat.js';
import { IParadisMcpToolCallContext, ParadisMcpCallerKind } from '../../../agentBrowser/common/paradisMcpToolProvider.js';
import { paradisAgentIdeTerminalId } from '../../../agentIde/common/paradisAgentIde.js';
import { ParadisAgentHistoryToolProvider, paradisSliceAgentHistory } from '../../node/paradisAgentHistoryToolProvider.js';

function message(rev: number, kind: IParadisAgentChatMessage['kind'], text: string): IParadisAgentChatMessage {
	return { rev, role: kind === 'tool_result' ? 'tool' : kind === 'text' && rev % 2 === 0 ? 'user' : 'assistant', kind, text, ts: 1766120000000 + rev };
}

function view(token: string, messages: readonly IParadisAgentChatMessage[]): IParadisAgentChatView {
	// rev は次に振る番号（最後の発言の rev + 1）
	return { token, agent: 'claude', epoch: 'e1', rev: (messages[messages.length - 1]?.rev ?? 0) + 1, reset: false, messages, live: { phase: 'tool', source: 'hook', startedAt: 1, updatedAt: 2, tool: 'Bash', detail: 'cat .env' }, interaction: token === 'pane-other' ? { kind: 'approval', id: 'a1', title: 'Bash', detail: 'rm -rf build', request: { kind: 'bash', command: 'rm -rf build' } as never } : { kind: 'question', id: 'q1' }, busy: false, info: { model: 'claude-opus-5-5' } };
}

function context(caller: ParadisMcpCallerKind, terminals: readonly object[], spaces: readonly object[] = []): IParadisMcpToolCallContext {
	return {
		classifyCaller: async () => caller,
		callOwningWindow: async (request: { readonly args: readonly [string, { readonly op: string }] }) => ({ ok: true, value: { ok: true, data: request.args[1].op === 'listSpaces' ? { spaces } : { terminals } } }),
	} as unknown as IParadisMcpToolCallContext;
}

function json(result: unknown): Record<string, unknown> {
	const text = (result as { content: { text: string }[] }).content[0].text;
	return JSON.parse(text) as Record<string, unknown>;
}

suite('paradisAgentHistoryToolProvider', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const own = 'pane-own';
	const sameSpace = 'pane-same';
	const otherSpace = 'pane-other';
	const hidden = 'pane-hidden';
	const messages = [message(1, 'text', 'fix the test'), message(2, 'thinking', 'secret plan'), message(3, 'tool_use', 'npm test'), message(4, 'tool_result', 'API_KEY=abc'), message(5, 'text', 'done'), message(6, 'text', '<bash-input>cat .env</bash-input><bash-stdout>TOKEN=xyz</bash-stdout><bash-stderr></bash-stderr>')];
	const chats = new Map([own, sameSpace, otherSpace, hidden].map(token => [token, view(token, messages)]));
	const provider = new ParadisAgentHistoryToolProvider({
		tokens: () => [own, sameSpace, otherSpace, hidden],
		chat: async token => chats.get(token),
		readOtherSpaces: () => false,
	});
	// 窓が返す「読めるターミナル」（hidden は載らない）
	const terminals = [
		{ id: paradisAgentIdeTerminalId(own), title: 'claude', space: 's1', space_name: 'para-code', status: 'idle', self: true },
		{ id: paradisAgentIdeTerminalId(sameSpace), title: 'codex', space: 's1', space_name: 'para-code', status: 'working' },
		{ id: paradisAgentIdeTerminalId(otherSpace), title: 'claude', space: 's2', space_name: 'mobile', status: 'idle' },
	];

	test('lists only the conversations in terminals the caller can read, and refuses an unverified caller', async () => {
		const listed = json(await provider.callTool(own, 'list_agent_sessions', {}, undefined, context('pane', terminals)));
		const refused = await provider.callTool(own, 'list_agent_sessions', {}, undefined, context('unverified', terminals)) as { isError?: boolean };
		const notMine = await provider.callTool(own, 'other_tool', {}, undefined, context('pane', terminals));
		assert.deepStrictEqual({
			schema: listed.schema,
			sessions: (listed.sessions as { terminal: string; space_name: string; model: string; waiting_for: string; self?: boolean }[]).map(session => [session.space_name, session.model, session.waiting_for, session.self === true]),
			hiddenListed: (listed.sessions as { terminal: string }[]).some(session => session.terminal === paradisAgentIdeTerminalId(hidden)),
			refused: refused.isError,
			notMine,
		}, {
			schema: 'para.agent.sessions/1',
			sessions: [['para-code', 'claude-opus-5-5', 'question', true], ['para-code', 'claude-opus-5-5', 'question', false], ['mobile', 'claude-opus-5-5', 'approval', false]],
			hiddenListed: false,
			refused: true,
			notMine: undefined,
		});
	});

	test('reads a conversation with tool output hidden by default, shown only in the caller\'s own space, and never for a hidden terminal', async () => {
		const read = async (token: string, args: object, caller: ParadisMcpCallerKind = 'pane') => json(await provider.callTool(own, 'read_agent_history', { terminal: paradisAgentIdeTerminalId(token), ...args }, undefined, context(caller, terminals)));
		const texts = (result: Record<string, unknown>) => (result.messages as { kind: string; text: string; redacted?: boolean }[]).map(entry => entry.redacted ? `${entry.kind}:<hidden>` : `${entry.kind}:${entry.text}`);
		const plain = await read(sameSpace, {});
		const shown = await read(sameSpace, { include_tool_output: true });
		const other = await read(otherSpace, { include_tool_output: true });
		const newer = await read(own, { epoch: 'e1', after_rev: 5 });
		const reset = await read(own, { epoch: 'old', after_rev: 3, limit: 2 });
		const tunnel = await read(sameSpace, { include_tool_output: true }, 'tunnel');
		const hiddenRead = await provider.callTool(own, 'read_agent_history', { terminal: paradisAgentIdeTerminalId(hidden) }, undefined, context('pane', terminals)) as { isError?: boolean };
		assert.deepStrictEqual({
			plain: texts(plain),
			shown: texts(shown),
			other: [texts(other), other.note !== undefined],
			newer: texts(newer),
			reset: [reset.reset, texts(reset), reset.more_before],
			tunnel: texts(tunnel).slice(3, 4),
			pending: plain.pending,
			otherPending: other.pending,
			live: [plain.live, shown.live],
			hiddenRead: hiddenRead.isError,
		}, {
			plain: ['text:fix the test', 'thinking:<hidden>', 'tool_use:npm test', 'tool_result:<hidden>', 'text:done', 'text:<hidden>'],
			shown: ['text:fix the test', 'thinking:secret plan', 'tool_use:npm test', 'tool_result:API_KEY=abc', 'text:done', 'text:<bash-input>cat .env</bash-input><bash-stdout>TOKEN=xyz</bash-stdout><bash-stderr></bash-stderr>'],
			other: [['text:fix the test', 'thinking:<hidden>', 'tool_use:npm test', 'tool_result:<hidden>', 'text:done', 'text:<hidden>'], true],
			newer: ['text:done', 'text:<hidden>'],
			reset: [true, ['text:done', 'text:<hidden>'], true],
			tunnel: ['tool_result:<hidden>'],
			pending: { kind: 'question', id: 'q1' },
			otherPending: { kind: 'approval', id: 'a1', title: 'Bash' },
			live: [{ phase: 'tool', source: 'hook', startedAt: 1, updatedAt: 2, tool: 'Bash' }, { phase: 'tool', source: 'hook', startedAt: 1, updatedAt: 2, tool: 'Bash', detail: 'cat .env' }],
			hiddenRead: true,
		});
	});

	test('slices by revision and keeps the newest messages within the limit', () => {
		const result = paradisSliceAgentHistory(messages, 1, 5, 2);
		assert.deepStrictEqual({ revs: result.messages.map(entry => entry.rev), more: result.more }, { revs: [3, 4], more: true });
	});
	test('waits with wait_seconds until a new message arrives, and answers at once without a cursor', async () => {
		let reads = 0;
		const base = view(own, messages);
		const waiting = new ParadisAgentHistoryToolProvider({
			tokens: () => [own],
			// 3 回目の読み取りで新しい発言が届く
			chat: async () => ++reads >= 3 ? { ...base, rev: base.rev + 1, messages: [...messages, message(7, 'text', 'new')] } : base,
			readOtherSpaces: () => false,
		});
		const startedAt = Date.now();
		const answer = json(await waiting.callTool(own, 'read_agent_history', { terminal: paradisAgentIdeTerminalId(own), epoch: 'e1', after_rev: base.rev, wait_seconds: 5 }, undefined, context('pane', terminals)));
		const waited = Date.now() - startedAt;
		assert.deepStrictEqual({ texts: (answer.messages as { text: string }[]).map(entry => entry.text), reads, waitedSomething: waited >= 900 && waited < 4000 }, { texts: ['new'], reads: 3, waitedSomething: true });
	});
	test('lists past conversations only of the spaces the caller can read, and reads one back from its log with paging and hidden tool output', async () => {
		const spaces = [{ space: 's1', name: 'para-code', path: '/repo/para-code', current: true }, { space: 's2', name: 'mobile', path: '/repo/mobile' }];
		const pastSessions = [
			{ catalogId: 'c-own', id: 'x1', agent: 'claude', title: 'fix the test', preview: '', cwd: '/repo/para-code', spaceStateKey: 's1', spaceName: 'para-code', currentSpace: true, updatedAt: 20, archived: false },
			{ catalogId: 'c-other', id: 'x2', agent: 'codex', title: 'other space', preview: '', cwd: '/repo/mobile', spaceStateKey: 's2', spaceName: 'mobile', currentSpace: false, updatedAt: 30, archived: false },
			{ catalogId: 'c-open', id: 'x3', agent: 'opencode', title: 'opencode', preview: '', cwd: '/repo/para-code', spaceStateKey: 's1', spaceName: 'para-code', currentSpace: true, updatedAt: 10, archived: false },
		];
		let askedSpaces: readonly string[] = [];
		let readOthers = false;
		const reads: (string | undefined)[] = [];
		const withPast = new ParadisAgentHistoryToolProvider({
			tokens: () => [],
			chat: async () => undefined,
			readOtherSpaces: () => readOthers,
			past: {
				list: async requested => { askedSpaces = requested.map(space => space.stateKey); return pastSessions as never; },
				launchedInParaCode: async (_agent, sessionId) => sessionId === 'x1',
				read: async (_id, _agent, before) => { reads.push(before); return before === undefined ? { messages: [message(-1, 'tool_result', 'API_KEY=abc'), message(0, 'text', 'done')], older: 'f:10:0' } : { messages: [message(-2, 'text', 'first')] }; },
			},
		});
		const call = async (name: string, args: object) => json(await withPast.callTool(own, name, args, undefined, context('pane', terminals, spaces)));
		const own1 = await call('list_agent_sessions', { include_past: true });
		const ownAsked = askedSpaces;
		const latest = await call('read_agent_history', { session: 'c-own' });
		const older = await call('read_agent_history', { session: 'c-own', before: latest.older, include_tool_output: true });
		const otherRefused = await withPast.callTool(own, 'read_agent_history', { session: 'c-other' }, undefined, context('pane', terminals, spaces)) as { isError?: boolean };
		const openCode = await withPast.callTool(own, 'read_agent_history', { session: 'c-open' }, undefined, context('pane', terminals, spaces)) as { isError?: boolean };
		readOthers = true;
		const all = await call('list_agent_sessions', { include_past: true, limit: 1 });
		assert.deepStrictEqual({
			own: [(own1.past as { session: string; source: string }[]).map(entry => `${entry.session}:${entry.source}`), ownAsked],
			latestSource: (latest.session as { source: string }).source,
			latest: [(latest.messages as { kind: string; text: string; redacted?: boolean }[]).map(entry => entry.redacted ? `${entry.kind}:<hidden>` : `${entry.kind}:${entry.text}`), latest.older],
			older: (older.messages as { text: string }[]).map(entry => entry.text),
			reads,
			otherRefused: otherRefused.isError,
			openCode: openCode.isError,
			all: [(all.past as { session: string }[]).map(entry => entry.session), all.more_past],
		}, {
			own: [['c-own:para-code', 'c-open:external'], ['s1', 's2']],
			latestSource: 'para-code',
			latest: [['tool_result:<hidden>', 'text:done'], 'f:10:0'],
			older: ['first'],
			reads: [undefined, 'f:10:0'],
			otherRefused: true,
			openCode: true,
			all: [['c-other'], 2],
		});
	});
});
