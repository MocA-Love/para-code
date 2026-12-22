/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話（utility process）。マイクと読み上げ（ParadisSpeech voice-io）、聞き取り（Scribe v3 Live）、
// 読み上げの合成（ElevenLabs v4 Turbo）をつなぎ、誰が話す番かを ../common/paradisVoiceAgentTurnTaking.ts で決める。
// 返事を作る文字の LLM は窓（renderer）にある。窓とは ../common/paradisVoiceAgentSession.ts の約束で話す。
// Gemini Live の作りでは、Scribe と ElevenLabs の代わりに Gemini Live（./paradisVoiceAgentGeminiLive.ts）が聞き取り・
// 返事・声を受け持つ。回り込み・相づち・割り込みの判断は同じ ParadisVoiceAgentTurnTaking で行い、道具は窓に頼む。

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IParadisSpeechEngineHost } from '../../dictation/node/paradisSpeechEngineService.js';
import { IParadisVoiceAgentSession, IParadisVoiceAgentSessionEvent, IParadisVoiceAgentSessionStart } from '../common/paradisVoiceAgentSession.js';
import { PARADIS_VOICE_AGENT_INTERIM_TIMEOUT_MS, PARADIS_VOICE_AGENT_SPEAKING_TAIL_MS, ParadisVoiceAgentTurnAction, ParadisVoiceAgentTurnTaking } from '../common/paradisVoiceAgentTurnTaking.js';
import { PARADIS_VOICE_IO_MIC_SAMPLE_RATE, PARADIS_VOICE_IO_PLAY_SAMPLE_RATE, paradisPcmDurationMs, paradisPcmRms } from '../common/paradisVoiceIo.js';
import { ParadisScribeLive } from './paradisVoiceAgentScribe.js';
import { ParadisGeminiLive } from './paradisVoiceAgentGeminiLive.js';
import { IParadisVoiceAgentLiveToolResponse, ParadisVoiceAgentLiveMessage } from '../common/paradisVoiceAgentGeminiLive.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { ParadisElevenLabsSpeech } from './paradisVoiceAgentSpeech.js';
import { ParadisVoiceIo } from './paradisVoiceIo.js';
import { IParadisVoiceSocketFactory } from './paradisVoiceSocket.js';
import { IParadisWakeSegment, paradisLoadSherpa, PARADIS_VOICE_AGENT_SPEAKER_MODEL, ParadisVoiceAgentWakeListener } from './paradisVoiceAgentWakeListener.js';
import {
	IParadisVoiceAgentVoiceprint,
	paradisVoiceAgentMatchWake,
	paradisVoiceAgentWakeRest,
	paradisVoiceAgentSameSpeaker,
	paradisVoiceAgentVoiceprint,
} from '../common/paradisVoiceAgentWake.js';
import type { ParadisVoiceAgentSpeakerVerdict } from '../common/paradisVoiceAgentConfirm.js';

/** Gemini Live に通知を渡してから、Gemini の声が鳴り始めるのを待つ上限。過ぎたら読めなかったことにする。 */
export const PARADIS_VOICE_AGENT_LIVE_ANNOUNCE_TIMEOUT_MS = 10_000;
/** 読めなかったことにした通知への Gemini の遅れた返事を捨てる間（この間に利用者が話さなければ捨てる）。 */
const LIVE_LATE_REPLY_WINDOW_MS = 30_000;

/** 料金の目安を窓へ知らせる間隔の下限。 */
const USAGE_INTERVAL_MS = 1000;
/** ウェイクワードで起きた後、この間だれも話さず読み上げも考え中もなければ待ち受けに戻る（試作と同じ 20 秒）。 */
export const PARADIS_VOICE_AGENT_WAKE_IDLE_MS = 20_000;

/** 待ち受けの部品（テストで差し替える）。 */
export interface IParadisWakeListenerLike {
	accept(pcm: Uint8Array): IParadisWakeSegment[];
	speaking(): boolean;
	transcribe(samples: Float32Array): string;
	embed(samples: Float32Array): Float32Array | undefined;
	readonly lastSegment: IParadisWakeSegment | undefined;
}

export interface IParadisVoiceAgentSessionHost {
	readonly helper: IParadisSpeechEngineHost;
	readonly socketFactory: IParadisVoiceSocketFactory;
	readonly now?: () => number;
	/** Gemini Live に渡した通知の声を待つ上限（テストで短くする）。既定は PARADIS_VOICE_AGENT_LIVE_ANNOUNCE_TIMEOUT_MS */
	readonly liveAnnounceTimeoutMs?: number;
	/** 待ち受けの部品を作る（モデルの置き場から）。無ければ sherpa-onnx で作る。 */
	readonly createWakeListener?: (modelDir: string) => Promise<IParadisWakeListenerLike>;
}

/** sherpa-onnx の部品（native）を読めなかった。 */
class ParadisWakeEngineError extends Error { }

/** ウェイクワードを使うときの状態。 */
interface IParadisWakeState {
	readonly phrase: NonNullable<IParadisVoiceAgentSessionStart['wake']>['phrase'];
	readonly listener: IParadisWakeListenerLike;
	voiceprint: IParadisVoiceAgentVoiceprint | undefined;
	standby: boolean;
	lastActivityAt: number;
	enroll: { readonly embeddings: Float32Array[]; seconds: number } | undefined;
}

class ParadisVoiceAgentRun extends Disposable {
	readonly turns = new ParadisVoiceAgentTurnTaking();
	readonly io: ParadisVoiceIo;
	/** 聞き取りの接続。ウェイクワードの待ち受けの間は切っておく（音を外へ送らない）。 */
	readonly scribeStore = this._register(new MutableDisposable<DisposableStore>());
	private scribeLive: ParadisScribeLive | undefined;
	/** Gemini Live の接続（Gemini Live の作りのとき）。待ち受けの間は切っておく。 */
	readonly liveStore = this._register(new MutableDisposable<DisposableStore>());
	live: ParadisGeminiLive | undefined;
	/** Gemini Live: 今の発話の書き起こし（断片をつないだもの）。返事が始まったら確定として渡す */
	liveUser = '';
	/** Gemini Live: 今の返事の書き起こし */
	liveReply = '';
	/** Gemini Live: 返事を作っている（声か書き起こしが届き始め、turnComplete がまだ） */
	liveGenerating = false;
	/** Gemini Live: 割り込みで止めた返事の残りを、turnComplete まで捨てる */
	liveDropping = false;
	/** これまでの接続で送った音の長さ（秒）。 */
	listenedSeconds = 0;
	wake: IParadisWakeState | undefined;
	/** 操作の確かめの答えを待っている（待ち受けに戻さない）。 */
	holdAwake = false;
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
	/** 今の返事の番号（turn ごとに増える）と、止めた返事の番号。 */
	reply = 0;
	closedReply = 0;
	/** 返事の最初の音を待っている（話し終わりの時刻）。 */
	firstAudioFrom: number | undefined;
	/** 読む順番を待っている通知の読み上げ（返事と読み上げが済むまで待つ）。 */
	readonly announcements: { readonly text: string; readonly resolve: (spoken: boolean) => void }[] = [];
	/** 今読んでいる通知（played は音を 1 つでも鳴らしたか）。 */
	announcing: { readonly text: string; readonly resolve: (spoken: boolean) => void; played: boolean } | undefined;
	readonly announceTimer = this._register(new MutableDisposable());
	/** Gemini Live: 渡した通知の声を待つ時間切れ。 */
	readonly liveAnnounceTimer = this._register(new MutableDisposable());
	/**
	 * Gemini Live: 読めなかったことにした通知への遅れた返事を捨てる期限（ミリ秒の時刻）。利用者が話し始めたら 0 に戻す
	 * （その後の返事は利用者への返事なので鳴らす）。
	 */
	liveDropLateReplyUntil = 0;

	constructor(readonly options: IParadisVoiceAgentSessionStart, host: IParadisVoiceAgentSessionHost) {
		super();
		this.rate = options.rate;
		this.io = this._register(new ParadisVoiceIo(host.helper));
	}

	get scribe(): ParadisScribeLive | undefined {
		return this.scribeLive;
	}

	/** 聞き取りの接続を入れ替える（知らせの受け口も一緒に捨てる）。 */
	setScribe(store: DisposableStore | undefined, scribe: ParadisScribeLive | undefined): void {
		this.scribeLive = scribe;
		this.scribeStore.value = store;
	}

	get listenSeconds(): number {
		return this.listenedSeconds + (this.scribe?.sentSeconds ?? 0);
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
		// 鍵の無い Gemini Live は始めない（窓で確かめてから呼ぶ）
		if (options.live && !options.live.geminiKey) {
			this.fire({ type: 'failed', where: 'live', code: 'invalidKey', detail: 'no key' });
			this.fire({ type: 'state', state: 'stopped' });
			return;
		}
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
					// ウェイクワードを使うなら、マイクが入っても待ち受けから始める
					this.fire({ type: 'state', state: run.wake?.standby ? 'standby' : 'listening', voiceProcessing: event.voiceProcessing });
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
		if (options.wake) {
			try {
				const listener = await (this.host.createWakeListener ?? (async (modelDir: string) => {
					let sherpa;
					try {
						sherpa = await paradisLoadSherpa();
					} catch (error) {
						// 部品（native）が読めない。モデルを落とし直しても直らない
						throw new ParadisWakeEngineError(error instanceof Error ? error.message : String(error));
					}
					return new ParadisVoiceAgentWakeListener(sherpa, modelDir);
				}))(options.wake.modelDir);
				run.wake = { phrase: options.wake.phrase, listener, voiceprint: options.wake.voiceprint, standby: true, lastActivityAt: this.now(), enroll: undefined };
			} catch (error) {
				this.fire({ type: 'failed', where: 'wake', code: error instanceof ParadisWakeEngineError ? 'engineMissing' : 'modelMissing', detail: error instanceof Error ? error.message : String(error) });
				this.end(run);
				return;
			}
			if (this.run.value !== run) {
				return;
			}
			run.add(this.interval(() => this.checkIdle(run), 1000));
		} else {
			this.connectListener(run);
		}
		await run.io.start(options.rate);
		if (this.run.value === run && options.pushToTalk) {
			run.io.setMuted(true);
		}
	}

	/** 聞き取りをつなぐ（起きたとき・ウェイクワードを使わないときは始めに）。 */
	private connectListener(run: ParadisVoiceAgentRun): void {
		if (run.options.live) {
			this.connectLive(run, run.options.live);
		} else {
			this.connectScribe(run);
		}
	}

	private connectLive(run: ParadisVoiceAgentRun, live: NonNullable<IParadisVoiceAgentSessionStart['live']>): void {
		if (run.live) {
			run.live.connect();
			return;
		}
		const store = new DisposableStore();
		const client = store.add(new ParadisGeminiLive(this.host.socketFactory, live.geminiKey, { model: live.model, system: live.system, functions: live.functions, language: run.options.language }, this.now));
		run.live = client;
		run.liveStore.value = store;
		store.add(client.onDidReceiveEvent(event => {
			if (this.run.value !== run || run.live !== client) {
				return;
			}
			if (event.type === 'failed') {
				this.fire({ type: 'failed', where: 'live', code: event.failure, detail: event.detail });
				this.end(run);
				return;
			}
			this.onLiveMessage(run, event.message);
		}));
		client.connect();
	}

	private onLiveMessage(run: ParadisVoiceAgentRun, message: ParadisVoiceAgentLiveMessage): void {
		const now = this.now();
		if (run.wake) {
			run.wake.lastActivityAt = now;
		}
		switch (message.type) {
			case 'usage':
				this.fire({ type: 'liveUsage', usage: message.usage });
				return;
			case 'inputInterim':
				// 利用者が話し始めた。この後の返事は利用者への返事なので鳴らす
				run.liveDropLateReplyUntil = 0;
				this.apply(run, run.turns.partial(run.liveUser + message.text, now));
				return;
			case 'input':
				run.liveDropLateReplyUntil = 0;
				run.liveUser += message.text;
				this.apply(run, run.turns.partial(run.liveUser, now));
				return;
			case 'interrupted': {
				const stop = run.turns.serverInterrupted(now);
				if (stop) {
					this.apply(run, [stop]);
				}
				return;
			}
			case 'audio': {
				this.finishLiveUser(run, now);
				// 読めなかったことにした通知への遅れた返事（返事の始まり）は、残りも含めて鳴らさない
				if (!run.liveGenerating && run.liveDropLateReplyUntil > now && !run.announcing) {
					run.liveDropping = true;
				}
				run.liveDropLateReplyUntil = 0;
				run.liveGenerating = true;
				if (run.liveDropping) {
					return;
				}
				// 渡した通知の声が鳴り始めた（返事ではないので、最初の音までの時間には数えない）
				if (run.announcing && !run.announcing.played) {
					const announcing = run.announcing;
					announcing.played = true;
					run.announcing = undefined;
					run.liveAnnounceTimer.clear();
					announcing.resolve(true);
				} else {
					this.noteFirstAudio(run, now);
				}
				const pcm = decodeBase64(message.data).buffer;
				run.turns.audioQueued(paradisPcmDurationMs(pcm, PARADIS_VOICE_IO_PLAY_SAMPLE_RATE), paradisPcmRms(pcm), run.rate, now);
				run.io.play(run.turns.gen, pcm);
				run.queuedChunks++;
				this.updateSpeaking(run);
				return;
			}
			case 'output':
				this.finishLiveUser(run, now);
				run.liveGenerating = true;
				if (!run.liveDropping) {
					run.liveReply += message.text;
					// 回り込みの判断に使う（鳴らした文字）。turnComplete まで「読み上げの文字がまだある」扱い
					run.turns.speechText(message.text, now);
				}
				return;
			case 'toolCall':
				this.finishLiveUser(run, now);
				// 窓が道具を行う間は考え中（待ち受けに戻さない・考え中は割り込みで止めない）
				run.turns.setThinking(true);
				this.fire({ type: 'liveToolCall', calls: message.calls });
				return;
			case 'toolCancel':
				this.fire({ type: 'liveToolCancel', ids: message.ids });
				return;
			case 'turnComplete': {
				this.finishLiveUser(run, now);
				const reply = run.liveReply.trim();
				if (reply) {
					this.fire({ type: 'liveReply', text: reply, interrupted: run.liveDropping });
				}
				run.liveReply = '';
				run.liveGenerating = false;
				run.liveDropping = false;
				run.turns.speechEnded();
				this.updateSpeaking(run);
				this.pumpAnnouncements(run);
				return;
			}
			case 'setupComplete':
				// つなぎ直した。前の接続の作りかけの返事は届かないので、読み上げの状態を戻す
				run.liveUser = '';
				run.liveReply = '';
				run.liveGenerating = false;
				run.liveDropping = false;
				run.turns.speechEnded();
				this.updateSpeaking(run);
				// 前の接続へ渡した通知は届いていない（鳴っていなければ読めなかったことにする）
				if (run.announcing && !run.announcing.played) {
					const announcing = run.announcing;
					run.announcing = undefined;
					run.liveAnnounceTimer.clear();
					announcing.resolve(false);
				}
				this.pumpAnnouncements(run);
				return;
			case 'resumeHandle':
			case 'goAway':
			case 'activityStart':
			case 'activityEnd':
			case 'generationComplete':
				return;
		}
	}

	/** 返事が始まった（か返事の番が終わった）ので、ここまでの発話を確定として扱う。 */
	private finishLiveUser(run: ParadisVoiceAgentRun, now: number): void {
		const text = run.liveUser;
		if (!text.trim()) {
			return;
		}
		run.liveUser = '';
		this.apply(run, run.turns.committed(text, now));
	}

	private connectScribe(run: ParadisVoiceAgentRun): void {
		if (run.scribe) {
			return;
		}
		const store = new DisposableStore();
		const scribe = store.add(new ParadisScribeLive(this.host.socketFactory));
		run.setScribe(store, scribe);
		store.add(scribe.onDidReceiveEvent(event => {
			if (this.run.value !== run || run.scribe !== scribe) {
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
		scribe.connect(run.options.elevenLabsKey, run.options.language);
	}

	/** 待ち受けに戻る（聞き取りの接続を切る）。 */
	private enterStandby(run: ParadisVoiceAgentRun): void {
		if (!run.wake || run.wake.standby) {
			return;
		}
		run.wake.standby = true;
		// 待ち受けに戻るので、まだ読んでいない通知は窓が元の読み上げで鳴らす
		for (const item of run.announcements.splice(0)) {
			item.resolve(false);
		}
		// 待ち受けの間は Gemini Live も切る（音を外へ送らない。続きの handle は次につなぐときに使う）
		run.live?.close();
		const scribe = run.scribe;
		if (scribe) {
			run.listenedSeconds += scribe.sentSeconds;
			run.setScribe(undefined, undefined);
		}
		this.fire({ type: 'state', state: 'standby' });
	}

	/** 起きる（ウェイクワード・文字で話しかけた・見張りの知らせ）。 */
	private wakeUp(run: ParadisVoiceAgentRun): void {
		if (!run.wake?.standby) {
			return;
		}
		run.wake.standby = false;
		run.wake.lastActivityAt = this.now();
		this.connectListener(run);
		this.fire({ type: 'state', state: 'listening' });
	}

	private checkIdle(run: ParadisVoiceAgentRun): void {
		const wake = run.wake;
		const now = this.now();
		if (!wake || wake.standby || wake.enroll || this.run.value !== run) {
			return;
		}
		if (run.turns.speaking(now) || run.turns.isThinking || run.holdAwake) {
			wake.lastActivityAt = now;
			return;
		}
		if (now - wake.lastActivityAt > PARADIS_VOICE_AGENT_WAKE_IDLE_MS) {
			this.enterStandby(run);
		}
	}

	/** 操作の確かめの答えを待っている間は、待ち受けに戻らない。 */
	async holdAwake(hold: boolean): Promise<void> {
		const run = this.run.value;
		if (run) {
			run.holdAwake = hold;
			if (run.wake) {
				run.wake.lastActivityAt = this.now();
			}
		}
	}

	/** 窓から起こす（文字で話しかけたとき）。 */
	async wake(): Promise<void> {
		const run = this.run.value;
		if (run) {
			this.wakeUp(run);
		}
	}

	/** 直前の発話が登録した声か（確かめの「はい」に使う）。声を登録していなければ unavailable。 */
	async verifyLastUtterance(): Promise<ParadisVoiceAgentSpeakerVerdict> {
		const wake = this.run.value?.wake;
		const segment = wake?.listener.lastSegment;
		if (!wake?.voiceprint || !segment) {
			return 'unavailable';
		}
		const embedding = wake.listener.embed(segment.joined);
		return embedding ? (paradisVoiceAgentSameSpeaker(wake.voiceprint, embedding).same ? 'match' : 'mismatch') : 'unavailable';
	}

	/** 声の登録を始める（この間の声の区間の埋め込みを集める。音は残さない）。 */
	async startEnroll(): Promise<void> {
		const run = this.run.value;
		if (run?.wake) {
			run.wake.enroll = { embeddings: [], seconds: 0 };
			this.fire({ type: 'enroll', state: 'collecting', segments: 0, seconds: 0 });
		}
	}

	/** 声の登録を終える。足りなければ tooShort。登録した声は窓が保存し、この後の比較に使う。 */
	async finishEnroll(): Promise<IParadisVoiceAgentVoiceprint | 'tooShort' | 'notStarted'> {
		const wake = this.run.value?.wake;
		const enroll = wake?.enroll;
		if (!wake || !enroll) {
			return 'notStarted';
		}
		wake.enroll = undefined;
		const voiceprint = paradisVoiceAgentVoiceprint(enroll.embeddings, enroll.seconds, PARADIS_VOICE_AGENT_SPEAKER_MODEL, new Date(this.now()));
		if (!voiceprint) {
			return 'tooShort';
		}
		wake.voiceprint = voiceprint;
		return voiceprint;
	}

	/** 声の登録をやめる・登録した声を外す。 */
	async cancelEnroll(forget: boolean): Promise<void> {
		const wake = this.run.value?.wake;
		if (wake) {
			wake.enroll = undefined;
			if (forget) {
				wake.voiceprint = undefined;
			}
		}
	}

	async speak(text: string): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		run.turns.setThinking(false);
		if (!text.trim() || run.options.live) {
			// Gemini Live の作りでは、声は Gemini が出す
			this.pumpAnnouncements(run);
			return;
		}
		this.preemptAnnouncement(run);
		this.startSpeech(run, text);
	}

	/** 通知を読んでいる途中なら、返事を先にする（まだ鳴っていなければ、通知は返事の後に読み直す）。 */
	private preemptAnnouncement(run: ParadisVoiceAgentRun): void {
		const announcing = run.announcing;
		if (announcing) {
			run.announcing = undefined;
			if (announcing.played) {
				announcing.resolve(true);
			} else {
				run.announcements.unshift({ text: announcing.text, resolve: announcing.resolve });
			}
		}
	}

	/**
	 * 通知を読み上げる。Gemini Live の作りでは Gemini へ文字で渡す（Gemini が話す）。Scribe の作りでは、
	 * 返事を作っている間・読み上げ中は、それが済むまで待ってから読む。鳴らせたら true
	 * （話し始めて止めた場合も）、何も鳴らせなかったら false（窓は元の通知の読み上げに戻す）。
	 */
	async announce(text: string): Promise<boolean> {
		const run = this.run.value;
		if (run === undefined || !text.trim() || run.wake?.standby) {
			return false;
		}
		return new Promise<boolean>(resolve => {
			run.announcements.push({ text, resolve });
			this.pumpAnnouncements(run);
		});
	}

	/** 返事も読み上げも無ければ、次の通知を読む。まだなら少し後に見直す。 */
	private pumpAnnouncements(run: ParadisVoiceAgentRun): void {
		if (this.run.value !== run || run.announcing || !run.announcements.length) {
			return;
		}
		const now = this.now();
		// 返事を作っている・読み上げ中・利用者の番（Gemini Live で聞き取りの途中・返事の途中）は待つ
		const userTurn = run.options.live !== undefined && (run.liveUser.trim().length > 0 || run.liveGenerating);
		if (run.speech || run.turns.isThinking || run.turns.speaking(now) || userTurn) {
			run.announceTimer.value = this.timeout(() => this.pumpAnnouncements(run), 300);
			return;
		}
		const next = run.announcements.shift();
		if (!next) {
			return;
		}
		if (run.options.live) {
			this.announceLive(run, next);
			return;
		}
		run.announcing = { text: next.text, resolve: next.resolve, played: false };
		this.startSpeech(run, next.text);
	}

	/**
	 * Gemini Live に通知を渡し、Gemini の声が鳴り始めたら読めたことにする。つながっていない・つなぎ直しの途中なら、
	 * 渡さずに読めなかったことにする。決めた時間のうちに鳴らなければ読めなかったことにし、その後に遅れて来た返事は
	 * （利用者が話し始めるまでは）鳴らさない。
	 */
	private announceLive(run: ParadisVoiceAgentRun, next: { readonly text: string; readonly resolve: (spoken: boolean) => void }): void {
		if (!run.live?.isReady) {
			next.resolve(false);
			this.pumpAnnouncements(run);
			return;
		}
		run.announcing = { text: next.text, resolve: next.resolve, played: false };
		run.liveAnnounceTimer.value = this.timeout(() => {
			const announcing = run.announcing;
			if (this.run.value !== run || !announcing || announcing.played) {
				return;
			}
			run.announcing = undefined;
			run.liveDropLateReplyUntil = this.now() + LIVE_LATE_REPLY_WINDOW_MS;
			announcing.resolve(false);
			this.pumpAnnouncements(run);
		}, this.host.liveAnnounceTimeoutMs ?? PARADIS_VOICE_AGENT_LIVE_ANNOUNCE_TIMEOUT_MS);
		run.live.sendText(next.text);
	}

	/** 今の通知を読み終えた（鳴らした分があれば true で返す）。 */
	private finishAnnouncement(run: ParadisVoiceAgentRun): void {
		const announcing = run.announcing;
		if (announcing) {
			run.announcing = undefined;
			announcing.resolve(announcing.played);
		}
		this.pumpAnnouncements(run);
	}

	private startSpeech(run: ParadisVoiceAgentRun, text: string): void {
		const speech = this.openSpeech(run);
		run.turns.speechText(text, this.now());
		speech.push(text);
		speech.end();
		this.updateSpeaking(run);
	}

	async speakPart(reply: number, text: string): Promise<void> {
		const run = this.run.value;
		if (run === undefined || run.options.live || reply !== run.reply || reply <= run.closedReply || !text) {
			return;
		}
		// 通知を読んでいる途中なら返事を先にする。道具を待つ間に読み上げの接続が閉じていたら（読み終えた・相手が切った）、つなぎ直す
		if (run.announcing) {
			this.preemptAnnouncement(run);
			run.clearSpeech();
		}
		const speech = run.speech ?? this.openSpeech(run);
		run.turns.speechText(text, this.now());
		speech.push(text);
		this.updateSpeaking(run);
	}

	async speakEnd(reply: number): Promise<void> {
		const run = this.run.value;
		if (run === undefined || reply !== run.reply) {
			return;
		}
		run.turns.setThinking(false);
		run.speech?.end();
		this.updateSpeaking(run);
	}

	/** 読み上げの接続を開く（返事・通知。返事を流しながら読むときは、文字を speakPart で足し、speakEnd で締める）。 */
	private openSpeech(run: ParadisVoiceAgentRun): ParadisElevenLabsSpeech {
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
					if (run.announcing) {
						run.announcing.played = true;
					} else {
						this.noteFirstAudio(run, now);
					}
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
				case 'failed':
					// 返事の途中（考え中）に閉じても、続きは speakPart がつなぎ直して読む
					run.turns.speechEnded();
					run.clearSpeech();
					if (event.type === 'failed') {
						this.fire({ type: 'failed', where: 'speech', code: event.failure, detail: event.detail });
					}
					this.updateSpeaking(run);
					this.finishAnnouncement(run);
					return;
			}
		}));
		return speech;
	}

	/** 返事の最初の音なら、話し終わりからの時間を知らせる（1 つの返事で 1 回）。 */
	private noteFirstAudio(run: ParadisVoiceAgentRun, now: number): void {
		const from = run.firstAudioFrom;
		if (from !== undefined) {
			run.firstAudioFrom = undefined;
			this.fire({ type: 'firstAudio', afterSpeechEndMs: Math.max(0, now - from) });
		}
	}

	async endReply(): Promise<void> {
		const run = this.run.value;
		if (run) {
			run.turns.setThinking(false);
			this.pumpAnnouncements(run);
		}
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

	/** Gemini Live: 道具の結果を返す。 */
	async liveToolResponse(responses: readonly IParadisVoiceAgentLiveToolResponse[]): Promise<void> {
		const run = this.run.value;
		if (run?.live) {
			run.turns.setThinking(false);
			// 道具の結果を受けた続きの返事は鳴らす
			run.liveDropLateReplyUntil = 0;
			run.live.sendToolResponse(responses);
		}
	}

	/** Gemini Live: 文字で話しかける。待ち受けの間なら起こす。 */
	async liveSendText(text: string): Promise<void> {
		const run = this.run.value;
		if (!run?.options.live || !text.trim()) {
			return;
		}
		this.wakeUp(run);
		// 利用者の操作（文字の欄・窓の「許可」「やめる」の結果）への返事は鳴らす
		run.liveDropLateReplyUntil = 0;
		run.live?.sendText(text);
	}

	async stop(): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		run.scribe?.close();
		run.live?.close();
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
		if (run.wake && !this.onWakeAudio(run, run.wake, pcm)) {
			return;
		}
		if (run.live) {
			run.live.sendAudio(pcm);
		} else {
			run.scribe?.sendAudio(pcm);
		}
		const action = run.turns.micChunk(paradisPcmRms(pcm), paradisPcmDurationMs(pcm, PARADIS_VOICE_IO_MIC_SAMPLE_RATE), this.now());
		if (action) {
			this.apply(run, [action]);
		}
		this.reportUsage(run, false);
	}

	/** 待ち受けの部品へ音を渡す。聞き取りへも送るなら true（起きていて、声の登録中でない）。 */
	private onWakeAudio(run: ParadisVoiceAgentRun, wake: IParadisWakeState, pcm: Uint8Array): boolean {
		const segments = wake.listener.accept(pcm);
		if (wake.listener.speaking()) {
			wake.lastActivityAt = this.now();
		}
		if (wake.enroll) {
			const enroll = wake.enroll;
			for (const segment of segments) {
				const embedding = wake.listener.embed(segment.samples);
				if (embedding) {
					enroll.embeddings.push(embedding);
					enroll.seconds += segment.samples.length / PARADIS_VOICE_IO_MIC_SAMPLE_RATE;
				}
			}
			if (segments.length) {
				this.fire({ type: 'enroll', state: 'collecting', segments: enroll.embeddings.length, seconds: Math.round(enroll.seconds * 10) / 10 });
			}
			return false;
		}
		if (!wake.standby) {
			return true;
		}
		for (const segment of segments) {
			const heard = wake.listener.transcribe(segment.joined);
			if (!paradisVoiceAgentMatchWake(heard, wake.phrase)) {
				continue;
			}
			// 声を登録していれば、反応した区間が登録した声か比べる（別の人の声では起きない）
			if (wake.voiceprint) {
				const embedding = wake.listener.embed(segment.joined);
				const verdict = embedding ? paradisVoiceAgentSameSpeaker(wake.voiceprint, embedding) : { same: false, score: 0 };
				if (!verdict.same) {
					this.fire({ type: 'wake', woke: false, similarity: verdict.score });
					continue;
				}
				this.fire({ type: 'wake', woke: true, similarity: verdict.score });
			} else {
				this.fire({ type: 'wake', woke: true });
			}
			this.wakeUp(run);
			// 「ねえパラ、ビルドは終わった？」のように続けて話した分があれば、それを最初の発話として渡す（試作と同じ）
			const rest = paradisVoiceAgentWakeRest(heard, wake.phrase);
			if (rest !== undefined) {
				this.apply(run, run.turns.committed(heard, this.now()));
				// Gemini Live はつなぐ前の音を聞いていないので、聞き取った文（ウェイクワードを含む）を文字で渡す
				run.live?.sendText(heard);
			}
			break;
		}
		return false;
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
					// Gemini Live の返事の途中で止めたら、その返事の残りは turnComplete まで捨てる
					if (run.live && run.liveGenerating) {
						run.liveDropping = true;
					}
					this.fire({ type: 'stopped', reason: action.reason, abortReply: action.abortReply });
					this.applyStop(run, action.nextGen);
					break;
				case 'dropped':
					this.fire({ type: 'dropped', reason: action.reason, text: action.text });
					break;
				case 'turn':
					if (run.options.live) {
						// 返事は Gemini が作る。窓は記録と、確かめの答えにだけ使う
						run.firstAudioFrom = this.speechEndAt(run);
						this.fire({ type: 'liveHeard', text: action.text });
						break;
					}
					// 窓は必ず返事を作るか endReply を呼ぶ。その間は「考え中」（読み上げ中ではないので止めない）
					run.turns.setThinking(true);
					run.reply++;
					run.firstAudioFrom = this.speechEndAt(run);
					this.fire({ type: 'turn', text: action.text, supersedes: action.supersedes, reply: run.reply });
					break;
			}
		}
	}

	/** 話し終わりの時刻（最後に大きい声が聞こえた時刻。古すぎれば今）。 */
	private speechEndAt(run: ParadisVoiceAgentRun): number {
		const now = this.now();
		const voice = run.turns.lastVoiceAt;
		return voice > 0 && now - voice < 10_000 ? Math.min(voice, now) : now;
	}

	private applyStop(run: ParadisVoiceAgentRun, nextGen: number): void {
		run.clearSpeech();
		// 止めた返事の続き（窓が止まったと知る前に送ってくる分）は読まない
		run.closedReply = run.reply;
		run.firstAudioFrom = undefined;
		// 読んでいた通知は、話し始めて止めたので読んだことにする（鳴っていなければ元の読み上げに戻す）
		const announcing = run.announcing;
		if (announcing) {
			run.announcing = undefined;
			announcing.resolve(announcing.played);
		}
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
		this.fire({ type: 'usage', listenSeconds: run.listenSeconds, speechChars: run.speechChars });
	}

	private end(run: ParadisVoiceAgentRun): void {
		if (this.run.value !== run) {
			return;
		}
		// 読めなかった通知は、窓が元の読み上げに戻す
		if (run.announcing) {
			run.announcing.resolve(run.announcing.played);
			run.announcing = undefined;
		}
		for (const item of run.announcements.splice(0)) {
			item.resolve(false);
		}
		this.reportUsage(run, true);
		if (run.speakingReported) {
			this.fire({ type: 'speaking', speaking: false });
		}
		this.run.clear();
		this.fire({ type: 'state', state: 'stopped' });
	}

	private interval(callback: () => void, ms: number) {
		const handle = setInterval(callback, ms);
		return toDisposable(() => clearInterval(handle));
	}

	private timeout(callback: () => void, ms: number) {
		const handle = setTimeout(callback, ms);
		return toDisposable(() => clearTimeout(handle));
	}

	private fire(event: IParadisVoiceAgentSessionEvent): void {
		this._onDidChange.fire(event);
	}
}
