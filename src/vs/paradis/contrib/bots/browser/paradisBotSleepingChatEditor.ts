/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 眠った Bot の会話（報告書の D1・D2）。エージェントを起こさずに、前の会話を会話の記録のファイルから読むだけの吹き出しで
// 見せる（ペインが無いので、ターミナルに重ねる Bot のページではなく、このエディタに出す）。吹き出しはチャット表示と同じ部品
// （ParadisAgentChatView）で描く。入力欄から話しかけたときだけ、その文を最初の指示にして同じ会話を続けて起こし
// （`--resume`）、起きた Bot のページ（同じ会話の吹き出しの続き）に替えてこのタブを閉じる。

import * as dom from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IParadisAgentChatGuide, IParadisAgentChatImageData, IParadisAgentChatMessage, IParadisAgentChatSource, IParadisAgentChatView } from '../../agentChat/common/paradisAgentChat.js';
import type { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';
import { ParadisAgentChatSendKey } from '../../agentChat/browser/paradisAgentChatComposer.js';
import { IParadisAgentChatPersona } from '../../agentChat/browser/paradisAgentChatService.js';
import { ParadisAgentChatSession } from '../../agentChat/browser/paradisAgentChatSession.js';
import { IParadisAgentChatCardStates, IParadisAgentChatViewHost, ParadisAgentChatView } from '../../agentChat/browser/paradisAgentChatView.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';
import { IParadisBotSleepingChat, IParadisBotsService } from '../common/paradisBotsApi.js';
import { PARADIS_BOTS_OPEN_COMMAND } from '../common/paradisBotsBandModel.js';
import { IParadisBotPageSleepingHost, ParadisBotPage, paradisBotPageFactoryGeneration, paradisCreateBotPage } from './paradisBotPage.js';
import { PARADIS_BOT_TAB_FACE_ICON, paradisBotTabFaceClasses } from './paradisBotTabLabel.js';
import { IParadisBotChatPersona, paradisBotChatPersona } from './paradisBotChatPersona.js';
import './media/paradisBotPage.css';

export const PARADIS_BOT_SLEEPING_CHAT_EDITOR_ID = 'paradis.editor.botSleepingChat';
export const PARADIS_BOT_SLEEPING_CHAT_INPUT_TYPE_ID = 'paradis.input.botSleepingChat';

/** 吹き出しの部品に渡すペインの番号の代わり（生きたペインが無いので、ターミナルの番号と重ならない負の値）。 */
const NO_PANE = -1;

/**
 * 眠った会話を、読むだけの会話の写しとして吹き出しの部品へ渡す（中継の代わり）。会話は 1 回だけ読み、取り直しには同じものを
 * 返す（眠っている間は会話が進まない）。読めなければ undefined（案内を出す）。
 */
export function paradisSleepingChatView(token: string, chat: IParadisBotSleepingChat | undefined): IParadisAgentChatView | undefined {
	if (chat === undefined || chat.unreadable === true) {
		return undefined;
	}
	return { token, agent: chat.agent, epoch: 'sleeping', rev: chat.messages.length, reset: true, messages: chat.messages, ...(chat.truncated ? { truncated: true } : {}), live: null, interaction: null, busy: false };
}

/**
 * 構造化した会話の質問への答え（吹き出しの部品の形）を、質問の文 → 答えの文にする（AskUserQuestion の `answers`）。選択肢は
 * その文言、複数選択は「, 」でつなぎ、自分で書いた答えはその文。質問と答えの数が合わない・選択肢の番号が範囲の外なら
 * undefined（送らない）。
 */
export function paradisStructuredQuestionAnswers(questions: readonly Pick<IParadisAgentChatMessage, 'text' | 'options'>[], answers: readonly ParadisAgentQuestionAnswer[]): Record<string, string> | undefined {
	if (questions.length === 0 || questions.length !== answers.length) {
		return undefined;
	}
	const result: Record<string, string> = {};
	for (let index = 0; index < questions.length; index++) {
		const question = questions[index];
		const answer = answers[index];
		const labels = question.options?.map(option => option.label) ?? [];
		let value: string | undefined;
		if (answer.kind === 'option') {
			value = labels[answer.index];
		} else if (answer.kind === 'multi') {
			const picked = answer.indices.map(choice => labels[choice]);
			value = picked.length > 0 && picked.every(label => label !== undefined) ? picked.join(', ') : undefined;
		} else {
			value = answer.text.trim().length > 0 ? answer.text : undefined;
		}
		if (value === undefined) {
			return undefined;
		}
		result[question.text] = value;
	}
	return result;
}

/** 眠った会話の案内（読めないときだけ。話しかければ起きるので、入力欄は止めない）。 */
export function paradisSleepingChatGuide(chat: IParadisBotSleepingChat | undefined): IParadisAgentChatGuide | undefined {
	return chat === undefined || chat.unreadable === true
		? { notice: localize('paradis.botSleeping.unreadable', "前の会話を読めません。話しかけると続きから起きます"), sendable: true }
		: undefined;
}

export class ParadisBotSleepingChatEditorInput extends EditorInput {

	static readonly ID = PARADIS_BOT_SLEEPING_CHAT_INPUT_TYPE_ID;

	private static readonly inputs = new Map<string, ParadisBotSleepingChatEditorInput>();

	/** Bot ごとに 1 つ。 */
	static getOrCreate(instantiationService: IInstantiationService, botId: string): ParadisBotSleepingChatEditorInput {
		let input = ParadisBotSleepingChatEditorInput.inputs.get(botId);
		if (input === undefined || input.isDisposed()) {
			input = instantiationService.createInstance(ParadisBotSleepingChatEditorInput, botId);
			ParadisBotSleepingChatEditorInput.inputs.set(botId, input);
		}
		return input;
	}

	readonly resource: URI;

	constructor(
		readonly botId: string,
		@IParadisBotsService private readonly botsService: IParadisBotsService,
	) {
		super();
		this.resource = URI.from({ scheme: 'paradis-bot-sleeping', path: `/${botId}` });
		this._register(this.botsService.onDidChange(() => this._onDidChangeLabel.fire()));
	}

	override get typeId(): string {
		return ParadisBotSleepingChatEditorInput.ID;
	}

	override get editorId(): string {
		return PARADIS_BOT_SLEEPING_CHAT_EDITOR_ID;
	}

	override getName(): string {
		return this.botsService.snapshot.bots.find(bot => bot.id === this.botId)?.name ?? 'Bot';
	}

	override getIcon(): ThemeIcon {
		return PARADIS_BOT_TAB_FACE_ICON;
	}

	/** タブの左は、この Bot の眠った顔（Bot のペインのタブと同じ顔。目は閉じる）。 */
	override getLabelExtraClasses(): string[] {
		const bot = this.botsService.snapshot.bots.find(candidate => candidate.id === this.botId);
		return bot !== undefined ? paradisBotTabFaceClasses(bot, true) : [];
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof ParadisBotSleepingChatEditorInput && other.botId === this.botId);
	}

	override dispose(): void {
		if (ParadisBotSleepingChatEditorInput.inputs.get(this.botId) === this) {
			ParadisBotSleepingChatEditorInput.inputs.delete(this.botId);
		}
		super.dispose();
	}
}

export class ParadisBotSleepingChatEditor extends EditorPane implements IParadisAgentChatViewHost {

	static readonly ID = PARADIS_BOT_SLEEPING_CHAT_EDITOR_ID;

	private root!: HTMLElement;
	private chatContainer!: HTMLElement;
	/** Bot のページの見出しと面（会話・項目・ファイル・設定。Bot のペインのタブと同じ）。設定がオフなら無い。 */
	private readonly page = this._register(new MutableDisposable<ParadisBotPage>());
	private pageGeneration = -1;
	private readonly pageHost: IParadisBotPageSleepingHost = {
		// 構造化した会話が開いていれば、同じ会話のままターミナルへ移す（止めて、止まったのを確かめてから `--resume` で起こす）
		wakeToTerminal: async () => this.structuredToken !== undefined ? this.moveToTerminal() : await this.wake(undefined) === undefined,
		structuredOpen: () => this.structuredToken !== undefined,
		didChangeTab: () => this.update(),
		insertDraft: text => this.view.value?.insertDraft(text) !== undefined,
		// 眠っている間は台帳の 1 行（「眠っています」）。長い文にすると狭い幅で名前が先に切れる。話しかけると起きることは
		// 入力欄の上の案内と「ターミナル」のホバーが出す
		status: () => this.waking ? localize('paradis.botSleeping.waking', "起こしています…") : undefined,
	};
	private readonly view = this._register(new MutableDisposable<ParadisAgentChatView>());
	private readonly inputStore = this._register(new DisposableStore());
	private chatSession: ParadisAgentChatSession | undefined;
	private chat: IParadisBotSleepingChat | undefined;
	private readonly drafts = new Map<string, string>();
	private readonly cards = new Map<string, IParadisAgentChatCardStates>();
	private readonly _onDidChangeSettings = this._register(new Emitter<void>());
	readonly onDidChangeSettings = this._onDidChangeSettings.event;
	private readonly _onDidChangeGuide = this._register(new Emitter<number>());
	readonly onDidChangeGuide = this._onDidChangeGuide.event;
	private readonly _onDidChangePersona = this._register(new Emitter<number>());
	readonly onDidChangePersona = this._onDidChangePersona.event;
	/** 吹き出しの顔（この Bot の顔）と、Para Code が送った指示の見分け。 */
	private persona: IParadisBotChatPersona | undefined;
	/** 構造化した会話が開いている間は、その身元のトークン（吹き出しとカードを生きた会話の写しから読み、答えて送る）。 */
	private structuredToken: string | undefined;
	private readonly structuredStore = this._register(new DisposableStore());
	private readonly structuredWatcherId = `paradis-bot-structured-${Math.random().toString(36).slice(2)}`;
	get readOnly(): boolean {
		return this.structuredToken === undefined;
	}
	get answersWithoutTerminal(): boolean {
		return this.structuredToken !== undefined;
	}
	/** 起こしている最中（二重に送らない）。 */
	private waking = false;
	/** ターミナルへ移す確かめを出している（連打で確かめを 2 つ出さない）。 */
	private confirmingMove = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IParadisBotsService private readonly botsService: IParadisBotsService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
	) {
		super(PARADIS_BOT_SLEEPING_CHAT_EDITOR_ID, group, telemetryService, themeService, storageService);
	}

	private get botId(): string | undefined {
		return this.input instanceof ParadisBotSleepingChatEditorInput ? this.input.botId : undefined;
	}

	private get token(): string | undefined {
		const botId = this.botId;
		return botId !== undefined ? `sleeping:${botId}` : undefined;
	}

	protected override createEditor(parent: HTMLElement): void {
		// チャット表示の CSS（エディタのターミナルの入れ物の下に効く）と Bot のページの CSS をそのまま使う。見出し（顔・名前・
		// 会話と項目とファイルと設定のタブ・表示の切り替え・受け箱）と面、定期実行の結果のカードは Bot のページが出す
		this.root = dom.append(parent, dom.$('.terminal-overflow-guard.terminal-editor.paradis-bot-sleeping-chat'));
		this.chatContainer = this.root;
		this.ensurePage();
		this._register(this.botsService.onDidChange(() => this.update()));
	}

	/** Bot のページを作る（設定がオフで作れなければ吹き出しだけ）。 */
	private ensurePage(): ParadisBotPage | undefined {
		// 設定をオフ→オンにした後は、前の登録で作ったページ（外した口を握っている）を捨てて作り直す
		const generation = paradisBotPageFactoryGeneration();
		if ((this.page.value === undefined || generation !== this.pageGeneration) && this.root !== undefined) {
			this.pageGeneration = generation;
			this.page.value = paradisCreateBotPage(this.root);
		}
		return this.page.value;
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.inputStore.clear();
		this.waking = false;
		this.chat = undefined;
		this.ensurePage()?.setSleepingBot(input instanceof ParadisBotSleepingChatEditorInput ? input.botId : undefined, this.pageHost);
		this.update();
		const botId = this.botId;
		const chatToken = this.token;
		if (botId === undefined || chatToken === undefined) {
			return;
		}
		this.chat = await this.botsService.sleepingChat(botId).catch(() => undefined);
		if (token.isCancellationRequested || this.botId !== botId) {
			return;
		}
		// 構造化した会話が開いていれば、眠った会話ではなく生きた会話の写しを見せる
		if (await this.attachStructured(botId)) {
			return;
		}
		const source: IParadisAgentChatSource = {
			onDidChangeAgentChat: Event.None,
			watchAgentChat: async () => { },
			getAgentChat: async () => paradisSleepingChatView(chatToken, this.chat),
			getAgentChatFullText: async () => undefined,
			getAgentChatImage: async () => undefined,
			getAgentChatCommands: async () => [],
			answerAgentChatApproval: async () => false,
			claimAgentChatInteraction: async () => false,
			releaseAgentChatInteraction: async () => { },
		};
		this.chatSession = this.inputStore.add(new ParadisAgentChatSession(chatToken, source, this.logService));
		if (this.view.value === undefined) {
			this.view.value = this.instantiationService.createInstance(ParadisAgentChatView, this.chatContainer, this);
		}
		this.view.value.setHeaderHidden(true);
		this.view.value.setTarget(NO_PANE, chatToken);
		await this.chatSession.refresh();
		this._onDidChangeGuide.fire(NO_PANE);
	}

	/**
	 * 構造化した会話が開いていれば、その会話の写し（mobileRelay の中継。会話のペインと同じ）を吹き出しの部品へ渡し、
	 * 入力欄と答えをその会話へつなぐ。開いていなければ false。
	 */
	private async attachStructured(botId: string): Promise<boolean> {
		const bot = this.botsService.snapshot.bots.find(candidate => candidate.id === botId);
		const structuredToken = bot?.structuredChat === true && this.botsService.snapshot.structuredChatAvailable === true ? await this.botsService.structuredChatToken(botId).catch(() => undefined) : undefined;
		if (structuredToken === undefined || this.botId !== botId) {
			return false;
		}
		if (this.structuredToken === structuredToken) {
			return true;
		}
		this.structuredStore.clear();
		this.structuredToken = structuredToken;
		const source = this.botsService.structuredChatSource;
		this.chatSession = this.structuredStore.add(new ParadisAgentChatSession(structuredToken, source, this.logService));
		const watch = () => void source.watchAgentChat(this.structuredWatcherId, [structuredToken], [structuredToken]).catch(() => undefined);
		watch();
		// 見張りの登録には期限がある（中継の側で 30 秒）。開いている間は送り直す
		const targetWindow = dom.getWindow(this.root);
		const timer = targetWindow.setInterval(watch, 20_000);
		this.structuredStore.add({ dispose: () => { targetWindow.clearInterval(timer); void source.watchAgentChat(this.structuredWatcherId, []).catch(() => undefined); } });
		this.structuredStore.add(source.onDidChangeAgentChat(tokens => {
			if (tokens.includes(structuredToken)) {
				void this.chatSession?.refresh();
			}
		}));
		if (this.view.value === undefined) {
			this.view.value = this.instantiationService.createInstance(ParadisAgentChatView, this.chatContainer, this);
		}
		this.view.value.setHeaderHidden(true);
		this.view.value.setTarget(NO_PANE, structuredToken);
		await this.chatSession.refresh();
		this._onDidChangeGuide.fire(NO_PANE);
		return true;
	}

	/** 構造化した会話が終わった（眠った・止めた）。眠った会話の表示へ戻す。 */
	private async detachStructured(): Promise<void> {
		const botId = this.botId;
		const input = this.input;
		this.structuredStore.clear();
		this.structuredToken = undefined;
		if (botId === undefined || input === undefined) {
			return;
		}
		// 落ちた・ログインできずに止めた: 同じ会話を今のターミナルの経路で起こし直す（1 回だけ。ターミナルを選んだ表示は覚えない）
		const fallback = await this.botsService.takeStructuredChatFallback(botId).catch(() => undefined);
		if (fallback !== undefined && this.botId === botId) {
			this.notificationService.info(fallback === 'signIn'
				? localize('paradis.botStructured.fallbackSignIn', "Claude Code にログインできなかったので、同じ会話をターミナルで開きます。ターミナルでログインしてください")
				: localize('paradis.botStructured.fallbackCrashed', "吹き出しの会話が止まったので、同じ会話をターミナルで開きます"));
			if (await this.openInTerminal(botId)) {
				return;
			}
		}
		await this.setInput(input, undefined, {}, CancellationToken.None);
	}

	/**
	 * 構造化した会話を、同じ会話のままターミナルへ移す。作業中の回・待っている許可や質問があれば確かめ（許可は拒否で返し、ターミナルで聞き直される）、
	 * 子が終わったのを確かめてからターミナルで起こす。移せなければ false。
	 */
	private async moveToTerminal(): Promise<boolean> {
		const botId = this.botId;
		if (botId === undefined || this.waking || this.confirmingMove) {
			return false;
		}
		// 連打で確かめを 2 つ出さない（印は最初の待ちの前に立てる。見出しを「起こしています」にしないよう、起こす印とは分ける）
		this.confirmingMove = true;
		try {
			if (!await this.confirmMoveToTerminal(botId)) {
				return false;
			}
		} finally {
			this.confirmingMove = false;
		}
		this.setWaking(true);
		const stopped = await this.botsService.moveStructuredChatToTerminal(botId).catch(() => false);
		if (!stopped) {
			this.setWaking(false);
			this.notificationService.warn(localize('paradis.botStructured.moveNotStopped', "吹き出しの会話を止められなかったので、ターミナルへ移しませんでした。もう一度選んでください"));
			return false;
		}
		this.structuredStore.clear();
		this.structuredToken = undefined;
		const opened = await this.openInTerminal(botId);
		this.setWaking(false);
		return opened;
	}

	/** 作業中の回・待っている許可や質問があれば確かめる（読めなければ確かめる側に倒す）。移してよければ true。 */
	private async confirmMoveToTerminal(botId: string): Promise<boolean> {
		const busy = await this.botsService.structuredChatBusy(botId).catch(() => ({ pending: 1, working: true }));
		if (!busy.working && busy.pending === 0) {
			return true;
		}
		const { confirmed } = await this.paradisDialogService.confirm({
			message: localize('paradis.botStructured.moveConfirm', "作業中の回が止まります。ターミナルへ移しますか?"),
			detail: busy.pending > 0
				? localize('paradis.botStructured.moveConfirmDetailPending', "吹き出しの会話を止めてから、同じ会話をターミナルで続けます。待っている許可・質問は許可せず「答えずに移した」として返します。必要なら、ターミナルでもう一度聞かれます。")
				: localize('paradis.botStructured.moveConfirmDetail', "吹き出しの会話を止めてから、同じ会話をターミナルで続けます。"),
			primaryButton: localize('paradis.botStructured.moveConfirmAction', "止めてターミナルへ移す"),
		});
		return confirmed;
	}

	/** 同じ会話を今のターミナルの経路で起こし（`--resume`）、Bot のページへ替えてこのタブを閉じる。 */
	private async openInTerminal(botId: string): Promise<boolean> {
		// 開いたターミナルが前に出ると、このエディタは入力を外される（clearInput）。閉じるタブとグループは先に控える
		const input = this.input;
		const group = this.group;
		const ok = await this.commandService.executeCommand<boolean>(PARADIS_BOTS_OPEN_COMMAND, botId, { terminal: true });
		if (ok === true && input !== undefined) {
			await group.closeEditor(input);
		}
		return ok === true;
	}

	override clearInput(): void {
		this.structuredStore.clear();
		this.structuredToken = undefined;
		this.page.value?.setSleepingBot(undefined, undefined);
		this.view.value?.setTarget(undefined, undefined);
		this.inputStore.clear();
		this.chatSession = undefined;
		super.clearInput();
	}

	override focus(): void {
		super.focus();
		this.view.value?.focusInput();
	}

	override layout(): void {
		// 中身は CSS の flex で収まる
	}

	/** 吹き出しの顔を合わせ、会話が起きたらこのタブを閉じる。 */
	private update(): void {
		const bot = this.botsService.snapshot.bots.find(candidate => candidate.id === this.botId);
		if (!this.root || bot === undefined) {
			return;
		}
		const persona = paradisBotChatPersona(bot);
		if (persona.key !== this.persona?.key) {
			this.persona = persona;
			this._onDidChangePersona.fire(NO_PANE);
		}
		// 別の経路（スマホ・エージェントの道具・別のウィンドウ）で会話が起きた・続けられなくなったら、このタブは役目を終える。
		// 見回りのペインが動いても会話は眠ったままなので閉じない。書きかけがあるとき・項目やファイルや設定の面を開いているときも
		// 閉じない（書きかけを消さない）
		// 構造化した会話はこのエディタで見せ続ける。開き終えた・終わったら、写しをつなぎ替える。構造化した会話が開いていなければ
		// （配布版でスイッチがオンのまま残っている・起こせずにターミナルの経路で起きた）、眠った会話のタブとして扱う
		if (bot.structuredChat === true && this.botsService.snapshot.structuredChatAvailable === true && !this.waking && this.botId !== undefined) {
			const botId = this.botId;
			void this.botsService.structuredChatToken(botId).then(current => {
				if (this.botId !== botId) {
					return;
				}
				if (current === undefined && this.structuredToken !== undefined) {
					void this.detachStructured();
				} else if (current !== undefined && current !== this.structuredToken) {
					void this.attachStructured(botId);
				} else if (current === undefined) {
					this.closeIfWokenElsewhere(bot);
				}
			}, () => undefined);
			return;
		}
		this.closeIfWokenElsewhere(bot);
	}

	/** 別の経路で会話が起きた（スマホ・エージェントの道具・別のウィンドウ）なら、このタブは役目を終える。 */
	private closeIfWokenElsewhere(bot: { readonly sleeping?: boolean }): void {
		const token = this.token;
		const draft = token !== undefined ? (this.drafts.get(token) ?? '') : '';
		if (!this.waking && bot.sleeping !== true && draft.trim().length === 0 && (this.page.value?.showingChat ?? true) && this.input !== undefined) {
			void this.group.closeEditor(this.input);
		}
	}

	// ---- IParadisAgentChatViewHost ---------------------------------------------------------------

	session(): ParadisAgentChatSession {
		return this.chatSession!;
	}

	/** 話しかけたら、その文を最初の指示にして同じ会話を続けて起こし、起きた Bot のページへ替える。構造化した会話へはそのまま送る。 */
	async sendMessage(_instanceId: number, token: string, text: string): Promise<string | undefined> {
		const botId = this.botId;
		if (botId !== undefined && this.structuredToken !== undefined && token === this.structuredToken) {
			return await this.botsService.sendStructuredChat(botId, text) ? undefined : localize('paradis.botStructured.sendFailed', "送れませんでした。会話が止まっていれば、もう一度送ると起きます");
		}
		return this.wake(text);
	}

	/**
	 * 同じ会話を続けて起こし、起きた Bot のページへ替えてこのタブを閉じる。`prompt` は最初の指示（話しかけた文）。見出しの
	 * 「ターミナル」から起こすときは渡さない（指示無しで続きから起き、覚えた表示のターミナルで出る）。
	 */
	private async wake(prompt: string | undefined): Promise<string | undefined> {
		const botId = this.botId;
		const input = this.input;
		if (botId === undefined || input === undefined || this.waking) {
			return localize('paradis.botSleeping.busy', "起こしているところです");
		}
		this.setWaking(true);
		const ok = await this.commandService.executeCommand<boolean>(PARADIS_BOTS_OPEN_COMMAND, botId, prompt !== undefined ? { prompt } : {});
		if (ok !== true) {
			this.setWaking(false);
			if (prompt === undefined) {
				// 見出しの「ターミナル」から起こした（何も送っていない）
				const failed = localize('paradis.botSleeping.failedTerminal', "起こせませんでした。もう一度「ターミナル」を押してください");
				this.notificationService.warn(failed);
				return failed;
			}
			return localize('paradis.botSleeping.failed', "起こせませんでした。もう一度送ってください");
		}
		// 構造化した会話はこのエディタのまま、生きた会話の写しへつなぎ替える
		if (this.botsService.snapshot.bots.find(candidate => candidate.id === botId)?.structuredChat === true && this.botsService.snapshot.structuredChatAvailable === true && await this.attachStructured(botId)) {
			this.setWaking(false);
			return undefined;
		}
		await this.group.closeEditor(input);
		return undefined;
	}

	private setWaking(waking: boolean): void {
		this.waking = waking;
		// 見出しの状態の文を描き直す
		this.page.value?.setSleepingBot(this.botId, this.pageHost);
		this.update();
	}

	chatPersona(): IParadisAgentChatPersona | undefined {
		return this.persona;
	}

	chatGuide(): IParadisAgentChatGuide | undefined {
		return this.chatSession?.loaded === true ? paradisSleepingChatGuide(this.chat) : undefined;
	}

	/** 構造化した会話の質問に答える（答えはその会話のその要求へだけ返る。許可の決めは返さない）。 */
	async answerQuestions(_instanceId: number, token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined> {
		const botId = this.botId;
		if (botId === undefined || this.structuredToken === undefined || token !== this.structuredToken || this.chatSession === undefined) {
			return localize('paradis.botSleeping.readOnly', "眠っている会話には答えられません。話しかけると起きます");
		}
		const questions = (this.chatSession.state?.pendingQuestions ?? []).filter(question => question.questionGroup === group);
		const record = paradisStructuredQuestionAnswers(questions, answers);
		if (record === undefined) {
			return localize('paradis.botStructured.answerInvalid', "答えの形が質問と合いません。もう一度選んでください");
		}
		const answered = await this.botsService.answerStructuredChatQuestion(botId, token, group, record);
		void this.chatSession.refresh();
		return answered ? undefined : localize('paradis.botStructured.questionGone', "この質問はもう答えを待っていません");
	}

	/** 構造化した会話の許可・計画の確認に答える（答えはその会話のその要求へだけ返る。帳簿に無いカードには答えない）。 */
	async answerApproval(_instanceId: number, token: string, interactionId: string, choiceId: string): Promise<string | undefined> {
		if (this.structuredToken === undefined || token !== this.structuredToken || this.chatSession === undefined) {
			return localize('paradis.botSleeping.readOnly', "眠っている会話には答えられません。話しかけると起きます");
		}
		const answered = await this.botsService.structuredChatSource.answerAgentChatApproval(token, interactionId, choiceId).catch(() => false);
		void this.chatSession.refresh();
		return answered ? undefined : localize('paradis.botStructured.approvalGone', "この確認はもう答えを待っていません");
	}
	showTerminal(): void { }
	async getFullText(): Promise<string | undefined> { return undefined; }
	async getImage(): Promise<IParadisAgentChatImageData | undefined> { return undefined; }
	getToggleKeybindingLabel(): string | undefined { return undefined; }
	cardStates(token: string): IParadisAgentChatCardStates {
		let states = this.cards.get(token);
		if (states === undefined) {
			states = { questions: new Map(), approvals: new Map(), composer: { sending: false }, openGroups: new Set() };
			this.cards.set(token, states);
		}
		return states;
	}
	getSendKey(): ParadisAgentChatSendKey { return 'enter'; }
	getDraft(token: string): string { return this.drafts.get(token) ?? ''; }
	setDraft(token: string, text: string): void { this.drafts.set(token, text); }
	getHistory(): readonly string[] { return []; }
	async getCommands() { return []; }
}
