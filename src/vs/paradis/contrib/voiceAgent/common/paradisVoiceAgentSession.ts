/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話（utility process）と窓（renderer）との約束。音声は utility process の中だけで扱い、窓へは文字と状態だけを渡す。
// 実体は ../node/paradisVoiceAgentSession.ts。入口は ../node/paradisVoiceAgentMain.ts（音声入力とは別の utility process）。

import type { Event } from '../../../../base/common/event.js';
import type { ParadisVoiceAgentBargeReason, ParadisVoiceAgentDropReason } from './paradisVoiceAgentTurnTaking.js';
import type { ParadisVoiceIoErrorCode } from './paradisVoiceIo.js';
import type { ParadisVoiceAgentSpeakerVerdict } from './paradisVoiceAgentConfirm.js';
import type { IParadisVoiceAgentVoiceprint, ParadisVoiceAgentWakePhrase } from './paradisVoiceAgentWake.js';

export const PARADIS_VOICE_AGENT_SESSION_CHANNEL = 'paradisVoiceAgentSession';
/** 声の会話の utility process の入口。 */
export const PARADIS_VOICE_AGENT_SESSION_MODULE_ID = 'vs/paradis/contrib/voiceAgent/node/paradisVoiceAgentMain';

/** 聞き取り・読み上げの相手の失敗の種類。 */
export type ParadisVoiceAgentServiceFailure = 'invalidKey' | 'limited' | 'server' | 'network';

export interface IParadisVoiceAgentSessionStart {
	/** ElevenLabs の鍵（聞き取りと読み上げの両方）。utility process のメモリにだけ置く */
	readonly elevenLabsKey: string;
	readonly voiceId: string;
	/** 再生の速さ。 */
	readonly rate: number;
	/** 聞き取りの言語（Scribe の language_code）。 */
	readonly language: string;
	/** 押して話す。true なら setTalking(true) の間だけマイクを送る */
	readonly pushToTalk: boolean;
	/** ウェイクワードで起きる。あれば待ち受けから始め、聞き取りへは起きてから送る */
	readonly wake?: {
		readonly phrase: ParadisVoiceAgentWakePhrase;
		/** 落としたモデルの置き場 */
		readonly modelDir: string;
		/** 登録した声（あれば、反応した声と確かめの「はい」を比べる） */
		readonly voiceprint?: IParadisVoiceAgentVoiceprint;
	};
}

export type IParadisVoiceAgentSessionEvent =
	| { readonly type: 'state'; readonly state: 'starting' | 'listening' | 'standby' | 'stopped'; readonly voiceProcessing?: boolean }
	/** ウェイクワードに反応した。woke でなければ、登録した声と違ったので起きなかった */
	| { readonly type: 'wake'; readonly woke: boolean; readonly similarity?: number }
	/** 声の登録の途中 */
	| { readonly type: 'enroll'; readonly state: 'collecting'; readonly segments: number; readonly seconds: number }
	| { readonly type: 'interim'; readonly text: string }
	| { readonly type: 'interimCleared' }
	/** 自分の読み上げの回り込みを捨てた（数だけ） */
	| { readonly type: 'echo'; readonly where: 'partial' | 'committed' }
	/** 確定した発話を返事に渡さなかった。窓は理由を必ず出す */
	| { readonly type: 'dropped'; readonly reason: ParadisVoiceAgentDropReason; readonly text: string }
	/** 返事を作る番。窓は必ず返事を作るか、作れない理由を出して endReply を呼ぶ。supersedes なら作りかけの返事を捨てる */
	| { readonly type: 'turn'; readonly text: string; readonly supersedes: boolean }
	/** 読み上げを止めた。abortReply なら作りかけの返事も捨てる */
	| { readonly type: 'stopped'; readonly reason: ParadisVoiceAgentBargeReason; readonly abortReply: boolean }
	| { readonly type: 'speaking'; readonly speaking: boolean }
	| { readonly type: 'usage'; readonly listenSeconds: number; readonly speechChars: number }
	| { readonly type: 'failed'; readonly where: 'mic'; readonly code: ParadisVoiceIoErrorCode; readonly detail: string }
	| { readonly type: 'failed'; readonly where: 'listen' | 'speech'; readonly code: ParadisVoiceAgentServiceFailure; readonly detail: string }
	| { readonly type: 'failed'; readonly where: 'wake'; readonly code: 'modelMissing' | 'engineMissing'; readonly detail: string };

export interface IParadisVoiceAgentSession {
	readonly onDidChange: Event<IParadisVoiceAgentSessionEvent>;
	/** マイクと聞き取りを始める。初めてならマイクの許可を聞く（Para Code の窓）。 */
	start(options: IParadisVoiceAgentSessionStart): Promise<void>;
	/** 返事を読み上げる（返事を作り終えた）。 */
	speak(text: string): Promise<void>;
	/** 返事を作らずに終えた（鍵が無い・予算を超えた・失敗した等。理由は窓が出す）。 */
	endReply(): Promise<void>;
	/** 利用者が止めるボタンを押した。読み上げを捨てる。 */
	stopSpeaking(): Promise<void>;
	setRate(rate: number): Promise<void>;
	/** 押して話す: 押している間 true。 */
	setTalking(talking: boolean): Promise<void>;
	/** 終える（マイクを閉じ、接続を切る）。 */
	stop(): Promise<void>;
	/** 操作の確かめの答えを待っている間は、待ち受けに戻らない。 */
	holdAwake(hold: boolean): Promise<void>;
	/** 待ち受けから起こす（文字で話しかけた・見張りの知らせ）。 */
	wake(): Promise<void>;
	/** 直前の発話が登録した声か。 */
	verifyLastUtterance(): Promise<ParadisVoiceAgentSpeakerVerdict>;
	startEnroll(): Promise<void>;
	finishEnroll(): Promise<IParadisVoiceAgentVoiceprint | 'tooShort' | 'notStarted'>;
	cancelEnroll(forget: boolean): Promise<void>;
	/**
	 * 通知を読み上げる（声の会話の間に届いた見張りの知らせ・エージェントの状態の通知）。返事と読み上げが済むまで待つ。
	 * 鳴らせたら true（話し始めて止めた場合も）、何も鳴らせなかったら false。
	 */
	announce(text: string): Promise<boolean>;
}
