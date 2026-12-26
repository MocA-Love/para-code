/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisSentryEnvelope, ParadisSentryLevel, paradisFilterSentryEnvelope, paradisSentryLevelFromTelemetryLevel, paradisSummarizeSentryEnvelope } from '../../common/paradisSentryEnvelope.js';

function errorEnvelope(): ParadisSentryEnvelope {
	return [{ event_id: 'e1' }, [[{ type: 'event' }, { platform: 'javascript', message: 'failed at /Users/alice/x.ts', user: { id: 'u1' } }]]];
}

function minidumpEnvelope(): ParadisSentryEnvelope {
	return [{ event_id: 'e2' }, [
		[{ type: 'event' }, { platform: 'native' }],
		[{ type: 'attachment', attachment_type: 'event.minidump', filename: 'x.dmp' }, new Uint8Array([1, 2, 3])],
	]];
}

function itemTypes(envelope: ParadisSentryEnvelope | undefined): string[] | undefined {
	return envelope?.[1].map(item => String(item[0].type));
}

suite('ParadisSentryEnvelope', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('maps upstream telemetry levels', () => {
		assert.deepStrictEqual([0, 1, 2, 3].map(paradisSentryLevelFromTelemetryLevel), ['off', 'crash', 'error', 'all']);
	});

	test('sends each kind of item only from the level that allows it', () => {
		const kinds: Record<string, () => ParadisSentryEnvelope> = {
			error: errorEnvelope,
			minidump: minidumpEnvelope,
			transaction: () => [{}, [[{ type: 'transaction' }, { type: 'transaction', transaction: 'para.healthBeacon.snapshot' }]]],
			session: () => [{}, [[{ type: 'session' }, { sid: 's', status: 'ok' }]]],
			replay: () => [{}, [[{ type: 'replay_event' }, {}]]],
			profile: () => [{}, [[{ type: 'profile' }, {}]]],
			span: () => [{}, [[{ type: 'span' }, {}]]],
			log: () => [{}, [[{ type: 'log' }, {}]]],
		};
		const levels: ParadisSentryLevel[] = ['off', 'crash', 'error', 'all'];
		const table = Object.fromEntries(Object.entries(kinds).map(([kind, make]) => [kind, levels.map(level => itemTypes(paradisFilterSentryEnvelope(make(), level).envelope)?.join('+') ?? '-')]));
		assert.deepStrictEqual(table, {
			error: ['-', '-', 'event', 'event'],
			minidump: ['-', 'event+attachment', 'event+attachment', 'event+attachment'],
			transaction: ['-', '-', '-', 'transaction'],
			session: ['-', '-', '-', 'session'],
			replay: ['-', '-', '-', '-'],
			profile: ['-', '-', '-', '-'],
			span: ['-', '-', '-', '-'],
			log: ['-', '-', '-', '-'],
		});
	});

	test('a native crash event leaves with a geo that is not empty, so Sentry does not add the city on its second pass', () => {
		const envelope: ParadisSentryEnvelope = [{}, [
			[{ type: 'event' }, { platform: 'native', user: { id: 'alice', geo: { city: 'Somewhere' } } }],
			[{ type: 'attachment', attachment_type: 'event.minidump' }, new Uint8Array([1])],
		]];
		const javascript: ParadisSentryEnvelope = [{}, [[{ type: 'event' }, { platform: 'javascript', user: { id: 'alice' } }]]];
		assert.deepStrictEqual({
			native: (paradisFilterSentryEnvelope(envelope, 'crash').envelope?.[1][0][1] as { user?: unknown }).user,
			javascript: (paradisFilterSentryEnvelope(javascript, 'all').envelope?.[1][0][1] as { user?: unknown }).user,
		}, {
			native: { geo: { region: 'not-collected' } },
			javascript: { geo: {} },
		});
	});

	test('redacts event payloads again and replaces the user with an empty geo', () => {
		const decision = paradisFilterSentryEnvelope(errorEnvelope(), 'all');
		assert.deepStrictEqual(decision.envelope?.[1][0][1], { platform: 'javascript', message: 'failed at ~/x.ts', user: { geo: {} } });
	});

	test('drops the distinct id, IP and user agent of sessions, and the user fields of the trace header', () => {
		const envelope: ParadisSentryEnvelope = [
			{ trace: { trace_id: 't', public_key: 'k', release: 'r', user_segment: 'paid', user_id: 'u1', transaction: 'para.x /Users/alice' } },
			[
				[{ type: 'session' }, { sid: 's', did: 'alice@example.test', status: 'ok', attrs: { release: 'r', ip_address: '203.0.113.5', user_agent: 'UA' } }],
				[{ type: 'sessions' }, { aggregates: [{ started: 't', did: 'd', exited: 1 }], attrs: { release: 'r', ip_address: '{{auto}}' } }],
			],
		];
		const decision = paradisFilterSentryEnvelope(envelope, 'all');
		assert.deepStrictEqual(decision.envelope, [
			{ trace: { trace_id: 't', public_key: 'k', release: 'r', transaction: 'para.x ~' } },
			[
				[{ type: 'session' }, { sid: 's', status: 'ok', attrs: { release: 'r' } }],
				[{ type: 'sessions' }, { aggregates: [{ started: 't', exited: 1 }], attrs: { release: 'r' } }],
			],
		]);
	});

	test('sends only the known fields of a session, and no release or environment of another shape', () => {
		const envelope: ParadisSentryEnvelope = [
			{ trace: { trace_id: 't', release: '/Users/alice/acme', environment: 'production' } },
			[
				[{ type: 'session' }, { sid: 's', did: 'd', status: 'abnormal', abnormal_mechanism: 'anr_foreground', user: { id: 'alice' }, future_field: '/Users/alice/acme', attrs: { release: 'r', environment: 'alice@example.test', user_agent: 'UA' } }],
				[{ type: 'sessions' }, { aggregates: [{ started: 't', exited: 1, did: 'd', future: 'x' }], attrs: { release: 'r' }, future: 'x' }],
			],
		];
		assert.deepStrictEqual(paradisFilterSentryEnvelope(envelope, 'all').envelope, [
			{ trace: { trace_id: 't', environment: 'production' } },
			[
				[{ type: 'session' }, { sid: 's', status: 'abnormal', abnormal_mechanism: 'anr_foreground', attrs: { release: 'r' } }],
				[{ type: 'sessions' }, { attrs: { release: 'r' }, aggregates: [{ started: 't', exited: 1 }] }],
			],
		]);
	});

	test('reads payloads that arrive serialized, and drops ones it cannot read', () => {
		const envelope: ParadisSentryEnvelope = [{}, [
			[{ type: 'event', length: 99 }, JSON.stringify({ message: 'x@example.test' })],
			[{ type: 'event' }, 'not json'],
		]];
		const decision = paradisFilterSentryEnvelope(envelope, 'error');
		assert.deepStrictEqual(decision.envelope?.[1], [[{ type: 'event' }, { message: '[email]', user: { geo: {} } }]]);
		assert.deepStrictEqual(decision.dropped, [{ type: 'event', reason: 'unreadable' }]);
	});

	test('never sends an attachment without its event', () => {
		const envelope: ParadisSentryEnvelope = [{}, [[{ type: 'attachment', attachment_type: 'event.minidump' }, new Uint8Array([1])]]];
		assert.strictEqual(paradisFilterSentryEnvelope(envelope, 'all').envelope, undefined);
		const screenshot: ParadisSentryEnvelope = [{}, [[{ type: 'event' }, { message: 'm' }], [{ type: 'attachment', filename: 'screenshot.png' }, new Uint8Array([1])]]];
		assert.deepStrictEqual(itemTypes(paradisFilterSentryEnvelope(screenshot, 'all').envelope), ['event']);
		const nativeWithScopeAttachment: ParadisSentryEnvelope = [{}, [[{ type: 'event' }, { platform: 'native' }], [{ type: 'attachment', attachment_type: 'event.minidump' }, new Uint8Array([1])], [{ type: 'attachment', filename: 'notes.txt' }, 'private notes']]];
		assert.deepStrictEqual(paradisFilterSentryEnvelope(nativeWithScopeAttachment, 'crash').envelope?.[1].map(item => item[0].filename ?? item[0].attachment_type ?? item[0].type), ['event', 'event.minidump']);
	});

	test('summarizes binary payloads by their size', () => {
		assert.deepStrictEqual(paradisSummarizeSentryEnvelope(minidumpEnvelope()).items.map(item => item.payload), [{ platform: 'native' }, { binary: true, bytes: 3 }]);
	});
});
