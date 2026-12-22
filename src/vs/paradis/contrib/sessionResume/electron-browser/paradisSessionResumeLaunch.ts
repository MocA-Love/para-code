/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// セッション履歴の画面（paradisSessionResumeDialog.ts）と中央のパレットの「履歴」（crossJump）が共に使う、
// 会話を探すスペースの集め方と、会話をその場で再開する手順。

import { Schemas } from '../../../../base/common/network.js';
import Severity from '../../../../base/common/severity.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IParadisWorkspaceSwitchService, IParadisWorktreeService, paradisWorktreeStateKey } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { paradisResumeAgentInWorkspace } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { IParadisResumeSession } from '../common/paradisSessionResume.js';
import { IParadisResumeSpaceWithUri, ParadisSessionResumeClient } from './paradisSessionResumeClient.js';
import { IParadisSessionResumeEditorOptions, paradisResumeSessionFromEditor } from './paradisSessionResumeOrchestration.js';

/**
 * 会話を探すスペース（登録したリポジトリと、その下のワークツリー）。file はローカルの、vscode-remote は SSH 接続先の
 * リポジトリ。それ以外（未保存など）は対象外。
 */
export function paradisCollectResumeSpaces(workspaceSwitchService: IParadisWorkspaceSwitchService, worktreeService: IParadisWorktreeService): IParadisResumeSpaceWithUri[] {
	const current = workspaceSwitchService.activeStateKey;
	const spaces: IParadisResumeSpaceWithUri[] = [];
	const isResumableScheme = (scheme: string) => scheme === Schemas.file || scheme === Schemas.vscodeRemote;
	for (const repository of workspaceSwitchService.repositories) {
		if (!isResumableScheme(repository.uri.scheme)) {
			continue;
		}
		spaces.push({ stateKey: repository.id, name: repository.name, uri: repository.uri, current: repository.id === current });
		for (const worktree of worktreeService.getWorktrees(repository.id)) {
			if (worktree.missing || worktree.isMainCheckout || !isResumableScheme(worktree.uri.scheme)) {
				continue;
			}
			const stateKey = paradisWorktreeStateKey(worktree.uri);
			spaces.push({
				stateKey, name: `${repository.name} ✦ ${worktree.name}`, uri: worktree.uri,
				current: stateKey === current, repositoryStateKey: repository.id,
			});
		}
	}
	return spaces;
}

/** 選んでいるアカウントに無い Codex の会話を、どちらのアカウントで開くか。 */
export type ParadisResumeCodexAccount = 'selected' | 'previous';

/**
 * 選んでいるアカウントのホームに無い Codex の会話を、どちらのアカウントで開くか選んでもらう。取り消したら undefined。
 * 複数なら（まとめて再開）、1 回だけ聞いて全部に使う。
 */
export async function paradisAskResumeCodexAccount(dialogService: IDialogService, sessions: readonly IParadisResumeSession[]): Promise<ParadisResumeCodexAccount | undefined> {
	const homes = [...new Set(sessions.map(session => session.codexHome ?? ''))].join(', ');
	const { result } = await dialogService.prompt<ParadisResumeCodexAccount>({
		type: Severity.Info,
		message: sessions.length === 1
			? localize('paradis.sessionResume.otherCodexAccount', "この会話は、選んでいる Codex のアカウントの履歴にありません")
			: localize('paradis.sessionResume.otherCodexAccountMany', "選んだ会話のうち {0} 件は、選んでいる Codex のアカウントの履歴にありません", sessions.length),
		detail: localize('paradis.sessionResume.otherCodexAccountDetail', "このまま開くと、会話を始めた前のアカウント（{0}）で動きます。選んでいるアカウントで続けるときは、この会話の履歴を選んでいるアカウントへリンクしてから開きます。", homes),
		buttons: [
			{ label: localize('paradis.sessionResume.continueWithSelectedAccount', "選んでいるアカウントで続ける"), run: () => 'selected' },
			{ label: localize('paradis.sessionResume.openWithPreviousAccount', "前のアカウントで開く"), run: () => 'previous' },
		],
		cancelButton: true,
	});
	return result;
}

/** Codex の会話を開くホーム。選んでいるアカウントで続けるなら、先に会話をそのホームへリンクする。 */
export async function paradisResolveResumeCodexHome(client: ParadisSessionResumeClient, session: IParadisResumeSession, account: ParadisResumeCodexAccount): Promise<string | undefined> {
	if (session.otherCodexAccount !== true || account === 'previous') {
		return session.codexHome;
	}
	try {
		return await client.linkCodexSession(session.catalogId);
	} catch (error) {
		throw new Error(localize('paradis.sessionResume.linkCodexSessionFailed', "この会話の履歴を、選んでいるアカウントへリンクできませんでした（{0}）。前のアカウントで開くことはできます。", error instanceof Error ? error.message : String(error)));
	}
}

/**
 * Codex の会話を再開するホーム。選んでいるアカウントのホームに無い会話は、前のアカウントで開くことを知らせ、
 * 選んでいるアカウントで続ける（履歴をリンクしてから開く）か、前のアカウントで開くかを選んでもらう。
 * 取り消したら null。`client` は、その会話を一覧に出したもの（リンク先のマシンを覚えている）。
 */
export async function paradisCodexHomeToResume(dialogService: IDialogService, client: ParadisSessionResumeClient, session: IParadisResumeSession): Promise<string | undefined | null> {
	if (session.otherCodexAccount !== true) {
		return session.codexHome;
	}
	const account = await paradisAskResumeCodexAccount(dialogService, [session]);
	return account === undefined ? null : paradisResolveResumeCodexHome(client, session, account);
}

/** {@link paradisLaunchResumeSession} の結果。`noSpace` は会話のスペースが今は無い、`cancelled` は Codex の確認で取り消した。 */
export type ParadisResumeLaunchOutcome = 'launched' | 'cancelled' | 'noSpace';

export interface IParadisResumeLaunchServices {
	readonly instantiationService: IInstantiationService;
	readonly workspaceSwitchService: IParadisWorkspaceSwitchService;
	readonly dialogService: IDialogService;
}

/**
 * 会話をその場で再開する（履歴の画面の再開のボタンと同じ）。別スペースの会話は、前面での再開ならスペースを切り替えてから
 * CLI を起動する。失敗したら投げる（知らせるのは呼ぶ側）。
 */
export async function paradisLaunchResumeSession(
	services: IParadisResumeLaunchServices,
	client: ParadisSessionResumeClient,
	session: IParadisResumeSession,
	spaces: readonly IParadisResumeSpaceWithUri[],
	options: IParadisSessionResumeEditorOptions,
): Promise<ParadisResumeLaunchOutcome> {
	const space = spaces.find(candidate => candidate.stateKey === session.spaceStateKey);
	if (!space) {
		return 'noSpace';
	}
	const codexHome = session.agent === 'codex' ? await paradisCodexHomeToResume(services.dialogService, client, session) : undefined;
	if (codexHome === null) {
		return 'cancelled';
	}
	await paradisResumeSessionFromEditor({
		rootUri: space.uri,
		stateKey: space.stateKey,
		agent: session.agent,
		...(session.cli !== undefined ? { cli: session.cli } : {}),
		sessionId: session.id,
		// 一覧を取った後にスペースを切り替えていることがある（パレットは一覧を使い回す）ので、今のスペースで見直す
		currentSpace: space.stateKey === services.workspaceSwitchService.activeStateKey,
		...(codexHome !== undefined ? { codexHome } : {}),
	}, options, {
		switchToStateKey: stateKey => services.workspaceSwitchService.switchToStateKey(stateKey),
		resumeAgent: async request => { await services.instantiationService.invokeFunction(paradisResumeAgentInWorkspace, request); },
	});
	return 'launched';
}

/** 会話のスペースが今は無いときの知らせ（履歴の画面と同じ文）。 */
export function paradisResumeSpaceMissingMessage(): string {
	return localize('paradis.sessionResume.spaceMissing', "このセッションのスペースは現在利用できません。");
}
