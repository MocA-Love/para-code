/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 完全に隠れた（ほかの窓に覆われた・最小化した）ウィンドウで、止まらない小さな動きを休ませる。
//
// ふだんは Chromium が隠れたウィンドウの描画を止めるので、何もしなくてよい。モバイルがつながっている間は、応答を遅らせない
// ために間引きを止めていて（paradisMobileBackgroundThrottling.ts）、隠れたウィンドウも見えている扱いで動き続ける。その間も
// 効くように、見えているかを main で判定する。ほかのアプリが前面でも、ウィンドウが少しでも見えていれば止めない。

/** 休ませる動き。終わりを待つ処理（閉じるときの 1 回だけの動きなど）が止まらないよう、回り続けるものだけを挙げる。 */
const PAUSED = [
	'.paradis-agent-dot',
	'.paradis-agent-live-dot',
	'.paradis-status-dot',
	'.paradis-bot-face *',
	'.paradis-agent-chat-header-face-dots > i',
	'.paradis-agent-chat-header-face-ask',
	'.paradis-terminal-tab-working::before',
	'.codicon-modifier-spin',
	'.codicon-modifier-spin::before',
];
export const PARADIS_HIDDEN_WINDOW_MOTION_CSS = `${PAUSED.join(', ')} { animation-play-state: paused !important; }`;

/** 見張るウィンドウ（BrowserWindow の使う部分だけ）。 */
export interface IParadisMotionWindow {
	isDestroyed(): boolean;
	/** 一度も出していないウィンドウでは false。macOS では、ほかの窓に覆われても true のまま（実測）。 */
	isVisible(): boolean;
	isMinimized(): boolean;
	on(event: 'show' | 'hide' | 'minimize' | 'restore' | 'focus', listener: () => void): unknown;
	readonly webContents: {
		on(event: 'dom-ready', listener: () => void): unknown;
		insertCSS(css: string): Promise<string>;
		removeInsertedCSS(key: string): Promise<void>;
	};
}

/** 1 つのウィンドウの動きを、隠れている間だけ休ませる。 */
export function paradisPauseMotionWhileHidden(window: IParadisMotionWindow): void {
	let insertedKey: string | undefined;
	/** 読み込み直しの回数（入れている途中で読み込み直したら、前の文書の CSS を持っていることにしない）。 */
	let documents = 0;
	let running = false;
	let again = false;
	/** 覆われたか。isVisible() では分からないので、覆われると来る hide と、見えると来る show で覚える。 */
	let covered = false;
	const hidden = () => covered || window.isMinimized() || !window.isVisible();
	const update = async () => {
		if (running) {
			again = true;
			return;
		}
		running = true;
		try {
			do {
				again = false;
				if (window.isDestroyed()) {
					return;
				}
				if (hidden() && insertedKey === undefined) {
					const current = documents;
					const key = await window.webContents.insertCSS(PARADIS_HIDDEN_WINDOW_MOTION_CSS);
					insertedKey = current === documents ? key : undefined;
				} else if (!hidden() && insertedKey !== undefined) {
					const key = insertedKey;
					insertedKey = undefined;
					await window.webContents.removeInsertedCSS(key);
				}
			} while (again);
		} catch {
			// 読み込み直し・閉じる途中。次の dom-ready か見え方の変化でやり直す
		} finally {
			running = false;
		}
	};
	for (const event of ['show', 'hide', 'minimize', 'restore', 'focus'] as const) {
		window.on(event, () => {
			if (event !== 'minimize') {
				covered = event === 'hide';
			}
			void update();
		});
	}
	window.webContents.on('dom-ready', () => {
		// 読み込み直すと、入れた CSS は消える
		documents++;
		insertedKey = undefined;
		void update();
	});
}
