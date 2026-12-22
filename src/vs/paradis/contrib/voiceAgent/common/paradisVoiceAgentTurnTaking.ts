/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話の「誰が話す番か」の判断（聞き取りの途中と確定、マイクの音量、読み上げの時刻表から決める）。
// 試作（音声会話の試作の server.mjs の onScribe・onAudio・bargeIn・isEcho）で直した順をそのまま使う。
//
// 守ること:
// - 考え中（返事を作っている間で、まだ音が出ていない）は止めない。止めるのは読み上げ中だけ。
// - 確定した発話は、必ず返事を作りに渡すか、渡さなかった理由（dropped）を返す。黙って捨てない。
//
// 時刻は呼ぶ側が渡す（テストで決められるように）。音も通信も扱わない。

import { paradisClassifyHeard, ParadisEchoCoupling, paradisIsBackchannel, paradisNormalizeJa, ParadisPlaybackLog } from './paradisVoiceAgentEchoGuard.js';

/** 割り込みを手元で判定する音量（PCM16 の RMS）。 */
const VAD_RMS = 900;
/** 回り込みの強さを測れるまでの仮の値（鳴らしている音の RMS のこの倍より大きい声だけを割り込みとみなす）。 */
const ECHO_RATIO = 1.2;
/** 測った回り込みの何倍を超えたら利用者の声とみなすか。 */
const ECHO_MARGIN = 1.8;
/** 読み上げ中の割り込みに要る、続けて大きい声の長さ（「うん」のような短い相づちでは止めない）。 */
const ECHO_VOICED_MS = 500;
/** 読み上げ中でないときに「声が続いた」とみなす長さ。 */
const VOICED_MS = 200;
/** 鳴らし終わってから少しの間も読み上げ中とみなす（部屋の残響と書き起こしの遅れ）。 */
export const PARADIS_VOICE_AGENT_SPEAKING_TAIL_MS = 300;
const SPEAKING_TAIL_MS = PARADIS_VOICE_AGENT_SPEAKING_TAIL_MS;
const ECHO_WINDOW_AFTER_PLAY_MS = 3000;
/** 止めた（利用者の声と判断した）発話の確定を、回り込みとして捨てない間。 */
const BARGED_UTTERANCE_MS = 10_000;
/** 聞き取りの途中のあとこの時間確定しなければ、表示を消す。 */
export const PARADIS_VOICE_AGENT_INTERIM_TIMEOUT_MS = 4000;

/** 確定を返事に渡さなかった理由。 */
export type ParadisVoiceAgentDropReason =
	/** 聞き取れた文字が無い */
	| 'empty'
	/** 直前の読み上げと同じ文字なので、自分の声（回り込み）と判断した */
	| 'echo'
	/** 読み上げ中・直後の相づちだけ */
	| 'backchannel';

/** 読み上げを止めた理由。 */
/** server は Gemini Live が「話し始めたので返事を止めた」と知らせたとき。 */
export type ParadisVoiceAgentBargeReason = 'partial' | 'localVoice' | 'user' | 'server';

export type ParadisVoiceAgentTurnAction =
	| { readonly type: 'interim'; readonly text: string }
	| { readonly type: 'interimCleared' }
	| { readonly type: 'echo'; readonly where: 'partial' | 'committed'; readonly chars: number }
	/** 読み上げを止める。nextGen を補助プログラムへ渡す。abortReply なら作りかけの返事も捨てる */
	| { readonly type: 'stop'; readonly reason: ParadisVoiceAgentBargeReason; readonly nextGen: number; readonly abortReply: boolean }
	| { readonly type: 'dropped'; readonly reason: ParadisVoiceAgentDropReason; readonly text: string }
	/** 返事を作りに渡す。supersedes なら考え中の前の返事を捨てて、これに替える */
	| { readonly type: 'turn'; readonly text: string; readonly supersedes: boolean };

export class ParadisVoiceAgentTurnTaking {
	/** 返事の世代。割り込みで止めるたびに増え、補助プログラムはこれより古い音を鳴らさない。 */
	private generation = 0;
	private playUntil = 0;
	private speechStartedAt = 0;
	/** 読み上げの接続が文字を受け取って、まだ音を出し切っていない。 */
	private speechPending = false;
	private thinking = false;
	private lastLoudAt = 0;
	private voicedMs = 0;
	private realVoiceAt = 0;
	private userBargedAt = 0;
	private partialOpen = false;
	private utteranceStartedAt = 0;
	private readonly playLog = new ParadisPlaybackLog();
	private readonly coupling = new ParadisEchoCoupling();

	get gen(): number {
		return this.generation;
	}

	/** 読み上げ中か（音が出ている・出る見込みの間と、その少し後）。考え中は含まない。 */
	speaking(now: number): boolean {
		return this.speechPending || now < this.playUntil + SPEAKING_TAIL_MS;
	}

	/** 読み上げの接続が、まだ音を出し切っていない。 */
	get awaitingSpeech(): boolean {
		return this.speechPending;
	}

	/** 返事を作っている間か。 */
	get isThinking(): boolean {
		return this.thinking;
	}

	/** 最後に大きい声が聞こえた時刻（話し終わりの目安）。 */
	get lastVoiceAt(): number {
		return this.lastLoudAt;
	}

	/** 鳴らし終える見込みの時刻。 */
	get playingUntil(): number {
		return this.playUntil;
	}

	/** 返事を作り始めた・作り終えた（読み上げとは別）。 */
	setThinking(thinking: boolean): void {
		this.thinking = thinking;
	}

	/** 返事の文字を読み上げに回した。 */
	speechText(text: string, now: number): void {
		this.speechPending = true;
		this.playLog.addText(text, now);
	}

	/** 読み上げの接続が音を出し切った（または閉じた）。 */
	speechEnded(): void {
		this.speechPending = false;
	}

	/** 読み上げの音を補助プログラムへ積んだ。rate は再生の速さ（鳴る長さが変わる）。 */
	audioQueued(durationMs: number, rms: number, rate: number, now: number): void {
		if (now >= this.playUntil) {
			this.speechStartedAt = now;
		}
		const from = Math.max(this.playUntil, now);
		this.playUntil = from + durationMs / (rate > 0 ? rate : 1);
		this.playLog.addAudio(from, this.playUntil, rms, now);
	}

	/** 補助プログラムが、積んだ音を鳴らし終えたと知らせた。 */
	playbackIdle(now: number): void {
		this.playUntil = Math.min(this.playUntil, now);
		this.playLog.stopAt(now);
	}

	/** マイクの音（約 100 ms ごと）。読み上げ中に、回り込みでは説明できない大きい声が続いたら止める。 */
	micChunk(rms: number, durationMs: number, now: number): ParadisVoiceAgentTurnAction | undefined {
		// 音を実際に鳴らしている間だけを「読み上げ中」とする（考え中・音が届く前の相づちや雑音で止めないため）
		const playing = now < this.playUntil + SPEAKING_TAIL_MS;
		let echoFloor = 0;
		if (playing) {
			const playRms = this.playLog.rmsAround(now - 150);
			const coupling = this.coupling.estimate();
			echoFloor = coupling === undefined ? ECHO_RATIO * playRms : ECHO_MARGIN * coupling * playRms;
			this.coupling.add(rms, playRms);
		}
		if (rms <= Math.max(VAD_RMS, echoFloor)) {
			this.voicedMs = 0;
			return undefined;
		}
		this.voicedMs += durationMs;
		this.lastLoudAt = now + durationMs;
		if (this.voicedMs >= VOICED_MS) {
			this.realVoiceAt = now;
		}
		const need = playing ? ECHO_VOICED_MS : VOICED_MS;
		if (this.voicedMs >= need && playing && this.lastLoudAt > this.speechStartedAt + SPEAKING_TAIL_MS) {
			const stop = this.bargeIn('localVoice', now);
			if (stop) {
				this.userBargedAt = now;
			}
			return stop;
		}
		return undefined;
	}

	/** 聞き取りの途中。 */
	partial(text: string, now: number): ParadisVoiceAgentTurnAction[] {
		if (!text.trim()) {
			return [];
		}
		// 読み上げの文字で説明できる聞き取りは回り込みとして捨てる（重ねて話した分が十分あれば利用者の声とみなす）
		const voiced = this.lastLoudAt > this.speechStartedAt && now - this.lastLoudAt < 1500;
		if (this.isEcho(text, voiced, now)) {
			return [{ type: 'echo', where: 'partial', chars: text.length }];
		}
		if (!this.partialOpen) {
			this.partialOpen = true;
			this.utteranceStartedAt = now;
		}
		const actions: ParadisVoiceAgentTurnAction[] = [{ type: 'interim', text }];
		// 読み上げ中に話し始めたら止める。考え中（まだ音が出ていない）は止めない。確定の直後に「うん」のような
		// 短い途中が来て、確定しないまま返事を止めてしまい、返事が出なくなるため。考え中に本当に次の発話があれば、
		// その確定が前の返事を替える（turn の supersedes）。相づちは読み上げを止めない
		const substantive = paradisNormalizeJa(text).length >= 3 && !paradisIsBackchannel(text);
		if (substantive && this.speaking(now)) {
			const stop = this.bargeIn('partial', now);
			if (stop) {
				actions.push(stop);
				this.userBargedAt = now;
			}
		}
		return actions;
	}

	/** 途中のまま PARADIS_VOICE_AGENT_INTERIM_TIMEOUT_MS 確定しなかった（相づちか雑音）。 */
	interimTimedOut(): ParadisVoiceAgentTurnAction | undefined {
		if (!this.partialOpen) {
			return undefined;
		}
		this.partialOpen = false;
		return { type: 'interimCleared' };
	}

	/** 確定した発話。必ず turn か dropped を返す。 */
	committed(text: string, now: number): ParadisVoiceAgentTurnAction[] {
		const wasOpen = this.partialOpen;
		this.partialOpen = false;
		const actions: ParadisVoiceAgentTurnAction[] = wasOpen ? [{ type: 'interimCleared' }] : [];
		const trimmed = text.trim();
		if (!trimmed) {
			actions.push({ type: 'dropped', reason: 'empty', text: '' });
			return actions;
		}
		// 読み上げを止めた（利用者の声と判断した）発話の確定は、回り込みとして捨てない。
		// 利用者の声がこの発話の間に聞こえていたら、文字が似ていても捨てない（回り込みに重ねて話した場合）
		const barged = this.userBargedAt !== 0 && now - this.userBargedAt < BARGED_UTTERANCE_MS;
		this.userBargedAt = 0;
		if (!barged && this.isEcho(trimmed, this.realVoiceAt > this.utteranceStartedAt - 1000, now)) {
			actions.push({ type: 'echo', where: 'committed', chars: trimmed.length });
			actions.push({ type: 'dropped', reason: 'echo', text: trimmed });
			return actions;
		}
		// 読み上げ中・直後の相づちだけの確定は、返事を作り直させない
		if (paradisIsBackchannel(trimmed) && (this.speaking(now) || this.thinking || now < this.playLog.lastPlayEnd + ECHO_WINDOW_AFTER_PLAY_MS)) {
			actions.push({ type: 'dropped', reason: 'backchannel', text: trimmed });
			return actions;
		}
		actions.push({ type: 'turn', text: trimmed, supersedes: this.thinking });
		return actions;
	}

	/**
	 * Gemini Live が、話し始めたので返事を止めたと知らせた。読み上げ中で、読み上げを始めてから手元のマイクに大きい声が
	 * 無ければ、自分の声の回り込みを相手が聞き違えたとみなして止めない（試作の server.mjs と同じ）。
	 */
	serverInterrupted(now: number): ParadisVoiceAgentTurnAction | undefined {
		if (this.speaking(now) && this.lastLoudAt < this.speechStartedAt) {
			return undefined;
		}
		return this.bargeIn('server', now);
	}

	/** 利用者が止めるボタンを押した。読み上げ中でなければ何もしない。 */
	stopByUser(now: number): ParadisVoiceAgentTurnAction | undefined {
		return this.bargeIn('user', now);
	}

	private isEcho(text: string, voiced: boolean, now: number): boolean {
		const recent = now < this.playLog.lastPlayEnd + ECHO_WINDOW_AFTER_PLAY_MS;
		const kind = recent ? paradisClassifyHeard(text, this.playLog.recentText(now)) : 'speech';
		// 'unsure' は、マイクの音量が回り込みの見込みを超えていたときだけ利用者の声とみなす
		return kind === 'echo' || (kind === 'unsure' && !voiced);
	}

	private bargeIn(reason: ParadisVoiceAgentBargeReason, now: number): ParadisVoiceAgentTurnAction | undefined {
		if (!this.speaking(now)) {
			return undefined;
		}
		this.generation++;
		this.speechPending = false;
		this.playUntil = 0;
		this.playLog.stopAt(now);
		// 読み上げ中に返事がまだ続いていれば（道具を使う返事など）、その残りも捨てる。捨てたので考え中でもなくなる
		const abortReply = this.thinking;
		this.thinking = false;
		return { type: 'stop', reason, nextGen: this.generation, abortReply };
	}
}
