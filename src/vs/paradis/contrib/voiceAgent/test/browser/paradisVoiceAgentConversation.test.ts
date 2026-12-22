/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AuthInfo, Credentials, IRequestService } from '../../../../../platform/request/common/request.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IParadisVoiceAgentKeysService } from '../../browser/paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentToolsService } from '../../browser/paradisVoiceAgentToolsService.js';
import { ParadisVoiceAgentConversation } from '../../browser/paradisVoiceAgentConversation.js';
import { ParadisVoiceAgentKeyProvider } from '../../common/paradisVoiceAgent.js';

/** 決めた応答を順に返し（最後の応答は繰り返す）、届いた要求のヘッダーの名前と本文を覚える。 */
class ScriptedRequestService implements IRequestService {
	declare readonly _serviceBrand: undefined;
	readonly onDidCompleteRequest = Event.None;
	readonly headerNames: string[][] = [];
	readonly bodies: unknown[] = [];
	private readonly replies: readonly { readonly status: number; readonly body: string }[];
	constructor(reply: { readonly status: number; readonly body: string } | readonly { readonly status: number; readonly body: string }[]) {
		this.replies = Array.isArray(reply) ? reply : [reply as { readonly status: number; readonly body: string }];
	}
	async request(options: IRequestOptions, _token: CancellationToken): Promise<IRequestContext> {
		this.headerNames.push(Object.keys(options.headers ?? {}).sort());
		this.bodies.push(JSON.parse(String(options.data)));
		const reply = this.replies[Math.min(this.bodies.length - 1, this.replies.length - 1)];
		return { res: { headers: {}, statusCode: reply.status }, stream: bufferToStream(VSBuffer.fromString(reply.body)) };
	}
	async resolveProxy(_url: string): Promise<string | undefined> { return undefined; }
	async lookupAuthorization(_authInfo: AuthInfo): Promise<Credentials | undefined> { return undefined; }
	async lookupKerberosAuthorization(_url: string): Promise<string | undefined> { return undefined; }
	async loadCertificates(): Promise<string[]> { return []; }
}

/** 道具の代わり。呼ばれた名前と引数を覚え、決めた文字を返す。 */
function fakeTools(results: Record<string, string>, calls: unknown[] = []): IParadisVoiceAgentToolsService {
	return upcastPartial<IParadisVoiceAgentToolsService>({
		listTools: async () => ['list_spaces', 'list_terminals', 'read_terminal', 'create_space', 'launch_agent'].map(name => ({ name, description: `${name} tool`, inputSchema: { type: 'object', properties: {} } })),
		callTool: async (name: string, args: unknown) => {
			calls.push([name, args]);
			return { text: results[name] ?? '', isError: results[name] === undefined };
		},
	});
}

function keys(present: readonly ParadisVoiceAgentKeyProvider[], invalid: ParadisVoiceAgentKeyProvider[] = []): IParadisVoiceAgentKeysService {
	return upcastPartial<IParadisVoiceAgentKeysService>({
		useKey: async <T>(provider: ParadisVoiceAgentKeyProvider, use: (key: string) => Promise<T>) => present.includes(provider) ? use('fake-key') : undefined,
		markInvalid: provider => { invalid.push(provider); },
	});
}

const HAIKU_REPLY = JSON.stringify({ content: [{ type: 'text', text: '2 つ止まっています。' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } });

suite('ParadisVoiceAgentConversation', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(settings: Record<string, unknown>, reply: { readonly status: number; readonly body: string } | readonly { readonly status: number; readonly body: string }[], keyService: IParadisVoiceAgentKeysService, tools = fakeTools({})) {
		const storage = store.add(new InMemoryStorageService());
		const requests = new ScriptedRequestService(reply);
		let clock = new Date(2026, 11, 20, 10, 0, 0).getTime();
		const conversation = store.add(new ParadisVoiceAgentConversation(() => (clock += 500), new TestConfigurationService(settings), requests, storage, keyService, tools));
		return { conversation, storage, requests };
	}

	test('answers with the text LLM, prices the reply and adds it to the monthly usage', async () => {
		const { conversation, storage, requests } = create({ 'paradis.voiceAgent.monthlyBudgetUsd': 20 }, { status: 200, body: HAIKU_REPLY }, keys(['anthropic']));
		await conversation.send('  今どれが止まってる？ ');
		assert.deepStrictEqual({
			entries: conversation.entries.map(entry => [entry.role, entry.text, entry.costUsd ?? null, entry.model ?? null]),
			problem: conversation.problem,
			state: conversation.state,
			cost: conversation.costUsd,
			stored: storage.get('paradis.voiceAgent.monthlyUsage', StorageScope.APPLICATION),
			headers: requests.headerNames,
		}, {
			entries: [['user', '今どれが止まってる？', null, null], ['assistant', '2 つ止まっています。', 0.00015, 'claude-haiku-5-5']],
			problem: undefined,
			state: 'idle',
			cost: 0.00015,
			stored: JSON.stringify({ month: '2026-12', usd: 0.00015 }),
			headers: [['anthropic-dangerous-direct-browser-access', 'anthropic-version', 'content-type', 'x-api-key']],
		});
	});

	test('says why it could not answer: no key, a refused key, the budget, Gemini Live without the voice running', async () => {
		const invalid: ParadisVoiceAgentKeyProvider[] = [];
		const noKey = create({}, { status: 200, body: HAIKU_REPLY }, keys([]));
		await noKey.conversation.send('a');
		const badKey = create({ 'paradis.voiceAgent.llm.provider': 'gemini' }, { status: 400, body: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}' }, keys(['gemini'], invalid));
		await badKey.conversation.send('a');
		const over = create({ 'paradis.voiceAgent.monthlyBudgetUsd': 5 }, { status: 200, body: HAIKU_REPLY }, keys(['anthropic']));
		over.storage.store('paradis.voiceAgent.monthlyUsage', JSON.stringify({ month: '2026-12', usd: 5 }), StorageScope.APPLICATION, 0);
		await over.conversation.send('a');
		const live = create({ 'paradis.voiceAgent.listening': 'live' }, { status: 200, body: HAIKU_REPLY }, keys(['gemini']));
		await live.conversation.send('a');
		assert.deepStrictEqual({
			problems: [noKey.conversation.problem, badKey.conversation.problem, over.conversation.problem, live.conversation.problem],
			requests: [noKey.requests.headerNames.length, badKey.requests.headerNames.length, over.requests.headerNames.length, live.requests.headerNames.length],
			invalid,
		}, {
			problems: [
				{ kind: 'noKey', provider: 'anthropic' },
				{ kind: 'failure', provider: 'gemini', failure: 'invalidKey' },
				{ kind: 'overBudget', budget: 5 },
				{ kind: 'liveNeedsVoice' },
			],
			requests: [0, 1, 0, 0],
			invalid: ['gemini'],
		});
	});

	test('looks with the read-only tools, passes the results back with the reply, and masks paths and tokens', async () => {
		const toolUse = JSON.stringify({
			content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} }, { type: 'tool_use', id: 'toolu_2', name: 'computer_click', input: { x: 1 } }],
			stop_reason: 'tool_use', usage: { input_tokens: 2000, output_tokens: 50 },
		});
		const calls: unknown[] = [];
		const { conversation, requests } = create({ 'paradis.voiceAgent.shareScreenText': false }, [{ status: 200, body: toolUse }, { status: 200, body: HAIKU_REPLY }], keys(['anthropic']), fakeTools({ list_terminals: 'cwd /Users/someone/project token ghp_abcdefghijklmnopqrstuvwx1234' }, calls));
		await conversation.send('止まってるのはどれ？');
		const [first, second] = requests.bodies as { tools?: { name: string }[]; messages: unknown[] }[];
		assert.deepStrictEqual({
			offered: first.tools?.map(tool => tool.name),
			calls,
			followUp: second.messages.slice(1),
			entries: conversation.entries.map(entry => [entry.role, entry.text, entry.failed ?? null]),
			cost: Number(conversation.costUsd.toFixed(6)),
		}, {
			// 画面の文字を送らない設定では read_terminal を渡さない。人の印が要る道具（computer_click）も渡さない
			offered: ['list_spaces', 'list_terminals', 'create_space', 'launch_agent', 'watch_terminal', 'remind_me', 'list_watches', 'cancel_watch', 'list_agent_requests', 'answer_agent_request'],
			calls: [['list_terminals', {}]],
			followUp: [
				{ role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} }, { type: 'tool_use', id: 'toolu_2', name: 'computer_click', input: { x: 1 } }] },
				{
					role: 'user', content: [
						{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'cwd ~/project token [secret]' },
						{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'computer_click is not available to the voice agent.', is_error: true },
					]
				},
			],
			entries: [['user', '止まってるのはどれ？', null], ['tool', 'list_terminals', false], ['tool', 'computer_click', true], ['assistant', '2 つ止まっています。', null]],
			// 道具を呼んだ回（2000/50）と答えた回（1000/100）の合計
			cost: 0.000375,
		});
	});

	test('stops when the model keeps calling tools without answering', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'list_spaces', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		const { conversation, requests } = create({}, { status: 200, body: toolUse }, keys(['anthropic']), fakeTools({ list_spaces: '[]' }));
		await conversation.send('a');
		assert.deepStrictEqual({ problem: conversation.problem, requests: requests.bodies.length, state: conversation.state }, { problem: { kind: 'toolLoop' }, requests: 4, state: 'idle' });
	});

	test('waits for a yes before acting, passes the yes on as the human mark, and does not act on a no', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'launch_agent', input: { agent: 'claude', prompt: 'テストを直して' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		const run = async (answer: 'approve' | 'decline') => {
			const calls: unknown[] = [];
			const tools = upcastPartial<IParadisVoiceAgentToolsService>({
				listTools: async () => [{ name: 'launch_agent', description: '', inputSchema: { type: 'object' } }],
				callTool: async (name: string, args: unknown, humanPressed?: boolean) => {
					calls.push([name, humanPressed]);
					return { text: '{"terminal":"t_1"}', isError: false };
				},
			});
			const { conversation, requests } = create({}, [{ status: 200, body: toolUse }, { status: 200, body: HAIKU_REPLY }], keys(['anthropic']), tools);
			const asked: string[] = [];
			store.add(conversation.onDidRequestApproval(question => asked.push(question)));
			const askedOnce = Event.toPromise(conversation.onDidRequestApproval);
			const sent = conversation.send('claude でテストを直して');
			await askedOnce;
			const state = conversation.state;
			conversation[answer]();
			await sent;
			const second = requests.bodies[1] as { messages: { content: unknown }[] };
			return { state, asked, calls, result: second.messages.at(-1)?.content, approval: conversation.entries.find(entry => entry.role === 'approval')?.decision };
		};
		assert.deepStrictEqual([await run('approve'), await run('decline')], [
			{
				state: 'confirming',
				asked: ['claude を起動して「テストを直して」と頼みます。よろしいですか？'],
				calls: [['launch_agent', true]],
				result: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"terminal":"t_1"}' }],
				approval: 'approved',
			},
			{
				state: 'confirming',
				asked: ['claude を起動して「テストを直して」と頼みます。よろしいですか？'],
				calls: [],
				result: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'The user declined, so this was not done.', is_error: true }],
				approval: 'declined',
			},
		]);
	});

	test('a turn cancelled while the reply is on its way (the window was closed) never calls a tool afterwards', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const requests: string[] = [];
		const requestService = upcastPartial<IRequestService>({
			request: async (options: IRequestOptions) => {
				requests.push(String(options.url));
				await gate;
				return { res: { headers: {}, statusCode: 200 }, stream: bufferToStream(VSBuffer.fromString(toolUse)) };
			},
		});
		const calls: unknown[] = [];
		const storage = store.add(new InMemoryStorageService());
		const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, new TestConfigurationService({}), requestService, storage, keys(['anthropic']), fakeTools({ list_terminals: '[]' }, calls)));
		const sent = conversation.send('ターミナルを見て');
		while (requests.length === 0) {
			await Promise.resolve();
		}
		// 声の窓を閉じた（窓の側は会話を止めてから、組み込みの呼び元の cancel を呼ぶ）
		conversation.cancel();
		release();
		await sent;
		assert.deepStrictEqual({ requests: requests.length, calls, state: conversation.state, entries: conversation.entries.map(entry => entry.role) }, {
			requests: 1,
			calls: [],
			state: 'idle',
			entries: ['user'],
		});
	});
});
