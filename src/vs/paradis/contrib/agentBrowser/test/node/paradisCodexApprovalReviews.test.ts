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

	test('reports each approval within 8 seconds of its own request, however many follow', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const following = fixture();
		for (const command of ['a', 'b', 'c', 'd']) {
			following.hook('PermissionRequest', following.bash(command));
			await wait(5_000);
		}
		// 古い方が決着したら、残った方の要求の時刻から数える
		const settled = fixture();
		settled.hook('PermissionRequest', settled.bash('a'));
		await wait(5_000);
		settled.hook('PermissionRequest', settled.bash('b'));
		await wait(1_000);
		settled.hook('PostToolUse', settled.bash('a'));
		await wait(20_000);
		// 同じ内容の承認が並び、後から来た方が先に終わった。どちらが残ったか分からないので、早い方の時刻から数える
		const identical = fixture();
		identical.hook('PreToolUse', { ...identical.bash('a'), toolUseId: 'call_1' });
		identical.hook('PreToolUse', { ...identical.bash('a'), toolUseId: 'call_2' });
		identical.hook('PermissionRequest', identical.bash('a'));
		await wait(5_000);
		identical.hook('PermissionRequest', identical.bash('a'));
		await wait(1_000);
		identical.hook('PostToolUse', { ...identical.bash('a'), toolUseId: 'call_2' });
		await wait(20_000);
		assert.deepStrictEqual({ following: following.log, settled: settled.log, identical: identical.log }, { following: ['shown at 8000'], settled: ['shown at 13000'], identical: ['shown at 8000'] });
	}));

	test('keeps the calls made after an older turn end that is read late', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { reviews, log, hook, bash } = fixture();
		const endedAt = Date.now();
		await wait(1_000);
		hook('PreToolUse', { ...bash('a'), toolUseId: 'call_1' });
		hook('PreToolUse', { ...bash('a'), toolUseId: 'call_2' });
		const ticket = reviews.ticketOf(hook('PermissionRequest', bash('a')))!;
		reviews.noteTurnEnded('pane', endedAt);
		hook('PostToolUse', { ...bash('a'), toolUseId: 'call_2' });
		await wait(20_000);
		assert.deepStrictEqual({ ticket: ticket.state, log }, { ticket: 'shown', log: ['shown at 9000'] });
	}));

	// 要求の hook の Bash の入力には、完了の hook に無い `description`・`sandbox_permissions` が付く（codex-rs/core/src/tools/approvals.rs）
	const asked = (command: string) => ({ toolName: 'Bash', toolInput: { command, description: 'needs the network', sandbox_permissions: 'require_escalated' } });

	test('after a wrong release, only the same tool, the end of the turn or the next request ends the approval', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const promptAfter = async (...hooks: readonly (readonly [string, Partial<IParadisAgentHookEvent>])[]) => {
			const { reviews, hook } = fixture();
			hook('PreToolUse', { ...asked('touch a'), toolInput: { command: 'touch a' }, toolUseId: 'call_a' });
			hook('PermissionRequest', asked('touch a'));
			await wait(4_000);
			const { since } = reviews.screenPanes()[0];
			reviews.noteSettledOnScreen('pane', since);
			for (const [event, extra] of hooks) {
				hook(event, extra);
			}
			return reviews.notePromptOnScreen('pane', since) && reviews.isConfirmed('pane');
		};
		const tool = (command: string, toolUseId: string) => ({ toolName: 'Bash', toolInput: { command }, toolUseId });
		assert.deepStrictEqual({
			otherTool: await promptAfter(['PostToolUse', tool('ls', 'call_b')], ['PreToolUse', tool('pwd', 'call_c')]),
			sameTool: await promptAfter(['PostToolUse', tool('touch a', 'call_a')]),
			turnEnd: await promptAfter(['Stop', {}]),
			nextRequest: await promptAfter(['PermissionRequest', asked('touch b')], ['PostToolUse', tool('touch b', 'call_d')]),
		}, { otherTool: true, sameTool: false, turnEnd: false, nextRequest: false });
	}));

	test('ends the approvals of the conversation whose turn ended, not those of its sub-agents', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const after = async (event: string, agentId?: string) => {
			const { reviews, log, hook, bash } = fixture();
			const parent = reviews.ticketOf(hook('PermissionRequest', bash('parent')))!;
			const child = reviews.ticketOf(hook('PermissionRequest', { ...bash('child'), payload: { agent_id: 'child' } }))!;
			hook(event, agentId !== undefined ? { payload: { agent_id: agentId } } : {});
			await wait(20_000);
			return [parent.state, child.state, ...log].join(', ');
		};
		assert.deepStrictEqual({
			stop: await after('Stop'), failure: await after('StopFailure'), interrupt: await after('Interrupt'),
			child: await after('SubagentStop', 'child'), otherChild: await after('SubagentStop', 'other'), session: await after('SessionEnd'),
		}, {
			stop: 'settled, shown, shown at 8000', failure: 'settled, shown, shown at 8000', interrupt: 'settled, shown, shown at 8000',
			child: 'shown, settled, shown at 8000', otherChild: 'shown, shown, shown at 8000', session: 'settled, settled',
		});
	}));

	test('matches the finished tool by its whole input and by who called it', () => {
		const { reviews, hook } = fixture();
		const click = (name: string, toolUseId?: string) => ({ toolName: 'mcp__para_browser__click_by', toolInput: { role: 'button', name }, ...(toolUseId !== undefined ? { toolUseId } : {}) });
		const states = (...tickets: readonly IParadisAgentHookEvent[]) => tickets.map(event => reviews.ticketOf(event)?.state);
		const first = hook('PermissionRequest', click('Cancel'));
		const second = hook('PermissionRequest', click('Buy'));
		hook('PostToolUse', click('Buy'));
		const input = states(first, second);
		hook('Stop');
		const parent = hook('PermissionRequest', asked('ls'));
		const child = hook('PermissionRequest', { ...asked('ls'), payload: { agent_id: 'child' } });
		hook('PostToolUse', { toolName: 'Bash', toolInput: { command: 'ls' }, payload: { agent_id: 'child' } });
		const agent = states(parent, child);
		hook('Stop');
		// 1 つの呼び出しが、実行と通信の 2 回の承認を求めた。同じ内容の呼び出しが並んでいれば、1 件ずつ終える
		const call = (toolUseId: string) => ({ toolName: 'Bash', toolInput: { command: 'curl' }, toolUseId });
		const once = () => [hook('PermissionRequest', asked('curl')), hook('PermissionRequest', asked('curl'))];
		hook('PreToolUse', call('call_1'));
		const twice = once();
		hook('PostToolUse', call('call_1'));
		hook('PreToolUse', call('call_2'));
		hook('PreToolUse', call('call_3'));
		const parallel = once();
		hook('PostToolUse', call('call_2'));
		const afterFirst = states(...parallel);
		hook('Stop');
		// 並んだ同じ内容の呼び出しのうち、承認の要らない方が先に終わった
		hook('PreToolUse', call('call_4'));
		hook('PreToolUse', call('call_5'));
		const one = hook('PermissionRequest', asked('curl'));
		hook('PostToolUse', call('call_4'));
		const twin = states(one);
		hook('PostToolUse', call('call_5'));
		assert.deepStrictEqual({ input, agent, twice: states(...twice), parallel: afterFirst, twin: [...twin, ...states(one)] }, {
			input: ['held', 'settled'], agent: ['held', 'settled'], twice: ['settled', 'settled'], parallel: ['held', 'settled'], twin: ['held', 'settled'],
		});
	});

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
