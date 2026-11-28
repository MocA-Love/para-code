/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAgentBrowserService } from '../../node/paradisAgentBrowserService.js';
import { paradisParseRunStepsFlow } from '../../node/paradisBrowserRunStepsFlow.js';
import { paradisAdjustDevtoolsToolDescriptor } from '../../node/paradisDevtoolsToolAdjustments.js';
import { paradisDevtoolsArgumentsForChild, paradisMentionLegacyArgumentNames, paradisNormalizeLegacyToolArguments, paradisRenamedLegacyArguments } from '../../node/paradisToolArgumentAliases.js';
import { PARADIS_TOOL_ARGUMENT_ALIASES, paradisArgumentAliasTarget } from '../../node/paradisToolArgumentAliasSchema.js';
import { paradisToolArgumentProblem } from '../../node/paradisToolArgumentCheck.js';
import { PARADIS_MCP_LOCAL_TOOLS } from '../../node/paradisBrowserMcpShimCore.js';
import { PARADIS_SITE_NOTE_TOOLS } from '../../node/paradisBrowserSiteNotes.js';

suite('paradisToolArgumentAliases', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the old millisecond names as the new second names, and keeps the new name when both are given', () => {
		assert.deepStrictEqual({
			settle: paradisNormalizeLegacyToolArguments('click_by', { text: 'Save', settle_ms: 500 }),
			settleBoth: paradisNormalizeLegacyToolArguments('click', { uid: '1_2', settle_ms: 500, settle_seconds: 1 }),
			scroll: paradisNormalizeLegacyToolArguments('scroll_to', { text: 'Row 9', settle_ms: 250 }),
			waitUntil: paradisNormalizeLegacyToolArguments('wait_until', { selector: '#a', interval_ms: 100, network_idle_ms: 500, timeout_seconds: 5 }),
			evaluate: paradisNormalizeLegacyToolArguments('evaluate_script', { function: '() => 1', timeout: 30000 }),
			navigate: paradisNormalizeLegacyToolArguments('navigate_page', { type: 'url', url: 'https://example.com/', timeout: 0, settle_ms: 0 }),
			notNumber: paradisNormalizeLegacyToolArguments('wait_until', { selector: '#a', interval_ms: '100' }),
			otherTool: paradisNormalizeLegacyToolArguments('get_text', { selector: '#a', settle_ms: 500 }),
		}, {
			settle: { text: 'Save', settle_seconds: 0.5 },
			settleBoth: { uid: '1_2', settle_seconds: 1 },
			scroll: { text: 'Row 9', step_wait_seconds: 0.25 },
			waitUntil: { selector: '#a', timeout_seconds: 5, interval_seconds: 0.1, network_idle_seconds: 0.5 },
			evaluate: { function: '() => 1', timeout_seconds: 30 },
			navigate: { type: 'url', url: 'https://example.com/', settle_seconds: 0, timeout_seconds: 0 },
			notNumber: { selector: '#a', interval_ms: '100' },
			otherTool: { selector: '#a', settle_ms: 500 },
		});
	});

	test('takes "note" as the text of write_site_note, and drops the "full" that take_snapshot no longer has', () => {
		assert.deepStrictEqual({
			note: paradisNormalizeLegacyToolArguments('write_site_note', { url: 'https://example.com/', note: 'Use the second button.' }),
			both: paradisNormalizeLegacyToolArguments('write_site_note', { text: 'kept', note: 'dropped' }),
			notText: paradisNormalizeLegacyToolArguments('write_site_note', { note: 5 }),
			neither: paradisNormalizeLegacyToolArguments('write_site_note', { url: 'https://example.com/' }),
			otherTool: paradisNormalizeLegacyToolArguments('list_site_notes', { note: 'x' }),
			full: paradisNormalizeLegacyToolArguments('take_snapshot', { full: true, verbose: false }),
			inSteps: paradisNormalizeLegacyToolArguments('run_steps', { steps: [{ tool: 'take_snapshot', args: { full: true } }] }),
		}, {
			note: { url: 'https://example.com/', text: 'Use the second button.' },
			both: { text: 'kept' },
			notText: { note: 5 },
			neither: { url: 'https://example.com/' },
			otherTool: { note: 'x' },
			full: { verbose: false },
			inSteps: { steps: [{ tool: 'take_snapshot', args: {} }] },
		});
	});

	test('reads an alias as the canonical argument (tabId as tab_id, saveTo and filePath of the two screenshot tools), keeping the canonical one when both are given', () => {
		assert.deepStrictEqual({
			close: paradisNormalizeLegacyToolArguments('close_browser_tab', { tabId: 't1' }),
			select: paradisNormalizeLegacyToolArguments('select_browser_tab', { tabId: 't1', label: 'Check' }),
			selectBoth: paradisNormalizeLegacyToolArguments('select_browser_tab', { tab_id: 't1', tabId: 't2' }),
			switchProfile: paradisNormalizeLegacyToolArguments('switch_browser_profile', { profile: 'work', tabId: 't1' }),
			takeScreenshot: paradisNormalizeLegacyToolArguments('take_screenshot', { saveTo: '/repo/shot.png' }),
			captureScreenshot: paradisNormalizeLegacyToolArguments('capture_screenshot', { uid: '1_2', filePath: '/repo/part.png' }),
			notText: paradisNormalizeLegacyToolArguments('close_browser_tab', { tabId: 5 }),
			otherTool: paradisNormalizeLegacyToolArguments('get_text', { tabId: 't1' }),
			inSteps: paradisNormalizeLegacyToolArguments('run_steps', { steps: [{ tool: 'take_screenshot', args: { saveTo: '/repo/a.png' } }] }),
		}, {
			close: { tab_id: 't1' },
			select: { label: 'Check', tab_id: 't1' },
			selectBoth: { tab_id: 't1' },
			switchProfile: { profile: 'work', tab_id: 't1' },
			takeScreenshot: { filePath: '/repo/shot.png' },
			captureScreenshot: { uid: '1_2', saveTo: '/repo/part.png' },
			notText: { tabId: 5 },
			otherTool: { tabId: 't1' },
			inSteps: { steps: [{ tool: 'take_screenshot', args: { filePath: '/repo/a.png' } }] },
		});
	});

	test('every alias is declared in the published schema (Claude Code refuses undeclared arguments before sending), and the argument check lets it through', () => {
		const takeScreenshot = paradisAdjustDevtoolsToolDescriptor({ name: 'take_screenshot', description: 'Take a screenshot.', inputSchema: { type: 'object', properties: { format: { type: 'string' }, filePath: { type: 'string', description: 'Where to save.' } }, additionalProperties: false } });
		const tools: readonly { readonly name: string; readonly inputSchema?: unknown }[] = [...PARADIS_MCP_LOCAL_TOOLS, ...PARADIS_SITE_NOTE_TOOLS, takeScreenshot];
		const seen = [...PARADIS_TOOL_ARGUMENT_ALIASES].flatMap(([toolName, aliases]) => aliases.map(([alias, target]) => {
			const schema = tools.find(tool => tool.name === toolName)?.inputSchema as { properties: Record<string, unknown> };
			return {
				tool: toolName,
				alias,
				declaredAs: paradisArgumentAliasTarget(schema.properties[alias]),
				targetDeclared: Object.hasOwn(schema.properties, target),
				aliasAccepted: paradisToolArgumentProblem(toolName, schema, { [alias]: 'x' }) === undefined,
				targetAccepted: paradisToolArgumentProblem(toolName, schema, { [target]: 'x' }) === undefined,
			};
		}));
		assert.deepStrictEqual(seen, [...PARADIS_TOOL_ARGUMENT_ALIASES].flatMap(([toolName, aliases]) => aliases.map(([alias, target]) => ({ tool: toolName, alias, declaredAs: target, targetDeclared: true, aliasAccepted: true, targetAccepted: true }))));
	});

	test('the site note tools take tab_id like the other browser tools', () => {
		assert.deepStrictEqual(PARADIS_SITE_NOTE_TOOLS.map(tool => [tool.name, paradisToolArgumentProblem(tool.name, tool.inputSchema, { tab_id: 't1', ...(tool.name === 'delete_site_note' ? { id: 'n1' } : {}), ...(tool.name === 'write_site_note' ? { note: 'Use the second button.' } : {}) })]), [
			['write_site_note', undefined],
			['list_site_notes', undefined],
			['delete_site_note', undefined],
		]);
	});

	test('reads the old names inside run_steps and saved recipe steps, including nested loops and the tool arguments', () => {
		const legacySteps = [
			{ tool: 'click_by', args: { text: 'Next', settle_ms: 300 } },
			{ expect: { text: 'Saved', timeout_ms: 8000 } },
			{ sleep_ms: 500 },
			{ repeat_until: { disabled: { role: 'button', name: 'Next' } }, steps: [{ sleep_ms: 200 }, { tool: 'wait_for', args: { text: 'Done', timeout: 4000 } }] },
		];
		const currentSteps = [
			{ tool: 'click_by', args: { text: 'Next', settle_seconds: 0.3 } },
			{ expect: { text: 'Saved', timeout_seconds: 8 } },
			{ sleep_seconds: 0.5 },
			{ repeat_until: { disabled: { role: 'button', name: 'Next' } }, steps: [{ sleep_seconds: 0.2 }, { tool: 'wait_for', args: { text: 'Done', timeout_seconds: 4 } }] },
		];
		assert.deepStrictEqual({
			runSteps: paradisNormalizeLegacyToolArguments('run_steps', { steps: legacySteps, settle_ms: 1000 }),
			saveRecipe: paradisNormalizeLegacyToolArguments('save_recipe', { name: 'next', steps: legacySteps, done_when: { text: 'Done', timeout_ms: 3000 } }),
			unchanged: paradisNormalizeLegacyToolArguments('run_steps', { steps: currentSteps }),
		}, {
			runSteps: { steps: currentSteps, settle_seconds: 1 },
			saveRecipe: { name: 'next', steps: currentSteps, done_when: { text: 'Done', timeout_seconds: 3 } },
			unchanged: { steps: currentSteps },
		});
	});

	test('run_steps parses a step list written with the old names the same as one written with the new names', () => {
		const parse = (steps: unknown[]) => {
			const parsed = paradisParseRunStepsFlow({ steps });
			return parsed.ok ? parsed.steps : parsed.error;
		};
		assert.deepStrictEqual(
			parse([{ sleep_ms: 1500 }, { expect: { text: 'Saved', timeout_ms: 2000 } }]),
			parse([{ sleep_seconds: 1.5 }, { expect: { text: 'Saved', timeout_seconds: 2 } }]),
		);
	});

	test('gives the bundled chrome-devtools-mcp its millisecond timeout back', () => {
		assert.deepStrictEqual({
			evaluate: paradisDevtoolsArgumentsForChild('evaluate_script', { function: '() => 1', timeout_seconds: 2.5 }),
			legacy: paradisDevtoolsArgumentsForChild('navigate_page', { type: 'reload', timeout: 5000 }),
			other: paradisDevtoolsArgumentsForChild('wait_until', { selector: '#a', timeout_seconds: 5 }),
		}, {
			evaluate: { function: '() => 1', timeout: 2500 },
			legacy: { type: 'reload', timeout: 5000 },
			other: { selector: '#a', timeout_seconds: 5 },
		});
	});

	test('a zero timeout, or one that rounds to zero, means the default (upstream would wait without a limit)', () => {
		assert.deepStrictEqual({
			navigateZero: paradisDevtoolsArgumentsForChild('navigate_page', { type: 'reload', timeout_seconds: 0 }),
			navigateTiny: paradisDevtoolsArgumentsForChild('navigate_page', { type: 'url', url: 'https://example.com/', timeout_seconds: 0.0004 }),
			navigateLegacyZero: paradisDevtoolsArgumentsForChild('navigate_page', { type: 'reload', timeout: 0 }),
			waitForZero: paradisDevtoolsArgumentsForChild('wait_for', { text: 'Done', timeout_seconds: 0 }),
			negative: paradisDevtoolsArgumentsForChild('evaluate_script', { function: '() => 1', timeout_seconds: -1 }),
		}, {
			navigateZero: { type: 'reload' },
			navigateTiny: { type: 'url', url: 'https://example.com/' },
			navigateLegacyZero: { type: 'reload' },
			waitForZero: { text: 'Done' },
			negative: { function: '() => 1' },
		});
	});

	test('an error about a renamed argument also names what the agent sent', () => {
		const sent = { selector: '#a', network_idle_ms: 50 };
		const renames = paradisRenamedLegacyArguments('wait_until', sent, paradisNormalizeLegacyToolArguments('wait_until', sent));
		const failure = { content: [{ type: 'text', text: '"network_idle_seconds" must be a number from 0.1 to 30.' }], isError: true };
		assert.deepStrictEqual({
			renames,
			mentioned: paradisMentionLegacyArgumentNames(failure, renames),
			success: paradisMentionLegacyArgumentNames({ content: [{ type: 'text', text: '"network_idle_seconds" ok' }] }, renames),
			currentName: paradisRenamedLegacyArguments('wait_until', { network_idle_seconds: 0.5 }, { network_idle_seconds: 0.5 }),
		}, {
			renames: [['network_idle_ms', 'network_idle_seconds']],
			mentioned: { content: [{ type: 'text', text: '"network_idle_seconds" (sent as "network_idle_ms" in milliseconds) must be a number from 0.1 to 30.' }], isError: true },
			success: { content: [{ type: 'text', text: '"network_idle_seconds" ok' }] },
			currentName: [],
		});
	});

	test('take_screenshot offers "sharp", which Para Code takes off before the embedded DevTools server sees the call', () => {
		const adjusted = paradisAdjustDevtoolsToolDescriptor({ name: 'take_screenshot', description: 'Take a screenshot.', inputSchema: { type: 'object', properties: { format: { type: 'string' } }, additionalProperties: false } });
		const properties = (adjusted.inputSchema as { properties: Record<string, { type?: string; description?: string }> }).properties;
		assert.deepStrictEqual({ type: properties.sharp?.type, mentionsResize: /resize/.test(properties.sharp?.description ?? '') }, { type: 'boolean', mentionsResize: true });
	});

	test('tools/call reads the old names first, then checks the arguments, then gives chrome-devtools-mcp its milliseconds back', async () => {
		const routed: string[] = [];
		const upstreamTimeout = { type: 'integer', description: 'Maximum wait time in milliseconds.' };
		const devtools = [
			paradisAdjustDevtoolsToolDescriptor({ name: 'wait_for', description: 'Wait for the specified text.', inputSchema: { type: 'object', properties: { text: { type: 'array', items: { type: 'string' }, minItems: 1 }, timeout: upstreamTimeout }, required: ['text'], additionalProperties: false } }),
			paradisAdjustDevtoolsToolDescriptor({ name: 'navigate_page', description: 'Go to a URL.', inputSchema: { type: 'object', properties: { type: { type: 'string' }, url: { type: 'string' }, timeout: upstreamTimeout }, additionalProperties: false } }),
			paradisAdjustDevtoolsToolDescriptor({ name: 'take_snapshot', description: 'Take a text snapshot.', inputSchema: { type: 'object', properties: { verbose: { type: 'boolean' } }, additionalProperties: false } }),
		];
		const service = Object.assign(Object.create(ParadisAgentBrowserService.prototype) as object, {
			_listDevtoolsTools: async () => devtools,
			_requireIngressLease: () => { },
			_allToolProviders: () => [],
			_observeSettings: () => ({ settle: false, state: false }),
			_siteNotesEnabled: () => false,
			_siteRecipesEnabled: () => false,
			_paneRemoteAuthorityOf: () => undefined,
			_listedToolSchemas: new Map(),
			_cursorPacing: { begin: () => ({ dispose: () => { } }) },
			_callerRefusalBeforeLane: async () => undefined,
			_evictionNoteKey: () => undefined,
			_withEvictionNote: (_key: unknown, result: unknown) => result,
			_withHumanCheck: async (_lease: unknown, _name: unknown, _args: unknown, result: unknown) => result,
			_isSubagentCall: () => false,
			_callToolRouted: async (_lease: unknown, name: string, params: { arguments?: unknown }) => {
				routed.push(`${name} ${JSON.stringify(params.arguments)}`);
				return name === 'wait_until' ? { content: [{ type: 'text', text: '"network_idle_seconds" must be a number from 0.1 to 30.' }], isError: true } : { content: [{ type: 'text', text: 'ok' }] };
			},
		}) as unknown as { _callTool(lease: object, params: { name: string; arguments: unknown }): Promise<{ content: { text: string }[]; isError?: boolean }> };
		const call = (name: string, args: unknown) => service._callTool({ token: 'pane' }, { name, arguments: args });
		const refused = await call('wait_for', { text: ['Done'], timeout_seconds: 'soon' });
		const tooShort = await call('wait_until', { selector: '#a', network_idle_ms: 50 });
		await call('wait_for', { text: ['Done'], timeout: 4000 });
		await call('wait_for', { text: ['Done'], timeout_seconds: 2.5 });
		await call('navigate_page', { type: 'reload', timeout_seconds: 0 });
		// the argument of the removed "changes only" setting is accepted and ignored instead of being refused
		await call('take_snapshot', { full: true, verbose: true });
		assert.deepStrictEqual({
			refused: [refused.isError, refused.content[0].text.split(' Arguments ')[0]],
			tooShort: tooShort.content[0].text,
			routed,
		}, {
			refused: [true, 'wait_for was not run: "timeout_seconds" of wait_for must be a number, not a string ("soon").'],
			tooShort: '"network_idle_seconds" (sent as "network_idle_ms" in milliseconds) must be a number from 0.1 to 30.',
			routed: [
				'wait_until {"selector":"#a","network_idle_seconds":0.05}',
				'wait_for {"text":["Done"],"timeout":4000}',
				'wait_for {"text":["Done"],"timeout":2500}',
				'navigate_page {"type":"reload"}',
				'take_snapshot {"verbose":true}',
			],
		});
	});
});
