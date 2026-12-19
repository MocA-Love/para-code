/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外のターミナルで `para` を打てるようにするスクリプトを置く・外す（main プロセス）。`/usr/local/bin/para` に書けなければ
// `~/.local/bin/para` に置く。同じ名前のファイルがあっても、Para Code が置いたもの（印のあるもの）でなければ触らない。
// paradis.mainProcess.contribution.ts から 1 回だけ登録する。

import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { Event } from '../../../../base/common/event.js';
import { dirname, join } from '../../../../base/common/path.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import {
	PARADIS_CLI_SHELL_COMMAND_CHANNEL, ParadisCliShellCommandMethod, ParadisCliShellCommandResult,
	paradisCliShellCommandScript, paradisCliShellCommandTargets, paradisIsCliShellCommandScript, paradisPathIncludes,
} from '../common/paradisCliShellCommand.js';

export interface IParadisCliShellCommandChannelHost {
	registerChannel(channelName: string, channel: IServerChannel<string>): void;
}

/** 普通のファイルなら中身（シンボリックリンク・ディレクトリ・FIFO などは読まない）。無ければ undefined、ほかは null。 */
async function readRegularFile(path: string): Promise<string | undefined | null> {
	try {
		const stat = await fs.lstat(path);
		if (!stat.isFile()) {
			return null;
		}
	} catch {
		return undefined;
	}
	try {
		return await fs.readFile(path, 'utf8');
	} catch {
		return null;
	}
}

/** 利用者のシェルが見る PATH の見込み（main プロセスの PATH は Dock から起動すると短いので、macOS は `/etc/paths` も足す）。 */
async function likelyShellPath(pathValue: string | undefined): Promise<string> {
	let systemPaths = '';
	if (process.platform === 'darwin') {
		systemPaths = (await fs.readFile('/etc/paths', 'utf8').catch(() => '')).split('\n').map(line => line.trim()).filter(line => line.length > 0).join(':');
	}
	return [pathValue ?? '', systemPaths].filter(part => part.length > 0).join(':');
}

export async function paradisInstallCliShellCommand(appRoot: string, executable: string, home: string = homedir(), pathValue: string | undefined = process.env.PATH, targets: readonly string[] = paradisCliShellCommandTargets(home)): Promise<ParadisCliShellCommandResult> {
	if (process.platform === 'win32') {
		return { ok: false, reason: 'unsupported' };
	}
	const script = paradisCliShellCommandScript(join(appRoot, 'resources', 'paradis', 'cli', 'para'), executable);
	let foreign: string | undefined;
	for (const target of targets) {
		const existing = await readRegularFile(target);
		if (existing === null || (existing !== undefined && !paradisIsCliShellCommandScript(existing))) {
			foreign ??= target;
			continue;
		}
		const temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`;
		try {
			if (target.startsWith(home)) {
				await fs.mkdir(dirname(target), { recursive: true });
			}
			await fs.writeFile(temporary, script, { encoding: 'utf8', mode: 0o755, flag: 'wx' });
			await fs.rename(temporary, target);
		} catch {
			await fs.unlink(temporary).catch(() => undefined);
			// 書けなければ次の候補へ
			continue;
		}
		return {
			ok: true, path: target, onPath: paradisPathIncludes(await likelyShellPath(pathValue), dirname(target)),
			...(foreign !== undefined ? { shadowedBy: foreign } : {}),
		};
	}
	return { ok: false, reason: foreign !== undefined ? 'not-ours' : 'not-writable' };
}

export async function paradisUninstallCliShellCommand(home: string = homedir(), targets: readonly string[] = paradisCliShellCommandTargets(home)): Promise<ParadisCliShellCommandResult> {
	let removed: string | undefined;
	for (const target of targets) {
		const existing = await readRegularFile(target);
		if (typeof existing === 'string' && paradisIsCliShellCommandScript(existing)) {
			try {
				await fs.unlink(target);
				removed ??= target;
			} catch {
				// 消せないものは残す
			}
		}
	}
	return removed !== undefined ? { ok: true, path: removed, onPath: false } : { ok: false, reason: 'not-installed' };
}

class ParadisCliShellCommandChannel implements IServerChannel<string> {
	constructor(private readonly appRoot: string, private readonly isBuilt: boolean) { }

	listen<T>(_ctx: string, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: string, command: string): Promise<T> {
		switch (command) {
			case ParadisCliShellCommandMethod.Install:
				// 開発版から入れると、配布版の置いた para をワークツリーの中を指すものに書き換えてしまう
				if (!this.isBuilt) {
					return { ok: false, reason: 'development-build' } satisfies ParadisCliShellCommandResult as T;
				}
				return await paradisInstallCliShellCommand(this.appRoot, process.execPath) as T;
			case ParadisCliShellCommandMethod.Uninstall:
				return await paradisUninstallCliShellCommand() as T;
		}
		throw new Error(`Method not found: ${command}`);
	}
}

/** main プロセスにチャネルを登録する。 */
export function paradisRegisterCliShellCommand(host: IParadisCliShellCommandChannelHost, appRoot: string, isBuilt: boolean): void {
	host.registerChannel(PARADIS_CLI_SHELL_COMMAND_CHANNEL, new ParadisCliShellCommandChannel(appRoot, isBuilt));
}
