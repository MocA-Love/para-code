/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisMotionWindow, paradisPauseMotionWhileHidden } from '../../common/paradisHiddenWindowMotion.js';

suite('Paradis hidden window motion', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	/** Electron のウィンドウの代わり（知らせの受け口だけ）。 */
	class Emitting {
		private readonly listeners = new Map<string, (() => void)[]>();
		on(event: string, listener: () => void) { this.listeners.set(event, [...this.listeners.get(event) ?? [], listener]); }
		emit(event: string) { this.listeners.get(event)?.forEach(listener => listener()); }
	}

	function setup() {
		const window = new Emitting();
		const webContents = new Emitting();
		// 覆われても isVisible() は true のまま（macOS の Electron で実測）
		const state = { minimized: false, destroyed: false };
		const calls: string[] = [];
		let keys = 0;
		paradisPauseMotionWhileHidden(Object.assign(window, {
			isDestroyed: () => state.destroyed,
			isVisible: () => true,
			isMinimized: () => state.minimized,
			webContents: Object.assign(webContents, {
				insertCSS: async () => { const key = `k${++keys}`; calls.push(`+${key}`); return key; },
				removeInsertedCSS: async (key: string) => { calls.push(`-${key}`); },
			}),
		}) as unknown as IParadisMotionWindow);
		const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); } };
		return { window, webContents, state, calls, settle };
	}

	test('隠れたら止め、見えたら戻す。同じ状態の知らせでは何もしない', async () => {
		const { window, state, calls, settle } = setup();
		window.emit('show');
		await settle();
		window.emit('hide');
		await settle();
		window.emit('hide');
		await settle();
		window.emit('show');
		await settle();
		state.minimized = true;
		window.emit('minimize');
		await settle();
		state.minimized = false;
		window.emit('restore');
		await settle();
		assert.deepStrictEqual(calls, ['+k1', '-k1', '+k2', '-k2']);
	});

	test('入れている途中で見えたら外し、隠れたまま読み込み直したら入れ直す', async () => {
		const { window, webContents, state, calls, settle } = setup();
		window.emit('hide');
		window.emit('show');
		await settle();
		window.emit('hide');
		await settle();
		webContents.emit('dom-ready');
		await settle();
		state.destroyed = true;
		window.emit('show');
		await settle();
		assert.deepStrictEqual(calls, ['+k1', '-k1', '+k2', '+k3']);
	});
});
