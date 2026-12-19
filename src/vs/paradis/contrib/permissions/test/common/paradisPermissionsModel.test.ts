/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisMacPermissionsSnapshot, PARADIS_MAC_APP_PERMISSIONS, PARADIS_MAC_HELPER_PERMISSIONS, PARADIS_MAC_PERMISSION_URLS, paradisCombineFullDiskAccess, paradisFullDiskAccessFromReadResult, paradisMacStateFromMediaStatus, paradisParseMacPermissionsSnapshot } from '../../common/paradisMacPermissions.js';
import { IParadisHelperPermissions, IParadisPermissionValues, PARADIS_PERMISSION_CATEGORIES, PARADIS_PERMISSION_SETTING_KEYS, paradisMacPermissionInfos, paradisMacPermissionNeeded, paradisPermissionOverview, paradisPermissionRows } from '../../common/paradisPermissionsModel.js';

function values(settings: Record<string, unknown>, options: { readonly mac?: IParadisMacPermissionsSnapshot; readonly helper?: IParadisHelperPermissions } = {}): IParadisPermissionValues {
	return { setting: key => settings[key], mac: options.mac, computerUseHelper: options.helper };
}

suite('ParadisPermissionsModel', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('full disk access: a readable protected folder means granted, EPERM means denied, a missing folder is unknown', () => {
		assert.deepStrictEqual([
			paradisFullDiskAccessFromReadResult(undefined),
			paradisFullDiskAccessFromReadResult('EPERM'),
			paradisFullDiskAccessFromReadResult('EACCES'),
			paradisFullDiskAccessFromReadResult('ENOENT'),
			paradisCombineFullDiskAccess(['unknown', 'granted']),
			paradisCombineFullDiskAccess(['unknown', 'denied']),
			paradisCombineFullDiskAccess(['unknown', 'unknown']),
			paradisMacStateFromMediaStatus('granted'),
			paradisMacStateFromMediaStatus('something-new'),
			paradisMacStateFromMediaStatus(undefined),
		], ['granted', 'denied', 'denied', 'unknown', 'granted', 'denied', 'unknown', 'granted', 'unknown', 'unknown']);
	});

	test('a snapshot from main keeps only known states', () => {
		assert.deepStrictEqual([
			paradisParseMacPermissionsSnapshot({ macintosh: true, states: { microphone: 'granted', camera: 'bogus', notReal: 'granted' } }),
			paradisParseMacPermissionsSnapshot({ states: {} }),
			paradisParseMacPermissionsSnapshot(undefined),
		], [
			{ macintosh: true, states: { microphone: 'granted' } },
			undefined,
			undefined,
		]);
	});

	test('every macOS permission has a System Settings page and a row', () => {
		const ids = [...PARADIS_MAC_APP_PERMISSIONS, ...PARADIS_MAC_HELPER_PERMISSIONS];
		assert.deepStrictEqual(ids.filter(id => !PARADIS_MAC_PERMISSION_URLS[id].startsWith('x-apple.systempreferences:')), []);
		assert.deepStrictEqual(paradisMacPermissionInfos().map(info => info.id), ids);
	});

	test('rows have unique ids, known categories, and write only keys the area listens to', () => {
		const rows = paradisPermissionRows();
		const ids = rows.map(row => row.id);
		const written = rows.flatMap(row => row.control && (row.control.kind === 'switch' || row.control.kind === 'select') ? [row.control.key] : []);
		assert.deepStrictEqual({
			duplicateIds: ids.filter((id, index) => ids.indexOf(id) !== index),
			unknownCategories: rows.filter(row => !PARADIS_PERMISSION_CATEGORIES.includes(row.category)).map(row => row.id),
			unwatchedKeys: written.filter(key => !PARADIS_PERMISSION_SETTING_KEYS.includes(key)),
		}, { duplicateIds: [], unknownCategories: [], unwatchedKeys: [] });
	});

	test('the overview lists what needs attention and the wide permissions from the effective values', () => {
		const rows = paradisPermissionRows();
		const ids = (list: readonly { readonly id: string }[]) => list.map(row => row.id);
		// 既定に近い値: 広い許可は既定でオンのもの（会話の共有・すべて送る）と、歯止めの無い preview_file だけ
		const quiet = paradisPermissionOverview(rows, values({ 'paradis.codexAccounts.shareConversations': true, 'telemetry.telemetryLevel': 'all', 'dictation.enabled': true }, { mac: { macintosh: true, states: { microphone: 'granted' } } }));
		// Computer Use はオンだが補助アプリに画面収録が無い。音声入力はオンだがマイクが無い
		const busy = paradisPermissionOverview(rows, values({
			'paradis.agentIde.allowActions': true,
			'paradis.agentIde.actionScope': 'window',
			'paradis.agentIde.allowShellCommands': true,
			'paradis.computerUse.enabled': true,
			'telemetry.telemetryLevel': 'error',
			'dictation.enabled': true,
		}, { mac: { macintosh: true, states: { microphone: 'denied' } }, helper: { accessibility: true, screenRecording: false } }));
		assert.deepStrictEqual({
			quietAttention: ids(quiet.attentionRows),
			quietWide: ids(quiet.wideRows),
			busyAttention: ids(busy.attentionRows),
			busyWide: ids(busy.wideRows),
		}, {
			quietAttention: [],
			quietWide: ['codexShare', 'telemetry', 'previewFile'],
			busyAttention: ['computerUse', 'dictation'],
			busyWide: ['allowActions', 'actionScope', 'allowShell', 'computerUse', 'previewFile'],
		});
	});

	test('a macOS permission needs attention only when the feature that uses it is on', () => {
		const helper = { accessibility: false, screenRecording: true };
		const mac = { macintosh: true, states: { microphone: 'denied' as const, fullDiskAccess: 'denied' as const } };
		assert.deepStrictEqual([
			paradisMacPermissionNeeded(values({ 'paradis.computerUse.enabled': true }, { helper }), 'helperAccessibility'),
			paradisMacPermissionNeeded(values({ 'paradis.computerUse.enabled': false }, { helper }), 'helperAccessibility'),
			paradisMacPermissionNeeded(values({ 'paradis.computerUse.enabled': true }, { helper }), 'helperScreenRecording'),
			paradisMacPermissionNeeded(values({ 'dictation.enabled': true }, { mac }), 'microphone'),
			paradisMacPermissionNeeded(values({ 'dictation.enabled': false }, { mac }), 'microphone'),
			// フルディスクアクセスは付けない方が安全なので、無くても要対応にしない
			paradisMacPermissionNeeded(values({}, { mac }), 'fullDiskAccess'),
		], [true, false, false, true, false, false]);
	});
});
