/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録の確認で使う Touch ID の、main プロセスのチャネルの名前と答え（renderer と main で共有）。

/** main プロセスのチャネル。 */
export const PARADIS_CLI_TOUCH_ID_CHANNEL = 'paradisCliTouchId';

export const enum ParadisCliTouchIdMethod {
	/** この Mac で Touch ID を使えるか。 */
	CanPrompt = 'canPrompt',
	/** Touch ID を求める（引数は理由の文）。 */
	Prompt = 'prompt',
}

/** Touch ID の結果。`unavailable` は使えない（Touch ID の無い Mac・macOS 以外）。 */
export type ParadisCliTouchIdResult = 'ok' | 'failed' | 'unavailable';
