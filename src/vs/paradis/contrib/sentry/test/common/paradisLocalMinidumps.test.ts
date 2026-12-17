/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisLocalMinidumpName, paradisMinidumpAttachment, paradisMinidumpsToPrune } from '../../common/paradisLocalMinidumps.js';

suite('ParadisLocalMinidumps', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the newest dumps within the count and size limits', () => {
		const mib = 1024 * 1024;
		const files = [
			{ name: 'a.dmp', size: 10 * mib, mtimeMs: 1 },
			{ name: 'b.dmp', size: 10 * mib, mtimeMs: 2 },
			{ name: 'c.dmp', size: 10 * mib, mtimeMs: 3 },
			{ name: 'd.dmp', size: 10 * mib, mtimeMs: 4 },
			{ name: 'notes.txt', size: 1, mtimeMs: 0 },
		];
		const big = [
			{ name: 'new.dmp', size: 100 * mib, mtimeMs: 3 },
			{ name: 'mid.dmp', size: 40 * mib, mtimeMs: 2 },
			{ name: 'old.dmp', size: 20 * mib, mtimeMs: 1 },
		];
		const day = 24 * 60 * 60 * 1000;
		const aged = [
			{ name: 'recent.dmp', size: 1, mtimeMs: 40 * day },
			{ name: 'old.dmp', size: 1, mtimeMs: 9 * day },
		];
		assert.deepStrictEqual({
			byCount: paradisMinidumpsToPrune(files, 5),
			bySize: paradisMinidumpsToPrune(big, 5),
			byAge: paradisMinidumpsToPrune(aged, 40 * day),
			empty: paradisMinidumpsToPrune([], 0),
		}, {
			byCount: ['a.dmp'],
			// 100 + 40 は 128 MiB を超えるので mid を外し、まだ入る old は残す
			bySize: ['mid.dmp'],
			// 31 日前のものは件数に余裕があっても消す
			byAge: ['old.dmp'],
			empty: [],
		});
	});

	test('names a copy by time and a safe original name, and finds the minidump attachment', () => {
		const now = new Date(Date.UTC(2026, 11, 17, 8, 32, 54, 123));
		const data = new Uint8Array([1, 2, 3]);
		assert.deepStrictEqual({
			plain: paradisLocalMinidumpName(now, '0e4f9a2c-1111.dmp'),
			unsafe: paradisLocalMinidumpName(now, '../../etc/passwd'),
			missing: paradisLocalMinidumpName(now, undefined),
			attachment: paradisMinidumpAttachment({ attachments: [{ attachmentType: 'event.attachment', data }, { attachmentType: 'event.minidump', filename: 'x.dmp', data }] }),
			notBytes: paradisMinidumpAttachment({ attachments: [{ attachmentType: 'event.minidump', data: 'text' }] }),
			noHint: paradisMinidumpAttachment(undefined),
		}, {
			plain: '2026-12-17T08-32-54-123Z-0e4f9a2c-1111.dmp',
			unsafe: '2026-12-17T08-32-54-123Z-______etc_passwd.dmp',
			missing: '2026-12-17T08-32-54-123Z-minidump.dmp',
			attachment: { filename: 'x.dmp', data },
			notBytes: undefined,
			noHint: undefined,
		});
	});
});
