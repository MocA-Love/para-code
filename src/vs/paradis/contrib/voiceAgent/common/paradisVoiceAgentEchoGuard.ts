/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// スピーカー対策の補助（自分の読み上げがマイクに回り込んだのを、利用者の声と取り違えないための判定）。
// 回り込みの大半は補助プログラムの Voice Processing I/O が消す。ここは、それでも残った分を文字と音量で見分ける。
// 試作（音声会話の試作の echoGuard.mjs）で実際の会話に合わせて直した判定を、そのまま移したもの。

/** 比べるための正規化: 空白・句読点・記号を落とし、カタカナをひらがなに寄せる。 */
export function paradisNormalizeJa(text: string): string {
	return text
		.normalize('NFKC')
		// 正規表現の中の日本語は \uXXXX で書く（デスクトップの workbench の起動バンドルを 1 バイト文字に保つ決まり。build/next/bundle.ts）。
		// 読み: .replace(/[\s、。，．・！？!?「」『』（）()\[\]【】…ー〜~,.:;'"`-]/g, '')
		.replace(/[\s\u3001\u3002\uff0c\uff0e\u30fb\uff01\uff1f!?\u300c\u300d\u300e\u300f\uff08\uff09()\[\]\u3010\u3011\u2026\u30fc\u301c~,.:;'"`-]/g, '')
		// 読み: .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
		.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
		.toLowerCase();
}

function bigrams(text: string): Set<string> {
	const out = new Set<string>();
	for (let index = 0; index + 1 < text.length; index++) {
		out.add(text.slice(index, index + 2));
	}
	return out;
}

/** 聞き取った文字のうち、読み上げでは説明できない 2 文字の組の数（回り込みに重ねて利用者が話した分の目安）。 */
export function paradisNovelBigrams(heard: string, spoken: string): number {
	const spokenPairs = bigrams(paradisNormalizeJa(spoken));
	let count = 0;
	for (const pair of bigrams(paradisNormalizeJa(heard))) {
		if (!spokenPairs.has(pair)) {
			count++;
		}
	}
	return count;
}

/** 聞き取りの 2 文字の組のうち、読み上げの中にあるものが ratio 以上か（短い聞き取りは含まれていれば回り込み）。 */
export function paradisLooksLikeEcho(heard: string, spoken: string, ratio = 0.6): boolean {
	const h = paradisNormalizeJa(heard);
	const sp = paradisNormalizeJa(spoken);
	if (!h || !sp) {
		return false;
	}
	if (h.length <= 2 || sp.includes(h)) {
		return sp.includes(h);
	}
	const spokenPairs = bigrams(sp);
	const heardPairs = bigrams(h);
	let hit = 0;
	for (const pair of heardPairs) {
		if (spokenPairs.has(pair)) {
			hit++;
		}
	}
	return hit / heardPairs.size >= ratio;
}

/**
 * - 'echo': 読み上げの文字で説明できる（回り込みだけ）
 * - 'unsure': 読み上げで説明できない組が少しある（回り込みの聞き違いか、重ねて話し始めたところ）。マイクの音量で決める
 * - 'speech': 説明できない組が十分ある（利用者が話した。回り込みに重ねて話した場合も含む）
 */
export type ParadisHeardKind = 'echo' | 'unsure' | 'speech';

export function paradisClassifyHeard(heard: string, spoken: string, unsureMin = 4, speechMin = 7): ParadisHeardKind {
	const h = paradisNormalizeJa(heard);
	if (!h) {
		return 'echo';
	}
	if (h.length <= 2) {
		return paradisNormalizeJa(spoken).includes(h) ? 'echo' : 'unsure';
	}
	const novel = paradisNovelBigrams(heard, spoken);
	if (novel >= speechMin) {
		return 'speech';
	}
	if (!paradisLooksLikeEcho(heard, spoken, 0.5)) {
		// ほとんどが読み上げに無い文字（ただし短すぎるものは音量で決める）
		return novel >= 3 ? 'speech' : 'unsure';
	}
	return novel >= unsureMin ? 'unsure' : 'echo';
}

// 読み: const BACKCHANNEL = /^(うん|ううん|はい|ええ|ああ|おお|そう|そうか|そうね|なるほど|へえ|ふうん|ふーん|うんうん|はいはい|えっと|あの|まあ|ん)+$/;
const BACKCHANNEL = /^(\u3046\u3093|\u3046\u3046\u3093|\u306f\u3044|\u3048\u3048|\u3042\u3042|\u304a\u304a|\u305d\u3046|\u305d\u3046\u304b|\u305d\u3046\u306d|\u306a\u308b\u307b\u3069|\u3078\u3048|\u3075\u3046\u3093|\u3075\u30fc\u3093|\u3046\u3093\u3046\u3093|\u306f\u3044\u306f\u3044|\u3048\u3063\u3068|\u3042\u306e|\u307e\u3042|\u3093)+$/;

/** 相づち（読み上げを止めるほどではない短い声）か。 */
export function paradisIsBackchannel(text: string): boolean {
	return BACKCHANNEL.test(paradisNormalizeJa(text));
}

interface IPlayedAudio {
	readonly from: number;
	to: number;
	readonly rms: number;
}

/** 読み上げた文字と鳴らした音の大きさを、時刻つきで少しだけ覚えておく。 */
export class ParadisPlaybackLog {
	private readonly text: { readonly at: number; readonly value: string }[] = [];
	private audio: IPlayedAudio[] = [];
	/** 鳴らし終わる見込みの時刻。 */
	lastPlayEnd = 0;

	/** 文字は返事が届いた時刻で覚えるが、鳴るのはずっと後のことがあるので長めに持つ。 */
	constructor(private readonly keepMs = 30_000) { }

	addText(value: string, now: number): void {
		this.text.push({ at: now, value });
		this.trim(now);
	}

	/** from〜to の間に、この RMS の音を鳴らす見込み。 */
	addAudio(from: number, to: number, rms: number, now: number): void {
		this.audio.push({ from, to, rms });
		this.lastPlayEnd = Math.max(this.lastPlayEnd, to);
		this.trim(now);
	}

	/** 割り込みで再生を止めたとき。鳴らすはずだった残りの時刻表を、止めた時刻で打ち切る。 */
	stopAt(now: number): void {
		for (const item of this.audio) {
			item.to = Math.min(item.to, now);
		}
		this.lastPlayEnd = Math.min(this.lastPlayEnd, now);
	}

	recentText(now: number): string {
		this.trim(now);
		return this.text.map(item => item.value).join('');
	}

	/** at の前後 windowMs に鳴らしていた音の、いちばん大きい RMS。 */
	rmsAround(at: number, windowMs = 400): number {
		let max = 0;
		for (const item of this.audio) {
			if (item.to >= at - windowMs && item.from <= at + windowMs) {
				max = Math.max(max, item.rms);
			}
		}
		return max;
	}

	private trim(now: number): void {
		const cut = now - this.keepMs;
		while (this.text.length && this.text[0].at < cut) {
			this.text.shift();
		}
		this.audio = this.audio.filter(item => item.to >= cut);
	}
}

/** 回り込みの強さ（マイクの RMS ÷ 鳴らしている音の RMS）を、読み上げ中に測り続ける。 */
export class ParadisEchoCoupling {
	private readonly ratios: number[] = [];

	constructor(private readonly size = 150) { }

	add(micRms: number, playRms: number): void {
		if (playRms > 1000) {
			this.ratios.push(micRms / playRms);
			if (this.ratios.length > this.size) {
				this.ratios.shift();
			}
		}
	}

	/**
	 * 回り込みの強さの目安（上から 1 割の値）。読み上げの中の無音の間は比が 0 に近くなるので、中央値ではなく高めの値を使う。
	 * まだ測れていなければ undefined。
	 */
	estimate(): number | undefined {
		if (this.ratios.length < 25) {
			return undefined;
		}
		const sorted = [...this.ratios].sort((a, b) => a - b);
		return sorted[Math.floor(sorted.length * 0.9)];
	}
}
