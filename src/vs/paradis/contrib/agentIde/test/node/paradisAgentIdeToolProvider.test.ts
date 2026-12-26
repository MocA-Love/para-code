/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisMcpOwningWindowRequest, IParadisMcpPaneAgentStatus, IParadisMcpToolCallContext, ParadisMcpCallerKind, ParadisMcpOwningWindowResult } from '../../../agentBrowser/common/paradisMcpToolProvider.js';
import { IParadisAgentIdeInternal, ParadisAgentIdeRequest, ParadisAgentIdeResult } from '../../common/paradisAgentIde.js';
import { IParadisAgentIdeClock, IParadisAgentIdeSettings, ParadisAgentIdeToolProvider, paradisRegisterAgentIdeActionRefusal } from '../../node/paradisAgentIdeToolProvider.js';

const CALLER = 'caller-token';
const TARGET = 'target-secret-token';

class FakeClock implements IParadisAgentIdeClock {
	time = 1_000_000;
	onSleep: (() => void) | undefined;
	now(): number {
		return this.time;
	}
	async sleep(ms: number): Promise<void> {
		this.time += ms;
		this.onSleep?.();
	}
}

function text(result: unknown): { readonly isError: boolean; readonly body: string } {
	const value = result as { content: { text: string }[]; isError?: boolean };
	return { isError: value.isError === true, body: value.content[0].text };
}

// Claude Code 2.1.283 / codex-cli 0.155.1 の実際の画面の形（文言は CLI の文字列から拾った）。
// 選択肢の文言はこのソースを表示した画面で判定が当たらないよう、単語を連ねて組み立てる。
const words = (...parts: string[]) => parts.join(' ');
const CURSOR = '\u276f';
const CLAUDE_TRUST_DIALOG = [
	'\u256d\u2500\u2500\u2500\u2500\u256e',
	' Accessing workspace:',
	'',
	' /Users/example/projects/demo',
	'',
	' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known',
	' open source project, or work from your team). If not, take a moment to review what\'s in this folder first.',
	'',
	` ${CURSOR} ${words('No,', 'exit')}`,
	`   ${words('Yes,', 'I', 'trust', 'this', 'folder')}`,
].join('\n');
const CODEX_TRUST_DIALOG = [
	'> You are in /Users/example/projects/demo',
	'',
	'  Do you trust the contents of this directory? Working with untrusted contents comes with higher risk of prompt injection.',
	'',
	`\u203a 1. ${words('Yes,', 'continue')}`,
	`  2. ${words('No,', 'quit')}`,
].join('\n');
// 2.1.283 を auto mode（既定）で起動した実機の画面の末尾。入力欄の下は「? for shortcuts」ではなく権限モードの表示
const CLAUDE_READY_AUTO_MODE = [
	'\u2500'.repeat(40),
	'\u276f ',
	'\u2500'.repeat(40),
	'  \u23f5\u23f5 auto mode on (shift+tab to cycle) \u00b7 \u2190 for agents',
].join('\n');
// codex-cli 0.160.0 の Plan メニューと更新の案内（Orca、MIT License、Copyright (c) 2026 Lovecast Inc. の
// 録画を描いた画面の末尾）
const CODEX_PLAN_MENU = [
	'  Implement this plan?',
	'',
	'\u203a 1. Yes, implement this plan          Switch to Default and start coding',
	'  2. Yes, clear context and implement  Start a fresh thread (current context: 2% used)',
	'  3. No, stay in Plan mode             Continue planning with the model',
	'',
	`  ${words('enter', 'select', '\u00b7', 'esc', 'back')}`,
].join('\n');
const CODEX_UPDATE_NOTICE = [
	'\u203a Ask Codex to do anything',
	'',
	'  Update available \u00b7 0.159.0 \u2192 0.160.0',
	'',
	'\u203a 1. Update now (runs `npm install -g @openai/codex`)',
	'  2. Skip',
	'  3. Skip until next version',
	'',
	`  ${words('enter', 'continue', '\u00b7', 'esc', 'skip')}`,
].join('\n');
const CLAUDE_READY = [
	'\u256d\u2500\u2500\u256e',
	'\u2502 \u276f  \u2502',
	'\u2570\u2500\u2500\u256f',
	'  ? for shortcuts',
].join('\n');

suite('ParadisAgentIdeToolProvider', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { actionsEnabled?: boolean; shellCommands?: boolean; caller?: ParadisMcpCallerKind } = {}) {
		const statuses = new Map<string, IParadisMcpPaneAgentStatus>();
		const marks = new Map<string, 'pending' | 'unverifiable'>();
		const hookTokens = new Set<string>([TARGET]);
		const calls: ParadisAgentIdeRequest[] = [];
		const state = { screen: '', agent: true, gone: false, launchedAt: undefined as number | undefined, launchedIdle: false };
		const internal = (): IParadisAgentIdeInternal => ({ paneToken: TARGET, status: 'idle', agent: state.agent, screen: state.screen, ...(state.launchedAt !== undefined ? { launchedAt: state.launchedAt } : {}), ...(state.launchedIdle ? { launchedIdle: true } : {}) });
		const respond = (request: ParadisAgentIdeRequest): ParadisAgentIdeResult => {
			switch (request.op) {
				case 'listTerminals': return { ok: true, data: { terminals: [] } };
				case 'resolveWriteTarget': return { ok: true, data: { terminal: request.terminal }, internal: internal() };
				case 'sendInput': return { ok: true, data: { terminal: request.terminal, typed: true, pressed_enter: false } };
				case 'sendKey': return { ok: true, data: { terminal: request.terminal, key: request.key } };
				case 'probeTerminal': return state.gone ? { ok: true, data: {}, internal: { gone: true } } : { ok: true, data: { id: request.terminal }, internal: internal() };
				default: return { ok: false, error: `unexpected ${request.op}` };
			}
		};
		const context: IParadisMcpToolCallContext = {
			callOwningWindow: async <T>(request: IParadisMcpOwningWindowRequest): Promise<ParadisMcpOwningWindowResult<T>> => {
				assert.strictEqual(request.args[0], CALLER);
				const call = request.args[1] as ParadisAgentIdeRequest;
				calls.push(call);
				return { ok: true, value: respond(call) as T };
			},
			getPaneAgentStatus: token => statuses.get(token),
			getUnconfirmedRelease: token => marks.get(token),
			hasAgentHookHistory: token => hookTokens.has(token),
			classifyCaller: async () => options.caller ?? 'pane',
		};
		const clock = new FakeClock();
		const settings: IParadisAgentIdeSettings = {
			actionsEnabled: () => options.actionsEnabled ?? true,
			actionScope: () => 'space',
			readOtherSpaces: () => false,
			shellCommands: () => options.shellCommands ?? false,
		};
		const provider = new ParadisAgentIdeToolProvider(settings, undefined, clock);
		return { provider, calls, statuses, marks, hookTokens, state, clock, context };
	}

	const ops = (calls: ParadisAgentIdeRequest[]) => calls.map(call => call.op === 'sendKey' ? `sendKey:${call.key}` : call.op);

	test('a built-in caller goes through the same target checks, decides its tier after resolving the target, and nothing is typed when it is refused', async () => {
		const route = (env: ReturnType<typeof setup>, decide: (target: { agent: boolean; pressesEnter: boolean }) => string | undefined) => {
			const seen: string[] = [];
			return {
				seen,
				value: {
					callWindow: async (request: object) => {
						const call = request as ParadisAgentIdeRequest;
						env.calls.push(call);
						return {
							...(call.op === 'resolveWriteTarget' ? { ok: true, data: { terminal: call.terminal }, internal: { paneToken: TARGET, status: 'idle', agent: env.state.agent, screen: env.state.screen } } : {}),
							...(call.op === 'sendInput' ? { ok: true, data: { typed: true } } : {}),
							...(call.op === 'sendKey' ? { ok: true, data: { key: call.key } } : {}),
						};
					},
					hooks: env.context,
					confirm: async (target: { agent: boolean; pressesEnter: boolean }) => {
						seen.push(`${target.agent ? 'agent' : 'shell'}:${target.pressesEnter ? 'enter' : 'no-enter'}`);
						return decide(target);
					},
				},
			};
		};
		const toAgent = setup();
		const agentRoute = route(toAgent, () => undefined);
		const sent = text(await toAgent.provider.callBuiltinWrite('send_terminal_input', { terminal: 't_1', text: 'go', press_enter: true }, agentRoute.value));
		const shell = setup({ shellCommands: true });
		shell.state.agent = false;
		const shellRoute = route(shell, target => !target.agent && target.pressesEnter ? 'needs the user' : undefined);
		const refused = text(await shell.provider.callBuiltinWrite('send_terminal_input', { terminal: 't_1', text: 'ls', press_enter: true }, shellRoute.value));
		const keyRoute = route(shell, () => undefined);
		const key = text(await shell.provider.callBuiltinWrite('send_terminal_key', { terminal: 't_1', key: 'ctrl_c' }, keyRoute.value));
		const off = setup({ actionsEnabled: false });
		const offRoute = route(off, () => undefined);
		const disabled = text(await off.provider.callBuiltinWrite('send_terminal_input', { terminal: 't_1', text: 'go', press_enter: false }, offRoute.value));
		// cancelled after the text was typed: Enter is not pressed, and the answer says the text is left on the line
		const cancelled = setup();
		const abort = new AbortController();
		const cancelRoute = route(cancelled, () => undefined);
		const callWindow = cancelRoute.value.callWindow;
		cancelRoute.value.callWindow = async (request: object) => {
			const result = await callWindow(request);
			if ((request as ParadisAgentIdeRequest).op === 'sendInput') {
				abort.abort();
			}
			return result;
		};
		const afterPaste = text(await cancelled.provider.callBuiltinWrite('send_terminal_input', { terminal: 't_1', text: 'go', press_enter: true }, cancelRoute.value, abort.signal));
		assert.deepStrictEqual({
			sent: [sent.isError, ops(toAgent.calls), agentRoute.seen],
			afterPaste: [afterPaste.body.endsWith('still on the terminal\'s input line.'), ops(cancelled.calls)],
			refused: [refused, shellRoute.seen],
			key: [key.isError, keyRoute.seen],
			shellCalls: ops(shell.calls),
			disabled: [disabled.isError, off.calls.length],
		}, {
			sent: [false, ['resolveWriteTarget', 'sendInput', 'resolveWriteTarget', 'sendKey:enter'], ['agent:enter']],
			afterPaste: [true, ['resolveWriteTarget', 'sendInput']],
			refused: [{ isError: true, body: 'needs the user' }, ['shell:enter']],
			key: [false, ['shell:no-enter']],
			shellCalls: ['resolveWriteTarget', 'resolveWriteTarget', 'sendKey:ctrl_c'],
			disabled: [true, 0],
		});
	});

	test('ignores tools it does not own', async () => {
		const { provider, context } = setup();
		assert.strictEqual(await provider.callTool(CALLER, 'take_snapshot', {}, undefined, context), undefined);
	});

	test('reading works with actions off, and the settings are reported', async () => {
		const { provider, context } = setup({ actionsEnabled: false });
		const result = text(await provider.callTool(CALLER, 'list_terminals', {}, undefined, context));
		assert.deepStrictEqual({ isError: result.isError, body: JSON.parse(result.body) }, {
			isError: false,
			body: { actions_enabled: false, action_scope: 'space', read_other_spaces: false, shell_commands: false, terminals: [] },
		});
	});

	test('actions are refused when turned off, or when the caller process is not in its pane', async () => {
		const off = setup({ actionsEnabled: false });
		const unverified = setup({ caller: 'unverified' });
		const tunnel = setup({ caller: 'tunnel' });
		const results = [
			text(await off.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: true }, undefined, off.context)).isError,
			text(await unverified.provider.callTool(CALLER, 'launch_agent', { agent: 'claude' }, undefined, unverified.context)).isError,
			text(await tunnel.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, tunnel.context)).isError,
			// フォルダの登録も同じ門を通る（読みだけの設定・SSH の戻り経路では書けない）
			text(await off.provider.callTool(CALLER, 'add_repository_space', { path: '/work/tools' }, undefined, off.context)).isError,
			text(await tunnel.provider.callTool(CALLER, 'add_repository_space', { path: '/work/tools' }, undefined, tunnel.context)).isError,
		];
		assert.deepStrictEqual({ results, calls: [off.calls.length, unverified.calls.length, tunnel.calls.length] }, { results: [true, true, true, true, true], calls: [0, 0, 0] });
	});

	test('a registered refusal stops actions from that pane, but not reading', async () => {
		const { provider, context, calls } = setup();
		const seen: string[] = [];
		const registration = paradisRegisterAgentIdeActionRefusal(async (paneToken, toolName) => {
			seen.push(`${paneToken} ${toolName}`);
			return paneToken === CALLER ? 'no from this pane' : undefined;
		});
		try {
			const launch = text(await provider.callTool(CALLER, 'launch_agent', { agent: 'claude' }, undefined, context));
			const send = text(await provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: false }, undefined, context));
			const read = text(await provider.callTool(CALLER, 'list_terminals', {}, undefined, context));
			assert.deepStrictEqual({ launch, send, read: read.isError, seen, calls: ops(calls) }, {
				launch: { isError: true, body: 'no from this pane' },
				send: { isError: true, body: 'no from this pane' },
				read: false,
				seen: [`${CALLER} launch_agent`, `${CALLER} send_terminal_input`],
				calls: ['listTerminals'],
			});
		} finally {
			registration.dispose();
		}
		const after = text(await provider.callTool(CALLER, 'create_terminal', {}, undefined, context));
		assert.strictEqual(after.body.includes('no from this pane'), false);
	});

	test('reading also needs a verified caller; over the SSH return path it works but actions are shown as unavailable', async () => {
		const unverified = setup({ caller: 'unverified' });
		const tunnel = setup({ caller: 'tunnel' });
		const refusedRead = text(await unverified.provider.callTool(CALLER, 'list_terminals', {}, undefined, unverified.context));
		const refusedWait = text(await unverified.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input' }, undefined, unverified.context));
		const listed = JSON.parse(text(await tunnel.provider.callTool(CALLER, 'list_terminals', {}, undefined, tunnel.context)).body);
		assert.deepStrictEqual({
			refused: [refusedRead.isError, refusedWait.isError, unverified.calls.length],
			actionsEnabled: listed.actions_enabled,
			note: typeof listed.actions_note,
		}, { refused: [true, true, 0], actionsEnabled: false, note: 'string' });
	});

	test('Enter is refused after a release that no verified hook confirmed yet', async () => {
		const { provider, context, statuses, marks } = setup();
		statuses.set(TARGET, { status: 'review', changedAt: 2 });
		marks.set(TARGET, 'pending');
		const pending = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, context));
		marks.set(TARGET, 'unverifiable');
		const unverifiable = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, context));
		// The viewer acknowledged the review, so the status entry is gone; the mark must still hold.
		statuses.delete(TARGET);
		const acknowledged = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, context));
		assert.deepStrictEqual([pending.isError, unverifiable.isError, unverifiable.body.includes('leaves pressing Enter there to the user'), acknowledged.isError], [true, true, true, true]);
	});

	// 確かめないまま解けた待ちには、まだ許可の確認が出ているかもしれない。数字・矢印・Esc・貼り付けでも答えてしまう。
	// ただし tmux・WSL のペインの印は端末を閉じるまで残るので、確認の出ていない画面への入力は止めない。
	test('keys and text without Enter are refused after an unconfirmed release only while the screen shows a prompt or cannot be read', async () => {
		const { provider, context, statuses, marks, calls, state } = setup();
		statuses.set(TARGET, { status: 'review', changedAt: 2 });
		const results: string[] = [];
		for (const mark of ['unverifiable', 'pending'] as const) {
			marks.set(TARGET, mark);
			for (const screen of ['Do you want to proceed?\n\u276f 1. Yes\n  2. No', undefined, CLAUDE_READY]) {
				state.screen = screen as string;
				const key = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'escape' }, undefined, context));
				const typed = text(await provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: '1', press_enter: false }, undefined, context));
				results.push(`${mark}:${screen === undefined ? 'unreadable' : screen === CLAUDE_READY ? 'ready' : 'prompt'}:${key.isError}:${typed.isError}`);
			}
		}
		// Enter は画面に関係なく今までどおり断る
		const enter = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, context));
		assert.deepStrictEqual({ results, enterRefused: enter.isError, sent: ops(calls).filter(op => op !== 'resolveWriteTarget' && op !== 'probeTerminal') }, {
			results: [
				'unverifiable:prompt:true:true',
				'unverifiable:unreadable:true:true',
				'unverifiable:ready:false:false',
				'pending:prompt:true:true',
				'pending:unreadable:true:true',
				'pending:ready:false:false',
			],
			enterRefused: true,
			sent: ['sendKey:escape', 'sendInput', 'sendKey:escape', 'sendInput'],
		});
	});

	test('pasted text that looks like a prompt does not block its own Enter, but a prompt already on screen does', async () => {
		const typed = setup();
		const own = text(await typed.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'Reply (y/n) when done', press_enter: true }, undefined, typed.context));
		// the fake window shows the pasted text after the paste
		const onScreen = setup();
		onScreen.state.screen = 'Do you want to proceed?';
		const blocked = text(await onScreen.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'hello', press_enter: true }, undefined, onScreen.context));
		assert.deepStrictEqual([own.isError, blocked.isError, ops(onScreen.calls)], [false, true, ['resolveWriteTarget']]);
	});

	test('putting a prompt phrase in the text does not hide a real prompt that appears after the paste', async () => {
		const { provider, context, state, clock, calls } = setup();
		clock.onSleep = () => { state.screen = 'Reply (y/n) when done\nDo you want to proceed?'; };
		const result = text(await provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'Reply (y/n) when done', press_enter: true }, undefined, context));
		assert.deepStrictEqual({ isError: result.isError, ops: ops(calls) }, { isError: true, ops: ['resolveWriteTarget', 'sendInput', 'resolveWriteTarget'] });
	});

	test('Enter is refused while a confirmation prompt is on screen', async () => {
		const { provider, context, state, calls } = setup();
		state.screen = 'Bash command\n  rm -rf build\nDo you want to proceed?\n\u276f 1. Yes\n  2. No';
		const result = text(await provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, context));
		assert.deepStrictEqual({ isError: result.isError, ops: ops(calls) }, { isError: true, ops: ['resolveWriteTarget'] });
	});

	test('paste and Enter are separate calls, and the status is checked again before Enter', async () => {
		const { provider, context, calls, statuses, clock } = setup();
		clock.onSleep = () => statuses.set(TARGET, { status: 'permission', changedAt: clock.time });
		const refused = text(await provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: true }, undefined, context));
		assert.deepStrictEqual({ isError: refused.isError, typed: refused.body.startsWith('The text was typed, but Enter was not pressed'), ops: ops(calls) }, {
			isError: true, typed: true, ops: ['resolveWriteTarget', 'sendInput', 'resolveWriteTarget'],
		});
	});

	// Codex の自動の審査が決めるかもしれない間は、待つ側には作業中、送る側には許可待ち（確認の画面が出ているかもしれない）
	test('an approval the Codex reviewer may still decide does not end a wait, but Enter is refused', async () => {
		const send = setup();
		send.statuses.set(TARGET, { status: 'permission', changedAt: 0, reviewing: true });
		const key = text(await send.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, send.context));
		const wait = async (reviewing: boolean) => {
			const env = setup();
			env.statuses.set(TARGET, { status: 'permission', changedAt: 0, ...(reviewing ? { reviewing: true as const } : {}) });
			const result = JSON.parse(text(await env.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input', timeout_seconds: 20 }, undefined, env.context)).body);
			return { met: result.met, status: result.status };
		};
		assert.deepStrictEqual({ refused: key.isError, sent: ops(send.calls), reviewing: await wait(true), asked: await wait(false) }, {
			refused: true, sent: ['resolveWriteTarget'], reviewing: { met: false, status: 'working' }, asked: { met: true, status: 'waiting_for_permission' },
		});
	});

	test('Enter goes through for an idle agent, and the pane token never reaches the agent', async () => {
		const { provider, context, calls } = setup();
		const result = text(await provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: true }, undefined, context));
		assert.deepStrictEqual({ isError: result.isError, ops: ops(calls), leaked: result.body.includes(TARGET) }, {
			isError: false, ops: ['resolveWriteTarget', 'sendInput', 'resolveWriteTarget', 'sendKey:enter'], leaked: false,
		});
	});

	test('Enter is refused while working, without hook history, and for plain shells unless allowed', async () => {
		const working = setup();
		working.statuses.set(TARGET, { status: 'working', changedAt: 1 });
		const noHooks = setup();
		noHooks.hookTokens.clear();
		const shell = setup();
		shell.state.agent = false;
		const shellAllowed = setup({ shellCommands: true });
		shellAllowed.state.agent = false;
		const run = async (fixture: ReturnType<typeof setup>) => text(await fixture.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, fixture.context)).isError;
		assert.deepStrictEqual([await run(working), await run(noHooks), await run(shell), await run(shellAllowed)], [true, true, true, false]);
	});

	test('agent_stopped waits for the agent to start and finish', async () => {
		const { provider, context, statuses, clock } = setup({ actionsEnabled: false });
		let polls = 0;
		clock.onSleep = () => {
			polls++;
			if (polls === 2) {
				statuses.set(TARGET, { status: 'working', changedAt: clock.time });
			} else if (polls === 4) {
				statuses.set(TARGET, { status: 'review', changedAt: clock.time });
			}
		};
		const result = JSON.parse(text(await provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, context)).body);
		assert.deepStrictEqual({ met: result.met, reason: result.reason, status: result.status, waited: result.waited_seconds, leaked: JSON.stringify(result).includes(TARGET) }, { met: true, reason: 'stopped', status: 'finished', waited: 4, leaked: false });
	});

	test('agent_stopped does not report silence as finished, and gives a launched agent longer to start', async () => {
		const plain = setup({ actionsEnabled: false });
		const silent = JSON.parse(text(await plain.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, plain.context)).body);
		const launched = setup({ actionsEnabled: false });
		launched.state.launchedAt = launched.clock.time;
		const starting = JSON.parse(text(await launched.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped', timeout_seconds: 30 }, undefined, launched.context)).body);
		assert.deepStrictEqual([
			{ met: silent.met, reason: silent.reason, waited: silent.waited_seconds },
			{ met: starting.met, timedOut: starting.timed_out },
		], [
			{ met: false, reason: 'no_agent_status', waited: 5 },
			{ met: false, timedOut: true },
		]);
	});

	test('nothing is typed into a startup trust dialog, and waits report it as needing the user', async () => {
		const send = setup();
		send.hookTokens.clear();
		send.state.screen = CLAUDE_TRUST_DIALOG;
		const paste = text(await send.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: '1', press_enter: false }, undefined, send.context));
		const key = text(await send.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'escape' }, undefined, send.context));

		const wait = setup({ actionsEnabled: false });
		wait.state.launchedAt = wait.clock.time;
		wait.state.screen = CODEX_TRUST_DIALOG;
		const stopped = JSON.parse(text(await wait.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, wait.context)).body);
		const needsInput = JSON.parse(text(await wait.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input' }, undefined, wait.context)).body);

		assert.deepStrictEqual({
			paste: { isError: paste.isError, trust: paste.body.includes('trust') },
			key: key.isError,
			sent: ops(send.calls),
			stopped: { met: stopped.met, reason: stopped.reason, blockedBy: stopped.blocked_by, status: stopped.status, waited: stopped.waited_seconds },
			needsInput: { met: needsInput.met, blockedBy: needsInput.blocked_by },
		}, {
			paste: { isError: true, trust: true },
			key: true,
			sent: ['resolveWriteTarget', 'resolveWriteTarget'],
			stopped: { met: true, reason: 'needs_input', blockedBy: 'trust_dialog', status: 'waiting_for_permission', waited: 0 },
			needsInput: { met: true, blockedBy: 'trust_dialog' },
		});
	});

	test('a trust dialog text on screen does not block a pane that already reported hooks, unless it was just launched', async () => {
		const reported = setup();
		reported.state.screen = CLAUDE_TRUST_DIALOG;
		const typed = text(await reported.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: false }, undefined, reported.context));
		const launched = setup();
		launched.state.screen = CLAUDE_TRUST_DIALOG;
		launched.state.launchedAt = launched.clock.time;
		const refused = text(await launched.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: 'go', press_enter: false }, undefined, launched.context));
		assert.deepStrictEqual({ typed: typed.isError, refused: refused.isError }, { typed: false, refused: true });
	});

	test('a Codex menu after the turn (Plan mode) or at startup (update notice) is reported as waiting for a choice, and nothing is sent to it', async () => {
		// Plan メニューは Stop hook の後に描かれる。止まったと見えた直後にもう一度画面を見る
		const plan = setup({ actionsEnabled: false });
		let polls = 0;
		plan.clock.onSleep = () => {
			polls++;
			if (polls === 1) {
				plan.statuses.set(TARGET, { status: 'working', changedAt: plan.clock.time });
			} else if (polls === 2) {
				plan.statuses.set(TARGET, { status: 'review', changedAt: plan.clock.time });
			} else {
				plan.state.screen = CODEX_PLAN_MENU;
			}
		};
		const stopped = JSON.parse(text(await plan.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, plan.context)).body);

		const send = setup();
		send.statuses.set(TARGET, { status: 'review', changedAt: send.clock.time });
		send.state.screen = CODEX_PLAN_MENU;
		const enter = text(await send.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'enter' }, undefined, send.context));
		const down = text(await send.provider.callTool(CALLER, 'send_terminal_key', { terminal: 't_1', key: 'down' }, undefined, send.context));
		const digit = text(await send.provider.callTool(CALLER, 'send_terminal_input', { terminal: 't_1', text: '1', press_enter: false }, undefined, send.context));
		const needsInput = JSON.parse(text(await send.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input' }, undefined, send.context)).body);

		// 更新の案内の上に入力欄の案内が残っていても、準備完了とは言わない
		const update = setup({ actionsEnabled: false });
		update.hookTokens.clear();
		update.state.launchedAt = update.clock.time;
		update.state.launchedIdle = true;
		update.state.screen = CODEX_UPDATE_NOTICE;
		const startup = JSON.parse(text(await update.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, update.context)).body);

		assert.deepStrictEqual({
			stopped: { met: stopped.met, reason: stopped.reason, status: stopped.status, menu: stopped.choice_menu, asksUser: stopped.hint.includes('ask the user') },
			refused: [enter, down, digit].map(result => ({ isError: result.isError, names: result.body.includes('Implement this plan?') })),
			sent: ops(send.calls),
			needsInput: { met: needsInput.met, reason: needsInput.reason, kind: needsInput.choice_menu.kind },
			startup: { met: startup.met, reason: startup.reason, status: startup.status, kind: startup.choice_menu.kind, selected: startup.choice_menu.options[startup.choice_menu.selected] },
		}, {
			stopped: {
				met: true,
				reason: 'needs_choice',
				status: 'waiting_for_choice',
				menu: {
					kind: 'plan_implement',
					title: 'Implement this plan?',
					options: ['Yes, implement this plan - Switch to Default and start coding', 'Yes, clear context and implement - Start a fresh thread (current context: 2% used)', 'No, stay in Plan mode - Continue planning with the model'],
					selected: 0,
				},
				asksUser: true,
			},
			refused: [{ isError: true, names: true }, { isError: true, names: true }, { isError: true, names: true }],
			sent: ['resolveWriteTarget', 'resolveWriteTarget', 'resolveWriteTarget', 'probeTerminal'],
			needsInput: { met: true, reason: 'needs_choice', kind: 'plan_implement' },
			startup: { met: true, reason: 'needs_choice', status: 'waiting_for_choice', kind: 'update', selected: 'Update now (runs `npm install -g @openai/codex`)' },
		});
	});

	test('an agent launched without a prompt is reported ready once its input box shows', async () => {
		const idle = setup({ actionsEnabled: false });
		idle.state.launchedAt = idle.clock.time;
		idle.state.launchedIdle = true;
		idle.clock.onSleep = () => { idle.state.screen = CLAUDE_READY; };
		const ready = JSON.parse(text(await idle.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, idle.context)).body);

		// hook がまだ届いていない相手（Codex の初回など）には Enter を促さない（送っても断られる）
		const autoMode = setup({ actionsEnabled: false });
		autoMode.hookTokens.clear();
		autoMode.state.launchedAt = autoMode.clock.time;
		autoMode.state.launchedIdle = true;
		autoMode.state.screen = CLAUDE_READY_AUTO_MODE;
		const readyWithoutHooks = JSON.parse(text(await autoMode.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped' }, undefined, autoMode.context)).body);

		const prompted = setup({ actionsEnabled: false });
		prompted.state.launchedAt = prompted.clock.time;
		prompted.state.screen = CLAUDE_READY;
		const starting = JSON.parse(text(await prompted.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'agent_stopped', timeout_seconds: 10 }, undefined, prompted.context)).body);

		assert.deepStrictEqual([
			{ met: ready.met, reason: ready.reason, waited: ready.waited_seconds, promptsEnter: ready.hint.includes('press_enter=true') },
			{ met: readyWithoutHooks.met, reason: readyWithoutHooks.reason, waited: readyWithoutHooks.waited_seconds, promptsEnter: readyWithoutHooks.hint.includes('press_enter=true') },
			{ met: starting.met, timedOut: starting.timed_out },
		], [
			{ met: true, reason: 'ready', waited: 1, promptsEnter: true },
			{ met: true, reason: 'ready', waited: 0, promptsEnter: false },
			{ met: false, timedOut: true },
		]);
	});

	test('a terminal closed while waiting ends the wait; an unknown one is an error', async () => {
		const closing = setup({ actionsEnabled: false });
		closing.clock.onSleep = () => { closing.state.gone = true; };
		const closed = JSON.parse(text(await closing.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input' }, undefined, closing.context)).body);
		const missing = setup({ actionsEnabled: false });
		missing.state.gone = true;
		const unknown = text(await missing.provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input' }, undefined, missing.context));
		assert.deepStrictEqual([{ met: closed.met, reason: closed.reason }, unknown.isError], [{ met: false, reason: 'terminal_closed' }, true]);
	});

	test('text wait times out with a hint and can succeed', async () => {
		const { provider, context, state, clock } = setup({ actionsEnabled: false });
		const timedOut = JSON.parse(text(await provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'text', text: 'DONE', timeout_seconds: 3 }, undefined, context)).body);
		clock.onSleep = () => { state.screen = 'build\nDONE 42'; };
		const met = JSON.parse(text(await provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'text', text: 'DONE', timeout_seconds: 3 }, undefined, context)).body);
		assert.deepStrictEqual(
			[{ met: timedOut.met, timedOut: timedOut.timed_out, waited: timedOut.waited_seconds }, { met: met.met, tail: met.screen_tail }],
			[{ met: false, timedOut: true, waited: 3 }, { met: true, tail: 'build\nDONE 42' }],
		);
	});

	test('concurrent waits per pane are limited', async () => {
		const { provider, context, clock } = setup({ actionsEnabled: false });
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		clock.sleep = async ms => { clock.time += ms; await gate; };
		const first = provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input', timeout_seconds: 10 }, undefined, context);
		const second = provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input', timeout_seconds: 10 }, undefined, context);
		await new Promise(resolve => setTimeout(resolve, 0));
		const third = text(await provider.callTool(CALLER, 'wait_for_terminal', { terminal: 't_1', until: 'needs_input', timeout_seconds: 1 }, undefined, context));
		release();
		await Promise.all([first, second]);
		assert.deepStrictEqual(third.isError, true);
	});

	test('guide and server instructions are available without a window', async () => {
		const { provider } = setup({ actionsEnabled: false });
		const guide = text(await provider.callTool(CALLER, 'read_para_code_guide', {}));
		assert.deepStrictEqual({ guide: guide.body.startsWith('# Para Code IDE tools'), instructions: provider.instructions().includes('read_para_code_guide') }, { guide: true, instructions: true });
	});
});
