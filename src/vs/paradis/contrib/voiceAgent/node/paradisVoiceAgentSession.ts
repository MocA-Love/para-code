/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話（utility process）。マイクと読み上げ（ParadisSpeech voice-io）、聞き取り（Scribe v3 Live）、
// 読み上げの合成（ElevenLabs v4 Turbo）をつなぎ、誰が話す番かを ../common/paradisVoiceAgentTurnTaking.ts で決める。
// 返事を作る文字の LLM は窓（renderer）にある。窓とは ../common/paradisVoiceAgentSession.ts の約束で話す。

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IParadisSpeechEngineHost } from '../../dictation/node/paradisSpeechEngineService.js';
import { IParadisVoiceAgentSession, IParadisVoiceAgentSessionEvent, IParadisVoiceAgentSessionStart } from '../common/paradisVoiceAgentSession.js';
import { PARADIS_VOICE_AGENT_INTERIM_TIMEOUT_MS, PARADIS_VOICE_AGENT_SPEAKING_TAIL_MS, ParadisVoiceAgentTurnAction, ParadisVoiceAgentTurnTaking } from '../common/paradisVoiceAgentTurnTaking.js';
import { PARADIS_VOICE_IO_MIC_SAMPLE_RATE, PARADIS_VOICE_IO_PLAY_SAMPLE_RATE, paradisPcmDurationMs, paradisPcmRms } from '../common/paradisVoiceIo.js';
import { ParadisScribeLive } from './paradisVoiceAgentScribe.js';
import { ParadisElevenLabsSpeech } from './paradisVoiceAgentSpeech.js';
import { ParadisVoiceIo } from './paradisVoiceIo.js';
import { IParadisVoiceSocketFactory } from './paradisVoiceSocket.js';

/** 料金の目安を窓へ知らせる間隔の下限。 */
const USAGE_INTERVAL_MS = 1000;

export interface IParadisVoiceAgentSessionHost {
	readonly helper: IParadisSpeechEngineHost;
	readonly socketFactory: IParadisVoiceSocketFactory;
	readonly now?: () => number;
}

class ParadisVoiceAgentRun extends Disposable {
	readonly turns = new ParadisVoiceAgentTurnTaking();
	readonly io: ParadisVoiceIo;
	readonly scribe: ParadisScribeLive;
	/** 今の返事の読み上げ（と、その知らせの受け口）。止めると捨てる */
	readonly speechStore = this._register(new MutableDisposable<DisposableStore>());
	speech: ParadisElevenLabsSpeech | undefined;
	readonly interimTimer = this._register(new MutableDisposable());
	/** 鳴らし終えた後の余韻（読み上げ中とみなす間）が過ぎたら、話し終えたと知らせ直す。 */
	readonly tailTimer = this._register(new MutableDisposable());
	/** 今の世代で補助プログラムへ積んだ音の数と、鳴らし終えたと知らせが来た数。 */
	queuedChunks = 0;
	playedChunks = 0;
	speechChars = 0;
	rate: number;
	speakingReported = false;
	lastUsageAt = 0;
	/** 押して話すで、今押している。 */
	talking = false;

	constructor(readonly options: IParadisVoiceAgentSessionStart, host: IParadisVoiceAgentSessionHost) {
		super();
		this.rate = options.rate;
		this.io = this._register(new ParadisVoiceIo(host.helper));
		this.scribe = this._register(new ParadisScribeLive(host.socketFactory));
	}

	add<T extends IDisposable>(disposable: T): T {
		return this._register(disposable);
	}

	clearSpeech(): void {
		this.speech = undefined;
		this.speechStore.clear();
	}
}

export class ParadisVoiceAgentSession extends Disposable implements IParadisVoiceAgentSession {

	private readonly _onDidChange = this._register(new Emitter<IParadisVoiceAgentSessionEvent>());
	readonly onDidChange = this._onDidChange.event;

	private readonly run = this._register(new MutableDisposable<ParadisVoiceAgentRun>());
	private readonly now: () => number;

	constructor(private readonly host: IParadisVoiceAgentSessionHost) {
		super();
		this.now = host.now ?? Date.now;
	}

	async start(options: IParadisVoiceAgentSessionStart): Promise<void> {
		this.run.clear();
		const run = new ParadisVoiceAgentRun(options, this.host);
		this.run.value = run;
		this.fire({ type: 'state', state: 'starting' });
		run.add(run.io.onDidReceiveEvent(event => {
			if (this.run.value !== run) {
				return;
			}
			switch (event.type) {
				case 'ready':
					this.fire({ type: 'state', state: 'listening', voiceProcessing: event.voiceProcessing });
					return;
				case 'mic':
					this.onMic(run, event.pcm);
					return;
				case 'played':
					if (event.gen === run.turns.gen) {
						run.playedChunks++;
					}
					return;
				case 'idle':
					// 補助プログラムが idle を書いた直後に次の音を積んだ場合は、まだ鳴る音がある。積んだ分を鳴らし終えたときだけ信じる
					if (run.playedChunks >= run.queuedChunks) {
						run.turns.playbackIdle(this.now());
						this.updateSpeaking(run);
					}
					return;
				case 'route':
					return;
				case 'error':
					this.fire({ type: 'failed', where: 'mic', code: event.code, detail: event.message });
					this.end(run);
					return;
			}
		}));
		run.add(run.scribe.onDidReceiveEvent(event => {
			if (this.run.value !== run) {
				return;
			}
			const now = this.now();
			switch (event.type) {
				case 'partial':
					this.apply(run, run.turns.partial(event.text, now));
					return;
				case 'committed':
					this.apply(run, run.turns.committed(event.text, now));
					return;
				case 'failed':
					this.fire({ type: 'failed', where: 'listen', code: event.failure, detail: event.detail });
					this.end(run);
					return;
				case 'closed':
					this.end(run);
					return;
				case 'ready':
				case 'eagerEnd':
					return;
			}
		}));
		run.scribe.connect(options.elevenLabsKey, options.language);
		await run.io.start(options.rate);
		if (this.run.value === run && options.pushToTalk) {
			run.io.setMuted(true);
		}
	}

	async speak(text: string): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		run.turns.setThinking(false);
		if (!text.trim()) {
			return;
		}
		const store = new DisposableStore();
		const speech = store.add(new ParadisElevenLabsSpeech(this.host.socketFactory, run.options.elevenLabsKey, run.options.voiceId));
		run.speechStore.value = store;
		run.speech = speech;
		store.add(speech.onDidReceiveEvent(event => {
			if (run.speech !== speech) {
				return;
			}
			const now = this.now();
			switch (event.type) {
				case 'audio':
					run.turns.audioQueued(paradisPcmDurationMs(event.pcm, PARADIS_VOICE_IO_PLAY_SAMPLE_RATE), paradisPcmRms(event.pcm), run.rate, now);
					run.io.play(run.turns.gen, event.pcm);
					run.queuedChunks++;
					this.updateSpeaking(run);
					return;
				case 'chars':
					run.speechChars += event.count;
					this.reportUsage(run, true);
					return;
				case 'ended':
					run.turns.speechEnded();
					run.clearSpeech();
					this.updateSpeaking(run);
					return;
				case 'failed':
					run.turns.speechEnded();
					run.clearSpeech();
					this.fire({ type: 'failed', where: 'speech', code: event.failure, detail: event.detail });
					this.updateSpeaking(run);
					return;
			}
		}));
		run.turns.speechText(text, this.now());
		speech.push(text);
		speech.end();
		this.updateSpeaking(run);
	}

	async endReply(): Promise<void> {
		this.run.value?.turns.setThinking(false);
	}

	async stopSpeaking(): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		const action = run.turns.stopByUser(this.now());
		if (action) {
			this.apply(run, [action]);
		}
	}

	async setRate(rate: number): Promise<void> {
		const run = this.run.value;
		if (run) {
			run.rate = rate;
			run.io.setRate(rate);
		}
	}

	async setTalking(talking: boolean): Promise<void> {
		const run = this.run.value;
		if (run?.options.pushToTalk) {
			run.talking = talking;
			run.io.setMuted(!talking);
		}
	}

	async stop(): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		run.scribe.close();
		await run.io.close();
		if (this.run.value === run) {
			this.end(run);
		}
	}

	private onMic(run: ParadisVoiceAgentRun, pcm: Uint8Array): void {
		if (run.options.pushToTalk && !run.talking) {
			// 補助プログラムが mute を読むまでの間に届いた分も送らない
			return;
		}
		run.scribe.sendAudio(pcm);
		const action = run.turns.micChunk(paradisPcmRms(pcm), paradisPcmDurationMs(pcm, PARADIS_VOICE_IO_MIC_SAMPLE_RATE), this.now());
		if (action) {
			this.apply(run, [action]);
		}
		this.reportUsage(run, false);
	}

	private apply(run: ParadisVoiceAgentRun, actions: readonly ParadisVoiceAgentTurnAction[]): void {
		for (const action of actions) {
			switch (action.type) {
				case 'interim':
					run.interimTimer.value = this.timeout(() => {
						const cleared = run.turns.interimTimedOut();
						if (cleared && this.run.value === run) {
							this.fire({ type: 'interimCleared' });
						}
					}, PARADIS_VOICE_AGENT_INTERIM_TIMEOUT_MS);
					this.fire({ type: 'interim', text: action.text });
					break;
				case 'interimCleared':
					run.interimTimer.clear();
					this.fire({ type: 'interimCleared' });
					break;
				case 'echo':
					this.fire({ type: 'echo', where: action.where });
					break;
				case 'stop':
					this.fire({ type: 'stopped', reason: action.reason, abortReply: action.abortReply });
					this.applyStop(run, action.nextGen);
					break;
				case 'dropped':
					this.fire({ type: 'dropped', reason: action.reason, text: action.text });
					break;
				case 'turn':
					// 窓は必ず返事を作るか endReply を呼ぶ。その間は「考え中」（読み上げ中ではないので止めない）
					run.turns.setThinking(true);
					this.fire({ type: 'turn', text: action.text, supersedes: action.supersedes });
					break;
			}
		}
	}

	private applyStop(run: ParadisVoiceAgentRun, nextGen: number): void {
		run.clearSpeech();
		run.io.stopPlayback(nextGen);
		run.queuedChunks = 0;
		run.playedChunks = 0;
		this.updateSpeaking(run);
	}

	private updateSpeaking(run: ParadisVoiceAgentRun): void {
		const now = this.now();
		const speaking = run.turns.speaking(now);
		if (speaking !== run.speakingReported) {
			run.speakingReported = speaking;
			this.fire({ type: 'speaking', speaking });
		}
		// 読み上げの文字を送り終えて音を待つだけになったら、鳴り終わる見込みと余韻が過ぎたときにもう一度見る
		// （補助プログラムの idle が来なくても「話しています」のまま残らないように）
		if (speaking && !run.turns.awaitingSpeech) {
			run.tailTimer.value = this.timeout(() => {
				if (this.run.value === run) {
					this.updateSpeaking(run);
				}
			}, Math.max(run.turns.playingUntil, now) + PARADIS_VOICE_AGENT_SPEAKING_TAIL_MS - now + 1);
		} else {
			run.tailTimer.clear();
		}
	}

	private reportUsage(run: ParadisVoiceAgentRun, force: boolean): void {
		const now = this.now();
		if (!force && now - run.lastUsageAt < USAGE_INTERVAL_MS) {
			return;
		}
		run.lastUsageAt = now;
		this.fire({ type: 'usage', listenSeconds: run.scribe.sentSeconds, speechChars: run.speechChars });
	}

	private end(run: ParadisVoiceAgentRun): void {
		if (this.run.value !== run) {
			return;
		}
		this.reportUsage(run, true);
		if (run.speakingReported) {
			this.fire({ type: 'speaking', speaking: false });
		}
		this.run.clear();
		this.fire({ type: 'state', state: 'stopped' });
	}

	private timeout(callback: () => void, ms: number) {
		const handle = setTimeout(callback, ms);
		return toDisposable(() => clearTimeout(handle));
	}

	private fire(event: IParadisVoiceAgentSessionEvent): void {
		this._onDidChange.fire(event);
	}
}
