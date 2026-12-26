/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisTaskBoardCommandApprovals } from '../../common/paradisTaskBoardCommandApproval.js';
import { IParadisTaskBoardRelayApproval } from '../../common/paradisTaskBoardRelaySessions.js';

suite('ParadisTaskBoardCommandApprovals', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type Answer = 'once' | 'remember' | 'deny';

	function create(options: { trusted?: boolean; answer?: () => Promise<Answer>; stored?: Map<string, IParadisTaskBoardRelayApproval>; now?: () => number } = {}) {
		const events: string[] = [];
		const stored = options.stored ?? new Map<string, IParadisTaskBoardRelayApproval>();
		const approvals = new ParadisTaskBoardCommandApprovals({
			readApproval: key => stored.get(key),
			writeApproval: (key, approval) => stored.set(key, approval),
			sha256: async text => `h:${text}`,
			confirmCommand: async request => {
				events.push(`confirm ${request.repository} ${request.command}${request.previous !== undefined ? ` (was ${request.previous})` : ''}`);
				return options.answer ? options.answer() : 'remember';
			},
			requestTrust: async uri => {
				events.push(`trust ${uri.path}`);
				return options.trusted ?? true;
			},
		}, options.now, 5);
		let seq = 0;
		const ask = async (command: string, input: { repoPath?: string; requestId?: string; stepId?: string } = {}) => {
			const result = await approvals.approve({ requestId: input.requestId ?? `request-${++seq}`, repoPath: input.repoPath ?? '/repo', place: '/repo-worktrees/x', command, step: { flowId: 'f', stepId: input.stepId ?? 's', source: 'team' } });
			return result.ok ? result.value.state : result.code;
		};
		return { ask, events, stored };
	}

	test('asks once per repository and step, again when the command changed, and remembers after a restart', async () => {
		const { ask, events, stored } = create();
		const states = [await ask('npm test'), await ask('npm test'), await ask('npm test && x'), await ask('npm test && x', { repoPath: '/other' })];
		const restarted = create({ stored });
		states.push(await restarted.ask('npm test && x'));
		assert.deepStrictEqual({ states, confirms: events.filter(event => event.startsWith('confirm')), afterRestart: restarted.events }, {
			states: ['approved', 'approved', 'approved', 'approved', 'approved'],
			confirms: ['confirm /repo npm test', 'confirm /repo npm test && x (was npm test)', 'confirm /other npm test && x'],
			afterRestart: ['trust /repo'],
		});
	});

	test('an untrusted folder is refused without showing the command, even when the command was approved before', async () => {
		const stored = create();
		await stored.ask('npm test');
		const { ask, events } = create({ trusted: false, stored: stored.stored });
		assert.deepStrictEqual([await ask('npm test'), events], ['not-trusted', ['trust /repo']]);
	});

	test('"run once" is asked again next time, and "do not run" is not remembered', async () => {
		const answers: Answer[] = ['once', 'deny', 'once'];
		const { ask, events, stored } = create({ answer: async () => answers.shift()! });
		assert.deepStrictEqual([[await ask('npm test'), await ask('npm test'), await ask('npm test')], events.filter(event => event.startsWith('confirm')).length, stored.size], [['approved', 'not-approved', 'approved'], 3, 0]);
	});

	test('one confirmation at a time: polling continues the same request, and a request nobody polls any more is dropped', async () => {
		let now = 0;
		let answer: (value: Answer) => void = () => { };
		const { ask, events } = create({ now: () => now, answer: () => new Promise(resolve => answer = resolve) });
		const confirms = () => events.filter(event => event.startsWith('confirm'));
		const pending = [await ask('one', { requestId: 'request-one', stepId: 'a' }), await ask('two', { requestId: 'request-two', stepId: 'b' }), await ask('three', { requestId: 'request-three', stepId: 'c' })];
		const reused = await ask('other', { requestId: 'request-one', stepId: 'a' });
		const whileOpen = confirms();
		now = 120_000;
		await ask('one', { requestId: 'request-one', stepId: 'a' });
		await ask('three', { requestId: 'request-three', stepId: 'c' });
		answer('once');
		const first = await ask('one', { requestId: 'request-one', stepId: 'a' });
		await ask('three', { requestId: 'request-three', stepId: 'c' });
		const afterFirst = confirms();
		answer('deny');
		const third = await ask('three', { requestId: 'request-three', stepId: 'c' });
		assert.deepStrictEqual({ pending, reused, whileOpen, first, afterFirst, third }, {
			pending: ['pending', 'pending', 'pending'],
			reused: 'invalid',
			whileOpen: ['confirm /repo one'],
			first: 'approved',
			afterFirst: ['confirm /repo one', 'confirm /repo three'],
			third: 'not-approved',
		});
	});

	test('malformed requests and commands with hidden characters are refused without asking', async () => {
		const { ask, events } = create();
		assert.deepStrictEqual([await ask('npm test #\u202Ex'), await ask(' '), await ask('npm test', { repoPath: 'relative' }), await ask('npm test', { requestId: '!' }), events], ['rejected', 'invalid', 'invalid', 'invalid', []]);
	});

	test('a command too long to be shown in full is refused without asking, also when only its line breaks make it long', async () => {
		const { ask, events } = create();
		assert.deepStrictEqual([await ask('x'.repeat(16 * 1024 + 1)), await ask(`a${'\n'.repeat(9000)}b`), events], ['rejected', 'rejected', []]);
	});
});
