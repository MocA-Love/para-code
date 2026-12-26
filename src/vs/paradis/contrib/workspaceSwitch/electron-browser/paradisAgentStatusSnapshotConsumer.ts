/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisAgentStatusSnapshot, ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisAgentTokenScopeMemory, paradisShouldClearAgentStatusAfterPollFailures } from '../../agentBrowser/common/paradisAgentStatusStale.js';
import { IParadisAgentStatusSnapshotService } from '../../agentBrowser/electron-browser/paradisAgentStatusSnapshotService.js';
import { IParadisTerminalScopeRoot, paradisResolveInitialCwdScope } from '../common/paradisTerminalProcessScope.js';
import { IParadisAgentStatusStore, IParadisTerminalScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService, paradisScopeRootPath, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';

export interface IParadisAgentStatusSnapshotConsumerOptions {
	readonly snapshotService: IParadisAgentStatusSnapshotService;
	readonly paneTokenService: IParadisPaneTokenService;
	readonly terminalScopeService: IParadisTerminalScopeService;
	readonly workspaceSwitchService: IParadisWorkspaceSwitchService;
	readonly worktreeService: IParadisWorktreeService;
	readonly remoteAgentService: IRemoteAgentService;
	readonly statusStore: IParadisAgentStatusStore;
	readonly acknowledgePaneStatus: (token: string) => void;
	readonly logPollFailure: (error: unknown) => void;
	readonly isWindowFocused: () => boolean;
	/** そのターミナルにフォーカスがあるか。共通ターミナルの完了を既読にしてよいかの判定に使う。 */
	readonly isTerminalFocused?: (instanceId: number) => boolean;
}

/**
 * Applies the renderer singleton's atomic snapshots to the Workspaces status stores. Transport
 * scheduling belongs to the producer; this class retains only projection and stale-view state.
 */
export class ParadisAgentStatusSnapshotConsumer extends Disposable {
	private readonly _tokenScopeMemory = new ParadisAgentTokenScopeMemory();
	private _latestSnapshot: IParadisAgentStatusSnapshot | undefined;
	private _consecutivePollFailures = 0;
	private _disposed = false;

	constructor(private readonly _options: IParadisAgentStatusSnapshotConsumerOptions) {
		super();
		this._register(this._options.workspaceSwitchService.onDidSwitchScope(() => {
			if (this._latestSnapshot !== undefined) {
				this._projectSnapshot(this._latestSnapshot);
			}
			this._options.snapshotService.requestRefresh();
		}));
		this._register(this._options.snapshotService.subscribe(outcome => {
			if (outcome.snapshot !== undefined) {
				this._latestSnapshot = outcome.snapshot;
				this._consecutivePollFailures = 0;
				this._projectSnapshot(outcome.snapshot);
			} else {
				this._handlePollFailure(outcome.error);
			}
		}));
	}

	requestRefresh(): void {
		if (!this._disposed) {
			this._options.snapshotService.requestRefresh();
		}
	}

	override dispose(): void {
		if (this._disposed) {
			return;
		}
		this._disposed = true;
		super.dispose();
	}

	private _handlePollFailure(error: unknown): void {
		this._options.logPollFailure(error);
		this._consecutivePollFailures++;
		if (paradisShouldClearAgentStatusAfterPollFailures(this._consecutivePollFailures)) {
			this._latestSnapshot = undefined;
			// 通常の取得と同じく、全部消し終えてから変化の通知を1回だけ出させる。
			const clear = () => {
				this._options.statusStore.setScopeBreakdowns(new Map());
				this._options.statusStore.setInstanceStates(new Map(), new Set());
				this._options.statusStore.setScopeIssueUrls(new Map());
				this._options.statusStore.setScopeWaitTokens?.(new Map());
				this._options.statusStore.setFailedStates?.(new Set(), new Map());
				this._options.statusStore.setApprovalReviews?.(new Set());
			};
			if (this._options.statusStore.batchUpdates !== undefined) {
				this._options.statusStore.batchUpdates(clear);
			} else {
				clear();
			}
		}
	}

	private _resolveStateKeyByCwd(cwd: string | undefined): string | undefined {
		if (cwd === undefined || cwd.length === 0) {
			return undefined;
		}
		// ターミナル側 (paradisTerminalScope.contribution.ts) と同じ突き合わせに揃える。
		// 素朴な startsWith(root + sep) は sep をこのウィンドウの OS で決め打ちするため、
		// Windows クライアント（sep === '\\'）から Linux 接続先の cwd（'/' 区切り）を
		// 突き合わせると常に不一致になる。normalize を通す paradisResolveInitialCwdScope は
		// 両辺に同じ変換をかけるので、この向き（POSIX クライアント→Windows 接続先を除く）は
		// 一致する（逆方向・Windows クライアント→Windows 以外の接続先はこの関数の対象外の
		// ままで、既存の制約であり今回の変更で悪化はしていない）。
		const roots: IParadisTerminalScopeRoot[] = [];
		const connectedAuthority = this._options.remoteAgentService.getConnection()?.remoteAuthority;
		for (const repository of this._options.workspaceSwitchService.repositories) {
			const repositoryRoot = paradisScopeRootPath(repository.uri, connectedAuthority);
			if (repositoryRoot !== undefined) {
				roots.push({ root: repositoryRoot, stateKey: repository.id });
			}
			for (const worktree of this._options.worktreeService.getWorktrees(repository.id)) {
				const worktreeRoot = worktree.missing ? undefined : paradisScopeRootPath(worktree.uri, connectedAuthority);
				if (worktreeRoot !== undefined) {
					roots.push({ root: worktreeRoot, stateKey: paradisWorktreeStateKey(worktree.uri) });
				}
			}
		}
		return paradisResolveInitialCwdScope(cwd, roots);
	}

	private _projectSnapshot(snapshot: IParadisAgentStatusSnapshot): void {
		const statuses = snapshot.paneStatuses;
		this._tokenScopeMemory.prune(new Set(statuses.map(status => status.token)));
		const activeStateKey = this._options.workspaceSwitchService.activeStateKey;
		const scopeBreakdowns = new Map<string, ParadisAgentStatus[]>();
		/** スコープ → 許可待ち・質問中のペインのトークン（「要対応を消す」で消す相手。内訳と同じ数え方）。 */
		const scopeWaitTokens = new Map<string, string[]>();
		const scopeFailedCounts = new Map<string, number>();
		const failedInstances = new Set<number>();
		const approvalReviews = new Set<number>();
		const instanceStatuses = new Map<number, ParadisAgentStatus>();
		/** この回に review を既読にして状態から外したインスタンス（取得失敗で消えたのと見分けるため）。 */
		const acknowledgedInstances = new Set<number>();
		const agentInstanceIds = new Set<number>();
		/**
		 * スコープ (stateKey) → 検出済み Issue URL。cwd 最長一致・記憶されたスコープ経由の
		 * 曖昧な解決では紐付けない（誤ったスペースにIssueが出ることの実害は、実行状態ドットの
		 * 誤表示より大きい — ユーザーが実際に開くリンクだから）。instance 経由でスコープが
		 * 直接 'managed' に解決できた時だけ採用する。
		 */
		const scopeIssueUrls = new Map<string, Set<string>>();
		for (const token of snapshot.agentHookTokens) {
			const instanceId = this._options.paneTokenService.getInstanceForToken(token);
			if (instanceId !== undefined) {
				agentInstanceIds.add(instanceId);
			}
		}
		// Issueマークは「稼働中(working等)か」ではなく「そのペインがまだ生きているか」で出す
		// (フィードバック対応: 起動中のエージェントが一時的にアイドルになるとマークが消えるのは
		// 分かりにくい)。agentHookTokenIssueUrls は agentHookTokens と同じ寿命 (ペイン終了時のみ
		// 消える) を持つため、稼働中/アイドル中を問わずここで一括して解決する。誤帰属防止の
		// ガードは維持: instance 経由でスコープが直接 'managed' に解決できた時だけ採用する
		// (cwd最長一致・記憶されたスコープ経由では紐付けない)。
		for (const entry of snapshot.agentHookTokenIssueUrls ?? []) {
			const instanceId = this._options.paneTokenService.getInstanceForToken(entry.token);
			if (instanceId === undefined) {
				continue;
			}
			const scope = this._options.terminalScopeService.resolveScope(instanceId);
			// 共通ターミナルは「今のスペース」と答えるが持ち主ではない。紐付けると、切り替えた先の
			// スペースに別の作業の Issue が付く。
			if (scope.kind !== 'managed' || this._options.terminalScopeService.isSharedPanelTerminal?.(instanceId) === true) {
				continue;
			}
			const urls = scopeIssueUrls.get(scope.stateKey) ?? new Set<string>();
			for (const url of entry.issueUrls) {
				urls.add(url);
			}
			scopeIssueUrls.set(scope.stateKey, urls);
		}

		for (const paneStatus of statuses) {
			const instanceId = this._options.paneTokenService.getInstanceForToken(paneStatus.token);
			const resolvedViaInstance = instanceId !== undefined;
			if (instanceId !== undefined) {
				instanceStatuses.set(instanceId, paneStatus.status);
				if (paneStatus.reviewing === true) {
					approvalReviews.add(instanceId);
				}
			}
			let stateKey: string | undefined;
			let allowRememberedScope = instanceId === undefined;
			if (instanceId !== undefined) {
				const scope = this._options.terminalScopeService.resolveScope(instanceId);
				if (scope.kind === 'managed') {
					stateKey = scope.stateKey;
				} else if (scope.kind === 'pending') {
					allowRememberedScope = true;
				}
			}
			if (stateKey === undefined) {
				stateKey = this._resolveStateKeyByCwd(paneStatus.cwd);
			}
			stateKey = this._tokenScopeMemory.resolve(paneStatus.token, stateKey, allowRememberedScope);
			if (stateKey === undefined) {
				continue;
			}

			// 共通ターミナルは常に今のスペースに居るので、スペースを開いているだけでは見たことにならない。
			// そのターミナルにフォーカスがあるときだけ既読にする。
			const sharedPanel = instanceId !== undefined && this._options.terminalScopeService.isSharedPanelTerminal?.(instanceId) === true;
			if (paneStatus.status === 'review' && stateKey === activeStateKey && resolvedViaInstance && this._options.isWindowFocused()
				&& (!sharedPanel || this._options.isTerminalFocused?.(instanceId) === true)) {
				this._options.acknowledgePaneStatus(paneStatus.token);
				if (instanceId !== undefined) {
					instanceStatuses.delete(instanceId);
					acknowledgedInstances.add(instanceId);
				}
				continue;
			}

			const breakdown = scopeBreakdowns.get(stateKey);
			if (breakdown) {
				breakdown.push(paneStatus.status);
			} else {
				scopeBreakdowns.set(stateKey, [paneStatus.status]);
			}
			// 失敗で終わった確認待ち（スペースの一覧のエラーの色の点。既読にしたものは点が無いので数えない）
			if (paneStatus.status === 'review' && paneStatus.failed === true) {
				scopeFailedCounts.set(stateKey, (scopeFailedCounts.get(stateKey) ?? 0) + 1);
			}
			if (paneStatus.status === 'permission' || paneStatus.status === 'question') {
				const waits = scopeWaitTokens.get(stateKey);
				if (waits) {
					waits.push(paneStatus.token);
				} else {
					scopeWaitTokens.set(stateKey, [paneStatus.token]);
				}
			}
		}

		// 失敗で終わったペイン（既読で状態が消えても、次の状態が付くまで載る。タブの印の色と「終わったらタブを閉じる」が見る）
		for (const token of snapshot.failedTokens ?? []) {
			const instanceId = this._options.paneTokenService.getInstanceForToken(token);
			if (instanceId !== undefined) {
				failedInstances.add(instanceId);
			}
		}
		// 止まって次の指示を待っているために状態を消したペイン（許可の拒否）。状態の消滅を完了と数えないのに使う
		const stoppedForUserInstances = new Set<number>();
		for (const token of snapshot.awaitingUserTokens ?? []) {
			const instanceId = this._options.paneTokenService.getInstanceForToken(token);
			if (instanceId !== undefined) {
				stoppedForUserInstances.add(instanceId);
			}
		}
		// 1回の取得ぶんをまとめて入れ、変化の通知は全部入れ終えてから1回だけ出させる。スコープの内訳を
		// 入れた直後に通知が出ると、受け側（モバイルの通知の送り主選び等）はペイン単位の状態を1回古いまま読む。
		const apply = () => {
			this._options.statusStore.setScopeBreakdowns(scopeBreakdowns);
			this._options.statusStore.setInstanceStates(instanceStatuses, agentInstanceIds, acknowledgedInstances, stoppedForUserInstances);
			this._options.statusStore.setScopeIssueUrls(scopeIssueUrls);
			this._options.statusStore.setScopeWaitTokens?.(scopeWaitTokens);
			this._options.statusStore.setFailedStates?.(failedInstances, scopeFailedCounts);
			this._options.statusStore.setApprovalReviews?.(approvalReviews);
		};
		if (this._options.statusStore.batchUpdates !== undefined) {
			this._options.statusStore.batchUpdates(apply);
		} else {
			apply();
		}
	}
}
