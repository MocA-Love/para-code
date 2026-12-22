/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import type { Server } from 'http';
import { AddressInfo } from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	PARADIS_CLI_CLIENT_CLI_FORCE_REMOVE_MS,
	PARADIS_CLI_CLIENT_CLI_READ_MS,
	PARADIS_CLI_CLIENT_CLI_WRITE_MS,
	PARADIS_CLI_CLIENT_SHARED_FORCE_REMOVE_MS,
	PARADIS_CLI_CLIENT_SHARED_READ_MS,
	PARADIS_CLI_CLIENT_SHARED_WRITE_MS,
	PARADIS_CLI_CLIENT_WINDOW_DIALOG_MS,
	PARADIS_CLI_CLIENT_WINDOW_TOUCH_ID_MS,
	paradisCliClientCliTimeout,
	paradisCliClientSharedTimeout,
} from '../../common/paradisCliClientTimeouts.js';
import { paradisCliAuthHttpPost } from '../../node/paradisCliClientAuth.js';
import { PARADIS_MCP_SOCKET_IDLE_TIMEOUT_MS, paradisHoldSocketForLongAnswer } from '../../node/paradisHttpRequestTimeouts.js';

suite('paradisCliClientTimeouts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the outer waits are longer than the inner ones: CLI > server socket hold > shared process > window', () => {
		const windowWrite = PARADIS_CLI_CLIENT_WINDOW_DIALOG_MS + PARADIS_CLI_CLIENT_WINDOW_TOUCH_ID_MS;
		const kinds = [
			{ method: 'whoami', params: undefined },
			{ method: 'tools/call', params: { name: 'read_terminal', arguments: {} } },
			{ method: 'tools/call', params: { name: 'send_terminal_input', arguments: {} } },
			{ method: 'tools/call', params: { name: 'remove_space', arguments: { force: true } } },
		].map(({ method, params }) => [paradisCliClientCliTimeout(method, params), paradisCliClientSharedTimeout(method, params)]);
		assert.deepStrictEqual({
			kinds,
			cliOverShared: kinds.every(([cli, shared]) => cli > shared),
			sharedWriteOverWindow: PARADIS_CLI_CLIENT_SHARED_WRITE_MS > windowWrite,
			sharedForceOverWindow: PARADIS_CLI_CLIENT_SHARED_FORCE_REMOVE_MS > windowWrite,
			// 書く要求は CLI の待ち＋10 秒まで接続を保つ（paradisHoldSocketForLongAnswer）。サーバーの無通信の上限より長い
			holdOverServerIdle: [PARADIS_CLI_CLIENT_CLI_WRITE_MS + 10_000, PARADIS_CLI_CLIENT_CLI_FORCE_REMOVE_MS + 10_000].every(hold => hold > PARADIS_MCP_SOCKET_IDLE_TIMEOUT_MS),
		}, {
			kinds: [
				[PARADIS_CLI_CLIENT_CLI_READ_MS, PARADIS_CLI_CLIENT_SHARED_READ_MS],
				[PARADIS_CLI_CLIENT_CLI_READ_MS, PARADIS_CLI_CLIENT_SHARED_READ_MS],
				[PARADIS_CLI_CLIENT_CLI_WRITE_MS, PARADIS_CLI_CLIENT_SHARED_WRITE_MS],
				[PARADIS_CLI_CLIENT_CLI_FORCE_REMOVE_MS, PARADIS_CLI_CLIENT_SHARED_FORCE_REMOVE_MS],
			],
			cliOverShared: true,
			sharedWriteOverWindow: true,
			sharedForceOverWindow: true,
			holdOverServerIdle: true,
		});
	});

	test('over a real HTTP connection, an answer that comes after the server idle limit still arrives while the socket is held', async function () {
		this.timeout(10_000);
		// 実際の 300 秒・30 秒の代わりに、サーバーの無通信の上限を 200ms、答えを 600ms 後にする
		const serverIdleMs = 200;
		const answerAfterMs = 600;
		const { createServer } = await import('http');
		const listen = async (hold: boolean): Promise<Server> => {
			const server = createServer((req, res) => {
				if (hold) {
					paradisHoldSocketForLongAnswer(req, res, 2_000, serverIdleMs);
				}
				req.resume();
				req.on('end', () => setTimeout(() => {
					if (!res.destroyed) {
						res.writeHead(200, { 'Content-Type': 'application/json' });
						res.end('{"result":"late"}');
					}
				}, answerAfterMs));
			});
			server.timeout = serverIdleMs;
			await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
			return server;
		};
		const post = async (server: Server) => {
			try {
				return await paradisCliAuthHttpPost((server.address() as AddressInfo).port, '/', '{}', {}, 3_000);
			} catch (error) {
				return error instanceof Error ? 'cut' : 'cut';
			} finally {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
		};
		assert.deepStrictEqual({
			held: await post(await listen(true)),
			notHeld: await post(await listen(false)),
		}, {
			held: { status: 200, text: '{"result":"late"}' },
			notHeld: 'cut',
		});
	});
});
