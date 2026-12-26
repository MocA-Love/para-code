/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// モバイルリレー機能の設定キー・IPCチャネル契約・共有型。
//
// アーキテクチャ（設計書 §4）:
//  - shared process: リレーWSS接続 + E2E暗号 + フレーム多重化を所有（ウィンドウreloadに非依存、
//    Node webcryptoでX25519が確実に動く）
//  - renderer(window): 自ワークスペースのターミナル/状態を提供し、ペアリングUIを表示
// 両者は ISharedProcessService の IPC チャネル（下記）で接続する。

import type { IParadisRexServerStatus } from '../../rexBridge/common/paradisRexModel.js';
import { Event } from '../../../../base/common/event.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IParadisWorktreeGitCommandResult } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';
import { IParadisMobileWindowHost } from './paradisMobileHost.js';
import { ChannelId } from './paradisMobileProtocol.js';
import { IParadisMobileBrowserScopeSnapshot } from './paradisMobileBrowserScope.js';
import { PARADIS_MOBILE_PROTOCOL_VERSION } from './paradisMobileCompat.js';
import { IParadisMobileWindowLease } from './paradisMobileWindowLease.js';
import { ParadisAgentCommandDeliveryResult } from './paradisAgentCommandLifecycle.js';
import type { IParadisMobileDoNotDisturbState } from './paradisMobileDoNotDisturb.js';
import type { IParadisMobileHumanAskSummary } from './paradisMobileHumanAsks.js';
import type { IParadisMobileLinkMetricsRaw, IParadisMobileLinkMetricsSnapshot } from './paradisMobileLinkMetrics.js';
import type { ParadisBindingScope } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import type { IParadisRemoteShellOutputRequest } from './paradisRemoteShellOutput.js';
import type { ParadisCodexAutoContinuePhase } from './paradisCodexOverloadContinue.js';
import type { IParadisMobileProjectSection, IParadisMobileSpaceSection } from './paradisMobileSections.js';

// ---- 設定キー ----

/** リレー接続の常駐を有効化する。ペアリング済みデバイスがあれば起動時に自動接続。 */
export const PARADIS_MOBILE_ENABLED_KEY = 'paradis.mobile.enabled';
/** リレーのベースURL（セルフホスト用）。 */
export const PARADIS_MOBILE_RELAY_URL_KEY = 'paradis.mobile.relayUrl';
/** モバイルアプリのPC一覧に出すこのPCの表示名。空ならホスト名を使う。 */
export const PARADIS_MOBILE_PC_NAME_KEY = 'paradis.mobile.pcName';

/** モバイルへ送るPC表示名の上限（ペアリングURIのQR情報量を増やしすぎないため）。 */
export const PARADIS_MOBILE_PC_NAME_MAX_LENGTH = 64;

/**
 * モバイルのPC一覧に出す表示名を決める。設定値が空ならホスト名を使い、`.local` のような
 * mDNSサフィックスは落とす（「MacBook-Pro.local」ではなく「MacBook-Pro」と出したい）。
 * どちらも空なら undefined を返し、モバイル側の既定名に任せる。
 */
export function paradisFormatPcName(configured: string | undefined, hostname: string | undefined): string | undefined {
	const explicit = configured?.trim();
	if (explicit) {
		return explicit.slice(0, PARADIS_MOBILE_PC_NAME_MAX_LENGTH);
	}
	const host = hostname?.trim().replace(/\.(local|lan|home|localdomain)\.?$/i, '');
	return host ? host.slice(0, PARADIS_MOBILE_PC_NAME_MAX_LENGTH) : undefined;
}

/** PC 側で端末に付ける別名の長さの上限（端末が名乗る名前と同じ）。 */
export const PARADIS_MOBILE_DEVICE_ALIAS_MAX_LENGTH = 64;

/** 別名の入力を整える。前後の空白を落として上限で切り、空なら `undefined`（別名を外す）。 */
export function paradisNormalizeMobileDeviceAlias(alias: string | undefined): string | undefined {
	const trimmed = alias?.trim().slice(0, PARADIS_MOBILE_DEVICE_ALIAS_MAX_LENGTH).trim();
	return trimmed ? trimmed : undefined;
}

// 2026-07-05 デプロイ済み（本番Cloudflareアカウント、app/relay/wrangler.jsonc参照）。
export const PARADIS_MOBILE_DEFAULT_RELAY_URL = 'wss://para-mobile-relay.cloudflare8234.workers.dev';

// ---- IPC チャネル ----

export const PARADIS_MOBILE_RELAY_CHANNEL = 'paradisMobileRelay';
/**
 * complete/operation sequence/Renderer世代を必須化した公開PC↔mobile契約。
 * 実体と互換の窓（どの版の相手まで話せるか）は paradisMobileCompat.ts（アプリと共有）が持つ。
 */
export { PARADIS_MOBILE_PROTOCOL_VERSION };

/** Keeps pending terminal ownership unassigned instead of guessing the active space. */
export function paradisResolveMobileTerminalStateKey(
	recordedStateKey: string | undefined,
	resolvedScope: ParadisBindingScope,
	activeStateKey: string | undefined,
): string | undefined {
	if (recordedStateKey !== undefined) {
		return recordedStateKey;
	}
	return resolvedScope.kind === 'managed'
		? resolvedScope.stateKey
		: resolvedScope.kind === 'unscoped'
			? activeStateKey
			: undefined;
}

export interface IParadisConfirmedAgentPanes {
	readonly revision: number;
	readonly tokens: readonly string[];
	/**
	 * そのうち、hook が原理的に届かない場所で動いているぶん（いまは WSL のディストロの中）。
	 *
	 * PC 側の「動いているエージェント」一覧は本来 hook 由来の状態だけを根拠にしており、
	 * それで足りている環境にわざわざ弱い根拠（作業フォルダの一致だけで結び付けた推定）を
	 * 持ち込むと、外部のターミナルで動かしているエージェントを取り違えて並べてしまう。
	 * hook が届かない場所に限って、この弱い根拠を許すために切り出す。
	 */
	readonly tokensOutsideHookReach: readonly string[];
}

/** protocol v2: renderer が shared process へ同期するワークスペース。 */
export interface IParadisMobileWindowWorkspaceV2 {
	readonly id: string;
	readonly name: string;
	readonly color?: string;
	readonly branch?: string;
	readonly parent?: string;
	readonly pr?: { readonly number: number; readonly state: 'open' | 'draft' | 'merged' | 'closed'; readonly url: string };
	/**
	 * スペースのメモ（PC版 Workspaces ビュー下部のメモ欄）のチェックリスト集計。
	 * 本文は state に載せず、必要になった時点で scm チャネルの noteGet で取りに行く。
	 * チェックリストが1件も無いスペースでは省略する。
	 */
	readonly note?: { readonly open: number; readonly done: number };
	/**
	 * PC 側の Workspaces ビューでピン留めされているか。ピン留めしたスペースは、
	 * 親リポジトリを折りたたんでもドロワーに表示され続ける。
	 */
	readonly pinned?: boolean;
	/**
	 * リポジトリの項目だけ: 入っているプロジェクトのセクション（Q601。色は `#rrggbb`）。未分類なら無い。
	 * `state.sections.v1`（`paradisMobileSections.ts`）。
	 */
	readonly section?: IParadisMobileProjectSection;
	/** ワークツリーの項目だけ: 入っているスペースのセクション（Q683）。セクションなしなら無い。`state.sections.v1`。 */
	readonly spaceSection?: IParadisMobileSpaceSection;
}

/** PC本体のバッテリー状態（Live Activity等の表示用）。level は 0〜100 の整数。 */
export interface IParadisMobileDesktopBattery {
	readonly level: number;
	readonly charging: boolean;
}

/**
 * PC本体（マシン全体）のリソース使用量。モバイルのワークスペースドロワーが
 * バッテリーと並べて常時表示する。Para Code だけの使用量ではないことに注意
 * （内訳は「システム」画面が別途リクエストで取る）。
 *
 * 常時配信なので、値は必ず paradisRoundMobileResources() で丸めてから載せる。
 * 丸めないと数値が動くたびに desktop state 全体を再送してしまう。
 */
export interface IParadisMobileDesktopResources {
	/** マシン全体のCPU使用率（0〜100）。まだ算出できていない間は未配信。 */
	readonly cpu?: number;
	/** 物理メモリの使用中（バイト）。 */
	readonly memUsed: number;
	readonly memTotal: number;
	/** 主ボリューム（ホームのある側）の空き（バイト）。読めなかった場合は未配信。 */
	readonly diskFree?: number;
	readonly diskTotal?: number;
}

/** protocol v2: renderer 内のターミナル。id はこのウィンドウ内でのみ一意。 */
export interface IParadisMobileWindowTerminalV2 {
	readonly terminalKey: string;
	readonly id: number;
	readonly title: string;
	readonly ws?: string;
	readonly agent?: boolean;
	readonly agentToken?: string;
	readonly agentStatus?: string;
	readonly cols?: number;
	readonly rows?: number;
	/**
	 * エージェントと確かめる前のペインのトークン（`agentToken` が無いときだけ）。renderer から shared process へ渡すだけで、
	 * shared process は Bot のペインを引く（`botId`）のにだけ使い、モバイルへは送らない。Bot のペインは起動の直後や
	 * エージェントが終わった後もエージェントと確かめられていないことがあり、その間も Bot のペインとして知らせるため。
	 */
	readonly paneToken?: string;
}

/** protocol v2: renderer 一つ分の状態。 */
export interface IParadisMobileWindowStateV2 {
	readonly activeWs: string | undefined;
	readonly workspaces: readonly IParadisMobileWindowWorkspaceV2[];
	readonly terminals: readonly IParadisMobileWindowTerminalV2[];
	/** PC本体のバッテリー（取得できたrendererのみ付与。同一PCなので全windowで同値）。 */
	readonly battery?: IParadisMobileDesktopBattery;
	/** このウィンドウが繋がっている接続先（ローカル/SSHリモート等）。未配信＝接続先不明。 */
	readonly host?: IParadisMobileWindowHost;
}

/** protocol v2: shared process が付与する、全ウィンドウで一意なワークスペース。 */
export interface IParadisMobileWorkspaceV2 extends Omit<IParadisMobileWindowWorkspaceV2, 'id' | 'parent'> {
	readonly id: string;
	readonly sourceId: string;
	readonly windowId: number;
	readonly parent?: string;
}

/** protocol v3: shared process が付与する所有Renderer付きターミナル。 */
export interface IParadisMobileTerminalV3 extends Omit<IParadisMobileWindowTerminalV2, 'paneToken'> {
	readonly windowId: number;
	readonly rendererGeneration: number;
	/**
	 * そのペインが Bot のペインなら Bot の id（`bots.page.v1`。設定がオフ・Bot でないなら無い）。エージェントと確かめる前の
	 * ペイン（`agent` の無い行）にも付く。アプリはこの印の付いた行を普通のターミナルの一覧から外し、Bot のページから開く。
	 */
	readonly botId?: string;
}

/**
 * Desktop State に載せる Bot 1 つ（`bots.page.v1`。PC の画面の帯と同じ値）。専用フォルダの名前・パス・ペインのトークンは
 * 載せない。数は台帳の上限（50）までで、名前は 64 字まで。
 */
export interface IParadisMobileBot {
	readonly id: string;
	readonly name: string;
	readonly agent: string;
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	readonly faceColor: string;
	readonly faceShape: string;
	readonly paused: boolean;
	readonly pinned: boolean;
	/** 「あなたの番」の数（PC の帯の数の丸と同じ）。 */
	readonly needsYou: number;
	readonly openItems: number;
	readonly openSuggestions: number;
	readonly activity: string;
	readonly lastActivityAt: number;
	/** 会話のペインが無く、前の会話が残っている（PC の帯の「眠っています」。`bots.status.v1`）。眠っていなければ載せない。 */
	readonly sleeping?: true;
	/** 会話のエージェントが止まっている理由（`activity` が `idle` のときだけ。`bots.status.v1`）。 */
	readonly halt?: IParadisMobileBotHalt;
}

/** {@link IParadisMobileBot.halt}（PC の `ParadisBotPaneHalt` と同じ形）。 */
export type IParadisMobileBotHalt =
	| { readonly kind: 'notFound' }
	| { readonly kind: 'exited'; readonly exitCode?: number }
	| { readonly kind: 'needsUser' };

/** protocol v3: Main manifest上のRendererと、そのstate同期barrier。 */
export interface IParadisMobileRendererStateV3 {
	readonly windowId: number;
	readonly rendererGeneration: number;
	readonly ready: boolean;
	/** このウィンドウが繋がっている接続先（ローカル/SSHリモート等）。未配信＝接続先不明。 */
	readonly host?: IParadisMobileWindowHost;
}

/** protocol v3: モバイルへ送る全PCウィンドウの統合状態。 */
export interface IParadisMobileDesktopStateV3 {
	readonly protocolVersion: typeof PARADIS_MOBILE_PROTOCOL_VERSION;
	/**
	 * このPCが受け入れる、いちばん古いアプリの版（W2-17。旧PCでは未配信＝版の完全一致しか受けない）。
	 * アプリはこれと自分の版から「アプリが古い／PCが古い」を判定する（paradisEvaluateMobileCompat）。
	 */
	readonly minCompatibleMobile: number;
	/** このPCが実装している capability（W2-17。旧PCでは未配信＝何も持っていない扱い）。 */
	readonly capabilities: readonly string[];
	readonly fsUploadEncoding: 'fs-binary-v1';
	/** protocol v3内の追加能力。未指定の旧PCへモバイルが音声通知の購読を送らないための判定用。 */
	readonly voiceClips: 'relay-v1';
	readonly desktopEpoch: string;
	readonly revision: number;
	readonly complete: boolean;
	readonly renderers: readonly IParadisMobileRendererStateV3[];
	readonly activeWs: string | undefined;
	readonly workspaces: readonly IParadisMobileWorkspaceV2[];
	readonly terminals: readonly IParadisMobileTerminalV3[];
	/** PC本体のバッテリー（旧PCでは未配信。モバイルはLive Activity等の表示に使う）。 */
	readonly battery?: IParadisMobileDesktopBattery;
	/** PC本体（マシン全体）のCPU/メモリ/ディスク（旧PCでは未配信）。 */
	readonly resources?: IParadisMobileDesktopResources;
	/**
	 * このPCの表示名（旧PCでは未配信）。モバイルが複数PCとペアリングしているときに
	 * 一覧で見分けるために使う。設定 `paradis.mobile.pcName` が空ならホスト名。
	 */
	readonly pcName?: string;
	/**
	 * このPCの機械の印（OS の機械 ID の sha256 の hex。`vs/paradis/node/paradisMachineId.ts`）。
	 * 旧PC・読めなかったときは未配信。SSH 先の印（`renderers[].host.machineIdHash`）と同じ計算なので、
	 * モバイルは「あるPCの SSH 先が、別にペアリングしたPCそのもの」を見分けて使用量を二重に数えない。
	 */
	readonly machineIdHash?: string;
	/**
	 * PC のおやすみモード（`notify.dnd-remote.v1` の PC だけ。どのウィンドウもまだ報告していなければ未配信）。
	 * 状態が変わったときだけ revision を進めて送り直す（`paradisMobileDoNotDisturb.ts`）。
	 */
	readonly doNotDisturb?: IParadisMobileDoNotDisturbState;
	/** Bot の一覧（`bots.page.v1` の PC で、設定 `paradis.bots.enabled` がオンの間だけ。並びは台帳のまま）。 */
	readonly bots?: readonly IParadisMobileBot[];
	/** スマホの要対応に出す「人が答えるもの」の台帳の件数と印（human-ask.v1。中身は fs の `humanAsks`）。 */
	readonly humanAsks?: IParadisMobileHumanAskSummary;
}

/** shared process の接続状態。 */
export type ParadisMobileConnectionState = 'disabled' | 'disconnected' | 'connecting' | 'online';

/** ペアリングした端末 1 台の、PC が持っている情報（「モバイル」のタブの表）。 */
export interface IParadisMobileDeviceStatus {
	readonly mobileId: string;
	/** 端末がペアリングのときに名乗った名前。 */
	readonly name: string;
	/** PC 側で付けた別名（{@link IParadisMobileRelayService.renameDevice}）。無ければ {@link name} を出す。 */
	readonly alias?: string;
	/** いま繋がっているか（`onlineMobiles` と同じ数え方: 今のプロトコルで話せる接続）。旧版の shared process は送らない。 */
	readonly online?: boolean;
	/** ペアリングした時刻（epoch ms）。記録を始める前にペアリングした端末には無い。 */
	readonly pairedAt?: number;
	/** 最後に繋がっていた時刻（epoch ms）。一度も記録していなければ無い。 */
	readonly lastSeenAt?: number;
	/** 端末の通知の設定の実効値（アプリから同期されたもの。PC からは変えない）。旧版の shared process は送らない。 */
	readonly notify?: IParadisMobileDeviceNotifySettings;
}

/** 端末の通知の設定の実効値（`paradisNotifyDelivery.ts` が配信で使うのと同じ解釈）。 */
export interface IParadisMobileDeviceNotifySettings {
	readonly agentDone: boolean;
	readonly agentQuestion: boolean;
	readonly pcFocusQuiet: boolean;
	readonly includeContent: boolean;
}

/** 現在のリレー状態のスナップショット。 */
export interface IParadisMobileStatus {
	readonly state: ParadisMobileConnectionState;
	readonly deviceId: string | undefined;
	/** 承認済みモバイルデバイスの表示名一覧。 */
	readonly pairedDevices: readonly string[];
	/**
	 * 承認済みモバイルデバイスの id と表示名（`pairedDevices` と同じ順）。表示名は端末の名前なので重なりうる。
	 * 失効は名前ではなくこの id で指す（同じ名前の別の端末まで外さないため）。
	 */
	readonly pairedMobiles?: readonly IParadisMobileDeviceStatus[];
	/** 現在オンラインのモバイル接続数。 */
	readonly onlineMobiles: number;
	/** モバイルに見せているこの PC の名前（設定 `paradis.mobile.pcName`、空ならホスト名）。旧版の shared process は送らない。 */
	readonly pcName?: string;
	/**
	 * 保存済みの pcToken をリレーが拒否しており、再ペアリングしない限り復帰しない状態。
	 * WebSocket の close 1006 だけでは認証拒否と経路断を区別できないため、HTTPでの確認が
	 * 取れたときにだけ true になる（判別できない間は undefined のまま）。
	 */
	readonly unauthorized?: boolean;
	/**
	 * 保存した鍵とペアリング台帳を読めなかった（読めていれば undefined）。
	 * - `corrupt`: 壊れていたので日時付きの名前へ退避した。ペアリングし直せば新しく作られる
	 * - `unreadable` / `undecryptable`: ファイルを残したまま接続を止めている。
	 *   {@link IParadisMobileRelayService.retryLoadState} で読み直すか、
	 *   {@link IParadisMobileRelayService.discardUnreadableState} で退避して作り直す
	 */
	readonly storeProblem?: 'unreadable' | 'corrupt' | 'undecryptable';
}

/** ペアリング開始時に renderer へ返す、QR/検証コード表示用の情報。 */
export interface IParadisMobilePairingSession {
	readonly deviceId: string;
	/** QRコードにエンコードする paracode-mobile://pair URI。 */
	readonly pairingUri: string;
	/** このペアリングセッションの失効時刻（epoch ms）。 */
	readonly expiresAt: number;
	/** このペアリングの id。{@link IParadisMobileRelayService.cancelPairing} に渡すと、このペアリングだけを断る。 */
	readonly pairId?: string;
}

/**
 * `cancelPairing(requestedPairId)` が今のペアリング（`currentPairId`）を断るか。id を渡さない古い呼び出しは今のものを断る。
 * 渡したときは同じ id のときだけ（小窓を開いたまま接続をやり直すと、前の小窓が閉じたときに新しいペアリングを断らない）。
 */
export function paradisCancelsCurrentPairing(currentPairId: string | undefined, requestedPairId?: string): boolean {
	return currentPairId !== undefined && (requestedPairId === undefined || currentPairId === requestedPairId);
}

/** ペアリング進行イベント（shared process → renderer）。`pairId` は {@link IParadisMobilePairingSession.pairId} と同じもの。 */
export type ParadisMobilePairingEvent =
	// モバイルが接続してハンドシェイクが進み、SAS検証コードが確定した
	| { readonly kind: 'awaiting-approval'; readonly pairId: string; readonly sasCode: string; readonly proposedName: string }
	// ペアリング成立
	| { readonly kind: 'paired'; readonly pairId: string; readonly deviceName: string }
	// タイムアウト/失敗/拒否
	| { readonly kind: 'failed'; readonly pairId: string; readonly reason: string };

/** renderer ⇔ shared process のフレーム。 */
export interface IParadisMobileInboundFrame {
	readonly ch: ChannelId;
	readonly ws: string | undefined;
	readonly seq: number;
	readonly payload: VSBuffer;
	/**
	 * 対象/送信元モバイルのID。
	 * - shared process → renderer（受信）: フレームの送信元モバイル。
	 * - renderer → shared process（送信）: 宛先モバイル。省略時は全オンラインモバイルへ
	 *   ブロードキャスト（state スナップショット等、全デバイス共通の情報向け）。指定時は
	 *   そのモバイルにのみ送る（ターミナル出力など、要求元だけに返すべき情報向け。M-2）。
	 */
	readonly mobileId?: string;
}

/**
 * onInboundFrame のIPCワイヤ形式。IParadisMobileInboundFrameオブジェクトをそのままイベント
 * データにすると、IPCの引数シリアライザがpayload(VSBuffer)をネストされたプロパティとして
 * JSON.stringifyしてしまいバイト列が壊れる（sendFrameと同じ理由）。タプル配列にすると
 * 各要素がトップレベル値としてシリアライズされ、VSBufferが正しくバイナリのまま転送される。
 */
export type ParadisMobileInboundFrameWire = readonly [ch: ChannelId, ws: string | undefined, seq: number, payload: VSBuffer, mobileId: string | undefined];

/** renderer 発のフレームの送り方の結果（{@link IParadisMobileRelayService.sendFrame}）。 */
export type ParadisMobileFrameSendResult = 'sent' | 'cancelled' | 'failed' | 'busy' | 'closed' | 'stale';

export type ParadisMobileTerminalOperationStatus = 'accepted' | 'stale-epoch' | 'terminal-not-found' | 'failed' | 'stale-renderer' | 'outcome-unknown';

/** Renderer宛フレームをwindow IDだけでなく起動世代にも固定する。 */
export function paradisMobileWindowRoute(windowId: number, windowSession: string, rendererGeneration: number): string {
	return `window:${windowId}:${rendererGeneration}:${windowSession}`;
}

/**
 * shared process 側チャネルが公開するメソッド/イベント（renderer から call/listen する）。
 * ProxyChannel.fromService で自動チャネル化するため、メソッドは async、イベントは Event<T> とする。
 */
export interface IParadisMobileRelayService {
	readonly _serviceBrand: undefined;

	// 起動時初期化（enabled と relayUrl を渡す。renderer から1回呼ぶ）
	initialize(enabled: boolean, relayUrl: string | undefined): Promise<void>;

	// 状態
	readonly onDidChangeStatus: Event<IParadisMobileStatus>;
	getStatus(): Promise<IParadisMobileStatus>;
	/** Rex 連携の「Rex サーバー」の様子（設定の画面）。 */
	readonly onDidChangeRexStatus: Event<IParadisRexServerStatus>;
	getRexStatus(): Promise<IParadisRexServerStatus>;
	/** 設定の「確かめる」。連携がオンなら Rex につないでみる。 */
	probeRex(): Promise<IParadisRexServerStatus>;
	/**
	 * そのモバイルが State の要求で広告した capability（W2-17）。オフライン・未交渉・W2-17 より前の
	 * アプリは `undefined`（`paradisHasMobileCapability` に渡すと false になる）。
	 */
	getMobileCapabilities(mobileId: string): Promise<readonly string[] | undefined>;
	/**
	 * そのモバイルとのセッションで話している版（窓の中で PC とアプリの古い方）。オフライン・未交渉は `undefined`。
	 * PC から送る形を版で変えるときの判断に使う（今は版 3 しか無い）。
	 */
	getMobileWireVersion(mobileId: string): Promise<number | undefined>;

	// 有効/無効
	setEnabled(enabled: boolean): Promise<void>;

	/**
	 * モバイルのPC一覧に出す、このPCの表示名を設定する。renderer が設定値（空ならホスト名）を
	 * 解決して渡す。desktop state とペアリングURIの両方に載る。
	 */
	setPcName(pcName: string | undefined): Promise<void>;

	/**
	 * PC のおやすみモードの今の状態を渡す（各ウィンドウの renderer が、変わったとき・期限が来たとき・起動時に呼ぶ）。
	 * 値が変わったときだけ desktop state を送り直す（`notify.dnd-remote.v1`）。
	 */
	setDoNotDisturb(state: IParadisMobileDoNotDisturbState): Promise<void>;

	// ペアリング
	readonly onPairingEvent: Event<ParadisMobilePairingEvent>;
	/** resetRegistration は失効した登録を捨てて作り直す（接続済みモバイルは全て解除される）。 */
	beginPairing(resetRegistration?: boolean): Promise<IParadisMobilePairingSession>;
	/**
	 * 番号を見せた要求を承認する。`pairId` は番号を見せたペアリングのもの。それが今のペアリングでない・期限が切れた・
	 * リレーへ送れないときは、承認せずに失敗を返す。
	 */
	approvePairing(pairId: string): Promise<void>;
	/** `pairId` を渡すと、今のペアリングがそれと同じときだけ断る（後から始めた別のペアリングを断らない）。 */
	cancelPairing(pairId?: string): Promise<void>;
	/**
	 * 承認済みデバイスを失効させる。`mobileId` を渡せばその端末だけ、無ければ `deviceName` の名前の端末を外す。
	 * 台帳を保存できなくても、その端末の接続は切ってから失敗を返す。
	 */
	revokeDevice(deviceName: string, mobileId?: string): Promise<void>;
	/**
	 * 端末に PC 側の別名を付ける（端末が名乗った名前は残す）。空白だけ・`undefined` なら別名を外す。
	 * 長さは {@link PARADIS_MOBILE_DEVICE_ALIAS_MAX_LENGTH} で切る。台帳を保存できなければ失敗を返す。
	 */
	renameDevice(mobileId: string, alias: string | undefined): Promise<void>;
	/**
	 * 読めなかった鍵とペアリング台帳を読み直す（ファイルの権限を直したときなど）。復号できなかった
	 * （`undecryptable`）ときは、macOS の safeStorage が失敗をプロセスが終わるまで覚えているので、
	 * Para Code を再起動するまで読み直せない。
	 */
	retryLoadState(): Promise<void>;
	/** 「鍵を読めない」の通知を出す役を1つのウィンドウにだけ渡す（その理由で true を返すのは1回だけ）。 */
	claimStoreProblemNotice(problem: string): Promise<boolean>;
	/**
	 * 読めなかった鍵とペアリング台帳を日時付きの名前へ退避し、空の状態から作り直せるようにする。
	 * 接続済みのモバイルはすべて再ペアリングが要るので、呼び出し側で同意を取ってから呼ぶこと。
	 */
	discardUnreadableState(): Promise<void>;

	// フレーム: shared process が復号したモバイル→PCフレームを renderer へ配送
	readonly onInboundFrame: Event<ParadisMobileInboundFrameWire>;
	/** hookまたは検証済みtranscriptで実在セッションが確定したペイントークン一覧。 */
	readonly onDidChangeConfirmedAgentPanes: Event<IParadisConfirmedAgentPanes>;
	getConfirmedAgentPanes(): Promise<IParadisConfirmedAgentPanes>;
	/** shared process requests a fresh cwd/pane snapshot from the exact owning Renderer. */
	readonly onDidRequestAgentPaneSync: Event<IParadisMobileWindowLease>;
	// renderer → shared process: PC→モバイルフレームを封緘して送出。
	// payload(VSBuffer)はIPCの引数シリアライザがVSBufferをバイナリのまま転送できるよう
	// トップレベル引数として渡す（IParadisMobileInboundFrameオブジェクトへネストすると
	// serialize()のObject分岐でJSON.stringifyされ、VSBufferの中身が壊れる）。
	// 返り値は送り終えた結果（sent / cancelled / failed）と、送信の列へ積めなかった理由（busy＝送信前の列が上限、
	// closed＝暗号セッションが無い、stale＝lease が今の renderer のものでない）を区別する（設計 2.3）。
	sendFrame(lease: IParadisMobileWindowLease, ch: ChannelId, ws: string | undefined, mobileId: string | undefined, payload: VSBuffer): Promise<ParadisMobileFrameSendResult>;

	/** renderer 一つ分の protocol v2 状態を shared process の統合 registry へ同期する。 */
	syncTerminalWindow(lease: IParadisMobileWindowLease, state: IParadisMobileWindowStateV2): Promise<void>;
	/**
	 * renderer 一つ分の「ブラウザビュー → スペース」の台帳（browser.space.v1）。モバイルのブラウザの
	 * ページ一覧をスペースで絞るのに使う。State は送り直さない（台帳はページ一覧の要求のときに読む）。
	 * 受け取れたら true（その lease がまだ登録されていなければ false。Renderer は後で送り直す）。
	 */
	syncBrowserScopes(lease: IParadisMobileWindowLease, snapshot: IParadisMobileBrowserScopeSnapshot): Promise<boolean>;
	/** dispose された renderer の lease を、session が現在値と一致する場合だけ解除する。 */
	removeTerminalWindow(lease: IParadisMobileWindowLease): Promise<void>;
	/** Rendererで実際に操作が完了した後、そのleaseからだけ最終結果を確定する。 */
	completeTerminalOperation(lease: IParadisMobileWindowLease, mobileId: string, operationId: string, status: ParadisMobileTerminalOperationStatus): Promise<void>;

	// --- SSH 接続先 transcript の写し -----------------------------------------------------------
	//
	// エージェントの会話本文は transcript を tail して読むが、shared process からは接続先の
	// ディスクに手が届かない。接続中のウィンドウが読んで手元へ写し、tailer にはその写しを
	// 読ませる。ここはその受け渡し。

	/** 写すべき接続先 transcript の一覧（空いているもの＋自分が担当しているもの）。 */
	listRemoteTranscriptMirrors(ownerId: string): Promise<readonly string[]>;
	/**
	 * 担当を取り、接続先の次に読む位置を得る。取れなければ -1。
	 * remoteSize は担当が見た接続先の大きさ。写しを一から作るときは、その末尾の窓から写し始める位置が返る。
	 */
	beginRemoteTranscriptMirror(ownerId: string, remotePath: string, remoteSize?: number): Promise<number>;
	/**
	 * 接続先から読んだ続きを写しへ足し、次に読む位置を得る（窓の始まりへ飛ぶことがある）。担当を失ったときは -1。
	 * data はIPCの引数シリアライザがバイナリのまま運べるようトップレベル引数で渡す
	 * （オブジェクトへネストするとJSON化されて中身が壊れる）。
	 * catchingUp は、写し始めた時点で接続先に既にあった分（過去の会話）を写しているときに true。
	 */
	appendRemoteTranscriptMirror(ownerId: string, remotePath: string, data: VSBuffer, catchingUp?: boolean): Promise<number>;
	/** 接続先のファイルが縮んだ（別セッションに置き換わった）とき、写しを捨てて 0 から取り直す。 */
	resetRemoteTranscriptMirror(ownerId: string, remotePath: string): Promise<number>;
	/** ウィンドウが閉じる・接続先が変わるときに担当を空ける。 */
	releaseRemoteTranscriptMirrors(ownerId: string): Promise<void>;
	/** 接続先の transcript を読めなかった（failed）・また読めた（!failed）。読めない間はチャットに知らせを出す。 */
	reportRemoteTranscriptMirrorReadFailure(ownerId: string, remotePath: string, failed: boolean): Promise<void>;
	/**
	 * SSH の接続先のバックグラウンドのシェルの出力を読む頼み（agent.shells.v1）。`ownerId` が自分（写しの担当）の
	 * ものだけに答える。取り決めは paradisRemoteShellOutput.ts。
	 */
	readonly onDidRequestRemoteShellOutput: Event<IParadisRemoteShellOutputRequest>;
	/** {@link onDidRequestRemoteShellOutput} の返事（接続先の REH の `readTails` の結果。読めなかったら null）。 */
	completeRemoteShellOutput(ownerId: string, requestId: string, result: unknown): Promise<void>;

	/**
	 * agentチャネル用: 「ターミナルinstanceId ⇔ ペイントークン」対応表の同期（ウィンドウ単位の全置換。
	 * shared process は全ウィンドウ共有のため、windowId で自ウィンドウの分だけを置き換える）。
	 * renderer がターミナル一覧の変化に合わせて呼び、ウィンドウを閉じる際は空配列で自分の分を消す。
	 * モバイルの端末操作はwindowId + terminalId、エージェント操作はさらにペイントークンで識別する。
	 */
	syncAgentPanes(lease: IParadisMobileWindowLease, revision: number, entries: readonly { terminalId: number; token: string; cwd?: string; ws?: string; pid?: number }[]): Promise<void>;
	/** rendererがAgent Actionを実行する直前に、shared processのsession epochを再検証して一度だけclaimする。 */
	claimAgentAction(mobileId: string, requestId: string, token: string, epoch: string, lease: IParadisMobileWindowLease): Promise<'claimed' | 'stale' | 'expired'>;
	/**
	 * Codex の自動の continue（モデルが混み合って止まったターン）について、ペインを持つウィンドウが知らせる。
	 * `claim` は送る直前の引き受けで、送ってよいときだけ true。
	 */
	reportCodexAutoContinue(token: string, requestId: string, phase: ParadisCodexAutoContinuePhase, lease: IParadisMobileWindowLease): Promise<boolean>;
	/** interactionキー列の待機区間ごとに、sessionとinteractionが継続中か再検証する。 */
	continueAgentInteraction(mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, lease: IParadisMobileWindowLease): Promise<'valid' | 'completed' | 'stale'>;
	/** renderer側のinteractionキー列が成功・失敗・取消のいずれかで終了したことを通知し、排他claimを解放する。 */
	finalizeAgentInteraction(mobileId: string, requestId: string, token: string, outcome: 'accepted' | 'failed', lease: IParadisMobileWindowLease): Promise<void>;
	/** 長時間Action完了時にsession/ownerがclaim時と同じか確認する。 */
	validateAgentAction(mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, lease: IParadisMobileWindowLease): Promise<boolean>;

	/**
	 * renderer → shared process: このウィンドウのフォーカス状態を報告する（PCフォーカス中の
	 * モバイル通知抑制、suppressWhenPcFocused用）。IHostService.hasFocusはウィンドウ単位・
	 * shared processは全ウィンドウ共有のため、windowIdキーで管理し「いずれかのウィンドウが
	 * フォーカス中ならPCフォーカス中」と判定する。ウィンドウを閉じる際は focused=false で送る。
	 */
	setPcFocus(lease: IParadisMobileWindowLease, focused: boolean): Promise<void>;

	/**
	 * agentチャネル用: ターミナルで `claude` / `codex` コマンドの実行開始を検知した (shell
	 * integration 由来)。起動の確定情報としては使わず、そのペインの cwd ベースのセッション探索を
	 * 前倒しするトリガーとしてのみ使う (実在する新しい transcript の発見をもって確定するため、
	 * `claude --help` のような空振りは誤検知にならない)。
	 * sessionId は resume・attach では対象の会話、Codex の fork では元の会話（fork 先ではない）。
	 */
	notifyAgentCliCommand(lease: IParadisMobileWindowLease, paneToken: string, generation: number, commandLine: string, agent: 'claude' | 'codex', mode: 'new' | 'resume' | 'fork' | 'attach', cwd: string | undefined, commandCwd?: string, sessionId?: string): Promise<ParadisAgentCommandDeliveryResult>;
	/**
	 * 対話型Agent CLIが終了した。TUI内resume監視と一時状態を解除する。
	 * @param suspended Ctrl+Z 等で止めただけ（`fg` で戻る）。許可待ち・質問中は解かない
	 */
	notifyAgentCliCommandFinished(lease: IParadisMobileWindowLease, paneToken: string, generation: number, suspended?: boolean): Promise<ParadisAgentCommandDeliveryResult>;

	/**
	 * agentチャネル用: SSH の接続先で動く Codex の rollout を、ウィンドウが接続先のディスクから見つけた
	 * （hook が届かない接続先でも会話を写すため。electron-browser/paradisRemoteCodexRolloutDiscovery.ts）。
	 * `remotePath` は接続先のパス。写すかどうかと、そのペインの会話として結び付けるかは shared process が決める。
	 * @param commandStartedAt ウィンドウが `codex` の起動を見た時刻。これより後に hook が届いていれば hook を正とする
	 * @returns `hooked` は hook が届いている（探すのをやめてよい）、`stale` はペインがもう無い
	 */
	noteRemoteAgentTranscript(lease: IParadisMobileWindowLease, paneToken: string, remoteAuthority: string, remotePath: string, commandStartedAt: number): Promise<'accepted' | 'ignored' | 'hooked' | 'stale'>;

	/** PTY表示からbest-effort抽出した経過時間等を既存ライブ状態へ補足する。 */
	notifyAgentTerminalHint(lease: IParadisMobileWindowLease, terminalId: number, hint: { readonly elapsedSeconds?: number; readonly tokenCount?: number }): Promise<void>;

	/** 通信の計測（F0。`paradisMobileLinkMetrics.ts`）が始まった・やめた。各ウィンドウの renderer も合わせる。 */
	readonly onDidChangeLinkMetricsEnabled: Event<boolean>;
	/** 通信の計測を始める（前の値は捨てる）・やめる（集めた値は書き出せる）。 */
	setLinkMetricsEnabled(enabled: boolean): Promise<void>;
	getLinkMetricsEnabled(): Promise<boolean>;
	/** renderer が数えた生の値を足す（計測中だけ）。 */
	mergeLinkMetrics(raw: IParadisMobileLinkMetricsRaw): Promise<void>;
	/** 集めた値の要約（時間・大きさ・件数だけ）。 */
	getLinkMetricsSnapshot(): Promise<IParadisMobileLinkMetricsSnapshot>;
}

/** runGit の結果。 */
// runGit の実体は paradisWorktreeGitChannel.ts (workspaceSwitch) に統合済み。同じ形の結果型を
// mobileRelay 側にも持つと、片方だけフィールドが増えたときに channel.call<T> の型が実体と
// 静かにずれるため、実体の型をそのまま使う。
export type IParadisGitResult = IParadisWorktreeGitCommandResult;
