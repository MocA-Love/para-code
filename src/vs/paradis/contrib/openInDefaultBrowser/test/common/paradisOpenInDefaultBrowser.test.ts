/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisCanOpenInDefaultBrowser, paradisDefaultBrowserUrl } from '../../common/paradisOpenInDefaultBrowser.js';

suite('Paradis open in default browser', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only local HTML files can be opened in the default browser', () => {
		const candidates: Record<string, unknown> = {
			'file html': URI.file('/Users/example/site/index.html'),
			'file HTM (upper case)': URI.file('/Users/example/site/INDEX.HTM'),
			'file mht': URI.file('/Users/example/site/page.mht'),
			'file mhtml': URI.file('/Users/example/site/page.mhtml'),
			'file with space, # and Japanese': URI.file('/Users/example/資料 #1/報告.html'),
			'windows share html': URI.from({ scheme: 'file', authority: 'server', path: '/share/index.html' }),
			'file ts': URI.file('/Users/example/site/index.ts'),
			'file html.txt': URI.file('/Users/example/site/index.html.txt'),
			'file app': URI.file('/Applications/Calculator.app'),
			'ssh remote html': URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+dev-server', path: '/home/example/index.html' }),
			'untitled html': URI.from({ scheme: 'untitled', path: 'Untitled-1.html' }),
			'https html': URI.parse('https://example.com/index.html'),
			'string path': '/Users/example/site/index.html',
			'undefined': undefined,
		};
		const result = Object.fromEntries(Object.entries(candidates).map(([name, value]) => [name, paradisCanOpenInDefaultBrowser(value)]));
		assert.deepStrictEqual(result, {
			'file html': true,
			'file HTM (upper case)': true,
			'file mht': true,
			'file mhtml': true,
			'file with space, # and Japanese': true,
			'windows share html': false,
			'file ts': false,
			'file html.txt': false,
			'file app': false,
			'ssh remote html': false,
			'untitled html': false,
			'https html': false,
			'string path': false,
			'undefined': false,
		});
	});

	test('passes an encoded file URL to the OS and keeps the drive letter colon', () => {
		assert.deepStrictEqual([
			paradisDefaultBrowserUrl(URI.file('/Users/example/資料 #1/a?b.html')),
			paradisDefaultBrowserUrl(URI.from({ scheme: 'file', path: '/C:/Users/example/index.html' })),
		], [
			'file:///Users/example/%E8%B3%87%E6%96%99%20%231/a%3Fb.html',
			'file:///c:/Users/example/index.html',
		]);
	});
});
