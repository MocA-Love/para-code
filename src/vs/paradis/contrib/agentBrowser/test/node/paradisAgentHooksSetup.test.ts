/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { join } from '../../../../../base/common/path.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_MCP_PORT_FILE_ENV_VAR, PARADIS_PANE_TOKEN_ENV_VAR } from '../../common/paradisAgentBrowser.js';
import { PARADIS_AGENT_HOOK_SCHEMA_VERSION, PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS, PARADIS_CODEX_HOOK_EVENTS, paradisManagedAgentHookCommand, paradisManagedHookDefinition } from '../../common/paradisAgentHooks.js';
import { paradisAntigravityApprovalHookDefinition } from '../../common/paradisAntigravityApproval.js';
import { ParadisAgentHooksReconciler, paradisClaudeManagedHookEvents, paradisGetAntigravityApprovalScriptContent, paradisGetNotifyScriptContent, paradisGetNotifyScriptContentPs1, paradisMergeAgentHooksFile, paradisMergeAgentHooksJson, paradisMergeAntigravityApprovalHookJson, paradisMergeAntigravityHooksFile, paradisMergeAntigravityHooksJson, paradisProbeClaudeVersionOutput, paradisRemoveAgentHooks, paradisRemoveAntigravityHooksJson, paradisRemoveAgentHooksFile, paradisRemoveAgentHooksJson, paradisSupportsClaudeActivityHooks, paradisSupportsClaudeMessageDisplay } from '../../node/paradisAgentHooksSetup.js';
import { paradisWriteFileAtomicSync } from '../../../../node/paradisWriteFileAtomic.js';

const execFileAsync = promisify(execFile);

async function writeNotifyFixture(root: string): Promise<string> {
	const scriptPath = join(root, 'notify.sh');
	await fs.writeFile(scriptPath, paradisGetNotifyScriptContent(), { mode: 0o755 });
	await fs.chmod(scriptPath, 0o755);
	return scriptPath;
}

async function runPipedNotifyScript(scriptPath: string, payloadPath: string, env: NodeJS.ProcessEnv): Promise<void> {
	await execFileAsync('/bin/bash', ['-o', 'pipefail', '-c', 'cat "$PAYLOAD_FILE" | "$HOOK_SCRIPT"'], {
		env: { PATH: process.env['PATH'], HOOK_SCRIPT: scriptPath, PAYLOAD_FILE: payloadPath, ...env },
		timeout: 10_000,
	});
}

suite('ParadisAgentHooksSetup', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('registers only the activity events consumed by the mobile UI', () => {
		assert.deepStrictEqual(PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS.map(event => event.eventName), [
			'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'TeammateIdle', 'PreCompact', 'PostCompact',
		]);
	});

	test('gates activity hooks on the verified Claude Code version', () => {
		assert.deepStrictEqual([
			paradisSupportsClaudeActivityHooks('2.1.206 (Claude Code)'),
			paradisSupportsClaudeActivityHooks('2.1.207 (Claude Code)'),
			paradisSupportsClaudeActivityHooks('2.2.0'),
			paradisSupportsClaudeActivityHooks('not-a-version'),
		], [false, true, true, false]);
	});

	test('keeps the existing MessageDisplay minimum version', () => {
		assert.deepStrictEqual([
			paradisSupportsClaudeMessageDisplay('2.1.204'),
			paradisSupportsClaudeMessageDisplay('2.1.205'),
			paradisSupportsClaudeMessageDisplay('2.1.206'),
		], [false, true, true]);
	});

	test('adds PostModelSwitch only for Claude Code 2.1.251 and later, and keeps it while the version is unknown', () => {
		const names = (versionOutput: string | undefined) => paradisClaudeManagedHookEvents(versionOutput).filter(event => event.eventName === 'PostModelSwitch').map(event => ({ name: event.eventName, retainOnly: event.retainOnly === true }));
		assert.deepStrictEqual({
			older: names('2.1.250 (Claude Code)'),
			supported: names('2.1.251 (Claude Code)'),
			unknown: names(undefined),
		}, { older: [], supported: [{ name: 'PostModelSwitch', retainOnly: false }], unknown: [{ name: 'PostModelSwitch', retainOnly: true }] });
	});

	test('adds the MCP elicitation hooks only for Claude Code 2.1.63 and later, and keeps them while the version is unknown', () => {
		const names = (versionOutput: string | undefined) => paradisClaudeManagedHookEvents(versionOutput).filter(event => event.eventName.startsWith('Elicitation')).map(event => `${event.eventName}${event.matcher !== undefined ? `[${event.matcher}]` : ''}${event.retainOnly === true ? ' (retain)' : ''}`);
		assert.deepStrictEqual({
			older: names('2.1.62 (Claude Code)'),
			supported: names('2.1.63 (Claude Code)'),
			unknown: names(undefined),
		}, {
			older: [],
			supported: ['Elicitation[*]', 'ElicitationResult[*]'],
			unknown: ['Elicitation[*] (retain)', 'ElicitationResult[*] (retain)'],
		});
	});

	// 作業中の Esc で届く hook は Interrupt だけ（2.1.335 で追加。2.1.337・2.1.346 で実測）
	test('adds the Interrupt hook only for Claude Code 2.1.335 and later, and keeps it while the version is unknown', () => {
		const names = (versionOutput: string | undefined) => paradisClaudeManagedHookEvents(versionOutput).filter(event => event.eventName === 'Interrupt').map(event => ({ name: event.eventName, retainOnly: event.retainOnly === true }));
		assert.deepStrictEqual({
			older: names('2.1.334 (Claude Code)'),
			supported: names('2.1.335 (Claude Code)'),
			unknown: names(undefined),
		}, { older: [], supported: [{ name: 'Interrupt', retainOnly: false }], unknown: [{ name: 'Interrupt', retainOnly: true }] });
	});

	test('marks managed commands with the current schema', () => {
		assert.ok(paradisManagedAgentHookCommand().includes(`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}.sh`));
	});

	test('bakes the port file location in for the SSH host, where the env var points at this machine', () => {
		const remote = paradisGetNotifyScriptContent('/home/user/.para-code/paradis-browser-mcp.json');
		const local = paradisGetNotifyScriptContent();

		assert.deepStrictEqual(
			{
				// 接続先版はその場所を直接見る（env は手元のパスのまま届くことがあるため、既定にはしない）
				remoteReadsBakedPath: remote.includes('PORT_FILE="/home/user/.para-code/paradis-browser-mcp.json"'),
				// env を見るのは、焼き込んだ置き場の直下の PC ごとのポートファイルを指しているときだけ
				remoteAcceptsOnlyItsPortsDirectory: remote.includes('"/home/user/.para-code/ports/$SOURCE_PORT_NAME"'),
				// ペイントークンの判定は接続先でも要る（Para Code の外では素通りさせる）
				remoteStillChecksPaneToken: remote.includes('PARA_CODE_TERMINAL_PANE_ID'),
				// 手元版は今までどおり env を見る
				localReadsEnvVar: local.includes('"$PARA_CODE_MCP_PORT_FILE"'),
				localHasNoSourceSelection: !local.includes('SOURCE_PORT_FILE'),
			},
			{
				remoteReadsBakedPath: true,
				remoteAcceptsOnlyItsPortsDirectory: true,
				remoteStillChecksPaneToken: true,
				localReadsEnvVar: true,
				localHasNoSourceSelection: true,
			}
		);
	});

	// 同じ接続先へ2台の PC から繋ぐと、共有のポートファイルは後から繋いだ PC の番号になる。ペインの env が
	// その PC 専用のポートファイルを指していれば、hook はペインを開いた PC へ届く。置き場の外を指す env は
	// 無視して共有のものを読む。
	test('sends an SSH host hook to the PC that opened the pane when several PCs share the host', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(20_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-source-'));
		const received: string[] = [];
		const servers = ['shared', 'own'].map(name => createServer((request, response) => {
			request.resume();
			request.on('end', () => {
				received.push(name);
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end('{"ok":true}');
			});
		}));
		try {
			for (const server of servers) {
				await new Promise<void>((resolve, reject) => {
					server.once('error', reject);
					server.listen(0, '127.0.0.1', resolve);
				});
			}
			const paraCodeDirectory = join(root, '.para-code');
			const sharedPortFile = join(paraCodeDirectory, 'paradis-browser-mcp.json');
			const ownPortFile = join(paraCodeDirectory, 'ports', '0123456789abcdef.json');
			const outsidePortFile = join(root, 'elsewhere', 'ports', '0123456789abcdef.json');
			await fs.mkdir(join(paraCodeDirectory, 'ports'), { recursive: true });
			await fs.mkdir(join(root, 'elsewhere', 'ports'), { recursive: true });
			await fs.writeFile(sharedPortFile, JSON.stringify({ port: (servers[0].address() as AddressInfo).port }));
			await fs.writeFile(ownPortFile, JSON.stringify({ port: (servers[1].address() as AddressInfo).port }));
			await fs.writeFile(outsidePortFile, JSON.stringify({ port: (servers[1].address() as AddressInfo).port }));
			const scriptPath = join(root, 'notify.sh');
			await fs.writeFile(scriptPath, paradisGetNotifyScriptContent(sharedPortFile, 'ssh-remote-host'), { mode: 0o755 });
			const payloadPath = join(root, 'hook.json');
			await fs.writeFile(payloadPath, '{"hook_event_name":"Stop"}');

			for (const portFile of [ownPortFile, undefined, outsidePortFile, join(paraCodeDirectory, 'ports', 'fedcba9876543210.json')]) {
				await runPipedNotifyScript(scriptPath, payloadPath, {
					[PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token',
					...(portFile !== undefined ? { [PARADIS_MCP_PORT_FILE_ENV_VAR]: portFile } : {}),
				});
			}

			// 実在しない PC ごとのポートファイル（まだ置かれていない）も共有のものへ戻る
			assert.deepStrictEqual(received, ['own', 'shared', 'shared', 'shared']);
		} finally {
			for (const server of servers) {
				if (server.listening) {
					await new Promise<void>(resolve => server.close(() => resolve()));
				}
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('marks the hooks it installs on an SSH host as coming from that host', () => {
		// 受け手はこの印だけで「手元では開けない記録」と判断する。綴りで見分けると、
		// 接続先とユーザー名が同じ機械では手元のホーム配下と区別が付かない
		const remote = paradisGetNotifyScriptContent('/home/example/.para-code/paradis-browser-mcp.json', 'ssh-remote-server');
		const local = paradisGetNotifyScriptContent();

		assert.deepStrictEqual(
			{
				remoteNamesItsHost: remote.includes('&host=ssh-remote-server"'),
				localNamesNoHost: !local.includes('&host='),
				// 印を付けずに置いた接続先版は、これまでどおり印無しで届く（旧版が残っていても壊れない）
				unmarkedRemoteNamesNoHost: !paradisGetNotifyScriptContent('/home/example/.para-code/paradis-browser-mcp.json').includes('&host='),
			},
			{ remoteNamesItsHost: true, localNamesNoHost: true, unmarkedRemoteNamesNoHost: true }
		);
	});

	test('migrates older-schema managed hooks to the current schema without removing user hooks', () => {
		const schema1Command = '[ -x "$HOME/.para-code/hooks/notify-v1.sh" ] && "$HOME/.para-code/hooks/notify-v1.sh" || true';
		const userHook = { type: 'command', command: '/tmp/user-hook.sh' };
		const existing = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: schema1Command }, userHook] }] } });
		const merged = paradisMergeAgentHooksJson(existing, [{ eventName: 'Stop' }]);

		assert.strictEqual(PARADIS_AGENT_HOOK_SCHEMA_VERSION, 5);
		assert.ok(merged !== undefined);
		const parsed = JSON.parse(merged) as { hooks: Record<string, readonly { hooks: readonly { command: string }[] }[]> };
		assert.deepStrictEqual(parsed.hooks.Stop.flatMap(definition => definition.hooks.map(hook => hook.command)), [
			'/tmp/user-hook.sh',
			paradisManagedAgentHookCommand(),
		]);
		assert.ok(!merged.includes('notify-v1.sh'));
	});

	test('drains a large stdin payload before exiting outside Para Code', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(15_000);
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-drain-'));
		try {
			const scriptPath = await writeNotifyFixture(root);
			const payloadPath = join(root, 'large-hook.json');
			await fs.writeFile(payloadPath, Buffer.alloc(8 * 1024 * 1024, 0x78));

			await runPipedNotifyScript(scriptPath, payloadPath, {});
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('falls back to a bodyless request after draining an oversized active payload', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(15_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-oversize-'));
		const requests: { method: string | undefined; bodyBytes: number }[] = [];
		const server = createServer((request, response) => {
			let bodyBytes = 0;
			request.on('data', chunk => bodyBytes += Buffer.byteLength(chunk));
			request.on('end', () => {
				requests.push({ method: request.method, bodyBytes });
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end('{"ok":true}');
			});
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(0, '127.0.0.1', resolve);
			});
			const port = (server.address() as AddressInfo).port;
			const portFilePath = join(root, 'mcp-port.json');
			await fs.writeFile(portFilePath, JSON.stringify({ port }));
			const scriptPath = await writeNotifyFixture(root);
			const payloadPath = join(root, 'oversized-hook.json');
			const tempDirectory = join(root, 'tmp');
			const binDirectory = join(root, 'bin');
			const capturedSpoolSizePath = join(root, 'captured-spool-size.txt');
			await fs.mkdir(tempDirectory);
			await fs.mkdir(binDirectory);
			const wcPath = join(binDirectory, 'wc');
			await fs.writeFile(wcPath, [
				'#!/bin/sh',
				'BYTES=$(/usr/bin/wc -c)',
				'printf \'%s\' "$BYTES" >"$CAPTURED_SPOOL_SIZE"',
				'printf \'%s\' "$BYTES"',
				'',
			].join('\n'), { mode: 0o755 });
			await fs.chmod(wcPath, 0o755);
			const prefix = '{"hook_event_name":"PostToolUse","padding":"';
			await fs.writeFile(payloadPath, `${prefix}${'x'.repeat(4 * 1024 * 1024)}"}`);

			await runPipedNotifyScript(scriptPath, payloadPath, {
				[PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token',
				[PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath,
				TMPDIR: tempDirectory,
				PATH: `${binDirectory}:${process.env['PATH']}`,
				CAPTURED_SPOOL_SIZE: capturedSpoolSizePath,
			});

			assert.deepStrictEqual(requests, [{ method: 'GET', bodyBytes: 0 }]);
			assert.strictEqual(Number(await fs.readFile(capturedSpoolSizePath, 'utf8')), 4 * 1024 * 1024 + 1, 'the spool must retain only enough bytes to detect overflow');
			assert.deepStrictEqual(await fs.readdir(tempDirectory), [], 'the private spool file must be removed on exit');
		} finally {
			if (server.listening) {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('preserves a small active payload as an exact POST body', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(15_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-post-'));
		let received: { method: string | undefined; body: string; authorization: string | undefined; tokenInUrl: boolean } | undefined;
		const server = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', chunk => chunks.push(Buffer.from(chunk)));
			request.on('end', () => {
				received = { method: request.method, body: Buffer.concat(chunks).toString('utf8'), authorization: request.headers.authorization, tokenInUrl: (request.url ?? '').includes('pane-token') };
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end('{"ok":true}');
			});
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(0, '127.0.0.1', resolve);
			});
			const portFilePath = join(root, 'mcp-port.json');
			await fs.writeFile(portFilePath, JSON.stringify({ port: (server.address() as AddressInfo).port }));
			const scriptPath = await writeNotifyFixture(root);
			const payloadPath = join(root, 'small-hook.json');
			const payload = '{"hook_event_name":"Stop","message":"完了"}';
			await fs.writeFile(payloadPath, payload);

			await runPipedNotifyScript(scriptPath, payloadPath, {
				[PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token',
				[PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath,
			});

			// The token travels in a header read from stdin, never in the URL or curl's argv.
			assert.deepStrictEqual(received, { method: 'POST', body: payload, authorization: 'Bearer pane-token', tokenInUrl: false });
		} finally {
			if (server.listening) {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('takes the event from the first hook_event_name, falls back to type, and keeps only query-safe characters', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(15_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-event-'));
		const events: (string | null)[] = [];
		const server = createServer((request, response) => {
			request.resume();
			request.on('end', () => {
				events.push(new URL(request.url ?? '', 'http://localhost').searchParams.get('event'));
				response.writeHead(200);
				response.end('{}');
			});
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(0, '127.0.0.1', resolve);
			});
			const portFilePath = join(root, 'mcp-port.json');
			// 整形された（複数行の）ポートファイルでも読める
			await fs.writeFile(portFilePath, `{\n  "protocolVersion": 1,\n  "port" : ${(server.address() as AddressInfo).port}\n}\n`);
			const scriptPath = await writeNotifyFixture(root);
			const payloadPath = join(root, 'hook.json');
			for (const payload of [
				// ツールの入力の中の（エスケープされた）イベント名は拾わない
				'{"tool_input":{"command":"echo \\"hook_event_name\\":\\"Stop\\""},"hook_event_name":"PreToolUse"}',
				// Codex の legacy notify は type。最初の type を使う
				'{"type":"agent-turn-complete","input":[{"type":"text"}]}',
				// 空のイベント名は type へ回す
				'{"hook_event_name":"","type":"fallback"}',
				'{"hook_event_name":"a b/c?d"}',
				// 使える文字が残らなければ送らない
				'{"hook_event_name":"???"}',
			]) {
				await fs.writeFile(payloadPath, payload);
				await runPipedNotifyScript(scriptPath, payloadPath, {
					[PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token',
					[PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath,
				});
			}

			assert.deepStrictEqual(events, ['PreToolUse', 'agent-turn-complete', 'fallback', 'abcd']);
		} finally {
			if (server.listening) {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('reads the Antigravity CLI camelCase event name and never writes to stdout', async function () {
		// agy は PreToolUse の hook が `{}` を出力するとツールの実行を拒否する（2026-11-12 に実測）。notify スクリプトは
		// Para Code の外・Para Code に届かない・届いた、どの場合も stdout に何も書いてはいけない
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(20_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hook-agy-'));
		const events: (string | null)[] = [];
		const server = createServer((request, response) => {
			request.resume();
			request.on('end', () => {
				events.push(new URL(request.url ?? '', 'http://localhost').searchParams.get('event'));
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end('{"ok":true}');
			});
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(0, '127.0.0.1', resolve);
			});
			const portFilePath = join(root, 'mcp-port.json');
			await fs.writeFile(portFilePath, JSON.stringify({ port: (server.address() as AddressInfo).port }));
			const scriptPath = await writeNotifyFixture(root);
			const payloadPath = join(root, 'hook.json');
			const run = async (env: NodeJS.ProcessEnv) => (await execFileAsync('/bin/sh', ['-c', 'cat "$PAYLOAD_FILE" | "$HOOK_SCRIPT"'], {
				env: { PATH: process.env['PATH'], HOOK_SCRIPT: scriptPath, PAYLOAD_FILE: payloadPath, ...env },
				timeout: 10_000,
			})).stdout;
			const stdouts: string[] = [];
			// agy 1.5.6 の PreToolUse と Stop の形（値は伏せた）
			for (const payload of [
				'{"conversationId":"c1","cwd":"/repo","hookEventName":"PreToolUse","stepIdx":2,"toolCall":{"args":{"CommandLine":"ls -a"},"id":"call_1","name":"run_command"},"transcriptPath":"/Users/example/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl"}',
				'{"conversationId":"c1","cwd":"/repo","error":"","fullyIdle":true,"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL"}',
			]) {
				await fs.writeFile(payloadPath, payload);
				stdouts.push(await run({ [PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token', [PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath }));
				// Para Code のターミナルの外
				stdouts.push(await run({}));
				// Para Code に届かない（ポートファイルが無い。控えに回る）
				stdouts.push(await run({ [PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token', [PARADIS_MCP_PORT_FILE_ENV_VAR]: join(root, 'missing', 'mcp-port.json') }));
			}

			assert.deepStrictEqual({ events, stdouts }, { events: ['PreToolUse', 'Stop'], stdouts: ['', '', '', '', '', ''] });
		} finally {
			if (server.listening) {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('the PowerShell hook reads the Antigravity CLI camelCase event name and keeps its session in the spool', () => {
		const script = paradisGetNotifyScriptContentPs1();
		assert.match(script, /\[regex\]::Match\(\$inputJson, '"hookEventName"/);
		assert.match(script, /@\('session_id', 'conversationId'\), @\('transcript_path', 'transcriptPath'\)/);
	});

	test('the Antigravity CLI approval script prints only an allow or a deny decision, and nothing on every other path', async function () {
		// agy は PreToolUse の hook が `{}` を出力するとツールの実行を拒否する（2026-11-12 に実測）。許可のスクリプトが書いてよいのは
		// 受け口が答えを返したときの 2 通りだけで、それ以外（Para Code の外・届かない・待たない・知らない返事）は何も書かない
		if (process.platform === 'win32') {
			this.skip();
		}
		this.timeout(30_000);
		const { createServer } = await import('http');
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agy-approval-'));
		const id = 'a'.repeat(32);
		let scenario: { register: string; wait: string; hookFails?: boolean } = { register: 'none', wait: 'none' };
		const requests: string[] = [];
		const server = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', chunk => chunks.push(chunk));
			request.on('end', () => {
				const url = new URL(request.url ?? '', 'http://localhost');
				const body = Buffer.concat(chunks).toString('utf8');
				const auth = request.headers.authorization === 'Bearer pane-token' ? '' : ' (no token)';
				const name = url.pathname === '/agent-hook' ? `hook:${url.searchParams.get('event')}` : url.pathname.slice('/antigravity-approval/v1/'.length) + (url.searchParams.has('id') ? `:${url.searchParams.get('id')}` : '') + (url.searchParams.has('limit') ? `:${url.searchParams.get('limit')}` : '');
				requests.push(`${name}${body.includes('"call_1"') ? ' +body' : ''}${auth}`);
				if (scenario.hookFails && name === 'hook:PermissionRequest') {
					response.writeHead(503);
					response.end();
					return;
				}
				response.writeHead(200, { 'Content-Type': 'text/plain' });
				response.end(url.pathname.endsWith('/register') ? scenario.register : url.pathname.endsWith('/wait') ? scenario.wait : '{"ok":true}');
			});
		});
		try {
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject);
				server.listen(0, '127.0.0.1', resolve);
			});
			const portFilePath = join(root, 'mcp-port.json');
			await fs.writeFile(portFilePath, JSON.stringify({ port: (server.address() as AddressInfo).port }));
			const scriptPath = join(root, 'approval.sh');
			await fs.writeFile(scriptPath, paradisGetAntigravityApprovalScriptContent(), { mode: 0o755 });
			const payloadPath = join(root, 'hook.json');
			// agy 1.5.6 の PreToolUse の形（値は伏せた）
			await fs.writeFile(payloadPath, '{"conversationId":"c1","cwd":"/repo","hookEventName":"PreToolUse","stepIdx":2,"toolCall":{"args":{"CommandLine":"ls -a"},"id":"call_1","name":"run_command"}}');
			const inPane = { [PARADIS_PANE_TOKEN_ENV_VAR]: 'pane-token', [PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath };
			// 引数は hooks.json の handler の `timeout`（秒）
			const run = async (next: typeof scenario, env: NodeJS.ProcessEnv = inPane, hookTimeout = '150') => {
				scenario = next;
				requests.length = 0;
				const stdout = (await execFileAsync('/bin/sh', ['-c', 'cat "$PAYLOAD_FILE" | "$HOOK_SCRIPT" $HOOK_TIMEOUT'], {
					env: { PATH: process.env['PATH'], HOOK_SCRIPT: scriptPath, PAYLOAD_FILE: payloadPath, HOOK_TIMEOUT: hookTimeout, ...env },
					timeout: 10_000,
				})).stdout;
				return { stdout, requests: [...requests] };
			};
			assert.deepStrictEqual({
				allow: await run({ register: `wait:${id}`, wait: 'allow' }),
				deny: await run({ register: `wait:${id}`, wait: 'deny' }),
				notHeld: await run({ register: 'none', wait: 'allow' }),
				badId: await run({ register: 'wait:../x', wait: 'allow' }),
				unknownAnswer: await run({ register: `wait:${id}`, wait: '{}' }),
				noAnswer: await run({ register: `wait:${id}`, wait: 'none' }),
				noCard: await run({ register: `wait:${id}`, wait: 'allow', hookFails: true }),
				outsidePane: await run({ register: `wait:${id}`, wait: 'allow' }, {}),
				noPortFile: await run({ register: `wait:${id}`, wait: 'allow' }, { ...inPane, [PARADIS_MCP_PORT_FILE_ENV_VAR]: join(root, 'missing.json') }),
				// 待つ上限の設定が 0（timeout 30 秒）でも聞き、待たないのは Para Code が決める。timeout の無い・短すぎる・形の違う呼び出しは聞かない
				noWaitSetting: await run({ register: 'none', wait: 'allow' }, inPane, '30'),
				noTimeout: await run({ register: `wait:${id}`, wait: 'allow' }, inPane, ''),
				tooShort: await run({ register: `wait:${id}`, wait: 'allow' }, inPane, '20'),
				notANumber: await run({ register: `wait:${id}`, wait: 'allow' }, inPane, '1e3'),
			}, {
				allow: { stdout: '{"decision":"allow"}\n', requests: ['register:150 +body', 'hook:PermissionRequest +body', `wait:${id}`] },
				deny: { stdout: '{"decision":"deny","reason":"The user declined this tool call from Para Code."}\n', requests: ['register:150 +body', 'hook:PermissionRequest +body', `wait:${id}`, 'hook:PermissionDenied +body'] },
				notHeld: { stdout: '', requests: ['register:150 +body'] },
				badId: { stdout: '', requests: ['register:150 +body'] },
				unknownAnswer: { stdout: '', requests: ['register:150 +body', 'hook:PermissionRequest +body', `wait:${id}`] },
				noAnswer: { stdout: '', requests: ['register:150 +body', 'hook:PermissionRequest +body', `wait:${id}`] },
				noCard: { stdout: '', requests: ['register:150 +body', 'hook:PermissionRequest +body'] },
				outsidePane: { stdout: '', requests: [] },
				noPortFile: { stdout: '', requests: [] },
				noWaitSetting: { stdout: '', requests: ['register:30 +body'] },
				noTimeout: { stdout: '', requests: [] },
				tooShort: { stdout: '', requests: [] },
				notANumber: { stdout: '', requests: [] },
			});
		} finally {
			if (server.listening) {
				await new Promise<void>(resolve => server.close(() => resolve()));
			}
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('places the Antigravity CLI approval hook beside the notification hook, keeps the user\'s own, and takes it out with the rest', () => {
		const approval = paradisAntigravityApprovalHookDefinition(120_000);
		const user = { 'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] }] } };
		const merged = paradisMergeAntigravityApprovalHookJson(JSON.stringify(user, undefined, 2))!;
		const disabled = JSON.stringify({ 'para-code-approval': { enabled: false, PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: '$HOME/.para-code/hooks/antigravity-approval-v1.sh' }] }] } });
		const someoneElses = JSON.stringify({ 'para-code-approval': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: './mine.sh' }] }] } });
		const newer = JSON.stringify({ 'para-code-approval': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '$HOME/.para-code/hooks/antigravity-approval-v99.sh' }] }] } });
		const both = paradisMergeAntigravityApprovalHookJson(paradisMergeAntigravityHooksJson(JSON.stringify(user))!)!;
		// 利用者が同じ名前に自分の handler を足したもの: 置き換えず、外すときは Para Code の handler だけを外す
		const ours = { type: 'command', command: '$HOME/.para-code/hooks/antigravity-approval-v1.sh' };
		const mine = { type: 'command', command: './lint.sh' };
		const mixed = JSON.stringify({ 'para-code-approval': { enabled: true, PreToolUse: [{ matcher: 'run_command', hooks: [ours, mine] }, { matcher: 'edit_file', hooks: [ours] }] } });
		assert.deepStrictEqual({
			merged: JSON.parse(merged),
			again: paradisMergeAntigravityApprovalHookJson(merged) === merged,
			// 待つ上限を変えたら timeout と引数を置き直す（版 1 のスクリプトを呼ぶものも今の版へ）
			longerWait: JSON.parse(paradisMergeAntigravityApprovalHookJson(merged, 600_000)!)['para-code-approval'],
			fromVersion1: JSON.parse(paradisMergeAntigravityApprovalHookJson(JSON.stringify({ 'para-code-approval': { PreToolUse: [{ matcher: 'run_command', hooks: [ours] }] } }))!)['para-code-approval'],
			keepsDisabled: JSON.parse(paradisMergeAntigravityApprovalHookJson(disabled)!)['para-code-approval'],
			someoneElses: paradisMergeAntigravityApprovalHookJson(someoneElses) === someoneElses,
			newer: paradisMergeAntigravityApprovalHookJson(newer) === newer,
			unparseable: paradisMergeAntigravityApprovalHookJson('{'),
			bothNames: Object.keys(JSON.parse(both)),
			removedBoth: JSON.parse(paradisRemoveAntigravityHooksJson(both)!),
			removeSomeoneElses: paradisRemoveAntigravityHooksJson(someoneElses) === someoneElses,
			mergeMixed: paradisMergeAntigravityApprovalHookJson(mixed) === mixed,
			removedMixed: JSON.parse(paradisRemoveAntigravityHooksJson(mixed)!),
		}, {
			merged: { ...user, 'para-code-approval': approval },
			again: true,
			longerWait: paradisAntigravityApprovalHookDefinition(600_000),
			fromVersion1: approval,
			keepsDisabled: { enabled: false, ...approval },
			someoneElses: true,
			newer: true,
			unparseable: undefined,
			bothNames: ['lint-checker', 'para-code', 'para-code-approval'],
			removedBoth: user,
			removeSomeoneElses: true,
			mergeMixed: true,
			removedMixed: { 'para-code-approval': { enabled: true, PreToolUse: [{ matcher: 'run_command', hooks: [mine] }] } },
		});
	});

	test('places the Antigravity CLI named hook next to the user\'s hooks and takes only it out again', () => {
		const command = paradisManagedAgentHookCommand();
		const handler = { type: 'command', command };
		const ours = {
			SessionStart: [handler],
			PreInvocation: [handler],
			PostInvocation: [handler],
			PreToolUse: [{ matcher: '*', hooks: [handler] }],
			PostToolUse: [{ matcher: '*', hooks: [handler] }],
			Stop: [handler],
		};
		const user = { 'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] }] } };
		const merged = paradisMergeAntigravityHooksJson(JSON.stringify(user, undefined, 2), command)!;
		const disabled = JSON.stringify({ ...user, 'para-code': { enabled: false, Stop: [{ type: 'command', command: '$HOME/.para-code/hooks/notify-v1.sh' }] } });
		const someoneElses = JSON.stringify({ 'para-code': { Stop: [{ type: 'command', command: './mine.sh' }] } });
		const newer = JSON.stringify({ 'para-code': { Stop: [{ type: 'command', command: `$HOME/.para-code/hooks/notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION + 1}.sh` }] } });
		assert.deepStrictEqual({
			merged: JSON.parse(merged),
			again: paradisMergeAntigravityHooksJson(merged, command) === merged,
			fromMissing: JSON.parse(paradisMergeAntigravityHooksJson(undefined, command)!),
			keepsDisabled: JSON.parse(paradisMergeAntigravityHooksJson(disabled, command)!)['para-code'].enabled,
			someoneElses: paradisMergeAntigravityHooksJson(someoneElses, command) === someoneElses,
			newer: paradisMergeAntigravityHooksJson(newer, command) === newer,
			unparseable: paradisMergeAntigravityHooksJson('{', command),
			removed: JSON.parse(paradisRemoveAntigravityHooksJson(merged)!),
			removeSomeoneElses: paradisRemoveAntigravityHooksJson(someoneElses) === someoneElses,
		}, {
			merged: { ...user, 'para-code': ours },
			again: true,
			fromMissing: { 'para-code': ours },
			keepsDisabled: false,
			someoneElses: true,
			newer: true,
			unparseable: undefined,
			removed: user,
			removeSomeoneElses: true,
		});
	});

	test('puts the Antigravity CLI hook only where agy has made its config folder, and removing leaves a missing file missing', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-agy-'));
		try {
			const withoutAgy = join(root, 'no-agy', '.gemini', 'config', 'hooks.json');
			const withAgy = join(root, 'agy', '.gemini', 'config', 'hooks.json');
			await fs.mkdir(join(root, 'agy', '.gemini', 'config'), { recursive: true });
			await paradisMergeAntigravityHooksFile(withoutAgy, undefined);
			await paradisMergeAntigravityHooksFile(withAgy, undefined);
			const installed = Object.keys(JSON.parse(await fs.readFile(withAgy, 'utf8')));
			await paradisRemoveAgentHooks(undefined, { claudeSettingsPath: join(root, 'settings.json'), codexHooksPath: join(root, 'codex-hooks.json'), antigravityHooksPath: withAgy });
			assert.deepStrictEqual({
				noAgyFolder: await fs.stat(join(root, 'no-agy')).then(() => true, () => false),
				installed,
				afterRemove: JSON.parse(await fs.readFile(withAgy, 'utf8')),
			}, { noAgyFolder: false, installed: process.platform === 'win32' ? ['para-code'] : ['para-code', 'para-code-approval'], afterRemove: {} });
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('PowerShell hook drains stdin on inactive exits and uses the oversized fallback', () => {
		const script = paradisGetNotifyScriptContentPs1();
		assert.match(script, /function Drain-StandardInput/);
		assert.match(script, /Drain-StandardInput\r\n\s*exit 0/);
		assert.match(script, /function Read-BoundedStandardInput/);
		assert.match(script, /\$captureLimit = 4194305/);
		assert.match(script, /if \(\$bodyBytes\.Length -gt 4194304\)/);
		assert.match(script, /Invoke-RestMethod -Method Get -Uri \$hookUri -Headers \$hookHeaders/);
		assert.doesNotMatch(script, /pane=/);
		// 控えにも Notification の種類を残す（読み戻した許可待ちの判定を、その場で受けたときと揃える）
		assert.match(script, /\$parsed\.notification_type -cmatch '\^\[a-z_\]\{1,64\}\$'\) \{ \$payload\['notification_type'\] = \$parsed\.notification_type \}/);
	});

	test('reinstalling leaves its hooks where they are, so Codex trust keyed by position stays valid', () => {
		// Codex は hook の信頼を `<path>:<event>:<定義の位置>:<hookの位置>` で覚えている。
		// 自hookの後ろにユーザーの hook があっても、設置し直しで位置が動いてはいけない
		const userEarlier = { hooks: [{ type: 'command', command: '/tmp/user-earlier.sh' }] };
		const userLater = { hooks: [{ type: 'command', command: '/tmp/user-later.sh' }] };
		const hooks: Record<string, unknown[]> = {};
		for (const event of PARADIS_CODEX_HOOK_EVENTS) {
			hooks[event.eventName] = [paradisManagedHookDefinition(event)];
		}
		hooks.Stop = [userEarlier, paradisManagedHookDefinition({ eventName: 'Stop' }), userLater];
		hooks.SessionStart = [paradisManagedHookDefinition({ eventName: 'SessionStart' }), userLater];
		const existing = JSON.stringify({ hooks }, undefined, 2);

		assert.strictEqual(paradisMergeAgentHooksJson(existing, PARADIS_CODEX_HOOK_EVENTS), existing);
	});

	test('upgrades an older-schema hook in the same position and drops duplicates after it', () => {
		const schema1Command = '[ -x "$HOME/.para-code/hooks/notify-v1.sh" ] && "$HOME/.para-code/hooks/notify-v1.sh" || true';
		const userHook = { hooks: [{ type: 'command', command: '/tmp/user-hook.sh' }] };
		const existing = JSON.stringify({
			hooks: {
				Stop: [
					{ hooks: [{ type: 'command', command: schema1Command }] },
					userHook,
					{ hooks: [{ type: 'command', command: paradisManagedAgentHookCommand() }] },
				],
			},
		});
		const merged = paradisMergeAgentHooksJson(existing, [{ eventName: 'Stop' }]);
		assert.ok(merged !== undefined);
		assert.deepStrictEqual(JSON.parse(merged), {
			hooks: { Stop: [paradisManagedHookDefinition({ eventName: 'Stop' }), userHook] },
		});
	});

	test('removing takes out only Para Code hooks, keeps user hooks and other settings, and is a no-op when none are there', () => {
		const userHook = { type: 'command', command: '/tmp/user-hook.sh' };
		const existing = JSON.stringify({
			model: 'opus',
			hooks: {
				Stop: [paradisManagedHookDefinition({ eventName: 'Stop' }), { hooks: [userHook] }],
				SessionStart: [paradisManagedHookDefinition({ eventName: 'SessionStart' })],
				PreToolUse: [{ matcher: '*', hooks: [userHook, { type: 'command', command: paradisManagedAgentHookCommand() }] }],
			},
		}, undefined, 2);
		const removed = paradisRemoveAgentHooksJson(existing);
		assert.ok(removed !== undefined);
		const userOnly = JSON.stringify({ hooks: { Stop: [{ hooks: [userHook] }] } }, undefined, 2);
		assert.deepStrictEqual({
			removed: JSON.parse(removed),
			again: paradisRemoveAgentHooksJson(removed) === removed,
			userOnlyUntouched: paradisRemoveAgentHooksJson(userOnly) === userOnly,
			unparseable: paradisRemoveAgentHooksJson('{ broken'),
		}, {
			removed: {
				model: 'opus',
				hooks: {
					Stop: [{ hooks: [userHook] }],
					PreToolUse: [{ matcher: '*', hooks: [userHook] }],
				},
			},
			again: true,
			userOnlyUntouched: true,
			unparseable: undefined,
		});
	});

	test('removing from the hook files leaves a missing file missing', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-remove-'));
		try {
			const claudeSettingsPath = join(root, '.claude', 'settings.json');
			const codexHooksPath = join(root, '.codex', 'hooks.json');
			await fs.mkdir(join(root, '.codex'), { recursive: true });
			await fs.writeFile(codexHooksPath, JSON.stringify({ hooks: { Stop: [paradisManagedHookDefinition({ eventName: 'Stop' })] } }, undefined, 2) + '\n');

			await paradisRemoveAgentHooks(undefined, { claudeSettingsPath, codexHooksPath });

			const claudeExists = await fs.stat(claudeSettingsPath).then(() => true, () => false);
			assert.deepStrictEqual({ claudeExists, codex: await fs.readFile(codexHooksPath, 'utf8') }, {
				claudeExists: false,
				codex: JSON.stringify({ hooks: {} }, undefined, 2) + '\n',
			});
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('writes the settings file through a temp file, keeping a symlink and the original mode', async function () {
		if (process.platform === 'win32') {
			this.skip(); // symlink と mode の扱いが違う
		}
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-atomic-'));
		try {
			const realDir = join(root, 'dotfiles');
			const linkDir = join(root, 'home');
			await fs.mkdir(realDir);
			await fs.mkdir(linkDir);
			const realFile = join(realDir, 'settings.json');
			const link = join(linkDir, 'settings.json');
			await fs.writeFile(realFile, '{"old":true}\n');
			await fs.chmod(realFile, 0o600);
			await fs.symlink(realFile, link);
			const newFile = join(linkDir, 'new.json');

			paradisWriteFileAtomicSync(link, '{"new":true}\n');
			paradisWriteFileAtomicSync(newFile, '{"created":true}\n');

			assert.deepStrictEqual({
				linkIsSymlink: (await fs.lstat(link)).isSymbolicLink(),
				content: await fs.readFile(link, 'utf8'),
				mode: (await fs.stat(realFile)).mode & 0o777,
				created: await fs.readFile(newFile, 'utf8'),
				leftovers: [...await fs.readdir(realDir), ...await fs.readdir(linkDir)].filter(name => name.endsWith('.tmp')),
			}, {
				linkIsSymlink: true,
				content: '{"new":true}\n',
				mode: 0o600,
				created: '{"created":true}\n',
				leftovers: [],
			});
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('leaves a read-only settings file alone instead of replacing it', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-readonly-'));
		try {
			const file = join(root, 'settings.json');
			await fs.writeFile(file, '{"locked":true}\n');
			await fs.chmod(file, 0o444);

			let code: string | undefined;
			try {
				paradisWriteFileAtomicSync(file, '{"new":true}\n');
			} catch (error) {
				code = (error as NodeJS.ErrnoException).code;
			}

			assert.deepStrictEqual({
				code,
				content: await fs.readFile(file, 'utf8'),
				mode: (await fs.stat(file)).mode & 0o777,
				leftovers: (await fs.readdir(root)).filter(name => name.endsWith('.tmp')),
			}, {
				code: 'EACCES',
				content: '{"locked":true}\n',
				mode: 0o444,
				leftovers: [],
			});
		} finally {
			await fs.chmod(join(root, 'settings.json'), 0o644).catch(() => undefined);
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('writes in place for hard links, for a directory it cannot add files to, and follows a dangling symlink chain', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-inplace-'));
		const lockedDir = join(root, 'locked');
		try {
			// ハードリンク: 差し替えると片方だけ新しくなる
			const original = join(root, 'settings.json');
			const hardLink = join(root, 'settings-link.json');
			await fs.writeFile(original, 'old');
			await fs.link(original, hardLink);
			const inodeBefore = (await fs.stat(original)).ino;
			paradisWriteFileAtomicSync(original, 'hard');

			// 一時ファイルを作れないディレクトリ（ファイル自体には書ける）
			await fs.mkdir(lockedDir);
			const lockedFile = join(lockedDir, 'hooks.json');
			await fs.writeFile(lockedFile, 'old');
			await fs.chmod(lockedDir, 0o555);
			paradisWriteFileAtomicSync(lockedFile, 'locked');
			await fs.chmod(lockedDir, 0o755);

			// 多段の symlink で、最後のリンク先がまだ無い
			const first = join(root, 'first.json');
			const second = join(root, 'second.json');
			const finalTarget = join(root, 'final.json');
			await fs.symlink(second, first);
			await fs.symlink(finalTarget, second);
			paradisWriteFileAtomicSync(first, 'chain');

			assert.deepStrictEqual({
				hardLinkContent: await fs.readFile(hardLink, 'utf8'),
				sameInode: (await fs.stat(original)).ino === inodeBefore,
				lockedContent: await fs.readFile(lockedFile, 'utf8'),
				firstIsSymlink: (await fs.lstat(first)).isSymbolicLink(),
				secondIsSymlink: (await fs.lstat(second)).isSymbolicLink(),
				finalContent: await fs.readFile(finalTarget, 'utf8'),
				leftovers: [...await fs.readdir(root), ...await fs.readdir(lockedDir)].filter(name => name.endsWith('.tmp')),
			}, {
				hardLinkContent: 'hard',
				sameInode: true,
				lockedContent: 'locked',
				firstIsSymlink: true,
				secondIsSymlink: true,
				finalContent: 'chain',
				leftovers: [],
			});
		} finally {
			await fs.chmod(lockedDir, 0o755).catch(() => undefined);
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('does not let an older process replace newer managed hooks', () => {
		const newerCommand = paradisManagedAgentHookCommand().replace(
			`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}.sh`,
			`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION + 1}.sh`,
		);
		const existing = JSON.stringify({ hooks: { FutureEvent: [{ hooks: [{ type: 'command', command: newerCommand }] }] } }, undefined, 2);
		assert.strictEqual(paradisMergeAgentHooksJson(existing, PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS), existing);
	});

	test('does not rewrite a file ending in a newline when it has newer hooks or nothing to remove', async () => {
		const newerCommand = paradisManagedAgentHookCommand().replace(
			`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}.sh`,
			`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION + 1}.sh`,
		);
		const newer = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: newerCommand }] }] } }, undefined, 2) + '\n';
		const userOnly = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '/tmp/user-hook.sh' }] }] } }, undefined, 2) + '\n';
		const writes: string[] = [];
		const io = (raw: string) => ({
			readFile: async () => raw,
			writeFileIfUnchanged: (filePath: string) => { writes.push(filePath); return true; },
			mkdir: async () => undefined,
		});
		await paradisMergeAgentHooksFile('/tmp/newer.json', PARADIS_CODEX_HOOK_EVENTS, undefined, undefined, io(newer));
		await paradisRemoveAgentHooksFile('/tmp/user-only.json', undefined, io(userOnly));
		assert.deepStrictEqual(writes, []);
	});

	test('keeps version-dependent Claude hooks already in place while the Claude version is unknown', () => {
		const activity = paradisManagedHookDefinition({ eventName: 'SubagentStart' });
		const existing = JSON.stringify({ hooks: { SubagentStart: [activity] } });
		const hookNames = (raw: string | undefined) => Object.keys((JSON.parse(raw ?? '{}') as { hooks: Record<string, unknown> }).hooks).sort();
		assert.deepStrictEqual({
			unknown: hookNames(paradisMergeAgentHooksJson(existing, paradisClaudeManagedHookEvents(undefined))).filter(name => name.startsWith('Subagent') || name === 'MessageDisplay' || name === 'TaskCreated'),
			unknownFromEmpty: hookNames(paradisMergeAgentHooksJson(undefined, paradisClaudeManagedHookEvents(undefined))).filter(name => name.startsWith('Subagent') || name === 'MessageDisplay'),
			old: hookNames(paradisMergeAgentHooksJson(existing, paradisClaudeManagedHookEvents('2.1.100 (Claude Code)'))).filter(name => name.startsWith('Subagent')),
			supported: hookNames(paradisMergeAgentHooksJson(existing, paradisClaudeManagedHookEvents('2.1.207 (Claude Code)'))).filter(name => name.startsWith('Subagent') || name === 'MessageDisplay'),
		}, {
			unknown: ['SubagentStart'],
			unknownFromEmpty: [],
			old: [],
			supported: ['MessageDisplay', 'SubagentStart', 'SubagentStop'],
		});
	});

	test('leaves a settings file it cannot read alone instead of treating it as missing', async function () {
		if (process.platform === 'win32' || process.getuid?.() === 0) {
			this.skip();
		}
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-unreadable-'));
		const file = join(root, 'settings.json');
		try {
			await fs.writeFile(file, '{"user":true}\n');
			await fs.chmod(file, 0o200);
			await paradisMergeAgentHooksFile(file, PARADIS_CODEX_HOOK_EVENTS, undefined);
			await fs.chmod(file, 0o644);
			assert.deepStrictEqual({ content: await fs.readFile(file, 'utf8'), entries: (await fs.readdir(root)).sort() }, { content: '{"user":true}\n', entries: ['settings.json'] });
		} finally {
			await fs.chmod(file, 0o644).catch(() => undefined);
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('migrates legacy managed hooks and preserves user hooks idempotently', () => {
		const userHook = { type: 'command', command: '/tmp/user-hook.sh' };
		const legacyHook = { type: 'command', command: '[ -x "$HOME/.para-code/hooks/notify.sh" ] && "$HOME/.para-code/hooks/notify.sh" || true' };
		const existing = JSON.stringify({ hooks: { Stop: [{ hooks: [userHook, legacyHook] }] } });
		const first = paradisMergeAgentHooksJson(existing, PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS);
		assert.ok(first !== undefined);
		const second = paradisMergeAgentHooksJson(first, PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS);
		assert.strictEqual(second, first);
		const parsed = JSON.parse(first) as { hooks: Record<string, readonly { hooks: readonly { command: string }[] }[]> };
		assert.deepStrictEqual(parsed.hooks.Stop, [{ hooks: [userHook] }]);
		assert.ok(parsed.hooks.SubagentStart[0].hooks[0].command.includes(`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}.sh`));
	});

	test('retries from the latest settings when another writer changes them before write', async () => {
		const initial = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '/tmp/first-user-hook.sh' }] }] } });
		const concurrentlyUpdated = JSON.stringify({
			hooks: {
				Stop: [{
					hooks: [
						{ type: 'command', command: '/tmp/first-user-hook.sh' },
						{ type: 'command', command: '/tmp/concurrent-user-hook.sh' },
					]
				}]
			}, concurrentSetting: true
		});
		const reads = [initial, concurrentlyUpdated];
		let written: string | undefined;
		let compareAttempts = 0;

		await paradisMergeAgentHooksFile('/tmp/settings.json', PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS, undefined, undefined, {
			readFile: async () => reads.shift(),
			writeFileIfUnchanged: (_path, expected, content) => {
				compareAttempts++;
				if (expected === initial) {
					return false; // 最初のread後に外部更新が入ったことを再現
				}
				written = content;
				return true;
			},
			mkdir: async () => undefined,
		});

		assert.ok(written !== undefined);
		assert.strictEqual(compareAttempts, 2);
		const parsed = JSON.parse(written) as { concurrentSetting: boolean; hooks: Record<string, readonly { hooks: readonly { command: string }[] }[]> };
		assert.strictEqual(parsed.concurrentSetting, true);
		assert.deepStrictEqual(parsed.hooks.Stop[0].hooks.map(hook => hook.command), [
			'/tmp/first-user-hook.sh',
			'/tmp/concurrent-user-hook.sh',
		]);
	});

	test('reconciles externally replaced settings without removing user hooks', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-'));
		try {
			const claudeSettingsPath = join(root, '.claude', 'settings.json');
			const codexHooksPath = join(root, '.codex', 'hooks.json');
			const userHook = { type: 'command', command: '/tmp/my-custom-hook.sh' };
			await fs.mkdir(join(root, '.claude'), { recursive: true });
			await fs.writeFile(claudeSettingsPath, JSON.stringify({ hooks: { Stop: [{ matcher: 'custom', hooks: [userHook] }] }, customSetting: true }));

			const reconciler = new ParadisAgentHooksReconciler(undefined, {
				claudeSettingsPath,
				codexHooksPath,
				claudeVersionOutput: '2.1.207',
				installNotifyScript: false,
			});
			await reconciler.reconcile();
			reconciler.dispose();

			const parsed = JSON.parse(await fs.readFile(claudeSettingsPath, 'utf8')) as { customSetting: boolean; hooks: Record<string, readonly { matcher?: string; hooks: readonly { command: string }[] }[]> };
			assert.strictEqual(parsed.customSetting, true);
			assert.deepStrictEqual(parsed.hooks.Stop[0], { matcher: 'custom', hooks: [userHook] });
			assert.ok(parsed.hooks.SubagentStart.some(definition => definition.hooks.some(hook => hook.command.includes(`notify-v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}.sh`))));
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('debounces watched changes, audits missed changes, and stops after dispose', async () => {
		let watchListener: ((fileName: string | null) => void) | undefined;
		let auditListener: (() => void) | undefined;
		let watchDisposed = false;
		let auditDisposed = false;
		let reconcileCount = 0;
		const scheduled: (() => void)[] = [];
		const disposable = (dispose: () => void): IDisposable => ({ dispose });
		const reconciler = new ParadisAgentHooksReconciler(undefined, {
			claudeVersionOutput: '2.1.207',
			installNotifyScript: false,
			watchDirectory: (_path, listener) => {
				watchListener = listener;
				return disposable(() => watchDisposed = true);
			},
			scheduleAudit: listener => {
				auditListener = listener;
				return disposable(() => auditDisposed = true);
			},
			scheduleReconcile: listener => {
				scheduled.push(listener);
				return disposable(() => undefined);
			},
			reconcileFiles: async () => { reconcileCount++; },
		});

		await reconciler.start();
		assert.strictEqual(reconcileCount, 1);
		watchListener?.('settings.json');
		watchListener?.('settings.json');
		assert.strictEqual(scheduled.length, 1);
		scheduled.shift()?.();
		await reconciler.whenIdle();
		assert.strictEqual(reconcileCount, 2);
		auditListener?.();
		await reconciler.whenIdle();
		assert.strictEqual(reconcileCount, 3);

		reconciler.dispose();
		assert.strictEqual(watchDisposed, true);
		assert.strictEqual(auditDisposed, true);
		watchListener?.('settings.json');
		auditListener?.();
		assert.strictEqual(scheduled.length, 0);
		assert.strictEqual(reconcileCount, 3);
	});

	test('reconciles soon after a Codex home is added instead of waiting for the audit, and watches the homes again', async () => {
		const homesChanged = new Emitter<void>();
		const scheduled: (() => void)[] = [];
		const watched: string[] = [];
		let unwatched = 0;
		let reconcileCount = 0;
		const reconciler = new ParadisAgentHooksReconciler(undefined, {
			claudeSettingsPath: '/tmp/paradis-l7/.claude/settings.json',
			codexHooksPath: '/tmp/paradis-l7/.codex/hooks.json',
			claudeVersionOutput: '2.1.207',
			installNotifyScript: false,
			onDidChangeCodexHomes: homesChanged.event,
			watchDirectory: directory => { watched.push(directory); return { dispose: () => { unwatched++; } }; },
			scheduleAudit: () => ({ dispose: () => undefined }),
			scheduleReconcile: listener => { scheduled.push(listener); return { dispose: () => undefined }; },
			reconcileFiles: async () => { reconcileCount++; },
		});
		await reconciler.start();
		homesChanged.fire();
		scheduled.shift()?.();
		await reconciler.whenIdle();
		reconciler.dispose();
		homesChanged.fire();
		homesChanged.dispose();
		assert.deepStrictEqual({ reconcileCount, scheduled: scheduled.length, watched, unwatched }, {
			reconcileCount: 2,
			scheduled: 0,
			// 消して作り直したホームにも届くよう、知らされたら張り直す
			watched: ['/tmp/paradis-l7/.claude', '/tmp/paradis-l7/.codex', '/tmp/paradis-l7/.claude', '/tmp/paradis-l7/.codex'],
			unwatched: 4,
		});
	});

	test('keeps base hook reconciliation available when Claude version detection fails', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-agent-hooks-version-'));
		try {
			const claudeSettingsPath = join(root, '.claude', 'settings.json');
			const reconciler = new ParadisAgentHooksReconciler(undefined, {
				claudeSettingsPath,
				codexHooksPath: join(root, '.codex', 'hooks.json'),
				installNotifyScript: false,
			}, async () => { throw new Error('shell environment unavailable'); });

			await reconciler.reconcile();
			reconciler.dispose();

			const parsed = JSON.parse(await fs.readFile(claudeSettingsPath, 'utf8')) as { hooks: Record<string, unknown> };
			assert.ok(parsed.hooks.Stop);
			assert.strictEqual(parsed.hooks.SubagentStart, undefined);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	// 起動時の `claude --version` が、claude の起こした子（MCP・hook など）を launchd の子として残さない
	(process.platform === 'win32' ? test.skip : test)('does not leave what claude --version started running', async () => {
		const root = await fs.mkdtemp(join(tmpdir(), 'paradis-claude-version-'));
		try {
			const pidFile = join(root, 'grandchild.pid');
			const claude = join(root, 'claude');
			await fs.writeFile(claude, `#!/bin/sh\n/bin/sleep 30 > /dev/null 2>&1 &\necho $! > '${pidFile}'\necho '2.1.999 (Claude Code)'\n`);
			await fs.chmod(claude, 0o755);
			const version = await paradisProbeClaudeVersionOutput(async () => ({ ...process.env, PATH: root }));
			const grandchild = Number((await fs.readFile(pidFile, 'utf8')).trim());
			await new Promise(resolve => setTimeout(resolve, 300));
			let alive = true;
			try {
				process.kill(grandchild, 0);
			} catch {
				alive = false;
			}
			assert.deepStrictEqual({ version, alive }, { version: '2.1.999 (Claude Code)\n', alive: false });
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
