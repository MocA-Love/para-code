// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, it } from 'vitest';
import { effortLabel } from './effortLabel.js';

describe('effortLabel', () => {
	it('shows known levels in Japanese and keeps unknown ones as they are', () => {
		expect(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto', 'ultra', 'constructor'].map(effortLabel)).toEqual(['最小', '低', '中', '高', 'とても高い', '最大', '自動', 'ultra', 'constructor']);
	});
});
