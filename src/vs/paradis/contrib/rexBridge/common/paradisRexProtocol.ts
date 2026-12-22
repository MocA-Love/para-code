/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex 連携（rex.terminal.v1）の PC ⇔ モバイルの取り決め。
 *
 * **このファイルは import を持たない。** モバイルアプリは `app/protocol/src/rex.ts`（このファイルを
 * そのまま再輸出する）から読み、PC とアプリで同じ型・同じ検査を使う。
 *
 * 経路: iPhone → 今の暗号化リレー（term チャネル）→ Mac の Para Code（shared process の Rex ブリッジ）→
 * Rex のローカルのソケット。
 *
 * - **チャネルは今の `term` を使う。** 新しいチャネル ID は古い相手の `decodeFrame` が例外にするため使わない。
 *   JSON のメッセージは `t` が `rex-` で始まり、古い PC・古いアプリは知らない `t` として捨てる。
 *   出力はターミナルと同じ 2 進の形（`terminal-binary-v1`、`PTD\x01`）で、`terminalKey` が `rex:` で始まる。
 * - **使う条件。** アプリは PC が `rex.terminal.v1` を広告しているときだけ `rex-*` を送る。PC はアプリが
 *   広告しているときだけ答える（PC から頼まれずに送ることはない）。
 * - **一覧は全件、画面は開いたペインだけ。** `rex-watch` の間、PC は一覧が変わるたびに `rex-list` を全量で送り直す。
 *   画面の配信は `rex-open` したペインだけ。
 * - **初期画面と出力。** `rex-open` に PC は `rex-opened` を返し、続けて `snapshot: true` の data（seq 0。
 *   xterm.js がそのまま描ける VT の列）、以後は生の出力を seq 1, 2, … で送る。PC が取り直すときは同じ epoch で
 *   `snapshot: true` の data を送る（アプリは reset してから書く。今のターミナルの term.sync.v1 と同じ）。
 *   アプリは `rex-ack` で受け取った seq を返す。未 ack が多いと PC は出力を止め、ack が追い付いたら取り直す。
 * - **大きさとフォーカスは既定では変えない。** PC は Rex のペインの持ち主にならず、寸法もフォーカスも変えない。
 *   画面の cols / rows は Mac 側の値で、アプリは縮めて表示する。
 * - **スマホの大きさに合わせる（`rex.fit.v1`）。** PC の設定がオンで、`rex-list` に `fit: true` が載り、PC が
 *   `rex.fit.v1` を広告しているときだけ、入力できる端末は `rex-fit` でペインの桁・行を頼める。PC はペインの持ち主に
 *   なって（`session.own_block` の take）その寸法にし、合わせる前の寸法を控える。`rex-unfit`・`rex-close`・切断（30 秒待つ）・
 *   アプリが裏へ行った・設定がオフになった、のどれでも控えた寸法へ戻してから手放す。ほかの Rex のクライアント
 *   （Mac の Rex.app など）に持ち主を取られたら取り返さずに譲り、`rex-fit-state` で知らせる。譲った後は、寸法が変わっても
 *   合わせ直さない。合わせ直すのは利用者がその端末を使ったとき: `takeover: true` の `rex-fit`、`rex-input`、アプリが前面に
 *   戻ったとき（最後に操作した側の大きさにする。譲った相手が別の端末でも同じ。後の 2 つは PC が自分で合わせ直し、`rex-fit-state` の `self` を頼まれなくても送る）。つなぎ直しだけでは合わせ直さない。合わせられなかったときは
 *   PC が限られた回数だけやり直し、だめなら `none` と `failed` を送る。PC は 1 つの Rex のクライアントなので、
 *   ペイン 1 つに合わせる端末は 1 台（後から合わせた端末が優先）。
 * - **入力。** `rex-input` は `text`（打った文字。日本語を含む）・`paste`（貼り付け。Rex が bracketed paste を判断する）・
 *   `key`（矢印・Enter・Esc などの名前付きのキー。Rex が端末のモードに合わせて送る）・`data`（生のバイト列）の
 *   どれか 1 つ。PC は 1 ペインの入力を届いた順に 1 つずつ送り、`rex-input-result` を返す。
 * - **再接続。** つなぎ直したアプリは `rex-watch` と新しい epoch の `rex-open` を送り、最新の初期画面を受け取り直す。
 *   古い epoch の入力は PC が `stale` で断る（アプリも自動では送り直さない）。
 * - **見るだけ。** 設定で「見るだけ」にした端末の入力は `read-only` で断る。一覧の `access` で分かる。
 */

/** PC・アプリが広告する capability。 */
export const PARADIS_REX_TERMINAL_CAPABILITY = 'rex.terminal.v1';
/** Rex のメッセージの `t` の頭。 */
export const PARADIS_REX_MESSAGE_PREFIX = 'rex-';
/** Rex のペインの鍵（`terminalKey`）の頭。今のターミナルの鍵とは重ならない。 */
export const PARADIS_REX_PANE_KEY_PREFIX = 'rex:';
/** 今の Mac の Rex（外部ホストは将来、別の hostId で足す）。 */
export const PARADIS_REX_LOCAL_HOST_ID = 'local';
/** 出力の形（今のターミナルと同じ 2 進の形）。 */
export const PARADIS_REX_DATA_ENCODING = 'terminal-binary-v1';
/** 未 ack の出力（文字数）がこれを超えたら PC は送るのを止める。 */
export const PARADIS_REX_MAX_UNACKED_CHARS = 100_000;
/** `text` / `paste` / `data` の長さの上限（文字）。 */
export const PARADIS_REX_INPUT_MAX_CHARS = 256 * 1024;
/** スマホの大きさに合わせる口（`rex-fit`・`rex-unfit`・`rex-fit-state`）。PC が広告する。 */
export const PARADIS_REX_FIT_CAPABILITY = 'rex.fit.v1';
/** `rex-fit` で頼める寸法の範囲（外れた値はこの範囲に丸める）。 */
export const PARADIS_REX_FIT_MIN_COLS = 20;
export const PARADIS_REX_FIT_MAX_COLS = 400;
export const PARADIS_REX_FIT_MIN_ROWS = 4;
export const PARADIS_REX_FIT_MAX_ROWS = 200;

/**
 * 一覧・ペインの状態。
 * - `ok`: Rex が動いていて、この端末に見せてよい
 * - `off`: Mac で Rex 連携がオフ
 * - `denied`: この端末は許可されていない
 * - `not-running`: Rex のサーバーに届かない（入っていない・止まっている）
 * - `outdated`: Rex の版が古く、使う API が無い
 * - `error`: そのほかの失敗
 */
export type ParadisRexStatus = 'ok' | 'off' | 'denied' | 'not-running' | 'outdated' | 'error';
/** その端末にできること。 */
export type ParadisRexAccess = 'input' | 'view';
/** ペインのプログラムが OSC 7501 で知らせた状態。知らせていなければ載せない。 */
export type ParadisRexPaneState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
/** `blocked` のときに何を待っているか。 */
export type ParadisRexPaneWaitKind = 'permission' | 'question' | 'auth';

/** ペインの手前で動いているエージェント（Claude Code・Codex・OpenCode・Antigravity CLI）。 */
export type ParadisRexAgentKind = 'claude' | 'codex' | 'opencode' | 'antigravity';

/**
 * 会話を開けない理由（`chat` が無いとき）。
 * - `ambiguous`: 同じフォルダで同じエージェントが 2 つ以上動いていて、どの会話か決められない
 * - `unsupported`: Rex のペインでは会話を写せない（OpenCode は Para Code のターミナルから起こしたときだけプラグインが会話を届ける）
 */
export type ParadisRexAgentChatUnavailable = 'ambiguous' | 'unsupported';

/**
 * Rex のペインのエージェントの会話（agent チャネル）を開く鍵。PC は Rex のペインを、ウィンドウの代わりに
 * {@link PARADIS_REX_AGENT_WINDOW_ID} を持つ仮のペインとして agent チャネルに載せる。アプリはこの `id` と `token` で
 * 今のターミナルと同じ `attach`・操作を送る。
 */
export interface IParadisRexPaneChat {
	/** agent チャネルの `id`（今のターミナルの番号と同じ役。0 以上）。 */
	readonly id: number;
	/** agent チャネルの `token`。 */
	readonly token: string;
}

/**
 * ペインのエージェント。手前のプロセスが Claude Code・Codex のとき（`running`）と、終わった後も会話を開けるとき
 * （`running` が無い）に載る。古いアプリは知らない項目として捨てる。
 */
export interface IParadisRexPaneAgent {
	readonly kind: ParadisRexAgentKind;
	/** 今も手前で動いている。 */
	readonly running?: true;
	/** 会話の状態（分かるときだけ）。 */
	readonly state?: ParadisRexPaneState;
	readonly waitKind?: ParadisRexPaneWaitKind;
	/** 会話を開く鍵（会話がまだ見つかっていなくても載る。見つかるまでアプリは「待っています」を出す）。開けないときは無い。 */
	readonly chat?: IParadisRexPaneChat;
	/** 会話を開けない理由（`chat` が無いとき）。 */
	readonly unavailable?: ParadisRexAgentChatUnavailable;
}

/** agent チャネルで Rex のペインを表す仮のウィンドウの番号（本物のウィンドウの番号は 1 以上）。 */
export const PARADIS_REX_AGENT_WINDOW_ID = -7;

export interface IParadisRexPane {
	/** ペインの鍵（`rex:` で始まる）。`rex-open` などに使う。 */
	readonly pane: string;
	/** Rex のブロックの ID（`block:<uuid>`）。 */
	readonly blockId: string;
	/** ブロックの名前（Rex の label。`shell` など）。 */
	readonly label: string;
	/** プログラムが設定した題名。分からなければ載せない。 */
	readonly title?: string;
	/** プログラムが知らせた状態。 */
	readonly state?: ParadisRexPaneState;
	readonly waitKind?: ParadisRexPaneWaitKind;
	/** そのウィンドウでフォーカスのあるペイン。 */
	readonly focused: boolean;
	/** 浮いている層のペイン。 */
	readonly floating?: true;
	/** プログラムが終わった（ブロックは残っている）。 */
	readonly exited?: true;
	/** 手前で動いているエージェント（Claude Code・Codex）。 */
	readonly agent?: IParadisRexPaneAgent;
}

export interface IParadisRexWindow {
	readonly windowId: string;
	readonly label: string;
	/** セッションが表示しているウィンドウ。 */
	readonly active: boolean;
	/** 並びは Rex のレイアウトの順（左上から）。 */
	readonly panes: readonly IParadisRexPane[];
}

export interface IParadisRexSession {
	readonly sessionId: string;
	readonly label: string;
	readonly windows: readonly IParadisRexWindow[];
	/** どのウィンドウにも置かれていないが動いているペイン。 */
	readonly detached?: readonly IParadisRexPane[];
}

export interface IParadisRexHost {
	readonly hostId: string;
	/** 表示名（「この Mac」はアプリ側で出す。ここは Rex のホスト名などの補足）。 */
	readonly label: string;
	readonly sessions: readonly IParadisRexSession[];
}

// ---- PC → モバイル ----

export interface IParadisRexListMessage {
	readonly t: 'rex-list';
	/** 送るたびに増える。古い一覧を新しい一覧で上書きしないために使う。 */
	readonly rev: number;
	readonly status: ParadisRexStatus;
	/** `status: 'ok'` のときのこの端末の権限。 */
	readonly access?: ParadisRexAccess;
	/** Rex の版（分かれば）。 */
	readonly rexVersion?: string;
	/** `outdated` のとき、必要な Rex の版。 */
	readonly minRexVersion?: string;
	/** この端末はペインをスマホの大きさに合わせてよい（PC の設定がオンで、入力できる端末）。 */
	readonly fit?: true;
	/** `status: 'ok'` 以外では空。 */
	readonly hosts: readonly IParadisRexHost[];
}

export interface IParadisRexOpenedMessage {
	readonly t: 'rex-opened';
	readonly pane: string;
	readonly epoch: number;
	readonly access: ParadisRexAccess;
	/** Mac 側の寸法。 */
	readonly cols: number;
	readonly rows: number;
}

/**
 * ペインの配信が終わった。
 * - `exited`: プログラムが終わった（画面は最後のまま。開き直すと終わった後の画面）
 * - `closed`: Rex でペインが閉じられた
 * - `disconnected`: Mac と Rex のつながりが切れた（一覧が `ok` に戻ったら開き直せる）
 * - `revoked`: 連携がオフになった・この端末の許可が外れた
 * - `not-found`: そのペインが無い
 * - `off` / `denied` / `not-running` / `outdated`: `rex-open` を受けられない理由（一覧の status と同じ）
 * - `failed`: そのほかの失敗
 */
export type ParadisRexClosedReason = 'exited' | 'closed' | 'disconnected' | 'revoked' | 'not-found' | 'off' | 'denied' | 'not-running' | 'outdated' | 'failed';

export interface IParadisRexClosedMessage {
	readonly t: 'rex-closed';
	readonly pane: string;
	readonly epoch: number;
	readonly reason: ParadisRexClosedReason;
}

/**
 * 入力の結果。
 * - `read-only`: この端末は見るだけ
 * - `stale`: 今の epoch ではない（つなぎ直す前の入力）
 * - `not-open`: そのペインを開いていない
 * - `invalid`: 形が違う・長すぎる
 * - `failed`: Rex に送れなかった
 */
export type ParadisRexInputErrorCode = 'read-only' | 'stale' | 'not-open' | 'invalid' | 'failed';

export interface IParadisRexInputResultMessage {
	readonly t: 'rex-input-result';
	readonly pane: string;
	readonly id: string;
	readonly ok: boolean;
	readonly code?: ParadisRexInputErrorCode;
}

/**
 * ペインの大きさを誰が決めているか（この端末から見て）。
 * - `self`: この端末の大きさに合わせている
 * - `device`: ほかのモバイル端末が合わせている
 * - `mac`: Mac の Rex（Rex.app など、この Mac のほかのクライアント）が持ち主になった
 * - `other`: ほかの Rex のクライアント（別の機械のアプリなど）が持ち主になった
 * - `none`: 合わせていない（手放した・合わせられなかった）
 */
export type ParadisRexFitHolder = 'self' | 'device' | 'mac' | 'other' | 'none';
/** `holder: 'none'` のときの理由。`off`: 設定がオフ。`read-only`: 見るだけの端末。`failed`: Rex が断った。 */
export type ParadisRexFitReason = 'off' | 'read-only' | 'failed';

export interface IParadisRexFitStateMessage {
	readonly t: 'rex-fit-state';
	readonly pane: string;
	readonly epoch: number;
	readonly holder: ParadisRexFitHolder;
	/** `self` のとき、合わせた寸法。 */
	readonly cols?: number;
	readonly rows?: number;
	readonly reason?: ParadisRexFitReason;
}

export type ParadisRexServerMessage = IParadisRexListMessage | IParadisRexOpenedMessage | IParadisRexClosedMessage | IParadisRexInputResultMessage | IParadisRexFitStateMessage;

// ---- モバイル → PC ----

/** 一覧の購読を始める（`on: true`）・やめる。始めたら PC はすぐ `rex-list` を返す。 */
export interface IParadisRexWatchMessage {
	readonly t: 'rex-watch';
	readonly on: boolean;
}

/** ペインを開く（同じペインを新しい epoch で開き直すと、初期画面を取り直す）。 */
export interface IParadisRexOpenMessage {
	readonly t: 'rex-open';
	readonly pane: string;
	readonly epoch: number;
	/** `terminal-binary-v1` だけ。 */
	readonly dataEncoding: typeof PARADIS_REX_DATA_ENCODING;
}

export interface IParadisRexAckMessage {
	readonly t: 'rex-ack';
	readonly pane: string;
	readonly epoch: number;
	readonly seq: number;
}

/** ペインを閉じる（画面の配信をやめる。Rex のペインは閉じない）。 */
export interface IParadisRexCloseMessage {
	readonly t: 'rex-close';
	readonly pane: string;
}

/** 名前付きのキー。Rex が端末のモード（application cursor・Kitty keyboard など）に合わせて送る。 */
export type ParadisRexKeyName =
	| 'enter' | 'escape' | 'tab' | 'backspace' | 'delete' | 'space'
	| 'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'page-up' | 'page-down' | 'insert'
	| 'f1' | 'f2' | 'f3' | 'f4' | 'f5' | 'f6' | 'f7' | 'f8' | 'f9' | 'f10' | 'f11' | 'f12'
	| 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | 'k' | 'l' | 'm'
	| 'n' | 'o' | 'p' | 'q' | 'r' | 's' | 't' | 'u' | 'v' | 'w' | 'x' | 'y' | 'z';

export interface IParadisRexKey {
	readonly name: ParadisRexKeyName;
	readonly ctrl?: boolean;
	readonly alt?: boolean;
	readonly shift?: boolean;
}

export interface IParadisRexInputMessage {
	readonly t: 'rex-input';
	readonly pane: string;
	/** 開いたときの epoch。違えば PC は `stale` で断る。 */
	readonly epoch: number;
	/** アプリが振る ID（`rex-input-result` で返る）。 */
	readonly id: string;
	/** 次のどれか 1 つ。 */
	readonly text?: string;
	readonly paste?: string;
	readonly key?: IParadisRexKey;
	readonly data?: string;
}

/**
 * ペインをこの端末の大きさに合わせる（寸法が変わったら同じペインへ送り直す）。開いているペインの今の epoch だけ。
 * 譲った後（`rex-fit-state` が `mac`・`other`・`device`）は、利用者が選び直したときだけ `takeover: true` で送る。
 */
export interface IParadisRexFitMessage {
	readonly t: 'rex-fit';
	readonly pane: string;
	readonly epoch: number;
	readonly cols: number;
	readonly rows: number;
	readonly takeover?: true;
}

/** 合わせるのをやめる（PC は控えた寸法へ戻して手放す）。 */
export interface IParadisRexUnfitMessage {
	readonly t: 'rex-unfit';
	readonly pane: string;
}

export type ParadisRexClientMessage = IParadisRexWatchMessage | IParadisRexOpenMessage | IParadisRexAckMessage | IParadisRexCloseMessage | IParadisRexInputMessage | IParadisRexFitMessage | IParadisRexUnfitMessage;

// ---- 鍵 ----

const REX_ID_PATTERN = /^[a-z_]+:[0-9a-zA-Z-]{1,64}$/;
const HOST_ID_PATTERN = /^[a-z0-9-]{1,40}$/;

/** ペインの鍵を作る（`rex:<hostId>|<blockId>`）。 */
export function paradisRexPaneKey(hostId: string, blockId: string): string {
	return `${PARADIS_REX_PANE_KEY_PREFIX}${hostId}|${blockId}`;
}

/** ペインの鍵を読む。形が違えば `undefined`。 */
export function paradisParseRexPaneKey(pane: unknown): { readonly hostId: string; readonly blockId: string } | undefined {
	if (typeof pane !== 'string' || !pane.startsWith(PARADIS_REX_PANE_KEY_PREFIX) || pane.length > 200) {
		return undefined;
	}
	const rest = pane.slice(PARADIS_REX_PANE_KEY_PREFIX.length);
	const bar = rest.indexOf('|');
	if (bar <= 0) {
		return undefined;
	}
	const hostId = rest.slice(0, bar);
	const blockId = rest.slice(bar + 1);
	if (!HOST_ID_PATTERN.test(hostId) || !REX_ID_PATTERN.test(blockId) || !blockId.startsWith('block:')) {
		return undefined;
	}
	return { hostId, blockId };
}

/** 今のターミナルの鍵ではなく Rex のペインの鍵か（アプリが term チャネルの data を振り分けるのに使う）。 */
export function paradisIsRexPaneKey(value: unknown): boolean {
	return typeof value === 'string' && value.startsWith(PARADIS_REX_PANE_KEY_PREFIX);
}

/** term チャネルの JSON が Rex のメッセージか（`t` を見るだけ。中身は確かめない）。 */
export function paradisIsRexMessageType(t: unknown): boolean {
	return typeof t === 'string' && t.startsWith(PARADIS_REX_MESSAGE_PREFIX);
}

// ---- 検査 ----

const KEY_NAMES: ReadonlySet<string> = new Set<ParadisRexKeyName>([
	'enter', 'escape', 'tab', 'backspace', 'delete', 'space',
	'up', 'down', 'left', 'right', 'home', 'end', 'page-up', 'page-down', 'insert',
	'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
	'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
	'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
]);
const STATUSES: ReadonlySet<string> = new Set<ParadisRexStatus>(['ok', 'off', 'denied', 'not-running', 'outdated', 'error']);
const CLOSED_REASONS: ReadonlySet<string> = new Set<ParadisRexClosedReason>(['exited', 'closed', 'disconnected', 'revoked', 'not-found', 'off', 'denied', 'not-running', 'outdated', 'failed']);
const INPUT_ERRORS: ReadonlySet<string> = new Set<ParadisRexInputErrorCode>(['read-only', 'stale', 'not-open', 'invalid', 'failed']);
const PANE_STATES: ReadonlySet<string> = new Set<ParadisRexPaneState>(['idle', 'working', 'done', 'blocked', 'error']);
const WAIT_KINDS: ReadonlySet<string> = new Set<ParadisRexPaneWaitKind>(['permission', 'question', 'auth']);
const FIT_HOLDERS: ReadonlySet<string> = new Set<ParadisRexFitHolder>(['self', 'device', 'mac', 'other', 'none']);
const FIT_REASONS: ReadonlySet<string> = new Set<ParadisRexFitReason>(['off', 'read-only', 'failed']);

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEpoch(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isShortString(value: unknown, max: number): value is string {
	return typeof value === 'string' && value.length <= max;
}

function isSize(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function isInputId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 100;
}

function readKey(value: unknown): IParadisRexKey | undefined {
	if (!isRecord(value) || typeof value.name !== 'string' || !KEY_NAMES.has(value.name)) {
		return undefined;
	}
	for (const flag of ['ctrl', 'alt', 'shift'] as const) {
		if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
			return undefined;
		}
	}
	return {
		name: value.name as ParadisRexKeyName,
		...(value.ctrl === true ? { ctrl: true } : {}),
		...(value.alt === true ? { alt: true } : {}),
		...(value.shift === true ? { shift: true } : {}),
	};
}

/** アプリから届いた Rex のメッセージを読む（PC が使う）。形が違えば `undefined`。 */
export function paradisParseRexClientMessage(value: unknown): ParadisRexClientMessage | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	switch (value.t) {
		case 'rex-watch':
			return typeof value.on === 'boolean' ? { t: 'rex-watch', on: value.on } : undefined;
		case 'rex-open':
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch) && value.dataEncoding === PARADIS_REX_DATA_ENCODING
				? { t: 'rex-open', pane: value.pane as string, epoch: value.epoch, dataEncoding: PARADIS_REX_DATA_ENCODING }
				: undefined;
		case 'rex-ack':
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch) && isEpoch(value.seq)
				? { t: 'rex-ack', pane: value.pane as string, epoch: value.epoch, seq: value.seq }
				: undefined;
		case 'rex-close':
			return paradisParseRexPaneKey(value.pane) !== undefined ? { t: 'rex-close', pane: value.pane as string } : undefined;
		case 'rex-fit':
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch) && isSize(value.cols) && isSize(value.rows)
				? {
					t: 'rex-fit', pane: value.pane as string, epoch: value.epoch,
					cols: clamp(value.cols, PARADIS_REX_FIT_MIN_COLS, PARADIS_REX_FIT_MAX_COLS),
					rows: clamp(value.rows, PARADIS_REX_FIT_MIN_ROWS, PARADIS_REX_FIT_MAX_ROWS),
					...(value.takeover === true ? { takeover: true as const } : {}),
				}
				: undefined;
		case 'rex-unfit':
			return paradisParseRexPaneKey(value.pane) !== undefined ? { t: 'rex-unfit', pane: value.pane as string } : undefined;
		case 'rex-input': {
			if (paradisParseRexPaneKey(value.pane) === undefined || !isEpoch(value.epoch) || !isInputId(value.id)) {
				return undefined;
			}
			const base = { t: 'rex-input' as const, pane: value.pane as string, epoch: value.epoch, id: value.id };
			const present = ['text', 'paste', 'key', 'data'].filter(name => value[name] !== undefined);
			if (present.length !== 1) {
				return undefined;
			}
			if (value.key !== undefined) {
				const key = readKey(value.key);
				return key === undefined ? undefined : { ...base, key };
			}
			const field = present[0] as 'text' | 'paste' | 'data';
			const text = value[field];
			if (typeof text !== 'string' || text.length === 0 || text.length > PARADIS_REX_INPUT_MAX_CHARS) {
				return undefined;
			}
			return { ...base, [field]: text };
		}
		default:
			return undefined;
	}
}

const AGENT_KINDS: ReadonlySet<string> = new Set<ParadisRexAgentKind>(['claude', 'codex', 'opencode', 'antigravity']);
const CHAT_UNAVAILABLE: ReadonlySet<string> = new Set<ParadisRexAgentChatUnavailable>(['ambiguous', 'unsupported']);

function readChat(value: unknown): IParadisRexPaneChat | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const { id, token } = value;
	return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 && typeof token === 'string' && token.length > 0 && token.length <= 200 ? { id, token } : undefined;
}

function readAgent(value: unknown): IParadisRexPaneAgent | undefined {
	if (!isRecord(value) || typeof value.kind !== 'string' || !AGENT_KINDS.has(value.kind)) {
		return undefined;
	}
	const chat = readChat(value.chat);
	// 鍵の形が壊れているものは捨てる（開けない理由が無いのに鍵も無い）
	if (chat === undefined && (value.chat !== undefined || !(typeof value.unavailable === 'string' && CHAT_UNAVAILABLE.has(value.unavailable)))) {
		return undefined;
	}
	const state = typeof value.state === 'string' && PANE_STATES.has(value.state) ? value.state as ParadisRexPaneState : undefined;
	return {
		kind: value.kind as ParadisRexAgentKind,
		...(chat !== undefined ? { chat } : { unavailable: value.unavailable as ParadisRexAgentChatUnavailable }),
		...(value.running === true ? { running: true as const } : {}),
		...(state !== undefined ? { state } : {}),
		...(state === 'blocked' && typeof value.waitKind === 'string' && WAIT_KINDS.has(value.waitKind) ? { waitKind: value.waitKind as ParadisRexPaneWaitKind } : {}),
	};
}

function readPane(value: unknown): IParadisRexPane | undefined {
	if (!isRecord(value) || paradisParseRexPaneKey(value.pane) === undefined || typeof value.blockId !== 'string' || !isShortString(value.label, 500) || typeof value.focused !== 'boolean') {
		return undefined;
	}
	const agent = readAgent(value.agent);
	return {
		pane: value.pane as string,
		blockId: value.blockId,
		label: value.label,
		focused: value.focused,
		...(isShortString(value.title, 500) ? { title: value.title } : {}),
		...(typeof value.state === 'string' && PANE_STATES.has(value.state) ? { state: value.state as ParadisRexPaneState } : {}),
		...(typeof value.waitKind === 'string' && WAIT_KINDS.has(value.waitKind) ? { waitKind: value.waitKind as ParadisRexPaneWaitKind } : {}),
		...(value.floating === true ? { floating: true as const } : {}),
		...(value.exited === true ? { exited: true as const } : {}),
		...(agent !== undefined ? { agent } : {}),
	};
}

function readPanes(value: unknown): IParadisRexPane[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const panes: IParadisRexPane[] = [];
	for (const item of value) {
		const pane = readPane(item);
		if (pane !== undefined) {
			panes.push(pane);
		}
	}
	return panes;
}

function readHosts(value: unknown): IParadisRexHost[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const hosts: IParadisRexHost[] = [];
	for (const host of value) {
		if (!isRecord(host) || typeof host.hostId !== 'string' || !HOST_ID_PATTERN.test(host.hostId) || !isShortString(host.label, 500) || !Array.isArray(host.sessions)) {
			continue;
		}
		const sessions: IParadisRexSession[] = [];
		for (const session of host.sessions) {
			if (!isRecord(session) || typeof session.sessionId !== 'string' || !isShortString(session.label, 500) || !Array.isArray(session.windows)) {
				continue;
			}
			const windows: IParadisRexWindow[] = [];
			for (const window of session.windows) {
				if (!isRecord(window) || typeof window.windowId !== 'string' || !isShortString(window.label, 500) || typeof window.active !== 'boolean') {
					continue;
				}
				windows.push({ windowId: window.windowId, label: window.label, active: window.active, panes: readPanes(window.panes) ?? [] });
			}
			const detached = readPanes(session.detached);
			sessions.push({ sessionId: session.sessionId, label: session.label, windows, ...(detached !== undefined && detached.length > 0 ? { detached } : {}) });
		}
		hosts.push({ hostId: host.hostId, label: host.label, sessions });
	}
	return hosts;
}

/** PC から届いた Rex のメッセージを読む（アプリが使う）。形が違えば `undefined`。知らない項目は捨てる。 */
export function paradisParseRexServerMessage(value: unknown): ParadisRexServerMessage | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	switch (value.t) {
		case 'rex-list': {
			if (!isEpoch(value.rev)) {
				return undefined;
			}
			// 知らない status は error として読む（新しい PC が足しても、古いアプリは「使えない」と出せる）
			const status = typeof value.status === 'string' && STATUSES.has(value.status) ? value.status as ParadisRexStatus : 'error';
			const hosts = status === 'ok' ? readHosts(value.hosts) ?? [] : [];
			return {
				t: 'rex-list', rev: value.rev, status, hosts,
				...(value.access === 'input' || value.access === 'view' ? { access: value.access } : {}),
				...(isShortString(value.rexVersion, 100) ? { rexVersion: value.rexVersion } : {}),
				...(isShortString(value.minRexVersion, 100) ? { minRexVersion: value.minRexVersion } : {}),
				...(status === 'ok' && value.fit === true ? { fit: true as const } : {}),
			};
		}
		case 'rex-opened':
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch) && (value.access === 'input' || value.access === 'view')
				&& typeof value.cols === 'number' && Number.isSafeInteger(value.cols) && value.cols > 0
				&& typeof value.rows === 'number' && Number.isSafeInteger(value.rows) && value.rows > 0
				? { t: 'rex-opened', pane: value.pane as string, epoch: value.epoch, access: value.access, cols: value.cols, rows: value.rows }
				: undefined;
		case 'rex-closed':
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch)
				? { t: 'rex-closed', pane: value.pane as string, epoch: value.epoch, reason: typeof value.reason === 'string' && CLOSED_REASONS.has(value.reason) ? value.reason as ParadisRexClosedReason : 'failed' }
				: undefined;
		case 'rex-input-result':
			return paradisParseRexPaneKey(value.pane) !== undefined && isInputId(value.id) && typeof value.ok === 'boolean'
				? {
					t: 'rex-input-result', pane: value.pane as string, id: value.id, ok: value.ok,
					...(value.ok ? {} : { code: typeof value.code === 'string' && INPUT_ERRORS.has(value.code) ? value.code as ParadisRexInputErrorCode : 'failed' }),
				}
				: undefined;
		case 'rex-fit-state':
			// 知らない holder は none として読む（新しい PC が足しても、古いアプリは「合わせていない」と出せる）
			return paradisParseRexPaneKey(value.pane) !== undefined && isEpoch(value.epoch)
				? {
					t: 'rex-fit-state', pane: value.pane as string, epoch: value.epoch,
					holder: typeof value.holder === 'string' && FIT_HOLDERS.has(value.holder) ? value.holder as ParadisRexFitHolder : 'none',
					...(isSize(value.cols) && isSize(value.rows) ? { cols: value.cols, rows: value.rows } : {}),
					...(typeof value.reason === 'string' && FIT_REASONS.has(value.reason) ? { reason: value.reason as ParadisRexFitReason } : {}),
				}
				: undefined;
		default:
			return undefined;
	}
}
