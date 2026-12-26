// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as http from 'node:http';
import os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { ITaskBoardFlow, ITaskBoardSlot, ITaskBoardTask } from '@engine/paradisTaskBoard.js';
import { TaskBoardEngine, type ITaskBoardRunPort, type ITaskBoardWorkspacePort } from '@engine/paradisTaskBoardEngine.js';
import { launchErrorText, ParaCodeAgents, readablePromptText, type IParaCodeAgentsOptions, type ParaCodeBridgeEvent } from '../server/paraCode.js';
import type { ITaskBoardAskAnswerEvent } from '@engine/paradisTaskBoardAsks.js';
import { commandApproval } from '../server/commandApproval.js';
import { CommandRunner } from '../server/runner.js';
import { GitHubError } from '../server/github.js';

/* Para Code の bridge の代わり。届いた要求を記録し、SSE でイベントを流せる。 */
class FakeBridge {
	readonly requests: { route: string; body: Record<string, unknown> }[] = [];
	readonly replies: Record<string, unknown>[] = [];
	private readonly streams = new Set<http.ServerResponse>();
	private server!: http.Server;
	sendBusy = false;
	/** /v1/events の応答の頭を返さない（起動途中で固まった Para Code の代わり）。 */
	hangEvents = 0;
	/** 起動の返事を遅らせる・失敗させる。 */
	launchDelayMs = 0;
	launchFail = false;
	/** コマンドの承認の返事（順に使い、最後の 1 つは使い続ける）。数値ならその HTTP の状態で断る。 */
	approvals: (string | number)[] = ['approved'];
	terminals: { terminal: string; launchId: string; tag?: string; agent: string; status: string }[] = [];
	/** 接続直後に流す報告（shared process が溜めていたもの）。 */
	queuedOnConnect: ParaCodeBridgeEvent[] = [];
	private seq = 0;
	file!: string;
	/** 届いた要求ごとの `x-para-board-key`。 */
	readonly boardKeys: (string | undefined)[] = [];

	async start(dir: string): Promise<void> {
		this.server = http.createServer((req, res) => {
			this.boardKeys.push(req.headers['x-para-board-key'] as string | undefined);
			if (req.headers.authorization !== 'Bearer secret') {
				res.writeHead(401).end('{}');
				return;
			}
			const url = new URL(req.url ?? '/', 'http://x');
			if (url.pathname === '/v1/events' && this.hangEvents > 0) {
				this.hangEvents--;
				return;
			}
			if (url.pathname === '/v1/events') {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.write(': hello\n\n');
				for (const event of this.queuedOnConnect.splice(0)) {
					res.write(`data: ${JSON.stringify(event)}\n\n`);
				}
				this.streams.add(res);
				req.on('close', () => this.streams.delete(res));
				return;
			}
			if (url.pathname === '/v1/terminals') {
				res.end(JSON.stringify({ terminals: this.terminals }));
				return;
			}
			let raw = '';
			req.on('data', c => raw += c);
			req.on('end', () => {
				const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
				this.requests.push({ route: url.pathname, body });
				if (url.pathname === '/v1/launch' && (this.launchDelayMs || this.launchFail)) {
					setTimeout(() => {
						if (this.launchFail) {
							res.writeHead(500).end(JSON.stringify({ error: 'launch-failed', message: '起動に失敗' }));
						} else {
							const terminal = `t_${++this.seq}`;
							this.terminals.push({ terminal, launchId: String(body.launchId), agent: String(body.agent), status: 'working' });
							res.end(JSON.stringify({ terminal }));
						}
					}, this.launchDelayMs);
				} else if (url.pathname === '/v1/command-approval') {
					const answer = this.approvals.length > 1 ? this.approvals.shift()! : this.approvals[0];
					if (typeof answer === 'number') {
						res.writeHead(answer).end(JSON.stringify({ error: 'unavailable' }));
					} else {
						res.end(JSON.stringify({ state: answer }));
					}
				} else if (url.pathname === '/v1/launch') {
					const terminal = `t_${++this.seq}`;
					this.terminals.push({ terminal, launchId: String(body.launchId), agent: String(body.agent), status: 'working' });
					res.end(JSON.stringify({ terminal }));
				} else if (url.pathname === '/v1/send' && !this.sendBusy && body.tag) {
					const entry = this.terminals.find(t => t.terminal === body.terminal);
					if (entry) {
						entry.tag = String(body.tag);
					}
					res.end('{"ok":true}');
				} else if (url.pathname === '/v1/send' && this.sendBusy) {
					res.writeHead(409).end(JSON.stringify({ error: 'busy', message: 'working' }));
				} else {
					if (url.pathname === '/v1/reply') {
						this.replies.push(body);
					}
					res.end('{"ok":true}');
				}
			});
		});
		await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
		const port = (this.server.address() as { port: number }).port;
		this.file = path.join(dir, 'paradis-taskboard-bridge.json');
		writeFileSync(this.file, JSON.stringify({ version: 1, port, token: 'secret', pid: process.pid }));
	}

	emit(event: ParaCodeBridgeEvent): void {
		for (const s of this.streams) {
			s.write(`data: ${JSON.stringify(event)}\n\n`);
		}
	}

	/** Para Code の再起動の代わり。SSE を切る（ボードはつなぎ直して一覧を取り直す）。 */
	dropStreams(): void {
		for (const s of this.streams) {
			s.end();
		}
		this.streams.clear();
	}

	get connected(): number {
		return this.streams.size;
	}

	routes(): string[] {
		return this.requests.map(r => r.route);
	}

	stop(): void {
		for (const s of this.streams) {
			s.end();
		}
		this.server.close();
	}
}

class NoopPorts implements ITaskBoardRunPort, ITaskBoardWorkspacePort {
	run(): void { }
	cancel(): void { }
	prepare(_t: ITaskBoardTask, _s: ITaskBoardSlot, branch: string) {
		return Promise.resolve({ branch });
	}
	release(): Promise<void> {
		return Promise.resolve();
	}
}

const FLOW: ITaskBoardFlow = {
	id: 'f',
	name: 'f',
	scope: 'shared',
	intake: { source: 'none' },
	workspace: { kind: 'clone-pool', releaseOn: 'done', maxRunning: 2 },
	steps: [
		{ id: 'plan', name: '計画', kind: 'agent', agent: 'claude', prompt: '{issue} を計画して' },
		{ id: 'build', name: '実装', kind: 'agent', agent: 'claude', prompt: '実装して' },
		{ id: 'test', name: 'テスト', kind: 'run', run: 'command', command: 'echo ok && exit 3' },
	],
} as unknown as ITaskBoardFlow;

async function until(fn: () => boolean, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (!fn()) {
		if (Date.now() > end) {
			throw new Error('timed out');
		}
		await new Promise(r => setTimeout(r, 10));
	}
}

const cleanups: (() => void)[] = [];
afterEach(() => {
	while (cleanups.length) {
		cleanups.pop()!();
	}
});

async function setup(useRunner = false, hangEvents = 0, boardKey?: string, relay?: { relaySessionId: () => string | undefined; readArtifact: (place: string, relativePath: string, maxBytes: number) => Promise<Buffer | undefined> }, extra: Partial<IParaCodeAgentsOptions> = {}) {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-bridge-'));
	const place = path.join(dir, 'clone');
	mkdirSync(place);
	writeFileSync(path.join(place, 'plan.md'), '# 計画\n- やること');
	const bridge = new FakeBridge();
	await bridge.start(dir);
	bridge.hangEvents = hangEvents;
	let engine!: TaskBoardEngine;
	const placePath = (task: ITaskBoardTask) => engine.getSlots().find(s => s.id === task.place)?.path;
	const agents = new ParaCodeAgents({ engine: () => engine, placePath, bridgeFile: bridge.file, boardKey, ...relay, ...extra, timeouts: { connect: 300, idle: 2000, retry: 100, reconcile: 100, stall: 50 } });
	const noop = new NoopPorts();
	const runner = useRunner ? new CommandRunner({ engine: () => engine, placePath, repoPath: place, approve: commandApproval(agents.client, place, 20), repo: undefined }) : noop;
	let seq = 0;
	engine = new TaskBoardEngine({ clock: Date.now, newId: () => `id${++seq}`, agents, runner, workspaces: noop });
	engine.setFlows([FLOW], 'f', true);
	engine.setPoolSlots([{ id: 's1', name: 'clone', path: place, kind: 'clone-pool' }]);
	engine.onDidChange(() => agents.onEngineChange());
	agents.start();
	await until(() => bridge.connected === 1);
	cleanups.push(() => {
		agents.dispose();
		bridge.stop();
		rmSync(dir, { recursive: true, force: true });
	});
	const id = engine.addTask({ title: 'タブ名' });
	return { engine, bridge, id, place, agents };
}

describe('ParaCodeAgents', () => {
	// Para Code の台帳の側（受信箱など）で答えられた依頼は、ターミナルのイベントとしてではなく、発行役（asks.ts）へ渡す
	test('an ask-answer event from Para Code goes to the ask handler, and the terminal the task runs in is exposed for the ledger', async () => {
		const asked: ITaskBoardAskAnswerEvent[] = [];
		const { engine, bridge, id, agents } = await setup(false, 0, undefined, undefined, { onAskAnswer: event => asked.push(event) });
		const event: ITaskBoardAskAnswerEvent = { type: 'ask-answer', claim: 'c1', id: 'L:t1:q1', answer: { type: 'action', actionId: 'approve' } };
		bridge.emit(event as unknown as ParaCodeBridgeEvent);
		await until(() => asked.length === 1);
		const before = agents.terminalOf(engine.getTask(id)!);
		engine.start(id, { agent: 'claude' });
		await until(() => agents.terminalOf(engine.getTask(id)!) !== undefined);
		expect({ asked, before, terminal: agents.terminalOf(engine.getTask(id)!) }).toEqual({ asked: [event], before: undefined, terminal: expect.stringMatching(/^t_/) });
	});

	// Bot が載せたカードは、起動の本文に Bot の id を載せる（Para Code がそのペインに「Bot が起こした」印を付ける）
	test('a card a Para Code bot added carries the bot id in the launch request', async () => {
		// 作業場所は 1 つなので、カードを 1 枚ずつ確かめる（利用者のカードは下の試験の起動で印が無いことを見る）
		const { engine, bridge } = await setup();
		const botTask = engine.addTask({ title: 'Bot の仕事' }, { kind: 'bot', botId: 'bot-1', botName: 'レビュー係', itemNumber: 3 });
		engine.start(botTask, { agent: 'claude' });
		await until(() => bridge.routes().includes('/v1/launch'));
		const launch = bridge.requests.find(r => r.route === '/v1/launch')!.body;
		expect({ launchId: launch.launchId, botOrigin: launch.botOrigin }).toEqual({ launchId: `${botTask}:1`, botOrigin: 'bot-1' });
	});

	test('launches in the workspace, carries the next agent step into the same terminal, and reads artifacts from files', async () => {
		const { engine, bridge, id, place } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => bridge.routes().includes('/v1/launch'));
		const launch = bridge.requests.find(r => r.route === '/v1/launch')!.body;
		expect({ repoPath: launch.repoPath, agent: launch.agent, launchId: launch.launchId, botOrigin: launch.botOrigin }).toEqual({ repoPath: place, agent: 'claude', launchId: `${id}:1`, botOrigin: undefined });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));

		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'tool', terminal: 't_1', name: 'Read', detail: 'src/a.ts' });
		await until(() => engine.getTask(id)!.activities.some(a => a.kind === 'tool' && a.label === 'Read'));

		// 報告はターンの途中で届く。次の工程（同じ claude）の指示はターンが終わるまで預かる
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r1', tool: 'complete_step', args: { summary: '計画を書いた', artifacts: [{ kind: 'plan', title: '計画', path: 'plan.md' }] } });
		await until(() => bridge.replies.length === 1);
		const task = engine.getTask(id)!;
		expect({ step: task.step, reply: bridge.replies[0].ok, artifact: task.artifacts[0]?.content, sends: bridge.routes().filter(r => r === '/v1/send').length })
			.toEqual({ step: 'build', reply: true, artifact: '# 計画\n- やること', sends: 0 });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.routes().includes('/v1/send'));
		expect(bridge.requests.find(r => r.route === '/v1/send')!.body).toMatchObject({ terminal: 't_1', submit: true });
		expect(String(bridge.requests.find(r => r.route === '/v1/send')!.body.text)).toContain('実装して');
		expect(engine.getTask(id)!.status).toBe('working');
	});

	test('ask_human becomes a board question whose answer is sent as the next prompt; TUI questions are answered by option index', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'q1', tool: 'ask_human', args: { question: 'タブで分ける？', options: ['分ける', 'まとめる'] } });
		await until(() => engine.getTask(id)!.status === 'question');
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		const q = engine.getTask(id)!.question!;
		engine.answer(id, q.id, { optionIndex: 1 });
		await until(() => bridge.routes().includes('/v1/send'));
		expect(bridge.requests.find(r => r.route === '/v1/send')!.body.text).toBe('まとめる');

		// 画面の質問（Claude Code の AskUserQuestion など）は /v1/answer で選択肢の番号を送る
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question: { text: 'Bash: npm test', options: [{ label: 'Yes' }, { label: 'No' }], allowText: false } });
		await until(() => engine.getTask(id)!.status === 'permission');
		engine.answer(id, engine.getTask(id)!.question!.id, { optionIndex: 0 });
		await until(() => bridge.routes().includes('/v1/answer'));
		expect(bridge.requests.find(r => r.route === '/v1/answer')!.body).toEqual({ terminal: 't_1', kind: 'permission', optionIndex: 0 });
	});

	test('a permission without options (folder trust) gets allow / deny options and is answered with allow', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question: { text: 'trust?', options: [], allowText: false } });
		await until(() => engine.getTask(id)!.status === 'permission');
		const q = engine.getTask(id)!.question!;
		engine.answer(id, q.id, { optionIndex: 0 });
		await until(() => bridge.routes().includes('/v1/answer'));
		expect({ options: q.options.map(o => o.label), body: bridge.requests.find(r => r.route === '/v1/answer')!.body }).toEqual({ options: ['許可する', '拒否する'], body: { terminal: 't_1', kind: 'permission', allow: true } });
	});

	test('an MCP tool approval shows readable text and is not asked again when the same prompt is reported again', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'codex' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		const question = { text: '操作の許可\nmcp__para_browser__list_browser_tabs: {}', options: [{ label: 'Yes' }, { label: 'No' }], allowText: false };
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question });
		await until(() => engine.getTask(id)!.status === 'permission');
		const first = engine.getTask(id)!.question!;
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question });
		await new Promise(resolve => setTimeout(resolve, 50));
		expect({ text: first.text, same: engine.getTask(id)!.question!.id === first.id }).toEqual({ text: '操作の許可\npara_browser の list_browser_tabs', same: true });
	});

	test('a permission answered in the terminal closes on the board, but an ask_human question stays open while the turn runs', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'codex' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question: { text: 'Bash: gh issue view 9', options: [{ label: 'Yes' }, { label: 'No' }], allowText: false } });
		await until(() => engine.getTask(id)!.status === 'permission');
		// ターミナル（キー）で答えられ、エージェントが動き出した
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await until(() => engine.getTask(id)!.status === 'working');
		const afterTerminal = { status: engine.getTask(id)!.status, question: engine.getTask(id)!.question };
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'q1', tool: 'ask_human', args: { question: 'de の挨拶は？', options: ['Hallo', 'Guten Tag'] } });
		await until(() => engine.getTask(id)!.status === 'question');
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await new Promise(resolve => setTimeout(resolve, 50));
		expect({ afterTerminal, askHuman: engine.getTask(id)!.status }).toEqual({ afterTerminal: { status: 'working', question: undefined }, askHuman: 'question' });
	});

	test('an ask_human question closes on the board only when the person sends a prompt in the terminal', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'q1', tool: 'ask_human', args: { question: 'どちらにしますか？', options: ['A', 'B'] } });
		await until(() => engine.getTask(id)!.status === 'question');
		// 聞いたターンが終わり、エージェントが自分で動き出した（バックグラウンドの完了の知らせなど）。人は答えていないので閉じない
		bridge.terminals[0].status = 'idle';
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await new Promise(resolve => setTimeout(resolve, 150));
		bridge.terminals[0].status = 'working';
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await new Promise(resolve => setTimeout(resolve, 150));
		const afterSelfResume = engine.getTask(id)!.status;
		// 人がターミナルで発言した（UserPromptSubmit）
		bridge.emit({ type: 'prompt', terminal: 't_1' });
		await until(() => engine.getTask(id)!.status === 'working');
		expect({ afterSelfResume, question: engine.getTask(id)!.question, answered: engine.getTask(id)!.activities.some(a => a.label === 'ターミナルで答えられました') })
			.toEqual({ afterSelfResume: 'question', question: undefined, answered: true });
	});

	test('a turn that ends without complete_step stalls the task; exit fails it; cancel closes the terminal', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => engine.getTask(id)!.status === 'stalled');
		engine.cancel(id);
		await until(() => bridge.routes().includes('/v1/close'));
		expect(engine.getTask(id)!.step).toBe('todo');
	});

	test('a moment of idle that turns back to working does not stall the task', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await new Promise(r => setTimeout(r, 200));
		expect(engine.getTask(id)!.status).toBe('working');
	});

	test('after a retry, complete_step from the interrupted turn is refused until the new prompt is sent', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await until(() => engine.getTask(id)!.status === 'working');
		engine.retry(id);
		await until(() => bridge.routes().includes('/v1/key'));
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'old', tool: 'complete_step', args: { summary: 'old' } });
		await until(() => bridge.replies.length === 1);
		expect({ ok: bridge.replies[0].ok, step: engine.getTask(id)!.step, launches: bridge.routes().filter(r => r === '/v1/launch').length }).toEqual({ ok: false, step: 'plan', launches: 1 });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.routes().includes('/v1/send'));
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'new', tool: 'complete_step', args: { summary: 'new' } });
		await until(() => bridge.replies.length === 2);
		expect({ ok: bridge.replies[1].ok, step: engine.getTask(id)!.step }).toEqual({ ok: true, step: 'build' });
	});

	test('artifact paths outside the workspace are refused', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r', tool: 'complete_step', args: { summary: 'x', artifacts: [{ kind: 'report', title: 'passwd', path: '../../../../../../etc/passwd' }] } });
		await until(() => bridge.replies.length === 1);
		expect({ ok: bridge.replies[0].ok, step: engine.getTask(id)!.step }).toEqual({ ok: false, step: 'plan' });
	});
});

describe('ParaCodeBridgeClient', () => {
	test('reconnects when Para Code accepts the event stream but never answers (for example while it is starting)', async () => {
		const { bridge } = await setup(false, 2);
		expect(bridge.connected).toBe(1);
	});

	test('sends the per-launch board key on every request, including the event stream', async () => {
		const { bridge, agents } = await setup(false, 0, 'k'.repeat(43));
		await agents.client.request('GET', '/v1/terminals');
		expect({ count: bridge.boardKeys.length >= 2, keys: [...new Set(bridge.boardKeys)] }).toEqual({ count: true, keys: ['k'.repeat(43)] });
	});
});

describe('ParaCodeAgents on an SSH host', () => {
	test('launches with the relay session and reads screenshots through the relay only when they are images', async () => {
		const reads: string[] = [];
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
		const { engine, bridge, id, place } = await setup(false, 0, undefined, {
			relaySessionId: () => 'session-0123456789abcdef',
			readArtifact: async (at, relativePath) => {
				reads.push(`${at === place ? 'place' : at}:${relativePath}`);
				return relativePath.endsWith('fake.png') ? Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----') : png;
			},
		});
		engine.start(id, { agent: 'claude' });
		await until(() => bridge.routes().includes('/v1/launch'));
		expect(bridge.requests.find(r => r.route === '/v1/launch')!.body.relaySessionId).toBe('session-0123456789abcdef');
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r1', tool: 'complete_step', args: { summary: 's', artifacts: [{ kind: 'screenshot', title: 'x', path: '.para/fake.png' }] } });
		await until(() => bridge.replies.length === 1);
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r2', tool: 'complete_step', args: { summary: 's', artifacts: [{ kind: 'screenshot', title: 'x', path: '.para/shot.png' }] } });
		await until(() => bridge.replies.length === 2);
		expect({ replies: bridge.replies.map(r => r.ok), reads, artifact: engine.getTask(id)!.artifacts[0]?.content?.slice(0, 22) })
			.toEqual({ replies: [false, true], reads: ['place:.para/fake.png', 'place:.para/shot.png'], artifact: 'data:image/png;base64,' });
	});
});

describe('launchErrorText', () => {
	test('turns the bridge refusals into what to do next', () => {
		expect([
			'No Para Code window is open.',
			'Only remote (SSH) Para Code windows are open. Open a local window to start agents from the task board.',
			'something else',
		].map(m => launchErrorText(m).split('。')[0])).toEqual([
			'Para Code のウィンドウが開いていません',
			'Para Code のウィンドウが SSH の接続先のものしかありません',
			'something else',
		]);
	});
});

describe('readablePromptText', () => {
	test('turns an MCP tool approval into the server, the tool and its arguments, and keeps other lines', () => {
		expect([
			'操作の許可\nmcp__para_browser__preview_file: {"path":"/repo/.para/a.html"}',
			'mcp__para_browser__list_browser_tabs: {}',
			'Bash: npm test',
		].map(readablePromptText)).toEqual([
			'操作の許可\npara_browser の preview_file（path: /repo/.para/a.html）',
			'para_browser の list_browser_tabs',
			'Bash: npm test',
		]);
	});
});

describe('ParaCodeAgents: interruptions', () => {
	const started = (engine: TaskBoardEngine, id: string) => until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));

	test('retrying while the agent waits for a permission keeps the new prompt until the turn ends instead of failing', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'permission', question: { text: 'Bash: rm', options: [{ label: 'Yes' }, { label: 'No' }], allowText: false } });
		await until(() => engine.getTask(id)!.status === 'permission');
		engine.retry(id);
		await until(() => bridge.routes().includes('/v1/key'));
		await new Promise(r => setTimeout(r, 50));
		expect({ sends: bridge.routes().filter(r => r === '/v1/send').length, status: engine.getTask(id)!.status }).toEqual({ sends: 0, status: 'working' });
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.routes().includes('/v1/send'));
		expect(engine.getTask(id)!.status).toBe('working');
	});

	test('a launch that fails after a retry reports the failure on the current attempt', async () => {
		const { engine, bridge, id } = await setup();
		bridge.launchDelayMs = 200;
		bridge.launchFail = true;
		engine.start(id, { agent: 'claude' });
		await until(() => bridge.routes().includes('/v1/launch'));
		engine.retry(id);
		await until(() => engine.getTask(id)!.status === 'failed');
		expect({ attempt: engine.getTask(id)!.attempt, error: engine.getTask(id)!.error }).toEqual({ attempt: 2, error: '起動に失敗' });
	});

	test('a terminal released while it was launching is closed when the late launch returns', async () => {
		const { engine, bridge, id, agents } = await setup();
		bridge.launchDelayMs = 300;
		engine.start(id, { agent: 'claude' });
		await until(() => bridge.routes().includes('/v1/launch'));
		const first = engine.getTask(id)!.attempt;
		await agents.release(engine.getTask(id)!);
		bridge.launchDelayMs = 0;
		engine.retry(id);
		await until(() => bridge.routes().includes('/v1/close'), 3000);
		const late = bridge.terminals.find(t => t.launchId.endsWith(`:${first}`))!.terminal;
		const closed = bridge.requests.filter(r => r.route === '/v1/close').map(r => r.body.terminal);
		expect({ closed, launches: bridge.routes().filter(r => r === '/v1/launch').length }).toEqual({ closed: [late], launches: 2 });
	});

	test('when Para Code restarts and the terminal is gone, the task fails instead of waiting forever', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		await new Promise(r => setTimeout(r, 30));
		bridge.terminals = [];
		bridge.dropStreams();
		await until(() => engine.getTask(id)!.status === 'failed', 8000);
		expect(engine.getTask(id)!.error).toBe('エージェントが終了しました');
	}, 10000);

	test('after the board restarts, a live terminal is relinked to its task and its current permission shows up', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		// ボードの再起動の代わり: 台帳を保存して、新しいエンジンと口で読み直す
		const saved = engine.serialize();
		let engine2!: TaskBoardEngine;
		const place = engine.getSlots()[0].path;
		const agents2 = new ParaCodeAgents({ engine: () => engine2, placePath: () => place, bridgeFile: bridge.file, timeouts: { connect: 300, idle: 2000, retry: 100, stall: 50 } });
		const noop = new NoopPorts();
		engine2 = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: agents2, runner: noop, workspaces: noop });
		engine2.setFlows([FLOW], 'f', true);
		engine2.setPoolSlots([{ id: 's1', name: 'clone', path: place, kind: 'clone-pool' }]);
		engine2.restore(saved);
		cleanups.push(() => agents2.dispose());
		bridge.terminals[0].status = 'permission';
		agents2.start();
		await until(() => bridge.connected === 2);
		bridge.emit({ type: 'status', terminal: 't_1', launchId: `${id}:1`, status: 'permission', question: { text: 'trust?', options: [], allowText: false } });
		await until(() => engine2.getTask(id)!.question?.text === 'trust?');
		expect({ attempt: engine2.getTask(id)!.attempt, text: engine2.getTask(id)!.question?.text }).toEqual({ attempt: 2, text: 'trust?' });
	});

	test('a turn too short to be reported as working is caught by comparing with the terminal list', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.terminals[0].status = 'review';
		// Para Code は短いターンの working を流さず、一覧だけが review になっている
		await until(() => engine.getTask(id)!.status === 'stalled', 3000);
		expect(engine.getTask(id)!.status).toBe('stalled');
	});

	test('a board restart during the second agent step on the same terminal keeps accepting the report of that step, even one queued before the board reconnected', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r1', tool: 'complete_step', args: { summary: 'plan' } });
		await until(() => engine.getTask(id)!.step === 'build');
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.terminals[0].tag === `${id}:2`);
		// 実装の作業中にボードが落ち、その間にエージェントが報告した（shared process が溜めている）
		const saved = engine.serialize();
		let engine2!: TaskBoardEngine;
		const place = engine.getSlots()[0].path;
		const agents2 = new ParaCodeAgents({ engine: () => engine2, placePath: () => place, bridgeFile: bridge.file, timeouts: { connect: 300, idle: 2000, retry: 100, reconcile: 100, stall: 50 } });
		const noop = new NoopPorts();
		engine2 = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: agents2, runner: noop, workspaces: noop });
		engine2.setFlows([FLOW], 'f', true);
		engine2.setPoolSlots([{ id: 's1', name: 'clone', path: place, kind: 'clone-pool' }]);
		engine2.restore(saved);
		cleanups.push(() => agents2.dispose());
		bridge.queuedOnConnect.push({ type: 'report', terminal: 't_1', replyId: 'r2', tool: 'complete_step', args: { summary: 'built' } });
		agents2.start();
		await until(() => bridge.replies.some(r => r.replyId === 'r2'));
		expect({ ok: bridge.replies.find(r => r.replyId === 'r2')!.ok, step: engine2.getTask(id)!.step }).toEqual({ ok: true, step: 'test' });
	});

	test('an answer to ask_human given while the agent is still working is sent when the turn ends', async () => {
		const { engine, bridge, id } = await setup();
		engine.start(id, { agent: 'claude' });
		await started(engine, id);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'working' });
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'q', tool: 'ask_human', args: { question: 'どっち？', options: ['A', 'B'] } });
		await until(() => engine.getTask(id)!.status === 'question');
		engine.answer(id, engine.getTask(id)!.question!.id, { optionIndex: 0 });
		await new Promise(r => setTimeout(r, 50));
		expect(bridge.routes().includes('/v1/send')).toBe(false);
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.routes().includes('/v1/send'));
		expect({ text: bridge.requests.find(r => r.route === '/v1/send')!.body.text, status: engine.getTask(id)!.status }).toEqual({ text: 'A', status: 'working' });
	});
});

/** draft-pr が使う GitHub の口の偽物。呼ばれた順に calls へ残す。 */
function fakeGitHub(existing: { number: number; title: string } | undefined, listDelayMs = 0) {
	const calls: string[] = [];
	const github = {
		async findOpenPullRequest(owner: string, repo: string, branch: string) {
			calls.push(`list ${owner}/${repo} ${branch}`);
			if (listDelayMs) {
				await new Promise(r => setTimeout(r, listDelayMs));
			}
			return existing ? { number: existing.number, url: `https://github.com/${owner}/${repo}/pull/${existing.number}`, title: existing.title, draft: true } : undefined;
		},
		async createDraftPullRequest(owner: string, repo: string, head: string, title: string, body: string) {
			calls.push(`create ${owner}/${repo} ${head} ${title} ${body.split('\n')[0]}`);
			return { number: 42, url: `https://github.com/${owner}/${repo}/pull/42`, title, draft: true };
		},
	};
	return { github, calls };
}

describe('CommandRunner: approval', () => {
	/** コマンドだけのフローを始める。コマンドは作業場所に `ran` を作る。 */
	async function startCommand(approvals: (string | number)[], command = 'echo x > ran') {
		const context = await setup(true);
		context.bridge.approvals = approvals;
		context.engine.setFlows([{ ...FLOW, scope: 'team', steps: [{ id: 'test', name: 'テスト', kind: 'run', run: 'command', command }] } as unknown as ITaskBoardFlow], 'f', true);
		context.engine.start(context.id, { agent: 'claude' });
		const asked = () => context.bridge.requests.filter(request => request.route === '/v1/command-approval').map(request => request.body);
		return { ...context, asked, ran: () => existsSync(path.join(context.place, 'ran')), task: () => context.engine.getTask(context.id)! };
	}

	test('a command runs only after Para Code approved its full text', async () => {
		const { bridge, asked, ran, task, place } = await startCommand([403, 503, 'pending']);
		await until(() => asked().length >= 4);
		const before = { ran: ran(), status: task().status, log: task().log.filter(line => line.includes('（')).length };
		bridge.approvals = ['approved'];
		await until(() => ran());
		const { requestId, ...body } = asked()[0];
		expect({ before, ids: new Set(asked().map(request => request.requestId)).size, id: typeof requestId, body }).toEqual({
			before: { ran: false, status: 'working', log: 2 },
			ids: 1,
			id: 'string',
			body: { repoPath: place, place, command: 'echo x > ran', step: { flowId: 'f', flowName: 'f', stepId: 'test', stepName: 'テスト', source: 'team' } },
		});
	});

	test('a command that is not approved, in an untrusted folder, with hidden characters or too long to show in full fails with the reason', async () => {
		const results = [];
		for (const [approvals, command] of [[['not-approved']], [['not-trusted']], [['approved'], 'echo x > ran #\u202e'], [['approved'], `echo x > ran${'\n'.repeat(9000)}:`]] as [string[], string?][]) {
			const { task, ran } = await startCommand(approvals, command);
			await until(() => task().status === 'failed');
			results.push([task().error?.slice(0, 20), ran()]);
		}
		expect(results).toEqual([
			['Para Code のウィンドウで「実行', false],
			['リポジトリのフォルダが信頼されていないの', false],
			['コマンドに表示できない文字（タブなどの制', false],
			['コマンドが長すぎて全部を見せられないので', false],
		]);
	});

	test('a command stopped while it waits for approval does not run when it is approved later', async () => {
		const { engine, bridge, id, asked, ran } = await startCommand(['pending']);
		await until(() => asked().length >= 1);
		engine.cancel(id);
		bridge.approvals = ['approved'];
		await new Promise(resolve => setTimeout(resolve, 200));
		expect({ ran: ran(), status: engine.getTask(id)!.status }).toEqual({ ran: false, status: 'todo' });
	});
});

describe('CommandRunner', () => {
	test('runs the command in the workspace and fails on a non-zero exit code', async () => {
		const { engine, bridge, id } = await setup(true);
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.activities.some(a => a.label.includes('始めました')));
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r1', tool: 'complete_step', args: { summary: 'a' } });
		await until(() => engine.getTask(id)!.step === 'build');
		bridge.emit({ type: 'status', terminal: 't_1', status: 'idle' });
		await until(() => bridge.routes().includes('/v1/send'));
		bridge.emit({ type: 'report', terminal: 't_1', replyId: 'r2', tool: 'complete_step', args: { summary: 'b' } });
		await until(() => engine.getTask(id)!.status === 'failed');
		const task = engine.getTask(id)!;
		expect({ step: task.step, error: task.error, ok: task.log.some(l => l.trim() === 'ok') }).toEqual({ step: 'test', error: '終了コード 3', ok: true });
	});

	test('draft-pr pushes the branch and creates a draft PR that closes the issue in another repository', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const origin = path.join(dir, 'origin.git');
		const work = path.join(dir, 'work');
		const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
		mkdirSync(work);
		run(dir, 'init', '--bare', '-q', origin);
		run(work, 'init', '-q', '-b', 'main');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
		run(work, 'remote', 'add', 'origin', origin);
		run(work, 'push', '-q', 'origin', 'main');
		run(work, 'fetch', '-q', 'origin');
		run(work, 'switch', '-q', '-c', 'para/7-x');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
		const { github, calls } = fakeGitHub(undefined);

		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => work, repoPath: work, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: (_t, _s, branch) => Promise.resolve({ branch: 'para/7-x' }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: work, kind: 'clone-pool' }]);
		engine.syncIntake([{ issue: { owner: 'o', repo: 'issues', number: 7, url: '' }, title: 'X', labels: [], assignees: [] }]);
		engine.start('gh:o/issues#7', { agent: 'claude' });
		await until(() => engine.getTask('gh:o/issues#7')!.pr !== undefined, 4000);
		expect({
			pr: engine.getTask('gh:o/issues#7')!.pr?.number,
			pushed: run(origin, 'branch', '--list', 'para/7-x').toString().trim(),
			calls,
		}).toEqual({ pr: 42, pushed: 'para/7-x', calls: ['list o/code para/7-x', 'create o/code para/7-x X Closes o/issues#7'] });
	}, 20000);

	test.each([[true, ''], [false, 'pre-push']])('draft-pr pushes without hooks from the branch of a pull request from a fork, and with them from our own', async (fork, expected) => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const origin = path.join(dir, 'origin.git');
		const work = path.join(dir, 'work');
		const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
		mkdirSync(work);
		run(dir, 'init', '--bare', '-q', origin);
		run(work, 'init', '-q', '-b', 'main');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
		run(work, 'remote', 'add', 'origin', origin);
		run(work, 'push', '-q', 'origin', 'main');
		run(work, 'fetch', '-q', 'origin');
		run(work, 'switch', '-q', '-c', 'para/7-x');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
		const log = path.join(dir, 'log');
		mkdirSync(path.join(work, '.para', 'hooks'), { recursive: true });
		writeFileSync(path.join(work, '.para', 'hooks', 'pre-push'), `#!/bin/sh\necho pre-push >> '${log}'\n`, { mode: 0o755 });
		run(work, 'config', 'core.hooksPath', '.para/hooks');
		if (fork) {
			run(work, 'config', 'branch.para/7-x.paradisForkPullRequest', '7');
		}
		const { github } = fakeGitHub(undefined);

		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => work, repoPath: work, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: (_t, _s, branch) => Promise.resolve({ branch: 'para/7-x' }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: work, kind: 'clone-pool' }]);
		engine.syncIntake([{ issue: { owner: 'o', repo: 'issues', number: 7, url: '' }, title: 'X', labels: [], assignees: [] }]);
		engine.start('gh:o/issues#7', { agent: 'claude' });
		await until(() => engine.getTask('gh:o/issues#7')!.pr !== undefined, 4000);
		expect({
			pushed: run(origin, 'branch', '--list', 'para/7-x').toString().trim(),
			hooks: existsSync(log) ? readFileSync(log, 'utf8').trim() : '',
		}).toEqual({ pushed: 'para/7-x', hooks: expected });
	}, 20000);

	test('draft-pr pushes new commits to an existing PR instead of skipping them', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const origin = path.join(dir, 'origin.git');
		const work = path.join(dir, 'work');
		const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
		mkdirSync(work);
		run(dir, 'init', '--bare', '-q', origin);
		run(work, 'init', '-q', '-b', 'main');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
		run(work, 'remote', 'add', 'origin', origin);
		run(work, 'push', '-q', 'origin', 'main');
		run(work, 'fetch', '-q', 'origin');
		run(work, 'switch', '-q', '-c', 'para/7-x');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
		run(work, 'push', '-q', 'origin', 'para/7-x');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'rework');
		const { github, calls } = fakeGitHub({ number: 42, title: 'X' });
		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => work, repoPath: work, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: () => Promise.resolve({ branch: 'para/7-x' }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: work, kind: 'clone-pool' }]);
		engine.syncIntake([{ issue: { owner: 'o', repo: 'issues', number: 7, url: '' }, title: 'X', labels: [], assignees: [] }]);
		const id = 'gh:o/issues#7';
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.pr !== undefined, 10000);
		expect({
			pr: engine.getTask(id)!.pr?.number,
			remoteHead: run(origin, 'log', '-1', '--format=%s', 'para/7-x').toString().trim(),
			created: calls.some(c => c.startsWith('create')),
		}).toEqual({ pr: 42, remoteHead: 'rework', created: false });
	}, 20000);

	const prAfterRemoteMoved = async (localCommit: boolean) => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const origin = path.join(dir, 'origin.git');
		const work = path.join(dir, 'work');
		const other = path.join(dir, 'other');
		const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
		const commit = (cwd: string, m: string) => run(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', m);
		mkdirSync(work);
		run(dir, 'init', '--bare', '-q', origin);
		run(work, 'init', '-q', '-b', 'main');
		commit(work, 'base');
		run(work, 'remote', 'add', 'origin', origin);
		run(work, 'push', '-q', 'origin', 'main');
		run(work, 'fetch', '-q', 'origin');
		run(work, 'switch', '-q', '-c', 'para/7-x');
		commit(work, 'first');
		run(work, 'push', '-q', 'origin', 'para/7-x');
		// 別の場所（GitHub の Update branch の代わり）でリモートのブランチだけを進める
		run(dir, 'clone', '-q', '-b', 'para/7-x', origin, other);
		commit(other, 'remote only');
		run(other, 'push', '-q', 'origin', 'para/7-x');
		if (localCommit) {
			commit(work, 'local');
		}
		const { github } = fakeGitHub({ number: 42, title: 'X' });
		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => work, repoPath: work, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: () => Promise.resolve({ branch: 'para/7-x' }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: work, kind: 'clone-pool' }]);
		engine.syncIntake([{ issue: { owner: 'o', repo: 'issues', number: 7, url: '' }, title: 'X', labels: [], assignees: [] }]);
		const id = 'gh:o/issues#7';
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.pr !== undefined || engine.getTask(id)!.status === 'failed', 10000);
		return { pr: engine.getTask(id)!.pr?.number, error: engine.getTask(id)!.error, remoteHead: run(origin, 'log', '-1', '--format=%s', 'para/7-x').toString().trim() };
	};

	test('draft-pr reuses an existing PR without pushing when only the remote moved', async () => {
		expect(await prAfterRemoteMoved(false)).toEqual({ pr: 42, error: undefined, remoteHead: 'remote only' });
	}, 20000);

	test('draft-pr stops with a clear message when both the remote and the place moved', async () => {
		expect(await prAfterRemoteMoved(true)).toEqual({ pr: undefined, error: 'リモートの para/7-x に、手元に無いコミットが 1 件あります。取り込んでからやり直してください', remoteHead: 'remote only' });
	}, 20000);

	test('draft-pr stops before push when the place has uncommitted changes or no commits of its own', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const origin = path.join(dir, 'origin.git');
		const work = path.join(dir, 'work');
		const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
		mkdirSync(work);
		run(dir, 'init', '--bare', '-q', origin);
		run(work, 'init', '-q', '-b', 'main');
		run(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
		run(work, 'remote', 'add', 'origin', origin);
		run(work, 'push', '-q', 'origin', 'main');
		run(work, 'fetch', '-q', 'origin');
		run(work, 'switch', '-q', '-c', 'para/7-x');
		mkdirSync(path.join(work, '.para'));
		writeFileSync(path.join(work, '.para', 'plan.md'), 'plan');
		writeFileSync(path.join(work, 'a.txt'), 'a');
		const { github, calls } = fakeGitHub(undefined);
		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => work, repoPath: work, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: () => Promise.resolve({ branch: 'para/7-x' }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: work, kind: 'clone-pool' }]);
		engine.syncIntake([{ issue: { owner: 'o', repo: 'issues', number: 7, url: '' }, title: 'X', labels: [], assignees: [] }]);
		const id = 'gh:o/issues#7';
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.status === 'failed', 10000);
		const dirty = { uncommitted: engine.getTask(id)!.uncommitted };
		rmSync(path.join(work, 'a.txt'));
		engine.retry(id);
		await until(() => engine.getTask(id)!.status === 'failed' && !engine.getTask(id)!.uncommitted, 10000);
		expect({ ...dirty, error: engine.getTask(id)!.error, pushed: run(origin, 'branch', '--list', 'para/7-x').toString().trim(), ghCreate: calls.some(c => c.startsWith('create')) }).toEqual({
			uncommitted: ['a.txt'],
			error: 'origin/main より先のコミットがありません',
			pushed: '',
			ghCreate: false,
		});
	}, 20000);

	test('draft-pr that hits the GitHub rate limit says so and when it resumes', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		execFileSync('git', ['init', '-q', '-b', 'para/1-x'], { cwd: dir });
		const resumeAt = new Date(2030, 0, 1, 9, 30).getTime();
		const github = {
			findOpenPullRequest: () => Promise.reject(new GitHubError('GitHub rate limit (429)', 429, 'budget', resumeAt)),
			createDraftPullRequest: () => Promise.reject(new Error('not called')),
		};
		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => dir, repoPath: dir, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: (_t, _s, branch) => Promise.resolve({ branch }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: dir, kind: 'clone-pool' }]);
		const id = engine.addTask({ title: 'X' });
		engine.start(id, { agent: 'claude' });
		await until(() => engine.getTask(id)!.status === 'failed');
		expect(engine.getTask(id)!.error).toBe('PR を探せませんでした: GitHub の利用上限に当たったので呼び出しを止めています（09:30 ごろ再開）。再開した後にやり直してください');
	}, 20000);

	test('cancelling while draft-pr is checking for an existing PR stops before push and create', async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), 'tb-pr-'));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		execFileSync('git', ['init', '-q', '-b', 'para/1-x'], { cwd: dir });
		execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: dir });
		const { github, calls } = fakeGitHub(undefined, 2000);
		const flow = { ...FLOW, steps: [{ id: 'pr', name: 'PR', kind: 'run', run: 'draft-pr' }] } as unknown as ITaskBoardFlow;
		let engine!: TaskBoardEngine;
		const runner = new CommandRunner({ engine: () => engine, placePath: () => dir, repoPath: dir, approve: async () => undefined, repo: { owner: 'o', repo: 'code' }, github });
		engine = new TaskBoardEngine({ clock: Date.now, newId: () => Math.random().toString(36).slice(2), agents: { startStep() { }, answer() { }, sendInput() { }, sendKey() { }, stop() { } }, runner, workspaces: { prepare: (_t, _s, branch) => Promise.resolve({ branch }), release: () => Promise.resolve() } });
		engine.setFlows([flow], 'f', true);
		engine.setPoolSlots([{ id: 's1', name: 'w', path: dir, kind: 'clone-pool' }]);
		const id = engine.addTask({ title: 'X' });
		engine.start(id, { agent: 'claude' });
		await until(() => calls.length > 0);
		engine.cancel(id);
		await new Promise(r => setTimeout(r, 2500));
		expect({ step: engine.getTask(id)!.step, calls: calls.map(c => c.split(' ')[0]) }).toEqual({ step: 'todo', calls: ['list'] });
	}, 20000);
});
