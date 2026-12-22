/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	PARADIS_AGENT_IDE_ACTIONS_DISABLED_MESSAGE,
	PARADIS_AGENT_IDE_ACTION_TOOLS,
	PARADIS_AGENT_IDE_MAX_WAIT_SECONDS,
	PARADIS_AGENT_IDE_TOOLS,
	ParadisAgentStopWatcher,
	paradisAgentIdeActionScope,
	paradisAgentIdeActionsAllowed,
	paradisAgentIdeFolderUri,
	paradisAgentIdeKeySequence,
	paradisAgentIdeAgentMessageBody,
	paradisAgentIdeMarkAgentInput,
	paradisAgentIdeMessagePrefix,
	paradisAgentIdeScreenShowsPrompt,
	paradisAgentIdeSanitizeInput,
	paradisAgentIdeSpacePath,
	paradisAgentIdeStatusLabel,
	paradisAgentIdeTailLines,
	paradisAgentIdeUntrustedTitle,
	paradisParseAgentIdeCall,
} from '../../common/paradisAgentIde.js';
import { PARADIS_AGENT_IDE_SKILL_CONTENT, paradisAgentIdeGuide } from '../../common/paradisAgentIdeGuide.js';
import { paradisAgentChoiceMenu } from '../../common/paradisAgentChoiceMenu.js';
import { paradisAgentStartupScreenState, paradisTrustDialogCursor } from '../../common/paradisAgentStartupScreen.js';

// codex-cli 0.158.0 / 0.160.0 の選択画面（Orca、MIT License、Copyright (c) 2026 Lovecast Inc. の
// src/main/runtime/__fixtures__ の録画を 120x40 で描いた画面の末尾）。キーの案内の行は、このソースを
// 表示した画面で判定が当たらないよう単語を連ねて組み立てる。
const words = (...parts: string[]) => parts.join(' ');
const MIDDLE_DOT = '\u00b7';
const CODEX_PLAN_MENU = [
	'\u2022 Proposed Plan',
	'  1. Append One line added. beneath the existing # scratch heading in notes.md, using this text as the default since',
	'     none was specified.',
	'  2. Check the diff confirms exactly one added line and no other changes.',
	'',
	'  Worked for 12s \u2022 1:45 AM',
	'',
	'  Implement this plan?',
	'',
	'\u203a 1. Yes, implement this plan          Switch to Default and start coding',
	'  2. Yes, clear context and implement  Start a fresh thread (current context: 2% used)',
	'  3. No, stay in Plan mode             Continue planning with the model',
	'',
	`  ${words('enter', 'select', MIDDLE_DOT, 'esc', 'back')}`,
	'',
].join('\n');
const CODEX_UPDATE_NOTICE = [
	'\u203a Ask Codex to do anything',
	'',
	'  Update available \u00b7 0.158.0 \u2192 0.159.0',
	'  Release notes: https://github.com/openai/codex/releases/latest',
	'',
	'\u203a 1. Update now (runs `npm install -g @openai/codex`)',
	'  2. Skip',
	'  3. Skip until next version',
	'',
	`  ${words('enter', 'continue', MIDDLE_DOT, 'esc', 'skip')}`,
].join('\n');
const CODEX_MODEL_NOTICE = [
	'  1. Unrelated numbered line in the scrollback',
	'  Meet GPT-6 Sol',
	'  Our latest Sol is more intelligent and more efficient so your usage limits go further.',
	'',
	'\u203a 1. Try new model',
	'  2. Use existing model',
	'',
	`  ${words('enter/esc', 'confirm', MIDDLE_DOT, 'ctrl+c', 'quit')}`,
].join('\n');
const CODEX_MODEL_RETIRED = [
	'  GPT-5.4 on Amazon Bedrock is no longer offered in Codex',
	'  Codex now uses GPT-6 Sol on Amazon Bedrock in place of GPT-5.4 on Amazon Bedrock.',
	'',
	`  ${words('enter/esc', 'continue', MIDDLE_DOT, 'ctrl+c', 'quit')}`,
].join('\n');
// codex-cli 0.161.0 のモデルの案内（codex-rs/tui/src/snapshots/codex_tui__model_migration__tests__model_migration_prompt.snap と
// ..._gpt5_family.snap）。Ctrl の表記は macOS が「⌃c」、Linux が「^c」（Windows は「ctrl+c」のまま）
const CODEX_0161_MODEL_PROMPT = (ctrlC: string) => [
	'  Codex just got an upgrade. Introducing',
	'  gpt-5.1-codex-max.',
	'',
	'  Upgrade to gpt-5.2-codex for the latest and greatest',
	'  agentic coding model.',
	'',
	'  You can continue using gpt-5.1-codex-mini if you prefer.',
	'',
	'\u203a 1. Try new model                                          ',
	'  2. Use existing model',
	'',
	`  ${words('enter/esc', 'confirm', MIDDLE_DOT, ctrlC, 'quit')}`,
].join('\n');
const CODEX_0161_MODEL_NOTICE = (ctrlC: string) => [
	'  Codex just got an upgrade. Introducing gpt-5.1.',
	'',
	`  ${words('enter/esc', 'continue', MIDDLE_DOT, ctrlC, 'quit')}`,
].join('\n');
const CODEX_HOOKS_REVIEW = [
	'  Hooks need review',
	'  8 hooks are new or changed.',
	'',
	'\u203a 1. Review hooks',
	'  2. Trust all and continue',
	'  3. Continue without trusting (hooks won\'t run)',
	'',
	`  ${words('enter', 'confirm', MIDDLE_DOT, 'esc', 'skip')}`,
].join('\n');

suite('paradisAgentIde (common)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('settings fall back to the safe side', () => {
		assert.deepStrictEqual(
			[paradisAgentIdeActionsAllowed(true), paradisAgentIdeActionsAllowed('true'), paradisAgentIdeActionsAllowed(undefined), paradisAgentIdeActionScope('window'), paradisAgentIdeActionScope('everything'), paradisAgentIdeActionScope(undefined)],
			[true, false, false, 'window', 'space', 'space'],
		);
	});

	test('action tools are annotated as destructive and the others as read-only', () => {
		const annotations = PARADIS_AGENT_IDE_TOOLS.map(tool => ({ name: tool.name, readOnly: (tool.annotations as { readOnlyHint: boolean }).readOnlyHint, destructive: (tool.annotations as { destructiveHint: boolean }).destructiveHint }));
		assert.deepStrictEqual({
			count: annotations.length,
			actionsDestructive: annotations.filter(tool => PARADIS_AGENT_IDE_ACTION_TOOLS.has(tool.name)).every(tool => tool.destructive && !tool.readOnly),
			othersReadOnly: annotations.filter(tool => !PARADIS_AGENT_IDE_ACTION_TOOLS.has(tool.name)).every(tool => tool.readOnly && !tool.destructive),
		}, { count: 18, actionsDestructive: true, othersReadOnly: true });
	});

	test('get_process_snapshot: a read-only window request, markdown by default', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('get_process_snapshot', {}),
			paradisParseAgentIdeCall('get_process_snapshot', { format: 'json' }),
			paradisParseAgentIdeCall('get_process_snapshot', { format: 'csv' }),
		], [
			{ kind: 'window', action: false, request: { op: 'getProcessSnapshot', format: 'markdown' } },
			{ kind: 'window', action: false, request: { op: 'getProcessSnapshot', format: 'json' } },
			{ kind: 'error', error: '"format" must be "markdown" or "json".' },
		]);
	});

	test('add_repository_space: arguments become a window request, and the name loses control characters', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('add_repository_space', { path: ' /work/tools ', name: 'Tools\u001b[31m', section: 'sec-1' }),
			paradisParseAgentIdeCall('add_repository_space', { path: '/work/tools' }),
			paradisParseAgentIdeCall('add_repository_space', {}),
			paradisParseAgentIdeCall('add_repository_space', { path: '/work/tools', section: 'none' }),
			paradisParseAgentIdeCall('add_repository_space', { path: 42 }),
		], [
			{ kind: 'window', action: true, request: { op: 'addRepositorySpace', path: '/work/tools', name: 'Tools [31m', section: 'sec-1' } },
			{ kind: 'window', action: true, request: { op: 'addRepositorySpace', path: '/work/tools' } },
			{ kind: 'error', error: '"path" is required.' },
			{ kind: 'error', error: '"section" must be the id of a section of repositories. Omit it to leave the space outside any section.' },
			{ kind: 'error', error: '"path" must be a string.' },
		]);
	});

	test('folder paths: absolute paths are normalized for the machine of the window, and list_spaces paths round-trip', () => {
		const local = URI.file('/Users/example');
		const remote = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/example' });
		const show = (value: URI | Error) => value instanceof Error ? `error: ${value.message}` : value.toString();
		const remoteFolder = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/srv/repo' });
		assert.deepStrictEqual({
			local: show(paradisAgentIdeFolderUri('/work/tools/../tools/', local, false)),
			localPath: paradisAgentIdeSpacePath(URI.file('/work/tools')),
			localRoundTrip: show(paradisAgentIdeFolderUri(paradisAgentIdeSpacePath(URI.file('/work/tools')), local, false)),
			remote: show(paradisAgentIdeFolderUri('/srv/repo/', remote, false)),
			remotePath: paradisAgentIdeSpacePath(remoteFolder),
			remoteRoundTrip: show(paradisAgentIdeFolderUri(paradisAgentIdeSpacePath(remoteFolder), remote, false)),
			remoteWindowsHost: show(paradisAgentIdeFolderUri('C:\\work\\repo', remote, true)),
			relative: show(paradisAgentIdeFolderUri('work/tools', local, false)),
			home: show(paradisAgentIdeFolderUri('~/tools', local, false)),
			otherMachine: show(paradisAgentIdeFolderUri('file:///work/tools', remote, false)),
			queryDropped: show(paradisAgentIdeFolderUri('file:///work/tools/?x=1#y', local, false)),
			authorityFromHome: show(paradisAgentIdeFolderUri('vscode-remote://SSH-REMOTE+box/srv/repo', remote, false)),
			root: show(paradisAgentIdeFolderUri('/', local, false)),
			homeFolder: show(paradisAgentIdeFolderUri('/Users/example/', local, false)),
		}, {
			local: 'file:///work/tools',
			localPath: '/work/tools',
			localRoundTrip: 'file:///work/tools',
			remote: 'vscode-remote://ssh-remote%2Bbox/srv/repo',
			remotePath: 'vscode-remote://ssh-remote%2Bbox/srv/repo',
			remoteRoundTrip: 'vscode-remote://ssh-remote%2Bbox/srv/repo',
			remoteWindowsHost: 'vscode-remote://ssh-remote%2Bbox/c%3A/work/repo',
			relative: 'error: "work/tools" is not an absolute path. Pass the absolute path of the folder (no "~" or relative paths).',
			home: 'error: "~/tools" is not an absolute path. Pass the absolute path of the folder (no "~" or relative paths).',
			otherMachine: 'error: "file:///work/tools" is not on the machine of this Para Code window (ssh-remote+box). Pass a path on that machine.',
			queryDropped: 'file:///work/tools',
			authorityFromHome: 'vscode-remote://ssh-remote%2Bbox/srv/repo',
			root: 'error: "/" is the root of the file system or the home folder. Registering it would trust every folder under it; pass the folder of one repository.',
			homeFolder: 'error: "/Users/example/" is the root of the file system or the home folder. Registering it would trust every folder under it; pass the folder of one repository.',
		});
	});

	test('section tools: arguments become window requests, and only the menu colors are accepted', () => {
		const colors = 'red, orange, yellow, lime, green, teal, cyan, blue, indigo, purple, pink, slate';
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('create_space_section', { name: '  Work  ', color: 'blue' }),
			paradisParseAgentIdeCall('create_space_section', { name: 'Review', repository: 'repo-1' }),
			paradisParseAgentIdeCall('create_space_section', { name: '   ' }),
			paradisParseAgentIdeCall('create_space_section', { name: 'x'.repeat(201) }),
			paradisParseAgentIdeCall('create_space_section', { name: 'Work', color: '#ff0000' }),
			paradisParseAgentIdeCall('create_space_section', { name: 'Work', color: 'none' }),
			paradisParseAgentIdeCall('create_space_section', { name: 'Review', color: 'red', repository: 'repo-1' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1', name: 'Job', color: 'none', collapsed: true, after: 's2' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1', name: ' ' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1', color: 'magenta' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1', collapsed: 'yes' }),
			paradisParseAgentIdeCall('update_space_section', { section: 's1', before: 's2', after: 's3' }),
			paradisParseAgentIdeCall('remove_space_section', {}),
			paradisParseAgentIdeCall('remove_space_section', { section: 's1' }),
			paradisParseAgentIdeCall('move_space_to_section', { space: 'repo-1', section: 'none' }),
			paradisParseAgentIdeCall('move_space_to_section', { space: 'repo-1', before: 'repo-2' }),
			paradisParseAgentIdeCall('move_space_to_section', { space: 'repo-1' }),
		], [
			{ kind: 'window', action: true, request: { op: 'createSection', name: 'Work', color: 'blue' } },
			{ kind: 'window', action: true, request: { op: 'createSection', name: 'Review', repository: 'repo-1' } },
			{ kind: 'error', error: '"name" is required.' },
			{ kind: 'error', error: '"name" is too long (limit: 200 characters, got: 201).' },
			{ kind: 'error', error: `"color" must be one of ${colors}.` },
			{ kind: 'error', error: `"color" must be one of ${colors}.` },
			{ kind: 'error', error: 'Sections inside a repository have no color. Omit "color", or omit "repository" to create a section of repositories.' },
			{ kind: 'window', action: true, request: { op: 'updateSection', section: 's1', name: 'Job', color: 'none', collapsed: true, after: 's2' } },
			{ kind: 'error', error: 'Nothing to change: pass at least one of "name", "color", "collapsed", "before", "after".' },
			{ kind: 'error', error: '"name" must not be empty.' },
			{ kind: 'error', error: `"color" must be one of ${colors}, none.` },
			{ kind: 'error', error: '"collapsed" must be a boolean.' },
			{ kind: 'error', error: '"before" and "after" cannot be combined.' },
			{ kind: 'error', error: '"section" is required.' },
			{ kind: 'window', action: true, request: { op: 'removeSection', section: 's1' } },
			{ kind: 'window', action: true, request: { op: 'moveSpaceToSection', space: 'repo-1', section: 'none' } },
			{ kind: 'window', action: true, request: { op: 'moveSpaceToSection', space: 'repo-1', before: 'repo-2' } },
			{ kind: 'error', error: 'Pass "section" (a section id, or "none" to take the space out of its section), or "before" / "after" to place it next to another space.' },
		]);
	});

	test('remove_space: force and delete_branch are optional booleans', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('remove_space', { space: 'worktree:x' }),
			paradisParseAgentIdeCall('remove_space', { space: 'worktree:x', force: true, delete_branch: true }),
			paradisParseAgentIdeCall('remove_space', { space: 'worktree:x', force: false, delete_branch: false }),
			paradisParseAgentIdeCall('remove_space', { space: 'worktree:x', force: 'yes' }),
			paradisParseAgentIdeCall('remove_space', { space: 'worktree:x', delete_branch: 1 }),
			paradisParseAgentIdeCall('remove_space', {}),
		], [
			{ kind: 'window', action: true, request: { op: 'removeSpace', space: 'worktree:x' } },
			{ kind: 'window', action: true, request: { op: 'removeSpace', space: 'worktree:x', force: true, deleteBranch: true } },
			{ kind: 'window', action: true, request: { op: 'removeSpace', space: 'worktree:x' } },
			{ kind: 'error', error: '"force" must be a boolean.' },
			{ kind: 'error', error: '"delete_branch" must be a boolean.' },
			{ kind: 'error', error: '"space" is required.' },
		]);
	});

	test('create_space: location is passed on as given', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('create_space', { prompt: 'x', location: ' /Users/example/wt ' }),
			paradisParseAgentIdeCall('create_space', { prompt: 'x', location: 3 }),
		], [
			{ kind: 'window', action: true, request: { op: 'createSpace', prompt: 'x', location: '/Users/example/wt', runSetup: false } },
			{ kind: 'error', error: '"location" must be a string.' },
		]);
	});

	test('send_terminal_input requires an explicit press_enter', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('send_terminal_input', { terminal: 't_1', text: 'hi' }),
			paradisParseAgentIdeCall('send_terminal_input', { terminal: 't_1', text: 'hi', press_enter: 'yes' }),
			paradisParseAgentIdeCall('send_terminal_input', { terminal: 't_1', text: 'hi', press_enter: true }),
		].map(result => result.kind === 'error' ? 'error' : result), [
			'error',
			'error',
			{ kind: 'input', terminal: 't_1', text: 'hi', pressEnter: true },
		]);
	});

	test('control characters are removed from sent text but newlines stay', () => {
		assert.deepStrictEqual(
			paradisAgentIdeSanitizeInput('a\x1b[201~b\r\nc\td\x07\u009b'),
			'a[201~b\nc    d',
		);
	});

	test('wait arguments are validated and clamped', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('wait_for_terminal', { terminal: 't_1', until: 'agent_stopped', timeout_seconds: 9999 }),
			paradisParseAgentIdeCall('wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }),
			paradisParseAgentIdeCall('wait_for_terminal', { terminal: 't_1', until: 'agent_stopped', timeout_seconds: 9999 }, { fromSubagent: true }),
			paradisParseAgentIdeCall('wait_for_terminal', { terminal: 't_1', until: 'text' }).kind,
			paradisParseAgentIdeCall('wait_for_terminal', { terminal: 't_1', until: 'done' }).kind,
		], [
			{ kind: 'wait', terminal: 't_1', until: 'agent_stopped', timeoutSeconds: PARADIS_AGENT_IDE_MAX_WAIT_SECONDS },
			{ kind: 'wait', terminal: 't_1', until: 'agent_stopped', timeoutSeconds: 50 },
			{ kind: 'wait', terminal: 't_1', until: 'agent_stopped', timeoutSeconds: 250 },
			'error',
			'error',
		]);
	});

	test('reading defaults to the visible screen; create_space does not run setup unless asked; no permission ids', () => {
		const launch = paradisParseAgentIdeCall('launch_agent', { agent: 'claude', permission: 'skipAll' });
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('list_terminals', {}),
			paradisParseAgentIdeCall('read_terminal', { terminal: 't_1' }),
			paradisParseAgentIdeCall('read_terminal', { terminal: 't_1', scrollback_lines: 9999 }),
			paradisParseAgentIdeCall('create_space', { prompt: 'x' }),
			paradisParseAgentIdeCall('create_space', { existing_branch: 'feature/x' }),
			paradisParseAgentIdeCall('create_space', { existing_branch: 'feature/x', base_branch: 'main' }).kind,
			launch.kind === 'window' && Object.keys(launch.request).some(key => key.startsWith('permission')),
		], [
			{ kind: 'window', action: false, request: { op: 'listTerminals' } },
			{ kind: 'window', action: false, request: { op: 'readTerminal', terminal: 't_1', scrollbackLines: 0 } },
			{ kind: 'window', action: false, request: { op: 'readTerminal', terminal: 't_1', scrollbackLines: 500 } },
			{ kind: 'window', action: true, request: { op: 'createSpace', prompt: 'x', runSetup: false } },
			{ kind: 'window', action: true, request: { op: 'createSpace', existingBranch: 'feature/x', runSetup: false } },
			'error',
			false,
		]);
	});

	test('launch_agent passes close_when_done only when given, and refuses a non-boolean', () => {
		assert.deepStrictEqual([
			paradisParseAgentIdeCall('launch_agent', { agent: 'claude' }),
			paradisParseAgentIdeCall('launch_agent', { agent: 'claude', close_when_done: true }),
			paradisParseAgentIdeCall('launch_agent', { agent: 'claude', close_when_done: false }),
			paradisParseAgentIdeCall('launch_agent', { agent: 'claude', close_when_done: 'yes' }).kind,
		], [
			{ kind: 'window', action: true, request: { op: 'launchAgent', agent: 'claude' } },
			{ kind: 'window', action: true, request: { op: 'launchAgent', agent: 'claude', closeWhenDone: true } },
			{ kind: 'window', action: true, request: { op: 'launchAgent', agent: 'claude', closeWhenDone: false } },
			'error',
		]);
	});

	test('stop watcher: waits for the start, then for the end, and never calls silence "stopped"', () => {
		const watcher = new ParadisAgentStopWatcher(1000);
		const idleWatcher = new ParadisAgentStopWatcher(1000);
		const launchedWatcher = new ParadisAgentStopWatcher(1000, 90_000);
		assert.deepStrictEqual({
			busy: [watcher.observe('finished', 500, 1500), watcher.observe('working', 1600, 2000), watcher.observe('finished', 2500, 2600)],
			idle: [idleWatcher.observe('idle', undefined, 3000), idleWatcher.observe('idle', undefined, 6000)],
			launched: launchedWatcher.observe('idle', undefined, 30_000),
			needsHuman: new ParadisAgentStopWatcher(1000).observe('asking_question', 500, 1000),
			needsChoice: new ParadisAgentStopWatcher(1000).observe('waiting_for_choice', 1500, 2000),
		}, { busy: ['waiting', 'waiting', 'stopped'], idle: ['waiting', 'no_agent_status'], launched: 'waiting', needsHuman: 'needs_input', needsChoice: 'needs_choice' });
	});

	test('stop watcher: an agent launched without a prompt is ready once its input box shows', () => {
		const idleLaunch = new ParadisAgentStopWatcher(1000, 90_000, true);
		const promptedLaunch = new ParadisAgentStopWatcher(1000, 90_000);
		assert.deepStrictEqual({
			idle: [idleLaunch.observe('idle', undefined, 2000), idleLaunch.observe('idle', undefined, 3000, 'ready')],
			prompted: promptedLaunch.observe('idle', undefined, 3000, 'ready'),
			trust: new ParadisAgentStopWatcher(1000, 90_000, true).observe('waiting_for_permission', undefined, 2000, 'trust_dialog'),
		}, { idle: ['waiting', 'ready'], prompted: 'waiting', trust: 'needs_input' });
	});

	test('startup screen: the trust dialogs and empty input boxes of the installed CLIs, and nothing else', () => {
		// 選択肢の文言はこのソースを表示した画面で判定が当たらないよう、単語を連ねて組み立てる（words は上の共通のもの）
		const rule = '\u2500'.repeat(40);
		const claudeYes = words('Yes,', 'I', 'trust', 'this', 'folder');
		const claudeNo = words('No,', 'exit');
		const claudeHeader = '\u2502 Accessing workspace:\n\u2502 Quick safety check: Is this a project you created or one you\n\u2502 trust? (Like your own code)\n';
		const codexHeader = '> You are in /tmp/x\n  Do you trust the contents of this directory? Working with untrusted contents comes with higher risk.\n';
		const codex159Header = '  Folder access\n  /tmp/x\n\n  Trust this folder? Codex can read, edit, and run files here,\n  subject to your permission settings.\n';
		const screens = {
			// Claude Code 2.1.283（折り返しと枠線をまたぐ。番号無しで、断る側にカーソル）
			claudeTrust: `${claudeHeader}\u2502 \u276f ${claudeNo}\n\u2502   ${claudeYes}`,
			// カーソルを承諾側へ動かした後、番号付きの版
			claudeTrustMoved: `${claudeHeader}\u2502   1. ${claudeNo}\n\n\u2502 \u276f 2. ${claudeYes}`,
			// codex-cli 0.155.1
			codexTrust: `${codexHeader}\u203a 1. ${words('Yes,', 'continue')}\n  2. ${words('No,', 'quit')}`,
			// codex-cli 0.159.2（本文は折り返す。既定で開く側にカーソル）
			codex159Trust: `${codex159Header}\n\u203a 1. ${words('Trust', 'and', 'continue')}\n  2. Quit\n\n  enter continue \u00b7 esc quit`,
			codex159Restricted: `  Folder access\n  /tmp/x\n\n  Config, hooks, and exec policies from untrusted folders stay disabled.\n  Trusted project folders can still contribute settings.\n\n  1. ${words('Open', 'restricted')}\n\u203a 2. ${words('Back', 'to', 'Agent', 'Command', 'Center')}`,
			codex159ReadyUnderTrust: `${codex159Header}\n\u203a Ask Codex to do anything`,
			codex159MentionOnly: `${codex159Header}The dialog offers "${words('Trust', 'and', 'continue')}" and "Quit".`,
			claudeReady: '\u256d\u2500\u256e\n\u2502 \u276f \u2502\n\u2570\u2500\u256f\n  ? for shortcuts',
			// 2.1.283 を auto mode（既定）で起動した実機の画面の末尾（入力欄の下が権限モードの表示になる）
			claudeReadyAutoMode: `${rule}\n\u276f \n${rule}\n  \u23f5\u23f5 auto mode on (shift+tab to cycle) \u00b7 \u2190 for agents`,
			claudeReadyPlaceholder: `${rule}\n\u276f Try "fix lint errors"\n${rule}\n  \u23f8 plan mode on (shift+tab to cycle)`,
			// モードの表示だけで入力欄が見えない（作業中の出力が流れている等）なら当てない
			claudeModeOnly: '\u23fa Working on it\n  \u23f5\u23f5 auto mode on (shift+tab to cycle)',
			// 入力欄に文字が入っているなら当てない
			claudeModeTyped: `${rule}\n\u276f fix the bug\n${rule}\n  \u23f5\u23f5 accept edits on (shift+tab to cycle)`,
			// 信頼の確認の見出しが出ている間は、準備完了と言わない
			claudeModeUnderTrust: `${claudeHeader}${rule}\n\u276f \n${rule}\n  \u23f5\u23f5 auto mode on (shift+tab to cycle)`,
			codexReady: '\u203a Ask Codex to do anything\n\n  100% context left',
			// 0.160.0 の更新の案内は入力欄の案内の下に出る。案内が出ている間は準備完了と言わない
			codexUpdateNotice: CODEX_UPDATE_NOTICE,
			// 選択肢を選んだ後の行（カーソル付き）が入力欄より下にあるなら、入力欄が最後の入力欄ではない
			codexComposerNotLast: '\u203a Ask Codex to do anything\n\n\u203a 1. Something else',
			codexHooksReview: `\u203a Ask Codex to do anything\n${CODEX_HOOKS_REVIEW}`,
			// 見出しと選択肢の文言が画面にあっても、選択肢の形（隣り合う2行・カーソル）でなければ当てない
			mentionOnly: `${claudeHeader}The dialog offers "${claudeYes}" and "${claudeNo}".`,
			noCursor: `${claudeHeader}  ${claudeNo}\n  ${claudeYes}`,
			notAdjacent: `${claudeHeader}\u276f ${claudeNo}\nsomething else\n  ${claudeYes}`,
			headerMissing: `\u276f ${claudeNo}\n  ${claudeYes}`,
			codexQuestionOnly: codexHeader,
			// 画面の末尾 30 行より上にあるものは見ない
			scrolledAway: `? for shortcuts${'\n'.repeat(40)}$ `,
			empty: '',
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(screens).map(([name, screen]) => [name, paradisAgentStartupScreenState(screen) ?? null])), {
			claudeTrust: 'trust_dialog',
			claudeTrustMoved: 'trust_dialog',
			codexTrust: 'trust_dialog',
			codex159Trust: 'trust_dialog',
			codex159Restricted: 'trust_dialog',
			codex159ReadyUnderTrust: null,
			codex159MentionOnly: null,
			claudeReady: 'ready',
			claudeReadyAutoMode: 'ready',
			claudeReadyPlaceholder: 'ready',
			claudeModeOnly: null,
			claudeModeTyped: null,
			claudeModeUnderTrust: null,
			codexReady: 'ready',
			codexUpdateNotice: null,
			codexComposerNotLast: null,
			codexHooksReview: null,
			mentionOnly: null,
			noCursor: null,
			notAdjacent: null,
			headerMissing: null,
			codexQuestionOnly: null,
			scrolledAway: null,
			empty: null,
		});
		// 信頼する側を選ぶとき、カーソルがどちらにあり、承諾の行が上か下か（タスクボードが矢印の向きを決める）
		assert.deepStrictEqual({
			claudeTrust: paradisTrustDialogCursor(screens.claudeTrust),
			claudeTrustMoved: paradisTrustDialogCursor(screens.claudeTrustMoved),
			codex159Trust: paradisTrustDialogCursor(screens.codex159Trust),
			codex159Restricted: paradisTrustDialogCursor(screens.codex159Restricted),
			claudeReady: paradisTrustDialogCursor(screens.claudeReady),
		}, {
			claudeTrust: { on: 'deny', acceptIsAbove: false },
			claudeTrustMoved: { on: 'accept', acceptIsAbove: false },
			codex159Trust: { on: 'accept', acceptIsAbove: true },
			codex159Restricted: { on: 'deny', acceptIsAbove: true },
			claudeReady: undefined,
		});
	});

	test('startup screen: the Claude Code trust dialog of 2.1.346 and of 2.1.353 and later is read at any pane height, also when it sits at the top with blank rows below', () => {
		// 実画面（2026-12-22、分けた HOME で起動）。開いたばかりのペインでは確認が上に出て、下は空行のまま残る
		const choices = `\n \u276f ${words('No,', 'exit')}\n   ${words('Yes,', 'I', 'trust', 'this', 'folder')}\n\n enter to confirm \u00b7 esc to cancel`;
		const until352 = `\n${'\u2500'.repeat(100)}\n Accessing workspace:\n\n /tmp/work\n\n Quick safety check: Is this a project you created or one you trust? (Like your own code, a\n well-known open source project, or work from your team). If not, take a moment to review what's in\n this folder first.\n\n Claude Code'll be able to read, edit, and execute files here.\n\n Security guide\n${choices}`;
		const since353 = `\n${'\u2500'.repeat(100)}\n Trust this folder?\n\n /tmp/work\n\n Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions\n${choices}`;
		// 46 桁のペイン（パスが折り返して枠が付く）
		const narrow = `\n${'\u2500'.repeat(46)}\n Trust this folder?\n\n \u2502 /tmp/a-long-folder-name-that-wraps-in-a-na\n \u2502 rrow-pane\n\n Files here can run code without asking.\n Learn more\n${choices}`;
		const padded = (screen: string, rows: number) => screen + '\n'.repeat(rows - screen.split('\n').length);
		const read = (screen: string) => [34, 40, 50, 60].map(rows => [paradisAgentStartupScreenState(padded(screen, rows)), paradisTrustDialogCursor(padded(screen, rows))]);
		const expected = [34, 40, 50, 60].map(() => ['trust_dialog', { on: 'deny', acceptIsAbove: false }]);
		assert.deepStrictEqual({ until352: read(until352), since353: read(since353), narrow: read(narrow) }, { until352: expected, since353: expected, narrow: expected });
		// 会話の本文に同じ画面が残っていても、下に入力欄があれば信頼の確認ではなく、入力を待っている
		const rule = '\u2500'.repeat(100);
		const composer = `\n${rule}\n\u276f \n${rule}\n  \u23f5\u23f5 auto mode on (shift+tab to cycle)`;
		assert.deepStrictEqual([since353 + composer, `\u23fa The heading is "Trust this folder?" now.${composer}`].map(screen => paradisAgentStartupScreenState(padded(screen, 50))), ['ready', 'ready']);
	});

	test('choice menus: Codex menus that own the keyboard are read with their options, only while the key row ends the screen', () => {
		const answered = CODEX_PLAN_MENU.replace(/\n\s*enter select.*$/s, '\n\u203a Ask Codex to do anything\n\n  ? for shortcuts');
		const mentioned = `${CODEX_PLAN_MENU}\n\u203a Ask Codex to do anything`;
		assert.deepStrictEqual({
			plan: paradisAgentChoiceMenu(CODEX_PLAN_MENU),
			update: paradisAgentChoiceMenu(CODEX_UPDATE_NOTICE),
			model: paradisAgentChoiceMenu(CODEX_MODEL_NOTICE),
			retired: paradisAgentChoiceMenu(CODEX_MODEL_RETIRED)?.options,
			hooks: paradisAgentChoiceMenu(CODEX_HOOKS_REVIEW)?.kind,
			answered: paradisAgentChoiceMenu(answered) ?? null,
			mentioned: paradisAgentChoiceMenu(mentioned) ?? null,
			// Claude Code の確認画面は従来どおり PROMPT_PATTERNS で見る（選択画面としては読まない）
			claude: paradisAgentChoiceMenu('Do you want to proceed?\n\u276f 1. Yes\n  2. No\n\nEsc to cancel') ?? null,
			blocksEnter: [CODEX_PLAN_MENU, CODEX_UPDATE_NOTICE, CODEX_MODEL_RETIRED, answered].map(screen => paradisAgentIdeScreenShowsPrompt(screen)),
		}, {
			plan: {
				kind: 'plan_implement',
				title: 'Implement this plan?',
				options: ['Yes, implement this plan - Switch to Default and start coding', 'Yes, clear context and implement - Start a fresh thread (current context: 2% used)', 'No, stay in Plan mode - Continue planning with the model'],
				selected: 0,
				enterWould: 'Enter would pick the highlighted choice, by default "Yes, implement this plan", and Codex would leave Plan mode and start changing files',
			},
			update: {
				kind: 'update',
				title: 'Update available \u00b7 0.158.0 \u2192 0.159.0',
				options: ['Update now (runs `npm install -g @openai/codex`)', 'Skip', 'Skip until next version'],
				selected: 0,
				enterWould: 'Enter would pick the highlighted choice, by default "Update now", which installs a new Codex version and exits',
			},
			model: {
				kind: 'model_switch',
				options: ['Try new model', 'Use existing model'],
				selected: 0,
				enterWould: 'Enter would confirm the highlighted choice and switch the model Codex uses',
			},
			retired: [],
			hooks: 'hooks_review',
			answered: null,
			mentioned: null,
			claude: null,
			blocksEnter: [true, true, true, false],
		});
	});

	test('choice menus: the model switch notice is read whichever way Codex writes Ctrl (0.161.0 macOS / Linux, older and Windows)', () => {
		const labels = ['\u2303c', '^c', 'ctrl+c', 'CTRL+C'];
		assert.deepStrictEqual({
			prompt: labels.map(label => {
				const menu = paradisAgentChoiceMenu(CODEX_0161_MODEL_PROMPT(label));
				return menu && { kind: menu.kind, options: menu.options, selected: menu.selected };
			}),
			notice: labels.map(label => paradisAgentChoiceMenu(CODEX_0161_MODEL_NOTICE(label))?.kind),
			blocksEnter: labels.map(label => paradisAgentIdeScreenShowsPrompt(CODEX_0161_MODEL_PROMPT(label))),
			// Ctrl 以外の修飾キーや別のキーでは当てない
			others: ['\u2325c', '\u21e7c', '^x', 'c'].map(label => paradisAgentChoiceMenu(CODEX_0161_MODEL_NOTICE(label)) ?? null),
		}, {
			prompt: labels.map(() => ({ kind: 'model_switch', options: ['Try new model', 'Use existing model'], selected: 0 })),
			notice: labels.map(() => 'model_switch'),
			blocksEnter: labels.map(() => true),
			others: [null, null, null, null],
		});
	});

	test('prompt detection ignores the text that was just typed, across wrapping and box borders', () => {
		const screen = '\u256d\u2500\u2500\u2500\u256e\n\u2502 > Reply (y/n) \u2502\n\u2502 when done   \u2502\n\u2570\u2500\u2500\u2500\u256f';
		assert.deepStrictEqual([
			paradisAgentIdeScreenShowsPrompt(screen),
			paradisAgentIdeScreenShowsPrompt(screen, 'Reply (y/n) when done'),
			paradisAgentIdeScreenShowsPrompt(`${screen}\nDo you want to overwrite foo.ts?`, 'Reply (y/n) when done'),
		], [true, false, true]);
	});

	test('prompt detection sees the folder trust and the project MCP server prompts of Claude Code', () => {
		const trust = 'Accessing workspace:\n\n /repo\n\n Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).\n\n \u276f 1. Yes, I trust this folder\n   2. No, exit\n\n Enter to confirm \u00b7 Esc to cancel';
		const mcp = 'New MCP server found in this project: docs\n\n \u276f 1. Use this and all future MCP servers in this project\n   2. Use this MCP server\n   3. Continue without using this MCP server\n\n Enter to confirm \u00b7 Esc to cancel';
		const idle = '\u256d\u2500\u2500\u2500\u256e\n\u2502 > \u2502\n\u2570\u2500\u2500\u2500\u256f\n  ? for shortcuts';
		assert.deepStrictEqual([trust, mcp, idle].map(screen => paradisAgentIdeScreenShowsPrompt(screen)), [true, true, false]);
	});

	test('prompt detection does not depend on the key names in the footers of Claude Code (keybindings.json, 2.1.332)', () => {
		const question = 'Which fruit do you want?\n\n\u276f 1. Apple\n  2. Banana\n\nctrl+y to select \u00b7 Tab/Arrow keys to navigate \u00b7 Esc to cancel';
		const confirm = '  Switch model?\n\n  \u276f 1. Yes, switch to Sonnet 5.5\n    2. No, go back\n\n  ctrl+y to confirm \u00b7 ctrl+g to cancel';
		const idle = '\u256d\u2500\u2500\u2500\u256e\n\u2502 > \u2502\n\u2570\u2500\u2500\u2500\u256f\n  ? for shortcuts';
		const resume = '  Resume this conversation?\n\n  \u276f 1. Resume\n    2. Start a new conversation\n\n  Enter to confirm \u00b7 ctrl+g to resume';
		assert.deepStrictEqual([question, confirm, resume, idle].map(screen => paradisAgentIdeScreenShowsPrompt(screen)), [true, true, true, false]);
	});

	test('the agent marker setting: on unless explicitly false, and the body carries the marker only when on', () => {
		assert.deepStrictEqual({
			mark: [paradisAgentIdeMarkAgentInput(undefined), paradisAgentIdeMarkAgentInput(true), paradisAgentIdeMarkAgentInput('no'), paradisAgentIdeMarkAgentInput(false)],
			marked: paradisAgentIdeAgentMessageBody('ls', 't_abc', true) === `${paradisAgentIdeMessagePrefix('t_abc')}ls`,
			plain: paradisAgentIdeAgentMessageBody('ls', 't_abc', false),
		}, { mark: [true, true, true, false], marked: true, plain: 'ls' });
	});

	test('status labels, key sequences, tail lines, titles and the agent marker', () => {
		assert.deepStrictEqual({
			labels: [paradisAgentIdeStatusLabel('working'), paradisAgentIdeStatusLabel('permission'), paradisAgentIdeStatusLabel('question'), paradisAgentIdeStatusLabel('review'), paradisAgentIdeStatusLabel(undefined)],
			keys: [paradisAgentIdeKeySequence('up', false), paradisAgentIdeKeySequence('up', true), paradisAgentIdeKeySequence('ctrl_c', false)],
			tail: paradisAgentIdeTailLines(['a', 'b  ', 'c', '', '  '], 2),
			title: paradisAgentIdeUntrustedTitle(`x\x1b]0;evil\x07${'y'.repeat(100)}`).length,
			marker: paradisAgentIdeMessagePrefix('t_abc').includes('not typed by the user'),
		}, {
			labels: ['working', 'waiting_for_permission', 'asking_question', 'finished', 'idle'],
			keys: ['\x1b[A', '\x1bOA', '\x03'],
			tail: 'b\nc',
			title: 83,
			marker: true,
		});
	});

	test('guide and messages point at the real settings, and the skill points at the guide tool', () => {
		const guide = paradisAgentIdeGuide({ actionsEnabled: false, actionScope: 'space', readOtherSpaces: false, shellCommands: false });
		assert.deepStrictEqual({
			off: guide.includes('Actions are OFF') && guide.includes('paradis.agentIde.allowActions') && guide.includes('add_repository_space,'),
			findFolder: guide.includes('compare the folder with "path" in list_spaces') && guide.includes('call add_repository_space with its absolute path'),
			on: paradisAgentIdeGuide({ actionsEnabled: true, actionScope: 'window', readOtherSpaces: true, shellCommands: false }).includes('every terminal in this window'),
			message: PARADIS_AGENT_IDE_ACTIONS_DISABLED_MESSAGE.includes('paradis.agentIde.allowActions'),
			skill: PARADIS_AGENT_IDE_SKILL_CONTENT.startsWith('---\nname: para-code\n') && PARADIS_AGENT_IDE_SKILL_CONTENT.includes('read_para_code_guide'),
		}, { off: true, findFolder: true, on: true, message: true, skill: true });
	});
});
