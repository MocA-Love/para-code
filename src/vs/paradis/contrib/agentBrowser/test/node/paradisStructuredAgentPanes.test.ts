/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../../common/paradisAgentBrowser.js';
import { paradisParseAgentTabScopeKey } from '../../common/paradisAgentTabScope.js';
import { ParadisStructuredAgentPanes } from '../../node/paradisStructuredAgentPanes.js';

const OWN_PID = 100;

suite('Paradis structured agent panes', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('トークンは乱数で子の環境変数にだけ出し、lease は本物の終わりで外れて戻らない', () => {
		const table = new ParadisStructuredAgentPanes(OWN_PID);
		const released: string[] = [];
		const listener = table.onDidRelease(token => released.push(token));
		const first = table.register();
		const second = table.register();
		const token = first.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const lease = table.leaseOf(token)!;
		const before = { has: table.has(token), current: table.isLeaseCurrent(lease), shell: table.shellOf(token), shells: table.shells() };
		first.dispose();
		first.dispose();
		assert.deepStrictEqual({
			env: Object.keys(first.env()),
			// 引数・ログ・保存へ流れがちな形（JSON にした身元）にトークンが出ない
			serialized: JSON.stringify(first).includes(token),
			shape: /^structured-[A-Za-z0-9_-]{43}$/.test(token) && token.length <= 200 && paradisParseAgentTabScopeKey(token).tabId === undefined,
			distinct: token !== second.env()[PARADIS_PANE_TOKEN_ENV_VAR],
			before,
			after: { has: table.has(token), current: table.isLeaseCurrent(lease), lease: table.leaseOf(token), shell: table.shellOf(token) },
			released: released.length,
		}, {
			env: [PARADIS_PANE_TOKEN_ENV_VAR],
			serialized: false,
			shape: true,
			distinct: true,
			before: { has: true, current: true, shell: { token }, shells: [] },
			after: { has: false, current: false, lease: undefined, shell: undefined },
			released: 1,
		});
		second.dispose();
		listener.dispose();
		table.dispose();
	});

	test('子の PID は 1 回だけ載せられ、1 以下・Para Code 自身・ペインのシェル・ほかの子の PID は断る', () => {
		const table = new ParadisStructuredAgentPanes(OWN_PID, pid => pid === 300);
		const child = table.register();
		const other = table.register();
		const token = child.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		const attempts = [child.attach(1), child.attach(OWN_PID), child.attach(300), child.attach(1.5), child.attach(500), child.attach(501), other.attach(500), other.attach(510)];
		child.dispose();
		assert.deepStrictEqual({ attempts, afterExit: [child.attach(520), table.hasPid(500), table.shells().map(shell => shell.shellPid)] }, {
			attempts: [false, false, false, false, true, false, false, true],
			afterExit: [false, false, [510]],
		});
		assert.strictEqual(table.shellOf(token), undefined);
		other.dispose();
		table.dispose();
	});
});
