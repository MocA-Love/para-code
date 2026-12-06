/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BrowserViewStorageScope, IBrowserViewSessionOptions } from '../../../../../platform/browserView/common/browserView.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { BrowserEditorInput, BrowserEditorSerializer, IBrowserEditorInputData } from '../../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IBrowserViewWorkbenchService } from '../../../../../workbench/contrib/browserView/common/browserView.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { paradisReserveBrowserViewDuplicate, paradisResolveBrowserSessionOptions, paradisResolveBrowserSessionSelector } from '../../common/paradisBrowserProfileRouting.js';
import { IParadisBrowserProfilesService, ParadisBrowserProfilesService } from '../../electron-browser/paradisBrowserProfilesService.js';
import { PARADIS_BROWSER_PROFILES_STARTER_PHASE, ParadisBrowserProfilesStarter } from '../../electron-browser/paradisBrowserProfilesStarter.js';
import { IParadisBrowserSpaceDefaultsService, ParadisBrowserSpaceDefaultsService } from '../../electron-browser/paradisBrowserSpaceDefaultsService.js';
import { IParadisBrowserScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService, ParadisBindingScope, paradisWorktreeStateKey } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';

const PROFILES_STORAGE_KEY = 'paradis.browser.profiles';
const PROFILE_VIEWS_STORAGE_KEY = 'paradis.browser.profileViews';

const FALLBACK_SCOPE = BrowserViewStorageScope.Global;
const FALLBACK: IBrowserViewSessionOptions = { scope: FALLBACK_SCOPE };

const SPACE_DEFAULTS_STORAGE_KEY = 'paradis.browser.spaceDefaults';
const REPOSITORY = 'repo-shop-web';
const WORKTREE_URI = URI.file('/Users/example/projects/shop-web-checkout');
const WORKTREE = paradisWorktreeStateKey(WORKTREE_URI);

suite('ParadisBrowserProfilesService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(options?: { readonly trusted?: boolean; readonly clearFails?: boolean }) {
		const storage = store.add(new InMemoryStorageService());
		const spaces = createSpaces(storage);
		const cleared: string[] = [];
		const openedViewIds: string[] = [];
		const disposedViewIds: string[] = [];

		const mainProcessService = {
			getChannel: () => ({
				call: async (command: string, arg?: unknown) => {
					if (command === 'clearProfileData') {
						if (options?.clearFails) {
							throw new Error('clearData failed');
						}
						cleared.push(String((arg as unknown[])?.[0]));
						return undefined;
					}
					if (command === 'getProfileStats') {
						return { cookieCount: 0, openViewCount: 0 };
					}
					// resolveViewSession: main はこのビューを知らない、という素直な答え。
					return undefined;
				},
				listen: () => Event.None,
			}),
		} as unknown as IMainProcessService;

		const known = new Map<string, BrowserEditorInput>();
		const browserViewWorkbenchService = {
			onDidChangeBrowserViews: Event.None,
			getKnownBrowserViews: () => known,
			// Upstream 1.137 folded the view id into the data argument.
			getOrCreateLazy: (data: { readonly id: string }) => {
				const id = data.id;
				openedViewIds.push(id);
				const input = {
					onWillDispose: Event.None,
					serialize: () => ({ id }),
					dispose: () => {
						disposedViewIds.push(id);
						known.delete(id);
					},
				} as unknown as BrowserEditorInput;
				known.set(id, input);
				return input;
			},
		} as unknown as IBrowserViewWorkbenchService;

		const editorService = { openEditor: async () => undefined } as unknown as IEditorService;
		const editorGroupsService = { groups: [] } as unknown as IEditorGroupsService;
		const lifecycleService = { willShutdown: false, onWillShutdown: Event.None, when: async () => undefined } as unknown as ILifecycleService;
		const workspaceContextService = { getWorkbenchState: () => WorkbenchState.FOLDER } as unknown as IWorkspaceContextService;
		const workspaceTrustManagementService = {
			isWorkspaceTrusted: () => options?.trusted !== false,
		} as unknown as IWorkspaceTrustManagementService;

		const service = store.add(new ParadisBrowserProfilesService(
			storage,
			mainProcessService,
			browserViewWorkbenchService,
			editorService,
			editorGroupsService,
			lifecycleService,
			workspaceContextService,
			workspaceTrustManagementService,
			new NullLogService(),
			spaces.spaceDefaults,
		));
		return { service, storage, cleared, openedViewIds, disposedViewIds, ...spaces };
	}

	/**
	 * スペースが1つ（shop-web）と、その worktree（feature-checkout）がある状態。ビューの所属と
	 * 「前のセッションから続いているか」はテストが決める。
	 */
	function createSpaces(storage: InMemoryStorageService) {
		const viewScopes = new Map<string, ParadisBindingScope>();
		const carriedOver = new Set<string>();
		const retire = store.add(new Emitter<string>());
		const browserScopeService = {
			resolveScope: (viewId: string) => viewScopes.get(viewId) ?? { kind: 'pending' },
			isCarriedOverView: (viewId: string) => carriedOver.has(viewId),
		} as unknown as IParadisBrowserScopeService;
		const workspaceSwitchService = {
			repositories: [{ id: REPOSITORY, name: 'shop-web', uri: URI.file('/Users/example/projects/shop-web') }],
			onDidRetireScope: retire.event,
		} as unknown as IParadisWorkspaceSwitchService;
		const worktreeService = {
			getDetectedWorktrees: (repositoryId: string) => repositoryId === REPOSITORY
				? [{ repositoryId, name: 'shop-web-checkout', branch: 'feature-checkout', uri: WORKTREE_URI }]
				: [],
			getKnownWorktreeStateKeys: () => [],
			getRepositoryBranch: () => 'main',
		} as unknown as IParadisWorktreeService;
		const spaceDefaults = store.add(new ParadisBrowserSpaceDefaultsService(storage, browserScopeService, workspaceSwitchService, worktreeService));
		return { spaceDefaults, viewScopes, carriedOver, retire };
	}

	test('creating, renaming and re-colouring a profile keeps one persisted ledger', () => {
		const { service, storage } = createService();

		const created = service.create('  TEST  ', '#3fb950');
		assert.ok(created.ok);
		assert.strictEqual(created.profile.name, 'TEST');

		assert.ok(service.rename(created.profile.id, 'PRD').ok);
		service.setColor(created.profile.id, '#a371f7');

		const persisted = JSON.parse(storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!);
		assert.deepStrictEqual(
			persisted.map((entry: { id: string; name: string; color: string }) => ({ id: entry.id, name: entry.name, color: entry.color })),
			[{ id: created.profile.id, name: 'PRD', color: '#a371f7' }],
		);
		// リネームでIDは変わらない = パーティションも変わらない = ログイン状態が残る。
		assert.strictEqual(service.list()[0].id, created.profile.id);
	});

	test('a profile created for an agent is marked so only agent-made profiles can be deleted by agents', () => {
		const { service } = createService();
		const byUser = service.create('USER', '#3fb950');
		const byAgent = service.create('AGENT', '#3fb950', { createdByAgent: true });
		assert.deepStrictEqual(
			[byUser.ok && byUser.profile.createdByAgent, byAgent.ok && byAgent.profile.createdByAgent],
			[undefined, true],
		);
	});

	test('the agent marks come off once the user uses, renames or recolours the profile', () => {
		const { service } = createService();
		const first = service.create('ONE', '#3fb950', { createdByAgent: true, agentOwner: '0123456789abcdef' });
		const second = service.create('TWO', '#3fb950', { createdByAgent: true, agentOwner: '0123456789abcdef' });
		const third = service.create('THREE', '#3fb950', { createdByAgent: true, agentOwner: '0123456789abcdef' });
		assert.ok(first.ok && second.ok && third.ok);
		service.claimForUser(first.profile.id);
		service.rename(second.profile.id, 'TWO renamed');
		service.setColor(third.profile.id, '#a371f7');
		assert.deepStrictEqual(
			service.list().map(entry => [entry.createdByAgent, entry.agentOwner]),
			[[undefined, undefined], [undefined, undefined], [undefined, undefined]],
		);
	});

	test('empty and duplicate names are rejected with a reason instead of creating a profile', () => {
		const { service } = createService();
		service.create('TEST', '#3fb950');

		assert.deepStrictEqual(
			[service.create('   ', '#3fb950').ok, service.create('test', '#3fb950').ok, service.list().length],
			[false, false, 1],
		);
	});

	test('opening in a profile reserves the new view so the router hands it the profile session', async () => {
		const { service, openedViewIds } = createService();
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);

		await service.openInProfile(created.profile.id, 'https://example.com/');
		assert.strictEqual(openedViewIds.length, 1);

		// 実際に upstream が通る経路（モジュールレベルのレジストリ）で確かめる。
		assert.deepStrictEqual(
			paradisResolveBrowserSessionOptions(openedViewIds[0], FALLBACK_SCOPE),
			{ scope: BrowserViewStorageScope.Profile, profileId: created.profile.id },
		);
		// 別のビューIDには一切影響しない（既定のまま）。
		assert.deepStrictEqual(paradisResolveBrowserSessionOptions('some-other-view', FALLBACK_SCOPE), FALLBACK);
	});

	test('duplicating a profile tab reserves the copy in the same profile, and leaves other tabs to upstream', async () => {
		const { service, openedViewIds } = createService();
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);
		await service.openInProfile(created.profile.id, 'https://example.com/');

		const duplicate = paradisReserveBrowserViewDuplicate(openedViewIds[0]);

		assert.deepStrictEqual({
			isNewView: duplicate !== undefined && duplicate !== openedViewIds[0],
			routed: duplicate && paradisResolveBrowserSessionOptions(duplicate, FALLBACK_SCOPE),
			plainTab: paradisReserveBrowserViewDuplicate('some-other-view'),
		}, {
			isNewView: true,
			routed: { scope: BrowserViewStorageScope.Profile, profileId: created.profile.id },
			plainTab: undefined,
		});
	});

	test('a tab whose profile was removed is duplicated in the default session', async () => {
		const { service, openedViewIds } = createService();
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);
		await service.openInProfile(created.profile.id, 'https://example.com/');
		await service.remove(created.profile.id);

		assert.strictEqual(paradisReserveBrowserViewDuplicate(openedViewIds[0]), undefined);
	});

	test('removing a profile drops its view mappings and clears its stored data in main', async () => {
		const { service, storage, cleared, openedViewIds } = createService();
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);
		await service.openInProfile(created.profile.id);
		const viewId = openedViewIds[0];

		await service.remove(created.profile.id);

		assert.deepStrictEqual(
			{
				profiles: service.list().length,
				views: JSON.parse(storage.get(PROFILE_VIEWS_STORAGE_KEY, StorageScope.WORKSPACE)!),
				cleared,
				// 台帳から消えた以上、そのビューは既定のセッションへ戻る（消したプロファイルの
				// パーティションを作り直さない）。
				routed: paradisResolveBrowserSessionOptions(viewId, FALLBACK_SCOPE),
			},
			{ profiles: 0, views: {}, cleared: [created.profile.id], routed: FALLBACK },
		);
	});

	test('a failed clear is reported to the caller, while a failed delete is not', async () => {
		const { service } = createService({ clearFails: true });
		const kept = service.create('KEEP', '#3fb950');
		const removed = service.create('GONE', '#58a6ff');
		assert.ok(kept.ok && removed.ok);

		// 消去だけ（＝ログアウト）の失敗は、ログイン状態が残っていることを利用者へ知らせるために返す。
		await assert.rejects(service.clearProfileData(kept.profile.id));
		// 削除は台帳から消えた時点で完了しているので、main の失敗で操作を失敗にしない。
		await service.remove(removed.profile.id);
		assert.deepStrictEqual(service.list().map(profile => profile.name), ['KEEP']);
	});

	test('a profile written by another window is picked up instead of being overwritten', () => {
		const { service, storage } = createService();
		const mine = service.create('MINE', '#3fb950');
		assert.ok(mine.ok);

		// 別ウィンドウが同じ APPLICATION キーを書いた、という外部変更を再現する。
		const theirs = [
			...JSON.parse(storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!),
			{ id: 'b1c2d3e4f506', name: 'THEIRS', color: '#4daafc', createdAt: 5, lastUsedAt: 5 },
		];
		storage.store(PROFILES_STORAGE_KEY, JSON.stringify(theirs), StorageScope.APPLICATION, StorageTarget.MACHINE, true /* external */);

		// 読み直していないと、この touch() が古い配列で丸ごと上書きして THEIRS を消す。
		service.touch(mine.profile.id);

		assert.deepStrictEqual(
			JSON.parse(storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!)
				.map((entry: { name: string }) => entry.name)
				.sort(),
			['MINE', 'THEIRS'],
		);
	});

	test('a profile added by another window survives even if its change event has not arrived yet', () => {
		const { service, storage } = createService();
		const mine = service.create('MINE', '#3fb950');
		assert.ok(mine.ok);

		// 通知が届く前に他ウィンドウが書いた状態（external を立てない = 購読は反応しない）。
		// 保存直前の読み直しが無いと、この後の touch() が丸ごと後勝ちで THEIRS を消す。
		const theirs = [
			...JSON.parse(storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!),
			{ id: 'b1c2d3e4f506', name: 'THEIRS', color: '#4daafc', createdAt: 5, lastUsedAt: 5 },
		];
		storage.store(PROFILES_STORAGE_KEY, JSON.stringify(theirs), StorageScope.APPLICATION, StorageTarget.MACHINE);

		service.touch(mine.profile.id);

		assert.deepStrictEqual(
			JSON.parse(storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!)
				.map((entry: { name: string }) => entry.name)
				.sort(),
			['MINE', 'THEIRS'],
		);
	});

	test('deleting a profile first closes the tabs still using it', async () => {
		const { service, disposedViewIds, openedViewIds } = createService();
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);
		await service.openInProfile(created.profile.id);

		await service.remove(created.profile.id);

		// 開いたままだと、消した直後に生きたページが同じパーティションへ書き戻し、
		// 台帳にもう無いので二度と消せない孤児になる。
		assert.deepStrictEqual(disposedViewIds, [openedViewIds[0]]);
	});

	test('an untrusted workspace never gets a persistent profile session', async () => {
		const { service, openedViewIds } = createService({ trusted: false });
		// 台帳へは直接作れる（信頼を得たあとに使える）が、開くことは拒否される。
		const created = service.create('TEST', '#3fb950');
		assert.ok(created.ok);

		assert.strictEqual(service.canUseProfiles(), false);
		assert.strictEqual(await service.openInProfile(created.profile.id), undefined);
		assert.strictEqual(openedViewIds.length, 0);
	});

	test('a persisted view mapping is restored, so a profile tab reopens in the same profile', () => {
		// 先に台帳を書いた状態から起動し直す（アプリ再起動後の復元経路）。
		const first = createService();
		const created = first.service.create('TEST', '#3fb950');
		assert.ok(created.ok);

		const profilesJson = first.storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!;
		const restoredStorage = store.add(new InMemoryStorageService());
		restoredStorage.store(PROFILES_STORAGE_KEY, profilesJson, StorageScope.APPLICATION, StorageTarget.MACHINE);
		restoredStorage.store(
			PROFILE_VIEWS_STORAGE_KEY,
			JSON.stringify({ 'restored-view': { scope: 'profile', profileId: created.profile.id }, 'broken-view': { scope: 'nope' } }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);

		const emitter = store.add(new Emitter<void>());
		const service = store.add(new ParadisBrowserProfilesService(
			restoredStorage,
			{ getChannel: () => ({ call: async () => undefined, listen: () => Event.None }) } as unknown as IMainProcessService,
			{
				onDidChangeBrowserViews: emitter.event,
				getKnownBrowserViews: () => new Map<string, BrowserEditorInput>(),
			} as unknown as IBrowserViewWorkbenchService,
			{ openEditor: async () => undefined } as unknown as IEditorService,
			{ groups: [] } as unknown as IEditorGroupsService,
			{ willShutdown: false, onWillShutdown: Event.None, when: async () => undefined } as unknown as ILifecycleService,
			{ getWorkbenchState: () => WorkbenchState.FOLDER } as unknown as IWorkspaceContextService,
			{ isWorkspaceTrusted: () => true } as unknown as IWorkspaceTrustManagementService,
			new NullLogService(),
			createSpaces(restoredStorage).spaceDefaults,
		));

		assert.deepStrictEqual(
			[
				paradisResolveBrowserSessionOptions('restored-view', FALLBACK_SCOPE),
				// 壊れた1件は捨てられ、既定へ落ちるだけ（他の行は生きている）。
				paradisResolveBrowserSessionOptions('broken-view', FALLBACK_SCOPE),
			],
			[{ scope: BrowserViewStorageScope.Profile, profileId: created.profile.id }, FALLBACK],
		);
		assert.strictEqual(service.list().length, 1);
	});

	test('the starter registers the router before restore, so tabs saved by paracode-199 reopen in their profile', () => {
		// paracode-199 が保存した形: タブ（エディタの直列化）は upstream のセッションだけを持ち、プロファイルは
		// viewId の対応表にある。直列化に scope: profile が残っていても upstream は読まずに既定へ戻す。
		const first = createService();
		const created = first.service.create('TEST', '#3fb950');
		assert.ok(created.ok);
		const profileId = created.profile.id;
		const storage = store.add(new InMemoryStorageService());
		storage.store(PROFILES_STORAGE_KEY, first.storage.get(PROFILES_STORAGE_KEY, StorageScope.APPLICATION)!, StorageScope.APPLICATION, StorageTarget.MACHINE);
		first.service.dispose(); // 前回の起動のルーターを外す
		storage.store(PROFILE_VIEWS_STORAGE_KEY, JSON.stringify({ 'saved-global': { scope: 'profile', profileId }, 'saved-profile': { scope: 'profile', profileId } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const savedEditors = [
			JSON.stringify({ id: 'saved-global', url: 'https://example.com/a', session: { scope: 'global' } }),
			JSON.stringify({ id: 'saved-profile', url: 'https://example.com/b', session: { scope: 'profile', profileId } }),
			JSON.stringify({ id: 'saved-plain', url: 'https://example.com/c', session: { scope: 'global' } }),
		];

		const restored: IBrowserEditorInputData[] = [];
		const browserViewWorkbenchService = {
			onDidChangeBrowserViews: Event.None,
			getKnownBrowserViews: () => new Map<string, BrowserEditorInput>(),
			getOrCreateLazy: (data: IBrowserEditorInputData) => {
				restored.push(data);
				return {} as BrowserEditorInput;
			},
		} as unknown as IBrowserViewWorkbenchService;
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IParadisBrowserProfilesService)?.[1];
		assert.ok(descriptor);
		const instantiationService = store.add(new InstantiationService(new ServiceCollection(
			[IParadisBrowserProfilesService, descriptor],
			[IStorageService, storage],
			[IMainProcessService, { getChannel: () => ({ call: async () => undefined, listen: () => Event.None }) }],
			[IBrowserViewWorkbenchService, browserViewWorkbenchService],
			[IEditorService, { openEditor: async () => undefined }],
			[IEditorGroupsService, { groups: [] }],
			[ILifecycleService, { willShutdown: false, onWillShutdown: Event.None, when: async () => undefined }],
			[IWorkspaceContextService, { getWorkbenchState: () => WorkbenchState.FOLDER }],
			[IWorkspaceTrustManagementService, { isWorkspaceTrusted: () => true }],
			[ILogService, new NullLogService()],
			[IParadisBrowserSpaceDefaultsService, createSpaces(storage).spaceDefaults],
		), true));

		// 実際の起動では起動役（BlockRestore）がエディタの読み込みより先に作られる（workbench.ts の startRegistries →
		// renderWorkbench → restore）。ここでは、ルーターが引かれるのはビューを作るときだけで、読み込みの順には
		// 依らないことも合わせて確かめるため、読み込みを先に置く。
		// 1. エディタの復元（直列化からの読み込み）
		const serializer = new BrowserEditorSerializer();
		for (const saved of savedEditors) {
			serializer.deserialize(instantiationService, saved);
		}
		// 2. 起動役（復元より前の段階）がサービスを起こす
		instantiationService.createInstance(ParadisBrowserProfilesStarter);
		// 3. 見えているタブの作り直し。upstream が解決したセッションにルーターを当てる
		const resolved = restored.map(data => paradisResolveBrowserSessionSelector(data.id, { scope: BrowserViewStorageScope.Global }));

		assert.deepStrictEqual(
			{
				phaseBeforeRestore: PARADIS_BROWSER_PROFILES_STARTER_PHASE < WorkbenchPhase.AfterRestored,
				revivedSessions: restored.map(data => data.session),
				resolved,
			},
			{
				phaseBeforeRestore: true,
				revivedSessions: [{ scope: BrowserViewStorageScope.Global }, undefined, { scope: BrowserViewStorageScope.Global }],
				resolved: [
					{ scope: BrowserViewStorageScope.Profile, profileId },
					{ scope: BrowserViewStorageScope.Profile, profileId },
					{ scope: BrowserViewStorageScope.Global },
				],
			},
		);
	});

	test('a new tab takes its space\'s default, a worktree inherits the main tree\'s, and restored or unplaced tabs do not', () => {
		const { service, storage, spaceDefaults, viewScopes, carriedOver } = createService();
		const work = service.create('Work', '#3fb950');
		assert.ok(work.ok);
		spaceDefaults.setDefault(REPOSITORY, { kind: 'profile', profileId: work.profile.id });
		viewScopes.set('new-in-repository', { kind: 'managed', stateKey: REPOSITORY });
		viewScopes.set('new-in-worktree', { kind: 'managed', stateKey: WORKTREE });
		viewScopes.set('restored', { kind: 'managed', stateKey: REPOSITORY });
		carriedOver.add('restored');

		const profileSession = { scope: BrowserViewStorageScope.Profile, profileId: work.profile.id };
		assert.deepStrictEqual({
			routed: ['new-in-repository', 'new-in-worktree', 'restored', 'not-placed-yet'].map(viewId => paradisResolveBrowserSessionOptions(viewId, FALLBACK_SCOPE)),
			// 当てた既定は対応表にも書く（再起動で復元したときも同じプロファイルで開き直すため）。
			views: Object.keys(JSON.parse(storage.get(PROFILE_VIEWS_STORAGE_KEY, StorageScope.WORKSPACE)!)).sort(),
			labels: [spaceDefaults.getSpaceLabel(REPOSITORY), spaceDefaults.getSpaceLabel(WORKTREE)],
		}, {
			routed: [profileSession, profileSession, FALLBACK, FALLBACK],
			views: ['new-in-repository', 'new-in-worktree'],
			labels: ['shop-web / main', 'shop-web / feature-checkout'],
		});
	});

	test('a worktree\'s own default wins, and unpinning falls back to the main tree and then to the setting', () => {
		const { spaceDefaults } = createService();
		spaceDefaults.setDefault(REPOSITORY, { kind: 'scope', scope: BrowserViewStorageScope.Workspace });
		spaceDefaults.setDefault(WORKTREE, { kind: 'scope', scope: BrowserViewStorageScope.Ephemeral });
		const own = spaceDefaults.getDefault(WORKTREE);
		spaceDefaults.setDefault(WORKTREE, undefined);
		const inherited = spaceDefaults.getDefault(WORKTREE);
		spaceDefaults.setDefault(REPOSITORY, undefined);
		assert.deepStrictEqual([own, inherited, spaceDefaults.getDefault(WORKTREE)], [
			{ target: { kind: 'scope', scope: BrowserViewStorageScope.Ephemeral }, inherited: false },
			{ target: { kind: 'scope', scope: BrowserViewStorageScope.Workspace }, inherited: true },
			undefined,
		]);
	});

	test('an untrusted workspace ignores the space default', () => {
		const { spaceDefaults, viewScopes } = createService({ trusted: false });
		spaceDefaults.setDefault(REPOSITORY, { kind: 'scope', scope: BrowserViewStorageScope.Workspace });
		viewScopes.set('new-in-repository', { kind: 'managed', stateKey: REPOSITORY });
		assert.deepStrictEqual(paradisResolveBrowserSessionOptions('new-in-repository', FALLBACK_SCOPE), FALLBACK);
	});

	test('deleting a profile or retiring a space removes the defaults that depend on it', async () => {
		const { service, storage, spaceDefaults, viewScopes, retire } = createService();
		const work = service.create('Work', '#3fb950');
		assert.ok(work.ok);
		spaceDefaults.setDefault(REPOSITORY, { kind: 'profile', profileId: work.profile.id });
		spaceDefaults.setDefault(WORKTREE, { kind: 'scope', scope: BrowserViewStorageScope.Ephemeral });

		await service.remove(work.profile.id);
		viewScopes.set('new-in-repository', { kind: 'managed', stateKey: REPOSITORY });
		const afterRemove = {
			table: JSON.parse(storage.get(SPACE_DEFAULTS_STORAGE_KEY, StorageScope.WORKSPACE)!),
			routed: paradisResolveBrowserSessionOptions('new-in-repository', FALLBACK_SCOPE),
		};
		retire.fire(WORKTREE);

		assert.deepStrictEqual({ afterRemove, afterRetire: storage.get(SPACE_DEFAULTS_STORAGE_KEY, StorageScope.WORKSPACE) }, {
			afterRemove: {
				table: { [WORKTREE]: { kind: 'scope', scope: BrowserViewStorageScope.Ephemeral } },
				routed: FALLBACK,
			},
			afterRetire: undefined,
		});
	});
});
