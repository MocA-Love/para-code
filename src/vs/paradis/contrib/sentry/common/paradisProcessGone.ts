/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/** The process details needed to construct a child-process-gone diagnostic. */
export interface IParadisChildProcessGoneDetails {
	readonly type: string;
	readonly name?: string;
	readonly serviceName?: string;
	readonly reason: string;
	readonly exitCode: number;
}

/** The process details needed to construct a render-process-gone diagnostic. */
export interface IParadisRenderProcessGoneDetails {
	readonly reason: string;
	readonly exitCode: number;
}

interface IParadisProcessGoneDiagnostic {
	readonly operation: string;
	readonly error: Error;
	readonly safeExtra: Record<string, unknown>;
}

const CLEAN_EXIT_REASON = 'clean-exit';
const KILLED_REASON = 'killed';

/**
 * How long a `killed` exit waits before it is reported. Quitting kills every child process and
 * renderer, and when the whole process group gets SIGTERM the children can die before the main
 * process hears `before-quit`. A `killed` exit followed by a quit within this time was part of the
 * shutdown, not a fault (2026-12: one build quit by SIGTERM 0 to 2 minutes after each start sent one
 * `killed` per child, 7 kinds per start, 2,814 events in 3 days).
 */
export const PARADIS_KILLED_REPORT_DELAY_MS = 2_000;

/**
 * Which surface a renderer drew: a Para Code window, a page of the built-in browser, an Electron
 * `<webview>`, or something else. Only Electron's fixed type word is read, never the URL or title.
 */
export type ParadisRendererSurface = 'window' | 'browser-page' | 'webview' | 'other' | 'unknown';

/** Reads {@link ParadisRendererSurface} from a WebContents without importing Electron. */
export function paradisRendererSurface(webContents: unknown): ParadisRendererSurface {
	try {
		const getType = (webContents as { getType?: unknown } | undefined)?.getType;
		if (typeof getType !== 'function') {
			return 'unknown';
		}
		switch (getType.call(webContents)) {
			case 'window': return 'window';
			// Built-in browser pages are WebContentsView, whose WebContents reports `browserView`.
			case 'browserView': return 'browser-page';
			case 'webview': return 'webview';
			default: return 'other';
		}
	} catch {
		return 'unknown';
	}
}

/**
 * Normalizes a process label for use inside a Sentry fingerprint (`paradisSentryFingerprint`).
 *
 * Every child-process-gone diagnostic throws `new Error(...)` from the same line, so without a
 * differentiating `operation` Sentry's grouping (and ours, which mirrors it via `para.operation`)
 * folds every process — GPU, Network Service, fileWatcher, extensionHost — that dies with the same
 * `reason` into a single issue (observed: a "GPU (killed)" issue with `safe_process_name: "Network
 * Service"` events mixed in). Strips a trailing instance index (`fileWatcher-3` → `fileWatcher`) so
 * repeated crashes of the same *kind* of utility process still group together instead of spawning
 * one issue per instance count.
 */
function paradisNormalizeProcessLabel(label: string): string {
	return label
		.replace(/[-_]\d+$/, '')
		.replace(/\./g, '-')
		.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
		.replace(/[^A-Za-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.toLowerCase();
}

/** Minimal event source used to register process-gone diagnostics without importing Electron. */
export interface IParadisProcessGoneEventSource {
	on(event: 'child-process-gone', listener: (event: object, details: IParadisChildProcessGoneDetails) => void): void;
	on(event: 'render-process-gone', listener: (event: object, webContents: object, details: IParadisRenderProcessGoneDetails) => void): void;
	on(event: 'before-quit', listener: () => void): void;
	on(event: 'will-quit', listener: () => void): void;
}

/** Timer seam for {@link registerParadisProcessGoneDiagnosticListeners} (unit tests). */
export interface IParadisProcessGoneTimer {
	setTimeout(callback: () => void, ms: number): unknown;
}

/** Reporter boundary consumed by process-gone diagnostics. */
export type ParadisProcessGoneReporter = (
	scope: 'owned',
	feature: 'process-lifecycle',
	operation: string,
	error: Error,
	safeExtra: Record<string, unknown>,
) => void;

/**
 * Creates a privacy-safe diagnostic payload for an unexpectedly exited child process.
 */
export function createParadisChildProcessGoneDiagnostic(details: IParadisChildProcessGoneDetails, durationMs: number): IParadisProcessGoneDiagnostic | undefined {
	if (details.reason === CLEAN_EXIT_REASON) {
		return undefined;
	}

	const label = details.name ?? details.serviceName ?? details.type;
	return {
		operation: `child-process-gone-${details.reason}-${paradisNormalizeProcessLabel(label)}`,
		error: new Error(`Child process gone: ${details.type}/${label} (${details.reason})`),
		safeExtra: {
			process_type: details.type,
			failure_code: details.reason,
			exit_code: details.exitCode,
			duration_ms: durationMs,
			safe_service_name: details.serviceName,
			safe_process_name: details.name,
		},
	};
}

/**
 * Creates a privacy-safe diagnostic payload for an unexpectedly exited renderer process.
 */
export function createParadisRenderProcessGoneDiagnostic(details: IParadisRenderProcessGoneDetails, durationMs: number, surface: ParadisRendererSurface = 'unknown'): IParadisProcessGoneDiagnostic | undefined {
	if (details.reason === CLEAN_EXIT_REASON) {
		return undefined;
	}

	// The surface is part of the operation, so a crashed page of the built-in browser (often a large local
	// development page running out of memory) is its own issue instead of mixing with a crashed window.
	return {
		operation: `render-process-gone-${details.reason}-${surface}`,
		error: new Error(`Renderer process gone (${details.reason})`),
		safeExtra: {
			process_type: 'renderer',
			failure_code: details.reason,
			exit_code: details.exitCode,
			duration_ms: durationMs,
			safe_surface: surface,
		},
	};
}

/**
 * Registers process-gone handlers without coupling the diagnostic behavior to Electron.
 */
export function registerParadisProcessGoneDiagnosticListeners(eventSource: IParadisProcessGoneEventSource, reporter: ParadisProcessGoneReporter, durationMs: () => number, timer: IParadisProcessGoneTimer = globalThis): void {
	// Electron turns SIGTERM into a normal quit, so `before-quit` also covers a quit by signal.
	let quitting = false;
	const markQuitting = () => { quitting = true; };
	eventSource.on('before-quit', markQuitting);
	eventSource.on('will-quit', markQuitting);

	const report = (reason: string, diagnostic: IParadisProcessGoneDiagnostic | undefined) => {
		if (diagnostic === undefined) {
			return;
		}
		if (reason !== KILLED_REASON) {
			reporter('owned', 'process-lifecycle', diagnostic.operation, diagnostic.error, diagnostic.safeExtra);
			return;
		}
		if (quitting) {
			return;
		}
		// A `killed` exit is held back briefly and dropped when the app starts to quit in the meantime.
		timer.setTimeout(() => {
			if (!quitting) {
				reporter('owned', 'process-lifecycle', diagnostic.operation, diagnostic.error, diagnostic.safeExtra);
			}
		}, PARADIS_KILLED_REPORT_DELAY_MS);
	};

	eventSource.on('child-process-gone', (_event, details) => {
		report(details.reason, createParadisChildProcessGoneDiagnostic(details, durationMs()));
	});

	eventSource.on('render-process-gone', (_event, webContents, details) => {
		report(details.reason, createParadisRenderProcessGoneDiagnostic(details, durationMs(), paradisRendererSurface(webContents)));
	});
}
