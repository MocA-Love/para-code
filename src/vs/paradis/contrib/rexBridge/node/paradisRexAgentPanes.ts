/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のペインで動く Claude Code・Codex を、モバイルの会話（agent チャネル）の「仮のペイン」として載せる役。
 *
 * - 手前のプロセス（{@link paradisRexAgentOfProcess}）がエージェントになったペインに、ペイントークンと番号を振り、
 *   ウィンドウの代わりに {@link PARADIS_REX_AGENT_WINDOW_ID} の台帳として会話の写しへ同期する（host.syncPanes）。
 *   トークンはペイン（ブロック）が閉じるか Rex とのつながりが切れるまで同じ（エージェントを終えて起こし直しても同じ）。
 * - 会話は今のターミナルと同じ入口（CLI の起動を見た: host.cliStarted）で探す。Claude Code は
 *   `~/.claude/sessions/<pid>.json` の会話の id が読めれば、その id で決め打ちする（同じフォルダの別の会話を掴まない。
 *   `/clear`・`/resume` で id が変わったら結び直す）。読めないとき・Codex は作業フォルダから探す。
 * - 手前がエージェントでなくなったら host.cliFinished。
 * - ここは Rex につながっている間だけ動く（つながりが切れたら全部外す）。トークン・会話の id はログに出さない。
 */

import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { join } from '../../../../base/common/path.js';
import { paradisClaudeConfigDir } from '../../agentBrowser/node/paradisAgentHome.js';
import { type IParadisRexProcessInfo, paradisRexAgentOfProcess, paradisRexAgentState, paradisRexReadClaudePidSession } from '../common/paradisRexAgent.js';
import { type IParadisRexPaneAgent, type ParadisRexAgentKind, type ParadisRexPaneState, type ParadisRexPaneWaitKind, PARADIS_REX_AGENT_WINDOW_ID } from '../common/paradisRexProtocol.js';

/** Rex のペインの番号の始まり（本物のターミナルの番号と見分けやすくするだけ。agent チャネルは token と組で見る）。 */
const TERMINAL_ID_BASE = 1_000_000_000;
/** Claude Code の `~/.claude/sessions/<pid>.json` を読み直す間隔。 */
const CLAUDE_POLL_MS = 3_000;
/** 覚えておく閉じたブロックの数。 */
const CLOSED_BLOCKS_MAX = 1_000;
/** Rex のペインのトークンの頭（ログ・テストで見分けるため。残りは乱数）。 */
const REX_TOKEN_PREFIX = 'rex-agent-';

/** Rex のペインのトークンの形か。 */
export function paradisIsRexAgentToken(token: string): boolean {
	return token.startsWith(REX_TOKEN_PREFIX);
}

/** 会話の写しから見た、そのペインの会話の様子。 */
export interface IParadisRexAgentChatState {
	readonly bound: boolean;
	readonly interaction?: 'approval' | 'question';
	readonly turnActive?: boolean;
}

export interface IParadisRexAgentPaneEntry {
	readonly terminalId: number;
	readonly token: string;
	readonly cwd?: string;
}

/** 会話の写し（ParadisMobileAgentChat）へつなぐ口。relay サービスが渡す。 */
export interface IParadisRexAgentHost {
	/** 仮のウィンドウの台帳を同期する（`windowSession` と増え続ける `revision` で古い同期を捨てる）。 */
	syncPanes(windowSession: string, revision: number, entries: readonly IParadisRexAgentPaneEntry[]): void;
	/** 仮のウィンドウを外す。 */
	removePanes(windowSession: string, revision: number): void;
	/** ペインで CLI が動き始めた（会話の探索の入口）。 */
	cliStarted(token: string, agent: ParadisRexAgentKind, mode: 'new' | 'resume' | 'attach', cwd: string, sessionId?: string): void;
	/** ペインの CLI が終わった。 */
	cliFinished(token: string): void;
	/** 会話の写しの様子（状態の点に使う）。 */
	chatState(token: string): IParadisRexAgentChatState | undefined;
	/** 試験用: Claude Code の pid ごとのファイルを読む（既定は `~/.claude/sessions/<pid>.json`）。 */
	readClaudePidFile?(pid: number): Promise<string | undefined>;
}

interface IEntry {
	readonly blockId: string;
	readonly terminalId: number;
	readonly token: string;
	kind: ParadisRexAgentKind | undefined;
	/** 最後にエージェントだった種類（終わった後も会話を開けるように残す）。 */
	lastKind: ParadisRexAgentKind | undefined;
	pid: number | undefined;
	cwd: string | undefined;
	claudeSessionId: string | undefined;
	claudeStatus: string | undefined;
	program: { readonly state?: ParadisRexPaneState; readonly waitKind?: ParadisRexPaneWaitKind } | undefined;
	pollTimer: ReturnType<typeof setTimeout> | undefined;
}

export class ParadisRexAgentPanes {

	private readonly entries = new Map<string, IEntry>();
	/** 閉じたブロック（Rex のブロックの ID は使い回されない）。閉じた後に届いた読み直しで台帳を作り直さない。 */
	private readonly closedBlocks = new Set<string>();
	private readonly windowSession = `rex-${randomBytes(9).toString('base64url')}`;
	private revision = 0;
	private nextTerminalId = TERMINAL_ID_BASE;
	private disposed = false;

	constructor(
		private readonly host: IParadisRexAgentHost,
		/** 一覧の様子（エージェントの印・状態の点）が変わった。 */
		private readonly onDidChange: () => void,
		private readonly createToken: () => string = () => `${REX_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`,
		private readonly pollMs: number = CLAUDE_POLL_MS,
	) { }

	/** agent チャネルの仮のペインの持ち主か（relay サービスが owner の確かめに使う）。 */
	ownsOwner(owner: { readonly windowId: number; readonly windowSession: string; readonly terminalId: number; readonly token: string }): boolean {
		if (this.disposed || owner.windowId !== PARADIS_REX_AGENT_WINDOW_ID || owner.windowSession !== this.windowSession) {
			return false;
		}
		const entry = this.byToken(owner.token);
		return entry !== undefined && entry.terminalId === owner.terminalId;
	}

	/** 操作の宛先のペイン（id と token の組で引く）。 */
	entryFor(terminalId: number, token: string): { readonly blockId: string; readonly kind: ParadisRexAgentKind | undefined; readonly windowSession: string } | undefined {
		const entry = this.byToken(token);
		return entry !== undefined && entry.terminalId === terminalId ? { blockId: entry.blockId, kind: entry.kind, windowSession: this.windowSession } : undefined;
	}

	/** そのブロックの手前のプロセス（読み直した・`process_changed`）。`startedNow` は起動を今見た（起動の前の状態を知っている）。 */
	observe(blockId: string, process: IParadisRexProcessInfo | undefined, startedNow: boolean): void {
		if (this.disposed || this.closedBlocks.has(blockId)) {
			return;
		}
		const kind = paradisRexAgentOfProcess(process);
		let entry = this.entries.get(blockId);
		if (kind === undefined) {
			if (entry?.kind !== undefined) {
				this.stopPolling(entry);
				const token = entry.token;
				entry.kind = undefined;
				entry.pid = undefined;
				entry.claudeStatus = undefined;
				this.host.cliFinished(token);
				this.onDidChange();
			}
			return;
		}
		const cwd = process?.cwd;
		if (entry !== undefined && entry.kind === kind && entry.pid === process?.pid) {
			// 同じプロセスの作業フォルダの変化などは探し直さない
			return;
		}
		const created = entry === undefined;
		if (entry === undefined) {
			entry = {
				blockId, terminalId: this.nextTerminalId++, token: this.uniqueToken(), kind: undefined, lastKind: undefined, pid: undefined,
				cwd: undefined, claudeSessionId: undefined, claudeStatus: undefined, program: undefined, pollTimer: undefined,
			};
			this.entries.set(blockId, entry);
		}
		if (entry.kind !== undefined) {
			// 別のエージェント・別のプロセスへ替わった。前のものは終わった
			this.stopPolling(entry);
			this.host.cliFinished(entry.token);
		}
		entry.kind = kind;
		entry.lastKind = kind;
		entry.pid = process?.pid;
		entry.claudeSessionId = undefined;
		entry.claudeStatus = undefined;
		if (cwd !== undefined) {
			entry.cwd = cwd;
		}
		if (created || cwd !== undefined) {
			this.sync();
		}
		if (entry.cwd !== undefined) {
			// 起動を見たなら起動より新しい会話だけ、前から動いていたなら最近書かれた会話を探す
			this.host.cliStarted(entry.token, kind, startedNow ? 'new' : 'resume', entry.cwd);
		}
		if (kind === 'claude' && entry.pid !== undefined) {
			this.pollClaude(entry);
		}
		this.onDidChange();
	}

	/** Rex の `program_status`（ペインの根の記録）。 */
	noteProgramStatus(blockId: string, program: { readonly state?: ParadisRexPaneState; readonly waitKind?: ParadisRexPaneWaitKind } | undefined): void {
		const entry = this.entries.get(blockId);
		if (entry !== undefined) {
			entry.program = program;
		}
	}

	/** ブロックが閉じた。 */
	forget(blockId: string): void {
		this.closedBlocks.add(blockId);
		if (this.closedBlocks.size > CLOSED_BLOCKS_MAX) {
			this.closedBlocks.delete(this.closedBlocks.values().next().value!);
		}
		const entry = this.entries.get(blockId);
		if (entry === undefined) {
			return;
		}
		this.stopPolling(entry);
		this.entries.delete(blockId);
		if (entry.kind !== undefined) {
			this.host.cliFinished(entry.token);
		}
		this.sync();
		this.onDidChange();
	}

	/** Rex とのつながりが切れた。全部外す。 */
	clear(): void {
		if (this.entries.size === 0) {
			return;
		}
		for (const entry of this.entries.values()) {
			this.stopPolling(entry);
			if (entry.kind !== undefined) {
				this.host.cliFinished(entry.token);
			}
		}
		this.entries.clear();
		this.sync();
		this.onDidChange();
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		for (const entry of this.entries.values()) {
			this.stopPolling(entry);
		}
		this.entries.clear();
		this.disposed = true;
		this.host.removePanes(this.windowSession, ++this.revision);
	}

	/** 一覧に載せるエージェント（ブロック → 印）。 */
	agents(): Map<string, IParadisRexPaneAgent> {
		const agents = new Map<string, IParadisRexPaneAgent>();
		for (const entry of this.entries.values()) {
			const kind = entry.kind ?? entry.lastKind;
			if (kind === undefined) {
				continue;
			}
			const chat = this.host.chatState(entry.token);
			const running = entry.kind !== undefined;
			const state = paradisRexAgentState({
				running,
				...(entry.program !== undefined ? { program: entry.program } : {}),
				...(chat?.interaction !== undefined ? { interaction: chat.interaction } : {}),
				...(entry.claudeStatus !== undefined ? { claudeStatus: entry.claudeStatus } : {}),
				...(chat?.turnActive !== undefined ? { turnActive: chat.turnActive } : {}),
				bound: chat?.bound === true,
			});
			// 終わった後は、会話が見つかっていたときだけ（開いても何も無いペインに印を出さない）
			if (!running && chat?.bound !== true) {
				continue;
			}
			agents.set(entry.blockId, {
				kind,
				chat: { id: entry.terminalId, token: entry.token },
				...(running ? { running: true as const } : {}),
				...(state !== undefined ? { state: state.state } : {}),
				...(state?.waitKind !== undefined ? { waitKind: state.waitKind } : {}),
			});
		}
		return agents;
	}

	private byToken(token: string): IEntry | undefined {
		for (const entry of this.entries.values()) {
			if (entry.token === token) {
				return entry;
			}
		}
		return undefined;
	}

	private uniqueToken(): string {
		let token = this.createToken();
		while (this.byToken(token) !== undefined) {
			token = this.createToken();
		}
		return token;
	}

	private sync(): void {
		if (this.disposed) {
			return;
		}
		const entries: IParadisRexAgentPaneEntry[] = [...this.entries.values()].map(entry => ({ terminalId: entry.terminalId, token: entry.token, ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}) }));
		this.host.syncPanes(this.windowSession, ++this.revision, entries);
	}

	private stopPolling(entry: IEntry): void {
		clearTimeout(entry.pollTimer);
		entry.pollTimer = undefined;
	}

	/** Claude Code の pid ごとのファイルを読み、会話の id と状態を追う（手前で動いている間だけ）。 */
	private pollClaude(entry: IEntry): void {
		this.stopPolling(entry);
		const pid = entry.pid;
		if (pid === undefined) {
			return;
		}
		const tick = async () => {
			entry.pollTimer = undefined;
			if (this.disposed || this.entries.get(entry.blockId) !== entry || entry.kind !== 'claude' || entry.pid !== pid) {
				return;
			}
			const text = await (this.host.readClaudePidFile ?? readClaudePidFile)(pid).catch(() => undefined);
			if (this.disposed || this.entries.get(entry.blockId) !== entry || entry.kind !== 'claude' || entry.pid !== pid) {
				return;
			}
			const session = text !== undefined ? paradisRexReadClaudePidSession(text, pid) : undefined;
			let changed = false;
			if (session !== undefined && session.sessionId !== entry.claudeSessionId) {
				entry.claudeSessionId = session.sessionId;
				const cwd = session.cwd ?? entry.cwd;
				if (cwd !== undefined) {
					// id で決め打ちする（同じフォルダの別の会話を掴まない。`/clear`・`/resume` で替わったら結び直す）
					this.host.cliStarted(entry.token, 'claude', 'attach', cwd, session.sessionId);
				}
				changed = true;
			}
			if (session?.status !== entry.claudeStatus) {
				entry.claudeStatus = session?.status;
				changed = true;
			}
			if (changed) {
				this.onDidChange();
			}
			entry.pollTimer = setTimeout(() => void tick(), this.pollMs);
		};
		entry.pollTimer = setTimeout(() => void tick(), 0);
	}
}

async function readClaudePidFile(pid: number): Promise<string | undefined> {
	const path = join(paradisClaudeConfigDir(), 'sessions', `${pid}.json`);
	const stat = await fs.stat(path);
	if (!stat.isFile() || stat.size > 64 * 1024) {
		return undefined;
	}
	return await fs.readFile(path, 'utf8');
}
