/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisRexPaneLive, paradisRexAccessFor, paradisRexFitAllowed, paradisRexIsReconnect, paradisRexKeyEvent, paradisRexSessionFromView, paradisRexStatusFromRecord, paradisRexWithDeviceAccess } from '../../common/paradisRexModel.js';

const B1 = 'block:01a28921-8d77-7a6b-a8a5-054e9765bc9f';
const B2 = 'block:01a28921-8d77-7a6b-a8a5-054e9765bca0';
const B3 = 'block:01a28921-8d77-7a6b-a8a5-054e9765bca1';
const B4 = 'block:01a28921-8d77-7a6b-a8a5-054e9765bca2';

suite('ParadisRexModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('セッションの見え方から一覧を作る（ターミナルだけ、レイアウトの順、浮いた層と置かれていないペイン）', () => {
		const live = new Map<string, IParadisRexPaneLive>([
			[B1, { title: 'vim\u202e app.ts', state: 'blocked', waitKind: 'question' }],
			[B2, { state: 'working', waitKind: 'permission', exited: true }],
		]);
		const session = paradisRexSessionFromView('local', 'session:1', 'work', {
			active_window_id: 'window:1',
			windows: [
				{
					window_id: 'window:1', label: 'editor', focused_block_id: B2, layers: [
						{ kind: 'tiled', blocks: [{ block_id: B1, label: 'shell', creator_name: 'com.superlogical.terminal' }, { block_id: B2, label: 'server' }, { block_id: 'block:fs', creator_name: 'com.superlogical.fs' }] },
						{ kind: 'floating', state: 'minimized', blocks: [{ block_id: B3, label: 'float', creator_name: 'com.superlogical.terminal' }] },
					],
				},
				{ window_id: 'window:2', label: 'logs', layers: [] },
				{ window_id: null, label: 'broken' },
			],
		}, [{ block_id: B4, label: 'bg', creator_name: 'com.superlogical.terminal', placement: 'detached' }, { block_id: B1, placement: 'placed' }], live);
		assert.deepStrictEqual(session, {
			sessionId: 'session:1', label: 'work',
			windows: [
				{
					windowId: 'window:1', label: 'editor', active: true, panes: [
						{ pane: `rex:local|${B1}`, blockId: B1, label: 'shell', focused: false, title: 'vim app.ts', state: 'blocked', waitKind: 'question' },
						{ pane: `rex:local|${B2}`, blockId: B2, label: 'server', focused: true, state: 'working', exited: true },
						{ pane: `rex:local|${B3}`, blockId: B3, label: 'float', focused: false, floating: true },
					],
				},
				{ windowId: 'window:2', label: 'logs', active: false, panes: [] },
			],
			detached: [{ pane: `rex:local|${B4}`, blockId: B4, label: 'bg', focused: false }],
		});
	});

	test('切れた後に開いたのがつなぎ直しかは、開いていたペインの数だけ世代が進んだかで見分ける', () => {
		assert.deepStrictEqual({
			onePane: [5, 6, 7].map(epoch => paradisRexIsReconnect(epoch, 5, 1)),
			twoPanes: [6, 7, 8].map(epoch => paradisRexIsReconnect(epoch, 5, 2)),
			restarted: paradisRexIsReconnect(1, 5, 1),
		}, { onePane: [false, true, false], twoPanes: [true, true, false], restarted: false });
	});

	test('スマホの大きさに合わせてよいかは、連携と「合わせる」がオンで入力できる端末だけ', () => {
		assert.deepStrictEqual([
			paradisRexFitAllowed(true, true, 'input'),
			paradisRexFitAllowed(true, true, 'view'),
			paradisRexFitAllowed(true, undefined, 'input'),
			paradisRexFitAllowed(false, true, 'input'),
			paradisRexFitAllowed(true, true, undefined),
		], [true, 'read-only', 'off', 'off', 'off']);
	});

	test('設定から端末の権限を決める', () => {
		const devices = { phone: 'input', pad: 'view', old: 'admin' };
		assert.deepStrictEqual([
			paradisRexAccessFor(false, devices, 'phone'),
			paradisRexAccessFor(true, devices, 'phone'),
			paradisRexAccessFor(true, devices, 'pad'),
			paradisRexAccessFor(true, devices, 'old'),
			paradisRexAccessFor(true, devices, 'other'),
			paradisRexAccessFor(true, ['phone'], 'phone'),
			paradisRexWithDeviceAccess(devices, 'pad', 'input'),
			paradisRexWithDeviceAccess(devices, 'phone', undefined),
			paradisRexWithDeviceAccess(undefined, 'new', 'view'),
		], [
			{ status: 'off' },
			{ status: 'ok', access: 'input' },
			{ status: 'ok', access: 'view' },
			{ status: 'denied' },
			{ status: 'denied' },
			{ status: 'denied' },
			{ phone: 'input', pad: 'input' },
			{ pad: 'view' },
			{ new: 'view' },
		]);
	});

	test('モバイルのキーを Rex のキーの出来事にする', () => {
		const pick = (payload: ReturnType<typeof paradisRexKeyEvent>) => payload === undefined ? undefined : [payload.key, payload.mods, payload.text, payload.unshifted_codepoint, payload.consumed_mods];
		assert.deepStrictEqual([
			pick(paradisRexKeyEvent({ name: 'up' })),
			pick(paradisRexKeyEvent({ name: 'enter' })),
			pick(paradisRexKeyEvent({ name: 'tab', shift: true })),
			pick(paradisRexKeyEvent({ name: 'c', ctrl: true })),
			pick(paradisRexKeyEvent({ name: 'x', shift: true })),
			pick(paradisRexKeyEvent({ name: 'space' })),
			pick(paradisRexKeyEvent({ name: 'page-down' })),
			pick(paradisRexKeyEvent({ name: 'f5', alt: true })),
		], [
			['arrow_up', '', '', 0, ''],
			['enter', '', '', 0, ''],
			['tab', 'shift', '', 0, ''],
			['key_c', 'ctrl', '', 99, ''],
			['key_x', 'shift', 'X', 120, 'shift'],
			['space', '', ' ', 32, ''],
			['page_down', '', '', 0, ''],
			['f5', 'alt', '', 0, ''],
		]);
	});

	test('プログラムの状態の記録を読む', () => {
		assert.deepStrictEqual([
			paradisRexStatusFromRecord({ state: 'working' }),
			paradisRexStatusFromRecord({ state: 'blocked', kind: 'auth' }),
			paradisRexStatusFromRecord({ state: 'done', kind: 'auth' }),
			paradisRexStatusFromRecord({ state: 'paused' }),
			paradisRexStatusFromRecord(undefined),
		], [
			{ state: 'working' },
			{ state: 'blocked', waitKind: 'auth' },
			{ state: 'done' },
			{ state: 'idle' },
			{},
		]);
	});
});
