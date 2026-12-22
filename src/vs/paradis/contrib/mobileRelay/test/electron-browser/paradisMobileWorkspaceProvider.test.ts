/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

import * as assert from 'assert';
import { DeferredPromise, RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableMap } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ParadisPrStatusRefresher } from '../../../workspaceSwitch/browser/paradisPrStatusRefresher.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ParadisMobileRelayRendererLifecycle } from '../../electron-browser/paradisMobileRelayRendererLifecycle.js';
import { IParadisMobileWarmLeaseScheduler, ParadisMobileWarmLeaseProvider, ParadisMobileWorkspaceProvider, paradisIsSgrMouseEncodingActive, paradisResolveLocalAgentPaneCwd, paradisScreenShowsMarker } from '../../electron-browser/paradisMobileWorkspaceProvider.js';
import { parseParadisMobileWarmLeaseRequest } from '../../common/paradisMobileProtocol.js';
import { configureParadisDiagnosticReporter } from '../../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisWorkspaceRepository, IParadisWorktree } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisPrStatus } from '../../../workspaceSwitch/common/paradisWorktreeCreate.js';

class TestWarmLeaseScheduler implements IParadisMobileWarmLeaseScheduler {
	private scheduled = false;

	constructor(private readonly runner: () => void) { }

	schedule(): void {
		this.scheduled = true;
	}

	cancel(): void {
		this.scheduled = false;
	}

	fire(): void {
		if (!this.scheduled) {
			return;
		}
		this.scheduled = false;
		this.runner();
	}

	dispose(): void {
		this.cancel();
	}
}

function warmRequest(t: 'usageWarmLease' | 'spaceDiskWarmLease', leaseId: string, active: boolean) {
	return {
		t,
		leaseId,
		active,
		desktopEpoch: 'desktop-epoch',
		windowId: 7,
		rendererGeneration: 11,
	} as const;
}

class StatePushMetricsTimer {
	private callback: (() => void) | undefined;
	readonly callbacks: Array<() => void> = [];
	readonly intervals: number[] = [];

	cancel(): void {
		this.callback = undefined;
	}

	cancelAndSet(callback: () => void, interval: number): void {
		this.callback = callback;
		this.callbacks.push(callback);
		this.intervals.push(interval);
	}

	fire(): void {
		this.callback?.();
	}

	fireQueued(index: number): void {
		this.callbacks[index]?.();
	}

	get active(): boolean {
		return this.callback !== undefined;
	}
}

interface IStatePushMetricsProviderFixture {
	setStatePushMetricsEnabled(enabled: boolean): void;
}

class RecordingStatePushMetricsProvider {
	readonly enabledCalls: boolean[] = [];
	readonly syncEnabledCalls: boolean[] = [];

	constructor(private readonly events?: string[]) {
	}

	setStatePushMetricsEnabled(enabled: boolean): void {
		this.events?.push(`metrics:${enabled}`);
		this.enabledCalls.push(enabled);
	}

	setStateSyncEnabled(enabled: boolean): void {
		this.syncEnabledCalls.push(enabled);
	}
}

function createStatePushMetricsProviderFixture(): { provider: IStatePushMetricsProviderFixture; timer: StatePushMetricsTimer; logs: string[]; state: { pushStateCalls: number; pushStateSkipped: number; snapshotMetrics: Map<string, { count: number; maxChars: number; totalChars: number }> } } {
	const timer = new StatePushMetricsTimer();
	const logs: string[] = [];
	const initialState = {
		pushStateCalls: 0,
		pushStateSkipped: 0,
		snapshotMetrics: new Map<string, { count: number; maxChars: number; totalChars: number }>(),
	};
	const provider = Object.assign(Object.create(ParadisMobileWorkspaceProvider.prototype) as object, {
		statePushMetricsTimer: timer,
		statePushMetricsEnabled: false,
		statePushMetricsGeneration: 0,
		...initialState,
		lastPushedSnapshot: undefined,
		allInstances: () => [],
		logService: { info: (message: string) => logs.push(message) },
	}) as unknown as IStatePushMetricsProviderFixture;
	const state = provider as unknown as IStatePushMetricsProviderFixture & typeof initialState;
	return { provider, timer, logs, state };
}

suite('ParadisMobileWorkspaceProvider', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('uses shell-integration cwd when available', async () => {
		assert.strictEqual(await paradisResolveLocalAgentPaneCwd({
			remoteAuthority: undefined,
			getCwdResource: async () => URI.file('/workspace/detected'),
			getSpeculativeCwd: async () => '/workspace/speculative',
		}), URI.file('/workspace/detected').fsPath);
	});

	test('falls back to speculative cwd for a local terminal without shell integration', async () => {
		assert.strictEqual(await paradisResolveLocalAgentPaneCwd({
			remoteAuthority: undefined,
			getCwdResource: async () => undefined,
			getSpeculativeCwd: async () => '/workspace/naive',
		}), '/workspace/naive');
	});

	test('does not report a local path for a remote terminal', async () => {
		// getCwdResource は接続先の cwd も file: にして手元で exists する（SSH の接続先のパスを手元で stat し続けた）
		const lookups: string[] = [];
		assert.strictEqual(await paradisResolveLocalAgentPaneCwd({
			remoteAuthority: 'ssh-remote+host',
			getCwdResource: async () => { lookups.push('getCwdResource'); return URI.file('/home/example/project'); },
			getSpeculativeCwd: async () => { lookups.push('getSpeculativeCwd'); return '/remote/workspace'; },
		}), undefined);
		assert.deepStrictEqual(lookups, []);
	});

	test('batches agent pane syncs for cwd changes into one per 500ms', () => runWithFakedTimers({}, async () => {
		const cwdChanged = new Emitter<string>();
		let pushes = 0;
		const fixture = Object.assign(Object.create(ParadisMobileWorkspaceProvider.prototype) as object, {
			terminalService: {
				instances: [{
					instanceId: 1,
					isDisposed: false,
					capabilities: {
						get: (capability: TerminalCapability) => capability === TerminalCapability.CwdDetection ? { onDidChangeCwd: cwdChanged.event } : undefined,
						onDidAddCapability: Event.None,
						onDidRemoveCapability: Event.None,
					},
					onDisposed: Event.None,
				}],
			},
			terminalGroupService: { paradisParkedGroups: [] },
			agentPaneCwdListeners: new DisposableMap<number>(),
			pushAgentPanes: async () => { pushes++; },
		}) as unknown as { refreshAgentPaneCwdListeners(): void; agentPaneCwdListeners: DisposableMap<number>; agentPaneCwdSyncScheduler: RunOnceScheduler; pushAgentPanes(): Promise<void> };
		fixture.agentPaneCwdSyncScheduler = new RunOnceScheduler(() => { void fixture.pushAgentPanes(); }, 500);
		fixture.refreshAgentPaneCwdListeners();

		const counts: number[] = [];
		for (let index = 0; index < 5; index++) {
			cwdChanged.fire(`/home/example/project-${index}`);
		}
		counts.push(pushes);
		await timeout(501);
		counts.push(pushes);
		cwdChanged.fire('/home/example/project');
		await timeout(501);
		counts.push(pushes);
		assert.deepStrictEqual(counts, [0, 1, 2]);

		fixture.agentPaneCwdSyncScheduler.dispose();
		fixture.agentPaneCwdListeners.dispose();
		cwdChanged.dispose();
	}));

	test('batches event-driven agent pane syncs into one per 500ms', () => runWithFakedTimers({}, async () => {
		let pushes = 0;
		const fixture = Object.assign(Object.create(ParadisMobileWorkspaceProvider.prototype) as object, {
			pushAgentPanes: async () => { pushes++; },
		}) as unknown as { pushAgentPanesSoon(): void; agentPaneCwdSyncScheduler: RunOnceScheduler; pushAgentPanes(): Promise<void> };
		fixture.agentPaneCwdSyncScheduler = new RunOnceScheduler(() => { void fixture.pushAgentPanes(); }, 500);

		const counts: number[] = [];
		for (let index = 0; index < 5; index++) {
			fixture.pushAgentPanesSoon();
		}
		counts.push(pushes);
		await timeout(501);
		counts.push(pushes);
		assert.deepStrictEqual(counts, [0, 1]);

		fixture.agentPaneCwdSyncScheduler.dispose();
	}));

	suite('モバイル連携が無効・オフラインの間の state 送信', () => {
		interface IStateSyncFixture {
			pushState(force?: boolean): void;
			pushStateSoon(): void;
			setStateSyncEnabled(enabled: boolean): void;
			setMobileOnline(online: boolean): void;
			setConfirmedAgentPaneTokens(tokens: readonly string[]): void;
			setProvisionalAgentPaneToken(token: string, active: boolean): void;
			stateUrgentPending: boolean;
		}

		/** `pushStateNow`（組み立てと送信）だけを差し替え、集約と 5 秒のまとめは本物を使う。 */
		function createStateSyncFixture(): { fixture: IStateSyncFixture; sends: boolean[]; branches: { count: number } } {
			const sends: boolean[] = [];
			const branches = { count: 0 };
			const fixture = Object.assign(Object.create(ParadisMobileWorkspaceProvider.prototype) as object, {
				stateSyncEnabled: false,
				statePendingWhileDisabled: false,
				stateUrgentPending: false,
				branchesStale: false,
				mobileOnline: false,
				confirmedAgentPaneTokens: new Set<string>(),
				provisionalAgentPaneTokens: new Set<string>(),
				pushStateNow: (force: boolean) => { fixture.stateUrgentPending = false; sends.push(force); },
				refreshBranches: () => { branches.count++; },
			}) as unknown as IStateSyncFixture;
			Object.assign(fixture, {
				pushStateScheduler: store.add(new RunOnceScheduler(() => fixture.pushState(), 100)),
				pushStateCosmeticScheduler: store.add(new RunOnceScheduler(() => fixture.pushState(), 500)),
				offlineStatePushScheduler: store.add(new RunOnceScheduler(() => (fixture as unknown as { pushStateNow(force: boolean): void }).pushStateNow(false), 5_000)),
				prStatusScheduler: store.add(new RunOnceScheduler(() => { }, 60_000)),
			});
			return { fixture, sends, branches };
		}

		test('無効の間はイベント起点の送信をせず、有効へ転じたら 1 回だけまとめて送る', () => runWithFakedTimers({}, async () => {
			const { fixture, sends } = createStateSyncFixture();
			fixture.pushState();
			fixture.pushState();
			await timeout(5_001);
			const whileDisabled = [...sends];
			fixture.pushState(true);
			const forced = [...sends];
			fixture.pushState();
			fixture.setStateSyncEnabled(true);
			// オフラインなので、有効へ戻した後の送信も 5 秒のまとめに乗る
			await timeout(5_101);
			assert.deepStrictEqual({ whileDisabled, forced, sends }, { whileDisabled: [], forced: [true], sends: [true, false] });
		}));

		test('オフラインの 5 秒の予約を残したまま無効にしても、有効へ戻したときに送る', () => runWithFakedTimers({}, async () => {
			const { fixture, sends } = createStateSyncFixture();
			fixture.setStateSyncEnabled(true);
			fixture.pushState();
			fixture.setStateSyncEnabled(false);
			await timeout(5_001);
			const whileDisabled = [...sends];
			fixture.setStateSyncEnabled(true);
			// オフラインなので、有効へ戻した後の送信も 5 秒のまとめに乗る
			await timeout(5_101);
			assert.deepStrictEqual({ whileDisabled, sends }, { whileDisabled: [], sends: [false] });
		}));

		test('オフラインの間は 5 秒に 1 回へまとめ、オンラインへ転じたら待たせていた分をすぐ送る', () => runWithFakedTimers({}, async () => {
			const { fixture, sends } = createStateSyncFixture();
			fixture.setStateSyncEnabled(true);
			for (let index = 0; index < 5; index++) {
				fixture.pushState();
			}
			const beforeInterval = sends.length;
			await timeout(5_001);
			const afterInterval = sends.length;
			fixture.pushState();
			fixture.setMobileOnline(true);
			await timeout(101);
			const afterOnline = sends.length;
			fixture.pushState();
			assert.deepStrictEqual({ beforeInterval, afterInterval, afterOnline, sends }, { beforeInterval: 0, afterInterval: 1, afterOnline: 2, sends: [false, false, false] });
		}));

		test('初期化の順（pushState(true) → getStatus の待ち → setMobileOnline）でも、待ちの間の変化を捨てない', () => runWithFakedTimers({}, async () => {
			const { fixture, sends } = createStateSyncFixture();
			fixture.setStateSyncEnabled(true);
			fixture.pushState(true);
			fixture.pushStateSoon();
			await timeout(101);
			fixture.setMobileOnline(true);
			await timeout(5_001);
			assert.deepStrictEqual(sends, [true, false]);
		}));

		test('オフラインでも、通知の材料（エージェント端末のトークン）の変化は 5 秒待たずに送る', () => runWithFakedTimers({}, async () => {
			const { fixture, sends } = createStateSyncFixture();
			fixture.setStateSyncEnabled(true);
			fixture.setConfirmedAgentPaneTokens(['token-a']);
			await timeout(101);
			const afterConfirmed = [...sends];
			fixture.setProvisionalAgentPaneToken('token-b', true);
			await timeout(101);
			const afterProvisional = [...sends];
			fixture.pushStateSoon();
			await timeout(101);
			assert.deepStrictEqual({ afterConfirmed, afterProvisional, sends, urgent: fixture.stateUrgentPending }, { afterConfirmed: [false], afterProvisional: [false, false], sends: [false, false], urgent: false });
		}));
	});

	suite('質問が描かれたかの照合', () => {
		test('折り返しの改行と空白を無視して目印を探す', () => {
			// ターミナルは幅で折り返し、境目に改行が入る。Para Code は2Dグリッドで狭いペインが
			// 常態なので、素朴な部分一致だと日本語ラベルはほぼ必ず外れる。
			assert.deepStrictEqual({
				wrapped: paradisScreenShowsMarker('❯ 1. キャッシュ\nを使う\n  2. 作り直す', 'キャッシュを使う'),
				spaced: paradisScreenShowsMarker('❯ 1. Use the cached build', 'Usethecached'),
				absent: paradisScreenShowsMarker('❯ 1. まったく別の選択肢', 'キャッシュを使う'),
				empty: paradisScreenShowsMarker('', 'Alpha'),
			}, {
				wrapped: true,
				spaced: true,
				absent: false,
				empty: false,
			});
		});
	});

	suite('SGRマウスホイールの符号化判定', () => {
		function fakeRaw(activeEncoding: unknown) {
			return { _core: { _inputHandler: { _mouseStateService: { activeEncoding } } } } as unknown as Parameters<typeof paradisIsSgrMouseEncodingActive>[0];
		}

		test('activeEncodingがSGRのときだけtrue', () => {
			assert.deepStrictEqual({
				sgr: paradisIsSgrMouseEncodingActive(fakeRaw('SGR')),
				sgrPixels: paradisIsSgrMouseEncodingActive(fakeRaw('SGR_PIXELS')),
				legacyDefault: paradisIsSgrMouseEncodingActive(fakeRaw('DEFAULT')),
				missingInputHandler: paradisIsSgrMouseEncodingActive({ _core: {} } as unknown as Parameters<typeof paradisIsSgrMouseEncodingActive>[0]),
				missingCore: paradisIsSgrMouseEncodingActive({} as unknown as Parameters<typeof paradisIsSgrMouseEncodingActive>[0]),
			}, {
				sgr: true,
				sgrPixels: false,
				legacyDefault: false,
				missingInputHandler: false,
				missingCore: false,
			});
		});
	});

	suite('モバイルスワイプのスクロール変換', () => {
		interface IHandleTerminalScrollFixture {
			handleTerminalScroll(instance: unknown, msg: { dir: 'up' | 'down'; lines: number }): Promise<void>;
		}

		function createScrollFixture(): IHandleTerminalScrollFixture {
			return Object.create(ParadisMobileWorkspaceProvider.prototype) as unknown as IHandleTerminalScrollFixture;
		}

		/**
		 * `xterm` が `undefined` なら未初期化端末を模す。それ以外は、SGRが効いているかを
		 * `activeEncoding` で、行数計算に使う画面の行数を `rows` で指定する。
		 */
		function fakeInstance(xtermState: { activeEncoding?: string; applicationCursorKeysMode?: boolean; rows?: number } | undefined) {
			const sent: { text: string; execute: boolean }[] = [];
			return {
				instance: {
					xterm: xtermState === undefined ? undefined : {
						raw: {
							rows: xtermState.rows ?? 24,
							modes: { applicationCursorKeysMode: xtermState.applicationCursorKeysMode === true },
							_core: { _inputHandler: { _mouseStateService: { activeEncoding: xtermState.activeEncoding } } },
						},
					},
					sendText: async (text: string, execute: boolean) => { sent.push({ text, execute }); },
				},
				sent,
			};
		}

		test('SGR確認済みなら実物のマウスホイールを送る（矢印キーは無視されるため）。行数はホイール刻みへ換算する', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: 'SGR', rows: 30 });
			await provider.handleTerminalScroll(instance, { dir: 'up', lines: 6 });
			// 座標は入力欄があるカーソル位置ではなく画面中央（col 1, row = rows/2）を指す。
			// 行数はTERM_SCROLL_LINES_PER_WHEEL_TICK(3)で割ってホイール刻み数にする: 6/3=2。
			assert.deepStrictEqual(sent, [{ text: '\x1b[<64;1;15M'.repeat(2), execute: false }]);
		});

		test('下スワイプはボタン65、換算後も最低1刻みは送る', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: 'SGR', rows: 10 });
			await provider.handleTerminalScroll(instance, { dir: 'down', lines: 1 });
			assert.deepStrictEqual(sent, [{ text: '\x1b[<65;1;5M', execute: false }]);
		});

		test('行数はSGR換算前にTERM_SCROLL_MAX_LINES(40)で頭打ちにする（受信側の多重防御と同じ上限）', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: 'SGR', rows: 24 });
			await provider.handleTerminalScroll(instance, { dir: 'down', lines: 999 });
			// min(999, 40) / 3 を切り上げ = 14刻み。
			assert.deepStrictEqual(sent, [{ text: '\x1b[<65;1;12M'.repeat(14), execute: false }]);
		});

		test('SGRが確認できない（legacyエンコーディング）ときは従来どおり矢印キーへ変換する', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: 'DEFAULT' });
			await provider.handleTerminalScroll(instance, { dir: 'up', lines: 2 });
			assert.deepStrictEqual(sent, [{ text: '\x1b[A\x1b[A', execute: false }]);
		});

		test('マウストラッキング自体が無いときも矢印キーへ変換する', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: undefined });
			await provider.handleTerminalScroll(instance, { dir: 'up', lines: 2 });
			assert.deepStrictEqual(sent, [{ text: '\x1b[A\x1b[A', execute: false }]);
		});

		test('アプリケーションカーソルキーモード中はSS3で矢印を送る', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance({ activeEncoding: 'DEFAULT', applicationCursorKeysMode: true });
			await provider.handleTerminalScroll(instance, { dir: 'down', lines: 1 });
			assert.deepStrictEqual(sent, [{ text: '\x1bOB', execute: false }]);
		});

		test('xtermが無い（未初期化）ときも矢印キーへ落ちる', async () => {
			const provider = createScrollFixture();
			const { instance, sent } = fakeInstance(undefined);
			await provider.handleTerminalScroll(instance, { dir: 'up', lines: 1 });
			assert.deepStrictEqual(sent, [{ text: '\x1b[A', execute: false }]);
		});
	});

	suite('warm lease bridge', () => {
		test('accepts only the exact generation-bound wire payload', () => {
			const valid = warmRequest('usageWarmLease', 'lease-1', true);
			assert.deepStrictEqual(parseParadisMobileWarmLeaseRequest(valid), { kind: 'valid', request: valid });
			for (const malformed of [
				{ ...valid, extra: true },
				{ ...valid, rendererGeneration: undefined },
				{ ...valid, desktopEpoch: '' },
				{ ...valid, leaseId: 'bad owner' },
				{ ...valid, active: 1 },
			]) {
				assert.deepStrictEqual(parseParadisMobileWarmLeaseRequest(malformed), { kind: 'invalid' });
			}
			assert.deepStrictEqual(parseParadisMobileWarmLeaseRequest({ t: 'usage', id: 'foreground' }), { kind: 'not-warm' });
		});

		test('namespaces owners and renews one owner without consuming another slot', async () => {
			const calls: { resource: string; ownerId: string; active: boolean }[] = [];
			const provider = new ParadisMobileWarmLeaseProvider(
				(ownerId, active) => { calls.push({ resource: 'ccusage', ownerId, active }); return Promise.resolve(); },
				(ownerId, active) => { calls.push({ resource: 'spaceDisk', ownerId, active }); return Promise.resolve(); },
			);
			try {
				await provider.setLease('mobile-a', warmRequest('usageWarmLease', 'lease-1', true));
				await provider.setLease('mobile-a', warmRequest('usageWarmLease', 'lease-1', true));
				await provider.setLease('mobile-b', warmRequest('spaceDiskWarmLease', 'lease-1', true));
				assert.deepStrictEqual(calls, [
					{ resource: 'ccusage', ownerId: 'mobile-a:ccusage:lease-1', active: true },
					{ resource: 'ccusage', ownerId: 'mobile-a:ccusage:lease-1', active: true },
					{ resource: 'spaceDisk', ownerId: 'mobile-b:spaceDisk:lease-1', active: true },
				]);
			} finally {
				provider.dispose();
			}
		});

		test('purges expired owners before the 128 owner cap and releases on expiry and dispose', async () => {
			let now = 0;
			let scheduler!: TestWarmLeaseScheduler;
			const calls: { ownerId: string; active: boolean }[] = [];
			const provider = new ParadisMobileWarmLeaseProvider(
				(ownerId, active) => { calls.push({ ownerId, active }); return Promise.resolve(); },
				(ownerId, active) => { calls.push({ ownerId, active }); return Promise.resolve(); },
				() => now,
				runner => scheduler = new TestWarmLeaseScheduler(runner),
			);
			await provider.setLease('expired-mobile', warmRequest('usageWarmLease', 'expired', true));
			now = 900_001;
			for (let index = 0; index < 128; index++) {
				await provider.setLease(`mobile-${index}`, warmRequest('usageWarmLease', `lease-${index}`, true));
			}
			await provider.setLease('overflow-mobile', warmRequest('usageWarmLease', 'overflow', true));
			assert.strictEqual(calls.filter(call => call.active).length, 129);
			assert.deepStrictEqual(calls.find(call => call.ownerId === 'expired-mobile:ccusage:expired' && !call.active), {
				ownerId: 'expired-mobile:ccusage:expired', active: false,
			});
			now = 1_800_002;
			scheduler.fire();
			await Promise.resolve();
			provider.dispose();
			await Promise.resolve();
			assert.strictEqual(calls.filter(call => !call.active).length, 129);
		});

		test('counts never-settling retiring operations in a resource-scoped owner quota', async () => {
			const pending = new Promise<void>(() => { });
			const calls: { resource: string; active: boolean }[] = [];
			const provider = new ParadisMobileWarmLeaseProvider(
				(_ownerId, active) => { calls.push({ resource: 'ccusage', active }); return pending; },
				(_ownerId, active) => { calls.push({ resource: 'spaceDisk', active }); return Promise.resolve(); },
			);

			for (let index = 0; index < 128; index++) {
				void provider.setLease(`mobile-${index}`, warmRequest('usageWarmLease', `lease-${index}`, true));
			}
			for (let index = 0; index < 128; index++) {
				void provider.setLease(`mobile-${index}`, warmRequest('usageWarmLease', `lease-${index}`, false));
			}
			void provider.setLease('overflow-mobile', warmRequest('usageWarmLease', 'overflow', true));
			await provider.setLease('space-mobile', warmRequest('spaceDiskWarmLease', 'independent', true));

			assert.deepStrictEqual({
				ccusageCalls: calls.filter(call => call.resource === 'ccusage').length,
				spaceDiskCalls: calls.filter(call => call.resource === 'spaceDisk').length,
			}, { ccusageCalls: 128, spaceDiskCalls: 1 });
			provider.dispose();
		});

		test('serializes a release behind a pending acquire', async () => {
			let finishAcquire!: () => void;
			const acquireBarrier = new Promise<void>(resolve => finishAcquire = resolve);
			const operations: string[] = [];
			const backendOwners = new Set<string>();
			const provider = new ParadisMobileWarmLeaseProvider(
				async (ownerId, active) => {
					operations.push(active ? 'acquire:start' : 'release');
					if (active) {
						await acquireBarrier;
						backendOwners.add(ownerId);
						operations.push('acquire:end');
					} else {
						backendOwners.delete(ownerId);
					}
				},
				() => Promise.resolve(),
			);
			const acquire = provider.setLease('mobile-a', warmRequest('usageWarmLease', 'slow', true));
			await Promise.resolve();
			const release = provider.setLease('mobile-a', warmRequest('usageWarmLease', 'slow', false));
			assert.deepStrictEqual(operations, ['acquire:start']);
			finishAcquire();
			await Promise.all([acquire, release]);
			assert.deepStrictEqual(operations, ['acquire:start', 'acquire:end', 'release']);
			assert.strictEqual(backendOwners.size, 0);
			provider.dispose();
		});

		test('serializes provider dispose behind a pending space disk acquire', async () => {
			let finishAcquire!: () => void;
			const acquireBarrier = new Promise<void>(resolve => finishAcquire = resolve);
			const operations: string[] = [];
			const provider = new ParadisMobileWarmLeaseProvider(
				() => Promise.resolve(),
				async (_ownerId, active) => {
					operations.push(active ? 'acquire:start' : 'release');
					if (active) {
						await acquireBarrier;
						operations.push('acquire:end');
					}
				},
			);
			const acquire = provider.setLease('mobile-a', warmRequest('spaceDiskWarmLease', 'slow', true));
			await Promise.resolve();
			provider.dispose();
			assert.deepStrictEqual(operations, ['acquire:start']);
			finishAcquire();
			await acquire;
			assert.deepStrictEqual(operations, ['acquire:start', 'acquire:end', 'release']);
		});

		test('reports failed backend actions and retries an acquire on the next mobile heartbeat', async () => {
			const acquireError = new Error('acquire unavailable');
			const releaseError = new Error('release unavailable');
			const calls: boolean[] = [];
			const failures: { operation: string; error: unknown; extra: Record<string, unknown> | undefined }[] = [];
			let failAcquire = true;
			configureParadisDiagnosticReporter((_scope, _feature, operation, error, extra) => failures.push({ operation, error, extra }));
			const provider = new ParadisMobileWarmLeaseProvider(
				async (_ownerId, active) => {
					calls.push(active);
					if (active && failAcquire) {
						failAcquire = false;
						throw acquireError;
					}
					if (!active) {
						throw releaseError;
					}
				},
				() => Promise.resolve(),
			);
			try {
				await provider.setLease('mobile-a', warmRequest('usageWarmLease', 'retry', true));
				assert.deepStrictEqual(calls, [true]);
				assert.deepStrictEqual(failures, [{
					operation: 'backend-acquire', error: acquireError,
					extra: { safe_action: 'acquire', safe_resource: 'ccusage' },
				}]);

				await provider.setLease('mobile-a', warmRequest('usageWarmLease', 'retry', true));
				assert.deepStrictEqual(calls, [true, true]);
				await provider.setLease('mobile-a', warmRequest('usageWarmLease', 'retry', false));
				assert.deepStrictEqual(failures, [
					{
						operation: 'backend-acquire', error: acquireError,
						extra: { safe_action: 'acquire', safe_resource: 'ccusage' },
					},
					{
						operation: 'backend-release', error: releaseError,
						extra: { safe_action: 'release', safe_resource: 'ccusage' },
					},
				]);
			} finally {
				provider.dispose();
				configureParadisDiagnosticReporter(() => { });
			}
		});
	});

	suite('state push metrics', () => {
		test('constructs the provider before synchronizing initially disabled renderer metrics', () => {
			const events: string[] = [];
			const focusHeartbeat = {
				setEnabled: (enabled: boolean) => events.push(`focus:${enabled}`),
				setEnabledAndSynchronize: (enabled: boolean) => events.push(`focus-shared:${enabled}`),
			};
			const lifecycle = new ParadisMobileRelayRendererLifecycle(
				focusHeartbeat,
				() => {
					events.push('provider');
					return new RecordingStatePushMetricsProvider(events);
				},
				false,
			);

			assert.deepStrictEqual({ events, metricsEnabledCalls: lifecycle.provider.enabledCalls, syncEnabledCalls: lifecycle.provider.syncEnabledCalls }, {
				events: ['provider', 'focus:false', 'metrics:false'],
				metricsEnabledCalls: [false],
				syncEnabledCalls: [false],
			});
		});

		test('synchronizes initially enabled and changed settings with the provider metrics delegate', () => {
			const events: string[] = [];
			const focusHeartbeat = {
				setEnabled: (enabled: boolean) => events.push(`focus:${enabled}`),
				setEnabledAndSynchronize: (enabled: boolean) => events.push(`focus-shared:${enabled}`),
			};
			const lifecycle = new ParadisMobileRelayRendererLifecycle(
				focusHeartbeat,
				() => new RecordingStatePushMetricsProvider(),
				true,
			);

			lifecycle.setEnabled(false);
			lifecycle.setEnabled(true);

			assert.deepStrictEqual({ events, metricsEnabledCalls: lifecycle.provider.enabledCalls, syncEnabledCalls: lifecycle.provider.syncEnabledCalls }, {
				events: ['focus:true', 'focus-shared:false', 'focus-shared:true'],
				metricsEnabledCalls: [true, false, true],
				syncEnabledCalls: [true, false, true],
			});
		});

		test('does not start its reporting timer when mobile relay is initially disabled', () => {
			const { provider, timer, logs } = createStatePushMetricsProviderFixture();

			provider.setStatePushMetricsEnabled(false);
			timer.fire();

			assert.deepStrictEqual({ active: timer.active, intervals: timer.intervals, logs }, {
				active: false,
				intervals: [],
				logs: [],
			});
		});

		test('starts its reporting timer only once for repeated enabled settings', () => {
			const { provider, timer } = createStatePushMetricsProviderFixture();

			provider.setStatePushMetricsEnabled(true);
			provider.setStatePushMetricsEnabled(true);

			assert.deepStrictEqual({ active: timer.active, intervals: timer.intervals }, {
				active: true,
				intervals: [60_000],
			});
		});

		test('logs accumulated state push activity when its timer fires', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();
			provider.setStatePushMetricsEnabled(true);
			state.pushStateCalls = 3;
			state.pushStateSkipped = 1;
			state.snapshotMetrics.set('attach', { count: 2, maxChars: 80, totalChars: 120 });

			timer.fire();

			assert.deepStrictEqual(logs, ['[paradisMobileRelay][metrics] state push: 3 calls, 1 skipped (no change), 2 forwarded, terminals=0, stateBytes=0 | terminal snapshots: attach=2/max80/total120']);
		});

		test('resets reported counters so an idle next timer callback produces no log', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();
			provider.setStatePushMetricsEnabled(true);
			state.pushStateCalls = 1;
			state.pushStateSkipped = 1;
			state.snapshotMetrics.set('flow', { count: 1, maxChars: 20, totalChars: 20 });

			timer.fire();
			timer.fire();

			assert.deepStrictEqual({ logs: logs.length, pushStateCalls: state.pushStateCalls, pushStateSkipped: state.pushStateSkipped, snapshotMetrics: state.snapshotMetrics.size }, {
				logs: 1,
				pushStateCalls: 0,
				pushStateSkipped: 0,
				snapshotMetrics: 0,
			});
		});

		test('suppresses a reporting callback queued before relay is disabled', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();
			state.pushStateCalls = 4;

			provider.setStatePushMetricsEnabled(true);
			provider.setStatePushMetricsEnabled(false);
			timer.fireQueued(0);

			assert.deepStrictEqual({ active: timer.active, logs, pushStateCalls: state.pushStateCalls }, {
				active: false,
				logs: [],
				pushStateCalls: 0,
			});
		});

		test('ignores a queued callback from before an off-on cycle until the new timer fires', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();

			provider.setStatePushMetricsEnabled(true);
			provider.setStatePushMetricsEnabled(false);
			provider.setStatePushMetricsEnabled(true);
			state.pushStateCalls = 2;
			timer.fireQueued(0);

			assert.deepStrictEqual({ logs, pushStateCalls: state.pushStateCalls }, {
				logs: [],
				pushStateCalls: 2,
			});

			timer.fire();

			assert.deepStrictEqual({ logs, pushStateCalls: state.pushStateCalls }, {
				logs: ['[paradisMobileRelay][metrics] state push: 2 calls, 0 skipped (no change), 2 forwarded, terminals=0, stateBytes=0'],
				pushStateCalls: 0,
			});
		});

		test('starts a fresh timer and fresh metrics after relay is enabled again', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();

			provider.setStatePushMetricsEnabled(true);
			state.pushStateCalls = 5;
			provider.setStatePushMetricsEnabled(false);
			state.pushStateCalls = 2;
			provider.setStatePushMetricsEnabled(true);
			state.pushStateCalls = 2;
			timer.fire();

			assert.deepStrictEqual({ active: timer.active, intervals: timer.intervals, logs }, {
				active: true,
				intervals: [60_000, 60_000],
				logs: ['[paradisMobileRelay][metrics] state push: 2 calls, 0 skipped (no change), 2 forwarded, terminals=0, stateBytes=0'],
			});
		});

		test('discards state push activity recorded while relay is disabled before scheduling enabled metrics', () => {
			const { provider, timer, logs, state } = createStatePushMetricsProviderFixture();
			state.pushStateCalls = 3;
			state.pushStateSkipped = 1;
			state.snapshotMetrics.set('disabled', { count: 1, maxChars: 40, totalChars: 40 });

			provider.setStatePushMetricsEnabled(true);
			timer.fire();

			assert.deepStrictEqual({ logs, pushStateCalls: state.pushStateCalls, pushStateSkipped: state.pushStateSkipped, snapshotMetrics: state.snapshotMetrics.size }, {
				logs: [],
				pushStateCalls: 0,
				pushStateSkipped: 0,
				snapshotMetrics: 0,
			});
		});
	});

	suite('refreshPrStatuses', () => {
		interface IRefreshPrStatusesFixture {
			refreshPrStatuses(): Promise<void>;
			kickPrStatusRefresh(): void;
			noteMobileOpenedWs(ws: string): void;
		}

		function createFixture(options: {
			repositories: readonly IParadisWorkspaceRepository[];
			worktrees?: ReadonlyMap<string, readonly IParadisWorktree[]>;
			getPrStatuses: (uris: readonly URI[], activeUris: readonly URI[]) => Promise<Record<string, IParadisPrStatus> | undefined>;
			isReachableWorkspaceUri?: (uri: URI) => boolean;
		}) {
			// フルコンストラクタは大量の DI 依存を要求するため、プロトタイプだけを流用して
			// refreshPrStatuses が実際に触るフィールドだけを与える（handleTerminalScroll の
			// テストと同じ手法）。
			const scheduled: (number | undefined)[] = [];
			const branches = new Map<string, string>();
			const provider = Object.create(ParadisMobileWorkspaceProvider.prototype) as unknown as IRefreshPrStatusesFixture & {
				mobileOnline: boolean;
				prStatusesInFlight: boolean;
				prStatusCache: ReadonlyMap<string, IParadisPrStatus>;
				prStatusRefresher: ParadisPrStatusRefresher;
				applyPrStatuses(statuses: ReadonlyMap<string, IParadisPrStatus>): void;
				prStatusScheduler: { schedule(delay?: number): void };
				workspaceSwitchService: { repositories: readonly IParadisWorkspaceRepository[] };
				worktreeService: { getWorktrees(repositoryId: string): readonly IParadisWorktree[]; getRepositoryBranch(repositoryId: string): string | undefined };
				isReachableWorkspaceUri: (uri: URI) => boolean;
				logService: NullLogService;
				pushStateSoon(): void;
			};
			provider.mobileOnline = true;
			provider.prStatusesInFlight = false;
			provider.prStatusCache = new Map();
			provider.prStatusRefresher = store.add(new ParadisPrStatusRefresher(options.getPrStatuses, statuses => provider.applyPrStatuses(statuses)));
			provider.prStatusScheduler = { schedule: delay => { scheduled.push(delay); } };
			provider.workspaceSwitchService = { repositories: options.repositories };
			provider.worktreeService = { getWorktrees: (id: string) => options.worktrees?.get(id) ?? [], getRepositoryBranch: id => branches.get(id) };
			provider.isReachableWorkspaceUri = options.isReachableWorkspaceUri ?? (() => true);
			provider.logService = new NullLogService();
			provider.pushStateSoon = () => { };
			return Object.assign(provider, { scheduled, branches });
		}

		test('passes a URI array (not fsPath strings) to getPrStatuses, for reachable repositories/worktrees only', async () => {
			const requests: (readonly URI[])[] = [];
			const localRepo: IParadisWorkspaceRepository = { id: 'local', name: 'Local', uri: URI.file('/repositories/local') };
			const remoteRepo: IParadisWorkspaceRepository = { id: 'remote', name: 'Remote', uri: URI.parse('vscode-remote://ssh-remote+host/repo') };
			const unreachableRepo: IParadisWorkspaceRepository = { id: 'unreachable', name: 'Unreachable', uri: URI.parse('vscode-remote://ssh-remote+other/repo') };
			const fixture = createFixture({
				repositories: [localRepo, remoteRepo, unreachableRepo],
				getPrStatuses: async uris => { requests.push(uris); return undefined; },
				isReachableWorkspaceUri: uri => uri.scheme === 'file' || uri.authority === 'ssh-remote+host',
			});

			await fixture.refreshPrStatuses();

			assert.strictEqual(requests.length, 1);
			assert.ok(requests[0].every(uri => uri instanceof URI), 'every request entry must be a URI instance, not a plain path string');
			assert.deepStrictEqual(requests[0].map(uri => uri.toString()), [localRepo.uri.toString(), remoteRepo.uri.toString()]);
		});

		test('maps the fsPath-keyed result back onto the matching repository/worktree state key', async () => {
			const repo: IParadisWorkspaceRepository = { id: 'one', name: 'One', uri: URI.file('/repositories/one') };
			const worktree: IParadisWorktree = { repositoryId: 'one', name: 'Feature', uri: URI.file('/worktrees/one-feature') };
			const fixture = createFixture({
				repositories: [repo],
				worktrees: new Map([['one', [worktree]]]),
				getPrStatuses: async () => ({
					[repo.uri.fsPath]: { number: 1, title: 'Repo PR', url: 'https://example.com/1', state: 'open' },
					[worktree.uri.fsPath]: { number: 2, title: 'Worktree PR', url: 'https://example.com/2', state: 'draft' },
				}),
			});

			await fixture.refreshPrStatuses();

			assert.deepStrictEqual([...fixture.prStatusCache.entries()].sort(([a], [b]) => a.localeCompare(b)), [
				['one', { number: 1, title: 'Repo PR', url: 'https://example.com/1', state: 'open' }],
				[`worktree:${worktree.uri.toString()}`, { number: 2, title: 'Worktree PR', url: 'https://example.com/2', state: 'draft' }],
			]);
		});

		test('ignores notifications that change neither the spaces, their branches nor the opened space', async () => {
			const repo: IParadisWorkspaceRepository = { id: 'one', name: 'One', uri: URI.file('/repositories/one') };
			const other: IParadisWorkspaceRepository = { id: 'two', name: 'Two', uri: URI.file('/repositories/two') };
			const fixture = createFixture({ repositories: [repo, other], getPrStatuses: async () => ({}) });
			const kicks = (action: () => void) => {
				fixture.scheduled.length = 0;
				action();
				return [...fixture.scheduled];
			};

			await fixture.refreshPrStatuses();
			const afterPoll = [...fixture.scheduled];
			const unchanged = kicks(() => fixture.kickPrStatusRefresh());
			fixture.branches.set('two', 'feature');
			const branchChanged = kicks(() => fixture.kickPrStatusRefresh());
			await fixture.refreshPrStatuses();
			const opened = kicks(() => fixture.noteMobileOpenedWs('two'));
			await fixture.refreshPrStatuses();
			const openedAgain = kicks(() => { fixture.noteMobileOpenedWs('two'); fixture.kickPrStatusRefresh(); });
			fixture.workspaceSwitchService = { repositories: [repo] };
			const removed = kicks(() => fixture.kickPrStatusRefresh());

			// 5分ごとの取り直し（既定の間隔 = undefined）は、尋ねるたびに予約し直す
			assert.deepStrictEqual({ afterPoll, unchanged, branchChanged, opened, openedAgain, removed }, { afterPoll: [undefined], unchanged: [], branchChanged: [0], opened: [0], openedAgain: [], removed: [0] });
		});

		test('asks about the space just opened on the phone without waiting for the running refresh', async () => {
			const repo: IParadisWorkspaceRepository = { id: 'one', name: 'One', uri: URI.file('/repositories/one') };
			const other: IParadisWorkspaceRepository = { id: 'two', name: 'Two', uri: URI.file('/repositories/two') };
			const status: IParadisPrStatus = { number: 2, title: 'Two', url: 'https://example.com/2', state: 'open' };
			const slow = new DeferredPromise<Record<string, IParadisPrStatus> | undefined>();
			const fixture = createFixture({ repositories: [repo, other], getPrStatuses: (_uris, active) => active.length > 0 ? Promise.resolve({ [other.uri.fsPath]: status }) : slow.p });

			const running = fixture.refreshPrStatuses();
			fixture.noteMobileOpenedWs('two');
			await timeout(0);
			const whileRunning = [...fixture.prStatusCache];
			await slow.complete({});
			await running;

			// 先に頼んだ全件の古い結果（two に PR なし）で上書きせず、終わったらすぐ全件を取り直す
			assert.deepStrictEqual({ whileRunning, after: [...fixture.prStatusCache], scheduled: fixture.scheduled }, { whileRunning: [['two', status]], after: [['two', status]], scheduled: [0] });
		});
	});

	test('State の項目にセクションの所属を埋め、色をパレット id から hex にする（state.sections.v1）', () => {
		const repoA: IParadisWorkspaceRepository = { id: 'a', name: 'para-code', uri: URI.file('/repositories/a'), color: 'slate' };
		const repoB: IParadisWorkspaceRepository = { id: 'b', name: 'dotfiles', uri: URI.file('/repositories/b') };
		const feature: IParadisWorktree = { repositoryId: 'a', name: 'feat-auth', uri: URI.file('/worktrees/a-auth') };
		const hotfix: IParadisWorktree = { repositoryId: 'a', name: 'hotfix', uri: URI.file('/worktrees/a-hotfix') };
		const fixture = Object.assign(Object.create(ParadisMobileWorkspaceProvider.prototype) as object, {
			workspaceSwitchService: { repositories: [repoB, repoA], activeStateKey: 'a' },
			worktreeService: { getWorktrees: () => { throw new Error('reads the section order'); }, isPinned: () => false },
			branchCache: new Map<string, string>(),
			prForWs: () => ({}),
			noteForWs: () => ({}),
			allInstances: () => [],
			sectionServices: {
				// 台帳（repositories）がセクション順に揃っていなくても、PC の一覧と同じ順（orderedRepositories）で送る
				workspaceSections: { state: { sections: [{ id: 'work', name: '仕事', color: 'blue' }], assignments: new Map([['a', 'work']]) }, orderedRepositories: () => [repoA, repoB] },
				spaceSections: {
					orderedWorktrees: (id: string) => id === 'a' ? [feature, hotfix] : [],
					sectionsOf: (id: string) => id === 'a' ? [{ id: 'doing', name: '進行中' }] : [],
					sectionOf: (worktree: IParadisWorktree) => worktree === feature ? 'doing' : undefined,
				},
			},
		}) as unknown as { buildSnapshot(): { workspaces: readonly Record<string, unknown>[] } };
		assert.deepStrictEqual(fixture.buildSnapshot().workspaces.map(({ name, color, section, spaceSection }) => ({ name, color, section, spaceSection })), [
			{ name: 'para-code', color: '#64748b', section: { id: 'work', name: '仕事', color: '#3b82f6' }, spaceSection: undefined },
			{ name: '✦ feat-auth', color: '#64748b', section: undefined, spaceSection: { id: 'doing', name: '進行中' } },
			{ name: '✦ hotfix', color: '#64748b', section: undefined, spaceSection: undefined },
			{ name: 'dotfiles', color: undefined, section: undefined, spaceSection: undefined },
		]);
	});
});
