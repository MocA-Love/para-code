// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { PcCapability, pcHasCapability } from '../../pcCompat.js';
import { routes, type RouteHref } from '../../routes.js';
import { botPageTargetOf, type BotPaneCandidate } from './botPanes.js';

/**
 * 要対応の行・通知が Bot のペインを指しているとき、代わりに開く Bot のページ（会話のタブ）。Bot のペインは普通のターミナルの
 * 一覧に出さないので、セッションの画面ではなく Bot のページで答えてもらう。会話のタブで許可・質問に答えられない PC
 * （`bots.chat.cards.v1` を広告しない）や、Bot が一覧に無いときは undefined（呼ぶ側は今までどおりセッションを開く）。
 *
 * `workspace` はその PC の State（いま見ている PC のものだけがストアにある）。
 */
export function botPageHrefOf(
	workspace: { readonly capabilities?: readonly string[]; readonly bots?: readonly { readonly id: string }[] } | undefined,
	pcId: string,
	terminal: BotPaneCandidate | undefined,
): RouteHref | undefined {
	const target = botPageTargetOf(terminal, workspace?.bots, pcHasCapability(workspace, PcCapability.BotsChatCards));
	return target !== undefined ? routes.bot(pcId, target.botId, 'chat') : undefined;
}
