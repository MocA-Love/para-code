/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// shared process で Bot の台帳のサービスを作り、ウィンドウへチャネルを出し、para-browser MCP へ Bot の道具を足す。
// `paradis.sharedProcess.contribution.ts` から副作用 import される（MCP の説明の段は登録の順に並ぶので、並びの最後に置く）。

import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { pathToFileURL } from 'url';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ParadisSharedProcessContributions } from '../../../common/paradisProcessContributions.js';
import { PARADIS_MCP_PORT_FILE_NAME } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { paradisRegisterMcpCallRefusal, paradisRegisterMcpConfinedPanes, paradisRegisterMcpToolProvider } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { paradisCodexHomeCandidates } from '../../agentBrowser/node/paradisAgentHome.js';
import { onParadisAgentHookEvent } from '../../agentBrowser/node/paradisAgentHookBus.js';
import { paradisAgentPaneAlive } from '../../agentBrowser/node/paradisAgentPaneLiveness.js';
import { PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING, paradisAgentIdeActionsAllowed } from '../../agentIde/common/paradisAgentIde.js';
import { paradisRegisterAgentIdeActionRefusal } from '../../agentIde/node/paradisAgentIdeToolProvider.js';
import { paradisResolveAgentTemplates } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { paradisGithubRateLimitPause } from '../../githubMetrics/common/paradisGithubRateLimitPause.js';
import { paradisSetAskHumanBotPaneCheck } from '../../humanAsk/node/paradisAskHumanToolProvider.js';
import { paradisSharedHumanAskService } from '../../humanAsk/node/paradisHumanAskChannel.js';
import { paradisSharedScheduledRunsService } from '../../scheduledRuns/node/paradisScheduledRunsChannel.js';
import { IParadisTaskBoardBotHost, PARADIS_TASK_BOARD_BOT_HOST_CHANNEL } from '../../taskBoard/common/paradisTaskBoardHost.js';
import { onParadisTaskBoardStepCompleted, onParadisTaskBoardTerminalTask } from '../../taskBoard/node/paradisTaskBoardStepEvents.js';
import { PARADIS_BOTS_CHANNEL, PARADIS_BOTS_ENABLED_SETTING, PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING } from '../common/paradisBotsApi.js';
import { ParadisBotBoardToolProvider } from './paradisBotBoardToolProvider.js';
import { createParadisBotGhRunner, ParadisBotGithubWatcher } from './paradisBotGithubWatcher.js';
import { ParadisBotGithubToolProvider } from './paradisBotGithubToolProvider.js';
import { ParadisBotHomes } from './paradisBotHomes.js';
import { ParadisBotManageToolProvider, paradisBotIdeActionRefusal, paradisBotPatrolToolRefusal } from './paradisBotManageToolProvider.js';
import { ParadisBotToolProvider } from './paradisBotToolProvider.js';
import { ParadisBotTimerToolProvider } from './paradisBotTimerToolProvider.js';
import { ParadisBotMemoryTidyToolProvider } from './paradisBotMemoryTidyToolProvider.js';
import { ParadisBotMessageToolProvider } from './paradisBotMessageToolProvider.js';
import { ParadisBotsChannel } from './paradisBotsChannel.js';
import { ParadisBotsService } from './paradisBotsService.js';
import { IParadisStructuredClaudeChild, IParadisStructuredClaudeSdk } from './paradisBotStructuredClaude.js';
import { paradisSharedCodexAccountsService } from '../../codexAccounts/node/paradisCodexAccountsChannel.js';
import { paradisCodexLaunchHomeFor } from '../../codexAccounts/common/paradisCodexAccounts.js';
import { ParadisProcessTreeKiller, paradisListProcesses } from './paradisBotProcessTree.js';
import { ParadisBotStructuredChats } from './paradisBotStructuredChats.js';
import { paradisReadProcessStartKey } from '../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { createParadisShellEnvResolver, ParadisCachedShellEnv } from '../../../../platform/shell/node/paradisCachedShellEnv.js';
import { ParadisBotMemorySnapshots } from './paradisBotMemorySnapshots.js';
import { paradisForgetBotPatrol, paradisPrepareBotPatrolLaunch, paradisTrustBotPatrolFolder, paradisReadCodexBrowserRegistration } from './paradisBotPatrolLaunch.js';
import { paradisClaudeTrustKeysFor, paradisIsTooBroadToTrust, paradisResolveClaudeGlobalConfigFile } from '../../workspaceSwitch/node/paradisClaudeFolderTrust.js';
import { createParadisBotItemsFile, createParadisBotPanesFile, createParadisBotsFile, createParadisBotStructuredConsentFile, createParadisBotSuggestionsFile, paradisBotsDataFolder } from './paradisBotsStore.js';
import { ParadisBotsMobileFeed } from './paradisBotsMobileFeed.js';

let shared: ParadisBotsService | undefined;
let structuredChatAvailable: boolean | undefined;

/**
 * 構造化した会話の子（利用者の claude）は shared process と一緒には終わらない（macOS・Linux で、Para Code を閉じた後に子が
 * 残るのを見た。shared process は `exit` の知らせを出さずに終わることがある）。子ごとに小さな見張り（sh）を起こし、shared
 * process が居なくなったら子を止める。子が先に終われば、見張りは何もせずに終わる（使い回された PID を止めない）。
 */
function paradisWatchStructuredChildOwner(childPid: number | undefined): void {
	if (childPid === undefined || process.platform === 'win32') {
		return;
	}
	// 親（shared process）と子の起動時刻を最初に控え、照合のたびに比べる（使い回された PID を親や子と取り違えない）。親が居なく
	// なったら子のグループごと SIGTERM、5 秒後に SIGKILL。子が先に終われば何もせずに終わる（グループの残りは会話の側が止める）
	const script = [
		'P=$(ps -o lstart= -p "$1" 2>/dev/null); C=$(ps -o lstart= -p "$2" 2>/dev/null)',
		'[ -n "$P" ] && [ -n "$C" ] || exit 0',
		'while [ "$(ps -o lstart= -p "$2" 2>/dev/null)" = "$C" ]; do',
		'  if [ "$(ps -o lstart= -p "$1" 2>/dev/null)" != "$P" ]; then',
		'    kill -TERM -- -"$2" 2>/dev/null; sleep 5',
		// グループに誰か残っている間は、その番号は別のプロセスに使われない（POSIX）。頭が先に終わっていても残りを止める
		'    kill -KILL -- -"$2" 2>/dev/null',
		'    exit 0',
		'  fi',
		'  sleep 2',
		'done',
	].join('\n');
	try {
		spawn('/bin/sh', ['-c', script, 'paradis-structured-chat-watch', String(process.pid), String(childPid)], { detached: true, stdio: 'ignore' }).unref();
	} catch {
		// 見張りを起こせなくても会話は続ける（Para Code を閉じたときに子が残りうるだけ）
	}
}

/** Agent SDK（構造化した会話）を読める場所にあるか（読み込みはしない）。開発版で偽の SDK を差し替えていればそれ。 */
function paradisStructuredChatSdkResolvable(): boolean {
	if (process.env.VSCODE_DEV && process.env.PARADIS_BOTS_FAKE_AGENT_SDK) {
		return true;
	}
	try {
		import.meta.resolve('@anthropic-ai/claude-agent-sdk');
		return true;
	} catch {
		return false;
	}
}

/** 利用者の Claude Code の全体の設定ファイル（`~/.claude.json` など）。決められなければ undefined。 */
async function claudeConfigFile(): Promise<string | undefined> {
	const configDir = process.env.CLAUDE_CONFIG_DIR ? process.env.CLAUDE_CONFIG_DIR : join(homedir(), '.claude');
	const legacyExists = await fs.access(join(configDir.normalize('NFC'), '.config.json')).then(() => true, () => false);
	return paradisResolveClaudeGlobalConfigFile(process.env, homedir(), () => legacyExists);
}

/**
 * 見回りのフォルダを Claude Code の信頼済みにする（無いと TUI が「このフォルダを信頼しますか」で止まる）。Bot ごとに
 * 1 項目。ワークツリーの信頼と同じロックと書き方。失敗しても投げない（見回りは信頼の確認で止まり、打ち切りで終わる）。
 */
async function trustClaudeFolder(folder: string): Promise<void> {
	try {
		const configFile = await claudeConfigFile();
		if (configFile !== undefined && !paradisIsTooBroadToTrust(await paradisClaudeTrustKeysFor(folder), homedir())) {
			await paradisTrustBotPatrolFolder(configFile, folder);
		}
	} catch {
		// 書けなければ書かない
	}
}

/** para-browser の MCP の口のポート（Para Code が書くポートのファイルから読む。動いていなければ undefined）。 */
async function readGatewayPort(userDataPath: string): Promise<number | undefined> {
	try {
		const record: unknown = JSON.parse(await fs.readFile(join(userDataPath, PARADIS_MCP_PORT_FILE_NAME), 'utf8'));
		const port = typeof record === 'object' && record !== null ? (record as { port?: unknown }).port : undefined;
		return typeof port === 'number' && Number.isSafeInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
	} catch {
		return undefined;
	}
}

/** shared process に 1 つだけの Bot のサービス。登録の前は undefined。後の PR（定期実行の見回り・中継）はここから取る。 */
export function paradisSharedBotsService(): ParadisBotsService | undefined {
	return shared;
}

ParadisSharedProcessContributions.register('bots', ({ server, accessor }) => {
	const userDataPath = accessor.get(INativeEnvironmentService).userDataPath;
	const store = new DisposableStore();
	// Bot の機能は試験中の設定でオン・オフする（スキーマは画面側で登録されるので、生の値を読む）
	const configurationService = accessor.get(IConfigurationService);
	const enabled = () => configurationService.getValue(PARADIS_BOTS_ENABLED_SETTING) === true;
	const homes = new ParadisBotHomes(join(homedir(), '.para-code', 'bots'));
	const service = store.add(new ParadisBotsService(createParadisBotsFile(userDataPath), createParadisBotItemsFile(userDataPath), paradisSharedHumanAskService(), accessor.get(ILogService), {
		// 構造化した会話を使えるか（Agent SDK を読めるか）。配布版は SDK を持たないので使えない（Q695 の答えまで）。読み込まずに
		// 場所だけを確かめ、起動の間は覚えておく
		structuredChatAvailable: () => structuredChatAvailable ??= paradisStructuredChatSdkResolvable(),
		structuredChatDefault: () => configurationService.getValue(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING),
		// 確かめの画面で承認した範囲の記録（設定ではなく Para Code の台帳）。設定の値と記録の両方が含む範囲だけを使う
		structuredConsentFile: createParadisBotStructuredConsentFile(userDataPath),
		hookEvents: onParadisAgentHookEvent,
		paneAlive: paradisAgentPaneAlive,
		enabled,
		panesFile: createParadisBotPanesFile(userDataPath),
		suggestionsFile: createParadisBotSuggestionsFile(userDataPath),
		// 記憶の写しは専用フォルダ（Bot が書ける）の外に置く
		memorySnapshots: new ParadisBotMemorySnapshots(join(paradisBotsDataFolder(userDataPath), 'memory-snapshots'), homes),
		homes,
		// 見回りの設定ファイルも専用フォルダ（Bot が書ける）の外に置く
		preparePatrol: (agent, botId, home, options) => paradisPrepareBotPatrolLaunch({
			folder: join(paradisBotsDataFolder(userDataPath), 'patrol'),
			runsFolder: join(paradisBotsDataFolder(userDataPath), 'patrol-runs'),
			stopFolder: homedir(),
			gatewayPort: () => readGatewayPort(userDataPath),
			codexConfigFiles: () => paradisCodexHomeCandidates().map(codexHome => join(codexHome, 'config.toml')),
			trustClaudeFolder: folder => trustClaudeFolder(folder),
		}, agent, botId, home, options),
		forgetPatrol: async botId => paradisForgetBotPatrol({ folder: join(paradisBotsDataFolder(userDataPath), 'patrol'), runsFolder: join(paradisBotsDataFolder(userDataPath), 'patrol-runs') }, botId, await claudeConfigFile().catch(() => undefined)),
		agentTemplate: agentId => paradisResolveAgentTemplates(configurationService, []).find(template => template.id === agentId),
		paneFolderRoots: [join(homedir(), '.para-code', 'bots'), join(paradisBotsDataFolder(userDataPath), 'patrol-runs')],
		codexBrowserRegistration: () => paradisReadCodexBrowserRegistration({
			gatewayPort: () => readGatewayPort(userDataPath),
			codexConfigFiles: () => paradisCodexHomeCandidates().map(codexHome => join(codexHome, 'config.toml')),
		}),
	}));
	// 会話を構造化して受け取る Bot（試験中。Bot の設定で選んだ Claude Code の Bot だけ。paradisBotStructuredChats.ts）
	const structuredShellEnv = new ParadisCachedShellEnv(accessor.get(ILogService), 'ParadisBotStructuredChats', createParadisShellEnvResolver(accessor.get(ILogService), configurationService, accessor.get(INativeEnvironmentService).args));
	const structuredTreeKiller = new ParadisProcessTreeKiller({ list: paradisListProcesses, signal: (pid, signal) => process.kill(pid, signal) });
	const structuredChats = store.add(new ParadisBotStructuredChats(service, {
		sessionDeps: {
			// SDK は使うときにだけ読む（読めない配布版・環境では、起こせないとして今のターミナルの経路へ戻す）。この代入が型の
			// 検査を通ることで、paradisBotStructuredClaude.ts に書いた SDK の形が実物とずれていないことも確かめる
			loadSdk: async () => {
				// 開発版（scripts/code.sh）だけ、画面の確かめ用に偽の SDK を差し替えられる（本物のログインを使わずにカードを出すため）
				const fake = process.env.VSCODE_DEV ? process.env.PARADIS_BOTS_FAKE_AGENT_SDK : undefined;
				if (fake !== undefined && fake.length > 0) {
					return await import(pathToFileURL(fake).href) as IParadisStructuredClaudeSdk;
				}
				const sdk: IParadisStructuredClaudeSdk = await import('@anthropic-ai/claude-agent-sdk');
				return sdk;
			},
			spawn: (command, args, options) => {
				// 子を自分のプロセスグループの頭にする（止めるときに、子が起こしたコマンド・MCP サーバーもグループごと止める）
				const child = spawn(command, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
				paradisWatchStructuredChildOwner(child.pid);
				return child as unknown as IParadisStructuredClaudeChild;
			},
			// プロセスグループと、別のグループに入った子孫（エージェントが起こしたコマンド）も止める（#1298 のレビュー M3）
			...(process.platform !== 'win32' ? { killGroup: (pid: number, signal: NodeJS.Signals) => structuredTreeKiller.kill(pid, signal) } : {}),
			readStartKey: paradisReadProcessStartKey,
		},
		shellEnv: async () => ({ ...process.env, ...await structuredShellEnv.getEnv() }),
		codexConfigValues: () => service.codexChatConfigValues(),
		codexLaunchHome: async () => {
			const accounts = paradisSharedCodexAccountsService();
			return accounts !== undefined ? paradisCodexLaunchHomeFor(await accounts.getState()) : undefined;
		},
	}, accessor.get(ILogService)));
	server.registerChannel(PARADIS_BOTS_CHANNEL, new ParadisBotsChannel(service, structuredChats));
	shared = service;
	// 閉じている間に既定を狭めた・Bot を消したときも、起動したところで同意と欄を揃える（#1300 のレビュー LOW-B）
	void service.ready.then(async () => {
		await service.reconcileStructuredChatConsent();
		await service.tidyStructuredChatFields();
	});
	store.add(configurationService.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(PARADIS_BOTS_ENABLED_SETTING) || event.affectsConfiguration(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING)) {
			service.refresh();
			if (event.affectsConfiguration(PARADIS_BOTS_STRUCTURED_DEFAULT_SETTING)) {
				// 狭めた範囲の全体の既定への同意を外し、要らなくなった `false` の欄を片付ける
				void service.reconcileStructuredChatConsent();
				void service.tidyStructuredChatFields();
			}
		}
	}));
	// 見回りは定期実行の台帳に載せる。走らせる前の門（機能のオン・一時停止など）をこちらが答え、Bot を消したら定義も消す
	const scheduledRuns = paradisSharedScheduledRunsService();
	const logService = accessor.get(ILogService);
	if (scheduledRuns !== undefined) {
		store.add(scheduledRuns.setBotPatrolGate({
			check: botId => service.patrolGateState(botId),
			botName: botId => service.getBot(botId)?.name,
			closeIdlePatrolPanes: botId => service.closeIdlePatrolPanes(botId),
			checkTask: (botId, tools) => service.taskGateState(botId, tools),
		}));
		store.add(service.onDidRemoveBot(botId => {
			scheduledRuns.deleteBotPatrols(botId).catch(error => logService.warn('[ParadisBots] could not remove the look-around schedule of a removed bot', error));
		}));
	}
	store.add(paradisRegisterMcpToolProvider(new ParadisBotToolProvider(service, enabled)));
	// Bot の項目をタスクボードへ載せる（main のボードの host の、shared process にだけ出した口）。工程の報告を項目へ写す
	const boardHost = ProxyChannel.toService<IParadisTaskBoardBotHost>(accessor.get(IMainProcessService).getChannel(PARADIS_TASK_BOARD_BOT_HOST_CHANNEL));
	store.add(paradisRegisterMcpToolProvider(new ParadisBotBoardToolProvider(service, enabled, request => boardHost.addTask(request))));
	// Bot が載せたタスクのためにボードが動かしたペインに印を付ける（そこからは Bot を変える道具と IDE の操作を断る）。
	// 設定がオフでも付ける（オンに戻したときに印が抜けないように）
	store.add(onParadisTaskBoardTerminalTask(event => {
		service.noteBoardTerminalTask(event.terminal, event.launchId, event.botOrigin).catch(error => logService.warn('[ParadisBots] could not mark a task board terminal of a bot task', error));
	}));
	store.add(onParadisTaskBoardStepCompleted(event => {
		service.noteBoardStep(event.launchId, event.summary).catch(error => logService.warn('[ParadisBots] could not note a task board step on an item', error));
	}));
	// GitHub の見張り（gh のポーリング）。見張る Bot がいなければタイマーを立てず gh も呼ばない。新着で見回りを起こす
	const githubWatcher = store.add(new ParadisBotGithubWatcher({
		enabled,
		bots: () => service.listBots(),
		pullRequestRefs: () => service.githubPullRequestRefs(),
		runGh: createParadisBotGhRunner(logService, configurationService, accessor.get(INativeEnvironmentService).args),
		rateLimitPause: paradisGithubRateLimitPause(),
		wake: async botId => (await scheduledRuns?.runBotPatrolNow(botId))?.ok === true,
		publish: view => service.setGithubView(view),
	}));
	store.add(service.onDidChange(() => githubWatcher.refresh()));
	store.add(configurationService.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(PARADIS_BOTS_ENABLED_SETTING)) {
			githubWatcher.refresh();
		}
	}));
	void service.ready.then(() => githubWatcher.refresh());
	store.add(paradisRegisterMcpToolProvider(new ParadisBotGithubToolProvider(service, enabled, { getNotices: () => githubWatcher.getNotices(), getStatus: () => githubWatcher.getView().status })));
	// Bot 同士の伝言（宛先とグループの記録はグループの機能が差し込む口から引く）
	store.add(paradisRegisterMcpToolProvider(new ParadisBotMessageToolProvider(service, enabled)));
	// 管理の道具の書く側は、IDE 系の書く道具と同じ設定の下（スキーマは画面側でしか登録されないので生の値を読む）
	store.add(paradisRegisterMcpToolProvider(new ParadisBotManageToolProvider(service, {
		actionsEnabled: () => paradisAgentIdeActionsAllowed(configurationService.getValue(PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING)),
		botsEnabled: enabled,
		...(scheduledRuns !== undefined ? { scheduleTask: (botId: string, input: unknown) => scheduledRuns.setBotTask(botId, input, true) } : {}),
	})));
	// Bot が会話から頼む一回きりのタイマー（定期実行の台帳に、その Bot の「一回きり」として置く）
	if (scheduledRuns !== undefined) {
		store.add(paradisRegisterMcpToolProvider(new ParadisBotTimerToolProvider(service, enabled, (botId, input) => scheduledRuns.setBotTask(botId, input, true, { fromBot: true }).then(result => ({
			ok: result.ok,
			...(result.error !== undefined ? { error: result.error } : {}),
			...(result.definition !== undefined ? { definition: { id: result.definition.id, name: result.definition.name, enabled: result.definition.enabled } } : {}),
		})))));
	}
	// 記憶の整理のペインが新しい MEMORY.md を渡す道具（書くのは Para Code で、MEMORY.md だけ）
	store.add(paradisRegisterMcpToolProvider(new ParadisBotMemoryTidyToolProvider(service, enabled)));
	// スマホへ送る Bot の一覧（PR 16、bots.page.v1）
	store.add(new ParadisBotsMobileFeed(service, configurationService));
	// Bot のペインと、Bot が載せたタスクのペインからは、別のペインを起こす・動かす IDE の道具と定期実行の作成を断る
	store.add(paradisRegisterAgentIdeActionRefusal(paradisBotIdeActionRefusal(service)));
	// Bot のペインからの ask_human は断る（Bot は作業項目の Needs you で聞く）
	// 起動し直した直後は、保存した結び付けを読み終えるまで Bot のペインと分からないので待つ
	store.add(paradisSetAskHumanBotPaneCheck(async paneToken => {
		await service.ready;
		return service.isBotPane(paneToken);
	}));
	// 見回りのペインからは、para-browser の読むだけの道具と見回りの Bot の道具だけを通す（利用者が常に許可した書く道具も断る）
	store.add(paradisRegisterMcpCallRefusal(paradisBotPatrolToolRefusal(service)));
	// Bot のペインと、Bot が載せたタスクのペインの中のプロセスが、ほかのペインのトークン（ps で読める）を名乗った呼び出しは断る
	// 設定をオフにしても、閉じ切るまで Bot のペインとして断り続ける（isBotPane と同じ）ので、設定では止めない
	store.add(paradisRegisterMcpConfinedPanes({
		active: () => true,
		isConfined: async paneToken => {
			await service.ready;
			return service.restrictedBotIdOfPane(paneToken) !== undefined || service.boardOriginOfPane(paneToken) !== undefined;
		},
	}));
	store.add({
		dispose: () => {
			if (shared === service) {
				shared = undefined;
			}
		},
	});
	return store;
});
