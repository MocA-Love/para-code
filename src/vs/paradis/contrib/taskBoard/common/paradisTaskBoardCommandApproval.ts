/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// タスクボードの工程のコマンドを、走らせる前に確かめる（ウィンドウの側）。フローの定義はリポジトリのファイルに書かれているので、
// 中身を利用者が見て承認したものだけを走らせる。承認の控えと確認のダイアログは、手元のボードと SSH のボードで同じものを使う。

import { raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../common/paradisGuards.js';
import { ParadisTaskBoardResult, paradisTaskBoardFail, paradisTaskBoardIsAbsolutePath } from './paradisTaskBoardBridge.js';
import { PARADIS_TASK_BOARD_COMMAND_TOO_LONG_MESSAGE, PARADIS_TASK_BOARD_HIDDEN_CHARACTERS_MESSAGE, paradisTaskBoardHasHiddenCharacters, paradisTaskBoardIsCommandTooLong } from './paradisTaskBoardDisplayText.js';
import { IParadisTaskBoardRelayCommandStep, paradisParseTaskBoardCommandStep } from './paradisTaskBoardRelay.js';
import type { IParadisTaskBoardRelayCommandConfirmation, IParadisTaskBoardRelaySessionsHost } from './paradisTaskBoardRelaySessions.js';

/** 手元のボードがコマンドの承認を頼む口（接続口の HTTP）。決まるまで `pending` を返すので、ボードは同じ requestId で聞き直す。 */
export const PARADIS_TASK_BOARD_COMMAND_APPROVAL_ROUTE = '/v1/command-approval';

/** 1 回の問い合わせで、答えを待つ時間。 */
const POLL_WAIT_MS = 20_000;
/** ボードがこの時間聞き直さなければ、もう要らない依頼とみなす（タスクを止めた・ボードを閉じた）。 */
const ABANDONED_MS = 60_000;
/** 信頼の確認に答えが無いまま、この時間が過ぎたら実行しない。 */
const TRUST_TIMEOUT_MS = 10 * 60_000;
const MAX_ENTRIES = 200;

export interface IParadisTaskBoardCommandApprovalRequest {
	readonly requestId: string;
	/** 本体のリポジトリ（この PC の絶対パス）。 */
	readonly repoPath: string;
	/** コマンドを走らせる作業場所。 */
	readonly place: string;
	readonly command: string;
	readonly step: IParadisTaskBoardRelayCommandStep;
}

export type ParadisTaskBoardCommandApprovalState = 'pending' | 'approved' | 'not-approved' | 'not-trusted';

type ApprovalHost = Pick<IParadisTaskBoardRelaySessionsHost, 'readApproval' | 'writeApproval' | 'confirmCommand' | 'sha256'>;

/**
 * このコマンドを走らせてよいか。承認（リポジトリ・フロー・工程ごとの本文の hash）と同じなら聞かず、初めてか中身が
 * 変わっていれば `confirm` で確かめる。
 */
export async function paradisTaskBoardApproveCommand(host: ApprovalHost, repositoryUri: URI, request: Omit<IParadisTaskBoardRelayCommandConfirmation, 'previous' | 'hash'>, confirm: ApprovalHost['confirmCommand'] = value => host.confirmCommand(value)): Promise<boolean> {
	const key = `${repositoryUri.toString()}|${request.step.flowId}|${request.step.stepId}`;
	const hash = await host.sha256(request.command);
	const approved = host.readApproval(key);
	if (approved?.hash === hash) {
		return true;
	}
	const answer = await confirm({ ...request, previous: approved?.command, hash }).catch(() => 'deny' as const);
	if (answer === 'remember') {
		host.writeApproval(key, { hash, command: request.command });
	}
	return answer !== 'deny';
}

export function paradisParseTaskBoardCommandApproval(body: unknown): ParadisTaskBoardResult<IParadisTaskBoardCommandApprovalRequest> {
	const { requestId, repoPath, place, command, step } = isRecord(body) ? body : {};
	if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) {
		return paradisTaskBoardFail('invalid', 'requestId is invalid.');
	}
	const isPath = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && paradisTaskBoardIsAbsolutePath(value);
	if (!isPath(repoPath) || !isPath(place)) {
		return paradisTaskBoardFail('invalid', 'repoPath and place must be absolute paths.');
	}
	if (typeof command !== 'string' || command.trim().length === 0) {
		return paradisTaskBoardFail('invalid', 'command must be a non-empty string.');
	}
	if (paradisTaskBoardHasHiddenCharacters(command)) {
		return paradisTaskBoardFail('rejected', PARADIS_TASK_BOARD_HIDDEN_CHARACTERS_MESSAGE);
	}
	if (paradisTaskBoardIsCommandTooLong(command)) {
		return paradisTaskBoardFail('rejected', PARADIS_TASK_BOARD_COMMAND_TOO_LONG_MESSAGE);
	}
	const parsedStep = paradisParseTaskBoardCommandStep(step);
	return parsedStep ? { ok: true, value: { requestId, repoPath, place, command, step: parsedStep } } : paradisTaskBoardFail('invalid', 'step is invalid.');
}

interface IApprovalEntry {
	readonly content: string;
	readonly answer: Promise<ParadisTaskBoardCommandApprovalState>;
	lastAsked: number;
}

/** 手元のボードの工程のコマンドの承認。確認は 1 件ずつ出す（ダイアログを積み上げて、押し間違いを誘わない）。 */
export class ParadisTaskBoardCommandApprovals {

	private readonly entries = new Map<string, IApprovalEntry>();
	private readonly queue = new Sequencer();

	constructor(
		/** `requestTrust`: フォルダが信頼されているか。されていなければ利用者に聞く。 */
		private readonly host: ApprovalHost & { requestTrust(repository: URI): Promise<boolean> },
		private readonly now: () => number = Date.now,
		private readonly pollWaitMs = POLL_WAIT_MS,
	) { }

	/** 承認を頼む。答えがまだなら `pending`（同じ requestId でもう一度呼ぶと、同じ依頼の続きを待つ）。 */
	async approve(body: unknown): Promise<ParadisTaskBoardResult<{ readonly state: ParadisTaskBoardCommandApprovalState }>> {
		const parsed = paradisParseTaskBoardCommandApproval(body);
		if (!parsed.ok) {
			return parsed;
		}
		const request = parsed.value;
		const content = JSON.stringify(request);
		let entry = this.entries.get(request.requestId);
		if (entry && entry.content !== content) {
			return paradisTaskBoardFail('invalid', 'requestId was already used for another command.');
		}
		if (!entry) {
			const created: IApprovalEntry = { content, lastAsked: this.now(), answer: this.queue.queue(() => this.decide(request, () => this.now() - created.lastAsked > ABANDONED_MS)) };
			entry = created;
			this.entries.set(request.requestId, entry);
			for (const oldest of this.entries.keys()) {
				if (this.entries.size <= MAX_ENTRIES) {
					break;
				}
				this.entries.delete(oldest);
			}
		}
		entry.lastAsked = this.now();
		return { ok: true, value: { state: await raceTimeout(entry.answer, this.pollWaitMs) ?? 'pending' } };
	}

	private async decide(request: IParadisTaskBoardCommandApprovalRequest, abandoned: () => boolean): Promise<ParadisTaskBoardCommandApprovalState> {
		if (abandoned()) {
			return 'not-approved';
		}
		try {
			const repository = URI.file(request.repoPath);
			if (await raceTimeout(this.host.requestTrust(repository), TRUST_TIMEOUT_MS) !== true) {
				return 'not-trusted';
			}
			if (abandoned()) {
				return 'not-approved';
			}
			return await paradisTaskBoardApproveCommand(this.host, repository, { authority: undefined, repository: request.repoPath, place: request.place, command: request.command, step: request.step }) ? 'approved' : 'not-approved';
		} catch {
			return 'not-approved';
		}
	}
}
