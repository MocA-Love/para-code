/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// デスクトップのチャット（C1、フェーズ6）。
//
// エディタエリアのターミナルタブで動いている Claude Code / Codex を、同じタブの中でチャット表示に
// 切り替える（Q31 案A、⌘⇧J）。会話はターミナルと同じ会話ログを shared process のモバイル中継が
// 読んだものを引いて描き（Q29 案A）、送った文と回答はそのターミナルの TUI へ入力する。
//
// 重ねる先は共有ドットと同じ `paradisRegisterEditorTerminalOverlay`（fork 所有の SessionTerminalEditor
// が持つ口）で、upstream のファイルには触れない。

import { IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { PromptInputState } from '../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ActiveEditorContext } from '../../../../workbench/common/contextkeys.js';
import { IEditorCommandsContext } from '../../../../workbench/common/editor.js';
import { ITerminalInstance, ITerminalService, terminalEditorId } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { DEFAULT_COMMANDS_TO_SKIP_SHELL } from '../../../../workbench/contrib/terminal/common/terminal.js';
import { TerminalContextKeys } from '../../../../workbench/contrib/terminal/common/terminalContextKey.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisEditorTerminalOverlay, paradisRegisterEditorTerminalOverlay } from '../../agentBrowser/browser/paradisPaneIndicator.js';
import { IParadisAgentInsightsService } from '../../agentInsights/common/paradisAgentInsights.js';
import { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';
import { PARADIS_MOBILE_RELAY_CHANNEL } from '../../mobileRelay/common/paradisMobileRelay.js';
import { IParadisAgentChatTerminal, ParadisAgentChatInput, paradisIsShellProcessName } from '../browser/paradisAgentChatInput.js';
import { IParadisAgentChatDictation, IParadisAgentChatDictationTarget, ParadisAgentChatSendKey, PARADIS_AGENT_CHAT_HISTORY_LIMIT } from '../browser/paradisAgentChatComposer.js';
import { IParadisAgentChatPersona, IParadisAgentChatService } from '../browser/paradisAgentChatService.js';
import { ParadisAgentChatSession } from '../browser/paradisAgentChatSession.js';
import { IParadisAgentChatCardStates, IParadisAgentChatViewHost, ParadisAgentChatView } from '../browser/paradisAgentChatView.js';
import { paradisVisibleTerminalText } from '../browser/paradisAgentTuiInput.js';
import { IParadisAgentChoiceMenu, paradisAgentChoiceMenu } from '../../agentIde/common/paradisAgentChoiceMenu.js';
import { ParadisAgentChatChoiceReturn } from '../browser/paradisAgentChatChoiceReturn.js';
import type { IParadisCodexPlanMenuOption } from '../common/paradisCodexChoiceKeys.js';
import { IParadisAgentChatCommand, IParadisAgentChatGuide, IParadisAgentChatImageData, IParadisAgentChatSource, PARADIS_AGENT_CHAT_ENABLED_SETTING, PARADIS_AGENT_CHAT_SEND_KEY_SETTING } from '../common/paradisAgentChat.js';
import { ParadisAgentChatDraftInsert, paradisInsertAgentChatDraft, paradisPushAgentChatHistory, paradisSendToAgentPane } from '../common/paradisAgentChatComposerLogic.js';
import { ParadisAgentChatActiveTracker, paradisAgentChatActive, paradisAgentChatClosedOnDisable, paradisAgentChatUsable, paradisAgentChatWatchedTokens } from '../common/paradisAgentChatActive.js';
import { IParadisAgentChatHeaderState, ParadisAgentChatHeaderHides, ParadisAgentChatHeaderWatch, paradisAgentChatHeaderState } from '../common/paradisAgentChatHeader.js';
import { paradisAgentChatAttachDialogOptions, paradisAgentChatAttachPaths } from '../common/paradisAgentChatAttach.js';
import { paradisParseCodexAsyncReply } from '../../mobileRelay/common/paradisCodexAsyncQuestions.js';
import { PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT } from '../../mobileRelay/common/paradisAgentApprovalRequest.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ParadisAgentChatDictation } from './paradisAgentChatDictation.js';
import type { ParadisAgentStatus } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisAgentStatusStore } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { paradisAntigravityPaneStatus } from '../common/paradisAgentChatActionSupport.js';
import { paradisLatestProgramStatus } from '../../agentBrowser/browser/paradisLatestProgramStatus.js';
import { paradisAgentReadyForFirstInput, paradisWaitForAgentFirstInput } from '../common/paradisAgentChatFirstInput.js';
import { paradisClaudeComposerState } from '../../agentHibernation/common/paradisAgentHibernation.js';
import { paradisCodexComposerState } from '../../mobileRelay/electron-browser/paradisCodexAutoContinueWindow.js';
import { paradisSendAgentMessageToTui } from '../../mobileRelay/common/paradisAgentMessageSender.js';
import { paradisBuildPresetInsertText } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { IParadisHumanAskService } from '../../humanAsk/common/paradisHumanAsk.js';
import '../browser/media/paradisAgentChat.css';

export const PARADIS_AGENT_CHAT_TOGGLE_COMMAND = 'paradis.agentChat.toggle';

/** そのグループで選んでいるターミナルタブで、エージェントの会話が確定している（チャットに切り替えられる）。 */
export const PARADIS_AGENT_CHAT_AVAILABLE = new RawContextKey<boolean>('paradisAgentChatAvailable', false, localize('paradisAgentChat.contextAvailable', "選んでいるターミナルタブをチャット表示に切り替えられるか"));
/** そのグループで選んでいるターミナルタブが、チャット表示になっている。 */
const PARADIS_AGENT_CHAT_ACTIVE = new RawContextKey<boolean>('paradisAgentChatActive', false, localize('paradisAgentChat.contextActive', "選んでいるターミナルタブがチャット表示か"));

/** 見ているペインを shared process へ送り直す間隔。中継側の期限（30秒）より十分短くする。 */
const WATCH_RENEW_INTERVAL = 10_000;
/** 変化の知らせを取りこぼしたときの保険。見えているチャットだけを取り直す。 */
const VISIBLE_SAFETY_REFRESH_INTERVAL = 5_000;
/** スラッシュコマンドの一覧を使い回す時間。 */
const COMMAND_CACHE_TTL = 60_000;

// ターミナルにフォーカスがあるときも ⌘⇧J をシェルへ流さず、このコマンドで受ける。
// upstream の既定リストへ起動時に追記するだけで、terminal.ts は変更しない（terminalFontZoom と同じ）。
if (!DEFAULT_COMMANDS_TO_SKIP_SHELL.includes(PARADIS_AGENT_CHAT_TOGGLE_COMMAND)) {
	DEFAULT_COMMANDS_TO_SKIP_SHELL.push(PARADIS_AGENT_CHAT_TOGGLE_COMMAND);
}

/** エディタのターミナルの上に重ねる、チャット表示の置き場所（タブの切り替えで対象ペインが替わる）。 */
class ParadisAgentChatOverlay extends Disposable implements IParadisEditorTerminalOverlay {

	private instanceId: number | undefined;
	private view: ParadisAgentChatView | undefined;

	constructor(
		private readonly container: HTMLElement,
		private readonly controller: ParadisAgentChatController,
	) {
		super();
	}

	get currentInstanceId(): number | undefined {
		return this.instanceId;
	}

	setInstance(instanceId: number | undefined): void {
		this.instanceId = instanceId;
		this.update();
	}

	/** 対象のペインがチャット表示なら重ね、そうでなければ外す。 */
	update(): void {
		const instanceId = this.instanceId;
		const show = instanceId !== undefined && this.controller.isChatActive(instanceId);
		const token = show ? this.controller.tokenFor(instanceId) : undefined;
		if (show && this.view === undefined) {
			this.view = this.controller.createView(this.container);
			this._register(this.view.onDidRequestTerminal(() => {
				if (this.instanceId !== undefined) {
					this.controller.setChatMode(this.instanceId, false, true);
				}
			}));
			this._register(this.view.onDidRequestTerminalForChoice(() => {
				if (this.instanceId !== undefined) {
					this.controller.openTerminalForChoice(this.instanceId);
				}
			}));
			this._register(this.view);
		}
		this.view?.setTarget(show ? instanceId : undefined, show ? token : undefined);
		this.view?.setHeaderHidden(show && this.controller.isHeaderHidden(instanceId));
		// ターミナルの画面は裏で描き続けるが、見えないようにする（ウィンドウの透過で下の文字が透けないように）。
		this.container.classList.toggle('paradis-agent-chat-active', show);
	}

	focusInput(): boolean {
		if (this.view === undefined || this.instanceId === undefined || !this.controller.isChatMode(this.instanceId)) {
			return false;
		}
		this.view.focusInput();
		return true;
	}

	insertDraft(text: string): ParadisAgentChatDraftInsert | undefined {
		return this.view === undefined || this.instanceId === undefined || !this.controller.isChatMode(this.instanceId) ? undefined : this.view.insertDraft(text);
	}

	override dispose(): void {
		this.container.classList.remove('paradis-agent-chat-active');
		this.controller.forgetOverlay(this);
		super.dispose();
	}
}

class ParadisAgentChatController extends Disposable implements IParadisAgentChatService, IParadisAgentChatViewHost {

	declare readonly _serviceBrand: undefined;

	private readonly source: IParadisAgentChatSource;
	private readonly input: ParadisAgentChatInput;
	/** ペインごとのカードの状態（表示やタブを切り替えても失わない）。 */
	private readonly cardStateByToken = new Map<string, IParadisAgentChatCardStates>();
	private readonly watcherId = generateUuid();
	private readonly sessions = this._register(new DisposableMap<string, ParadisAgentChatSession>());
	/** 会話の写しごとの、見出しの変化の見張り。 */
	private readonly headerWatches = this._register(new DisposableMap<string, DisposableStore>());
	private readonly _onDidChangeHeader = this._register(new Emitter<number>());
	readonly onDidChangeHeader = this._onDidChangeHeader.event;
	/** 見出しを畳んだ側の台帳（ペインが閉じた・チャット表示が閉じた・会話が替わったら戻す）。 */
	private readonly headerHides = this._register(new ParadisAgentChatHeaderHides());
	private readonly chatModeInstances = new Set<number>();
	/** いつもチャット表示にするペイン（{@link pinChatMode}。Bot の会話のペイン）。会話が見つかる前でもチャット表示にできる。 */
	private readonly pinnedInstances = new Set<number>();
	/** 会話が見つかるまで出す案内（{@link setChatGuide}）。 */
	private readonly guides = new Map<number, IParadisAgentChatGuide>();
	private readonly _onDidChangeGuide = this._register(new Emitter<number>());
	readonly onDidChangeGuide = this._onDidChangeGuide.event;
	/** ペインの持ち主の顔と指示の見分け（{@link setChatPersona}。Bot の会話のペイン）。 */
	private readonly personas = new Map<number, IParadisAgentChatPersona>();
	private readonly _onDidChangePersona = this._register(new Emitter<number>());
	readonly onDidChangePersona = this._onDidChangePersona.event;
	/** 今チャット表示で見えているペイン（{@link isChatActive}）。 */
	private readonly chatActive = this._register(new ParadisAgentChatActiveTracker());
	readonly onDidChangeChatActive = this.chatActive.onDidChange;
	private readonly choiceReturn = this._register(new ParadisAgentChatChoiceReturn({
		showsChoiceMenu: instanceId => this.readChoiceMenu(instanceId) !== undefined,
		exists: instanceId => this.terminalService.getInstanceFromId(instanceId) !== undefined,
		isChatMode: instanceId => this.isChatMode(instanceId),
		returnToChat: instanceId => this.setChatMode(instanceId, true, this.isActiveInstance(instanceId)),
	}));
	private readonly overlays = new Set<ParadisAgentChatOverlay>();
	/** {@link openChatWhenReady} の待ち。窓を閉じるときにまとめて外す。 */
	private readonly pendingChatOpens = new Set<DisposableStore>();
	private readonly drafts = new Map<string, string>();
	private readonly histories = new Map<string, string[]>();
	private readonly commandCache = new Map<string, { readonly at: number; readonly promise: Promise<readonly IParadisAgentChatCommand[]> }>();
	private readonly groupListeners = this._register(new DisposableMap<IEditorGroup, IDisposable>());
	private readonly instanceListeners = this._register(new DisposableMap<number, IDisposable>());
	private readonly _onDidChangeSettings = this._register(new Emitter<void>());
	readonly onDidChangeSettings = this._onDidChangeSettings.event;
	private readonly watchScheduler = this._register(new RunOnceScheduler(() => this.renewWatch(), 200));
	private enabled: boolean;

	constructor(
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IParadisAgentInsightsService private readonly insightsService: IParadisAgentInsightsService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ILogService private readonly logService: ILogService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IEditorService private readonly editorService: IEditorService,
		@IParadisAgentStatusStore private readonly agentStatusStore: IParadisAgentStatusStore,
		@IParadisHumanAskService public readonly humanAsk: IParadisHumanAskService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
	) {
		super();
		this.source = ProxyChannel.toService<IParadisAgentChatSource>(sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL));
		this.input = new ParadisAgentChatInput({
			source: this.source,
			terminal: (instanceId, token) => this.chatTerminal(instanceId, token),
			session: token => this.session(token),
		});
		this.enabled = this.configurationService.getValue<boolean>(PARADIS_AGENT_CHAT_ENABLED_SETTING) !== false;

		this._register(paradisRegisterEditorTerminalOverlay(container => {
			const overlay = new ParadisAgentChatOverlay(container, this);
			this.overlays.add(overlay);
			return overlay;
		}));
		this._register(this.source.onDidChangeAgentChat(tokens => {
			// 取り直すのはチャット表示になっているペインだけ（生成中は知らせが頻繁に来るため）。
			// 閉じているペインは、次に開いたときに差分で追いつく。
			const visible = this.visibleTokens();
			for (const token of tokens) {
				if (visible.has(token)) {
					void this.sessions.get(token)?.refresh();
				}
			}
		}));
		this._register(this.headerHides.onDidChange(() => this.updateAll()));
		this._register(this.paneTokenService.onDidChange(() => {
			this.headerHides.checkTokens(instanceId => this.tokenFor(instanceId));
			this.pruneSessions();
			this.watchScheduler.schedule();
			this.updateAll();
		}));
		this._register(this.insightsService.onDidChange(() => this.updateContextKeys()));
		this._register(this.terminalService.onDidDisposeInstance(instance => this.forgetInstance(instance.instanceId)));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_AGENT_CHAT_ENABLED_SETTING)) {
				this.enabled = this.configurationService.getValue<boolean>(PARADIS_AGENT_CHAT_ENABLED_SETTING) !== false;
				if (!this.enabled) {
					// Bot の会話のペイン（控えたペイン）は、オフにしてもチャット表示のまま
					for (const instanceId of paradisAgentChatClosedOnDisable(this.chatModeInstances, this.pinnedInstances)) {
						this.setChatMode(instanceId, false, false);
					}
				}
				this.watchScheduler.schedule();
				this.updateAll();
			}
			if (e.affectsConfiguration(PARADIS_AGENT_CHAT_SEND_KEY_SETTING)) {
				this._onDidChangeSettings.fire();
			}
		}));
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this._onDidChangeSettings.fire()));

		for (const group of this.editorGroupsService.groups) {
			this.watchGroup(group);
		}
		this._register(this.editorGroupsService.onDidAddGroup(group => this.watchGroup(group)));
		this._register(this.editorGroupsService.onDidRemoveGroup(group => this.groupListeners.deleteAndDispose(group)));
		// ウィンドウ全体にも、アクティブなグループの値を置く。カードのボタンが押せなくなってフォーカスが body に
		// 落ちると、グループのスコープの値が見えず ⌘⇧J が効かなくなるため。
		const globalAvailable = PARADIS_AGENT_CHAT_AVAILABLE.bindTo(contextKeyService);
		const globalActive = PARADIS_AGENT_CHAT_ACTIVE.bindTo(contextKeyService);
		const updateGlobal = () => {
			const instanceId = this.instanceIdOfGroup(this.editorGroupsService.activeGroup);
			globalAvailable.set(instanceId !== undefined && this.isAvailable(instanceId));
			globalActive.set(instanceId !== undefined && this.isChatMode(instanceId));
		};
		this._register(this.editorGroupsService.onDidChangeActiveGroup(updateGlobal));
		this._register(this.editorService.onDidActiveEditorChange(updateGlobal));
		this._register(this.onDidRequestContextUpdate(updateGlobal));
		updateGlobal();

		const renew = this._register(new IntervalTimer());
		renew.cancelAndSet(() => this.renewWatch(), WATCH_RENEW_INTERVAL);
		const safety = this._register(new IntervalTimer());
		safety.cancelAndSet(() => this.refreshVisibleSessions(), VISIBLE_SAFETY_REFRESH_INTERVAL);
		this._register(toDisposable(() => { void this.source.watchAgentChat(this.watcherId, []).catch(() => undefined); }));
		this._register(toDisposable(() => {
			for (const pending of [...this.pendingChatOpens]) {
				pending.dispose();
			}
		}));
		this.watchScheduler.schedule();
	}

	// ---- チャット表示の状態 --------------------------------------------------------------------

	isChatMode(instanceId: number): boolean {
		return this.usable(instanceId) && this.chatModeInstances.has(instanceId);
	}

	/** そのペインでチャット表示を使えるか（設定がオフでも、控えたペインは使う。{@link paradisAgentChatUsable}）。 */
	private usable(instanceId: number): boolean {
		return paradisAgentChatUsable(this.enabled, this.pinnedInstances.has(instanceId));
	}

	isChatActive(instanceId: number): boolean {
		return paradisAgentChatActive(this.isChatMode(instanceId), this.tokenFor(instanceId));
	}

	tokenFor(instanceId: number): string | undefined {
		return this.paneTokenService.getTokenForInstance(instanceId);
	}

	/** そのペインでエージェントの会話が確定していて、チャットに切り替えられるか（いつもチャット表示にするペインは、確定を待たない）。 */
	isAvailable(instanceId: number): boolean {
		return this.pinnedInstances.has(instanceId) || (this.enabled && this.insightsService.getForInstance(instanceId) !== undefined);
	}

	pinChatMode(instanceId: number, moveFocus: boolean, show = true): void {
		// 設定がオフでも控える（Bot の会話はいつも吹き出しで見せる）
		if (this.terminalService.getInstanceFromId(instanceId) === undefined) {
			return;
		}
		this.pinnedInstances.add(instanceId);
		if (!show) {
			// 控えるだけ（切り替えの口は使えるようにし、表示はターミナルのまま）
			this.updateAll();
			this.watchScheduler.schedule();
			return;
		}
		this.setChatMode(instanceId, true, moveFocus && this.isActiveInstance(instanceId));
	}

	isChatPinned(instanceId: number): boolean {
		return this.pinnedInstances.has(instanceId);
	}

	setChatGuide(instanceId: number, guide: IParadisAgentChatGuide | undefined): void {
		const previous = this.guides.get(instanceId);
		if (guide === undefined ? previous === undefined : JSON.stringify(guide) === JSON.stringify(previous)) {
			return;
		}
		if (guide === undefined) {
			this.guides.delete(instanceId);
		} else if (this.terminalService.getInstanceFromId(instanceId) !== undefined) {
			this.guides.set(instanceId, guide);
		} else {
			return;
		}
		this._onDidChangeGuide.fire(instanceId);
	}

	chatGuide(instanceId: number): IParadisAgentChatGuide | undefined {
		return this.guides.get(instanceId);
	}

	setChatPersona(instanceId: number, persona: IParadisAgentChatPersona | undefined): void {
		if (this.personas.get(instanceId) === persona) {
			return;
		}
		if (persona === undefined) {
			this.personas.delete(instanceId);
		} else if (this.terminalService.getInstanceFromId(instanceId) !== undefined) {
			this.personas.set(instanceId, persona);
		} else {
			return;
		}
		this._onDidChangePersona.fire(instanceId);
	}

	chatPersona(instanceId: number): IParadisAgentChatPersona | undefined {
		return this.personas.get(instanceId);
	}

	/** 帯の「ターミナルを開く」。選択画面が消えたらチャット表示へ戻す（フォーカスは、そのタブが前に出ているときだけ入力欄へ）。 */
	openTerminalForChoice(instanceId: number): void {
		this.setChatMode(instanceId, false, true);
		this.choiceReturn.watch(instanceId);
	}

	setChatMode(instanceId: number, chat: boolean, moveFocus: boolean): void {
		// 自分で切り替えたら、帯から開いたときの見張りはやめる
		this.choiceReturn.cancel(instanceId);
		if (chat === this.chatModeInstances.has(instanceId)) {
			return;
		}
		const instance = this.terminalService.getInstanceFromId(instanceId);
		if (chat) {
			this.chatModeInstances.add(instanceId);
			if (instance !== undefined && !this.instanceListeners.has(instanceId)) {
				// タブを選び直すと TerminalEditor がターミナルへフォーカスを戻す。チャット表示の間に
				// 打った文字がシェルへ流れないよう、入力欄へ移し直す。
				this.instanceListeners.set(instanceId, instance.onDidFocus(() => {
					if (this.isChatMode(instanceId)) {
						this.focusChatInput(instanceId);
					}
				}));
			}
		} else {
			this.chatModeInstances.delete(instanceId);
			this.instanceListeners.deleteAndDispose(instanceId);
			this.headerHides.release(instanceId);
		}
		this.updateAll();
		// 変化の知らせを受けるペイン（チャット表示中）が変わったので、中継へすぐ知らせ直す。
		this.watchScheduler.schedule();
		if (!moveFocus) {
			return;
		}
		if (chat) {
			this.focusChatInput(instanceId);
		} else {
			instance?.focus(true);
		}
	}

	toggleFromCommand(context: unknown): void {
		const instanceId = this.targetInstanceId(context);
		if (instanceId !== undefined) {
			this.toggle(instanceId);
		}
	}

	async openChatWhenReady(instanceId: number, timeoutMs: number): Promise<boolean> {
		if (!this.enabled) {
			return false;
		}
		if (this.isAvailable(instanceId)) {
			this.setChatMode(instanceId, true, this.isActiveInstance(instanceId));
			return true;
		}
		const ready = await new Promise<boolean>(resolve => {
			const store = new DisposableStore();
			// 先に答えを確定させてから片付ける（片付けの「false で終える」は、確定後には効かない）
			const finish = (value: boolean) => {
				resolve(value);
				store.dispose();
			};
			store.add(toDisposable(() => resolve(false)));
			store.add(this.insightsService.onDidChange(() => {
				if (this.isAvailable(instanceId)) {
					finish(true);
				}
			}));
			store.add(this.terminalService.onDidDisposeInstance(instance => {
				if (instance.instanceId === instanceId) {
					finish(false);
				}
			}));
			const timer = setTimeout(() => finish(false), timeoutMs);
			store.add(toDisposable(() => clearTimeout(timer)));
			this.pendingChatOpens.add(store);
			store.add(toDisposable(() => this.pendingChatOpens.delete(store)));
		});
		if (!ready || !this.enabled || this.terminalService.getInstanceFromId(instanceId) === undefined) {
			return false;
		}
		// 待つ間に利用者が自分で切り替えていたら、そのままにする（setChatMode は同じ状態なら何もしない）。
		// フォーカスは、そのタブが前に出ているときだけ入力欄へ移す（別の作業を横取りしない）。
		this.setChatMode(instanceId, true, this.isActiveInstance(instanceId));
		return true;
	}

	private isActiveInstance(instanceId: number): boolean {
		return this.instanceIdOfGroup(this.editorGroupsService.activeGroup) === instanceId;
	}

	toggle(instanceId: number): void {
		if (!this.usable(instanceId)) {
			return;
		}
		const chat = !this.chatModeInstances.has(instanceId);
		if (chat && !this.isAvailable(instanceId)) {
			return;
		}
		this.setChatMode(instanceId, chat, true);
	}

	insertDraft(instanceId: number, text: string): ParadisAgentChatDraftInsert | false {
		const token = this.tokenFor(instanceId);
		return paradisInsertAgentChatDraft(text, {
			chatShown: this.isChatMode(instanceId) && token !== undefined,
			insertIntoVisibleInput: value => {
				for (const overlay of this.overlays) {
					const result = overlay.currentInstanceId === instanceId ? overlay.insertDraft(value) : undefined;
					if (result !== undefined) {
						return result;
					}
				}
				return undefined;
			},
			getDraft: () => this.getDraft(token!),
			setDraft: value => this.setDraft(token!, value),
		});
	}

	private focusChatInput(instanceId: number): void {
		for (const overlay of this.overlays) {
			if (overlay.currentInstanceId === instanceId && overlay.focusInput()) {
				return;
			}
		}
	}

	createView(container: HTMLElement): ParadisAgentChatView {
		return this.instantiationService.createInstance(ParadisAgentChatView, container, this);
	}

	forgetOverlay(overlay: ParadisAgentChatOverlay): void {
		this.overlays.delete(overlay);
	}

	private forgetInstance(instanceId: number): void {
		this.chatModeInstances.delete(instanceId);
		this.pinnedInstances.delete(instanceId);
		this.guides.delete(instanceId);
		this.personas.delete(instanceId);
		this.headerHides.release(instanceId);
		this.instanceListeners.deleteAndDispose(instanceId);
		this.updateChatActive();
	}

	private updateAll(): void {
		for (const overlay of this.overlays) {
			overlay.update();
		}
		this.updateContextKeys();
		this.updateChatActive();
	}

	/** 見えているかの判定は、入れ物の印（{@link ParadisAgentChatOverlay.update}）と同じ {@link isChatActive}。 */
	private updateChatActive(): void {
		this.chatActive.update(this.chatModeInstances, instanceId => this.isChatActive(instanceId));
	}

	// ---- グループごとのコンテキストキー（ボタンの出し分けと押下状態） ------------------------------------

	private watchGroup(group: IEditorGroup): void {
		if (this.groupListeners.has(group)) {
			return;
		}
		const store = new DisposableStore();
		const available: IContextKey<boolean> = PARADIS_AGENT_CHAT_AVAILABLE.bindTo(group.scopedContextKeyService);
		const active: IContextKey<boolean> = PARADIS_AGENT_CHAT_ACTIVE.bindTo(group.scopedContextKeyService);
		const update = () => {
			const instanceId = this.instanceIdOfGroup(group);
			available.set(instanceId !== undefined && this.isAvailable(instanceId));
			active.set(instanceId !== undefined && this.isChatMode(instanceId));
		};
		store.add(group.onDidActiveEditorChange(update));
		store.add(this.onDidRequestContextUpdate(update));
		store.add(group.onWillDispose(() => this.groupListeners.deleteAndDispose(group)));
		update();
		this.groupListeners.set(group, store);
	}

	private readonly _onDidRequestContextUpdate = this._register(new Emitter<void>());
	private readonly onDidRequestContextUpdate = this._onDidRequestContextUpdate.event;

	private updateContextKeys(): void {
		this._onDidRequestContextUpdate.fire();
	}

	private instanceIdOfGroup(group: IEditorGroup): number | undefined {
		const editor = group.activeEditor;
		return editor instanceof TerminalEditorInput ? editor.terminalInstance?.instanceId : undefined;
	}

	/** コマンドの対象。グループのボタンから押されたらそのグループ、そうでなければアクティブなグループ。 */
	targetInstanceId(context: unknown): number | undefined {
		const groupId = typeof context === 'object' && context !== null && typeof (context as IEditorCommandsContext).groupId === 'number' ? (context as IEditorCommandsContext).groupId : undefined;
		const group = groupId !== undefined ? this.editorGroupsService.getGroup(groupId) : this.editorGroupsService.activeGroup;
		return group !== undefined ? this.instanceIdOfGroup(group) : undefined;
	}

	// ---- 会話の取り寄せ ----------------------------------------------------------------------

	session(token: string): ParadisAgentChatSession {
		let session = this.sessions.get(token);
		if (session === undefined) {
			session = new ParadisAgentChatSession(token, this.source, this.logService);
			this.sessions.set(token, session);
			const watch = new DisposableStore();
			const header = watch.add(new ParadisAgentChatHeaderWatch(session));
			// 購読も見張りと一緒に捨てる（捨てないと会話の写しを捨てた後も残る）
			watch.add(header.onDidChange(() => {
				const instanceId = this.paneTokenService.getInstanceForToken(token);
				if (instanceId !== undefined) {
					this._onDidChangeHeader.fire(instanceId);
				}
			}));
			this.headerWatches.set(token, watch);
		}
		return session;
	}

	headerState(instanceId: number): IParadisAgentChatHeaderState | undefined {
		const token = this.tokenFor(instanceId);
		return token === undefined ? undefined : paradisAgentChatHeaderState(this.session(token).state);
	}

	setHeaderHidden(instanceId: number): IDisposable {
		return this.headerHides.hide(instanceId, this.tokenFor(instanceId));
	}

	isHeaderHidden(instanceId: number): boolean {
		return this.headerHides.isHidden(instanceId);
	}

	private pruneSessions(): void {
		const live = new Set(this.paneTokenService.listPaneTokens().map(entry => entry.token));
		for (const token of [...this.sessions.keys()]) {
			if (!live.has(token)) {
				this.headerWatches.deleteAndDispose(token);
				this.sessions.deleteAndDispose(token);
				this.drafts.delete(token);
				this.histories.delete(token);
				this.commandCache.delete(token);
				this.cardStateByToken.delete(token);
				this.input.forget(token);
			}
		}
	}

	/**
	 * このウィンドウのペインを「見ている」と中継へ知らせる。チャット表示を開いていないペインも含める
	 * （開く前に出た質問のカードも、開いたときに出せるように。中継はセッションの確定したペインだけを扱う）。
	 */
	private renewWatch(): void {
		// 設定がオフでも、控えたペイン（Bot の会話）は見張る（見張らないと吹き出しが更新されない）
		const tokens = paradisAgentChatWatchedTokens(this.enabled, this.paneTokenService.listPaneTokens(), this.pinnedInstances);
		const visible = [...this.visibleTokens()];
		this.source.watchAgentChat(this.watcherId, tokens, visible).catch(error => this.logService.trace('[paradisAgentChat] watch failed', String(error)));
	}

	private visibleTokens(): Set<string> {
		const tokens = new Set<string>();
		for (const instanceId of this.chatModeInstances) {
			const token = this.tokenFor(instanceId);
			if (token !== undefined) {
				tokens.add(token);
			}
		}
		return tokens;
	}

	private refreshVisibleSessions(): void {
		for (const token of this.visibleTokens()) {
			void this.sessions.get(token)?.refresh();
		}
	}

	getFullText(token: string, epoch: string, rev: number): Promise<string | undefined> {
		return this.source.getAgentChatFullText(token, epoch, rev);
	}

	getImage(token: string, epoch: string, rev: number, index: number): Promise<IParadisAgentChatImageData | undefined> {
		return this.source.getAgentChatImage(token, epoch, rev, index);
	}

	createDictation(target: IParadisAgentChatDictationTarget): IParadisAgentChatDictation {
		return this.instantiationService.createInstance(ParadisAgentChatDictation, target);
	}

	async pickFiles(): Promise<readonly string[] | undefined> {
		const remoteAuthority = this.environmentService.remoteAuthority;
		const uris = await this.fileDialogService.showOpenDialog(paradisAgentChatAttachDialogOptions(remoteAuthority, localize('paradisAgentChat.attachTitle', "エージェントに添えるファイル")));
		return uris === undefined ? undefined : paradisAgentChatAttachPaths(uris, remoteAuthority);
	}

	getCommands(token: string): Promise<readonly IParadisAgentChatCommand[]> {
		const cached = this.commandCache.get(token);
		if (cached !== undefined && Date.now() - cached.at < COMMAND_CACHE_TTL) {
			return cached.promise;
		}
		const promise = this.source.getAgentChatCommands(token).catch(() => []);
		this.commandCache.set(token, { at: Date.now(), promise });
		return promise;
	}

	// ---- 入力欄 ------------------------------------------------------------------------------

	getSendKey(): ParadisAgentChatSendKey {
		return this.configurationService.getValue<string>(PARADIS_AGENT_CHAT_SEND_KEY_SETTING) === 'modEnter' ? 'modEnter' : 'enter';
	}

	getDraft(token: string): string {
		return this.drafts.get(token) ?? '';
	}

	setDraft(token: string, text: string): void {
		if (text.length > 0) {
			this.drafts.set(token, text);
		} else {
			this.drafts.delete(token);
		}
	}

	getHistory(token: string): readonly string[] {
		return this.histories.get(token) ?? [];
	}

	getToggleKeybindingLabel(): string | undefined {
		return this.keybindingService.lookupKeybinding(PARADIS_AGENT_CHAT_TOGGLE_COMMAND)?.getLabel() ?? undefined;
	}

	cardStates(token: string): IParadisAgentChatCardStates {
		let states = this.cardStateByToken.get(token);
		if (states === undefined) {
			states = { questions: new Map(), approvals: new Map(), composer: { sending: false }, openGroups: new Set() };
			this.cardStateByToken.set(token, states);
		}
		return states;
	}

	showTerminal(instanceId: number): void {
		this.setChatMode(instanceId, false, true);
	}

	isDialogOpen(token: string): Promise<boolean | undefined> {
		return this.source.isAgentChatDialogOpen?.(token) ?? Promise.resolve(undefined);
	}

	readChoiceMenu(instanceId: number): IParadisAgentChoiceMenu | undefined {
		const instance = this.terminalService.getInstanceFromId(instanceId);
		return instance === undefined || instance.isDisposed ? undefined : paradisAgentChoiceMenu(paradisVisibleTerminalText(instance));
	}

	// ---- ターミナルへの入力（ParadisAgentChatInput） ---------------------------------------------

	/** 入力先のターミナル。タブが閉じた・ペインが別の会話に替わったなら undefined。 */
	private chatTerminal(instanceId: number, token: string): IParadisAgentChatTerminal | undefined {
		const instance = this.terminalService.getInstanceFromId(instanceId);
		if (instance === undefined || instance.isDisposed || this.tokenFor(instanceId) !== token) {
			return undefined;
		}
		let terminal = this.chatTerminals.get(instance);
		if (terminal === undefined) {
			terminal = paradisChatTerminalFor(instance, () => paradisAntigravityPaneStatus(this.agentStatusStore.getInstanceStatus(instance.instanceId), paradisLatestProgramStatus(instance.instanceId)));
			this.chatTerminals.set(instance, terminal);
		}
		return terminal;
	}

	private readonly chatTerminals = new WeakMap<ITerminalInstance, IParadisAgentChatTerminal>();

	async sendMessage(instanceId: number, token: string, text: string): Promise<string | undefined> {
		const early = await this.sendBeforeConversation(instanceId, token, text);
		// 会話の前に送った（''）なら送れた、文なら送れなかった理由
		const error = early !== undefined ? (early === '' ? undefined : early) : await this.input.sendMessage(instanceId, token, text);
		// 非同期の質問への返信（カードから送った決まった形の発言）は、入力欄の履歴に残さない
		if (error === undefined && paradisParseCodexAsyncReply(text) === undefined) {
			this.histories.set(token, paradisPushAgentChatHistory(this.getHistory(token), text, PARADIS_AGENT_CHAT_HISTORY_LIMIT));
		}
		return error;
	}

	/**
	 * いつもチャット表示にするペインで、会話がまだ見つからない（最初の指示なしで起こした Bot。最初の発言まで会話の記録が無い）
	 * ときの最初の 1 文。エージェントの入力欄の準備ができてから TUI へ送る。会話があるペインは undefined（いつもの経路で送る）。
	 * 送れたら `''`、送れなければ理由の文。
	 */
	private async sendBeforeConversation(instanceId: number, token: string, text: string): Promise<string | undefined> {
		if (!this.pinnedInstances.has(instanceId)) {
			return undefined;
		}
		const session = this.session(token);
		if (session.state === undefined) {
			await session.refresh();
		}
		if (session.state !== undefined) {
			return undefined;
		}
		const value = paradisBuildPresetInsertText(text, true);
		if (value === undefined) {
			return localize('paradisAgentChat.errorEmpty', "送る文がありません");
		}
		const terminal = () => this.chatTerminal(instanceId, token);
		const probe = () => {
			const current = terminal();
			const instance = this.terminalService.getInstanceFromId(instanceId);
			const buffer = instance?.xterm?.raw.buffer.active;
			if (current === undefined || instance === undefined || buffer === undefined) {
				return undefined;
			}
			// Claude Code の `❯` か Codex の `›` の入力欄が空で見えているときだけ送る（どちらでも無ければ分からない）
			const claude = paradisClaudeComposerState(buffer);
			const composer = claude !== 'unknown' ? claude : paradisCodexComposerState(buffer);
			return { foreground: current.foreground(), composer, choiceMenu: this.readChoiceMenu(instanceId) !== undefined };
		};
		const ready = await paradisWaitForAgentFirstInput(probe);
		const target = terminal();
		if (!ready || target === undefined) {
			// 文は入力欄に残る（送れなかったので消さない）
			return localize('paradisAgentChat.errorFirstInputNotReady', "ターミナルで操作が要ります。初回設定や確認の画面で止まっていないか確かめてください");
		}
		// 貼る直前は入力欄が空で受け付ける状態か、Enter の直前は（貼った文で入力欄はもう空ではないので）選択画面が出ていないかを見直す
		let pasted = false;
		const validate = async () => {
			const state = probe();
			if (terminal() !== target || state === undefined) {
				return false;
			}
			const ok = pasted ? state.foreground === 'agent' && !state.choiceMenu : paradisAgentReadyForFirstInput(state);
			pasted = true;
			return ok;
		};
		const outcome = await paradisSendAgentMessageToTui(value, (value, execute, bracketedPasteMode) => target.sendText(value, execute ?? false, bracketedPasteMode), validate);
		return outcome.executed ? '' : localize('paradisAgentChat.errorChanged', "送る前にターミナルの状態が変わりました");
	}

	sendMessageToPane(instanceId: number, text: string): Promise<string | undefined> {
		return paradisSendToAgentPane(this.tokenFor(instanceId), text, (token, value) => this.sendMessage(instanceId, token, value));
	}

	answerQuestions(instanceId: number, token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined> {
		return this.input.answerQuestions(instanceId, token, group, answers);
	}

	answerApproval(instanceId: number, token: string, interactionId: string, choiceId: string, denyMessage?: string): Promise<string | undefined> {
		return this.input.answerApproval(instanceId, token, interactionId, choiceId, undefined, denyMessage);
	}

	async askApprovalDenyMessage(): Promise<string | undefined> {
		const message = await this.quickInputService.input({
			title: localize('paradisAgentChat.denyWithMessageTitle', "指示して拒否"),
			placeHolder: localize('paradisAgentChat.denyWithMessagePlaceholder', "代わりにどうしてほしいかを書いてください"),
			// 長い指示を書いている途中でフォーカスが外れても、書いた文を消さない
			ignoreFocusLost: true,
			validateInput: async value => value.length > PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT
				? localize('paradisAgentChat.denyWithMessageTooLong', "{0} 文字までにしてください", PARADIS_AGENT_APPROVAL_DENY_MESSAGE_LIMIT)
				: undefined,
		});
		return message !== undefined && message.trim().length > 0 ? message : undefined;
	}

	answerCodexQuestion(instanceId: number, token: string, callId: string, choices: readonly number[]): Promise<string | undefined> {
		return this.input.answerCodexQuestion(instanceId, token, callId, choices);
	}

	answerCodexPlanMenu(instanceId: number, token: string, option: IParadisCodexPlanMenuOption): Promise<string | undefined> {
		return this.input.answerCodexPlanMenu(instanceId, token, option);
	}
}

/** ITerminalInstance を、チャットの入力が使う形へ写す。 */
function paradisChatTerminalFor(instance: ITerminalInstance, agentStatus: () => ParadisAgentStatus | undefined): IParadisAgentChatTerminal {
	return {
		agentStatus,
		sendText: (text, shouldExecute, bracketedPasteMode) => instance.sendText(text, shouldExecute, bracketedPasteMode),
		readScreen: () => paradisVisibleTerminalText(instance),
		foreground: () => {
			// 前面のプロセス名（pty host が知らせる）で判断する。シェルなら、エージェントは終わっている。
			// 別名・ラッパー（`cc`・`npx`・`env FOO=1 claude`）でもシェル以外なら通し、再読み込みの後も効く。
			// Codex は終了を知らせる hook が無いので、これが終了後の送信を止める唯一の手がかり。
			const processName = instance.processName.trim();
			if (processName.length > 0) {
				return paradisIsShellProcessName(processName) ? 'shell' : 'agent';
			}
			// プロセス名が分からないときは、シェル統合の入力待ちを見る。
			const detection = instance.capabilities.get(TerminalCapability.CommandDetection);
			if (detection?.promptInputModel.state === PromptInputState.Input) {
				return 'shell';
			}
			return 'unknown';
		},
		bracketedPasteMode: () => instance.xterm?.raw.modes.bracketedPasteMode === true,
	};
}

/** サービスを起動時に作る（コマンドは accessor からサービスを引く）。 */
class ParadisAgentChatStartup implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisAgentChat';
	constructor(@IParadisAgentChatService _service: IParadisAgentChatService) { }
}

registerSingleton(IParadisAgentChatService, ParadisAgentChatController, InstantiationType.Delayed);
registerWorkbenchContribution2(ParadisAgentChatStartup.ID, ParadisAgentChatStartup, WorkbenchPhase.AfterRestored);

const chatToggleWhen = ContextKeyExpr.and(
	ActiveEditorContext.isEqualTo(terminalEditorId),
	ContextKeyExpr.or(PARADIS_AGENT_CHAT_AVAILABLE, PARADIS_AGENT_CHAT_ACTIVE),
);

registerAction2(class ParadisToggleAgentChatAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_AGENT_CHAT_TOGGLE_COMMAND,
			title: localize2('paradisAgentChat.toggle', "チャット表示の切り替え"),
			icon: Codicon.commentDiscussion,
			f1: true,
			precondition: chatToggleWhen,
			toggled: PARADIS_AGENT_CHAT_ACTIVE,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyJ,
				// 下部パネルのターミナルにフォーカスがあるときは受けない（アクティブなエディタのタブを切り替えてしまうため）。
				when: ContextKeyExpr.and(chatToggleWhen, ContextKeyExpr.or(TerminalContextKeys.focus.negate(), TerminalContextKeys.editorFocus)),
				// 検索ビューの「クエリ詳細の切り替え」と同じキー。あちらは検索にフォーカスがあるときだけ効くので、
				// ターミナルタブを選んでいる間だけこちらが受ける。
				weight: KeybindingWeight.WorkbenchContrib + 1,
			},
			menu: [MenuId.EditorTitle, MenuId.CompactWindowEditorTitle].map(id => ({
				id,
				group: 'navigation',
				order: -20,
				when: chatToggleWhen,
			})),
		});
	}

	run(accessor: ServicesAccessor, context?: unknown): void {
		accessor.get(IParadisAgentChatService).toggleFromCommand(context);
	}
});
