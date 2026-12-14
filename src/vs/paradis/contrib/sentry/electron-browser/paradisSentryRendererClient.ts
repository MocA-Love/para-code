/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as Sentry from '@sentry/electron/renderer';
import { configureParadisDiagnosticReporter, configureParadisDiagnosticTagSetter, configureParadisSpanAttributeSetter, configureParadisSpanRunner, IParadisSpanOptions, ParadisDiagnosticSeverity, ParadisSpanAttributes, paradisDedupeFingerprint, paradisSafeErrorExtra, paradisSafeErrorTags, toParadisSentrySafeError } from '../common/paradisSentryDiagnostics.js';

import { paradisPrepareSentryBreadcrumb, paradisPrepareSentryEvent, paradisPrepareSentryTransaction } from '../common/paradisSentryEvent.js';

/**
 * Sample rate for spans that trace a routine user action rather than a failure.
 *
 * Errors are rare and every one is worth a payload; a space switch happens dozens of times a day
 * per user, so sending all of them would change the volume by orders of magnitude and there is no
 * rate limiter on the transaction path (`paradisPrepareSentryTransaction` deliberately skips the
 * one that guards events).
 *
 * **一時的に全件にしてある（2026-08-06）。** 0.1 で回した期間の実績は `para.workspaceSwitch.*` が
 * **本番で1件も届かない**というもので、しかもこのプロジェクトには renderer 由来の transaction が
 * 一度も存在しない。「そもそも経路が生きているのか」と「抽選で落ちているだけか」を区別できないと
 * 何も調整できないので、まず母数を作る。**分布が取れたら 0.1 へ戻すこと。**
 *
 * Only list actions that are that frequent here. Answering a question happens a few times a day at
 * most, so those spans stay at full rate — sampling them would leave too little to diagnose.
 */
const PARADIS_ROUTINE_TRACE_SAMPLE_RATE = 1;
const PARADIS_ROUTINE_TRACE_PREFIXES = ['para.workspaceSwitch.'];

/**
 * The part of the renderer Sentry setup that touches `@sentry/electron/renderer`.
 *
 * `paradisSentryRenderer.ts` loads this file with a dynamic import, and only in a packaged build
 * with crash reporting on. Builds run out of sources load `out/` as plain browser ESM over
 * vscode-file://, where the bare `@sentry/...` specifier cannot resolve; a static import of it in
 * the workbench graph failed the whole workbench import and left the window blank. The packaged
 * bundle has no code splitting, so esbuild inlines this file at the dynamic import, and
 * `inlineParadisSentryPlugin` inlines the static `@sentry` import below.
 *
 * Starts the renderer Sentry client and reports the insecure-context sentinel. Called once per window.
 */
export function startParadisRendererSentry(): void {
	initializeParadisRendererSentry();
	reportInsecureRendererContext();
}

function initializeParadisRendererSentry(): void {
	try {
		Sentry.init({
			sendDefaultPii: false,
			// Do not add `sentry-trace` / `baggage` headers to outgoing requests: they would hand our trace id,
			// release and DSN public key to every server Para Code talks to (GitHub, the user's own servers).
			tracePropagationTargets: [],
			enableLogs: false,
			tracesSampler: context => {
				if (!context.name.startsWith('para.')) {
					return 0;
				}
				return PARADIS_ROUTINE_TRACE_PREFIXES.some(prefix => context.name.startsWith(prefix))
					? PARADIS_ROUTINE_TRACE_SAMPLE_RATE
					: 1;
			},
			beforeBreadcrumb: breadcrumb => paradisPrepareSentryBreadcrumb(breadcrumb),
			beforeSend: event => paradisPrepareSentryEvent(event, 'renderer'),
			beforeSendTransaction: event => paradisPrepareSentryTransaction(event, 'renderer'),
		});

		Sentry.setTags({
			'para.scope': 'unknown',
			'process.type': 'renderer',
		});
		configureParadisDiagnosticTagSetter((key, value) => Sentry.setTag(key, value));
		configureParadisSpanRunner((feature, operation, attributes, callback, options) =>
			startParadisRendererSpan(feature, operation, callback, attributes, options));
		configureParadisSpanAttributeSetter(attributes => Sentry.getActiveSpan()?.setAttributes(attributes));
		configureParadisDiagnosticReporter((scope, feature, operation, error, safeExtra, severity) => {
			captureParadisRendererException(scope, feature, operation, error, safeExtra, severity);
		});
	} catch (error) {
		console.error('[Para Code] Failed to initialize renderer Sentry.', error);
	}
}

function reportInsecureRendererContext(): void {
	try {
		// Regression sentinel. `vscode-file` must stay registered as a secure scheme, otherwise the
		// workbench is not a secure context, `crypto.subtle` is undefined, and every webview (Markdown
		// preview, the Para Code file viewers, the changelog, extension webviews) fails to mount.
		// Upstream surfaces this only as an unhandled rejection the first time a webview is opened, and
		// the scope filter drops upstream-only events — so report it here instead: once per window, at
		// startup, whether or not the user ever opens a webview.
		if (!globalThis.isSecureContext || !globalThis.crypto?.subtle) {
			captureParadisRendererException('patched', 'webview', 'insecure-context',
				new Error('Renderer is not a secure context, so crypto.subtle is unavailable and webviews cannot mount'));
		}
	} catch (error) {
		console.error('[Para Code] Failed to report the insecure-context sentinel.', error);
	}
}

export function captureParadisRendererException(
	scope: 'owned' | 'patched',
	feature: string,
	operation: string,
	error: unknown,
	safeExtra?: Record<string, unknown>,
	severity?: ParadisDiagnosticSeverity,
): string {
	// The breadcrumb goes to the isolation scope, and any isolation-scope write makes
	// @sentry/electron ship the *merged* scope (including a withScope fork) to the main
	// process, whose handler only ever adds tags/extras. Reporting through withScope
	// therefore leaked every feature/operation/extra onto main's scope for the rest of
	// the session (see stripLeakedScopeFromNativeEvent in paradisSentryEvent.ts for the
	// damage). Attach the context to this one event via the capture hint instead; that
	// path clones a scope without notifying listeners.
	Sentry.addBreadcrumb({ category: `para.${feature}`, message: operation, data: safeExtra });
	const errorTags = paradisSafeErrorTags(error);
	return Sentry.captureException(toParadisSentrySafeError(feature, operation, error), {
		tags: {
			'para.scope': scope,
			'para.feature': feature,
			'para.operation': operation,
			...errorTags,
		},
		// Only for the SDK's Dedupe, which runs before beforeSend (see paradisDedupeFingerprint).
		fingerprint: paradisDedupeFingerprint(errorTags),
		// The error itself is dropped (toParadisSentrySafeError); these content-free facts about it
		// are what is left to diagnose with. The caller's own extras win on a key clash.
		extra: { ...paradisSafeErrorExtra(error), ...safeExtra },
		...(severity ? { level: severity } : {}),
	});
}

export function startParadisRendererSpan<T>(
	feature: string,
	operation: string,
	callback: () => T,
	attributes?: ParadisSpanAttributes,
	options?: IParadisSpanOptions,
): T {
	return Sentry.startSpan({
		name: `para.${feature}.${operation}`,
		op: `para.${feature}`,
		...(options?.forceTransaction ? { forceTransaction: true } : {}),
		attributes: {
			...attributes,
			'para.scope': 'owned',
			'para.feature': feature,
			'para.operation': operation,
		},
	}, callback);
}
