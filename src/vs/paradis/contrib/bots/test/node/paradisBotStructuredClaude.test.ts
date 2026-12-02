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
import { ParadisStructuredAgentRequests } from '../../../agentBrowser/node/paradisStructuredAgentRequests.js';
import { ParadisHumanAskLedger } from '../../../humanAsk/common/paradisHumanAskLedger.js';
import { ParadisHumanAskService } from '../../../humanAsk/node/paradisHumanAskChannel.js';
import { paradisBotIdeActionRefusal } from '../../node/paradisBotManageToolProvider.js';
import { ParadisBotHomes } from '../../node/paradisBotHomes.js';
import { ParadisBotPanes, paradisBotPaneTokenHash } from '../../node/paradisBotPanes.js';
import { ParadisStructuredClaudeSession, paradisIsClaudeAuthFailure, paradisStructuredClaudeModelOptions, IParadisClaudePermissionUpdate, IParadisClaudeSpawnOptions, IParadisClaudeUserMessage, IParadisStructuredClaudeChild, IParadisStructuredClaudeSdk, PARADIS_STRUCTURED_CLAUDE_PLAN_DENY, ParadisClaudePermissionResult } from '../../node/paradisBotStructuredClaude.js';
import { ParadisBotStructuredChats } from '../../node/paradisBotStructuredChats.js';
import { ParadisBotsService } from '../../node/paradisBotsService.js';
import { createParadisBotItemsFile, createParadisBotsFile } from '../../node/paradisBotsStore.js';

/** 偽の claude（SDK が起こしたい子プロセス）。kill で exit を出す。 */
class FakeChild extends EventEmitter {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	exitCode: number | null = null;
	signalCode: NodeJS.Signals | null = null;
	killed = false;
	readonly signals: NodeJS.Signals[] = [];
	constructor(readonly pid: number | undefined, private readonly ignoreTerm = false) {
		super();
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

/** 偽の Agent SDK。query() は渡された spawnClaudeCodeProcess で子を起こし、canUseTool を試験から呼べるようにする。 */
class FakeSdk implements IParadisStructuredClaudeSdk {
	options: Record<string, unknown> = {};
	readonly sent: string[] = [];
	interrupted = 0;
	private child: IParadisStructuredClaudeChild | undefined;
	query(params: { readonly prompt: AsyncIterable<IParadisClaudeUserMessage>; readonly options: Record<string, unknown> }) {
		this.options = params.options;
		const spawn = params.options.spawnClaudeCodeProcess as (options: IParadisClaudeSpawnOptions) => IParadisStructuredClaudeChild;
		this.child = spawn({ command: String(params.options.pathToClaudeCodeExecutable), args: ['--output-format', 'stream-json'], cwd: String(params.options.cwd), env: params.options.env as Record<string, string> });
		const child = this.child;
		const sent = this.sent;
		void (async () => {
			for await (const message of params.prompt) {
				sent.push(String(message.message.content));
			}
		})();
		return {
			interrupt: async () => { this.interrupted++; return undefined; },
			async *[Symbol.asyncIterator]() {
				yield { type: 'system', subtype: 'init', session_id: 'session-1' };
				await new Promise(resolve => child.once('exit', resolve));
			},
		};
	}
	/** Claude が道具の許可を求めた。 */
	ask(toolName: string, input: Record<string, unknown>, suggestions: IParadisClaudePermissionUpdate[] = [], toolUseID = `tool-${toolName}`): Promise<ParadisClaudePermissionResult> {
		const canUseTool = this.options.canUseTool as (name: string, input: Record<string, unknown>, options: { signal: AbortSignal; suggestions: IParadisClaudePermissionUpdate[]; toolUseID: string }) => Promise<ParadisClaudePermissionResult>;
		return canUseTool(toolName, input, { signal: new AbortController().signal, suggestions, toolUseID });
	}
}

const LOCAL_RULE: IParadisClaudePermissionUpdate = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' };

suite('Paradis bot structured Claude chats', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: string;

	setup(async () => {
		root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'paradis-bot-structured-')));
	});

	teardown(async () => {
		await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	});

	let harnesses = 0;
	async function harness(disposables: DisposableStore, options: { readonly pid?: number; readonly ignoreTerm?: boolean; readonly structured?: boolean; readonly startKeys?: Map<number, string>; readonly exitAtStart?: string; readonly sdkGate?: Promise<void>; readonly model?: { readonly modelId: string; readonly effortId: string }; readonly paneAlive?: (token: string) => Promise<boolean | undefined> } = {}) {
		const clock = { now: 1_000 };
		const settings = { enabled: true };
		const dir = join(root, `h${++harnesses}`);
		const panes = disposables.add(new ParadisStructuredAgentPanes(100, () => false, undefined, async pid => options.startKeys?.get(pid) ?? `start-${pid}`, () => clock.now));
		const requests = new ParadisStructuredAgentRequests();
		const humanAsk = disposables.add(new ParadisHumanAskService(new ParadisHumanAskLedger(() => clock.now)));
		const hooks = disposables.add(new Emitter<{ token: string; event: string; sessionId?: string }>());
		let ids = 0;
		const service = disposables.add(new ParadisBotsService(createParadisBotsFile(join(dir, 'data')), createParadisBotItemsFile(join(dir, 'data')), humanAsk, new NullLogService(), {
			now: () => clock.now, uuid: () => `id${++ids}`, enabled: () => settings.enabled, structuredPanes: panes, hookEvents: hooks.event, homes: new ParadisBotHomes(join(dir, 'bots')),
			...(options.paneAlive !== undefined ? { paneAlive: options.paneAlive } : {}),
			agentTemplate: id => ({ id, label: id, command: 'claude {prompt}', models: [{ id: 'opus', label: 'opus', flag: '--model opus', efforts: ['high'] }], efforts: [{ id: 'high', flag: '--effort high' }] }),
		}));
		await service.ready;
		const created = await service.createBot({ name: '会話係', agent: 'claude', ...(options.model ?? {}) });
		assert.ok(created.ok);
		const botId = created.value.id;
		if (options.structured !== false) {
			// 利用者が Bot の設定のスイッチで確かめて入れたのと同じ（同意の記録と欄）
			assert.ok(await service.grantStructuredChatConsent(['claude']));
			assert.ok((await service.updateBot(botId, { structuredChat: true })).ok);
		}
		const sdk = new FakeSdk();
		const children: FakeChild[] = [];
		const startKeys: number[] = [];
		const chats = disposables.add(new ParadisBotStructuredChats(service, {
			sessionDeps: {
				loadSdk: async () => {
					await options.sdkGate;
					return sdk;
				},
				spawn: () => {
					const child = new FakeChild(options.pid ?? 500 + children.length, options.ignoreTerm);
					children.push(child);
					if (options.exitAtStart !== undefined) {
						const reason = options.exitAtStart;
						setImmediate(() => { child.stderr.write(reason); child.end(1, null); });
					}
					return child as unknown as IParadisStructuredClaudeChild;
				},
				readStartKey: async pid => { startKeys.push(pid); return options.startKeys?.get(pid) ?? `start-${pid}`; },
			},
			shellEnv: async () => {
				return { PATH: '/usr/bin', HOME: '/home/example', CLAUDE_CODE_PLUGIN_DIRS: '/mods', OTHER: 'kept', PARA_CODE_TERMINAL_PANE_ID: 'pane-of-someone-else', PARA_CODE_VOICE_TOKEN: 'voice', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '1', PARADIS_PTY_DAEMON_SOCKET: '/sock' };
			},
			findClaude: async () => '/opt/example/bin/claude',
			requests,
			idleMs: 30 * 60_000,
			startupGraceMs: 20,
			idleCheckMs: 60 * 60_000,
			now: () => clock.now,
		}, new NullLogService()));
		return { clock, settings, panes, requests, service, botId, sdk, children, startKeys, chats, hooks };
	}

	const flush = () => new Promise(resolve => setImmediate(resolve));

	test('起動: 選んだ Bot だけを、利用者の claude・利用者の設定だけ・身元のトークンで起こし、子の PID と起動時刻を照合の表に載せる', async () => {
		const disposables = store.add(new DisposableStore());
		const off = await harness(disposables, { structured: false });
		const refused = await off.chats.start(off.botId);
		const h = await harness(disposables);
		const started = await h.chats.start(h.botId, 'こんにちは');
		await flush();
		const env = h.sdk.options.env as Record<string, string>;
		const token = env[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.deepStrictEqual({
			refused,
			started,
			options: {
				executable: h.sdk.options.pathToClaudeCodeExecutable, settingSources: h.sdk.options.settingSources, cwd: String(h.sdk.options.cwd).endsWith('/bots/bot'),
				resume: h.sdk.options.resume, permissionMode: h.sdk.options.permissionMode, canUseTool: typeof h.sdk.options.canUseTool,
				appendsInstructions: typeof (h.sdk.options.systemPrompt as { append?: unknown } | undefined)?.append === 'string',
			},
			env: { token: /^structured-/.test(token ?? ''), dropped: ['CLAUDE_CODE_PLUGIN_DIRS', 'PARA_CODE_VOICE_TOKEN', 'ELECTRON_RUN_AS_NODE', 'VSCODE_PID', 'PARADIS_PTY_DAEMON_SOCKET'].filter(key => env[key] !== undefined), other: env.OTHER },
			identity: { bot: h.service.restrictedBotIdOfPane(token), shells: h.panes.shells(), startKeys: h.startKeys, verified: (await h.panes.verifiedShellOf(token))?.shellPid },
			sent: h.sdk.sent,
			open: h.chats.isOpen(h.botId),
		}, {
			refused: { ok: false, reason: 'not_selected' },
			started: { ok: true },
			options: { executable: '/opt/example/bin/claude', settingSources: ['user'], cwd: true, resume: undefined, permissionMode: undefined, canUseTool: 'function', appendsInstructions: true },
			env: { token: true, dropped: [], other: 'kept' },
			identity: { bot: h.botId, shells: [{ token, shellPid: 500 }], startKeys: [500], verified: 500 },
			sent: ['こんにちは'],
			open: true,
		});
		await h.chats.stop(h.botId);
	});

	test('Bot のモデルと effort を、ターミナルの経路と同じ雛形の解決で SDK の options に渡す（#1294 の L2）', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables, { model: { modelId: 'opus', effortId: 'high' } });
		await h.chats.start(h.botId);
		const plain = await harness(disposables, { pid: 600 });
		await plain.chats.start(plain.botId);
		assert.deepStrictEqual([[h.sdk.options.model, h.sdk.options.effort], [plain.sdk.options.model, plain.sdk.options.effort]], [['opus', 'high'], [undefined, undefined]]);
		await h.chats.stop(h.botId);
		await plain.chats.stop(plain.botId);
	});

	test('許可の往復: カードの帳簿へ載り、答えの口から返る。「この会話の間は許可」は保存先を session に書き換える（D6）。計画の確認・質問・知らない id', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		const token = (h.sdk.options.env as Record<string, string>)[PARADIS_PANE_TOKEN_ENV_VAR];
		const added: string[] = [];
		const settled: string[] = [];
		disposables.add(h.requests.onDidAdd(request => added.push(`${request.id} ${request.kind} ${request.toolName} ${request.canAllowForSession}`)));
		disposables.add(h.requests.onDidSettle(({ id }) => settled.push(id)));

		const always = h.sdk.ask('Bash', { command: 'npm test' }, [LOCAL_RULE]);
		const once = h.sdk.ask('Bash', { command: 'ls' }, [LOCAL_RULE]);
		const denied = h.sdk.ask('Write', { file_path: '/tmp/x' });
		const plan = h.sdk.ask('ExitPlanMode', { plan: '1. やる' });
		const question = h.sdk.ask('AskUserQuestion', { questions: [{ question: 'どちら?', options: [{ label: 'A' }] }] });
		const refusals = {
			otherToken: h.requests.answer('pane-other', 'structured:1', 'yes'),
			// カードは道具の呼び出しの id で出すので、その id でも引ける（ほかのトークンからは引けない）
			byToolUseIdOtherToken: h.requests.isPending('pane-other', 'tool-Write'),
			byToolUseId: h.requests.isPending(token, 'tool-Write'),
			unknown: h.requests.answer(token, 'structured:99', 'yes'),
			alwaysWithoutRules: h.requests.answer(token, 'structured:3', 'always'),
			questionViaApproval: h.requests.answer(token, 'structured:5', 'yes'),
			badChoice: h.requests.answer(token, 'structured:1', 'maybe'),
		};
		const answers = [
			h.requests.answer(token, 'structured:1', 'always'),
			h.requests.answer(token, 'structured:2', 'yes'),
			h.requests.answer(token, 'tool-Write', 'no'),
			h.requests.answer(token, 'structured:4', 'no'),
			// 違う会話の身元を添えた答えは渡さない（要求 id は会話ごとに数え直す）
			h.chats.answerQuestion(h.botId, 'structured:5', { 'どちら?': 'B' }, 'structured-other-conversation'),
			h.chats.answerQuestion(h.botId, 'structured:5', { 'どちら?': 'A' }, token),
			h.requests.answer(token, 'structured:1', 'yes'),
		];
		assert.deepStrictEqual({
			added, refusals, answers,
			always: await always, once: await once, denied: await denied, plan: await plan, question: await question,
			settled, pending: h.requests.pending(token).length,
		}, {
			// 質問も帳簿に載る（答えの口からは許可を返せない。答えは質問の口から）
			added: ['structured:1 approval Bash true', 'structured:2 approval Bash true', 'structured:3 approval Write false', 'structured:4 plan ExitPlanMode false', 'structured:5 question AskUserQuestion false'],
			refusals: { otherToken: false, byToolUseIdOtherToken: false, byToolUseId: true, unknown: false, alwaysWithoutRules: false, questionViaApproval: false, badChoice: false },
			answers: [true, true, true, true, false, true, false],
			always: { behavior: 'allow', updatedInput: { command: 'npm test' }, updatedPermissions: [{ ...LOCAL_RULE, destination: 'session' }], toolUseID: 'tool-Bash' },
			once: { behavior: 'allow', updatedInput: { command: 'ls' }, toolUseID: 'tool-Bash' },
			denied: { behavior: 'deny', message: 'User denied this action.', toolUseID: 'tool-Write' },
			plan: { behavior: 'deny', message: PARADIS_STRUCTURED_CLAUDE_PLAN_DENY, toolUseID: 'tool-ExitPlanMode' },
			// 質問の答えは updatedInput.answers だけを変える（許可の決めは返さない）
			question: { behavior: 'allow', updatedInput: { questions: [{ question: 'どちら?', options: [{ label: 'A' }] }], answers: { 'どちら?': 'A' } }, toolUseID: 'tool-AskUserQuestion' },
			settled: ['structured:1', 'structured:2', 'structured:3', 'structured:4', 'structured:5'],
			pending: 0,
		});
		await h.chats.stop(h.botId);
	});

	test('終了と片付け: 子が落ちたらその場で身元・Bot の制限・待っている要求が外れる。止めるときは SIGTERM、終わらなければ SIGKILL', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		const token = (h.sdk.options.env as Record<string, string>)[PARADIS_PANE_TOKEN_ENV_VAR];
		const waiting = h.sdk.ask('Bash', { command: 'rm -rf build' });
		const ide = paradisBotIdeActionRefusal(h.service);
		const before = [h.panes.has(token), (await ide(token, 'launch_agent')) !== undefined, h.requests.pending(token).length];
		h.children[0].end(1, null);
		await flush();
		await flush();
		const crashed = [h.panes.has(token), h.panes.hasPid(500), (await ide(token, 'launch_agent')) !== undefined, h.requests.pending(token).length, h.chats.isOpen(h.botId), await waiting];
		// 子が SIGTERM で終わらない（5 秒後に SIGKILL）
		const stubborn = await harness(disposables, { ignoreTerm: true, pid: 700 });
		await stubborn.chats.start(stubborn.botId);
		const stopping = stubborn.chats.stop(stubborn.botId);
		const signalsAfterTerm = [...stubborn.children[0].signals];
		stubborn.children[0].end(null, 'SIGKILL');
		await stopping;
		assert.deepStrictEqual({ before, crashed, signalsAfterTerm, stubbornOpen: stubborn.chats.isOpen(stubborn.botId) }, {
			before: [true, true, 1],
			crashed: [false, false, false, 0, false, { behavior: 'deny', message: 'The conversation was closed before the user answered.', toolUseID: 'tool-Bash' }],
			signalsAfterTerm: ['SIGTERM'],
			stubbornOpen: false,
		});
	});

	test('止める役: 何もしないまま 30 分で眠り（次は同じ会話の id で続ける）、Bot を消す・構造化をやめる・機能をオフにすると止まる', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		const token = (h.sdk.options.env as Record<string, string>)[PARADIS_PANE_TOKEN_ENV_VAR];
		// 子の hook（利用者の設定の Para Code の hook が、子のトークンで送る）が会話の id を知らせ、1 ターン動いた
		h.hooks.fire({ token, event: 'SessionStart', sessionId: 'session-1' });
		h.hooks.fire({ token, event: 'UserPromptSubmit', sessionId: 'session-1' });
		h.hooks.fire({ token, event: 'Stop', sessionId: 'session-1' });
		h.clock.now += 29 * 60_000;
		h.chats.stopIdle();
		const before = h.chats.isOpen(h.botId);
		h.clock.now += 60_000;
		h.chats.stopIdle();
		await flush();
		const slept = h.chats.isOpen(h.botId);
		await h.chats.start(h.botId, '続き');
		const resumed = h.sdk.options.resume;
		await h.chats.stop(h.botId);
		const turnOff = await harness(disposables, { pid: 800 });
		await turnOff.chats.start(turnOff.botId);
		assert.ok((await turnOff.service.updateBot(turnOff.botId, { structuredChat: false })).ok);
		await new Promise(resolve => setTimeout(resolve, 300));
		const removed = await harness(disposables, { pid: 900 });
		await removed.chats.start(removed.botId);
		assert.ok((await removed.service.removeBot(removed.botId)).ok);
		await flush();
		await flush();
		const disabled = await harness(disposables, { pid: 950 });
		await disabled.chats.start(disabled.botId);
		disabled.settings.enabled = false;
		disabled.service.refresh();
		await new Promise(resolve => setTimeout(resolve, 300));
		assert.deepStrictEqual({ before, slept, resumed, turnedOff: turnOff.chats.isOpen(turnOff.botId), removed: removed.chats.isOpen(removed.botId), disabled: disabled.chats.isOpen(disabled.botId) }, {
			before: true, slept: false, resumed: 'session-1', turnedOff: false, removed: false, disabled: false,
		});
	});

	test('起こしている途中に Bot を消す・止める・構造化をやめる・機能をオフにすると、起き終わったところで止める', async () => {
		const disposables = store.add(new DisposableStore());
		const run = async (pid: number, interrupt: (h: Awaited<ReturnType<typeof harness>>) => Promise<void> | void) => {
			// 身元を登録した後、SDK を読んでいる間（配布版の読み込みやシェルの環境の解決で数秒かかる）に止める
			let release!: () => void;
			const gate = new Promise<void>(resolve => { release = resolve; });
			const h = await harness(disposables, { pid, sdkGate: gate });
			const starting = h.chats.start(h.botId);
			// 身元を登録して SDK を待つところまで進める
			await new Promise(resolve => setTimeout(resolve, 50));
			await interrupt(h);
			release();
			const result = await starting;
			await flush();
			return { result, open: h.chats.isOpen(h.botId), signals: h.children[0]?.signals ?? [], identity: h.panes.shells().length };
		};
		const removed = await run(1100, async h => { assert.ok((await h.service.removeBot(h.botId)).ok); });
		const stopped = await run(1200, async h => { await h.service.requestStop(h.botId); });
		const optedOut = await run(1300, async h => { assert.ok((await h.service.updateBot(h.botId, { structuredChat: false })).ok); });
		const disabled = await run(1400, h => { h.settings.enabled = false; });
		// 子は SDK を読み終えてから起こすので、起き終わったところで SIGTERM で止める
		const expected = { result: { ok: false, reason: 'disabled' }, open: false, signals: ['SIGTERM'], identity: 0 };
		assert.deepStrictEqual({ removed, stopped, optedOut, disabled }, { removed: expected, stopped: expected, optedOut: expected, disabled: expected });
	});

	test('起こしてすぐ終わった（ログインしていないなど）なら起こせなかったとし、身元を外す。stderr は読み捨てて詰まらせない', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables, { exitAtStart: 'Invalid API key · Please run /login' });
		const result = await h.chats.start(h.botId);
		const token = (h.sdk.options.env as Record<string, string>)[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.deepStrictEqual({ result, identity: h.panes.has(token), bot: h.service.restrictedBotIdOfPane(token), open: h.chats.isOpen(h.botId), stderrRead: h.children[0].stderr.readableFlowing }, {
			result: { ok: false, reason: 'failed' }, identity: false, bot: undefined, open: false, stderrRead: true,
		});
	});

	test('認証が通らない結果（401）を受けたら会話を止め、身元を外す（claude は終わらずに次の文を待つため）', async () => {
		assert.deepStrictEqual([
			paradisIsClaudeAuthFailure({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Fix external API key', api_error_status: 401 }),
			paradisIsClaudeAuthFailure({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }),
			paradisIsClaudeAuthFailure({ type: 'result', is_error: true, result: 'Overloaded', api_error_status: 529 }),
			paradisIsClaudeAuthFailure({ type: 'result', is_error: false, result: 'ok' }),
		], [true, true, false, false]);
	});

	test('Bot のモデルと effort は、ターミナルの経路と同じ雛形の解決から SDK の値にする（形の違うもの・知らない effort は渡さない）', () => {
		assert.deepStrictEqual([
			paradisStructuredClaudeModelOptions({ model: '--model opus', effort: '--effort high' }),
			paradisStructuredClaudeModelOptions({ model: '--model claude-opus-5-5[1m]', effort: '' }),
			paradisStructuredClaudeModelOptions({ model: '--model opus; rm -rf ~', effort: '--effort turbo' }),
			paradisStructuredClaudeModelOptions(undefined),
		], [{ model: 'opus', effort: 'high' }, { model: 'claude-opus-5-5[1m]' }, {}, {}]);
	});

	test('止めるときは子のプロセスグループごと止める: 子が Bash の道具で起こしたコマンド（孫）も残らない（実物のプロセス）', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const marker = join(root, 'grandchild.pid');
		const sdk = new FakeSdk();
		const identity = { env: () => ({ PARA_CODE_TERMINAL_PANE_ID: 'structured-group-test' }), attach: () => true, recordStart: () => { }, dispose: () => { } };
		const session = await ParadisStructuredClaudeSession.open({ executable: '/bin/sh', cwd: root, env: { PATH: '/usr/bin:/bin' } }, identity, {
			loadSdk: async () => sdk,
			// 偽の claude: 孫（長く動くコマンド）を起こして待つ。自分のプロセスグループの頭にする（shared process と同じ）
			spawn: () => spawn('/bin/sh', ['-c', `sleep 300 & echo $! > '${marker}'; wait`], { stdio: ['pipe', 'pipe', 'pipe'], detached: true }) as unknown as IParadisStructuredClaudeChild,
			readStartKey: async () => undefined,
			killGroup: (pid, signal) => process.kill(-pid, signal),
		}, {}, undefined, 50);
		let grandchild = 0;
		for (let i = 0; i < 50 && grandchild === 0; i++) {
			await new Promise(resolve => setTimeout(resolve, 20));
			grandchild = Number(await fs.readFile(marker, 'utf8').catch(() => '0'));
		}
		const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
		const before = alive(grandchild);
		await session.close();
		await new Promise(resolve => setTimeout(resolve, 200));
		assert.deepStrictEqual({ started: grandchild > 0, before, after: alive(grandchild) }, { started: true, before: true, after: false });
	});

	test('ターミナルへ移す: 待っている確認は拒否で返し、子が終わったのを確かめてから移せると返す。会話の id は控え、次は同じ会話を続ける', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		const waiting = h.sdk.ask('Bash', { command: 'npm test' });
		const runningBefore = await h.service.chatRunning(h.botId);
		const moved = await h.chats.moveToTerminal(h.botId);
		assert.deepStrictEqual({
			moved,
			// 切り替えの前に「前の側が終わった」を確かめる口（動いている間は true、移した後は false）
			running: [runningBefore, await h.service.chatRunning(h.botId)],
			open: h.chats.isOpen(h.botId),
			childSignals: h.children[0].signals,
			denied: await waiting,
			// ターミナルの経路（requestLaunch の `--resume`）が続ける会話
			session: h.service.chatSessionOf(h.botId),
			fallback: h.chats.takeFallback(h.botId),
			restricted: h.panes.shells().length,
		}, {
			moved: true,
			running: [true, false],
			open: false,
			childSignals: ['SIGTERM'],
			denied: { behavior: 'deny', message: 'The user moved this conversation to the terminal. Ask again there if it is still needed.', toolUseID: 'tool-Bash' },
			session: { botId: h.botId, agent: 'claude', sessionId: 'session-1', at: 1_000 },
			fallback: undefined,
			restricted: 0,
		});
	});

	test('落ちた・ログインできずに止めたら、画面が今のターミナルの経路で起こし直すための理由を 1 回だけ返す（止めた・眠ったときは返さない）', async () => {
		const disposables = store.add(new DisposableStore());
		const crashed = await harness(disposables);
		await crashed.chats.start(crashed.botId);
		crashed.children[0].end(1, null);
		await flush();
		await flush();
		const stopped = await harness(disposables, { pid: 700 });
		await stopped.chats.start(stopped.botId);
		await stopped.chats.stop(stopped.botId);
		assert.deepStrictEqual([crashed.chats.takeFallback(crashed.botId), crashed.chats.takeFallback(crashed.botId), stopped.chats.takeFallback(stopped.botId)], ['crashed', undefined, undefined]);
	});

	test('前の会話が動いているかもしれない間は構造化した会話を起こさない: 起動し直した直後でまだ現れていない保存したペイン、終わったと確かめられない応えの無かったペイン（#1297 のレビュー M1）', async () => {
		const disposables = store.add(new DisposableStore());
		const alive = new Map<string, boolean | undefined>();
		const h = await harness(disposables, { paneAlive: async token => alive.get(token) });
		const panes = (h.service as unknown as { readonly panes: ParadisBotPanes }).panes;
		// 起動し直した直後: 保存した会話のペインがまだどのウィンドウにも現れていない
		panes.loadRemembered([{ hash: 'a'.repeat(64), botId: h.botId, purpose: 'chat', boundAt: 1 }]);
		const restoring = [await h.service.chatRunning(h.botId), h.service.previousChatMayRun(h.botId), await h.chats.start(h.botId)];
		// 現れた（結び付いた）ペインの保存は「まだ現れていない」に数えない
		panes.loadRemembered([{ hash: paradisBotPaneTokenHash('pane-shown'), botId: h.botId, purpose: 'chat', boundAt: 1 }]);
		assert.strictEqual(panes.restore('pane-shown', () => true, h.clock.now), h.botId);
		const appeared = h.service.previousChatMayRun(h.botId);
		panes.release('pane-shown');
		// 復元を待つ間（2 分）を過ぎても現れなければ、もう閉じたものとみなす
		h.clock.now += 2 * 60_000;
		const afterGrace = await h.service.chatRunning(h.botId);
		// 応えの無かったペイン（#1270）: 終わったと確かめられない間は起こさず、確かめられたら起こす
		panes.loadRemembered([]);
		const launchId = h.service.issueLaunch(h.botId, 'chat')!;
		assert.ok(h.service.reportLaunch(launchId, 'pane-old'));
		panes.detachChat(h.botId);
		alive.set('pane-old', undefined);
		const unknown = [await h.service.chatRunning(h.botId), h.service.previousChatMayRun(h.botId), await h.chats.start(h.botId)];
		alive.set('pane-old', false);
		const ended = [await h.service.chatRunning(h.botId), await h.chats.start(h.botId)];
		assert.deepStrictEqual({ restoring, appeared, afterGrace, unknown, ended }, {
			restoring: [true, true, { ok: false, reason: 'previous_may_appear' }],
			appeared: false,
			afterGrace: false,
			unknown: [true, true, { ok: false, reason: 'previous_may_run' }],
			ended: [false, { ok: true }],
		});
		await h.chats.stop(h.botId);
	});

	test('ターミナルへ移す前の確かめ: 送った文の回が終わるまで作業中、待っている許可・質問の数', async () => {
		const disposables = store.add(new DisposableStore());
		const h = await harness(disposables);
		await h.chats.start(h.botId);
		const idle = h.chats.busyOf(h.botId);
		h.chats.send(h.botId, '直して');
		const working = h.chats.busyOf(h.botId);
		void h.sdk.ask('Bash', { command: 'npm test' });
		const asking = h.chats.busyOf(h.botId);
		assert.deepStrictEqual({ idle, working, asking }, {
			idle: { pending: 0, working: false },
			working: { pending: 0, working: true },
			asking: { pending: 1, working: true },
		});
		await h.chats.stop(h.botId);
	});

	test('身元の PID を載せられない子は動かさない（起こせないとして返し、身元を外す）', async () => {
		const disposables = store.add(new DisposableStore());
		// Para Code 自身の PID（100）は根にできない
		const h = await harness(disposables, { pid: 100 });
		const result = await h.chats.start(h.botId);
		await flush();
		assert.deepStrictEqual({ result, killed: h.children[0].signals, shells: h.panes.shells(), open: h.chats.isOpen(h.botId) }, {
			result: { ok: false, reason: 'failed' }, killed: ['SIGKILL'], shells: [], open: false,
		});
	});
});
