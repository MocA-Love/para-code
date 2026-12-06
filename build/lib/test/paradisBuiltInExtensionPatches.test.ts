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
import { type IParadisBuiltInExtensionPatch, PARADIS_BUILT_IN_EXTENSION_PATCHES, paradisBuiltInExtensionPatchFor, paradisIsBuiltInExtensionPatched, paradisPatchBuiltInExtensionFile, paradisPatchBuiltInExtensionStream } from '../paradisBuiltInExtensionPatches.ts';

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
			const before = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			fs.writeFileSync(path.join(dir, 'lib', 'extension.js'), ORIGINAL);
			const unpatched = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			fs.writeFileSync(path.join(dir, 'lib', 'extension.js'), paradisPatchBuiltInExtensionFile(patch, patch.files[0], Buffer.from(ORIGINAL)));
			const patched = paradisIsBuiltInExtensionPatched(patch, dir, [patch]);
			assert.deepStrictEqual({ before, unpatched, patched, unrelated: paradisIsBuiltInExtensionPatched({ name: 'pub.other', version: '1.0.0' }, dir, [patch]) }, { before: false, unpatched: false, patched: true, unrelated: true });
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
			new Destination('kumo-god').toEncodedString(),
			new Destination('Kumo', 'dev', 2222).toEncodedString(),
		], [
			'kumo-god',
			'dev@\\x4bumo:2222',
		]);
	});
});
