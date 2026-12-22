/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 窓の声の会話。utility process・LLM・鍵はすべて偽物（通信もマイクも使わない）。

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AuthInfo, Credentials, IRequestService } from '../../../../../platform/request/common/request.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IParadisAivisSettings, IParadisNotificationsSettingsService } from '../../../notifications/browser/paradisNotificationsSettings.js';
import { ParadisStreamFetch } from '../../browser/paradisVoiceAgentStreamFetch.js';
import { ParadisVoiceAgentConversation } from '../../browser/paradisVoiceAgentConversation.js';
import { IParadisVoiceAgentKeysService } from '../../browser/paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentToolsService } from '../../browser/paradisVoiceAgentToolsService.js';
import { IParadisVoiceAgentWakeService } from '../../browser/paradisVoiceAgentWake.js';
import { ParadisVoiceAgentWakeModelsState } from '../../common/paradisVoiceAgentWakeModels.js';
import { IParadisVoiceAgentVoiceService, paradisVoiceAgentListeningLanguage, ParadisVoiceAgentVoiceController } from '../../browser/paradisVoiceAgentVoice.js';
import { ParadisVoiceAgentKeyProvider } from '../../common/paradisVoiceAgent.js';
import { ParadisSpeechRouteService } from '../../../notifications/browser/paradisSpeechRoute.js';
import type { IParadisVoiceAgentLiveToolResponse } from '../../common/paradisVoiceAgentGeminiLive.js';
import { IParadisVoiceAgentSession, IParadisVoiceAgentSessionEvent, IParadisVoiceAgentSessionStart } from '../../common/paradisVoiceAgentSession.js';

const HAIKU_REPLY = JSON.stringify({ content: [{ type: 'text', text: 'ターミナルは三つです。' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } });

class ScriptedRequestService implements IRequestService {
	declare readonly _serviceBrand: undefined;
	readonly onDidCompleteRequest = Event.None;
	private count = 0;
	private readonly replies: readonly { readonly status: number; readonly body: string }[];
	constructor(reply: { readonly status: number; readonly body: string } | readonly { readonly status: number; readonly body: string }[]) {
		this.replies = Array.isArray(reply) ? reply : [reply as { readonly status: number; readonly body: string }];
	}
	async request(_options: IRequestOptions, _token: CancellationToken): Promise<IRequestContext> {
		const reply = this.replies[Math.min(this.count++, this.replies.length - 1)];
		return { res: { headers: {}, statusCode: reply.status }, stream: bufferToStream(VSBuffer.fromString(reply.body)) };
	}
	async resolveProxy(_url: string): Promise<string | undefined> { return undefined; }
	async lookupAuthorization(_authInfo: AuthInfo): Promise<Credentials | undefined> { return undefined; }
	async lookupKerberosAuthorization(_url: string): Promise<string | undefined> { return undefined; }
	async loadCertificates(): Promise<string[]> { return []; }
}

/** utility process の声の会話の代わり。呼ばれたことを記録し、知らせは手で流す。 */
class FakeSession implements IParadisVoiceAgentSession {
	readonly emitter = new Emitter<IParadisVoiceAgentSessionEvent>();
	readonly onDidChange = this.emitter.event;
	readonly calls: unknown[] = [];
	async start(options: IParadisVoiceAgentSessionStart): Promise<void> { this.calls.push(['start', { ...options, elevenLabsKey: options.elevenLabsKey ? 'given' : 'missing' }]); }
	readonly spoke = new Emitter<string>();
	async speak(text: string): Promise<void> { this.calls.push(['speak', text]); this.spoke.fire(text); }
	async endReply(): Promise<void> { this.calls.push(['endReply']); }
	async stopSpeaking(): Promise<void> { this.calls.push(['stopSpeaking']); }
	async setRate(rate: number): Promise<void> { this.calls.push(['setRate', rate]); }
	async setTalking(talking: boolean): Promise<void> { this.calls.push(['setTalking', talking]); }
	async stop(): Promise<void> { this.calls.push(['stop']); }
	verdict: 'match' | 'mismatch' | 'unavailable' = 'unavailable';
	async wake(): Promise<void> { this.calls.push(['wake']); }
	async holdAwake(hold: boolean): Promise<void> { this.calls.push(['holdAwake', hold]); }
	/** あれば、話者の確かめをこれが済むまで待たせる（確かめの間に別のことが起きる場合）。 */
	verifyGate: Promise<void> | undefined;
	async verifyLastUtterance(): Promise<'match' | 'mismatch' | 'unavailable'> { await this.verifyGate; return this.verdict; }
	async startEnroll(): Promise<void> { this.calls.push(['startEnroll']); }
	async finishEnroll(): Promise<'tooShort'> { return 'tooShort'; }
	async cancelEnroll(): Promise<void> { this.calls.push(['cancelEnroll']); }
	async speakPart(reply: number, text: string): Promise<void> { this.calls.push(['speakPart', reply, text]); }
	async speakEnd(reply: number): Promise<void> { this.calls.push(['speakEnd', reply]); }
	/** 通知を読めたか（テストで決める）。 */
	announced = true;
	async announce(text: string): Promise<boolean> { this.calls.push(['announce', text]); return this.announced; }
	async liveToolResponse(responses: readonly IParadisVoiceAgentLiveToolResponse[]): Promise<void> { this.calls.push(['liveToolResponse', responses]); }
	async liveSendText(text: string): Promise<void> { this.calls.push(['liveSendText', text]); }
}

suite('Paradis voice agent: voice in the window', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(options: { readonly keys?: readonly ParadisVoiceAgentKeyProvider[]; readonly voiceId?: string; readonly settings?: Record<string, unknown>; readonly reply?: { status: number; body: string } | { status: number; body: string }[]; readonly tools?: IParadisVoiceAgentToolsService; readonly wakeModels?: ParadisVoiceAgentWakeModelsState; readonly streamFetch?: ParadisStreamFetch } = {}) {
		const present = options.keys ?? ['elevenlabs', 'anthropic'];
		const invalid: ParadisVoiceAgentKeyProvider[] = [];
		const keys = upcastPartial<IParadisVoiceAgentKeysService>({
			useKey: async <T>(provider: ParadisVoiceAgentKeyProvider, use: (key: string) => Promise<T>) => present.includes(provider) ? use('fake-key') : undefined,
			markInvalid: provider => { invalid.push(provider); },
		});
		const configuration = new TestConfigurationService({ 'paradis.voiceAgent.monthlyBudgetUsd': 20, 'paradis.voiceAgent.playbackRate': 1.1, ...options.settings });
		const storage = store.add(new InMemoryStorageService());
		let clock = new Date(2026, 11, 20, 10, 0, 0).getTime();
		const conversation = store.add(new ParadisVoiceAgentConversation(() => (clock += 500), options.streamFetch, configuration, new ScriptedRequestService(options.reply ?? { status: 200, body: HAIKU_REPLY }), storage, keys, options.tools ?? upcastPartial<IParadisVoiceAgentToolsService>({ listTools: async () => [], callTool: async () => ({ text: '', isError: true }) })));
		const session = new FakeSession();
		store.add(session.emitter);
		store.add(session.spoke);
		const crash = store.add(new Emitter<void>());
		const voiceService: IParadisVoiceAgentVoiceService = { _serviceBrand: undefined, supported: true, session: () => session, onDidCrash: crash.event, listVoices: async () => [] };
		const notifications = upcastPartial<IParadisNotificationsSettingsService>({
			getAivisSettings: () => upcastPartial<IParadisAivisSettings>({ elevenLabsVoiceId: options.voiceId ?? 'voice-fake' }),
		});
		const saved: unknown[] = [];
		const wakeService = upcastPartial<IParadisVoiceAgentWakeService>({
			refresh: async () => options.wakeModels ?? { kind: 'missing' },
			readVoiceprint: async () => undefined,
			saveVoiceprint: async voiceprint => { saved.push(voiceprint); },
		});
		const speechRoute = store.add(new ParadisSpeechRouteService());
		const controller = store.add(new ParadisVoiceAgentVoiceController(conversation, voiceService, keys, notifications, configuration, wakeService, speechRoute));
		const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
		return { controller, conversation, session, invalid, crash, settle, saved, speechRoute };
	}

	test('a finished utterance is answered by the text LLM and read aloud; what was not passed on is written down with the reason', async () => {
		const { controller, conversation, session, settle } = create();
		await controller.toggle();
		session.emitter.fire({ type: 'state', state: 'listening', voiceProcessing: true });
		session.emitter.fire({ type: 'interim', text: 'ターミナルは' });
		const interim = controller.interim;
		session.emitter.fire({ type: 'turn', text: 'ターミナルはいくつある', supersedes: false, reply: 1 });
		await settle();
		await settle();
		session.emitter.fire({ type: 'speaking', speaking: true });
		const speakingState = controller.state;
		session.emitter.fire({ type: 'dropped', reason: 'backchannel', text: 'うん' });
		session.emitter.fire({ type: 'usage', listenSeconds: 3600, speechChars: 1000 });
		// 声の費用は区切り（ここでは止めたとき）に足す
		const costBeforeStop = Number(conversation.costUsd.toFixed(5));
		await controller.stop();
		assert.deepStrictEqual({
			costBeforeStop,
			interim,
			speakingState,
			calls: session.calls,
			entries: conversation.entries.map(entry => [entry.role, entry.text]),
			cost: Number(conversation.costUsd.toFixed(5)),
		}, {
			costBeforeStop: 0.00015,
			interim: 'ターミナルは',
			speakingState: 'speaking',
			calls: [
				['start', { elevenLabsKey: 'given', voiceId: 'voice-fake', rate: 1.1, language: 'ja', pushToTalk: false }],
				['speak', 'ターミナルは三つです。'],
				['stop'],
			],
			entries: [
				['user', 'ターミナルはいくつある'],
				['assistant', 'ターミナルは三つです。'],
				['note', '「うん」は読み上げ中の相づちだけなので、返事は作りませんでした。'],
			],
			// Haiku 1000/100 トークン（$0.00015）＋ Scribe 1 時間（$0.22）＋ 読み上げ 1,000 文字（$0.04）
			cost: 0.26015,
		});
	});

	test('uses the voice chosen for the agent over the notification voice, and with hold-to-talk listens only while held', async () => {
		const { controller, session } = create({ settings: { 'paradis.voiceAgent.voiceId': 'voice-agent', 'paradis.voiceAgent.pushToTalk': true } });
		await controller.start();
		await controller.setTalking(true);
		session.emitter.fire({ type: 'state', state: 'listening' });
		await controller.setTalking(true);
		const held = controller.talking;
		await controller.setTalking(false);
		session.emitter.fire({ type: 'speaking', speaking: true });
		await controller.stopSpeaking();
		assert.deepStrictEqual({ held, pushToTalk: controller.pushToTalk, calls: session.calls }, {
			held: true,
			pushToTalk: true,
			calls: [
				['start', { elevenLabsKey: 'given', voiceId: 'voice-agent', rate: 1.1, language: 'ja', pushToTalk: true }],
				// 準備中に押したのは効かない
				['setTalking', true],
				['setTalking', false],
				['stopSpeaking'],
			],
		});
		await controller.stop();
	});

	test('reads the question before an action aloud and takes a spoken yes as the approval', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'launch_agent', input: { agent: 'codex' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		const toolCalls: unknown[] = [];
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'launch_agent', description: '', inputSchema: { type: 'object' } }],
			callTool: async (name: string, _args: unknown, humanPressed?: boolean) => { toolCalls.push([name, humanPressed]); return { text: '{}', isError: false }; },
		});
		const { controller, conversation, session } = create({ reply: [{ status: 200, body: toolUse }, { status: 200, body: HAIKU_REPLY }], tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'turn', text: 'codex を起動して', supersedes: false, reply: 2 });
		await asked;
		const answered = Event.toPromise(Event.filter(session.spoke.event, text => text === 'ターミナルは三つです。'));
		session.emitter.fire({ type: 'turn', text: 'はい、お願いします', supersedes: false, reply: 3 });
		await answered;
		assert.deepStrictEqual({ speaks: session.calls.filter(call => Array.isArray(call) && (call[0] === 'speak' || call[0] === 'speakPart')), toolCalls, notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text) }, {
			// 確かめは返事の途中なので、その返事の読み上げに足す
			speaks: [['speakPart', 2, 'codex を起動します。よろしいですか？'], ['speak', 'ターミナルは三つです。']],
			toolCalls: [['launch_agent', true]],
			notes: ['「はい、お願いします」と答えたので、許可しました。'],
		});
		await controller.stop();
	});

	test('does not take a yes from a voice that is not the enrolled one', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'launch_agent', input: { agent: 'codex' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'launch_agent', description: '', inputSchema: { type: 'object' } }],
			callTool: async () => ({ text: '{}', isError: false }),
		});
		const { controller, conversation, session, settle } = create({ reply: [{ status: 200, body: toolUse }, { status: 200, body: HAIKU_REPLY }], tools });
		controller.setSpeakerCheck({ verifyLastUtterance: async () => 'mismatch' });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'turn', text: 'codex を起動して', supersedes: false, reply: 4 });
		await asked;
		session.emitter.fire({ type: 'turn', text: 'はい', supersedes: false, reply: 5 });
		await settle();
		await settle();
		assert.deepStrictEqual({ pending: conversation.approval !== undefined, notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text) }, {
			pending: true,
			notes: ['登録した声と違ったので、許可しませんでした。窓の「許可」を押すか、もう一度答えてください。'],
		});
		conversation.decline();
		await controller.stop();
	});

	test('does not take a spoken yes for an answer to an agent unless the talk key is held', async () => {
		const toolUse = JSON.stringify({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'answer_agent_request', input: { key: 'k', action: 'yes' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 10 } });
		const toolCalls: unknown[] = [];
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [],
			prepare: async () => ({ kind: 'confirm', text: 'api の承認に「許可」と答えます' }),
			callTool: async (name: string, _args: unknown, humanPressed?: boolean) => { toolCalls.push([name, humanPressed]); return { text: 'ok', isError: false }; },
		});
		const { controller, conversation, session, settle } = create({ reply: [{ status: 200, body: toolUse }, { status: 200, body: HAIKU_REPLY }], tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'turn', text: '許可して', supersedes: false, reply: 6 });
		const question = await asked;
		session.emitter.fire({ type: 'turn', text: 'はい', supersedes: false, reply: 7 });
		await settle();
		const pendingAfterVoice = conversation.approval?.requiresHold;
		// 窓の「許可」なら通る
		const done = Event.toPromise(Event.filter(session.spoke.event, text => text === 'ターミナルは三つです。'));
		conversation.approve();
		await done;
		assert.deepStrictEqual({ question, pendingAfterVoice, toolCalls, notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text) }, {
			question: 'api の承認に「許可」と答えます。よろしければ、押して話すで「はい」と言うか、窓の「許可」を押してください。',
			pendingAfterVoice: true,
			toolCalls: [['answer_agent_request', true]],
			notes: ['この許可は声だけでは決めません。窓の「許可」を押してください（設定で「押している間だけ聞く」をオンにすると、押しながら「はい」とも言えます）。'],
		});
		await controller.stop();
	});

	test('starts in standby with the downloaded models, or without the wake word and a banner when they are missing', async () => {
		const ready = create({ settings: { 'paradis.voiceAgent.wakeWord.enabled': true, 'paradis.voiceAgent.wakeWord.phrase': 'heypara' }, wakeModels: { kind: 'ready', modelDir: '/models' } });
		await ready.controller.start();
		ready.session.emitter.fire({ type: 'state', state: 'standby' });
		const missing = create({ settings: { 'paradis.voiceAgent.wakeWord.enabled': true } });
		await missing.controller.start();
		assert.deepStrictEqual({
			readyStart: (ready.session.calls[0] as [string, { wake?: unknown }])[1].wake,
			readyState: ready.controller.state,
			missingStart: (missing.session.calls[0] as [string, { wake?: unknown }])[1].wake,
			missingProblem: missing.conversation.problem,
		}, {
			readyStart: { phrase: 'heypara', modelDir: '/models' },
			readyState: 'standby',
			missingStart: undefined,
			missingProblem: { kind: 'wakeModels' },
		});
		await ready.controller.stop();
		await missing.controller.stop();
	});

	test('takes the listening language from the dictation language setting, and Japanese for auto', () => {
		assert.deepStrictEqual(['en-US', 'ja-JP', 'auto', '', undefined, 'zh-Hant-TW', '-x'].map(paradisVoiceAgentListeningLanguage), ['en', 'ja', 'ja', 'ja', 'ja', 'zh', 'ja']);
	});

	test('when talking over a reply that is still being made, the reply is dropped and that is written down', async () => {
		const { controller, conversation, session } = create();
		await controller.start();
		session.emitter.fire({ type: 'stopped', reason: 'partial', abortReply: true });
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ calls: session.calls.slice(1), notes: conversation.entries.map(entry => [entry.role, entry.text]) }, {
			calls: [['endReply']],
			notes: [['note', '話し始めたので、作りかけの返事を捨てました。']],
		});
		await controller.stop();
	});

	test('a turn the LLM cannot answer ends the reply so listening goes on, and the reason is in the banner', async () => {
		const { controller, conversation, session, settle } = create({ keys: ['elevenlabs'] });
		await controller.start();
		session.emitter.fire({ type: 'turn', text: '状況を教えて', supersedes: false, reply: 8 });
		await settle();
		await settle();
		assert.deepStrictEqual({ calls: session.calls.slice(1), problem: conversation.problem }, {
			calls: [['endReply']],
			problem: { kind: 'noKey', provider: 'anthropic' },
		});
		await controller.stop();
	});

	test('does not start without the ElevenLabs key or a voice, and reports a denied microphone and a crash', async () => {
		const noKey = create({ keys: ['anthropic'] });
		await noKey.controller.start();
		const noVoice = create({ voiceId: ' ' });
		await noVoice.controller.start();
		const denied = create();
		await denied.controller.start();
		denied.session.emitter.fire({ type: 'failed', where: 'mic', code: 'micDenied', detail: '' });
		denied.session.emitter.fire({ type: 'state', state: 'stopped' });
		const crashed = create();
		await crashed.controller.start();
		crashed.crash.fire();
		const badKey = create();
		await badKey.controller.start();
		badKey.session.emitter.fire({ type: 'failed', where: 'listen', code: 'invalidKey', detail: '' });
		assert.deepStrictEqual({
			noKey: [noKey.controller.state, noKey.conversation.problem, noKey.session.calls.length],
			noVoice: [noVoice.controller.state, noVoice.conversation.problem, noVoice.session.calls.length],
			denied: [denied.controller.state, denied.conversation.problem],
			crashed: [crashed.controller.state, crashed.conversation.problem],
			badKey: [badKey.conversation.problem, badKey.invalid],
		}, {
			noKey: ['off', { kind: 'noVoiceKey' }, 0],
			noVoice: ['off', { kind: 'noVoice' }, 0],
			denied: ['off', { kind: 'voice', code: 'micDenied' }],
			crashed: ['off', { kind: 'voice', code: 'exited' }],
			badKey: [{ kind: 'voiceService', where: 'listen', failure: 'invalidKey' }, ['elevenlabs']],
		});
		await badKey.controller.stop();
	});

	test('stops listening once the monthly budget is used up', async () => {
		const { controller, conversation, session } = create({ settings: { 'paradis.voiceAgent.monthlyBudgetUsd': 1 } });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		session.emitter.fire({ type: 'usage', listenSeconds: 5 * 3600, speechChars: 0 });
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ state: controller.state, problem: conversation.problem, last: session.calls.at(-1) }, {
			state: 'off',
			problem: { kind: 'overBudget', budget: 1 },
			last: ['stop'],
		});
	});

	test('takes notifications to read only while listening or speaking, writes down what it read, and refuses them over the budget', async () => {
		const { controller, conversation, session, speechRoute } = create({ settings: { 'paradis.voiceAgent.monthlyBudgetUsd': 1 } });
		const beforeStart = speechRoute.sink;
		await controller.start();
		const whileStarting = speechRoute.sink;
		session.emitter.fire({ type: 'state', state: 'listening' });
		const spoken = await speechRoute.sink?.announce({ text: 'api が終わりました', plainText: 'para のエージェントが終わりました。', priority: 'normal' });
		session.announced = false;
		const notSpoken = await speechRoute.sink?.announce({ text: '質問しています', plainText: '', priority: 'high' });
		session.emitter.fire({ type: 'usage', listenSeconds: 5 * 3600, speechChars: 0 });
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		const afterBudget = speechRoute.sink;
		assert.deepStrictEqual({
			beforeStart,
			whileStarting,
			spoken,
			notSpoken,
			afterBudget,
			announced: session.calls.filter(call => Array.isArray(call) && call[0] === 'announce'),
			notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text),
		}, {
			beforeStart: undefined,
			whileStarting: undefined,
			spoken: true,
			notSpoken: false,
			afterBudget: undefined,
			announced: [['announce', 'api が終わりました'], ['announce', '質問しています']],
			notes: ['知らせを読みました: api が終わりました'],
		});
	});

	test('does not take notifications while waiting for the wake word', async () => {
		const { controller, session, speechRoute } = create({ wakeModels: { kind: 'ready', modelDir: '/models' } as ParadisVoiceAgentWakeModelsState });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'standby' });
		const inStandby = speechRoute.sink;
		session.emitter.fire({ type: 'state', state: 'listening' });
		const awake = speechRoute.sink !== undefined;
		session.emitter.fire({ type: 'state', state: 'standby' });
		assert.deepStrictEqual({ inStandby, awake, backToStandby: speechRoute.sink }, { inStandby: undefined, awake: true, backToStandby: undefined });
		await controller.stop();
	});

	test('Gemini Live: starts with the Gemini key and the tools, writes down what was heard and said, answers read tools at once, and charges the tokens', async () => {
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'list_terminals', description: 'list', inputSchema: { type: 'object' } }],
			callTool: async (name: string) => ({ text: `${name} ok`, isError: false }),
		});
		const { controller, conversation, session, settle } = create({ keys: ['gemini'], settings: { 'paradis.voiceAgent.listening': 'live' }, tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		session.emitter.fire({ type: 'liveHeard', text: 'ターミナルはいくつある' });
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c1', name: 'list_terminals', args: {} }, { id: 'c2', name: 'remove_everything', args: {} }] });
		await settle();
		await settle();
		session.emitter.fire({ type: 'liveReply', text: '三つです', interrupted: false });
		session.emitter.fire({ type: 'liveUsage', usage: { audioIn: 1000, textIn: 2000, audioOut: 500, textOut: 300 } });
		await conversation.send('ありがとう');
		await controller.stop();
		const start = session.calls[0] as [string, { live: { geminiKey: string; model: string; functions: { name: string }[] }; voiceId: string; elevenLabsKey: string }];
		assert.deepStrictEqual({
			live: { model: start[1].live.model, functions: start[1].live.functions.map(fn => fn.name).slice(0, 1), voiceId: start[1].voiceId, elevenLabsKey: start[1].elevenLabsKey },
			calls: session.calls.slice(1),
			entries: conversation.entries.map(entry => [entry.role, entry.text]),
			cost: Number(conversation.costUsd.toFixed(5)),
		}, {
			live: { model: 'gemini-live-1', functions: ['list_terminals'], voiceId: '', elevenLabsKey: 'missing' },
			calls: [
				['liveToolResponse', [{ id: 'c1', name: 'list_terminals', text: 'list_terminals ok', isError: false }, { id: 'c2', name: 'remove_everything', text: 'remove_everything is not available to the voice agent.', isError: true }]],
				['liveSendText', 'ありがとう'],
				['stop'],
			],
			entries: [['user', 'ターミナルはいくつある'], ['tool', 'list_terminals'], ['tool', 'remove_everything'], ['assistant', '三つです'], ['user', 'ありがとう']],
			cost: 0.01185,
		});
	});

	test('Gemini Live: an action waits for a yes heard by Para Code, runs the call it kept, and tells Gemini; a withdrawn call is not run', async () => {
		const toolCalls: unknown[] = [];
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'launch_agent', description: '', inputSchema: { type: 'object' } }],
			callTool: async (name: string, args: unknown, humanPressed?: boolean) => { toolCalls.push([name, args, humanPressed]); return { text: 'launched', isError: false }; },
		});
		const { controller, conversation, session, settle } = create({ keys: ['gemini'], settings: { 'paradis.voiceAgent.listening': 'live' }, tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c1', name: 'launch_agent', args: { agent: 'codex' } }] });
		const question = await asked;
		// Gemini が同じ道具をもう一度呼んでも、それは新しい確かめ（前の確かめは取り下げる）
		const pendingReply = session.calls.find(call => Array.isArray(call) && call[0] === 'liveToolResponse');
		session.emitter.fire({ type: 'liveHeard', text: 'はい、お願いします' });
		await settle();
		await settle();
		await settle();
		const asked2 = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c3', name: 'launch_agent', args: { agent: 'claude' } }] });
		await asked2;
		session.emitter.fire({ type: 'liveToolCancel', ids: ['c3'] });
		await settle();
		await settle();
		await controller.stop();
		assert.deepStrictEqual({
			question,
			pendingReply,
			toolCalls,
			notices: session.calls.filter(call => Array.isArray(call) && call[0] === 'liveSendText'),
			decisions: conversation.entries.filter(entry => entry.role === 'approval').map(entry => entry.decision),
		}, {
			question: 'codex を起動します。よろしいですか？',
			pendingReply: ['liveToolResponse', [{ id: 'c1', name: 'launch_agent', text: 'Not done yet: Para Code is waiting for the user\'s confirmation. Ask the user in one short sentence whether to do this, then wait: codex を起動します。よろしいですか？ Do not call this tool again; Para Code will tell you the result.', isError: false }]],
			toolCalls: [['launch_agent', { agent: 'codex' }, true]],
			notices: [['liveSendText', '[Para Code] The user confirmed. launch_agent: launched']],
			decisions: ['approved', 'declined'],
		});
	});

	test('Gemini Live: does not start without the Gemini key', async () => {
		const { controller, conversation, session } = create({ keys: ['elevenlabs'], settings: { 'paradis.voiceAgent.listening': 'live' } });
		await controller.start();
		assert.deepStrictEqual({ state: controller.state, problem: conversation.problem, calls: session.calls }, {
			state: 'off',
			problem: { kind: 'noKey', provider: 'gemini' },
			calls: [],
		});
	});

	test('Gemini Live: a yes still being checked is not used for a different question, and an action asked while another waits is refused', async () => {
		const toolCalls: unknown[] = [];
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'launch_agent', description: '', inputSchema: { type: 'object' } }],
			callTool: async (name: string, args: unknown) => { toolCalls.push([name, args]); return { text: 'launched', isError: false }; },
		});
		const { controller, conversation, session, settle } = create({ keys: ['gemini'], settings: { 'paradis.voiceAgent.listening': 'live' }, tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c1', name: 'launch_agent', args: { agent: 'codex' } }] });
		await asked;
		// もう 1 つの操作は、前の確かめが済むまで断る
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c2', name: 'launch_agent', args: { agent: 'claude' } }] });
		await settle();
		await settle();
		let release: () => void = () => { };
		session.verifyGate = new Promise<void>(resolve => release = resolve);
		session.emitter.fire({ type: 'liveHeard', text: 'はい' });
		await settle();
		// 声を確かめている間に、窓で「やめる」を押し、Gemini が別の操作を呼んだ
		conversation.decline();
		await settle();
		const asked3 = Event.toPromise(conversation.onDidRequestApproval);
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c3', name: 'launch_agent', args: { agent: 'gemini' } }] });
		await asked3;
		release();
		await settle();
		await settle();
		const stillWaiting = conversation.approval !== undefined;
		await controller.stop();
		conversation.cancel();
		await settle();
		assert.deepStrictEqual({
			refused: session.calls.filter(call => Array.isArray(call) && call[0] === 'liveToolResponse' && (call[1] as { id: string }[])[0].id === 'c2').map(call => (call as [string, { isError: boolean }[]])[1][0].isError),
			stillWaiting,
			toolCalls,
			notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text),
		}, {
			refused: [true],
			stillWaiting: true,
			toolCalls: [],
			notes: ['「はい」と聞こえましたが、確かめている間に聞いている内容が替わったので、この答えは使いませんでした。'],
		});
	});

	test('Gemini Live: text for a terminal or a task for an agent is sent only with the window button, with the whole text on the card', async () => {
		const toolCalls: unknown[] = [];
		const tools = upcastPartial<IParadisVoiceAgentToolsService>({
			listTools: async () => [{ name: 'send_terminal_input', description: '', inputSchema: { type: 'object' } }],
			callTool: async (name: string, args: unknown, humanPressed?: boolean) => { toolCalls.push([name, args, humanPressed]); return { text: 'sent', isError: false }; },
		});
		const { controller, conversation, session, settle } = create({ keys: ['gemini'], settings: { 'paradis.voiceAgent.listening': 'live' }, tools });
		await controller.start();
		session.emitter.fire({ type: 'state', state: 'listening' });
		const asked = Event.toPromise(conversation.onDidRequestApproval);
		const body = 'テストを全部流して、落ちたものだけ直してください。ほかのファイルは触らないこと';
		session.emitter.fire({ type: 'liveToolCall', calls: [{ id: 'c1', name: 'send_terminal_input', args: { terminal_id: 't1', text: body, press_enter: true } }] });
		const question = await asked;
		session.emitter.fire({ type: 'liveHeard', text: 'はい' });
		await settle();
		await settle();
		const afterVoice = { toolCalls: [...toolCalls], waiting: conversation.approval?.requiresButton };
		conversation.approve();
		await settle();
		await settle();
		await controller.stop();
		assert.deepStrictEqual({
			question,
			pending: (session.calls.find(call => Array.isArray(call) && call[0] === 'liveToolResponse') as [string, { text: string }[]])[1][0].text.startsWith('Not done yet: Para Code shows the exact text in its window'),
			afterVoice,
			toolCalls,
			notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text),
		}, {
			question: `ターミナルに「${body}」と入れて Enter を押します。送る文をこのカードで確かめて、よければ「許可」を押してください（声の「はい」では送りません）。`,
			pending: true,
			afterVoice: { toolCalls: [], waiting: true },
			toolCalls: [['send_terminal_input', { terminal_id: 't1', text: body, press_enter: true }, true]],
			notes: ['送る文は声では許可しません。窓のカードで全文を確かめて「許可」を押してください。'],
		});
	});

	test('Gemini Live: a notification goes to Gemini, with only the text Para Code made unless sending screen text is allowed', async () => {
		const results: unknown[] = [];
		for (const share of [false, true]) {
			const { controller, conversation, session, speechRoute } = create({ keys: ['gemini'], settings: { 'paradis.voiceAgent.listening': 'live', 'paradis.voiceAgent.shareScreenText': share } });
			await controller.start();
			session.emitter.fire({ type: 'state', state: 'listening' });
			await speechRoute.sink?.announce({ text: 'api のタブ「秘密の作業」が終わりました', plainText: 'para のエージェントが終わりました。', priority: 'normal' });
			results.push({
				sent: session.calls.filter(call => Array.isArray(call) && call[0] === 'announce'),
				notes: conversation.entries.filter(entry => entry.role === 'note').map(entry => entry.text),
			});
			await controller.stop();
		}
		assert.deepStrictEqual(results, [
			{ sent: [['announce', '[Para Code] A notification for the user (not something the user said). Tell the user briefly in their language: para のエージェントが終わりました。']], notes: ['知らせを読みました: para のエージェントが終わりました。'] },
			{ sent: [['announce', '[Para Code] A notification for the user (not something the user said). Tell the user briefly in their language: api のタブ「秘密の作業」が終わりました']], notes: ['知らせを読みました: api のタブ「秘密の作業」が終わりました'] },
		]);
	});
});
