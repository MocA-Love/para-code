// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { agentModelOptions, claudeModelCatalogKey, claudeModelDisplayName, claudeModelOptionsFromAgents, matchAgentModel } from './agentModels.js';
import type { WorktreeAgentDef } from './store.js';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** PC がインストール済みの Claude Code（2.1.283）から一覧を取れたときに配る Claude の定義（縮めたもの）。 */
const PC_AGENTS: WorktreeAgentDef[] = [
	{
		id: 'claude', label: 'Claude Code',
		efforts: EFFORTS.map(id => ({ id, flag: `--effort ${id}` })),
		models: [
			{ id: 'opus', label: 'opus (Opus 5.5)', resolvedModel: 'claude-opus-5-5', flag: '--model opus', efforts: EFFORTS },
			{ id: 'claude-fable-5-1', label: 'claude-fable-5-1 (Fable 5.1)', resolvedModel: 'claude-fable-5-1', flag: '--model claude-fable-5-1', efforts: EFFORTS },
			{ id: 'claude-opus-5', label: 'claude-opus-5 (Opus 5)', resolvedModel: 'claude-opus-5', flag: '--model claude-opus-5', efforts: EFFORTS },
			{ id: 'haiku', label: 'haiku (Haiku 4.5)', resolvedModel: 'claude-haiku-4-5-20251001', flag: '--model haiku', efforts: [] },
			{ id: 'opusplan', label: 'opusplan', flag: '--model opusplan', efforts: EFFORTS },
		],
	},
	{ id: 'codex', label: 'Codex' },
];

const summary = (options: ReturnType<typeof agentModelOptions>) => options.map(option => `${option.id}|${option.label}|${option.aliases.join(',')}|${option.efforts.length}`);

describe('Claude のモデル候補', () => {
	test('固定表は別名の行に版を書かず、Haiku 5.5 も effort を持つ', () => {
		expect(summary(agentModelOptions('claude'))).toEqual([
			'fable|Fable|claude-fable-5-2|5',
			'opus|Opus|claude-opus-5-6|5',
			'sonnet|Sonnet|claude-sonnet-5-6|5',
			'haiku|Haiku|claude-haiku-5-5|5',
		]);
		expect(agentModelOptions('codex')).toEqual([]);
	});

	test('PC の一覧が無いときは、固定表に無い版で動いている会話のモデルを足し、エフォートを選べるようにする', () => {
		const extra = (model: string | undefined, catalog?: ReturnType<typeof agentModelOptions>) => summary(agentModelOptions('claude', catalog, model)).slice(4);
		expect({
			previous: extra('claude-opus-5-5'),
			matched: matchAgentModel('claude', 'claude-opus-5-5', agentModelOptions('claude', undefined, 'claude-opus-5-5'))?.efforts,
			current: extra('claude-opus-5-6'),
			alias: extra('opus'),
			old: extra('claude-haiku-4-5-20251001'),
			unknown: extra('my-gateway-model'),
			none: extra(undefined),
			fromPc: summary(agentModelOptions('claude', claudeModelOptionsFromAgents(PC_AGENTS), 'claude-sonnet-5-5')).length,
		}).toEqual({
			previous: ['claude-opus-5-5|Opus 5.5|claude-opus-5-5|5'],
			matched: EFFORTS,
			current: [],
			alias: [],
			old: [],
			unknown: [],
			none: [],
			fromPc: 5,
		});
	});

	test('固定表でも、会話で動いている版の行だけは版つきで出し、使用中の行は変わらない', () => {
		const running = (model: string) => {
			const options = agentModelOptions('claude', undefined, model);
			const current = matchAgentModel('claude', model, options);
			return [options.map(option => option.label), current?.id, current?.label];
		};
		expect({
			current: running('claude-opus-5-6'),
			long: running('claude-opus-5-6[1m]'),
			dated: running('claude-haiku-5-5-20260101'),
			previous: running('claude-sonnet-5-5'),
			alias: running('opus'),
		}).toEqual({
			current: [['Fable', 'Opus 5.6', 'Sonnet', 'Haiku'], 'opus', 'Opus 5.6'],
			long: [['Fable', 'Opus 5.6', 'Sonnet', 'Haiku'], 'opus', 'Opus 5.6'],
			dated: [['Fable', 'Opus', 'Sonnet', 'Haiku 5.5'], 'haiku', 'Haiku 5.5'],
			previous: [['Fable', 'Opus', 'Sonnet', 'Haiku', 'Sonnet 5.5'], 'claude-sonnet-5-5', 'Sonnet 5.5'],
			alias: [['Fable', 'Opus', 'Sonnet', 'Haiku'], 'opus', 'Opus'],
		});
	});

	test('PC の一覧は正式IDが付いているときだけ使い、ラベルは括弧の中を名前にする', () => {
		const fromPc = claudeModelOptionsFromAgents(PC_AGENTS);
		const oldPc = claudeModelOptionsFromAgents([{ id: 'claude', label: 'Claude Code', models: [{ id: 'opus', label: 'opus (Opus 5)', flag: '--model opus' }] }]);
		expect({ fromPc: fromPc && summary(fromPc), oldPc, none: claudeModelOptionsFromAgents(undefined), empty: agentModelOptions('claude', []).length }).toEqual({
			fromPc: [
				'opus|Opus 5.5|claude-opus-5-5|5',
				'claude-fable-5-1|Fable 5.1|claude-fable-5-1|5',
				'claude-opus-5|Opus 5|claude-opus-5|5',
				'haiku|Haiku 4.5|claude-haiku-4-5-20251001|0',
				'opusplan|opusplan||5',
			],
			oldPc: undefined,
			none: undefined,
			empty: 4,
		});
	});

	test('動いているモデルは完全一致で照合し、claude-opus-5-5 を Opus 5 と取り違えない', () => {
		const pcOptions = claudeModelOptionsFromAgents(PC_AGENTS) ?? [];
		const match = (model: string | undefined, options = agentModelOptions('claude')) => matchAgentModel('claude', model, options)?.label;
		expect({
			fixed: ['claude-opus-5-6', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-opus-5', 'claude-fable-5', 'claude-fable-5-1', 'opus', 'claude-opus-5-6[1m]', undefined].map(model => match(model)),
			pc: ['claude-opus-5-5', 'claude-opus-5', 'claude-haiku-4-5-20251001', 'claude-fable-5-1'].map(model => match(model, pcOptions)),
			names: ['claude-opus-5-5', 'claude-fable-5', 'claude-haiku-4-5-20251001', 'claude-mythos-5-1', 'gpt-5.5'].map(claudeModelDisplayName),
		}).toEqual({
			fixed: ['Opus', undefined, 'Fable', 'Haiku', undefined, undefined, undefined, 'Opus', 'Opus', undefined],
			pc: ['Opus 5.5', 'Opus 5', 'Haiku 4.5', 'Fable 5.1'],
			names: ['Opus 5.5', 'Fable 5', 'Haiku 4.5', 'Mythos 5.1', undefined],
		});
	});

	test('モデルの一覧はスペースが分かれば PC とスペースの組で覚え、手元と SSH のスペースで混ぜない', () => {
		expect({
			local: claudeModelCatalogKey('pc-1', 'ws-local'),
			ssh: claudeModelCatalogKey('pc-1', 'ws-ssh'),
			noSpace: claudeModelCatalogKey('pc-1', undefined),
			empty: claudeModelCatalogKey('pc-1', ''),
		}).toEqual({
			local: 'pc-1\nws-local',
			ssh: 'pc-1\nws-ssh',
			noSpace: 'pc-1',
			empty: 'pc-1',
		});
	});
});
