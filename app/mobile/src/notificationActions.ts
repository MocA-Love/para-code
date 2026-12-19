// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 通知のボタン（許可・拒否・返信・開く）の定義と、押されたあとに何を送るかの判断（純関数）。
 *
 * - **許可・拒否（計画の確認では承認・却下）はアプリを前面に出さずに裏で送る**（2026-12-19。Apple Watch の通知から
 *   答えられるようにするため。Watch のアプリが無いと、前面で開くボタンは Watch に出ない）。iOS が裏でアプリを起こし、
 *   アプリはリレーへ一時的につないで答えを送り、結果をローカル通知で知らせる。許可は `isAuthenticationRequired`
 *   （iPhone の端末のロック解除。Face ID）を付ける。拒否は付けない。**アプリのロック（`AuthGate`）は通らない**
 * - 返信（文字を入れる）は今までどおりアプリを前面で開き、アプリのロックが解けてから送る
 * 送る処理は `notificationActionRunner.ts`。
 *
 * カテゴリの識別子は PC の `paradisNotifyCompose.ts`（`para.<種類>`）、通知拡張（NotificationService.swift）、
 * 長押しの画面（ParaCodeNotifyContent の Info.plist の `UNNotificationExtensionCategory`）と一致させる。
 */

/** ボタンの識別子。 */
export const NOTIFY_ACTION_IDS = {
	open: 'para.open',
	reply: 'para.reply',
	approve: 'para.approve',
	deny: 'para.deny',
} as const;

/** expo-notifications の `setNotificationCategoryAsync` へ渡す形（必要な項目だけ）。 */
export interface NotifyCategoryAction {
	readonly identifier: string;
	readonly buttonTitle: string;
	readonly textInput?: { readonly submitButtonTitle: string; readonly placeholder: string };
	readonly options: { readonly opensAppToForeground: boolean; readonly isAuthenticationRequired?: boolean; readonly isDestructive?: boolean };
}

export interface NotifyCategoryDefinition {
	readonly identifier: string;
	readonly actions: readonly NotifyCategoryAction[];
}

const OPEN: NotifyCategoryAction = { identifier: NOTIFY_ACTION_IDS.open, buttonTitle: '開く', options: { opensAppToForeground: true } };
const REPLY: NotifyCategoryAction = {
	identifier: NOTIFY_ACTION_IDS.reply,
	buttonTitle: '返信',
	textInput: { submitButtonTitle: '送信', placeholder: 'エージェントへの返信' },
	options: { opensAppToForeground: true, isAuthenticationRequired: true },
};

/** 計画の確認のカテゴリ（ボタンが「承認」「却下」）。 */
export const PLAN_APPROVAL_CATEGORY = 'para.approval.plan';

/**
 * 答えのボタン。`inBackground`（設定「通知から答える」。既定オン）なら裏で送り、「許可」側だけ端末のロック解除を求める
 * （Watch から押すときは Watch の解除で足りる）。オフなら今までどおりアプリを前面で開き、端末の解除とアプリのロックの後に送る。
 */
function answerActions(approveTitle: string, denyTitle: string, inBackground: boolean): readonly NotifyCategoryAction[] {
	if (!inBackground) {
		return [
			{ identifier: NOTIFY_ACTION_IDS.approve, buttonTitle: approveTitle, options: { opensAppToForeground: true, isAuthenticationRequired: true } },
			{ identifier: NOTIFY_ACTION_IDS.deny, buttonTitle: denyTitle, options: { opensAppToForeground: true, isAuthenticationRequired: true, isDestructive: true } },
			OPEN,
		];
	}
	return [
		{ identifier: NOTIFY_ACTION_IDS.approve, buttonTitle: approveTitle, options: { opensAppToForeground: false, isAuthenticationRequired: true } },
		{ identifier: NOTIFY_ACTION_IDS.deny, buttonTitle: denyTitle, options: { opensAppToForeground: false, isDestructive: true } },
		OPEN,
	];
}

/**
 * 登録するカテゴリ。`answerInBackground` は設定「通知から答える」。質問の選択肢は通知ごとに違い、カテゴリは前もって
 * 登録する決まった形なので、質問のボタンは「開く」だけにしてアプリで答える。
 */
export function notifyCategories(answerInBackground: boolean): readonly NotifyCategoryDefinition[] {
	return [
		{ identifier: 'para.done', actions: [REPLY, OPEN] },
		{ identifier: 'para.error', actions: [REPLY, OPEN] },
		{ identifier: 'para.approval', actions: answerActions('許可', '拒否', answerInBackground) },
		// 計画の確認（PC の `approvalKind: 'plan'`）。答える値は許可・拒否と同じ yes / no。
		{ identifier: PLAN_APPROVAL_CATEGORY, actions: answerActions('承認', '却下', answerInBackground) },
		{ identifier: 'para.question', actions: [OPEN] },
		// どの承認かの ID が無い承認（PC が付けられなかった）。許可・拒否のボタンは出さない。
		{ identifier: 'para.approval.open', actions: [OPEN] },
	];
}

/**
 * 通知の種類からカテゴリの識別子を引く。種類の無い旧 PC の通知はカテゴリを付けない（ボタンを出さない）。
 * どの承認かの ID が無い承認は、許可・拒否のボタンが無いカテゴリにする。計画の確認は「承認」「却下」のカテゴリにする。
 * 通知拡張（NotificationService.swift）と同じ規則。
 */
export function notifyCategoryIdentifier(category: string | undefined, interactionId?: string, approvalKind?: string): string | undefined {
	if (category === 'approval' && (interactionId === undefined || interactionId.length === 0)) {
		return 'para.approval.open';
	}
	if (category === 'approval' && approvalKind === 'plan') {
		return PLAN_APPROVAL_CATEGORY;
	}
	return category === 'done' || category === 'approval' || category === 'question' || category === 'error' ? `para.${category}` : undefined;
}

/**
 * 裏で送るボタンか（許可・拒否で、設定「通知から答える」がオン）。返信と、設定がオフのときの許可・拒否は、前面で開いて
 * アプリのロックの後に送る。
 */
export function isBackgroundNotificationAction(request: NotificationActionRequest, answerInBackground = true): boolean {
	return answerInBackground && (request.kind === 'approve' || request.kind === 'deny');
}

/** 押されたボタンで頼まれたこと。「開く」・本体のタップは遷移だけなので undefined。 */
export type NotificationActionRequest =
	| { readonly kind: 'approve' }
	| { readonly kind: 'deny' }
	| { readonly kind: 'reply'; readonly text: string };

/** 返信の上限（エージェントへの 1 回の送信として十分な長さ）。 */
const REPLY_MAX_LENGTH = 4000;

export function readNotificationAction(actionIdentifier: string | undefined, userText: string | undefined): NotificationActionRequest | undefined {
	switch (actionIdentifier) {
		case NOTIFY_ACTION_IDS.approve:
			return { kind: 'approve' };
		case NOTIFY_ACTION_IDS.deny:
			return { kind: 'deny' };
		case NOTIFY_ACTION_IDS.reply: {
			const text = userText?.trim();
			return text !== undefined && text.length > 0 ? { kind: 'reply', text: text.slice(0, REPLY_MAX_LENGTH) } : undefined;
		}
		default:
			return undefined;
	}
}

/** 送るのを待っているボタンの操作。 */
export interface PendingNotificationAction {
	readonly pcId: string;
	readonly terminalKey: string;
	readonly request: NotificationActionRequest;
	/** 通知が指していた承認の ID（新しい PC だけ）。違う承認には答えない。 */
	readonly interactionId?: string;
	/** 通知が届いた時刻（`response.notification.date`）。古すぎる通知のボタンは送らない。 */
	readonly at: number;
	/** アプリが操作を預かった時刻。この後にロックの解除（Face ID）があるまで送らない。 */
	readonly queuedAt: number;
	/** 返信の送信の id（agentSendIds.ts）。預けたときに 1 度だけ決め、同じ預かりを送り直すときも使い回す。 */
	readonly sendId?: string;
	/** 通知の ID。答えられたら、ほかの端末からもこの通知を消す（Q241 A）。 */
	readonly notifyId?: string;
	/** 計画の確認の通知（ボタンが「承認」「却下」）。結果の文に使う。 */
	readonly plan?: true;
	/** 通知の ws（結果の通知を押したとき、同じエージェントの画面を開く）。 */
	readonly ws?: string;
}

/**
 * 裏で送るボタンを押してから、結果を出すまでの上限。iOS が裏でアプリを動かしてくれるのは約 30 秒で、それを
 * 過ぎると止められて結果の通知も出せないため、少し手前で打ち切って「届かない」を知らせる。
 */
export const NOTIFICATION_ACTION_BACKGROUND_BUDGET_MS = 25_000;
/**
 * 裏で送るボタンの締め切り。iOS の持ち時間はネイティブが実行時間を頼んだ時刻（`heldSince`）から数えるので、
 * 分かればそこから、分からなければ（古いバイナリ・前面）今から数える。
 */
export function notificationActionBackgroundDeadline(now: number, heldSince: number | undefined): number {
	const fromNow = now + NOTIFICATION_ACTION_BACKGROUND_BUDGET_MS;
	return heldSince !== undefined && heldSince <= now ? Math.min(fromNow, heldSince + NOTIFICATION_ACTION_BACKGROUND_BUDGET_MS) : fromNow;
}

/** 預かってからこれを過ぎたら送らない（Face ID に手間取った・PC につながらない）。 */
export const NOTIFICATION_ACTION_MAX_WAIT_MS = 60_000;
/** 届いてからこれを過ぎた通知のボタンは送らない（起動時に取り出した古い応答で送らないため。バナーの上限と同じ 30 分）。 */
// 届いてから 30 分はユーザーの決定（q.html Q179 A、2026-10-04）。
export const NOTIFICATION_ACTION_MAX_AGE_MS = 30 * 60_000;

/**
 * 送る前提がそろったか。
 * - `needs-unlock`: ロックは解けているが、預けた後の解除（Face ID）がまだ。呼び出し側が解除し直しを頼む
 * - `wait`: ロック中・別の PC を見ている・PC とやり取りできない
 */
export function notificationActionReadiness(pending: PendingNotificationAction, ctx: {
	readonly now: number;
	readonly locked: boolean;
	/** 最後にロックが解けた時刻。 */
	readonly lastUnlockedAt: number | undefined;
	readonly activePcId: string | undefined;
	readonly live: boolean;
}): 'wait' | 'needs-unlock' | 'ready' | 'expired' {
	if (ctx.now - pending.queuedAt > NOTIFICATION_ACTION_MAX_WAIT_MS || ctx.now - pending.at > NOTIFICATION_ACTION_MAX_AGE_MS) {
		return 'expired';
	}
	if (ctx.locked) {
		return 'wait';
	}
	if (ctx.lastUnlockedAt === undefined || ctx.lastUnlockedAt <= pending.queuedAt) {
		return 'needs-unlock';
	}
	return ctx.activePcId === pending.pcId && ctx.live ? 'ready' : 'wait';
}

/** 会話の状態（`AgentChatState` の一部）。 */
export interface NotificationActionChat {
	readonly syncedAt?: number;
	readonly none?: boolean;
	readonly capabilities?: { readonly agentActions?: boolean };
	readonly interaction?: { readonly kind: 'question' | 'approval'; readonly id: string; readonly choices?: readonly { readonly id: string }[] };
}

/** 会話の状態を見て、何を送るかを決める。`since` より後に PC から受け取り直した状態でだけ決める。 */
export function planNotificationActionSend(pending: PendingNotificationAction, chat: NotificationActionChat | undefined, since: number):
	| { readonly kind: 'wait' }
	| { readonly kind: 'approval'; readonly interactionId: string; readonly choice: string }
	| { readonly kind: 'reply'; readonly text: string }
	| { readonly kind: 'drop'; readonly message: string; readonly settled?: true } {
	if (chat === undefined || (chat.syncedAt ?? 0) < since || (chat.none !== true && chat.capabilities?.agentActions !== true)) {
		return { kind: 'wait' };
	}
	if (chat.none === true) {
		return { kind: 'drop', message: 'エージェントが見つかりませんでした' };
	}
	if (pending.request.kind === 'reply') {
		if (chat.interaction !== undefined) {
			return { kind: 'drop', message: '質問や許可への回答が先に必要です' };
		}
		return { kind: 'reply', text: pending.request.text };
	}
	const interaction = chat.interaction;
	if (interaction?.kind !== 'approval') {
		return { kind: 'drop', message: 'この確認はもう終わっています', settled: true };
	}
	// 通知がどの確認を指していたか分からない（PC が ID を付けられなかった）ときは答えない。後から来た別の確認に
	// 答えてしまうため。
	if (pending.interactionId === undefined) {
		return { kind: 'drop', message: '確認の対象が変わりました。画面で確かめてください。' };
	}
	// 通知の確認は終わり、別の確認が待っている（通知の確認には PC かほかの端末で答えた）
	if (pending.interactionId !== interaction.id) {
		return { kind: 'drop', message: '確認の対象が変わりました。画面で確かめてください。', settled: true };
	}
	const choice = pending.request.kind === 'approve' ? 'yes' : 'no';
	if (interaction.choices !== undefined && !interaction.choices.some(candidate => candidate.id === choice)) {
		return { kind: 'drop', message: 'この確認は画面の選択肢から答えてください' };
	}
	return { kind: 'approval', interactionId: interaction.id, choice };
}

/** 裏で送った答えの結果（ローカル通知の文）。 */
export type NotificationActionOutcome =
	| { readonly kind: 'sent' }
	/** 通知の確認はもう終わっていた（PC や別の端末で答えた）。 */
	| { readonly kind: 'settled'; readonly message: string }
	/** 届かなかった・届いたか分からない・断られた。 */
	| { readonly kind: 'failed'; readonly message: string };

/** 結果の通知のタイトルと本文。`plan` は計画の確認（ボタンが「承認」「却下」）。 */
export function notificationActionOutcomeText(request: NotificationActionRequest, outcome: NotificationActionOutcome, plan: boolean): { readonly title: string; readonly body?: string } {
	const verb = request.kind === 'approve' ? (plan ? '承認' : '許可') : request.kind === 'deny' ? (plan ? '却下' : '拒否') : '返信';
	switch (outcome.kind) {
		case 'sent':
			return { title: request.kind === 'reply' ? '返信を送りました' : `${verb}しました` };
		case 'settled':
			return { title: 'この確認はもう答え済みです', body: outcome.message };
		case 'failed':
			return { title: `${verb}を送れませんでした`, body: outcome.message };
	}
}
