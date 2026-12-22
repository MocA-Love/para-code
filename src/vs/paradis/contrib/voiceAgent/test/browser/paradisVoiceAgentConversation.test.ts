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
import { ParadisStreamFetch } from '../../browser/paradisVoiceAgentStreamFetch.js';
import { ParadisVoiceAgentConversation } from '../../browser/paradisVoiceAgentConversation.js';
import { ParadisVoiceAgentKeyProvider, paradisVoiceAgentModel } from '../../common/paradisVoiceAgent.js';
import { paradisVoiceAgentLlmCostUsd } from '../../common/paradisVoiceAgentLlm.js';
import { paradisEstimateTokens } from '../../common/paradisVoiceAgentLlmStream.js';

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
		const conversation = store.add(new ParadisVoiceAgentConversation(() => (clock += 500), undefined, new TestConfigurationService(settings), requests, storage, keyService, tools));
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
		const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, undefined, new TestConfigurationService({}), requestService, storage, keys(['anthropic']), fakeTools({ list_terminals: '[]' }, calls)));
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

	/** Messages API のストリーミングの見本を、割った断片で返す偽の fetch。 */
	function streamingFetch(replies: readonly string[], sent: { url: string; headers: Record<string, string>; body: unknown }[]): ParadisStreamFetch {
		let index = 0;
		return async (url, init) => {
			sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
			const text = replies[Math.min(index++, replies.length - 1)];
			const bytes = new TextEncoder().encode(text);
			return new Response(new ReadableStream<Uint8Array>({
				start(controller) {
					// 5 バイトずつ（日本語の文字の途中でも割れる）
					for (let i = 0; i < bytes.length; i += 5) {
						controller.enqueue(bytes.slice(i, i + 5));
					}
					controller.close();
				},
			}), { status: 200 });
		};
	}

	function sse(events: readonly object[]): string {
		return events.map(event => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
	}

	test('in a voice conversation, reads the reply as it streams: a short word before a tool, not the rest, then the answer', async () => {
		const storage = store.add(new InMemoryStorageService());
		const sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
		const toolTurn = sse([
			{ type: 'message_start', message: { content: [], usage: { input_tokens: 1000, output_tokens: 1 } } },
			{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '見てみます。ターミナルは' } },
			{ type: 'content_block_stop', index: 0 },
			{ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} } },
			{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } },
			{ type: 'content_block_stop', index: 1 },
			{ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } },
			{ type: 'message_stop' },
		]);
		const answer = sse([
			{ type: 'message_start', message: { content: [], usage: { input_tokens: 1200, output_tokens: 1 } } },
			{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '三つです。' } },
			{ type: 'content_block_stop', index: 0 },
			{ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
			{ type: 'message_stop' },
		]);
		const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, streamingFetch([toolTurn, answer], sent), new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20 }), new ScriptedRequestService({ status: 500, body: '' }), storage, keys(['anthropic']), fakeTools({ list_terminals: '{"terminals":3}' })));
		const said: string[] = [];
		// 最初の音は返事の記録より先に届く
		const outcome = await conversation.send('ターミナルを見て', { say: text => { said.push(text); conversation.setFirstAudio(900); } });
		const second = sent[1]?.body as { stream?: boolean; messages: { role: string; content: unknown }[] };
		assert.deepStrictEqual({
			outcome,
			said,
			streamFlag: (sent[0].body as { stream?: boolean }).stream,
			key: sent[0].headers['x-api-key'],
			toolRoundBack: second.messages.slice(1),
			entries: conversation.entries.map(entry => [entry.role, entry.text, entry.firstAudioMs ?? null]),
			cost: Number(conversation.costUsd.toFixed(6)),
		}, {
			outcome: { streamed: true },
			said: ['見てみます。', '三つです。'],
			streamFlag: true,
			key: 'fake-key',
			// 道具を呼んだ回の返事は、読まなかった文字も含めて、そのまま戻す
			toolRoundBack: [
				{ role: 'assistant', content: [{ type: 'text', text: '見てみます。ターミナルは' }, { type: 'tool_use', id: 'toolu_1', name: 'list_terminals', input: {} }] },
				{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"terminals":3}' }] },
			],
			entries: [['user', 'ターミナルを見て', null], ['tool', 'list_terminals', null], ['assistant', '見てみます。三つです。', 900]],
			cost: 0.00024,
		});
	});

	test('without a voice conversation it does not stream', async () => {
		const sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
		const storage = store.add(new InMemoryStorageService());
		const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, streamingFetch([''], sent), new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20 }), new ScriptedRequestService({ status: 200, body: HAIKU_REPLY }), storage, keys(['anthropic']), fakeTools({})));
		const typed = await conversation.send('a');
		assert.deepStrictEqual({ typed, fetched: sent.length }, { typed: { streamed: false }, fetched: 0 });
	});

	test('streams Gemini and OpenAI replies too, with their own URL and flag and their own events, and sends tool rounds back unchanged', async () => {
		const results: unknown[] = [];
		// Gemini: streamGenerateContent?alt=sse。署名つきの部品も、そのまま次へ戻す
		const geminiTool = [
			{ candidates: [{ content: { role: 'model', parts: [{ text: '見てみます。' }] } }] },
			{ candidates: [{ content: { role: 'model', parts: [{ text: 'ターミナルは' }] } }] },
			{ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'list_terminals', args: {} }, thoughtSignature: 'sig-g' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 20 } },
		].map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('');
		const geminiAnswer = [
			{ candidates: [{ content: { role: 'model', parts: [{ text: '三つです。' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 5 } },
		].map(chunk => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('');
		// OpenAI: Responses API の stream: true。終わりの response.completed に返事全体が入る
		const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'list_terminals', arguments: '{}' };
		const openAiTool = sse([
			{ type: 'response.output_text.delta', delta: '見てみます。' },
			{ type: 'response.output_text.delta', delta: 'ターミナルは' },
			{ type: 'response.output_item.added', item: { type: 'function_call', name: 'list_terminals' } },
			{ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: '見てみます。ターミナルは' }] }, call], usage: { input_tokens: 900, output_tokens: 20 } } },
		]);
		const openAiAnswer = sse([
			{ type: 'response.output_text.delta', delta: '三つです。' },
			{ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: '三つです。' }] }], usage: { input_tokens: 1000, output_tokens: 5 } } },
		]);
		for (const [provider, replies] of [['gemini', [geminiTool, geminiAnswer]], ['openai', [openAiTool, openAiAnswer]]] as const) {
			const sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
			const storage = store.add(new InMemoryStorageService());
			const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, streamingFetch(replies, sent), new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20, 'paradis.voiceAgent.llm.provider': provider }), new ScriptedRequestService({ status: 500, body: '' }), storage, keys([provider]), fakeTools({ list_terminals: '{"terminals":3}' })));
			const said: string[] = [];
			const outcome = await conversation.send('ターミナルを見て', { say: text => said.push(text) });
			const second = sent[1].body as { contents?: { role: string; parts: unknown[] }[]; input?: unknown[]; stream?: boolean };
			results.push({
				provider,
				outcome,
				said,
				url: sent[0].url,
				stream: (sent[0].body as { stream?: boolean }).stream ?? null,
				back: provider === 'gemini' ? second.contents?.[1] : second.input?.slice(1, 4),
				entries: conversation.entries.map(entry => [entry.role, entry.text]),
			});
		}
		assert.deepStrictEqual(results, [
			{
				provider: 'gemini',
				outcome: { streamed: true },
				said: ['見てみます。', '三つです。'],
				url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
				stream: null,
				back: { role: 'model', parts: [{ text: '見てみます。' }, { text: 'ターミナルは' }, { functionCall: { name: 'list_terminals', args: {} }, thoughtSignature: 'sig-g' }] },
				entries: [['user', 'ターミナルを見て'], ['tool', 'list_terminals'], ['assistant', '見てみます。三つです。']],
			},
			{
				provider: 'openai',
				outcome: { streamed: true },
				said: ['見てみます。', '三つです。'],
				url: 'https://api.openai.com/v1/responses',
				stream: true,
				back: [{ type: 'message', content: [{ type: 'output_text', text: '見てみます。ターミナルは' }] }, call, { type: 'function_call_output', call_id: 'call_1', output: '{"terminals":3}' }],
				entries: [['user', 'ターミナルを見て'], ['tool', 'list_terminals'], ['assistant', '見てみます。三つです。']],
			},
		]);
	});

	test('while streaming, a refused key and a stream that fails in the middle are reported like a buffered reply', async () => {
		const storage = store.add(new InMemoryStorageService());
		const invalid: ParadisVoiceAgentKeyProvider[] = [];
		const refused: ParadisStreamFetch = async () => new Response('{"type":"error","error":{"type":"authentication_error"}}', { status: 401 });
		const broken: ParadisStreamFetch = async () => new Response(sse([{ type: 'message_start', message: { content: [], usage: {} } }, { type: 'error', error: { type: 'overloaded_error' } }]), { status: 200 });
		const problems: unknown[] = [];
		for (const fetcher of [refused, broken]) {
			const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, fetcher, new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20 }), new ScriptedRequestService({ status: 500, body: '' }), storage, keys(['anthropic'], invalid), fakeTools({})));
			await conversation.send('a', { say: () => { } });
			problems.push(conversation.problem);
		}
		assert.deepStrictEqual({ problems, invalid }, {
			problems: [{ kind: 'failure', provider: 'anthropic', failure: 'invalidKey' }, { kind: 'failure', provider: 'anthropic', failure: 'server' }],
			invalid: ['anthropic'],
		});
	});

	test('a reply stopped by talking over it is still charged: what the stream counted so far, or an estimate of what was sent', async () => {
		const storage = store.add(new InMemoryStorageService());
		// 流しながら受ける: message_start と最初の文字を送ったところで止める
		let streamed: (() => void) | undefined;
		const hanging: ParadisStreamFetch = async (_url, init) => new Response(new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(sse([
					{ type: 'message_start', message: { content: [], usage: { input_tokens: 2000, output_tokens: 1 } } },
					{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
					{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '見てみます。' } },
				])));
				streamed?.();
				init.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
			},
		}), { status: 200 });
		const conversation = store.add(new ParadisVoiceAgentConversation(() => 0, hanging, new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20 }), new ScriptedRequestService({ status: 500, body: '' }), storage, keys(['anthropic']), fakeTools({})));
		const said = new Promise<void>(resolve => streamed = resolve);
		const sending = conversation.send('ターミナルを見て', { say: () => { } });
		await said;
		await new Promise(resolve => setTimeout(resolve, 10));
		conversation.cancel();
		await sending;
		const streamedCost = conversation.costUsd;
		// 流さずに受ける会社: 届く前に止めたら、送った分を入力として見積もる
		let sentBody = '';
		const waiting = upcastPartial<IRequestService>({
			request: (options: IRequestOptions, token: CancellationToken) => {
				sentBody = String(options.data);
				return new Promise<IRequestContext>((_resolve, reject) => {
					const listener = token.onCancellationRequested(() => {
						listener.dispose();
						reject(new Error('Canceled'));
					});
				});
			},
		});
		const configured = new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20, 'paradis.voiceAgent.llm.provider': 'gemini' });
		const gemini = store.add(new ParadisVoiceAgentConversation(() => 0, undefined, configured, waiting, storage, keys(['gemini']), fakeTools({})));
		const asking = gemini.send('a');
		await new Promise(resolve => setTimeout(resolve, 10));
		gemini.cancel();
		await asking;
		const flashLite = paradisVoiceAgentModel('gemini', undefined);
		assert.deepStrictEqual({
			streamedCost: Number(streamedCost.toFixed(7)),
			kept: conversation.entries.map(entry => [entry.role, entry.text]),
			bufferedCost: Number(gemini.costUsd.toFixed(9)),
		}, {
			// 入力 2000 と、出力の見積もり（「見てみます。」の 6 文字）
			streamedCost: Number(paradisVoiceAgentLlmCostUsd(paradisVoiceAgentModel('anthropic', undefined), 2000, 6).toFixed(7)),
			kept: [['user', 'ターミナルを見て'], ['assistant', '見てみます。…']],
			bufferedCost: Number(paradisVoiceAgentLlmCostUsd(flashLite, paradisEstimateTokens(sentBody), 0).toFixed(9)),
		});
	});
});
