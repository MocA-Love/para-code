/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse } from '../../../../../base/common/json.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

/**
 * Colors of the built-in themes that Para Code decided to keep as upstream ships them. Para Code's brand colors cover
 * the 2026 themes only; for Light Modern the 1.148 merge kept upstream's new focused row of the quick input (a blue
 * fill with white text, q.html: PR #1283). A merge that loses them shows here instead of on screen.
 */
suite('Para Code built-in theme colors', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Light Modern keeps the quick input focus colors that upstream added in 1.148', () => {
		const themePath = join(FileAccess.asFileUri('').fsPath, '..', 'extensions', 'theme-defaults', 'themes', 'light_modern.json');
		const colors = (parse(readFileSync(themePath, 'utf8')) as { colors: Record<string, string> }).colors;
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
