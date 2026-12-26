/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Sentry へ網で出す直前の関門。main の transport の base（paradisSentryMain.ts）がここを通す。
// renderer・shared process の envelope も @sentry/electron が main の transport へ渡すので、
// デスクトップから出るものは、beforeSend を通らない種類（session・span・profile・添付）も含めて全部ここを通る。
// このファイルは Sentry の SDK を import しない（型も自前で持つ）。

import { IParadisSentryEvent, isParadisPlainSentryReleaseValue, paradisSanitizeSentryEvent, paradisSanitizeSentryText } from './paradisSentryCommon.js';
import { isRecord } from '../../../common/paradisGuards.js';

/**
 * How much the user lets Para Code send, from `telemetry.telemetryLevel` (upstream's levels):
 * - `off`: nothing.
 * - `crash`: native crashes (minidumps) only.
 * - `error`: crashes and JavaScript errors.
 * - `all`: also performance transactions, health beacons, usage counts and release-health sessions.
 */
export type ParadisSentryLevel = 'off' | 'crash' | 'error' | 'all';

const levelRank: Record<ParadisSentryLevel, number> = { off: 0, crash: 1, error: 2, all: 3 };

/** Maps upstream's `TelemetryLevel` number (NONE=0, CRASH=1, ERROR=2, USAGE=3) to a level. */
export function paradisSentryLevelFromTelemetryLevel(telemetryLevel: number): ParadisSentryLevel {
	if (telemetryLevel >= 3) {
		return 'all';
	}
	if (telemetryLevel === 2) {
		return 'error';
	}
	if (telemetryLevel === 1) {
		return 'crash';
	}
	return 'off';
}

/** One envelope item: a header naming its `type`, and a payload (an object, a string or bytes). */
export type ParadisSentryEnvelopeItem = [{ readonly type?: unknown;[key: string]: unknown }, unknown];
/** An envelope as the transport receives it: the envelope header and its items. */
export type ParadisSentryEnvelope = [Record<string, unknown>, ParadisSentryEnvelopeItem[]];

/** Why an item did not leave the client. */
export type ParadisSentryDropReason = 'level' | 'unsupported' | 'unreadable';

export interface IParadisSentryEnvelopeDecision {
	/** The envelope to send, or `undefined` when nothing in it may leave. */
	readonly envelope: ParadisSentryEnvelope | undefined;
	/** The item types that were dropped, with the reason. */
	readonly dropped: readonly { readonly type: string; readonly reason: ParadisSentryDropReason }[];
}

function itemType(item: ParadisSentryEnvelopeItem): string {
	return typeof item[0].type === 'string' ? item[0].type : 'unknown';
}

/** A JSON payload as an object, whatever form the transport received it in. */
function readJsonPayload(payload: unknown): Record<string, unknown> | undefined {
	if (isRecord(payload)) {
		return payload;
	}
	try {
		const text = typeof payload === 'string' ? payload : payload instanceof Uint8Array ? new TextDecoder().decode(payload) : undefined;
		const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function isMinidumpAttachment(item: ParadisSentryEnvelopeItem): boolean {
	return itemType(item) === 'attachment' && item[0].attachment_type === 'event.minidump';
}

/** A native crash: the SDK marks it `platform: native`, and a minidump travels in the same envelope. */
function isNativeCrashEnvelope(items: readonly ParadisSentryEnvelopeItem[], event: Record<string, unknown> | undefined): boolean {
	const rawTags = event?.tags;
	const tags = isRecord(rawTags) ? rawTags : undefined;
	return event?.platform === 'native' || tags?.['event.environment'] === 'native' || items.some(isMinidumpAttachment);
}

/**
 * The `user` a native crash event leaves with. An empty `geo` (what every other event carries, see
 * `paradisSanitizeSentryEvent`) is not enough here: native events from 2026-12-23 to 12-26 left with an empty
 * `geo` and still arrived with the city of the sender. Sentry serializes an empty `geo` away (`skip_serialization
 * = "empty"`) and normalizes native events a second time after symbolication, where the lookup finds no `geo`
 * any more (an inference: the JavaScript events, normalized once, stayed without a city). A `geo` with one value is not
 * empty, survives both passes, and every lookup skips an event that already has a `geo`. `region` holds a word
 * that names no place, not a location.
 */
const PARADIS_NATIVE_CRASH_USER = { geo: { region: 'not-collected' } };

/**
 * The lowest level at which an item may leave, or `undefined` when it never does. Item kinds Para Code
 * does not use (profiles, replays, logs, feedback, streamed spans, check-ins) are never sent, so a
 * future SDK default cannot start sending them unnoticed.
 */
function minimumLevel(type: string, nativeCrash: boolean): ParadisSentryLevel | undefined {
	switch (type) {
		case 'event':
			return nativeCrash ? 'crash' : 'error';
		case 'attachment':
			// Only the minidump of a native crash. Its contents cannot be redacted here; see the privacy document.
			return nativeCrash ? 'crash' : undefined;
		case 'transaction':
		case 'session':
		case 'sessions':
		case 'client_report':
			return 'all';
		default:
			return undefined;
	}
}

/** Release-health attributes that leave: the release and the environment. The IP and the user agent do not. */
function sanitizeSessionAttributes(attrs: unknown): unknown {
	if (!isRecord(attrs)) {
		return undefined;
	}
	return Object.fromEntries(Object.entries(attrs).filter(([key, value]) => (key === 'release' || key === 'environment') && isParadisPlainSentryReleaseValue(value)));
}

/**
 * Fields of a release-health session that leave. The distinct id (`did`, a per-install id) does not, and
 * neither does any field a future SDK adds. `abnormal_mechanism` is a word from a fixed list.
 */
const paradisSessionFields = new Set(['sid', 'init', 'started', 'timestamp', 'status', 'errors', 'duration', 'seq']);
/** Counters of one bucket of aggregated sessions. */
const paradisSessionBucketFields = new Set(['started', 'exited', 'errored', 'abnormal', 'crashed']);

function sanitizeSession(session: Record<string, unknown>): Record<string, unknown> {
	const kept: Record<string, unknown> = Object.fromEntries(Object.entries(session).filter(([key]) => paradisSessionFields.has(key)));
	if (typeof session.abnormal_mechanism === 'string' && /^[a-z_]{1,40}$/.test(session.abnormal_mechanism)) {
		kept.abnormal_mechanism = session.abnormal_mechanism;
	}
	if (session.attrs !== undefined) {
		kept.attrs = sanitizeSessionAttributes(session.attrs);
	}
	return kept;
}

/** Aggregated sessions: the attributes and the counters of each bucket. */
function sanitizeSessionAggregates(sessions: Record<string, unknown>): Record<string, unknown> {
	const buckets = sessions.aggregates;
	return {
		...(sessions.attrs !== undefined ? { attrs: sanitizeSessionAttributes(sessions.attrs) } : {}),
		...(Array.isArray(buckets) ? { aggregates: buckets.map(bucket => isRecord(bucket) ? Object.fromEntries(Object.entries(bucket).filter(([key]) => paradisSessionBucketFields.has(key))) : bucket) } : {}),
	};
}


/** The envelope header's trace context names a user segment and id in some SDKs; only the sampling facts stay. */
const paradisTraceHeaderFields = new Set(['trace_id', 'public_key', 'release', 'environment', 'sample_rate', 'sampled', 'sample_rand', 'transaction']);

function sanitizeEnvelopeHeader(header: Record<string, unknown>): Record<string, unknown> {
	const trace = isRecord(header.trace) ? header.trace : undefined;
	if (!trace) {
		return header;
	}
	const kept = Object.fromEntries(Object.entries(trace).filter(([key, value]) => paradisTraceHeaderFields.has(key) && (key === 'transaction' || typeof value === 'number' || typeof value === 'boolean' || isParadisPlainSentryReleaseValue(value))));
	if (typeof kept.transaction === 'string') {
		kept.transaction = paradisSanitizeSentryText(kept.transaction);
	}
	return { ...header, trace: kept };
}

/**
 * Filters an envelope for the given level and runs the final redaction pass over every payload it
 * keeps. Events and transactions were already sanitized in `beforeSend`; running the same rules again
 * here also covers the items that never went through it (sessions, envelopes a renderer handed to the
 * main transport directly, envelopes stored on disk by an older version and re-sent at startup).
 */
export function paradisFilterSentryEnvelope(envelope: ParadisSentryEnvelope, level: ParadisSentryLevel): IParadisSentryEnvelopeDecision {
	const [header, items] = envelope;
	const dropped: { type: string; reason: ParadisSentryDropReason }[] = [];
	if (level === 'off') {
		return { envelope: undefined, dropped: items.map(item => ({ type: itemType(item), reason: 'level' })) };
	}
	const eventItem = items.find(item => itemType(item) === 'event');
	const event = eventItem ? readJsonPayload(eventItem[1]) : undefined;
	const nativeCrash = isNativeCrashEnvelope(items, event);

	const kept: ParadisSentryEnvelopeItem[] = [];
	for (const item of items) {
		const type = itemType(item);
		const minimum = minimumLevel(type, nativeCrash);
		if (minimum === undefined) {
			dropped.push({ type, reason: 'unsupported' });
			continue;
		}
		if (levelRank[level] < levelRank[minimum]) {
			dropped.push({ type, reason: 'level' });
			continue;
		}
		if (type === 'attachment') {
			// Only the minidump itself: anything else attached to a crash event (a scope attachment) is not sent.
			if (isMinidumpAttachment(item)) {
				kept.push(item);
			} else {
				dropped.push({ type, reason: 'unsupported' });
			}
			continue;
		}
		const payload = readJsonPayload(item[1]);
		if (payload === undefined) {
			dropped.push({ type, reason: 'unreadable' });
			continue;
		}
		let sanitized: Record<string, unknown>;
		switch (type) {
			case 'event':
			case 'transaction':
				sanitized = paradisSanitizeSentryEvent(payload as IParadisSentryEvent) as Record<string, unknown>;
				if (type === 'event' && nativeCrash) {
					sanitized = { ...sanitized, user: PARADIS_NATIVE_CRASH_USER };
				}
				break;
			case 'session':
				sanitized = sanitizeSession(payload);
				break;
			case 'sessions':
				sanitized = sanitizeSessionAggregates(payload);
				break;
			default:
				sanitized = payload;
		}
		// The header's `length` (if any) described the old payload; the serializer recomputes it.
		const { length: _length, ...itemHeader } = item[0];
		kept.push([itemHeader, sanitized]);
	}
	// An attachment without its event would be orphaned: Sentry discards it, so do not send it at all.
	if (!kept.some(item => itemType(item) !== 'attachment')) {
		for (const item of kept) {
			dropped.push({ type: itemType(item), reason: 'level' });
		}
		return { envelope: undefined, dropped };
	}
	return { envelope: [sanitizeEnvelopeHeader(header), kept], dropped };
}

/** An envelope in a form that can be written as JSON and read by a person: binary payloads become their size. */
export interface IParadisSentryEnvelopeSummary {
	readonly header: Record<string, unknown>;
	readonly items: readonly { readonly type: string; readonly header: Record<string, unknown>; readonly payload: unknown }[];
}

export function paradisSummarizeSentryEnvelope(envelope: ParadisSentryEnvelope): IParadisSentryEnvelopeSummary {
	const [header, items] = envelope;
	return {
		header,
		items: items.map(item => {
			const payload = item[1];
			const readable = payload instanceof Uint8Array
				? { binary: true, bytes: payload.byteLength }
				: typeof payload === 'string' ? (readJsonPayload(payload) ?? { text: payload.length }) : payload;
			return { type: itemType(item), header: { ...item[0] }, payload: readable };
		}),
	};
}
