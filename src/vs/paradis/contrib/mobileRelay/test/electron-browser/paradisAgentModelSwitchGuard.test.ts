/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisModelSwitchGuardTiming, IParadisModelSwitchTerminal, ParadisAgentModelSwitchGuard } from '../../electron-browser/paradisAgentModelSwitchGuard.js';

interface ISentText { readonly text: string; readonly execute: boolean; readonly bracketed: boolean | undefined }

class FakeTerminal implements IParadisModelSwitchTerminal {
	readonly instanceId = 1;
	private readonly dataEmitter: Emitter<string>;
	readonly onData: Event<string>;
	readonly sent: ISentText[] = [];
	constructor(dataEmitter: Emitter<string>) {
		this.dataEmitter = dataEmitter;
		this.onData = this.dataEmitter.event;
	}
	async sendText(text: string, shouldExecute: boolean, bracketedPasteMode?: boolean): Promise<void> {
		this.sent.push({ text, execute: shouldExecute, bracketed: bracketedPasteMode });
	}
	emitData(data: string): void {
		this.dataEmitter.fire(data);
	}
}

async function waitUntil(condition: () => boolean, timeoutMs = 1_000): Promise<void> {
	const start = Date.now();
	while (!condition()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error('waitUntil timed out');
		}
		await new Promise<void>(resolve => setTimeout(resolve, 1));
	}
}

suite('ParadisAgentModelSwitchGuard', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const noDelay = () => Promise.resolve();
	const DIALOG = '\x1b[1mSwitch model?\x1b[0m';
	const RULE = '\u2500'.repeat(60);
	// 2026-12-22 に分けた HOME の Claude Code 2.1.354 で写した画面
	const dialogScreen = (target: string, cursor: 'yes' | 'no' = 'yes') => [
		'\u276f hello there', '', '\u23fa Done.', '', '\u2594'.repeat(60), '  Switch model?', '  Your next response will be slower and use more tokens', '',
		`  This conversation is cached for the current model. Switching to ${target} means the full history gets re-read.`, '',
		`  ${cursor === 'yes' ? '\u276f' : ' '} 1. Yes, switch to ${target}`, `  ${cursor === 'no' ? '\u276f' : ' '} 2. No, go back`, '', '  enter to confirm \u00b7 esc to cancel',
	].join('\n');
	const idleScreen = (...conversation: readonly string[]) => ['\u276f hello there', '', '\u23fa Done.', ...conversation, '', RULE, '\u276f ', RULE, '  \u23f5\u23f5 auto mode on (shift+tab to cycle)', '', ''].join('\n');

	function createTerminal(): FakeTerminal {
		return new FakeTerminal(store.add(new Emitter<string>()));
	}

	function createGuard(timing: IParadisModelSwitchGuardTiming): ParadisAgentModelSwitchGuard {
		return store.add(new ParadisAgentModelSwitchGuard(new NullLogService(), { settleMs: 1, enterGapMs: 1, recheckMs: 5, pollMs: 2, ...timing }));
	}

	test('clears leftover input, splits paste and enter, and auto-confirms the dialog', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		const done = guard.execute(terminal, '/model claude-sonnet-5', async () => true, noDelay);
		// 貼り付け（execute=false）と Enter が分離されて届くのを待ってからダイアログを描画する
		await waitUntil(() => terminal.sent.length === 3);
		terminal.emitData(DIALOG);
		await done;
		assert.deepStrictEqual(terminal.sent, [
			{ text: '\u0015', execute: false, bracketed: undefined },
			{ text: '/model claude-sonnet-5', execute: false, bracketed: true },
			{ text: '\r', execute: false, bracketed: false },
			{ text: '\r', execute: false, bracketed: undefined },
		]);
	});

	test('resolves as success when no dialog appears within the grace period', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 5 });
		await guard.execute(terminal, '/effort high', async () => true, noDelay);
		// ダイアログなし → 自動確定の Enter は送られない（クリア・貼り付け・Enter の3件のみ）
		assert.strictEqual(terminal.sent.length, 3);
	});

	test('still auto-confirms a dialog that appears after the grace resolution', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 5 });
		await guard.execute(terminal, '/model claude-opus-5', async () => true, noDelay);
		assert.strictEqual(terminal.sent.length, 3);
		terminal.emitData(DIALOG);
		await waitUntil(() => terminal.sent.length === 4);
		assert.deepStrictEqual(terminal.sent[3], { text: '\r', execute: false, bracketed: undefined });
	});

	test('rejects without submitting when the session changes before enter', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		let validations = 0;
		await assert.rejects(
			guard.execute(terminal, '/model claude-sonnet-5', async () => ++validations <= 2, noDelay),
			/session changed before submission/);
		// クリアと貼り付けまでで止まり、Enter は送られない
		assert.deepStrictEqual(terminal.sent.map(s => s.text), ['\u0015', '/model claude-sonnet-5']);
	});

	test('rejects a non-switch command without touching the terminal', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		await assert.rejects(guard.execute(terminal, '/help', async () => true, noDelay), /Unsupported/);
		await assert.rejects(guard.execute(terminal, '/model', async () => true, noDelay), /Unsupported/);
		assert.strictEqual(terminal.sent.length, 0);
	});

	test('maybeArm confirms a dialog only for switch commands', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		guard.maybeArm(terminal, 'hello world');
		terminal.emitData(DIALOG);
		await new Promise<void>(resolve => setTimeout(resolve, 10));
		assert.strictEqual(terminal.sent.length, 0);
		guard.maybeArm(terminal, '/model claude-sonnet-5');
		terminal.emitData(DIALOG);
		await waitUntil(() => terminal.sent.length === 1);
		assert.deepStrictEqual(terminal.sent[0], { text: '\r', execute: false, bracketed: undefined });
	});

	test('waits after the dialog appears before sending enter (Claude Code 2.1.326 drops keys pressed within 150ms of the first frame)', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000, settleMs: 40, enterGapMs: 1 });
		const done = guard.execute(terminal, '/model claude-sonnet-5', async () => true, noDelay);
		await waitUntil(() => terminal.sent.length === 3);
		terminal.emitData(DIALOG);
		await new Promise<void>(resolve => setTimeout(resolve, 10));
		const beforeSettle = terminal.sent.length;
		await done;
		assert.deepStrictEqual([beforeSettle, terminal.sent.length], [3, 4]);
	});

	test('sends enter once more when the dialog is still on screen, and succeeds once it is gone', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000, recheckMs: 40 });
		let screen = dialogScreen('Sonnet 5');
		const done = guard.execute(terminal, '/model claude-sonnet-5', async () => true, noDelay, () => screen);
		await waitUntil(() => terminal.sent.length === 3);
		terminal.emitData(DIALOG);
		// 1 回目の Enter は捨てられた（画面に残る）。2 回目で閉じる
		await waitUntil(() => terminal.sent.length === 5);
		screen = idleScreen('\u276f /model claude-sonnet-5', '  \u23bf  Set model to Sonnet 5');
		await done;
		assert.deepStrictEqual(terminal.sent.slice(3).map(sent => sent.text), ['\r', '\r']);
	});

	test('does not resend when the dialog closed after the first enter', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		const done = guard.execute(terminal, '/effort high', async () => true, noDelay, () => idleScreen('\u276f /effort high', '  \u23bf  Set effort level to high'));
		await waitUntil(() => terminal.sent.length === 3);
		terminal.emitData('Change effort level?');
		await done;
		assert.strictEqual(terminal.sent.length, 4);
	});

	test('fails when the dialog stays open after the second enter', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		const done = guard.execute(terminal, '/model claude-sonnet-5', async () => true, noDelay, () => dialogScreen('Sonnet 5'));
		await waitUntil(() => terminal.sent.length === 3);
		terminal.emitData(DIALOG);
		await assert.rejects(done, /did not close/);
		assert.strictEqual(terminal.sent.length, 5);
	});

	test('does not touch the input box when the conversation has already changed', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000 });
		await assert.rejects(guard.execute(terminal, '/model claude-sonnet-5', async () => false, noDelay, () => idleScreen()), /session changed before submission/);
		assert.deepStrictEqual(terminal.sent, []);
	});

	test('answers a dialog for the requested model that appears after the grace resolution, read from the screen', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 5 });
		let screen = idleScreen();
		await guard.execute(terminal, '/model claude-opus-5-5', async () => true, noDelay, () => screen);
		const atSuccess = terminal.sent.length;
		screen = dialogScreen('Opus 5.5');
		await waitUntil(() => terminal.sent.length === 4);
		screen = idleScreen();
		assert.deepStrictEqual([atSuccess, terminal.sent[3].text], [3, '\r']);
	});

	test('leaves every other dialog and list alone, and stops watching once one is open or the user goes on talking', async () => {
		const run = async (command: string, next: string, graceMs = 5) => {
			const terminal = createTerminal();
			const guard = createGuard({ watchMs: 1_000, graceMs });
			let screen = idleScreen();
			const done = guard.execute(terminal, command, async () => true, noDelay, () => screen).then(() => 'switched', () => 'failed');
			await waitUntil(() => terminal.sent.length === 3);
			if (graceMs <= 5) {
				await done;
			}
			screen = next;
			await new Promise<void>(resolve => setTimeout(resolve, 60));
			// ウォッチが終わっていれば、この後に頼んだモデルの確認が出ても打たない
			screen = dialogScreen('Opus 5.5');
			await new Promise<void>(resolve => setTimeout(resolve, 60));
			return [await done, terminal.sent.length];
		};
		const command = '/model claude-opus-5-5';
		const permission = [RULE, ' Bash command', '', '   git push --force', '', ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No', '', ' Esc to cancel \u00b7 Tab to amend'].join('\n');
		assert.deepStrictEqual({
			otherModel: await run(command, dialogScreen('Haiku 5.5')),
			cursorOnNo: await run(command, dialogScreen('Opus 5.5', 'no')),
			permission: await run(command, permission),
			beforeGrace: await run(command, permission, 1_000),
			spoke: await run(command, idleScreen('\u276f /model claude-opus-5-5', '  \u23bf  Set model to Opus 5.5', '\u276f fix the bug')),
		}, {
			otherModel: ['switched', 3],
			cursorOnNo: ['switched', 3],
			permission: ['switched', 3],
			beforeGrace: ['failed', 3],
			spoke: ['switched', 3],
		});
	});

	test('does not send enter when the dialog changes while waiting to answer it', async () => {
		const terminal = createTerminal();
		const guard = createGuard({ watchMs: 1_000, graceMs: 1_000, settleMs: 40 });
		let screen = idleScreen();
		const done = guard.execute(terminal, '/model claude-opus-5-5', async () => true, noDelay, () => screen);
		await waitUntil(() => terminal.sent.length === 3);
		screen = dialogScreen('Opus 5.5');
		await new Promise<void>(resolve => setTimeout(resolve, 15));
		screen = dialogScreen('Haiku 5.5');
		await assert.rejects(done, /another screen/i);
		assert.strictEqual(terminal.sent.length, 3);
	});
});
