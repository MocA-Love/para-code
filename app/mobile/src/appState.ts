// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * アプリ全体で共有する MobileController と接続状態の Zustand ストア。
 * 画面（screens）はここから状態を購読し、コントローラ経由で操作する。
 */

import { AppState as RNAppState } from 'react-native';
import { create } from 'zustand';
import { decodePairingUri, deriveNotifyKey, toBase64, type Identity, type NotifyPayload, type PairingPayload } from '@para/protocol';
import { MobileController, MobileWarmLeaseControllerRegistry, PcUnreachableError, createEmptyStoreState, loadOrCreateIdentity, reserveOperationRun, revokeSelfOnRelay, type AgentActivityDetailMessage, type AgentChatState, type AgentMessageSendResult, type AgentQuestionAnswer, type AgentToolImage, type BrowserTargetsResult, type BrowserTargetsScope, type FsDocxResult, type FsFindResult, type FsMediaResult, type FsGrepResult, type FsHighlightResult, type FsHtmlImageResult, type FsListResult, type FsResolveLinkResult, type FsUploadResult, type FsPdfResult, type FsReadResult, type FsXlsxResult, type MobileDisposable, type MobileWarmLeaseController, type PcPushMessage, type ScmCommitFilesResult, type ScmCommitResult, type ScmDiffResult, type ScmLogResult, type ScmStatusResult, type ScmXlsxDiffResult, type SpaceDiskResult, type PresetDef, type PresetListResult, type PresetRunResult, type SpaceNoteResult, type SpaceNoteSetOptions, type StoreState, type SystemResourcesResult, type TermStreamEvent, type GithubUsageResult, type RateLimitsResult, type RtkSavingsResult, type UsageDashboardResult, type WorktreeCreateResult, type WorktreeFormResult } from './store.js';
import type { AgentShellOutput } from './agentShells.js';
import { releaseArchivedOnAttention } from './archivedAgents.js';
import { PcCapability, pcHasCapability, type UpdateTarget } from './pcCompat.js';
import type { PcDoNotDisturb } from './features/doNotDisturb/pcDoNotDisturb.js';
import type { HumanAskSummary } from './features/humanAsks/humanAsks.js';
import { DEFAULT_HOME_PREFERENCES, parseHomePreferences, type HomeListPreferences } from './homeSort.js';
import { nextPcAgentSources, summarizeAgentCounts, type PcAgentSource } from './pcAgentSources.js';
import { toolImageCache } from './agentToolImages.js';
import { PairingClient } from './pairingClient.js';
import {
	applyReportedPcName,
	loadActivePcId,
	loadPairedPcs,
	nextFallbackPcName,
	parseScopedKeys,
	sanitizePcName,
	deleteLegacyCredentials,
	savePairedPcs,
	saveActivePcId,
	scopedKeysFor,
	withScopedKeys,
	type PairedPc,
	type ScopedKeyRecord,
} from './pcs.js';
import type { ConnectionState, PairedCredentials } from './relayClient.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { setMobileDiagnosticCorrelationTag } from './mobileDiagnostics.js';
import { configureNotificationHandler, registerNotificationCategories, createAgentSendOutboxStore, createTerminalOperationOutboxStore, deleteLegacyNotifyKey, deleteNotifyKey, dismissPresentedNotifications, ensureNotificationPermission, getApnsDeviceToken, listPresentedNotifications, migrateLegacyTerminalOperationOutbox, persistNotifyKey, rnSocketFactory, secureKeyStore } from './platform.js';
import { notifyCollapseKey, selectSeenOnOpen } from './notificationTray.js';
import { TrayReconcileRequests, dismissTrayHandledByPc, presentCollapsedNotification, reconcileTrayWithState } from './notificationTraySync.js';
import { connectionActionForAppState, shouldRunForegroundWork } from './appLifecycle.js';
import { subscribeNetworkRevival } from './networkRevival.js';
import { shouldPresentNotifyBanner } from './notificationPolicy.js';
import { CONNECT_RESULT_WINDOW_MS, connectionHaptic, shouldKnockOnNotify } from './hapticEvents.js';
import { DISCONNECT_WARNING, haptic } from './haptics.js';
import { notifyPayloadSubtitle } from './notifyPresentation.js';
import { notifyCategoryIdentifier } from './notificationActions.js';
import { defaultTerminalPrefs, normalizeTerminalPrefs, type TerminalPrefs, type TerminalViewport } from './terminalViewport.js';
import { DEFAULT_CHAT_FONT_SIZE, loadChatFontSize, normalizeChatFontSize, saveChatFontSize, type ChatFontSize } from './chatTextScale.js';
import { EMPTY_HIDDEN_MODELS, loadHiddenModels, replayHiddenModelOps, saveHiddenModels, withModelHidden, type HiddenModelOp, type HiddenModels, type ModelVisibilityAgent } from './modelVisibility.js';
import { isTablet } from './hooks/useSizeClass.js';
import { MobileVoiceLifecycle, type VoiceDelivery } from './voiceLifecycle.js';
import { activateVoiceSession, appendVoiceStream, deactivateVoiceSession, endVoiceStream, enqueueVoiceClip, isVoiceSessionSupported, onVoiceSessionRemoteStop, startVoiceStream, voicePlaybackStats } from '../modules/para-voice-session/index.js';
import { appLinkMetrics } from './linkMetricsRuntime.js';
import { usePcListView } from './features/pc/pcListViewStore.js';
import { buildLastKnownSnapshot, openLastKnownSnapshot, sameLastKnownContent, type LastKnownPcSnapshot } from './lastKnownPcs.js';
import { lastKnownPcStorage, lastKnownPcWriter } from './lastKnownPcStore.js';
import { notifyDismissOutboxStorage } from './notifyDismissOutboxStore.js';
import { connectionLog } from './connectionLogStore.js';
import { BackgroundGrace, type BackgroundGraceTarget } from './backgroundGrace.js';
import type { DiagnosticPc } from './connectionDiagnostics.js';
import type { BrowserInput } from './browserKeys.js';
import type { RelayHost } from './relayHosts.js';
import { USAGE_MACHINE_ID_CAPABILITY } from './features/usage/usageAggregate.js';
import { forgetUsagePc } from './features/usage/usageCacheFile.js';
import { buildUsageTargets } from './features/usage/usageSources.js';
import { EMPTY_BROWSER_CURSORS } from './browserCursors.js';

/** 保存値を読み込む前に「モデルを選ぶ」で切り替えた操作。読み込み後は undefined（以後はそのまま保存する）。 */
let hiddenModelOpsBeforeLoad: HiddenModelOp[] | undefined = [];

/**
 * PC側とモバイル側の Sentry イベントを突き合わせる相関IDを設定する。
 * PC側と同じ規則（deviceId の SHA-256 先頭8桁）。生の deviceId は送らない。
 * 起動時だけでなくペアリング成立時にも呼ぶ（E2Eの版数不一致やハンドシェイク失敗は
 * まさに初回ペアリング直後に出るので、そのセッションで欠けていると突き合わせられない）。
 */
function applyPairingCorrelationTag(deviceId: string | undefined): void {
	// 相手がいなくなったら（最後のPCを解除した）タグも空にする。残すと、解除済みPCの
	// 識別子由来の値がその後の診断イベントに付き続ける。
	setMobileDiagnosticCorrelationTag(
		'para.pairing',
		deviceId !== undefined ? bytesToHex(sha256(new TextEncoder().encode(deviceId))).slice(0, 8) : '',
	);
}

/**
 * PC切り替えUI（ドロワーのPCカード/シート）が使う、ペアリング済みPC1台ぶんの見え方。
 * いま見ていないPCも接続を保っている限り件数まで分かるので、切り替える前に
 * 「どのPCで待たれているか」が見える。
 */
export interface PcSummary {
	readonly id: string;
	readonly name: string;
	/**
	 * 一覧の色分けに使う安定した値（PCの長期公開鍵から作る）。
	 * 並び順から決めると、台帳の順が入れ替わったときに同じPCの色が変わってしまう。
	 * 同じ名前を名乗るPCが2台あっても、色が違えば別物だと気づける。
	 */
	readonly hue: number;
	/** そのPCとのリレー接続の状態（いま見ているPC以外も接続を保つ設定なら 'online' になりうる）。 */
	readonly connection: ConnectionState;
	/** リレーの向こうでPara Codeが動いているか。 */
	readonly pcOnline: boolean;
	/** リレーがこの端末の資格を拒んだ（そのPCとは再ペアリングが必要）。 */
	readonly pairingRejected: boolean;
	/** そのPCと版が合わず、どちらかの更新が必要（`app` はこのアプリ、`pc` はPCのPara Code）。 */
	readonly updateRequired?: UpdateTarget | undefined;
	readonly workspaces: number;
	readonly terminals: number;
	/** 応答待ち（質問・承認）のエージェント数。 */
	readonly waiting: number;
	/**
	 * 実行中のエージェント数（アーカイブしたものは除く。数え方は `attentionCount.ts` の `countRunningAgents`）。
	 * 見ていない PC も、接続を保っていれば（`keepBackgroundPcs`）その PC の状態から数える。
	 */
	readonly running: number;
	/** 最後にPCがオンラインだと確認できた時刻（一度も繋がっていなければ undefined）。 */
	readonly lastOnlineAt: number | undefined;
	/**
	 * 前回受け取った一覧の要約（W2-25。スペース名と件数・状態だけ）。**表示専用**で、操作してよいかの
	 * 判断には使わない（件数・スペースの有無はいつも上の生きた値で決める）。
	 */
	readonly lastKnown?: LastKnownPcSnapshot | undefined;
	/**
	 * そのPCのバッテリー（ノートPCのみ。デスクトップや未対応の版では undefined）。
	 * 一覧の行に出すため、いま見ているPCだけでなく全PCぶんをここに載せる。
	 */
	readonly battery: { readonly level: number; readonly charging: boolean } | undefined;
	/** そのPCの機械を見分けるハッシュ（旧PCでは undefined）。SSH の接続先と同じ機械かを見分ける。 */
	readonly machineIdHash?: string | undefined;
	/**
	 * その PC がおやすみモードの遠隔の切り替えを受けられるか（`notify.dnd-remote.v1`。切断中は最後の広告）。
	 * 起動してから一度も State を受けていなければ undefined（分からない。「更新」の案内は出さない）。
	 */
	readonly remoteDoNotDisturb?: boolean | undefined;
	/** その PC のおやすみモード（PC から届いた最新値。未対応の PC・まだ届いていなければ undefined）。 */
	readonly doNotDisturb?: PcDoNotDisturb | undefined;
	/** その PC が要対応の台帳の 1 件（`human-ask.v1`）を出せるか。一度も State を受けていなければ undefined。 */
	readonly humanAskSupported?: boolean | undefined;
	/** 台帳の件数と印（`waiting` には既に足してある）。 */
	readonly humanAsks?: HumanAskSummary | undefined;
}

/** PC の CPU・メモリ・SSD の使用率（0〜100 の整数。取れていない項目は undefined）。 */
export interface PcResourceSummary {
	readonly cpu?: number | undefined;
	readonly memPercent?: number | undefined;
	readonly diskPercent?: number | undefined;
}

/** 使用量を PC を名指しして取るための要求（PC ごとのコントローラの使用量の口だけ）。 */
export type PcUsageRequester = Pick<MobileController, 'rateLimits' | 'usageDashboard' | 'rtkSavings' | 'githubUsage' | 'voiceUsage' | 'systemResources' | 'spaceDisk'>;

/** 使用量を取る先（PC 1台ぶん）。手元のウィンドウと、SSH の接続先のウィンドウ。 */
export interface PcUsageTarget {
	readonly pcId: string;
	/** この PC 自身（ローカル）の応答できるウィンドウ。無ければ undefined（PC の既定のウィンドウに任せる）。 */
	readonly localWindowId: number | undefined;
	/** SSH などの接続先（ホスト単位に束ね済み）。 */
	readonly remotes: readonly RelayHost[];
}

/**
 * ブラウザ画面を離れても最後のページを静止画と一緒に戻すための控え。`scopeKey`（`windowId:sourceId`）の
 * スペースのものだけ使う（別のスペースのページを、一覧が届く前に映し始めないため）。
 */
export interface BrowserSelection {
	readonly targetId: string;
	readonly url: string;
	readonly desktopEpoch: string;
	readonly scopeKey?: string;
}

interface AppState extends StoreState {
	ready: boolean;
	paired: boolean;
	/** ペアリング済みPCの一覧（台帳の順）。 */
	pcs: PcSummary[];
	/** いま画面が見ているPC。 */
	activePcId: string | undefined;
	/** 同じPCの再pairを含む active controller オブジェクトの交代世代。 */
	controllerRevision: number;
	/** windowId を指定すると、その接続先（ローカル/SSHリモート）へ warm lease を固定する。 */
	acquireUsageWarmLease(windowId?: number): MobileDisposable;
	acquireSpaceDiskWarmLease(): MobileDisposable;
	/**
	 * 見ていないPCとも接続を保つか。オフにすると、いま見ているPC以外は切断して
	 * プッシュ通知だけで様子を知る（モバイル回線の通信量を抑えたい人向け。既定はオン）。
	 */
	keepBackgroundPcs: boolean;
	setKeepBackgroundPcs(value: boolean): void;
	/**
	 * 見ていないPCからの通知をバナーで出すか（既定はオン）。オフでも通知一覧には残る。
	 * PC側の通知設定（notifyPrefs）とは別で、こちらは端末内の判断。
	 */
	notifyOtherPcs: boolean;
	setNotifyOtherPcs(value: boolean): void;
	/**
	 * 通知の「許可」「拒否」をアプリを開かずに送るか（既定はオン）。オフなら今までどおりアプリを開き、アプリのロックの後に
	 * 送る。端末内の設定（PC へは送らない）。
	 */
	answerFromNotifications: boolean;
	setAnswerFromNotifications(value: boolean): void;
	/** 見ているPCを切り替える。未知のIDは無視する。 */
	switchPc(id: string): void;
	/**
	 * 「PCを選ぶ」以外の目的のついでに起きる切り替え（通知タップ、他PCの使用量を開く等）。
	 * 切り替わったことを画面上部で知らせ、直前のPCへ戻れるようにする。
	 *
	 * 切り替えは見た目以上に大きい操作で、開いていたスペース・ターミナルの選択が外れる。
	 * ユーザーが自分で選んだのでなければ、戻る手段を必ず添える。
	 */
	switchPcWithReturn(id: string): void;
	/** PCの表示名を変える（以後PCから届く名前で上書きされない）。 */
	renamePc(id: string, name: string): Promise<void>;
	/** そのPCとのペアリングだけを解除する。 */
	removePc(id: string): Promise<void>;
	/**
	 * 通知タップなどで自動的にPCが切り替わったときの告知（画面上部のトースト）。
	 * `previousPcId` があれば「戻る」で元のPCへ帰れる。
	 */
	pcSwitchNotice: { readonly pcId: string; readonly name: string; readonly previousPcId: string | undefined } | undefined;
	dismissPcSwitchNotice(): void;
	/** ユーザーがホームの切断ボタンで明示的に切断した状態（自動再接続を抑止）。 */
	manualOffline: boolean;
	/** ユーザー操作で開始する、PCからの音声通知受信状態。 */
	voiceNotifications: {
		desired: boolean;
		status: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'unsupported' | 'error';
		error?: string;
	};
	startVoiceNotifications(): void;
	stopVoiceNotifications(): void;
	/** リレー接続を手動で切断する。 */
	disconnectRelay(): void;
	/** 手動切断後に接続し直す（未接続で固まっている場合の再接続にも使える）。 */
	connectRelay(): void;
	/** ワークスペースバーで選択中のワークスペースID（全画面で連動）。 */
	selectedWs: string | undefined;
	setSelectedWs(ws: string): void;
	/**
	 * 「接続先セグメント」(rtk/ccusage/rate limit) で選択中の接続先ID（`RelayHost.id`）。
	 * 4画面で共有する（`selectedWs` と同じ作法。永続化しない、PC切替・ペアリング解除で
	 * リセットする）。選んだ接続先が一覧から消えても自動で他へは移さない
	 * （別マシンの数字を同じUIで見せてしまう取り違えを避けるため）。
	 */
	selectedHostId: string | undefined;
	setSelectedHost(id: string): void;
	/**
	 * ホームのエージェント一覧を全ワークスペース横断で表示するか。falseの間はドロワーの
	 * 選択中ワークスペース（selectedWs）に絞り込む。既定はtrue（アプリ再起動時はここに戻る。
	 * AsyncStorage等へは永続化しない）。バックグラウンド復帰やタブ切替では維持される。
	 */
	homeShowAllWorkspaces: boolean;
	setHomeShowAllWorkspaces(value: boolean): void;
	/**
	 * ホーム一覧の並び替え・絞り込みの設定。見たい順序は人によって違うので選べるようにし、
	 * 端末へ保存して次回起動時も同じ見え方にする（判定は homeSort.ts）。
	 */
	homePreferences: HomeListPreferences;
	setHomePreferences(next: HomeListPreferences): void;
	/**
	 * iPadの2列で左の列（PCの画面）を隠しているか（`app/pc/[pcId]/_layout.tsx`）。狭い幅（iPhone、
	 * Split View/Slide Over）では意味を持たない。端末に保存し、次回起動時も同じ見え方にする。
	 */
	sidebarCollapsed: boolean;
	/** `persist: false` は保存しない（ブラウザの全画面の間だけ畳むときなど。強制終了しても次は元のまま）。 */
	setSidebarCollapsed(value: boolean, options?: { readonly persist?: boolean }): void;
	/** ターミナル画面で選択中の論理キー（ws切替時はリセット）。 */
	selectedTerminalKey: string | undefined;
	setSelectedTerminalKey(terminalKey: string | undefined): void;
	/** ブラウザ画面を離れても最後のtarget/URLを静止画と一緒に復元するためのUIキャッシュ。 */
	browserSelection: BrowserSelection | undefined;
	setBrowserSelection(selection: BrowserSelection | undefined): void;
	/**
	 * 通知設定（設定画面）。ここでオフにした種別と、PC操作中の抑制は「バナーを出さない」
	 * であって「届かない」ではない（抑制された通知もアプリ内の通知一覧には残る）。
	 * 3つともPC側へ同期し、鳴らすべきかの判断はPC側の `paradisNotifyDelivery.ts` が持つ
	 * （アプリ未起動時のプッシュを送るかどうかもそこで決まるため、PCが知っている必要がある）。
	 */
	/** `includeContent`: 通知に内容（最後の発言・承認の中身・質問文）を含めるか。PC へ同期し、本文は PC が決める。 */
	notifyPrefs: { agentDone: boolean; agentQuestion: boolean; suppressWhenPcFocused: boolean; includeContent: boolean };
	setNotifyPref(key: 'agentDone' | 'agentQuestion' | 'suppressWhenPcFocused' | 'includeContent', enabled: boolean): void;
	/**
	 * ターミナル表示の設定（設定 →「ターミナル」）。この端末の中だけの設定で、PCへは
	 * 送らない（PCが持つと複数台のスマホで奪い合いになる）。`matchPcWidth` を入れた
	 * ときだけ、いま見ているターミナルの寸法申告がPCへ届く。
	 */
	terminalPrefs: TerminalPrefs;
	setTerminalPref<K extends keyof TerminalPrefs>(key: K, value: TerminalPrefs[K]): void;
	/**
	 * 会話表示（エージェントのタブのチャット）の文字サイズ（設定 →「チャット UI」）。アプリ全体で1つで、
	 * PC やスペースごとには持たない。PCへは送らない。計算は `chatTextScale.ts`。
	 */
	chatFontSize: ChatFontSize;
	setChatFontSize(size: ChatFontSize): void;
	/**
	 * チャットの「モデルを選ぶ」に出さないモデルの id（エージェントごと）。アプリ全体で1つで、
	 * PC ごとには持たない。PCへは送らない。最後の1つを隠させない判定は画面側（一覧が要るため）。計算は `modelVisibility.ts`。
	 */
	hiddenModels: HiddenModels;
	setModelHidden(agent: ModelVisibilityAgent, id: string, hidden: boolean): void;
	/**
	 * ターミナル画面が実測した「読める寸法」をPCへ申告する（PTYをこの寸法へ寄せてもらう）。
	 * `undefined` で申告を取り下げる（画面を離れた・設定オフ）。
	 */
	setTerminalViewport(viewport: TerminalViewport | undefined): void;
	/**
	 * いま開いているエージェント画面のターミナルキー。その画面を見ている間は同じエージェントの
	 * 通知バナーを出さない（画面に出ている内容をバナーで被せないため）。
	 */
	viewingTerminalKey: string | undefined;
	setViewingTerminalKey(terminalKey: string | undefined): void;
	/** 通知一覧を全消去する（通知一覧画面のクリアボタン）。 */
	/** `pcId` を渡すとその PC の通知を消す（省略時は見ている PC）。 */
	clearNotifications(pcId?: string): void;
	/** 通知一覧から単一項目を消す（項目タップで遷移した時）。他端末の一覧にも同期される。 */
	/** `pcId` を渡すとその PC の通知を消す（省略時は見ている PC。通知の一覧はほかの PC の通知も並べる）。 */
	dismissNotification(id: string, pcId?: string): void;
	/**
	 * その PC の通知を、この端末で見た（バナーのタップで開いた・通知のボタンで答えた。Q241 A）。ほかの端末からも消える。
	 * 完了・エラーか、答えた許可・質問だけを渡すこと。`pcId` が無ければいま見ている PC。
	 */
	markNotificationSeen(pcId: string | undefined, id: string): void;
	/** いま見ている PC のそのエージェントのトークを開いた。完了・エラーの通知を見たことにする（Q241 A）。 */
	markAgentNotificationsSeen(terminalKey: string): void;
	/**
	 * Codex の非同期の質問を「答えずに閉じる」で閉じた: その質問の通知（`interactionIds`）を見たことにし、ほかの端末と
	 * この端末の通知センターからも消す。
	 */
	markAsyncQuestionNotificationsSeen(terminalKey: string, interactionIds: readonly string[]): void;
	/** 初期化（起動時に1回）。identityをロードし、資格情報があれば接続する。 */
	init(): Promise<void>;
	/** QRから読み取ったURIでペアリングする。SAS表示はonSasで受ける。成立したPCへ切り替わる。 */
	pairFromUri(uri: string, deviceName: string, onSas: (code: string) => void): Promise<void>;
	/** 進行中のペアリングを中断する（ペアリング画面から離脱したとき等）。 */
	cancelPairing(): void;
	/** すべてのPCとのペアリングを解除する（リレー上の資格情報も失効させ、ローカルの保存分も削除する）。 */
	unpair(): Promise<void>;
	discardUnknownTerminalOperations(): Promise<boolean>;
	attachTerminal(terminalKey: string): void;
	detachTerminal(terminalKey: string): void;
	/** ターミナル名を変更する（PC側の実インスタンスにも反映され、他端末にも同期される）。 */
	renameTerminal(terminalKey: string, title: string): void;
	/** ターミナルを削除する（PC側の実インスタンスも閉じる。呼び出し側で確認済みの前提）。 */
	closeTerminal(terminalKey: string): void;
	/** エージェントの「レビュー」状態を確認済みにする（ステータスバッジのポップオーバーから）。 */
	/** 確認済みを PC へ送る（送る列に載せられなかったら false）。 */
	ackAgentStatus(terminalKey: string): Promise<boolean>;
	/**
	 * ピン留め状態（キーは pinKeyForTerminal 参照）。モバイル端末ローカルのみの状態で、
	 * PCへは同期しない（ホーム一覧の並び順の好みなのでPC側に対応概念が無いため）。
	 */
	pinnedKeys: Set<string>;
	togglePin(key: string): void;
	/**
	 * アーカイブ状態（キーは pinKeyForTerminal 参照）。ピン留めと同じくこの端末ローカルのみで、
	 * PCへは同期しない。ホーム一覧から外すだけで、PC側のターミナルはそのまま動き続ける。
	 * 質問・応答待ちになったエージェントは自動で解除される（releaseArchivedOnAttention）。
	 */
	archivedKeys: Set<string>;
	setArchived(key: string, archived: boolean): void;
	/**
	 * コマンドプリセットのうち、この端末では一覧に出さないもの（キーは PresetDef.key）。
	 * ピン留めと同じくこの端末ローカルのみで、PCへは同期しない（複数のスマホや iPad で
	 * 取り合いになるため。プリセットの定義そのものはPC側でしか編集できない）。
	 */
	presetHiddenKeys: Set<string>;
	setPresetHidden(key: string, hidden: boolean): void;
	/**
	 * 実行してよいと一度言ったプリセットの鍵（presetApprovalKey ＝ key とPCが出した署名）。
	 * PC側の autoRun と同じ流儀で、初回だけ内容を見せて確認し、コマンドや作業ディレクトリが
	 * 書き換わったらもう一度確認する。**コマンド本文はここに残さない**（署名だけで足りる）。
	 */
	presetApprovedSignatures: Set<string>;
	approvePreset(signature: string): void;
	/**
	 * コンポーザーの下書き（キーは pinKeyForTerminal 等のエージェント/ターミナル単位の一意ID）。
	 * 画面遷移で入力中テキストが消えないようメモリ上に退避する。キーごとに分離されるため
	 * 別のエージェントの入力欄には表示されない。端末ローカルのみでPC・他端末へは同期せず、
	 * AsyncStorage等へも永続化しない（アプリ再起動で消える）。
	 */
	agentDrafts: Record<string, string>;
	/** 下書きを更新する（空文字を渡すとそのキーの下書きを消す）。 */
	setAgentDraft(key: string, text: string): void;
	/** 下書きを消す（送信完了時など）。 */
	clearAgentDraft(key: string): void;
	/** ターミナル同期ストリームの購読（購読時にリプレイキャッシュを同期再生）。 */
	subscribeTerminal(terminalKey: string, listener: (ev: TermStreamEvent) => void): () => void;
	sendInput(terminalKey: string, data: string): Promise<boolean>;
	sendLiveInput(terminalKey: string, data: string): boolean;
	/** 打鍵をアウトボックスへ積まずに送る（つながっていなければ送らずに false。Q144 A）。 */
	sendLiveKeys(terminalKey: string, data: string): Promise<boolean>;
	/** 矢印キーを {@link sendLiveKeys} と同じく積まずに送る。 */
	sendLiveArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left'): Promise<boolean>;
	/** TUI上のスワイプによるスクロール（送れなくても再試行しない）。 */
	scrollTerminal(terminalKey: string, dir: 'up' | 'down', lines: number): void;
	/** 矢印キーをセマンティック名で送る（PC側が端末モードに合わせてエンコードする）。 */
	sendArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left'): void;
	/** テキスト入力を送る（PC側でbracketed paste対応。execute=trueで実行）。 */
	sendTextInput(terminalKey: string, text: string, execute: boolean): Promise<boolean>;
	/** `sendId` は預かった送信の id（PC は同じ id を二度送らない。W2-29）。 */
	sendAgentMessage(terminalKey: string, text: string, sendId?: string): Promise<AgentMessageSendResult>;
	answerAgentQuestion(terminalKey: string, interactionId: string, answers: readonly AgentQuestionAnswer[]): Promise<AgentMessageSendResult>;
	/** 「質問に答えずに話す」（`agent.question.chat.v1`）。`response` が無ければ途中までの回答を添えて取り下げる。 */
	clarifyAgentQuestion(terminalKey: string, interactionId: string, response: string | undefined, answers: readonly (AgentQuestionAnswer | null)[]): Promise<AgentMessageSendResult>;
	/** `denyMessage`: 拒否に添える指示（`agent.approval.detail.v1`。承認の `answerVia: 'mod'` のときだけ）。 */
	answerAgentApproval(terminalKey: string, interactionId: string, choice: string, option?: { readonly label: string; readonly promptHash?: string }, denyMessage?: string, plain?: boolean): Promise<AgentMessageSendResult>;
	updateClaudeSetting(terminalKey: string, setting: 'model' | 'effort', value: string): Promise<AgentMessageSendResult>;
	/** agent チャネルの新しい種類の要求（`MobileController.requestAgentReply`）。 */
	requestAgentReply(terminalKey: string, body: { readonly t: string; readonly [key: string]: unknown }, replyType: string, timeoutMs?: number): Promise<Record<string, unknown>>;
	requestAgentActivityDetail(terminalKey: string, activityId: string): Promise<AgentActivityDetailMessage[]>;
	requestAgentToolFullText(terminalKey: string, rev: number): Promise<string>;
	requestAgentToolImage(terminalKey: string, rev: number, index: number): Promise<AgentToolImage>;
	/** バックグラウンドのシェルの出力の末尾（agent.shells.v1）。 */
	requestAgentShellOutput(terminalKey: string, shellIds: readonly string[], lines: number): Promise<{ readonly outputs: ReadonlyMap<string, AgentShellOutput>; readonly readAt?: number }>;
	/** バックグラウンドのシェルを止める（Claude Mods の TaskStop。agent.shells.v1）。 */
	stopAgentShell(terminalKey: string, shellId: string): Promise<AgentMessageSendResult>;
	createTerminal(ws?: string): void;
	attachAgent(terminalKey: string): void;
	detachAgent(terminalKey: string): void;
	refreshAgent(terminalKey: string): void;
	requestAgentModelCatalog(terminalKey: string): void;
	/** スラッシュコマンドの一覧を PC へ求める。求められなかったら false（送信を一覧待ちで止めない）。 */
	requestAgentCommandCatalog(terminalKey: string): boolean;
	/** 受け付けた後で断られたスラッシュコマンドを、入力欄が受け取った。 */
	clearAgentSlashRejection(terminalKey: string, requestId: string): void;
	/** PC で開いている画面（`/config` など）を Esc で閉じる（agent.panel.v1）。 */
	closeAgentPanel(terminalKey: string): Promise<AgentMessageSendResult>;
	updateAgentSettings(terminalKey: string, model: string, effort: string): void;
	scmStatus(ws: string): Promise<ScmStatusResult>;
	scmDiff(ws: string, path?: string, staged?: boolean): Promise<ScmDiffResult>;
	scmCommit(ws: string, message: string, all: boolean): Promise<ScmCommitResult>;
	scmLog(ws: string, opts?: { limit?: number; skip?: number }): Promise<ScmLogResult>;
	scmCommitFiles(ws: string, hash: string): Promise<ScmCommitFilesResult>;
	/** worktree（スペース）作成フォームの材料。 */
	worktreeForm(options?: { agentsOnly?: boolean; ws?: string }): Promise<WorktreeFormResult>;
	/** worktree（スペース）を作成する（PC版の作成ダイアログと同じ処理がPC側で走る）。 */
	createWorktree(opts: { repo: string; name?: string; branch?: string; base?: string; prompt?: string; agent?: string; model?: string; effort?: string; permission?: string; runSetup?: boolean }): Promise<WorktreeCreateResult>;
	/** 既存ワークスペースで新しいターミナルを作ってエージェントCLIを起動する（ホームの＋ボタン）。 */
	launchAgent(opts: { ws: string; agent: string; prompt?: string; model?: string; effort?: string; permission?: string }): Promise<void>;
	/** そのスペースで使えるコマンドプリセット一覧（PC版のピン留めボタンと同じ定義）。 */
	presetList(ws: string): Promise<PresetListResult>;
	/**
	 * コマンドプリセットを実行する（PC側は必ず新しいターミナルを作る）。
	 * signature は一覧で受け取った承認署名。PCが実行の直前に作り直して突き合わせるので、
	 * 手元で確認したあとに定義が書き換わっていれば実行されない。
	 */
	presetRun(ws: string, key: string, signature: string, confirmed?: boolean): Promise<PresetRunResult>;
	/** スペースのメモ本文（PC版 Workspaces ビュー下部のメモ欄と同じ内容）。 */
	noteGet(ws: string): Promise<SpaceNoteResult>;
	/** スペースのメモ本文を更新する。 */
	/** `pcId` を渡すと、その PC が見ている PC でなければ書かずに断る（書き始めた PC 以外へ書かない）。 */
	noteSet(ws: string, text: string, options?: SpaceNoteSetOptions, pcId?: string): Promise<SpaceNoteResult>;
	fsList(ws: string, path: string): Promise<FsListResult>;
	fsResolveLink(ws: string, path: string): Promise<FsResolveLinkResult>;
	/** `htmlImages` を立てると、PC が対応していれば HTML の埋め込み画像を抜いた本文を返す（{@link FsReadResult.htmlImages}）。 */
	fsRead(ws: string, path: string, highlight?: boolean, htmlImages?: boolean): Promise<FsReadResult>;
	/** HTML から抜いた画像を 1 枚取り寄せる（fs.html-images.v1）。 */
	fsHtmlImage(ws: string, path: string, token: string, index: number): Promise<FsHtmlImageResult>;
	fsXlsx(ws: string, path: string, sheet?: number): Promise<FsXlsxResult>;
	fsPdf(ws: string, path: string): Promise<FsPdfResult>;
	fsDocx(ws: string, path: string): Promise<FsDocxResult>;
	fsMedia(ws: string, path: string): Promise<FsMediaResult>;
	/** `dir` はフォルダで絞るとき（fs.find-dir.v1 の PC だけ）。 */
	fsFind(ws: string, query: string, dir?: string): Promise<FsFindResult>;
	fsGrep(ws: string, query: string, dir?: string): Promise<FsGrepResult>;
	/** `ws` を渡すとそのスペースの PC 画面（SSH 接続中なら接続先）の置き場へ上げる。 */
	fsUpload(name: string, dataBase64: string, ws?: string): Promise<FsUploadResult>;
	/** コード断片のシンタックスハイライト（PCの現行テーマ）。 */
	fsHighlight(text: string, lang?: string): Promise<FsHighlightResult>;
	scmXlsxDiff(ws: string, path: string): Promise<ScmXlsxDiffResult>;
	/**
	 * ccusage 使用量ダッシュボード。bypassCache=true で shared process 側の TTL キャッシュを無視して再取得する。
	 * windowId を指定すると、その接続先（ローカル/SSHリモート）で取得した値を返す（「接続先セグメント」向け）。
	 */
	usageDashboard(bypassCache?: boolean, windowId?: number): Promise<UsageDashboardResult>;
	/** RTK(Rust Token Killer)の節約状況。bypassCache/windowId の意味は usageDashboard と同じ。 */
	rtkSavings(bypassCache?: boolean, windowId?: number): Promise<RtkSavingsResult>;
	/** Rate Limit(AIリミット)スナップショット。bypassCache/windowId の意味は usageDashboard と同じ。 */
	rateLimits(bypassCache?: boolean, windowId?: number, claudeHost?: boolean): Promise<RateLimitsResult>;
	/** GitHub API利用状況。bypassCache の意味は usageDashboard と同じ。 */
	githubUsage(bypassCache?: boolean): Promise<GithubUsageResult>;
	/** PC本体のリソース内訳（「システム」画面）。bypassCache の意味は usageDashboard と同じ。 */
	systemResources(bypassCache?: boolean): Promise<SystemResourcesResult>;
	/**
	 * スペースごとのディスク使用量（「システム」画面のボリューム内訳）。
	 * PC側が1時間ごとに測っておくので通常は即座に返る。bypassCache は測り直しで数十秒〜数分かかる。
	 */
	spaceDisk(bypassCache?: boolean): Promise<SpaceDiskResult>;
	/**
	 * 使用量の要求を、いま見ていない PC も含めて PC を名指しして送る口（全 PC の合計用）。
	 * 見ていない PC も接続を保っていれば（`keepBackgroundPcs`）そのまま届く。ペアリングに無い PC なら undefined。
	 */
	usageRequesterFor(pcId: string): PcUsageRequester | undefined;
	/**
	 * その PC から最後に届いた状態（いま見ていない PC も、接続を保っていれば入る）。購読はしない。
	 * 通知の一覧で、通知の PC の中に行き先があるかを確かめるのに使う。State を受けていなければ undefined。
	 */
	pcWorkspaceFor(pcId: string): StoreState['workspace'];
	/** 使用量を取る先（ペアリング済みの全 PC の、手元のウィンドウと SSH の接続先）。台帳の順。 */
	usageTargets(): PcUsageTarget[];
	/** `scope` を渡すと、`browser.space.v1` の PC にはそのスペースのページだけを頼む。 */
	browserTargets(scope?: BrowserTargetsScope): Promise<BrowserTargetsResult>;
	/** `scope` を渡すと、`browser.space.v1` の PC はそのスペースのページでなければ断る。 */
	browserStart(targetId: string, scope?: BrowserTargetsScope): Promise<void>;
	/** keepFrame=true で最後のフレームを残したまま停止する（タブblur時の一時停止用）。 */
	browserStop(keepFrame?: boolean): Promise<void>;
	browserInput(input: BrowserInput): void;
	/**
	 * WebRTCミラー表示中にJPEGフレームの受信処理を止める（フルパース前に読み捨てて
	 * JSスレッド飽和を防ぐ。PC側はフォールバック用にJPEGを送り続けている）。
	 */
	setJpegFramesSuspended(suspended: boolean): void;
	/** WebRTCミラーのシグナリング（webrtcMirror.ts が使う。sid はセッション識別子）。 */
	webrtcOffer(targetId: string, sdp: string, sid: string): Promise<{ sdp?: string }>;
	webrtcSendIce(candidate: object, sid: string): void;
	webrtcStop(sid: string): void;
	setWebrtcIceHandler(sid: string, handler: (candidate: object) => void): void;
	/** sid が現在登録中のハンドラと一致する場合のみ解除する（旧世代のcleanupが現行を消さないため）。 */
	clearWebrtcIceHandler(sid: string): void;
	/** 音声通知（PCが作ったMP3のリレー配信）の購読制御。 */
	voiceSubscribe(sid: string): Promise<{ ok?: boolean }>;
	voiceUnsubscribe(sid: string): void;
	setVoiceClipHandler(sid: string, handler: (delivery: VoiceDelivery) => void): void;
	/** sid が現在登録中のハンドラと一致する場合のみ解除する。 */
	clearVoiceClipHandler(sid: string): void;
	fetchTurnIceServers(): Promise<object[]>;
}

let identity: Identity | undefined;
/** 進行中のペアリングクライアント（cancelPairing で中断するため保持）。 */
let pairing: PairingClient | undefined;

/**
 * ペアリング済みPC1台ぶんの実行時の持ち物。
 *
 * `controller` はPCごとに独立していて、いま見ていないPCのぶんも（設定が許す限り）繋いだままにする。
 * 見ていないPCの `state` はストアへ流さず、ここに退避しておく。切り替えたときに、そのPCの
 * 現在の状態をそのまま画面へ載せ替えられるようにするため。
 */
interface PcRuntime {
	pc: PairedPc;
	readonly controller: MobileController;
	/** そのコントローラが最後に報告した状態（アクティブなら画面と同じ内容）。 */
	state: StoreState;
	lastOnlineAt: number | undefined;
	/** 前回の一覧の要約（W2-25。起動時にファイルから読み、State を受けるたびに作り直す）。 */
	lastKnown: LastKnownPcSnapshot | undefined;
	/**
	 * 一度でも connect() を呼んだか。コントローラは初回だけ資格情報を渡す必要があり
	 * （以後は自分で覚えている）、繋ぎ直しは reconnect() で行う。
	 */
	started: boolean;
	/** そのPCで書きかけだったコンポーザーの下書き（切り替えて戻ったときに復元する）。 */
	drafts: Record<string, string>;
}

/** deviceId → 実行時。台帳の順序は `pcOrder` が持つ（Mapの挿入順に依存しない）。 */
const runtimes = new Map<string, PcRuntime>();
let pcOrder: string[] = [];
let activePcId: string | undefined;
/**
 * いま見ているPCのコントローラ。画面から呼ぶ操作はすべてこれを通す
 * （切り替えのたびに付け替えるので、各アクションは常にアクティブなPCへ届く）。
 */
let controller: MobileController | undefined;

/** `onPcMessage` の購読。コントローラの作り直し・PC の切り替えで付け替えるため、ここで持つ。 */
interface PcMessageSubscription {
	/** 名指しした PC。`undefined` ならいま見ている PC に付いて行く。 */
	readonly pcId: string | undefined;
	readonly channel: 'scm' | 'fs';
	readonly listener: (message: PcPushMessage) => void;
	attached: { readonly controller: MobileController; readonly disposable: MobileDisposable } | undefined;
}

const pcMessageSubscriptions = new Set<PcMessageSubscription>();

/** active controller と Zustand へ公開する revision を同じ遷移で更新する appState 境界。 */
export class MobileWarmLeaseAppStateBridge<T extends MobileWarmLeaseController = MobileWarmLeaseController> {
	private controller: T | undefined;
	private readonly controllers = new MobileWarmLeaseControllerRegistry();

	replace(next: T | undefined): { readonly controller: T | undefined; readonly controllerRevision: number } {
		if (this.controller !== next) {
			this.controllers.replace(next);
			this.controller = next;
		}
		return { controller: this.controller, controllerRevision: this.controllers.revision };
	}

	acquireUsageWarmLease(windowId?: number): MobileDisposable {
		return this.controllers.acquire('ccusage', windowId);
	}

	acquireSpaceDiskWarmLease(): MobileDisposable {
		return this.controllers.acquire('spaceDisk');
	}
}

const warmLeaseAppState = new MobileWarmLeaseAppStateBridge<MobileController>();

function replaceActiveController(next: MobileController | undefined): number {
	const transition = warmLeaseAppState.replace(next);
	controller = transition.controller;
	// pcId を省いた購読（いま見ている PC）を新しい PC のコントローラへ付け替える。
	attachPcMessageSubscriptions(subscription => subscription.pcId === undefined, controller);
	attachRexSubscription(controller);
	return transition.controllerRevision;
}
/** ピン留め・アーカイブのPC別記録（保存形はPC ID → キー配列）。 */
let pinnedRecord: ScopedKeyRecord = {};
let archivedRecord: ScopedKeyRecord = {};
/** アーカイブの印が無い PC の値（毎回新しい配列を作らない）。 */
const NO_KEYS: readonly string[] = [];

/**
 * コマンドプリセットの「一覧に出さないもの」と「実行を承認済みのもの」のPC別記録。
 * プリセットの定義はPCごとに違うので、ピン留めと同じくPC IDで分ける。
 */
let presetHiddenRecord: ScopedKeyRecord = {};
let presetApprovedRecord: ScopedKeyRecord = {};
/**
 * このアプリ起動ぶんのターミナル操作の世代（init で1つ予約する）。
 * あとから足したPCのコントローラにも同じ値を渡す（操作IDはコントローラごとの
 * ランダムな接頭辞を持つので、PCをまたいで衝突しない）。
 */
let currentOperationRun = 1;

function summarizeRuntime(runtime: PcRuntime): PcSummary {
	const workspace = runtime.state.workspace;
	// 件数の数え方（要対応・実行中）は pcAgentSources.ts の純関数に置く（単体テストのため）。
	const counts = summarizeAgentCounts(workspace?.terminals, archivedRecord[runtime.pc.id] ?? NO_KEYS);
	const humanAskSupported = workspace === undefined ? undefined : pcHasCapability(workspace, PcCapability.HumanAsk);
	return {
		id: runtime.pc.id,
		name: runtime.pc.name,
		hue: pcHue(runtime.pc),
		connection: runtime.state.connection,
		pcOnline: runtime.state.pcOnline,
		pairingRejected: runtime.state.pairingRejected,
		updateRequired: runtime.state.updateRequired,
		workspaces: workspace?.workspaces.length ?? 0,
		terminals: counts.terminals,
		// 要対応の数え方はタブのバッジ・ドロワーと同じ（`attentionCount.ts`）。
		// 台帳の 1 件（ボード・Bot・ask_human）も要対応に数える（`human-ask.v1` の PC だけ）
		waiting: counts.waiting + (humanAskSupported ? workspace?.humanAsks?.count ?? 0 : 0),
		running: counts.running,
		// 起動直後でまだ繋がっていなければ、前回の一覧を受け取った時刻を最後の接続として出す。
		lastOnlineAt: runtime.lastOnlineAt ?? runtime.lastKnown?.savedAt,
		lastKnown: runtime.lastKnown,
		battery: workspace?.battery,
		// 機械のハッシュでの重複の排除は、それを広告する PC だけ（無い PC は別の機械として扱う）。
		machineIdHash: pcHasCapability(workspace, USAGE_MACHINE_ID_CAPABILITY) ? workspace?.machineIdHash : undefined,
		remoteDoNotDisturb: workspace === undefined ? undefined : pcHasCapability(workspace, PcCapability.NotifyDoNotDisturbRemote),
		doNotDisturb: workspace?.doNotDisturb,
		humanAskSupported,
		humanAsks: humanAskSupported ? workspace?.humanAsks : undefined,
	};
}

/** desktop state の CPU・メモリ・SSD を、一覧に載せる整数の % にする。 */
function summarizeResources(resources: WorkspaceResources | undefined): PcResourceSummary | undefined {
	if (resources === undefined) {
		return undefined;
	}
	const round = (value: number | undefined) => (value !== undefined && Number.isFinite(value) ? Math.round(Math.min(100, Math.max(0, value))) : undefined);
	return {
		cpu: round(resources.cpu),
		memPercent: resources.memTotal > 0 ? round((resources.memUsed / resources.memTotal) * 100) : undefined,
		diskPercent: resources.diskTotal !== undefined && resources.diskFree !== undefined && resources.diskTotal > 0
			? round(((resources.diskTotal - resources.diskFree) / resources.diskTotal) * 100)
			: undefined,
	};
}

type WorkspaceResources = NonNullable<NonNullable<StoreState['workspace']>['resources']>;

/**
 * PC ごとの CPU・メモリ・SSD（整数の %）。使用量の画面だけが読む（`usePcResources`）。
 * `PcSummary` に載せると、一覧を購読するすべての画面とライブアクティビティが CPU の揺れのたびに配り直されるため、
 * 別の入れ物にしている。PC の一覧を作り直すたび（{@link pcSummaries}）に、中身が変わったときだけ更新する。
 */
export const usePcResources = create<{ readonly byPc: Readonly<Record<string, PcResourceSummary>> }>(() => ({ byPc: {} }));

function publishPcResources(): void {
	const next: Record<string, PcResourceSummary> = {};
	for (const id of pcOrder) {
		const summary = summarizeResources(runtimes.get(id)?.state.workspace?.resources);
		if (summary !== undefined) {
			next[id] = summary;
		}
	}
	const current = usePcResources.getState().byPc;
	const same = Object.keys(next).length === Object.keys(current).length && Object.entries(next).every(([id, value]) => {
		const before = current[id];
		return before !== undefined && before.cpu === value.cpu && before.memPercent === value.memPercent && before.diskPercent === value.diskPercent;
	});
	if (!same) {
		usePcResources.setState({ byPc: next });
	}
}

export type { PcAgentSource } from './pcAgentSources.js';

/**
 * PC ごとのターミナルとスペース。**いま見ていない PC のぶんも入る**（接続を保っている間）。
 * 画面の状態（`useAppStore` の `workspace`）は見ている PC だけなので、PC をまたいで行を出す画面はここを読む。
 * `PcSummary` に載せると一覧を購読するすべての画面が State のたびに配り直されるため、別の入れ物にしている。
 * PC の一覧を作り直すたび（{@link pcSummaries}）に、どれかの参照が変わったときだけ更新する（`nextPcAgentSources`）。
 * State（workspace）を受けていない PC は入らない。
 */
export const usePcAgentSources = create<{ readonly byPc: Readonly<Record<string, PcAgentSource>> }>(() => ({ byPc: {} }));

/**
 * PC ごとの通知の一覧。**いま見ていない PC のぶんも入る**（接続を保っている間に届いたもの）。
 * 画面の状態（`useAppStore` の `notifications`）は見ている PC だけなので、通知の一覧の画面はここも読んで
 * 全部の PC の通知を並べる。参照が変わった PC だけを差し替える。
 */
export const usePcNotifications = create<{ readonly byPc: Readonly<Record<string, readonly NotifyPayload[]>> }>(() => ({ byPc: {} }));

function publishPcNotifications(pcId: string, notifications: readonly NotifyPayload[] | undefined): void {
	const current = usePcNotifications.getState().byPc;
	if (current[pcId] === notifications) {
		return;
	}
	const next = { ...current };
	if (notifications === undefined) {
		delete next[pcId];
	} else {
		next[pcId] = notifications;
	}
	usePcNotifications.setState({ byPc: next });
}

function publishPcAgentSources(): void {
	const current = usePcAgentSources.getState().byPc;
	const next = nextPcAgentSources(current, pcOrder.map(id => ({
		id,
		workspace: runtimes.get(id)?.state.workspace,
		archived: archivedRecord[id] ?? NO_KEYS,
	})));
	if (next !== current) {
		usePcAgentSources.setState({ byPc: next });
	}
}

/** PCの長期公開鍵から色を決める（並び順に依存しない、そのPC固有の値）。 */
function pcHue(pc: PairedPc): number {
	let hash = 0;
	for (const byte of pc.creds.pcPublicKey) {
		hash = (hash * 31 + byte) >>> 0;
	}
	return hash;
}

function isLive(summary: PcSummary): boolean {
	return summary.connection === 'online' && summary.pcOnline;
}

function sameSummary(a: PcSummary, b: PcSummary): boolean {
	return a.id === b.id && a.name === b.name && a.hue === b.hue && a.connection === b.connection && a.pcOnline === b.pcOnline
		&& a.pairingRejected === b.pairingRejected && a.updateRequired === b.updateRequired
		&& a.workspaces === b.workspaces && a.terminals === b.terminals && a.waiting === b.waiting && a.running === b.running
		// つながっている間は lastOnlineAt を比べない（State が届くたびに進むので、比べると一覧が毎回作り直される）。
		// 読むのは切れているときの表示だけで、切れたときは connection・pcOnline が変わって作り直される
		&& (isLive(b) || a.lastOnlineAt === b.lastOnlineAt) && a.lastKnown === b.lastKnown
		// battery はオブジェクトなので中身で比べる（参照比較だと毎回「変わった」ことになり、
		// 一覧を購読しているUIとLive Activityの同期が状態更新のたびに走ってしまう）。
		&& a.battery?.level === b.battery?.level && a.battery?.charging === b.battery?.charging
		&& a.machineIdHash === b.machineIdHash
		&& a.remoteDoNotDisturb === b.remoteDoNotDisturb
		&& a.doNotDisturb?.enabled === b.doNotDisturb?.enabled && a.doNotDisturb?.until === b.doNotDisturb?.until
		&& a.humanAskSupported === b.humanAskSupported && a.humanAsks?.signature === b.humanAsks?.signature && a.humanAsks?.count === b.humanAsks?.count;
}

/**
 * 直前に配ったPC一覧。**中身が変わっていなければ同じ配列を返す**ためのキャッシュ。
 * PCからの状態は実行中で最大10Hz届き、接続中のPCの台数ぶん重なる。毎回新しい配列を
 * 配ると、一覧を購読しているUIとLive Activityの同期がその頻度で走ってしまう。
 */
let lastSummaries: PcSummary[] = [];

function pcSummaries(): PcSummary[] {
	publishPcResources();
	publishPcAgentSources();
	const next = pcOrder
		.map(id => runtimes.get(id))
		.filter((runtime): runtime is PcRuntime => runtime !== undefined)
		.map(summarizeRuntime);
	if (next.length === lastSummaries.length && next.every((summary, index) => sameSummary(summary, lastSummaries[index]!))) {
		return lastSummaries;
	}
	lastSummaries = next;
	return next;
}

function pairedPcs(): PairedPc[] {
	return pcOrder
		.map(id => runtimes.get(id)?.pc)
		.filter((pc): pc is PairedPc => pc !== undefined);
}

function persistPcs(): void {
	savePairedPcs(secureKeyStore, pairedPcs()).catch(err => console.warn('[appState] failed to save paired PCs', err));
}
/** init() の二重実行防止（Fast Refresh 等での再マウント対策）。同期的に立てて async 再入も弾く。 */
let initStarted = false;
/** 通知設定の再送subscribeの多重登録防止（init()失敗リトライ対策）。 */
let prefsSyncSubscribed = false;
/**
 * ネイティブの音声セッション操作を直列化するチェーン。
 * Expo の AsyncFunction は呼び出しごとに並行実行されるため、停止直後に再開すると
 * 後着した deactivate がセッションを畳んでしまう（JSの呼び出し順は保証にならない）。
 */
let voiceNativeChain: Promise<void> = Promise.resolve();
/** 接続復帰で購読を送り直す購読の多重登録防止。 */
let voiceResubscribeSubscribed = false;
/** 回線の変化の購読の多重登録防止（init()失敗リトライ対策）。 */
let networkRevivalSubscribed = false;
/** 前面・背面の切り替え（RNAppState）の購読を付けたか。 */
let appStateSubscribed = false;
let connectionHeartbeat: ReturnType<typeof setInterval> | undefined;

function stopConnectionHeartbeat(): void {
	if (connectionHeartbeat !== undefined) {
		clearInterval(connectionHeartbeat);
		connectionHeartbeat = undefined;
	}
}

function startConnectionHeartbeat(): void {
	stopConnectionHeartbeat();
	connectionHeartbeat = setInterval(() => {
		if (useAppStore.getState().manualOffline) {
			return;
		}
		for (const runtime of connectedRuntimes()) {
			// いま見ているPCは、繋がっていなければ即座に張り直す（画面が待っているため）。
			// 見ていないPCは「繋がっているつもりなのに死んでいる」場合の確認だけにとどめ、
			// 未接続なら再接続クライアント自身のバックオフに任せる。全台を毎回叩き起こすと、
			// 到達できないPCへ25秒ごとに接続を試み続けることになる。
			if (runtime.pc.id === activePcId || runtime.state.connection === 'online') {
				runtime.controller.ensureConnected(true);
			}
		}
	}, 25_000);
}

/**
 * ワークスペースを指定する操作の前に、そのIDがいま見ているPCのものか確かめる。
 *
 * ワークスペースIDは `<ウィンドウ番号>:<リポジトリのパス由来のID>` なので、同じリポジトリを
 * 同じ場所に置いた2台のPCでは**一致しうる**。画面が古いIDを握ったまま切り替えが起きると
 * （通知タップやペアリング解除による自動切り替えは、ユーザーの操作なしに起こる）、
 * コミットやファイル書き込みが別のPCへ着弾する。ここで弾いて取り違えを止める。
 */
function isActiveWorkspace(ws: string): boolean {
	const workspace = useAppStore.getState().workspace;
	// まだ一覧が届いていない間は判断材料が無いので通す（PC側でも存在確認される）。
	if (workspace === undefined || workspace.workspaces.length === 0) {
		return true;
	}
	return workspace.workspaces.some(entry => entry.id === ws);
}

/** 上の判定に引っかかったときに返す拒否理由（画面にはそのまま出る）。 */
function wrongPcWorkspaceError(): Error {
	return new Error('このワークスペースは、いま接続している PC のものではありません');
}

/**
 * 裏に回っても30秒は接続を保つ（W2-34）。PC が「裏に回った」を確認した PC だけ保ち、残りは今までどおり閉じる。
 * 出来事は「接続の記録」へ残す。
 */
const backgroundGrace = new BackgroundGrace(globalThis, Date.now, (pcId, event) => connectionLog.append(pcId, event));

function graceTarget(runtime: PcRuntime): BackgroundGraceTarget {
	const target = runtime.controller;
	return {
		id: runtime.pc.id,
		canHold: () => target.canHoldInBackground(),
		requestGrace: timeoutMs => target.requestBackgroundGrace(timeoutMs),
		// 通知のボタンの答えを送っている間は閉じない（送り終えたら holdConnectionForNotificationAction が閉じる）
		suspend: () => {
			if (!notificationActionHolds.has(runtime.pc.id)) {
				target.suspendForBackground();
			}
		},
		resume: () => target.resumeFromBackground(),
		sendForeground: () => {
			target.sendForegroundVisibility();
			// 裏にいた間にソケットが黙って死んでいないかを確かめる（state 要求と生存確認）。
			target.ensureConnected();
		},
	};
}

/** 通知のボタン（許可・拒否）の答えを裏で送る間、つないでおく PC と、その数（notificationActionRunner.ts）。 */
const notificationActionHolds = new Map<string, number>();

/**
 * 通知のボタンの答えを送る間、その PC とつないでおく。見ている PC は変えない（変えると音声通知が止まり、開いていた
 * 画面も選び直しになる）。アプリが裏にいてもソケットを開け、PC には「裏にいる」と知らせる（知らせないと PC は
 * アプリを前面と信じて通知をプッシュせず、裏のアプリはバナーを出さないので、その間の通知が出ない）。返した関数で
 * 手放すと、接続方針（applyConnectionPolicy）へ戻す: 裏にいれば閉じ（閉じないと PC は以後も「つながっている」と
 * 見る）、見ていない PC で「接続を保つ」設定が無ければ切る。
 */
export function holdConnectionForNotificationAction(pcId: string): () => void {
	notificationActionHolds.set(pcId, (notificationActionHolds.get(pcId) ?? 0) + 1);
	const runtime = runtimes.get(pcId);
	if (runtime !== undefined && !useAppStore.getState().manualOffline) {
		// 見ていない PC は接続方針がつなぐ（保っている間は shouldConnect に入る）
		applyConnectionPolicy();
		// 裏で閉じていたソケットは張り直す。W2-34 で裏として保っている接続は、保持をこちらへ引き取ってから使う（保持のままだと
		// 張り直しが閉じる側へ倒れ、送っている最中に切れる。保持の期限で閉じられもする）。送り終えたら接続方針が閉じる
		if (isBackgroundAppState() && runtime.started) {
			backgroundGrace.handOff(pcId);
			runtime.controller.resumeFromBackground();
		}
		if (isBackgroundAppState()) {
			runtime.controller.announceBackground();
		}
	}
	let released = false;
	return () => {
		if (released) {
			return;
		}
		released = true;
		const count = (notificationActionHolds.get(pcId) ?? 1) - 1;
		if (count > 0) {
			notificationActionHolds.set(pcId, count);
			return;
		}
		notificationActionHolds.delete(pcId);
		applyConnectionPolicy();
	};
}

/** 通知のボタンの答えを、見ている PC を変えずにその PC へ送るための口（notificationActionRunner.ts）。 */
export interface NotificationActionPc {
	/** その PC とやり取りできるか。 */
	live(): boolean;
	/** その PC から受け取った会話の状態。 */
	chat(terminalKey: string): AgentChatState | undefined;
	attachAgent(terminalKey: string): void;
	detachAgent(terminalKey: string): void;
	refreshAgent(terminalKey: string): void;
	/** `plain`: 普通の許可の行だけを選ばせる（計画の確認の「承認」）。 */
	answerAgentApproval(terminalKey: string, interactionId: string, choice: string, plain?: boolean): Promise<AgentMessageSendResult>;
	markNotificationSeen(notifyId: string): void;
}

/** ペアリングしている PC なら、その PC へ送る口。 */
export function notificationActionPc(pcId: string): NotificationActionPc | undefined {
	const runtime = runtimes.get(pcId);
	if (runtime === undefined) {
		return undefined;
	}
	const target = runtime.controller;
	return {
		live: () => {
			const current = runtimes.get(pcId);
			const state = current?.state;
			// agentSendQueue.ts の isLive と同じ条件（そちらはこのファイルを読むので、ここでは読めない）
			return state !== undefined && state.connection === 'online' && state.pcOnline && state.sessionProtocolReady && state.protocolError === undefined && state.workspace !== undefined;
		},
		chat: terminalKey => runtimes.get(pcId)?.state.agentChats.get(terminalKey),
		attachAgent: terminalKey => target.attachAgent(terminalKey),
		detachAgent: terminalKey => target.detachAgent(terminalKey),
		refreshAgent: terminalKey => target.refreshAgent(terminalKey),
		answerAgentApproval: (terminalKey, interactionId, choice, plain) => target.answerAgentApproval(terminalKey, interactionId, choice, undefined, undefined, plain),
		markNotificationSeen: notifyId => target.markNotificationSeen(notifyId),
	};
}

/** 画面が見えていない（裏で起こされた起動の直後は 'unknown' のことがあるので、前面と inactive 以外を裏とみなす）。 */
function isBackgroundAppState(): boolean {
	const state = RNAppState.currentState;
	return state !== 'active' && state !== 'inactive';
}

/** 通知センターの突き合わせを「次に届くPCの状態」まで待たせる台帳（W2-02）。 */
const trayReconcile = new TrayReconcileRequests();

/**
 * 前面へ戻ったときの突き合わせを頼む。繋がったままのPCには状態を求め直す（繋ぎ直すPCは
 * 繋がった時点で applyControllerState が頼み直す）。
 */
function requestTrayReconcile(runtime: PcRuntime): void {
	trayReconcile.request(runtime.pc.id, runtime.controller.stateFramesReceived, Date.now());
	if (runtime.state.connection === 'online') {
		runtime.controller.ensureConnected();
	}
}

/** いま接続を保つべきPC（アクティブ＋設定が許すなら残り全部）。 */
function connectedRuntimes(): PcRuntime[] {
	const keepBackground = useAppStore.getState().keepBackgroundPcs;
	return [...runtimes.values()].filter(runtime => keepBackground || runtime.pc.id === activePcId);
}

/**
 * PCごとのコントローラを作る。作った時点では接続せず、接続方針（applyConnectionPolicy）に任せる。
 * 通知鍵とアウトボックスはPC単位に分ける（混ざると復号できない通知・取り違えた操作記録になる）。
 */
/**
 * 単一PC時代の通知鍵（サフィックス無し）を片付ける。
 *
 * PCごとの鍵を1つでも保存できたあとに呼ぶ。**先に消してはいけない**（PCがオフラインで
 * 新しい鍵をまだ保存できていない間に消すと、その間のプッシュ本文が読めなくなる）。
 * 失敗しても次に鍵を保存したときへ持ち越すため、起動ごとに1度だけ試す形にしている。
 */
let legacyNotifyKeyRetired = false;
function retireLegacyNotifyKey(): void {
	if (legacyNotifyKeyRetired) {
		return;
	}
	legacyNotifyKeyRetired = true;
	deleteLegacyNotifyKey().catch(err => {
		legacyNotifyKeyRetired = false;
		console.warn('[appState] failed to delete legacy notify key', err);
	});
}

/**
 * そのPCの通知鍵を、NSEと共有しているKeychainへ保存する。
 *
 * 通知鍵は「自分の長期秘密鍵 × 相手の長期公開鍵」だけで決まり、接続の有無や回数で変わらない
 * （`deriveNotifyKey` はセッション鍵と違い ephemeral を混ぜない）。つまり**ペアリング済みで
 * ありさえすれば、そのPCへ繋いでいなくても同じ鍵を計算して保存できる**。
 *
 * 以前は接続時（`MobileController.connect`）にしか保存しておらず、「見ていないPCとの接続を保つ」
 * がオフだと非アクティブPCの鍵が入らないままだった。その状態だとNSEがプッシュ本文を復号できず、
 * 本文が固定文（「新しい通知があります」）のままになるうえ、遷移先（PC・ワークスペース・
 * ターミナル）も復元できないため通知をタップしてもホームのままになる。接続方針と切り離して
 * 「ペアリング済みの全PCぶん」を確保する。
 */
/**
 * PC に届かない間に預かったエージェントへの送信（W2-29）を暗号化する鍵。ターミナル操作のアウトボックスと同じく
 * この端末の鍵とその PC の公開鍵から作る（ペアリングし直すと変わり、前の預かりは読めなくなる）。
 */
export function agentSendQueueKey(pcId: string): Uint8Array | undefined {
	const pc = runtimes.get(pcId)?.pc;
	return pc !== undefined ? notifyKeyOf(pc) : undefined;
}

function persistNotifyKeyFor(pc: PairedPc): void {
	if (identity === undefined) {
		return;
	}
	try {
		const key = deriveNotifyKey(identity.secretKey, pc.creds.pcPublicKey);
		void persistNotifyKey(pc.id, bytesToHex(key))
			// 保存できたときだけ単一PC時代の鍵を片付ける（失敗したまま消すと、どの鍵でも
			// 復号できない状態を作ってしまう）。
			.then(saved => { if (saved) { retireLegacyNotifyKey(); } })
			.catch(err => console.warn('[appState] failed to persist notify key', err));
	} catch (err) {
		// 導出に失敗してもアプリは動く（そのPCのプッシュ本文が固定文になるだけ）。
		console.warn('[appState] failed to derive notify key', err);
	}
}

function createRuntime(pc: PairedPc, operationRun: number, persistedOutbox: readonly string[]): PcRuntime {
	// 接続するかどうかに関わらず、このPCの通知鍵はここで確保しておく。
	// （init: 保存済み全PC、pairFromUri: 追加した直後のPC、の両方がこの関数を通る）
	persistNotifyKeyFor(pc);
	// コールバックは台帳から引き直す。コンストラクタの途中で状態が届いても（将来そうなっても）
	// まだ作っていない実行時の持ち物を触らずに済み、繋ぎ直しで作り替えたときも新しい方へ届く。
	const current = (): PcRuntime | undefined => runtimes.get(pc.id) ?? pending;
	let pending: PcRuntime | undefined;
	const controller = new MobileController(
		identity!,
		rnSocketFactory,
		state => { const target = current(); if (target !== undefined) { applyControllerState(target, state); } },
		payload => { const target = current(); if (target !== undefined) { handleNotify(target, payload); } },
		getApnsDeviceToken,
		// 開発ビルド(expo run:ios)は aps-environment=development なので sandbox APNs 宛に登録する
		__DEV__ ? 'dev' : 'prod',
		// 接続時にも保存し直す（起動時の保存が失敗していた場合の取り戻し口）。
		// ここでも、保存できたときだけ単一PC時代の鍵を片付ける。
		hex => persistNotifyKey(pc.id, hex).then(saved => { if (saved) { retireLegacyNotifyKey(); } }),
		operationRun,
		createTerminalOperationOutboxStore(pc.id),
		persistedOutbox,
		pc.creds,
	);
	// 接続の出来事を「接続の記録」へ残す（W2-22）。保存分は裏で読み、読むより前の出来事は後ろへ続く。
	controller.onConnectionEvent = event => connectionLog.append(pc.id, event);
	void connectionLog.load(pc.id);
	// PCが「処理済み」と知らせてきた通知は、通知センター（ロック画面）からも消す（W2-02）。
	controller.onNotifyHandled = handled => {
		dismissTrayHandledByPc(pc.id, handled).catch(err => console.warn('[appState] failed to clear handled notifications', err));
	};
	// 「見た」通知の預かりと、PC の片付けの台帳の同期の印をファイルに残す（Q242 A）。読み込みの後に、書き込みを直列に並べる。
	// 書く中身は書く時点のもの（読み込みより前に起きた変化も、取り込んだ後の全体で書く）。
	let notifyDismissWrites = notifyDismissOutboxStorage.read(pc.id)
		.then(raw => controller.restoreNotifyDismissOutbox(raw))
		.catch(err => console.warn('[appState] failed to read the notification dismiss outbox', err));
	controller.onNotifyDismissOutboxChanged = () => {
		notifyDismissWrites = notifyDismissWrites
			.then(() => notifyDismissOutboxStorage.write(pc.id, controller.serializedNotifyDismissOutbox()))
			.catch(err => console.warn('[appState] failed to save the notification dismiss outbox', err));
	};
	pending = { pc, controller, state: createEmptyStoreState(), lastOnlineAt: undefined, lastKnown: undefined, started: false, drafts: {} };
	// その PC を名指しした購読は、ペアリングし直しで作り直したコントローラへも付け直す。
	attachPcMessageSubscriptions(subscription => subscription.pcId === pc.id, controller);
	return pending;
}

/** 直前にアーカイブの印を点検したときの入力（点検の後の印の集合と、ターミナルの一覧）。同じ入力では点検を省く。 */
let archiveCheck: { readonly keys: ReadonlySet<string>; readonly terminals: readonly unknown[] } | undefined;

/**
 * コントローラからの状態更新をストアへ流す。いま見ているPCのぶんだけが画面の状態になり、
 * それ以外は一覧の件数（PcSummary）にだけ効く。
 */
function applyControllerState(runtime: PcRuntime, next: StoreState): void {
	const previous = runtime.state;
	const wasOnline = previous.connection === 'online';
	// PC の一覧（pcs）と前回の一覧の記録は、State と接続の様子だけから作る。ブラウザの画像・会話の配信だけの
	// 更新では作り直さない（それらは State よりずっと多く届く）
	const summaryInputsChanged = previous.workspace !== next.workspace || previous.connection !== next.connection
		|| previous.pcOnline !== next.pcOnline || previous.pairingRejected !== next.pairingRejected
		|| previous.updateRequired !== next.updateRequired || previous.sessionProtocolReady !== next.sessionProtocolReady;
	if (runtime.pc.id === activePcId && !removingPcIds.has(runtime.pc.id)) {
		playConnectionHaptic(runtime.state, next);
	}
	runtime.state = next;
	publishPcNotifications(runtime.pc.id, next.notifications);
	if (next.pcOnline) {
		runtime.lastOnlineAt = Date.now();
	}
	// 繋がり直したら、その後に届くPCの状態で通知センターを突き合わせる（W2-02）。
	if (!wasOnline && next.connection === 'online') {
		trayReconcile.request(runtime.pc.id, runtime.controller.stateFramesReceived, Date.now());
	}
	if (next.sessionProtocolReady && next.workspace?.complete === true) {
		const requestedAt = trayReconcile.take(runtime.pc.id, runtime.controller.stateFramesReceived);
		if (requestedAt !== undefined) {
			reconcileTrayWithState(runtime.pc.id, next.workspace.terminals, requestedAt)
				.catch(err => console.warn('[appState] failed to reconcile the notification center', err));
		}
	}
	// 見ていないPCにも、繋がった時点で同じ通知設定を持たせる（PC側はこの値でアプリ未起動時の
	// プッシュを送るか決めるため、届いていないと裏のPCだけ設定を無視して鳴り続ける）。
	// アクティブなPCぶんは init() の購読が送る。
	if (runtime.pc.id !== activePcId && !wasOnline && next.connection === 'online') {
		runtime.controller.sendNotifyPrefs(useAppStore.getState().notifyPrefs);
	}
	// PCが名乗った名前を台帳へ取り込む（ユーザーが自分で付けた名前は上書きしない）。
	adoptReportedPcName(runtime, next.workspace?.pcName);
	if (summaryInputsChanged) {
		rememberLastKnown(runtime, next);
	}
	// 見ていない PC ではアーカイブの印の点検（下の releaseArchivedOnAttention）をしない。印はその PC へ切り替えた
	// ときに点検される。そのため、見ていない間に「要対応になって戻るはずだった」エージェントがまた作業を始めると、
	// 印が残ったまま実行中の数（PcSummary.running）と横断の一覧から外れる（要対応はアーカイブを見ないので影響しない）。
	if (runtime.pc.id !== activePcId) {
		if (summaryInputsChanged) {
			useAppStore.setState({ pcs: pcSummaries() });
		}
		return;
	}
	// 状態が届くたびにアーカイブの印を点検する（回答待ちになったものは一覧へ戻し、
	// 消えたターミナルの印は捨てる）。archivedAgents.ts 参照。workspace が無い間
	// （切断時にクリアされる）は点検しない。ターミナルが0件に見えるため、全部の印を
	// 「消えたターミナル」として捨ててしまう。
	const archivedKeys = useAppStore.getState().archivedKeys;
	const terminals = next.workspace?.terminals;
	// 印の集合とターミナルの一覧がどちらも前回の点検と同じなら、結果も同じなので点検しない
	//（会話やブラウザの画像の配信だけの更新が、State よりずっと多く届く）。
	if (terminals !== undefined && (archiveCheck?.keys !== archivedKeys || archiveCheck.terminals !== terminals)) {
		const nextArchived = releaseArchivedOnAttention(archivedKeys, terminals);
		if (nextArchived !== archivedKeys) {
			const value = nextArchived as Set<string>;
			useAppStore.setState({ archivedKeys: value });
			persistArchivedKeys(runtime.pc.id, value);
		}
		archiveCheck = { keys: nextArchived, terminals };
	}
	useAppStore.setState(summaryInputsChanged ? { ...next, pcs: pcSummaries() } : next);
}

/** PCから届いた表示名を台帳へ反映する（変化があれば保存し直す）。 */
function adoptReportedPcName(runtime: PcRuntime, reported: string | undefined): void {
	const updated = applyReportedPcName([runtime.pc], runtime.pc.id, reported);
	const next = updated[0];
	if (next === undefined || next === runtime.pc) {
		return;
	}
	runtime.pc = next;
	persistPcs();
	useAppStore.setState({ pcs: pcSummaries() });
}

/**
 * 導いた通知鍵（PC ID ごと）。導出は純 JS の X25519 + HKDF で重く、State が届くたびに呼ばれるので覚えておく。
 * この端末の鍵と PC の公開鍵が同じ間だけ使う（ペアリングし直したら導き直す）。
 */
const notifyKeyCache = new Map<string, { readonly secretKey: Uint8Array; readonly pcPublicKey: Uint8Array; readonly key: Uint8Array }>();

/** そのPCの通知鍵（outbox・前回の一覧の封緘に使う。ペアリング済みなら接続せずに導ける）。 */
function notifyKeyOf(pc: PairedPc): Uint8Array | undefined {
	if (identity === undefined) {
		return undefined;
	}
	const cached = notifyKeyCache.get(pc.id);
	if (cached !== undefined && cached.secretKey === identity.secretKey && cached.pcPublicKey === pc.creds.pcPublicKey) {
		return cached.key;
	}
	try {
		const key = deriveNotifyKey(identity.secretKey, pc.creds.pcPublicKey);
		notifyKeyCache.set(pc.id, { secretKey: identity.secretKey, pcPublicKey: pc.creds.pcPublicKey, key });
		return key;
	} catch {
		return undefined;
	}
}

/**
 * いまのPCの状態を「前回の一覧」として覚えておく（W2-25）。今回の接続で確かめた完全な State だけを使う
 * （版が合わない・資格を拒まれた・途中までの State は残さない）。
 */
function rememberLastKnown(runtime: PcRuntime, next: StoreState): void {
	const workspace = next.workspace;
	if (next.connection !== 'online' || !next.pcOnline || !next.sessionProtocolReady || next.updateRequired !== undefined
		|| workspace === undefined || !workspace.complete) {
		return;
	}
	const archived = scopedKeysFor(archivedRecord, runtime.pc.id);
	const snapshot = buildLastKnownSnapshot(runtime.pc.id, workspace, key => archived.has(key), Date.now());
	const key = notifyKeyOf(runtime.pc);
	// 中身が同じなら参照を据え置く（一覧を購読している画面を State のたびに描き直さない）。
	// 「最終確認」の時刻は1分おきに進める。
	const previous = runtime.lastKnown;
	if (previous === undefined || !sameLastKnownContent(previous, snapshot) || snapshot.savedAt - previous.savedAt >= 60_000) {
		runtime.lastKnown = snapshot;
	}
	if (key !== undefined) {
		lastKnownPcWriter.schedule(key, snapshot);
	}
}

/** 起動時に前回の一覧を読む。読めない・開けないものは無いものとして扱う。 */
async function loadLastKnown(pc: PairedPc): Promise<LastKnownPcSnapshot | undefined> {
	const key = notifyKeyOf(pc);
	if (key === undefined) {
		return undefined;
	}
	try {
		const sealed = await lastKnownPcStorage.read(pc.id);
		return sealed !== null ? openLastKnownSnapshot(key, sealed, pc.id) : undefined;
	} catch (err) {
		console.warn('[appState] failed to read the last known list', err);
		return undefined;
	}
}

function persistPcPreferences(): void {
	const state = useAppStore.getState();
	secureKeyStore.setItem('pcPreferences', JSON.stringify({
		keepBackgroundPcs: state.keepBackgroundPcs,
		notifyOtherPcs: state.notifyOtherPcs,
		answerFromNotifications: state.answerFromNotifications,
	})).catch(err => console.warn('[appState] failed to save pcPreferences', err));
}

function persistPinnedKeys(pcId: string, keys: ReadonlySet<string>): void {
	pinnedRecord = withScopedKeys(pinnedRecord, pcId, keys);
	secureKeyStore.setItem('pinnedTerminals', JSON.stringify(pinnedRecord)).catch(err => console.warn('[appState] failed to save pinnedTerminals', err));
}

function persistArchivedKeys(pcId: string, keys: ReadonlySet<string>): void {
	archivedRecord = withScopedKeys(archivedRecord, pcId, keys);
	secureKeyStore.setItem('archivedTerminals', JSON.stringify(archivedRecord)).catch(err => console.warn('[appState] failed to save archivedTerminals', err));
}

function persistPresetHiddenKeys(pcId: string, keys: ReadonlySet<string>): void {
	presetHiddenRecord = withScopedKeys(presetHiddenRecord, pcId, keys);
	secureKeyStore.setItem('presetHidden', JSON.stringify(presetHiddenRecord)).catch(err => console.warn('[appState] failed to save presetHidden', err));
}

function persistPresetApprovals(pcId: string, keys: ReadonlySet<string>): void {
	presetApprovedRecord = withScopedKeys(presetApprovedRecord, pcId, keys);
	secureKeyStore.setItem('presetApproved', JSON.stringify(presetApprovedRecord)).catch(err => console.warn('[appState] failed to save presetApproved', err));
}

/** 利用者が「接続」を押した時刻（結果を触覚で返すまで。`connectRelay`）。 */
let userConnectRequestedAt: number | undefined;
/** ペアリングを解除している最中の PC（切れても「意図しない切断」として鳴らさない）。 */
const removingPcIds = new Set<string>();

/** いま見ている PC の接続の変化を触覚で返す（判断は `hapticEvents.ts` の `connectionHaptic`）。 */
function playConnectionHaptic(previous: StoreState, next: StoreState): void {
	const now = Date.now();
	const userRequested = userConnectRequestedAt !== undefined && now - userConnectRequestedAt < CONNECT_RESULT_WINDOW_MS;
	const token = connectionHaptic({
		wasOnline: previous.connection === 'online',
		online: next.connection === 'online',
		wasRejected: previous.pairingRejected,
		rejected: next.pairingRejected,
		manualOffline: useAppStore.getState().manualOffline,
		userRequested,
	});
	if (token === undefined) {
		return;
	}
	if (token === 'warning') {
		haptic('warning', DISCONNECT_WARNING);
		return;
	}
	userConnectRequestedAt = undefined;
	haptic(token);
}

/**
 * 通知の受け取り。どのPCから来たかを添えて、タップされたときにそのPCへ切り替えられるようにする。
 * バナーを出すかの判断は notificationPolicy.ts に集約してある（届いた通知を一覧へ入れるのは
 * store 側で、そちらは無条件）。
 */
function handleNotify(runtime: PcRuntime, payload: NotifyPayload): void {
	const state = useAppStore.getState();
	const isActive = runtime.pc.id === activePcId;
	if (!isActive && !state.notifyOtherPcs) {
		return;
	}
	const bannerPresented = shouldPresentNotifyBanner(payload, {
		appState: RNAppState.currentState,
		prefs: state.notifyPrefs,
		// 「その画面を見ているから出さない」は、いま見ているPCの通知にしか当てはまらない。
		viewingTerminalKey: isActive ? state.viewingTerminalKey : undefined,
		pushRegistered: runtime.state.pushRegistered,
		now: Date.now(),
	});
	// 前面で承認・質問が届いたら触覚で知らせる（バナーを出すときは OS の音・振動に任せる。3 秒以内はまとめる）
	if (shouldKnockOnNotify(payload, {
		appState: RNAppState.currentState,
		now: Date.now(),
		questionsEnabled: state.notifyPrefs.agentQuestion,
		bannerPresented,
		pushRegistered: runtime.state.pushRegistered,
	})) {
		haptic('knock');
	}
	if (!bannerPresented) {
		return;
	}
	// タイトルはPCが決めたワークツリー名のまま出す。2台以上と繋いでいるときに「どのPCの話か」を
	// 足すのは電話側の仕事で、細い行の末尾へ回す（notifyPresentation.ts）。台帳の名前を渡すのは、
	// ユーザーが付け替えた名前をPCが知らないため。
	// notifyId / kind は通知センターの後始末（notificationTray.ts）が、同じエージェントの前の通知を
	// 置き換える鍵は W2-08 が使う。プッシュ側は通知拡張（NSE）が同じ項目を userInfo に載せる。
	// 新しい PC の通知（category 付き）は副題を「エージェント · タブ名 · PC 名」で組み立て直し、カテゴリを付けて
	// ボタンと長押しの画面（detail の Markdown）を出す。長押しの画面は data の detail / category / agent を読む。
	void presentCollapsedNotification(payload.title, notifyPayloadSubtitle(payload, runtime.pc.name, runtimes.size > 1), payload.body, {
		ws: payload.ws,
		terminalKey: payload.terminalKey,
		agentToken: payload.agentToken,
		pcId: runtime.pc.id,
		notifyId: payload.id,
		kind: payload.kind,
		...(payload.category !== undefined ? { category: payload.category } : {}),
		...(payload.agent !== undefined ? { agent: payload.agent } : {}),
		...(payload.detail !== undefined ? { detail: payload.detail } : {}),
		...(payload.interactionId !== undefined ? { interactionId: payload.interactionId } : {}),
	}, notifyCollapseKey(runtime.pc.id, payload.kind, payload.agentToken, payload.terminalKey), notifyCategoryIdentifier(payload.category, payload.interactionId, payload.approvalKind))
		.catch(err => console.warn('[appState] failed to present a notification', err));
}

/**
 * 接続方針を反映する。アクティブなPCは必ず繋ぎ、それ以外は「見ていないPCとの接続を保つ」設定に従う。
 * 手動切断中（manualOffline）は何も繋がない。
 */
function applyConnectionPolicy(): void {
	const state = useAppStore.getState();
	// inactive（通知センターを引き下げた等）ではソケットを維持する。ここを
	// shouldRunForegroundWork で判定すると、その一瞬でも全PCの接続を畳んでしまう。
	const suspended = connectionActionForAppState(RNAppState.currentState) === 'suspend' && !state.voiceNotifications.desired;
	for (const runtime of runtimes.values()) {
		// 通知のボタンの答えを送っている PC は、見ていなくてもつなぐ（holdConnectionForNotificationAction）
		const shouldConnect = !state.manualOffline && (runtime.pc.id === activePcId || state.keepBackgroundPcs || notificationActionHolds.has(runtime.pc.id));
		if (!shouldConnect) {
			runtime.controller.disconnect();
			continue;
		}
		if (runtime.started) {
			runtime.controller.reconnect();
		} else {
			runtime.started = true;
			runtime.controller.connect(runtime.pc.creds);
		}
		// 裏で保っている PC（W2-34）・通知のボタンの答えを送っている PC は閉じない（期限・前面復帰・送り終えで片付ける）。
		if (suspended && !backgroundGrace.isHolding(runtime.pc.id) && !notificationActionHolds.has(runtime.pc.id)) {
			runtime.controller.suspendForBackground();
		}
	}
	useAppStore.setState({ pcs: pcSummaries() });
}

/**
 * 見るPCを切り替える。画面の状態はそのPCのコントローラが持っている最新の内容へ載せ替え、
 * ワークスペース選択や開いていたブラウザなど、PCをまたぐと意味が変わるものは選び直しにする。
 */
function activatePc(id: string, notice?: { readonly previousPcId: string | undefined }): void {
	const runtime = runtimes.get(id);
	if (runtime === undefined || id === activePcId) {
		return;
	}
	// 音声通知の購読は切り替え前のPCに対して張ったもの。持ち越すと、見ていないPCの
	// 音声が読み上げられ続けることになるのでここで畳む。
	endVoiceNotifications();
	const previous = activePcId !== undefined ? runtimes.get(activePcId) : undefined;
	if (previous !== undefined) {
		previous.controller.releaseAllWarmLeases();
		// 画面側の購読解除（画面を離れるときのcleanup）は「いま見ているPC」へ届いてしまうため、
		// 切り替え前のPCの購読はここでまとめて畳む。放置すると、そのPCは再接続のたびに
		// 再attachされ、見ていない間もずっと差分を送り続ける。
		previous.controller.detachAll();
		// 画面幅の申告も切り替え前のPCへ明示的に取り下げる。申告は「いま見ているPC」にしか
		// 送らないので、切り替えただけでは前のPCに取り下げが届かない。接続を保つ設定
		// （keepBackgroundPcs）だと disconnect も通らないため、そのPCのターミナルが細いまま
		// 残り、更新タイマーだけが回り続ける。
		previous.controller.setTerminalViewport(undefined);
		// 書きかけの文章はPCごとに取っておく（切り替えて戻ったときに残っている）。
		previous.drafts = useAppStore.getState().agentDrafts;
	}
	// 切り替え前のPCで見ていた画像（PC画面の一部が写り込む）はメモリに残さない。
	toolImageCache.clear();
	activePcId = id;
	const nextControllerRevision = replaceActiveController(runtime.controller);
	applyPairingCorrelationTag(runtime.pc.creds.deviceId);
	void saveActivePcId(secureKeyStore, id).catch(err => console.warn('[appState] failed to save active PC', err));
	useAppStore.setState({
		...runtime.state,
		activePcId: id,
		controllerRevision: nextControllerRevision,
		pcs: pcSummaries(),
		selectedWs: undefined,
		selectedHostId: undefined,
		selectedTerminalKey: undefined,
		browserSelection: undefined,
		homeShowAllWorkspaces: true,
		viewingTerminalKey: undefined,
		pinnedKeys: scopedKeysFor(pinnedRecord, id),
		archivedKeys: scopedKeysFor(archivedRecord, id),
		presetHiddenKeys: scopedKeysFor(presetHiddenRecord, id),
		presetApprovedSignatures: scopedKeysFor(presetApprovedRecord, id),
		agentDrafts: runtime.drafts,
		...(notice !== undefined ? { pcSwitchNotice: { pcId: id, name: runtime.pc.name, previousPcId: notice.previousPcId } } : {}),
	});
	applyConnectionPolicy();
	// 切り替え先が既に繋がっていても、手元の表示は古い可能性があるので取り直す
	// （ensureConnected は接続済みなら state 要求と生存確認を行う）。
	runtime.controller.ensureConnected();
}

function runVoiceNative(operation: () => Promise<void>): Promise<void> {
	const next = voiceNativeChain.then(operation, operation);
	voiceNativeChain = next.catch(() => { /* 後続の操作は前段の失敗に引きずられない */ });
	return next;
}

const voiceLifecycle = new MobileVoiceLifecycle({
	getSnapshot() {
		const state = useAppStore.getState();
		return {
			nativeSupported: isVoiceSessionSupported(),
			protocolUnsupported: state.sessionProtocolReady && state.workspace !== undefined && state.workspace.voiceClips !== 'relay-v1',
			connectionReady: state.pcOnline && state.sessionProtocolReady,
		};
	},
	setState(voiceNotifications) {
		useAppStore.setState({ voiceNotifications });
	},
	createSessionId() {
		return `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
	},
	activate() {
		return runVoiceNative(activateVoiceSession);
	},
	deactivate() {
		return runVoiceNative(deactivateVoiceSession);
	},
	async subscribe(sid) {
		await useAppStore.getState().voiceSubscribe(sid);
	},
	unsubscribe(sid) {
		useAppStore.getState().voiceUnsubscribe(sid);
	},
	setClipHandler(sid, handler) {
		useAppStore.getState().setVoiceClipHandler(sid, handler);
	},
	clearClipHandler(sid) {
		useAppStore.getState().clearVoiceClipHandler(sid);
	},
	onRemoteStop(handler) {
		return onVoiceSessionRemoteStop(handler);
	},
	deliver(delivery) {
		// ネイティブの同期の関数に届いた順で渡す（デコードと再生の順はネイティブの列が守る）
		switch (delivery.kind) {
			case 'clip':
				enqueueVoiceClip(delivery.base64, delivery.gainDb);
				return;
			case 'stream-start':
				appLinkMetrics.noteVoiceStart(delivery.streamId);
				startVoiceStream(delivery.streamId, delivery.gainDb);
				return;
			case 'stream-chunk':
				appLinkMetrics.noteVoiceChunk(delivery.streamId);
				appendVoiceStream(delivery.streamId, toBase64(delivery.data));
				return;
			case 'stream-end':
				appLinkMetrics.noteVoiceEnd(delivery.streamId, delivery.aborted);
				endVoiceStream(delivery.streamId, delivery.aborted);
				return;
		}
	},
	afterStop() {
		if (connectionActionForAppState(RNAppState.currentState) === 'suspend' && !useAppStore.getState().manualOffline) {
			stopConnectionHeartbeat();
			// 音声のために起きていたのは全PCぶんのソケット。1本だけ畳むと、裏のPCが
			// バックグラウンドで繋がったまま残り、PCからは「オンライン＝プッシュ不要」に見えて
			// その間の通知が届かなくなる。
			for (const runtime of runtimes.values()) {
				if (!notificationActionHolds.has(runtime.pc.id)) {
					runtime.controller.suspendForBackground();
				}
			}
		}
	},
});

function endVoiceNotifications(): void {
	voiceLifecycle.stop();
}

// 通信の計測（linkMetrics.ts）に、ネイティブの再生の数（鳴り始めまで・途切れ・溜め）の読み方を渡す
appLinkMetrics.setVoiceStatsReader(() => voicePlaybackStats());

export const useAppStore = create<AppState>(set => ({
	connection: 'offline',
	pcOnline: false,
	pairingRejected: false,
	sessionProtocolReady: false,
	pushRegistered: undefined,
	workspace: undefined,
	protocolError: undefined,
	updateRequired: undefined,
	terminalOperationIssue: undefined,
	unknownTerminalOperationCount: 0,
	notifications: [],
	browserFrame: undefined,
	browserPage: undefined,
	browserFocus: undefined,
	browserInputRejected: undefined,
	browserCursors: EMPTY_BROWSER_CURSORS,
	agentChats: new Map(),
	rexAgentTerminals: [],
	// アプリ起動直後は「初期化中」。init 完了までゲートに誤った未接続画面を出さない。
	initializing: true,
	initError: undefined,
	ready: false,
	paired: false,
	pcs: [],
	activePcId: undefined,
	controllerRevision: 0,
	// 見ていないPCとの接続も既定では保つ。切り替えた瞬間に一覧が出ていて、裏で待たれている
	// 質問にも気づけるのがこの機能の要点なので、既定でそちらへ倒す。
	keepBackgroundPcs: true,
	notifyOtherPcs: true,
	answerFromNotifications: true,
	pcSwitchNotice: undefined,
	manualOffline: false,
	voiceNotifications: { desired: false, status: 'idle' },
	selectedWs: undefined,
	selectedHostId: undefined,
	homeShowAllWorkspaces: true,
	homePreferences: DEFAULT_HOME_PREFERENCES,
	sidebarCollapsed: false,
	selectedTerminalKey: undefined,
	browserSelection: undefined,
	// suppressWhenPcFocused の既定はオン。PCの前にいる間もスマホが鳴るのが通知過多の
	// 主因だったため、席を外している間だけ鳴る側を既定にしている（PC側の既定と揃えてある）。
	// 一度でも設定画面で触ればその値が保存され、以降はこの既定を使わない。
	notifyPrefs: { agentDone: true, agentQuestion: true, suppressWhenPcFocused: true, includeContent: true },
	// 文字サイズの既定は iPad が 12pt、iPhone が 10pt。
	terminalPrefs: defaultTerminalPrefs(isTablet),
	chatFontSize: DEFAULT_CHAT_FONT_SIZE,
	hiddenModels: EMPTY_HIDDEN_MODELS,
	viewingTerminalKey: undefined,
	pinnedKeys: new Set(),
	archivedKeys: new Set(),
	presetHiddenKeys: new Set(),
	presetApprovedSignatures: new Set(),
	agentDrafts: {},

	startVoiceNotifications() {
		if (!useAppStore.getState().voiceNotifications.desired) {
			voiceLifecycle.start();
		}
	},

	stopVoiceNotifications() {
		endVoiceNotifications();
	},

	acquireUsageWarmLease(windowId?: number) {
		return warmLeaseAppState.acquireUsageWarmLease(windowId);
	},

	acquireSpaceDiskWarmLease() {
		return warmLeaseAppState.acquireSpaceDiskWarmLease();
	},

	async init() {
		// 二重初期化を防ぐ。放置すると旧 MobileController/RelayClient が close されず、
		// 新旧2つが同じ set() へ state を書き込んで表示が競合し、AppState リスナも蓄積する。
		if (initStarted) {
			return;
		}
		initStarted = true;
		set({ initializing: true, initError: undefined });
		try {
			configureNotificationHandler();
			const loaded = await loadOrCreateIdentity(secureKeyStore);
			identity = loaded.identity;
			const operationRun = await reserveOperationRun(secureKeyStore);
			currentOperationRun = operationRun;
			// ペアリング済みPCの台帳を読む（単一PC時代の資格情報しか無ければ1台目として引き継ぐ）。
			const { pcs: storedPcs, migratedFromSinglePc } = await loadPairedPcs(secureKeyStore);
			const storedActiveId = await loadActivePcId(secureKeyStore);
			const initialActiveId = storedPcs.find(pc => pc.id === storedActiveId)?.id ?? storedPcs[0]?.id;
			applyPairingCorrelationTag(storedPcs.find(pc => pc.id === initialActiveId)?.creds.deviceId);
			// 通知設定をロード（保存が無い/壊れている場合は既定値のまま）
			try {
				const raw = await secureKeyStore.getItem('notifyPrefs');
				if (raw) {
					const parsed = JSON.parse(raw) as Partial<AppState['notifyPrefs']>;
					set({
						notifyPrefs: {
							agentDone: parsed.agentDone !== false,
							agentQuestion: parsed.agentQuestion !== false,
							// `!== false` にしておく: この設定が追加される前の版で通知トグルを触った人は
							// このキーが欠けた記録を持っており、`=== true` だと新しい既定（オン）が
							// その人たちにだけ効かない。明示的にオフにした人だけがオフになる。
							suppressWhenPcFocused: parsed.suppressWhenPcFocused !== false,
							// 既定はオン（この設定より前の記録には無い）。
							includeContent: parsed.includeContent !== false,
						},
					});
				}
			} catch (err) {
				console.warn('[appState] failed to load notifyPrefs', err);
			}
			// ターミナル表示の設定をロード（保存が無い/壊れている場合は既定のまま）。
			try {
				const raw = await secureKeyStore.getItem('terminalPrefs');
				if (raw) {
					set({ terminalPrefs: normalizeTerminalPrefs(JSON.parse(raw), isTablet) });
				}
			} catch (err) {
				console.warn('[appState] failed to load terminalPrefs', err);
			}
			// 会話表示の文字サイズをロード（保存が無い/壊れている場合は既定のまま）。
			// 読み込みの前に設定画面で変えていたら、その値を残す。
			try {
				const before = useAppStore.getState().chatFontSize;
				const stored = await loadChatFontSize(secureKeyStore);
				if (useAppStore.getState().chatFontSize === before) {
					set({ chatFontSize: stored });
				}
			} catch (err) {
				console.warn('[appState] failed to load chatFontSize', err);
			}
			// 「モデルを選ぶ」に出さないモデルをロード。読み込みの前にシートで切り替えていたら、その操作を
			// 保存値の上に当て直す（集合なので在メモリ値で上書きすると、もう一方のエージェントの設定が消える）。
			try {
				const stored = await loadHiddenModels(secureKeyStore);
				const ops = hiddenModelOpsBeforeLoad ?? [];
				hiddenModelOpsBeforeLoad = undefined;
				const merged = replayHiddenModelOps(stored, ops);
				set({ hiddenModels: merged });
				if (ops.length > 0) {
					saveHiddenModels(secureKeyStore, merged).catch(err => console.warn('[appState] failed to save hiddenModels', err));
				}
			} catch (err) {
				hiddenModelOpsBeforeLoad = undefined;
				console.warn('[appState] failed to load hiddenModels', err);
			}
			// 接続方針の設定をロード（保存が無い/壊れている場合は既定のまま）。
			try {
				const raw = await secureKeyStore.getItem('pcPreferences');
				if (raw) {
					const parsed = JSON.parse(raw) as { keepBackgroundPcs?: unknown; notifyOtherPcs?: unknown; answerFromNotifications?: unknown };
					set({
						keepBackgroundPcs: parsed.keepBackgroundPcs !== false,
						notifyOtherPcs: parsed.notifyOtherPcs !== false,
						answerFromNotifications: parsed.answerFromNotifications !== false,
					});
				}
			} catch (err) {
				console.warn('[appState] failed to load pcPreferences', err);
			}
			// 通知のボタン（許可・拒否・返信・開く）と長押しの画面のカテゴリ。ボタンの動き（裏で送るか）は設定を読んでから決める。
			// 待たない（失敗してもボタンが出ないだけ）。
			void registerNotificationCategories(useAppStore.getState().answerFromNotifications);
			// iPadサイドバーの折りたたみ状態をロード（保存が無い/壊れている場合は既定のまま）。
			try {
				const raw = await secureKeyStore.getItem('sidebarCollapsed');
				if (raw) {
					set({ sidebarCollapsed: JSON.parse(raw) === true });
				}
			} catch (err) {
				console.warn('[appState] failed to load sidebarCollapsed', err);
			}
			// ピン留め・アーカイブはPCごとに分けて保存する。単一PC時代の配列形式は、
			// そのとき唯一のペアリング相手だったPCのものとして引き継ぐ。
			try {
				pinnedRecord = parseScopedKeys(await secureKeyStore.getItem('pinnedTerminals'), initialActiveId);
			} catch (err) {
				console.warn('[appState] failed to load pinnedTerminals', err);
			}
			try {
				archivedRecord = parseScopedKeys(await secureKeyStore.getItem('archivedTerminals'), initialActiveId);
			} catch (err) {
				console.warn('[appState] failed to load archivedTerminals', err);
			}
			// コマンドプリセットの表示・承認の記録もPCごとに分けて保存する（単一PC時代は無い機能）。
			try {
				presetHiddenRecord = parseScopedKeys(await secureKeyStore.getItem('presetHidden'), initialActiveId);
			} catch (err) {
				console.warn('[appState] failed to load presetHidden', err);
			}
			try {
				presetApprovedRecord = parseScopedKeys(await secureKeyStore.getItem('presetApproved'), initialActiveId);
			} catch (err) {
				console.warn('[appState] failed to load presetApproved', err);
			}
			// ホーム一覧の並び替え・絞り込み設定をロード（保存が無い/壊れている場合は既定のまま）
			try {
				const raw = await secureKeyStore.getItem('homeListPreferences');
				if (raw) {
					set({ homePreferences: parseHomePreferences(JSON.parse(raw) as unknown) });
				}
			} catch (err) {
				console.warn('[appState] failed to load homeListPreferences', err);
			}
			// 単一PC時代の持ち物をこのPCのものへ引き継ぐ（アウトボックスのファイル名と、
			// 上で読み込んだピン留め・アーカイブの保存形式）。
			if (migratedFromSinglePc && initialActiveId !== undefined) {
				await migrateLegacyTerminalOperationOutbox(initialActiveId);
				await savePairedPcs(secureKeyStore, storedPcs);
				await saveActivePcId(secureKeyStore, initialActiveId);
				// 台帳へ移し終えたら旧キーは残さない。残すと、そのPCとのペアリングを解除しても
				// mobileToken 一式が端末に居座る（リレー上の失効に失敗していれば有効なまま）。
				await deleteLegacyCredentials(secureKeyStore).catch(err => console.warn('[appState] failed to delete legacy credentials', err));
				secureKeyStore.setItem('pinnedTerminals', JSON.stringify(pinnedRecord)).catch(err => console.warn('[appState] failed to save pinnedTerminals', err));
				secureKeyStore.setItem('archivedTerminals', JSON.stringify(archivedRecord)).catch(err => console.warn('[appState] failed to save archivedTerminals', err));
			}
			// PCごとにコントローラを作る。接続は最後の接続方針の反映（applyConnectionPolicy）で行う。
			for (const pc of storedPcs) {
				const persistedOutbox = await createTerminalOperationOutboxStore(pc.id).loadCandidates();
				runtimes.set(pc.id, createRuntime(pc, operationRun, persistedOutbox));
			}
			// 前回の一覧（W2-25）。画面は AuthGate の内側にしか無いので、Face ID の前には描かれない。
			await Promise.all(storedPcs.map(async pc => {
				const lastKnown = await loadLastKnown(pc);
				const runtime = runtimes.get(pc.id);
				if (runtime !== undefined && runtime.lastKnown === undefined) {
					runtime.lastKnown = lastKnown;
				}
			}));
			pcOrder = storedPcs.map(pc => pc.id);
			activePcId = initialActiveId;
			const initialControllerRevision = replaceActiveController(initialActiveId !== undefined ? runtimes.get(initialActiveId)?.controller : undefined);
			// オンラインになるたび通知設定をPCへ同期する（PC側の永続値を最新に保つ。
			// オフライン中に変更した設定もここで追いつく）。init()が後続処理の失敗で
			// リトライされた場合に多重登録しないようフラグでガードする。
			// 音声通知の購読はPC側で揮発する（リレー切断・ソケット張り直しで消える）。
			// 20秒の定期再宣言だけだと復帰まで無音が続くため、オンラインへ戻った瞬間に送り直す。
			if (!voiceResubscribeSubscribed) {
				voiceResubscribeSubscribed = true;
				useAppStore.subscribe((next, prev) => {
					const recovered = (next.connection === 'online' && prev.connection !== 'online')
						|| (next.pcOnline && !prev.pcOnline)
						|| (next.sessionProtocolReady && !prev.sessionProtocolReady);
					if (recovered && next.voiceNotifications.desired) {
						voiceLifecycle.reconnect();
					}
				});
			}
			if (!prefsSyncSubscribed) {
				prefsSyncSubscribed = true;
				useAppStore.subscribe((s, prev) => {
					if (s.connection === 'online' && prev.connection !== 'online') {
						controller?.sendNotifyPrefs(s.notifyPrefs);
					}
				});
			}
			// フォアグラウンド復帰時、接続が死んでいたら即座に繋ぎ直す（iOSはバックグラウンドで
			// ソケットが黙って死ぬため、これが無いと再起動/復帰後に繋がらないことがある）。
			// 加えてフォアグラウンド中は定期ハートビート（state要求+生存確認）を回す。
			// WSにはping/pongが無く「送信して初めて切断に気づく」ため、放置中に接続が
			// 静かに死ぬと『接続しています…』のまま固まって見える問題への対策。
			// inactive（通知センターやコントロールセンターを引き下げた、システムのダイアログが
			// 乗った等）はソケットを維持するので、心拍も止めない。止めるとPC側から「無音が
			// 続いた＝アプリが凍った」と見えてプッシュが飛び、前面で見ている画面にまでバナーが
			// 出る（PC側の判断材料は最後に受け取った時刻なので、黙るとそう見える）。
			// 1回だけ付ける（init が後段で失敗して再試行されたとき、リスナーを二重にしない）。
			if (!appStateSubscribed) {
				appStateSubscribed = true;
				RNAppState.addEventListener('change', appState => {
					const action = connectionActionForAppState(appState);
					if (action === 'resume') {
						if (!useAppStore.getState().manualOffline) {
							// 見ていないPCも繋いだままにしている場合は、そちらも一緒に起こす。裏で保っていた PC は
							// 張り直さず、「前面に戻った」を送って続きから使う（W2-34）。
							const targets = connectedRuntimes();
							backgroundGrace.enterForeground(targets.map(graceTarget));
							for (const runtime of runtimes.values()) {
								// 音声通知のために裏で保っていた PC へ「前面に戻った」を送る（設計 4 章 #4）
								runtime.controller.leaveVoiceBackground();
								// 通知のボタンの答えのために裏でつないでいた PC へも
								runtime.controller.leaveActionBackground();
							}
							for (const runtime of targets) {
								// PCで既に見た通知をロック画面・通知センターから消す（W2-02）
								requestTrayReconcile(runtime);
							}
						}
						startConnectionHeartbeat();
					} else if (action === 'suspend') {
						const state = useAppStore.getState();
						// 裏に回ると間もなく止められるので、予約中の書き込みは今のうちに済ませる。
						void lastKnownPcWriter.flush();
						void connectionLog.flush();
						for (const runtime of runtimes.values()) {
							try {
								runtime.controller.releaseAllWarmLeases();
							} catch {
								// 背景移行時の解放はbest-effortだが、失敗しても残りのPCは必ず解放する。
							}
						}
						// 音声通知を明示的に開始している間は、PCから届く音声クリップの受信に
						// Relay が必要なため、バックグラウンドでもソケットと心拍を維持する。
						if (!state.voiceNotifications.desired) {
							stopConnectionHeartbeat();
						}
						if (!state.manualOffline && !state.voiceNotifications.desired) {
							// PC が「裏に回った」を確認した PC だけ30秒保ち、残りは今までどおり閉じる（W2-34）。
							// 通知のボタンの答えを送っている PC は保持に入れない（保持はソケットを張り直さず閉じる側へ倒すので、送っている
							// 最中の接続が切れる）。「裏に回った」だけ知らせ、送り終えたら接続方針が閉じる（holdConnectionForNotificationAction）。
							const answering = [...runtimes.values()].filter(runtime => notificationActionHolds.has(runtime.pc.id));
							for (const runtime of answering) {
								runtime.controller.announceBackground();
							}
							backgroundGrace.enterBackground([...runtimes.values()].filter(runtime => !notificationActionHolds.has(runtime.pc.id)).map(graceTarget));
						} else if (!state.manualOffline) {
							// 音声通知のためにソケットを保つ。保つだけだと PC はアプリを前面と信じて通知をプッシュせず、
							// アプリは裏ではバナーを出さないので、通知が出ない。「裏に回った」を送ってプッシュに切り替えさせる（設計 4 章 #4）
							for (const runtime of connectedRuntimes()) {
								runtime.controller.enterVoiceBackground();
							}
						}
					}
				});
			}
			if (shouldRunForegroundWork(RNAppState.currentState)) {
				startConnectionHeartbeat();
			}
			// 回線が戻った・切り替わった（Wi-Fi ⇄ セルラー）ら、バックオフや心拍を待たずに繋ぎ直す（W2-05）。
			// 前面かどうかは見ない: 音声通知のためにバックグラウンドでもソケットを開けているときも効かせる。
			// バックグラウンドで畳んだ接続は RelayClient が suspend 中として何もしない。資格を拒まれている
			// PCは RelayClient が決めた時刻まで待つ（急かさない）。
			// expo-network のネイティブ部品が無いビルドでは何もしない（networkRevival.ts）。
			if (!networkRevivalSubscribed) {
				networkRevivalSubscribed = true;
				subscribeNetworkRevival(() => {
					if (useAppStore.getState().manualOffline) {
						return;
					}
					for (const runtime of connectedRuntimes()) {
						connectionLog.append(runtime.pc.id, { kind: 'network-change' });
						runtime.controller.ensureConnected();
					}
				});
			}
			set({
				initializing: false,
				// 再試行で成功したら失敗理由を明示的に消す（現状の消費者は !ready ガードで
				// 見えないが、成功後に古い理由が残るのは事故のもと）。
				initError: undefined,
				ready: true,
				paired: storedPcs.length > 0,
				pcs: pcSummaries(),
				activePcId: initialActiveId,
				controllerRevision: initialControllerRevision,
				pinnedKeys: scopedKeysFor(pinnedRecord, initialActiveId),
				archivedKeys: scopedKeysFor(archivedRecord, initialActiveId),
				presetHiddenKeys: scopedKeysFor(presetHiddenRecord, initialActiveId),
				presetApprovedSignatures: scopedKeysFor(presetApprovedRecord, initialActiveId),
			});
			if (storedPcs.length > 0) {
				ensureNotificationPermission().catch(err => console.warn('[appState] notification permission request failed', err));
				// 接続の開始・バックグラウンド中の抑制はまとめてここで判断する（KeyStore読込中に
				// バックグラウンドへ移った場合も、背景用ソケットを残さない）。
				applyConnectionPolicy();
			}
		} catch (err) {
			// 一過性の失敗（KeyStore読み取り等）で ready:false に張り付かないよう、
			// 次回の init() で再試行できるようにガードを戻す（特に dev の Fast Refresh は
			// モジュール状態が保持されるため、戻さないと復帰不能になる）。
			initStarted = false;
			// 失敗したことをゲートへ伝える。記録しないと「PCに接続できていません」のまま固まり、
			// 再接続ボタン（connectRelay）は runtimes が空で何もしないため復帰不能だった。
			set({ initializing: false, initError: String(err instanceof Error ? err.message : err) });
			throw err;
		}
	},

	disconnectRelay() {
		endVoiceNotifications();
		set({ manualOffline: true });
		// 手動の切断はこの端末全体の操作として扱う（裏で繋いだままのPCが残ると、
		// 「切断中」と言いながら通信し続けることになる）。
		for (const runtime of runtimes.values()) {
			runtime.controller.disconnect();
		}
		set({ pcs: pcSummaries() });
	},

	connectRelay() {
		userConnectRequestedAt = Date.now();
		set({ manualOffline: false });
		applyConnectionPolicy();
	},

	async pairFromUri(uri: string, deviceName: string, onSas: (code: string) => void) {
		if (!identity) {
			throw new Error('not initialized');
		}
		// 平文の ws:// のリレーは手元でリレーを動かす開発ビルドだけ受け付ける。
		const payload: PairingPayload = decodePairingUri(uri, { allowInsecureRelay: __DEV__ });
		// 直前のペアリングが残っていれば畳んでから開始する。
		pairing?.cancel();
		const client = new PairingClient(identity, deviceName, rnSocketFactory);
		pairing = client;
		try {
			const creds: PairedCredentials = await client.pair(payload, { onSasCode: onSas });
			// PC側がリレー登録ごと作り直すと deviceId は変わるが、長期鍵（＝SASで確かめた相手の
			// 正体）は同じままになる。deviceId だけで見ると同じPCが2行に増え、片方は永久に
			// オフラインのまま通知鍵だけ残る（その鍵は新しい行のものと同じ値なので、解除しても
			// 通知本文を復号できてしまう）。公開鍵が一致する古い行は先に畳む。
			const samePublicKey = pairedPcs().find(item => item.id !== creds.deviceId
				&& item.creds.pcPublicKey.length === creds.pcPublicKey.length
				&& item.creds.pcPublicKey.every((byte, index) => byte === creds.pcPublicKey[index]));
			if (samePublicKey !== undefined) {
				await useAppStore.getState().removePc(samePublicKey.id)
					.catch(error => console.warn('[appState] failed to retire the previous registration of this PC', error));
			}
			const previousPcs = pairedPcs();
			// 同じPCと繋ぎ直した場合は台帳を増やさず、資格情報だけ差し替える
			// （リレー側の登録は作り直されているので、古い mobileToken はもう使えない）。
			const existing = runtimes.get(creds.deviceId);
			const name = existing?.pc.name
				?? sanitizePcName(payload.pcName)
				?? nextFallbackPcName(previousPcs);
			const pc: PairedPc = {
				id: creds.deviceId,
				creds,
				name,
				// PCが名乗った名前をそのまま採用した場合は、以後もPC側の変更に追従させる。
				renamed: existing?.pc.renamed ?? false,
				addedAt: existing?.pc.addedAt ?? Date.now(),
			};
			const nextPcs = existing !== undefined
				? previousPcs.map(item => (item.id === pc.id ? pc : item))
				: [...previousPcs, pc];
			try {
				// 先に台帳をdurable化する。ここで失敗したら、繋がったばかりの資格情報を
				// リレー上からも失効させて元の状態へ戻す。
				await savePairedPcs(secureKeyStore, nextPcs);
			} catch (error) {
				await revokeSelfOnRelay(creds);
				throw error;
			}
			if (existing !== undefined) {
				// 同じPCの繋ぎ直し。古い接続と、そのPC向けの未確定操作の記録は畳んでから入れ替える。
				try {
					await existing.controller.reset();
				} catch (error) {
					await savePairedPcs(secureKeyStore, previousPcs).catch(() => { /* 台帳は次回起動でも読み直される */ });
					await revokeSelfOnRelay(creds);
					throw error;
				}
				runtimes.delete(existing.pc.id);
				publishPcNotifications(existing.pc.id, undefined);
			}
			const persistedOutbox = await createTerminalOperationOutboxStore(pc.id).loadCandidates();
			runtimes.set(pc.id, createRuntime(pc, currentOperationRun, persistedOutbox));
			pcOrder = nextPcs.map(item => item.id);
			// 手動で切断していたなら、ここで解除する。わざわざ繋ぎに来た操作なので、
			// 「追加できたのに繋がらない」で終わらせない。
			set({ paired: true, pcs: pcSummaries(), browserSelection: undefined, manualOffline: false });
			// 繋いだPCをそのまま見せる（追加直後に別のPCの画面が残っていると混乱する）。
			if (pc.id === activePcId) {
				// 同じPCの繋ぎ直し。activatePc は「既にアクティブ」として素通りするので、
				// コントローラの差し替えと、前の接続で溜まっていた表示の破棄をここで行う。
				const next = runtimes.get(pc.id);
				const nextControllerRevision = replaceActiveController(next?.controller);
				set({ ...(next?.state ?? createEmptyStoreState()), pcs: pcSummaries(), controllerRevision: nextControllerRevision, selectedTerminalKey: undefined, agentDrafts: {} });
				applyConnectionPolicy();
			} else {
				activatePc(pc.id);
			}
		} finally {
			if (pairing === client) {
				pairing = undefined;
			}
		}
	},

	cancelPairing() {
		pairing?.cancel();
		pairing = undefined;
	},

	async unpair() {
		// 全解除。1台ずつの解除は removePc が行う。1台で失敗しても残りは解除しきる
		// （途中で止まると「解除したつもりのPCが残っている」状態になるため）。
		//
		// **必ず1台ずつ順に行う**。removePc は「残るPCの一覧」を最初の await より前に読んでから
		// 保存するので、並行に走らせると互いの結果を上書きし合い（後勝ち）、解除したはずのPCが
		// 台帳に残る。残ったPCは次の起動で復活し、通知鍵まで作り直されてしまう
		// （解除したPCの通知本文が読める状態に戻る）。
		let failure: unknown;
		for (const id of [...pcOrder]) {
			try {
				await useAppStore.getState().removePc(id);
			} catch (error) {
				failure ??= error;
			}
		}
		if (failure !== undefined) {
			throw failure instanceof Error ? failure : new Error(String(failure));
		}
	},

	switchPc(id: string) {
		activatePc(id);
	},

	switchPcWithReturn(id: string) {
		activatePc(id, { previousPcId: activePcId });
	},

	async renamePc(id: string, name: string) {
		const runtime = runtimes.get(id);
		// 入力された名前も、PCが名乗る名前と同じ規則で整える（長さ・制御文字）。
		const trimmed = sanitizePcName(name);
		if (runtime === undefined || trimmed === undefined || trimmed === runtime.pc.name) {
			return;
		}
		// 以後はPCが名乗る名前で上書きしない（手で付けた呼び分けを残す）。
		runtime.pc = { ...runtime.pc, name: trimmed, renamed: true };
		set({ pcs: pcSummaries() });
		await savePairedPcs(secureKeyStore, pairedPcs());
	},

	async removePc(id: string) {
		const runtime = runtimes.get(id);
		if (runtime === undefined) {
			return;
		}
		const creds = runtime.pc.creds;
		const previousPcs = pairedPcs();
		const remaining = previousPcs.filter(pc => pc.id !== id);
		if (id === activePcId) {
			endVoiceNotifications();
		}
		backgroundGrace.end(id);
		try {
			// 台帳の更新が成功するまでコントローラへ触れない（失敗時にそのPCを完全に保持する）。
			await savePairedPcs(secureKeyStore, remaining);
			await deleteNotifyKey(id);
		} catch (error) {
			await savePairedPcs(secureKeyStore, previousPcs).catch(() => { /* 次回起動で読み直される */ });
			throw error;
		}
		removingPcIds.add(id);
		try {
			await runtime.controller.reset();
		} catch (error) {
			removingPcIds.delete(id);
			// journal clear失敗時はresetが旧接続へ戻す。台帳と通知鍵も元へ戻す。
			await savePairedPcs(secureKeyStore, previousPcs).catch(() => { /* 次回起動で読み直される */ });
			if (identity !== undefined) {
				const key = deriveNotifyKey(identity.secretKey, creds.pcPublicKey);
				await persistNotifyKey(id, bytesToHex(key));
			}
			throw error;
		}
		runtimes.delete(id);
		publishPcNotifications(id, undefined);
		notifyKeyCache.delete(id);
		removingPcIds.delete(id);
		// PC に届かない間に預かった送信（W2-29）も捨てる。
		await createAgentSendOutboxStore(id).clear().catch(err => console.warn('[appState] failed to clear the agent send outbox', err));
		pcOrder = remaining.map(pc => pc.id);
		if (remaining.length === 0) {
			applyPairingCorrelationTag(undefined);
		}
		// そのPCに紐づくローカルの記録（ピン留め・アーカイブ・コマンドプリセットの表示と承認）も
		// 一緒に片付ける。プリセットの承認記録を残すと、同じPCと繋ぎ直したときに「一度確認した」
		// 状態が復活し、本来もう一度出すべき実行前の確認を飛ばしてしまう。
		pinnedRecord = withScopedKeys(pinnedRecord, id, new Set());
		archivedRecord = withScopedKeys(archivedRecord, id, new Set());
		presetHiddenRecord = withScopedKeys(presetHiddenRecord, id, new Set());
		presetApprovedRecord = withScopedKeys(presetApprovedRecord, id, new Set());
		secureKeyStore.setItem('pinnedTerminals', JSON.stringify(pinnedRecord)).catch(err => console.warn('[appState] failed to save pinnedTerminals', err));
		secureKeyStore.setItem('archivedTerminals', JSON.stringify(archivedRecord)).catch(err => console.warn('[appState] failed to save archivedTerminals', err));
		secureKeyStore.setItem('presetHidden', JSON.stringify(presetHiddenRecord)).catch(err => console.warn('[appState] failed to save presetHidden', err));
		secureKeyStore.setItem('presetApproved', JSON.stringify(presetApprovedRecord)).catch(err => console.warn('[appState] failed to save presetApproved', err));
		// PC の画面の一覧の表示条件（絞り込み・畳んだ段・検索語）もその PC の分を消す。
		usePcListView.getState().forgetPc(id);
		// 前回の一覧（スペース名が入る）も残さない。
		void lastKnownPcWriter.forget(id);
		void connectionLog.forget(id);
		void notifyDismissOutboxStorage.remove(id).catch(err => console.warn('[appState] failed to forget the notification dismiss outbox', err));
		// 使用量の最後の値（アカウントのメール・コストが入る）も、その PC と SSH の接続先の分を消す。
		void forgetUsagePc(id).catch(err => console.warn('[appState] failed to forget the usage values', err));
		// PC画面の一部が写り込んだ画像をメモリに残さない（取得済みの画像はストア外のキャッシュにある）。
		toolImageCache.clear();
		if (id === activePcId) {
			const next = pcOrder[0];
			activePcId = undefined;
			const nextControllerRevision = replaceActiveController(undefined);
			set({
				...createEmptyStoreState(),
				paired: remaining.length > 0,
				pcs: pcSummaries(),
				activePcId: undefined,
				controllerRevision: nextControllerRevision,
				selectedWs: undefined,
				selectedHostId: undefined,
				homeShowAllWorkspaces: true,
				selectedTerminalKey: undefined,
				browserSelection: undefined,
				viewingTerminalKey: undefined,
				pinnedKeys: new Set(),
				archivedKeys: new Set(),
				presetHiddenKeys: new Set(),
				presetApprovedSignatures: new Set(),
				agentDrafts: {},
				pcSwitchNotice: undefined,
			});
			// 保存の失敗でこの先（残ったPCへの切り替えとリレー失効）を止めない。止めると
			// 「PCは残っているのにどれも選ばれていない」状態でアプリ再起動まで固まる。
			saveActivePcId(secureKeyStore, undefined).catch(err => console.warn('[appState] failed to clear the active PC', err));
			if (next !== undefined) {
				activatePc(next);
			}
		} else {
			set({ paired: remaining.length > 0, pcs: pcSummaries() });
		}
		// ローカル削除完了後にrelay資格情報をbest-effort失効する。失敗しても端末上のtokenは
		// 既に消えており、PC側からも後で失効できるためローカル解除は巻き戻さない。
		await revokeSelfOnRelay(creds).catch(error => console.warn('[appState] relay credential revocation failed after local unpair', error));
	},

	setKeepBackgroundPcs(value: boolean) {
		set({ keepBackgroundPcs: value });
		persistPcPreferences();
		applyConnectionPolicy();
	},

	setNotifyOtherPcs(value: boolean) {
		set({ notifyOtherPcs: value });
		persistPcPreferences();
	},

	setAnswerFromNotifications(value: boolean) {
		set({ answerFromNotifications: value });
		persistPcPreferences();
		// 届いている通知のボタンも、次に開いたときから新しい動きになる（カテゴリは表示のたびに引かれる）
		void registerNotificationCategories(value);
	},

	dismissPcSwitchNotice() {
		set({ pcSwitchNotice: undefined });
	},

	discardUnknownTerminalOperations() {
		return controller?.discardUnknownTerminalOperations() ?? Promise.resolve(true);
	},

	attachTerminal(terminalKey: string) {
		controller?.attachTerminal(terminalKey);
	},

	detachTerminal(terminalKey: string) {
		controller?.detachTerminal(terminalKey);
	},

	renameTerminal(terminalKey: string, title: string) {
		controller?.renameTerminal(terminalKey, title);
	},

	closeTerminal(terminalKey: string) {
		controller?.closeTerminal(terminalKey);
	},

	ackAgentStatus(terminalKey: string) {
		return controller?.ackAgentStatus(terminalKey) ?? Promise.resolve(false);
	},

	togglePin(key: string) {
		if (activePcId === undefined) {
			return;
		}
		const current = useAppStore.getState().pinnedKeys;
		const next = new Set(current);
		if (next.has(key)) {
			next.delete(key);
		} else {
			next.add(key);
		}
		set({ pinnedKeys: next });
		persistPinnedKeys(activePcId, next);
	},

	setArchived(key: string, archived: boolean) {
		if (activePcId === undefined) {
			return;
		}
		const current = useAppStore.getState().archivedKeys;
		if (current.has(key) === archived) {
			return;
		}
		const next = new Set(current);
		if (archived) {
			next.add(key);
		} else {
			next.delete(key);
		}
		persistArchivedKeys(activePcId, next);
		// 実行中の数（PcSummary.running）と横断の一覧（usePcAgentSources）はアーカイブの印を引くので、配り直す。
		set({ archivedKeys: next, pcs: pcSummaries() });
	},

	setPresetHidden(key: string, hidden: boolean) {
		if (activePcId === undefined) {
			return;
		}
		const current = useAppStore.getState().presetHiddenKeys;
		if (current.has(key) === hidden) {
			return;
		}
		const next = new Set(current);
		if (hidden) {
			next.add(key);
		} else {
			next.delete(key);
		}
		set({ presetHiddenKeys: next });
		persistPresetHiddenKeys(activePcId, next);
	},

	approvePreset(signature: string) {
		if (activePcId === undefined) {
			return;
		}
		const current = useAppStore.getState().presetApprovedSignatures;
		if (current.has(signature)) {
			return;
		}
		const next = new Set(current);
		next.add(signature);
		set({ presetApprovedSignatures: next });
		persistPresetApprovals(activePcId, next);
	},

	setAgentDraft(key: string, text: string) {
		const current = useAppStore.getState().agentDrafts;
		if (text.length === 0) {
			if (current[key] === undefined) {
				return;
			}
			const next = { ...current };
			delete next[key];
			set({ agentDrafts: next });
			return;
		}
		if (current[key] === text) {
			return;
		}
		set({ agentDrafts: { ...current, [key]: text } });
	},

	clearAgentDraft(key: string) {
		const current = useAppStore.getState().agentDrafts;
		if (current[key] === undefined) {
			return;
		}
		const next = { ...current };
		delete next[key];
		set({ agentDrafts: next });
	},

	subscribeTerminal(terminalKey: string, listener: (ev: TermStreamEvent) => void) {
		return controller?.subscribeTerminal(terminalKey, listener) ?? (() => { });
	},

	sendInput(terminalKey: string, data: string) {
		return controller?.sendInput(terminalKey, data) ?? Promise.resolve(false);
	},

	sendLiveInput(terminalKey: string, data: string) {
		return controller?.sendLiveInput(terminalKey, data) ?? false;
	},

	sendLiveKeys(terminalKey: string, data: string) {
		return controller?.sendLiveKeys(terminalKey, data) ?? Promise.resolve(false);
	},

	sendLiveArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left') {
		return controller?.sendLiveArrowKey(terminalKey, key) ?? Promise.resolve(false);
	},

	scrollTerminal(terminalKey: string, dir: 'up' | 'down', lines: number) {
		controller?.scrollTerminal(terminalKey, dir, lines);
	},

	sendArrowKey(terminalKey: string, key: 'up' | 'down' | 'right' | 'left') {
		controller?.sendArrowKey(terminalKey, key);
	},

	sendTextInput(terminalKey: string, text: string, execute: boolean) {
		return controller?.sendTextInput(terminalKey, text, execute) ?? Promise.resolve(false);
	},

	sendAgentMessage(terminalKey: string, text: string, sendId?: string) {
		return controller?.sendAgentMessage(terminalKey, text, sendId) ?? Promise.resolve({ status: 'rejected' as const });
	},

	answerAgentQuestion(terminalKey: string, interactionId: string, answers: readonly AgentQuestionAnswer[]) {
		return controller?.answerAgentQuestion(terminalKey, interactionId, answers)
			?? Promise.resolve<AgentMessageSendResult>({ status: 'rejected', message: 'PC との接続が切れています' });
	},

	clarifyAgentQuestion(terminalKey: string, interactionId: string, response: string | undefined, answers: readonly (AgentQuestionAnswer | null)[]) {
		return controller?.clarifyAgentQuestion(terminalKey, interactionId, response, answers)
			?? Promise.resolve<AgentMessageSendResult>({ status: 'rejected', message: 'PC との接続が切れています' });
	},

	answerAgentApproval(terminalKey: string, interactionId: string, choice: string, option?: { readonly label: string; readonly promptHash?: string }, denyMessage?: string, plain?: boolean) {
		return controller?.answerAgentApproval(terminalKey, interactionId, choice, option, denyMessage, plain)
			?? Promise.resolve<AgentMessageSendResult>({ status: 'rejected', message: 'PC との接続が切れています' });
	},

	requestAgentReply(terminalKey: string, body: { readonly t: string; readonly [key: string]: unknown }, replyType: string, timeoutMs?: number) {
		return controller?.requestAgentReply(terminalKey, body, replyType, timeoutMs) ?? Promise.reject(new Error('PC との接続が切れています'));
	},

	updateClaudeSetting(terminalKey: string, setting: 'model' | 'effort', value: string) {
		return controller?.updateClaudeSetting(terminalKey, setting, value)
			?? Promise.resolve<AgentMessageSendResult>({ status: 'rejected', message: 'PC との接続が切れています' });
	},

	requestAgentActivityDetail(terminalKey: string, activityId: string) {
		return controller?.requestAgentActivityDetail(terminalKey, activityId) ?? Promise.reject(new Error('not connected'));
	},

	requestAgentToolFullText(terminalKey: string, rev: number) {
		return controller?.requestAgentToolFullText(terminalKey, rev) ?? Promise.reject(new Error('not connected'));
	},

	requestAgentToolImage(terminalKey: string, rev: number, index: number) {
		return controller?.requestAgentToolImage(terminalKey, rev, index) ?? Promise.reject(new Error('not connected'));
	},

	requestAgentShellOutput(terminalKey: string, shellIds: readonly string[], lines: number) {
		return controller?.requestAgentShellOutput(terminalKey, shellIds, lines) ?? Promise.reject(new Error('PC との接続が切れています'));
	},

	stopAgentShell(terminalKey: string, shellId: string) {
		return controller?.stopAgentShell(terminalKey, shellId)
			?? Promise.resolve<AgentMessageSendResult>({ status: 'rejected', message: 'PC との接続が切れています' });
	},

	createTerminal(ws?: string) {
		if (ws !== undefined && !isActiveWorkspace(ws)) {
			console.warn('[appState] ignored createTerminal for a workspace of another PC');
			return;
		}
		controller?.createTerminal(ws);
	},

	attachAgent(terminalKey: string) {
		controller?.attachAgent(terminalKey);
	},

	detachAgent(terminalKey: string) {
		controller?.detachAgent(terminalKey);
	},

	refreshAgent(terminalKey: string) {
		controller?.refreshAgent(terminalKey);
	},

	requestAgentModelCatalog(terminalKey: string) {
		controller?.requestAgentModelCatalog(terminalKey);
	},

	requestAgentCommandCatalog(terminalKey: string) {
		return controller?.requestAgentCommandCatalog(terminalKey) ?? false;
	},

	clearAgentSlashRejection(terminalKey: string, requestId: string) {
		controller?.clearAgentSlashRejection(terminalKey, requestId);
	},

	closeAgentPanel(terminalKey: string) {
		return controller?.closeAgentPanel(terminalKey) ?? Promise.resolve({ status: 'rejected' as const, message: 'PC との接続が切れています' });
	},

	updateAgentSettings(terminalKey: string, model: string, effort: string) {
		controller?.updateAgentSettings(terminalKey, model, effort);
	},

	setSelectedWs(ws: string) {
		set({ selectedWs: ws, selectedTerminalKey: undefined });
	},

	setSelectedHost(id: string) {
		set({ selectedHostId: id });
	},

	setHomeShowAllWorkspaces(value: boolean) {
		set({ homeShowAllWorkspaces: value });
	},

	setHomePreferences(next: HomeListPreferences) {
		set({ homePreferences: next });
		secureKeyStore.setItem('homeListPreferences', JSON.stringify(next)).catch(err => console.warn('[appState] failed to save homeListPreferences', err));
	},

	setSidebarCollapsed(value: boolean, options?: { readonly persist?: boolean }) {
		set({ sidebarCollapsed: value });
		if (options?.persist === false) {
			return;
		}
		secureKeyStore.setItem('sidebarCollapsed', JSON.stringify(value)).catch(err => console.warn('[appState] failed to save sidebarCollapsed', err));
	},

	setSelectedTerminalKey(terminalKey: string | undefined) {
		set({ selectedTerminalKey: terminalKey });
	},

	setBrowserSelection(selection: BrowserSelection | undefined) {
		set({ browserSelection: selection });
	},

	setViewingTerminalKey(terminalKey: string | undefined) {
		set({ viewingTerminalKey: terminalKey });
	},

	setNotifyPref(key: 'agentDone' | 'agentQuestion' | 'suppressWhenPcFocused' | 'includeContent', enabled: boolean) {
		const next = { ...useAppStore.getState().notifyPrefs, [key]: enabled };
		set({ notifyPrefs: next });
		secureKeyStore.setItem('notifyPrefs', JSON.stringify(next)).catch(err => console.warn('[appState] failed to save notifyPrefs', err));
		// PC側にも同期する（アプリ未起動時のAPNsリモートプッシュはPC側で抑制判定するため）。
		// **繋いでいる全PCへ送る**。いま見ているPCだけに送ると、裏のPCは古い設定のまま
		// プッシュを送り続け、「アプリを閉じているときだけ、切ったはずの通知が鳴る」になる。
		// オフライン中のPCには再接続時のフックで追いつく。
		for (const runtime of runtimes.values()) {
			runtime.controller.sendNotifyPrefs(next);
		}
	},

	setChatFontSize(size) {
		const next = normalizeChatFontSize(size);
		set({ chatFontSize: next });
		saveChatFontSize(secureKeyStore, next).catch(err => console.warn('[appState] failed to save chatFontSize', err));
	},

	setModelHidden(agent, id, hidden) {
		const current = useAppStore.getState().hiddenModels;
		const next = withModelHidden(current, agent, id, hidden);
		if (next === current) {
			return;
		}
		set({ hiddenModels: next });
		if (hiddenModelOpsBeforeLoad !== undefined) {
			// 読み込み前は保存値を知らないので書かず、読み込み後に保存値へ当て直す
			hiddenModelOpsBeforeLoad.push({ agent, id, hidden });
			return;
		}
		saveHiddenModels(secureKeyStore, next).catch(err => console.warn('[appState] failed to save hiddenModels', err));
	},

	setTerminalPref(key, value) {
		const next = { ...useAppStore.getState().terminalPrefs, [key]: value };
		set({ terminalPrefs: next });
		secureKeyStore.setItem('terminalPrefs', JSON.stringify(next)).catch(err => console.warn('[appState] failed to save terminalPrefs', err));
		// 幅合わせを切ったら、その場でPCへ「申告を取り下げる」を送る（PCの寸法が戻る）。
		// ターミナル画面を開いていなくても効かせたいので、画面側の副作用に頼らずここでも撃つ。
		// 入れ直したときは、ターミナル画面が実測した寸法で改めて申告される。
		if (key === 'matchPcWidth' && value === false) {
			useAppStore.getState().setTerminalViewport(undefined);
		}
	},

	setTerminalViewport(viewport: TerminalViewport | undefined) {
		// 申告は「いま見ているPC」だけに送る（裏のPCのターミナルを勝手に細くしない）。
		// 取り下げは**繋いでいる全PCへ送る**。PCを切り替えてからターミナル画面を離れると、
		// アクティブPCだけに送る作りでは切り替え前のPCに取り下げが届かず、そのPCの
		// ターミナルが細いまま取り残される（しかも controller が値を保持しているため、
		// 再接続時のattachで細い寸法を申告し直してしまう）。
		if (viewport === undefined) {
			for (const runtime of runtimes.values()) {
				runtime.controller.setTerminalViewport(undefined);
			}
			return;
		}
		controller?.setTerminalViewport(viewport);
	},

	clearNotifications(pcId?: string) {
		const target = pcId === undefined || pcId === activePcId ? controller : runtimes.get(pcId)?.controller;
		target?.clearNotifications();
	},

	dismissNotification(id: string, pcId?: string) {
		const target = pcId === undefined || pcId === activePcId ? controller : runtimes.get(pcId)?.controller;
		target?.dismissNotification(id);
	},

	markNotificationSeen(pcId: string | undefined, id: string) {
		const target = pcId === undefined || pcId === activePcId ? controller : runtimes.get(pcId)?.controller;
		target?.markNotificationSeen(id);
	},

	markAsyncQuestionNotificationsSeen(terminalKey: string, interactionIds: readonly string[]) {
		const pcId = activePcId;
		const target = controller;
		if (pcId === undefined || target === undefined || interactionIds.length === 0) {
			return;
		}
		const wanted = new Set(interactionIds);
		const agentToken = useAppStore.getState().workspace?.terminals.find(terminal => terminal.terminalKey === terminalKey)?.agentToken;
		for (const id of target.notificationIdsForInteractions(terminalKey, agentToken, wanted)) {
			target.markNotificationSeen(id);
		}
		void listPresentedNotifications().then(async presented => {
			const matching = presented.filter(notification => {
				const data = notification.data;
				const interactionId = data?.['interactionId'];
				return (data?.['pcId'] === undefined || data['pcId'] === pcId) && typeof interactionId === 'string' && wanted.has(interactionId);
			});
			for (const notification of matching) {
				const notifyId = notification.data?.['notifyId'];
				if (typeof notifyId === 'string' && notifyId.length > 0) {
					target.markNotificationSeen(notifyId);
				}
			}
			if (matching.length > 0) {
				await dismissPresentedNotifications(matching.map(notification => notification.identifier));
			}
		}).catch(err => console.warn('[appState] failed to clear the notifications of closed questions', err));
	},

	markAgentNotificationsSeen(terminalKey: string) {
		const pcId = activePcId;
		const target = controller;
		// 裏にいる間（画面は開いたまま）に届いた通知は見ていない
		if (pcId === undefined || target === undefined || RNAppState.currentState !== 'active') {
			return;
		}
		const agentToken = useAppStore.getState().workspace?.terminals.find(terminal => terminal.terminalKey === terminalKey)?.agentToken;
		for (const id of target.settledNotificationIdsFor(terminalKey, agentToken)) {
			target.markNotificationSeen(id);
		}
		// 通知センターに残っている分（プッシュだけで届いた・アプリを落とす前の通知）も、この端末から消して PC へ伝える。
		void listPresentedNotifications().then(async presented => {
			const seen = selectSeenOnOpen(presented, { pcId, terminalKey, agentToken });
			for (const id of seen.notifyIds) {
				target.markNotificationSeen(id);
			}
			if (seen.identifiers.length > 0) {
				await dismissPresentedNotifications(seen.identifiers);
			}
		}).catch(err => console.warn('[appState] failed to clear seen notifications', err));
	},

	scmStatus(ws: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmStatus(ws);
	},

	scmDiff(ws: string, path?: string, staged?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmDiff(ws, path, staged);
	},

	scmCommit(ws: string, message: string, all: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmCommit(ws, message, all);
	},

	scmLog(ws: string, opts?: { limit?: number; skip?: number }) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmLog(ws, opts);
	},

	scmCommitFiles(ws: string, hash: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmCommitFiles(ws, hash);
	},

	worktreeForm(options?: { agentsOnly?: boolean; ws?: string }) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.worktreeForm(options);
	},

	createWorktree(opts: { repo: string; name?: string; branch?: string; base?: string; prompt?: string; agent?: string; model?: string; effort?: string; permission?: string; runSetup?: boolean }) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.createWorktree(opts);
	},

	launchAgent(opts: { ws: string; agent: string; prompt?: string; model?: string; effort?: string; permission?: string }) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(opts.ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.launchAgent(opts);
	},

	presetList(ws: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.presetList(ws);
	},

	presetRun(ws: string, key: string, signature: string, confirmed?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.presetRun(ws, key, signature, confirmed);
	},

	noteGet(ws: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.noteGet(ws);
	},

	noteSet(ws: string, text: string, options?: SpaceNoteSetOptions, pcId?: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if ((pcId !== undefined && pcId !== activePcId) || !isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.noteSet(ws, text, options);
	},

	fsList(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsList(ws, path);
	},

	fsResolveLink(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsResolveLink(ws, path);
	},

	fsRead(ws: string, path: string, highlight?: boolean, htmlImages?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsRead(ws, path, highlight, htmlImages);
	},

	fsHtmlImage(ws: string, path: string, token: string, index: number) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsHtmlImage(ws, path, token, index);
	},

	fsXlsx(ws: string, path: string, sheet?: number) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsXlsx(ws, path, sheet);
	},

	fsPdf(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsPdf(ws, path);
	},

	fsDocx(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsDocx(ws, path);
	},

	fsMedia(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsMedia(ws, path);
	},

	fsFind(ws: string, query: string, dir?: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsFind(ws, query, dir);
	},

	fsGrep(ws: string, query: string, dir?: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.fsGrep(ws, query, dir);
	},

	fsUpload(name: string, dataBase64: string, ws?: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.fsUpload(name, dataBase64, ws);
	},

	fsHighlight(text: string, lang?: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.fsHighlight(text, lang);
	},

	scmXlsxDiff(ws: string, path: string) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		if (!isActiveWorkspace(ws)) { return Promise.reject(wrongPcWorkspaceError()); }
		return controller.scmXlsxDiff(ws, path);
	},

	usageDashboard(bypassCache?: boolean, windowId?: number) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.usageDashboard(bypassCache, windowId);
	},

	rtkSavings(bypassCache?: boolean, windowId?: number) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.rtkSavings(bypassCache, windowId);
	},

	rateLimits(bypassCache?: boolean, windowId?: number, claudeHost?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.rateLimits(bypassCache, windowId, claudeHost);
	},

	githubUsage(bypassCache?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.githubUsage(bypassCache);
	},

	systemResources(bypassCache?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.systemResources(bypassCache);
	},

	spaceDisk(bypassCache?: boolean) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.spaceDisk(bypassCache);
	},

	usageRequesterFor(pcId: string) {
		return runtimes.get(pcId)?.controller;
	},

	pcWorkspaceFor(pcId: string) {
		// つながっていない間の状態は古い（切断しても消えない）。古い一覧で「もう無い」と決めつけないよう、
		// PC とやり取りできている間だけ返す。
		const state = runtimes.get(pcId)?.state;
		return state !== undefined && state.connection === 'online' && state.pcOnline && state.sessionProtocolReady ? state.workspace : undefined;
	},

	usageTargets() {
		// 機械のハッシュを広告しない PC の接続先は、別の機械として扱う（`buildUsageTargets`）。
		return buildUsageTargets(pcOrder
			.map(id => runtimes.get(id))
			.filter((runtime): runtime is PcRuntime => runtime !== undefined)
			.map(runtime => ({ pcId: runtime.pc.id, workspace: runtime.state.workspace })));
	},

	browserTargets(scope?: BrowserTargetsScope) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.browserTargets(scope);
	},

	browserStart(targetId: string, scope?: BrowserTargetsScope) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.browserStart(targetId, scope);
	},

	browserStop(keepFrame?: boolean) {
		return controller?.browserStop(keepFrame) ?? Promise.resolve();
	},

	browserInput(input) {
		controller?.browserInput(input);
	},

	setJpegFramesSuspended(suspended) {
		controller?.setJpegFramesSuspended(suspended);
	},

	webrtcOffer(targetId, sdp, sid) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.webrtcOffer(targetId, sdp, sid);
	},

	webrtcSendIce(candidate, sid) {
		controller?.webrtcSendIce(candidate, sid);
	},

	webrtcStop(sid) {
		controller?.webrtcStop(sid);
	},

	setWebrtcIceHandler(sid, handler) {
		if (controller) {
			controller.webrtcIceHandler = { sid, fn: handler };
		}
	},

	clearWebrtcIceHandler(sid) {
		if (controller && controller.webrtcIceHandler?.sid === sid) {
			controller.webrtcIceHandler = undefined;
		}
	},

	voiceSubscribe(sid) {
		if (!controller) { return Promise.reject(new Error('not initialized')); }
		return controller.voiceSubscribe(sid);
	},

	voiceUnsubscribe(sid) {
		controller?.voiceUnsubscribe(sid);
	},

	setVoiceClipHandler(sid, handler) {
		if (controller) {
			controller.voiceClipHandler = { sid, fn: handler };
		}
	},

	clearVoiceClipHandler(sid) {
		if (controller && controller.voiceClipHandler?.sid === sid) {
			controller.voiceClipHandler = undefined;
		}
	},

	fetchTurnIceServers() {
		return controller?.fetchTurnIceServers() ?? Promise.resolve([]);
	},
}));

/**
 * 「接続の記録」（W2-22）の診断に渡す PC の一覧。リレーの URL は台帳の資格情報から取る
 * （画面と報告には出さず、到達の確認にだけ使う）。
 */
export function connectionDiagnosticPcs(): DiagnosticPc[] {
	return pcOrder
		.map(id => runtimes.get(id))
		.filter((runtime): runtime is PcRuntime => runtime !== undefined)
		.map(runtime => ({
			id: runtime.pc.id,
			name: runtime.pc.name,
			relayUrl: runtime.pc.creds.relayUrl,
			connection: runtime.state.connection,
			pcOnline: runtime.state.pcOnline,
			pairingRejected: runtime.state.pairingRejected,
			updateRequired: runtime.state.updateRequired,
		}));
}

// --- 新しい機能から PC へ要求を送る公開口（W2-17 の土台） -----------------------------------------
//
// 新しい機能は store.ts / 上の AppState を触らずに、ここの 3 つだけで PC の登録表
// （`paradisMobileRequestHandlers.ts`）とやり取りする。`pcId` を省くといま見ている PC。

function runtimeControllerOf(pcId: string | undefined): MobileController | undefined {
	return pcId === undefined || pcId === activePcId ? controller : runtimes.get(pcId)?.controller;
}

/** その PC がその機能を広告しているか。広告の無い古い PC・知らない PC は false。 */
export function pcHasCapabilityFor(pcId: string | undefined, name: string): boolean {
	return runtimeControllerOf(pcId)?.hasPcCapability(name) ?? false;
}

/**
 * 新しい種類の要求を PC へ送り、応答の本文で resolve する（`MobileController.requestPc`）。
 * 送る前に {@link pcHasCapabilityFor}（画面なら `usePcCapability`）で PC が受けられるかを確かめること。
 */
export function sendPcRequest<T = Record<string, unknown>>(pcId: string | undefined, channel: 'scm' | 'fs', body: { readonly t: string; readonly ws?: string; readonly [key: string]: unknown }, options?: { readonly timeoutMs?: number }): Promise<T> {
	const target = runtimeControllerOf(pcId);
	return target !== undefined ? target.requestPc<T>(channel, body, options) : Promise.reject(new PcUnreachableError('not initialized'));
}

/** その PC の内蔵ブラウザのブックマーク（`browser.bookmarks.v1`。`MobileController.browserBookmarks`）。 */
export function fetchBrowserBookmarks(pcId: string | undefined): ReturnType<MobileController['browserBookmarks']> {
	const target = runtimeControllerOf(pcId);
	return target !== undefined ? target.browserBookmarks() : Promise.reject(new Error('not initialized'));
}

/** 条件に合う購読を、そのコントローラへ付け替える（同じコントローラなら何もしない）。 */
function attachPcMessageSubscriptions(matches: (subscription: PcMessageSubscription) => boolean, target: MobileController | undefined): void {
	for (const subscription of pcMessageSubscriptions) {
		if (!matches(subscription) || subscription.attached?.controller === target) {
			continue;
		}
		subscription.attached?.disposable.dispose();
		subscription.attached = target !== undefined ? { controller: target, disposable: target.onPcMessage(subscription.channel, subscription.listener) } : undefined;
	}
}

/** Rex 連携の受け口（いま見ている PC に付いて行く。1 つだけ。features/rex/rexWire.ts）。 */
let rexSubscription: { readonly listener: (pcId: string, message: unknown) => void; attached: { readonly controller: MobileController; readonly disposable: MobileDisposable } | undefined } | undefined;

function attachRexSubscription(target: MobileController | undefined): void {
	const subscription = rexSubscription;
	if (subscription === undefined || subscription.attached?.controller === target) {
		return;
	}
	subscription.attached?.disposable.dispose();
	subscription.attached = undefined;
	const pcId = activePcId;
	if (target !== undefined && pcId !== undefined) {
		subscription.attached = { controller: target, disposable: target.onRexMessage(message => subscription.listener(pcId, message)) };
	}
}

/** Rex 連携の term のメッセージを、いま見ている PC から受ける（PC を切り替えると付け替わる）。返り値の dispose で外す。 */
export function onRexMessage(listener: (pcId: string, message: unknown) => void): MobileDisposable {
	rexSubscription?.attached?.disposable.dispose();
	const subscription: NonNullable<typeof rexSubscription> = { listener, attached: undefined };
	rexSubscription = subscription;
	attachRexSubscription(controller);
	return {
		dispose: () => {
			subscription.attached?.disposable.dispose();
			subscription.attached = undefined;
			if (rexSubscription === subscription) {
				rexSubscription = undefined;
			}
		},
	};
}

/**
 * Rex 連携のメッセージをその PC へ送る。送れなければ false。見ていない PC（切り替える前の PC）にも送れるので、
 * 画面の後始末（`rex-close`・`rex-watch off`）は PC を切り替えた後でも元の PC へ届く。
 */
export function sendRexMessage(pcId: string, message: { readonly t: string; readonly [key: string]: unknown }): boolean {
	return runtimeControllerOf(pcId)?.sendRexMessage(message) ?? false;
}

/**
 * PC が `id` を付けずに送ってくるメッセージを購読する（`MobileController.onPcMessage`）。
 * `pcId` を名指しするとその PC に（ペアリングし直してコントローラが作り直されても）付いて行き、
 * 省くといま見ている PC に付いて行く（PC を切り替えると付け替わる）。コントローラがまだ無くても、
 * できた時点で付く。返り値の dispose で外す。
 */
export function onPcMessage(pcId: string | undefined, channel: 'scm' | 'fs', listener: (message: PcPushMessage) => void): MobileDisposable {
	const subscription: PcMessageSubscription = { pcId, channel, listener, attached: undefined };
	pcMessageSubscriptions.add(subscription);
	attachPcMessageSubscriptions(candidate => candidate === subscription, runtimeControllerOf(pcId));
	return {
		dispose: () => {
			pcMessageSubscriptions.delete(subscription);
			subscription.attached?.disposable.dispose();
			subscription.attached = undefined;
		},
	};
}

// --- PC の［PC の幅に戻す］（W2-19） ------------------------------------------------------------------

/** いま見ている PC で、そのターミナルの幅を PC 側で戻されたか。 */
export function isTerminalViewportRevoked(terminalKey: string): boolean {
	return controller?.isTerminalViewportRevoked(terminalKey) ?? false;
}

/**
 * いま見ている PC で、ターミナルの幅を PC 側で戻された（`revoked: true`）・［再び合わせる］で戻した
 * （`revoked: false`）ことを知らせる。PC を切り替えると付いていかないので、画面は PC ごとに付け直すこと
 * （ターミナルの画面は PC とターミナルごとに作り直される）。
 */
export function onTerminalViewportRevoked(listener: (terminalKey: string, revoked: boolean) => void): MobileDisposable {
	return controller?.onTerminalViewportRevoked(listener) ?? { dispose: () => { } };
}

/** ［再び合わせる］。PC に戻されたターミナルへ、いまの寸法を申告し直す。 */
export function reclaimTerminalViewport(terminalKey: string): void {
	controller?.reclaimTerminalViewport(terminalKey);
}
