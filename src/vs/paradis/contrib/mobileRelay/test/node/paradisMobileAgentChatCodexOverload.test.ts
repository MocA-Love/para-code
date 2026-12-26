/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { fireParadisAgentHookEvent, onParadisAgentTurnEnded } from '../../../agentBrowser/node/paradisAgentHookBus.js';
import { paradisCodexApprovalReviews } from '../../../agentBrowser/node/paradisCodexApprovalReviews.js';
import { paradisHeldApprovalNotifyAction } from '../../../agentBrowser/common/paradisCodexApprovalReview.js';
import { ParadisMobileAgentChat } from '../../node/paradisMobileAgentChat.js';
import { createParadisTestAgentChat } from './paradisMobileAgentChatTestChat.js';

// Codex の承認のカードを待つこと（自動の審査が先に決める）と、モデルが混み合って止まったターンを自動で続けること。
// rollout の行の形は codex-cli 0.165.0 を偽の API サーバーで動かして写したもの（2026-10-29）。

const THREAD = '01a18692-2cd8-7230-848e-c3681f9fe6bc';

interface IMessage { readonly role: string; readonly kind: string; readonly text: string; readonly tool?: string; readonly notice?: true }
interface ITailerAccess {
	readonly ready: Promise<void>;
	readonly epoch: string;
	readonly messages: readonly IMessage[];
	currentInteraction(): { readonly kind: string; readonly id: string } | null;
	hasPendingApproval(): boolean;
}
interface IChatAccess {
	codexOverloadRetryDelaysMs: readonly number[];
	readonly tailers: Map<string, ITailerAccess>;
	readonly hookProcessing: Map<string, Promise<void>>;
	readonly codexRolloutOrigins: Map<string, string>;
	readonly activeTurnTokens: Set<string>;
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!predicate()) {
		if (Date.now() >= deadline) {
			throw new Error(message);
		}
		await new Promise<void>(resolve => setTimeout(resolve, 5));
	}
}

function line(type: string, payload: Record<string, unknown>): string {
	return `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`;
}

interface IHarness {
	readonly token: string;
	readonly rollout: string;
	readonly chat: ParadisMobileAgentChat;
	readonly access: IChatAccess;
	readonly actions: Record<string, unknown>[];
	tailer(): ITailerAccess;
	hook(event: string, extra?: Record<string, unknown>): Promise<void>;
	append(...lines: string[]): Promise<void>;
}

async function withCodexHarness(run: (harness: IHarness) => Promise<void>): Promise<void> {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'paradis-codex-overload-')));
	const previous = process.env['CODEX_HOME'];
	process.env['CODEX_HOME'] = root;
	const folder = join(root, 'sessions', '2026', '10', '29');
	await mkdir(folder, { recursive: true });
	const rollout = join(folder, `rollout-2026-10-29T16-31-29-${THREAD}.jsonl`);
	await writeFile(rollout, line('session_meta', { id: THREAD, cwd: '/workspace', originator: 'codex-tui', cli_version: '0.165.0', source: 'cli' }));
	const token = 'pane-codex-overload';
	const actions: Record<string, unknown>[] = [];
	const chat = createParadisTestAgentChat(
		() => { },
		(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
		() => { }, new NullLogService(),
	);
	const access = chat as unknown as IChatAccess;
	const holdMs = paradisCodexApprovalReviews.holdMs;
	paradisCodexApprovalReviews.holdMs = 80;
	access.codexOverloadRetryDelaysMs = [40, 40, 2_000];
	const harness: IHarness = {
		token, rollout, chat, access, actions,
		tailer: () => access.tailers.get(token)!,
		hook: async (event, extra) => {
			fireParadisAgentHookEvent({ token, event, sessionId: THREAD, transcriptPath: rollout, cwd: '/workspace', at: Date.now(), ...extra });
			await waitFor(() => !access.hookProcessing.has(token), `${event} was not processed`);
		},
		append: async (...lines) => appendFile(rollout, lines.join('')),
	};
	try {
		chat.setEagerTailing(true);
		assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
		access.codexRolloutOrigins.set(rollout, 'root');
		await harness.hook('UserPromptSubmit', { payload: { prompt: 'ログインして' } });
		await waitFor(() => access.tailers.has(token), 'the pane session was not established');
		await harness.tailer().ready;
		await run(harness);
	} finally {
		chat.dispose();
		paradisCodexApprovalReviews.forget(token);
		paradisCodexApprovalReviews.holdMs = holdMs;
		if (previous === undefined) {
			delete process.env['CODEX_HOME'];
		} else {
			process.env['CODEX_HOME'] = previous;
		}
		await rm(root, { recursive: true, force: true });
	}
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const approvalCards = (tailer: ITailerAccess) => tailer.messages.filter(message => message.tool === 'approval_request').length;

suite('ParadisMobileAgentChat with Codex', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('holds a Codex approval card until the auto-reviewer had time, and never shows one it settled', () => withCodexHarness(async harness => {
		const tool = { toolName: 'mcp__para_browser__click_by', toolInput: { role: 'button', name: 'ログイン' } };
		// 自動の審査が数秒で許可した（PostToolUse が来た）
		await harness.hook('PreToolUse', { ...tool, toolUseId: 'call_1' });
		await harness.hook('PermissionRequest', tool);
		const notifyHold = harness.chat.codexApprovalNotifyHold(harness.token);
		const whileHeld = { card: harness.tailer().currentInteraction(), pending: harness.tailer().hasPendingApproval(), notifyHeld: notifyHold !== undefined };
		await harness.hook('PostToolUse', { ...tool, toolUseId: 'call_1' });
		await sleep(160);
		const settled = {
			card: harness.tailer().currentInteraction(), cards: approvalCards(harness.tailer()), pending: harness.tailer().hasPendingApproval(),
			settledWhileHeld: harness.chat.codexHeldApprovalSettledSince(harness.token, notifyHold?.since ?? 0),
			notifyHeldAfter: harness.chat.codexApprovalNotifyHold(harness.token) !== undefined,
		};

		// 審査が決めないまま待ち終えた → カードを出す。その後、審査の拒否が rollout に書かれたら消える（hook は来ない）
		await harness.hook('PreToolUse', { ...tool, toolUseId: 'call_2' });
		await harness.hook('PermissionRequest', tool);
		await waitFor(() => harness.tailer().currentInteraction()?.kind === 'approval', 'the held approval was never shown');
		const shown = harness.tailer().currentInteraction()?.id;
		await harness.append(
			line('response_item', { type: 'function_call', name: 'click_by', namespace: 'mcp__para_browser', arguments: '{"role":"button","name":"ログイン"}', call_id: 'call_2' }),
			line('response_item', { type: 'function_call_output', call_id: 'call_2', output: [{ type: 'input_text', text: 'This action was rejected due to unacceptable risk.\nReason: fake deny' }] }),
		);
		await waitFor(() => harness.tailer().currentInteraction() === null, 'the denied approval stayed on the card');

		assert.deepStrictEqual({ whileHeld, settled, shown, cards: approvalCards(harness.tailer()), pending: harness.tailer().hasPendingApproval() }, {
			whileHeld: { card: null, pending: true, notifyHeld: true },
			settled: { card: null, cards: 0, pending: false, settledWhileHeld: true, notifyHeldAfter: false },
			shown: 'call_2',
			cards: 1,
			pending: false,
		});
	}));

	test('shows the held card at once when the prompt is on screen, and drops it when the review is seen to end', () => withCodexHarness(async harness => {
		paradisCodexApprovalReviews.holdMs = 60_000;
		const tool = { toolName: 'Bash', toolInput: { command: 'sleep 9' } };
		const live = () => (harness.chat as unknown as { liveStates: Map<string, { phase: string }> }).liveStates.get(harness.token)?.phase;
		const state = () => ({ card: harness.tailer().currentInteraction()?.kind, cards: approvalCards(harness.tailer()), pending: harness.tailer().hasPendingApproval(), live: live() });
		await harness.hook('PreToolUse', { ...tool, toolUseId: 'call_1' });
		await harness.hook('PermissionRequest', tool);
		await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
		const reviewing = state();
		paradisCodexApprovalReviews.noteSettledOnScreen(harness.token, paradisCodexApprovalReviews.screenPanes()[0].since);
		await waitFor(() => !harness.tailer().hasPendingApproval(), 'the settled approval stayed');
		const allowed = state();
		// 見誤りで解いた後に確認が出たら、カードを戻す
		paradisCodexApprovalReviews.notePromptOnScreen(harness.token, paradisCodexApprovalReviews.screenPanes()[0].since);
		await waitFor(() => harness.tailer().currentInteraction() !== null, 'the prompt after a wrong release was not shown');
		const late = state();
		await harness.hook('PostToolUse', { ...tool, toolUseId: 'call_1' });
		await waitFor(() => !harness.tailer().hasPendingApproval(), 'the finished approval stayed');

		await harness.hook('PreToolUse', { ...tool, toolUseId: 'call_2' });
		await harness.hook('PermissionRequest', tool);
		paradisCodexApprovalReviews.noteProgramStatus(harness.token, 'blocked', 'permission');
		await waitFor(() => harness.tailer().currentInteraction() !== null, 'the prompt was not shown');
		assert.deepStrictEqual({ reviewing, allowed, late, prompt: state() }, {
			reviewing: { card: undefined, cards: 0, pending: true, live: 'tool' },
			allowed: { card: undefined, cards: 0, pending: false, live: 'tool' },
			late: { card: 'approval', cards: 1, pending: true, live: 'permission' },
			prompt: { card: 'approval', cards: 2, pending: true, live: 'permission' },
		});
	}));

	test('shows the card of a sub-agent whose approval is still open when the parent stops', () => withCodexHarness(async harness => {
		const child = { payload: { agent_id: 'child', agent_type: 'worker' } };
		await harness.hook('PermissionRequest', { toolName: 'Bash', toolInput: { command: 'touch a' }, ...child });
		await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
		await harness.hook('Stop');
		const held = harness.tailer().currentInteraction()?.kind;
		await sleep(160);
		const shown = { card: harness.tailer().currentInteraction()?.kind, cards: approvalCards(harness.tailer()) };
		await harness.hook('SubagentStop', child);
		await waitFor(() => !harness.tailer().hasPendingApproval(), 'the approval of the stopped sub-agent stayed');
		assert.deepStrictEqual({ held, shown }, { held: undefined, shown: { card: 'approval', cards: 1 } });
	}));

	test('drops the held card when the turn fails without a hook, but not for the end of an older turn', () => withCodexHarness(async harness => {
		// ParadisAgentBrowserService の受け口の代わり
		const settle = onParadisAgentTurnEnded(({ token, endedAt }) => paradisCodexApprovalReviews.noteTurnEnded(token, endedAt));
		try {
			paradisCodexApprovalReviews.holdMs = 60_000;
			const older = line('event_msg', { type: 'task_complete', turn_id: 'turn-0' });
			await sleep(5);
			await harness.hook('PermissionRequest', { toolName: 'Bash', toolInput: { command: 'touch a' } });
			await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
			await harness.append(older);
			await sleep(300);
			const afterOlder = harness.tailer().hasPendingApproval();
			await harness.append(line('event_msg', { type: 'task_complete', turn_id: 'turn-1', error: { message: 'limit', codex_error_info: 'usage_limit_exceeded' } }));
			await waitFor(() => !harness.tailer().hasPendingApproval(), 'the approval of the failed turn stayed');
			assert.deepStrictEqual({ afterOlder, cards: approvalCards(harness.tailer()), watched: paradisCodexApprovalReviews.screenPanes() }, { afterOlder: true, cards: 0, watched: [] });
		} finally {
			settle.dispose();
		}
	}));

	test('does not end a waiting approval for a turn end found when the conversation is read from the start', () => withCodexHarness(async harness => {
		const settle = onParadisAgentTurnEnded(({ token, endedAt }) => paradisCodexApprovalReviews.noteTurnEnded(token, endedAt));
		try {
			paradisCodexApprovalReviews.holdMs = 60_000;
			await harness.hook('PermissionRequest', { toolName: 'Bash', toolInput: { command: 'touch a' } });
			await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
			// 短く書き直すと、先頭から読み直す。接続先の時計が進んでいて、前のターンの終わりが要求より後に見える
			const { epoch } = harness.tailer();
			const end = (at: number) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-0' } })}\n`;
			await writeFile(harness.rollout, end(Date.now() + 1_000));
			await waitFor(() => harness.tailer().epoch !== epoch, 'the conversation was not read again');
			await sleep(300);
			const afterReread = paradisCodexApprovalReviews.isHeld(harness.token);
			await harness.append(end(Date.now() + 2_000));
			await waitFor(() => !paradisCodexApprovalReviews.isHeld(harness.token), 'the approval of the ended turn stayed');
			assert.strictEqual(afterReread, true);
		} finally {
			settle.dispose();
		}
	}));

	test('never brings back the card of an approval that settled while others were waiting', () => withCodexHarness(async harness => {
		// 説明の付いた要求は、実行のツールの呼び出しと入力が一致しないので、合成 id で列に入る
		const call = (command: string, toolUseId: string) => ({ toolName: 'Bash', toolInput: { command }, toolUseId });
		const asked = (command: string) => ({ toolName: 'Bash', toolInput: { command, description: `run ${command}` } });
		const cards = () => harness.tailer().messages.filter(message => message.tool === 'approval_request').map(message => message.text);
		for (const [command, id] of [['touch a', 'call_a'], ['touch b', 'call_b']]) {
			await harness.hook('PreToolUse', call(command, id));
			await harness.hook('PermissionRequest', asked(command));
		}
		await harness.hook('PostToolUse', call('touch a', 'call_a'));
		await sleep(160);
		const afterLimit = cards();
		await harness.hook('Stop');

		// 画面の見誤りで解いた 2 件のうち、後で終わった方は戻さない
		paradisCodexApprovalReviews.holdMs = 60_000;
		for (const [command, id] of [['touch c', 'call_c'], ['touch d', 'call_d']]) {
			await harness.hook('PreToolUse', call(command, id));
			await harness.hook('PermissionRequest', asked(command));
		}
		await waitFor(() => harness.tailer().hasPendingApproval(), 'the approvals were not queued');
		const { since } = paradisCodexApprovalReviews.screenPanes()[0];
		paradisCodexApprovalReviews.noteSettledOnScreen(harness.token, since);
		await waitFor(() => !harness.tailer().hasPendingApproval(), 'the released approvals stayed');
		await harness.hook('PostToolUse', call('touch c', 'call_c'));
		paradisCodexApprovalReviews.notePromptOnScreen(harness.token, since);
		await sleep(40);
		assert.deepStrictEqual({ afterLimit, afterPrompt: cards().slice(afterLimit.length) }, { afterLimit: ['Bash: touch b'], afterPrompt: ['Bash: touch d'] });
	}));

	test('keeps the card back when the review was seen to end before the card was queued, until the prompt appears', () => withCodexHarness(async harness => {
		paradisCodexApprovalReviews.holdMs = 60_000;
		const queued = harness.hook('PermissionRequest', { toolName: 'Bash', toolInput: { command: 'touch a' } });
		const { since } = paradisCodexApprovalReviews.screenPanes()[0];
		paradisCodexApprovalReviews.noteSettledOnScreen(harness.token, since);
		await queued;
		await sleep(40);
		const released = { cards: approvalCards(harness.tailer()), pending: harness.tailer().hasPendingApproval() };
		paradisCodexApprovalReviews.notePromptOnScreen(harness.token, since);
		await sleep(40);
		assert.deepStrictEqual({ released, prompt: approvalCards(harness.tailer()) }, { released: { cards: 0, pending: false }, prompt: 1 });
	}));

	test('an approval shown after waiting for the review, or after a wrong release, carries what it asks to run in the card and in the conversation', () => withCodexHarness(async harness => {
		paradisCodexApprovalReviews.holdMs = 60_000;
		const view = async () => {
			const chat = await harness.chat.getDesktopChat(harness.token, undefined);
			return { operation: chat?.approvalOperation?.input, lines: chat?.messages.filter(message => message.tool === 'approval_request').map(message => message.text) };
		};
		const ask = async (command: string, toolUseId: string) => {
			const tool = { toolName: 'Bash', toolInput: { command, description: 'Run the tests' } };
			await harness.hook('PreToolUse', { ...tool, toolUseId });
			await harness.hook('PermissionRequest', tool);
			await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
			return async () => {
				await harness.hook('PostToolUse', { ...tool, toolUseId });
				await waitFor(() => !harness.tailer().hasPendingApproval(), 'the finished approval stayed');
			};
		};
		const since = () => paradisCodexApprovalReviews.screenPanes()[0].since;
		const finish = await ask('npm test', 'call_1');
		const held = await view();
		paradisCodexApprovalReviews.notePromptOnScreen(harness.token, since());
		await waitFor(() => harness.tailer().currentInteraction() !== null, 'the prompt was not shown');
		const shown = await view();
		await finish();
		await ask('npm run lint', 'call_2');
		paradisCodexApprovalReviews.noteSettledOnScreen(harness.token, since());
		await waitFor(() => !harness.tailer().hasPendingApproval(), 'the settled approval stayed');
		const released = await view();
		paradisCodexApprovalReviews.notePromptOnScreen(harness.token, since());
		await waitFor(() => harness.tailer().currentInteraction() !== null, 'the prompt after a wrong release was not shown');
		assert.deepStrictEqual({ held, shown, released, restored: await view() }, {
			held: { operation: undefined, lines: [] },
			shown: { operation: { command: 'npm test', description: 'Run the tests' }, lines: ['Bash: npm test'] },
			released: { operation: undefined, lines: ['Bash: npm test'] },
			restored: { operation: { command: 'npm run lint', description: 'Run the tests' }, lines: ['Bash: npm test', 'Bash: npm run lint'] },
		});
	}));

	test('shows the held card when the pane is let go without knowing how the approval ended', () => withCodexHarness(async harness => {
		paradisCodexApprovalReviews.holdMs = 60_000;
		await harness.hook('PermissionRequest', { toolName: 'Bash', toolInput: { command: 'touch a' } });
		await waitFor(() => harness.tailer().hasPendingApproval(), 'the approval was not queued');
		const tailer = harness.tailer();
		fireParadisAgentHookEvent({ token: harness.token, event: 'SessionStart', sessionId: 'claude', transcriptPath: '/Users/example/.claude/projects/work/claude.jsonl', cwd: '/workspace', at: Date.now() });
		await sleep(40);
		assert.deepStrictEqual({ watched: paradisCodexApprovalReviews.screenPanes().length, cards: approvalCards(tailer) }, { watched: 0, cards: 1 });
	}));

	test('keeps the notification waiting when a second approval is still held after the first one settled', () => withCodexHarness(async harness => {
		const first = { toolName: 'mcp__para_browser__get_cookies', toolInput: { name: 'a' } };
		const second = { toolName: 'mcp__para_browser__click_by', toolInput: { role: 'button', name: '購入' } };
		await harness.hook('PreToolUse', { ...first, toolUseId: 'call_a' });
		await harness.hook('PermissionRequest', first);
		const hold = harness.chat.codexApprovalNotifyHold(harness.token)!;
		await harness.hook('PreToolUse', { ...second, toolUseId: 'call_b' });
		await harness.hook('PermissionRequest', second);
		await harness.hook('PostToolUse', { ...first, toolUseId: 'call_a' }); // 先のものは審査が許可した
		await sleep(20);
		const state = (chat: ParadisMobileAgentChat) => paradisHeldApprovalNotifyAction({
			cardShown: chat.notifyPaneContent(harness.token)?.interaction !== undefined,
			stillHeld: chat.hasHeldCodexApproval(harness.token),
			settledWhileHeld: chat.codexHeldApprovalSettledSince(harness.token, hold.since),
		});
		const beforeShown = state(harness.chat);
		await waitFor(() => harness.tailer().currentInteraction()?.id === 'call_b', 'the second approval was not shown');
		assert.deepStrictEqual({ beforeShown, afterShown: state(harness.chat) }, { beforeShown: 'wait', afterShown: 'send' });
	}));

	test('does not continue when the failed turn and the next turn arrive in one read, and keeps the pane working', () => withCodexHarness(async harness => {
		const overloaded = line('event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: null, error: { message: 'Selected model is at capacity.', codex_error_info: 'server_overloaded' } });
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-1' }));
		await waitFor(() => harness.access.activeTurnTokens.has(harness.token), 'the first turn did not start');
		// 失敗したターンの終わりと、次のターン（キューの発言・ユーザーの送信）の始まりが 1 回の読み込みに入る
		await harness.append(overloaded, line('event_msg', { type: 'task_started', turn_id: 'turn-2' }));
		await waitFor(() => harness.tailer().messages.some(message => message.text === 'Selected model is at capacity.'), 'the failure was not read');
		await sleep(150);
		assert.deepStrictEqual({
			asked: harness.actions.filter(action => action.t === 'action/autoContinue').length,
			waiting: harness.chat.isCodexAutoContinueWaiting(harness.token),
			working: harness.access.activeTurnTokens.has(harness.token),
			notices: harness.tailer().messages.filter(message => message.notice === true).length,
		}, { asked: 0, waiting: false, working: true, notices: 0 });
	}));

	test('refuses the claim when a turn is running or the last turn did not end with the capacity error', () => withCodexHarness(async harness => {
		const overloaded = line('event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: null, error: { message: 'Selected model is at capacity.', codex_error_info: 'server_overloaded' } });
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-1' }), overloaded);
		await waitFor(() => harness.actions.some(action => action.t === 'action/autoContinue'), 'the window was not asked to send');
		const request = harness.actions.find(action => action.t === 'action/autoContinue')!;
		// 窓が引き受ける前に、ユーザーの発言の hook が届いた（rollout にはまだ書かれていない）
		await harness.hook('UserPromptSubmit', { payload: { prompt: '別の作業をして' } });
		const claimed = harness.chat.reportCodexAutoContinue(harness.token, request.requestId as string, 'claim', 1, 'window-session');
		await sleep(50);
		assert.deepStrictEqual({ claimed, notices: harness.tailer().messages.filter(message => message.notice === true).map(message => message.text).slice(1) }, {
			claimed: false,
			notices: ['ほかの入力があったので、自動で続けるのをやめました'],
		});
	}));

	test('accepts the claim after a policy-restricted capacity error', () => withCodexHarness(async harness => {
		const policy = line('event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: null, error: { message: 'Policy-restricted capacity is unavailable. Please try again later.', codex_error_info: 'policy_capacity_unavailable' } });
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-1' }), policy);
		await waitFor(() => harness.actions.some(action => action.t === 'action/autoContinue'), 'the window was not asked to send');
		const request = harness.actions.find(action => action.t === 'action/autoContinue')!;
		assert.strictEqual(harness.chat.reportCodexAutoContinue(harness.token, request.requestId as string, 'claim', 1, 'window-session'), true);
	}));

	test('sends continue to the owning window after a capacity error and says so in the conversation', () => withCodexHarness(async harness => {
		const overloaded = line('event_msg', { type: 'task_complete', turn_id: 'turn-1', last_agent_message: null, error: { message: 'Selected model is at capacity. Please try a different model.', codex_error_info: 'server_overloaded' } });
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-1' }), overloaded);
		await waitFor(() => harness.chat.isCodexAutoContinueWaiting(harness.token), 'the continue was not scheduled');
		await waitFor(() => harness.actions.some(action => action.t === 'action/autoContinue'), 'the window was not asked to send');
		const request = harness.actions.find(action => action.t === 'action/autoContinue')!;
		// 持ち主でないウィンドウの引き受けは断り、持ち主の 1 回目だけを受ける
		const claims = [
			harness.chat.reportCodexAutoContinue(harness.token, request.requestId as string, 'claim', 2, 'window-session'),
			harness.chat.reportCodexAutoContinue(harness.token, request.requestId as string, 'claim', 1, 'window-session'),
			harness.chat.reportCodexAutoContinue(harness.token, request.requestId as string, 'claim', 1, 'window-session'),
		];
		// 送った continue のターン（取りやめない）がまた混み合いで終わる → もう一度待つ
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-2' }), overloaded);
		await waitFor(() => harness.actions.filter(action => action.t === 'action/autoContinue').length === 2, 'the second continue was not asked');
		// 待つ間にユーザーが送ったターンが始まる → 取りやめる
		const second = harness.actions.filter(action => action.t === 'action/autoContinue')[1];
		harness.chat.reportCodexAutoContinue(harness.token, second.requestId as string, 'claim', 1, 'window-session');
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-3' }), overloaded);
		await waitFor(() => harness.chat.isCodexAutoContinueWaiting(harness.token), 'the third wait did not start');
		await harness.append(line('event_msg', { type: 'task_started', turn_id: 'turn-4' }));
		await waitFor(() => !harness.chat.isCodexAutoContinueWaiting(harness.token), 'the wait was not cancelled');
		await sleep(80);
		const notices = harness.tailer().messages.filter(message => message.notice === true).map(message => message.text);
		assert.deepStrictEqual({
			request: { t: request.t, id: request.id, token: request.token, since: typeof request.since },
			claims,
			asked: harness.actions.filter(action => action.t === 'action/autoContinue').length,
			notices,
		}, {
			request: { t: 'action/autoContinue', id: 1, token: harness.token, since: 'number' },
			claims: [false, true, false],
			asked: 2,
			notices: [
				'モデルが混み合っていて止まりました。0 秒後に自動で「continue」を送ります（1/3 回目）',
				'自動で「continue」を送りました（1/3 回目）',
				'モデルが混み合っていて止まりました。0 秒後に自動で「continue」を送ります（2/3 回目）',
				'自動で「continue」を送りました（2/3 回目）',
				'モデルが混み合っていて止まりました。2 秒後に自動で「continue」を送ります（3/3 回目）',
				'ほかの入力があったので、自動で続けるのをやめました',
			],
		});
	}));
});
