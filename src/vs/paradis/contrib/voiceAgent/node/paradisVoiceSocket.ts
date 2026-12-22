/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 聞き取り（Scribe v3 Live）・読み上げ（ElevenLabs v4 Turbo）・Gemini Live の WebSocket。鍵はヘッダーで渡すので、ブラウザの
// WebSocket ではなく utility process の `ws` を使う。テストでは IParadisVoiceSocketFactory を差し替える。

import type * as wsTypes from 'ws';

export interface IParadisVoiceSocketHandlers {
	open(): void;
	/** 文字のメッセージ（どちらの相手も JSON を文字で送る）。 */
	message(text: string): void;
	/** 閉じた。1 回だけ呼ばれる。 */
	close(code: number, reason: string): void;
}

export interface IParadisVoiceSocket {
	send(text: string): void;
	close(): void;
}

export interface IParadisVoiceSocketOptions {
	/** バイナリのフレームも UTF-8 の文字として渡す（Gemini Live は JSON をバイナリのフレームで送ってくる）。 */
	readonly binaryAsText?: boolean;
}

export type IParadisVoiceSocketFactory = (url: string, headers: Readonly<Record<string, string>>, handlers: IParadisVoiceSocketHandlers, options?: IParadisVoiceSocketOptions) => IParadisVoiceSocket;

let wsModule: Promise<typeof wsTypes> | undefined;

/** 実際に使う factory。`ws` の読み込みは初めて使うときに 1 回だけ行う。 */
export const paradisVoiceSocketFactory: IParadisVoiceSocketFactory = (url, headers, handlers, options) => {
	let socket: wsTypes.WebSocket | undefined;
	let closed = false;
	let closeReported = false;
	const reportClose = (code: number, reason: string) => {
		if (!closeReported) {
			closeReported = true;
			handlers.close(code, reason);
		}
	};
	wsModule ??= import('ws');
	wsModule.then(ws => {
		if (closed) {
			reportClose(1000, '');
			return;
		}
		const created = new ws.WebSocket(url, { headers: { ...headers } });
		socket = created;
		created.on('open', () => handlers.open());
		created.on('message', (data, isBinary) => {
			if (!isBinary) {
				handlers.message(String(data));
			} else if (options?.binaryAsText) {
				handlers.message(Buffer.isBuffer(data) ? data.toString('utf8') : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data).toString('utf8'));
			}
		});
		created.on('close', (code, reason) => reportClose(code, reason.toString()));
		// 'error' の後には必ず 'close' が来る。ここでは落とさないためだけに受ける
		created.on('error', () => { /* 終わり方は close で見る */ });
	}, error => reportClose(1006, error instanceof Error ? error.message : String(error)));
	return {
		send: text => {
			if (socket?.readyState === 1 /* OPEN */) {
				socket.send(text);
			}
		},
		close: () => {
			closed = true;
			socket?.close(1000);
		},
	};
};
