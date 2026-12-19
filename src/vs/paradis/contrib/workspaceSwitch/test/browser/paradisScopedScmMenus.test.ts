/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISCMProvider, ISCMRepository, ISCMRepositoryMenus } from '../../../../../workbench/contrib/scm/common/scm.js';
import { ParadisScopedScmMenus } from '../../browser/paradisScopedScmMenus.js';

suite('ParadisScopedScmMenus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface IFakeMenus extends ISCMRepositoryMenus, IDisposable {
		readonly provider: string;
		disposed: boolean;
	}

	function setup() {
		const created: IFakeMenus[] = [];
		const removed = store.add(new Emitter<ISCMRepository>());
		const menus = store.add(new ParadisScopedScmMenus(provider => {
			const fake = { provider: provider.id, disposed: false } as unknown as IFakeMenus;
			fake.dispose = () => { fake.disposed = true; };
			created.push(fake);
			return fake;
		}, removed.event));
		const provider = (id: string) => ({ id }) as unknown as ISCMProvider;
		return { created, removed, menus, provider };
	}

	test('drops the menus of a repository that left the space, and gives it fresh menus when it comes back', () => {
		const { created, menus, provider } = setup();
		const parked = provider('parked');
		const active = provider('active');
		const first = menus.getRepositoryMenus(parked);
		const again = menus.getRepositoryMenus(parked);
		menus.getRepositoryMenus(active);

		// スペースを切り替えて、parked が見えなくなった（git 拡張は待避して登録を残す）
		menus.retainOnly(new Set([active]));
		const disposedAfterSwitch = created.map(menu => `${menu.provider}:${menu.disposed}`);

		// 元のスペースへ戻った
		const back = menus.getRepositoryMenus(parked);
		assert.deepStrictEqual({
			sameWhileShown: first === again,
			disposedAfterSwitch,
			freshAfterReturn: back !== first && !(back as IFakeMenus).disposed,
			created: created.length,
		}, {
			sameWhileShown: true,
			disposedAfterSwitch: ['parked:true', 'active:false'],
			freshAfterReturn: true,
			created: 3,
		});
	});

	test('drops the menus of a repository removed from source control, and all of them on dispose', () => {
		const { created, removed, menus, provider } = setup();
		const closed = provider('closed');
		const open = provider('open');
		menus.getRepositoryMenus(closed);
		menus.getRepositoryMenus(open);

		removed.fire({ provider: closed } as unknown as ISCMRepository);
		const afterRemove = created.map(menu => menu.disposed);
		menus.dispose();
		assert.deepStrictEqual({ afterRemove, afterDispose: created.map(menu => menu.disposed) }, {
			afterRemove: [true, false],
			afterDispose: [true, true],
		});
	});
});
