/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { ProcessItem } from '../../../base/common/processes.js';
import { listProcesses } from '../../../base/node/ps.js';

/*
 * The child process list that `ChildProcessMonitor` (childProcessMonitor.ts) asks for after a
 * terminal prints output, at most every 5 seconds per terminal.
 *
 * Upstream calls `listProcesses` (ps.ts), which on Linux starts `which ps`, `ps -ax` over the whole
 * machine and `cpuUsage.sh` (with `sed`, `cat` and a one-second `sleep`) every time. An agent TUI
 * redraws all the time, so this runs for every busy terminal and the pty host spends several times
 * its own CPU in those processes. The monitor only reads the direct children of the shell and the
 * command line of a single child, so on Linux we read those from /proc without starting anything.
 *
 * On macOS upstream starts two shells, `which ps` and `ps -ax`, which reads the command line of every
 * process on the machine. We ask `pgrep` for the direct children instead, and `ps` for the command
 * line only when there is a single child (the monitor counts the children otherwise).
 *
 * Windows keeps upstream's `listProcesses`, as do Linux when /proc cannot answer and macOS when
 * `pgrep` or `ps` fails.
 */

/** Reads a /proc file as text. Injectable for tests. */
export type ParadisProcReader = (path: string) => Promise<string>;

/** Runs a command without a shell. `code` is undefined when it did not start, timed out or was killed. */
export type ParadisCommandRunner = (file: string, args: readonly string[]) => Promise<{ readonly code: number | undefined; readonly stdout: string }>;

const COMMAND_TIMEOUT_MS = 10_000;

function runCommand(file: string, args: readonly string[]): ReturnType<ParadisCommandRunner> {
	return new Promise(resolve => {
		execFile(file, [...args], { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) => {
			resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : undefined, stdout });
		});
	});
}

/** The pty host's view of a pid's children (direct children only; the monitor reads nothing deeper). */
export async function paradisListChildProcesses(rootPid: number, readProc: ParadisProcReader = path => fs.readFile(path, 'utf8'), platform: NodeJS.Platform = process.platform, run: ParadisCommandRunner = runCommand): Promise<ProcessItem> {
	if (platform === 'linux') {
		const item = await paradisLinuxProcessWithChildren(rootPid, readProc);
		if (item !== undefined) {
			return item;
		}
	}
	if (platform === 'darwin') {
		const item = await paradisDarwinProcessWithChildren(rootPid, run);
		if (item !== undefined) {
			return item;
		}
	}
	return listProcesses(rootPid);
}

/**
 * The root and its direct children on macOS. Undefined when the commands cannot answer: the caller
 * falls back to `listProcesses`. A root that is gone has no children. The command line is filled in
 * only for a single child, and the root's is left empty.
 */
async function paradisDarwinProcessWithChildren(rootPid: number, run: ParadisCommandRunner): Promise<ProcessItem | undefined> {
	// -a: without it pgrep leaves out its own ancestors, such as a Para Code started from this very terminal
	const found = await run('/usr/bin/pgrep', ['-a', '-P', String(rootPid)]);
	// 1 means that nothing matched
	if (found.code !== 0 && found.code !== 1) {
		return undefined;
	}
	const pids = found.stdout.split('\n').map(line => Number(line.trim())).filter(pid => Number.isSafeInteger(pid) && pid > 0).sort((a, b) => a - b);
	const root: ProcessItem = { name: '', cmd: '', pid: rootPid, ppid: 0, load: 0, mem: 0 };
	if (pids.length === 0) {
		return root;
	}
	let cmd = '';
	if (pids.length === 1) {
		const line = await run('/bin/ps', ['-o', 'command=', '-p', String(pids[0])]);
		if (line.code === 1) {
			return root; // the child ended in between
		}
		if (line.code !== 0) {
			return undefined;
		}
		cmd = line.stdout.trim();
	}
	return { ...root, children: pids.map(pid => ({ name: cmd, cmd, pid, ppid: rootPid, load: 0, mem: 0 })) };
}

/** Splits `/proc/<pid>/stat`: the command name may hold spaces and parentheses, so cut at the last `)`. */
export function paradisParseProcStat(stat: string): { readonly comm: string; readonly state: string; readonly ppid: number; readonly startTime: string } | undefined {
	const open = stat.indexOf('(');
	const close = stat.lastIndexOf(')');
	if (open < 0 || close < open) {
		return undefined;
	}
	// Fields after the name: state(3) ppid(4) ... starttime(22)
	const fields = stat.slice(close + 2).split(' ');
	const ppid = Number(fields[1]);
	if (fields.length < 20 || !Number.isInteger(ppid)) {
		return undefined;
	}
	return { comm: stat.slice(open + 1, close), state: fields[0], ppid, startTime: fields[19] };
}

/**
 * The command line as `ps -o command=` shows it: arguments joined with spaces, or `[name]` when the
 * process has no arguments (a zombie or a kernel thread), with ` <defunct>` for a zombie.
 */
export function paradisCommandLineFromProc(cmdline: string, comm: string, state: string): string {
	// Node rewrites its argv area for `process.title` and pads it with NULs; ps drops them all
	const args = cmdline.replace(/\0+$/, '');
	if (args.length > 0) {
		return args.split('\0').join(' ');
	}
	return state === 'Z' ? `[${comm}] <defunct>` : `[${comm}]`;
}

/**
 * The command line as `ps -o command=` shows it under `LC_ALL=C` (`cmdline` read as raw bytes):
 * NUL and newline become spaces, other control bytes `.`, and every byte above ASCII `?`.
 */
export function paradisCLocaleCommandLineFromProc(cmdline: Buffer, comm: string, state: string): string {
	const escape = (bytes: Buffer) => {
		let result = '';
		for (const byte of bytes) {
			result += byte === 0 || byte === 0x0a ? ' ' : byte < 0x20 || byte === 0x7f ? '.' : byte > 0x7f ? '?' : String.fromCharCode(byte);
		}
		return result;
	};
	let end = cmdline.length;
	while (end > 0 && cmdline[end - 1] === 0) {
		end--;
	}
	const args = cmdline.subarray(0, end);
	if (args.length > 0) {
		return escape(args);
	}
	const name = escape(Buffer.from(comm, 'utf8'));
	return state === 'Z' ? `[${name}] <defunct>` : `[${name}]`;
}

/** Reads a process's command line from /proc, as `ps -o command=` shows it. Undefined when it is gone. */
export async function paradisReadProcCommandLine(pid: number, readProc: ParadisProcReader): Promise<{ readonly command: string; readonly ppid: number; readonly startTime: string } | undefined> {
	try {
		const [stat, cmdline] = await Promise.all([readProc(`/proc/${pid}/stat`), readProc(`/proc/${pid}/cmdline`)]);
		const parsed = paradisParseProcStat(stat);
		return parsed === undefined ? undefined : { command: paradisCommandLineFromProc(cmdline, parsed.comm, parsed.state), ppid: parsed.ppid, startTime: parsed.startTime };
	} catch {
		return undefined;
	}
}

/**
 * The pids of a process's direct children. `task/<tid>/children` lists the children each thread
 * started, so the union over the threads is every child of the process. Throws when /proc cannot
 * answer: `ENOENT` on the task directory means the process is gone; anything else (no `children`
 * files without CONFIG_PROC_CHILDREN, hidepid) means /proc cannot be used.
 */
export async function paradisReadProcChildren(pid: number, readProc: ParadisProcReader, readDirectory: (path: string) => Promise<string[]> = path => fs.readdir(path)): Promise<number[]> {
	const tids = await readDirectory(`/proc/${pid}/task`);
	const childPids = new Set<number>();
	for (const children of await Promise.all(tids.map(tid => readProc(`/proc/${pid}/task/${tid}/children`)))) {
		for (const child of children.split(' ')) {
			if (child.length > 0) {
				childPids.add(Number(child));
			}
		}
	}
	return [...childPids].sort((a, b) => a - b);
}

/**
 * The root and its direct children from /proc. Undefined when /proc cannot answer: the caller falls
 * back to ps. Throws like `listProcesses` when the root is gone.
 */
async function paradisLinuxProcessWithChildren(rootPid: number, readProc: ParadisProcReader): Promise<ProcessItem | undefined> {
	let childPids: number[];
	try {
		childPids = await paradisReadProcChildren(rootPid, readProc);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (error as NodeJS.ErrnoException).path === `/proc/${rootPid}/task`) {
			throw new Error(`Root process ${rootPid} not found`);
		}
		return undefined;
	}
	const root = await paradisReadProcCommandLine(rootPid, readProc);
	if (root === undefined) {
		throw new Error(`Root process ${rootPid} not found`);
	}
	const children: ProcessItem[] = [];
	for (const pid of childPids) {
		const child = await paradisReadProcCommandLine(pid, readProc);
		// A child that exited between the two reads is not listed, as ps would not list it
		if (child !== undefined) {
			children.push({ name: child.command, cmd: child.command, pid, ppid: rootPid, load: 0, mem: 0 });
		}
	}
	return {
		name: root.command, cmd: root.command, pid: rootPid, ppid: root.ppid, load: 0, mem: 0,
		...(children.length > 0 ? { children } : {}),
	};
}
