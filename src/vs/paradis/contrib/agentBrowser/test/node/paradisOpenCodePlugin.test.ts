/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const nodeRequire = createRequire(import.meta.url);

interface IPosted { readonly path: string; readonly body: Record<string, unknown> }
interface IQueryable { query(sql: string): { all(...values: unknown[]): unknown[]; get(...values: unknown[]): unknown }; close(): void }
interface IBridge {
	onEvent(event: unknown): Promise<void>;
	poll(): Promise<void>;
	end(): Promise<void>;
}
interface IPluginModule {
	openCodeDatabasePath(env: Record<string, string | undefined>, channel: string | undefined, home: string): string | undefined;
	ParaCodeOpenCodeBridge: new (ctx: unknown, options: unknown) => IBridge;
}

/** The plugin the `opencode` pane launcher loads into OpenCode (plain JavaScript run by OpenCode's Bun). */
function loadPlugin(): Promise<IPluginModule> {
	return import(pathToFileURL(join(process.cwd(), 'resources', 'paradis', 'opencode-plugin', 'index.js')).href) as Promise<IPluginModule>;
}

/** Bun's `bun:sqlite` shape over Node's `node:sqlite`, for the plugin's message reader. */
function memoryDatabase(): IQueryable & { exec(sql: string): void } {
	const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
	const database = new DatabaseSync(':memory:');
	return {
		exec: sql => database.exec(sql),
		query: sql => {
			const statement = database.prepare(sql);
			return { all: (...values) => statement.all(...values as never[]), get: (...values) => statement.get(...values as never[]) };
		},
		close: () => { },
	};
}

suite('ParadisOpenCodePlugin', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('resolves the database OpenCode 2.x uses', async () => {
		const plugin = await loadPlugin();
		assert.deepStrictEqual([
			plugin.openCodeDatabasePath({}, 'latest', '/home/u'),
			plugin.openCodeDatabasePath({ XDG_DATA_HOME: '/data' }, 'nightly', '/home/u'),
			plugin.openCodeDatabasePath({ OPENCODE_DISABLE_CHANNEL_DB: '1' }, 'nightly', '/home/u'),
			plugin.openCodeDatabasePath({ OPENCODE_DB: '/x/custom.db' }, 'latest', '/home/u'),
			plugin.openCodeDatabasePath({ OPENCODE_DB: ':memory:' }, 'latest', '/home/u'),
		], ['/home/u/.local/share/opencode/opencode.db', '/data/opencode/opencode-nightly.db', '/home/u/.local/share/opencode/opencode.db', '/x/custom.db', undefined]);
	});

	test('reports the root session as hooks and answers Para Code requests through the plugin API', async () => {
		const plugin = await loadPlugin();
		const posted: IPosted[] = [];
		const calls: unknown[] = [];
		let requests: unknown[] = [];
		const database = memoryDatabase();
		database.exec(`CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
			CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
			INSERT INTO session_message VALUES ('msg_u', 'ses_root', 'user', 1, 10, '{"text":"Hello"}');
			INSERT INTO session_message VALUES ('msg_a', 'ses_root', 'assistant', 2, 11, '{"content":[]}');
			INSERT INTO session_message VALUES ('msg_i', 'ses_root', 'idle', 3, 12, '{"outcome":"succeeded"}');
			INSERT INTO session_part VALUES ('msg_a', 'ses_root', 1, 'text', '{"type":"text","text":"Hi."}');
			INSERT INTO session_part VALUES ('msg_a', 'ses_root', 0, 'reasoning', '{"type":"reasoning","text":"Thinking"}');`);
		const form = { id: 'frm_1', sessionID: 'ses_child', title: 'Questions', metadata: { kind: 'question' }, fields: [{ key: 'q0', title: 'Color', description: 'Red or blue?', type: 'string', options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }] }, { key: 'q1', type: 'multiselect', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }] };
		const ctx = {
			session: {
				get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, ...(sessionID === 'ses_child' ? { parentID: 'ses_root' } : {}) }),
				prompt: async (input: unknown) => { calls.push(['prompt', input]); },
				interrupt: async (input: unknown) => { calls.push(['interrupt', input]); return { interrupted: true }; },
				form: { reply: async (input: unknown) => { calls.push(['form.reply', input]); } },
			},
			permission: { reply: async (input: unknown) => { calls.push(['permission.reply', input]); } },
			command: { list: async () => ({ data: [{ name: 'review', description: 'review changes' }] }) },
			model: { list: async () => ({ data: [{ id: 'big-pickle', modelID: 'big-pickle', providerID: 'opencode', limit: { context: 200000, output: 32000 } }] }) },
		};
		const bridge = new plugin.ParaCodeOpenCodeBridge(ctx, {
			pid: 4242, dbPath: '/home/u/.local/share/opencode/opencode.db', cwd: '/project',
			openDatabase: () => database,
			transport: async (path: string, body: Record<string, unknown>) => {
				posted.push({ path, body });
				if (path.startsWith('/opencode-bridge/poll')) {
					const out = requests;
					requests = [];
					return { status: 200, json: { requests: out } };
				}
				// Para Code が SessionStart に返す答え（状態は変えないので ignored event。登録は済んでいる）
				return { status: 200, json: path.includes('event=SessionStart') ? { ok: false, reason: 'ignored event' } : { ok: true } };
			},
		});
		// 子のセッションの入力は名乗らない。親のセッションの入力で名乗る
		await bridge.onEvent({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_child', item: { type: 'user', payload: { text: 'from a subagent' } } } });
		await bridge.onEvent({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_root', item: { type: 'user', payload: { text: 'Hello' } } } });
		await bridge.onEvent({ type: 'permission.asked', data: { id: 'per_1', sessionID: 'ses_child', action: 'shell', resources: ['ls'] } });
		await bridge.onEvent({ type: 'permission.asked', data: { id: 'per_2', sessionID: 'ses_root', action: 'edit', resources: ['src/a.ts'] } });
		await bridge.onEvent({ type: 'form.created', data: { form } });
		requests = [
			{ id: 'r1', sessionId: 'ses_root', operation: 'answerPermission', input: { requestId: 'per_1', response: 'always' } },
			{ id: 'r2', sessionId: 'ses_root', operation: 'answerQuestion', input: { requestId: 'frm_1', answers: [['Blue'], ['A', 'B']] } },
			{ id: 'r3', sessionId: 'ses_root', operation: 'sendMessage', input: { text: 'Next' } },
			{ id: 'r4', sessionId: 'ses_root', operation: 'interrupt', input: {} },
			{ id: 'r5', sessionId: 'ses_root', operation: 'listCommands', input: {} },
			{ id: 'r6', sessionId: 'ses_root', operation: 'readMessages', input: {} },
			{ id: 'r7', sessionId: 'ses_root', operation: 'answerPermission', input: { requestId: 'per_unknown', response: 'once' } },
			{ id: 'r8', sessionId: 'ses_other', operation: 'interrupt', input: {} },
		];
		await bridge.poll();
		await bridge.onEvent({ type: 'permission.replied', data: { sessionID: 'ses_child', requestID: 'per_1', reply: 'always' } });
		await bridge.onEvent({ type: 'form.replied', data: { id: 'frm_1', sessionID: 'ses_child', answer: {} } });
		await bridge.onEvent({ type: 'session.step.started', data: { sessionID: 'ses_root', assistantMessageID: 'msg_a', model: { id: 'big-pickle', providerID: 'opencode', variant: 'default' } } });
		await bridge.onEvent({ type: 'session.step.ended', created: 1796917988788, data: { sessionID: 'ses_root', assistantMessageID: 'msg_a', tokens: { input: 40, output: 17, reasoning: 0, cache: { read: 4864, write: 0 } } } });
		await bridge.onEvent({ type: 'session.compaction.ended', created: 1796917999000, data: { sessionID: 'ses_root' } });
		await bridge.onEvent({ type: 'session.step.ended', created: 99, data: { sessionID: 'ses_child', assistantMessageID: 'msg_c', tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } });
		await bridge.onEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } });
		await bridge.onEvent({ type: 'location.shutdown', data: {} });
		const hooks = posted.filter(item => item.path.startsWith('/agent-hook')).map(item => {
			const { agent_kind, session_id, transcript_path, cwd, hook_event_name: _name, ...rest } = item.body;
			assert.deepStrictEqual([agent_kind, session_id, transcript_path, cwd], ['opencode', 'ses_root', '/home/u/.local/share/opencode/opencode.db', '/project']);
			return [item.path, rest];
		});
		const results = posted.filter(item => item.path.startsWith('/opencode-bridge/result')).map(item => [item.body.id, item.body.ok, item.body.value]);
		assert.deepStrictEqual({ hooks, results, calls }, {
			hooks: [
				['/agent-hook?event=SessionStart&pid=4242', { source: 'startup' }],
				['/agent-hook?event=UserPromptSubmit&pid=4242', { prompt: 'Hello' }],
				['/agent-hook?event=PermissionRequest&pid=4242', { tool_name: 'shell', tool_input: { command: 'ls' }, opencode_request_id: 'per_1' }],
				['/agent-hook?event=PermissionRequest&pid=4242', { tool_name: 'edit', tool_input: { resources: ['src/a.ts'] }, opencode_request_id: 'per_2' }],
				['/agent-hook?event=PreToolUse&pid=4242', {
					tool_name: 'AskUserQuestion', opencode_request_id: 'frm_1', tool_input: {
						questions: [
							{ question: 'Red or blue?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false },
							{ question: 'q1', header: '', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true },
						]
					}
				}],
				['/agent-hook?event=PostToolUse&pid=4242', { opencode_request_id: 'per_1' }],
				['/agent-hook?event=PostToolUse&pid=4242', { tool_name: 'AskUserQuestion', opencode_request_id: 'frm_1' }],
				['/agent-hook?event=OpenCodeStatus&pid=4242', { opencode_status: { model: 'big-pickle', variant: 'default', step: { id: 'msg_a', at: 1796917988788, input: 40, cacheRead: 4864, cacheWrite: 0, window: 200000 } } }],
				['/agent-hook?event=OpenCodeStatus&pid=4242', { opencode_status: { compactedAt: 1796917999000 } }],
				['/agent-hook?event=Stop&pid=4242', {}],
				['/agent-hook?event=TerminalExit&pid=4242', {}],
			],
			results: [
				['r1', true, true], ['r2', true, true], ['r3', true, true], ['r4', true, true],
				['r5', true, [{ name: 'review', description: 'review changes', source: 'built-in' }]],
				['r6', true, [
					{ id: 'msg_u', role: 'user', kind: 'message', text: 'Hello', ts: 10 },
					{ id: 'msg_a:reasoning:0', role: 'assistant', kind: 'thinking', text: 'Thinking', ts: 11 },
					{ id: 'msg_a:text:1', role: 'assistant', kind: 'message', text: 'Hi.', ts: 11 },
				]],
				['r7', true, false],
			],
			calls: [
				['permission.reply', { sessionID: 'ses_child', requestID: 'per_1', decision: 'always' }],
				['form.reply', { sessionID: 'ses_child', formID: 'frm_1', answer: { q0: 'blue', q1: ['a', 'b'] } }],
				['prompt', { sessionID: 'ses_root', text: 'Next' }],
				['interrupt', { sessionID: 'ses_root' }],
			],
		});
	});

	test('announces the session again when Para Code was not reachable', async () => {
		const plugin = await loadPlugin();
		const posted: string[] = [];
		let reachable = false;
		const bridge = new plugin.ParaCodeOpenCodeBridge({ session: { get: async () => ({}) } }, {
			pid: 4242, dbPath: '/db/opencode.db', cwd: '/project', openDatabase: () => memoryDatabase(),
			transport: async (path: string) => {
				posted.push(`${reachable ? 'up' : 'down'} ${path.split('?')[0]}${path.includes('event=') ? ` ${path.split('event=')[1].split('&')[0]}` : ''}`);
				return reachable ? { status: 200, json: path.startsWith('/opencode-bridge/poll') ? { requests: [] } : { ok: false, reason: 'ignored event' } } : undefined;
			},
		});
		await bridge.onEvent({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_root', item: { type: 'user', payload: { text: 'Hi' } } } });
		reachable = true;
		await bridge.poll();
		Reflect.set(bridge, 'announcedAt', 0);
		await bridge.poll();
		await bridge.poll();
		await bridge.end();
		assert.deepStrictEqual(posted, [
			'down /agent-hook SessionStart', 'down /agent-hook UserPromptSubmit',
			'up /agent-hook SessionStart', 'up /opencode-bridge/poll', 'up /agent-hook TerminalExit',
		]);
	});

	// Esc（user）・断った許可や質問（OpenCode が自分の実行を止め、shutdown で届く）は、完了（Stop）ではなく中断（Interrupt）。
	// 時間切れ（inactivity）は失敗（StopFailure）。新しい実行に替わった（superseded）ときは、その実行が自分の終わりを知らせるので何も送らない
	test('reports an interrupted run as Interrupt, not Stop, and nothing when a newer run took over', async () => {
		const plugin = await loadPlugin();
		const posted: string[] = [];
		const bridge = new plugin.ParaCodeOpenCodeBridge({ session: { get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }) } }, {
			pid: 4242, dbPath: '/db/opencode.db', cwd: '/project', openDatabase: () => memoryDatabase(),
			transport: async (path: string, body: Record<string, unknown>) => {
				if (path.startsWith('/agent-hook')) {
					posted.push(`${path.split('event=')[1].split('&')[0]}${typeof body.reason === 'string' ? `(${body.reason})` : ''}`);
				}
				return { status: 200, json: path.includes('event=SessionStart') ? { ok: false, reason: 'ignored event' } : { ok: true } };
			},
		});
		await bridge.onEvent({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_root', item: { type: 'user', payload: { text: 'Hi' } } } });
		for (const reason of ['user', 'shutdown', 'inactivity', 'superseded', undefined]) {
			await bridge.onEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_root', ...(reason !== undefined ? { reason } : {}) } });
		}
		// 別のセッション（子のエージェントなど）の中断は送らない
		await bridge.onEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_child', reason: 'user' } });
		await bridge.onEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } });
		await bridge.onEvent({ type: 'session.execution.failed', data: { sessionID: 'ses_root', error: { type: 'provider.unknown', message: 'x' } } });
		assert.deepStrictEqual(posted, ['SessionStart', 'UserPromptSubmit', 'Interrupt(user)', 'Interrupt(shutdown)', 'StopFailure', 'Interrupt', 'Stop', 'StopFailure']);
	});

	test('keeps the newest messages that fit in one bridge result, with tool text cut short', async () => {
		const plugin = await loadPlugin() as IPluginModule & { readMessages(database: IQueryable, sessionId: string): { id: string; tool?: { input?: string; output?: string } }[] };
		const database = memoryDatabase();
		database.exec(`CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
			CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);`);
		const big = 'x'.repeat(200 * 1024);
		for (let index = 0; index < 60; index++) {
			database.exec(`INSERT INTO session_message VALUES ('msg_${index}', 'ses_root', 'assistant', ${index}, ${index}, '{"content":[]}')`);
			database.exec(`INSERT INTO session_part VALUES ('msg_${index}', 'ses_root', 0, 'tool', '${JSON.stringify({ type: 'tool', id: `call_${index}`, name: 'read', state: { status: 'completed', input: { path: big }, content: [{ type: 'text', text: big }] } })}')`);
		}
		const messages = plugin.readMessages(database, 'ses_root');
		assert.deepStrictEqual({
			under: Buffer.byteLength(JSON.stringify(messages)) <= 1_536 * 1024,
			newest: messages.at(-1)?.id,
			dropped: messages.length < 60,
			cut: [messages[0].tool?.input?.length, messages[0].tool?.output?.length],
		}, { under: true, newest: 'msg_59:tool:call_59', dropped: true, cut: [32 * 1024, 32 * 1024] });
	});

	test('does not register when Para Code refuses the hook or takes it as a nested agent', async () => {
		const plugin = await loadPlugin();
		const posted: string[][] = [];
		for (const answer of [{ ok: true, nested: true }, { ok: false, reason: 'origin rejected' }]) {
			const paths: string[] = [];
			const bridge = new plugin.ParaCodeOpenCodeBridge({ session: { get: async () => ({}) } }, {
				pid: 4242, dbPath: '/db/opencode.db', cwd: '/project', openDatabase: () => memoryDatabase(),
				transport: async (path: string) => { paths.push(path); return { status: 200, json: answer }; },
			});
			await bridge.onEvent({ type: 'session.inbox.enqueued', data: { sessionID: 'ses_root', item: { type: 'user', payload: { text: 'Hi' } } } });
			await bridge.poll();
			await bridge.end();
			posted.push(paths);
		}
		const expected = ['/agent-hook?event=SessionStart&pid=4242', '/agent-hook?event=UserPromptSubmit&pid=4242'];
		assert.deepStrictEqual(posted, [expected, expected]);
	});
});
