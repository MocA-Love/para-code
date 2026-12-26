/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusStore, paradisAggregateAgentStatus, paradisSortAgentStatuses } from '../common/paradisWorkspaceSwitch.js';

/** 全スコープで共有する空の結果。キャスト経由の書き込みで汚染されないよう凍結しておく */
const EMPTY_BREAKDOWN: readonly ParadisAgentStatus[] = Object.freeze([]);
const EMPTY_ISSUE_URLS: readonly string[] = Object.freeze([]);
const EMPTY_WAIT_TOKENS: readonly string[] = Object.freeze([]);

/**
 * IParadisAgentStatusStore の実装 (単純なインメモリストア)。
 * 書き込み元は electron-browser のポーラー (paradisAgentStatus.contribution.ts)。
 * Web ビルドではポーラーが存在しないため常に空 = 状態表示なし、で安全に成立する。
 *
 * 保持するのはスコープ内の内訳のみで、代表値 (getScopeStatus) は内訳から導出する。
 * 2つを別々に持つと、集約の基準がストアとポーラーで二重定義になり得るため。
 */
export class ParadisAgentStatusStore extends Disposable implements IParadisAgentStatusStore {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeAgentStatuses = this._register(new Emitter<void>());
	readonly onDidChangeAgentStatuses = this._onDidChangeAgentStatuses.event;

	private _breakdowns = new Map<string, ParadisAgentStatus[]>();
	private _statuses = new Map<string, ParadisAgentStatus>();
	private _instanceStatuses = new Map<number, ParadisAgentStatus>();
	private _agentInstanceIds = new Set<number>();
	/** review を既読にして状態から外したインスタンス（次の状態が届くまで覚える）。 */
	private _acknowledgedReviews = new Set<number>();
	/** 止まって次の指示を待っているために状態が消えているインスタンス（許可の拒否。完了ではない）。 */
	private _stoppedForUser = new Set<number>();
	/**
	 * hook 以外の根拠（記録ファイルの探索）でセッションが確定しているペイン。
	 * インスタンスIDではなくペイントークンで持つのは、ターミナルを開き直しても同じ
	 * ペインだと分かる識別子がこちらだけだからで、書き込み側の変換も要らなくなる。
	 */
	private _discoveredAgentPaneTokens = new Set<string>();
	/** スコープ (worktree/repository の stateKey) → 検出済み Issue URL (出現順)。 */
	private _issueUrls = new Map<string, readonly string[]>();
	/** スコープ → 許可待ち・質問中のペインのトークン（「要対応を消す」用）。 */
	private _waitTokens = new Map<string, readonly string[]>();
	/** 失敗で終わった確認待ちのインスタンスと、スコープごとの数。 */
	private _failedInstances = new Set<number>();
	private _failedCounts = new Map<string, number>();

	/** Codex の承認の審査を待っているインスタンス（{@link isAwaitingApprovalReview}）。 */
	private _approvalReviews: ReadonlySet<number> = new Set();

	/** batchUpdates の入れ子の深さと、その間に出そうとした変化通知。 */
	private _batchDepth = 0;
	private _changedInBatch = false;

	batchUpdates(update: () => void): void {
		this._batchDepth++;
		try {
			update();
		} finally {
			this._batchDepth--;
			if (this._batchDepth === 0 && this._changedInBatch) {
				this._changedInBatch = false;
				this._onDidChangeAgentStatuses.fire();
			}
		}
	}

	private _fireChanged(): void {
		if (this._batchDepth > 0) {
			this._changedInBatch = true;
			return;
		}
		this._onDidChangeAgentStatuses.fire();
	}

	getScopeStatus(stateKey: string): ParadisAgentStatus | undefined {
		return this._statuses.get(stateKey);
	}

	getScopeBreakdown(stateKey: string): readonly ParadisAgentStatus[] {
		return this._breakdowns.get(stateKey) ?? EMPTY_BREAKDOWN;
	}

	getScopeIssueUrls(stateKey: string): readonly string[] {
		return this._issueUrls.get(stateKey) ?? EMPTY_ISSUE_URLS;
	}

	getScopeWaitTokens(stateKey: string): readonly string[] {
		return this._waitTokens.get(stateKey) ?? EMPTY_WAIT_TOKENS;
	}

	setScopeWaitTokens(tokens: ReadonlyMap<string, readonly string[]>): void {
		const next = new Map([...tokens].filter(([, value]) => value.length > 0).map(([key, value]) => [key, Object.freeze([...value].sort())] as const));
		const unchanged = this._waitTokens.size === next.size && [...next].every(([key, value]) => {
			const previous = this._waitTokens.get(key);
			return previous !== undefined && previous.length === value.length && previous.every((token, index) => token === value[index]);
		});
		if (unchanged) {
			return;
		}
		this._waitTokens = next;
		this._fireChanged();
	}

	getInstanceStatus(instanceId: number): ParadisAgentStatus | undefined {
		return this._instanceStatuses.get(instanceId);
	}

	isAwaitingApprovalReview(instanceId: number): boolean {
		return this._approvalReviews.has(instanceId);
	}

	setApprovalReviews(instanceIds: ReadonlySet<number>): void {
		if (this._approvalReviews.size === instanceIds.size && [...instanceIds].every(id => this._approvalReviews.has(id))) {
			return;
		}
		this._approvalReviews = new Set(instanceIds);
		this._fireChanged();
	}

	wasReviewAcknowledged(instanceId: number): boolean {
		return this._acknowledgedReviews.has(instanceId);
	}

	wasStoppedForUser(instanceId: number): boolean {
		return this._stoppedForUser.has(instanceId);
	}

	isInstanceFailed(instanceId: number): boolean {
		return this._failedInstances.has(instanceId);
	}

	getScopeFailedCount(stateKey: string): number {
		return this._failedCounts.get(stateKey) ?? 0;
	}

	setFailedStates(instanceIds: ReadonlySet<number>, scopeCounts: ReadonlyMap<string, number>): void {
		const counts = new Map([...scopeCounts].filter(([, count]) => count > 0));
		const unchanged = this._failedInstances.size === instanceIds.size && [...instanceIds].every(id => this._failedInstances.has(id))
			&& this._failedCounts.size === counts.size && [...counts].every(([key, count]) => this._failedCounts.get(key) === count);
		if (unchanged) {
			return;
		}
		this._failedInstances = new Set(instanceIds);
		this._failedCounts = counts;
		this._fireChanged();
	}

	isAgentInstance(instanceId: number): boolean {
		return this._agentInstanceIds.has(instanceId);
	}

	hasDiscoveredAgentSession(paneToken: string): boolean {
		return this._discoveredAgentPaneTokens.has(paneToken);
	}

	setDiscoveredAgentPaneTokens(paneTokens: ReadonlySet<string>): void {
		if (this._discoveredAgentPaneTokens.size === paneTokens.size && [...paneTokens].every(token => this._discoveredAgentPaneTokens.has(token))) {
			return;
		}
		this._discoveredAgentPaneTokens = new Set(paneTokens);
		this._fireChanged();
	}

	setScopeBreakdowns(breakdowns: ReadonlyMap<string, readonly ParadisAgentStatus[]>): void {
		// 比較は整列後の値どうしで行う (保持する側だけを整列すると、同じ内容でも
		// 並びの違いで毎回「変化あり」と判定されてしまう)
		const sorted = new Map([...breakdowns].map(([key, value]) => [key, paradisSortAgentStatuses(value)] as const));
		// 変化がある時だけイベントを発火 (2秒ポーリングのたびに再描画しない)
		const unchanged = this._breakdowns.size === sorted.size && [...sorted].every(([key, value]) => {
			const previous = this._breakdowns.get(key);
			return previous !== undefined && previous.length === value.length && previous.every((status, index) => status === value[index]);
		});
		if (unchanged) {
			return;
		}
		this._breakdowns = new Map(sorted);
		this._statuses = new Map();
		for (const [key, value] of this._breakdowns) {
			const aggregated = paradisAggregateAgentStatus(value);
			if (aggregated !== undefined) {
				this._statuses.set(key, aggregated);
			}
		}
		this._fireChanged();
	}

	setInstanceStates(statuses: Map<number, ParadisAgentStatus>, agentInstanceIds: Set<number>, acknowledgedInstanceIds?: ReadonlySet<number>, stoppedForUserInstanceIds?: ReadonlySet<number>): void {
		// 状態の変化を知らせる前に入れ替える（受け側は状態の消滅と同じ回にこれを見る）
		const stoppedForUser = new Set([...stoppedForUserInstanceIds ?? []].filter(instanceId => !statuses.has(instanceId)));
		const stoppedChanged = stoppedForUser.size !== this._stoppedForUser.size || [...stoppedForUser].some(instanceId => !this._stoppedForUser.has(instanceId));
		this._stoppedForUser = stoppedForUser;
		let acknowledgedChanged = stoppedChanged;
		for (const instanceId of statuses.keys()) {
			acknowledgedChanged = this._acknowledgedReviews.delete(instanceId) || acknowledgedChanged;
		}
		for (const instanceId of acknowledgedInstanceIds ?? []) {
			if (!this._acknowledgedReviews.has(instanceId)) {
				this._acknowledgedReviews.add(instanceId);
				acknowledgedChanged = true;
			}
		}
		// setScopeStatuses と同じく、変化がある時だけイベントを発火する
		const statusesUnchanged = this._instanceStatuses.size === statuses.size && [...statuses].every(([key, value]) => this._instanceStatuses.get(key) === value);
		const agentsUnchanged = this._agentInstanceIds.size === agentInstanceIds.size && [...agentInstanceIds].every(id => this._agentInstanceIds.has(id));
		if (statusesUnchanged && agentsUnchanged) {
			if (acknowledgedChanged) {
				this._fireChanged();
			}
			return;
		}
		this._instanceStatuses = new Map(statuses);
		this._agentInstanceIds = new Set(agentInstanceIds);
		this._fireChanged();
	}

	setScopeIssueUrls(issueUrls: ReadonlyMap<string, ReadonlySet<string>>): void {
		const next = new Map([...issueUrls].map(([key, urls]) => [key, Object.freeze([...urls])] as const));
		// 変化がある時だけイベントを発火する (setScopeBreakdowns と同じ作法)
		const unchanged = this._issueUrls.size === next.size && [...next].every(([key, value]) => {
			const previous = this._issueUrls.get(key);
			return previous !== undefined && previous.length === value.length && previous.every((url, index) => url === value[index]);
		});
		if (unchanged) {
			return;
		}
		this._issueUrls = next;
		this._fireChanged();
	}
}
