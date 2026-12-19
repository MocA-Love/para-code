/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 見張りがなったときに出す文（OS の通知の題と本文、読み上げ、スマホの通知で同じ文を使う）。

import { localize } from '../../../../nls.js';
import { IParadisWatchFired } from './paradisWatches.js';

export interface IParadisWatchMessage {
	/** 通知の題。 */
	readonly title: string;
	/** 通知の本文で、読み上げる文。 */
	readonly body: string;
}

/** 見張りがなった・期限が切れたことを知らせる文。 */
export function paradisWatchMessage(fired: IParadisWatchFired): IParadisWatchMessage {
	const watch = fired.watch;
	const note = watch.note ? ` ${watch.note}` : '';
	if (watch.trigger.kind === 'time') {
		const title = localize('paradis.watches.titleTime', "時間になりました");
		return { title, body: watch.label ? localize('paradis.watches.bodyTimeLabel', "{0}の時間です。{1}", watch.label, note.trim()).trim() : (note.trim() || title) };
	}
	const who = watch.label || localize('paradis.watches.someAgent', "見張っていたエージェント");
	if (fired.outcome === 'expired') {
		return { title: localize('paradis.watches.titleExpired', "見張りを終えました"), body: localize('paradis.watches.bodyExpired', "{0}は期限までに変わらなかったので、見張りを終えました。", who) };
	}
	const title = localize('paradis.watches.titleAgent', "見張っていたエージェント");
	let body: string;
	switch (fired.agentEnd) {
		case 'finished':
			body = fired.alreadyMet ? localize('paradis.watches.alreadyFinished', "{0}はもう終わっています。", who) : localize('paradis.watches.finished', "{0}が終わりました。", who);
			break;
		case 'permission':
			body = fired.alreadyMet ? localize('paradis.watches.alreadyPermission', "{0}はもう承認を待っています。", who) : localize('paradis.watches.permission', "{0}が承認を待っています。", who);
			break;
		case 'question':
			body = fired.alreadyMet ? localize('paradis.watches.alreadyQuestion', "{0}はもう質問の答えを待っています。", who) : localize('paradis.watches.question', "{0}が質問の答えを待っています。", who);
			break;
		default:
			body = fired.alreadyMet ? localize('paradis.watches.alreadyStopped', "{0}は動いていません（終わったか、ペインが閉じています）。", who) : localize('paradis.watches.stopped', "{0}が止まりました。", who);
			break;
	}
	return { title, body: `${body}${note}` };
}
