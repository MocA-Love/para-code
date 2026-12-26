/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// shared process 内のエージェントhookイベントバス。
// ParadisAgentBrowserService (/agent-hook HTTPエンドポイント) が発火し、
// ParadisMobileAgentChat (mobileRelay) 等が購読する。両サービスは sharedProcessMain.ts で
// 独立に register されるため、モジュールシングルトンの Emitter で疎結合に接続する
// （同一プロセス内でのみ成立する前提。IPC は介さない）。

import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { paradisBackgroundTaskCounts } from '../common/paradisAgentStatusStale.js';
import { paradisRedactToolInputSecrets } from '../common/paradisBrowserPageOps.js';
import type { ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';

/** notify.sh (v2) がPOSTするhook JSONから抽出した、1回のhook発火の内容。 */
export interface IParadisAgentHookEvent {
	/** ペイントークン（PARA_CODE_TERMINAL_PANE_ID）。ターミナルペインの識別子。 */
	readonly token: string;
	readonly agentKind?: ParadisAgentKind;
	readonly cli?: string;
	/** OpenCode の会話を再開できない（確かめられなかった互換 CLI の会話）。 */
	readonly resumable?: false;
	/** hookイベント名（SessionStart / Stop / PermissionRequest 等、CLI固有の生の名前）。 */
	readonly event: string;
	/** hook stdin JSON の session_id（Claude Code / Codex とも全イベントで入る）。 */
	readonly sessionId: string | undefined;
	/** hook stdin JSON の transcript_path（Claude: ~/.claude/projects/**.jsonl、Codex: rollout）。 */
	readonly transcriptPath: string | undefined;
	/** hook stdin JSON の cwd。 */
	readonly cwd: string | undefined;
	/** hook stdin JSON の tool_name（PreToolUse / PostToolUse のみ）。 */
	readonly toolName?: string;
	/** hook stdin JSON の tool_input（PreToolUse のみ。AskUserQuestion のライブ質問検出に使う）。 */
	readonly toolInput?: unknown;
	/** hook stdin JSON の tool_use_id（ツール開始・完了の対応付け。未提供のCLIもある）。 */
	readonly toolUseId?: string;
	/** MessageDisplay: 同一assistantメッセージで安定するID。 */
	readonly messageId?: string;
	/** MessageDisplay: 今回新たに完成した行のバッチ。 */
	readonly messageDelta?: string;
	/** MessageDisplay: 同一メッセージ内の0起点バッチ番号。 */
	readonly messageIndex?: number;
	/** MessageDisplay: 最後のバッチか。 */
	readonly messageFinal?: boolean;
	/** イベント固有フィールドを保持した、サイズ制限済みのhook stdin JSON。 */
	readonly payload?: Readonly<Record<string, unknown>>;
	/**
	 * SSH で繋いだ先から届いた hook のとき、その接続先を表す印。
	 *
	 * 接続先へ置いた notify スクリプトだけがこれを名乗る。付いていれば transcriptPath / cwd は
	 * 接続先のディスクの綴りで、この shared process からは開けない（同じ綴りのファイルが手元に
	 * あっても別物）。手元の hook と旧版スクリプトの hook では undefined になる。
	 */
	readonly remoteHostId?: string;
	/**
	 * ペインの持ち主かどうかを、発信元のプロセスを辿らずに transcript だけで決めた（pid の無い hook など）。
	 * Claude Code の daemon の配下の会話（`/fork` の分岐先）の hook とペインの hook を見分けられていない。
	 */
	readonly ownerUnverified?: true;
	/**
	 * Para Code 自身がペインの終了（シェルの終了・ターミナルの dispose）を見た `TerminalExit`。ウィンドウからの終了の知らせ
	 * （`notifyTerminalExit`）だけが付ける。agent-hook の HTTP から届く `TerminalExit` には付かない（ペインのトークンを持つ
	 * エージェント自身が送れるので、ペインが生きていても届く）。Bot の制限のように、外すと危ない印はこれが付いたときだけ外す。
	 */
	readonly observedExit?: true;
	/**
	 * {@link observedExit} のうち、窓を閉じる・アプリを終える途中ではない終了（ペインのプロセスが本当に終わった）。窓を閉じても
	 * pty の常駐側でプロセスが生き続けることがあるので、まだ答えを待っている許可・質問の通知を片付けるのはこれが付いたときだけ。
	 */
	readonly processGone?: true;
	/** 受信時刻（epoch ms）。 */
	readonly at: number;
}

// 深さは再帰の暴走防止のためだけの上限で、正規のhookデータが届かない値にする。
// AskUserQuestion の選択肢は payload ルートから tool_input.questions[i].options[i].label で
// 深さ6に達する（5だと選択肢が空オブジェクトへ潰され、モバイルの質問カードが
// 「選択肢を取得できませんでした」になるリグレッションが実際に起きた）。
const HOOK_PAYLOAD_MAX_DEPTH = 20;
const HOOK_PAYLOAD_MAX_ENTRIES = 100;
const HOOK_PAYLOAD_MAX_STRING = 10_000;
const PANE_TOKEN_MAX_LENGTH = 200;
/** paradisMobileAgentChat.ts の SubagentStart/SubagentStop 反映側でも同じ上限を使う（登録側で超過を弾き、公開時に無言で切り捨てられるのを防ぐため export）。 */
export const BACKGROUND_TASK_MAX_ENTRIES = 4_096;
/** 同上（IDの長さ版）。 */
export const BACKGROUND_TASK_ID_MAX_LENGTH = 200;
const BACKGROUND_TASK_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function sanitizeHookValue(value: unknown, depth: number): unknown {
	if (typeof value === 'string') {
		return value.slice(0, HOOK_PAYLOAD_MAX_STRING);
	}
	if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
		return value;
	}
	if (depth >= HOOK_PAYLOAD_MAX_DEPTH) {
		return Object.freeze(Array.isArray(value) ? [] : {});
	}
	if (Array.isArray(value)) {
		return Object.freeze(value.slice(0, HOOK_PAYLOAD_MAX_ENTRIES).map(entry => sanitizeHookValue(entry, depth + 1)));
	}
	if (typeof value === 'object' && value !== null) {
		const result: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(value).slice(0, HOOK_PAYLOAD_MAX_ENTRIES)) {
			if (key !== '__proto__' && key !== 'prototype' && key !== 'constructor'
				&& entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol') {
				result[key.slice(0, 200)] = sanitizeHookValue(entry, depth + 1);
			}
		}
		return Object.freeze(result);
	}
	return undefined;
}

/** `sanitizeHookValue` が、この値の一部を切る・落とすか。 */
function sanitizeHookValueDrops(value: unknown, depth: number): boolean {
	if (typeof value === 'string') {
		return value.length > HOOK_PAYLOAD_MAX_STRING;
	}
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const entries = Object.entries(value);
	return depth >= HOOK_PAYLOAD_MAX_DEPTH ? entries.length > 0 : entries.length > HOOK_PAYLOAD_MAX_ENTRIES
		|| entries.some(([key, entry]) => (!Array.isArray(value) && (key.length > 200 || key === '__proto__' || key === 'prototype' || key === 'constructor')) || sanitizeHookValueDrops(entry, depth + 1));
}

/** 上限で切った `tool_input` → 切る前（資格情報は伏せたもの）。切った写しが捨てられれば一緒に消える。 */
const fullToolInputs = new WeakMap<object, unknown>();

/** 上限で切ったなら、切る前の中身を覚える。受け口と発火の 2 回通るので、1 回目に覚えたものは 2 回目の写しへ引き継ぐ。 */
function rememberFullToolInput(sanitized: unknown, source: unknown, redacted: unknown, depth: number): void {
	if (typeof sanitized !== 'object' || sanitized === null) {
		return;
	}
	const full = paradisFullHookToolInput(source);
	if (full !== source) {
		fullToolInputs.set(sanitized, full);
	} else if (sanitizeHookValueDrops(redacted, depth)) {
		fullToolInputs.set(sanitized, redacted);
	}
}

/**
 * hook の `tool_input` の、上限で切る前の中身。許可のカードのように、利用者に全部を見せるところだけで使う
 * （大きさの上限は hook の受け口の本文の上限だけ）。切っていなければ渡したものをそのまま返す。
 */
export function paradisFullHookToolInput(toolInput: unknown): unknown {
	return typeof toolInput === 'object' && toolInput !== null && fullToolInputs.has(toolInput) ? fullToolInputs.get(toolInput) : toolInput;
}

/** hook固有payloadを転送可能なJSONオブジェクトへ制限する。 */
export function paradisSanitizeAgentHookPayload(value: unknown): Readonly<Record<string, unknown>> | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return undefined;
	}
	// 資格情報を引数に持つツール（set_http_credentials）の password は、モバイルの承認カードや
	// デスクトップの表示へ流さない。長い文の切り詰めより先に伏せる（途中で切れた値を取りこぼさない）
	const record = value as Record<string, unknown>;
	const redacted = paradisRedactToolInputSecrets(record.tool_name, record.tool_input);
	const sanitized = sanitizeHookValue(redacted === record.tool_input ? record : { ...record, tool_input: redacted }, 0) as Readonly<Record<string, unknown>>;
	rememberFullToolInput(sanitized.tool_input, record.tool_input, redacted, 1);
	return sanitized;
}

const emitter = new Emitter<IParadisAgentHookEvent>();

/** hookイベントの購読（shared process 内限定）。 */
export const onParadisAgentHookEvent: Event<IParadisAgentHookEvent> = emitter.event;

/**
 * ネストした子エージェント（ペイン所有者の配下で動く別エージェントプロセス。例:
 * Claude Code が plugin 経由で起動した `codex exec`）由来のhookイベント。
 * ingress の所有権分類 (paradisAgentHookOwnership.ts) が 'nested' と判定したもので、
 * ペイン状態・セッションrebindには一切影響させず、活動ツリー（Agent tree & Tasks）への
 * 投影にだけ使う。
 */
export interface IParadisAgentNestedHookEvent extends IParadisAgentHookEvent {
	/** 子エージェントの種別（プロセスコマンドライン由来。不明なら undefined）。 */
	readonly nestedAgent: ParadisAgentKind | undefined;
	/**
	 * Claude Code の daemon の配下で動く会話（`/fork` の分岐先・`claude --bg`）の hook。daemon を最初に起こした
	 * ペインの token を持って届くが、そのペインの子エージェントではない。transcript を「どのペインの会話でもない」
	 * と覚えるためだけに流す。
	 */
	readonly background?: true;
}

const nestedEmitter = new Emitter<IParadisAgentNestedHookEvent>();

/** ネストした子エージェントのhookイベントの購読（shared process 内限定）。 */
export const onParadisAgentNestedHookEvent: Event<IParadisAgentNestedHookEvent> = nestedEmitter.event;

/** ネストhookイベントの発火（ParadisAgentBrowserService の /agent-hook ハンドラ専用）。 */
export function fireParadisAgentNestedHookEvent(event: IParadisAgentNestedHookEvent): void {
	const payload = event.payload === undefined ? undefined : paradisSanitizeAgentHookPayload(event.payload);
	nestedEmitter.fire(Object.freeze({
		...event,
		...(event.payload !== undefined ? { payload } : {}),
	}));
}

/** hookイベントの発火（ParadisAgentBrowserService の /agent-hook ハンドラ専用）。 */
export function fireParadisAgentHookEvent(event: IParadisAgentHookEvent): void {
	const payload = event.payload === undefined ? undefined : paradisSanitizeAgentHookPayload(event.payload);
	const payloadToolInput = payload?.tool_input;
	const toolInput = payloadToolInput !== undefined ? payloadToolInput : sanitizeHookValue(event.toolInput, 0);
	if (payloadToolInput === undefined) {
		rememberFullToolInput(toolInput, event.toolInput, event.toolInput, 0);
	}
	const ownedEvent = Object.freeze({
		...event,
		...(event.payload !== undefined ? { payload } : {}),
		...(event.toolInput !== undefined || payloadToolInput !== undefined ? { toolInput } : {}),
	});
	emitter.fire(ownedEvent);
}

// --- ターン終了シグナル（transcript由来） ----------------------------------------------------------
//
// Codex の usage limit エラーや中断（turn_aborted）は Stop 系 hook を発火しないため、
// transcript（rollout JSONL）の event_msg が唯一の検出点。ParadisMobileAgentChat の tailer が
// 検出して発火し、ParadisAgentBrowserService がペイン実行状態（working の解除）に反映する。

/**
 * ターン終了の理由。`cli-exit` はエージェントの CLI 自体が終わった（Ctrl+C・異常終了も含む）。
 * そのときは許可待ち・質問中も解く（答える相手がもう居ない）。`paused` はターンが終わったとは限らない（Ctrl+Z で
 * 止めただけ・ペインが一覧から一時的に消えただけ）。作業中の印は外すが、答えを待っている承認は残す。
 */
export type ParadisAgentTurnEndCause = 'turn' | 'cli-exit' | 'paused';

const turnEndedEmitter = new Emitter<{ readonly token: string; readonly at: number; readonly cause: ParadisAgentTurnEndCause; readonly endedAt: number }>();
const turnStartedEmitter = new Emitter<{ readonly token: string; readonly cwd?: string; readonly at: number }>();

/** transcript由来のターン開始（Codex hook未発火時のPC処理中表示）。 */
export const onParadisAgentTurnStarted: Event<{ readonly token: string; readonly cwd?: string; readonly at: number }> = turnStartedEmitter.event;

export function fireParadisAgentTurnStarted(token: string, cwd?: string): void {
	turnStartedEmitter.fire({ token, ...(cwd !== undefined ? { cwd } : {}), at: Date.now() });
}

/** transcript由来のターン終了の購読（shared process 内限定）。`endedAt` は記録に書かれた終わりの時刻（`at` は知らせた時刻）。 */
export const onParadisAgentTurnEnded: Event<{ readonly token: string; readonly at: number; readonly cause: ParadisAgentTurnEndCause; readonly endedAt: number }> = turnEndedEmitter.event;

/** transcript由来のターン終了の発火（ParadisMobileAgentChat の tailer 専用）。 */
export function fireParadisAgentTurnEnded(token: string, cause: ParadisAgentTurnEndCause = 'turn', endedAt?: number): void {
	const at = Date.now();
	turnEndedEmitter.fire({ token, at, cause, endedAt: endedAt ?? at });
}

const awaitingUserEmitter = new Emitter<{ readonly token: string; readonly at: number; readonly endedAt: number }>();
/**
 * エージェントが完了ではなく、止まって利用者の次の指示を待っている（許可を拒否された等。どの hook も来ない）。
 * 受け側（ParadisAgentBrowserService）はペインを状態なし（idle）へ移す。確認待ち（review）にはしない
 * （review は完了の通知の対象）。
 */
export const onParadisAgentAwaitingUser: Event<{ readonly token: string; readonly at: number; readonly endedAt: number }> = awaitingUserEmitter.event;

export function fireParadisAgentAwaitingUser(token: string, endedAt?: number): void {
	const at = Date.now();
	awaitingUserEmitter.fire({ token, at, endedAt: endedAt ?? at });
}

// --- ペインアクティビティ（transcript由来の実行状態） ---------------------------------------------
//
// hookイベントだけでは分からない「transcriptを読まないと分からない状態」を、
// ParadisMobileAgentChat の tailer が学習してここへ書き込み、ParadisAgentBrowserService の
// ペイン実行状態 (working/permission/question/review) の判定材料にする:
//  - pendingQuestion: AskUserQuestion が回答待ち（同じ tool_use_id の tool_result 未出現）
//  - pendingApproval: Codex app-serverまたはhookが報告した承認要求が回答待ち
//  - backgroundTasks: バックグラウンドのサブエージェント等が実行中（task-notification 未着）
// hookイベントバスと同じモジュールシングルトン方式（shared process 内限定）。

/** 1ペインのtranscript由来アクティビティ。 */
export interface IParadisAgentPaneActivity {
	/** 実行中バックグラウンドタスクID → 最後に動いている印を見た時刻 (epoch ms。印がまだ無ければ起動時刻)。 */
	readonly backgroundTasks: ReadonlyMap<string, number>;
	/**
	 * backgroundTasks のうち、動いている印を拾えない種類（バックグラウンドの Bash）。起動から
	 * `PARADIS_AGENT_BACKGROUND_TASK_STALE_MS` で数えなくなる（印が途絶えた「分からない」の猶予は無い）。
	 */
	readonly expiringBackgroundTasks?: ReadonlySet<string>;
	/** 回答待ちの質問 (AskUserQuestion) があるか。 */
	readonly pendingQuestion: boolean;
	/** 回答待ちの操作承認があるか。 */
	readonly pendingApproval: boolean;
	/**
	 * 回答待ちの操作承認の印（同じ要求の重複を捨てる印）。利用者が「要対応を消す」で消した後に、並んだ承認のうち
	 * 新しいものが来たかを見分けるのに使う。tailer が渡さないときは無い（真偽値だけで判定する）。
	 */
	readonly pendingApprovalKeys?: ReadonlySet<string>;
}

const activities = new Map<string, IParadisAgentPaneActivity>();
const activityEmitter = new Emitter<{ readonly token: string; readonly activity: IParadisAgentPaneActivity }>();
let activityGuard: ((token: string) => boolean) | undefined;

const emptyActivity = (): IParadisAgentPaneActivity => ({
	backgroundTasks: new Map(),
	pendingQuestion: false,
	pendingApproval: false,
});

function copyPaneActivity(activity: IParadisAgentPaneActivity): IParadisAgentPaneActivity {
	const backgroundTasks = new Map<string, number>();
	const latestOpenedAt = Date.now() + BACKGROUND_TASK_MAX_FUTURE_SKEW_MS;
	for (const [taskId, openedAt] of activity.backgroundTasks) {
		if (backgroundTasks.size >= BACKGROUND_TASK_MAX_ENTRIES) {
			break;
		}
		if (typeof taskId === 'string'
			&& taskId.length > 0
			&& taskId.length <= BACKGROUND_TASK_ID_MAX_LENGTH
			&& typeof openedAt === 'number'
			&& Number.isSafeInteger(openedAt)
			&& openedAt >= 0
			&& openedAt <= latestOpenedAt) {
			backgroundTasks.set(taskId, openedAt);
		}
	}
	const expiringBackgroundTasks = new Set<string>();
	for (const taskId of activity.expiringBackgroundTasks ?? []) {
		if (backgroundTasks.has(taskId)) {
			expiringBackgroundTasks.add(taskId);
		}
	}
	const pendingApprovalKeys = new Set<string>();
	for (const key of activity.pendingApprovalKeys ?? []) {
		if (typeof key === 'string' && key.length > 0 && key.length <= BACKGROUND_TASK_ID_MAX_LENGTH && pendingApprovalKeys.size < BACKGROUND_TASK_MAX_ENTRIES) {
			pendingApprovalKeys.add(key);
		}
	}
	return Object.freeze({
		backgroundTasks,
		...(expiringBackgroundTasks.size > 0 ? { expiringBackgroundTasks } : {}),
		pendingQuestion: activity.pendingQuestion === true,
		pendingApproval: activity.pendingApproval === true,
		...(activity.pendingApprovalKeys !== undefined ? { pendingApprovalKeys } : {}),
	});
}

/** ペインアクティビティの変化の購読（shared process 内限定）。 */
export const onParadisAgentPaneActivity: Event<{ readonly token: string; readonly activity: IParadisAgentPaneActivity }> = (listener, thisArgs, disposables) => activityEmitter.event(
	event => listener.call(thisArgs, Object.freeze({ token: event.token, activity: copyPaneActivity(event.activity) })),
	undefined,
	disposables,
);

/** Installs the shared-process owner gate before transcript activity can enter the singleton map. */
export function registerParadisAgentPaneActivityGuard(guard: (token: string) => boolean): IDisposable {
	if (activityGuard !== undefined) {
		throw new Error('Paradis agent pane activity guard is already registered');
	}
	activityGuard = guard;
	return toDisposable(() => {
		if (activityGuard === guard) {
			activityGuard = undefined;
		}
	});
}

/** ペインアクティビティの更新（ParadisMobileAgentChat の tailer 専用）。 */
export function setParadisAgentPaneActivity(token: string, activity: IParadisAgentPaneActivity): void {
	if (typeof token !== 'string' || token.length === 0 || token.length > PANE_TOKEN_MAX_LENGTH) {
		return;
	}
	let permitted = false;
	try {
		permitted = activityGuard?.(token) === true;
	} catch {
		// Authority checks are fail-closed and must not disrupt transcript processing.
	}
	if (!permitted) {
		return;
	}
	const ownedActivity = copyPaneActivity(activity);
	if (ownedActivity.backgroundTasks.size === 0 && !ownedActivity.pendingQuestion && !ownedActivity.pendingApproval) {
		activities.delete(token);
	} else {
		activities.set(token, ownedActivity);
	}
	activityEmitter.fire({ token, activity: copyPaneActivity(ownedActivity) });
}

/** 現在のペインアクティビティ（無ければ「何もしていない」）。 */
export function getParadisAgentPaneActivity(token: string): IParadisAgentPaneActivity {
	const activity = activities.get(token);
	return activity === undefined ? emptyActivity() : copyPaneActivity(activity);
}

/** terminal/pane終了時にtoken由来のtranscript activityを即時破棄する。 */
export function clearParadisAgentPaneActivity(token: string): void {
	if (activities.delete(token)) {
		activityEmitter.fire({ token, activity: emptyActivity() });
	}
}

/**
 * 実行中とみなせるバックグラウンドタスク数。期限は最後に動いている印から数える。印が途絶えても完了の知らせの無い
 * サブエージェント・Workflow は「分からない」として猶予の間は数え、完了通知(task-notification)を取りこぼした
 * エントリで 'working' が永久に残らないよう、猶予を過ぎたものは数えない（paradisBackgroundTaskCounts）。
 */
export function paradisCountLiveBackgroundTasks(token: string, now: number): number {
	const activity = getParadisAgentPaneActivity(token);
	let count = 0;
	for (const [taskId, lastSign] of activity.backgroundTasks) {
		if (paradisBackgroundTaskCounts(now - lastSign, activity.expiringBackgroundTasks?.has(taskId) === true)) {
			count++;
		}
	}
	return count;
}

// ---- ペイン単位で検出した GitHub Issue URL -------------------------------------------------
// TranscriptTailer (paradisMobileAgentChat.ts) が transcript の追記行から抽出し、ここへ書き込む。
// ParadisWorkspacesView (通常ウィンドウのワークスペース一覧) が「現在動作中のスペース」に
// 限定してIssueマークを表示するため、activities と同じガード（captureIngressLease 経由の認可）を
// 再利用する。ペインが終了・アイドル化した時に自然に消える点も activities と同じにする。

/** 1ペインぶんに覚えておく Issue URL の上限（悪意ある/壊れたtranscriptによる無限増加の防止）。 */
const PANE_ISSUE_URLS_MAX_ENTRIES = 32;

const issueUrlsByToken = new Map<string, ReadonlySet<string>>();

function issueUrlSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) {
		return false;
	}
	for (const url of a) {
		if (!b.has(url)) {
			return false;
		}
	}
	return true;
}

/**
 * ペインで検出した Issue URL 集合の更新（ParadisMobileAgentChat の tailer 専用）。差分が無ければ
 * 何もしない。activities と違い購読イベントは持たない — 読み出し側 (ParadisAgentBrowserService の
 * listAgentStatusSnapshot) は2秒ポーリングでこのマップを引くだけで足り、プッシュ通知は不要なため。
 */
export function setParadisAgentPaneIssueUrls(token: string, issueUrls: ReadonlySet<string>): void {
	if (typeof token !== 'string' || token.length === 0 || token.length > PANE_TOKEN_MAX_LENGTH) {
		return;
	}
	let permitted = false;
	try {
		permitted = activityGuard?.(token) === true;
	} catch {
		// Authority checks are fail-closed and must not disrupt transcript processing.
	}
	if (!permitted) {
		return;
	}
	// 入力 (tailer が持つ検出済み集合) は検出順 = 古い→新しい。上限超過時は先頭 (古いもの) を
	// 切り捨てて直近を残す (FIFO)。先頭から数える方式だと、いったん上限に達した後は同じ最初の
	// N件が固定され続け、以降に検出した新しいIssueが永久にマークへ出てこなくなってしまう。
	const validUrls: string[] = [];
	for (const url of issueUrls) {
		if (typeof url === 'string' && /^https:\/\//.test(url)) {
			validUrls.push(url);
		}
	}
	const bounded = new Set<string>(validUrls.length > PANE_ISSUE_URLS_MAX_ENTRIES
		? validUrls.slice(validUrls.length - PANE_ISSUE_URLS_MAX_ENTRIES)
		: validUrls);
	const existing = issueUrlsByToken.get(token) ?? new Set<string>();
	if (issueUrlSetsEqual(existing, bounded)) {
		return;
	}
	if (bounded.size === 0) {
		issueUrlsByToken.delete(token);
	} else {
		issueUrlsByToken.set(token, bounded);
	}
}

/** 現在ペインで検出済みの Issue URL 集合（無ければ空集合）。 */
export function getParadisAgentPaneIssueUrls(token: string): ReadonlySet<string> {
	return issueUrlsByToken.get(token) ?? new Set();
}

/** terminal/pane終了時にtoken由来の検出済みIssueを即時破棄する。 */
export function clearParadisAgentPaneIssueUrls(token: string): void {
	issueUrlsByToken.delete(token);
}
