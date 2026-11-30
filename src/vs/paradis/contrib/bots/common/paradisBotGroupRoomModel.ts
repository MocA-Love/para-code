/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// グループの部屋（paradisBotGroupEditor.ts）の、DOM を持たない決まり。記録の 1 行の文、送った結果の文、名指しの
// 断りの文をここに集め、単体テストで値を確かめる。

import { localize } from '../../../../nls.js';
import { IParadisBotGroup, IParadisBotGroupRecord, PARADIS_BOT_GROUP_LIMITS, ParadisBotGroupMentionResult, paradisSanitizeBotGroupName } from './paradisBotGroups.js';

/** 記録の 1 行の頭（誰が誰に）。本文は別の要素に出す。 */
export function paradisBotGroupRecordHead(record: Pick<IParadisBotGroupRecord, 'kind' | 'from' | 'to'>, nameOf: (botId: string) => string): string {
	const to = record.to.map(nameOf).join('・');
	switch (record.kind) {
		case 'sent': return localize('paradis.botGroups.record.sent', "あなた → {0}", to);
		case 'asked': return localize('paradis.botGroups.record.asked', "{0}が{1}に聞きました", nameOf(record.from), to);
		case 'told': return localize('paradis.botGroups.record.told', "{0}が{1}に伝えました", nameOf(record.from), to);
	}
}

/**
 * 記録の 1 行に添える印。Bot 同士の伝言（`asked`・`told`）は受け箱の未読・既読（「まだ読まれていない」「読まれた」）。
 * 読まれる前に宛先が外れた・消えた伝言は「読まれなかった」。あなたの `sent` には付けない。
 */
export function paradisBotGroupRecordMark(record: Pick<IParadisBotGroupRecord, 'kind' | 'readAt' | 'droppedAt' | 'item'>): string | undefined {
	if (record.kind === 'sent') {
		return undefined;
	}
	// 受け箱に入れず、宛先の項目に記録した（読まれたかは数えない）
	if (record.item !== undefined) {
		return localize('paradis.botGroups.record.item', "項目 #{0} に記録（起こさない）", record.item);
	}
	if (record.droppedAt !== undefined) {
		return localize('paradis.botGroups.record.dropped', "宛先が外れた（消えた）ので読まれなかった");
	}
	return record.readAt !== undefined
		? localize('paradis.botGroups.record.read', "読まれた")
		: localize('paradis.botGroups.record.unread', "まだ読まれていない");
}

/**
 * 起こす伝言の印。`woke` は起こした（あなたの `sent` では、眠っていた Bot を起こして届けた）、`held` は送り手が起こすのを
 * 選んだが、宛先が作業中・操作が要る・上限などで起こさず受け箱に入れただけ。起こすのを選ばなかった伝言には付けない。
 */
export function paradisBotGroupRecordWakeMark(record: Pick<IParadisBotGroupRecord, 'wake'>): string | undefined {
	switch (record.wake) {
		case 'woke': return localize('paradis.botGroups.record.woke', "起こした");
		case 'held': return localize('paradis.botGroups.record.held', "起こさず受け箱へ");
		default: return undefined;
	}
}

/** 名指しを読めなかったときの文。読めたら undefined。 */
export function paradisBotGroupMentionProblem(result: ParadisBotGroupMentionResult): string | undefined {
	if (result.ok) {
		return undefined;
	}
	switch (result.problem) {
		case 'empty': return localize('paradis.botGroups.mention.empty', "送る文を入れてください");
		case 'no_target': return localize('paradis.botGroups.mention.noTarget', "「@名前」か「@全員」で送り先を選んでください（このグループは名指しのときだけ返事をします）");
		case 'unknown_name': return localize('paradis.botGroups.mention.unknown', "「@{0}」はこのグループにいません", result.name);
	}
}

/** 送った結果の文。`failed` は届かなかった Bot の名前と理由。 */
export function paradisBotGroupSendSummary(sent: readonly string[], failed: readonly { readonly name: string; readonly reason: string }[]): string {
	const failures = failed.map(failure => localize('paradis.botGroups.send.failedOne', "{0}（{1}）", failure.name, failure.reason)).join('、');
	if (failed.length === 0) {
		return localize('paradis.botGroups.send.done', "{0} に送りました", sent.join('・'));
	}
	if (sent.length === 0) {
		return localize('paradis.botGroups.send.none', "送れませんでした: {0}", failures);
	}
	return localize('paradis.botGroups.send.partial', "{0} に送りました。送れなかった Bot: {1}", sent.join('・'), failures);
}

/** グループの名前とメンバーの数を検める。通れば undefined、通らなければ下の帯に出す文。同じ名前のグループは断る。 */
export function paradisBotGroupDialogProblem(name: string, memberCount: number, groups: readonly Pick<IParadisBotGroup, 'id' | 'name'>[], exceptId?: string): string | undefined {
	const sanitized = paradisSanitizeBotGroupName(name);
	if (name.trim().length === 0) {
		return localize('paradis.botGroups.dialog.nameEmpty', "名前を入れてください");
	}
	if (sanitized === undefined) {
		return localize('paradis.botGroups.dialog.nameInvalid', "名前は {0} 字までで、改行は入れられません", PARADIS_BOT_GROUP_LIMITS.name);
	}
	const key = sanitized.normalize('NFKC').toLowerCase();
	if (groups.some(group => group.id !== exceptId && group.name.normalize('NFKC').toLowerCase() === key)) {
		return localize('paradis.botGroups.dialog.nameDuplicate', "同じ名前のグループがあります");
	}
	if (memberCount < 2 || memberCount > PARADIS_BOT_GROUP_LIMITS.members) {
		return localize('paradis.botGroups.dialog.memberCount', "Bot は 2〜{0} 人選んでください", PARADIS_BOT_GROUP_LIMITS.members);
	}
	return undefined;
}
