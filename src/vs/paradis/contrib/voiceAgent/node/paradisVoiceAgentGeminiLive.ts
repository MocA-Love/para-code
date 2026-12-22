/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Gemini Live の接続 1 本（聞き取り・返事・声をまとめて受け持つ）。マイクの 16 kHz PCM を流し、届いた知らせを
// ../common/paradisVoiceAgentGeminiLive.ts で読んで渡す。setup が済むまで送る分は溜める。
// 接続が切れたら（約 57 分の goAway・120 秒何も送らなかったときの 1008 など）、続きの handle で接続し直す。
// 同じ handle で二重につなぐと断られる（試作で 409）ので、古い接続を閉じてからつなぐ。

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import {
	IParadisVoiceAgentLiveSetupOptions,
	IParadisVoiceAgentLiveToolResponse,
	PARADIS_VOICE_AGENT_GEMINI_LIVE_URL,
	paradisVoiceAgentLiveAudio,
	paradisVoiceAgentLiveCloseFailure,
	ParadisVoiceAgentLiveMessage,
	paradisVoiceAgentLiveParse,
	paradisVoiceAgentLiveSetup,
	paradisVoiceAgentLiveText,
	paradisVoiceAgentLiveToolResponse,
} from '../common/paradisVoiceAgentGeminiLive.js';
import { ParadisVoiceAgentServiceFailure } from '../common/paradisVoiceAgentSession.js';
import { PARADIS_VOICE_IO_MIC_SAMPLE_RATE } from '../common/paradisVoiceIo.js';
import { IParadisVoiceSocket, IParadisVoiceSocketFactory } from './paradisVoiceSocket.js';

/** つながる前に届いた音を溜めておく上限（約 100 ms の断片で 25 秒分）。 */
const PENDING_AUDIO_LIMIT = 250;
/** この時間の中で接続し直せる回数（超えたら失敗として止める）。 */
const RECONNECT_WINDOW_MS = 60_000;
const RECONNECT_MAX = 3;

export type IParadisGeminiLiveEvent =
	| { readonly type: 'message'; readonly message: ParadisVoiceAgentLiveMessage }
	| { readonly type: 'failed'; readonly failure: ParadisVoiceAgentServiceFailure; readonly detail: string };

export class ParadisGeminiLive extends Disposable {

	private readonly _onDidReceiveEvent = this._register(new Emitter<IParadisGeminiLiveEvent>());
	readonly onDidReceiveEvent = this._onDidReceiveEvent.event;

	private socket: IParadisVoiceSocket | undefined;
	private ready = false;
	private failed = false;
	private closedByUs = false;
	private pendingAudio: string[] = [];
	private pendingOther: string[] = [];
	private resumeHandle: string | undefined;
	private reconnects: number[] = [];
	/** 送った音の長さ（秒）。 */
	sentSeconds = 0;

	constructor(
		private readonly socketFactory: IParadisVoiceSocketFactory,
		private readonly apiKey: string,
		private readonly setup: Omit<IParadisVoiceAgentLiveSetupOptions, 'resumeHandle'>,
		private readonly now: () => number = Date.now,
	) {
		super();
		this._register({ dispose: () => this.close() });
	}

	get connected(): boolean {
		return this.socket !== undefined;
	}

	/** setup が済んでいて、すぐに送れる（つなぎ直しの途中・切れている間は false）。 */
	get isReady(): boolean {
		return this.ready && this.socket !== undefined && !this.failed;
	}

	connect(): void {
		if (this.socket !== undefined || this.failed) {
			return;
		}
		this.closedByUs = false;
		const socket = this.socketFactory(PARADIS_VOICE_AGENT_GEMINI_LIVE_URL, { 'x-goog-api-key': this.apiKey }, {
			open: () => {
				if (this.socket === socket) {
					socket.send(JSON.stringify(paradisVoiceAgentLiveSetup({ ...this.setup, ...(this.resumeHandle ? { resumeHandle: this.resumeHandle } : {}) })));
				}
			},
			message: text => {
				if (this.socket === socket) {
					this.onMessage(text);
				}
			},
			close: (code, reason) => {
				if (this.socket !== socket) {
					return;
				}
				const wasReady = this.ready;
				this.socket = undefined;
				this.ready = false;
				if (this.failed || this.closedByUs || this._store.isDisposed) {
					return;
				}
				const kind = paradisVoiceAgentLiveCloseFailure(code, reason, wasReady);
				if (kind === 'reconnect' && this.mayReconnect()) {
					// すぐにはつながない（待ち受け・押して話すで何も送らないと 120 秒で閉じるため）。次に送るときに続きからつなぐ
					return;
				}
				this.fail(kind === 'reconnect' ? 'server' : kind, `${code} ${reason}`.trim());
			},
		}, { binaryAsText: true });
		this.socket = socket;
	}

	/** マイクの音（PCM16 LE・16 kHz）を送る。つながっていなければつなぎ、つながるまでの分は溜める。 */
	sendAudio(pcm: Uint8Array): void {
		if (this.failed) {
			return;
		}
		this.sentSeconds += (pcm.byteLength >> 1) / PARADIS_VOICE_IO_MIC_SAMPLE_RATE;
		const line = JSON.stringify(paradisVoiceAgentLiveAudio(encodeBase64(VSBuffer.wrap(pcm)), PARADIS_VOICE_IO_MIC_SAMPLE_RATE));
		if (this.ready && this.socket) {
			this.socket.send(line);
			return;
		}
		if (this.pendingAudio.length < PENDING_AUDIO_LIMIT) {
			this.pendingAudio.push(line);
		}
		this.connect();
	}

	/** 文字で話しかける（文字の欄・Para Code からの知らせ）。 */
	sendText(text: string): void {
		this.sendOther(JSON.stringify(paradisVoiceAgentLiveText(text)));
	}

	sendToolResponse(responses: readonly IParadisVoiceAgentLiveToolResponse[]): void {
		if (responses.length) {
			this.sendOther(JSON.stringify(paradisVoiceAgentLiveToolResponse(responses)));
		}
	}

	/** 接続を切る（待ち受けに戻る・終える）。続きの handle は残し、次につなぐときに使う。 */
	close(): void {
		const socket = this.socket;
		this.socket = undefined;
		this.ready = false;
		this.closedByUs = true;
		this.pendingAudio = [];
		this.pendingOther = [];
		socket?.close();
	}

	private sendOther(line: string): void {
		if (this.failed) {
			return;
		}
		if (this.ready && this.socket) {
			this.socket.send(line);
			return;
		}
		this.pendingOther.push(line);
		this.connect();
	}

	private mayReconnect(): boolean {
		const now = this.now();
		this.reconnects = this.reconnects.filter(at => now - at < RECONNECT_WINDOW_MS);
		if (this.reconnects.length >= RECONNECT_MAX) {
			return false;
		}
		this.reconnects.push(now);
		return true;
	}

	private onMessage(raw: string): void {
		if (this.failed) {
			return;
		}
		for (const message of paradisVoiceAgentLiveParse(raw)) {
			switch (message.type) {
				case 'setupComplete': {
					this.ready = true;
					// 文字と道具の結果を先に、音を後に送る（音は話し終わりの判定に使われるので、順番は気にしない）
					const lines = [...this.pendingOther, ...this.pendingAudio];
					this.pendingOther = [];
					this.pendingAudio = [];
					for (const line of lines) {
						this.socket?.send(line);
					}
					break;
				}
				case 'resumeHandle':
					this.resumeHandle = message.handle;
					break;
				case 'goAway': {
					// 古い接続を閉じてから、続きの handle でつなぎ直す
					const old = this.socket;
					this.socket = undefined;
					this.ready = false;
					old?.close();
					if (this.mayReconnect()) {
						this.connect();
					} else {
						this.fail('server', 'goAway');
					}
					break;
				}
			}
			this._onDidReceiveEvent.fire({ type: 'message', message });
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
