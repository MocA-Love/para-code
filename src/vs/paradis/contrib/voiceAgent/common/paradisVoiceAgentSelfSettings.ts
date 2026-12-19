/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントが「自分の設定」を声で変えるときの決まり（「モデルを Haiku にして」「エフォートを上げて」
// 「Gemini Live に切り替えて」「もっとゆっくり話して」「上限を 30 ドルにして」）。何を書くかと、どう確かめるかを決める
// 純関数だけを置く。設定へ書くのは呼ぶ側（会話の道具）で、ここは書かない。
//
// 確かめ方（設計書 10 章。段の確かめ方 paradisToolConfirmation と同じ値を使う）:
// - 費用が上がる変更（高いモデル・会社、深いエフォート、Scribe から Gemini Live）は `restate`（見積もりを読んで「変えて」で確定）
// - 1 か月の上限を上げるのは `holdKey`（費用の安全装置なので、読み上げてキーを押しながら確定）。下げるのは確かめない
// - それ以外（安くなる・同じ・速さ・声）は `none`
// - API キーは声では受けない（声と書き起こしに載せないため）。`refuse` を返し、設定を開くよう案内する

import type { ParadisToolConfirmation } from '../../../common/paradisToolTiers.js';
import {
	IParadisVoiceAgentModel,
	PARADIS_VOICE_AGENT_LISTENING_SETTING,
	PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING,
	PARADIS_VOICE_AGENT_LLM_MODEL_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING,
	PARADIS_VOICE_AGENT_MODELS,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATES,
	PARADIS_VOICE_AGENT_VOICE_SETTING,
	paradisVoiceAgentEffort,
	paradisVoiceAgentVoiceId,
	paradisVoiceAgentModel,
	paradisVoiceAgentMonthlyBudget,
	paradisVoiceAgentPlaybackRate,
	ParadisVoiceAgentListening,
	ParadisVoiceAgentLlmProvider,
} from './paradisVoiceAgent.js';

/** 今の設定（読んだ値を整えたもの）。 */
export interface IParadisVoiceAgentSettingsSnapshot {
	readonly listening: ParadisVoiceAgentListening;
	readonly provider: ParadisVoiceAgentLlmProvider;
	readonly model: IParadisVoiceAgentModel;
	readonly effort: string;
	readonly playbackRate: number;
	readonly monthlyBudget: number;
	/** 設定の声（空なら通知の音声報告の声に従っている）。 */
	readonly voiceId: string;
}

/** 声で頼まれた変更。LLM が道具の引数として組み立てる。 */
export type ParadisVoiceAgentSelfSettingRequest =
	| { readonly kind: 'listening'; readonly value: ParadisVoiceAgentListening }
	| { readonly kind: 'provider'; readonly value: ParadisVoiceAgentLlmProvider }
	| { readonly kind: 'model'; readonly value: string }
	| { readonly kind: 'effort'; readonly value: string }
	| { readonly kind: 'effortStep'; readonly direction: 'up' | 'down' }
	| { readonly kind: 'playbackStep'; readonly direction: 'slower' | 'faster' }
	| { readonly kind: 'monthlyBudget'; readonly value: number }
	/** 読み上げの声（ElevenLabs の voice_id）。空なら通知の音声報告の声に戻す */
	| { readonly kind: 'voice'; readonly value: string }
	| { readonly kind: 'apiKey' };

/** 変更の理由（読み上げの文を選ぶのに使う）。 */
export type ParadisVoiceAgentSelfSettingReason =
	/** 費用が上がる。`costRatio` は 1 返事あたりの考える部分の単価の倍率（推測の目安）。 */
	| 'costUp'
	| 'costDown'
	| 'same'
	| 'budgetUp'
	| 'budgetDown'
	/** もう端（一番遅い・速い・浅い・深い）。 */
	| 'limit'
	/** その会社に無いモデル・そのモデルが受けないエフォート。 */
	| 'unknown'
	/** API キーは声で受けない。 */
	| 'secret';

export interface IParadisVoiceAgentSelfSettingPlan {
	readonly writes: readonly { readonly key: string; readonly value: unknown }[];
	readonly confirmation: Exclude<ParadisToolConfirmation, 'screen'>;
	readonly reason: ParadisVoiceAgentSelfSettingReason;
	readonly costRatio?: number;
}

/** 試作で測った 1 返事の費用（米ドル）。Gemini Live 約 $0.011、Scribe ＋文字の LLM 約 $0.002〜0.004（中ほどを使う）。 */
const REPLY_USD: Readonly<Record<ParadisVoiceAgentListening, number>> = { live: 0.011, scribe: 0.003 };

/** 考える部分の単価の目安（入力と出力を同じ重みで足す。推測: 声の返事は入力の方が多いが、比べるだけなので足し合わせで足りる）。 */
function unitPrice(model: IParadisVoiceAgentModel): number {
	return model.inputUsdPerMTok + model.outputUsdPerMTok;
}

function none(reason: ParadisVoiceAgentSelfSettingReason): IParadisVoiceAgentSelfSettingPlan {
	return { writes: [], confirmation: 'none', reason };
}

/** モデルを替えるときの計画（会社を替えるときも使う）。 */
function modelPlan(current: IParadisVoiceAgentSettingsSnapshot, provider: ParadisVoiceAgentLlmProvider, model: IParadisVoiceAgentModel): IParadisVoiceAgentSelfSettingPlan {
	if (provider === current.provider && model.id === current.model.id) {
		return none('same');
	}
	const writes = [
		...(provider !== current.provider ? [{ key: PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING, value: provider }] : []),
		{ key: PARADIS_VOICE_AGENT_LLM_MODEL_SETTING, value: model.id },
		// 前のモデルのエフォートは新しいモデルで受けないことがあるので、既定へ戻す
		{ key: PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING, value: undefined },
	];
	const ratio = unitPrice(model) / unitPrice(current.model);
	return ratio > 1
		? { writes, confirmation: 'restate', reason: 'costUp', costRatio: Math.round(ratio * 10) / 10 }
		: { writes, confirmation: 'none', reason: ratio < 1 ? 'costDown' : 'same' };
}

function effortPlan(current: IParadisVoiceAgentSettingsSnapshot, effort: string): IParadisVoiceAgentSelfSettingPlan {
	if (!current.model.efforts.includes(effort)) {
		return none('unknown');
	}
	if (effort === current.effort) {
		return none('same');
	}
	const writes = [{ key: PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING, value: effort }];
	// 段は浅い順に並んでいる。深くすると考える量（出力のトークン）が増えて費用が上がる
	return current.model.efforts.indexOf(effort) > current.model.efforts.indexOf(current.effort)
		? { writes, confirmation: 'restate', reason: 'costUp' }
		: { writes, confirmation: 'none', reason: 'costDown' };
}

/** 声で頼まれた変更を、書く値と確かめ方にする。 */
export function paradisVoiceAgentSelfSettingPlan(current: IParadisVoiceAgentSettingsSnapshot, request: ParadisVoiceAgentSelfSettingRequest): IParadisVoiceAgentSelfSettingPlan {
	switch (request.kind) {
		case 'apiKey':
			return { writes: [], confirmation: 'refuse', reason: 'secret' };
		case 'listening': {
			if (request.value === current.listening) {
				return none('same');
			}
			const writes = [{ key: PARADIS_VOICE_AGENT_LISTENING_SETTING, value: request.value }];
			const ratio = REPLY_USD[request.value] / REPLY_USD[current.listening];
			return ratio > 1
				? { writes, confirmation: 'restate', reason: 'costUp', costRatio: Math.round(ratio * 10) / 10 }
				: { writes, confirmation: 'none', reason: 'costDown' };
		}
		case 'provider':
			return modelPlan(current, request.value, PARADIS_VOICE_AGENT_MODELS[request.value][0]);
		case 'model': {
			const model = PARADIS_VOICE_AGENT_MODELS[current.provider].find(candidate => candidate.id === request.value);
			if (model) {
				return modelPlan(current, current.provider, model);
			}
			// 別の会社のモデルの名前なら、会社ごと替える
			for (const provider of Object.keys(PARADIS_VOICE_AGENT_MODELS) as ParadisVoiceAgentLlmProvider[]) {
				const other = PARADIS_VOICE_AGENT_MODELS[provider].find(candidate => candidate.id === request.value);
				if (other) {
					return modelPlan(current, provider, other);
				}
			}
			return none('unknown');
		}
		case 'effort':
			return effortPlan(current, request.value);
		case 'effortStep': {
			const index = current.model.efforts.indexOf(current.effort) + (request.direction === 'up' ? 1 : -1);
			return index < 0 || index >= current.model.efforts.length ? none('limit') : effortPlan(current, current.model.efforts[index]);
		}
		case 'playbackStep': {
			const rates = PARADIS_VOICE_AGENT_PLAYBACK_RATES;
			const index = rates.indexOf(current.playbackRate) + (request.direction === 'faster' ? 1 : -1);
			return index < 0 || index >= rates.length
				? none('limit')
				: { writes: [{ key: PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING, value: rates[index] }], confirmation: 'none', reason: 'same' };
		}
		case 'voice': {
			// 声の高さ・話し方だけが変わり、費用は変わらない
			const value = request.value.trim();
			return value === current.voiceId
				? none('same')
				: { writes: [{ key: PARADIS_VOICE_AGENT_VOICE_SETTING, value: value || undefined }], confirmation: 'none', reason: 'same' };
		}
		case 'monthlyBudget': {
			const value = paradisVoiceAgentMonthlyBudget(request.value);
			if (value === current.monthlyBudget) {
				return none('same');
			}
			const writes = [{ key: PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING, value }];
			// 0 は「上限なし」なので、どこからでも上げる扱い
			const raises = value === 0 || (current.monthlyBudget !== 0 && value > current.monthlyBudget);
			return raises
				? { writes, confirmation: 'holdKey', reason: 'budgetUp' }
				: { writes, confirmation: 'none', reason: 'budgetDown' };
		}
	}
}

/** 設定の生の値から、計画に渡す今の設定を作る。 */
export function paradisVoiceAgentSettingsSnapshot(read: (key: string) => unknown, listening: ParadisVoiceAgentListening, provider: ParadisVoiceAgentLlmProvider): IParadisVoiceAgentSettingsSnapshot {
	const model = paradisVoiceAgentModel(provider, read(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING));
	return {
		listening,
		provider,
		model,
		effort: paradisVoiceAgentEffort(model, read(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING)),
		playbackRate: paradisVoiceAgentPlaybackRate(read(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING)),
		monthlyBudget: paradisVoiceAgentMonthlyBudget(read(PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING)),
		voiceId: paradisVoiceAgentVoiceId(read(PARADIS_VOICE_AGENT_VOICE_SETTING), ''),
	};
}
