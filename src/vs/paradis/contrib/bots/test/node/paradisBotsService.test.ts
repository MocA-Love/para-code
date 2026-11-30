/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IParadisMcpToolCallContext, ParadisMcpCallerKind } from '../../../agentBrowser/common/paradisMcpToolProvider.js';
import { IParadisHumanAskSnapshot } from '../../../humanAsk/common/paradisHumanAsk.js';
import { ParadisHumanAskLedger } from '../../../humanAsk/common/paradisHumanAskLedger.js';
import { ParadisHumanAskService } from '../../../humanAsk/node/paradisHumanAskChannel.js';
import { EMPTY_PARADIS_BOT_ITEMS_STATE, IParadisBotItemsState } from '../../common/paradisBotItems.js';
import { EMPTY_PARADIS_BOTS_STATE, IParadisBotsState } from '../../common/paradisBots.js';
import { IParadisBotsSnapshot } from '../../common/paradisBotsApi.js';
import { EMPTY_PARADIS_BOT_PANES_STATE, IParadisBotPanesState, PARADIS_BOT_LAUNCH_TTL_MS } from '../../node/paradisBotPanes.js';
import { paradisBotIdeActionRefusal, paradisBotPatrolToolRefusal } from '../../node/paradisBotManageToolProvider.js';
import { ParadisBotToolProvider } from '../../node/paradisBotToolProvider.js';
import { ParadisBotsService } from '../../node/paradisBotsService.js';
import { ParadisStructuredAgentPanes } from '../../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisPeerProcessProbe, IParadisProcessInfo, paradisClassifyPeer } from '../../../agentBrowser/node/paradisCdpPeerResolver.js';
import { paradisCallerIsFromConfinedPane } from '../../../agentBrowser/node/paradisConfinedPaneCaller.js';
import { IParadisBotsJsonFile } from '../../node/paradisBotsStore.js';

/** メモリの保存先。`failing` を立てると書き込みが失敗する。 */
class MemoryFile<T> implements IParadisBotsJsonFile<T> {
	failing = false;
	writes = 0;
	constructor(public state: T) { }
	async read() {
		return { state: this.state };
	}
	async write(state: T) {
		if (this.failing) {
			throw new Error('disk full');
		}
		this.writes++;
		this.state = state;
	}
}

interface IHarness {
	readonly service: ParadisBotsService;
	readonly humanAsk: ParadisHumanAskService;
	readonly tools: ParadisBotToolProvider;
	readonly botsFile: MemoryFile<IParadisBotsState>;
	readonly itemsFile: MemoryFile<IParadisBotItemsState>;
	readonly panesFile: MemoryFile<IParadisBotPanesState>;
	readonly hooks: Emitter<{ token: string; event: string; observedExit?: true }>;
	readonly clock: { now: number };
	/** Bot の機能（試験中の設定）。 */
	readonly settings: { enabled: boolean };
	/** 構造化した会話の子の身元の表（トークンは `structured-<番号>`）。 */
	readonly structured: ParadisStructuredAgentPanes;
	/** 道具を呼び、結果の JSON（失敗なら `error: 文`）を返す。 */
	call(paneToken: string, name: string, args?: unknown, caller?: ParadisMcpCallerKind | 'none'): Promise<Record<string, unknown>>;
	/** Bot を作り、ペイン `pane-<名前>` を結び付ける。Bot の id を返す。 */
	bot(name: string): Promise<string>;
}

function harness(store: Pick<DisposableStore, 'add'>, files?: { botsFile: MemoryFile<IParadisBotsState>; itemsFile: MemoryFile<IParadisBotItemsState>; panesFile?: MemoryFile<IParadisBotPanesState> }, itemsByteLimit?: number, revealTimeoutMs?: number): IHarness {
	const clock = { now: 1_000 };
	const botsFile = files?.botsFile ?? new MemoryFile(EMPTY_PARADIS_BOTS_STATE);
	const itemsFile = files?.itemsFile ?? new MemoryFile(EMPTY_PARADIS_BOT_ITEMS_STATE);
	const panesFile = files?.panesFile ?? new MemoryFile(EMPTY_PARADIS_BOT_PANES_STATE);
	const humanAsk = store.add(new ParadisHumanAskService(new ParadisHumanAskLedger(() => clock.now)));
	const hooks = store.add(new Emitter<{ token: string; event: string; observedExit?: true }>());
	const settings = { enabled: true };
	let ids = 0;
	let structuredIds = 0;
	const structured = store.add(new ParadisStructuredAgentPanes(100, () => false, () => `structured-${++structuredIds}`, async () => undefined));
	const service = store.add(new ParadisBotsService(botsFile, itemsFile, humanAsk, new NullLogService(), { now: () => clock.now, uuid: () => `id${++ids}`, hookEvents: hooks.event, panesFile, enabled: () => settings.enabled, structuredPanes: structured, ...(itemsByteLimit !== undefined ? { itemsByteLimit } : {}), ...(revealTimeoutMs !== undefined ? { revealTimeoutMs } : {}) }));
	const tools = new ParadisBotToolProvider(service, () => settings.enabled);
	const context = (caller: ParadisMcpCallerKind): IParadisMcpToolCallContext => ({
		callOwningWindow: async () => ({ ok: false, error: 'unused' }),
		getPaneAgentStatus: () => undefined,
		getUnconfirmedRelease: () => undefined,
		hasAgentHookHistory: () => false,
		classifyCaller: async () => caller,
	});
	return {
		service, humanAsk, tools, botsFile, itemsFile, panesFile, hooks, clock, settings, structured,
		async call(paneToken, name, args, caller = 'pane') {
			const result = await tools.callTool(paneToken, name, args, undefined, caller === 'none' ? undefined : context(caller)) as { content: { text: string }[]; isError?: boolean };
			return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
		},
		async bot(name) {
			const created = await service.createBot({ name, agent: 'claude' });
			assert.ok(created.ok);
			const launchId = service.issueLaunch(created.value.id, 'chat');
			assert.ok(launchId !== undefined && service.reportLaunch(launchId, `pane-${name}`));
			return created.value.id;
		},
	};
}

const asks = (snapshot: IParadisHumanAskSnapshot) => snapshot.entries.map(entry => `${entry.key} ${entry.state}${entry.resolution?.surface ? ` by ${entry.resolution.surface}: ${entry.resolution.summary}` : ''}`);

const ASK_ARGS = { number: 1, status: 'needs_you', comment: 'セッションの扱いを決めてください', questions: [{ question: '全員をログアウトさせますか?', options: [{ label: 'させる' }, { label: '残す' }], recommended: '残す' }] };

suite('Paradis bots service', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('保存して読み戻す: Bot・項目・番号の続きが残り、結び付けは残らない', async () => {
		const first = harness(store);
		const botId = await first.bot('リリース係');
		await first.call('pane-リリース係', 'bot_item_add', { title: 'ログインの不具合を直す', done_means: 'テストが通る' });
		await first.call('pane-リリース係', 'bot_item_update', { number: 1, comment: '原因が分かった' });

		// ペインとの結び付けの保存（panes.json）が無ければ、前のペインはもう Bot ではない
		const second = harness(store, { botsFile: first.botsFile, itemsFile: first.itemsFile });
		await second.service.ready;
		const reopened = await second.call('pane-リリース係', 'bot_item_list');
		const launchId = second.service.issueLaunch(botId, 'chat');
		assert.ok(launchId !== undefined && second.service.reportLaunch(launchId, 'pane-new'));
		const added = await second.call('pane-new', 'bot_item_add', { title: '二つ目' });
		const shown = await second.call('pane-new', 'bot_item_show', { number: 1 });
		assert.deepStrictEqual({
			bots: second.service.getSnapshot().bots.map(bot => [bot.id, bot.name, bot.folder, bot.openItems]),
			reopened,
			added,
			shown: { title: shown.title, done_means: shown.done_means, events: (shown.events as { kind: string; text?: string }[]).map(event => `${event.kind}${event.text ? `: ${event.text}` : ''}`) },
		}, {
			bots: [['id1', 'リリース係', 'bot', 2]],
			reopened: { error: 'This terminal is not a Para Code bot, so the bot item tools do nothing here. Only a terminal that Para Code started for a bot can use them.' },
			added: { number: 2, status: 'working', last_event: 1 },
			shown: { title: 'ログインの不具合を直す', done_means: 'テストが通る', events: ['made', 'commented: 原因が分かった'] },
		});
	});

	test('isBotPane と Bot の制限: Bot として起動したペインだけ。Bot の機能をオフにしても、結び付いたペインの間は外れない', async () => {
		const h = harness(store);
		await h.service.ready;
		const botId = await h.bot('見張り係');
		assert.ok(h.service.reportLaunch(h.service.issueLaunch(botId, 'patrol')!, 'pane-patrol'));
		const ideRefusal = paradisBotIdeActionRefusal(h.service);
		const patrolRefusal = paradisBotPatrolToolRefusal(h.service);
		const check = async () => ({
			bot: h.service.isBotPane('pane-見張り係'), other: h.service.isBotPane('pane-other'), empty: h.service.isBotPane(''),
			refused: [(await ideRefusal('pane-見張り係', 'launch_agent')) !== undefined, (await ideRefusal('pane-patrol', 'create_terminal')) !== undefined, (await patrolRefusal('pane-patrol', 'click')) !== undefined, (await ideRefusal('pane-other', 'launch_agent')) !== undefined],
		});
		const on = await check();
		// Bot のエージェントが settings.json で機能をオフにしても、制限は外れない。ウィンドウはこのハッシュで Bot のペインを閉じる
		h.settings.enabled = false;
		const off = await check();
		assert.deepStrictEqual({ on, off, allPaneHashes: h.service.allPaneHashes().length }, {
			on: { bot: true, other: false, empty: false, refused: [true, true, true, false] },
			off: { bot: true, other: false, empty: false, refused: [true, true, true, false] },
			allPaneHashes: 2,
		});
	});

	test('偽の TerminalExit（agent-hook の HTTP から届く、observedExit の無いもの）では結び付けも制限も外れず、Para Code が見た終了では外れる', async () => {
		const h = harness(store);
		await h.service.ready;
		const botId = await h.bot('会話係');
		assert.ok(h.service.reportLaunch(h.service.issueLaunch(botId, 'patrol')!, 'pane-patrol'));
		const ideRefusal = paradisBotIdeActionRefusal(h.service);
		const patrolRefusal = paradisBotPatrolToolRefusal(h.service);
		const state = async () => ({
			chat: [h.service.isBotPane('pane-会話係'), (await ideRefusal('pane-会話係', 'launch_agent')) !== undefined],
			patrol: [h.service.isBotPane('pane-patrol'), h.service.purposeOfPane('pane-patrol'), (await ideRefusal('pane-patrol', 'send_terminal_input')) !== undefined, (await patrolRefusal('pane-patrol', 'click')) !== undefined],
		});
		h.hooks.fire({ token: 'pane-patrol', event: 'UserPromptSubmit' });
		const working = h.service.getSnapshot().bots[0].activity;
		// エージェントが自分のトークンで送った TerminalExit（hook のバスには observedExit の無いイベントとして流れる）。
		// 結び付けは残し、表示だけ作業中ではなくする
		h.hooks.fire({ token: 'pane-会話係', event: 'TerminalExit' });
		h.hooks.fire({ token: 'pane-patrol', event: 'TerminalExit' });
		const forged = { ...await state(), activity: [working, h.service.getSnapshot().bots[0].activity] };
		// ウィンドウが終了を知らせたもの（notifyTerminalExit だけが observedExit を付ける）
		h.hooks.fire({ token: 'pane-会話係', event: 'TerminalExit', observedExit: true });
		h.hooks.fire({ token: 'pane-patrol', event: 'TerminalExit', observedExit: true });
		assert.deepStrictEqual({ forged, observed: await state() }, {
			forged: { chat: [true, true], patrol: [true, 'patrol', true, true], activity: ['patrolling', 'idle'] },
			observed: { chat: [false, false], patrol: [false, undefined, false, false] },
		});
	});

	// ---- 構造化した会話の子（ペインを持たない claude・codex app-server。paradisStructuredAgentPanes.ts） ----------------
	// ペインの Bot の上の 2 つのテストと同じ組を、子プロセスの身元で通す

	test('構造化した会話の子: isBotPane・IDE の操作を断る・見回りの読むだけ・Bot の道具が、ペインの Bot と同じに効く。機能をオフにしても外れない', async () => {
		const h = harness(store);
		await h.service.ready;
		const created = await h.service.createBot({ name: '会話係', agent: 'claude' });
		assert.ok(created.ok);
		const botId = created.value.id;
		const chat = h.service.registerStructuredChild(botId, 'chat')!;
		const patrol = h.service.registerStructuredChild(botId, 'patrol', { limited: true })!;
		const chatToken = chat.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const patrolToken = patrol.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const ideRefusal = paradisBotIdeActionRefusal(h.service);
		const patrolRefusal = paradisBotPatrolToolRefusal(h.service);
		const check = async () => ({
			bot: [h.service.isBotPane(chatToken), h.service.isBotPane(patrolToken), h.service.isBotPane('pane-other')],
			refused: [
				(await ideRefusal(chatToken, 'create_terminal')) !== undefined,
				(await ideRefusal(chatToken, 'launch_agent')) !== undefined,
				(await ideRefusal(chatToken, 'send_terminal_input')) !== undefined,
				(await ideRefusal(patrolToken, 'create_terminal')) !== undefined,
				(await patrolRefusal(patrolToken, 'click')) !== undefined,
				(await patrolRefusal(chatToken, 'click')) !== undefined,
				(await ideRefusal('pane-other', 'launch_agent')) !== undefined,
			],
		});
		const on = await check();
		h.settings.enabled = false;
		const off = await check();
		h.settings.enabled = true;
		// Bot の道具は子のトークンから引く（引数で Bot を名乗らない）。見回りの子は項目を書けない
		const added = await h.call(chatToken, 'bot_item_add', { title: '子から足した項目' });
		const patrolAdd = String((await h.call(patrolToken, 'bot_item_add', { title: 'x' })).error).slice(0, 30);
		assert.deepStrictEqual({ on, off, added, patrolAdd, owners: h.service.listItems().map(item => [item.botId, item.title]), purposes: [h.service.purposeOfPane(chatToken), h.service.purposeOfPane(patrolToken)] }, {
			on: { bot: [true, true, false], refused: [true, true, true, true, true, false, false] },
			off: { bot: [true, true, false], refused: [true, true, true, true, true, false, false] },
			added: { number: 1, status: 'working', last_event: 1 },
			patrolAdd: 'This is a look-around, which o',
			owners: [[botId, '子から足した項目']],
			purposes: ['chat', 'patrol'],
		});
		chat.dispose();
		patrol.dispose();
	});

	test('構造化した会話の子: 偽の終わり（hook の TerminalExit・SessionEnd・ウィンドウの releasePane）と Bot の削除では外れず、起こした側が見た本物の終わりで外れる', async () => {
		const h = harness(store);
		await h.service.ready;
		const created = await h.service.createBot({ name: '会話係', agent: 'claude' });
		assert.ok(created.ok);
		const botId = created.value.id;
		const child = h.service.registerStructuredChild(botId, 'chat')!;
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.ok(child.attach(500));
		const ideRefusal = paradisBotIdeActionRefusal(h.service);
		const state = async () => [h.service.isBotPane(token), (await ideRefusal(token, 'launch_agent')) !== undefined, h.structured.has(token), h.structured.hasPid(500)];
		const started = await state();
		// 子のエージェントが自分のトークンで送れるもの（agent-hook の HTTP）と、ウィンドウの口（子のトークンはどのウィンドウも持たない）
		h.hooks.fire({ token, event: 'SessionEnd' });
		h.hooks.fire({ token, event: 'TerminalExit' });
		h.hooks.fire({ token, event: 'TerminalExit', observedExit: true });
		h.service.releasePane(token);
		const forged = await state();
		// Bot を消しても、子が生きている間は制限を残す（子は起こした側が止める）
		assert.ok((await h.service.removeBot(botId)).ok);
		const removed = await state();
		child.dispose();
		const exited = await state();
		child.dispose();
		assert.deepStrictEqual({ started, forged, removed, exited, again: child.attach(600) }, {
			started: [true, true, true, true],
			forged: [true, true, true, true],
			removed: [true, true, true, true],
			exited: [false, false, false, false],
			again: false,
		});
	});

	test('構造化した会話の子: Bot を消しても、見回りの子と読むだけに制限した子は本物の終わりまで読むだけ・IDE の操作の拒否のまま', async () => {
		const h = harness(store);
		await h.service.ready;
		const created = await h.service.createBot({ name: '見張り係', agent: 'claude' });
		assert.ok(created.ok);
		const botId = created.value.id;
		const patrol = h.service.registerStructuredChild(botId, 'patrol')!;
		const limited = h.service.registerStructuredChild(botId, 'chat', { limited: true })!;
		const tokens = [patrol.env()[PARADIS_PANE_TOKEN_ENV_VAR], limited.env()[PARADIS_PANE_TOKEN_ENV_VAR]];
		const ideRefusal = paradisBotIdeActionRefusal(h.service);
		const patrolRefusal = paradisBotPatrolToolRefusal(h.service);
		const state = async () => {
			const rows = [];
			for (const token of tokens) {
				rows.push([
					h.service.isBotPane(token),
					(await patrolRefusal(token, 'click')) !== undefined,
					(await patrolRefusal(token, 'fill')) !== undefined,
					(await patrolRefusal(token, 'take_snapshot')) !== undefined,
					(await ideRefusal(token, 'launch_agent')) !== undefined,
					(await h.call(token, 'bot_item_add', { title: 'x' })).error !== undefined,
				]);
			}
			return rows;
		};
		const before = await state();
		assert.ok((await h.service.removeBot(botId)).ok);
		const removed = await state();
		patrol.dispose();
		limited.dispose();
		const exited = await state();
		assert.deepStrictEqual({ before, removed, exited }, {
			before: [[true, true, true, false, true, true], [true, true, true, false, true, true]],
			removed: [[true, true, true, false, true, true], [true, true, true, false, true, true]],
			exited: [[false, false, false, false, false, true], [false, false, false, false, false, true]],
		});
	});

	test('構造化した会話の子が開いている Bot を別のウィンドウから開くと、待たずに断り、同じ会話でターミナルを起こさない', async () => {
		// 前に出す依頼の待ちを長くして、待たずに返ることを確かめる
		const h = harness(store, undefined, undefined, 60_000);
		await h.service.ready;
		const created = await h.service.createBot({ name: '会話係', agent: 'claude' });
		assert.ok(created.ok);
		const botId = created.value.id;
		const child = h.service.registerStructuredChild(botId, 'chat')!;
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const reveals: string[] = [];
		const listener = h.service.onDidRequestReveal(request => reveals.push(request.botId));
		const startedAt = Date.now();
		const reveal = await h.service.requestReveal(botId);
		const waited = Date.now() - startedAt;
		const launch = await h.service.requestLaunch(botId, 'chat');
		assert.deepStrictEqual({ reveal, quick: waited < 1_000, reveals, launch: launch.ok ? 'launched' : launch.code, restricted: h.service.restrictedBotIdOfPane(token), stillChat: h.service.purposeOfPane(token) }, {
			reveal: false, quick: true, reveals: [], launch: 'already_open', restricted: botId, stillChat: 'chat',
		});
		listener.dispose();
		child.dispose();
	});

	test('構造化した会話の子: 会話は 1 つの Bot に 1 つだけ（ペインの会話と互いに断る）。機能がオフでは身元を出さない', async () => {
		const h = harness(store);
		await h.service.ready;
		const a = await h.bot('A');
		const created = await h.service.createBot({ name: 'B', agent: 'codex' });
		assert.ok(created.ok);
		const b = created.value.id;
		const child = h.service.registerStructuredChild(b, 'chat')!;
		const launchId = h.service.issueLaunch(b, 'chat');
		const refusals = {
			paneOpen: h.service.registerStructuredChild(a, 'chat'),
			childOpen: h.service.registerStructuredChild(b, 'chat'),
			paneAfterChild: launchId === undefined ? 'not-issued' : h.service.reportLaunch(launchId, 'pane-B'),
		};
		h.settings.enabled = false;
		const disabled = h.service.registerStructuredChild(b, 'patrol');
		h.settings.enabled = true;
		child.dispose();
		const reopened = h.service.registerStructuredChild(b, 'chat');
		assert.deepStrictEqual({ refusals, disabled, reopened: reopened !== undefined }, {
			refusals: { paneOpen: undefined, childOpen: undefined, paneAfterChild: false },
			disabled: undefined,
			reopened: true,
		});
		reopened?.dispose();
	});

	test('構造化した会話の子: 起動時刻を読めない間も、子の孫がほかのペインのトークンを名乗ると断られる（通す側に倒れない）', async () => {
		const h = harness(store);
		await h.service.ready;
		const created = await h.service.createBot({ name: '会話係', agent: 'claude' });
		assert.ok(created.ok);
		const child = h.service.registerStructuredChild(created.value.id, 'chat')!;
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.ok(child.attach(500));
		const table: Record<number, IParadisProcessInfo> = { 500: { ppid: 100 }, 510: { ppid: 500 }, 300: { ppid: 40 } };
		const probe = (peer: number): IParadisPeerProcessProbe => ({ findPeerPids: async () => [peer], readProcess: async pid => table[pid], readTokenFromEnv: async () => undefined });
		const sources = [{ active: () => true, isConfined: async (paneToken: string) => h.service.restrictedBotIdOfPane(paneToken) !== undefined }];
		// harness の表は起動時刻を読めない（readStartKey が undefined）。許す側は子を根にせず、断る側は子を残す
		const allow = await h.structured.verifiedShellOf(token);
		const shells = [{ token: 'pane-user', shellPid: 300 }, ...h.structured.shells()];
		const refused = await paradisCallerIsFromConfinedPane('pane-user', shells, sources, ancestorPids => paradisClassifyPeer(49768, 47286, 100, { ancestorPids }, probe(510)));
		assert.deepStrictEqual({ allow: allow?.shellPid, refused }, { allow: undefined, refused: true });
		child.dispose();
	});

	test('構造化した会話の子: ほかのペインのトークンを名乗った子と孫は断られ、自分のトークンなら子そのものと孫が本人と分かる', async () => {
		const h = harness(store);
		await h.service.ready;
		const created = await h.service.createBot({ name: '会話係', agent: 'claude' });
		assert.ok(created.ok);
		const child = h.service.registerStructuredChild(created.value.id, 'chat')!;
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.ok(child.attach(500));
		// shared process 100 -> 構造化した claude 500 -> Bash の curl 510。利用者のペインの shell 300 -> エージェント 310
		const table: Record<number, IParadisProcessInfo> = { 500: { ppid: 100 }, 510: { ppid: 500 }, 300: { ppid: 40 }, 310: { ppid: 300 } };
		const probe = (peer: number): IParadisPeerProcessProbe => ({ findPeerPids: async () => [peer], readProcess: async pid => table[pid], readTokenFromEnv: async () => undefined });
		// para-browser のサーバーと同じ並び: ウィンドウのペインのシェルと、PID の分かっている子
		const shells = [{ token: 'pane-user', shellPid: 300 }, ...h.structured.shells()];
		const sources = [{ active: () => true, isConfined: async (paneToken: string) => h.service.restrictedBotIdOfPane(paneToken) !== undefined }];
		const caller = (claimed: string, peer: number) => paradisClassifyPeer(49768, 47286, 100, { ancestorPid: shells.find(shell => shell.token === claimed)?.shellPid }, probe(peer));
		const impersonation = (claimed: string, peer: number) => paradisCallerIsFromConfinedPane(claimed, shells, sources, ancestorPids => paradisClassifyPeer(49768, 47286, 100, { ancestorPids }, probe(peer)));
		assert.deepStrictEqual({
			// 名乗ったトークンの根の子孫か（IDE の操作・Bot の道具の classifyCaller）
			own: [await caller(token, 500), await caller(token, 510)],
			stolenByChild: [await caller('pane-user', 510), await impersonation('pane-user', 510), await impersonation('pane-user', 500)],
			stolenFromChild: await caller(token, 310),
			ownNotImpersonation: [await impersonation(token, 510), await impersonation('pane-user', 310)],
		}, {
			own: ['descendant', 'descendant'],
			stolenByChild: ['unknown', true, true],
			stolenFromChild: 'unknown',
			ownNotImpersonation: [false, false],
		});
		child.dispose();
	});

	test('Needs you → 「聞く・答える」に 1 件 → 回答 → 項目が作業中へ戻る', async () => {
		const h = harness(store);
		await h.bot('リリース係');
		const seen: string[][] = [];
		store.add(h.humanAsk.onDidChange(snapshot => seen.push(asks(snapshot))));
		const mail: string[] = [];
		store.add(h.service.onDidQueueMail(event => mail.push(event.uid)));

		await h.call('pane-リリース係', 'bot_item_add', { title: 'ログインの不具合を直す' });
		const asked = await h.call('pane-リリース係', 'bot_item_update', ASK_ARGS);
		await timeout(80);
		const waiting = h.humanAsk.getSnapshot();
		const needsYou = h.service.getSnapshot().bots[0].needsYou;

		h.clock.now = 5_000;
		const answered = h.humanAsk.answer('bot:id3.2', { type: 'answers', answers: [{ questionId: 'q1', optionIds: ['o2'], text: '金曜までは' }] }, 'inbox');
		await timeout(80);
		const item = h.service.getItem('id3');
		const shown = await h.call('pane-リリース係', 'bot_item_show', { number: 1, after: 3 });
		assert.deepStrictEqual({
			asked,
			waiting: [waiting.counts, waiting.entries.map(entry => [entry.key, entry.owner, entry.from, entry.questions.map(question => question.options.map(option => option.label))])],
			needsYou,
			answered: answered.ok,
			seen,
			item: [item?.status, item?.ask, item?.events.slice(-2)],
			after: [h.service.getSnapshot().bots[0].needsYou, h.humanAsk.getSnapshot().counts.total],
			mail,
			// Bot は持ち主の答えを道具で読める。読んだ分は「まだ届けていない」から外れる
			shown: shown.owner_updates,
			pendingAfterRead: h.service.pendingMail('id1'),
		}, {
			asked: { number: 1, status: 'needs_you', last_event: 3 },
			waiting: [{ total: 1, pane: 0, board: 0, bot: 1 }, [['bot:id3.2', 'bots', { title: 'リリース係', detail: '#1 ログインの不具合を直す' }, [['させる', '残す']]]]],
			needsYou: 1,
			answered: true,
			// allow-any-unicode-next-line
			seen: [['bot:id3.2 waiting'], ['bot:id3.2 answered by inbox: 残す ／ 金曜までは']],
			item: ['working', undefined, [
				{ id: 4, kind: 'commented', actor: 'owner', at: 5_000, text: '残す\n金曜までは', answers: 2, toBot: true },
				{ id: 5, kind: 'status', actor: 'owner', at: 5_000, from: 'needs_you', to: 'working' },
			]],
			after: [0, 0],
			mail: ['id3'],
			shown: [{ id: 4, kind: 'commented', actor: 'owner', at: '1970-01-01T00:00:05.000Z', text: '残す\n金曜までは', answers: 2 }],
			pendingAfterRead: [],
		});
	});

	test('聞き直し・取り下げ・一時停止・後回し・削除で、台帳の待ちが入れ替わる', async () => {
		const h = harness(store);
		const botId = await h.bot('A');
		await h.call('pane-A', 'bot_item_add', { title: '一つ目' });
		await h.call('pane-A', 'bot_item_update', ASK_ARGS);
		const waiting = () => asks(h.humanAsk.getSnapshot()).filter(line => line.endsWith('waiting'));
		const first = waiting();
		await h.call('pane-A', 'bot_item_update', { number: 1, status: 'needs_you', comment: '聞き直します', questions: [{ question: 'A と B のどちらですか?' }] });
		const again = waiting();
		// 古い問いへの答えは届かない
		const stale = h.humanAsk.answer('bot:id3.2', { type: 'answers', answers: [{ questionId: 'q1', optionIds: ['o1'] }] }, 'inbox');
		await h.service.updateBot(botId, { paused: true });
		const paused = [waiting(), h.service.getSnapshot().bots[0].needsYou, h.service.getSnapshot().bots[0].activity];
		await h.service.updateBot(botId, { paused: false });
		const resumed = waiting();
		await h.service.ownerSnooze('id3', 1_050);
		const snoozed = [waiting(), h.service.getSnapshot().bots[0].needsYou];
		h.clock.now = 1_100;
		await timeout(150);
		const woke = [waiting(), h.service.getSnapshot().bots[0].needsYou];
		await h.call('pane-A', 'bot_item_update', { number: 1, status: 'working' });
		const withdrawn = waiting();
		await h.call('pane-A', 'bot_item_update', { number: 1, status: 'needs_you' });
		const look = h.humanAsk.getSnapshot().entries.filter(entry => entry.state === 'waiting').map(entry => [entry.key, entry.questions]);
		// Bot のページから直接答えると、台帳では「取り下げ」ではなく「回答済み」になる
		await h.service.ownerComment('id3', { text: '見ました' });
		const direct = asks(h.humanAsk.getSnapshot())[0];
		await h.service.removeBot(botId);
		assert.deepStrictEqual({ first, again, stale: stale.ok, paused, resumed, snoozed, woke, withdrawn, look, removed: [waiting(), h.service.listItems(), h.service.botOfPane('pane-A')], direct }, {
			first: ['bot:id3.2 waiting'],
			again: ['bot:id3.4 waiting'],
			stale: false,
			paused: [[], 0, 'stopped'],
			resumed: ['bot:id3.4 waiting'],
			snoozed: [[], 0],
			woke: [['bot:id3.4 waiting'], 1],
			withdrawn: [],
			look: [['bot:id3.8', [{ id: 'q1', text: '一つ目', options: [], allowText: true }]]],
			removed: [[], [], undefined],
			direct: 'bot:id3.8 answered by bot: 見ました',
		});
	});

	test('起動し直し: 保存したトークンのハッシュで、同じペインが現れたら結び付けを戻す', async () => {
		const first = harness(store);
		const a = await first.bot('A');
		await first.bot('B');
		await first.call('pane-A', 'bot_item_add', { title: 'A の項目' });
		const saved = first.panesFile.state;

		const second = harness(store, first);
		await second.service.ready;
		// 現れるまでは動いているものに数えない
		const beforeSeen = second.service.getSnapshot().bots.map(bot => bot.activity);
		// 止める依頼は、まだ現れていないペインのハッシュも載せる（ウィンドウが自分のペインと照らして閉じる）
		const stops: unknown[] = [];
		store.add(second.service.onDidRequestStop(request => stops.push(request)));
		const stopped = second.service.requestStop(second.service.getSnapshot().bots[1].id);
		// 保存した結び付けで B のものになっているトークンを、A の起動として報告しても通らない
		const launchId = second.service.issueLaunch(a, 'chat');
		const stolen = launchId !== undefined && second.service.reportLaunch(launchId, 'pane-B');
		const listed = await second.call('pane-A', 'bot_item_list');
		second.hooks.fire({ token: 'pane-B', event: 'UserPromptSubmit' });
		const afterSeen = second.service.getSnapshot().bots.map(bot => [bot.name, bot.activity]);
		// 現れないまま閉じたペイン（TerminalExit）と、消した Bot の分は保存から消える
		second.hooks.fire({ token: 'pane-A', event: 'TerminalExit', observedExit: true });
		await second.service.removeBot(second.service.botOfPane('pane-B')!.id);
		assert.deepStrictEqual({
			saved: [saved.version, saved.panes.map(pane => [pane.hash, pane.purpose])],
			tokenNotSaved: JSON.stringify(saved).includes('pane-'),
			beforeSeen,
			stolen,
			stopped: [stopped, stops],
			listed: (listed.items as { title: string }[]).map(item => item.title),
			afterSeen,
			left: second.panesFile.state.panes,
		}, {
			saved: [1, [
				['1b780c2005e24c7adab28a00c48fd437c37580c140f7b9585d87f54e78b59cff', 'chat'],
				['595738e51f96f4da3b0bd4c0fa10ee3a1519a6d53e5632f5419c215b3d1740c4', 'chat'],
			]],
			tokenNotSaved: false,
			beforeSeen: ['stopped', 'stopped'],
			stolen: false,
			// 2 件目は Bot を消したときの止める依頼
			stopped: [true, [
				{ botId: 'id3', paneHashes: ['595738e51f96f4da3b0bd4c0fa10ee3a1519a6d53e5632f5419c215b3d1740c4'] },
				{ botId: 'id3', paneHashes: ['595738e51f96f4da3b0bd4c0fa10ee3a1519a6d53e5632f5419c215b3d1740c4'] },
			]],
			listed: ['A の項目'],
			afterSeen: [['A', 'idle'], ['B', 'working']],
			left: [],
		});
	});

	test('あなたの番: Bot の行の件数と「聞く・答える」の Bot の件数が一致する', async () => {
		const h = harness(store);
		await h.bot('A');
		const paused = await h.bot('B');
		await h.call('pane-A', 'bot_item_add', { title: '聞く項目' });
		await h.call('pane-A', 'bot_item_update', ASK_ARGS);
		const own = await h.call('pane-A', 'bot_item_add', { title: '持ち主が Needs you にする項目' });
		await h.service.ownerSetStatus(h.service.listItems().find(item => item.number === own.number)!.uid, 'needs_you');
		await h.call('pane-B', 'bot_item_add', { title: '止める Bot の項目' });
		await h.call('pane-B', 'bot_item_update', { ...ASK_ARGS, number: 3 });
		await h.service.updateBot(paused, { paused: true });
		const rows = h.service.getSnapshot().bots.map(bot => [bot.name, bot.needsYou]);
		assert.deepStrictEqual({ rows, ask: h.humanAsk.getSnapshot().counts.bot }, { rows: [['A', 1], ['B', 0]], ask: 1 });
	});

	test('項目の台帳の大きさの上限: Bot の書き込みは断り、持ち主の操作と Bot が閉じる書き込みは通す。超えても読める', async () => {
		const h = harness(store, undefined, 3000);
		await h.bot('A');
		const first = await h.call('pane-A', 'bot_item_add', { title: '小さい項目' });
		const big = await h.call('pane-A', 'bot_item_add', { title: '大きい項目', description: 'x'.repeat(3000) });
		const owner = await h.service.ownerComment('id3', { text: 'y'.repeat(3000) });
		const comment = await h.call('pane-A', 'bot_item_update', { number: 1, comment: '少しだけ' });
		const close = await h.call('pane-A', 'bot_item_update', { number: 1, status: 'done' });
		const reread = harness(store, h);
		await reread.service.ready;
		assert.deepStrictEqual({ first, big: String(big.error).slice(0, 44), owner: owner.ok, comment: String(comment.error).slice(0, 44), close, reread: reread.service.listItems().map(item => item.status) }, {
			first: { number: 1, status: 'working', last_event: 1 },
			big: 'Para Code\'s list of bot items is full. Close',
			owner: true,
			comment: 'Para Code\'s list of bot items is full. Close',
			close: { number: 1, status: 'done', last_event: 3 },
			reread: ['done'],
		});
	});

	test('Bot の道具と説明は、設定がオンで Bot として起動されたペインにだけ出る。オフなら問いも取り下げる', async () => {
		const h = harness(store);
		await h.bot('A');
		await h.call('pane-A', 'bot_item_add', { title: '聞く項目' });
		await h.call('pane-A', 'bot_item_update', ASK_ARGS);
		const shown = (pane?: string) => [h.tools.listTools(pane).map(tool => tool.name).length, h.tools.instructions(pane) !== undefined];
		const on = { bot: shown('pane-A'), other: shown('pane-other'), unknown: shown(undefined), asks: h.humanAsk.getSnapshot().counts.bot };
		h.settings.enabled = false;
		h.service.refresh();
		const off = { bot: shown('pane-A'), asks: h.humanAsk.getSnapshot().counts.bot, call: String((await h.call('pane-A', 'bot_item_list')).error).slice(0, 40) };
		assert.deepStrictEqual({ on, off }, {
			on: { bot: [5, true], other: [0, false], unknown: [0, false], asks: 1 },
			off: { bot: [0, false], asks: 0, call: 'Para Code bots are turned off in this Pa' },
		});
	});

	test('見回りのペインは読むだけ: 項目は書けず、読む道具と提案は通る', async () => {
		const h = harness(store);
		const botId = await h.bot('A');
		await h.call('pane-A', 'bot_item_add', { title: '項目' });
		const launchId = h.service.issueLaunch(botId, 'patrol');
		assert.ok(launchId !== undefined && h.service.reportLaunch(launchId, 'pane-patrol'));
		assert.deepStrictEqual({
			add: String((await h.call('pane-patrol', 'bot_item_add', { title: '見回りの項目' })).error).slice(0, 30),
			update: String((await h.call('pane-patrol', 'bot_item_update', { number: 1, comment: 'x' })).error).slice(0, 30),
			list: ((await h.call('pane-patrol', 'bot_item_list')).items as unknown[]).length,
		}, { add: 'This is a look-around, which o', update: 'This is a look-around, which o', list: 1 });
	});

	test('会話は 1 つの Bot に 1 つだけ: 現れたペインと起動中の番号で断る。見回りと、まだ現れていない保存したペインでは断らない', async () => {
		const first = harness(store);
		const a = await first.bot('A');
		const code = async (botId: string, purpose: 'chat' | 'patrol', service = first.service) => {
			const result = await service.requestLaunch(botId, purpose);
			return result.ok ? 'ok' : result.code;
		};
		// フォルダの口が無いこの試験では、断られなければ 'unavailable' まで進む
		const open = [await code(a, 'chat'), await code(a, 'patrol')];
		const created = await first.service.createBot({ name: 'B', agent: 'claude' });
		assert.ok(created.ok);
		const b = created.value.id;
		// 2 つのウィンドウから同時に開いた: 先に発行した番号が報告前でも「起動中」
		const late = first.service.issueLaunch(b, 'chat');
		const concurrent = await Promise.all([code(b, 'chat'), code(b, 'chat')]);
		first.clock.now += 2 * 60_000 + 1;
		const afterLaunchingTtl = await code(b, 'chat');
		// 「起動中」の期限を過ぎた後に別のウィンドウで開いた会話があれば、遅れて届いた報告は断る
		const other = first.service.issueLaunch(b, 'chat');
		const otherReported = first.service.reportLaunch(other!, 'pane-B2');
		const lateReported = first.service.reportLaunch(late!, 'pane-B1');

		// 起動し直した後: 保存したハッシュはあるがまだ現れていないペインは数えない。現れたら数える。閉じたら外れる
		const second = harness(store, first);
		await second.service.ready;
		const notAppeared = await code(a, 'chat', second.service);
		second.hooks.fire({ token: 'pane-A', event: 'SessionStart' });
		const appeared = await code(a, 'chat', second.service);
		second.hooks.fire({ token: 'pane-A', event: 'TerminalExit', observedExit: true });
		const closed = await code(a, 'chat', second.service);
		assert.deepStrictEqual({ open, concurrent, afterLaunchingTtl, otherReported, lateReported, notAppeared, appeared, closed }, {
			open: ['already_open', 'unavailable'],
			concurrent: ['launching', 'launching'],
			afterLaunchingTtl: 'unavailable',
			otherReported: true,
			lateReported: false,
			notAppeared: 'unavailable',
			appeared: 'already_open',
			closed: 'unavailable',
		});
	});

	test('前に出す依頼に応えるウィンドウが無ければ、会話として数えるのをやめて起動へ進める（Bot の制限は本物の終了まで残す）。再読み込みでは外さない。起動し直した後に古いペインを 2 つ目の会話として戻さない', async () => {
		const h = harness(store, undefined, undefined, 20);
		const created = await h.service.createBot({ name: 'A', agent: 'claude' });
		assert.ok(created.ok);
		const a = created.value.id;
		const code = async (service = h.service) => {
			const result = await service.requestLaunch(a, 'chat');
			return result.ok ? 'ok' : result.code;
		};
		const bind = (token: string, service = h.service) => {
			const launchId = service.issueLaunch(a, 'chat');
			return launchId !== undefined && service.reportLaunch(launchId, token);
		};
		bind('pane-1');
		// ウィンドウを再読み込みした（shared process には何も来ない）。同じペインの hook が来ても会話は 1 つのまま
		h.hooks.fire({ token: 'pane-1', event: 'SessionStart' });
		const afterReload = await code();
		// 応えたウィンドウがあれば、結び付けは残る
		const reveals: string[] = [];
		const listener = h.service.onDidRequestReveal(request => {
			reveals.push(request.paneHashes.length === 1 ? 'one pane' : 'other');
			h.service.ackReveal(request.revealId);
		});
		const answered = await h.service.requestReveal(a);
		const afterAnswer = await code();
		listener.dispose();
		// どのウィンドウも応えない（ペインのあったウィンドウを閉じた）: 待ってから外し、起動へ進める
		const unanswered = await h.service.requestReveal(a);
		const afterTimeout = await code();
		// 応えが無かった古いペインは、会話・Bot の道具には数えないが、Bot の制限は残る。止める依頼では一緒に閉じる
		const detached = { bot: h.service.botOfPane('pane-1')?.id, restricted: h.service.isBotPane('pane-1'), stopHashes: h.service.paneHashesOf(a).length };
		// 古いペインのエージェントが偽の TerminalExit（observedExit の無いもの）を送っても、制限は外れない（#1264 と両立）
		h.hooks.fire({ token: 'pane-1', event: 'TerminalExit' });
		const afterForgedExit = { restricted: h.service.isBotPane('pane-1'), ideRefused: await paradisBotIdeActionRefusal(h.service)('pane-1', 'launch_agent') !== undefined };
		// 設定をオフにしても、閉じ切るまで制限は残る（#1264 と同じ）
		h.settings.enabled = false;
		const whileDisabled = h.service.isBotPane('pane-1');
		h.settings.enabled = true;
		// 新しい会話のペインが開いた後も、古いペインの制限は残る
		const reopenedHere = bind('pane-3');
		const afterReopen = [h.service.isBotPane('pane-1'), h.service.botOfPane('pane-3')?.id === a];

		// 起動し直した後: 保存した古いペインがまだ現れないうちに新しい会話を開いた。後から古いペインの hook が来ても戻さない
		const second = harness(store, h);
		await second.service.ready;
		const reopened = bind('pane-2', second.service);
		second.hooks.fire({ token: 'pane-1', event: 'SessionStart' });
		const oldPaneRestricted = second.service.isBotPane('pane-1');
		// 偽の TerminalExit では外れず、Para Code が見た終了（observedExit）で外れる
		second.hooks.fire({ token: 'pane-1', event: 'TerminalExit' });
		const secondAfterForgedExit = second.service.isBotPane('pane-1');
		second.hooks.fire({ token: 'pane-1', event: 'TerminalExit', observedExit: true });
		const afterExit = second.service.isBotPane('pane-1');
		assert.deepStrictEqual({
			afterReload, reveals, answered, afterAnswer, unanswered, afterTimeout, detached, afterForgedExit, whileDisabled, secondAfterForgedExit, reopenedHere, afterReopen, afterExit, nothingToReveal: await h.service.requestReveal(a),
			reopened, oldPane: second.service.botOfPane('pane-1')?.id, oldPaneRestricted, newPane: second.service.botOfPane('pane-2')?.id,
		}, {
			afterReload: 'already_open',
			reveals: ['one pane'],
			answered: true,
			afterAnswer: 'already_open',
			unanswered: false,
			afterTimeout: 'unavailable',
			detached: { bot: undefined, restricted: true, stopHashes: 1 },
			afterForgedExit: { restricted: true, ideRefused: true },
			whileDisabled: true,
			secondAfterForgedExit: true,
			reopenedHere: true,
			afterReopen: [true, true],
			afterExit: false,
			nothingToReveal: false,
			reopened: true,
			oldPane: undefined,
			oldPaneRestricted: true,
			newPane: a,
		});
	});

	test('設定がオフの間は、Bot を作る・起動する・フォルダへ書く口を断る', async () => {
		const h = harness(store);
		await h.bot('A');
		h.settings.enabled = false;
		const code = (result: { readonly ok: boolean; readonly code?: string }) => result.ok ? 'ok' : result.code;
		assert.deepStrictEqual([
			code(await h.service.createBot({ name: 'B', agent: 'claude' })),
			code(await h.service.requestLaunch('id1', 'chat')),
			code(await h.service.writeHomeFile('id1', 'MEMORY.md', 'x')),
			h.service.getSnapshot().bots.length,
		], ['disabled', 'disabled', 'disabled', 1]);
	});

	test('Bot でないペイン・確かめられない接続元・ほかの Bot の項目を断る', async () => {
		const h = harness(store);
		await h.bot('A');
		await h.bot('B');
		await h.call('pane-A', 'bot_item_add', { title: 'A の項目' });
		const error = async (pane: string, name: string, args: unknown, caller?: ParadisMcpCallerKind | 'none') => String((await h.call(pane, name, args, caller)).error ?? 'ok').slice(0, 44);
		assert.deepStrictEqual({
			stranger: [await error('pane-other', 'bot_item_list', {}), await error('pane-other', 'bot_item_add', { title: '偽の項目' }), await error('', 'bot_item_update', { number: 1, status: 'done' })],
			unverified: [await error('pane-A', 'bot_item_update', { number: 1, comment: 'x' }, 'unverified'), await error('pane-A', 'bot_item_add', { title: 'x' }, 'tunnel'), await error('pane-A', 'bot_item_add', { title: 'x' }, 'none'), await error('pane-A', 'bot_item_list', {}, 'unverified')],
			// Bot は手元だけなので、読む道具も SSH の戻り経路からは通さない
			tunnelRead: await error('pane-A', 'bot_item_show', { number: 1 }, 'tunnel'),
			otherBot: [await error('pane-B', 'bot_item_update', { number: 1, status: 'done' }), await error('pane-B', 'bot_item_show', { number: 1 }), (await h.call('pane-B', 'bot_item_list')).items],
			// 引数で Bot を名乗っても通らない
			spoofedArgument: await error('pane-B', 'bot_item_add', { title: 'x', bot_id: 'id1' }),
			notOurs: await h.tools.callTool('pane-A', 'take_snapshot', {}),
			unchanged: h.service.listItems().map(item => [item.botId, item.title, item.status, item.events.length]),
		}, {
			stranger: ['This terminal is not a Para Code bot, so the', 'This terminal is not a Para Code bot, so the', 'This terminal is not a Para Code bot, so the'],
			unverified: ['Para Code could not confirm that this reques', 'Para Code could not confirm that this reques', 'Para Code could not confirm that this reques', 'Para Code could not confirm that this reques'],
			tunnelRead: 'Para Code could not confirm that this reques',
			otherBot: ['Item #1 belongs to another bot. (not_owner)', 'Item #1 belongs to another bot. (not_owner)', []],
			spoofedArgument: 'Unknown argument "bot_id". Allowed: title, d',
			notOurs: undefined,
			unchanged: [['id1', 'A の項目', 'working', 1]],
		});
	});

	test('結び付けは発行した番号の 1 回だけ: 偽の番号・2 回目・使用中のトークン・期限切れを断る', async () => {
		const h = harness(store);
		const created = await h.service.createBot({ name: 'A', agent: 'claude' });
		const other = await h.service.createBot({ name: 'B', agent: 'codex' });
		assert.ok(created.ok && other.ok);
		const launchA = h.service.issueLaunch(created.value.id, 'chat')!;
		const launchB = h.service.issueLaunch(other.value.id, 'patrol')!;
		const expired = h.service.issueLaunch(created.value.id, 'chat')!;
		const results = {
			forged: h.service.reportLaunch('not-issued', 'pane-x'),
			first: h.service.reportLaunch(launchA, 'pane-a'),
			replay: h.service.reportLaunch(launchA, 'pane-y'),
			// B の番号で、A のペインを B に付け替えることはできない
			tokenTaken: h.service.reportLaunch(launchB, 'pane-a'),
			emptyToken: h.service.reportLaunch(h.service.issueLaunch(other.value.id, 'chat')!, ''),
			unknownBot: h.service.issueLaunch('nope', 'chat'),
		};
		h.clock.now += PARADIS_BOT_LAUNCH_TTL_MS + 1;
		const late = h.service.reportLaunch(expired, 'pane-late');
		await h.service.updateBot(other.value.id, { paused: true });
		assert.deepStrictEqual({ ...results, late, pausedBot: h.service.issueLaunch(other.value.id, 'chat'), bound: ['pane-a', 'pane-x', 'pane-y', 'pane-late'].map(token => h.service.botOfPane(token)?.name) }, {
			forged: false, first: true, replay: false, tokenTaken: false, emptyToken: false, unknownBot: undefined,
			late: false, pausedBot: undefined, bound: ['A', undefined, undefined, undefined],
		});
	});

	test('一覧の値: あなたの番の件数・様子・最後に動いた時刻と、変更の知らせ', async () => {
		const h = harness(store);
		const seen: IParadisBotsSnapshot[] = [];
		store.add(h.service.onDidChange(snapshot => seen.push(snapshot)));
		const created = await h.service.createBot({ name: 'A', agent: 'claude' });
		assert.ok(created.ok);
		const row = () => {
			const bot = h.service.getSnapshot().bots[0];
			return [bot.activity, bot.needsYou, bot.openItems, bot.lastActivityAt];
		};
		const stopped = row();
		h.clock.now = 2_000;
		assert.ok(h.service.reportLaunch(h.service.issueLaunch(created.value.id, 'chat')!, 'pane-chat'));
		const idle = row();
		h.clock.now = 3_000;
		h.hooks.fire({ token: 'pane-chat', event: 'UserPromptSubmit' });
		h.hooks.fire({ token: 'pane-stranger', event: 'UserPromptSubmit' });
		const working = row();
		h.clock.now = 4_000;
		await h.call('pane-chat', 'bot_item_add', { title: '項目' });
		await h.call('pane-chat', 'bot_item_update', { number: 1, status: 'needs_you' });
		h.hooks.fire({ token: 'pane-chat', event: 'Stop' });
		const waiting = row();
		assert.ok(h.service.reportLaunch(h.service.issueLaunch(created.value.id, 'patrol')!, 'pane-patrol'));
		h.clock.now = 5_000;
		// Codex の hook の名前でも同じ正規化を通る
		h.hooks.fire({ token: 'pane-patrol', event: 'task_started' });
		const patrolling = row();
		// ターミナルを閉じると結び付けが外れ、「停止」へ戻る
		h.hooks.fire({ token: 'pane-patrol', event: 'TerminalExit', observedExit: true });
		h.hooks.fire({ token: 'pane-chat', event: 'TerminalExit', observedExit: true });
		const released = row();
		await timeout(80);
		const revisions = seen.map(snapshot => snapshot.revision);
		assert.deepStrictEqual({ stopped, idle, working, waiting, patrolling, released, notified: seen.length > 0 && revisions.every((revision, index) => index === 0 || revision > revisions[index - 1]), last: seen.at(-1)?.revision === h.service.getSnapshot().revision }, {
			stopped: ['stopped', 0, 0, 1_000],
			idle: ['idle', 0, 0, 2_000],
			working: ['working', 0, 0, 3_000],
			waiting: ['idle', 1, 1, 4_000],
			patrolling: ['patrolling', 1, 1, 5_000],
			released: ['stopped', 1, 1, 4_000],
			notified: true,
			last: true,
		});
	});

	test('保存できなければ断り、中身を元へ戻す', async () => {
		const h = harness(store);
		await h.bot('A');
		await h.call('pane-A', 'bot_item_add', { title: '項目' });
		h.itemsFile.failing = true;
		const failed = await h.call('pane-A', 'bot_item_update', { number: 1, status: 'done' });
		const ownerFailed = await h.service.ownerComment('id3', { text: 'x' });
		h.itemsFile.failing = false;
		assert.deepStrictEqual({
			failed, ownerFailed,
			after: h.service.listItems().map(item => [item.status, item.events.length]),
			writes: h.itemsFile.writes,
		}, {
			failed: { error: 'Para Code could not save the change. (storage)' },
			ownerFailed: { ok: false, code: 'storage', message: 'Para Code could not save the change.' },
			after: [['working', 1]],
			writes: 1,
		});
	});
});
