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
import { IParadisTabTitleState, paradisFallbackTabName, paradisShellTypeFromProcessName, paradisTitleToPersist } from '../../common/paradisAgentTabTitleRestore.js';

suite('paradisAgentTabTitleRestore', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const agentCliShellTypes: ReadonlySet<GeneralShellType> = new Set([GeneralShellType.Claude, GeneralShellType.Codex]);
	const topic = '✳ Topic';

	function state(title: string, titleSource: TitleEventSource, processName: string, shellType: TerminalShellType | undefined, sequence: string | undefined): IParadisTabTitleState {
		return { title, titleSource, processName, shellType, sequence, agentCliShellTypes };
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

	test('decides the title saved to the pty host', () => {
		assert.deepStrictEqual({
			// 繋ぎ直しで pty がプロセス名を送り直した後も、表示している OSC タイトルを Sequence として保存する
			reattachedClaude: paradisTitleToPersist(state(topic, TitleEventSource.Process, '2.1.332', GeneralShellType.Claude, topic)),
			// OSC タイトルがまだ無い（または保存が上書き済み）なら、版番号や代わりの名前で前の題を上書きしない
			nativeWithoutSequence: paradisTitleToPersist(state('Claude Code', TitleEventSource.Process, '2.1.332', GeneralShellType.Claude, undefined)),
			versionOnly: paradisTitleToPersist(state('2.1.332', TitleEventSource.Process, '2.1.332', undefined, undefined)),
			// OSC タイトルを受けた直後はそのまま
			sequence: paradisTitleToPersist(state(topic, TitleEventSource.Sequence, '2.1.332', GeneralShellType.Claude, topic)),
			// シェルへ戻ったタブ、エージェントでないタブは今までどおり
			shell: paradisTitleToPersist(state('zsh', TitleEventSource.Process, 'zsh', PosixShellType.Zsh, topic)),
			// エージェントでないタブは、題が前の OSC タイトルと同じでも出どころを変えない
			notAgent: paradisTitleToPersist(state(topic, TitleEventSource.Process, 'vim', undefined, topic)),
			// npm 版の Claude（node）でも、表示が OSC タイトルなら Sequence として保存する
			npmClaude: paradisTitleToPersist(state(topic, TitleEventSource.Process, 'node', GeneralShellType.Claude, topic)),
			config: paradisTitleToPersist(state('my-project', TitleEventSource.Config, '2.1.332', GeneralShellType.Claude, undefined)),
		}, {
			reattachedClaude: { title: topic, titleSource: TitleEventSource.Sequence },
			nativeWithoutSequence: undefined,
			versionOnly: undefined,
			sequence: { title: topic, titleSource: TitleEventSource.Sequence },
			shell: { title: 'zsh', titleSource: TitleEventSource.Process },
			notAgent: { title: topic, titleSource: TitleEventSource.Process },
			npmClaude: { title: topic, titleSource: TitleEventSource.Sequence },
			config: { title: 'my-project', titleSource: TitleEventSource.Config },
		});
	});
});
