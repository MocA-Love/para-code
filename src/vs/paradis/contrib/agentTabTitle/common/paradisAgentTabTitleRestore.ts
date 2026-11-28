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

/** {@link paradisTitleToPersist} に渡すタブの状態（`ITerminalInstance` の同名のプロパティ）。 */
export interface IParadisTabTitleState {
	/** 利用者・API が付けた名前。 */
	readonly staticTitle?: string;
	/** 保存の候補の題（一時の題を除いたもの）。 */
	readonly persistentTitle: string;
	readonly persistentTitleSource: TitleEventSource;
	/** 最後に受けた OSC タイトル。 */
	readonly sequence?: string;
	/** pty の前面のプロセス名。 */
	readonly processName: string;
	/** タブの種別（pty の報告をタブ名の側で直したもの）。 */
	readonly shellType: TerminalShellType | undefined;
}

/** 保存する題と、その出どころ。 */
export interface IParadisTitleToPersist {
	readonly title: string;
	readonly titleSource: TitleEventSource;
}

/**
 * 保存する題（pty ホストへの保存と、エディタのターミナルの保存の両方）を決める。`agentCliShellTypes` は
 * `TerminalLabelComputer.agentCliShellTypes`（タブ名を OSC タイトルから取る種別）。undefined なら、前に保存した題を残す。
 *
 * - 利用者が付けた名前は Api として保存する。繋ぎ直しの直後に Config の出どころで題が付け直される
 *   （terminalInstance.ts の InitialCwd）ので、出どころをそのまま保存すると、次の起動で手で付けた名前が消える。
 * - エージェント CLI のタブで、題が OSC タイトルそのものなら、Sequence として保存する。繋ぎ直しでは pty がプロセス名
 *   （Process）を送り直し、Config でも付け直されるので、出どころのまま保存すると次の繋ぎ直しで題が OSC タイトルとして
 *   戻らず、2 回目の起動で題が消える。
 * - それ以外で、前面がネイティブ版 Claude Code（版番号の名前）なら保存しない。版番号や代わりの名前で、前に保存した
 *   会話の題を上書きしないため。
 */
export function paradisTitleToPersist(state: IParadisTabTitleState, agentCliShellTypes: ReadonlySet<GeneralShellType>): IParadisTitleToPersist | undefined {
	if (state.staticTitle) {
		return { title: state.staticTitle, titleSource: TitleEventSource.Api };
	}
	const isAgentCli = state.shellType !== undefined && agentCliShellTypes.has(state.shellType as GeneralShellType);
	if (isAgentCli && state.sequence && state.persistentTitle === state.sequence) {
		return { title: state.sequence, titleSource: TitleEventSource.Sequence };
	}
	if ((state.persistentTitleSource === TitleEventSource.Process || state.persistentTitleSource === TitleEventSource.Config) && paradisIsNativeClaudeVersionName(state.processName)) {
		return undefined;
	}
	return { title: state.persistentTitle, titleSource: state.persistentTitleSource };
}

/**
 * {@link paradisTitleToPersist} が「保存しない」と決めたときに、エディタのターミナルの保存へ入れる題。エディタの保存は
 * 毎回すべてを書き直すので、繋ぎ直しのときに受け取った OSC タイトルがあればそれを書き戻し、無ければプロセス名
 * （版番号）を Process として書く。「Claude Code」のような代わりの名前を Process として書くと、次の繋ぎ直しで
 * 空白の前の「Claude」がプロセス名として入り、pty が前面の変化まで送り直さないのでそのまま残るため。
 */
export function paradisTitleToKeep(restored: { readonly title: string; readonly titleSource: TitleEventSource } | undefined, processName: string): IParadisTitleToPersist {
	return restored?.titleSource === TitleEventSource.Sequence && restored.title ? { title: restored.title, titleSource: TitleEventSource.Sequence } : { title: processName, titleSource: TitleEventSource.Process };
}
