/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { suite, test } from 'node:test';
import File from 'vinyl';
import { type IParadisBuiltInExtensionPatch, PARADIS_BUILT_IN_EXTENSION_PATCHES, PARADIS_SERVER_PORT_RANGE_HELPER, paradisBuiltInExtensionPatchFor, paradisIsBuiltInExtensionPatched, paradisPatchBuiltInExtensionFile, paradisPatchBuiltInExtensionManifest, paradisPatchBuiltInExtensionStream } from '../paradisBuiltInExtensionPatches.ts';

const ORIGINAL = 'a();FIND();b();';

function sha256(text: string): string {
	return crypto.createHash('sha256').update(text).digest('hex');
}

function fakePatch(count = 1): IParadisBuiltInExtensionPatch {
	return {
		name: 'pub.ext',
		version: '1.0.0',
		marker: '/* marker v1 */',
		files: [{ path: 'lib/extension.js', sha256: sha256(ORIGINAL), replacements: [{ reason: 'test', find: 'FIND()', replace: 'REPLACED()', count }] }],
	};
}

function errorMessage(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		return (error as Error).message.replace(/[0-9a-f]{64}/g, '<sha>');
	}
	return 'no error';
}

async function runStream(patch: IParadisBuiltInExtensionPatch, files: File[]): Promise<{ files: Record<string, string>; error?: string }> {
	const output: Record<string, string> = {};
	return new Promise(resolve => {
		const stream = Readable.from(files).pipe(paradisPatchBuiltInExtensionStream({ name: patch.name, version: patch.version }, [patch]));
		stream.on('data', (file: File) => { output[file.relative.replace(/\\/g, '/')] = String(file.contents); });
		stream.on('error', error => resolve({ files: output, error: error.message }));
		stream.on('end', () => resolve({ files: output }));
	});
}

function vinyl(relative: string, contents: string, asStream = false): File {
	return new File({ cwd: '/', base: '/ext', path: `/ext/${relative}`, contents: asStream ? Readable.from([Buffer.from(contents)]) : Buffer.from(contents) });
}

suite('Para Code built-in extension patches', () => {
	test('patches a file, refuses other contents, counts and versions', () => {
		const patch = fakePatch();
		assert.deepStrictEqual({
			patched: String(paradisPatchBuiltInExtensionFile(patch, patch.files[0], Buffer.from(ORIGINAL))),
			otherContents: errorMessage(() => paradisPatchBuiltInExtensionFile(patch, patch.files[0], Buffer.from('a();FIND();c();'))),
			wrongCount: errorMessage(() => { const twice = fakePatch(2); return paradisPatchBuiltInExtensionFile(twice, twice.files[0], Buffer.from(ORIGINAL)); }),
			otherVersion: errorMessage(() => paradisBuiltInExtensionPatchFor({ name: 'pub.ext', version: '1.0.1' }, [patch])),
			noPatch: paradisBuiltInExtensionPatchFor({ name: 'pub.other', version: '9.9.9' }, [patch]),
		}, {
			patched: '/* marker v1 */\na();REPLACED();b();',
			otherContents: 'Para Code patch for pub.ext@1.0.0: lib/extension.js has sha256 <sha>, expected <sha>.',
			wrongCount: 'Para Code patch for pub.ext@1.0.0: "test" matched 1 time(s) in lib/extension.js, expected 2.',
			otherVersion: 'Para Code patch for built-in extension pub.ext targets 1.0.0, but product.json has 1.0.1. Check that the replacements still apply and update build/lib/paradisBuiltInExtensionPatches.ts.',
			noPatch: undefined,
		});
	});

	test('patches buffered and streamed files in the extension stream and fails when the file is missing', async () => {
		const patch = fakePatch();
		const buffered = await runStream(patch, [vinyl('package.json', '{}'), vinyl('lib/extension.js', ORIGINAL)]);
		const streamed = await runStream(patch, [vinyl('lib/extension.js', ORIGINAL, true)]);
		const missing = await runStream(patch, [vinyl('package.json', '{}')]);
		const otherContents = await runStream(patch, [vinyl('lib/extension.js', 'other', true)]);
		assert.deepStrictEqual({ buffered, streamed, missing, otherContents: otherContents.error?.replace(/[0-9a-f]{64}/g, '<sha>') }, {
			buffered: { files: { 'package.json': '{}', 'lib/extension.js': '/* marker v1 */\na();REPLACED();b();' } },
			streamed: { files: { 'lib/extension.js': '/* marker v1 */\na();REPLACED();b();' } },
			missing: { files: { 'package.json': '{}' }, error: 'Para Code patch for pub.ext@1.0.0: lib/extension.js not found in the extension.' },
			otherContents: 'Para Code patch for pub.ext@1.0.0: lib/extension.js has sha256 <sha>, expected <sha>.',
		});
	});

	test('treats a cached copy without the marker as not patched', () => {
		const patch = fakePatch();
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paradis-ext-patch-'));
		try {
			fs.mkdirSync(path.join(dir, 'lib'));
			fs.writeFileSync(path.join(dir, 'package.json'), '{}');
			const before = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			fs.writeFileSync(path.join(dir, 'lib', 'extension.js'), ORIGINAL);
			const unpatched = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			fs.writeFileSync(path.join(dir, 'lib', 'extension.js'), paradisPatchBuiltInExtensionFile(patch, patch.files[0], Buffer.from(ORIGINAL)));
			const patched = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			const withSetting: IParadisBuiltInExtensionPatch = { ...patch, configuration: { 'x.range': {} } };
			const settingMissing = paradisIsBuiltInExtensionPatched(withSetting, dir, [withSetting]);
			assert.deepStrictEqual({ before, unpatched, patched, settingMissing, unrelated: paradisIsBuiltInExtensionPatched({ name: 'pub.other', version: '1.0.0' }, dir, [patch]) }, { before: false, unpatched: false, patched: true, settingMissing: false, unrelated: true });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('open-remote-ssh keeps the ssh-remote+<host> authority of 0.3.1', () => {
		const patch = PARADIS_BUILT_IN_EXTENSION_PATCHES.find(p => p.name === 'jeanp413.open-remote-ssh')!;
		const replacement = patch.files[0].replacements.find(r => r.reason === 'keep the ssh-remote+<host> authority of 0.3.1')!;
		// The class of 0.6.2 (`SSHDestination`) with the replaced method, minified the same way.
		const source = 'return class r{constructor(e,t,n){this.hostname=e,this.user=t,this.port=n}toString(){let e=this.hostname;return this.user&&(e=`${this.user}@`+e),this.port&&(e+=`:${this.port}`),e}' + replacement.replace + '}';
		const Destination = new Function(source)() as new (hostname: string, user?: string, port?: number) => { toEncodedString(): string };
		assert.deepStrictEqual([
			new Destination('my-server').toEncodedString(),
			new Destination('Kumo', 'dev', 2222).toEncodedString(),
		], [
			'my-server',
			'dev@\\x4bumo:2222',
		]);
	});

	test('adds settings to the manifest and refuses a manifest that already has them', () => {
		const patch: IParadisBuiltInExtensionPatch = { ...fakePatch(), configuration: { 'x.range': { type: 'object' } }, defaults: { 'x.other': { from: 'autor', to: 'auto' } } };
		const manifest = { name: 'ext', contributes: { configuration: { title: 'X', properties: { 'x.other': { type: 'string', default: 'autor' } } } } };
		assert.deepStrictEqual({
			added: JSON.parse(String(paradisPatchBuiltInExtensionManifest(patch, Buffer.from(JSON.stringify(manifest))))).contributes.configuration.properties,
			otherDefault: errorMessage(() => paradisPatchBuiltInExtensionManifest({ ...patch, configuration: undefined }, Buffer.from(JSON.stringify({ contributes: { configuration: { properties: { 'x.other': { default: 'auto' } } } } })))),
			already: errorMessage(() => paradisPatchBuiltInExtensionManifest(patch, Buffer.from(JSON.stringify({ contributes: { configuration: [{ properties: {} }, { properties: { 'x.range': {} } }] } })))),
			noConfiguration: errorMessage(() => paradisPatchBuiltInExtensionManifest(patch, Buffer.from('{}'))),
		}, {
			added: { 'x.other': { type: 'string', default: 'auto' }, 'x.range': { type: 'object' } },
			otherDefault: 'Para Code patch for pub.ext@1.0.0: package.json has default "auto" for x.other, expected "autor". Remove it from build/lib/paradisBuiltInExtensionPatches.ts if the extension fixed it.',
			already: 'Para Code patch for pub.ext@1.0.0: package.json already contributes x.range. Remove it from build/lib/paradisBuiltInExtensionPatches.ts.',
			noConfiguration: 'Para Code patch for pub.ext@1.0.0: package.json has no contributes.configuration properties.',
		});
	});

	test('serverPickPortsFromRange: matches the host exactly, validates the range and checks the port', () => {
		type Ports = { flag: string | undefined; check(listeningOn: number | string): void };
		const pick = new Function(`return ${PARADIS_SERVER_PORT_RANGE_HELPER}`)() as (ranges: unknown, host: string, useSocket: boolean, logger: object, window: object) => Ports;
		const log: string[] = [];
		const logger = { info: (m: string) => log.push(`info: ${m}`), error: (m: string) => log.push(`error: ${m}`) };
		const window = { showWarningMessage: (m: string) => { log.push(`warning: ${m}`); return Promise.resolve(undefined); } };
		const flag = (ranges: unknown, host = 'my-server', useSocket = false) => pick(ranges, host, useSocket, logger, window).flag;
		const flags = {
			unset: flag(undefined),
			empty: flag({}),
			otherHost: flag({ 'my-server': '28100-28109' }, 'Kumo-God'),
			socket: flag({ 'my-server': '28100-28109' }, 'my-server', true),
			range: flag({ 'my-server': '28100-28109' }),
			single: flag({ 'my-server': '28100-28100' }),
			reversed: flag({ 'my-server': '28109-28100' }),
			zero: flag({ 'my-server': '0-10' }),
			tooHigh: flag({ 'my-server': '28100-70000' }),
			spaces: flag({ 'my-server': ' 28100-28109' }),
			number: flag({ 'my-server': 28100 }),
			inherited: flag(Object.create({ 'my-server': '28100-28109' })),
		};
		const ports = pick({ 'my-server': '28100-28109' }, 'my-server', false, logger, window);
		log.length = 0;
		ports.check(28105);
		ports.check('28100');
		ports.check(33601);
		ports.check('');
		ports.check('[x](command:foo)');
		assert.deepStrictEqual({ flags, log }, {
			flags: {
				unset: undefined, empty: undefined, otherHost: undefined, socket: undefined,
				range: '--port=28100-28109', single: '--port=28100-28100',
				reversed: undefined, zero: undefined, tooHigh: undefined, spaces: undefined, number: undefined, inherited: undefined,
			},
			log: [
				'info: remote.SSH.serverPickPortsFromRange: the server for "my-server" listens on 28105',
				'info: remote.SSH.serverPickPortsFromRange: the server for "my-server" listens on 28100',
				'error: The server on "my-server" is already running on port 33601, outside remote.SSH.serverPickPortsFromRange (28100-28109). Stop the running server on the host so that the next connection starts one inside the range.',
				'warning: The server on "my-server" is already running on port 33601, outside remote.SSH.serverPickPortsFromRange (28100-28109). Stop the running server on the host so that the next connection starts one inside the range.',
				'error: remote.SSH.serverPickPortsFromRange: could not read the port of the server for "my-server". If no port in 28100-28109 is free, the server fails to start; see the server log on the host.',
				'error: remote.SSH.serverPickPortsFromRange: could not read the port of the server for "my-server". If no port in 28100-28109 is free, the server fails to start; see the server log on the host.',
			],
		});
	});

	test('open-remote-ssh port range replacements are valid JavaScript in their context', () => {
		const patch = PARADIS_BUILT_IN_EXTENSION_PATCHES.find(p => p.name === 'jeanp413.open-remote-ssh')!;
		const replace = (reason: string) => patch.files[0].replacements.find(r => r.reason === reason)!.replace;
		// The pieces of `connect()` and the script generators of 0.6.2 that the replacements land in.
		const source = `
			const log = [];
			const f = { window: { showWarningMessage: m => log.push('warning') } };
			const self = { logger: { info: m => log.push('info'), error: m => log.push('error') } };
			const n = { get: (key, fallback) => ({ remoteServerListenOnSocket: false, serverPickPortsFromRange: { 'my-server': '28100-28109' } })[key] ?? fallback };
			const e = { hostname: 'my-server' };
			return (function () {
				const ${replace('read remote.SSH.serverPickPortsFromRange for the host')}unused = 0;
				const l = false, a = { randomUUID: () => 'id' };
				const v = l ? '--socket' ${replace('start the server with --port=<range>')};
				${replace('check the server port (ssh2 backend)').replace('const ae=await this.openTunnel(0,oe.listeningOn);', '')}
				return { v, log, y };
			}).call(self);
		`;
		const result = new Function('oe', source)({ listeningOn: 28101 });
		assert.deepStrictEqual(result, { v: '--port=28100-28109', log: ['info', 'info'], y: false });
	});
});
