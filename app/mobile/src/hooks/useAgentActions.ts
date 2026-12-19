// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useCallback, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../appState.js';
import { newAgentSendId } from '../agentSendIds.js';
import { agentHasModelControl } from '../agentKind.js';
import { agentApprovalKeySequence, agentQuestionKeySequence, type AgentQuestionKeyAnswer, type AgentQuestionShape } from '../agentQuestionKeys.js';
import type { AgentMessageSendResult, AgentQuestionAnswer } from '../store.js';
import { rexAgentRendererTarget } from '../features/rex/rexAgentTerminals.js';

/**
 * エージェントへの入力・承認応答をまとめたアクション群。
 * すべて既存のtermチャネル（PTY stdin注入）で行う（専用の回答APIは存在しない）:
 *  - テキスト送信: そのままTUIの入力欄に入り、Enterで確定
 *  - 承認（Claude）: 選択肢番号を送って250ms後にCR（TUIが番号を処理してから確定する必要がある）
 *  - 承認（Codex）: y / d / a のショートカット1文字（Enter不要）
 * agent.tsx（TUIチャット画面）とホーム画面のアテンションカードの両方から使う。
 */
/**
 * 1問ぶんの回答（複数質問グループでは質問の並び順に1つずつ持つ）。メモ（`notes`・`kind: 'notes'`）は PC の mod が待っているときだけ
 * 送れる（キー注入の経路では断る）。
 */
export type QuestionGroupAnswer = AgentQuestionAnswer;

/** キーの列にできる回答（メモを持たない）か。 */
function isKeyAnswer(answer: QuestionGroupAnswer): answer is AgentQuestionKeyAnswer {
	return answer.kind !== 'notes' && answer.notes === undefined;
}

export interface AgentActions {
	send(data: string): boolean;
	/** `sendId` は送信の id（agentSendIds.ts）。省くとこの呼び出し 1 回ぶんの新しい id を付ける。 */
	sendText(text: string, sendId?: string): Promise<AgentMessageSendResult>;
	// 回答系はテキスト送信と同じく理由付きの結果を返す。失敗の理由をUIまで運べないと
	// 「押したのに何も起きない」としか見えず、接続断・対象変更・PC側の拒否を区別できない。
	// question / questions はTUI上の形（選択肢の数と複数選択か）。キー列の組み立てに要る。
	answerQuestion(interactionId: string, question: AgentQuestionShape, optionIndex: number): Promise<AgentMessageSendResult>;
	answerQuestionMulti(interactionId: string, question: AgentQuestionShape, indices: number[]): Promise<AgentMessageSendResult>;
	answerQuestionFreeText(interactionId: string, question: AgentQuestionShape, text: string): Promise<AgentMessageSendResult>;
	answerQuestionGroup(interactionId: string, questions: readonly AgentQuestionShape[], answers: QuestionGroupAnswer[]): Promise<AgentMessageSendResult>;
	/**
	 * 「質問に答えずに話す」（`agent.question.chat.v1`）。全問を取り下げる。`response` があればそれを返事として送り、無ければ
	 * 途中までの回答（未回答は null）とメモを添えて取り下げる。
	 */
	clarifyQuestion(interactionId: string, response: string | undefined, answers: readonly (QuestionGroupAnswer | null)[]): Promise<AgentMessageSendResult>;
	approve(interactionId: string, choice: string): Promise<AgentMessageSendResult>;
	/**
	 * 拒否して、エージェントへの指示を添える（TUI の「No, and tell Claude what to do differently」。`agent.approval.detail.v1`）。
	 * PC の Claude Code の mod が待っている承認（`answerVia: 'mod'`）だけ。キーの経路は使わない。
	 */
	denyWithMessage(interactionId: string, message: string): Promise<AgentMessageSendResult>;
	updateClaudeSetting(setting: 'model' | 'effort', value: string): Promise<AgentMessageSendResult>;
}

const STALE_INTERACTION_RESULT: AgentMessageSendResult = { status: 'rejected', message: '回答の対象が変わりました。最新の内容を確認してください。' };
const NO_TARGET_RESULT: AgentMessageSendResult = { status: 'rejected', message: '送信先のエージェントが見つかりません' };
// 再取得の要求中。表示は残っているがPC側の現状と一致している保証がないので、
// 特に回答APIを持たない古いPCへ生のキーを注入してしまわないよう、ここで止める。
const REFRESHING_RESULT: AgentMessageSendResult = { status: 'rejected', message: '最新の内容を取得しています。少し待ってからもう一度お試しください。' };
/** Antigravity CLI の質問・確認は、回答のキーを確かめていないので PC の端末で答えてもらう（PC の断りと同じ文）。 */
const ANSWER_ON_PC_RESULT: AgentMessageSendResult = { status: 'rejected', message: 'Antigravity CLI の質問・確認には、まだアプリから答えられません。PC の端末で答えてください。' };

/** PTY注入（agentActions 非対応セッション向けのレガシー経路）の成否を同じ結果型へ揃える。 */
function fromInjection(ok: boolean): AgentMessageSendResult {
	return ok ? { status: 'accepted' } : { status: 'rejected', message: 'ターミナルへ入力を送信できませんでした' };
}

type AppStoreSnapshot = ReturnType<typeof useAppStore.getState>;

function agentRendererTarget(state: AppStoreSnapshot, terminalKey: string | undefined): string | undefined {
	if (state.connection !== 'online' || !state.pcOnline || !state.sessionProtocolReady || state.protocolError !== undefined || terminalKey === undefined) {
		return undefined;
	}
	const terminal = state.workspace?.terminals.find(candidate => candidate.terminalKey === terminalKey);
	// Rex のペインの会話は、ウィンドウではなく PC の Rex ブリッジが宛先（rexAgentTerminals.ts）
	const rexTerminal = terminal === undefined ? state.rexAgentTerminals.find(candidate => candidate.terminalKey === terminalKey) : undefined;
	if (rexTerminal !== undefined) {
		return rexAgentRendererTarget(rexTerminal);
	}
	const renderer = terminal !== undefined ? state.workspace?.renderers.find(candidate => candidate.windowId === terminal.windowId) : undefined;
	return renderer?.ready === true && renderer.rendererGeneration === terminal?.rendererGeneration && state.workspace !== undefined
		? JSON.stringify([state.workspace.desktopEpoch, terminal.windowId, terminal.rendererGeneration, terminal.id, terminal.agentToken ?? null])
		: undefined;
}

export function useAgentActions(terminalKey: string | undefined, agent: string | undefined): AgentActions {
	const sendLiveInput = useAppStore(s => s.sendLiveInput);
	const sendAgentMessage = useAppStore(s => s.sendAgentMessage);
	const answerAgentQuestion = useAppStore(s => s.answerAgentQuestion);
	const clarifyAgentQuestion = useAppStore(s => s.clarifyAgentQuestion);
	const answerAgentApproval = useAppStore(s => s.answerAgentApproval);
	const updateClaudeSettingAction = useAppStore(s => s.updateClaudeSetting);
	const interaction = useAppStore(s => terminalKey !== undefined ? s.agentChats.get(terminalKey)?.interaction : undefined);
	const stale = useAppStore(s => terminalKey !== undefined && s.agentChats.get(terminalKey)?.stale === true);
	const supportsAgentActions = useAppStore(s => terminalKey !== undefined && s.agentChats.get(terminalKey)?.capabilities?.agentActions === true);
	const supportsClaudeSettings = useAppStore(s => terminalKey !== undefined && s.agentChats.get(terminalKey)?.capabilities?.claudeSettings === true);
	const rendererTarget = useAppStore(s => agentRendererTarget(s, terminalKey));
	const sequenceWaitsRef = useRef(new Map<ReturnType<typeof setTimeout>, () => void>());
	const cancelSequences = useCallback(() => {
		for (const [timer, cancel] of sequenceWaitsRef.current) {
			clearTimeout(timer);
			cancel();
		}
		sequenceWaitsRef.current.clear();
	}, []);
	useEffect(() => {
		cancelSequences();
		return cancelSequences;
		// stale も依存に含める。以前は再取得が interaction ごとチャットを消していたので、この
		// effect が走って注入途中のキー列が止まっていた。印を立てるだけに変えた今、ここを
		// 外すと「再取得が入っても残りのキーが未検証のままPTYへ流れ続ける」ことになる。
	}, [rendererTarget, terminalKey, agent, interaction?.kind, interaction?.id, stale, cancelSequences]);

	const send = useCallback((data: string) => {
		return terminalKey !== undefined && rendererTarget !== undefined
			&& agentRendererTarget(useAppStore.getState(), terminalKey) === rendererTarget
			&& sendLiveInput(terminalKey, data);
	}, [terminalKey, rendererTarget, sendLiveInput]);

	/** キー列を一定間隔（300ms）でPTYへ注入する（TUIが1入力ずつ処理する時間を確保する）。 */
	const sendSequence = useCallback(async (parts: string[]) => {
		const sequenceTarget = rendererTarget;
		if (terminalKey === undefined || sequenceTarget === undefined || parts.length === 0) {
			return false;
		}
		cancelSequences();
		for (let index = 0; index < parts.length; index++) {
			if (agentRendererTarget(useAppStore.getState(), terminalKey) !== sequenceTarget) {
				return false;
			}
			// 送っている最中に再取得が始まったら残りを打ち切る。先頭の stale チェックは
			// 呼び出し時点の値なので、300ms間隔で送る途中の変化はここでしか拾えない。
			if (useAppStore.getState().agentChats.get(terminalKey)?.stale === true) {
				return false;
			}
			if (index > 0) {
				const continued = await new Promise<boolean>(resolve => {
					const timer = setTimeout(() => {
						sequenceWaitsRef.current.delete(timer);
						resolve(true);
					}, 300);
					sequenceWaitsRef.current.set(timer, () => resolve(false));
				});
				if (!continued) {
					return false;
				}
			}
			if (!send(parts[index]!)) {
				return false;
			}
		}
		return true;
	}, [terminalKey, rendererTarget, send, cancelSequences]);

	// テキストの送信はPC側の sendAgentMessage（action/sendMessage）に任せる。
	// どう入力欄へ入れて確定するかはPC側が決め、ここではキー列も待ち時間も持たない。
	const sendText = useCallback((text: string, sendId: string = newAgentSendId()) => {
		if (terminalKey === undefined) {
			return Promise.resolve({ status: 'rejected' as const, message: '送信先のエージェントが見つかりません' });
		}
		return sendAgentMessage(terminalKey, text, sendId);
	}, [terminalKey, sendAgentMessage]);

	/**
	 * 質問(AskUserQuestion)への回答。新しいPCではPC側が同じ規則でキー列を組み立てて注入する。
	 * 回答APIを持たない古いPCへは、ここから直接PTYへ注入する（キー列の規則は
	 * agentQuestionKeys.ts に集約。TUIの実挙動と、素朴な「番号 → Enter」が壊れる理由もそこ）。
	 */
	const answerQuestions = useCallback(
		(interactionId: string, questions: readonly AgentQuestionShape[], answers: QuestionGroupAnswer[]): Promise<AgentMessageSendResult> => {
			if (stale) {
				return Promise.resolve(REFRESHING_RESULT);
			}
			if (interaction?.kind !== 'question' || interaction.id !== interactionId) {
				return Promise.resolve(STALE_INTERACTION_RESULT);
			}
			if (terminalKey === undefined) {
				return Promise.resolve(NO_TARGET_RESULT);
			}
			if (supportsAgentActions) {
				return answerAgentQuestion(terminalKey, interactionId, answers);
			}
			// Antigravity CLI の画面のキーは Claude Code と違う（どれが何を選ぶかは PC も確かめていない）。直接は打たない
			if (agent === 'antigravity') {
				return Promise.resolve(ANSWER_ON_PC_RESULT);
			}
			const keyAnswers = answers.filter(isKeyAnswer);
			if (keyAnswers.length !== answers.length) {
				return Promise.resolve({ status: 'rejected', message: 'この PC ではメモを付けて回答できません' });
			}
			return sendSequence(agentQuestionKeySequence(questions, keyAnswers)).then(fromInjection);
		},
		[terminalKey, agent, interaction, stale, supportsAgentActions, answerAgentQuestion, sendSequence],
	);

	const clarifyQuestion = useCallback((interactionId: string, response: string | undefined, answers: readonly (QuestionGroupAnswer | null)[]): Promise<AgentMessageSendResult> => {
		if (stale) {
			return Promise.resolve(REFRESHING_RESULT);
		}
		if (interaction?.kind !== 'question' || interaction.id !== interactionId) {
			return Promise.resolve(STALE_INTERACTION_RESULT);
		}
		if (terminalKey === undefined) {
			return Promise.resolve(NO_TARGET_RESULT);
		}
		return clarifyAgentQuestion(terminalKey, interactionId, response, answers);
	}, [terminalKey, interaction, stale, clarifyAgentQuestion]);

	const answerQuestion = useCallback((interactionId: string, question: AgentQuestionShape, optionIndex: number): Promise<AgentMessageSendResult> => {
		return answerQuestions(interactionId, [question], [{ kind: 'option', index: optionIndex }]);
	}, [answerQuestions]);

	const answerQuestionMulti = useCallback((interactionId: string, question: AgentQuestionShape, indices: number[]): Promise<AgentMessageSendResult> => {
		return answerQuestions(interactionId, [question], [{ kind: 'multi', indices }]);
	}, [answerQuestions]);

	/** 自由入力での回答。TUIは選択肢の末尾に常に「Other」（自由入力）を持つ。 */
	const answerQuestionFreeText = useCallback((interactionId: string, question: AgentQuestionShape, text: string): Promise<AgentMessageSendResult> => {
		return answerQuestions(interactionId, [question], [{ kind: 'text', optionCount: question.optionCount, text }]);
	}, [answerQuestions]);

	/**
	 * 複数質問グループの一括回答。1問ずつ送るとTUI側のEnterがフォーム全体をSubmitしてしまうため、
	 * 全問揃えてから1本のキー列にする。
	 */
	const answerQuestionGroup = useCallback((interactionId: string, questions: readonly AgentQuestionShape[], answers: QuestionGroupAnswer[]): Promise<AgentMessageSendResult> => {
		return answerQuestions(interactionId, questions, answers);
	}, [answerQuestions]);

	/**
	 * 承認クイックアクション。
	 *  回答APIを持たない古いPCでは打鍵で送る。キー列は agentApprovalKeySequence（Claude の許可は '1' だけ、
	 *  拒否は Esc、Codex は y / d）。
	 */
	const approve = useCallback((interactionId: string, choice: string, option?: { readonly label: string; readonly promptHash?: string }): Promise<AgentMessageSendResult> => {
		if (stale) {
			return Promise.resolve(REFRESHING_RESULT);
		}
		if (interaction?.kind !== 'approval' || interaction.id !== interactionId) {
			return Promise.resolve(STALE_INTERACTION_RESULT);
		}
		if (terminalKey === undefined) {
			return Promise.resolve(NO_TARGET_RESULT);
		}
		if (supportsAgentActions) {
			return answerAgentApproval(terminalKey, interactionId, choice, option);
		}
		if (agent === 'antigravity') {
			return Promise.resolve(ANSWER_ON_PC_RESULT);
		}
		const keys = agentApprovalKeySequence(agent, choice);
		if (keys === undefined) {
			return Promise.resolve({ status: 'rejected', message: 'この選択肢は送信できません' });
		}
		return keys.length === 1
			? Promise.resolve(fromInjection(send(keys[0]!)))
			: sendSequence([...keys]).then(fromInjection);
	}, [terminalKey, agent, interaction, stale, supportsAgentActions, answerAgentApproval, send, sendSequence]);

	const denyWithMessage = useCallback((interactionId: string, message: string): Promise<AgentMessageSendResult> => {
		if (stale) {
			return Promise.resolve(REFRESHING_RESULT);
		}
		if (interaction?.kind !== 'approval' || interaction.id !== interactionId) {
			return Promise.resolve(STALE_INTERACTION_RESULT);
		}
		if (terminalKey === undefined) {
			return Promise.resolve(NO_TARGET_RESULT);
		}
		if (!supportsAgentActions) {
			return Promise.resolve({ status: 'rejected', message: 'この PC では指示を添えて拒否できません' });
		}
		return answerAgentApproval(terminalKey, interactionId, 'no', undefined, message);
	}, [terminalKey, interaction, stale, supportsAgentActions, answerAgentApproval]);

	const updateClaudeSetting = useCallback((setting: 'model' | 'effort', value: string): Promise<AgentMessageSendResult> => {
		if (stale) {
			return Promise.resolve(REFRESHING_RESULT);
		}
		if (terminalKey === undefined) {
			return Promise.resolve(NO_TARGET_RESULT);
		}
		if (!agentHasModelControl(agent)) {
			return Promise.resolve({ status: 'rejected', message: 'このエージェントでは変更できません' });
		}
		if (interaction !== undefined) {
			return Promise.resolve({ status: 'rejected', message: '質問や許可への回答が先に必要です' });
		}
		if (supportsClaudeSettings) {
			return updateClaudeSettingAction(terminalKey, setting, value);
		}
		return sendSequence([`/${setting} ${value}`, '\r']).then(fromInjection);
	}, [terminalKey, agent, interaction, stale, supportsClaudeSettings, updateClaudeSettingAction, sendSequence]);

	return { send, sendText, answerQuestion, answerQuestionMulti, answerQuestionFreeText, answerQuestionGroup, clarifyQuestion, approve, denyWithMessage, updateClaudeSetting };
}

/** 指定ターミナルのエージェントチャットを購読する（アタッチ/デタッチのライフサイクル込み）。 */
export function useAgentChatSubscription(terminalKey: string | undefined) {
	// agentChats（Map本体）ではなく対象1件だけを購読する。emit は更新のたびに新しい Map を
	// 作るため、Mapを購読すると「開いている行が無くても、どこかのエージェントが出力している間ずっと
	// 呼び出し側が再描画される」（ホーム一覧が他エージェントのストリームで再構築される原因）。
	const { chat, attachAgent, detachAgent } = useAppStore(useShallow(s => ({
		chat: terminalKey !== undefined ? s.agentChats.get(terminalKey) : undefined,
		attachAgent: s.attachAgent,
		detachAgent: s.detachAgent,
	})));

	useEffect(() => {
		if (terminalKey === undefined) {
			return;
		}
		attachAgent(terminalKey);
		return () => detachAgent(terminalKey);
	}, [terminalKey, attachAgent, detachAgent]);

	return chat;
}
