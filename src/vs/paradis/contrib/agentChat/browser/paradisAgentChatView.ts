/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エディタエリアのターミナルタブの中身を覆って出す、チャット表示（Q31 案A）。
//
// 描くのは中継から写した会話（ParadisAgentChatSession）だけで、ターミナルは裏で動き続ける。
// 画面の部品は Para Code 側で作る（Q30 案A）。VS Code のチャット部品は借りない。

import { $, addDisposableListener, append, clearNode, EventType, getWindow, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { DataTransfers } from '../../../../base/browser/dnd.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout, IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Action, IAction, toAction } from '../../../../base/common/actions.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { CodeDataTransfers, containsDragType, getPathForFile, LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { DraggedEditorGroupIdentifier, DraggedEditorIdentifier } from '../../../../workbench/browser/dnd.js';
import { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';
import { IParadisAgentChatGuide, IParadisAgentChatImage, PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING, IParadisAgentChatImageData, IParadisAgentChatMessage, IParadisAgentInteraction, IParadisAgentLiveState } from '../common/paradisAgentChat.js';
import { IParadisAgentApprovalOperation, IParadisApprovalSection, paradisApprovalContent, paradisApprovalPreview, PARADIS_APPROVAL_PREVIEW_SECTIONS } from '../common/paradisAgentApprovalOperation.js';
import { paradisAgentChatImagesToLinks } from '../common/paradisAgentChatMarkdown.js';
import { paradisAgentChatTimeLabel, paradisAgentChatUsageCacheDetail, paradisAgentChatUsageLabel } from '../common/paradisAgentChatTime.js';
import { paradisAppendAgentLogoSvg } from './paradisAgentChatFace.js';
import { paradisAgentDescriptor } from '../common/paradisAgentDescriptor.js';
import { IParadisAgentChatState } from '../common/paradisAgentChatState.js';
import { IParadisAgentChatEditDiff, paradisAgentChatEditDiff, paradisBuildAgentChatItems, paradisPendingCodexQuestion, paradisDescribeAgentChatTool, paradisFileWritePaths, paradisGroupAgentChatItems, paradisIsFailedToolResult, paradisIsFileWriteTool, paradisIsPendingApprovalItem, paradisIsPendingQuestionItem, paradisIsSubagentToolItem, paradisNormalizeAgentToolText, paradisPathBasename, paradisSummarizeAgentChatGroup, ParadisAgentChatEntry, ParadisAgentChatItem } from '../common/paradisAgentChatTimeline.js';
import { paradisAgentChatButton } from './paradisAgentChatButton.js';
import { paradisAppendVisibleText } from './paradisAgentChatVisibleText.js';
import { IParadisAgentChoiceMenu } from '../../agentIde/common/paradisAgentChoiceMenu.js';
import { IParadisCodexPendingQuestion, IParadisCodexPlanMenuOption, paradisCodexPendingQuestion, paradisCodexPlanMenuLabel } from '../common/paradisCodexChoiceKeys.js';
import { IParadisAgentChatComposerHost, ParadisAgentChatComposer } from './paradisAgentChatComposer.js';
import { IParadisAgentChatAsyncDrafts, paradisAsyncQuestionsSignature, paradisBuildAsyncReplyFromDrafts, paradisGroupAsyncQuestions, paradisNewAgentChatAsyncDrafts, paradisRenderAsyncQuestionCard, paradisRenderQuestionReplies } from './paradisAgentChatAsyncQuestions.js';
import { ParadisAgentChatSession } from './paradisAgentChatSession.js';
import { ParadisAgentChatDraftInsert } from '../common/paradisAgentChatComposerLogic.js';
import { paradisAgentChatHeaderState } from '../common/paradisAgentChatHeader.js';
import { IParadisHumanAskService } from '../../humanAsk/common/paradisHumanAsk.js';
import { IParadisAgentChatPersona } from './paradisAgentChatService.js';
import { ParadisInboxAskDialog } from '../../notificationInbox/browser/paradisNotificationInboxAskDialog.js';
import { paradisInboxAskRefusedText } from '../../notificationInbox/common/paradisNotificationInboxAsk.js';
import { PARADIS_AGENT_CHAT_LEDGER_LINGER_MS, PARADIS_AGENT_CHAT_LEDGER_SHIFT_GUARD_MS, paradisAgentChatLedgerAsks } from '../common/paradisAgentChatLedgerAsks.js';
import { IParadisAgentChatLedgerAskCardHost, IParadisAgentChatLedgerAskCardState, paradisRenderAgentChatLedgerAskCard } from './paradisAgentChatLedgerAskCard.js';

/** チャット表示が呼び出し側（electron-browser の contribution）へ求めるもの。 */
export interface IParadisAgentChatViewHost extends IParadisAgentChatComposerHost {
	/** ペインの会話の写し（同じトークンなら同じものを返す）。 */
	session(token: string): ParadisAgentChatSession;
	sendMessage(instanceId: number, token: string, text: string): Promise<string | undefined>;
	answerQuestions(instanceId: number, token: string, group: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<string | undefined>;
	answerApproval(instanceId: number, token: string, interactionId: string, choiceId: string, denyMessage?: string): Promise<string | undefined>;
	/** 拒否に添える指示を利用者に書いてもらう（取り消したら undefined）。無ければ「指示して拒否」を出さない。 */
	askApprovalDenyMessage?(): Promise<string | undefined>;
	showTerminal(instanceId: number): void;
	getFullText(token: string, epoch: string, rev: number): Promise<string | undefined>;
	getImage(token: string, epoch: string, rev: number, index: number): Promise<IParadisAgentChatImageData | undefined>;
	/** ⌘⇧J の表示名（キー割り当てを変えていればその表示）。 */
	getToggleKeybindingLabel(): string | undefined;
	/** ペインごとのカードの状態（同じペインなら同じものを返す）。 */
	cardStates(token: string): IParadisAgentChatCardStates;
	/** 「聞く・答える」の台帳。あれば、そのペインのボード・Bot の問いを会話の流れにカードで出す。 */
	readonly humanAsk?: IParadisHumanAskService;
	readonly onDidChangeSettings: Event<void>;
	/** ペインの画面に出ている Codex の選択画面（「Implement this plan?」など）。無ければ undefined。省けば帯を出さない。 */
	readChoiceMenu?(instanceId: number): IParadisAgentChoiceMenu | undefined;
	/** Codex の TUI の質問（`request_user_input`）に答える（ParadisAgentChatInput.answerCodexQuestion）。省けば帯でターミナルへ案内する。 */
	answerCodexQuestion?(instanceId: number, token: string, callId: string, choices: readonly number[]): Promise<string | undefined>;
	/** Codex の「Implement this plan?」で選ぶ（ParadisAgentChatInput.answerCodexPlanMenu）。省けば帯でターミナルへ案内する。 */
	answerCodexPlanMenu?(instanceId: number, token: string, option: IParadisCodexPlanMenuOption): Promise<string | undefined>;
	/** PC の Claude Code で画面（/model など）が開いているか。分からなければ undefined。省けば聞かない。 */
	isDialogOpen?(token: string): Promise<boolean | undefined>;
	/** 会話が見つかるまで出す案内（Bot の会話のペインなど）。省けば今までどおりの文だけ。 */
	chatGuide?(instanceId: number): IParadisAgentChatGuide | undefined;
	/** {@link chatGuide} が変わったペイン。 */
	readonly onDidChangeGuide?: Event<number>;
	/** ペインの持ち主（Bot）の顔と、Para Code が送った指示の見分け。省けばエージェントのロゴと、すべての発言をそのまま出す。 */
	chatPersona?(instanceId: number): IParadisAgentChatPersona | undefined;
	/** {@link chatPersona} が変わったペイン。 */
	readonly onDidChangePersona?: Event<number>;
	/**
	 * 動いていない会話を読むだけの写し（眠った Bot の会話）。最後の待っている質問・エージェントの終了を「待っている」と見なさず、
	 * 入力欄を止めず、「ターミナルを開く」の帯も出さない（送ると呼ぶ側が起こす）。
	 */
	readonly readOnly?: boolean;
	/** 答えをターミナルではなく会話へ直に返す（構造化した会話）。カードの添え書きをターミナル向けにしない。 */
	readonly answersWithoutTerminal?: boolean;
}

/** 帯から Codex へ送れなかった（呼び出しが失敗した）ときの文。 */
const CODEX_CHOICE_SEND_ERROR = () => localize('paradisAgentChat.errorSend', "ターミナルへ送れませんでした");

/** 帯で答えている Codex の質問の、問いごとの選択と、送っている最中か。 */
interface IParadisCodexQuestionDraft {
	readonly callId: string;
	readonly choices: (number | undefined)[];
	step: number;
	sending: boolean;
}

/** 持ち主（Bot）が描いた顔の印（様子が変わったら描き直す）。 */
const PERSONA_FACE_CLASS = 'paradis-agent-chat-face-persona';
/** 持ち主が描いた顔を覚えておく数がこれを超えたら、外れた顔を忘れる。 */
const PERSONA_FACE_PRUNE_SIZE = 200;
/** 差分カードで最初から見せる行数。超えた分は「すべて表示」で開く。 */
const DIFF_PREVIEW_ROWS = 14;
/** ツールの出力を展開したときに見せる上限（文字数）。長い出力は全文の取り寄せで読む。 */
const TOOL_DETAIL_PREVIEW_CHARS = 4000;
/** チャットから / で始まる文を送ってから、Claude Code の画面が開いたかを聞くまで（mod の送信の見届けと同じ 1.5 秒）。 */
const PANEL_CHECK_AFTER_SEND_MS = 1500;
/** 帯を出している間に、画面がまだ開いているかを聞き直す間隔（秒）。モバイルの帯（2 秒）より少し長くし、mod への問い合わせを重ねない。 */
const PANEL_RECHECK_TICKS = 3;
/** 最下部にいるとみなす余白。この範囲にいれば、新しい発言で最下部へ追従する。 */
const STICK_TO_BOTTOM_THRESHOLD = 48;
/** 生成中の返答を描き直す最短の間隔。本文が伸びるたびに全文の Markdown を描き直さないよう間引く。 */
const LIVE_TEXT_RENDER_INTERVAL_MS = 100;
/** 取り寄せた画像を覚えておく上限（base64 の文字数の合計。同じ画像を描き直すたびに取りに行かない）。 */
const IMAGE_CACHE_CHARS = 24 * 1024 * 1024;
/** 取り寄せた全文を覚えておく上限（中継の保持と同じ件数・大きさ）。 */
const FULL_TEXT_CACHE_ENTRIES = 40;
const FULL_TEXT_CACHE_CHARS = 2 * 1024 * 1024;
/** 閉じたまとまりの下に出す増減を覚えておく、ツールの呼び出しの数。 */
const EDIT_COUNT_CACHE_ENTRIES = 500;
/** 差分の全文を自動で取り寄せるのは、最後からこの数の行まで。 */
const RECENT_ITEM_COUNT = 20;

/** 閉じたまとまりの下に出す、書き換えたファイル 1 つ（増えた行・減った行は、入力の全文が読めたときだけ）。 */
interface IParadisAgentChatFileChange {
	readonly path: string;
	readonly added?: number;
	readonly removed?: number;
}

interface IRenderedItem {
	readonly element: HTMLElement;
	readonly signature: string;
	readonly store: DisposableStore;
}

/** 質問カードの入力途中の状態（描き直しても、表示を切り替えても失わないよう、呼び出し側に持たせる）。 */
export interface IParadisAgentChatQuestionDraft {
	step: number;
	readonly answers: (ParadisAgentQuestionAnswer | undefined)[];
	readonly multi: Map<number, Set<number>>;
	readonly other: Map<number, string>;
	sending: boolean;
	/** 送り終えた。TUI が消費して質問が消えるまで、もう一度は送らせない。 */
	sent: boolean;
	error?: string;
}

/** 許可の確認カードの、送っている・送った・送れなかった状態。 */
export interface IParadisAgentChatApprovalCardState {
	readonly sending: boolean;
	readonly sent?: boolean;
	readonly error?: string;
}

/** ペインごとのカードの状態。表示の切り替え・タブの切り替えで消えないよう、呼び出し側が持つ。 */
export interface IParadisAgentChatCardStates {
	readonly questions: Map<string, IParadisAgentChatQuestionDraft>;
	readonly approvals: Map<string, IParadisAgentChatApprovalCardState>;
	/** 入力欄から送っている最中か。 */
	readonly composer: { sending: boolean };
	/** 読んでいた位置（別のペインへ切り替えて戻ったときに戻す）。 */
	scroll?: { readonly top: number; readonly stick: boolean };
	/** 開いているツールのまとまり（`<epoch>:<まとまりの鍵>`）。既定は畳む。 */
	readonly openGroups: Set<string>;
	/** Codex の非同期の質問のカードの状態（初めて使うときに作る）。 */
	asyncQuestions?: IParadisAgentChatAsyncDrafts;
}

export class ParadisAgentChatView extends Disposable {

	private readonly _onDidRequestTerminal = this._register(new Emitter<void>());
	readonly onDidRequestTerminal = this._onDidRequestTerminal.event;
	/** 帯の「ターミナルを開く」で開いた（選択画面が消えたらチャット表示へ戻してよい）。 */
	private readonly _onDidRequestTerminalForChoice = this._register(new Emitter<void>());
	readonly onDidRequestTerminalForChoice = this._onDidRequestTerminalForChoice.event;

	readonly element: HTMLElement;
	/** 見出しの顔（エージェントのロゴ。作業中・あなたの番で動く）。Bot の会話では出さない（発言ごとに Bot の顔を出す）。 */
	private readonly headerFace: HTMLElement;
	private readonly headerAgent: HTMLElement;
	private readonly headerModel: HTMLElement;
	private readonly headerStatus: HTMLElement;
	private readonly backAction: Action;
	/** 「手順をすべて開く / 閉じる」（モバイルの「ツール」の切り替えと同じ）。手順を閉じておく設定のときだけ見せる。 */
	private readonly stepsAction: Action;
	private readonly stepsBar: HTMLElement;
	/** すべての手順を開いているか。まとまりを 1 つずつ閉じたものは `closedGroups` に覚え、そちらが勝つ。 */
	private allStepsOpen = false;
	private readonly closedGroups = new Set<string>();
	private readonly scroller: HTMLElement;
	private readonly list: HTMLElement;
	private readonly notice: HTMLElement;
	private readonly liveElement: HTMLElement;
	/** 入力欄の真上の、答えを待っているカードの置き場（{@link updateTray}）。 */
	private readonly tray: HTMLElement;
	private readonly trayHeader: HTMLElement;
	/** 会話の中の、待っている許可・質問のカード（会話の元の位置には 1 行の印だけを残す）。 */
	private readonly trayPending: HTMLElement;
	private readonly trayRendered = new Map<string, IRenderedItem>();
	/** 前に見た台帳のカードの画面の上の位置（動いたらボタンを少しの間効かせない）。 */
	private ledgerTop: number | undefined;
	private readonly fallbackCard: HTMLElement;
	/** 吹き出しで扱えない画面（Codex の選択画面）が出ている間の、入力欄の上の帯。 */
	private readonly terminalBand: HTMLElement;
	private terminalBandSignature = '';
	/** 帯で答えている Codex の質問の、問いごとの選択（呼び出しの id ごと）と送っている最中か。 */
	private codexQuestionDraft: IParadisCodexQuestionDraft | undefined;
	/** 帯で「Implement this plan?」を選んで送っている最中のペイン。 */
	private codexPlanMenuSendingToken: string | undefined;
	/** 帯から送れなかった Codex の質問（途中まで打った問いは画面で進んでいることがあるので、選び直させずにターミナルへ案内する）。 */
	private codexQuestionFailedCallId: string | undefined;
	private choiceMenu: IParadisAgentChoiceMenu | undefined;
	/** PC の Claude Code で開いている画面（mod に聞いた答え）。分からない・閉じているなら undefined。 */
	private panel: { readonly command?: string } | undefined;
	/** 帯に Claude Code の画面を出しているか（送れない理由に使う）。 */
	private panelShown = false;
	private panelAsking = false;
	/** 開いたときに聞こうとしたが会話がまだ読めていなかった。読めたら聞く。 */
	private panelAskWhenLoaded = false;
	/** チャットから最後に送ったスラッシュコマンドの名前（帯の題に使う）。 */
	private panelCommand: string | undefined;
	private panelTicks = 0;
	private readonly panelAfterSend = this._register(new MutableDisposable());
	/** Codex の非同期の質問のカード（承認・質問の枠とは別に、答えるまで残る）。 */
	private readonly asyncCard: HTMLElement;
	/** 台帳（humanAsk）のボード・Bot の問いのカード。 */
	private readonly ledgerCard: HTMLElement;
	private readonly ledgerStore = this._register(new DisposableStore());
	private readonly ledgerStates = new Map<string, IParadisAgentChatLedgerAskCardState>();
	private readonly ledgerDialog = this._register(new MutableDisposable<ParadisInboxAskDialog>());
	/** 待っている間にカードで出した問い（答えられたら「回答済み」として少し残す）。 */
	private readonly ledgerShownWaiting = new Set<string>();
	/** 「回答済み」として残している問いと、外すまでの時計。 */
	private readonly ledgerLingering = this._register(new DisposableMap<string>());
	private ledgerOrder = '';
	/** この時刻までは、カードの答えを送るボタンを効かせない（受信箱と同じ守り）。 */
	private ledgerGuardUntil = 0;
	private readonly jumpButton: HTMLButtonElement;
	private readonly composer: ParadisAgentChatComposer;

	private instanceId: number | undefined;
	/** 持ち主が描いた顔（様子が変わったら、この顔だけを描き直す）。 */
	private readonly personaFaces = new Set<HTMLElement>();
	private token: string | undefined;
	private session: ParadisAgentChatSession | undefined;
	private readonly sessionListener = this._register(new MutableDisposable());
	private readonly rendered = new Map<string, IRenderedItem>();
	/** 描いた単位の、開閉の行（作り直したときにフォーカスを移す先）。 */
	private readonly toggleRows = new WeakMap<HTMLElement, HTMLButtonElement>();
	private readonly expanded = new Set<string>();
	/** ファイルを書き換えたツールの、ファイルごとの増えた行・減った行（閉じたまとまりの下に出す）。鍵は fullTextKey。 */
	private readonly editCounts = new Map<string, readonly IParadisAgentChatFileChange[]>();
	private readonly fullTexts = new Map<string, string>();
	private fullTextChars = 0;
	private readonly pendingFullTexts = new Set<string>();
	/** 取り寄せたが保持期限を過ぎていた全文。 */
	private readonly missingFullTexts = new Set<string>();
	/** 画面の最後の方の行（差分の全文を自動で取り寄せる範囲）。 */
	private recentKeys = new Set<string>();
	/** 取り寄せた画像（data URI）。合計の文字数に上限を置き、古いものから捨てる。 */
	private readonly images = new Map<string, string>();
	private imageChars = 0;
	/** 一度取り寄せ終えた画像（捨てた後に自動で取り直して、取り直すたびに別の画像を捨て続けないため）。 */
	private readonly settledImages = new Set<string>();
	private readonly pendingImages = new Set<string>();
	private readonly emptyCardStates: IParadisAgentChatCardStates = { questions: new Map(), approvals: new Map(), composer: { sending: false }, openGroups: new Set() };
	private liveClock: HTMLElement | undefined;
	private readonly liveMarkdown = this._register(new MutableDisposable<IDisposable>());
	private readonly fallbackStore = this._register(new DisposableStore());
	private readonly terminalBandStore = this._register(new DisposableStore());
	private readonly asyncStore = this._register(new DisposableStore());
	private lastLiveSignature = '';
	/** 生成中の返答を描いている間、その返答の startedAt。同じ返答の本文が伸びただけなら描き直しを間引く。 */
	private liveTextStartedAt: number | undefined;
	private liveTextRenderedAt = Number.NEGATIVE_INFINITY;
	/** 間引いた生成中の返答を、間隔が空いたところで最新の本文で描く。 */
	private readonly liveTextScheduler = this._register(new RunOnceScheduler(() => {
		this.liveTextRenderedAt = Number.NEGATIVE_INFINITY;
		this.render();
	}, LIVE_TEXT_RENDER_INTERVAL_MS));
	private renderedEpoch: string | undefined;
	/** 送れなかった理由を出したときの会話の状態。状態が変わったら理由を消す。 */
	private errorStateSignature: string | undefined;
	private stickToBottom = true;
	private lastScrollTop = 0;
	private visible = false;
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 0));
	/** 発言の顔のうち、今の様子を表す 1 つ（いちばん新しいもの）を決め直す（描いた発言が画面へ付いた後に）。 */
	private readonly personaFaceScheduler = this._register(new RunOnceScheduler(() => this.refreshPersonaFaces(false), 0));
	private readonly ticker = this._register(new IntervalTimer());

	constructor(
		container: HTMLElement,
		private readonly host: IParadisAgentChatViewHost,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IHoverService private readonly hoverService: IHoverService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		// 手順を閉じておくかを切り替えたら、まとまりを組み直す。
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING)) {
				this.renderScheduler.schedule();
			}
		}));
		this.element = append(container, $('.paradis-agent-chat.paradis-focus-none'));
		this.element.style.display = 'none';
		this._register(toDisposable(() => this.element.remove()));
		this._register(toDisposable(() => {
			for (const item of this.rendered.values()) {
				item.store.dispose();
			}
			this.rendered.clear();
			for (const item of this.trayRendered.values()) {
				item.store.dispose();
			}
			this.trayRendered.clear();
		}));
		// 本文をクリックしたときもエディタグループへフォーカスが移るよう、フォーカスを受けられるようにする
		// （受けられないと、分割した隣のグループのシェルにフォーカスが残り、打った文字がそちらへ入る）。
		this.element.tabIndex = -1;
		// 下のターミナルのエディタは、エディタ全体の mousedown / contextmenu でターミナルのクリック動作
		// （右クリックでの貼り付け・ターミナルのメニュー）を行う。チャットの上の操作をそこへ流さない。
		for (const type of [EventType.MOUSE_DOWN, EventType.MOUSE_UP]) {
			this._register(addDisposableListener(this.element, type, e => e.stopPropagation()));
		}
		this._register(addDisposableListener(this.element, EventType.CONTEXT_MENU, e => this.showContextMenu(e)));
		// ターミナルはドロップされたファイルのパスを TUI へ入れる。見えていない TUI に入らないよう
		// 止めて、チャットの入力欄へ入れる。
		// ファイルのドラッグだけを受ける。エディタのタブ・グループ・ターミナルのタブのドラッグは親へ流し、
		// エディタの分割や移動をそのまま使えるようにする。
		for (const type of [EventType.DRAG_ENTER, EventType.DRAG_OVER, EventType.DRAG_LEAVE]) {
			this._register(addDisposableListener(this.element, type, (e: DragEvent) => {
				if (!paradisIsFileDrag(e)) {
					return;
				}
				e.stopPropagation();
				e.preventDefault();
				if (e.dataTransfer) {
					e.dataTransfer.dropEffect = 'copy';
				}
			}));
		}
		this._register(addDisposableListener(this.element, EventType.DROP, (e: DragEvent) => this.onDrop(e)));

		const header = append(this.element, $('.paradis-agent-chat-header'));
		this.headerFace = append(header, $('span.paradis-agent-chat-header-face'));
		this.headerFace.setAttribute('aria-hidden', 'true');
		this.headerFace.style.display = 'none';
		this.headerAgent = append(header, $('span.paradis-agent-chat-header-agent'));
		this.headerModel = append(header, $('span.paradis-agent-chat-header-model'));
		this.headerStatus = append(header, $('span.paradis-agent-chat-header-status'));
		append(header, $('span.paradis-agent-chat-header-spacer'));
		this.stepsAction = this._register(new Action('paradisAgentChat.toggleSteps', '', '', true, async () => this.toggleAllSteps()));
		this.stepsBar = append(header, $('.paradis-agent-chat-steps-toggle'));
		this._register(new ActionBar(this.stepsBar)).push(this.stepsAction, { icon: true, label: false });
		this.updateStepsAction();
		// ターミナルへ戻るのは本家のツールバーのアイコンのボタン。キーはホバーで見せる。
		this.backAction = this._register(new Action('paradisAgentChat.back', localize('paradisAgentChat.back', "ターミナルに戻る"), ThemeIcon.asClassName(Codicon.terminal), true, async () => this._onDidRequestTerminal.fire()));
		const backBar = this._register(new ActionBar(append(header, $('.paradis-agent-chat-back'))));
		backBar.push(this.backAction, { icon: true, label: false });

		const body = append(this.element, $('.paradis-agent-chat-body'));
		this.scroller = append(body, $('.paradis-agent-chat-scroll'));
		this.list = append(this.scroller, $('.paradis-agent-chat-list'));
		this.list.setAttribute('role', 'log');
		this.list.setAttribute('aria-live', 'polite');
		this.notice = append(this.list, $('.paradis-agent-chat-notice'));
		if (host.humanAsk !== undefined) {
			this._register(host.humanAsk.onDidChange(() => this.renderScheduler.schedule()));
		}
		this.liveElement = append(this.scroller, $('.paradis-agent-chat-list.paradis-agent-chat-live-holder'));
		this.jumpButton = append(body, $('button.paradis-agent-chat-jump')) as HTMLButtonElement;
		this.jumpButton.type = 'button';
		this.jumpButton.append(renderIcon(Codicon.arrowDown), $('span', undefined, localize('paradisAgentChat.jumpToLatest', "最新へ")));
		this._register(addDisposableListener(this.jumpButton, EventType.CLICK, () => this.scrollToBottom()));
		this._register(addDisposableListener(this.scroller, EventType.SCROLL, () => {
			// 隠れている間（display: none）に起きるスクロール位置の巻き戻しは、読んでいる位置の変化ではない。
			if (!this.visible || this.scroller.clientHeight === 0) {
				return;
			}
			this.stickToBottom = this.isAtBottom();
			this.lastScrollTop = this.scroller.scrollTop;
			this.jumpButton.classList.toggle('visible', !this.stickToBottom);
		}));
		// 分割やタブの切り替えで高さが変わっても、読んでいた位置に留まる（最下部なら最下部、途中ならその位置。
		// 隠れている間にスクロール位置が 0 へ巻き戻るので、そのままだと先頭へ飛ぶ）。
		const resizeObserver = new (getWindow(this.element).ResizeObserver)(() => {
			if (!this.visible || this.scroller.clientHeight === 0) {
				return;
			}
			if (this.stickToBottom) {
				this.scrollToBottom();
			} else if (this.scroller.scrollTop === 0 && this.lastScrollTop > 0) {
				this.scroller.scrollTop = this.lastScrollTop;
			}
			// 会話の欄の高さが変わった＝トレイの下の帯や入力欄が伸び縮みした。台帳のカードが動いたかを見る
			this.checkLedgerShift();
		});
		resizeObserver.observe(this.scroller);
		this._register(toDisposable(() => resizeObserver.disconnect()));

		// 答えを待っているもの（許可・質問・会話に無い承認・Codex の非同期の質問・ボードと Bot の問い）は、会話の途中や
		// 末尾に散らさず、入力欄の真上の 1 か所にまとめる（Q704 の決め 4）。会話のどこを読んでいても見える。
		this.tray = append(this.element, $('.paradis-agent-chat-tray'));
		this.tray.setAttribute('role', 'region');
		this.tray.setAttribute('aria-label', localize('paradisAgentChat.trayAria', "あなたの番"));
		this.tray.style.display = 'none';
		this.trayHeader = append(this.tray, $('.paradis-agent-chat-tray-header'));
		this.trayPending = append(this.tray, $('.paradis-agent-chat-tray-section.paradis-agent-chat-pending'));
		this.fallbackCard = append(this.tray, $('.paradis-agent-chat-tray-section.paradis-agent-chat-fallback'));
		this.asyncCard = append(this.tray, $('.paradis-agent-chat-tray-section.paradis-agent-chat-async'));
		this.ledgerCard = append(this.tray, $('.paradis-agent-chat-tray-section.paradis-agent-chat-ledger'));

		this.terminalBand = append(this.element, $('.paradis-agent-chat-terminal-band'));
		this.terminalBand.setAttribute('role', 'status');
		this.terminalBand.style.display = 'none';
		if (host.onDidChangeGuide !== undefined) {
			this._register(host.onDidChangeGuide(instanceId => {
				if (instanceId === this.instanceId) {
					this.renderScheduler.schedule();
				}
			}));
		}
		if (host.onDidChangePersona !== undefined) {
			this._register(host.onDidChangePersona(instanceId => {
				if (instanceId === this.instanceId) {
					this.redrawPersonaFaces();
					this.renderScheduler.schedule();
				}
			}));
		}
		this.composer = this._register(new ParadisAgentChatComposer(this.element, host));
		this._register(this.composer.onDidSubmit(text => this.submit(text)));
		this._register(host.onDidChangeSettings(() => {
			this.composer.refreshSettings();
			this.updateBackLabel();
		}));
		this.updateBackLabel();
	}

	private get questionDrafts(): Map<string, IParadisAgentChatQuestionDraft> {
		return this.token !== undefined ? this.host.cardStates(this.token).questions : this.emptyCardStates.questions;
	}

	private get approvalStates(): Map<string, IParadisAgentChatApprovalCardState> {
		return this.token !== undefined ? this.host.cardStates(this.token).approvals : this.emptyCardStates.approvals;
	}

	private get asyncDrafts(): IParadisAgentChatAsyncDrafts {
		const states = this.token !== undefined ? this.host.cardStates(this.token) : this.emptyCardStates;
		states.asyncQuestions ??= paradisNewAgentChatAsyncDrafts();
		return states.asyncQuestions;
	}

	private get openGroups(): Set<string> {
		return this.token !== undefined ? this.host.cardStates(this.token).openGroups : this.emptyCardStates.openGroups;
	}

	/**
	 * 右クリックのメニュー。ターミナルのメニューへは流さず、入力欄なら切り取り・コピー・貼り付け、
	 * 本文を選んでいればコピーを出す。
	 */
	private showContextMenu(e: MouseEvent): void {
		e.stopPropagation();
		e.preventDefault();
		const target = e.target;
		const input = isHTMLTextAreaElement(target) || (isHTMLInputElement(target) && target.type === 'text') ? target : undefined;
		const selection = this.element.ownerDocument.getSelection()?.toString() ?? '';
		const actions: IAction[] = [];
		if (input !== undefined) {
			const selected = input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
			const replaceSelection = (text: string) => {
				input.setRangeText(text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
				input.dispatchEvent(new InputEvent('input'));
			};
			actions.push(
				toAction({ id: 'paradisAgentChat.cut', label: localize('paradisAgentChat.cut', "切り取り"), enabled: selected.length > 0 && !input.disabled, run: async () => { await this.clipboardService.writeText(selected); replaceSelection(''); } }),
				toAction({ id: 'paradisAgentChat.copy', label: localize('paradisAgentChat.copy', "コピー"), enabled: selected.length > 0, run: () => this.clipboardService.writeText(selected) }),
				toAction({ id: 'paradisAgentChat.paste', label: localize('paradisAgentChat.paste', "貼り付け"), enabled: !input.disabled, run: async () => { replaceSelection(await this.clipboardService.readText()); input.focus(); } }),
			);
		} else if (selection.length > 0) {
			actions.push(toAction({ id: 'paradisAgentChat.copy', label: localize('paradisAgentChat.copy', "コピー"), run: () => this.clipboardService.writeText(selection) }));
		}
		if (actions.length === 0) {
			return;
		}
		const anchor = new StandardMouseEvent(getWindow(this.element), e);
		this.contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions });
	}

	/** ドロップされたファイルのパスを入力欄へ入れる（空白を含むものは引用符で囲む）。 */
	private onDrop(e: DragEvent): void {
		if (!paradisIsFileDrag(e)) {
			return;
		}
		e.stopPropagation();
		e.preventDefault();
		const data = e.dataTransfer;
		if (!data || !this.visible) {
			return;
		}
		const paths: string[] = [];
		try {
			const resources = data.getData(DataTransfers.RESOURCES);
			if (resources) {
				for (const value of JSON.parse(resources) as string[]) {
					const uri = URI.parse(value);
					paths.push(uri.scheme === Schemas.file ? uri.fsPath : uri.toString());
				}
			}
			const codeFiles = paths.length === 0 ? data.getData(CodeDataTransfers.FILES) : '';
			if (codeFiles) {
				paths.push(...(JSON.parse(codeFiles) as string[]));
			}
		} catch {
			// 形の違うデータは無視する
		}
		if (paths.length === 0) {
			for (const file of data.files) {
				const path = getPathForFile(file);
				if (path) {
					paths.push(path);
				}
			}
		}
		if (paths.length > 0) {
			this.composer.insertText(paths.map(path => /\s/.test(path) ? `"${path}"` : path).join(' '));
		}
	}

	/** 表示する対象のペインを差し替える。undefined なら隠す（ターミナルが見える）。 */
	setTarget(instanceId: number | undefined, token: string | undefined): void {
		const visible = instanceId !== undefined && token !== undefined;
		let restoreScrollTop: number | undefined;
		if (this.token !== token) {
			// 読んでいた位置をペインごとに覚え、戻ってきたら同じ位置から見せる（最下部へ飛ばさない）。
			if (this.token !== undefined) {
				this.host.cardStates(this.token).scroll = { top: this.visible && this.scroller.clientHeight > 0 ? this.scroller.scrollTop : this.lastScrollTop, stick: this.stickToBottom };
			}
			this.resetRendered();
			this.token = token;
			this.panel = undefined;
			this.panelCommand = undefined;
			this.panelAskWhenLoaded = false;
			this.panelAfterSend.clear();
			this.session = token !== undefined ? this.host.session(token) : undefined;
			this.sessionListener.value = this.session?.onDidChange(() => this.renderScheduler.schedule());
			const saved = token !== undefined ? this.host.cardStates(token).scroll : undefined;
			this.stickToBottom = saved?.stick ?? true;
			this.lastScrollTop = saved?.top ?? 0;
			restoreScrollTop = saved !== undefined && !saved.stick ? saved.top : undefined;
		}
		this.instanceId = instanceId;
		// 先に見える状態にしてから下書きを戻す（隠れたままでは入力欄の高さが測れず、複数行の下書きが 1 行に見える）。
		if (this.visible !== visible) {
			this.visible = visible;
			this.element.style.display = visible ? '' : 'none';
			if (visible) {
				this.ticker.cancelAndSet(() => {
					this.updateLiveClock();
					// 選択画面は hook も会話の記録も知らせないので、見えている間だけ毎秒画面を読む
					if (this.updateChoiceMenu(this.session?.state)) {
						this.render();
					}
					if (this.panel !== undefined && ++this.panelTicks % PANEL_RECHECK_TICKS === 0) {
						this.askPanel();
					}
				}, 1000);
			} else {
				this.ticker.cancel();
				this.liveTextScheduler.cancel();
			}
		}
		this.composer.setToken(visible ? token : undefined);
		// 送っている途中のペインへ戻ったら、送り終わるまで送れないままにする（二重に送らないため）。
		this.composer.setSending(visible && token !== undefined && this.host.cardStates(token).composer.sending);
		if (visible) {
			void this.session?.refresh();
			this.render();
			// チャットを開いた時点で Claude Code の画面が開いていれば帯を出す（会話がまだ読めていなければ、次に開いたとき）
			this.askPanel();
			if (restoreScrollTop !== undefined) {
				this.scroller.scrollTop = restoreScrollTop;
				this.jumpButton.classList.toggle('visible', !this.isAtBottom());
			}
		}
	}

	focusInput(): void {
		this.composer.focus();
	}

	/** 入力欄へ下書きを入れる（送らない）。チャット表示が見えていなければ undefined。 */
	insertDraft(text: string): ParadisAgentChatDraftInsert | undefined {
		return this.visible ? this.composer.insertDraft(text) : undefined;
	}

	private updateBackLabel(): void {
		const keybinding = this.host.getToggleKeybindingLabel();
		this.backAction.tooltip = keybinding !== undefined
			? localize('paradisAgentChat.backTooltip', "ターミナルに戻る ({0})", keybinding)
			: localize('paradisAgentChat.back', "ターミナルに戻る");
	}

	private resetRendered(): void {
		for (const item of this.rendered.values()) {
			item.store.dispose();
			item.element.remove();
		}
		this.rendered.clear();
		this.clearTrayPending();
		this.renderedEpoch = undefined;
		this.expanded.clear();
		this.editCounts.clear();
		this.fullTexts.clear();
		this.fullTextChars = 0;
		this.missingFullTexts.clear();
		this.images.clear();
		this.imageChars = 0;
		this.settledImages.clear();
		this.liveMarkdown.clear();
		this.lastLiveSignature = '';
		this.liveTextStartedAt = undefined;
		this.liveTextScheduler.cancel();
		this.liveClock = undefined;
		clearNode(this.liveElement);
		this.fallbackStore.clear();
		clearNode(this.fallbackCard);
		this.fallbackCard.dataset.signature = '';
		this.asyncStore.clear();
		clearNode(this.asyncCard);
		this.asyncCard.dataset.signature = '';
	}

	private isAtBottom(): boolean {
		return this.scroller.scrollHeight - this.scroller.scrollTop - this.scroller.clientHeight <= STICK_TO_BOTTOM_THRESHOLD;
	}

	private scrollToBottom(): void {
		// 台帳のカードはトレイ（スクロールの外）にあるので、会話のスクロールでは動かない。動くのはトレイの並びが変わったときだけ（updateTray）
		this.scroller.scrollTop = this.scroller.scrollHeight;
		this.stickToBottom = true;
		this.jumpButton.classList.remove('visible');
	}

	// ---- 描画 ----------------------------------------------------------------------------------

	private render(): void {
		if (!this.visible || this.session === undefined || this._store.isDisposed) {
			return;
		}
		const follow = this.stickToBottom;
		const state = this.session.state;
		this.element.classList.toggle('plain-replies', this.plainReplies());
		// トレイのカードは見えている所で組む（台帳のカードは描いた後に高さを測って、はみ出すならモーダルへ回す）。空なら updateTray が隠す
		this.tray.style.display = '';
		this.renderHeader(state);
		if (state === undefined) {
			this.renderEmpty(this.session.loaded);
		} else {
			this.renderItems(state);
		}
		this.renderLive(state);
		this.renderFallbackApproval(state);
		this.renderAsyncQuestions(state);
		this.renderLedgerAsks(state);
		const trayCards = this.updateTray();
		if (this.panelAskWhenLoaded && state !== undefined) {
			this.askPanel();
		}
		this.updateChoiceMenu(state);
		this.composer.setBusy(state?.busy === true);
		// この画面から答え終えた質問・承認は、中継が消すのを待たずに送れるようにする
		// （tool_use_id の無い承認は、ターンが終わるまで中継に残るため）。
		const interaction = state?.interaction;
		// 質問は PostToolUse ですぐ消えるので対象にしない（先頭の打鍵が取りこぼされて質問が残っているときに、
		// 送った文の Enter が選択肢を確定するため）。承認も、送る直前に画面を確かめる（ParadisAgentChatInput）。
		const answeredHere = interaction?.kind === 'approval' && this.approvalStates.get(interaction.id)?.sent === true;
		const readOnly = this.host.readOnly === true;
		const codexQuestion = !readOnly && state?.agent === 'codex' && paradisPendingCodexQuestion(state.messages) !== undefined;
		// 見出しの顔: あなたの番（入力欄の真上のカード・Codex の質問・ターミナルで選ぶ画面）なら「?」、作業中なら点
		const yourTurn = trayCards > 0 || codexQuestion || (!readOnly && state?.interaction !== null && state?.interaction !== undefined);
		this.renderHeaderFace(state, yourTurn ? 'ask' : state?.busy === true ? 'work' : 'idle');
		const otherReason = state === undefined
			? this.noSessionBlockedReason()
			: state.agentExited && !readOnly
				? localize('paradisAgentChat.blockedExited', "エージェントは終了しました。ターミナルに戻って確かめてください")
				: codexQuestion
					? localize('paradisAgentChat.blockedCodexQuestion', "Codex が質問しています。ターミナルで答えてください")
					: this.choiceMenu !== undefined
						? localize('paradisAgentChat.blockedChoiceMenu', "ターミナルで選んでから送ってください")
						: this.panelShown
							? localize('paradisAgentChat.blockedPanel', "ターミナルで開いている画面を閉じてから送ってください")
							: undefined;
		const cardReason = otherReason !== undefined || state === undefined || answeredHere
			? undefined
			: state.interaction?.kind === 'question'
				? localize('paradisAgentChat.blockedQuestion', "質問に答えてから送ってください")
				: state.interaction?.kind === 'approval'
					? localize('paradisAgentChat.blockedApproval', "許可の確認に答えてから送ってください")
					: undefined;
		// 質問・許可のカードがトレイ（入力欄の真上）に出ていれば、入力欄の上の一文は重ねて出さない（送れないことは変わらない）
		// 台帳・Codex の非同期の質問のカードは、この質問・許可に答えるカードではないので数えない
		this.composer.setBlockedReason(otherReason ?? cardReason, cardReason !== undefined && (this.trayRendered.size > 0 || this.fallbackCard.childElementCount > 0));
		// 送れなかった理由は、会話の状態が変わったら消す（次に送るまで残ると、今も送れないように読める）。
		const stateSignature = state === undefined ? '' : `${state.epoch}:${state.rev}:${state.interaction?.id ?? ''}:${state.busy}`;
		if (this.errorStateSignature !== undefined && this.errorStateSignature !== stateSignature) {
			this.errorStateSignature = undefined;
			this.composer.clearError();
		}
		if (follow) {
			this.scrollToBottom();
		} else {
			// 展開などで伸びても scroll イベントは起きないので、「最新へ」の表示をここで合わせる。
			this.stickToBottom = this.isAtBottom();
			this.jumpButton.classList.toggle('visible', !this.stickToBottom);
		}
	}

	private renderHeader(state: IParadisAgentChatState | undefined): void {
		const header = paradisAgentChatHeaderState(state);
		this.headerAgent.textContent = header.agentName;
		this.headerModel.textContent = header.model;
		this.headerModel.style.display = header.model.length > 0 ? '' : 'none';
		this.headerStatus.textContent = header.status;
		this.headerStatus.classList.toggle('attention', header.attention);
		this.headerStatus.classList.toggle('busy', header.busy);
	}

	/**
	 * 見出しの顔（Q704 の決め 3）。返事ごとの顔の代わりに、エージェントのロゴを見出しに 1 つだけ置き、作業中は点が動き、
	 * あなたの番（許可・質問）は「?」が跳ねる。Bot の会話は発言ごとの Bot の顔のままにするので出さない。
	 */
	private renderHeaderFace(state: IParadisAgentChatState | undefined, mood: 'ask' | 'work' | 'idle'): void {
		const show = state !== undefined && this.plainReplies();
		this.headerFace.style.display = show ? '' : 'none';
		if (!show) {
			return;
		}
		if (this.headerFace.dataset.agent !== state.agent || this.headerFace.dataset.mood !== mood) {
			this.headerFace.dataset.agent = state.agent;
			this.headerFace.dataset.mood = mood;
			clearNode(this.headerFace);
			const logo = paradisAgentDescriptor(state.agent)?.logo;
			const disc = append(this.headerFace, $('span.paradis-agent-chat-header-face-logo'));
			if (logo !== undefined) {
				disc.classList.add(logo);
				paradisAppendAgentLogoSvg(disc, logo);
			} else {
				disc.appendChild(renderIcon(Codicon.robot));
			}
			if (mood === 'work') {
				const dots = append(this.headerFace, $('span.paradis-agent-chat-header-face-dots'));
				dots.append($('i'), $('i'), $('i'));
			} else if (mood === 'ask') {
				append(this.headerFace, $('span.paradis-agent-chat-header-face-ask')).textContent = '?';
			}
		}
	}

	/** 返事を地の文にし、顔を見出しに 1 つだけ置く形か（Q704 案 A）。Bot の会話は吹き出しと発言ごとの顔のまま（決め 7）。 */
	private plainReplies(): boolean {
		return this.persona() === undefined;
	}

	/** 見出しを畳む（見出しの知らせは呼ぶ側が headerState で出す。Bot のタブの帯と 2 段にしないため）。 */
	setHeaderHidden(hidden: boolean): void {
		this.element.classList.toggle('header-hidden', hidden);
	}

	private renderEmpty(loaded: boolean): void {
		for (const item of this.rendered.values()) {
			item.store.dispose();
			item.element.remove();
		}
		this.rendered.clear();
		this.clearTrayPending();
		// 呼ぶ側の案内（Bot の会話のペインの「起こしています…」など）があれば、それを出す
		this.notice.textContent = this.guide()?.notice ?? (!loaded
			? localize('paradisAgentChat.loading', "会話を読み込んでいます…")
			: this.session?.unavailable === 'ambiguous'
				? localize('paradisAgentChat.ambiguous', "同じフォルダで複数のエージェントの会話が動いているため、このターミナルの会話を特定できません。")
				: localize('paradisAgentChat.empty', "このターミナルのエージェントの会話が見つかりません。エージェントが会話を始めると、ここに表示されます。"));
		this.notice.style.display = '';
	}

	private renderItems(state: IParadisAgentChatState): void {
		// SSH の接続先の会話は末尾の窓だけを写して読んでいる。前の会話はこの表示では読めない
		this.notice.textContent = state.copyPartial
			? localize('paradisAgentChat.truncatedCopy', "これより前の会話は PC のターミナルで見られます。")
			: state.truncated ? localize('paradisAgentChat.truncated', "これより前の会話は省略しています。すべて読むにはターミナルに戻ってください。") : '';
		this.notice.style.display = state.truncated || state.copyPartial ? '' : 'none';
		// 読み取りが始め直された（同じタブで別の会話が始まった等）なら、前の会話の行を使い回さない
		// （行の鍵は rev なので、epoch をまたぐと別の会話の行と取り違える）。
		if (this.renderedEpoch !== state.epoch) {
			for (const rendered of this.rendered.values()) {
				rendered.store.dispose();
				rendered.element.remove();
			}
			this.rendered.clear();
			this.clearTrayPending();
			this.editCounts.clear();
			this.renderedEpoch = state.epoch;
			// 前の会話のまとまりの開いた状態は、もう使わない。
			for (const key of [...this.openGroups]) {
				if (!key.startsWith(`${state.epoch}:`)) {
					this.openGroups.delete(key);
				}
			}
		}
		const items = paradisBuildAgentChatItems(state.messages, state.interaction, state.agent);
		this.recentKeys = new Set(items.slice(-RECENT_ITEM_COUNT).map(item => item.key));
		const seen = new Set<string>();
		let previous: HTMLElement = this.notice;
		const place = (key: string, signature: string, create: (store: DisposableStore) => HTMLElement) => {
			seen.add(key);
			let rendered = this.rendered.get(key);
			if (rendered === undefined || rendered.signature !== signature) {
				const store = new DisposableStore();
				const element = create(store);
				if (rendered !== undefined) {
					// 開閉の行にキーボードのフォーカスがあったら、作り直した行へ移す（Enter で開閉を続けられるように）。
					const previousRow = this.toggleRows.get(rendered.element);
					const refocus = previousRow !== undefined && previousRow === rendered.element.ownerDocument.activeElement;
					rendered.element.replaceWith(element);
					rendered.store.dispose();
					if (refocus) {
						this.toggleRows.get(element)?.focus();
					}
				}
				rendered = { element, signature, store };
				this.rendered.set(key, rendered);
			}
			if (previous.nextSibling !== rendered.element) {
				previous.after(rendered.element);
			}
			previous = rendered.element;
		};
		const collapseSteps = this.configurationService.getValue<boolean>(PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING) !== false;
		this.stepsBar.style.display = collapseSteps ? '' : 'none';
		const entries = paradisGroupAgentChatItems(items, {
			interaction: state.interaction,
			busy: state.busy,
			pendingCodexQuestion: state.agent === 'codex' ? paradisPendingCodexQuestion(state.messages) : undefined,
			expanded: this.expanded,
			collapseSteps,
			subagentCards: this.plainReplies(),
		});
		const waiting: ParadisAgentChatItem[] = [];
		for (const entry of entries) {
			if (entry.kind === 'item') {
				if (paradisIsPendingApprovalItem(entry.item, state.interaction) || paradisIsPendingQuestionItem(entry.item, state.interaction)) {
					// 答えを待っているカードはトレイへ出し、会話の元の位置には 1 行の印だけを残す
					const item = entry.item;
					waiting.push(item);
					place(`${item.key}:waiting`, `waiting:${item.kind}`, () => this.renderWaitingMark(item.kind === 'questions'));
					continue;
				}
				place(entry.item.key, this.itemSignature(entry.item, state.interaction, false), store => this.renderItem(entry.item, state, store));
				continue;
			}
			// 畳んだまとまりは見出しの1行だけを出す。作業中の会話の実行中のツールは、畳んでいても見出しの下に出す。
			const open = this.isGroupOpen(entry);
			place(entry.key, this.groupSignature(entry, open), store => this.renderGroup(entry, open, store));
			for (const item of entry.items) {
				if (open || entry.pinned.has(item.key)) {
					place(item.key, this.itemSignature(item, state.interaction, true), store => {
						const element = this.renderItem(item, state, store);
						element.classList.add('paradis-agent-chat-grouped');
						return element;
					});
				}
			}
		}
		for (const [key, rendered] of [...this.rendered]) {
			if (!seen.has(key)) {
				rendered.store.dispose();
				rendered.element.remove();
				this.rendered.delete(key);
			}
		}
		this.renderTrayPending(waiting, state);
	}

	/** 会話の中で、答えを待っているカードがあった位置に残す 1 行（カードはトレイにある）。 */
	private renderWaitingMark(question: boolean): HTMLElement {
		const mark = $('.paradis-agent-chat-waiting-mark');
		mark.setAttribute('role', 'note');
		mark.append(renderIcon(question ? Codicon.question : Codicon.shield), $('span', undefined, question
			? localize('paradisAgentChat.waitingQuestionMark', "質問に答えてください。入力欄の上のカードで答えられます")
			: localize('paradisAgentChat.waitingApprovalMark', "許可を待っています。入力欄の上のカードで答えてください")));
		return mark;
	}

	/**
	 * 待っている許可・質問のカードをトレイに描く。描き直しは指紋が変わったものだけにする（「その他」に打っている途中の
	 * フォーカスと変換を、ほかの描き直しで切らないため）。
	 */
	private renderTrayPending(items: readonly ParadisAgentChatItem[], state: IParadisAgentChatState): void {
		const seen = new Set<string>();
		let previous: HTMLElement | undefined;
		for (const item of items) {
			seen.add(item.key);
			const signature = this.itemSignature(item, state.interaction, false);
			let rendered = this.trayRendered.get(item.key);
			if (rendered === undefined || rendered.signature !== signature) {
				const store = new DisposableStore();
				const element = this.renderItem(item, state, store);
				if (rendered !== undefined) {
					rendered.element.replaceWith(element);
					rendered.store.dispose();
				}
				rendered = { element, signature, store };
				this.trayRendered.set(item.key, rendered);
			}
			if (previous === undefined ? this.trayPending.firstChild !== rendered.element : previous.nextSibling !== rendered.element) {
				if (previous === undefined) {
					this.trayPending.prepend(rendered.element);
				} else {
					previous.after(rendered.element);
				}
			}
			previous = rendered.element;
		}
		for (const [key, rendered] of [...this.trayRendered]) {
			if (!seen.has(key)) {
				rendered.store.dispose();
				rendered.element.remove();
				this.trayRendered.delete(key);
			}
		}
	}

	private clearTrayPending(): void {
		for (const rendered of this.trayRendered.values()) {
			rendered.store.dispose();
			rendered.element.remove();
		}
		this.trayRendered.clear();
	}

	/** トレイを出す・隠す。見出しに待っているカードの数を出す。返り値はトレイのカードの数。 */
	private updateTray(): number {
		const count = [this.trayPending, this.fallbackCard, this.asyncCard, this.ledgerCard].reduce((sum, section) => sum + section.childElementCount, 0);
		this.tray.style.display = count > 0 ? '' : 'none';
		clearNode(this.trayHeader);
		if (count > 0) {
			this.trayHeader.append(renderIcon(Codicon.bell), $('span.paradis-agent-chat-tray-title', undefined, localize('paradisAgentChat.trayTitle', "あなたの番")));
			const badge = append(this.trayHeader, $('span.paradis-agent-chat-tray-count'));
			badge.textContent = String(count);
			badge.setAttribute('aria-label', localize('paradisAgentChat.trayCount', "待っているもの {0} 件", count));
		}
		this.checkLedgerShift();
		return count;
	}

	/**
	 * 台帳のカードが画面の上で動いたら（上のカードの出入り、下の帯や入力欄の伸び縮み）、押そうとしていた所に別のボタンが
	 * 来るので、少しの間ボタンを効かせない（受信箱と同じ守り）。会話のスクロールでは動かない（トレイはスクロールの外）。
	 */
	private checkLedgerShift(): void {
		const top = this.ledgerCard.childElementCount > 0 && this.visible ? this.ledgerCard.getBoundingClientRect().top : undefined;
		if (top !== undefined && this.ledgerTop !== undefined && Math.abs(top - this.ledgerTop) > 1) {
			this.ledgerGuardUntil = Math.max(this.ledgerGuardUntil, Date.now() + PARADIS_AGENT_CHAT_LEDGER_SHIFT_GUARD_MS);
		}
		this.ledgerTop = top;
	}

	/** 描き直しが要るかを決める指紋。`grouped` はまとまりの中に描くか（字下げが変わる）。 */
	private itemSignature(item: ParadisAgentChatItem, interaction: IParadisAgentInteraction | null, grouped: boolean): string {
		const signature = this.itemContentSignature(item, interaction);
		return grouped ? `g${signature}` : signature;
	}

	private itemContentSignature(item: ParadisAgentChatItem, interaction: IParadisAgentInteraction | null): string {
		const expanded = this.expanded.has(item.key);
		switch (item.kind) {
			case 'tool': {
				const key = item.use !== undefined ? this.fullTextKey(item.use.rev) : '';
				// 結果の全文（「全文を読み込む」）も、読み込めたら描き直す
				const resultKey = item.result !== undefined ? this.fullTextKey(item.result.rev) : '';
				return JSON.stringify([item.kind, item.use?.rev, item.result?.rev, expanded, this.expanded.has(`${item.key}:diff`), this.expanded.has(`${item.key}:load`), this.recentKeys.has(item.key), this.fullTexts.has(key), this.missingFullTexts.has(key), this.pendingFullTexts.has(key), this.fullTexts.has(resultKey), this.missingFullTexts.has(resultKey), this.pendingFullTexts.has(resultKey), this.imageSignature(item.result), this.plainReplies()]);
			}
			case 'questions': {
				// 自由入力の文字は指紋に入れない（打つたびにカードを作り直すと、入力欄のフォーカスが外れる）。
				const draft = this.questionDrafts.get(item.group);
				const draftSignature = draft === undefined ? undefined : [draft.step, draft.sending, draft.sent, draft.error, draft.answers.map(answer => answer === undefined ? '' : answer.kind === 'option' ? `o${answer.index}` : answer.kind === 'multi' ? `m${answer.indices.join(',')}` : 't')];
				return JSON.stringify([item.kind, item.questions.map(question => question.rev), item.answered, item.answer, paradisIsPendingQuestionItem(item, interaction), draftSignature, this.plainReplies()]);
			}
			case 'approval':
				return JSON.stringify([item.kind, item.message.rev, item.message.toolUseId, paradisIsPendingApprovalItem(item, interaction), interaction?.kind === 'approval' ? interaction.choices : undefined, this.approvalStates.get(item.message.toolUseId ?? ''), this.expanded.has(this.approvalFullKey(item.message.toolUseId ?? ''))]);
			default:
				// 持ち主の顔が付いた・外れたときは、ロゴの顔と替えるので描き直す（様子の変化は redrawPersonaFaces が顔だけ描き直す）
				return JSON.stringify([item.kind, item.message.rev, expanded, this.imageSignature(item.message), this.promptLabel(item), item.kind === 'assistant' && this.persona() !== undefined]);
		}
	}

	private renderItem(item: ParadisAgentChatItem, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		switch (item.kind) {
			case 'user': {
				// Para Code が送った指示は、利用者の発言として見せず、小さい印にする
				const label = this.promptLabel(item);
				if (label !== undefined) {
					const note = $('.paradis-agent-chat-message.system');
					note.setAttribute('role', 'note');
					note.setAttribute('aria-label', localize('paradisAgentChat.promptLabel', "Sent by Para Code: {0}", label));
					append(note, $('span.codicon.codicon-info'));
					append(note, $('span.paradis-agent-chat-system-text')).textContent = label;
					return note;
				}
				const element = $('.paradis-agent-chat-message.user');
				const bubble = append(element, $('.paradis-agent-chat-bubble'));
				if (item.message.questionReplies !== undefined && item.message.questionReplies.length > 0) {
					// Codex の非同期の質問への返信は、決まった形の生の文字列ではなく質問と答えで出す
					paradisRenderQuestionReplies(bubble, item.message.questionReplies);
				} else if (item.message.text.length > 0) {
					append(bubble, $('.paradis-agent-chat-plain')).textContent = item.message.text;
				}
				this.appendImages(bubble, item.message, state, store);
				this.appendTime(element, item.message.ts);
				return element;
			}
			case 'assistant': {
				if (item.message.notice === true) {
					// Para Code からの知らせ（送れなかった発言など）。エージェントの発言と分けて灰色の 1 行で出す
					const notice = $('.paradis-agent-chat-message.system');
					notice.setAttribute('role', 'note');
					// 圧縮の区切りと要約は、届いた日本語の文ではなく項目から言葉を作る
					const text = paradisCompactionNoticeLabel(item.message) ?? item.message.text;
					notice.setAttribute('aria-label', item.message.noticeSource === 'command'
						? localize('paradisAgentChat.commandOutputLabel', "Command output: {0}", text)
						: item.message.noticeSource === 'compaction'
							? localize('paradisAgentChat.compactionDividerLabel', "Conversation divider: {0}", text)
							: item.message.noticeSource === 'compact-summary'
								? localize('paradisAgentChat.compactSummaryLabel', "{0}: {1}", text, item.message.text)
								: localize('paradisAgentChat.noticeLabel', "Notice from Para Code: {0}", text));
					append(notice, $(item.message.noticeSource === 'compaction' || item.message.noticeSource === 'compact-summary' ? 'span.codicon.codicon-fold' : 'span.codicon.codicon-info'));
					append(notice, $('span.paradis-agent-chat-system-text')).textContent = item.message.noticeSource === 'compact-summary' ? `${text}\n${item.message.text}` : text;
					return notice;
				}
				if (item.message.isError === true) {
					return this.renderErrorRow(item.message, store);
				}
				const { element, column, bubble } = this.renderAgentMessage(state);
				const body = append(bubble, $('.paradis-agent-chat-markdown'));
				const rendered = store.add(this.renderMarkdown(item.message.text, false));
				body.appendChild(rendered.element);
				this.appendImages(column, item.message, state, store);
				if (this.plainReplies()) {
					// 時刻はユーザーの発言にだけ出し、返事の時刻と使用量はホバーで見せる（Q704 の決め 5）
					this.setupMessageHover(bubble, item.message, store);
					return element;
				}
				this.appendTime(column, item.message.ts);
				if (item.message.usage !== undefined) {
					// 費用は出さない（手元に単価の表を持たない。使用量の画面の ccusage は外のツールが値段を付ける）
					const usage = append(column, $('span.paradis-agent-chat-usage'));
					usage.textContent = paradisAgentChatUsageLabel(item.message.usage);
					store.add(this.hoverService.setupDelayedHover(usage, { content: paradisAgentChatUsageCacheDetail(item.message.usage) }));
				}
				return element;
			}
			case 'thinking':
				return this.renderCollapsible(item.key, Codicon.lightbulb, localize('paradisAgentChat.thinking', "考えた内容"), item.message.text, 'thinking', store);
			case 'peer': {
				const element = $('.paradis-agent-chat-message.peer');
				append(element, $('.paradis-agent-chat-peer-name')).textContent = item.message.peerName !== undefined
					? localize('paradisAgentChat.peerFrom', "{0} からのメッセージ", item.message.peerName)
					: localize('paradisAgentChat.peer', "別のエージェントからのメッセージ");
				append(element, $('.paradis-agent-chat-plain')).textContent = item.message.peerSummary ?? item.message.text;
				return element;
			}
			case 'tool':
				return this.renderTool(item, state, store);
			case 'questions':
				return this.renderQuestions(item, state, store);
			case 'approval':
				return this.renderApproval(item.message, state, store);
		}
	}

	/**
	 * エージェントの発言の形（左に小さい丸い顔、右に吹き出し）。吹き出しの下（column）に画像と時刻を足す。
	 * 生成中の返答も同じ形で描き、確定したときに形が跳ねないようにする。
	 */
	private renderAgentMessage(state: IParadisAgentChatState | undefined, live = false): { element: HTMLElement; column: HTMLElement; bubble: HTMLElement } {
		if (this.plainReplies()) {
			// 返事は地の文（顔は見出しに 1 つ）。生成中の返答も同じ形で描き、確定したときに形が跳ねないようにする
			const element = $('.paradis-agent-chat-message.assistant.plain');
			const column = append(element, $('.paradis-agent-chat-message-column'));
			const bubble = append(column, $('.paradis-agent-chat-reply'));
			return { element, column, bubble };
		}
		const element = $('.paradis-agent-chat-message.assistant');
		const face = append(element, $('.paradis-agent-chat-face'));
		face.setAttribute('aria-hidden', 'true');
		// 顔は種類のロゴ（ターミナルのタブ・起動の一覧と同じ）。ドットの顔は Bot のもので、Bot の会話のペインだけ持ち主が描く
		const persona = this.persona();
		const logo = state === undefined ? undefined : paradisAgentDescriptor(state.agent)?.logo;
		if (persona !== undefined) {
			face.classList.add(PERSONA_FACE_CLASS);
			// 生成中の返答は今の顔で描く（印のない顔を一瞬も見せない）。ほかはいったん静かな顔で描き、画面へ付いた後に今の顔を決め直す
			face.dataset.current = String(live);
			persona.renderFace(face, live);
			this.personaFaceScheduler.schedule();
			if (this.personaFaces.size >= PERSONA_FACE_PRUNE_SIZE) {
				// 外れた発言の顔を溜めない
				for (const old of [...this.personaFaces]) {
					if (!old.isConnected) {
						this.personaFaces.delete(old);
					}
				}
			}
			this.personaFaces.add(face);
		} else if (logo !== undefined) {
			face.classList.add(logo);
			paradisAppendAgentLogoSvg(face, logo);
		} else {
			face.appendChild(renderIcon(Codicon.robot));
		}
		const column = append(element, $('.paradis-agent-chat-message-column'));
		const bubble = append(column, $('.paradis-agent-chat-bubble'));
		return { element, column, bubble };
	}

	/**
	 * エージェントが止まったエラー（Claude Code の API Error、Codex のターンの失敗、Antigravity CLI のエラー）。普通の返事の
	 * 吹き出しと分け、専用の色の枠の行にする（Q705）。赤は許可・質問、黄は注意に使っているので、枠とアイコンは橙（テーマの
	 * charts.orange）にし、文は普段の文字の色で読めるようにする。本文は届いたままの文（コードの言い換えはしない）。
	 */
	private renderErrorRow(message: IParadisAgentChatMessage, store: DisposableStore): HTMLElement {
		const element = $('.paradis-agent-chat-error');
		element.setAttribute('role', 'note');
		const title = append(element, $('.paradis-agent-chat-error-title'));
		title.append(renderIcon(Codicon.error), $('span', undefined, localize('paradisAgentChat.errorTitle', "エラーで止まりました")));
		if (this.plainReplies()) {
			this.setupMessageHover(element, message, store);
		} else {
			this.appendTime(title, message.ts);
		}
		append(element, $('.paradis-agent-chat-error-detail')).textContent = message.text;
		return element;
	}

	/** 返事の時刻と使用量（モデル / 入力 · キャッシュ · 出力、キャッシュの内訳）をホバーで見せる。どちらも無ければ何もしない。 */
	private setupMessageHover(target: HTMLElement, message: IParadisAgentChatMessage, store: DisposableStore): void {
		const lines: string[] = [];
		if (message.ts !== undefined) {
			lines.push(paradisAgentChatTimeLabel(message.ts, Date.now()));
		}
		if (message.usage !== undefined) {
			// 費用は出さない（手元に単価の表を持たない。使用量の画面の ccusage は外のツールが値段を付ける）
			lines.push(paradisAgentChatUsageLabel(message.usage), paradisAgentChatUsageCacheDetail(message.usage));
		}
		if (lines.length > 0) {
			store.add(this.hoverService.setupDelayedHover(target, { content: lines.join('\n') }));
			// ホバーの届かない読み上げにも、時刻と使用量を添える
			target.setAttribute('aria-description', lines.join(', '));
		}
	}

	private persona(): IParadisAgentChatPersona | undefined {
		return this.instanceId !== undefined ? this.host.chatPersona?.(this.instanceId) : undefined;
	}

	/** 持ち主の顔が変わった（様子が変わった）ら、描いてある顔だけを描き直す（発言の吹き出しは作り直さない）。 */
	private redrawPersonaFaces(): void {
		this.refreshPersonaFaces(true);
	}

	/**
	 * いちばん新しい発言の顔（生成中の返答があればそれ）だけを今の顔にし、ほかは静かな顔にする。`all` が false なら、
	 * 今の顔かどうかが変わった顔だけを描き直す。
	 */
	private refreshPersonaFaces(all: boolean): void {
		const persona = this.persona();
		let latest: HTMLElement | undefined;
		for (const face of [...this.personaFaces]) {
			if (!face.isConnected) {
				// 描き直し・切り替えで外れた発言の顔は忘れる
				this.personaFaces.delete(face);
				continue;
			}
			if (latest === undefined || latest.compareDocumentPosition(face) & Node.DOCUMENT_POSITION_FOLLOWING) {
				latest = face;
			}
		}
		for (const face of this.personaFaces) {
			const current = face === latest;
			if (all || face.dataset.current !== String(current)) {
				face.dataset.current = String(current);
				clearNode(face);
				persona?.renderFace(face, current);
			}
		}
	}

	/** 利用者の発言のうち、Para Code が送った指示（作った直後の挨拶の頼みなど）に出す印の文。 */
	private promptLabel(item: ParadisAgentChatItem): string | undefined {
		return item.kind === 'user' && item.message.questionReplies === undefined ? this.persona()?.promptLabel(item.message.text) : undefined;
	}

	/** 発言の下の小さい時刻（記録に時刻があるときだけ）。 */
	private appendTime(parent: HTMLElement, ts: number | undefined): void {
		if (ts === undefined) {
			return;
		}
		const time = append(parent, $('time.paradis-agent-chat-time')) as HTMLTimeElement;
		time.dateTime = new Date(ts).toISOString();
		time.textContent = paradisAgentChatTimeLabel(ts, Date.now());
	}

	/**
	 * エージェントの発言を Markdown として描く。外部の画像は読み込まない（プロンプトインジェクションで
	 * `![](https://.../?d=<秘密>)` を出力させると、チャットを開いただけで外へ送られるため）。upstream の
	 * チャットと同じく読み込みを禁じ、画像の書き方はリンクに書き換えて、押したときだけ開く。
	 */
	private renderMarkdown(text: string, streaming: boolean) {
		return this.markdownRenderer.render(new MarkdownString(paradisAgentChatImagesToLinks(text), { isTrusted: false, supportThemeIcons: false, supportHtml: false }), {
			...(streaming ? { fillInIncompleteTokens: true } : {}),
			sanitizerConfig: { replaceWithPlaintext: true, remoteImageIsAllowed: () => false },
		});
	}

	private renderCollapsible(key: string, icon: ThemeIcon, label: string, text: string, className: string, store: DisposableStore): HTMLElement {
		const element = $(`.paradis-agent-chat-step.${className}`);
		const row = append(element, $('button.paradis-agent-chat-step-row.paradis-focus-ring-inset')) as HTMLButtonElement;
		row.type = 'button';
		const expanded = this.expanded.has(key);
		row.setAttribute('aria-expanded', String(expanded));
		this.toggleRows.set(element, row);
		row.append(renderIcon(expanded ? Codicon.chevronDown : Codicon.chevronRight), renderIcon(icon), $('span.paradis-agent-chat-step-label', undefined, label));
		if (!expanded) {
			append(row, $('span.paradis-agent-chat-step-arg')).textContent = text.replace(/\s+/g, ' ').trim();
		}
		store.add(addDisposableListener(row, EventType.CLICK, () => this.toggleExpanded(key)));
		if (expanded) {
			append(element, $('pre.paradis-agent-chat-step-detail')).textContent = text;
		}
		return element;
	}

	// ---- ツールのまとまり ----------------------------------------------------------------------------

	/** 開いた状態を覚える鍵。まとまりの鍵は rev から作るので、会話が始め直されたら別のものとして扱う。 */
	private groupStateKey(key: string): string {
		return `${this.session?.state?.epoch ?? ''}:${key}`;
	}

	/**
	 * まとまりが開いているか。答え終えた許可の確認で前後のまとまりがつながると先頭の鍵だけが残るので、つながった
	 * どれかのまとまりを開いていれば開いたままにする。
	 */
	private isGroupOpen(entry: Extract<ParadisAgentChatEntry, { kind: 'group' }>): boolean {
		const keys = entry.items.map(item => this.groupStateKey(`g:${item.key}`));
		return keys.some(key => this.openGroups.has(key)) || (this.allStepsOpen && !keys.some(key => this.closedGroups.has(key)));
	}

	/** 「手順をすべて開く / 閉じる」。1 つずつ開閉した状態は捨てて、すべてを同じにそろえる。 */
	private toggleAllSteps(): void {
		this.allStepsOpen = !this.allStepsOpen;
		this.openGroups.clear();
		this.closedGroups.clear();
		this.updateStepsAction();
		this.stickToBottom = false;
		this.render();
	}

	private updateStepsAction(): void {
		const label = this.allStepsOpen ? localize('paradisAgentChat.collapseAllSteps', "手順をすべて閉じる") : localize('paradisAgentChat.expandAllSteps', "手順をすべて開く");
		this.stepsAction.label = label;
		this.stepsAction.tooltip = label;
		this.stepsAction.class = ThemeIcon.asClassName(this.allStepsOpen ? Codicon.collapseAll : Codicon.expandAll);
		this.stepsAction.checked = this.allStepsOpen;
	}

	private groupSignature(entry: Extract<ParadisAgentChatEntry, { kind: 'group' }>, open: boolean): string {
		// 地の文の形では、閉じた見出しの下に書き換えたファイルを出す。切り詰められた入力の全文が届いたら、増減を出し直す
		const plain = this.plainReplies();
		return JSON.stringify(['group', open, plain, entry.running, entry.items.map(item => item.kind === 'tool'
			? `${item.key}:${item.result?.rev ?? ''}:${plain && item.use?.truncated === true && this.fullTexts.has(this.fullTextKey(item.use.rev)) ? 'full' : ''}`
			: item.key)]);
	}

	/**
	 * まとまりの中で、成功した変更が書き換えたファイル（出てきた順、同じファイルは増減を足す）。増減は入力から作る差分で
	 * 数え、ツールごとに覚えておく（作業中は最後のまとまりの見出しをツールごとに作り直すため）。入力が切り詰められて
	 * いて全文が無ければ、ファイル名だけにする（最近の行なら全文を取り寄せる）。
	 */
	private groupFileChanges(items: readonly ParadisAgentChatItem[]): IParadisAgentChatFileChange[] {
		const byPath = new Map<string, { added?: number; removed?: number }>();
		for (const item of items) {
			if (item.kind !== 'tool' || item.use === undefined || item.result === undefined || paradisIsFailedToolResult(item.result) || !(paradisIsFileWriteTool(item.use) || item.use.tool === 'NotebookEdit')) {
				continue;
			}
			const use = item.use;
			const key = this.fullTextKey(use.rev);
			let changes = this.editCounts.get(key);
			if (changes === undefined) {
				const text = use.truncated ? (this.recentKeys.has(item.key) ? this.fullTextOf(use) : this.fullTexts.get(key)) : use.text;
				// 取り寄せた全文は元の形（OpenCode・Antigravity CLI の引数の名前）なので、行と同じく Claude Code の形に読み替える
				const diff = text !== undefined ? paradisAgentChatEditDiff(use.tool, paradisNormalizeAgentToolText(use, text)) : undefined;
				if (diff !== undefined) {
					changes = diff.files.map(file => ({ path: file.path, added: file.rows.filter(row => row.kind === 'add').length, removed: file.rows.filter(row => row.kind === 'del').length }));
					this.rememberEditCounts(key, changes);
				} else {
					// 全文がまだ無い（覚えない。届いたら数え直す）か、差分を作れない入力
					changes = paradisFileWritePaths(use).map(path => ({ path }));
					if (text !== undefined) {
						this.rememberEditCounts(key, changes);
					}
				}
			}
			for (const change of changes) {
				const known = byPath.get(change.path);
				if (known === undefined) {
					byPath.set(change.path, { added: change.added, removed: change.removed });
				} else if (known.added !== undefined && change.added !== undefined) {
					known.added += change.added;
					known.removed = (known.removed ?? 0) + (change.removed ?? 0);
				} else {
					known.added = undefined;
					known.removed = undefined;
				}
			}
		}
		return [...byPath].map(([path, counts]) => ({ path, ...counts }));
	}

	/** ツールごとの増減を覚える。長い会話で溜まり続けないよう、古いものから捨てる。 */
	private rememberEditCounts(key: string, changes: readonly IParadisAgentChatFileChange[]): void {
		this.editCounts.delete(key);
		this.editCounts.set(key, changes);
		while (this.editCounts.size > EDIT_COUNT_CACHE_ENTRIES) {
			this.editCounts.delete(this.editCounts.keys().next().value!);
		}
	}

	/** まとまりの見出しの1行（押すと開閉する）。 */
	private renderGroup(entry: Extract<ParadisAgentChatEntry, { kind: 'group' }>, open: boolean, store: DisposableStore): HTMLElement {
		const summary = paradisSummarizeAgentChatGroup(entry.items);
		const element = $('.paradis-agent-chat-group');
		// 見出しは中身が増えるたびに作り直すので、一覧の読み上げ（role="log"）で同じ見出しを読み直させない。
		element.setAttribute('aria-live', 'off');
		const row = append(element, $('button.paradis-agent-chat-step-row.paradis-focus-ring-inset.paradis-agent-chat-group-row')) as HTMLButtonElement;
		row.type = 'button';
		row.setAttribute('aria-expanded', String(open));
		this.toggleRows.set(element, row);
		// ボタンに aria-label を付けると中の文字は読まれないので、見出しに出す件数はすべてここに入れる。
		const aria = [localize('paradisAgentChat.groupAria', "{0} 件の手順（{1}）", summary.count, summary.names.join(', '))];
		if (summary.files.length > 0) {
			aria.push(localize('paradisAgentChat.groupAriaFiles', "変更したファイル {0} 件", summary.files.length));
		}
		if (summary.failed > 0) {
			aria.push(localize('paradisAgentChat.groupAriaFailed', "失敗 {0} 件", summary.failed));
		}
		if (entry.running) {
			aria.push(localize('paradisAgentChat.groupAriaRunning', "実行中"));
		}
		row.setAttribute('aria-label', aria.join(localize('paradisAgentChat.groupAriaSeparator', "、")));
		row.append(renderIcon(open ? Codicon.chevronDown : Codicon.chevronRight));
		const plain = this.plainReplies();
		if (plain) {
			// モバイルと同じ「6× Bash, Read, Edit」の 1 行（Q704 案 A）
			append(row, $('span.paradis-agent-chat-group-count.run')).textContent = localize('paradisAgentChat.groupRunCount', "{0}×", summary.count);
			append(row, $('span.paradis-agent-chat-group-names.run')).textContent = summary.names.join(', ');
		} else {
			append(row, $('span.paradis-agent-chat-group-count')).textContent = localize('paradisAgentChat.groupSteps', "{0} 手順", summary.count);
			append(row, $('span.paradis-agent-chat-group-names')).textContent = summary.names.join(', ');
		}
		if (summary.files.length > 0 && !plain) {
			// ファイル名は3件まで出し、それより多ければ2件と残りの件数にする。すべてのパスはホバーで見せる。
			const shown = summary.files.length <= 3 ? summary.files : summary.files.slice(0, 2);
			const names = shown.map(path => paradisPathBasename(path)).join(', ');
			const files = append(row, $('span.paradis-agent-chat-group-meta.paradis-agent-chat-group-files'));
			files.append(renderIcon(Codicon.edit), $('span', undefined, summary.files.length > shown.length
				? localize('paradisAgentChat.groupFilesMore', "{0} ほか {1} 件", names, summary.files.length - shown.length)
				: names));
			store.add(this.hoverService.setupDelayedHover(files, { content: summary.files.join('\n') }));
		}
		if (summary.failed > 0) {
			const failed = append(row, $('span.paradis-agent-chat-group-meta.paradis-agent-chat-group-failed'));
			failed.append(renderIcon(Codicon.error), $('span', undefined, localize('paradisAgentChat.groupFailed', "失敗 {0} 件", summary.failed)));
		}
		if (entry.running) {
			// 実行中のツールは閉じた見出しの下に出さないので、見出しで知らせる。
			const running = append(row, $('span.paradis-agent-chat-group-meta.paradis-agent-chat-group-running'));
			running.append(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')), $('span', undefined, localize('paradisAgentChat.groupRunning', "実行中")));
		}
		if (plain && !open) {
			// 何を変えたかは閉じたままでも見せる（Q704 の決め 6）。ファイル名と +3 −1。全部のパスはホバーで
			for (const change of this.groupFileChanges(entry.items)) {
				const line = append(element, $('.paradis-agent-chat-group-file'));
				line.appendChild(renderIcon(Codicon.edit));
				// 末尾（ファイル名）が見えるよう右から省略する（差分カードの見出しと同じ）
				append(line, $('span.paradis-agent-chat-group-file-path')).textContent = `\u200E${change.path}\u200E`;
				if (change.added !== undefined && change.removed !== undefined) {
					append(line, $('span.paradis-agent-chat-diff-added')).textContent = `+${change.added}`;
					append(line, $('span.paradis-agent-chat-diff-removed')).textContent = `−${change.removed}`;
				}
				store.add(this.hoverService.setupDelayedHover(line, { content: change.path }));
			}
		}
		store.add(addDisposableListener(row, EventType.CLICK, () => this.toggleGroup(entry, open)));
		// ツリーと同じく、→ で開き ← で畳む（Enter / Space はボタンとして開閉する）。
		store.add(addDisposableListener(row, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if ((e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open)) {
				e.preventDefault();
				e.stopPropagation();
				this.toggleGroup(entry, open);
			}
		}));
		return element;
	}

	private toggleGroup(entry: Extract<ParadisAgentChatEntry, { kind: 'group' }>, open: boolean): void {
		if (open) {
			// つながる前のまとまりの鍵も外す（isGroupOpen）。すべて開いているときは、閉じたことを覚える。
			for (const item of entry.items) {
				this.openGroups.delete(this.groupStateKey(`g:${item.key}`));
			}
			if (this.allStepsOpen) {
				this.closedGroups.add(this.groupStateKey(entry.key));
			}
		} else {
			this.openGroups.add(this.groupStateKey(entry.key));
			for (const item of entry.items) {
				this.closedGroups.delete(this.groupStateKey(`g:${item.key}`));
			}
		}
		// 開いて下へ伸びても、読んでいる位置から飛ばさない。
		this.stickToBottom = false;
		this.render();
	}

	private toggleExpanded(key: string, inTray = false): void {
		if (this.expanded.has(key)) {
			this.expanded.delete(key);
		} else {
			this.expanded.add(key);
		}
		// 展開で下へ伸びても、読んでいる位置から飛ばさない（トレイのカードは会話の外なので、会話の追い方を変えない）。
		if (!inTray) {
			this.stickToBottom = false;
		}
		this.render();
	}

	private fullTextKey(rev: number): string {
		return `${this.session?.state?.epoch ?? ''}:${rev}`;
	}

	/** 切り詰められたメッセージの全文を取り寄せる（取り寄せ済みならそれを返す）。 */
	/** 取り寄せた全文を覚える。件数と合計の文字数に上限を置き、古いものから捨てる。 */
	private rememberFullText(key: string, text: string): void {
		this.fullTexts.delete(key);
		this.fullTexts.set(key, text);
		this.fullTextChars += text.length;
		while (this.fullTexts.size > FULL_TEXT_CACHE_ENTRIES || (this.fullTextChars > FULL_TEXT_CACHE_CHARS && this.fullTexts.size > 1)) {
			const [oldestKey, oldest] = this.fullTexts.entries().next().value!;
			this.fullTexts.delete(oldestKey);
			this.fullTextChars -= oldest.length;
		}
	}

	private fullTextOf(message: IParadisAgentChatMessage): string | undefined {
		if (!message.truncated) {
			return message.text;
		}
		const key = this.fullTextKey(message.rev);
		const known = this.fullTexts.get(key);
		if (known !== undefined) {
			return known;
		}
		const token = this.token;
		const epoch = this.session?.state?.epoch;
		if (token !== undefined && epoch !== undefined && !this.pendingFullTexts.has(key) && !this.missingFullTexts.has(key)) {
			this.pendingFullTexts.add(key);
			this.host.getFullText(token, epoch, message.rev).then(text => {
				this.pendingFullTexts.delete(key);
				if (this.token !== token || this._store.isDisposed) {
					return;
				}
				if (text === undefined) {
					this.missingFullTexts.add(key);
				} else {
					this.rememberFullText(key, text);
				}
				this.renderScheduler.schedule();
			}, () => this.pendingFullTexts.delete(key));
		}
		return undefined;
	}

	private renderTool(item: Extract<ParadisAgentChatItem, { kind: 'tool' }>, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		if (item.use !== undefined && paradisIsSubagentToolItem(item) && this.plainReplies()) {
			return this.renderSubagent(item, item.use, state, store);
		}
		const summary = paradisDescribeAgentChatTool(item.use, item.result);
		const element = $('.paradis-agent-chat-step.tool');
		element.classList.add(summary.state);
		const row = append(element, $('button.paradis-agent-chat-step-row.paradis-focus-ring-inset')) as HTMLButtonElement;
		row.type = 'button';
		const expanded = this.expanded.has(item.key);
		row.setAttribute('aria-expanded', String(expanded));
		this.toggleRows.set(element, row);
		const stateIcon = summary.state === 'running' ? ThemeIcon.modify(Codicon.loading, 'spin') : summary.state === 'failed' ? Codicon.error : Codicon.check;
		const statusIcon = renderIcon(stateIcon);
		statusIcon.classList.add('paradis-agent-chat-step-status');
		row.append(statusIcon);
		append(row, $('span.paradis-agent-chat-step-label')).textContent = summary.label;
		if (summary.namespace !== undefined) {
			append(row, $('span.paradis-agent-chat-step-namespace')).textContent = summary.namespace;
		}
		if (summary.arg !== undefined && summary.arg.length > 0) {
			append(row, $('span.paradis-agent-chat-step-arg')).textContent = summary.arg;
		}
		const imageCount = item.result?.images?.length ?? 0;
		if (imageCount > 0) {
			append(row, $('span.paradis-agent-chat-step-meta')).textContent = localize('paradisAgentChat.imageCount', "画像 {0} 枚", imageCount);
		}
		if (summary.meta !== undefined) {
			append(row, $('span.paradis-agent-chat-step-meta')).textContent = summary.meta;
		}
		store.add(addDisposableListener(row, EventType.CLICK, () => this.toggleExpanded(item.key)));

		// 差分カードは、ツールの行の中では畳まずに見せる（何を変えたかがチャットで一番知りたいことなので）。
		// 行がまとまりに入っていれば、まとまりを開いたときに見える（見出しに「ファイル変更 N 件」と出す）。
		if (item.use !== undefined) {
			const use = item.use;
			if (paradisIsFileWriteTool(use)) {
				// 切り詰められた入力の全文は、最近の行か「差分を読み込む」を押した行だけ取り寄せる
				// （古い行まで一度に取りに行くと、長い会話を開いたときに IPC とメモリが膨らむ）。
				const diffSource = !use.truncated || this.recentKeys.has(item.key) || this.expanded.has(`${item.key}:load`) || this.fullTexts.has(this.fullTextKey(use.rev)) ? this.fullTextOf(use) : undefined;
				// 取り寄せた全文は元の形（OpenCode・Antigravity CLI の引数の名前）なので、行と同じく Claude Code の形に読み替える
				const diff = diffSource !== undefined ? paradisAgentChatEditDiff(use.tool, paradisNormalizeAgentToolText(use, diffSource)) : undefined;
				if (diff !== undefined) {
					element.appendChild(this.renderDiff(item.key, diff, store));
				} else if (use.truncated && diffSource === undefined) {
					const key = this.fullTextKey(use.rev);
					const more = append(element, $('button.paradis-agent-chat-link.paradis-agent-chat-diff-load')) as HTMLButtonElement;
					more.type = 'button';
					more.textContent = this.missingFullTexts.has(key)
						? localize('paradisAgentChat.fullTextExpired', "変更の全文は保持期限を過ぎています")
						: this.pendingFullTexts.has(key) ? localize('paradisAgentChat.diffLoading', "差分を読み込んでいます…") : localize('paradisAgentChat.diffLoad', "差分を読み込む");
					more.disabled = this.missingFullTexts.has(key) || this.pendingFullTexts.has(key);
					store.add(addDisposableListener(more, EventType.CLICK, () => {
						this.expanded.add(`${item.key}:load`);
						this.fullTextOf(use);
						this.rerenderQuestionCard();
					}));
				}
			}
		}
		if (expanded) {
			const detail = append(element, $('.paradis-agent-chat-step-body'));
			if (item.use !== undefined) {
				append(detail, $('.paradis-agent-chat-step-caption')).textContent = localize('paradisAgentChat.input', "入力");
				this.appendLongText(detail, item.use, store);
			}
			if (item.result !== undefined) {
				append(detail, $('.paradis-agent-chat-step-caption')).textContent = localize('paradisAgentChat.output', "結果");
				this.appendLongText(detail, item.result, store);
				this.appendImages(detail, item.result, state, store);
			}
		}
		return element;
	}

	/**
	 * サブエージェントのカード（モバイルの SubagentCardRowView と同じ考え方）。何を頼んだか・種類・状態と、返ってきた結果を
	 * 開かずに見せる。中で使ったツールは PC の会話の写しに無いので出さない。押すと入力と結果の全文を開く。
	 */
	private renderSubagent(item: Extract<ParadisAgentChatItem, { kind: 'tool' }>, use: IParadisAgentChatMessage, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		const summary = paradisDescribeAgentChatTool(use, item.result);
		const element = $('.paradis-agent-chat-subagent');
		element.classList.add(summary.state);
		const row = append(element, $('button.paradis-agent-chat-subagent-header.paradis-focus-ring-inset')) as HTMLButtonElement;
		row.type = 'button';
		const expanded = this.expanded.has(item.key);
		row.setAttribute('aria-expanded', String(expanded));
		this.toggleRows.set(element, row);
		// Claude の Agent / Task は中継が「説明 (種類)」に整えて届ける。Codex の spawn_agent は「名前: 頼んだこと (モデル 強さ)」
		// なので種類の札にしない（モデルの名前が札に入るため）
		const named = state.agent === 'claude' && !use.truncated ? /^(?<description>.*) \((?<type>[^()\s]+)\)$/s.exec(use.text.trim())?.groups : undefined;
		row.append(renderIcon(Codicon.person), $('span.paradis-agent-chat-subagent-label', undefined, localize('paradisAgentChat.subagent', "サブエージェント")));
		if (named?.type !== undefined) {
			append(row, $('span.paradis-agent-chat-subagent-type')).textContent = named.type;
		}
		append(row, $('span.paradis-agent-chat-subagent-description')).textContent = (named?.description ?? use.text).replace(/\s+/g, ' ').trim();
		const status = append(row, $('span.paradis-agent-chat-subagent-status'));
		// 裏で動かすサブエージェント（Codex の spawn_agent、Claude Code の背景のエージェント）は、起動した時点で結果が返る
		const launched = item.result !== undefined && summary.state !== 'failed' && /^(?:\u8D77\u52D5\u3057\u307E\u3057\u305F: |Async agent launched)/.test(item.result.text);
		if (summary.state === 'running') {
			// 結果の無い古い呼び出し（中断や履歴の切り詰め）は回し続けない
			const live = state.busy && use.rev > paradisLastUserRev(state);
			status.append(...(live ? [renderIcon(ThemeIcon.modify(Codicon.loading, 'spin'))] : []), $('span', undefined, live ? localize('paradisAgentChat.subagentRunning', "実行中") : localize('paradisAgentChat.subagentNoResult', "結果なし")));
		} else if (launched) {
			status.append(renderIcon(Codicon.play), $('span', undefined, localize('paradisAgentChat.subagentLaunched', "起動済み")));
		} else if (summary.state === 'failed') {
			status.append(renderIcon(Codicon.error), $('span', undefined, localize('paradisAgentChat.failed', "失敗")));
		} else {
			status.append(renderIcon(Codicon.check), $('span', undefined, summary.meta !== undefined ? localize('paradisAgentChat.subagentDoneIn', "完了 · {0}", summary.meta) : localize('paradisAgentChat.subagentDone', "完了")));
		}
		store.add(addDisposableListener(row, EventType.CLICK, () => this.toggleExpanded(item.key)));
		if (expanded) {
			const detail = append(element, $('.paradis-agent-chat-step-body'));
			append(detail, $('.paradis-agent-chat-step-caption')).textContent = localize('paradisAgentChat.input', "入力");
			this.appendLongText(detail, use, store);
			if (item.result !== undefined) {
				append(detail, $('.paradis-agent-chat-step-caption')).textContent = localize('paradisAgentChat.output', "結果");
				this.appendLongText(detail, item.result, store);
				this.appendImages(detail, item.result, state, store);
			}
		} else if (item.result !== undefined && item.result.text.trim().length > 0 && !launched) {
			// 返ってきた結果は Markdown で、数行だけ見せる（全文は押して開く）
			const result = append(element, $('.paradis-agent-chat-subagent-result.paradis-agent-chat-markdown'));
			result.appendChild(store.add(this.renderMarkdown(item.result.text, false)).element);
		}
		return element;
	}

	private appendLongText(parent: HTMLElement, message: IParadisAgentChatMessage, store: DisposableStore): void {
		const full = message.truncated ? this.fullTexts.get(this.fullTextKey(message.rev)) : message.text;
		const text = full ?? message.text;
		const pre = append(parent, $('pre.paradis-agent-chat-step-detail'));
		pre.textContent = text.length > TOOL_DETAIL_PREVIEW_CHARS && full === undefined ? text.slice(0, TOOL_DETAIL_PREVIEW_CHARS) : text;
		if (message.truncated && full === undefined) {
			const key = this.fullTextKey(message.rev);
			const more = append(parent, $('button.paradis-agent-chat-link')) as HTMLButtonElement;
			more.type = 'button';
			more.disabled = this.missingFullTexts.has(key);
			more.textContent = this.missingFullTexts.has(key)
				? localize('paradisAgentChat.fullTextExpiredOutput', "この出力の全文は保持期限を過ぎています")
				: localize('paradisAgentChat.loadFull', "全文を読み込む");
			store.add(addDisposableListener(more, EventType.CLICK, () => {
				more.disabled = true;
				this.fullTextOf(message);
			}));
		}
	}

	private renderDiff(key: string, diff: IParadisAgentChatEditDiff, store: DisposableStore): HTMLElement {
		const card = $('.paradis-agent-chat-diff');
		const diffKey = `${key}:diff`;
		const showAll = this.expanded.has(diffKey);
		let shown = 0;
		let hidden = 0;
		for (const file of diff.files) {
			const header = append(card, $('.paradis-agent-chat-diff-header'));
			// 末尾（ファイル名）が見えるよう右から省略する（direction: rtl）。LRM で挟んで、`/` などの記号が
			// 右から左の並びに引きずられて前後が入れ替わらないようにする。
			append(header, $('span.paradis-agent-chat-diff-path')).textContent = `\u200E${file.path}\u200E`;
			const added = file.rows.filter(row => row.kind === 'add').length;
			const removed = file.rows.filter(row => row.kind === 'del').length;
			append(header, $('span.paradis-agent-chat-diff-added')).textContent = `+${added}`;
			append(header, $('span.paradis-agent-chat-diff-removed')).textContent = `−${removed}`;
			const body = append(card, $('.paradis-agent-chat-diff-body'));
			for (const row of file.rows) {
				if (!showAll && shown >= DIFF_PREVIEW_ROWS) {
					hidden++;
					continue;
				}
				shown++;
				const line = append(body, $(`.paradis-agent-chat-diff-row.${row.kind}`));
				append(line, $('span.paradis-agent-chat-diff-sign')).textContent = row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : row.kind === 'hunk' ? '' : ' ';
				append(line, $('span.paradis-agent-chat-diff-text')).textContent = row.text;
			}
		}
		if (hidden > 0 || showAll) {
			const toggle = append(card, $('button.paradis-agent-chat-link.paradis-agent-chat-diff-toggle')) as HTMLButtonElement;
			toggle.type = 'button';
			toggle.textContent = showAll ? localize('paradisAgentChat.diffCollapse', "たたむ") : localize('paradisAgentChat.diffMore', "残り {0} 行を表示", hidden);
			store.add(addDisposableListener(toggle, EventType.CLICK, () => this.toggleExpanded(diffKey)));
		}
		return card;
	}

	// ---- 画像 ----------------------------------------------------------------------------------

	private imageSignature(message: IParadisAgentChatMessage | undefined): string {
		if (message?.images === undefined) {
			return '';
		}
		// 手元のキャッシュにあるかではなく「取り寄せ終えたか」で見る。キャッシュから捨てたときに描き直して
		// 取り直し、それがまた別の画像を捨てる、の繰り返しにしないため。
		return message.images.map(image => this.settledImages.has(this.imageKey(message.rev, image.index)) ? '1' : '0').join('');
	}

	private rememberImage(key: string, src: string): void {
		this.images.delete(key);
		this.images.set(key, src);
		this.imageChars += src.length;
		while (this.imageChars > IMAGE_CACHE_CHARS && this.images.size > 1) {
			const [oldestKey, oldest] = this.images.entries().next().value!;
			this.images.delete(oldestKey);
			this.imageChars -= oldest.length;
		}
	}

	private imageKey(rev: number, index: number): string {
		return `${this.session?.state?.epoch ?? ''}:${rev}:${index}`;
	}

	private appendImages(parent: HTMLElement, message: IParadisAgentChatMessage, state: IParadisAgentChatState, store: DisposableStore): void {
		if (message.images === undefined || message.images.length === 0) {
			return;
		}
		const strip = append(parent, $('.paradis-agent-chat-images'));
		for (const image of message.images) {
			strip.appendChild(this.renderImage(message.rev, image, state, store));
		}
	}

	private renderImage(rev: number, image: IParadisAgentChatImage, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		const frame = $('.paradis-agent-chat-image');
		if (image.oversize) {
			frame.textContent = localize('paradisAgentChat.imageTooLarge', "画像が大きすぎるため表示できません");
			return frame;
		}
		const key = this.imageKey(rev, image.index);
		const src = this.images.get(key);
		if (src === undefined) {
			const token = this.token;
			const load = () => {
				if (token === undefined || this.pendingImages.has(key)) {
					return;
				}
				this.pendingImages.add(key);
				this.host.getImage(token, state.epoch, rev, image.index).then(data => {
					this.pendingImages.delete(key);
					if (this.token !== token || this._store.isDisposed) {
						return;
					}
					if (data === undefined) {
						frame.textContent = localize('paradisAgentChat.imageExpired', "この画像は保持期限を過ぎています");
						return;
					}
					this.rememberImage(key, `data:${data.mediaType};base64,${data.data}`);
					this.settledImages.add(key);
					this.renderScheduler.schedule();
				}, () => this.pendingImages.delete(key));
			};
			if (this.settledImages.has(key)) {
				// 一度読み込んだが、手元の上限で捨てた。押したときだけ読み込み直す。
				const reload = append(frame, $('button.paradis-agent-chat-link')) as HTMLButtonElement;
				reload.type = 'button';
				reload.textContent = localize('paradisAgentChat.imageReload', "画像を表示する");
				store.add(addDisposableListener(reload, EventType.CLICK, () => {
					this.settledImages.delete(key);
					reload.disabled = true;
					load();
				}));
				return frame;
			}
			frame.textContent = localize('paradisAgentChat.imageLoading', "画像を読み込んでいます…");
			load();
			return frame;
		}
		const img = append(frame, $('img')) as HTMLImageElement;
		img.src = src;
		img.alt = localize('paradisAgentChat.imageAlt', "エージェントの会話の画像");
		store.add(addDisposableListener(img, EventType.CLICK, () => frame.classList.toggle('zoomed')));
		return frame;
	}

	// ---- 質問のカード --------------------------------------------------------------------------

	private renderQuestions(item: Extract<ParadisAgentChatItem, { kind: 'questions' }>, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		const pending = paradisIsPendingQuestionItem(item, state.interaction);
		if (!pending && item.answered && this.plainReplies()) {
			// 答えた質問は 1 行にする（モバイルと同じ。選んだ答えは続けて薄く出し、全文はホバーで）
			const line = $('.paradis-agent-chat-message.system.paradis-agent-chat-answered');
			line.setAttribute('role', 'note');
			append(line, $('span.codicon.codicon-question'));
			const questionText = item.questions.map(question => question.text).join(' / ');
			append(line, $('span.paradis-agent-chat-system-text')).textContent = localize('paradisAgentChat.questionAnsweredLine', "質問「{0}」に答えました", questionText);
			if (item.answer !== undefined) {
				append(line, $('span.paradis-agent-chat-answered-text')).textContent = item.answer.replace(/\s+/g, ' ').trim();
			}
			store.add(this.hoverService.setupDelayedHover(line, { content: item.answer !== undefined ? `${questionText}\n${item.answer}` : questionText }));
			return line;
		}
		const card = $('.paradis-agent-chat-card.question');
		// 回答に使う質問は、中継が「いま待っている」と返したもの（TUI の質問順）を正にする。
		const questions = pending && state.pendingQuestions !== undefined && state.pendingQuestions.length > 0 ? state.pendingQuestions : item.questions;
		const title = append(card, $('.paradis-agent-chat-card-title'));
		title.append(renderIcon(Codicon.question), $('span', undefined, pending
			? localize('paradisAgentChat.questionPending', "エージェントが質問しています")
			: item.answered
				? localize('paradisAgentChat.questionAnswered', "質問（回答済み）")
				: localize('paradisAgentChat.question', "質問")));
		if (!pending) {
			for (const question of questions) {
				const block = append(card, $('.paradis-agent-chat-question'));
				if (question.header !== undefined) {
					append(block, $('span.paradis-agent-chat-question-header')).textContent = question.header;
				}
				append(block, $('.paradis-agent-chat-question-text')).textContent = question.text;
				if (question.options !== undefined) {
					const options = append(block, $('.paradis-agent-chat-question-options.readonly'));
					for (const option of question.options) {
						append(options, $('span.paradis-agent-chat-chip')).textContent = option.label;
					}
				}
			}
			if (item.answer !== undefined) {
				append(card, $('.paradis-agent-chat-card-answer')).textContent = item.answer;
			}
			return card;
		}
		let draft = this.questionDrafts.get(item.group);
		if (draft === undefined || draft.answers.length !== questions.length) {
			draft = { step: 0, answers: questions.map(() => undefined), multi: new Map(), other: new Map(), sending: false, sent: false };
			this.questionDrafts.set(item.group, draft);
		}
		const currentDraft = draft;
		if (questions.length > 1) {
			const steps = append(card, $('.paradis-agent-chat-question-steps'));
			questions.forEach((question, index) => {
				const step = append(steps, $('button.paradis-agent-chat-question-step')) as HTMLButtonElement;
				step.type = 'button';
				step.classList.toggle('active', index === currentDraft.step);
				step.classList.toggle('done', currentDraft.answers[index] !== undefined);
				step.textContent = question.header ?? String(index + 1);
				store.add(addDisposableListener(step, EventType.CLICK, () => {
					currentDraft.step = index;
					this.rerenderQuestionCard();
				}));
			});
		}
		const index = Math.min(currentDraft.step, questions.length - 1);
		const question = questions[index];
		const block = append(card, $('.paradis-agent-chat-question'));
		if (question.header !== undefined && questions.length === 1) {
			append(block, $('span.paradis-agent-chat-question-header')).textContent = question.header;
		}
		append(block, $('.paradis-agent-chat-question-text')).textContent = question.text;
		const optionCount = question.options?.length ?? 0;
		const options = append(block, $('.paradis-agent-chat-question-options'));
		const multiSelect = question.multiSelect === true;
		const selected = currentDraft.multi.get(index) ?? new Set<number>();
		// 選択肢と「その他」は同時には使えない（1問の回答は1種類しか TUI へ送れない）。「その他」に打つと
		// 選択を外し、選択肢を選ぶと「その他」を空にする。見た目と送る内容を食い違わせないため。
		const optionButtons: { readonly button: HTMLButtonElement; icon: HTMLElement | undefined }[] = [];
		(question.options ?? []).forEach((option, optionIndex) => {
			const button = append(options, $('button.paradis-agent-chat-option')) as HTMLButtonElement;
			button.type = 'button';
			button.disabled = currentDraft.sending || currentDraft.sent;
			const chosen = multiSelect ? selected.has(optionIndex) : (currentDraft.answers[index]?.kind === 'option' && (currentDraft.answers[index] as { index: number }).index === optionIndex);
			button.classList.toggle('selected', chosen);
			let icon: HTMLElement | undefined;
			if (multiSelect) {
				icon = renderIcon(chosen ? Codicon.check : Codicon.circleLargeOutline);
				button.append(icon);
			}
			optionButtons.push({ button, icon });
			append(button, $('span.paradis-agent-chat-option-label')).textContent = `${optionIndex + 1}. ${option.label}`;
			if (option.description !== undefined) {
				append(button, $('span.paradis-agent-chat-option-description')).textContent = option.description;
			}
			store.add(addDisposableListener(button, EventType.CLICK, () => {
				currentDraft.other.delete(index);
				if (multiSelect) {
					// 描いた時点の集合ではなく今の集合から作る（「その他」に打って選択を外した後にも正しく動く）。
					const next = new Set(currentDraft.multi.get(index) ?? []);
					if (next.has(optionIndex)) {
						next.delete(optionIndex);
					} else {
						next.add(optionIndex);
					}
					currentDraft.multi.set(index, next);
					currentDraft.answers[index] = next.size > 0 ? { kind: 'multi', indices: [...next] } : undefined;
					this.rerenderQuestionCard();
					return;
				}
				currentDraft.answers[index] = { kind: 'option', index: optionIndex };
				// 1問だけで単一選択なら、TUI と同じく選んだ時点で送る。
				if (questions.length === 1) {
					this.submitQuestions(item.group, questions.length, currentDraft);
					return;
				}
				currentDraft.step = Math.min(index + 1, questions.length - 1);
				this.rerenderQuestionCard();
			}));
		});
		// 自由入力（TUI の「Other」）。
		const otherRow = append(block, $('.paradis-agent-chat-question-other'));
		// 自分で書いた答えを渡す口が無い種類（Antigravity CLI）は「その他」を出さない（paradisAgentDescriptor.ts の questionFreeText）
		if (paradisAgentDescriptor(state.agent)?.questionFreeText === false) {
			otherRow.style.display = 'none';
		}
		const otherInput = append(otherRow, $('input.paradis-agent-chat-other-input')) as HTMLInputElement;
		otherInput.type = 'text';
		otherInput.placeholder = localize('paradisAgentChat.otherPlaceholder', "その他（自由に入力）");
		otherInput.value = currentDraft.other.get(index) ?? '';
		otherInput.disabled = currentDraft.sending || currentDraft.sent;
		const otherComposing = { value: false };
		store.add(addDisposableListener(otherInput, 'compositionstart', () => { otherComposing.value = true; }));
		store.add(addDisposableListener(otherInput, 'compositionend', () => { otherComposing.value = false; }));
		const submit: { button?: Button } = {};
		const isReady = () => currentDraft.answers.every(answer => answer !== undefined);
		const applyOther = () => {
			const text = otherInput.value;
			currentDraft.other.set(index, text);
			if (text.trim().length > 0) {
				currentDraft.answers[index] = { kind: 'text', optionCount, text };
				// 選んでいた選択肢を外す（打鍵のたびに作り直すと入力欄のフォーカスが外れるので、表示だけ直す）。
				currentDraft.multi.delete(index);
				for (const entry of optionButtons) {
					entry.button.classList.remove('selected');
					if (entry.icon !== undefined) {
						const unchecked = renderIcon(Codicon.circleLargeOutline);
						entry.icon.replaceWith(unchecked);
						entry.icon = unchecked;
					}
				}
			} else if (currentDraft.answers[index]?.kind === 'text') {
				currentDraft.answers[index] = undefined;
			}
			// 打つたびにカードを作り直さず、送るボタンの押せる状態だけを合わせる。
			if (submit.button !== undefined) {
				submit.button.enabled = isReady() && !currentDraft.sending && !currentDraft.sent;
			}
		};
		store.add(addDisposableListener(otherInput, EventType.INPUT, applyOther));
		store.add(addDisposableListener(otherInput, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !otherComposing.value && !e.isComposing && e.keyCode !== 229) {
				e.preventDefault();
				e.stopPropagation();
				applyOther();
				if (currentDraft.answers[index] !== undefined) {
					if (index < questions.length - 1) {
						currentDraft.step = index + 1;
						this.rerenderQuestionCard();
					} else {
						this.submitQuestions(item.group, questions.length, currentDraft);
					}
				}
			}
		}));

		const footer = append(card, $('.paradis-agent-chat-card-footer'));
		const submitButton = submit.button = paradisAgentChatButton(footer, 'primary', store);
		submitButton.enabled = isReady() && !currentDraft.sending && !currentDraft.sent;
		submitButton.label = currentDraft.sending
			? localize('paradisAgentChat.sending', "送っています…")
			: currentDraft.sent
				? localize('paradisAgentChat.sent', "送りました")
				: localize('paradisAgentChat.submitAnswers', "回答を送る");
		store.add(submitButton.onDidClick(() => this.submitQuestions(item.group, questions.length, currentDraft)));
		append(footer, $('span.paradis-agent-chat-card-note')).textContent = currentDraft.error ?? (this.host.answersWithoutTerminal === true
			? (currentDraft.sent ? localize('paradisAgentChat.sentDirectNote', "送りました") : localize('paradisAgentChat.answerDirectNote', "答えはこの会話のこの確認にだけ返ります"))
			: currentDraft.sent
				? localize('paradisAgentChat.sentNote', "ターミナルに反映されるのを待っています")
				: localize('paradisAgentChat.answerInTerminalNote', "ターミナル側で答えた場合も自動的に閉じます"));
		footer.classList.toggle('error', currentDraft.error !== undefined);
		return card;
	}

	private rerenderQuestionCard(): void {
		this.stickToBottom = this.isAtBottom();
		this.render();
	}

	private submitQuestions(group: string, questionCount: number, draft: IParadisAgentChatQuestionDraft): void {
		const instanceId = this.instanceId;
		const token = this.token;
		if (instanceId === undefined || token === undefined || draft.sending || draft.sent || draft.answers.length !== questionCount) {
			return;
		}
		const answers = draft.answers.filter((answer): answer is ParadisAgentQuestionAnswer => answer !== undefined);
		if (answers.length !== questionCount) {
			return;
		}
		draft.sending = true;
		draft.error = undefined;
		this.rerenderQuestionCard();
		this.host.answerQuestions(instanceId, token, group, answers).then(error => {
			draft.sending = false;
			draft.sent = error === undefined;
			draft.error = error;
			this.rerenderQuestionCard();
			void this.session?.refresh();
		});
	}

	// ---- 許可の確認のカード ----------------------------------------------------------------------

	private renderApproval(message: IParadisAgentChatMessage, state: IParadisAgentChatState, store: DisposableStore): HTMLElement {
		const interaction = state.interaction;
		const pending = interaction?.kind === 'approval' && interaction.id === message.toolUseId;
		if (!pending) {
			const element = $('.paradis-agent-chat-step.approval-done');
			const row = append(element, $('.paradis-agent-chat-step-row.paradis-focus-ring-inset.static'));
			row.append(renderIcon(Codicon.shield), $('span.paradis-agent-chat-step-label', undefined, localize('paradisAgentChat.approvalAsked', "許可の確認")));
			paradisAppendVisibleText(append(row, $('span.paradis-agent-chat-step-arg')), message.text.replace(/\s+/g, ' '));
			return element;
		}
		return this.renderApprovalCard(interaction, state.approvalOperation, store);
	}

	/** 許可のカードの全文を開いているかの鍵（{@link expanded}）。 */
	private approvalFullKey(interactionId: string): string {
		return `approval:${interactionId}:full`;
	}

	private renderApprovalCard(interaction: Extract<IParadisAgentInteraction, { kind: 'approval' }>, shownOperation: IParadisAgentApprovalOperation | undefined, store: DisposableStore): HTMLElement {
		const card = $('.paradis-agent-chat-card.approval');
		const title = append(card, $('.paradis-agent-chat-card-title'));
		// 別の承認の中身を出さない
		const operation = shownOperation?.id === interaction.id ? shownOperation : undefined;
		const tool = operation?.tool ?? interaction.request?.tool;
		const content = paradisApprovalContent(operation);
		const plan = content.sections.some(section => section.kind === 'plan');
		const titleText = append(title, $('span'));
		titleText.before(renderIcon(Codicon.shield));
		paradisAppendVisibleText(titleText, plan
			? localize('paradisAgentChat.approvalTitlePlan', "計画を進めますか")
			: tool !== undefined
				? localize('paradisAgentChat.approvalTitleTool', "{0} の実行を許可しますか", tool)
				: interaction.title ?? localize('paradisAgentChat.approvalTitle', "操作を許可しますか"));
		this.appendApprovalContent(card, content.sections, this.approvalFullKey(interaction.id), store);
		const clipped = operation?.clipped === true;
		if (!content.known || clipped) {
			append(card, $('.paradis-agent-chat-approval-incomplete')).textContent = !content.known
				? localize('paradisAgentChat.approvalUnknown', "何を実行・変更するのかは、エージェントから届いていません。")
				: localize('paradisAgentChat.approvalClipped', "長すぎるため、途中までしか出していません。");
		} else if (content.sections.length === 0) {
			append(card, $('.paradis-agent-chat-approval-label')).textContent = localize('paradisAgentChat.approvalNoArguments', "引数はありません");
		}
		// 中身を全部は出せない許可は、ここでは許可させない（拒否はできる）。端末の無い会話（Bot）で中身が届かないものは、
		// ほかに答える場所が無いので、届いていないことを伝えたうえで今回だけの許可を残す（会話の間の許可は出さない）
		const incomplete = clipped || (!content.known && this.host.answersWithoutTerminal !== true);
		const description = content.description ?? (content.known ? undefined : interaction.detail);
		if (description !== undefined && description.length > 0) {
			const row = append(card, $('.paradis-agent-chat-approval-description'));
			append(row, $('span.paradis-agent-chat-approval-label')).textContent = localize('paradisAgentChat.approvalDescription', "エージェントの説明");
			paradisAppendVisibleText(append(row, $('span.paradis-agent-chat-approval-description-text')), description);
		}
		const approvalState = this.approvalStates.get(interaction.id);
		const footer = append(card, $('.paradis-agent-chat-card-footer'));
		const offered = interaction.choices ?? [];
		const choices = incomplete ? offered.filter(choice => choice.tone === 'deny') : content.known ? offered : offered.filter(choice => choice.id !== 'always');
		if (interaction.expired === true) {
			// 答えを待つのが終わった（Antigravity CLI の許可の hook の上限を過ぎた）。ここからは答えられないので、ターミナルへ案内する
			const back = paradisAgentChatButton(footer, 'primary', store);
			back.label = localize('paradisAgentChat.answerInTerminal', "ターミナルで答える");
			store.add(back.onDidClick(() => this._onDidRequestTerminal.fire()));
			append(footer, $('span.paradis-agent-chat-card-note')).textContent = localize('paradisAgentChat.approvalExpired', "時間切れ（端末で答えてください）");
			return card;
		}
		if (offered.length === 0) {
			// 中身を同期できなかった Codex の承認。ここからは答えられないので、ターミナルへ案内する。
			const back = paradisAgentChatButton(footer, 'primary', store);
			back.label = localize('paradisAgentChat.answerInTerminal', "ターミナルで答える");
			store.add(back.onDidClick(() => this._onDidRequestTerminal.fire()));
			return card;
		}
		if (interaction.answerOn === 'pc' || (incomplete && this.host.answersWithoutTerminal !== true)) {
			// 端末の確認の画面でしか許可できない（中身を全部は出せない・Claude Code の mod の `decider: 'person'`）。選択肢は拒否だけなので、許可はターミナルへ案内する
			const back = paradisAgentChatButton(footer, 'primary', store);
			back.label = localize('paradisAgentChat.answerInTerminal', "ターミナルで答える");
			store.add(back.onDidClick(() => this._onDidRequestTerminal.fire()));
		}
		for (const choice of choices) {
			const button = paradisAgentChatButton(footer, choice.tone === 'approve' ? 'primary' : 'secondary', store);
			button.label = choice.label;
			button.enabled = approvalState?.sending !== true && approvalState?.sent !== true;
			store.add(button.onDidClick(() => this.submitApproval(interaction.id, choice.id)));
		}
		// Claude Code の mod が待っている承認は、拒否に指示を添えられる（モバイルと同じ）
		if (interaction.answerVia === 'mod' && this.host.askApprovalDenyMessage !== undefined && choices.some(choice => choice.id === 'no')) {
			const button = paradisAgentChatButton(footer, 'secondary', store);
			button.label = localize('paradisAgentChat.denyWithMessage', "指示して拒否");
			button.enabled = approvalState?.sending !== true && approvalState?.sent !== true;
			store.add(button.onDidClick(async () => {
				// 書いている間にペインを切り替えても、元のペインのこの確認へ送る
				const instanceId = this.instanceId;
				const token = this.token;
				const message = await this.host.askApprovalDenyMessage?.().catch(() => undefined);
				if (message !== undefined && instanceId !== undefined && token !== undefined) {
					this.submitApproval(interaction.id, 'no', message, { instanceId, token });
				}
			}));
		}
		const note = append(footer, $('span.paradis-agent-chat-card-note'));
		note.textContent = approvalState?.error ?? (approvalState?.sending
			? localize('paradisAgentChat.sending', "送っています…")
			: incomplete && approvalState?.sent !== true
				? this.host.answersWithoutTerminal === true
					? localize('paradisAgentChat.approvalIncompleteDirect', "全部を確かめられないので、ここからは許可できません")
					: localize('paradisAgentChat.approvalIncomplete', "許可するときは、ターミナルで全部を確かめてから答えてください")
				: this.host.answersWithoutTerminal === true
					? (approvalState?.sent ? localize('paradisAgentChat.sentDirectNote', "送りました") : localize('paradisAgentChat.answerDirectNote', "答えはこの会話のこの確認にだけ返ります"))
					: approvalState?.sent
						? localize('paradisAgentChat.sentNote', "ターミナルに反映されるのを待っています")
						: localize('paradisAgentChat.answerInTerminalNote', "ターミナル側で答えた場合も自動的に閉じます"));
		footer.classList.toggle('error', approvalState?.error !== undefined);
		return card;
	}

	/**
	 * 許可を求めた操作の中身。初めはまとまりごとに先頭だけを出し、省いた量を添えて、その場で全文を開けるようにする。
	 */
	private appendApprovalContent(card: HTMLElement, sections: readonly IParadisApprovalSection[], fullKey: string, store: DisposableStore): void {
		if (sections.length === 0) {
			return;
		}
		const full = this.expanded.has(fullKey);
		const body = append(card, $('.paradis-agent-chat-approval-content'));
		body.classList.toggle('full', full);
		const previews = sections.map(section => paradisApprovalPreview(section.text));
		const hiddenSections = Math.max(0, sections.length - PARADIS_APPROVAL_PREVIEW_SECTIONS);
		for (const [index, section] of (full ? sections : sections.slice(0, PARADIS_APPROVAL_PREVIEW_SECTIONS)).entries()) {
			const row = append(body, $(`.paradis-agent-chat-approval-section.${section.kind}`));
			if (section.kind === 'arg') {
				// 短い引数は名前と値を 1 行に並べる（低いペインでも許可のボタンがトレイの外へ落ちにくくする）
				row.classList.toggle('inline', section.text.length <= 60 && !/[\r\n]/.test(section.text));
				paradisAppendVisibleText(append(row, $('span.paradis-agent-chat-approval-label.name')), section.name ?? '');
			} else {
				const label = this.approvalSectionLabel(section.kind);
				row.setAttribute('role', 'group');
				row.setAttribute('aria-label', label);
				// 見れば分かるもの（コマンド・パス・URL・計画）には、見出しを付けない
				if (section.kind === 'removed' || section.kind === 'added' || section.kind === 'content') {
					append(row, $('span.paradis-agent-chat-approval-label')).textContent = label;
				}
			}
			paradisAppendVisibleText(append(row, $('pre.paradis-agent-chat-card-detail')), full ? section.text : previews[index].text);
		}
		const hiddenLines = previews.slice(0, PARADIS_APPROVAL_PREVIEW_SECTIONS).reduce((sum, preview) => sum + preview.hiddenLines, 0);
		const hiddenChars = previews.slice(0, PARADIS_APPROVAL_PREVIEW_SECTIONS).reduce((sum, preview) => sum + preview.hiddenChars, 0);
		if (hiddenChars === 0 && hiddenSections === 0) {
			return;
		}
		const hidden = [
			...(hiddenLines > 0 ? [localize('paradisAgentChat.approvalHiddenLines', "{0} 行", hiddenLines)] : []),
			...(hiddenChars > 0 ? [localize('paradisAgentChat.approvalHiddenChars', "{0} 字", hiddenChars)] : []),
			...(hiddenSections > 0 ? [localize('paradisAgentChat.approvalHiddenSections', "{0} 項目", hiddenSections)] : []),
		].join(localize('paradisAgentChat.approvalHiddenSeparator', "・"));
		const toggle = append(card, $('button.paradis-agent-chat-link.paradis-agent-chat-approval-toggle')) as HTMLButtonElement;
		toggle.type = 'button';
		toggle.setAttribute('aria-expanded', String(full));
		toggle.textContent = full ? localize('paradisAgentChat.diffCollapse', "たたむ") : localize('paradisAgentChat.approvalShowFull', "全文を表示（残り {0}）", hidden);
		store.add(addDisposableListener(toggle, EventType.CLICK, () => this.toggleExpanded(fullKey, true)));
	}

	private approvalSectionLabel(kind: Exclude<IParadisApprovalSection['kind'], 'arg'>): string {
		switch (kind) {
			case 'command': return localize('paradisAgentChat.approvalCommand', "コマンド");
			case 'path': return localize('paradisAgentChat.approvalPath', "ファイル");
			case 'url': return localize('paradisAgentChat.approvalUrl', "URL");
			case 'removed': return localize('paradisAgentChat.approvalRemoved', "置き換え前");
			case 'added': return localize('paradisAgentChat.approvalAdded', "置き換え後");
			case 'content': return localize('paradisAgentChat.approvalContent', "書き込む内容");
			case 'plan': return localize('paradisAgentChat.approvalPlan', "計画");
		}
	}

	private submitApproval(interactionId: string, choiceId: string, denyMessage?: string, target?: { readonly instanceId: number; readonly token: string }): void {
		const instanceId = target?.instanceId ?? this.instanceId;
		const token = target?.token ?? this.token;
		if (instanceId === undefined || token === undefined) {
			return;
		}
		// 結果は、送っている間に表示やタブを切り替えても元のペインへ書く（今の this.token ではなく）。
		const states = this.host.cardStates(token).approvals;
		const previous = states.get(interactionId);
		if (previous?.sending || previous?.sent) {
			return;
		}
		states.set(interactionId, { sending: true });
		this.rerenderQuestionCard();
		this.host.answerApproval(instanceId, token, interactionId, choiceId, denyMessage).then(error => {
			// 送れたら、TUI が消費して承認が消えるまで押せないままにする（押し直した `1`+Enter が入力欄へ流れるため）。
			states.set(interactionId, error !== undefined ? { sending: false, error } : { sending: false, sent: true });
			if (this.token === token && !this._store.isDisposed) {
				this.rerenderQuestionCard();
				void this.session?.refresh();
			}
		});
	}

	/** 会話の中にカードが無い承認（中身を同期できなかった Codex の承認）を最下部に出す。 */
	private renderFallbackApproval(state: IParadisAgentChatState | undefined): void {
		const interaction = state?.interaction;
		const hasCard = interaction?.kind === 'approval' && state!.messages.some(message => message.tool === 'approval_request' && message.toolUseId === interaction.id);
		const signature = interaction?.kind === 'approval' && !hasCard ? JSON.stringify([interaction, this.approvalStates.get(interaction.id), state!.approvalOperation?.id, this.expanded.has(this.approvalFullKey(interaction.id))]) : '';
		if (this.fallbackCard.dataset.signature === signature) {
			return;
		}
		this.fallbackCard.dataset.signature = signature;
		this.fallbackStore.clear();
		clearNode(this.fallbackCard);
		if (interaction?.kind === 'approval' && !hasCard) {
			this.fallbackCard.appendChild(this.renderApprovalCard(interaction, state!.approvalOperation, this.fallbackStore));
		}
	}

	/** Codex の非同期の質問のカード（まだ答えていない問い。呼び出しごとに 1 枚）。 */
	/** 台帳のボード・Bot の問いを、会話の最後（生成中の行の上）にカードで出す。答えは台帳へ送る。 */
	private renderLedgerAsks(state: IParadisAgentChatState | undefined): void {
		const humanAsk = this.host.humanAsk;
		const token = this.token;
		const all = humanAsk?.snapshot.entries ?? [];
		// 待っている間に出していた問いが答えられた・取り下げになったら、受信箱と同じく少しの間「回答済み」として同じ位置に残す
		for (const key of [...this.ledgerShownWaiting]) {
			const current = all.find(entry => entry.key === key);
			if (current?.state === 'waiting') {
				continue;
			}
			this.ledgerShownWaiting.delete(key);
			if (current !== undefined && !this.ledgerLingering.has(key)) {
				const timer = setTimeout(() => {
					this.ledgerLingering.deleteAndDispose(key);
					this.render();
				}, PARADIS_AGENT_CHAT_LEDGER_LINGER_MS);
				this.ledgerLingering.set(key, toDisposable(() => clearTimeout(timer)));
			}
		}
		const entries = humanAsk !== undefined && token !== undefined && state !== undefined
			? paradisAgentChatLedgerAsks(all, token, state.interaction?.kind === 'question', new Set(this.ledgerLingering.keys()))
			: [];
		for (const entry of entries) {
			if (entry.state === 'waiting') {
				this.ledgerShownWaiting.add(entry.key);
			}
		}
		for (const key of [...this.ledgerStates.keys()]) {
			if (!entries.some(entry => entry.key === key)) {
				this.ledgerStates.delete(key);
			}
		}
		// カードが出た・消えた・並びが変わった・回答済みになった直後は、少しの間ボタンを効かせない（ここから送った分の
		// 「届けています」は押した本人の操作なので数えない）
		const order = entries.map(entry => `${entry.key} ${entry.state} ${entry.failedAt ?? ''}`).join('\n');
		if (order !== this.ledgerOrder) {
			if (entries.length > 0) {
				this.ledgerGuardUntil = Date.now() + PARADIS_AGENT_CHAT_LEDGER_SHIFT_GUARD_MS;
			}
			this.ledgerOrder = order;
		}
		const signature = JSON.stringify(entries.map(entry => [entry, this.ledgerStates.get(entry.key)]));
		if (this.ledgerCard.dataset.signature === signature) {
			return;
		}
		this.ledgerCard.dataset.signature = signature;
		this.ledgerStore.clear();
		clearNode(this.ledgerCard);
		if (humanAsk === undefined) {
			return;
		}
		const cardHost: IParadisAgentChatLedgerAskCardHost = {
			answer: (key, answer) => {
				if (this.ledgerStates.get(key)?.sending) {
					return;
				}
				this.ledgerStates.set(key, { ...this.ledgerStates.get(key), sending: true });
				this.render();
				void humanAsk.answer(key, answer).then(result => {
					if (this._store.isDisposed) {
						return;
					}
					if (result.ok) {
						this.ledgerStates.delete(key);
					} else {
						this.ledgerStates.set(key, { ...this.ledgerStates.get(key), sending: false, refused: paradisInboxAskRefusedText(result.reason) });
					}
					this.render();
				});
			},
			openDialog: (key, focusText) => {
				const container = this.element.closest<HTMLElement>('.monaco-workbench') ?? this.element.ownerDocument.body;
				this.ledgerDialog.value = new ParadisInboxAskDialog({ container, key, focusText, onClose: () => this.ledgerDialog.clear() }, humanAsk);
			},
			guardUntil: () => this.ledgerGuardUntil,
		};
		let overflowed = false;
		for (const entry of entries) {
			const cardState = this.ledgerStates.get(entry.key) ?? { sending: false };
			const { element, card } = paradisRenderAgentChatLedgerAskCard(entry, cardState, cardHost, this.hoverService, this.ledgerStore);
			this.ledgerCard.appendChild(element);
			// 受信箱と同じく、描いた後に中身が枠から溢れたら、行の中で答えさせずモーダルへ回す
			if (cardState.overflowing !== true && card.overflows?.() === true) {
				this.ledgerStates.set(entry.key, { ...cardState, overflowing: true });
				overflowed = true;
			}
		}
		if (overflowed) {
			this.renderLedgerAsks(state);
		}
	}

	private renderAsyncQuestions(state: IParadisAgentChatState | undefined): void {
		const questions = state?.asyncQuestions ?? [];
		const drafts = this.asyncDrafts;
		// 中継の台帳から消えた問いの書きかけと「送った」の印は捨てる（会話を取り直している間は捨てない。消えたように
		// 見えている間に「送った」を捨てると、返信を読む前に同じ問いをもう一度送れてしまう）
		if (state !== undefined) {
			const ids = new Set(questions.map(question => question.id));
			for (const id of [...drafts.sent]) {
				if (!ids.has(id)) {
					drafts.sent.delete(id);
				}
			}
			for (const id of [...drafts.answers.keys()]) {
				if (!ids.has(id)) {
					drafts.answers.delete(id);
				}
			}
		}
		const busy = state?.busy === true;
		const signature = paradisAsyncQuestionsSignature(questions, drafts, busy);
		if (this.asyncCard.dataset.signature === signature) {
			return;
		}
		this.asyncCard.dataset.signature = signature;
		this.asyncStore.clear();
		clearNode(this.asyncCard);
		for (const group of paradisGroupAsyncQuestions(questions)) {
			// 送り終えた問いは、台帳から消えるまでカードに出さない（同じ問いを二度送らせない）
			const unsent = group.filter(question => !drafts.sent.has(question.id));
			if (unsent.length > 0) {
				this.asyncCard.appendChild(paradisRenderAsyncQuestionCard(unsent, drafts, busy, this.asyncStore, {
					rerender: () => this.rerenderQuestionCard(),
					submit: callId => this.submitAsyncQuestions(callId),
				}));
			}
		}
	}

	private submitAsyncQuestions(callId: string): void {
		const instanceId = this.instanceId;
		const token = this.token;
		const drafts = this.asyncDrafts;
		const questions = (this.session?.state?.asyncQuestions ?? []).filter(question => question.callId === callId);
		const reply = paradisBuildAsyncReplyFromDrafts(questions, drafts);
		if (instanceId === undefined || token === undefined || drafts.sending !== undefined || reply === undefined) {
			return;
		}
		drafts.sending = callId;
		drafts.error = undefined;
		this.rerenderQuestionCard();
		this.host.sendMessage(instanceId, token, reply.text).then(error => {
			drafts.sending = undefined;
			if (error !== undefined) {
				drafts.error = { callId, message: error };
			} else {
				for (const id of reply.ids) {
					drafts.sent.add(id);
				}
			}
			if (this.token === token && !this._store.isDisposed) {
				this.rerenderQuestionCard();
				void this.session?.refresh();
			}
		});
	}

	// ---- 生成中・実行中の様子 ----------------------------------------------------------------------

	private renderLive(state: IParadisAgentChatState | undefined): void {
		// 許可・質問を待っている間は、会話の印と入力欄の真上のカードが知らせる（「許可を待っています」を 3 か所に重ねない）
		const live = state?.live?.phase === 'permission' && state.interaction !== null ? null : state?.live ?? null;
		const signature = live === null ? '' : JSON.stringify([live.phase, live.tool, live.detail, live.text, live.startedAt, this.plainReplies()]);
		if (signature === this.lastLiveSignature) {
			this.updateLiveClock();
			return;
		}
		const isLiveText = live !== null && live.phase === 'message' && live.text !== undefined && live.text.length > 0;
		if (isLiveText && live.startedAt === this.liveTextStartedAt) {
			// 同じ返答の本文が伸びただけ。前に描いてから間隔が空くまで待ち、その時点の最新の本文で描く
			const wait = LIVE_TEXT_RENDER_INTERVAL_MS - (Date.now() - this.liveTextRenderedAt);
			if (wait > 0) {
				if (!this.liveTextScheduler.isScheduled()) {
					this.liveTextScheduler.schedule(wait);
				}
				return;
			}
		}
		// 返答が終わった・段階が変わったときはすぐ描く（確定した返答と同じ文を生成中の吹き出しに残さない）
		this.liveTextScheduler.cancel();
		this.liveTextStartedAt = isLiveText ? live.startedAt : undefined;
		this.lastLiveSignature = signature;
		this.liveMarkdown.clear();
		this.liveClock = undefined;
		clearNode(this.liveElement);
		if (live === null) {
			return;
		}
		const bubble = append(this.liveElement, $('.paradis-agent-chat-live'));
		bubble.dataset.phase = live.phase;
		if (live.phase === 'message' && live.text !== undefined && live.text.length > 0) {
			const message = this.renderAgentMessage(state, true);
			bubble.classList.add('with-face');
			bubble.appendChild(message.element);
			const body = append(message.bubble, $('.paradis-agent-chat-markdown'));
			const rendered = this.renderMarkdown(live.text, true);
			this.liveMarkdown.value = rendered;
			this.liveTextRenderedAt = Date.now();
			body.appendChild(rendered.element);
			return;
		}
		const line = append(bubble, $('.paradis-agent-chat-live-line'));
		const spinner = renderIcon(ThemeIcon.modify(Codicon.loading, 'spin'));
		line.append(spinner, $('span.paradis-agent-chat-live-label', undefined, this.liveLabel(live)));
		this.liveClock = append(line, $('span.paradis-agent-chat-live-clock'));
		if (live.detail !== undefined && live.phase !== 'permission') {
			append(bubble, $('.paradis-agent-chat-live-detail')).textContent = live.detail;
		}
		this.updateLiveClock();
	}

	/**
	 * Codex の選択画面を読み直し、帯を合わせる。変わったら true（送れない理由も変わるので描き直す）。承認・質問・Codex の
	 * 質問を待っている間は、それぞれのカードと文言が出るので帯は出さない。
	 */
	private updateChoiceMenu(state: IParadisAgentChatState | undefined): boolean {
		// 読むだけの写しは、待っている質問・終了・選択画面を見ない（帯を出さない）
		const waiting = this.host.readOnly !== true && this.visible && this.instanceId !== undefined && state !== undefined && !state.agentExited && state.interaction === null;
		const codexQuestion = waiting && state.agent === 'codex' && paradisPendingCodexQuestion(state.messages) !== undefined;
		const menu = waiting && state.agent === 'codex' && !codexQuestion
			? this.host.readChoiceMenu?.(this.instanceId!)
			: undefined;
		this.choiceMenu = menu;
		// Claude Code の画面（/model など）は mod に聞いた答え（askPanel）。承認・質問が出たら帯は出さない
		const panel = waiting && state.agent === 'claude' ? this.panel : undefined;
		this.panelShown = panel !== undefined;
		// 吹き出しでは進められない場面（会話が見つかる前の初回設定・ログインの画面、Codex の TUI の質問、エージェントの終了）も、
		// 同じ帯から開けるようにする（勝手にターミナルへは切り替えない）
		const other = menu === undefined && panel === undefined && this.visible && this.host.readOnly !== true ? this.otherTerminalBand(state, codexQuestion) : undefined;
		// Codex の質問と「Implement this plan?」は、画面を確かめて数字を打てるものだけ帯の中で選べるようにする（paradisCodexChoiceKeys.ts）
		const readable = codexQuestion && other !== undefined && this.host.answerCodexQuestion !== undefined ? paradisCodexPendingQuestion(paradisPendingCodexQuestion(state.messages)) : undefined;
		const codexPending = readable !== undefined && readable.callId !== this.codexQuestionFailedCallId ? readable : undefined;
		if (codexPending === undefined || this.codexQuestionDraft?.callId !== codexPending.callId) {
			this.codexQuestionDraft = codexPending !== undefined ? { callId: codexPending.callId, choices: codexPending.questions.map(() => undefined), step: 0, sending: false } : undefined;
		}
		const planOptions = menu?.kind === 'plan_implement' && this.host.answerCodexPlanMenu !== undefined && menu.options.length <= 9 ? menu.options.map((text, index) => ({ n: index + 1, text })) : undefined;
		const planSending = this.codexPlanMenuSendingToken !== undefined && this.codexPlanMenuSendingToken === this.token;
		const draft = this.codexQuestionDraft;
		const currentQuestion = codexPending !== undefined && draft !== undefined ? codexPending.questions[draft.step] : undefined;
		const detail = currentQuestion !== undefined
			? (codexPending!.questions.length > 1 ? `${draft!.step + 1}/${codexPending!.questions.length} ${currentQuestion.text}` : currentQuestion.text)
			: menu !== undefined ? menu.title : panel?.command !== undefined ? `/${panel.command}` : other?.detail;
		const signature = menu !== undefined ? JSON.stringify(['menu', menu.kind, detail ?? '', planOptions?.map(option => option.text) ?? [], planSending])
			: panel !== undefined ? JSON.stringify(['panel', detail ?? ''])
				: other !== undefined ? JSON.stringify(['other', other.title, detail ?? '', draft?.callId ?? '', draft?.step ?? 0, draft?.sending ?? false]) : '';
		if (signature === this.terminalBandSignature) {
			return false;
		}
		this.terminalBandSignature = signature;
		this.terminalBandStore.clear();
		clearNode(this.terminalBand);
		this.terminalBand.style.display = signature === '' ? 'none' : '';
		if (signature !== '') {
			this.terminalBand.append(renderIcon(Codicon.terminal));
			const text = append(this.terminalBand, $('.paradis-agent-chat-terminal-band-text'));
			append(text, $('span.paradis-agent-chat-terminal-band-title')).textContent = other?.title ?? (planOptions !== undefined && planOptions.length > 0
				? localize('paradisAgentChat.planMenuBand', "計画を実装するか選んでください")
				: localize('paradisAgentChat.terminalBand', "この操作はターミナルで続けます"));
			if (detail !== undefined && detail.length > 0) {
				append(text, $('span.paradis-agent-chat-terminal-band-detail')).textContent = detail;
			}
			if (planOptions !== undefined && planOptions.length > 0) {
				this.renderCodexPlanMenuChoices(planOptions, planSending);
			} else if (codexPending !== undefined && currentQuestion !== undefined && draft !== undefined) {
				this.renderCodexQuestionChoices(codexPending, draft);
			}
			const open = paradisAgentChatButton(this.terminalBand, 'secondary', this.terminalBandStore);
			open.label = localize('paradisAgentChat.openTerminal', "ターミナルを開く");
			// Codex の選択画面は消えたのを画面で見られるので、選び終えたらチャットへ戻す。Claude Code の画面は戻さない
			this.terminalBandStore.add(open.onDidClick(() => menu !== undefined ? this._onDidRequestTerminalForChoice.fire() : this._onDidRequestTerminal.fire()));
		}
		return true;
	}

	/** 帯の中の「Implement this plan?」の選択肢（数字を 1 つ打つ）。 */
	private renderCodexPlanMenuChoices(options: readonly IParadisCodexPlanMenuOption[], sending: boolean): void {
		const choices = append(this.terminalBand, $('.paradis-agent-chat-terminal-band-choices'));
		for (const option of options) {
			const button = paradisAgentChatButton(choices, 'secondary', this.terminalBandStore);
			button.label = `${option.n}. ${paradisCodexPlanMenuLabel(option)}`;
			button.setTitle(`${option.n}. ${option.text}`);
			button.enabled = !sending;
			this.terminalBandStore.add(button.onDidClick(() => {
				const instanceId = this.instanceId;
				const token = this.token;
				if (instanceId === undefined || token === undefined || this.codexPlanMenuSendingToken !== undefined || this.host.answerCodexPlanMenu === undefined) {
					return;
				}
				this.codexPlanMenuSendingToken = token;
				this.updateChoiceMenu(this.session?.state);
				this.host.answerCodexPlanMenu(instanceId, token, option).then(error => this.finishCodexChoice(token, error), () => this.finishCodexChoice(token, CODEX_CHOICE_SEND_ERROR()))
					.finally(() => {
						this.codexPlanMenuSendingToken = undefined;
						this.updateChoiceMenu(this.session?.state);
					});
			}));
		}
	}

	/** 帯の中の Codex の質問の選択肢（問いごとに 1 つ選び、最後の問いで全部を打つ）。 */
	private renderCodexQuestionChoices(question: IParadisCodexPendingQuestion, draft: IParadisCodexQuestionDraft): void {
		const current = question.questions[draft.step];
		const choices = append(this.terminalBand, $('.paradis-agent-chat-terminal-band-choices'));
		current.options.forEach((option, index) => {
			const button = paradisAgentChatButton(choices, 'secondary', this.terminalBandStore);
			button.label = `${index + 1}. ${option.label}`;
			button.setTitle(option.description !== undefined ? `${index + 1}. ${option.label}\n${option.description}` : `${index + 1}. ${option.label}`);
			button.enabled = !draft.sending;
			this.terminalBandStore.add(button.onDidClick(() => {
				const instanceId = this.instanceId;
				const token = this.token;
				if (instanceId === undefined || token === undefined || draft.sending || this.codexQuestionDraft !== draft || this.host.answerCodexQuestion === undefined) {
					return;
				}
				draft.choices[draft.step] = index;
				if (draft.step < question.questions.length - 1) {
					draft.step++;
					this.updateChoiceMenu(this.session?.state);
					return;
				}
				draft.sending = true;
				this.updateChoiceMenu(this.session?.state);
				const picked = draft.choices.map(choice => choice ?? -1);
				const settle = (error: string | undefined) => {
					this.finishCodexChoice(token, error);
					// 送れたら、会話の記録に答えが届いて質問が待ちから外れるまでボタンを押せないままにする。送れなかったら、
					// 途中まで打った問いが画面で進んでいることがあるので、選び直させずにターミナルへ案内する
					if (error !== undefined) {
						this.codexQuestionFailedCallId = draft.callId;
						if (this.codexQuestionDraft === draft) {
							this.codexQuestionDraft = undefined;
						}
					}
					this.updateChoiceMenu(this.session?.state);
				};
				this.host.answerCodexQuestion(instanceId, token, draft.callId, picked).then(settle, () => settle(CODEX_CHOICE_SEND_ERROR()));
			}));
		});
	}

	/** 帯から打った後。送れなかった理由は入力欄の下に出す。 */
	private finishCodexChoice(token: string, error: string | undefined): void {
		if (this._store.isDisposed || this.token !== token) {
			return;
		}
		if (error !== undefined) {
			this.composer.showNotice(error);
			const current = this.session?.state;
			this.errorStateSignature = current === undefined ? '' : `${current.epoch}:${current.rev}:${current.interaction?.id ?? ''}:${current.busy}`;
		}
		void this.session?.refresh();
	}

	/** 選択画面・Claude Code の画面のほかに「ターミナルを開く」の帯を出す場面。無ければ undefined。 */
	private otherTerminalBand(state: IParadisAgentChatState | undefined, codexQuestion: boolean): { readonly title: string; readonly detail?: string } | undefined {
		if (state === undefined) {
			return this.guide()?.band;
		}
		if (state.agentExited) {
			return { title: localize('paradisAgentChat.exitedBand', "エージェントは終了しました"), detail: localize('paradisAgentChat.exitedBandDetail', "ターミナルで確かめてください") };
		}
		return codexQuestion ? { title: localize('paradisAgentChat.codexQuestionBand', "Codex が質問しています"), detail: localize('paradisAgentChat.codexQuestionBandDetail', "ターミナルで答えてください") } : undefined;
	}

	/** 会話が無いときに送れない理由（呼ぶ側の案内が送れると言えば、送れる）。 */
	private noSessionBlockedReason(): string | undefined {
		const guide = this.guide();
		if (guide?.sendable === true) {
			return undefined;
		}
		return guide !== undefined
			? localize('paradisAgentChat.blockedWaitingSession', "会話が始まると話しかけられます")
			: localize('paradisAgentChat.blockedNoSession', "エージェントの会話が見つかりません");
	}

	private guide(): IParadisAgentChatGuide | undefined {
		return this.instanceId !== undefined ? this.host.chatGuide?.(this.instanceId) : undefined;
	}

	/**
	 * PC の Claude Code で画面（/model など）が開いているかを mod に聞く。聞くのは、Claude Code のペインのチャットを開いたとき、
	 * チャットから / で始まる文を送った少し後、帯を出している間（{@link PANEL_RECHECK_TICKS} 秒ごと）だけ。分からない
	 * （mod が無い・古い・作業中など）ときは帯を出さない。
	 */
	private askPanel(): void {
		const token = this.token;
		const state = this.session?.state;
		this.panelAskWhenLoaded = token !== undefined && this.visible && state === undefined;
		if (token === undefined || this.panelAsking || !this.visible || state?.agent !== 'claude' || this.host.isDialogOpen === undefined) {
			return;
		}
		this.panelAsking = true;
		void this.host.isDialogOpen(token).catch(() => undefined).then(open => {
			this.panelAsking = false;
			if (this._store.isDisposed || this.token !== token) {
				return;
			}
			const next = open === true ? { command: this.panel?.command ?? this.panelCommand } : undefined;
			if (next?.command !== this.panel?.command || (next === undefined) !== (this.panel === undefined)) {
				this.panel = next;
				this.render();
			}
		});
	}

	private liveLabel(live: IParadisAgentLiveState): string {
		switch (live.phase) {
			case 'tool':
				return live.tool !== undefined
					? localize('paradisAgentChat.liveTool', "{0} を実行しています", live.tool)
					: localize('paradisAgentChat.liveToolUnknown', "ツールを実行しています");
			case 'permission':
				// AskUserQuestion も中継では permission の段階になる。
				return live.tool === 'AskUserQuestion'
					? localize('paradisAgentChat.liveQuestion', "質問への回答を待っています")
					: localize('paradisAgentChat.livePermission', "許可を待っています");
			case 'message':
				return localize('paradisAgentChat.liveMessage', "返答を書いています");
			default:
				return localize('paradisAgentChat.liveThinking', "考えています");
		}
	}

	private updateLiveClock(): void {
		const live = this.session?.state?.live;
		const clock = this.liveClock;
		if (clock === undefined || live === null || live === undefined) {
			return;
		}
		const seconds = live.elapsedSeconds !== undefined && live.source !== 'hook'
			? live.elapsedSeconds + Math.max(0, Math.round((Date.now() - live.updatedAt) / 1000))
			: Math.max(0, Math.round((Date.now() - live.startedAt) / 1000));
		clock.textContent = seconds < 60
			? localize('paradisAgentChat.clockSeconds', "{0}秒", seconds)
			: localize('paradisAgentChat.clockMinutes', "{0}分{1}秒", Math.floor(seconds / 60), String(seconds % 60).padStart(2, '0'));
	}

	// ---- 送信 ----------------------------------------------------------------------------------

	private submit(text: string): void {
		const instanceId = this.instanceId;
		const token = this.token;
		if (instanceId === undefined || token === undefined) {
			return;
		}
		this.composer.showNotice(undefined);
		const command = /^\/([A-Za-z0-9:_-]+)/.exec(text.trim())?.[1];
		const states = this.host.cardStates(token);
		states.composer.sending = true;
		this.composer.setSending(true);
		this.host.sendMessage(instanceId, token, text).then(error => {
			states.composer.sending = false;
			// 送っている間に別のペインへ切り替えた・閉じたなら、今の入力欄には何もしない。ただし切り替えた
			// ときに入力欄の文が下書きへ移っているので、送れた文のままならそれを消す（戻って Enter を押すと二重に送るため）。
			if (this._store.isDisposed || this.token !== token) {
				if (error === undefined && this.host.getDraft(token) === text) {
					this.host.setDraft(token, '');
				}
				return;
			}
			this.composer.setSending(false);
			if (error !== undefined) {
				this.composer.showNotice(error);
				const current = this.session?.state;
				this.errorStateSignature = current === undefined ? '' : `${current.epoch}:${current.rev}:${current.interaction?.id ?? ''}:${current.busy}`;
				return;
			}
			this.composer.clearAfterSend(text);
			this.stickToBottom = true;
			void this.session?.refresh();
			if (command !== undefined && this.session?.state?.agent === 'claude') {
				// /model などは送った後に画面を開く。開き終えた頃に聞く
				this.panelCommand = command;
				this.panelAfterSend.value = disposableTimeout(() => this.askPanel(), PANEL_CHECK_AFTER_SEND_MS);
			}
		});
	}
}

/** 会話の最後の利用者の発言の rev（それより後ろが今のターン）。無ければ -1。 */
function paradisLastUserRev(state: IParadisAgentChatState): number {
	for (let index = state.messages.length - 1; index >= 0; index--) {
		const message = state.messages[index];
		if (message.role === 'user' && message.kind === 'text') {
			return message.rev;
		}
	}
	return -1;
}

/**
 * ファイルのドラッグか（エクスプローラーや OS のファイル）。エディタのタブ・グループ（LocalSelectionTransfer）と
 * ターミナルのタブ（`Terminals`）のドラッグは含めない。
 */
function paradisIsFileDrag(e: DragEvent): boolean {
	if (LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>().hasData(DraggedEditorIdentifier.prototype)
		|| LocalSelectionTransfer.getInstance<DraggedEditorGroupIdentifier>().hasData(DraggedEditorGroupIdentifier.prototype)
		|| containsDragType(e, 'Terminals')) {
		return false;
	}
	return containsDragType(e, DataTransfers.FILES, DataTransfers.RESOURCES, CodeDataTransfers.FILES);
}

/** 圧縮の区切りと要約の見出し（{@link IParadisAgentChatMessage.compaction} から作る）。ほかの知らせは undefined。 */
function paradisCompactionNoticeLabel(message: IParadisAgentChatMessage): string | undefined {
	const compaction = message.compaction;
	if (message.noticeSource === 'compact-summary') {
		return compaction?.summaryChars !== undefined
			? localize('paradisAgentChat.compactSummaryChars', "Summary of the earlier conversation ({0} characters)", compaction.summaryChars.toLocaleString())
			: localize('paradisAgentChat.compactSummary', "Summary of the earlier conversation");
	}
	if (message.noticeSource !== 'compaction') {
		return undefined;
	}
	const title = compaction?.trigger === 'manual'
		? localize('paradisAgentChat.compactedManual', "Context compacted (manual)")
		: compaction?.trigger === 'auto'
			? localize('paradisAgentChat.compactedAuto', "Context compacted automatically")
			: localize('paradisAgentChat.compacted', "Context compacted");
	return compaction?.tokensBefore !== undefined && compaction.tokensAfter !== undefined
		? localize('paradisAgentChat.compactedTokens', "{0}: {1} to {2} tokens", title, compaction.tokensBefore.toLocaleString(), compaction.tokensAfter.toLocaleString())
		: title;
}
