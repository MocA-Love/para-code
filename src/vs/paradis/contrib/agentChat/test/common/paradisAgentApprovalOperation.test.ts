/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisAntigravityApprovalCardInput } from '../../../agentBrowser/common/paradisAntigravityApproval.js';
import { paradisApprovalContent, paradisApprovalOperation, PARADIS_APPROVAL_OPERATION_MAX_CHARS, paradisApprovalOperationText, paradisApprovalPreview, paradisVisibleTextParts } from '../../common/paradisAgentApprovalOperation.js';

suite('ParadisAgentApprovalOperation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const lines = (tool: string | undefined, input: unknown) => {
		const content = paradisApprovalContent({ tool, input });
		return [...content.sections.map(section => `${section.kind}${section.name !== undefined ? `(${section.name})` : ''}: ${section.text}`), ...(content.description !== undefined ? [`description: ${content.description}`] : []), ...(content.known ? [] : ['unknown'])];
	};

	test('lists every part of the input each agent asks about, and keeps the agent\'s own description apart from the command', () => {
		const antigravity = (tool: string, input: unknown) => {
			const card = paradisAntigravityApprovalCardInput(tool, input);
			return lines(card.toolName, card.toolInput);
		};
		assert.deepStrictEqual({
			claudeBash: lines('Bash', { command: 'npm test', description: 'Run the tests', timeout: 1000, dangerouslyDisableSandbox: true }),
			codexShell: lines('Bash', { command: 'npm test', description: 'May I run the tests?' }),
			edit: lines('Edit', { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b', replace_all: true }),
			multiEdit: lines('MultiEdit', { file_path: '/repo/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }, 'odd'] }),
			write: lines('Write', { file_path: '/repo/a.ts', content: 'text' }),
			fetch: lines('WebFetch', { url: 'https://example.com', prompt: 'summary' }),
			plan: lines('ExitPlanMode', { plan: '# Plan', allowedPrompts: ['test'] }),
			mcp: lines('mcp__tracker__create', { command: 'x', description: 'an argument', labels: ['bug'] }),
			openCodeShell: lines('bash', { command: 'ls', message: 'why' }),
			openCodeEdit: lines('edit', { resources: ['a.ts'] }),
			antigravityCommand: antigravity('run_command', { CommandLine: 'npm test', toolSummary: 'Run the tests' }),
			antigravityMcp: antigravity('call_mcp_tool', { ServerName: 'tracker', ToolName: 'create', Arguments: { title: 'x' } }),
			noArguments: lines('mcp__tracker__list', {}),
			codexFileChange: lines('apply_patch', { description: 'Fix the settings', grantRoot: '/repo' }),
			missing: lines('Bash', undefined),
		}, {
			claudeBash: ['command: npm test', 'arg(timeout): 1000', 'arg(dangerouslyDisableSandbox): true', 'description: Run the tests'],
			codexShell: ['command: npm test', 'description: May I run the tests?'],
			edit: ['path: /repo/a.ts', 'removed: a', 'added: b', 'arg(replace_all): true'],
			multiEdit: ['path: /repo/a.ts', 'removed: a', 'added: b', 'removed: c', 'added: d', 'arg(edits[2]): odd'],
			write: ['path: /repo/a.ts', 'content: text'],
			fetch: ['url: https://example.com', 'arg(prompt): summary'],
			plan: ['plan: # Plan', 'arg(allowedPrompts): [\n  "test"\n]'],
			mcp: ['arg(command): x', 'arg(description): an argument', 'arg(labels): [\n  "bug"\n]'],
			openCodeShell: ['command: ls', 'arg(message): why'],
			openCodeEdit: ['arg(resources): [\n  "a.ts"\n]'],
			antigravityCommand: ['command: npm test', 'description: Run the tests'],
			antigravityMcp: ['arg(title): x'],
			noArguments: [],
			codexFileChange: ['arg(grantRoot): /repo', 'description: Fix the settings', 'unknown'],
			missing: ['unknown'],
		});
	});

	test('the line kept in the conversation is made from the command, not from the description', () => {
		assert.deepStrictEqual([
			paradisApprovalOperationText('Bash', { command: 'npm test', description: 'Run the tests' }),
			paradisApprovalOperationText('Read', { file_path: '/a' }),
			paradisApprovalOperationText('mcp__x__y', { command: 'a', description: 'b' }),
		], ['Bash: npm test', 'Read: {"file_path":"/a"}', 'mcp__x__y: {"command":"a","description":"b"}']);
	});

	test('the folded text says how much it leaves out', () => {
		const tall = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n');
		const head = paradisApprovalPreview(tall);
		const wide = paradisApprovalPreview('x'.repeat(700));
		assert.deepStrictEqual({
			short: paradisApprovalPreview('npm test\n'),
			tall: [head.text.split('\n').length, head.hiddenLines, head.text.length + head.hiddenChars === tall.length],
			wide: [wide.text.length, wide.hiddenLines, wide.hiddenChars],
		}, { short: { text: 'npm test\n', hiddenLines: 0, hiddenChars: 0 }, tall: [6, 6, true], wide: [600, 0, 100] });
	});

	test('replaces what cannot be seen with marks and leaves ordinary text alone', () => {
		const shown = (text: string) => paradisVisibleTextParts(text).map(part => part.mark === undefined ? part.text : part.mark.kind === 'character' ? `<${part.mark.code}*${part.mark.count}${part.mark.mixed ? '+' : ''}>` : `<${part.mark.kind}*${part.mark.count}>`).join('');
		const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u2764\uFE0F';
		assert.deepStrictEqual({
			bidi: shown('a\u202Eb'),
			zeroWidth: shown('a\u200B\u200Bb\u2060\u200Bc'),
			controls: shown('a\rb\u001B[2Jc\u0000'),
			tags: shown('a\u{E0041}b'),
			spaces: shown(`a${' '.repeat(60)}b c`),
			blankLines: shown('a\n\n\n\n\n\nb'),
			wideBlankLines: shown('a\n\u3000\n\u3000\n\u3000\n\u3000\nb'),
			blankBraille: shown('a\u2800\u2800b'),
			ordinary: [`日本語\u3000とタブ\tと\r\n改行 ${family}`, '\n\nx'].map(text => shown(text) === text),
		}, {
			bidi: 'a<U+202E*1>b',
			zeroWidth: 'a<U+200B*2>b<U+2060*2+>c',
			controls: 'a<U+000D*1>b<U+001B*1>[2Jc<U+0000*1>',
			tags: 'a<U+E0041*1>b',
			spaces: 'a<spaces*60>b c',
			blankLines: 'a\n<blankLines*5>\nb',
			wideBlankLines: 'a\n<blankLines*4>\nb',
			blankBraille: 'a<U+2800*2>b',
			ordinary: [true, true],
		});
	});

	test('marks an input that is too large to hand over as incomplete', () => {
		const content = 'x'.repeat(PARADIS_APPROVAL_OPERATION_MAX_CHARS);
		assert.deepStrictEqual([
			paradisApprovalOperation('a', 'Write', { file_path: '/a', content }, { file_path: '/a', content: 'x' }),
			paradisApprovalOperation('b', 'Write', { file_path: '/a', content: 'full' }, { file_path: '/a', content: 'cut' }),
		], [
			{ id: 'a', tool: 'Write', input: { file_path: '/a', content: 'x' }, clipped: true },
			{ id: 'b', tool: 'Write', input: { file_path: '/a', content: 'full' } },
		]);
	});
});
