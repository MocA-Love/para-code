/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex 連携の純粋な変換（Rex の API の形 → モバイルへ送る形、モバイルのキー → Rex のキーの出来事、設定 → 権限）。
 */

import { type IParadisRexKey, type IParadisRexPane, type IParadisRexPaneAgent, type IParadisRexSession, type IParadisRexWindow, type ParadisRexAccess, type ParadisRexPaneState, type ParadisRexPaneWaitKind, type ParadisRexStatus, paradisRexPaneKey } from './paradisRexProtocol.js';

/** Rex のターミナルを作る creator。ほかの種類（ファイル・トンネル）は一覧に出さない。 */
export const PARADIS_REX_TERMINAL_CREATOR = 'com.superlogical.terminal';

// ---- 設定 ----

/** Rex 連携を使うか（既定はオフ）。 */
export const PARADIS_REX_ENABLED_SETTING = 'paradis.rex.enabled';
/** 端末ごとの許可。`{ <mobileId>: 'input' | 'view' }`。載っていない端末には見せない。 */
export const PARADIS_REX_DEVICES_SETTING = 'paradis.rex.devices';

/** Rex のペインを、開いているスマホの大きさに合わせるか（既定はオフ。合わせるのは入力できる端末だけ）。 */
export const PARADIS_REX_FIT_SETTING = 'paradis.rex.fitToPhone';

/**
 * その端末がペインを自分の大きさに合わせてよいか。だめなら理由（`off`: 連携か「合わせる」がオフ・許可が無い、
 * `read-only`: 見るだけの端末。寸法を変えると Mac のプログラムに SIGWINCH が届き、画面が描き直されるため）。
 */
export function paradisRexFitAllowed(enabled: unknown, fit: unknown, access: ParadisRexAccess | undefined): true | 'off' | 'read-only' {
	if (enabled !== true || fit !== true || access === undefined) {
		return 'off';
	}
	return access === 'input' ? true : 'read-only';
}

/** 設定の値から、その端末に何を許すかを決める。 */
export function paradisRexAccessFor(enabled: unknown, devices: unknown, mobileId: string): { readonly status: 'ok'; readonly access: ParadisRexAccess } | { readonly status: Extract<ParadisRexStatus, 'off' | 'denied'> } {
	if (enabled !== true) {
		return { status: 'off' };
	}
	const access = devices !== null && typeof devices === 'object' && !Array.isArray(devices) ? (devices as Record<string, unknown>)[mobileId] : undefined;
	return access === 'input' || access === 'view' ? { status: 'ok', access } : { status: 'denied' };
}

/** 端末の許可を書き換えた設定の値を作る（`undefined` で外す）。ほかの端末の値は残す。 */
export function paradisRexWithDeviceAccess(devices: unknown, mobileId: string, access: ParadisRexAccess | undefined): Record<string, ParadisRexAccess> {
	const next: Record<string, ParadisRexAccess> = {};
	if (devices !== null && typeof devices === 'object' && !Array.isArray(devices)) {
		for (const [id, value] of Object.entries(devices as Record<string, unknown>)) {
			if (value === 'input' || value === 'view') {
				next[id] = value;
			}
		}
	}
	if (access === undefined) {
		delete next[mobileId];
	} else {
		next[mobileId] = access;
	}
	return next;
}

/** 設定の「Rex サーバー」の行に出す様子。 */
export interface IParadisRexServerStatus {
	/** `off`: 連携がオフ（問い合わせない）。`unknown`: まだ確かめていない。 */
	readonly state: 'off' | 'unknown' | 'running' | 'not-running' | 'outdated' | 'error';
	readonly version?: string;
	readonly minVersion?: string;
	readonly sessions?: number;
	readonly panes?: number;
	/** 最後に確かめた時刻（ms）。 */
	readonly checkedAt?: number;
}

// ---- 一覧 ----

/** `session.view` の結果のうち、使う部分。 */
export interface IParadisRexViewBlock {
	readonly block_id?: string | null;
	readonly label?: string;
	readonly creator_name?: string;
}

export interface IParadisRexViewLayer {
	readonly kind?: string;
	readonly state?: string;
	readonly blocks?: readonly IParadisRexViewBlock[] | null;
}

export interface IParadisRexViewWindow {
	readonly window_id?: string | null;
	readonly label?: string;
	readonly focused_block_id?: string | null;
	readonly layers?: readonly IParadisRexViewLayer[] | null;
}

export interface IParadisRexView {
	readonly revision?: number;
	readonly label?: string;
	readonly active_window_id?: string | null;
	readonly windows?: readonly IParadisRexViewWindow[] | null;
}

/** `session.list_blocks` の 1 件のうち、使う部分。 */
export interface IParadisRexListedBlock {
	readonly block_id?: string;
	readonly label?: string;
	readonly creator_name?: string;
	readonly placement?: string;
}

/** ペインごとに、Rex の出来事から覚えている様子。 */
export interface IParadisRexPaneLive {
	readonly title?: string;
	readonly state?: ParadisRexPaneState;
	readonly waitKind?: ParadisRexPaneWaitKind;
	readonly exited?: boolean;
}

const PANE_STATES = new Set<string>(['idle', 'working', 'done', 'blocked', 'error']);
const WAIT_KINDS = new Set<string>(['permission', 'question', 'auth']);

function clip(value: string | undefined, max = 200): string {
	if (value === undefined) {
		return '';
	}
	// 制御文字は表示の崩れ・なりすましの元になるので外す
	const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e]/g, '');
	return clean.length > max ? clean.slice(0, max) : clean;
}

function pane(hostId: string, block: { readonly block_id?: string | null; readonly label?: string }, focused: boolean, live: ReadonlyMap<string, IParadisRexPaneLive>, floating: boolean, agents: ReadonlyMap<string, IParadisRexPaneAgent> | undefined): IParadisRexPane | undefined {
	const blockId = block.block_id;
	if (typeof blockId !== 'string' || !blockId.startsWith('block:')) {
		return undefined;
	}
	const info = live.get(blockId);
	const title = clip(info?.title);
	const agent = agents?.get(blockId);
	return {
		pane: paradisRexPaneKey(hostId, blockId),
		blockId,
		label: clip(block.label),
		focused,
		...(title.length > 0 ? { title } : {}),
		...(info?.state !== undefined ? { state: info.state } : {}),
		...(info?.state === 'blocked' && info.waitKind !== undefined ? { waitKind: info.waitKind } : {}),
		...(floating ? { floating: true as const } : {}),
		...(info?.exited === true ? { exited: true as const } : {}),
		...(agent !== undefined ? { agent } : {}),
	};
}

/** Rex のセッションの見え方（`session.view`）と置かれていないブロック（`list_blocks`）から、一覧の 1 セッションを作る。 */
export function paradisRexSessionFromView(hostId: string, sessionId: string, label: string, view: IParadisRexView | undefined, listed: readonly IParadisRexListedBlock[] | undefined, live: ReadonlyMap<string, IParadisRexPaneLive>, agents?: ReadonlyMap<string, IParadisRexPaneAgent>): IParadisRexSession {
	const windows: IParadisRexWindow[] = [];
	for (const window of view?.windows ?? []) {
		if (typeof window.window_id !== 'string') {
			continue;
		}
		const panes: IParadisRexPane[] = [];
		const seen = new Set<string>();
		for (const layer of window.layers ?? []) {
			// 最小化した浮いた層も動いているので一覧には出す
			const floating = layer.kind !== 'tiled';
			for (const block of layer.blocks ?? []) {
				if (block.creator_name !== undefined && block.creator_name !== PARADIS_REX_TERMINAL_CREATOR) {
					continue;
				}
				const item = pane(hostId, block, block.block_id === window.focused_block_id, live, floating, agents);
				if (item !== undefined && !seen.has(item.blockId)) {
					seen.add(item.blockId);
					panes.push(item);
				}
			}
		}
		windows.push({ windowId: window.window_id, label: clip(window.label), active: window.window_id === view?.active_window_id, panes });
	}
	const detached: IParadisRexPane[] = [];
	for (const block of listed ?? []) {
		if (block.placement !== 'detached' || (block.creator_name !== undefined && block.creator_name !== PARADIS_REX_TERMINAL_CREATOR)) {
			continue;
		}
		const item = pane(hostId, block, false, live, false, agents);
		if (item !== undefined) {
			detached.push(item);
		}
	}
	return { sessionId, label: clip(label), windows, ...(detached.length > 0 ? { detached } : {}) };
}

/** `program_status` の記録（または `program_status_changed` の record）の根から、ペインの状態を読む。 */
export function paradisRexStatusFromRecord(record: unknown): Pick<IParadisRexPaneLive, 'state' | 'waitKind'> {
	if (record === null || typeof record !== 'object') {
		return {};
	}
	const { state, kind } = record as { state?: unknown; kind?: unknown };
	if (typeof state !== 'string') {
		return {};
	}
	// 知らない値は idle として読む（Rex の取り決め）
	const known = PANE_STATES.has(state) ? state as ParadisRexPaneState : 'idle';
	return { state: known, ...(known === 'blocked' && typeof kind === 'string' && WAIT_KINDS.has(kind) ? { waitKind: kind as ParadisRexPaneWaitKind } : {}) };
}

// ---- キー ----

/** `block.event` の `key` の payload（`client.key` の `key` と同じ形）。 */
export interface IParadisRexKeyEventPayload {
	readonly key: string;
	readonly mods: string;
	readonly consumed_mods: string;
	readonly text: string;
	readonly unshifted_codepoint: number;
	readonly composing: false;
	readonly action: 'press';
}

const NAMED_KEYS: Readonly<Record<string, { readonly code: string; readonly text?: string; readonly codepoint?: number }>> = {
	'enter': { code: 'enter' },
	'escape': { code: 'escape' },
	'tab': { code: 'tab' },
	'backspace': { code: 'backspace' },
	'delete': { code: 'delete' },
	'space': { code: 'space', text: ' ', codepoint: 0x20 },
	'up': { code: 'arrow_up' },
	'down': { code: 'arrow_down' },
	'left': { code: 'arrow_left' },
	'right': { code: 'arrow_right' },
	'home': { code: 'home' },
	'end': { code: 'end' },
	'page-up': { code: 'page_up' },
	'page-down': { code: 'page_down' },
	'insert': { code: 'insert' },
};

/** モバイルのキーを Rex のキーの出来事にする。Rex が端末のモード（application cursor など）に合わせて送る。 */
export function paradisRexKeyEvent(key: IParadisRexKey): IParadisRexKeyEventPayload | undefined {
	const mods = [key.shift === true ? 'shift' : undefined, key.ctrl === true ? 'ctrl' : undefined, key.alt === true ? 'alt' : undefined].filter(m => m !== undefined).join('+');
	const named = NAMED_KEYS[key.name];
	if (named !== undefined) {
		const types = key.ctrl !== true && key.alt !== true && named.text !== undefined;
		return { key: named.code, mods, consumed_mods: '', text: types ? named.text! : '', unshifted_codepoint: named.codepoint ?? 0, composing: false, action: 'press' };
	}
	if (/^f([1-9]|1[0-2])$/.test(key.name)) {
		return { key: key.name, mods, consumed_mods: '', text: '', unshifted_codepoint: 0, composing: false, action: 'press' };
	}
	if (/^[a-z]$/.test(key.name)) {
		const codepoint = key.name.charCodeAt(0);
		// Ctrl・Alt を伴わない文字は、その文字を打つ（Shift なら大文字）
		const types = key.ctrl !== true && key.alt !== true;
		const text = types ? (key.shift === true ? key.name.toUpperCase() : key.name) : '';
		return { key: `key_${key.name}`, mods, consumed_mods: types && key.shift === true ? 'shift' : '', text, unshifted_codepoint: codepoint, composing: false, action: 'press' };
	}
	return undefined;
}

/**
 * 切れた後の `rex-open` が、つなぎ直しか（利用者が画面を開き直したのではないか）。
 *
 * アプリの世代は端末で 1 本の通し番号で、つなぎ直すと開いていたペインの数だけ進む。画面を閉じて開くと、閉じるときと開くときに
 * 1 つずつ進む（閉じた知らせは、切れている間は届かない）。開いていたのが 1 つなら確実に見分けられ、2 つ以上で重なるときは
 * つなぎ直しとみなす（Mac から取らない側に倒す）。アプリを起動し直すと番号は最初に戻る。
 */
export function paradisRexIsReconnect(epoch: number, epochAtDrop: number, openAtDrop: number): boolean {
	return epoch > epochAtDrop && epoch <= epochAtDrop + openAtDrop;
}
