/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワード（「ねえパラ」）と声の登録（話者の確かめ）の判定。すべて手元で動かし、音は外へ送らない。
// - ウェイクワード: 声の区間ごとに日本語の書き起こし（ReazonSpeech の zipformer）をし、ローマ字に寄せた文字列に
//   候補の書き方がそのまま入っているかを見る
// - 声の比較: CAM++ の埋め込みのコサイン類似度
// 試作（音声会話の試作の wake.mjs）で実測して決めた判定を、そのまま移したもの。ここは副作用の無い関数だけ。
//
// 試作の実測（2026-12-20）: 「ねえパラ」 8/12 で反応（Kyoko の声は 4/4）、似た言葉 55 回で誤反応 0、話し終わりから
// 279〜316 ms。声の比較はしきい値 0.50 で、本人 15/15 を受け、他人 32/32 を退けた（本人 0.57〜0.84、他人 0.04〜0.45）。

/** ウェイクワードの候補。 */
export type ParadisVoiceAgentWakePhrase = 'neepara' | 'heypara' | 'parachan';
export const PARADIS_VOICE_AGENT_WAKE_PHRASES: readonly ParadisVoiceAgentWakePhrase[] = ['neepara', 'heypara', 'parachan'];
export const PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT: ParadisVoiceAgentWakePhrase = 'neepara';

/** 表示名と、比べるローマ字の書き方（書き方の揺れはここに足す）。 */
export const PARADIS_VOICE_AGENT_WAKE_WORDS: Readonly<Record<ParadisVoiceAgentWakePhrase, { readonly label: string; readonly keys: readonly string[] }>> = {
	neepara: { label: 'ねえパラ', keys: ['nepara', 'nipara'] },
	heypara: { label: 'ヘイ、パラ', keys: ['hepara'] },
	parachan: { label: 'パラちゃん', keys: ['parach'] },
};

/** 声の比較で本人とみなすコサイン類似度の下限。 */
export const PARADIS_VOICE_AGENT_SPEAKER_THRESHOLD = 0.5;

const KANA: Readonly<Record<string, string>> = {
	あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o', か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko', が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
	さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so', ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo', た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
	だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do', な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no', は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
	ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo', ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po', ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
	や: 'ya', ゆ: 'yu', よ: 'yo', ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro', わ: 'wa', を: 'o', ん: 'n', ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', っ: '', ー: '', ゔ: 'bu',
};

/** 書き起こしを、比べやすいローマ字に寄せる（カナ→ローマ字、英字は小文字、b→p・l→r・v→b、長音と同じ母音の続きを 1 つに）。 */
export function paradisVoiceAgentWakeKey(text: string): string {
	// 正規表現の中の日本語は \uXXXX で書く（デスクトップの workbench の起動バンドルを 1 バイト文字に保つ決まり。build/next/bundle.ts）。
	// 読み: const hira = text.normalize('NFKC').replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
	const hira = text.normalize('NFKC').replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
	let romaji = '';
	for (const ch of hira) {
		romaji += KANA[ch] ?? (/[a-zA-Z]/.test(ch) ? ch.toLowerCase() : '');
	}
	// 拗音（ちゃ・しゅ など）: i + ya/yu/yo を 1 つの音に
	romaji = romaji.replace(/(sh|ch|j)iy([auo])/g, '$1$2').replace(/([kgnhpbmr])iy([auo])/g, '$1y$2');
	return romaji.replace(/ay|ey|ei/g, 'e').replace(/b/g, 'p').replace(/l/g, 'r').replace(/v/g, 'b').replace(/([aeiou])\1+/g, '$1').replace(/([^aeiou])\1+/g, '$1');
}

/**
 * 書き起こしにウェイクワードが入っているか。候補の書き方のどれかがそのまま入っていれば反応する。
 * 1 文字違いまで許すと「ねえパパ」「ネパール」「ヘイ、パパ」にも反応したため、違いは許さない。
 */
export function paradisVoiceAgentMatchWake(text: string, phrase: ParadisVoiceAgentWakePhrase): boolean {
	const key = paradisVoiceAgentWakeKey(text);
	const word = PARADIS_VOICE_AGENT_WAKE_WORDS[phrase];
	return key.length > 0 && word !== undefined && word.keys.some(candidate => key.includes(candidate));
}

/**
 * ウェイクワードの後に続けて話した分があるか（ローマ字で 4 文字以上）。あれば、その書き起こし全体を最初の発話にする。
 * 無ければ undefined。
 */
export function paradisVoiceAgentWakeRest(text: string, phrase: ParadisVoiceAgentWakePhrase): string | undefined {
	const key = paradisVoiceAgentWakeKey(text);
	const word = PARADIS_VOICE_AGENT_WAKE_WORDS[phrase]?.keys.find(candidate => key.includes(candidate));
	if (!word) {
		return undefined;
	}
	const rest = key.slice(key.indexOf(word) + word.length);
	return rest.length >= 4 ? rest : undefined;
}

/** コサイン類似度。 */
export function paradisVoiceAgentCosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let dot = 0;
	let normA = 0;
	let normB = 0;
	const length = Math.min(a.length, b.length);
	for (let index = 0; index < length; index++) {
		dot += a[index] * b[index];
		normA += a[index] * a[index];
		normB += b[index] * b[index];
	}
	return dot / (Math.sqrt(normA * normB) || 1);
}

/** 登録した声（埋め込みの数値だけ。音そのものは残さない）。 */
export interface IParadisVoiceAgentVoiceprint {
	readonly version: 1;
	readonly model: string;
	readonly embedding: readonly number[];
	/** 登録に使った声の区間の数と長さ（秒）。 */
	readonly segments: number;
	readonly seconds: number;
	readonly savedAt: string;
}

/** 登録に要る声の長さ（秒）。試作と同じ。 */
export const PARADIS_VOICE_AGENT_ENROLL_MIN_SECONDS = 6;

/** 声の区間ごとの埋め込みを平均して、登録する声にする（試作と同じく、そのままの平均）。足りなければ undefined。 */
export function paradisVoiceAgentVoiceprint(embeddings: readonly ArrayLike<number>[], seconds: number, model: string, now: Date): IParadisVoiceAgentVoiceprint | undefined {
	if (embeddings.length === 0 || seconds < PARADIS_VOICE_AGENT_ENROLL_MIN_SECONDS) {
		return undefined;
	}
	const dim = embeddings[0].length;
	const mean = new Array<number>(dim).fill(0);
	for (const embedding of embeddings) {
		for (let index = 0; index < dim; index++) {
			mean[index] += embedding[index] / embeddings.length;
		}
	}
	return {
		version: 1,
		model,
		embedding: mean.map(value => Math.round(value * 1e5) / 1e5),
		segments: embeddings.length,
		seconds: Math.round(seconds * 10) / 10,
		savedAt: now.toISOString(),
	};
}

/** 声の区間が登録した声か。 */
export function paradisVoiceAgentSameSpeaker(voiceprint: IParadisVoiceAgentVoiceprint, embedding: ArrayLike<number>): { readonly same: boolean; readonly score: number } {
	const score = paradisVoiceAgentCosine(voiceprint.embedding, embedding);
	return { same: score >= PARADIS_VOICE_AGENT_SPEAKER_THRESHOLD, score: Math.round(score * 1000) / 1000 };
}

/** 保存した声を読む。形が違えば undefined。 */
export function paradisVoiceAgentParseVoiceprint(raw: string): IParadisVoiceAgentVoiceprint | undefined {
	try {
		const value = JSON.parse(raw) as Partial<IParadisVoiceAgentVoiceprint>;
		return value && value.version === 1 && typeof value.model === 'string' && Array.isArray(value.embedding) && value.embedding.length > 0 && value.embedding.every(item => typeof item === 'number' && Number.isFinite(item))
			? value as IParadisVoiceAgentVoiceprint
			: undefined;
	} catch {
		return undefined;
	}
}
