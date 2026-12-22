/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 同梱の chrome-devtools-mcp が、古い console の引数だけを手放し、一覧の文字は残すことを、vendored のモジュールをそのまま
// 読み込んで確かめる（NOTES.md「vendored chrome-devtools-mcp への変更」）。子の node で動かす理由は
// paradisDevtoolsVendoredTimeouts.test.ts。

import assert from 'assert';
import { execFile } from 'child_process';
import { pathToFileURL } from 'url';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const VENDORED = pathToFileURL(FileAccess.asFileUri('vs/paradis/contrib/agentBrowser/node/media/chrome-devtools-mcp').fsPath).href;

const PRELUDE = `
const VENDORED = ${JSON.stringify(VENDORED)};
class FakeEmitter {
	listeners = new Map();
	on(event, listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }
	off(event, listener) { this.listeners.set(event, (this.listeners.get(event) ?? []).filter(candidate => candidate !== listener)); }
	emit(event, value) { for (const listener of this.listeners.get(event) ?? []) { listener(value); } }
}
/** 偽の引数。手放した後に中身を読むと、本物と同じように失敗する。 */
const argument = (remoteObject, value) => {
	const arg = { disposed: false, remoteObject: () => remoteObject, dispose: async () => { arg.disposed = true; }, jsonValue: async () => { if (arg.disposed) { throw new Error('Could not find object with given id'); } return value; } };
	return arg;
};
const message = (text, ...args) => ({ type: () => 'log', text: () => text, args: () => args });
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

suite('Paradis vendored chrome-devtools-mcp console arguments', function () {
	// 子の node は、混んだ PC では 6.8MB の third_party/index.js を読むのに数十秒かかることがある
	this.timeout(60_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps every message, the argument values of the latest 200, and says so for older ones', async () => {
		const out = await runInNode(`
			const { ConsoleCollector } = await import(VENDORED + '/build/src/PageCollector.js');
			const { ConsoleFormatter } = await import(VENDORED + '/build/src/formatters/ConsoleFormatter.js');
			const session = Object.assign(new FakeEmitter(), { target: () => ({ _targetId: 't' }) });
			const page = Object.assign(new FakeEmitter(), { _client: () => session, mainFrame: () => undefined });
			const collector = new ConsoleCollector(new FakeEmitter(), collect => ({ console: collect }));
			await collector.init([page]);
			const boom = argument({ type: 'object', subtype: 'error', objectId: 'e', description: 'Error: boom\\n    at a.js:1:1' });
			page.emit('console', message('failed', boom));
			for (let i = 1; i <= 201; i++) {
				page.emit('console', message('row ' + i, argument({ type: 'string' }, 'row ' + i), argument({ type: 'object', objectId: 'o' + i }, { i })));
			}
			const all = collector.getData(page);
			const read = async index => (await ConsoleFormatter.from(all[index], { id: index, fetchDetailedData: true })).toStringDetailed().split('### Arguments')[1].trim();
			return {
				listed: all.length, texts: [all[0].text(), all[1].text(), all[201].text()],
				released: all.filter(item => item.args().some(arg => arg.disposed)).length,
				error: await read(0), old: await read(1), oldestKept: await read(2), latest: await read(201),
			};
		`);
		assert.deepStrictEqual(out, {
			listed: 202,
			texts: ['failed', 'row 1', 'row 201'],
			released: 2,
			error: 'Arg #0: Error: boom\n    at a.js:1:1',
			old: 'Arg #0: row 1\nArg #1: <not kept: only the latest 200 console messages keep their argument values, and this message is older>',
			oldestKept: 'Arg #0: row 2\nArg #1: {"i":2}',
			latest: 'Arg #0: row 201\nArg #1: {"i":201}',
		});
	});

	test('the DevTools session and the sessions under it release their own references too', async () => {
		const out = await runInNode(`
			const { paraCodeReleaseSessionConsoleArguments } = await import(VENDORED + '/paradis/paradisConsoleArguments.js');
			const fakeSession = () => { const session = Object.assign(new FakeEmitter(), { sent: [], send: async (method, params) => { session.sent.push(method + ' ' + params.objectId); throw new Error('gone'); } }); return session; };
			const session = fakeSession(), worker = fakeSession();
			paraCodeReleaseSessionConsoleArguments(session);
			session.emit('sessionattached', worker);
			for (const target of [session, worker]) {
				for (let i = 0; i < 202; i++) {
					target.emit('Runtime.consoleAPICalled', { args: [{ type: 'string', value: 'x' }, { type: 'object', objectId: 'o' + i }] });
				}
			}
			await new Promise(resolve => setTimeout(resolve, 10));
			return { page: session.sent, worker: worker.sent };
		`);
		const sent = ['Runtime.releaseObject o0', 'Runtime.releaseObject o1'];
		assert.deepStrictEqual(out, { page: sent, worker: sent });
	});
});
