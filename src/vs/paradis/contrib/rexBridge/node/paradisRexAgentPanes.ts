/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のペインで動く Claude Code・Codex・OpenCode・Antigravity CLI を、モバイルの会話（agent チャネル）の「仮のペイン」として
 * 載せる役。
 *
 * - 手前のプロセス（{@link paradisRexAgentOfProcess}）がエージェントになったペインに、ペイントークンと番号を振り、
 *   ウィンドウの代わりに {@link PARADIS_REX_AGENT_WINDOW_ID} の台帳として会話の写しへ同期する（host.syncPanes）。
 *   トークンはペイン（ブロック）が閉じるか Rex とのつながりが切れるまで同じ（エージェントを終えて起こし直しても同じ）。
 * - 会話は今のターミナルと同じ写しで追う。どの会話かの決め方はエージェントごとに違う:
 *   - Claude Code: `~/.claude/sessions/<pid>.json` の会話の id が読めればその id で決め打ちする（`/clear`・`/resume` で
 *     替わったら結び直す）。読めないときは作業フォルダから探す（host.cliStarted。今のターミナルの CLI の起動の入口）
 *   - Codex: 作業フォルダから探す。同じフォルダで Codex が 2 つ以上動いているときは決め打ちせず、「どの会話か分からない」にする
 *   - Antigravity CLI: hook が届かないので、agy の会話の一覧から、作業フォルダが同じで最近動いた会話を探す（1 つに決まるときだけ）
 *   - OpenCode: 会話はプラグイン（Para Code のターミナルから起こしたときだけ読み込まれる）からしか届かない。印と状態だけ出す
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
/** pid ごとのファイル・同じフォルダの Codex の数・agy の会話の一覧を見直す間隔。 */
const POLL_MS = 3_000;
/** 起動を見た時刻より、これだけ前に書かれた会話までを候補にする（起動から最初の書き込みまでの遅れ）。 */
const FRESHNESS_MS = 15_000;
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
	/** 結ばれている会話のエージェント。 */
	readonly agent?: string;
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
	/** ペインで CLI が動き始めた（Claude Code・Codex の会話の探索の入口）。 */
	cliStarted(token: string, agent: 'claude' | 'codex', mode: 'new' | 'resume' | 'attach', cwd: string, sessionId?: string): void;
	/** ペインの CLI が終わった。 */
	cliFinished(token: string): void;
	/** 会話の写しの様子（状態の点に使う）。 */
	chatState(token: string): IParadisRexAgentChatState | undefined;
	/** Rex のペインの外（Para Code のターミナル）で、そのフォルダで動いている Codex の数。 */
	codexPaneCountIn?(cwd: string): Promise<number>;
	/** 会話の探索をやめる（どの会話か決められないとき）。 */
	stopDiscovery?(token: string): void;
	/** 結んだ会話を外す（同じペインで別のエージェントを起こした）。 */
	forgetSession?(token: string): void;
	/** Antigravity CLI の会話を探して結ぶ（`minMtime` より後に動いた会話だけ。`stillCurrent` が false になったら結ばない）。 */
	reconcileAntigravity?(token: string, cwd: string, minMtime: number, stillCurrent: () => boolean): Promise<'bound' | 'ambiguous' | 'none'>;
	/** 今のターミナルのペインが同じ会話を後から結んだなら、Rex のペインから外す。外したら true。 */
	releaseIfTaken?(token: string): boolean;
	/** 試験用: Claude Code の pid ごとのファイルを読む（既定は `~/.claude/sessions/<pid>.json`）。 */
	readClaudePidFile?(pid: number): Promise<string | undefined>;
	/** 試験用: 時計。 */
	now?(): number;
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
	/** 手前に来たのを見た時刻（起動を見ていなければ、見つけた時刻）。 */
	seenAt: number;
	startedNow: boolean;
	claudeSessionId: string | undefined;
	claudeStatus: string | undefined;
	/** どの会話か決められない（同じフォルダに同じエージェントが 2 つ以上）。 */
	ambiguous: boolean;
	/** Codex の会話を探し始めた（あいまいでなくなったときに探し直すかの判定）。 */
	codexStarted: boolean;
	program: { readonly state?: ParadisRexPaneState; readonly waitKind?: ParadisRexPaneWaitKind } | undefined;
	pollTimer: ReturnType<typeof setTimeout> | undefined;
}

/** 会話を写せるエージェント（OpenCode はプラグインからしか届かない）。 */
function canChat(kind: ParadisRexAgentKind): boolean {
	return kind !== 'opencode';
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
		private readonly pollMs: number = POLL_MS,
	) { }

	private now(): number {
		return this.host.now?.() ?? Date.now();
	}

	/** agent チャネルの仮のペインの持ち主か（relay サービスが owner の確かめに使う）。 */
	ownsOwner(owner: { readonly windowId: number; readonly windowSession: string; readonly terminalId: number; readonly token: string }): boolean {
		if (this.disposed || owner.windowId !== PARADIS_REX_AGENT_WINDOW_ID || owner.windowSession !== this.windowSession) {
			return false;
		}
		const entry = this.byToken(owner.token);
		return entry !== undefined && entry.terminalId === owner.terminalId;
	}

	/** 操作の宛先のペイン（id と token の組で引く）。`program` は Rex の `program_status`（agy の発言の前の確かめに使う）。 */
	entryFor(terminalId: number, token: string): { readonly blockId: string; readonly kind: ParadisRexAgentKind | undefined; readonly windowSession: string; readonly program: IEntry['program'] } | undefined {
		const entry = this.byToken(token);
		return entry !== undefined && entry.terminalId === terminalId ? { blockId: entry.blockId, kind: entry.kind, windowSession: this.windowSession, program: entry.program } : undefined;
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
				const wasCodex = entry.kind === 'codex';
				const cwd = entry.cwd;
				entry.kind = undefined;
				entry.pid = undefined;
				entry.claudeStatus = undefined;
				entry.ambiguous = false;
				this.host.cliFinished(token);
				if (wasCodex && cwd !== undefined) {
					void this.recheckCodexIn(cwd);
				}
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
				cwd: undefined, seenAt: 0, startedNow: false, claudeSessionId: undefined, claudeStatus: undefined, ambiguous: false, codexStarted: false, program: undefined, pollTimer: undefined,
			};
			this.entries.set(blockId, entry);
		}
		if (entry.kind !== undefined) {
			// 別のエージェント・別のプロセスへ替わった。前のものは終わった
			this.stopPolling(entry);
			this.host.cliFinished(entry.token);
		}
		if (entry.lastKind !== undefined && (entry.lastKind !== kind || kind !== 'claude')) {
			// 前のエージェント（同じ種類でも別のプロセス）の会話を、新しいエージェントの会話として見せない。Claude Code は
			// 会話の id で決め打ちするので、同じ会話を開き直したときは結び直される
			this.host.forgetSession?.(entry.token);
		}
		entry.kind = kind;
		entry.lastKind = kind;
		entry.pid = process?.pid;
		entry.seenAt = this.now();
		entry.startedNow = startedNow;
		entry.claudeSessionId = undefined;
		entry.claudeStatus = undefined;
		entry.ambiguous = false;
		entry.codexStarted = false;
		if (cwd !== undefined) {
			entry.cwd = cwd;
		}
		if (created || cwd !== undefined) {
			this.sync();
		}
		if (entry.cwd !== undefined) {
			if (kind === 'claude') {
				// 起動を見たなら起動より新しい会話だけ、前から動いていたなら最近書かれた会話を探す（pid のファイルが読めたら決め打ちに替わる）
				this.host.cliStarted(entry.token, 'claude', startedNow ? 'new' : 'resume', entry.cwd);
			} else if (kind === 'codex') {
				// 同じフォルダの Codex を数えてから探す（2 つ以上なら探さない）
				const started = entry;
				const pid = entry.pid;
				const cwdNow = entry.cwd;
				void this.recheckCodexIn(cwdNow).then(() => {
					if (!this.disposed && this.entries.get(blockId) === started && started.kind === 'codex' && started.pid === pid && !started.ambiguous && !started.codexStarted) {
						this.host.cliStarted(started.token, 'codex', startedNow ? 'new' : 'resume', cwdNow);
						started.codexStarted = true;
					}
				});
			}
		}
		if (kind !== 'opencode') {
			this.schedulePoll(entry, 0);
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
			if (entry.kind === 'codex' && entry.cwd !== undefined) {
				void this.recheckCodexIn(entry.cwd);
			}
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
			const bound = chat?.bound === true;
			// 終わった後は、会話が見つかっていたときだけ（開いても何も無いペインに印を出さない）
			if (!running && !bound) {
				continue;
			}
			const state = paradisRexAgentState({
				running,
				...(entry.program !== undefined ? { program: entry.program } : {}),
				...(chat?.interaction !== undefined ? { interaction: chat.interaction } : {}),
				...(entry.claudeStatus !== undefined ? { claudeStatus: entry.claudeStatus } : {}),
				...(chat?.turnActive !== undefined ? { turnActive: chat.turnActive } : {}),
				bound,
			});
			const unavailable = !canChat(kind) ? 'unsupported' as const : entry.ambiguous && !bound ? 'ambiguous' as const : undefined;
			agents.set(entry.blockId, {
				kind,
				...(unavailable === undefined ? { chat: { id: entry.terminalId, token: entry.token } } : { unavailable }),
				...(running ? { running: true as const } : {}),
				...(state !== undefined ? { state: state.state } : {}),
				...(state?.waitKind !== undefined ? { waitKind: state.waitKind } : {}),
			});
		}
		return agents;
	}

	/** そのペインの今のエージェントの会話が結ばれているか（前のエージェントの会話は数えない）。 */
	private boundTo(entry: IEntry, kind: ParadisRexAgentKind | undefined): boolean {
		const chat = this.host.chatState(entry.token);
		return chat?.bound === true && (chat.agent === undefined || chat.agent === kind);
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

	/**
	 * そのフォルダの Codex の数を数え直す。2 つ以上なら、まだ会話に結ばれていない Rex のペインの探索をやめて「どの会話か
	 * 分からない」にする。1 つに戻ったら探し直す。
	 */
	private async recheckCodexIn(cwd: string): Promise<void> {
		const outside = await this.host.codexPaneCountIn?.(cwd).catch(() => 0) ?? 0;
		if (this.disposed) {
			return;
		}
		const rex = [...this.entries.values()].filter(entry => entry.kind === 'codex' && entry.cwd === cwd);
		const total = rex.length + outside;
		let changed = false;
		for (const entry of rex) {
			const ambiguous = total >= 2 && !this.boundTo(entry, 'codex');
			if (ambiguous && !entry.ambiguous) {
				entry.ambiguous = true;
				this.host.stopDiscovery?.(entry.token);
				changed = true;
			} else if (!ambiguous && entry.ambiguous) {
				entry.ambiguous = false;
				// 探し直す（まだ探し始めていなければ、起動を見たかどうかに合わせて探し始める）
				this.host.cliStarted(entry.token, 'codex', entry.codexStarted || !entry.startedNow ? 'resume' : 'new', cwd);
				entry.codexStarted = true;
				changed = true;
			}
		}
		if (changed) {
			this.onDidChange();
		}
	}

	private stopPolling(entry: IEntry): void {
		clearTimeout(entry.pollTimer);
		entry.pollTimer = undefined;
	}

	private schedulePoll(entry: IEntry, delayMs: number): void {
		this.stopPolling(entry);
		const kind = entry.kind;
		const pid = entry.pid;
		entry.pollTimer = setTimeout(async () => {
			entry.pollTimer = undefined;
			const current = () => !this.disposed && this.entries.get(entry.blockId) === entry && entry.kind === kind && entry.pid === pid;
			if (!current()) {
				return;
			}
			if (this.host.releaseIfTaken?.(entry.token) === true) {
				this.onDidChange();
			}
			if (kind === 'claude') {
				await this.pollClaude(entry, current);
			} else if (kind === 'codex' && entry.cwd !== undefined) {
				// Para Code のターミナルの Codex は出来事で知らせが来ないので、ときどき数え直す
				await this.recheckCodexIn(entry.cwd);
			} else if (kind === 'antigravity' && entry.cwd !== undefined) {
				await this.pollAntigravity(entry, current);
			}
			if (current()) {
				this.schedulePoll(entry, this.pollMs);
			}
		}, delayMs);
	}

	/** Claude Code の pid ごとのファイルを読み、会話の id と状態を追う。 */
	private async pollClaude(entry: IEntry, current: () => boolean): Promise<void> {
		const pid = entry.pid;
		if (pid === undefined) {
			return;
		}
		const text = await (this.host.readClaudePidFile ?? readClaudePidFile)(pid).catch(() => undefined);
		if (!current()) {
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
	}

	/**
	 * Antigravity CLI の会話を探す。起動を見たなら起動の少し前から、前から動いていたなら今の少し前から後に動いた会話だけを
	 * 候補にする（同じフォルダの古い会話は採らない）。結んだ後も見続け、agy の中で別の会話へ移ったら張り替える。
	 */
	private async pollAntigravity(entry: IEntry, current: () => boolean): Promise<void> {
		const reconcile = this.host.reconcileAntigravity;
		if (reconcile === undefined || entry.cwd === undefined) {
			return;
		}
		const since = entry.startedNow && !this.boundTo(entry, 'antigravity') ? entry.seenAt : this.now();
		const wasBound = this.boundTo(entry, 'antigravity');
		const outcome = await reconcile.call(this.host, entry.token, entry.cwd, since - FRESHNESS_MS, current).catch(() => 'none' as const);
		if (!current()) {
			return;
		}
		const ambiguous = outcome === 'ambiguous' && !this.boundTo(entry, 'antigravity');
		if (ambiguous !== entry.ambiguous || wasBound !== this.boundTo(entry, 'antigravity')) {
			entry.ambiguous = ambiguous;
			this.onDidChange();
		}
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
