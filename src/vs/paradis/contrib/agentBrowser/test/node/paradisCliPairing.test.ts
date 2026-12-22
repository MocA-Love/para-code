/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { createHash, generateKeyPairSync, sign } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisCliClientRecord, IParadisCliPairingAnswer, IParadisCliPairingPrompt, paradisCliClientSigningInput, paradisCliPairingCode, paradisCliPairingCodeMatches, paradisFormatCliClientKey, paradisParseCliClientAuthorization } from '../../common/paradisCliClientProtocol.js';
import { paradisCliAuth } from '../../node/paradisCliClientAuth.js';
import { paradisRunCli } from '../../node/paradisCliCore.js';
import { paradisBuildCliCatalog, PARADIS_CLI_CATALOG_METHOD } from '../../common/paradisCliCatalog.js';
import { ParadisCliClients, paradisCliClientBodySha256 } from '../../node/paradisCliClients.js';
import { ParadisCliPairing, paradisCliPairingName } from '../../node/paradisCliPairing.js';
import { paradisCliPeerAncestryFromTable, paradisParseProcessTableWithNames, paradisProcessDisplayName } from '../../node/paradisCliPeerAncestry.js';

const NOW = 1766120000000;

function publicKeyText(): string {
	return generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
}

function pairingHost(answer: (prompt: IParadisCliPairingPrompt, signal: AbortSignal) => Promise<IParadisCliPairingAnswer>) {
	const added: IParadisCliClientRecord[] = [];
	const logs: string[] = [];
	let counter = 0;
	const host = {
		time: NOW,
		added,
		logs,
		prompts: [] as IParadisCliPairingPrompt[],
		now: () => host.time,
		random: (size: number) => new Uint8Array(size).fill(++counter),
		confirm: (prompt: IParadisCliPairingPrompt, signal: AbortSignal) => { host.prompts.push(prompt); return answer(prompt, signal); },
		add: async (record: IParadisCliClientRecord) => { added.push(record); return true; },
		log: (entry: { readonly method: string; readonly result: string }) => { logs.push(`${entry.method}:${entry.result}`); },
	};
	return host;
}

suite('paradisCliPairing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the confirmation code, the name and the code check are shaped as shown on both sides', () => {
		assert.deepStrictEqual({
			code: paradisCliPairingCode(new Uint8Array([0, 1, 2, 3, 4, 5])),
			matches: paradisCliPairingCodeMatches('k7q 4m2', 'K7Q-4M2'),
			wrong: paradisCliPairingCodeMatches('K7Q-4M3', 'K7Q-4M2'),
			empty: paradisCliPairingCodeMatches('', ''),
			name: paradisCliPairingName('  Warp\u0007 (MacBook)  '),
			blank: paradisCliPairingName(' \n '),
		}, {
			code: '234-567',
			matches: true,
			wrong: false,
			empty: false,
			name: 'Warp  (MacBook)',
			blank: undefined,
		});
	});

	test('the ancestry shows app names, and marks an agent or an SSH login in the chain', () => {
		const table = paradisParseProcessTableWithNames([
			'  500     1 /Applications/iTerm.app/Contents/MacOS/iTerm2',
			'  600   500 -zsh',
			'  700   600 claude',
			'  800   700 /bin/zsh',
			'  900   800 node /path/para',
			' 1000     1 /usr/sbin/sshd',
			' 1100  1000 sshd-session: user@ttys001',
			' 1200  1100 -zsh',
			' 1300  1200 para',
		].join('\n'));
		assert.deepStrictEqual({
			agent: paradisCliPeerAncestryFromTable(table, 900),
			ssh: paradisCliPeerAncestryFromTable(table, 1300),
			unknown: paradisCliPeerAncestryFromTable(table, 4242),
			display: paradisProcessDisplayName('/Applications/Warp.app/Contents/MacOS/stable'),
			spoofedApp: paradisProcessDisplayName('/tmp/Warp.app/Contents/MacOS/stable'),
			bundledCli: paradisCliPeerAncestryFromTable(paradisParseProcessTableWithNames(['  10 1 /Applications/Warp.app/Contents/MacOS/stable', '  20 10 /Applications/Codex.app/Contents/Resources/CodexCLI.app/Contents/MacOS/codex', '  30 20 para'].join('\n')), 30).agent,
		}, {
			agent: { names: ['para', 'zsh', 'claude', 'zsh', 'iTerm'], agent: 'claude', ssh: false },
			ssh: { names: ['para', 'zsh', 'sshd-session: user@ttys001', 'sshd'], ssh: true },
			unknown: { names: [], ssh: false },
			display: 'Warp',
			spoofedApp: 'stable',
			bundledCli: 'codexcli',
		});
	});

	test('an approved login is written to the ledger with the scope from the dialog, and a person\'s expiry slides', async () => {
		const host = pairingHost(async () => ({ approved: true, kind: 'person', tier: 'delegate', spaces: 'window', browser: true, days: 7, confirmedBy: 'touchid' }));
		const pairing = new ParadisCliPairing(host);
		const started = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, { names: ['para', 'zsh', 'Warp'], ssh: false });
		assert.ok(typeof started !== 'string');
		const outcome = await pairing.wait(started.requestId);
		const record = host.added[0];
		assert.deepStrictEqual({
			prompt: { name: host.prompts[0].name, code: host.prompts[0].code === started.code, ancestry: host.prompts[0].ancestry, ssh: host.prompts[0].ssh },
			outcome: outcome.approved ? { kind: outcome.kind, scope: outcome.scope } : outcome,
			record: { kind: record.kind, remote: record.remote, days: (record.expiresAt - NOW) / 86_400_000, maxDays: (record.maxExpiresAt - NOW) / 86_400_000, sliding: record.slidingMs !== undefined },
			again: await pairing.wait(started.requestId),
			logs: host.logs,
		}, {
			prompt: { name: 'Warp', code: true, ancestry: ['para', 'zsh', 'Warp'], ssh: false },
			outcome: { kind: 'person', scope: { tier: 'delegate', spaces: 'window', browser: true, conversation: 'text' } },
			record: { kind: 'person', remote: false, days: 7, maxDays: 90, sliding: true },
			again: { approved: false, reason: 'unknown-request' },
			logs: ['pair:ok'],
		});
	});

	test('only one login waits at a time, a malformed one is refused, a denied one cools down, and a login whose CLI left is cancelled', async () => {
		let release: (answer: IParadisCliPairingAnswer) => void = () => { };
		const host = pairingHost((_prompt, signal) => new Promise(resolve => {
			release = resolve;
			signal.addEventListener('abort', () => resolve({ approved: false }), { once: true });
		}));
		const pairing = new ParadisCliPairing(host);
		const first = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, undefined);
		const busy = pairing.start({ name: 'Other', publicKey: publicKeyText() }, undefined);
		const invalid = new ParadisCliPairing(host).start({ name: 'Warp', publicKey: 'not-a-key' }, undefined);
		assert.ok(typeof first !== 'string');
		release({ approved: false });
		const denied = await pairing.wait(first.requestId);
		await Promise.resolve();
		const cooling = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, undefined);
		host.time = NOW + 6000;
		const second = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, undefined);
		assert.ok(typeof second !== 'string');
		const controller = new AbortController();
		const waiting = pairing.wait(second.requestId, controller.signal);
		controller.abort();
		assert.deepStrictEqual({ busy, invalid, denied, cooling, cancelled: await waiting, added: host.added.length }, {
			busy: 'busy',
			invalid: 'invalid',
			denied: { approved: false, reason: 'denied' },
			cooling: 'cooldown',
			cancelled: { approved: false, reason: 'timeout' },
			added: 0,
		});
		pairing.dispose();
	});

	test('para auth login saves the key after approval, status signs a request the ledger accepts, and logout removes the saved key', async () => {
		const home = await fs.mkdtemp(join(tmpdir(), 'paradis-cli-auth-'));
		try {
			const portFile = join(home, 'port.json');
			await fs.writeFile(portFile, JSON.stringify({ port: 47999, pid: 4242 }));
			const ledger = new ParadisCliClients(join(home, 'userdata'));
			let pendingKey = '';
			const output: string[] = [];
			const runtime = {
				env: { PARA_CODE_MCP_PORT_FILE: portFile, TERM_PROGRAM: 'WarpTerminal' },
				home,
				platform: 'darwin' as NodeJS.Platform,
				stdout: (text: string) => output.push(text),
				stderr: (text: string) => output.push(`ERR ${text}`),
				isProcessAlive: (pid: number) => pid === 4242,
				now: Date.now,
				post: async (port: number, path: string, body: string, headers: Readonly<Record<string, string>>) => {
					const payload = JSON.parse(body) as { publicKey?: string; method?: string };
					if (path === '/paradis-cli/pair') {
						pendingKey = payload.publicKey ?? '';
						return { status: 200, text: JSON.stringify({ requestId: 'r1', code: 'K7Q-4M2', timeoutSeconds: 120 }) };
					}
					if (path === '/paradis-cli/pair/wait') {
						const now = Date.now();
						await ledger.add({ id: '0123456789abcdef', name: 'Warp', kind: 'person', remote: false, publicKey: pendingKey, scope: { tier: 'act', spaces: 'window', browser: true, conversation: 'text' }, createdAt: now, expiresAt: now + 86_400_000, maxExpiresAt: now + 86_400_000 });
						return { status: 200, text: JSON.stringify({ approved: true, id: '0123456789abcdef', kind: 'person', scope: { tier: 'act', spaces: 'window', browser: true, conversation: 'text' }, expiresAt: new Date(now + 86_400_000).toISOString() }) };
					}
					const authorization = paradisParseCliClientAuthorization(headers.authorization);
					if (authorization === undefined || authorization === 'malformed') {
						return { status: 401, text: '{"error":"no signature"}' };
					}
					const verified = await ledger.verify(authorization, 'POST', `127.0.0.1:${port}`, '/', paradisCliClientBodySha256(body));
					if (!verified.ok) {
						return { status: 401, text: JSON.stringify({ error: verified.reason }) };
					}
					if (payload.method === 'para-cli/logout') {
						await ledger.revoke(verified.client.id);
						return { status: 200, text: '{"jsonrpc":"2.0","id":1,"result":{"removed":true}}' };
					}
					return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { name: verified.client.name, kind: verified.client.kind, scope: verified.client.scope, expiresAt: 'later' } }) };
				},
			};
			const login = await paradisCliAuth(runtime, ['login']);
			const saved = JSON.parse(await fs.readFile(join(home, '.para-code', 'cli', 'credentials.json'), 'utf8')) as { id: string; key: string; name: string };
			const mode = (await fs.stat(join(home, '.para-code', 'cli', 'credentials.json'))).mode & 0o777;
			const status = await paradisCliAuth(runtime, ['status']);
			const logout = await paradisCliAuth(runtime, ['logout']);
			const afterLogout = await paradisCliAuth(runtime, ['status']);
			assert.deepStrictEqual({
				login, status, logout, afterLogout,
				saved: { id: saved.id, name: saved.name, keyShape: saved.key.startsWith('pcx_0123456789abcdef_') }, mode,
				printedCode: output.some(line => line.includes('K7Q-4M2')),
				printedStatus: output.some(line => line.includes('Connected as "Warp" (person), scope "act"')),
				notConnected: output.some(line => line.startsWith('ERR') && line.includes('not connected')),
			}, {
				login: 0, status: 0, logout: 0, afterLogout: 3,
				saved: { id: '0123456789abcdef', name: 'Warp', keyShape: true }, mode: 0o600,
				printedCode: true,
				printedStatus: true,
				notConnected: true,
			});
		} finally {
			await fs.rm(home, { recursive: true, force: true });
		}
	});

	test('a request signed by para auth uses the Host the server sees', () => {
		const { privateKey } = generateKeyPairSync('ed25519');
		const body = '{}';
		const input = paradisCliClientSigningInput('0123456789abcdef', NOW, 'a1b2c3d4e5f60718', 'post', '127.0.0.1:47286', '/', createHash('sha256').update(body).digest('hex'));
		assert.deepStrictEqual({ lines: input.split('\n').length, host: input.split('\n')[5], method: input.split('\n')[4], signs: sign(null, Buffer.from(input), privateKey).length }, { lines: 8, host: '127.0.0.1:47286', method: 'POST', signs: 64 });
	});
	test('a login whose origin could not be read is stored as an agent, a code-typed approval is read-only, an approval after the CLI left is dropped, and refusals back off', async () => {
		const answers: IParadisCliPairingAnswer[] = [
			{ approved: true, kind: 'person', tier: 'delegate', spaces: 'window', browser: true, days: 7, confirmedBy: 'touchid' },
			{ approved: true, kind: 'person', tier: 'delegate', spaces: 'window', browser: true, days: 7, confirmedBy: 'code' },
		];
		const host = pairingHost(async () => answers.shift() ?? { approved: false });
		const pairing = new ParadisCliPairing(host);
		const unknown = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, undefined);
		assert.ok(typeof unknown !== 'string');
		const unknownOutcome = await pairing.wait(unknown.requestId);
		const typed = pairing.start({ name: 'Warp', publicKey: publicKeyText() }, { names: ['para', 'zsh', 'Warp'], ssh: false });
		assert.ok(typeof typed !== 'string');
		const typedOutcome = await pairing.wait(typed.requestId);
		let approveLate: (answer: IParadisCliPairingAnswer) => void = () => { };
		const lateHost = pairingHost(() => new Promise(resolve => { approveLate = resolve; }));
		const late = new ParadisCliPairing(lateHost);
		const lateStarted = late.start({ name: 'Warp', publicKey: publicKeyText() }, { names: ['para', 'zsh', 'Warp'], ssh: false });
		assert.ok(typeof lateStarted !== 'string');
		const controller = new AbortController();
		const lateWait = late.wait(lateStarted.requestId, controller.signal);
		controller.abort();
		approveLate({ approved: true, kind: 'person', tier: 'act', spaces: 'window', browser: true, days: 7, confirmedBy: 'touchid' });
		const lateOutcome = await lateWait;
		await Promise.resolve();
		const cooldowns: (string | number)[] = [];
		for (const wait of [5_001, 10_001]) {
			lateHost.time += wait;
			const again = late.start({ name: 'Warp', publicKey: publicKeyText() }, { names: ['para'], ssh: false });
			cooldowns.push(typeof again === 'string' ? again : 'started');
			if (typeof again !== 'string') {
				approveLate({ approved: false });
				await late.wait(again.requestId);
				await Promise.resolve();
				lateHost.time += 6_000;
				const tooSoon = late.start({ name: 'Warp', publicKey: publicKeyText() }, { names: ['para'], ssh: false });
				cooldowns.push(typeof tooSoon === 'string' ? tooSoon : 'started');
			}
		}
		assert.deepStrictEqual({
			unknown: unknownOutcome.approved ? [unknownOutcome.kind, host.prompts[0].ancestryUnknown] : unknownOutcome,
			typed: typedOutcome.approved ? typedOutcome.scope.tier : typedOutcome,
			late: lateOutcome,
			lateAdded: lateHost.added.length,
			cooldowns,
		}, {
			unknown: ['agent', true],
			typed: 'read',
			late: { approved: false, reason: 'timeout' },
			lateAdded: 0,
			cooldowns: ['started', 'cooldown', 'started', 'cooldown'],
		});
		pairing.dispose();
		late.dispose();
	});
	test('para in an outside terminal signs ordinary commands with the saved key, and asks to log in when there is none', async () => {
		const home = await fs.mkdtemp(join(tmpdir(), 'paradis-cli-outside-'));
		try {
			const portFile = join(home, 'port.json');
			await fs.writeFile(portFile, JSON.stringify({ port: 47999, pid: 4242 }));
			const ledger = new ParadisCliClients(join(home, 'userdata'));
			const { publicKey, privateKey } = generateKeyPairSync('ed25519');
			const now = Date.now();
			await ledger.add({ id: '0123456789abcdef', name: 'Warp', kind: 'person', remote: false, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), scope: { tier: 'read', spaces: 'window', browser: false, conversation: 'meta' }, createdAt: now, expiresAt: now + 86_400_000, maxExpiresAt: now + 86_400_000 });
			const catalog = paradisBuildCliCatalog([{ name: 'list_spaces', description: 'List spaces.', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: {} } }], [], new Map([['list_spaces', 'ide']]));
			const methods: string[] = [];
			const run = async (withCredentials: boolean) => {
				if (withCredentials) {
					await fs.mkdir(join(home, '.para-code', 'cli'), { recursive: true });
					await fs.writeFile(join(home, '.para-code', 'cli', 'credentials.json'), JSON.stringify({ version: 1, id: '0123456789abcdef', key: paradisFormatCliClientKey('0123456789abcdef', privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')), name: 'Warp', portFile }));
				}
				const out: string[] = [];
				const err: string[] = [];
				const code = await paradisRunCli({
					env: {}, cwd: home, home, argv: ['ide', 'list-spaces'],
					stdout: text => { out.push(text); }, stderr: text => { err.push(text); },
					isProcessAlive: pid => pid === 4242,
					clientPost: async (port, _path, body, headers) => {
						const authorization = paradisParseCliClientAuthorization(headers.authorization);
						if (authorization === undefined || authorization === 'malformed') {
							return { status: 401, text: '{"error":"no signature"}' };
						}
						const verified = await ledger.verify(authorization, 'POST', `127.0.0.1:${port}`, '/', paradisCliClientBodySha256(body));
						const rpc = JSON.parse(body) as { method: string };
						methods.push(`${rpc.method}:${verified.ok}`);
						const result = rpc.method === PARADIS_CLI_CATALOG_METHOD ? catalog : { content: [{ type: 'text', text: 'spaces here' }] };
						return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result }) };
					},
				});
				return { code, out: out.join(''), err: err.join('') };
			};
			const without = await run(false);
			const withKey = await run(true);
			assert.deepStrictEqual({
				without: [without.code, without.err.includes('para auth login')],
				withKey: [withKey.code, withKey.out.trim()],
				methods,
			}, {
				without: [3, true],
				withKey: [0, 'spaces here'],
				methods: [`${PARADIS_CLI_CATALOG_METHOD}:true`, 'tools/call:true'],
			});
		} finally {
			await fs.rm(home, { recursive: true, force: true });
		}
	});
});
