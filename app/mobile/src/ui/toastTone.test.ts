// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import { colors } from '../theme.js';
import { toastToneColor } from './toastTone.js';

describe('toastToneColor', () => {
	it('uses the accent for info, green for done and the error orange for warn', () => {
		expect([
			toastToneColor('info', '#123456'),
			toastToneColor('done', '#123456'),
			toastToneColor('warn', '#123456'),
		]).toEqual(['#123456', colors.green, colors.errorOrange]);
	});
});
