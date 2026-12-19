/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 声の会話の utility process（../node/paradisVoiceAgentMain.ts）を起動し、その中の声の会話（IParadisVoiceAgentSession）を
// 渡す。初めて声を使ったときだけ起動する。

import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { getDelayedChannel, IChannel, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IUtilityProcessWorker, IUtilityProcessWorkerWorkbenchService } from '../../../../workbench/services/utilityProcess/electron-browser/utilityProcessWorkerWorkbenchService.js';
import { IParadisVoiceAgentSession, PARADIS_VOICE_AGENT_SESSION_CHANNEL, PARADIS_VOICE_AGENT_SESSION_MODULE_ID } from '../common/paradisVoiceAgentSession.js';
import { IParadisVoiceAgentKeysService } from '../browser/paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentVoiceService } from '../browser/paradisVoiceAgentVoice.js';
import { PARADIS_NOTIFICATIONS_CHANNEL } from '../../notifications/common/paradisNotifications.js';
import type { IParadisElevenLabsVoice } from '../../notifications/common/paradisElevenLabs.js';
import { paradisElevenLabsVoiceCache } from '../../notifications/electron-browser/paradisElevenLabsApiCache.js';

class ParadisVoiceAgentVoiceService extends Disposable implements IParadisVoiceAgentVoiceService {
	declare readonly _serviceBrand: undefined;

	readonly supported = isMacintosh;

	private readonly _onDidCrash = this._register(new Emitter<void>());
	readonly onDidCrash = this._onDidCrash.event;

	private readonly worker = this._register(new MutableDisposable<IUtilityProcessWorker>());
	private proxy: IParadisVoiceAgentSession | undefined;
	private generation = 0;

	constructor(
		@IUtilityProcessWorkerWorkbenchService private readonly utilityProcessWorkerWorkbenchService: IUtilityProcessWorkerWorkbenchService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IParadisVoiceAgentKeysService private readonly keys: IParadisVoiceAgentKeysService,
	) {
		super();
	}

	/** 通知の音声報告と同じ経路（shared process の ElevenLabs）で一覧を読み、同じ控えを使う。 */
	async listVoices(): Promise<readonly IParadisElevenLabsVoice[] | undefined> {
		try {
			return await this.keys.useKey('elevenlabs', async key => {
				const cached = paradisElevenLabsVoiceCache.get(key);
				if (cached) {
					return cached;
				}
				const voices = await this.sharedProcessService.getChannel(PARADIS_NOTIFICATIONS_CHANNEL).call<IParadisElevenLabsVoice[]>('listElevenLabsVoices', [key]);
				paradisElevenLabsVoiceCache.set(key, voices);
				return voices;
			});
		} catch {
			return undefined;
		}
	}

	session(): IParadisVoiceAgentSession {
		if (!this.proxy) {
			const channel = getDelayedChannel(this.createWorkerChannel(this.generation));
			this.proxy = ProxyChannel.toService<IParadisVoiceAgentSession>(channel, { disableMarshalling: true });
		}
		return this.proxy;
	}

	private async createWorkerChannel(generation: number): Promise<IChannel> {
		const worker = await this.utilityProcessWorkerWorkbenchService.createWorker({
			moduleId: PARADIS_VOICE_AGENT_SESSION_MODULE_ID,
			type: 'paradisVoiceAgent',
			name: 'paradis-voice-agent',
		});
		if (generation !== this.generation || this._store.isDisposed) {
			worker.dispose();
			throw new CancellationError();
		}
		this.worker.value = worker;
		void worker.onDidTerminate.then(() => {
			if (this.worker.value === worker) {
				// 落ちたら次に使うときに起動し直す。声の会話は止まっているので窓に知らせる
				this.generation++;
				this.proxy = undefined;
				this.worker.clear();
				this._onDidCrash.fire();
			}
		});
		return worker.client.getChannel(PARADIS_VOICE_AGENT_SESSION_CHANNEL);
	}
}

registerSingleton(IParadisVoiceAgentVoiceService, ParadisVoiceAgentVoiceService, InstantiationType.Delayed);
