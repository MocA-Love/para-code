/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisOffscreenTabSpin, paradisIsTabIconVisible, paradisTabSpinDelay } from '../../browser/paradisOffscreenTabSpin.js';

suite('Paradis offscreen tab spin', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const rect = (left: number, width: number) => new DOMRect(left, 0, width, width > 0 ? 24 : 0);

	/** 知らせを手で送る IntersectionObserver と、回転の代わりの CSS。 */
	function setup() {
		const observed = new Set<Element>();
		let notify: ((entries: IntersectionObserverEntry[]) => void) | undefined;
		class FakeObserver {
			constructor(callback: IntersectionObserverCallback) { notify = entries => callback(entries, this as unknown as IntersectionObserver); }
			observe(target: Element) { observed.add(target); }
			unobserve(target: Element) { observed.delete(target); }
			disconnect() { observed.clear(); }
		}
		const style = mainWindow.document.head.appendChild(mainWindow.document.createElement('style'));
		style.textContent = '.paradis-spin-test::before { content: ""; animation: paradis-spin-test 1.5s infinite; } @keyframes paradis-spin-test { 100% { transform: rotate(360deg); } }';
		return { observed, FakeObserver, style, notify: (entries: IntersectionObserverEntry[]) => notify!(entries) };
	}

	test('アイコンはラベルの左端の 16px が見えているかで決める', () => {
		const label = rect(100, 80);
		assert.deepStrictEqual([
			paradisIsTabIconVisible(label, rect(100, 80)),
			// 右側が切れていてもアイコンは見えている
			paradisIsTabIconVisible(label, rect(100, 4)),
			// 左側が切れて、名前の後ろだけが見えている
			paradisIsTabIconVisible(label, rect(116, 64)),
			paradisIsTabIconVisible(label, rect(0, 0)),
		], [true, true, false, false]);
	});

	test('止めていた間も回っていたときの角度から始める', () => {
		assert.deepStrictEqual([
			paradisTabSpinDelay(1000, 1000, 1500),
			paradisTabSpinDelay(1400, 1000, 1500),
			paradisTabSpinDelay(1000 + 1500 * 7 + 250, 1000, 1500),
		], [0, -400, -250]);
	});

	test('並びの外へ出たら止め、戻ったら同じ角度から回し、作業が終わったら見張りをやめる', () => {
		const { observed, FakeObserver, notify, style } = setup();
		const label = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		label.className = 'paradis-spin-test paradis-terminal-tab-working';
		let now = 1000;
		store.add(new ParadisOffscreenTabSpin(mainWindow, FakeObserver, () => now));
		const start = () => label.dispatchEvent(new AnimationEvent('animationstart', { bubbles: true, pseudoElement: '::before', elapsedTime: 0 }));
		const see = (visible: boolean) => notify([{ target: label, boundingClientRect: rect(0, 80), intersectionRect: visible ? rect(0, 80) : rect(0, 0) } as unknown as IntersectionObserverEntry]);
		const read = () => ({ watched: observed.has(label), stopped: label.dataset.paradisTabSpin !== undefined, phase: label.style.getPropertyValue('--paradis-terminal-tab-spin-phase') });

		const steps = [];
		start();
		see(true);
		steps.push(read());
		now = 1300;
		see(false);
		steps.push(read());
		now = 1000 + 1500 * 3 + 600;
		see(true);
		steps.push(read());
		// 回し直した知らせは、新しい作業の始まりと数えない
		start();
		steps.push(read());
		// 同じラベルで次の作業が始まったら、角度は 0 から
		now = 9000;
		start();
		steps.push(read());
		label.classList.remove('paradis-terminal-tab-working');
		label.dispatchEvent(new AnimationEvent('animationcancel', { bubbles: true, pseudoElement: '::before' }));
		steps.push(read());
		label.remove();
		style.remove();
		assert.deepStrictEqual(steps, [
			{ watched: true, stopped: false, phase: '' },
			{ watched: true, stopped: true, phase: '' },
			{ watched: true, stopped: false, phase: '-600ms' },
			{ watched: true, stopped: false, phase: '-600ms' },
			{ watched: true, stopped: false, phase: '' },
			{ watched: false, stopped: false, phase: '' },
		]);
	});

	test('並びの外で止めたまま閉じたタブと作業が終わったタブを、ほかのタブの知らせで外す', () => {
		const { observed, FakeObserver, notify, style } = setup();
		const labels = ['closed', 'finished', 'other', 'next'].map(id => {
			const label = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
			label.id = id;
			label.className = 'paradis-spin-test paradis-terminal-tab-working';
			return label;
		});
		const [closed, finished, other, next] = labels;
		store.add(new ParadisOffscreenTabSpin(mainWindow, FakeObserver, () => 1000));
		const start = (label: HTMLElement) => label.dispatchEvent(new AnimationEvent('animationstart', { bubbles: true, pseudoElement: '::before', elapsedTime: 0 }));
		const hide = (label: HTMLElement) => notify([{ target: label, boundingClientRect: rect(0, 80), intersectionRect: rect(0, 0) } as unknown as IntersectionObserverEntry]);
		const watched = () => [...observed].map(label => label.id);

		const steps = [];
		for (const label of [closed, finished, other]) {
			start(label);
			hide(label);
		}
		steps.push(watched());
		closed.remove();
		hide(other);
		steps.push(watched());
		finished.classList.remove('paradis-terminal-tab-working');
		start(next);
		steps.push(watched());
		const finishedStopped = finished.dataset.paradisTabSpin !== undefined;
		labels.forEach(label => label.remove());
		style.remove();
		assert.deepStrictEqual({ steps, finishedStopped }, {
			steps: [['closed', 'finished', 'other'], ['finished', 'other'], ['other', 'next']],
			finishedStopped: false,
		});
	});
});
