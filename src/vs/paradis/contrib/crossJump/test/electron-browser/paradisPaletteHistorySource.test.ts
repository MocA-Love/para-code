/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IParadisSessionIndexSearchResult } from '../../../agentActivity/common/paradisSessionIndex.js';
import { ParadisSessionIndexController } from '../../../agentActivity/electron-browser/paradisSessionIndexController.js';
import { IParadisResumeSession } from '../../../sessionResume/common/paradisSessionResume.js';
import { IParadisWorkspaceSwitchService, IParadisWorktreeService } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { ParadisPaletteHistorySource, paradisForgetPaletteHistory } from '../../electron-browser/paradisPaletteHistorySource.js';

function session(catalogId: string, title: string): IParadisResumeSession {
	return { catalogId, id: catalogId, agent: 'claude', title, preview: title, cwd: '/repo', spaceStateKey: 'repo', spaceName: 'repo', currentSpace: true, updatedAt: 1, archived: false };
}

/** 一覧の取得（client.list）と全文索引の検索を差し替えた、パレットの履歴の取り口。 */
function createSource(list: () => Promise<readonly IParadisResumeSession[]>, indexSearch?: (query: string) => Promise<IParadisSessionIndexSearchResult | undefined>, mayStillExist = false): ParadisPaletteHistorySource {
	const indexController = { search: async (query: string) => indexSearch?.(query), dispose() { } };
	const instantiationService = {
		createInstance: (ctor: unknown) => ctor === ParadisSessionIndexController ? indexController : { list, adoptHosts() { }, mayStillExist: () => mayStillExist },
	} as unknown as IInstantiationService;
	return new ParadisPaletteHistorySource(
		instantiationService,
		{ repositories: [], activeStateKey: undefined, onDidChangeRepositories: Event.None } as unknown as IParadisWorkspaceSwitchService,
		{ initializationBarrier: Promise.resolve(), getWorktrees: () => [], onDidChangeWorktrees: Event.None } as unknown as IParadisWorktreeService,
		new NullLogService(),
	);
}

suite('ParadisPaletteHistorySource', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => paradisForgetPaletteHistory());
	teardown(() => paradisForgetPaletteHistory());

	test('a failed list ends the loading state and tells the palette', async () => {
		const source = store.add(createSource(async () => { throw new Error('unreachable host'); }));
		let changes = 0;
		store.add(source.onDidChange(() => changes++));
		source.load();
		const before = source.state;
		await timeout(0);
		assert.deepStrictEqual({ before, after: source.state, changes, loaded: source.loaded }, { before: 'loading', after: 'failed', changes: 1, loaded: false });
	});

	test('a list that arrives after the palette closed is kept for the next palette but does not fire', async () => {
		const deferred = new DeferredPromise<readonly IParadisResumeSession[]>();
		const first = createSource(() => deferred.p);
		let changes = 0;
		const listener = first.onDidChange(() => changes++);
		first.load();
		first.dispose();
		listener.dispose();
		await deferred.complete([session('a', 'past session')]);
		await timeout(0);
		const next = store.add(createSource(async () => []));
		assert.deepStrictEqual({ changes, nextState: next.state, nextSessions: next.current?.sessions.map(entry => entry.catalogId) }, { changes: 0, nextState: 'ready', nextSessions: ['a'] });
	});

	test('confirms a picked session with the list of now, and gives up only when it is known to be gone', async () => {
		const confirm = async (list: () => Promise<readonly IParadisResumeSession[]>, mayStillExist: boolean) => {
			paradisForgetPaletteHistory();
			return (await store.add(createSource(list, undefined, mayStillExist)).confirm(session('a', 'as picked')))?.session.title;
		};
		assert.deepStrictEqual({
			listed: await confirm(async () => [session('a', 'as it is now')], true),
			// 上限の件数から押し出された・そのマシンだけが答えなかった
			unknown: await confirm(async () => [session('b', 'other')], true),
			gone: await confirm(async () => [session('b', 'other')], false),
			failed: await confirm(async () => { throw new Error('unreachable host'); }, true),
		}, { listed: 'as it is now', unknown: 'as picked', gone: undefined, failed: undefined });
	});

	test('body matches come from the full-text index only for the current query', async () => {
		const source = store.add(createSource(async () => [session('a', 'title only'), session('b', 'other')], async () => ({
			terms: ['sunflower'],
			uncovered: [],
			matches: [{ catalogId: 'b', matchCount: 1, snippet: 'a sunflower field', terms: [0] }],
		})));
		source.load();
		await timeout(0);
		source.setQuery('sunflower');
		await timeout(300);
		const matched = [...source.bodyMatches('sunflower')];
		source.setQuery('other');
		assert.deepStrictEqual({ matched, stale: source.bodyMatches('other').size }, { matched: [['b', { snippet: 'a sunflower field' }]], stale: 0 });
	});
});
