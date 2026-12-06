/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Transform } from 'stream';
import type File from 'vinyl';

/**
 * 同梱する拡張（product.json の builtInExtensions）へ、ビルドのときに fork のパッチを当てる。
 * 考え方は xterm の IME パッチ（`build/npm/paradisXtermImePatch.ts`）と同じで、配布物はそのまま
 * 取ってきて（sha256 は product.json で固定したまま）、展開した後のファイルを書き換える。
 *
 * - 当てる版と、書き換える前のファイルの sha256 を固定する。版や中身が違えば**ビルドを落とす**。
 *   拡張を上げたら、置き換えが当たるか確かめてから {@link PARADIS_BUILT_IN_EXTENSION_PATCHES} を
 *   書き換える
 * - 置き換えは決まった回数だけ当たることを確かめる。1 回でも多い・少ないならビルドを落とす
 * - 書き換えたファイルの先頭に印（{@link IParadisBuiltInExtensionPatch.marker}）を入れる。
 *   `.build/builtInExtensions` に印の無い同じ版が残っていたら、取り直して当て直す
 *   （`builtInExtensions.ts` の `isUpToDate`）
 */
export interface IParadisBuiltInExtensionPatch {
	/** product.json の builtInExtensions の name。 */
	readonly name: string;
	/** 当てる版。これ以外の版ではビルドを落とす。 */
	readonly version: string;
	/** 書き換えたファイルの先頭に入れる印。中身を変えたら版の数字を上げる（古い印の取り置きを取り直させる）。 */
	readonly marker: string;
	readonly files: readonly IParadisBuiltInExtensionFilePatch[];
}

export interface IParadisBuiltInExtensionFilePatch {
	/** 拡張のフォルダからの相対パス（`/` 区切り）。 */
	readonly path: string;
	/** 書き換える前のファイルの sha256。 */
	readonly sha256: string;
	readonly replacements: readonly IParadisReplacement[];
}

export interface IParadisReplacement {
	/** 何のための置き換えか（落ちたときの表示用）。 */
	readonly reason: string;
	readonly find: string;
	readonly replace: string;
	/** 当たるべき回数。 */
	readonly count: number;
}

/**
 * open-remote-ssh 0.6.2 の `toEncodedString` は、接続先を `{hostName,user,port}` の JSON を
 * 16 進にした authority（`ssh-remote+7b22...`）にする（0.3.1 の後のどこかの版から。changelog に記載なし）。0.3.1 は ssh の別名を
 * そのまま使い（`ssh-remote+<別名>`、大文字だけ `\x..` にする）、fork の機能（接続先のビュー・
 * スペース・ファイルの転送・ターミナルのプリセット・接続先の表示など）はこの形を前提にしている。
 * 拡張の「Connect to Host」と SSH のツリーから開いた窓だけ形が変わると、同じ接続先が 2 つに割れる
 * ので、0.3.1 と同じ符号化に戻す。読む側（`parseEncoded`）は 16 進の JSON・素の形・`\x..` の
 * どれも読むので、0.6.2 で開いた窓の authority も引き続き解決できる。
 */
const OPEN_REMOTE_SSH_ENCODED_AUTHORITY: IParadisReplacement = {
	reason: 'keep the ssh-remote+<host> authority of 0.3.1',
	find: 'toEncodedString(){const e={hostName:this.hostname,user:this.user,port:this.port},t=JSON.stringify(e);return Buffer.from(t).toString("hex")}',
	replace: 'toEncodedString(){return this.toString().replace(/[A-Z]/g,e=>`\\\\x${e.charCodeAt(0).toString(16).toLowerCase()}`)}',
	count: 1,
};

export const PARADIS_BUILT_IN_EXTENSION_PATCHES: readonly IParadisBuiltInExtensionPatch[] = [
	{
		name: 'jeanp413.open-remote-ssh',
		version: '0.6.2',
		marker: '/* PARA-CODE: open-remote-ssh patch v1 (build/lib/paradisBuiltInExtensionPatches.ts) */',
		files: [
			{
				path: 'lib/extension.js',
				sha256: '81ce67f99730395e0977154ee63df5dbbbd32d41848c507dfc11a8c6d34c3328',
				replacements: [OPEN_REMOTE_SSH_ENCODED_AUTHORITY],
			},
		],
	},
];

function findPatch(name: string, patches: readonly IParadisBuiltInExtensionPatch[]): IParadisBuiltInExtensionPatch | undefined {
	return patches.find(patch => patch.name === name);
}

/**
 * この拡張に当てるパッチを返す。パッチのある拡張で版が違えば投げる（黙って素のまま配らない）。
 */
export function paradisBuiltInExtensionPatchFor(extension: { name: string; version: string }, patches: readonly IParadisBuiltInExtensionPatch[] = PARADIS_BUILT_IN_EXTENSION_PATCHES): IParadisBuiltInExtensionPatch | undefined {
	const patch = findPatch(extension.name, patches);
	if (patch && patch.version !== extension.version) {
		throw new Error(`Para Code patch for built-in extension ${extension.name} targets ${patch.version}, but product.json has ${extension.version}. Check that the replacements still apply and update build/lib/paradisBuiltInExtensionPatches.ts.`);
	}
	return patch;
}

/** 1 つのファイルへ置き換えを当てる。sha256 か回数が違えば投げる。 */
export function paradisPatchBuiltInExtensionFile(patch: IParadisBuiltInExtensionPatch, filePatch: IParadisBuiltInExtensionFilePatch, contents: Buffer): Buffer {
	const actual = crypto.createHash('sha256').update(contents).digest('hex');
	if (actual !== filePatch.sha256) {
		throw new Error(`Para Code patch for ${patch.name}@${patch.version}: ${filePatch.path} has sha256 ${actual}, expected ${filePatch.sha256}.`);
	}
	let text = contents.toString('utf8');
	for (const replacement of filePatch.replacements) {
		const parts = text.split(replacement.find);
		const found = parts.length - 1;
		if (found !== replacement.count) {
			throw new Error(`Para Code patch for ${patch.name}@${patch.version}: "${replacement.reason}" matched ${found} time(s) in ${filePatch.path}, expected ${replacement.count}.`);
		}
		text = parts.join(replacement.replace);
	}
	return Buffer.from(`${patch.marker}\n${text}`, 'utf8');
}

/** 展開したファイルの中身を読む。zip から来るファイルは Buffer ではなくストリームのことがある。 */
async function readContents(file: File): Promise<Buffer> {
	if (file.isBuffer()) {
		return file.contents;
	}
	if (file.isStream()) {
		// readable-stream 2 のストリームは for await で読めないので、イベントで集める
		const stream = file.contents;
		return new Promise<Buffer>((resolve, reject) => {
			const chunks: Buffer[] = [];
			stream.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
			stream.once('error', reject);
			stream.once('end', () => resolve(Buffer.concat(chunks)));
		});
	}
	throw new Error(`${file.relative} has no contents`);
}

function normalize(relativePath: string): string {
	return relativePath.replace(/\\/g, '/');
}

/**
 * 拡張のファイル（vinyl。パスは拡張のフォルダからの相対）を流しながらパッチを当てる。
 * パッチの無い拡張はそのまま通す。書き換えるはずのファイルが流れてこなければ、終わりで投げる。
 */
export function paradisPatchBuiltInExtensionStream(extension: { name: string; version: string }, patches: readonly IParadisBuiltInExtensionPatch[] = PARADIS_BUILT_IN_EXTENSION_PATCHES): Transform {
	const patch = paradisBuiltInExtensionPatchFor(extension, patches);
	const pending = new Map((patch?.files ?? []).map(filePatch => [filePatch.path, filePatch]));
	return new Transform({
		objectMode: true,
		transform(file: File, _encoding, done) {
			const filePatch = patch && !file.isDirectory() ? pending.get(normalize(file.relative)) : undefined;
			if (!patch || !filePatch) {
				done(undefined, file);
				return;
			}
			// 置き換えで投げた例外も done へ渡す（`.then(ok, err)` だと ok の中の例外が漏れて止まったままになる）
			readContents(file).then(contents => {
				file.contents = paradisPatchBuiltInExtensionFile(patch, filePatch, contents);
				pending.delete(filePatch.path);
			}).then(() => done(undefined, file), error => done(error));
		},
		flush(done) {
			if (patch && pending.size > 0) {
				done(new Error(`Para Code patch for ${patch.name}@${patch.version}: ${[...pending.keys()].join(', ')} not found in the extension.`));
				return;
			}
			done();
		}
	});
}

/**
 * 取り置き（`.build/builtInExtensions/<name>`）にパッチが当たっているか。パッチの無い拡張は常に true。
 * 印が無ければ false を返し、呼び出し側に取り直させる。
 */
export function paradisIsBuiltInExtensionPatched(extension: { name: string; version: string }, extensionPath: string, patches: readonly IParadisBuiltInExtensionPatch[] = PARADIS_BUILT_IN_EXTENSION_PATCHES): boolean {
	const patch = paradisBuiltInExtensionPatchFor(extension, patches);
	if (!patch) {
		return true;
	}
	return patch.files.every(filePatch => {
		try {
			return fs.readFileSync(path.join(extensionPath, filePatch.path), 'utf8').startsWith(`${patch.marker}\n`);
		} catch {
			return false;
		}
	});
}
