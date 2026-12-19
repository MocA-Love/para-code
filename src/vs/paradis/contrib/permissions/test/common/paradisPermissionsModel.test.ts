/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { TelemetryLevel } from '../../../../../platform/telemetry/common/telemetry.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisMacPermissionsSnapshot, PARADIS_MAC_APP_PERMISSIONS, PARADIS_MAC_HELPER_PERMISSIONS, PARADIS_MAC_PERMISSION_URLS, paradisMacPermissionUrl, paradisCombineFullDiskAccess, paradisFullDiskAccessFromReadResult, paradisMacStateFromMediaStatus, paradisParseMacPermissionsSnapshot } from '../../common/paradisMacPermissions.js';
import { IParadisEffectiveTelemetry, IParadisHelperPermissions, IParadisPermissionValues, paradisEffectiveTelemetry, PARADIS_PERMISSION_CATEGORIES, PARADIS_PERMISSION_SETTING_KEYS, paradisMacPermissionInfos, paradisMacPermissionNeeded, paradisPermissionOverview, paradisPermissionRows } from '../../common/paradisPermissionsModel.js';

function values(settings: Record<string, unknown>, options: { readonly mac?: IParadisMacPermissionsSnapshot; readonly helper?: IParadisHelperPermissions; readonly telemetry?: IParadisEffectiveTelemetry } = {}): IParadisPermissionValues {
	return { setting: key => settings[key], mac: options.mac, computerUseHelper: options.helper, telemetry: options.telemetry };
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
		assert.deepStrictEqual([paradisMacPermissionUrl('notifications', 'com.example.app'), paradisMacPermissionUrl('notifications', undefined), paradisMacPermissionUrl('microphone', 'com.example.app')], [
			'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.example.app',
			'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
			'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
		]);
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
		}, { mac: { macintosh: true, states: { microphone: 'denied' } }, helper: { ok: true, accessibility: true, screenRecording: false } }));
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

	test('the voice agent counts as a wide permission only while it is on, and sharing the screen text only with it', () => {
		const rows = paradisPermissionRows().filter(row => row.id === 'voiceAgent' || row.id === 'voiceAgentShare');
		const wide = (settings: Record<string, unknown>) => paradisPermissionOverview(rows, values(settings, {})).wideRows.map(row => row.id);
		assert.deepStrictEqual([
			wide({}),
			wide({ 'paradis.voiceAgent.shareScreenText': true }),
			wide({ 'paradis.voiceAgent.enabled': true }),
			wide({ 'paradis.voiceAgent.enabled': true, 'paradis.voiceAgent.shareScreenText': true }),
		], [[], [], ['voiceAgent'], ['voiceAgent', 'voiceAgentShare']]);
	});

	test('a macOS permission needs attention only when the feature that uses it is on', () => {
		const helper = { ok: true, accessibility: false, screenRecording: true };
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

	test('rows that depend on another setting say so instead of claiming what they cannot do', () => {
		const rows = paradisPermissionRows();
		const row = (id: string) => rows.find(candidate => candidate.id === id)!;
		const off = values({ 'paradis.agentIde.allowActions': false, 'paradis.agentIde.allowShellCommands': true, 'paradis.agentIde.actionScope': 'window' });
		const windowScope = values({ 'paradis.agentIde.allowActions': true, 'paradis.agentIde.actionScope': 'window', 'paradis.agentIde.readOtherSpaces': false });
		const keep = (settings: Record<string, unknown>) => row('keepAlive').can(values(settings));
		assert.deepStrictEqual({
			// 「ターミナルとスペースを操作する」がオフなら、シェルと範囲は効かない（広い許可にも数えない）
			shellWideWhenActionsOff: row('allowShell').wide!(off),
			scopeWideWhenActionsOff: row('actionScope').wide!(off),
			shellTextMentionsActions: row('allowShell').can(off) !== row('allowShell').can(values({ 'paradis.agentIde.allowActions': true, 'paradis.agentIde.allowShellCommands': true })),
			// 範囲が「同じウィンドウ全体」なら、別のスペースを読む設定がオフでも読める
			readOtherDiffersWithWindowScope: row('readOtherSpaces').can(windowScope) !== row('readOtherSpaces').can(values({})),
			// 値ごとに文が変わる
			profileTexts: new Set(['ask', 'remembered', 'all'].map(value => row('profileAccess').can(values({ 'paradis.agentBrowser.profileAccess': value })))).size,
			codexTrustTexts: new Set(['ask', 'auto', 'off'].map(value => row('codexTrust').can(values({ 'paradis.agentHooks.codexTrust': value })))).size,
			// 常駐がオフなら、どの値でも「閉じると終わる」の同じ文
			keepWithoutDaemon: keep({ 'paradis.terminal.daemon.keepAliveOnClose': 'always' }) === keep({ 'paradis.terminal.daemon.keepAliveOnClose': 'ask' }),
			keepWithDaemon: keep({ 'paradis.terminal.daemon.reattachAcrossUpdates': true, 'paradis.terminal.daemon.keepAliveOnClose': 'always' }) !== keep({ 'paradis.terminal.daemon.reattachAcrossUpdates': true, 'paradis.terminal.daemon.keepAliveOnClose': 'never' }),
		}, {
			shellWideWhenActionsOff: false,
			scopeWideWhenActionsOff: false,
			shellTextMentionsActions: true,
			readOtherDiffersWithWindowScope: true,
			profileTexts: 3,
			codexTrustTexts: 3,
			keepWithoutDaemon: true,
			keepWithDaemon: true,
		});
	});

	test('Computer Use needs attention when its helper cannot run, not only when a permission is missing', () => {
		const row = paradisPermissionRows().find(candidate => candidate.id === 'computerUse')!;
		const on = { 'paradis.computerUse.enabled': true };
		assert.deepStrictEqual([
			row.attention!(values(on, { helper: { ok: false, accessibility: false, screenRecording: false } })) !== undefined,
			row.attention!(values(on, { helper: { ok: true, accessibility: true, screenRecording: true } })) !== undefined,
			// まだ確かめていない
			row.attention!(values(on)) !== undefined,
			row.attention!(values({ 'paradis.computerUse.enabled': false }, { helper: { ok: false, accessibility: false, screenRecording: false } })) !== undefined,
		], [true, false, false, false]);
	});

	test('the telemetry row shows what is really sent: a command-line or crash-reporter opt-out wins over the setting', () => {
		const effective = (level: TelemetryLevel, flags: { disableTelemetry?: boolean; crashReporterOff?: boolean; development?: boolean } = {}) =>
			paradisEffectiveTelemetry({ level, disableTelemetry: !!flags.disableTelemetry, crashReporterOff: !!flags.crashReporterOff, development: !!flags.development });
		const row = paradisPermissionRows().find(candidate => candidate.id === 'telemetry')!;
		const all = { 'telemetry.telemetryLevel': 'all' };
		assert.deepStrictEqual({
			levels: [effective(TelemetryLevel.USAGE), effective(TelemetryLevel.ERROR), effective(TelemetryLevel.CRASH), effective(TelemetryLevel.NONE)],
			stops: [effective(TelemetryLevel.USAGE, { disableTelemetry: true }), effective(TelemetryLevel.USAGE, { crashReporterOff: true }), effective(TelemetryLevel.USAGE, { development: true, disableTelemetry: true })],
			// 設定は「すべて」でも、引数で止めていれば広い許可に数えず、文も変わる
			wideWhenStopped: row.wide!(values(all, { telemetry: effective(TelemetryLevel.USAGE, { disableTelemetry: true }) })),
			wideWhenSending: row.wide!(values(all, { telemetry: effective(TelemetryLevel.USAGE) })),
			textDiffers: row.can(values(all, { telemetry: effective(TelemetryLevel.USAGE, { disableTelemetry: true }) })) !== row.can(values(all, { telemetry: effective(TelemetryLevel.USAGE) })),
			// 古い設定で止めたもの（本家の getTelemetryLevel が NONE を返す）も「送らない」
			wideWhenLegacyOff: row.wide!(values(all, { telemetry: effective(TelemetryLevel.NONE) })),
		}, {
			levels: [{ level: 'all' }, { level: 'error' }, { level: 'crash' }, { level: 'off' }],
			stops: [{ level: 'off', stoppedBy: 'flag' }, { level: 'off', stoppedBy: 'crashReporter' }, { level: 'off', stoppedBy: 'development' }],
			wideWhenStopped: false,
			wideWhenSending: true,
			textDiffers: true,
			wideWhenLegacyOff: false,
		});
	});

	test('turning the agent marker off counts as a wide permission while agents may send input', () => {
		const row = paradisPermissionRows().find(candidate => candidate.id === 'markAgentInput')!;
		assert.deepStrictEqual([
			row.wide!(values({ 'paradis.agentIde.allowActions': true })),
			row.wide!(values({ 'paradis.agentIde.allowActions': true, 'paradis.agentIde.markAgentInput': false })),
			row.wide!(values({ 'paradis.agentIde.allowActions': false, 'paradis.agentIde.markAgentInput': false })),
			row.can(values({})) !== row.can(values({ 'paradis.agentIde.markAgentInput': false })),
		], [false, true, false, true]);
	});
});
