/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// モバイルのリレー（shared process）が term チャネルの `rex-*` を Rex ブリッジへ振り分け、今のターミナルの経路を壊さないこと。

import * as assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IEncryptionService } from '../../../../../platform/encryption/common/encryptionService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ParadisMobileRelayService } from '../../../mobileRelay/node/paradisMobileRelayService.js';
import { PARADIS_REX_TERMINAL_CAPABILITY } from '../../common/paradisRexProtocol.js';

interface IServiceInternals {
	readonly sessions: Map<string, object>;
	handleRexFrame(mobileId: string, payload: Uint8Array): boolean;
}

/** 確立済みのセッションの代わり。送ったものを残す。 */
class FakeSession {
	readonly hasCurrentProtocol = true;
	readonly isOnline = true;
	readonly sent: { ch: string; text: string }[] = [];
	constructor(readonly capabilities: readonly string[]) { }
	async sendFrame(ch: string, _ws: string | undefined, payload: Uint8Array): Promise<void> {
		this.sent.push({ ch, text: new TextDecoder().decode(payload) });
	}
	close(): void { }
}

suite('ParadisRexRelayRouting', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let userData: string;
	setup(async () => {
		userData = join(tmpdir(), `paradis-rex-routing-${generateUuid()}`);
		await fs.mkdir(userData, { recursive: true });
	});
	teardown(async () => {
		await fs.rm(userData, { recursive: true, force: true });
	});

	test('rex-* だけを受け、広告の無いアプリには答えない。今のターミナルの JSON・2 進はそのまま', async () => {
		// 設定の口が無い（= 連携オフ）ので Rex にはつながず、off の一覧を返す
		const service = new ParadisMobileRelayService(userData, {} as IEncryptionService, undefined, undefined, {
			onDidChangeManifest: () => ({ dispose() { } }),
			validate: async () => ({ valid: true, manifestRevision: 1, windowRevision: 1 }),
			manifest: async () => ({ revision: 1, entries: [] }),
		} as never, new NullLogService(), undefined, undefined, undefined, { disableHostResourceSampling: true, readMachineIdHash: async () => undefined });
		const internals = service as unknown as IServiceInternals;
		const modern = new FakeSession([PARADIS_REX_TERMINAL_CAPABILITY]);
		const old = new FakeSession([]);
		internals.sessions.set('modern', modern);
		internals.sessions.set('old', old);
		const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
		try {
			const routed = [
				internals.handleRexFrame('modern', encode({ t: 'rex-watch', on: true })),
				internals.handleRexFrame('old', encode({ t: 'rex-watch', on: true })),
				internals.handleRexFrame('modern', encode({ t: 'input', terminalKey: 't', data: '"rex-', operationId: 'o', protocolVersion: 4 })),
				internals.handleRexFrame('modern', encode({ t: 'ack', terminalKey: 't', epoch: 1, seq: 2 })),
				internals.handleRexFrame('modern', Uint8Array.from([0x50, 0x54, 0x44, 0x01, 0, 0, 0, 0, 0, 0, 0, 0])),
				// 形の違う rex-* は捨てる（今の経路へも流さない）
				internals.handleRexFrame('modern', encode({ t: 'rex-open', pane: 'term-1', epoch: 1 })),
			];
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual({
				routed,
				modern: modern.sent.map(entry => [entry.ch, JSON.parse(entry.text).t, JSON.parse(entry.text).status]),
				old: old.sent.length,
			}, {
				routed: [true, true, false, false, false, true],
				modern: [['term', 'rex-list', 'off']],
				old: 0,
			});
		} finally {
			internals.sessions.clear();
			service.dispose();
		}
	});
});
