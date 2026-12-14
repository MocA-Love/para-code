/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type * as SentryUtility from '@sentry/electron/utility';
import { isParadisSentryDisabledByEnv } from '../../../../platform/environment/common/paradisSentryOptOut.js';
import { isParadisSentryDevelopmentBuild, paradisSentryCaptureFile } from '../common/paradisSentryConfiguration.js';
import { configureParadisSentryIdentityFromOs } from '../node/paradisSentryIdentity.js';
import { configureParadisDiagnosticReporter, configureParadisDiagnosticTagSetter, configureParadisSpanAttributeSetter, configureParadisSpanRunner, IParadisSpanOptions, ParadisDiagnosticSeverity, ParadisSpanAttributes, paradisDedupeFingerprint, paradisSafeErrorExtra, paradisSafeErrorTags, toParadisSentrySafeError } from '../common/paradisSentryDiagnostics.js';
import { paradisPrepareSentryBreadcrumb, paradisPrepareSentryEvent, paradisPrepareSentryTransaction } from '../common/paradisSentryEvent.js';

let sentry: typeof SentryUtility | undefined;

// Builds run out of sources do not report (see isParadisSentryDevelopmentBuild); the shared process
// inherits VSCODE_DEV from main, which skips its own init under the same test. Without the SDK, the
// capture and span functions below fall through (`sentry` stays undefined). The same goes when the
// user turned crash reporting off, and for builds not made from a release tag: main decides that and
// passes it down in the environment. Capture mode (paradisSentryCaptureFile) starts it in a build out
// of sources too; nothing leaves the machine then, because the envelopes go out through main's transport.
if ((!isParadisSentryDevelopmentBuild(process.env) || paradisSentryCaptureFile(process.env)) && !isParadisSentryDisabledByEnv(process.env)) {
	configureParadisSentryIdentityFromOs(process.env);
	// '@sentry/electron/utility' is loaded with a dynamic import so the bundler keeps it
	// external and it resolves from node_modules.asar at runtime via the bootstrap loader
	// hooks (a static import would get inlined into the shared-process bundle by the
	// build-time @sentry inlining rule in build/next/index.ts, dragging the whole
	// node/opentelemetry graph — with its dynamic requires — into the bundle).
	import('@sentry/electron/utility').then(Sentry => {
		Sentry.init({
			sendDefaultPii: false,
			includeLocalVariables: false,
			enableLogs: false,
			tracesSampler: context => context.name.startsWith('para.') ? 1 : 0,
			// Do not add `sentry-trace` / `baggage` headers to outgoing requests: they would hand our trace id,
			// release and DSN public key to every server Para Code talks to (GitHub, the user's own servers).
			tracePropagationTargets: [],
			beforeBreadcrumb: breadcrumb => paradisPrepareSentryBreadcrumb(breadcrumb),
			beforeSend: event => paradisPrepareSentryEvent(event, 'utility'),
			beforeSendTransaction: event => paradisPrepareSentryTransaction(event, 'utility'),
		});

		Sentry.setTags({
			'para.scope': 'unknown',
			'process.type': 'utility',
			'device.arch': process.arch,
			'os.name': process.platform,
		});
		configureParadisDiagnosticTagSetter((key, value) => Sentry.setTag(key, value));
		configureParadisDiagnosticReporter((scope, feature, operation, error, safeExtra, severity) => {
			captureParadisUtilityException(scope, feature, operation, error, safeExtra, severity);
		});
		configureParadisSpanRunner((feature, operation, attributes, callback, options) =>
			startParadisUtilitySpan(feature, operation, callback, attributes, options));
		configureParadisSpanAttributeSetter(attributes => Sentry.getActiveSpan()?.setAttributes(attributes));
		sentry = Sentry;
	}).catch(error => {
		console.error('[Para Code] Failed to initialize shared-process Sentry.', error);
	});
}

export function captureParadisUtilityException(
	scope: 'owned' | 'patched',
	feature: string,
	operation: string,
	error: unknown,
	safeExtra?: Record<string, unknown>,
	severity?: ParadisDiagnosticSeverity,
): string {
	if (!sentry) {
		return '';
	}
	const Sentry = sentry;
	// The utility SDK has no scope sync, so nothing leaks from here; this mirrors the renderer
	// and main reporters (capture hint, not withScope) so all three stay identical.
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

export function startParadisUtilitySpan<T>(
	feature: string,
	operation: string,
	callback: () => T,
	attributes?: ParadisSpanAttributes,
	options?: IParadisSpanOptions,
): T {
	if (!sentry) {
		return callback();
	}
	return sentry.startSpan({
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
