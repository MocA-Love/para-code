/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisScreenShowsAgentPrompt, paradisScreenShowsClaudeSandboxAsk } from '../../browser/paradisAgentTuiInput.js';
import { ParadisSandboxAskSettle } from '../../browser/paradisSandboxAskSettle.js';

suite('ParadisSandboxAskSettle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// 2026-12-22 に分けた HOME の Claude Code で写した画面
	const RULE = '\u2500'.repeat(110);
	const composer = ['', RULE, '\u276f ', RULE, '  \u23f8 manual mode on \u00b7 ? for shortcuts'];
	const screen = (...ask: readonly string[]) => ['\u276f please fetch it', '', '  Ran 1 shell command \u00b7 1 failed', ...ask, '', '\u23fa The site is blocked.', '', '\u273b Cooked for 2s \u00b7 done 8:01 AM', ...composer].join('\n');
	const site = screen('  \u256d Allow example.com in the sandbox?', '  \u2570 ctrl+x y always \u00b7 ctrl+x o this session \u00b7 ctrl+x d deny \u00b7 https://code.claude.com/docs/en/sandboxing');
	const folder = screen('  \u256d Allow /private/tmp/secret in the sandbox? Sandboxed commands could then read it and change it', '  \u2570 ctrl+x y always \u00b7 ctrl+x o this session \u00b7 ctrl+x d deny \u00b7 https://code.claude.com/docs/en/sandboxing');
	const site352 = screen('  \u23bf  Blocked example.com \u00b7 Not on the network sandbox\'s allowlist \u00b7 https://code.claude.com/docs/en/sandboxing', '     ctrl+x y to always allow \u00b7 ctrl+x o to allow for this session');
	const site348 = ['\u23fa The site is blocked.', '', RULE, ' Network request outside of sandbox', ' Host: example.com', ' Do you want to allow this connection?', ' \u276f 1. Yes', '   2. Yes, and don\'t ask again for example.com', '   3. No, and tell Claude what to do differently', '', ' enter to confirm \u00b7 esc to cancel'].join('\n');
	const denied = screen('  \u23bf  Blocked example.com');
	const allowed = screen('  \u23bf  \u2714 Allowed for this session');
	const autoMode = [RULE, '  Auto mode can\'t check actions in this session', '', '  You can stay in auto mode and approve each action that needs the check yourself.', '', '  enter to stay in auto mode \u00b7 shift+tab to leave for accept edits mode and stop \u00b7 esc to cancel'].join('\n');

	test('reads the sandbox prompt of each Claude Code version, and holds text back only where the prompt takes the keyboard', () => {
		const screens = { site, folder, site352, site348, denied, allowed, autoMode };
		assert.deepStrictEqual(Object.fromEntries(Object.entries(screens).map(([name, text]) => [name, [paradisScreenShowsClaudeSandboxAsk(text), paradisScreenShowsAgentPrompt(text, 'claude')]])), {
			// 入力欄は使えるままなので、文は送れる
			site: [true, false],
			folder: [true, false],
			site352: [true, false],
			site348: [true, true],
			denied: [false, false],
			allowed: [false, false],
			autoMode: [false, true],
		});
	});

	test('settles a wait once, two checks after the prompt it saw left the screen', () => {
		const settle = new ParadisSandboxAskSettle();
		const step = (since: number, text: string | undefined) => settle.update([{ token: 'pane', since, screen: text }]).length;
		assert.deepStrictEqual({
			answered: [site, denied, denied, denied].map(text => step(1, text)),
			// 一度も見ていない確認（画面の上へ流れた）と、画面を読めない間は数えない
			neverSeen: [denied, denied, denied].map(text => step(2, text)),
			parked: [site, denied, undefined, denied, denied].map(text => step(3, text)),
			// 付け直された待ちは数え直す
			renewed: [step(4, site), step(4, denied), step(5, denied), step(5, denied)],
		}, {
			answered: [0, 0, 1, 0],
			neverSeen: [0, 0, 0],
			parked: [0, 0, 0, 0, 1],
			renewed: [0, 0, 0, 0],
		});
	});
});
