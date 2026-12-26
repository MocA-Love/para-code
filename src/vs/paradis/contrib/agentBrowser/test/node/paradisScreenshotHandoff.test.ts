/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_SAVED_FILE_META_KEY, PARADIS_SCREENSHOT_FETCH_PATH, ParadisScreenshotHandoff, paradisAppendScreenshotFetchHint, paradisReadScreenshotFile, paradisResolveHandoffFile, paradisScreenshotContentType, paradisScreenshotIdFromUrl, paradisTakeSavedFile } from '../../node/paradisScreenshotHandoff.js';

function toolResult(...lines: string[]): unknown {
	return { content: [{ type: 'text', text: lines.join('\n') }] };
}

suite('ParadisScreenshotHandoff', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('takes the saved file from the field the tool fills in, never from the text, and removes the field', () => {
		const text = toolResult('Saved screenshot to /tmp/a.png.') as object;
		const meta = { [PARADIS_SAVED_FILE_META_KEY]: '/tmp/a.png' };
		assert.deepStrictEqual([
			paradisTakeSavedFile({ ...text, _meta: meta }),
			paradisTakeSavedFile({ ...text, _meta: { ...meta, other: 1 } }),
			paradisTakeSavedFile({ ...text, _meta: meta, isError: true }),
			paradisTakeSavedFile({ ...text, _meta: { [PARADIS_SAVED_FILE_META_KEY]: 1 } }),
			paradisTakeSavedFile(text),
			paradisTakeSavedFile(undefined),
		], [
			{ result: text, savedFile: '/tmp/a.png' },
			{ result: { ...text, _meta: { other: 1 } }, savedFile: '/tmp/a.png' },
			{ result: { ...text, isError: true }, savedFile: undefined },
			{ result: text, savedFile: undefined },
			{ result: text, savedFile: undefined },
			{ result: undefined, savedFile: undefined },
		]);
	});

	test('adds the fetch hint whenever filePath was requested, regardless of success', () => {
		const saved = toolResult('Saved screenshot to /tmp/a.png.');
		const hinted = paradisAppendScreenshotFetchHint(saved, [{ id: 'abc', localPort: 47286 }], true, 'offerable') as { content: { type: string; text: string }[] };
		assert.strictEqual(hinted.content.length, 2);
		const hint = hinted.content[1].text;
		// どちらのマシン/プロセスが書いたかを常に明示する
		assert.ok(hint.includes('shared-process'));
		// 手元向けには実際の番号を書く
		assert.ok(hint.includes('http://127.0.0.1:47286/paradis-mcp/screenshot/abc'));
		// 接続先向けは番号を焼き込まず、ポートファイルから読ませる (ssh が選ぶ番号は手元と違う)
		assert.ok(hint.includes('$PARA_CODE_MCP_PORT_FILE'));
		assert.ok(hint.includes('"http://127.0.0.1:$PORT/paradis-mcp/screenshot/abc"'));
		// 元の本文は触らない
		assert.strictEqual(hinted.content[0].text, 'Saved screenshot to /tmp/a.png.');

		// filePathを渡しておらず、何も保存されなかった場合は何も足さない（インライン応答に
		// 余計な情報を混ぜない）
		const inline = toolResult('Took a screenshot.');
		assert.strictEqual(paradisAppendScreenshotFetchHint(inline, [], false, 'none'), inline);

		// filePathを渡したのに保存に失敗した場合も、どこへ書こうとしたかは案内する
		const failed = { content: [{ type: 'text', text: 'Error: ENOENT' }], isError: true };
		const failedHint = paradisAppendScreenshotFetchHint(failed, [], true, 'none') as { content: { type: string; text: string }[]; isError: boolean };
		assert.strictEqual(failedHint.content.length, 2);
		assert.ok(failedHint.content[1].text.includes('failed'));
		assert.strictEqual(failedHint.isError, true);
	});

	// HIGH回帰テスト: vendored take_screenshot は filePath 未指定でも画像が2MB超なら自動的に
	// 一時ファイルへ逃がす（screenshot.js の `screenshot.length >= 2_000_000` 分岐）。この場合も
	// 保存はできているので、requestedFilePath===false のまま案内を消してはいけない。
	test('adds the fetch hint for an automatic >2MB save even when filePath was not requested', () => {
		const autoSaved = toolResult('Took a screenshot of the full current page.', 'Saved screenshot to /tmp/auto-fullpage.png.');
		const hinted = paradisAppendScreenshotFetchHint(autoSaved, [{ id: 'xyz', localPort: 47286 }], false, 'offerable') as { content: { type: string; text: string }[] };
		assert.strictEqual(hinted.content.length, 2);
		assert.ok(hinted.content[1].text.includes('http://127.0.0.1:47286/paradis-mcp/screenshot/xyz'));
		assert.ok(hinted.content[1].text.includes('$PARA_CODE_MCP_PORT_FILE'));
	});

	// Warning回帰テスト: ゲートウェイのポートがまだ確定していないと、保存できていても取り出し口
	// (entries) は作れない。この状態を「保存先の知らせが無かった」と誤って案内してはいけない。
	test('explains a not-yet-ready gateway distinctly from a missing report of the saved file', () => {
		const savedButNoPort = toolResult('Saved screenshot to /tmp/early-boot.png.');
		const hinted = paradisAppendScreenshotFetchHint(savedButNoPort, [], false, 'offerable') as { content: { type: string; text: string }[] };
		assert.strictEqual(hinted.content.length, 2);
		assert.ok(!hinted.content[1].text.includes('did not report'));
		assert.ok(hinted.content[1].text.includes('not ready'));
	});

	// 手元のペインが `filePath` で好きな場所へ保存したときは、取り出し口は要らない
	test('tells a pane on this machine that the file is at the path it asked for', () => {
		const saved = toolResult('Saved screenshot to /work/space/shot.png.');
		const hint = (requested: boolean) => (paradisAppendScreenshotFetchHint(saved, [], requested, 'elsewhere') as { content: { text: string }[] }).content[1].text;
		assert.deepStrictEqual([
			hint(true).includes('written to that path on the machine running Para Code'),
			hint(true).includes('not ready') || hint(true).includes('did not report'),
			hint(false).includes('Call take_screenshot again with `filePath`'),
		], [true, false, true]);
	});

	test('hands a saved screenshot back only to the pane that took it', () => {
		let next = 0;
		const handoff = new ParadisScreenshotHandoff(() => `id-${++next}`);
		const id = handoff.register('pane-a', '/tmp/a.png');

		assert.strictEqual(handoff.resolve('pane-a', id), '/tmp/a.png');
		// ペイントークンは端末の子プロセスなら誰でも名乗れるので、撮った本人だけに渡す
		assert.strictEqual(handoff.resolve('pane-b', id), undefined);
		assert.strictEqual(handoff.resolve('pane-a', 'id-999'), undefined);
	});

	test('keeps only the most recent handoffs', () => {
		let next = 0;
		const handoff = new ParadisScreenshotHandoff(() => `id-${++next}`);
		const first = handoff.register('pane-a', '/tmp/0.png');
		for (let i = 1; i <= 40; i++) {
			handoff.register('pane-a', `/tmp/${i}.png`);
		}
		assert.deepStrictEqual(
			[handoff.size, handoff.resolve('pane-a', first), handoff.resolve('pane-a', 'id-41')],
			[32, undefined, '/tmp/40.png'],
		);
	});

	test('accepts only the exact fetch shape', () => {
		assert.deepStrictEqual([
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}/abc-123`),
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}/abc-123?pane=x`),
			// パスは要求側に決めさせない
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}/../../etc/passwd`),
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}/a/b`),
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}/`),
			paradisScreenshotIdFromUrl(`${PARADIS_SCREENSHOT_FETCH_PATH}x/abc`),
			paradisScreenshotIdFromUrl(undefined),
		], ['abc-123', 'abc-123', undefined, undefined, undefined, undefined, undefined]);
	});

	test('labels the download with the format that was captured', () => {
		assert.deepStrictEqual([
			paradisScreenshotContentType('/tmp/a.png'),
			paradisScreenshotContentType('/tmp/a.JPEG'),
			paradisScreenshotContentType('/tmp/a.webp'),
			paradisScreenshotContentType('/tmp/a'),
		], ['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream']);
	});

	suite('paradisReadScreenshotFile', () => {
		let dir: string;

		setup(() => {
			dir = mkdtempSync(join(tmpdir(), 'paradis-screenshot-read-'));
		});

		teardown(() => {
			rmSync(dir, { recursive: true, force: true });
		});

		test('reads a normal file', async () => {
			const path = join(dir, 'a.png');
			writeFileSync(path, 'fake-png-bytes');

			const body = await paradisReadScreenshotFile(path, dir);

			assert.strictEqual(body?.toString(), 'fake-png-bytes');
		});

		test('returns undefined for a missing file instead of throwing', async () => {
			const body = await paradisReadScreenshotFile(join(dir, 'missing.png'), dir);

			assert.strictEqual(body, undefined);
		});

		test('hands over only regular files that really are inside the temporary folder', async () => {
			const folder = join(dir, 'temporary');
			mkdirSync(join(folder, 'nested'), { recursive: true });
			mkdirSync(join(dir, 'temporary-other'));
			for (const [name, content] of [['temporary/nested/a.png', 'inside'], ['b.png', 'outside'], ['temporary-other/c.png', 'similar name']]) {
				writeFileSync(join(dir, name), content);
			}
			symlinkSync(join(dir, 'b.png'), join(folder, 'link.png'));
			symlinkSync(folder, join(dir, 'temporary-link'));
			const read = async (path: string, temporaryFolder: string | undefined = folder) => (await paradisReadScreenshotFile(path, temporaryFolder))?.toString();

			assert.deepStrictEqual({
				resolved: await paradisResolveHandoffFile(join(folder, 'nested', 'a.png'), folder),
				inside: await read(join(folder, 'nested', 'a.png')),
				// 一時フォルダ自身がリンクの先にあっても、中のファイルは渡せる（macOS の /var など）
				throughFolderLink: await read(join(dir, 'temporary-link', 'nested', 'a.png'), join(dir, 'temporary-link')),
				outside: await read(join(dir, 'b.png')),
				similarName: await read(join(dir, 'temporary-other', 'c.png')),
				linkToOutside: await read(join(folder, 'link.png')),
				folderItself: await read(folder),
				subfolder: await read(join(folder, 'nested')),
				noTemporaryFolder: await paradisReadScreenshotFile(join(folder, 'nested', 'a.png'), undefined),
			}, {
				resolved: join(realpathSync(folder), 'nested', 'a.png'),
				inside: 'inside',
				throughFolderLink: 'inside',
				outside: undefined,
				similarName: undefined,
				linkToOutside: undefined,
				folderItself: undefined,
				subfolder: undefined,
				noTemporaryFolder: undefined,
			});
		});

		// クライアント切断時に呼び出し側が signal を abort する経路の代わり。ingress 枠の
		// dispose 待ちを止めるための AbortSignal 接続が実際に効いていることを確認する。
		test('does not return file contents once the signal is already aborted', async () => {
			const path = join(dir, 'b.png');
			writeFileSync(path, 'fake-png-bytes');
			const controller = new AbortController();
			controller.abort();

			const body = await paradisReadScreenshotFile(path, dir, controller.signal);

			assert.strictEqual(body, undefined);
		});

		test('aborts an in-flight read when the signal fires', async () => {
			const path = join(dir, 'c.png');
			writeFileSync(path, Buffer.alloc(8 * 1024 * 1024, 1));
			const controller = new AbortController();

			const pending = paradisReadScreenshotFile(path, dir, controller.signal);
			controller.abort();

			assert.strictEqual(await pending, undefined);
		});
	});
});
