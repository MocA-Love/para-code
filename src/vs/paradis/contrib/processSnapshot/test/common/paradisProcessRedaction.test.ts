/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisRedactText, paradisRedactUrlHost } from '../../common/paradisProcessRedaction.js';

// 実際のプロセス エクスプローラーの行（2026-12-13 のスクショ）を、名前だけ jdoe に置き換えたもの
const context = { homeDir: '/Users/jdoe', userName: 'jdoe', hostName: 'Jdoe-MacBook-Pro.local' };

suite('paradisProcessRedaction', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('rows from a real Process Explorer: home becomes ~, data: URLs, session ids and other users are hidden', () => {
		assert.deepStrictEqual([
			paradisRedactText('node /opt/homebrew/bin/aivis-mcp --ingest --prelude-dir /Users/jdoe/.para-code/assets/ringtones --prelude-dir /Applications/Para Code.app/Contents/Resources/app', context),
			paradisRedactText('/Applications/Para Code.app/Contents/Frameworks/Para Code Helper.app/Contents/MacOS/Para Code Helper --import data:text/javascript,try%7Bprocess.crashReporter.start()%7Dcatch%7B%7D --user-data-dir=/Users/jdoe/Library/Application Support/Para Code', context),
			paradisRedactText('claude --dangerously-skip-permissions --resume 3efd9986-14b0-439d-ab88-1597113b622e', context),
			paradisRedactText('nc -U /Users/jdoe/.mcp-lazyhub/sock/blender.sock', context),
			paradisRedactText('/Users/jdoe/Library/Application Support/Vitals/vitals mcp', context),
			paradisRedactText('redis-server *:6379', context),
			paradisRedactText('cat /Users/someone/notes.txt /Users/Shared/x /home/alice/.config', context),
			paradisRedactText('/Users/jdoe2/project', context),
			paradisRedactText('/private/var/folders/xy/T/jdoe-cache --host Jdoe-MacBook-Pro', context),
		], [
			'node /opt/homebrew/bin/aivis-mcp --ingest --prelude-dir ~/.para-code/assets/ringtones --prelude-dir /Applications/Para Code.app/Contents/Resources/app',
			'/Applications/Para Code.app/Contents/Frameworks/Para Code Helper.app/Contents/MacOS/Para Code Helper --import data:*** --user-data-dir=~/Library/Application Support/Para Code',
			'claude --dangerously-skip-permissions --resume ***',
			'nc -U ~/.mcp-lazyhub/sock/blender.sock',
			'~/Library/Application Support/Vitals/vitals mcp',
			'redis-server *:6379',
			'cat /Users/***/notes.txt /Users/Shared/x /home/***/.config',
			'/Users/***/project',
			'/private/var/folders/xy/T/***-cache --host ***',
		]);
	});

	test('tokens, keys, URL queries, userinfo, emails', () => {
		assert.deepStrictEqual([
			paradisRedactText('open https://user:pass@example.com/path?token=abc&x=1#frag', context),
			paradisRedactText('tool --api-key sk-abcdefghijklmnopqrstuvwx --token=abc123 --password hunter2 --verbose', context),
			paradisRedactText('env GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 AWS_SECRET_ACCESS_KEY=abc/def NODE_ENV=production', context),
			paradisRedactText('curl -H Authorization: Bearer abcdefghijklmnop https://api.example.com', context),
			paradisRedactText('x AKIAABCDEFGHIJKLMNOP xoxb-1234567890-abcdef eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl', context),
			paradisRedactText('mail someone@example.co.jp hash 0123456789abcdef0123456789abcdef blob QWxhZGRpbjpvcGVuIHNlc2FtZQ1234567890abcdefXYZ', context),
			paradisRedactText('/Volumes/SSD/w/node_modules/.pnpm/@microsoft+copilot-sdk@2.0.3/node_modules/@github/copilot-darwin-arm64/copilot --headless', context),
		], [
			'open https://***@example.com/path?***',
			'tool --api-key *** --token=*** --password *** --verbose',
			'env GITHUB_TOKEN=*** AWS_SECRET_ACCESS_KEY=*** NODE_ENV=production',
			'curl -H Authorization: *** https://api.example.com',
			'x *** *** ***',
			'mail *** hash *** blob ***',
			'/Volumes/SSD/w/node_modules/.pnpm/@microsoft+copilot-sdk@2.0.3/node_modules/@github/copilot-darwin-arm64/copilot --headless',
		]);
	});

	test('arguments the review found leaking: short password flags, headers, JSON, quoted values, scheme-less URLs, host names', () => {
		assert.deepStrictEqual([
			paradisRedactText('mysql -u root -pS3cretPw db', context),
			paradisRedactText('sshpass -p hunter2 ssh deploy@10.0.0.5', context),
			paradisRedactText('redis-cli -h 127.0.0.1 -a mypassword123', context),
			paradisRedactText('curl -u alice:hunter2 -H X-Api-Key: abc123def456 -H Cookie: sid=abcdef123 https://api.example.com', context),
			paradisRedactText('node app.js --config {"apiKey":"abcd1234efgh"} --passphrase hunter2 --key hunter2secret --password "hunter 2"', context),
			paradisRedactText('curl localhost:3000/cb?code=abc123&state=xyz 10.0.0.5:8080/a#frag', context),
			paradisRedactText('ssh Jdoe-MacBook-Pro other', { hostName: 'Jdoe-MacBook-Pro.lan' }),
		], [
			'mysql -u root -p*** db',
			'sshpass -p *** ssh deploy@10.0.0.5',
			'redis-cli -h 127.0.0.1 -a ***',
			'curl -u *** -H X-Api-Key: *** -H Cookie: *** https://api.example.com',
			'node app.js --config {"apiKey":"***"} --passphrase *** --key *** --password ***',
			'curl localhost:3000/cb?*** 10.0.0.5:8080/a?***',
			'ssh *** other',
		]);
	});

	test('long inputs are cut before the rules run, so they cannot stall the window', () => {
		const started = Date.now();
		const results = [
			paradisRedactText(`--state=${'a-'.repeat(40_000)}`, context),
			paradisRedactText('a.'.repeat(40_000), context),
			paradisRedactText(`x ${'Ab1'.repeat(30_000)}`, context),
		];
		assert.deepStrictEqual({ lengths: results.map(result => result.length <= 240), fast: Date.now() - started < 2000 }, { lengths: [true, true, true], fast: true });
	});

	test('Windows home, long values are cut, URL hosts keep the port and drop everything else', () => {
		assert.deepStrictEqual([
			paradisRedactText('C:\\Users\\Example\\AppData\\Local\\x.exe C:\\Users\\Other\\y', { homeDir: 'C:\\Users\\Example' }),
			paradisRedactText('x'.repeat(300), {}).length,
			paradisRedactUrlHost('http://localhost:3000/app?session=abc', context),
			paradisRedactUrlHost('https://user:pw@Docs.Example.com/d/123#x', context),
			paradisRedactUrlHost('file:///Users/jdoe/index.html', context),
			paradisRedactUrlHost('about:blank', context),
			paradisRedactUrlHost('not a url', context),
			paradisRedactUrlHost(undefined, context),
		], [
			'~\\AppData\\Local\\x.exe C:\\Users\\***\\y',
			240,
			'localhost:3000',
			'docs.example.com',
			'file',
			'about:blank',
			undefined,
			undefined,
		]);
	});
});
