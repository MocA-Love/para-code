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
// 知らせずに終えるのは、ツールが終わった・ターンが終わった・ウィンドウが審査の決着を画面で見たときだけ。
// 分からないときは必ず知らせる側に倒す。

import { FileHandle, open } from 'fs/promises';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IParadisCodexApprovalReviewPane, PARADIS_CODEX_APPROVAL_HOLD_MS } from '../common/paradisCodexApprovalReview.js';
import { ParadisProgramState } from '../common/paradisProgramStatus.js';
import { IParadisAgentHookEvent, onParadisAgentHookEvent } from './paradisAgentHookBus.js';
import { paradisHookAgentKindForTranscript } from './paradisAgentHookOwnership.js';

/** 承認の要求 1 件。カードを作る側が hook の時点で受け取り、後から決着を確かめるために持つ。 */
export interface IParadisCodexApprovalTicket {
	readonly state: 'held' | 'shown' | 'settled';
}

export interface IParadisCodexApprovalReviewChange {
	readonly token: string;
	/**
	 * - `shown`: 知らせてよくなった
	 * - `prompt`: 人への確認が画面に出ているのを見た（`shown` の後でも、確かめられたときに 1 度出る）
	 * - `released`: 審査の決着を画面で見た。知らせずに作業中へ戻す
	 * - `finished`: 待っていた承認のツールが全部終わった（その hook を配っている間に出る）
	 */
	readonly kind: 'shown' | 'prompt' | 'released' | 'finished';
	/** `finished` の元の hook が、送り主を確かめられなかった。 */
	readonly ownerUnverified?: true;
}

interface IMutableTicket {
	state: 'held' | 'shown' | 'settled';
	readonly toolName: string | undefined;
	readonly command: string | undefined;
}

interface IPaneReview {
	/** 今の待ちの最初の要求の時刻。要求が続いても、上限の 2 倍より先へは延ばさない。 */
	readonly first: number;
	since: number;
	phase: 'held' | 'shown' | 'released';
	/** 確認の画面・OSC で確かめたか、待つ上限を過ぎた（PC の通知は、もう一度確かめる時間を置かない）。 */
	confirmed: boolean;
	/** 待つ上限を過ぎて知らせた。 */
	overdue: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
	readonly tickets: IMutableTicket[];
}

/** 会話の記録の末尾から `turn_context` を探す範囲。 */
const REVIEWER_SCAN_CHUNK_BYTES = 256 * 1024;
const REVIEWER_SCAN_MAX_BYTES = 8 * 1024 * 1024;
const TURN_CONTEXT_MARK = Buffer.from('"type":"turn_context"');
const NEWLINE = 0x0a;

/** これらの hook が来たら、待っていた承認はもう無い。 */
const TURN_BOUNDARY_EVENTS: ReadonlySet<string> = new Set(['Stop', 'StopFailure', 'SessionEnd', 'Interrupt', 'TerminalExit']);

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

function commandOf(toolInput: unknown): string | undefined {
	const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as { readonly command?: unknown }).command : undefined;
	return typeof command === 'string' ? command : undefined;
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
		return pane?.phase === 'held' ? { since: pane.since, waitMs: Math.max(0, this.deadlineOf(pane) - this.now()) } : undefined;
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
		this.stopTimer(pane);
		pane.phase = 'released';
		pane.confirmed = false;
		pane.overdue = false;
		this.settleTickets(pane);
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

	/** ペインの記録を捨てる（端末の終了・ペインの片付け）。 */
	forget(token: string): void {
		this.finish(token);
		this.codexPanes.delete(token);
		this.promptOpen.delete(token);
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
				this.forget(token);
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
		const pane = this.panes.get(token);
		if (pane === undefined) {
			return;
		}
		if (TURN_BOUNDARY_EVENTS.has(event.event)) {
			this.finish(token);
		} else if (event.event === 'PostToolUse' || event.event === 'PostToolUseFailure' || event.event === 'PermissionDenied') {
			this.settleTool(token, pane, event);
		} else if (event.event === 'PreToolUse' && pane.phase === 'released') {
			this.finish(token);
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
		const ticket: IMutableTicket = { state: 'held', toolName: event.toolName, command: commandOf(event.toolInput) };
		if (pane === undefined) {
			pane = { first: now, since: now, phase: 'held', confirmed: false, overdue: false, timer: undefined, tickets: [] };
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
		this.stopTimer(pane);
		const current = pane;
		pane.timer = setTimeout(() => {
			current.timer = undefined;
			if (this.panes.get(token) === current && current.phase === 'held') {
				this.show(token, current, 'overdue');
			}
		}, Math.max(0, this.deadlineOf(pane) - now));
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

	private deadlineOf(pane: IPaneReview): number {
		return Math.min(pane.since + this.holdMs, pane.first + 2 * this.holdMs);
	}

	private show(token: string, pane: IPaneReview, reason: 'prompt' | 'overdue' | 'user'): void {
		const already = pane.phase === 'shown';
		if (already && (reason !== 'prompt' || (pane.confirmed && !pane.overdue))) {
			return;
		}
		this.stopTimer(pane);
		pane.phase = 'shown';
		pane.confirmed = reason !== 'user';
		pane.overdue = reason === 'overdue';
		for (const ticket of pane.tickets) {
			if (ticket.state === 'held') {
				ticket.state = 'shown';
			}
		}
		if (!already) {
			this.onDidChangeEmitter.fire({ token, kind: 'shown' });
		}
		if (reason === 'prompt') {
			this.onDidChangeEmitter.fire({ token, kind: 'prompt' });
		}
	}

	/** 終わったツールの承認を外す（PermissionRequest に tool_use_id が無いので、ツールの名前とコマンドで突き合わせる）。 */
	private settleTool(token: string, pane: IPaneReview, event: IParadisAgentHookEvent): void {
		const command = commandOf(event.toolInput);
		const index = pane.tickets.findIndex(ticket => ticket.toolName === event.toolName && ticket.command === command);
		if (index >= 0) {
			pane.tickets.splice(index, 1)[0].state = 'settled';
		}
		if (pane.tickets.length === 0) {
			this.finish(token);
			this.onDidChangeEmitter.fire({ token, kind: 'finished', ...(event.ownerUnverified ? { ownerUnverified: true } : {}) });
		}
	}

	private finish(token: string): void {
		const pane = this.panes.get(token);
		if (pane === undefined) {
			return;
		}
		this.stopTimer(pane);
		this.settleTickets(pane);
		this.panes.delete(token);
	}

	private settleTickets(pane: IPaneReview): void {
		for (const ticket of pane.tickets.splice(0)) {
			ticket.state = 'settled';
		}
	}

	private stopTimer(pane: IPaneReview): void {
		if (pane.timer !== undefined) {
			clearTimeout(pane.timer);
			pane.timer = undefined;
		}
	}
}

/** shared process に 1 つの台帳。hook のバスと同じく、読み込んだ時点から生きている。 */
export const paradisCodexApprovalReviews = new ParadisCodexApprovalReviews(onParadisAgentHookEvent);
