/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードの待ち受けと声の比較（utility process）。sherpa-onnx（sherpa-onnx-node 2.0.4）で、すべて手元で動かす。
// - 声の区間: silero VAD
// - 書き起こし: ReazonSpeech の reazonspeech-k2-v2（日本語だけの zipformer。int8 の encoder と joiner）
// - 声の埋め込み: 3D-Speaker の CAM++
// 試作（音声会話の試作の wake.mjs の WakeListener）と同じ設定と同じ手順。モデルは初回に落としたものを使う（同梱しない）。

import { join } from '../../../../base/common/path.js';

/** 使うモデルのファイル（モデルの置き場からの相対パス）。 */
export const PARADIS_VOICE_AGENT_WAKE_MODEL_FILES = {
	encoder: 'reazonspeech/encoder-epoch-99-avg-1.int8.onnx',
	decoder: 'reazonspeech/decoder-epoch-99-avg-1.onnx',
	joiner: 'reazonspeech/joiner-epoch-99-avg-1.int8.onnx',
	tokens: 'reazonspeech/tokens.txt',
	speaker: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
	vad: 'silero_vad.onnx',
} as const;

/** 声の埋め込みのモデルの名前（登録した声と一緒に残し、別のモデルの声と比べないようにする）。 */
export const PARADIS_VOICE_AGENT_SPEAKER_MODEL = '3dspeaker campplus zh_en 16k advanced';

const SAMPLE_RATE = 16_000;
const VAD_WINDOW = 512;
/** 直近の音を持っておく長さ（声の区間をつなげて書き起こすため）。 */
const RING_SECONDS = 12;
/** この間より短い間で続いた区間は、前の区間とつなげる（「ヘイ、パラ」が 2 つに割れるため）。 */
const JOIN_GAP_SECONDS = 0.7;

// ---------- sherpa-onnx-node の使う分の形（型の定義が付いていないので、ここで書く） ----------

interface ISherpaVad {
	acceptWaveform(samples: Float32Array): void;
	isEmpty(): boolean;
	front(enableExternalBuffer: boolean): { readonly start: number; readonly samples: Float32Array };
	pop(): void;
	isDetected(): boolean;
	reset(): void;
}
interface ISherpaStream {
	acceptWaveform(input: { readonly samples: Float32Array; readonly sampleRate: number }): void;
	inputFinished?(): void;
}
interface ISherpaRecognizer {
	createStream(): ISherpaStream;
	decode(stream: ISherpaStream): void;
	getResult(stream: ISherpaStream): { readonly text?: string };
}
interface ISherpaSpeakerExtractor {
	createStream(): ISherpaStream & { inputFinished(): void };
	isReady(stream: ISherpaStream): boolean;
	compute(stream: ISherpaStream, enableExternalBuffer: boolean): Float32Array;
}
export interface IParadisSherpaModule {
	Vad: new (config: object, bufferSizeInSeconds: number) => ISherpaVad;
	OfflineRecognizer: new (config: object) => ISherpaRecognizer;
	SpeakerEmbeddingExtractor: new (config: object) => ISherpaSpeakerExtractor;
}

/** 見つかった声の区間。`joined` は直前の短い間の区間とつなげ、前後に少し余白を付けた音。 */
export interface IParadisWakeSegment {
	readonly samples: Float32Array;
	readonly joined: Float32Array;
	readonly endSample: number;
}

/** 待ち受け。マイクの音（16 kHz）を足すと、声の区間を返す。書き起こしと埋め込みは区間ごとに頼む。 */
export class ParadisVoiceAgentWakeListener {
	private readonly vad: ISherpaVad;
	private readonly recognizer: ISherpaRecognizer;
	private readonly speaker: ISherpaSpeakerExtractor;
	private pending = new Float32Array(0);
	private samplesIn = 0;
	private readonly ring = new Float32Array(SAMPLE_RATE * RING_SECONDS);
	private previous: { readonly start: number; readonly end: number } | undefined;
	private vadOffset = 0;
	/** 直近の声の区間（話者の確かめに使う）。 */
	lastSegment: IParadisWakeSegment | undefined;

	constructor(sherpa: IParadisSherpaModule, modelDir: string) {
		const file = (relative: string) => join(modelDir, relative);
		this.vad = new sherpa.Vad({
			sileroVad: { model: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.vad), threshold: 0.5, minSilenceDuration: 0.25, minSpeechDuration: 0.2, maxSpeechDuration: 6, windowSize: VAD_WINDOW },
			sampleRate: SAMPLE_RATE, numThreads: 1, provider: 'cpu', debug: 0,
		}, 30);
		this.recognizer = new sherpa.OfflineRecognizer({
			featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
			modelConfig: {
				transducer: { encoder: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.encoder), decoder: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.decoder), joiner: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.joiner) },
				tokens: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.tokens), numThreads: 2, provider: 'cpu', debug: 0,
			},
		});
		this.speaker = new sherpa.SpeakerEmbeddingExtractor({ model: file(PARADIS_VOICE_AGENT_WAKE_MODEL_FILES.speaker), numThreads: 1, provider: 'cpu', debug: 0 });
	}

	/** マイクの音（PCM16 LE・16 kHz）を足し、見つかった声の区間を返す。 */
	accept(pcm: Uint8Array): IParadisWakeSegment[] {
		const samples = paradisPcm16ToFloat32(pcm);
		for (let index = 0; index < samples.length; index++) {
			this.ring[(this.samplesIn + index) % this.ring.length] = samples[index];
		}
		this.samplesIn += samples.length;
		const all = new Float32Array(this.pending.length + samples.length);
		all.set(this.pending);
		all.set(samples, this.pending.length);
		let offset = 0;
		for (; offset + VAD_WINDOW <= all.length; offset += VAD_WINDOW) {
			this.vad.acceptWaveform(all.subarray(offset, offset + VAD_WINDOW));
		}
		this.pending = all.slice(offset);
		const found: IParadisWakeSegment[] = [];
		while (!this.vad.isEmpty()) {
			const segment = this.vad.front(false);
			// VAD の start は、VAD を作り直した（reset した）時点からのサンプル番号
			const start = this.vadOffset + segment.start;
			const end = start + segment.samples.length;
			const joinFrom = this.previous && start - this.previous.end < JOIN_GAP_SECONDS * SAMPLE_RATE ? this.previous.start : start;
			const item = { samples: Float32Array.from(segment.samples), joined: this.slice(joinFrom - 2400, end + 1600), endSample: end };
			found.push(item);
			this.lastSegment = item;
			this.previous = { start: joinFrom, end };
			this.vad.pop();
		}
		return found;
	}

	/** 今、声が続いているか。 */
	speaking(): boolean {
		return this.vad.isDetected();
	}

	/** 声の区間を書き起こす（前後に 0.5 秒の無音を付ける。短い言葉は前後の無音が無いと崩れる）。 */
	transcribe(samples: Float32Array): string {
		const stream = this.recognizer.createStream();
		const pad = SAMPLE_RATE / 2;
		const padded = new Float32Array(samples.length + pad * 2);
		padded.set(samples, pad);
		stream.acceptWaveform({ samples: padded, sampleRate: SAMPLE_RATE });
		this.recognizer.decode(stream);
		return this.recognizer.getResult(stream).text ?? '';
	}

	/** 声の埋め込み。短すぎて作れなければ undefined。 */
	embed(samples: Float32Array): Float32Array | undefined {
		const stream = this.speaker.createStream();
		stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
		stream.inputFinished();
		return this.speaker.isReady(stream) ? Float32Array.from(this.speaker.compute(stream, false)) : undefined;
	}

	reset(): void {
		this.vad.reset();
		this.pending = new Float32Array(0);
		this.previous = undefined;
		this.vadOffset = this.samplesIn;
	}

	/** 直近の音から [from, to) のサンプルを取り出す（絶対のサンプル番号）。 */
	private slice(from: number, to: number): Float32Array {
		const length = this.ring.length;
		const start = Math.max(from, this.samplesIn - length);
		const end = Math.min(to, this.samplesIn);
		const out = new Float32Array(Math.max(0, end - start));
		for (let index = 0; index < out.length; index++) {
			out[index] = this.ring[(start + index) % length];
		}
		return out;
	}
}

/** PCM16 LE を Float32 に。 */
export function paradisPcm16ToFloat32(pcm: Uint8Array): Float32Array {
	const count = pcm.byteLength >> 1;
	const view = new DataView(pcm.buffer, pcm.byteOffset, count * 2);
	const out = new Float32Array(count);
	for (let index = 0; index < count; index++) {
		out[index] = view.getInt16(index * 2, true) / 32768;
	}
	return out;
}

let sherpaModule: Promise<IParadisSherpaModule> | undefined;

/** sherpa-onnx-node を読む（初めて待ち受けを使うときに 1 回だけ。native の部品なので、要るまで読まない）。 */
export function paradisLoadSherpa(): Promise<IParadisSherpaModule> {
	sherpaModule ??= import('sherpa-onnx-node').then(module => (module as { default?: IParadisSherpaModule }).default ?? module as unknown as IParadisSherpaModule);
	return sherpaModule;
}
