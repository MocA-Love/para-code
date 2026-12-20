/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェント（試験中）の設定の登録と、API キーのサービスの読み込み。
// 「設定 (Para Code)」では入り切りを行で、ほかを「音声エージェント」の節の自前の描画で出す
// （electron-browser/paradisVoiceAgentSettingsPanel.ts。試験の機能がオフの間は出さない）。

import './paradisVoiceAgentKeys.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT, PARADIS_VOICE_AGENT_WAKE_PHRASES } from '../common/paradisVoiceAgentWake.js';
import {
	PARADIS_VOICE_AGENT_ENABLED_SETTING,
	PARADIS_VOICE_AGENT_LISTENING_DEFAULT,
	PARADIS_VOICE_AGENT_LISTENING_SETTING,
	PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING,
	PARADIS_VOICE_AGENT_LLM_MODEL_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_DEFAULT,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDERS,
	PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_DEFAULT,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_MAX,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_DEFAULT,
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATES,
	PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING,
	PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING,
	PARADIS_VOICE_AGENT_VOICE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_SETTING,
} from '../common/paradisVoiceAgent.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object',
	properties: {
		[PARADIS_VOICE_AGENT_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.enabled', "音声エージェント（試験中）を使います。声でエージェントの状況を聞き、指示や承認を出す機能です。オフの間は、音声エージェントの画面・ボタン・API キーなどの詳しい設定を出しません。オフにしても API キーは消えません。"),
		},
		[PARADIS_VOICE_AGENT_LISTENING_SETTING]: {
			type: 'string',
			enum: ['scribe', 'live'],
			enumDescriptions: [
				localize('paradis.voiceAgent.listening.scribe', "ElevenLabs の Scribe v3 Live で文字にし、文字の LLM が考え、ElevenLabs が読み上げます。"),
				localize('paradis.voiceAgent.listening.live', "Gemini Live が聞き取り・考える・話すを 1 つで行います。"),
			],
			default: PARADIS_VOICE_AGENT_LISTENING_DEFAULT,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.listening', "音声エージェント（試験中）の聞き取りの作り。"),
		},
		[PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING]: {
			type: 'string',
			enum: [...PARADIS_VOICE_AGENT_LLM_PROVIDERS],
			default: PARADIS_VOICE_AGENT_LLM_PROVIDER_DEFAULT,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.llm.provider', "音声エージェント（試験中）で考える役の LLM の会社。聞き取りの作りが Scribe のときだけ使います。"),
		},
		[PARADIS_VOICE_AGENT_LLM_MODEL_SETTING]: {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.llm.model', "音声エージェント（試験中）の文字の LLM のモデル。空なら会社の既定のモデルを使います。"),
		},
		[PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING]: {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.llm.effort', "音声エージェント（試験中）の文字の LLM のエフォート（考える深さ）。空ならモデルごとの浅い段を使います。深いほど返事が遅く、高くなります。"),
		},
		[PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING]: {
			type: 'number',
			enum: [...PARADIS_VOICE_AGENT_PLAYBACK_RATES],
			default: PARADIS_VOICE_AGENT_PLAYBACK_RATE_DEFAULT,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.playbackRate', "音声エージェント（試験中）の読み上げを再生する速さ。声の高さは変えずに、再生の側で速さを変えます。"),
		},
		[PARADIS_VOICE_AGENT_VOICE_SETTING]: {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.voiceId', "音声エージェント（試験中）が読み上げに使う ElevenLabs の声（voice_id）。空なら通知の音声報告で選んだ声を使います。"),
		},
		[PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.pushToTalk', "音声エージェント（試験中）が、「押して話す」ボタンかスペースキーを押している間だけ聞きます。オフなら、マイクのボタンを押してから止めるまで聞き続けます。次に声の会話を始めたときから効きます。"),
		},
		[PARADIS_VOICE_AGENT_WAKE_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.wakeWord.enabled', "音声エージェント（試験中）が、ウェイクワードを聞いてから聞き取りを始めます。待ち受けの間は音を手元で聞き、外へは送りません。初めてオンにするとモデルを落とします。"),
		},
		[PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING]: {
			type: 'string',
			enum: [...PARADIS_VOICE_AGENT_WAKE_PHRASES],
			default: PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.wakeWord.phrase', "音声エージェント（試験中）のウェイクワード。"),
		},
		[PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING]: {
			type: 'number',
			minimum: 0,
			maximum: PARADIS_VOICE_AGENT_MONTHLY_BUDGET_MAX,
			default: PARADIS_VOICE_AGENT_MONTHLY_BUDGET_DEFAULT,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.monthlyBudgetUsd', "音声エージェント（試験中）の 1 か月の費用の上限（米ドル）。超えたら聞き取りを止めます。0 にすると上限を設けません。"),
		},
		[PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.shareScreenText', "音声エージェント（試験中）が、ターミナルを読んだ結果（エージェントの画面の文字）を、選んだ LLM の会社へ送ります。オフの間は、状態（作業中・許可待ちなど）とペインの名前だけを送ります。"),
		},
		[PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('paradis.voiceAgent.maskSecretsInScreenText', "音声エージェント（試験中）が画面の文字を送るとき、パス・トークンらしい文字を伏せてから送ります。"),
		},
	},
});
