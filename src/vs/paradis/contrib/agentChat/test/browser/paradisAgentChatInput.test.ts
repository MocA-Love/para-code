/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import type { ParadisAgentStatus } from '../../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentChatSource, IParadisAgentChatView } from '../../common/paradisAgentChat.js';
import { PARADIS_AGENT_KINDS, ParadisAgentKind } from '../../common/paradisAgentDescriptor.js';
import { IParadisAgentChatTerminal, ParadisAgentChatInput, paradisCodexApprovalFormOptions, paradisIsShellProcessName } from '../../browser/paradisAgentChatInput.js';
import { paradisScreenShowsAgentPrompt, paradisScreenShowsPermissionPrompt } from '../../browser/paradisAgentTuiInput.js';
import { ParadisAgentChatSession } from '../../browser/paradisAgentChatSession.js';
import { CODEX_174_PLAN_MENU_SCREEN, CODEX_174_TWO_QUESTIONS_FIRST_SCREEN, CODEX_174_TWO_QUESTIONS_SECOND_SCREEN, CODEX_TWO_QUESTIONS_ARGUMENTS, codexQuestionCall } from '../common/paradisCodexChoiceScreens.js';
import { CODEX_EXEC_APPROVAL_DETAIL, CODEX_EXEC_APPROVAL_SCREEN, CODEX_MCP_APPROVAL_DETAIL, CODEX_MCP_APPROVAL_SCREEN, CODEX_WORKING_SCREEN } from './paradisCodexPromptScreens.js';

class FakeTerminal implements IParadisAgentChatTerminal {
	readonly sent: string[] = [];
	screen = '';
	front: 'agent' | 'shell' | 'unknown' = 'agent';
	paste = true;
	/** 打鍵で画面が変わる様子（`1` で許可の確認が閉じる等）。 */
	onKey: ((text: string) => void) | undefined;
	async sendText(text: string, shouldExecute: boolean, bracketedPasteMode?: boolean): Promise<void> {
		this.sent.push(`${bracketedPasteMode ? 'paste:' : ''}${JSON.stringify(text)}${shouldExecute ? '+exec' : ''}`);
		this.onKey?.(text);
	}
	readScreen(): string { return this.screen; }
	foreground() { return this.front; }
	bracketedPasteMode(): boolean { return this.paste; }
	status: ParadisAgentStatus | undefined;
	agentStatus(): ParadisAgentStatus | undefined { return this.status; }
}

const PERMISSION_SCREEN = [
	'● Bash(npm test -- auth)',
	'╭────────────────────────────────╮',
	'│ Bash command                    │',
	'│   npm test -- auth              │',
	'│ Do you want to proceed?         │',
	'│ ❯ 1. Yes                        │',
	'│   2. No, and tell Claude        │',
	'╰────────────────────────────────╯',
].join('\n');

/** codex-cli 0.155.1 の request_user_input の実画面（フェーズ6の実機確認）。 */
const CODEX_QUESTION_SCREEN = [
	'Question 1/1 (1 unanswered)',
	'Which environment should I deploy to?',
	'',
	'› 1. Development (Recommended)  dev',
	'  2. Production                 prod',
	'  3. None of the above          Optionally, add details in notes (tab).',
	'',
	'tab to add notes | enter to submit answer | esc to interrupt',
].join('\n');

/** Claude Code 2.1.283 の、計画が空の ExitPlanMode の実画面。 */
const EXIT_PLAN_SCREEN = [
	'──────────────────────────────────────',
	'Exit plan mode?',
	'',
	' Claude wants to exit plan mode',
	'',
	'❯ 1. Yes, and switch to default (ask each time) for this session',
	'  2. No',
].join('\n');

/** 返答の本文に確認の文言と番号の例があり、その下に入力欄が出ている実画面（Claude Code 2.1.283）。 */
const BODY_LIST_SCREEN = [
	'● 説明の例です。TUI では次のように表示されます:',
	'',
	'  Do you want to proceed?',
	'  1. Yes',
	'  2. No',
	'',
	'  以上です。',
	'',
	'✻ Cogitated for 0s · done 16:33',
	'',
	'──────────────────────────────────────',
	'❯ ',
	'──────────────────────────────────────',
	'  ▸▸ accept edits on (shift+tab to cycle) · ← for agents',
].join('\n');

/** codex-cli 0.160.0 の Plan モードの後の選択画面（Enter で「実装に進む」が選ばれる）。 */
const CODEX_PLAN_MENU_SCREEN = [
	'  Implement this plan?',
	'',
	'\u203a 1. Yes, implement this plan          Switch to Default and start coding',
	'  2. Yes, clear context and implement  Start a fresh thread',
	'  3. No, stay in Plan mode             Continue planning with the model',
	'',
	'  enter select \u00b7 esc back',
].join('\n');

/** agy 1.5.28 の許可の画面の下端（paradisAntigravityAnswerKeys.test.ts と同じ実画面）。 */
const AGY_PERMISSION_SCREEN = 'Requesting permission for:\n   touch /tmp/agy-impl/marks/p1\nRun this command?\n> 1. Yes, run command\n  2. Yes, and always allow in this conversation for commands that start with \'touch\'\n  3. Yes, and always allow for commands that start with \'touch\' (Persist to settings.json)\n  4. No, cancel\n  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command\nesc to cancel                                                                                                           Gemini 3.1 Pro · low';

/** agy 1.5.28 の質問の画面の下端（paradisAntigravityAnswerKeys.test.ts と同じ実画面）。 */
const AGY_QUESTION_SCREEN = '────\n> q q1\n? Pick a color\nQuestion\n────\nQuestion 1/1: Pick a color\n> 1. Red\n  2. Green\n  3. Blue\n  4. Write-in...\n  ↑/↓ Navigate · enter Select · esc Skip\nesc to cancel                                    Gemini 3.1 Pro · low';

suite('ParadisAgentChatInput', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(view: Partial<IParadisAgentChatView>, claimResult = true) {
		const disposables = store.add(new DisposableStore());
		let current: IParadisAgentChatView = { token: 't', agent: 'claude', epoch: 'e', rev: 0, reset: true, messages: [], live: null, interaction: null, busy: false, ...view };
		const claims: string[] = [];
		const source: IParadisAgentChatSource = {
			onDidChangeAgentChat: Event.None,
			watchAgentChat: async () => { },
			getAgentChat: async () => current,
			getAgentChatFullText: async () => undefined,
			getAgentChatImage: async () => undefined,
			getAgentChatCommands: async () => [],
			answerAgentChatApproval: async (_token, id, choice) => { claims.push(`codex:${id}:${choice}`); return true; },
			claimAgentChatInteraction: async (_token, kind, id) => { claims.push(`claim:${kind}:${id}`); return claimResult; },
			releaseAgentChatInteraction: async (_token, kind, id, sent) => { claims.push(`release:${kind}:${id}:${sent}`); },
		};
		const terminal = new FakeTerminal();
		const session = disposables.add(new ParadisAgentChatSession('t', source, new NullLogService()));
		const input = new ParadisAgentChatInput({ source, terminal: () => terminal, session: () => session }, 0, 300);
		return { input, terminal, source, claims, setView: (next: Partial<IParadisAgentChatView>) => { current = { ...current, ...next }; } };
	}

	test('pastes a message into Antigravity CLI only while it waits for input, and leaves its questions to the terminal', async () => {
		const question = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'どちらにしますか', toolUseId: 'agy-1-0', questionGroup: 'agy-1-0', options: [{ label: 'A' }, { label: 'B' }] };
		const fixture = setup({ agent: 'antigravity', sessionId: '00000000-0000-4000-8000-00000000a6e5' });
		const blocked: Record<string, boolean> = {};
		for (const status of ['permission', 'question', 'working'] as const) {
			fixture.terminal.status = status;
			blocked[status] = await fixture.input.sendMessage(1, 't', '続けて') !== undefined;
		}
		fixture.terminal.status = undefined;
		fixture.terminal.front = 'unknown';
		const unknownForeground = await fixture.input.sendMessage(1, 't', '続けて') !== undefined;
		fixture.terminal.front = 'agent';
		const sent = await fixture.input.sendMessage(1, 't', '続けて');
		fixture.setView({ messages: [question], interaction: { kind: 'question', id: 'agy-1-0' }, pendingQuestions: [question] });
		const answer = await fixture.input.answerQuestions(1, 't', 'agy-1-0', [{ kind: 'option', index: 0 }]);
		assert.deepStrictEqual({ blocked, unknownForeground, sent, answerRefused: answer !== undefined, keys: fixture.terminal.sent }, {
			blocked: { permission: true, question: true, working: true },
			unknownForeground: true,
			sent: undefined,
			answerRefused: true,
			keys: ['paste:"続けて"', '"\\r"'],
		});
	});

	test('does not type into Claude Code while the mod says a screen like /model is open', async () => {
		const fixture = setup({ agent: 'claude' });
		let open: boolean | undefined = true;
		fixture.source.isAgentChatDialogOpen = async () => open;
		const refused = await fixture.input.sendMessage(1, 't', '続けて');
		open = undefined;
		const sent = await fixture.input.sendMessage(1, 't', '続けて');
		assert.deepStrictEqual({ refused, sent }, { refused: 'ターミナルで画面が開いています。閉じてから送ってください', sent: undefined });
	});

	test('does not type into Codex while its choice menu is on the screen, since Enter would pick the default choice', async () => {
		const fixture = setup({ agent: 'codex' });
		fixture.terminal.screen = CODEX_PLAN_MENU_SCREEN;
		const refused = await fixture.input.sendMessage(1, 't', '続けて');
		fixture.terminal.screen = CODEX_WORKING_SCREEN;
		const sent = await fixture.input.sendMessage(1, 't', '続けて');
		assert.deepStrictEqual({ refused, sent, typed: fixture.terminal.sent.length > 0 }, {
			refused: 'ターミナルに選択の画面が出ています。ターミナルで選んでから送ってください',
			sent: undefined,
			typed: true,
		});
	});

	test('answers an Antigravity CLI approval through the waiting approval hook, never with keys', async () => {
		const fixture = setup({ agent: 'antigravity', sessionId: '00000000-0000-4000-8000-00000000a6e6', interaction: { kind: 'approval', id: 'call_1', detail: 'npm test' } });
		fixture.terminal.screen = PERMISSION_SCREEN;
		const allowed = await fixture.input.answerApproval(1, 't', 'call_1', 'yes');
		const option = await fixture.input.answerApproval(1, 't', 'call_1', 'opt:1', 'Yes');
		fixture.source.answerAgentChatApproval = async () => false;
		const gone = await fixture.input.answerApproval(1, 't', 'call_1', 'no');
		assert.deepStrictEqual({ allowed, optionRefused: option !== undefined, goneRefused: gone !== undefined, claims: fixture.claims, keys: fixture.terminal.sent }, {
			allowed: undefined,
			optionRefused: true,
			goneRefused: true,
			claims: ['codex:call_1:yes'],
			keys: [],
		});
	});

	test('allows an Antigravity CLI approval by releasing the hook after the claim and typing 1 only on that permission prompt', async () => {
		const request = { tool: 'run_command', kind: 'bash' as const, command: 'touch /tmp/agy-impl/marks/p1' };
		const fixture = setup({ agent: 'antigravity', sessionId: '00000000-0000-4000-8000-00000000a6e7', interaction: { kind: 'approval', id: 'call_2', detail: 'touch', request } });
		let released = true;
		fixture.source.releaseAgentChatAntigravityApproval = async (_token, id) => {
			fixture.claims.push(`hook-release:${id}`);
			// agy は hook が終わってから自分の許可の画面を描く
			fixture.terminal.screen = AGY_PERMISSION_SCREEN;
			return released;
		};
		const allowed = await fixture.input.answerApproval(1, 't', 'call_2', 'yes');
		const allowKeys = [...fixture.terminal.sent];
		// 別の許可の画面（先頭が同じで、最後だけ違うコマンド）には打たない
		fixture.terminal.sent.length = 0;
		fixture.setView({ interaction: { kind: 'approval', id: 'call_3', detail: 'touch', request: { ...request, command: 'touch /tmp/agy-impl/marks/p2' } } });
		const otherPrompt = await fixture.input.answerApproval(1, 't', 'call_3', 'yes');
		const otherKeys = [...fixture.terminal.sent];
		// カードが答えを待たなくなった（時間切れ等）ときは、hook を手放せず打たない
		released = false;
		const gone = await fixture.input.answerApproval(1, 't', 'call_3', 'yes');
		// 拒否は今までどおり hook の deny（キーは打たない）
		const denied = await fixture.input.answerApproval(1, 't', 'call_3', 'no');
		// 画面で確かめる一片が取れない許可（短いコマンド）は、今までどおり hook の allow で返す
		fixture.setView({ interaction: { kind: 'approval', id: 'call_4', detail: 'ls', request: { ...request, command: 'ls' } } });
		const shortCommand = await fixture.input.answerApproval(1, 't', 'call_4', 'yes');
		assert.deepStrictEqual({ allowed, allowKeys, otherPromptRefused: otherPrompt !== undefined, otherKeys, goneRefused: gone !== undefined, denied, shortCommand, keys: fixture.terminal.sent, claims: fixture.claims }, {
			allowed: undefined,
			allowKeys: ['"1"'],
			otherPromptRefused: true,
			otherKeys: [],
			goneRefused: true,
			denied: undefined,
			shortCommand: undefined,
			keys: [],
			claims: [
				'claim:approval:call_2', 'hook-release:call_2', 'release:approval:call_2:true',
				'claim:approval:call_3', 'hook-release:call_3', 'release:approval:call_3:false',
				'claim:approval:call_3', 'hook-release:call_3', 'release:approval:call_3:false',
				'codex:call_3:no',
				'codex:call_4:yes',
			],
		});
	});

	test('answers an Antigravity CLI question with the measured digits only on that question, and denies an approval the hook did not hold with Esc on its prompt', async () => {
		const color = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'Pick a color', toolUseId: 'agy-q-0', questionGroup: 'agy-q', options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] };
		const fixture = setup({ agent: 'antigravity', sessionId: '00000000-0000-4000-8000-00000000a6ea', messages: [color], interaction: { kind: 'question', id: 'agy-q' }, pendingQuestions: [color] });
		fixture.terminal.screen = AGY_QUESTION_SCREEN;
		const writeIn = await fixture.input.answerQuestions(1, 't', 'agy-q', [{ kind: 'text', optionCount: 3, text: 'Teal' }]);
		const picked = await fixture.input.answerQuestions(1, 't', 'agy-q', [{ kind: 'option', index: 1 }]);
		const questionKeys = [...fixture.terminal.sent];
		fixture.terminal.sent.length = 0;
		// hook が待っていない許可（画面で見つけたカード）: hook の拒否は効かないので、許可の画面へ Esc を打つ
		fixture.source.answerAgentChatApproval = async () => false;
		fixture.source.isAgentChatAntigravityScreenCard = async () => true;
		fixture.setView({ messages: [], pendingQuestions: [], interaction: { kind: 'approval', id: 'call_6', detail: 'touch', request: { tool: 'run_command', kind: 'bash', command: 'touch /tmp/agy-impl/marks/p1' } } });
		fixture.terminal.screen = AGY_PERMISSION_SCREEN;
		const denied = await fixture.input.answerApproval(1, 't', 'call_6', 'no');
		assert.deepStrictEqual({ writeInRefused: writeIn !== undefined, picked, questionKeys, denied, denyKeys: fixture.terminal.sent }, {
			writeInRefused: true,
			picked: undefined,
			questionKeys: ['"2"'],
			denied: undefined,
			denyKeys: ['"\\u001b"'],
		});
	});

	test('answers a Codex request_user_input with one digit per question, each only on that question, and never Enter', async () => {
		const call = codexQuestionCall(CODEX_TWO_QUESTIONS_ARGUMENTS, 'call_q');
		const fixture = setup({ agent: 'codex', messages: [call], busy: true });
		fixture.terminal.screen = CODEX_174_TWO_QUESTIONS_FIRST_SCREEN;
		fixture.terminal.onKey = key => {
			fixture.terminal.screen = fixture.terminal.screen === CODEX_174_TWO_QUESTIONS_FIRST_SCREEN && key === '2' ? CODEX_174_TWO_QUESTIONS_SECOND_SCREEN : CODEX_WORKING_SCREEN;
		};
		const answered = await fixture.input.answerCodexQuestion(1, 't', 'call_q', [1, 1]);
		const answeredKeys = [...fixture.terminal.sent];
		// 会話の記録に答えが届くまで質問は待っているように見える。その間に同じ質問へ打ち直さない
		fixture.terminal.screen = CODEX_174_TWO_QUESTIONS_FIRST_SCREEN;
		const again = await fixture.input.answerCodexQuestion(1, 't', 'call_q', [0, 0]);
		fixture.setView({ messages: [codexQuestionCall(CODEX_TWO_QUESTIONS_ARGUMENTS, 'call_r')] });
		// 別の呼び出し・範囲の外・承認を待っている間・Codex が終わった後は打たない
		fixture.terminal.sent.length = 0;
		fixture.terminal.screen = CODEX_174_TWO_QUESTIONS_FIRST_SCREEN;
		const otherCall = await fixture.input.answerCodexQuestion(1, 't', 'call_old', [0, 0]);
		const outOfRange = await fixture.input.answerCodexQuestion(1, 't', 'call_r', [2, 0]);
		fixture.setView({ interaction: { kind: 'approval', id: 'call_x', detail: 'ls' } });
		const duringApproval = await fixture.input.answerCodexQuestion(1, 't', 'call_r', [0, 0]);
		fixture.setView({ interaction: null });
		fixture.terminal.front = 'shell';
		const exited = await fixture.input.answerCodexQuestion(1, 't', 'call_r', [0, 0]);
		fixture.terminal.front = 'agent';
		// 2 問目の画面が出ないまま（1 問目に残った）なら、2 つ目の数字は打たない
		fixture.terminal.onKey = undefined;
		const stuck = await fixture.input.answerCodexQuestion(1, 't', 'call_r', [0, 0]);
		assert.deepStrictEqual({
			answered, answeredKeys,
			refused: [again, otherCall, outOfRange, duringApproval, exited].map(error => error !== undefined),
			stuckRefused: stuck !== undefined,
			keys: fixture.terminal.sent,
		}, {
			answered: undefined,
			answeredKeys: ['"2"', '"2"'],
			refused: [true, true, true, true, true],
			stuckRefused: true,
			keys: ['"1"'],
		});
	});

	test('picks a Codex Implement this plan? choice only while Codex waits and the same choice is at that number', async () => {
		const fixture = setup({ agent: 'codex', busy: false });
		fixture.terminal.screen = CODEX_174_PLAN_MENU_SCREEN;
		const implement = { n: 1, text: 'Yes, implement this plan - Switch to Default and start coding' };
		fixture.setView({ busy: true });
		const whileBusy = await fixture.input.answerCodexPlanMenu(1, 't', implement);
		fixture.setView({ busy: false });
		const moved = await fixture.input.answerCodexPlanMenu(1, 't', { n: 1, text: 'No, stay in Plan mode - Continue planning with the model' });
		const movedKeys = [...fixture.terminal.sent];
		const picked = await fixture.input.answerCodexPlanMenu(1, 't', implement);
		assert.deepStrictEqual({ whileBusyRefused: whileBusy !== undefined, movedRefused: moved !== undefined, movedKeys, picked, keys: fixture.terminal.sent }, {
			whileBusyRefused: true,
			movedRefused: true,
			movedKeys: [],
			picked: undefined,
			keys: ['"1"'],
		});
	});

	test('sends OpenCode messages and exact pending answers through the API without any PTY fallback', async () => {
		const question = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'Choose a plan', toolUseId: 'opencode:req_question', questionGroup: 'opencode:req_question', options: [{ label: 'First' }] };
		const fixture = setup({ agent: 'opencode', sessionId: 'ses_saved' });
		const calls: string[] = [];
		fixture.source.sendOpenCodeAgentMessage = async (_token, sid, text) => { calls.push(`message:${sid}:${text}`); return true; };
		fixture.source.answerOpenCodeAgentQuestions = async (_token, sid, id) => { calls.push(`question:${sid}:${id}`); return true; };
		fixture.source.answerOpenCodeAgentApproval = async (_token, sid, id, choice) => { calls.push(`approval:${sid}:${id}:${choice}`); return false; };
		fixture.terminal.paste = false;
		assert.strictEqual(await fixture.input.sendMessage(1, 't', 'two\nlines'), undefined);
		fixture.setView({ interaction: { kind: 'question', id: 'opencode:req_question' }, pendingQuestions: [question] });
		assert.strictEqual(await fixture.input.answerQuestions(1, 't', 'opencode:req_question', [{ kind: 'option', index: 0 }]), undefined);
		fixture.setView({ interaction: { kind: 'approval', id: 'opencode:req_permission', detail: 'bash' } });
		assert.notStrictEqual(await fixture.input.answerApproval(1, 't', 'opencode:req_permission', 'yes'), undefined);
		assert.deepStrictEqual({ calls, sent: fixture.terminal.sent, claims: fixture.claims }, {
			calls: ['message:ses_saved:two\nlines', 'question:ses_saved:opencode:req_question', 'approval:ses_saved:opencode:req_permission:yes'], sent: [], claims: [],
		});
	});

	test('asks to check on the PC when OpenCode took a message but never answered, instead of reporting a failed send', async () => {
		const fixture = setup({ agent: 'opencode', sessionId: 'ses_saved' });
		fixture.source.sendOpenCodeAgentMessage = async () => 'unconfirmed';
		const failed = setup({ agent: 'opencode', sessionId: 'ses_saved' });
		failed.source.sendOpenCodeAgentMessage = async () => false;
		const [unconfirmed, rejected] = [await fixture.input.sendMessage(1, 't', 'continue'), await failed.input.sendMessage(1, 't', 'continue')];
		assert.deepStrictEqual({ unconfirmed: unconfirmed?.includes('PC のターミナルで確かめて'), rejected: rejected?.includes('送れませんでした'), sent: [...fixture.terminal.sent, ...failed.terminal.sent] }, { unconfirmed: true, rejected: true, sent: [] });
	});

	test('does not type into OpenCode when its API is unavailable or its session identity is missing', async () => {
		const fixture = setup({ agent: 'opencode', sessionId: 'ses_saved' });
		assert.notStrictEqual(await fixture.input.sendMessage(1, 't', 'continue'), undefined);
		fixture.setView({ sessionId: undefined });
		fixture.source.sendOpenCodeAgentMessage = async () => { throw new Error('Must not send without session identity'); };
		assert.notStrictEqual(await fixture.input.sendMessage(1, 't', 'continue'), undefined);
		assert.deepStrictEqual(fixture.terminal.sent, []);
	});

	test('sends a message only while the agent is in front and nothing waits for an answer, without control characters', async () => {
		const { input, terminal, setView } = setup({});
		const results: (string | undefined)[] = [];
		terminal.front = 'shell';
		results.push(await input.sendMessage(1, 't', 'hello'));
		terminal.front = 'agent';
		setView({ agentExited: true });
		results.push(await input.sendMessage(1, 't', 'hello'));
		setView({ agentExited: undefined });
		terminal.screen = PERMISSION_SCREEN;
		results.push(await input.sendMessage(1, 't', 'hello'));
		terminal.screen = '';
		terminal.paste = false;
		results.push(await input.sendMessage(1, 't', 'two\nlines'));
		terminal.paste = true;
		// エージェントの返答の本文に同じ文言があるだけで、下端に入力欄が出ているなら送れる
		terminal.screen = ['⏺ 3つ案があります。Do you want to proceed?', '', '> ', '? for shortcuts'].join('\n');
		results.push(await input.sendMessage(1, 't', 'a\u001b[201~b\u0007\ncd  '));
		assert.deepStrictEqual({ blocked: results.slice(0, 4).map(result => result !== undefined), last: results[4], sent: terminal.sent }, {
			blocked: [true, true, true, true],
			last: undefined,
			sent: ['paste:"a[201~b\\ncd"', '"\\r"'],
		});
	});

	test('answers questions only while their own choices are on screen and no permission prompt is shown', async () => {
		const question = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'どちらの案で進めますか?', toolUseId: 'q1', questionGroup: 'g', options: [{ label: 'Yes' }, { label: 'No' }] };
		const { input, terminal, claims, setView } = setup({ interaction: { kind: 'question', id: 'g' }, pendingQuestions: [question] });
		// ラベル `Yes` は許可の確認にもあるが、質問の画面ではないので打鍵しない
		terminal.screen = PERMISSION_SCREEN;
		const onPermission = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 0 }]);
		terminal.screen = ['どちらの案で進めますか?', '❯ 1. Yes', '  2. No', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
		const answered = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
		setView({ pendingQuestions: [{ ...question, options: [] }] });
		const noMarker = await input.answerQuestions(1, 't', 'g', [{ kind: 'text', optionCount: 0, text: 'x' }]);
		assert.deepStrictEqual({ onPermission: onPermission !== undefined, answered, noMarker: noMarker !== undefined, sent: terminal.sent, claims }, {
			onPermission: true,
			answered: undefined,
			noMarker: true,
			sent: ['"2"'],
			claims: ['claim:question:g', 'release:question:g:false', 'claim:question:g', 'release:question:g:true'],
		});
	});

	test('answers a Claude Code question through the mod when it waits, falls back to keys when it does not, and denies with an instruction only through the mod', async () => {
		const question = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'どちらの案で進めますか?', toolUseId: 'q1', questionGroup: 'g', options: [{ label: 'Yes' }, { label: 'No' }] };
		const { input, terminal, source, claims, setView } = setup({ interaction: { kind: 'question', id: 'g', answerVia: 'mod' }, pendingQuestions: [question] });
		const viaMod: string[] = [];
		let modResult: 'answered' | 'locked' | 'none' = 'answered';
		source.answerAgentChatQuestionViaMod = async (_token, id, answers) => { viaMod.push(`${id}:${JSON.stringify(answers)}`); return modResult; };
		// 画面には何も出ていない（キーを打つ経路なら選択肢を確かめられずに断る）。mod が受け取れば答えられる
		terminal.screen = '';
		const answered = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
		modResult = 'none';
		terminal.screen = ['どちらの案で進めますか?', '\u276f 1. Yes', '  2. No', 'Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 Esc to cancel'].join('\n');
		const byKeys = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 0 }]);
		// mod へ答えた直後（反映待ち）は、キーへ落とさずに断る
		modResult = 'locked';
		const sentBeforeLocked = terminal.sent.length;
		const locked = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 0 }]);
		const lockedTyped = terminal.sent.length !== sentBeforeLocked;
		// mod が手放した質問（answerVia: 'keys'）では mod を呼ばない
		const modCalls = viaMod.length;
		setView({ interaction: { kind: 'question', id: 'g', answerVia: 'keys' } });
		await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 0 }]);
		const keysOnlyCalledMod = viaMod.length !== modCalls;
		const questionClaims = [...claims];
		claims.length = 0;
		const approval = { kind: 'approval' as const, id: 'toolu_b', detail: 'Bash: rm -rf build', answerVia: 'mod' as const, choices: [{ id: 'yes', label: '許可', tone: 'approve' as const }, { id: 'no', label: '拒否', tone: 'deny' as const }] };
		setView({ interaction: approval });
		const denyMessages: string[] = [];
		source.answerAgentChatApproval = async (_token, id, choice, message) => { denyMessages.push(`${id}:${choice}:${message}`); return true; };
		const denied = await input.answerApproval(1, 't', 'toolu_b', 'no', undefined, 'build は残して');
		// mod が待っていない承認には、指示を落として Esc で拒否しない
		setView({ interaction: { ...approval, answerVia: undefined } });
		const noMod = await input.answerApproval(1, 't', 'toolu_b', 'no', undefined, 'build は残して');
		assert.deepStrictEqual({ answered, byKeys, locked: locked !== undefined, lockedTyped, keysOnlyCalledMod, viaMod, questionClaims, denied, noMod: noMod !== undefined, denyMessages, approvalClaims: claims, sent: terminal.sent }, {
			answered: undefined,
			byKeys: undefined,
			locked: true,
			lockedTyped: false,
			keysOnlyCalledMod: false,
			viaMod: ['g:[{"kind":"option","index":1}]', 'g:[{"kind":"option","index":0}]', 'g:[{"kind":"option","index":0}]'],
			questionClaims: [
				'claim:question:g', 'release:question:g:true',
				'claim:question:g', 'release:question:g:false', 'claim:question:g', 'release:question:g:true',
				'claim:question:g', 'release:question:g:false',
				'claim:question:g', 'release:question:g:true',
			],
			denied: undefined,
			noMod: true,
			denyMessages: ['toolu_b:no:build は残して'],
			approvalClaims: ['claim:approval:toolu_b', 'release:approval:toolu_b:true'],
			sent: ['"1"', '"1"'],
		});
	});

	test('Claude Code 2.1.346: answers multi-select and remapped questions, and types nothing while an unsent message holds the prompt', async () => {
		const RULE = '\u2500'.repeat(40);
		const multi = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'Which toppings do you want?', toolUseId: 'q1', questionGroup: 'g', multiSelect: true, options: [{ label: 'Nuts' }, { label: 'Honey' }, { label: 'Mint' }] };
		const { input, terminal, claims, setView } = setup({ interaction: { kind: 'question', id: 'g' }, pendingQuestions: [multi] });
		const multiScreen = ['  Which toppings do you want?', '  \u276f 1. [ ] Nuts', '    2. [ ] Honey', '    3. [ ] Mint', '    4. [ ] Type something else', '       Submit', '  \u2191/\u2193 to navigate \u00b7 space to toggle \u00b7 esc to cancel'].join('\n');
		terminal.screen = multiScreen;
		const multiAnswer = await input.answerQuestions(1, 't', 'g', [{ kind: 'multi', indices: [0] }]);
		const multiSent = [...terminal.sent];
		terminal.sent.length = 0;
		const single = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'Which fruit do you want?', toolUseId: 'q2', questionGroup: 'g', options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }] };
		setView({ pendingQuestions: [single] });
		terminal.screen = ['  Which fruit do you want?', '  \u276f 1. Apple', '    2. Banana', '    3. Cherry', '    4. Type something else', '  \u2191/\u2193 to navigate \u00b7 \u2190/\u2192 to switch \u00b7 ctrl+y to select \u00b7 esc to cancel'].join('\n');
		const remapped = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
		const remappedSent = [...terminal.sent];
		terminal.sent.length = 0;
		claims.length = 0;
		// 入力欄の書きかけのために止まっている質問（選択肢のラベルは見えている）
		terminal.screen = ['  Which fruit do you want?', '    1. Apple', '    2. Banana', '    3. Cherry', '    4. Type something else', '  Send or clear your message to answer \u00b7 ctrl+s to stash', RULE, '\u276f draft text here', RULE].join('\n');
		const heldQuestion = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
		setView({ interaction: { kind: 'approval', id: 'approval:e:0', detail: 'Bash: touch zz-slow.txt', choices: [{ id: 'yes', label: '許可', tone: 'approve' as const }] } });
		terminal.screen = [' Bash command', ' touch zz-slow.txt', ' Do you want to proceed?', '   1. Yes', '   2. No', '  Send or clear your message to answer \u00b7 ctrl+s to stash', RULE, '\u276f draft text here', RULE].join('\n');
		const heldApproval = await input.answerApproval(1, 't', 'approval:e:0', 'yes');
		const heldDeny = await input.answerApproval(1, 't', 'approval:e:0', 'no');
		setView({ interaction: null });
		const heldSend = await input.sendMessage(1, 't', 'next');
		const heldClaims = [...claims];
		// 打つ前の確かめの後で書きかけの待ちに変わる: 目印を待つ間（2 回目の読み取りから）と、最初のキーの直前（4 回目から）
		setView({ interaction: { kind: 'question', id: 'g' }, pendingQuestions: [single] });
		const questionScreen = ['  Which fruit do you want?', '  \u276f 1. Apple', '    2. Banana', '    3. Cherry', '  \u2191/\u2193 to navigate \u00b7 \u2190/\u2192 to switch \u00b7 enter to select \u00b7 esc to cancel'].join('\n');
		const heldScreen = terminal.screen.replace(' Bash command\n touch zz-slow.txt\n Do you want to proceed?', '  Which fruit do you want?');
		const lateHold = async (from: number) => {
			let reads = 0;
			terminal.readScreen = () => ++reads >= from ? heldScreen : questionScreen;
			claims.length = 0;
			const reason = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
			return { held: reason?.includes('書きかけ'), claims: [...claims] };
		};
		const duringWait = await lateHold(2);
		const beforeKey = await lateHold(4);
		assert.deepStrictEqual({
			multiAnswer, multiSent, remapped, remappedSent,
			held: [heldQuestion, heldApproval, heldDeny, heldSend].map(reason => reason?.includes('書きかけ')),
			heldSent: terminal.sent,
			heldClaims,
			duringWait,
			beforeKey,
		}, {
			multiAnswer: undefined,
			// 1 で Nuts を付け、下矢印 4 つで送信の行へ降りて Enter、確認の画面を Enter
			multiSent: ['"1"', '"\\u001b[B"', '"\\u001b[B"', '"\\u001b[B"', '"\\u001b[B"', '"\\r"', '"\\r"'],
			remapped: undefined,
			remappedSent: ['"2"'],
			held: [true, true, true, true],
			heldSent: [],
			heldClaims: [],
			// claim は返すが、打っていないので「送った」扱いにしない
			duringWait: { held: true, claims: ['claim:question:g', 'release:question:g:false'] },
			beforeKey: { held: true, claims: ['claim:question:g', 'release:question:g:false'] },
		});
	});

	test('answers a question with a preview with its number and Enter, keeps plain questions on the number alone, and refuses "Other" on a preview question', async () => {
		// Claude Code 2.1.288（tmux で実測）: preview のある質問の数字キーは選ぶだけで確定しない。Enter で確定し、単問は送信、多問は次の質問へ
		const preview = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'エラーはどう見せますか?', toolUseId: 'q1', questionGroup: 'g', questionIndex: 0, options: [{ label: 'Toast', preview: '# Toast' }, { label: 'Inline', preview: '# Inline' }] };
		const plain = { rev: 1, role: 'assistant' as const, kind: 'question' as const, text: '色は?', toolUseId: 'q1', questionGroup: 'g', questionIndex: 1, options: [{ label: 'Red' }, { label: 'Blue' }] };
		const { input, terminal, setView } = setup({ interaction: { kind: 'question', id: 'g' }, pendingQuestions: [preview] });
		terminal.screen = ['エラーはどう見せますか?', '❯ 1. Toast', '  2. Inline', 'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel'].join('\n');
		const single = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }]);
		const singleSent = [...terminal.sent];
		terminal.sent.length = 0;
		const other = await input.answerQuestions(1, 't', 'g', [{ kind: 'text', optionCount: 2, text: 'no notes' }]);
		const otherSent = [...terminal.sent];
		setView({ pendingQuestions: [preview, plain] });
		const mixed = await input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }, { kind: 'option', index: 0 }]);
		assert.deepStrictEqual({ single, singleSent, other: other !== undefined, otherSent, mixed, mixedSent: terminal.sent }, {
			single: undefined,
			singleSent: ['"2"', '"\\r"'],
			other: true,
			otherSent: [],
			mixed: undefined,
			// Q1（preview）は番号と Enter、Q2（ふつう）は番号だけ、最後に確認画面の Enter
			mixedSent: ['"2"', '"\\r"', '"1"', '"\\r"'],
		});
	});

	test('answers an approval only when its own prompt is on screen, stops before a stray Enter, and hands Codex approvals to the app-server', async () => {
		const approval = { kind: 'approval' as const, id: 'approval:e:0', detail: 'Bash: npm test -- auth', choices: [{ id: 'yes', label: '許可', tone: 'approve' as const }] };
		const { input, terminal, claims, setView } = setup({ interaction: approval });
		// 画面に出ているのは別のコマンドの確認
		terminal.screen = PERMISSION_SCREEN.replace(/npm test -- auth/g, 'rm -rf dist');
		const otherPrompt = await input.answerApproval(1, 't', approval.id, 'yes');
		// `1` で確認が閉じたら、残りの Enter は送らない
		terminal.screen = PERMISSION_SCREEN;
		terminal.onKey = key => { if (key === '1') { terminal.screen = '⏺ Bash(npm test -- auth)\n  ⎿ Running…'; } };
		const approved = await input.answerApproval(1, 't', approval.id, 'yes');
		terminal.onKey = undefined;
		// 答え終えた承認は、中継に残っていても画面から消えていれば文を送れる
		const afterAnswer = await input.sendMessage(1, 't', 'next');
		setView({ interaction: { kind: 'approval', id: 'codex:thread:1', choices: [{ id: '0', label: 'Yes', tone: 'approve' }] } });
		const codex = await input.answerApproval(1, 't', 'codex:thread:1', '0');
		assert.deepStrictEqual({ otherPrompt: otherPrompt !== undefined, approved, afterAnswer, codex, sent: terminal.sent, claims }, {
			otherPrompt: true,
			approved: undefined,
			afterAnswer: undefined,
			codex: undefined,
			sent: ['"1"', 'paste:"next"', '"\\r"'],
			claims: ['claim:approval:approval:e:0', 'release:approval:approval:e:0:false', 'claim:approval:approval:e:0', 'release:approval:approval:e:0:true', 'codex:codex:thread:1:0'],
		});
	});

	test('a Claude Code command approval types nothing when the prompt shows another command, and points to the terminal', async () => {
		const { input, terminal, claims, setView } = setup({});
		const RULE = '\u2500'.repeat(60);
		const DASHES = '\u254c'.repeat(60);
		const long = Array.from({ length: 30 }, (_, index) => `echo step-${index}`).join('\n');
		const prompt = (command: string, description: string) => [RULE, ' Bash command', ` ${description}`, '', DASHES, ` ${command}`, DASHES, '', ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No'].join('\n');
		let id = 0;
		const answer = async (command: string, description: string, screen: string) => {
			const approval = { kind: 'approval' as const, id: `approval:e:${id++}`, detail: `Bash: ${description}`, request: { schema: 'agent.approval.detail.v1' as const, kind: 'bash' as const, tool: 'Bash', command, description }, choices: [{ id: 'yes', label: '許可', tone: 'approve' as const }] };
			setView({ interaction: approval, approvalOperation: { id: approval.id, tool: 'Bash', input: { command, description } } });
			terminal.sent.length = 0;
			terminal.screen = screen;
			terminal.onKey = () => { terminal.screen = '\u23fa Running'; };
			const error = await input.answerApproval(1, 't', approval.id, 'yes');
			return { terminal: error?.includes('ターミナルで答えてください') ?? false, sent: [...terminal.sent] };
		};
		assert.deepStrictEqual({
			sameHead: await answer('cd /work/repo && npm test', 'Run the tests', prompt('cd /work/repo && npm publish', 'Publish the package')),
			continued: await answer('npm test', 'Run the tests', prompt('npm test && npm publish', 'Run the tests')),
			sameDescription: await answer('npm test', 'Run the tests', prompt('npm publish', 'Run the tests')),
			sameTail: await answer(long, 'Print the steps', prompt(long.replace('step-0', 'other-0'), 'Print other things')),
			own: await answer('cd /work/repo && npm test', 'Run the tests', prompt('cd /work/repo && npm test', 'Run the tests')),
			ownLong: await answer(long, 'Print the steps', prompt(long, 'Print the steps')),
			released: claims.filter(claim => claim.startsWith('release:')).map(claim => claim.endsWith(':true')),
		}, {
			sameHead: { terminal: true, sent: [] },
			continued: { terminal: true, sent: [] },
			sameDescription: { terminal: true, sent: [] },
			sameTail: { terminal: true, sent: [] },
			own: { terminal: false, sent: ['"1"'] },
			ownLong: { terminal: false, sent: ['"1"'] },
			released: [false, false, false, false, true, true],
		});
	});

	test('the "yes" of a Claude Code plan approval picks the row that is not auto mode, and is not sent when no row allows it', async () => {
		// Claude Code 2.1.332 の実画面（1 番が auto mode に入る行）
		const plan332 = [
			'  ' + '─'.repeat(116),
			'   Ready to code?',
			'',
			'   Here is Claude\'s plan:',
			'  ' + '╌'.repeat(116),
			'   Plan',
			'',
			'   1. Do the first thing',
			'   2. Do the second thing',
			'  ' + '╌'.repeat(116),
			'  ' + '─'.repeat(116),
			'   Claude has written up a plan and is ready to execute. Would you like to proceed?',
			'',
			'   ❯ 1. Yes, and use auto mode',
			'     2. Yes, manually approve edits',
			'     3. Tell Claude what to change',
			'        shift+tab to approve with this feedback',
			'',
			'   ctrl+g to edit in Vim · ~/.claude/plans/plan-zzplanfile-smooth-snail.md',
		].join('\n');
		// 承認が保留された計画（1 番は自由入力の行で、`1` は確定にならない）
		const withheld332 = [
			'   (the plan is too large to be shown in full — approval is withheld; send feedback asking for a shorter plan, or',
			'   press Esc)',
			'  ' + '╌'.repeat(116),
			'  ' + '─'.repeat(116),
			'   Claude has written up a plan and is ready to execute. Would you like to proceed?',
			'',
			'   ❯ 1. Tell Claude what to change',
			'',
			'   ctrl+g to edit in Vim · ~/.claude/plans/plan-zzplanwh-valiant-abelson.md',
		].join('\n');
		const approval = { kind: 'approval' as const, id: 'approval:e:9', choices: [{ id: 'yes', label: '許可', tone: 'approve' as const }] };
		const { input, terminal, claims } = setup({ interaction: approval });
		terminal.screen = withheld332;
		const withheld = await input.answerApproval(1, 't', approval.id, 'yes');
		const sentWhileWithheld = [...terminal.sent];
		terminal.screen = plan332;
		terminal.onKey = () => { terminal.screen = '\u23fa Working\u2026'; };
		const approved = await input.answerApproval(1, 't', approval.id, 'yes');
		assert.deepStrictEqual({ withheldRefused: withheld !== undefined, sentWhileWithheld, approved, sent: terminal.sent, claims }, {
			withheldRefused: true,
			sentWhileWithheld: [],
			approved: undefined,
			sent: ['"2"'],
			claims: ['claim:approval:approval:e:9', 'release:approval:approval:e:9:false', 'claim:approval:approval:e:9', 'release:approval:approval:e:9:true'],
		});
	});

	test('answers a tall Codex command approval with y and a Codex tool approval form with 1 or Esc, only for its own tool', async () => {
		const exec = { kind: 'approval' as const, id: 'approval:e:2', detail: CODEX_EXEC_APPROVAL_DETAIL };
		const { input, terminal, setView } = setup({ agent: 'codex', interaction: exec });
		const sentFor = async (screen: string, id: string, choice: string) => {
			terminal.sent.length = 0;
			terminal.screen = screen;
			// 答えたら確認が閉じて作業中の表示になる
			terminal.onKey = () => { terminal.screen = CODEX_WORKING_SCREEN; };
			const error = await input.answerApproval(1, 't', id, choice);
			return { error, sent: [...terminal.sent] };
		};
		const execYes = await sentFor(CODEX_EXEC_APPROVAL_SCREEN, exec.id, 'yes');
		const tool = { kind: 'approval' as const, id: 'approval:e:3', detail: CODEX_MCP_APPROVAL_DETAIL };
		setView({ interaction: tool });
		const toolYes = await sentFor(CODEX_MCP_APPROVAL_SCREEN, tool.id, 'yes');
		const toolNo = await sentFor(CODEX_MCP_APPROVAL_SCREEN, tool.id, 'no');
		// 画面に出ているのは別のツールの許可
		setView({ interaction: { ...tool, id: 'approval:e:4', detail: 'mcp__para-browser__board_ask_human: {"question":"?"}' } });
		const otherTool = await sentFor(CODEX_MCP_APPROVAL_SCREEN, 'approval:e:4', 'yes');
		assert.deepStrictEqual({ execYes, toolYes, toolNo, otherTool: { refused: otherTool.error !== undefined, sent: otherTool.sent } }, {
			execYes: { error: undefined, sent: ['"y"'] },
			toolYes: { error: undefined, sent: ['"1"'] },
			toolNo: { error: undefined, sent: ['"\\u001b"'] },
			otherTool: { refused: true, sent: [] },
		});
	});

	test('answers a numbered option of a Codex tool approval form only while the same label is on screen, for the board', async () => {
		const tool = { kind: 'approval' as const, id: 'approval:e:5', detail: CODEX_MCP_APPROVAL_DETAIL };
		const { input, terminal } = setup({ agent: 'codex', interaction: tool });
		const options = paradisCodexApprovalFormOptions(CODEX_MCP_APPROVAL_SCREEN, CODEX_MCP_APPROVAL_DETAIL);
		const answer = async (choice: string, label?: string) => {
			terminal.sent.length = 0;
			terminal.screen = CODEX_MCP_APPROVAL_SCREEN;
			terminal.onKey = () => { terminal.screen = CODEX_WORKING_SCREEN; };
			const error = await input.answerApproval(1, 't', tool.id, choice, label);
			return { refused: error !== undefined, sent: [...terminal.sent] };
		};
		assert.deepStrictEqual({
			options: options?.map(option => option.n),
			// 別の承認の確認には選択肢を出さない
			otherApproval: paradisCodexApprovalFormOptions(CODEX_MCP_APPROVAL_SCREEN, 'mcp__para-browser__board_ask_human: {}'),
			notForm: paradisCodexApprovalFormOptions(CODEX_EXEC_APPROVAL_SCREEN, CODEX_EXEC_APPROVAL_DETAIL),
			session: await answer('opt:2', options![1].label),
			// 見せた文言と画面の文言が違えば送らない
			changed: await answer('opt:2', options![2].label),
			withoutLabel: await answer('opt:2'),
		}, {
			options: [1, 2, 3, 4],
			otherApproval: undefined,
			notForm: undefined,
			session: { refused: false, sent: ['"2"'] },
			changed: { refused: true, sent: [] },
			withoutLabel: { refused: true, sent: [] },
		});
	});

	test('does not type while another place holds the answer, and tells shells apart from agents by the foreground process name', async () => {
		const { input, terminal } = setup({ interaction: { kind: 'approval', id: 'approval:e:1', detail: 'Bash: npm test' } }, false);
		terminal.screen = PERMISSION_SCREEN;
		const locked = await input.answerApproval(1, 't', 'approval:e:1', 'yes');
		assert.deepStrictEqual({
			locked: locked !== undefined,
			sent: terminal.sent,
			shells: ['zsh', '-zsh', 'bash', 'pwsh.exe', 'fish'].map(paradisIsShellProcessName),
			agents: ['claude', 'node', 'codex', 'cc', 'npx'].map(paradisIsShellProcessName),
			screens: [PERMISSION_SCREEN, 'Would you like to proceed?\n❯ 1. Yes, and auto-accept edits', 'Do you want to proceed?\n\n> ', EXIT_PLAN_SCREEN, BODY_LIST_SCREEN].map(paradisScreenShowsPermissionPrompt),
			questionScreens: [CODEX_QUESTION_SCREEN, BODY_LIST_SCREEN].map(screen => paradisScreenShowsAgentPrompt(screen)),
		}, {
			locked: true,
			sent: [],
			shells: [true, true, true, true, true],
			agents: [false, false, false, false, false],
			screens: [true, true, false, true, false],
			questionScreens: [true, false],
		});
	});

	test('does not send while Codex asks a request_user_input question', async () => {
		const { input, terminal, setView } = setup({ agent: 'codex', messages: [{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'request_user_input', text: '{}', toolUseId: 'call_1' }] });
		const whileAsking = await input.sendMessage(1, 't', 'deploy to dev');
		setView({ messages: [{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'request_user_input', text: '{}', toolUseId: 'call_1' }, { rev: 1, role: 'tool', kind: 'tool_result', text: 'ok', toolUseId: 'call_1' }] });
		// 中継の会話に呼び出しが出る前でも、画面の質問（実画面の文言）で止まる
		terminal.screen = CODEX_QUESTION_SCREEN;
		const onScreen = await input.sendMessage(1, 't', 'deploy to dev');
		assert.deepStrictEqual({ whileAsking: whileAsking !== undefined, onScreen: onScreen !== undefined, sent: terminal.sent }, { whileAsking: true, onScreen: true, sent: [] });
	});

	test('routes sends, question answers and approval answers by agent kind, with the same refusals for every kind', async () => {
		const question = { rev: 0, role: 'assistant' as const, kind: 'question' as const, text: 'どちらの案で進めますか?', toolUseId: 'q1', questionGroup: 'g', options: [{ label: 'Yes' }, { label: 'No' }] };
		const questionScreen = ['どちらの案で進めますか?', '❯ 1. Yes', '  2. No', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
		type Fixture = ReturnType<typeof setup>;
		const run = async (agent: ParadisAgentKind, prepare: (fixture: Fixture) => void, act: (input: ParadisAgentChatInput) => Promise<string | undefined>) => {
			const fixture = setup({ agent, sessionId: 'ses_1' });
			fixture.source.sendOpenCodeAgentMessage = async (_token, sid, text) => { fixture.claims.push(`api:message:${sid}:${text}`); return true; };
			fixture.source.answerOpenCodeAgentQuestions = async (_token, sid, id) => { fixture.claims.push(`api:question:${sid}:${id}`); return true; };
			fixture.source.answerOpenCodeAgentApproval = async (_token, sid, id, choice) => { fixture.claims.push(`api:approval:${sid}:${id}:${choice}`); return true; };
			prepare(fixture);
			const error = await act(fixture.input);
			return { error, keys: fixture.terminal.sent, calls: fixture.claims };
		};
		const approvalOf = (agent: ParadisAgentKind) => ({ kind: 'approval' as const, id: 'approval:e:0', detail: agent === 'codex' ? CODEX_EXEC_APPROVAL_DETAIL : 'Bash: npm test -- auth' });
		const showApproval = (agent: ParadisAgentKind) => (fixture: Fixture) => {
			fixture.setView({ interaction: approvalOf(agent) });
			fixture.terminal.screen = agent === 'codex' ? CODEX_EXEC_APPROVAL_SCREEN : PERMISSION_SCREEN;
		};
		const table: Record<string, object> = {};
		for (const agent of PARADIS_AGENT_KINDS) {
			table[agent] = {
				send: await run(agent, () => { }, input => input.sendMessage(1, 't', 'hello')),
				sendFromShell: await run(agent, fixture => { fixture.terminal.front = 'shell'; }, input => input.sendMessage(1, 't', 'hello')),
				sendWhileApprovalWaits: await run(agent, showApproval(agent), input => input.sendMessage(1, 't', 'hello')),
				question: await run(agent, fixture => {
					fixture.setView({ messages: [question], interaction: { kind: 'question', id: 'g' }, pendingQuestions: [question] });
					fixture.terminal.screen = questionScreen;
				}, input => input.answerQuestions(1, 't', 'g', [{ kind: 'option', index: 1 }])),
				approval: await run(agent, showApproval(agent), input => input.answerApproval(1, 't', 'approval:e:0', 'yes')),
				approvalAlways: await run(agent, showApproval(agent), input => input.answerApproval(1, 't', 'approval:e:0', 'always')),
			};
		}
		// 送る直前の取り直しで、会話が OpenCode のものに変わっていた（入力欄へは打たない）
		table.becameOpenCode = await run('claude', fixture => {
			const getAgentChat = fixture.source.getAgentChat;
			let reads = 0;
			fixture.source.getAgentChat = async (...args) => {
				if (++reads === 2) {
					fixture.setView({ agent: 'opencode' });
				}
				return getAgentChat(...args);
			};
		}, input => input.sendMessage(1, 't', 'hello'));
		assert.deepStrictEqual(table, {
			claude: {
				send: { error: undefined, keys: ['paste:"hello"', '"\\r"'], calls: [] },
				sendFromShell: { error: 'エージェントが前面で動いていません。ターミナルで確かめてください', keys: [], calls: [] },
				sendWhileApprovalWaits: { error: 'エージェントが回答を待っています。先に質問・許可の確認に答えてください', keys: [], calls: [] },
				question: { error: undefined, keys: ['"2"'], calls: ['claim:question:g', 'release:question:g:true'] },
				approval: { error: undefined, keys: ['"1"'], calls: ['claim:approval:approval:e:0', 'release:approval:approval:e:0:true'] },
				approvalAlways: { error: undefined, keys: [], calls: ['codex:approval:e:0:always'] },
			},
			codex: {
				send: { error: undefined, keys: ['paste:"hello"', '"\\r"'], calls: [] },
				sendFromShell: { error: 'エージェントが前面で動いていません。ターミナルで確かめてください', keys: [], calls: [] },
				sendWhileApprovalWaits: { error: 'エージェントが回答を待っています。先に質問・許可の確認に答えてください', keys: [], calls: [] },
				question: { error: undefined, keys: ['"2"'], calls: ['claim:question:g', 'release:question:g:true'] },
				approval: { error: undefined, keys: ['"y"'], calls: ['claim:approval:approval:e:0', 'release:approval:approval:e:0:true'] },
				approvalAlways: { error: undefined, keys: [], calls: ['codex:approval:e:0:always'] },
			},
			opencode: {
				send: { error: undefined, keys: [], calls: ['api:message:ses_1:hello'] },
				sendFromShell: { error: undefined, keys: [], calls: ['api:message:ses_1:hello'] },
				sendWhileApprovalWaits: { error: 'OpenCode の会話が変わったか、回答を待っています', keys: [], calls: [] },
				question: { error: undefined, keys: [], calls: ['api:question:ses_1:g'] },
				approval: { error: undefined, keys: [], calls: ['api:approval:ses_1:approval:e:0:yes'] },
				approvalAlways: { error: undefined, keys: [], calls: ['api:approval:ses_1:approval:e:0:always'] },
			},
			antigravity: {
				send: { error: undefined, keys: ['paste:"hello"', '"\\r"'], calls: [] },
				sendFromShell: { error: 'ターミナルで Antigravity CLI が動いていることを確かめられませんでした。ターミナルで確かめてください', keys: [], calls: [] },
				sendWhileApprovalWaits: { error: 'Antigravity CLI が質問の回答を待っています。ターミナルで答えてから送ってください', keys: [], calls: [] },
				// 測ったキーで答える。画面にその質問が出ていなければ打たない
				question: { error: 'ターミナルの画面で回答の選択肢を確かめられませんでした。ターミナルで答えてください', keys: [], calls: ['claim:question:g', 'release:question:g:false'] },
				approval: { error: undefined, keys: [], calls: ['codex:approval:e:0:yes'] },
				approvalAlways: { error: 'この確認にはここから答えられなくなりました。ターミナルで答えてください', keys: [], calls: [] },
			},
			becameOpenCode: { error: 'OpenCode の会話が変わったか、回答を待っています', keys: [], calls: [] },
		});
	});
});
