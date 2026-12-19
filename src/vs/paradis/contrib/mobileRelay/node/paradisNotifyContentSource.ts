/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Disposable } from '../../../../base/common/lifecycle.js';
import { paradisElicitationSummary } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentHookEvent, onParadisAgentHookEvent } from '../../agentBrowser/node/paradisAgentHookBus.js';
import { NotifyKind } from '../common/paradisMobileProtocol.js';
import { ParadisNotifyCategory, paradisNormalizeNotifyErrorCode } from '../common/paradisNotifyCompose.js';
import { IParadisNotifyPromptOrigin } from '../common/paradisNotifyDismissLedger.js';
import type { ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';

/**
 * 通知の中身（最後の発言・失敗の理由・承認の中身・質問文）の出どころ（shared process）。
 *
 * 完了と承認待ちの通知は renderer の状態遷移から作られるが、renderer は発言を持っていない。そこで通知の出口
 * （`paradisMobileRelayService.ts` の `dispatchNotifyNow`）で、エージェントのトークンからここを引いて本文を決める。
 * 第一の出どころは hook（Stop の `last_assistant_message`、StopFailure の理由、PermissionRequest の中身）。hook は
 * 状態遷移より先に shared process へ届く（renderer を往復する分だけ遅れて通知が来る）。hook が取れなかったときは
 * transcript の tailer（`ParadisMobileAgentChat.notifyPaneContent`）を使う。
 */

/** hook の記録を信用する長さ。これより古いものは別のターンの話とみなす。 */
const HOOK_FRESH_MS = 2 * 60_000;
/** 承認の hook は、承認待ちが長く続いてから通知が出ることもあるので長めに持つ。 */
const APPROVAL_FRESH_MS = 30 * 60_000;
/** ペインの数の上限（外から来るトークンで台帳が伸び続けないように）。 */
const MAX_TOKENS = 500;

/** ターンの終わりの hook の記録。 */
export interface IParadisNotifyHookTurnEnd {
	readonly failed: boolean;
	readonly lastMessage?: string;
	readonly errorCode?: string;
	readonly errorMessage?: string;
	readonly at: number;
}

/** 承認の hook の記録。 */
export interface IParadisNotifyHookApproval {
	readonly toolName?: string;
	readonly toolInput?: unknown;
	/** hook の `tool_use_id`。tailer の承認の ID と一致したときだけ、この中身を通知に使う。 */
	readonly toolUseId?: string;
	/** 許可を求めた会話（hook の `session_id`・`agent_id`）。 */
	readonly origin?: IParadisNotifyPromptOrigin;
	readonly at: number;
}

/**
 * MCP の入力の依頼（Claude Code の Elicitation hook）の記録。ツールの承認ではないので承認の記録とは別に持ち、
 * 通知から答えさせない（答える ID を付けない）。
 */
export interface IParadisNotifyHookElicitation {
	/** 受信箱・通知に出す 1 行（paradisElicitationSummary）。 */
	readonly text: string;
	readonly origin?: IParadisNotifyPromptOrigin;
	/** 決着していない依頼の数。 */
	readonly pending: number;
	readonly at: number;
}

/** 質問（AskUserQuestion の PreToolUse）の hook の記録。どの会話が尋ねたかだけを持つ。 */
export interface IParadisNotifyHookQuestion {
	readonly toolUseId?: string;
	readonly origin?: IParadisNotifyPromptOrigin;
	readonly at: number;
}

/** tailer から引けるペインの様子（`ParadisMobileAgentChat.notifyPaneContent`）。 */
export interface IParadisNotifyPaneContent {
	readonly agent?: ParadisAgentKind;
	/** 最後のエージェントの発言（思考は除く）。 */
	readonly lastAssistant?: { readonly text: string; readonly isError: boolean; readonly at?: number };
	/** transcript で見たターンの終わり（Codex の usage limit などは hook が無く、ここだけが知っている）。 */
	readonly turnEnd?: { readonly reason: 'completed' | 'failed' | 'interrupted'; readonly errorCode?: string; readonly at: number };
	/** いま答えを待っている承認・質問。`agentId` は承認を求めたサブエージェント・チームメイト（本会話は undefined）。 */
	readonly interaction?: { readonly kind: 'approval' | 'question'; readonly id: string; readonly text?: string; readonly agentId?: string; readonly toolName?: string };
}

/** 計画の確認にあたるツール（通知のボタンを「承認」「却下」にする）。 */
const PARADIS_PLAN_APPROVAL_TOOLS: ReadonlySet<string> = new Set(['ExitPlanMode']);

/** 通知の中身の決定。 */
export interface IParadisNotifyContentResolution {
	readonly kind: NotifyKind;
	readonly category: ParadisNotifyCategory;
	/** 本文・詳細に使う Markdown（無ければ定型文）。 */
	readonly content?: string;
	/** 本文だけに使う短い Markdown（承認の「説明 + コマンドの先頭 1 行」。無ければ content から作る）。 */
	readonly summary?: string;
	readonly errorCode?: string;
	readonly interactionId?: string;
	/** 承認の種類（`plan` は計画の確認。通知のボタンを「承認」「却下」にする）。答える ID が付くときだけ付ける。 */
	readonly approvalKind?: 'plan';
	/** 許可・質問を出した会話（分からなければ undefined。通知の片付けの範囲に使う。本文には載せない）。 */
	readonly origin?: IParadisNotifyPromptOrigin;
}

/** hook の記録（トークンごとに最後の 1 件）。 */
export class ParadisNotifyHookLedger extends Disposable {

	private readonly turnEnds = new Map<string, IParadisNotifyHookTurnEnd>();
	private readonly approvals = new Map<string, IParadisNotifyHookApproval>();
	private readonly questions = new Map<string, IParadisNotifyHookQuestion>();
	private readonly elicitations = new Map<string, IParadisNotifyHookElicitation>();

	constructor(subscribe = true) {
		super();
		if (subscribe) {
			this._register(onParadisAgentHookEvent(event => this.record(event)));
		}
	}

	record(event: IParadisAgentHookEvent): void {
		switch (event.event) {
			case 'UserPromptSubmit':
				// 新しいターン。前のターンの終わりと承認は、もう通知の中身ではない。
				this.turnEnds.delete(event.token);
				this.approvals.delete(event.token);
				this.questions.delete(event.token);
				this.elicitations.delete(event.token);
				return;
			case 'Stop':
			case 'agent-turn-complete':
			case 'task_complete': {
				const payload = event.payload;
				const lastMessage = str(payload?.last_assistant_message) ?? str(payload?.['last-assistant-message']) ?? str(payload?.last_agent_message);
				this.remember(this.turnEnds, event.token, { failed: false, ...(lastMessage !== undefined ? { lastMessage } : {}), at: event.at });
				this.approvals.delete(event.token);
				this.elicitations.delete(event.token);
				this.forgetQuestionOf(event);
				return;
			}
			case 'StopFailure': {
				const payload = event.payload;
				const error = payload?.error;
				const errorRecord = typeof error === 'object' && error !== null && !Array.isArray(error) ? error as Record<string, unknown> : undefined;
				const errorCode = paradisNormalizeNotifyErrorCode(str(error) ?? str(errorRecord?.type) ?? str(errorRecord?.code) ?? str(payload?.error_type));
				const errorMessage = str(payload?.error_details) ?? str(errorRecord?.message) ?? str(payload?.last_assistant_message);
				this.remember(this.turnEnds, event.token, { failed: true, ...(errorCode !== undefined ? { errorCode } : {}), ...(errorMessage !== undefined ? { errorMessage } : {}), at: event.at });
				this.approvals.delete(event.token);
				this.elicitations.delete(event.token);
				this.forgetQuestionOf(event);
				return;
			}
			case 'SubagentStop':
				this.forgetQuestionOf(event);
				return;
			case 'PermissionRequest':
				if (event.toolName !== 'AskUserQuestion') {
					const origin = hookOrigin(event);
					this.remember(this.approvals, event.token, {
						...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
						...(event.toolInput !== undefined ? { toolInput: event.toolInput } : {}),
						...(event.toolUseId !== undefined ? { toolUseId: event.toolUseId } : {}),
						...(origin !== undefined ? { origin } : {}),
						at: event.at,
					});
				}
				return;
			case 'Elicitation': {
				const origin = hookOrigin(event);
				const pending = (this.elicitations.get(event.token)?.pending ?? 0) + 1;
				this.remember(this.elicitations, event.token, { text: paradisElicitationSummary(event.payload), ...(origin !== undefined ? { origin } : {}), pending, at: event.at });
				return;
			}
			case 'ElicitationResult': {
				const current = this.elicitations.get(event.token);
				if (current !== undefined && current.pending > 1) {
					this.elicitations.set(event.token, { ...current, pending: current.pending - 1 });
				} else {
					this.elicitations.delete(event.token);
				}
				return;
			}
			case 'PreToolUse':
				if (event.toolName === 'AskUserQuestion') {
					const origin = hookOrigin(event);
					this.remember(this.questions, event.token, {
						...(event.toolUseId !== undefined ? { toolUseId: event.toolUseId } : {}),
						...(origin !== undefined ? { origin } : {}),
						at: event.at,
					});
				}
				return;
			case 'PostToolUse':
			case 'PostToolUseFailure':
			case 'PermissionDenied':
				if (event.toolUseId !== undefined && this.questions.get(event.token)?.toolUseId === event.toolUseId) {
					this.questions.delete(event.token);
				}
				this.approvals.delete(event.token);
				return;
			default:
				return;
		}
	}

	turnEnd(token: string, now: number): IParadisNotifyHookTurnEnd | undefined {
		const entry = this.turnEnds.get(token);
		return entry !== undefined && now - entry.at <= HOOK_FRESH_MS ? entry : undefined;
	}

	approval(token: string, now: number): IParadisNotifyHookApproval | undefined {
		const entry = this.approvals.get(token);
		return entry !== undefined && now - entry.at <= APPROVAL_FRESH_MS ? entry : undefined;
	}

	elicitation(token: string, now: number): IParadisNotifyHookElicitation | undefined {
		const entry = this.elicitations.get(token);
		return entry !== undefined && now - entry.at <= APPROVAL_FRESH_MS ? entry : undefined;
	}

	/** ターンが終わった会話の質問の記録を忘れる（ほかの会話の質問の記録は残す）。 */
	private forgetQuestionOf(event: IParadisAgentHookEvent): void {
		if (this.questions.get(event.token)?.origin?.agentId === str(event.payload?.agent_id)) {
			this.questions.delete(event.token);
		}
	}

	question(token: string, now: number): IParadisNotifyHookQuestion | undefined {
		const entry = this.questions.get(token);
		return entry !== undefined && now - entry.at <= APPROVAL_FRESH_MS ? entry : undefined;
	}

	private remember<T>(map: Map<string, T>, token: string, entry: T): void {
		map.delete(token);
		map.set(token, entry);
		while (map.size > MAX_TOKENS) {
			const oldest = map.keys().next().value;
			if (oldest === undefined) {
				break;
			}
			map.delete(oldest);
		}
	}
}

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** hook を出した会話（`session_id`、サブエージェント・チームメイトなら `agent_id` も）。 */
function hookOrigin(event: IParadisAgentHookEvent): IParadisNotifyPromptOrigin | undefined {
	const sessionId = str(event.sessionId);
	const agentId = str(event.payload?.agent_id);
	return sessionId === undefined && agentId === undefined ? undefined : { ...(sessionId !== undefined ? { sessionId } : {}), ...(agentId !== undefined ? { agentId } : {}) };
}

/** 本文に出すコマンドの先頭 1 行の長さの上限。 */
const SUMMARY_COMMAND_CHARS = 200;

/** コードの枠（囲いは中身のいちばん長いバッククォートの並びより長くする）。 */
function fencedCode(body: string): string {
	const longestRun = Math.max(0, ...(body.match(/`+/g) ?? []).map(run => run.length));
	const fence = '`'.repeat(Math.max(3, longestRun + 1));
	return `${fence}\n${body}\n${fence}`;
}

/**
 * 承認の中身を Markdown にする（長押しの詳細。本文は {@link paradisApprovalNotifyParts} の `summary` があればそちら）。
 * 説明のあるコマンドは、カードと同じく説明を先に、コマンドの全文をコードの枠で続ける。
 */
export function paradisApprovalNotifyContent(toolName: string | undefined, toolInput: unknown): string | undefined {
	return paradisApprovalNotifyParts(toolName, toolInput).content;
}

/**
 * 承認の通知の材料。`content` は詳細（長押し）に、`summary` は本文に使う（「説明 + コマンドの先頭 1 行」。
 * コマンドが無ければ undefined で、本文も `content` から作る）。
 */
export function paradisApprovalNotifyParts(toolName: string | undefined, toolInput: unknown): { readonly content?: string; readonly summary?: string } {
	const input = typeof toolInput === 'object' && toolInput !== null && !Array.isArray(toolInput) ? toolInput as Record<string, unknown> : undefined;
	const label = toolName ?? '操作';
	const command = str(input?.command)?.trim();
	const description = str(input?.description)?.trim().replace(/\s+/g, ' ');
	let summary: string | undefined;
	if (command !== undefined) {
		const lines = command.split('\n');
		const first = lines[0].trim();
		// allow-any-unicode-next-line
		const head = first.length > SUMMARY_COMMAND_CHARS || lines.length > 1 ? `${first.slice(0, SUMMARY_COMMAND_CHARS)}…` : first;
		const code = head.includes('`') ? head : `\`${head}\``;
		// 説明が無く 1 行に収まるコマンドは、本文も詳細と同じでよい
		summary = description !== undefined ? `${label}: ${description}\n${code}` : head !== command ? `${label}: ${code}` : undefined;
		if (description !== undefined) {
			return { content: `${label}: ${description}\n\n${fencedCode(command)}`, summary };
		}
	}
	const subject = command ?? str(input?.file_path) ?? str(input?.path) ?? str(input?.url) ?? description
		?? (input !== undefined && Object.keys(input).length > 0 ? JSON.stringify(input).slice(0, 2000) : undefined);
	if (subject === undefined) {
		return toolName !== undefined ? { content: toolName } : {};
	}
	const body = subject.trim();
	const summaryField = summary !== undefined ? { summary } : {};
	// コマンドの見た目は変えない（バッククォートを別の文字へ置き換えない）。短い 1 行でバッククォートを含まなければ
	// インラインコード、それ以外はコードブロックにする。
	if (!body.includes('\n') && body.length <= 120 && !body.includes('`')) {
		return { content: `${label}: \`${body}\``, ...summaryField };
	}
	return { content: `${label}\n\n${fencedCode(body)}`, ...summaryField };
}

/**
 * 通知の中身を決める（純関数）。
 *
 * - 完了（agent-done）: hook の Stop の発言 → hook の StopFailure（エラーへ） → transcript の失敗（エラーへ） →
 *   transcript の最後の発言（エラーの発言ならエラーへ）の順に見る
 * - 要対応（agent-question）: `presetCategory` が質問（transcript の質問。本文は質問文）ならそのまま。そうでなければ、
 *   いま待っているのが質問なら質問、それ以外は承認として hook の中身（無ければ tailer の承認の中身）を使う
 * - それ以外の種類（切断など）は対象外（undefined）
 *
 * 要対応では、その許可・質問を出した会話（`origin`）も決める。承認は中身と同じ hook から、無ければ tailer の承認の
 * 送り元から採る。質問は AskUserQuestion の PreToolUse の hook から採る。分からなければ付けない（本会話として扱う）。
 */
export function paradisResolveNotifyContent(input: {
	readonly kind: NotifyKind;
	readonly presetCategory?: ParadisNotifyCategory;
	readonly presetContent?: string;
	readonly hookTurnEnd?: IParadisNotifyHookTurnEnd;
	readonly hookApproval?: IParadisNotifyHookApproval;
	readonly hookQuestion?: IParadisNotifyHookQuestion;
	readonly hookElicitation?: IParadisNotifyHookElicitation;
	readonly pane?: IParadisNotifyPaneContent;
	readonly now: number;
}): IParadisNotifyContentResolution | undefined {
	const { pane, now } = input;
	if (input.kind === 'agent-done' || input.kind === 'agent-error') {
		const turnEnd = pane?.turnEnd !== undefined && now - pane.turnEnd.at <= HOOK_FRESH_MS ? pane.turnEnd : undefined;
		// hook と transcript のターンの終わりが両方あれば、新しいほうを採る（古いほうは前のターンの話）。
		const hook = input.hookTurnEnd !== undefined && (turnEnd === undefined || input.hookTurnEnd.at >= turnEnd.at) ? input.hookTurnEnd : undefined;
		if (hook?.failed) {
			return { kind: 'agent-error', category: 'error', ...(hook.errorMessage !== undefined ? { content: hook.errorMessage } : {}), ...(hook.errorCode !== undefined ? { errorCode: hook.errorCode } : {}) };
		}
		if (hook?.lastMessage !== undefined) {
			return { kind: 'agent-done', category: 'done', content: hook.lastMessage };
		}
		const last = pane?.lastAssistant;
		if (hook === undefined && turnEnd?.reason === 'failed') {
			return { kind: 'agent-error', category: 'error', ...(last?.isError ? { content: last.text } : {}), ...(turnEnd.errorCode !== undefined ? { errorCode: turnEnd.errorCode } : {}) };
		}
		if (last !== undefined) {
			return last.isError
				? { kind: 'agent-error', category: 'error', content: last.text }
				: { kind: 'agent-done', category: 'done', content: last.text };
		}
		return { kind: input.kind, category: input.kind === 'agent-error' ? 'error' : 'done' };
	}
	if (input.kind === 'agent-question') {
		// 質問の ID（tool_use_id）が分かっていて食い違うなら、別の質問の記録なので使わない（合成 ID は突き合わせられない）
		const paneQuestionId = pane?.interaction?.kind === 'question' ? pane.interaction.id : undefined;
		const hookQuestion = input.hookQuestion !== undefined && !(paneQuestionId?.startsWith('toolu_') && input.hookQuestion.toolUseId !== undefined && input.hookQuestion.toolUseId !== paneQuestionId) ? input.hookQuestion : undefined;
		const questionOrigin = hookQuestion?.origin !== undefined ? { origin: hookQuestion.origin } : {};
		if (input.presetCategory === 'question') {
			return { kind: 'agent-question', category: 'question', ...(input.presetContent !== undefined ? { content: input.presetContent } : {}), ...(pane?.interaction?.kind === 'question' ? { interactionId: pane.interaction.id } : {}), ...questionOrigin };
		}
		const interaction = pane?.interaction;
		if (interaction?.kind === 'question') {
			return { kind: 'agent-question', category: 'question', ...(interaction.text !== undefined ? { content: interaction.text } : {}), interactionId: interaction.id, ...questionOrigin };
		}
		// 中身と ID は必ず同じ承認から採る。待っている承認があれば、その ID と hook の `tool_use_id` が一致したときだけ
		// hook の中身（コマンドを優先した形）を使い、一致しなければその承認自身の中身を使う。待っている承認が無いときは
		// hook の中身だけを使い、ID は付けない（通知から答えさせない）。
		const hookApproval = input.hookApproval;
		// MCP の入力の依頼。待っているツールの承認が無く、ツールの承認の hook より新しければ、その 1 行を中身にする
		// （答える ID は付けない）
		const elicitation = input.hookElicitation;
		if (elicitation !== undefined && interaction?.kind !== 'approval' && (hookApproval === undefined || elicitation.at >= hookApproval.at)) {
			return { kind: 'agent-question', category: 'approval', content: elicitation.text, ...(elicitation.origin !== undefined ? { origin: elicitation.origin } : {}) };
		}
		const hookMatches = hookApproval !== undefined && (interaction?.kind !== 'approval' || (hookApproval.toolUseId !== undefined && hookApproval.toolUseId === interaction.id));
		const fromHook = hookMatches ? paradisApprovalNotifyParts(hookApproval.toolName, hookApproval.toolInput) : undefined;
		const content = fromHook?.content ?? (interaction?.kind === 'approval' ? interaction.text : undefined);
		const origin = hookMatches && hookApproval.origin !== undefined ? hookApproval.origin
			: interaction?.kind === 'approval' && interaction.agentId !== undefined ? { agentId: interaction.agentId } : undefined;
		// 計画の確認か。答える ID と同じ承認から決める（ID の無い通知にはボタンが出ないので付けない）。
		const toolName = interaction?.kind === 'approval' ? (interaction.toolName ?? (hookMatches ? hookApproval.toolName : undefined)) : undefined;
		const approvalKind = toolName !== undefined && PARADIS_PLAN_APPROVAL_TOOLS.has(toolName) ? 'plan' as const : undefined;
		return {
			kind: 'agent-question', category: 'approval',
			...(content !== undefined ? { content } : {}),
			...(fromHook?.content !== undefined && fromHook.summary !== undefined ? { summary: fromHook.summary } : {}),
			...(interaction?.kind === 'approval' ? { interactionId: interaction.id } : {}),
			...(approvalKind !== undefined ? { approvalKind } : {}),
			...(origin !== undefined ? { origin } : {}),
		};
	}
	return undefined;
}
