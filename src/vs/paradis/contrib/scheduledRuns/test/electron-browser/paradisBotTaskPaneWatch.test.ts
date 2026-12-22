/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITerminalInstance } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisWatchBotTaskPane } from '../../electron-browser/paradisScheduledRunsRunner.contribution.js';

suite('Paradis bot task pane watch', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** つかんでいる数を数える入れ物。 */
	class CountingStore extends DisposableStore {
		readonly held = new Set<IDisposable>();
		override add<T extends IDisposable>(item: T): T {
			this.held.add(item);
			return super.add(item);
		}
		override delete<T extends IDisposable>(item: T): void {
			this.held.delete(item);
			super.delete(item);
		}
	}

	test('ペインが閉じたら、購読を外して入れ物に何も残さない', () => {
		const panes = disposables.add(new CountingStore());
		const log: string[] = [];
		const open = (name: string) => {
			const input = disposables.add(new Emitter<string>());
			const disposed = disposables.add(new Emitter<ITerminalInstance>());
			paradisWatchBotTaskPane(panes, { onDidInputData: input.event, onDisposed: disposed.event }, data => log.push(`${name}:${data}`), () => log.push(`${name} closed`));
			return { input, close: () => disposed.fire(undefined as unknown as ITerminalInstance) };
		};
		const first = open('a');
		const second = open('b');
		const before = panes.held.size;
		first.input.fire('x');
		first.close();
		first.input.fire('y');
		first.close();
		second.input.fire('z');
		const between = panes.held.size;
		second.close();
		assert.deepStrictEqual({ log, before, between, after: panes.held.size }, { log: ['a:x', 'a closed', 'b:z', 'b closed'], before: 2, between: 1, after: 0 });
	});
});
