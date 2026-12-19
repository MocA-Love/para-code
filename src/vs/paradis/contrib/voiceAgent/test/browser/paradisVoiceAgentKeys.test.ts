/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { AuthInfo, Credentials, IRequestService } from '../../../../../platform/request/common/request.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ParadisNotificationsSettingsService } from '../../../notifications/browser/paradisNotificationsSettings.js';
import { ParadisVoiceAgentKeysService } from '../../browser/paradisVoiceAgentKeys.js';
import { PARADIS_VOICE_AGENT_KEY_SECRETS } from '../../common/paradisVoiceAgent.js';

/** 暗号化して保存できる secret storage の代わり。 */
class PersistedSecretStorage extends Disposable implements ISecretStorageService {
	declare readonly _serviceBrand: undefined;
	readonly type = 'persisted' as const;
	private readonly values = new Map<string, string>();
	private readonly changeEmitter = this._register(new Emitter<string>());
	readonly onDidChangeSecret = this.changeEmitter.event;

	async get(key: string): Promise<string | undefined> {
		return this.values.get(key);
	}

	async set(key: string, value: string): Promise<void> {
		this.values.set(key, value);
		this.changeEmitter.fire(key);
	}

	async delete(key: string): Promise<void> {
		this.values.delete(key);
		this.changeEmitter.fire(key);
	}

	snapshot(): Record<string, string> {
		return Object.fromEntries(this.values);
	}
}

/** 決めた状態の番号と本文を返し、届いた要求（URL とヘッダーの名前）を覚える。 */
class RecordingRequestService implements IRequestService {
	declare readonly _serviceBrand: undefined;
	readonly onDidCompleteRequest = Event.None;
	readonly requests: { readonly url: string; readonly headerNames: readonly string[] }[] = [];
	constructor(private readonly reply: (url: string) => { readonly status: number; readonly body: string } | Error) { }
	async request(options: IRequestOptions, _token: CancellationToken): Promise<IRequestContext> {
		this.requests.push({ url: options.url ?? '', headerNames: Object.keys(options.headers ?? {}) });
		const reply = this.reply(options.url ?? '');
		if (reply instanceof Error) {
			throw reply;
		}
		return { res: { headers: {}, statusCode: reply.status }, stream: bufferToStream(VSBuffer.fromString(reply.body)) };
	}
	async resolveProxy(_url: string): Promise<string | undefined> { return undefined; }
	async lookupAuthorization(_authInfo: AuthInfo): Promise<Credentials | undefined> { return undefined; }
	async lookupKerberosAuthorization(_url: string): Promise<string | undefined> { return undefined; }
	async loadCertificates(): Promise<string[]> { return []; }
}

suite('ParadisVoiceAgentKeysService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(secrets: ISecretStorageService, reply: (url: string) => { readonly status: number; readonly body: string } | Error) {
		const storage = store.add(new InMemoryStorageService());
		const notifications = store.add(new ParadisNotificationsSettingsService(storage, store.add(new PersistedSecretStorage())));
		const requests = new RecordingRequestService(reply);
		const service = store.add(new ParadisVoiceAgentKeysService(secrets, notifications, requests));
		return { service, notifications, requests };
	}

	test('saves keys only in secret storage, shares the ElevenLabs key with the notifications, and deletes them', async () => {
		const secrets = store.add(new PersistedSecretStorage());
		const { service, notifications } = create(secrets, () => ({ status: 200, body: '{}' }));
		await service.whenLoaded();
		const before = [service.hasKey('gemini'), service.hasKey('elevenlabs')];
		const saved = [await service.setKey('gemini', '  gemini-test-key\n'), await service.setKey('elevenlabs', 'eleven-test-key'), await service.setKey('anthropic', 'two words')];
		const after = [service.hasKey('gemini'), service.hasKey('elevenlabs'), service.hasKey('anthropic')];
		const stored = secrets.snapshot();
		const shared = notifications.getAivisSettings().elevenLabsApiKey;
		await service.deleteKey('gemini');
		await service.deleteKey('elevenlabs');
		assert.deepStrictEqual({
			before, saved, after, stored, shared,
			deleted: [service.hasKey('gemini'), service.hasKey('elevenlabs'), secrets.snapshot(), notifications.getAivisSettings().elevenLabsApiKey],
		}, {
			before: [false, false],
			saved: [undefined, undefined, 'malformed'],
			after: [true, true, false],
			stored: { [PARADIS_VOICE_AGENT_KEY_SECRETS.gemini]: 'gemini-test-key' },
			shared: 'eleven-test-key',
			deleted: [false, false, {}, ''],
		});
	});

	test('keeps keys for this launch only where the keychain is not available, and refuses the ElevenLabs key that would stay unencrypted on disk', async () => {
		const secrets = new TestSecretStorageService();
		const { service, notifications } = create(secrets, () => ({ status: 200, body: '{}' }));
		await service.whenLoaded();
		assert.deepStrictEqual({
			sessionOnly: service.isSessionOnly(),
			openai: [await service.setKey('openai', 'openai-test-key'), service.hasKey('openai'), await secrets.get(PARADIS_VOICE_AGENT_KEY_SECRETS.openai)],
			elevenlabs: [await service.setKey('elevenlabs', 'eleven-test-key'), service.hasKey('elevenlabs'), notifications.getAivisSettings().elevenLabsApiKey],
		}, {
			sessionOnly: true,
			openai: [undefined, true, 'openai-test-key'],
			elevenlabs: ['plaintextOnDisk', false, ''],
		});
	});

	test('checks a key with one read-only request and keeps the verdict until the key changes', async () => {
		const secrets = store.add(new PersistedSecretStorage());
		const { service, requests } = create(secrets, url => url.includes('googleapis')
			? { status: 400, body: '{"error":{"message":"API key not valid. Please pass a valid API key.","details":[{"reason":"API_KEY_INVALID"}]}}' }
			: url.includes('anthropic') ? new Error('offline') : { status: 401, body: '' });
		await service.whenLoaded();
		const missing = await service.checkKey('openai', CancellationToken.None);
		await service.setKey('gemini', 'fake-gemini-key');
		await service.setKey('anthropic', 'fake-anthropic-key');
		const verdicts = [await service.checkKey('gemini', CancellationToken.None), await service.checkKey('anthropic', CancellationToken.None)];
		const kept = service.getVerdict('gemini');
		await service.setKey('gemini', 'another-fake-key');
		assert.deepStrictEqual({ missing, verdicts, kept, afterChange: service.getVerdict('gemini'), requests: requests.requests }, {
			missing: undefined,
			verdicts: ['invalid', 'error'],
			kept: 'invalid',
			afterChange: undefined,
			requests: [
				{ url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headerNames: ['x-goog-api-key'] },
				{ url: 'https://api.anthropic.com/v1/models?limit=1', headerNames: ['x-api-key', 'anthropic-version', 'anthropic-dangerous-direct-browser-access'] },
			],
		});
	});
});
