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
import { ParadisVoiceAgentSession } from '../../node/paradisVoiceAgentSession.js';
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
				{ type: 'turn', text: 'ターミナルはいくつある', supersedes: false },
				{ type: 'speaking', speaking: true },
				{ type: 'echo', where: 'partial' },
				{ type: 'interim', text: '待ってブラウザのほう' },
				{ type: 'stopped', reason: 'partial', abortReply: false },
				{ type: 'speaking', speaking: false },
				{ type: 'interimCleared' },
				{ type: 'turn', text: '待ってブラウザのほうを見て', supersedes: false },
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
