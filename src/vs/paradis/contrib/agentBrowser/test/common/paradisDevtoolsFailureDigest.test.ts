/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isParadisSentryScrubbedWord } from '../../../sentry/common/paradisSentryDiagnostics.js';
import { ParadisFakeUsageClock } from '../../../sentry/test/common/paradisFakeUsageClock.js';
import { IParadisDevtoolsToolFailure, PARADIS_DEVTOOLS_USE_IDLE_MS, PARADIS_DEVTOOLS_USE_MAX_MS, ParadisDevtoolsFailureDigest, paradisShouldReportDevtoolsUse } from '../../common/paradisDevtoolsFailureDigest.js';

suite('ParadisDevtoolsFailureDigest', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function create() {
		const sent: Record<string, string | number>[] = [];
		const tallied: string[] = [];
		const uses: boolean[] = [];
		const clock = new ParadisFakeUsageClock();
		const digest = new ParadisDevtoolsFailureDigest({ send: extra => sent.push(extra), tally: (kind, tool) => tallied.push(`${kind}:${tool}`), noteUse: reported => uses.push(reported), clock });
		return { sent, tallied, uses, clock, digest };
	}

	function failure(operation: string, tool: string, extra: Record<string, unknown> = {}): IParadisDevtoolsToolFailure {
		return { operation, extra: { duration_ms: 12, safe_tool_name: tool, ...extra } };
	}

	test('sends one error for one use of a pane, however many tools fail, and counts every failure', () => {
		const { sent, tallied, clock, digest } = create();
		digest.noteCall('pane-a');
		digest.noteFailure('pane-a', failure('devtools-tool-error-protocol-error', 'click', { safe_gate_reason: 'none', safe_cdp_method: 'Input.dispatchMouseEvent' }));
		clock.advance(60_000);
		for (let index = 0; index < 5; index++) {
			digest.noteCall('pane-a');
			digest.noteFailure('pane-a', failure('devtools-query-error-unresponsive', 'evaluate_script', { safe_agent_tool: 'wait_until', safe_internal: 'query' }));
		}
		digest.noteCall('pane-a');
		digest.noteFailure('pane-a', failure('devtools-call-timeout', 'take_snapshot', { safe_method: 'tools/call' }));
		// 呼び出しが続いている間は送らない
		clock.advance(PARADIS_DEVTOOLS_USE_IDLE_MS - 1);
		const beforeIdle = sent.length;
		// 最初のタイマーは、最後の呼び出しから数えた残りの時間で張り直している
		clock.advance(1);
		assert.deepStrictEqual({ beforeIdle, sent, tallied, pending: clock.pending }, {
			beforeIdle: 0,
			sent: [{
				safe_failures: 7,
				safe_calls: 7,
				safe_first_kind: 'tool-error-protocol-error',
				safe_first_tool: 'click',
				safe_kinds: 'query-error-unresponsive=5,call-timeout-tools-call=1,tool-error-protocol-error=1',
				safe_tools: 'evaluate_script=5,click=1,take_snapshot=1',
				safe_use_ms: 60_000,
				safe_failure_span_ms: 60_000,
				safe_max_duration_ms: 12,
				safe_agent_tools: 'wait_until=5',
				safe_cdp_methods: 'Input.dispatchMouseEvent=1',
			}],
			tallied: [
				'tool_error_protocol_error:click',
				...Array(5).fill('query_error_unresponsive:evaluate_script'),
				'call_timeout_tools_call:take_snapshot',
			],
			pending: 0,
		});
		digest.dispose();
	});

	test('a use without failures sends nothing, and each pane is its own use', () => {
		const { sent, clock, digest } = create();
		digest.noteCall('quiet');
		for (let index = 0; index < 3; index++) {
			digest.noteCall('pane-a');
			digest.noteFailure('pane-a', failure('devtools-tool-error-other', 'click'));
		}
		digest.noteFailure('pane-b', failure('devtools-tool-error-dialog', 'fill', { safe_gate_reason: 'PARA_BROWSER_OCCLUDED' }));
		digest.noteFailure('pane-b', failure('devtools-tool-error-dialog', 'fill', { safe_gate_reason: 'user-input' }));
		digest.noteFailure('pane-b', failure('devtools-tool-error-dialog', 'fill', { safe_gate_reason: 'user-input' }));
		clock.advance(PARADIS_DEVTOOLS_USE_IDLE_MS);
		assert.deepStrictEqual(sent.map(extra => ({ failures: extra.safe_failures, tools: extra.safe_tools, reasons: extra.safe_gate_reasons })), [
			{ failures: 3, tools: 'click=3', reasons: undefined },
			// 決まった語の形でない理由は `other` に寄せる
			{ failures: 3, tools: 'fill=3', reasons: 'user-input=2,other=1' },
		]);
		digest.dispose();
	});

	test('after the pane pauses, its next failures start a new use', () => {
		const { sent, clock, digest } = create();
		for (let index = 0; index < 3; index++) {
			digest.noteFailure('pane-a', failure('devtools-tool-error-other', 'click'));
		}
		clock.advance(PARADIS_DEVTOOLS_USE_IDLE_MS);
		for (let index = 0; index < 3; index++) {
			digest.noteFailure('pane-a', failure('devtools-tool-error-timeout', 'navigate_page'));
		}
		digest.dispose();
		assert.deepStrictEqual(sent.map(extra => extra.safe_kinds), ['tool-error-other=3', 'tool-error-timeout=3']);
	});

	test('dispose sends the uses still open, then ignores later calls', () => {
		const { sent, clock, digest } = create();
		for (let index = 0; index < 3; index++) {
			digest.noteFailure('pane-a', failure('devtools-rpc-error', 'take_snapshot', { safe_rpc_code: -32000 }));
		}
		digest.dispose();
		digest.noteFailure('pane-a', failure('devtools-rpc-error', 'take_snapshot'));
		clock.advance(PARADIS_DEVTOOLS_USE_IDLE_MS);
		assert.deepStrictEqual({ kinds: sent.map(extra => extra.safe_kinds), pending: clock.pending }, { kinds: ['rpc-error-32000=3'], pending: 0 });
	});

	test('reports only a use whose failures pass the threshold, and counts the rest without an error', () => {
		const { sent, uses, clock, digest } = create();
		const use = (pane: string, calls: number, failures: number) => {
			for (let index = 0; index < calls; index++) {
				digest.noteCall(pane);
				if (index < failures) {
					digest.noteFailure(pane, failure('devtools-tool-error-other', 'click'));
				}
			}
		};
		use('one-failure', 1, 1);
		use('two-of-two', 2, 2);
		use('three-of-six', 6, 3);
		use('three-of-seven', 7, 3);
		use('nine-of-forty', 40, 9);
		use('ten-of-two-hundred', 200, 10);
		clock.advance(PARADIS_DEVTOOLS_USE_IDLE_MS);
		assert.deepStrictEqual({
			sent: sent.map(extra => `${extra.safe_failures}/${extra.safe_calls}`),
			uses,
			threshold: [paradisShouldReportDevtoolsUse(3, 0), paradisShouldReportDevtoolsUse(2, 0)],
		}, {
			sent: ['3/6', '10/200'],
			uses: [false, false, true, false, false, true],
			threshold: [true, false],
		});
		digest.dispose();
	});

	test('sends only fixed words, under keys Sentry does not scrub, and no word that would make Sentry drop a whole value', () => {
		const { sent, digest } = create();
		digest.noteFailure('pane-a', failure('devtools-tool-error-other', '/Users/alice/x', { safe_agent_tool: 'Click Me', safe_gate_reason: 'PARA_BROWSER_X' }));
		digest.noteFailure('pane-a', failure('devtools-tool-error-other', 'click', { safe_gate_reason: 'authority-changed', safe_cdp_method: 'Network.getCookies' }));
		digest.noteFailure('pane-a', failure('devtools-tool-error-other', 'click', { safe_gate_reason: 'occluded', safe_cdp_method: 'Fetch.continueWithAuth' }));
		digest.noteFailure('pane-a', failure('devtools-tool-error-other', 'click', { safe_gate_reason: 'command-rejected', safe_cdp_method: 'Input.dispatchKeyEvent' }));
		digest.dispose();
		const words = Object.values(sent[0]).filter((value): value is string => typeof value === 'string').flatMap(value => value.split(',').map(part => part.split('=')[0]));
		assert.deepStrictEqual({
			scrubbedKeys: Object.keys(sent[0]).filter(isParadisSentryScrubbedWord),
			scrubbedWords: words.filter(isParadisSentryScrubbedWord),
			tools: sent[0].safe_tools,
			agentTools: sent[0].safe_agent_tools,
			reasons: sent[0].safe_gate_reasons,
			methods: sent[0].safe_cdp_methods,
		}, {
			scrubbedKeys: [],
			scrubbedWords: [],
			tools: 'click=3,other=1',
			agentTools: 'other=1',
			reasons: 'other=3,occluded=1',
			methods: 'other=2,Input.dispatchKeyEvent=1',
		});
	});

	test('a pane that keeps calling still sends once an hour, so a long use is not lost when Para Code quits', () => {
		const { sent, clock, digest } = create();
		for (let minute = 0; minute <= 90; minute++) {
			digest.noteCall('busy');
			digest.noteFailure('busy', failure('devtools-tool-error-other', 'click'));
			clock.advance(60_000);
		}
		const beforeDispose = sent.map(extra => extra.safe_failures);
		digest.dispose();
		assert.deepStrictEqual({ beforeDispose, all: sent.map(extra => extra.safe_failures), maxUseMs: PARADIS_DEVTOOLS_USE_MAX_MS }, { beforeDispose: [60], all: [60, 31], maxUseMs: 3_600_000 });
	});
});
