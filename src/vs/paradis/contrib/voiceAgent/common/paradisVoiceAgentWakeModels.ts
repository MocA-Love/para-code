/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードと声の登録のモデル（配布に同梱せず、初めてオンにしたときに落とす）。大きさと sha256 を固定する。
// 日本語の書き起こしは reazonspeech-k2-v2（Reazon Research、Apache License 2.0、日本語だけの版）。sherpa-onnx の GitHub Releases の
// sherpa-onnx-zipformer-ja-reazonspeech-2024-08-01.tar.bz2 から使う 4 ファイルを取り出し、LICENSE と出典と一緒に Para Code の
// 配布の置き場（R2 の para-code-releases）に置いた（2026-12-21、Q718 で B）。公式の sha256 が無いので、取り出したファイルの
// sha256 を固定値にした。CAM++ と silero VAD は sherpa-onnx の GitHub Releases から、試作で落としたものと同じ値で落とす。
// 落とす元は下の表だけで決まる（tar.bz2 から取り出す形も、個別のファイルの形も、表を替えるだけで済む）。

/** モデルの置き場の中のファイル。 */
export interface IParadisVoiceAgentWakeModelFile {
	readonly path: string;
	readonly size: number;
	readonly sha256: string;
}

export const PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED: readonly IParadisVoiceAgentWakeModelFile[] = [
	{ path: 'reazonspeech/encoder-epoch-99-avg-1.int8.onnx', size: 154_670_139, sha256: '2c7bd08a8a99f9ddd0d9e458456577b1f6279214e51426f114f9eced44c54e1d' },
	{ path: 'reazonspeech/decoder-epoch-99-avg-1.onnx', size: 11_767_836, sha256: '58b18211ae06265466bfa17172dab574df94f76c8bcb61a3640c28ba860e4124' },
	{ path: 'reazonspeech/joiner-epoch-99-avg-1.int8.onnx', size: 2_696_970, sha256: '49cc7ea1d3d35a40a27442db5e89996da64bf0e683a903dce76e99e57a12e4de' },
	{ path: 'reazonspeech/tokens.txt', size: 45_754, sha256: '2c3ac659818a48a0c04010e0593bbc4d7c8a24a054340b01131499c05fd52def' },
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
/** Para Code の配布の置き場の、ウェイクワードのモデル（LICENSE・README・SOURCE.txt も同じ場所にある）。 */
const PARA_MODELS = 'https://pub-753b4bcb636d45bfad234cefc4414031.r2.dev/models/voice-wake/reazonspeech-k2-v2-2024-08-01';

/** 置き場の中のファイルを、Para Code の配布の置き場から 1 つずつ落とす元。 */
function paraModel(path: string): IParadisModelSource {
	const pinned = PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED.find(file => file.path === path)!;
	return { url: `${PARA_MODELS}/${path.split('/').pop()}`, size: pinned.size, sha256: pinned.sha256, path };
}

/** 落とす元。 */
export const PARADIS_VOICE_AGENT_MODEL_SOURCES: readonly IParadisModelSource[] = [
	paraModel('reazonspeech/encoder-epoch-99-avg-1.int8.onnx'),
	paraModel('reazonspeech/decoder-epoch-99-avg-1.onnx'),
	paraModel('reazonspeech/joiner-epoch-99-avg-1.int8.onnx'),
	paraModel('reazonspeech/tokens.txt'),
	{ url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`, size: 28_281_165, sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b', path: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx' },
	{ url: `${RELEASES}/asr-models/silero_vad.onnx`, size: 643_854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', path: 'silero_vad.onnx' },
];

/** 落とす量の合計（バイト）。窓が落とす前に知らせる。 */
export const PARADIS_VOICE_AGENT_MODEL_DOWNLOAD_BYTES = PARADIS_VOICE_AGENT_MODEL_SOURCES.reduce((sum, source) => sum + source.size, 0);
