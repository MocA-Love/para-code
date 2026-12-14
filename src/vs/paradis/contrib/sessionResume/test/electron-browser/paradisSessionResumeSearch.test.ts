/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IParadisSessionIndexSearchResult } from '../../../agentActivity/common/paradisSessionIndex.js';
import { IParadisResumeSearchResult, IParadisResumeSession, ParadisResumeAgent } from '../../common/paradisSessionResume.js';
import { paradisSearchResumeSessions } from '../../electron-browser/paradisSessionResumeSearch.js';

function session(id: string, agent: ParadisResumeAgent, title: string): IParadisResumeSession {
	return { catalogId: `c-${id}`, id, agent, title, preview: title, cwd: '/work/repo', spaceStateKey: 's', spaceName: 'S', currentSpace: false, updatedAt: 1, archived: false };
}

suite('paradisSearchResumeSessions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const sessions = [session('claude', 'claude', 'Login screen'), session('opencode', 'opencode', 'Refactor'), session('agy', 'antigravity', 'Docs')];

	test('searches the bodies the index does not cover (OpenCode, Antigravity CLI) the old way, and everything the old way when the index is off', async () => {
		const legacyCalls: string[][] = [];
		const legacy = {
			search: async (_query: string, catalogIds: readonly string[]): Promise<readonly IParadisResumeSearchResult[]> => {
				legacyCalls.push([...catalogIds]);
				return catalogIds.filter(id => id !== 'c-agy').map(catalogId => ({ catalogId, matchCount: 1, snippet: 'timeout の話', source: 'conversation' as const }));
			},
		};
		const indexed: IParadisSessionIndexSearchResult = { terms: ['timeout'], uncovered: ['c-opencode', 'c-agy'], matches: [{ catalogId: 'c-claude', terms: [0], matchCount: 2, snippet: 'timeout を直す' }] };
		const on = await paradisSearchResumeSessions({ search: async () => indexed }, legacy, sessions, 'timeout');
		const onCalls = legacyCalls.splice(0);
		const off = await paradisSearchResumeSessions({ search: async () => undefined }, legacy, sessions, 'timeout');
		const offCalls = legacyCalls.splice(0);
		const paletteOff = await paradisSearchResumeSessions({ search: async () => undefined }, legacy, sessions, 'timeout', { indexOnly: true });
		assert.deepStrictEqual({ on, onCalls, off: off?.map(match => match.catalogId), offCalls, paletteOff, paletteCalls: legacyCalls }, {
			on: [
				{ catalogId: 'c-claude', matchCount: 2, snippet: 'timeout を直す', source: 'conversation' },
				{ catalogId: 'c-opencode', matchCount: 1, snippet: 'timeout の話', source: 'conversation' },
			],
			onCalls: [['c-opencode', 'c-agy']],
			off: ['c-claude', 'c-opencode'],
			offCalls: [['c-claude', 'c-opencode', 'c-agy']],
			paletteOff: undefined,
			paletteCalls: [],
		});
	});

	test('does not read every conversation for the palette while the index is not built, keeps the index matches when the old way fails, and passes the caller', async () => {
		const calls: string[] = [];
		const legacy = {
			search: async (_query: string, catalogIds: readonly string[], caller?: string): Promise<readonly IParadisResumeSearchResult[]> => {
				calls.push(`${caller}:${catalogIds.join(',')}`);
				throw new Error('read failed');
			},
		};
		// 索引がまだ無い（語が返らず、全部が入っていない）
		const notBuilt = await paradisSearchResumeSessions({ search: async () => ({ terms: [], uncovered: sessions.map(value => value.catalogId), matches: [] }) }, legacy, sessions, 'timeout', { indexOnly: true });
		const errors: string[] = [];
		const indexed: IParadisSessionIndexSearchResult = { terms: ['timeout'], uncovered: ['c-opencode', 'c-agy'], matches: [{ catalogId: 'c-claude', terms: [0], matchCount: 2, snippet: 'timeout を直す' }] };
		const failed = await paradisSearchResumeSessions({ search: async () => indexed }, legacy, sessions, 'timeout', {
			indexOnly: true, caller: 'palette', legacyFilter: value => value.agent === 'opencode', onLegacyError: error => errors.push(String(error)),
		});
		assert.deepStrictEqual({ notBuilt, failed: failed?.map(match => match.catalogId), calls, errors }, {
			notBuilt: undefined,
			failed: ['c-claude'],
			calls: ['palette:c-opencode'],
			errors: ['Error: read failed'],
		});
	});
});
