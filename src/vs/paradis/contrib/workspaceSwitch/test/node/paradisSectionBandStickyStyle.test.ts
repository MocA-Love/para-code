/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { readFileSync } from 'fs';
import { AppResourcePath, FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const WORKSPACES_CSS: AppResourcePath = 'vs/paradis/contrib/workspaceSwitch/browser/media/paradisWorkspaceSwitch.css';

/** CSS の規則を（セレクタの一覧, 宣言の本文）の組で読む。コメントと @ 規則の入れ子は使っていない前提。 */
function rules(path: AppResourcePath): { selectors: string[]; body: string }[] {
	const css = readFileSync(FileAccess.asFileUri(path).fsPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
	const result: { selectors: string[]; body: string }[] = [];
	const pattern = /(?<selector>[^{}]+)\{(?<body>[^{}]*)\}/g;
	for (const match of css.matchAll(pattern)) {
		const selectors = match.groups!.selector.split(',').map(selector => selector.trim()).filter(selector => selector.length > 0);
		result.push({ selectors, body: match.groups!.body });
	}
	return result;
}

suite('ParadisWorkspaces section band and sticky scroll', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// 本家の sticky scroll は、最後に貼り付いた行を前の段の下へ押し上げて潜らせる。セクションの見出しの器を透明にすると、
	// 潜ったプロジェクトの名前が見出しに透けて重なる（paracode-202）。貼り付いた見出しの器は、ポインタを乗せても段の地の色のまま
	test('a sticky section header keeps the opaque background of the sticky container', () => {
		const sticky = '.paradis-workspaces-list .monaco-list .monaco-scrollable-element .monaco-tree-sticky-container .monaco-list-row.monaco-tree-sticky-row.paradis-section-band';
		const all = rules(WORKSPACES_CSS);
		const backgroundOf = (selector: string) => all.filter(rule => rule.selectors.includes(selector)).map(rule => /background-color:\s*(?<value>[^;]+)/.exec(rule.body)?.groups?.value.trim());
		assert.deepStrictEqual({
			resting: backgroundOf(sticky),
			hover: backgroundOf(`${sticky}:hover`),
			// 一覧の中の帯の器を透明にする規則は、貼り付いた行より弱い（クラスの数が少ない）ままにする
			clearing: backgroundOf('.paradis-workspaces-list .monaco-list .monaco-list-row.paradis-section-band'),
		}, {
			resting: ['inherit !important'],
			hover: ['inherit !important'],
			clearing: ['transparent !important'],
		});
	});
});
