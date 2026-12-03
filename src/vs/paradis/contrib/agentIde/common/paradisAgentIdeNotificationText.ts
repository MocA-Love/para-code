/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 通知に入れる文字列から、リンクの記法（`[文字](command:...)`）になる角括弧を外す。
 * 通知の文はリンクを開ける（コマンドも走る）ので、エージェントが決めた名前やターミナルのタイトル
 * （中のプログラムが書ける）を入れる前に通す。角括弧は全角に置き換えて、読める形のまま残す。
 */
export function paradisAgentIdeNotificationText(text: string): string {
	return text.replace(/\[/g, '［').replace(/\]/g, '］');
}
