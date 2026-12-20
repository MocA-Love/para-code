/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// モデルを落とす部品。通信はせず、偽の fetch と偽の展開で確かめる（中身は小さな見本の文字列）。

import assert from 'assert';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisVoiceAgentModelsService } from '../../node/paradisVoiceAgentModels.sharedProcess.js';
import { IParadisModelSource, ParadisVoiceAgentWakeModelsState } from '../../common/paradisVoiceAgentWakeModels.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

suite('Paradis voice agent: wake model download', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function setup(served: Record<string, string>, archive: Record<string, string>) {
		const dir = join(tmpdir(), `paradis-voice-models-${generateUuid()}`);
		const sources: IParadisModelSource[] = [
			{ url: 'https://example.invalid/model.tar.bz2', size: served['model.tar.bz2'].length, sha256: sha('ARCHIVE'), members: { 'm/a.onnx': 'reazon/a.onnx' } },
			{ url: 'https://example.invalid/vad.onnx', size: 3, sha256: sha('VAD'), path: 'vad.onnx' },
		];
		const pinned = [{ path: 'reazon/a.onnx', size: 1, sha256: sha('A') }, { path: 'vad.onnx', size: 3, sha256: sha('VAD') }];
		const service = disposables.add(new ParadisVoiceAgentModelsService(dir, {
			fetch: (async (url: string) => new Response(served[url.split('/').pop()!])) as unknown as typeof fetch,
			extract: async (_tar, into, members) => {
				for (const member of members) {
					await fs.mkdir(join(into, 'm'), { recursive: true });
					await fs.writeFile(join(into, member), archive[member]);
				}
			},
		}, sources, pinned));
		const states: string[] = [];
		disposables.add(service.onDidChange((state: ParadisVoiceAgentWakeModelsState) => {
			if (states.at(-1) !== state.kind) {
				states.push(state.kind);
			}
		}));
		return { dir, service, states };
	}

	test('checks every file against the pinned sha256, keeps only the files it uses, and says when it is ready', async () => {
		const { dir, service, states } = await setup({ 'model.tar.bz2': 'ARCHIVE', 'vad.onnx': 'VAD' }, { 'm/a.onnx': 'A' });
		await service.download();
		const listed = (await fs.readdir(dir, { recursive: true })).sort();
		assert.deepStrictEqual({ states, state: (await service.getState()).kind, listed }, {
			states: ['downloading', 'ready'],
			state: 'ready',
			listed: ['reazon', 'reazon/a.onnx', 'vad.onnx'],
		});
		await fs.rm(dir, { recursive: true, force: true });
	});

	test('refuses a file whose sha256 does not match and leaves nothing behind', async () => {
		const { dir, service, states } = await setup({ 'model.tar.bz2': 'ARCHIVE', 'vad.onnx': 'BAD' }, { 'm/a.onnx': 'A' });
		await service.download();
		const left: string[] = await fs.readdir(dir, { recursive: true }).catch(() => []);
		assert.deepStrictEqual({ states, state: await service.getState(), downloadFolderGone: !left.includes('.download') }, {
			states: ['downloading', 'failed'],
			state: { kind: 'failed', reason: 'checksum' },
			downloadFolderGone: true,
		});
		await fs.rm(dir, { recursive: true, force: true });
	});
});
