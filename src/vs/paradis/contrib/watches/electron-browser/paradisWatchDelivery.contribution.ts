/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 見張りの台帳（shared process）がなったとき、窓のどれか 1 つが受け持って、今ある通知の読み上げ（着信音・Aivis か
// ElevenLabs）と OS の通知を出す。前面の窓が先に受け持つよう、ほかの窓は少し待ってから受け持ちを頼む。
// スマホへの通知は shared process が中継へ直接渡す（../node/paradisWatchesService.ts）。

import { timeout } from '../../../../base/common/async.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IParadisNotificationsSettingsService, paradisWaitForApiKeys } from '../../notifications/browser/paradisNotificationsSettings.js';
import { IParadisNotifyAudioRequest, PARADIS_NOTIFICATIONS_CHANNEL } from '../../notifications/common/paradisNotifications.js';
import { paradisNotificationSpeech } from '../../notifications/electron-browser/paradisNotificationSpeech.js';
import { IParadisWatchFired, PARADIS_WATCHES_CHANNEL } from '../common/paradisWatches.js';
import { paradisWatchMessage } from '../common/paradisWatchMessage.js';
import { IParadisSpeechRouteService, paradisSendNotificationAudio } from '../../notifications/browser/paradisSpeechRoute.js';

/** 前面でない窓が受け持ちを頼むまで待つ時間。 */
const BACKGROUND_CLAIM_DELAY_MS = 400;
/** 読み上げのキーを secret storage から読み終えるのを待つ上限。 */
const API_KEY_WAIT_TIMEOUT_MS = 3000;

class ParadisWatchDeliveryContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisWatchDelivery';

	constructor(
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IHostService private readonly hostService: IHostService,
		@IParadisNotificationsSettingsService private readonly settingsService: IParadisNotificationsSettingsService,
		@ILogService private readonly logService: ILogService,
		@IParadisSpeechRouteService private readonly speechRoute: IParadisSpeechRouteService,
	) {
		super();
		const channel = this.sharedProcessService.getChannel(PARADIS_WATCHES_CHANNEL);
		this._register(channel.listen<IParadisWatchFired>('onDidFire')(fired => {
			this.deliver(fired).catch(error => this.logService.warn('[ParadisWatches] could not deliver a watch', error));
		}));
	}

	private async deliver(fired: IParadisWatchFired): Promise<void> {
		if (!this.hostService.hasFocus) {
			await timeout(BACKGROUND_CLAIM_DELAY_MS);
		}
		const channel = this.sharedProcessService.getChannel(PARADIS_WATCHES_CHANNEL);
		if (!(await channel.call<boolean>('claim', [fired.fireId]))) {
			return;
		}
		const message = paradisWatchMessage(fired);
		this.hostService.showToast({ title: message.title, body: message.body, silent: true }, CancellationToken.None).then(result => {
			if (result.clicked) {
				void this.hostService.focus(mainWindow);
			}
		}, () => { /* 通知の権限が無い等は無視 */ });
		await this.playAudio(fired, message.body);
	}

	/** 着信音のあとに読み上げる（エージェントの状態の通知と同じ shared process の順番待ちに並ぶ）。 */
	private async playAudio(fired: IParadisWatchFired, text: string): Promise<void> {
		const needsAction = fired.agentEnd === 'permission' || fired.agentEnd === 'question';
		const request: { -readonly [K in keyof IParadisNotifyAudioRequest]: IParadisNotifyAudioRequest[K] } = { priority: needsAction ? 'high' : 'normal' };
		// 外部の LLM へ渡るときに使う文（見張りの名前とメモを含めない）
		const plainText = paradisWatchMessage({ ...fired, watch: { ...fired.watch, label: '', note: undefined } }).body;
		if (!this.settingsService.getSoundsMuted()) {
			request.ringtone = { id: this.settingsService.getSelectedRingtoneId(), volume: this.settingsService.getVolume() };
		}
		if (this.settingsService.areApiKeysLoaded() || await paradisWaitForApiKeys(this.settingsService, API_KEY_WAIT_TIMEOUT_MS)) {
			Object.assign(request, paradisNotificationSpeech(this.settingsService.getAivisSettings(), text));
		}
		if (!request.ringtone && !request.aivis && !request.elevenLabs) {
			return;
		}
		// 音声エージェントの声の会話が動いていれば、読み上げはその会話に通す（読めなかったら notifyAudio で読む）
		const channel = this.sharedProcessService.getChannel(PARADIS_NOTIFICATIONS_CHANNEL);
		await paradisSendNotificationAudio(this.speechRoute.sink, request, plainText, text, async r => { await channel.call('notifyAudio', [r]); });
	}
}

registerWorkbenchContribution2(ParadisWatchDeliveryContribution.ID, ParadisWatchDeliveryContribution, WorkbenchPhase.AfterRestored);
