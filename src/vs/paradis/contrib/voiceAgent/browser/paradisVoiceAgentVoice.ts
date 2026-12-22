/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「声」の窓の声の会話。utility process の声の会話（IParadisVoiceAgentSession）と、文字の会話
// （ParadisVoiceAgentConversation）をつなぐ。確定した発話は必ず返事を作りに渡し、渡さなかったときは理由を記録に出す。

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IParadisNotificationsSettingsService } from '../../notifications/browser/paradisNotificationsSettings.js';
import type { IParadisElevenLabsVoice } from '../../notifications/common/paradisElevenLabs.js';
import {
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING,
	PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING,
	PARADIS_VOICE_AGENT_VOICE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_SETTING,
	paradisVoiceAgentOverBudget,
	paradisVoiceAgentPlaybackRate,
	paradisVoiceAgentVoiceCostUsd,
	paradisVoiceAgentVoiceId,
} from '../common/paradisVoiceAgent.js';
import { IParadisVoiceAgentSession, IParadisVoiceAgentSessionEvent, IParadisVoiceAgentSessionStart } from '../common/paradisVoiceAgentSession.js';
import { PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT, PARADIS_VOICE_AGENT_WAKE_PHRASES, ParadisVoiceAgentWakePhrase } from '../common/paradisVoiceAgentWake.js';
import { IParadisVoiceAgentWakeService } from './paradisVoiceAgentWake.js';
import { ParadisVoiceAgentDropReason } from '../common/paradisVoiceAgentTurnTaking.js';
import { IParadisVoiceAgentSpeakerCheck, paradisVoiceAgentConfirmAnswer } from '../common/paradisVoiceAgentConfirm.js';
import { ParadisVoiceAgentConversation } from './paradisVoiceAgentConversation.js';
import { IParadisVoiceAgentKeysService } from './paradisVoiceAgentKeys.js';
import { IParadisSpeechAnnouncement, IParadisSpeechRouteService } from '../../notifications/browser/paradisSpeechRoute.js';
import { paradisVoiceAgentLiveCostUsd } from '../common/paradisVoiceAgentGeminiLive.js';

export const IParadisVoiceAgentVoiceService = createDecorator<IParadisVoiceAgentVoiceService>('paradisVoiceAgentVoiceService');

/** utility process の声の会話への入口（デスクトップの Mac だけで登録する）。 */
export interface IParadisVoiceAgentVoiceService {
	readonly _serviceBrand: undefined;
	/** この環境で声を使えるか（macOS のデスクトップだけ）。 */
	readonly supported: boolean;
	/** 声の会話。初めて呼んだときに utility process を起動する。 */
	session(): IParadisVoiceAgentSession;
	/** utility process が落ちた（声の会話は止まっている。次に使うと起動し直す）。 */
	readonly onDidCrash: Event<void>;
	/** ElevenLabs の声の一覧（通知の音声報告と同じ一覧）。キーが無い・読めなければ undefined。 */
	listVoices(): Promise<readonly IParadisElevenLabsVoice[] | undefined>;
}

/** standby はウェイクワードの待ち受け（聞き取りの接続は切っていて、音は外へ送らない）。 */
export type ParadisVoiceAgentVoiceState = 'off' | 'starting' | 'standby' | 'listening' | 'speaking';

function dropNote(reason: ParadisVoiceAgentDropReason, text: string): string {
	switch (reason) {
		case 'empty': return localize('paradis.voiceAgent.voice.droppedEmpty', "聞き取れた文字が無かったので、返事は作りませんでした。");
		case 'echo': return localize('paradis.voiceAgent.voice.droppedEcho', "「{0}」は直前の読み上げと同じ文字なので、自分の声の回り込みと判断して渡しませんでした。", text);
		case 'backchannel': return localize('paradis.voiceAgent.voice.droppedBackchannel', "「{0}」は読み上げ中の相づちだけなので、返事は作りませんでした。", text);
	}
}

/** 音声入力と同じ言語の設定（upstream の accessibility.voice.speechLanguage。`ja-JP` などか `auto`）。 */
const SPEECH_LANGUAGE_SETTING = 'accessibility.voice.speechLanguage';

/**
 * 聞き取りの言語（Scribe の language_code）。音声入力の言語の設定に言語が書いてあればその言語、`auto` や空なら日本語。
 * upstream の `auto` は表示の言語に従うが、Para Code の画面の文言は表示の言語の設定と関係なく日本語なので、表示の言語では決めない。
 * スピーカー対策の判定（相づち・回り込み）も日本語に合わせてある。
 */
export function paradisVoiceAgentListeningLanguage(value: unknown): string {
	const match = typeof value === 'string' ? /^(?<language>[A-Za-z]{2,3})(?:-[A-Za-z0-9]{1,8})*$/.exec(value.trim()) : null;
	const language = match?.groups?.language?.toLowerCase();
	return language ?? 'ja';
}

export class ParadisVoiceAgentVoiceController extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly sessionEvents = this._register(new MutableDisposable<DisposableStore>());
	/** 通知の読み上げの受け口（聞いている・話している間だけつなぐ。待ち受け・準備中・止めている間は外す）。 */
	private readonly speechSink = this._register(new MutableDisposable());
	private _state: ParadisVoiceAgentVoiceState = 'off';
	private _interim: string | undefined;
	private turnSequence = 0;
	/** 今作っている返事の番号（声の会話の turn の番号）。返事の途中に読む確かめも、この返事の読み上げに足す。 */
	private activeReply: number | undefined;
	private _usesWake = false;
	private holdingAwake = false;
	/** 声の登録で集めた声の長さ（秒）。登録していなければ undefined。 */
	private _enrollSeconds: number | undefined;
	/** 話者の確かめ（11b でつなぐ。無ければ確かめない）。 */
	private speakerCheck: IParadisVoiceAgentSpeakerCheck | undefined = { verifyLastUtterance: () => this.voice.session().verifyLastUtterance() };
	/** 今の声の会話が「押している間だけ聞く」か（始めたときの設定）。 */
	private _pushToTalk = false;
	private _talking = false;
	/** 今回の声の会話で、すでに費用に足した分と、まだ足していない分。足すのは発話の区切りと終わりだけ（毎秒書くと記録が描き直され続ける）。 */
	private chargedUsd = 0;
	private unchargedUsd = 0;
	/** 今回の声の会話の聞き取りと読み上げ（Scribe・ElevenLabs）の費用。 */
	private voiceUsd = 0;
	/** 今回の声の会話の Gemini Live の費用（usageMetadata を足し上げたもの）。 */
	private liveUsd = 0;
	/** 今回の声の会話が Gemini Live か（始めたときの設定）。 */
	private live = false;

	constructor(
		private readonly conversation: ParadisVoiceAgentConversation,
		@IParadisVoiceAgentVoiceService private readonly voice: IParadisVoiceAgentVoiceService,
		@IParadisVoiceAgentKeysService private readonly keys: IParadisVoiceAgentKeysService,
		@IParadisNotificationsSettingsService private readonly notificationsSettings: IParadisNotificationsSettingsService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IParadisVoiceAgentWakeService private readonly wakeService: IParadisVoiceAgentWakeService,
		@IParadisSpeechRouteService private readonly speechRoute: IParadisSpeechRouteService,
	) {
		super();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING) && this._state !== 'off') {
				void this.voice.session().setRate(this.rate());
			}
		}));
		// 操作の確かめは、声の会話の間なら読み上げる（答えは次の発話で受ける）。答えを待つ間は待ち受けに戻さない
		this._register(this.conversation.onDidRequestApproval(question => {
			if (this._state !== 'off' && this._state !== 'starting') {
				// 返事を流しながら読んでいる途中なら、同じ読み上げに足す（先に読んでいるひと言を切らない）
				if (this.activeReply !== undefined) {
					void this.voice.session().speakPart(this.activeReply, question);
				} else {
					void this.voice.session().speak(question);
				}
				this.holdingAwake = true;
				void this.voice.session().holdAwake(true);
			}
		}));
		this._register(this.conversation.onDidChange(() => {
			if (this.holdingAwake && !this.conversation.approval) {
				this.holdingAwake = false;
				if (this._state !== 'off') {
					void this.voice.session().holdAwake(false);
				}
			}
		}));
		this._register(this.voice.onDidCrash(() => {
			if (this._state !== 'off') {
				this.sessionEvents.clear();
				this._interim = undefined;
				this.setState('off');
				this.conversation.setProblem({ kind: 'voice', code: 'exited' });
			}
		}));
		this._register({ dispose: () => void this.stop() });
	}

	get supported(): boolean {
		return this.voice.supported;
	}

	get state(): ParadisVoiceAgentVoiceState {
		return this._state;
	}

	/** 声の登録で集めた声の長さ（秒）。登録の途中でなければ undefined。 */
	get enrollSeconds(): number | undefined {
		return this._enrollSeconds;
	}

	/** 話者の確かめの口を入れ替える（テスト用。既定は声の会話の直前の発話を、登録した声と比べる）。 */
	setSpeakerCheck(check: IParadisVoiceAgentSpeakerCheck | undefined): void {
		this.speakerCheck = check;
	}

	/** 今の声の会話が「押している間だけ聞く」か。 */
	get pushToTalk(): boolean {
		return this._pushToTalk;
	}

	/** 押して話すで、今押しているか。 */
	get talking(): boolean {
		return this._talking;
	}

	/** 押して話す: 押した・離した。「押している間だけ聞く」で声の会話が動いているときだけ効く。 */
	async setTalking(talking: boolean): Promise<void> {
		if (!this._pushToTalk || this._state === 'off' || this._state === 'starting' || this._talking === talking) {
			return;
		}
		this._talking = talking;
		this._onDidChange.fire();
		await this.voice.session().setTalking(talking);
	}

	/** 聞き取りの途中の文字（確定するか消えるまで）。 */
	get interim(): string | undefined {
		return this._interim;
	}

	async toggle(): Promise<void> {
		if (this._state === 'off') {
			await this.start();
		} else {
			await this.stop();
		}
	}

	/** 読み上げを止める（利用者がボタンを押した）。 */
	async stopSpeaking(): Promise<void> {
		if (this._state === 'speaking') {
			await this.voice.session().stopSpeaking();
		}
	}

	async start(): Promise<void> {
		if (this._state !== 'off' || !this.voice.supported) {
			return;
		}
		const conversation = this.conversation;
		const budget = conversation.monthlyBudget;
		if (paradisVoiceAgentOverBudget(conversation.monthlyUsage, budget)) {
			conversation.setProblem({ kind: 'overBudget', budget });
			return;
		}
		if (conversation.listening === 'live') {
			await this.startLive();
			return;
		}
		const voiceId = paradisVoiceAgentVoiceId(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_VOICE_SETTING), this.notificationsSettings.getAivisSettings().elevenLabsVoiceId);
		if (!voiceId) {
			conversation.setProblem({ kind: 'noVoice' });
			return;
		}
		const session = this.voice.session();
		const store = new DisposableStore();
		this.sessionEvents.value = store;
		store.add(session.onDidChange(event => this.onSessionEvent(event)));
		this.resetRun(false);
		this.setState('starting');
		conversation.setProblem(undefined);
		const wake = await this.wakeOptions();
		this._usesWake = wake !== undefined;
		const started = await this.keys.useKey('elevenlabs', async key => {
			await session.start({ elevenLabsKey: key, voiceId, rate: this.rate(), language: paradisVoiceAgentListeningLanguage(this.configurationService.getValue<unknown>(SPEECH_LANGUAGE_SETTING)), pushToTalk: this._pushToTalk, ...(wake ? { wake } : {}) });
			return true;
		});
		if (!started) {
			this.sessionEvents.clear();
			this.setState('off');
			conversation.setProblem({ kind: 'noVoiceKey' });
		}
	}

	/** Gemini Live の作りで始める（声は Gemini が出すので、ElevenLabs の鍵と声は使わない）。 */
	private async startLive(): Promise<void> {
		const conversation = this.conversation;
		const session = this.voice.session();
		const store = new DisposableStore();
		this.sessionEvents.value = store;
		store.add(session.onDidChange(event => this.onSessionEvent(event)));
		this.resetRun(true);
		this.setState('starting');
		conversation.setProblem(undefined);
		const wake = await this.wakeOptions();
		this._usesWake = wake !== undefined;
		const setup = await conversation.liveSetup();
		const started = await this.keys.useKey('gemini', async key => {
			await session.start({
				elevenLabsKey: '', voiceId: '', rate: this.rate(),
				language: paradisVoiceAgentListeningLanguage(this.configurationService.getValue<unknown>(SPEECH_LANGUAGE_SETTING)),
				pushToTalk: this._pushToTalk,
				live: { geminiKey: key, model: setup.model, system: setup.system, functions: setup.functions },
				...(wake ? { wake } : {}),
			});
			return true;
		});
		if (!started) {
			this.sessionEvents.clear();
			this.setState('off');
			conversation.setProblem({ kind: 'noKey', provider: 'gemini' });
			return;
		}
		// 声の会話の間は、文字の欄の発言も Gemini へ渡す
		if (this._state !== 'off') {
			conversation.setLiveSink(text => void this.voice.session().liveSendText(text));
		}
	}

	/** まだ足していない費用を出し直し、今月の上限を超えたら止める。 */
	private updateUncharged(): void {
		const conversation = this.conversation;
		this.unchargedUsd = Math.max(0, this.voiceUsd + this.liveUsd - this.chargedUsd);
		const budget = conversation.monthlyBudget;
		const usage = conversation.monthlyUsage;
		if (paradisVoiceAgentOverBudget({ ...usage, usd: usage.usd + this.unchargedUsd }, budget)) {
			conversation.setProblem({ kind: 'overBudget', budget });
			void this.stop();
		}
	}

	/** 声の会話 1 回分の数え直し。 */
	private resetRun(live: boolean): void {
		this.chargedUsd = 0;
		this.unchargedUsd = 0;
		this.voiceUsd = 0;
		this.liveUsd = 0;
		this.live = live;
		this._pushToTalk = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING) === true;
		this._talking = false;
	}

	async stop(): Promise<void> {
		if (this._state === 'off') {
			return;
		}
		this.turnSequence++;
		await this.voice.session().stop();
		this.sessionEvents.clear();
		this.chargeUsage();
		this._interim = undefined;
		this.setState('off');
	}

	/** まだ足していない声の費用を、この会話と今月の使用量に足す。 */
	private chargeUsage(): void {
		if (this.unchargedUsd > 0) {
			const usd = this.unchargedUsd;
			this.chargedUsd += usd;
			this.unchargedUsd = 0;
			this.conversation.addUsageCost(usd);
		}
	}

	/** ウェイクワードを使うなら、その設定（モデルが無ければ使わずに始め、帯で知らせる）。 */
	private async wakeOptions(): Promise<IParadisVoiceAgentSessionStart['wake']> {
		if (this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_WAKE_SETTING) !== true) {
			return undefined;
		}
		if (this._pushToTalk) {
			// 押している間だけ聞く設定では、マイクを押していない間は音を受けないので、ウェイクワードは使わない
			this.conversation.addNote(localize('paradis.voiceAgent.voice.wakeWithPushToTalk', "「押している間だけ聞く」がオンなので、ウェイクワードは使わずに始めました。"));
			return undefined;
		}
		const models = await this.wakeService.refresh();
		if (models.kind !== 'ready') {
			this.conversation.setProblem({ kind: 'wakeModels' });
			return undefined;
		}
		const phrase = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING);
		const voiceprint = await this.wakeService.readVoiceprint();
		return {
			phrase: PARADIS_VOICE_AGENT_WAKE_PHRASES.includes(phrase as ParadisVoiceAgentWakePhrase) ? phrase as ParadisVoiceAgentWakePhrase : PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT,
			modelDir: models.modelDir,
			...(voiceprint ? { voiceprint } : {}),
		};
	}

	/** 待ち受けの間に文字で話しかけたら起こす。 */
	async wakeIfStandby(): Promise<void> {
		if (this._state === 'standby') {
			await this.voice.session().wake();
		}
	}

	/** 声の登録を始める（ウェイクワードを使う声の会話の間だけ）。 */
	async startEnroll(): Promise<void> {
		if (this._state === 'off' || this._state === 'starting') {
			return;
		}
		this._enrollSeconds = 0;
		this._onDidChange.fire();
		await this.voice.session().startEnroll();
	}

	/** 声の登録を終える。足りなければ記録に出して、登録の途中のまま続ける。 */
	async finishEnroll(): Promise<void> {
		const result = await this.voice.session().finishEnroll();
		if (result === 'tooShort') {
			this.conversation.addNote(localize('paradis.voiceAgent.voice.enrollTooShort', "声が足りませんでした。6 秒以上話してから、もう一度「登録する」を押してください。"));
			await this.voice.session().startEnroll();
			return;
		}
		this._enrollSeconds = undefined;
		this._onDidChange.fire();
		if (result !== 'notStarted') {
			await this.wakeService.saveVoiceprint(result);
			this.conversation.addNote(localize('paradis.voiceAgent.voice.enrolled', "声を登録しました。この声のときだけウェイクワードで起き、確かめの「はい」も声で確かめます。"));
		}
	}

	async cancelEnroll(): Promise<void> {
		this._enrollSeconds = undefined;
		this._onDidChange.fire();
		await this.voice.session().cancelEnroll(false);
	}

	/** 登録した声を消す。 */
	async forgetVoice(): Promise<void> {
		await this.wakeService.forgetVoiceprint();
		if (this._state !== 'off') {
			await this.voice.session().cancelEnroll(true);
		}
	}

	/** この声の会話がウェイクワードを使っているか。 */
	get usesWakeWord(): boolean {
		return this._usesWake;
	}

	private rate(): number {
		return paradisVoiceAgentPlaybackRate(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING));
	}

	private onSessionEvent(event: IParadisVoiceAgentSessionEvent): void {
		const conversation = this.conversation;
		switch (event.type) {
			case 'state':
				if (event.state === 'stopped') {
					this.sessionEvents.clear();
					this.chargeUsage();
					this._interim = undefined;
					this.setState('off');
				} else if (event.state === 'standby') {
					this.setState('standby');
				} else if (event.state === 'listening' && (this._state === 'starting' || this._state === 'standby')) {
					this.setState('listening');
				}
				return;
			case 'interim':
				this._interim = event.text;
				this._onDidChange.fire();
				return;
			case 'interimCleared':
				this._interim = undefined;
				this._onDidChange.fire();
				return;
			case 'echo':
				return;
			case 'wake':
				if (!event.woke) {
					conversation.addNote(localize('paradis.voiceAgent.voice.wakeOtherSpeaker', "ウェイクワードが聞こえましたが、登録した声と違ったので起きませんでした。"));
				}
				return;
			case 'enroll':
				this._enrollSeconds = event.seconds;
				this._onDidChange.fire();
				return;
			case 'dropped':
				// Gemini Live では、渡さなかった発話も Gemini は聞いている（記録に残すと紛らわしいので出さない。確かめの答えには使わない）
				if (!this.live) {
					conversation.addNote(dropNote(event.reason, event.text));
				}
				return;
			case 'turn':
				this._interim = undefined;
				this.chargeUsage();
				if (conversation.approval) {
					void this.answerApproval(event.text);
					return;
				}
				void this.answer(event.text, event.reply);
				return;
			case 'firstAudio':
				conversation.setFirstAudio(event.afterSpeechEndMs);
				return;
			case 'stopped':
				// Gemini Live では作りかけの返事は Gemini の側で止まる（窓に作りかけの返事は無い）
				if (event.abortReply && !this.live) {
					// 読み上げを止めたので、作りかけの返事も捨てた。確定した発話を黙って捨てないよう、記録に残す
					this.turnSequence++;
					conversation.cancel();
					conversation.addNote(localize('paradis.voiceAgent.voice.replyAborted', "話し始めたので、作りかけの返事を捨てました。"));
					void this.voice.session().endReply();
				}
				return;
			case 'speaking':
				if (this._state !== 'off' && this._state !== 'starting') {
					this.setState(event.speaking ? 'speaking' : 'listening');
				}
				return;
			case 'usage':
				this.voiceUsd = paradisVoiceAgentVoiceCostUsd(event.listenSeconds, event.speechChars);
				this.updateUncharged();
				return;
			case 'liveUsage':
				this.liveUsd += paradisVoiceAgentLiveCostUsd(event.usage);
				this.updateUncharged();
				return;
			case 'liveHeard':
				this._interim = undefined;
				this.chargeUsage();
				conversation.addLiveUser(event.text);
				if (conversation.approval) {
					void this.answerApproval(event.text);
				}
				return;
			case 'liveReply':
				conversation.addLiveReply(event.text, event.interrupted);
				return;
			case 'liveToolCall': {
				const session = this.voice.session();
				void conversation.liveTools(event.calls, responses => void session.liveToolResponse(responses), text => void session.liveSendText(text));
				return;
			}
			case 'liveToolCancel':
				conversation.liveCancel(event.ids);
				return;
			case 'failed':
				if (event.where === 'mic') {
					conversation.setProblem({ kind: 'voice', code: event.code });
				} else if (event.where === 'wake') {
					conversation.setProblem(event.code === 'engineMissing' ? { kind: 'wakeEngine' } : { kind: 'wakeModels' });
				} else {
					if (event.code === 'invalidKey') {
						this.keys.markInvalid(event.where === 'live' ? 'gemini' : 'elevenlabs');
					}
					conversation.setProblem({ kind: 'voiceService', where: event.where, failure: event.code });
					if (event.where === 'live' && event.detail) {
						// 閉じたときの理由（setup を断られた等）を記録に残す
						conversation.addNote(localize('paradis.voiceAgent.voice.liveClosed', "Gemini Live の接続が閉じました（{0}）。", event.detail));
					}
				}
				return;
		}
	}

	/**
	 * 操作の確かめを待っている間の発話。「はい」なら許し、「いいえ」ならやめる。どちらとも取れなければ確かめを
	 * 取り下げて、その発話を新しい話として扱う。前の返事は確かめの答えを受けて続き、読み上げは前の返事の側で行う。
	 */
	private async answerApproval(text: string): Promise<void> {
		const conversation = this.conversation;
		// 声を確かめている間に、別の確かめへ替わることがある（Gemini Live が続けて道具を呼んだ等）。この答えは今の確かめにだけ使う
		const index = conversation.approval?.index;
		const answer = paradisVoiceAgentConfirmAnswer(text);
		if (answer === 'yes' && conversation.approval?.requiresButton) {
			conversation.addNote(localize('paradis.voiceAgent.voice.approvalNeedsButton', "送る文は声では許可しません。窓のカードで全文を確かめて「許可」を押してください。"));
			return;
		}
		if (answer === 'yes' && conversation.approval?.requiresHold && !this._pushToTalk) {
			// 人の段は、押して話すで（キーを押しながら）言った「はい」か、窓の「許可」だけで行う。押し続けて聞く設定では受けない
			conversation.addNote(localize('paradis.voiceAgent.voice.approvalNeedsHold', "この許可は声だけでは決めません。窓の「許可」を押してください（設定で「押している間だけ聞く」をオンにすると、押しながら「はい」とも言えます）。"));
			return;
		}
		if (answer === 'yes') {
			// 声を登録しているときは、「はい」も登録した声か確かめる（別の人の声なら通さない）
			const verdict = this.speakerCheck ? await this.speakerCheck.verifyLastUtterance() : 'unavailable';
			if (verdict === 'mismatch') {
				conversation.addNote(localize('paradis.voiceAgent.voice.approvalOtherSpeaker', "登録した声と違ったので、許可しませんでした。窓の「許可」を押すか、もう一度答えてください。"));
				return;
			}
			// 声を登録しているのに確かめられなかった（ウェイクワードを使っていない・短すぎた）ときも、声では許可しない
			if (verdict === 'unavailable' && this.wakeService.enrolled) {
				conversation.addNote(localize('paradis.voiceAgent.voice.approvalUnverified', "登録した声か確かめられなかったので、許可しませんでした。窓の「許可」を押すか、少し長めに「はい、お願いします」と答えてください。"));
				return;
			}
			if (conversation.approval?.index !== index) {
				conversation.addNote(localize('paradis.voiceAgent.voice.approvalChanged', "「{0}」と聞こえましたが、確かめている間に聞いている内容が替わったので、この答えは使いませんでした。", text));
				return;
			}
			conversation.addNote(localize('paradis.voiceAgent.voice.approvedByVoice', "「{0}」と答えたので、許可しました。", text));
			conversation.approve(index);
			return;
		}
		conversation.decline(index);
		if (answer === 'no') {
			conversation.addNote(localize('paradis.voiceAgent.voice.declinedByVoice', "「{0}」と答えたので、やめました。", text));
			return;
		}
		conversation.addNote(localize('paradis.voiceAgent.voice.declinedUnclear', "答えがはっきりしなかったので、操作はやめて、新しい話として聞きました。"));
		if (!this.live) {
			// Gemini Live では、その発話は Gemini がもう聞いて返事を作っている
			void this.answer(text);
		}
	}

	/** 確定した発話に返事を作り、読み上げる。作れなかったら理由は帯に出ている（conversation.problem）。 */
	private async answer(text: string, reply?: number): Promise<void> {
		const sequence = ++this.turnSequence;
		const session = this.voice.session();
		const before = this.conversation.entries.length;
		this.activeReply = reply;
		// 流しながら受けられる会社なら、返事を文ごとに読み上げへ渡す
		const { streamed } = await this.conversation.send(text, reply === undefined ? undefined : { say: part => void session.speakPart(reply, part) });
		if (this.activeReply === reply) {
			this.activeReply = undefined;
		}
		if (sequence !== this.turnSequence) {
			// 次の発話が来て、この返事は捨てられた
			return;
		}
		if (streamed && reply !== undefined) {
			await session.speakEnd(reply);
			return;
		}
		const entries = this.conversation.entries;
		const last = entries.length > before ? entries[entries.length - 1] : undefined;
		if (last?.role === 'assistant') {
			await session.speak(last.text);
		} else {
			await session.endReply();
		}
	}

	/** 声の会話の間に届いた通知を、この会話で読む。読めなかったら false（通知は元の読み上げで鳴る）。 */
	private async announce(announcement: IParadisSpeechAnnouncement): Promise<boolean> {
		const conversation = this.conversation;
		if (this._state !== 'listening' && this._state !== 'speaking') {
			return false;
		}
		if (paradisVoiceAgentOverBudget({ ...conversation.monthlyUsage, usd: conversation.monthlyUsage.usd + this.unchargedUsd }, conversation.monthlyBudget)) {
			return false;
		}
		let text = announcement.text;
		if (this.live) {
			// Gemini Live では文が Google へ渡る。画面の文字を外部へ送らない設定なら、Para Code が作った文だけにする
			text = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true ? announcement.text : announcement.plainText;
		}
		const spoken = await this.voice.session().announce(this.live ? `[Para Code] A notification for the user (not something the user said). Tell the user briefly in their language: ${text}` : text);
		if (spoken) {
			conversation.addNote(localize('paradis.voiceAgent.voice.announced', "知らせを読みました: {0}", text));
		}
		return spoken;
	}

	private setState(state: ParadisVoiceAgentVoiceState): void {
		if (state === 'listening' || state === 'speaking') {
			if (!this.speechSink.value) {
				this.speechSink.value = this.speechRoute.setSink({ announce: announcement => this.announce(announcement) });
			}
		} else {
			this.speechSink.clear();
		}
		if (state === 'off') {
			this._talking = false;
			this.conversation.setLiveSink(undefined);
		}
		if (this._state !== state) {
			this._state = state;
			this._onDidChange.fire();
		}
	}
}
