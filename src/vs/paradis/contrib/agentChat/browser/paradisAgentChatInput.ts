/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// デスクトップのチャット表示から、ターミナルの TUI へ文・回答を入れる。
//
// モバイルと違い、利用者はその場でターミナルを見られる。そのため「確かめられないなら送らない」に倒す:
//  - 文は、エージェントが前面で動いていて、回答待ちの画面が出ていないと確かめてから送る
//  - 質問・許可の回答は、画面に目印（選択肢のラベル・許可の確認の文言）が出たのを確かめてから打鍵する

import { localize } from '../../../../nls.js';
import { paradisAgentApprovalKeySequence, paradisAgentQuestionKeySequence, ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';
import { IParadisAgentApprovalOption, paradisApprovalOptionLabelsMatch, paradisApprovalScreenPiece, paradisClaudeApprovalAllowKey, paradisCodexApprovalFormShown, paradisParseApprovalOptionChoice, paradisParseApprovalOptions } from '../../mobileRelay/common/paradisAgentApprovalOptions.js';
import { paradisSendAgentMessageToTui } from '../../mobileRelay/common/paradisAgentMessageSender.js';
import { paradisBuildPresetInsertText } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { IParadisAgentChatSource, IParadisAgentInteraction, paradisAgentQuestionHasPreview, paradisIsCodexDaemonApprovalInteraction } from '../common/paradisAgentChat.js';
import { IParadisAgentApprovalOperation, paradisApprovalContent } from '../common/paradisAgentApprovalOperation.js';
import { paradisClaudeCommandPromptShows } from '../common/paradisClaudeCommandPrompt.js';
import { paradisQuestionReadyMarker } from '../common/paradisAgentQuestionMarker.js';
import { paradisPendingCodexQuestion } from '../common/paradisAgentChatTimeline.js';
import type { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisAntigravitySendBlock, paradisAntigravitySendBlock } from '../common/paradisAgentChatActionSupport.js';
import { IParadisAgentDescriptor, PARADIS_AGENT_DESCRIPTORS, ParadisAgentKind, paradisAgentDescriptor } from '../common/paradisAgentDescriptor.js';
import { ParadisAgentChatSession } from './paradisAgentChatSession.js';
import { paradisPermissionPromptParts, paradisPromptRegionShows, paradisScreenHoldsMessage, paradisScreenShowsClaudeDraftHold, paradisScreenShowsMarker, paradisScreenShowsPermissionPrompt, paradisScreenShowsQuestionPrompt, paradisSendAgentInteractionKeys } from './paradisAgentTuiInput.js';
import { paradisAgentChoiceMenu } from '../../agentIde/common/paradisAgentChoiceMenu.js';
import { PARADIS_ANTIGRAVITY_ALLOW_KEY, PARADIS_ANTIGRAVITY_DENY_KEY, paradisAntigravityApprovalPiece, paradisAntigravityPermissionPromptShows, paradisAntigravityQuestionKeyPlan, paradisAntigravityQuestionScreenShows } from '../../mobileRelay/common/paradisAntigravityAnswerKeys.js';
import type { IParadisAgentChatState } from '../common/paradisAgentChatState.js';
import { IParadisCodexPlanMenuOption, paradisCodexPendingQuestion, paradisCodexPlanMenuShows, paradisCodexQuestionKeyPlan, paradisCodexQuestionScreenShows } from '../common/paradisCodexChoiceKeys.js';

/** 入力先のターミナル（ITerminalInstance から要るところだけ。テストで差し替える）。 */
export interface IParadisAgentChatTerminal {
	sendText(text: string, shouldExecute: boolean, bracketedPasteMode?: boolean): Promise<void>;
	/** 見えている範囲の画面の文字。 */
	readScreen(): string;
	/**
	 * 前面で動いているもの。'shell' = 前面がシェル（エージェントは終わった）、'agent' = シェル以外のプロセスが
	 * 前面にいる（別名・ラッパーで起動したエージェントも含む）、'unknown' = 分からない。
	 */
	foreground(): 'agent' | 'shell' | 'unknown';
	/** TUI が貼り付けモード（bracketed paste）を有効にしている。 */
	bracketedPasteMode(): boolean;
	/** ペインの状態（hook と OSC 7501 から決めたもの）。無ければ見ない。Antigravity CLI の許可待ちはこれでしか分からない。 */
	agentStatus?(): ParadisAgentStatus | undefined;
}

/** その種類の記述。種類が分からない会話は Claude Code と同じに扱う（キーで渡す）。 */
function descriptorOf(agent: ParadisAgentKind | undefined): IParadisAgentDescriptor {
	return paradisAgentDescriptor(agent) ?? PARADIS_AGENT_DESCRIPTORS.claude;
}

/** {@link paradisAntigravitySendBlock} の理由を、チャット欄に出す文にする。 */
function paradisAntigravitySendBlockReason(block: ParadisAntigravitySendBlock): string {
	switch (block) {
		case 'not-running': return localize('paradisAgentChat.errorAntigravityNotRunning', "ターミナルで Antigravity CLI が動いていることを確かめられませんでした。ターミナルで確かめてください");
		case 'working': return localize('paradisAgentChat.errorAntigravityWorking', "Antigravity CLI が作業中です。終わってから送ってください");
		case 'permission': return localize('paradisAgentChat.errorAntigravityPermission', "Antigravity CLI が許可の確認を待っています。ターミナルで答えてから送ってください");
		case 'question': return localize('paradisAgentChat.errorAntigravityQuestion', "Antigravity CLI が質問の回答を待っています。ターミナルで答えてから送ってください");
		case 'multiline': return localize('paradisAgentChat.errorAntigravityMultiline', "いまは複数行の文を送れません。1行にして送ってください");
	}
}

export interface IParadisAgentChatInputDependencies {
	readonly source: IParadisAgentChatSource;
	/** タブが閉じた・ペインが別の会話に替わったなら undefined。呼ぶたびに今のものを返す。 */
	terminal(instanceId: number, token: string): IParadisAgentChatTerminal | undefined;
	session(token: string): ParadisAgentChatSession;
}

/** 打ち終えた Codex の質問へ打ち直させない間（会話の記録に結果が届けば、その前に質問は待ちから外れる）。 */
const CODEX_ANSWER_SETTLE_MS = 60_000;
/** Codex の質問の 2 問目以降で、前の数字で次の問いが描かれるのを待つ上限。 */
const CODEX_NEXT_SCREEN_WAIT_MS = 2_000;

/** 質問・承認の打鍵の間隔（モバイルと同じ）。 */
const DEFAULT_KEY_DELAY = 300;

export class ParadisAgentChatInput {

	/** この画面から答え終えた承認（`token\0id`）。中継が消すまでの間も文を送れるようにする（画面の確認つき）。 */
	private readonly answeredApprovals = new Set<string>();

	constructor(
		private readonly dependencies: IParadisAgentChatInputDependencies,
		private readonly keyDelay = DEFAULT_KEY_DELAY,
		/** 画面に目印が出るのを待つ上限（テストで短くする）。 */
		private readonly readyTimeout?: number,
	) { }

	/** ペインが閉じたときに、そのペインの記録を捨てる。 */
	forget(token: string): void {
		for (const key of [...this.answeredApprovals]) {
			if (key.startsWith(`${token}\0`)) {
				this.answeredApprovals.delete(key);
			}
		}
	}

	/**
	 * 今この interaction を無視して文を送ってよいか。質問は PostToolUse ですぐ消えるので対象にしない
	 * （先頭の打鍵が取りこぼされて質問が残っているときに、送った文の Enter が選択肢を確定するため）。
	 */
	private interactionAllowsMessage(token: string, interaction: IParadisAgentInteraction | null): boolean {
		return interaction === null || (interaction.kind === 'approval' && this.answeredApprovals.has(`${token}\0${interaction.id}`));
	}

	/** 送る前の確認。送れないならその理由を返す。 */
	private async messageBlockReason(instanceId: number, token: string, terminal: IParadisAgentChatTerminal, text: string): Promise<string | undefined> {
		if (this.dependencies.terminal(instanceId, token) !== terminal) {
			return localize('paradisAgentChat.errorTerminalChanged', "送り先のターミナルが変わりました");
		}
		const session = this.dependencies.session(token);
		await session.refresh();
		const state = session.state;
		if (state === undefined) {
			return localize('paradisAgentChat.errorNoSession', "エージェントの会話が見つかりません");
		}
		// 取り直したら、キーで送らない種類（OpenCode）だった。入力欄へは打鍵しない（会話への送信は API の経路だけ）
		if (!descriptorOf(state.agent).send.includes('keys')) {
			return localize('paradisAgentChat.errorOpenCodeNotReady', "OpenCode の会話が変わったか、回答を待っています");
		}
		// Antigravity CLI のキーの働きは実機で測っていないので、入力欄で待っていると確かめられるときだけ打つ
		if (state.agent === 'antigravity') {
			const block = paradisAntigravitySendBlock({
				agyInForeground: !state.agentExited && terminal.foreground() === 'agent',
				status: terminal.agentStatus?.(),
				pendingInteraction: state.interaction !== null,
				multiline: text.includes('\n'),
				bracketedPaste: terminal.bracketedPasteMode(),
			});
			if (block !== undefined) {
				return paradisAntigravitySendBlockReason(block);
			}
		}
		// 終わったエージェントへ送ると、文がシェルでコマンドとして実行される。
		const foreground = terminal.foreground();
		if (state.agentExited || foreground === 'shell') {
			return localize('paradisAgentChat.errorNotRunning', "エージェントが前面で動いていません。ターミナルで確かめてください");
		}
		if (!this.interactionAllowsMessage(token, state.interaction)) {
			return localize('paradisAgentChat.errorInteraction', "エージェントが回答を待っています。先に質問・許可の確認に答えてください");
		}
		if (state.agent === 'codex' && paradisPendingCodexQuestion(state.messages) !== undefined) {
			return localize('paradisAgentChat.errorCodexQuestion', "Codex が質問しています。ターミナルで答えてください");
		}
		// PC の Claude Code で /model などの画面が開いていると、貼った文と Enter が画面の操作になる。mod に聞けるときだけ確かめる
		if (state.agent === 'claude' && await this.dependencies.source.isAgentChatDialogOpen?.(token).catch(() => undefined) === true) {
			return localize('paradisAgentChat.errorPanel', "ターミナルで画面が開いています。閉じてから送ってください");
		}
		// Codex の選択画面（「Implement this plan?」など）は Enter で既定の選択肢（実装に進む・今すぐ更新する）を選ぶ。
		// hook も会話の記録も知らせないので、画面で見て打たない
		if (state.agent === 'codex' && paradisAgentChoiceMenu(terminal.readScreen()) !== undefined) {
			return localize('paradisAgentChat.errorChoiceMenu', "ターミナルに選択の画面が出ています。ターミナルで選んでから送ってください");
		}
		// 入力欄の書きかけのために Claude Code が質問・許可を止めている。貼ると書きかけにつながって送られる
		if (state.agent !== 'codex' && paradisScreenShowsClaudeDraftHold(terminal.readScreen())) {
			return paradisDraftHoldMessage();
		}
		// hook が届かない構成・中継が見落とした確認画面にも Enter を送らない。
		if (paradisScreenHoldsMessage(terminal.readScreen(), state.agent)) {
			return localize('paradisAgentChat.errorPromptOnScreen', "ターミナルに確認の画面が出ています。ターミナルで答えてから送ってください");
		}
		if (text.includes('\n') && !terminal.bracketedPasteMode()) {
			// 貼り付けモードでないと、改行ごとに Enter として届き1行ずつ送信される。
			return localize('paradisAgentChat.errorMultiline', "いまは複数行の文を送れません。1行にして送ってください");
		}
		return undefined;
	}

	async sendMessage(instanceId: number, token: string, rawText: string): Promise<string | undefined> {
		const terminal = this.dependencies.terminal(instanceId, token);
		if (terminal === undefined) {
			return localize('paradisAgentChat.errorNoTerminal', "送り先のターミナルが見つかりません");
		}
		// 制御文字を落とす（ESC が残ると貼り付けの終わりを偽造でき、残りが打鍵として解釈される）。
		// 改行は貼り付けモードで送るので残す（上の確認で、貼り付けモードでなければ送らない）。
		const text = paradisBuildPresetInsertText(rawText, true);
		if (text === undefined) {
			return localize('paradisAgentChat.errorEmpty', "送る文がありません");
		}
		const session = this.dependencies.session(token);
		// OpenCode（または種類がまだ分からない会話）だけは送る前に写しを取り直し、会話の ID が今のものか確かめる。
		// Claude Code・Codex は今までどおり、下の確認の中で 1 回だけ取り直す
		if (session.state === undefined || descriptorOf(session.state.agent).send.includes('api')) {
			await session.refresh();
		}
		const state = session.state;
		if (state !== undefined && descriptorOf(state.agent).send.includes('api')) {
			if (this.dependencies.terminal(instanceId, token) !== terminal || state.agentExited || !state.sessionId || state.interaction !== null) {
				return localize('paradisAgentChat.errorOpenCodeNotReady', "OpenCode の会話が変わったか、回答を待っています");
			}
			const sent = await this.dependencies.source.sendOpenCodeAgentMessage?.(token, state.sessionId, text).catch(() => false);
			if (sent === 'unconfirmed') {
				return localize('paradisAgentChat.errorOpenCodeUnconfirmed', "OpenCode が結果を返しませんでした。届いたかを PC のターミナルで確かめてください（もう一度送ると二重になることがあります）");
			}
			return sent ? undefined : localize('paradisAgentChat.errorOpenCodeSend', "OpenCode へ送れませんでした。接続を確かめてください");
		}
		const reason = await this.messageBlockReason(instanceId, token, terminal, text);
		if (reason !== undefined) {
			return reason;
		}
		let lateReason: string | undefined;
		try {
			const outcome = await paradisSendAgentMessageToTui(
				text,
				(value, execute, bracketedPasteMode) => terminal.sendText(value, execute ?? false, bracketedPasteMode),
				async () => {
					lateReason = await this.messageBlockReason(instanceId, token, terminal, text);
					return lateReason === undefined;
				},
			);
			if (!outcome.executed) {
				return outcome.consumed
					? localize('paradisAgentChat.errorPastedNotSent', "貼り付けた後に状態が変わったため、Enter を送りませんでした（{0}）", lateReason ?? '')
					: lateReason ?? localize('paradisAgentChat.errorChanged', "送る前にターミナルの状態が変わりました");
			}
		} catch {
			return localize('paradisAgentChat.errorSend', "ターミナルへ送れませんでした");
		}
		return undefined;
	}

	/**
	 * Claude Code の mod が待っている質問へ値で答える。claim を取ってから渡し、渡せたら送った扱いで返す。mod が待っていない・
	 * 渡せない回答なら 'none'（claim は送っていない扱いで返し、呼び出し側はキーの経路へ）。答えられたら undefined、断るなら理由。
	 */
	private async answerQuestionViaMod(token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined | 'none'> {
		const source = this.dependencies.source;
		if (source.answerAgentChatQuestionViaMod === undefined) {
			return 'none';
		}
		if (!(await source.claimAgentChatInteraction(token, 'question', group).catch(() => false))) {
			return localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください");
		}
		const result = await source.answerAgentChatQuestionViaMod(token, group, answers).catch(() => 'none' as const);
		void source.releaseAgentChatInteraction(token, 'question', group, result === 'answered').catch(() => undefined);
		void this.dependencies.session(token).refresh();
		return result === 'answered' ? undefined
			: result === 'locked' ? localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください")
				: 'none';
	}

	/**
	 * 指示を添えて拒否する（mod が待っている Claude Code の承認だけ）。渡せなければ、指示を落として Esc で拒否せずに断る
	 * （指示を書いた人には伝わったように見えてしまうため。モバイルと同じ）。
	 */
	private async denyApprovalWithMessage(token: string, interactionId: string, choiceId: string, denyMessage: string): Promise<string | undefined> {
		const state = this.dependencies.session(token).state;
		const interaction = state?.interaction;
		const cannot = localize('paradisAgentChat.errorDenyMessage', "指示を添えて拒否できませんでした。拒否だけを送るか、ターミナルで答えてください");
		if (choiceId !== 'no' || denyMessage.trim().length === 0 || state?.agent !== 'claude' || interaction?.kind !== 'approval' || interaction.id !== interactionId || interaction.answerVia !== 'mod') {
			return cannot;
		}
		const source = this.dependencies.source;
		if (!(await source.claimAgentChatInteraction(token, 'approval', interactionId).catch(() => false))) {
			return localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください");
		}
		const answered = await source.answerAgentChatApproval(token, interactionId, 'no', denyMessage).catch(() => false);
		void source.releaseAgentChatInteraction(token, 'approval', interactionId, answered).catch(() => undefined);
		void this.dependencies.session(token).refresh();
		if (answered) {
			this.answeredApprovals.add(`${token}\0${interactionId}`);
		}
		return answered ? undefined : cannot;
	}

	/** 待っている interaction がまだ同じか（中継から取り直して確かめる）。 */
	private async interactionStillPending(token: string, kind: 'question' | 'approval', id: string): Promise<boolean> {
		const session = this.dependencies.session(token);
		await session.refresh();
		const interaction = session.state?.interaction;
		return interaction?.kind === kind && interaction.id === id;
	}

	async answerQuestions(instanceId: number, token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined> {
		const terminal = this.dependencies.terminal(instanceId, token);
		if (terminal === undefined) {
			return localize('paradisAgentChat.errorNoTerminal', "送り先のターミナルが見つかりません");
		}
		if (!(await this.interactionStillPending(token, 'question', group))) {
			return localize('paradisAgentChat.errorQuestionGone', "この質問はもう回答を待っていません");
		}
		const questions = this.dependencies.session(token).state?.pendingQuestions ?? [];
		// 選択肢の数が変わっていないか（中継がモバイルの回答に対して行う確認と同じ）。
		const matches = questions.length === answers.length && answers.every((answer, index) => {
			const question = questions[index];
			const optionCount = question?.options?.length ?? 0;
			if (answer.kind === 'option') {
				return question?.multiSelect !== true && answer.index < optionCount;
			}
			if (answer.kind === 'multi') {
				return question?.multiSelect === true && answer.indices.every(value => value < optionCount);
			}
			return answer.optionCount === optionCount;
		});
		if (!matches) {
			return localize('paradisAgentChat.errorQuestionChanged', "質問の選択肢が変わりました。もう一度選んでください");
		}
		const state = this.dependencies.session(token).state;
		const interaction = state?.interaction;
		if (descriptorOf(state?.agent).answerQuestion.length === 0) {
			return localize('paradisAgentChat.errorAntigravityAnswerNotReady', "Antigravity CLI の質問・確認にはまだチャット欄から答えられません。ターミナルで答えてください");
		}
		// Antigravity CLI の質問は、モバイルと同じ測ったキー（数字・複数選択の Enter）を、画面がその問いだと確かめてから打つ
		// （paradisAntigravityAnswerKeys.ts）。自由入力は渡せない（キーを測っていない）
		if (state?.agent === 'antigravity') {
			const plan = paradisAntigravityQuestionKeyPlan(
				questions.map(question => ({ text: question.text, optionCount: question.options?.length ?? 0, multiSelect: question.multiSelect === true })),
				answers.map(answer => answer.kind === 'option' ? { kind: 'option' as const, index: answer.index } : answer.kind === 'multi' ? { kind: 'multi' as const, indices: answer.indices } : { kind: 'text' as const }));
			if (plan === undefined) {
				return localize('paradisAgentChat.errorAntigravityQuestionKeys', "この回答はここからは送れません。自分で書く答えは、ターミナルで答えてください");
			}
			return this.sendInteractionKeys(instanceId, token, terminal, 'question', group, plan.parts,
				screen => paradisAntigravityQuestionScreenShows(screen, plan.screens[0]),
				(screen, keysSent) => keysSent < plan.screens.length && paradisAntigravityQuestionScreenShows(screen, plan.screens[keysSent]) ? 'continue' : 'stop');
		}
		if (state !== undefined && descriptorOf(state.agent).answerQuestion.includes('api')) {
			if (!state.sessionId || this.dependencies.terminal(instanceId, token) !== terminal) {
				return localize('paradisAgentChat.errorQuestionGone', "この質問はもう回答を待っていません");
			}
			const answered = await this.dependencies.source.answerOpenCodeAgentQuestions?.(token, state.sessionId, group, answers).catch(() => false);
			void this.dependencies.session(token).refresh();
			if (answered === 'unconfirmed') {
				return localize('paradisAgentChat.errorOpenCodeAnswerUnconfirmed', "OpenCode が結果を返しませんでした。回答が届いたかを PC のターミナルで確かめてください");
			}
			return answered ? undefined : localize('paradisAgentChat.errorOpenCodeAnswer', "OpenCode へ回答を送れませんでした。接続を確かめてください");
		}
		// Claude Code の mod が質問を待っていれば、キーを打たずに値で答える（モバイルと同じ。待っていなければキーの経路）
		if (state?.agent === 'claude' && interaction?.kind === 'question' && interaction.answerVia !== 'keys') {
			const viaMod = await this.answerQuestionViaMod(token, group, answers);
			if (viaMod !== 'none') {
				return viaMod;
			}
		}
		// 選択肢が画面に出ていると確かめられない質問（選択肢が欠けて届いた・偽の hook 等）には打鍵しない。
		const marker = paradisQuestionReadyMarker(questions[0]);
		if (marker === undefined) {
			return localize('paradisAgentChat.errorNoMarker', "この質問はここからは答えられません。ターミナルで答えてください");
		}
		const parts = paradisAgentQuestionKeySequence(questions.map(question => ({ optionCount: question.options?.length ?? 0, multiSelect: question.multiSelect === true, hasPreview: paradisAgentQuestionHasPreview(question) })), answers);
		// preview のある質問には「その他」の行が無く、自由入力はキーで渡せない（キー列が空になる）。打鍵せずに断る。
		if (parts.length === 0) {
			return localize('paradisAgentChat.errorQuestionNoKeys', "この回答はここからは送れません。ターミナルで答えてください");
		}
		// 目印は選択肢のラベルだけだと弱い（`Yes` などは許可の確認の `1. Yes` にも一致する）。質問の操作説明と
		// 質問文の一片が見えていて、許可の確認が出ていないことも条件にする。
		const questionPiece = paradisQuestionTextPiece(questions[0]?.text ?? '');
		const ready = (screen: string) => paradisScreenShowsQuestionPrompt(screen) && !paradisScreenShowsPermissionPrompt(screen)
			&& paradisScreenShowsMarker(screen, marker) && (questionPiece === undefined || paradisScreenShowsMarker(screen, questionPiece));
		// 2打鍵目以降も、許可の確認が出てきたら止める（数字や Enter がそれを確定しないように）。
		return this.sendInteractionKeys(instanceId, token, terminal, 'question', group, parts, ready,
			screen => paradisScreenShowsPermissionPrompt(screen) ? 'stop' : 'continue');
	}

	/**
	 * 許可の確認に答える。`choiceId` は `yes` / `no`、または画面の番号の選択肢 `opt:<n>`（そのときは、選んだときに見せた
	 * 文言 `expectOptionLabel` が要る。送る直前に、画面のその番号が同じ文言のままかを確かめる）。
	 * `denyMessage` は拒否に添える指示で、Claude Code の mod が待っている承認だけに渡せる（キーの経路には落とさない）。
	 */
	async answerApproval(instanceId: number, token: string, interactionId: string, choiceId: string, expectOptionLabel?: string, denyMessage?: string): Promise<string | undefined> {
		const terminal = this.dependencies.terminal(instanceId, token);
		if (terminal === undefined) {
			return localize('paradisAgentChat.errorNoTerminal', "送り先のターミナルが見つかりません");
		}
		if (!(await this.interactionStillPending(token, 'approval', interactionId))) {
			return localize('paradisAgentChat.errorApprovalGone', "この確認はもう回答を待っていません");
		}
		if (denyMessage !== undefined) {
			return this.denyApprovalWithMessage(token, interactionId, choiceId, denyMessage);
		}
		const openCode = this.dependencies.session(token).state;
		if (openCode !== undefined && descriptorOf(openCode.agent).answerApproval.includes('api')) {
			if (!openCode.sessionId || this.dependencies.terminal(instanceId, token) !== terminal) {
				return localize('paradisAgentChat.errorApprovalGone', "この確認はもう回答を待っていません");
			}
			const answered = await this.dependencies.source.answerOpenCodeAgentApproval?.(token, openCode.sessionId, interactionId, choiceId).catch(() => false);
			void this.dependencies.session(token).refresh();
			if (answered === 'unconfirmed') {
				return localize('paradisAgentChat.errorOpenCodeAnswerUnconfirmed', "OpenCode が結果を返しませんでした。回答が届いたかを PC のターミナルで確かめてください");
			}
			return answered ? undefined : localize('paradisAgentChat.errorOpenCodeAnswer', "OpenCode へ回答を送れませんでした。接続を確かめてください");
		}
		if (openCode !== undefined && descriptorOf(openCode.agent).answerApproval.includes('hook')) {
			// Antigravity CLI の「許可」は、hook の allow では agy の許可の画面が消えない（paradisAntigravityAnswerKeys.ts）。
			// モバイルと同じく、hook を答えずに終わらせ、出てきた許可の画面がこの許可だと確かめてから測ったキーを打つ
			const interaction = openCode.interaction;
			const piece = choiceId === 'yes' && interaction?.kind === 'approval' && interaction.id === interactionId ? paradisAntigravityApprovalPiece(interaction.request) : undefined;
			const source = this.dependencies.source;
			if (piece !== undefined && source.releaseAgentChatAntigravityApproval !== undefined) {
				const shows = (screen: string) => paradisAntigravityPermissionPromptShows(screen, piece);
				const error = await this.sendInteractionKeys(instanceId, token, terminal, 'approval', interactionId, [PARADIS_ANTIGRAVITY_ALLOW_KEY], shows,
					screen => shows(screen) ? 'continue' : 'stop',
					// 打つ直前の画面で確かめ直す（回答待ちの確かめの往復の間に、端末で答えられて画面が変わることがある）
					screen => shows(screen) ? [PARADIS_ANTIGRAVITY_ALLOW_KEY] : [],
					// claim を取ってから hook を手放す（手放した後に agy が許可の画面を描く。ready はその後で待つ）
					async () => await source.releaseAgentChatAntigravityApproval?.(token, interactionId).catch(() => false) === true);
				if (error === undefined) {
					this.answeredApprovals.add(`${token}\0${interactionId}`);
				}
				return error;
			}
			// 拒否は hook の deny が効く（画面は出ず、ターンは続く）。一片が取れない許可は、画面を確かめられないので hook の allow で返す
			const answered = (choiceId === 'yes' || choiceId === 'no') && await this.dependencies.source.answerAgentChatApproval(token, interactionId, choiceId).catch(() => false);
			void this.dependencies.session(token).refresh();
			// 画面で見つけた許可のカード（hook が待っていない）の拒否は、agy の許可の画面へ Esc を打つ（拒否するとターンも止まる）
			const denyPiece = !answered && choiceId === 'no' && interaction?.kind === 'approval' && interaction.id === interactionId && interaction.expired !== true
				&& await this.dependencies.source.isAgentChatAntigravityScreenCard?.(token, interactionId).catch(() => false) === true
				? paradisAntigravityApprovalPiece(interaction.request) : undefined;
			if (denyPiece !== undefined) {
				const shows = (screen: string) => paradisAntigravityPermissionPromptShows(screen, denyPiece);
				const error = await this.sendInteractionKeys(instanceId, token, terminal, 'approval', interactionId, [PARADIS_ANTIGRAVITY_DENY_KEY], shows,
					screen => shows(screen) ? 'continue' : 'stop',
					screen => shows(screen) ? [PARADIS_ANTIGRAVITY_DENY_KEY] : []);
				if (error === undefined) {
					this.answeredApprovals.add(`${token}\0${interactionId}`);
				}
				return error;
			}
			return answered ? undefined : localize('paradisAgentChat.errorAntigravityApprovalOnTerminal', "この確認にはここから答えられなくなりました。ターミナルで答えてください");
		}
		if (paradisIsCodexDaemonApprovalInteraction(interactionId) || choiceId === 'always') {
			// Codex の app-server 経由の承認と、Claude Code の mod が待つ承認の「以後は確認しない」は、キーではなく
			// 構造化された回答で返す（モバイルと同じ経路）。
			const answered = await this.dependencies.source.answerAgentChatApproval(token, interactionId, choiceId).catch(() => false);
			void this.dependencies.session(token).refresh();
			return answered ? undefined : choiceId === 'always'
				? localize('paradisAgentChat.errorApprovalSendMod', "Claude Code へ回答を送れませんでした。ターミナルで答えてください")
				: localize('paradisAgentChat.errorApprovalSend', "Codex へ回答を送れませんでした。ターミナルで答えてください");
		}
		const optionNumber = paradisParseApprovalOptionChoice(choiceId);
		if (choiceId !== 'yes' && choiceId !== 'no' && (optionNumber === undefined || expectOptionLabel === undefined)) {
			return localize('paradisAgentChat.errorApprovalChoice', "この選択肢はここからは選べません。ターミナルで答えてください");
		}
		const state = this.dependencies.session(token).state;
		const agent = state?.agent ?? 'claude';
		if (agent === 'opencode') { return localize('paradisAgentChat.errorTerminalChanged', "送り先のターミナルが変わりました"); }
		if (agent === 'antigravity') { return localize('paradisAgentChat.errorAntigravityAnswerNotReady', "Antigravity CLI の質問・確認にはまだチャット欄から答えられません。ターミナルで答えてください"); }
		const interaction = state?.interaction;
		// 許可の確認の画面が出ていて、しかもそれがこのカードの承認だと確かめてから打鍵する（出ていなければ
		// `1`+Enter が入力欄へ流れ、エージェントへの発言として送られる。別の承認なら、見ていないものを確定する）。
		const detailPiece = paradisApprovalScreenPiece(interaction?.kind === 'approval' ? interaction.detail : undefined, agent);
		// Claude Code のコマンドは、先頭が同じ別のコマンド・説明が同じ別のコマンドと取り違えないよう、全文と説明で照らす
		const claudeCommand = agent === 'claude' && interaction?.kind === 'approval' ? claudeApprovalCommand(interaction, state?.approvalOperation) : undefined;
		const ownPrompt = (screen: string) => claudeCommand !== undefined
			? paradisClaudeCommandPromptShows(screen, claudeCommand.command, claudeCommand.description)
			: detailPiece === undefined || paradisPromptRegionShows(screen, detailPiece);
		// 番号の選択肢で答えるときは、その番号が選んだときと同じ文言で画面に出ていることも確かめる
		const optionShown = (screen: string) => optionNumber === undefined || expectOptionLabel === undefined
			|| paradisApprovalOptionAt(screen, optionNumber, expectOptionLabel);
		// Claude Code の「はい」の番号は、画面の選択肢から決める（1 番が auto mode に入る行・自由入力の行のことがある）。
		// 許可にあたる `Yes` の行を読めるまで待ち、読めなければ打たない
		const claudeAllow = agent === 'claude' && choiceId === 'yes';
		const allowShown = (screen: string) => !claudeAllow || paradisClaudeApprovalAllowKey(paradisPermissionPromptParts(screen)?.options ?? '') !== undefined;
		const ready = (screen: string) => paradisScreenShowsPermissionPrompt(screen) && ownPrompt(screen) && optionShown(screen) && allowShown(screen);
		// 各キーの前にも確かめる。`1` で確定して確認が消えたら、残りの Enter は送らずに終える（次に出た画面を
		// 確定したり、入力欄の書きかけを送信したりしないように）。
		// Claude は `1` だけで確定する（Enter は送らない。後から届いた Enter が次の許可を確定するため）。
		// Codex の拒否のキー・MCP のツールの許可のフォームのキーは、画面の選択肢の表記から選ぶ（版・画面で違う）。
		// 最初の打鍵の直前に、確かめた画面でもう一度決める（待っている間に画面が変わることがある）。
		// Claude Code の「はい」は、許可の確認の見出しより後の行だけから読む（上に残った本文の番号付きの箇条書きを拾わない）
		const keysFor = (screen: string) => paradisAgentApprovalKeySequence(agent, choiceId as 'yes' | 'no' | `opt:${number}`, { screen: claudeAllow ? paradisPermissionPromptParts(screen)?.options ?? '' : screen, confirmWithEnter: false });
		// 確認がまだ描かれていないときは仮の 1 打鍵を置き、描かれるのを待つ（最初の打鍵の直前に keysFor で決め直し、読めなければ送らない）
		const initialKeys = keysFor(terminal.readScreen());
		const error = await this.sendInteractionKeys(instanceId, token, terminal, 'approval', interactionId, claudeAllow && initialKeys.length === 0 ? ['1'] : initialKeys, ready,
			(screen, keysSent) => ready(screen) ? 'continue' : keysSent > 0 ? 'done' : 'stop', keysFor);
		if (error === undefined) {
			this.answeredApprovals.add(`${token}\0${interactionId}`);
		}
		return error;
	}

	/** Codex の質問・「Implement this plan?」へ打鍵中のペイン（中継の claim の外の画面なので、この画面の中だけで重ねない）。 */
	private readonly codexChoiceInFlight = new Set<string>();
	/**
	 * 打ち終えた Codex の質問（`token\0callId` → 打ち終えた時刻）。会話の記録に結果が届くまで質問は待っているように見えるので、
	 * その間に同じ質問へ打ち直さない。
	 */
	private readonly codexAnsweredCalls = new Map<string, number>();

	/**
	 * Codex の TUI の質問（`request_user_input`）に、問いごとに選んだ選択肢（0 起点）で答える。数字だけを打ち、Enter は送らない
	 * （paradisCodexChoiceKeys.ts）。答えを待っている呼び出しが会話にあって、画面がその問い・その選択肢だと確かめられたときだけ打つ。
	 */
	async answerCodexQuestion(instanceId: number, token: string, callId: string, choices: readonly number[]): Promise<string | undefined> {
		const pending = async () => {
			const state = await this.codexChoiceState(instanceId, token);
			return state !== undefined ? paradisCodexPendingQuestion(paradisPendingCodexQuestion(state.messages)) : undefined;
		};
		const answeredKey = `${token}\0${callId}`;
		const answeredAt = this.codexAnsweredCalls.get(answeredKey);
		if (answeredAt !== undefined && Date.now() - answeredAt < CODEX_ANSWER_SETTLE_MS) {
			return localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください");
		}
		const question = await pending().catch(() => undefined);
		if (question === undefined || question.callId !== callId) {
			return localize('paradisAgentChat.errorCodexQuestionGone', "この質問はもう回答を待っていないか、ここからは答えられません。ターミナルで確かめてください");
		}
		const plan = paradisCodexQuestionKeyPlan(question, choices);
		if (plan === undefined) {
			return localize('paradisAgentChat.errorQuestionChanged', "質問の選択肢が変わりました。もう一度選んでください");
		}
		const error = await this.sendCodexChoiceKeys(instanceId, token, plan.parts,
			(screen, index) => paradisCodexQuestionScreenShows(screen, plan.screens[index]),
			async () => (await pending())?.callId === callId);
		if (error === undefined) {
			for (const [key, at] of this.codexAnsweredCalls) {
				if (Date.now() - at >= CODEX_ANSWER_SETTLE_MS) {
					this.codexAnsweredCalls.delete(key);
				}
			}
			this.codexAnsweredCalls.set(answeredKey, Date.now());
		}
		return error;
	}

	/**
	 * Codex の Plan モードの後の「Implement this plan?」で、画面の `option` を選ぶ（その番号の数字を打つ）。Codex の会話が入力を
	 * 待っていて（作業中・質問・承認ではない）、画面のその番号が選んだときと同じ文言のときだけ打つ。
	 */
	async answerCodexPlanMenu(instanceId: number, token: string, option: IParadisCodexPlanMenuOption): Promise<string | undefined> {
		const idle = async () => {
			const state = await this.codexChoiceState(instanceId, token);
			return state !== undefined && state.busy !== true && paradisPendingCodexQuestion(state.messages) === undefined;
		};
		if (!Number.isInteger(option.n) || option.n < 1 || option.n > 9 || !(await idle().catch(() => false))) {
			return localize('paradisAgentChat.errorCodexPlanMenuGone', "この選択の画面はもう出ていないか、ここからは選べません。ターミナルで確かめてください");
		}
		return this.sendCodexChoiceKeys(instanceId, token, [String(option.n)], screen => paradisCodexPlanMenuShows(screen, option), idle);
	}

	/** Codex の質問・選択の画面へ打ってよい会話の状態（Codex が前面で動いていて、承認・質問の interaction が無い）。 */
	private async codexChoiceState(instanceId: number, token: string): Promise<IParadisAgentChatState | undefined> {
		const terminal = this.dependencies.terminal(instanceId, token);
		const session = this.dependencies.session(token);
		await session.refresh();
		const state = session.state;
		return terminal !== undefined && state !== undefined && state.agent === 'codex' && !state.agentExited && state.interaction === null
			&& terminal.foreground() === 'agent' ? state : undefined;
	}

	/** `shows` が真になるまで画面を読み直す（上限 `waitMs`。0 なら 1 回だけ読む）。 */
	private async waitForCodexScreen(terminal: IParadisAgentChatTerminal, shows: (screen: string) => boolean, waitMs: number): Promise<boolean> {
		const deadline = Date.now() + waitMs;
		while (!shows(terminal.readScreen())) {
			if (Date.now() >= deadline) {
				return false;
			}
			await new Promise<void>(resolve => setTimeout(resolve, 100));
		}
		return true;
	}

	private async sendCodexChoiceKeys(
		instanceId: number,
		token: string,
		parts: readonly string[],
		/** `index` 番目のキーを打つ直前の画面が、打ってよい画面か。 */
		shows: (screen: string, index: number) => boolean,
		/** 会話がまだその質問・その画面を待っているか（各キーの直前に確かめる）。 */
		stillWaiting: () => Promise<boolean>,
	): Promise<string | undefined> {
		const terminal = this.dependencies.terminal(instanceId, token);
		if (terminal === undefined) {
			return localize('paradisAgentChat.errorNoTerminal', "送り先のターミナルが見つかりません");
		}
		if (this.codexChoiceInFlight.has(token)) {
			return localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください");
		}
		this.codexChoiceInFlight.add(token);
		let index = -1;
		let stopReason: string | undefined;
		try {
			const outcome = await paradisSendAgentInteractionKeys(terminal, parts, this.keyDelay, {
				readScreen: () => terminal.readScreen(),
				ready: screen => shows(screen, 0),
				strict: true,
				source: 'desktop',
				...(this.readyTimeout !== undefined ? { timeoutMs: this.readyTimeout } : {}),
			}, async () => {
				index++;
				if (this.dependencies.terminal(instanceId, token) !== terminal) {
					stopReason = localize('paradisAgentChat.errorTerminalChanged', "送り先のターミナルが変わりました");
					return false;
				}
				if (!(await stillWaiting())) {
					stopReason = localize('paradisAgentChat.errorInteractionChanged', "途中で回答待ちが終わったため、残りのキーを送りませんでした");
					return false;
				}
				// 待ちの往復の後、打つ直前の画面で確かめる。2 つ目からは前のキーで次の問いが描かれるのを少し待つ
				if (!(await this.waitForCodexScreen(terminal, screen => shows(screen, index), index === 0 ? 0 : CODEX_NEXT_SCREEN_WAIT_MS))) {
					stopReason = localize('paradisAgentChat.errorScreenChanged', "ターミナルの画面が変わったため、残りのキーを送りませんでした。ターミナルで確かめてください");
					return false;
				}
				return true;
			});
			if (outcome === 'not-ready' || outcome === 'blocked') {
				return localize('paradisAgentChat.errorNotReady', "ターミナルの画面で回答の選択肢を確かめられませんでした。ターミナルで答えてください");
			}
			return outcome === 'sent' ? undefined : stopReason;
		} catch {
			return localize('paradisAgentChat.errorSend', "ターミナルへ送れませんでした");
		} finally {
			this.codexChoiceInFlight.delete(token);
			void this.dependencies.session(token).refresh();
		}
	}

	private async sendInteractionKeys(
		instanceId: number,
		token: string,
		terminal: IParadisAgentChatTerminal,
		kind: 'question' | 'approval',
		id: string,
		parts: readonly string[],
		ready: (screen: string) => boolean,
		/** 各キーの直前に画面で確かめる。'done' なら残りを送らずに成功として終える。 */
		checkScreen: (screen: string, keysSent: number) => 'continue' | 'done' | 'stop',
		/** 最初のキーの直前に、確かめた画面でキー列を決め直す（数が変わったら送らない）。 */
		rekey?: (screen: string) => readonly string[],
		/** claim を取った直後、画面を待つ前に呼ぶ。false なら打たずに断る。 */
		afterClaim?: () => Promise<boolean>,
	): Promise<string | undefined> {
		if (parts.length === 0) {
			return localize('paradisAgentChat.errorNoKeys', "送る内容がありません");
		}
		// 入力欄の書きかけのために確認が止まっている（Claude Code 2.1.339 から）。打つと数字が書きかけに入るので打たない
		if (paradisScreenShowsClaudeDraftHold(terminal.readScreen())) {
			return paradisDraftHoldMessage();
		}
		const source = this.dependencies.source;
		// モバイルと同じ claim を取る。取れなければ、別の場所（スマホ・この画面）から送った回答が反映待ち。
		if (!(await source.claimAgentChatInteraction(token, kind, id).catch(() => false))) {
			return localize('paradisAgentChat.errorLocked', "送った回答がターミナルに反映されるのを待っています。変わらない場合はターミナルで確かめてください");
		}
		let stopReason: string | undefined;
		let finishedEarly = false;
		let keysSent = 0;
		if (afterClaim !== undefined && !(await afterClaim())) {
			void source.releaseAgentChatInteraction(token, kind, id, false).catch(() => undefined);
			void this.dependencies.session(token).refresh();
			return localize('paradisAgentChat.errorAntigravityApprovalReleased', "この確認にはここから答えられなくなりました。ターミナルで答えてください");
		}
		// 送るキー（rekey で最初のキーの直前に決め直す。paradisSendAgentInteractionKeys はこの配列から順に送る）
		const keys = [...parts];
		// 実際に端末へ送った数（各キーの直前の確かめの後でも、打たずにやめることがある。打っていないのに打った扱いで claim を返さない）
		const counting = {
			sendText: async (text: string, shouldExecute: boolean) => {
				await terminal.sendText(text, shouldExecute);
				keysSent++;
			},
		};
		try {
			const outcome = await paradisSendAgentInteractionKeys(counting, keys, this.keyDelay, {
				readScreen: () => terminal.readScreen(),
				ready,
				strict: true,
				source: 'desktop',
				blocked: paradisScreenShowsClaudeDraftHold,
				...(this.readyTimeout !== undefined ? { timeoutMs: this.readyTimeout } : {}),
			}, async () => {
				if (this.dependencies.terminal(instanceId, token) !== terminal) {
					stopReason = localize('paradisAgentChat.errorTerminalChanged', "送り先のターミナルが変わりました");
					return false;
				}
				const screen = terminal.readScreen();
				const screenCheck = checkScreen(screen, keysSent);
				if (screenCheck === 'done') {
					finishedEarly = true;
					return false;
				}
				if (screenCheck === 'stop') {
					stopReason = localize('paradisAgentChat.errorScreenChanged', "ターミナルの画面が変わったため、残りのキーを送りませんでした。ターミナルで確かめてください");
					return false;
				}
				if (!(await this.interactionStillPending(token, kind, id))) {
					if (keysSent > 0 && kind === 'approval') {
						// 先の打鍵で確定し、中継にも反映された。
						finishedEarly = true;
						return false;
					}
					// ターミナル側で先に答えた・別の質問に変わった。消えた質問の跡地へ打鍵しない。
					stopReason = localize('paradisAgentChat.errorInteractionChanged', "途中で回答待ちが終わったため、残りのキーを送りませんでした");
					return false;
				}
				if (keysSent === 0 && rekey !== undefined) {
					// 上の回答待ちの確かめの間に画面が変わることがあるので、キーは打つ直前の画面で決める
					const next = rekey(terminal.readScreen());
					if (next.length !== keys.length) {
						stopReason = localize('paradisAgentChat.errorScreenChanged', "ターミナルの画面が変わったため、残りのキーを送りませんでした。ターミナルで確かめてください");
						return false;
					}
					keys.splice(0, keys.length, ...next);
				}
				return true;
			});
			if (outcome === 'blocked') {
				return paradisDraftHoldMessage();
			}
			if (outcome === 'not-ready') {
				return localize('paradisAgentChat.errorNotReady', "ターミナルの画面で回答の選択肢を確かめられませんでした。ターミナルで答えてください");
			}
			return outcome === 'sent' || finishedEarly ? undefined : stopReason;
		} catch {
			return localize('paradisAgentChat.errorSend', "ターミナルへ送れませんでした");
		} finally {
			// 1つでも打鍵したら、TUI が消費するまで同じ interaction へ打ち直させない（二重の打鍵が入力欄へ流れるため）。
			void source.releaseAgentChatInteraction(token, kind, id, keysSent > 0).catch(() => undefined);
			void this.dependencies.session(token).refresh();
		}
	}
}

/** 入力欄の書きかけのために、Claude Code が質問・許可の確認を止めているときの断り。 */
function paradisDraftHoldMessage(): string {
	return localize('paradisAgentChat.errorDraftHold', "ターミナルの入力欄に書きかけの文があります。質問・許可の確認はその文を送るか消すまで答えられません。ターミナルで送るか消してから答えてください");
}

/**
 * Claude Code のコマンドの許可の、カードに出したコマンドと説明（端末に出ている確認がそのコマンドのものかを照らす）。
 * カードと同じ全文（`approvalOperation`）を使い、無ければ上限で切られていない `request` を使う。コマンドの許可でなければ undefined。
 */
function claudeApprovalCommand(interaction: Extract<IParadisAgentInteraction, { kind: 'approval' }>, operation: IParadisAgentApprovalOperation | undefined): { readonly command: string; readonly description?: string } | undefined {
	const content = operation?.id === interaction.id && operation.clipped !== true ? paradisApprovalContent(operation) : undefined;
	const command = content?.sections.find(section => section.kind === 'command')?.text;
	if (command !== undefined) {
		return { command, ...(content?.description !== undefined ? { description: content.description } : {}) };
	}
	const request = interaction.request;
	return request?.command !== undefined ? { command: request.command, ...(request.description !== undefined ? { description: request.description } : {}) } : undefined;
}

/** 質問文の先頭の一片（空白を除いた10文字）。画面に見えているかの確認に使う。短すぎれば undefined。 */
function paradisQuestionTextPiece(text: string): string | undefined {
	const piece = text.replace(/\s+/g, '').slice(0, 10);
	return piece.length >= 4 ? piece : undefined;
}

/** 画面の許可の確認の、番号 `n` の選択肢が `label` と同じ文言か。 */
function paradisApprovalOptionAt(screen: string, n: number, label: string): boolean {
	const prompt = paradisPermissionPromptParts(screen);
	const option = prompt !== undefined ? paradisParseApprovalOptions(prompt.options)?.find(candidate => candidate.n === n) : undefined;
	return option !== undefined && paradisApprovalOptionLabelsMatch(option.label, label);
}

/**
 * 画面に出ている Codex の MCP のツールの許可のフォームの選択肢（許可・このセッションでは許可・常に許可・キャンセル）。
 * フォームが出ていて、しかもそれがこの承認（`detail`）の確認だと確かめられたときだけ返す。ボードがこの並びをそのまま
 * 選択肢として出し、選ばれたら `opt:<n>` と文言で {@link ParadisAgentChatInput.answerApproval} へ渡す。
 */
export function paradisCodexApprovalFormOptions(screen: string, detail: string | undefined): readonly IParadisAgentApprovalOption[] | undefined {
	if (!paradisCodexApprovalFormShown(screen)) {
		return undefined;
	}
	const piece = paradisApprovalScreenPiece(detail, 'codex');
	const prompt = paradisPermissionPromptParts(screen);
	if (piece === undefined || prompt === undefined || !paradisPromptRegionShows(screen, piece)) {
		return undefined;
	}
	const options = paradisParseApprovalOptions(prompt.options);
	return options !== undefined && options.length >= 2 ? options.map(option => ({ n: option.n, label: option.label })) : undefined;
}

/** シェルのプロセス名（ログインシェルの `-zsh` や Windows の `.exe` も含める）。 */
const PARADIS_SHELL_PROCESS_NAMES = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'nu', 'xonsh', 'elvish', 'pwsh', 'powershell', 'cmd', 'git-bash']);

export function paradisIsShellProcessName(processName: string): boolean {
	const name = processName.replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase();
	return PARADIS_SHELL_PROCESS_NAMES.has(name);
}
