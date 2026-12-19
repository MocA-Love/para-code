/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenu, IMenuService, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { SCMRepositoryMenus } from '../../../../../workbench/contrib/scm/browser/menus.js';
import { ISCMArtifact, ISCMArtifactGroup } from '../../../../../workbench/contrib/scm/common/artifact.js';
import { ISCMProvider, ISCMRepository, ISCMRepositoryMenus } from '../../../../../workbench/contrib/scm/common/scm.js';
import { ParadisScopedScmMenus } from '../../browser/paradisScopedScmMenus.js';

suite('ParadisScopedScmMenus', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	interface IFakeMenu {
		readonly name: string;
		disposed: boolean;
	}

	/** upstream の SCMRepositoryMenus と同じく、dispose で右クリックと artifact のメニューを捨てない偽物。 */
	class FakeRepositoryMenus implements IDisposable {
		disposed = false;
		readonly menus: IFakeMenu[] = [];
		constructor(readonly provider: string) { }
		private menu(name: string): IMenu {
			const menu: IFakeMenu = { name, disposed: false };
			this.menus.push(menu);
			return { dispose: () => { menu.disposed = true; } } as unknown as IMenu;
		}
		getRepositoryContextMenu(): IMenu { return this.menu('context'); }
		getArtifactGroupMenu(): IMenu { return this.menu('artifact-group'); }
		getArtifactMenu(): IMenu { return this.menu('artifact'); }
		getResourceGroupMenu(): IMenu { return this.menu('resource-group'); }
		dispose(): void { this.disposed = true; }
	}

	function setup() {
		const created: FakeRepositoryMenus[] = [];
		const inScope = new Set<string>();
		const removed = store.add(new Emitter<ISCMRepository>());
		const menus = store.add(new ParadisScopedScmMenus(provider => {
			const fake = new FakeRepositoryMenus(provider.id);
			created.push(fake);
			return fake as unknown as ISCMRepositoryMenus & IDisposable;
		}, removed.event, provider => inScope.has(provider.id)));
		const provider = (id: string) => ({ id }) as unknown as ISCMProvider;
		return { created, inScope, removed, menus, provider };
	}

	const repository = {} as ISCMRepository;
	const group = {} as ISCMArtifactGroup;
	const artifact = {} as ISCMArtifact;

	test('drops the menus of a repository that left the space, including the ones upstream does not dispose, and gives it fresh menus when it comes back', () => {
		const { created, inScope, menus, provider } = setup();
		const parked = provider('parked');
		const active = provider('active');
		inScope.add('parked').add('active');
		const first = menus.getRepositoryMenus(parked);
		const again = menus.getRepositoryMenus(parked);
		first.getRepositoryContextMenu(repository);
		first.getArtifactGroupMenu(group);
		first.getArtifactMenu(group, artifact);
		first.getResourceGroupMenu({} as never);
		menus.getRepositoryMenus(active);

		// スペースを切り替えて、parked が見えなくなった（git 拡張は待避して登録を残す）
		inScope.delete('parked');
		menus.retainInScope();
		const afterSwitch = created.map(menu => ({ provider: menu.provider, disposed: menu.disposed, menus: menu.menus.map(item => `${item.name}:${item.disposed}`) }));

		// 元のスペースへ戻った
		inScope.add('parked');
		const back = menus.getRepositoryMenus(parked);
		assert.deepStrictEqual({ sameWhileShown: first === again, afterSwitch, freshAfterReturn: back !== first, created: created.map(menu => `${menu.provider}:${menu.disposed}`) }, {
			sameWhileShown: true,
			afterSwitch: [
				// resource-group は upstream の dispose が捨てる（偽物では数えない）
				{ provider: 'parked', disposed: true, menus: ['context:true', 'artifact-group:true', 'artifact:true', 'resource-group:false'] },
				{ provider: 'active', disposed: false, menus: [] },
			],
			freshAfterReturn: true,
			created: ['parked:true', 'active:false', 'parked:false'],
		});
	});

	test('a switch drops the menus only after the view settled, so switching straight back keeps them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { created, inScope, menus, provider } = setup();
		const repo = provider('repo');
		inScope.add('repo');
		const first = menus.getRepositoryMenus(repo);

		inScope.delete('repo');
		menus.scheduleRetainInScope();
		inScope.add('repo');
		await timeout(10_000);
		const keptAfterQuickReturn = menus.getRepositoryMenus(repo) === first && !created[0].disposed;

		inScope.delete('repo');
		menus.scheduleRetainInScope();
		const beforeDelay = created[0].disposed;
		await timeout(10_000);
		assert.deepStrictEqual({ keptAfterQuickReturn, beforeDelay, afterDelay: created[0].disposed }, { keptAfterQuickReturn: true, beforeDelay: false, afterDelay: true });
	}));

	test('with the real SCMRepositoryMenus, dropped title menus stop following menu changes and the fresh ones follow them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IContextKeyService, store.add(new ContextKeyService(new TestConfigurationService())));
		instantiationService.stub(IMenuService, store.add(new MenuService(NullCommandService, new MockKeybindingService(), store.add(new InMemoryStorageService()))));
		const scmProvider = new class extends mock<ISCMProvider>() {
			override readonly providerId = 'git';
			override readonly rootUri = URI.file('/repo');
			override readonly groups = [];
			override readonly onDidChangeResourceGroups = Event.None;
			override readonly contextValue = constObservable(undefined);
		}();
		let inScope = true;
		const menus = store.add(new ParadisScopedScmMenus(provider => instantiationService.createInstance(SCMRepositoryMenus, provider), Event.None, () => inScope));

		const first = menus.getRepositoryMenus(scmProvider);
		let firstChanges = 0;
		store.add(first.titleMenu.onDidChangeTitle(() => firstChanges++));
		inScope = false;
		menus.retainInScope();
		inScope = true;
		const second = menus.getRepositoryMenus(scmProvider);
		let secondChanges = 0;
		store.add(second.titleMenu.onDidChangeTitle(() => secondChanges++));

		const item = MenuRegistry.appendMenuItem(MenuId.SCMTitle, { command: { id: 'paradis.test.scopedScmTitle', title: 'Scoped SCM Title' }, group: 'navigation' });
		await timeout(500);
		const result = {
			fresh: second !== first,
			firstChanges,
			secondChanges,
			secondShowsIt: second.titleMenu.actions.some(action => action.id === 'paradis.test.scopedScmTitle'),
		};
		item.dispose();
		await timeout(500);
		assert.deepStrictEqual(result, { fresh: true, firstChanges: 0, secondChanges: 1, secondShowsIt: true });
	}));

	test('menus asked for a repository out of the space are dropped again a little later', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { created, menus, provider } = setup();
		// ビューの古い行が、見えなくなったリポジトリのメニューを取り直した
		menus.getRepositoryMenus(provider('stale'));
		const before = created.map(menu => menu.disposed);
		await timeout(10_000);
		assert.deepStrictEqual({ before, after: created.map(menu => menu.disposed) }, { before: [false], after: [true] });
	}));

	test('drops the menus of a repository removed from source control, and all of them on dispose', () => {
		const { created, inScope, removed, menus, provider } = setup();
		inScope.add('closed').add('open');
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
