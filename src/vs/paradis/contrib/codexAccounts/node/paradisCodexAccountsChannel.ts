/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// renderer から shared process の ParadisCodexAccountsService を呼ぶチャネルと、その登録。
// 登録は shared process の登録口（paradisProcessContributions.ts）経由で、
// `paradis.sharedProcess.contribution.ts` がこのファイルを副作用 import する。
//
// SSH の接続先（REH）へは paradisCodexAccounts.server.ts が同じチャネルを登録する。そちらは接続先の
// Codex ホームについて、選択を接続先のユーザーデータに持つ（この PC のものとは別）。

import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { createParadisShellEnvResolver, ParadisCachedShellEnv } from '../../../../platform/shell/node/paradisCachedShellEnv.js';
import { ParadisSharedProcessContributions } from '../../../common/paradisProcessContributions.js';
import { reportParadisShellEnvDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisCodexAccountsClientPreferences, PARADIS_CODEX_ACCOUNTS_CHANNEL, PARADIS_CODEX_SHARE_CONVERSATIONS_SETTING, paradisCodexAccountsClientPreferences } from '../common/paradisCodexAccounts.js';
import { IParadisHookProcessInspector, ParadisDefaultHookProcessInspector } from '../../agentBrowser/node/paradisAgentHookOwnership.js';
import { PARADIS_CODEX_PANE_SHELLS_MAX, paradisCodexPaneProcesses } from './paradisCodexPaneProcesses.js';
import { paradisEnableCodexAccountHomes, paradisNotifyCodexHomesChanged, paradisSetConfiguredCodexHomes } from '../../agentBrowser/node/paradisAgentHome.js';
import { ParadisCodexAccountsService } from './paradisCodexAccountsService.js';

/** 設定で足した Codex ホーム（limitsMonitor と同じ設定を読む）。 */
const CODEX_HOMES_SETTING = 'paradis.limitsMonitor.codexHomes';

// 接続先（REH）へも同じチャネルを生やすため context は型引数にしておく（中身では使わない）。
export class ParadisCodexAccountsChannel<TContext = string> implements IServerChannel<TContext> {

	/**
	 * @param onClientPreferences `getState` / `selectHome` に添えられたウィンドウの設定を受け取る。
	 * 利用者の設定を読めない REH だけが渡す（shared process は自分で設定を読む）。
	 */
	constructor(
		private readonly service: ParadisCodexAccountsService,
		private readonly processInspector: IParadisHookProcessInspector = new ParadisDefaultHookProcessInspector(),
		private readonly onClientPreferences?: (preferences: IParadisCodexAccountsClientPreferences) => void,
	) { }

	private notePreferences(value: unknown): void {
		const preferences = paradisCodexAccountsClientPreferences(value);
		if (preferences && this.onClientPreferences) {
			this.onClientPreferences(preferences);
		}
	}

	listen<T>(_ctx: TContext, event: string): Event<T> {
		switch (event) {
			case 'onDidChangeState': return this.service.onDidChangeState as Event<T>;
			default:
				throw new Error(`Event not found: ${event}`);
		}
	}

	call<T>(_ctx: TContext, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		switch (command) {
			case 'readResetCredits': return this.service.readResetCredits(typeof args[0] === 'string' ? args[0] : '', args[1] === true) as Promise<T>;
			case 'getState':
				this.notePreferences(args[0]);
				return this.service.getState() as Promise<T>;
			case 'peekResetCredits': return Promise.resolve(this.service.peekResetCredits()) as Promise<T>;
			case 'selectHome':
				this.notePreferences(args[1]);
				return this.service.selectHome(typeof args[0] === 'string' ? args[0] : undefined) as Promise<T>;
			case 'shellsRunningCodex': {
				const pids = (Array.isArray(args[0]) ? args[0] : []).filter((pid: unknown): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0).slice(0, PARADIS_CODEX_PANE_SHELLS_MAX);
				return (pids.length === 0 ? Promise.resolve([]) : this.processInspector.snapshot().then(snapshot => paradisCodexPaneProcesses(pids, snapshot))) as Promise<T>;
			}
			default:
				throw new Error(`Method not found: ${command}`);
		}
	}
}

let sharedCodexAccounts: ParadisCodexAccountsService | undefined;

/**
 * shared process に 1 つの Codex のアカウントの選択（登録の前は undefined）。ターミナルを持たない子（Bot の構造化した会話の
 * `codex app-server`）が、ターミナルと同じ選んだアカウントのホームで起きるのに使う。
 */
export function paradisSharedCodexAccountsService(): ParadisCodexAccountsService | undefined {
	return sharedCodexAccounts;
}

ParadisSharedProcessContributions.register('codexAccounts', ({ server, accessor }) => {
	const logService = accessor.get(ILogService);
	const configurationService = accessor.get(IConfigurationService);
	const environmentService = accessor.get(INativeEnvironmentService);
	const shellEnv = new ParadisCachedShellEnv(
		logService,
		'ParadisCodexAccounts',
		createParadisShellEnvResolver(logService, configurationService, environmentService.args),
		Date.now,
		reportParadisShellEnvDiagnosticError,
	);
	// この PC の shared process でだけ、アカウント用ホーム（~/.codex-2 等）を扱う。transcript の探索・
	// hook の設置などは paradisCodexHomes() を見るので、ここで有効にすると全部に効く。
	paradisEnableCodexAccountHomes();
	const applyConfiguredHomes = () => {
		const value = configurationService.getValue<unknown>(CODEX_HOMES_SETTING);
		paradisSetConfiguredCodexHomes(Array.isArray(value) ? value : []);
	};
	applyConfiguredHomes();
	const store = new DisposableStore();
	const service = store.add(new ParadisCodexAccountsService({
		logService,
		stateDirectory: join(environmentService.userDataPath, 'paradis', 'codexAccounts'),
		resolveEnv: () => shellEnv.getEnv(),
		shareConversations: () => configurationService.getValue<unknown>(PARADIS_CODEX_SHARE_CONVERSATIONS_SETTING) !== false,
	}));
	store.add(configurationService.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(CODEX_HOMES_SETTING)) {
			applyConfiguredHomes();
			// 選択の見直し（このサービス）、hook の信頼の監視、MCP 設定の反映がこの通知を聞いている
			paradisNotifyCodexHomesChanged();
		}
	}));
	server.registerChannel(PARADIS_CODEX_ACCOUNTS_CHANNEL, new ParadisCodexAccountsChannel(service));
	sharedCodexAccounts = service;
	store.add({ dispose: () => { if (sharedCodexAccounts === service) { sharedCodexAccounts = undefined; } } });
	return store;
});
