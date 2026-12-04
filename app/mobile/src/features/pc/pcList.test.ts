// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { DEFAULT_HOME_PREFERENCES } from '../../homeSort.js';
import {
	EMPTY_PC_LIST_FILTER,
	archivedTerminals,
	buildPcList,
	effectivePcListGroup,
	filterCount,
	isHiddenBySection,
	pcListGroupOptions,
	resolveTerminalSpace,
	toggleValue,
	withSort,
	type BuildPcListInput,
	type PcListTerminal,
} from './pcList.js';

const spaces = [
	{ id: 'w1', name: 'alpha', branch: 'main' },
	{ id: 'w2', name: 'beta', branch: 'feat/login' },
	{ id: 'w3', name: 'gamma' },
];

function term(terminalKey: string, ws: string | undefined, agentStatus: string | undefined, title = terminalKey, id = 1, agent = true): PcListTerminal & { ws?: string } {
	return { terminalKey, id, windowId: 1, title, agent, agentStatus, ...(ws !== undefined ? { ws } : {}) };
}

function input(overrides: Partial<BuildPcListInput<PcListTerminal>> = {}): BuildPcListInput<PcListTerminal> {
	return {
		terminals: [],
		spaces,
		activeWs: 'w1',
		archivedKeys: new Set(),
		pinnedKeys: new Set(),
		preferences: DEFAULT_HOME_PREFERENCES,
		group: 'none',
		filter: EMPTY_PC_LIST_FILTER,
		...overrides,
	};
}

const keys = (rows: readonly { terminal: PcListTerminal }[]) => rows.map(row => row.terminal.terminalKey);

describe('並び（既定はエージェントの状態）', () => {
	test('要対応 → 実行中 → 未確認 → 待機 の順に並ぶ', () => {
		const sections = buildPcList(input({
			terminals: [term('idle', 'w1', undefined), term('review', 'w1', 'review'), term('question', 'w1', 'question'), term('working', 'w1', 'working'), term('permission', 'w2', 'permission')],
		}));
		expect(sections).toHaveLength(1);
		expect(sections[0]?.title).toBeUndefined();
		expect(keys(sections[0]?.rows ?? [])).toEqual(['question', 'permission', 'working', 'review', 'idle']);
	});

	test('名前順に変えると、第2キーは状態順へ寄せられて名前で並ぶ', () => {
		const preferences = withSort(DEFAULT_HOME_PREFERENCES, 'name');
		expect(preferences.sort).toBe('name');
		expect(preferences.secondary).toBe('space');
		const sections = buildPcList(input({ preferences, terminals: [term('b', 'w1', 'working', 'いろは'), term('a', 'w1', undefined, 'あいう')] }));
		expect(keys(sections[0]?.rows ?? [])).toEqual(['a', 'b']);
	});

	test('スペースを第1キーにすると第2キーが同じ値にならない', () => {
		expect(withSort({ ...DEFAULT_HOME_PREFERENCES, secondary: 'space' }, 'space').secondary).toBe('status');
	});
});

describe('グループ化', () => {
	test('状態で分けると、行のある段だけが要対応 → 実行中 → 未確認 → 待機 の順で出る', () => {
		const sections = buildPcList(input({ group: 'state', terminals: [term('i', 'w1', undefined), term('p', 'w1', 'permission'), term('w', 'w2', 'working')] }));
		expect(sections.map(section => section.title)).toEqual(['要対応', '実行中', '待機']);
		expect(sections.map(section => section.bucket)).toEqual(['waiting', 'working', 'idle']);
	});

	test('スペースで分けると PC から届いた順で、ターミナルの無いスペースも空の段として残る', () => {
		const sections = buildPcList(input({ group: 'space', terminals: [term('b1', 'w2', 'working'), term('a1', 'w1', undefined), term('a2', 'w1', 'question')] }));
		expect(sections.map(section => section.key)).toEqual(['space:w1', 'space:w2', 'space:w3']);
		expect(keys(sections[0]?.rows ?? [])).toEqual(['a2', 'a1']);
		expect(sections[2]?.emptySpace).toBe(true);
		expect(sections[2]?.rows).toEqual([]);
	});

	test('絞り込み中は空のスペースの段を出さない', () => {
		const sections = buildPcList(input({ group: 'space', filter: { ...EMPTY_PC_LIST_FILTER, states: ['working'] }, terminals: [term('b1', 'w2', 'working'), term('a1', 'w1', undefined)] }));
		expect(sections.map(section => section.key)).toEqual(['space:w2']);
	});

	test('ws の無いターミナルは PC 側のアクティブなスペースに属する', () => {
		const sections = buildPcList(input({ group: 'space', activeWs: 'w2', terminals: [term('x', undefined, 'working')] }));
		expect(sections.find(section => section.key === 'space:w2')?.rows.map(row => row.terminal.terminalKey)).toEqual(['x']);
		expect(resolveTerminalSpace({}, spaces, undefined)?.id).toBe('w1');
	});

	test('ピン留めは先頭の段に集まり、他の段には出ない', () => {
		const sections = buildPcList(input({
			group: 'space',
			pinnedKeys: new Set(['a1']),
			terminals: [term('a1', 'w1', undefined), term('a2', 'w1', 'working')],
		}));
		expect(sections[0]?.kind).toBe('pinned');
		expect(keys(sections[0]?.rows ?? [])).toEqual(['a1']);
		expect(sections[0]?.rows[0]?.pinned).toBe(true);
		expect(keys(sections[1]?.rows ?? [])).toEqual(['a2']);
		// ピン留めの行が残っているので、そのスペースは空の段扱いにしない
		expect(sections[1]?.emptySpace).toBeUndefined();
	});

	test('グループなしでピン留めがあると、残りの段に見出しが付く', () => {
		const sections = buildPcList(input({ pinnedKeys: new Set(['a']), terminals: [term('a', 'w1', undefined), term('b', 'w1', undefined)] }));
		expect(sections.map(section => section.title)).toEqual(['ピン留め', 'エージェント']);
	});
});

describe('絞り込み・検索・アーカイブ', () => {
	test('状態とスペースの両方で絞れる', () => {
		const sections = buildPcList(input({
			filter: { kind: 'all', states: ['working', 'waiting'], spaces: ['w2'], query: '' },
			terminals: [term('a', 'w1', 'working'), term('b', 'w2', 'working'), term('c', 'w2', undefined), term('d', 'w2', 'permission')],
		}));
		expect(keys(sections[0]?.rows ?? [])).toEqual(['d', 'b']);
	});

	test('検索は名前・スペース名・ブランチの部分一致（大文字小文字を区別しない）', () => {
		const terminals = [term('a', 'w1', undefined, 'Claude 調査'), term('b', 'w2', undefined, 'shell')];
		expect(keys(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, query: 'claude' } }))[0]?.rows ?? [])).toEqual(['a']);
		expect(keys(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, query: 'LOGIN' } }))[0]?.rows ?? [])).toEqual(['b']);
		expect(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, query: 'none' } }))).toEqual([]);
	});

	test('種類で、エージェントだけ・ふつうのターミナルだけに絞れる', () => {
		const terminals = [term('a', 'w1', 'working'), term('b', 'w1', undefined, 'zsh', 2, false), term('c', 'w2', undefined)];
		const rows = (kind: 'all' | 'agent' | 'terminal') => keys(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, kind } }))[0]?.rows ?? []);
		expect({ all: rows('all'), agent: rows('agent'), terminal: rows('terminal') }).toEqual({ all: ['a', 'b', 'c'], agent: ['a', 'c'], terminal: ['b'] });
	});

	test('状態はエージェントにだけ効く（待機を選んでもふつうのターミナルは混ざらない・ターミナルだけのときは状態を見ない）', () => {
		const terminals = [term('a', 'w1', undefined), term('b', 'w1', undefined, 'zsh', 2, false), term('c', 'w1', 'working')];
		const rows = (kind: 'all' | 'terminal') => keys(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, kind, states: ['idle'] } }))[0]?.rows ?? []);
		expect({ all: rows('all'), terminal: rows('terminal') }).toEqual({ all: ['a'], terminal: ['b'] });
	});

	test('PC から agent の無い形で届くターミナルもターミナルとして扱い、状態のグループでは最後の「ターミナル」の段に入る', () => {
		const plain: PcListTerminal & { ws?: string } = { terminalKey: 'p', id: 3, windowId: 1, title: 'zsh', ws: 'w1' };
		const terminals = [term('a', 'w1', undefined), plain, term('c', 'w1', 'working')];
		const kindRows = keys(buildPcList(input({ terminals, filter: { ...EMPTY_PC_LIST_FILTER, kind: 'terminal' } }))[0]?.rows ?? []);
		const grouped = buildPcList(input({ terminals, group: 'state' })).map(section => [section.title, keys(section.rows)]);
		expect({ kindRows, grouped }).toEqual({ kindRows: ['p'], grouped: [['実行中', ['c']], ['待機', ['a']], ['ターミナル', ['p']]] });
	});

	test('ターミナルだけのときは、残っている状態の選択を件数に数えない', () => {
		expect([
			filterCount({ kind: 'all', states: ['idle'], spaces: ['w1'] }),
			filterCount({ kind: 'terminal', states: ['idle'], spaces: ['w1'] }),
		]).toEqual([2, 1]);
	});

	test('種類を絞っている間は、ターミナルの無いスペースの空の段を出さない', () => {
		const sections = buildPcList(input({ group: 'space', terminals: [term('a', 'w1', undefined)], filter: { ...EMPTY_PC_LIST_FILTER, kind: 'agent' } }));
		expect(sections.map(section => section.key)).toEqual(['space:w1']);
	});

	test('アーカイブしたものは一覧に出ず、アーカイブの一覧にだけ出る', () => {
		const terminals = [term('a', 'w1', undefined), term('b', 'w1', 'working')];
		const archivedKeys = new Set(['a']);
		expect(keys(buildPcList(input({ terminals, archivedKeys }))[0]?.rows ?? [])).toEqual(['b']);
		expect(archivedTerminals(terminals, archivedKeys).map(t => t.terminalKey)).toEqual(['a']);
	});

	test('絞り込みの数と選択の出し入れ', () => {
		expect(filterCount({ kind: 'all', states: ['working'], spaces: ['w1', 'w2'] })).toBe(3);
		expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
		expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
	});
});

describe('グループ「セクション」（state.sections.v1）', () => {
	const work = { id: 'sec-work', name: '仕事', color: '#3b82f6' };
	const sectioned = [
		{ id: 'r1', name: 'para-code', section: work },
		{ id: 'r1-wt', name: '✦ feat-auth', parent: 'r1', spaceSection: { id: 'ss1', name: '進行中' } },
		{ id: 'r2', name: 'dotfiles' },
		{ id: 'r3', name: 'docs', section: { id: 'sec-hobby', name: '趣味' } },
		// 別の窓の同じ名前のセクション（id が違う）は名前で1つにまとめる
		{ id: 'r4', name: 'web-app', section: { id: 'other-window-work', name: '仕事' } },
	];
	const shape = (sections: ReturnType<typeof buildPcList>) => sections.map(section => [section.kind, section.title, section.tag ?? null, section.parentKey ?? null, section.count ?? keys(section.rows).length]);

	test('「セクション → スペース」の2段で、未分類は最後、ワークツリーは「リポジトリ / 名前」と札', () => {
		const sections = buildPcList(input({
			group: 'section', spaces: sectioned, activeWs: 'r1',
			terminals: [term('a', 'r1', 'working'), term('b', 'r1-wt', 'waiting'), term('c', 'r2', undefined), term('d', 'r3', 'review'), term('e', 'r4', undefined)],
		}));
		expect({ shape: shape(sections), color: sections[0]?.color }).toEqual({
			shape: [
				['section', '仕事', null, null, 3],
				['space', 'para-code', null, 'psec:仕事', 1],
				['space', 'para-code / feat-auth', '進行中', 'psec:仕事', 1],
				['space', 'web-app', null, 'psec:仕事', 1],
				['section', '趣味', null, null, 1],
				['space', 'docs', null, 'psec:趣味', 1],
				['section', '未分類', null, null, 1],
				['space', 'dotfiles', null, 'psec-none', 1],
			],
			color: '#3b82f6',
		});
	});

	test('畳んだセクションの中のスペースの段は隠す', () => {
		const sections = buildPcList(input({ group: 'section', spaces: sectioned, activeWs: 'r1', terminals: [term('a', 'r1', 'working'), term('c', 'r2', undefined)] }));
		const collapsed = new Set(['psec:仕事']);
		// 空のスペース（docs）は絞り込んでいなければ空の段として残る
		expect(sections.filter(section => !isHiddenBySection(section, collapsed)).map(section => section.key)).toEqual(['psec:仕事', 'psec:趣味', 'space:r3', 'psec-none', 'space:r2']);
	});

	test('セクションを使っていない PC では見出しを出さず、スペースの段だけを並べる', () => {
		const sections = buildPcList(input({ group: 'section', terminals: [term('a', 'w1', undefined), term('b', 'w2', undefined)] }));
		expect(shape(sections)).toEqual([['space', 'alpha', null, null, 1], ['space', 'beta', null, null, 1], ['space', 'gamma', null, null, 0]]);
	});

	test('選んでいなければ、セクションを使っている PC では「セクション」。古い PC では選んでいても「スペース」で、選択肢も出さない', () => {
		expect({
			auto: effectivePcListGroup(undefined, true, sectioned),
			autoWithoutSections: effectivePcListGroup(undefined, true, spaces),
			autoOldPc: effectivePcListGroup(undefined, false, sectioned),
			chosenState: effectivePcListGroup('state', true, sectioned),
			chosenSpace: effectivePcListGroup('space', true, sectioned),
			chosenSectionOldPc: effectivePcListGroup('section', false, sectioned),
			options: pcListGroupOptions(true).map(option => option.value),
			optionsOldPc: pcListGroupOptions(false).map(option => option.value),
		}).toEqual({
			auto: 'section',
			autoWithoutSections: 'space',
			autoOldPc: 'space',
			chosenState: 'state',
			chosenSpace: 'space',
			chosenSectionOldPc: 'space',
			options: ['none', 'state', 'space', 'section'],
			optionsOldPc: ['none', 'state', 'space'],
		});
	});
});

describe('グループ「セクション」と絞り込み・ピン留めの組み合わせ', () => {
	test('絞り込み中は空のスペースとスペースの無い見出しを出さず、ピン留めは見出しの件数に入れない。親の届かないワークツリーは未分類、色は後の窓からでも採る', () => {
		const spacesWithOrphan = [
			{ id: 'a', name: 'alpha', section: { id: 's1', name: '仕事' } },
			{ id: 'b', name: 'beta', section: { id: 's2', name: '仕事', color: '#22c55e' } },
			{ id: 'c', name: 'gamma', section: { id: 's3', name: '趣味' } },
			{ id: 'wt', name: '✦ lost', parent: 'missing' },
		];
		const terminals = [term('p', 'a', 'working'), term('q', 'b', 'working'), term('r', 'wt', 'working')];
		const build = (overrides: Partial<BuildPcListInput<PcListTerminal>>) => buildPcList(input({ group: 'section', spaces: spacesWithOrphan, activeWs: 'a', terminals, ...overrides }));
		const shape = (sections: ReturnType<typeof buildPcList>) => sections.map(section => [section.key, section.title, section.count ?? keys(section.rows).length, section.color ?? null]);
		expect({
			pinned: shape(build({ pinnedKeys: new Set(['p']) })),
			filtered: shape(build({ filter: { ...EMPTY_PC_LIST_FILTER, kind: 'agent' } })),
		}).toEqual({
			pinned: [
				['pinned', 'ピン留め', 1, null],
				['psec:仕事', '仕事', 1, '#22c55e'],
				['space:b', 'beta', 1, null],
				['psec:趣味', '趣味', 0, null],
				['space:c', 'gamma', 0, null],
				['psec-none', '未分類', 1, null],
				['space:wt', 'lost', 1, null],
			],
			filtered: [
				['psec:仕事', '仕事', 2, '#22c55e'],
				['space:a', 'alpha', 1, null],
				['space:b', 'beta', 1, null],
				['psec-none', '未分類', 1, null],
				['space:wt', 'lost', 1, null],
			],
		});
	});
});
