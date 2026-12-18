// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { NotifyKind, NotifyPayload } from '@para/protocol';
import { notificationDestination, notificationNavigationDecision } from '../../notificationNavigation.js';
import { routes, type RouteHref } from '../../routes.js';
import type { WorkspaceState } from '../../store.js';

/**
 * 通知の一覧（`/notifications`）の行の言い方と、押したときの行き先（純関数。`notificationListModel.test.ts`）。
 * 行き先の組み立ては段階2で用意した `notificationDestination`（OS の通知のタップと同じ）を使う。
 */

/** 行の見出しの頭に付ける出来事の名前（モックの「許可待ち · 〜」「完了 · 〜」）。 */
export function notificationKindLabel(kind: NotifyKind): string {
	switch (kind) {
		case 'agent-question': return '要対応';
		case 'agent-done': return '完了';
		case 'agent-error': return 'エラー';
		case 'disconnected': return '切断';
		default: return '通知';
	}
}

/** 行の見出し（出来事 · スペースの名前）。 */
export function notificationTitle(notification: Pick<NotifyPayload, 'kind' | 'title'>): string {
	return `${notificationKindLabel(notification.kind)} · ${notification.title}`;
}

/** 行の本文（エージェントの種類 · 本文）。 */
export function notificationBody(notification: Pick<NotifyPayload, 'subtitle' | 'body'>): string {
	return notification.subtitle !== undefined ? `${notification.subtitle} · ${notification.body}` : notification.body;
}

/**
 * 行に添える PC の名前。PC が2台以上あるときだけ出す（1台なら分かりきっているので出さない）。
 * 通知に PC が載っていない古い通知は、いま見ている PC のものとして扱う。台帳に無い PC なら出さない。
 */
export function notificationPcName(
	notification: Pick<NotifyPayload, 'pcId'>,
	pcs: readonly { readonly id: string; readonly name: string }[],
	activePcId: string | undefined,
): string | undefined {
	if (pcs.length < 2) {
		return undefined;
	}
	const pcId = notification.pcId ?? activePcId;
	return pcs.find(pc => pc.id === pcId)?.name;
}

/**
 * 通知を押したときの行き先。
 *  - `session`: そのエージェントのセッション（通知を既読＝一覧から消してから開く）。`select` は見ている PC の
 *    通知のときだけ true で、そのときは画面を開く前に選択（スペース・ターミナル）も合わせる
 *  - `pc`: その PC の画面。`dismiss` が false のとき（見ていない PC の状態がまだ届いていない）は、
 *    行き先を確かめられていないので通知は残す
 *  - `wait`: 見ている PC からの状態がまだ揃っていない（決めつけずに待ってもらう）
 *  - `missing`: そのエージェント（またはペアリングを解除した PC）はもう無い
 */
export type NotificationTarget =
	| { readonly kind: 'session'; readonly href: RouteHref; readonly spaceId: string | undefined; readonly terminalKey: string; readonly select: boolean }
	| { readonly kind: 'pc'; readonly href: RouteHref; readonly dismiss: boolean }
	| { readonly kind: 'wait' }
	| { readonly kind: 'missing' };

/** 行き先を決めるのに読む、押した時点の状態。 */
export interface NotificationTargetContext {
	readonly activePcId: string | undefined;
	/** ペアリング済みの PC の id（台帳の順）。 */
	readonly pcIds: readonly string[];
	/**
	 * その PC から最後に届いた状態。**通知の PC の状態で判定する**（見ている PC の状態で別の PC の通知を
	 * 判定すると、あるエージェントを「もう無い」と取り違える）。
	 */
	readonly workspaceOf: (pcId: string) => WorkspaceState | undefined;
}

export function notificationTarget(
	notification: Pick<NotifyPayload, 'kind' | 'terminalKey' | 'ws' | 'pcId'>,
	context: NotificationTargetContext,
	latest: string,
): NotificationTarget {
	const pcId = notification.pcId ?? context.activePcId;
	// ペアリングを解除した PC の通知は、どこへも行けない。
	if (pcId === undefined || !context.pcIds.includes(pcId)) {
		return { kind: 'missing' };
	}
	if (notification.kind === 'disconnected') {
		return { kind: 'pc', href: routes.pc(pcId), dismiss: true };
	}
	const active = pcId === context.activePcId;
	const workspace = context.workspaceOf(pcId);
	const decision = notificationNavigationDecision(workspace, notification.terminalKey);
	if (decision === 'wait') {
		// 見ていない PC は、接続を保たない設定だと切り替えるまで状態が届かない。待たせずにその PC の画面を開く
		// （開くとその PC へ切り替わる）。行き先を確かめていないので通知は残す。
		return active ? { kind: 'wait' } : { kind: 'pc', href: routes.pc(pcId), dismiss: false };
	}
	if (decision === 'missing' || notification.terminalKey === undefined) {
		return { kind: 'missing' };
	}
	// Bot のページの判定（`notificationDestination`）は、通知の PC の状態を渡すので見ていない PC でも使える。
	// 選択（スペース・ターミナル）の書き換えは見ている PC が前提なので、見ていない PC では行わない
	// （セッションの画面を開くとその PC へ切り替わり、開くタブはルートで伝わる）。
	const destination = notificationDestination(workspace, pcId, notification.terminalKey, notification.ws, latest);
	return { kind: 'session', href: destination.href, spaceId: destination.spaceId, terminalKey: notification.terminalKey, select: active };
}

/** 通知の一覧の1行の元（どの PC から届いたか）。 */
export interface NotificationListEntry {
	/** 通知に PC が載っていない古い通知は、届いた PC を入れておく。 */
	readonly notification: NotifyPayload;
	readonly pcId: string | undefined;
}

/**
 * 通知の一覧に並べる行。見ている PC の通知（画面の状態）と、ほかの PC の通知（`usePcNotifications`）を
 * 新しい順に1つにまとめる。台帳に無い PC の通知は出さない。同じ id は先に見た方を残す。
 */
export function mergeNotificationLists(
	active: readonly NotifyPayload[],
	activePcId: string | undefined,
	byPc: Readonly<Record<string, readonly NotifyPayload[]>>,
	pcIds: readonly string[],
): NotificationListEntry[] {
	const entries: NotificationListEntry[] = [];
	const seen = new Set<string>();
	const add = (notification: NotifyPayload, pcId: string | undefined) => {
		if (seen.has(notification.id)) {
			return;
		}
		seen.add(notification.id);
		const owner = notification.pcId ?? pcId;
		entries.push({ notification: owner !== notification.pcId && owner !== undefined ? { ...notification, pcId: owner } : notification, pcId: owner });
	};
	for (const notification of active) {
		add(notification, activePcId);
	}
	for (const pcId of pcIds) {
		if (pcId === activePcId) {
			continue;
		}
		for (const notification of byPc[pcId] ?? []) {
			add(notification, pcId);
		}
	}
	return entries.sort((left, right) => right.notification.at - left.notification.at);
}
