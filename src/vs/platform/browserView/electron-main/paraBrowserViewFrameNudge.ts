/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { WebContents, WebContentsView } from 'electron';

/**
 * How long one capture may stay in flight before another may start. `capturePage` on a surface
 * that is not drawing can take a while or never settle; the nudge must not stay stuck behind it.
 */
export const PARA_BROWSER_VIEW_CAPTURE_NUDGE_DEADLINE_MS = 2_000;

/** After this many captures in a row miss the deadline, the view is no longer nudged this way. */
export const PARA_BROWSER_VIEW_CAPTURE_NUDGE_MAX_EXPIRED = 3;

/** The parts of the view's window this needs (a `BrowserWindow`). */
export interface IParaBrowserViewNudgeWindow {
	isDestroyed(): boolean;
	isFocused(): boolean;
	isVisible(): boolean;
	isMinimized(): boolean;
}

/**
 * Keeps a shown agent-bound view drawing while its window is minimized, hidden, or not in front
 * (behind another app, on another Space). Such a view is not drawn either, so viz stops sending it
 * BeginFrames the same way it does for a hidden view. Toggling its visibility would flash when the
 * window is in fact on screen, so this asks for a 1x1 capture instead: the capture path draws the
 * surface without changing what the user sees. At most one capture is in flight per view, and one
 * that has not settled within {@link PARA_BROWSER_VIEW_CAPTURE_NUDGE_DEADLINE_MS} no longer blocks the next.
 */
export class ParaBrowserViewCaptureNudge {
	private inFlightSince: number | undefined;
	/** Captures in a row that never settled within the deadline. */
	private consecutiveExpired = 0;
	private disabled = false;

	constructor(private readonly now: () => number = Date.now) { }

	/**
	 * Draw this view exactly once while it stays hidden, then hide it again.
	 *
	 * A hidden view is never drawn by the display compositor, so viz keeps counting undrawn
	 * CompositorFrames and cuts off BeginFrame delivery once more than three pile up
	 * (`CompositorFrameSinkSupport::ShouldSendBeginFrame`). The counter only moves in
	 * `OnSurfaceWillDraw()`, i.e. when the surface is actually drawn, so a view that stays hidden
	 * never recovers on its own — it sits at roughly 1fps until something draws it. That starves
	 * `requestAnimationFrame` and `IntersectionObserver`, which is exactly what automation waits on
	 * before clicking. Normally Chromium would have hidden the renderer too and none of this would
	 * run, but `setBackgroundThrottling(false)` keeps it producing frames nobody draws.
	 *
	 * Briefly showing the view puts its surface back on the draw path and resets the counter. This
	 * mirrors what the screenshot path already does, and deliberately pokes the underlying
	 * `WebContentsView` rather than `BrowserView.setVisible` so the view's intended visibility and its
	 * visibility event are left untouched (moved here from `BrowserView.nudgeHiddenFrame`).
	 *
	 * @returns whether a nudge was performed.
	 * @param canDraw the view is not disposed and has been laid out at least once
	 * @param win the window the view is currently in
	 */
	nudgeView(view: Pick<WebContentsView, 'getVisible' | 'setVisible' | 'webContents'>, canDraw: boolean, win: IParaBrowserViewNudgeWindow | undefined): boolean {
		// `canDraw` includes BrowserView's `_hasBeenLaidOut`, which mirrors the guard in setVisible(): a view
		// that was never laid out is not in the window's content view yet, so showing it would not draw anything anyway.
		if (!canDraw || view.webContents.isDestroyed()) {
			return false;
		}
		if (view.getVisible()) {
			// A shown view in a minimized / hidden / background window is not drawn either; nudge it with a 1x1 capture instead of a visibility toggle.
			return this.nudge(win, view.webContents);
		}
		try {
			view.setVisible(true);
		} finally {
			view.setVisible(false);
		}
		return true;
	}

	/** @returns whether a capture was requested. */
	nudge(win: IParaBrowserViewNudgeWindow | undefined, webContents: Pick<WebContents, 'capturePage'>): boolean {
		if (this.disabled || !win || win.isDestroyed()) {
			return false;
		}
		if (win.isFocused() && win.isVisible() && !win.isMinimized()) {
			return false;
		}
		const startedAt = this.now();
		if (this.inFlightSince !== undefined) {
			if (startedAt - this.inFlightSince < PARA_BROWSER_VIEW_CAPTURE_NUDGE_DEADLINE_MS) {
				return false;
			}
			// The previous capture never settled. After a few in a row, capturing does not work for
			// this view; stop piling up captures that never complete.
			if (++this.consecutiveExpired >= PARA_BROWSER_VIEW_CAPTURE_NUDGE_MAX_EXPIRED) {
				this.disabled = true;
				return false;
			}
		}
		this.inFlightSince = startedAt;
		const settle = () => {
			if (this.inFlightSince === startedAt) {
				this.inFlightSince = undefined;
				this.consecutiveExpired = 0;
			}
		};
		try {
			webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }, { stayHidden: true }).then(settle, settle);
		} catch {
			settle();
			return false;
		}
		return true;
	}
}

/**
 * Runs the nudge of a view through upstream's capture gate (`BrowserViewCaptureGate.applyChange`), like the other changes
 * to the view: while a capture enlarges the page beyond the view, toggling the view or a 1x1 capture would cut it short,
 * so the nudge waits until that capture is done. At most one nudge waits. A nudge that never runs (the gate is disposed,
 * or a change queued before it throws) stops blocking the next one after `maxWaitMs`, and a nudge that throws is dropped
 * so it does not take the capture or the changes queued after it down with it.
 */
export class ParaBrowserViewGatedNudge {
	private waitingSince: number | undefined;

	constructor(
		private readonly applyChange: (change: () => void) => void,
		private readonly maxWaitMs: number,
		private readonly now: () => number = Date.now,
	) { }

	/** @returns whether the nudge ran right away and drew the view. */
	nudge(run: () => boolean): boolean {
		const startedAt = this.now();
		if (this.waitingSince !== undefined && startedAt - this.waitingSince < this.maxWaitMs) {
			return false;
		}
		this.waitingSince = startedAt;
		let nudged = false;
		this.applyChange(() => {
			if (this.waitingSince === startedAt) {
				this.waitingSince = undefined;
			}
			try {
				nudged = run();
			} catch {
				// best-effort keepalive: the next nudge tries again
			}
		});
		return nudged;
	}
}
