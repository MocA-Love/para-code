/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisDocCommentInPageScript, paradisDocLayerReviewMessage } from '../../common/paradisDocCommentLayer.js';

/** テストの文書の window（ページのスクリプトが知らせたものを `messages` に溜める）。 */
interface ILayerTestWindow extends Window {
	readonly messages: Record<string, unknown>[];
	readonly __paradisDocLayerSwapped: () => void;
}

suite('Paradis doc comment layer (page script)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

	/** Markdown のプレビューと同じ置き方（文書の末尾に層のスクリプト）で、iframe に文書を描く。 */
	async function render(body: string): Promise<{ frame: HTMLIFrameElement; win: ILayerTestWindow }> {
		const frame = mainWindow.document.createElement('iframe');
		frame.style.width = '600px';
		frame.style.height = '400px';
		// 層の shadow root は closed なので、テストでは開いたものにして描いた枠を数える
		const prelude = `<script>window.messages=[];window.__paradisVsCodeApi={postMessage:function(m){window.messages.push(m);}};`
			+ `var a=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return a.call(this,{mode:'open'});};</script>`;
		frame.srcdoc = `<!DOCTYPE html><html><body><div id="paradis-viewer-body">${body}</div>${prelude}`
			+ paradisDocCommentInPageScript('n', 'token', { comment: 'C', newSection: 'N' }, { comments: [] }, '(function(){return true;})')
			+ '</body></html>';
		const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
		mainWindow.document.body.appendChild(frame);
		await loaded;
		await wait(50);
		return { frame, win: frame.contentWindow as ILayerTestWindow };
	}

	function lastBlocks(win: ILayerTestWindow): Record<string, unknown> | undefined {
		return win.messages.filter(message => message.__paradisDocComment === 'blocks').at(-1);
	}

	/** 層が描いた差分の枠の数。 */
	function drawnChanges(win: ILayerTestWindow): number {
		const layer = win.document.querySelector('paradis-doc-comment-layer');
		return [...layer?.shadowRoot?.querySelectorAll<HTMLElement>('div') ?? []].filter(box => box.style.getPropertyValue('box-shadow').includes('2px')).length;
	}

	test('colors only the blocks that changed from the base it was given, never a block hidden in a closed <details>, and nothing without a base or once the base is the current text', async () => {
		const { frame, win } = await render('<p>段落 1</p><p>段落 2</p><details><summary>詳しく</summary><p>隠れた段落</p></details>');
		try {
			const base = lastBlocks(win)?.blocks as string[];
			const root = win.document.getElementById('paradis-viewer-body')!;
			// 比べ元が無いうちに本文が変わっても色は付けない
			root.innerHTML = '<p>段落 1（直した）</p><p>段落 2</p><details><summary>詳しく</summary><p>隠れた段落（直した）</p></details>';
			win.__paradisDocLayerSwapped();
			const withoutBase = { changes: lastBlocks(win)?.changes, drawn: drawnChanges(win) };
			win.postMessage(paradisDocLayerReviewMessage({ blocks: base, show: true }), '*');
			await wait(50);
			const withBase = { changes: lastBlocks(win)?.changes, drawn: drawnChanges(win) };
			win.postMessage(paradisDocLayerReviewMessage({ blocks: base, show: false }), '*');
			await wait(50);
			const hidden = { changes: lastBlocks(win)?.changes, drawn: drawnChanges(win) };
			win.postMessage(paradisDocLayerReviewMessage({ blocks: lastBlocks(win)?.blocks as string[], show: true }), '*');
			await wait(50);
			const checked = { changes: lastBlocks(win)?.changes, drawn: drawnChanges(win) };
			assert.deepStrictEqual({ baseLength: base.length, withoutBase, withBase, hidden, checked }, {
				baseLength: 4,
				withoutBase: { changes: 0, drawn: 0 },
				// 変わったのは 2 つ（見える段落と、閉じた <details> の中の段落）。色は見える方だけ
				withBase: { changes: 2, drawn: 1 },
				hidden: { changes: 2, drawn: 0 },
				checked: { changes: 0, drawn: 0 },
			});
		} finally {
			frame.remove();
		}
	});
});
