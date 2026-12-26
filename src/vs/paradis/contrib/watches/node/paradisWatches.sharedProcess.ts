/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 見張りの台帳を shared process に 1 つ置き、窓へのチャネルを開く。
// - 窓（renderer）から足せるのは音声エージェントの見張り（origin: voice）だけ。Bot と外の CLI は、同じ shared process の
//   中から {@link paradisSharedWatchesService} で足す
// - 台帳は <userData>/paradis/watches.json

import { promises as fs } from 'fs';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { ParadisSharedProcessContributions } from '../../../common/paradisProcessContributions.js';
import { isRecord } from '../../../common/paradisGuards.js';
import { paradisWriteFileAtomic } from '../../../node/paradisWriteFileAtomic.js';
import { paradisPaneAgentStatusSource } from '../../agentBrowser/node/paradisPaneAgentStatusSource.js';
import { paradisReportedPaneStatus } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { IParadisWatch, IParadisWatchRequest, PARADIS_WATCHES_CHANNEL, ParadisWatchAction, ParadisWatchTrigger } from '../common/paradisWatches.js';
import { IParadisWatchesStore, ParadisWatchesService } from './paradisWatchesService.js';

const STORE_VERSION = 1;

/** 台帳のファイル（<userData>/paradis/watches.json）。 */
export function createParadisWatchesFileStore(userDataPath: string, writeFileAtomic: (path: string, data: Buffer) => Promise<void> = paradisWriteFileAtomic): IParadisWatchesStore {
	const directory = join(userDataPath, 'paradis');
	const file = join(directory, 'watches.json');
	return {
		async read() {
			let raw: string;
			try {
				raw = await fs.readFile(file, 'utf8');
			} catch {
				return [];
			}
			try {
				const parsed: unknown = JSON.parse(raw);
				return isRecord(parsed) && parsed.version === STORE_VERSION && Array.isArray(parsed.watches) ? parsed.watches as IParadisWatch[] : [];
			} catch {
				return [];
			}
		},
		async write(watches) {
			await fs.mkdir(directory, { recursive: true, mode: 0o700 });
			await writeFileAtomic(file, Buffer.from(JSON.stringify({ version: STORE_VERSION, watches }, undefined, '\t')));
		},
	};
}

/** 窓からのチャネル。窓は音声エージェントの見張りだけを足し・読み・外せる。 */
export class ParadisWatchesChannel implements IServerChannel<string> {

	constructor(private readonly service: ParadisWatchesService) { }

	listen<T>(_ctx: string, event: string): Event<T> {
		switch (event) {
			case 'onDidFire': return this.service.onDidFire as Event<T>;
			case 'onDidChange': return this.service.onDidChange as Event<T>;
		}
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: string, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		switch (command) {
			case 'list':
				await this.service.whenReady();
				return this.service.list('voice') as T;
			case 'add': {
				const raw = isRecord(args[0]) ? args[0] : {};
				// 窓が名乗った元は使わない（窓から足せるのは音声エージェントの見張りだけ）。中身は台帳の側で確かめる
				const request: IParadisWatchRequest = {
					origin: 'voice',
					label: typeof raw.label === 'string' ? raw.label : '',
					...(typeof raw.note === 'string' ? { note: raw.note } : {}),
					trigger: raw.trigger as ParadisWatchTrigger,
					action: raw.action as ParadisWatchAction,
					...(typeof raw.expiresInMs === 'number' ? { expiresInMs: raw.expiresInMs } : {}),
				};
				return await this.service.add(request) as T;
			}
			case 'cancel':
				if (typeof args[0] !== 'string') {
					throw new Error('Invalid argument for cancel');
				}
				return await this.service.cancel(args[0], 'voice') as T;
			case 'claim':
				if (typeof args[0] !== 'string') {
					throw new Error('Invalid argument for claim');
				}
				return this.service.claim(args[0]) as T;
		}
		throw new Error(`Method not found: ${command}`);
	}
}

let shared: ParadisWatchesService | undefined;

/** shared process に 1 つだけの見張りの台帳。登録の前は undefined。Bot・外の CLI・スマホの中継が使う。 */
export function paradisSharedWatchesService(): ParadisWatchesService | undefined {
	return shared;
}

ParadisSharedProcessContributions.register('watches', ({ server, accessor }) => {
	const environmentService = accessor.get(INativeEnvironmentService);
	const service = new ParadisWatchesService(createParadisWatchesFileStore(environmentService.userDataPath), {
		now: () => Date.now(),
		paneStatus: paneToken => {
			const source = paradisPaneAgentStatusSource();
			return source ? paradisReportedPaneStatus(source.getPaneAgentStatus(paneToken)) : 'unknown';
		},
	});
	server.registerChannel(PARADIS_WATCHES_CHANNEL, new ParadisWatchesChannel(service));
	shared = service;
	return toDisposable(() => {
		if (shared === service) {
			shared = undefined;
		}
		service.dispose();
	});
});
