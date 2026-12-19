/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のペインの見えている画面の文字（質問・承認の答えを打つ前に画面を確かめるため）。
 *
 * `com.superlogical.terminal.format` の `text` は履歴を含む全部なので、`terminal.size` の行数ぶんを末尾から取る（今の
 * ターミナルの `paradisVisibleTerminalText` と同じ範囲）。`unwrap` を付けた方は、端末の自動折り返しでつながった行を
 * 1 行にまとめたもの（`paradisVisibleTerminalLogicalText` と同じ使い方）。
 *
 * 画面の確かめの手順（paradisAgentInteractionAnswer.ts）は画面を同期で読むので、答えている間だけ短い間隔で読み直して
 * 手元に置く（{@link ParadisRexScreenText.start}）。キーを打った後は読み直しを待つ。
 */

import type { ParadisRexControl } from './paradisRexConnection.js';

const CHUNK_BYTES = 256 * 1024;
/** 履歴がこれより大きければ読みやめる（画面は末尾にあるので、途中で読みやめた結果は使わない）。 */
const MAX_BYTES = 64 * 1024 * 1024;
/** 手元に残す末尾の量（画面の行数ぶんには十分な大きさ）。 */
const TAIL_KEEP_CHARS = 256 * 1024;
const REFRESH_MS = 250;

export class ParadisRexScreenText {

	text = '';
	logical = '';
	private rows = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	private reading: Promise<void> | undefined;

	private constructor(private readonly control: ParadisRexControl, private readonly target: { readonly session_id: string; readonly block_id: string }) { }

	/** 読み始める（最初の画面を読み終えてから返る）。終わったら dispose する。 */
	static async start(control: ParadisRexControl, target: { readonly session_id: string; readonly block_id: string }): Promise<ParadisRexScreenText> {
		const screen = new ParadisRexScreenText(control, target);
		const size = await control.call<{ rows?: unknown }>('com.superlogical.terminal.size', { ...target, args: {} });
		screen.rows = typeof size.rows === 'number' && Number.isSafeInteger(size.rows) && size.rows > 0 ? Math.min(size.rows, 500) : 50;
		await screen.refresh();
		screen.loop();
		return screen;
	}

	/** 今の画面を読み直す（重なった呼び出しは 1 回にまとめる）。 */
	refresh(): Promise<void> {
		this.reading ??= this.read().finally(() => { this.reading = undefined; });
		return this.reading;
	}

	/** キーを打った後の画面を読む（打つ前に始まっていた読み取りが終わるのを待ってから、もう一度読む）。 */
	async refreshAfterInput(): Promise<void> {
		await this.reading?.catch(() => undefined);
		await this.refresh();
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.timer);
	}

	private loop(): void {
		if (this.disposed) {
			return;
		}
		this.timer = setTimeout(() => {
			void this.refresh().catch(() => undefined).finally(() => this.loop());
		}, REFRESH_MS);
	}

	private async read(): Promise<void> {
		const [text, logical] = await Promise.all([this.format(false), this.format(true)]);
		if (!this.disposed) {
			this.text = lastLines(text, this.rows);
			this.logical = lastLines(logical, this.rows);
		}
	}

	private async format(unwrap: boolean): Promise<string> {
		const first = await this.control.call<{ content?: unknown; id?: unknown; eof?: unknown }>('com.superlogical.terminal.format', {
			...this.target,
			// 行末の空白は落とさない（落とすと下端の空の行が消え、見えている範囲より上の行が混ざる）
			args: { format: 'text', unwrap, max_bytes: CHUNK_BYTES },
		});
		let content = typeof first.content === 'string' ? first.content : '';
		if (typeof first.id === 'number' && first.eof !== true) {
			let offset = Buffer.byteLength(content, 'utf8');
			for (; ;) {
				const next = await this.control.call<{ data?: unknown; eof?: unknown }>('com.superlogical.terminal.blob_read', { ...this.target, args: { id: first.id, offset, max_bytes: CHUNK_BYTES } });
				const data = typeof next.data === 'string' ? next.data : '';
				// 画面は末尾にある。手元には末尾だけを残す
				content = (content + data).slice(-TAIL_KEEP_CHARS);
				offset += Buffer.byteLength(data, 'utf8');
				if (next.eof === true || data.length === 0) {
					break;
				}
				if (offset > MAX_BYTES) {
					// 末尾まで読めなかった画面で確かめない（古い確認を今の画面と取り違えうる）
					throw new Error('Rex terminal scrollback is too large to read the screen');
				}
			}
		}
		return content;
	}
}

/** 末尾の `rows` 行（最後の改行の後の空の行は数えない）。行末の空白は落とす（今のターミナルの画面の文字と同じ）。 */
function lastLines(text: string, rows: number): string {
	const lines = text.replace(/\n$/, '').split('\n');
	return lines.slice(Math.max(0, lines.length - rows)).map(line => line.replace(/\s+$/, '')).join('\n');
}
