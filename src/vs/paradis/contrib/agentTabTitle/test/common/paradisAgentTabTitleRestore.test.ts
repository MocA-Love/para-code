/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisIsClaudeProcessName, paradisIsNativeClaudeVersionName } from '../../../../../platform/terminal/common/paradisClaudeProcessName.js';
import { GeneralShellType, PosixShellType, TerminalShellType, TitleEventSource } from '../../../../../platform/terminal/common/terminal.js';
import { IParadisTabTitleState, IParadisTitleToPersist, paradisFallbackTabName, paradisShellTypeFromProcessName, paradisTitleToKeep, paradisTitleToPersist } from '../../common/paradisAgentTabTitleRestore.js';

suite('paradisAgentTabTitleRestore', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const agentCliShellTypes: ReadonlySet<GeneralShellType> = new Set([GeneralShellType.Claude, GeneralShellType.Codex]);
	const topic = '✳ Topic';

	function persist(persistentTitle: string, persistentTitleSource: TitleEventSource, processName: string, shellType: TerminalShellType | undefined, sequence: string | undefined, staticTitle?: string): IParadisTitleToPersist | undefined {
		const state: IParadisTabTitleState = { staticTitle, persistentTitle, persistentTitleSource, processName, shellType, sequence };
		return paradisTitleToPersist(state, agentCliShellTypes);
	}

	test('recognises only a bare version as a native Claude Code', () => {
		const names = ['2.1.332', '10.0.1', 'claude', 'claude.exe', 'node', '2.1', 'v2.1.332', '2.1.332-beta', 'zsh', undefined];
		assert.deepStrictEqual(names.map(name => [name, paradisIsNativeClaudeVersionName(name), paradisIsClaudeProcessName(name)]), [
			['2.1.332', true, true],
			['10.0.1', true, true],
			['claude', false, true],
			['claude.exe', false, true],
			['node', false, false],
			['2.1', false, false],
			['v2.1.332', false, false],
			['2.1.332-beta', false, false],
			['zsh', false, false],
			[undefined, false, false],
		]);
	});

	test('maps a version-named process without a shell type to Claude, and leaves every other report alone', () => {
		assert.deepStrictEqual({
			native: paradisShellTypeFromProcessName(undefined, '2.1.332'),
			unknown: paradisShellTypeFromProcessName(undefined, 'vim'),
			shell: paradisShellTypeFromProcessName(PosixShellType.Zsh, 'zsh'),
			node: paradisShellTypeFromProcessName(GeneralShellType.Node, 'node'),
			reported: paradisShellTypeFromProcessName(GeneralShellType.Python, '2.1.332'),
		}, {
			native: GeneralShellType.Claude,
			unknown: undefined,
			shell: PosixShellType.Zsh,
			node: GeneralShellType.Node,
			reported: GeneralShellType.Python,
		});
	});

	test('names a native Claude Code without an OSC title Claude Code', () => {
		assert.deepStrictEqual([paradisFallbackTabName('2.1.332'), paradisFallbackTabName('zsh'), paradisFallbackTabName(undefined)], ['Claude Code', 'zsh', '']);
	});

	test('decides the saved title', () => {
		assert.deepStrictEqual({
			// 繋ぎ直しで pty がプロセス名を送り直した後も、Config で付け直された後も、表示している OSC タイトルを Sequence として保存する
			reattachedClaude: persist(topic, TitleEventSource.Process, '2.1.332', GeneralShellType.Claude, topic),
			reattachedConfig: persist(topic, TitleEventSource.Config, '2.1.332', GeneralShellType.Claude, topic),
			// OSC タイトルがまだ無い（または保存が上書き済み）なら、版番号や代わりの名前で前の題を上書きしない
			nativeWithoutSequence: persist('Claude Code', TitleEventSource.Process, '2.1.332', GeneralShellType.Claude, undefined),
			nativeConfig: persist('Claude Code', TitleEventSource.Config, '2.1.332', GeneralShellType.Claude, undefined),
			versionOnly: persist('2.1.332', TitleEventSource.Process, '2.1.332', undefined, undefined),
			// 手で付けた名前は、Config で付け直された後も Api として保存する
			manual: persist('Manual name', TitleEventSource.Config, '2.1.332', GeneralShellType.Claude, topic, 'Manual name'),
			// OSC タイトルを受けた直後はそのまま
			sequence: persist(topic, TitleEventSource.Sequence, '2.1.332', GeneralShellType.Claude, topic),
			// シェルへ戻ったタブ、エージェントでないタブは今までどおり
			shell: persist('zsh', TitleEventSource.Process, 'zsh', PosixShellType.Zsh, topic),
			notAgent: persist(topic, TitleEventSource.Process, 'vim', undefined, topic),
			// npm 版の Claude（node）でも、表示が OSC タイトルなら Sequence として保存する
			npmClaude: persist(topic, TitleEventSource.Process, 'node', GeneralShellType.Claude, topic),
		}, {
			reattachedClaude: { title: topic, titleSource: TitleEventSource.Sequence },
			reattachedConfig: { title: topic, titleSource: TitleEventSource.Sequence },
			nativeWithoutSequence: undefined,
			nativeConfig: undefined,
			versionOnly: undefined,
			manual: { title: 'Manual name', titleSource: TitleEventSource.Api },
			sequence: { title: topic, titleSource: TitleEventSource.Sequence },
			shell: { title: 'zsh', titleSource: TitleEventSource.Process },
			notAgent: { title: topic, titleSource: TitleEventSource.Process },
			npmClaude: { title: topic, titleSource: TitleEventSource.Sequence },
		});
	});

	test('keeps the OSC title restored on reattach, else the version, when the saved title is kept', () => {
		assert.deepStrictEqual([
			paradisTitleToKeep({ title: topic, titleSource: TitleEventSource.Sequence }, '2.1.332'),
			paradisTitleToKeep({ title: 'Claude Code', titleSource: TitleEventSource.Process }, '2.1.332'),
			paradisTitleToKeep({ title: '', titleSource: TitleEventSource.Sequence }, '2.1.332'),
			paradisTitleToKeep(undefined, '2.1.332'),
		], [
			{ title: topic, titleSource: TitleEventSource.Sequence },
			{ title: '2.1.332', titleSource: TitleEventSource.Process },
			{ title: '2.1.332', titleSource: TitleEventSource.Process },
			{ title: '2.1.332', titleSource: TitleEventSource.Process },
		]);
	});

});
