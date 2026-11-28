/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

/**
 * Colors of the built-in themes that Para Code decided to keep as upstream ships them. Para Code's brand colors cover
 * the 2026 themes only; for Light Modern the 1.148 merge kept upstream's new focused row of the quick input (a blue
 * fill with white text, q.html: PR #1283). A merge that loses them shows here instead of on screen.
 */
suite('Para Code built-in theme colors', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Light Modern keeps the quick input focus colors that upstream added in 1.148', () => {
		// out/vs/paradis/contrib/themeColorEditor/test/node -> the repository root
		const themePath = fileURLToPath(new URL('../../../../../../../extensions/theme-defaults/themes/light_modern.json', import.meta.url));
		const text = readFileSync(themePath, 'utf8');
		const color = (key: string) => new RegExp(`"${key.replace(/\./g, '\\.')}"\\s*:\\s*"(?<value>#[0-9A-Fa-f]+)"`).exec(text)?.groups?.value;
		const colors: Record<string, string | undefined> = Object.fromEntries(['quickInputList.focusBackground', 'quickInputList.focusForeground', 'quickInputList.focusIconForeground', 'quickInputList.focusHighlightForeground'].map(key => [key, color(key)]));
		assert.deepStrictEqual({
			focusBackground: colors['quickInputList.focusBackground'],
			focusForeground: colors['quickInputList.focusForeground'],
			focusIconForeground: colors['quickInputList.focusIconForeground'],
			focusHighlightForeground: colors['quickInputList.focusHighlightForeground'],
		}, {
			focusBackground: '#005FB8',
			focusForeground: '#FFFFFF',
			focusIconForeground: '#FFFFFF',
			focusHighlightForeground: '#FFFFFF',
		});
	});
});
