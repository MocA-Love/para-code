/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	IParadisBindingTicketRequest,
	IParadisExactBrowserViewDescriptor,
	IParadisPrepareBindRequest,
} from '../../common/paradisAgentBrowser.js';
import { ParadisBindingAuthority } from '../../common/paradisBindingAuthority.js';
import { PARADIS_EXACT_VIEW_BACKGROUND_THROTTLING_MAX_BINDINGS, ParadisExactViewBackgroundThrottlingCoordinator } from '../../common/paradisExactViewBackgroundThrottling.js';
import { ParadisAgentBrowserService, ParadisDevtoolsGenerationCoordinator } from '../../node/paradisAgentBrowserService.js';
import { PARADIS_OPENED_TAB_BURST_LIMIT, PARADIS_OPENED_TAB_BURST_WINDOW_MS, PARADIS_OPENED_TAB_LIMIT, PARADIS_USER_SHARED_PAGE_LIMIT, ParadisOpenedTabBurstGuard } from '../../common/paradisAgentBrowserTabs.js';
import { PARADIS_SAVED_FILE_META_KEY, ParadisScreenshotHandoff } from '../../node/paradisScreenshotHandoff.js';
import { paradisAgentTabScopeKey } from '../../common/paradisAgentTabScope.js';

interface IPreparedDescriptor {
	readonly exactView: IParadisExactBrowserViewDescriptor;
	readonly pageInfo: { readonly url: string; readonly title: string };
}

interface ITestBinding {
	readonly windowCtx: string;
	readonly pageId: string;
	readonly pageInfo: { readonly url: string; readonly title: string };
	readonly generation: number;
	readonly boundAt: number;
	readonly exactView: IParadisExactBrowserViewDescriptor;
	readonly scope: { readonly kind: 'unscoped' };
}

const exactView = Object.freeze({ windowId: 1, viewId: 'view', targetId: 'target', viewLease: 'lease' });
const prepareRequest: IParadisPrepareBindRequest = Object.freeze({
	revision: 1,
	token: 'token',
	viewId: 'view',
	pageInfo: Object.freeze({ url: 'https://example.test', title: 'Example' }),
});

function authorityManifest(revision: number): unknown {
	return {
		revision,
		complete: true,
		panes: [{ token: 'token', scope: { kind: 'unscoped' } }],
		browserViews: [{ viewId: 'view', scope: { kind: 'unscoped' } }],
	};
}

function createFixture(): {
	readonly service: ParadisAgentBrowserService;
	readonly bindings: Map<string, ITestBinding>;
	readonly quarantinedBindings: Set<ITestBinding>;
	readonly coordinator: ParadisExactViewBackgroundThrottlingCoordinator;
	readonly authority: ParadisBindingAuthority<string, object, IPreparedDescriptor, ITestBinding>;
	readonly mainCalls: { readonly command: string; readonly args: readonly unknown[] }[];
	readonly gatewayCalls: { readonly command: string; readonly token: string }[];
	/** main が覚えている「開いたタブ → 開いた元のタブ」。 */
	readonly openers: Map<string, string>;
	/** 開いたタブの短い間の連続を数える時計（ms）。 */
	readonly clock: { now: number };
	setResolveExact(operation: (args: readonly unknown[]) => Promise<IParadisExactBrowserViewDescriptor | null>): void;
	setThrottlingOperation(operation: (descriptor: IParadisExactBrowserViewDescriptor, enabled: boolean) => Promise<boolean>): void;
} {
	let ticket = 0;
	const authority = new ParadisBindingAuthority<string, object, IPreparedDescriptor, ITestBinding>({
		now: () => 0,
		createTicketId: () => `ticket-${ticket++}`,
		copyDescriptor: descriptor => Object.freeze({
			exactView: Object.freeze({ ...descriptor.exactView }),
			pageInfo: Object.freeze({ ...descriptor.pageInfo }),
		}),
	});
	const bindings = new Map<string, ITestBinding>();
	const quarantinedBindings = new Set<ITestBinding>();
	const coordinator = new ParadisExactViewBackgroundThrottlingCoordinator();
	const mainCalls: { command: string; args: readonly unknown[] }[] = [];
	const gatewayCalls: { command: string; token: string }[] = [];
	const openers = new Map<string, string>();
	const clock = { now: 0 };
	let resolveExact: (args: readonly unknown[]) => Promise<IParadisExactBrowserViewDescriptor | null> = async () => exactView;
	let throttlingOperation = async (_descriptor: IParadisExactBrowserViewDescriptor, _enabled: boolean): Promise<boolean> => true;
	const service = Object.assign(Object.create(ParadisAgentBrowserService.prototype) as object, {
		_bindings: bindings,
		_sharpScreenshotKeys: new Map<string, number>(),
		_agentTabGrants: new Map(),
		_selectedTabs: new Map<string, string>(),
		_skippedOpenedTabs: new Map(),
		_openedTabBursts: new ParadisOpenedTabBurstGuard(() => clock.now),
		_openedTabShareMarks: new Map(),
		_tabScopes: new Map(),
		_gatewayScopedLeases: new WeakMap<object, object>(),
		_inputRejections: { forget: () => undefined, record: () => undefined, recent: () => undefined },
		_otherTabGatewayInputs: { forget: () => undefined, record: () => undefined, recent: () => undefined },
		_quarantinedBindings: quarantinedBindings,
		_faultedTokens: new Set<string>(),
		_quarantinedTokenState: new Map(),
		_bindingAuthority: authority,
		_backgroundThrottlingCoordinator: coordinator,
		_pendingBindPreparations: 0,
		_ingressLeaseStates: new WeakMap<object, object>(),
		_terminalExitedTokens: new Set<string>(),
		_hibernatingTokens: new Map<string, number>(),
		_paneShells: new Map(),
		_paneRemoteAuthorities: new Map(),
		_remotePaneWindows: new Map(),
		_paneStatuses: new Map(),
		_userTurnStarts: new Map<string, number>(),
		_announcedReviews: new Map<string, { turn: number; certain: boolean }>(),
		_paneSessions: new Map(),
		_paneCursorAgents: new Map(),
		_activityApprovalTokens: new Set(),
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
		_agentHookTokens: new Set(),
		_seenTokens: new Set(),
		_rendererConnections: new Map<string, object>(),
		_rendererConnectionContexts: new Map<object, string>(),
		_knownRendererContexts: new Set<string>(),
		_mainLiveWindowIds: new Set<number>(),
		_hasMainRendererManifest: false,
		_rendererManifestRevision: -1,
		_authorityFaulted: false,
		_serverDisposed: false,
		_nextBindingGeneration: 0,
		_devtoolsGenerationCoordinator: {
			setGeneration: () => undefined,
			getGeneration: () => 0,
			isCurrentGeneration: () => true,
			forgetWhenIdle: () => undefined,
		},
		_cdpGateway: {
			closeConnectionsForToken: (token: string) => gatewayCalls.push({ command: 'close', token }),
			retireToken: (token: string) => gatewayCalls.push({ command: 'retire', token }),
		},
		_devtoolsProxy: { retire: () => undefined },
		mainProcessService: {
			getChannel: () => ({
				call: async (command: string, args: readonly unknown[]) => {
					mainCalls.push({ command, args });
					switch (command) {
						case 'resolveExactViewDescriptor': return resolveExact(args);
						case 'setExactViewBackgroundThrottling': return throttlingOperation(args[0] as IParadisExactBrowserViewDescriptor, args[1] as boolean);
						case 'captureExactViewScreenshot': return 'image-data';
						case 'isExactViewVisible': return false;
						case 'getOpenerViewId': return openers.get(args[1] as string) ?? null;
						default: throw new Error(`legacy or unexpected Main call: ${command}`);
					}
				},
			}),
		},
		logService: { trace: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
	}) as unknown as ParadisAgentBrowserService;
	return {
		service,
		bindings,
		quarantinedBindings,
		coordinator,
		authority,
		mainCalls,
		gatewayCalls,
		openers,
		clock,
		setResolveExact: operation => resolveExact = operation,
		setThrottlingOperation: operation => throttlingOperation = operation,
	};
}

function prepareFor(token: string): IParadisPrepareBindRequest {
	return Object.freeze({ ...prepareRequest, token });
}

async function waitFor(check: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (check()) {
			return;
		}
		await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	assert.fail('condition did not converge');
}

async function registerReady(fixture: ReturnType<typeof createFixture>, tokens: readonly string[] = ['token']): Promise<object> {
	const connection = {};
	assert.strictEqual(fixture.service.registerRendererConnection('window:1', connection), true);
	await fixture.service.syncBindingAuthority(connection, {
		revision: 1,
		complete: true,
		panes: tokens.map(token => ({ token, scope: { kind: 'unscoped' } })),
		browserViews: [{ viewId: 'view', scope: { kind: 'unscoped' } }],
	});
	return connection;
}

suite('Paradis binding transaction service', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('prepares through exact Main authority and publishes only after a synchronous commit', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);

		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		assert.deepStrictEqual(prepared, {
			ticketId: 'ticket-0',
			expiresAt: 10_000,
			revision: 1,
			scope: { kind: 'unscoped' },
		});
		assert.strictEqual(fixture.bindings.size, 0);
		assert.deepStrictEqual(fixture.mainCalls, [
			{ command: 'resolveExactViewDescriptor', args: [1, 'view'] },
		]);

		const committed = await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });
		assert.deepStrictEqual(committed, {
			committed: true,
			binding: {
				token: 'token',
				pageId: 'view',
				pageInfo: { url: 'https://example.test', title: 'Example' },
				generation: 1,
				boundAt: committed.binding.boundAt,
				scope: { kind: 'unscoped' },
			},
		});
		assert.deepStrictEqual(fixture.bindings.get('token')?.exactView, exactView);
		assert.deepStrictEqual(fixture.bindings.get('token')?.scope, { kind: 'unscoped' });
		assert.deepStrictEqual(fixture.mainCalls.at(-1), {
			command: 'setExactViewBackgroundThrottling',
			args: [exactView, false],
		});
	});

	test('invalidates a delayed preparation when the Renderer connection is replaced', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		let release!: () => void;
		let started!: () => void;
		const didStart = new Promise<void>(resolve => started = resolve);
		const gate = new Promise<void>(resolve => release = resolve);
		fixture.setResolveExact(async () => { started(); await gate; return exactView; });

		const pending = fixture.service.prepareBind(connection, prepareRequest);
		await didStart;
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', {}), true);
		release();

		await assert.rejects(pending, /preparation|protocol|retry/i);
		assert.strictEqual(fixture.bindings.size, 0);
	});

	test('invalidates a delayed preparation when its accepted manifest changes', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		let release!: () => void;
		let started!: () => void;
		const didStart = new Promise<void>(resolve => started = resolve);
		const gate = new Promise<void>(resolve => release = resolve);
		fixture.setResolveExact(async () => { started(); await gate; return exactView; });

		const pending = fixture.service.prepareBind(connection, prepareRequest);
		await didStart;
		await fixture.service.syncBindingAuthority(connection, authorityManifest(2));
		release();

		await assert.rejects(pending, /preparation|protocol|retry/i);
		assert.strictEqual(fixture.bindings.size, 0);
	});

	test('checks external capacity before consuming a valid ticket', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		for (let index = 0; index < 4096; index++) {
			fixture.quarantinedBindings.add({ generation: index } as ITestBinding);
		}

		await assert.rejects(
			fixture.service.commitBind(connection, { ticketId: prepared.ticketId }),
			/capacity/i,
		);
		fixture.quarantinedBindings.delete(fixture.quarantinedBindings.values().next().value!);
		const committed = await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });

		assert.strictEqual(committed.committed, true);
		assert.strictEqual(committed.binding.token, 'token');
	});

	test('rejects coordinator drift before authority consumption and latches the service fault', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		fixture.coordinator.setBinding('orphan', exactView);

		await assert.rejects(
			fixture.service.commitBind(connection, { ticketId: prepared.ticketId }),
			/protocol|state|binding/i,
		);
		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(Reflect.get(fixture.service, '_nextBindingGeneration'), 0);
		assert.strictEqual(Reflect.get(fixture.service, '_authorityFaulted'), true);

		const authority = Reflect.get(fixture.service, '_bindingAuthority') as ParadisBindingAuthority<string, object, IPreparedDescriptor, ITestBinding>;
		assert.strictEqual(authority.prepareTicketCommit(connection, prepared.ticketId).token, 'token');
	});

	test('aborts a ticket exactly once and prevents a later commit', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		const ticket: IParadisBindingTicketRequest = { ticketId: prepared.ticketId };

		assert.deepStrictEqual(await fixture.service.abortBind(connection, ticket), { aborted: true });
		assert.deepStrictEqual(await fixture.service.abortBind(connection, ticket), { aborted: true });
		await assert.rejects(fixture.service.commitBind(connection, ticket), /protocol|ticket/i);
		assert.strictEqual(fixture.bindings.size, 0);
	});

	test('uses the committed exact descriptor for target, visibility, screenshot, and unbind throttling', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });

		const ensureTarget = Reflect.get(fixture.service, '_ensureBoundTargetId').bind(fixture.service) as (token: string) => Promise<string | undefined>;
		const isVisible = Reflect.get(fixture.service, '_isBoundPageVisible').bind(fixture.service) as (token: string) => Promise<boolean>;
		const capture = Reflect.get(fixture.service, '_captureBoundPageScreenshot').bind(fixture.service) as (token: string, options: object) => Promise<string | undefined>;
		assert.strictEqual(await ensureTarget('token'), 'target');
		assert.strictEqual(await isVisible('token'), false);
		assert.strictEqual(await capture('token', { format: 'png' }), 'image-data');
		assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);

		assert.deepStrictEqual(fixture.mainCalls.map(call => call.command), [
			'resolveExactViewDescriptor',
			'setExactViewBackgroundThrottling',
			'isExactViewVisible',
			'captureExactViewScreenshot',
			'setExactViewBackgroundThrottling',
		]);
		assert.deepStrictEqual(fixture.mainCalls.slice(1).map(call => call.args[0]), [exactView, exactView, exactView, exactView]);
		assert.deepStrictEqual(fixture.mainCalls.at(-1)?.args, [exactView, true]);
	});

	test('disables a new lease before restoring the old lease during an exact rebind', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const first = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: first.ticketId });
		const replacement = Object.freeze({ ...exactView, viewLease: 'replacement-lease' });
		fixture.setResolveExact(async () => replacement);
		const second = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: second.ticketId });

		assert.deepStrictEqual(fixture.mainCalls.slice(-3), [
			{ command: 'resolveExactViewDescriptor', args: [1, 'view'] },
			{ command: 'setExactViewBackgroundThrottling', args: [replacement, false] },
			{ command: 'setExactViewBackgroundThrottling', args: [exactView, true] },
		]);
		assert.deepStrictEqual(fixture.bindings.get('token')?.exactView, replacement);
	});

	test('retires a committed binding when its exact view disappears between prepare and disable', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		let settleDisable!: (result: boolean) => void;
		const pendingDisable = new Promise<boolean>(resolve => settleDisable = resolve);
		fixture.setThrottlingOperation(async (_descriptor, enabled) => enabled ? true : pendingDisable);
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);

		await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });
		fixture.gatewayCalls.length = 0;
		settleDisable(false);
		await waitFor(() => fixture.bindings.size === 0);

		assert.strictEqual(fixture.coordinator.bindingCount, 0);
		assert.deepStrictEqual(fixture.gatewayCalls, [{ command: 'close', token: 'token' }]);
		assert.strictEqual((Reflect.get(fixture.authority, 'bindingStates') as Map<string, { identity?: unknown }>).get('token')?.identity, undefined);
	});

	test('retries a rejected disable boundedly and retires only the matching current generation', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		let disableAttempts = 0;
		fixture.setThrottlingOperation(async (_descriptor, enabled) => {
			if (!enabled) {
				disableAttempts++;
				throw new Error('Main unavailable');
			}
			return true;
		});
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);

		await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });
		await waitFor(() => fixture.bindings.size === 0);

		assert.strictEqual(disableAttempts, 3);
		assert.strictEqual(fixture.coordinator.bindingCount, 0);
		assert.deepStrictEqual(fixture.gatewayCalls, [
			{ command: 'close', token: 'token' },
			{ command: 'close', token: 'token' },
		]);
	});

	test('retries a rejected restore boundedly after unbind', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		let restoreAttempts = 0;
		fixture.setThrottlingOperation(async (_descriptor, enabled) => {
			if (!enabled) {
				return true;
			}
			restoreAttempts++;
			if (restoreAttempts < 3) {
				throw new Error('Main unavailable');
			}
			return true;
		});
		const prepared = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: prepared.ticketId });

		assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);
		await waitFor(() => restoreAttempts === 3);

		assert.strictEqual(fixture.bindings.size, 0);
		assert.strictEqual(fixture.coordinator.bindingCount, 0);
	});

	test('applies the latest desired state after a rebind while restore is pending', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture);
		const enabledCalls: boolean[] = [];
		let settleRestore!: (result: boolean) => void;
		const pendingRestore = new Promise<boolean>(resolve => settleRestore = resolve);
		fixture.setThrottlingOperation(async (_descriptor, enabled) => {
			enabledCalls.push(enabled);
			return enabled ? pendingRestore : true;
		});
		const first = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: first.ticketId });
		await waitFor(() => enabledCalls.length === 1);
		assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);
		await waitFor(() => enabledCalls.length === 2);

		const second = await fixture.service.prepareBind(connection, prepareRequest);
		await fixture.service.commitBind(connection, { ticketId: second.ticketId });
		settleRestore(true);
		await waitFor(() => enabledCalls.length === 3);

		assert.deepStrictEqual(enabledCalls, [false, true, false]);
		assert.strictEqual(fixture.bindings.get('token')?.generation, 3);
		assert.deepStrictEqual(fixture.bindings.get('token')?.exactView, exactView);
	});

	test('retires every current token sharing a missing exact view exactly once', async () => {
		const fixture = createFixture();
		const connection = await registerReady(fixture, ['token-a', 'token-b']);
		let settleDisable!: (result: boolean) => void;
		const pendingDisable = new Promise<boolean>(resolve => settleDisable = resolve);
		fixture.setThrottlingOperation(async (_descriptor, enabled) => enabled ? true : pendingDisable);

		const first = await fixture.service.prepareBind(connection, prepareFor('token-a'));
		await fixture.service.commitBind(connection, { ticketId: first.ticketId });
		const second = await fixture.service.prepareBind(connection, prepareFor('token-b'));
		await fixture.service.commitBind(connection, { ticketId: second.ticketId });
		assert.strictEqual(fixture.bindings.size, 2);
		fixture.gatewayCalls.length = 0;
		settleDisable(false);
		await waitFor(() => fixture.bindings.size === 0);

		assert.strictEqual(fixture.coordinator.bindingCount, 0);
		assert.deepStrictEqual(fixture.gatewayCalls, [
			{ command: 'close', token: 'token-a' },
			{ command: 'close', token: 'token-b' },
		]);
	});
});

suite('Paradis binding transaction service: several pages shared with one pane', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const views = ['view-a', 'view-b', 'view-c', 'view-d', 'view-e', 'view-f', 'view-g', 'view-h', 'view-i', 'view-j', 'view-k', ...Array.from({ length: PARADIS_USER_SHARED_PAGE_LIMIT }, (_, index) => `shared-${index}`), 'agent-tab', ...Array.from({ length: PARADIS_OPENED_TAB_LIMIT + 1 }, (_, index) => `opened-${index}`)];
	const viewOf = (viewId: string) => Object.freeze({ windowId: 1, viewId, targetId: `target-${viewId}`, viewLease: `lease-${viewId}` });

	async function setup() {
		const fixture = createFixture();
		fixture.setResolveExact(async args => viewOf(args[1] as string));
		const connection = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', connection), true);
		let revision = 1;
		const space = (stateKey: string | undefined) => stateKey === undefined ? { kind: 'unscoped' } : { kind: 'managed', stateKey };
		const sync = async (target: object, options: { paneSpace?: string; viewSpace?: string; views?: readonly string[] } = {}) => fixture.service.syncBindingAuthority(target, {
			revision: revision++,
			complete: true,
			panes: [{ token: 'token', scope: space(options.paneSpace) }],
			browserViews: (options.views ?? views).map(viewId => ({ viewId, scope: space(options.viewSpace) })),
		});
		await sync(connection);
		const share = async (viewId: string, target: object = connection) => {
			const prepared = await fixture.service.prepareBind(target, { revision: revision - 1, token: 'token', viewId, pageInfo: { url: `https://${viewId}.test`, title: viewId } });
			return fixture.service.commitBind(target, { ticketId: prepared.ticketId });
		};
		const listed = async (target: object = connection) => (await fixture.service.listBindings(target)).map(binding => `${binding.pageId}${binding.additional ? '+' : ''}`);
		const generationOf = async (viewId: string) => (await fixture.service.listBindings(connection)).find(binding => binding.pageId === viewId)!.generation;
		const defaultTab = () => (Reflect.get(fixture.service, '_defaultTabId') as (token: string) => string | undefined).call(fixture.service, 'token');
		const usable = (viewId: string) => (Reflect.get(fixture.service, '_scopeBinding') as (token: string, tabId: string) => unknown).call(fixture.service, 'token', viewId) !== undefined;
		return { fixture, connection, sync, share, listed, generationOf, defaultTab, usable };
	}

	test('a page the pane can no longer use (its space changed, or its view is gone) is never promoted to current', async () => {
		const { fixture, connection, sync, share, listed, generationOf } = await setup();
		await sync(connection, { paneSpace: 'space-a', viewSpace: 'space-a' });
		await share('view-a');
		await share('view-b');
		// ペインだけが別のスペースへ移った manifest が先に届き、その後で current が外れた
		await sync(connection, { paneSpace: 'space-b', viewSpace: 'space-a' });
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-b')), true);
		const afterPaneMoved = await listed();

		// 繰り上がった後でそのビューが消えた（renderer の片付けは繰り上げ前の世代しか知らない）
		await sync(connection, { paneSpace: 'space-a', viewSpace: 'space-a' });
		await share('view-c');
		await share('view-d');
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-d')), true);
		const promoted = await listed();
		await sync(connection, { paneSpace: 'space-a', viewSpace: 'space-a', views: views.filter(viewId => viewId !== 'view-c') });
		assert.deepStrictEqual({ afterPaneMoved, promoted, afterViewGone: await listed(), throttled: fixture.coordinator.bindingCount }, {
			afterPaneMoved: [],
			promoted: ['view-c'],
			afterViewGone: [],
			throttled: 0,
		});
	});

	// devtools の道具は世代を見る。繰り上げ・再共有でそのタブの世代が変わっても、tab_id での呼び出しが通り続けること
	test('devtools tools keep working on a tab_id page after it is promoted to current and after it is shared again', async () => {
		const { fixture, connection, share, generationOf } = await setup();
		const coordinator = new ParadisDevtoolsGenerationCoordinator(() => undefined);
		Reflect.set(fixture.service, '_devtoolsGenerationCoordinator', coordinator);
		Reflect.set(fixture.service, '_port', 1);
		Reflect.set(fixture.service, '_devtoolsProxy', {
			retire: () => undefined,
			isProxiedTool: async () => true,
			tryCallTool: async () => ({ content: [{ type: 'text', text: 'snapshot' }] }),
		});
		const scoped = () => (Reflect.get(fixture.service, '_scopeToolCall') as (lease: unknown, args: unknown) => { lease: unknown })
			.call(fixture.service, fixture.service.captureIngressLease('token'), { tab_id: 'view-a' }).lease;
		const callTool = async () => {
			const result = await (Reflect.get(fixture.service, '_callDevtoolsTool') as (lease: unknown, name: string, args: unknown, signal: undefined, handoff: boolean) => Promise<{ content: { text: string }[] }>)
				.call(fixture.service, scoped(), 'take_snapshot', {}, undefined, false);
			return result.content[0].text;
		};
		const tabKey = paradisAgentTabScopeKey('token', 'view-a');
		const generationIsCurrent = async () => coordinator.isCurrentGeneration(tabKey, await generationOf('view-a'));
		await share('view-a');
		await share('view-b');
		const beforePromotion = await callTool();
		fixture.gatewayCalls.length = 0;
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-b')), true);
		const afterPromotion = { tool: await callTool(), current: await generationIsCurrent() };
		await share('view-c');
		await callTool();
		await share('view-a');
		const afterReshare = { tool: await callTool(), current: await generationIsCurrent() };
		assert.deepStrictEqual({
			beforePromotion, afterPromotion, afterReshare,
			// ゲートウェイの接続は切らない
			closed: fixture.gatewayCalls.filter(call => call.token === tabKey),
		}, {
			beforePromotion: 'snapshot',
			afterPromotion: { tool: 'snapshot', current: true },
			afterReshare: { tool: 'snapshot', current: true },
			closed: [],
		});
		coordinator.dispose();
	});

	// 取り出し口を付けるのは、道具が「保存した」と結果の欄で知らせたファイルだけ。結果の文章は見ない
	test('offers a screenshot for download only when the tool itself reports the saved file, and only from its temporary folder', async () => {
		const root = mkdtempSync(join(tmpdir(), 'paradis-screenshot-service-'));
		try {
			const temporary = join(root, 'temporary');
			mkdirSync(join(temporary, 'chrome-devtools-mcp-a'), { recursive: true });
			const saved = join(temporary, 'chrome-devtools-mcp-a', 'screenshot.png');
			writeFileSync(saved, 'saved image');
			const elsewhere = join(root, 'elsewhere.png');
			writeFileSync(elsewhere, 'another file');
			const link = join(temporary, 'link.png');
			symlinkSync(elsewhere, link);

			const { fixture, share } = await setup();
			const coordinator = new ParadisDevtoolsGenerationCoordinator(() => undefined);
			let result: unknown;
			Reflect.set(fixture.service, '_devtoolsGenerationCoordinator', coordinator);
			Reflect.set(fixture.service, '_port', 1);
			Reflect.set(fixture.service, '_screenshotHandoff', new ParadisScreenshotHandoff(() => 'fetch-id'));
			Reflect.set(fixture.service, '_devtoolsProxy', {
				retire: () => undefined,
				isProxiedTool: async () => true,
				tryCallTool: async () => result,
				ensureTemporaryDirectory: () => temporary,
			});
			await share('view-a');
			const call = async (text: string, extra: object = {}, args: object = {}) => {
				result = { content: [{ type: 'text', text }], ...extra };
				const returned = await (Reflect.get(fixture.service, '_callDevtoolsTool') as (lease: unknown, name: string, args: unknown) => Promise<{ content: { text: string }[]; _meta?: unknown }>)
					.call(fixture.service, fixture.service.captureIngressLease('token'), 'take_screenshot', args);
				return { offered: returned.content.some(part => part.text.includes('/paradis-mcp/screenshot/fetch-id')), meta: returned._meta };
			};
			const reported = (path: string) => ({ _meta: { [PARADIS_SAVED_FILE_META_KEY]: path } });

			assert.deepStrictEqual({
				textOnly: await call(`Saved screenshot to ${elsewhere}.`),
				textOfError: await call(`Saved screenshot to ${saved}.`, { isError: true }),
				reportedSave: await call(`Saved screenshot to ${saved}.`, reported(saved)),
				reportedOutside: await call(`Saved screenshot to ${elsewhere}.`, reported(elsewhere), { filePath: elsewhere }),
				reportedLink: await call(`Saved screenshot to ${link}.`, reported(link)),
			}, {
				textOnly: { offered: false, meta: undefined },
				textOfError: { offered: false, meta: undefined },
				reportedSave: { offered: true, meta: undefined },
				reportedOutside: { offered: false, meta: undefined },
				reportedLink: { offered: false, meta: undefined },
			});
			coordinator.dispose();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	// 確かめられない（再読み込みの途中で manifest がまだ無い）ときは、2 枚目以降を消さずに繰り上げを見送り、
	// manifest が揃ったら繰り上げる
	test('keeps the other shared pages when they cannot be checked yet, and promotes one once the manifest arrives', async () => {
		const { fixture, sync, share } = await setup();
		await share('view-a');
		await share('view-b');
		const reloaded = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', reloaded), true);
		// current のビューが消えたと main が知らせた（再読み込みの途中）
		(Reflect.get(fixture.service, '_retireBindingsForUnavailableExactView') as (descriptor: unknown) => void).call(fixture.service, viewOf('view-b'));
		const pending = {
			current: fixture.bindings.get('token')?.pageId,
			kept: [...(Reflect.get(fixture.service, '_agentTabGrants') as Map<string, Map<string, unknown>>).get('token')?.keys() ?? []],
		};
		await sync(reloaded, { views: views.filter(viewId => viewId !== 'view-b') });
		assert.deepStrictEqual({ pending, current: fixture.bindings.get('token')?.pageId }, {
			pending: { current: undefined, kept: ['view-a'] },
			current: 'view-a',
		});
	});

	test('a tab the agent opened keeps working by tab_id after the user shares it, shares another page, and stops sharing it', async () => {
		const { fixture, connection, share, listed, generationOf, usable } = await setup();
		const grant = () => fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } });
		assert.strictEqual(await grant(), true);
		await share('agent-tab');
		await share('view-b');
		const whileShared = { listed: await listed(), agentTabs: (await fixture.service.listAgentTabGrants(connection)).map(entry => entry.pageId) };
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('agent-tab')), true);
		assert.deepStrictEqual({
			whileShared,
			listed: await listed(),
			agentTabs: (await fixture.service.listAgentTabGrants(connection)).map(entry => entry.pageId),
			usable: usable('agent-tab'),
		}, {
			whileShared: { listed: ['view-b', 'agent-tab+'], agentTabs: ['agent-tab'] },
			listed: ['view-b'],
			agentTabs: ['agent-tab'],
			usable: true,
		});
	});

	test('promoting a shared page keeps the connections that use it by tab_id, and a share does not take over a tab the agent selected', async () => {
		const { fixture, connection, share, generationOf, defaultTab } = await setup();
		await share('view-a');
		await share('view-b');
		const scopeToolCall = (args: unknown) => (Reflect.get(fixture.service, '_scopeToolCall') as (lease: unknown, args: unknown) => { ok: boolean })
			.call(fixture.service, fixture.service.captureIngressLease('token'), args);
		assert.strictEqual(scopeToolCall({ tab_id: 'view-a' }).ok, true);
		fixture.gatewayCalls.length = 0;
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-b')), true);
		const tabKey = paradisAgentTabScopeKey('token', 'view-a');
		const closedAfterPromotion = fixture.gatewayCalls.filter(call => call.token === tabKey);

		// エージェントが自分のタブを選んでいる間に、ユーザーが別のページを共有した
		assert.strictEqual(await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } }), true);
		Reflect.get(fixture.service, '_selectedTabs').set('token', 'agent-tab');
		await share('view-c');
		assert.deepStrictEqual({ closedAfterPromotion, current: defaultTab() }, { closedAfterPromotion: [], current: 'agent-tab' });
	});

	test('sharing a second page keeps the first one, and the newest page becomes the current tab', async () => {
		const { fixture, share, listed, defaultTab, usable } = await setup();
		await share('view-a');
		Reflect.get(fixture.service, '_selectedTabs').set('token', 'view-a');
		await share('view-b');
		assert.deepStrictEqual({
			listed: await listed(),
			current: defaultTab(),
			usable: [usable('view-a'), usable('view-b'), usable('view-c')],
			// 2 枚とも裏で描画を止めない
			throttled: fixture.coordinator.bindingCount,
		}, {
			listed: ['view-b', 'view-a+'],
			current: 'view-b',
			usable: [true, true, false],
			throttled: 2,
		});
	});

	test('unsharing the current page promotes the page shared most recently among the rest; unsharing another page keeps the current one', async () => {
		const { fixture, connection, share, listed, generationOf, defaultTab } = await setup();
		await share('view-a');
		await share('view-b');
		await share('view-c');
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-c')), true);
		const afterCurrent = { listed: await listed(), current: defaultTab() };
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-a')), true);
		assert.deepStrictEqual({ afterCurrent, afterOther: await listed(), current: defaultTab(), throttled: fixture.coordinator.bindingCount }, {
			afterCurrent: { listed: ['view-b', 'view-a+'], current: 'view-b' },
			afterOther: ['view-b'],
			current: 'view-b',
			throttled: 1,
		});
	});

	test('sharing an already shared page again makes it current without a second entry', async () => {
		const { share, listed, defaultTab } = await setup();
		await share('view-a');
		await share('view-b');
		await share('view-a');
		assert.deepStrictEqual({ listed: await listed(), current: defaultTab() }, { listed: ['view-a', 'view-b+'], current: 'view-a' });
	});

	test('a pane holds up to the user share limit apart from its own tabs, and unbinding the pane removes every shared page', async () => {
		const { fixture, connection, share, listed } = await setup();
		for (const viewId of views.slice(0, PARADIS_USER_SHARED_PAGE_LIMIT)) {
			await share(viewId);
		}
		await assert.rejects(share(views[PARADIS_USER_SHARED_PAGE_LIMIT]), /maximum number of shared pages/);
		// エージェントが自分で開くタブは別枠
		const granted = await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } });
		const countBefore = (await listed()).length;
		assert.strictEqual(await fixture.service.unbind(connection, 'token'), true);
		assert.deepStrictEqual({ granted, countBefore, after: await listed(), agentTabs: (await fixture.service.listAgentTabGrants(connection)).map(grant => grant.pageId) }, {
			granted: true,
			countBefore: PARADIS_USER_SHARED_PAGE_LIMIT,
			after: [],
			agentTabs: ['agent-tab'],
		});
	});

	test('a reloaded window keeps every shared page but drops the agent\'s own tabs', async () => {
		const { fixture, connection, sync, share, listed } = await setup();
		await share('view-a');
		await share('view-b');
		assert.strictEqual(await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } }), true);
		const reloaded = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', reloaded), true);
		await sync(reloaded);
		assert.deepStrictEqual({ listed: await listed(reloaded), agentTabs: await fixture.service.listAgentTabGrants(reloaded) }, {
			listed: ['view-b', 'view-a+'],
			agentTabs: [],
		});
	});

	const openedRequest = (viewId: string) => ({ revision: 1, token: 'token', viewId, pageInfo: { url: `https://${viewId}.test`, title: viewId } });

	test('a tab opened from a shared page, and a tab opened from that tab, are usable by tab_id until the page is unshared', async () => {
		const { fixture, connection, share, generationOf, usable } = await setup();
		await share('view-a');
		fixture.openers.set('opened-0', 'view-a');
		fixture.openers.set('opened-1', 'opened-0');
		const panes = await fixture.service.openerPanesOf(connection, 'opened-0');
		const granted = [await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')), await fixture.service.grantOpenedTab(connection, openedRequest('opened-1'))];
		const whileShared = { usable: [usable('opened-0'), usable('opened-1')], grants: (await fixture.service.listAgentTabGrants(connection)).map(grant => grant.pageId) };
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-a')), true);
		assert.deepStrictEqual({
			panes,
			granted,
			whileShared,
			afterUnshare: { usable: [usable('opened-0'), usable('opened-1')], grants: await fixture.service.listAgentTabGrants(connection) },
		}, {
			panes: ['token'],
			granted: ['granted', 'granted'],
			whileShared: { usable: [true, true], grants: ['opened-0', 'opened-1'] },
			afterUnshare: { usable: [false, false], grants: [] },
		});
	});

	test('a tab opened from a page, and the tab the agent opened it from, are no longer usable once that page or tab closes', async () => {
		const { fixture, connection, sync, share, usable } = await setup();
		await share('view-a');
		assert.strictEqual(await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } }), true);
		fixture.openers.set('opened-0', 'view-a');
		fixture.openers.set('opened-1', 'agent-tab');
		const granted = [await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')), await fixture.service.grantOpenedTab(connection, openedRequest('opened-1'))];
		// 共有したページとエージェントのタブが閉じた（manifest から消えた）
		await sync(connection, { views: views.filter(viewId => viewId !== 'view-a' && viewId !== 'agent-tab') });
		assert.deepStrictEqual({ granted, usable: [usable('opened-0'), usable('opened-1')], grants: await fixture.service.listAgentTabGrants(connection) }, {
			granted: ['granted', 'granted'],
			usable: [false, false],
			grants: [],
		});
	});

	test('the share mark ledger tells when no pane uses a marked tab any more, even across a renderer reload', async () => {
		const { fixture, connection, sync, share, generationOf } = await setup();
		await share('view-a');
		fixture.openers.set('opened-0', 'view-a');
		assert.strictEqual(await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')), 'granted');
		assert.strictEqual(await fixture.service.markOpenedTabShared(connection, 'opened-0'), true);
		const granted = await fixture.service.listOpenedTabShareMarks(connection);
		// 許可が控えに届く前に元のページの共有が外れた
		assert.strictEqual(await fixture.service.unbindIfCurrent(connection, 'token', await generationOf('view-a')), true);
		const afterUnshare = await fixture.service.listOpenedTabShareMarks(connection);
		const reloaded = {};
		assert.strictEqual(fixture.service.registerRendererConnection('window:1', reloaded), true);
		await sync(reloaded);
		const afterReload = await fixture.service.listOpenedTabShareMarks(reloaded);
		assert.strictEqual(await fixture.service.forgetOpenedTabShareMark(reloaded, 'opened-0'), true);
		assert.deepStrictEqual({ granted, afterUnshare, afterReload, forgotten: await fixture.service.listOpenedTabShareMarks(reloaded) }, {
			granted: [{ viewId: 'opened-0', inUse: true }],
			afterUnshare: [{ viewId: 'opened-0', inUse: false }],
			afterReload: [{ viewId: 'opened-0', inUse: false }],
			forgotten: [],
		});
	});

	test('when the share mark ledger of the window is full, the opened tab is not left usable without its mark', async () => {
		const { fixture, connection, share, usable } = await setup();
		await share('view-a');
		fixture.openers.set('opened-0', 'view-a');
		fixture.openers.set('opened-1', 'opened-0');
		assert.strictEqual(await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')), 'granted');
		assert.strictEqual(await fixture.service.grantOpenedTab(connection, openedRequest('opened-1')), 'granted');
		const marks = Reflect.get(fixture.service, '_openedTabShareMarks') as Map<string, Set<string>>;
		marks.set('window:1', new Set(Array.from({ length: PARADIS_EXACT_VIEW_BACKGROUND_THROTTLING_MAX_BINDINGS }, (_, index) => `marked-${index}`)));
		assert.deepStrictEqual({
			marked: await fixture.service.markOpenedTabShared(connection, 'opened-0'),
			usable: [usable('view-a'), usable('opened-0'), usable('opened-1')],
			grants: (await fixture.service.listAgentTabGrants(connection)).map(grant => grant.pageId),
		}, {
			marked: false,
			// 孫（opened-0 から開いた opened-1）も一緒に外れる
			usable: [true, false, false],
			grants: [],
		});
	});

	test('the note about a stopped DevTools child goes on the result of the tab chosen before the call, once', async () => {
		const { fixture, connection, share, defaultTab } = await setup();
		await share('view-a');
		assert.strictEqual(await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } }), true);
		const notes = new Map([[paradisAgentTabScopeKey('token', 'view-a'), 'Note: stopped']]);
		Reflect.set(fixture.service, '_devtoolsProxy', { retire: () => undefined, takeEvictionNote: (key: string) => { const note = notes.get(key); notes.delete(key); return note; } });
		const lease = { token: 'token' };
		const keyOf = (args: unknown) => (Reflect.get(fixture.service, '_evictionNoteKey') as (lease: object, args: unknown) => string | undefined).call(fixture.service, lease, args);
		const withNote = (key: string | undefined, result: unknown) => (Reflect.get(fixture.service, '_withEvictionNote') as (key: string | undefined, result: unknown) => unknown).call(fixture.service, key, result);
		// Decided before the call: the current tab (view-a) moves to agent-tab during the call
		const before = keyOf({});
		Reflect.get(fixture.service, '_selectedTabs').set('token', 'agent-tab');
		const result = { content: [{ type: 'text', text: 'ok' }] };
		assert.deepStrictEqual({
			before,
			current: defaultTab(),
			first: withNote(before, result),
			again: withNote(before, result),
			otherTab: keyOf({ tab_id: 'agent-tab' }),
			unknownTab: keyOf({ tab_id: 'not-mine' }),
		}, {
			before: paradisAgentTabScopeKey('token', 'view-a'),
			current: 'agent-tab',
			first: { content: [{ type: 'text', text: 'ok' }, { type: 'text', text: 'Note: stopped' }] },
			again: result,
			otherTab: paradisAgentTabScopeKey('token', 'agent-tab'),
			unknownTab: undefined,
		});
	});

	test('a tab is not shared when its opener is unknown or not usable by the pane', async () => {
		const { fixture, connection, share } = await setup();
		await share('view-a');
		fixture.openers.set('opened-1', 'view-b');
		assert.deepStrictEqual({
			unknownPanes: await fixture.service.openerPanesOf(connection, 'opened-0'),
			unknown: await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')),
			notUsablePanes: await fixture.service.openerPanesOf(connection, 'opened-1'),
			notUsable: await fixture.service.grantOpenedTab(connection, openedRequest('opened-1')),
			grants: await fixture.service.listAgentTabGrants(connection),
		}, { unknownPanes: [], unknown: 'notEligible', notUsablePanes: [], notUsable: 'notEligible', grants: [] });
	});

	test('opened tabs have their own limit apart from the agent\'s own tabs, and the ones over it are remembered for list_browser_tabs', async () => {
		const { fixture, connection, share, usable } = await setup();
		await share('view-a');
		const results: string[] = [];
		for (let index = 0; index <= PARADIS_OPENED_TAB_LIMIT; index++) {
			// 短い間の連続の上限には当たらない間隔で開く
			fixture.clock.now += PARADIS_OPENED_TAB_BURST_WINDOW_MS;
			fixture.openers.set(`opened-${index}`, 'view-a');
			results.push(await fixture.service.grantOpenedTab(connection, openedRequest(`opened-${index}`)));
		}
		const agentTab = await fixture.service.grantAgentTab(connection, { revision: 1, token: 'token', viewId: 'agent-tab', pageInfo: { url: 'https://agent.test', title: 'agent' } });
		const skipped = (Reflect.get(fixture.service, '_skippedOpenedTabIds') as (token: string) => string[]).call(fixture.service, 'token');
		assert.deepStrictEqual({
			granted: results.filter(result => result === 'granted').length,
			last: results[PARADIS_OPENED_TAB_LIMIT],
			agentTab,
			skipped,
			overLimitUsable: usable(`opened-${PARADIS_OPENED_TAB_LIMIT}`),
		}, {
			granted: PARADIS_OPENED_TAB_LIMIT,
			last: 'limitReached',
			agentTab: true,
			skipped: [`opened-${PARADIS_OPENED_TAB_LIMIT}`],
			overLimitUsable: false,
		});
	});

	test('granting an opened tab again for a new view of the same tab does not count toward the burst limit', async () => {
		const { fixture, connection, share } = await setup();
		await share('view-a');
		let lease = 0;
		fixture.setResolveExact(async args => args[1] === 'opened-0'
			? Object.freeze({ windowId: 1, viewId: 'opened-0', targetId: 'target-opened-0', viewLease: `lease-opened-0-${lease++}` })
			: viewOf(args[1] as string));
		fixture.openers.set('opened-0', 'view-a');
		const again: string[] = [];
		for (let index = 0; index <= PARADIS_OPENED_TAB_BURST_LIMIT; index++) {
			again.push(await fixture.service.grantOpenedTab(connection, openedRequest('opened-0')));
		}
		fixture.openers.set('opened-1', 'view-a');
		assert.deepStrictEqual({ again: again.every(result => result === 'granted'), another: await fixture.service.grantOpenedTab(connection, openedRequest('opened-1')) }, { again: true, another: 'granted' });
	});

	test('a page that opens many tabs at once gets only some of them shared, and more after a while', async () => {
		const { fixture, connection, share, usable } = await setup();
		await share('view-a');
		const grant = async (index: number) => {
			fixture.openers.set(`opened-${index}`, 'view-a');
			return fixture.service.grantOpenedTab(connection, openedRequest(`opened-${index}`));
		};
		const burst: string[] = [];
		for (let index = 0; index <= PARADIS_OPENED_TAB_BURST_LIMIT; index++) {
			burst.push(await grant(index));
		}
		fixture.clock.now += PARADIS_OPENED_TAB_BURST_WINDOW_MS;
		const later = await grant(PARADIS_OPENED_TAB_BURST_LIMIT + 1);
		const skipped = (Reflect.get(fixture.service, '_skippedOpenedTabIds') as (token: string) => string[]).call(fixture.service, 'token');
		assert.deepStrictEqual({
			granted: burst.filter(result => result === 'granted').length,
			last: burst[PARADIS_OPENED_TAB_BURST_LIMIT],
			later,
			skipped,
			overBurstUsable: usable(`opened-${PARADIS_OPENED_TAB_BURST_LIMIT}`),
		}, {
			granted: PARADIS_OPENED_TAB_BURST_LIMIT,
			last: 'burstLimited',
			later: 'granted',
			skipped: [`opened-${PARADIS_OPENED_TAB_BURST_LIMIT}`],
			overBurstUsable: false,
		});
	});
});

