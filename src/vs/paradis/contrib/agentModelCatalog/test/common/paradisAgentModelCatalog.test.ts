/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { stringHash } from '../../../../../base/common/hash.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { PARADIS_DEFAULT_AGENT_COMMANDS, paradisResolveAgentLaunchFlags } from '../../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { PARADIS_PAST_DEFAULT_AGENT_COMMANDS } from '../../common/paradisAgentListPastDefaults.js';
import {
	IParadisAgentModelCatalog,
	paradisAgentListResetPlan,
	paradisAgentListUsesCatalog,
	paradisApplyClaudeDefaultEfforts,
	paradisApplyDiscoveredModels,
	paradisClaudeModelDisplayName,
	paradisIsAgentListUserDefined,
	paradisModelFlagValue,
	paradisParseClaudeModelList,
	paradisParseCodexModelList,
	paradisReadClaudeEffortSettings,
	paradisResolveAgentTemplates,
	paradisSelectCurrentModels,
} from '../../common/paradisAgentModelCatalog.js';

// Claude Code 2.1.283 の `list_models` の応答（ログイン無しの一時ホームで API キーを渡して取得）を縮めたもの。
// sonnet と claude-opus-4-8 の説明文は、サブスクリプションで使っているときの形（階層の説明）にしてある
const CLAUDE_STDOUT = JSON.stringify({
	type: 'control_response', response: {
		subtype: 'success', request_id: 'x', response: {
			models: [
				{ value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable', description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Most efficient for everyday tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ value: 'opus[1m]', resolvedModel: 'claude-opus-5-5[1m]', displayName: 'Opus (1M context)', description: 'Opus 5.5 with 1M context', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
				{ value: 'cc-update-required-1', displayName: 'Fable 5.2 (disabled)', disabled: true },
				{ value: 'custom-model', displayName: 'Custom', description: 'Most capable for ambitious work' },
				{ value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers · $1/$5 per Mtok' },
			],
		},
	},
}) + '\n';

// Codex 0.155.1 の `model/list` の応答（同上）を縮めたもの
const CODEX_RESULT = {
	data: [
		{ id: 'gpt-6-astra', model: 'gpt-6-astra', hidden: false, isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(reasoningEffort => ({ reasoningEffort, description: '' })) },
		{ id: 'gpt-5.5', model: 'gpt-5.5', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'].map(reasoningEffort => ({ reasoningEffort, description: '' })) },
		{ id: 'internal', model: 'internal', hidden: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
	],
	nextCursor: null,
};

suite('ParadisAgentModelCatalog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Claude の一覧から default・使えない行を外し、記号入りの id は引用符で包む', () => {
		assert.deepStrictEqual({
			models: paradisParseClaudeModelList(`{"type":"system"}\n${CLAUDE_STDOUT}`),
			oldCli: paradisParseClaudeModelList('{"type":"control_response","response":{"subtype":"error","error":"unknown subtype"}}\n'),
			flags: ['opus', 'opus[1m]', 'rm -rf', 'a$b'].map(paradisModelFlagValue),
		}, {
			models: [
				{ id: 'opus', label: 'opus (Opus 5.5)', resolvedModel: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ id: 'claude-fable-5-1', label: 'claude-fable-5-1 (Fable 5.1)', resolvedModel: 'claude-fable-5-1', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ id: 'sonnet', label: 'sonnet (Sonnet 5)', resolvedModel: 'claude-sonnet-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
				{ id: 'opus[1m]', label: 'opus[1m] (Opus 5.5 · 1M)', resolvedModel: 'claude-opus-5-5[1m]', efforts: ['low', 'high'] },
				{ id: 'custom-model', label: 'custom-model (Custom)', efforts: [] },
				{ id: 'haiku', label: 'haiku (Haiku 4.5)', resolvedModel: 'claude-haiku-4-5-20251001', efforts: [] },
			],
			oldCli: [],
			flags: ['opus', '"opus[1m]"', undefined, undefined],
		});
	});

	test('既定の定義へ当てはめる: 取れたエージェントだけ置き換え、エフォートの語彙は足りない分だけ足す', () => {
		const catalogs: IParadisAgentModelCatalog[] = [
			{ agentId: 'claude', cliVersion: '2.1.283 (Claude Code)', fetchedAt: 0, models: paradisParseClaudeModelList(CLAUDE_STDOUT) },
			{ agentId: 'codex', cliVersion: 'codex-cli 0.155.1', fetchedAt: 0, models: paradisParseCodexModelList(CODEX_RESULT) },
		];
		const applied = paradisApplyDiscoveredModels(PARADIS_DEFAULT_AGENT_COMMANDS, catalogs);
		const summary = applied.map(agent => ({ id: agent.id, models: agent.models?.map(model => `${model.flag}|${model.defaultEffort ?? '-'}|${(model.efforts ?? []).length}`), efforts: agent.efforts?.map(effort => effort.flag) }));
		assert.deepStrictEqual(summary, [
			{
				id: 'claude',
				// 既定の候補にあった opus / sonnet の既定エフォートは引き継ぐ。一覧に出ない opusplan は残す
				models: ['--model opus|medium|5', '--model claude-fable-5-1|-|5', '--model sonnet|medium|5', '--model "opus[1m]"|-|2', '--model custom-model|-|0', '--model haiku|-|0', '--model opusplan|medium|5'],
				efforts: ['--effort low', '--effort medium', '--effort high', '--effort xhigh', '--effort max'],
			},
			{
				id: 'codex',
				models: ['--model gpt-6-astra|low|6'],
				efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(id => `-c model_reasoning_effort=${id}`),
			},
			{
				// モデルもエフォートも選べないエージェント
				id: 'opencode',
				models: undefined,
				efforts: undefined,
			},
			{
				// CLI から一覧を取らないエージェントは、既定の行のまま
				id: 'antigravity',
				models: ['gemini-3.8-flash-high|-|0', 'gemini-3.8-flash-medium|-|0', 'gemini-3.8-flash-low|-|0', 'claude-sonnet-4-6|-|0', 'claude-opus-4-6-thinking|-|0', 'gpt-oss-120b-medium|-|0'].map(model => `--model ${model}`),
				efforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(id => `--effort ${id}`),
			},
		]);
	});

	test('選択肢には今のモデルだけを残す: Claude は別名と Opus・Sonnet の 1 つ前の版、Codex は最も新しい世代で後継の無いもの', () => {
		const model = (id: string, resolvedModel?: string, upgrade?: string) => ({ id, efforts: [], ...(resolvedModel !== undefined ? { resolvedModel } : {}), ...(upgrade !== undefined ? { upgrade } : {}) });
		const ids = (agentId: string, models: ReturnType<typeof model>[]) => paradisSelectCurrentModels(agentId, models).map(candidate => candidate.id);
		assert.deepStrictEqual({
			// Claude Code 2.1.293 の一覧（2026-10-08）
			claude: ids('claude', [
				model('opus', 'claude-opus-5-5'), model('fable', 'claude-fable-5-1'), model('sonnet', 'claude-sonnet-5-5'), model('haiku', 'claude-haiku-5-5'),
				model('claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001'), model('claude-sonnet-5', 'claude-sonnet-5'), model('claude-opus-5', 'claude-opus-5'),
				model('claude-fable-5', 'claude-fable-5'), model('claude-opus-4-8', 'claude-opus-4-8'), model('claude-sonnet-4-6', 'claude-sonnet-4-6'),
			]),
			// Claude Code 2.1.354 の一覧（2026-12-22）。Opus と Sonnet だけ 1 つ前の版を残す
			claude56: ids('claude', [
				model('opus', 'claude-opus-5-6'), model('claude-opus-5-5', 'claude-opus-5-5'), model('fable', 'claude-fable-5-2'), model('sonnet', 'claude-sonnet-5-6'),
				model('claude-sonnet-5-5', 'claude-sonnet-5-5'), model('haiku', 'claude-haiku-5-5'), model('claude-fable-5-1', 'claude-fable-5-1'),
				model('claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001'), model('claude-sonnet-5', 'claude-sonnet-5'), model('claude-opus-5', 'claude-opus-5'),
			]),
			// 次の版が出たら、残す版も 1 つ進む（メジャーをまたいでも同じ）。CLI が返さない版は出さない
			nextClaude: ids('claude', [
				model('opus', 'claude-opus-6'), model('opus[1m]', 'claude-opus-6[1m]'), model('claude-opus-5-5', 'claude-opus-5-5'), model('claude-opus-5-6', 'claude-opus-5-6'), model('sonnet', 'claude-sonnet-5-7'),
			]),
			// 2.1.283 は Fable を版付きの id でしか出さなかった
			oldClaude: ids('claude', [model('opus', 'claude-opus-5-5'), model('claude-fable-5-1', 'claude-fable-5-1'), model('claude-fable-5', 'claude-fable-5'), model('custom-model')]),
			// Mythos は別名が無く、/model の More models に版付きの id で並ぶ
			mythos: ids('claude', [model('opus', 'claude-opus-5-5'), model('claude-mythos-5-1', 'claude-mythos-5-1'), model('claude-mythos-5', 'claude-mythos-5'), model('claude-opus-4-8', 'claude-opus-4-8')]),
			// codex-cli 0.160.0 の model/list（2026-10-08）。gpt-5.6 には後継が示されない
			codex: ids('codex', [
				model('gpt-6.1-sol'), model('gpt-6-astra'), model('gpt-6-sol'), model('gpt-6-luna'),
				model('gpt-5.6-sol'), model('gpt-5.6-terra'), model('gpt-5.6-luna'), model('gpt-5.5', undefined, 'gpt-6.1-sol'), model('custom'),
			]),
			allOld: ids('codex', [model('gpt-5.5', undefined, 'gpt-6.1-sol')]),
		}, {
			claude: ['opus', 'fable', 'sonnet', 'haiku', 'claude-sonnet-5', 'claude-opus-5'],
			claude56: ['opus', 'claude-opus-5-5', 'fable', 'sonnet', 'claude-sonnet-5-5', 'haiku'],
			nextClaude: ['opus', 'opus[1m]', 'claude-opus-5-6', 'sonnet'],
			oldClaude: ['opus', 'claude-fable-5-1', 'custom-model'],
			mythos: ['opus', 'claude-mythos-5-1', 'claude-opus-4-8'],
			codex: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'custom'],
			allOld: ['gpt-5.5'],
		});
	});

	test('Claude の名前は正式なモデル id から作り、既定のエフォートは Claude Code の設定の順で決める', () => {
		const models = paradisParseClaudeModelList(CLAUDE_STDOUT);
		const settings = paradisReadClaudeEffortSettings({ effortLevel: 'high', modelSettings: { 'claude-fable-5-1': { effortLevel: 'low' }, 'claude-haiku-4-5': { effortLevel: 'low' }, broken: 3 } }, undefined);
		const defaults = (list: typeof models) => list.map(model => `${model.id}=${model.defaultEffort ?? '-'}`);
		assert.deepStrictEqual({
			names: ['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5', 'claude-opus-4-8[1m]', 'gpt-5.5', 'claude-opus'].map(paradisClaudeModelDisplayName),
			settings,
			fromSettings: defaults(paradisApplyClaudeDefaultEfforts(models, settings)),
			fromEnv: defaults(paradisApplyClaudeDefaultEfforts(models, paradisReadClaudeEffortSettings({ effortLevel: 'high' }, ' xhigh '))),
			none: defaults(paradisApplyClaudeDefaultEfforts(models, paradisReadClaudeEffortSettings(undefined, undefined))),
		}, {
			names: ['Opus 5.5', 'Haiku 4.5', 'Sonnet 5', 'Opus 4.8 · 1M', undefined, undefined],
			settings: { effortLevel: 'high', modelEffortLevels: { 'claude-fable-5-1': 'low', 'claude-haiku-4-5': 'low' } },
			// haiku はエフォート非対応なので設定があっても添えない。最上位の effortLevel は古いモデル（Sonnet 5）にだけ効き、
			// 後から出た Opus 5.5 はそのモデルの既定になる
			fromSettings: ['opus=-', 'claude-fable-5-1=low', 'sonnet=high', 'opus[1m]=-', 'custom-model=-', 'haiku=-'],
			// 環境変数の xhigh を選べない opus[1m] は次を見るが、effortLevel は Opus 5.5 に効かない
			fromEnv: ['opus=xhigh', 'claude-fable-5-1=xhigh', 'sonnet=xhigh', 'opus[1m]=-', 'custom-model=-', 'haiku=-'],
			none: ['opus=-', 'claude-fable-5-1=-', 'sonnet=-', 'opus[1m]=-', 'custom-model=-', 'haiku=-'],
		});
	});

	test('最上位の effortLevel は 2.1.251 より前からあるモデルにだけ効き、設定から読めない値は飛ばす（Claude Code 2.1.293 で実測）', () => {
		const model = (id: string, resolvedModel: string) => ({ id, resolvedModel, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
		const models = [model('haiku', 'claude-haiku-5-5'), model('sonnet', 'claude-sonnet-5-5'), model('claude-sonnet-5', 'claude-sonnet-5'), model('my-gateway-model', 'my-gateway-model')];
		const defaults = (settings: unknown) => paradisApplyClaudeDefaultEfforts(models, paradisReadClaudeEffortSettings(settings, undefined)).map(entry => `${entry.id}=${entry.defaultEffort ?? '-'}`);
		assert.deepStrictEqual({
			topLevelOnly: defaults({ effortLevel: 'low' }),
			both: defaults({ effortLevel: 'low', modelSettings: { 'claude-haiku-5-5': { effortLevel: 'high' } } }),
			otherModelOnly: defaults({ effortLevel: 'low', modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'high' } } }),
			unreadable: defaults({ effortLevel: 'max', modelSettings: { 'claude-haiku-5-5': { effortLevel: 'max' } } }),
		}, {
			// 実測: Haiku 5.5・Sonnet 5.5 は medium（そのモデルの既定）、Sonnet 5 は low
			topLevelOnly: ['haiku=-', 'sonnet=-', 'claude-sonnet-5=low', 'my-gateway-model=low'],
			both: ['haiku=high', 'sonnet=-', 'claude-sonnet-5=low', 'my-gateway-model=low'],
			otherModelOnly: ['haiku=-', 'sonnet=high', 'claude-sonnet-5=low', 'my-gateway-model=low'],
			// 実測: modelSettings の max は読まれず Haiku 5.5 の既定（medium）になる
			unreadable: ['haiku=-', 'sonnet=-', 'claude-sonnet-5=-', 'my-gateway-model=-'],
		});
	});

	test('設定を自分で書いている人の定義は変えない。書いていなければ取れた一覧を使い、取れていなければ既定のまま', () => {
		const catalogs: IParadisAgentModelCatalog[] = [{ agentId: 'codex', cliVersion: 'v', fetchedAt: 0, models: paradisParseCodexModelList(CODEX_RESULT) }];
		const codexModels = (configurationService: TestConfigurationService, list: readonly IParadisAgentModelCatalog[]) => paradisResolveAgentTemplates(configurationService, list).find(agent => agent.id === 'codex')?.models?.map(model => model.id);

		const unset = new TestConfigurationService();
		const before = codexModels(unset, []);
		const after = codexModels(unset, catalogs);
		const custom = new TestConfigurationService({ 'paradis.workspaceSwitch.agents': [{ id: 'codex', label: 'Codex', command: 'codex {prompt}', models: [{ id: 'mine', flag: '--model mine' }] }, { id: 'none', label: 'x', command: 'x' }] });

		assert.deepStrictEqual({
			before,
			after,
			custom: paradisResolveAgentTemplates(custom, catalogs).map(agent => `${agent.id}:${agent.models?.map(model => model.id).join(',')}`),
		}, {
			before: PARADIS_DEFAULT_AGENT_COMMANDS.find(agent => agent.id === 'codex')?.models?.map(model => model.id),
			after: ['gpt-6-astra'],
			custom: ['codex:mine'],
		});
	});

	test('今か過去の既定値をそのまま書き写した設定は、書いていないものとして CLI の一覧を使う', () => {
		const catalogs: IParadisAgentModelCatalog[] = [{ agentId: 'codex', cliVersion: 'v', fetchedAt: 0, models: paradisParseCodexModelList(CODEX_RESULT) }];
		const resolve = (value: unknown) => {
			const configurationService = new TestConfigurationService({ 'paradis.workspaceSwitch.agents': value });
			return {
				userDefined: paradisIsAgentListUserDefined(configurationService),
				codex: paradisResolveAgentTemplates(configurationService, catalogs).find(agent => agent.id === 'codex')?.models?.map(model => model.id).join(','),
			};
		};
		const edited = JSON.parse(JSON.stringify(PARADIS_PAST_DEFAULT_AGENT_COMMANDS[2]));
		edited[1].models.pop();
		assert.deepStrictEqual({
			current: resolve(JSON.parse(JSON.stringify(PARADIS_DEFAULT_AGENT_COMMANDS))),
			past: PARADIS_PAST_DEFAULT_AGENT_COMMANDS.map(resolve),
			edited: resolve(edited),
		}, {
			current: { userDefined: false, codex: 'gpt-6-astra' },
			past: [
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
				{ userDefined: false, codex: 'gpt-6-astra' },
			],
			edited: { userDefined: true, codex: 'gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna,gpt-5.5' },
		});
	});

	test('既定から外した Gemini CLI の行を書き写しただけなら Antigravity CLI の行に差し替え、書き換えた Gemini CLI の行は残す', () => {
		// gemini 行が既定にあった最後の世代（その後の世代は Antigravity CLI の行を持つ）
		const lastWithGemini = [...PARADIS_PAST_DEFAULT_AGENT_COMMANDS].reverse().find(generation => (generation as readonly { id: string }[]).some(agent => agent.id === 'gemini'));
		const copied = JSON.parse(JSON.stringify(lastWithGemini));
		const edited = JSON.parse(JSON.stringify(copied));
		edited[2].label = 'My Gemini';
		const withAntigravity = [...JSON.parse(JSON.stringify(copied)), { id: 'antigravity', label: 'My agy', command: 'agy {prompt}' }];
		const describe = (value: unknown) => {
			const configurationService = new TestConfigurationService({ 'paradis.workspaceSwitch.agents': value });
			return {
				agents: paradisResolveAgentTemplates(configurationService, []).map(agent => `${agent.id}:${agent.label}`),
				userDefined: paradisIsAgentListUserDefined(configurationService),
			};
		};
		assert.deepStrictEqual({
			copied: describe(copied),
			edited: describe(edited),
			withAntigravity: describe(withAntigravity),
			defaults: paradisResolveAgentTemplates(new TestConfigurationService(), []).map(agent => agent.id),
		}, {
			copied: { agents: ['claude:Claude Code', 'codex:Codex', 'antigravity:Antigravity CLI'], userDefined: false },
			edited: { agents: ['claude:Claude Code', 'codex:Codex', 'gemini:My Gemini'], userDefined: true },
			withAntigravity: { agents: ['claude:Claude Code', 'codex:Codex', 'antigravity:My agy'], userDefined: true },
			defaults: ['claude', 'codex', 'opencode', 'antigravity'],
		});
	});

	test('利用者が書いた Codex の定義にある --effort と --full-auto は、今の CLI が受け付けるフラグに読み替える', () => {
		const edited = JSON.parse(JSON.stringify(PARADIS_PAST_DEFAULT_AGENT_COMMANDS[2]));
		edited[1].models.pop();
		edited.push({ id: 'mine', label: 'Mine', command: '/opt/bin/codex --full-auto {prompt}' }, { id: 'other', label: 'Other', command: 'other --effort high', efforts: [{ id: 'high', flag: '--effort high' }] });
		const templates = paradisResolveAgentTemplates(new TestConfigurationService({ 'paradis.workspaceSwitch.agents': edited }), []);
		const byId = (id: string) => templates.find(agent => agent.id === id)!;
		assert.deepStrictEqual({
			codex: paradisResolveAgentLaunchFlags(byId('codex'), { modelId: 'gpt-5.6-sol', effortId: 'ultra', permissionId: 'full-auto' }),
			claude: paradisResolveAgentLaunchFlags(byId('claude'), { modelId: 'opus', effortId: 'max' }),
			mine: byId('mine').command,
			other: byId('other').efforts?.map(effort => effort.flag),
		}, {
			codex: { model: '--model gpt-5.6-sol', effort: '-c model_reasoning_effort=ultra', permission: '--sandbox workspace-write --ask-for-approval on-request' },
			claude: { model: '--model opus', effort: '--effort max', permission: '' },
			mine: '/opt/bin/codex --sandbox workspace-write --ask-for-approval on-request {prompt}',
			other: ['--effort high'],
		});
	});

	test('既定の行を書き写した行だけを今の既定に差し替え、足した行・消した行・並べ替えはそのまま残す', () => {
		const catalogs: IParadisAgentModelCatalog[] = [{ agentId: 'codex', cliVersion: 'v', fetchedAt: 0, models: paradisParseCodexModelList(CODEX_RESULT) }];
		const past = PARADIS_PAST_DEFAULT_AGENT_COMMANDS[2] as readonly { id: string }[];
		const row = (id: string) => JSON.parse(JSON.stringify(past.find(candidate => candidate.id === id)));
		const modifiedClaude = { ...row('claude'), label: 'My Claude' };
		const describe = (value: unknown) => {
			const configurationService = new TestConfigurationService({ 'paradis.workspaceSwitch.agents': value });
			return {
				agents: paradisResolveAgentTemplates(configurationService, catalogs).map(agent => `${agent.id}:${agent.label}:${agent.models?.map(model => model.id).join(',') ?? '-'}`),
				fixed: paradisIsAgentListUserDefined(configurationService),
				usesCatalog: paradisAgentListUsesCatalog(configurationService),
				plan: paradisAgentListResetPlan(configurationService),
			};
		};
		assert.deepStrictEqual({
			reorderedWithAdded: describe([row('codex'), { id: 'mine', label: 'Mine', command: 'mine {prompt}' }, row('claude')]),
			deletedOnly: describe([row('codex')]),
			modified: describe([modifiedClaude, { id: 'gemini', label: 'Gemini CLI', command: 'gemini {prompt}' }]),
		}, {
			reorderedWithAdded: {
				agents: ['codex:Codex:gpt-6-astra', 'mine:Mine:-', 'claude:Claude Code:fable,opus,sonnet,haiku,opusplan'],
				fixed: true, usesCatalog: true, plan: { addedIds: ['mine'], modifiedIds: [], blockedLayers: [] },
			},
			deletedOnly: {
				agents: ['codex:Codex:gpt-6-astra'],
				fixed: false, usesCatalog: true, plan: { addedIds: [], modifiedIds: [], blockedLayers: [] },
			},
			modified: {
				agents: ['claude:My Claude:fable,opus,sonnet,haiku,opusplan', 'gemini:Gemini CLI:-'],
				fixed: true, usesCatalog: false, plan: { addedIds: [], modifiedIds: ['claude', 'gemini'], blockedLayers: [] },
			},
		});
	});

	test('既定へ戻せない層（フォルダの設定・ポリシー）に値があれば、それを知らせる材料を返す', () => {
		class LayeredConfigurationService extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				return { ...super.inspect<T>(key), userValue: undefined, userLocalValue: undefined, workspaceFolderValue: [] as T, policyValue: [] as T };
			}
		}
		const configurationService = new LayeredConfigurationService({ 'paradis.workspaceSwitch.agents': [{ id: 'mine', label: 'Mine', command: 'mine' }] });
		assert.deepStrictEqual(paradisAgentListResetPlan(configurationService), { addedIds: ['mine'], modifiedIds: [], blockedLayers: ['workspaceFolder', 'policy'] });
	});

	test('Codex の読み替えは、モデルのフラグ・引用符付き・{effort}・env や npx 経由・引用符付きパス・exec にも効く', () => {
		const effortFlag = (id: string) => ({ id, flag: `--effort ${id}` });
		const rows = [
			{ id: 'a', label: 'A', command: 'env CODEX_HOME=/tmp/x codex --effort {effort} {prompt}', models: [{ id: 'm', flag: '--model m --effort "high"' }], efforts: [{ id: 'high', flag: 'high' }] },
			{ id: 'b', label: 'B', command: 'npx -y @openai/codex@0.155.1 {prompt}', efforts: [{ id: 'low', flag: `--effort='low'` }], permissions: [{ id: 'auto', label: 'auto', flag: '--full-auto' }] },
			{ id: 'c', label: 'C', command: '"/Applications/My Tools/codex" {prompt}', efforts: [effortFlag('max')] },
			{ id: 'd', label: 'D', command: 'codex -m gpt-5.5 exec --full-auto {prompt}', permissions: [{ id: 'auto', label: 'auto', flag: '--full-auto' }] },
			{ id: 'e', label: 'E', command: 'X=1 codex-wrapper --full-auto {prompt}', efforts: [effortFlag('max')] },
		];
		const templates = paradisResolveAgentTemplates(new TestConfigurationService({ 'paradis.workspaceSwitch.agents': rows }), []);
		assert.deepStrictEqual(templates.map(agent => ({
			command: agent.command,
			flags: [...agent.models ?? [], ...agent.efforts ?? [], ...agent.permissions ?? []].map(option => option.flag),
		})), [
			{ command: 'env CODEX_HOME=/tmp/x codex -c model_reasoning_effort={effort} {prompt}', flags: ['--model m -c model_reasoning_effort=high', 'high'] },
			{ command: 'npx -y @openai/codex@0.155.1 {prompt}', flags: ['-c model_reasoning_effort=low', '--sandbox workspace-write --ask-for-approval on-request'] },
			{ command: '"/Applications/My Tools/codex" {prompt}', flags: ['-c model_reasoning_effort=max'] },
			// exec は --ask-for-approval を受け付けない
			{ command: 'codex -m gpt-5.5 exec --sandbox workspace-write {prompt}', flags: ['--sandbox workspace-write'] },
			// Codex ではないコマンドは変えない
			{ command: 'X=1 codex-wrapper --full-auto {prompt}', flags: ['--effort max'] },
		]);
	});

	test('古い CLI の displayName の括弧は二重にしない', () => {
		const stdout = JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: [{ value: 'opus[1m]', displayName: 'Opus (1M context)', description: 'For long sessions' }] } } });
		assert.deepStrictEqual(paradisParseClaudeModelList(stdout).map(model => model.label), ['opus[1m] (Opus · 1M context)']);
	});

	test('既定の定義を変えたら、変える前の値を過去の既定値（paradisAgentListPastDefaults.ts）の末尾に足す', () => {
		// この指紋が変わったら、変える前の PARADIS_DEFAULT_AGENT_COMMANDS を JSON の形で
		// PARADIS_PAST_DEFAULT_AGENT_COMMANDS へ足してから、ここの値を新しい指紋に書き換える
		assert.strictEqual(stringHash(JSON.stringify(PARADIS_DEFAULT_AGENT_COMMANDS), 0), 1771407022);
	});
});
