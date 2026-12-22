/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// タブの並びの外へスクロールした「作業中」の回転アイコンを止め、見えたら、止めなかったときと同じ角度から回す。
//
// 見えない要素の動きは合成スレッドに任せられず（Chromium の「見た目に変化が無い」）、ウィンドウのどこかが描き直される
// たびに描画の層を全部組み直させる（1 回 約 0.6ms）。端末の出力が 1 回あるたびに起きるので、見えていないのに重い。

import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';

/** 回っているタブのラベルのクラス（`paradisTerminalTabStatus.contribution.ts` の `TAB_ICONS.working`）。 */
const WORKING_CLASS = 'paradis-terminal-tab-working';
/** 止めている印（`data-paradis-tab-spin="off"`）。クラスはラベルの作り直しで消えるので、属性に持つ。 */
const SPIN_ATTRIBUTE = 'paradisTabSpin';
const PHASE_PROPERTY = '--paradis-terminal-tab-spin-phase';
/** ラベルの左端からアイコンの右端まで。 */
const ICON_WIDTH = 16;

type Rect = Pick<DOMRectReadOnly, 'left' | 'right' | 'width' | 'height'>;

/** ラベルの見えている範囲に、左端のアイコンが少しでも入っているか。 */
export function paradisIsTabIconVisible(label: Rect, visible: Rect): boolean {
	return visible.width > 0 && visible.height > 0 && visible.left < label.left + ICON_WIDTH && visible.right > label.left;
}

/** `startedAt` から止めずに回していたときの、いまの角度に当たる animation-delay（ミリ秒。0 以下）。 */
export function paradisTabSpinDelay(now: number, startedAt: number, period: number): number {
	const elapsed = (now - startedAt) % period;
	return elapsed > 0 ? -elapsed : 0;
}

interface ITrackedLabel {
	/** 角度が 0 だった時刻（document の timeline）。 */
	startedAt: number;
	readonly period: number;
	/** 自分で回し直した直後か（次の animationstart を新しい回転と数えない）。 */
	resuming: boolean;
}

type ObserverConstructor = new (callback: IntersectionObserverCallback, options?: IntersectionObserverInit) => Pick<IntersectionObserver, 'observe' | 'unobserve' | 'disconnect'>;

/** 1 つのウィンドウのタブの回転を見張る。 */
export class ParadisOffscreenTabSpin extends Disposable {

	private readonly labels = new Map<HTMLElement, ITrackedLabel>();
	private readonly observer: InstanceType<ObserverConstructor>;

	constructor(
		private readonly targetWindow: Window & typeof globalThis,
		observerCtor: ObserverConstructor = targetWindow.IntersectionObserver,
		private readonly now: () => number = () => Number(targetWindow.document.timeline.currentTime ?? 0),
	) {
		super();
		// アイコンはラベルの左端だけなので、ラベルの見え方が少し変わるたびに知らせてもらう
		this.observer = new observerCtor(entries => this.onVisibility(entries), { threshold: Array.from({ length: 21 }, (_, index) => index / 20) });
		this._register(toDisposable(() => {
			this.observer.disconnect();
			for (const label of [...this.labels.keys()]) {
				this.forget(label);
			}
		}));
		const root = targetWindow.document.documentElement;
		this._register(addDisposableListener(root, 'animationstart', event => this.onAnimationStart(event as AnimationEvent)));
		this._register(addDisposableListener(root, 'animationcancel', event => this.onAnimationCancel(event as AnimationEvent)));
	}

	private onAnimationStart(event: AnimationEvent): void {
		const label = event.target as HTMLElement;
		if (event.pseudoElement !== '::before' || !label.classList.contains(WORKING_CLASS)) {
			return;
		}
		this.sweep();
		const tracked = this.labels.get(label);
		if (tracked?.resuming) {
			tracked.resuming = false;
			return;
		}
		const startedAt = this.now() - event.elapsedTime * 1000;
		if (tracked) {
			// 同じラベルで新しい作業が始まった
			label.style.removeProperty(PHASE_PROPERTY);
			tracked.startedAt = startedAt;
			return;
		}
		const period = parseFloat(this.targetWindow.getComputedStyle(label, '::before').animationDuration) * 1000;
		if (period > 0) {
			this.labels.set(label, { startedAt, period, resuming: false });
			this.observer.observe(label);
		}
	}

	private onAnimationCancel(event: AnimationEvent): void {
		const label = event.target as HTMLElement;
		// 自分で止めたとき（作業中のまま）は見張りを続ける
		if (this.labels.has(label) && !label.classList.contains(WORKING_CLASS)) {
			this.forget(label);
		}
	}

	private onVisibility(entries: readonly IntersectionObserverEntry[]): void {
		this.sweep();
		for (const entry of entries) {
			const label = entry.target as HTMLElement;
			const tracked = this.labels.get(label);
			if (!tracked) {
				continue;
			}
			const stopped = label.dataset[SPIN_ATTRIBUTE] !== undefined;
			if (!paradisIsTabIconVisible(entry.boundingClientRect, entry.intersectionRect)) {
				label.dataset[SPIN_ATTRIBUTE] = 'off';
			} else if (stopped) {
				tracked.resuming = true;
				label.style.setProperty(PHASE_PROPERTY, `${paradisTabSpinDelay(this.now(), tracked.startedAt, tracked.period)}ms`);
				delete label.dataset[SPIN_ATTRIBUTE];
			}
		}
	}

	/**
	 * 閉じたタブと、作業が終わったタブを外す。並びの外で止めている間は、見え方が変わらず動きも無いので、どちらの知らせも
	 * 来ない。ほかのタブの知らせのついでに掃く。
	 */
	private sweep(): void {
		for (const label of [...this.labels.keys()]) {
			if (!label.isConnected || !label.classList.contains(WORKING_CLASS)) {
				this.forget(label);
			}
		}
	}

	private forget(label: HTMLElement): void {
		this.labels.delete(label);
		this.observer.unobserve(label);
		delete label.dataset[SPIN_ATTRIBUTE];
		label.style.removeProperty(PHASE_PROPERTY);
	}
}
