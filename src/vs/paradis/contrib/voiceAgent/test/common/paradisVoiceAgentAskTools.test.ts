/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisHumanAskEntry } from '../../../humanAsk/common/paradisHumanAsk.js';
import { paradisVoiceAgentAnswerableRequests, paradisVoiceAgentRequestAnswer, paradisVoiceAgentRequestSummary, paradisVoiceAgentRestateAnswer } from '../../common/paradisVoiceAgentAskTools.js';
import { paradisVoiceAgentToolConfirmation } from '../../common/paradisVoiceAgentConfirm.js';

function entry(partial: Partial<IParadisHumanAskEntry>): IParadisHumanAskEntry {
	return {
		source: 'pane', id: 'x', kind: 'permission', key: 'pane:k:1:i', owner: 'pane', askedAt: 0, state: 'waiting',
		from: { title: 'api', detail: 'main ／ Claude Code' }, questions: [], actions: [{ id: 'yes', label: '許可' }, { id: 'no', label: '拒否' }],
		...partial,
	} as IParadisHumanAskEntry;
}

suite('Paradis voice agent: answering agents', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const permission = entry({ preface: 'Bash: npm test' });
	const question = entry({
		key: 'pane:k:2:j', kind: 'question', actions: [],
		questions: [{ id: '0', text: 'どちらの方式にしますか？', options: [{ id: '0', label: 'A 案' }, { id: '1', label: 'B 案' }], allowText: true }],
	});

	test('lists only waiting pane approvals and questions, and shows the command only when screen text may be sent', () => {
		const answerable = paradisVoiceAgentAnswerableRequests([permission, question, entry({ key: 'b', state: 'answered' }), entry({ key: 'c', pending: { surface: 'mobile', at: 0 } }), entry({ key: 'd', source: 'bot' })]);
		assert.deepStrictEqual({
			keys: answerable.map(item => item.key),
			shared: paradisVoiceAgentRequestSummary(permission, true),
			hidden: paradisVoiceAgentRequestSummary(permission, false),
			confirmations: ['list_agent_requests', 'answer_agent_request', 'watch_terminal'].map(paradisVoiceAgentToolConfirmation),
		}, {
			keys: ['pane:k:1:i', 'pane:k:2:j'],
			shared: { key: 'pane:k:1:i', kind: 'permission', from: 'api / main ／ Claude Code', what: 'Bash: npm test', actions: [{ id: 'yes', label: '許可' }, { id: 'no', label: '拒否' }] },
			hidden: { key: 'pane:k:1:i', kind: 'permission', from: 'api / main ／ Claude Code', actions: [{ id: 'yes', label: '許可' }, { id: 'no', label: '拒否' }] },
			confirmations: ['none', 'holdKey', 'none'],
		});
	});

	test('checks the answer against the request and reads it back from the request itself', () => {
		const allow = paradisVoiceAgentRequestAnswer(permission, { key: permission.key, action: 'yes' });
		const choose = paradisVoiceAgentRequestAnswer(question, { key: question.key, answers: [{ question: '0', options: ['1'] }] });
		assert.deepStrictEqual({
			allow,
			badAction: paradisVoiceAgentRequestAnswer(permission, { action: 'always' }),
			choose,
			missing: paradisVoiceAgentRequestAnswer(question, { answers: [] }),
			twoOptions: paradisVoiceAgentRequestAnswer(question, { answers: [{ question: '0', options: ['0', '1'] }] }),
			restateAllow: typeof allow === 'string' ? allow : paradisVoiceAgentRestateAnswer(permission, allow),
			restateNoPreface: typeof allow === 'string' ? allow : paradisVoiceAgentRestateAnswer({ ...permission, preface: undefined }, allow),
			restateChoose: typeof choose === 'string' ? choose : paradisVoiceAgentRestateAnswer(question, choose),
		}, {
			allow: { type: 'action', actionId: 'yes' },
			badAction: 'Pass action as one of: yes, no.',
			choose: { type: 'answers', answers: [{ questionId: '0', optionIds: ['1'] }] },
			missing: 'Answer every question (missing question 0).',
			twoOptions: 'Question 0 takes one option id from: 0, 1.',
			restateAllow: 'api（main ／ Claude Code） の「Bash: npm test」に「許可」と答えます',
			restateNoPreface: 'api（main ／ Claude Code） の承認に「許可」と答えます',
			restateChoose: 'api（main ／ Claude Code） の質問の 「どちらの方式にしますか？」に「B 案」 と答えます',
		});
	});
});
