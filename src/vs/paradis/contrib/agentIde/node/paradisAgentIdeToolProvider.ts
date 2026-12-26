/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// para-browser MCP サーバーへ「IDE 操作ツール」（O1）と「ガイドを読む」ツール（O4）を足すプロバイダ。
// shared process で動く。スペースやターミナルの実体はウィンドウ側にあるので、ここでは
//  - 設定で送信・作成・削除が許されているかの門番
//  - 操作系のツールで、接続元のプロセスが本当にそのペインの中にあるかの確かめ（トークンのなりすまし防止）
//  - 送る直前と Enter の直前の「作業中・許可待ち・質問中ではないか」の確かめ（hook から分かる最新の状態で行う）
//  - 待機（1 秒ごとにウィンドウへ画面と状態を聞く。上限と同時数の制限つき）
//  - エージェントへ返す文面の組み立て（ペイントークンは絶対に載せない）
// を受け持ち、範囲（同じスペースか・自分が作ったものか）の判断はウィンドウ側が行う。

import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IParadisMcpBuiltinWriter, IParadisMcpBuiltinWriteRoute, IParadisMcpBuiltinWriteTarget, IParadisMcpToolCallContext, IParadisMcpToolDefinition, IParadisMcpToolProvider, paradisMcpToolError as toolError } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import {
	IParadisAgentIdeInternal,
	PARADIS_AGENT_IDE_ACTIONS_DISABLED_MESSAGE,
	PARADIS_AGENT_IDE_CHANNEL,
	PARADIS_AGENT_IDE_LAUNCH_GRACE_MS,
	PARADIS_AGENT_IDE_MAX_WAITS_PER_PANE,
	PARADIS_AGENT_IDE_MAX_WAITS_TOTAL,
	PARADIS_AGENT_IDE_METHOD,
	PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE,
	PARADIS_AGENT_IDE_START_GRACE_MS,
	PARADIS_AGENT_IDE_TOOLS,
	PARADIS_AGENT_IDE_TOOL_NAMES,
	ParadisAgentIdeActionScope,
	ParadisAgentIdeRequest,
	ParadisAgentIdeResult,
	ParadisAgentIdeTerminalStatus,
	ParadisAgentIdeWaitCondition,
	ParadisAgentStopWatcher,
	paradisAgentIdeChoiceMenuOf,
	paradisAgentIdeNeedsHuman,
	paradisAgentIdeScreenShowsPrompt,
	paradisAgentIdeStatusLabel,
	paradisParseAgentIdeCall,
} from '../common/paradisAgentIde.js';
import { PARADIS_AGENT_IDE_SERVER_INSTRUCTIONS, paradisAgentIdeGuide } from '../common/paradisAgentIdeGuide.js';
import { IParadisAgentChoiceMenu, paradisAgentChoiceMenuMessage } from '../common/paradisAgentChoiceMenu.js';
import { PARADIS_AGENT_TRUST_DIALOG_MESSAGE, paradisAgentStartupScreenState } from '../common/paradisAgentStartupScreen.js';

/** 設定の読み手（shared process の IConfigurationService を包む。テストでは差し替える）。 */
export interface IParadisAgentIdeSettings {
	actionsEnabled(): boolean;
	actionScope(): ParadisAgentIdeActionScope;
	readOtherSpaces(): boolean;
	shellCommands(): boolean;
}

/** 時間の扱い（テストで差し替える）。 */
export interface IParadisAgentIdeClock {
	now(): number;
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

const REAL_CLOCK: IParadisAgentIdeClock = {
	now: () => Date.now(),
	sleep: (ms, signal) => new Promise<void>(resolve => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	}),
};

/** 待機でウィンドウへ聞きに行く間隔。 */
const WAIT_POLL_MS = 1_000;
/** 待機の結果に添える画面の行数。 */
const WAIT_RESULT_TAIL_LINES = 20;
/** 貼り付けから Enter までの間（TUI が貼り付けを確定させる時間。モバイルからの送信と同じ）。 */
const PASTE_SETTLE_MS = 250;
/**
 * ターンが終わったと見えてから、もう一度画面を見るまでの間。Codex の Plan メニューは Stop hook の後に
 * 描かれるので、終わったとすぐに返すと、メニューが出る前の画面で「止まった」と答えてしまう。
 */
const STOP_SETTLE_MS = 400;

/** worktree の作成（命名・git worktree add・setup スクリプト）を待つ上限。 */
const CREATE_SPACE_TIMEOUT_MS = 150_000;
/** ターミナルを開いてシェルが立ち上がるのを待つ上限。 */
const OPEN_TERMINAL_TIMEOUT_MS = 30_000;
/** 確認なしのスペースの削除（ターミナルを閉じる・git worktree remove・ブランチの削除）を待つ上限。 */
const REMOVE_SPACE_TIMEOUT_MS = 180_000;

const NEEDS_HUMAN_MESSAGE = 'That terminal is waiting for the user to answer a permission request or a question, so Para Code does not send anything to it. Tell the user which terminal is waiting (its id and title from list_terminals) and let them answer.';
const WORKING_MESSAGE = 'The agent in that terminal is working right now, so Para Code does not press Enter there (a permission prompt could appear at any moment and Enter would answer it). Wait with wait_for_terminal until="agent_stopped" and send again.';
const NO_HOOKS_MESSAGE = 'Para Code cannot see the status of the agent in that terminal (its hooks have never reported), so it cannot tell whether a permission prompt is on screen and does not press Enter there. Ask the user to turn on the agent hooks in Para Code settings, or to send it themselves.';
const CALLER_UNVERIFIED_MESSAGE = 'Para Code could not confirm that this request comes from a process inside your own terminal pane, so it refuses actions. This always happens for agents connected over SSH; reading tools still work there.';
const READ_CALLER_UNVERIFIED_MESSAGE = 'Para Code could not confirm that this request comes from a process inside a Para Code terminal pane, so it refuses the request. Start this agent CLI from a terminal inside Para Code.';
const REMOTE_TARGET_ENTER_MESSAGE = 'That terminal runs on an SSH host, where Para Code cannot tell a genuine status report from a forged one, so it does not press Enter there. Type the text without Enter and ask the user to submit it.';
const UNVERIFIABLE_RELEASE_MESSAGE = 'That agent answered a permission request or a question, and Para Code cannot confirm from the agent itself that it moved on (for example it runs inside tmux, WSL or a container), so it leaves pressing Enter there to the user. Ask the user to send it.';
const UNCONFIRMED_RELEASE_INPUT_MESSAGE = 'That agent answered a permission request or a question, and Para Code has not confirmed from the agent itself that it moved on. Its screen still shows a prompt (or cannot be read), so Para Code does not send keys or text there: they could answer that prompt. Ask the user to do it.';
const UNCONFIRMED_RELEASE_MESSAGE = 'That agent was waiting for a permission or question answer, and Para Code has not yet confirmed from the agent itself that it moved on, so it does not press Enter there yet. Wait with wait_for_terminal and try again.';
const SCREEN_UNREADABLE_MESSAGE = 'Para Code cannot read that terminal\'s screen right now (it may not have been drawn yet), so it cannot check for a confirmation prompt and does not press Enter. Retry in a moment.';
const PROMPT_ON_SCREEN_MESSAGE = 'That terminal shows a confirmation prompt on screen (for example a permission question), so Para Code does not press Enter there. Tell the user instead.';
const TOO_MANY_WAITS_MESSAGE = 'Too many wait_for_terminal calls are running at once. Wait for the current ones to return before starting another.';

/**
 * ほかの機能が、呼び出し元のペインごとに IDE の操作（送る・起動する・作る・閉じるなど）を断る口。理由の文を返すと断る。
 * Bot の機能が、Bot のペインから Bot でないペインを起こす・動かすのを断るのに使う（そのペインからは Bot を変える道具を呼べるため）。
 * 後で別のペインを起こす道具（定期実行の create_scheduled_run）も、{@link paradisAgentIdeActionRefusalFor} で同じ口に聞く。
 */
export type ParadisAgentIdeActionRefusal = (paneToken: string, toolName: string) => Promise<string | undefined>;

const actionRefusals = new Set<ParadisAgentIdeActionRefusal>();

/** {@link ParadisAgentIdeActionRefusal} を登録する。 */
export function paradisRegisterAgentIdeActionRefusal(refusal: ParadisAgentIdeActionRefusal): IDisposable {
	actionRefusals.add(refusal);
	return toDisposable(() => actionRefusals.delete(refusal));
}

/** 登録された口に順に聞き、最初に返った断る理由（無ければ undefined）。 */
export async function paradisAgentIdeActionRefusalFor(paneToken: string, toolName: string): Promise<string | undefined> {
	for (const refusal of [...actionRefusals]) {
		const reason = await refusal(paneToken, toolName);
		if (reason !== undefined) {
			return reason;
		}
	}
	return undefined;
}

function toolText(value: string | object): unknown {
	return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

function tailOf(screen: string | undefined, lines: number): string {
	if (!screen) {
		return '';
	}
	const all = screen.split('\n');
	return all.slice(Math.max(0, all.length - lines)).join('\n');
}

/** 送り先の状態を確かめるのに使う、shared process の hook の状態。 */
type IParadisAgentIdeHookState = Pick<IParadisMcpToolCallContext, 'getPaneAgentStatus' | 'getUnconfirmedRelease' | 'hasAgentHookHistory'>;

/** ターミナルへ書く経路（ペインのエージェントか、組み込みの呼び元か）。 */
interface IParadisAgentIdeWriteRoute {
	/** 窓の IDE のチャネルを 1 回呼ぶ。 */
	call(request: ParadisAgentIdeRequest, toolName: string): Promise<ParadisAgentIdeResult>;
	readonly hooks: IParadisAgentIdeHookState;
	/** 素のシェルへ Enter を送ってよいか（設定 `allowShellCommands`）。 */
	shellCommands(): boolean;
	/** 送ってよい相手と分かった後、最初に書く前に 1 回だけ呼ぶ。断る理由を返す。 */
	confirm?(target: IParadisMcpBuiltinWriteTarget): Promise<string | undefined>;
}

export class ParadisAgentIdeToolProvider implements IParadisMcpToolProvider, IParadisMcpBuiltinWriter {
	readonly cliGroup = 'ide';

	private readonly _waitsByPane = new Map<string, number>();
	private _waitsTotal = 0;

	constructor(
		private readonly settings: IParadisAgentIdeSettings,
		private readonly logService: ILogService | undefined,
		private readonly clock: IParadisAgentIdeClock = REAL_CLOCK,
	) { }

	listTools(): readonly IParadisMcpToolDefinition[] {
		return PARADIS_AGENT_IDE_TOOLS;
	}

	instructions(): string {
		return PARADIS_AGENT_IDE_SERVER_INSTRUCTIONS;
	}

	async callTool(paneToken: string, name: string, args: unknown, signal?: AbortSignal, context?: IParadisMcpToolCallContext): Promise<unknown | undefined> {
		if (!PARADIS_AGENT_IDE_TOOL_NAMES.has(name)) {
			return undefined;
		}
		const parsed = paradisParseAgentIdeCall(name, args, { fromSubagent: context?.fromSubagent === true });
		switch (parsed.kind) {
			case 'error':
				return toolError(parsed.error);
			case 'guide':
				return toolText(paradisAgentIdeGuide({
					actionsEnabled: this.settings.actionsEnabled(),
					actionScope: this.settings.actionScope(),
					readOtherSpaces: this.settings.readOtherSpaces(),
					shellCommands: this.settings.shellCommands(),
				}));
		}
		if (!context) {
			return toolError('This Para Code build cannot route IDE tools to its window. Update Para Code.');
		}
		const action = parsed.kind === 'input' || (parsed.kind === 'window' && parsed.action);
		if (action && !this.settings.actionsEnabled()) {
			return toolError(PARADIS_AGENT_IDE_ACTIONS_DISABLED_MESSAGE);
		}
		// トークンだけでは本人と言えないので、読み取りも含めて接続元のプロセスを確かめる。
		// 操作はそのペインの中のプロセスだけ、読み取りは SSH の戻り経路（どのペインかは確かめられない）も許す
		const caller = await context.classifyCaller();
		if (caller === 'unverified' || (action && caller !== 'pane')) {
			return toolError(action ? CALLER_UNVERIFIED_MESSAGE : READ_CALLER_UNVERIFIED_MESSAGE);
		}
		if (action) {
			const reason = await paradisAgentIdeActionRefusalFor(paneToken, name);
			if (reason !== undefined) {
				return toolError(reason);
			}
		}
		if (parsed.kind === 'wait') {
			// 待機の枠は、接続元を確かめた後で数える（偽のトークンで枠を埋められないように）
			return this._withWaitSlot(paneToken, () => this._wait(paneToken, parsed.terminal, parsed.until, parsed.text, parsed.timeoutSeconds, context, signal));
		}
		if (parsed.kind === 'input') {
			return this._sendInput(this._paneRoute(paneToken, context, signal), parsed.terminal, parsed.text, parsed.pressEnter, signal);
		}
		const request = parsed.request;
		if (request.op === 'sendKey') {
			const refusal = await this._checkTarget(this._paneRoute(paneToken, context, signal), request.terminal, request.key === 'enter', name);
			if (refusal !== undefined) {
				return toolError(refusal);
			}
		}
		const result = await this._callWindow(paneToken, request, name, context, signal);
		if (!result.ok) {
			return toolError(result.error);
		}
		if (request.op === 'getProcessSnapshot') {
			// Markdown はそのまま本文で返す（JSON の文字列に包むと改行が \n になって読みにくい）
			const markdown = (result.data as { markdown?: unknown }).markdown;
			return toolText(typeof markdown === 'string' ? markdown : result.data);
		}
		if (request.op === 'listSpaces' || request.op === 'listTerminals') {
			// 設定がオンでも、このペインの中から来たと確かめられない接続（SSH の戻り経路）では操作できない
			const actionsAvailable = this.settings.actionsEnabled() && caller === 'pane';
			const data = result.data as { terminals?: readonly object[] };
			return toolText({
				actions_enabled: actionsAvailable,
				...(this.settings.actionsEnabled() && !actionsAvailable ? { actions_note: 'Actions are allowed in Para Code settings, but not over this connection (for example an agent on an SSH host). Only reading works here.' } : {}),
				action_scope: this.settings.actionScope(),
				read_other_spaces: this.settings.readOtherSpaces(),
				shell_commands: this.settings.shellCommands(),
				...result.data,
				...(Array.isArray(data.terminals) && !actionsAvailable ? { terminals: data.terminals.map(terminal => ({ ...terminal, can_send: false })) } : {}),
			});
		}
		return toolText(result.data);
	}

	/**
	 * 組み込みの呼び元（声など）の send_terminal_input・send_terminal_key。ペインのエージェントと同じ確かめ
	 * （信頼の確認・選択画面・許可待ち・hook の履歴・画面の確認・貼った後の確かめ直し）を通し、窓へは呼び元の経路で送る。
	 * 段（素のシェルへの Enter かどうか）は送り先を引いた後に `route.confirm` で決める。
	 */
	async callBuiltinWrite(name: string, args: unknown, route: IParadisMcpBuiltinWriteRoute, signal?: AbortSignal): Promise<unknown> {
		const parsed = paradisParseAgentIdeCall(name, args);
		if (parsed.kind === 'error') {
			return toolError(parsed.error);
		}
		if (!this.settings.actionsEnabled()) {
			return toolError(PARADIS_AGENT_IDE_ACTIONS_DISABLED_MESSAGE);
		}
		let typed = false;
		const writeRoute: IParadisAgentIdeWriteRoute = {
			call: async request => {
				// 呼び元が取り消したら（声の窓を閉じたなど）、窓へはもう送らない。貼った後なら、文字が行に残っていると伝える
				if (signal?.aborted) {
					return { ok: false, error: typed ? 'The request was cancelled because the voice window was closed. The text already typed is still on the terminal\'s input line.' : 'The request was cancelled because the voice window was closed.' };
				}
				const result = await route.callWindow(request);
				// 窓が貼ったと答えたときだけ「文字が行に残る」と数える（断られた貼り付けは残らない）
				if (request.op === 'sendInput' && result && typeof result === 'object' && (result as { ok?: unknown }).ok === true) {
					typed = true;
				}
				return result && typeof result === 'object' && typeof (result as { ok?: unknown }).ok === 'boolean'
					? result as ParadisAgentIdeResult
					: { ok: false, error: `Para Code returned an unexpected response for ${name}.` };
			},
			hooks: route.hooks,
			shellCommands: () => this.settings.shellCommands(),
			confirm: target => route.confirm(target),
		};
		if (parsed.kind === 'input') {
			return this._sendInput(writeRoute, parsed.terminal, parsed.text, parsed.pressEnter, signal);
		}
		if (parsed.kind !== 'window' || parsed.request.op !== 'sendKey') {
			return toolError(`${name} cannot be used here.`);
		}
		const request = parsed.request;
		const refusal = await this._checkTarget(writeRoute, request.terminal, request.key === 'enter', name, undefined, { text: '', key: request.key });
		if (refusal !== undefined) {
			return toolError(refusal);
		}
		const result = await writeRoute.call(request, name);
		return result.ok ? toolText(result.data) : toolError(result.error);
	}

	/**
	 * 送ってよい相手かを、ウィンドウの範囲判定と hook の最新の状態で確かめる。断る理由を返す。
	 * @param wantsEnter Enter を送るか（コマンドの実行・プロンプトの送信になる）
	 * @param typedText 直前に貼った本文。画面の確認ではその部分を除いて探す（本文に確認の文言が入っていても止めない）
	 * @param confirm 送ってよい相手なら、経路の確かめ（`route.confirm`）に回す。`text` はこの要求で貼る本文
	 */
	private async _checkTarget(route: IParadisAgentIdeWriteRoute, terminal: string, wantsEnter: boolean, toolName: string, typedText?: string, confirm?: { readonly text: string; readonly key?: string }): Promise<string | undefined> {
		const target = await route.call({ op: 'resolveWriteTarget', terminal }, toolName);
		if (!target.ok) {
			return target.error;
		}
		const refusal = this._targetRefusal(target.internal, wantsEnter, route.hooks, typedText, route.shellCommands());
		if (refusal !== undefined || !confirm || !route.confirm) {
			return refusal;
		}
		// 送ってよい相手と分かってから、呼び元の確かめ方を決める（段は送り先がエージェントかシェルかで変わる）
		return route.confirm({
			agent: target.internal?.agent === true,
			pressesEnter: wantsEnter,
			text: confirm.text,
			...(confirm.key !== undefined ? { key: confirm.key } : {}),
			working: this._statusOf(target.internal, route.hooks) === 'working',
			...(target.internal?.paneToken !== undefined && route.hooks.getPaneAgentStatus(target.internal.paneToken) !== undefined ? { statusChangedAt: route.hooks.getPaneAgentStatus(target.internal.paneToken)!.changedAt } : {}),
			...(target.internal?.paneToken !== undefined ? { paneToken: target.internal.paneToken } : {}),
		});
	}

	/** 送り先の状態から、送ってはいけない理由を返す（hook の状態は shared process のものを優先）。 */
	private _targetRefusal(internal: IParadisAgentIdeInternal | undefined, wantsEnter: boolean, context: IParadisAgentIdeHookState, typedText: string | undefined, shellCommands: boolean): string | undefined {
		// 起動直後の信頼の確認には、貼り付けも Enter も送らない（数字は選択肢を選び、Enter は既定の答えを選ぶ）
		if (this._showsTrustDialog(internal, context)) {
			return PARADIS_AGENT_TRUST_DIALOG_MESSAGE;
		}
		// Codex の選択画面（Plan メニュー・更新の案内など）では、Enter も数字も矢印も選択肢を選ぶ
		const menu = this._choiceMenuOf(internal, context);
		if (menu !== undefined) {
			return paradisAgentChoiceMenuMessage(menu);
		}
		const status = this._statusOf(internal, context);
		if (paradisAgentIdeNeedsHuman(status)) {
			return NEEDS_HUMAN_MESSAGE;
		}
		const token = internal?.paneToken;
		// transcript や確かめられない hook で許可待ちが解かれ、まだ確かめた hook が来ていない（偽装できる）
		// 状態の項目（既読や idle で消える）ではなく、印そのものを引く
		const unconfirmedRelease = token !== undefined ? context.getUnconfirmedRelease(token) : undefined;
		// 確かめないまま解けたペインは、まだ許可の確認が出ているかもしれない。Enter でなくても（数字・矢印・
		// Esc・Ctrl+C・貼り付け）確認に答えてしまうので、画面に確認が出ている・画面を読めないときは送らない。
		// 印は tmux・WSL のペインでは端末を閉じるまで残るので、確認の出ていない画面への入力までは止めない
		// （Enter は下のより厳しい規則のまま）
		if (unconfirmedRelease !== undefined && !wantsEnter) {
			const screen = internal?.screen;
			if (screen === undefined || paradisAgentIdeScreenShowsPrompt(screen, typedText)) {
				return UNCONFIRMED_RELEASE_INPUT_MESSAGE;
			}
		}
		if (!wantsEnter) {
			return undefined;
		}
		// SSH など接続先のターミナルの状態の報告は、戻り経路を通れる誰からでも届きうる（偽の hook で許可待ちを
		// 解けてしまう）ので、そこへの Enter は利用者に任せる
		if (internal?.remote === true) {
			return REMOTE_TARGET_ENTER_MESSAGE;
		}
		if (unconfirmedRelease === 'unverifiable') {
			return UNVERIFIABLE_RELEASE_MESSAGE;
		}
		if (unconfirmedRelease === 'pending') {
			return UNCONFIRMED_RELEASE_MESSAGE;
		}
		// 状態が正しくても、画面に確認の選択肢が出ていたら Enter を送らない（hook の遅れや偽装への備え）。
		// 素のシェルでも同じ。画面を読めないときは確かめようがないので送らない
		const screen = internal?.screen;
		if (screen === undefined) {
			return SCREEN_UNREADABLE_MESSAGE;
		}
		if (paradisAgentIdeScreenShowsPrompt(screen, typedText)) {
			return PROMPT_ON_SCREEN_MESSAGE;
		}
		if (internal?.agent !== true) {
			return shellCommands ? undefined : PARADIS_AGENT_IDE_SHELL_DISABLED_MESSAGE;
		}
		if (status === 'working') {
			return WORKING_MESSAGE;
		}
		// hook が一度も届いていない相手は、許可待ちかどうかを確かめられない（安全側に倒す）
		if (token === undefined || !context.hasAgentHookHistory(token)) {
			return NO_HOOKS_MESSAGE;
		}
		return undefined;
	}

	/**
	 * 本文を貼り付け、必要なら Enter を送る。貼り付けと Enter を別の呼び出しに分け、その間に hook の
	 * 状態を確かめ直す（貼り付けている間に許可ダイアログが出たら、Enter でそれを承認してしまうため）。
	 */
	private async _sendInput(route: IParadisAgentIdeWriteRoute, terminal: string, text: string, pressEnter: boolean, signal: AbortSignal | undefined): Promise<unknown> {
		const toolName = 'send_terminal_input';
		const before = await this._checkTarget(route, terminal, pressEnter, toolName, undefined, { text });
		if (before !== undefined) {
			return toolError(before);
		}
		if (text.length > 0) {
			// 続けて Enter を押すかを窓へ伝える（窓でも、エージェントへ文だけを残す貼り付けを断る）
			const pasted = await route.call({ op: 'sendInput', terminal, text, ...(pressEnter ? { pressEnter: true } : {}) }, toolName);
			if (!pasted.ok) {
				return toolError(pasted.error);
			}
			if (!pressEnter) {
				return toolText(pasted.data);
			}
			await this.clock.sleep(PASTE_SETTLE_MS, signal);
			// 貼った後の画面では、貼った本文の部分を除いて確認の文言を探す
			const after = await this._checkTarget(route, terminal, true, toolName, text);
			if (after !== undefined) {
				return toolError(`The text was typed, but Enter was not pressed: ${after}`);
			}
		}
		const submitted = await route.call({ op: 'sendKey', terminal, key: 'enter', ...(text.length > 0 ? { typedText: text } : {}) }, toolName);
		if (!submitted.ok) {
			return toolError(text.length > 0 ? `The text was typed, but Enter was not pressed: ${submitted.error}` : submitted.error);
		}
		return toolText({ terminal, typed: text.length > 0, pressed_enter: true });
	}

	/**
	 * 状態は hook（shared process）を優先し、無ければウィンドウの見立てを使う。
	 * 起動直後の信頼の確認は hook が届く前に出るので、画面に出ていれば答え待ちとする。
	 */
	private _statusOf(internal: IParadisAgentIdeInternal | undefined, context: IParadisAgentIdeHookState): ParadisAgentIdeTerminalStatus {
		if (this._showsTrustDialog(internal, context)) {
			return 'waiting_for_permission';
		}
		return this._choiceMenuOf(internal, context) !== undefined ? 'waiting_for_choice' : this._reportedStatusOf(internal, context);
	}

	/**
	 * `wait_for_terminal` が待つ状態。Codex の自動の審査が決めるかもしれない許可待ちは、まだ人の答え待ちと知らせない。
	 * 送ってよいかの判断（{@link _targetRefusal}）は {@link _statusOf} のまま（確認の画面が出ているかもしれない）。
	 */
	private _waitStatusOf(internal: IParadisAgentIdeInternal | undefined, context: IParadisAgentIdeHookState): ParadisAgentIdeTerminalStatus {
		const reviewing = internal?.paneToken !== undefined && context.getPaneAgentStatus(internal.paneToken)?.reviewing === true;
		return reviewing ? 'working' : this._statusOf(internal, context);
	}

	/** 前面のエージェントが出している選択画面（Codex の Plan メニュー・更新の案内など）。 */
	private _choiceMenuOf(internal: IParadisAgentIdeInternal | undefined, context: IParadisAgentIdeHookState): IParadisAgentChoiceMenu | undefined {
		return paradisAgentIdeChoiceMenuOf(internal?.screen, internal?.agent, this._reportedStatusOf(internal, context));
	}

	private _reportedStatusOf(internal: IParadisAgentIdeInternal | undefined, context: IParadisAgentIdeHookState): ParadisAgentIdeTerminalStatus {
		const hookStatus = internal?.paneToken !== undefined ? context.getPaneAgentStatus(internal.paneToken) : undefined;
		if (hookStatus !== undefined) {
			return paradisAgentIdeStatusLabel(hookStatus.status);
		}
		return internal?.status ?? 'idle';
	}

	/**
	 * 前面のエージェントが起動直後の信頼の確認を出しているか。画面の文字は中のプログラムが書けるので、
	 * hook の状態をまだ一度も受け取っていないペインか、エージェントのツールで起動してから猶予の間の
	 * ペインでだけ見る（動いているエージェントが画面に同じ文言を出しても、止めない）。
	 */
	private _showsTrustDialog(internal: IParadisAgentIdeInternal | undefined, context: IParadisAgentIdeHookState): boolean {
		if (internal?.agent !== true || this._reportedStatusOf(internal, context) === 'working') {
			return false;
		}
		const token = internal.paneToken;
		const neverReported = token === undefined || !context.hasAgentHookHistory(token);
		const justLaunched = internal.launchedAt !== undefined && this.clock.now() - internal.launchedAt <= PARADIS_AGENT_IDE_LAUNCH_GRACE_MS;
		return (neverReported || justLaunched) && paradisAgentStartupScreenState(internal.screen) === 'trust_dialog';
	}

	/** ペインのエージェント（MCP・para CLI）の送り先の経路。 */
	private _paneRoute(paneToken: string, context: IParadisMcpToolCallContext, signal: AbortSignal | undefined): IParadisAgentIdeWriteRoute {
		return {
			call: (request, toolName) => this._callWindow(paneToken, request, toolName, context, signal),
			hooks: context,
			shellCommands: () => this.settings.shellCommands(),
		};
	}

	private async _callWindow(paneToken: string, request: ParadisAgentIdeRequest, toolName: string, context: IParadisMcpToolCallContext, signal: AbortSignal | undefined): Promise<ParadisAgentIdeResult> {
		const timeoutMs = request.op === 'createSpace'
			? CREATE_SPACE_TIMEOUT_MS
			: request.op === 'removeSpace'
				? REMOVE_SPACE_TIMEOUT_MS
				: request.op === 'launchAgent' || request.op === 'createTerminal'
					? OPEN_TERMINAL_TIMEOUT_MS
					: undefined;
		const call = await context.callOwningWindow<ParadisAgentIdeResult>({
			channelName: PARADIS_AGENT_IDE_CHANNEL,
			method: PARADIS_AGENT_IDE_METHOD,
			args: [paneToken, request],
			failureLabel: toolName,
			failureMessage: request.op === 'createSpace'
				? 'Para Code did not finish creating the space in time, or failed. It may still appear: call list_spaces before trying again, so that you do not create it twice.'
				: request.op === 'removeSpace'
					? 'Para Code did not finish removing the space in time, or failed. It may still be removed: call list_spaces before trying again.'
					: `Para Code failed to run ${toolName} in its window. Retry once; if it keeps failing, tell the user.`,
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		}, signal);
		if (!call.ok) {
			return { ok: false, error: call.error };
		}
		const value = call.value;
		if (!value || typeof value !== 'object' || typeof (value as { ok?: unknown }).ok !== 'boolean') {
			this.logService?.warn(`[ParadisAgentIde] malformed window response for ${toolName}`);
			return { ok: false, error: `Para Code returned an unexpected response for ${toolName}.` };
		}
		return value;
	}

	/** 待機の同時数を制限する（待機は MCP の受付枠を長く占めるので、hook などの受付を枯らさない）。 */
	private async _withWaitSlot(paneToken: string, run: () => Promise<unknown>): Promise<unknown> {
		const perPane = this._waitsByPane.get(paneToken) ?? 0;
		if (perPane >= PARADIS_AGENT_IDE_MAX_WAITS_PER_PANE || this._waitsTotal >= PARADIS_AGENT_IDE_MAX_WAITS_TOTAL) {
			return toolError(TOO_MANY_WAITS_MESSAGE);
		}
		this._waitsByPane.set(paneToken, perPane + 1);
		this._waitsTotal++;
		try {
			return await run();
		} finally {
			this._waitsTotal--;
			const current = (this._waitsByPane.get(paneToken) ?? 1) - 1;
			if (current <= 0) {
				this._waitsByPane.delete(paneToken);
			} else {
				this._waitsByPane.set(paneToken, current);
			}
		}
	}

	private async _wait(
		paneToken: string,
		terminal: string,
		until: ParadisAgentIdeWaitCondition,
		text: string | undefined,
		timeoutSeconds: number,
		context: IParadisMcpToolCallContext,
		signal: AbortSignal | undefined,
	): Promise<unknown> {
		const startedAt = this.clock.now();
		const deadline = startedAt + timeoutSeconds * 1000;
		let stopWatcher: ParadisAgentStopWatcher | undefined;
		let lastStatus: ParadisAgentIdeTerminalStatus = 'idle';
		let lastScreen: string | undefined;
		let probedOnce = false;
		let lastBlockedByTrustDialog = false;
		let lastMenu: IParadisAgentChoiceMenu | undefined;
		let stopSettled = false;
		/** 信頼の確認で止まっているなら、それを返り値に載せる。 */
		const blockedBy = () => lastBlockedByTrustDialog ? { blocked_by: 'trust_dialog', hint: PARADIS_AGENT_TRUST_DIALOG_MESSAGE } : {};
		/** 選択画面で止まっているときの返り値。 */
		const choiceMenu = (menu: IParadisAgentChoiceMenu) => ({
			reason: 'needs_choice',
			choice_menu: { kind: menu.kind, ...(menu.title !== undefined ? { title: menu.title } : {}), options: menu.options, ...(menu.selected !== undefined ? { selected: menu.selected } : {}) },
			hint: paradisAgentChoiceMenuMessage(menu),
		});

		const report = (met: boolean, extra: object = {}) => toolText({
			terminal,
			until,
			met,
			status: lastStatus,
			waited_seconds: Math.round((this.clock.now() - startedAt) / 1000),
			...extra,
			screen_tail: tailOf(lastScreen, WAIT_RESULT_TAIL_LINES),
		});

		while (true) {
			if (signal?.aborted) {
				return toolError('The wait was cancelled.');
			}
			const probe = await this._callWindow(paneToken, { op: 'probeTerminal', terminal }, 'wait_for_terminal', context, signal);
			if (!probe.ok) {
				return toolError(probe.error);
			}
			if (probe.internal?.gone) {
				// 最初から無い ID は呼び出しの誤り、待っている間に消えたのなら「閉じられた」
				return probedOnce
					? report(false, { reason: 'terminal_closed' })
					: toolError(`There is no terminal with id "${terminal}" in this Para Code window (it may have been closed). Call list_terminals for the current ids.`);
			}
			probedOnce = true;
			lastScreen = probe.internal?.screen;
			lastStatus = this._waitStatusOf(probe.internal, context);
			lastBlockedByTrustDialog = this._showsTrustDialog(probe.internal, context);
			lastMenu = lastBlockedByTrustDialog ? undefined : this._choiceMenuOf(probe.internal, context);
			const hookStatus = probe.internal?.paneToken !== undefined ? context.getPaneAgentStatus(probe.internal.paneToken) : undefined;
			const now = this.clock.now();

			switch (until) {
				case 'needs_input':
					if (lastMenu !== undefined) {
						return report(true, choiceMenu(lastMenu));
					}
					if (paradisAgentIdeNeedsHuman(lastStatus)) {
						return report(true, { reason: 'needs_input', ...blockedBy() });
					}
					break;
				case 'text':
					if (text !== undefined && (lastScreen ?? '').includes(text)) {
						return report(true, { reason: 'text_found' });
					}
					break;
				case 'agent_stopped': {
					if (!stopWatcher) {
						// エージェントのツールで起動したばかりのペインは、CLI が立ち上がるまでの猶予を長く取る
						const launchedAt = probe.internal?.launchedAt;
						const grace = launchedAt !== undefined
							? Math.max(PARADIS_AGENT_IDE_START_GRACE_MS, launchedAt + PARADIS_AGENT_IDE_LAUNCH_GRACE_MS - startedAt)
							: PARADIS_AGENT_IDE_START_GRACE_MS;
						stopWatcher = new ParadisAgentStopWatcher(startedAt, grace, probe.internal?.launchedIdle === true);
					}
					const verdict = stopWatcher.observe(lastStatus, hookStatus?.changedAt, now, paradisAgentStartupScreenState(lastScreen));
					if (verdict === 'needs_choice' && lastMenu !== undefined) {
						return report(true, choiceMenu(lastMenu));
					}
					if (verdict === 'stopped' && !stopSettled) {
						// Plan メニューは Stop hook の後に描かれる。一度だけ少し待って画面を見直す
						stopSettled = true;
						await this.clock.sleep(STOP_SETTLE_MS, signal);
						continue;
					}
					if (verdict === 'stopped' || verdict === 'needs_input') {
						return report(true, { reason: verdict, ...blockedBy() });
					}
					if (verdict === 'ready') {
						// Enter は hook が一度でも届いたペインにしか送らない（_checkTarget）。画面の見た目だけで
						// その規則を外すと、hook の届かない相手で許可ダイアログかどうかを確かめられないまま送ることに
						// なるので、外さずに案内の方を実際の挙動に合わせる。
						const token = probe.internal?.paneToken;
						const enterAccepted = token !== undefined && context.hasAgentHookHistory(token);
						return report(true, {
							reason: verdict,
							hint: enterAccepted
								? 'The agent started and waits for its first prompt. Send it with send_terminal_input (press_enter=true).'
								: 'The agent started and waits for its first prompt, but its hooks have not reported yet, so Para Code will not press Enter there. Type the prompt with send_terminal_input (press_enter=false) and ask the user to press Enter, or launch the agent again with the prompt (launch_agent "prompt").',
						});
					}
					if (verdict === 'no_agent_status') {
						return report(false, { reason: verdict, hint: 'The agent never reported that it started working. This does not mean it finished: read_terminal to see the screen, or use until="text".' });
					}
					break;
				}
			}
			if (now >= deadline) {
				return report(false, { timed_out: true, hint: 'Not reached yet. Call wait_for_terminal again to keep waiting.' });
			}
			await this.clock.sleep(Math.min(WAIT_POLL_MS, deadline - now), signal);
		}
	}
}
