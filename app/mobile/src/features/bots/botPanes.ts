// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Bot のペイン（State のターミナルのうち `botId` が付いたもの。`bots.page.v1` の PC で、PC の設定で Bot がオンの間だけ付く）を
 * 普通のターミナルの一覧から外す決まり。Bot のペインは PC ではどのスペースにも属さず、今のスペースに付いて回るので、外さないと
 * どのスペースのタブにも混ざる。Bot のペインは Bot のページ（会話）から開く。
 *
 * - 外すのは一覧（PC の画面・セッションのタブ・実行中の数と一覧・カードの数・ウィジェット・Live Activity）。`terminalKey` で
 *   1 件を引く所（セッションの画面が開くタブ、通知の開く先）は外さない（Bot のページから開いたペインが見つからなくなる）
 * - 要対応（許可・質問）の Bot のペインは、数からも行からも消さない（{@link isHiddenBotPane}）。押した先を Bot のページへ
 *   向ける（{@link botPageTargetOf}）。セッションのタブの列だけは要対応でも出さない（タブを押すとセッションで開くため）
 *
 * attentionCount.ts から読むので、attentionCount.ts は import しない。
 */

import { isAgentWaiting } from '../../store.js';

export interface BotPaneCandidate {
	readonly botId?: string;
	readonly agent?: boolean;
	readonly agentStatus?: string;
}

/** Bot のペインか。 */
export function isBotPane(terminal: BotPaneCandidate): boolean {
	return terminal.botId !== undefined;
}

/** 一覧・数から隠す Bot のペインか（要対応のものは隠さない）。 */
export function isHiddenBotPane(terminal: BotPaneCandidate): boolean {
	return isBotPane(terminal) && !(terminal.agent === true && isAgentWaiting(terminal.agentStatus));
}

/**
 * 普通のターミナルの一覧に載せる行。要対応でない Bot のペインを外す（`attention: false` なら要対応の Bot のペインも外す。
 * セッションのタブの列）。`keepKey` のターミナルは Bot のペインでも残す（今開いているタブ）。外すものが無ければ、渡された
 * 配列をそのまま返す（参照で再描画を止めている画面のため）。
 */
export function withoutBotPanes<T extends BotPaneCandidate & { readonly terminalKey: string }>(terminals: readonly T[], keepKey?: string, options: { readonly attention?: boolean } = {}): readonly T[] {
	const hidden = (terminal: T) => terminal.terminalKey !== keepKey && (options.attention === false ? isBotPane(terminal) : isHiddenBotPane(terminal));
	if (!terminals.some(hidden)) {
		return terminals;
	}
	return terminals.filter(terminal => !hidden(terminal));
}

/** 要対応の行・通知を押したときに開く Bot のページ。 */
export interface BotPageTarget {
	readonly botId: string;
}

/**
 * 要対応の行・通知が Bot のペインなら、代わりに開く Bot のページ。Bot のページの会話タブで許可・質問に答えられる PC
 * （`bots.chat.cards.v1`）で、その Bot が一覧に載っているときだけ。それ以外は undefined（今までどおりセッションを開く。
 * 許可はセッションの画面でしか答えられないため）。
 */
export function botPageTargetOf(terminal: BotPaneCandidate | undefined, bots: readonly { readonly id: string }[] | undefined, chatCards: boolean): BotPageTarget | undefined {
	const botId = terminal?.botId;
	if (botId === undefined || !chatCards || bots?.some(bot => bot.id === botId) !== true) {
		return undefined;
	}
	return { botId };
}
