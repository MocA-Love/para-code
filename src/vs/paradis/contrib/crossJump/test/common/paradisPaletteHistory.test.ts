/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisResumeSession } from '../../../sessionResume/common/paradisSessionResume.js';
import { IParadisPaletteHistoryRow, paradisPaletteHistoryDescription, paradisPaletteHistoryFullDate, paradisPaletteHistoryLabel, paradisPaletteHistoryTitle, paradisPaletteHistoryToShow, paradisPaletteHistoryWhen } from '../../common/paradisPaletteHistory.js';

function session(catalogId: string, title: string, updatedAt: number, extra?: Partial<IParadisResumeSession>): IParadisResumeSession {
	return {
		catalogId, id: catalogId, agent: 'claude', title, preview: title, cwd: '/repo', spaceStateKey: 'repo', spaceName: 'para-code',
		currentSpace: true, updatedAt, archived: false, ...extra,
	};
}

function row(value: IParadisResumeSession, now: number): IParadisPaletteHistoryRow {
	return { session: value, label: paradisPaletteHistoryLabel(value.title), description: paradisPaletteHistoryDescription('Claude Code', value, now) };
}

suite('paradisPaletteHistory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const now = new Date(2026, 11, 12, 15, 0).getTime();

	test('dates read as today, yesterday, this year, or an older year', () => {
		assert.deepStrictEqual([
			paradisPaletteHistoryWhen(new Date(2026, 11, 12, 9, 5).getTime(), now),
			paradisPaletteHistoryWhen(new Date(2026, 11, 11, 23, 59).getTime(), now),
			paradisPaletteHistoryWhen(new Date(2026, 0, 3, 8, 0).getTime(), now),
			paradisPaletteHistoryWhen(new Date(2025, 11, 31, 8, 0).getTime(), now),
			paradisPaletteHistoryFullDate(new Date(2026, 0, 3, 8, 7).getTime()),
		], ['今日 9:05', '昨日 23:59', '1/3 8:00', '2025/12/31', '2026/1/3 8:07']);
	});

	test('titles become one line, are clipped, and never turn into icons', () => {
		assert.deepStrictEqual([
			paradisPaletteHistoryLabel('fix the\n  palette $(gear)'),
			paradisPaletteHistoryTitle('fix the\n  palette $(gear)'),
			paradisPaletteHistoryTitle('あ'.repeat(130)).length,
			paradisPaletteHistoryTitle('  '),
			paradisPaletteHistoryDescription('Codex', session('a', 't', new Date(2026, 11, 12, 10, 0).getTime(), { spaceName: 'para-code ✦ wt' }), now),
		], ['fix the palette \\$(gear)', 'fix the palette $(gear)', 121, '（タイトルなし）', 'Codex · para-code ✦ wt · 今日 10:00']);
	});

	test('rows match on title, agent, space and date; body-only matches are added; empty sessions are left out; newest first', () => {
		const rows = [
			row(session('old', '過去の会話を探す', new Date(2026, 10, 1).getTime()), now),
			row(session('new', 'パレットを直す', new Date(2026, 11, 12, 10, 0).getTime()), now),
			row(session('body', 'まったく別の話', new Date(2026, 11, 10).getTime()), now),
			row(session('empty', '過去の空の会話', new Date(2026, 11, 12, 11, 0).getTime(), { empty: true }), now),
		];
		const ids = (query: string, body: string[] = [], limit = 10) => paradisPaletteHistoryToShow(rows, query, new Set(body), limit).map(entry => entry.session.catalogId);
		assert.deepStrictEqual({
			all: ids(''),
			title: ids('過去の'),
			withBody: ids('過去の', ['body']),
			bodyIgnoredWhenEmpty: ids('', ['body']).length,
			agent: ids('claude', [], 2),
			today: ids('今日'),
			space: ids('para-code').length,
		}, {
			all: ['new', 'body', 'old'],
			title: ['old'],
			withBody: ['body', 'old'],
			bodyIgnoredWhenEmpty: 3,
			agent: ['new', 'body'],
			today: ['new'],
			space: 3,
		});
	});
});
