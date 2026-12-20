/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードのモデル（shared process が落とす）と、登録した声（secret storage）。

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IParadisVoiceAgentWakeService } from '../browser/paradisVoiceAgentWake.js';
import { IParadisVoiceAgentVoiceprint, paradisVoiceAgentParseVoiceprint } from '../common/paradisVoiceAgentWake.js';
import { PARADIS_VOICE_AGENT_MODEL_DOWNLOAD_BYTES, PARADIS_VOICE_AGENT_MODELS_CHANNEL, ParadisVoiceAgentWakeModelsState } from '../common/paradisVoiceAgentWakeModels.js';

const VOICEPRINT_SECRET = 'paradis.voiceAgent.voiceprint';

class ParadisVoiceAgentWakeService extends Disposable implements IParadisVoiceAgentWakeService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	readonly downloadBytes = PARADIS_VOICE_AGENT_MODEL_DOWNLOAD_BYTES;
	private _models: ParadisVoiceAgentWakeModelsState = { kind: 'missing' };
	private _enrolled = false;

	constructor(
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
	) {
		super();
		this._register(this.channel().listen<ParadisVoiceAgentWakeModelsState>('onDidChange')(state => {
			this._models = state;
			this._onDidChange.fire();
		}));
		void this.refresh();
		void this.readVoiceprint();
	}

	get models(): ParadisVoiceAgentWakeModelsState {
		return this._models;
	}

	get enrolled(): boolean {
		return this._enrolled;
	}

	async refresh(): Promise<ParadisVoiceAgentWakeModelsState> {
		try {
			this._models = await this.channel().call<ParadisVoiceAgentWakeModelsState>('getState');
		} catch {
			// shared process に届かないときは、前に読んだ様子のまま
		}
		this._onDidChange.fire();
		return this._models;
	}

	async download(): Promise<void> {
		await this.channel().call('download');
		await this.refresh();
	}

	async removeModels(): Promise<void> {
		await this.channel().call('remove');
		await this.refresh();
	}

	async readVoiceprint(): Promise<IParadisVoiceAgentVoiceprint | undefined> {
		const raw = await this.secretStorageService.get(VOICEPRINT_SECRET);
		const voiceprint = raw ? paradisVoiceAgentParseVoiceprint(raw) : undefined;
		this.setEnrolled(voiceprint !== undefined);
		return voiceprint;
	}

	async saveVoiceprint(voiceprint: IParadisVoiceAgentVoiceprint): Promise<void> {
		await this.secretStorageService.set(VOICEPRINT_SECRET, JSON.stringify(voiceprint));
		this.setEnrolled(true);
	}

	async forgetVoiceprint(): Promise<void> {
		await this.secretStorageService.delete(VOICEPRINT_SECRET);
		this.setEnrolled(false);
	}

	private setEnrolled(enrolled: boolean): void {
		if (this._enrolled !== enrolled) {
			this._enrolled = enrolled;
			this._onDidChange.fire();
		}
	}

	private channel() {
		return this.sharedProcessService.getChannel(PARADIS_VOICE_AGENT_MODELS_CHANNEL);
	}
}

registerSingleton(IParadisVoiceAgentWakeService, ParadisVoiceAgentWakeService, InstantiationType.Delayed);
