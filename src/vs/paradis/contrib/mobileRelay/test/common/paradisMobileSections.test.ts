/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisParseWorkspaceSections } from '../../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { paradisMobileProjectSectionOf, paradisMobileSpaceSectionOf, paradisMobileWorkspaceColor, paradisOnDidChangeMobileSections } from '../../common/paradisMobileSections.js';

suite('paradisMobileSections (state.sections.v1)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('どちらのセクションのサービスが変わっても知らせ、外したら知らせない', () => {
		const workspaceSections = store.add(new Emitter<void>());
		const spaceSections = store.add(new Emitter<void>());
		let calls = 0;
		const subscription = paradisOnDidChangeMobileSections({ workspaceSections: { onDidChange: workspaceSections.event }, spaceSections: { onDidChange: spaceSections.event } }, () => calls++);
		workspaceSections.fire();
		spaceSections.fire();
		const whileSubscribed = calls;
		subscription.dispose();
		workspaceSections.fire();
		spaceSections.fire();
		assert.deepStrictEqual({ whileSubscribed, afterDispose: calls }, { whileSubscribed: 2, afterDispose: 2 });
	});

	test('色はパレット id を hex にし、hex はそのまま、知らない値と空は送らない', () => {
		assert.deepStrictEqual(
			['slate', 'indigo', 'blue', '#0969DA', 'chartreuse', '', undefined].map(paradisMobileWorkspaceColor),
			['#64748b', '#6366f1', '#3b82f6', '#0969da', undefined, undefined, undefined],
		);
	});

	test('プロジェクトのセクションは割り当てから引き、色を hex にする。未分類・色なしも区別する', () => {
		const state = paradisParseWorkspaceSections(JSON.stringify({
			sections: [{ id: 'work', name: '仕事', color: 'slate' }, { id: 'hobby', name: '趣味' }],
			assignments: { repoA: 'work', repoB: 'hobby' },
		}));
		assert.deepStrictEqual(
			['repoA', 'repoB', 'repoC'].map(id => paradisMobileProjectSectionOf(state, id)),
			[{ id: 'work', name: '仕事', color: '#64748b' }, { id: 'hobby', name: '趣味' }, undefined],
		);
	});

	test('スペースのセクションは id から名前を引く。セクションなし・消えた id は undefined', () => {
		const sections = [{ id: 's1', name: '進行中' }, { id: 's2', name: 'レビュー待ち' }];
		assert.deepStrictEqual(
			['s2', undefined, 'gone'].map(id => paradisMobileSpaceSectionOf(sections, id)),
			[{ id: 's2', name: 'レビュー待ち' }, undefined, undefined],
		);
	});
});
