/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// フォルダーも git の登録も無くなったワークツリーのスペース（一覧に「フォルダが見つかりません」の印で残っている行）を、
// エージェントの remove_space で一覧から外す。
//
// エージェントが `git worktree remove` で消したワークツリーは、ターミナルやエディタのタブが残っていると自動では外れない。
// create_space で作ったものでなくても、確かに無くなった行（IParadisWorktree.stale）に限って、利用者の確認を通して外す。
// ディスクには触れない（もう無い）。外すと、そのスペースのメモ・ターミナル・エディタのタブもいっしょに片付く。

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IParadisDialogService, paradisNotifyConfirmation } from '../../confirmDialog/browser/paradisDialogService.js';
import { IParadisWorkspaceRepository, IParadisWorktree, IParadisWorktreeService, paradisWorktreeStateKey } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { ParadisAgentIdeResult, paradisAgentIdeUntrustedTitle } from '../common/paradisAgentIde.js';
import { ParadisAgentIdeSectionScope } from './paradisAgentIdeSections.js';

/** 一覧から外してよい、無くなったワークツリーのスペース 1 件。 */
export interface IParadisAgentIdeStaleSpace {
	readonly space: string;
	readonly repository: IParadisWorkspaceRepository;
	readonly worktree: IParadisWorktree;
}

/**
 * 無くなったワークツリーのスペース。フォルダーも登録も無いと確かめた行（`stale`）で、残骸のフォルダーが無く、
 * 直近の走査でそのリポジトリを読み切れたものだけ（読めなかった回の行は「無い」と言い切れない）。
 */
export function paradisAgentIdeStaleSpaces(repositories: readonly IParadisWorkspaceRepository[], worktreeService: Pick<IParadisWorktreeService, 'getWorktrees' | 'isWorktreeListComplete'>): IParadisAgentIdeStaleSpace[] {
	const spaces: IParadisAgentIdeStaleSpace[] = [];
	for (const repository of repositories) {
		if (worktreeService.isWorktreeListComplete?.(repository.id) !== true) {
			continue;
		}
		for (const worktree of worktreeService.getWorktrees(repository.id)) {
			if (worktree.missing === true && worktree.stale === true && worktree.leftoverFolder !== true) {
				spaces.push({ space: paradisWorktreeStateKey(worktree.uri), repository, worktree });
			}
		}
	}
	return spaces;
}

const OUT_OF_SCOPE = 'That space belongs to a repository other than the one of your own space. Agents can only remove missing spaces of the repository of their own space (the user can widen this to the whole window in Para Code settings).';

export class ParadisAgentIdeStaleSpaces {

	/** 利用者に確認を出している依頼（同時に 1 件まで）。 */
	private _pending = false;

	constructor(
		private readonly repositories: () => readonly IParadisWorkspaceRepository[],
		private readonly worktreeService: IParadisWorktreeService,
		private readonly paradisDialogService: IParadisDialogService,
		private readonly hostService: IHostService,
		private readonly logService: ILogService,
	) { }

	list(): IParadisAgentIdeStaleSpace[] {
		return paradisAgentIdeStaleSpaces(this.repositories(), this.worktreeService);
	}

	find(space: string): IParadisAgentIdeStaleSpace | undefined {
		return this.list().find(candidate => candidate.space === space);
	}

	/**
	 * 確認を出して、同意されたら一覧から外す。確認を待つとツールの呼び出しが時間切れになるので、出したところで返す
	 * （remove_space と同じ）。
	 * @param requestedBy 依頼元のターミナルの名乗り（確認に出す）
	 * @param otherPending ほかの削除の確認が出ているか（remove_space の確認と重ねない）
	 */
	requestRemoval(stale: IParadisAgentIdeStaleSpace, requestedBy: string, scope: ParadisAgentIdeSectionScope, otherPending: boolean): ParadisAgentIdeResult {
		if (scope !== 'window' && scope.repository !== stale.repository.id && !scope.createdSpaces.has(stale.space)) {
			return { ok: false, error: OUT_OF_SCOPE };
		}
		if (this._pending || otherPending) {
			return { ok: false, error: 'Para Code is already asking the user about another removal. Wait until they answer.' };
		}
		this._pending = true;
		// エージェントの依頼は窓が後ろにあっても来るので、Dock で知らせる（フォーカスは奪わない）
		paradisNotifyConfirmation(this.hostService, getActiveWindow());
		this.paradisDialogService.confirm({
			destructive: true,
			type: 'warning',
			// allow-any-unicode-next-line
			message: localize('paradis.agentIde.removeStaleSpaceConfirm', "見つからないワークツリー「{0}」を一覧から外しますか？", paradisAgentIdeUntrustedTitle(stale.worktree.name)),
			// allow-any-unicode-next-line
			detail: localize('paradis.agentIde.removeStaleSpaceDetail', "この操作は、あなたではなくターミナル「{0}」のエージェントからの依頼です。\n\nパス: {1}\n\nフォルダーも git の登録も、もうありません。一覧から外すと、このスペースのメモ・ターミナル・エディタのタブも閉じます（依頼したエージェントがこのスペースのターミナルにいれば、それも閉じます）。保存していない変更があれば失われます。", requestedBy, stale.worktree.uri.fsPath),
			// allow-any-unicode-next-line
			primaryButton: localize('paradis.agentIde.removeStaleSpaceAction', "一覧から外す"),
		}).then(async ({ confirmed }) => {
			if (!confirmed) {
				return;
			}
			// 確認の間にフォルダーが戻った（ボリュームをつなぎ直した・同じパスに作り直した等）なら外さない。
			// 一覧は前回の読み直しの結果なので、いま読み直してから確かめる
			await this.worktreeService.refreshNow?.();
			const current = this.find(stale.space);
			if (!current) {
				return;
			}
			await this.worktreeService.removeKnownWorktree(current.worktree);
		}).catch(error => this.logService.warn('[ParadisAgentIde] remove missing space failed', error))
			.finally(() => { this._pending = false; });
		return { ok: true, data: { space: stale.space, requested: true, note: 'The folder and the git worktree of this space no longer exist. Para Code asked the user to confirm removing it from the list. It is removed only if they agree; call list_spaces later to see the result.' } };
	}

	get pending(): boolean {
		return this._pending;
	}
}
