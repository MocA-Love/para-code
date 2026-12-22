/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// セッション履歴で選んだ会話を、まとめて再開する流れ。画面（paradisSessionResumeMultiSelect.ts）から切り離してある。
//
// - 1 件ずつ順に、どの会話も自分のスペースの裏のタブとして開く（`preserveFocus`）。途中でスペースを切り替えない。
//   切り替えを挟むと、開きかけのターミナルが別のスペースに混ざるおそれがあるため、移動は全部開いた後の 1 回だけにする
// - 1 件が失敗しても残りは続ける。止めたら、いま起動している 1 件が済んだところで終わる

import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { localize } from '../../../../nls.js';
import { ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IParadisWorkspaceSwitchService, paradisIsSettledOnSpace } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisResumeAgentInWorkspaceRequest } from '../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { IParadisResumeSession, paradisResumeCanBypassPermissions } from '../common/paradisSessionResume.js';
import { paradisResumeSelectionKey } from '../common/paradisSessionResumeSelection.js';
import { IParadisResumeSpaceWithUri } from './paradisSessionResumeClient.js';
import { paradisResumeSpaceMissingMessage } from './paradisSessionResumeLaunch.js';

/** この件数以上をまとめて再開するときは、始める前に確かめる（どの会話もエージェントを 1 つずつ起動し、Mac が重くなるため）。 */
export const PARADIS_RESUME_BATCH_CONFIRM_COUNT = 11;

export interface IParadisResumeBatchHost {
	/** 会話を今の一覧で引き直す。もう無ければ undefined。 */
	current(session: IParadisResumeSession): IParadisResumeSession | undefined;
	/** このウィンドウで、もう開いているか。 */
	isOpen(session: IParadisResumeSession): boolean;
	/** 今あるスペース。 */
	spaces(): readonly IParadisResumeSpaceWithUri[];
	/** Codex の会話を開くホーム（始める前に聞いた答えで決める）。 */
	codexHome(session: IParadisResumeSession): Promise<string | undefined>;
	/** ターミナルを開いて CLI を起動し、そのインスタンス ID を返す。 */
	launch(request: IParadisResumeAgentInWorkspaceRequest): Promise<number>;
	/** 1 件を始める直前に呼ぶ。 */
	onStart(session: IParadisResumeSession, index: number): void;
	/** 1 件が済むたびに呼ぶ。`error` が無ければ起動できたか、もう開いていた。 */
	onDone(session: IParadisResumeSession, error: unknown): void;
	/** 利用者が止めたか。 */
	stopped(): boolean;
}

export interface IParadisResumeBatchResult {
	readonly launched: readonly { readonly session: IParadisResumeSession; readonly instanceId: number }[];
	readonly failed: readonly { readonly session: IParadisResumeSession; readonly message: string }[];
	/** 起動の直前に見ると、もう開いていたので起動しなかった会話。 */
	readonly alreadyOpen: readonly IParadisResumeSession[];
	/** 止めたので始めなかった会話。 */
	readonly skipped: readonly IParadisResumeSession[];
}

/** 起動している最中の会話。画面を閉じて開き直しても、同じ会話を 2 度起動しないように窓で 1 つ持つ。 */
const launching = new Set<string>();

/** 選んだ会話を 1 件ずつ順に再開する。 */
export async function paradisRunResumeBatch(sessions: readonly IParadisResumeSession[], dangerouslyBypassPermissions: boolean, host: IParadisResumeBatchHost): Promise<IParadisResumeBatchResult> {
	const launched: { session: IParadisResumeSession; instanceId: number }[] = [];
	const failed: { session: IParadisResumeSession; message: string }[] = [];
	const alreadyOpen: IParadisResumeSession[] = [];
	for (let index = 0; index < sessions.length; index++) {
		if (host.stopped()) {
			return { launched, failed, alreadyOpen, skipped: sessions.slice(index) };
		}
		const session = sessions[index];
		// 選んでから順番が来るまでに、利用者やスマホが開いていることがある
		if (host.isOpen(session)) {
			alreadyOpen.push(session);
			host.onDone(session, undefined);
			continue;
		}
		host.onStart(session, index);
		try {
			launched.push({ session, instanceId: await launchOne(session, dangerouslyBypassPermissions, host) });
			host.onDone(session, undefined);
		} catch (error) {
			failed.push({ session, message: toErrorMessage(error) });
			host.onDone(session, error);
		}
	}
	return { launched, failed, alreadyOpen, skipped: [] };
}

async function launchOne(picked: IParadisResumeSession, dangerouslyBypassPermissions: boolean, host: IParadisResumeBatchHost): Promise<number> {
	const key = paradisResumeSelectionKey(picked);
	if (launching.has(key)) {
		throw new Error(localize('paradis.sessionResume.batchLaunching', "この会話は起動しているところです。"));
	}
	launching.add(key);
	try {
		const session = host.current(picked);
		if (!session) {
			throw new Error(paradisResumeSessionGoneMessage());
		}
		const space = host.spaces().find(candidate => candidate.stateKey === session.spaceStateKey);
		if (!space) {
			throw new Error(paradisResumeSpaceMissingMessage());
		}
		const codexHome = session.agent === 'codex' ? await host.codexHome(session) : undefined;
		return await host.launch({
			rootUri: space.uri,
			stateKey: space.stateKey,
			agent: session.agent,
			...(session.cli !== undefined ? { cli: session.cli } : {}),
			sessionId: session.id,
			// 確認を省けないエージェントに付けると再開できないので、確認ありで起動する
			dangerouslyBypassPermissions: dangerouslyBypassPermissions && paradisResumeCanBypassPermissions(session.agent),
			...(codexHome !== undefined ? { codexHome } : {}),
			preserveFocus: true,
		});
	} finally {
		launching.delete(key);
	}
}

/**
 * 裏のタブは今のタブのすぐ右に入るので、続けて開くと一覧と逆の並びになる。開いたばかりのターミナルのタブを、
 * 1 つ前に開いたもののすぐ右へ動かす。同じグループに両方が無いとき（別のスペースへ移した後など）は何もしない。
 */
export function paradisPlaceResumeTabAfter(groups: readonly Pick<IEditorGroup, 'editors' | 'moveEditor'>[], previousInstanceId: number, instanceId: number): void {
	const indexOf = (group: Pick<IEditorGroup, 'editors'>, id: number) => group.editors.findIndex(editor => editor instanceof TerminalEditorInput && editor.terminalInstance?.instanceId === id);
	for (const group of groups) {
		const from = indexOf(group, instanceId);
		const previous = indexOf(group, previousInstanceId);
		if (from !== -1 && previous !== -1 && from < previous) {
			// 自分が左から抜けた分だけ、前のタブの位置も 1 つ左へずれる
			group.moveEditor(group.editors[from], group as IEditorGroup, { index: previous });
		} else if (from !== -1 && previous !== -1 && from !== previous + 1) {
			group.moveEditor(group.editors[from], group as IEditorGroup, { index: previous + 1 });
		}
	}
}

/** 会話がもう無いときの知らせ（1 件の再開と同じ文）。 */
export function paradisResumeSessionGoneMessage(): string {
	return localize('paradis.sessionResume.sessionGone', "この会話はセッション履歴に見つかりませんでした。");
}

/** 会話が全部、同じ 1 つの別スペースのものなら、そのスペース。 */
export function paradisResumeBatchSingleOtherSpace(sessions: readonly IParadisResumeSession[], activeStateKey: string | undefined): string | undefined {
	const stateKey = sessions.at(0)?.spaceStateKey;
	return stateKey !== undefined && stateKey !== activeStateKey && sessions.every(session => session.spaceStateKey === stateKey) ? stateKey : undefined;
}

/**
 * 全部開いた後に 1 回だけ、`destination` のスペースで再開した最初の会話へフォーカスする。`move` なら先にそのスペースへ移る。
 * 切り替えに別の切り替えが割り込んで着けなかったときは、何も前に出さない（出すと今のスペースに紛れ込む）。
 */
export async function paradisRevealResumeBatch(
	services: { readonly workspaceSwitchService: Pick<IParadisWorkspaceSwitchService, 'activeStateKey' | 'pendingSwitchTargetKey' | 'switchToStateKey'>; readonly terminalService: Pick<ITerminalService, 'getInstanceFromId' | 'focusInstance'> },
	launched: IParadisResumeBatchResult['launched'],
	destination: string | undefined,
	move: boolean,
): Promise<void> {
	const { workspaceSwitchService, terminalService } = services;
	const first = launched.find(({ session }) => session.spaceStateKey === destination);
	if (destination === undefined || first === undefined) {
		return;
	}
	if (move && !paradisIsSettledOnSpace(workspaceSwitchService, destination)) {
		await workspaceSwitchService.switchToStateKey(destination);
	}
	if (!paradisIsSettledOnSpace(workspaceSwitchService, destination)) {
		return;
	}
	// 退避していたターミナルは切り替えで戻るので、切り替えの後で引く
	const instance = terminalService.getInstanceFromId(first.instanceId);
	if (instance && !instance.isDisposed) {
		await terminalService.focusInstance(instance);
	}
}
