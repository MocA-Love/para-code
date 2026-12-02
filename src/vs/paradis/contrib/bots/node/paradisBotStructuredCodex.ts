/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot の会話を構造化して受け取る Codex の 1 会話（Q693 の 5 本目。設計書 mock/bots/bot-structured-chat-design-2026-11-30.html の D3）。
// Bot ごとに専用の `codex app-server`（stdio の JSON-RPC）を起こし、許可・質問をサーバーからの要求で受けてカードにする。細かい所は
// Orca（stablyai/orca 97fbb71adfe の src/main/codex/structured/）に合わせた:
//
// - 子は自分のプロセスグループの頭として起こし、PID を身元の表に載せ、起動時刻を控え、子の `exit` を見たその場で身元を外す
//   （構造化した Claude と同じ。#1293 の条件 a・b）。止めるときはグループごと止める（#1295 の M1）
// - 要求は 5 種（コマンド・ファイルの変更・質問・MCP の道具の承認・権限の追加）。カードにするのはコマンド・ファイルの変更・
//   質問・MCP の道具の承認だけ。権限の追加は何も与えずに返し、MCP の入力フォーム・知らない要求は断る（勝手に許可しない）
// - 「この会話の間は許可」は `acceptForSession`（MCP の道具は `_meta.persist: 'session'`）。設定ファイルには書かない（D6）
// - 権限は Bot の設定（`bypass`・`full-auto`）を写すだけで、Para Code が許可を足さない

import { paradisDeletePtyDaemonEnv } from '../../ptyDaemon/common/paradisPtyEnvHygiene.js';
import { paradisIsSecretTerminalEnvKey } from '../../terminalPrivateFiles/common/paradisTerminalPrivateFiles.js';
import { paradisIsCodexAuthError } from '../../../node/paradisCodexAppServerRpc.js';
import { IParadisStructuredClaudeChild, IParadisStructuredClaudeDeps, IParadisStructuredClaudeHandlers, IParadisStructuredClaudeRequest, ParadisStructuredClaudeDecision } from './paradisBotStructuredClaude.js';
import { IParadisBotStructuredChild } from './paradisBotsService.js';

/** 子を起こす・止める・起動時刻を読む口（構造化した Claude と同じもの。SDK は使わない）。 */
export type IParadisStructuredCodexDeps = Pick<IParadisStructuredClaudeDeps, 'spawn' | 'readStartKey' | 'killGroup'>;

export interface IParadisStructuredCodexLaunch {
	/** 利用者の `codex` の絶対パス。 */
	readonly executable: string;
	readonly cwd: string;
	/** 子の環境（利用者のシェルの環境。CODEX_HOME もそのまま）。身元のトークンはこちらで足す。 */
	readonly env: NodeJS.ProcessEnv;
	/** 続ける会話（thread）の id。 */
	readonly resume?: string;
	/** `-c` で渡す設定（para-browser の登録と、Bot の道具の前もっての許可。ターミナルの経路と同じ値）。 */
	readonly configValues?: readonly string[];
	readonly model?: string;
	/** `model_reasoning_effort` の値。 */
	readonly effort?: string;
	/**
	 * Bot の権限の設定（Codex の雛形の id）。`bypass` は承認なし・サンドボックスなし（`--dangerously-bypass-approvals-and-sandbox`）、
	 * `full-auto` は `workspace-write`・`on-request`（PARADIS_CODEX_FULL_AUTO_FLAGS）。ほかは渡さず利用者の config.toml のまま。
	 */
	readonly permissionId?: string;
}

/** 起こしてから初期化が終わるまで待つ上限。 */
export const PARADIS_STRUCTURED_CODEX_START_TIMEOUT_MS = 30_000;
/** 初期化の後、すぐ終わった（ログインしていない・引数を受け付けない）かを見る時間。この間に終わったら起こせなかったとする。 */
export const PARADIS_STRUCTURED_CODEX_STARTUP_GRACE_MS = 1_500;
/** 止める（SIGTERM）から、終わらなければ SIGKILL を送るまで。 */
export const PARADIS_STRUCTURED_CODEX_KILL_GRACE_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const STDERR_TAIL_CHARS = 4_000;
/** 1 行の上限（壊れた・悪意のある出力でメモリを使い切らない）。 */
const MAX_LINE_CHARS = 16 * 1024 * 1024;

export const PARADIS_STRUCTURED_CODEX_COMMAND_APPROVAL = 'item/commandExecution/requestApproval';
export const PARADIS_STRUCTURED_CODEX_FILE_CHANGE_APPROVAL = 'item/fileChange/requestApproval';
export const PARADIS_STRUCTURED_CODEX_USER_INPUT = 'item/tool/requestUserInput';
export const PARADIS_STRUCTURED_CODEX_MCP_ELICITATION = 'mcpServer/elicitation/request';
export const PARADIS_STRUCTURED_CODEX_PERMISSIONS_APPROVAL = 'item/permissions/requestApproval';

/** 子へ渡さない環境変数（Para Code の中のペインの印を引き継がない）。 */
const DROPPED_ENV = ['CODEX_THREAD_ID', 'CODEX_CI'];

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function nonEmpty(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** 応えの thread の id と記録（rollout）の場所。版によって入れ子か平らかが違う（Orca の readCodexThreadId と同じ読み方）。 */
export function paradisCodexThreadOf(payload: unknown): { readonly id: string; readonly path: string | undefined } | undefined {
	const root = asRecord(payload);
	const thread = asRecord(root?.thread);
	const id = nonEmpty(thread?.id) ?? nonEmpty(root?.threadId);
	return id === undefined ? undefined : { id, path: nonEmpty(thread?.path) ?? nonEmpty(root?.path) };
}

/**
 * ターミナルの経路と同じ雛形の解決（`--model x`・`-m x`、`-c model_reasoning_effort=y`）から、thread の `model` と effort を
 * 取り出す。形の違うものは渡さない。
 */
export function paradisStructuredCodexModelOptions(flags: { readonly model: string; readonly effort: string } | undefined): Pick<IParadisStructuredCodexLaunch, 'model' | 'effort'> {
	const model = /^(?:--model|-m)[ =](?<value>[A-Za-z0-9._\[\]:/-]{1,100})$/.exec(flags?.model.trim() ?? '')?.groups?.value;
	const effort = /^-c model_reasoning_effort=(?<value>[a-z]{1,10})$/.exec(flags?.effort.trim() ?? '')?.groups?.value;
	return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
}

/**
 * Bot の権限の設定を thread の承認の方針へ写す（ターミナルの経路の雛形と同じ意味。Para Code が許可を足さない）。
 *
 * 承認の行き先（`approvalsReviewer`）は利用者（`user`）に固定する。codex の 0.175 の alpha（#65236）から、未設定だと条件を
 * 満たすセッションは自動の審査（`auto_review`）が既定になり、承認の要求が app-server へ来ずにカードが出なくなるため（0.173.0 の
 * スキーマでも thread/start・thread/resume の `approvalsReviewer` を受ける）。承認しない `bypass` では渡さない（Orca と同じ。
 * 管理された設定が審査役を求めるときに、明示した値が起動を断らせるため）。
 */
export function paradisStructuredCodexPolicy(permissionId: string | undefined): { readonly approvalPolicy?: string; readonly sandbox?: string; readonly approvalsReviewer?: string } {
	return permissionId === 'bypass' ? { approvalPolicy: 'never', sandbox: 'danger-full-access' }
		: permissionId === 'full-auto' ? { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' }
			: { approvalsReviewer: 'user' };
}

/** 答えの返し方（要求ごと）。 */
type CodexReply =
	| { readonly kind: 'decision' }
	| { readonly kind: 'mcp' }
	| { readonly kind: 'questions'; readonly ids: ReadonlyMap<string, string> };

interface IPending {
	readonly request: IParadisStructuredClaudeRequest;
	readonly rpcId: number | string;
	readonly reply: CodexReply;
}

/**
 * 構造化した Codex の 1 会話。構造化した Claude（{@link ParadisStructuredClaudeSession}）と同じ口（送る・答える・止める）を持つ。
 */
export class ParadisStructuredCodexSession {

	private readonly pending = new Map<string, IPending>();
	private sequence = 0;
	private child: IParadisStructuredClaudeChild | undefined;
	private closing = false;
	private exited = false;
	private readonly exitPromise: Promise<void>;
	private resolveExit!: () => void;
	private killTimer: ReturnType<typeof setTimeout> | undefined;
	private stderrTail = '';
	private buffer = '';
	private nextId = 1;
	private readonly calls = new Map<number, { readonly method: string; resolve(value: unknown): void; reject(error: Error): void }>();
	private threadId: string | undefined;
	private turnId: string | undefined;
	/** 送った文の回が終わっていない（turn/completed がまだ）。 */
	private working = false;
	/** 回の途中に送られた文（回が終わったら次の回で送る）。 */
	private readonly outbox: string[] = [];

	private constructor(
		private readonly identity: IParadisBotStructuredChild,
		private readonly deps: IParadisStructuredCodexDeps,
		private readonly handlers: IParadisStructuredClaudeHandlers,
	) {
		this.exitPromise = new Promise(resolve => { this.resolveExit = resolve; });
	}

	/**
	 * 会話を起こす（app-server を起こし、初期化し、thread を開くか続ける）。起こせなかったら投げる（身元は外してある。今の
	 * ターミナルの経路で起こし直すのは呼んだ側）。
	 */
	static async open(launch: IParadisStructuredCodexLaunch, identity: IParadisBotStructuredChild, deps: IParadisStructuredCodexDeps, handlers: IParadisStructuredClaudeHandlers = {}, startTimeoutMs = PARADIS_STRUCTURED_CODEX_START_TIMEOUT_MS, startupGraceMs = PARADIS_STRUCTURED_CODEX_STARTUP_GRACE_MS): Promise<ParadisStructuredCodexSession> {
		const session = new ParadisStructuredCodexSession(identity, deps, handlers);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			session.spawn(launch);
			await Promise.race([
				session.initialize(launch),
				session.exitPromise.then(() => { throw new Error(`codex app-server ended right after it started${session.stderrTail.trim() ? `: ${session.stderrTail.trim().slice(-300)}` : ''}`); }),
				new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('codex app-server did not start')), startTimeoutMs); }),
			]);
			// 初期化の直後に終わった（ログインしていない・CLI が古い）なら、起こせなかったとする（呼んだ側が今の経路で起こす）
			await Promise.race([session.exitPromise, new Promise(resolve => setTimeout(resolve, startupGraceMs))]);
			if (session.exited) {
				throw new Error(`codex app-server ended right after it started${session.stderrTail.trim() ? `: ${session.stderrTail.trim().slice(-300)}` : ''}`);
			}
		} catch (error) {
			session.kill('SIGKILL');
			identity.dispose();
			throw error;
		} finally {
			clearTimeout(timer);
		}
		return session;
	}

	private spawn(launch: IParadisStructuredCodexLaunch): void {
		const env: NodeJS.ProcessEnv = { ...launch.env };
		for (const key of Object.keys(env)) {
			// ペイン・音声のトークンと常駐の内部の値、shared process 自身の Electron・VS Code の値は渡さない
			if (DROPPED_ENV.includes(key) || paradisIsSecretTerminalEnvKey(key) || key.startsWith('ELECTRON_') || key.startsWith('VSCODE_')) {
				delete env[key];
			}
		}
		paradisDeletePtyDaemonEnv(env);
		Object.assign(env, this.identity.env());
		const args = [...(launch.configValues ?? []).flatMap(value => ['-c', value]), 'app-server'];
		const child = this.deps.spawn(launch.executable, args, { cwd: launch.cwd, env });
		this.child = child;
		// 終わりはその場で身元を外す（PID が使い回される前に。#1293 の条件 a）
		child.once('exit', (code, signal) => this.onChildExit(code, signal));
		child.once('error', () => this.onChildExit(child.exitCode, null));
		child.stderr?.on('data', (chunk: Buffer | string) => {
			this.stderrTail = (this.stderrTail + String(chunk)).slice(-STDERR_TAIL_CHARS);
		});
		child.stdout.on('data', (chunk: Buffer | string) => this.onStdout(String(chunk)));
		child.stdin.on('error', () => undefined);
		const pid = child.pid;
		if (pid === undefined || !this.identity.attach(pid)) {
			child.kill('SIGKILL');
			throw new Error('could not register the codex app-server process');
		}
		// 起動時刻を控える（照合で同じ PID のプロセスと比べる。#1293 の条件 b）
		void this.deps.readStartKey(pid).then(key => {
			if (key !== undefined && !this.exited) {
				this.identity.recordStart(key);
			}
		}, () => undefined);
	}

	private async initialize(launch: IParadisStructuredCodexLaunch): Promise<void> {
		await this.call('initialize', { clientInfo: { name: 'para-code', title: 'Para Code', version: '1.0.0' } });
		this.notify('initialized');
		// 権限は Bot の設定を写すだけ。何も選んでいなければ利用者の config.toml のまま（ターミナルの経路と同じ）
		const policy = paradisStructuredCodexPolicy(launch.permissionId);
		const config = launch.effort !== undefined ? { config: { model_reasoning_effort: launch.effort } } : {};
		let opened: unknown;
		if (launch.resume !== undefined) {
			try {
				// 続けるときはモデルを渡さない（その会話のモデルのまま。Orca と同じ）
				opened = await this.call('thread/resume', { threadId: launch.resume, cwd: launch.cwd, ...policy, ...config });
			} catch (error) {
				if (paradisIsCodexAuthError(error)) {
					throw error;
				}
				// 続けられない（記録が無い・壊れた）。新しい会話にする
				opened = undefined;
			}
		}
		opened ??= await this.call('thread/start', { cwd: launch.cwd, ...policy, ...config, ...(launch.model !== undefined ? { model: launch.model } : {}) });
		const thread = paradisCodexThreadOf(opened);
		if (thread === undefined) {
			throw new Error('codex app-server did not open a thread');
		}
		this.threadId = thread.id;
		this.handlers.onSessionId?.(thread.id, thread.path);
	}

	private onStdout(text: string): void {
		this.buffer += text;
		if (this.buffer.length > MAX_LINE_CHARS && this.buffer.indexOf('\n') < 0) {
			this.buffer = '';
			return;
		}
		let newline: number;
		while ((newline = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, newline).trim();
			this.buffer = this.buffer.slice(newline + 1);
			if (line.length === 0) {
				continue;
			}
			let message: JsonRecord | undefined;
			try {
				message = asRecord(JSON.parse(line));
			} catch {
				continue;
			}
			if (message !== undefined) {
				this.onRpc(message);
			}
		}
	}

	private onRpc(message: JsonRecord): void {
		const id = message.id;
		const method = nonEmpty(message.method);
		if ((typeof id === 'number' || typeof id === 'string') && method !== undefined) {
			this.onServerRequest(id, method, asRecord(message.params) ?? {});
			return;
		}
		if (typeof id === 'number' && method === undefined) {
			const call = this.calls.get(id);
			if (call === undefined) {
				return;
			}
			this.calls.delete(id);
			const error = asRecord(message.error);
			if (error !== undefined) {
				call.reject(new Error(nonEmpty(error.message) ?? `codex app-server ${call.method} failed`));
			} else {
				call.resolve(message.result);
			}
			return;
		}
		if (method !== undefined) {
			this.onNotification(method, asRecord(message.params) ?? {});
		}
	}

	private onNotification(method: string, params: JsonRecord): void {
		if (method === 'turn/started') {
			this.turnId = nonEmpty(asRecord(params.turn)?.id) ?? nonEmpty(params.turnId) ?? this.turnId;
			this.working = true;
		} else if (method === 'turn/completed') {
			this.turnId = undefined;
			this.working = false;
			const failure = nonEmpty(asRecord(asRecord(params.turn)?.error)?.message);
			this.handlers.onMessage?.({ type: 'result', ...(failure !== undefined ? { is_error: true, result: failure } : {}) });
			if (failure !== undefined && paradisIsCodexAuthError(failure)) {
				this.authFailed(failure);
				return;
			}
			this.flushOutbox();
			return;
		} else if (method === 'error') {
			const text = nonEmpty(asRecord(params.error)?.message) ?? nonEmpty(params.message);
			if (text !== undefined && paradisIsCodexAuthError(text)) {
				this.authFailed(text);
				return;
			}
		}
		this.handlers.onMessage?.({ type: method });
	}

	private authFailed(message: string): void {
		this.handlers.onAuthFailure?.(message);
		void this.close();
	}

	/** サーバーからの要求。カードにするものは帳簿へ、それ以外はその場で断る（勝手に許可しない）。 */
	private onServerRequest(rpcId: number | string, method: string, params: JsonRecord): void {
		if (this.closing || this.exited) {
			this.respondDeny(rpcId, method, params);
			return;
		}
		const toolUseId = nonEmpty(params.itemId) ?? nonEmpty(params.callId) ?? `${method}:${String(rpcId)}`;
		let request: IParadisStructuredClaudeRequest | undefined;
		let reply: CodexReply | undefined;
		const id = `structured:${++this.sequence}`;
		if (method === PARADIS_STRUCTURED_CODEX_COMMAND_APPROVAL) {
			const command = Array.isArray(params.command) ? params.command.map(String).join(' ') : nonEmpty(params.command) ?? '';
			request = { id, kind: 'approval', toolName: 'Bash', input: { command, ...(nonEmpty(params.cwd) ? { cwd: params.cwd } : {}), ...(nonEmpty(params.reason) ? { description: params.reason } : {}) }, toolUseId, canAllowForSession: true };
			reply = { kind: 'decision' };
		} else if (method === PARADIS_STRUCTURED_CODEX_FILE_CHANGE_APPROVAL) {
			// 書き込める根（`grantRoot`）を足す求めは、「この会話の間は許可」を出さない（その根への書き込みを会話の間ずっと許すため）
			const grantRoot = nonEmpty(params.grantRoot);
			request = { id, kind: 'approval', toolName: 'apply_patch', input: { ...(nonEmpty(params.reason) ? { description: params.reason } : {}), ...(grantRoot !== undefined ? { grantRoot } : {}) }, toolUseId, canAllowForSession: grantRoot === undefined };
			reply = { kind: 'decision' };
		} else if (method === PARADIS_STRUCTURED_CODEX_USER_INPUT) {
			const questions = Array.isArray(params.questions) ? params.questions.map(asRecord).filter((question): question is JsonRecord => question !== undefined) : [];
			// 伏せて答える質問（`isSecret`）はカードにしない（答えがカード・写し・モバイルに平文で残るため）。断る
			if (questions.some(question => question.isSecret === true)) {
				this.respondError(rpcId, 'Para Code cannot take a secret answer in the chat. Ask the user to answer in the terminal.');
				return;
			}
			const ids = new Map<string, string>();
			const cards = questions.flatMap(question => {
				const questionId = nonEmpty(question.id);
				const text = nonEmpty(question.question);
				if (questionId === undefined || text === undefined || ids.has(text)) {
					return [];
				}
				ids.set(text, questionId);
				const options = Array.isArray(question.options) ? question.options.map(asRecord).filter((option): option is JsonRecord => option !== undefined).map(option => ({ label: String(option.label ?? ''), description: String(option.description ?? '') })) : [];
				return [{ question: text, header: String(question.header ?? ''), options, multiSelect: false }];
			});
			if (cards.length === 0 || cards.length !== questions.length) {
				this.respondError(rpcId, 'Para Code could not show this question.');
				return;
			}
			request = { id, kind: 'question', toolName: 'AskUserQuestion', input: { questions: cards }, toolUseId, canAllowForSession: false };
			reply = { kind: 'questions', ids };
		} else if (method === PARADIS_STRUCTURED_CODEX_MCP_ELICITATION && nonEmpty(asRecord(params._meta)?.codex_approval_kind) === 'mcp_tool_call') {
			const meta = asRecord(params._meta) ?? {};
			const server = nonEmpty(params.serverName) ?? 'mcp';
			const tool = nonEmpty(meta.tool_name) ?? nonEmpty(asRecord(meta.tool_params)?.name) ?? 'tool';
			const persist = meta.persist;
			const canAllowForSession = persist === 'session' || (Array.isArray(persist) && persist.includes('session'));
			request = { id, kind: 'approval', toolName: `mcp__${server}__${tool}`, input: asRecord(meta.tool_params) ?? {}, toolUseId, canAllowForSession };
			reply = { kind: 'mcp' };
		}
		if (request === undefined || reply === undefined) {
			this.respondDeny(rpcId, method, params);
			return;
		}
		this.pending.set(id, { request, rpcId, reply });
		this.handlers.onRequest?.(request);
	}

	/** カードにしない要求・止めた後の要求へ、許可しない答えを返す。 */
	private respondDeny(rpcId: number | string, method: string, params: JsonRecord): void {
		if (method === PARADIS_STRUCTURED_CODEX_COMMAND_APPROVAL || method === PARADIS_STRUCTURED_CODEX_FILE_CHANGE_APPROVAL) {
			this.respond(rpcId, { decision: 'decline' });
		} else if (method === PARADIS_STRUCTURED_CODEX_MCP_ELICITATION) {
			// 入力フォームは今は受けない（MCP の道具の承認以外）。断る
			this.respond(rpcId, nonEmpty(asRecord(params._meta)?.codex_approval_kind) === 'mcp_tool_call' ? { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'user' } } : { action: 'decline', content: null, _meta: null });
		} else if (method === PARADIS_STRUCTURED_CODEX_PERMISSIONS_APPROVAL) {
			// 権限を足す求めには何も与えない（Orca と同じ返し方）
			this.respond(rpcId, { permissions: {}, scope: 'turn', strictAutoReview: true });
		} else if (method === 'item/tool/call') {
			this.respond(rpcId, { contentItems: [], success: false });
		} else if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
			this.respond(rpcId, { decision: 'abort' });
		} else {
			this.respondError(rpcId, `Para Code does not handle ${method}.`);
		}
	}

	/** 待っている要求（古い順）。 */
	requests(): IParadisStructuredClaudeRequest[] {
		return [...this.pending.values()].map(entry => entry.request);
	}

	/** 許可に答える。待っていない id・質問には false。 */
	answer(id: string, decision: ParadisStructuredClaudeDecision): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined || entry.reply.kind === 'questions') {
			return false;
		}
		const forSession = decision === 'allowForSession' && entry.request.canAllowForSession;
		if (entry.reply.kind === 'mcp') {
			return this.settle(id, decision === 'deny'
				? { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'user' } }
				: { action: 'accept', content: null, _meta: forSession ? { persist: 'session' } : null });
		}
		return this.settle(id, { decision: decision === 'deny' ? 'decline' : forSession ? 'acceptForSession' : 'accept' });
	}

	/** 質問に答える（質問の文 → 答え）。全部の質問に答えがあるときだけ返す。待っていない id・許可には false。 */
	answerQuestion(id: string, answers: Readonly<Record<string, string>>): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined || entry.reply.kind !== 'questions') {
			return false;
		}
		const result: Record<string, { answers: string[] }> = {};
		for (const [question, questionId] of entry.reply.ids) {
			const answer = Object.prototype.hasOwnProperty.call(answers, question) ? answers[question] : undefined;
			if (typeof answer !== 'string') {
				return false;
			}
			result[questionId] = { answers: [answer] };
		}
		return this.settle(id, { answers: result });
	}

	private settle(id: string, result: unknown): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined) {
			return false;
		}
		this.pending.delete(id);
		this.respond(entry.rpcId, result);
		this.handlers.onRequestSettled?.(id);
		return true;
	}

	/** 待っている要求を全部断る（止めた・会話が終わった）。許可は拒否、質問は答えずに返す。 */
	private settleAll(): void {
		for (const [id, entry] of [...this.pending]) {
			this.pending.delete(id);
			if (entry.reply.kind === 'questions') {
				this.respondError(entry.rpcId, 'The conversation was closed before the user answered.');
			} else if (entry.reply.kind === 'mcp') {
				this.respond(entry.rpcId, { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'user' } });
			} else {
				this.respond(entry.rpcId, { decision: 'decline' });
			}
			this.handlers.onRequestSettled?.(id);
		}
	}

	/** 話しかける。回の途中なら回が終わってから送る。止めた・終わった会話には false。 */
	send(text: string): boolean {
		if (this.closing || this.exited || text.trim().length === 0 || this.threadId === undefined) {
			return false;
		}
		this.working = true;
		if (this.turnId !== undefined || this.outbox.length > 0) {
			this.outbox.push(text);
			return true;
		}
		this.startTurn(text);
		return true;
	}

	private flushOutbox(): void {
		const next = this.outbox.shift();
		if (next !== undefined) {
			this.working = true;
			this.startTurn(next);
		}
	}

	private startTurn(text: string): void {
		const threadId = this.threadId;
		if (threadId === undefined) {
			return;
		}
		// 応えを待つ間も回の印は立てておく（turn/started が先に来ることも、後に来ることもある）
		this.turnId ??= 'pending';
		this.call('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }).then(result => {
			const turnId = nonEmpty(asRecord(asRecord(result)?.turn)?.id) ?? nonEmpty(asRecord(result)?.turnId);
			if (turnId !== undefined && this.turnId === 'pending') {
				this.turnId = turnId;
			}
		}, error => {
			this.turnId = undefined;
			this.working = this.outbox.length > 0;
			const message = error instanceof Error ? error.message : String(error);
			if (paradisIsCodexAuthError(message)) {
				this.authFailed(message);
				return;
			}
			this.handlers.onMessage?.({ type: 'result', is_error: true, result: message });
			this.flushOutbox();
		});
	}

	/** 送った文の回が終わっていない。 */
	get isWorking(): boolean {
		return this.working && !this.closing && !this.exited;
	}

	/** 今の回を止める（会話は続く）。 */
	async interrupt(): Promise<void> {
		const threadId = this.threadId;
		const turnId = this.turnId;
		this.outbox.length = 0;
		if (!this.closing && !this.exited && threadId !== undefined && turnId !== undefined && turnId !== 'pending') {
			await this.call('turn/interrupt', { threadId, turnId }).catch(() => undefined);
		}
	}

	/** 子の PID（照合の根）。 */
	get pid(): number | undefined {
		return this.exited ? undefined : this.child?.pid;
	}

	get isClosed(): boolean {
		return this.closing || this.exited;
	}

	/**
	 * 止める。待っている要求は許可せずに返し、回が動いていれば止める依頼を出してから、子のグループへ SIGTERM、終わらなければ
	 * {@link PARADIS_STRUCTURED_CODEX_KILL_GRACE_MS} 後に SIGKILL を送る。子が終わったら解ける（身元は子の exit で外れる）。
	 */
	close(_denyMessage?: string): Promise<void> {
		if (!this.closing && !this.exited) {
			this.settleAll();
			const threadId = this.threadId;
			const turnId = this.turnId;
			if (threadId !== undefined && turnId !== undefined && turnId !== 'pending') {
				this.notifyRequest('turn/interrupt', { threadId, turnId });
			}
			this.closing = true;
			this.outbox.length = 0;
			try {
				this.child?.stdin.end();
			} catch {
				// もう閉じている
			}
			this.kill('SIGTERM');
			this.killTimer = setTimeout(() => this.kill('SIGKILL'), PARADIS_STRUCTURED_CODEX_KILL_GRACE_MS);
		}
		return this.child === undefined ? Promise.resolve() : this.exitPromise;
	}

	/** shared process が終わる（待てない）。子のグループへ SIGTERM を送る。 */
	killNow(): void {
		this.kill('SIGTERM');
	}

	private onChildExit(code: number | null, signal: NodeJS.Signals | null): void {
		if (this.exited) {
			return;
		}
		this.exited = true;
		clearTimeout(this.killTimer);
		// app-server が終わっても、起こしたコマンド・MCP サーバーが同じグループに残りうる。止めて、残れば SIGKILL
		const pid = this.child?.pid;
		if (pid !== undefined && this.deps.killGroup !== undefined) {
			this.signalGroup(pid, 'SIGTERM');
			setTimeout(() => this.signalGroup(pid, 'SIGKILL'), PARADIS_STRUCTURED_CODEX_KILL_GRACE_MS);
		}
		this.identity.dispose();
		for (const call of this.calls.values()) {
			call.reject(new Error('codex app-server exited'));
		}
		this.calls.clear();
		for (const id of [...this.pending.keys()]) {
			this.pending.delete(id);
			this.handlers.onRequestSettled?.(id);
		}
		this.resolveExit();
		this.handlers.onExit?.({ code, signal, expected: this.closing, stderrTail: this.stderrTail });
	}

	private call(method: string, params: unknown): Promise<unknown> {
		if (this.exited || this.child === undefined) {
			return Promise.reject(new Error('codex app-server is not running'));
		}
		const id = this.nextId++;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (this.calls.delete(id)) {
					reject(new Error(`codex app-server request '${method}' timed out`));
				}
			}, REQUEST_TIMEOUT_MS);
			this.calls.set(id, {
				method,
				resolve: value => { clearTimeout(timer); resolve(value); },
				reject: error => { clearTimeout(timer); reject(error); },
			});
			this.write({ jsonrpc: '2.0', id, method, params });
		});
	}

	/** 応えを待たない要求（止める直前の turn/interrupt）。 */
	private notifyRequest(method: string, params: unknown): void {
		this.write({ jsonrpc: '2.0', id: this.nextId++, method, params });
	}

	private notify(method: string): void {
		this.write({ jsonrpc: '2.0', method });
	}

	private respond(id: number | string, result: unknown): void {
		this.write({ jsonrpc: '2.0', id, result });
	}

	private respondError(id: number | string, message: string): void {
		this.write({ jsonrpc: '2.0', id, error: { code: -32001, message } });
	}

	private write(message: unknown): void {
		if (this.exited || this.child === undefined) {
			return;
		}
		try {
			this.child.stdin.write(JSON.stringify(message) + '\n');
		} catch {
			// 子の stdin が閉じている（終わりは exit で受ける）
		}
	}

	private kill(signal: NodeJS.Signals): void {
		const child = this.child;
		if (child !== undefined && !this.exited && child.exitCode === null) {
			if (child.pid !== undefined && this.deps.killGroup !== undefined) {
				this.signalGroup(child.pid, signal);
				return;
			}
			try {
				child.kill(signal);
			} catch {
				// 既に終わっている
			}
		}
	}

	private signalGroup(pid: number, signal: NodeJS.Signals): void {
		try {
			this.deps.killGroup?.(pid, signal);
		} catch {
			// グループにもう誰もいない
		}
	}
}
