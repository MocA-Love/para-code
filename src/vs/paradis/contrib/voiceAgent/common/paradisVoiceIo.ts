/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Voice Agent のマイクと読み上げ（Mac の補助プログラム `ParadisSpeech voice-io`）との約束。
// 補助プログラムは 1 つの AVAudioEngine でマイクと読み上げを扱い、Voice Processing I/O で自分の読み上げを
// マイクから消す。やり取りはどちらも 1 行 1 つの JSON で、音声は base64 にして載せる。
// Swift 側の同じ説明は dictation/native/macos/Sources/ParadisSpeech/ParadisVoiceIo.swift の冒頭にある。

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';

/** マイクの音（補助プログラムから届く）: PCM16 LE・1 ch・16 kHz。 */
export const PARADIS_VOICE_IO_MIC_SAMPLE_RATE = 16_000;
/** 読み上げの音（補助プログラムへ送る）: PCM16 LE・1 ch・24 kHz。ElevenLabs の pcm_24000 をそのまま渡す。 */
export const PARADIS_VOICE_IO_PLAY_SAMPLE_RATE = 24_000;

/** 補助プログラムが知らせる失敗の種類。helperMissing と exited はこちら側で決める。 */
export type ParadisVoiceIoErrorCode = 'micDenied' | 'noInput' | 'engine' | 'helperMissing' | 'exited';

export type IParadisVoiceIoEvent =
	| { readonly type: 'ready'; readonly voiceProcessing: boolean; readonly inputRate: number }
	| { readonly type: 'mic'; readonly pcm: Uint8Array }
	| { readonly type: 'played'; readonly gen: number }
	| { readonly type: 'idle' }
	| { readonly type: 'route' }
	| { readonly type: 'error'; readonly code: ParadisVoiceIoErrorCode; readonly message: string };

/** 補助プログラムの行の形（中身はまだ確かめていない）。 */
interface IParadisVoiceIoRawLine {
	readonly type?: unknown;
	readonly voiceProcessing?: unknown;
	readonly inputRate?: unknown;
	readonly pcm?: unknown;
	readonly gen?: unknown;
	readonly code?: unknown;
	readonly message?: unknown;
}

const HELPER_ERROR_CODES: ReadonlySet<string> = new Set<ParadisVoiceIoErrorCode>(['micDenied', 'noInput', 'engine']);

/** 標準出力の 1 行を読む。知らない形・壊れた行は undefined（読み飛ばす）。 */
export function paradisParseVoiceIoLine(line: string): IParadisVoiceIoEvent | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (typeof value !== 'object' || value === null) {
		return undefined;
	}
	const message = value as IParadisVoiceIoRawLine;
	switch (message.type) {
		case 'ready':
			return {
				type: 'ready',
				voiceProcessing: message.voiceProcessing === true,
				inputRate: typeof message.inputRate === 'number' ? message.inputRate : 0,
			};
		case 'mic': {
			const pcm = typeof message.pcm === 'string' ? paradisDecodeBase64(message.pcm) : undefined;
			return pcm && pcm.byteLength > 0 ? { type: 'mic', pcm } : undefined;
		}
		case 'played':
			return typeof message.gen === 'number' ? { type: 'played', gen: message.gen } : undefined;
		case 'idle':
			return { type: 'idle' };
		case 'route':
			return { type: 'route' };
		case 'error': {
			const code = typeof message.code === 'string' && HELPER_ERROR_CODES.has(message.code) ? message.code as ParadisVoiceIoErrorCode : 'engine';
			return { type: 'error', code, message: typeof message.message === 'string' ? message.message : '' };
		}
		default:
			return undefined;
	}
}

/** 読み上げの音を積む行。gen は返事の世代（割り込みで止めるたびに増える）。 */
export function paradisVoiceIoPlayLine(gen: number, pcm: Uint8Array): string {
	return JSON.stringify({ type: 'play', gen, pcm: encodeBase64(VSBuffer.wrap(pcm)) }) + '\n';
}

/** 積んだ読み上げを捨てて止める行。gen は次に使う世代（これより小さい play は補助プログラムが無視する）。 */
export function paradisVoiceIoStopLine(gen: number): string {
	return JSON.stringify({ type: 'stop', gen }) + '\n';
}

/** 読み上げの速さの行。 */
export function paradisVoiceIoRateLine(rate: number): string {
	return JSON.stringify({ type: 'rate', value: rate }) + '\n';
}

/** マイクを送らない・送るの行（押して話す）。 */
export function paradisVoiceIoMuteLine(muted: boolean): string {
	return JSON.stringify({ type: 'mute', value: muted }) + '\n';
}

/** PCM16 LE の RMS（回り込みの強さを測るのに使う）。奇数バイトの端は捨てる。 */
export function paradisPcmRms(pcm: Uint8Array): number {
	const samples = pcm.byteLength >> 1;
	if (samples === 0) {
		return 0;
	}
	const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
	let sum = 0;
	for (let index = 0; index < samples; index++) {
		const sample = view.getInt16(index * 2, true);
		sum += sample * sample;
	}
	return Math.sqrt(sum / samples);
}

/** PCM16 LE の長さ（ミリ秒）。 */
export function paradisPcmDurationMs(pcm: Uint8Array, sampleRate: number): number {
	return (pcm.byteLength >> 1) / sampleRate * 1000;
}

function paradisDecodeBase64(text: string): Uint8Array | undefined {
	try {
		return decodeBase64(text).buffer;
	} catch {
		return undefined;
	}
}
