/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウェイクワードと声の登録のモデルを落とす（shared process）。置き場は <userData>/paradis/voiceAgent/models。
// - 落とす前に大きさを窓が知らせ、利用者がオンにしたときだけ落とす（このチャネルは頼まれたときしか通信しない）
// - どのファイルも sha256 を確かめ、合わなければ使わずに消す
// - ReazonSpeech は個別のファイルを公開している場所が無いため、sherpa-onnx の GitHub Releases の tar.bz2 を落として
//   使う 4 ファイルだけを取り出し、tar は消す（macOS の /usr/bin/tar で展開する。この機能は Mac だけ）

import { createHash } from 'crypto';
import { createReadStream, createWriteStream, promises as fs } from 'fs';
import { execFile } from 'child_process';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { join, dirname } from '../../../../base/common/path.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { ParadisSharedProcessContributions } from '../../../common/paradisProcessContributions.js';
import { IParadisModelSource, IParadisVoiceAgentWakeModelFile, PARADIS_VOICE_AGENT_MODEL_SOURCES, PARADIS_VOICE_AGENT_MODELS_CHANNEL, PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED, ParadisVoiceAgentWakeModelsState } from '../common/paradisVoiceAgentWakeModels.js';

export interface IParadisModelDownloadHost {
	readonly fetch: typeof fetch;
	/** tar.bz2 から、指定したパスだけを取り出す。 */
	readonly extract: (archive: string, into: string, members: readonly string[]) => Promise<void>;
}

const defaultHost: IParadisModelDownloadHost = {
	fetch: (input, init) => fetch(input, init),
	extract: (archive, into, members) => new Promise((resolve, reject) => {
		execFile('/usr/bin/tar', ['-xjf', archive, '-C', into, ...members], error => error ? reject(error) : resolve());
	}),
};

async function sha256Of(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) {
		hash.update(chunk as Buffer);
	}
	return hash.digest('hex');
}

export class ParadisVoiceAgentModelsService extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<ParadisVoiceAgentWakeModelsState>());
	readonly onDidChange: Event<ParadisVoiceAgentWakeModelsState> = this._onDidChange.event;

	private state: ParadisVoiceAgentWakeModelsState = { kind: 'missing' };
	private downloading: Promise<void> | undefined;
	private readonly abort = new AbortController();

	constructor(
		readonly modelDir: string,
		private readonly host: IParadisModelDownloadHost = defaultHost,
		private readonly sources: readonly IParadisModelSource[] = PARADIS_VOICE_AGENT_MODEL_SOURCES,
		private readonly pinned: readonly IParadisVoiceAgentWakeModelFile[] = PARADIS_VOICE_AGENT_WAKE_MODEL_FILES_PINNED,
	) {
		super();
		this._register(toDisposable(() => this.abort.abort()));
	}

	/** 今の様子。置き場のファイルの大きさを見る（sha256 は落としたときに確かめてある）。 */
	async getState(): Promise<ParadisVoiceAgentWakeModelsState> {
		if (this.state.kind === 'downloading') {
			return this.state;
		}
		const ready = await this.filesPresent();
		this.state = ready ? { kind: 'ready', modelDir: this.modelDir } : this.state.kind === 'failed' ? this.state : { kind: 'missing' };
		return this.state;
	}

	/** 落とす（利用者が大きさを見てオンにしたときだけ、窓から呼ぶ）。 */
	download(): Promise<void> {
		this.downloading ??= this.run().finally(() => { this.downloading = undefined; });
		return this.downloading;
	}

	/** 落としたモデルを消す。 */
	async remove(): Promise<void> {
		await fs.rm(this.modelDir, { recursive: true, force: true });
		this.setState({ kind: 'missing' });
	}

	private async filesPresent(): Promise<boolean> {
		for (const file of this.pinned) {
			try {
				if ((await fs.stat(join(this.modelDir, file.path))).size !== file.size) {
					return false;
				}
			} catch {
				return false;
			}
		}
		return true;
	}

	private async run(): Promise<void> {
		const total = this.sources.reduce((sum, source) => sum + source.size, 0);
		let received = 0;
		const work = join(this.modelDir, '.download');
		this.setState({ kind: 'downloading', receivedBytes: 0, totalBytes: total });
		try {
			await fs.mkdir(work, { recursive: true, mode: 0o700 });
			for (const source of this.sources) {
				const target = join(work, source.url.split('/').pop()!);
				await this.fetchTo(source, target, bytes => {
					received += bytes;
					this.setState({ kind: 'downloading', receivedBytes: received, totalBytes: total });
				});
				if (await sha256Of(target) !== source.sha256) {
					throw new ModelError('checksum');
				}
				if (source.members) {
					const extracted = join(work, 'extracted');
					await fs.mkdir(extracted, { recursive: true });
					await this.host.extract(target, extracted, Object.keys(source.members));
					for (const [member, path] of Object.entries(source.members)) {
						await this.install(join(extracted, member), path);
					}
					// 使わない分（約 330MB）は残さない
					await fs.rm(target, { force: true });
					await fs.rm(extracted, { recursive: true, force: true });
				} else if (source.path) {
					await this.install(target, source.path);
				}
			}
			await fs.rm(work, { recursive: true, force: true });
			this.setState({ kind: 'ready', modelDir: this.modelDir });
		} catch (error) {
			await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
			this.setState({ kind: 'failed', reason: error instanceof ModelError ? error.reason : (error as NodeJS.ErrnoException)?.code ? 'disk' : 'network' });
		}
	}

	/** 確かめてから置き場へ移す（固定した sha256 と合わなければ使わない）。 */
	private async install(from: string, path: string): Promise<void> {
		const pinned = this.pinned.find(file => file.path === path);
		if (!pinned || await sha256Of(from) !== pinned.sha256) {
			throw new ModelError('checksum');
		}
		const to = join(this.modelDir, path);
		await fs.mkdir(dirname(to), { recursive: true, mode: 0o700 });
		await fs.rename(from, to);
	}

	private async fetchTo(source: IParadisModelSource, target: string, onBytes: (bytes: number) => void): Promise<void> {
		let response: Response;
		try {
			response = await this.host.fetch(source.url, { redirect: 'follow', signal: this.abort.signal });
		} catch {
			throw new ModelError('network');
		}
		if (!response.ok || !response.body) {
			throw new ModelError('network');
		}
		const out = createWriteStream(target, { mode: 0o600 });
		let written = 0;
		try {
			for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
				written += chunk.byteLength;
				if (written > source.size) {
					// 固定した大きさより大きいものは受けない
					throw new ModelError('checksum');
				}
				if (!out.write(chunk)) {
					await new Promise<void>(resolve => out.once('drain', () => resolve()));
				}
				onBytes(chunk.byteLength);
			}
		} finally {
			await new Promise<void>(resolve => out.end(() => resolve()));
		}
	}

	private setState(state: ParadisVoiceAgentWakeModelsState): void {
		this.state = state;
		this._onDidChange.fire(state);
	}
}

class ModelError extends Error {
	constructor(readonly reason: 'network' | 'checksum') {
		super(reason);
	}
}

export class ParadisVoiceAgentModelsChannel implements IServerChannel<string> {
	constructor(private readonly service: ParadisVoiceAgentModelsService) { }

	listen<T>(_ctx: string, event: string): Event<T> {
		if (event === 'onDidChange') {
			return this.service.onDidChange as Event<T>;
		}
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: string, command: string): Promise<T> {
		switch (command) {
			case 'getState': return await this.service.getState() as T;
			case 'download': return await this.service.download() as T;
			case 'remove': return await this.service.remove() as T;
		}
		throw new Error(`Method not found: ${command}`);
	}
}

ParadisSharedProcessContributions.register(PARADIS_VOICE_AGENT_MODELS_CHANNEL, ({ server, accessor }) => {
	const service = new ParadisVoiceAgentModelsService(join(accessor.get(INativeEnvironmentService).userDataPath, 'paradis', 'voiceAgent', 'models'));
	server.registerChannel(PARADIS_VOICE_AGENT_MODELS_CHANNEL, new ParadisVoiceAgentModelsChannel(service));
	return service;
});
