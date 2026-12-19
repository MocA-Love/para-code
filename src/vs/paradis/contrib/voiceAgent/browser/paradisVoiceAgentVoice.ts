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
import { language } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IParadisNotificationsSettingsService } from '../../notifications/browser/paradisNotificationsSettings.js';
import {
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	paradisVoiceAgentOverBudget,
	paradisVoiceAgentPlaybackRate,
	paradisVoiceAgentVoiceCostUsd,
} from '../common/paradisVoiceAgent.js';
import { IParadisVoiceAgentSession, IParadisVoiceAgentSessionEvent } from '../common/paradisVoiceAgentSession.js';
import { ParadisVoiceAgentDropReason } from '../common/paradisVoiceAgentTurnTaking.js';
import { ParadisVoiceAgentConversation } from './paradisVoiceAgentConversation.js';
import { IParadisVoiceAgentKeysService } from './paradisVoiceAgentKeys.js';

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
}

export type ParadisVoiceAgentVoiceState = 'off' | 'starting' | 'listening' | 'speaking';

function dropNote(reason: ParadisVoiceAgentDropReason, text: string): string {
	switch (reason) {
		case 'empty': return localize('paradis.voiceAgent.voice.droppedEmpty', "聞き取れた文字が無かったので、返事は作りませんでした。");
		case 'echo': return localize('paradis.voiceAgent.voice.droppedEcho', "「{0}」は直前の読み上げと同じ文字なので、自分の声の回り込みと判断して渡しませんでした。", text);
		case 'backchannel': return localize('paradis.voiceAgent.voice.droppedBackchannel', "「{0}」は読み上げ中の相づちだけなので、返事は作りませんでした。", text);
	}
}

/** 聞き取りの言語（Scribe の language_code）。Para Code の表示の言語の先頭 2 文字。 */
function listeningLanguage(): string {
	return (language || 'ja').slice(0, 2).toLowerCase();
}

export class ParadisVoiceAgentVoiceController extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly sessionEvents = this._register(new MutableDisposable<DisposableStore>());
	private _state: ParadisVoiceAgentVoiceState = 'off';
	private _interim: string | undefined;
	private turnSequence = 0;
	/** 今回の声の会話で、すでに費用に足した分。 */
	private chargedUsd = 0;

	constructor(
		private readonly conversation: ParadisVoiceAgentConversation,
		@IParadisVoiceAgentVoiceService private readonly voice: IParadisVoiceAgentVoiceService,
		@IParadisVoiceAgentKeysService private readonly keys: IParadisVoiceAgentKeysService,
		@IParadisNotificationsSettingsService private readonly notificationsSettings: IParadisNotificationsSettingsService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING) && this._state !== 'off') {
				void this.voice.session().setRate(this.rate());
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
		if (conversation.listening === 'live') {
			conversation.setProblem({ kind: 'liveNotYet' });
			return;
		}
		const budget = conversation.monthlyBudget;
		if (paradisVoiceAgentOverBudget(conversation.monthlyUsage, budget)) {
			conversation.setProblem({ kind: 'overBudget', budget });
			return;
		}
		const voiceId = this.notificationsSettings.getAivisSettings().elevenLabsVoiceId.trim();
		if (!voiceId) {
			conversation.setProblem({ kind: 'noVoice' });
			return;
		}
		const session = this.voice.session();
		const store = new DisposableStore();
		this.sessionEvents.value = store;
		store.add(session.onDidChange(event => this.onSessionEvent(event)));
		this.chargedUsd = 0;
		this.setState('starting');
		conversation.setProblem(undefined);
		const started = await this.keys.useKey('elevenlabs', async key => {
			await session.start({ elevenLabsKey: key, voiceId, rate: this.rate(), language: listeningLanguage(), pushToTalk: false });
			return true;
		});
		if (!started) {
			this.sessionEvents.clear();
			this.setState('off');
			conversation.setProblem({ kind: 'noVoiceKey' });
		}
	}

	async stop(): Promise<void> {
		if (this._state === 'off') {
			return;
		}
		this.turnSequence++;
		await this.voice.session().stop();
		this.sessionEvents.clear();
		this._interim = undefined;
		this.setState('off');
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
					this._interim = undefined;
					this.setState('off');
				} else if (event.state === 'listening' && this._state === 'starting') {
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
			case 'dropped':
				conversation.addNote(dropNote(event.reason, event.text));
				return;
			case 'turn':
				this._interim = undefined;
				void this.answer(event.text);
				return;
			case 'stopped':
				if (event.abortReply) {
					this.turnSequence++;
					conversation.cancel();
				}
				return;
			case 'speaking':
				if (this._state !== 'off' && this._state !== 'starting') {
					this.setState(event.speaking ? 'speaking' : 'listening');
				}
				return;
			case 'usage': {
				const total = paradisVoiceAgentVoiceCostUsd(event.listenSeconds, event.speechChars);
				const delta = total - this.chargedUsd;
				if (delta > 0) {
					this.chargedUsd = total;
					conversation.addUsageCost(delta);
				}
				const budget = conversation.monthlyBudget;
				if (paradisVoiceAgentOverBudget(conversation.monthlyUsage, budget)) {
					conversation.setProblem({ kind: 'overBudget', budget });
					void this.stop();
				}
				return;
			}
			case 'failed':
				if (event.where === 'mic') {
					conversation.setProblem({ kind: 'voice', code: event.code });
				} else {
					if (event.code === 'invalidKey') {
						this.keys.markInvalid('elevenlabs');
					}
					conversation.setProblem({ kind: 'voiceService', where: event.where, failure: event.code });
				}
				return;
		}
	}

	/** 確定した発話に返事を作り、読み上げる。作れなかったら理由は帯に出ている（conversation.problem）。 */
	private async answer(text: string): Promise<void> {
		const sequence = ++this.turnSequence;
		const session = this.voice.session();
		const before = this.conversation.entries.length;
		await this.conversation.send(text);
		if (sequence !== this.turnSequence) {
			// 次の発話が来て、この返事は捨てられた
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

	private setState(state: ParadisVoiceAgentVoiceState): void {
		if (this._state !== state) {
			this._state = state;
			this._onDidChange.fire();
		}
	}
}
