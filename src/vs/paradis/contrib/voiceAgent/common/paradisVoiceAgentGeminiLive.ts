/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Gemini Live（BidiGenerateContent の WebSocket）の要求の組み立てと、届いた知らせの読み方。副作用の無い関数だけ。
// 形は音声会話の試作（~/para-voice-proto の server.mjs、2026-12-19〜20 に gemini-live-1 で実際に通したもの）に合わせた。
// 公式の文書（2026-12-21 に確認）: モデルは gemini-live-1、入力は 16 kHz の PCM16（audio/pcm;rate=16000）、出力は 24 kHz の PCM16、
// 道具の呼び出し・入出力の書き起こし・接続の再開（sessionResumption）・文脈の圧縮（slidingWindow）に対応。
// 料金は公式のモデルのページ（2026-12-21）の有料の段の値。

/** 使うモデル。 */
export const PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL = 'gemini-live-1';
export const PARADIS_VOICE_AGENT_GEMINI_LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
/** 話し終わりとみなす無音の長さ（試作と同じ）。 */
const SILENCE_MS = 500;

/** 100 万トークンあたり（米ドル）。公式のモデルのページの値（2026-12-21）。思考は文字の出力の単価で数える。 */
export const PARADIS_VOICE_AGENT_GEMINI_LIVE_USD_PER_MTOK = { audioIn: 3.0, textIn: 0.75, audioOut: 12.0, textOut: 4.5 } as const;

/** Gemini Live に渡す道具。 */
export interface IParadisVoiceAgentLiveFunction {
	readonly name: string;
	readonly description: string;
	/** JSON Schema（MCP の inputSchema のまま） */
	readonly parameters: object;
}

/** 1 回の usageMetadata のトークン数。試作の記録（48 回分）では回ごとの値で、足し上げると費用になる。 */
export interface IParadisVoiceAgentLiveUsage {
	readonly audioIn: number;
	readonly textIn: number;
	readonly audioOut: number;
	/** 文字の出力と思考 */
	readonly textOut: number;
}

export function paradisVoiceAgentLiveCostUsd(usage: IParadisVoiceAgentLiveUsage): number {
	const price = PARADIS_VOICE_AGENT_GEMINI_LIVE_USD_PER_MTOK;
	return (usage.audioIn * price.audioIn + usage.textIn * price.textIn + usage.audioOut * price.audioOut + usage.textOut * price.textOut) / 1e6;
}

/** 聞き取りの言語（Scribe の言語コード `ja` など）を Gemini の BCP-47 に直す。知らない言語は渡さない（自動）。 */
export function paradisVoiceAgentLiveLanguage(language: string): string | undefined {
	switch (language) {
		case 'ja': return 'ja-JP';
		case 'en': return 'en-US';
		default: return undefined;
	}
}

export interface IParadisVoiceAgentLiveSetupOptions {
	readonly model: string;
	readonly system: string;
	readonly functions: readonly IParadisVoiceAgentLiveFunction[];
	readonly language: string;
	/** 前の接続の続きから始める（接続し直すとき） */
	readonly resumeHandle?: string;
}

/** Gemini の `parameters`（OpenAPI の Schema の一部）が受け取る項目。ほかの項目（`$schema`・`additionalProperties` など）は落とす。 */
const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'anyOf', 'title', 'default', 'minProperties', 'maxProperties']);

/**
 * MCP の inputSchema（JSON Schema）を、Gemini の `parameters` で受け取れる形にする。試作（gemini-live-1）で通したのは
 * `parameters` だけなので、こちらに合わせる。
 * - 知らない項目は落とす
 * - `type: ['string', 'null']` は `type: 'string'` と `nullable: true` にする
 * - `const` は `enum` の 1 つにする、`oneOf` は `anyOf` にする
 * - `required` は `properties` にある名前だけ残す
 */
export function paradisVoiceAgentLiveSchema(schema: unknown): object {
	const source = asObject(schema);
	if (!source) {
		return { type: 'object' };
	}
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(source)) {
		if (key === 'const') {
			out.enum = [value];
		} else if (key === 'oneOf') {
			out.anyOf = value;
		} else if (SCHEMA_KEYS.has(key)) {
			out[key] = value;
		}
	}
	if (Array.isArray(out.type)) {
		const types = out.type.filter(type => type !== 'null');
		if (types.length !== out.type.length) {
			out.nullable = true;
		}
		if (types.length === 1) {
			out.type = types[0];
		} else {
			delete out.type;
		}
	}
	const properties = asObject(out.properties);
	if (properties) {
		const converted: Record<string, unknown> = {};
		for (const [name, value] of Object.entries(properties)) {
			converted[name] = paradisVoiceAgentLiveSchema(value);
		}
		out.properties = converted;
	} else {
		delete out.properties;
	}
	if (Array.isArray(out.required)) {
		const names = properties ? Object.keys(properties) : [];
		const required = out.required.filter((name): name is string => typeof name === 'string' && names.includes(name));
		if (required.length) {
			out.required = required;
		} else {
			delete out.required;
		}
	} else {
		delete out.required;
	}
	if (out.items !== undefined) {
		out.items = paradisVoiceAgentLiveSchema(out.items);
	}
	if (Array.isArray(out.anyOf)) {
		out.anyOf = out.anyOf.map(item => paradisVoiceAgentLiveSchema(item));
	}
	if (Array.isArray(out.enum)) {
		// Gemini の enum は文字だけ
		const values = out.enum.filter((value): value is string => typeof value === 'string');
		if (values.length) {
			out.enum = values;
		} else {
			delete out.enum;
		}
	}
	return out;
}

/** 接続して最初に送る setup。 */
export function paradisVoiceAgentLiveSetup(options: IParadisVoiceAgentLiveSetupOptions): object {
	const languageCode = paradisVoiceAgentLiveLanguage(options.language);
	return {
		setup: {
			model: `models/${options.model}`,
			generationConfig: { responseModalities: ['AUDIO'], speechConfig: languageCode ? { languageCode } : {} },
			systemInstruction: { parts: [{ text: options.system }] },
			...(options.functions.length ? { tools: [{ functionDeclarations: options.functions.map(fn => ({ name: fn.name, description: fn.description, parameters: paradisVoiceAgentLiveSchema(fn.parameters), behavior: 'BLOCKING' })) }] } : {}),
			realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: SILENCE_MS }, activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' },
			inputAudioTranscription: languageCode ? { languageCodes: [languageCode] } : {},
			outputAudioTranscription: {},
			sessionResumption: options.resumeHandle ? { handle: options.resumeHandle } : {},
			contextWindowCompression: { slidingWindow: {} },
		},
	};
}

/** Gemini が呼んだ道具。 */
export interface IParadisVoiceAgentLiveCall {
	readonly id: string;
	readonly name: string;
	readonly args: unknown;
}

/** 道具の結果（Gemini へ返す）。 */
export interface IParadisVoiceAgentLiveToolResponse {
	readonly id: string;
	readonly name: string;
	readonly text: string;
	readonly isError: boolean;
}

export function paradisVoiceAgentLiveToolResponse(responses: readonly IParadisVoiceAgentLiveToolResponse[]): object {
	return { toolResponse: { functionResponses: responses.map(r => ({ id: r.id, name: r.name, response: r.isError ? { error: r.text } : { output: r.text } })) } };
}

export function paradisVoiceAgentLiveText(text: string): object {
	return { realtimeInput: { text } };
}

export function paradisVoiceAgentLiveAudio(base64: string, sampleRate: number): object {
	return { realtimeInput: { audio: { data: base64, mimeType: `audio/pcm;rate=${sampleRate}` } } };
}

/** 届いた知らせ 1 つを、扱う順に並べ直したもの。 */
export type ParadisVoiceAgentLiveMessage =
	| { readonly type: 'setupComplete' }
	| { readonly type: 'resumeHandle'; readonly handle: string }
	| { readonly type: 'goAway' }
	| { readonly type: 'activityStart' }
	| { readonly type: 'activityEnd' }
	| { readonly type: 'toolCall'; readonly calls: readonly IParadisVoiceAgentLiveCall[] }
	| { readonly type: 'toolCancel'; readonly ids: readonly string[] }
	/** 利用者の声の書き起こしの途中（試作の gemini-live-1 では届いた） */
	| { readonly type: 'inputInterim'; readonly text: string }
	/** 利用者の声の書き起こし（断片。続けてつなぐ） */
	| { readonly type: 'input'; readonly text: string }
	| { readonly type: 'interrupted' }
	/** 返事の声（24 kHz の PCM16、base64） */
	| { readonly type: 'audio'; readonly data: string }
	/** 返事の書き起こし（断片） */
	| { readonly type: 'output'; readonly text: string }
	| { readonly type: 'generationComplete' }
	| { readonly type: 'turnComplete' }
	| { readonly type: 'usage'; readonly usage: IParadisVoiceAgentLiveUsage };

type Json = { readonly [key: string]: unknown };

function asObject(value: unknown): Json | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : undefined;
}

function asArray(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
	const t = asObject(value)?.text;
	return typeof t === 'string' && t.length > 0 ? t : undefined;
}

function sumModality(details: unknown, modality: string): number {
	let sum = 0;
	for (const item of asArray(details)) {
		const entry = asObject(item);
		const count = entry?.tokenCount;
		if (entry?.modality === modality && typeof count === 'number' && count > 0) {
			sum += count;
		}
	}
	return sum;
}

/** 届いた文字 1 つを読む。読めなければ空。 */
export function paradisVoiceAgentLiveParse(raw: string): ParadisVoiceAgentLiveMessage[] {
	let message: Json | undefined;
	try {
		message = asObject(JSON.parse(raw));
	} catch {
		return [];
	}
	if (!message) {
		return [];
	}
	const out: ParadisVoiceAgentLiveMessage[] = [];
	const usage = asObject(message.usageMetadata);
	if (usage) {
		const thoughts = typeof usage.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : 0;
		out.push({
			type: 'usage', usage: {
				audioIn: sumModality(usage.promptTokensDetails, 'AUDIO'),
				textIn: sumModality(usage.promptTokensDetails, 'TEXT'),
				audioOut: sumModality(usage.responseTokensDetails, 'AUDIO'),
				textOut: sumModality(usage.responseTokensDetails, 'TEXT') + thoughts,
			},
		});
	}
	if (message.setupComplete !== undefined) {
		out.push({ type: 'setupComplete' });
	}
	const handle = asObject(message.sessionResumptionUpdate)?.newHandle;
	if (typeof handle === 'string' && handle) {
		out.push({ type: 'resumeHandle', handle });
	}
	if (message.goAway !== undefined) {
		out.push({ type: 'goAway' });
	}
	const activity = asObject(message.voiceActivity)?.type;
	if (activity === 'ACTIVITY_START') {
		out.push({ type: 'activityStart' });
	} else if (activity === 'ACTIVITY_END') {
		out.push({ type: 'activityEnd' });
	}
	const toolCall = asObject(message.toolCall);
	if (toolCall) {
		const calls: IParadisVoiceAgentLiveCall[] = [];
		for (const [index, item] of asArray(toolCall.functionCalls).entries()) {
			const call = asObject(item);
			const name = call?.name;
			if (typeof name === 'string' && name) {
				const id = call?.id;
				calls.push({ id: typeof id === 'string' && id ? id : `${name}-${index}`, name, args: call?.args ?? {} });
			}
		}
		if (calls.length) {
			out.push({ type: 'toolCall', calls });
		}
	}
	const cancel = asObject(message.toolCallCancellation);
	if (cancel) {
		const ids = asArray(cancel.ids).filter((id): id is string => typeof id === 'string');
		if (ids.length) {
			out.push({ type: 'toolCancel', ids });
		}
	}
	const content = asObject(message.serverContent);
	if (content) {
		const interim = text(content.interimInputTranscription);
		if (interim) {
			out.push({ type: 'inputInterim', text: interim });
		}
		const input = text(content.inputTranscription);
		if (input) {
			out.push({ type: 'input', text: input });
		}
		if (content.interrupted === true) {
			out.push({ type: 'interrupted' });
		}
		for (const item of asArray(asObject(content.modelTurn)?.parts)) {
			const part = asObject(item);
			const data = asObject(part?.inlineData)?.data;
			if (typeof data === 'string' && data) {
				out.push({ type: 'audio', data });
			}
		}
		const output = text(content.outputTranscription);
		if (output) {
			out.push({ type: 'output', text: output });
		}
		if (content.generationComplete === true) {
			out.push({ type: 'generationComplete' });
		}
		if (content.turnComplete === true) {
			out.push({ type: 'turnComplete' });
		}
	}
	return out;
}

/**
 * 接続が閉じた理由を、失敗の種類に分ける。
 * - setup が済む前に閉じたのは、鍵・上限・つながらないのどれか（理由の文で分ける）
 * - setup が済んだ後に閉じたのは、続きから接続し直せる（120 秒何も送らなかったときの 1008 もこれ）
 */
export function paradisVoiceAgentLiveCloseFailure(code: number, reason: string, wasReady: boolean): 'invalidKey' | 'limited' | 'server' | 'network' | 'reconnect' {
	if (/api[ _-]?key|API_KEY_INVALID|permission|unauthori[sz]ed|unauthenticated/i.test(reason)) {
		return 'invalidKey';
	}
	if (/quota|exhausted|rate[ _-]?limit|billing/i.test(reason)) {
		return 'limited';
	}
	if (wasReady) {
		return 'reconnect';
	}
	return code === 1006 ? 'network' : 'server';
}
