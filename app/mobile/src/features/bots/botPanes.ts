// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Bot のペイン（State のターミナルのうち `botId` が付いたもの。`bots.page.v1` の PC で、PC の設定で Bot がオンの間だけ付く）を
 * 普通のターミナルの一覧から外す決まり。Bot のペインは PC ではどのスペースにも属さず、今のスペースに付いて回るので、外さないと
 * どのスペースのタブにも混ざる。Bot のペインは Bot のページ（会話）から開く。
 *
 * - 外すのは一覧（PC の画面・セッションのタブ・実行中の数と一覧・カードの数）。`terminalKey` で 1 件を引く所（セッションの画面が
 *   開くタブ、通知の開く先）は外さない（Bot のページから開いたペインが見つからなくなる）
 * - 要対応は数からも行からも消さない。押した先を Bot のページへ向ける（{@link botPageTargetOf}）
 *
 * ここは何も import しない（attentionCount.ts・navigationTargets.ts から読むため）。
 */

export interface BotPaneCandidate {
	readonly botId?: string;
}

/** Bot のペインか。 */
export function isBotPane(terminal: BotPaneCandidate): boolean {
	return terminal.botId !== undefined;
}

/**
 * 普通のターミナルの一覧に載せる行（Bot のペインを外す）。`keepKey` のターミナルは Bot のペインでも残す（今開いているタブ）。
 * 外すものが無ければ、渡された配列をそのまま返す（参照で再描画を止めている画面のため）。
 */
export function withoutBotPanes<T extends BotPaneCandidate & { readonly terminalKey: string }>(terminals: readonly T[], keepKey?: string): readonly T[] {
	if (!terminals.some(terminal => isBotPane(terminal) && terminal.terminalKey !== keepKey)) {
		return terminals;
	}
	return terminals.filter(terminal => !isBotPane(terminal) || terminal.terminalKey === keepKey);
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
