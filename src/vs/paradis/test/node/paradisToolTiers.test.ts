/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 道具の段の表（src/vs/paradis/common/paradisToolTiers.ts）の載せ忘れと、名前の変わった道具の残りを見張るテスト。
// 道具の定義は 30 を超えるファイルと同梱の chrome-devtools-mcp に散っていて、読み込むと workbench の大半が付いてくる
// ので、ソースを読んで拾う（paradisSettingsDialogCoverage.test.ts と同じ方式）。

import assert from 'assert';
import { readdirSync, readFileSync, statSync } from 'fs';
import { FileAccess } from '../../../base/common/network.js';
import { dirname, join } from '../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { PARADIS_TOOL_TIER_TABLE, paradisToolConfirmation, paradisToolTier, paradisTerminalSendTier, PARADIS_TOOL_TIERS } from '../../common/paradisToolTiers.js';

function repositoryRoot(): string {
	return dirname(FileAccess.asFileUri('vs/../../src').fsPath);
}

function listFiles(directory: string, accept: (name: string) => boolean, skip: (name: string) => boolean): string[] {
	const files: string[] = [];
	for (const name of readdirSync(directory)) {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) {
			if (!skip(name)) {
				files.push(...listFiles(path, accept, skip));
			}
		} else if (accept(name)) {
			files.push(path);
		}
	}
	return files;
}

/** fork のソース（テストと同梱物を除く）。 */
function forkSources(root: string): string[] {
	return listFiles(join(root, 'src', 'vs', 'paradis'), name => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts'), name => name === 'test' || name === 'media' || name === 'node_modules')
		.map(path => readFileSync(path, 'utf8'));
}

/** fork が定義した MCP の道具の名前（`name:` の直後に説明が続く定義。名前が定数なら定数を引く）。 */
function forkToolNames(sources: readonly string[]): Set<string> {
	const constants = new Map<string, string>();
	for (const source of sources) {
		for (const match of source.matchAll(/\b(?<constant>[A-Z][A-Z0-9_]+)\s*=\s*'(?<value>[a-z][a-z0-9_]*)'/g)) {
			constants.set(match.groups!.constant, match.groups!.value);
		}
	}
	const names = new Set<string>();
	for (const source of sources) {
		if (!source.includes('inputSchema')) {
			continue;
		}
		for (const match of source.matchAll(/\bname:\s*(?:'(?<literal>[a-z][a-z0-9_]*)'|(?<constant>[A-Z][A-Z0-9_]+))\s*,\s*(?:\/\/[^\n]*\n\s*)?(?:description|title)\b/g)) {
			const name = match.groups!.literal ?? constants.get(match.groups!.constant!);
			if (name !== undefined) {
				names.add(name);
			}
		}
	}
	return names;
}

/** 同梱の chrome-devtools-mcp の道具の名前。 */
function vendoredToolNames(root: string): Set<string> {
	const directory = join(root, 'src', 'vs', 'paradis', 'contrib', 'agentBrowser', 'node', 'media', 'chrome-devtools-mcp', 'build', 'src', 'tools');
	const names = new Set<string>();
	for (const path of listFiles(directory, name => name.endsWith('.js'), () => true)) {
		for (const match of readFileSync(path, 'utf8').matchAll(/\bname:\s*'(?<name>[a-z][a-z0-9_]*)'/g)) {
			names.add(match.groups!.name);
		}
	}
	return names;
}

suite('ParadisToolTiers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every tool Para Code defines or ships has a tier, and every tier names a tool that still exists', () => {
		const root = repositoryRoot();
		const sources = forkSources(root);
		const defined = new Set([...forkToolNames(sources), ...vendoredToolNames(root)]);
		const all = sources.join('\n');
		const listed = Object.keys(PARADIS_TOOL_TIER_TABLE);
		assert.deepStrictEqual({
			// 新しい道具を足したら、段の表にも足す（どう確かめるかを決める）
			missing: [...defined].filter(name => !listed.includes(name)).sort(),
			// 名前を変えた・消した道具の行が残っていないか（fork のソースにも同梱物にも名前が無い）
			stale: listed.filter(name => !defined.has(name) && !all.includes(`'${name}'`)).sort(),
			// 見張りの読み取りが壊れていないか（0 件で「載せ忘れ無し」に見えないように）
			sawForkTools: [...defined].includes('launch_agent') && [...defined].includes('computer_click'),
			sawVendoredTools: [...defined].includes('take_snapshot'),
		}, { missing: [], stale: [], sawForkTools: true, sawVendoredTools: true });
	});

	test('falls back on the annotations and then on the most careful tier, and maps tiers to how a person confirms', () => {
		assert.deepStrictEqual({
			listed: [paradisToolTier('read_terminal'), paradisToolTier('launch_agent'), paradisToolTier('remove_space'), paradisToolTier('ask_human')],
			unlisted: [paradisToolTier('future_tool', { readOnlyHint: true }), paradisToolTier('future_tool', { destructiveHint: true, readOnlyHint: true }), paradisToolTier('future_tool'), paradisToolTier('toString')],
			confirmations: PARADIS_TOOL_TIERS.map(paradisToolConfirmation),
			terminal: [
				paradisTerminalSendTier('send_terminal_input', { agent: true, pressesEnter: true }),
				paradisTerminalSendTier('send_terminal_input', { agent: false, pressesEnter: true }),
				paradisTerminalSendTier('send_terminal_key', { agent: false, pressesEnter: false }),
			],
		}, {
			listed: ['read', 'delegate', 'delete', 'never'],
			unlisted: ['read', 'delete', 'human', 'human'],
			confirmations: ['none', 'restate', 'restate', 'holdKey', 'screen', 'refuse'],
			terminal: ['delegate', 'human', 'delegate'],
		});
	});
});
