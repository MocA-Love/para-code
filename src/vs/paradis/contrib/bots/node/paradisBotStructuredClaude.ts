/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot の会話を構造化して受け取る Claude Code の 1 会話（Q693 の 2 本目。設計書 mock/bots/bot-structured-chat-design-2026-11-30.html）。
// 利用者が入れた `claude` を Agent SDK（@anthropic-ai/claude-agent-sdk の query()）で起こし、許可・質問・計画の確認を
// `canUseTool` で受ける（D1・D2）。細かい所は Orca（stablyai/orca 97fbb71adfe の src/main/claude/）に合わせた:
//
// - 子プロセスは SDK に起こさせず `spawnClaudeCodeProcess` で自分が持つ。PID を身元の表（paradisStructuredAgentPanes.ts）に
//   載せ、起動時刻を控え、子の `exit`・`error` を見たその場で身元を外す（SDK の終わりの知らせには頼らない。#1293 の条件 a・b）
// - 「この会話の間は許可」は、Claude が出した保存先（localSettings など）を `session` に書き換えて返す（D6。Orca の
//   sessionScopedPermission と同じ）。計画の確認（ExitPlanMode）には規則を足さない
// - 計画の確認を断ったら「計画を練り直して」の文を返す（Orca と同じ）
// - 質問（AskUserQuestion）は、答えを `updatedInput.answers` にだけ入れて返す。質問の答えで許可の決めを返す経路は作らない
// - 利用者の設定（`user`）だけを読む。Bot の専用フォルダは Bot が書けるので、そこの `.claude/settings*.json` の hook・許可を
//   読ませない（設計書 5 節）。Claude Mod は読ませない（CLAUDE_CODE_PLUGIN_DIRS を渡さない）

import { paradisDeletePtyDaemonEnv } from '../../ptyDaemon/common/paradisPtyEnvHygiene.js';
import { paradisIsSecretTerminalEnvKey } from '../../terminalPrivateFiles/common/paradisTerminalPrivateFiles.js';
import { IParadisBotStructuredChild } from './paradisBotsService.js';

// SDK の型は import しない（このレイヤーの import の決まりの外にあるため）。使う所だけを同じ形で書く（@anthropic-ai/claude-agent-sdk
// 0.3.304 の sdk.d.ts の CanUseTool・PermissionResult・PermissionUpdate・SDKUserMessage・SpawnOptions・SpawnedProcess・Query）。

/** Claude Code の権限のモード。 */
export type ParadisClaudePermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto';

/** Claude が出す「以後確認しない」の規則（`destination` が保存先）。 */
export interface IParadisClaudePermissionUpdate {
	readonly type: string;
	readonly destination: string;
	readonly [key: string]: unknown;
}

/** canUseTool の答え。 */
export type ParadisClaudePermissionResult =
	| { readonly behavior: 'allow'; readonly updatedInput?: Record<string, unknown>; readonly updatedPermissions?: IParadisClaudePermissionUpdate[]; readonly toolUseID?: string }
	| { readonly behavior: 'deny'; readonly message: string; readonly interrupt?: boolean; readonly toolUseID?: string };

/** canUseTool の 3 つ目の引数のうち使う所。 */
export interface IParadisClaudeCanUseToolOptions {
	readonly signal: AbortSignal;
	readonly suggestions?: IParadisClaudePermissionUpdate[];
	readonly toolUseID: string;
	readonly title?: string;
}

/** 送る文（SDKUserMessage の文だけの形）。 */
export interface IParadisClaudeUserMessage {
	readonly type: 'user';
	readonly message: { readonly role: 'user'; readonly content: string };
	readonly parent_tool_use_id: null;
}

/** SDK が子を起こしたいときに渡すもの（SpawnOptions）。 */
export interface IParadisClaudeSpawnOptions {
	readonly command: string;
	readonly args: string[];
	readonly cwd?: string;
	readonly env: { [envVar: string]: string | undefined };
}

/** SDK のうち使う所（テストで偽物に替える）。 */
export interface IParadisStructuredClaudeSdk {
	query(params: { readonly prompt: AsyncIterable<IParadisClaudeUserMessage>; readonly options: Record<string, unknown> }): { interrupt(): Promise<unknown> } & AsyncIterable<Record<string, unknown>>;
}

/** 自分が起こす子プロセス（node の ChildProcess と同じ形。SDK の SpawnedProcess を満たす）。 */
export interface IParadisStructuredClaudeChild {
	readonly pid: number | undefined;
	readonly stdin: NodeJS.WritableStream;
	readonly stdout: NodeJS.ReadableStream;
	/** 読まないと詰まるので、こちらで読み捨てる（終わりの理由に最後の部分だけ残す）。 */
	readonly stderr?: NodeJS.ReadableStream | null;
	readonly killed: boolean;
	readonly exitCode: number | null;
	kill(signal: NodeJS.Signals): boolean;
	once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
	once(event: 'error', listener: (error: Error) => void): unknown;
}

export interface IParadisStructuredClaudeDeps {
	/** SDK を読む（shared process から動的 import。読めなければ投げる）。 */
	loadSdk(): Promise<IParadisStructuredClaudeSdk>;
	/** 子プロセスを起こす。 */
	spawn(command: string, args: readonly string[], options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv }): IParadisStructuredClaudeChild;
	/** プロセスの起動時刻（paradisReadProcessStartKey）。 */
	readStartKey(pid: number): Promise<string | undefined>;
	/**
	 * 子を自分のプロセスグループの頭として起こした（`detached`）とき、そのグループごとに送る（`process.kill(-pid)`）。Bash の道具で
	 * 動かしているコマンドや MCP サーバーも一緒に止めるため。渡さなければ子だけに送る（Windows）。
	 */
	killGroup?(pid: number, signal: NodeJS.Signals): void;
}

export interface IParadisStructuredClaudeLaunch {
	/** 利用者の `claude` の絶対パス（SDK に同梱の claude は使わない）。 */
	readonly executable: string;
	readonly cwd: string;
	/** 子の環境（利用者のシェルの環境）。身元のトークンはこちらで足す。 */
	readonly env: NodeJS.ProcessEnv;
	/** 続ける会話の id（眠った会話・作業の途中の会話）。 */
	readonly resume?: string;
	readonly permissionMode?: ParadisClaudePermissionMode;
	/** Bot のモデル（ターミナルの経路と同じ雛形の `--model` の値）。 */
	readonly model?: string;
	/** Bot の effort（ターミナルの経路と同じ雛形の `--effort` の値）。 */
	readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
	/** Bot の指示文（専用フォルダの CLAUDE.md。設定を `user` に絞ると読まれないので、システムプロンプトの後ろに足す）。 */
	readonly appendSystemPrompt?: string;
}

/** 利用者に答えてもらう要求（カードにする）。 */
export interface IParadisStructuredClaudeRequest {
	/** `structured:<番号>`。カードの interaction の id にもする。 */
	readonly id: string;
	readonly kind: 'approval' | 'question' | 'plan';
	readonly toolName: string;
	/** 道具の入力。エージェントが渡してこなければ undefined（引数の無い `{}` とは分ける）。 */
	readonly input: Readonly<Record<string, unknown>> | undefined;
	readonly toolUseId: string;
	readonly title?: string;
	/** 「この会話の間は許可」を出せるか（Claude が規則の案を出した）。 */
	readonly canAllowForSession: boolean;
}

/** 許可・計画の確認への答え。 */
export type ParadisStructuredClaudeDecision = 'allow' | 'allowForSession' | 'deny';

export interface IParadisStructuredClaudeHandlers {
	onRequest?(request: IParadisStructuredClaudeRequest): void;
	/** 答えた・取り消された・会話が終わった。 */
	onRequestSettled?(id: string): void;
	onMessage?(message: Readonly<Record<string, unknown>>): void;
	/** 会話の id（最初の system/init）。 */
	onSessionId?(sessionId: string, cwd: string | undefined): void;
	/** 認証が通らなかった（ログインしていない・キーが無効）。会話はこの後止める。 */
	onAuthFailure?(message: string): void;
	/** 子プロセスが終わった（身元はもう外してある）。`expected` は {@link ParadisStructuredClaudeSession.close} で止めたとき。 */
	onExit?(exit: { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly expected: boolean; readonly stderrTail: string }): void;
}

/** 起こしてから子が現れるまで待つ上限。 */
export const PARADIS_STRUCTURED_CLAUDE_SPAWN_TIMEOUT_MS = 30_000;
/** 起こしてすぐ終わった（ログインしていない・引数を受け付けない）かを見る時間。この間に終わったら起こせなかったとする。 */
export const PARADIS_STRUCTURED_CLAUDE_STARTUP_GRACE_MS = 1_500;
/** 終わりの理由として残す stderr の長さ（後ろから）。 */
const STDERR_TAIL_CHARS = 4_000;
/** 止める（SIGTERM）から、終わらなければ SIGKILL を送るまで。 */
export const PARADIS_STRUCTURED_CLAUDE_KILL_GRACE_MS = 5_000;
/** 計画の確認を断ったときに返す文（Orca と同じ）。 */
export const PARADIS_STRUCTURED_CLAUDE_PLAN_DENY = 'The user asked you to keep planning. Revise the plan and call ExitPlanMode again.';
const DENY_MESSAGE = 'User denied this action.';
const CLOSED_MESSAGE = 'The conversation was closed before the user answered.';

/** 子へ渡さない環境変数（Claude Mod を読ませない。Para Code の中のペインの印を引き継がない）。 */
const DROPPED_ENV = ['CLAUDE_CODE_PLUGIN_DIRS', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'];

const EFFORT_LEVELS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * ターミナルの経路と同じ雛形の解決（paradisResolveAgentLaunchFlags の `--model x`・`--effort y`）から、SDK の `model`・`effort`
 * の値を取り出す。形の違うもの・知らない effort は渡さない。
 */
export function paradisStructuredClaudeModelOptions(flags: { readonly model: string; readonly effort: string } | undefined): Pick<IParadisStructuredClaudeLaunch, 'model' | 'effort'> {
	const model = /^--model[ =](?<value>[A-Za-z0-9._\[\]:-]{1,100})$/.exec(flags?.model.trim() ?? '')?.groups?.value;
	const effort = /^--effort[ =](?<value>[a-z]{1,10})$/.exec(flags?.effort.trim() ?? '')?.groups?.value;
	return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined && EFFORT_LEVELS.has(effort) ? { effort: effort as IParadisStructuredClaudeLaunch['effort'] } : {}) };
}

/** 認証が通らなかった結果か（`result` の `is_error` で、HTTP 401・403 か、ログイン・API キーの文言）。 */
export function paradisIsClaudeAuthFailure(message: Readonly<Record<string, unknown>>): boolean {
	if (message.type !== 'result' || message.is_error !== true) {
		return false;
	}
	return message.api_error_status === 401 || message.api_error_status === 403 || /\/login|API key|not logged in/i.test(String(message.result ?? ''));
}

/** Claude が出した「以後確認しない」の規則を、その会話の間だけ効くものにする（D6）。 */
export function paradisSessionScopedPermission(suggestion: IParadisClaudePermissionUpdate): IParadisClaudePermissionUpdate {
	return { ...suggestion, destination: 'session' };
}

interface IPending {
	readonly request: IParadisStructuredClaudeRequest;
	readonly suggestions: readonly IParadisClaudePermissionUpdate[];
	readonly resolve: (result: ParadisClaudePermissionResult) => void;
}

/** 送る文を SDK へ渡す列（終わったら閉じる）。 */
class ParadisUserMessageQueue implements AsyncIterable<IParadisClaudeUserMessage> {
	private readonly items: IParadisClaudeUserMessage[] = [];
	private waiter: ((result: IteratorResult<IParadisClaudeUserMessage>) => void) | undefined;
	private ended = false;

	push(text: string): void {
		const message: IParadisClaudeUserMessage = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
		if (this.waiter !== undefined) {
			const waiter = this.waiter;
			this.waiter = undefined;
			waiter({ value: message, done: false });
		} else {
			this.items.push(message);
		}
	}

	end(): void {
		this.ended = true;
		const waiter = this.waiter;
		this.waiter = undefined;
		waiter?.({ value: undefined, done: true });
	}

	[Symbol.asyncIterator](): AsyncIterator<IParadisClaudeUserMessage> {
		return {
			next: () => {
				const item = this.items.shift();
				if (item !== undefined) {
					return Promise.resolve({ value: item, done: false });
				}
				if (this.ended) {
					return Promise.resolve({ value: undefined, done: true });
				}
				return new Promise(resolve => { this.waiter = resolve; });
			},
		};
	}
}

/**
 * 構造化した Claude Code の 1 会話。{@link open} で起こし、{@link send} で話しかけ、{@link answer}・{@link answerQuestion} で
 * カードに答え、{@link close} で止める。子が終わったら（止めた・落ちた）身元は外れていて、もう何も受けない。
 */
export class ParadisStructuredClaudeSession {

	private readonly pending = new Map<string, IPending>();
	private sequence = 0;
	private child: IParadisStructuredClaudeChild | undefined;
	private closing = false;
	private exited = false;
	private readonly exitPromise: Promise<void>;
	private resolveExit!: () => void;
	private query: { interrupt(): Promise<unknown> } | undefined;
	private readonly inbox = new ParadisUserMessageQueue();
	private killTimer: ReturnType<typeof setTimeout> | undefined;
	private stderrTail = '';
	/** 送った文の回が終わっていない（{@link isWorking}）。 */
	private working = false;

	private constructor(
		private readonly identity: IParadisBotStructuredChild,
		private readonly deps: IParadisStructuredClaudeDeps,
		private readonly handlers: IParadisStructuredClaudeHandlers,
	) {
		this.exitPromise = new Promise(resolve => { this.resolveExit = resolve; });
	}

	/**
	 * 会話を起こす。子が起こせなかった・身元の PID を載せられなかったら投げる（身元は外してある。今のターミナルの経路で
	 * 起こし直すのは呼んだ側）。
	 */
	static async open(launch: IParadisStructuredClaudeLaunch, identity: IParadisBotStructuredChild, deps: IParadisStructuredClaudeDeps, handlers: IParadisStructuredClaudeHandlers = {}, spawnTimeoutMs = PARADIS_STRUCTURED_CLAUDE_SPAWN_TIMEOUT_MS, startupGraceMs = PARADIS_STRUCTURED_CLAUDE_STARTUP_GRACE_MS): Promise<ParadisStructuredClaudeSession> {
		const session = new ParadisStructuredClaudeSession(identity, deps, handlers);
		try {
			await session.start(launch, spawnTimeoutMs);
			// 起こしてすぐ終わった（ログインしていない・CLI が古い）なら、起こせなかったとする（呼んだ側が今の経路で起こす）
			await Promise.race([session.exitPromise, new Promise(resolve => setTimeout(resolve, startupGraceMs))]);
			if (session.exited) {
				throw new Error(`claude ended right after it started${session.stderrTail.trim() ? `: ${session.stderrTail.trim().slice(-300)}` : ''}`);
			}
		} catch (error) {
			session.inbox.end();
			session.kill('SIGKILL');
			// 子が現れなかった（または終わった）。身元はここで外す（子がいれば exit でも外れる。2 回目は何もしない）
			identity.dispose();
			throw error;
		}
		return session;
	}

	private async start(launch: IParadisStructuredClaudeLaunch, spawnTimeoutMs: number): Promise<void> {
		const sdk = await this.deps.loadSdk();
		const env: NodeJS.ProcessEnv = { ...launch.env };
		for (const key of Object.keys(env)) {
			// ペイン・音声のトークンと常駐の内部の値（paradisIsSecretTerminalEnvKey）、shared process 自身の Electron・VS Code の値は渡さない
			if (DROPPED_ENV.includes(key) || paradisIsSecretTerminalEnvKey(key) || key.startsWith('ELECTRON_') || key.startsWith('VSCODE_')) {
				delete env[key];
			}
		}
		paradisDeletePtyDaemonEnv(env);
		Object.assign(env, this.identity.env());
		let spawned!: () => void;
		let failed!: (error: Error) => void;
		const ready = new Promise<void>((resolve, reject) => { spawned = resolve; failed = reject; });
		// 子を起こせなかったときは query() からも投げられる（その場合は下の待ちまで来ない）
		ready.catch(() => undefined);
		const canUseTool = (toolName: string, input: Record<string, unknown>, options: IParadisClaudeCanUseToolOptions) => this.ask(toolName, input, options);
		const query = sdk.query({
			prompt: this.inbox,
			options: {
				cwd: launch.cwd,
				env,
				pathToClaudeCodeExecutable: launch.executable,
				spawnClaudeCodeProcess: (options: IParadisClaudeSpawnOptions) => {
					try {
						const child = this.adopt(options);
						spawned();
						return child;
					} catch (error) {
						failed(error instanceof Error ? error : new Error(String(error)));
						throw error;
					}
				},
				canUseTool,
				settingSources: ['user'],
				...(launch.permissionMode !== undefined ? { permissionMode: launch.permissionMode } : {}),
				...(launch.permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
				...(launch.resume !== undefined ? { resume: launch.resume } : {}),
				...(launch.model !== undefined ? { model: launch.model } : {}),
				...(launch.effort !== undefined ? { effort: launch.effort } : {}),
				...(launch.appendSystemPrompt !== undefined ? { systemPrompt: { type: 'preset', preset: 'claude_code', append: launch.appendSystemPrompt } } : {}),
			},
		});
		this.query = query;
		void this.read(query);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('claude did not start')), spawnTimeoutMs); })]);
		} finally {
			clearTimeout(timer);
		}
	}

	/** SDK が起こしたい子を自分で起こし、身元の表に載せる。 */
	private adopt(options: IParadisClaudeSpawnOptions): IParadisStructuredClaudeChild {
		if (this.child !== undefined || this.closing) {
			throw new Error('the conversation already has a process');
		}
		const child = this.deps.spawn(options.command, options.args, { ...(options.cwd !== undefined ? { cwd: options.cwd } : {}), env: options.env });
		this.child = child;
		// 終わりはその場で身元を外す（PID が使い回される前に。#1293 の条件 a）
		child.once('exit', (code, signal) => this.onChildExit(code, signal));
		child.once('error', () => this.onChildExit(child.exitCode, null));
		// stderr を読まないとパイプが詰まって claude が止まる（Orca と同じく、こちらで読む）
		child.stderr?.on('data', (chunk: Buffer | string) => {
			this.stderrTail = (this.stderrTail + String(chunk)).slice(-STDERR_TAIL_CHARS);
		});
		const pid = child.pid;
		if (pid === undefined || !this.identity.attach(pid)) {
			child.kill('SIGKILL');
			throw new Error('could not register the claude process');
		}
		// 起動時刻を控える（照合で同じ PID のプロセスと比べる。#1293 の条件 b）
		void this.deps.readStartKey(pid).then(key => {
			if (key !== undefined && !this.exited) {
				this.identity.recordStart(key);
			}
		}, () => undefined);
		return child;
	}

	private onChildExit(code: number | null, signal: NodeJS.Signals | null): void {
		if (this.exited) {
			return;
		}
		this.exited = true;
		clearTimeout(this.killTimer);
		// 子が終わっても、子が起こしたもの（Bash の道具のコマンド・MCP サーバー）が同じグループに残りうる。止めて、残れば SIGKILL
		const pid = this.child?.pid;
		if (pid !== undefined && this.deps.killGroup !== undefined) {
			this.signalGroup(pid, 'SIGTERM');
			setTimeout(() => this.signalGroup(pid, 'SIGKILL'), PARADIS_STRUCTURED_CLAUDE_KILL_GRACE_MS);
		}
		this.identity.dispose();
		this.inbox.end();
		this.settleAll(CLOSED_MESSAGE);
		this.resolveExit();
		this.handlers.onExit?.({ code, signal, expected: this.closing, stderrTail: this.stderrTail });
	}

	private async read(query: AsyncIterable<Record<string, unknown>>): Promise<void> {
		try {
			for await (const message of query) {
				if (message.type === 'system' && message.subtype === 'init' && typeof message.session_id === 'string') {
					this.handlers.onSessionId?.(message.session_id, typeof message.cwd === 'string' ? message.cwd : undefined);
				}
				if (message.type === 'result') {
					this.working = false;
				}
				this.handlers.onMessage?.(message);
				// 認証が通らないと、claude は終わらずに 401 の結果を返して次の文を待つ（2.1.332 で実測）。止めて知らせる
				if (paradisIsClaudeAuthFailure(message)) {
					this.handlers.onAuthFailure?.(String(message.result ?? ''));
					void this.close();
					return;
				}
			}
		} catch {
			// 子の終わりは exit で受ける。読み取りだけが壊れたら子を止める（身元は exit で外れる）
		}
		if (!this.exited) {
			void this.close();
		}
	}

	private ask(toolName: string, input: Record<string, unknown>, options: IParadisClaudeCanUseToolOptions): Promise<ParadisClaudePermissionResult> {
		if (this.closing || this.exited) {
			return Promise.resolve({ behavior: 'deny', message: CLOSED_MESSAGE, toolUseID: options.toolUseID });
		}
		const id = `structured:${++this.sequence}`;
		const kind = toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : 'approval';
		const suggestions = options.suggestions ?? [];
		const request: IParadisStructuredClaudeRequest = {
			id, kind, toolName, input, toolUseId: options.toolUseID,
			...(typeof options.title === 'string' ? { title: options.title } : {}),
			canAllowForSession: kind === 'approval' && suggestions.length > 0,
		};
		return new Promise<ParadisClaudePermissionResult>(resolve => {
			this.pending.set(id, { request, suggestions, resolve });
			options.signal.addEventListener('abort', () => {
				if (this.pending.delete(id)) {
					this.handlers.onRequestSettled?.(id);
				}
			}, { once: true });
			this.handlers.onRequest?.(request);
		});
	}

	/** 待っている要求（古い順）。 */
	requests(): IParadisStructuredClaudeRequest[] {
		return [...this.pending.values()].map(entry => entry.request);
	}

	/** 許可・計画の確認に答える。待っていない id・質問には false。 */
	answer(id: string, decision: ParadisStructuredClaudeDecision, denyMessage?: string): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined || entry.request.kind === 'question') {
			return false;
		}
		const { request } = entry;
		let result: ParadisClaudePermissionResult;
		if (decision === 'deny') {
			result = { behavior: 'deny', message: request.kind === 'plan' ? PARADIS_STRUCTURED_CLAUDE_PLAN_DENY : (denyMessage?.trim() || DENY_MESSAGE), toolUseID: request.toolUseId };
		} else {
			result = {
				behavior: 'allow',
				updatedInput: { ...request.input },
				...(decision === 'allowForSession' && request.kind === 'approval' && entry.suggestions.length > 0 ? { updatedPermissions: entry.suggestions.map(paradisSessionScopedPermission) } : {}),
				toolUseID: request.toolUseId,
			};
		}
		return this.settle(id, result);
	}

	/** 質問に答える（質問の文 → 答え）。答えは `updatedInput.answers` にだけ入れる。待っていない id・許可には false。 */
	answerQuestion(id: string, answers: Readonly<Record<string, string>>): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined || entry.request.kind !== 'question') {
			return false;
		}
		return this.settle(id, { behavior: 'allow', updatedInput: { ...entry.request.input, answers: { ...answers } }, toolUseID: entry.request.toolUseId });
	}

	private settle(id: string, result: ParadisClaudePermissionResult): boolean {
		const entry = this.pending.get(id);
		if (entry === undefined) {
			return false;
		}
		this.pending.delete(id);
		entry.resolve(result);
		this.handlers.onRequestSettled?.(id);
		return true;
	}

	private settleAll(message: string): void {
		for (const [id, entry] of [...this.pending]) {
			this.settle(id, { behavior: 'deny', message, toolUseID: entry.request.toolUseId });
		}
	}

	/** 話しかける。止めた・終わった会話には false。 */
	send(text: string): boolean {
		if (this.closing || this.exited || text.trim().length === 0) {
			return false;
		}
		this.inbox.push(text);
		this.working = true;
		return true;
	}

	/** 送った文の回が終わっていない（`result` がまだ来ていない）。 */
	get isWorking(): boolean {
		return this.working && !this.closing && !this.exited;
	}

	/** 今のターンを止める（会話は続く）。 */
	async interrupt(): Promise<void> {
		if (!this.closing && !this.exited) {
			await this.query?.interrupt().catch(() => undefined);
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
	 * 止める（眠る・Bot を消した・機能をオフにした・利用者が止めた）。待っている要求は拒否で返し、子へ SIGTERM、
	 * 終わらなければ {@link PARADIS_STRUCTURED_CLAUDE_KILL_GRACE_MS} 後に SIGKILL を送る。子が終わったら解ける（身元は
	 * 子の exit で外れる）。
	 */
	close(denyMessage = CLOSED_MESSAGE): Promise<void> {
		if (!this.closing && !this.exited) {
			this.closing = true;
			this.settleAll(denyMessage);
			this.inbox.end();
			this.kill('SIGTERM');
			this.killTimer = setTimeout(() => this.kill('SIGKILL'), PARADIS_STRUCTURED_CLAUDE_KILL_GRACE_MS);
		}
		return this.child === undefined ? Promise.resolve() : this.exitPromise;
	}

	/**
	 * shared process が終わる（同期でしか動けず、待てない）。子のグループへ SIGTERM を送る（claude が後片付けできるように）。
	 * 終わらなければ、子ごとの見張り（paradisBots.sharedProcess.ts）が SIGKILL で止める。
	 */
	killNow(): void {
		this.kill('SIGTERM');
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
