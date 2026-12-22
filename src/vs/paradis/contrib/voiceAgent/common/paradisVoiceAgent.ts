/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェント（試験中）の設定の名前・選べる値と、API キーの確かめ方の純関数。
//
// 声でエージェントを読み・動かす機能の土台。この段では「試験の機能の入り切り」「聞き取りの作り・文字の LLM の
// 選択」「4 社の API キー」だけを持つ。聞き取り・読み上げ・道具の呼び出しは後の PR で足す。
// 設計: mock/voice/para-voice-agent-design.html（リポジトリ外の資料。Q714・Q716 で決定）。
//
// vs/* の UI に依存しない（設定の登録・キーのサービス・設定の画面の 3 か所から使い、単体テストで固定する）。

/** 試験の機能の入り切り。オフの間は、設定の画面に入り切りの 1 行だけを出し、ほかの UI を出さない。 */
export const PARADIS_VOICE_AGENT_ENABLED_SETTING = 'paradis.voiceAgent.enabled';
/** 聞き取りの作り（Gemini Live か、Scribe v3 Live ＋文字の LLM か）。 */
export const PARADIS_VOICE_AGENT_LISTENING_SETTING = 'paradis.voiceAgent.listening';
/** 文字の LLM の会社（Scribe の作りのときだけ使う）。 */
export const PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING = 'paradis.voiceAgent.llm.provider';
/** 文字の LLM のモデル。空なら会社の既定のモデル。 */
export const PARADIS_VOICE_AGENT_LLM_MODEL_SETTING = 'paradis.voiceAgent.llm.model';
/** 文字の LLM のエフォート（考える深さ）。空ならモデルの既定。 */
export const PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING = 'paradis.voiceAgent.llm.effort';
/** 読み上げを再生するときの速さ（再生の側で変える。ElevenLabs の v4 Turbo は声の速さを変えられないため）。 */
export const PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING = 'paradis.voiceAgent.playbackRate';
/** 読み上げの声（ElevenLabs の voice_id）。空なら通知の音声報告の声に従う。 */
export const PARADIS_VOICE_AGENT_VOICE_SETTING = 'paradis.voiceAgent.voiceId';
/** 押している間だけ聞く（オフなら、マイクのボタンを押してから止めるまで聞き続ける）。 */
export const PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING = 'paradis.voiceAgent.pushToTalk';
/** ウェイクワードで起きる（オンの間、声の会話はウェイクワードの待ち受けから始め、音は手元で聞く）。 */
export const PARADIS_VOICE_AGENT_WAKE_SETTING = 'paradis.voiceAgent.wakeWord.enabled';
/** ウェイクワード（ねえパラ・ヘイ、パラ・パラちゃん）。 */
export const PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING = 'paradis.voiceAgent.wakeWord.phrase';
/** 1 か月の費用の上限（米ドル）。0 なら上限なし。 */
export const PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING = 'paradis.voiceAgent.monthlyBudgetUsd';
/** ターミナルの画面の文字を LLM の会社へ送ってよいか。オフなら状態とペインの名前だけを送る。 */
export const PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING = 'paradis.voiceAgent.shareScreenText';
/** 画面の文字を送るとき、パス・トークンらしい文字を伏せるか。 */
export const PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING = 'paradis.voiceAgent.maskSecretsInScreenText';

export type ParadisVoiceAgentListening = 'live' | 'scribe';
export const PARADIS_VOICE_AGENT_LISTENING_VALUES: readonly ParadisVoiceAgentListening[] = ['scribe', 'live'];
export const PARADIS_VOICE_AGENT_LISTENING_DEFAULT: ParadisVoiceAgentListening = 'scribe';

export type ParadisVoiceAgentLlmProvider = 'anthropic' | 'gemini' | 'openai';
export const PARADIS_VOICE_AGENT_LLM_PROVIDERS: readonly ParadisVoiceAgentLlmProvider[] = ['anthropic', 'gemini', 'openai'];
export const PARADIS_VOICE_AGENT_LLM_PROVIDER_DEFAULT: ParadisVoiceAgentLlmProvider = 'anthropic';

export const PARADIS_VOICE_AGENT_PLAYBACK_RATES: readonly number[] = [0.8, 0.9, 1, 1.1, 1.2];
export const PARADIS_VOICE_AGENT_PLAYBACK_RATE_DEFAULT = 1;
export const PARADIS_VOICE_AGENT_MONTHLY_BUDGET_DEFAULT = 20;
/** 上限に入れられる値の最大（打ち間違いで桁が増えても大きな額にならないように）。 */
export const PARADIS_VOICE_AGENT_MONTHLY_BUDGET_MAX = 1000;

/** 文字の LLM のモデル 1 つ。`efforts` は API が受け付ける値（モデルごとに違う）。 */
export interface IParadisVoiceAgentModel {
	readonly id: string;
	readonly efforts: readonly string[];
	/** 声の操作で既定にするエフォート（浅いほど返事が速い）。 */
	readonly defaultEffort: string;
	/** 1M トークンあたりの米ドル（入力・出力）。費用が上がる切り替えかを比べるのに使う。 */
	readonly inputUsdPerMTok: number;
	readonly outputUsdPerMTok: number;
}

/**
 * 会社ごとのモデル（並びの先頭が既定）。2026-12-19・20 に各社の料金ページと文書で見た ID とエフォートの値。
 * - Anthropic: effort は low・medium・high・xhigh・max（Claude Opus 5.6 / Sonnet 5.6 / Haiku 5.5）。Opus 5.6・Sonnet 5.6 は
 *   2026-12-22 に確認（https://platform.claude.com/docs/en/about-claude/pricing 、.../build-with-claude/effort）
 * - Gemini: thinking_level はモデルごと（gemini-3.5-flash-lite は minimal〜high、gemini-3.8-flash は low〜high）
 * - OpenAI: reasoning.effort はモデルごとに none・minimal を受けないものがあるため、共通の low〜xhigh だけにする
 * 単価は同じ日の各社の料金ページ（短い文脈の値）。gemini-3.8-flash は 2026-12-31 までの値（2027-01-01 から $1.50 / $7.50）。
 */
export const PARADIS_VOICE_AGENT_MODELS: Readonly<Record<ParadisVoiceAgentLlmProvider, readonly IParadisVoiceAgentModel[]>> = Object.freeze({
	anthropic: [
		{ id: 'claude-haiku-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low', inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
		{ id: 'claude-sonnet-5-6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low', inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
		{ id: 'claude-opus-5-6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low', inputUsdPerMTok: 4, outputUsdPerMTok: 20 },
	],
	gemini: [
		{ id: 'gemini-3.5-flash-lite', efforts: ['minimal', 'low', 'medium', 'high'], defaultEffort: 'minimal', inputUsdPerMTok: 0.3, outputUsdPerMTok: 2.5 },
		{ id: 'gemini-3.8-flash', efforts: ['low', 'medium', 'high'], defaultEffort: 'low', inputUsdPerMTok: 0.75, outputUsdPerMTok: 3.75 },
	],
	openai: [
		{ id: 'gpt-6-luna', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'low', inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
		{ id: 'gpt-6.1-terra', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'low', inputUsdPerMTok: 1, outputUsdPerMTok: 5 },
		{ id: 'gpt-6.2-sol', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'low', inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
	],
});

export function paradisVoiceAgentListening(value: unknown): ParadisVoiceAgentListening {
	return value === 'live' || value === 'scribe' ? value : PARADIS_VOICE_AGENT_LISTENING_DEFAULT;
}

export function paradisVoiceAgentLlmProvider(value: unknown): ParadisVoiceAgentLlmProvider {
	return typeof value === 'string' && (PARADIS_VOICE_AGENT_LLM_PROVIDERS as readonly string[]).includes(value)
		? value as ParadisVoiceAgentLlmProvider
		: PARADIS_VOICE_AGENT_LLM_PROVIDER_DEFAULT;
}

/** Claude の版付きの ID の系統（`claude-opus-5-5` → `opus`）。形が違えば undefined。 */
function claudeFamily(id: string): string | undefined {
	return /^claude-(?<family>[a-z]+)-\d/.exec(id)?.groups?.family;
}

/**
 * 設定の値から、実際に使うモデルを決める。表から外した Claude の版（`claude-opus-5-5` など）を保存している人は、
 * 同じ系統の今の版へ移す。それ以外の知らない ID（会社を変えた後の残りなど）は会社の既定にする。
 */
export function paradisVoiceAgentModel(provider: ParadisVoiceAgentLlmProvider, value: unknown): IParadisVoiceAgentModel {
	const models = PARADIS_VOICE_AGENT_MODELS[provider];
	const family = typeof value === 'string' ? claudeFamily(value) : undefined;
	return models.find(model => model.id === value)
		?? (family !== undefined ? models.find(model => claudeFamily(model.id) === family) : undefined)
		?? models[0];
}

/** 設定の値から、実際に使うエフォートを決める。そのモデルが受けない値は、モデルの既定にする。 */
export function paradisVoiceAgentEffort(model: IParadisVoiceAgentModel, value: unknown): string {
	return typeof value === 'string' && model.efforts.includes(value) ? value : model.defaultEffort;
}

/** 再生の速さを、選べる値の中へ丸める。 */
export function paradisVoiceAgentPlaybackRate(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return PARADIS_VOICE_AGENT_PLAYBACK_RATE_DEFAULT;
	}
	let best = PARADIS_VOICE_AGENT_PLAYBACK_RATE_DEFAULT;
	for (const rate of PARADIS_VOICE_AGENT_PLAYBACK_RATES) {
		if (Math.abs(rate - value) < Math.abs(best - value)) {
			best = rate;
		}
	}
	return best;
}

/** 使う声。設定の声が空なら、通知の音声報告の声。どちらも無ければ空。 */
export function paradisVoiceAgentVoiceId(value: unknown, notificationVoiceId: string): string {
	const chosen = typeof value === 'string' ? value.trim() : '';
	return chosen || notificationVoiceId.trim();
}

/** 1 か月の上限を、0〜上限の整数へ丸める。読めない値は既定。 */
export function paradisVoiceAgentMonthlyBudget(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return PARADIS_VOICE_AGENT_MONTHLY_BUDGET_DEFAULT;
	}
	return Math.min(PARADIS_VOICE_AGENT_MONTHLY_BUDGET_MAX, Math.max(0, Math.round(value)));
}

// ---------- API キー ----------

/** API キーを持つ会社。ElevenLabs は聞き取り（Scribe v3 Live）と読み上げ、ほかは LLM（Gemini は Gemini Live も）。 */
export type ParadisVoiceAgentKeyProvider = 'elevenlabs' | 'gemini' | 'anthropic' | 'openai';
export const PARADIS_VOICE_AGENT_KEY_PROVIDERS: readonly ParadisVoiceAgentKeyProvider[] = ['elevenlabs', 'gemini', 'anthropic', 'openai'];

/**
 * secret storage（macOS のキーチェーン）に置く名前。ElevenLabs は通知の読み上げと同じキーを使う
 * （同じアカウントのキーを 2 回入れさせない）ので、ここには無い。通知の設定のサービスを通して読み書きする。
 */
export const PARADIS_VOICE_AGENT_KEY_SECRETS: Readonly<Record<Exclude<ParadisVoiceAgentKeyProvider, 'elevenlabs'>, string>> = Object.freeze({
	gemini: 'paradis.voiceAgent.apiKey.gemini',
	anthropic: 'paradis.voiceAgent.apiKey.anthropic',
	openai: 'paradis.voiceAgent.apiKey.openai',
});

/** 今の作りで要るキー。Gemini Live は Gemini だけ、Scribe は ElevenLabs と LLM の会社。 */
export function paradisVoiceAgentRequiredKeys(listening: ParadisVoiceAgentListening, provider: ParadisVoiceAgentLlmProvider): readonly ParadisVoiceAgentKeyProvider[] {
	return listening === 'live' ? ['gemini'] : ['elevenlabs', provider];
}

/** キーの長さの上限（貼り付けの誤りで長い文を保存しないように）。 */
const KEY_MAX_LENGTH = 512;

/**
 * 貼り付けたキーを整える。前後の空白と改行を落とし、中に空白・制御文字・ASCII 以外が残るものは受けない
 * （HTTP のヘッダーに載せられず、貼り間違いの見込みが高い）。受けないときは undefined。
 */
export function paradisVoiceAgentCleanKey(input: string): string | undefined {
	const value = input.trim();
	if (value.length === 0 || value.length > KEY_MAX_LENGTH) {
		return undefined;
	}
	return /^[\x21-\x7E]+$/.test(value) ? value : undefined;
}

/**
 * 窓（renderer）から Anthropic の API を呼ぶときに要るヘッダー。renderer の要求はブラウザと同じく CORS の確認を通り、
 * Anthropic はこのヘッダーが無い要求を断る（2026-12-20、開発版で preflight を確かめた）。ほかの 3 社は CORS を許している。
 */
export const PARADIS_ANTHROPIC_BROWSER_ACCESS_HEADER = 'anthropic-dangerous-direct-browser-access';

/** キーが通るかを確かめる要求（料金の掛からない一覧の API を 1 回読む）。 */
export interface IParadisVoiceAgentKeyCheckRequest {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
}

export function paradisVoiceAgentKeyCheckRequest(provider: ParadisVoiceAgentKeyProvider, key: string): IParadisVoiceAgentKeyCheckRequest {
	switch (provider) {
		case 'elevenlabs':
			return { url: 'https://api.elevenlabs.io/v1/models', headers: { 'xi-api-key': key } };
		case 'gemini':
			return { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers: { 'x-goog-api-key': key } };
		case 'anthropic':
			return { url: 'https://api.anthropic.com/v1/models?limit=1', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', [PARADIS_ANTHROPIC_BROWSER_ACCESS_HEADER]: 'true' } };
		case 'openai':
			return { url: 'https://api.openai.com/v1/models', headers: { 'Authorization': `Bearer ${key}` } };
	}
}

/**
 * 確かめた結果。`valid` は通った、`invalid` はキーが通らない、`limited` は通ったが回数の上限に当たった
 * （キー自体は有効）、`error` は会社のサーバー・ネットワークの都合で決められなかった。
 */
export type ParadisVoiceAgentKeyVerdict = 'valid' | 'invalid' | 'limited' | 'error';

/**
 * 応答から結果を決める。Gemini は無効なキーを 400（`API_KEY_INVALID`・"API key not valid"）で返し、
 * ほかの会社は 401 で返す（2026-12-20 に偽のキーで確かめた）。本文はこの判定にしか使わない。
 */
export function paradisVoiceAgentKeyVerdict(statusCode: number | undefined, body: string | undefined): ParadisVoiceAgentKeyVerdict {
	if (statusCode === undefined) {
		return 'error';
	}
	if (statusCode >= 200 && statusCode < 300) {
		return 'valid';
	}
	if (statusCode === 401 || statusCode === 403) {
		return 'invalid';
	}
	if (statusCode === 400 && body !== undefined && /API_KEY_INVALID|API key not valid/i.test(body)) {
		return 'invalid';
	}
	if (statusCode === 429) {
		return 'limited';
	}
	return 'error';
}

// ---------- 今月の使用量 ----------

/** 今月の使用量（米ドル）。月が替わると 0 から数え直す。月は利用者の手元の暦で数える。 */
export interface IParadisVoiceAgentMonthlyUsage {
	/** `YYYY-MM`。 */
	readonly month: string;
	readonly usd: number;
}

export function paradisVoiceAgentMonthKey(now: Date): string {
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** 保存した値を読む。形が違う・月が替わったなら今月の 0。 */
export function paradisVoiceAgentReadMonthlyUsage(raw: string | undefined, now: Date): IParadisVoiceAgentMonthlyUsage {
	const month = paradisVoiceAgentMonthKey(now);
	try {
		const parsed = raw === undefined ? undefined : JSON.parse(raw) as { month?: unknown; usd?: unknown };
		if (parsed && parsed.month === month && typeof parsed.usd === 'number' && Number.isFinite(parsed.usd) && parsed.usd >= 0) {
			return { month, usd: parsed.usd };
		}
	} catch {
		// 読めなければ 0 から
	}
	return { month, usd: 0 };
}

/** 上限を超えたか（上限 0 は「上限なし」）。 */
export function paradisVoiceAgentOverBudget(usage: IParadisVoiceAgentMonthlyUsage, budget: number): boolean {
	return budget > 0 && usage.usd >= budget;
}

// ---------- 声の費用 ----------

/** Scribe v3 Live の 1 時間あたり（米ドル）。音声会話の試作の調査資料の値（公式の料金表とは未照合）。 */
export const PARADIS_VOICE_AGENT_SCRIBE_USD_PER_HOUR = 0.22;
/** ElevenLabs v4 Turbo の 1,000 文字あたり（米ドル）。2026-10-05 に公式で確認した値。 */
export const PARADIS_VOICE_AGENT_SPEECH_USD_PER_1K_CHARS = 0.04;

/** 聞き取った秒数と読み上げた文字数から、声の費用（米ドル）を出す。 */
export function paradisVoiceAgentVoiceCostUsd(listenSeconds: number, speechChars: number): number {
	return listenSeconds / 3600 * PARADIS_VOICE_AGENT_SCRIBE_USD_PER_HOUR + speechChars / 1000 * PARADIS_VOICE_AGENT_SPEECH_USD_PER_1K_CHARS;
}
