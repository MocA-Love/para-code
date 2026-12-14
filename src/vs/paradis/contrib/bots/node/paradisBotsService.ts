/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot の台帳のサービス（shared process）。Bot の一覧と作業項目を持ち、保存し、変わったら知らせる。
//
// - Bot の書き込み（bot_item_* の道具）と持ち主の書き込み（画面）の両方がここを通る。書き込みは 1 つずつ順に
//   行い、保存できなかったら元の中身へ戻して断る。
// - 「Needs you」の項目は、「聞く・答える」の台帳（humanAsk）へ丸ごと知らせ直す（{@link syncAsks}）。
//   あちらはメモリだけの索引なので、起動時と変更のたびに今の待ちを全部送る。答えが来たら持ち主のコメント
//   として項目に書き、作業中へ戻す。
// - どのペインがどの Bot かは {@link ParadisBotPanes} が持つ。

import { IntervalTimer, RunOnceScheduler, TimeoutTimer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IParadisHumanAskAnswerRequest, paradisHumanAskKey, paradisSanitizeHumanAskInput } from '../../humanAsk/common/paradisHumanAsk.js';
import { ParadisHumanAskService } from '../../humanAsk/node/paradisHumanAskChannel.js';
import { PARADIS_PANE_TOKEN_ENV_VAR } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { ParadisStructuredAgentPanes, paradisStructuredAgentPanes } from '../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { paradisBotMessageCleanText } from '../common/paradisBotMessages.js';
import { PARADIS_BOTS_ASK_OWNER, paradisBotAnswerComment, paradisBotAskId, paradisBotAskInput, paradisBotItemMailText, paradisParseBotAskId } from '../common/paradisBotAsk.js';
import {
	EMPTY_PARADIS_BOT_ITEMS_STATE,
	IParadisBotItem,
	IParadisBotItemChanges,
	IParadisBotItemOwnerComment,
	IParadisBotItemsState,
	PARADIS_BOT_ITEMS_BYTE_LIMIT,
	PARADIS_BOT_ITEMS_VERSION,
	ParadisBotItemsResult,
	ParadisBotItemStatus,
	paradisBotItemAdd,
	paradisBotItemLinkBoardTask,
	paradisBotItemNoteBoardStep,
	paradisBotItemNoteFromBot,
	paradisBotItemOwnerComment,
	paradisBotItemOwnerSnooze,
	paradisBotItemOwnerStatus,
	paradisBotItemsMarkDelivered,
	paradisBotItemsOf,
	paradisBotItemsPendingMail,
	paradisBotItemsToStored,
	paradisBotItemsRemoveBot,
	paradisBotItemUndelivered,
	paradisBotItemUpdate,
	paradisBotItemWaitsForOwner,
	paradisIsBotItemSnoozed,
} from '../common/paradisBotItems.js';
import { EMPTY_PARADIS_BOTS_STATE, IParadisBot, IParadisBotCreateInput, IParadisBotPatch, IParadisBotsState, PARADIS_BOTS_VERSION, paradisBotCreate, paradisBotRemove, paradisBotUpdate, IParadisBotStructuredConsentState, PARADIS_BOT_STRUCTURED_CONSENT_VERSION, ParadisBotStructuredChatDefault, paradisBotStructuredChatDefault, paradisBotStructuredDefaultCovers } from '../common/paradisBots.js';
import { IParadisBotGithubView, PARADIS_BOT_GITHUB_OFF_VIEW } from '../common/paradisBotGithub.js';
import { IParadisBotLaunch, IParadisBotLaunchOptions, IParadisBotRevealRequest, IParadisBotSleepingChat, IParadisBotsSnapshot, IParadisBotStopRequest, ParadisBotPanePurpose, ParadisBotsServiceResult, paradisBotSummary } from '../common/paradisBotsApi.js';
import { IParadisAgentCommandTemplate, paradisResolveAgentLaunchFlags } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { IParadisBotMemoryTidyDiff, paradisBotMemoryLineCount, paradisBotTidiedMemoryProblem, paradisBotTidyShrinkProblem } from '../common/paradisBotMemoryTidy.js';
import { IParadisBotItemAddArgs, paradisBotChatCodexConfigValues, paradisBotLaunchApprovalFlags, paradisBotResumeArgs, ParadisCodexBrowserRegistration, paradisBotPatrolLaunchArgs, ParadisBotPatrolLaunchContext, paradisBotPatrolSupported, paradisBotTaskFolderKey, paradisBotTaskLaunchArgs, paradisBotTidyLaunchArgs, paradisBotPatrolTemplateRefusal } from '../common/paradisBotTools.js';
import { PARADIS_READ_ONLY_MCP_TOOL_NAMES } from '../../agentBrowser/common/paradisMcpReadOnlyTools.js';
import { ParadisBotPatrolGateState } from '../../scheduledRuns/common/paradisScheduledRunBotPatrol.js';
import type { ParadisBotTaskTools } from '../../scheduledRuns/common/paradisScheduledRuns.js';
import { EMPTY_PARADIS_BOT_SUGGESTIONS_STATE, IParadisBotSuggestion, PARADIS_BOT_SUGGESTIONS_VERSION, IParadisBotSuggestionsState, paradisBotOpenSuggestions, paradisBotSuggestionAdd, paradisBotSuggestionDismiss, paradisBotSuggestionsRemoveBot, paradisBotSuggestionsRunEnded, paradisBotSuggestionStart } from '../common/paradisBotSuggestions.js';
import { paradisTaskBoardTerminalId } from '../../taskBoard/common/paradisTaskBoardBridge.js';
import { ParadisBotBoardOrigins, paradisBoardTaskIdOf } from './paradisBotBoardOrigins.js';
import { ParadisBotHomeError, ParadisBotHomes } from './paradisBotHomes.js';
import type { IParadisBotPatrolHome } from './paradisBotPatrolLaunch.js';
import { PARADIS_BOT_AGENTS_FILE, PARADIS_BOT_MEMORY_FILE, PARADIS_BOT_SOUL_FILE, paradisDefuseBotMarker } from '../common/paradisBotHome.js';
import { IParadisBotMemorySnapshot, IParadisBotMemoryUndo, ParadisBotMemorySnapshots } from './paradisBotMemorySnapshots.js';
import { IParadisBotPanesState, IParadisBotTurnRecord, PARADIS_BOT_PANES_VERSION, PARADIS_BOT_SETUP_STALL_MS, ParadisBotPanes, paradisBotPaneTokenHash } from './paradisBotPanes.js';
import { IParadisBotWakeClaim, IParadisBotWakeRequest, PARADIS_BOT_WAKE_LIMITS, ParadisBotWakeOutcome, paradisBotWakeDepthAfter } from '../common/paradisBotWake.js';
import { IParadisBotWakeSpent, ParadisBotWakeGate, ParadisBotWakeQueue } from './paradisBotWakeQueue.js';
import { IParadisBotsJsonFile, IParadisBotsLoaded } from './paradisBotsStore.js';
import { IParadisBotTranscriptRoots, ParadisBotChatHistoryReader, paradisBotTurnWasCutOff, paradisReadBotSleepingChat } from './paradisBotSleepingChat.js';
import { paradisClaudeConfigDir, paradisCodexHomes } from '../../agentBrowser/node/paradisAgentHome.js';

/** 連続した変更をまとめてから知らせる間隔。 */
const CHANGE_DELAY = 50;

/** 新しい Bot のフォルダを取り直す回数の上限。 */
const CREATE_FOLDER_ATTEMPTS = 5;

/** 何もしない会話を止めるかを見る間隔。 */
const IDLE_CHECK_INTERVAL_MS = 60_000;

/** Bot へ渡す、持ち主の書き込み 1 項目ぶん。 */
/**
 * 会話のターンの終わりの hook（SessionEnd は数えない。終了でエージェントが止められたときにも来るので、途中の印を消さない）。
 * Interrupt（利用者が Esc で止めた）も終わりに数える。数えないと、再起動の後に止めたターンを続きとして起こす。
 */
const TURN_END_EVENTS: ReadonlySet<string> = new Set(['Stop', 'StopFailure', 'agent-turn-complete', 'task_complete', 'Interrupt']);

/** 「止めて起こし直す」で、止まったのを確かめるまで待つ時間。 */
const PARADIS_BOT_RESTART_TIMEOUT_MS = 10_000;
/** 止まったかを確かめ直す間隔。 */
const RESTART_POLL_MS = 250;

export interface IParadisBotMail {
	readonly uid: string;
	readonly number: number;
	readonly eventIds: readonly number[];
	/** ペインへ送る文（持ち主の言葉は囲いの中）。 */
	readonly text: string;
}

export interface IParadisBotsServiceOptions {
	readonly now?: () => number;
	readonly uuid?: () => string;
	/** shared process の hook のバス。Bot のペインの様子（動いている・待っている）を追う。 */
	readonly hookEvents?: Event<{ readonly token: string; readonly event: string; readonly sessionId?: string; readonly observedExit?: true }>;
	/** ペインとの結び付けの保存先（トークンのハッシュだけ）。渡さなければ結び付けはメモリだけ。 */
	readonly panesFile?: IParadisBotsJsonFile<IParadisBotPanesState>;
	/** 専用フォルダの読み書き。渡さなければフォルダを作らず、起動の依頼とファイルの口は `unavailable` で断る。 */
	readonly homes?: ParadisBotHomes;
	/** 提案の台帳。渡さなければ提案は空で、見回りの提案は `unavailable` で断る。 */
	readonly suggestionsFile?: IParadisBotsJsonFile<IParadisBotSuggestionsState>;
	/** 記憶の整理の写し。渡さなければ整理の写しと取り消しは `unavailable` で断る。 */
	readonly memorySnapshots?: ParadisBotMemorySnapshots;
	/**
	 * Bot の機能（試験中の設定 `paradis.bots.enabled`）がオンか。オフのあいだは「聞く・答える」の台帳へ問いを
	 * 出さない（出していた分は取り下げる）。変わったら {@link ParadisBotsService.refresh} を呼ぶ。既定はオン。
	 */
	readonly enabled?: () => boolean;
	/** 項目の台帳の大きさの上限（テストで小さくする）。既定は {@link PARADIS_BOT_ITEMS_BYTE_LIMIT}。 */
	readonly itemsByteLimit?: number;
	/** 前に出す依頼にウィンドウが応えるのを待つ時間。既定は {@link PARADIS_BOT_REVEAL_TIMEOUT_MS}。 */
	readonly revealTimeoutMs?: number;
	/**
	 * そのペインのエージェント（hook の所有者）が動いているか（分からなければ undefined）。前に出す依頼に応えなかった会話の
	 * ペインがあるときに、新しい会話を起こす前に聞く。渡さなければ確かめない。
	 */
	readonly paneAlive?: (paneToken: string) => Promise<boolean | undefined>;
	/** 「止めて起こし直す」で、止まったのを確かめるまで待つ上限（テストで短くする）。 */
	readonly restartTimeoutMs?: number;
	/** 眠った会話の記録の置き場（テストで差し替える。既定は Claude Code の設定と Codex のホーム）。 */
	readonly transcriptRoots?: IParadisBotTranscriptRoots;
	/**
	 * 見回りの起動のたびに、読むだけに制限するのに要るもの（Claude Code の設定ファイル・Codex の止める MCP サーバー）を
	 * 用意する（paradisBotPatrolLaunch.ts）。用意できなければ断る理由（英文）。渡さなければ見回りは `unavailable` で断る。
	 */
	readonly preparePatrol?: (agent: 'claude' | 'codex', botId: string, home: IParadisBotPatrolHome, options?: { readonly webOnly?: boolean }) => Promise<ParadisBotPatrolLaunchContext | string>;
	/** Bot を消したときに、見回りのフォルダ・設定ファイルと Claude Code の信頼の項目を外す。 */
	readonly forgetPatrol?: (botId: string) => Promise<void>;
	/** そのエージェントの起動の雛形（利用者の設定 `paradis.workspaceSwitch.agents` を反映したもの）。 */
	readonly agentTemplate?: (agentId: string) => IParadisAgentCommandTemplate | undefined;
	/**
	 * 会話の Bot を Codex で起動するときに、para-browser が Codex の `config.toml` に登録されているかと MCP の口を読む。
	 * 無ければ登録済みとして扱う（今までどおり道具の許可だけを渡す）。
	 */
	/** Bot のペインを起動するフォルダの親（会話の専用フォルダの親と、見回りのフォルダの親）。 */
	readonly paneFolderRoots?: readonly string[];
	readonly codexBrowserRegistration?: () => Promise<{ readonly registration: ParadisCodexBrowserRegistration; readonly url: string | undefined }>;
	/** 構造化した会話の子の身元の表（テストで差し替える。既定は shared process に 1 つの表）。 */
	readonly structuredPanes?: ParadisStructuredAgentPanes;
	/** この版で構造化した会話を使えるか（Agent SDK を読めるか）。渡さなければ使えない。 */
	readonly structuredChatAvailable?: () => boolean;
	/** 欄の無い Bot の構造化した会話の既定（設定 `paradis.bots.structuredChat.default` の生の値）。渡さなければオフ。 */
	readonly structuredChatDefault?: () => unknown;
	/**
	 * 構造化した会話への同意の記録（利用者が確かめの画面で承認したエージェント）。設定の値・Bot ごとの欄があっても、記録に無い
	 * エージェントは構造化しない。渡さなければ誰も承認していない（テストは {@link ParadisBotsService.grantStructuredChatConsent} で足す）。
	 */
	readonly structuredConsentFile?: IParadisBotsJsonFile<IParadisBotStructuredConsentState>;
}

/**
 * 構造化した会話の子（ペインを持たない `claude`・`codex app-server`）の Bot の身元（{@link ParadisBotsService.registerStructuredChild}）。
 * 起こす側だけが持つ。ウィンドウの口（paradisBotsChannel.ts）には出さない。
 */
export interface IParadisBotStructuredChild {
	/** 子プロセスに渡す環境変数（トークン）。 */
	env(): Readonly<Record<string, string>>;
	/** 起こした子プロセスの PID を載せる（1 回だけ）。断られたら false（その子は動かさない）。 */
	attach(pid: number): boolean;
	/** 載せた PID の起動時刻を控える（照合で PID の使い回しを見分ける。paradisStructuredAgentPanes.ts）。 */
	recordStart(startKey: string): void;
	/** 子プロセスが本当に終わった（起こした側が終了を見た）。Bot の結び付けと制限を外す。 */
	dispose(): void;
}

/** 起動し直した後、保存した会話のペインがウィンドウに現れるのを待つ間（その間は会話が動いているかもしれないとみなす）。 */
export const PARADIS_BOT_RESTORE_GRACE_MS = 2 * 60_000;

/** 前に出す依頼にウィンドウが応えるのを待つ時間。 */
export const PARADIS_BOT_REVEAL_TIMEOUT_MS = 2_000;

const ITEMS_FULL_MESSAGE = 'Para Code\'s list of bot items is full. Close the items you no longer need (status "done" or "canceled"), or ask your owner to close or remove some items; then you can write again.';

type Result<T> = ParadisBotsServiceResult<T>;

/** Bot の機能（`paradis.bots.enabled`）がオフの間に、フォルダを作る・書く・起動する口を断る結果。道具と画面にそのまま出せる。 */
const BOTS_DISABLED = { ok: false, code: 'disabled', message: 'Para Code bots are turned off. Turn on the bot setting (paradis.bots.enabled) first.' } as const;

/** 2 つの同意の記録が同じ中身か。 */
function sameConsent(a: { readonly defaultAgents: ReadonlySet<string>; readonly bots: ReadonlySet<string> }, b: { readonly defaultAgents: ReadonlySet<string>; readonly bots: ReadonlySet<string> }): boolean {
	return a.defaultAgents.size === b.defaultAgents.size && [...a.defaultAgents].every(agent => b.defaultAgents.has(agent))
		&& a.bots.size === b.bots.size && [...a.bots].every(botId => b.bots.has(botId));
}

export class ParadisBotsService extends Disposable {

	private bots: IParadisBotsState = EMPTY_PARADIS_BOTS_STATE;
	private githubView: IParadisBotGithubView = PARADIS_BOT_GITHUB_OFF_VIEW;
	private items: IParadisBotItemsState = EMPTY_PARADIS_BOT_ITEMS_STATE;
	/** ほかの Bot の起こす伝言で起こした Bot（帯の印。起こした番が終わる＝待ち行列の深さが外れるまで）。 */
	private readonly wokenByMessage = new Set<string>();
	private revision = 0;
	private loaded = false;
	private panesVersion = PARADIS_BOT_PANES_VERSION;

	protected readonly panes = new ParadisBotPanes(() => this.savePanes());
	/** Bot が載せたタスクと、そのタスクのためにボードが動かしたペインの印（Bot の結び付けと一緒に保存する）。 */
	private readonly boardOrigins = new ParadisBotBoardOrigins();
	private readonly now: () => number;
	private readonly uuid: () => string;
	private readonly homes: ParadisBotHomes | undefined;
	private readonly panesFile: IParadisBotsJsonFile<IParadisBotPanesState> | undefined;
	private readonly suggestionsFile: IParadisBotsJsonFile<IParadisBotSuggestionsState> | undefined;
	private readonly memorySnapshots: ParadisBotMemorySnapshots | undefined;
	private suggestions: IParadisBotSuggestionsState = EMPTY_PARADIS_BOT_SUGGESTIONS_STATE;
	private readonly itemsByteLimit: number;
	private readonly revealTimeoutMs: number;
	private readonly givenTranscriptRoots: IParadisBotTranscriptRoots | undefined;
	private readonly paneAlive: ((paneToken: string) => Promise<boolean | undefined>) | undefined;
	private readonly restartTimeoutMs: number;
	/** 前に出す依頼の番号 → ウィンドウが応えたときに呼ぶもの。 */
	private readonly pendingReveals = new Map<string, () => void>();
	/** 記憶の整理として発行した起動の番号 → Bot と整理の前の MEMORY.md（起動の報告でペインに結び付ける）。 */
	private readonly tidyLaunches = new Map<string, { readonly botId: string; readonly base: string; readonly takenAt: number }>();
	/** 記憶の整理のペインのトークン → Bot と整理の前の MEMORY.md（{@link isTidyPane}）。 */
	private readonly tidyPanes = new Map<string, { readonly botId: string; readonly base: string; readonly takenAt: number }>();
	private readonly enabled: () => boolean;
	private readonly preparePatrol: IParadisBotsServiceOptions['preparePatrol'];

	private readonly agentTemplate: IParadisBotsServiceOptions['agentTemplate'];
	private readonly forgetPatrol: IParadisBotsServiceOptions['forgetPatrol'];
	private readonly codexBrowserRegistration: IParadisBotsServiceOptions['codexBrowserRegistration'];
	private readonly folderRoots: readonly string[];
	private readonly structuredPanes: ParadisStructuredAgentPanes;
	private readonly structuredChatAvailableProbe: (() => boolean) | undefined;
	private readonly structuredChatDefaultProbe: (() => unknown) | undefined;
	private readonly structuredConsentFile: IParadisBotsJsonFile<IParadisBotStructuredConsentState> | undefined;
	/** 構造化した会話への同意の記録（{@link IParadisBotsServiceOptions.structuredConsentFile}）。 */
	private structuredConsent = { defaultAgents: new Set<'claude' | 'codex'>(), bots: new Set<string>() };
	private consentQueue: Promise<void> = Promise.resolve();
	/** 手元の同意の記録を外したのにファイルへまだ書けていない（次の書き込みで、変わりが無くても書く）。 */
	private consentFileBehind = false;
	/** このサービスを作った時刻（起動し直した直後の、保存した会話のペインの復元を待つのに使う）。 */
	private readonly startedAt: number;
	/**
	 * 構造化した会話の子のトークン → Bot の id。外すのは子の本物の終わり（{@link IParadisBotStructuredChild.dispose}）だけで、
	 * Bot を消した・止めた後も子が生きている間は Bot の制限（{@link restrictedBotIdOfPane}）を残す。
	 */
	private readonly structuredChildren = new Map<string, string>();

	/** 読み込みが終わった（壊れたファイルの退避も済んだ）。 */
	readonly ready: Promise<void>;
	private queue: Promise<unknown> = Promise.resolve();

	private readonly _onDidChange = this._register(new Emitter<IParadisBotsSnapshot>());
	/** Bot・項目・Bot の様子のどれかが変わった（少しまとめてから出す）。 */
	readonly onDidChange: Event<IParadisBotsSnapshot> = this._onDidChange.event;

	private readonly _onDidQueueMail = this._register(new Emitter<{ readonly botId: string; readonly uid: string }>());
	/** 持ち主が項目に書いた。Bot へ届ける役（後の PR）が {@link pendingMail} を読んで届ける。 */
	readonly onDidQueueMail: Event<{ readonly botId: string; readonly uid: string }> = this._onDidQueueMail.event;

	private readonly _onDidRequestStop = this._register(new Emitter<IParadisBotStopRequest>());
	/** Bot を止めてほしい。そのターミナルを持つウィンドウが閉じる（閉じると結び付けが外れる）。 */
	readonly onDidRequestStop: Event<IParadisBotStopRequest> = this._onDidRequestStop.event;

	private readonly _onDidRequestStopBot = this._register(new Emitter<string>());
	/** 利用者が Bot を止めた（{@link requestStop}。ペインが無くても出す。shared process の中だけで使う）。 */
	readonly onDidRequestStopBot: Event<string> = this._onDidRequestStopBot.event;

	private readonly _onDidRemoveBot = this._register(new Emitter<string>());
	/** Bot を台帳から外した（定期実行の見回りの定義を消すのに使う）。 */
	readonly onDidRemoveBot: Event<string> = this._onDidRemoveBot.event;
	private readonly _onDidRequestReveal = this._register(new Emitter<IParadisBotRevealRequest>());
	/** 開いている Bot のペインを前に出してほしい（別のウィンドウから開こうとして断った）。 */
	readonly onDidRequestReveal: Event<IParadisBotRevealRequest> = this._onDidRequestReveal.event;

	private readonly changeScheduler = this._register(new RunOnceScheduler(() => this._onDidChange.fire(this.getSnapshot()), CHANGE_DELAY));

	/** 利用者の操作以外で Bot を起こす待ち行列（裏の作業の終わり・再起動の後の続き。common/paradisBotWake.ts）。 */
	private readonly wakeQueue: ParadisBotWakeQueue;
	/** 起こしてほしい（全ウィンドウへ。最初に {@link claimWake} したウィンドウが起こす）。 */
	readonly onDidRequestWake: Event<IParadisBotWakeRequest>;
	/** ターンの途中の会話（Bot の id → 始まり。保存して、次の起動で続けて起こす）。 */
	private readonly turns = new Map<string, IParadisBotTurnRecord>();
	/** 続けて起こした Bot（次に始まるターンに、続けて起こした回数を持たせる）。 */
	private readonly resumeCarry = new Map<string, number>();
	/** Para Code の終了でウィンドウが閉じた会話のペイン（このペインの終わりではターンの途中の印を消さない）。 */
	private readonly shutdownTokens = new Set<string>();
	/** 後回しの期限が来たら、件数と「あなたの番」を数え直す。 */
	private readonly wakeScheduler = this._register(new RunOnceScheduler(() => this.changed(), 0));
	private readonly setupCheck = this._register(new TimeoutTimer());

	constructor(
		private readonly botsFile: IParadisBotsJsonFile<IParadisBotsState>,
		private readonly itemsFile: IParadisBotsJsonFile<IParadisBotItemsState>,
		private readonly humanAsk: ParadisHumanAskService,
		private readonly logService: ILogService,
		options: IParadisBotsServiceOptions = {},
	) {
		super();
		this.now = options.now ?? Date.now;
		this.startedAt = this.now();
		this.uuid = options.uuid ?? generateUuid;
		this.homes = options.homes;
		this.panesFile = options.panesFile;
		this.suggestionsFile = options.suggestionsFile;
		this.memorySnapshots = options.memorySnapshots;
		this.itemsByteLimit = options.itemsByteLimit ?? PARADIS_BOT_ITEMS_BYTE_LIMIT;
		this.revealTimeoutMs = options.revealTimeoutMs ?? PARADIS_BOT_REVEAL_TIMEOUT_MS;
		this.givenTranscriptRoots = options.transcriptRoots;
		this.paneAlive = options.paneAlive;
		this.restartTimeoutMs = options.restartTimeoutMs ?? PARADIS_BOT_RESTART_TIMEOUT_MS;
		this.enabled = options.enabled ?? (() => true);
		this.preparePatrol = options.preparePatrol;
		this.agentTemplate = options.agentTemplate;
		this.forgetPatrol = options.forgetPatrol;
		this.codexBrowserRegistration = options.codexBrowserRegistration;
		this.folderRoots = options.paneFolderRoots ?? [];
		this.structuredPanes = options.structuredPanes ?? paradisStructuredAgentPanes;
		this.structuredChatAvailableProbe = options.structuredChatAvailable;
		this.structuredChatDefaultProbe = options.structuredChatDefault;
		this.structuredConsentFile = options.structuredConsentFile;
		this.wakeQueue = this._register(new ParadisBotWakeQueue({
			now: this.now,
			uuid: this.uuid,
			gate: botId => this.wakeGate(botId),
			paneHashes: botId => this.paneHashesOf(botId, 'chat'),
			liveChat: botId => this.panes.tokensOf(botId, { purpose: 'chat' }).length > 0,
			resumeDropped: botId => {
				if (this.turns.delete(botId)) {
					this.savePanes();
				}
			},
			claimed: (botId, notices) => {
				// 続けて起こす前に印を消す（起こした番がまた途中で終わったときに、何度も起こし直さないよう回数を持ち越す）
				if (notices.some(notice => notice.kind === 'resume')) {
					this.resumeCarry.set(botId, (this.turns.get(botId)?.resumed ?? 0) + 1);
					if (this.turns.delete(botId)) {
						this.savePanes();
					}
				}
			},
		}, this.logService));
		this.onDidRequestWake = this.wakeQueue.onDidRequestWake;
		this._register(this.humanAsk.onDidRequestAnswer(request => this.onAnswerRequest(request)));
		if (options.hookEvents) {
			this._register(options.hookEvents(event => {
				// ペインのシェルが終わった（ウィンドウが shared process へ知らせ、hook のバスに流れる）。結び付けを外す。
				// 外すのは Para Code が終了を見たもの（observedExit）だけ。agent-hook の HTTP の TerminalExit は、Bot の
				// エージェントが自分のトークンで送れる（結び付けを外して、IDE の操作や見回りの読むだけの制限を外せてしまう）。
				// HTTP の TerminalExit（OpenCode のブリッジの CLI が終わるときに送る）は、下の noteHook で「作業中ではない」に
				// するだけにする（偽の Stop でもできることなので、偽れることは増えない）
				if (event.event === 'TerminalExit' && event.observedExit === true) {
					this.releasePane(event.token);
					return;
				}
				// 起動し直した後に現れた Bot のペインなら、保存した結び付けを戻す
				const restored = this.restorePane(event.token);
				const noted = this.panes.noteHook(event.token, event.event, this.now(), event.sessionId, botId => this.getBot(botId)?.agent);
				if (noted !== undefined && this.panes.purposeOf(event.token) === 'chat') {
					this.noteTurn(noted.botId, event.event, this.panes.statesOf(noted.botId).some(pane => pane.purpose === 'chat' && pane.working));
				}
				if (noted?.changed || restored) {
					this.notify();
				}
			}));
		}
		// 何もしないまま 30 分が過ぎた会話を止める（1 分ごとに見る。止めた後は眠った会話として残る）
		this._register(this.idleTimer).cancelAndSet(() => this.stopIdleChats(), IDLE_CHECK_INTERVAL_MS);
		this.ready = this.load();
	}

	private readonly idleTimer = new IntervalTimer();
	/** 止める依頼を出した会話のペイン（閉じたことが届くまで、毎分出し直さない）。 */
	private readonly idleStopRequested = new Set<string>();

	/**
	 * 何もしないまま 30 分（`PARADIS_BOT_IDLE_STOP_MS`） が過ぎた会話のペインを止める依頼を出す（報告書の D1 (a)。Orca と同じ
	 * 30 分）。会話の id は残るので、次に話しかけたら同じ会話を続けて起こす。見回りのペインは止めない（終わったら閉じる）。
	 */
	stopIdleChats(): void {
		if (!this.loaded || !this.enabled()) {
			return;
		}
		const byBot = new Map<string, string[]>();
		for (const { botId, token } of this.panes.idleChatTokens(this.now())) {
			if (this.idleStopRequested.has(token)) {
				continue;
			}
			this.idleStopRequested.add(token);
			byBot.set(botId, [...byBot.get(botId) ?? [], paradisBotPaneTokenHash(token)]);
		}
		for (const [botId, paneHashes] of byBot) {
			// 30 分動いていない会話はターンの途中ではない（Esc で止めたターンは Stop が来ない）。再起動の後に続けて起こさない
			if (this.turns.delete(botId)) {
				this.savePanes();
			}
			this.logService.info(`[ParadisBots] stopping an idle bot conversation (${paneHashes.length} pane)`);
			this._onDidRequestStop.fire({ botId, paneHashes, idle: true });
		}
	}

	/** 利用者がまだ使っている会話のペイン（ウィンドウが知らせる）。何もしない 30 分をここから数え直す。 */
	notePaneActive(paneToken: string): void {
		this.idleStopRequested.delete(paneToken);
		this.panes.noteActive(paneToken, this.now());
	}

	private async load(): Promise<void> {
		let staleTurns = false;
		try {
			const [bots, items, panes, suggestions] = await Promise.all([this.botsFile.read(), this.itemsFile.read(), this.readPanes(), this.readSuggestions()]);
			// 同意の記録は読めなければ空（誰も承認していない側に倒す）
			const consent = await this.structuredConsentFile?.read().catch(() => undefined);
			const consentState = consent?.state.version === PARADIS_BOT_STRUCTURED_CONSENT_VERSION ? consent.state : undefined;
			this.structuredConsent = { defaultAgents: new Set(consentState?.defaultAgents ?? []), bots: new Set(consentState?.bots ?? []) };
			for (const quarantined of [bots.quarantined, items.quarantined, panes?.quarantined, suggestions?.quarantined]) {
				if (quarantined !== undefined) {
					this.logService.error(`[ParadisBots] a saved file could not be read; it was moved to ${quarantined} and the list starts empty`);
				}
			}
			this.bots = bots.state;
			this.items = items.state;
			this.suggestions = suggestions?.state ?? EMPTY_PARADIS_BOT_SUGGESTIONS_STATE;
			// 消した Bot の結び付けは戻さない
			this.panes.loadRemembered((panes?.state.panes ?? []).filter(record => this.getBot(record.botId) !== undefined));
			this.panes.loadSessions((panes?.state.sessions ?? []).filter(record => this.getBot(record.botId) !== undefined));
			this.panesVersion = panes?.state.version ?? PARADIS_BOT_PANES_VERSION;
			// 印は Bot を消した後も残す（消した Bot が書いたタスクのペインも、Bot を変える道具を断る）
			this.boardOrigins.load(panes?.state.boardTasks ?? [], panes?.state.boardPanes ?? []);
			// 前の起動でターンの途中だった会話は、続けて起こす（Orca 59af1a602dd の「再起動をまたいで会話を生かす」に当たる分）。
			// 古すぎるもの・続けて起こした番がまた途中で終わるのを繰り返したもの・一時停止中の Bot は起こさず印だけ消す
			for (const turn of panes?.state.turns ?? []) {
				const bot = this.getBot(turn.botId);
				if (bot !== undefined && !bot.paused && this.now() - turn.at <= PARADIS_BOT_WAKE_LIMITS.resumeWithinMs && (turn.resumed ?? 0) < PARADIS_BOT_WAKE_LIMITS.resumeRepeats) {
					this.turns.set(turn.botId, turn);
				}
			}
			staleTurns = (panes?.state.turns?.length ?? 0) !== this.turns.size;
		} catch (error) {
			// 読めなかったときは空で動かすが、上書きはしない（次の起動で読めるかもしれない）
			this.logService.error('[ParadisBots] could not read the saved bots; they are read-only until the next start', error);
			this.bots = { ...EMPTY_PARADIS_BOTS_STATE, version: PARADIS_BOTS_VERSION + 1 };
			this.items = { ...EMPTY_PARADIS_BOT_ITEMS_STATE, version: PARADIS_BOT_ITEMS_VERSION + 1 };
		}
		this.loaded = true;
		if (!this._store.isDisposed) {
			this.changed();
			if (staleTurns) {
				this.savePanes();
			}
			void this.resumeCutTurns();
		}
	}

	// ---- 読む -----------------------------------------------------------------------------------

	getSnapshot(): IParadisBotsSnapshot {
		const now = this.now();
		return {
			revision: this.revision,
			readOnly: this.bots.version !== PARADIS_BOTS_VERSION || this.items.version !== PARADIS_BOT_ITEMS_VERSION,
			bots: this.bots.bots.map(bot => {
				const summary = paradisBotSummary(bot, this.items, this.panes.statesOf(bot.id, now), now, paradisBotOpenSuggestions(this.suggestions, bot.id).length, this.resumableSession(bot) !== undefined, this.wokenByMessageNow(bot.id));
				// 画面へは、欄と全体の既定から決めた値を送る（欄が無ければ既定に従っている印も）
				const { structuredChat: _field, ...rest } = summary;
				return { ...rest, ...(this.structuredChatOn(bot) ? { structuredChat: true } : {}), ...(bot.structuredChat === undefined ? { structuredChatFollowsDefault: true as const } : {}) };
			}),
			...(this.githubView.status.state !== 'off' ? { github: this.githubView } : {}),
			...(this.structuredChatAvailable() ? { structuredChatAvailable: true } : {}),
		};
	}

	/**
	 * 持ち主がその Bot の会話のペインで話しかけた（ウィンドウが、利用者の入力で発言が送られたのを見て知らせる。Para Code が伝言で
	 * 起こすときの決まった文は除く）。持ち主が起点の新しい番なので、起こし合いの深さを外す。
	 */
	noteOwnerSpoke(paneToken: string): void {
		const botId = this.panes.purposeOf(paneToken) === 'chat' ? this.panes.botOf(paneToken) : undefined;
		if (botId !== undefined && this.wakeQueue.wokenDepth(botId) !== undefined) {
			this.wakeQueue.turnEnded(botId);
			this.changed();
		}
	}

	/**
	 * 持ち主がペインの外（スマホの Bot のページ）からその Bot に話しかけた。ペインのトークンを持たない経路（構造化した会話・
	 * 眠った会話を起こす）でも、{@link noteOwnerSpoke} と同じく持ち主が起点の新しい番として、起こし合いの深さを外す。
	 */
	noteOwnerSpokeToBot(botId: string): void {
		if (this.getBot(botId) !== undefined && this.wakeQueue.wokenDepth(botId) !== undefined) {
			this.wakeQueue.turnEnded(botId);
			this.changed();
		}
	}

	/** ほかの Bot の起こす伝言で起こした（伝言の道具が {@link spendWake} の後に呼ぶ）。帯に印を出す。 */
	noteWokenByMessage(botId: string): void {
		this.wokenByMessage.add(botId);
		this.changed();
	}

	/** 伝言で起こされた番の途中か（帯の印）。番が終わって待ち行列の深さが外れたら印も外す。 */
	private wokenByMessageNow(botId: string): boolean {
		if (this.wokenByMessage.has(botId) && this.wakeQueue.wokenDepth(botId) === undefined) {
			this.wokenByMessage.delete(botId);
		}
		return this.wokenByMessage.has(botId);
	}

	/** GitHub の見張りの様子が変わった（見張りだけが呼ぶ）。画面へ知らせる。 */
	setGithubView(view: IParadisBotGithubView): void {
		this.githubView = view;
		this.notify();
	}

	/** 見張る Bot（GitHub の入り切りがオンで一時停止していない）の開いている項目に結んだ PR（`owner/repo#n`、重なりなし）。 */
	githubPullRequestRefs(): string[] {
		// 見張る Bot の決め方は見張りの側（paradisBotGithubWatcher.ts の watchers）と揃える（新しい版の欄を持つ Bot は見張らない）
		const watching = new Set(this.bots.bots.filter(bot => bot.watchGithub === true && !bot.paused && bot.preserved === undefined).map(bot => bot.id));
		return [...new Set(paradisBotItemsOf(this.items, { open: true }).filter(item => watching.has(item.botId)).flatMap(item => item.links.filter(link => link.kind === 'pr').map(link => link.ref)))];
	}

	/** 台帳の Bot（知らない欄を持つものも含む）。 */
	listBots(): readonly IParadisBot[] {
		return this.bots.bots;
	}

	getBot(botId: string): IParadisBot | undefined {
		return this.bots.bots.find(bot => bot.id === botId);
	}

	listItems(filter: { readonly botId?: string; readonly open?: boolean } = {}): IParadisBotItem[] {
		return paradisBotItemsOf(this.items, filter);
	}

	getItem(uid: string): IParadisBotItem | undefined {
		return this.items.items.find(item => item.uid === uid);
	}

	/** そのペインの用途（会話か見回りか）。Bot のペインでなければ undefined。 */
	/**
	 * 道具を見回りと同じ（読む道具と見回りの Bot の道具だけ）に絞るペインか。見回りのペインと、「読むだけ」「読む＋Web」の段で
	 * 起こした定期実行の会話のペイン（purpose は chat のまま）。
	 */
	isReadOnlyPane(paneToken: string): boolean {
		return this.panes.purposeOf(paneToken) === 'patrol' || this.panes.isLimited(paneToken);
	}

	purposeOfPane(paneToken: string): ParadisBotPanePurpose | undefined {
		return this.panes.purposeOf(paneToken);
	}

	/** そのペインの Bot（Bot のペインでなければ undefined）。起動し直した後に初めて現れたペインは、保存した結び付けを戻す。 */
	botOfPane(paneToken: string): IParadisBot | undefined {
		if (this.restorePane(paneToken)) {
			this.notify();
		}
		const botId = this.panes.botOf(paneToken);
		return botId !== undefined ? this.getBot(botId) : undefined;
	}

	// ---- Bot が載せたタスクのペイン ----------------------------------------------------------------

	/** Bot がタスクボードへタスクを載せた（bot_board_add_task の提供元だけが呼ぶ）。項目への結び付けとは別に控える。 */
	async noteBotBoardTask(botId: string, taskId: string): Promise<boolean> {
		if (!this.loaded) {
			await this.ready;
		}
		// 起こされた番の中で載せたタスクは、その番の深さを持たせる（終わって起こすときに連鎖の深さを数える）
		if (this.boardOrigins.noteTask(taskId, botId, this.now(), paradisBotWakeDepthAfter(this.wakeQueue.wokenDepth(botId)))) {
			this.savePanes();
		}
		// 控えに入ったか（形の違う id は控えない）。入っていれば 1 時間の数はここから数える
		return this.boardOrigins.botOfTask(taskId) === botId;
	}

	/** その Bot がボードへ載せて控えたタスクのうち、`after` より後に控えた数（1 時間あたりの上限を、再起動をまたいで数える）。 */
	boardTasksAddedAfter(botId: string, after: number): number {
		return this.boardOrigins.boardTasks().filter(record => record.botId === botId && record.at > after).length;
	}

	/**
	 * ボードの接続口が、ターミナル（`terminal` はペイントークンのハッシュ）をタスクのために起動した・工程の指示を送った。
	 * `launchId` は `<タスクの id>:<試行番号>`。Bot が載せたタスクなら、そのペインに印を付ける（外さない）。
	 * `boardBotOrigin` はボードのカードの「Bot が載せた」印（起動のときだけ）。控えが無くても（`bot_board_add_task` の返事が
	 * 時間切れになり、控える前に抜けた）これで印を付ける。印は断る向きにだけ効くので、ボードの言う Bot をそのまま使う。
	 */
	async noteBoardTerminalTask(terminal: string, launchId: string, boardBotOrigin?: string): Promise<void> {
		if (!this.loaded) {
			await this.ready;
		}
		const taskId = paradisBoardTaskIdOf(launchId);
		if (taskId === undefined) {
			return;
		}
		// 控えが無ければ（控える前に載せたタスク）、項目の結び付けからも引く。閉じた項目も見る
		const botId = this.boardOrigins.botOfTask(taskId) ?? this.items.items.find(item => item.links.some(link => link.kind === 'task' && link.ref === taskId))?.botId ?? (boardBotOrigin !== undefined && boardBotOrigin.length > 0 ? boardBotOrigin : undefined);
		if (botId !== undefined && this.boardOrigins.notePane(terminal, taskId, botId, this.now())) {
			this.savePanes();
		}
	}

	/** そのペインが、Bot の載せたタスクのためにボードが動かしたペインなら、タスクを載せた Bot の id。 */
	boardOriginOfPane(paneToken: string): string | undefined {
		return paneToken.length > 0 ? this.boardOrigins.paneOrigin(paradisTaskBoardTerminalId(paneToken))?.botId : undefined;
	}

	/**
	 * そのペインが Bot のペインか（ほかの道具が Bot のペインを見分けるため）。Bot の機能の設定は見ない。設定は利用者の
	 * `settings.json` にあり、Bot のエージェントが書き換えられることがあるので、オフにしても結び付いたペインの間は Bot の
	 * ペインとして断り続ける（オフにしたら、ウィンドウが Bot のペインを閉じる。{@link allPaneHashes}）。
	 */
	isBotPane(paneToken: string): boolean {
		return paneToken.length > 0 && this.restrictedBotIdOfPane(paneToken) !== undefined;
	}

	/**
	 * Bot の制限を掛けるペインなら、その Bot の id。結び付いたペインに加えて、前に出す依頼に応えが無く会話として数えるのを
	 * やめたペインも返す（閉じたと分かるまで制限の外に出さない）。Bot の道具・項目の持ち主には {@link botOfPane} を使う。
	 * 設定のオン・オフは見ない（{@link isBotPane} と同じ）。
	 */
	restrictedBotIdOfPane(paneToken: string): string | undefined {
		const structured = this.structuredChildren.get(paneToken);
		if (structured !== undefined) {
			return structured;
		}
		if (this.restorePane(paneToken)) {
			this.notify();
		}
		return this.panes.restrictedBotOf(paneToken);
	}

	/** 保存した結び付けを戻した（このペインが今 Bot になった）か。 */
	private restorePane(paneToken: string): boolean {
		if (!this.loaded || this.panes.botOf(paneToken) !== undefined) {
			return false;
		}
		return this.panes.restore(paneToken, botId => this.getBot(botId) !== undefined, this.now()) !== undefined;
	}

	/** 提案の台帳を読む。読めなくても Bot と項目の読み込みは止めず、提案だけをこの起動の間は読むだけにする。 */
	private async readSuggestions(): Promise<IParadisBotsLoaded<IParadisBotSuggestionsState> | undefined> {
		try {
			return await this.suggestionsFile?.read();
		} catch (error) {
			this.logService.error('[ParadisBots] could not read the saved suggestions; they are read-only until the next start', error);
			return { state: { ...EMPTY_PARADIS_BOT_SUGGESTIONS_STATE, version: PARADIS_BOT_SUGGESTIONS_VERSION + 1 } };
		}
	}

	private async readPanes(): Promise<IParadisBotsLoaded<IParadisBotPanesState> | undefined> {
		try {
			return await this.panesFile?.read();
		} catch (error) {
			// 結び付けが戻らないだけなので、Bot と項目の読み込みは止めない
			this.logService.warn('[ParadisBots] could not read the saved bot panes', error);
			return undefined;
		}
	}

	/** 保存する結び付け（トークンのハッシュ）を書き直す。書けなくても結び付けはメモリにあるので、記録だけする。 */
	private savePanes(): void {
		if (!this.loaded || this.panesFile === undefined || this.panesVersion !== PARADIS_BOT_PANES_VERSION) {
			return;
		}
		this.panesFile.write({ version: PARADIS_BOT_PANES_VERSION, panes: this.panes.rememberedPanes(), sessions: this.panes.chatSessions(), boardTasks: this.boardOrigins.boardTasks(), boardPanes: this.boardOrigins.boardPanes(), ...(this.turns.size > 0 ? { turns: [...this.turns.values()] } : {}) }).catch(error => {
			this.logService.warn('[ParadisBots] could not save the bot panes', error);
		});
	}

	/** 項目の台帳に書けるか（新しい版の台帳なら false。届けた印も外せない）。 */
	itemsWritable(): boolean {
		return this.items.version === PARADIS_BOT_ITEMS_VERSION;
	}

	/** 設定（Bot の機能のオン・オフ）が変わった。「聞く・答える」の台帳へ出す問いを数え直す。 */
	refresh(): void {
		this.changed();
	}

	/** Bot へまだ届けていない、持ち主の書き込み。 */
	pendingMail(botId: string): IParadisBotMail[] {
		const mail: IParadisBotMail[] = [];
		for (const { item, events } of paradisBotItemsPendingMail(this.items, botId)) {
			const text = paradisBotItemMailText(item, events);
			if (text !== undefined) {
				mail.push({ uid: item.uid, number: item.number, eventIds: events.map(event => event.id), text });
			}
		}
		return mail;
	}

	// ---- Bot の一覧（持ち主が書く） --------------------------------------------------------------

	/** @param soul 人格メモの種（テンプレートから作るとき）。 */
	createBot(input: Omit<IParadisBotCreateInput, 'id' | 'takenFolders'>, soul?: string): Promise<Result<IParadisBot>> {
		return this.write(async () => {
			// Bot の機能がオフの間は、専用フォルダも作らない
			if (!this.enabled()) {
				return BOTS_DISABLED;
			}
			// ディスクにもうあるフォルダは予約しない（消した Bot のフォルダを引き継がない）
			const takenFolders = await this.homes?.existingFolders() ?? [];
			const id = this.uuid();
			// フォルダは保存の前に整える。読んだ後に他人のフォルダができていた（not_owner）ら、その名前も使用中に
			// 数えて取り直す（保存してから断られると、起動できない Bot が残る）
			for (let attempt = 0; ; attempt++) {
				const result = paradisBotCreate(this.bots, { ...input, id, takenFolders }, this.now());
				if (!result.ok) {
					return result;
				}
				try {
					await this.homes?.ensure(result.bot, soul);
				} catch (error) {
					if (error instanceof ParadisBotHomeError && error.code === 'not_owner') {
						if (attempt < CREATE_FOLDER_ATTEMPTS - 1) {
							takenFolders.push(result.bot.folder);
							continue;
						}
						return { ok: false, code: 'not_owner', message: 'Para Code could not find a free home folder for the bot.' };
					}
					// ほかの失敗は、起動のときにもう一度整えるので作成は通す
					this.logService.warn('[ParadisBots] could not prepare the home folder of a new bot', error);
				}
				return this.saveBots(result.state, result.bot);
			}
		});
	}

	updateBot(botId: string, patch: IParadisBotPatch): Promise<Result<IParadisBot>> {
		return this.write(async () => {
			const before = this.getBot(botId);
			// スイッチを入れていた Bot のエージェントを変えたら、スイッチも切る（前のエージェントへの承認を引き継がず、次に入れるときに
			// また確かめる）。同意の記録を書けずに再起動しても、起動時の付け合わせが「欄が true でない Bot の同意」として外せるよう、
			// 台帳の側にも残す（#1300 のレビュー LOW-1）
			if (before?.structuredChat === true && typeof patch.agent === 'string' && patch.agent !== before.agent && patch.structuredChat === undefined) {
				patch = { ...patch, structuredChat: false };
			}
			// 構造化した会話を切ったとき、全体の既定がこの Bot を構造化しないなら欄を消す（`false` を書くのは既定を打ち消すときだけ）
			const agent = typeof patch.agent === 'string' ? patch.agent : before?.agent;
			if (patch.structuredChat === false && agent !== undefined && !paradisBotStructuredDefaultCovers(agent, this.structuredChatDefault())) {
				patch = { ...patch, structuredChat: null };
			}
			const result = paradisBotUpdate(this.bots, botId, patch, this.now());
			// スイッチを切った・エージェントを変えたら、その Bot の同意を外す（次に入れるときはまた確かめる）
			if (result.ok && (result.bot.structuredChat !== true || (before !== undefined && before.agent !== result.bot.agent))) {
				void this.revokeConsent(consent => { consent.bots.delete(botId); });
			}
			// エージェントを変えたら、前のエージェントの会話は続けない（眠った会話も忘れる）
			if (result.ok && before !== undefined && before.agent !== result.bot.agent && this.panes.forgetChatSession(botId)) {
				this.notify();
			}
			return result.ok ? this.saveBots(result.state, result.bot) : result;
		});
	}

	/** 台帳から外し、その項目と結び付けも外す。専用フォルダは消さない。動いているペインには止める依頼を出す。 */
	removeBot(botId: string): Promise<Result<IParadisBot>> {
		return this.write(async () => {
			const result = paradisBotRemove(this.bots, botId);
			if (!result.ok) {
				return result;
			}
			// Bot を先に消す（項目を先に消すと、Bot の保存に失敗したときに項目だけが消える）。項目の保存に失敗しても、
			// 持ち主のいない項目は一覧にも「あなたの番」にも出ない
			// 消した Bot の同意を外す
			void this.revokeConsent(consent => { consent.bots.delete(botId); });
			const removed = await this.saveBots(result.state, result.bot);
			this._onDidRemoveBot.fire(botId);
			this._onDidRequestStop.fire({ botId, paneHashes: this.paneHashesOf(botId) });
			this.panes.releaseBot(botId);
			this.panes.forgetChatSession(botId);
			await this.saveItems(paradisBotItemsRemoveBot(this.items, botId), undefined);
			await this.saveSuggestions(paradisBotSuggestionsRemoveBot(this.suggestions, botId)).catch(error => this.logService.warn('[ParadisBots] could not remove the suggestions of a removed bot', error));
			// 記憶の整理の写し（専用フォルダの外）も消す。専用フォルダは残す
			await this.memorySnapshots?.remove(result.bot).catch(error => this.logService.warn('[ParadisBots] could not remove the memory copies of a removed bot', error));
			// 見回りのフォルダ・設定ファイルと、Claude Code の信頼の項目を外す
			await this.forgetPatrol?.(botId).catch(error => this.logService.warn('[ParadisBots] could not remove the look-around folder of a removed bot', error));
			return removed;
		});
	}

	// ---- 項目（持ち主が書く） --------------------------------------------------------------------

	/** Bot のページからのコメント。待っている問いへの答えになったら、「聞く・答える」の台帳でも回答済みにする。 */
	ownerComment(uid: string, input: IParadisBotItemOwnerComment): Promise<Result<IParadisBotItem>> {
		return this.write(() => {
			const before = this.getItem(uid);
			const result = paradisBotItemOwnerComment(this.items, uid, input, this.now());
			const answered = result.ok && before?.ask !== undefined && result.item.ask === undefined ? paradisHumanAskKey('bot', paradisBotAskId(uid, before.ask.eventId)) : undefined;
			// 待ちの一覧の知らせ直しより先に回答済みにする（後だと「取り下げ」と出る）
			return this.applyOwner(result, answered !== undefined ? () => this.humanAsk.resolve(PARADIS_BOTS_ASK_OWNER, answered, { surface: 'bot', ...(input.text.trim() ? { summary: input.text } : {}) }) : undefined);
		});
	}

	ownerSetStatus(uid: string, to: ParadisBotItemStatus, note?: string): Promise<Result<IParadisBotItem>> {
		return this.write(() => this.applyOwner(paradisBotItemOwnerStatus(this.items, uid, to, note, this.now())));
	}

	/** 後回しにする・解く（`until` が undefined）。Bot には知らせない。 */
	ownerSnooze(uid: string, until: number | undefined): Promise<Result<IParadisBotItem>> {
		return this.write(() => this.apply(paradisBotItemOwnerSnooze(this.items, uid, until, this.now())));
	}

	/** Bot へ届けた分の印を外す。 */
	markMailDelivered(uid: string, eventIds: readonly number[]): Promise<Result<void>> {
		return this.write(() => this.saveItems(paradisBotItemsMarkDelivered(this.items, uid, eventIds), undefined));
	}

	// ---- 項目（Bot が書く。道具の提供元だけが呼ぶ） ------------------------------------------------

	botAddItem(botId: string, input: IParadisBotItemAddArgs): Promise<Result<IParadisBotItem>> {
		return this.write(async () => {
			const result = paradisBotItemAdd(this.items, { ...input, uid: this.uuid(), botId }, this.now());
			return result.ok && this.tooLarge(result.state) ? { ok: false, code: 'limit', message: ITEMS_FULL_MESSAGE } : this.apply(result);
		});
	}

	/** 台帳が大きさの上限を超えるか（保存と同じ形で数える）。 */
	private tooLarge(state: IParadisBotItemsState): boolean {
		return Buffer.byteLength(JSON.stringify(paradisBotItemsToStored(state), undefined, '\t'), 'utf8') > this.itemsByteLimit;
	}

	botUpdateItem(botId: string, number: number, changes: IParadisBotItemChanges): Promise<Result<IParadisBotItem>> {
		return this.write(async () => {
			const result = paradisBotItemUpdate(this.items, botId, number, changes, this.now());
			const bot = this.getBot(botId);
			// 問いは「聞く・答える」の台帳の形でも通るかを、確定する前に確かめる。あちらは上限を超えた 1 件を
			// 断るので、確かめずに書くと「Needs you なのにどこにも出ない」項目ができる
			if (result.ok && bot !== undefined && result.item.ask !== undefined && paradisSanitizeHumanAskInput(paradisBotAskInput(bot, result.item)) === undefined) {
				return { ok: false, code: 'invalid_argument', message: 'Para Code could not show this question to your owner. Shorten the questions and the options, then set "needs_you" again.' };
			}
			// 上限を超えても、項目を閉じる書き込みは通す（閉じないと減らす手が無い）
			const closing = changes.status === 'done' || changes.status === 'canceled';
			if (result.ok && !closing && this.tooLarge(result.state)) {
				return { ok: false, code: 'limit', message: ITEMS_FULL_MESSAGE };
			}
			return this.apply(result);
		});
	}

	/** Bot が自分の項目を読んだ。読んだ分は届いたものとして印を外す（ペインへ届ける前に自分で読むこともあるため）。 */
	botReadItem(botId: string, number: number): Promise<Result<IParadisBotItem>> {
		return this.write(async () => {
			const item = this.items.items.find(candidate => candidate.number === number);
			if (item === undefined || item.botId !== botId) {
				return { ok: false, code: item === undefined ? 'not_found' : 'not_owner', message: item === undefined ? `There is no item #${number}.` : `Item #${number} belongs to another bot.` };
			}
			const pending = paradisBotItemUndelivered(item).map(event => event.id);
			if (pending.length > 0) {
				// 印を外せなくても読むことは通す（次に読んだときにもう一度出るだけ）
				await this.saveItems(paradisBotItemsMarkDelivered(this.items, item.uid, pending), undefined);
			}
			return { ok: true, value: item };
		});
	}

	/**
	 * ほかの Bot の伝言を、宛先の Bot の開いている項目に記録する（Bot 同士の伝言の道具の `item`）。宛先を起こさず、
	 * 届けた印も付けない。台帳の大きさの上限を超えるなら断る。
	 */
	noteItemFromBot(recipientBotId: string, number: number, fromBotId: string, message: string): Promise<Result<IParadisBotItem>> {
		return this.write(async () => {
			const fromName = paradisBotMessageCleanText(this.getBot(fromBotId)?.name ?? fromBotId) || fromBotId;
			const result = paradisBotItemNoteFromBot(this.items, recipientBotId, number, fromBotId, fromName, message, this.now());
			return result.ok && this.tooLarge(result.state) ? { ok: false, code: 'limit', message: ITEMS_FULL_MESSAGE } : this.apply(result);
		});
	}

	/** 宛先にできる、その Bot の開いている項目（新しい順に `limit` 件）。 */
	openItemsOf(botId: string, limit: number): { readonly number: number; readonly title: string }[] {
		return paradisBotItemsOf(this.items, { botId, open: true }).slice(0, limit).map(item => ({ number: item.number, title: item.title }));
	}

	// ---- タスクボードとの行き来（Para Code が書く） ----------------------------------------------------

	/** Bot が自分の項目からボードへ載せたタスクを項目に結ぶ。ボードへ載せた道具だけが呼ぶ。 */
	linkBoardTask(botId: string, uid: string, taskId: string): Promise<Result<IParadisBotItem>> {
		return this.write(async () => this.apply(paradisBotItemLinkBoardTask(this.items, botId, uid, taskId, this.now())));
	}

	/**
	 * ボードのエージェントの工程の終わりの報告を、そのタスクを結んだ項目へ写す（`launchId` は `<タスクの id>:<試行番号>`）。
	 * Bot の機能がオフ・写す先が無いときは何もしない。
	 */
	async noteBoardStep(launchId: string, summary: string): Promise<void> {
		const at = launchId.lastIndexOf(':');
		if (!this.enabled() || at <= 0) {
			return;
		}
		const taskId = launchId.slice(0, at);
		const written = await this.write<IParadisBotItem | undefined>(async () => {
			const result = paradisBotItemNoteBoardStep(this.items, taskId, launchId, summary, this.now());
			return result === undefined ? { ok: true, value: undefined } : this.apply(result);
		});
		// 項目へ写せた（その Bot が自分の項目から載せたタスクで、同じ報告は 1 回だけ）なら、載せた Bot を起こして知らせる
		// （Orca 97944b2b59c。眠っていれば起こし、作業中なら次の番に。上限と連鎖の深さは common/paradisBotWake.ts）
		if (written.ok && written.value !== undefined) {
			const item = written.value;
			this.wakeQueue.add(item.botId, { kind: 'board', item: item.number, title: item.title, taskId, depth: this.boardOrigins.depthOfTask(taskId) });
		}
	}

	// ---- ペインとの結び付け ----------------------------------------------------------------------

	/**
	 * 起動の依頼。専用フォルダを整え（指示文の生成の範囲を今の版にする）、起動の番号を発行して、ターミナルを
	 * 起動するのに要るものを返す。呼んだウィンドウがそのフォルダを cwd にエージェントを起動し、
	 * {@link reportLaunch} でペインを知らせる（起動できなければ {@link cancelLaunch}）。
	 */
	requestLaunch(botId: string, purpose: ParadisBotPanePurpose, options: IParadisBotLaunchOptions = {}): Promise<Result<IParadisBotLaunch>> {
		// 定期実行は会話とは別の会話（セッション）で起こす（報告書の D6 (a)、#1271 の決め）。段は必ず添える
		const task = purpose === 'task' ? options.task : undefined;
		if (purpose === 'task' && task === undefined) {
			return Promise.resolve({ ok: false, code: 'invalid', message: 'A scheduled task needs its tools.' });
		}
		return this.write(async () => {
			// Bot の機能がオフの間は、フォルダを整えず、起動の番号も出さない
			if (!this.enabled()) {
				return BOTS_DISABLED;
			}
			const bot = this.getBot(botId);
			if (bot === undefined || bot.paused) {
				return { ok: false, code: bot === undefined ? 'not_found' : 'paused', message: bot === undefined ? 'There is no such bot.' : 'The bot is paused.' };
			}
			if (bot.preserved !== undefined) {
				// 新しい版が足した設定（権限など）を、この版は分からないまま起動しない
				return { ok: false, code: 'read_only', message: 'This bot was changed by a newer Para Code, so this version does not start it.' };
			}
			// 会話は 1 つの Bot に 1 つだけ（2 つのエージェントが同じ記憶と項目を書かないように）。この口は書き込みの列で
			// 1 つずつ走るので、2 つのウィンドウから同時に開いても、先に発行した番号が「起動中」になって 2 つ目は断る。
			// 見回りは別のペインなので、会話があっても断らない
			if (purpose === 'chat') {
				const inUse = this.panes.chatInUse(botId, this.now());
				if (inUse?.state === 'open') {
					return { ok: false, code: 'already_open', message: 'This bot is already open in another window.' };
				}
				if (inUse?.state === 'launching') {
					return { ok: false, code: 'launching', message: 'This bot is starting in another window.' };
				}
				// 前に出す依頼に応えなかった会話のペインのエージェントが、実はまだ動いているかもしれない。動いている・分からない
				// ときは新しく起こさない（`--resume` で同じ会話が 2 つ動く）。終わっていれば起こす（そのペインの Bot の制限は、
				// 本物の終了まで残す）
				const unchecked = this.paneAlive !== undefined ? this.panes.uncheckedDetachedTokensOf(botId) : [];
				if (unchecked.length > 0) {
					const paneAlive = this.paneAlive!;
					const alive = await Promise.all(unchecked.map(token => paneAlive(token).catch(() => undefined)));
					if (alive.some(value => value !== false)) {
						return { ok: false, code: 'detached_alive', message: 'The previous agent of this bot may still be running in a pane that did not answer. Open that pane, or stop it and start again.' };
					}
					this.panes.waiveDetachedChat(botId);
				}
			}
			if (this.homes === undefined) {
				return { ok: false, code: 'unavailable', message: 'Bot home folders are not available.' };
			}
			// 定期実行は、道具を絞れるエージェント（Claude Code・Codex）だけ。Codex は read-only の sandbox でも読むコマンドで
			// 手元のファイルを読めるので、「Web だけ」の段では起動しない
			// 記憶の整理も、道具を MEMORY.md を読む・書く 2 つだけに絞るので、読むコマンドで手元を読める Codex では起動しない
			if (task !== undefined && (!paradisBotPatrolSupported(bot.agent) || ((task === 'web' || task === 'tidy') && bot.agent === 'codex'))) {
				return { ok: false, code: 'unsupported', message: task === 'web' && bot.agent === 'codex' ? 'Codex can read local files with commands even in a read-only sandbox, so Para Code does not start a web-only scheduled task with it.' : 'Para Code cannot run a scheduled task with this agent.' };
			}
			// 同じ Bot の定期実行は同時に 1 つまで（作業フォルダは Bot ごとに 1 つで、起動のたびに空にするため）
			if (task !== undefined && this.panes.taskInUse(botId, this.now())) {
				return { ok: false, code: 'task_busy', message: 'A scheduled task of this bot is still running.' };
			}
			// 応えの無かった会話のペイン（#1270）も、生きているかもしれないので会話が開いているものとして数える
			if (task === 'bot' && (this.panes.chatInUse(botId, this.now()) !== undefined || this.panes.detachedTokensOf(botId).length > 0)) {
				return { ok: false, code: 'already_open', message: 'The bot\'s conversation is open, so a scheduled task with its own permissions does not start now.' };
			}
			// 見回りは、読むだけに制限できるエージェントのときだけ起動する（機能がオフなら上で断っている）
			const patrolAgent = purpose === 'patrol' ? bot.agent : undefined;
			if (patrolAgent !== undefined && !paradisBotPatrolSupported(patrolAgent)) {
				return { ok: false, code: 'unsupported', message: 'Para Code cannot limit this agent to reading, so it does not start a look-around with it.' };
			}
			// 同じ Bot の見回りは同時に 1 つまで（見回りのフォルダは Bot ごとに 1 つで、起動のたびに空にするため）
			const patrolInUse = patrolAgent !== undefined ? this.panes.patrolInUse(botId, this.now()) : undefined;
			if (patrolInUse !== undefined) {
				return { ok: false, code: patrolInUse === 'working' ? 'patrol_busy' : 'launching', message: patrolInUse === 'working' ? 'A look-around of this bot is still running.' : 'A look-around of this bot is starting in another window.' };
			}
			if (patrolAgent !== undefined) {
				const template = this.agentTemplate?.(patrolAgent);
				const templateFlags = template !== undefined ? paradisResolveAgentLaunchFlags(template, { modelId: bot.modelId, effortId: bot.effortId }) : undefined;
				const forbidden = template !== undefined ? paradisBotPatrolTemplateRefusal(patrolAgent, template.command, templateFlags?.model, templateFlags?.effort) : undefined;
				if (forbidden !== undefined) {
					return { ok: false, code: 'unsafe_template', message: `The command template for this agent contains ${forbidden}, which can lift the read-only limits, so Para Code does not start a look-around with it. Remove it from the agent list in Para Code settings (paradis.workspaceSwitch.agents) to start look-arounds again.` };
				}
			}
			let cwd: string;
			try {
				cwd = await this.homes.ensure(bot);
			} catch (error) {
				this.logService.warn('[ParadisBots] could not prepare the home folder', error);
				return { ok: false, code: error instanceof ParadisBotHomeError ? error.code : 'storage', message: error instanceof ParadisBotHomeError ? error.message : 'Para Code could not prepare the bot\'s home folder.' };
			}
			let patrolArgs: readonly string[] | undefined;
			if (patrolAgent !== undefined && paradisBotPatrolSupported(patrolAgent)) {
				// 見回りの cwd は専用フォルダにしない（会話の Bot が書ける。paradisBotPatrolLaunch.ts）。指示文は写して渡す
				const files: { name: string; text: string }[] = [];
				for (const name of [PARADIS_BOT_AGENTS_FILE, PARADIS_BOT_SOUL_FILE, PARADIS_BOT_MEMORY_FILE]) {
					const text = await this.homes.read(bot, name).catch(() => undefined);
					if (text !== undefined) {
						files.push({ name, text });
					}
				}
				const context = this.preparePatrol === undefined ? 'Para Code cannot prepare the read-only settings here.' : await this.preparePatrol(patrolAgent, bot.id, { folder: cwd, files });
				if (typeof context === 'string') {
					return { ok: false, code: 'patrol_unavailable', message: context };
				}
				patrolArgs = paradisBotPatrolLaunchArgs(context, PARADIS_READ_ONLY_MCP_TOOL_NAMES);
				cwd = context.runFolder;
			}
			let taskArgs: readonly string[] | undefined;
			if (task !== undefined && task !== 'bot' && paradisBotPatrolSupported(bot.agent)) {
				// 制限を外しうる引数を雛形に書いていれば起動しない（見回りと同じ確かめ）
				const template = this.agentTemplate?.(bot.agent);
				const templateFlags = template !== undefined ? paradisResolveAgentLaunchFlags(template, { modelId: bot.modelId, effortId: bot.effortId }) : undefined;
				const forbidden = template !== undefined ? paradisBotPatrolTemplateRefusal(bot.agent, template.command, templateFlags?.model, templateFlags?.effort) : undefined;
				if (forbidden !== undefined) {
					return { ok: false, code: 'unsafe_template', message: `The command template for this agent contains ${forbidden}, which can lift the limits of a scheduled task, so Para Code does not start it.` };
				}
				// 作業フォルダは見回りと同じ形の空のフォルダ（Bot ごとに 1 つ、見回りとは別）。「Web だけ」は指示文も写さない
				// （記憶の中身を Web の道具で外へ送らせないため）。「読む＋Web」は見回りと同じく写して専用フォルダを読ませる
				const files: { name: string; text: string }[] = [];
				for (const name of task === 'readWeb' ? [PARADIS_BOT_AGENTS_FILE, PARADIS_BOT_SOUL_FILE, PARADIS_BOT_MEMORY_FILE] : []) {
					const text = await this.homes.read(bot, name).catch(() => undefined);
					if (text !== undefined) {
						files.push({ name, text });
					}
				}
				const context = this.preparePatrol === undefined ? 'Para Code cannot prepare the limited settings here.' : await this.preparePatrol(bot.agent, paradisBotTaskFolderKey(bot.id), { folder: cwd, files }, { webOnly: task === 'web' || task === 'tidy' });
				if (typeof context === 'string') {
					return { ok: false, code: 'task_unavailable', message: context };
				}
				// 記憶の整理は、組み込みの道具を 1 つも渡さず、MEMORY.md を読む・書く 2 つの道具だけを渡す（見回りの道具も渡さない）
				taskArgs = task === 'tidy'
					? paradisBotTidyLaunchArgs(context)
					: paradisBotTaskLaunchArgs(context, task, PARADIS_READ_ONLY_MCP_TOOL_NAMES);
				cwd = context.runFolder;
			}
			// 記憶の整理: 整理の前の MEMORY.md（会話が開いていても走らせ、書くときにこれから変わっていれば断る）
			let tidy: { readonly base: string; readonly takenAt: number } | undefined;
			if (task === 'tidy') {
				// 整理の前の記憶を写しておく（取り消しと差分の元）。取れなければ整理しない
				if (this.memorySnapshots === undefined) {
					return { ok: false, code: 'unavailable', message: 'Memory copies are not available, so Para Code does not tidy the memory.' };
				}
				try {
					// 先に比べる元を読み、整理にはこの同じ文を読ませる（読み取りと比べる元の間に会話が書いても消さない）
					const base = await this.homes.read(bot, PARADIS_BOT_MEMORY_FILE).catch(() => undefined) ?? '';
					const takenAt = (await this.memorySnapshots.take(bot, 'tidy')).takenAt;
					await this.memorySnapshots.writeTidy(bot, { takenAt, startedAt: this.now(), outcome: 'started' });
					tidy = { base, takenAt };
				} catch (error) {
					this.logService.warn('[ParadisBots] could not copy the memory before a tidy-up', error);
					return { ok: false, code: error instanceof ParadisBotHomeError ? error.code : 'storage', message: error instanceof ParadisBotHomeError ? error.message : 'Para Code could not copy the memory, so it does not tidy it.' };
				}
			}
			if (purpose === 'chat') {
				// 会話で Bot が記憶を書き換える前の状態を写しておく（記憶の整理の取り消しで戻す先）。取れなくても起動は止めない
				await this.memorySnapshots?.take(bot, 'auto').catch(error => this.logService.warn('[ParadisBots] could not copy the memory before a conversation', error));
			}
			// Codex の会話は、para-browser を登録していない環境で道具の許可だけを渡すと起動しない（invalid transport）ので、
			// 登録の様子を読んでから引数を決める
			const browser = (purpose === 'chat' || task === 'bot') && bot.agent === 'codex' && this.codexBrowserRegistration !== undefined ? await this.codexBrowserRegistration().catch(() => undefined) : undefined;
			// 眠った会話があれば、その会話を続けて起こす（報告書の D1 (a)）。見回りは毎回新しい会話
			const session = purpose === 'chat' ? this.resumableSession(bot) : undefined;
			const resumeArgs = session !== undefined ? paradisBotResumeArgs(bot.agent, session.sessionId) : undefined;
			const launchId = this.issueLaunch(botId, purpose, resumeArgs !== undefined, taskArgs !== undefined);
			if (launchId !== undefined && tidy !== undefined) {
				this.tidyLaunches.set(launchId, { botId, ...tidy });
			}
			const approvalFlags = purpose === 'patrol' || taskArgs !== undefined ? undefined : paradisBotLaunchApprovalFlags(bot.agent, browser?.registration, browser?.url);
			const chatFlags = [approvalFlags, resumeArgs].filter((flag): flag is string => flag !== undefined).join(' ');
			const extraFlags = purpose === 'patrol' ? patrolArgs : taskArgs !== undefined ? taskArgs : chatFlags.length > 0 ? chatFlags : undefined;
			if (launchId === undefined) {
				return { ok: false, code: 'not_found', message: 'There is no such bot.' };
			}
			return {
				ok: true,
				value: {
					launchId, botId, purpose, cwd, name: bot.name, agent: bot.agent,
					...(bot.modelId !== undefined ? { modelId: bot.modelId } : {}),
					...(bot.effortId !== undefined ? { effortId: bot.effortId } : {}),
					// 見回りは Bot の権限の設定を使わない（読むだけの引数だけで起動する）
					// 制限した段の定期実行も Bot の権限の設定を使わない（制限の引数だけで起動する）
					...(bot.permissionId !== undefined && purpose !== 'patrol' && taskArgs === undefined ? { permissionId: bot.permissionId } : {}),
					...(task !== undefined ? { task } : {}),
					...(extraFlags !== undefined ? { extraFlags } : {}),
					...(resumeArgs !== undefined ? { resumed: true } : {}),
				},
			};
		});
	}

	/**
	 * 会話のペインを持つウィンドウへ、前に出してほしいと頼む（別のウィンドウから開こうとして `already_open` で断られた
	 * ときに、利用者の操作からだけ呼ぶ。エージェントの道具からの起動では呼ばない＝フォーカスを奪わない）。
	 * 現れた会話のペインが無ければ false。
	 */
	async requestReveal(botId: string): Promise<boolean> {
		const inUse = this.panes.chatInUse(botId, this.now());
		if (inUse?.state !== 'open') {
			return false;
		}
		// 構造化した会話（ペインを持たない子）はどのウィンドウも前に出せない。待たずに断り、会話として数えるのもやめない
		// （子が生きている間に、同じ会話の id でターミナルの会話を起こさない）
		if (inUse.tokens.every(token => this.panes.isStructured(token))) {
			return false;
		}
		const revealId = this.uuid();
		const answered = await new Promise<boolean>(resolve => {
			const timer = setTimeout(() => {
				this.pendingReveals.delete(revealId);
				resolve(false);
			}, this.revealTimeoutMs);
			this.pendingReveals.set(revealId, () => {
				clearTimeout(timer);
				this.pendingReveals.delete(revealId);
				resolve(true);
			});
			this._onDidRequestReveal.fire({ revealId, botId, paneHashes: inUse.tokens.map(paradisBotPaneTokenHash) });
		});
		// どのウィンドウも応えなかった（閉じたことが伝わらなかったか、応えが遅れた）。会話として数えるのをやめ、呼んだ側が
		// 起動へ進めるようにする。応えが無いだけでは閉じたと言えないので、Bot の制限は本物の終了まで残す（detachChat）
		if (!answered && this.panes.detachChat(botId)) {
			this.notify();
		}
		return answered;
	}

	/** 前に出す依頼に、そのペインを持つウィンドウが応えた。 */
	ackReveal(revealId: string): void {
		this.pendingReveals.get(revealId)?.();
	}


	/** 眠った会話（今の Bot のエージェントのもの）。無ければ undefined。 */
	private resumableSession(bot: IParadisBot): { readonly sessionId: string } | undefined {
		const session = this.panes.chatSessionOf(bot.id);
		return session !== undefined && session.agent === bot.agent && paradisBotResumeArgs(bot.agent, session.sessionId) !== undefined ? session : undefined;
	}

	/** Bot を止める依頼を全ウィンドウへ出す。結び付いた・保存したペインが無ければ false。 */
	requestStop(botId: string): boolean {
		// 構造化した会話は、起こしている途中（まだ結び付いていない）でも止める（paradisBotStructuredChats.ts）
		this._onDidRequestStopBot.fire(botId);
		// 利用者が止めた会話は、再起動の後にも続けて起こさない
		this.wakeQueue.discard(botId, 'resume');
		if (this.turns.delete(botId)) {
			this.savePanes();
		}
		// 起動し直した後でまだ現れていないペインも止める（保存した結び付けのハッシュも渡す）
		const paneHashes = this.paneHashesOf(botId);
		if (paneHashes.length === 0) {
			return false;
		}
		this._onDidRequestStop.fire({ botId, paneHashes });
		return true;
	}

	/**
	 * 眠っている Bot の前の会話を、会話の記録のファイルから読む（エージェントは起こさない）。結び付いた会話のペインがある・
	 * 続けられる会話が無ければ undefined。前に出す依頼に応えが無かった（detach した）ペインと、保存したがまだ現れていない
	 * ペインは数えない（生きているかが分からないだけで、Bot は眠っていると出し、話しかければ起動へ進む。読むだけなので、
	 * そのペインが実は生きていても害は無い。数えると、そのペインが応えないまま終わったときに前の会話が読めなくなる）。
	 */
	async sleepingChat(botId: string): Promise<IParadisBotSleepingChat | undefined> {
		const bot = this.getBot(botId);
		const record = this.panes.chatSessionOf(botId);
		if (bot === undefined || record === undefined || record.agent !== bot.agent || this.panes.tokensOf(botId, { purpose: 'chat' }).length > 0) {
			return undefined;
		}
		return paradisReadBotSleepingChat(record, this.transcriptRoots());
	}

	/**
	 * その Bot の最後の会話を、起きていても眠っていても会話の記録のファイルから読む（スマホの Bot のページの会話タブ、`bots.chat.v1`）。
	 * ターミナルの会話は 1 ターン動いたところで、構造化した会話は SDK の `system/init` で最後の会話として控えるので、どちらも
	 * 同じ口で読める。続けられる会話がまだ無ければ undefined。
	 */
	async chatHistory(botId: string): Promise<IParadisBotSleepingChat | undefined> {
		const bot = this.getBot(botId);
		const record = this.panes.chatSessionOf(botId);
		if (bot === undefined || record === undefined || record.agent !== bot.agent) {
			return undefined;
		}
		return this.chatHistoryReader.read(record, this.transcriptRoots());
	}

	/** スマホの会話タブの読み直し（記録のパスと、変わっていない記録の結果を覚える）。 */
	private readonly chatHistoryReader = new ParadisBotChatHistoryReader();

	/** 会話の記録の置き場（テストで差し替える）。 */
	protected transcriptRoots(): IParadisBotTranscriptRoots {
		return this.givenTranscriptRoots ?? { claudeConfigDir: paradisClaudeConfigDir(), codexHomes: paradisCodexHomes() };
	}

	/** その Bot のペインのトークンの SHA-256（結び付いているものと、保存してまだ現れていないもの）。`purpose` を渡せばその用途だけ。 */
	paneHashesOf(botId: string, purpose?: ParadisBotPanePurpose): string[] {
		return [...new Set([
			...this.panes.tokensOf(botId, { purpose }).map(paradisBotPaneTokenHash),
			...(purpose === undefined || purpose === 'chat' ? this.panes.detachedTokensOf(botId).map(paradisBotPaneTokenHash) : []),
			...this.panes.rememberedPanes().filter(record => record.botId === botId && (purpose === undefined || record.purpose === purpose)).map(record => record.hash),
		])];
	}

	/**
	 * その Bot の会話が、今ペインか構造化した子で動いているか（結び付いた会話・起動中の番号・応えの無かったペイン）。保存しただけで
	 * まだ現れていない結び付けは数えない。ターミナルと構造化した会話を切り替えるときに、前の側が終わったのを確かめるのに使う。
	 */
	async chatRunning(botId: string): Promise<boolean> {
		if (this.panes.chatInUse(botId, this.now()) !== undefined || this.chatPaneMayStillAppear(botId)) {
			return true;
		}
		// 応えの無かったペイン（#1270）は、そのエージェントが終わったと確かめられたときだけ「動いていない」（確かめられなければ動いている）
		const detached = this.panes.uncheckedDetachedTokensOf(botId);
		if (detached.length === 0) {
			return false;
		}
		const paneAlive = this.paneAlive;
		if (paneAlive === undefined) {
			return true;
		}
		const alive = await Promise.all(detached.map(token => paneAlive(token).catch(() => undefined)));
		return alive.some(value => value !== false);
	}

	/**
	 * 起動し直した直後で、保存した会話のペインがまだどのウィンドウにも現れていない（復元の途中。pty の常駐でエージェントが生きて
	 * いることがある）。起動から {@link PARADIS_BOT_RESTORE_GRACE_MS} の間は、現れるかもしれないので「動いている」側に数える
	 * （同じ会話を 2 つ動かさない。#1297 のレビュー M1）。その後も現れない保存はもう閉じたものとみなす。
	 */
	chatPaneMayStillAppear(botId: string): boolean {
		return this.now() - this.startedAt < PARADIS_BOT_RESTORE_GRACE_MS && this.panes.unappearedChatsOf(botId).length > 0;
	}

	/** 前の会話が動いているかもしれない理由が、まだ現れていない保存したペインだけ（時間が経てば解ける）。 */
	previousChatMayRunOnlyUnappeared(botId: string): boolean {
		return this.chatPaneMayStillAppear(botId) && this.panes.uncheckedDetachedTokensOf(botId).length === 0;
	}

	/**
	 * 今結び付いている会話のほかに、前の会話が動いているかもしれない（起動し直した直後でまだ現れていないペイン・応えの無かった
	 * ペイン）。ターミナルの会話を構造化した会話へ移す前に確かめ、そうなら今の会話を止めずに断る。
	 */
	previousChatMayRun(botId: string): boolean {
		return this.chatPaneMayStillAppear(botId) || this.panes.uncheckedDetachedTokensOf(botId).length > 0;
	}

	/** 応えの無かった会話のペインのエージェントが終わったと確かめた（{@link chatRunning} が false）。次の会話を起こしてよい。 */
	waiveDetachedChat(botId: string): void {
		this.panes.waiveDetachedChat(botId);
	}

	/** その Bot の会話のペイン（か構造化した子）が今結び付いている・起動中か（保存しただけのもの・応えの無かったものは数えない）。 */
	chatOpen(botId: string): boolean {
		return this.panes.chatInUse(botId, this.now()) !== undefined;
	}

	/** その Bot の会話が作業中・許可や質問を待っている・起動中か（構造化した会話へ移す前に確かめる）。 */
	chatBusy(botId: string): boolean {
		return this.panes.chatBusy(botId, this.now());
	}

	/** すべての Bot のペインのトークンの SHA-256（Bot の機能をオフにしたとき、ウィンドウが Bot のペインを閉じるのに使う）。 */
	allPaneHashes(): string[] {
		return [...new Set(this.bots.bots.flatMap(bot => this.paneHashesOf(bot.id)))];
	}

	// ---- 定期実行の見回りの門（定期実行のサービスが呼ぶ） -------------------------------------------

	/**
	 * 定期実行から見回りを走らせてよいか。台帳を読み終える前は undefined。Bot の機能がオフ・Bot が無い・一時停止・
	 * 読むだけに制限できないエージェント・前の見回りのエージェントがまだ動いている、のどれかならその答え。
	 */
	patrolGateState(botId: string): ParadisBotPatrolGateState | undefined {
		if (!this.loaded) {
			return undefined;
		}
		if (!this.enabled()) {
			return 'off';
		}
		const bot = this.getBot(botId);
		if (bot === undefined) {
			return 'missing';
		}
		if (bot.paused) {
			return 'paused';
		}
		// 読むだけに制限できるエージェントか（main の paradisBotPatrolSupported。起動の引数は paradisBotPatrolLaunchArgs が組む）
		if (bot.preserved !== undefined || this.homes === undefined || !paradisBotPatrolSupported(bot.agent)) {
			return 'unsupported';
		}
		return this.panes.statesOf(botId).some(pane => pane.purpose === 'patrol' && pane.working) ? 'busy' : 'ok';
	}

	/**
	 * 定期実行を走らせてよいか。答えは見回りの門と同じで、同じ Bot の定期実行がまだ動いている・起動中なら `busy`。
	 * Claude Code・Codex だけで、Codex の「Web だけ」は `unsupported`。
	 */
	taskGateState(botId: string, tools: ParadisBotTaskTools): ParadisBotPatrolGateState | undefined {
		// 見回りの門の `busy` は見回りが動いていることなので、定期実行には効かせない（作業フォルダも別）
		const state = this.patrolGateState(botId);
		if (state !== 'ok' && state !== 'busy') {
			return state;
		}
		// 定期実行は会話とは別の会話で走るので、会話のペインが開いていても（結び付けが残っていても）見送らない。
		// 見送るのは、同じ Bot の前の定期実行がまだ動いているときだけ
		if ((tools === 'web' || tools === 'tidy') && this.getBot(botId)?.agent === 'codex') {
			return 'unsupported';
		}
		// 「会話と同じ権限」の段は Bot の専用フォルダで記憶を書けるので、会話が開いている間は走らせない（同じ記憶を 2 つの
		// エージェントが書かないように）。ほかの段は空の作業フォルダなので見ない
		if (tools === 'bot' && (this.panes.chatInUse(botId, this.now()) !== undefined || this.panes.detachedTokensOf(botId).length > 0)) {
			return 'busy';
		}
		return this.panes.taskInUse(botId, this.now()) ? 'busy' : 'ok';
	}

	/**
	 * 前の回の見回りのペインのうち、もう動いていないものを閉じる依頼を全ウィンドウへ出す（会話のペインは閉じない）。
	 * 起動し直した後でまだ結び付いていない（hook が来ていない）見回りのペインも、保存したハッシュで閉じる。
	 */
	closeIdlePatrolPanes(botId: string): void {
		const idle = new Set(this.panes.tokensOf(botId, { purpose: 'patrol', idle: true }));
		const working = new Set(this.panes.tokensOf(botId, { purpose: 'patrol' }).filter(token => !idle.has(token)).map(paradisBotPaneTokenHash));
		const paneHashes = this.paneHashesOf(botId, 'patrol').filter(hash => !working.has(hash));
		if (paneHashes.length > 0) {
			this._onDidRequestStop.fire({ botId, paneHashes });
		}
	}

	/** 専用フォルダの中のファイルを読む（人格メモ・記憶など。相対パスだけ）。無ければ `value` は undefined。 */
	readHomeFile(botId: string, relative: unknown): Promise<Result<string | undefined>> {
		return this.homeFile(botId, (homes, bot) => homes.read(bot, relative));
	}

	/** 専用フォルダの中のファイルを書く（相対パスだけ。フォルダの外・持ち主の印は断る）。 */
	writeHomeFile(botId: string, relative: unknown, text: string): Promise<Result<void>> {
		if (!this.enabled()) {
			return Promise.resolve(BOTS_DISABLED);
		}
		return this.homeFile(botId, (homes, bot) => homes.write(bot, relative, text));
	}

	/**
	 * 同梱のテンプレートのスキルを専用フォルダに置き、人格メモにスキルの節を足す（{@link ParadisBotHomes.writeTemplateSkill}）。
	 * 受けるのはテンプレートの id だけで、中身は同梱のカタログから引く。置いたスキルの名前を返す。
	 */
	installTemplateSkill(botId: string, templateId: string): Promise<Result<string>> {
		if (!this.enabled()) {
			return Promise.resolve(BOTS_DISABLED);
		}
		return this.homeFile(botId, (homes, bot) => homes.writeTemplateSkill(bot, templateId));
	}

	/** 構造化した会話へ渡す Bot のモデルと effort の雛形の解決（ターミナルの経路と同じ。雛形が無ければ undefined）。 */
	chatLaunchFlags(botId: string): { readonly model: string; readonly effort: string } | undefined {
		const bot = this.getBot(botId);
		const template = bot !== undefined ? this.agentTemplate?.(bot.agent) : undefined;
		return bot !== undefined && template !== undefined ? paradisResolveAgentLaunchFlags(template, { modelId: bot.modelId, effortId: bot.effortId }) : undefined;
	}

	/** 欄の無い Bot の構造化した会話の既定。 */
	structuredChatDefault(): ParadisBotStructuredChatDefault {
		return paradisBotStructuredChatDefault(this.structuredChatDefaultProbe?.());
	}

	/**
	 * その Bot の会話を構造化するか。Bot ごとの欄が `true` ならその Bot の同意、欄が無ければ全体の既定とそのエージェントの全体の既定への
	 * 同意があるときだけ（設定や台帳を直に書いただけでは使わない。1 つの Bot への同意は全体の既定への同意にしない）。
	 */
	structuredChatOn(bot: IParadisBot): boolean {
		if (bot.agent !== 'claude' && bot.agent !== 'codex') {
			return false;
		}
		if (bot.structuredChat !== undefined) {
			return bot.structuredChat && this.structuredConsent.bots.has(bot.id);
		}
		return this.structuredConsent.defaultAgents.has(bot.agent) && paradisBotStructuredDefaultCovers(bot.agent, this.structuredChatDefault());
	}

	/** 全体の既定への同意があるエージェント（窓の確かめが、設定がこれを超えていれば聞く）。 */
	structuredChatConsent(): ('claude' | 'codex')[] {
		return [...this.structuredConsent.defaultAgents];
	}

	/** 利用者が既定の確かめの画面で承認したエージェントを、全体の既定への同意に足す。保存できなければ false。 */
	grantStructuredChatConsent(agents: readonly unknown[]): Promise<boolean> {
		return this.changeConsent(consent => {
			for (const agent of agents) {
				if (agent === 'claude' || agent === 'codex') {
					consent.defaultAgents.add(agent);
				}
			}
		});
	}

	/** 利用者が Bot の設定のスイッチを確かめて入れた Bot の同意を足す。保存できなければ false。 */
	grantStructuredChatBotConsent(botId: string): Promise<boolean> {
		return this.changeConsent(consent => {
			if (this.getBot(botId) !== undefined) {
				consent.bots.add(botId);
			}
		});
	}

	/**
	 * 同意を取り消す。全体の既定への同意からは、設定がもう含まないエージェントを外す（狭める向きなので、だれが書いた設定でも外して
	 * よい）。Bot ごとの同意からは、もう無い Bot を外す。`startup`（起動時の付け合わせ）では、欄が `true` でない Bot の同意も外す
	 * （前の起動で取り消しを書けなかった分を揃え直す。動いている間は、スイッチの承認が欄より先に記録されるので外さない）。
	 */
	async reconcileStructuredChatConsent(options?: { readonly startup?: boolean }): Promise<boolean> {
		await this.ready;
		const defaultValue = this.structuredChatDefault();
		return this.revokeConsent(consent => {
			for (const agent of [...consent.defaultAgents]) {
				if (!paradisBotStructuredDefaultCovers(agent, defaultValue)) {
					consent.defaultAgents.delete(agent);
				}
			}
			for (const botId of [...consent.bots]) {
				const bot = this.getBot(botId);
				if (bot === undefined || (options?.startup === true && bot.structuredChat !== true)) {
					consent.bots.delete(botId);
				}
			}
		});
	}

	/**
	 * 同意を外す。手元の記録からはその場で外し（ファイルへ書けなくても外したまま。構造化を使わない側に倒す）、ファイルへは列で書く。
	 * 書けなければ、次の同意の書き込みか、次の起動の付け合わせで揃え直す。読み込みの前なら読み込みを待ってから外す。
	 */
	private async revokeConsent(change: (consent: { defaultAgents: Set<'claude' | 'codex'>; bots: Set<string> }) => void): Promise<boolean> {
		if (!this.loaded) {
			await this.ready;
		}
		const next = { defaultAgents: new Set(this.structuredConsent.defaultAgents), bots: new Set(this.structuredConsent.bots) };
		change(next);
		if (!sameConsent(next, this.structuredConsent)) {
			this.structuredConsent = next;
			this.consentFileBehind = true;
			this.changed();
		}
		// 列にも同じ取り消しを積む（書いている最中の承認が後から手元へ入っても、その後で外す）
		return this.changeConsent(change);
	}

	private changeConsent(change: (consent: { defaultAgents: Set<'claude' | 'codex'>; bots: Set<string> }) => void): Promise<boolean> {
		// 台帳の書き込みの列（write）とは別の列で順に書く（Bot の変更・削除の書き込みの中から取り消すため）
		const run = async (): Promise<boolean> => {
			await this.ready;
			const base = this.structuredConsent;
			const next = { defaultAgents: new Set(base.defaultAgents), bots: new Set(base.bots) };
			change(next);
			if (sameConsent(next, base) && !this.consentFileBehind) {
				return true;
			}
			const behind = this.consentFileBehind;
			this.consentFileBehind = false;
			try {
				await this.structuredConsentFile?.write({ version: PARADIS_BOT_STRUCTURED_CONSENT_VERSION, defaultAgents: [...next.defaultAgents], bots: [...next.bots] });
			} catch (error) {
				this.consentFileBehind ||= behind;
				this.logService.warn('[ParadisBots] could not save the consent to the structured chat', error);
				return false;
			}
			if (this.structuredConsent !== base) {
				// 書いている間に取り消しが手元に入った: 手元（取り消し済み）に同じ変更を当て直し、ファイルは次の書き込みで揃える
				const merged = { defaultAgents: new Set(this.structuredConsent.defaultAgents), bots: new Set(this.structuredConsent.bots) };
				change(merged);
				this.structuredConsent = merged;
				this.consentFileBehind = true;
				void this.changeConsent(() => { });
			} else {
				this.structuredConsent = next;
			}
			this.changed();
			return true;
		};
		const result = this.consentQueue.then(run, run);
		this.consentQueue = result.then(() => undefined, () => undefined);
		return result;
	}

	/**
	 * 全体の既定がもう含まない Bot に残った `structuredChat: false` を消す（既定を打ち消す欄は要らなくなった。古い版がこの Bot を
	 * 読み取り専用にしないように。#1300 のレビュー LOW-1）。
	 */
	async tidyStructuredChatFields(): Promise<void> {
		await this.ready;
		const defaultValue = this.structuredChatDefault();
		for (const bot of this.bots.bots) {
			if (bot.structuredChat === false && bot.preserved === undefined && !paradisBotStructuredDefaultCovers(bot.agent, defaultValue)) {
				await this.updateBot(bot.id, { structuredChat: null });
			}
		}
	}

	/** この版で構造化した会話を使えるか（{@link IParadisBotsServiceOptions.structuredChatAvailable}）。 */
	private structuredChatAvailable(): boolean {
		return this.structuredChatAvailableProbe?.() === true;
	}

	/** Bot の機能（`paradis.bots.enabled`）がオンか。 */
	botsEnabled(): boolean {
		return this.enabled();
	}

	/** 構造化した会話が開いた・終わった（画面が写しをつなぎ替える・ターミナルの経路へ戻すのに、一覧の変化として知らせる）。 */
	notifyStructuredChatChanged(): void {
		this.notify();
	}

	/** 構造化した会話の会話の id を、その Bot の最後の会話として控える（ターミナルへ移すときの `--resume`）。 */
	noteStructuredChatSession(botId: string, sessionId: string): void {
		const bot = this.getBot(botId);
		if (bot !== undefined) {
			this.panes.rememberChatSession(botId, bot.agent, sessionId, this.now());
		}
	}

	/** Codex の構造化した会話に `-c` で渡す設定（ターミナルの経路の会話と同じ値。para-browser の登録の様子を読んでから決める）。 */
	async codexChatConfigValues(): Promise<readonly string[]> {
		const browser = this.codexBrowserRegistration !== undefined ? await this.codexBrowserRegistration().catch(() => undefined) : undefined;
		return paradisBotChatCodexConfigValues(browser?.registration, browser?.url);
	}

	/** その Bot の最後の会話（構造化した会話を同じ id で続けるのに使う）。 */
	chatSessionOf(botId: string): { readonly agent: string; readonly sessionId: string } | undefined {
		return this.panes.chatSessionOf(botId);
	}

	/**
	 * 構造化した会話を起こすフォルダ（専用フォルダ。無ければ作る）と、Bot の指示文（CLAUDE.md。構造化した会話は利用者の設定だけを
	 * 読み、フォルダの設定・指示文を読まないので、システムプロンプトの後ろに足す）。
	 */
	structuredChatHome(botId: string): Promise<Result<{ readonly folder: string; readonly instructions: string | undefined }>> {
		return this.homeFile(botId, async (homes, bot) => {
			const folder = await homes.ensure(bot);
			const instructions = await homes.read(bot, 'CLAUDE.md').catch(() => undefined);
			return { folder, instructions };
		});
	}

	private async homeFile<T>(botId: string, operation: (homes: ParadisBotHomes, bot: IParadisBot) => Promise<T>): Promise<Result<T>> {
		await this.ready;
		const bot = this.getBot(botId);
		if (bot === undefined || this.homes === undefined) {
			return { ok: false, code: bot === undefined ? 'not_found' : 'unavailable', message: bot === undefined ? 'There is no such bot.' : 'Bot home folders are not available.' };
		}
		try {
			return { ok: true, value: await operation(this.homes, bot) };
		} catch (error) {
			if (error instanceof ParadisBotHomeError) {
				return { ok: false, code: error.code, message: error.message };
			}
			this.logService.warn('[ParadisBots] a home file could not be read or written', error);
			return { ok: false, code: 'storage', message: 'Para Code could not read or write the file.' };
		}
	}

	/** 起動の番号を発行する。ウィンドウはこの番号を付けて {@link reportLaunch} する。 */
	issueLaunch(botId: string, purpose: ParadisBotPanePurpose, resumed = false, limited = false): string | undefined {
		const bot = this.getBot(botId);
		if (bot === undefined || bot.paused) {
			return undefined;
		}
		const launchId = this.uuid();
		this.panes.issue(launchId, botId, purpose, this.now(), bot.agent, resumed, limited);
		return launchId;
	}

	/** 起動したペインの報告。発行していない番号・2 回目・もう結び付いているトークンは断る（false）。 */
	reportLaunch(launchId: string, paneToken: string): boolean {
		const tidy = this.tidyLaunches.get(launchId);
		this.tidyLaunches.delete(launchId);
		const botId = this.panes.report(launchId, paneToken, this.now());
		if (botId === undefined) {
			return false;
		}
		if (tidy?.botId === botId) {
			this.tidyPanes.set(paneToken, tidy);
		}
		this.notify();
		this.scheduleSetupCheck();
		return true;
	}

	/** Bot のペインを起動するフォルダの親。 */
	paneFolderRoots(): readonly string[] {
		return this.folderRoots;
	}

	/** 今 Bot に結び付いているペインのトークンの SHA-256（全部の Bot）。 */
	boundPaneHashes(): string[] {
		return this.panes.boundTokens().map(paradisBotPaneTokenHash);
	}

	/** Bot のペインのシェルでコマンドが始まった・終わった（ウィンドウがシェル統合から知らせる）。 */
	notePaneCommand(paneToken: string, exitCode: number | undefined, finished: boolean): void {
		if (this.panes.noteCommand(paneToken, exitCode, finished, this.now()) !== undefined) {
			this.notify();
		}
		if (!finished) {
			this.scheduleSetupCheck();
		}
	}

	/** 起動して hook が来ないまま止まっているペインを「操作が要ります」に変えるため、その時間が過ぎたら様子を出し直す。 */
	private scheduleSetupCheck(): void {
		this.setupCheck.cancelAndSet(() => this.notify(), PARADIS_BOT_SETUP_STALL_MS + 1_000);
	}

	/** 起動に失敗した番号を捨てる。 */
	cancelLaunch(launchId: string): void {
		this.tidyLaunches.delete(launchId);
		this.panes.cancel(launchId);
	}

	/** 応えの無かった会話のペインがウィンドウで見つかった（生きていた）。会話のペインとして結び付け直す。 */
	reclaimPane(paneToken: string): void {
		if (this.panes.reclaimChat(paneToken, this.now()) !== undefined) {
			this.notify();
		}
	}

	/**
	 * 利用者が「止めて起こし直す」を選んだ。応えの無かった会話のペインへ止める依頼を出し、そのエージェントが終わった（同じ pid と
	 * 開始時刻のプロセスが無くなった、またはペインの終了が届いた）のを確かめてから、次の起動で確かめずに起こせるようにする。
	 * {@link restartTimeoutMs} 待っても終わったと確かめられなければ false（起こさない。同じ会話を 2 つ動かさない）。
	 */
	async restartChat(botId: string): Promise<boolean> {
		const tokens = this.panes.detachedTokensOf(botId);
		if (tokens.length > 0) {
			this._onDidRequestStop.fire({ botId, paneHashes: tokens.map(paradisBotPaneTokenHash) });
		}
		const deadline = Date.now() + this.restartTimeoutMs;
		for (; ;) {
			// 外れたペイン（終了が届いた・閉じたウィンドウが外した）は、所有者のプロセスがまだ生きていると分かる間だけ待つ（閉じても
			// プロセスはすぐには終わらない）。残っているペインは、所有者のプロセスで確かめる（分からなければ終わったと言えない）
			const remaining = new Set(this.panes.detachedTokensOf(botId));
			const alive = this.paneAlive === undefined ? [] : await Promise.all(tokens.map(async token => ({ bound: remaining.has(token), alive: await this.paneAlive!(token).catch(() => undefined) })));
			if (alive.every(value => value.bound ? value.alive === false : value.alive !== true)) {
				this.panes.waiveDetachedChat(botId);
				return true;
			}
			if (Date.now() >= deadline) {
				return false;
			}
			await new Promise(resolve => setTimeout(resolve, RESTART_POLL_MS));
		}
	}

	/**
	 * Para Code を終了するので、ウィンドウがこの会話のペインを閉じる（Bot のペインは終了で閉じる。#1260）。このペインの終わりでは
	 * ターンの途中の印を消さず、次の起動で続けて起こす。ほかの閉じ方（利用者の kill・「止める」・再読み込みで隠したペイン）は消す。
	 */
	noteShutdownPanes(paneTokens: readonly string[]): void {
		for (const token of paneTokens) {
			this.shutdownTokens.add(token);
		}
	}

	/**
	 * ペインが閉じた。見回りのペインなら、その Bot はもう最初の見回りではない。構造化した会話の子のトークンは、ここ（ウィンドウの
	 * 知らせと hook のバス）からは外さない。外すのは起こした側が子の終わりを見たとき（{@link registerStructuredChild}）だけ。
	 */
	releasePane(paneToken: string): void {
		if (this.structuredChildren.has(paneToken)) {
			return;
		}
		this.releaseBinding(paneToken);
	}

	/**
	 * 構造化した会話の子（ペインを持たない。paradisStructuredAgentPanes.ts）を Bot に結び付け、身元を返す。ペインの起動の報告
	 * （{@link reportLaunch}）と同じく、その Bot に会話がもう開いている・起動中なら断る（undefined）。shared process の中だけから
	 * 呼ぶ（ウィンドウの口には出さない）。子のトークンは para-browser の入口でペインのトークンと同じに受けられ、Bot の制限
	 * （IDE の操作・見回りの読むだけ・ほかのペインのなりすまし）はペインの Bot と同じに掛かる。
	 */
	registerStructuredChild(botId: string, purpose: ParadisBotPanePurpose, options: { readonly limited?: boolean } = {}): IParadisBotStructuredChild | undefined {
		const bot = this.getBot(botId);
		// 会話は、結び付いた会話・起動中の番号に加えて、応えの無かったペイン（#1270）と、起動し直した直後でまだ現れていない保存した
		// ペインがあっても起こさない（同じ会話を 2 つ動かさない。応えの無かったペインは、呼んだ側が chatRunning で確かめる）
		if (!this.enabled() || bot === undefined || bot.paused || (purpose === 'chat' && (this.panes.chatInUse(botId, this.now()) !== undefined || this.panes.uncheckedDetachedTokensOf(botId).length > 0 || this.chatPaneMayStillAppear(botId)))) {
			return undefined;
		}
		const identity = this.structuredPanes.register();
		const token = identity.env()[PARADIS_PANE_TOKEN_ENV_VAR];
		if (this.panes.bindStructured(token, botId, purpose, this.now(), bot.agent, options.limited) === undefined) {
			identity.dispose();
			return undefined;
		}
		this.structuredChildren.set(token, botId);
		this.notify();
		let disposed = false;
		return {
			env: () => identity.env(),
			attach: pid => !disposed && identity.attach(pid),
			recordStart: startKey => identity.recordStart(startKey),
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				this.structuredChildren.delete(token);
				this.releaseBinding(token);
				identity.dispose();
			},
		};
	}

	/** 結び付けを外す（ペインの終わり・構造化した会話の子の終わり）。 */
	private releaseBinding(paneToken: string): void {
		this.idleStopRequested.delete(paneToken);
		this.tidyPanes.delete(paneToken);
		// Para Code の終了以外で閉じた会話のペイン（利用者の kill・閉じたシェル・止める）の途中のターンは、続けて起こさない
		const closedBot = this.panes.purposeOf(paneToken) === 'chat' ? this.panes.botOf(paneToken) : undefined;
		if (closedBot !== undefined && !this.shutdownTokens.has(paneToken) && this.turns.delete(closedBot)) {
			this.savePanes();
		}
		this.shutdownTokens.delete(paneToken);
		const purpose = this.panes.purposeOf(paneToken);
		const botId = this.panes.release(paneToken);
		if (botId === undefined) {
			return;
		}
		// 会話のペインのプロセスが本当に終わった（Para Code が見た終わり）: 起こし合いの深さを外す（起こすために閉じたペインは除く）
		if (purpose === 'chat' && this.panes.tokensOf(botId, { purpose: 'chat' }).length === 0) {
			this.wakeQueue.paneClosed(botId);
		}
		if (purpose === 'patrol') {
			void this.write(async () => {
				await this.saveSuggestions(paradisBotSuggestionsRunEnded(this.suggestions, botId));
				return { ok: true, value: undefined };
			});
		}
		this.notify();
	}

	// ---- 提案（見回りで見つけた「やってもよいこと」。ベルにも「あなたの番」にも数えない） --------------

	/** その Bot のまだ決めていない提案（新しい順）。 */
	listSuggestions(botId: string): IParadisBotSuggestion[] {
		return paradisBotOpenSuggestions(this.suggestions, botId);
	}

	/** 見回りのペインが提案を足す（道具の提供元だけが呼ぶ）。会話のペインからは断る。 */
	botSuggest(botId: string, paneToken: string, title: unknown, request: unknown): Promise<Result<IParadisBotSuggestion>> {
		return this.write(async () => {
			if (this.suggestionsFile === undefined) {
				return { ok: false, code: 'unavailable', message: 'Suggestions are not available.' };
			}
			if (this.panes.purposeOf(paneToken) !== 'patrol') {
				return { ok: false, code: 'not_patrol', message: 'Offer suggestions only in a look-around (a terminal Para Code started for you on a schedule). In a conversation, tell your owner in your reply.' };
			}
			const result = paradisBotSuggestionAdd(this.suggestions, { id: this.uuid(), botId, run: paradisBotPaneTokenHash(paneToken), title, request }, this.now());
			return result.ok ? this.saveSuggestions(result.state, result.value) : result;
		});
	}

	/**
	 * 「始める」。まだ決めていない提案を返すだけで、台帳は変えない（会話の入力欄へ未送信で入れるのは画面の側）。
	 * 画面が入れ終えたら {@link markSuggestionStarted} を呼ぶ（入れられなかった提案を「始めた」にしない）。
	 */
	async startSuggestion(id: string): Promise<Result<IParadisBotSuggestion>> {
		await this.ready;
		const result = paradisBotSuggestionStart(this.suggestions, id, this.now());
		if (!result.ok) {
			return result;
		}
		const current = this.suggestions.suggestions.find(suggestion => suggestion.id === id);
		return current !== undefined ? { ok: true, value: current } : { ok: false, code: 'not_found', message: 'There is no such suggestion.' };
	}

	/** 画面が提案の文を会話の入力欄へ入れ終えた。提案を「始めた」にする。 */
	markSuggestionStarted(id: string): Promise<Result<IParadisBotSuggestion>> {
		return this.write(async () => {
			const result = paradisBotSuggestionStart(this.suggestions, id, this.now());
			return result.ok ? this.saveSuggestions(result.state, result.value) : result;
		});
	}

	/** 「見送る」。同じ題を 30 日出さない。 */
	dismissSuggestion(id: string): Promise<Result<IParadisBotSuggestion>> {
		return this.write(async () => {
			const result = paradisBotSuggestionDismiss(this.suggestions, id, this.now());
			return result.ok ? this.saveSuggestions(result.state, result.value) : result;
		});
	}

	private async saveSuggestions<T>(next: IParadisBotSuggestionsState, value?: T): Promise<Result<T>> {
		if (next !== this.suggestions && this.suggestionsFile !== undefined) {
			const previous = this.suggestions;
			this.suggestions = next;
			try {
				await this.suggestionsFile.write(next);
			} catch (error) {
				this.suggestions = previous;
				throw error;
			}
			this.notify();
		}
		return { ok: true, value: value as T };
	}

	// ---- 記憶の整理 ------------------------------------------------------------------------------

	/** 記憶の整理を始める前に、記憶のファイルの写しを取る（写しは専用フォルダの外。自動の写しでは押し出されない印付き）。 */
	snapshotMemory(botId: string): Promise<Result<IParadisBotMemorySnapshot>> {
		return this.memory(botId, (snapshots, bot) => snapshots.take(bot, 'manual'));
	}

	/** 記憶の写しの一覧（新しい順）。自動の写しは会話を起動するたびに取る（種類ごとに上限の数を超えたら古いものから消える）。 */
	listMemorySnapshots(botId: string): Promise<Result<IParadisBotMemorySnapshot[]>> {
		return this.memory(botId, (snapshots, bot) => snapshots.listSnapshots(bot));
	}

	/** 記憶の整理を取り消す（選んだ写しを書き戻す）。その写しが無い（消えた・古すぎる）なら `not_found`。 */
	async undoMemoryTidy(botId: string, takenAt: number): Promise<Result<IParadisBotMemoryUndo>> {
		const result = await this.memory(botId, async (snapshots, bot) => {
			// 戻す前の記憶も写しておく（戻したことを、また写しの一覧から戻せるように）
			await snapshots.take(bot, 'auto').catch(error => this.logService.warn('[ParadisBots] could not copy the memory before going back', error));
			return snapshots.undo(bot, takenAt);
		});
		if (result.ok && result.value === undefined) {
			return { ok: false, code: 'not_found', message: 'There is no copy of the memory to go back to.' };
		}
		return result as Result<IParadisBotMemoryUndo>;
	}

	/**
	 * 記憶の整理のペインか（{@link requestLaunch} が `tidy` の段で起こし、起動の報告で結び付けたペイン）。メモリだけに持つ
	 * （整理は 30 分で打ち切るので、起動し直した後に残らなくてよい）。Bot の結び付けが外れたペインは数えない。
	 */
	isTidyPane(paneToken: string): boolean {
		const botId = this.tidyPanes.get(paneToken)?.botId;
		return botId !== undefined && this.botOfPane(paneToken)?.id === botId && this.isReadOnlyPane(paneToken);
	}

	/** 記憶の整理のペインに渡す、整理を始めたときの MEMORY.md。整理のペインでなければ undefined。 */
	tidyBaseOf(paneToken: string): string | undefined {
		return this.isTidyPane(paneToken) ? this.tidyPanes.get(paneToken)?.base : undefined;
	}

	/**
	 * 記憶の整理のペインから、新しい MEMORY.md の全文を受けて書く（書けるのは MEMORY.md だけ）。整理の前の写しは起動の
	 * ときに取ってある。空・大きすぎる・前の半分の行より少なくなる（記憶を大きく失う）ものは断る。整理の途中で会話などが
	 * MEMORY.md を書き換えていたら、その書き足しを消さないように断る（整理は会話が開いていても走らせるため）。
	 */
	async writeTidiedMemory(paneToken: string, text: string): Promise<Result<{ readonly before: number; readonly after: number }>> {
		const tidy = this.tidyPanes.get(paneToken);
		const botId = tidy?.botId;
		if (tidy === undefined || botId === undefined || !this.isTidyPane(paneToken)) {
			return { ok: false, code: 'not_tidy', message: 'This terminal is not a memory tidy-up, so it cannot write MEMORY.md.' };
		}
		const problem = paradisBotTidiedMemoryProblem(text);
		if (problem !== undefined) {
			return { ok: false, code: 'invalid_argument', message: problem };
		}
		const written = await this.homeFile(botId, async (homes, bot): Promise<{ readonly before: number; readonly after: number } | string> => {
			const previous = await homes.read(bot, PARADIS_BOT_MEMORY_FILE).catch(() => undefined) ?? '';
			if (previous !== tidy.base) {
				await this.memorySnapshots?.writeTidy(bot, { takenAt: tidy.takenAt, startedAt: this.now(), outcome: 'refused' }).catch(() => undefined);
				return 'MEMORY.md changed while you were tidying it (your conversation wrote to it), so Para Code did not write your version. End your turn and say so in your report; your owner can tidy again later.';
			}
			const shrink = paradisBotTidyShrinkProblem(previous, text);
			if (shrink !== undefined) {
				return shrink;
			}
			// 生成範囲の印を崩してから書く（会話の指示文の範囲を偽れないように）
			const safe = paradisDefuseBotMarker(text);
			await homes.write(bot, PARADIS_BOT_MEMORY_FILE, safe);
			// 比べる元を書いた文にする（同じ整理が書き直すときに、自分の書いた分で断らないように）
			this.tidyPanes.set(paneToken, { ...tidy, base: safe });
			await this.memorySnapshots?.writeTidy(bot, { takenAt: tidy.takenAt, startedAt: this.now(), outcome: 'written', written: safe }).catch(error => this.logService.warn('[ParadisBots] could not record a tidy-up', error));
			return { before: paradisBotMemoryLineCount(previous), after: paradisBotMemoryLineCount(safe) };
		});
		if (written.ok && typeof written.value === 'string') {
			return { ok: false, code: 'invalid_argument', message: written.value };
		}
		return written as Result<{ readonly before: number; readonly after: number }>;
	}

	/**
	 * 最後の整理の前の写し（明示の写しの一番新しいもの）の MEMORY.md と、今の MEMORY.md。写しが無ければ `not_found`。
	 */
	async memoryTidyDiff(botId: string): Promise<Result<IParadisBotMemoryTidyDiff>> {
		const result = await this.memory(botId, async (snapshots, bot): Promise<IParadisBotMemoryTidyDiff | undefined> => {
			const record = await snapshots.readTidy(bot);
			const before = record !== undefined ? await snapshots.memoryAt(bot, record.takenAt) : undefined;
			if (record === undefined || before === undefined) {
				return undefined;
			}
			const current = await this.homes?.read(bot, PARADIS_BOT_MEMORY_FILE).catch(() => undefined) ?? '';
			return {
				takenAt: record.takenAt, startedAt: record.startedAt, outcome: record.outcome, before,
				...(record.written !== undefined ? { after: record.written, changedSince: current !== record.written } : {}),
			};
		});
		if (result.ok && result.value === undefined) {
			return { ok: false, code: 'not_found', message: 'The memory has not been tidied yet.' };
		}
		return result as Result<IParadisBotMemoryTidyDiff>;
	}

	private async memory<T>(botId: string, operation: (snapshots: ParadisBotMemorySnapshots, bot: IParadisBot) => Promise<T>): Promise<Result<T>> {
		// 設定がオフの間は、写しのフォルダも作らず、専用フォルダへも書き戻さない
		if (!this.enabled()) {
			return BOTS_DISABLED;
		}
		if (this.memorySnapshots === undefined) {
			return { ok: false, code: 'unavailable', message: 'Memory copies are not available.' };
		}
		const snapshots = this.memorySnapshots;
		return this.homeFile(botId, (_homes, bot) => operation(snapshots, bot));
	}

	// ---- 中身 -----------------------------------------------------------------------------------

	/** 書き込みを 1 つずつ順に行う（読み込みが終わってから）。 */
	private write<T>(operation: () => Promise<Result<T>>): Promise<Result<T>> {
		const run = async (): Promise<Result<T>> => {
			await this.ready;
			try {
				return await operation();
			} catch (error) {
				this.logService.error('[ParadisBots] a write failed', error);
				return { ok: false, code: 'storage', message: 'Para Code could not save the change.' };
			}
		};
		const next = this.queue.then(run, run);
		this.queue = next;
		return next;
	}

	private async saveBots(next: IParadisBotsState, bot: IParadisBot): Promise<Result<IParadisBot>> {
		const previous = this.bots;
		this.bots = next;
		try {
			await this.botsFile.write(next);
		} catch (error) {
			this.bots = previous;
			throw error;
		}
		this.changed();
		return { ok: true, value: bot };
	}

	/** @param saved 保存できた直後、知らせる前に呼ぶ（回答済みの知らせを、待ちの一覧の知らせ直しより先にするため）。 */
	private async saveItems<T>(next: IParadisBotItemsState, value: T, saved?: () => void): Promise<Result<T>> {
		if (next === this.items) {
			return { ok: true, value };
		}
		const previous = this.items;
		this.items = next;
		try {
			await this.itemsFile.write(next);
		} catch (error) {
			this.items = previous;
			throw error;
		}
		saved?.();
		this.changed();
		return { ok: true, value };
	}

	private apply(result: ParadisBotItemsResult, saved?: () => void): Promise<Result<IParadisBotItem>> {
		return result.ok ? this.saveItems(result.state, result.item, saved) : Promise.resolve(result);
	}

	private async applyOwner(result: ParadisBotItemsResult, saved?: () => void): Promise<Result<IParadisBotItem>> {
		const applied = await this.apply(result, saved);
		if (applied.ok && result.ok && !result.unchanged) {
			this._onDidQueueMail.fire({ botId: applied.value.botId, uid: applied.value.uid });
		}
		return applied;
	}

	/** 台帳が変わった。「聞く・答える」の台帳へ知らせ直し、画面へ知らせる。 */
	private changed(): void {
		if (!this.loaded) {
			return;
		}
		this.syncAsks();
		this.notify();
	}

	private notify(): void {
		this.revision++;
		this.changeScheduler.schedule();
		// 会話の様子が変わった: 待たせていた起こす知らせを送れるか見直す
		this.wakeQueue.tick();
	}

	// ---- 利用者の操作以外で起こす（裏の作業の終わり・再起動の後の続き） ---------------------------------

	/**
	 * 会話のターンの始まりと終わりを控える（保存する）。途中のまま Para Code が終わったら、次の起動で続けて起こす。
	 * `working` は hook を受けた後の、その Bot の会話のペインが作業中か。
	 */
	private noteTurn(botId: string, event: string, working: boolean): void {
		// ターンの終わりの hook では、起こされた番の深さを外さない（hook はエージェントが偽れる。深さを外すのは、持ち主が話しかけた
		// noteOwnerSpoke・ペインのプロセスの終わり releasePane・時間切れだけ）。ここは再起動の後に続けて起こす印だけを扱う
		if (TURN_END_EVENTS.has(event)) {
			if (this.turns.delete(botId)) {
				this.savePanes();
			}
			return;
		}
		if (working && !this.turns.has(botId)) {
			const resumed = this.resumeCarry.get(botId);
			this.resumeCarry.delete(botId);
			this.turns.set(botId, { botId, at: this.now(), ...(resumed !== undefined ? { resumed } : {}) });
			this.savePanes();
		}
	}

	/** 今その Bot を起こせるか（待ち行列が聞く）。 */
	private wakeGate(botId: string): ParadisBotWakeGate {
		if (!this.loaded) {
			return 'hold';
		}
		const bot = this.getBot(botId);
		if (!this.enabled() || bot === undefined || bot.paused || bot.preserved !== undefined) {
			return 'drop';
		}
		// 作業中・許可や質問の答え待ち・起動中は待つ（作業中なら次の番に送る。答え待ちの画面へ文を打ち込まない）
		return this.panes.chatBusy(botId, this.now()) ? 'hold' : 'ok';
	}

	/**
	 * 前の起動でターンの途中だった会話のうち、会話の記録で本当に途中で切れていた（利用者の中断・ターンの終わりが無い）ものだけを
	 * 続けて起こす。記録が読めない・分からないものは起こさず印を消す。
	 */
	private async resumeCutTurns(): Promise<void> {
		for (const turn of [...this.turns.values()]) {
			const bot = this.getBot(turn.botId);
			const session = bot !== undefined ? this.resumableSession(bot) : undefined;
			const record = session !== undefined ? this.panes.chatSessionOf(turn.botId) : undefined;
			const cut = record !== undefined && await paradisBotTurnWasCutOff(record, turn.at, this.transcriptRoots()).catch(() => false);
			if (this._store.isDisposed) {
				return;
			}
			if (cut && this.turns.get(turn.botId) === turn) {
				this.wakeQueue.add(turn.botId, { kind: 'resume' }, true);
			} else if (this.turns.get(turn.botId) === turn) {
				this.turns.delete(turn.botId);
				this.savePanes();
			}
		}
	}

	// ---- 伝言など、ほかの経路が起こすときの数え方（common/paradisBotWake.ts の上限を正とする） -----------

	/**
	 * `senderBotId` の Bot が今の番の中で相手を起こすときの番の深さ（持ち主の番で送るなら 1、起こされた番の中で送るならその深さ + 1）。
	 * 送り手が Bot でない（持ち主）なら 1。
	 */
	wakeDepthFrom(senderBotId: string | undefined): number {
		return (senderBotId !== undefined ? this.wakeQueue.causeDepth(senderBotId) : 0) + 1;
	}

	/** `botId` を深さ `depth` の番として起こしてよいか（1 時間の上限 `hour`・連鎖の上限 `chain`）。 */
	checkWake(botId: string, depth: number): 'ok' | 'hour' | 'chain' {
		return this.wakeQueue.check(botId, depth);
	}

	/**
	 * ほかの経路が `botId` を深さ `depth` の番として起こすと決めた。起こせたかを待たずに 1 時間の回数に数え、その番で始めた作業に
	 * 深さを持たせる。起こせなかったと分かったら、返した控えを {@link refundWake} に渡す。
	 */
	spendWake(botId: string, depth: number): IParadisBotWakeSpent {
		return this.wakeQueue.spend(botId, depth);
	}

	/** {@link spendWake} で数えた 1 回を戻す（窓が起こせなかったと答えたとき）。 */
	refundWake(spent: IParadisBotWakeSpent): void {
		this.wakeQueue.refund(spent);
		this.changed();
	}

	/** ウィンドウがつながった（起こす依頼の受け手が増えた）。引き受けを待っている依頼を出し直す。 */
	wakeWindowReady(): void {
		this.wakeQueue.refire();
	}

	/** 起こす依頼を引き受ける。最初の 1 つのウィンドウにだけ、Bot の id と送る文を返す。 */
	claimWake(wakeId: string): IParadisBotWakeClaim | undefined {
		return this.wakeQueue.claim(wakeId);
	}

	/** 引き受けたウィンドウが起こし終えた。 */
	finishWake(wakeId: string, outcome: ParadisBotWakeOutcome): void {
		this.wakeQueue.finish(wakeId, outcome);
	}

	/**
	 * 今待っている問いを丸ごと知らせる。一時停止中の Bot と後回し中の項目は出さない（答えても Bot が動かない・
	 * 利用者が後で見ると決めたもの）。後回しの期限が来たら数え直す。
	 */
	private syncAsks(): void {
		const now = this.now();
		const asks: unknown[] = [];
		let wakeAt: number | undefined;
		// Bot の機能がオフなら、問いを 1 つも出さない（出していた分は空の一覧で取り下げる）
		for (const item of this.enabled() ? this.items.items : []) {
			const bot = this.getBot(item.botId);
			if (bot === undefined || bot.paused || item.status !== 'needs_you') {
				continue;
			}
			if (paradisIsBotItemSnoozed(item, now)) {
				wakeAt = Math.min(wakeAt ?? Infinity, item.snoozedUntil ?? Infinity);
			}
			// Bot の行の「あなたの番」と同じ式で選ぶ（件数が割れないように）
			if (!paradisBotItemWaitsForOwner(item, now)) {
				continue;
			}
			const input = paradisBotAskInput(bot, item);
			if (input !== undefined) {
				asks.push(input);
			}
		}
		const refused = this.humanAsk.sync(PARADIS_BOTS_ASK_OWNER, asks);
		if (refused > 0) {
			this.logService.warn(`[ParadisBots] ${refused} waiting question(s) did not fit the ask ledger`);
		}
		this.wakeScheduler.cancel();
		if (wakeAt !== undefined && Number.isFinite(wakeAt)) {
			// setTimeout の上限（約 24.8 日）を超える待ちは、上限で一度起きて数え直す
			this.wakeScheduler.schedule(Math.min(Math.max(wakeAt - now, 0) + 1, 2 ** 31 - 1));
		}
	}

	/** 「聞く・答える」の台帳から来た答えを、持ち主のコメントとして項目に書く。 */
	private onAnswerRequest(request: IParadisHumanAskAnswerRequest): void {
		if (request.owner !== PARADIS_BOTS_ASK_OWNER) {
			return;
		}
		void this.write(async () => {
			const id = paradisParseBotAskId(request.id);
			const item = id !== undefined ? this.getItem(id.uid) : undefined;
			const ask = item?.status === 'needs_you' ? item.ask : undefined;
			const comment = ask !== undefined && ask.eventId === id?.askEventId ? paradisBotAnswerComment(ask, request.answer) : undefined;
			if (item === undefined || ask === undefined || comment === undefined) {
				return { ok: false, code: 'item_changed', message: 'The question no longer waits.' };
			}
			// 順番は 保存 → 回答済みの知らせ → 待ちの一覧の知らせ直し。項目の台帳に書けた時点で回答済みにする
			// （Bot のペインへ届くのは待たない。待つと「聞く・答える」の台帳の時間切れに当たる）
			return this.applyOwner(paradisBotItemOwnerComment(this.items, item.uid, { text: comment.text, askEventId: ask.eventId, skipped: comment.skipped }, this.now()), () => {
				// 何も渡さなければ、台帳が依頼した場所と答えの要約を使う
				this.humanAsk.resolve(PARADIS_BOTS_ASK_OWNER, request.key);
			});
		}).then(result => {
			// 届かなかった。台帳は、まだ待っていれば待ちへ戻す
			if (!result.ok && !this._store.isDisposed) {
				this.humanAsk.reject(PARADIS_BOTS_ASK_OWNER, request.key, request.claim);
			}
		});
	}
}
