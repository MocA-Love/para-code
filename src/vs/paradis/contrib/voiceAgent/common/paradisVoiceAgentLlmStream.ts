/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 文字の LLM の返事を流しながら受けるための、副作用の無い部品。
// - ParadisSseReader: Server-Sent Events を区切る（断片の境目で文字・行が割れても崩れない。\r\n も受ける）
// - ParadisAnthropicStreamAccumulator: Messages API のストリーミングの知らせから、ストリーミングでない返事と同じ形の
//   メッセージを組み立て直す（道具を呼んだ回の返事は、考えた跡ごとそのまま次の要求へ戻すため。形は Anthropic の
//   SDK の MessageStream の組み立て方に合わせた）
// - ParadisVoiceAgentSpeechGate: 流れてきた文字のうち、どこを今読むかを決める（試作の runLlm と同じ順）

/** SSE の 1 件。 */
export interface IParadisSseEvent {
	readonly event: string | undefined;
	readonly data: string;
}

export class ParadisSseReader {
	private buffer = '';
	private pendingCr = '';

	/** 文字の断片を足し、区切りまで届いた分を返す。 */
	push(chunk: string): IParadisSseEvent[] {
		// 断片の終わりの \r は、次の断片が \n で始まる（\r\n が割れた）かもしれないので、次の断片が来るまで残す
		let text = this.pendingCr + chunk;
		this.pendingCr = '';
		if (text.endsWith('\r')) {
			this.pendingCr = '\r';
			text = text.slice(0, -1);
		}
		this.buffer = (this.buffer + text).replace(/\r\n?/g, '\n');
		const events: IParadisSseEvent[] = [];
		let index: number;
		while ((index = this.buffer.indexOf('\n\n')) >= 0) {
			const block = this.buffer.slice(0, index);
			this.buffer = this.buffer.slice(index + 2);
			let event: string | undefined;
			const data: string[] = [];
			for (const line of block.split('\n')) {
				if (line.startsWith('event:')) {
					event = line.slice(6).trim();
				} else if (line.startsWith('data:')) {
					data.push(line.slice(5).replace(/^ /, ''));
				}
			}
			if (data.length) {
				events.push({ event, data: data.join('\n') });
			}
		}
		return events;
	}
}

/** 組み立てた結果。`message` は、ストリーミングでない応答の本文と同じ形。 */
export type ParadisLlmStreamResult =
	| { readonly kind: 'message'; readonly message: object }
	| { readonly kind: 'error'; readonly body: string }
	/** 終わりの知らせ（message_stop）が来ないまま切れた */
	| { readonly kind: 'incomplete' };

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

/**
 * 文字からトークン数を見積もる（途中で止めて、会社の数が取れないとき）。日本語などは 1 文字 1 トークン、英数字は
 * 4 文字で 1 トークンとして、少なめにならないよう切り上げる。
 */
export function paradisEstimateTokens(text: string): number {
	let ascii = 0;
	let other = 0;
	for (const char of text) {
		if (char.charCodeAt(0) < 0x80) {
			ascii++;
		} else {
			other++;
		}
	}
	return other + Math.ceil(ascii / 4);
}

/** 途中までのトークン数（止めた返事の費用に使う）。 */
export interface IParadisLlmUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
}

/** 流れてきた文字と道具の始まりを知らせる口。 */
export interface IParadisLlmStreamListener {
	text(delta: string): void;
	toolStart(): void;
}

/** 会社ごとの組み立て直し。 */
export interface IParadisLlmStreamAccumulator {
	accept(event: IParadisSseEvent): void;
	/** 組み立てた本文（流さずに受けたときと同じ形）。 */
	result(): ParadisLlmStreamResult;
	/** ここまでのトークン数（止めた返事の費用に使う）。 */
	usageSoFar(): IParadisLlmUsage;
}

export class ParadisAnthropicStreamAccumulator implements IParadisLlmStreamAccumulator {
	private message: Json | undefined;
	private content: Json[] = [];
	/** 道具の入力の JSON の断片（ブロックの番号ごと） */
	private readonly inputJson = new Map<number, string>();
	private error: string | undefined;
	private stopped = false;
	/** 受けた出力の文字（文字・考えた跡・道具の入力。会社の数が来ていないときの見積もりに使う） */
	private outputText = '';
	private outputCounted = false;

	constructor(private readonly listener: IParadisLlmStreamListener) { }

	/** SSE の 1 件を受ける。 */
	accept(event: IParadisSseEvent): void {
		let data: Json | undefined;
		try {
			data = asRecord(JSON.parse(event.data));
		} catch {
			return;
		}
		if (!data) {
			return;
		}
		switch (data.type) {
			case 'error':
				this.error = event.data;
				return;
			case 'message_start': {
				const message = asRecord(data.message);
				if (message) {
					this.message = { ...message, usage: { ...asRecord(message.usage) } };
					this.content = [];
				}
				return;
			}
			case 'content_block_start': {
				const block = asRecord(data.content_block);
				if (block) {
					this.content.push({ ...block });
					if (block.type === 'tool_use' || block.type === 'server_tool_use') {
						this.listener.toolStart();
					}
				}
				return;
			}
			case 'content_block_delta': {
				const index = typeof data.index === 'number' ? data.index : -1;
				const block = this.content[index];
				const delta = asRecord(data.delta);
				if (!block || !delta) {
					return;
				}
				switch (delta.type) {
					case 'text_delta':
						if (block.type === 'text' && typeof delta.text === 'string') {
							this.outputText += delta.text;
							block.text = `${typeof block.text === 'string' ? block.text : ''}${delta.text}`;
							this.listener.text(delta.text);
						}
						return;
					case 'citations_delta':
						if (block.type === 'text') {
							block.citations = [...(Array.isArray(block.citations) ? block.citations : []), delta.citation];
						}
						return;
					case 'input_json_delta':
						if (typeof delta.partial_json === 'string') {
							this.outputText += delta.partial_json;
							this.inputJson.set(index, (this.inputJson.get(index) ?? '') + delta.partial_json);
						}
						return;
					case 'thinking_delta':
						if (block.type === 'thinking' && typeof delta.thinking === 'string') {
							this.outputText += delta.thinking;
							block.thinking = `${typeof block.thinking === 'string' ? block.thinking : ''}${delta.thinking}`;
						}
						return;
					case 'signature_delta':
						if (block.type === 'thinking' && typeof delta.signature === 'string') {
							block.signature = delta.signature;
						}
						return;
				}
				return;
			}
			case 'content_block_stop': {
				const index = typeof data.index === 'number' ? data.index : -1;
				const block = this.content[index];
				const json = this.inputJson.get(index);
				if (block && json !== undefined) {
					this.inputJson.delete(index);
					try {
						block.input = json.trim() ? JSON.parse(json) : {};
					} catch {
						block.input = {};
					}
				}
				return;
			}
			case 'message_delta': {
				const delta = asRecord(data.delta);
				const usage = asRecord(data.usage);
				if (this.message) {
					if (delta) {
						for (const key of ['stop_reason', 'stop_sequence', 'stop_details', 'container']) {
							if (delta[key] !== undefined) {
								this.message[key] = delta[key];
							}
						}
					}
					if (usage) {
						this.outputCounted ||= typeof usage.output_tokens === 'number';
						// 数は返事全体の合計（足さずに置き換える）
						const current = asRecord(this.message.usage) ?? {};
						for (const [key, value] of Object.entries(usage)) {
							if (value !== null && value !== undefined) {
								current[key] = value;
							}
						}
						this.message.usage = current;
					}
				}
				return;
			}
			case 'message_stop':
				this.stopped = true;
				return;
		}
	}

	/**
	 * ここまでのトークン数。入力は最初の message_start の数（キャッシュを含む）。出力は message_delta の数が来ていれば
	 * それを、来ていなければ受けた文字からの見積もりを使う。
	 */
	usageSoFar(): IParadisLlmUsage {
		const usage = asRecord(this.message?.usage) ?? {};
		const count = (key: string) => typeof usage[key] === 'number' && (usage[key] as number) > 0 ? usage[key] as number : 0;
		return {
			inputTokens: count('input_tokens') + count('cache_creation_input_tokens') + count('cache_read_input_tokens'),
			outputTokens: this.outputCounted ? count('output_tokens') : Math.max(count('output_tokens'), paradisEstimateTokens(this.outputText)),
		};
	}

	result(): ParadisLlmStreamResult {
		if (this.error !== undefined) {
			return { kind: 'error', body: this.error };
		}
		if (!this.message || !this.stopped) {
			return { kind: 'incomplete' };
		}
		return { kind: 'message', message: { ...this.message, content: this.content } };
	}
}

function parse(event: IParadisSseEvent): Json | undefined {
	try {
		return asRecord(JSON.parse(event.data));
	} catch {
		return undefined;
	}
}

function count(record: Json | undefined, key: string): number {
	const value = record?.[key];
	return typeof value === 'number' && value > 0 ? value : 0;
}

/**
 * Gemini（streamGenerateContent?alt=sse）。1 件ずつが GenerateContentResponse の断片で、parts を順に足す
 * （thoughtSignature を持つ部品もそのまま残す。道具を呼んだ回の返事は、そのまま次の要求へ戻すため）。
 * 使用量は、来た中で最後の usageMetadata（返事全体の数）を使う。
 */
export class ParadisGeminiStreamAccumulator implements IParadisLlmStreamAccumulator {
	private readonly parts: Json[] = [];
	private usage: Json | undefined;
	private finishReason: unknown;
	private promptFeedback: unknown;
	private error: string | undefined;
	private received = false;
	private outputText = '';

	/** `requestBody` は、数が来ないまま止めたときの入力の見積もりに使う。 */
	constructor(private readonly listener: IParadisLlmStreamListener, private readonly requestBody: string) { }

	accept(event: IParadisSseEvent): void {
		const data = parse(event);
		if (!data) {
			return;
		}
		if (data.error !== undefined) {
			this.error = event.data;
			return;
		}
		this.received = true;
		const usage = asRecord(data.usageMetadata);
		if (usage) {
			this.usage = usage;
		}
		if (data.promptFeedback !== undefined) {
			this.promptFeedback = data.promptFeedback;
		}
		const candidate = asRecord(Array.isArray(data.candidates) ? data.candidates[0] : undefined);
		if (candidate?.finishReason !== undefined) {
			this.finishReason = candidate.finishReason;
		}
		const parts = asRecord(candidate?.content)?.parts;
		for (const item of Array.isArray(parts) ? parts : []) {
			const part = asRecord(item);
			if (!part) {
				continue;
			}
			// 文字の無い部品は、署名を持つときだけ残す
			if (typeof part.text === 'string' && !part.text && part.thoughtSignature === undefined && part.functionCall === undefined) {
				continue;
			}
			this.parts.push({ ...part });
			if (part.functionCall !== undefined) {
				this.listener.toolStart();
			} else if (typeof part.text === 'string' && part.thought !== true) {
				this.outputText += part.text;
				this.listener.text(part.text);
			}
		}
	}

	result(): ParadisLlmStreamResult {
		if (this.error !== undefined) {
			return { kind: 'error', body: this.error };
		}
		if (!this.received) {
			return { kind: 'incomplete' };
		}
		return {
			kind: 'message', message: {
				candidates: [{ content: { role: 'model', parts: this.parts }, ...(this.finishReason !== undefined ? { finishReason: this.finishReason } : {}) }],
				...(this.usage ? { usageMetadata: this.usage } : {}),
				...(this.promptFeedback !== undefined ? { promptFeedback: this.promptFeedback } : {}),
			},
		};
	}

	usageSoFar(): IParadisLlmUsage {
		const output = count(this.usage, 'candidatesTokenCount') + count(this.usage, 'thoughtsTokenCount');
		return {
			inputTokens: count(this.usage, 'promptTokenCount') || paradisEstimateTokens(this.requestBody),
			outputTokens: Math.max(output, paradisEstimateTokens(this.outputText)),
		};
	}
}

/**
 * OpenAI（Responses API の stream: true）。文字は response.output_text.delta、道具の始まりは
 * response.output_item.added（function_call）で知らせる。終わりの response.completed に返事全体が入っているので、
 * それをそのまま本文にする。
 */
export class ParadisOpenAiStreamAccumulator implements IParadisLlmStreamAccumulator {
	private response: Json | undefined;
	private error: string | undefined;
	private outputText = '';
	private outputJson = '';

	constructor(private readonly listener: IParadisLlmStreamListener, private readonly requestBody: string) { }

	accept(event: IParadisSseEvent): void {
		const data = parse(event);
		if (!data) {
			return;
		}
		switch (data.type) {
			case 'response.output_text.delta':
				if (typeof data.delta === 'string') {
					this.outputText += data.delta;
					this.listener.text(data.delta);
				}
				return;
			case 'response.function_call_arguments.delta':
				if (typeof data.delta === 'string') {
					this.outputJson += data.delta;
				}
				return;
			case 'response.output_item.added':
				if (asRecord(data.item)?.type === 'function_call') {
					this.listener.toolStart();
				}
				return;
			case 'response.completed':
			case 'response.incomplete': {
				const response = asRecord(data.response);
				if (response) {
					this.response = response;
				}
				return;
			}
			case 'response.failed':
			case 'error':
				this.error = event.data;
				return;
		}
	}

	result(): ParadisLlmStreamResult {
		if (this.error !== undefined) {
			return { kind: 'error', body: this.error };
		}
		return this.response ? { kind: 'message', message: this.response } : { kind: 'incomplete' };
	}

	usageSoFar(): IParadisLlmUsage {
		const usage = asRecord(this.response?.usage);
		return {
			inputTokens: count(usage, 'input_tokens') || paradisEstimateTokens(this.requestBody),
			outputTokens: Math.max(count(usage, 'output_tokens'), paradisEstimateTokens(this.outputText + this.outputJson)),
		};
	}
}

/** 道具の前の説明を見分けるために溜める文字数（これを超えたら、道具を呼ばない返事とみなして読む）。 */
const PREFACE_HOLD_CHARS = 60;
/** 返事の最初の 1 文がこれより短ければ、すぐ読む（道具の前のひと言）。 */
const PREFACE_MAX_CHARS = 24;
// 読み: /[。！？!?\n]/
const SENTENCE_END = /[\u3002\uff01\uff1f!?\n]/;

/**
 * 流れてきた返事の文字のうち、どこを今読むかを決める（試作の runLlm と同じ順）。
 * - 返事の最初の 1 文が短ければすぐ読む（道具の前のひと言か、短い答え）
 * - その後の文字は溜め、道具の呼び出しが来たら捨てる（道具の前に数や中身を言って、後でもう一度言うのを防ぐ）
 * - 溜めた文字が長くなったら、道具を呼ばない本当の返事とみなして読む
 * - 道具を呼ばずに終わったら、溜めた分を読む
 * 1 回の返事（道具を挟んで何往復しても）で 1 つ作り、往復ごとに startRound を呼ぶ。
 */
export class ParadisVoiceAgentSpeechGate {
	private held = '';
	private released = false;
	private freeSentence = true;
	/** 読んだ文字（返事全体） */
	private spokenText = '';

	constructor(private readonly say: (text: string) => void) { }

	get spoken(): string {
		return this.spokenText;
	}

	/** 次の往復を始める（前の往復の溜めは捨ててある）。 */
	startRound(): void {
		this.held = '';
		this.released = false;
	}

	text(delta: string): void {
		if (this.released) {
			this.emit(delta);
			return;
		}
		this.held += delta;
		if (this.freeSentence) {
			const end = this.held.search(SENTENCE_END);
			if (end >= 0 && end < PREFACE_MAX_CHARS) {
				this.emit(this.held.slice(0, end + 1));
				this.held = this.held.slice(end + 1);
				this.freeSentence = false;
			} else if (end >= 0 || this.held.length >= PREFACE_MAX_CHARS) {
				this.freeSentence = false;
			}
		}
		if (this.held.length > PREFACE_HOLD_CHARS) {
			this.release();
		}
	}

	/** 道具の呼び出しが始まった。溜めた分は読まずに捨てる。捨てた文字数を返す。 */
	toolStart(): number {
		this.freeSentence = false;
		if (this.released) {
			return 0;
		}
		const dropped = this.held.length;
		this.held = '';
		return dropped;
	}

	/** 道具を呼ばずに往復が終わった（本当の返事）。溜めた分を読む。 */
	release(): void {
		if (this.released) {
			return;
		}
		this.released = true;
		if (this.held) {
			const held = this.held;
			this.held = '';
			this.emit(held);
		}
	}

	private emit(text: string): void {
		if (!text) {
			return;
		}
		this.spokenText += text;
		this.say(text);
	}
}
