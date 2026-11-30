/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// para-browser MCP へ、Bot が自分の会話から一回きりのタイマーを頼む道具（bot_schedule_once）を足すプロバイダ。
//
// 守り:
// - Bot の会話のペインにだけ出す。見回りと定期実行のペイン（読むだけ）からは断る（タイマーからタイマーを増やさない）
// - どの Bot のタイマーかは引数で受けず、呼び出したペインの Bot にする。接続元がそのペインの中のプロセスのときだけ通す
// - 道具の段は「Web だけ」に固定する。Codex の Bot は「Web だけ」で動かせないので「読む＋Web」で無効のまま作り、利用者が
//   設定のタブで確かめて有効にする
// - 一時停止中の Bot は断る

import { IParadisMcpToolCallContext, IParadisMcpToolDefinition, IParadisMcpToolProvider, paradisMcpToolError as toolError, paradisMcpToolJson as toolJson } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { PARADIS_BOT_SCHEDULE_ONCE_INSTRUCTIONS, PARADIS_BOT_SCHEDULE_ONCE_TOOL, PARADIS_BOT_SCHEDULE_ONCE_TOOL_DEFINITION, paradisParseBotScheduleOnceArgs } from '../common/paradisBotTimer.js';
import { ParadisBotsService } from './paradisBotsService.js';

const BOTS_DISABLED_MESSAGE = 'Para Code bots are turned off in this Para Code (the setting paradis.bots.enabled), so the bot timer does nothing. Tell your owner in your reply.';
const NOT_A_BOT_MESSAGE = 'This terminal is not a Para Code bot, so bot_schedule_once does nothing here.';
const NOT_IN_CHAT_MESSAGE = 'This is a look-around or a scheduled task, which only reads. A timer can only be set from your conversation. Say in your report what you would schedule.';
const CALLER_UNVERIFIED_MESSAGE = 'Para Code could not confirm that this request comes from a process inside the bot\'s own terminal pane, so it does not set the timer. This happens inside tmux, screen, zellij, WSL or a container.';
const PAUSED_MESSAGE = 'Your owner paused this bot, so Para Code does not set timers for it. Tell your owner in your reply.';

/** タイマーを作る口（定期実行のサービスの `setBotTask` を、Bot 自身の印付きで呼ぶ）。 */
export type ParadisBotScheduleOnce = (botId: string, input: unknown) => Promise<{ readonly ok: boolean; readonly error?: string; readonly definition?: { readonly id: string; readonly name: string; readonly enabled: boolean } }>;

/** 時刻を、エージェントが読みやすいローカル時刻の形（`YYYY-MM-DDTHH:MM`）にする。 */
function localTime(time: number): string {
	const date = new Date(time);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export class ParadisBotTimerToolProvider implements IParadisMcpToolProvider {
	readonly cliGroup = 'ide';

	constructor(
		private readonly service: Pick<ParadisBotsService, 'ready' | 'botOfPane' | 'purposeOfPane' | 'isReadOnlyPane'>,
		private readonly enabled: () => boolean,
		private readonly scheduleOnce: ParadisBotScheduleOnce,
		private readonly now: () => number = Date.now,
	) { }

	/** Bot の会話のペイン（読むだけでないもの）にだけ出す。 */
	private shownTo(paneToken: string | undefined): boolean {
		return this.enabled() && paneToken !== undefined && paneToken.length > 0 && this.service.botOfPane(paneToken) !== undefined
			&& this.service.purposeOfPane(paneToken) === 'chat' && !this.service.isReadOnlyPane(paneToken);
	}

	listTools(paneToken?: string): readonly IParadisMcpToolDefinition[] {
		return this.shownTo(paneToken) ? [PARADIS_BOT_SCHEDULE_ONCE_TOOL_DEFINITION] : [];
	}

	instructions(paneToken?: string): string | undefined {
		return this.shownTo(paneToken) ? PARADIS_BOT_SCHEDULE_ONCE_INSTRUCTIONS : undefined;
	}

	async callTool(paneToken: string, name: string, args: unknown, _signal?: AbortSignal, context?: IParadisMcpToolCallContext): Promise<unknown | undefined> {
		if (name !== PARADIS_BOT_SCHEDULE_ONCE_TOOL) {
			return undefined;
		}
		if (!this.enabled()) {
			return toolError(BOTS_DISABLED_MESSAGE);
		}
		await this.service.ready;
		if (this.service.botOfPane(paneToken) === undefined) {
			return toolError(NOT_A_BOT_MESSAGE);
		}
		if (this.service.purposeOfPane(paneToken) !== 'chat' || this.service.isReadOnlyPane(paneToken)) {
			return toolError(NOT_IN_CHAT_MESSAGE);
		}
		if (!context || await context.classifyCaller() !== 'pane') {
			return toolError(CALLER_UNVERIFIED_MESSAGE);
		}
		// 接続元を確かめている間に Bot を消した・止めたかもしれないので引き直す
		const bot = this.service.botOfPane(paneToken);
		if (bot === undefined) {
			return toolError(NOT_A_BOT_MESSAGE);
		}
		if (bot.paused) {
			return toolError(PAUSED_MESSAGE);
		}
		const parsed = paradisParseBotScheduleOnceArgs(args, this.now());
		if (!parsed.ok) {
			return toolError(parsed.message);
		}
		// Codex の Bot は「Web だけ」で動かせないので、「読む＋Web」で無効のまま作る（利用者が確かめて有効にする）
		const tools = bot.agent === 'codex' ? 'readWeb' : 'web';
		const result = await this.scheduleOnce(bot.id, { name: parsed.value.name, schedule: '', once: { at: parsed.value.at }, prompt: parsed.value.request, tools, enabled: tools === 'web' });
		if (!result.ok || result.definition === undefined) {
			return toolError(result.error ?? 'Para Code could not set the timer.');
		}
		const now = this.now();
		const offset = -new Date(now).getTimezoneOffset();
		return toolJson({
			timer: result.definition.id,
			name: result.definition.name,
			at: localTime(parsed.value.at),
			// 会話のエージェントは今の時刻とタイムゾーンを知らないことがあるので、確かめられるように添える
			now: localTime(now),
			utc_offset: `${offset >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0')}:${String(Math.abs(offset) % 60).padStart(2, '0')}`,
			enabled: result.definition.enabled,
			note: result.definition.enabled
				? 'Set. Tell your owner when it will run; they can change or remove it in your settings tab.'
				: 'Created turned off because this bot\'s agent cannot run a web-only timer. Tell your owner to read it and turn it on in your settings tab.',
		});
	}
}
