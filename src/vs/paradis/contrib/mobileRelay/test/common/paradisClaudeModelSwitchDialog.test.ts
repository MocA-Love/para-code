/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisClaudeModelSwitchTarget, paradisClaudeModelSwitchTargetMatches } from '../../common/paradisClaudeModelSwitchDialog.js';

suite('ParadisClaudeModelSwitchDialog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// 2.1.353 の実画面（40 桁のペイン。知らないモデルは id のまま出る）
	const narrow = [
		'\u2594'.repeat(40), '  Switch model?', '  Your next response will be slower', '  and use more tokens', '', '  This conversation is cached for the', '  current model. Switching to',
		'  claude-opus-5-6 means the full', '  history gets re-read.', '', '  \u276f 1. Yes, switch to claude-opus-5-6', '    2. No, go back', '', '  enter to confirm \u00b7 esc to cancel',
	];

	test('reads the target only from a dialog at the bottom of the screen with the cursor on Yes', () => {
		const rule = '\u2500'.repeat(40);
		const screens = {
			narrow,
			topOfTallPane: [...narrow, ...new Array<string>(30).fill('')],
			wrappedTarget: narrow.flatMap(line => line.includes('1. Yes') ? ['  \u276f 1. Yes, switch to Opus in plan', '    mode, else Sonnet'] : [line]),
			quoted: [...narrow, rule, '\u276f ', rule, '  ? for shortcuts'],
			noTitle: narrow.filter(line => !line.includes('Switch model?')),
			onNo: narrow.map(line => line.replace('\u276f 1.', '  1.').replace('  2. No', '\u276f 2. No')),
			effort: narrow.map(line => line.replace('Switch model?', 'Change effort level?')),
		};
		assert.deepStrictEqual(Object.fromEntries(Object.entries(screens).map(([name, lines]) => [name, paradisClaudeModelSwitchTarget(lines.join('\n')) ?? null])), {
			narrow: 'claude-opus-5-6',
			topOfTallPane: 'claude-opus-5-6',
			wrappedTarget: 'Opus in plan mode, else Sonnet',
			quoted: null,
			noTitle: null,
			onNo: null,
			effort: null,
		});
	});

	test('matches the shown target with the requested model', () => {
		// 左の 2 つは 2.1.348・2.1.353・2.1.354 で実測した組
		const pairs: readonly (readonly [string, string, boolean])[] = [
			['claude-opus-5-6', 'claude-opus-5-6', true],
			['Sonnet 5.6', 'claude-sonnet-5-6', true],
			['Haiku 4.5', 'claude-haiku-4-5-20251001', true],
			['Opus 4.8', 'claude-opus-4-8[1m]', true],
			['Sonnet 4.6 (1M context)', 'claude-sonnet-4-6[1m]', true],
			['Sonnet 5.5', 'sonnet', true],
			['Sonnet 5.6', 'sonnet[1m]', true],
			['Opus in plan mode, else Sonnet', 'opusplan', true],
			['Opus 5.5', 'claude-opus-5', false],
			['Opus 5', 'claude-opus-5-5', false],
			['Haiku 5.5', 'opus', false],
			['Opus in plan mode, else Sonnet', 'opus', false],
			['Opus 5.6', 'default', false],
			['', 'claude-opus-5-6', false],
		];
		assert.deepStrictEqual(pairs.map(([target, value]) => paradisClaudeModelSwitchTargetMatches(target, value)), pairs.map(([, , expected]) => expected));
	});
});
