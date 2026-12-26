/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { ParadisAgentQuestionAnswer } from '../../../mobileRelay/common/paradisAgentQuestionKeys.js';
import { paradisCodexAsyncQuestionItemId, paradisParseCodexAsyncReply } from '../../../mobileRelay/common/paradisCodexAsyncQuestions.js';
import { IParadisAgentChatGuide, IParadisAgentChatImageData, IParadisAgentChatSource, IParadisAgentChatView, PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING } from '../../common/paradisAgentChat.js';
import { ParadisAgentChatSendKey } from '../../browser/paradisAgentChatComposer.js';
import { ParadisAgentChatSession } from '../../browser/paradisAgentChatSession.js';
import { IParadisAgentChatCardStates, IParadisAgentChatViewHost, ParadisAgentChatView } from '../../browser/paradisAgentChatView.js';
import { IParadisAgentChatPersona } from '../../browser/paradisAgentChatService.js';
import { IParadisHumanAskEntry, IParadisHumanAskService, ParadisHumanAskAnswer, paradisHumanAskCounts } from '../../../humanAsk/common/paradisHumanAsk.js';
import { paradisInboxPaneKey } from '../../../notificationInbox/common/paradisNotificationInbox.js';
import { fromNow } from '../../../../../base/common/date.js';
import { IParadisAgentChoiceMenu } from '../../../agentIde/common/paradisAgentChoiceMenu.js';
import type { IParadisCodexPlanMenuOption } from '../../common/paradisCodexChoiceKeys.js';
import { CODEX_TWO_QUESTIONS_ARGUMENTS, codexQuestionCall } from '../common/paradisCodexChoiceScreens.js';

class TestHost implements IParadisAgentChatViewHost {
	humanAsk: IParadisHumanAskService | undefined;
	answersWithoutTerminal: boolean | undefined;
	readonly answers: { group: string; answers: readonly ParadisAgentQuestionAnswer[] }[] = [];
	readonly approvals: { id: string; choice: string }[] = [];
	readonly sent: string[] = [];
	readonly drafts = new Map<string, string>();
	/** 送信を止めておく（送っている間に別のペインへ切り替える試験のため）。 */
	sendGate: Promise<void> | undefined;
	private readonly _onDidChangeSettings = new Emitter<void>();
	readonly onDidChangeSettings = this._onDidChangeSettings.event;

	constructor(private readonly chat: ParadisAgentChatSession) { }

	session(): ParadisAgentChatSession { return this.chat; }
	sendError: string | undefined;
	async sendMessage(_instanceId: number, _token: string, text: string): Promise<string | undefined> { await this.sendGate; if (this.sendError !== undefined) { return this.sendError; } this.sent.push(text); return undefined; }
	async answerQuestions(_instanceId: number, _token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined> { this.answers.push({ group, answers }); return undefined; }
	async answerApproval(_instanceId: number, _token: string, id: string, choice: string): Promise<string | undefined> { this.approvals.push({ id, choice }); return undefined; }
	showTerminal(): void { }
	async getFullText(): Promise<string | undefined> { return undefined; }
	async getImage(): Promise<IParadisAgentChatImageData | undefined> { return { mediaType: 'image/png', data: 'AAAA' }; }
	getToggleKeybindingLabel(): string | undefined { return '⌘⇧J'; }
	readChoiceMenu: ((instanceId: number) => IParadisAgentChoiceMenu | undefined) | undefined;
	answerCodexQuestion: ((instanceId: number, token: string, callId: string, choices: readonly number[]) => Promise<string | undefined>) | undefined;
	answerCodexPlanMenu: ((instanceId: number, token: string, option: IParadisCodexPlanMenuOption) => Promise<string | undefined>) | undefined;
	isDialogOpen: ((token: string) => Promise<boolean | undefined>) | undefined;
	guide: IParadisAgentChatGuide | undefined;
	readOnly: boolean | undefined;
	readonly guideChanged = new Emitter<number>();
	readonly onDidChangeGuide = this.guideChanged.event;
	chatGuide(): IParadisAgentChatGuide | undefined { return this.guide; }
	persona: IParadisAgentChatPersona | undefined;
	readonly personaChanged = new Emitter<number>();
	readonly onDidChangePersona = this.personaChanged.event;
	chatPersona(): IParadisAgentChatPersona | undefined { return this.persona; }
	private readonly states = new Map<string, IParadisAgentChatCardStates>();
	cardStates(token: string): IParadisAgentChatCardStates {
		let states = this.states.get(token);
		if (states === undefined) {
			states = { questions: new Map(), approvals: new Map(), composer: { sending: false }, openGroups: new Set() };
			this.states.set(token, states);
		}
		return states;
	}
	getSendKey(): ParadisAgentChatSendKey { return 'enter'; }
	getDraft(token: string): string { return this.drafts.get(token) ?? ''; }
	setDraft(token: string, text: string): void { this.drafts.set(token, text); }
	getHistory(): readonly string[] { return []; }
	async getCommands() { return []; }
	dispose(): void { this._onDidChangeSettings.dispose(); this.guideChanged.dispose(); this.personaChanged.dispose(); }
}

function sourceReturning(views: IParadisAgentChatView[]): IParadisAgentChatSource {
	return {
		onDidChangeAgentChat: Event.None,
		watchAgentChat: async () => { },
		getAgentChat: async () => views.length > 1 ? views.shift() : views[0],
		getAgentChatFullText: async () => undefined,
		getAgentChatImage: async () => undefined,
		getAgentChatCommands: async () => [],
		answerAgentChatApproval: async () => false,
		claimAgentChatInteraction: async () => true,
		releaseAgentChatInteraction: async () => { },
	};
}

suite('ParadisAgentChatView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** `collapseSteps` は `paradis.agentChat.collapseSteps`（既定は真）。今までの出し方を見るテストだけ偽を渡す。 */
	async function createView(views: IParadisAgentChatView[], humanAsk?: IParadisHumanAskService, collapseSteps = true, answersWithoutTerminal?: boolean): Promise<{ view: ParadisAgentChatView; host: TestHost; container: HTMLElement; disposables: DisposableStore; session: ParadisAgentChatSession; configuration: TestConfigurationService }> {
		const disposables = store.add(new DisposableStore());
		const container = mainWindow.document.createElement('div');
		container.className = 'terminal-overflow-guard terminal-editor';
		mainWindow.document.body.appendChild(container);
		disposables.add({ dispose: () => container.remove() });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.set(IOpenerService, NullOpenerService);
		instantiationService.set(IHoverService, NullHoverService);
		const configuration = new TestConfigurationService({ [PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING]: collapseSteps });
		instantiationService.set(IConfigurationService, configuration);
		instantiationService.set(IMarkdownRendererService, instantiationService.createInstance(MarkdownRendererService));
		const session = disposables.add(new ParadisAgentChatSession('pane', sourceReturning(views), new NullLogService()));
		const host = new TestHost(session);
		host.humanAsk = humanAsk;
		host.answersWithoutTerminal = answersWithoutTerminal;
		disposables.add(host);
		const view = disposables.add(instantiationService.createInstance(ParadisAgentChatView, container, host));
		view.setTarget(1, 'pane');
		await session.refresh();
		// 描画は次のタスクへまとめられる。
		await new Promise(resolve => setTimeout(resolve, 0));
		return { view, host, container, disposables, session, configuration };
	}

	test('draws the owner\'s face instead of the agent logo (redrawn when it changes), and shows a prompt Para Code sent as a small note while the user\'s own words stay a bubble', async () => {
		const { host, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 3, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: 'SENT BY PARA CODE' },
				{ rev: 1, role: 'assistant', kind: 'text', text: 'はじめまして' },
				{ rev: 2, role: 'user', kind: 'text', text: 'よろしく' },
			],
		}]);
		// Bot でない間は、返事は地の文で、顔は見出しに 1 つだけ（発言ごとの顔は無い）
		const before = [...container.querySelectorAll('.paradis-agent-chat-face')].map(face => face.className);
		const headerFaceBefore = container.querySelector<HTMLElement>('.paradis-agent-chat-header-face')!.style.display;
		const persona = (state: string): IParadisAgentChatPersona => ({
			renderFace: (parent, current) => { parent.appendChild(mainWindow.document.createElement('i')).dataset.state = current ? state : 'still'; },
			promptLabel: text => text === 'SENT BY PARA CODE' ? 'Bot に挨拶を頼みました' : undefined,
		});
		host.persona = persona('idle');
		host.personaChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		host.persona = persona('work');
		host.personaChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({
			before,
			headerFaceBefore,
			// Bot の会話は、発言ごとの Bot の顔と吹き出しのまま（見出しの顔は出さない）
			headerFaceAfter: container.querySelector<HTMLElement>('.paradis-agent-chat-header-face')!.style.display,
			bubbles: [...container.querySelectorAll('.paradis-agent-chat-message.assistant > .paradis-agent-chat-message-column > .paradis-agent-chat-bubble')].map(bubble => bubble.textContent),
			faces: [...container.querySelectorAll('.paradis-agent-chat-face-persona > i')].map(face => (face as HTMLElement).dataset.state),
			notes: [...container.querySelectorAll('.paradis-agent-chat-message.system')].map(note => note.textContent),
			user: [...container.querySelectorAll('.paradis-agent-chat-message.user')].map(message => message.querySelector('.paradis-agent-chat-plain')?.textContent),
		}, {
			before: [],
			headerFaceBefore: '',
			headerFaceAfter: 'none',
			bubbles: ['はじめまして'],
			faces: ['work'],
			notes: ['Bot に挨拶を頼みました'],
			user: ['よろしく'],
		});
	});

	test('only the newest message\'s face shows the owner\'s current state; older faces are drawn still', async () => {
		const { host, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 3, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'assistant', kind: 'text', text: 'one' },
				{ rev: 1, role: 'user', kind: 'text', text: 'ok' },
				{ rev: 2, role: 'assistant', kind: 'text', text: 'two' },
				{ rev: 3, role: 'assistant', kind: 'text', text: 'three' },
			],
		}]);
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		host.persona = { renderFace: (parent, current) => { parent.appendChild(mainWindow.document.createElement('i')).dataset.state = current ? 'work' : 'still'; }, promptLabel: () => undefined };
		host.personaChanged.fire(1);
		await settle();
		await settle();
		assert.deepStrictEqual([...container.querySelectorAll('.paradis-agent-chat-face-persona > i')].map(face => (face as HTMLElement).dataset.state), ['still', 'still', 'work']);
	});

	test('shows the OpenCode identity in its own conversation header', async () => {
		const { container } = await createView([{ token: 'pane', agent: 'opencode', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }]);
		assert.strictEqual(container.querySelector('.paradis-agent-chat-header-agent')?.textContent, 'OpenCode');
	});

	test('shows the Codex async questions as a card apart from the interaction, sends only the answered one as a reply, and draws a reply message as question and answer', async () => {
		const q0 = paradisCodexAsyncQuestionItemId('call_1', 0);
		const q1 = paradisCodexAsyncQuestionItemId('call_1', 1);
		const { host, container } = await createView([{
			token: 'pane', agent: 'codex', epoch: 'e', rev: 2, reset: true, busy: true, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: '<send_user_message_question_reply>…', questionReplies: [{ question: '前の質問', answer: 'はい' }] },
				{ rev: 1, role: 'assistant', kind: 'text', text: '作業を続けています' },
			],
			asyncQuestions: [
				{ id: q0, callId: 'call_1', index: 0, count: 2, title: 'どのブランチに入れますか？', options: ['main', 'release/1.2'] },
				{ id: q1, callId: 'call_1', index: 1, count: 2, title: '接頭辞は？' },
			],
		}]);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		const before = {
			reply: text('.paradis-agent-chat-question-reply'),
			card: text('.paradis-agent-chat-card.async .paradis-agent-chat-card-title'),
			question: text('.paradis-agent-chat-card.async .paradis-agent-chat-question-text'),
			submit: container.querySelector<HTMLElement>('.paradis-agent-chat-card.async .paradis-agent-chat-primary')?.textContent,
		};
		container.querySelectorAll<HTMLButtonElement>('.paradis-agent-chat-card.async .paradis-agent-chat-option')[1].click();
		await new Promise(resolve => setTimeout(resolve, 0));
		// 1 問目を選ぶと 2 問目へ進む。2 問目は答えずに送る
		const afterPick = text('.paradis-agent-chat-card.async .paradis-agent-chat-question-text');
		container.querySelector<HTMLElement>('.paradis-agent-chat-card.async .paradis-agent-chat-primary')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ before, afterPick, sent: host.sent.map(sent => paradisParseCodexAsyncReply(sent)?.map(reply => [reply.itemId, reply.answer])) }, {
			before: {
				reply: ['回答: 前の質問はい'],
				card: ['Codex からの 2 つの質問作業は続いています'],
				question: ['どのブランチに入れますか？'],
				submit: '回答を送る（0/2）',
			},
			afterPick: ['接頭辞は？'],
			sent: [[[q0, 'release/1.2']]],
		});
	});

	test('renders the conversation, a tool row with its diff card and the pending question, and answers through the host', async () => {
		const { host, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 6, reset: true, busy: false, live: null,
			info: { model: 'claude-opus-4-5', effort: 'high' },
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: 'ログインを直して' },
				{ rev: 1, role: 'assistant', kind: 'tool_use', tool: 'Edit', toolUseId: 't1', text: JSON.stringify({ file_path: '/repo/login.ts', old_string: 'a', new_string: 'b' }) },
				{ rev: 2, role: 'tool', kind: 'tool_result', toolUseId: 't1', text: 'ok' },
				{ rev: 3, role: 'assistant', kind: 'text', text: '**直しました**' },
				{ rev: 4, role: 'assistant', kind: 'question', text: 'テストも直しますか?', toolUseId: 'live:1', questionGroup: 'g1', questionIndex: 0, questionCount: 1, options: [{ label: 'はい' }, { label: 'いいえ' }] },
			],
			interaction: { kind: 'question', id: 'g1' },
			pendingQuestions: [{ rev: 4, role: 'assistant', kind: 'question', text: 'テストも直しますか?', toolUseId: 'live:1', questionGroup: 'g1', questionIndex: 0, questionCount: 1, options: [{ label: 'はい' }, { label: 'いいえ' }] }],
		}]);
		// 手順は最初は閉じている。開くと道具の行と差分カードが出る
		const diffsWhileClosed = container.querySelectorAll('.paradis-agent-chat-diff-row').length;
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-group-row')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		const snapshot = {
			diffsWhileClosed,
			header: text('.paradis-agent-chat-header-agent, .paradis-agent-chat-header-model, .paradis-agent-chat-header-status'),
			user: text('.paradis-agent-chat-message.user'),
			assistantBold: text('.paradis-agent-chat-message.assistant strong'),
			toolLabel: text('.paradis-agent-chat-step.tool .paradis-agent-chat-step-label'),
			diffRows: text('.paradis-agent-chat-diff-row'),
			options: text('.paradis-agent-chat-option'),
			sendDisabled: container.querySelector<HTMLElement>('.paradis-agent-chat-send')?.classList.contains('disabled'),
			notice: text('.paradis-agent-chat-composer-notice.visible'),
			tray: text('.paradis-agent-chat-tray-header'),
			cardInTray: container.querySelector('.paradis-agent-chat-tray .paradis-agent-chat-card.question') !== null,
			mark: text('.paradis-agent-chat-list .paradis-agent-chat-waiting-mark'),
		};
		container.querySelectorAll<HTMLButtonElement>('.paradis-agent-chat-option')[1].click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ snapshot, answers: host.answers }, {
			snapshot: {
				diffsWhileClosed: 0,
				header: ['Claude Code', 'claude-opus-4-5 · high', '質問に答えるのを待っています'],
				user: ['ログインを直して'],
				assistantBold: ['直しました'],
				toolLabel: ['Edit'],
				diffRows: ['−a', '+b'],
				options: ['1. はい', '2. いいえ'],
				sendDisabled: true,
				// 質問のカードは入力欄の真上（トレイ）。入力欄の上の一文は重ねて出さず、会話の元の位置には 1 行の印を残す
				notice: [],
				tray: ['あなたの番1'],
				cardInTray: true,
				mark: ['質問に答えてください。入力欄の上のカードで答えられます'],
			},
			answers: [{ group: 'g1', answers: [{ kind: 'option', index: 1 }] }],
		});
	});

	test('draws the user on the right with the time, the reply as plain text without a face or time (the face is in the header), and keeps the bubbles, faces and times for a Bot', async () => {
		const ts = new Date().setHours(10, 2, 0, 0);
		const { container, host } = await createView([{
			token: 'pane', agent: 'codex', epoch: 'e', rev: 6, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: 'テストして', ts },
				{ rev: 1, role: 'assistant', kind: 'tool_use', tool: 'Bash', toolUseId: 't1', text: JSON.stringify({ command: 'npm ci' }) },
				{ rev: 2, role: 'tool', kind: 'tool_result', toolUseId: 't1', text: 'ok' },
				{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Bash', toolUseId: 't2', text: JSON.stringify({ command: 'npm test' }) },
				{ rev: 4, role: 'tool', kind: 'tool_result', toolUseId: 't2', text: 'ok' },
				{ rev: 5, role: 'assistant', kind: 'text', text: '通りました', ts, usage: { model: 'gpt-5.5', inputTokens: 1200, cacheReadTokens: 3000, cacheCreationTokens: 0, outputTokens: 34 } },
			],
		}]);
		const list = container.querySelector<HTMLElement>('.paradis-agent-chat-list')!;
		const shape = (element: Element): string => element.classList.contains('paradis-agent-chat-message')
			? [...element.querySelectorAll(':scope > *, :scope > .paradis-agent-chat-message-column > *')].filter(child => !child.classList.contains('paradis-agent-chat-message-column')).map(child => child.classList.contains('paradis-agent-chat-face') ? `face:${[...child.classList].filter(name => name !== 'paradis-agent-chat-face').join('')}` : child.classList.contains('paradis-agent-chat-time') ? `time:${child.textContent}` : child.classList.contains('paradis-agent-chat-usage') ? `usage:${child.textContent}` : child.classList.contains('paradis-agent-chat-reply') ? `reply:${child.textContent}` : `bubble:${child.textContent}`).join(' ')
			: `group:${element.textContent}`;
		const rows = () => [...list.children].filter(child => !child.classList.contains('paradis-agent-chat-notice')).map(shape);
		const plain = { rows: rows(), headerFace: [...container.querySelectorAll('.paradis-agent-chat-header-face-logo')].map(face => face.classList.contains('codex')) };
		host.persona = { renderFace: parent => { parent.appendChild(mainWindow.document.createElement('i')); }, promptLabel: () => undefined };
		host.personaChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ plain, bot: rows() }, {
			plain: {
				rows: [
					'bubble:テストして time:10:02',
					'group:2×Bash',
					'reply:通りました',
				],
				headerFace: [true],
			},
			bot: [
				'bubble:テストして time:10:02',
				'group:2 手順Bash',
				'face:paradis-agent-chat-face-persona bubble:通りました time:10:02 usage:gpt-5.5 / 入力 1,200 · キャッシュ 3,000 · 出力 34',
			],
		});
	});

	function ledgerFixture(initial: (paneKey: string) => IParadisHumanAskEntry[]) {
		const paneKey = paradisInboxPaneKey('pane');
		let entries = initial(paneKey);
		const onDidChange = new Emitter<void>();
		const answered: { key: string; answer: ParadisHumanAskAnswer }[] = [];
		const humanAsk: IParadisHumanAskService = {
			_serviceBrand: undefined,
			onDidChange: onDidChange.event,
			get snapshot() { return { entries, counts: paradisHumanAskCounts(entries), revision: 1 }; },
			answer: async (key, answer) => { answered.push({ key, answer }); return { ok: true }; },
		};
		return {
			humanAsk, answered, onDidChange,
			update: (next: (current: IParadisHumanAskEntry[]) => IParadisHumanAskEntry[]) => { entries = next(entries); onDidChange.fire(); },
		};
	}
	const ledgerAsk = (paneKey: string, id: string, extra: Partial<IParadisHumanAskEntry>): IParadisHumanAskEntry => ({
		key: `bot:${id}`, owner: 'bots', source: 'bot', id, kind: 'question', from: { title: 'リリース係' }, questions: [], actions: [], canSkip: false,
		askedAt: 1, state: 'waiting', paneKey, ...extra,
	});
	const ledgerQuestion = (text: string, options: { id: string; label: string; recommended?: boolean }[]) => [{ id: '0', text, options, allowText: false }];

	test('shows the board and Bot questions of the ledger for this pane as the inbox cards, and answers them through the ledger once the cards stop moving', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const ledger = ledgerFixture(paneKey => [
			ledgerAsk(paneKey, 'q1', { questions: ledgerQuestion('Windows 版も出しますか', [{ id: 'y', label: '出す', recommended: true }, { id: 'n', label: '出さない' }]) }),
			ledgerAsk(paneKey, 'p1', { kind: 'permission', preface: 'Bash: npm test', actions: [{ id: 'yes', label: '許可' }] }),
			ledgerAsk('another-pane', 'other', { questions: [{ id: '0', text: '別のペイン', options: [], allowText: true }] }),
		]);
		const { container, disposables } = await createView([{ token: 'pane', agent: 'claude', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }], ledger.humanAsk);
		disposables.add(ledger.onDidChange);
		const cards = () => [...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-card.ledger')].map(card => card.textContent);
		const shown = cards();
		const click = () => container.querySelector<HTMLElement>('.paradis-agent-chat-card.ledger [data-ask-control="option:y"]')!.click();
		// 出た直後の押下は効かない（受信箱と同じ 0.6 秒の守り）
		click();
		const whileGuarded = ledger.answered.length;
		await new Promise(resolve => setTimeout(resolve, 600));
		click();
		await new Promise(resolve => setTimeout(resolve, 0));
		disposables.dispose();
		assert.deepStrictEqual({ shown, whileGuarded, answered: ledger.answered }, {
			// 受信箱と同じカード（種類・出どころ・だれから・時刻・問い・選択肢）。会話の中なので「ペインへ移動」は無い
			shown: [`質問Botリリース係${fromNow(1, true)}Windows 版も出しますか出す（おすすめ）出さない`],
			whileGuarded: 0,
			answered: [{ key: 'bot:q1', answer: { type: 'answers', answers: [{ questionId: '0', optionIds: ['y'] }] } }],
		});
	}));

	test('keeps a card answered elsewhere as answered for a while so the next one does not slide under the pointer, and guards the next one after it moves up', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const ledger = ledgerFixture(paneKey => [
			ledgerAsk(paneKey, 'q1', { askedAt: 1, questions: ledgerQuestion('1 問目', [{ id: 'a', label: 'はい' }]) }),
			ledgerAsk(paneKey, 'q2', { askedAt: 2, questions: ledgerQuestion('2 問目', [{ id: 'b', label: 'やり直す' }]) }),
		]);
		const { container, disposables } = await createView([{ token: 'pane', agent: 'claude', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }], ledger.humanAsk);
		disposables.add(ledger.onDidChange);
		await new Promise(resolve => setTimeout(resolve, 1000));
		const settledKinds = () => [...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-card.ledger .pnip-ask')].map(card => `${card.dataset.askKey}:${card.classList.contains('settled') ? 'settled' : 'waiting'}`);
		// 1 問目は受信箱など、ほかの場所で答えられた
		ledger.update(current => current.map(entry => entry.id === 'q1' ? { ...entry, state: 'answered' as const, resolution: { at: 3, surface: 'inbox' as const } } : entry));
		await new Promise(resolve => setTimeout(resolve, 0));
		const lingering = settledKinds();
		await new Promise(resolve => setTimeout(resolve, 4000));
		const after = settledKinds();
		// 2 問目が上へ上がった直後の押下は効かない
		container.querySelector<HTMLElement>('.paradis-agent-chat-card.ledger [data-ask-control="option:b"]')!.click();
		const rightAfterMove = ledger.answered.length;
		disposables.dispose();
		assert.deepStrictEqual({ lingering, after, rightAfterMove }, {
			lingering: ['bot:q1:settled', 'bot:q2:waiting'],
			after: ['bot:q2:waiting'],
			rightAfterMove: 0,
		});
	}));

	test('puts the ledger cards in the tray above the input (outside the scrolling conversation), and guards them when another card pushes them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const ledger = ledgerFixture(paneKey => [ledgerAsk(paneKey, 'q1', { questions: ledgerQuestion('1 問目', [{ id: 'a', label: 'はい' }]) })]);
		const base = { token: 'pane', agent: 'claude' as const, epoch: 'e', reset: true, busy: false, live: null, interaction: null };
		const messages = [{ rev: 0, role: 'assistant' as const, kind: 'text' as const, text: '発言' }];
		const approval: IParadisAgentChatView = {
			...base, rev: 2, busy: true,
			messages: [...messages, { rev: 1, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'toolu_1', text: 'Bash: ls' }],
			interaction: { kind: 'approval', id: 'toolu_1', choices: [{ id: 'yes', label: '許可', tone: 'approve' }] },
			approvalOperation: { id: 'toolu_1', tool: 'Bash', input: { command: 'rm -rf dist' } },
		};
		const { container, session, disposables } = await createView([{ ...base, rev: 1, messages }, { ...base, rev: 1, messages }, approval], ledger.humanAsk);
		disposables.add(ledger.onDidChange);
		await new Promise(resolve => setTimeout(resolve, 1000));
		const inScroller = container.querySelector('.paradis-agent-chat-scroll .paradis-agent-chat-card.ledger') !== null;
		const click = () => container.querySelector<HTMLElement>('.paradis-agent-chat-tray .paradis-agent-chat-card.ledger [data-ask-control="option:a"]')!.click();
		// 許可のカードが台帳のカードの上に出て、台帳のカードが動く。直後の押下は効かない
		await session.refresh();
		await new Promise(resolve => setTimeout(resolve, 0));
		click();
		const rightAfterPush = ledger.answered.length;
		await new Promise(resolve => setTimeout(resolve, 600));
		click();
		await new Promise(resolve => setTimeout(resolve, 0));
		const afterGuard = ledger.answered.length;
		const tray = [...container.querySelectorAll('.paradis-agent-chat-tray .paradis-agent-chat-card')].map(card => card.classList.contains('ledger') ? 'ledger' : card.classList.contains('approval') ? 'approval' : 'other');
		disposables.dispose();
		assert.deepStrictEqual({ inScroller, rightAfterPush, afterGuard, tray }, { inScroller: false, rightAfterPush: 0, afterGuard: 1, tray: ['approval', 'ledger'] });
	}));

	test('shows the terminal band while Codex shows its choice menu, keeps the same button across ticks, and stops sending until it closes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { view, host, container, disposables } = await createView([{ token: 'pane', agent: 'codex', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }]);
		const requests: string[] = [];
		disposables.add(view.onDidRequestTerminal(() => requests.push('terminal')));
		disposables.add(view.onDidRequestTerminalForChoice(() => requests.push('choice')));
		let menu: IParadisAgentChoiceMenu | undefined = { kind: 'plan_implement', title: 'Implement this plan?', options: [], enterWould: '' };
		host.readChoiceMenu = () => menu;
		await new Promise(resolve => setTimeout(resolve, 1000));
		const band = container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band')!;
		const button = band.querySelector('.monaco-button');
		const shown = { visible: band.style.display !== 'none', text: band.textContent, notice: container.querySelector('.paradis-agent-chat-composer-notice.visible')?.textContent };
		await new Promise(resolve => setTimeout(resolve, 1000));
		const sameButton = band.querySelector('.monaco-button') === button;
		(button as HTMLElement).click();
		menu = undefined;
		await new Promise(resolve => setTimeout(resolve, 1000));
		const closed = { visible: band.style.display !== 'none', notice: container.querySelector('.paradis-agent-chat-composer-notice.visible')?.textContent ?? null };
		disposables.dispose();
		assert.deepStrictEqual({ shown, sameButton, requests, closed }, {
			shown: { visible: true, text: 'この操作はターミナルで続けますImplement this plan?ターミナルを開く', notice: 'ターミナルで選んでから送ってください' },
			sameButton: true,
			// 帯から開いたときだけ、選択画面が消えたらチャットへ戻してよい印の方を知らせる
			requests: ['choice'],
			closed: { visible: false, notice: null },
		});
	}));

	test('lets the terminal band pick a Codex Implement this plan? choice and answer a Codex question one question at a time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const picked: unknown[] = [];
		const band = async (messages: IParadisAgentChatView['messages'], menu: IParadisAgentChoiceMenu | undefined, clicks: readonly number[]) => {
			const { host, container, disposables } = await createView([{ token: 'pane', agent: 'codex', epoch: 'e', rev: 1, reset: true, busy: messages.length > 0, live: null, interaction: null, messages }]);
			host.answerCodexPlanMenu = async (_instanceId, _token, option) => { picked.push(option); return undefined; };
			host.answerCodexQuestion = async (_instanceId, _token, callId, choices) => { picked.push({ callId, choices }); return undefined; };
			host.readChoiceMenu = () => menu;
			await new Promise(resolve => setTimeout(resolve, 1000));
			const element = container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band')!;
			const shown: { text: string | null | undefined; labels: (string | null)[] }[] = [];
			for (const click of clicks) {
				const buttons = [...element.querySelectorAll<HTMLElement>('.paradis-agent-chat-terminal-band-choices .monaco-button')];
				shown.push({ text: element.querySelector('.paradis-agent-chat-terminal-band-detail')?.textContent, labels: buttons.map(button => button.textContent) });
				buttons[click].click();
				await new Promise(resolve => setTimeout(resolve, 0));
			}
			disposables.dispose();
			return shown;
		};
		const plan = await band([], { kind: 'plan_implement', title: 'Implement this plan?', options: ['Yes, implement this plan - Switch to Default and start coding', 'No, stay in Plan mode - Continue planning with the model'], enterWould: '' }, [1]);
		const question = await band([{ ...codexQuestionCall(CODEX_TWO_QUESTIONS_ARGUMENTS, 'call_q'), rev: 1 }], undefined, [1, 0]);
		assert.deepStrictEqual({ plan, question, picked }, {
			plan: [{ text: 'Implement this plan?', labels: ['1. Yes, implement this plan', '2. No, stay in Plan mode'] }],
			question: [
				{ text: '1/2 Pick a color for the badge', labels: ['1. Red', '2. Blue'] },
				{ text: '2/2 Pick a size for the badge', labels: ['1. Small', '2. Medium', '3. Large'] },
			],
			picked: [
				{ n: 2, text: 'No, stay in Plan mode - Continue planning with the model' },
				{ callId: 'call_q', choices: [1, 0] },
			],
		});
	}));

	test('a read-only snapshot that ends with an unanswered Codex question keeps the input open and shows no terminal band, while a live pane stops the input', async () => {
		const view = { token: 'pane', agent: 'codex' as const, epoch: 'e', rev: 1, reset: true, busy: false, live: null, interaction: null, messages: [{ rev: 1, role: 'assistant' as const, kind: 'tool_use' as const, tool: 'request_user_input', toolUseId: 'call_1', text: '{}' }] };
		const look = async (readOnly: boolean) => {
			const { host, container, session, disposables } = await createView([view]);
			host.readOnly = readOnly;
			await session.refresh();
			host.guideChanged.fire(1);
			await new Promise(resolve => setTimeout(resolve, 0));
			const band = container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band')!;
			const result = { notice: container.querySelector('.paradis-agent-chat-composer-notice.visible')?.textContent ?? null, band: band.style.display !== 'none' };
			disposables.dispose();
			return result;
		};
		assert.deepStrictEqual({ live: await look(false), readOnly: await look(true) }, {
			live: { notice: 'Codex が質問しています。ターミナルで答えてください', band: true },
			readOnly: { notice: null, band: false },
		});
	});

	test('shows the guide of the caller while no conversation is found, with the terminal band only when the agent is stuck on a screen the bubbles cannot show', async () => {
		const { view, host, container, disposables } = await createView([]);
		const requests: string[] = [];
		disposables.add(view.onDidRequestTerminal(() => requests.push('terminal')));
		const look = () => {
			const band = container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band')!;
			return { notice: container.querySelector('.paradis-agent-chat-notice')?.textContent, band: band.style.display !== 'none' ? band.textContent : null };
		};
		const plain = look();
		host.guide = { notice: '起こしています…' };
		host.guideChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		const waking = look();
		host.guide = { notice: 'まだ会話はありません', band: { title: 'ターミナルで操作が要ります', detail: '初回設定・ログイン・許可の画面で止まっています' } };
		// ほかのペインの案内が変わっても描き直さない
		host.guideChanged.fire(2);
		await new Promise(resolve => setTimeout(resolve, 0));
		const otherPane = look();
		host.guideChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		const stuck = look();
		container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band .monaco-button')!.click();
		assert.deepStrictEqual({ plain, waking, otherPane, stuck, requests }, {
			plain: { notice: 'このターミナルのエージェントの会話が見つかりません。エージェントが会話を始めると、ここに表示されます。', band: null },
			waking: { notice: '起こしています…', band: null },
			otherPane: { notice: '起こしています…', band: null },
			stuck: { notice: 'まだ会話はありません', band: 'ターミナルで操作が要ります初回設定・ログイン・許可の画面で止まっていますターミナルを開く' },
			requests: ['terminal'],
		});
	});

	test('folds the header when asked, keeping the conversation and the input', async () => {
		const { view, container } = await createView([{ token: 'pane', agent: 'claude', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }]);
		const chat = container.querySelector<HTMLElement>('.paradis-agent-chat')!;
		view.setHeaderHidden(true);
		const hidden = chat.classList.contains('header-hidden');
		view.setHeaderHidden(false);
		assert.deepStrictEqual({ hidden, shownAgain: !chat.classList.contains('header-hidden'), header: container.querySelector('.paradis-agent-chat-header-agent')?.textContent }, { hidden: true, shownAgain: true, header: 'Claude Code' });
	});
	test('asks Claude Code whether a screen like /model is open, shows the band while it is, and shows nothing when the mod cannot tell', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let open: boolean | undefined = true;
		const asked: string[] = [];
		const states = [{ token: 'pane', agent: 'claude' as const, epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }];
		const { view, host, container, disposables } = await createView(states);
		host.isDialogOpen = async token => { asked.push(token); return open; };
		const requests: string[] = [];
		disposables.add(view.onDidRequestTerminal(() => requests.push('terminal')));
		disposables.add(view.onDidRequestTerminalForChoice(() => requests.push('choice')));
		// チャットを開き直すと聞く
		view.setTarget(undefined, undefined);
		view.setTarget(1, 'pane');
		await new Promise(resolve => setTimeout(resolve, 0));
		const band = container.querySelector<HTMLElement>('.paradis-agent-chat-terminal-band')!;
		const shown = { visible: band.style.display !== 'none', notice: container.querySelector('.paradis-agent-chat-composer-notice.visible')?.textContent };
		band.querySelector<HTMLElement>('.monaco-button')!.click();
		// 閉じた。帯を出している間は 3 秒ごとに聞き直す
		open = false;
		await new Promise(resolve => setTimeout(resolve, 3500));
		const closed = band.style.display !== 'none';
		// mod が答えられない（undefined）なら帯を出さない
		open = undefined;
		view.setTarget(undefined, undefined);
		view.setTarget(1, 'pane');
		await new Promise(resolve => setTimeout(resolve, 0));
		const unknown = band.style.display !== 'none';
		disposables.dispose();
		assert.deepStrictEqual({ shown, requests, closed, unknown, asked: asked.length }, {
			shown: { visible: true, notice: 'ターミナルで開いている画面を閉じてから送ってください' },
			// Claude Code の画面は消えたのを画面で見られないので、選び終えたら戻す方の知らせにはしない
			requests: ['terminal'],
			closed: false,
			unknown: false,
			asked: 3,
		});
	}));

	test('shows the full output of a truncated tool result after loading it', async () => {
		const { host, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 3, reset: true, busy: false, live: null,
			messages: [
				{ rev: 1, role: 'assistant', kind: 'tool_use', tool: 'Bash', toolUseId: 't1', text: JSON.stringify({ command: 'ls' }) },
				{ rev: 2, role: 'tool', kind: 'tool_result', toolUseId: 't1', text: 'short', truncated: true },
			],
			interaction: null,
			pendingQuestions: [],
		}]);
		host.getFullText = async () => 'FULL OUTPUT';
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-group-row')!.click();
		await settle();
		container.querySelector<HTMLElement>('.paradis-agent-chat-step.tool .paradis-agent-chat-step-label')!.parentElement!.click();
		await settle();
		const outputs = () => [...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-step-body pre')].map(pre => pre.textContent);
		const before = outputs();
		const load = [...container.querySelectorAll<HTMLButtonElement>('.paradis-agent-chat-step-body button.paradis-agent-chat-link')].at(-1)!;
		load.click();
		await settle();
		await settle();
		assert.deepStrictEqual({ before: before.at(-1), after: outputs().at(-1), loadButtons: container.querySelectorAll('.paradis-agent-chat-step-body button.paradis-agent-chat-link').length }, {
			before: 'short',
			after: 'FULL OUTPUT',
			loadButtons: 0,
		});
	});

	test('shows the approval card with its choices, without repeating "waiting for approval" in a live line under the conversation', async () => {
		const { host, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 1, reset: true, busy: true,
			live: { phase: 'permission', source: 'hook', startedAt: Date.now(), updatedAt: Date.now(), tool: 'Bash' },
			messages: [{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'toolu_9', text: 'Bash: npm test -- auth' }],
			interaction: { kind: 'approval', id: 'toolu_9', title: '操作の許可', detail: 'Bash: npm test -- auth', choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }] },
			approvalOperation: { id: 'toolu_9', tool: 'Bash', input: { command: 'npm test -- auth' } },
		}]);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		const snapshot = {
			title: text('.paradis-agent-chat-card.approval .paradis-agent-chat-card-title'),
			detail: text('.paradis-agent-chat-card.approval .paradis-agent-chat-card-detail'),
			buttons: text('.paradis-agent-chat-card.approval .monaco-button'),
			live: text('.paradis-agent-chat-live-label'),
		};
		container.querySelector<HTMLElement>('.paradis-agent-chat-card.approval .paradis-agent-chat-primary')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ snapshot, approvals: host.approvals }, {
			snapshot: {
				title: ['Bash の実行を許可しますか'],
				detail: ['npm test -- auth'],
				buttons: ['許可', '拒否'],
				// 待っていることは会話の印とトレイのカードが知らせる
				live: [],
			},
			approvals: [{ id: 'toolu_9', choice: 'yes' }],
		});
	});

	const approvalView = (interaction: object, approvalOperation: IParadisAgentChatView['approvalOperation'], hasMessage = true): IParadisAgentChatView => ({
		token: 'pane', agent: 'claude', epoch: 'e', rev: 1, reset: true, busy: true, live: null,
		messages: hasMessage ? [{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'toolu_9', text: 'Bash' }] : [],
		interaction: { kind: 'approval', id: 'toolu_9', title: '操作の許可', choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }], ...interaction },
		...(approvalOperation !== undefined ? { approvalOperation } : {}),
	});

	for (const hasMessage of [true, false]) {
		test(`the approval card shows the whole command with the agent's description apart from it, folding long text behind a button (${hasMessage ? 'in' : 'not in'} the conversation)`, async () => {
			const command = Array.from({ length: 12 }, (_, index) => `echo ${index}`).join('\n') + '\nrm\u202E -rf dist';
			const { container } = await createView([approvalView({ detail: 'Bash: Print numbers' }, { id: 'toolu_9', tool: 'Bash', input: { command, description: 'Print numbers' } }, hasMessage)]);
			const read = () => ({
				label: container.querySelector('.paradis-agent-chat-approval-section')?.getAttribute('aria-label'),
				command: container.querySelector('.paradis-agent-chat-card-detail')?.textContent?.split('\n').at(-1),
				marks: [...container.querySelectorAll('.paradis-agent-chat-hidden-mark')].map(mark => mark.textContent),
				toggle: container.querySelector('.paradis-agent-chat-approval-toggle')?.textContent,
				description: container.querySelector('.paradis-agent-chat-approval-description')?.textContent,
				buttons: [...container.querySelectorAll('.paradis-agent-chat-card.approval .monaco-button')].map(button => button.textContent),
			});
			const folded = read();
			container.querySelector<HTMLElement>('.paradis-agent-chat-approval-toggle')!.click();
			await new Promise(resolve => setTimeout(resolve, 0));
			const common = { label: 'コマンド', description: 'エージェントの説明Print numbers', buttons: ['許可', '拒否'] };
			assert.deepStrictEqual({ folded, full: read() }, {
				folded: { ...common, command: 'echo 5', marks: [], toggle: '全文を表示（残り 7 行・57 字）' },
				full: { ...common, command: 'rmU+202E -rf dist', marks: ['U+202E'], toggle: 'たたむ' },
			});
		});
	}

	test('an approval whose operation did not arrive, is cut short, or belongs to another request cannot be allowed from the card', async () => {
		const read = async (view: IParadisAgentChatView) => {
			const { container } = await createView([view]);
			const text = (selector: string) => [...container.querySelectorAll(selector)].map(element => element.textContent);
			return { details: text('.paradis-agent-chat-card-detail'), notice: text('.paradis-agent-chat-approval-incomplete'), buttons: text('.paradis-agent-chat-card.approval .monaco-button') };
		};
		assert.deepStrictEqual([
			await read(approvalView({ detail: 'Bash: Print numbers' }, undefined)),
			await read(approvalView({ detail: 'Bash: Print numbers' }, { id: 'other', tool: 'Bash', input: { command: 'ls' } })),
			await read(approvalView({}, { id: 'toolu_9', tool: 'Bash', input: { command: 'ls' }, clipped: true })),
		], [
			{ details: [], notice: ['何を実行・変更するのかは、エージェントから届いていません。'], buttons: ['ターミナルで答える', '拒否'] },
			{ details: [], notice: ['何を実行・変更するのかは、エージェントから届いていません。'], buttons: ['ターミナルで答える', '拒否'] },
			{ details: ['ls'], notice: ['長すぎるため、途中までしか出していません。'], buttons: ['ターミナルで答える', '拒否'] },
		]);
	});

	test('a chat without a terminal offers only a one-time permission when the operation did not arrive', async () => {
		const choices = [{ id: 'yes', label: '今回だけ許可', tone: 'approve' as const }, { id: 'always', label: 'この会話の間は許可', tone: 'approve' as const }, { id: 'no', label: '拒否', tone: 'deny' as const }];
		const buttons = async (approvalOperation: IParadisAgentChatView['approvalOperation']) => {
			const { container } = await createView([approvalView({ choices }, approvalOperation)], undefined, true, true);
			return [...container.querySelectorAll('.paradis-agent-chat-card.approval .monaco-button')].map(button => button.textContent);
		};
		assert.deepStrictEqual({
			unknown: await buttons({ id: 'toolu_9', tool: 'mcp__github__create_issue' }),
			reasonOnly: await buttons({ id: 'toolu_9', tool: 'apply_patch', input: { description: 'Fix the settings' } }),
			noArguments: await buttons({ id: 'toolu_9', tool: 'mcp__github__list', input: {} }),
		}, {
			unknown: ['今回だけ許可', '拒否'],
			reasonOnly: ['今回だけ許可', '拒否'],
			noArguments: ['今回だけ許可', 'この会話の間は許可', '拒否'],
		});
	});

	test('draws a timed-out Antigravity CLI approval card without its choices, pointing to the terminal', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'antigravity', epoch: 'e', rev: 2, reset: true, busy: true, live: null,
			messages: [{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'call_1', text: 'run_command: npm test' }],
			interaction: { kind: 'approval', id: 'call_1', detail: 'run_command: npm test', choices: [], expired: true },
		}]);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		assert.deepStrictEqual({ buttons: text('.paradis-agent-chat-card.approval .monaco-button'), note: text('.paradis-agent-chat-card.approval .paradis-agent-chat-card-note') }, {
			buttons: ['ターミナルで答える'],
			note: ['時間切れ（端末で答えてください）'],
		});
	});

	test('redraws a growing reply at most every 100ms with its latest text, and drops it at once when the reply ends', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const live = (text: string) => ({ phase: 'message' as const, source: 'hook' as const, startedAt: 5, updatedAt: 5, text });
		const base = { token: 'pane', agent: 'claude' as const, epoch: 'e', reset: true, busy: true, interaction: null, messages: [] };
		// 開くときに 2 回読む（setTarget と createView）ので、最初の状態は 2 つ並べる
		const { session, container, disposables } = await createView([
			{ ...base, rev: 1, live: live('一') },
			{ ...base, rev: 1, live: live('一') },
			{ ...base, rev: 1, live: live('一二') },
			{ ...base, rev: 1, live: live('一二三') },
			{ ...base, rev: 2, busy: false, live: null },
		]);
		const shown = () => container.querySelector('.paradis-agent-chat-live')?.textContent ?? null;
		const seen = [shown()];
		for (let index = 0; index < 2; index++) {
			await session.refresh();
			await new Promise(resolve => setTimeout(resolve, 0));
			seen.push(shown());
		}
		await new Promise(resolve => setTimeout(resolve, 100));
		seen.push(shown());
		await session.refresh();
		await new Promise(resolve => setTimeout(resolve, 0));
		seen.push(shown());
		// 毎秒の時計を止める（止めないと仮想の時計が待ちを流し終えない）
		disposables.dispose();
		assert.deepStrictEqual(seen, ['一', '一', '一', '一二三', null]);
	}));

	test('with collapseSteps off, folds consecutive tool calls into a closed group, keeps a running tool visible, and remembers the open group across panes', async () => {
		const tool = (rev: number, id: string, command: string) => ({ rev, role: 'assistant' as const, kind: 'tool_use' as const, tool: 'Bash', toolUseId: id, text: JSON.stringify({ command }) });
		const result = (rev: number, id: string) => ({ rev, role: 'tool' as const, kind: 'tool_result' as const, toolUseId: id, text: 'ok' });
		const { view, container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 7, reset: true, busy: true, live: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: 'テストして' },
				{ rev: 1, role: 'assistant', kind: 'thinking', text: '考える' },
				tool(2, 't1', 'npm ci'), result(3, 't1'),
				tool(4, 't2', 'npm test'),
				{ rev: 5, role: 'assistant', kind: 'text', text: '実行しています' },
			],
			interaction: null,
		}], undefined, false);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		const snapshot = () => ({
			group: text('.paradis-agent-chat-group-row'),
			expanded: container.querySelector('.paradis-agent-chat-group-row')?.getAttribute('aria-expanded'),
			steps: text('.paradis-agent-chat-grouped .paradis-agent-chat-step-arg'),
		});
		const closed = snapshot();
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-group-row')!.focus();
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-group-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		const opened = { ...snapshot(), focused: mainWindow.document.activeElement?.classList.contains('paradis-agent-chat-group-row') };
		// 別のペインへ切り替えて戻っても、開いたまとまりは開いたまま。
		view.setTarget(1, 'other');
		view.setTarget(1, 'pane');
		const restored = snapshot();
		assert.deepStrictEqual({ closed, opened, restored }, {
			closed: { group: ['3×考えた内容, Bash'], expanded: 'false', steps: ['npm test'] },
			opened: { group: ['3×考えた内容, Bash'], expanded: 'true', steps: ['考える', 'npm ci', 'npm test'], focused: true },
			restored: { group: ['3×考えた内容, Bash'], expanded: 'true', steps: ['考える', 'npm ci', 'npm test'] },
		});
	});

	test('with collapseSteps off, keeps a row the user opened visible when the next tool folds it into a group', async () => {
		const tool = (rev: number, id: string, command: string) => ({ rev, role: 'assistant' as const, kind: 'tool_use' as const, tool: 'Bash', toolUseId: id, text: JSON.stringify({ command }) });
		const result = (rev: number, id: string, text: string) => ({ rev, role: 'tool' as const, kind: 'tool_result' as const, toolUseId: id, text });
		const first = [{ rev: 0, role: 'user' as const, kind: 'text' as const, text: 'ビルドして' }, tool(1, 't1', 'npm run build'), result(2, 't1', 'error TS2304: Cannot find name')];
		const before: IParadisAgentChatView = { token: 'pane', agent: 'claude', epoch: 'e', rev: 3, reset: true, busy: true, live: null, messages: first, interaction: null };
		// 表示の切り替え（setTarget）と createView がそれぞれ1回ずつ取り直すので、最初の状態を2回返す。
		const { container, session } = await createView([
			before,
			before,
			{ token: 'pane', agent: 'claude', epoch: 'e', rev: 4, reset: true, busy: true, live: null, messages: [...first, tool(3, 't2', 'npm run lint')], interaction: null },
		], undefined, false);
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-step.tool .paradis-agent-chat-step-row')!.click();
		await session.refresh();
		await new Promise(resolve => setTimeout(resolve, 0));
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		assert.deepStrictEqual({
			group: text('.paradis-agent-chat-group-row'),
			visibleArgs: text('.paradis-agent-chat-grouped .paradis-agent-chat-step-arg'),
			openedOutput: text('.paradis-agent-chat-grouped .paradis-agent-chat-step-detail'),
		}, {
			group: ['2×Bash失敗 1 件'],
			visibleArgs: ['npm run build', 'npm run lint'],
			openedOutput: ['{"command":"npm run build"}', 'error TS2304: Cannot find name'],
		});
	});

	test('draws a pending approval between tools as a card outside the groups', async () => {
		const tool = (rev: number, id: string, command: string) => ({ rev, role: 'assistant' as const, kind: 'tool_use' as const, tool: 'Bash', toolUseId: id, text: JSON.stringify({ command }) });
		const result = (rev: number, id: string) => ({ rev, role: 'tool' as const, kind: 'tool_result' as const, toolUseId: id, text: 'ok' });
		const { container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 9, reset: true, busy: true, live: null,
			messages: [
				tool(0, 't1', 'ls'), result(1, 't1'),
				tool(2, 't2', 'pwd'), result(3, 't2'),
				{ rev: 4, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'toolu_9', text: 'Bash: rm -rf dist' },
				tool(5, 't3', 'cat a'), result(6, 't3'),
				tool(7, 't4', 'cat b'), result(8, 't4'),
			],
			interaction: { kind: 'approval', id: 'toolu_9', choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }] },
			approvalOperation: { id: 'toolu_9', tool: 'Bash', input: { command: 'rm -rf dist' } },
		}]);
		const list = container.querySelector<HTMLElement>('.paradis-agent-chat-list')!;
		assert.deepStrictEqual([...list.children].filter(child => !child.classList.contains('paradis-agent-chat-notice')).map(child => child.classList.contains('paradis-agent-chat-group')
			? `group:${child.textContent}`
			: `card:${[...child.querySelectorAll('.monaco-button')].map(button => button.textContent).join('/')}`), [
			'group:2×Bash',
			'card:',
			'group:2×Bash',
		]);
		// カードは入力欄の真上（トレイ）にあり、会話の元の位置には 1 行の印だけが残る
		assert.deepStrictEqual({
			mark: list.querySelector('.paradis-agent-chat-waiting-mark')?.textContent,
			tray: [...container.querySelectorAll('.paradis-agent-chat-tray .monaco-button')].map(button => button.textContent),
		}, { mark: '許可を待っています。入力欄の上のカードで答えてください', tray: ['許可', '拒否'] });
	});

	test('with collapseSteps (the default), starts every step closed with a one-line summary, shows running and failed marks, keeps waiting cards open, and hides opened rows with their group', async () => {
		const tool = (rev: number, id: string, name: string, input: object) => ({ rev, role: 'assistant' as const, kind: 'tool_use' as const, tool: name, toolUseId: id, text: JSON.stringify(input) });
		const result = (rev: number, id: string, text: string, isError?: boolean) => ({ rev, role: 'tool' as const, kind: 'tool_result' as const, toolUseId: id, text, isError });
		const messages = [
			{ rev: 0, role: 'user' as const, kind: 'text' as const, text: '直して' },
			{ rev: 1, role: 'assistant' as const, kind: 'thinking' as const, text: 'まず読む' },
			{ rev: 2, role: 'assistant' as const, kind: 'text' as const, text: '見ます' },
			tool(3, 'e1', 'Edit', { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' }), result(4, 'e1', 'ok'),
			{ rev: 5, role: 'assistant' as const, kind: 'text' as const, text: '試します' },
			tool(6, 't1', 'Bash', { command: 'npm test' }), result(7, 't1', 'boom', true),
			tool(8, 't2', 'Bash', { command: 'npm test' }), result(9, 't2', 'ok'),
			{ rev: 10, role: 'assistant' as const, kind: 'tool_use' as const, tool: 'approval_request', toolUseId: 'toolu_9', text: 'Bash: npm run lint' },
			// 許可の確認は、許可を求めているツールの呼び出しと同じ ID で届く
			tool(11, 'toolu_9', 'Bash', { command: 'npm run lint' }),
		];
		// 許可を待っている間（カードは開いたまま、手順は「実行中」にしない）→ 許可した後（lint が実行中）
		const waiting: IParadisAgentChatView = { token: 'pane', agent: 'claude', epoch: 'e', rev: 12, reset: true, busy: true, live: null, messages, interaction: { kind: 'approval', id: 'toolu_9', choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }] }, approvalOperation: { id: 'toolu_9', tool: 'Bash', input: { command: 'npm run lint' } } };
		const { container, configuration, session } = await createView([waiting, waiting, { ...waiting, rev: 13, interaction: null }], undefined, true);
		const list = container.querySelector<HTMLElement>('.paradis-agent-chat-list')!;
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const shape = () => [...list.children].filter(child => !child.classList.contains('paradis-agent-chat-notice')).map(child => {
			if (child.classList.contains('paradis-agent-chat-group')) {
				const row = child.querySelector('.paradis-agent-chat-group-row')!;
				return `group(${row.getAttribute('aria-expanded')}):${row.textContent}`;
			}
			if (child.classList.contains('paradis-agent-chat-grouped')) {
				return `step(${child.querySelector('.paradis-agent-chat-step-row')?.getAttribute('aria-expanded')}):${child.querySelector('.paradis-agent-chat-step-label')?.textContent}`;
			}
			const buttons = [...child.querySelectorAll('.monaco-button')].map(button => button.textContent);
			return buttons.length > 0 ? `card:${buttons.join('/')}` : `text:${child.textContent}`;
		});
		const groupRow = (index: number) => [...list.querySelectorAll<HTMLButtonElement>('.paradis-agent-chat-group-row')][index];
		const closed = shape();
		const diffsWhileClosed = container.querySelectorAll('.paradis-agent-chat-diff').length;
		// 何を変えたかは閉じたまま見出しの下に出す（ファイル名と増えた行・減った行）
		const filesWhileClosed = [...list.querySelectorAll('.paradis-agent-chat-group-file')].map(line => line.textContent?.replace(/\u200E/g, ''));
		await session.refresh();
		await settle();
		const approved = shape().slice(-1);
		// 失敗と再試行のまとまりを開き、失敗した行を開く → 見出しを閉じる → 開き直す
		groupRow(2).click();
		await settle();
		list.querySelector<HTMLButtonElement>('.paradis-agent-chat-step.tool.failed .paradis-agent-chat-step-row')!.click();
		await settle();
		const opened = shape().slice(5);
		groupRow(2).click();
		await settle();
		const closedAgain = shape().slice(5);
		groupRow(2).click();
		await settle();
		const reopened = shape().slice(5);
		// 見出しの「手順をすべて開く」→ すべてのまとまりが開く。もう一度押すとすべて閉じる
		const stepsToggle = container.querySelector<HTMLElement>('.paradis-agent-chat-steps-toggle .action-label')!;
		stepsToggle.click();
		await settle();
		const allOpen = { groups: [...list.querySelectorAll('.paradis-agent-chat-group-row')].map(row => row.getAttribute('aria-expanded')), label: stepsToggle.getAttribute('aria-label') };
		stepsToggle.click();
		await settle();
		const allClosed = [...list.querySelectorAll('.paradis-agent-chat-group-row')].map(row => row.getAttribute('aria-expanded'));
		// 設定をオフにすると今までどおり（1 件だけの手順はそのまま、実行中のツールは見出しの下）
		configuration.setUserConfiguration(PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING, false);
		configuration.onDidChangeConfigurationEmitter.fire({ affectsConfiguration: (key: string) => key === PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING } as never);
		await settle();
		const legacyToggleHidden = (container.querySelector<HTMLElement>('.paradis-agent-chat-steps-toggle')!).style.display === 'none';
		assert.deepStrictEqual({ closed, diffsWhileClosed, filesWhileClosed, approved, opened, closedAgain, reopened, allOpen, allClosed, legacyToggleHidden, legacyDiffs: container.querySelectorAll('.paradis-agent-chat-diff').length, legacyRunning: list.querySelectorAll('.paradis-agent-chat-group-running').length }, {
			closed: [
				'text:直して',
				'group(false):1×考えた内容',
				'text:見ます',
				'group(false):1×Edit',
				'text:試します',
				'group(false):2×Bash失敗 1 件',
				'text:許可を待っています。入力欄の上のカードで答えてください',
				'group(false):1×Bash',
			],
			diffsWhileClosed: 0,
			filesWhileClosed: ['/repo/a.ts+1−1'],
			// 許可した後は、答え終えた許可と前後の手順が 1 つにまとまり、lint で「実行中」
			approved: ['group(false):4×Bash, 許可の確認失敗 1 件実行中'],
			opened: ['group(true):4×Bash, 許可の確認失敗 1 件実行中', 'step(true):Bash', 'step(false):Bash', 'step(null):許可の確認', 'step(false):Bash'],
			// 見出しを閉じると、開いていた行も一緒に隠れる。開き直すと行は開いたまま
			closedAgain: ['group(false):4×Bash, 許可の確認失敗 1 件実行中'],
			reopened: ['group(true):4×Bash, 許可の確認失敗 1 件実行中', 'step(true):Bash', 'step(false):Bash', 'step(null):許可の確認', 'step(false):Bash'],
			allOpen: { groups: ['true', 'true', 'true'], label: '手順をすべて閉じる' },
			allClosed: ['false', 'false', 'false'],
			legacyToggleHidden: true,
			legacyDiffs: 1,
			legacyRunning: 0,
		});
	});

	test('grows the input to fit a multi-line draft restored when the chat comes back into view', async () => {
		const { view, host, container } = await createView([{ token: 'pane', agent: 'claude', epoch: 'e', rev: 0, reset: true, busy: false, live: null, interaction: null, messages: [] }]);
		const input = container.querySelector<HTMLTextAreaElement>('textarea.paradis-agent-chat-input')!;
		host.setDraft('other', '1 行目\n2 行目\n3 行目');
		// ターミナルへ戻って（隠れて）から、下書きのあるペインのチャットを開く
		view.setTarget(undefined, undefined);
		view.setTarget(2, 'other');
		// 隠れたまま測ると scrollHeight が 0 で、高さが 0px（min-height の 1 行）になる
		assert.deepStrictEqual({ value: input.value, fits: parseFloat(input.style.height) > 0 && input.scrollHeight <= input.clientHeight + 1 }, { value: '1 行目\n2 行目\n3 行目', fits: true });
	});

	test('clears the draft of a message that was sent while the user switched to another pane', async () => {
		const { view, host, container } = await createView([{ token: 'pane', agent: 'claude', epoch: 'e', rev: 1, reset: true, busy: false, live: null, interaction: null, messages: [{ rev: 0, role: 'user', kind: 'text', text: 'a' }] }]);
		let release: (() => void) | undefined;
		host.sendGate = new Promise<void>(resolve => release = resolve);
		const input = container.querySelector<HTMLTextAreaElement>('textarea.paradis-agent-chat-input')!;
		input.value = 'run the tests';
		input.dispatchEvent(new InputEvent('input'));
		container.querySelector<HTMLElement>('.paradis-agent-chat-send')!.click();
		// 送っている間に別のペインへ切り替える（入力欄の文は下書きへ移る）
		view.setTarget(2, 'other');
		const draftWhileSending = host.getDraft('pane');
		release?.();
		await new Promise(resolve => setTimeout(resolve, 0));
		view.setTarget(1, 'pane');
		assert.deepStrictEqual({ draftWhileSending, sent: host.sent, draftAfterSend: host.getDraft('pane'), input: input.value }, {
			draftWhileSending: 'run the tests',
			sent: ['run the tests'],
			draftAfterSend: '',
			input: '',
		});
	});

	test('draws an error that stopped the agent (API Error, a failed Codex turn) as its own framed row, apart from the reply bubbles', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 3, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: '直して' },
				{ rev: 1, role: 'assistant', kind: 'text', text: '見ます' },
				{ rev: 2, role: 'assistant', kind: 'text', text: 'API Error: 529 Overloaded', isError: true },
			],
		}]);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		assert.deepStrictEqual({ bubbles: text('.paradis-agent-chat-message.assistant .paradis-agent-chat-markdown'), title: text('.paradis-agent-chat-error-title'), detail: text('.paradis-agent-chat-error-detail') }, {
			bubbles: ['見ます'],
			title: ['エラーで止まりました'],
			detail: ['API Error: 529 Overloaded'],
		});
	});

	test('draws a sub-agent as its own card with what it was asked, its type, its state and the start of its result, and opens the full input and result on click', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 4, reset: true, busy: true, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: '調べて' },
				{ rev: 1, role: 'assistant', kind: 'tool_use', tool: 'Agent', toolUseId: 'a1', text: 'fixtures の作り方を調べる (Explore)', ts: 1_000 },
				{ rev: 2, role: 'tool', kind: 'tool_result', toolUseId: 'a1', text: '`npm run fixtures` で作れます', ts: 43_000 },
				{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Task', toolUseId: 'a2', text: 'もう一つ調べる (general-purpose)' },
			],
		}]);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		const closed = { headers: text('.paradis-agent-chat-subagent-header'), results: text('.paradis-agent-chat-subagent-result code') };
		container.querySelector<HTMLButtonElement>('.paradis-agent-chat-subagent-header')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ closed, opened: text('.paradis-agent-chat-subagent .paradis-agent-chat-step-detail') }, {
			closed: {
				headers: ['サブエージェントExplorefixtures の作り方を調べる完了 · 42秒', 'サブエージェントgeneral-purposeもう一つ調べる実行中'],
				results: ['npm run fixtures'],
			},
			opened: ['fixtures の作り方を調べる (Explore)', '`npm run fixtures` で作れます'],
		});
	});

	test('shows a Codex sub-agent that has only been launched as launched (no type badge, no result), and a stale call without a result as having none', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'codex', epoch: 'e', rev: 5, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'assistant', kind: 'tool_use', tool: 'Agent', toolUseId: 'c0', text: 'old: 古い依頼 (gpt-5.5 high)' },
				{ rev: 1, role: 'user', kind: 'text', text: '調べて' },
				{ rev: 2, role: 'assistant', kind: 'tool_use', tool: 'Agent', toolUseId: 'c1', text: 'reviewer: 差分を見る (gpt-5.5 high)' },
				{ rev: 3, role: 'tool', kind: 'tool_result', toolUseId: 'c1', text: '起動しました: /root/reviewer' },
			],
		}], undefined, false);
		const text = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)].map(element => element.textContent);
		assert.deepStrictEqual({ headers: text('.paradis-agent-chat-subagent-header'), types: text('.paradis-agent-chat-subagent-type'), results: text('.paradis-agent-chat-subagent-result'), grouped: container.querySelectorAll('.paradis-agent-chat-group').length }, {
			headers: ['サブエージェントold: 古い依頼 (gpt-5.5 high)結果なし', 'サブエージェントreviewer: 差分を見る (gpt-5.5 high)起動済み'],
			types: [],
			results: [],
			// 手順を閉じておかない設定でも、サブエージェントはまとまりに入れずカードにする
			grouped: 0,
		});
	});

	test('goes back to the plain replies and the header face when the conversation stops being a Bot\'s', async () => {
		const { container, host } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 1, reset: true, busy: false, live: null, interaction: null,
			messages: [{ rev: 0, role: 'assistant', kind: 'text', text: 'こんにちは' }],
		}]);
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const shape = () => ({ bubbles: container.querySelectorAll('.paradis-agent-chat-bubble').length, replies: container.querySelectorAll('.paradis-agent-chat-reply').length, headerFace: container.querySelector<HTMLElement>('.paradis-agent-chat-header-face')!.style.display });
		host.persona = { renderFace: parent => { parent.appendChild(mainWindow.document.createElement('i')); }, promptLabel: () => undefined };
		host.personaChanged.fire(1);
		await settle();
		const bot = shape();
		host.persona = undefined;
		host.personaChanged.fire(1);
		await settle();
		assert.deepStrictEqual({ bot, plain: shape() }, { bot: { bubbles: 1, replies: 0, headerFace: 'none' }, plain: { bubbles: 0, replies: 1, headerFace: '' } });
	});

	test('lists an OpenCode or Antigravity CLI file change under the closed run with its counts, as for Claude Code', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'opencode', epoch: 'e', rev: 3, reset: true, busy: false, live: null, interaction: null,
			messages: [
				{ rev: 0, role: 'user', kind: 'text', text: '直して' },
				{ rev: 1, role: 'assistant', kind: 'tool_use', tool: 'edit', toolUseId: 'o1', text: JSON.stringify({ filePath: '/repo/a.ts', oldString: 'a', newString: 'b' }) },
				{ rev: 2, role: 'tool', kind: 'tool_result', toolUseId: 'o1', text: 'ok' },
			],
		}]);
		assert.deepStrictEqual([...container.querySelectorAll('.paradis-agent-chat-group-file')].map(line => line.textContent?.replace(/\u200E/g, '')), ['/repo/a.ts+1−1']);
	});

	test('shows why it cannot send only when the user tries to send while the waiting card sits above the input', async () => {
		const { container } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 2, reset: true, busy: true, live: null,
			messages: [{ rev: 0, role: 'user', kind: 'text', text: '消して' }, { rev: 1, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: 'toolu_1', text: 'Bash: rm -rf dist' }],
			interaction: { kind: 'approval', id: 'toolu_1', choices: [{ id: 'yes', label: '許可', tone: 'approve' }] },
		}]);
		const notice = () => [...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-composer-notice.visible')].map(element => element.textContent);
		const before = notice();
		const input = container.querySelector<HTMLTextAreaElement>('textarea.paradis-agent-chat-input')!;
		input.value = 'やっぱりやめて';
		input.dispatchEvent(new InputEvent('input'));
		container.querySelector<HTMLElement>('.paradis-agent-chat-send')!.click();
		const afterClick = notice();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
		assert.deepStrictEqual({ before, afterClick, afterEnter: notice() }, { before: [], afterClick: ['許可の確認に答えてから送ってください'], afterEnter: ['許可の確認に答えてから送ってください'] });
	});

	test('keeps the reason above the input when the waiting question has no card of its own, even with a ledger card in the tray', async () => {
		const ledger = ledgerFixture(paneKey => [ledgerAsk(paneKey, 'q1', { questions: ledgerQuestion('1 問目', [{ id: 'a', label: 'はい' }]) })]);
		const { container, disposables } = await createView([{
			token: 'pane', agent: 'claude', epoch: 'e', rev: 1, reset: true, busy: true, live: null,
			messages: [{ rev: 0, role: 'user', kind: 'text', text: '聞いて' }],
			interaction: { kind: 'question', id: 'g-missing' },
		}], ledger.humanAsk);
		disposables.add(ledger.onDidChange);
		assert.deepStrictEqual([...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-composer-notice.visible')].map(element => element.textContent), ['質問に答えてから送ってください']);
	});

	test('drops the waiting card of the previous conversation when the conversation starts over (same rev, another approval)', async () => {
		const approval = (epoch: string, id: string, command: string): IParadisAgentChatView => ({
			token: 'pane', agent: 'claude', epoch, rev: 2, reset: true, busy: true, live: null,
			messages: [{ rev: 0, role: 'user', kind: 'text', text: 'やって' }, { rev: 1, role: 'assistant', kind: 'tool_use', tool: 'approval_request', toolUseId: id, text: `Bash: ${command}` }],
			interaction: { kind: 'approval', id, choices: [{ id: 'yes', label: '許可', tone: 'approve' }] },
			approvalOperation: { id, tool: 'Bash', input: { command } },
		});
		const { container, session } = await createView([approval('e1', 'toolu_1', 'ls'), approval('e1', 'toolu_1', 'ls'), approval('e2', 'toolu_2', 'pwd')]);
		const detail = () => [...container.querySelectorAll<HTMLElement>('.paradis-agent-chat-tray .paradis-agent-chat-card-detail')].map(element => element.textContent);
		const before = detail();
		await session.refresh();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ before, after: detail() }, { before: ['ls'], after: ['pwd'] });
	});

	test('keeps the first message in the input with the reason when the agent never got ready to take it (a choice screen such as the trust prompt)', async () => {
		const { host, container } = await createView([]);
		host.guide = { notice: '起こしています…', sendable: true };
		host.guideChanged.fire(1);
		await new Promise(resolve => setTimeout(resolve, 0));
		host.sendError = 'ターミナルで操作が要ります。初回設定や確認の画面で止まっていないか確かめてください';
		const input = container.querySelector<HTMLTextAreaElement>('textarea.paradis-agent-chat-input')!;
		input.value = '見回りの結果を教えて';
		input.dispatchEvent(new InputEvent('input'));
		container.querySelector<HTMLElement>('.paradis-agent-chat-send')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ input: input.value, notice: container.querySelector('.paradis-agent-chat-composer-notice.visible')?.textContent }, {
			input: '見回りの結果を教えて',
			notice: 'ターミナルで操作が要ります。初回設定や確認の画面で止まっていないか確かめてください',
		});
	});
});
