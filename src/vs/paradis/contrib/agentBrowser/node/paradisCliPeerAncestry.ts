/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録を頼んできたプロセスの「起動元の鎖」（例 `para ← zsh ← claude ← zsh ← iTerm2`）を読む。
// 承認のダイアログに出し、祖先にエージェント（claude・codex など）や sshd が居るかの印に使う。
//
// どれも偽れる手がかり（`setsid`・`nohup`・`launchctl` で鎖は切れる）なので、通すかどうかの決め手にはしない。
// 決め手は利用者の Touch ID（人だけの操作）と、接続先ごとの範囲。ここは利用者が判断する材料と、正直なエージェントの
// 取り違えを止める既定値のためだけに使う。Windows では読まない（分からないとして扱う）。

import { basename } from '../../../../base/common/path.js';
import { paradisExecWithTimeout, paradisParseLsofPeerPids } from './paradisCdpPeerResolver.js';

/** たどる段の上限。 */
const MAX_DEPTH = 12;
const EXEC_TIMEOUT_MS = 5000;

/** 祖先に居たらエージェントからの要求とみなす実行ファイルの名前。 */
const AGENT_PROCESS_NAMES: ReadonlySet<string> = new Set(['claude', 'codex', 'codex-cli', 'codexcli', 'agy', 'antigravity', 'opencode', 'gemini', 'cursor-agent', 'aider', 'goose', 'amp', 'droid', 'qwen', 'kimi']);
/** 祖先に居たら SSH のログインの中からとみなす名前。 */
const SSH_PROCESS_NAMES: ReadonlySet<string> = new Set(['sshd', 'sshd-session', 'sshd-auth']);

/** 起動元の鎖（自分から祖先へ）と、そこから分かる印。 */
export interface IParadisCliPeerAncestry {
	/** 表示用の名前（自分から祖先へ。`.app` の中の実行ファイルはアプリの名前）。 */
	readonly names: readonly string[];
	/** 祖先にエージェントの名前があった（あれば最初のもの）。 */
	readonly agent?: string;
	/** 祖先に sshd があった（SSH でこの Mac に入って打った）。 */
	readonly ssh: boolean;
}

/** `ps -A -o pid=,ppid=,comm=` の 1 行分。 */
interface IProcessRow {
	readonly ppid: number;
	readonly command: string;
}

/** `ps -A -o pid=,ppid=,comm=` の出力を読む（コマンドには空白が入りうるので 3 列目以降をつなぐ）。 */
export function paradisParseProcessTableWithNames(stdout: string): ReadonlyMap<number, IProcessRow> {
	const table = new Map<number, IProcessRow>();
	for (const line of stdout.split('\n')) {
		const match = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<command>.+?)\s*$/.exec(line);
		if (!match?.groups) {
			continue;
		}
		const pid = Number.parseInt(match.groups.pid, 10);
		const ppid = Number.parseInt(match.groups.ppid, 10);
		if (Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(ppid)) {
			table.set(pid, { ppid, command: match.groups.command });
		}
	}
	return table;
}

/**
 * 表示用の名前。`/Applications/Warp.app/Contents/MacOS/stable` は `Warp`、`-zsh` は `zsh`。アプリの名前で出すのは
 * `/Applications`・`/System/Applications`・`~/Applications` の中のアプリだけ（`/tmp/Warp.app/...` で名乗らせない）。
 */
export function paradisProcessDisplayName(command: string): string {
	const app = /^(?:\/System)?(?:\/Users\/[^/]+)?\/Applications\/(?:[^/]+\/)*?(?<app>[^/]+)\.app\/Contents\/MacOS\//.exec(command);
	if (app?.groups) {
		return app.groups.app;
	}
	return basename(command).replace(/^-/, '');
}

/** プロセス表から、`pid` から祖先への鎖を作る。 */
export function paradisCliPeerAncestryFromTable(table: ReadonlyMap<number, IProcessRow>, pid: number): IParadisCliPeerAncestry {
	const names: string[] = [];
	const executables: string[] = [];
	const seen = new Set<number>();
	let current = pid;
	for (let depth = 0; depth < MAX_DEPTH && current > 1 && !seen.has(current); depth++) {
		seen.add(current);
		const row = table.get(current);
		if (!row) {
			break;
		}
		names.push(paradisProcessDisplayName(row.command));
		executables.push(basename(row.command.split(' ')[0]).replace(/^-/, '').toLowerCase());
		current = row.ppid;
	}
	const lower = names.map(name => name.toLowerCase());
	// 見分けは表示の名前と実行ファイルの名前の両方で行う（`CodexCLI.app/.../codex` のようにアプリに入った CLI）
	const agent = lower.slice(1).find(name => AGENT_PROCESS_NAMES.has(name)) ?? executables.slice(1).find(name => AGENT_PROCESS_NAMES.has(name));
	return { names, ...(agent !== undefined ? { agent } : {}), ssh: lower.some(name => SSH_PROCESS_NAMES.has(name)) };
}

/**
 * `127.0.0.1:<clientPort> -> 127.0.0.1:<serverPort>` の接続を持つプロセスの起動元の鎖。読めなければ undefined
 * （Windows・コマンドの失敗・接続の持ち主が 1 つに決まらない）。
 */
export async function paradisReadCliPeerAncestry(clientPort: number, serverPort: number): Promise<IParadisCliPeerAncestry | undefined> {
	if (process.platform === 'win32') {
		return undefined;
	}
	try {
		const [lsof, ps] = await Promise.all([
			paradisExecWithTimeout(`lsof -nP -iTCP:${clientPort} -sTCP:ESTABLISHED || true`, EXEC_TIMEOUT_MS, 1024 * 1024),
			paradisExecWithTimeout('ps -A -o pid=,ppid=,comm=', EXEC_TIMEOUT_MS, 8 * 1024 * 1024),
		]);
		const pids = paradisParseLsofPeerPids(lsof.stdout, clientPort, serverPort, process.pid);
		return pids.length === 1 ? paradisCliPeerAncestryFromTable(paradisParseProcessTableWithNames(ps.stdout), pids[0]) : undefined;
	} catch {
		return undefined;
	}
}
