/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Codex の承認を知らせるかどうかの台帳（shared process に 1 つ）。理由と実測した順は common/paradisCodexApprovalReview.ts。
//
// hook のバスを購読して、承認の要求が来たペインを待たせる（held）。次のどれかで知らせる（shown）:
//   - OSC 7501 の blocked（kind=permission）が届いた、またはウィンドウが確認の画面を見た（待つ時間の終わりを待たない）
//   - 会話の記録の `turn_context` に `approvals_reviewer: user` とある（自動の審査を使わない会話）
//   - 待つ上限を過ぎた（審査が長引いた・画面も OSC も読めない SSH 先や WSL のペイン）
// 承認が決着したとみなすのは、同じツールが終わった・その会話のターンが終わった・解いた後に次の要求が来たときだけ。
// ウィンドウが審査の決着を画面で見たときは知らせずに解く（released）が、見誤りかもしれないので承認は覚えておき、
// 後から確認が出たら知らせる。分からないときは必ず知らせる側に倒す。

import { FileHandle, open } from 'fs/promises';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { IParadisCodexApprovalReviewPane, PARADIS_CODEX_APPROVAL_HOLD_MS } from '../common/paradisCodexApprovalReview.js';
import { ParadisProgramState } from '../common/paradisProgramStatus.js';
import { IParadisAgentHookEvent, onParadisAgentHookEvent } from './paradisAgentHookBus.js';
import { paradisHookAgentKindForTranscript } from './paradisAgentHookOwnership.js';

/**
 * - `held`: まだ知らせない
 * - `shown`: 知らせてよい
 * - `released`: 審査の決着を画面で見て解いた（見誤りなら `shown` に戻る）
 * - `settled`: 決着した（同じツールが終わった・その会話のターンが終わった・解いた後に次の要求が来た）
 * - `lost`: 決着を確かめないまま手放した
 */
type ParadisCodexApprovalTicketState = 'held' | 'shown' | 'released' | 'settled' | 'lost';

/** 承認の要求 1 件。カードを作る側が hook の時点で受け取り、後から決着を確かめるために持つ。 */
export interface IParadisCodexApprovalTicket {
	readonly state: ParadisCodexApprovalTicketState;
}

export interface IParadisCodexApprovalReviewChange {
	readonly token: string;
	/**
	 * - `shown`: 知らせてよくなった
	 * - `prompt`: 人への確認が画面に出ているのを見た（`shown` の後でも、確かめられたときに 1 度出る）
	 * - `released`: 審査の決着を画面で見た。知らせずに作業中へ戻す
	 * - `finished`: 待っていた承認のツールが全部終わった（その hook を配っている間に出る）
	 * - `ended`: 待っていた会話が終わり、承認が残っていない（サブエージェントが止まった・ターンの終わりを会話の記録で
	 *   読んだ。ペインの状態を書く hook は続かない）
	 * - `lost`: 知らせる前に、決着を確かめないまま手放した
	 */
	readonly kind: 'shown' | 'prompt' | 'released' | 'finished' | 'ended' | 'lost';
	/** `finished`・`ended` の元の hook が、送り主を確かめられなかった。 */
	readonly ownerUnverified?: true;
}

/** ツールの呼び出しの突き合わせに使う中身。 */
interface IToolCall {
	/** 呼んだサブエージェント（hook の `agent_id`）。本会話なら undefined。 */
	readonly agentId: string | undefined;
	readonly toolName: string | undefined;
	readonly input: unknown;
}

interface IMutableTicket {
	state: ParadisCodexApprovalTicketState;
	readonly call: IToolCall;
	/** 要求の時刻。 */
	readonly at: number;
	/** この要求の待つ上限。要求ごとに持つので、後から来た承認で延びない。 */
	timer: ReturnType<typeof setTimeout> | undefined;
}

interface IPaneReview {
	/** 最後の要求の時刻（ウィンドウが見た画面が、どの要求の後のものかを見分ける）。 */
	since: number;
	phase: 'held' | 'shown' | 'released';
	/** 確認の画面・OSC で確かめたか、待つ上限を過ぎた（PC の通知は、もう一度確かめる時間を置かない）。 */
	confirmed: boolean;
	/** 待つ上限を過ぎて知らせた。 */
	overdue: boolean;
	/** 決着していない承認（古い順）。 */
	readonly tickets: IMutableTicket[];
}

/** 会話の記録の末尾から `turn_context` を探す範囲。 */
const REVIEWER_SCAN_CHUNK_BYTES = 256 * 1024;
const REVIEWER_SCAN_MAX_BYTES = 8 * 1024 * 1024;
const TURN_CONTEXT_MARK = Buffer.from('"type":"turn_context"');
const NEWLINE = 0x0a;

/**
 * ターンが終わった hook。その会話（本会話か、`agent_id` の子）の承認だけが終わる。モバイルのカードを外す範囲
 * （mobileRelay の `clearTurnApprovals`）と揃える。子エージェントは Stop を送らず、SubagentStop で終わる。
 */
const TURN_END_EVENTS: ReadonlySet<string> = new Set(['Stop', 'StopFailure', 'Interrupt', 'agent-turn-complete']);

/**
 * Codex の会話の記録の、最後の `turn_context` の `approvals_reviewer`（`user`・`auto_review`）。読めない・無いときは undefined。
 * 呼び出し側は `user` のときだけ使う（待たない）。それ以外は待つ側のまま変えない。
 */
export async function paradisReadCodexApprovalsReviewer(rolloutPath: string): Promise<string | undefined> {
	let handle: FileHandle;
	try {
		handle = await open(rolloutPath, 'r');
	} catch {
		return undefined;
	}
	try {
		let position = (await handle.stat()).size;
		let tail = Buffer.alloc(0);
		while (position > 0 && tail.length < REVIEWER_SCAN_MAX_BYTES) {
			const length = Math.min(REVIEWER_SCAN_CHUNK_BYTES, position);
			position -= length;
			const chunk = Buffer.alloc(length);
			const { bytesRead } = await handle.read(chunk, 0, length, position);
			if (bytesRead !== length) {
				return undefined;
			}
			tail = Buffer.concat([chunk, tail]);
			const mark = tail.lastIndexOf(TURN_CONTEXT_MARK);
			if (mark < 0) {
				continue;
			}
			const lineStart = tail.lastIndexOf(NEWLINE, mark);
			if (lineStart < 0 && position > 0) {
				continue; // 行の先頭がまだ読めていない
			}
			const lineEnd = tail.indexOf(NEWLINE, mark);
			const row = JSON.parse(tail.subarray(lineStart + 1, lineEnd < 0 ? undefined : lineEnd).toString('utf8')) as { readonly type?: unknown; readonly payload?: { readonly approvals_reviewer?: unknown } };
			const reviewer = row.type === 'turn_context' ? row.payload?.approvals_reviewer : undefined;
			return typeof reviewer === 'string' ? reviewer : undefined;
		}
		return undefined;
	} catch {
		return undefined;
	} finally {
		await handle.close().catch(() => undefined);
	}
}

function agentIdOf(event: IParadisAgentHookEvent): string | undefined {
	const agentId = event.payload?.agent_id;
	return typeof agentId === 'string' && agentId.length > 0 ? agentId : undefined;
}

/**
 * hook のツールの呼び出し。Bash の承認の要求にだけ、完了の hook に無い `description`・`sandbox_permissions` が付く
 * （codex-rs 0.180.0 の core/src/tools/approvals.rs）ので、比べる前に外す。ほかのツールの入力はそのまま比べる。
 */
function toolCallOf(event: IParadisAgentHookEvent): IToolCall {
	let input = event.toolInput;
	if (event.toolName === 'Bash' && typeof input === 'object' && input !== null) {
		const { description: _description, sandbox_permissions: _sandboxPermissions, ...rest } = input as Record<string, unknown>;
		input = rest;
	}
	return { agentId: agentIdOf(event), toolName: event.toolName, input };
}

export interface IParadisCodexApprovalReviewsOptions {
	readonly holdMs?: number;
	readonly now?: () => number;
	readonly readReviewer?: (rolloutPath: string) => Promise<string | undefined>;
}

/** {@link paradisCodexApprovalReviews} の実体。ペインごとに 1 つの待ちを持つ。 */
export class ParadisCodexApprovalReviews implements IDisposable {
	private readonly onDidChangeEmitter = new Emitter<IParadisCodexApprovalReviewChange>();
	readonly onDidChange: Event<IParadisCodexApprovalReviewChange> = this.onDidChangeEmitter.event;

	private readonly panes = new Map<string, IPaneReview>();
	/** Codex の hook が届いたペイン（transcript_path の無い hook を見分けるため）。 */
	private readonly codexPanes = new Set<string>();
	/** ペイン → まだ終わっていないツールの呼び出し（tool_use_id → 中身と始まった時刻）。同じ内容の呼び出しが並んでいるかを見る。 */
	private readonly openCalls = new Map<string, Map<string, { readonly call: IToolCall; readonly at: number }>>();
	/** OSC 7501 が、承認の確認を出していると知らせているペイン。 */
	private readonly promptOpen = new Set<string>();
	private readonly ticketsByEvent = new WeakMap<IParadisAgentHookEvent, IParadisCodexApprovalTicket>();
	private readonly hookListener: IDisposable;
	private readonly now: () => number;
	private readonly readReviewer: (rolloutPath: string) => Promise<string | undefined>;
	private waitReader: ((token: string) => boolean) | undefined;
	/** 待つ上限。0 以下なら待たない（テストで変える）。 */
	holdMs: number;

	constructor(hooks: Event<IParadisAgentHookEvent>, options: IParadisCodexApprovalReviewsOptions = {}) {
		this.holdMs = options.holdMs ?? PARADIS_CODEX_APPROVAL_HOLD_MS;
		this.now = options.now ?? Date.now;
		this.readReviewer = options.readReviewer ?? paradisReadCodexApprovalsReviewer;
		this.hookListener = hooks(event => this.noteHook(event));
	}

	/** ペインの状態がいま許可待ちかを答える口（ParadisAgentBrowserService が入れる）。 */
	setWaitReader(reader: (token: string) => boolean): IDisposable {
		this.waitReader = reader;
		return toDisposable(() => {
			if (this.waitReader === reader) {
				this.waitReader = undefined;
			}
		});
	}

	/** このペインの許可待ちを、まだ知らせないか。 */
	isHeld(token: string): boolean {
		return this.panes.get(token)?.phase === 'held';
	}

	/** このペインの許可待ちが、人の対応を待っていると確かめられたか（{@link IPaneReview.confirmed}）。 */
	isConfirmed(token: string): boolean {
		const pane = this.panes.get(token);
		return this.promptOpen.has(token) || (pane?.phase === 'shown' && pane.confirmed);
	}

	/** 待たせている間だけ、待ち始めた時刻と残りの長さ。 */
	holdOf(token: string): { readonly since: number; readonly waitMs: number } | undefined {
		const pane = this.panes.get(token);
		if (pane?.phase !== 'held') {
			return undefined;
		}
		const elapsed = this.now() - pane.tickets[0].at;
		return { since: pane.since, waitMs: Math.max(0, this.holdMs - Math.max(0, elapsed)) };
	}

	/** その hook の承認の札（Codex の承認の要求でなければ undefined）。 */
	ticketOf(event: IParadisAgentHookEvent): IParadisCodexApprovalTicket | undefined {
		return this.ticketsByEvent.get(event);
	}

	/** ウィンドウに画面を見てもらうペイン。 */
	screenPanes(): readonly IParadisCodexApprovalReviewPane[] {
		const result: IParadisCodexApprovalReviewPane[] = [];
		for (const [token, pane] of this.panes) {
			if (pane.phase !== 'shown' || pane.overdue) {
				result.push({ token, since: pane.since, phase: pane.phase === 'shown' ? 'overdue' : pane.phase });
			}
		}
		return result;
	}

	/** ウィンドウが、人への確認が画面に出ているのを見た。 */
	notePromptOnScreen(token: string, since: number): boolean {
		const pane = this.panes.get(token);
		if (pane === undefined || pane.since !== since) {
			return false;
		}
		this.show(token, pane, 'prompt');
		return true;
	}

	/** ウィンドウが、審査の表示が消えて作業を続けているのを見た。 */
	noteSettledOnScreen(token: string, since: number): boolean {
		const pane = this.panes.get(token);
		if (pane === undefined || pane.since !== since || pane.phase === 'released' || (pane.phase === 'shown' && !pane.overdue) || this.promptOpen.has(token)) {
			return false;
		}
		pane.phase = 'released';
		pane.confirmed = false;
		pane.overdue = false;
		this.setTicketStates(pane, 'released');
		this.onDidChangeEmitter.fire({ token, kind: 'released' });
		return true;
	}

	/**
	 * Codex が OSC 7501 で書いた状態。`blocked` は確認が画面に出た印なので、待つ時間の終わりを待たずに知らせる。
	 * `working` は審査中にも出たままなので、確認が無い証拠には使わない。
	 * @returns 承認の確認が出たと分かったか
	 */
	noteProgramStatus(token: string, state: ParadisProgramState, kind: string | undefined): boolean {
		if (state !== 'blocked' || (kind !== undefined && kind !== 'permission')) {
			this.promptOpen.delete(token);
			return false;
		}
		const pane = this.panes.get(token);
		if (kind === undefined && pane === undefined) {
			return false; // 0.163 は許可と質問を区別しない。承認の要求が来ているときだけ使う
		}
		this.promptOpen.add(token);
		if (pane !== undefined) {
			this.show(token, pane, 'prompt');
		}
		return true;
	}

	/**
	 * 本会話のターンが終わったと、hook ではなく会話の記録から分かった（使用量の上限・中断・承認の拒否）。サブエージェントの
	 * 承認は待ち続ける。
	 * @param endedAt 終わった時刻。記録は遅れて読む（開き直したときは過去のターンも読む）ので、それより後の要求は残す
	 */
	noteTurnEnded(token: string, endedAt: number): void {
		if (this.settleTurn(token, undefined, endedAt)?.tickets.length === 0) {
			this.finish(token);
			this.onDidChangeEmitter.fire({ token, kind: 'ended' });
		}
	}

	/** ペインの記録を捨てる（端末・CLI の終了、ペインの片付け）。 */
	forget(token: string): void {
		this.finish(token);
		this.codexPanes.delete(token);
		this.promptOpen.delete(token);
		this.openCalls.delete(token);
	}

	dispose(): void {
		this.hookListener.dispose();
		for (const token of [...this.panes.keys()]) {
			this.finish(token);
		}
		this.onDidChangeEmitter.dispose();
	}

	private noteHook(event: IParadisAgentHookEvent): void {
		const { token } = event;
		if (event.event === 'TerminalExit') {
			this.forget(token);
			return;
		}
		if (event.agentKind !== undefined) {
			return; // Antigravity CLI・OpenCode など、名乗った CLI
		}
		if (event.transcriptPath !== undefined && event.transcriptPath.length > 0) {
			if (paradisHookAgentKindForTranscript(event.transcriptPath) !== 'codex') {
				const held = this.isHeld(token);
				this.finish(token, 'lost');
				this.forget(token);
				if (held) {
					this.onDidChangeEmitter.fire({ token, kind: 'lost' });
				}
				return;
			}
			this.codexPanes.add(token);
		}
		if (!this.codexPanes.has(token)) {
			return;
		}
		if (event.event === 'PermissionRequest') {
			if (event.toolName !== 'AskUserQuestion' && this.holdMs > 0) {
				this.begin(event);
			}
			return;
		}
		if (event.event === 'SessionEnd') {
			this.finish(token);
			this.openCalls.delete(token);
		} else if (TURN_END_EVENTS.has(event.event) || (event.event === 'SubagentStop' && agentIdOf(event) !== undefined)) {
			this.endTurn(event);
		} else if (event.event === 'PostToolUse' || event.event === 'PostToolUseFailure' || event.event === 'PermissionDenied') {
			this.settleTool(event);
		} else if (event.event === 'PreToolUse' && event.toolUseId !== undefined) {
			let calls = this.openCalls.get(token);
			if (calls === undefined) {
				calls = new Map();
				this.openCalls.set(token, calls);
			}
			calls.set(event.toolUseId, { call: toolCallOf(event), at: this.now() });
		}
	}

	private begin(event: IParadisAgentHookEvent): void {
		const { token } = event;
		let pane = this.panes.get(token);
		// 前の待ちはもう終わっている（知らせずに解いた、または知らせた後に作業中へ戻った）
		if (pane !== undefined && (pane.phase === 'released' || (pane.phase === 'shown' && this.waitReader?.(token) === false))) {
			this.finish(token);
			pane = undefined;
		}
		const now = this.now();
		const ticket: IMutableTicket = { state: 'held', call: toolCallOf(event), at: now, timer: undefined };
		if (pane === undefined) {
			pane = { since: now, phase: 'held', confirmed: false, overdue: false, tickets: [] };
			this.panes.set(token, pane);
		}
		pane.tickets.push(ticket);
		this.ticketsByEvent.set(event, ticket);
		if (pane.phase === 'shown') {
			ticket.state = 'shown'; // 人の答えを待っている間に重なった承認
			return;
		}
		if (this.promptOpen.has(token)) {
			this.show(token, pane, 'prompt');
			return;
		}
		pane.since = now;
		const current = pane;
		ticket.timer = setTimeout(() => this.show(token, current, 'overdue'), this.holdMs);
		// 接続先の記録は手元に無い（パスが同じでも別の機械のもの）
		if (event.transcriptPath !== undefined && event.remoteHostId === undefined) {
			const since = pane.since;
			void this.readReviewer(event.transcriptPath).then(reviewer => {
				if (reviewer === 'user' && this.panes.get(token) === current && current.phase === 'held' && current.since === since) {
					this.show(token, current, 'user');
				}
			}, () => undefined);
		}
	}

	private show(token: string, pane: IPaneReview, reason: 'prompt' | 'overdue' | 'user'): void {
		const already = pane.phase === 'shown';
		if (already && (reason !== 'prompt' || (pane.confirmed && !pane.overdue))) {
			return;
		}
		pane.phase = 'shown';
		pane.confirmed = reason !== 'user';
		pane.overdue = reason === 'overdue';
		this.setTicketStates(pane, 'shown');
		if (!already) {
			this.onDidChangeEmitter.fire({ token, kind: 'shown' });
		}
		if (reason === 'prompt') {
			this.onDidChangeEmitter.fire({ token, kind: 'prompt' });
		}
	}

	/**
	 * 終わったツールの承認を外す。PermissionRequest に tool_use_id が無いので、呼んだ会話・ツールの名前・入力で突き合わせる。
	 * 1 つの呼び出しが承認を 2 回求めることがある（実行と通信）ので、同じ内容の呼び出しがほかに動いていなければ全部外す。
	 * ほかにも動いていれば、どちらの承認か分からないので、動いている数だけ古い方から残す（待つ上限を早い方から数える）。
	 */
	private settleTool(event: IParadisAgentHookEvent): void {
		const { token } = event;
		const call = toolCallOf(event);
		const calls = this.openCalls.get(token);
		const known = event.toolUseId !== undefined && calls?.delete(event.toolUseId) === true;
		const pane = this.panes.get(token);
		const matching = pane?.tickets.filter(ticket => equals(ticket.call, call)) ?? [];
		if (pane === undefined || matching.length === 0) {
			return;
		}
		const running = [...calls?.values() ?? []].filter(other => equals(other.call, call)).length;
		this.settleTickets(pane, matching.slice(matching.length - Math.max(0, (known ? matching.length : 1) - running)));
		if (pane.tickets.length === 0) {
			this.finishWith(event, 'finished');
		}
	}

	/** 1 つの会話（本会話か、`agent_id` の子）のターンが終わった。ほかの会話の承認は待ち続ける。 */
	private endTurn(event: IParadisAgentHookEvent): void {
		const pane = this.settleTurn(event.token, agentIdOf(event));
		if (pane?.tickets.length === 0 && event.event === 'SubagentStop') {
			this.finishWith(event, 'ended');
		} else if (pane?.tickets.length === 0) {
			this.finish(event.token);
		}
	}

	private settleTurn(token: string, agentId: string | undefined, endedAt = Infinity): IPaneReview | undefined {
		const calls = this.openCalls.get(token);
		for (const [id, { call, at }] of calls ?? []) {
			if (call.agentId === agentId && at <= endedAt) {
				calls!.delete(id);
			}
		}
		const pane = this.panes.get(token);
		if (pane !== undefined) {
			this.settleTickets(pane, pane.tickets.filter(ticket => ticket.call.agentId === agentId && ticket.at <= endedAt));
		}
		return pane;
	}

	private finishWith(event: IParadisAgentHookEvent, kind: 'finished' | 'ended'): void {
		this.finish(event.token);
		this.onDidChangeEmitter.fire({ token: event.token, kind, ...(event.ownerUnverified ? { ownerUnverified: true } : {}) });
	}

	private finish(token: string, state: 'settled' | 'lost' = 'settled'): void {
		const pane = this.panes.get(token);
		if (pane !== undefined) {
			this.setTicketStates(pane, state);
			this.panes.delete(token);
		}
	}

	private settleTickets(pane: IPaneReview, settled: readonly IMutableTicket[]): void {
		for (const ticket of settled) {
			this.setTicketState(ticket, 'settled');
			pane.tickets.splice(pane.tickets.indexOf(ticket), 1);
		}
	}

	private setTicketStates(pane: IPaneReview, state: ParadisCodexApprovalTicketState): void {
		for (const ticket of pane.tickets) {
			this.setTicketState(ticket, state);
		}
	}

	/** 待っていない承認に、上限の時計は要らない。 */
	private setTicketState(ticket: IMutableTicket, state: ParadisCodexApprovalTicketState): void {
		ticket.state = state;
		if (ticket.timer !== undefined) {
			clearTimeout(ticket.timer);
			ticket.timer = undefined;
		}
	}
}

/** shared process に 1 つの台帳。hook のバスと同じく、読み込んだ時点から生きている。 */
export const paradisCodexApprovalReviews = new ParadisCodexApprovalReviews(onParadisAgentHookEvent);
