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
const FOCUS_RING_CSS: AppResourcePath = 'vs/paradis/contrib/focusRing/browser/media/paradisFocusRing.css';
const SPACE_SECTIONS_CSS: AppResourcePath = 'vs/paradis/contrib/workspaceSwitch/browser/media/paradisSpaceSections.css';
const TREE_CSS: AppResourcePath = 'vs/base/browser/ui/tree/media/tree.css';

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

/** セレクタの詳細度のうち、クラス・属性・疑似クラスの数（このファイルの比較では id と要素名を使わない）。:not() は中身を数える。 */
function specificity(selector: string): number {
	const withoutNot = selector.replace(/:not\(/g, '(');
	return (withoutNot.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
}

suite('ParadisWorkspaces section band and sticky scroll', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// 本家の sticky scroll は、最後に貼り付いた行を前の段の下へ押し上げて潜らせる。セクションの見出しの器を透明にすると、
	// 潜ったプロジェクトの名前が見出しに透けて重なる（paracode-202）。貼り付いた見出しの器は、段の地の色を継ぐ規則が
	// 帯の器を透明にする fork の規則と、本家のポインタの塗り（どちらも !important）よりクラスの数で勝っていなければならない
	test('a sticky section header keeps the opaque background of the sticky container', () => {
		const backgroundRules = (path: AppResourcePath, value: RegExp) => rules(path)
			.filter(rule => value.test(rule.body))
			.flatMap(rule => rule.selectors);
		const sticky = backgroundRules(WORKSPACES_CSS, /background-color:\s*inherit\s*!important/)
			.filter(selector => selector.includes('.monaco-tree-sticky-row') && selector.includes('.paradis-section-band'));
		// 帯の器を透明にする規則（fork のどのファイルでも）と、本家の貼り付いた行のポインタの塗り
		const competing = [
			...[WORKSPACES_CSS, FOCUS_RING_CSS, SPACE_SECTIONS_CSS].flatMap(path => backgroundRules(path, /background-color:\s*transparent\s*!important/))
				.filter(selector => /\.paradis-section-band/.test(selector) && !selector.includes('.monaco-tl-row')),
			...backgroundRules(TREE_CSS, /background-color:[^;]*!important/).filter(selector => selector.includes('.monaco-tree-sticky-row:hover')),
		];
		const weakest = Math.min(...sticky.map(specificity));
		assert.deepStrictEqual({
			stickyRules: sticky.length,
			competingRules: competing.length > 1,
			beaten: competing.filter(selector => specificity(selector) >= weakest),
		}, {
			stickyRules: 1,
			competingRules: true,
			beaten: [],
		});
	});
});
