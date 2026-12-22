/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 同梱の chrome-devtools-mcp が、読み終わったアクセシビリティの追跡を外すことを、vendored のモジュールをそのまま読み込んで
// 確かめる（NOTES.md「vendored chrome-devtools-mcp への変更」）。子の node で動かす理由は paradisDevtoolsVendoredTimeouts.test.ts。

import assert from 'assert';
import { execFile } from 'child_process';
import { pathToFileURL } from 'url';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const VENDORED = pathToFileURL(FileAccess.asFileUri('vs/paradis/contrib/agentBrowser/node/media/chrome-devtools-mcp').fsPath).href;

/** 偽のページ。セッションへ送られた命令を `log` に順に残す。`main` は同じプロセスの iframe、`oopif` は別プロセスの iframe。 */
const PRELUDE = `
const VENDORED = ${JSON.stringify(VENDORED)};
const { paraCodeWithAccessibilityTree } = await import(VENDORED + '/paradis/paradisAccessibilityRelease.js');
const log = [];
const client = name => ({ send: method => { log.push(name + ':' + method.replace('Accessibility.', '')); return Promise.resolve({}); } });
const main = client('main');
const oopif = client('oopif');
const fakePage = extra => ({ _client: () => main, frames: () => [{ client: main }, { client: main }, { client: oopif }], ...extra });
const later = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const RELEASED = ['main:enable', 'main:disable', 'oopif:enable', 'oopif:disable'];
const releases = () => log.join().split(RELEASED.join()).length - 1;
`;

function runInNode(scenario: string): Promise<unknown> {
	const source = `${PRELUDE}\nconst out = await (async () => {\n${scenario}\n})();\nprocess.stdout.write(JSON.stringify(out));\nprocess.exit(0);`;
	return new Promise((resolve, reject) => {
		execFile(process.execPath, ['--input-type=module', '-e', source], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 55_000 }, (error, stdout, stderr) => {
			if (error) {
				reject(new Error(`${error.message}\n${stderr}`));
				return;
			}
			resolve(JSON.parse(stdout));
		});
	});
}

suite('Paradis vendored chrome-devtools-mcp accessibility release', function () {
	// 子の node は、混んだ PC では 6.8MB の third_party/index.js を読むのに数十秒かかることがある
	this.timeout(60_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	test('take_snapshot stops tracking on every session after reading the tree, also when reading fails', async () => {
		const out = await runInNode(`
			const { TextSnapshot } = await import(VENDORED + '/build/src/TextSnapshot.js');
			const mcpPage = snapshot => ({ pptrPage: fakePage({ accessibility: { snapshot } }), uniqueBackendNodeIdToMcpId: new Map(), extraHandles: [], getDevToolsData: async () => undefined });
			const read = await TextSnapshot.create(mcpPage(async () => { log.push('read'); return { role: 'RootWebArea', name: 'page', backendNodeId: 1, loaderId: 'l' }; }));
			const afterRead = log.splice(0);
			let failure;
			await TextSnapshot.create(mcpPage(async () => { throw new Error('no tree'); })).catch(error => { failure = error.message; });
			return { root: read.root.name, afterRead, failure, afterFailure: log };
		`);
		const released = ['main:enable', 'main:disable', 'oopif:enable', 'oopif:disable'];
		assert.deepStrictEqual(out, { root: 'page', afterRead: ['read', ...released], failure: 'no tree', afterFailure: released });
	});

	test('wait_for stops tracking after it found the text and after it timed out', async () => {
		const out = await runInNode(`
			const { McpContext } = await import(VENDORED + '/build/src/McpContext.js');
			const run = async wait => {
				const locator = { setTimeout: () => locator, wait };
				const page = fakePage({});
				page.frames = () => [{ client: main, locator: () => locator }, { client: oopif, locator: () => locator }];
				const context = await McpContext.from({ on() { }, off() { }, pages: async () => [], targets: () => [], browserContexts: () => [], defaultBrowserContext: () => undefined }, undefined, {}, { race: () => locator });
				const outcome = await context.waitForTextOnPage(['x'], 10, page).then(() => 'found', error => error.message);
				return { outcome, sent: log.splice(0) };
			};
			return [await run(async () => { log.push('wait'); }), await run(async () => { log.push('wait'); throw new Error('timed out'); })];
		`);
		const sent = ['wait', 'main:enable', 'main:disable', 'oopif:enable', 'oopif:disable'];
		assert.deepStrictEqual(out, [{ outcome: 'found', sent }, { outcome: 'timed out', sent }]);
	});

	test('overlapping reads of one page release once, after the last one, and never in the middle of another read', async () => {
		const out = await runInNode(`
			const page = fakePage({});
			const first = later(), second = later();
			const a = paraCodeWithAccessibilityTree(page, () => first.promise);
			const b = paraCodeWithAccessibilityTree(page, () => second.promise);
			first.resolve();
			await a;
			const whileSecondReads = releases();
			second.resolve();
			await b;
			const afterBoth = releases();
			// ほかのページの取得は、このページの片付けを待たせない
			const other = later();
			const c = paraCodeWithAccessibilityTree(fakePage({}), () => other.promise);
			await paraCodeWithAccessibilityTree(page, async () => { });
			const withOtherPageBusy = releases();
			other.resolve();
			await c;
			return { whileSecondReads, afterBoth, withOtherPageBusy, end: releases() };
		`);
		assert.deepStrictEqual(out, { whileSecondReads: 0, afterBoth: 1, withOtherPageBusy: 2, end: 3 });
	});

	test('a late query of an aborted wait is released again, but not while another read is running', async () => {
		const out = await runInNode(`
			const page = fakePage({});
			const wait = () => paraCodeWithAccessibilityTree(page, async () => { }, { lateQueries: true, lateQueryMs: 20 });
			const settle = () => new Promise(resolve => setTimeout(resolve, 200));
			await wait();
			const atOnce = releases();
			await settle();
			const late = releases();
			await wait();
			const reading = later();
			const read = paraCodeWithAccessibilityTree(page, () => reading.promise);
			await settle();
			const whileReading = releases();
			reading.resolve();
			await read;
			return { atOnce, late, whileReading, end: releases() };
		`);
		assert.deepStrictEqual(out, { atOnce: 1, late: 2, whileReading: 3, end: 4 });
	});

	test('a page that does not answer, or is closed, does not hold the tool or hide its result', async () => {
		const out = await runInNode(`
			const silent = { send: () => new Promise(() => { }) };
			const failing = { send: () => Promise.reject(new Error('Target closed')) };
			const closed = { _client: () => { throw new Error('closed'); }, frames: () => [] };
			const results = [];
			for (const page of [{ _client: () => silent, frames: () => [] }, { _client: () => failing, frames: () => [] }, closed]) {
				results.push(await paraCodeWithAccessibilityTree(page, async () => 'tree'));
			}
			await new Promise(resolve => setTimeout(resolve, 20));
			return results;
		`);
		assert.deepStrictEqual(out, ['tree', 'tree', 'tree']);
	});
});
