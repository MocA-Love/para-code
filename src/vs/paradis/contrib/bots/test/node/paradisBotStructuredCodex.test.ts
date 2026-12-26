/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { PassThrough } from 'stream';
import { join } from '../../../../../base/common/path.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisStructuredAgentPanes } from '../../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { IParadisStructuredAgentSession, ParadisStructuredAgentRequests } from '../../../agentBrowser/node/paradisStructuredAgentRequests.js';
import { ParadisHumanAskLedger } from '../../../humanAsk/common/paradisHumanAskLedger.js';
import { ParadisHumanAskService } from '../../../humanAsk/node/paradisHumanAskChannel.js';
import { paradisBotIdeActionRefusal } from '../../node/paradisBotManageToolProvider.js';
import { ParadisBotHomes } from '../../node/paradisBotHomes.js';
import { IParadisStructuredClaudeChild } from '../../node/paradisBotStructuredClaude.js';
import { ParadisProcessTreeKiller, paradisDescendantsOf, paradisListProcesses, paradisParseProcessRows } from '../../node/paradisBotProcessTree.js';
import { ParadisBotStructuredChats } from '../../node/paradisBotStructuredChats.js';
import { ParadisStructuredCodexSession, paradisCodexThreadOf, paradisStructuredCodexModelOptions, paradisStructuredCodexPolicy } from '../../node/paradisBotStructuredCodex.js';
import { ParadisBotsService } from '../../node/paradisBotsService.js';
import { EMPTY_PARADIS_BOT_STRUCTURED_CONSENT_STATE, IParadisBotStructuredConsentState, paradisBotStructuredChatDefault, paradisBotStructuredChatOn } from '../../common/paradisBots.js';
import { paradisBotStructuredConsentMissing } from '../../common/paradisBotStructuredConsent.js';
import { createParadisBotItemsFile, createParadisBotsFile } from '../../node/paradisBotsStore.js';

type Json = Record<string, unknown>;

/** 偽の `codex app-server`（stdio の JSON-RPC）。初期化・thread・回の要求に答え、試験からサーバーの要求を送れる。 */
class FakeAppServer extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	exitCode: number | null = null;
	signalCode: NodeJS.Signals | null = null;
	killed = false;
	readonly signals: NodeJS.Signals[] = [];
	/** 受けた要求（メソッドと引数）。 */
	readonly received: { readonly method: string; readonly params: Json | undefined }[] = [];
	private readonly replies = new Map<number | string, (result: unknown) => void>();
	private turns = 0;
	private buffer = '';
	constructor(readonly pid: number | undefined, private readonly ignoreTerm = false, private readonly failResume = false) {
		super();
		this.stdin.on('data', chunk => {
			this.buffer += String(chunk);
			let newline: number;
			while ((newline = this.buffer.indexOf('\n')) >= 0) {
				const line = this.buffer.slice(0, newline);
				this.buffer = this.buffer.slice(newline + 1);
				this.onMessage(JSON.parse(line) as Json);
			}
		});
	}
	private onMessage(message: Json): void {
		if (typeof message.method !== 'string') {
			const reply = this.replies.get(message.id as number);
			this.replies.delete(message.id as number);
			reply?.(message.error !== undefined ? { error: message.error } : message.result);
			return;
		}
		const params = message.params as Json | undefined;
		this.received.push({ method: message.method, params });
		if (message.id === undefined) {
			return;
		}
		const id = message.id;
		if (message.method === 'thread/resume' && this.failResume) {
			this.write({ id, error: { code: -32600, message: 'no rollout found' } });
			return;
		}
		const result = message.method === 'thread/start' ? { thread: { id: 'thread-1', path: '/home/example/.codex/sessions/rollout-thread-1.jsonl' } }
			: message.method === 'thread/resume' ? { thread: { id: params?.threadId, path: `/home/example/.codex/sessions/rollout-${String(params?.threadId)}.jsonl` } }
				: message.method === 'turn/start' ? { turn: { id: `turn-${++this.turns}` } }
					: {};
		this.write({ id, result });
		if (message.method === 'turn/start') {
			this.notify('turn/started', { turn: { id: `turn-${this.turns}` } });
		} else if (message.method === 'turn/interrupt') {
			this.notify('turn/completed', { turn: { id: params?.turnId, status: 'interrupted' } });
		}
	}
	notify(method: string, params: Json): void {
		this.write({ method, params });
	}
	/** サーバーからの要求を送り、答えを待つ。 */
	request(id: number | string, method: string, params: Json): Promise<unknown> {
		return new Promise(resolve => {
			this.replies.set(id, resolve);
			this.write({ id, method, params });
		});
	}
	private write(message: Json): void {
		this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
	}
	kill(signal: NodeJS.Signals): boolean {
		this.signals.push(signal);
		if (signal === 'SIGTERM' && this.ignoreTerm) {
			return true;
		}
		this.end(null, signal);
		return true;
	}
	end(code: number | null, signal: NodeJS.Signals | null): void {
		if (this.exitCode !== null || this.signalCode !== null) {
			return;
		}
		this.killed = signal !== null;
		this.exitCode = code ?? (signal !== null ? -1 : 0);
		this.signalCode = signal;
		setImmediate(() => this.emit('exit', code, signal));
	}
}

suite('Paradis bot structured Codex chats', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string;

	setup(async () => {
		root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'paradis-bot-structured-codex-')));
	});

	teardown(async () => {
		await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	});

	let harnesses = 0;
	async function harness(disposables: DisposableStore, options: { readonly ignoreTerm?: boolean; readonly structured?: boolean; readonly permissionId?: string; readonly failResume?: boolean; readonly exitAtStart?: string; readonly launchHome?: string; readonly structuredDefault?: { value: string } } = {}) {
		const clock = { now: 1_000 };
		const settings = { enabled: true };
		const dir = join(root, `h${++harnesses}`);
		const panes = disposables.add(new ParadisStructuredAgentPanes(100, () => false, undefined, async pid => `start-${pid}`, () => clock.now));
		const requests = new ParadisStructuredAgentRequests();
		const published: IParadisStructuredAgentSession[] = [];
		disposables.add(requests.onDidPublishSession(session => published.push(session)));
		const humanAsk = disposables.add(new ParadisHumanAskService(new ParadisHumanAskLedger(() => clock.now)));
		const consentFile = { state: EMPTY_PARADIS_BOT_STRUCTURED_CONSENT_STATE as IParadisBotStructuredConsentState, async read() { return { state: this.state }; }, async write(state: IParadisBotStructuredConsentState) { this.state = state; } };
		const hooks = disposables.add(new Emitter<{ token: string; event: string; sessionId?: string }>());
		let ids = 0;
		const service = disposables.add(new ParadisBotsService(createParadisBotsFile(join(dir, 'data')), createParadisBotItemsFile(join(dir, 'data')), humanAsk, new NullLogService(), {
			now: () => clock.now, uuid: () => `id${++ids}`, enabled: () => settings.enabled, structuredPanes: panes, hookEvents: hooks.event, homes: new ParadisBotHomes(join(dir, 'bots')),
			structuredChatAvailable: () => true,
			structuredConsentFile: consentFile,
			...(options.structuredDefault !== undefined ? { structuredChatDefault: () => options.structuredDefault?.value } : {}),
			agentTemplate: id => ({ id, label: id, command: 'codex {prompt}', models: [{ id: 'gpt', label: 'gpt', flag: '--model gpt-5.5', efforts: ['high'] }], efforts: [{ id: 'high', flag: '-c model_reasoning_effort=high' }], permissions: [{ id: 'default', label: 'default', flag: '' }, { id: 'full-auto', label: 'full-auto', flag: '--sandbox workspace-write --ask-for-approval on-request' }, { id: 'bypass', label: 'bypass', flag: '--dangerously-bypass-approvals-and-sandbox' }] }),
		}));
		await service.ready;
		const created = await service.createBot({ name: '会話係', agent: 'codex', modelId: 'gpt', effortId: 'high', ...(options.permissionId !== undefined ? { permissionId: options.permissionId } : {}) });
		assert.ok(created.ok);
		const botId = created.value.id;
		if (options.structured !== false) {
			// 利用者が Bot の設定のスイッチで確かめて入れたのと同じ（同意の記録と欄）
			assert.ok(await service.grantStructuredChatBotConsent(botId));
			assert.ok((await service.updateBot(botId, { structuredChat: true })).ok);
		}
		const children: FakeAppServer[] = [];
		const spawned: { readonly command: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv; readonly cwd: string | undefined }[] = [];
		const groupSignals: string[] = [];
		const chats = disposables.add(new ParadisBotStructuredChats(service, {
			sessionDeps: {
				loadSdk: async () => { throw new Error('the Codex chat does not use the Agent SDK'); },
				spawn: (command, args, spawnOptions) => {
					const child = new FakeAppServer(600 + children.length, options.ignoreTerm, options.failResume);
					children.push(child);
					spawned.push({ command, args, env: spawnOptions.env, cwd: spawnOptions.cwd });
					if (options.exitAtStart !== undefined) {
						const reason = options.exitAtStart;
						setImmediate(() => { child.stderr.write(reason); child.end(1, null); });
					}
					return child as unknown as IParadisStructuredClaudeChild;
				},
				readStartKey: async pid => `start-${pid}`,
				killGroup: (pid, signal) => {
					groupSignals.push(`${pid}:${signal}`);
					children.find(child => child.pid === pid)?.kill(signal);
				},
			},
			shellEnv: async () => ({ PATH: '/usr/bin', HOME: '/home/example', CODEX_HOME: '/home/example/.codex', OTHER: 'kept', PARA_CODE_TERMINAL_PANE_ID: 'pane-of-someone-else', PARA_CODE_VOICE_TOKEN: 'voice', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '1', PARADIS_PTY_DAEMON_SOCKET: '/sock', CODEX_THREAD_ID: 'other-thread' }),
			findCodex: async () => '/opt/example/bin/codex',
			findClaude: async () => '/opt/example/bin/claude',
			codexConfigValues: async () => ['mcp_servers.para-browser.tools.bot_item_list.approval_mode=approve'],
			codexLaunchHome: async () => options.launchHome,
			requests,
			idleMs: 30 * 60_000,
			startupGraceMs: 20,
			idleCheckMs: 60 * 60_000,
			now: () => clock.now,
		}, new NullLogService()));
		return { clock, settings, panes, requests, published, service, botId, children, spawned, groupSignals, chats, consentFile, dir, humanAsk };
	}

	const flush = async () => {
		for (let i = 0; i < 5; i++) {
			await new Promise(resolve => setImmediate(resolve));
		}
	};
	const methods = (child: FakeAppServer) => child.received.map(message => message.method);
	const remembered = (service: ParadisBotsService, botId: string) => {
		const session = service.chatSessionOf(botId);
		return session !== undefined ? { agent: session.agent, sessionId: session.sessionId } : undefined;
	};

	test('起動: 選んだ Codex の Bot だけを、利用者の codex の app-server・身元のトークン・ターミナルと同じ -c の設定で起こし、PID と起動時刻を照合の表に載せる。権限は Bot の設定を写すだけ', async () => {
		const disposables = store.add(new DisposableStore());
		const off = await harness(disposables, { structured: false });
		const refused = await off.chats.start(off.botId);
		const h = await harness(disposables);
		const started = await h.chats.start(h.botId, 'こんにちは');
		await flush();
		const env = h.spawned[0].env;
		const token = env[PARADIS_PANE_TOKEN_ENV_VAR] ?? '';
		const threadStart = h.children[0].received.find(message => message.method === 'thread/start')?.params;
		const bypass = await harness(disposables, { permissionId: 'bypass' });
		await bypass.chats.start(bypass.botId);
		// Para Code で選んだ Codex のアカウントのホームで起こす（ターミナルの経路と同じ）
		const account = await harness(disposables, { launchHome: '/home/example/.codex-2' });
		await account.chats.start(account.botId);
		assert.deepStrictEqual({
			refused,
			started,
			spawned: { command: h.spawned[0].command, args: h.spawned[0].args, cwd: String(h.spawned[0].cwd).endsWith('/bots/bot') },
			accountHome: account.spawned[0].env.CODEX_HOME,
			env: { token: /^structured-/.test(token), dropped: ['PARA_CODE_VOICE_TOKEN', 'ELECTRON_RUN_AS_NODE', 'VSCODE_PID', 'PARADIS_PTY_DAEMON_SOCKET', 'CODEX_THREAD_ID'].filter(key => env[key] !== undefined), codexHome: env.CODEX_HOME, other: env.OTHER },
			methods: methods(h.children[0]),
			threadStart: { model: threadStart?.model, config: threadStart?.config, approvalPolicy: threadStart?.approvalPolicy, sandbox: threadStart?.sandbox, approvalsReviewer: threadStart?.approvalsReviewer },
			bypass: (({ approvalPolicy, sandbox, approvalsReviewer }) => ({ approvalPolicy, sandbox, approvalsReviewer }))(bypass.children[0].received.find(message => message.method === 'thread/start')?.params ?? {}),
			turn: h.children[0].received.find(message => message.method === 'turn/start')?.params,
			identity: { bot: h.service.restrictedBotIdOfPane(token), shells: h.panes.shells(), verified: (await h.panes.verifiedShellOf(token))?.shellPid },
			published: h.published.map(session => ({ agent: session.agent, sessionId: session.sessionId, transcriptPath: session.transcriptPath })),
			remembered: remembered(h.service, h.botId),
			working: h.chats.busyOf(h.botId),
		}, {
			refused: { ok: false, reason: 'not_selected' },
			started: { ok: true },
			spawned: { command: '/opt/example/bin/codex', args: ['-c', 'mcp_servers.para-browser.tools.bot_item_list.approval_mode=approve', 'app-server'], cwd: true },
			accountHome: '/home/example/.codex-2',
			env: { token: true, dropped: [], codexHome: '/home/example/.codex', other: 'kept' },
			methods: ['initialize', 'initialized', 'thread/start', 'turn/start'],
			threadStart: { model: 'gpt-5.5', config: { model_reasoning_effort: 'high' }, approvalPolicy: undefined, sandbox: undefined, approvalsReviewer: 'user' },
			bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access', approvalsReviewer: undefined },
			turn: { threadId: 'thread-1', input: [{ type: 'text', text: 'こんにちは', text_elements: [] }] },
			identity: { bot: h.botId, shells: [{ token, shellPid: 600 }], verified: 600 },
			published: [{ agent: 'codex', sessionId: 'thread-1', transcriptPath: '/home/example/.codex/sessions/rollout-thread-1.jsonl' }],
			remembered: { agent: 'codex', sessionId: 'thread-1' },
			working: { pending: 0, working: true },
		});
		await h.chats.stop(h.botId);
		await bypass.chats.stop(bypass.botId);
		await account.chats.stop(account.botId);
	});

	test('許可の往復: コマンド・ファイルの変更・質問・MCP の道具の承認はカードの帳簿へ載り、答えの口から返る。権限の追加・入力フォーム・知らない要求は勝手に許可せずその場で断る', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		await flush();
		const server = h.children[0];
		const token = h.spawned[0].env[PARADIS_PANE_TOKEN_ENV_VAR] ?? '';
		const command = server.request(10, 'item/commandExecution/requestApproval', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-cmd', command: 'npm test', cwd: '/work', reason: 'テストを走らせる' });
		const file = server.request(11, 'item/fileChange/requestApproval', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-file', reason: '設定を直す' });
		const question = server.request(12, 'item/tool/requestUserInput', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-q', questions: [{ id: 'scope', header: '範囲', question: 'どこまで直しますか?', options: [{ label: 'この不具合だけ', description: '' }, { label: 'まとめて', description: '' }] }] });
		const mcp = server.request(13, 'mcpServer/elicitation/request', { threadId: 'thread-1', serverName: 'github', message: 'run?', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'create_issue', tool_params: { title: 'x' }, persist: ['session', 'always'] } });
		const permissions = server.request(14, 'item/permissions/requestApproval', { threadId: 'thread-1', itemId: 'item-perm', permissions: { network: true } });
		const form = server.request(15, 'mcpServer/elicitation/request', { threadId: 'thread-1', serverName: 'github', message: 'your token?', requestedSchema: {} });
		const unknown = server.request(16, 'account/chatgptAuthTokens/refresh', {});
		const secret = server.request(17, 'item/tool/requestUserInput', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-secret', questions: [{ id: 'key', header: 'キー', question: 'API キーは?', isSecret: true, options: null }] });
		const bare = server.request(19, 'mcpServer/elicitation/request', { threadId: 'thread-1', serverName: 'github', message: 'run?', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'delete_repo' } });
		const root = server.request(18, 'item/fileChange/requestApproval', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-root', reason: '外へ書く', grantRoot: '/etc' });
		await flush();
		const cards = h.requests.pending(token).map(request => ({ kind: request.kind, toolName: request.toolName, input: request.input, toolUseId: request.toolUseId, canAllowForSession: request.canAllowForSession }));
		const ids = h.chats.requestsOf(h.botId).map(request => request.id);
		const answered = [
			h.requests.answer(token, 'item-cmd', 'always'),
			h.requests.answer(token, 'item-file', 'no'),
			h.chats.answerQuestion(h.botId, ids[2], { 'どこまで直しますか?': 'この不具合だけ' }, token),
			h.requests.answer(token, 'item-unknown', 'yes'),
		];
		// MCP の道具の承認は itemId を持たないので、要求の番号から引いた道具の id で答える
		const mcpCard = h.requests.pending(token).find(request => request.toolName === 'mcp__github__create_issue');
		answered.push(mcpCard !== undefined && h.requests.answer(token, mcpCard.toolUseId, 'always'));
		// 書き込める根を足す求めには「この会話の間は許可」を出さない
		answered.push(h.requests.answer(token, 'item-root', 'always'), h.requests.answer(token, 'item-root', 'no'));
		const bareCard = h.requests.pending(token).find(request => request.toolName === 'mcp__github__delete_repo');
		answered.push(bareCard !== undefined && h.requests.answer(token, bareCard.toolUseId, 'no'));
		assert.deepStrictEqual({
			cards,
			answered,
			replies: await Promise.all([command, file, question, mcp, permissions, form, unknown, secret, bare, root]),
			left: h.requests.pending(token).length,
		}, {
			cards: [
				{ kind: 'approval', toolName: 'Bash', input: { command: 'npm test', cwd: '/work', description: 'テストを走らせる' }, toolUseId: 'item-cmd', canAllowForSession: true },
				{ kind: 'approval', toolName: 'apply_patch', input: { description: '設定を直す' }, toolUseId: 'item-file', canAllowForSession: true },
				{ kind: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: 'どこまで直しますか?', header: '範囲', options: [{ label: 'この不具合だけ', description: '' }, { label: 'まとめて', description: '' }], multiSelect: false }] }, toolUseId: 'item-q', canAllowForSession: false },
				{ kind: 'approval', toolName: 'mcp__github__create_issue', input: { title: 'x' }, toolUseId: 'mcpServer/elicitation/request:13', canAllowForSession: true },
				// 引数が届かない求めは、引数の無い `{}` と分ける
				{ kind: 'approval', toolName: 'mcp__github__delete_repo', input: undefined, toolUseId: 'mcpServer/elicitation/request:19', canAllowForSession: false },
				{ kind: 'approval', toolName: 'apply_patch', input: { description: '外へ書く', grantRoot: '/etc' }, toolUseId: 'item-root', canAllowForSession: false },
			],
			answered: [true, true, true, false, true, false, true, true],
			replies: [
				{ decision: 'acceptForSession' },
				{ decision: 'decline' },
				{ answers: { scope: { answers: ['この不具合だけ'] } } },
				{ action: 'accept', content: null, _meta: { persist: 'session' } },
				{ permissions: {}, scope: 'turn', strictAutoReview: true },
				{ action: 'decline', content: null, _meta: null },
				{ error: { code: -32001, message: 'Para Code does not handle account/chatgptAuthTokens/refresh.' } },
				{ error: { code: -32001, message: 'Para Code cannot take a secret answer in the chat. Ask the user to answer in the terminal.' } },
				{ action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'user' } },
				{ decision: 'decline' },
			],
			left: 0,
		});
		await h.chats.stop(h.botId);
	});

	test('切り替え: ターミナルへ移すと待っている許可は拒否で返し、作業中の回を止め、プロセスグループごと止めてから移せると返す。次は同じ thread を続け、続けられなければ新しい thread にする', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId, '直して');
		await flush();
		const server = h.children[0];
		const waiting = server.request(20, 'item/commandExecution/requestApproval', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-cmd', command: 'rm -rf build' });
		await flush();
		const busy = h.chats.busyOf(h.botId);
		const moved = await h.chats.moveToTerminal(h.botId);
		const resumed = await h.chats.start(h.botId);
		await flush();
		const resumeParams = h.children[1].received.find(message => message.method === 'thread/resume')?.params;
		await h.chats.stop(h.botId);
		const fresh = await harness(disposables, { failResume: true });
		fresh.service.noteStructuredChatSession(fresh.botId, 'thread-gone');
		await fresh.chats.start(fresh.botId);
		await flush();
		assert.deepStrictEqual({
			busy,
			reply: await waiting,
			afterMove: methods(server).slice(-1),
			groupSignals: h.groupSignals.slice(0, 1),
			moved,
			open: [h.chats.isOpen(fresh.botId), fresh.chats.isOpen(fresh.botId)],
			remembered: remembered(h.service, h.botId),
			resumed,
			resumeParams: { threadId: resumeParams?.threadId, model: resumeParams?.model, approvalsReviewer: resumeParams?.approvalsReviewer },
			freshMethods: methods(fresh.children[0]),
			freshRemembered: remembered(fresh.service, fresh.botId),
		}, {
			busy: { pending: 1, working: true },
			reply: { decision: 'decline' },
			afterMove: ['turn/interrupt'],
			groupSignals: ['600:SIGTERM'],
			moved: true,
			open: [false, true],
			remembered: { agent: 'codex', sessionId: 'thread-1' },
			resumed: { ok: true },
			resumeParams: { threadId: 'thread-1', model: undefined, approvalsReviewer: 'user' },
			freshMethods: ['initialize', 'initialized', 'thread/resume', 'thread/start'],
			freshRemembered: { agent: 'codex', sessionId: 'thread-1' },
		});
		await fresh.chats.stop(fresh.botId);
	});

	test('終了と片付け・制限: app-server が落ちたらその場で身元・Bot の制限・待っている要求が外れ、ターミナルで開き直す理由を返す。起こしてすぐ終わったら起こせなかったとする', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		await flush();
		const token = h.spawned[0].env[PARADIS_PANE_TOKEN_ENV_VAR] ?? '';
		void h.children[0].request(30, 'item/commandExecution/requestApproval', { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-cmd', command: 'npm test' });
		await flush();
		const ide = paradisBotIdeActionRefusal(h.service);
		const before = [h.panes.has(token), (await ide(token, 'launch_agent')) !== undefined, h.requests.pending(token).length];
		h.children[0].end(1, null);
		await flush();
		const crashed = [h.panes.has(token), h.panes.hasPid(600), (await ide(token, 'launch_agent')) !== undefined, h.requests.pending(token).length, h.chats.isOpen(h.botId), h.chats.takeFallback(h.botId), h.groupSignals];
		const early = await harness(disposables, { exitAtStart: 'Not logged in' });
		const refused = await early.chats.start(early.botId);
		await flush();
		assert.deepStrictEqual({ before, crashed, refused, earlyShells: early.panes.shells() }, {
			before: [true, true, 1],
			crashed: [false, false, false, 0, false, 'crashed', ['600:SIGTERM']],
			refused: { ok: false, reason: 'failed' },
			earlyShells: [],
		});
	});

	test('認証が通らない（turn の失敗・error の知らせがログインの文言）なら会話を止め、ターミナルで開き直す理由を signIn にする', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId, 'こんにちは');
		await flush();
		h.children[0].notify('turn/completed', { turn: { id: 'turn-1', status: 'failed', error: { message: 'Please sign in again' } } });
		await flush();
		assert.deepStrictEqual({ open: h.chats.isOpen(h.botId), fallback: h.chats.takeFallback(h.botId) }, { open: false, fallback: 'signIn' });
	});

	test('権限は Bot の設定（Codex の雛形の id）を写すだけ。モデル・effort はターミナルと同じ雛形の解決から取り出す。thread の応えは入れ子・平らのどちらも読む', () => {
		assert.deepStrictEqual({
			policies: ['bypass', 'full-auto', 'default', 'skip-permissions', undefined].map(paradisStructuredCodexPolicy),
			flags: [
				paradisStructuredCodexModelOptions({ model: '--model gpt-5.5', effort: '-c model_reasoning_effort=xhigh' }),
				paradisStructuredCodexModelOptions({ model: '-m o3', effort: '' }),
				paradisStructuredCodexModelOptions({ model: '--model "quoted model"', effort: '--effort high' }),
			],
			threads: [paradisCodexThreadOf({ thread: { id: 't', path: '/p' } }), paradisCodexThreadOf({ threadId: 't2' }), paradisCodexThreadOf({})],
		}, {
			policies: [{ approvalPolicy: 'never', sandbox: 'danger-full-access' }, { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' }, { approvalsReviewer: 'user' }, { approvalsReviewer: 'user' }, { approvalsReviewer: 'user' }],
			flags: [{ model: 'gpt-5.5', effort: 'xhigh' }, { model: 'o3' }, {}],
			threads: [{ id: 't', path: '/p' }, { id: 't2', path: undefined }, undefined],
		});
	});

	test('止めるときは app-server のプロセスグループごと止める: app-server が起こしたコマンド（孫）も残らない（実物のプロセス）', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const marker = join(root, 'grandchild.pid');
		const script = join(root, 'fake-app-server.js');
		// 偽の app-server: 孫（長く動くコマンド）を起こし、初期化と thread/start に答える
		await fs.writeFile(script, [
			`const { spawn } = require('child_process'); const fs = require('fs');`,
			`const grandchild = spawn('/bin/sleep', ['300'], { stdio: 'ignore' }); fs.writeFileSync(${JSON.stringify(marker)}, String(grandchild.pid));`,
			`let buffer = ''; process.stdin.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\\n')) >= 0) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);`,
			`  if (m.id === undefined) { continue; } const result = m.method === 'thread/start' ? { thread: { id: 'real-thread' } } : {}; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); } });`,
		].join('\n'));
		const identity = { env: () => ({ PARA_CODE_TERMINAL_PANE_ID: 'structured-codex-group-test' }), attach: () => true, recordStart: () => { }, dispose: () => { } };
		const session = await ParadisStructuredCodexSession.open({ executable: process.execPath, cwd: root, env: { PATH: '/usr/bin:/bin' } }, identity, {
			spawn: () => spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin' } }) as unknown as IParadisStructuredClaudeChild,
			readStartKey: async () => undefined,
			killGroup: (pid, signal) => process.kill(-pid, signal),
		});
		let grandchild = 0;
		for (let i = 0; i < 100 && grandchild === 0; i++) {
			await new Promise(resolve => setTimeout(resolve, 20));
			grandchild = Number(await fs.readFile(marker, 'utf8').catch(() => '0'));
		}
		const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
		const before = alive(grandchild);
		await session.close();
		await new Promise(resolve => setTimeout(resolve, 200));
		assert.deepStrictEqual({ started: grandchild > 0, before, after: alive(grandchild) }, { started: true, before: true, after: false });
	});
	test('既定の切り替え（6 本目）: 既定オフでは何も変わらない。設定の値と同意の記録の両方が含むエージェントの、欄の無い Bot だけを構造化する。Bot ごとの欄が優先し、切ったときは既定を打ち消すときだけ false を書く', async () => {
		const disposables = store.add(new DisposableStore());
		const setting = { value: 'off' };
		const h = await harness(disposables, { structured: false, structuredDefault: setting });
		const view = () => {
			const bot = h.service.getSnapshot().bots.find(candidate => candidate.id === h.botId);
			return { on: bot?.structuredChat === true, followsDefault: bot?.structuredChatFollowsDefault === true, field: h.service.getBot(h.botId)?.structuredChat, selected: h.chats.selected(h.botId) };
		};
		const off = view();
		setting.value = 'both';
		// 同意が無い（前面の窓が無いときに変わった・起動する前に書かれた・確かめの途中で窓を閉じた・確かめの途中で広げた）間は使わない
		const noConsent = view();
		const wokeWithoutConsent = await h.chats.start(h.botId);
		// 確かめで Claude Code だけ承認した（Codex の Bot はまだ使わない）
		assert.ok(await h.service.grantStructuredChatConsent(['claude']));
		const claudeOnly = view();
		assert.ok(await h.service.grantStructuredChatConsent(['codex', 'unknown']));
		const both = view();
		const started = await h.chats.start(h.botId);
		await flush();
		await h.chats.stop(h.botId);
		// 既定がオンの間に、この Bot だけ切る（false を書く）
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: false })).ok);
		const explicitOff = view();
		// 既定をオフに戻すと、要らなくなった false を片付ける（#1300 のレビュー LOW-1）
		setting.value = 'off';
		await h.service.tidyStructuredChatFields();
		const tidied = view();
		assert.ok(await h.service.grantStructuredChatBotConsent(h.botId));
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		const explicitOn = view();
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: false })).ok);
		const cleared = view();
		assert.deepStrictEqual({ off, noConsent, wokeWithoutConsent, claudeOnly, both, consent: h.service.structuredChatConsent(), started, explicitOff, tidied, explicitOn, cleared }, {
			off: { on: false, followsDefault: true, field: undefined, selected: false },
			noConsent: { on: false, followsDefault: true, field: undefined, selected: false },
			wokeWithoutConsent: { ok: false, reason: 'not_selected' },
			claudeOnly: { on: false, followsDefault: true, field: undefined, selected: false },
			both: { on: true, followsDefault: true, field: undefined, selected: true },
			consent: ['claude', 'codex'],
			started: { ok: true },
			explicitOff: { on: false, followsDefault: false, field: false, selected: false },
			tidied: { on: false, followsDefault: true, field: undefined, selected: false },
			explicitOn: { on: true, followsDefault: false, field: true, selected: true },
			cleared: { on: false, followsDefault: true, field: undefined, selected: false },
		});
	});

	test('Bot ごとの欄（structuredChat: true）だけが書かれていて同意の記録が無ければ構造化しない（台帳を直に書いた・同意の前の版で入れた）', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables, { structured: false });
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		const withoutConsent = [h.chats.selected(h.botId), h.service.getSnapshot().bots[0].structuredChat === true, await h.chats.start(h.botId)];
		// 全体の既定への同意では、Bot ごとの欄は効かない
		assert.ok(await h.service.grantStructuredChatConsent(['codex']));
		const withDefaultConsent = h.chats.selected(h.botId);
		assert.ok(await h.service.grantStructuredChatBotConsent(h.botId));
		const withConsent = [withDefaultConsent, h.chats.selected(h.botId), h.service.getSnapshot().bots[0].structuredChat === true];
		assert.deepStrictEqual({ withoutConsent, withConsent }, {
			withoutConsent: [false, false, { ok: false, reason: 'not_selected' }],
			withConsent: [false, true, true],
		});
	});

	test('同意は全体の既定と Bot ごとに分けて持ち、取り消せる: Bot を 1 つ承認しても既定には効かず確かめが残る。既定を狭めると全体の既定への同意が外れ、広げ直すと確かめが出る。Bot のスイッチを切る・Bot を消すとその Bot の同意が外れる', async () => {
		const disposables = store.add(new DisposableStore());
		const setting = { value: 'off' };
		const h = await harness(disposables, { structured: false, structuredDefault: setting });
		const other = await h.service.createBot({ name: '別の係', agent: 'codex' });
		assert.ok(other.ok);
		const otherId = other.value.id;
		// 1 つの Bot だけスイッチで承認した後、外から既定が書かれた
		assert.ok(await h.service.grantStructuredChatBotConsent(h.botId));
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		setting.value = 'codex';
		const afterExternalDefault = { missing: paradisBotStructuredConsentMissing('codex', h.service.structuredChatConsent()), switched: h.chats.selected(h.botId), other: h.chats.selected(otherId) };
		// 既定を承認した後に狭め、広げ直す
		assert.ok(await h.service.grantStructuredChatConsent(['codex']));
		const approved = h.chats.selected(otherId);
		setting.value = 'off';
		await h.service.reconcileStructuredChatConsent();
		setting.value = 'codex';
		const rewidened = { missing: paradisBotStructuredConsentMissing('codex', h.service.structuredChatConsent()), other: h.chats.selected(otherId) };
		// スイッチを切ると、その Bot の同意が外れる（入れ直すにはまた確かめが要る）
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: false })).ok);
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		await flush();
		const switchedBackOn = h.chats.selected(h.botId);
		// Bot を消すと、その Bot の同意が外れる
		assert.ok(await h.service.grantStructuredChatBotConsent(otherId));
		assert.ok((await h.service.updateBot(otherId, { structuredChat: true })).ok);
		assert.ok((await h.service.removeBot(otherId)).ok);
		await flush();
		const consentFile = h.consentFile.state;
		assert.deepStrictEqual({ afterExternalDefault, approved, rewidened, switchedBackOn, consentFile }, {
			afterExternalDefault: { missing: ['codex'], switched: true, other: false },
			approved: true,
			rewidened: { missing: ['codex'], other: false },
			switchedBackOn: false,
			consentFile: { version: 1, defaultAgents: [], bots: [] },
		});
	});

	test('同意を外す記録を書けなくても手元では外したまま使わない。古い記録のまま起動し直しても、付け合わせで記録を揃える（#1300 のレビュー LOW-1）', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		const before = h.chats.selected(h.botId);
		const write = h.consentFile.write;
		h.consentFile.write = async () => { throw new Error('disk full'); };
		// スイッチを入れていた Bot のエージェントを変えた（同意の取り消しを書けない）
		assert.ok((await h.service.updateBot(h.botId, { agent: 'claude' })).ok);
		await flush();
		const afterChange = { selected: h.chats.selected(h.botId), field: h.service.getBot(h.botId)?.structuredChat, file: h.consentFile.state.bots };
		// 欄だけを外から true に戻しても、手元の同意は外れたまま
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		await flush();
		const fieldBackOn = h.chats.selected(h.botId);
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: null })).ok);
		await flush();
		// 書けないまま閉じ、古い記録（この Bot の同意が残っている）で起動し直す
		h.consentFile.write = write;
		const restarted = disposables.add(new ParadisBotsService(createParadisBotsFile(join(h.dir, 'data')), createParadisBotItemsFile(join(h.dir, 'data')), h.humanAsk, new NullLogService(), {
			now: () => h.clock.now, enabled: () => true, homes: new ParadisBotHomes(join(h.dir, 'bots')), structuredChatAvailable: () => true, structuredConsentFile: h.consentFile,
		}));
		await restarted.ready;
		const staleOnDisk = [...h.consentFile.state.bots];
		await restarted.reconcileStructuredChatConsent({ startup: true });
		assert.deepStrictEqual({ before, afterChange, fieldBackOn, staleOnDisk, reconciled: h.consentFile.state.bots }, {
			before: true,
			afterChange: { selected: false, field: undefined, file: [h.botId] },
			fieldBackOn: false,
			staleOnDisk: [h.botId],
			reconciled: [],
		});
	});

	test('承認を書いている最中にスイッチを切っても、書き終わった承認が残らない', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables, { structured: false });
		const write = h.consentFile.write;
		let release!: () => void;
		const held = new Promise<void>(resolve => { release = resolve; });
		h.consentFile.write = async function (this: typeof h.consentFile, state: IParadisBotStructuredConsentState) { await held; return write.call(this, state); };
		const granting = h.service.grantStructuredChatBotConsent(h.botId);
		await flush();
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: false })).ok);
		release();
		await granting;
		await flush();
		assert.ok((await h.service.updateBot(h.botId, { structuredChat: true })).ok);
		assert.deepStrictEqual({ selected: h.chats.selected(h.botId), file: h.consentFile.state.bots }, { selected: false, file: [] });
	});

	test('既定の値の読み方と、Bot ごとの欄・既定から決める値', () => {
		const claude = { agent: 'claude' }, codex = { agent: 'codex' }, other = { agent: 'opencode' };
		assert.deepStrictEqual({
			read: ['off', 'claude', 'codex', 'both', 'all', undefined, 1].map(paradisBotStructuredChatDefault),
			on: [
				paradisBotStructuredChatOn(claude, 'off'), paradisBotStructuredChatOn(claude, 'claude'), paradisBotStructuredChatOn(codex, 'claude'), paradisBotStructuredChatOn(codex, 'both'),
				paradisBotStructuredChatOn({ ...claude, structuredChat: false }, 'both'), paradisBotStructuredChatOn({ ...codex, structuredChat: true }, 'off'), paradisBotStructuredChatOn({ ...other, structuredChat: true }, 'both'),
			],
		}, {
			read: ['off', 'claude', 'codex', 'both', 'off', 'off', 'off'],
			on: [false, true, false, true, false, true, false],
		});
	});

	test('止める役は、別のプロセスグループに入った子孫も起動時刻ごと覚えて止める。子が終わった後も、同じプロセスのままのものだけへ送る（#1298 のレビュー M3）', () => {
		const rows = (lines: string) => paradisParseProcessRows(lines);
		let table = rows([
			'  100     1 Tue Dec  1 07:00:00 2026',
			'  200   100 Tue Dec  1 07:00:01 2026',
			'  300   200 Tue Dec  1 07:00:02 2026',
			'  400     1 Tue Dec  1 07:00:03 2026',
		].join('\n'));
		const sent: string[] = [];
		const killer = new ParadisProcessTreeKiller({ list: () => table, signal: (pid, signal) => { sent.push(`${pid}:${signal}`); } });
		killer.kill(100, 'SIGTERM');
		const whileAlive = [...sent];
		// 子（100）が終わり、孫（300）は init の子になった。200 は終わって、別のプロセスが同じ番号で起きた
		table = rows([
			'  300     1 Tue Dec  1 07:00:02 2026',
			'  200     1 Tue Dec  1 07:05:00 2026',
			'  400     1 Tue Dec  1 07:00:03 2026',
		].join('\n'));
		sent.length = 0;
		killer.kill(100, 'SIGKILL');
		assert.deepStrictEqual({ descendants: paradisDescendantsOf(rows('1 0 a\n2 1 b\n3 2 c\n4 9 d'), 1).map(row => row.pid), whileAlive, afterExit: sent }, {
			descendants: [2, 3],
			whileAlive: ['-100:SIGTERM', '200:SIGTERM', '300:SIGTERM'],
			afterExit: ['-100:SIGKILL', '300:SIGKILL'],
		});
	});

	test('止めると、app-server が別のプロセスグループで起こしたコマンドも残らない（実物のプロセス・実物の ps）', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const marker = join(root, 'detached-grandchild.pid');
		const script = join(root, 'fake-app-server-detached.js');
		// 偽の app-server: 孫を別のプロセスグループ（detached）で起こし、初期化と thread/start に答える
		await fs.writeFile(script, [
			`const { spawn } = require('child_process'); const fs = require('fs');`,
			`const grandchild = spawn('/bin/sleep', ['300'], { stdio: 'ignore', detached: true }); fs.writeFileSync(${JSON.stringify(marker)}, String(grandchild.pid));`,
			`let buffer = ''; process.stdin.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\\n')) >= 0) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);`,
			`  if (m.id === undefined) { continue; } const result = m.method === 'thread/start' ? { thread: { id: 'real-thread' } } : {}; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); } });`,
		].join('\n'));
		const killer = new ParadisProcessTreeKiller({ list: paradisListProcesses, signal: (pid, signal) => process.kill(pid, signal) });
		const identity = { env: () => ({ PARA_CODE_TERMINAL_PANE_ID: 'structured-codex-tree-test' }), attach: () => true, recordStart: () => { }, dispose: () => { } };
		const session = await ParadisStructuredCodexSession.open({ executable: process.execPath, cwd: root, env: { PATH: '/usr/bin:/bin' } }, identity, {
			spawn: () => spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], detached: true, env: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin' } }) as unknown as IParadisStructuredClaudeChild,
			readStartKey: async () => undefined,
			killGroup: (pid, signal) => killer.kill(pid, signal),
		}, {}, undefined, 50);
		let grandchild = 0;
		for (let i = 0; i < 100 && grandchild === 0; i++) {
			await new Promise(resolve => setTimeout(resolve, 20));
			grandchild = Number(await fs.readFile(marker, 'utf8').catch(() => '0'));
		}
		const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
		const before = alive(grandchild);
		await session.close();
		await new Promise(resolve => setTimeout(resolve, 300));
		const after = alive(grandchild);
		if (after) {
			process.kill(grandchild, 'SIGKILL');
		}
		assert.deepStrictEqual({ started: grandchild > 0, before, after }, { started: true, before: true, after: false });
	});
});
