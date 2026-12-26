/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 裏で起こす CLI を PATH から探すための共通部品。
//
// `vs/base/node/processes.ts` の findExecutable は、PATH で見つからないときと、PATH に空・相対の項目があるときに
// 作業フォルダからも探す。裏で動くプロセスには「利用者が今いるフォルダ」が無いので、ここでは PATH の絶対パスの項目だけを見る。

import * as fs from 'fs';
import { posix, win32 } from '../../base/common/path.js';

function pathModule(platform: NodeJS.Platform) {
	return platform === 'win32' ? win32 : posix;
}

/** 環境変数の名前が PATH か（Windows は大文字と小文字を区別しない）。 */
function isPathKey(key: string, platform: NodeJS.Platform): boolean {
	return platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH';
}

/** PATH の文字列から、絶対パスの項目だけを順番どおりに取り出す（空・相対の項目は除く）。 */
export function paradisAbsolutePathEntries(pathValue: string | undefined, platform: NodeJS.Platform = process.platform): string[] {
	const path = pathModule(platform);
	return (pathValue ?? '').split(path.delimiter).filter(entry => path.isAbsolute(entry));
}

/**
 * PATH を絶対パスの項目だけにした環境変数の写し。名前だけで起こす CLI と、`#!/usr/bin/env node` のようにさらに PATH から
 * 探されるものの両方に効く。1 つも残らなければ PATH ごと外す（空の PATH は作業フォルダを指すため）。
 */
export function paradisWithAbsolutePath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (!isPathKey(key, platform)) {
			result[key] = value;
			continue;
		}
		const entries = paradisAbsolutePathEntries(value, platform);
		if (entries.length > 0) {
			result[key] = entries.join(pathModule(platform).delimiter);
		}
	}
	return result;
}

/** 実行できるファイルか（Windows はファイルがあるか）。フォルダは含めない。 */
export async function paradisIsExecutableFile(file: string): Promise<boolean> {
	try {
		await fs.promises.access(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
	} catch {
		return false;
	}
	try {
		return !(await fs.promises.stat(file)).isDirectory();
	} catch {
		// Windows のストアのアプリの入口は、あっても stat できない
		return true;
	}
}

export interface IParadisFindOnPathOptions {
	/** 見ないディレクトリか（Para Code のペイン用ランチャーの置き場所など）。 */
	readonly exclude?: (dir: string) => boolean;
	/** 既定は {@link paradisIsExecutableFile}。 */
	readonly fileExists?: (path: string) => Promise<boolean>;
	readonly platform?: NodeJS.Platform;
}

/**
 * コマンドを PATH の絶対パスの項目から探し、見つかった絶対パスを返す。Windows は PATHEXT の拡張子を付けた名前を先に見る。
 * 見つからなければ undefined（作業フォルダは見ない）。
 */
export async function paradisFindExecutableOnPath(name: string, env: NodeJS.ProcessEnv, options: IParadisFindOnPathOptions = {}): Promise<string | undefined> {
	const platform = options.platform ?? process.platform;
	const fileExists = options.fileExists ?? paradisIsExecutableFile;
	const valueOf = (wanted: string) => platform === 'win32'
		? Object.entries(env).find(([key]) => key.toUpperCase() === wanted)?.[1]
		: env[wanted];
	const names = platform === 'win32'
		? [...(valueOf('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(extension => extension.length > 0).map(extension => `${name}${extension}`), name]
		: [name];
	for (const dir of paradisAbsolutePathEntries(valueOf('PATH'), platform)) {
		if (options.exclude?.(dir)) {
			continue;
		}
		for (const candidate of names) {
			const file = pathModule(platform).join(dir, candidate);
			if (await fileExists(file)) {
				return file;
			}
		}
	}
	return undefined;
}
