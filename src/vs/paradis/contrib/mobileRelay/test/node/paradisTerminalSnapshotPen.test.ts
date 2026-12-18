/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import type { Terminal } from '@xterm/headless';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisResetPenAtAltBuffer } from '../../common/paradisTerminalSnapshotPen.js';

suite('ParadisTerminalSnapshotPen', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	async function roundTrip(fix: boolean): Promise<number[]> {
		const headless = await import('@xterm/headless');
		const TerminalCtor = (headless as unknown as { Terminal?: typeof Terminal }).Terminal ?? (headless as unknown as { default: { Terminal: typeof Terminal } }).default.Terminal;
		const { SerializeAddon } = await import('@xterm/addon-serialize');
		const write = (terminal: Terminal, data: string) => new Promise<void>(resolve => terminal.write(data, resolve));
		const source = new TerminalCtor({ cols: 20, rows: 5, allowProposedApi: true });
		const serializer = new SerializeAddon();
		source.loadAddon(serializer);
		// vim と同じ形: 代替画面に本文（色なし）と `~`（色 12）を描き、カーソルの色を 12 のまま残す
		await write(source, '$ vim\r\n\x1b[?1049h\x1b[Hline one\r\n\x1b[38;5;12m~\x1b[0m\r\n\x1b[1;1H\x1b[38;5;12m');
		const serialized = serializer.serialize({ scrollback: 1000 });
		const target = new TerminalCtor({ cols: 20, rows: 5, allowProposedApi: true });
		await write(target, fix ? paradisResetPenAtAltBuffer(serialized) : serialized);
		const buffer = target.buffer.active;
		const colors = [0, 1].map(row => buffer.getLine(row)!.getCell(0)!.getFgColor());
		source.dispose();
		target.dispose();
		return colors;
	}

	test('代替画面の本文にカーソルの色を持ち越さない（serialize の出力を別の xterm に書いたとき）', async () => {
		assert.deepStrictEqual({ raw: await roundTrip(false), fixed: await roundTrip(true) }, {
			// 直さないと、色の無い本文（line one）に `~` の色 12 が付く
			raw: [12, 12],
			fixed: [-1, 12],
		});
	});

	test('代替画面が無ければそのまま', () => {
		assert.strictEqual(paradisResetPenAtAltBuffer('$ ls\r\n\x1b[31mred'), '$ ls\r\n\x1b[31mred');
	});
});
