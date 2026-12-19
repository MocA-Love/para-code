/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントの TUI（Claude Code / Codex）へ、質問・承認の回答を打鍵として流す部品。
//
// もとはモバイル中継の renderer 側（mobileRelay/electron-browser/paradisMobileWorkspaceProvider.ts）に
// あったものを、デスクトップのチャット表示からも使えるよう切り出した（フェーズ6）。キー列そのものは
// mobileRelay/common/paradisAgentQuestionKeys.ts が組み立てる。ここは「いつ・どう流すか」だけを持つ。

import { ITerminalInstance } from '../../../../workbench/contrib/terminal/browser/terminal.js';

// 画面の文字列だけを見る部分は common に移した（Rex のペインからも使う）。今までの import 先のまま使えるよう、ここから出し直す
export * from '../common/paradisAgentTuiScreen.js';

/**
 * ターミナルの**見えている範囲**だけを文字列にする。
 *
 * `getContentsAsText()` を引数無しで呼ぶと**スクロールバック全体**（既定1000行、設定次第でもっと）
 * を走査する。目印の照合にそれを使うと、**過去に同じ質問が出ていれば履歴に必ず当たる**ので
 * 「もう描かれている」と誤判定し、待ちの意味が消える。同じ質問へ答え直すケース（まさに直したい
 * 場面）ほど確実に踏むので、可視領域に限ること。走査量が数十行で収まる利点もある。
 */
export function paradisVisibleTerminalText(instance: ITerminalInstance): string {
	const raw = instance.xterm?.raw;
	if (raw === undefined) {
		return '';
	}
	const buffer = raw.buffer.active;
	const lines: string[] = [];
	for (let y = buffer.baseY; y < buffer.baseY + raw.rows; y++) {
		lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
	}
	return lines.join('\n');
}

/**
 * {@link paradisVisibleTerminalText} と同じ範囲を、端末の自動折り返しでつながっている行（`isWrapped`）を 1 行にまとめて返す。
 * 許可の確認の選択肢を読むときに使う（W2-21 のシミュレータ確認: 長い選択肢が画面の幅で折り返されると、続きが 0 桁目から
 * 始まり、字下げで続きの行と見分けられずに後ろの選択肢が読めなかった）。見えている範囲の先頭が折り返しの途中なら、
 * その行の頭まではさかのぼらない。
 */
export function paradisVisibleTerminalLogicalText(instance: ITerminalInstance): string {
	const raw = instance.xterm?.raw;
	if (raw === undefined) {
		return '';
	}
	const buffer = raw.buffer.active;
	const lines: string[] = [];
	for (let y = buffer.baseY; y < buffer.baseY + raw.rows; y++) {
		const line = buffer.getLine(y);
		const text = line?.translateToString(true) ?? '';
		if (line?.isWrapped === true && lines.length > 0) {
			lines[lines.length - 1] += text;
		} else {
			lines.push(text);
		}
	}
	return lines.join('\n');
}
