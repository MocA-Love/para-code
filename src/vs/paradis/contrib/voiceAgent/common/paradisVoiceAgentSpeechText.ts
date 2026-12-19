/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 返事の文字を読み上げに回す単位に切る・声にしない記号を落とす（試作の takeSegments・speakable と同じ）。

const SENTENCE_END = /[。！？!?\n]/;
/** 返事の最初だけ、読点でも切って最初の音を早く出す。 */
const FIRST_COMMA = /[、，,]/;

/** 文の区切り（。！？と改行）と、8 文字以上続いた後の読点で切り出す。force なら残りも出す。 */
export function paradisTakeSpeechSegments(buffer: string, force: boolean): { readonly segments: string[]; readonly rest: string } {
	const segments: string[] = [];
	let rest = buffer;
	for (; ;) {
		const end = rest.search(SENTENCE_END);
		if (end >= 0) {
			const segment = rest.slice(0, end + 1).trim();
			rest = rest.slice(end + 1);
			if (segment) {
				segments.push(segment);
			}
			continue;
		}
		const comma = rest.indexOf('、');
		if (comma >= 8) {
			segments.push(rest.slice(0, comma + 1).trim());
			rest = rest.slice(comma + 1);
			continue;
		}
		break;
	}
	if (force && rest.trim()) {
		segments.push(rest.trim());
		rest = '';
	}
	return { segments, rest };
}

/** 返事の最初の読点までを先に出せるなら、その長さ（読点を含む）。出さないなら -1。 */
export function paradisFirstSpeechCut(buffer: string): number {
	const comma = buffer.search(FIRST_COMMA);
	return comma >= 3 && buffer.slice(0, comma).search(SENTENCE_END) < 0 ? comma + 1 : -1;
}

/**
 * 読み上げる前に、声にしない記号を取り除く（モデルが箇条書きや Markdown を書いたとき用）。
 * 行頭の箇条書き・番号・見出し・引用、強調・コード・表の記号、名前の中のハイフンとアンダースコア、行末のコロン。
 * 読むもの（文字か数字）が残らなければ空文字。
 */
export function paradisSpeakable(segment: string): string {
	const text = segment
		.replace(/^\s*(?:[-*+•・]|\d+[.)]|#{1,6}|>)\s*/u, '')
		.replace(/(\*\*|__|`+|~~)/g, '')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\s*\|\s*/g, '、')
		.replace(/([A-Za-z0-9])[-_]+(?=[A-Za-z0-9])/g, '$1 ')
		.replace(/\s*[:：]\s*(?=$|\s)/g, '、')
		.replace(/[*#]/g, '')
		.replace(/、\s+/g, '、')
		.replace(/^[、\s]+/, '')
		.replace(/、{2,}/g, '、')
		.trim();
	return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

/** 返事を流し込む順に読み上げの単位へ分ける（1 つの返事に 1 つ）。 */
export class ParadisSpeechSegmenter {
	private buffer = '';
	private sentAny = false;

	/** 届いた文字を足し、読み上げてよい単位を返す。 */
	push(text: string): string[] {
		this.buffer += text;
		const out: string[] = [];
		if (!this.sentAny) {
			const cut = paradisFirstSpeechCut(this.buffer);
			if (cut > 0) {
				out.push(this.buffer.slice(0, cut).trim());
				this.buffer = this.buffer.slice(cut);
			}
		}
		const { segments, rest } = paradisTakeSpeechSegments(this.buffer, false);
		this.buffer = rest;
		out.push(...segments);
		return this.speakable(out);
	}

	/** 返事が終わった。残りをすべて返す。 */
	end(): string[] {
		const { segments } = paradisTakeSpeechSegments(this.buffer, true);
		this.buffer = '';
		return this.speakable(segments);
	}

	private speakable(segments: readonly string[]): string[] {
		const out = segments.map(paradisSpeakable).filter(segment => segment.length > 0);
		if (out.length) {
			this.sentAny = true;
		}
		return out;
	}
}
