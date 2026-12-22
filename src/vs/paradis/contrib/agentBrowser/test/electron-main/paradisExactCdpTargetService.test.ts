/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { nativeImage } from 'electron';
import * as sinon from 'sinon';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { BrowserViewAutomationKeyFailureReason, IBrowserViewAutomationKeyFailureDetail } from '../../../../../platform/browserView/common/paraBrowserViewAutomationInput.js';
import type { BrowserView } from '../../../../../platform/browserView/electron-main/browserView.js';
import type { IBrowserViewMainService } from '../../../../../platform/browserView/electron-main/browserViewMainService.js';
import {
	IParadisExactBrowserViewDescriptor,
	PARADIS_EXACT_VIEW_ID_MAX_LENGTH,
	PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH,
	PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH,
	paradisParseExactBrowserViewDescriptor,
	paradisParseExactCdpScreenshotOptions,
} from '../../common/paradisAgentBrowser.js';
import { ParadisCdpTargetService, paradisPaneStorageSessionId } from '../../electron-main/paradisCdpTargetService.js';
import { ParadisCursorOverlayController } from '../../electron-main/paradisCursorOverlayController.js';
import { paradisConsumeAgentContextMenuSuppression } from '../../../../../platform/browserView/common/paradisAgentContextMenu.js';
import { paradisEffectiveBackgroundThrottling } from '../../../../../platform/browserView/electron-main/paradisAgentHold.js';

interface ITestViewState {
	url?: string;
	/** A browser extension's UI (an iframe of an extension page) drawn over the page at x < 100. */
	extensionUi?: boolean;
	/** The frame that has the focus, if not the page. */
	focusedFrameUrl?: string;
	ownerWindowId: number;
	targetId: string;
	destroyed: boolean;
	visible: boolean;
	captureResult: Promise<VSBuffer>;
	onTargetRead?: () => void;
	onVisibleRead?: () => void;
	onCapture?: () => void;
	throwOwner?: boolean;
	throwTarget?: boolean;
	throwDestroyed?: boolean;
	throwVisible?: boolean;
	throwThrottling?: boolean;
	focused: boolean;
	focusAuthority: object;
	automationReady: boolean;
	automationActivateReady: boolean;
	automationCommitReady: boolean;
	inputResult: Promise<unknown>;
	onPrepareAutomation?: () => void;
	/** Reason the fake preparation reports when it fails. */
	automationFailure?: BrowserViewAutomationKeyFailureReason;
	/** Which frames the fake preparation reports as silent on a timeout. */
	automationFailureDetail?: IBrowserViewAutomationKeyFailureDetail;
	onActivateAutomation?: () => void;
	onInput?: () => void;
	/** Device Emulation state of the fake view (upstream BrowserViewEmulator). */
	emulatedDevice?: { readonly width?: number; readonly height?: number; readonly mobile?: boolean; readonly deviceScaleFactor?: number; readonly userAgent?: string };
	emulatedScale?: number;
	/** `Page.getLayoutMetrics` の答え（無ければ測れない）。 */
	layoutMetrics?: unknown;
}

interface ITestViewCounters {
	owner: number;
	target: number;
	webContents: number;
	destroyed: number;
	state: number;
	capture: number;
	throttling: number;
	focus: number;
	prepareAutomation: number;
	activateAutomation: number;
	commitAutomation: number;
	completeAutomation: number;
	cancelAutomation: number;
	input: number;
}

function createTestView(overrides: Partial<ITestViewState> = {}): {
	readonly view: BrowserView;
	readonly state: ITestViewState;
	readonly counters: ITestViewCounters;
	readonly throttlingValues: boolean[];
	readonly captureOptions: unknown[];
	readonly inputCalls: Array<{ method: string; params: unknown; sessionId: string | undefined }>;
} {
	const state: ITestViewState = {
		ownerWindowId: 1,
		targetId: 'target-1',
		destroyed: false,
		visible: true,
		focused: false,
		focusAuthority: Object.freeze({}),
		automationReady: true,
		automationActivateReady: true,
		automationCommitReady: true,
		captureResult: Promise.resolve(VSBuffer.fromString('image')),
		inputResult: Promise.resolve({}),
		...overrides,
	};
	const counters: ITestViewCounters = {
		owner: 0,
		target: 0,
		webContents: 0,
		destroyed: 0,
		state: 0,
		capture: 0,
		throttling: 0,
		focus: 0,
		prepareAutomation: 0,
		activateAutomation: 0,
		commitAutomation: 0,
		completeAutomation: 0,
		cancelAutomation: 0,
		input: 0,
	};
	const throttlingValues: boolean[] = [];
	const captureOptions: unknown[] = [];
	const inputCalls: Array<{ method: string; params: unknown; sessionId: string | undefined }> = [];
	const deviceListeners = new Set<() => void>();
	const navigateListeners = new Set<() => void>();
	const webContents = {
		on: (event: string, listener: () => void) => {
			if (event === 'did-navigate') {
				navigateListeners.add(listener);
			}
		},
		removeListener: (event: string, listener: () => void) => {
			if (event === 'did-navigate') {
				navigateListeners.delete(listener);
			}
		},
		emitDidNavigate: () => {
			for (const listener of [...navigateListeners]) {
				listener();
			}
		},
		get navigateListenerCount() {
			return navigateListeners.size;
		},
		isDestroyed: () => {
			counters.destroyed++;
			if (state.throwDestroyed) {
				throw new Error('destroyed getter failed');
			}
			return state.destroyed;
		},
		setBackgroundThrottling: (enabled: boolean) => {
			counters.throttling++;
			if (state.throwThrottling) {
				throw new Error('throttling failed');
			}
			throttlingValues.push(enabled);
		},
		focus: () => counters.focus++,
		isFocused: () => state.focused,
		getURL: () => state.url ?? 'https://example.test/',
		get mainFrame() {
			const main = { url: state.url ?? 'https://example.test/' } as { url: string; framesInSubtree?: unknown[] };
			main.framesInSubtree = state.extensionUi ? [main, { url: 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/menu.html' }] : [main];
			return main;
		},
		get focusedFrame() {
			return state.focusedFrameUrl !== undefined ? { url: state.focusedFrameUrl } : null;
		},
	};
	const view = {
		// PARA-PATCH: upstream 1.137 moved the window id from `owner.mainWindowId` to `host.windowId`.
		get host() {
			counters.owner++;
			if (state.throwOwner) {
				throw new Error('host getter failed');
			}
			return { windowId: state.ownerWindowId };
		},
		get debugger() {
			return {
				get targetId() {
					counters.target++;
					if (state.throwTarget) {
						throw new Error('target getter failed');
					}
					const targetId = state.targetId;
					state.onTargetRead?.();
					return targetId;
				},
				sendCommand: async (method: string) => {
					if (method === 'Page.getLayoutMetrics' && state.layoutMetrics !== undefined) {
						return state.layoutMetrics;
					}
					throw new Error(`unexpected ${method}`);
				},
				sendCommandRaw: (method: string, params: unknown, sessionId?: string) => {
					// The hit test of the extension input guard; not an input.
					if (method === 'Page.getLayoutMetrics') {
						return Promise.resolve({ cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 } });
					}
					if (method === 'DOM.getNodeForLocation') {
						return Promise.resolve({ backendNodeId: (params as { x: number }).x < 100 ? 7 : 8, frameId: 'F1' });
					}
					if (method === 'DOM.describeNode') {
						return Promise.resolve((params as { backendNodeId: number }).backendNodeId === 7
							? { node: { nodeName: 'IFRAME', attributes: ['src', 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/menu.html'] } }
							: { node: { nodeName: 'BUTTON', attributes: [] } });
					}
					counters.input++;
					inputCalls.push({ method, params, sessionId });
					state.onInput?.();
					return state.inputResult;
				},
			};
		},
		get webContents() {
			counters.webContents++;
			return webContents;
		},
		getState: () => {
			counters.state++;
			if (state.throwVisible) {
				throw new Error('visibility failed');
			}
			const visible = state.visible;
			state.onVisibleRead?.();
			return { visible };
		},
		captureScreenshot: (options: unknown) => {
			counters.capture++;
			captureOptions.push(options);
			state.onCapture?.();
			return state.captureResult;
		},
		prepareAutomationKeyInput: async (_signature: unknown, onFailure?: (reason: BrowserViewAutomationKeyFailureReason, phase: 'register' | 'activate', detail?: IBrowserViewAutomationKeyFailureDetail) => void) => {
			counters.prepareAutomation++;
			state.onPrepareAutomation?.();
			if (!state.automationReady && state.automationFailure !== undefined) {
				onFailure?.(state.automationFailure, 'register', state.automationFailureDetail);
			}
			return state.automationReady
				? {
					sequence: 1,
					activate: async () => {
						counters.activateAutomation++;
						state.onActivateAutomation?.();
						return state.automationActivateReady;
					},
					commit: () => { counters.commitAutomation++; return state.automationCommitReady; },
					complete: () => { counters.completeAutomation++; },
					cancel: () => { counters.cancelAutomation++; },
				}
				: undefined;
		},
		captureAutomationInputFocusAuthority: () => state.focusAuthority,
		emulator: {
			get device() {
				return state.emulatedDevice;
			},
			get emulatedScaleFactor() {
				return state.emulatedScale ?? 1;
			},
			setDevice: async (device: ITestViewState['emulatedDevice']) => {
				state.emulatedDevice = device;
				for (const listener of [...deviceListeners]) {
					listener();
				}
			},
			onDidChange: (listener: () => void) => {
				deviceListeners.add(listener);
				return { dispose: () => deviceListeners.delete(listener) };
			},
		},
		onDidClose: () => ({ dispose: () => undefined }),
	};
	return { view: view as unknown as BrowserView, state, counters, throttlingValues, captureOptions, inputCalls };
}

function createRegistry(initialViews: Readonly<Record<string, BrowserView | undefined>>): {
	readonly service: IBrowserViewMainService;
	readonly views: Map<string, BrowserView | undefined>;
	readonly calls: { count: number };
} {
	const views = new Map(Object.entries(initialViews));
	const calls = { count: 0 };
	return {
		views,
		calls,
		service: {
			tryGetBrowserView: (viewId: string) => {
				calls.count++;
				return views.get(viewId);
			},
		} as unknown as IBrowserViewMainService,
	};
}

function descriptor(overrides: Partial<IParadisExactBrowserViewDescriptor> = {}): IParadisExactBrowserViewDescriptor {
	return {
		windowId: 1,
		viewId: 'view-1',
		targetId: 'target-1',
		viewLease: 'lease-1',
		...overrides,
	};
}

suite('ParadisCdpTargetService exact BrowserView authority', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('strict descriptor parser returns a frozen copy and rejects malformed or extra fields', () => {
		const source = descriptor();
		const parsed = paradisParseExactBrowserViewDescriptor(source);
		assert.deepStrictEqual(parsed, source);
		assert.strictEqual(Object.isFrozen(parsed), true);

		const invalid: readonly unknown[] = [
			null,
			[],
			{ ...source, windowId: 0 },
			{ ...source, windowId: 1.5 },
			{ ...source, windowId: Number.MAX_SAFE_INTEGER + 1 },
			{ ...source, windowId: '1' },
			{ ...source, viewId: '' },
			{ ...source, viewId: 'x'.repeat(PARADIS_EXACT_VIEW_ID_MAX_LENGTH + 1) },
			{ ...source, targetId: '' },
			{ ...source, targetId: 'x'.repeat(PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH + 1) },
			{ ...source, viewLease: '' },
			{ ...source, viewLease: 'x'.repeat(PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH + 1) },
			{ ...source, extra: true },
			{ windowId: 1, viewId: 'view-1', targetId: 'target-1' },
		];
		for (const value of invalid) {
			assert.strictEqual(paradisParseExactBrowserViewDescriptor(value), undefined);
		}
		const throwingKeys = new Proxy({}, { ownKeys: () => { throw new Error('ownKeys failed'); } });
		const throwingGetter = descriptor();
		Object.defineProperty(throwingGetter, 'viewLease', { enumerable: true, get: () => { throw new Error('getter failed'); } });
		assert.doesNotThrow(() => assert.strictEqual(paradisParseExactBrowserViewDescriptor(throwingKeys), undefined));
		assert.doesNotThrow(() => assert.strictEqual(paradisParseExactBrowserViewDescriptor(throwingGetter), undefined));
		for (const extraKey of ['hidden', Symbol('hidden')]) {
			const value = descriptor();
			Object.defineProperty(value, extraKey, { enumerable: false, value: true });
			assert.strictEqual(paradisParseExactBrowserViewDescriptor(value), undefined);
		}
		let targetReads = 0;
		const changingGetter = descriptor();
		Object.defineProperty(changingGetter, 'targetId', {
			enumerable: true,
			get: () => ++targetReads === 1 ? 'first-target' : 'x'.repeat(PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH + 1),
		});
		assert.deepStrictEqual(paradisParseExactBrowserViewDescriptor(changingGetter), { ...descriptor(), targetId: 'first-target' });
		assert.strictEqual(targetReads, 1);
	});

	test('resolves a copy-owned immutable descriptor and preserves one lease per concrete object', async () => {
		const first = createTestView();
		const second = createTestView({ ownerWindowId: 2, targetId: 'target-2' });
		const registry = createRegistry({ 'view-1': first.view, 'view-2': second.view });
		const leases = ['lease-first', 'lease-second'];
		const service = new ParadisCdpTargetService(registry.service, () => leases.shift()!);

		const firstDescriptor = await service.resolveExactViewDescriptor(1, 'view-1');
		const repeatedDescriptor = await service.resolveExactViewDescriptor(1, 'view-1');
		const secondDescriptor = await service.resolveExactViewDescriptor(2, 'view-2');

		assert.deepStrictEqual(firstDescriptor, { windowId: 1, viewId: 'view-1', targetId: 'target-1', viewLease: 'lease-first' });
		assert.notStrictEqual(firstDescriptor, repeatedDescriptor);
		assert.deepStrictEqual(repeatedDescriptor, firstDescriptor);
		assert.strictEqual(Object.isFrozen(firstDescriptor), true);
		assert.strictEqual(secondDescriptor?.viewLease, 'lease-second');
		assert.notStrictEqual(secondDescriptor?.viewLease, firstDescriptor?.viewLease);
	});

	test('strict screenshot parser returns a deeply frozen copy and preserves the supported option contract', () => {
		const source = {
			format: 'png' as const,
			quality: 80,
			pageRect: { x: 1, y: 2, width: 3, height: 4 },
			captureBeyondViewport: true,
		};
		const parsed = paradisParseExactCdpScreenshotOptions(source);
		assert.deepStrictEqual(parsed, source);
		assert.strictEqual(Object.isFrozen(parsed), true);
		assert.strictEqual(Object.isFrozen(parsed?.pageRect), true);
		source.pageRect.x = 100;
		assert.strictEqual(parsed?.pageRect?.x, 1);
		assert.strictEqual(paradisParseExactCdpScreenshotOptions({ captureBeyondViewport: true }), undefined);
		assert.strictEqual(paradisParseExactCdpScreenshotOptions({ fullPage: true, captureBeyondViewport: true }), undefined);
		assert.deepStrictEqual(paradisParseExactCdpScreenshotOptions({ captureBeyondViewport: false }), { captureBeyondViewport: false });
		assert.deepStrictEqual(paradisParseExactCdpScreenshotOptions({ format: 'png', sharp: true }), { format: 'png', sharp: true });
		assert.strictEqual(paradisParseExactCdpScreenshotOptions({ sharp: 'yes' }), undefined);
		assert.deepStrictEqual(paradisParseExactCdpScreenshotOptions(Object.create({ format: 'png' })), {});
		let formatReads = 0;
		const changingFormat: Record<string, unknown> = {};
		Object.defineProperty(changingFormat, 'format', {
			enumerable: true,
			get: () => ++formatReads === 1 ? 'png' : 'webp',
		});
		assert.deepStrictEqual(paradisParseExactCdpScreenshotOptions(changingFormat), { format: 'png' });
		assert.strictEqual(formatReads, 1);
		for (const extraKey of ['hidden', Symbol('hidden')]) {
			const topLevel = {};
			Object.defineProperty(topLevel, extraKey, { enumerable: false, value: true });
			assert.strictEqual(paradisParseExactCdpScreenshotOptions(topLevel), undefined);

			const pageRect = { x: 0, y: 0, width: 1, height: 1 };
			Object.defineProperty(pageRect, extraKey, { enumerable: false, value: true });
			assert.strictEqual(paradisParseExactCdpScreenshotOptions({ pageRect }), undefined);
		}
	});

	test('resolver fails closed for malformed arguments, wrong owner, absent/destroyed views, target failure and invalid lease output', async () => {
		const valid = createTestView();
		const destroyed = createTestView({ destroyed: true });
		const targetFailure = createTestView({ throwTarget: true });
		const registry = createRegistry({ valid: valid.view, destroyed: destroyed.view, failure: targetFailure.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease');

		for (const args of [[0, 'valid'], [1.5, 'valid'], ['1', 'valid'], [1, ''], [1, 'x'.repeat(PARADIS_EXACT_VIEW_ID_MAX_LENGTH + 1)], [1, 1]] as const) {
			const before = registry.calls.count;
			assert.strictEqual(await service.resolveExactViewDescriptor(args[0], args[1]), null);
			assert.strictEqual(registry.calls.count, before);
		}
		assert.strictEqual(await service.resolveExactViewDescriptor(2, 'valid'), null);
		assert.strictEqual(await service.resolveExactViewDescriptor(1, 'absent'), null);
		assert.strictEqual(await service.resolveExactViewDescriptor(1, 'destroyed'), null);
		assert.strictEqual(await service.resolveExactViewDescriptor(1, 'failure'), null);

		for (const leaseFactory of [
			() => '',
			() => 'x'.repeat(PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH + 1),
			() => 1 as unknown as string,
			() => ({}) as unknown as string,
			() => null as unknown as string,
			() => { throw new Error('entropy failed'); },
		]) {
			const invalidLeaseService = new ParadisCdpTargetService(registry.service, leaseFactory);
			assert.strictEqual(await invalidLeaseService.resolveExactViewDescriptor(1, 'valid'), null);
		}
	});

	test('resolver rejects replacement during target lookup', async () => {
		const first = createTestView();
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': first.view });
		first.state.onTargetRead = () => registry.views.set('view-1', replacement.view);
		const service = new ParadisCdpTargetService(registry.service, () => 'lease');

		assert.strictEqual(await service.resolveExactViewDescriptor(1, 'view-1'), null);
	});

	test('resolver rejects replacement during its final identity read', async () => {
		const first = createTestView();
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': first.view });
		let targetReads = 0;
		first.state.onTargetRead = () => {
			if (++targetReads === 3) {
				registry.views.set('view-1', replacement.view);
			}
		};
		const service = new ParadisCdpTargetService(registry.service, () => 'lease');

		assert.strictEqual(await service.resolveExactViewDescriptor(1, 'view-1'), null);
	});

	test('replacement after descriptor creation is rejected lease-first without touching replacement capabilities', async () => {
		const first = createTestView();
		const replacement = createTestView({ throwOwner: true, throwTarget: true, throwDestroyed: true, throwVisible: true, throwThrottling: true });
		const registry = createRegistry({ 'view-1': first.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		registry.views.set('view-1', replacement.view);

		assert.strictEqual(await service.isExactViewVisible(exact), null);
		assert.strictEqual(await service.captureExactViewScreenshot(exact, {}), null);
		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, false), false);
		assert.deepStrictEqual(replacement.counters, {
			owner: 0,
			target: 0,
			webContents: 0,
			destroyed: 0,
			state: 0,
			capture: 0,
			throttling: 0,
			focus: 0,
			prepareAutomation: 0,
			activateAutomation: 0,
			commitAutomation: 0,
			completeAutomation: 0,
			cancelAutomation: 0,
			input: 0,
		});
	});

	test('target change on the same object rejects an old descriptor', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		current.state.targetId = 'target-2';

		assert.strictEqual(await service.isExactViewVisible(exact), null);
		assert.strictEqual(await service.captureExactViewScreenshot(exact, {}), null);
		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, false), false);
	});

	test('malformed descriptors, screenshot options and throttling fail before registry access', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const invalidDescriptors: readonly unknown[] = [null, [], { ...exact, extra: true }, { ...exact, windowId: '1' }];
		for (const invalid of invalidDescriptors) {
			const before = registry.calls.count;
			assert.strictEqual(await service.isExactViewVisible(invalid), null);
			assert.strictEqual(await service.captureExactViewScreenshot(invalid, {}), null);
			assert.strictEqual(await service.setExactViewBackgroundThrottling(invalid, false), false);
			assert.strictEqual(registry.calls.count, before);
		}

		const invalidOptions: readonly unknown[] = [
			null,
			[],
			{ format: 'webp' },
			{ quality: -1 },
			{ quality: 1.5 },
			{ fullPage: 'true' },
			{ captureBeyondViewport: 1 },
			{ captureBeyondViewport: true },
			{ pageRect: null },
			{ pageRect: { x: 0, y: 0, width: 1, height: 1, extra: true } },
			{ pageRect: { x: 0, y: 0, width: 0, height: 1 } },
			{ pageRect: { x: 0, y: 0, width: 8193, height: 1 } },
			{ pageRect: { x: 0, y: 0, width: 8192, height: 8192 } },
			{ pageRect: { x: Number.POSITIVE_INFINITY, y: 0, width: 1, height: 1 } },
			{ pageRect: { x: 0, y: 0, width: 1, height: 1 }, fullPage: true },
			{ unexpected: true },
			new Proxy({}, { ownKeys: () => { throw new Error('ownKeys failed'); } }),
		];
		for (const invalid of invalidOptions) {
			const before = registry.calls.count;
			assert.strictEqual(await service.captureExactViewScreenshot(exact, invalid), null);
			assert.strictEqual(registry.calls.count, before);
		}
		for (const invalid of [null, 0, 1, 'false', {}, []]) {
			const before = registry.calls.count;
			assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, invalid), false);
			assert.strictEqual(registry.calls.count, before);
		}
		assert.strictEqual(current.counters.capture, 0);
		assert.strictEqual(current.counters.throttling, 0);
	});

	test('final validation detects reentrant replacement before any exact side effect', async () => {
		const current = createTestView();
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		let targetReads = 0;
		current.state.onTargetRead = () => {
			if (++targetReads === 2) {
				registry.views.set('view-1', replacement.view);
			}
		};

		assert.strictEqual(await service.captureExactViewScreenshot(exact, {}), null);
		assert.strictEqual(current.counters.capture, 0);
		assert.strictEqual(replacement.counters.capture, 0);
	});

	test('visibility validates before and after the read and turns read exceptions into null', async () => {
		const current = createTestView({ visible: false });
		const replacement = createTestView({ visible: true });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		assert.strictEqual(await service.isExactViewVisible(exact), false);

		current.state.onVisibleRead = () => registry.views.set('view-1', replacement.view);
		assert.strictEqual(await service.isExactViewVisible(exact), null);
		registry.views.set('view-1', current.view);
		current.state.onVisibleRead = undefined;
		current.state.throwVisible = true;
		assert.strictEqual(await service.isExactViewVisible(exact), null);
	});

	test('screenshot validates after await and gives stale authority precedence over capture rejection', async () => {
		let resolveCapture!: (value: VSBuffer) => void;
		const successCapture = new Promise<VSBuffer>(resolve => resolveCapture = resolve);
		const current = createTestView({ captureResult: successCapture });
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;

		const pendingSuccess = service.captureExactViewScreenshot(exact, { format: 'png', pageRect: { x: 1, y: 2, width: 3, height: 4 }, captureBeyondViewport: true });
		registry.views.set('view-1', replacement.view);
		resolveCapture(VSBuffer.fromString('image'));
		assert.strictEqual(await pendingSuccess, null);

		let rejectCapture!: (error: unknown) => void;
		current.state.captureResult = new Promise<VSBuffer>((_resolve, reject) => rejectCapture = reject);
		registry.views.set('view-1', current.view);
		const pendingReject = service.captureExactViewScreenshot(exact, {});
		registry.views.set('view-1', replacement.view);
		const staleError = new Error('capture failed stale');
		rejectCapture(staleError);
		assert.strictEqual(await pendingReject, null);

		const currentError = new Error('capture failed current');
		current.state.captureResult = Promise.reject(currentError);
		registry.views.set('view-1', current.view);
		await assert.rejects(service.captureExactViewScreenshot(exact, {}), error => error === currentError);
	});

	test('screenshot passes a deeply frozen owned copy of every supported option field', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const source = {
			format: 'jpeg' as const,
			quality: 42,
			pageRect: { x: 1, y: 2, width: 3, height: 4 },
			captureBeyondViewport: true,
		};

		const firstCapture = service.captureExactViewScreenshot(exact, source);
		source.quality = 99;
		source.pageRect.x = 100;
		assert.strictEqual(await firstCapture, Buffer.from('image').toString('base64'));
		assert.strictEqual(await service.captureExactViewScreenshot(exact, { format: 'png', fullPage: true }), Buffer.from('image').toString('base64'));

		assert.deepStrictEqual(current.captureOptions, [
			{ format: 'jpeg', quality: 42, pageRect: { x: 1, y: 2, width: 3, height: 4 }, captureBeyondViewport: true },
			{ format: 'png', fullPage: true },
		]);
		assert.strictEqual(Object.isFrozen(current.captureOptions[0]), true);
		assert.strictEqual(Object.isFrozen((current.captureOptions[0] as { pageRect: object }).pageRect), true);
		assert.strictEqual(Object.isFrozen(current.captureOptions[1]), true);
	});

	test('on a page drawn shrunk by Device Emulation, a sharp capture of the visible page and a rect is taken in document coordinates, and every other capture as before', async () => {
		const current = createTestView({
			emulatedDevice: { width: 1920, height: 1080 },
			emulatedScale: 0.43,
			layoutMetrics: { cssVisualViewport: { pageX: 0, pageY: 300, clientWidth: 1905, clientHeight: 1080, scale: 1 }, cssLayoutViewport: { clientWidth: 1905, clientHeight: 1080 } },
		});
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		// 頼まれていない撮影は、縮めた面を写す今の撮り方（撮る間にページへ resize が届かない）
		await service.captureExactViewScreenshot(exact, { format: 'png' });
		await service.captureExactViewScreenshot(exact, { format: 'png', pageRect: { x: 10, y: 20, width: 600, height: 200 } });
		await service.captureExactViewScreenshot(exact, { format: 'png', sharp: true });
		await service.captureExactViewScreenshot(exact, { format: 'png', pageRect: { x: 10, y: 20, width: 600, height: 200 }, sharp: true });
		await service.captureExactViewScreenshot(exact, { format: 'png', fullPage: true, sharp: true });
		current.state.emulatedScale = 1;
		await service.captureExactViewScreenshot(exact, { format: 'png', sharp: true });
		current.state.emulatedScale = 0.43;
		current.state.emulatedDevice = undefined;
		await service.captureExactViewScreenshot(exact, { format: 'png', sharp: true });
		assert.deepStrictEqual(current.captureOptions, [
			{ format: 'png' },
			{ format: 'png', pageRect: { x: 10, y: 20, width: 600, height: 200 } },
			{ format: 'png', pageRect: { x: 0, y: 300, width: 1920, height: 1080 }, captureBeyondViewport: true },
			{ format: 'png', pageRect: { x: 10, y: 320, width: 600, height: 200 }, captureBeyondViewport: true },
			{ format: 'png', fullPage: true },
			{ format: 'png' },
			{ format: 'png' },
		]);
	});

	test('a capture in document coordinates of a shrunk page is returned at the CSS size of the rect, not stretched', async () => {
		const png = (width: number, height: number) => VSBuffer.wrap(nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 0x80), { width, height }).toPNG());
		const sizeOf = (data: string | null) => nativeImage.createFromBuffer(Buffer.from(data ?? '', 'base64')).getSize();
		const current = createTestView({
			emulatedDevice: { width: 1920, height: 1080 },
			emulatedScale: 0.43,
			layoutMetrics: { cssVisualViewport: { pageX: 0, pageY: 300, scale: 1 } },
		});
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const rect = { format: 'png' as const, pageRect: { x: 10, y: 20, width: 60, height: 20 }, sharp: true };
		current.state.captureResult = Promise.resolve(png(60, 20));
		const sameSize = await service.captureExactViewScreenshot(exact, rect);
		// devicePixelRatio 2 で返った（縮め方によってはページの倍率のまま撮れる）
		current.state.captureResult = Promise.resolve(png(120, 40));
		const doubled = await service.captureExactViewScreenshot(exact, rect);
		assert.deepStrictEqual({ sameSize: sizeOf(sameSize), doubled: sizeOf(doubled) }, { sameSize: { width: 60, height: 20 }, doubled: { width: 60, height: 20 } });
	});

	test('exact throttling touches only a live exact object and reports synchronous failures', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;

		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, false), true);
		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, true), true);
		assert.deepStrictEqual(current.throttlingValues, [false, true]);
		current.state.throwThrottling = true;
		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, false), false);
	});

	test('a tab the agent holds stays unthrottled without any tool call, also after a reload, until it is let go', async () => {
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
		try {
			const current = createTestView();
			const service = new ParadisCdpTargetService(createRegistry({ 'view-1': current.view }).service, () => 'lease-1');
			const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
			// upstream は dom-ready のたびに、この値で抑制を掛け直す
			const afterReload = () => paradisEffectiveBackgroundThrottling(current.view.webContents, true);

			await service.setExactViewBackgroundThrottling(exact, false);
			clock.tick(2 * 60 * 60_000);
			const held = { applied: [...current.throttlingValues], afterReload: afterReload() };
			await service.setExactViewBackgroundThrottling(exact, true);

			assert.deepStrictEqual({ held, released: { applied: current.throttlingValues, afterReload: afterReload() } }, {
				held: { applied: [false], afterReload: false },
				released: { applied: [false, true], afterReload: true },
			});
		} finally {
			clock.restore();
		}
	});

	test('scales agent input to a page that is drawn shrunk by Device Emulation, and leaves an unemulated page alone', async () => {
		const current = createTestView({ emulatedDevice: { width: 1920, height: 1080 }, emulatedScale: 0.5 });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mousePressed', x: 100, y: 40, button: 'left', clickCount: 1 }));
		current.state.emulatedDevice = undefined;
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseReleased', x: 100, y: 40, button: 'left', clickCount: 1 }));
		assert.deepStrictEqual(current.inputCalls.map(call => call.params), [
			{ type: 'mousePressed', x: 50, y: 20, button: 'left', clickCount: 1 },
			{ type: 'mouseReleased', x: 100, y: 40, button: 'left', clickCount: 1 },
		]);
	});

	test('folds CDP device metrics into Device Emulation and puts the user size back when that connection is released', async () => {
		const current = createTestView({ emulatedDevice: { width: 1366, height: 768 } });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const handled = await service.applyExactViewEmulation(exact, 'cdp-1', 'Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
		const emulated = current.state.emulatedDevice;
		const otherOwner = await service.releaseExactViewEmulation(exact, 'cdp-2').then(() => current.state.emulatedDevice);
		await service.releaseExactViewEmulation(exact, 'cdp-1');
		const refused = await service.applyExactViewEmulation(exact, 'cdp-1', 'Page.navigate', {});
		assert.deepStrictEqual({ handled, emulated, otherOwner, restored: current.state.emulatedDevice, refused }, {
			handled: { handled: true, previous: { width: 1366, height: 768 }, changed: true },
			emulated: { width: 390, height: 844, mobile: true },
			otherOwner: { width: 390, height: 844, mobile: true },
			restored: { width: 1366, height: 768 },
			refused: false,
		});
	});

	test('sends the agent colour scheme and touch again after every size change and cross-process navigation, and drops them when that connection is released', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const sent = () => {
			const calls = current.inputCalls.filter(call => call.method !== 'Page.getFrameTree').map(call => [call.method, call.params]);
			current.inputCalls.length = 0;
			return calls;
		};
		const wc = current.view.webContents as unknown as { emitDidNavigate(): void; readonly navigateListenerCount: number };
		const dark = { features: [{ name: 'prefers-color-scheme', value: 'dark' }] };
		await service.applyExactViewEmulation(exact, 'cdp-1', 'Emulation.setEmulatedMedia', dark);
		const first = sent();
		// a desktop size with touch only (Puppeteer hasTouch without isMobile)
		await service.applyExactViewEmulation(exact, 'cdp-1', 'Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, mobile: false });
		await service.applyExactViewEmulation(exact, 'cdp-1', 'Emulation.setTouchEmulationEnabled', { enabled: true });
		await settle();
		const desktopTouch = sent();
		// the user picks a phone size on the chip (main sees only the device change)
		await current.view.emulator.setDevice({ width: 390, height: 844, mobile: true });
		await settle();
		const chip = sent();
		wc.emitDidNavigate();
		await settle();
		const navigated = sent();
		await service.releaseExactViewEmulation(exact, 'cdp-1');
		await settle();
		const released = sent();
		assert.deepStrictEqual({ first, desktopTouch, chip, navigated, released, listeners: wc.navigateListenerCount }, {
			first: [['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }] }]],
			desktopTouch: [
				['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'pointer', value: 'fine' }] }],
				['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'pointer', value: 'fine' }] }],
				['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
			],
			chip: [
				['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'pointer', value: 'coarse' }] }],
				['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
			],
			navigated: [
				['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'pointer', value: 'coarse' }] }],
				['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
			],
			// the chip size stays (the user changed it after the agent), only the agent's colour scheme and touch go
			released: [
				['Emulation.setEmulatedMedia', { media: '', features: [{ name: 'pointer', value: 'coarse' }] }],
				['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }],
			],
			listeners: 0,
		});
	});

	test('a move right before a press is sent without waiting, and a WebP capture hides the cursor until it ends', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const overlayCalls: string[] = [];
		class RecordingOverlay extends ParadisCursorOverlayController {
			override async hideForCapture(): Promise<void> {
				overlayCalls.push('hide');
			}
			override afterCapture(_view: unknown, captured: boolean): boolean {
				overlayCalls.push(`restore:${captured}`);
				return false;
			}
		}
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1', undefined, new RecordingOverlay());
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;

		const beforePress = await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseMoved', x: 10, y: 20 }), { pressFollows: true });
		// 290px from the last point at 2.2px/ms.
		const hover = await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseMoved', x: 300, y: 20 }));
		const began = await service.beginExactViewRawCapture(exact);
		await service.endExactViewRawCapture(exact, true);
		// A second end without a begin must not restore a cursor another capture is hiding.
		await service.endExactViewRawCapture(exact, true);
		current.state.visible = false;
		const hiddenView = await service.beginExactViewRawCapture(exact);

		assert.deepStrictEqual(
			{ beforePress, hover, began, hiddenView, overlayCalls },
			{
				beforePress: { status: 'success', result: {} },
				hover: { status: 'success', result: {}, cursorWaitMs: 132 },
				began: true,
				hiddenView: false,
				overlayCalls: ['hide', 'restore:true'],
			},
		);
	});

	test('only the context menu opened by an agent input is suppressed, not the user\'s right-click', async () => {
		const current = createTestView();
		Object.assign(current.view.webContents, { getZoomFactor: () => 1.25 });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const wc = current.view.webContents;
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseMoved', x: 10, y: 20 }));
		const afterMove = paradisConsumeAgentContextMenuSuppression(wc, { x: 12.5, y: 25, menuSourceType: 'mouse' });
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mousePressed', x: 10, y: 20, button: 'right', clickCount: 1 }));
		const userElsewhere = paradisConsumeAgentContextMenuSuppression(wc, { x: 300, y: 400, menuSourceType: 'mouse' });
		const agentMenu = paradisConsumeAgentContextMenuSuppression(wc, { x: 12.5, y: 25, menuSourceType: 'mouse' });
		const userSamePointLater = paradisConsumeAgentContextMenuSuppression(wc, { x: 12.5, y: 25, menuSourceType: 'mouse' });
		// Control + left click opens the context menu on macOS.
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mousePressed', x: 40, y: 40, button: 'left', clickCount: 1, modifiers: 2 }));
		const controlClick = paradisConsumeAgentContextMenuSuppression(wc, { x: 50, y: 50, menuSourceType: 'mouse' });
		assert.deepStrictEqual([afterMove, userElsewhere, agentMenu, userSamePointLater, controlClick], [false, false, true, false, true]);
	});

	test('on a page drawn shrunk by Device Emulation, the agent context menu is suppressed at the point in either coordinate space', async () => {
		const current = createTestView({ emulatedDevice: { width: 1920, height: 1080 }, emulatedScale: 0.5 });
		Object.assign(current.view.webContents, { getZoomFactor: () => 1 });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const wc = current.view.webContents;
		const press = JSON.stringify({ type: 'mousePressed', x: 100, y: 40, button: 'right', clickCount: 1 });
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', press);
		const pageSpace = paradisConsumeAgentContextMenuSuppression(wc, { x: 100, y: 40, menuSourceType: 'mouse' });
		await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', press);
		const shrunkSpace = paradisConsumeAgentContextMenuSuppression(wc, { x: 50, y: 20, menuSourceType: 'mouse' });
		assert.deepStrictEqual([pageSpace, shrunkSpace], [true, true]);
	});

	test('network overrides are refused unless the tab uses browser storage of the calling pane alone', async () => {
		const owner = '0123456789abcdef0123456789abcdef';
		const cases: [string, { storageScope: string; id: string }][] = [
			['user global tab', { storageScope: 'global', id: 'global' }],
			['user workspace tab', { storageScope: 'workspace', id: 'workspace:w' }],
			['user ephemeral tab', { storageScope: 'ephemeral', id: 'ephemeral:view-1' }],
			['workspace agent storage', { storageScope: 'agent', id: 'agent:shared' }],
			['another pane\'s private storage', { storageScope: 'agent', id: paradisPaneStorageSessionId('fedcba9876543210fedcba9876543210') }],
			['user profile', { storageScope: 'profile', id: 'profile:unknown' }],
			['this pane\'s private storage', { storageScope: 'agent', id: paradisPaneStorageSessionId(owner) }],
		];
		const results: string[] = [];
		for (const [name, session] of cases) {
			const current = createTestView();
			Object.defineProperty(current.view, 'session', { value: session });
			Object.assign(current.view.webContents, { getURL: () => 'https://example.com/', once: () => undefined, on: () => undefined, prependListener: () => undefined, removeListener: () => undefined, session: { clearAuthCache: async () => undefined, clearCache: async () => undefined } });
			const registry = createRegistry({ 'view-1': current.view });
			const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
			const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
			const described = await service.describeExactViewStorage(exact, owner);
			const result = await service.applyExactViewPageOverrides(exact, owner, 1, JSON.stringify({ credentials: { origin: 'https://example.com', username: 'u', password: 'p' } }), null);
			results.push(`${name}: ${described.kind}/${result.ok ? 'ok' : result.reason}`);
			await service.releasePageOverridesOwner(owner, 2);
		}
		assert.deepStrictEqual(results, [
			'user global tab: user/userStorage',
			'user workspace tab: user/userStorage',
			'user ephemeral tab: user/userStorage',
			'workspace agent storage: user/userStorage',
			'another pane\'s private storage: user/userStorage',
			'user profile: user/userStorage',
			'this pane\'s private storage: pane/ok',
		]);
	});

	test('dispatches every allowed input through the exact BrowserView debugger root without focusing', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const commands: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
			['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'A', code: 'KeyA' }],
			['Input.insertText', { text: 'hello' }],
			['Input.imeSetComposition', { text: '変換', selectionStart: 0, selectionEnd: 2 }],
			['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 2 }],
			['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 1, y: 2 }] }],
			['Input.dispatchDragEvent', { type: 'dragEnter', x: 1, y: 2, data: { items: [], files: [], dragOperationsMask: 1 } }],
		];

		for (const [method, params] of commands) {
			// The first agent mouse move waits for the cursor to fade in, and says so.
			assert.deepStrictEqual(await service.dispatchExactViewInput(exact, method, JSON.stringify(params)), method === 'Input.dispatchMouseEvent'
				? { status: 'success', result: {}, cursorWaitMs: 140 }
				: { status: 'success', result: {} });
		}

		assert.deepStrictEqual(current.inputCalls, commands.map(([method, params]) => ({ method, params, sessionId: undefined })));
		assert.strictEqual(current.counters.prepareAutomation, 1);
		assert.strictEqual(current.counters.activateAutomation, 1);
		assert.strictEqual(current.counters.commitAutomation, 1);
		assert.strictEqual(current.counters.completeAutomation, 1);
		assert.strictEqual(current.counters.cancelAutomation, 0);
		assert.strictEqual(current.counters.focus, 0);
	});

	test('rejects every automation input while the exact BrowserView is user-focused', async () => {
		const current = createTestView({ focused: true });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;

		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseMoved', x: 1, y: 2 })), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: the bound BrowserView is focused by the user (the user is interacting with the page). Ask the user to click outside the page, for example on the terminal, and then retry.',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.prepareAutomation, 0);
		assert.strictEqual(current.counters.focus, 0);
	});

	test('refuses agent clicks and keys that would reach a browser extension\'s UI drawn over the page, and lets the rest through', async () => {
		const current = createTestView({ extensionUi: true });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const mouse = (type: string, x: number) => service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type, x, y: 20, button: 'left', clickCount: 1 }));
		const outcome = (result: { status: string; message?: string }) => result.status === 'success' ? 'sent' : /browser extension's own UI/.test(result.message ?? '') ? 'refused' : result.status;
		const results = [
			outcome(await mouse('mousePressed', 50)),
			outcome(await mouse('mouseReleased', 50)),
			outcome(await mouse('mouseMoved', 50)),
			outcome(await mouse('mousePressed', 300)),
		];
		current.state.focusedFrameUrl = 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/menu.html';
		results.push(outcome(await service.dispatchExactViewInput(exact, 'Input.insertText', JSON.stringify({ text: 'secret' }))));
		current.state.focusedFrameUrl = undefined;
		results.push(outcome(await service.dispatchExactViewInput(exact, 'Input.insertText', JSON.stringify({ text: 'ok' }))));
		assert.deepStrictEqual({ results, inputs: current.inputCalls.map(call => call.method) }, {
			results: ['refused', 'refused', 'sent', 'sent', 'refused', 'sent'],
			inputs: ['Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.insertText'],
		});
	});

	test('does not capture, print or check a BrowserView that shows a browser extension page', async () => {
		const current = createTestView({ url: 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/options.html' });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const pdf = await service.printExactViewToPdf(exact, JSON.stringify({}));
		assert.deepStrictEqual({
			screenshot: await service.captureExactViewScreenshot(exact, {}),
			rect: await service.captureExactViewScreenshot(exact, { pageRect: { x: 0, y: 0, width: 10, height: 10 } }),
			rawCapture: await service.beginExactViewRawCapture(exact),
			pdf: pdf.ok ? 'printed' : /browser extension page/.test(pdf.message ?? '') ? 'refused' : pdf.reason,
			captures: current.counters.capture,
		}, { screenshot: null, rect: null, rawCapture: null, pdf: 'refused', captures: 0 });
	});

	test('refuses agent input while the exact BrowserView shows a browser extension page', async () => {
		const current = createTestView({ url: 'chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/popup.html' });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const results = [
			await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mousePressed', x: 1, y: 2, button: 'left', clickCount: 1 })),
			await service.dispatchExactViewInput(exact, 'Input.insertText', JSON.stringify({ text: 'secret' })),
		];
		assert.deepStrictEqual({ results: results.map(result => result.status === 'retryable' && /browser extension page/.test(result.message)), input: current.counters.input, prepareAutomation: current.counters.prepareAutomation }, { results: [true, true], input: 0, prepareAutomation: 0 });
	});

	test('requires preload registration ack and revalidates focus and identity before debugger send', async () => {
		const current = createTestView({ automationReady: false, automationFailure: 'ack-timeout' });
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1', undefined, undefined, () => { });
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const params = JSON.stringify({ type: 'keyDown', key: 'Escape', code: 'Escape' });

		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression could not be registered (the page did not answer in time, it may be busy; retry in a moment)',
		});
		assert.strictEqual(current.counters.input, 0);
		// A busy page is not asked again inside the same input
		assert.strictEqual(current.counters.prepareAutomation, 1);

		current.state.automationReady = true;
		current.state.onPrepareAutomation = () => { current.state.focused = true; };
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: the bound BrowserView became focused before input dispatch (the user started interacting with the page). Ask the user to click outside the page, for example on the terminal, and then retry.',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 0);
		assert.strictEqual(current.counters.completeAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 1);

		current.state.focused = false;
		current.state.onPrepareAutomation = () => registry.views.set('view-1', replacement.view);
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView authority changed before input dispatch',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 0);
		assert.strictEqual(current.counters.completeAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 2);

		registry.views.set('view-1', current.view);
		current.state.onPrepareAutomation = undefined;
		current.state.automationCommitReady = false;
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression was cancelled before input dispatch',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 1);
		assert.strictEqual(current.counters.completeAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 3);
	});

	test('names the kinds of frames that did not answer when the key preparation timed out', async () => {
		const current = createTestView({ automationReady: false, automationFailure: 'ack-timeout', automationFailureDetail: { unansweredFrames: 'cross-origin=1,sandbox=1', awaitedFrames: 3, framesWithoutPreload: 4 } });
		const registry = createRegistry({ 'view-1': current.view });
		const reports: unknown[] = [];
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1', undefined, undefined, (phase, reason, detail) => reports.push({ phase, reason, detail }));
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;

		assert.deepStrictEqual({
			result: await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', JSON.stringify({ type: 'keyDown', key: 'a', code: 'KeyA' })),
			reports,
			sent: current.counters.input,
		}, {
			result: { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression could not be registered (the page did not answer in time (frames that did not answer: cross-origin=1,sandbox=1, of 3 waited for), it may be busy or still loading; retry in a moment)' },
			reports: [{ phase: 'register', reason: 'ack-timeout', detail: { unansweredFrames: 'cross-origin=1,sandbox=1', awaitedFrames: 3, framesWithoutPreload: 4 } }],
			sent: 0,
		});
	});

	test('prepares the key once more when a navigation or a frame change cancelled the first preparation', async () => {
		const current = createTestView({ automationReady: false, automationFailure: 'cleared' });
		current.state.onPrepareAutomation = () => {
			if (current.counters.prepareAutomation === 2) {
				current.state.automationReady = true;
			}
		};
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1', undefined, undefined, () => { });
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const params = JSON.stringify({ type: 'keyDown', key: 'a', code: 'KeyA' });

		const retried = await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params);
		current.state.automationReady = false;
		current.state.automationFailure = 'frames-changed';
		current.state.onPrepareAutomation = undefined;
		const twice = await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params);
		assert.deepStrictEqual({
			retried: retried.status,
			twice,
			prepared: current.counters.prepareAutomation,
			sent: current.counters.input,
		}, {
			retried: 'success',
			twice: { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression could not be registered (frames on the page changed while the key was being prepared; retry)' },
			prepared: 4,
			sent: 1,
		});
	});

	test('activates preload suppression in a second phase and revalidates focus and identity afterwards', async () => {
		const current = createTestView({ automationActivateReady: false });
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1', undefined, undefined, () => { });
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const params = JSON.stringify({ type: 'keyDown', key: 'Escape', code: 'Escape' });

		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression could not be activated (retry)',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 1);

		current.state.automationActivateReady = true;
		current.state.onActivateAutomation = () => { current.state.focused = true; };
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: the bound BrowserView became focused before input dispatch (the user started interacting with the page). Ask the user to click outside the page, for example on the terminal, and then retry.',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 2);

		current.state.focused = false;
		current.state.onActivateAutomation = () => registry.views.set('view-1', replacement.view);
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchKeyEvent', params), {
			status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView authority changed before input dispatch',
		});
		assert.strictEqual(current.counters.input, 0);
		assert.strictEqual(current.counters.commitAutomation, 0);
		assert.strictEqual(current.counters.cancelAutomation, 3);
	});

	test('reports target replacement and debugger failure after send as outcome unknown', async () => {
		const current = createTestView();
		const replacement = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const params = JSON.stringify({ type: 'mouseMoved', x: 1, y: 2 });

		current.state.onInput = () => registry.views.set('view-1', replacement.view);
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', params), {
			status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: exact BrowserView authority changed after input dispatch',
		});

		registry.views.set('view-1', current.view);
		current.state.onInput = undefined;
		current.state.inputResult = Promise.reject(new Error('debugger detached'));
		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', params), {
			status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: BrowserView debugger input dispatch did not complete',
		});
		assert.strictEqual(current.counters.focus, 0);
	});

	test('reports even a focus then blur transition during debugger send as outcome unknown', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		current.state.onInput = () => {
			current.state.focused = true;
			current.state.focusAuthority = Object.freeze({});
			current.state.focused = false;
			current.state.focusAuthority = Object.freeze({});
		};

		assert.deepStrictEqual(await service.dispatchExactViewInput(exact, 'Input.dispatchMouseEvent', JSON.stringify({ type: 'mouseMoved', x: 1, y: 2 })), {
			status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: BrowserView focus authority changed after input dispatch',
		});
		assert.strictEqual(current.counters.input, 1);
		assert.strictEqual(current.counters.focus, 0);
	});

	test('rejects unsupported or malformed input before touching an exact BrowserView', async () => {
		const current = createTestView();
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		const callsBefore = registry.calls.count;

		for (const [method, params] of [
			['Input.setIgnoreInputEvents', '{}'],
			['Input.dispatchKeyEvent', JSON.stringify({ type: 'keyDown', key: 'A' })],
			['Runtime.evaluate', '{}'],
			['Input.insertText', '{'],
		] as const) {
			const result = await service.dispatchExactViewInput(exact, method, params);
			assert.strictEqual(result.status, 'retryable');
			assert.match(result.status === 'retryable' ? result.message : '', new RegExp(method.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
		}
		assert.strictEqual(registry.calls.count, callsBefore);
		assert.strictEqual(current.counters.input, 0);
	});

	test('exact paths are independent from all viewId-only legacy and focus methods', async () => {
		const current = createTestView({ visible: true });
		const registry = createRegistry({ 'view-1': current.view });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease-1');
		const exact = (await service.resolveExactViewDescriptor(1, 'view-1'))!;
		for (const method of ['resolveTargetId'] as const) {
			Reflect.set(service, method, () => { throw new Error(`legacy ${method} called`); });
		}

		assert.strictEqual(await service.isExactViewVisible(exact), true);
		assert.strictEqual(await service.captureExactViewScreenshot(exact, {}), Buffer.from('image').toString('base64'));
		assert.strictEqual(await service.setExactViewBackgroundThrottling(exact, false), true);
		assert.strictEqual(current.counters.focus, 0);
	});

	test('remembers which tab opened a tab only for the window it is in, and forgets it when the tab closes', async () => {
		const child = createTestView();
		const closeListeners: (() => void)[] = [];
		const childView = Object.assign(Object.create(child.view as object) as object, {
			onDidClose: (listener: () => void) => {
				closeListeners.push(listener);
				return { dispose: () => closeListeners.splice(closeListeners.indexOf(listener), 1) };
			},
		}) as unknown as BrowserView;
		const registry = createRegistry({ child: childView });
		const service = new ParadisCdpTargetService(registry.service, () => 'lease');
		(Reflect.get(service, 'recordOpener') as (view: BrowserView, childId: string, parentId: string) => void).call(service, childView, 'child', 'parent');
		const whileOpen = [await service.getOpenerViewId(1, 'child'), await service.getOpenerViewId(2, 'child'), await service.getOpenerViewId(1, 'other'), await service.getOpenerViewId('1', 'child')];
		for (const listener of [...closeListeners]) {
			listener();
		}
		assert.deepStrictEqual({ whileOpen, afterClose: await service.getOpenerViewId(1, 'child'), listeners: closeListeners.length }, {
			whileOpen: ['parent', null, null, null],
			afterClose: null,
			listeners: 0,
		});
	});
});
