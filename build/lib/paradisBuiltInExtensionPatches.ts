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
	/**
	 * package.json の `contributes.configuration` に足す設定（キー → スキーマ）。package.json は
	 * ビルドが `__metadata` を書き足した後に流れてくるので、sha256 ではなく JSON として足す。
	 * 既に同じキーがあればビルドを落とす（拡張が自前で持つようになったら、パッチを外す）。
	 */
	readonly configuration?: { readonly [key: string]: object };
	/**
	 * package.json の既存の設定の既定値を直す（キー → 直す前と後）。直す前の値が違えばビルドを落とす
	 * （拡張の側で直ったら、パッチを外す）。
	 */
	readonly defaults?: { readonly [key: string]: { readonly from: unknown; readonly to: unknown } };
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

/**
 * `remote.SSH.serverPickPortsFromRange`（VS Code 公式の Remote-SSH と同じ設定）の中身。
 * 接続先の SSH が転送先のポートを絞っている（sshd の `PermitOpen` など）と、サーバーが `--port=0`
 * で選んだポートへの転送が拒まれて WebSocket 1006 になる。ホスト（ssh config の Host 名。公式と同じく
 * 完全一致）に範囲があれば、サーバーへ `--port=<開始>-<終了>` を渡し、サーバー（`src/server-main.ts`
 * の `parsePort`）に範囲の中の空きポートを選ばせる。空きが無ければサーバーが起動に失敗し、接続は
 * エラーになる（公式と同じ）。
 *
 * - 書式は公式の `^\d+-\d+$` に加え、サーバーと同じく `1 <= 開始 <= 終了 <= 65535` を確かめる。
 *   違えば範囲を使わず（従来の `--port=0`）、拡張のログ（Remote - SSH）にエラーを残す
 * - 同じ版のサーバーが既に動いていれば、拡張はそれを使い続ける（止めない。止めるとほかの窓の
 *   ターミナルが落ちる）。そのサーバーのポートが範囲の外なら、ログと警告で知らせる
 * - ソケットで待ち受ける設定（`remoteServerListenOnSocket`）のときは何もしない
 *
 * 引数: (設定の値, ホスト名, ソケットで待ち受けるか, 拡張のロガー, vscode.window)。
 * 返り値の `flag` をサーバーの起動の引数に使い（無ければ `--port=0`）、`check` に実際のポートを渡す。
 */
export const PARADIS_SERVER_PORT_RANGE_HELPER = '(function(ranges,host,useSocket,logger,window){' +
	'const none={flag:void 0,check(){}};' +
	'if(useSocket||!ranges||typeof ranges!=="object"||!Object.prototype.hasOwnProperty.call(ranges,host)){return none}' +
	'const raw=ranges[host];' +
	'const match=typeof raw==="string"?/^(\\d+)-(\\d+)$/.exec(raw):null;' +
	'const start=match?parseInt(match[1],10):NaN,end=match?parseInt(match[2],10):NaN;' +
	'if(!(start>0&&start<=end&&end<=65535)){' +
	'const invalid=`remote.SSH.serverPickPortsFromRange: ignoring ${JSON.stringify(raw)} for "${host}". Use "start-end" with 1 <= start <= end <= 65535. Starting the server on a random port.`;' +
	'logger.error(invalid);void window.showWarningMessage(invalid);' +
	'return none}' +
	'logger.info(`remote.SSH.serverPickPortsFromRange: the server for "${host}" picks a port in ${start}-${end}`);' +
	'return{flag:`--port=${start}-${end}`,check(listeningOn){' +
	'const port=typeof listeningOn==="number"?listeningOn:/^\\d+$/.test(String(listeningOn))?parseInt(String(listeningOn),10):NaN;' +
	'if(!Number.isInteger(port)){logger.error(`remote.SSH.serverPickPortsFromRange: could not read the port of the server for "${host}". If no port in ${start}-${end} is free, the server fails to start; see the server log on the host.`);return}' +
	'if(port>=start&&port<=end){logger.info(`remote.SSH.serverPickPortsFromRange: the server for "${host}" listens on ${port}`);return}' +
	'const message=`The server on "${host}" is already running on port ${port}, outside remote.SSH.serverPickPortsFromRange (${start}-${end}). Stop the running server on the host so that the next connection starts one inside the range.`;' +
	'logger.error(message);void window.showWarningMessage(message)}}' +
	'})';

/** 接続を始めるとき、接続先のホストの範囲を読んで、サーバーを起動する script の生成側へ渡す。 */
const OPEN_REMOTE_SSH_READ_PORT_RANGE: IParadisReplacement = {
	reason: 'read remote.SSH.serverPickPortsFromRange for the host',
	find: 'y=n.get("remoteServerListenOnSocket",!1),',
	replace: `y=n.get("remoteServerListenOnSocket",!1),paradisServerPorts$=globalThis.__paradisSshServerPorts=${PARADIS_SERVER_PORT_RANGE_HELPER}(n.get("serverPickPortsFromRange",{}),e.hostname,y,this.logger,f.window),`,
	count: 1,
};

/** サーバーを起動する script（bash と PowerShell）の `--port=0` を、範囲があれば `--port=<範囲>` にする。 */
const OPEN_REMOTE_SSH_PORT_FLAG: IParadisReplacement = {
	reason: 'start the server with --port=<range>',
	find: ':"--port=0"',
	replace: ':(globalThis.__paradisSshServerPorts?.flag||"--port=0")',
	count: 2,
};

/** ssh2 の経路: サーバーの返したポートが範囲の中かを確かめてから転送を張る。 */
const OPEN_REMOTE_SSH_CHECK_PORT_SSH2: IParadisReplacement = {
	reason: 'check the server port (ssh2 backend)',
	find: 'const ae=await this.openTunnel(0,oe.listeningOn);',
	replace: 'paradisServerPorts$.check(oe.listeningOn);const ae=await this.openTunnel(0,oe.listeningOn);',
	count: 1,
};

/** native の経路: 同じく確かめてから転送を張る。 */
const OPEN_REMOTE_SSH_CHECK_PORT_NATIVE: IParadisReplacement = {
	reason: 'check the server port (native backend)',
	find: 'N=await this.openNativeTunnel(0,I.listeningOn,I.socksPort);',
	replace: 'N=(paradisServerPorts$.check(I.listeningOn),await this.openNativeTunnel(0,I.listeningOn,I.socksPort));',
	count: 1,
};

/** package.json に足す設定。名前と値の書式は公式の Remote-SSH と同じ。説明は公式の文を写さず自前で書く（公式は MIT ではない）。 */
const OPEN_REMOTE_SSH_PORT_RANGE_SETTING = {
	'remote.SSH.serverPickPortsFromRange': {
		type: 'object',
		markdownDescription: 'Ports the server on the **remote** host may listen on, per SSH host. Each key is a host name as written in your SSH config (`Host`), and each value is a range such as `"28100-28109"`. Use this when the host only allows forwarding to some ports. The server takes the first free port in the range and fails to start when none is free. An invalid range is ignored and the server picks a random port.',
		scope: 'application',
		additionalProperties: {
			type: 'string',
			pattern: '^\\d+-\\d+$',
		},
	},
};

/**
 * 0.6.2 の package.json は `remote.SSH.localServerDownload` の既定が綴り誤りの `"autor"` で、script の
 * `auto` に当たらず、手元でダウンロードする代替が既定で働かない。本家の意図は `auto`: 同じ PR
 * （jeanp413/open-remote-ssh#411）のコードは `get('localServerDownload', 'auto')` で読み、型は
 * `'auto' | 'always' | 'off'`、enum と説明も `auto` だけを挙げる。なお ssh2 の経路は `"off"` を固定で
 * 渡すので、この既定が効くのは native の経路だけ。
 */
const OPEN_REMOTE_SSH_DEFAULTS = {
	'remote.SSH.localServerDownload': { from: 'autor', to: 'auto' },
};

export const PARADIS_BUILT_IN_EXTENSION_PATCHES: readonly IParadisBuiltInExtensionPatch[] = [
	{
		name: 'jeanp413.open-remote-ssh',
		version: '0.6.2',
		marker: '/* PARA-CODE: open-remote-ssh patch v4 (build/lib/paradisBuiltInExtensionPatches.ts) */',
		files: [
			{
				path: 'lib/extension.js',
				sha256: '81ce67f99730395e0977154ee63df5dbbbd32d41848c507dfc11a8c6d34c3328',
				replacements: [OPEN_REMOTE_SSH_ENCODED_AUTHORITY, OPEN_REMOTE_SSH_READ_PORT_RANGE, OPEN_REMOTE_SSH_PORT_FLAG, OPEN_REMOTE_SSH_CHECK_PORT_SSH2, OPEN_REMOTE_SSH_CHECK_PORT_NATIVE],
			},
		],
		configuration: OPEN_REMOTE_SSH_PORT_RANGE_SETTING,
		defaults: OPEN_REMOTE_SSH_DEFAULTS,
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

const MANIFEST = 'package.json';

interface IManifest {
	contributes?: { configuration?: IConfigurationSection | IConfigurationSection[] };
}

interface IConfigurationSection {
	properties?: { [key: string]: object };
}

function configurationSections(manifest: IManifest): IConfigurationSection[] {
	const configuration = manifest.contributes?.configuration;
	return Array.isArray(configuration) ? configuration : configuration ? [configuration] : [];
}

/** package.json の `contributes.configuration` に設定を足す。足す先が無い・既にあるなら投げる。 */
export function paradisPatchBuiltInExtensionManifest(patch: IParadisBuiltInExtensionPatch, contents: Buffer): Buffer {
	const manifest: IManifest = JSON.parse(contents.toString('utf8'));
	const sections = configurationSections(manifest);
	const target = sections.find(section => section.properties);
	if (!target?.properties) {
		throw new Error(`Para Code patch for ${patch.name}@${patch.version}: ${MANIFEST} has no contributes.configuration properties.`);
	}
	for (const [key, schema] of Object.entries(patch.configuration ?? {})) {
		if (sections.some(section => section.properties && Object.prototype.hasOwnProperty.call(section.properties, key))) {
			throw new Error(`Para Code patch for ${patch.name}@${patch.version}: ${MANIFEST} already contributes ${key}. Remove it from build/lib/paradisBuiltInExtensionPatches.ts.`);
		}
		target.properties[key] = schema;
	}
	for (const [key, { from, to }] of Object.entries(patch.defaults ?? {})) {
		const schema = sections.map(section => section.properties?.[key]).find(value => value !== undefined) as { default?: unknown } | undefined;
		if (!schema || schema.default !== from) {
			throw new Error(`Para Code patch for ${patch.name}@${patch.version}: ${MANIFEST} has default ${JSON.stringify(schema?.default)} for ${key}, expected ${JSON.stringify(from)}. Remove it from build/lib/paradisBuiltInExtensionPatches.ts if the extension fixed it.`);
		}
		schema.default = to;
	}
	return Buffer.from(JSON.stringify(manifest, null, '\t') + '\n', 'utf8');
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
	const pending = new Map<string, IParadisBuiltInExtensionFilePatch | undefined>((patch?.files ?? []).map(filePatch => [filePatch.path, filePatch]));
	if (patch?.configuration || patch?.defaults) {
		pending.set(MANIFEST, undefined);
	}
	return new Transform({
		objectMode: true,
		transform(file: File, _encoding, done) {
			const relative = normalize(file.relative);
			if (!patch || file.isDirectory() || !pending.has(relative)) {
				done(undefined, file);
				return;
			}
			const filePatch = pending.get(relative);
			// 置き換えで投げた例外も done へ渡す（`.then(ok, err)` だと ok の中の例外が漏れて止まったままになる）
			readContents(file).then(contents => {
				file.contents = filePatch ? paradisPatchBuiltInExtensionFile(patch, filePatch, contents) : paradisPatchBuiltInExtensionManifest(patch, contents);
				pending.delete(relative);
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
	try {
		const manifest: IManifest = JSON.parse(fs.readFileSync(path.join(extensionPath, MANIFEST), 'utf8'));
		const properties = (key: string) => configurationSections(manifest).map(section => section.properties?.[key]).find(value => value !== undefined) as { default?: unknown } | undefined;
		const contributed = Object.keys(patch.configuration ?? {}).every(key => properties(key) !== undefined)
			&& Object.entries(patch.defaults ?? {}).every(([key, { to }]) => properties(key)?.default === to);
		return contributed && patch.files.every(filePatch => fs.readFileSync(path.join(extensionPath, filePatch.path), 'utf8').startsWith(`${patch.marker}\n`));
	} catch {
		return false;
	}
}
