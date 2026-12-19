/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードと声の登録のモデル（配布に同梱せず、初めてオンにしたときに落とす）。大きさと sha256 を固定する。
// ReazonSpeech は公式の sha256 が無いので、試作で落とした tar.bz2（sherpa-onnx の GitHub Releases、2025-01-17 版）の中身の
// sha256 を固定値にした。CAM++ と silero VAD も試作で落としたものと同じ値。

/** モデルの置き場の中のファイル。 */
export interface IParadisVoiceAgentWakeModelFile {
	readonly path: string;
	readonly size: number;
	readonly sha256: string;
}

export const PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED: readonly IParadisVoiceAgentWakeModelFile[] = [
	{ path: 'reazonspeech/encoder-epoch-35-avg-1.int8.onnx', size: 70_876_409, sha256: 'ead1579e118b821a767242a8eb9272634b0e63ba16f8dfc4d126732406eae268' },
	{ path: 'reazonspeech/decoder-epoch-35-avg-1.onnx', size: 5_165_084, sha256: '90b60985672df5023e187e9d25aa2dc93abc4286bfacf71a35a78a6b76d88df5' },
	{ path: 'reazonspeech/joiner-epoch-35-avg-1.int8.onnx', size: 1_033_417, sha256: 'c7f4ba40a8ae307a6c30b5c06e2570add04466bcb45bab62699f0ec5d00ed495' },
	{ path: 'reazonspeech/tokens.txt', size: 26_631, sha256: '144f8a4f639373a1bdf7eabb2437482ef64b0cc5db24ad27cce65f293e4faa24' },
	{ path: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', size: 28_281_165, sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b' },
	{ path: 'silero_vad.onnx', size: 643_854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
];

/** 使う分の合計の大きさ（バイト）。 */
export const PARADIS_VOICE_AGENT_WAKE_MODELS_BYTES = PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED.reduce((sum, file) => sum + file.size, 0);

/** モデルの置き場の今の様子。 */
export type ParadisVoiceAgentWakeModelsState =
	| { readonly kind: 'missing' }
	| { readonly kind: 'downloading'; readonly receivedBytes: number; readonly totalBytes: number }
	| { readonly kind: 'ready'; readonly modelDir: string }
	| { readonly kind: 'failed'; readonly reason: 'network' | 'checksum' | 'disk' };

/** 大きさを読みやすく（MB、小数 1 桁）。 */
export function paradisVoiceAgentMegabytes(bytes: number): string {
	return (bytes / 1_000_000).toFixed(1);
}

export const PARADIS_VOICE_AGENT_MODELS_CHANNEL = 'paradisVoiceAgentModels';

/** 落とす元。`members` があれば tar.bz2 で、その中から取り出す。 */
export interface IParadisModelSource {
	readonly url: string;
	readonly size: number;
	readonly sha256: string;
	/** tar の中のパス → 置き場の中のパス */
	readonly members?: Readonly<Record<string, string>>;
	/** 単体のファイルなら、置き場の中のパス */
	readonly path?: string;
}

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const REAZON = 'sherpa-onnx-zipformer-ja-en-reazonspeech-2025-01-17';

/** 落とす元（試作で落としたものと同じ版。大きさと sha256 は試作で実測した値）。 */
export const PARADIS_VOICE_AGENT_MODEL_SOURCES: readonly IParadisModelSource[] = [
	{
		url: `${RELEASES}/asr-models/${REAZON}.tar.bz2`,
		size: 437_969_761,
		sha256: 'dc03758608c0280e2cbcaac4597467ffcf846ae0b06436f1706738a11da86f5d',
		members: {
			[`${REAZON}/encoder-epoch-35-avg-1.int8.onnx`]: 'reazonspeech/encoder-epoch-35-avg-1.int8.onnx',
			[`${REAZON}/decoder-epoch-35-avg-1.onnx`]: 'reazonspeech/decoder-epoch-35-avg-1.onnx',
			[`${REAZON}/joiner-epoch-35-avg-1.int8.onnx`]: 'reazonspeech/joiner-epoch-35-avg-1.int8.onnx',
			[`${REAZON}/tokens.txt`]: 'reazonspeech/tokens.txt',
		},
	},
	{ url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`, size: 28_281_165, sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b', path: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx' },
	{ url: `${RELEASES}/asr-models/silero_vad.onnx`, size: 643_854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', path: 'silero_vad.onnx' },
];

/** 落とす量の合計（バイト）。窓が落とす前に知らせる。 */
export const PARADIS_VOICE_AGENT_MODEL_DOWNLOAD_BYTES = PARADIS_VOICE_AGENT_MODEL_SOURCES.reduce((sum, source) => sum + source.size, 0);
