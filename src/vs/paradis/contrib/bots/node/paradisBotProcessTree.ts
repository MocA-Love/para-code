/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話の子（`claude`・`codex app-server`）を止めるときに、プロセスグループだけでなく子孫も止める（#1298 のレビュー M3）。
// エージェントが起こしたコマンドが自分のプロセスグループを作ると（推測: codex はコマンドを新しいグループで起こす）、グループへの
// シグナルは届かず、子が終わると launchd・init の子になって身元の照合の外へ出る。子が生きている間に子孫を集めて起動時刻ごと
// 覚え、子が終わった後も、覚えた子孫のうち起動時刻が同じもの（使い回された PID ではないもの）へ送る。

import { execFileSync } from 'child_process';

/** `ps` の 1 行（PID・親の PID・起動時刻）。 */
export interface IParadisProcessRow {
	readonly pid: number;
	readonly ppid: number;
	readonly start: string;
}

/** `ps -A -o pid=,ppid=,lstart=` の出力を読む。 */
export function paradisParseProcessRows(output: string): IParadisProcessRow[] {
	const rows: IParadisProcessRow[] = [];
	for (const line of output.split('\n')) {
		const match = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<start>\S.*?)\s*$/.exec(line);
		if (match?.groups !== undefined) {
			rows.push({ pid: Number(match.groups.pid), ppid: Number(match.groups.ppid), start: match.groups.start });
		}
	}
	return rows;
}

/** `root` の子孫（root は含めない）。 */
export function paradisDescendantsOf(rows: readonly IParadisProcessRow[], root: number): IParadisProcessRow[] {
	const children = new Map<number, IParadisProcessRow[]>();
	for (const row of rows) {
		if (row.pid !== row.ppid) {
			const list = children.get(row.ppid) ?? [];
			list.push(row);
			children.set(row.ppid, list);
		}
	}
	const found: IParadisProcessRow[] = [];
	const seen = new Set<number>([root]);
	const queue = [root];
	while (queue.length > 0) {
		const pid = queue.shift()!;
		for (const child of children.get(pid) ?? []) {
			if (!seen.has(child.pid)) {
				seen.add(child.pid);
				found.push(child);
				queue.push(child.pid);
			}
		}
	}
	return found;
}

export interface IParadisProcessTreeKillerDeps {
	/** 今のプロセスの一覧（読めなければ空）。 */
	readonly list: () => readonly IParadisProcessRow[];
	readonly signal: (pid: number, signal: NodeJS.Signals) => void;
}

/**
 * 子のプロセスグループと子孫へシグナルを送る役。子が生きている間に見つけた子孫を起動時刻ごと覚え、子が終わった後の呼び出しでも、
 * 起動時刻が同じ（同じプロセスのままの）ものへ送る。
 */
export class ParadisProcessTreeKiller {

	private readonly known = new Map<number, Map<number, string>>();

	constructor(private readonly deps: IParadisProcessTreeKillerDeps) { }

	kill(root: number, signal: NodeJS.Signals): void {
		const rows = this.deps.list();
		const known = this.known.get(root) ?? new Map<number, string>();
		this.known.set(root, known);
		for (const row of paradisDescendantsOf(rows, root)) {
			known.set(row.pid, row.start);
		}
		const alive = new Map(rows.map(row => [row.pid, row.start]));
		this.send(-root, signal);
		for (const [pid, start] of known) {
			if (alive.get(pid) === start) {
				this.send(pid, signal);
			} else {
				known.delete(pid);
			}
		}
		if (known.size === 0 && !alive.has(root)) {
			this.known.delete(root);
		}
	}

	private send(pid: number, signal: NodeJS.Signals): void {
		try {
			this.deps.signal(pid, signal);
		} catch {
			// もう居ない
		}
	}
}

/** 実物のプロセスの一覧（`ps`。POSIX だけ）。 */
export function paradisListProcesses(): IParadisProcessRow[] {
	try {
		return paradisParseProcessRows(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }));
	} catch {
		return [];
	}
}
