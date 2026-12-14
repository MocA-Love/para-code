/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisProgramStatus, paradisAntigravityProgramStatusTransition, paradisClaudeProcessIdentity, paradisCodexProgramStatusForeground, paradisCodexProgramStatusTransition, paradisIsSuspendedExitCode, paradisOpenCodeProgramStatusForeground, paradisOpenCodeProgramStatusTransition, PARADIS_PROGRAM_STATUS_MUTE_MS, PARADIS_PROGRAM_STATUS_WINDOW_MS, ParadisProgramStatusGate, ParadisProgramStatusTracker, paradisCopyProgramStatus, paradisParseProgramStatus, paradisProgramStatusApplies, paradisProgramStatusClosesOnForeground, paradisProgramStatusForeground, paradisProgramStatusToAgentStatus, paradisTrustedCommandLine } from '../../common/paradisProgramStatus.js';
import { ParadisAgentStatus } from '../../common/paradisAgentBrowser.js';

suite('Para Browser Claude Code / Codex program status (OSC 7501)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the sequences Claude Code 2.1.295 wrote in a PTY, and ignores subagent rows and other apps', () => {
		// The payloads below are the ones measured on Claude Code 2.1.295 (msg is base64).
		const inputs = {
			query: '?',
			idle: 'state=idle:app=claude-code',
			working: 'state=working:app=claude-code:msg=UmVtb3ZpbmcgdGhlIG5vbmV4aXN0ZW50IGZpbGUgaWYgcHJlc2VudA==',
			permission: 'state=blocked:app=claude-code:kind=permission:msg=YXBwcm92ZSBCYXNo',
			question: 'state=blocked:app=claude-code:kind=question:msg=YW5zd2Vy',
			done: 'state=done:app=claude-code',
			clear: 'state=clear',
			clearOneSubagent: 'state=clear:id=a0e56871',
			subagent: 'state=working:app=claude-code:id=a0e56871:title=UmVwbHk=',
			otherApp: 'state=working:app=other-cli',
			unknownState: 'state=sleeping:app=claude-code',
			noState: 'app=claude-code',
		};
		const parsed = Object.fromEntries(Object.entries(inputs).map(([name, data]) => [name, paradisParseProgramStatus(data)]));
		assert.deepStrictEqual(parsed, {
			query: 'query',
			idle: { state: 'idle' },
			working: { state: 'working' },
			permission: { state: 'blocked', kind: 'permission' },
			question: { state: 'blocked', kind: 'question' },
			done: { state: 'done' },
			clear: { state: 'clear' },
			clearOneSubagent: undefined,
			subagent: undefined,
			otherApp: undefined,
			unknownState: undefined,
			noState: undefined,
		});
	});

	test('maps the states onto the pane states the hooks use, and only for panes no hook has reached', () => {
		assert.deepStrictEqual({
			working: paradisProgramStatusToAgentStatus({ state: 'working' }),
			permission: paradisProgramStatusToAgentStatus({ state: 'blocked', kind: 'permission' }),
			question: paradisProgramStatusToAgentStatus({ state: 'blocked', kind: 'question' }),
			auth: paradisProgramStatusToAgentStatus({ state: 'blocked', kind: 'auth' }),
			dialog: paradisProgramStatusToAgentStatus({ state: 'blocked' }),
			done: paradisProgramStatusToAgentStatus({ state: 'done' }),
			error: paradisProgramStatusToAgentStatus({ state: 'error' }),
			idle: paradisProgramStatusToAgentStatus({ state: 'idle' }),
			clear: paradisProgramStatusToAgentStatus({ state: 'clear' }),
			withoutHooks: paradisProgramStatusApplies(false),
			withHooks: paradisProgramStatusApplies(true),
		}, {
			working: 'working',
			permission: 'permission',
			question: 'question',
			auth: 'permission',
			dialog: 'permission',
			done: 'review',
			error: 'review',
			idle: 'idle',
			clear: 'idle',
			withoutHooks: true,
			withHooks: false,
		});
	});

	test('accepts only a well-formed status over IPC', () => {
		assert.deepStrictEqual([
			paradisCopyProgramStatus({ state: 'blocked', kind: 'permission', extra: 1 }),
			paradisCopyProgramStatus({ state: 'done', kind: 'x'.repeat(40) }),
			paradisCopyProgramStatus({ state: 'done', kind: 'a:b' }),
			paradisCopyProgramStatus({ state: 'nope' }),
			paradisCopyProgramStatus('working'),
			paradisCopyProgramStatus(null),
		], [
			{ state: 'blocked', kind: 'permission' },
			{ state: 'done' },
			{ state: 'done' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('drops an OSC 7501 body longer than 4 KiB without reading it', () => {
		assert.deepStrictEqual([
			paradisParseProgramStatus(`state=working:app=claude-code:msg=${'A'.repeat(5000)}`),
			paradisParseProgramStatus(`?${'x'.repeat(5000)}`),
		], [undefined, undefined]);
	});

	test('answers the query only while Claude Code, or a command whose far side cannot be seen, runs in front', () => {
		assert.deepStrictEqual({
			claude: paradisProgramStatusForeground('claude --model opus', 'zsh'),
			claudePath: paradisProgramStatusForeground('/Users/example/.local/bin/claude', undefined),
			nativeProcessName: paradisProgramStatusForeground(undefined, '2.1.295'),
			ssh: paradisProgramStatusForeground('ssh dev-box', 'ssh'),
			wsl: paradisProgramStatusForeground(undefined, 'wsl.exe'),
			cat: paradisProgramStatusForeground('cat notes.txt', 'cat'),
			gitLog: paradisProgramStatusForeground('git log -p', 'less'),
			shellAtPrompt: paradisProgramStatusForeground(undefined, 'zsh'),
			nothingKnown: paradisProgramStatusForeground(undefined, undefined),
		}, {
			claude: 'claude',
			claudePath: 'claude',
			nativeProcessName: 'claude',
			ssh: 'passthrough',
			wsl: 'passthrough',
			cat: undefined,
			gitLog: undefined,
			shellAtPrompt: undefined,
			nothingKnown: undefined,
		});
	});

	test('output that writes fake OSC 7501 states changes nothing unless the terminal answered a query from Claude Code', () => {
		let now = 1_000_000;
		const gate = new ParadisProgramStatusGate(() => now);
		const permission: IParadisProgramStatus = { state: 'blocked', kind: 'permission' };
		const passed: string[] = [];
		const feed = (label: string, sequence: string, foreground?: 'claude' | 'passthrough') => {
			const parsed = paradisParseProgramStatus(sequence);
			if (parsed === 'query') {
				passed.push(`${label}: ${gate.query(foreground) ? 'answered' : 'not answered'}`);
			} else if (parsed !== undefined) {
				passed.push(`${label}: ${gate.accept(parsed) ? 'passed' : 'dropped'}`);
			}
		};
		// `cat` of a file holding the sequences, in a plain shell pane
		feed('cat state', 'state=blocked:app=claude-code:kind=permission');
		feed('cat query', '?');
		feed('cat state after its own query', 'state=done:app=claude-code');
		// Claude Code starts and asks
		feed('claude query', '?', 'claude');
		feed('claude idle', 'state=idle:app=claude-code');
		feed('claude working', 'state=working:app=claude-code');
		feed('claude working again', 'state=working:app=claude-code:msg=eA==');
		now += 500;
		feed('claude waiting', 'state=blocked:app=claude-code:kind=permission');
		feed('claude clear', 'state=clear');
		feed('after clear', 'state=done:app=claude-code');
		// A flood after a real query: the fifth change within a second is dropped and the pane is muted
		now += 5_000;
		feed('flood query', '?', 'passthrough');
		for (let i = 0; i < 6; i++) {
			feed(`flood ${i}`, i % 2 === 0 ? 'state=working:app=claude-code' : 'state=done:app=claude-code');
		}
		now += PARADIS_PROGRAM_STATUS_MUTE_MS + 1;
		feed('after the mute', 'state=working:app=claude-code');
		// Long silence closes the window
		now += PARADIS_PROGRAM_STATUS_WINDOW_MS + 1;
		feed('after the window', 'state=done:app=claude-code');
		const closedWhileClosed = gate.close();
		assert.deepStrictEqual({ passed, permissionAlone: new ParadisProgramStatusGate(() => now).accept(permission), closedWhileClosed }, {
			passed: [
				'cat state: dropped',
				'cat query: not answered',
				'cat state after its own query: dropped',
				'claude query: answered',
				'claude idle: passed',
				'claude working: passed',
				'claude working again: dropped',
				'claude waiting: passed',
				'claude clear: passed',
				'after clear: dropped',
				'flood query: answered',
				'flood 0: passed',
				'flood 1: passed',
				'flood 2: passed',
				'flood 3: passed',
				'flood 4: dropped',
				'flood 5: dropped',
				'after the mute: passed',
				'after the window: dropped',
			],
			permissionAlone: false,
			closedWhileClosed: false,
		});
	});

	test('a command line the output wrote with OSC 633 ; E (nonce not matched) does not open the gate', () => {
		const foreground = (current: { command?: string; isTrusted?: boolean } | undefined, processName: string) => paradisProgramStatusForeground(paradisTrustedCommandLine(current), processName);
		assert.deepStrictEqual({
			untrustedClaude: foreground({ command: 'claude', isTrusted: false }, 'cat'),
			untrustedVersion: foreground({ command: '1.2.3', isTrusted: false }, 'less'),
			trustMissing: foreground({ command: 'claude' }, 'zsh'),
			trustedClaude: foreground({ command: 'claude --resume', isTrusted: true }, 'zsh'),
			untrustedButProcessIsClaude: foreground({ command: 'cat x', isTrusted: false }, '2.1.295'),
		}, {
			untrustedClaude: undefined,
			untrustedVersion: undefined,
			trustMissing: undefined,
			trustedClaude: 'claude',
			untrustedButProcessIsClaude: 'claude',
		});
	});

	test('the last state dropped by the throttle is passed once after the mute, so a fast working then done does not stay working', () => {
		let now = 0;
		const gate = new ParadisProgramStatusGate(() => now);
		gate.query('claude');
		const results = ['idle', 'working', 'done', 'working', 'done'].map(state => gate.accept({ state: state as 'idle' | 'working' | 'done' }));
		const dueAt = gate.pendingDueAt;
		const early = gate.releasePending();
		now = dueAt!;
		const released = gate.releasePending();
		const again = gate.releasePending();
		assert.deepStrictEqual({ results, dueAt, early, released, again, pendingAfter: gate.pendingDueAt }, {
			results: [true, true, true, true, false],
			dueAt: PARADIS_PROGRAM_STATUS_MUTE_MS,
			early: undefined,
			released: { state: 'done' },
			again: undefined,
			pendingAfter: undefined,
		});
	});

	test('reads the raw foreground process title the pty reports, and closes a terminal without shell integration once it is back at the shell', () => {
		assert.deepStrictEqual({
			claudePathWithArgs: paradisProgramStatusForeground(undefined, '/Users/example/.local/bin/claude --resume'),
			nativeVersion: paradisProgramStatusForeground(undefined, '2.1.295'),
			sshWithHost: paradisProgramStatusForeground(undefined, 'ssh dev-box'),
			// A named terminal keeps showing the old name; the pty title is what counts.
			backAtShell: paradisProgramStatusForeground(undefined, 'zsh'),
			closeAtShellWithoutIntegration: paradisProgramStatusClosesOnForeground(false, 'zsh'),
			closeWhenTitleUnknown: paradisProgramStatusClosesOnForeground(false, undefined),
			keepWhileClaude: paradisProgramStatusClosesOnForeground(false, '2.1.295'),
			keepWithIntegration: paradisProgramStatusClosesOnForeground(true, 'vim'),
		}, {
			claudePathWithArgs: 'claude',
			nativeVersion: 'claude',
			sshWithHost: 'passthrough',
			backAtShell: undefined,
			closeAtShellWithoutIntegration: true,
			closeWhenTitleUnknown: true,
			keepWhileClaude: false,
			keepWithIntegration: false,
		});
	});

	test('a pending state stays pending when it is asked for before the mute ends', () => {
		let now = 0;
		const gate = new ParadisProgramStatusGate(() => now);
		gate.query('claude');
		for (const state of ['idle', 'working', 'done', 'working', 'done'] as const) {
			gate.accept({ state });
		}
		const dueAt = gate.pendingDueAt!;
		now = dueAt - 1;
		const tooEarly = gate.releasePending();
		const stillDue = gate.pendingDueAt;
		now = dueAt;
		assert.deepStrictEqual({ tooEarly, stillDue, released: gate.releasePending() }, { tooEarly: undefined, stillDue: dueAt, released: { state: 'done' } });
	});

	test('closes once a known shell is back in front, even with shell integration, but not for the node of an npm Claude Code', () => {
		const closes = (title: string | undefined) => paradisProgramStatusClosesOnForeground(true, title);
		assert.deepStrictEqual({
			zsh: closes('zsh'),
			loginZsh: closes('-zsh'),
			bashPath: closes('/bin/bash --login'),
			fish: closes('fish'),
			pwshExe: closes('pwsh.exe'),
			npmClaudeNode: closes('node'),
			nativeClaude: closes('2.1.295'),
			ssh: closes('ssh dev-box'),
			unknown: closes(undefined),
		}, {
			zsh: true,
			loginZsh: true,
			bashPath: true,
			fish: true,
			pwshExe: true,
			npmClaudeNode: false,
			nativeClaude: false,
			ssh: false,
			unknown: false,
		});
	});

	test('Ctrl+Z holds the gate and fg with the same Claude Code reopens it without a new query, since Claude Code 2.1.295 does not ask again', () => {
		let now = 0;
		const gate = new ParadisProgramStatusGate(() => now);
		const identity = paradisClaudeProcessIdentity('2.1.295')!;
		const steps: [string, boolean][] = [];
		gate.query('claude');
		steps.push(['working before Ctrl+Z', gate.accept({ state: 'working' })]);
		steps.push(['suspend', gate.suspend(identity)]);
		steps.push(['state while held', gate.accept({ state: 'blocked', kind: 'permission' })]);
		steps.push(['another program comes back', gate.resume('cat')]);
		steps.push(['fg brings the same Claude Code back', gate.resume(identity)]);
		steps.push(['working after fg', gate.accept({ state: 'working' })]);
		steps.push(['suspend again', gate.suspend(identity)]);
		now += PARADIS_PROGRAM_STATUS_WINDOW_MS + 1;
		steps.push(['fg after the hold expired', gate.resume(identity)]);
		gate.query('claude');
		gate.suspend(identity);
		steps.push(['close drops the hold', gate.close()]);
		steps.push(['fg after close', gate.resume(identity)]);
		assert.deepStrictEqual({
			steps,
			identities: ['2.1.295', '/Users/example/.local/bin/claude --resume', 'node', 'zsh', undefined].map(title => paradisClaudeProcessIdentity(title)),
			suspendedCodes: [146, 148, 0, 1, 130, undefined].map(code => paradisIsSuspendedExitCode(code)),
		}, {
			steps: [
				['working before Ctrl+Z', true],
				['suspend', true],
				['state while held', false],
				['another program comes back', false],
				['fg brings the same Claude Code back', true],
				['working after fg', true],
				['suspend again', true],
				['fg after the hold expired', false],
				['close drops the hold', false],
				['fg after close', false],
			],
			identities: ['2.1.295', 'claude', undefined, undefined, undefined],
			suspendedCodes: [true, true, false, false, false, false],
		});
	});

	test('a command run while Claude Code is stopped does not drop the hold (shell integration: open, D;148, D;0, title back)', () => {
		const tracker = new ParadisProgramStatusTracker();
		const log: string[] = [];
		const note = (step: string, value: unknown) => log.push(`${step}: ${String(value)}`);
		note('query', tracker.query('claude', '2.1.295'));
		note('working', tracker.gate.accept({ state: 'working' }));
		note('Ctrl+Z (D;148)', tracker.commandFinished(148));
		note('git status (D;0)', tracker.commandFinished(0));
		note('title git', tracker.foregroundChanged('git', true));
		note('title zsh', tracker.foregroundChanged('zsh', true));
		note('fg (title back)', tracker.foregroundChanged('2.1.295', true));
		note('open after fg', tracker.gate.isOpen);
		note('working after fg', tracker.gate.accept({ state: 'working' }));
		note('/exit then D;0', tracker.commandFinished(0));
		note('open after the real end', tracker.gate.isOpen);
		note('same title again without a query', tracker.foregroundChanged('2.1.295', true));
		note('still closed', tracker.gate.isOpen);
		assert.deepStrictEqual(log, [
			'query: true',
			'working: true',
			'Ctrl+Z (D;148): clear',
			'git status (D;0): undefined',
			'title git: undefined',
			'title zsh: undefined',
			'fg (title back): undefined',
			'open after fg: true',
			'working after fg: true',
			'/exit then D;0: clear',
			'open after the real end: false',
			'same title again without a query: undefined',
			'still closed: false',
		]);
	});

	test('without shell integration the hold survives other programs (zsh, ls, zsh, version number)', () => {
		const tracker = new ParadisProgramStatusTracker();
		const log: string[] = [];
		const note = (step: string, value: unknown) => log.push(`${step}: ${String(value)}`);
		// The title is polled, so at the moment of the answer it can still be the shell.
		note('query while the title is still zsh', tracker.query('claude', 'zsh'));
		note('title becomes Claude Code', tracker.foregroundChanged('2.1.295', false));
		note('Ctrl+Z (title zsh)', tracker.foregroundChanged('zsh', false));
		note('ls', tracker.foregroundChanged('ls', false));
		note('zsh', tracker.foregroundChanged('zsh', false));
		note('fg (version number)', tracker.foregroundChanged('2.1.295', false));
		note('open after fg', tracker.gate.isOpen);
		note('process exit', tracker.processExited());
		note('version number after the exit', tracker.foregroundChanged('2.1.295', false));
		note('open after the exit', tracker.gate.isOpen);
		assert.deepStrictEqual(log, [
			'query while the title is still zsh: true',
			'title becomes Claude Code: undefined',
			'Ctrl+Z (title zsh): clear',
			'ls: undefined',
			'zsh: undefined',
			'fg (version number): undefined',
			'open after fg: true',
			'process exit: clear',
			'version number after the exit: undefined',
			'open after the exit: false',
		]);
	});

	test('reads the unsolicited sequences Codex 0.163.0 wrote in a PTY, and keeps them apart from the Claude Code ones', () => {
		// Measured on Codex 0.163.0 (2026-10-16): no query, no kind, no msg, and an app-less clear on /exit.
		const inputs = ['state=idle:app=codex', 'state=working:app=codex', 'state=blocked:app=codex', 'state=clear', 'state=working:app=codex:id=x1'];
		assert.deepStrictEqual({
			parsed: inputs.map(paradisParseProgramStatus),
			overIpc: [
				paradisCopyProgramStatus({ state: 'blocked', app: 'codex' }),
				paradisCopyProgramStatus({ state: 'working', app: 'claude-code' }),
				paradisCopyProgramStatus({ state: 'working', app: 'other-cli' }),
			],
		}, {
			parsed: [{ state: 'idle', app: 'codex' }, { state: 'working', app: 'codex' }, { state: 'blocked', app: 'codex' }, { state: 'clear' }, undefined],
			overIpc: [{ state: 'blocked', app: 'codex' }, { state: 'working' }, { state: 'working' }],
		});
	});

	test('the Codex state only helps: waiting always, working and its end only where no transcript reports turns', () => {
		const previous = [undefined, 'working', 'permission', 'question', 'review'] as const;
		const states = ['working', 'blocked', 'idle', 'clear', 'done', 'error'] as const;
		const table = (transcriptBacked: boolean) => Object.fromEntries(states.map(state => [state, previous.map(before => paradisCodexProgramStatusTransition(before, state, transcriptBacked) ?? '-')]));
		assert.deepStrictEqual({ withoutTranscript: table(false), withTranscript: table(true) }, {
			// columns: (none), working, permission, question, review
			withoutTranscript: {
				working: ['working', '-', 'working', 'working', 'working'],
				blocked: ['permission', 'permission', '-', '-', 'permission'],
				idle: ['-', 'idle', 'idle', 'idle', '-'],
				clear: ['-', 'idle', 'idle', 'idle', '-'],
				done: ['-', 'review', 'review', 'review', '-'],
				error: ['-', 'review', 'review', 'review', '-'],
			},
			withTranscript: {
				working: ['-', '-', 'working', 'working', '-'],
				blocked: ['permission', 'permission', '-', '-', 'permission'],
				idle: ['-', '-', 'idle', 'idle', '-'],
				clear: ['-', '-', 'idle', 'idle', '-'],
				done: ['-', '-', 'review', 'review', '-'],
				error: ['-', '-', 'review', 'review', '-'],
			},
		});
	});

	test('reads the Codex 0.164 sequences: a kept done after the turn, and the reason a prompt blocks', () => {
		// Measured on Codex 0.164.0-alpha.3 (2026-10-20): request -> working -> done, which stays until a key press -> idle.
		const inputs = ['state=working:app=codex', 'state=done:app=codex', 'state=idle:app=codex', 'state=blocked:app=codex:kind=question', 'state=error:app=codex'];
		const statuses = inputs.map(paradisParseProgramStatus) as IParadisProgramStatus[];
		let pane: ParadisAgentStatus | undefined;
		const panes = statuses.map(status => {
			const next = paradisCodexProgramStatusTransition(pane, status.state, false, status.kind);
			pane = next === undefined ? pane : next === 'idle' ? undefined : next;
			return pane ?? '-';
		});
		assert.deepStrictEqual({
			parsed: statuses,
			panes,
			question: ['permission', 'question', 'review', undefined].map(before => paradisCodexProgramStatusTransition(before as ParadisAgentStatus | undefined, 'blocked', true, 'question') ?? '-'),
			permissionKeepsQuestion: paradisCodexProgramStatusTransition('question', 'blocked', true, 'permission') ?? '-',
		}, {
			parsed: [{ state: 'working', app: 'codex' }, { state: 'done', app: 'codex' }, { state: 'idle', app: 'codex' }, { state: 'blocked', kind: 'question', app: 'codex' }, { state: 'error', app: 'codex' }],
			// the idle after done (a key press acknowledged it) keeps the review; the next question and its failure follow
			panes: ['working', 'review', 'review', 'question', 'review'],
			question: ['question', '-', 'question', 'question'],
			permissionKeepsQuestion: '-',
		});
	});

	test('a Codex state opens the gate without a query only while Codex, or a command whose far side cannot be seen, runs in front', () => {
		assert.deepStrictEqual({
			codex: paradisCodexProgramStatusForeground('codex resume 019f-thread', 'node'),
			codexPath: paradisCodexProgramStatusForeground('/opt/homebrew/bin/codex', undefined),
			codexProcess: paradisCodexProgramStatusForeground(undefined, 'codex'),
			windows: paradisCodexProgramStatusForeground(undefined, 'codex.exe'),
			ssh: paradisCodexProgramStatusForeground('ssh dev-box', 'ssh'),
			claude: paradisCodexProgramStatusForeground('claude', '2.1.295'),
			cat: paradisCodexProgramStatusForeground('cat notes.txt', 'cat'),
			untrusted: paradisCodexProgramStatusForeground(paradisTrustedCommandLine({ command: 'codex', isTrusted: false }), 'cat'),
			// Claude Code's query is not answered for Codex
			claudeQueryUnderCodex: paradisProgramStatusForeground('codex', 'codex'),
			keepWhileCodexWithoutIntegration: paradisProgramStatusClosesOnForeground(false, 'codex'),
			closeAtShell: paradisProgramStatusClosesOnForeground(true, 'zsh'),
		}, {
			codex: true,
			codexPath: true,
			codexProcess: true,
			windows: true,
			ssh: true,
			claude: false,
			cat: false,
			untrusted: false,
			claudeQueryUnderCodex: undefined,
			keepWhileCodexWithoutIntegration: false,
			closeAtShell: true,
		});
	});

	test('a Codex gate and a Claude Code gate do not pass each other\'s states', () => {
		let now = 1_000_000;
		const tracker = new ParadisProgramStatusTracker(new ParadisProgramStatusGate(() => now));
		const passed: string[] = [];
		const feed = (label: string, sequence: string, commandLine?: string, processTitle?: string) => {
			const parsed = paradisParseProgramStatus(sequence);
			if (parsed === 'query') {
				passed.push(`${label}: ${tracker.query(commandLine, processTitle) ? 'answered' : 'not answered'}`);
			} else if (parsed !== undefined) {
				const opened = parsed.app === 'codex' && !tracker.gate.isOpen && tracker.codexStatus(commandLine, processTitle);
				passed.push(`${label}: ${opened ? 'opened, ' : ''}${tracker.gate.accept(parsed) ? 'passed' : 'dropped'}`);
			}
			now += 300;
		};
		feed('cat of a Codex state', 'state=blocked:app=codex', 'cat log.txt', 'cat');
		feed('codex starts', 'state=working:app=codex', 'codex', 'node');
		feed('codex idle', 'state=idle:app=codex', 'codex', 'node');
		feed('a Claude Code state under Codex', 'state=blocked:app=claude-code:kind=permission', 'codex', 'node');
		feed('codex waits', 'state=blocked:app=codex', 'codex', 'node');
		feed('codex exits', 'state=clear', 'codex', 'node');
		const codexApp = tracker.gate.app;
		// Claude Code over ssh asks first; a Codex state there is not taken until Claude Code clears
		feed('claude query over ssh', '?', 'ssh dev-box', 'ssh');
		feed('a Codex state under Claude Code', 'state=working:app=codex', 'ssh dev-box', 'ssh');
		feed('claude working', 'state=working:app=claude-code', 'ssh dev-box', 'ssh');
		feed('claude clear', 'state=clear', 'ssh dev-box', 'ssh');
		feed('codex over ssh', 'state=working:app=codex', 'ssh dev-box', 'ssh');
		// The shell is back in front: the gate closes, as for Claude Code
		const closed = tracker.foregroundChanged('zsh', true);
		assert.deepStrictEqual({ passed, codexApp, closed, appAfterClose: tracker.gate.app }, {
			passed: [
				'cat of a Codex state: dropped',
				'codex starts: opened, passed',
				'codex idle: passed',
				'a Claude Code state under Codex: dropped',
				'codex waits: passed',
				'codex exits: passed',
				'claude query over ssh: answered',
				'a Codex state under Claude Code: dropped',
				'claude working: passed',
				'claude clear: passed',
				'codex over ssh: opened, passed',
			],
			codexApp: 'codex',
			closed: 'clear',
			appAfterClose: 'codex',
		});
	});

	test('receive opens the Codex gate before it checks the gate, and marks the clear that ends a Codex run', () => {
		let now = 1_000_000;
		const tracker = new ParadisProgramStatusTracker(new ParadisProgramStatusGate(() => now));
		const receipts: unknown[] = [];
		const feed = (sequence: string, commandLine: string | undefined, processTitle: string | undefined) => {
			const parsed = paradisParseProgramStatus(sequence);
			if (parsed !== undefined && parsed !== 'query') {
				receipts.push(tracker.receive(parsed, commandLine, processTitle));
			}
			now += 300;
		};
		// What Codex 0.163.0 wrote: the start blip, a turn, then /exit
		feed('state=working:app=codex', 'codex resume 019f-thread', 'node');
		feed('state=idle:app=codex', 'codex resume 019f-thread', 'node');
		feed('state=working:app=codex', 'codex resume 019f-thread', 'node');
		feed('state=clear', 'codex resume 019f-thread', 'node');
		// After the clear the gate is closed: a stray clear is not passed, the next Codex state reopens it
		feed('state=clear', 'codex resume 019f-thread', 'node');
		feed('state=working:app=codex', 'codex', 'node');
		// Claude Code's clear is passed without the Codex mark
		tracker.query('claude', '2.1.295');
		feed('state=clear', 'claude', '2.1.295');
		assert.deepStrictEqual(receipts, [
			{ reopened: true, wasOpen: true, send: { state: 'working', app: 'codex' } },
			{ reopened: false, wasOpen: true, send: { state: 'idle', app: 'codex' } },
			{ reopened: false, wasOpen: true, send: { state: 'working', app: 'codex' } },
			{ reopened: false, wasOpen: true, send: { state: 'clear', app: 'codex' } },
			{ reopened: false, wasOpen: false, send: undefined },
			{ reopened: true, wasOpen: true, send: { state: 'working', app: 'codex' } },
			{ reopened: false, wasOpen: true, send: { state: 'clear' } },
		]);
	});

	test('reads the sequences Antigravity CLI 1.5.6 wrote in a PTY after the query was answered', () => {
		// Measured on agy 1.5.6 (2026-11-12, msg is base64 and not read). Without an answer to the query agy writes nothing.
		const inputs = {
			query: '?',
			idle: 'state=idle:app=antigravity',
			working: 'state=working:app=antigravity',
			permission: 'state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBSdW5Db21tYW5kOiBscyAtYQ==',
			question: 'state=blocked:kind=question:app=antigravity:msg=RG8geW91IHByZWZlciByZWQgb3IgYmx1ZT8=',
			done: 'state=done:app=antigravity:msg=UmVk',
		};
		assert.deepStrictEqual({
			parsed: Object.fromEntries(Object.entries(inputs).map(([name, data]) => [name, paradisParseProgramStatus(data)])),
			overIpc: paradisCopyProgramStatus({ state: 'blocked', kind: 'permission', app: 'antigravity' }),
		}, {
			parsed: {
				query: 'query',
				idle: { state: 'idle', app: 'antigravity' },
				working: { state: 'working', app: 'antigravity' },
				permission: { state: 'blocked', kind: 'permission', app: 'antigravity' },
				question: { state: 'blocked', kind: 'question', app: 'antigravity' },
				done: { state: 'done', app: 'antigravity' },
			},
			overIpc: { state: 'blocked', kind: 'permission', app: 'antigravity' },
		});
	});

	test('the Antigravity CLI state is used next to its hooks: waits, their release, and the ends that send no Stop hook', () => {
		const statuses: (ParadisAgentStatus | undefined)[] = [undefined, 'working', 'permission', 'question', 'review'];
		const table: Record<string, (ParadisAgentStatus | 'idle' | undefined)[]> = {};
		for (const [label, state, kind] of [
			['blocked permission', 'blocked', 'permission'],
			['blocked question', 'blocked', 'question'],
			['working', 'working', undefined],
			['done', 'done', undefined],
			['idle', 'idle', undefined],
			['clear', 'clear', undefined],
		] as const) {
			table[label] = statuses.map(previous => paradisAntigravityProgramStatusTransition(previous, state, kind));
		}
		// Columns: no state, working, permission, question, review
		assert.deepStrictEqual(table, {
			'blocked permission': ['permission', 'permission', undefined, 'permission', 'permission'],
			'blocked question': ['question', 'question', 'question', undefined, 'question'],
			// After an answer agy writes working again
			'working': ['working', undefined, 'working', 'working', 'working'],
			// A second done after the Stop hook changes nothing
			'done': [undefined, 'review', 'review', 'review', undefined],
			// Denied a permission or pressed Esc: no Stop hook comes, only idle. The idle after done (next key) keeps the review
			'idle': [undefined, 'idle', 'idle', 'idle', undefined],
			'clear': [undefined, 'idle', 'idle', 'idle', undefined],
		});
	});

	test('answers the Antigravity CLI query only while agy runs in front, and keeps its states apart from Claude Code\'s', () => {
		let now = 1_000_000;
		const tracker = new ParadisProgramStatusTracker(new ParadisProgramStatusGate(() => now));
		const passed: string[] = [];
		const feed = (label: string, sequence: string, commandLine: string | undefined, processTitle: string | undefined) => {
			const parsed = paradisParseProgramStatus(sequence);
			if (parsed === 'query') {
				passed.push(`${label}: ${tracker.query(commandLine, processTitle) ? 'answered' : 'not answered'}`);
			} else if (parsed !== undefined) {
				const receipt = tracker.receive(parsed, commandLine, processTitle);
				passed.push(`${label}: ${receipt.send !== undefined ? JSON.stringify(receipt.send) : 'dropped'}`);
			}
			now += 300;
		};
		feed('cat of an agy query', '?', 'cat log.txt', 'cat');
		feed('agy asks', '?', undefined, 'agy');
		feed('agy idle', 'state=idle:app=antigravity', undefined, 'agy');
		feed('a Claude Code state under agy', 'state=blocked:app=claude-code:kind=permission', undefined, 'agy');
		feed('agy waits', 'state=blocked:kind=permission:app=antigravity', undefined, 'agy');
		// Without shell integration the gate stays open while agy is in front
		const stays = tracker.foregroundChanged('agy', false);
		// The shell is back: the clear that ends the run is marked as agy's
		const closed = tracker.foregroundChanged('zsh', true);
		// Over ssh the far side may be agy or Claude Code: the first state decides
		feed('query over ssh', '?', 'ssh dev-box', 'ssh');
		feed('agy over ssh', 'state=working:app=antigravity', 'ssh dev-box', 'ssh');
		feed('a Codex state over ssh', 'state=working:app=codex', 'ssh dev-box', 'ssh');
		assert.deepStrictEqual({ passed, stays, closed, app: tracker.gate.app, foreground: paradisProgramStatusForeground(undefined, 'agy') }, {
			passed: [
				'cat of an agy query: not answered',
				'agy asks: answered',
				'agy idle: {"state":"idle","app":"antigravity"}',
				'a Claude Code state under agy: dropped',
				'agy waits: {"state":"blocked","kind":"permission","app":"antigravity"}',
				'query over ssh: answered',
				'agy over ssh: {"state":"working","app":"antigravity"}',
				'a Codex state over ssh: dropped',
			],
			stays: undefined,
			closed: 'clear',
			app: 'antigravity',
			foreground: 'antigravity',
		});
	});

	test('reads the sequences OpenCode 2.5.1 wrote without an answer to its query, and drops its per-session rows', () => {
		// Measured on OpenCode 2.5.1 (2026-12-14, a PTY and a stand-in API). title and msg are base64 and not read
		const inputs = {
			query: '?',
			idle: 'state=idle:app=opencode',
			working: 'state=working:app=opencode:title=R3JlZXRpbmc=',
			session: 'state=working:id=ses_d8b8a4be2ffeCwh3dG3rwCFODu:app=opencode:title=R3JlZXRpbmc=',
			permission: 'state=blocked:kind=permission:app=opencode:title=TU9DS0RPTkUgSA==:msg=UGVybWlzc2lvbiBuZWVkcyBpbnB1dA==',
			sessionClear: 'state=clear:id=ses_d8b8a4be2ffeCwh3dG3rwCFODu',
		};
		assert.deepStrictEqual({
			parsed: Object.fromEntries(Object.entries(inputs).map(([name, data]) => [name, paradisParseProgramStatus(data)])),
			overIpc: paradisCopyProgramStatus({ state: 'idle', app: 'opencode' }),
		}, {
			parsed: {
				query: 'query',
				idle: { state: 'idle', app: 'opencode' },
				working: { state: 'working', app: 'opencode' },
				session: undefined,
				permission: { state: 'blocked', kind: 'permission', app: 'opencode' },
				sessionClear: undefined,
			},
			overIpc: { state: 'idle', app: 'opencode' },
		});
	});

	test('the OpenCode state only helps: its waits, the work after them, and an idle that is not counted as done', () => {
		const statuses: (ParadisAgentStatus | undefined)[] = [undefined, 'working', 'permission', 'question', 'review'];
		const table: Record<string, (ParadisAgentStatus | 'idle' | undefined)[]> = {};
		for (const [label, state, kind] of [
			['blocked permission', 'blocked', 'permission'],
			['blocked question', 'blocked', 'question'],
			['working', 'working', undefined],
			['idle', 'idle', undefined],
			['clear', 'clear', undefined],
			['done', 'done', undefined],
			['error', 'error', undefined],
		] as const) {
			table[label] = statuses.map(previous => paradisOpenCodeProgramStatusTransition(previous, state, kind));
		}
		// Columns: no state, working, permission, question, review
		assert.deepStrictEqual(table, {
			'blocked permission': ['permission', 'permission', undefined, 'permission', 'permission'],
			'blocked question': ['question', 'question', 'question', undefined, 'question'],
			'working': ['working', undefined, 'working', 'working', 'working'],
			// 2.5.1 writes idle both after a finished turn and after Esc or a denied permission: not a green done
			'idle': [undefined, 'idle', 'idle', 'idle', undefined],
			'clear': [undefined, 'idle', 'idle', 'idle', undefined],
			'done': [undefined, 'review', 'review', 'review', undefined],
			'error': [undefined, 'review', 'review', 'review', undefined],
		});
	});

	test('an OpenCode state opens the gate without a query only while OpenCode, or a command whose far side cannot be seen, runs in front', () => {
		let now = 1_000_000;
		const tracker = new ParadisProgramStatusTracker(new ParadisProgramStatusGate(() => now));
		const passed: string[] = [];
		const feed = (label: string, sequence: string, commandLine: string | undefined, processTitle: string | undefined) => {
			const parsed = paradisParseProgramStatus(sequence);
			if (parsed === 'query') {
				passed.push(`${label}: ${tracker.query(commandLine, processTitle) ? 'answered' : 'not answered'}`);
			} else if (parsed !== undefined) {
				const receipt = tracker.receive(parsed, commandLine, processTitle);
				passed.push(`${label}: ${receipt.send !== undefined ? JSON.stringify(receipt.send) : 'dropped'}${receipt.reopened ? ' (opened)' : ''}`);
			}
			now += 300;
		};
		feed('cat of an OpenCode state', 'state=blocked:kind=permission:app=opencode', 'cat log.txt', 'cat');
		feed('OpenCode idle without a query', 'state=idle:app=opencode', undefined, 'opencode');
		feed('a Claude Code state under OpenCode', 'state=working:app=claude-code', undefined, 'opencode');
		feed('OpenCode works', 'state=working:app=opencode', undefined, 'opencode');
		feed('the same state with a new title', 'state=working:app=opencode', undefined, 'opencode');
		feed('OpenCode ends', 'state=clear', undefined, 'opencode');
		feed('OpenCode asks', '?', 'opencode', 'opencode');
		feed('OpenCode idle after the answer', 'state=idle:app=opencode', 'opencode', 'opencode');
		const closed = tracker.foregroundChanged('zsh', true);
		feed('OpenCode over ssh', 'state=working:app=opencode', 'ssh dev-box', 'ssh');
		// Over ssh, Claude Code started later on the far side is followed too (the gate does not stay OpenCode's for 12 hours)
		feed('Claude Code over the same ssh', 'state=working:app=claude-code', 'ssh dev-box', 'ssh');
		assert.deepStrictEqual({
			passed,
			closed,
			foreground: [paradisProgramStatusForeground('opencode --continue', undefined), paradisProgramStatusForeground(undefined, 'opencode.exe')],
			unqueried: [paradisOpenCodeProgramStatusForeground(undefined, 'opencode'), paradisOpenCodeProgramStatusForeground(undefined, 'ssh'), paradisOpenCodeProgramStatusForeground('cat x', 'cat')],
		}, {
			passed: [
				'cat of an OpenCode state: dropped',
				'OpenCode idle without a query: {"state":"idle","app":"opencode"} (opened)',
				'a Claude Code state under OpenCode: dropped',
				'OpenCode works: {"state":"working","app":"opencode"}',
				'the same state with a new title: dropped',
				'OpenCode ends: {"state":"clear","app":"opencode"}',
				'OpenCode asks: answered',
				'OpenCode idle after the answer: {"state":"idle","app":"opencode"}',
				'OpenCode over ssh: {"state":"working","app":"opencode"} (opened)',
				'Claude Code over the same ssh: {"state":"working"}',
			],
			closed: 'clear',
			foreground: ['opencode', 'opencode'],
			unqueried: [true, true, false],
		});
	});
});
