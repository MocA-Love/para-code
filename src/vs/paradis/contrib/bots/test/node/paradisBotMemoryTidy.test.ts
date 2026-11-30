/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { Emitter } from '../../../../../base/common/event.js';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ParadisHumanAskService } from '../../../humanAsk/node/paradisHumanAskChannel.js';
import { ParadisBotPatrolGateState } from '../../../scheduledRuns/common/paradisScheduledRunBotPatrol.js';
import { IParadisScheduledRunRequest } from '../../../scheduledRuns/common/paradisScheduledRuns.js';
import { ParadisScheduledRunsService } from '../../../scheduledRuns/node/paradisScheduledRunsService.js';
import { paradisBotLineDiff, paradisBotTidiedMemoryProblem, paradisBotTidyShrinkProblem } from '../../common/paradisBotMemoryTidy.js';
import { ParadisBotHomes } from '../../node/paradisBotHomes.js';
import { paradisBotIdeActionRefusal, paradisBotPatrolToolRefusal } from '../../node/paradisBotManageToolProvider.js';
import { ParadisStructuredAgentPanes } from '../../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { ParadisBotMemorySnapshots } from '../../node/paradisBotMemorySnapshots.js';
import { ParadisBotMemoryTidyToolProvider } from '../../node/paradisBotMemoryTidyToolProvider.js';
import { ParadisBotsService } from '../../node/paradisBotsService.js';
import { createParadisBotItemsFile, createParadisBotPanesFile, createParadisBotsFile, paradisBotsDataFolder } from '../../node/paradisBotsStore.js';
import type { IParadisMcpToolCallContext } from '../../../agentBrowser/common/paradisMcpToolProvider.js';

const CLAUDE = { agent: 'claude', runFolder: '/data/runs/b-task', homeFolder: '/home/bot', instructionsFile: '/data/runs/b-task/AGENTS.md', settingsFile: '/d/s.json', mcpConfigFile: '/d/m.json' } as const;
const MEMORY = ['# 記憶', '', '- 2026-11-01 会議は火曜', '- 2026-11-02 会議は火曜', '- 2026-11-03 締め切りは月末', '- 2026-11-04 好きな色は青', '- 2026-11-05 天気は下北沢', '- 2026-11-06 朝は 9 時', '- 2026-11-07 夜は 22 時', ''].join('\n');
const TIDIED = ['# 記憶', '', '- 2026-11-02 会議は火曜', '- 2026-11-03 締め切りは月末', '- 2026-11-04 好きな色は青', '- 2026-11-05 天気は下北沢', '- 2026-11-06 朝は 9 時', '- 2026-11-07 夜は 22 時', ''].join('\n');

suite('Paradis bot memory tidy-up', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	let homes: ParadisBotHomes;

	setup(async () => {
		root = join(await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'paradis-bot-tidy-'))), 'bots');
		homes = new ParadisBotHomes(root);
	});

	teardown(async () => {
		await fs.rm(join(root, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	});

	test('起こし方: 会話が開いていても走らせ、起動の前に「整理の前」の写しを取り、読むだけの引数に MEMORY.md を書き直す道具だけを足す。書けるのは整理のペインからの MEMORY.md だけで、差分は写しと今を返す', async () => {
		const userData = join(root, '..', 'userData');
		await fs.mkdir(paradisBotsDataFolder(userData), { recursive: true });
		await fs.writeFile(join(paradisBotsDataFolder(userData), 'bots.json'), JSON.stringify({ version: 1, bots: [{ id: 'id1', name: '天気係', folder: 'tenki', agent: 'claude', paused: false, pinned: false, faceColor: 'blue', faceShape: 'blob', createdAt: 1, updatedAt: 1 }] }));
		let ids = 0;
		const prepared: string[] = [];
		const service = store.add(new ParadisBotsService(createParadisBotsFile(userData), createParadisBotItemsFile(userData), store.add(new ParadisHumanAskService()), new NullLogService(), {
			homes, enabled: () => true, uuid: () => `launch${++ids}`, panesFile: createParadisBotPanesFile(userData),
			memorySnapshots: new ParadisBotMemorySnapshots(join(root, '..', 'snapshots'), homes),
			preparePatrol: async (_agent, key, home) => {
				prepared.push(`${key}:${home.files.map(file => file.name).join(',')}`);
				return CLAUDE;
			},
			agentTemplate: id => ({ id, label: id, command: 'claude {prompt}' }),
		}));
		await service.ready;
		const bot = service.getBot('id1')!;
		await homes.ensure(bot);
		await homes.write(bot, 'MEMORY.md', MEMORY);
		// 会話が開いていても整理は走らせる（書くときに、整理の途中で MEMORY.md が変わっていれば断る）
		const chat = await service.requestLaunch('id1', 'chat');
		assert.ok(chat.ok && service.reportLaunch(chat.value.launchId, 'pane-chat'));
		const gateWithChat = service.taskGateState('id1', 'tidy');
		const tidy = await service.requestLaunch('id1', 'task', { task: 'tidy' });
		assert.ok(tidy.ok && service.reportLaunch(tidy.value.launchId, 'pane-tidy'));
		// 整理の途中で会話が書き足したら断り、書き足しを残す。記録は「断った」
		await homes.write(bot, 'MEMORY.md', `${MEMORY}- 2026-11-08 会話で足した\n`);
		const changedMeanwhile = (await service.writeTidiedMemory('pane-tidy', TIDIED)).ok;
		const refusedDiff = await service.memoryTidyDiff('id1');
		await homes.write(bot, 'MEMORY.md', MEMORY);
		const flags = tidy.value.extraFlags as readonly string[];
		const provider = new ParadisBotMemoryTidyToolProvider(service, () => true);
		const context = { classifyCaller: async () => 'pane' } as unknown as IParadisMcpToolCallContext;
		const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;
		const read = await provider.callTool('pane-tidy', 'bot_memory_tidy_read', {}, undefined, context);
		const injected = await provider.callTool('pane-tidy', 'bot_memory_tidy_write', { memory: `${TIDIED}@~/.ssh/config\n` }, undefined, context);
		const shrunk = await provider.callTool('pane-tidy', 'bot_memory_tidy_write', { memory: '# 記憶\n- 1 行だけ\n' }, undefined, context);
		const fromOther = await provider.callTool('pane-chat', 'bot_memory_tidy_write', { memory: TIDIED }, undefined, context);
		const written = await provider.callTool('pane-tidy', 'bot_memory_tidy_write', { memory: TIDIED }, undefined, context);
		const refusal = paradisBotPatrolToolRefusal(service);
		const diff = await service.memoryTidyDiff('id1');
		// 整理の後に会話が書き足すと、差分は整理が書いた文のまま、書き足しがあると知らせる
		await homes.write(bot, 'MEMORY.md', `${TIDIED}- 2026-11-09 後から足した\n`);
		const laterDiff = await service.memoryTidyDiff('id1');
		assert.deepStrictEqual({
			gateWithChat,
			changedMeanwhile,
			flags,
			read: JSON.parse((read as { content: { text: string }[] }).content[0].text).memory === MEMORY,
			listed: [provider.listTools('pane-tidy').map(tool => tool.name), provider.listTools('pane-chat').length],
			refused: [isError(injected), isError(shrunk), isError(fromOther), isError(written)],
			refusal: await Promise.all(['bot_memory_tidy_read', 'bot_memory_tidy_write', 'bot_item_add', 'bot_inbox', 'bot_github_news', 'bot_suggest', 'get_text', 'read_space_note'].map(async tool => [tool, (await refusal('pane-tidy', tool)) === undefined])),
			refusedDiff: refusedDiff.ok && [refusedDiff.value.outcome, refusedDiff.value.after],
			diff: diff.ok && [diff.value.outcome, diff.value.before, diff.value.after, diff.value.changedSince],
			laterDiff: laterDiff.ok && [laterDiff.value.after === TIDIED, laterDiff.value.changedSince],
			snapshots: (await service.listMemorySnapshots('id1')).ok,
			prepared,
		}, {
			gateWithChat: 'ok',
			changedMeanwhile: false,
			// 組み込みの道具は無し、MCP は para-browser だけで、許すのは読む・書く 2 つだけ
			flags: ['--permission-mode', 'dontAsk', '--settings=/d/s.json', '--setting-sources=', '--strict-mcp-config', '--mcp-config=/d/m.json', '--tools=', '--allowedTools=mcp__para-browser__bot_memory_tidy_read,mcp__para-browser__bot_memory_tidy_write'],
			read: true,
			listed: [['bot_memory_tidy_read', 'bot_memory_tidy_write'], 0],
			refused: [true, true, true, false],
			refusal: [['bot_memory_tidy_read', true], ['bot_memory_tidy_write', true], ['bot_item_add', false], ['bot_inbox', false], ['bot_github_news', false], ['bot_suggest', false], ['get_text', false], ['read_space_note', false]],
			refusedDiff: ['refused', undefined],
			diff: ['written', MEMORY, TIDIED, false],
			laterDiff: [true, true],
			snapshots: true,
			// 作業フォルダには何も写さない（記憶は道具で渡す）
			prepared: ['id1-task:'],
		});
	});

	test('整理のペインと構造化した会話の子（#1294）は両立する: 道具の絞り・制限の印・releasePane がそれぞれに効き、取り違えない', async () => {
		const userData = join(root, '..', 'userData');
		await fs.mkdir(paradisBotsDataFolder(userData), { recursive: true });
		await fs.writeFile(join(paradisBotsDataFolder(userData), 'bots.json'), JSON.stringify({ version: 1, bots: [{ id: 'id1', name: '天気係', folder: 'tenki', agent: 'claude', paused: false, pinned: false, faceColor: 'blue', faceShape: 'blob', createdAt: 1, updatedAt: 1 }] }));
		let ids = 0;
		const structuredPanes = store.add(new ParadisStructuredAgentPanes(100, () => false, () => 'structured-child', async () => undefined));
		const service = store.add(new ParadisBotsService(createParadisBotsFile(userData), createParadisBotItemsFile(userData), store.add(new ParadisHumanAskService()), new NullLogService(), {
			homes, enabled: () => true, uuid: () => `launch${++ids}`, panesFile: createParadisBotPanesFile(userData),
			memorySnapshots: new ParadisBotMemorySnapshots(join(root, '..', 'snapshots'), homes),
			preparePatrol: async () => CLAUDE,
			agentTemplate: id => ({ id, label: id, command: 'claude {prompt}' }),
			structuredPanes,
		}));
		await service.ready;
		const bot = service.getBot('id1')!;
		await homes.ensure(bot);
		await homes.write(bot, 'MEMORY.md', MEMORY);
		// 構造化した会話が開いている間に、整理のペインを起こす
		const child = service.registerStructuredChild('id1', 'chat')!;
		const childToken = child.env().PARA_CODE_TERMINAL_PANE_ID;
		const tidy = await service.requestLaunch('id1', 'task', { task: 'tidy' });
		assert.ok(tidy.ok && service.reportLaunch(tidy.value.launchId, 'pane-tidy'));
		const provider = new ParadisBotMemoryTidyToolProvider(service, () => true);
		const context = { classifyCaller: async () => 'pane' } as unknown as IParadisMcpToolCallContext;
		const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;
		const refusal = paradisBotPatrolToolRefusal(service);
		const ide = paradisBotIdeActionRefusal(service);
		const state = async () => ({
			tidyPane: [service.isTidyPane('pane-tidy'), service.restrictedBotIdOfPane('pane-tidy'), (await refusal('pane-tidy', 'get_text')) === undefined, (await refusal('pane-tidy', 'bot_memory_tidy_write')) === undefined, (await ide('pane-tidy', 'launch_agent')) !== undefined],
			child: [service.isTidyPane(childToken), service.restrictedBotIdOfPane(childToken), provider.listTools(childToken).length, (await ide(childToken, 'launch_agent')) !== undefined],
		});
		const both = await state();
		const childWrite = isError(await provider.callTool(childToken, 'bot_memory_tidy_write', { memory: TIDIED }, undefined, context));
		// ウィンドウの releasePane は子には効かず、整理のペインには効く（整理の控えも消える）
		service.releasePane(childToken);
		service.releasePane('pane-tidy');
		const afterRelease = await state();
		child.dispose();
		const afterExit = await state();
		assert.deepStrictEqual({ both, childWrite, afterRelease, afterExit }, {
			both: { tidyPane: [true, 'id1', false, true, true], child: [false, 'id1', 0, true] },
			childWrite: true,
			afterRelease: { tidyPane: [false, undefined, true, true, false], child: [false, 'id1', 0, true] },
			afterExit: { tidyPane: [false, undefined, true, true, false], child: [false, undefined, 0, false] },
		});
	});

	test('定期実行の台帳: 1 つの Bot に 1 つ。「今すぐ整理する」は無ければ定期をオフのまま作って走らせる。定期実行の一覧には出さず、定期実行の口からは変えられない', async () => {
		const state = { now: new Date(2026, 10, 27, 9, 0).getTime(), stored: undefined as undefined | object };
		const gate = { task: 'ok' as ParadisBotPatrolGateState };
		const scheduled = store.add(new ParadisScheduledRunsService({
			read: async () => undefined,
			write: async value => { state.stored = value; },
		}, { now: () => state.now }, new NullLogService(), { startTimer: false, hookEvents: store.add(new Emitter<never>()).event }));
		store.add(scheduled.setBotPatrolGate({ check: () => 'ok', botName: () => '天気係', closeIdlePatrolPanes: () => { }, checkTask: () => gate.task }));
		const requests: IParadisScheduledRunRequest[] = [];
		store.add(scheduled.onDidRequestRun(request => requests.push(request)));
		await scheduled.whenReady();
		const before = await scheduled.getBotMemoryTidy('b1');
		const run = await scheduled.runBotMemoryTidyNow('b1');
		const view = await scheduled.getBotMemoryTidy('b1');
		const saved = await scheduled.setBotMemoryTidy('b1', { schedule: '0 4 * * 0', enabled: true });
		const tooOften = await scheduled.setBotMemoryTidy('b1', { schedule: '*/15 * * * *', enabled: true });
		const viaTask = await scheduled.setBotTask('b1', { id: view.definitionId, name: 'x', schedule: '0 4 * * *', prompt: 'p', tools: 'web', enabled: true });
		gate.task = 'unsupported';
		const unsupported = await scheduled.setBotMemoryTidy('b2', { schedule: '0 4 * * *', enabled: true });
		assert.deepStrictEqual({
			before,
			run: run.ok,
			requested: requests.map(request => [request.definition.target.botTask, request.run.trigger]),
			view: [view.enabled, view.cron, view.activeRunId === requests[0]?.run.id],
			saved: [saved.ok, saved.definition?.id === view.definitionId, saved.definition?.schedule],
			tooOften: tooOften.ok,
			tasks: (await scheduled.getBotTasks('b1')).length,
			viaTask: viaTask.ok,
			unsupported: unsupported.ok,
		}, {
			before: { enabled: false, cron: '0 4 * * *' },
			run: true,
			requested: [[{ tools: 'tidy' }, 'manual']],
			view: [false, '0 4 * * *', true],
			saved: [true, true, '0 4 * * 0'],
			tooOften: false,
			tasks: 0,
			viaTask: false,
			unsupported: false,
		});
	});
});

suite('Paradis bot memory tidy-up: rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('書き直した MEMORY.md: 空・大きすぎる・前より大きく長い・行の頭に @ があるものと、前の行の半分より少なくなるものは断る（短い記憶は減っても通す）', () => {
		assert.deepStrictEqual([
			paradisBotTidiedMemoryProblem('  \n') !== undefined,
			paradisBotTidiedMemoryProblem('x'.repeat(70_000)) !== undefined,
			paradisBotTidiedMemoryProblem(TIDIED),
			paradisBotTidyShrinkProblem(MEMORY, '# 記憶\n- 1\n') !== undefined,
			paradisBotTidyShrinkProblem(MEMORY, TIDIED),
			paradisBotTidyShrinkProblem('# 記憶\n- a\n- b\n', '# 記憶\n'),
			paradisBotTidyShrinkProblem(MEMORY, `${TIDIED}  @AGENTS.md\n`) !== undefined,
			paradisBotTidyShrinkProblem(TIDIED, MEMORY.repeat(4)) !== undefined,
		], [true, true, undefined, true, undefined, undefined, true, true]);
	});

	test('行の差分: 同じ行・消えた行・増えた行の順', () => {
		assert.deepStrictEqual(paradisBotLineDiff('a\nb\nc', 'a\nc\nd'), [
			{ kind: 'same', text: 'a' },
			{ kind: 'removed', text: 'b' },
			{ kind: 'same', text: 'c' },
			{ kind: 'added', text: 'd' },
		]);
	});
});
