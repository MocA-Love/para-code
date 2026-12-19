// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { paradisParseRexServerMessage, PARADIS_REX_AGENT_WINDOW_ID, type IParadisRexListMessage } from '@para/protocol';
import { isRexAgentTerminal, rexAgentRendererTarget, rexAgentStatus, rexAgentTerminalsFromList, sameRexAgentTerminals } from './rexAgentTerminals.js';
import { rexStateFromList } from './rexWireMap.js';

function list(raw: object): IParadisRexListMessage {
	const message = paradisParseRexServerMessage({ t: 'rex-list', rev: 1, hosts: [], ...raw });
	if (message?.t !== 'rex-list') {
		throw new Error('not a list');
	}
	return message;
}

const PANE_A = 'rex:local|block:aaa';
const PANE_B = 'rex:local|block:bbb';
const PANE_C = 'rex:local|block:ccc';

const LIST = list({
	status: 'ok', access: 'input',
	hosts: [{
		hostId: 'local', label: '', sessions: [{
			sessionId: 'session:1', label: 'work',
			windows: [{ windowId: 'window:1', label: 'editor', active: true, panes: [
				{ pane: PANE_A, blockId: 'block:aaa', label: 'shell', title: '✳ 調査', focused: true, agent: { kind: 'claude', running: true, state: 'blocked', waitKind: 'permission', chat: { id: 1_000_000_000, token: 'rex-agent-a' } } },
				{ pane: PANE_B, blockId: 'block:bbb', label: 'shell', focused: false },
			] }],
			detached: [{ pane: PANE_C, blockId: 'block:ccc', label: 'codex', focused: false, agent: { kind: 'codex', chat: { id: 1_000_000_001, token: 'rex-agent-c' } } }],
		}],
	}],
});

describe('rexAgentTerminalsFromList', () => {
	test('会話を開けるペインだけを、今のターミナルと同じ形の宛先にする（ウィンドウの外のペインも）', () => {
		expect(rexAgentTerminalsFromList(LIST)).toEqual([
			{ terminalKey: PANE_A, id: 1_000_000_000, windowId: PARADIS_REX_AGENT_WINDOW_ID, rendererGeneration: 1, title: '✳ 調査', agent: true, agentToken: 'rex-agent-a', agentStatus: 'permission', agentKind: 'claude', running: true },
			{ terminalKey: PANE_C, id: 1_000_000_001, windowId: PARADIS_REX_AGENT_WINDOW_ID, rendererGeneration: 1, title: 'codex', agent: true, agentToken: 'rex-agent-c', agentKind: 'codex', running: false },
		]);
	});

	test('会話を開けないペイン（OpenCode・どの会話か決められない Codex）は宛先にせず、行の印には理由を残す', () => {
		const message = list({
			status: 'ok', access: 'input',
			hosts: [{ hostId: 'local', label: '', sessions: [{ sessionId: 'session:1', label: 'work', windows: [{ windowId: 'window:1', label: 'w', active: true, panes: [
				{ pane: PANE_A, blockId: 'block:aaa', label: 'opencode', focused: true, agent: { kind: 'opencode', running: true, state: 'working', unavailable: 'unsupported' } },
				{ pane: PANE_B, blockId: 'block:bbb', label: 'codex', focused: false, agent: { kind: 'codex', running: true, unavailable: 'ambiguous' } },
				{ pane: PANE_C, blockId: 'block:ccc', label: 'agy', focused: false, agent: { kind: 'antigravity', running: true, chat: { id: 1_000_000_002, token: 'rex-agent-g' } } },
			] }] }] }],
		});
		expect({
			terminals: rexAgentTerminalsFromList(message).map(terminal => [terminal.terminalKey, terminal.agentKind]),
			marks: rexStateFromList(message).hosts[0]!.sessions[0]!.windows[0]!.panes.map(pane => pane.agent),
		}).toEqual({
			terminals: [[PANE_C, 'antigravity']],
			marks: [
				{ kind: 'opencode', running: true, status: 'working', unavailable: 'unsupported' },
				{ kind: 'codex', running: true, unavailable: 'ambiguous' },
				{ kind: 'antigravity', running: true },
			],
		});
	});

	test('連携が使えない一覧からは何も作らない', () => {
		expect(rexAgentTerminalsFromList(list({ status: 'off' }))).toEqual([]);
	});

	test('一覧の行にもエージェントの印と状態を載せる', () => {
		const panes = rexStateFromList(LIST).hosts[0]!.sessions[0]!.windows.flatMap(window => window.panes);
		expect(panes.map(pane => pane.agent)).toEqual([{ kind: 'claude', running: true, status: 'permission' }, undefined, { kind: 'codex', running: false }]);
	});

	test('宛先の印は id と token で決まり、Rex のペインはウィンドウではなく Rex ブリッジが宛先', () => {
		const [a] = rexAgentTerminalsFromList(LIST);
		expect([
			rexAgentRendererTarget(a!),
			rexAgentRendererTarget({ ...a!, agentToken: 'rex-agent-other' }) !== rexAgentRendererTarget(a!),
			isRexAgentTerminal(a),
			isRexAgentTerminal({ windowId: 3 }),
		]).toEqual([JSON.stringify(['rex', 1_000_000_000, 'rex-agent-a']), true, true, false]);
	});

	test('状態は今のターミナルの言葉にし、動いていなければ出さない', () => {
		expect([
			rexAgentStatus({ running: true, state: 'working' }),
			rexAgentStatus({ running: true, state: 'blocked', waitKind: 'question' }),
			rexAgentStatus({ running: true, state: 'blocked' }),
			rexAgentStatus({ running: true, state: 'idle' }),
			rexAgentStatus({ state: 'working' }),
			rexAgentStatus(undefined),
		]).toEqual(['working', 'question', 'permission', undefined, undefined, undefined]);
	});

	test('同じ中身なら同じとみなす（一覧が届くたびに購読をやり直さない）', () => {
		const first = rexAgentTerminalsFromList(LIST);
		const second = rexAgentTerminalsFromList(LIST);
		expect([sameRexAgentTerminals(first, second), sameRexAgentTerminals(first, second.slice(1)), sameRexAgentTerminals(first, [{ ...first[0]!, agentStatus: 'working' }, first[1]!])]).toEqual([true, false, false]);
	});
});
