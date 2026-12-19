/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 読み上げ: ElevenLabs v4 Turbo の Text to Dialogue WebSocket（文字を流し込める経路）。1 つの返事に 1 本つなぎ、
// 返事を文ごとに送って、24 kHz の PCM を受け取る。モデルは v4 Turbo に固定（Q716）。速さは再生の側で変える。

import { decodeBase64 } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ParadisVoiceAgentServiceFailure } from '../common/paradisVoiceAgentSession.js';
import { ParadisSpeechSegmenter } from '../common/paradisVoiceAgentSpeechText.js';
import { PARADIS_VOICE_IO_PLAY_SAMPLE_RATE } from '../common/paradisVoiceIo.js';
import { IParadisVoiceSocket, IParadisVoiceSocketFactory } from './paradisVoiceSocket.js';

export const PARADIS_ELEVENLABS_SPEECH_MODEL = 'eleven_v4_turbo';
const DIALOGUE_URL = 'wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input';

export type IParadisSpeechEvent =
	| { readonly type: 'audio'; readonly pcm: Uint8Array }
	/** 読み上げに送った文字数（料金の目安） */
	| { readonly type: 'chars'; readonly count: number }
	/** 送った文字を音にし終えた・接続が閉じた。1 回だけ */
	| { readonly type: 'ended' }
	| { readonly type: 'failed'; readonly failure: ParadisVoiceAgentServiceFailure; readonly detail: string };

/** 1 つの返事の読み上げ。push で文字を足し、end で締める。abort で音も含めて捨てる。 */
export class ParadisElevenLabsSpeech extends Disposable {

	private readonly _onDidReceiveEvent = this._register(new Emitter<IParadisSpeechEvent>());
	readonly onDidReceiveEvent = this._onDidReceiveEvent.event;

	private readonly segmenter = new ParadisSpeechSegmenter();
	private readonly socket: IParadisVoiceSocket;
	private open = false;
	private queue: string[] = [];
	private carry: Uint8Array | undefined;
	private sentAny = false;
	private finished = false;
	private done = false;

	constructor(socketFactory: IParadisVoiceSocketFactory, apiKey: string, private readonly voiceId: string) {
		super();
		const query = new URLSearchParams({ model_id: PARADIS_ELEVENLABS_SPEECH_MODEL, output_format: `pcm_${PARADIS_VOICE_IO_PLAY_SAMPLE_RATE}` });
		this.socket = socketFactory(`${DIALOGUE_URL}?${query}`, { 'xi-api-key': apiKey }, {
			open: () => {
				this.open = true;
				this.socket.send(JSON.stringify({ voices: [this.voiceId] }));
				for (const line of this.queue) {
					this.socket.send(line);
				}
				this.queue = [];
			},
			message: text => this.onMessage(text),
			close: (code, reason) => {
				if (this.done) {
					return;
				}
				if (code !== 1000 && (this.sentAny || !this.open)) {
					this.fail(!this.open && (code === 1008 || code === 4001 || code === 4003) ? 'invalidKey' : (this.open ? 'server' : 'network'), `${code} ${reason}`.trim());
					return;
				}
				this.finish();
			},
		});
		this._register({ dispose: () => this.abort() });
	}

	/** 返事の文字を足す。区切りまで届いた分から読み上げる。 */
	push(text: string): void {
		if (this.finished || this.done) {
			return;
		}
		for (const segment of this.segmenter.push(text)) {
			this.speak(segment);
		}
	}

	/** 返事が終わった。残りを読み上げて、読み終えたら閉じてもらう。 */
	end(): void {
		if (this.finished || this.done) {
			return;
		}
		for (const segment of this.segmenter.end()) {
			this.speak(segment);
		}
		this.finished = true;
		if (!this.sentAny) {
			// 読むものが無かった
			this.finish();
			this.socket.close();
			return;
		}
		this.send({ close_socket: true });
	}

	/** 割り込み: 以後の音を捨てて閉じる。ended は出さない。 */
	abort(): void {
		if (this.done) {
			return;
		}
		this.done = true;
		this.socket.close();
	}

	private speak(segment: string): void {
		this.sentAny = true;
		this._onDidReceiveEvent.fire({ type: 'chars', count: segment.length });
		this.send({ inputs: [{ text: segment, voice_id: this.voiceId }] });
		this.send({ flush: true });
	}

	private send(message: object): void {
		const line = JSON.stringify(message);
		if (this.open) {
			this.socket.send(line);
		} else {
			this.queue.push(line);
		}
	}

	private onMessage(text: string): void {
		if (this.done) {
			return;
		}
		let message: { audio?: unknown; error?: unknown; message?: unknown; is_final?: unknown };
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof message.audio === 'string' && message.audio) {
			this.emitPcm(decodeBase64(message.audio).buffer);
		}
		const error = typeof message.error === 'string' ? message.error : typeof message.message === 'string' ? message.message : undefined;
		if (error) {
			this.fail(/auth|api.?key|unauthori[sz]ed/i.test(error) ? 'invalidKey' : /quota|limit|exceeded/i.test(error) ? 'limited' : 'server', error);
			return;
		}
		if (message.is_final === true && this.finished) {
			this.finish();
		}
	}

	/** PCM16 の 2 バイト境界をまたぐ断片を持ち越す。 */
	private emitPcm(bytes: Uint8Array): void {
		let pcm = bytes;
		if (this.carry) {
			pcm = new Uint8Array(this.carry.byteLength + bytes.byteLength);
			pcm.set(this.carry);
			pcm.set(bytes, this.carry.byteLength);
			this.carry = undefined;
		}
		if (pcm.byteLength & 1) {
			this.carry = pcm.slice(pcm.byteLength - 1);
			pcm = pcm.subarray(0, pcm.byteLength - 1);
		}
		if (pcm.byteLength) {
			this._onDidReceiveEvent.fire({ type: 'audio', pcm });
		}
	}

	private finish(): void {
		if (this.done) {
			return;
		}
		this.done = true;
		this._onDidReceiveEvent.fire({ type: 'ended' });
		this.socket.close();
	}

	private fail(failure: ParadisVoiceAgentServiceFailure, detail: string): void {
		if (this.done) {
			return;
		}
		this.done = true;
		this.socket.close();
		this._onDidReceiveEvent.fire({ type: 'failed', failure, detail: detail.slice(0, 300) });
	}
}
