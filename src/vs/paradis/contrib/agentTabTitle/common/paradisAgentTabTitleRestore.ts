/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Para Code を更新・再起動して常駐の pty に繋ぎ直したとき、Claude Code のタブ名を版番号（`2.1.332`）にしないための決まり。
//
// ネイティブ版の Claude Code はプロセス名が版番号になる（paradisClaudeProcessName.ts）。繋ぎ直した直後は OSC タイトル由来の
// 「Claude の目印」も hook の控えも無いので、タブ名の側（terminalInstance.ts の PARA-PATCH）はプロセス名から Claude と見なす。
// ここでは、そのとき pty ホストへ保存する題（terminalService.ts の PARA-PATCH）と、題が無いときに出す名前を決める。

import { paradisIsNativeClaudeVersionName } from '../../../../platform/terminal/common/paradisClaudeProcessName.js';
import { GeneralShellType, TerminalShellType, TitleEventSource } from '../../../../platform/terminal/common/terminal.js';

/** OSC タイトルがまだ無い Claude Code のタブに、版番号の代わりに出す名前（Claude Code が起動直後に出す OSC タイトルと同じ）。 */
const claudeCodeTabName = 'Claude Code';

/**
 * pty の報告した種別を、タブ名の側で使う種別へ直す。プロセス名がネイティブ版 Claude Code の版番号なのに種別が無い
 * （pty ホストの表に版番号は無い）ときだけ Claude にする。それ以外はそのまま返す。
 */
export function paradisShellTypeFromProcessName(shellType: TerminalShellType | undefined, processName: string | undefined): TerminalShellType | undefined {
	return shellType === undefined && paradisIsNativeClaudeVersionName(processName) ? GeneralShellType.Claude : shellType;
}

/**
 * 雛形が空になったときにタブへ出す名前。既定はプロセス名だが、ネイティブ版 Claude Code の版番号は「Claude Code」にする。
 */
export function paradisFallbackTabName(processName: string | undefined): string {
	return paradisIsNativeClaudeVersionName(processName) ? claudeCodeTabName : (processName || '');
}

/** {@link paradisTitleToPersist} に渡すタブの状態。 */
export interface IParadisTabTitleState {
	/** 保存の候補の題（一時の題を除いたもの）。 */
	readonly title: string;
	readonly titleSource: TitleEventSource;
	/** 最後に受けた OSC タイトル。 */
	readonly sequence: string | undefined;
	/** pty の前面のプロセス名。 */
	readonly processName: string;
	/** タブの種別（pty の報告をタブ名の側で直したもの）。 */
	readonly shellType: TerminalShellType | undefined;
	/** タブ名を OSC タイトルから取るエージェント CLI の種別（`TerminalLabelComputer.agentCliShellTypes`）。 */
	readonly agentCliShellTypes: ReadonlySet<GeneralShellType>;
}

/** pty ホストへ保存する題と、その出どころ。 */
export interface IParadisTitleToPersist {
	readonly title: string;
	readonly titleSource: TitleEventSource;
}

/**
 * pty ホストへ保存する題を決める。undefined なら保存しない（前に保存した題を残す）。
 *
 * - エージェント CLI のタブで、題が OSC タイトルそのものなら、出どころを Sequence として保存する。繋ぎ直しでは pty が
 *   プロセス名（Process）を送り直すので、出どころが Process のまま保存すると、次の繋ぎ直しで題が OSC タイトルとして
 *   戻らず（プロセス名の欄に入る）、2 回目の再起動で題が消える。
 * - 出どころがプロセス名で、前面がネイティブ版 Claude Code（版番号の名前）なら保存しない。版番号や代わりの名前で、
 *   前に保存した OSC タイトル（会話の題）を上書きしないため。
 *
 * 利用者が付けた名前（staticTitle）はこの関数より前に、今までどおり保存する。
 */
export function paradisTitleToPersist(state: IParadisTabTitleState): IParadisTitleToPersist | undefined {
	if (state.titleSource !== TitleEventSource.Process) {
		return { title: state.title, titleSource: state.titleSource };
	}
	const isAgentCli = state.shellType !== undefined && state.agentCliShellTypes.has(state.shellType as GeneralShellType);
	if (isAgentCli && state.sequence && state.title === state.sequence) {
		return { title: state.sequence, titleSource: TitleEventSource.Sequence };
	}
	if (paradisIsNativeClaudeVersionName(state.processName)) {
		return undefined;
	}
	return { title: state.title, titleSource: state.titleSource };
}
