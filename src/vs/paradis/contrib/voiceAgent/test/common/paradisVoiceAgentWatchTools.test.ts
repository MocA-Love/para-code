/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisWatch } from '../../../watches/common/paradisWatches.js';
import { paradisVoiceAgentRemindRequest, paradisVoiceAgentWatchRejectionText, paradisVoiceAgentWatchSummary, paradisVoiceAgentWatchTerminalArgs } from '../../common/paradisVoiceAgentWatchTools.js';

suite('Paradis voice agent: watch tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the arguments the model sends, and says what is missing', () => {
		assert.deepStrictEqual({
			full: paradisVoiceAgentWatchTerminalArgs({ terminal: ' t_1 ', label: 'release-184 の Claude Code', until: ['finished', 'bogus'], note: ' 確認 ' }),
			defaults: paradisVoiceAgentWatchTerminalArgs({ terminal: 't_1', label: 'A' }),
			noTerminal: paradisVoiceAgentWatchTerminalArgs({ label: 'A' }),
			remind: paradisVoiceAgentRemindRequest({ minutes: 30, about: ' 会議 ' }, 1000),
			remindText: paradisVoiceAgentRemindRequest({ minutes: '2.5', about: 'x' }, 0),
			remindBad: paradisVoiceAgentRemindRequest({ minutes: 0, about: 'x' }, 0),
			rejection: paradisVoiceAgentWatchRejectionText('tooSoon'),
		}, {
			full: { terminal: 't_1', label: 'release-184 の Claude Code', ends: ['finished'], note: '確認' },
			defaults: { terminal: 't_1', label: 'A', ends: ['finished', 'stopped', 'permission', 'question'] },
			noTerminal: 'terminal is required (the id from list_terminals).',
			remind: { origin: 'voice', label: '会議', trigger: { kind: 'time', at: 1000 + 30 * 60_000 }, action: { kind: 'notify' } },
			remindText: { origin: 'voice', label: 'x', trigger: { kind: 'time', at: 150_000 }, action: { kind: 'notify' } },
			remindBad: 'minutes must be a positive number.',
			rejection: 'The time is too soon. Reminders must be at least 1 minute from now.',
		});
	});

	test('summarizes watches for the model without the pane token', () => {
		const base = { origin: 'voice', label: 'A', action: { kind: 'notify' }, createdAt: 0 } as const;
		const watches: IParadisWatch[] = [
			{ ...base, id: 'w1', trigger: { kind: 'time', at: 30 * 60_000 }, expiresAt: 30 * 60_000 },
			{ ...base, id: 'w2', trigger: { kind: 'agent', paneToken: 'secret-token', ends: ['finished'] }, expiresAt: 24 * 3_600_000 },
		];
		const summaries = watches.map(watch => paradisVoiceAgentWatchSummary(watch, 0));
		assert.deepStrictEqual({ summaries, leaks: JSON.stringify(summaries).includes('secret-token') }, {
			summaries: [
				{ id: 'w1', kind: 'reminder', about: 'A', in_minutes: 30 },
				{ id: 'w2', kind: 'terminal', label: 'A', until: ['finished'], expires_in_hours: 24 },
			],
			leaks: false,
		});
	});
});
