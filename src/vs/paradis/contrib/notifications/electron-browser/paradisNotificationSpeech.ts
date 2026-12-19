/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 通知の読み上げの要求（notifyAudio の aivis / elevenLabs の部分）を、設定と読む文から組み立てる。エージェントの状態の
// 通知（paradisNotificationTrigger.contribution.ts）と、見張りの台帳の知らせ（watches）が同じものを使う。

import { IParadisNotifyAudioRequest } from '../common/paradisNotifications.js';
import { IParadisAivisSettings } from '../browser/paradisNotificationsSettings.js';

/** 読み上げの部分。読み上げが無効・キーや声が無い・文が空なら、どちらも入らない。 */
export function paradisNotificationSpeech(aivis: IParadisAivisSettings, text: string): Pick<IParadisNotifyAudioRequest, 'aivis' | 'elevenLabs'> {
	if (!aivis.enabled || !text) {
		return {};
	}
	if (aivis.engine === 'elevenlabs') {
		if (!aivis.elevenLabsApiKey || !aivis.elevenLabsVoiceId) {
			return {};
		}
		return {
			elevenLabs: {
				apiKey: aivis.elevenLabsApiKey,
				voiceId: aivis.elevenLabsVoiceId,
				modelId: aivis.elevenLabsModelId,
				text,
				speed: aivis.elevenLabsSpeed,
				dictionaryId: aivis.elevenLabsDictionaryId || undefined,
				volume: aivis.volume,
				...aivis.elevenLabsVoiceSettings[aivis.elevenLabsVoiceId],
				cache: aivis.elevenLabsVoiceCache,
			},
		};
	}
	if (!aivis.apiKey || !aivis.modelUuid) {
		return {};
	}
	return {
		aivis: {
			apiKey: aivis.apiKey,
			modelUuid: aivis.modelUuid,
			text,
			speakingRate: aivis.speakingRate,
			userDictionaryUuid: aivis.userDictionaryUuid || undefined,
			volume: aivis.volume,
		},
	};
}
