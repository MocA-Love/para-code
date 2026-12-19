// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 通知のボタン（許可・拒否・返信）で頼まれたことを PC へ送る。
 *
 * **許可・拒否（裏で送るボタン）**は {@link runBackgroundNotificationAction}。アプリを前面に出さずに、iOS が裏で
 * 動かしてくれる約 30 秒の間に送る: その PC を選び、裏にいるままつなぎ（PC には「裏にいる」と知らせる）、会話の
 * 状態を受け取り直してから答え、結果をローカル通知（前面ならトースト）で知らせて、つないだ接続を閉じる。
 * アプリのロック（`AuthGate`）は待たない（許可のボタンは iOS が端末のロック解除を求める）。
 *
 * **返信**はアプリを前面で開く。遷移（そのエージェントの画面を開く）は `app/_layout.tsx` の通知のタップと同じ
 * 仕組みが受け持ち、ここは送ることだけを受け持つ。送るのは次の全部がそろってから:
 * - アプリのロック（`AuthGate`）が解けている（ロック画面の下で送らない）
 * - 通知の PC がいま見ている PC で、やり取りできる
 * - その会話の状態を PC から受け取り直した（古い状態で承認に答えない）
 * 何を送るかの判断は `notificationActions.ts` の純関数。
 */

import { useEffect, useState } from 'react';
import { AppState as RNAppState } from 'react-native';
import { holdConnectionForNotificationAction, notificationActionPc, useAppStore, type NotificationActionPc } from './appState.js';
import { agentSendIds } from './agentSendIds.js';
import { useAppLocked } from './appLock.js';
import { appLastUnlockedAt, isAppLockedNow, requestAppReauthentication } from './appLockState.js';
import { useAgentSendLive } from './agentSendQueue.js';
import {
	NOTIFICATION_ACTION_MAX_AGE_MS, isBackgroundNotificationAction, notificationActionBackgroundDeadline, notificationActionOutcomeText,
	notificationActionReadiness, planNotificationActionSend, type NotificationActionOutcome, type PendingNotificationAction,
} from './notificationActions.js';
import type { AgentMessageSendResult } from './store.js';
import { useParaToast } from './paraToast.js';
import { presentLocalNotification } from './platform.js';
import { paraNotifyActionsModule } from '../modules/para-notify-actions/index.js';

/** 会話の状態を受け取り直すまで、取り直しを頼まずに待つ時間。 */
const CHAT_REFRESH_AFTER_MS = 2_000;
/** 会話の準備を待つ上限。 */
const CHAT_READY_TIMEOUT_MS = 10_000;
/** 同じボタンの操作を二度送らないための記録の数。 */
const HANDLED_LIMIT = 50;

let pending: PendingNotificationAction | undefined;
let running = false;
/** 解除し直しを頼んだ預かり（同じ預かりで二度頼まない）。 */
let reauthRequestedFor: PendingNotificationAction | undefined;
const handledKeys: string[] = [];
const listeners = new Set<() => void>();

function kick(): void {
	for (const listener of [...listeners]) {
		listener();
	}
}

/**
 * ボタンの操作を預ける。`key` は通知とボタンの組（同じ応答が起動時の取り出しとリスナーの両方から来ても、
 * 一度しか送らない）。許可・拒否はすぐ裏で送る。返信は後から押したものが前のものを置き換える（待っているのは 1 件だけ）。
 * 通知に PC が無ければ、許可・拒否はアプリの準備ができた後に見ている PC へ送り、返信は見ている PC へ送る。
 */
export function queueNotificationAction(key: string, received: Omit<BackgroundNotificationAction, 'terminalKey'> & { readonly terminalKey: string | undefined }): void {
	if (handledKeys.includes(key)) {
		return;
	}
	handledKeys.push(key);
	if (handledKeys.length > HANDLED_LIMIT) {
		handledKeys.shift();
	}
	const terminalKey = received.terminalKey;
	if (terminalKey === undefined) {
		// どのエージェントの通知か分からない。許可・拒否は画面が出ないので、黙って消えないように知らせる
		if (isBackgroundNotificationAction(received.request)) {
			report({ ...received, pcId: received.pcId ?? '', terminalKey: '' }, { kind: 'failed', message: 'どのエージェントの通知か分かりませんでした。アプリで確かめてください' });
		}
		return;
	}
	const raw: BackgroundNotificationAction = { ...received, terminalKey };
	if (isBackgroundNotificationAction(raw.request, useAppStore.getState().answerFromNotifications)) {
		void runBackgroundNotificationAction(raw);
		return;
	}
	queueForegroundAction(raw);
}

/** 前面で開いたボタン（返信と、設定「通知から答える」がオフのときの許可・拒否）を、アプリのロックが解けてから送るよう預ける。 */
function queueForegroundAction(raw: BackgroundNotificationAction): void {
	const pcId = raw.pcId ?? useAppStore.getState().activePcId;
	if (pcId === undefined) {
		return;
	}
	const next: PendingNotificationAction = { ...raw, pcId };
	// 返信の id はボタンを押した 1 回につき 1 つ（ロックの解除待ちで送り直しても同じ id）
	replacePending(next.request.kind === 'reply' && next.sendId === undefined
		? { ...next, sendId: agentSendIds.idFor(next.terminalKey, next.request.text) }
		: next);
	kick();
}

/** 預けている操作を置き換える。前の操作は送らずに知らせる（返信なら入力欄へ戻す）。 */
function replacePending(next: PendingNotificationAction): void {
	const previous = pending;
	pending = next;
	if (previous !== undefined && previous !== next) {
		fail(previous, '別の通知の操作を受けたため送っていません');
	}
}

function showResult(ok: boolean, text: string, sub?: string): void {
	useParaToast.getState().show({
		key: 'notification-action',
		text,
		...(sub !== undefined ? { sub } : {}),
		icon: ok ? 'checkmark-circle-outline' : 'alert-circle-outline',
		tone: ok ? 'done' : 'warn',
	}, 4_000);
}

/** 送れなかった。返信は消さずに会話の入力欄へ移す。 */
function fail(action: PendingNotificationAction, message: string, settled?: boolean): void {
	if (action.request.kind === 'reply') {
		useAppStore.getState().setAgentDraft(action.terminalKey, action.request.text);
		showResult(false, '返信を送れませんでした', `${message}。入力欄に残しました`);
		return;
	}
	report(action, settled === true ? { kind: 'settled', message } : { kind: 'failed', message });
}

/**
 * 許可・拒否の結果を知らせる。前面ならトースト、裏ならローカル通知（カテゴリを付けない。ボタンを出さない）。
 * 結果の通知を押すと、そのエージェントの画面を開く。
 */
function report(action: PendingNotificationAction, outcome: NotificationActionOutcome): void {
	const text = notificationActionOutcomeText(action.request, outcome, action.plan === true);
	if (__DEV__) {
		console.info(`[notificationAction] ${outcome.kind}: ${text.title}${text.body !== undefined ? ` / ${text.body}` : ''} (app ${RNAppState.currentState})`);
	}
	if (RNAppState.currentState === 'active') {
		showResult(outcome.kind === 'sent', text.title, text.body);
		return;
	}
	const data: Record<string, unknown> = { pcId: action.pcId, terminalKey: action.terminalKey, ...(action.ws !== undefined ? { ws: action.ws } : {}) };
	void presentLocalNotification(text.title, undefined, text.body ?? '', data).catch(error => console.warn('[notificationAction] failed to present the result', error));
}

/** 返信を送る。届いたか分からないまま失敗した返信は入力欄へ戻り、そこから送り直すと同じ id になる（PC が二重に送らない）。 */
async function sendReply(action: PendingNotificationAction, text: string): Promise<AgentMessageSendResult> {
	const sendId = action.sendId ?? agentSendIds.idFor(action.terminalKey, text);
	const result = await useAppStore.getState().sendAgentMessage(action.terminalKey, text, sendId);
	agentSendIds.settle(action.terminalKey, text, sendId, result);
	return result;
}

/**
 * 答えを送る先。前面の返信は「いま見ている PC」（{@link activePcTarget}）、裏の許可・拒否は通知の PC
 * （`notificationActionPc`。見ている PC を変えない）。
 */
type ActionTarget = Pick<NotificationActionPc, 'chat' | 'attachAgent' | 'detachAgent' | 'refreshAgent' | 'answerAgentApproval' | 'markNotificationSeen'>;

function activePcTarget(pcId: string): ActionTarget {
	const store = () => useAppStore.getState();
	return {
		chat: terminalKey => store().agentChats.get(terminalKey),
		attachAgent: terminalKey => store().attachAgent(terminalKey),
		detachAgent: terminalKey => store().detachAgent(terminalKey),
		refreshAgent: terminalKey => store().refreshAgent(terminalKey),
		answerAgentApproval: (terminalKey, interactionId, choice, plain) => store().answerAgentApproval(terminalKey, interactionId, choice, undefined, undefined, plain),
		markNotificationSeen: notifyId => store().markNotificationSeen(pcId, notifyId),
	};
}

async function run(action: PendingNotificationAction, target: ActionTarget, budgetDeadline?: number): Promise<void> {
	const since = Date.now();
	target.attachAgent(action.terminalKey);
	try {
		const decide = () => planNotificationActionSend(action, target.chat(action.terminalKey), since);
		const deadline = Math.min(since + CHAT_READY_TIMEOUT_MS, budgetDeadline ?? Number.POSITIVE_INFINITY);
		let refreshed = false;
		let decision = decide();
		while (decision.kind === 'wait' && Date.now() < deadline) {
			// 既に開いていた会話は attach し直しても何も届かないので、少し待っても来なければ取り直しを頼む。
			if (!refreshed && Date.now() - since > CHAT_REFRESH_AFTER_MS) {
				refreshed = true;
				target.refreshAgent(action.terminalKey);
			}
			await new Promise<void>(resolve => setTimeout(resolve, 200));
			decision = decide();
		}
		if (decision.kind === 'wait') {
			fail(action, '会話の状態を PC から受け取れませんでした');
			return;
		}
		if (decision.kind === 'drop') {
			fail(action, decision.message, decision.settled);
			return;
		}
		// 待っている間にロックされたら、送らずに預け直す（解けたらもう一度判断する）。裏で送るボタンはロックを待たない。
		if (budgetDeadline === undefined && isAppLockedNow()) {
			if (pending === undefined) {
				pending = action;
			} else {
				// 待っている間に新しい操作を預かっていた。後から押したほうを送り、こちらは送らずに知らせる。
				fail(action, '別の通知の操作を受けたため送っていません');
			}
			return;
		}
		const sending = decision.kind === 'approval'
			// 計画の確認の「承認」は、編集を自動で受け入れる選択肢を選ばせない（普通の承認の選択肢だけ。PC が画面で選ぶ）
			? target.answerAgentApproval(action.terminalKey, decision.interactionId, decision.choice, action.plan === true)
			: sendReply(action, decision.text);
		const result = budgetDeadline === undefined ? await sending : await withDeadline(sending, budgetDeadline);
		if (result === undefined) {
			fail(action, 'PC から返事が来ないうちに時間切れになりました。届いたかは PC で確かめてください');
			return;
		}
		if (result.status === 'accepted') {
			// 答えられた通知は、ほかの端末からも消す（Q241 A。PC も回答の成立で片付けるが、hook の無い経路でも消えるように）
			if (action.notifyId !== undefined) {
				target.markNotificationSeen(action.notifyId);
			}
			if (action.request.kind === 'reply') {
				showResult(true, '返信を送りました');
			} else {
				report(action, { kind: 'sent' });
			}
			return;
		}
		// PC の断りは「答え済み」とは限らない（PC で答えてほしい・今は送れない、も同じ code で来る）ので、届かなかった扱いにする
		fail(action, result.message ?? '送れませんでした');
	} finally {
		target.detachAgent(action.terminalKey);
	}
}

/** `promise` が `deadline` までに決まらなければ undefined。 */
async function withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now())); });
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** `ready` が true になるか、`deadline` を過ぎるまで待つ。 */
async function waitUntil(ready: () => boolean, deadline: number): Promise<boolean> {
	while (!ready()) {
		if (Date.now() >= deadline) {
			return false;
		}
		await new Promise<void>(resolve => setTimeout(resolve, 200));
	}
	return true;
}

/** 送り終えてから iOS の実行時間を手放すまでの間（閉じたソケットの close をリレーへ届けるため）。 */
const HOLD_RELEASE_DELAY_MS = 1_500;

/** PC ごとの、裏で送っている許可・拒否（同じ PC へは 1 件ずつ送る。ほかの PC へは並べて送る）。 */
const backgroundChains = new Map<string, Promise<void>>();
/** 裏で送っている件数（0 になったら iOS の実行時間を手放す）。 */
let backgroundRunning = 0;

/** 裏で送るボタンの操作（`pcId` は通知に無ければ、アプリの準備ができた後に見ている PC を使う）。 */
export type BackgroundNotificationAction = Omit<PendingNotificationAction, 'pcId'> & { readonly pcId: string | undefined };

/**
 * 許可・拒否のボタンを、アプリを前面に出さずに送る（冒頭のコメント）。iOS が裏で動かしてくれる時間（ネイティブが
 * ボタンを受けた時点で頼んでいる）の中で終わらせ、終わったら手放す。締め切りはネイティブが頼んだ時刻から数える
 * （止まっていたアプリが起こされたときは、JS が動き出すまでに数秒使っている）。
 */
export function runBackgroundNotificationAction(action: BackgroundNotificationAction): Promise<void> {
	const deadline = notificationActionBackgroundDeadline(Date.now(), paraNotifyActionsModule?.heldSince() ?? undefined);
	paraNotifyActionsModule?.beginHold(Math.max(1_000, deadline - Date.now() + 2_000));
	backgroundRunning++;
	const key = action.pcId ?? '';
	const task = (backgroundChains.get(key) ?? Promise.resolve())
		.then(() => sendInBackground(action, deadline))
		.catch(error => fail(withPc(action), error instanceof Error ? error.message : '送れませんでした'));
	backgroundChains.set(key, task);
	return task.finally(() => {
		if (backgroundChains.get(key) === task) {
			backgroundChains.delete(key);
		}
		backgroundRunning--;
		if (backgroundRunning === 0) {
			// 閉じたソケットの close がリレーへ届いてから手放す（すぐ手放すと iOS が先に止め、PC は「つながっている」と見続ける）
			setTimeout(() => {
				if (backgroundRunning === 0) {
					paraNotifyActionsModule?.endHold();
				}
			}, HOLD_RELEASE_DELAY_MS);
		}
	});
}

/** 結果の知らせのために PC を埋める（分からなければ空。結果の通知を押したときの遷移に使うだけ）。 */
function withPc(action: BackgroundNotificationAction): PendingNotificationAction {
	return { ...action, pcId: action.pcId ?? useAppStore.getState().activePcId ?? '' };
}

async function sendInBackground(raw: BackgroundNotificationAction, deadline: number): Promise<void> {
	if (Date.now() - raw.at > NOTIFICATION_ACTION_MAX_AGE_MS) {
		fail(withPc(raw), '通知が古いため送っていません');
		return;
	}
	// 止まっていたアプリが起こされたときは、PC の台帳を読み終えるまで待つ
	if (!await waitUntil(() => useAppStore.getState().ready, deadline)) {
		fail(withPc(raw), 'アプリの準備が間に合いませんでした');
		return;
	}
	// 止まっていたアプリでは、設定を読み終える前にここへ来る。「通知から答える」がオフなら、前面の経路（アプリのロックの後）へ回す
	if (!useAppStore.getState().answerFromNotifications) {
		queueForegroundAction(raw);
		return;
	}
	const action = withPc(raw);
	const pc = action.pcId.length > 0 ? notificationActionPc(action.pcId) : undefined;
	if (pc === undefined) {
		fail(action, 'どの PC の通知か分かりませんでした');
		return;
	}
	if (useAppStore.getState().manualOffline) {
		fail(action, 'オフラインにしているため送っていません');
		return;
	}
	const release = holdConnectionForNotificationAction(action.pcId);
	try {
		if (!await waitUntil(() => pc.live(), deadline)) {
			fail(action, 'PC につながりませんでした');
			return;
		}
		await run(action, pc, deadline);
	} finally {
		release();
	}
}

/** 預かった操作の見張り役。アプリの根に 1 つだけ置く（何も描かない）。 */
export function NotificationActionRunner(): null {
	const locked = useAppLocked();
	const activePcId = useAppStore(s => s.activePcId);
	const live = useAgentSendLive();
	const [tick, setTick] = useState(0);
	useEffect(() => {
		const listener = () => setTick(value => value + 1);
		listeners.add(listener);
		return () => { listeners.delete(listener); };
	}, []);
	useEffect(() => {
		const current = pending;
		if (current === undefined || running) {
			return undefined;
		}
		const readiness = notificationActionReadiness(current, { now: Date.now(), locked, lastUnlockedAt: appLastUnlockedAt(), activePcId, live });
		if (readiness === 'expired') {
			pending = undefined;
			fail(current, '通知が古いか、アプリを開くまでに時間がかかったため送っていません');
			return undefined;
		}
		if (readiness === 'needs-unlock' && reauthRequestedFor !== current) {
			// 再認証の猶予の間でも、預けた後に Face ID を通してから送る。解けたらロックの変化で見直す。
			reauthRequestedFor = current;
			requestAppReauthentication();
		}
		if (readiness === 'wait' || readiness === 'needs-unlock') {
			// 期限切れを拾うため、条件が変わらなくても少し後に見直す。
			const timer = setTimeout(() => setTick(value => value + 1), 5_000);
			return () => clearTimeout(timer);
		}
		pending = undefined;
		running = true;
		void run(current, activePcTarget(current.pcId))
			.catch(error => fail(current, error instanceof Error ? error.message : '送れませんでした'))
			.finally(() => {
				running = false;
				kick();
			});
		return undefined;
	}, [tick, locked, activePcId, live]);
	return null;
}
