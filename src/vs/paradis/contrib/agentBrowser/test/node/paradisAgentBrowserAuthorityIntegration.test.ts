/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ParadisAgentIdeToolProvider } from '../../../agentIde/node/paradisAgentIdeToolProvider.js';
import { SequencerByKey } from '../../../../../base/common/async.js';
import { generateKeyPairSync, sign } from 'crypto';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { PARADIS_AGENT_GATEWAY_REQUEST_HEADER, PARADIS_AGENT_GATEWAY_UNSYNCED_HEADER, PARADIS_AGENT_GATEWAY_AFTER_DISPATCH_HEADER, PARADIS_AGENT_GATEWAY_WAIT_SECONDS_HEADER } from '../../common/paradisAgentGateway.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IParadisExactBrowserViewDescriptor, PARADIS_PANE_TOKEN_ENV_VAR, paradisIsAgentHookReleaseEvent, paradisNormalizeAgentHookEvent } from '../../common/paradisAgentBrowser.js';
import { IParadisBindingAuthorityManifest, ParadisBindingAuthority } from '../../common/paradisBindingAuthority.js';
import { ParadisExactViewBackgroundThrottlingCoordinator } from '../../common/paradisExactViewBackgroundThrottling.js';
import { ParadisAgentBrowserChannel } from '../../node/paradisAgentBrowserChannel.js';
import { ParadisBrowserObserver } from '../../node/paradisBrowserObserve.js';
import { ParadisAgentBrowserService, ParadisDevtoolsGenerationCoordinator } from '../../node/paradisAgentBrowserService.js';
import { PARADIS_AGENT_TAB_LIMIT, ParadisOpenedTabBurstGuard } from '../../common/paradisAgentBrowserTabs.js';
import { PARADIS_MCP_MAX_INFLIGHT_REQUESTS } from '../../node/paradisBrowserMcpShimCore.js';
import { ParadisCursorPacingLedger } from '../../node/paradisCursorPacing.js';
import { ParadisToolCallLanes } from '../../common/paradisToolCallLanes.js';
import { ParadisSubagentToolUses } from '../../common/paradisSubagentToolCalls.js';
import { ParadisRemoteFileTransfer } from '../../node/paradisRemoteFileTransfer.js';
import { clearParadisAgentPaneActivity, getParadisAgentPaneActivity, IParadisAgentHookEvent, onParadisAgentHookEvent, onParadisAgentPaneActivity, registerParadisAgentPaneActivityGuard, setParadisAgentPaneActivity } from '../../node/paradisAgentHookBus.js';
import { IParadisMcpBuiltinWriter, IParadisMcpBuiltinWriteRoute, IParadisMcpToolCallContext, IParadisMcpToolProvider, paradisRegisterMcpToolProvider } from '../../common/paradisMcpToolProvider.js';
import { paradisOpenCodeBridge } from '../../node/paradisOpenCodeBridge.js';
import { paradisCodexApprovalReviews } from '../../node/paradisCodexApprovalReviews.js';
import { paradisAntigravityApprovalHold } from '../../node/paradisAntigravityApprovalHold.js';
import { paradisOpenCodeCliRegistry } from '../../node/paradisOpenCodeCliRegistry.js';
import { ParadisAgentHookOwnership } from '../../node/paradisAgentHookOwnership.js';
import { paradisStructuredAgentPanes } from '../../node/paradisStructuredAgentPanes.js';
import { ParadisCodexFrontSessions } from '../../common/paradisCodexFrontSession.js';
import { PARADIS_CODEX_COMMAND_CENTER_HOOKS, PARADIS_CODEX_COMMAND_CENTER_SESSIONS } from './paradisCodexCommandCenterHooksFixture.js';
import { PARADIS_CODEX_SUBAGENT_HOOKS, PARADIS_CODEX_SUBAGENT_SESSIONS } from './paradisCodexSubagentHooksFixture.js';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { paradisAgentHookSpoolHash } from '../../node/paradisAgentHookSpoolStore.js';
import { paradisDevtoolsUserTemporaryFolders } from '../../node/paradisDevtoolsPathPolicy.js';
import { paradisAgentTabScopeKey } from '../../common/paradisAgentTabScope.js';

interface ITestBinding {
	readonly windowCtx: string;
	readonly pageId: string;
	readonly pageInfo: { readonly url: string; readonly title: string };
	readonly generation: number;
	readonly boundAt: number;
	readonly exactView: IParadisExactBrowserViewDescriptor;
	readonly scope: { readonly kind: 'unscoped' };
}

class TestRequest extends EventEmitter {
	readonly headers: Record<string, string> = {};
	readonly socket = { remoteAddress: '127.0.0.1' };
	destroyed = false;
	destroyCalls = 0;

	constructor(readonly method: string, readonly url: string, readonly body = '{}') {
		super();
	}

	resume(): this { return this; }

	async *[Symbol.asyncIterator](): AsyncIterableIterator<Buffer> { yield Buffer.from(this.body); }

	destroy(): void {
		this.destroyCalls++;
		this.destroyed = true;
	}
}

/** An MCP POST that carries the pane token in the Authorization header (the MCP ingress does not read `?pane=`). */
function mcpRequest(token: string): TestRequest {
	const request = new TestRequest('POST', '/');
	request.headers.authorization = `Bearer ${token}`;
	return request;
}

class TestResponse extends EventEmitter {
	headersSent = false;
	writableEnded = false;
	statusCode: number | undefined;
	body = '';
	endCalls = 0;

	headers: Record<string, unknown> = {};

	writeHead(statusCode: number, headers?: Record<string, unknown>): void {
		this.statusCode = statusCode;
		this.headers = headers ?? {};
		this.headersSent = true;
	}

	end(body?: string): void {
		this.endCalls++;
		this.writableEnded = true;
		this.body += body ?? '';
	}
}

function authorityManifest(
	revision: number,
	complete: boolean,
	panes: readonly { readonly token: string; readonly shellPid?: number; readonly remoteAuthority?: string }[],
	views: readonly string[] = [],
): IParadisBindingAuthorityManifest {
	return {
		revision,
		complete,
		panes: panes.map(pane => ({ ...pane, scope: { kind: 'unscoped' } })),
		browserViews: views.map(viewId => ({ viewId, scope: { kind: 'unscoped' } })),
	};
}

function mainManifest(revision: number, windowIds: readonly number[]): unknown {
	return {
		revision,
		entries: windowIds.map(windowId => ({
			windowId,
			rendererGeneration: 1,
			windowRevision: revision,
			claimed: false,
		})),
	};
}

/**
 * 接続元の照合を、正当な呼び出し元から来たものとして通す。テストの要求にはソケットが無く、そのままでは照合が必ず
 * unverified になるため。前提は本物に合わせる: シェルが登録済みのペインは、そのペインの属性で pane か tunnel。
 * シェルの無いペインは pane-not-registered で unverified にし、そのうち接続先のペインだけは戻り経路の照合
 * （`_isTunnelCallerOfUnshelledRemotePane`）で通る。構造化した子は扱わない。
 */
function allowPaneCallers(service: object): void {
	const shells = () => Reflect.get(service, '_paneShells') as Map<string, { readonly remoteAuthority?: string }>;
	Reflect.set(service, '_classifyCaller', async (token: string) => {
		const shell = shells().get(token);
		if (shell !== undefined) {
			return shell.remoteAuthority !== undefined ? 'tunnel' : 'pane';
		}
		Reflect.get(service, '_noteCallerUnverified').call(service, token, 'pane-not-registered', 0);
		return 'unverified';
	});
	Reflect.set(service, '_isTunnelCallerOfUnshelledRemotePane', async (token: string) => !shells().has(token) && Reflect.get(service, '_paneRemoteAuthorities').has(token));
}

function createFixture(): {
	readonly service: ParadisAgentBrowserService;
	readonly authority: ParadisBindingAuthority<string, object, IParadisExactBrowserViewDescriptor, ITestBinding>;
	readonly bindings: Map<string, ITestBinding>;
	readonly paneShells: Map<string, { windowCtx: string; token: string; shellPid: number }>;
	readonly quarantined: Set<ITestBinding>;
	readonly faultedTokens: Set<string>;
	readonly effects: string[];
	readonly mainCalls: { readonly command: string; readonly args: readonly unknown[] }[];
	readonly seedBinding: (token: string, windowCtx?: string, pageId?: string) => ITestBinding;
} {
	let ticket = 0;
	const authority = new ParadisBindingAuthority<string, object, IParadisExactBrowserViewDescriptor, ITestBinding>({
		now: () => 0,
		createTicketId: () => `ticket-${ticket++}`,
		copyDescriptor: descriptor => Object.freeze({ ...descriptor }),
	});
	const bindings = new Map<string, ITestBinding>();
	const paneShells = new Map<string, { windowCtx: string; token: string; shellPid: number }>();
	const quarantined = new Set<ITestBinding>();
	const faultedTokens = new Set<string>();
	const quarantinedTokenState = new Map<string, { readonly binding: ITestBinding | undefined; readonly shellPid: number | undefined }>();
	const effects: string[] = [];
	const mainCalls: { command: string; args: readonly unknown[] }[] = [];
	const backgroundThrottlingCoordinator = new ParadisExactViewBackgroundThrottlingCoordinator();
	const service = Object.assign(Object.create(ParadisAgentBrowserService.prototype) as object, {
		_lastCallerUnverifiedReason: new Map<string, string>(),
		_callerUnverifiedCounts: new Map<string, number>(),
		_bindings: bindings,
		_agentTabGrants: new Map(),
		_selectedTabs: new Map<string, string>(),
		_skippedOpenedTabs: new Map(),
		_openedTabBursts: new ParadisOpenedTabBurstGuard(),
		_openedTabShareMarks: new Map(),
		_tabScopes: new Map(),
		_gatewayScopedLeases: new WeakMap<object, object>(),
		_inputRejections: { forget: () => undefined, record: () => undefined, recent: () => undefined },
		_otherTabGatewayInputs: { forget: () => undefined, record: () => undefined, recent: () => undefined },
		_cursorPacing: new ParadisCursorPacingLedger(),
		_subagentToolUses: new ParadisSubagentToolUses(),
		_toolCallLanes: new ParadisToolCallLanes(),
		_cursorStatusRuns: new Map(),
		_rawCaptureViews: new Map(),
		_bindingAuthority: authority,
		_backgroundThrottlingCoordinator: backgroundThrottlingCoordinator,
		_ingressLeaseStates: new WeakMap<object, object>(),
		_quarantinedBindings: quarantined,
		_faultedTokens: faultedTokens,
		_quarantinedTokenState: quarantinedTokenState,
		_terminalExitedTokens: new Set<string>(),
		_hibernatingTokens: new Map<string, number>(),
		_paneShells: paneShells,
		_paneRemoteAuthorities: new Map<string, string>(),
		_remotePaneWindows: new Map<string, string>(),
		_remoteFileTransfer: new ParadisRemoteFileTransfer(() => undefined),
		_paneStatuses: new Map<string, { status: string; changedAt: number }>(),
		_userTurnStarts: new Map<string, number>(),
		_announcedReviews: new Map<string, { turn: number; certain: boolean }>(),
		_paneSessions: new Map(),
		_paneCursorAgents: new Map(),
		_codexFrontSessions: new ParadisCodexFrontSessions(() => paradisCodexApprovalReviews.holdMs),
		_activityApprovalTokens: new Set<string>(),
		_dismissedWaits: new Map(),
		_elicitationWaits: new Map(),
		_antigravityFinishedPermissionCalls: new Map(),
		_awaitingUserTokens: new Set<string>(),
		// hook の控え（W2-20）。無いフォルダを指すので、流し直しは何も読まない。
		_hookSpoolDir: '/nonexistent/paradis-agent-hook-spool',
		_hookSpoolPruned: Promise.resolve(),
		_hookSpoolCheckedTokens: new Set<string>(),
		_replayedPrompts: new Map<string, unknown>(),
		_hookSpoolReplayAfter: 0,
		_recentHookIds: new Set<string>(),
		_hookSyncGraceSince: 0,
		_agentHookTokens: new Set<string>(),
		_hookReportedTokens: new Set<string>(),
		_programStatusTokens: new Set<string>(),
		_programStatusTimes: new Map<string, number[]>(),
		_codexProgramStatusEntries: new Map(),
		_failedTurnTokens: new Set<string>(),
		_claudeHookPaneProgramStates: new Map(),
		_unconfirmedReleaseTokens: new Set<string>(),
		_unconfirmableTokens: new Set<string>(),
		_callerClassifications: new WeakMap<object, Map<string, string>>(),
		_callerClassificationsInFlight: new WeakMap(),
		_remoteOpenCodeVerifications: new Map(),
		_browserObserver: new ParadisBrowserObserver(),
		// プロセス表なし = 発信元不特定の fail-closed ポリシー（同一/無transcriptは素通し）。
		_hookOwnership: new ParadisAgentHookOwnership({ snapshot: async () => undefined }),
		_seenTokens: new Set<string>(),
		_rendererConnections: new Map<string, object>(),
		_rendererConnectionContexts: new Map<object, string>(),
		_knownRendererContexts: new Set<string>(),
		_mainLiveWindowIds: new Set<number>(),
		_hasMainRendererManifest: false,
		_rendererManifestRevision: -1,
		_authorityFaulted: false,
		_nextBindingGeneration: 100,
		_devtoolsGenerationCoordinator: {
			setGeneration: (_token: string, generation: number) => effects.push(`generation:${generation}`),
			getGeneration: () => 1,
			isCurrentGeneration: () => true,
			runWithLease: async (_token: string, operation: () => Promise<unknown>) => operation(),
			forgetWhenIdle: (token: string, generation: number) => effects.push(`forget:${token}:${generation}`),
			dispose: () => effects.push('disposeCoordinator'),
		},
		_cdpGateway: {
			isGatewayHttpRequest: () => false,
			closeConnectionsForToken: (token: string) => effects.push(`close:${token}`),
			retireToken: (token: string) => effects.push(`retireGateway:${token}`),
		},
		_pageOps: { releaseOwner: () => undefined },
		_devtoolsProxy: {
			retire: (token: string, generation: number) => effects.push(`retire:${token}:${generation}`),
			listTools: async () => [],
			isProxiedTool: async () => false,
		},
		_onDidAcknowledgePane: { fire: (token: string) => effects.push(`ack:${token}`) },
		mainProcessService: {
			getChannel: () => ({
				call: (command: string, args: readonly unknown[] = []) => {
					effects.push(`main:${command}`);
					mainCalls.push({ command, args });
					return Promise.resolve(true);
				},
			}),
		},
		logService: { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
		_mcpInstanceId: 'test-instance',
		_mcpServiceStartedAt: 1,
		_serverStartPromise: Promise.resolve(),
		_port: 47286,
		_serverDisposed: false,
		_activeRequestControllers: new Set<AbortController>(),
		_activeIngressRequestsByToken: new Map<string, number>(),
		_activeIngressRequestCount: 0,
		_activeHookRequestsByToken: new Map<string, number>(),
		_activeHookRequestCount: 0,
		_activeModRequestsByToken: new Map<string, number>(),
		_activeModRequestCount: 0,
		_activeMobileVoiceRequestCount: 0,
		_activeMobileVoiceBytes: 0,
		_mobileVoiceTickets: new Map<string, unknown>(),
		_store: {
			isDisposed: false,
			dispose() { this.isDisposed = true; },
		},
	}) as unknown as ParadisAgentBrowserService;
	return {
		service,
		authority,
		bindings,
		paneShells,
		quarantined,
		faultedTokens,
		effects,
		mainCalls,
		seedBinding: (token, windowCtx = 'window:1', pageId = 'page-1') => {
			const binding: ITestBinding = {
				windowCtx,
				pageId,
				pageInfo: { url: 'https://example.test', title: 'Example' },
				generation: 1,
				boundAt: 1,
				exactView: { windowId: Number(windowCtx.slice('window:'.length)), viewId: pageId, targetId: `target-${pageId}`, viewLease: `lease-${pageId}` },
				scope: { kind: 'unscoped' },
			};
			bindings.set(token, binding);
			backgroundThrottlingCoordinator.setBinding(token, binding.exactView);
			authority.recordBindingMutation(token, binding);
			return binding;
		},
	};
}

import { paradisCliClientSigningInput, paradisFormatCliClientAuthorization, PARADIS_CLI_CLIENT_WHOAMI_METHOD } from '../../common/paradisCliClientProtocol.js';
import { PARADIS_CLI_CATALOG_METHOD } from '../../common/paradisCliCatalog.js';
import { ParadisCliClients, paradisCliClientBodySha256 } from '../../node/paradisCliClients.js';

suite('ParadisAgentBrowser authority integration', () => {
	async function openCodeFixture(remoteAuthority?: string) {
		paradisOpenCodeCliRegistry.clear();
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'opencode-test', shellPid: 100, ...(remoteAuthority ? { remoteAuthority } : {}) }]));
		Reflect.set(fixture.service, '_classifyCaller', async () => remoteAuthority ? 'tunnel' : 'pane');
		// The process 200 really runs the compatible CLI's executable (a fake process table; nothing is executed)
		Reflect.set(fixture.service, '_resolveProcessExecutable', async (pid: number) => pid === 200 ? '/opt/example/bin/example-cli' : pid === 210 ? '/usr/bin/bun' : undefined);
		Reflect.set(fixture.service, '_hookOwnership', new ParadisAgentHookOwnership({
			snapshot: async () => new Map([
				[100, { pid: 100, ppid: 1, command: 'zsh', startKey: 'shell' }],
				[200, { pid: 200, ppid: 100, command: 'example-cli', startKey: 'owner' }],
				[210, { pid: 210, ppid: 200, command: 'opencode', startKey: 'child' }],
			])
		}));
		const request = async (url: string, body?: Readonly<Record<string, unknown>>, method = 'POST') => {
			const req = new TestRequest(method, url, JSON.stringify(body ?? {}));
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, req, response) as Promise<void>;
			if (url.startsWith('/agent-hook')) { req.emit('data', Buffer.from(req.body)); req.emit('end'); }
			await pending;
			return response;
		};
		const start = (extra: Readonly<Record<string, unknown>> = {}, suffix = '') => request(`/agent-hook?pane=opencode-test&event=SessionStart&pid=200${suffix}`, {
			agent_kind: 'opencode', cli_command: 'example-cli', cli_label: 'Example CLI', session_id: 'ses_saved', transcript_path: '/data/opencode.db', cwd: '/project', ...extra,
		});
		return { ...fixture, connection, request, start };
	}

	test('OpenCode capability negotiation works before registration without creating agent state', async () => {
		const fixture = await openCodeFixture();
		try {
			const response = await fixture.request('/opencode-bridge/capabilities?pane=opencode-test&pid=200', undefined, 'GET');
			assert.deepStrictEqual({ status: response.statusCode, body: JSON.parse(response.body), registration: paradisOpenCodeBridge.getRegistration('opencode-test'), sessions: Reflect.get(fixture.service, '_paneSessions').size }, {
				status: 200, body: { protocol: 1, agent: 'opencode' }, registration: undefined, sessions: 0,
			});
			const unknown = await fixture.start({ agent_kind: 'unsupported-agent' });
			assert.strictEqual(unknown.statusCode, 404);
			assert.strictEqual(Reflect.get(fixture.service, '_paneSessions').size, 0);
		} finally { paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('OpenCode capability negotiation retries only panes awaiting startup synchronization', async () => {
		const fixture = await openCodeFixture();
		Reflect.get(fixture.service, '_terminalExitedTokens').add('exited');
		Reflect.get(fixture.service, '_faultedTokens').add('faulted');
		const capability = (token: string) => fixture.request(`/opencode-bridge/capabilities?pane=${token}&pid=200`, undefined, 'GET');
		assert.strictEqual((await capability('pending')).statusCode, 503);
		assert.strictEqual((await capability('exited')).statusCode, 404);
		assert.strictEqual((await capability('faulted')).statusCode, 404);
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		assert.strictEqual((await capability('pending')).statusCode, 404);
		assert.strictEqual(paradisOpenCodeBridge.getRegistration('pending'), undefined);
	});

	test('OpenCode registers the exact session before publishing hooks and rejects stale SID/PID/token/owner RPC', async () => {
		const fixture = await openCodeFixture();
		const seen: boolean[] = [];
		const listener = onParadisAgentHookEvent(event => { if (event.token === 'opencode-test') { seen.push(paradisOpenCodeBridge.hasSession(event.token, event.sessionId ?? '')); } });
		try {
			assert.strictEqual((await fixture.start()).statusCode, 200);
			assert.deepStrictEqual(seen, [true]);
			for (const query of ['pane=wrong&pid=200&session_id=ses_saved', 'pane=opencode-test&pid=200&session_id=ses_old', 'pane=opencode-test&pid=201&session_id=ses_saved']) {
				for (const operation of ['poll', 'result']) {
					assert.strictEqual((await fixture.request(`/opencode-bridge/${operation}?${query}`, { session_id: 'ses_saved' })).statusCode, 404);
				}
			}
			const valid = await fixture.request('/opencode-bridge/poll?pane=opencode-test&pid=200&session_id=ses_saved', { session_id: 'ses_saved' });
			assert.deepStrictEqual({ code: valid.statusCode, body: JSON.parse(valid.body) }, { code: 200, body: { requests: [] } });
			paradisOpenCodeBridge.register('opencode-test', { sessionId: 'ses_saved', dbPath: '/data/opencode.db', cwd: '/project', cli: 'opencode', pid: 210 });
			assert.strictEqual((await fixture.request('/opencode-bridge/poll?pane=opencode-test&pid=210&session_id=ses_saved', { session_id: 'ses_saved' })).statusCode, 404);
		} finally { listener.dispose(); paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('OpenCode bridge polls reuse a recent owner verdict only for the same registration', async () => {
		const fixture = await openCodeFixture();
		const ownership: ParadisAgentHookOwnership = Reflect.get(fixture.service, '_hookOwnership');
		const classify = ownership.classify.bind(ownership);
		let classified = 0;
		Reflect.set(ownership, 'classify', (input: Parameters<ParadisAgentHookOwnership['classify']>[0]) => { classified++; return classify(input); });
		try {
			assert.strictEqual((await fixture.start()).statusCode, 200);
			const before = classified;
			const poll = () => fixture.request('/opencode-bridge/poll?pane=opencode-test&pid=200&session_id=ses_saved', { session_id: 'ses_saved' });
			const statuses = [(await poll()).statusCode, (await poll()).statusCode, (await poll()).statusCode];
			const cachedPolls = classified - before;
			paradisOpenCodeBridge.register('opencode-test', { sessionId: 'ses_saved', dbPath: '/data/opencode.db', cwd: '/project', cli: 'example-cli', pid: 200 });
			statuses.push((await poll()).statusCode);
			assert.deepStrictEqual({ statuses, cachedPolls, afterRegistration: classified - before }, { statuses: [200, 200, 200, 200], cachedPolls: 1, afterRegistration: 2 });
		} finally { paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('OpenCode-compatible CLIs are learned only when their declared command is the verified owner process', async () => {
		const fixture = await openCodeFixture();
		try {
			const impostor = await fixture.start({ cli_command: 'other-cli' });
			const afterImpostor = paradisOpenCodeCliRegistry.commands();
			// An unverified compatible CLI's conversation is never resumed with `opencode --session` (which would create an empty one)
			const impostorSession = Reflect.get(fixture.service, '_paneSessions').get('opencode-test');
			assert.strictEqual((await fixture.start()).statusCode, 200);
			const snapshot = await fixture.service.listAgentStatusSnapshot(fixture.connection);
			assert.deepStrictEqual({
				impostor: [impostor.statusCode, JSON.parse(impostor.body).ok], afterImpostor,
				impostorSession: [impostorSession?.cli, impostorSession?.resumable],
				learned: paradisOpenCodeCliRegistry.list().map(cli => [cli.command, cli.executable, cli.label, cli.databases]),
				session: Reflect.get(fixture.service, '_paneSessions').get('opencode-test')?.cli,
				published: snapshot.openCodeCommands,
			}, {
				impostor: [200, false], afterImpostor: [], impostorSession: [undefined, false],
				learned: [['example-cli', '/opt/example/bin/example-cli', 'Example CLI', []]],
				session: '/opt/example/bin/example-cli',
				published: ['example-cli'],
			});
		} finally { paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('OpenCode hooks hide the credentials of its MCP tool name (server and tool joined by one underscore)', async () => {
		const fixture = await openCodeFixture();
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => { if (event.token === 'opencode-test') { events.push(event); } });
		try {
			assert.strictEqual((await fixture.start()).statusCode, 200);
			await fixture.request('/agent-hook?pane=opencode-test&event=PermissionRequest&pid=200', {
				agent_kind: 'opencode', cli_command: 'example-cli', session_id: 'ses_saved', transcript_path: '/data/opencode.db', cwd: '/project', opencode_request_id: 'per_login',
				tool_name: 'para-browser_set_http_credentials', tool_input: { origin: 'https://intranet.example.com', username: 'u', password: 'fixture-private-value' },
			});
			const permission = events.find(event => event.event === 'PermissionRequest');
			assert.deepStrictEqual({ input: permission?.toolInput, leaked: JSON.stringify(events).includes('fixture-private-value') }, {
				input: { origin: 'https://intranet.example.com', username: 'u', password: '[hidden]' }, leaked: false,
			});
		} finally { listener.dispose(); paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('an OpenCode-compatible CLI on an SSH host is verified by a window connected to that host and then becomes resumable', async () => {
		const fixture = await openCodeFixture('ssh-remote+trusted');
		try {
			assert.strictEqual((await fixture.start({ transcript_path: '/home/remote/.example/data/opencode-local.db' })).statusCode, 200);
			const before = Reflect.get(fixture.service, '_paneSessions').get('opencode-test');
			const otherHost = await fixture.service.takeOpenCodeCliVerifications('ssh-remote+other');
			const requests = await fixture.service.takeOpenCodeCliVerifications('SSH-REMOTE+TRUSTED');
			const again = await fixture.service.takeOpenCodeCliVerifications('ssh-remote+trusted');
			await fixture.service.reportOpenCodeCliVerification('unknown-id', { executable: '/home/remote/.local/bin/example-cli' });
			await fixture.service.reportOpenCodeCliVerification(requests[0]?.id ?? '', { executable: '/home/remote/.local/bin/example-cli', databasePath: '/home/remote/.example/data/opencode-local.db' });
			const after = Reflect.get(fixture.service, '_paneSessions').get('opencode-test');
			assert.deepStrictEqual({
				before: [before?.cli, before?.resumable], otherHost, requests: requests.map(request => [request.pid, request.command, request.databasePath]), again,
				after: [after?.cli, after?.resumable], localCommands: paradisOpenCodeCliRegistry.commands(),
				databases: await fixture.service.listOpenCodeCompatibleDatabases('ssh-remote+trusted'),
				registration: paradisOpenCodeBridge.getRegistration('opencode-test')?.cli,
			}, {
				before: [undefined, false], otherHost: [], requests: [[200, 'example-cli', '/home/remote/.example/data/opencode-local.db']], again: [],
				after: ['/home/remote/.local/bin/example-cli', undefined], localCommands: [],
				databases: [{ path: '/home/remote/.example/data/opencode-local.db', cli: '/home/remote/.local/bin/example-cli', label: 'Example CLI' }],
				registration: '/home/remote/.local/bin/example-cli',
			});
		} finally { paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('a remote verification with a different executable name is not remembered', async () => {
		const fixture = await openCodeFixture('ssh-remote+trusted');
		try {
			await fixture.start();
			const [request] = await fixture.service.takeOpenCodeCliVerifications('ssh-remote+trusted');
			await fixture.service.reportOpenCodeCliVerification(request.id, { executable: '/usr/bin/bash' });
			assert.deepStrictEqual({ remembered: paradisOpenCodeCliRegistry.list('ssh-remote+trusted'), session: Reflect.get(fixture.service, '_paneSessions').get('opencode-test')?.resumable }, { remembered: [], session: false });
		} finally { paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	test('OpenCode SSH identity comes from the registered pane, never the caller host query', async () => {
		const fixture = await openCodeFixture('ssh-remote+trusted');
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => { if (event.token === 'opencode-test') { events.push(event); } });
		try {
			await fixture.start({}, '&host=untrusted');
			assert.deepStrictEqual({ remoteHostId: events[0]?.remoteHostId, authority: paradisOpenCodeBridge.getRegistration('opencode-test')?.authority }, { remoteHostId: 'ssh-remote-trusted', authority: 'ssh-remote+trusted' });
		} finally { listener.dispose(); paradisOpenCodeBridge.unregister('opencode-test'); paradisOpenCodeCliRegistry.clear(); }
	});

	const suiteStore = ensureNoDisposablesAreLeakedInTestSuite();

	test('global channel exposes only strict zero-argument gateway endpoint', async () => {
		const fixture = createFixture();
		const globalChannel = new ParadisAgentBrowserChannel(fixture.service);

		assert.deepStrictEqual(await globalChannel.call('window:1', 'getGatewayEndpoint'), { port: 47286 });
		assert.deepStrictEqual(await globalChannel.call('window:1', 'getGatewayEndpoint', []), { port: 47286 });
		const hiddenArgs: unknown[] & { hidden?: boolean } = [];
		Object.defineProperty(hiddenArgs, 'hidden', { value: true, enumerable: false });
		const symbolArgs: unknown[] = [];
		Reflect.set(symbolArgs, Symbol('unexpected'), true);
		const hostileOwnKeys = new Proxy([], {
			ownKeys: () => { throw new Error('secret ownKeys failure'); },
		});
		for (const invalid of [[undefined], ['extra'], 1, {}, [1, 2], hiddenArgs, symbolArgs, hostileOwnKeys]) {
			assert.throws(() => globalChannel.call('window:1', 'getGatewayEndpoint', invalid), /protocol/i);
		}
		for (const command of ['bind', 'syncPaneShells', 'syncBindingAuthority', 'listBindings', 'setupMcp']) {
			assert.throws(() => globalChannel.call('window:1', command, []), /protocol/i);
		}
		let setupArgumentAccesses = 0;
		const hostileSetupArgument = new Proxy({}, {
			ownKeys: () => { setupArgumentAccesses++; throw new Error('secret'); },
			get: () => { setupArgumentAccesses++; throw new Error('secret'); },
		});
		assert.throws(() => globalChannel.call('window:1', 'setupMcp', hostileSetupArgument), /protocol/i);
		assert.strictEqual(setupArgumentAccesses, 0);
	});

	test('strictly registers canonical contexts and binds one connection object to one window', () => {
		const fixture = createFixture();
		for (const ctx of ['window:0', 'window:01', 'window:+1', 'window:1x', `window:${Number.MAX_SAFE_INTEGER + 1}`]) {
			assert.strictEqual(fixture.service.registerRendererConnection(ctx, {}), false);
		}
		const connection = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', connection), true);
		assert.strictEqual(fixture.service.registerRendererConnection('window:2', connection), false);
		assert.strictEqual(fixture.service.isCurrentRendererConnection('window:1', connection), true);
	});

	test('requires the replacement first manifest and rejects stale sync read and mutation', async () => {
		const fixture = createFixture();
		const first = {};
		const replacement = {};
		fixture.service.registerRendererConnection('window:1', first);
		const firstChannel = new ParadisAgentBrowserChannel(fixture.service, first);
		await assert.rejects(firstChannel.call('window:1', 'listBindings'), /protocol/i);
		assert.deepStrictEqual(
			await firstChannel.call('window:1', 'syncBindingAuthority', [authorityManifest(1, true, [{ token: 'token' }])]),
			{ accepted: true, revision: 1 },
		);
		fixture.seedBinding('token');
		assert.strictEqual((await firstChannel.call<readonly unknown[]>('window:1', 'listBindings')).length, 1);

		fixture.service.registerRendererConnection('window:1', replacement);
		const replacementChannel = new ParadisAgentBrowserChannel(fixture.service, replacement);
		assert.throws(() => firstChannel.call('window:1', 'listBindings'), /protocol/i);
		await assert.rejects(replacementChannel.call('window:1', 'listBindings'), /protocol/i);
		assert.strictEqual(await replacementChannel.call('window:1', 'unbind', ['token']), false);
		await replacementChannel.call('window:1', 'syncBindingAuthority', [authorityManifest(1, false, [{ token: 'token' }])]);
		assert.strictEqual((await replacementChannel.call<readonly unknown[]>('window:1', 'listBindings')).length, 1);
	});

	test('rejects a stale connection before touching hostile arguments and genericizes current argument failures', () => {
		const fixture = createFixture();
		const stale = {};
		const current = {};
		fixture.service.registerRendererConnection('window:1', stale);
		const staleChannel = new ParadisAgentBrowserChannel(fixture.service, stale);
		fixture.service.registerRendererConnection('window:1', current);
		let manifestAccesses = 0;
		const hostileManifest = new Proxy({}, {
			get: () => {
				manifestAccesses++;
				throw new Error('secret manifest failure');
			},
			ownKeys: () => {
				manifestAccesses++;
				throw new Error('secret manifest failure');
			},
		});

		assert.throws(
			() => staleChannel.call('window:1', 'syncBindingAuthority', [hostileManifest]),
			(error: unknown) => error instanceof Error && error.message === 'Para Browser protocol rejected',
		);
		assert.strictEqual(manifestAccesses, 0);

		const currentChannel = new ParadisAgentBrowserChannel(fixture.service, current);
		const hostileArgs = new Proxy([], {
			get: (target, property, receiver) => {
				if (property === 'length') {
					throw new Error('secret length failure');
				}
				return Reflect.get(target, property, receiver);
			},
		});
		assert.throws(
			() => currentChannel.call('window:1', 'listBindings', hostileArgs),
			(error: unknown) => error instanceof Error && error.message === 'Para Browser protocol rejected',
		);
		assert.strictEqual(Reflect.get(fixture.authority, 'bindingStates').size, 0);
	});

	test('status snapshot channel accepts only strict zero arguments and rejects stale connections first', async () => {
		const fixture = createFixture();
		const first = {};
		const replacement = {};
		fixture.service.registerRendererConnection('window:1', first);
		await fixture.service.syncBindingAuthority(first, authorityManifest(1, true, [{ token: 'token' }]));
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'working', changedAt: 9 });
		Reflect.get(fixture.service, '_agentHookTokens').add('token');
		const firstChannel = new ParadisAgentBrowserChannel(fixture.service, first);

		for (const args of [undefined, []]) {
			assert.deepStrictEqual(await firstChannel.call('window:1', 'listAgentStatusSnapshot', args), {
				paneStatuses: [{ token: 'token', status: 'working', changedAt: 9 }],
				agentHookTokens: ['token'],
			});
		}
		const hiddenArgs: unknown[] & { hidden?: boolean } = [];
		Object.defineProperty(hiddenArgs, 'hidden', { value: true });
		const symbolArgs: unknown[] = [];
		Reflect.set(symbolArgs, Symbol('unexpected'), true);
		for (const invalid of [[undefined], ['extra'], 1, {}, hiddenArgs, symbolArgs]) {
			assert.throws(() => firstChannel.call('window:1', 'listAgentStatusSnapshot', invalid), /protocol/i);
		}

		fixture.service.registerRendererConnection('window:1', replacement);
		let argumentAccesses = 0;
		const hostileArgs = new Proxy([], {
			get: (target, property, receiver) => {
				argumentAccesses++;
				return Reflect.get(target, property, receiver);
			},
			ownKeys: target => {
				argumentAccesses++;
				return Reflect.ownKeys(target);
			},
		});
		assert.throws(() => firstChannel.call('window:1', 'listAgentStatusSnapshot', hostileArgs), /protocol/i);
		assert.strictEqual(argumentAccesses, 0);
	});

	test('setupMcp is connection-scoped before the first manifest and accepts only an exact data record', async () => {
		const fixture = createFixture();
		const stale = {};
		const current = {};
		fixture.service.registerRendererConnection('window:1', stale);
		const staleChannel = new ParadisAgentBrowserChannel(fixture.service, stale);
		fixture.service.registerRendererConnection('window:1', current);
		const currentChannel = new ParadisAgentBrowserChannel(fixture.service, current);
		const received: unknown[] = [];
		Reflect.set(fixture.service, 'setupMcp', async (request: unknown) => {
			received.push(request);
			return { cli: 'claude', cliAvailable: true, servers: [] };
		});

		let hostileAccesses = 0;
		const hostile = new Proxy({}, {
			get: () => { hostileAccesses++; throw new Error('secret get'); },
			ownKeys: () => { hostileAccesses++; throw new Error('secret ownKeys'); },
			getOwnPropertyDescriptor: () => { hostileAccesses++; throw new Error('secret descriptor'); },
		});
		assert.throws(() => staleChannel.call('window:1', 'setupMcp', [hostile]), /protocol/i);
		assert.strictEqual(hostileAccesses, 0);

		await currentChannel.call('window:1', 'setupMcp', [{ cli: 'claude' }]);
		assert.strictEqual(received.length, 1);
		assert.deepStrictEqual(received[0], { cli: 'claude' });
		assert.strictEqual(Object.isFrozen(received[0]), true);

		const accessor = {};
		Object.defineProperty(accessor, 'cli', { enumerable: true, get: () => 'claude' });
		const inherited = Object.create({ cli: 'claude' }) as Record<string, unknown>;
		const nonEnumerableCli = {};
		Object.defineProperty(nonEnumerableCli, 'cli', { value: 'claude' });
		const hidden = { cli: 'claude' } as { cli: string; hidden?: boolean };
		Object.defineProperty(hidden, 'hidden', { value: true });
		const symbol = { cli: 'claude' } as Record<PropertyKey, unknown>;
		symbol[Symbol('hidden')] = true;
		for (const invalid of [
			{ cli: 'Claude' }, { cli: 'claude', shimPath: '/tmp/injected' }, accessor, inherited, nonEnumerableCli,
			hidden, symbol, ['claude'], { cli: Object('claude') }, hostile,
		]) {
			assert.throws(() => currentChannel.call('window:1', 'setupMcp', [invalid]), /protocol/i);
		}
		assert.strictEqual(received.length, 1);
	});

	test('strictly rejects malformed arity and scalar types without partial mutation', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		const channel = new ParadisAgentBrowserChannel(fixture.service, connection);
		await channel.call('window:1', 'syncBindingAuthority', [authorityManifest(1, true, [{ token: 'token' }])]);
		fixture.seedBinding('token');

		for (const action of [
			() => channel.call('window:1', 'listBindings', {}),
			() => channel.call('window:1', 'listBindings', ['extra']),
			() => channel.call('window:1', 'unbind', [1]),
			() => channel.call('window:1', 'unbind', ['token', 'extra']),
			() => channel.call('window:1', 'unbindIfCurrent', ['token', '1']),
			() => channel.call('window:1', 'unbindIfCurrent', ['token', 0]),
			() => channel.call('window:1', 'syncBindingAuthority', [authorityManifest(2, true, []), 'extra']),
			() => channel.call('window:1', 'unknown', []),
		]) {
			assert.throws(action, /protocol/i);
		}
		assert.strictEqual(fixture.bindings.has('token'), true);
		assert.strictEqual(fixture.authority.isOwnedToken('token'), true);
	});

	test('rejects a malformed complete authority manifest atomically', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		fixture.seedBinding('token');

		await assert.rejects(fixture.service.syncBindingAuthority(connection, {
			revision: 2,
			complete: true,
			panes: 'malformed',
			browserViews: [],
		}), /protocol/i);
		assert.strictEqual(fixture.authority.isOwnedToken('token'), true);
		assert.strictEqual(fixture.bindings.has('token'), true);
		assert.strictEqual(fixture.authority.getCurrentAcceptedManifest(connection).revision, 1);
	});

	test('keeps revision PID and ownership atomic for late-invalid and owner-conflicting manifests', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token-a' }]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token-b', shellPid: 101 }]));

		await assert.rejects(fixture.service.syncBindingAuthority(connectionB, {
			revision: 2,
			complete: true,
			panes: [
				{ token: 'token-b', shellPid: 202, scope: { kind: 'unscoped' } },
				{ token: 'late-invalid', scope: { kind: 'managed', stateKey: '' } },
			],
			browserViews: [],
		}), /protocol/i);
		assert.strictEqual(fixture.authority.getCurrentAcceptedManifest(connectionB).revision, 1);
		assert.strictEqual(fixture.paneShells.get('token-b')?.shellPid, 101);
		assert.strictEqual(fixture.authority.isOwnedToken('late-invalid'), false);
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(2, true, [{ token: 'token-b', shellPid: 202 }]));

		await assert.rejects(fixture.service.syncBindingAuthority(connectionB, authorityManifest(3, true, [
			{ token: 'token-b', shellPid: 303 },
			{ token: 'token-a' },
		])), /protocol/i);
		assert.strictEqual(fixture.authority.getCurrentAcceptedManifest(connectionB).revision, 2);
		assert.strictEqual(fixture.paneShells.get('token-b')?.shellPid, 202);
		assert.strictEqual(fixture.authority.isCurrentOwnedToken(connectionA, 'token-a'), true);
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(3, true, [{ token: 'token-b', shellPid: 303 }]));
		assert.strictEqual(fixture.paneShells.get('token-b')?.shellPid, 303);
	});

	test('rejects duplicate shell PIDs across the full window projection before authority mutation', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token-a', shellPid: 501 }]));

		await assert.rejects(
			fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token-b', shellPid: 501 }])),
			/protocol/i,
		);
		assert.strictEqual(fixture.authority.isOwnedToken('token-b'), false);
		assert.strictEqual(fixture.paneShells.has('token-b'), false);
		await assert.rejects(
			fixture.service.syncBindingAuthority(connectionA, authorityManifest(2, true, [
				{ token: 'token-a', shellPid: 501 },
				{ token: 'token-c', shellPid: 501 },
			])),
			/protocol/i,
		);
		assert.strictEqual(fixture.authority.getCurrentAcceptedManifest(connectionA).revision, 1);
		assert.strictEqual(fixture.authority.isOwnedToken('token-c'), false);
	});

	test('fails closed for stale incomplete PID reuse until the old owner retires', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, false, [{ token: 'old-token', shellPid: 777 }]));
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(2, false, []));
		assert.strictEqual(fixture.paneShells.get('old-token')?.shellPid, 777);

		await assert.rejects(
			fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'new-token', shellPid: 777 }])),
			/protocol/i,
		);
		assert.strictEqual(Reflect.get(fixture.service, '_getTokenForShellPid').call(fixture.service, 777), 'old-token');

		// Even a corrupted legacy registry must never pick the first matching token.
		fixture.paneShells.set('corrupt-token', { windowCtx: 'window:2', token: 'corrupt-token', shellPid: 777 });
		fixture.authority.registerConnection('window:3', {});
		Reflect.get(fixture.authority, 'tokenOwners').set('corrupt-token', 'window:3');
		Reflect.get(fixture.authority, 'tokenOwnerLeases').set('corrupt-token', Object.freeze({ token: 'corrupt-token' }));
		assert.strictEqual(Reflect.get(fixture.service, '_getTokenForShellPid').call(fixture.service, 777), undefined);
		fixture.paneShells.delete('corrupt-token');

		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(3, true, []));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'new-token', shellPid: 777 }]));
		assert.strictEqual(Reflect.get(fixture.service, '_getTokenForShellPid').call(fixture.service, 777), 'new-token');
	});

	test('invalidates PID-derived ingress access whenever an accepted pane PID changes or disappears', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);

		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);
		assert.deepStrictEqual(fixture.effects, []);

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, [{ token: 'token', shellPid: 101 }]));
		assert.deepStrictEqual(fixture.effects, []);

		await fixture.service.syncBindingAuthority(connection, authorityManifest(3, true, [{ token: 'token', shellPid: 202 }]));
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 202);
		assert.deepStrictEqual(fixture.effects, ['close:token']);

		await fixture.service.syncBindingAuthority(connection, authorityManifest(4, true, [{ token: 'token' }]));
		assert.strictEqual(fixture.paneShells.has('token'), false);
		assert.deepStrictEqual(fixture.effects, ['close:token', 'close:token']);
	});

	test('scopes every list and mutation to current present owned tokens', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token-a' }]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token-b' }]));
		fixture.seedBinding('token-a', 'window:1', 'page-a');
		fixture.seedBinding('token-b', 'window:2', 'page-b');
		Reflect.get(fixture.service, '_seenTokens').add('token-a').add('token-b');
		Reflect.get(fixture.service, '_agentHookTokens').add('token-a').add('token-b');
		Reflect.get(fixture.service, '_paneStatuses').set('token-a', { status: 'working', changedAt: 1 }).set('token-b', { status: 'review', changedAt: 2 });

		assert.deepStrictEqual((await fixture.service.listBindings(connectionA)).map(binding => binding.token), ['token-a']);
		assert.deepStrictEqual(await fixture.service.listSeenTokens(connectionA), ['token-a']);
		assert.deepStrictEqual(await fixture.service.listAgentHookTokens(connectionA), ['token-a']);
		assert.deepStrictEqual((await fixture.service.listPaneStatuses(connectionA)).map(status => status.token), ['token-a']);
		assert.strictEqual(await fixture.service.unbind(connectionA, 'token-b'), false);
		assert.strictEqual(await fixture.service.unbind(connectionA, 'unknown-token'), false);
		assert.strictEqual(await fixture.service.notifyTerminalExit(connectionA, 'token-b'), false);
		assert.strictEqual(await fixture.service.acknowledgePaneStatus(connectionA, 'token-b'), false);
		assert.strictEqual(fixture.bindings.has('token-b'), true);
	});

	test('a pane\'s page overrides are released at the new generation when its sharing ends', async () => {
		const fixture = createFixture();
		const released: string[] = [];
		Reflect.set(fixture.service, '_pageOps', { releaseOwner: (token: string, generation: number) => released.push(`${token}:${generation}`) });
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		fixture.seedBinding('token');
		const generationBefore = Reflect.get(fixture.service, '_nextBindingGeneration') as number;
		assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);
		// The release carries the generation that retired the binding, so main drops everything set before it.
		assert.deepStrictEqual(released, [`token:${generationBefore + 1}`]);
	});

	test('returns one status snapshot scoped to the caller connection including owned hook-only tokens', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [
			{ token: 'status-a' },
			{ token: 'hook-only-a' },
		]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [
			{ token: 'status-b' },
			{ token: 'hook-only-b' },
		]));
		Reflect.get(fixture.service, '_paneStatuses')
			.set('status-a', { status: 'permission', changedAt: 11, cwd: '/repo/a' })
			.set('status-b', { status: 'review', changedAt: 22, cwd: '/repo/b' });
		Reflect.get(fixture.service, '_agentHookTokens')
			.add('status-a')
			.add('hook-only-a')
			.add('status-b')
			.add('hook-only-b');

		assert.deepStrictEqual(await fixture.service.listAgentStatusSnapshot(connectionA), {
			paneStatuses: [{ token: 'status-a', status: 'permission', changedAt: 11, cwd: '/repo/a' }],
			agentHookTokens: ['status-a', 'hook-only-a'],
		});
	});

	// 再起動後に復元したタブから前の会話を続けるための手がかり。hook の session_id を
	// ペインごとに控え、会話を終えた（SessionEnd）ら外す。呼び出し元のウィンドウの分だけを返す。
	test('reports the conversation running in each pane of the caller and drops it once the session ends', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'claude-a' }, { token: 'codex-a' }, { token: 'ended-a' }, { token: 'remote-a' }]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'claude-b' }]));
		const record = (token: string, event: string, sessionId: string | undefined, transcriptPath: string | undefined, cwd?: string, remote = false) =>
			Reflect.apply(Reflect.get(fixture.service, '_recordPaneSession'), fixture.service, [token, event, sessionId, transcriptPath, cwd, remote]);
		record('claude-a', 'UserPromptSubmit', 'session-claude', '/Users/example/.claude/projects/repo/session-claude.jsonl', '/repo/a');
		// ツールが cd した後の hook。分岐は会話を始めたフォルダで行うので、最初の cwd を保つ。
		record('claude-a', 'PostToolUse', 'session-claude', '/Users/example/.claude/projects/repo/session-claude.jsonl', '/repo/a/packages/web');
		record('codex-a', 'Stop', 'session-codex', '/Users/example/.codex/sessions/2026/rollout-session-codex.jsonl');
		record('ended-a', 'UserPromptSubmit', 'session-ended', '/Users/example/.claude/projects/repo/session-ended.jsonl');
		record('ended-a', 'SessionEnd', 'session-ended', undefined);
		record('claude-b', 'UserPromptSubmit', 'session-b', '/Users/example/.claude/projects/repo/session-b.jsonl');
		// 手元のペインで ssh した先から届いた hook には、接続先の会話の印を付ける。
		record('remote-a', 'UserPromptSubmit', 'session-remote', '/home/example/.claude/projects/repo/session-remote.jsonl', undefined, true);

		const snapshot = await fixture.service.listAgentStatusSnapshot(connectionA);
		assert.deepStrictEqual(snapshot.paneSessions?.map(session => ({ ...session, at: typeof session.at })), [
			{ token: 'claude-a', agent: 'claude', sessionId: 'session-claude', cwd: '/repo/a', at: 'number' },
			{ token: 'codex-a', agent: 'codex', sessionId: 'session-codex', at: 'number' },
			{ token: 'remote-a', agent: 'claude', sessionId: 'session-remote', remote: true, at: 'number' },
		]);
	});

	test('holds an Antigravity CLI tool call only for a verified process of a local pane, and returns the card answer to its wait', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'agy-local', shellPid: 100 }, { token: 'agy-remote', shellPid: 101, remoteAuthority: 'ssh-remote+dev' }]));
		let verdict = 'unverified';
		Reflect.set(fixture.service, '_classifyCaller', async () => verdict);
		paradisAntigravityApprovalHold.setPresence(() => true);
		paradisAntigravityApprovalHold.setGate(() => true);
		const send = async (token: string, path: string, body = '') => {
			const request = new TestRequest('POST', `/antigravity-approval/v1/${path}`, body);
			request.headers.authorization = `Bearer ${token}`;
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(request.body));
			request.emit('end');
			await pending;
			return response.body;
		};
		// agy の PreToolUse の形（キーの名前だけ実物に合わせた偽の値）
		const preToolUse = (id: string) => JSON.stringify({ conversationId: 'c1', hookEventName: 'PreToolUse', toolCall: { id, name: 'run_command', args: { CommandLine: 'ls' } } });
		try {
			const unverified = await send('agy-local', 'register', preToolUse('call_1'));
			verdict = 'pane';
			const remote = await send('agy-remote', 'register', preToolUse('call_2'));
			const notPreToolUse = await send('agy-local', 'register', JSON.stringify({ conversationId: 'c1', hookEventName: 'Stop' }));
			// hooks.json の timeout が 30 秒（待つ上限の設定が 0）のスクリプトは待たせない
			const noWait = await send('agy-local', 'register?limit=30', preToolUse('call_4'));
			const held = await send('agy-local', 'register?limit=150', preToolUse('call_3'));
			const id = held.slice('wait:'.length);
			const answered = paradisAntigravityApprovalHold.answer('agy-local', 'call_3', 'deny');
			const otherPaneWait = await send('agy-remote', `wait?id=${id}`);
			const wait = await send('agy-local', `wait?id=${id}`);
			assert.deepStrictEqual({ unverified, remote, notPreToolUse, noWait, held: /^wait:[0-9a-f]{32}$/.test(held), answered, otherPaneWait, wait }, {
				unverified: 'none', remote: 'none', notPreToolUse: 'none', noWait: 'none', held: true, answered: true, otherPaneWait: 'none', wait: 'deny',
			});
		} finally {
			paradisAntigravityApprovalHold.setPresence(() => false);
			paradisAntigravityApprovalHold.setGate(() => false);
			fixture.service.dispose();
		}
	});

	// Codex 0.167.0 の command center では、1 つの TUI の中で会話を切り替えられ、裏の会話の hook も同じペインのトークンで
	// 届く（実物の記録: paradisCodexCommandCenterHooksFixture.ts）。ペインの会話と状態は、画面に出ている会話のものだけにする。
	const codexApprovalHoldMs = paradisCodexApprovalReviews.holdMs;
	teardown(() => {
		paradisCodexApprovalReviews.forget('codex-switch');
		paradisCodexApprovalReviews.holdMs = codexApprovalHoldMs;
	});

	/** 自動の審査を待つ時間は、待ちそのものを確かめるテストだけが渡す。 */
	async function codexPaneFixture(holdMs = 0) {
		paradisCodexApprovalReviews.holdMs = holdMs;
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'codex-switch', shellPid: 100 }, { token: 'claude-switch', shellPid: 101 }]));
		Reflect.set(fixture.service, '_classifyCaller', async () => 'pane');
		Reflect.set(fixture.service, '_hookOwnership', new ParadisAgentHookOwnership({
			snapshot: async () => new Map([
				[100, { pid: 100, ppid: 1, command: 'zsh', startKey: 'shell-codex' }],
				[200, { pid: 200, ppid: 100, command: '/opt/codex/vendor/bin/codex --no-daemon', startKey: 'codex' }],
				[101, { pid: 101, ppid: 1, command: 'zsh', startKey: 'shell-claude' }],
				[201, { pid: 201, ppid: 101, command: 'claude', startKey: 'claude' }],
			])
		}));
		const send = async (token: string, pid: number, event: string, payload: Readonly<Record<string, unknown>>) => {
			const request = new TestRequest('POST', `/agent-hook?pane=${token}&event=${event}&pid=${pid}`, JSON.stringify(payload));
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(request.body));
			request.emit('end');
			await pending;
		};
		const paneSession = async (token: string) => (await fixture.service.listAgentStatusSnapshot(connection)).paneSessions?.find(session => session.token === token)?.sessionId;
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		return { fixture, connection, send, paneSession, status };
	}

	test('while a structured agent\'s start time cannot be read, the refusal checks still count its PID (they never fall open), and only the allow side drops it', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'user-pane', shellPid: 300 }]));
		const child = paradisStructuredAgentPanes.register();
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		// 無いプロセスの PID（ps が起動時刻を読めない）
		const missingPid = 2_000_000_000;
		try {
			assert.ok(child.attach(missingPid));
			const allow = await (Reflect.get(fixture.service, '_verifiedLocalPaneShell').call(fixture.service, token) as Promise<{ readonly shellPid: number } | undefined>);
			const refusal = (Reflect.get(fixture.service, '_localPaneShellsForRefusal').call(fixture.service) as { readonly token: string; readonly shellPid: number }[]).map(shell => shell.shellPid);
			assert.deepStrictEqual({ allow: allow?.shellPid, refusal, revoked: paradisStructuredAgentPanes.shellOf(token)?.shellPid }, {
				allow: undefined, refusal: [300, missingPid], revoked: missingPid,
			});
		} finally {
			child.dispose();
		}
	});

	test('a window shell that takes a structured agent\'s PID revokes the agent\'s root, and the agent\'s end clears its token state', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		const sleeper = spawn('sleep', ['30']);
		const childPid = sleeper.pid!;
		const child = paradisStructuredAgentPanes.register();
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const verified = async () => (await (Reflect.get(fixture.service, '_verifiedLocalPaneShell').call(fixture.service, token) as Promise<{ readonly shellPid: number } | undefined>))?.shellPid === childPid;
		try {
			assert.ok(child.attach(childPid));
			const before = await verified();
			// 子が終わって PID が使い回され、ウィンドウのシェルになった（ここでは同じ PID を同期して作る）
			await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'user-pane', shellPid: childPid }]));
			const afterOverlap = await verified();
			Reflect.get(fixture.service, '_paneStatuses').set(token, { status: 'working', changedAt: 1 });
			Reflect.get(fixture.service, '_hookReportedTokens').add(token);
			Reflect.get(fixture.service, '_onStructuredAgentReleased').call(fixture.service, token);
			assert.deepStrictEqual({ before, afterOverlap, stillRegistered: paradisStructuredAgentPanes.has(token), userPane: fixture.paneShells.get('user-pane')?.shellPid === childPid, status: Reflect.get(fixture.service, '_paneStatuses').has(token), hooks: Reflect.get(fixture.service, '_hookReportedTokens').has(token) }, {
				before: true, afterOverlap: false, stillRegistered: true, userPane: true, status: false, hooks: false,
			});
		} finally {
			child.dispose();
			sleeper.kill();
		}
	});

	test('a structured agent\'s hooks are accepted with its child as the root of the owner check, a process outside it cannot take its token, and nothing is accepted after the child ends', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'user-pane', shellPid: 300 }]));
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		Reflect.set(fixture.service, '_classifyCaller', async () => 'pane');
		const sleeper = spawn('sleep', ['30']);
		const childPid = sleeper.pid!;
		// shared process（この試験のプロセス）-> 構造化した claude（偽の子プロセス）-> サブエージェントの claude 510。利用者のペインの shell 300 -> claude 310
		Reflect.set(fixture.service, '_hookOwnership', new ParadisAgentHookOwnership({
			snapshot: async () => new Map([
				[childPid, { pid: childPid, ppid: process.pid, command: 'claude', startKey: 'structured' }],
				[510, { pid: 510, ppid: childPid, command: 'claude', startKey: 'structured-sub' }],
				[300, { pid: 300, ppid: 1, command: 'zsh', startKey: 'shell-user' }],
				[310, { pid: 310, ppid: 300, command: 'claude', startKey: 'user-claude' }],
			]),
		}));
		const child = paradisStructuredAgentPanes.register();
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		assert.ok(child.attach(childPid));
		const published: string[] = [];
		const listener = onParadisAgentHookEvent(event => {
			if (event.token === token) {
				published.push(`${event.event}:${event.sessionId ?? '?'}`);
			}
		});
		const send = async (pid: number, event: string, sessionId: string) => {
			const request = new TestRequest('POST', `/agent-hook?pane=${token}&event=${event}&pid=${pid}`, JSON.stringify({ session_id: sessionId, transcript_path: `/tmp/example/.claude/projects/p/${sessionId}.jsonl` }));
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(request.body));
			request.emit('end');
			await pending;
			return response.statusCode;
		};
		try {
			const statuses = [
				await send(childPid, 'SessionStart', 'own'),
				await send(childPid, 'UserPromptSubmit', 'own'),
				// 利用者のペインのエージェントが子のトークン（ps で読める）を名乗る
				await send(310, 'Stop', 'stolen'),
			];
			const shell = (await (Reflect.get(fixture.service, '_verifiedLocalPaneShell').call(fixture.service, token) as Promise<{ readonly shellPid: number } | undefined>))?.shellPid === childPid;
			child.dispose();
			const afterExit = await send(childPid, 'Stop', 'own');
			assert.deepStrictEqual({ statuses, afterExit, shell, published }, {
				statuses: [200, 200, 200],
				afterExit: 404,
				shell: true,
				published: ['SessionStart:own', 'UserPromptSubmit:own'],
			});
		} finally {
			listener.dispose();
			child.dispose();
			sleeper.kill();
		}
	});

	test('a Codex pane follows only the conversation on screen when the command center switches conversations (recorded on 0.167.0)', async () => {
		const { send, paneSession } = await codexPaneFixture();
		const names: Readonly<Record<string, string>> = { [PARADIS_CODEX_COMMAND_CENTER_SESSIONS.A]: 'A', [PARADIS_CODEX_COMMAND_CENTER_SESSIONS.B]: 'B', [PARADIS_CODEX_COMMAND_CENTER_SESSIONS.OLD]: 'OLD' };
		const published: string[] = [];
		const listener = onParadisAgentHookEvent(event => {
			if (event.token === 'codex-switch') {
				published.push(`${event.event}:${names[event.sessionId ?? ''] ?? '?'}`);
			}
		});
		try {
			const steps: string[] = [];
			for (const hook of PARADIS_CODEX_COMMAND_CENTER_HOOKS) {
				await send('codex-switch', 200, hook.event, hook.payload);
				steps.push(`${hook.step} ${hook.event}:${names[String(hook.payload.session_id)]} front=${hook.front} pane=${names[(await paneSession('codex-switch')) ?? ''] ?? 'none'}`);
			}
			assert.deepStrictEqual({ steps, published }, {
				steps: [
					'1 SessionStart:A front=A pane=A',
					'1 UserPromptSubmit:A front=A pane=A',
					'1 Stop:A front=A pane=A',
					'2 UserPromptSubmit:A front=A pane=A',
					'3 SessionStart:B front=B pane=B',
					'3 UserPromptSubmit:B front=B pane=B',
					'3 Stop:B front=B pane=B',
					// the background A finishes while B is on screen: the pane keeps B
					'4 Stop:A front=B pane=B',
					'7 SessionStart:OLD front=OLD pane=OLD',
					'7 UserPromptSubmit:OLD front=OLD pane=OLD',
					'7 Stop:OLD front=OLD pane=OLD',
					'6 UserPromptSubmit:A front=A pane=A',
					'6 Stop:A front=A pane=A',
				],
				// the background Stop reaches neither the phone nor the activity tree
				published: [
					'SessionStart:A', 'UserPromptSubmit:A', 'Stop:A', 'UserPromptSubmit:A',
					'SessionStart:B', 'UserPromptSubmit:B', 'Stop:B',
					'SessionStart:OLD', 'UserPromptSubmit:OLD', 'Stop:OLD',
					'UserPromptSubmit:A', 'Stop:A',
				],
			});
		} finally {
			listener.dispose();
		}
	});

	// Codex 0.167.0 の子エージェントの hook（実物の記録: paradisCodexSubagentHooksFixture.ts）。子の hook は親の会話の
	// session_id で届くので、子の UserPromptSubmit も含めてペインの会話は親のまま動かない。
	test('a Codex pane stays on the parent conversation while a sub-agent runs (recorded on 0.167.0)', async () => {
		const { send, paneSession, status } = await codexPaneFixture();
		const names: Readonly<Record<string, string>> = { [PARADIS_CODEX_SUBAGENT_SESSIONS.PARENT]: 'parent', [PARADIS_CODEX_SUBAGENT_SESSIONS.CHILD]: 'child' };
		const published: string[] = [];
		const listener = onParadisAgentHookEvent(event => {
			if (event.token === 'codex-switch') {
				published.push(`${event.event}:${names[event.sessionId ?? ''] ?? '?'}`);
			}
		});
		try {
			const steps: string[] = [];
			for (const hook of PARADIS_CODEX_SUBAGENT_HOOKS) {
				await send('codex-switch', 200, hook.event, hook.payload);
				steps.push(`${hook.from} ${hook.event} pane=${names[(await paneSession('codex-switch')) ?? ''] ?? 'none'} ${await status('codex-switch')}`);
			}
			assert.deepStrictEqual({ steps, published }, {
				steps: [
					'parent SessionStart pane=parent idle',
					'parent UserPromptSubmit pane=parent working',
					'parent PreToolUse pane=parent working',
					'parent PostToolUse pane=parent working',
					'child-boundary SubagentStart pane=parent working',
					// the sub-agent's first message arrives as a UserPromptSubmit with the parent's session_id
					'child UserPromptSubmit pane=parent working',
					'parent PreToolUse pane=parent working',
					'child PreToolUse pane=parent working',
					'child PostToolUse pane=parent working',
					// the sub-agent ends with SubagentStop, not Stop: the pane keeps working until the parent's Stop
					'child-boundary SubagentStop pane=parent working',
					'parent PostToolUse pane=parent working',
					'parent Stop pane=parent review',
				],
				published: [
					'SessionStart:parent', 'UserPromptSubmit:parent', 'PreToolUse:parent', 'PostToolUse:parent',
					'SubagentStart:parent', 'UserPromptSubmit:parent', 'PreToolUse:parent', 'PreToolUse:parent', 'PostToolUse:parent',
					'SubagentStop:parent', 'PostToolUse:parent', 'Stop:parent',
				],
			});
		} finally {
			listener.dispose();
		}
	});

	// 裏の会話の承認待ちは、偽のモデルにツールを呼ばせていないので記録が無い（同じ送り方からの推測）。表の会話の状態は
	// 変えずに、ペインを「待っている」として出し、その会話の次の hook で外す。Claude Code のペインは従来どおり乗り換える。
	test('a background Codex conversation waiting for approval shows the pane as waiting without taking it over, and Claude Code panes are unchanged', async () => {
		const { send, paneSession, status } = await codexPaneFixture();
		const { A, B } = PARADIS_CODEX_COMMAND_CENTER_SESSIONS;
		const codex = (event: string, sessionId: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('codex-switch', 200, event, { session_id: sessionId, transcript_path: `/Users/example/.codex/sessions/2026/11/07/rollout-2026-11-07T08-00-00-${sessionId}.jsonl`, cwd: '/Users/example/work', ...extra });
		const observed: string[] = [];
		const observe = async (label: string) => observed.push(`${label}: ${await status('codex-switch')} ${(await paneSession('codex-switch')) === B ? 'B' : 'A'}`);
		await codex('UserPromptSubmit', A, { prompt: 'run a command' });
		await codex('SessionStart', B, { source: 'startup' });
		await codex('UserPromptSubmit', B, { prompt: 'keep working' });
		await codex('PreToolUse', B, { tool_name: 'exec_command' });
		await observe('B working');
		await codex('PermissionRequest', A, { tool_name: 'exec_command' });
		await observe('A asks in the background');
		await codex('PostToolUse', A, { tool_name: 'exec_command' });
		await observe('A approved');
		await codex('SessionStart', A, { source: 'compact' });
		await observe('A compacts in the background');

		const claude = (sessionId: string) => send('claude-switch', 201, 'Stop', { session_id: sessionId, transcript_path: `/Users/example/.claude/projects/work/${sessionId}.jsonl`, cwd: '/Users/example/work' });
		await claude('claude-first');
		await claude('claude-second');
		assert.deepStrictEqual({ observed, claude: await paneSession('claude-switch') }, {
			observed: [
				'B working: working B',
				'A asks in the background: permission B',
				'A approved: working B',
				'A compacts in the background: working B',
			],
			claude: 'claude-second',
		});
	});

	// Codex は自動の審査より先に PermissionRequest を呼ぶ（0.180.0 を動かして測った順。paradisCodexApprovalReview.ts）。
	// 審査が決める間は作業中として出し、確認が画面に出た・待つ上限を過ぎたときだけ許可待ちにする。
	async function codexApprovalFixture(holdMs: number) {
		const { fixture, connection, send } = await codexPaneFixture(holdMs);
		// createFixture はコンストラクタを通らないので、そこで行う配線をここでする
		suiteStore.add(paradisCodexApprovalReviews.setWaitReader(token => Reflect.get(fixture.service, '_paneStatuses').get(token)?.status === 'permission'));
		suiteStore.add(paradisCodexApprovalReviews.onDidChange(change => Reflect.get(fixture.service, '_onCodexApprovalReviewChange').call(fixture.service, change)));
		const session = PARADIS_CODEX_COMMAND_CENTER_SESSIONS.A;
		const codex = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('codex-switch', 200, event, { session_id: session, transcript_path: `/Users/example/.codex/sessions/2026/12/27/rollout-2026-12-27T08-00-00-${session}.jsonl`, cwd: '/Users/example/work', ...extra });
		const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
		const osc = (state: string, kind?: string) => {
			Reflect.get(fixture.service, '_programStatusTimes')?.clear?.();
			return fixture.service.notePaneProgramStatus(connection, 'codex-switch', { state, app: 'codex', ...(kind !== undefined ? { kind } : {}) });
		};
		const shown = async () => {
			const snapshot = await fixture.service.listAgentStatusSnapshot(connection);
			const pane = snapshot.paneStatuses.find(entry => entry.token === 'codex-switch');
			return [pane?.status ?? 'idle', ...(pane?.reviewing ? ['reviewing'] : []), ...(pane?.confirmed ? ['confirmed'] : []), ...(snapshot.codexApprovalReviews ?? []).map(review => `watch:${review.phase}`)].join(' ');
		};
		const see = async (verdict: 'prompt' | 'settled') => {
			const review = (await fixture.service.listAgentStatusSnapshot(connection)).codexApprovalReviews?.[0];
			return fixture.service.noteCodexApprovalScreen(connection, 'codex-switch', review?.since ?? 0, verdict);
		};
		await codex('UserPromptSubmit', { prompt: 'run it' });
		return { fixture, connection, codex, bash, osc, shown, see };
	}

	test('an approval the Codex reviewer decides never shows the pane as waiting', async () => {
		const { fixture, codex, bash, osc, shown, see } = await codexApprovalFixture(60_000);
		const seen: string[] = [];
		await codex('PreToolUse', bash('sleep 9'));
		await codex('PermissionRequest', bash('sleep 9'));
		await osc('working');
		seen.push(`reviewing: ${await shown()}`);
		await see('settled');
		seen.push(`allowed, still running: ${await shown()}`);
		await codex('PostToolUse', bash('sleep 9'));
		seen.push(`done: ${await shown()}`);
		await codex('PermissionRequest', bash('ls'));
		await codex('PostToolUse', bash('ls'));
		seen.push(`allowed, short: ${await shown()}`);
		await codex('PermissionRequest', bash('touch a'));
		await codex('Stop');
		seen.push(`denied: ${await shown()}`);
		const stranger = await fixture.service.noteCodexApprovalScreen({}, 'codex-switch', 0, 'prompt');
		assert.deepStrictEqual({ seen, stranger }, {
			seen: [
				'reviewing: working reviewing watch:held',
				'allowed, still running: working watch:released',
				'done: working',
				'allowed, short: working',
				'denied: review',
			],
			stranger: false,
		});
	});

	test('a Codex approval is still reported after another tool ended, the parent stopped, or a wrong release', async () => {
		const pause = () => new Promise<void>(resolve => setTimeout(resolve, 120));
		const { codex, bash, osc, shown, see } = await codexApprovalFixture(60);
		const seen: string[] = [];
		await codex('PreToolUse', { ...bash('ls'), tool_use_id: 'call_1' });
		await codex('PreToolUse', { ...bash('touch a'), tool_use_id: 'call_2' });
		await codex('PermissionRequest', bash('touch a'));
		await codex('PostToolUse', { ...bash('ls'), tool_use_id: 'call_1' });
		seen.push(`another tool ended: ${await shown()}`);
		await pause();
		seen.push(`after the limit: ${await shown()}`);
		await codex('Stop');

		await codex('UserPromptSubmit', { prompt: 'again' });
		await codex('PermissionRequest', { ...bash('touch b'), agent_id: 'child', agent_type: 'default' });
		await codex('Stop');
		seen.push(`parent stopped: ${await shown()}`);
		await pause();
		seen.push(`sub-agent after the limit: ${await shown()}`);
		await codex('SubagentStop', { agent_id: 'child', agent_type: 'default' });
		seen.push(`sub-agent stopped: ${await shown()}`);

		await codex('UserPromptSubmit', { prompt: 'again' });
		await codex('PermissionRequest', { ...bash('touch b'), agent_id: 'child', agent_type: 'default' });
		await codex('Interrupt');
		seen.push(`parent interrupted: ${await shown()}`);
		await pause();
		seen.push(`sub-agent after the limit: ${await shown()}`);
		await codex('SubagentStop', { agent_id: 'child', agent_type: 'default' });
		seen.push(`sub-agent stopped: ${await shown()}`);

		paradisCodexApprovalReviews.holdMs = 60_000;
		await codex('UserPromptSubmit', { prompt: 'again' });
		await codex('PermissionRequest', { ...bash('touch b'), agent_id: 'child', agent_type: 'default' });
		await codex('SubagentStop', { agent_id: 'child', agent_type: 'default' });
		seen.push(`denied sub-agent stopped: ${await shown()}`);
		await codex('PermissionRequest', bash('touch c'));
		await see('settled');
		await codex('PostToolUse', { ...bash('ls'), tool_use_id: 'call_3' });
		seen.push(`wrong release: ${await shown()}`);
		const changed = await osc('blocked', 'permission');
		seen.push(`prompt: ${changed} ${await shown()}`);
		assert.deepStrictEqual(seen, [
			'another tool ended: working watch:held',
			'after the limit: permission confirmed watch:overdue',
			'parent stopped: review watch:held',
			'sub-agent after the limit: permission confirmed watch:overdue',
			'sub-agent stopped: review',
			'parent interrupted: idle watch:held',
			'sub-agent after the limit: permission confirmed watch:overdue',
			'sub-agent stopped: idle',
			'denied sub-agent stopped: working',
			'wrong release: working watch:released',
			'prompt: true permission confirmed',
		]);
	});

	// 使用量の上限・中断・CLI の終了では、ターンの終わりの hook が来ない（会話の記録とシェルの知らせだけで分かる）
	test('an approval whose turn or CLI ended without a hook is not reported later, unless Codex is only paused or the end is an older one', async () => {
		const pause = () => new Promise<void>(resolve => setTimeout(resolve, 120));
		const { fixture, codex, bash, shown } = await codexApprovalFixture(60);
		const service = fixture.service as unknown as {
			_settlePaneTurnEnded(token: string, at: number, cause: 'turn' | 'cli-exit' | 'paused', endedAt?: number): void;
			_settlePaneAwaitingUser(token: string, includeQuestion?: boolean, endedAt?: number): void;
		};
		const ended = (cause: 'turn' | 'cli-exit' | 'paused', endedAt?: number) => service._settlePaneTurnEnded('codex-switch', Date.now(), cause, endedAt);
		const child = { ...bash('touch b'), agent_id: 'child', agent_type: 'default' };
		const run = async (end: () => void, options: { readonly child?: boolean; readonly waitFirst?: boolean } = {}) => {
			paradisCodexApprovalReviews.forget('codex-switch');
			await codex('UserPromptSubmit', { prompt: 'again' });
			await codex('PermissionRequest', bash('touch a'));
			if (options.child) {
				await codex('PermissionRequest', child);
			}
			if (options.waitFirst) {
				await pause();
			}
			end();
			const now = await shown();
			await pause();
			return [now, await shown()];
		};
		assert.deepStrictEqual({
			failed: await run(() => ended('turn')),
			failedAfterTheLimit: await run(() => ended('turn'), { waitFirst: true }),
			failedWithSubAgent: await run(() => ended('turn'), { child: true }),
			rejected: await run(() => service._settlePaneAwaitingUser('codex-switch')),
			rejectedWithSubAgent: await run(() => service._settlePaneAwaitingUser('codex-switch'), { child: true }),
			exited: await run(() => ended('cli-exit')),
			exitedWithSubAgent: await run(() => ended('cli-exit'), { child: true }),
			paused: await run(() => ended('paused')),
			olderEnd: await run(() => ended('turn', Date.now() - 5_000)),
			olderInterrupt: await run(() => service._settlePaneAwaitingUser('codex-switch', false, Date.now() - 5_000)),
		}, {
			failed: ['review', 'review'],
			failedAfterTheLimit: ['review', 'review'],
			failedWithSubAgent: ['working reviewing watch:held', 'permission confirmed watch:overdue'],
			rejected: ['idle', 'idle'],
			rejectedWithSubAgent: ['idle watch:held', 'permission confirmed watch:overdue'],
			exited: ['idle', 'idle'],
			exitedWithSubAgent: ['idle', 'idle'],
			paused: ['working reviewing watch:held', 'permission confirmed watch:overdue'],
			olderEnd: ['working reviewing watch:held', 'permission confirmed watch:overdue'],
			olderInterrupt: ['idle watch:held', 'permission confirmed watch:overdue'],
		});
	});

	test('a Codex approval that needs the user is shown as soon as the prompt is seen, or after the limit when nothing can be read', async () => {
		const osc = await codexApprovalFixture(60_000);
		await osc.codex('PermissionRequest', osc.bash('touch a'));
		const changed = await osc.osc('blocked', 'permission');
		const seen = [`terminal state: ${await osc.shown()}`];
		await osc.osc('working');
		await osc.codex('PostToolUse', osc.bash('touch a'));
		seen.push(`answered: ${await osc.shown()}`);
		await osc.codex('PermissionRequest', osc.bash('touch b'));
		await osc.see('settled');
		await osc.see('prompt');
		seen.push(`prompt after a wrong release: ${await osc.shown()}`);
		await osc.codex('Stop');

		// SSH 先・WSL で画面も端末の状態も読めないとき
		paradisCodexApprovalReviews.holdMs = 20;
		await osc.codex('UserPromptSubmit', { prompt: 'again' });
		await osc.codex('PermissionRequest', osc.bash('touch c'));
		seen.push(`unreadable, waiting: ${await osc.shown()}`);
		await new Promise<void>(resolve => setTimeout(resolve, 60));
		seen.push(`unreadable, after the limit: ${await osc.shown()}`);
		assert.deepStrictEqual({ changed, seen }, {
			changed: true,
			seen: [
				'terminal state: permission confirmed',
				'answered: working',
				'prompt after a wrong release: permission confirmed',
				'unreadable, waiting: working reviewing watch:held',
				'unreadable, after the limit: permission confirmed watch:overdue',
			],
		});
	});

	// 承認待ちのまま Codex を終えた（シェルへ戻った・落ちた）ら、裏の会話の承認待ちの印も消す。その会話の hook はもう来ない。
	test('a background Codex approval wait goes away when Codex ends in the pane', async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const { A, B } = PARADIS_CODEX_COMMAND_CENTER_SESSIONS;
		const codex = (event: string, sessionId: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('codex-switch', 200, event, { session_id: sessionId, transcript_path: `/Users/example/.codex/sessions/2026/11/07/rollout-2026-11-07T08-00-00-${sessionId}.jsonl`, cwd: '/Users/example/work', ...extra });
		await codex('UserPromptSubmit', A, { prompt: 'run a command' });
		await codex('UserPromptSubmit', B, { prompt: 'keep working' });
		await codex('Stop', B);
		await codex('PermissionRequest', A, { tool_name: 'exec_command' });
		const waiting = await status('codex-switch');
		// the renderer reports the end of the foreground Codex as a cleared program status
		const changed = await fixture.service.notePaneProgramStatus(connection, 'codex-switch', { state: 'clear', app: 'codex' });
		assert.deepStrictEqual({ waiting, changed, after: await status('codex-switch') }, { waiting: 'permission', changed: true, after: 'review' });
	});

	// 普通の再起動では、ペインの会話の控え（_paneSessions）も残らない。最初に届いたのが裏の会話の Stop でも表に固定せず、
	// その後の表の会話の承認待ちはそのまま通す。表は次に送ったとき（UserPromptSubmit）に決まる。
	test('after a restart without a kept conversation, a background Stop that arrives first does not fix the conversation on screen', async () => {
		const { send, paneSession, status } = await codexPaneFixture();
		const { A, B } = PARADIS_CODEX_COMMAND_CENTER_SESSIONS;
		const codex = (event: string, sessionId: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('codex-switch', 200, event, { session_id: sessionId, transcript_path: `/Users/example/.codex/sessions/2026/11/07/rollout-2026-11-07T08-00-00-${sessionId}.jsonl`, cwd: '/Users/example/work', ...extra });
		const observed: string[] = [];
		const observe = async (label: string) => observed.push(`${label}: ${await status('codex-switch')} ${(await paneSession('codex-switch')) === B ? 'B' : 'A'}`);
		// A runs in the background, B is on screen
		await codex('Stop', A);
		await observe('background A stops first');
		await codex('PermissionRequest', B, { tool_name: 'exec_command' });
		await observe('B on screen asks');
		await codex('PostToolUse', B, { tool_name: 'exec_command' });
		await codex('UserPromptSubmit', B, { prompt: 'next' });
		await codex('Stop', A);
		await observe('background A stops after B was sent');
		assert.deepStrictEqual(observed, [
			'background A stops first: review A',
			'B on screen asks: permission B',
			'background A stops after B was sent: working B',
		]);
	});

	// 休止（G-03）: 完了して放ってあるペインのエージェントだけを止め、止めた所有者の SessionEnd は完了（review）にも
	// hook のバスにも流さない（見終えたペインに緑の点・通知・読み上げを出さない）。再開の SessionStart からは普段どおり。
	test('hibernating a finished pane stops only its agent and drops the SessionEnd it sends while stopping', async () => {
		const { fixture, connection, send, status, paneSession } = await codexPaneFixture();
		const processes = new Map([
			[101, { pid: 101, ppid: 1, command: 'zsh', startKey: 'shell-claude' }],
			[201, { pid: 201, ppid: 101, command: 'claude --dangerously-skip-permissions', startKey: 'claude' }],
		]);
		Reflect.set(fixture.service, '_hookOwnership', new ParadisAgentHookOwnership({ snapshot: async () => new Map(processes) }));
		const claude = (pid: number, event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', pid, event, { session_id: 'claude-hib', transcript_path: '/Users/example/.claude/projects/work/claude-hib.jsonl', cwd: '/Users/example/work', ...extra });
		const signals: string[] = [];
		Reflect.set(fixture.service, '_signalProcess', (pid: number, signal: string) => signals.push(`${signal} ${pid}`));
		Reflect.set(fixture.service, '_isProcessAlive', (pid: number) => processes.has(pid));
		// 止められた Claude Code は終わり際に SessionEnd を送ってから終わる
		Reflect.set(fixture.service, '_hibernationGrace', async () => {
			await claude(201, 'SessionEnd', { reason: 'other' });
			processes.delete(201);
		});
		const published: string[] = [];
		const listener = onParadisAgentHookEvent(event => {
			if (event.token === 'claude-switch') {
				published.push(event.event);
			}
		});
		try {
			const observed: string[] = [];
			await claude(201, 'SessionStart', { source: 'startup' });
			await claude(201, 'UserPromptSubmit', { prompt: 'work' });
			observed.push(`while working: ${JSON.stringify(await fixture.service.hibernatePane(connection, 'claude-switch', 'claude-hib'))}`);
			await claude(201, 'Stop');
			// 見終えた（idle）ペインを止める
			await fixture.service.acknowledgePaneStatus(connection, 'claude-switch');
			observed.push(`other conversation: ${JSON.stringify(await fixture.service.hibernatePane(connection, 'claude-switch', 'another'))}`);
			processes.set(301, { pid: 301, ppid: 201, command: '/bin/zsh -c sleep 600', startKey: 'bg' });
			observed.push(`background command: ${JSON.stringify(await fixture.service.hibernatePane(connection, 'claude-switch', 'claude-hib'))}`);
			observed.push(`background command (close when done): ${JSON.stringify(await fixture.service.paneBackgroundWork(connection, 'claude-switch'))}`);
			processes.delete(301);
			// Claude Code が会話の間ずっと起こしている git の fsmonitor の見張り（実機の形）は裏の作業ではない。配下に別のものが
			// 居れば裏の作業として断る
			const watchdog = `/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh /opt/homebrew/bin/git -c protocol.ext.allow=never -c gc.auto=0 -c core.fsmonitor= fsmonitor--daemon run`;
			processes.set(501, { pid: 501, ppid: 201, command: watchdog, startKey: 'watchdog' });
			processes.set(502, { pid: 502, ppid: 501, command: '/opt/homebrew/bin/git -c protocol.ext.allow=never -c gc.auto=0 -c core.fsmonitor= fsmonitor--daemon run', startKey: 'fsmonitor' });
			processes.set(503, { pid: 503, ppid: 502, command: watchdog, startKey: 'stopper' });
			processes.set(504, { pid: 504, ppid: 501, command: 'sleep 600', startKey: 'other' });
			observed.push(`fsmonitor with something else: ${JSON.stringify(await fixture.service.paneBackgroundWork(connection, 'claude-switch'))}`);
			processes.delete(504);
			observed.push(`fsmonitor only (close when done): ${JSON.stringify(await fixture.service.paneBackgroundWork(connection, 'claude-switch'))}`);
			// MCP の起動役（npm exec）の下のシェルは裏のコマンドではない
			processes.set(401, { pid: 401, ppid: 201, command: 'npm exec aivis-mcp@latest', startKey: 'npm' });
			processes.set(402, { pid: 402, ppid: 401, command: 'sh -c aivis-mcp', startKey: 'mcp' });
			published.length = 0;
			observed.push(`idle: ${JSON.stringify(await fixture.service.hibernatePane(connection, 'claude-switch', 'claude-hib'))}`);
			observed.push(`after: status=${await status('claude-switch')} session=${await paneSession('claude-switch') ?? 'none'} published=${published.join(',') || 'none'} signals=${signals.join(',')}`);
			// 再開した Claude Code
			processes.set(202, { pid: 202, ppid: 101, command: 'claude --resume claude-hib', startKey: 'claude-2' });
			await claude(202, 'SessionStart', { source: 'resume' });
			await claude(202, 'UserPromptSubmit', { prompt: 'more' });
			await claude(202, 'Stop');
			observed.push(`resumed: status=${await status('claude-switch')} session=${await paneSession('claude-switch') ?? 'none'} published=${published.join(',')}`);
			assert.deepStrictEqual(observed, [
				'while working: {"ok":false,"reason":"status-changed"}',
				'other conversation: {"ok":false,"reason":"session-changed"}',
				'background command: {"ok":false,"reason":"background-shell"}',
				'background command (close when done): {"work":"busy","reason":"background-shell"}',
				'fsmonitor with something else: {"work":"busy","reason":"background-shell"}',
				'fsmonitor only (close when done): {"work":"none"}',
				'idle: {"ok":true,"bypass":true,"killed":false}',
				'after: status=idle session=none published=none signals=SIGTERM 201',
				'resumed: status=review session=claude-hib published=SessionStart,UserPromptSubmit,Stop',
			]);
		} finally {
			listener.dispose();
		}
	});

	// MCP サーバーが入力を求めている間（Claude Code の Elicitation hook）は許可待ち。決着（ElicitationResult）で
	// 待つ前の状態へ戻す: 作業中なら作業中、待機中なら待機、完了なら鳴らさない完了（Orca #33517）。
	test('an MCP elicitation shows the Claude Code pane as waiting and the result restores the state from before', async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-elicit', transcript_path: '/Users/example/.claude/projects/work/claude-elicit.jsonl', cwd: '/Users/example/work', ...extra });
		const quiet = async () => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === 'claude-switch')?.quiet === true;
		const observed: string[] = [];
		const observe = async (label: string) => observed.push(`${label}: ${await status('claude-switch')}${await quiet() ? ' (quiet)' : ''}`);
		const elicit = { mcp_server_name: 'github', message: 'Sign in', mode: 'url' };
		await claude('UserPromptSubmit', { prompt: 'use the server' });
		await claude('PreToolUse', { tool_name: 'mcp__github__search', tool_use_id: 'toolu_1' });
		await claude('Elicitation', elicit);
		await observe('asks during a turn');
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'accept' });
		await observe('answered during a turn');
		await claude('Stop');
		await observe('turn ends');
		await claude('Elicitation', elicit);
		await observe('asks after the turn');
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'cancel' });
		await observe('answered after the turn');
		await claude('SessionEnd');
		await claude('TerminalExit');
		await claude('Elicitation', elicit);
		await observe('asks while idle');
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'decline' });
		await observe('answered while idle');
		// 依頼が重なったら、最後の決着で戻す
		await claude('UserPromptSubmit', { prompt: 'use two servers' });
		await claude('Elicitation', elicit);
		await claude('Elicitation', { ...elicit, mcp_server_name: 'linear' });
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'accept' });
		await observe('one of two answered');
		await claude('ElicitationResult', { mcp_server_name: 'linear', action: 'accept' });
		await observe('both answered');
		// ターンの区切りの後に届いた決着（覚えが無い）は状態を変えない
		await claude('Elicitation', elicit);
		await claude('Stop');
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'cancel' });
		await observe('answered after a Stop');
		assert.deepStrictEqual(observed, [
			'asks during a turn: permission',
			'answered during a turn: working',
			'turn ends: review',
			'asks after the turn: permission',
			'answered after the turn: review (quiet)',
			'asks while idle: permission',
			'answered while idle: idle',
			'one of two answered: permission',
			'both answered: working',
			'answered after a Stop: review',
		]);
	});

	// Claude Code 2.1.354 の実測: サンドボックスが止めたサイト・場所の許可の確認は、Stop の後に Notification だけで知らせる。
	// 許可すると続きのターンの UserPromptSubmit が来るが、断ると何も来ないので、画面で消えたのを見たウィンドウが戻す。
	test('a sandbox prompt after the turn shows the Claude Code pane as waiting until it is allowed or leaves the screen', async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-sandbox', transcript_path: '/Users/example/.claude/projects/work/claude-sandbox.jsonl', cwd: '/Users/example/work', ...extra });
		const pane = async () => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === 'claude-switch');
		const observed: string[] = [];
		const observe = async (label: string) => observed.push(`${label}: ${await status('claude-switch')}${(await pane())?.quiet === true ? ' (quiet)' : ''}`);
		const network = { message: 'A sandboxed command needs network access', notification_type: 'permission_prompt' };
		const path = { message: 'A sandboxed command needs access to a closed path', notification_type: 'permission_prompt' };
		const settle = async (since?: number) => String(await fixture.service.settleSandboxAskOffScreen(connection, 'claude-switch', since ?? (await pane())?.changedAt ?? 0));
		await claude('UserPromptSubmit', { prompt: 'fetch the page' });
		await claude('Stop');
		await observe('turn ends');
		observed.push(`nothing to settle: ${await settle()}`);
		await claude('Notification', network);
		await observe('asks for a site');
		observed.push(`an older wait: ${await settle(1)}`);
		observed.push(`denied: ${await settle()}`);
		await observe('denied');
		await claude('Notification', path);
		await claude('Notification', network);
		await observe('asks twice');
		observed.push(`both left the screen: ${await settle()}`);
		await observe('both left the screen');
		await claude('Notification', network);
		await claude('UserPromptSubmit', { prompt: 'The network filter now allows "example.com".' });
		await observe('allowed');
		// MCP の入力の依頼は、画面では解かない（決着の hook が来る）
		await claude('Elicitation', { mcp_server_name: 'github', message: 'Sign in' });
		observed.push(`an MCP elicitation: ${await settle()}`);
		await claude('ElicitationResult', { mcp_server_name: 'github', action: 'accept' });
		// auto mode の安全の確認が使えないときの選択（ターンの途中に出て、選ぶまで止まる）
		await claude('Notification', { message: 'Auto mode can\'t check actions in this session and needs your choice', notification_type: 'agent_needs_input' });
		await observe('auto mode asks how to go on');
		await claude('Interrupt', { reason: 'stop' });
		await observe('stopped with Esc');
		assert.deepStrictEqual(observed, [
			'turn ends: review',
			'nothing to settle: false',
			'asks for a site: permission',
			'an older wait: false',
			'denied: true',
			'denied: review (quiet)',
			'asks twice: permission',
			'both left the screen: true',
			'both left the screen: review (quiet)',
			'allowed: working',
			'an MCP elicitation: false',
			'auto mode asks how to go on: permission',
			'stopped with Esc: idle',
		]);
	});

	// 作業中の Esc、許可・質問の Esc と「No」で Claude Code（2.1.335+）が送るのは Interrupt だけ（2.1.346 で実測）。待機へ
	// 戻し、止まって次の指示を待つペインに数える（タブに完了の緑を付けない）。完了の後に届いた中断は完了の印を消さない
	test('an Interrupt hook after work, a permission or a question returns the pane to idle as stopped for the user, and leaves a completed pane alone', async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-stop', transcript_path: '/Users/example/.claude/projects/work/claude-stop.jsonl', cwd: '/Users/example/work', ...extra });
		const observed: string[] = [];
		const observe = async (label: string) => {
			const awaiting = (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens?.includes('claude-switch') === true;
			observed.push(`${label}: ${await status('claude-switch')}${awaiting ? ' (stopped for the user)' : ''}`);
		};
		await claude('UserPromptSubmit', { prompt: 'work' });
		await claude('Interrupt', { source: 'user', reason: 'stop', via: 'terminal' });
		await observe('Esc while working');
		// Esc で止めたツールの失敗が遅れて届いても、作業中へ戻さない
		await claude('PostToolUseFailure', { tool_name: 'Bash', tool_use_id: 'toolu_0', is_interrupt: true });
		await observe('late failure of the stopped tool');
		await claude('UserPromptSubmit', { prompt: 'run it' });
		await observe('next turn');
		await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
		await claude('PermissionRequest', { tool_name: 'Bash' });
		await claude('Interrupt', { source: 'user', reason: 'permission_denied', via: 'terminal' });
		await observe('permission refused');
		await claude('UserPromptSubmit', { prompt: 'ask me' });
		await claude('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_2' });
		await claude('PermissionRequest', { tool_name: 'AskUserQuestion' });
		await observe('asks');
		await claude('Interrupt', { source: 'user', reason: 'permission_denied', via: 'terminal' });
		await observe('question cancelled');
		await claude('UserPromptSubmit', { prompt: 'finish' });
		await claude('Stop');
		await claude('Interrupt', { source: 'user', reason: 'rewind', via: 'terminal' });
		await observe('rewind after the turn ended');
		assert.deepStrictEqual(observed, [
			'Esc while working: idle (stopped for the user)',
			'late failure of the stopped tool: idle (stopped for the user)',
			'next turn: working',
			'permission refused: idle (stopped for the user)',
			'asks: question',
			'question cancelled: idle (stopped for the user)',
			'rewind after the turn ended: review',
		]);
	});

	test('a turn that ends with StopFailure is a review marked as failed, and the next turn or a normal Stop drops the mark', async () => {
		const { fixture, connection, send } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-fail', transcript_path: '/Users/example/.claude/projects/work/claude-fail.jsonl', cwd: '/Users/example/work', ...extra });
		const observed: string[] = [];
		const observe = async (label: string) => {
			const entry = (await fixture.service.listPaneStatuses(connection)).find(candidate => candidate.token === 'claude-switch');
			const marked = (await fixture.service.listAgentStatusSnapshot(connection)).failedTokens?.includes('claude-switch') === true;
			observed.push(`${label}: ${entry?.status ?? 'idle'}${entry?.failed === true ? ' (failed)' : ''}${marked ? ' (marked)' : ''}`);
		};
		await claude('UserPromptSubmit', { prompt: 'work' });
		await claude('StopFailure', { error: 'rate_limit' });
		await observe('API error');
		// 今いるスペースで既読になって状態が消えても、失敗の印は次の状態まで残る
		await fixture.service.acknowledgePaneStatus(connection, 'claude-switch');
		await observe('acknowledged');
		await claude('StopFailure', { error: 'rate_limit' });
		// 確認待ちのまま届いた Stop は、終わり方を知らせ直したので失敗の印を外す
		await claude('Stop');
		await observe('a Stop after the failure');
		await claude('UserPromptSubmit', { prompt: 'again' });
		await observe('next turn');
		await claude('Stop');
		await observe('finished');
		assert.deepStrictEqual(observed, [
			'API error: review (failed) (marked)',
			'acknowledged: idle (marked)',
			'a Stop after the failure: review',
			'next turn: working',
			'finished: review',
		]);
	});

	// 完了の通知を 1 ターン 1 回にする鍵はターンの開始時刻。時計が進まないうちに次のターンが始まっても（同じミリ秒・
	// 時計の巻き戻り）、新しいターンの最初の完了は鳴らす。同じターンで重ねて止まった分だけ鳴らさない。
	test('the first completion of a new user turn is announced even when the clock has not advanced since the turn before', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-turns', transcript_path: '/Users/example/.claude/projects/work/claude-turns.jsonl', cwd: '/Users/example/work', ...extra });
		const quiet = async () => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === 'claude-switch')?.quiet === true;
		const observed: string[] = [];
		const observe = async (label: string) => observed.push(`${label}: ${await status('claude-switch')}${await quiet() ? ' (quiet)' : ''}`);
		const startedAt = Date.now();
		await claude('UserPromptSubmit', { prompt: 'first' });
		await claude('Stop');
		await observe('first turn');
		await claude('UserPromptSubmit', { prompt: 'second' });
		await claude('Stop');
		await observe('second turn');
		// バックグラウンドの完了の知らせで起きて止まるのは、同じターンの 2 回目
		await claude('UserPromptSubmit', { prompt: '<task-notification>done</task-notification>' });
		await claude('Stop');
		await observe('woken in the second turn');
		assert.deepStrictEqual({ observed, clockAdvancedBy: Date.now() - startedAt }, {
			observed: [
				'first turn: review',
				'second turn: review',
				'woken in the second turn: review (quiet)',
			],
			clockAdvancedBy: 0,
		});
	}));

	// Para Code が止まっている間の hook の控え（W2-20）は、ペインの同期の後に流し直す。完了は鳴らさない印、
	// 許可要求は画面を確かめてもらうまで状態にもカードにもしない。この起動で本物の hook が届いたペインと
	// 古すぎる許可要求は触らない。
	test('replays spooled hooks after the pane sync: a quiet completion mark, and a permission only once the screen shows it', async function () {
		this.timeout(10_000);
		const fixture = createFixture();
		const dir = await fs.mkdtemp(join(tmpdir(), 'paradis-replay-'));
		const events: IParadisAgentHookEvent[] = [];
		const subscription = onParadisAgentHookEvent(event => events.push(event));
		try {
			Reflect.set(fixture.service, '_hookSpoolDir', dir);
			const now = Math.floor(Date.now() / 1000);
			const spool = (token: string, lines: readonly object[]) => fs.writeFile(join(dir, `pane-${paradisAgentHookSpoolHash(token)}.jsonl`), lines.map(line => JSON.stringify({ v: 1, ...line })).join('\n') + '\n');
			await spool('done', [{ event: 'UserPromptSubmit', t: now - 60, payload: { session_id: 's-done' } }, { event: 'Stop', t: now - 30, payload: { session_id: 's-done', cwd: '/repo' } }]);
			await spool('asking', [{ event: 'PermissionRequest', t: now - 10, payload: { tool_name: 'Bash', tool_input: { command: 'ls' } } }]);
			await spool('stale', [{ event: 'PermissionRequest', t: now - 3_600, payload: null }]);
			await spool('live', [{ event: 'Stop', t: now - 5, payload: null }]);
			// Para Code の終了・PC の再起動で CLI ごと終わった（SessionEnd）ペインは、素のシェルで戻るので印を付けない
			await spool('ended', [{ event: 'Stop', t: now - 40, payload: { session_id: 's-ended' } }, { event: 'SessionEnd', t: now - 35, payload: { session_id: 's-ended' } }]);
			Reflect.get(fixture.service, '_hookReportedTokens').add('live');
			// 前の Para Code が生きていた間（返事が遅れて控えた重複の恐れ）と、この起動で既に届いた ID は流さない。
			await spool('before-exit', [{ event: 'Stop', t: now - 50, payload: null }]);
			await spool('duplicate', [{ id: 'already-seen', event: 'Stop', t: now - 20, payload: null }]);
			Reflect.set(fixture.service, '_hookSpoolReplayAfter', (now - 45) * 1000);
			Reflect.get(fixture.service, '_recentHookIds').add('already-seen');
			const connection = {};
			fixture.service.registerRendererConnection('window:1', connection);
			await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'done' }, { token: 'asking' }, { token: 'stale' }, { token: 'live' }, { token: 'before-exit' }, { token: 'duplicate' }, { token: 'ended' }]));
			for (let attempt = 0; attempt < 100 && (await fs.readdir(dir)).length > 0; attempt++) {
				await new Promise(resolve => setTimeout(resolve, 20));
			}
			await new Promise(resolve => setTimeout(resolve, 20));

			const before = await fixture.service.listAgentStatusSnapshot(connection);
			const confirmedUnknown = await fixture.service.confirmReplayedPrompt(connection, 'stale');
			const confirmed = await fixture.service.confirmReplayedPrompt(connection, 'asking');
			const after = await fixture.service.listAgentStatusSnapshot(connection);
			assert.deepStrictEqual({
				left: await fs.readdir(dir),
				statusesBefore: before.paneStatuses,
				hookPanesBefore: [...before.agentHookTokens].sort(),
				promptsBefore: before.replayedPrompts,
				confirmedUnknown,
				confirmed,
				statusesAfter: after.paneStatuses.map(status => ({ token: status.token, status: status.status, quiet: status.quiet })),
				promptsAfter: after.replayedPrompts,
				events: events.map(event => ({ token: event.token, event: event.event, toolName: event.toolName })),
			}, {
				left: [],
				statusesBefore: [{ token: 'done', status: 'review', changedAt: (now - 30) * 1000, cwd: '/repo', quiet: true }],
				// 控えを読んだペインは hook の届くペインに数える。CLI ごと終わった ended は数えない
				hookPanesBefore: ['asking', 'done'],
				promptsBefore: [{ token: 'asking', status: 'permission' }],
				confirmedUnknown: false,
				confirmed: true,
				statusesAfter: [{ token: 'done', status: 'review', quiet: true }, { token: 'asking', status: 'permission', quiet: undefined }],
				promptsAfter: undefined,
				events: [{ token: 'asking', event: 'PermissionRequest', toolName: 'Bash' }],
			});
		} finally {
			subscription.dispose();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	// 許可の確認が画面から消えて作業中になったのをウィンドウが見たら、許可待ちを作業中へ戻す。ウィンドウが見ていた許可待ち
	// （changedAt）より後に別の許可要求で付け直された許可待ちと、許可待ちでないペインは触らない。
	test('moves a permission wait back to working once the window saw the prompt leave the screen, but not a newer wait', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'answered' }, { token: 'asked-again' }, { token: 'done' }]));
		const statuses: Map<string, { status: string; changedAt: number; cwd?: string }> = Reflect.get(fixture.service, '_paneStatuses');
		statuses.set('answered', { status: 'permission', changedAt: 1_000, cwd: '/repo' });
		statuses.set('asked-again', { status: 'permission', changedAt: 2_000 });
		statuses.set('done', { status: 'review', changedAt: 1_000 });
		const results = [
			// 登録されていないウィンドウからは受け付けない
			await fixture.service.settlePanePermissionOffScreen({}, 'asked-again', 2_000),
			await fixture.service.settlePanePermissionOffScreen(connection, 'answered', 1_000),
			await fixture.service.settlePanePermissionOffScreen(connection, 'asked-again', 1_500),
			await fixture.service.settlePanePermissionOffScreen(connection, 'done', 1_000),
		];
		assert.deepStrictEqual({
			results,
			statuses: [...statuses].map(([token, entry]) => ({ token, status: entry.status, cwd: entry.cwd })),
		}, {
			results: [false, true, false, false],
			statuses: [
				{ token: 'answered', status: 'working', cwd: '/repo' },
				{ token: 'asked-again', status: 'permission', cwd: undefined },
				{ token: 'done', status: 'review', cwd: undefined },
			],
		});
	});

	// レビュー M3: 知らないトークンの hook に「まだ同期していない」（503、控える）と答えるのは、起動とウィンドウの
	// 接続の直後だけ。終わったペインと、猶予を過ぎて知らないペインは 404（控えない）。
	test('tells a not-yet-synced pane from an unknown or retired one', () => {
		const fixture = createFixture();
		const possiblyUnsynced = (token: string) => Reflect.apply(Reflect.get(fixture.service, '_isHookTokenPossiblyUnsynced'), fixture.service, [token]) as boolean;
		fixture.service.registerRendererConnection('window:1', {});
		Reflect.get(fixture.service, '_terminalExitedTokens').add('exited');
		const justConnected = { unknown: possiblyUnsynced('unknown'), exited: possiblyUnsynced('exited') };
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		assert.deepStrictEqual({ justConnected, later: possiblyUnsynced('unknown') }, { justConnected: { unknown: true, exited: false }, later: false });
	});

	test('resolves eligibility and sweeps stale fallback status once for one atomic snapshot', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'stale-status' },
			{ token: 'hook-only' },
		]));
		Reflect.get(fixture.service, '_paneStatuses').set('stale-status', {
			status: 'working',
			changedAt: 0,
			backgroundCompletionFallback: true,
		});
		Reflect.get(fixture.service, '_agentHookTokens').add('stale-status').add('hook-only');
		const currentEligibleTokens = Reflect.get(fixture.service, '_currentEligibleTokens').bind(fixture.service) as (connection: object) => ReadonlySet<string>;
		const sweepStalePaneStatuses = Reflect.get(fixture.service, '_sweepStalePaneStatuses').bind(fixture.service) as (eligibleTokens: ReadonlySet<string>) => void;
		let eligibleResolutions = 0;
		let staleSweeps = 0;
		Reflect.set(fixture.service, '_currentEligibleTokens', (candidate: object) => {
			eligibleResolutions++;
			return currentEligibleTokens(candidate);
		});
		Reflect.set(fixture.service, '_sweepStalePaneStatuses', (eligibleTokens: ReadonlySet<string>) => {
			staleSweeps++;
			sweepStalePaneStatuses(eligibleTokens);
		});

		const before = Date.now();
		const snapshot = await fixture.service.listAgentStatusSnapshot(connection);
		const after = Date.now();
		assert.deepStrictEqual(snapshot.agentHookTokens, ['stale-status', 'hook-only']);
		assert.strictEqual(snapshot.paneStatuses.length, 1);
		assert.deepStrictEqual(
			{ token: snapshot.paneStatuses[0].token, status: snapshot.paneStatuses[0].status },
			{ token: 'stale-status', status: 'review' },
		);
		assert.strictEqual(snapshot.paneStatuses[0].changedAt >= before, true);
		assert.strictEqual(snapshot.paneStatuses[0].changedAt <= after, true);
		assert.strictEqual(eligibleResolutions, 1);
		assert.strictEqual(staleSweeps, 1);
	});

	test('moves a pane waiting for permission to idle when the agent stops for the user, and leaves a completed pane alone', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'denied-token' }, { token: 'review-token' }]));
		Reflect.get(fixture.service, '_paneStatuses')
			.set('denied-token', { status: 'permission', changedAt: 3 })
			.set('review-token', { status: 'review', changedAt: 4 });
		// モバイルが繋がっていない構成（デスクトップ専用の承認はペインの状態に数えない）でも動くこと
		const settle = (token: string) => (fixture.service as unknown as { _settlePaneAwaitingUser(token: string): void })._settlePaneAwaitingUser(token);
		settle('denied-token');
		settle('review-token');
		const statuses = await fixture.service.listPaneStatuses(connection);
		// 画面側が状態の消滅を完了と数えないよう、次に状態が付くまで知らせる
		const whileStopped = (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens;
		Reflect.get(fixture.service, '_paneStatuses').set('denied-token', { status: 'working', changedAt: 5 });
		const afterNextTurn = (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens;
		Reflect.get(fixture.service, '_paneStatuses').delete('denied-token');
		const afterNextTurnEnds = (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens;

		assert.deepStrictEqual({ statuses, whileStopped, afterNextTurn, afterNextTurnEnds }, {
			statuses: [{ token: 'review-token', status: 'review', changedAt: 4 }],
			whileStopped: ['denied-token'],
			afterNextTurn: undefined,
			afterNextTurnEnds: undefined,
		});
	});

	test('clears a pending permission or question when the agent CLI exits, but not on a plain turn end', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		const tokens = ['perm-exit', 'question-exit', 'perm-turn', 'working-exit'];
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, tokens.map(token => ({ token }))));
		Reflect.get(fixture.service, '_paneStatuses')
			.set('perm-exit', { status: 'permission', changedAt: 1 })
			.set('question-exit', { status: 'question', changedAt: 2 })
			.set('perm-turn', { status: 'permission', changedAt: 3 })
			.set('working-exit', { status: 'working', changedAt: 4 });
		const turnEnded = (token: string, cause: 'turn' | 'cli-exit') => (fixture.service as unknown as { _settlePaneTurnEnded(token: string, at: number, cause: 'turn' | 'cli-exit'): void })._settlePaneTurnEnded(token, 10, cause);
		turnEnded('perm-exit', 'cli-exit');
		turnEnded('question-exit', 'cli-exit');
		turnEnded('perm-turn', 'turn');
		turnEnded('working-exit', 'cli-exit');

		assert.deepStrictEqual({
			statuses: await fixture.service.listPaneStatuses(connection),
			awaitingUser: (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens,
		}, {
			statuses: [
				{ token: 'perm-turn', status: 'permission', changedAt: 3 },
				{ token: 'working-exit', status: 'review', changedAt: 10 },
			],
			awaitingUser: ['perm-exit', 'question-exit'],
		});
	});

	test('takes the Claude Code OSC 7501 state only for panes no hook reached, and then ignores late transcript turns there', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'osc-only' }, { token: 'hooked' }]));
		Reflect.get(fixture.service, '_hookReportedTokens').add('hooked');
		Reflect.get(fixture.service, '_paneStatuses').set('hooked', { status: 'working', changedAt: 1 });
		// Each step stands for a separate moment: forget the per-second budget between them (tested on its own below).
		const note = (token: string, value: unknown) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, token, value); };
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		const turnEnded = (token: string) => (fixture.service as unknown as { _settlePaneTurnEnded(token: string, at: number, cause: 'turn' | 'cli-exit'): void })._settlePaneTurnEnded(token, Date.now(), 'turn');
		const steps: { step: string; changed: boolean; status: string }[] = [];
		const record = async (step: string, changed: boolean) => { steps.push({ step, changed, status: await status('osc-only') }); };
		await record('idle at start', await note('osc-only', { state: 'idle' }));
		await record('working', await note('osc-only', { state: 'working' }));
		// The transcript tailer reads the same turn a moment later; it must not settle it again.
		turnEnded('osc-only');
		await record('late transcript turn end', false);
		await record('question', await note('osc-only', { state: 'blocked', kind: 'question' }));
		await record('permission', await note('osc-only', { state: 'blocked', kind: 'permission' }));
		await record('auth counts as waiting', await note('osc-only', { state: 'blocked', kind: 'auth' }));
		await record('done', await note('osc-only', { state: 'done' }));
		await record('done again', await note('osc-only', { state: 'done' }));
		await record('unknown state', await note('osc-only', { state: 'bogus' }));
		await record('clear', await note('osc-only', { state: 'clear' }));
		const hookedChanged = await note('hooked', { state: 'done' });
		assert.deepStrictEqual({
			steps,
			hooked: { changed: hookedChanged, status: await status('hooked') },
			stillReadingOsc: Reflect.get(fixture.service, '_programStatusTokens').has('osc-only'),
			// not counted as a pane that ever sent a hook
			countedAsHookPane: (await fixture.service.listAgentStatusSnapshot(connection)).agentHookTokens.includes('osc-only'),
		}, {
			steps: [
				{ step: 'idle at start', changed: false, status: 'idle' },
				{ step: 'working', changed: true, status: 'working' },
				{ step: 'late transcript turn end', changed: false, status: 'working' },
				{ step: 'question', changed: true, status: 'question' },
				{ step: 'permission', changed: true, status: 'permission' },
				{ step: 'auth counts as waiting', changed: false, status: 'permission' },
				{ step: 'done', changed: true, status: 'review' },
				{ step: 'done again', changed: false, status: 'review' },
				{ step: 'unknown state', changed: false, status: 'review' },
				{ step: 'clear', changed: true, status: 'idle' },
			],
			hooked: { changed: false, status: 'working' },
			stillReadingOsc: false,
			countedAsHookPane: false,
		});
	});

	test('refuses OSC 7501 states that change faster than a few times a second, but still takes a clear', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'flood' }]));
		const states = ['working', 'done', 'working', 'done', 'working', 'clear'];
		const results: boolean[] = [];
		for (const state of states) {
			results.push(await fixture.service.notePaneProgramStatus(connection, 'flood', { state }));
		}
		assert.deepStrictEqual({ results, statuses: await fixture.service.listPaneStatuses(connection) }, {
			results: [true, true, true, true, false, true],
			statuses: [],
		});
	});

	test('a hook reaching a pane takes it back from the OSC 7501 state', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'late-hook' }]));
		const before = await fixture.service.notePaneProgramStatus(connection, 'late-hook', { state: 'working' });
		// What the hook ingress does once a verified hook arrives for the pane.
		Reflect.get(fixture.service, '_hookReportedTokens').add('late-hook');
		Reflect.get(fixture.service, '_programStatusTokens').delete('late-hook');
		const after = await fixture.service.notePaneProgramStatus(connection, 'late-hook', { state: 'done' });
		const statuses = (await fixture.service.listPaneStatuses(connection)).map(entry => ({ token: entry.token, status: entry.status }));
		assert.deepStrictEqual({ before, after, statuses }, { before: true, after: false, statuses: [{ token: 'late-hook', status: 'working' }] });
	});

	test('uses the Codex OSC 7501 state only as a helper: working and waiting where no transcript reports turns, and only the waiting where one does', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'osc-only' }, { token: 'transcript' }, { token: 'hooked' }]));
		Reflect.get(fixture.service, '_hookReportedTokens').add('hooked');
		Reflect.get(fixture.service, '_paneStatuses').set('hooked', { status: 'working', changedAt: 1 });
		const note = (token: string, state: string) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, token, { state, app: 'codex' }); };
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		const service = fixture.service as unknown as { _settlePaneTurnEnded(token: string, at: number, cause: 'turn' | 'cli-exit'): void };
		const steps: Record<string, string[]> = { 'osc-only': [], transcript: [] };
		const record = async (token: 'osc-only' | 'transcript', step: string, changed: boolean) => { steps[token].push(`${step}: ${changed ? 'changed' : 'kept'} ${await status(token)}`); };
		// What Codex 0.163.0 wrote in a PTY (2026-10-16): a working blip on start, a turn, a turn with an approval, then /exit.
		for (const token of ['osc-only', 'transcript'] as const) {
			await record(token, 'start blip', await note(token, 'working'));
			await record(token, 'start blip ends', await note(token, 'idle'));
			if (token === 'transcript') {
				// The rollout reports the turn (what onParadisAgentTurnStarted does)
				Reflect.get(fixture.service, '_agentHookTokens').add(token);
				Reflect.get(fixture.service, '_paneStatuses').set(token, { status: 'working', changedAt: Date.now() });
			}
			await record(token, 'turn', await note(token, 'working'));
			await record(token, 'approval', await note(token, 'blocked'));
			await record(token, 'approved', await note(token, 'working'));
			await record(token, 'turn ends', await note(token, 'idle'));
			if (token === 'transcript') {
				service._settlePaneTurnEnded(token, Date.now(), 'turn');
				await record(token, 'rollout turn end', false);
			}
			await record(token, 'denied approval', (await note(token, 'blocked')) && (await note(token, 'idle')));
			await record(token, 'exit', await note(token, 'clear'));
		}
		assert.deepStrictEqual({
			steps,
			hooked: { changed: await note('hooked', 'blocked'), status: await status('hooked') },
			// Codex states never become the source the transcript defers to
			readingOsc: ['osc-only', 'transcript'].filter(token => Reflect.get(fixture.service, '_programStatusTokens').has(token)),
		}, {
			steps: {
				'osc-only': [
					'start blip: changed working',
					'start blip ends: changed idle',
					'turn: changed working',
					'approval: changed permission',
					'approved: changed working',
					'turn ends: changed idle',
					'denied approval: changed idle',
					'exit: kept idle',
				],
				transcript: [
					'start blip: changed working',
					'start blip ends: changed idle',
					'turn: kept working',
					'approval: changed permission',
					'approved: changed working',
					'turn ends: kept working',
					'rollout turn end: kept review',
					'denied approval: changed idle',
					'exit: kept idle',
				],
			},
			hooked: { changed: false, status: 'working' },
			readingOsc: [],
		});
	});

	test('uses the OpenCode OSC 7501 state only where the Para Code plugin reports nothing, and the plugin takes over once it does', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'osc-only' }, { token: 'plugin' }]));
		const note = (token: string, state: string, kind?: string) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, token, { state, app: 'opencode', ...(kind !== undefined ? { kind } : {}) }); };
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		const steps: string[] = [];
		const record = async (step: string, changed: boolean) => { steps.push(`${step}: ${changed ? 'changed' : 'kept'} ${await status('osc-only')}`); };
		// What OpenCode 2.5.1 wrote (2026-12-14): idle on start, a turn, a turn with a permission, Esc, then exit
		await record('start', await note('osc-only', 'idle'));
		await record('turn', await note('osc-only', 'working'));
		await record('turn ends', await note('osc-only', 'idle'));
		await record('permission', (await note('osc-only', 'working')) && (await note('osc-only', 'blocked', 'permission')));
		await record('allowed', await note('osc-only', 'working'));
		await record('esc', await note('osc-only', 'idle'));
		await record('exit', await note('osc-only', 'clear'));
		// The plugin's pane: the OSC working is dropped by the plugin's first hook, and later OSC states change nothing
		const before = await note('plugin', 'working');
		await sendHook(fixture.service, 'plugin', 'SessionStart');
		const afterHook = await status('plugin');
		const later = await note('plugin', 'blocked', 'permission');
		const laterIdle = await note('plugin', 'idle');
		// The plugin reports a failed run as StopFailure: the review looks the same as a finished one, and OpenCode's OSC writes idle for
		// both, so close-when-done asks for the background work and is told not to close. The next turn clears it
		await sendHook(fixture.service, 'plugin', 'StopFailure');
		const failed = await fixture.service.paneBackgroundWork(connection, 'plugin');
		await sendHook(fixture.service, 'plugin', 'UserPromptSubmit');
		const nextTurn = await fixture.service.paneBackgroundWork(connection, 'plugin');
		assert.deepStrictEqual({
			steps,
			plugin: { before, afterHook, later, laterIdle, status: await status('plugin') },
			awaitingUser: Reflect.get(fixture.service, '_awaitingUserTokens').has('osc-only'),
			pluginAwaitingUser: Reflect.get(fixture.service, '_awaitingUserTokens').has('plugin'),
			failed,
			nextTurnFailed: nextTurn.reason === 'turn-failed',
		}, {
			steps: [
				'start: kept idle',
				'turn: changed working',
				'turn ends: changed idle',
				'permission: changed permission',
				'allowed: changed working',
				'esc: changed idle',
				'exit: kept idle',
			],
			// The plugin's own hooks set the status (the last one is the UserPromptSubmit of the next turn)
			plugin: { before: true, afterHook: 'idle', later: false, laterIdle: false, status: 'working' },
			awaitingUser: true,
			pluginAwaitingUser: false,
			failed: { work: 'unknown', reason: 'turn-failed' },
			nextTurnFailed: false,
		});
	});

	test('the first hook of a Codex pane drops the working its OSC 7501 wrote, so the idle it then ignores does not leave the pane working', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'codex' }, { token: 'turn' }]));
		const note = (token: string, state: string) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, token, { state, app: 'codex' }); };
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		// Codex starts: OSC working, then its SessionStart hook arrives before the OSC idle
		await note('codex', 'working');
		const hookBody = await sendHook(fixture.service, 'codex', 'SessionStart');
		const idleTaken = await note('codex', 'idle');
		// A status the hook itself wrote afterwards is not touched by a later hook
		await note('turn', 'working');
		await sendHook(fixture.service, 'turn', 'UserPromptSubmit');
		await sendHook(fixture.service, 'turn', 'PostToolUse');
		assert.deepStrictEqual({
			hook: JSON.parse(hookBody),
			idleTaken,
			codex: await status('codex'),
			turn: await status('turn'),
			// what the renderer's status producer (and through it the phone) polls
			snapshot: (await fixture.service.listAgentStatusSnapshot(connection)).paneStatuses.map(entry => `${entry.token}:${entry.status}`),
		}, {
			hook: { ok: false, reason: 'ignored event' },
			idleTaken: false,
			codex: 'idle',
			turn: 'working',
			snapshot: ['turn:working'],
		});
	});

	// 2.1.337 は、バックグラウンドのエージェントの知らせ（agent_needs_input「… needs your input: choose: make auto mode the
	// default permission mode」）などを Notification hook へ送りうる。本文の「permission」で許可待ちにすると、そのペインは
	// 答えを待っていないのに赤い印が付き、解く hook も来ないので残り続ける。
	test('a Claude Code Notification makes the pane wait for a permission only by its kind, and by its text only when it has no kind', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'idle' }, { token: 'asks' }, { token: 'old' }]));
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		const notify = (token: string, fields: Record<string, unknown>) => sendHook(fixture.service, token, 'Notification', JSON.stringify({ hook_event_name: 'Notification', session_id: 's1', ...fields }));
		const steps: string[] = [];
		const step = async (label: string, token: string, run: () => Promise<unknown>) => {
			await run();
			steps.push(`${label}: ${await status(token)}`);
		};
		await step('turn ends', 'idle', () => sendHook(fixture.service, 'idle', 'Stop'));
		await step('a background agent needs input', 'idle', () => notify('idle', { notification_type: 'agent_needs_input', message: 'worker needs your input: choose: make auto mode the default permission mode' }));
		await step('a push notification', 'idle', () => notify('idle', { notification_type: 'push_notification', message: 'I need your permission to push' }));
		await step('a mod notification', 'idle', () => notify('idle', { notification_type: 'plugin_notification', message: 'permission granted' }));
		await step('the idle prompt', 'idle', () => notify('idle', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }));
		await step('turn runs', 'asks', () => sendHook(fixture.service, 'asks', 'UserPromptSubmit'));
		await step('permission prompt', 'asks', () => notify('asks', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }));
		// 種類の無い確認画面も permission_prompt で届く。本文に permission が無いものは、これまでどおり許可待ちにしない
		await step('a dialog without its own kind', 'old', () => notify('old', { notification_type: 'permission_prompt', message: 'Managed settings need your review before they apply' }));
		await step('old CLI without a kind', 'old', () => notify('old', { message: 'Claude needs your permission to use Bash' }));
		assert.deepStrictEqual(steps, [
			'turn ends: review',
			'a background agent needs input: review',
			'a push notification: review',
			'a mod notification: review',
			'the idle prompt: review',
			'turn runs: working',
			'permission prompt: permission',
			'a dialog without its own kind: idle',
			'old CLI without a kind: permission',
		]);
	});

	// 利用者がタブ・スペースの一覧の右クリックで「要対応を消す」を選んだ。許可待ち・質問中の印だけを消し、作業中・完了は
	// 触らない。会話の記録に残った同じ待ちでは付け直さず、新しい許可要求・質問ではまた付ける。
	test('clearing a pane\'s wait removes only a permission or question mark, keeps it off for the same recorded wait, and shows a new request again', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'perm' }, { token: 'busy' }, { token: 'ask' }]));
		const status = async (token: string) => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === token)?.status ?? 'idle';
		const steps: string[] = [];
		const step = async (label: string, token: string, run: () => Promise<unknown>) => {
			const result = await run();
			steps.push(`${label}: ${typeof result === 'boolean' ? `${result} ` : ''}${await status(token)}`);
		};
		// 会話の記録の待ちを、本物と同じ受け口（コンストラクタが購読する _applyPaneActivity）へ流す
		const guard = registerParadisAgentPaneActivityGuard(() => true);
		const activityListener = onParadisAgentPaneActivity(({ token, activity }) => Reflect.get(fixture.service, '_applyPaneActivity').call(fixture.service, token, activity));
		try {
			await step('permission request', 'perm', () => sendHook(fixture.service, 'perm', 'PermissionRequest', JSON.stringify({ tool_name: 'Bash' })));
			// 会話の記録も許可待ちのまま（取り残された承認）
			await step('the record still waits', 'perm', async () => setParadisAgentPaneActivity('perm', { backgroundTasks: new Map(), pendingQuestion: false, pendingApproval: true }));
			await step('clear', 'perm', () => fixture.service.clearPaneWait(connection, 'perm'));
			await step('a background task starts while the same wait is recorded', 'perm', async () => setParadisAgentPaneActivity('perm', { backgroundTasks: new Map([['task', Date.now()]]), pendingQuestion: false, pendingApproval: true }));
			await step('a tool hook while the old wait is recorded', 'perm', () => sendHook(fixture.service, 'perm', 'PostToolUse', JSON.stringify({ tool_name: 'Read' })));
			await step('a new permission request', 'perm', () => sendHook(fixture.service, 'perm', 'PermissionRequest', JSON.stringify({ tool_name: 'Bash' })));
			await step('clear again', 'perm', () => fixture.service.clearPaneWait(connection, 'perm'));
			await step('the record shows a new question', 'perm', async () => setParadisAgentPaneActivity('perm', { backgroundTasks: new Map(), pendingQuestion: true, pendingApproval: true }));
			await step('working is left alone', 'busy', async () => { await sendHook(fixture.service, 'busy', 'UserPromptSubmit'); return fixture.service.clearPaneWait(connection, 'busy'); });
			await step('question', 'ask', () => sendHook(fixture.service, 'ask', 'PreToolUse', JSON.stringify({ tool_name: 'AskUserQuestion' })));
			await step('clear the question', 'ask', () => fixture.service.clearPaneWait(connection, 'ask'));
			await step('another window cannot clear', 'perm', () => fixture.service.clearPaneWait({}, 'perm'));
			// Codex の裏の会話の承認待ち（一覧では表の状態に重ねて許可待ちに見える）も消す
			const sessions = Reflect.get(fixture.service, '_codexFrontSessions') as { classify(token: string, event: string, sessionId: string, source: undefined, at: number): string; noteUserReviewer(token: string, sessionId: string): void };
			sessions.classify('busy', 'UserPromptSubmit', 'front', undefined, 1);
			await step('a background conversation asks', 'busy', async () => { sessions.classify('busy', 'PermissionRequest', 'behind', undefined, 2); sessions.noteUserReviewer('busy', 'behind'); });
			await step('clear the background wait', 'busy', () => fixture.service.clearPaneWait(connection, 'busy'));
			const snapshot = await fixture.service.listAgentStatusSnapshot(connection);
			assert.deepStrictEqual({
				// 会話の記録の待ちは本当に残っている（記録があるのに印を付け直さなかった）
				recordedWait: getParadisAgentPaneActivity('perm').pendingApproval,
				steps,
				// 消したペインは、消えたことを完了と数えない（タブの緑の点を付けない）
				awaitingUser: [...snapshot.awaitingUserTokens ?? []].sort(),
				// 画面に許可の確認が残っているかもしれないので、確かめた hook が来るまで IDE 操作の Enter を断る
				unconfirmed: Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('ask'),
			}, {
				recordedWait: true,
				steps: [
					'permission request: permission',
					'the record still waits: permission',
					'clear: true idle',
					'a background task starts while the same wait is recorded: working',
					'a tool hook while the old wait is recorded: working',
					'a new permission request: permission',
					'clear again: true idle',
					'the record shows a new question: question',
					'working is left alone: false working',
					'question: question',
					'clear the question: true idle',
					'another window cannot clear: false question',
					'a background conversation asks: permission',
					'clear the background wait: true working',
				],
				awaitingUser: ['ask'],
				unconfirmed: true,
			});
		} finally {
			clearParadisAgentPaneActivity('perm');
			activityListener.dispose();
			guard.dispose();
		}
	});

	// Claude Code は許可に答えた後、許可したツールが終わるまで hook を出さない。OSC 7501 が許可の確認（blocked）から working・
	// idle へ移った変わり目で許可待ちを解く（2.1.346 で実測した並び: working → blocked → PermissionRequest → 答える → working）。
	// 会話の記録の承認は PostToolUse まで残るので、作業中の hook と活動の更新で許可待ちへ書き戻さない。
	test('a Claude Code pane with hooks leaves the permission wait when OSC 7501 leaves the prompt, and is not put back by the still-recorded approval', async () => {
		const { fixture, connection, send, status } = await codexPaneFixture();
		const claude = (event: string, extra: Readonly<Record<string, unknown>> = {}) =>
			send('claude-switch', 201, event, { session_id: 'claude-osc', transcript_path: '/Users/example/.claude/projects/work/claude-osc.jsonl', cwd: '/Users/example/work', ...extra });
		const osc = (state: string, kind?: string) => {
			Reflect.get(fixture.service, '_programStatusTimes').clear();
			return fixture.service.notePaneProgramStatus(connection, 'claude-switch', { state, ...(kind !== undefined ? { kind } : {}) });
		};
		const record = (keys: string[], question = false) => setParadisAgentPaneActivity('claude-switch', { backgroundTasks: new Map(), pendingQuestion: question, pendingApproval: keys.length > 0, pendingApprovalKeys: new Set(keys) });
		const observed: string[] = [];
		const observe = async (label: string) => {
			const snapshot = await fixture.service.listAgentStatusSnapshot(connection);
			const marks = [
				...(snapshot.awaitingUserTokens?.includes('claude-switch') ? ['stopped for the user'] : []),
				...(Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('claude-switch') ? ['Enter refused'] : []),
			];
			observed.push(`${label}: ${await status('claude-switch')}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`);
		};
		const guard = registerParadisAgentPaneActivityGuard(() => true);
		const activityListener = onParadisAgentPaneActivity(({ token, activity }) => Reflect.get(fixture.service, '_applyPaneActivity').call(fixture.service, token, activity));
		try {
			await claude('UserPromptSubmit', { prompt: 'run it' });
			await osc('working');
			await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
			// working はまだ確認の前（blocked を見ていない）
			await claude('PermissionRequest', { tool_name: 'Bash' });
			record(['toolu_1']);
			await osc('working');
			await observe('working before the prompt is drawn');
			await osc('blocked', 'permission');
			await observe('prompt shown');
			await osc('working');
			await observe('allowed in the terminal');
			// 許可したツールが動いている間、会話の記録の承認は残っている
			record(['toolu_1']);
			await claude('PreToolUse', { tool_name: 'Read', tool_use_id: 'toolu_side' });
			await observe('activity and hooks while the allowed tool runs');
			await claude('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
			record([]);
			await observe('the tool ends');
			// 新しい許可要求はまた許可待ち。断ると待機（止まって待つ）
			await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_2' });
			await osc('blocked', 'permission');
			await claude('PermissionRequest', { tool_name: 'Bash' });
			record(['toolu_2']);
			await observe('a new permission request');
			await osc('idle');
			await observe('refused in the terminal');
			await claude('Interrupt', { source: 'user', reason: 'permission_denied', via: 'terminal' });
			await observe('Interrupt after it');
			record([]);
			// 質問は OSC で解かない（答えると PostToolUse がすぐ来る）
			await claude('UserPromptSubmit', { prompt: 'ask' });
			await claude('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_3' });
			await osc('blocked', 'question');
			await osc('working');
			await observe('question answered (left to the hooks)');
			await claude('PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_3' });
			// 回答待ちの承認が 2 件（サブエージェントの許可と重なった）なら、どれが閉じたか分からないので解かない
			await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_5' });
			await osc('blocked', 'permission');
			await claude('PermissionRequest', { tool_name: 'Bash', tool_use_id: 'toolu_5' });
			record(['toolu_5', 'toolu_sub']);
			await osc('working');
			await observe('allowed while a sub-agent permission also waits');
			record([]);
			await claude('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_5' });
			// 認証の確認（kind=auth）から抜けても許可待ちは解かない
			await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_6' });
			await claude('PermissionRequest', { tool_name: 'Bash', tool_use_id: 'toolu_6' });
			await osc('blocked', 'auth');
			await osc('working');
			await observe('an auth prompt closed');
			await claude('PostToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_6' });
			// 「要対応を消す」の後の OSC は何もしない
			await claude('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_4' });
			await osc('blocked', 'permission');
			await claude('PermissionRequest', { tool_name: 'Bash' });
			await fixture.service.clearPaneWait(connection, 'claude-switch');
			await osc('working');
			await observe('allowed after the user cleared the mark');
			assert.deepStrictEqual(observed, [
				'working before the prompt is drawn: permission',
				'prompt shown: permission',
				'allowed in the terminal: working (Enter refused)',
				// 確かめた hook が来たので Enter を断る印は外れる。許可待ちへは戻らない
				'activity and hooks while the allowed tool runs: working',
				'the tool ends: working',
				'a new permission request: permission',
				'refused in the terminal: idle (stopped for the user, Enter refused)',
				'Interrupt after it: idle (stopped for the user)',
				'question answered (left to the hooks): question',
				'allowed while a sub-agent permission also waits: permission',
				'an auth prompt closed: permission',
				'allowed after the user cleared the mark: idle (stopped for the user, Enter refused)',
			]);
		} finally {
			clearParadisAgentPaneActivity('claude-switch');
			activityListener.dispose();
			guard.dispose();
		}
	});

	// 承認が並んでいると、1 件に答えても「承認がある」は下がらない。消した後に並びへ来た新しい承認は、印で見分けて付け直す。
	test('after clearing a wait, a new approval queued behind the old ones marks the pane again', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'queue' }]));
		const status = async () => (await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === 'queue')?.status ?? 'idle';
		const record = (keys: string[]) => setParadisAgentPaneActivity('queue', { backgroundTasks: new Map(), pendingQuestion: false, pendingApproval: keys.length > 0, pendingApprovalKeys: new Set(keys) });
		const steps: string[] = [];
		const step = async (label: string, run: () => Promise<unknown> | unknown) => {
			await run();
			steps.push(`${label}: ${await status()}`);
		};
		const guard = registerParadisAgentPaneActivityGuard(() => true);
		const activityListener = onParadisAgentPaneActivity(({ token, activity }) => Reflect.get(fixture.service, '_applyPaneActivity').call(fixture.service, token, activity));
		try {
			await step('two approvals are queued', () => record(['a', 'b']));
			await step('clear', () => fixture.service.clearPaneWait(connection, 'queue'));
			await step('one is answered, the other stays', () => record(['a']));
			await step('a tool hook while the old one is recorded', () => sendHook(fixture.service, 'queue', 'PostToolUse', JSON.stringify({ tool_name: 'Read' })));
			await step('a new approval joins the queue', () => record(['a', 'c']));
			assert.deepStrictEqual(steps, [
				'two approvals are queued: permission',
				'clear: idle',
				'one is answered, the other stays: idle',
				'a tool hook while the old one is recorded: working',
				'a new approval joins the queue: permission',
			]);
		} finally {
			clearParadisAgentPaneActivity('queue');
			activityListener.dispose();
			guard.dispose();
		}
	});

	test('Antigravity CLI: the camelCase hooks and the OSC 7501 state together show working, waiting, done and the ends that send no Stop hook', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'agy' }]));
		const transcriptPath = '/Users/example/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl';
		const hook = (event: string, extra: Record<string, unknown> = {}) => sendHook(fixture.service, 'agy', event, JSON.stringify({ conversationId: 'c1', cwd: '/repo', hookEventName: event, transcriptPath, ...extra }));
		const osc = (state: string, kind?: string) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, 'agy', { state, app: 'antigravity', ...(kind !== undefined ? { kind } : {}) }); };
		const steps: string[] = [];
		const step = async (label: string, run: () => Promise<unknown>) => {
			await run();
			// 止まって次の指示を待つ印（タブに完了の緑を付けない）
			const stopped = (await fixture.service.listAgentStatusSnapshot(connection)).awaitingUserTokens?.includes('agy') === true;
			steps.push(`${label}: ${(await fixture.service.listPaneStatuses(connection)).find(entry => entry.token === 'agy')?.status ?? 'idle'}${stopped ? ' (stopped for the user)' : ''}`);
		};
		await step('osc idle at start', () => osc('idle'));
		await step('SessionStart', () => hook('SessionStart'));
		await step('turn starts', () => hook('PreInvocation', { invocationNum: 0 }));
		await step('PreToolUse run_command', () => hook('PreToolUse', { stepIdx: 2, toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'ls -a' } } }));
		await step('osc blocked permission', () => osc('blocked', 'permission'));
		await step('osc working (approved)', () => osc('working'));
		await step('PostToolUse', () => hook('PostToolUse', { error: '', toolCall: { id: 'call_1', name: 'run_command', args: {} } }));
		await step('Stop', () => hook('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true }));
		await step('osc done', () => osc('done'));
		await step('osc idle on the next key', () => osc('idle'));
		await step('next turn', () => hook('PreInvocation', { invocationNum: 0 }));
		await step('PreToolUse ask_question', () => hook('PreToolUse', { toolCall: { id: 'call_2', name: 'ask_question', args: { questions: [] } } }));
		await step('osc blocked question', () => osc('blocked', 'question'));
		await step('osc working (answered)', () => osc('working'));
		await step('osc idle (Esc, no Stop hook)', () => osc('idle'));
		await step('PreToolUse again', () => hook('PreToolUse', { toolCall: { id: 'call_3', name: 'run_command', args: {} } }));
		await step('osc blocked permission again', () => osc('blocked', 'permission'));
		await step('osc idle (denied, no Stop hook)', () => osc('idle'));
		await step('Stop with USER_CANCELED', async () => { await hook('PreInvocation', { invocationNum: 0 }); await hook('Stop', { terminationReason: 'USER_CANCELED' }); });
		assert.deepStrictEqual({
			steps,
			// 再開の定義がまだ無いので、ペインの会話としては控えない
			paneSessions: Reflect.get(fixture.service, '_paneSessions').has('agy'),
		}, {
			steps: [
				'osc idle at start: idle',
				'SessionStart: idle',
				'turn starts: working',
				'PreToolUse run_command: working',
				'osc blocked permission: permission',
				'osc working (approved): working',
				'PostToolUse: working',
				'Stop: review',
				'osc done: review',
				'osc idle on the next key: review',
				'next turn: working',
				'PreToolUse ask_question: question',
				'osc blocked question: question',
				'osc working (answered): working',
				'osc idle (Esc, no Stop hook): idle (stopped for the user)',
				'PreToolUse again: working',
				'osc blocked permission again: permission',
				'osc idle (denied, no Stop hook): idle (stopped for the user)',
				'Stop with USER_CANCELED: idle (stopped for the user)',
			],
			paneSessions: false,
		});
	});

	test('Antigravity CLI: the PreToolUse of ask_permission shows the permission wait without OSC 7501, once with it, and not for an agy that skips permissions', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'agy' }]));
		const transcriptPath = '/Users/example/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl';
		const hook = (event: string, extra: Record<string, unknown> = {}) => sendHook(fixture.service, 'agy', event, JSON.stringify({ conversationId: 'c1', cwd: '/repo', hookEventName: event, transcriptPath, ...extra }));
		const osc = (state: string, kind?: string) => { Reflect.get(fixture.service, '_programStatusTimes').clear(); return fixture.service.notePaneProgramStatus(connection, 'agy', { state, app: 'antigravity', ...(kind !== undefined ? { kind } : {}) }); };
		const askPermission = (id: string) => ({ toolCall: { id, name: 'ask_permission', args: { Action: 'read', Target: '/etc/hosts', Reason: 'r' } } });
		const ownership = Reflect.get(fixture.service, '_hookOwnership');
		let launch: string | undefined;
		ownership.ownerCommandLine = async () => launch;
		const steps: string[] = [];
		const step = async (label: string, run: () => Promise<unknown>) => {
			await run();
			const entry = (await fixture.service.listPaneStatuses(connection)).find(candidate => candidate.token === 'agy');
			steps.push(`${label}: ${entry?.status ?? 'idle'}`);
			return entry;
		};
		await step('SessionStart', () => hook('SessionStart'));
		await step('turn starts', () => hook('PreInvocation', { invocationNum: 0 }));
		await step('PreToolUse ask_permission (no OSC)', () => hook('PreToolUse', askPermission('call_1')));
		await step('PostToolUse ask_permission', () => hook('PostToolUse', askPermission('call_1')));
		const first = await step('PreToolUse ask_permission again', () => hook('PreToolUse', askPermission('call_2')));
		const second = await step('osc blocked permission for the same prompt', () => osc('blocked', 'permission'));
		await step('osc working (answered)', () => osc('working'));
		launch = 'agy --dangerously-skip-permissions';
		await step('PreToolUse ask_permission on an agy that skips permissions', () => hook('PreToolUse', askPermission('call_3')));
		launch = 'agy --mode accept-edits';
		await step('PreToolUse ask_permission on accept-edits', () => hook('PreToolUse', askPermission('call_4')));
		await step('PostToolUse ask_permission (accept-edits)', () => hook('PostToolUse', askPermission('call_4')));
		await step('PostToolUse ask_permission before its PreToolUse', () => hook('PostToolUse', askPermission('call_5')));
		await step('the late PreToolUse of the finished call', () => hook('PreToolUse', askPermission('call_5')));
		assert.deepStrictEqual({ steps, sameWait: first?.changedAt === second?.changedAt }, {
			steps: [
				'SessionStart: idle',
				'turn starts: working',
				'PreToolUse ask_permission (no OSC): permission',
				'PostToolUse ask_permission: working',
				'PreToolUse ask_permission again: permission',
				'osc blocked permission for the same prompt: permission',
				'osc working (answered): working',
				'PreToolUse ask_permission on an agy that skips permissions: working',
				'PreToolUse ask_permission on accept-edits: permission',
				'PostToolUse ask_permission (accept-edits): working',
				'PostToolUse ask_permission before its PreToolUse: working',
				'the late PreToolUse of the finished call: working',
			],
			sameWait: true,
		});
	});

	test('keeps legacy status and hook-token list commands independently available', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'status-token' },
			{ token: 'hook-only-token' },
		]));
		Reflect.get(fixture.service, '_paneStatuses').set('status-token', { status: 'working', changedAt: 17 });
		Reflect.get(fixture.service, '_agentHookTokens').add('status-token').add('hook-only-token');

		assert.deepStrictEqual(await fixture.service.listPaneStatuses(connection), [
			{ token: 'status-token', status: 'working', changedAt: 17 },
		]);
		assert.deepStrictEqual(await fixture.service.listAgentHookTokens(connection), ['status-token', 'hook-only-token']);
	});

	test('updates PID complements only from accepted owned manifests and preserves recovery omissions', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		const source = authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]);
		await fixture.service.syncBindingAuthority(connection, source);
		(source.panes[0] as { shellPid?: number }).shellPid = 999;
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, false, []));
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);
		assert.deepStrictEqual(await fixture.service.listSeenTokens(connection), []);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(3, false, [{ token: 'token' }]));
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(4, false, [{ token: 'token', shellPid: 202 }]));
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 202);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(5, true, []));
		assert.strictEqual(fixture.paneShells.has('token'), false);
	});

	test('terminal exit is scoped, idempotent, suppresses the owner lifecycle, and restores exact throttling once', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		const binding = fixture.seedBinding('token');

		assert.strictEqual(await fixture.service.notifyTerminalExit(connection, 'token'), true);
		const firstExitGeneration = Reflect.get(fixture.service, '_nextBindingGeneration');
		const firstExitBindingState = Reflect.get(fixture.authority, 'bindingStates').get('token');
		const firstExitEffects = [...fixture.effects];
		assert.strictEqual(await fixture.service.notifyTerminalExit(connection, 'token'), true);
		assert.strictEqual(Reflect.get(fixture.service, '_nextBindingGeneration'), firstExitGeneration);
		assert.strictEqual(Reflect.get(fixture.authority, 'bindingStates').get('token'), firstExitBindingState);
		assert.deepStrictEqual(fixture.effects, firstExitEffects);
		assert.strictEqual(fixture.authority.isOwnedToken('token'), true);
		assert.strictEqual(fixture.bindings.has('token'), false);
		assert.strictEqual(fixture.paneShells.has('token'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_terminalExitedTokens').has('token'), true);
		assert.deepStrictEqual(fixture.mainCalls, [{
			command: 'setExactViewBackgroundThrottling',
			args: [binding.exactView, true],
		}]);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, false, [{ token: 'token', shellPid: 303 }]));
		assert.strictEqual(Reflect.get(fixture.service, '_terminalExitedTokens').has('token'), true);
		assert.strictEqual(fixture.paneShells.has('token'), false);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(3, true, []));
		assert.strictEqual(Reflect.get(fixture.service, '_terminalExitedTokens').has('token'), false);
	});

	test('ingress leases are bounded, terminal-aware, fault-aware, and reject owner lifecycle ABA', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, false, [{ token: 'token' }]));
		const first = fixture.service.captureIngressLease('token');
		assert.ok(first);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(first), true);
		assert.strictEqual(fixture.service.captureIngressLease('x'.repeat(201)), undefined);

		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(2, false, []));
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(first), true);
		Reflect.get(fixture.service, '_terminalExitedTokens').add('token');
		assert.strictEqual(fixture.service.captureIngressLease('token'), undefined);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(first), false);
		Reflect.get(fixture.service, '_terminalExitedTokens').delete('token');

		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(3, true, []));
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(first), false);
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token' }]));
		const second = fixture.service.captureIngressLease('token');
		assert.ok(second);
		assert.notStrictEqual(second, first);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(first), false);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(second), true);

		Reflect.set(fixture.service, '_authorityFaulted', true);
		assert.strictEqual(fixture.service.captureIngressLease('token'), undefined);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(second), false);
	});

	test('rejects missing foreign exited faulted and oversized MCP ingress before reading a body', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'owned' }]));
		// 窓がつながった直後は、知らないトークンを「同期前かも」として待たせる。ここではその猶予を過ぎた後を見る
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const cases: readonly [TestRequest, () => void][] = [
			[new TestRequest('POST', '/'), () => undefined],
			// A live pane's token in the URL query is not read by the MCP ingress (Q620)
			[new TestRequest('POST', '/?pane=owned'), () => undefined],
			[mcpRequest('foreign'), () => undefined],
			[mcpRequest('x'.repeat(201)), () => undefined],
			[mcpRequest('owned'), () => Reflect.get(fixture.service, '_terminalExitedTokens').add('owned')],
			[mcpRequest('owned'), () => { Reflect.get(fixture.service, '_terminalExitedTokens').delete('owned'); Reflect.set(fixture.service, '_authorityFaulted', true); }],
		];
		let expectedBody: string | undefined;
		for (const [request, prepare] of cases) {
			prepare();
			const response = new TestResponse();
			await handleRequest(request, response);
			assert.strictEqual(request.listenerCount('data'), 0);
			assert.strictEqual(response.statusCode, 404);
			expectedBody ??= response.body;
			assert.strictEqual(response.body, expectedBody);
		}
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').size, 0);
	});

	test('a structured agent (no pane) is accepted at the MCP ingress only while its child lives, and its PID is the root of the caller checks', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'owned', shellPid: 300 }]));
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		// 受け付けた直後（ingress の枠）で止める: 429 は入口を通った、404 は知らないトークンとして断った
		Reflect.set(fixture.service, '_reserveIngressRequest', () => undefined);
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const status = async (token: string) => {
			const response = new TestResponse();
			await handleRequest(mcpRequest(token), response);
			return response.statusCode;
		};
		const localPaneShell = async (token: string) => await (Reflect.get(fixture.service, '_verifiedLocalPaneShell').call(fixture.service, token) as Promise<{ readonly token: string; readonly shellPid: number } | undefined>);
		const localPaneShells = async () => (Reflect.get(fixture.service, '_localPaneShellsForRefusal').call(fixture.service) as { readonly token: string; readonly shellPid: number }[]).map(shell => [shell.token === 'owned' ? 'owned' : 'child', shell.shellPid === childPid ? 'child-pid' : shell.shellPid]);
		// 偽の子プロセス（起動時刻を照合で読むので、実在するプロセスにする）
		const sleeper = spawn('sleep', ['30']);
		const childPid = sleeper.pid!;
		const child = paradisStructuredAgentPanes.register();
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		try {
			const beforeAttach = { status: await status(token), shell: await localPaneShell(token), shells: await localPaneShells() };
			assert.ok(child.attach(childPid));
			const lease = fixture.service.captureIngressLease(token)!;
			const attached = { status: await status(token), current: fixture.service.isIngressLeaseCurrent(lease), shell: (await localPaneShell(token))?.shellPid === childPid, shells: await localPaneShells(), paneShells: fixture.paneShells.has(token) };
			child.dispose();
			const exited = { status: await status(token), current: fixture.service.isIngressLeaseCurrent(lease), lease: fixture.service.captureIngressLease(token), shell: await localPaneShell(token), shells: await localPaneShells() };
			assert.deepStrictEqual({ beforeAttach, attached, exited, owned: await status('owned') }, {
				// PID を載せる前は入口を通るが、接続元を確かめる根が無い（制限のある道具は unverified で断られる）
				beforeAttach: { status: 429, shell: undefined, shells: [['owned', 300]] },
				attached: { status: 429, current: true, shell: true, shells: [['owned', 300], ['child', 'child-pid']], paneShells: false },
				exited: { status: 404, current: false, lease: undefined, shell: undefined, shells: [['owned', 300]] },
				owned: 429,
			});
		} finally {
			child.dispose();
			sleeper.kill();
		}
	});

	test('holds an MCP request for a pane that may not be synced yet instead of rejecting it, and leaves the waiting to the gateway when it came through one', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;

		const viaGateway = mcpRequest('late');
		viaGateway.headers[PARADIS_AGENT_GATEWAY_REQUEST_HEADER] = '1';
		const gatewayResponse = new TestResponse();
		let gatewayHeaders: Record<string, string> = {};
		gatewayResponse.writeHead = (statusCode: number, headers?: Record<string, string>) => {
			gatewayResponse.statusCode = statusCode;
			gatewayResponse.headersSent = true;
			gatewayHeaders = headers ?? {};
		};
		await handleRequest(viaGateway, gatewayResponse);

		// 同期された後の処理は見ない。枠が取れなかったことにして、ペインとして受け付けられた直後（429）で止める
		Reflect.set(fixture.service, '_reserveIngressRequest', () => undefined);
		const directResponse = new TestResponse();
		let settled = false;
		const direct = handleRequest(mcpRequest('late'), directResponse).finally(() => { settled = true; });
		await new Promise(resolve => setTimeout(resolve, 400));
		const heldBeforeSync = !settled && directResponse.statusCode === undefined;
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'late' }]));
		await direct;

		// 窓が長く開いた後で切れた（再読み込みの始まり）。次の窓がつながる前に届いた要求も、知らないとは答えない
		Reflect.set(fixture.service, '_hookSyncGraceSince', Date.now() - 61_000);
		const expiredResponse = new TestResponse();
		const expired = mcpRequest('reloading');
		expired.headers[PARADIS_AGENT_GATEWAY_REQUEST_HEADER] = '1';
		await handleRequest(expired, expiredResponse);
		fixture.service.unregisterRendererConnection('window:1', connection);
		const reloadingResponse = new TestResponse();
		const reloading = mcpRequest('reloading');
		reloading.headers[PARADIS_AGENT_GATEWAY_REQUEST_HEADER] = '1';
		await handleRequest(reloading, reloadingResponse);

		assert.deepStrictEqual(
			{
				gateway: gatewayResponse.statusCode, unsyncedMark: gatewayHeaders[PARADIS_AGENT_GATEWAY_UNSYNCED_HEADER], heldBeforeSync, afterSync: directResponse.statusCode,
				unknownLongAfterConnect: expiredResponse.statusCode, unknownRightAfterDisconnect: reloadingResponse.statusCode,
			},
			{ gateway: 503, unsyncedMark: '1', heldBeforeSync: true, afterSync: 429, unknownLongAfterConnect: 404, unknownRightAfterDisconnect: 503 },
		);
	});

	test('marks a direct 404 for a pane that may still be synced (the para command keeps waiting), and not one for a pane it no longer waits for', async () => {
		const fixture = createFixture();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const capture = (response: TestResponse) => {
			let headers: Record<string, string> = {};
			response.writeHead = (statusCode: number, written?: Record<string, string>) => {
				response.statusCode = statusCode;
				response.headersSent = true;
				headers = written ?? {};
			};
			return () => headers;
		};
		// 本体の待ち（25 秒）は飛ばす。待ちは捨て、入口と答える時に「同期前かも」と言わせる
		Reflect.set(fixture.service, '_isHookTokenPossiblyUnsynced', () => true);
		const stillSyncingRequest = mcpRequest('late');
		// para は自分が待てる残りの秒数を添える。本体はそれより長く抱えない（ここでは 1 秒）
		stillSyncingRequest.headers[PARADIS_AGENT_GATEWAY_WAIT_SECONDS_HEADER] = '1';
		const startedAt = Date.now();
		const stillSyncing = new TestResponse();
		const stillSyncingHeaders = capture(stillSyncing);
		await handleRequest(stillSyncingRequest, stillSyncing);
		const heldMs = Date.now() - startedAt;
		Reflect.set(fixture.service, '_isHookTokenPossiblyUnsynced', () => false);
		const unknown = new TestResponse();
		const unknownHeaders = capture(unknown);
		await handleRequest(mcpRequest('stranger'), unknown);
		assert.deepStrictEqual(
			{ stillSyncing: [stillSyncing.statusCode, stillSyncingHeaders()[PARADIS_AGENT_GATEWAY_UNSYNCED_HEADER], heldMs >= 900 && heldMs < 5_000], unknown: [unknown.statusCode, unknownHeaders()[PARADIS_AGENT_GATEWAY_UNSYNCED_HEADER]] },
			{ stillSyncing: [404, '1', true], unknown: [404, undefined] },
		);
		fixture.service.dispose();
	});

	test('answers a voice ingress that arrives while shutting down with 503 so the remote side plays it, and other requests with 404', async () => {
		const fixture = createFixture();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		Reflect.set(fixture.service, '_serverDisposed', true);
		const statuses: Array<number | undefined> = [];
		try {
			for (const url of ['/paradis-mcp/mobile-voice', '/paradis-mcp/mobile-voice-ticket', '/?pane=owned']) {
				const request = new TestRequest('POST', url);
				const response = new TestResponse();
				await handleRequest(request, response);
				statuses.push(response.statusCode);
			}
		} finally {
			Reflect.set(fixture.service, '_serverDisposed', false);
		}
		assert.deepStrictEqual(statuses, [503, 404, 404]);
	});

	test('issues a voice ticket with the number of listening mobiles and takes back an unused one (Q309)', async () => {
		const fixture = createFixture();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const logs: string[] = [];
		Reflect.set(fixture.service, '_voiceIngressToken', 'voice-token');
		Reflect.set(fixture.service, 'localVoiceOutput', { mobileVoiceListenerCount: () => 2 });
		Reflect.set(fixture.service, 'logService', { ...Reflect.get(fixture.service, 'logService'), info: (message: string) => logs.push(message), debug: (message: string) => logs.push(`debug ${message}`) });
		const tickets = Reflect.get(fixture.service, '_mobileVoiceTickets') as Map<string, unknown>;
		const issue = new TestRequest('POST', '/paradis-mcp/mobile-voice-ticket');
		issue.headers.authorization = 'Bearer voice-token';
		const issued = new TestResponse();
		await handleRequest(issue, issued);
		const body = JSON.parse(issued.body) as { ticket: string; mobileListeners?: number; release?: boolean; localPlayback?: boolean };
		const outcome: unknown[] = [{ status: issued.statusCode, mobileListeners: body.mobileListeners, release: body.release, localPlayback: body.localPlayback, outstanding: tickets.size }];
		for (let i = 0; i < 2; i++) {
			const release = new TestRequest('POST', '/paradis-mcp/mobile-voice-ticket/release');
			release.headers.authorization = `Bearer ${body.ticket}`;
			const released = new TestResponse();
			await handleRequest(release, released);
			outcome.push({ status: released.statusCode, outstanding: tickets.size });
		}
		assert.deepStrictEqual({ outcome, logs }, {
			outcome: [
				{ status: 201, mobileListeners: 2, release: true, localPlayback: undefined, outstanding: 1 },
				{ status: 204, outstanding: 0 },
				{ status: 204, outstanding: 0 },
			],
			logs: [
				'[ParadisVoice] ticket issued (owner=extension-host, local=false, listeners=2, outstanding=1)',
				'[ParadisVoice] ticket released (found=true, outstanding=0)',
				'debug [ParadisVoice] ticket released (found=false, outstanding=0)',
			],
		});
	});

	test('reserves MCP ingress before body listeners, caps it per token, and keeps hooks on a separate cap', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const stalled = Array.from({ length: PARADIS_MCP_MAX_INFLIGHT_REQUESTS }, () => {
			const request = mcpRequest('token');
			const response = new TestResponse();
			return { request, response, pending: handleRequest(request, response) };
		});
		assert.ok(stalled.every(entry => entry.request.listenerCount('data') === 1));

		const overflowRequest = mcpRequest('token');
		const overflowResponse = new TestResponse();
		await handleRequest(overflowRequest, overflowResponse);
		assert.strictEqual(overflowResponse.statusCode, 429);
		assert.strictEqual(overflowRequest.listenerCount('data'), 0);

		// Hooks keep their own cap, so long MCP requests (such as wait tools) cannot starve them.
		const hookRequest = new TestRequest('POST', '/agent-hook?pane=token&event=Stop');
		const hookResponse = new TestResponse();
		const hookPending = handleRequest(hookRequest, hookResponse);
		assert.strictEqual(hookRequest.listenerCount('data'), 1);
		hookRequest.emit('data', Buffer.from('{}'));
		hookRequest.emit('end');
		await hookPending;
		assert.notStrictEqual(hookResponse.statusCode, 429);
		assert.strictEqual(Reflect.get(fixture.service, '_activeHookRequestCount'), 0);

		for (const entry of stalled) {
			entry.request.emit('data', Buffer.from('{"jsonrpc":"2.0","method":"notifications/initialized"}'));
			entry.request.emit('end');
		}
		await Promise.all(stalled.map(entry => entry.pending));
		assert.strictEqual(Reflect.get(fixture.service, '_activeIngressRequestCount'), 0);
		assert.strictEqual(Reflect.get(fixture.service, '_activeIngressRequestsByToken').size, 0);
	});

	test('bounds global ingress reservations and releases token churn without map growth', () => {
		const fixture = createFixture();
		const reserve = Reflect.get(fixture.service, '_reserveIngressRequest').bind(fixture.service) as (token: string) => { dispose(): void } | undefined;
		const reservations = Array.from({ length: 128 }, (_, index) => reserve(`token-${index}`));
		assert.ok(reservations.every(Boolean));
		assert.strictEqual(reserve('overflow'), undefined);
		for (const reservation of reservations) {
			reservation?.dispose();
			reservation?.dispose();
		}
		assert.strictEqual(Reflect.get(fixture.service, '_activeIngressRequestCount'), 0);
		assert.strictEqual(Reflect.get(fixture.service, '_activeIngressRequestsByToken').size, 0);
	});

	test('does not resurrect MCP or hook state when the owner retires during body read', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token' }]));
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;

		const mcpPost = mcpRequest('token');
		const mcpResponse = new TestResponse();
		const mcpPending = handleRequest(mcpPost, mcpResponse);
		assert.strictEqual(mcpPost.listenerCount('data'), 1);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(2, true, []));
		mcpPost.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}'));
		mcpPost.emit('end');
		await mcpPending;
		assert.strictEqual(mcpResponse.statusCode, 404);
		// 処理の前に断った 404 には、処理した後の印を付けない
		assert.strictEqual(mcpResponse.headers[PARADIS_AGENT_GATEWAY_AFTER_DISPATCH_HEADER], undefined);
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').has('token'), false);

		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token' }]));
		const hookRequest = new TestRequest('POST', '/agent-hook?pane=token&event=Stop');
		const hookResponse = new TestResponse();
		const hookPending = handleRequest(hookRequest, hookResponse);
		assert.strictEqual(hookRequest.listenerCount('data'), 1);
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(2, true, []));
		hookRequest.emit('data', Buffer.from('{}'));
		hookRequest.emit('end');
		await hookPending;
		assert.strictEqual(hookResponse.statusCode, 404);
		assert.strictEqual(Reflect.get(fixture.service, '_agentHookTokens').has('token'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_paneStatuses').has('token'), false);
	});

	test('keeps health process-wide even when pane authority is faulted', async () => {
		const fixture = createFixture();
		Reflect.set(fixture.service, '_authorityFaulted', true);
		const request = new TestRequest('GET', '/paradis-mcp/health');
		const response = new TestResponse();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;

		await handleRequest(request, response);

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(request.listenerCount('data'), 0);
		assert.strictEqual(JSON.parse(response.body).instanceId, 'test-instance');
	});

	test('a throwing trace logger cannot prevent a hook response from settling once', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		Object.assign(Reflect.get(fixture.service, 'logService'), {
			trace: () => { throw new Error('private trace logger failure'); },
		});
		const request = new TestRequest('POST', '/agent-hook?pane=token&event=Stop');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{}'));
		request.emit('end');
		await pending;

		assert.strictEqual(response.statusCode, 200);
		assert.deepStrictEqual(JSON.parse(response.body), { ok: true });
		assert.strictEqual(response.endCalls, 1);
	});

	test('accepts an old hook that puts the pane token in the URL query and warns once without the token (Q620)', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'secret-token' }]));
		const warnings: string[] = [];
		Object.assign(Reflect.get(fixture.service, 'logService'), { warn: (message: string) => warnings.push(message) });
		const send = async (request: TestRequest) => {
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from('{}'));
			request.emit('end');
			await pending;
			return response.statusCode;
		};
		const headerHook = new TestRequest('POST', '/agent-hook?event=Stop');
		headerHook.headers.authorization = 'Bearer secret-token';

		const statuses = [
			await send(headerHook),
			await send(new TestRequest('POST', '/agent-hook?pane=secret-token&event=Stop')),
			await send(new TestRequest('GET', '/agent-hook?pane=secret-token&event=Stop')),
		];

		assert.deepStrictEqual({ statuses, warnings: warnings.length, leaked: warnings.some(message => message.includes('secret-token')) }, { statuses: [200, 200, 200], warnings: 1, leaked: false });
	});

	test('a throwing warn logger cannot prevent an internal JSON-RPC error from settling once', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		Reflect.set(fixture.service, '_dispatch', async () => { throw new Error('private dispatch failure'); });
		Object.assign(Reflect.get(fixture.service, 'logService'), {
			warn: () => { throw new Error('private warn logger failure'); },
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}'));
		request.emit('end');
		await pending;

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(response.body.includes('Internal error'), true);
		assert.strictEqual(response.body.includes('private'), false);
		assert.strictEqual(response.endCalls, 1);
	});

	test('the outer request failure handler settles once even when error logging throws', () => {
		const fixture = createFixture();
		Object.assign(Reflect.get(fixture.service, 'logService'), {
			error: () => { throw new Error('private error logger failure'); },
		});
		const response = new TestResponse();
		const settleUnexpectedRequestError = Reflect.get(fixture.service, '_settleUnexpectedRequestError').bind(fixture.service) as (response: TestResponse, error: unknown) => void;

		assert.doesNotThrow(() => settleUnexpectedRequestError(response, new Error('private request failure')));
		assert.doesNotThrow(() => settleUnexpectedRequestError(response, new Error('second private request failure')));

		assert.strictEqual(response.statusCode, 500);
		assert.strictEqual(response.body.includes('Internal error'), true);
		assert.strictEqual(response.body.includes('private'), false);
		assert.strictEqual(response.endCalls, 1);
	});

	test('settles oversized MCP and hook bodies once, removes listeners, and creates no pane state', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;

		for (const request of [mcpRequest('token'), new TestRequest('POST', '/agent-hook?pane=token&event=Stop')]) {
			const response = new TestResponse();
			const pending = handleRequest(request, response);
			request.emit('data', Buffer.alloc(4 * 1024 * 1024 + 1));
			request.emit('end');
			await pending;

			assert.strictEqual(request.destroyed, true);
			assert.strictEqual(request.listenerCount('data'), 0);
			assert.strictEqual(request.listenerCount('end'), 0);
			assert.strictEqual(request.listenerCount('error'), 0);
			assert.strictEqual(response.statusCode, 413);
		}
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_agentHookTokens').size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_paneStatuses').size, 0);
	});

	test('readBody rejects aborted and prematurely closed requests exactly once with no listeners retained', async () => {
		const fixture = createFixture();
		const readBody = Reflect.get(fixture.service, '_readBody').bind(fixture.service) as (request: TestRequest) => Promise<string>;
		for (const event of ['aborted', 'close'] as const) {
			const request = new TestRequest('POST', '/');
			const settlement = readBody(request).then(() => 'resolved', () => 'rejected');
			request.emit(event);
			const result = await Promise.race([
				settlement,
				new Promise<'timeout'>(resolve => setImmediate(() => resolve('timeout'))),
			]);
			assert.strictEqual(result, 'rejected');
			for (const listener of ['data', 'end', 'error', 'aborted', 'close']) {
				assert.strictEqual(request.listenerCount(listener), 0);
			}
		}
	});

	test('service disposal synchronously invalidates ingress and aborts an active MCP body read', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const lease = fixture.service.captureIngressLease('token');
		assert.ok(lease);
		const request = mcpRequest('token');
		const response = new TestResponse();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const pending = handleRequest(request, response);
		assert.strictEqual(request.listenerCount('data'), 1);

		fixture.service.dispose();

		assert.strictEqual(fixture.service.captureIngressLease('token'), undefined);
		assert.strictEqual(fixture.service.isIngressLeaseCurrent(lease), false);
		assert.strictEqual(Reflect.get(fixture.service, '_activeRequestControllers').size, 0);
		const settled = await Promise.race([
			pending.then(() => true),
			new Promise<false>(resolve => setImmediate(() => resolve(false))),
		]);
		assert.strictEqual(settled, true);
		assert.strictEqual(request.destroyed, true);
		assert.strictEqual(request.destroyCalls, 1);
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').size, 0);
		for (const listener of ['data', 'end', 'error', 'aborted', 'close']) {
			assert.strictEqual(request.listenerCount(listener), 0);
		}
	});

	test('service disposal aborts an active hook read before event or status mutation', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => events.push(event));
		try {
			const request = new TestRequest('POST', '/agent-hook?pane=token&event=Stop');
			const response = new TestResponse();
			const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
			const pending = handleRequest(request, response);
			assert.strictEqual(request.listenerCount('data'), 1);

			fixture.service.dispose();
			request.emit('data', Buffer.from('{}'));
			request.emit('end');
			await pending;

			assert.deepStrictEqual(events, []);
			assert.strictEqual(Reflect.get(fixture.service, '_agentHookTokens').size, 0);
			assert.strictEqual(Reflect.get(fixture.service, '_paneStatuses').size, 0);
		} finally {
			listener.dispose();
		}
	});

	test('hook aliases are derived only from the bounded sanitized payload', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => events.push(event));
		try {
			const request = new TestRequest('POST', '/agent-hook?pane=token&event=MessageDisplay');
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({
				session_id: 's'.repeat(20_000),
				transcript_path: 'p'.repeat(20_000),
				cwd: 'c'.repeat(20_000),
				message: 'm'.repeat(20_000),
				tool_name: 't'.repeat(20_000),
				tool_input: { value: 'i'.repeat(20_000) },
				tool_use_id: 'u'.repeat(20_000),
				message_id: 'd'.repeat(20_000),
				delta: 'x'.repeat(20_000),
				index: -1,
				final: true,
			})));
			request.emit('end');
			await pending;

			assert.strictEqual(events.length, 1);
			const event = events[0];
			assert.strictEqual(event.sessionId, event.payload?.session_id);
			assert.strictEqual(event.transcriptPath, event.payload?.transcript_path);
			assert.strictEqual(event.cwd, event.payload?.cwd);
			assert.strictEqual(event.toolName, event.payload?.tool_name);
			assert.strictEqual(event.toolUseId, event.payload?.tool_use_id);
			assert.strictEqual(event.messageId, event.payload?.message_id);
			assert.strictEqual(event.messageDelta, event.payload?.delta);
			assert.deepStrictEqual(event.toolInput, event.payload?.tool_input);
			assert.strictEqual(event.sessionId?.length, 10_000);
			assert.strictEqual((event.toolInput as { value: string }).value.length, 10_000);
			assert.strictEqual(event.messageIndex, undefined);
			assert.strictEqual(event.messageFinal, true);
		} finally {
			listener.dispose();
		}
	});

	test('rejects an oversized hook event before reading the body without reflecting it', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const oversizedEvent = 'private-event-'.repeat(1_000);
		const request = new TestRequest('POST', `/agent-hook?pane=token&event=${oversizedEvent}`);
		const response = new TestResponse();

		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
		const bodyListenerCount = request.listenerCount('data');
		request.emit('end');
		await pending;

		assert.strictEqual(bodyListenerCount, 0);
		assert.strictEqual(response.statusCode, 400);
		assert.strictEqual(response.body.includes('private-event'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_agentHookTokens').size, 0);
	});

	test('suppresses a delayed DevTools tool list after its owner retires', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		let notifyStarted!: () => void;
		const started = new Promise<void>(resolve => notifyStarted = resolve);
		let release!: () => void;
		const gate = new Promise<void>(resolve => release = resolve);
		Reflect.set(fixture.service, '_devtoolsProxy', {
			retire: () => undefined,
			listTools: async () => { notifyStarted(); await gate; return [{ name: 'secret_tool' }]; },
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const pending = handleRequest(request, response);
		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/list"}'));
		request.emit('end');
		await started;

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		release();
		await pending;

		assert.strictEqual(response.statusCode, 404);
		assert.strictEqual(response.body.includes('secret_tool'), false);
	});

	test('suppresses a delayed preview result after its owner retires', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		let notifyStarted!: () => void;
		const started = new Promise<void>(resolve => notifyStarted = resolve);
		let release!: (result: { readonly ok: boolean }) => void;
		const gate = new Promise<{ readonly ok: boolean }>(resolve => release = resolve);
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: () => { notifyStarted(); return gate; } }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const pending = handleRequest(request, response);
		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/example.txt"}}}'));
		request.emit('end');
		await started;

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		release({ ok: true });
		await pending;

		assert.strictEqual(response.statusCode, 404);
		assert.strictEqual(response.body.includes('/tmp/example.txt'), false);
		// 処理した後の 404 には印を付け、「知らないトークン」の本文にしない（受け口が聞き直さず、para コマンドが操作を送り直さない）
		assert.deepStrictEqual(
			{ mark: response.headers[PARADIS_AGENT_GATEWAY_AFTER_DISPATCH_HEADER], unknownTokenBody: response.body.includes('Para Browser endpoint unavailable') },
			{ mark: '1', unknownTokenBody: false });
	});

	test('genericizes renderer preview failures before returning them to MCP clients', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async () => ({ ok: false, error: 'renderer-private-marker' }) }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/example.txt"}}}'));
		request.emit('end');
		await pending;

		assert.strictEqual(response.statusCode, 200);
		assert.strictEqual(response.body.includes('Failed to open the file in Para Code.'), true);
		assert.strictEqual(response.body.includes('renderer-private-marker'), false);
		assert.strictEqual(response.endCalls, 1);
	});

	test('browser tools that ask the user or change profiles refuse a caller that cannot be verified, without reaching the window', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		let windowCalls = 0;
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async () => { windowCalls++; return { ok: true }; } }),
		});
		const bodies: string[] = [];
		for (const name of ['request_browser_page', 'open_browser_profile', 'delete_browser_profile']) {
			// The test socket has no peer port, so the caller cannot be verified.
			const request = mcpRequest('token');
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { profile: 'PRD' } } })));
			request.emit('end');
			await pending;
			bodies.push(response.body);
		}
		assert.deepStrictEqual({ refused: bodies.every(body => body.includes('could not confirm')), windowCalls }, { refused: true, windowCalls: 0 });
	});

	test('the extra browser operations refuse a caller that cannot be verified, without reaching electron-main', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		fixture.seedBinding('token');
		const before = fixture.mainCalls.length;
		const bodies: string[] = [];
		for (const [name, args] of [
			['set_http_credentials', { origin: 'https://intranet.example.com', username: 'u', password: 'p' }],
			['set_request_rules', { rules: [] }],
			['mouse_action', { action: 'wheel', x: 1, y: 1, delta_y: 10 }],
			['get_page_network_overrides', {}],
		] as const) {
			// The test socket has no peer port, so the caller cannot be verified.
			const request = mcpRequest('token');
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })));
			request.emit('end');
			await pending;
			bodies.push(response.body);
		}
		assert.deepStrictEqual({ refused: bodies.every(body => body.includes('could not confirm')), mainCalls: fixture.mainCalls.length - before }, { refused: true, mainCalls: 0 });
	});

	test('the unconfirmed release mark outlives the status entry when the viewer acknowledges the review', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'review', changedAt: 1 });
		Reflect.get(fixture.service, '_unconfirmedReleaseTokens').add('token');
		Reflect.get(fixture.service, '_unconfirmableTokens').add('token');
		await fixture.service.acknowledgePaneStatus(connection, 'token');
		const lease = fixture.service.captureIngressLease('token');
		const context = Reflect.get(fixture.service, '_toolCallContext').call(fixture.service, lease, undefined) as IParadisMcpToolCallContext;
		assert.deepStrictEqual({
			statusGone: Reflect.get(fixture.service, '_paneStatuses').has('token') === false,
			status: context.getPaneAgentStatus('token'),
			mark: context.getUnconfirmedRelease('token'),
		}, { statusGone: true, status: undefined, mark: 'unverifiable' });
	});

	test('keeps the remote mark when an incomplete manifest carries a remote pane over', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' }]));
		// After a reload the pane is listed before its terminal is back: no shell PID, no remote authority.
		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, false, [{ token: 'token' }]));
		assert.deepStrictEqual(fixture.paneShells.get('token'), { windowCtx: 'window:1', token: 'token', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' });
	});

	test('hooks that cannot be verified after a transcript release still reach the hook bus and keep the release unconfirmed', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'working', changedAt: 1 });
		Reflect.get(fixture.service, '_unconfirmedReleaseTokens').add('token');
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => events.push(event));
		try {
			for (const event of ['PostToolUse', 'Stop']) {
				const request = new TestRequest('POST', `/agent-hook?pane=token&event=${event}`);
				const response = new TestResponse();
				const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
				request.emit('data', Buffer.from('{}'));
				request.emit('end');
				await pending;
			}
			assert.deepStrictEqual({
				events: events.map(event => event.event),
				status: Reflect.get(fixture.service, '_paneStatuses').get('token')?.status,
				stillUnconfirmed: Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('token'),
				unconfirmable: Reflect.get(fixture.service, '_unconfirmableTokens').has('token'),
			}, { events: ['PostToolUse', 'Stop'], status: 'review', stillUnconfirmed: true, unconfirmable: true });
		} finally {
			listener.dispose();
		}
	});

	async function sendHook(service: ParadisAgentBrowserService, token: string, event: string, payload = '{}'): Promise<string> {
		const request = new TestRequest('POST', `/agent-hook?pane=${token}&event=${event}`);
		const response = new TestResponse();
		const pending = Reflect.get(service, '_handleRequest').call(service, request, response) as Promise<void>;
		request.emit('data', Buffer.from(payload));
		request.emit('end');
		await pending;
		return response.body;
	}

	// tmux のサーバー配下や WSL の中のエージェントの hook は、送り主がペインのシェルの子孫に見えず確かめを通れない。
	// 解除の hook まで捨てると、承認しても許可待ちのまま残っていた（M4）。
	test('in a pane whose hooks cannot be verified, a release hook clears the wait it entered and leaves the pane refusing input', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'perm', shellPid: 123 }, { token: 'question', shellPid: 124 }]));
		const statuses = Reflect.get(fixture.service, '_paneStatuses') as Map<string, { status: string }>;
		const steps: string[] = [];
		const step = async (token: string, event: string, payload?: string) => {
			const body = await sendHook(fixture.service, token, event, payload);
			steps.push(`${token}:${event}:${JSON.parse(body).ok}:${statuses.get(token)?.status ?? 'none'}`);
		};
		await step('perm', 'PermissionRequest');
		await step('perm', 'PostToolUse');
		await step('perm', 'Stop');
		// HTTP の TerminalExit はトークンを持つ誰でも送れるので、入力を断る印は外さない
		await step('perm', 'TerminalExit');
		await step('question', 'PreToolUse', '{"tool_name":"AskUserQuestion"}');
		await step('question', 'Stop');
		const lease = fixture.service.captureIngressLease('perm');
		const context = Reflect.get(fixture.service, '_toolCallContext').call(fixture.service, lease, undefined) as IParadisMcpToolCallContext;
		assert.deepStrictEqual({ steps, marks: [context.getUnconfirmedRelease('perm'), context.getUnconfirmedRelease('question')] }, {
			steps: [
				'perm:PermissionRequest:true:permission',
				'perm:PostToolUse:true:working',
				'perm:Stop:true:review',
				'perm:TerminalExit:true:none',
				'question:PreToolUse:true:question',
				'question:Stop:true:review',
			],
			marks: ['unverifiable', 'unverifiable'],
		});
	});

	// 普通の手元のペイン（許可要求の hook はシェルの子孫から届き、確かめられた）で、トークンを読んだ別プロセスが
	// 偽の Stop → TerminalExit → Stop で許可待ちを解き、IDE 操作ツールに Enter を送らせる経路。
	test('a spoofed Stop, TerminalExit and Stop cannot release a wait that a verified hook entered', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'perm', shellPid: 123 }]));
		let verdict = 'pane';
		Reflect.set(fixture.service, '_classifyCaller', async () => verdict);
		const statuses = Reflect.get(fixture.service, '_paneStatuses') as Map<string, { status: string }>;
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => events.push(event));
		try {
			const entered = JSON.parse(await sendHook(fixture.service, 'perm', 'PermissionRequest')).ok;
			verdict = 'unverified';
			const spoofed: string[] = [];
			for (const event of ['Stop', 'TerminalExit', 'Stop', 'PostToolUse']) {
				spoofed.push(await sendHook(fixture.service, 'perm', event));
			}
			assert.deepStrictEqual({
				entered,
				spoofed: new Set(spoofed),
				events: events.map(event => event.event),
				status: statuses.get('perm')?.status,
				unconfirmed: Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('perm'),
			}, {
				entered: true,
				spoofed: new Set(['{"ok":false,"reason":"caller not verified"}']),
				events: ['PermissionRequest'],
				status: 'permission',
				unconfirmed: false,
			});
		} finally {
			listener.dispose();
		}
	});

	// 偽の許可要求が本物と競っても、確かめられた待ちの記録を「確かめられなかった」へ書き換えない（送り主の確かめを
	// 待つ間と、所有権の分類を待つ間の両方）
	test('a spoofed wait-entering hook racing a verified one cannot mark the wait as unverified', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'perm', shellPid: 123 }]));
		const statuses = Reflect.get(fixture.service, '_paneStatuses') as Map<string, { status: string; changedAt: number; waitEntryUnverified?: true }>;
		const snapshot = () => { const entry = statuses.get('perm'); return entry ? `${entry.status}:${entry.waitEntryUnverified === true ? 'unverified-entry' : 'verified-entry'}` : 'none'; };
		const verdicts: Promise<string>[] = [];
		let classifications = 0;
		Reflect.set(fixture.service, '_classifyCaller', () => { classifications++; return verdicts.shift() ?? Promise.resolve('unverified'); });
		const waitFor = async (condition: () => boolean) => {
			while (!condition()) {
				await new Promise(resolve => setTimeout(resolve, 0));
			}
		};

		// 1) 送り主の確かめを待つ間に、本物（確かめられた）の許可要求が先に状態を付けた
		let releaseSpoof!: (kind: string) => void;
		verdicts.push(new Promise<string>(resolve => releaseSpoof = resolve), Promise.resolve('pane'));
		const spoofed = sendHook(fixture.service, 'perm', 'PermissionRequest');
		await waitFor(() => classifications === 1);
		const real = await sendHook(fixture.service, 'perm', 'PermissionRequest');
		releaseSpoof('unverified');
		const spoofedBody = await spoofed;
		const afterClassifyRace = snapshot();
		const stopAfterClassifyRace = await sendHook(fixture.service, 'perm', 'Stop');

		// 2) 所有権の分類を待つ間に、本物の許可要求が状態を付けた
		statuses.delete('perm');
		let releaseOwner!: (value: { origin: 'owner' }) => void;
		const ownership = Reflect.get(fixture.service, '_hookOwnership');
		Reflect.set(fixture.service, '_hookOwnership', { classify: () => new Promise(resolve => releaseOwner = resolve), clear: () => undefined });
		const spoofedLate = sendHook(fixture.service, 'perm', 'PermissionRequest');
		await waitFor(() => releaseOwner !== undefined);
		statuses.set('perm', { status: 'permission', changedAt: 5 });
		releaseOwner({ origin: 'owner' });
		const spoofedLateBody = await spoofedLate;
		Reflect.set(fixture.service, '_hookOwnership', ownership);

		assert.deepStrictEqual({
			bodies: [real, spoofedBody, stopAfterClassifyRace, spoofedLateBody],
			afterClassifyRace,
			afterOwnershipRace: snapshot(),
		}, {
			bodies: ['{"ok":true}', '{"ok":false,"reason":"caller not verified"}', '{"ok":false,"reason":"caller not verified"}', '{"ok":false,"reason":"caller not verified"}'],
			afterClassifyRace: 'permission:verified-entry',
			afterOwnershipRace: 'permission:verified-entry',
		});
	});

	test('the unconfirmed release marks survive an HTTP TerminalExit and are lifted only by the window\'s terminal exit', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'review', changedAt: 1 });
		Reflect.get(fixture.service, '_unconfirmedReleaseTokens').add('token');
		Reflect.get(fixture.service, '_unconfirmableTokens').add('token');
		await sendHook(fixture.service, 'token', 'TerminalExit');
		const afterHttpExit = [Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('token'), Reflect.get(fixture.service, '_unconfirmableTokens').has('token')];
		await fixture.service.notifyTerminalExit(connection, 'token');
		const afterWindowExit = [Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('token'), Reflect.get(fixture.service, '_unconfirmableTokens').has('token')];
		assert.deepStrictEqual({ afterHttpExit, afterWindowExit }, { afterHttpExit: [true, true], afterWindowExit: [false, false] });
	});

	// Bot のサービスは observedExit の付いた TerminalExit でだけ結び付けを外す。HTTP の TerminalExit はペインの
	// エージェント自身が送れるので、本文やクエリで名乗っても印は付かない（付くと Bot の制限を外せる）
	test('only the window\'s terminal exit marks the TerminalExit on the hook bus as observed', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		const events: string[] = [];
		const listener = onParadisAgentHookEvent(event => { if (event.token === 'token' && event.event === 'TerminalExit') { events.push(`${event.observedExit ?? 'unmarked'}`); } });
		try {
			await sendHook(fixture.service, 'token', 'TerminalExit', JSON.stringify({ observedExit: true, observed_exit: true }));
			await fixture.service.notifyTerminalExit(connection, 'token');
		} finally {
			listener.dispose();
		}
		assert.deepStrictEqual(events, ['unmarked', 'true']);
	});

	// Interrupt (Codex's Esc) returns the pane to no status (idle); it never enters a wait.
	test('the hooks accepted without a verified caller only ever move a pane toward working, review or no status', () => {
		const events = ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'UserPromptSubmit', 'task_started', 'Stop', 'StopFailure', 'SubagentStop', 'agent-turn-complete', 'task_complete', 'SessionEnd', 'Interrupt', 'SubagentStart',
			'PreToolUse', 'PermissionRequest', 'Notification', 'exec_approval_request', 'apply_patch_approval_request', 'request_user_input', 'permission.ask', 'TerminalExit', 'SessionStart', 'Start'];
		assert.deepStrictEqual(
			events.filter(paradisIsAgentHookReleaseEvent).map(event => `${event}:${paradisNormalizeAgentHookEvent(event, 'needs permission') ?? 'unchanged'}`),
			['PostToolUse:working', 'PostToolUseFailure:working', 'PermissionDenied:working', 'UserPromptSubmit:working', 'task_started:working', 'Stop:review', 'StopFailure:review', 'SubagentStop:unchanged', 'agent-turn-complete:review', 'task_complete:review', 'SessionEnd:review', 'Interrupt:idle'],
		);
	});

	test('a hook that cannot be verified still cannot put or keep a pane in permission, nor clear it by a terminal exit', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'perm', shellPid: 123 }]));
		Reflect.get(fixture.service, '_paneStatuses').set('perm', { status: 'permission', changedAt: 1 });
		const events: IParadisAgentHookEvent[] = [];
		const listener = onParadisAgentHookEvent(event => events.push(event));
		try {
			const bodies: string[] = [];
			for (const [event, payload] of [
				['PermissionRequest', '{}'],
				['Notification', '{"message":"Claude needs your permission"}'],
				['PreToolUse', '{"tool_name":"AskUserQuestion"}'],
				['PreToolUse', '{"tool_name":"Bash"}'],
				['TerminalExit', '{}'],
				['SomethingUnknown', '{}'],
			]) {
				const request = new TestRequest('POST', `/agent-hook?pane=perm&event=${event}`);
				const response = new TestResponse();
				const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
				request.emit('data', Buffer.from(payload));
				request.emit('end');
				await pending;
				bodies.push(response.body);
			}
			assert.deepStrictEqual({
				bodies: new Set(bodies),
				events: events.length,
				status: Reflect.get(fixture.service, '_paneStatuses').get('perm')?.status,
				unconfirmed: Reflect.get(fixture.service, '_unconfirmedReleaseTokens').has('perm'),
			}, {
				bodies: new Set(['{"ok":false,"reason":"caller not verified"}']),
				events: 0,
				status: 'permission',
				unconfirmed: false,
			});
		} finally {
			listener.dispose();
		}
	});

	test('tells the caller a preview was queued for a space that is not on screen', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async () => ({ ok: true, deferred: true, spaceName: 'Design\nSystem' }) }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/example.txt"}}}'));
		request.emit('end');
		await pending;

		assert.strictEqual(response.statusCode, 200);
		// スペース名は1行へ均してから文言に埋める（renderer 由来の生の改行を応答へ通さない）
		assert.strictEqual(response.body.includes('the \\"Design System\\" space'), true);
		assert.strictEqual(response.body.includes('do not assume the user has seen the file'), true);
	});

	test('asks the caller to retry a preview requested during a space switch', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async () => ({ ok: false, reason: 'switching', error: 'renderer-private-marker' }) }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/example.txt"}}}'));
		request.emit('end');
		await pending;

		assert.strictEqual(response.body.includes('PARA_BROWSER_RETRYABLE'), true);
		assert.strictEqual(response.body.includes('renderer-private-marker'), false);
	});

	test('does not ask the caller to retry a preview for a space that cannot be reached', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async () => ({ ok: false, reason: 'unreachableSpace' }) }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;

		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/example.txt"}}}'));
		request.emit('end');
		await pending;

		// 再試行しても状況は変わらないので、retryable マーカーを付けずにユーザーへ伝えさせる
		assert.strictEqual(response.body.includes('PARA_BROWSER_RETRYABLE'), false);
		assert.strictEqual(response.body.includes('Tell the user the path instead'), true);
	});

	test('service disposal aborts a delayed preview without waiting for IPC or mutating a response', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 123 }]));
		let notifyStarted!: () => void;
		const started = new Promise<void>(resolve => notifyStarted = resolve);
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: () => { notifyStarted(); return new Promise(() => undefined); } }),
		});
		const request = mcpRequest('token');
		const response = new TestResponse();
		const handleRequest = Reflect.get(fixture.service, '_handleRequest').bind(fixture.service) as (request: TestRequest, response: TestResponse) => Promise<void>;
		const pending = handleRequest(request, response);
		request.emit('data', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"preview_file","arguments":{"path":"/tmp/private.txt"}}}'));
		request.emit('end');
		await started;

		fixture.service.dispose();
		const settled = await Promise.race([
			pending.then(() => true),
			new Promise<false>(resolve => setImmediate(() => resolve(false))),
		]);

		assert.strictEqual(settled, true);
		assert.strictEqual(response.body.includes('/tmp/private.txt'), false);
	});

	test('generation coordinator disposal clears state and late operation settlement cannot recreate it', async () => {
		const forgotten: string[] = [];
		const coordinator = new ParadisDevtoolsGenerationCoordinator(token => forgotten.push(token));
		coordinator.setGeneration('token', 1);
		let release!: () => void;
		const operation = new Promise<void>(resolve => release = resolve);
		const pending = coordinator.runWithLease('token', () => operation);
		coordinator.forgetWhenIdle('token', 1);

		coordinator.dispose();
		const state = coordinator as unknown as {
			_generations: Map<string, number>;
			_activeLeases: Map<string, number>;
			_pendingForgetGenerations: Map<string, number>;
		};
		assert.strictEqual(coordinator.isCurrentGeneration('token', 1), false);
		assert.strictEqual(state._generations.size, 0);
		assert.strictEqual(state._activeLeases.size, 0);
		assert.strictEqual(state._pendingForgetGenerations.size, 0);
		release();
		await pending;
		assert.strictEqual(state._generations.size, 0);
		assert.strictEqual(state._activeLeases.size, 0);
		assert.strictEqual(state._pendingForgetGenerations.size, 0);
		assert.deepStrictEqual(forgotten, []);
	});

	suite('agent tab grants (tab_id)', () => {
		/** 上限を数えるテストで使う、tab-a の後に開くタブ。 */
		const moreTabs = Array.from({ length: PARADIS_AGENT_TAB_LIMIT }, (_, index) => `tab-${index}`);

		async function grantFixture() {
			const fixture = createFixture();
			Reflect.set(fixture.service, '_pendingBindPreparations', 0);
			Reflect.set(fixture.service, 'mainProcessService', {
				getChannel: () => ({
					call: (command: string, args: readonly unknown[] = []) => {
						fixture.effects.push(`main:${command}`);
						fixture.mainCalls.push({ command, args });
						return command === 'resolveExactViewDescriptor'
							? Promise.resolve({ windowId: args[0], viewId: args[1], targetId: `target-${args[1]}`, viewLease: `lease-${args[1]}` })
							: Promise.resolve(true);
					},
				}),
			});
			const connection = {};
			fixture.service.registerRendererConnection('window:1', connection);
			await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }, { token: 'other' }], ['page-user', 'tab-a', 'tab-b', 'tab-c', 'tab-d', 'tab-e', 'tab-f', ...moreTabs]));
			const grant = (viewId: string, token = 'token', revision = 1) => fixture.service.grantAgentTab(connection, { revision, token, viewId, pageInfo: { url: `https://${viewId}.test`, title: viewId } });
			const bindingForKey = (key: string) => (Reflect.get(fixture.service, '_bindingForKey') as (key: string) => ITestBinding | undefined).call(fixture.service, key);
			const scopeToolCall = (args: unknown) => (Reflect.get(fixture.service, '_scopeToolCall') as (lease: unknown, args: unknown) => { lease?: { token: string; pageKey?: string }; args?: unknown; ok: boolean; error?: { content: { text: string }[] } })
				.call(fixture.service, fixture.service.captureIngressLease('token'), args);
			return { fixture, connection, grant, bindingForKey, scopeToolCall };
		}

		test('a granted tab is reachable by its scope key next to the shared page, and only from its own pane', async () => {
			const { fixture, grant, bindingForKey } = await grantFixture();
			fixture.seedBinding('token', 'window:1', 'page-user');

			assert.strictEqual(await grant('tab-a'), true);
			assert.deepStrictEqual({
				shared: bindingForKey('token')?.exactView.targetId,
				sharedByTab: bindingForKey(paradisAgentTabScopeKey('token', 'page-user'))?.exactView.targetId,
				granted: bindingForKey(paradisAgentTabScopeKey('token', 'tab-a'))?.exactView.targetId,
				notGranted: bindingForKey(paradisAgentTabScopeKey('token', 'tab-b')),
				otherPane: bindingForKey(paradisAgentTabScopeKey('other', 'tab-a')),
			}, {
				shared: 'target-page-user',
				sharedByTab: 'target-page-user',
				granted: 'target-tab-a',
				notGranted: undefined,
				otherPane: undefined,
			});
		});

		test('tab_id picks the tab, the default follows the selected tab, and an unusable tab is refused', async () => {
			const { fixture, grant, scopeToolCall } = await grantFixture();
			fixture.seedBinding('token', 'window:1', 'page-user');
			assert.strictEqual(await grant('tab-a'), true);

			const explicit = scopeToolCall({ tab_id: 'tab-a', uid: 'e1' });
			const sharedDefault = scopeToolCall({ uid: 'e1' });
			Reflect.get(fixture.service, '_selectedTabs').set('token', 'tab-a');
			const selectedDefault = scopeToolCall({});
			const refused = scopeToolCall({ tab_id: 'tab-b' });
			assert.deepStrictEqual({
				explicit: [explicit.lease?.pageKey, explicit.args],
				sharedDefault: sharedDefault.lease?.pageKey,
				selectedDefault: selectedDefault.lease?.pageKey,
				refused: refused.error?.content[0].text.startsWith('Tab tab-b is not a tab this terminal pane can use'),
				leaseCurrent: fixture.service.isIngressLeaseCurrent(explicit.lease as { token: string }),
			}, {
				explicit: [paradisAgentTabScopeKey('token', 'tab-a'), { uid: 'e1' }],
				sharedDefault: paradisAgentTabScopeKey('token', 'page-user'),
				selectedDefault: paradisAgentTabScopeKey('token', 'tab-a'),
				refused: true,
				leaseCurrent: true,
			});
		});

		test('changing the shared page retires only the shared page\'s tab scope, and revoking a grant retires only that tab', async () => {
			const { fixture, connection, grant, scopeToolCall } = await grantFixture();
			fixture.seedBinding('token', 'window:1', 'page-user');
			assert.strictEqual(await grant('tab-a'), true);
			scopeToolCall({ tab_id: 'tab-a' });
			scopeToolCall({});
			fixture.effects.length = 0;

			assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);
			const tabKey = paradisAgentTabScopeKey('token', 'tab-a');
			const sharedKey = paradisAgentTabScopeKey('token', 'page-user');
			assert.deepStrictEqual({
				sharedRetired: fixture.effects.includes(`retireGateway:${sharedKey}`),
				tabTouched: fixture.effects.some(effect => effect.includes(tabKey)),
			}, { sharedRetired: true, tabTouched: false });

			fixture.effects.length = 0;
			assert.strictEqual(await fixture.service.revokeAgentTab(connection, 'token', 'tab-a'), true);
			assert.deepStrictEqual({
				tabRetired: fixture.effects.includes(`retireGateway:${tabKey}`),
				refusedAfterRevoke: scopeToolCall({ tab_id: 'tab-a' }).error !== undefined,
			}, { tabRetired: true, refusedAfterRevoke: true });
		});

		test('caps grants per pane, refuses a foreign pane, and drops grants when the tab leaves the window', async () => {
			const { fixture, connection, grant, bindingForKey } = await grantFixture();
			const results = [];
			const tabs = ['tab-a', ...moreTabs];
			for (const viewId of tabs) {
				results.push(await grant(viewId));
			}
			const otherConnection = {};
			fixture.service.registerRendererConnection('window:2', otherConnection);
			await fixture.service.syncBindingAuthority(otherConnection, authorityManifest(1, true, [{ token: 'foreign' }]));
			const foreign = await fixture.service.grantAgentTab(otherConnection, { revision: 1, token: 'foreign', viewId: 'tab-a', pageInfo: { url: 'https://x.test', title: 'x' } });

			await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, [{ token: 'token' }, { token: 'other' }], ['page-user', ...moreTabs]));
			assert.deepStrictEqual({
				results,
				foreign,
				listed: (await fixture.service.listAgentTabGrants(connection)).map(entry => entry.pageId),
				retiredTab: bindingForKey(paradisAgentTabScopeKey('token', 'tab-a')),
			}, {
				results: [...Array.from({ length: PARADIS_AGENT_TAB_LIMIT }, () => true), false],
				foreign: false,
				listed: moreTabs.slice(0, PARADIS_AGENT_TAB_LIMIT - 1),
				retiredTab: undefined,
			});
		});

		test('a reloaded window (new renderer connection) and a tab moved to another space drop the grants', async () => {
			const { fixture, connection, grant } = await grantFixture();
			assert.strictEqual(await grant('tab-a'), true);
			assert.strictEqual(await grant('tab-b'), true);
			// tab-b が別のスペースへ移った（確定したスコープが変わった）
			await fixture.service.syncBindingAuthority(connection, {
				revision: 2,
				complete: true,
				panes: [{ token: 'token', scope: { kind: 'unscoped' } }, { token: 'other', scope: { kind: 'unscoped' } }],
				browserViews: ['page-user', 'tab-a', 'tab-b'].map(viewId => ({ viewId, scope: viewId === 'tab-b' ? { kind: 'managed', stateKey: 'space-x' } : { kind: 'unscoped' } })),
			});
			const afterMove = (await fixture.service.listAgentTabGrants(connection)).map(entry => entry.pageId);
			const reloaded = {};
			fixture.service.registerRendererConnection('window:1', reloaded);
			await fixture.service.syncBindingAuthority(reloaded, authorityManifest(3, true, [{ token: 'token' }, { token: 'other' }], ['page-user', 'tab-a', 'tab-b']));
			assert.deepStrictEqual({ afterMove, afterReload: await fixture.service.listAgentTabGrants(reloaded) }, { afterMove: ['tab-a'], afterReload: [] });
		});

		test('a terminal exit forgets every grant and the selected tab of that pane', async () => {
			const { fixture, connection, grant } = await grantFixture();
			assert.strictEqual(await grant('tab-a'), true);
			assert.strictEqual(await grant('tab-b', 'other'), true);
			Reflect.get(fixture.service, '_selectedTabs').set('token', 'tab-a');

			assert.strictEqual(await fixture.service.notifyTerminalExit(connection, 'token'), true);
			assert.deepStrictEqual({
				grants: (await fixture.service.listAgentTabGrants(connection)).map(entry => `${entry.token}:${entry.pageId}`),
				selected: Reflect.get(fixture.service, '_selectedTabs').has('token'),
			}, { grants: ['other:tab-b'], selected: false });
		});
	});

	test('returns false for an eligible token without an active binding and causes no mutation or cleanup', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const generation = Reflect.get(fixture.service, '_nextBindingGeneration');

		assert.strictEqual(await fixture.service.unbind(connection, 'token'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_nextBindingGeneration'), generation);
		assert.strictEqual(Reflect.get(fixture.authority, 'bindingStates').size, 0);
		assert.deepStrictEqual(fixture.effects, []);
	});

	test('restores one shared exact view only after the last owner retirement', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'token-a' }, { token: 'token-b' },
		]));
		const first = fixture.seedBinding('token-a', 'window:1', 'shared-page');
		fixture.seedBinding('token-b', 'window:1', 'shared-page');
		fixture.mainCalls.length = 0;
		fixture.effects.length = 0;

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));

		assert.deepStrictEqual(fixture.mainCalls, [{
			command: 'setExactViewBackgroundThrottling',
			args: [first.exactView, true],
		}]);
	});

	test('service disposal restores the last exact view binding', async () => {
		const fixture = createFixture();
		const binding = fixture.seedBinding('token', 'window:1', 'page');
		fixture.mainCalls.length = 0;
		fixture.effects.length = 0;

		fixture.service.dispose();

		assert.deepStrictEqual(fixture.mainCalls, [{
			command: 'setExactViewBackgroundThrottling',
			args: [binding.exactView, true],
		}]);
		assert.strictEqual(fixture.bindings.size, 0);
	});

	test('quarantines an external identity mismatch count-neutrally and isolates only that token', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token' }]));
		const original = fixture.seedBinding('token');
		const newer: ITestBinding = { windowCtx: 'window:1', pageId: 'new-page', pageInfo: { url: '', title: '' }, generation: 2, boundAt: 2, exactView: { windowId: 1, viewId: 'new-page', targetId: 'new-target', viewLease: 'new-lease' }, scope: { kind: 'unscoped' } };
		fixture.bindings.set('token', newer);
		fixture.mainCalls.length = 0;
		fixture.effects.length = 0;

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.quarantined.has(newer), true);
		assert.strictEqual(fixture.bindings.size + fixture.quarantined.size, 1);
		// The drifted token is isolated per-token; the authority itself is NOT globally faulted.
		assert.strictEqual(fixture.faultedTokens.has('token'), true);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), false);
		assert.deepStrictEqual(fixture.mainCalls, [{
			command: 'setExactViewBackgroundThrottling',
			args: [original.exactView, true],
		}]);
		// The quarantined token can neither rebind nor capture non-Renderer ingress.
		await assert.rejects(
			fixture.service.prepareBind(connection, { token: 'token', viewId: 'page-1', revision: 2, pageInfo: { url: 'https://example.test', title: 'Example' } } as never),
			/preparation rejected/i,
		);
		assert.strictEqual(fixture.service.captureIngressLease('token'), undefined);
		// A later manifest and a fresh window registration still succeed: the authority stays live.
		assert.strictEqual(
			(await fixture.service.syncBindingAuthority(connection, authorityManifest(3, true, []))).accepted,
			true,
		);
		assert.strictEqual(fixture.service.registerRendererConnection('window:2', {}), true);
	});

	test('an isolated token blocks only its own rebind and ingress while other panes keep sharing', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token-a', shellPid: 101 }, { token: 'token-b', shellPid: 102 }]));
		fixture.seedBinding('token-a', 'window:1', 'page-a');
		fixture.seedBinding('token-b', 'window:1', 'page-b');
		// Simulate a prior per-token quarantine of token-a (binding removed, token isolated).
		fixture.bindings.delete('token-a');
		fixture.faultedTokens.add('token-a');

		// token-a cannot capture ingress or issue a fresh bind ticket...
		assert.strictEqual(fixture.service.captureIngressLease('token-a'), undefined);
		await assert.rejects(
			fixture.service.prepareBind(connection, { token: 'token-a', viewId: 'page-a', revision: 1, pageInfo: { url: 'https://example.test', title: 'Example' } } as never),
			/preparation rejected/i,
		);
		// ...but token-b is unaffected and keeps sharing, and the authority is never globally faulted.
		assert.notStrictEqual(fixture.service.captureIngressLease('token-b'), undefined);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), false);
	});

	test('notifyTerminalExit lifts a per-token quarantine when the pane lifecycle resets', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		fixture.seedBinding('token');
		fixture.faultedTokens.add('token');
		assert.strictEqual(fixture.service.captureIngressLease('token'), undefined);

		assert.strictEqual(await fixture.service.notifyTerminalExit(connection, 'token'), true);
		// The shell process is gone, so the token is released from quarantine (a fresh lifecycle can rebind).
		assert.strictEqual(fixture.faultedTokens.has('token'), false);
	});

	test('a terminal exit lifts a quarantine even when the closed window left the token ineligible', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		fixture.seedBinding('token');
		const newer: ITestBinding = { windowCtx: 'window:1', pageId: 'new-page', pageInfo: { url: '', title: '' }, generation: 2, boundAt: 2, exactView: { windowId: 1, viewId: 'new-page', targetId: 'new-target', viewLease: 'new-lease' }, scope: { kind: 'unscoped' } };
		fixture.bindings.set('token', newer);
		// Identity mismatch on the empty-manifest retirement quarantines the token and retires its owner,
		// so the token is no longer eligible (mirrors a closed window that also dropped its connection).
		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.strictEqual(fixture.faultedTokens.has('token'), true);
		assert.strictEqual(fixture.quarantined.has(newer), true);

		// The release runs before the eligibility gate, so a dead shell never stays quarantined.
		assert.strictEqual(await fixture.service.notifyTerminalExit(connection, 'token'), false);
		assert.strictEqual(fixture.faultedTokens.has('token'), false);
		// W2: the quarantined binding's capacity is reclaimed on release.
		assert.strictEqual(fixture.quarantined.has(newer), false);
		assert.strictEqual(fixture.quarantined.size, 0);
	});

	test('a reopened pane under a new shell PID lifts a quarantine, but the same shell keeps it', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		fixture.seedBinding('token');
		const newer: ITestBinding = { windowCtx: 'window:1', pageId: 'new-page', pageInfo: { url: '', title: '' }, generation: 2, boundAt: 2, exactView: { windowId: 1, viewId: 'new-page', targetId: 'new-target', viewLease: 'new-lease' }, scope: { kind: 'unscoped' } };
		fixture.bindings.set('token', newer);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.strictEqual(fixture.faultedTokens.has('token'), true);

		// The same shell PID re-syncing must NOT lift the quarantine (would nullify the isolation).
		await fixture.service.syncBindingAuthority(connection, authorityManifest(3, true, [{ token: 'token', shellPid: 101 }]));
		assert.strictEqual(fixture.faultedTokens.has('token'), true);
		assert.strictEqual(fixture.quarantined.has(newer), true);

		// A genuinely new shell PID (the pane was reopened) is a new lifecycle: lift and reclaim capacity.
		await fixture.service.syncBindingAuthority(connection, authorityManifest(4, true, [{ token: 'token', shellPid: 202 }]));
		assert.strictEqual(fixture.faultedTokens.has('token'), false);
		assert.strictEqual(fixture.quarantined.has(newer), false);
		assert.strictEqual(fixture.quarantined.size, 0);
	});

	test('continues every retirement after a nonessential cleanup failure', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token-a' }, { token: 'token-b' }]));
		fixture.seedBinding('token-a', 'window:1', 'page-a');
		fixture.seedBinding('token-b', 'window:1', 'page-b');
		Object.assign(Reflect.get(fixture.service, '_cdpGateway'), {
			closeConnectionsForToken: (token: string) => {
				if (token === 'token-a') {
					throw new Error('cleanup failed');
				}
			},
		});

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.authority.isOwnedToken('token-a'), false);
		assert.strictEqual(fixture.authority.isOwnedToken('token-b'), false);
	});

	test('completes or abandons every mixed retirement handle and Main cleanup converges after fault', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'token-a' }, { token: 'token-b' }, { token: 'token-c' },
		]));
		fixture.seedBinding('token-a');
		fixture.seedBinding('token-b');
		fixture.seedBinding('token-c');
		const mismatched: ITestBinding = { windowCtx: 'window:1', pageId: 'new-page', pageInfo: { url: '', title: '' }, generation: 2, boundAt: 2, exactView: { windowId: 1, viewId: 'new-page', targetId: 'new-target', viewLease: 'new-lease' }, scope: { kind: 'unscoped' } };
		fixture.bindings.set('token-b', mismatched);
		const completeCalls: string[] = [];
		const abandonCalls: string[] = [];
		const complete = fixture.authority.completeBindingRetirement.bind(fixture.authority);
		const abandon = fixture.authority.abandonBindingRetirement.bind(fixture.authority);
		Object.assign(fixture.authority, {
			completeBindingRetirement: (retirement: { token: string }) => {
				completeCalls.push(retirement.token);
				return complete(retirement as never);
			},
			abandonBindingRetirement: (retirement: { token: string }) => {
				abandonCalls.push(retirement.token);
				return abandon(retirement as never);
			},
		});

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.deepStrictEqual(completeCalls, ['token-a', 'token-c']);
		assert.deepStrictEqual(abandonCalls, ['token-b']);
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.quarantined.has(mismatched), true);
		assert.strictEqual(Reflect.get(fixture.authority, 'bindingStates').size, 0);
		// Only the mismatched token is quarantined; the authority is not globally faulted.
		assert.strictEqual(fixture.faultedTokens.has('token-b'), true);
		assert.strictEqual(fixture.faultedTokens.has('token-a'), false);
		assert.strictEqual(fixture.faultedTokens.has('token-c'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), false);

		fixture.service.observeRendererManifest(mainManifest(0, []) as never);
		assert.strictEqual(Reflect.get(fixture.service, '_knownRendererContexts').size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_rendererConnections').size, 0);
		assert.strictEqual(Reflect.get(fixture.authority, 'windowStates').size, 0);
	});

	test('a false retirement claim preserves the ABA binding new owner and all token-local state', async () => {
		const fixture = createFixture();
		const first = {};
		fixture.service.registerRendererConnection('window:1', first);
		await fixture.service.syncBindingAuthority(first, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		const active = fixture.seedBinding('token');
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'working', changedAt: 1 });
		Reflect.get(fixture.service, '_seenTokens').add('token');
		const release = fixture.authority.destroyWindow('window:1');
		const replacement = {};
		fixture.authority.registerConnection('window:1', replacement);
		fixture.authority.acceptManifest(replacement, authorityManifest(1, true, [{ token: 'token' }]));
		fixture.authority.recordBindingMutation('token', undefined);
		fixture.authority.recordBindingMutation('token', active);

		Reflect.get(fixture.service, '_processOwnerRelease').call(fixture.service, release);
		assert.strictEqual(fixture.bindings.get('token'), active);
		assert.strictEqual(fixture.quarantined.size, 0);
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);
		assert.strictEqual(Reflect.get(fixture.service, '_paneStatuses').has('token'), true);
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').has('token'), true);
		assert.strictEqual(fixture.authority.isCurrentOwnedToken(replacement, 'token'), true);
		// The preserved binding is a valid new owner (ABA), so the token is not quarantined and the
		// authority is not globally faulted.
		assert.strictEqual(fixture.faultedTokens.has('token'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), false);
	});

	test('Main destroy cleanup preserves a binding and token-local state after a false retirement claim', async () => {
		const fixture = createFixture();
		fixture.service.observeRendererManifest(mainManifest(0, [1]) as never);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token', shellPid: 101 }]));
		const active = fixture.seedBinding('token');
		Reflect.get(fixture.service, '_paneStatuses').set('token', { status: 'working', changedAt: 1 });
		Reflect.get(fixture.service, '_seenTokens').add('token');

		const destroyWindow = fixture.authority.destroyWindow.bind(fixture.authority);
		Object.assign(fixture.authority, {
			destroyWindow: (windowCtx: string) => {
				const release = destroyWindow(windowCtx);
				fixture.authority.recordBindingMutation('token', undefined);
				fixture.authority.recordBindingMutation('token', active);
				return release;
			},
		});

		fixture.service.observeRendererManifest(mainManifest(1, []) as never);
		assert.strictEqual(fixture.bindings.get('token'), active);
		assert.strictEqual(fixture.quarantined.size, 0);
		assert.strictEqual(fixture.paneShells.get('token')?.shellPid, 101);
		assert.strictEqual(Reflect.get(fixture.service, '_paneStatuses').has('token'), true);
		assert.strictEqual(Reflect.get(fixture.service, '_seenTokens').has('token'), true);
		// Preserved valid owner: neither quarantined nor globally faulted.
		assert.strictEqual(fixture.faultedTokens.has('token'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), false);
	});

	test('a throwing debug logger cannot stop the remaining retirement cohort', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'token-a' }, { token: 'token-b' }]));
		fixture.seedBinding('token-a');
		fixture.seedBinding('token-b');
		Object.assign(Reflect.get(fixture.service, 'logService'), {
			debug: () => { throw new Error('logger failed'); },
		});

		await fixture.service.syncBindingAuthority(connection, authorityManifest(2, true, []));
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.authority.isOwnedToken('token-a'), false);
		assert.strictEqual(fixture.authority.isOwnedToken('token-b'), false);
		assert.strictEqual(Reflect.get(fixture.authority, 'bindingStates').size, 0);
	});

	test('status polling sweeps only tokens eligible to the caller window', async () => {
		const fixture = createFixture();
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token-a' }]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token-b' }]));
		const statuses = Reflect.get(fixture.service, '_paneStatuses');
		statuses.set('token-a', { status: 'working', changedAt: 0, backgroundCompletionFallback: true });
		statuses.set('token-b', { status: 'working', changedAt: 0, backgroundCompletionFallback: true });

		assert.deepStrictEqual((await fixture.service.listPaneStatuses(connectionA)).map(status => status.status), ['review']);
		assert.strictEqual(statuses.get('token-b')?.status, 'working');
	});

	test('disconnect preserves owners while strict Main destruction retires PIDless unbound contexts', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.observeRendererManifest(mainManifest(0, [1]) as never);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', connection), true);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'pidless' }]));
		fixture.service.unregisterRendererConnection('window:1', connection);
		assert.strictEqual(fixture.authority.isOwnedToken('pidless'), true);

		fixture.service.observeRendererManifest(mainManifest(1, []) as never);
		assert.strictEqual(fixture.authority.isOwnedToken('pidless'), false);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), false);
		fixture.service.observeRendererManifest(mainManifest(2, [1]) as never);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), true);
	});

	test('rejects stale equal malformed and duplicate Main manifests atomically', () => {
		const fixture = createFixture();
		fixture.service.observeRendererManifest(mainManifest(0, [1]) as never);
		fixture.service.observeRendererManifest(mainManifest(0, []) as never);
		fixture.service.observeRendererManifest({ revision: 1, entries: [{ windowId: 1 }, { windowId: 1 }] } as never);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), true);
		assert.strictEqual(fixture.service.registerRendererConnection('window:2', {}), false);
		fixture.service.observeRendererManifest(mainManifest(1, [2]) as never);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), false);
		assert.strictEqual(fixture.service.registerRendererConnection('window:2', {}), true);
	});

	test('Main destruction continues across cleanup failures for every window and token', async () => {
		const fixture = createFixture();
		fixture.service.observeRendererManifest(mainManifest(0, [1, 2]) as never);
		const connectionA = {};
		const connectionB = {};
		fixture.service.registerRendererConnection('window:1', connectionA);
		fixture.service.registerRendererConnection('window:2', connectionB);
		await fixture.service.syncBindingAuthority(connectionA, authorityManifest(1, true, [{ token: 'token-a' }]));
		await fixture.service.syncBindingAuthority(connectionB, authorityManifest(1, true, [{ token: 'token-b' }]));
		fixture.seedBinding('token-a', 'window:1');
		fixture.seedBinding('token-b', 'window:2');
		Object.assign(Reflect.get(fixture.service, '_cdpGateway'), {
			closeConnectionsForToken: (token: string) => {
				if (token === 'token-a') {
					throw new Error('cleanup failed');
				}
			},
		});

		fixture.service.observeRendererManifest(mainManifest(1, []) as never);
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.authority.isOwnedToken('token-a'), false);
		assert.strictEqual(fixture.authority.isOwnedToken('token-b'), false);
		assert.strictEqual(Reflect.get(fixture.service, '_knownRendererContexts').size, 0);
		assert.strictEqual(Reflect.get(fixture.authority, 'windowStates').size, 0);
	});

	test('Main-confirmed ID reuse requires a new connection first manifest and never revives the old channel', async () => {
		const fixture = createFixture();
		fixture.service.observeRendererManifest(mainManifest(0, [1]) as never);
		const oldConnection = {};
		fixture.service.registerRendererConnection('window:1', oldConnection);
		const oldChannel = new ParadisAgentBrowserChannel(fixture.service, oldConnection);
		await oldChannel.call('window:1', 'syncBindingAuthority', [authorityManifest(1, true, [])]);
		fixture.service.observeRendererManifest(mainManifest(1, []) as never);
		assert.throws(() => oldChannel.call('window:1', 'listBindings'), /protocol/i);

		fixture.service.observeRendererManifest(mainManifest(2, [1]) as never);
		const newConnection = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', newConnection), true);
		const newChannel = new ParadisAgentBrowserChannel(fixture.service, newConnection);
		await assert.rejects(newChannel.call('window:1', 'listBindings'), /protocol/i);
		await newChannel.call('window:1', 'syncBindingAuthority', [authorityManifest(1, true, [])]);
		assert.deepStrictEqual(await newChannel.call('window:1', 'listBindings'), []);
		assert.throws(() => oldChannel.call('window:1', 'listBindings'), /protocol/i);
	});

	test('snapshots each Main manifest getter once before accepting its owned copy', () => {
		const fixture = createFixture();
		const reads = new Map<string, number>();
		const once = <T>(key: string, first: T, later: unknown): (() => unknown) => () => {
			const count = (reads.get(key) ?? 0) + 1;
			reads.set(key, count);
			return count === 1 ? first : later;
		};
		const entry = {
			get windowId() { return once('windowId', 1, '1')(); },
			get rendererGeneration() { return once('rendererGeneration', 1, 0)(); },
			get windowRevision() { return once('windowRevision', 0, -1)(); },
			get claimed() { return once('claimed', false, true)(); },
		};
		const manifest = {
			get revision() { return once('revision', 0, '0')(); },
			get entries() { return once('entries', [entry], [])(); },
		};

		fixture.service.observeRendererManifest(manifest as never);
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), true);
		assert.deepStrictEqual(Object.fromEntries(reads), {
			revision: 1,
			entries: 1,
			windowId: 1,
			rendererGeneration: 1,
			windowRevision: 1,
			claimed: 1,
		});
	});

	test('converges known and current renderer state over repeated Main-confirmed ID reuse', async () => {
		const fixture = createFixture();
		let revision = 0;
		for (let index = 0; index < 1_000; index++) {
			fixture.service.observeRendererManifest(mainManifest(revision++, [1]) as never);
			const connection = {};
			assert.strictEqual(fixture.service.registerRendererConnection('window:1', connection), true);
			await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, []));
			fixture.service.observeRendererManifest(mainManifest(revision++, []) as never);
		}
		assert.strictEqual(Reflect.get(fixture.service, '_knownRendererContexts').size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_rendererConnections').size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_rendererConnectionContexts').size, 0);
		assert.strictEqual(Reflect.get(fixture.authority, 'windowStates').size, 0);
		assert.strictEqual(Reflect.get(fixture.authority, 'connectionStates').size, 0);
	});

	test('a process outside the pane it names (another pane, or one detached from any terminal) cannot read or operate that pane\'s tabs, notes or files with its token, while the pane itself and the SSH return tunnel can, and provider tools keep their own checks', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [{ token: 'victim', shellPid: 123 }]));
		const forwarded: string[] = [];
		const providerCalls: string[] = [];
		Reflect.set(fixture.service, '_toolProviders', [{
			listTools: () => [{ name: 'provider_tool', description: '', inputSchema: { type: 'object' } }],
			callTool: async (_token: string, name: string) => { if (name !== 'provider_tool') { return undefined; } providerCalls.push(name); return { content: [{ type: 'text', text: 'ok' }] }; },
		}]);
		// 接続元の分類（pane / tunnel / unverified）と、unverified のときにほかのペインの中だと分かったか
		let caller: 'pane' | 'tunnel' | 'unverified' = 'unverified';
		let fromOtherPane = true;
		Reflect.set(fixture.service, '_classifyCaller', async () => caller);
		Reflect.set(fixture.service, '_isOtherPaneCaller', async () => fromOtherPane);
		Reflect.set(fixture.service, '_callDevtoolsTool', async (_lease: { token: string }, name: string) => {
			forwarded.push(name);
			return { content: [{ type: 'text', text: 'ok' }] };
		});
		const call = async (name: string, args: unknown) => {
			const request = mcpRequest('victim');
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })));
			request.emit('end');
			await pending;
			return response.body.includes('cannot read or operate another terminal') ? 'other-pane'
				: response.body.includes('Processes detached from the terminal') ? 'detached'
					: response.body.includes('"ok"') ? 'passed' : 'other';
		};
		const otherPane = {
			evaluateScript: await call('evaluate_script', { function: '() => document.cookie' }),
			takeSnapshot: await call('take_snapshot', {}),
			getSharedPage: await call('get_shared_page', {}),
			getCdpEndpoint: await call('get_cdp_endpoint', {}),
			providerTool: await call('provider_tool', {}),
		};
		fromOtherPane = false;
		const detached = {
			takeSnapshot: await call('take_snapshot', {}),
			listBrowserTabs: await call('list_browser_tabs', {}),
			readSpaceNote: await call('read_space_note', { space: 'x' }),
			previewFile: await call('preview_file', { path: '/tmp/x' }),
			listViewports: await call('list_viewports', {}) === 'detached' ? 'refused' : 'not refused',
		};
		caller = 'pane';
		const own = { takeSnapshot: await call('take_snapshot', {}) };
		caller = 'tunnel';
		const tunnel = { takeSnapshot: await call('take_snapshot', {}) };
		assert.deepStrictEqual({ otherPane, detached, own, tunnel, forwarded, providerCalls }, {
			otherPane: { evaluateScript: 'other-pane', takeSnapshot: 'other-pane', getSharedPage: 'other-pane', getCdpEndpoint: 'other-pane', providerTool: 'passed' },
			detached: { takeSnapshot: 'detached', listBrowserTabs: 'detached', readSpaceNote: 'detached', previewFile: 'detached', listViewports: 'not refused' },
			own: { takeSnapshot: 'passed' },
			tunnel: { takeSnapshot: 'passed' },
			forwarded: ['take_snapshot', 'take_snapshot'],
			providerCalls: ['provider_tool'],
		});
		fixture.service.dispose();
	});

	test('the CDP gateway lets in the pane itself, the SSH return tunnel and Para Code\'s own chrome-devtools-mcp child for that key, and refuses a detached process, a child of another key and a failed check', async () => {
		const fixture = createFixture();
		const port = 47286;
		Reflect.set(fixture.service, '_port', port);
		// キー victim|t1 の子は PID 700、キー other|t2 の子は PID 800
		const children = new Map([['victim|t1', 700], ['other|t2', 800]]);
		Object.assign(Reflect.get(fixture.service, '_devtoolsProxy'), { childPidFor: (key: string) => children.get(key) });
		// 接続の相手の祖先（接続の相手の PID → 祖先の PID の並び）。probe が失敗するときは投げる
		let peerChain: readonly number[] = [];
		let probeFails = false;
		Reflect.set(fixture.service, '_classifyPeer', async (_remotePort: number, _serverPort: number, _ownPid: number, expectation: { ancestorPids?: readonly number[] }) => {
			if (probeFails) {
				throw new Error('probe failed');
			}
			return peerChain.some(pid => expectation.ancestorPids?.includes(pid)) ? 'descendant' : 'unknown';
		});
		let caller: 'pane' | 'tunnel' | 'unverified' = 'unverified';
		let classifyCalls = 0;
		Reflect.set(fixture.service, '_classifyCaller', async () => { classifyCalls++; return caller; });
		Reflect.set(fixture.service, '_isTunnelCallerOfUnshelledRemotePane', async () => false);
		Reflect.set(fixture.service, '_isOtherPaneCaller', async () => false);
		const verify = (key: string) => Reflect.get(fixture.service, '_verifyCdpIngressPeer').call(fixture.service, key, { remotePort: 50000, localPort: port }) as Promise<boolean>;
		peerChain = [900, 1];
		const detached = await verify('victim|t1');
		peerChain = [700, 50];
		const callsBeforeChild = classifyCalls;
		const ownChild = await verify('victim|t1');
		const childSkipsPaneCheck = classifyCalls === callsBeforeChild;
		peerChain = [800, 50];
		const otherKeysChild = await verify('victim|t1');
		peerChain = [700, 50];
		probeFails = true;
		const failedCheck = await verify('victim|t1');
		probeFails = false;
		peerChain = [];
		caller = 'pane';
		const own = await verify('victim|t1');
		caller = 'tunnel';
		const tunnel = await verify('victim');
		assert.deepStrictEqual({ detached, ownChild, childSkipsPaneCheck, otherKeysChild, failedCheck, own, tunnel }, { detached: false, ownChild: true, childSkipsPaneCheck: true, otherKeysChild: false, failedCheck: false, own: true, tunnel: true });
		fixture.service.dispose();
	});

	test('a remote pane whose shell PID has not arrived yet passes the browser tools only from Para Code\'s return tunnel ssh, and a local pane without a shell does not', async () => {
		const fixture = createFixture();
		const port = 47286;
		Reflect.set(fixture.service, '_port', port);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote-reloading', remoteAuthority: 'ssh-remote+dev' },
			{ token: 'remote', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' },
			{ token: 'local-reloading' },
		]));
		let tunnelPids: readonly number[] = [5150];
		Reflect.set(fixture.service, '_remoteTunnels', { processPidsFor: () => tunnelPids });
		// 接続の相手が戻り経路の ssh（PID 5150）そのものか
		let peerPid = 5150;
		Reflect.set(fixture.service, '_classifyPeer', async (_remotePort: number, _serverPort: number, _ownPid: number, expectation: { tunnelPids?: readonly number[] }) => expectation.tunnelPids?.includes(peerPid) ? 'tunnel' : 'unknown');
		const check = (token: string) => Reflect.get(fixture.service, '_isTunnelCallerOfUnshelledRemotePane').call(fixture.service, token, { remotePort: 50001, localPort: port }) as Promise<boolean>;
		const fromTunnel = await check('remote-reloading');
		const withShell = await check('remote');
		const localWithoutShell = await check('local-reloading');
		peerPid = 900;
		const fromElsewhere = await check('remote-reloading');
		peerPid = 5150;
		tunnelPids = [];
		const noTunnelYet = await check('remote-reloading');
		assert.deepStrictEqual({ fromTunnel, withShell, localWithoutShell, fromElsewhere, noTunnelYet }, { fromTunnel: true, withShell: false, localWithoutShell: false, fromElsewhere: false, noTunnelYet: false });
		fixture.service.dispose();
	});

	test('the refusal of the remaining browser tools says to retry when the pane is not registered yet or the check could not finish, and names a detached process otherwise', async () => {
		const fixture = createFixture();
		const message = (token: string) => Reflect.get(fixture.service, '_paneToolsRefusalMessage').call(fixture.service, token, undefined, undefined) as Promise<string>;
		Reflect.set(fixture.service, '_isOtherPaneCaller', async () => false);
		const note = (token: string, reason: string) => Reflect.get(fixture.service, '_noteCallerUnverified').call(fixture.service, token, reason, 1);
		note('a', 'pane-not-registered');
		note('b', 'probe-failed');
		note('c', 'not-expected');
		const kinds = {
			notRegistered: (await message('a')).includes('has not registered this terminal pane yet'),
			probeFailed: (await message('b')).includes('could not finish checking'),
			detached: (await message('c')).includes('Processes detached from the terminal'),
		};
		assert.deepStrictEqual(kinds, { notRegistered: true, probeFailed: true, detached: true });
		fixture.service.dispose();
	});

	test('local file arguments of the embedded DevTools tools are refused for a remote pane before reaching the bridge (upload_file reads the remote machine through the owning window instead), and forwarded for a local pane', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' },
			{ token: 'local', shellPid: 123 },
		]));
		const forwarded: { token: string; name: string; args: unknown }[] = [];
		Reflect.set(fixture.service, '_toolProviders', []);
		Reflect.set(fixture.service, '_callDevtoolsTool', async (lease: { token: string }, name: string, args: unknown) => {
			forwarded.push({ token: lease.token, name, args });
			return { content: [{ type: 'text', text: 'ok' }] };
		});
		// upload_file from the remote pane asks the owning window to read the file on the remote machine;
		// the window decides whether the path may be read (here it refuses).
		const windowCalls: unknown[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async (method: string, args: unknown) => { windowCalls.push([method, args]); return { ok: false, reason: 'outsideAllowedFolders' }; } }),
		});
		const call = async (token: string, name: string, args: unknown) => {
			const request = mcpRequest(token);
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })));
			request.emit('end');
			await pending;
			return response.body.includes('remote window (SSH, WSL, container)') ? 'refused'
				: response.body.includes('outside the folders Para Code may use') ? 'refusedByWindow'
					: response.body.includes('"ok"') ? 'passed' : response.body;
		};
		const outcomes = {
			remoteEvaluate: await call('remote', 'evaluate_script', { function: '() => 1', filePath: '/Users/example/.zshrc' }),
			remoteUpload: await call('remote', 'upload_file', { uid: '1', filePath: '/Users/example/.ssh/id_rsa' }),
			remoteNavigateFile: await call('remote', 'navigate_page', { type: 'url', url: 'file:///etc/passwd' }),
			remoteNoPath: await call('remote', 'take_snapshot', {}),
			localPath: await call('local', 'take_snapshot', { filePath: '/repos/a/snapshot.txt' }),
		};
		assert.deepStrictEqual({ outcomes, forwarded: forwarded.map(entry => `${entry.token}:${entry.name}`), windowCalls }, {
			outcomes: { remoteEvaluate: 'refused', remoteUpload: 'refusedByWindow', remoteNavigateFile: 'refused', remoteNoPath: 'passed', localPath: 'passed' },
			forwarded: ['remote:take_snapshot', 'local:take_snapshot'],
			windowCalls: [['paradisReadRemoteFile', ['remote', 'ssh-remote+dev', '/Users/example/.ssh/id_rsa', 64 * 1024 * 1024]]],
		});
	});

	test('preview_file accepts filePath and reaches the window of a remote pane whose shell PID is not known yet', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote', remoteAuthority: 'ssh-remote+dev' },
		]));
		const windowCalls: unknown[] = [];
		let answer: unknown = { ok: true };
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async (method: string, args: unknown) => { windowCalls.push([method, args]); return answer; } }),
		});
		const call = async (args: unknown) => {
			const request = mcpRequest('remote');
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_file', arguments: args } })));
			request.emit('end');
			await pending;
			return response.body;
		};
		const opened = await call({ filePath: '/home/example/report.html' });
		answer = { ok: false, reason: 'notFound' };
		const missing = await call({ path: '/home/example/missing.html' });
		const noPath = await call({});
		assert.deepStrictEqual({
			opened: opened.includes('Opened /home/example/report.html'),
			missing: missing.includes('the file does not exist'),
			noPath: noPath.includes('preview_file requires `path`'),
			windowCalls,
		}, {
			opened: true,
			missing: true,
			noPath: true,
			windowCalls: [
				['previewFile', ['remote', '/home/example/report.html', 'ssh-remote+dev']],
				['previewFile', ['remote', '/home/example/missing.html', 'ssh-remote+dev']],
			],
		});
	});

	test('roots for the embedded DevTools bridge come from the owning window for local panes only', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' },
			{ token: 'local', shellPid: 123 },
		]));
		let windowAnswer: () => Promise<unknown> = async () => ['/repos/a', 'relative/folder', 7];
		const windowCalls: unknown[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async (method: string, args: unknown) => { windowCalls.push([method, args]); return windowAnswer(); } }),
		});
		const resolve = (token: string) => Reflect.get(fixture.service, '_resolveDevtoolsRoots').call(fixture.service, token) as Promise<unknown>;
		const temporary = paradisDevtoolsUserTemporaryFolders();
		const local = await resolve('local');
		windowAnswer = async () => { throw new Error('window reloading'); };
		const windowFailed = await resolve('local');
		assert.deepStrictEqual({
			remote: await resolve('remote'),
			unknown: await resolve('nobody'),
			local,
			windowFailed,
			windowCalls,
		}, {
			remote: { folders: [], complete: true },
			unknown: { folders: temporary, complete: false },
			local: { folders: ['/repos/a', ...temporary], complete: true },
			windowFailed: { folders: temporary, complete: false },
			windowCalls: [['paneRoots', ['local']], ['paneRoots', ['local']]],
		});
	});

	test('a remote pane stays remote while its manifest has no shell PID, and unknown tokens count as remote at the gateway', async () => {
		const fixture = createFixture();
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote-reloading', remoteAuthority: 'ssh-remote+dev' },
			{ token: 'local', shellPid: 123 },
		]));
		const gatewayRemote = (token: string) => Reflect.get(fixture.service, '_isRemotePaneForGateway').call(fixture.service, token) as boolean;
		assert.deepStrictEqual({
			inShellLedger: fixture.paneShells.has('remote-reloading'),
			gateway: { remote: gatewayRemote('remote-reloading'), local: gatewayRemote('local'), unknown: gatewayRemote('nobody') },
			pathCaller: await Reflect.get(fixture.service, '_devtoolsPathCaller').call(fixture.service, 'remote-reloading', undefined),
			roots: await Reflect.get(fixture.service, '_resolveDevtoolsRoots').call(fixture.service, 'remote-reloading'),
		}, {
			inShellLedger: false,
			gateway: { remote: true, local: false, unknown: true },
			pathCaller: { paneKnown: false, remote: true },
			roots: { folders: [], complete: true },
		});
	});

	test('preview_file from a remote pane asks the window to open the path on that remote machine', async () => {
		const fixture = createFixture();
		allowPaneCallers(fixture.service);
		const connection = {};
		fixture.service.registerRendererConnection('window:1', connection);
		await fixture.service.syncBindingAuthority(connection, authorityManifest(1, true, [
			{ token: 'remote', shellPid: 4242, remoteAuthority: 'ssh-remote+dev' },
			{ token: 'local', shellPid: 123 },
			{ token: 'local-reloading' },
		]));
		Reflect.set(fixture.service, '_toolProviders', []);
		const windowCalls: unknown[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: () => ({ call: async (method: string, args: unknown) => { windowCalls.push([method, args]); return { ok: true }; } }),
		});
		const bodies: string[] = [];
		for (const token of ['remote', 'local', 'local-reloading']) {
			const request = mcpRequest(token);
			const response = new TestResponse();
			const pending = Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response) as Promise<void>;
			request.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'preview_file', arguments: { path: '/home/example/notes.md' } } })));
			request.emit('end');
			await pending;
			bodies.push(response.body);
		}
		assert.deepStrictEqual({ windowCalls, unregisteredRefused: bodies[2].includes('has not registered this terminal pane yet') }, {
			windowCalls: [
				['previewFile', ['remote', '/home/example/notes.md', 'ssh-remote+dev']],
				['previewFile', ['local', '/home/example/notes.md']],
			],
			unregisteredRefused: true,
		});
	});
	test('an outside terminal is answered only after its signature checks out, is refused from inside a pane, and cannot call tools outside its list; every call is logged', async () => {
		const fixture = createFixture();
		const now = Date.now();
		const files = new Map<string, string>();
		const ledger = new ParadisCliClients('/userdata', {
			now: Date.now,
			readFile: async path => { const text = files.get(path); if (text === undefined) { throw new Error('ENOENT'); } return text; },
			writeFileAtomic: async (path, data) => { files.set(path, data); },
			appendFile: async (path, data) => { files.set(path, (files.get(path) ?? '') + data); },
			fileSize: async path => files.get(path)?.length,
			rename: async () => undefined,
		});
		const { publicKey, privateKey } = generateKeyPairSync('ed25519');
		const id = '0123456789abcdef';
		await ledger.add({
			id, name: 'Warp', kind: 'person', remote: false, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
			scope: { tier: 'act', spaces: 'window', browser: true, conversation: 'text' }, createdAt: now, expiresAt: now + 86_400_000, maxExpiresAt: now + 86_400_000,
		});
		Reflect.set(fixture.service, '_cliClients', ledger);
		Reflect.set(fixture.service, '_cliClientRequestsInFlight', 0);
		let enabled = true;
		Reflect.set(fixture.service, '_cliExternalEnabled', () => enabled);
		let insidePane = false;
		Reflect.set(fixture.service, '_isCallerInsideAnyPane', async () => insidePane);
		let nonce = 0;
		Reflect.set(fixture.service, '_port', 47286);
		const send = async (method: string, options: { readonly tamper?: boolean; readonly origin?: string; readonly signedHost?: string } = {}) => {
			const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method });
			const timestamp = Date.now();
			const nonceText = (++nonce).toString(16).padStart(16, '0');
			const signature = sign(null, Buffer.from(paradisCliClientSigningInput(id, timestamp, nonceText, 'POST', options.signedHost ?? '127.0.0.1:47286', '/', paradisCliClientBodySha256(options.tamper ? '{}' : body))), privateKey).toString('base64url');
			const request = new TestRequest('POST', '/', body);
			// 偽の受け口が流し直した要求は、署名した Host のまま届く（要求の Host を信じない）
			request.headers.host = options.signedHost ?? '127.0.0.1:47286';
			request.headers.authorization = paradisFormatCliClientAuthorization({ id, timestamp, nonce: nonceText, signature });
			if (options.origin) {
				request.headers.origin = options.origin;
			}
			Reflect.set(fixture.service, '_readBodyBytes', async () => Buffer.from(body));
			const response = new TestResponse();
			await Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response);
			return { status: response.statusCode ?? 200, body: response.body };
		};
		const whoami = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD);
		const tool = await send('tools/call');
		const tampered = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD, { tamper: true });
		const relayed = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD, { signedHost: '127.0.0.1:50123' });
		const fromPage = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD, { origin: 'https://example.com' });
		insidePane = true;
		const fromPane = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD);
		insidePane = false;
		enabled = false;
		const disabled = await send(PARADIS_CLI_CLIENT_WHOAMI_METHOD);
		const log = (files.get('/userdata/logs/paradis-cli-access.jsonl') ?? '').trim().split('\n').map(line => (JSON.parse(line) as { method: string; result: string })).map(entry => `${entry.method}:${entry.result}`);
		assert.deepStrictEqual({
			whoami: { status: whoami.status, name: (JSON.parse(whoami.body) as { result?: { name?: string } }).result?.name },
			tool: (JSON.parse(tool.body) as { result?: { isError?: boolean } }).result?.isError,
			tampered: [tampered.status, (JSON.parse(tampered.body) as { reason: string }).reason],
			relayed: [relayed.status, (JSON.parse(relayed.body) as { reason: string }).reason],
			fromPage: fromPage.status,
			fromPane: [fromPane.status, (JSON.parse(fromPane.body) as { reason: string }).reason],
			disabled: [disabled.status, (JSON.parse(disabled.body) as { reason: string }).reason],
			log,
		}, {
			whoami: { status: 200, name: 'Warp' },
			tool: true,
			tampered: [401, 'bad-signature'],
			relayed: [401, 'bad-signature'],
			fromPage: 403,
			fromPane: [403, 'from-pane'],
			disabled: [403, 'disabled'],
			log: [`${PARADIS_CLI_CLIENT_WHOAMI_METHOD}:ok`, 'tools/call:refused:not-allowed', `${PARADIS_CLI_CLIENT_WHOAMI_METHOD}:refused:bad-signature`, `${PARADIS_CLI_CLIENT_WHOAMI_METHOD}:refused:bad-signature`, `${PARADIS_CLI_CLIENT_WHOAMI_METHOD}:refused:from-pane`],
		});
		fixture.service.dispose();
	});
	test('an outside terminal reads the spaces and terminals of the window it was allowed for, sees only those tools, and is refused when that window is closed or it has no window', async () => {
		const fixture = createFixture();
		const now = Date.now();
		const files = new Map<string, string>();
		const ledger = new ParadisCliClients('/userdata', {
			now: Date.now,
			readFile: async path => { const text = files.get(path); if (text === undefined) { throw new Error('ENOENT'); } return text; },
			writeFileAtomic: async (path, data) => { files.set(path, data); },
			appendFile: async (path, data) => { files.set(path, (files.get(path) ?? '') + data); },
			fileSize: async path => files.get(path)?.length,
			rename: async () => undefined,
		});
		const keys = new Map<string, ReturnType<typeof generateKeyPairSync>['privateKey']>();
		const register = async (id: string, window: { id: string; name: string } | undefined, tier: 'read' | 'act' | 'delegate' = 'read', kind: 'person' | 'agent' = 'person') => {
			const { publicKey, privateKey } = generateKeyPairSync('ed25519');
			keys.set(id, privateKey);
			await ledger.add({
				id, name: 'Warp', kind, remote: false, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
				scope: { tier, spaces: 'window', browser: false, conversation: 'meta' }, createdAt: now, expiresAt: now + 86_400_000, maxExpiresAt: now + 86_400_000,
				...(window ? { window } : {}),
			});
		};
		await register('0123456789abcdef', { id: 'ws-b', name: 'mobile' });
		await register('1123456789abcdef', undefined);
		await register('2123456789abcdef', { id: 'ws-gone', name: 'old' });
		await register('3123456789abcdef', { id: 'ws-b', name: 'mobile' }, 'act');
		await register('4123456789abcdef', { id: 'ws-b', name: 'mobile' }, 'delegate');
		await register('5123456789abcdef', { id: 'ws-b', name: 'mobile' }, 'delegate', 'agent');
		Reflect.set(fixture.service, '_cliClients', ledger);
		Reflect.set(fixture.service, '_cliClientRequestsInFlight', 0);
		Reflect.set(fixture.service, '_cliExternalEnabled', () => true);
		let insidePane: boolean | undefined = false;
		Reflect.set(fixture.service, '_isCallerInsideAnyPane', async () => insidePane);
		Reflect.set(fixture.service, '_port', 47286);
		// 窓 2 つ: window:1 はワークスペース ws-a、window:2 は ws-b
		const windowCalls: string[] = [];
		Reflect.set(fixture.service, '_knownRendererContexts', new Set(['window:1', 'window:2']));
		Reflect.set(fixture.service, '_builtinAborts', new Map<string, AbortController>());
		Reflect.set(fixture.service, '_builtinClosed', new Set<string>());
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }, { ctx: 'window:2' }],
			getChannel: (name: string, filter: (connection: { ctx: string }) => boolean) => {
				const ctx = ['window:1', 'window:2'].find(candidate => filter({ ctx: candidate }))!;
				return {
					call: async (method: string, args: unknown) => {
						if (name === 'paradisCliPairing') {
							return { id: ctx === 'window:1' ? 'ws-a' : 'ws-b', name: ctx };
						}
						windowCalls.push(`${ctx}:${method}:${JSON.stringify(args)}`);
						return { ok: true, data: { spaces: [{ space: 's1', name: 'mobile' }] } };
					},
				};
			},
		});
		let nonce = 0;
		const send = async (id: string, method: string, params?: object) => {
			const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
			const timestamp = Date.now();
			const nonceText = (++nonce).toString(16).padStart(16, '0');
			const signature = sign(null, Buffer.from(paradisCliClientSigningInput(id, timestamp, nonceText, 'POST', '127.0.0.1:47286', '/', paradisCliClientBodySha256(body))), keys.get(id)!).toString('base64url');
			const request = new TestRequest('POST', '/', body);
			request.headers.host = '127.0.0.1:47286';
			request.headers.authorization = paradisFormatCliClientAuthorization({ id, timestamp, nonce: nonceText, signature });
			Reflect.set(fixture.service, '_readBodyBytes', async () => Buffer.from(body));
			const response = new TestResponse();
			await Reflect.get(fixture.service, '_handleRequest').call(fixture.service, request, response);
			return JSON.parse(response.body) as { result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[]; commands?: { tool: string; group: string }[] } };
		};
		const tools = await send('0123456789abcdef', 'tools/list');
		const catalog = await send('0123456789abcdef', PARADIS_CLI_CATALOG_METHOD);
		const spaces = await send('0123456789abcdef', 'tools/call', { name: 'list_spaces', arguments: {} });
		const action = await send('0123456789abcdef', 'tools/call', { name: 'evaluate_script', arguments: { function: '() => 1' } });
		const noWindow = await send('1123456789abcdef', 'tools/call', { name: 'list_spaces' });
		const closed = await send('2123456789abcdef', 'tools/call', { name: 'list_terminals' });
		const readerCreates = await send('0123456789abcdef', 'tools/call', { name: 'create_space', arguments: { repository: 'r1' } });
		const actorTools = await send('3123456789abcdef', 'tools/list');
		const actorCreates = await send('3123456789abcdef', 'tools/call', { name: 'create_space', arguments: { repository: 'r1', branch: 'feature/x' } });
		const actorBadArgs = await send('3123456789abcdef', 'tools/call', { name: 'remove_space', arguments: {} });
		const actorLaunches = await send('3123456789abcdef', 'tools/call', { name: 'launch_agent', arguments: { agent: 'claude', space: 's1' } });
		const actorCreatesAgent = await send('3123456789abcdef', 'tools/call', { name: 'create_space', arguments: { repository: 'r1', agent: 'claude' } });
		const delegateTools = await send('4123456789abcdef', 'tools/list');
		const delegateLaunches = await send('4123456789abcdef', 'tools/call', { name: 'launch_agent', arguments: { agent: 'claude', space: 's1' } });
		const agentTools = await send('5123456789abcdef', 'tools/list');
		const agentShell = await send('5123456789abcdef', 'tools/call', { name: 'create_terminal', arguments: { space: 's1' } });
		const agentSetup = await send('5123456789abcdef', 'tools/call', { name: 'create_space', arguments: { repository: 'r1', run_setup: true } });
		const agentForce = await send('5123456789abcdef', 'tools/call', { name: 'remove_space', arguments: { space: 's1', force: true } });
		const personShell = await send('3123456789abcdef', 'tools/call', { name: 'create_terminal', arguments: { space: 's1' } });
		insidePane = undefined;
		const actorUnverified = await send('3123456789abcdef', 'tools/call', { name: 'create_space', arguments: { repository: 'r1' } });
		const readerUnverified = await send('0123456789abcdef', 'tools/call', { name: 'list_spaces' });
		const screenUnverified = await send('0123456789abcdef', 'tools/call', { name: 'read_terminal', arguments: { terminal: 't_000000000001' } });
		assert.deepStrictEqual({
			tools: tools.result?.tools?.map(tool => tool.name),
			catalog: catalog.result?.commands?.map(command => `${command.group}:${command.tool}`),
			spaces: JSON.parse(spaces.result?.content?.[0]?.text ?? '{}'),
			windowCalls,
			action: [action.result?.isError, action.result?.content?.[0]?.text.startsWith('Outside terminals cannot use evaluate_script')],
			noWindow: [noWindow.result?.isError, noWindow.result?.content?.[0]?.text.includes('para auth login again')],
			closed: [closed.result?.isError, closed.result?.content?.[0]?.text.includes('("old") is not open')],
			readerCreates: readerCreates.result?.content?.[0]?.text.startsWith('This terminal was allowed only to read'),
			actorTools: actorTools.result?.tools?.map(tool => tool.name),
			actorCreates: actorCreates.result?.isError === true ? actorCreates.result.content?.[0]?.text : 'ok',
			actorBadArgs: actorBadArgs.result?.isError,
			actorLaunches: actorLaunches.result?.content?.[0]?.text.startsWith('This terminal was allowed only to act'),
			actorCreatesAgent: actorCreatesAgent.result?.content?.[0]?.text.startsWith('This terminal was not allowed to start agents'),
			delegateTools: delegateTools.result?.tools?.map(tool => tool.name),
			delegateLaunches: delegateLaunches.result?.isError === true ? delegateLaunches.result.content?.[0]?.text : 'ok',
			actorUnverified: actorUnverified.result?.content?.[0]?.text.startsWith('Para Code could not confirm'),
			readerUnverified: readerUnverified.result?.isError === true ? 'refused' : 'ok',
			agentTools: agentTools.result?.tools?.map(tool => tool.name).includes('create_terminal'),
			agentHumanOnly: [agentShell, agentSetup, agentForce].map(result => result.result?.content?.[0]?.text.includes('only a person may do')),
			personShell: personShell.result?.isError === true ? personShell.result.content?.[0]?.text : 'ok',
			screenUnverified: screenUnverified.result?.content?.[0]?.text.startsWith('Para Code could not confirm'),
		}, {
			tools: ['list_spaces', 'list_terminals', 'read_terminal'],
			catalog: ['ide:list_spaces', 'terminal:list_terminals', 'terminal:read_terminal'],
			spaces: { spaces: [{ space: 's1', name: 'mobile' }] },
			windowCalls: [
				'window:2:runForClient:["0123456789abcdef",{"op":"listSpaces"},"ws-b","read","Warp",{"kind":"person"}]',
				'window:2:runForClient:["3123456789abcdef",{"op":"createSpace","repository":"r1","branch":"feature/x","runSetup":false},"ws-b","act","Warp",{"kind":"person"}]',
				'window:2:runForClient:["4123456789abcdef",{"op":"launchAgent","agent":"claude","space":"s1"},"ws-b","delegate","Warp",{"kind":"person"}]',
				'window:2:runForClient:["3123456789abcdef",{"op":"createTerminal","space":"s1"},"ws-b","act","Warp",{"kind":"person"}]',
				'window:2:runForClient:["0123456789abcdef",{"op":"listSpaces"},"ws-b","read","Warp",{"kind":"person"}]',
			],
			action: [true, true],
			noWindow: [true, true],
			closed: [true, true],
			readerCreates: true,
			actorTools: ['list_spaces', 'list_terminals', 'read_terminal', 'create_terminal', 'create_space', 'remove_space'],
			actorCreates: 'ok',
			actorBadArgs: true,
			actorLaunches: true,
			actorCreatesAgent: true,
			delegateTools: ['list_spaces', 'list_terminals', 'read_terminal', 'send_terminal_input', 'send_terminal_key', 'launch_agent', 'create_terminal', 'create_space', 'remove_space'],
			delegateLaunches: 'ok',
			actorUnverified: true,
			readerUnverified: 'ok',
			screenUnverified: true,
			agentTools: false,
			agentHumanOnly: [true, true, true],
			personShell: 'ok',
		});
		fixture.service.dispose();
	});
	test('a built-in caller reaches only its own window with the confirmation decided from the tier and the human mark, and unknown callers, windows and tools are refused', async () => {
		const fixture = createFixture();
		Reflect.set(fixture.service, '_elevateWithTouchId', () => false);
		Reflect.set(fixture.service, '_knownRendererContexts', new Set(['window:1', 'window:2']));
		Reflect.set(fixture.service, '_builtinAborts', new Map<string, AbortController>());
		Reflect.set(fixture.service, '_builtinClosed', new Set<string>());
		const windowCalls: string[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }, { ctx: 'window:2' }],
			getChannel: (name: string, filter: (connection: { ctx: string }) => boolean) => {
				const ctx = ['window:1', 'window:2'].find(candidate => filter({ ctx: candidate }))!;
				return {
					call: async (method: string, args: unknown) => {
						if (name === 'paradisCliPairing') {
							return { id: `ws-${ctx}`, name: ctx };
						}
						windowCalls.push(`${ctx}:${method}:${JSON.stringify(args)}`);
						return { ok: true, data: { done: true } };
					},
				};
			},
		});
		const call = (ctx: string, request: object) => Reflect.get(fixture.service, '_callBuiltinTool').call(fixture.service, ctx, request) as Promise<{ isError?: boolean; content: { text: string }[] }>;
		const read = await call('window:2', { caller: 'voice', name: 'read_terminal', arguments: { terminal: 't_000000000001' }, humanPressed: false });
		const launchNoMark = await call('window:2', { caller: 'voice', name: 'launch_agent', arguments: { agent: 'claude', space: 's1' }, humanPressed: false });
		const launchMarked = await call('window:1', { caller: 'voice', name: 'launch_agent', arguments: { agent: 'claude', space: 's1' }, humanPressed: true });
		const remove = await call('window:1', { caller: 'voice', name: 'remove_space', arguments: { space: 's1' }, humanPressed: false });
		const createWithAgent = await call('window:1', { caller: 'voice', name: 'create_space', arguments: { repository: 'r1', agent: 'claude' }, humanPressed: false });
		const unknownCaller = await call('window:1', { caller: 'nobody', name: 'list_spaces', humanPressed: true });
		const unknownWindow = await call('window:9', { caller: 'voice', name: 'list_spaces', humanPressed: true });
		const unknownTool = await call('window:1', { caller: 'voice', name: 'evaluate_script', humanPressed: true });
		assert.deepStrictEqual({
			read: read.isError === true ? read.content[0].text : 'ok',
			launchNoMark: launchNoMark.isError === true ? launchNoMark.content[0].text : 'ok',
			launchMarked: launchMarked.isError === true ? launchMarked.content[0].text : 'ok',
			remove: remove.isError === true ? remove.content[0].text : 'ok',
			createWithAgent: createWithAgent.isError === true ? createWithAgent.content[0].text : 'ok',
			unknownCaller: unknownCaller.isError,
			unknownWindow: unknownWindow.isError,
			unknownTool: unknownTool.isError,
			windowCalls,
		}, {
			read: 'ok',
			launchNoMark: 'ok',
			launchMarked: 'ok',
			remove: 'ok',
			createWithAgent: 'ok',
			unknownCaller: true,
			unknownWindow: true,
			unknownTool: true,
			windowCalls: [
				'window:2:runForClient:["builtin-voice",{"op":"readTerminal","terminal":"t_000000000001","scrollbackLines":0},"ws-window:2","read","Voice Agent",{"humanPressed":false,"requireTouchId":false}]',
				'window:2:runForClient:["builtin-voice",{"op":"launchAgent","agent":"claude","space":"s1"},"ws-window:2","delegate","Voice Agent",{"humanPressed":false,"requireTouchId":true}]',
				'window:1:runForClient:["builtin-voice",{"op":"launchAgent","agent":"claude","space":"s1"},"ws-window:1","delegate","Voice Agent",{"humanPressed":true,"requireTouchId":false}]',
				'window:1:runForClient:["builtin-voice",{"op":"removeSpace","space":"s1"},"ws-window:1","act","Voice Agent",{"humanPressed":false,"requireTouchId":false}]',
				'window:1:runForClient:["builtin-voice",{"op":"createSpace","repository":"r1","agent":"claude","runSetup":false},"ws-window:1","delegate","Voice Agent",{"humanPressed":false,"requireTouchId":true}]',
			],
		});
		fixture.service.dispose();
	});
	test('a built-in caller writes through the registered writer: Enter in a shell needs the human mark, and Touch ID goes only with the first write when elevated', async () => {
		const fixture = createFixture();
		let elevate = false;
		Reflect.set(fixture.service, '_elevateWithTouchId', () => elevate);
		// the fixture builds the service without its constructor, so set the per-call fields it needs
		Reflect.set(fixture.service, '_builtinWrites', new SequencerByKey<string>());
		Reflect.set(fixture.service, '_builtinWritesWaiting', new Map<string, number>());
		Reflect.set(fixture.service, '_builtinCallsInFlight', 0);
		Reflect.set(fixture.service, '_knownRendererContexts', new Set(['window:1']));
		Reflect.set(fixture.service, '_builtinAborts', new Map<string, AbortController>());
		Reflect.set(fixture.service, '_builtinClosed', new Set<string>());
		const windowCalls: string[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: (name: string) => ({
				call: async (_method: string, args: unknown[]) => {
					if (name === 'paradisCliPairing') {
						return { id: 'ws-1', name: 'one' };
					}
					windowCalls.push(`${(args[1] as { op: string }).op}:${args[3]}:${JSON.stringify(args[5])}`);
					return { ok: true, data: {} };
				},
			}),
		});
		const registration = paradisRegisterMcpToolProvider({
			listTools: () => [],
			callTool: async () => undefined,
			callBuiltinWrite: async (_name: string, _args: unknown, route: IParadisMcpBuiltinWriteRoute) => {
				await route.callWindow({ op: 'resolveWriteTarget' });
				const refusal = await route.confirm({ agent: false, pressesEnter: true, text: (_args as { text: string }).text, working: false });
				if (refusal !== undefined) {
					return { isError: true, content: [{ type: 'text', text: refusal }] };
				}
				await route.callWindow({ op: 'sendInput' });
				await route.callWindow({ op: 'sendKey' });
				return { content: [{ type: 'text', text: 'sent' }] };
			},
		} as IParadisMcpToolProvider & IParadisMcpBuiltinWriter);
		try {
			const call = (humanPressed: boolean, text = 'ls') => Reflect.get(fixture.service, '_callBuiltinTool').call(fixture.service, 'window:1', { caller: 'voice', name: 'send_terminal_input', arguments: { terminal: 't_000000000001', text, press_enter: true }, humanPressed }) as Promise<{ isError?: boolean; content: { text: string }[] }>;
			const unmarked = await call(false);
			const empty = await call(true, '');
			const long = await call(true, `ls${' '.repeat(90)}; rm -rf ~`);
			const marked = await call(true);
			elevate = true;
			const elevated = await call(true);
			assert.deepStrictEqual({
				unmarked: unmarked.content[0].text.startsWith('send_terminal_input needs the user to confirm it'),
				empty: empty.content[0].text.startsWith('To run a command in a plain shell'),
				long: long.content[0].text.startsWith('The command is longer than 80 characters'),
				marked: marked.content[0].text,
				elevated: elevated.content[0].text,
				windowCalls,
			}, {
				unmarked: true,
				empty: true,
				long: true,
				marked: 'sent',
				elevated: 'sent',
				windowCalls: [
					'resolveWriteTarget:act:{"humanPressed":false,"requireTouchId":false,"decidedTier":"act"}',
					'resolveWriteTarget:act:{"humanPressed":true,"requireTouchId":false,"decidedTier":"act"}',
					'resolveWriteTarget:act:{"humanPressed":true,"requireTouchId":false,"decidedTier":"act"}',
					'resolveWriteTarget:act:{"humanPressed":true,"requireTouchId":false,"decidedTier":"act"}',
					'sendInput:delegate:{"humanPressed":true,"requireTouchId":false,"decidedTier":"human"}',
					'sendKey:delegate:{"humanPressed":true,"requireTouchId":false,"decidedTier":"human"}',
					'resolveWriteTarget:act:{"humanPressed":true,"requireTouchId":false,"decidedTier":"act"}',
					'sendInput:delegate:{"humanPressed":true,"requireTouchId":true,"decidedTier":"human"}',
					'sendKey:delegate:{"humanPressed":true,"requireTouchId":false,"decidedTier":"human"}',
				],
			});
		} finally {
			registration.dispose();
			fixture.service.dispose();
		}
	});
	test('closing the voice window drops the queued writes, cancels the one the window is still holding, and refuses new requests until it is opened again', async () => {
		const fixture = createFixture();
		Reflect.set(fixture.service, '_elevateWithTouchId', () => false);
		Reflect.set(fixture.service, '_knownRendererContexts', new Set(['window:1']));
		Reflect.set(fixture.service, '_builtinAborts', new Map<string, AbortController>());
		Reflect.set(fixture.service, '_builtinClosed', new Set<string>());
		Reflect.set(fixture.service, '_builtinWrites', new SequencerByKey<string>());
		Reflect.set(fixture.service, '_builtinWritesWaiting', new Map<string, number>());
		Reflect.set(fixture.service, '_builtinCallsInFlight', 0);
		const windowCalls: string[] = [];
		let release: (() => void) | undefined;
		let heldToken: { isCancellationRequested: boolean } | undefined;
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: (name: string) => ({
				call: async (_method: string, args: unknown[], token?: { isCancellationRequested: boolean }) => {
					if (name === 'paradisCliPairing') {
						return { id: 'ws-1', name: 'one' };
					}
					windowCalls.push((args[1] as { op: string; text?: string }).text ?? '');
					// the first write stands in for a window waiting on Touch ID
					if (heldToken === undefined) {
						heldToken = token;
						await new Promise<void>(resolve => release = resolve);
					}
					return { ok: true, data: {} };
				},
			}),
		});
		const registration = paradisRegisterMcpToolProvider({
			listTools: () => [],
			callTool: async () => undefined,
			callBuiltinWrite: async (_name: string, args: unknown, route: IParadisMcpBuiltinWriteRoute) => {
				const result = await route.callWindow({ op: 'sendInput', text: (args as { text: string }).text }) as { ok?: boolean; error?: string };
				return result.ok ? { content: [{ type: 'text', text: 'sent' }] } : { isError: true, content: [{ type: 'text', text: result.error }] };
			},
		} as IParadisMcpToolProvider & IParadisMcpBuiltinWriter);
		try {
			const service = fixture.service;
			const call = (text: string) => Reflect.get(service, '_callBuiltinTool').call(service, 'window:1', { caller: 'voice', name: 'send_terminal_input', arguments: { terminal: 't_000000000001', text, press_enter: false }, humanPressed: false }) as Promise<{ isError?: boolean; content: { text: string }[] }>;
			const first = call('first');
			const second = call('second');
			while (release === undefined) {
				await new Promise(resolve => setImmediate(resolve));
			}
			const channel = (command: string) => Reflect.get(service, '_builtinCallerCall').call(service, 'window:1', command, 'voice');
			await channel('cancel');
			const cancelledInWindow = heldToken?.isCancellationRequested;
			release();
			const [firstResult, secondResult] = await Promise.all([first, second]);
			const closed = await call('closed');
			await channel('open');
			const after = await call('after');
			assert.deepStrictEqual({
				cancelledInWindow,
				first: firstResult.content[0].text,
				second: secondResult.content[0].text,
				closed: closed.content[0].text.startsWith('The voice window was closed'),
				after: after.content[0].text,
				windowCalls,
			}, {
				cancelledInWindow: true,
				first: 'sent',
				second: 'The request was cancelled because the voice window was closed.',
				closed: true,
				after: 'sent',
				windowCalls: ['first', 'after'],
			});
		} finally {
			registration.dispose();
			fixture.service.dispose();
		}
	});
	test('an outside terminal sends through the registered writer: every send asks for Touch ID, and only a person runs a full shell command in one call', async () => {
		const fixture = createFixture();
		Reflect.set(fixture.service, '_builtinWrites', new SequencerByKey<string>());
		Reflect.set(fixture.service, '_knownRendererContexts', new Set(['window:1']));
		const windowCalls: string[] = [];
		Reflect.set(fixture.service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: (name: string) => ({
				call: async (_method: string, args: unknown[]) => {
					if (name === 'paradisCliPairing') {
						return { id: 'ws-1', name: 'one' };
					}
					windowCalls.push(`${(args[1] as { op: string }).op}:${JSON.stringify(args[5])}`);
					return { ok: true, data: { sent: true } };
				},
			}),
		});
		let targetIsAgent = false;
		const registration = paradisRegisterMcpToolProvider({
			listTools: () => [],
			callTool: async () => undefined,
			callBuiltinWrite: async (_name: string, args: unknown, route: IParadisMcpBuiltinWriteRoute) => {
				const { text, press_enter } = args as { text: string; press_enter: boolean };
				await route.callWindow({ op: 'resolveWriteTarget' });
				const refusal = await route.confirm({ agent: targetIsAgent, pressesEnter: press_enter, text, working: false });
				if (refusal !== undefined) {
					return { isError: true, content: [{ type: 'text', text: refusal }] };
				}
				await route.callWindow({ op: 'sendInput' });
				if (press_enter) {
					await route.callWindow({ op: 'sendKey' });
				}
				return { content: [{ type: 'text', text: '{"sent":true}' }] };
			},
		} as IParadisMcpToolProvider & IParadisMcpBuiltinWriter);
		try {
			const client = (kind: 'person' | 'agent') => ({ id: '0123456789abcdef', name: 'Warp', kind, scope: { tier: 'delegate', spaces: 'window' }, window: { id: 'ws-1', name: 'one' } });
			const send = async (kind: 'person' | 'agent', text: string, pressEnter: boolean) => {
				const result = await Reflect.get(fixture.service, '_callCliClientWrite').call(fixture.service, client(kind), 'send_terminal_input', { terminal: 't_000000000001', text, press_enter: pressEnter }) as { ok: boolean; message?: string };
				return result.ok ? 'ok' : result.message;
			};
			const shellCommand = await send('person', 'ls', true);
			const agentShell = await send('agent', 'ls', true);
			const emptyCommand = await send('person', '', true);
			const longCommand = await send('person', `ls${' '.repeat(90)}; rm -rf ~`, true);
			targetIsAgent = true;
			const toAgent = await send('agent', `please ${'x'.repeat(100)}`, true);
			const leftInBox = await send('agent', 'half a message', false);
			const recall = await Reflect.get(fixture.service, '_callCliClientWrite').call(fixture.service, client('person'), 'send_terminal_key', { terminal: 't_000000000001', key: 'up' }) as { ok: boolean; message?: string };
			assert.deepStrictEqual({
				shellCommand,
				agentShell: agentShell?.includes('only a person may do'),
				emptyCommand: emptyCommand?.startsWith('Outside terminals cannot press Enter on its own'),
				longCommand: longCommand?.startsWith('The command is longer than 80 characters'),
				toAgent,
				leftInBox: leftInBox?.startsWith('Text is sent to an agent together with Enter (press_enter=true) from outside terminals'),
				recall: recall.message?.startsWith('Outside terminals can only send the keys escape, ctrl_c'),
				windowCalls,
			}, {
				shellCommand: 'ok',
				agentShell: true,
				emptyCommand: true,
				longCommand: true,
				toAgent: 'ok',
				leftInBox: true,
				recall: true,
				windowCalls: [
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"person"}',
					'sendInput:{"requireTouchId":true,"decidedTier":"human","kind":"person"}',
					'sendKey:{"requireTouchId":false,"decidedTier":"human","kind":"person"}',
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"agent"}',
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"person"}',
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"person"}',
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"agent"}',
					'sendInput:{"requireTouchId":true,"decidedTier":"act","kind":"agent"}',
					'sendKey:{"requireTouchId":false,"decidedTier":"act","kind":"agent"}',
					'resolveWriteTarget:{"requireTouchId":false,"decidedTier":"act","kind":"agent"}',
				],
			});
		} finally {
			registration.dispose();
			fixture.service.dispose();
		}
	});
	test('a built-in or outside caller sends an agent only whole messages, Escape and Ctrl+C while it works, and nothing over a draft the user is typing', () => {
		const fixture = createFixture();
		Reflect.set(fixture.service, '_interruptsSent', new Map<string, number>());
		Reflect.set(fixture.service, '_draftStateOfPane', () => 'unknown');
		const refusal = (target: object, who = 'the voice agent') => Reflect.get(fixture.service, '_agentWriteRefusal').call(fixture.service, { agent: true, pressesEnter: false, text: '', working: false, ...target }, who) as string | undefined;
		const result = {
			shell: refusal({ agent: false, key: 'up' }),
			recall: refusal({ key: 'up' })?.includes('use answer_agent_request'),
			recallOutside: refusal({ key: 'up' }, 'outside terminals')?.includes('can only be answered in Para Code'),
			bareEnter: refusal({ key: 'enter' })?.startsWith('Only escape and ctrl_c'),
			idleEscape: refusal({ key: 'escape' })?.startsWith('The agent is not working right now'),
			workingCtrlC: refusal({ key: 'ctrl_c', working: true }),
			leftInBox: refusal({ text: 'half' })?.startsWith('Text is sent to an agent together with Enter'),
			whole: refusal({ text: 'go', pressesEnter: true, paneToken: 'no-mod-pane' }),
		};
		fixture.service.dispose();
		assert.deepStrictEqual(result, {
			shell: undefined,
			recall: true,
			recallOutside: true,
			bareEnter: true,
			idleEscape: true,
			workingCtrlC: undefined,
			leftInBox: true,
			whole: undefined,
		});
	});
	test('end to end, an outside terminal and the voice agent are refused before anything is pasted when the user has a draft in the agent input', async () => {
		const fixture = createFixture();
		const service = fixture.service;
		Reflect.set(service, '_builtinWrites', new SequencerByKey<string>());
		Reflect.set(service, '_builtinWritesWaiting', new Map<string, number>());
		Reflect.set(service, '_builtinAborts', new Map<string, AbortController>());
		Reflect.set(service, '_builtinClosed', new Set<string>());
		Reflect.set(service, '_builtinCallsInFlight', 0);
		Reflect.set(service, '_interruptsSent', new Map<string, number>());
		Reflect.set(service, '_elevateWithTouchId', () => false);
		Reflect.set(service, '_knownRendererContexts', new Set(['window:1']));
		Reflect.set(service, '_hookReportedTokens', new Set(['pane-1']));
		Reflect.set(service, '_unconfirmedReleaseTokens', new Set<string>());
		Reflect.set(service, '_unconfirmableTokens', new Set<string>());
		Reflect.set(service, '_draftStateOfPane', (paneToken: string) => paneToken === 'pane-1' ? 'text' : 'unknown');
		const windowOps: string[] = [];
		Reflect.set(service, 'ipcServer', {
			connections: [{ ctx: 'window:1' }],
			getChannel: (name: string) => ({
				call: async (_method: string, args: unknown[]) => {
					if (name === 'paradisCliPairing') {
						return { id: 'ws-1', name: 'one' };
					}
					const request = args[1] as { op: string; terminal?: string };
					windowOps.push(request.op);
					return request.op === 'resolveWriteTarget'
						? { ok: true, data: { terminal: request.terminal }, internal: { paneToken: 'pane-1', status: 'idle', agent: true, screen: '> ' } }
						: { ok: true, data: {} };
				},
			}),
		});
		const provider = new ParadisAgentIdeToolProvider({ actionsEnabled: () => true, actionScope: () => 'window', readOtherSpaces: () => true, shellCommands: () => false }, undefined);
		const registration = paradisRegisterMcpToolProvider(provider);
		try {
			const args = { terminal: 't_000000000001', text: 'go', press_enter: true };
			const voice = await Reflect.get(service, '_callBuiltinTool').call(service, 'window:1', { caller: 'voice', name: 'send_terminal_input', arguments: args, humanPressed: true }) as { isError?: boolean; content: { text: string }[] };
			const outside = await Reflect.get(service, '_callCliClientWrite').call(service, { id: '0123456789abcdef', name: 'Warp', kind: 'person', scope: { tier: 'delegate', spaces: 'window' }, window: { id: 'ws-1', name: 'one' } }, 'send_terminal_input', args) as { ok: boolean; message?: string };
			const draftMessage = 'The input box of that agent has text the user is typing, so Para Code did not send anything. Ask the user to send or clear it first.';
			assert.deepStrictEqual({ voice: voice.content[0].text, outside: outside.message, windowOps }, {
				voice: draftMessage,
				outside: draftMessage,
				windowOps: ['resolveWriteTarget', 'resolveWriteTarget'],
			});
		} finally {
			registration.dispose();
			service.dispose();
		}
	});
});
