/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import * as fs from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisAgentHookEvent } from '../../node/paradisAgentHookBus.js';
import { ParadisCodexApprovalReviews, paradisReadCodexApprovalsReviewer } from '../../node/paradisCodexApprovalReviews.js';

const ROLLOUT = '/Users/example/.codex/sessions/2026/12/27/rollout-2026-12-27T00-00-00-thread.jsonl';
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

suite('ParadisCodexApprovalReviews', () => {
	const store = new DisposableStore();
	teardown(() => store.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(reviewer: string | undefined = undefined) {
		const hooks = store.add(new Emitter<IParadisAgentHookEvent>());
		const reviews = store.add(new ParadisCodexApprovalReviews(hooks.event, { readReviewer: async () => reviewer }));
		const startedAt = Date.now();
		const log: string[] = [];
		store.add(reviews.onDidChange(({ kind }) => log.push(`${kind} at ${Date.now() - startedAt}`)));
		const hook = (event: string, extra: Partial<IParadisAgentHookEvent> = {}): IParadisAgentHookEvent => {
			const value: IParadisAgentHookEvent = { token: 'pane', event, sessionId: 'thread', transcriptPath: ROLLOUT, cwd: '/work', at: Date.now(), ...extra };
			hooks.fire(value);
			return value;
		};
		const bash = (command: string) => ({ toolName: 'Bash', toolInput: { command } });
		return { reviews, log, hook, bash };
	}

	// 0.180.0 を動かして測った順（paradisCodexApprovalReview.ts）。審査中も OSC は working のまま
	test('never reports an approval the reviewer allowed, also when the allowed command keeps running', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture('auto_review');
		hook('PreToolUse', bash('sleep 9'));
		const ticket = reviews.ticketOf(hook('PermissionRequest', bash('sleep 9')))!;
		reviews.noteProgramStatus('pane', 'working', undefined);
		await wait(4_300);
		const held = { held: reviews.isHeld('pane'), ticket: ticket.state };
		reviews.noteSettledOnScreen('pane', reviews.screenPanes()[0].since);
		await wait(9_000);
		hook('PostToolUse', bash('sleep 9'));
		assert.deepStrictEqual({ held, log, ticket: ticket.state, left: reviews.screenPanes() }, { held: { held: true, ticket: 'held' }, log: ['released at 4300', 'finished at 13300'], ticket: 'settled', left: [] });
	}));

	test('never reports an approval the reviewer denied: only Stop follows', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { log, hook, bash } = fixture('auto_review');
		hook('PermissionRequest', bash('touch a'));
		await wait(2_100);
		hook('Stop');
		await wait(20_000);
		assert.deepStrictEqual(log, []);
	}));

	// 人に回る承認（管理者の prompt-user の規則など）は、審査を使わない会話と同じ順で届く
	test('reports at once when Codex says the prompt is on screen, and when a window sees it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const osc = fixture('auto_review');
		osc.hook('PermissionRequest', osc.bash('touch a'));
		await wait(1_100);
		const question = osc.reviews.noteProgramStatus('pane', 'blocked', 'question');
		const prompt = osc.reviews.noteProgramStatus('pane', 'blocked', 'permission');
		const screen = fixture('auto_review');
		screen.hook('PermissionRequest', screen.bash('touch a'));
		await wait(1_500);
		screen.reviews.notePromptOnScreen('pane', screen.reviews.screenPanes()[0].since);
		await wait(20_000);
		assert.deepStrictEqual({ question, prompt, osc: osc.log, screen: screen.log, confirmed: [osc.reviews.isConfirmed('pane'), screen.reviews.isConfirmed('pane')] }, {
			question: false, prompt: true, osc: ['shown at 1100', 'prompt at 1100'], screen: ['shown at 1500', 'prompt at 1500'], confirmed: [true, true],
		});
	}));

	test('does not wait when the conversation asks the user, and stays unconfirmed until the prompt is seen', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture('user');
		hook('PermissionRequest', bash('touch a'));
		await wait(1);
		const before = { held: reviews.isHeld('pane'), confirmed: reviews.isConfirmed('pane') };
		await wait(999);
		reviews.noteProgramStatus('pane', 'blocked', 'permission');
		assert.deepStrictEqual({ before, confirmed: reviews.isConfirmed('pane'), log }, { before: { held: false, confirmed: false }, confirmed: true, log: ['shown at 0', 'prompt at 1000'] });
	}));

	// SSH 先・WSL で画面も OSC も読めないペイン、長引いた審査
	test('reports after 8 seconds when nothing can be read, and lets go once the late review is seen to end', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture('user');
		hook('PermissionRequest', { ...bash('sleep 60'), remoteHostId: 'ssh-host' }); // 接続先の記録は読まない
		await wait(7_999);
		const before = [...log];
		await wait(9_000);
		const [{ since, phase }] = reviews.screenPanes();
		const released = reviews.noteSettledOnScreen('pane', since);
		assert.deepStrictEqual({ before, phase, released, log }, { before: [], phase: 'overdue', released: true, log: ['shown at 8000', 'released at 16999'] });
	}));

	test('a prompt that appears after the window let go is still reported', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture();
		hook('PermissionRequest', bash('touch a'));
		await wait(4_000);
		const { since } = reviews.screenPanes()[0];
		reviews.noteSettledOnScreen('pane', since);
		await wait(3_000);
		const watched = reviews.screenPanes()[0].phase;
		reviews.notePromptOnScreen('pane', since);
		assert.deepStrictEqual({ watched, log, stale: reviews.notePromptOnScreen('pane', since - 1) }, { watched: 'released', log: ['released at 4000', 'shown at 7000', 'prompt at 7000'], stale: false });
	}));

	test('waits again for a request that follows a denied one, but never longer than twice the limit', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { log, hook, bash } = fixture();
		for (const command of ['a', 'b', 'c', 'd']) {
			hook('PermissionRequest', bash(command));
			await wait(5_000);
		}
		assert.deepStrictEqual(log, ['shown at 16000']);
	}));

	test('leaves the other agents and the question tool alone', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture();
		const claude = '/Users/example/.claude/projects/work/session.jsonl';
		const tickets = [
			hook('PermissionRequest', { ...bash('a'), token: 'claude', transcriptPath: claude }),
			hook('PermissionRequest', { ...bash('a'), token: 'opencode', agentKind: 'opencode' }),
			hook('PermissionRequest', { ...bash('a'), token: 'antigravity', agentKind: 'antigravity' }),
			hook('PermissionRequest', { toolName: 'AskUserQuestion', token: 'codex' }),
			hook('PermissionRequest', { ...bash('a'), token: 'unknown', transcriptPath: undefined }),
		].map(event => reviews.ticketOf(event));
		await wait(20_000);
		assert.deepStrictEqual({ tickets, panes: reviews.screenPanes(), log }, { tickets: [undefined, undefined, undefined, undefined, undefined], panes: [], log: [] });
	}));

	test('reads the reviewer of the last turn from the end of the conversation file', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'paradis-codex-reviewer-'));
		try {
			const row = (type: string, payload: unknown) => `${JSON.stringify({ timestamp: '2026-12-27T00:00:00.000Z', type, payload })}\n`;
			const write = async (name: string, text: string) => {
				await fs.writeFile(join(dir, name), text);
				return paradisReadCodexApprovalsReviewer(join(dir, name));
			};
			const filler = row('response_item', { text: `"type":"turn_context" ${'x'.repeat(300_000)}` });
			assert.deepStrictEqual([
				await write('switched', row('turn_context', { approvals_reviewer: 'auto_review' }) + row('turn_context', { approvals_reviewer: 'user' }) + filler + filler),
				await write('auto', row('turn_context', { approvals_reviewer: 'user' }) + row('turn_context', { approvals_reviewer: 'auto_review' })),
				await write('old', row('turn_context', { model: 'gpt' })),
				await write('none', row('session_meta', {})),
				await paradisReadCodexApprovalsReviewer(join(dir, 'missing')),
			], ['user', 'auto_review', undefined, undefined, undefined]);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
