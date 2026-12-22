/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話の utility process 側。補助プログラム・聞き取り・読み上げはすべて偽物で、マイク・音・通信は使わない。
// 鍵は見本の文字列（本物の鍵ではない）。

import assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IParadisSpeechHelperProcess } from '../../../dictation/node/paradisSpeechEngineService.js';
import { IParadisVoiceAgentSessionEvent } from '../../common/paradisVoiceAgentSession.js';
import { ParadisScribeLive } from '../../node/paradisVoiceAgentScribe.js';
import { IParadisWakeListenerLike, ParadisVoiceAgentSession } from '../../node/paradisVoiceAgentSession.js';
import { ParadisElevenLabsSpeech } from '../../node/paradisVoiceAgentSpeech.js';
import { IParadisVoiceSocket, IParadisVoiceSocketFactory, IParadisVoiceSocketHandlers } from '../../node/paradisVoiceSocket.js';

const FAKE_KEY = 'sk_fake_for_tests';
/** 100 ms の 16 kHz PCM16（無音）を base64 にしたもの。 */
const SILENT_100MS = Buffer.alloc(3200).toString('base64');

class FakeSocket implements IParadisVoiceSocket {
	readonly sent: unknown[] = [];
	closed = false;
	constructor(readonly url: string, readonly headers: Readonly<Record<string, string>>, readonly handlers: IParadisVoiceSocketHandlers) { }
	send(text: string): void {
		this.sent.push(JSON.parse(text));
	}
	close(): void {
		this.closed = true;
	}
	receive(message: object): void {
		this.handlers.message(JSON.stringify(message));
	}
}

function fakeSockets() {
	const sockets: FakeSocket[] = [];
	const factory: IParadisVoiceSocketFactory = (url, headers, handlers) => {
		const socket = new FakeSocket(url, headers, handlers);
		sockets.push(socket);
		return socket;
	};
	return { sockets, factory };
}

class FakeHelper extends EventEmitter implements IParadisSpeechHelperProcess {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly lines: { type: string; gen?: number; value?: unknown }[] = [];
	private pending = '';
	constructor(readonly args: readonly string[]) {
		super();
		this.stdin.setEncoding('utf8');
		this.stdin.on('data', (chunk: string) => {
			const parts = (this.pending + chunk).split('\n');
			this.pending = parts.pop() ?? '';
			for (const part of parts) {
				const { type, gen, value } = JSON.parse(part);
				this.lines.push(gen === undefined && value === undefined ? { type } : value === undefined ? { type, gen } : { type, value });
			}
		});
		this.stdin.on('end', () => setImmediate(() => this.emit('exit', 0, null)));
	}
	send(message: object): void {
		this.stdout.write(`${JSON.stringify(message)}\n`);
	}
	kill(): boolean {
		setImmediate(() => this.emit('exit', null, 'SIGTERM'));
		return true;
	}
}

function flush(): Promise<void> {
	return new Promise(resolve => setImmediate(resolve));
}

suite('Paradis voice agent: listening and speech clients (utility process)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('Scribe: connects with the key in a header, holds audio until the session starts, and passes the transcript on', () => {
		const { sockets, factory } = fakeSockets();
		const scribe = disposables.add(new ParadisScribeLive(factory));
		const events: unknown[] = [];
		disposables.add(scribe.onDidReceiveEvent(event => events.push(event)));
		scribe.connect(FAKE_KEY, 'ja');
		scribe.sendAudio(new Uint8Array(3200));
		const socket = sockets[0];
		const sentBeforeStart = socket.sent.length;
		socket.receive({ message_type: 'session_started' });
		socket.receive({ message_type: 'partial_transcript', text: 'ターミナル' });
		socket.receive({ message_type: 'partial_transcript', text: ' ' });
		socket.receive({ message_type: 'committed_transcript', text: 'ターミナルを見せて' });
		socket.receive({ message_type: 'auth_error', error: 'invalid api key' });
		socket.receive({ message_type: 'committed_transcript', text: 'after failure' });
		assert.deepStrictEqual({
			url: socket.url,
			headers: socket.headers,
			sentBeforeStart,
			sent: socket.sent,
			events,
			seconds: scribe.sentSeconds,
			closed: socket.closed,
		}, {
			url: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&language_code=ja&commit_strategy=turn_prediction&audio_format=pcm_16000',
			headers: { 'xi-api-key': FAKE_KEY },
			sentBeforeStart: 0,
			sent: [{ message_type: 'input_audio_chunk', audio_base_64: SILENT_100MS, commit: false, sample_rate: 16000 }],
			events: [
				{ type: 'ready' },
				{ type: 'partial', text: 'ターミナル' },
				{ type: 'committed', text: 'ターミナルを見せて' },
				{ type: 'failed', failure: 'invalidKey', detail: 'auth_error: invalid api key' },
			],
			seconds: 0.1,
			closed: true,
		});
	});

	test('Scribe: a connection that closes before the session starts is reported as unreachable', () => {
		const { sockets, factory } = fakeSockets();
		const scribe = disposables.add(new ParadisScribeLive(factory));
		const events: unknown[] = [];
		disposables.add(scribe.onDidReceiveEvent(event => events.push(event)));
		scribe.connect(FAKE_KEY);
		sockets[0].handlers.close(1006, '');
		assert.deepStrictEqual(events, [{ type: 'failed', failure: 'network', detail: '1006' }]);
	});

	test('Speech: sends the voice first, then each sentence, and ends after the last audio', () => {
		const { sockets, factory } = fakeSockets();
		const speech = disposables.add(new ParadisElevenLabsSpeech(factory, FAKE_KEY, 'voice-fake'));
		const events: unknown[] = [];
		disposables.add(speech.onDidReceiveEvent(event => events.push(event.type === 'audio' ? { type: 'audio', bytes: [...event.pcm] } : event)));
		speech.push('**ビルド**は終わりました。テストは');
		speech.push('二件落ちています');
		speech.end();
		const socket = sockets[0];
		socket.handlers.open();
		socket.receive({ audio: Buffer.from([1, 2, 3]).toString('base64') });
		socket.receive({ audio: Buffer.from([4]).toString('base64') });
		socket.receive({ is_final: true });
		assert.deepStrictEqual({ url: socket.url, sent: socket.sent, events, closed: socket.closed }, {
			url: 'wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=pcm_24000',
			sent: [
				{ voices: ['voice-fake'] },
				{ inputs: [{ text: 'ビルドは終わりました。', voice_id: 'voice-fake' }] },
				{ flush: true },
				{ inputs: [{ text: 'テストは二件落ちています', voice_id: 'voice-fake' }] },
				{ flush: true },
				{ close_socket: true },
			],
			events: [
				{ type: 'chars', count: 11 },
				{ type: 'chars', count: 12 },
				{ type: 'audio', bytes: [1, 2] },
				{ type: 'audio', bytes: [3, 4] },
				{ type: 'ended' },
			],
			closed: true,
		});
	});
});

suite('Paradis voice agent: voice session (utility process)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function create() {
		let clock = 0;
		const helpers: FakeHelper[] = [];
		const { sockets, factory } = fakeSockets();
		const session = disposables.add(new ParadisVoiceAgentSession({
			helper: {
				helperPath: async () => '/Applications/Para Code.app/Contents/Helpers/ParadisSpeech',
				spawn: (_file, args) => {
					const helper = new FakeHelper(args);
					helpers.push(helper);
					return helper;
				},
			},
			socketFactory: factory,
			now: () => clock,
		}));
		const events: IParadisVoiceAgentSessionEvent[] = [];
		disposables.add(session.onDidChange(event => events.push(event)));
		return { session, helpers, sockets, events, at: (ms: number) => { clock = ms; } };
	}

	test('a finished utterance becomes a turn; the reply is read aloud; real talking over it stops it and is answered', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1.2, language: 'ja', pushToTalk: false });
		const helper = helpers[0];
		const scribe = sockets[0];
		scribe.receive({ message_type: 'session_started' });
		helper.send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		helper.send({ type: 'mic', pcm: SILENT_100MS });
		await flush();
		scribe.receive({ message_type: 'committed_transcript', text: 'ターミナルはいくつある' });
		at(1000);
		await session.speak('ターミナルは三つあります。');
		const speech = sockets[1];
		speech.handlers.open();
		// 1 秒分の音（24 kHz PCM16）
		speech.receive({ audio: Buffer.alloc(48_000, 0x40).toString('base64') });
		at(1500);
		scribe.receive({ message_type: 'partial_transcript', text: 'ターミナルは三つ' });
		at(1600);
		scribe.receive({ message_type: 'partial_transcript', text: '待ってブラウザのほう' });
		at(2500);
		scribe.receive({ message_type: 'committed_transcript', text: '待ってブラウザのほうを見て' });
		await flush();
		assert.deepStrictEqual({
			args: helper.args,
			helperLines: helper.lines,
			micSent: scribe.sent.length,
			speechClosed: speech.closed,
			events: events.filter(event => event.type !== 'usage'),
		}, {
			args: ['voice-io', '--rate', '1.2'],
			helperLines: [{ type: 'play', gen: 0 }, { type: 'stop', gen: 1 }],
			micSent: 1,
			speechClosed: true,
			events: [
				{ type: 'state', state: 'starting' },
				{ type: 'state', state: 'listening', voiceProcessing: true },
				{ type: 'turn', text: 'ターミナルはいくつある', supersedes: false, reply: 1 },
				{ type: 'speaking', speaking: true },
				{ type: 'firstAudio', afterSpeechEndMs: 1000 },
				{ type: 'echo', where: 'partial' },
				{ type: 'interim', text: '待ってブラウザのほう' },
				{ type: 'stopped', reason: 'partial', abortReply: false },
				{ type: 'speaking', speaking: false },
				{ type: 'interimCleared' },
				{ type: 'turn', text: '待ってブラウザのほうを見て', supersedes: false, reply: 2 },
			],
		});
		await session.stop();
	});

	test('a reply read while it is made: parts go to one speech, talking over it stops the reply, and late parts of a stopped reply are not read', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: false });
		const scribe = sockets[0];
		scribe.receive({ message_type: 'session_started' });
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		at(1000);
		scribe.receive({ message_type: 'committed_transcript', text: 'ターミナルを見て' });
		await session.speakPart(1, '見てみます。');
		await session.speakPart(1, 'ターミナルは');
		const speech = sockets[1];
		speech.handlers.open();
		at(1400);
		speech.receive({ audio: Buffer.alloc(48_000, 0x40).toString('base64') });
		// 返事の途中（考え中）に話し始めたので、返事ごと止める
		at(1600);
		scribe.receive({ message_type: 'partial_transcript', text: 'ちょっと待ってそれじゃない' });
		// 止まったと知る前に窓が送った続きは読まない
		await session.speakPart(1, '三つです。');
		await session.speakEnd(1);
		const socketsAfterStop = sockets.length;
		// 次の返事: 道具を待つ間に読み上げの接続が閉じても、続きはつなぎ直して読む
		at(3000);
		scribe.receive({ message_type: 'committed_transcript', text: 'ブラウザのほう' });
		await session.speakPart(2, '見ます。');
		sockets[2].handlers.open();
		sockets[2].handlers.close(1000, '');
		await session.speakPart(2, '開いています。');
		await session.speakEnd(2);
		sockets[3].handlers.open();
		assert.deepStrictEqual({
			firstSpeech: speech.sent,
			socketsAfterStop,
			reopened: sockets[3].sent,
			events: events.filter(event => event.type === 'turn' || event.type === 'stopped' || event.type === 'firstAudio'),
		}, {
			firstSpeech: [{ voices: ['voice-fake'] }, { inputs: [{ text: '見てみます。', voice_id: 'voice-fake' }] }, { flush: true }],
			socketsAfterStop: 2,
			reopened: [{ voices: ['voice-fake'] }, { inputs: [{ text: '開いています。', voice_id: 'voice-fake' }] }, { flush: true }, { close_socket: true }],
			events: [
				{ type: 'turn', text: 'ターミナルを見て', supersedes: false, reply: 1 },
				{ type: 'firstAudio', afterSpeechEndMs: 400 },
				{ type: 'stopped', reason: 'partial', abortReply: true },
				{ type: 'turn', text: 'ブラウザのほう', supersedes: false, reply: 2 },
			],
		});
		await session.stop();
	});

	test('a reply that plays to the end reports that speaking is over', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: false });
		sockets[0].receive({ message_type: 'session_started' });
		at(0);
		await session.speak('ビルドは終わりました。');
		sockets[1].handlers.open();
		// 0.1 秒分の音
		sockets[1].receive({ audio: Buffer.alloc(4800, 0x40).toString('base64') });
		sockets[1].receive({ is_final: true });
		at(150);
		helpers[0].send({ type: 'played', gen: 0 });
		helpers[0].send({ type: 'idle' });
		await flush();
		const beforeTail = events.filter(event => event.type === 'speaking');
		at(500);
		await new Promise<void>(resolve => setTimeout(resolve, 350));
		assert.deepStrictEqual({ beforeTail, after: events.filter(event => event.type === 'speaking') }, {
			beforeTail: [{ type: 'speaking', speaking: true }],
			after: [{ type: 'speaking', speaking: true }, { type: 'speaking', speaking: false }],
		});
		await session.stop();
	});

	test('its own voice coming back is dropped with a reason, and a denied microphone ends the session', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: false });
		sockets[0].receive({ message_type: 'session_started' });
		await session.speak('ビルドは終わりました。');
		sockets[1].handlers.open();
		sockets[1].receive({ audio: Buffer.alloc(48_000, 0x40).toString('base64') });
		at(800);
		sockets[0].receive({ message_type: 'committed_transcript', text: 'ビルドは終わりました' });
		helpers[0].send({ type: 'error', code: 'micDenied', message: 'microphone access is not allowed for Para Code' });
		await flush();
		assert.deepStrictEqual(events.filter(event => event.type !== 'usage'), [
			{ type: 'state', state: 'starting' },
			{ type: 'speaking', speaking: true },
			{ type: 'echo', where: 'committed' },
			{ type: 'dropped', reason: 'echo', text: 'ビルドは終わりました' },
			{ type: 'failed', where: 'mic', code: 'micDenied', detail: 'microphone access is not allowed for Para Code' },
			{ type: 'speaking', speaking: false },
			{ type: 'state', state: 'stopped' },
		]);
	});

	test('push to talk: the microphone is muted until the key is held, and nothing is sent before', async () => {
		const { session, helpers, sockets } = create();
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: true });
		sockets[0].receive({ message_type: 'session_started' });
		helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
		await flush();
		const before = sockets[0].sent.length;
		await session.setTalking(true);
		helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
		await flush();
		await session.setTalking(false);
		await flush();
		assert.deepStrictEqual({ before, after: sockets[0].sent.length, lines: helpers[0].lines }, {
			before: 0,
			after: 1,
			lines: [{ type: 'mute', value: true }, { type: 'mute', value: false }, { type: 'mute', value: true }],
		});
		await session.stop();
	});

	test('with a wake word: stays off the network until the wake word in the enrolled voice, and goes back after a quiet while', async () => {
		let clock = 0;
		const helpers: FakeHelper[] = [];
		const { sockets, factory } = fakeSockets();
		// 待ち受けの代わり: 音を足すたびに、次の書き起こしと埋め込みで 1 区間を返す
		const heard: { text: string; embedding: number[] }[] = [];
		const listener = {
			lastSegment: undefined as { samples: Float32Array; joined: Float32Array; endSample: number } | undefined,
			accept() {
				const next = heard.shift();
				if (!next) {
					return [];
				}
				const segment = { samples: new Float32Array(16_000), joined: new Float32Array(16_000), endSample: 0, next };
				this.lastSegment = segment;
				current = next;
				return [segment];
			},
			speaking: () => false,
			transcribe: () => current?.text ?? '',
			embed: () => current ? Float32Array.from(current.embedding) : undefined,
		};
		let current: { text: string; embedding: number[] } | undefined;
		const session = disposables.add(new ParadisVoiceAgentSession({
			helper: { helperPath: async () => '/x/ParadisSpeech', spawn: (_file, args) => { const helper = new FakeHelper(args); helpers.push(helper); return helper; } },
			socketFactory: factory,
			now: () => clock,
			createWakeListener: async () => listener,
		}));
		const events: IParadisVoiceAgentSessionEvent[] = [];
		disposables.add(session.onDidChange(event => events.push(event)));
		const voiceprint = { version: 1 as const, model: 'm', embedding: [1, 0, 0], segments: 3, seconds: 6, savedAt: '' };
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: false, wake: { phrase: 'neepara', modelDir: '/models', voiceprint } });
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		const mic = async (text: string, embedding: number[]) => {
			heard.push({ text, embedding });
			helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
			await flush();
		};
		await mic('こんにちは', [1, 0, 0]);
		const socketsWhileStandby = sockets.length;
		await mic('ねえパラ', [0, 1, 0]);
		const afterOtherVoice = sockets.length;
		await mic('ねえパラ', [0.9, 0.1, 0]);
		const afterWake = sockets.length;
		const yes = await session.verifyLastUtterance();
		await mic('はい', [0, 0, 1]);
		const otherYes = await session.verifyLastUtterance();
		clock = 25_000;
		await new Promise(resolve => setTimeout(resolve, 1100));
		assert.deepStrictEqual({
			socketsWhileStandby,
			afterOtherVoice,
			afterWake,
			scribeClosed: sockets[0]?.closed,
			yes,
			otherYes,
			events: events.filter(event => event.type === 'wake' || event.type === 'state').map(event => event.type === 'wake' ? ['wake', event.woke] : ['state', (event as { state: string }).state]),
		}, {
			socketsWhileStandby: 0,
			afterOtherVoice: 0,
			afterWake: 1,
			scribeClosed: true,
			yes: 'match',
			otherYes: 'mismatch',
			events: [['state', 'starting'], ['state', 'standby'], ['wake', false], ['wake', true], ['state', 'listening'], ['state', 'standby']],
		});
		await session.stop();
	});

	test('reads a notification after the reply and its speech are done, counts it as read when talked over, and gives back what it could not read', async () => {
		const { session, helpers, sockets, at } = create();
		at(5000);
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'voice-fake', rate: 1, language: 'ja', pushToTalk: false });
		sockets[0].receive({ message_type: 'session_started' });
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		await session.speak('返事です。');
		sockets[1].handlers.open();
		sockets[1].receive({ audio: Buffer.alloc(4800, 0x40).toString('base64') });
		// 読み上げ中に届いた通知は、読み終わるまで待つ
		const first = session.announce('ビルドが終わりました。');
		const socketsWhileSpeaking = sockets.length;
		at(6000);
		sockets[1].receive({ is_final: true });
		await flush();
		sockets[2].handlers.open();
		sockets[2].receive({ audio: Buffer.alloc(4800, 0x40).toString('base64') });
		sockets[2].receive({ is_final: true });
		const firstSpoken = await first;
		// 返事を作っている間の通知は、返事を終えるまで待つ。読み始めてすぐ止めたら、鳴っていないので元の読み上げへ戻す
		sockets[0].receive({ message_type: 'committed_transcript', text: 'テストは通った？' });
		at(8000);
		const second = session.announce('承認を待っています。');
		const socketsWhileThinking = sockets.length;
		await session.endReply();
		const socketsAfterReply = sockets.length;
		await session.stopSpeaking();
		const secondSpoken = await second;
		// 終えたら、読めなかった通知は false
		at(9000);
		const third = session.announce('質問しています。');
		await session.stop();
		assert.deepStrictEqual({ socketsWhileSpeaking, firstSpoken, socketsWhileThinking, socketsAfterReply, secondSpoken, thirdSpoken: await third }, {
			socketsWhileSpeaking: 2,
			firstSpoken: true,
			socketsWhileThinking: 3,
			socketsAfterReply: 4,
			secondSpoken: false,
			thirdSpoken: false,
		});
	});

	test('enrolls a voice from the speech heard while enrolling, and refuses too little', async () => {
		const helpers: FakeHelper[] = [];
		const { factory } = fakeSockets();
		let seconds = 0;
		const listener = {
			lastSegment: undefined,
			accept: () => seconds-- > 0 ? [{ samples: new Float32Array(16_000 * 2), joined: new Float32Array(0), endSample: 0 }] : [],
			speaking: () => false,
			transcribe: () => '',
			embed: () => Float32Array.from([0.5, 0.5]),
		};
		const session = disposables.add(new ParadisVoiceAgentSession({
			helper: { helperPath: async () => '/x/ParadisSpeech', spawn: (_file, args) => { const helper = new FakeHelper(args); helpers.push(helper); return helper; } },
			socketFactory: factory,
			now: () => Date.parse('2026-12-20T00:00:00Z'),
			createWakeListener: async () => listener,
		}));
		await session.start({ elevenLabsKey: FAKE_KEY, voiceId: 'v', rate: 1, language: 'ja', pushToTalk: false, wake: { phrase: 'neepara', modelDir: '/m' } });
		await session.startEnroll();
		seconds = 2;
		for (let index = 0; index < 2; index++) {
			helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
		}
		await flush();
		const tooShort = await session.finishEnroll();
		await session.startEnroll();
		seconds = 3;
		for (let index = 0; index < 3; index++) {
			helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
		}
		await flush();
		const enrolled = await session.finishEnroll();
		assert.deepStrictEqual({ tooShort, enrolled }, {
			tooShort: 'tooShort',
			enrolled: { version: 1, model: '3dspeaker campplus zh_en 16k advanced', embedding: [0.5, 0.5], segments: 3, seconds: 6, savedAt: '2026-12-20T00:00:00.000Z' },
		});
		await session.stop();
	});
});

suite('Paradis voice agent: Gemini Live session (utility process)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const LIVE = { geminiKey: 'gemini_fake_for_tests', model: 'gemini-live-1', system: 'be brief', functions: [{ name: 'list_terminals', description: 'list', parameters: { type: 'object' } }] };
	/** 100 ms の 16 kHz PCM16（大きい声の代わり）。 */
	const LOUD_100MS = Buffer.alloc(3200, 0x7f).toString('base64');

	function create(createWakeListener?: () => Promise<IParadisWakeListenerLike>) {
		let clock = 0;
		const helpers: FakeHelper[] = [];
		const { sockets, factory } = fakeSockets();
		const session = disposables.add(new ParadisVoiceAgentSession({
			helper: { helperPath: async () => '/x/ParadisSpeech', spawn: (_file, args) => { const helper = new FakeHelper(args); helpers.push(helper); return helper; } },
			socketFactory: factory,
			now: () => clock,
			liveAnnounceTimeoutMs: 30,
			...(createWakeListener ? { createWakeListener } : {}),
		}));
		const events: IParadisVoiceAgentSessionEvent[] = [];
		disposables.add(session.onDidChange(event => events.push(event)));
		// 0 秒では「鳴らし終えた直後」とみなされるので、時計は少し進めておく
		clock = 5000;
		return { session, helpers, sockets, events, at: (ms: number) => { clock = ms; } };
	}

	test('sends the setup with the key in a header, holds audio until the setup is done, and turns the transcripts into the heard text and the reply', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE });
		const gemini = sockets[0];
		gemini.handlers.open();
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		helpers[0].send({ type: 'mic', pcm: SILENT_100MS });
		await flush();
		const sentBeforeSetup = gemini.sent.length;
		gemini.receive({ setupComplete: {} });
		gemini.receive({ serverContent: { inputTranscription: { text: 'ターミナルは' } } });
		gemini.receive({ serverContent: { inputTranscription: { text: 'いくつある' } } });
		at(6000);
		// 0.1 秒分の返事の声（24 kHz PCM16）と、その書き起こし
		gemini.receive({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(4800, 0x40).toString('base64') } }] } } });
		gemini.receive({ serverContent: { outputTranscription: { text: '三つです' } } });
		gemini.receive({ serverContent: { turnComplete: true }, usageMetadata: { promptTokensDetails: [{ modality: 'TEXT', tokenCount: 2000 }, { modality: 'AUDIO', tokenCount: 100 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 80 }], thoughtsTokenCount: 300 } });
		await flush();
		assert.deepStrictEqual({
			url: gemini.url,
			headers: gemini.headers,
			setup: gemini.sent[0],
			sentBeforeSetup,
			audioAfterSetup: gemini.sent[1],
			helperLines: helpers[0].lines,
			events: events.filter(event => event.type !== 'usage'),
		}, {
			url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
			headers: { 'x-goog-api-key': 'gemini_fake_for_tests' },
			setup: {
				setup: {
					model: 'models/gemini-live-1',
					generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'ja-JP' } },
					systemInstruction: { parts: [{ text: 'be brief' }] },
					tools: [{ functionDeclarations: [{ name: 'list_terminals', description: 'list', parameters: { type: 'object' }, behavior: 'BLOCKING' }] }],
					realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 500 }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' },
					inputAudioTranscription: { languageCodes: ['ja-JP'] },
					outputAudioTranscription: {},
					sessionResumption: {},
					contextWindowCompression: { slidingWindow: {} },
				},
			},
			sentBeforeSetup: 1,
			audioAfterSetup: { realtimeInput: { audio: { data: SILENT_100MS, mimeType: 'audio/pcm;rate=16000' } } },
			helperLines: [{ type: 'play', gen: 0 }],
			events: [
				{ type: 'state', state: 'starting' },
				{ type: 'state', state: 'listening', voiceProcessing: true },
				{ type: 'interim', text: 'ターミナルは' },
				{ type: 'interim', text: 'ターミナルはいくつある' },
				{ type: 'interimCleared' },
				{ type: 'liveHeard', text: 'ターミナルはいくつある' },
				{ type: 'firstAudio', afterSpeechEndMs: 0 },
				{ type: 'speaking', speaking: true },
				{ type: 'liveUsage', usage: { audioIn: 100, textIn: 2000, audioOut: 80, textOut: 300 } },
				{ type: 'liveReply', text: '三つです', interrupted: false },
			],
		});
		await session.stop();
	});

	test('passes tool calls to the window and their results back, stops the reply when the user talks over it, and reconnects with the resume handle', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE });
		sockets[0].handlers.open();
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		sockets[0].receive({ setupComplete: {} });
		sockets[0].receive({ sessionResumptionUpdate: { newHandle: 'handle-1', resumable: true } });
		sockets[0].receive({ toolCall: { functionCalls: [{ id: 'c1', name: 'list_terminals', args: {} }] } });
		await session.liveToolResponse([{ id: 'c1', name: 'list_terminals', text: '3 terminals', isError: false }]);
		await session.liveSendText('[Para Code] done');
		at(10_000);
		// 1 秒分の返事の声
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(48_000, 0x40).toString('base64') } }] } } });
		sockets[0].receive({ serverContent: { outputTranscription: { text: 'ええと' } } });
		for (const ms of [10_400, 10_500, 10_600, 10_700, 10_800]) {
			at(ms);
			helpers[0].send({ type: 'mic', pcm: LOUD_100MS });
			await flush();
		}
		// 止めた後に届いた返事の残りは鳴らさない
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(4800, 0x40).toString('base64') } }] } } });
		sockets[0].receive({ serverContent: { outputTranscription: { text: 'ターミナルは' } } });
		sockets[0].receive({ serverContent: { turnComplete: true } });
		sockets[0].receive({ toolCallCancellation: { ids: ['c2'] } });
		sockets[0].receive({ goAway: { timeLeft: '10s' } });
		const firstClosed = sockets[0].closed;
		sockets[1].handlers.open();
		sockets[1].receive({ setupComplete: {} });
		// setup の後に何も送らず 120 秒たつと 1008 で閉じる。すぐにはつながず、次に送るときに続きからつなぐ
		sockets[1].handlers.close(1008, 'idle');
		const socketsAfterIdleClose = sockets.length;
		await session.liveSendText('まだいる？');
		sockets[2].handlers.open();
		await flush();
		assert.deepStrictEqual({
			firstSent: sockets[0].sent.slice(1).map(sent => Object.keys(sent as object)[0]),
			toolResponse: sockets[0].sent[1],
			text: sockets[0].sent[2],
			firstClosed,
			socketsAfterIdleClose,
			resumed: [(sockets[1].sent[0] as { setup: { sessionResumption: unknown } }).setup.sessionResumption, (sockets[2].sent[0] as { setup: { sessionResumption: unknown } }).setup.sessionResumption],
			helperLines: helpers[0].lines,
			events: events.filter(event => event.type !== 'usage' && event.type !== 'state'),
		}, {
			firstSent: ['toolResponse', 'realtimeInput', 'realtimeInput', 'realtimeInput', 'realtimeInput', 'realtimeInput', 'realtimeInput'],
			toolResponse: { toolResponse: { functionResponses: [{ id: 'c1', name: 'list_terminals', response: { output: '3 terminals' } }] } },
			text: { realtimeInput: { text: '[Para Code] done' } },
			firstClosed: true,
			socketsAfterIdleClose: 2,
			resumed: [{ handle: 'handle-1' }, { handle: 'handle-1' }],
			helperLines: [{ type: 'play', gen: 0 }, { type: 'stop', gen: 1 }],
			events: [
				{ type: 'liveToolCall', calls: [{ id: 'c1', name: 'list_terminals', args: {} }] },
				{ type: 'speaking', speaking: true },
				{ type: 'stopped', reason: 'localVoice', abortReply: false },
				{ type: 'speaking', speaking: false },
				{ type: 'liveReply', text: 'ええと', interrupted: true },
				{ type: 'liveToolCancel', ids: ['c2'] },
			],
		});
		await session.stop();
	});

	test('its own question coming back through the microphone is dropped, not taken as what the user said', async () => {
		const { session, helpers, sockets, events, at } = create();
		await session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE });
		sockets[0].handlers.open();
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		sockets[0].receive({ setupComplete: {} });
		at(6000);
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(24_000, 0x40).toString('base64') } }] } } });
		sockets[0].receive({ serverContent: { outputTranscription: { text: 'codex を起動するか？' } } });
		sockets[0].receive({ serverContent: { turnComplete: true } });
		at(6300);
		sockets[0].receive({ serverContent: { inputTranscription: { text: 'codex を起動するか' } } });
		at(6600);
		sockets[0].receive({ serverContent: { outputTranscription: { text: 'うむ' } } });
		await flush();
		assert.deepStrictEqual(events.filter(event => event.type === 'liveHeard' || event.type === 'dropped'), [
			{ type: 'dropped', reason: 'echo', text: 'codex を起動するか' },
		]);
		await session.stop();
	});

	test('a key the server refuses before the setup is done ends the session with the reason', async () => {
		const { session, sockets, events } = create();
		await session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE });
		sockets[0].handlers.close(1007, 'API key not valid. Please pass a valid API key.');
		await flush();
		assert.deepStrictEqual(events.filter(event => event.type !== 'usage'), [
			{ type: 'state', state: 'starting' },
			{ type: 'failed', where: 'live', code: 'invalidKey', detail: '1007 API key not valid. Please pass a valid API key.' },
			{ type: 'state', state: 'stopped' },
		]);
	});

	test('with a wake word: does not connect while waiting, and typed text wakes it and is sent after the setup', async () => {
		const listener: IParadisWakeListenerLike = { lastSegment: undefined, accept: () => [], speaking: () => false, transcribe: () => '', embed: () => undefined };
		const { session, helpers, sockets } = create(async () => listener);
		await session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE, wake: { phrase: 'neepara', modelDir: '/models' } });
		helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		helpers[0].send({ type: 'mic', pcm: LOUD_100MS });
		await flush();
		const socketsWhileStandby = sockets.length;
		await session.liveSendText('ビルドは終わった？');
		sockets[0].handlers.open();
		sockets[0].receive({ setupComplete: {} });
		assert.deepStrictEqual({ socketsWhileStandby, sent: sockets[0].sent.slice(1) }, {
			socketsWhileStandby: 0,
			sent: [{ realtimeInput: { text: 'ビルドは終わった？' } }],
		});
		await session.stop();
	});

	async function readyLive() {
		const created = create();
		await created.session.start({ elevenLabsKey: '', voiceId: '', rate: 1, language: 'ja', pushToTalk: false, live: LIVE });
		created.sockets[0].handlers.open();
		created.helpers[0].send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		await flush();
		created.sockets[0].receive({ setupComplete: {} });
		return created;
	}
	const VOICE_100MS = () => Buffer.alloc(4800, 0x40).toString('base64');

	test('a notification is handed to Gemini after the reply is done, and counts as read only when Gemini starts speaking', async () => {
		const { session, sockets, at } = await readyLive();
		// 返事の途中に届いた通知は、返事が済むまで渡さない
		at(6000);
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE_100MS() } }] } } });
		const announced = session.announce('[Para Code] api が終わりました');
		await flush();
		const sentDuringReply = sockets[0].sent.length;
		at(9000);
		sockets[0].receive({ serverContent: { turnComplete: true } });
		await flush();
		const sentAfterReply = sockets[0].sent.slice(1);
		let settled = false;
		void announced.then(() => settled = true);
		await flush();
		const settledBeforeVoice = settled;
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE_100MS() } }] } } });
		assert.deepStrictEqual({ sentDuringReply, sentAfterReply, settledBeforeVoice, spoken: await announced }, {
			sentDuringReply: 1,
			sentAfterReply: [{ realtimeInput: { text: '[Para Code] api が終わりました' } }],
			settledBeforeVoice: false,
			spoken: true,
		});
		await session.stop();
	});

	test('a notification Gemini does not speak in time is not read, and the late reply to it is not played', async () => {
		const { session, helpers, sockets, at } = await readyLive();
		at(6000);
		const announced = session.announce('[Para Code] api が終わりました');
		// 決めた時間を過ぎても鳴らない
		at(6050);
		await new Promise(resolve => setTimeout(resolve, 60));
		const spoken = await announced;
		// 遅れて来た返事は鳴らさない
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE_100MS() } }] } } });
		sockets[0].receive({ serverContent: { turnComplete: true } });
		// 利用者が話した後の返事は鳴らす
		sockets[0].receive({ serverContent: { inputTranscription: { text: 'ビルドは？' } } });
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE_100MS() } }] } } });
		await flush();
		assert.deepStrictEqual({ spoken, played: helpers[0].lines.filter(line => line.type === 'play').length }, { spoken: false, played: 1 });
		await session.stop();
	});

	test('after a notification timed out, the reply to what the user typed or decided in the window is played', async () => {
		const { session, helpers, sockets, at } = await readyLive();
		at(6000);
		const announced = session.announce('[Para Code] api が終わりました');
		at(6050);
		await new Promise(resolve => setTimeout(resolve, 60));
		const spoken = await announced;
		// 窓の「許可」の結果（文字の欄から送った文も同じ口）を渡した後の返事は鳴らす
		await session.liveSendText('[Para Code] The user confirmed. launch_agent: launched');
		sockets[0].receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: VOICE_100MS() } }] } } });
		await flush();
		assert.deepStrictEqual({ spoken, played: helpers[0].lines.filter(line => line.type === 'play').length }, { spoken: false, played: 1 });
		await session.stop();
	});

	test('a notification is not handed over while the connection is down or being set up again, nor kept when the connection is replaced', async () => {
		const { session, sockets, at } = await readyLive();
		at(6000);
		// 前の接続へ渡した通知は、つなぎ直したら読めなかったことにする
		const beforeReconnect = session.announce('[Para Code] 一つ目');
		await flush();
		sockets[0].receive({ goAway: { timeLeft: '1s' } });
		const whileReconnecting = await session.announce('[Para Code] 二つ目');
		sockets[1].handlers.open();
		sockets[1].receive({ setupComplete: {} });
		const first = await beforeReconnect;
		// 120 秒何も送らずに閉じた（次に送るときにつなぐ）間も渡さない
		sockets[1].handlers.close(1008, 'idle');
		const whileClosed = await session.announce('[Para Code] 三つ目');
		assert.deepStrictEqual({ first, whileReconnecting, whileClosed, sentAfterReconnect: sockets[1].sent.slice(1) }, {
			first: false,
			whileReconnecting: false,
			whileClosed: false,
			sentAfterReconnect: [],
		});
		await session.stop();
	});
});
