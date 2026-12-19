// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { NOTIFICATION_ACTION_BACKGROUND_BUDGET_MS, NOTIFICATION_ACTION_MAX_AGE_MS, notificationActionBackgroundDeadline, NOTIFICATION_ACTION_MAX_WAIT_MS, notifyCategories, isBackgroundNotificationAction, notificationActionOutcomeText, notificationActionReadiness, notifyCategoryIdentifier, planNotificationActionSend, readNotificationAction, type PendingNotificationAction } from './notificationActions.js';

const approve: PendingNotificationAction = { pcId: 'pc-a', terminalKey: 't1', request: { kind: 'approve' }, interactionId: 'toolu_1', at: 1000, queuedAt: 1000 };

describe('notification actions', () => {
	test('ボタンの識別子と入力を読む（開く・本体のタップ・空の返信は送ることが無い）', () => {
		expect([
			readNotificationAction('para.approve', undefined),
			readNotificationAction('para.deny', undefined),
			readNotificationAction('para.reply', '  続けて  '),
			readNotificationAction('para.reply', '   '),
			readNotificationAction('para.open', undefined),
			readNotificationAction('expo.modules.notifications.actions.DEFAULT', undefined),
		]).toEqual([{ kind: 'approve' }, { kind: 'deny' }, { kind: 'reply', text: '続けて' }, undefined, undefined, undefined]);
	});

	test('許可・拒否は前面に出さずに裏で送り、許可だけ端末の解除を求める。返信は前面で開く', () => {
		const describe = (answerInBackground: boolean) => notifyCategories(answerInBackground).map(category => [category.identifier, category.actions.map(action => `${action.identifier}:${action.buttonTitle}:${action.options.opensAppToForeground}:${action.options.isAuthenticationRequired === true}`)]);
		expect(describe(true)).toEqual([
			['para.done', ['para.reply:返信:true:true', 'para.open:開く:true:false']],
			['para.error', ['para.reply:返信:true:true', 'para.open:開く:true:false']],
			['para.approval', ['para.approve:許可:false:true', 'para.deny:拒否:false:false', 'para.open:開く:true:false']],
			['para.approval.plan', ['para.approve:承認:false:true', 'para.deny:却下:false:false', 'para.open:開く:true:false']],
			['para.question', ['para.open:開く:true:false']],
			['para.approval.open', ['para.open:開く:true:false']],
		]);
		// 設定「通知から答える」をオフにすると、許可・拒否は今までどおりアプリを開き、端末の解除を求める
		expect(describe(false).filter(([identifier]) => identifier === 'para.approval' || identifier === 'para.approval.plan')).toEqual([
			['para.approval', ['para.approve:許可:true:true', 'para.deny:拒否:true:true', 'para.open:開く:true:false']],
			['para.approval.plan', ['para.approve:承認:true:true', 'para.deny:却下:true:true', 'para.open:開く:true:false']],
		]);
		// どの承認かの ID が無い承認は、許可・拒否のボタンが無いカテゴリ。計画の確認は承認・却下のカテゴリ
		expect([
			notifyCategoryIdentifier('approval', 'toolu_1'), notifyCategoryIdentifier('approval'), notifyCategoryIdentifier('approval', ''),
			notifyCategoryIdentifier('approval', 'toolu_1', 'plan'), notifyCategoryIdentifier('approval', undefined, 'plan'), notifyCategoryIdentifier('approval', 'toolu_1', 'bogus'),
			notifyCategoryIdentifier('done'), notifyCategoryIdentifier(undefined), notifyCategoryIdentifier('bogus'),
		]).toEqual(['para.approval', 'para.approval.open', 'para.approval.open', 'para.approval.plan', 'para.approval.open', 'para.approval', 'para.done', undefined, undefined]);
		const requests = [{ kind: 'approve' as const }, { kind: 'deny' as const }, { kind: 'reply' as const, text: 'x' }];
		expect([...requests.map(request => isBackgroundNotificationAction(request)), ...requests.map(request => isBackgroundNotificationAction(request, false))])
			.toEqual([true, true, false, false, false, false]);
	});

	test('裏で送る締め切りは、ネイティブが実行時間を頼んだ時刻から数える（分からなければ今から）', () => {
		const budget = NOTIFICATION_ACTION_BACKGROUND_BUDGET_MS;
		expect([
			notificationActionBackgroundDeadline(10_000, undefined),
			notificationActionBackgroundDeadline(10_000, 4_000),
			// 未来の時刻は信用しない（時計のずれ）
			notificationActionBackgroundDeadline(10_000, 12_000),
		]).toEqual([10_000 + budget, 4_000 + budget, 10_000 + budget]);
	});

	test('裏で送った結果の文（送れた・もう答え済み・届かない）', () => {
		expect([
			notificationActionOutcomeText({ kind: 'approve' }, { kind: 'sent' }, false),
			notificationActionOutcomeText({ kind: 'deny' }, { kind: 'sent' }, true),
			notificationActionOutcomeText({ kind: 'approve' }, { kind: 'settled', message: 'この確認はもう終わっています' }, true),
			notificationActionOutcomeText({ kind: 'deny' }, { kind: 'failed', message: 'PC につながりませんでした' }, false),
		]).toEqual([
			{ title: '許可しました' },
			{ title: '却下しました' },
			{ title: 'この確認はもう答え済みです', body: 'この確認はもう終わっています' },
			{ title: '拒否を送れませんでした', body: 'PC につながりませんでした' },
		]);
	});

	test('預けた後に Face ID で解除され、その PC が見えていて、やり取りできるまで待つ。古い通知・待ちすぎは送らない', () => {
		const ctx = { now: 2000, locked: false, lastUnlockedAt: 1500, activePcId: 'pc-a', live: true };
		expect([
			notificationActionReadiness(approve, ctx),
			notificationActionReadiness(approve, { ...ctx, locked: true }),
			// 解除は預ける前（再認証の猶予の中）→ 解除し直しを頼む
			notificationActionReadiness(approve, { ...ctx, lastUnlockedAt: 900 }),
			notificationActionReadiness(approve, { ...ctx, lastUnlockedAt: undefined }),
			notificationActionReadiness(approve, { ...ctx, activePcId: 'pc-b' }),
			notificationActionReadiness(approve, { ...ctx, live: false }),
			notificationActionReadiness(approve, { ...ctx, now: 1000 + NOTIFICATION_ACTION_MAX_WAIT_MS + 1 }),
			notificationActionReadiness({ ...approve, at: 2000 - NOTIFICATION_ACTION_MAX_AGE_MS - 1 }, ctx),
		]).toEqual(['ready', 'wait', 'needs-unlock', 'needs-unlock', 'wait', 'wait', 'expired', 'expired']);
	});

	test('会話を受け取り直してから、通知が指していた承認にだけ答える', () => {
		const chat = { syncedAt: 5000, capabilities: { agentActions: true }, interaction: { kind: 'approval' as const, id: 'toolu_1', choices: [{ id: 'yes' }, { id: 'no' }] } };
		expect([
			planNotificationActionSend(approve, { ...chat, syncedAt: 100 }, 4000),
			planNotificationActionSend(approve, chat, 4000),
			planNotificationActionSend({ ...approve, request: { kind: 'deny' } }, chat, 4000),
			planNotificationActionSend(approve, { ...chat, interaction: { kind: 'approval', id: 'toolu_2' } }, 4000),
			planNotificationActionSend({ ...approve, interactionId: undefined }, chat, 4000),
			planNotificationActionSend(approve, { ...chat, interaction: undefined }, 4000),
			planNotificationActionSend(approve, { ...chat, interaction: { kind: 'approval', id: 'toolu_1', choices: [{ id: 'opt:1' }] } }, 4000),
		]).toEqual([
			{ kind: 'wait' },
			{ kind: 'approval', interactionId: 'toolu_1', choice: 'yes' },
			{ kind: 'approval', interactionId: 'toolu_1', choice: 'no' },
			{ kind: 'drop', message: '確認の対象が変わりました。画面で確かめてください。', settled: true },
			{ kind: 'drop', message: '確認の対象が変わりました。画面で確かめてください。' },
			{ kind: 'drop', message: 'この確認はもう終わっています', settled: true },
			{ kind: 'drop', message: 'この確認は画面の選択肢から答えてください' },
		]);
	});

	test('返信は待っている確認が無いときだけ送る', () => {
		const reply: PendingNotificationAction = { pcId: 'pc-a', terminalKey: 't1', request: { kind: 'reply', text: '続けて' }, at: 1000, queuedAt: 1000 };
		const chat = { syncedAt: 5000, capabilities: { agentActions: true } };
		expect([
			planNotificationActionSend(reply, chat, 4000),
			planNotificationActionSend(reply, { ...chat, interaction: { kind: 'question' as const, id: 'q1' } }, 4000),
			planNotificationActionSend(reply, { syncedAt: 5000, none: true }, 4000),
		]).toEqual([
			{ kind: 'reply', text: '続けて' },
			{ kind: 'drop', message: '質問や許可への回答が先に必要です' },
			{ kind: 'drop', message: 'エージェントが見つかりませんでした' },
		]);
	});
});
