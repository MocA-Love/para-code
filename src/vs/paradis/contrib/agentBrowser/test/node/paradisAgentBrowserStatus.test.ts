/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_AGENT_STATUS_POLL_FAILURE_CLEAR_THRESHOLD, paradisIsHarnessNotificationPrompt, paradisIsRepeatedReview, paradisNextUserTurn, paradisShouldClearAgentStatusAfterPollFailures, paradisShouldSweepStaleWorkingStatus } from '../../common/paradisAgentStatusStale.js';
import { clearParadisAgentPaneActivity, clearParadisAgentPaneIssueUrls, paradisCountLiveBackgroundTasks, fireParadisAgentHookEvent, getParadisAgentPaneActivity, getParadisAgentPaneIssueUrls, IParadisAgentHookEvent, onParadisAgentHookEvent, onParadisAgentPaneActivity, paradisFullHookToolInput, paradisSanitizeAgentHookPayload, registerParadisAgentPaneActivityGuard, setParadisAgentPaneActivity, setParadisAgentPaneIssueUrls } from '../../node/paradisAgentHookBus.js';

suite('ParadisAgentBrowserStatus', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('does not complete a normal long-running tool', () => {
		assert.strictEqual(paradisShouldSweepStaleWorkingStatus('working', false, 0, 16 * 60 * 1000), false);
	});

	test('completes only a stale Stop background-task fallback', () => {
		assert.deepStrictEqual({
			beforeTimeout: paradisShouldSweepStaleWorkingStatus('working', true, 0, 15 * 60 * 1000),
			afterTimeout: paradisShouldSweepStaleWorkingStatus('working', true, 0, 15 * 60 * 1000 + 1),
			review: paradisShouldSweepStaleWorkingStatus('review', true, 0, 16 * 60 * 1000),
		}, { beforeTimeout: false, afterTimeout: true, review: false });
	});

	test('keeps the Stop fallback while a background task still counts', () => {
		assert.deepStrictEqual({
			withLiveTask: paradisShouldSweepStaleWorkingStatus('working', true, 0, 16 * 60 * 1000, 1),
			withoutLiveTask: paradisShouldSweepStaleWorkingStatus('working', true, 0, 16 * 60 * 1000, 0),
		}, { withLiveTask: false, withoutLiveTask: true });
	});

	test('counts background tasks from their latest sign, keeps unknown subagents for the grace period and expires shells from their start', () => {
		clearParadisAgentPaneActivity('sign-pane');
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'sign-pane');
		const minute = 60 * 1000;
		const now = Date.now();
		try {
			setParadisAgentPaneActivity('sign-pane', {
				backgroundTasks: new Map([
					['agent-recent-sign', now - 5 * minute],
					['agent-unknown', now - 30 * minute],
					['agent-given-up', now - 61 * minute],
					['shell-recent', now - 5 * minute],
					['shell-old', now - 16 * minute],
				]),
				expiringBackgroundTasks: new Set(['shell-recent', 'shell-old', 'not-a-task']),
				pendingQuestion: false,
				pendingApproval: false,
			});
			assert.deepStrictEqual({
				count: paradisCountLiveBackgroundTasks('sign-pane', now),
				expiring: [...getParadisAgentPaneActivity('sign-pane').expiringBackgroundTasks ?? []],
			}, { count: 3, expiring: ['shell-recent', 'shell-old'] });
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('sign-pane');
		}
	});

	test('a new user turn never reuses the key of the turn before', () => {
		assert.deepStrictEqual({
			first: paradisNextUserTurn(undefined, 1_000),
			clockAdvanced: paradisNextUserTurn(1_000, 1_001),
			sameMillisecond: paradisNextUserTurn(1_000, 1_000),
			clockMovedBack: paradisNextUserTurn(1_000, 900),
		}, { first: 1_000, clockAdvanced: 1_001, sameMillisecond: 1_001, clockMovedBack: 1_001 });
	});

	test('announces a completion once per user turn, plus once more when a background-task completion becomes certain', () => {
		assert.deepStrictEqual({
			unknownTurn: paradisIsRepeatedReview(undefined, { turn: 1, certain: true }, true),
			firstInTurn: paradisIsRepeatedReview(1, undefined, true),
			newTurn: paradisIsRepeatedReview(2, { turn: 1, certain: true }, true),
			repeatAfterCertain: paradisIsRepeatedReview(1, { turn: 1, certain: true }, true),
			repeatWhileTasksRemain: paradisIsRepeatedReview(1, { turn: 1, certain: false }, false),
			finalAfterUncertain: paradisIsRepeatedReview(1, { turn: 1, certain: false }, true),
		}, { unknownTurn: false, firstInTurn: false, newTurn: false, repeatAfterCertain: true, repeatWhileTasksRemain: true, finalAfterUncertain: false });
	});

	test('tells a background completion wake-up apart from a user prompt', () => {
		assert.deepStrictEqual([
			paradisIsHarnessNotificationPrompt('<task-notification>\n<task-id>a1</task-id>'),
			paradisIsHarnessNotificationPrompt('  <task-notification>'),
			paradisIsHarnessNotificationPrompt('続きをお願い'),
			paradisIsHarnessNotificationPrompt(undefined),
		], [true, true, false, false]);
	});

	test('clears renderer status only after sustained shared-process poll failure', () => {
		assert.strictEqual(paradisShouldClearAgentStatusAfterPollFailures(PARADIS_AGENT_STATUS_POLL_FAILURE_CLEAR_THRESHOLD - 1), false);
		assert.strictEqual(paradisShouldClearAgentStatusAfterPollFailures(PARADIS_AGENT_STATUS_POLL_FAILURE_CLEAR_THRESHOLD), true);
	});

	test('clears transcript activity when its pane is retired', () => {
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'retired-pane');
		try {
			setParadisAgentPaneActivity('retired-pane', { backgroundTasks: new Map([['task-1', 1]]), pendingQuestion: true, pendingApproval: true });
			assert.strictEqual(getParadisAgentPaneActivity('retired-pane').backgroundTasks.size, 1);
			clearParadisAgentPaneActivity('retired-pane');
			assert.strictEqual(getParadisAgentPaneActivity('retired-pane').backgroundTasks.size, 0);
			assert.strictEqual(getParadisAgentPaneActivity('retired-pane').pendingQuestion, false);
			assert.strictEqual(getParadisAgentPaneActivity('retired-pane').pendingApproval, false);
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('retired-pane');
		}
	});

	test('guards transcript activity before singleton state materialization while cleanup bypasses the guard', () => {
		clearParadisAgentPaneActivity('allowed-pane');
		clearParadisAgentPaneActivity('denied-pane');
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'allowed-pane');
		try {
			setParadisAgentPaneActivity('denied-pane', { backgroundTasks: new Map([['task', 1]]), pendingQuestion: true, pendingApproval: false });
			assert.strictEqual(getParadisAgentPaneActivity('denied-pane').backgroundTasks.size, 0);
			setParadisAgentPaneActivity('allowed-pane', { backgroundTasks: new Map([['task', 1]]), pendingQuestion: true, pendingApproval: false });
			assert.strictEqual(getParadisAgentPaneActivity('allowed-pane').backgroundTasks.size, 1);
			clearParadisAgentPaneActivity('allowed-pane');
			assert.strictEqual(getParadisAgentPaneActivity('allowed-pane').backgroundTasks.size, 0);
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('allowed-pane');
			clearParadisAgentPaneActivity('denied-pane');
		}
	});

	test('denies transcript activity until an owner guard is installed', () => {
		clearParadisAgentPaneActivity('unguarded-pane');
		setParadisAgentPaneActivity('unguarded-pane', {
			backgroundTasks: new Map([['task', 1]]),
			pendingQuestion: true,
			pendingApproval: true,
		});
		assert.deepStrictEqual(getParadisAgentPaneActivity('unguarded-pane'), {
			backgroundTasks: new Map(),
			pendingQuestion: false,
			pendingApproval: false,
		});
	});

	test('copy-owns and bounds accepted transcript activity', () => {
		clearParadisAgentPaneActivity('owned-pane');
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'owned-pane');
		try {
			const backgroundTasks = new Map<string, number>();
			for (let index = 0; index < 10_000; index++) {
				backgroundTasks.set(`task-${index}`, index);
			}
			setParadisAgentPaneActivity('owned-pane', {
				backgroundTasks,
				pendingQuestion: true,
				pendingApproval: false,
			});
			backgroundTasks.clear();

			const first = getParadisAgentPaneActivity('owned-pane');
			assert.strictEqual(first.backgroundTasks.size, 4_096);
			(first.backgroundTasks as Map<string, number>).clear();
			const second = getParadisAgentPaneActivity('owned-pane');
			assert.strictEqual(second.backgroundTasks.size, 4_096);
			assert.strictEqual(second.pendingQuestion, true);
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('owned-pane');
		}
	});

	test('isolates pane activity mutations between subscribers and retained state', () => {
		clearParadisAgentPaneActivity('subscriber-pane');
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'subscriber-pane');
		const mutator = onParadisAgentPaneActivity(({ activity }) => {
			(activity.backgroundTasks as Map<string, number>).clear();
			Reflect.set(activity, 'pendingQuestion', false);
		});
		let observed: ReturnType<typeof getParadisAgentPaneActivity> | undefined;
		const observer = onParadisAgentPaneActivity(event => observed = event.activity);
		try {
			setParadisAgentPaneActivity('subscriber-pane', {
				backgroundTasks: new Map([['task-1', Date.now()]]),
				pendingQuestion: true,
				pendingApproval: false,
			});

			assert.strictEqual(observed?.backgroundTasks.size, 1);
			assert.strictEqual(observed?.pendingQuestion, true);
			assert.strictEqual(getParadisAgentPaneActivity('subscriber-pane').backgroundTasks.size, 1);
		} finally {
			observer.dispose();
			mutator.dispose();
			guard.dispose();
			clearParadisAgentPaneActivity('subscriber-pane');
		}
	});

	test('accepts only nonnegative safe integer background task timestamps within future skew', () => {
		clearParadisAgentPaneActivity('timestamp-pane');
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'timestamp-pane');
		try {
			const now = Date.now();
			setParadisAgentPaneActivity('timestamp-pane', {
				backgroundTasks: new Map([
					['negative', -1],
					['fractional', now + 0.5],
					['unsafe', Number.MAX_SAFE_INTEGER + 1],
					['far-future', now + 60 * 60 * 1000],
					['epoch', 0],
					['current', now],
					['near-future', now + 60 * 1000],
				]),
				pendingQuestion: false,
				pendingApproval: false,
			});

			assert.deepStrictEqual(
				[...getParadisAgentPaneActivity('timestamp-pane').backgroundTasks.keys()],
				['epoch', 'current', 'near-future'],
			);
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('timestamp-pane');
		}
	});

	test('fails closed when the transcript activity guard throws', () => {
		clearParadisAgentPaneActivity('throwing-pane');
		const guard = registerParadisAgentPaneActivityGuard(() => { throw new Error('guard failed'); });
		try {
			assert.doesNotThrow(() => setParadisAgentPaneActivity('throwing-pane', {
				backgroundTasks: new Map([['task', 1]]), pendingQuestion: true, pendingApproval: false,
			}));
			assert.strictEqual(getParadisAgentPaneActivity('throwing-pane').backgroundTasks.size, 0);
		} finally {
			guard.dispose();
			clearParadisAgentPaneActivity('throwing-pane');
		}
	});

	test('sanitizes hook payload without dropping event-specific fields', () => {
		assert.deepStrictEqual(paradisSanitizeAgentHookPayload({
			agent_id: 'agent-1', task_id: 'task-1', nested: { values: [1, true, 'ok'] }, ignored: undefined,
		}), { agent_id: 'agent-1', task_id: 'task-1', nested: { values: [1, true, 'ok'] } });
	});

	test('bounds hook payload depth and string size', () => {
		let deep: unknown = { bottom: true };
		for (let i = 0; i < 25; i++) {
			deep = { nest: deep };
		}
		const result = paradisSanitizeAgentHookPayload({
			value: 'x'.repeat(20_000),
			deep,
		});
		assert.ok(typeof result?.value === 'string' && result.value.length < 20_000);
		let cursor = result?.deep as Record<string, unknown> | undefined;
		let depth = 1;
		while (cursor !== undefined && cursor.nest !== undefined) {
			cursor = cursor.nest as Record<string, unknown>;
			depth++;
		}
		assert.ok(depth < 25, `depth must be bounded, got ${depth}`);
		assert.deepStrictEqual(cursor, {});
	});

	test('keeps the uncut tool input, with secrets hidden, reachable after both passes of the sanitizer', () => {
		const note = `${'x'.repeat(12_000)} end`;
		const twice = paradisSanitizeAgentHookPayload(paradisSanitizeAgentHookPayload({ tool_name: 'mcp__para-browser__set_http_credentials', tool_input: { password: 'fixture-private-value', note } }));
		const full = paradisFullHookToolInput(twice?.tool_input) as { note: string; password: string };
		const small = paradisSanitizeAgentHookPayload({ tool_name: 'Bash', tool_input: { command: 'ls' } });
		assert.deepStrictEqual({
			cut: (twice?.tool_input as { note: string }).note.length < 12_000,
			end: full.note === note, secret: full.password === 'fixture-private-value',
			small: paradisFullHookToolInput(small?.tool_input) === small?.tool_input,
		}, { cut: true, end: true, secret: false, small: true });
	});

	test('keeps AskUserQuestion option labels through payload sanitization', () => {
		// 選択肢は payload ルートから深さ6（tool_input.questions[i].options[i].label）にある。
		// 深さ上限がこれを下回るとモバイルの質問カードが選択肢なしになる（実際に起きた退行）。
		const result = paradisSanitizeAgentHookPayload({
			session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
			tool_input: {
				questions: [{
					question: 'どうしますか？', header: '方針', multiSelect: false,
					options: [{ label: 'A案', description: '説明A' }, { label: 'B案' }],
				}],
			},
		});
		assert.deepStrictEqual(result?.tool_input, {
			questions: [{
				question: 'どうしますか？', header: '方針', multiSelect: false,
				options: [{ label: 'A案', description: '説明A' }, { label: 'B案' }],
			}],
		});
	});

	test('drops prototype mutation keys from hook payloads', () => {
		const payload = JSON.parse('{"__proto__":{"polluted":true},"safe":true}');
		assert.deepStrictEqual(paradisSanitizeAgentHookPayload(payload), { safe: true });
	});

	test('recursively freezes sanitized hook payload objects and arrays', () => {
		const payload = paradisSanitizeAgentHookPayload({ nested: { values: [{ safe: true }] } });
		const nested = payload?.nested as { values: Array<{ safe: boolean }> };
		assert.strictEqual(Object.isFrozen(payload), true);
		assert.strictEqual(Object.isFrozen(nested), true);
		assert.strictEqual(Object.isFrozen(nested.values), true);
		assert.strictEqual(Object.isFrozen(nested.values[0]), true);
		assert.strictEqual(Reflect.set(nested.values[0], 'safe', false), false);
		assert.strictEqual(nested.values[0].safe, true);
	});

	test('prevents an earlier hook subscriber from changing later subscribers payload or aliases', () => {
		const observed: IParadisAgentHookEvent[] = [];
		const mutator = onParadisAgentHookEvent(event => {
			Reflect.set(event, 'sessionId', 'changed');
			const nested = event.payload?.nested as { safe?: boolean } | undefined;
			if (nested) {
				Reflect.set(nested, 'safe', false);
			}
		});
		const observer = onParadisAgentHookEvent(event => observed.push(event));
		try {
			fireParadisAgentHookEvent({
				token: 'token', event: 'Stop', sessionId: 'original', transcriptPath: undefined, cwd: undefined,
				payload: { nested: { safe: true } }, at: 1,
			});
			assert.strictEqual(observed.length, 1);
			assert.strictEqual(observed[0].sessionId, 'original');
			assert.deepStrictEqual(observed[0].payload, { nested: { safe: true } });
			assert.strictEqual(Object.isFrozen(observed[0]), true);
		} finally {
			observer.dispose();
			mutator.dispose();
		}
	});

	test('denies detected issue URLs until an owner guard is installed', () => {
		clearParadisAgentPaneIssueUrls('unguarded-issue-pane');
		setParadisAgentPaneIssueUrls('unguarded-issue-pane', new Set(['https://github.com/owner/repo/issues/1']));
		assert.strictEqual(getParadisAgentPaneIssueUrls('unguarded-issue-pane').size, 0);
	});

	test('keeps the newest issue URLs and drops the oldest once the per-pane limit is exceeded (FIFO)', () => {
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'issue-fifo-pane');
		try {
			// 上限 (32件) を1件超える33件を、検出順 (古い→新しい) のまま1回で渡す
			const urls = Array.from({ length: 33 }, (_, index) => `https://github.com/owner/repo/issues/${index}`);
			setParadisAgentPaneIssueUrls('issue-fifo-pane', new Set(urls));
			const kept = getParadisAgentPaneIssueUrls('issue-fifo-pane');
			assert.strictEqual(kept.size, 32);
			// 最古 (issues/0) が落ち、直近 (issues/32) が残っていること
			assert.strictEqual(kept.has('https://github.com/owner/repo/issues/0'), false);
			assert.strictEqual(kept.has('https://github.com/owner/repo/issues/32'), true);
			assert.strictEqual(kept.has('https://github.com/owner/repo/issues/1'), true);
		} finally {
			guard.dispose();
			clearParadisAgentPaneIssueUrls('issue-fifo-pane');
		}
	});

	test('a later smaller update replaces the earlier larger set instead of only growing', () => {
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'issue-replace-pane');
		try {
			setParadisAgentPaneIssueUrls('issue-replace-pane', new Set([
				'https://github.com/owner/repo/issues/1',
				'https://github.com/owner/repo/issues/2',
			]));
			setParadisAgentPaneIssueUrls('issue-replace-pane', new Set(['https://github.com/owner/repo/issues/1']));
			const kept = getParadisAgentPaneIssueUrls('issue-replace-pane');
			assert.strictEqual(kept.size, 1);
			assert.strictEqual(kept.has('https://github.com/owner/repo/issues/2'), false);
		} finally {
			guard.dispose();
			clearParadisAgentPaneIssueUrls('issue-replace-pane');
		}
	});

	test('discards a non-https URL instead of storing it verbatim', () => {
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'issue-scheme-pane');
		try {
			setParadisAgentPaneIssueUrls('issue-scheme-pane', new Set(['vscode://owner/repo/issues/1', 'https://github.com/owner/repo/issues/2']));
			const kept = getParadisAgentPaneIssueUrls('issue-scheme-pane');
			assert.deepStrictEqual([...kept], ['https://github.com/owner/repo/issues/2']);
		} finally {
			guard.dispose();
			clearParadisAgentPaneIssueUrls('issue-scheme-pane');
		}
	});

	test('clears detected issue URLs when its pane is retired', () => {
		const guard = registerParadisAgentPaneActivityGuard(token => token === 'issue-retired-pane');
		try {
			setParadisAgentPaneIssueUrls('issue-retired-pane', new Set(['https://github.com/owner/repo/issues/1']));
			assert.strictEqual(getParadisAgentPaneIssueUrls('issue-retired-pane').size, 1);
			clearParadisAgentPaneIssueUrls('issue-retired-pane');
			assert.strictEqual(getParadisAgentPaneIssueUrls('issue-retired-pane').size, 0);
		} finally {
			guard.dispose();
			clearParadisAgentPaneIssueUrls('issue-retired-pane');
		}
	});
});
