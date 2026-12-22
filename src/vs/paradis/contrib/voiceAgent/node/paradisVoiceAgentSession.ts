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
import { IParadisWakeSegment, paradisLoadSherpa, PARADIS_VOICE_AGENT_SPEAKER_MODEL, ParadisVoiceAgentWakeListener } from './paradisVoiceAgentWakeListener.js';
import {
	IParadisVoiceAgentVoiceprint,
	paradisVoiceAgentMatchWake,
	paradisVoiceAgentWakeRest,
	paradisVoiceAgentSameSpeaker,
	paradisVoiceAgentVoiceprint,
} from '../common/paradisVoiceAgentWake.js';
import type { ParadisVoiceAgentSpeakerVerdict } from '../common/paradisVoiceAgentConfirm.js';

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
	/** 読む順番を待っている通知の読み上げ（返事と読み上げが済むまで待つ）。 */
	readonly announcements: { readonly text: string; readonly resolve: (spoken: boolean) => void }[] = [];
	/** 今読んでいる通知（played は音を 1 つでも鳴らしたか）。 */
	announcing: { readonly text: string; readonly resolve: (spoken: boolean) => void; played: boolean } | undefined;
	readonly announceTimer = this._register(new MutableDisposable());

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
			this.connectScribe(run);
		}
		await run.io.start(options.rate);
		if (this.run.value === run && options.pushToTalk) {
			run.io.setMuted(true);
		}
	}

	/** 聞き取りをつなぐ（起きたとき・ウェイクワードを使わないときは始めに）。 */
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
		this.connectScribe(run);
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
		if (!text.trim()) {
			this.pumpAnnouncements(run);
			return;
		}
		// 通知を読んでいる途中なら、返事を先にする（まだ鳴っていなければ、通知は返事の後に読み直す）
		const announcing = run.announcing;
		if (announcing) {
			run.announcing = undefined;
			if (announcing.played) {
				announcing.resolve(true);
			} else {
				run.announcements.unshift({ text: announcing.text, resolve: announcing.resolve });
			}
		}
		this.startSpeech(run, text);
	}

	/**
	 * 通知を読み上げる。返事を作っている間・読み上げ中は、それが済むまで待ってから読む。鳴らせたら true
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
		if (run.speech || run.turns.isThinking || run.turns.speaking(now)) {
			run.announceTimer.value = this.timeout(() => this.pumpAnnouncements(run), 300);
			return;
		}
		const next = run.announcements.shift();
		if (next) {
			run.announcing = { text: next.text, resolve: next.resolve, played: false };
			this.startSpeech(run, next.text);
		}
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
					run.turns.speechEnded();
					run.clearSpeech();
					this.updateSpeaking(run);
					this.finishAnnouncement(run);
					return;
				case 'failed':
					run.turns.speechEnded();
					run.clearSpeech();
					this.fire({ type: 'failed', where: 'speech', code: event.failure, detail: event.detail });
					this.updateSpeaking(run);
					this.finishAnnouncement(run);
					return;
			}
		}));
		run.turns.speechText(text, this.now());
		speech.push(text);
		speech.end();
		this.updateSpeaking(run);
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

	async stop(): Promise<void> {
		const run = this.run.value;
		if (run === undefined) {
			return;
		}
		run.scribe?.close();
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
		run.scribe?.sendAudio(pcm);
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
