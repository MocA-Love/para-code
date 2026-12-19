/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントが create_space で作ったスペースを、利用者の確認なしで消す（remove_space）ための部品。
// 画面の［削除］（paradisCreateWorktree.contribution.ts の ParadisRemoveWorktreeAction）と同じ順番
// （エディタの片付けの準備 → git worktree remove → 一覧から外す → 残したブランチの記録）を、ダイアログ無しで行う。
// 確認なしで消してよいかの判断（作った人・画面に出ていないか・利用者のターミナルが無いか）は呼び出し側
// （paradisAgentIdeChannel.ts）が行い、ここでは作業ツリーの状態（未コミットの変更・ロック）を読むことと、消すことだけをする。

import { URI } from '../../../../base/common/uri.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, paradisWorktreeStateKey } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisRemoveWorktreeRequest, IParadisRemoveWorktreeResult, IParadisWorktreeGitCommandResult, IParadisWorktreeLockInfo, IParadisWorktreeLockQuery } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { paradisWorktreeRemovalGuard } from '../../workspaceSwitch/common/paradisWorktreeRemoval.js';
import { paradisWorktreeGitWriteHostResolver } from '../../workspaceSwitch/electron-browser/paradisWorktreeGitChannelClient.js';
import { paradisNotifyKeptBranch, paradisRecordKeptBranch } from '../../workspaceSwitch/electron-browser/paradisWorktreeBranchCleanup.js';
import { paradisReadWorkspaceLifecycleConfig } from '../../workspaceSwitch/electron-browser/paradisWorkspaceLifecycleService.js';

/** 作業ツリーの今の状態。 */
export interface IParadisAgentSpaceInspection {
	/** `git status --porcelain` に出た行の数（未コミットの変更と未追跡のファイル。無視したファイルは数えない）。 */
	readonly changedFiles: number;
	readonly locked: boolean;
	/** リポジトリに teardown スクリプトがある（読めなかったときも true。黙って「無い」と扱わない）。 */
	readonly teardownScript: boolean;
}

export type ParadisAgentSpaceRemoval =
	| { readonly kind: 'removed'; readonly deletedBranch?: string; readonly keptBranch?: string }
	/** 画面の［削除］か、別のエージェントの削除が同じスペースで動いている。 */
	| { readonly kind: 'busy' }
	/** 片付けの準備で止まった（未保存のエディタを保存できなかった、など）。何も消していない。 */
	| { readonly kind: 'notPrepared'; readonly reason: string }
	| { readonly kind: 'failed'; readonly error: string };

/** 作業ツリーの状態を読む。リポジトリのあるマシンへ届かないときは Error。 */
export async function paradisInspectAgentSpace(accessor: ServicesAccessor, repository: IParadisWorkspaceRepository, worktreeUri: URI): Promise<IParadisAgentSpaceInspection | Error> {
	const fileService = accessor.get(IFileService);
	const logService = accessor.get(ILogService);
	const host = paradisWorktreeGitWriteHostResolver(accessor)(repository.uri);
	if (!host) {
		return new Error(`The repository "${repository.name}" is not on a machine this Para Code window is connected to.`);
	}
	const worktreePath = host.path(worktreeUri);
	let status: IParadisWorktreeGitCommandResult;
	try {
		status = await host.channel.call<IParadisWorktreeGitCommandResult>('runGit', [worktreePath, ['status', '--porcelain', '--untracked-files=normal']]);
	} catch (error) {
		return new Error(`Para Code could not read the git status of the worktree: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (status.code !== 0) {
		return new Error(`Para Code could not read the git status of the worktree: ${status.stderr.trim() || `git exited with ${status.code}`}`);
	}
	const lockQuery: IParadisWorktreeLockQuery = { repoPath: host.path(repository.uri), worktreePath };
	const lock = await host.channel.call<IParadisWorktreeLockInfo>('readWorktreeLock', [lockQuery]).catch(() => ({ locked: true, reason: '' }));
	let teardownScript: boolean;
	try {
		teardownScript = !!(await paradisReadWorkspaceLifecycleConfig(fileService, repository.uri)).teardownScript;
	} catch (error) {
		logService.warn('[ParadisAgentIde] could not read the teardown script of the repository', error);
		teardownScript = true;
	}
	return {
		changedFiles: status.stdout.split('\n').filter(line => line.trim().length > 0).length,
		locked: lock.locked,
		teardownScript,
	};
}

/**
 * ワークツリーを確認なしで消す。呼ぶ前に、呼び出し側がそのスペースのターミナル（自分で作ったもの）を閉じておくこと
 * （生きたエディタのターミナルが残っていると、片付けの準備が「終了してよいか」の確認を出す）。
 * @param force 未コミットの変更と未追跡のファイルを捨てて消す（`git worktree remove --force`）
 * @param deleteBranch 一緒に消してよいブランチ（マージ済みのときだけ消える。main・master・origin の既定のブランチは消えない）
 */
export async function paradisRemoveAgentSpace(accessor: ServicesAccessor, repository: IParadisWorkspaceRepository, worktree: IParadisWorktree, force: boolean, deleteBranch: string | undefined): Promise<ParadisAgentSpaceRemoval> {
	const switchService = accessor.get(IParadisWorkspaceSwitchService);
	const worktreeService = accessor.get(IParadisWorktreeService);
	const storageService = accessor.get(IStorageService);
	const notificationService = accessor.get(INotificationService);
	const commandService = accessor.get(ICommandService);
	const logService = accessor.get(ILogService);
	const host = paradisWorktreeGitWriteHostResolver(accessor)(repository.uri);
	if (!host) {
		return { kind: 'failed', error: `The repository "${repository.name}" is not on a machine this Para Code window is connected to.` };
	}
	const stateKey = paradisWorktreeStateKey(worktree.uri);
	const end = paradisWorktreeRemovalGuard.tryBegin(stateKey);
	if (!end) {
		return { kind: 'busy' };
	}
	let scopeRetired = false;
	try {
		const prepared = await switchService.prepareScopeRetirementResult(stateKey);
		if (prepared !== 'prepared') {
			return { kind: 'notPrepared', reason: prepared === 'cancelled' ? 'the user cancelled closing its editors' : 'Para Code could not close its editors (an unsaved editor could not be saved)' };
		}
		const request: IParadisRemoveWorktreeRequest = {
			repoPath: host.path(repository.uri),
			worktreePath: host.path(worktree.uri),
			force,
			...(deleteBranch !== undefined ? { deleteBranch } : {}),
		};
		let removal: IParadisRemoveWorktreeResult;
		try {
			removal = await host.channel.call<IParadisRemoveWorktreeResult>('removeWorktree', [request]);
		} catch (error) {
			logService.warn('[ParadisAgentIde] removing a worktree without confirmation failed', error);
			return { kind: 'failed', error: error instanceof Error ? error.message : String(error) };
		}
		scopeRetired = await worktreeService.removeKnownWorktree(worktree);
		const kept = removal.keptBranch;
		if (kept !== undefined) {
			paradisRecordKeptBranch(storageService, repository.uri, kept);
			paradisNotifyKeptBranch(notificationService, commandService, repository, worktree.name, kept.name);
		}
		return {
			kind: 'removed',
			...(removal.deletedBranch !== undefined ? { deletedBranch: removal.deletedBranch } : {}),
			...(kept !== undefined ? { keptBranch: kept.name } : {}),
		};
	} finally {
		if (!scopeRetired) {
			await switchService.cancelScopeRetirement(stateKey).catch(error => logService.warn('[ParadisAgentIde] cancelling the scope retirement failed', error));
		}
		end();
	}
}
