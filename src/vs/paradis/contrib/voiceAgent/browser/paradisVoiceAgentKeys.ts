/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの API キー（4 社）の置き場所。キーは secret storage（macOS のキーチェーン）にだけ置き、
// 設定の JSON には書かない。ElevenLabs は通知の読み上げと同じキーを、通知の設定のサービスを通して使う。
//
// 画面へはキーの値を渡さない（ある・無い・確かめた結果だけ）。値を読むのは、後の PR で会社の API を呼ぶ所だけ。

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { asText, IRequestService } from '../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IParadisNotificationsSettingsService } from '../../notifications/browser/paradisNotificationsSettings.js';
import {
	PARADIS_VOICE_AGENT_KEY_PROVIDERS,
	PARADIS_VOICE_AGENT_KEY_SECRETS,
	paradisVoiceAgentCleanKey,
	paradisVoiceAgentKeyCheckRequest,
	paradisVoiceAgentKeyVerdict,
	ParadisVoiceAgentKeyProvider,
	ParadisVoiceAgentKeyVerdict,
} from '../common/paradisVoiceAgent.js';

/** 確かめるときの待ち時間の上限。 */
const CHECK_TIMEOUT_MS = 15_000;

/** キーを保存できなかった理由。 */
export type ParadisVoiceAgentKeySaveError = 'malformed' | 'notPersisted';

export interface IParadisVoiceAgentKeysService {
	readonly _serviceBrand: undefined;
	/** キーが入った・消えた・確かめた結果が変わったとき。 */
	readonly onDidChange: Event<ParadisVoiceAgentKeyProvider>;
	/** キーの有無を読み終えたら解決する。 */
	whenLoaded(): Promise<void>;
	hasKey(provider: ParadisVoiceAgentKeyProvider): boolean;
	/** 最後に確かめた結果（今のキーについて。キーを変えると消える）。 */
	getVerdict(provider: ParadisVoiceAgentKeyProvider): ParadisVoiceAgentKeyVerdict | undefined;
	/**
	 * secret storage が暗号化して保存できるか。できない環境（暗号化の仕組みが無い）では、キーを保存しない
	 * （平文で残さないため）。ElevenLabs は通知の設定の扱いに従う。
	 */
	canPersist(): boolean;
	/** キーを保存する。整えた後に空・不正な文字のときと、保存できない環境では保存せずに理由を返す。 */
	setKey(provider: ParadisVoiceAgentKeyProvider, value: string): Promise<ParadisVoiceAgentKeySaveError | undefined>;
	deleteKey(provider: ParadisVoiceAgentKeyProvider): Promise<void>;
	/** 料金の掛からない一覧の API を 1 回読んで、キーが通るかを確かめる。キーが無ければ undefined。 */
	checkKey(provider: ParadisVoiceAgentKeyProvider, token: CancellationToken): Promise<ParadisVoiceAgentKeyVerdict | undefined>;
	/**
	 * キーを使って会社の API を呼ぶ。キーは `use` の中でだけ渡し、ほかへ持ち出さない（記録・例外の文に載せない）。
	 * キーが無ければ `use` を呼ばずに undefined。
	 */
	useKey<T>(provider: ParadisVoiceAgentKeyProvider, use: (key: string) => Promise<T>): Promise<T | undefined>;
	/** 会社の API がキーを断った（401 など）と分かったとき。確かめた結果を「通らない」にする。 */
	markInvalid(provider: ParadisVoiceAgentKeyProvider): void;
}

export const IParadisVoiceAgentKeysService = createDecorator<IParadisVoiceAgentKeysService>('paradisVoiceAgentKeysService');

export class ParadisVoiceAgentKeysService extends Disposable implements IParadisVoiceAgentKeysService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<ParadisVoiceAgentKeyProvider>());
	readonly onDidChange = this._onDidChange.event;

	private readonly present = new Set<ParadisVoiceAgentKeyProvider>();
	private readonly verdicts = new Map<ParadisVoiceAgentKeyProvider, ParadisVoiceAgentKeyVerdict>();
	private readonly loaded: Promise<void>;

	constructor(
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IParadisNotificationsSettingsService private readonly notificationsSettings: IParadisNotificationsSettingsService,
		@IRequestService private readonly requestService: IRequestService,
	) {
		super();
		this.loaded = this.loadAll();
		this._register(this.secretStorageService.onDidChangeSecret(name => {
			const provider = PARADIS_VOICE_AGENT_KEY_PROVIDERS.find(candidate => candidate !== 'elevenlabs' && PARADIS_VOICE_AGENT_KEY_SECRETS[candidate] === name);
			if (provider) {
				void this.reload(provider);
			}
		}));
		this._register(this.notificationsSettings.onDidChange(scope => {
			if (scope === 'aivis') {
				void this.reload('elevenlabs');
			}
		}));
	}

	whenLoaded(): Promise<void> {
		return this.loaded;
	}

	hasKey(provider: ParadisVoiceAgentKeyProvider): boolean {
		return this.present.has(provider);
	}

	getVerdict(provider: ParadisVoiceAgentKeyProvider): ParadisVoiceAgentKeyVerdict | undefined {
		return this.verdicts.get(provider);
	}

	canPersist(): boolean {
		return this.secretStorageService.type === 'persisted';
	}

	async setKey(provider: ParadisVoiceAgentKeyProvider, value: string): Promise<ParadisVoiceAgentKeySaveError | undefined> {
		const key = paradisVoiceAgentCleanKey(value);
		if (key === undefined) {
			return 'malformed';
		}
		if (provider === 'elevenlabs') {
			await this.notificationsSettings.whenApiKeysLoaded();
			this.notificationsSettings.setAivisSettings({ elevenLabsApiKey: key });
		} else {
			if (!this.canPersist()) {
				return 'notPersisted';
			}
			await this.secretStorageService.set(PARADIS_VOICE_AGENT_KEY_SECRETS[provider], key);
		}
		this.verdicts.delete(provider);
		await this.reload(provider);
		return undefined;
	}

	async deleteKey(provider: ParadisVoiceAgentKeyProvider): Promise<void> {
		if (provider === 'elevenlabs') {
			await this.notificationsSettings.whenApiKeysLoaded();
			this.notificationsSettings.setAivisSettings({ elevenLabsApiKey: '' });
		} else {
			await this.secretStorageService.delete(PARADIS_VOICE_AGENT_KEY_SECRETS[provider]);
		}
		this.verdicts.delete(provider);
		await this.reload(provider);
	}

	async checkKey(provider: ParadisVoiceAgentKeyProvider, token: CancellationToken): Promise<ParadisVoiceAgentKeyVerdict | undefined> {
		const key = await this.readKey(provider);
		if (!key) {
			return undefined;
		}
		const request = paradisVoiceAgentKeyCheckRequest(provider, key);
		let verdict: ParadisVoiceAgentKeyVerdict;
		try {
			const context = await this.requestService.request({ type: 'GET', url: request.url, headers: { ...request.headers }, timeout: CHECK_TIMEOUT_MS, callSite: 'paradisVoiceAgent.checkKey' }, token);
			const status = context.res.statusCode;
			// 本文を読むのは Gemini の 400 を見分けるときだけ（ほかは状態の番号で決まる）
			const body = status === 400 ? (await asText(context) ?? undefined) : undefined;
			verdict = paradisVoiceAgentKeyVerdict(status, body);
		} catch {
			verdict = 'error';
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		// 確かめている間にキーが変わっていたら、古いキーの結果は残さない
		if (await this.readKey(provider) !== key) {
			return undefined;
		}
		this.verdicts.set(provider, verdict);
		this._onDidChange.fire(provider);
		return verdict;
	}

	async useKey<T>(provider: ParadisVoiceAgentKeyProvider, use: (key: string) => Promise<T>): Promise<T | undefined> {
		const key = await this.readKey(provider);
		return key ? use(key) : undefined;
	}

	markInvalid(provider: ParadisVoiceAgentKeyProvider): void {
		if (this.present.has(provider) && this.verdicts.get(provider) !== 'invalid') {
			this.verdicts.set(provider, 'invalid');
			this._onDidChange.fire(provider);
		}
	}

	private async loadAll(): Promise<void> {
		await Promise.all(PARADIS_VOICE_AGENT_KEY_PROVIDERS.map(provider => this.reload(provider, false)));
	}

	private async reload(provider: ParadisVoiceAgentKeyProvider, fire = true): Promise<void> {
		const had = this.present.has(provider);
		const has = !!(await this.readKey(provider).catch(() => undefined));
		if (has) {
			this.present.add(provider);
		} else {
			this.present.delete(provider);
			this.verdicts.delete(provider);
		}
		if (fire || had !== has) {
			this._onDidChange.fire(provider);
		}
	}

	/** キーの値。この経路の外（画面）へは出さない。 */
	private async readKey(provider: ParadisVoiceAgentKeyProvider): Promise<string | undefined> {
		if (provider === 'elevenlabs') {
			await this.notificationsSettings.whenApiKeysLoaded();
			return this.notificationsSettings.getAivisSettings().elevenLabsApiKey || undefined;
		}
		return await this.secretStorageService.get(PARADIS_VOICE_AGENT_KEY_SECRETS[provider]) || undefined;
	}
}

registerSingleton(IParadisVoiceAgentKeysService, ParadisVoiceAgentKeysService, InstantiationType.Delayed);
