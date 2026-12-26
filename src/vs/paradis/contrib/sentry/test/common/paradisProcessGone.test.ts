/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	PARADIS_KILLED_REPORT_DELAY_MS,
	PARADIS_QUIT_KILLED_WINDOW_MS,
	createParadisChildProcessGoneDiagnostic,
	createParadisRenderProcessGoneDiagnostic,
	registerParadisProcessGoneDiagnosticListeners,
	type IParadisChildProcessGoneDetails,
	type IParadisRenderProcessGoneDetails,
	type IParadisProcessGoneEventSource,
	type IParadisProcessGoneTimer,
	paradisClassifyRendererSurface,
} from '../../common/paradisProcessGone.js';

class FakeProcessGoneEventSource implements IParadisProcessGoneEventSource {
	private childProcessGoneListener: ((event: object, details: IParadisChildProcessGoneDetails) => void) | undefined;
	private renderProcessGoneListener: ((event: object, webContents: object, details: IParadisRenderProcessGoneDetails) => void) | undefined;
	private readonly quitListeners: (() => void)[] = [];
	private readonly willQuitListeners: (() => void)[] = [];

	on(event: 'child-process-gone', listener: (event: object, details: IParadisChildProcessGoneDetails) => void): void;
	on(event: 'render-process-gone', listener: (event: object, webContents: object, details: IParadisRenderProcessGoneDetails) => void): void;
	on(event: 'before-quit', listener: () => void): void;
	on(event: 'will-quit', listener: () => void): void;
	on(event: 'child-process-gone' | 'render-process-gone' | 'before-quit' | 'will-quit', listener: ((event: object, details: IParadisChildProcessGoneDetails) => void) | ((event: object, webContents: object, details: IParadisRenderProcessGoneDetails) => void) | (() => void)): void {
		if (event === 'child-process-gone') {
			this.childProcessGoneListener = listener as (event: object, details: IParadisChildProcessGoneDetails) => void;
		} else if (event === 'render-process-gone') {
			this.renderProcessGoneListener = listener as (event: object, webContents: object, details: IParadisRenderProcessGoneDetails) => void;
		} else if (event === 'before-quit') {
			this.quitListeners.push(listener as () => void);
		} else {
			this.willQuitListeners.push(listener as () => void);
		}
	}

	emitBeforeQuit(): void {
		this.quitListeners.forEach(listener => listener());
	}

	emitWillQuit(): void {
		this.willQuitListeners.forEach(listener => listener());
	}

	emitChildProcessGone(details: IParadisChildProcessGoneDetails): void {
		this.childProcessGoneListener?.({}, details);
	}

	emitRenderProcessGone(webContents: object, details: IParadisRenderProcessGoneDetails): void {
		this.renderProcessGoneListener?.({}, webContents, details);
	}
}

/** A clock the test moves; held-back reports run when their time comes. */
class ManualTimer implements IParadisProcessGoneTimer {
	time = 1_000;
	private readonly pending: { readonly callback: () => void; readonly at: number }[] = [];
	now(): number {
		return this.time;
	}
	setTimeout(callback: () => void, ms: number): unknown {
		this.pending.push({ callback, at: this.time + ms });
		return this.pending.length;
	}
	advance(ms: number): void {
		this.time += ms;
		for (const timer of this.pending.filter(item => item.at <= this.time)) {
			this.pending.splice(this.pending.indexOf(timer), 1);
			timer.callback();
		}
	}
}

/** A crashed WebContents with fields that must never be read. */
function webContents(surface: string): object {
	return { surface, url: 'file:///Users/alice/private-project/readme.md', title: 'Private Project' };
}
const surfaceOf = (contents: object) => (contents as { surface: 'window' | 'browser-page' }).surface;

suite('ParadisProcessGone', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('child process diagnostic prefers its explicit name over service and type', () => {
		const diagnostic = createParadisChildProcessGoneDiagnostic({
			type: 'Utility',
			name: 'fileWatcher',
			serviceName: 'node.mojom.NodeService',
			reason: 'crashed',
			exitCode: 9,
		}, 4_200);

		assert.deepStrictEqual(diagnostic && {
			operation: diagnostic.operation,
			errorMessage: diagnostic.error.message,
			safeExtra: diagnostic.safeExtra,
		}, {
			operation: 'child-process-gone-crashed-file-watcher',
			errorMessage: 'Child process gone: Utility/fileWatcher (crashed)',
			safeExtra: {
				process_type: 'Utility',
				failure_code: 'crashed',
				exit_code: 9,
				duration_ms: 4_200,
				safe_service_name: 'node.mojom.NodeService',
				safe_process_name: 'fileWatcher',
			},
		});
	});

	test('child process diagnostic uses its service name when its explicit name is absent', () => {
		const diagnostic = createParadisChildProcessGoneDiagnostic({
			type: 'Utility',
			serviceName: 'node.mojom.NodeService',
			reason: 'killed',
			exitCode: 15,
		}, 250);

		assert.strictEqual(diagnostic?.error.message, 'Child process gone: Utility/node.mojom.NodeService (killed)');
	});

	test('child process diagnostic uses its type when it has no name or service name', () => {
		const diagnostic = createParadisChildProcessGoneDiagnostic({
			type: 'GPU',
			reason: 'abnormal-exit',
			exitCode: 1,
		}, 250);

		assert.strictEqual(diagnostic?.error.message, 'Child process gone: GPU/GPU (abnormal-exit)');
	});

	test('child process diagnostic operation distinguishes process kinds and ignores instance indices', () => {
		const gpuKilled = createParadisChildProcessGoneDiagnostic({ type: 'GPU', reason: 'killed', exitCode: 9 }, 250);
		const networkKilled = createParadisChildProcessGoneDiagnostic({ type: 'Utility', name: 'Network Service', reason: 'killed', exitCode: 9 }, 250);
		const watcherFirst = createParadisChildProcessGoneDiagnostic({ type: 'Utility', name: 'fileWatcher-1', reason: 'crashed', exitCode: 9 }, 250);
		const watcherThird = createParadisChildProcessGoneDiagnostic({ type: 'Utility', name: 'fileWatcher-3', reason: 'crashed', exitCode: 9 }, 250);

		// Same reason, different process kinds: distinct operations, so they no longer share a Sentry issue.
		assert.notStrictEqual(gpuKilled?.operation, networkKilled?.operation);
		// Same process kind, different instance index: same operation, so repeats still group together.
		assert.strictEqual(watcherFirst?.operation, watcherThird?.operation);
		assert.strictEqual(watcherFirst?.operation, 'child-process-gone-crashed-file-watcher');
	});

	test('does not create diagnostics for clean child or renderer exits', () => {
		assert.strictEqual(createParadisChildProcessGoneDiagnostic({
			type: 'Utility',
			reason: 'clean-exit',
			exitCode: 0,
		}, 100), undefined);
		assert.strictEqual(createParadisRenderProcessGoneDiagnostic({
			reason: 'clean-exit',
			exitCode: 0,
		}, 100), undefined);
	});

	test('renderer diagnostic excludes URL, title, and WebContents information', () => {
		const details = {
			reason: 'crashed',
			exitCode: 133,
			url: 'file:///Users/alice/private-project/readme.md',
			title: 'Private Project',
			webContentsId: 42,
		};
		const diagnostic = createParadisRenderProcessGoneDiagnostic(details, 3_000);

		assert.deepStrictEqual(diagnostic && {
			operation: diagnostic.operation,
			errorMessage: diagnostic.error.message,
			safeExtra: diagnostic.safeExtra,
		}, {
			operation: 'render-process-gone-crashed-unknown',
			errorMessage: 'Renderer process gone (crashed)',
			safeExtra: {
				process_type: 'renderer',
				failure_code: 'crashed',
				exit_code: 133,
				duration_ms: 3_000,
				safe_surface: 'unknown',
			},
		});
	});

	test('registers both process-gone listeners and reports only unexpected exits with safe payloads', () => {
		const eventSource = new FakeProcessGoneEventSource();
		const reports: Array<[string, string, string, string, Record<string, unknown> | undefined]> = [];
		registerParadisProcessGoneDiagnosticListeners(eventSource, (scope, feature, operation, error, safeExtra) => {
			reports.push([scope, feature, operation, error.message, safeExtra]);
		}, () => 8_000, surfaceOf);

		eventSource.emitChildProcessGone({ type: 'Utility', name: 'extensionHost', serviceName: 'node.mojom.NodeService', reason: 'crashed', exitCode: 9 });
		eventSource.emitChildProcessGone({ type: 'GPU', reason: 'clean-exit', exitCode: 0 });
		eventSource.emitRenderProcessGone(webContents('browser-page'), { reason: 'oom', exitCode: 134 });
		eventSource.emitRenderProcessGone(webContents('window'), { reason: 'clean-exit', exitCode: 0 });

		assert.deepStrictEqual(reports, [
			[
				'owned',
				'process-lifecycle',
				'child-process-gone-crashed-extension-host',
				'Child process gone: Utility/extensionHost (crashed)',
				{
					process_type: 'Utility',
					failure_code: 'crashed',
					exit_code: 9,
					duration_ms: 8_000,
					safe_service_name: 'node.mojom.NodeService',
					safe_process_name: 'extensionHost',
				},
			],
			[
				'owned',
				'process-lifecycle',
				'render-process-gone-oom-browser-page',
				'Renderer process gone (oom)',
				{
					process_type: 'renderer',
					failure_code: 'oom',
					exit_code: 134,
					duration_ms: 8_000,
					safe_surface: 'browser-page',
				},
			],
		]);
		assert.ok(!JSON.stringify(reports).includes('alice') && !JSON.stringify(reports).includes('Private'));
	});

	test('tells a Para Code window, a built-in browser page and a webview apart', () => {
		// A WebContentsView reports `window` like a window does (Electron 42), so only being a window's own WebContents decides.
		assert.deepStrictEqual([
			paradisClassifyRendererSurface('window', true),
			paradisClassifyRendererSurface('window', false),
			paradisClassifyRendererSurface('browserView', false),
			paradisClassifyRendererSurface('webview', false),
			paradisClassifyRendererSurface('backgroundPage', false),
			paradisClassifyRendererSurface(undefined, false),
		], ['window', 'browser-page', 'browser-page', 'webview', 'other', 'unknown']);
		const eventSource = new FakeProcessGoneEventSource();
		const operations: string[] = [];
		registerParadisProcessGoneDiagnosticListeners(eventSource, (_scope, _feature, operation) => operations.push(operation), () => 1, () => { throw new Error('destroyed'); });
		eventSource.emitRenderProcessGone(webContents('window'), { reason: 'crashed', exitCode: 11 });
		assert.deepStrictEqual(operations, ['render-process-gone-crashed-unknown']);
	});

	test('drops a killed exit that is part of a quit, and still reports one outside a quit or after a cancelled quit', () => {
		const run = (steps: (eventSource: FakeProcessGoneEventSource, timer: ManualTimer) => void) => {
			const eventSource = new FakeProcessGoneEventSource();
			const timer = new ManualTimer();
			const operations: string[] = [];
			registerParadisProcessGoneDiagnosticListeners(eventSource, (_scope, _feature, operation) => operations.push(operation), () => 1_000, surfaceOf, timer);
			steps(eventSource, timer);
			timer.advance(PARADIS_KILLED_REPORT_DELAY_MS);
			return operations;
		};
		const killed = (eventSource: FakeProcessGoneEventSource) => {
			eventSource.emitChildProcessGone({ type: 'Utility', name: 'fileWatcher', reason: 'killed', exitCode: 15 });
			eventSource.emitRenderProcessGone(webContents('window'), { reason: 'killed', exitCode: 15 });
		};
		const bothKilled = ['child-process-gone-killed-file-watcher', 'render-process-gone-killed-window'];
		assert.deepStrictEqual({
			notQuitting: run(eventSource => killed(eventSource)),
			// The process group got SIGTERM: the children die first, then the main process hears before-quit.
			quitRightAfter: run((eventSource, timer) => { killed(eventSource); timer.advance(100); eventSource.emitBeforeQuit(); }),
			duringQuit: run((eventSource, timer) => { eventSource.emitBeforeQuit(); timer.advance(5_000); killed(eventSource); }),
			// A window cancelled the quit (unsaved files); the app keeps running.
			afterCancelledQuit: run((eventSource, timer) => { eventSource.emitBeforeQuit(); timer.advance(PARADIS_QUIT_KILLED_WINDOW_MS + 1); killed(eventSource); }),
			// After will-quit the quit cannot be cancelled any more, however long it takes.
			longAfterWillQuit: run((eventSource, timer) => { eventSource.emitBeforeQuit(); eventSource.emitWillQuit(); timer.advance(10 * 60_000); killed(eventSource); }),
			// A crash is reported at once, also while quitting.
			crashWhileQuitting: run(eventSource => { eventSource.emitBeforeQuit(); eventSource.emitChildProcessGone({ type: 'GPU', reason: 'crashed', exitCode: 11 }); }),
			delays: [PARADIS_KILLED_REPORT_DELAY_MS, PARADIS_QUIT_KILLED_WINDOW_MS],
		}, {
			notQuitting: bothKilled,
			quitRightAfter: [],
			duringQuit: [],
			afterCancelledQuit: bothKilled,
			longAfterWillQuit: [],
			crashWhileQuitting: ['child-process-gone-crashed-gpu'],
			delays: [2_000, 30_000],
		});
	});

});
