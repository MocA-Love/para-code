/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.


import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisAgentSessionKey } from '../../../mobileRelay/common/paradisMobileAgentResume.js';
import { paradisOpenResumeSessionKeys } from '../../common/paradisOpenResumeSessions.js';

suite('paradisOpenResumeSessionKeys', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('counts a session as open only while its agent is still running in a terminal', () => {
		// hook の最後の知らせは時刻 1000
		const open = (terminal: { executing?: string; finished?: readonly [number, number][]; noShellIntegration?: boolean; closed?: boolean }, options: { agent?: 'claude' | 'codex'; hooked?: string } = {}) => {
			const { agent = 'claude', hooked = 's1' } = options;
			const keys = paradisOpenResumeSessionKeys(hooked ? [{ token: 'pane', agent, sessionId: hooked, at: 1000 }] : [], terminal.closed ? [] : [{
				instanceId: 1, token: 'pane',
				evidence: terminal.noShellIntegration ? undefined : { executing: terminal.executing, finished: (terminal.finished ?? []).map(([at, exitCode]) => ({ at, exitCode })) },
			}]);
			return ['s1', 's2'].filter(id => keys.has(paradisAgentSessionKey(agent, id)));
		};
		assert.deepStrictEqual({
			running: open({ executing: 'claude', finished: [[500, 0]] }),
			runningThroughAnAlias: open({ executing: 'cc' }),
			suspended: open({ executing: 'npm test', finished: [[1500, 146]] }),
			resumedBeforeTheFirstHook: open({ executing: 'claude --permission-mode manual --resume s2' }, { hooked: '' }),
			conversationReplacedInside: open({ executing: 'claude --resume s1' }, { hooked: 's2' }),
			codexExitedToTheShell: open({ finished: [[1500, 0]] }, { agent: 'codex' }),
			killedThenAnotherCommand: open({ executing: 'npm run dev', finished: [[1500, 137]] }),
			killedThenAnotherSession: open({ executing: 'claude --resume s2', finished: [[1500, 137]] }),
			nothingRunning: open({}),
			noShellIntegration: open({ noShellIntegration: true }),
			closedTerminal: open({ closed: true }),
		}, {
			running: ['s1'], runningThroughAnAlias: ['s1'], suspended: ['s1'], resumedBeforeTheFirstHook: ['s2'], conversationReplacedInside: ['s2'],
			codexExitedToTheShell: [], killedThenAnotherCommand: [], killedThenAnotherSession: ['s2'], nothingRunning: [], noShellIntegration: [], closedTerminal: [],
		});
	});
});
