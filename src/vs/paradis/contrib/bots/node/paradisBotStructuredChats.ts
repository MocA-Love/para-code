/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot ごとの構造化した会話（Claude Code は paradisBotStructuredClaude.ts、Codex は paradisBotStructuredCodex.ts）を持つ役。
// shared process に 1 つ。
//
// - 起こすのは、Bot の設定で「構造化して受け取る」（`structuredChat`。既定はオフ）を選んだ Claude Code・Codex の Bot の会話だけ
//   （D1・D3・D4・D5）。
//   見回り・定期実行は今のターミナルの経路のまま
// - 身元は ParadisBotsService.registerStructuredChild（#1293）で登録し、子の終わりで外れる
// - 止める役（#1293 で 2 本目に回したもの）: 何もしないまま 30 分（眠る。次は同じ会話の id で続ける）、Bot を消した・止めた・
//   構造化をやめた・Bot の機能をオフにした、止める依頼（onDidRequestStop）。前に出す依頼は、構造化した会話にウィンドウの
//   ペインが無いので応えない（ウィンドウの画面は 3 本目）
// - 許可・計画の確認は帳簿（paradisStructuredAgentRequests.ts）に載せ、カードと答えの口（answerAgentChatApproval）へ流す

import { promises as fs } from 'fs';
import { homedir } from 'os';
import { paradisClaudeProjectSlug } from '../../../common/paradisClaudeProjectSlug.js';
import { delimiter, join } from '../../../../base/common/path.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisStructuredAgentRequests, paradisStructuredAgentRequests } from '../../agentBrowser/node/paradisStructuredAgentRequests.js';
import { PARADIS_BOT_IDLE_STOP_MS } from '../common/paradisBotsApi.js';
import { IParadisStructuredClaudeDeps, IParadisStructuredClaudeHandlers, IParadisStructuredClaudeLaunch, IParadisStructuredClaudeRequest, ParadisStructuredClaudeSession, paradisStructuredClaudeModelOptions } from './paradisBotStructuredClaude.js';
import { ParadisStructuredCodexSession, paradisStructuredCodexModelOptions } from './paradisBotStructuredCodex.js';
import { ParadisBotsService } from './paradisBotsService.js';
import { paradisBotPaneTokenHash } from './paradisBotPanes.js';

/** 起こせなかった理由（呼んだ側は今のターミナルの経路で起こす）。 */
export type ParadisBotStructuredChatRefusal = 'not_selected' | 'not_claude' | 'disabled' | 'in_use' | 'previous_may_run' | 'previous_may_appear' | 'no_claude' | 'no_home' | 'failed';

export interface IParadisBotStructuredChatsOptions {
	readonly sessionDeps: IParadisStructuredClaudeDeps;
	/** 利用者のシェルの環境（PATH と、Claude Code の設定・ログインの場所）。 */
	readonly shellEnv: () => Promise<NodeJS.ProcessEnv>;
	/** 利用者の `claude` を探す（既定は PATH から）。 */
	readonly findClaude?: (env: NodeJS.ProcessEnv) => Promise<string | undefined>;
	/** 利用者の `codex` を探す（既定は PATH から）。 */
	readonly findCodex?: (env: NodeJS.ProcessEnv) => Promise<string | undefined>;
	/**
	 * Para Code で選んだ Codex のアカウントのホーム（既定のアカウントなら undefined）。ターミナルの経路（paradisPaneTokenService の
	 * paradisApplyCodexLaunchHome）と同じく、決まっていれば子の `CODEX_HOME` にする。
	 */
	readonly codexLaunchHome?: () => Promise<string | undefined>;
	/** Codex の会話に `-c` で渡す設定（para-browser の登録と Bot の道具の前もっての許可。ターミナルの経路と同じ値）。 */
	readonly codexConfigValues?: () => Promise<readonly string[]>;
	readonly requests?: ParadisStructuredAgentRequests;
	readonly idleMs?: number;
	/** 起こしてすぐ終わったかを見る時間（テストで短くする）。 */
	readonly startupGraceMs?: number;
	/** 何もしていないかを見る間隔。 */
	readonly idleCheckMs?: number;
	readonly now?: () => number;
}

/** PATH から利用者の `claude` を探す（Windows の .cmd は Agent SDK の起こし方では動かないので、今は探さない）。 */
export function paradisFindClaudeExecutable(env: NodeJS.ProcessEnv): Promise<string | undefined> {
	return paradisFindAgentExecutable(env, 'claude');
}

/** PATH から利用者の `codex` を探す（Windows の .cmd は今は探さない）。 */
export function paradisFindCodexExecutable(env: NodeJS.ProcessEnv): Promise<string | undefined> {
	return paradisFindAgentExecutable(env, 'codex');
}

async function paradisFindAgentExecutable(env: NodeJS.ProcessEnv, name: string): Promise<string | undefined> {
	if (process.platform === 'win32') {
		return undefined;
	}
	for (const dir of (env.PATH ?? '').split(delimiter)) {
		if (dir.length === 0) {
			continue;
		}
		const candidate = join(dir, name);
		try {
			await fs.access(candidate, fs.constants.X_OK);
			return candidate;
		} catch {
			// 次の場所
		}
	}
	return undefined;
}

/** 構造化した会話（Claude Code・Codex で同じ口）。 */
type ParadisStructuredSession = ParadisStructuredClaudeSession | ParadisStructuredCodexSession;

interface IChat {
	readonly botId: string;
	readonly token: string;
	readonly session: ParadisStructuredSession;
	lastActiveAt: number;
}

export class ParadisBotStructuredChats extends Disposable {

	private readonly chats = new Map<string, IChat>();
	/** 起こしている途中の Bot（同じ Bot を 2 つ起こさない）。 */
	private readonly starting = new Set<string>();
	/** 落ちた・ログインできずに止めた構造化した会話（{@link takeFallback}）。 */
	private readonly fallbacks = new Map<string, 'crashed' | 'signIn'>();
	/** 起こしている途中に止める依頼が来た Bot（起き終わったところで止める）。 */
	private readonly stopWhileStarting = new Set<string>();
	/** 要求ごとの帳簿の登録（トークン\n要求 id → 外す口）。 */
	private readonly requestEntries = this._register(new DisposableMap<string>());
	private readonly requests: ParadisStructuredAgentRequests;
	private readonly now: () => number;
	private readonly idleMs: number;

	constructor(
		private readonly service: ParadisBotsService,
		private readonly options: IParadisBotStructuredChatsOptions,
		private readonly logService: ILogService,
	) {
		super();
		this.requests = options.requests ?? paradisStructuredAgentRequests;
		this.now = options.now ?? Date.now;
		this.idleMs = options.idleMs ?? PARADIS_BOT_IDLE_STOP_MS;
		this._register(service.onDidRemoveBot(botId => {
			if (this.starting.has(botId)) {
				this.stopWhileStarting.add(botId);
			}
			void this.stop(botId);
		}));
		this._register(service.onDidRequestStopBot(botId => {
			if (this.starting.has(botId)) {
				this.stopWhileStarting.add(botId);
			}
			void this.stop(botId);
		}));
		this._register(service.onDidRequestStop(request => {
			if (this.starting.has(request.botId)) {
				this.stopWhileStarting.add(request.botId);
			}
			const chat = this.chats.get(request.botId);
			// 止める依頼は Bot ごと（Bot を消した・止めた）か、ペインのハッシュの指定。構造化した会話のハッシュが入っていれば止める
			if (chat !== undefined && (request.paneHashes.length === 0 || request.paneHashes.includes(paradisBotPaneTokenHash(chat.token)))) {
				void this.stop(request.botId);
			}
		}));
		// Bot の設定が変わった（止めた・構造化をやめた・エージェントを変えた・機能をオフにした）
		this._register(service.onDidChange(() => this.stopUnselected()));
		const timer = setInterval(() => this.stopIdle(), options.idleCheckMs ?? 60_000);
		this._register(toDisposable(() => clearInterval(timer)));
		this._register(toDisposable(() => {
			for (const botId of [...this.chats.keys()]) {
				void this.stop(botId);
			}
		}));
		// shared process が終わるとき、子（利用者の claude）は一緒には終わらないので、その場で止める（開発版で、Para Code を
		// 閉じた後に子が残るのを見た）。落ちたとき（SIGKILL）はここも動かない
		const onExit = () => {
			for (const chat of this.chats.values()) {
				chat.session.killNow();
			}
		};
		process.once('exit', onExit);
		this._register(toDisposable(() => process.removeListener('exit', onExit)));
	}

	/** その Bot の会話を構造化して起こすか（Bot の設定で選んだ Claude Code・Codex の Bot だけ）。 */
	selected(botId: string): boolean {
		const bot = this.service.getBot(botId);
		return bot !== undefined && bot.structuredChat === true && (bot.agent === 'claude' || bot.agent === 'codex') && !bot.paused && bot.preserved === undefined;
	}

	/** 構造化した会話が開いているか。 */
	isOpen(botId: string): boolean {
		return this.chats.has(botId) || this.starting.has(botId);
	}

	/**
	 * 会話を構造化して起こす（`prompt` があれば最初に送る）。前の会話があれば同じ id で続ける。起こせなければ理由を返す
	 * （呼んだ側は今のターミナルの経路で起こす）。
	 */
	async start(botId: string, prompt?: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: ParadisBotStructuredChatRefusal }> {
		const bot = this.service.getBot(botId);
		if (bot === undefined || !this.selected(botId)) {
			return { ok: false, reason: bot !== undefined && bot.agent !== 'claude' && bot.agent !== 'codex' ? 'not_claude' : 'not_selected' };
		}
		if (this.isOpen(botId)) {
			return { ok: false, reason: 'in_use' };
		}
		this.starting.add(botId);
		this.stopWhileStarting.delete(botId);
		try {
			const env = await this.options.shellEnv();
			const codex = bot.agent === 'codex';
			const executable = codex ? await (this.options.findCodex ?? paradisFindCodexExecutable)(env) : await (this.options.findClaude ?? paradisFindClaudeExecutable)(env);
			if (executable === undefined) {
				return { ok: false, reason: 'no_claude' };
			}
			const home = await this.service.structuredChatHome(botId);
			if (!home.ok) {
				return { ok: false, reason: 'no_home' };
			}
			// 前の会話（ターミナルのペイン・応えの無かったペイン・起動し直した直後でまだ現れていないペイン）が動いているかもしれない
			// 間は起こさない。応えの無かったペインのエージェントが終わったと確かめられたら、その印を外して起こす（#1270 と同じ）
			if (await this.service.chatRunning(botId)) {
				// 結び付いた会話があれば今の経路（前に出す依頼）へ。無ければ、前の会話がまだ動いているかもしれない（起動し直した直後で
				// まだ現れていない・応えの無かったペイン）。その間はターミナルでも起こさない
				// まだ現れていないペインだけなら時間が経てば解ける（`previous_may_appear`。起こす列は待ってからもう一度起こしに行く）
				return { ok: false, reason: this.service.chatOpen(botId) ? 'in_use' : this.service.previousChatMayRunOnlyUnappeared(botId) ? 'previous_may_appear' : 'previous_may_run' };
			}
			this.service.waiveDetachedChat(botId);
			const identity = this.service.registerStructuredChild(botId, 'chat');
			if (identity === undefined) {
				return { ok: false, reason: !this.service.botsEnabled() ? 'disabled' : this.service.getBot(botId) === undefined ? 'not_selected' : 'in_use' };
			}
			const token = identity.env()[PARADIS_PANE_TOKEN_ENV_VAR];
			const previous = this.service.chatSessionOf(botId);
			const flags = this.service.chatLaunchFlags(botId);
			const resume = previous !== undefined && previous.agent === bot.agent ? previous.sessionId : undefined;
			const cwd = home.value.folder;
			const requestStore = new DisposableStore();
			let session: ParadisStructuredSession | undefined;
			const handlers: IParadisStructuredClaudeHandlers = {
				// 答えは要求を出したこの会話へ返す（Bot の今の会話を引き直さない）
				onRequest: request => this.onRequest(botId, token, request, () => session),
				onRequestSettled: id => this.requestEntries.deleteAndDispose(`${token}\n${id}`),
				onMessage: () => this.touch(botId),
				// 会話の記録の場所を、会話の写し（吹き出し・カード）の元として知らせる
				// Codex は会話の記録（rollout）の場所を thread の応えで受け取る（無い版では hook が結ぶ）
				onSessionId: (sessionId, location) => {
					if (/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(sessionId)) {
						// ターミナルの経路へ移す・落ちて戻す・眠った後に続けるときに、同じ会話を `--resume`（Codex は `resume`）する
						this.service.noteStructuredChatSession(botId, sessionId);
						if (codex) {
							if (location !== undefined) {
								requestStore.add(this.requests.publishSession({ token, agent: 'codex', sessionId, transcriptPath: location }));
							}
							return;
						}
						const configDir = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : join(env.HOME ?? homedir(), '.claude');
						const transcriptPath = join(configDir, 'projects', paradisClaudeProjectSlug(location ?? cwd), `${sessionId}.jsonl`);
						requestStore.add(this.requests.publishSession({ token, agent: 'claude', sessionId, transcriptPath }));
					}
				},
				onAuthFailure: () => {
					// 止めた後は、ターミナルの経路で同じ会話を起こす（ログインの画面をターミナルで出す）
					this.fallbacks.set(botId, 'signIn');
					this.logService.warn(`[ParadisBots] ${codex ? 'Codex' : 'Claude Code'} refused the structured chat with a sign-in error; it was stopped`);
				},
				onExit: exit => {
					if (this.chats.get(botId)?.token === token) {
						this.chats.delete(botId);
					}
					requestStore.dispose();
					if (!exit.expected) {
						// 落ちた: 画面が今のターミナルの経路で同じ会話を起こし直す（{@link takeFallback}）
						this.fallbacks.set(botId, 'crashed');
						this.logService.info(`[ParadisBots] a structured chat ended by itself (code=${exit.code ?? 'none'}, signal=${exit.signal ?? 'none'})`);
					}
					this.service.notifyStructuredChatChanged();
				},
			};
			try {
				if (codex) {
					// 指示文は専用フォルダの AGENTS.md（cwd）から Codex が読む（ターミナルの経路と同じ）
					const modelOptions = paradisStructuredCodexModelOptions(flags);
					// 選んだアカウントのホームで起こす（ターミナルの経路と同じ。既定のアカウントならシェルの環境のまま）
					const launchHome = await this.options.codexLaunchHome?.().catch(() => undefined);
					session = await ParadisStructuredCodexSession.open({
						executable, cwd,
						env: launchHome !== undefined && launchHome.length > 0 ? { ...env, CODEX_HOME: launchHome } : env,
						...(resume !== undefined ? { resume } : {}),
						configValues: await this.options.codexConfigValues?.() ?? [],
						...(bot.permissionId !== undefined ? { permissionId: bot.permissionId } : {}),
						...modelOptions,
					}, identity, this.options.sessionDeps, handlers, undefined, this.options.startupGraceMs);
				} else {
					const modelOptions = paradisStructuredClaudeModelOptions(flags);
					if ((flags?.model.trim() && modelOptions.model === undefined) || (flags?.effort.trim() && modelOptions.effort === undefined)) {
						// 手で直した雛形の値（引用符で囲んだものなど）は、ターミナルでは効いても SDK へは渡さない。黙って既定にしないよう残す
						this.logService.info('[ParadisBots] the model or effort of the agent template is not in the form "--model x" / "--effort y", so the structured chat uses the default');
					}
					const launch: IParadisStructuredClaudeLaunch = {
						executable, cwd, env,
						...(resume !== undefined ? { resume } : {}),
						...(bot.permissionId === 'skip-permissions' ? { permissionMode: 'bypassPermissions' as const } : {}),
						// Bot のモデルと effort（ターミナルの経路と同じ雛形の解決。#1294 の L2）
						...modelOptions,
						...(home.value.instructions !== undefined && home.value.instructions.trim().length > 0 ? { appendSystemPrompt: home.value.instructions } : {}),
					};
					session = await ParadisStructuredClaudeSession.open(launch, identity, this.options.sessionDeps, handlers, undefined, this.options.startupGraceMs);
				}
			} catch (error) {
				requestStore.dispose();
				this.logService.warn('[ParadisBots] could not start a structured chat; use the terminal instead', error instanceof Error ? error.message : String(error));
				return { ok: false, reason: 'failed' };
			}
			// 起こしている間に Bot を消した・止めた・構造化をやめた・機能をオフにした・止める依頼が来たなら、ここで止める
			if (this.stopWhileStarting.has(botId) || !this.selected(botId) || !this.service.botsEnabled()) {
				await session.close();
				return { ok: false, reason: 'disabled' };
			}
			this.chats.set(botId, { botId, token, session, lastActiveAt: this.now() });
			this.fallbacks.delete(botId);
			this.service.notifyStructuredChatChanged();
			if (prompt !== undefined && prompt.trim().length > 0) {
				session.send(prompt);
			}
			return { ok: true };
		} finally {
			this.starting.delete(botId);
			this.stopWhileStarting.delete(botId);
		}
	}

	private onRequest(botId: string, token: string, request: IParadisStructuredClaudeRequest, sessionOf: () => ParadisStructuredSession | undefined): void {
		this.touch(botId);
		const answerer = {
			answer: (id: string, choice: 'yes' | 'always' | 'no') => {
				const session = sessionOf();
				this.touch(botId);
				return session?.answer(id, choice === 'yes' ? 'allow' : choice === 'always' ? 'allowForSession' : 'deny') ?? false;
			},
		};
		this.requestEntries.set(`${token}\n${request.id}`, this.requests.add({ token, ...request }, answerer));
	}

	private touch(botId: string): void {
		const chat = this.chats.get(botId);
		if (chat !== undefined) {
			chat.lastActiveAt = this.now();
		}
	}

	/** 話しかける。開いていなければ false（呼んだ側が {@link start} する）。 */
	send(botId: string, text: string): boolean {
		const chat = this.chats.get(botId);
		this.touch(botId);
		return chat?.session.send(text) ?? false;
	}

	/**
	 * 質問に答える。`token` を渡したら、その身元の会話のときだけ答える（要求 id は会話ごとに数え直すので、前の会話の同じ番号の
	 * 質問へ答えを渡さない）。
	 */
	answerQuestion(botId: string, id: string, answers: Readonly<Record<string, string>>, token?: string): boolean {
		const chat = this.chats.get(botId);
		if (chat === undefined || (token !== undefined && chat.token !== token)) {
			return false;
		}
		this.touch(botId);
		return chat.session.answerQuestion(id, answers);
	}

	/** 今のターンを止める。 */
	async interrupt(botId: string): Promise<void> {
		await this.chats.get(botId)?.session.interrupt();
	}

	/** その Bot の構造化した会話の身元のトークン（ウィンドウが会話の写しを見るのに使う）。開いていなければ undefined。 */
	tokenOf(botId: string): string | undefined {
		return this.chats.get(botId)?.token;
	}

	/** 待っている許可・質問の数と、作業中の回があるか（ターミナルへ移す前に確かめる）。 */
	busyOf(botId: string): { readonly pending: number; readonly working: boolean } {
		const session = this.chats.get(botId)?.session;
		return { pending: session?.requests().length ?? 0, working: session?.isWorking ?? false };
	}

	/** その Bot の待っている要求。 */
	requestsOf(botId: string): IParadisStructuredClaudeRequest[] {
		return this.chats.get(botId)?.session.requests() ?? [];
	}

	/** 止める（子が終わるまで待つ）。`denyMessage` は待っている許可・質問へ返す拒否の文。 */
	async stop(botId: string, denyMessage?: string): Promise<void> {
		const chat = this.chats.get(botId);
		if (chat !== undefined) {
			await chat.session.close(denyMessage);
		}
	}

	/**
	 * 同じ会話をターミナルの経路へ移すために止める。待っている許可・質問は拒否で返し（ターミナルで聞き直される）、子が終わったのを
	 * 確かめてから true を返す（同じ会話を 2 つ動かさない。#1270 と同じ守り）。会話の id は控えてあるので、呼んだ側が `--resume` で
	 * 起こす。開いていなければ true（移せる）。
	 */
	async moveToTerminal(botId: string): Promise<boolean> {
		if (this.starting.has(botId)) {
			return false;
		}
		await this.stop(botId, 'The user moved this conversation to the terminal. Ask again there if it is still needed.');
		this.fallbacks.delete(botId);
		return !this.chats.has(botId);
	}

	/** 構造化した会話が落ちた・ログインできずに止めたなら、その理由を 1 回だけ返す（画面がターミナルの経路で起こし直す）。 */
	takeFallback(botId: string): 'crashed' | 'signIn' | undefined {
		const reason = this.fallbacks.get(botId);
		this.fallbacks.delete(botId);
		return reason;
	}

	/** 何もしないまま {@link idleMs} が過ぎた会話を止める（眠る。次は同じ会話の id で続ける）。待っている要求は拒否で返る。 */
	stopIdle(): void {
		const now = this.now();
		for (const chat of [...this.chats.values()]) {
			if (now - chat.lastActiveAt >= this.idleMs) {
				void this.stop(chat.botId);
			}
		}
	}

	private stopUnselected(): void {
		for (const botId of [...this.chats.keys()]) {
			if (!this.selected(botId) || !this.service.botsEnabled()) {
				void this.stop(botId);
			}
		}
	}
}
