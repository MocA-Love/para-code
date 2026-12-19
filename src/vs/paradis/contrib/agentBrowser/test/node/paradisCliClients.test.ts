/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { generateKeyPairSync, KeyObject, sign } from 'crypto';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	IParadisCliClientRecord, paradisCliClientSigningInput, paradisFormatCliClientAuthorization, paradisFormatCliClientKey,
	paradisParseCliClientAuthorization, paradisParseCliClientKey, paradisParseCliClientScope,
} from '../../common/paradisCliClientProtocol.js';
import { IParadisCliClientsHost, ParadisCliClients, paradisCliClientBodySha256 } from '../../node/paradisCliClients.js';

const DAY = 24 * 60 * 60_000;
const HOST = '127.0.0.1:47286';

function memoryHost(start: number): IParadisCliClientsHost & { files: Map<string, string>; time: number; failWrites: boolean } {
	const files = new Map<string, string>();
	const host = {
		files,
		time: start,
		failWrites: false,
		now: () => host.time,
		readFile: async (path: string) => {
			const text = files.get(path);
			if (text === undefined) {
				throw new Error('ENOENT');
			}
			return text;
		},
		writeFileAtomic: async (path: string, data: string) => {
			if (host.failWrites) {
				throw new Error('EACCES');
			}
			files.set(path, data);
		},
		appendFile: async (path: string, data: string) => { files.set(path, (files.get(path) ?? '') + data); },
		fileSize: async (path: string) => files.get(path)?.length,
		rename: async (from: string, to: string) => {
			const text = files.get(from);
			if (text === undefined) {
				throw new Error('ENOENT');
			}
			files.set(to, text);
			files.delete(from);
		},
	};
	return host;
}

function newClient(id: string, now: number, overrides: Partial<IParadisCliClientRecord> = {}): { record: IParadisCliClientRecord; privateKey: KeyObject } {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	return {
		privateKey,
		record: {
			id,
			name: 'Warp',
			kind: 'person',
			remote: false,
			publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
			scope: { tier: 'act', spaces: 'window', browser: true, conversation: 'text' },
			createdAt: now,
			expiresAt: now + 7 * DAY,
			maxExpiresAt: now + 90 * DAY,
			slidingMs: 7 * DAY,
			...overrides,
		},
	};
}

function authorize(privateKey: KeyObject, id: string, timestamp: number, nonce: string, body: string) {
	const signature = sign(null, Buffer.from(paradisCliClientSigningInput(id, timestamp, nonce, 'POST', HOST, '/', paradisCliClientBodySha256(body))), privateKey).toString('base64url');
	return { id, timestamp, nonce, signature };
}

suite('paradisCliClients', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the Authorization header and the stored key round-trip, and broken ones are refused', () => {
		const header = paradisFormatCliClientAuthorization({ id: '0123456789abcdef', timestamp: 1766120000000, nonce: 'a1b2c3d4e5f60718', signature: 'c2lnbmF0dXJl' });
		const key = paradisFormatCliClientKey('0123456789abcdef', 'cHJpdmF0ZQ');
		assert.deepStrictEqual({
			header: paradisParseCliClientAuthorization(header),
			bearer: paradisParseCliClientAuthorization('Bearer token'),
			missingField: paradisParseCliClientAuthorization('ParaClient id=0123456789abcdef,ts=1,nonce=a1b2c3d4e5f60718'),
			duplicateField: paradisParseCliClientAuthorization('ParaClient id=0123456789abcdef,id=0123456789abcdef,ts=1,nonce=a1b2c3d4e5f60718'),
			badId: paradisParseCliClientAuthorization('ParaClient id=XYZ,ts=1,nonce=a1b2c3d4e5f60718,sig=abc'),
			key: paradisParseCliClientKey(key),
			notAKey: paradisParseCliClientKey('Bearer x'),
			scope: paradisParseCliClientScope({ tier: 'delegate', spaces: ['/Users/example/repo'], browser: false, conversation: 'meta', commands: ['ide list-spaces'] }),
			badScope: paradisParseCliClientScope({ tier: 'root', spaces: 'window', browser: true, conversation: 'text' }),
		}, {
			header: { id: '0123456789abcdef', timestamp: 1766120000000, nonce: 'a1b2c3d4e5f60718', signature: 'c2lnbmF0dXJl' },
			bearer: undefined,
			missingField: 'malformed',
			duplicateField: 'malformed',
			badId: 'malformed',
			key: { id: '0123456789abcdef', privateKey: 'cHJpdmF0ZQ' },
			notAKey: undefined,
			scope: { tier: 'delegate', spaces: ['/Users/example/repo'], browser: false, conversation: 'meta', commands: ['ide list-spaces'] },
			badScope: undefined,
		});
	});

	test('a signed request passes once; a replay, another body, a stale clock, another key, an unknown client and an expired one are refused', async () => {
		const start = 1766120000000;
		const host = memoryHost(start);
		const clients = new ParadisCliClients('/userdata', host);
		const { record, privateKey } = newClient('0123456789abcdef', start);
		const other = generateKeyPairSync('ed25519').privateKey;
		assert.strictEqual(await clients.add(record), true);
		const body = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
		const bodyHash = paradisCliClientBodySha256(body);
		const first = authorize(privateKey, record.id, start, 'a1b2c3d4e5f60718', body);
		const results = {
			ok: (await clients.verify(first, 'POST', HOST, '/', bodyHash)).ok,
			replay: await clients.verify(first, 'POST', HOST, '/', bodyHash),
			otherBody: await clients.verify(authorize(privateKey, record.id, start, 'b1b2c3d4e5f60718', body), 'POST', HOST, '/', paradisCliClientBodySha256('{}')),
			staleClock: await clients.verify(authorize(privateKey, record.id, start - 61_000, 'c1b2c3d4e5f60718', body), 'POST', HOST, '/', bodyHash),
			otherKey: await clients.verify(authorize(other, record.id, start, 'd1b2c3d4e5f60718', body), 'POST', HOST, '/', bodyHash),
			otherHost: await clients.verify(authorize(privateKey, record.id, start, '91b2c3d4e5f60718', body), 'POST', '127.0.0.1:50000', '/', bodyHash),
			precheckUnknown: await clients.precheck({ id: 'ffffffffffffffff', timestamp: start, nonce: 'a1b2c3d4e5f60718', signature: 'x' }),
			unknown: await clients.verify(authorize(privateKey, 'ffffffffffffffff', start, 'e1b2c3d4e5f60718', body), 'POST', HOST, '/', bodyHash),
		};
		host.time = start + 91 * DAY;
		const expired = await clients.verify(authorize(privateKey, record.id, host.time, 'f1b2c3d4e5f60718', body), 'POST', HOST, '/', bodyHash);
		assert.deepStrictEqual({ ...results, expired }, {
			ok: true,
			replay: { ok: false, reason: 'replay' },
			otherBody: { ok: false, reason: 'bad-signature' },
			staleClock: { ok: false, reason: 'clock-skew' },
			otherKey: { ok: false, reason: 'bad-signature' },
			otherHost: { ok: false, reason: 'bad-signature' },
			precheckUnknown: { ok: false, reason: 'unknown-client' },
			unknown: { ok: false, reason: 'unknown-client' },
			expired: { ok: false, reason: 'expired' },
		});
	});

	test('a person\'s client is extended on use up to its limit, a script\'s is not, and the file keeps only public keys with mode-independent content', async () => {
		const start = 1766120000000;
		const host = memoryHost(start);
		const clients = new ParadisCliClients('/userdata', host);
		const person = newClient('0123456789abcdef', start);
		const script = newClient('fedcba9876543210', start, { kind: 'script', slidingMs: undefined, expiresAt: start + 30 * DAY, maxExpiresAt: start + 30 * DAY, scope: { tier: 'read', spaces: 'window', browser: false, conversation: 'meta', commands: ['ide list-spaces'] } });
		await clients.add(person.record);
		await clients.add(script.record);
		const expiries: Record<string, number> = {};
		for (const day of [6, 12, 18]) {
			host.time = start + day * DAY;
			const verified = await clients.verify(authorize(person.privateKey, person.record.id, host.time, `a1b2c3d4e5f6071${day % 10}`, ''), 'POST', HOST, '/', paradisCliClientBodySha256(''));
			const touched = verified.ok ? await clients.touch(person.record.id) : undefined;
			expiries[`person${day}`] = touched ? (touched.expiresAt - start) / DAY : -1;
		}
		host.time = start + 20 * DAY;
		const scriptVerified = await clients.verify(authorize(script.privateKey, script.record.id, host.time, 'b1b2c3d4e5f60718', ''), 'POST', HOST, '/', paradisCliClientBodySha256(''));
		const scriptTouched = scriptVerified.ok ? await clients.touch(script.record.id) : undefined;
		expiries.script = scriptTouched ? (scriptTouched.expiresAt - start) / DAY : -1;
		const saved = host.files.get('/userdata/paradis-cli-clients.json') ?? '';
		assert.deepStrictEqual({ expiries, savesPrivateKey: saved.includes('PRIVATE'), savedClients: (JSON.parse(saved) as { clients: unknown[] }).clients.length }, {
			expiries: { person6: 13, person12: 19, person18: 25, script: 30 },
			savesPrivateKey: false,
			savedClients: 2,
		});
	});

	test('revoking takes effect on the next request, a reload keeps the clients, and a broken record is dropped alone', async () => {
		const start = 1766120000000;
		const host = memoryHost(start);
		const clients = new ParadisCliClients('/userdata', host);
		const kept = newClient('0123456789abcdef', start);
		const revoked = newClient('fedcba9876543210', start);
		await clients.add(kept.record);
		await clients.add(revoked.record);
		await clients.revoke(revoked.record.id);
		const afterRevoke = await clients.verify(authorize(revoked.privateKey, revoked.record.id, start, 'a1b2c3d4e5f60718', ''), 'POST', HOST, '/', paradisCliClientBodySha256(''));
		const saved = JSON.parse(host.files.get('/userdata/paradis-cli-clients.json')!) as { version: number; clients: unknown[] };
		host.files.set('/userdata/paradis-cli-clients.json', JSON.stringify({ version: saved.version, clients: [...saved.clients, { id: 'broken' }] }));
		const reloaded = new ParadisCliClients('/userdata', host);
		assert.deepStrictEqual({
			afterRevoke,
			reloaded: (await reloaded.list()).map(client => client.id),
			duplicate: await reloaded.add(kept.record),
			revokedAll: await reloaded.revokeAll(),
			brokenMovedAside: host.files.has('/userdata/paradis-cli-clients.json.bak'),
			empty: (await reloaded.list()).length,
		}, {
			afterRevoke: { ok: false, reason: 'unknown-client' },
			reloaded: ['0123456789abcdef'],
			duplicate: false,
			revokedAll: { revoked: 1, persisted: true },
			brokenMovedAside: false,
			empty: 0,
		});
	});

	test('the access log keeps one JSON line per call and rotates when it grows', async () => {
		const host = memoryHost(1766120000000);
		const clients = new ParadisCliClients('/userdata', host);
		await clients.log({ client: '0123456789abcdef', name: 'Warp', kind: 'person', method: 'tools/call', tool: 'list_spaces', result: 'ok', ancestry: ['zsh', 'Warp'] });
		const path = '/userdata/logs/paradis-cli-access.jsonl';
		const first = JSON.parse(host.files.get(path)!.trim());
		host.files.set(path, 'x'.repeat(5 * 1024 * 1024));
		await clients.log({ client: '0123456789abcdef', name: 'Warp', kind: 'person', method: 'pair', result: 'refused:not-approved' });
		assert.deepStrictEqual({
			first,
			rotated: host.files.get(`${path}.1`)?.length,
			current: host.files.get(path)?.trim().split('\n').length,
		}, {
			first: { t: '2025-12-19T04:53:20.000Z', client: '0123456789abcdef', name: 'Warp', kind: 'person', method: 'tools/call', tool: 'list_spaces', result: 'ok', ancestry: ['zsh', 'Warp'] },
			rotated: 5 * 1024 * 1024,
			current: 1,
		});
	});
	test('a client that fills its own nonce book cannot push out another client\'s nonces, and a forgotten nonce of its own cannot be replayed', async () => {
		const start = 1766120000000;
		const host = memoryHost(start);
		const clients = new ParadisCliClients('/userdata', host);
		const a = newClient('0123456789abcdef', start);
		const b = newClient('fedcba9876543210', start);
		await clients.add(a.record);
		await clients.add(b.record);
		const bFirst = authorize(b.privateKey, b.record.id, start, 'b000000000000001', '');
		const hash = paradisCliClientBodySha256('');
		await clients.verify(bFirst, 'POST', HOST, '/', hash);
		const aFirst = authorize(a.privateKey, a.record.id, start, 'a000000000000000', '');
		await clients.verify(aFirst, 'POST', HOST, '/', hash);
		for (let index = 1; index <= 1024; index++) {
			host.time = start + index;
			await clients.verify(authorize(a.privateKey, a.record.id, host.time, `a${index.toString(16).padStart(15, '0')}`, ''), 'POST', HOST, '/', hash);
		}
		assert.deepStrictEqual({
			bReplay: await clients.verify(bFirst, 'POST', HOST, '/', hash),
			aForgottenReplay: await clients.verify(aFirst, 'POST', HOST, '/', hash),
			aNew: (await clients.verify(authorize(a.privateKey, a.record.id, host.time, 'affffffffffffff0', ''), 'POST', HOST, '/', hash)).ok,
		}, {
			bReplay: { ok: false, reason: 'replay' },
			aForgottenReplay: { ok: false, reason: 'replay' },
			aNew: true,
		});
	});

	test('a registration or a revocation that cannot be written says so, and a failed registration is not kept', async () => {
		const start = 1766120000000;
		const host = memoryHost(start);
		const clients = new ParadisCliClients('/userdata', host);
		const kept = newClient('0123456789abcdef', start);
		await clients.add(kept.record);
		host.failWrites = true;
		const failedAdd = await clients.add(newClient('fedcba9876543210', start).record);
		const revoke = await clients.revoke(kept.record.id);
		assert.deepStrictEqual({ failedAdd, revoke, listed: (await clients.list()).map(client => client.id) }, {
			failedAdd: false,
			revoke: { revoked: true, persisted: false },
			listed: [],
		});
	});

	test('an unreadable ledger is moved aside and treated as empty', async () => {
		const host = memoryHost(1766120000000);
		host.files.set('/userdata/paradis-cli-clients.json', '{ broken');
		const clients = new ParadisCliClients('/userdata', host);
		assert.deepStrictEqual({ listed: (await clients.list()).length, movedAside: host.files.get('/userdata/paradis-cli-clients.json.bak') }, { listed: 0, movedAside: '{ broken' });
	});
});
