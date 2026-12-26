// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { randomBytes } from 'node:crypto';
import type { ITaskBoardFlow, ITaskBoardStep } from '@engine/paradisTaskBoard.js';
import { paradisTaskBoardHasHiddenCharacters, paradisTaskBoardIsCommandTooLong } from '@engine/paradisTaskBoardDisplayText.js';
import { ParaCodeBridgeError, type ParaCodeBridgeClient } from './paraCode.js';

/*
 * 手元のボードの工程のコマンドを、走らせる前に Para Code のウィンドウで確かめてもらう。フローの定義はリポジトリの
 * ファイルに書かれているので、フォルダが信頼されていて、利用者がコマンドの全文を承認したものだけを走らせる。
 * 承認の控えはウィンドウが持つ（同じリポジトリの同じ工程で、中身が変わらない限り聞き直さない）。
 */

/** 頼める窓が無い・つながらないときに、頼み直すまでの時間。 */
const RETRY_MS = 3000;
/** 1 回の問い合わせの上限（接続口は 30 秒までに返す）。 */
const REQUEST_TIMEOUT_MS = 45_000;

export interface ICommandApprovalRequest {
	readonly command: string;
	readonly place: string;
	readonly flow: ITaskBoardFlow;
	readonly step: ITaskBoardStep;
	/** まだこのコマンドを走らせたいか（タスクを止めた・差し戻したら false）。 */
	readonly alive: () => boolean;
	/** 待っている理由を、タスクの出力に出す。 */
	readonly waiting: (message: string) => void;
}

/** 走らせてよければ undefined、だめなら画面に出す理由。 */
export type CommandApproval = (request: ICommandApprovalRequest) => Promise<string | undefined>;

export function commandApproval(client: Pick<ParaCodeBridgeClient, 'request'>, repoPath: string, retryMs = RETRY_MS): CommandApproval {
	return async ({ command, place, flow, step, alive, waiting }) => {
		if (paradisTaskBoardHasHiddenCharacters(command)) {
			return 'コマンドに表示できない文字（タブなどの制御文字を含む）があるため実行しません。フローの定義を確かめてください';
		}
		if (paradisTaskBoardIsCommandTooLong(command)) {
			return 'コマンドが長すぎて全部を見せられないので実行しません。リポジトリのスクリプトに分けてください';
		}
		const body = {
			requestId: randomBytes(18).toString('base64url'), repoPath, place, command,
			step: { flowId: flow.id, flowName: flow.name, stepId: step.id, stepName: step.name, source: flow.scope === 'team' || flow.scope === 'personal' ? flow.scope : 'default' },
		};
		let shown: string | undefined;
		const show = (message: string) => {
			if (shown !== message) {
				shown = message;
				waiting(message);
			}
		};
		while (alive()) {
			try {
				const { state } = await client.request<{ state?: string }>('POST', '/v1/command-approval', body, REQUEST_TIMEOUT_MS);
				if (state === 'approved') {
					return undefined;
				}
				if (state === 'not-trusted') {
					return 'リポジトリのフォルダが信頼されていないので実行しません。Para Code のウィンドウで信頼してからやり直してください';
				}
				if (state !== 'pending') {
					return 'Para Code のウィンドウで「実行しない」を選んだか、確認に答えが無いまま 10 分たちました';
				}
				show('Para Code のウィンドウで、このコマンドを実行してよいか確かめています');
			} catch (err) {
				const status = err instanceof ParaCodeBridgeError ? err.status : 0;
				if (status === 400 || status === 409) {
					return `コマンドを確かめられなかったので実行しません: ${(err as Error).message}`;
				}
				// 起動の直後（接続口がまだボードを知らない）・窓が無い・再読み込みの途中。走らせずに待つ
				show('コマンドを確かめる Para Code のウィンドウを待っています（手元のフォルダを開いたウィンドウが要ります）');
				await new Promise(resolve => setTimeout(resolve, retryMs));
			}
		}
		return '止めました';
	};
}
