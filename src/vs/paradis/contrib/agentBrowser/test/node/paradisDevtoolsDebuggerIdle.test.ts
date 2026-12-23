/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 同梱の chrome-devtools-mcp が、道具の使われない間だけ Debugger を切ることを、vendored のモジュールをそのまま読み込んで
// 確かめる（NOTES.md「vendored chrome-devtools-mcp への変更」）。子の node で動かす理由は paradisDevtoolsVendoredTimeouts.test.ts。

import assert from 'assert';
import { execFile } from 'child_process';
import { pathToFileURL } from 'url';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const VENDORED = pathToFileURL(FileAccess.asFileUri('vs/paradis/contrib/agentBrowser/node/media/chrome-devtools-mcp').fsPath).href;

/** 偽の DebuggerModel と TargetManager。送られた命令を `log` に順に残す。`enableGate` で、有効にする答えを遅らせられる。 */
const PRELUDE = `
const VENDORED = ${JSON.stringify(VENDORED)};
const idle = await import(VENDORED + '/paradis/paradisDebuggerIdle.js');
const { EventEmitter } = await import('node:events');
idle.paraCodeDebuggerIdle.idleMs = 20;
const log = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let enableGate = Promise.resolve();
const fakeModel = name => {
	let enabled = true;
	const say = command => { log.push(name + ':' + command); return Promise.resolve(); };
	return {
		debuggerEnabled: () => enabled,
		enableDebugger: async () => { enabled = true; await say('enable'); },
		disableDebugger: async () => { enabled = false; await say('disable'); },
		agent: { invoke_setSkipAllPauses: async () => { await enableGate; await say('skipPauses'); }, invoke_resume: () => say('resume') },
		target: () => ({ runtimeAgent: () => ({ invoke_setAsyncCallStackDepth: ({ maxDepth }) => say('asyncDepth' + maxDepth) }) }),
	};
};
const connect = () => {
	const universe = {};
	const session = new EventEmitter();
	let observer;
	idle.paraCodeManageDebugger(universe, { observeModels: (_type, o) => { observer = o; } }, undefined, session, 'disconnected', () => 'page');
	return { universe, session, add: model => { observer.modelAdded(model); return model; } };
};
const context = { trace: false, isRunningPerformanceTrace: () => context.trace };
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

suite('Paradis vendored chrome-devtools-mcp idle Debugger', function () {
	// 子の node は、混んだ PC では起動だけで数秒かかることがある
	this.timeout(60_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	test('switches off after the last tool, keeps async stacks, and is back on before the caller continues', async () => {
		const out = await runInNode(`
			const page = connect();
			page.add(fakeModel('main'));
			const finished = idle.paraCodeToolStarted();
			await sleep(60);
			const duringTool = log.splice(0);
			finished(context);
			await sleep(60);
			const afterIdle = log.splice(0);
			const next = idle.paraCodeToolStarted();
			await Promise.all([idle.paraCodeEnsureDebugger(page.universe), idle.paraCodeEnsureDebugger(page.universe)]);
			const backOn = log.splice(0);
			await idle.paraCodeEnsureDebugger(page.universe);
			const alreadyOn = log.splice(0);
			next(context);
			await sleep(60);
			return { duringTool, afterIdle, backOn, alreadyOn, offAgain: log };
		`);
		assert.deepStrictEqual(out, {
			duringTool: [],
			afterIdle: ['main:disable', 'main:asyncDepth32'],
			backOn: ['main:enable', 'main:resume', 'main:skipPauses'],
			alreadyOn: [],
			offAgain: ['main:disable', 'main:asyncDepth32'],
		});
	});

	test('stays on while another tool or a performance trace runs', async () => {
		const out = await runInNode(`
			connect().add(fakeModel('main'));
			const first = idle.paraCodeToolStarted();
			const second = idle.paraCodeToolStarted();
			first(context);
			await sleep(60);
			const secondRunning = log.splice(0);
			context.trace = true;
			second(context);
			await sleep(60);
			const tracing = log.splice(0);
			context.trace = false;
			await sleep(60);
			return { secondRunning, tracing, afterTrace: log };
		`);
		assert.deepStrictEqual(out, { secondRunning: [], tracing: [], afterTrace: ['main:disable', 'main:asyncDepth32'] });
	});

	test('waits for a slow page and does not switch twice when tools overlap', async () => {
		const out = await runInNode(`
			const page = connect();
			page.add(fakeModel('main'));
			await sleep(60);
			log.length = 0;
			let open;
			enableGate = new Promise(resolve => { open = resolve; });
			const tools = [idle.paraCodeToolStarted(), idle.paraCodeToolStarted()];
			let answered = 0;
			const waits = tools.map(() => idle.paraCodeEnsureDebugger(page.universe).then(() => { answered++; }));
			await sleep(30);
			const beforeAnswer = answered;
			open();
			await Promise.all(waits);
			tools[0](context);
			await sleep(60);
			return { beforeAnswer, answered, sent: log };
		`);
		assert.deepStrictEqual(out, { beforeAnswer: 0, answered: 2, sent: ['main:enable', 'main:resume', 'main:skipPauses'] });
	});

	test('covers workers and navigations while off, and forgets a closed page', async () => {
		const out = await runInNode(`
			const page = connect();
			page.add(fakeModel('main'));
			page.session.emit('Runtime.executionContextCreated');
			const whileOn = log.splice(0);
			await sleep(60);
			log.length = 0;
			page.session.emit('Runtime.executionContextCreated');
			const navigated = log.splice(0);
			page.add(fakeModel('worker'));
			await sleep(10);
			const workerAdded = log.splice(0);
			const closed = connect();
			closed.add(fakeModel('closed'));
			closed.session.emit('disconnected');
			await sleep(60);
			return { whileOn, navigated, workerAdded, afterClose: log };
		`);
		assert.deepStrictEqual(out, { whileOn: [], navigated: ['main:asyncDepth32'], workerAdded: ['worker:disable', 'worker:asyncDepth32'], afterClose: [] });
	});

	test('a stack trace switches on only for frames of this page, and answers at the limit with a note', async () => {
		const out = await runInNode(`
			const page = connect();
			page.add(fakeModel('main'));
			await sleep(60);
			log.length = 0;
			const waits = [];
			const read = async (targetId, hasFrames) => {
				const raw = hasFrames ? { callFrames: [], parent: { description: 'await', callFrames: [{ functionName: 'f', url: 'u', lineNumber: 1, columnNumber: 2 }] } } : { callFrames: [] };
				const result = await idle.paraCodeCreateStackTrace(page.universe, targetId, raw, signal => { waits.push(signal ? 'waits' : 'no wait'); return [Promise.resolve(), Promise.reject(new Error('gone'))]; }, () => 'mapped').catch(error => error.message);
				return [result, typeof result === 'object' && idle.paraCodeStackTraceNote(result) !== '', log.splice(0)];
			};
			const finished = idle.paraCodeToolStarted();
			const otherTarget = await read('worker', true);
			const noFrames = await read('page', false);
			let open;
			enableGate = new Promise(resolve => { open = resolve; });
			idle.paraCodeDebuggerIdle.stackWaitMs = 100;
			const start = Date.now();
			const slow = await read('page', true);
			const sameTool = await read('page', true);
			const waitedOnce = Date.now() - start < 190;
			open();
			finished(context);
			idle.paraCodeToolStarted();
			const nextTool = await read('page', true);
			return { otherTarget, noFrames, slow, sameTool, waitedOnce, nextTool, waits: [...new Set(waits)] };
		`);
		const served = { syncFragment: { frames: [] }, asyncFragments: [{ description: 'await', frames: [{ name: 'f', url: 'u', line: 1, column: 2 }] }] };
		assert.deepStrictEqual(out, {
			otherTarget: ['gone', false, []],
			noFrames: ['gone', false, []],
			slow: [served, true, ['main:enable', 'main:resume']],
			sameTool: [served, true, []],
			waitedOnce: true,
			nextTool: ['mapped', false, ['main:skipPauses']],
			waits: ['waits', 'no wait'],
		});
	});

	test('marks a frame DevTools could not map as a position in the served code', async () => {
		const out = await runInNode(`
			const { ConsoleFormatter } = await import(VENDORED + '/build/src/formatters/ConsoleFormatter.js');
			const frame = { name: 'f', url: 'http://localhost/a.ts', line: 1, column: 2 };
			const mapped = { name: 'g', line: 1, column: 2, uiSourceCode: { uiLocation: () => ({ linkText: () => 'a.ts:9:9' }) } };
			const formatter = new ConsoleFormatter({ id: 1, type: 'error', text: 't', isIgnored: () => false, stack: { syncFragment: { frames: [frame, mapped] }, asyncFragments: [] } });
			return formatter.toJSONDetailed().stackTrace.split('\\n').slice(0, 2);
		`);
		assert.deepStrictEqual(out, ['at f (http://localhost/a.ts:2:3, position in the served code)', 'at g (a.ts:9:9)']);
	});
});
