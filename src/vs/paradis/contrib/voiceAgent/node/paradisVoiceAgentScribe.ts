/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 聞き取り: ElevenLabs Scribe v3 Live（WebSocket）。マイクの 16 kHz PCM を流し、聞き取りの途中と、話し終わりの
// 判定（turn_prediction）で確定した文を受け取る。音声会話の 1 回の間、接続を 1 本だけ持つ。

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ParadisVoiceAgentServiceFailure } from '../common/paradisVoiceAgentSession.js';
import { PARADIS_VOICE_IO_MIC_SAMPLE_RATE } from '../common/paradisVoiceIo.js';
import { IParadisVoiceSocket, IParadisVoiceSocketFactory } from './paradisVoiceSocket.js';

export const PARADIS_SCRIBE_MODEL = 'scribe_v3_live';
const SCRIBE_URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime';
/** つながる前に届いた音を溜めておく上限（約 100 ms の断片で 25 秒分）。超えた分は古いものを残して捨てる。 */
const PENDING_LIMIT = 250;

export type IParadisScribeEvent =
	| { readonly type: 'ready' }
	| { readonly type: 'partial'; readonly text: string }
	/** 話し終わりらしい（まだ確定ではない）。読み上げの接続を先に開いておく合図 */
	| { readonly type: 'eagerEnd' }
	| { readonly type: 'committed'; readonly text: string }
	| { readonly type: 'failed'; readonly failure: ParadisVoiceAgentServiceFailure; readonly detail: string }
	| { readonly type: 'closed' };

/** Scribe の message_type を失敗の種類に分ける。失敗でなければ undefined。 */
export function paradisScribeFailure(messageType: string): ParadisVoiceAgentServiceFailure | undefined {
	if (/auth|unauthori[sz]ed|invalid_api_key|forbidden/i.test(messageType)) {
		return 'invalidKey';
	}
	if (/quota|exceeded|exhausted|limited|throttled/i.test(messageType)) {
		return 'limited';
	}
	if (/error|overflow|terms/i.test(messageType)) {
		return 'server';
	}
	return undefined;
}

export class ParadisScribeLive extends Disposable {

	private readonly _onDidReceiveEvent = this._register(new Emitter<IParadisScribeEvent>());
	readonly onDidReceiveEvent = this._onDidReceiveEvent.event;

	private socket: IParadisVoiceSocket | undefined;
	private ready = false;
	private failed = false;
	private pending: string[] = [];
	/** 送った音の長さ（秒）。料金の目安に使う。 */
	sentSeconds = 0;

	constructor(private readonly socketFactory: IParadisVoiceSocketFactory) {
		super();
		this._register({ dispose: () => this.close() });
	}

	connect(apiKey: string, languageCode = 'ja'): void {
		if (this.socket !== undefined) {
			return;
		}
		const query = new URLSearchParams({
			model_id: PARADIS_SCRIBE_MODEL,
			language_code: languageCode,
			commit_strategy: 'turn_prediction',
			audio_format: `pcm_${PARADIS_VOICE_IO_MIC_SAMPLE_RATE}`,
		});
		this.socket = this.socketFactory(`${SCRIBE_URL}?${query}`, { 'xi-api-key': apiKey }, {
			open: () => { /* session_started を待つ */ },
			message: text => this.onMessage(text),
			close: (code, reason) => {
				const wasReady = this.ready;
				this.ready = false;
				this.socket = undefined;
				if (this.failed || this._store.isDisposed) {
					return;
				}
				if (code !== 1000) {
					// 始まる前に閉じたのは、鍵が通らないかつながらないか。始まった後なら相手の都合
					this.fail(wasReady ? 'server' : (code === 1008 || code === 4001 || code === 4003 ? 'invalidKey' : 'network'), `${code} ${reason}`.trim());
					return;
				}
				this._onDidReceiveEvent.fire({ type: 'closed' });
			},
		});
	}

	/** マイクの音（PCM16 LE・16 kHz）を送る。つながる前の分は溜めておく。 */
	sendAudio(pcm: Uint8Array): void {
		if (this.socket === undefined || this.failed) {
			return;
		}
		this.sentSeconds += (pcm.byteLength >> 1) / PARADIS_VOICE_IO_MIC_SAMPLE_RATE;
		const line = JSON.stringify({
			message_type: 'input_audio_chunk',
			audio_base_64: encodeBase64(VSBuffer.wrap(pcm)),
			commit: false,
			sample_rate: PARADIS_VOICE_IO_MIC_SAMPLE_RATE,
		});
		if (this.ready) {
			this.socket.send(line);
		} else if (this.pending.length < PENDING_LIMIT) {
			this.pending.push(line);
		}
	}

	close(): void {
		const socket = this.socket;
		this.socket = undefined;
		this.ready = false;
		this.pending = [];
		socket?.close();
	}

	private onMessage(text: string): void {
		if (this.failed) {
			return;
		}
		let message: { message_type?: unknown; text?: unknown; error?: unknown };
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		const type = typeof message.message_type === 'string' ? message.message_type : '';
		switch (type) {
			case 'session_started':
				this.ready = true;
				for (const line of this.pending) {
					this.socket?.send(line);
				}
				this.pending = [];
				this._onDidReceiveEvent.fire({ type: 'ready' });
				return;
			case 'partial_transcript':
				if (typeof message.text === 'string' && message.text.trim()) {
					this._onDidReceiveEvent.fire({ type: 'partial', text: message.text });
				}
				return;
			case 'eager_end_of_turn':
				this._onDidReceiveEvent.fire({ type: 'eagerEnd' });
				return;
			case 'committed_transcript':
				// 空の確定も渡す（判断の側が「聞き取れた文字が無い」と理由を出す）
				this._onDidReceiveEvent.fire({ type: 'committed', text: typeof message.text === 'string' ? message.text : '' });
				return;
			default: {
				const failure = paradisScribeFailure(type);
				if (failure) {
					this.fail(failure, `${type}${typeof message.error === 'string' ? `: ${message.error}` : ''}`);
				}
			}
		}
	}

	private fail(failure: ParadisVoiceAgentServiceFailure, detail: string): void {
		if (this.failed) {
			return;
		}
		this.failed = true;
		this.close();
		this._onDidReceiveEvent.fire({ type: 'failed', failure, detail: detail.slice(0, 300) });
	}
}
