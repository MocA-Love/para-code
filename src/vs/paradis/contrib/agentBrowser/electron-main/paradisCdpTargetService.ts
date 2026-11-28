/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// electron-main側で「browserView viewId → Chromium DevTools targetId」を解決する小さなサービス。
// shared process上のCDPゲートウェイ（paradisCdpGateway.ts）が、バインド済みページの
// targetId を突き止めて `/json/list` のフィルタや WebSocket プロキシの許可判定に使う。
// app.ts の PARA-PATCH 点から ProxyChannel.fromService で共有プロセス向けに公開される。

import * as electron from 'electron';
import type { NativeImage, WebContents } from 'electron';
import { timeout } from '../../../../base/common/async.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { basename } from '../../../../base/common/path.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { BrowserView } from '../../../../platform/browserView/electron-main/browserView.js';
import { ParadisAgentEmulationLedger, paradisEffectiveTouchEmulation, paradisEmulatedDocumentCaptureRect, paradisEmulatedScreenshotSize, paradisIsCdpEmulationMethod, paradisMergeEmulatedMedia, paradisParseTouchEmulation, paradisScaleCdpInputCoordinates } from '../../browserViewport/common/paradisBrowserViewportCdp.js';
import type { IBrowserViewMainService } from '../../../../platform/browserView/electron-main/browserViewMainService.js';
import { paraSetBrowserViewOpener } from '../../../../platform/browserView/electron-main/paraBrowserViewLoadWatchdog.js';
import { paraBrowserViewZoomShrink } from '../../../../platform/browserView/electron-main/paraBrowserViewZoom.js';
import type { PermissionCategory } from '../../../../platform/browserView/common/browserPermissions.js';
import { PARADIS_KEEP_PAGE_MAX_MS, paradisArmKeepPage, paradisDisarmKeepPage } from '../../../../platform/browserView/electron-main/paradisBrowserViewDialogs.js';
import { paradisAnswerPermissionRequest, paradisTakePermissionNotes } from '../../../../platform/browserView/electron-main/paradisBrowserPermissionRequests.js';
import { browserViewAutomationKeySignatureFromCdp, type BrowserViewAutomationKeyFailureReason, type IBrowserViewAutomationKeyFailureDetail } from '../../../../platform/browserView/common/paraBrowserViewAutomationInput.js';
import {
	IParadisCdpExactViewService,
	IParadisCdpFrameEvent,
	IParadisCdpInputDispatchResult,
	IParadisCdpScreenshotOptions,
	IParadisAgentCursorEvent,
	IParadisAgentPageScriptsChange,
	IParadisAgentPageScriptsSurface,
	IParadisExactBrowserViewDescriptor,
	PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH,
	PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH,
	paradisParseExactBrowserViewDescriptor,
	paradisParseExactBrowserViewId,
	paradisParseExactBrowserViewWindowId,
	paradisParseExactCdpScreenshotOptions,
	IParadisCdpInputCommand,
	paradisParseCdpInputCommand,
	paradisParsePageScriptOwner,
	IParadisExactViewEmulationResult,
} from '../common/paradisAgentBrowser.js';
import {
	PARADIS_EXACT_VIEW_FRAME_KEEPALIVE_INTERVAL_MS,
	ParadisExactViewFrameKeepaliveRegistry,
} from '../common/paradisExactViewFrameKeepalive.js';
import { ParadisCdpUpstreamPortPin } from './paradisCdpUpstreamPortPin.js';
import { IParadisAgentViewIdleTimer, PARADIS_AGENT_VIEW_IDLE_THROTTLE_MS, ParadisAgentViewIdleThrottle } from '../common/paradisAgentViewIdleThrottle.js';
import { paradisThawBrowserView } from '../../browserFreeze/electron-main/paradisBrowserViewFreezer.js';
import { IParadisCursorOwner, paradisCursorCaptureRange, paradisCursorStatusForMirror, paradisParseCursorPacing, paradisParseCursorStatusNote } from '../common/paradisCursorOverlay.js';
import { ParadisCursorOverlayController } from './paradisCursorOverlayController.js';
import { ParadisBrowserFocusDiagnosticsMain, paradisBrowserViewDiagnosticHost, paradisCreateBrowserFocusDiagnostics } from './paradisBrowserFocusDiagnosticsMain.js';
import { paradisParseBrowserDiagnosticNote } from '../common/paradisBrowserDiagnosticNote.js';
import { PARADIS_EXTENSION_PAGE_DENIED_MESSAGE } from '../common/paradisCdpExtensionScope.js';
import { paradisGuardChildWebContents, paradisSetExtensionNavigationGuard, paradisShowsExtensionPage } from './paradisExtensionNavigationGuard.js';
import { IParadisUpstreamInputMarker, paradisGuardExtensionInput, paradisInputGuardTab, paradisMarkDoneWithDeadline } from './paradisExtensionInputGuard.js';
import {
	IParadisAgentDownloadResult,
	IParadisCdpPageOpsService,
	IParadisPageOverridesResult,
	IParadisPageStorageDescription,
	IParadisPdfResult,
	IParadisPermissionAnswer,
	IParadisPermissionNote,
	PARADIS_PAGE_OPS_MAX_HIGHLIGHT_MS,
	paradisAgentMayAllowPermission,
	paradisParsePermissionName,
	paradisPaneStorageAffinity,
	paradisIsPageOpsOwnerKey,
	paradisParseHighlightRect,
	paradisParsePageOverridesRequest,
	IParadisInitScriptsResult,
	paradisParseInitScriptRequest,
	paradisParsePdfOptions,
} from '../common/paradisBrowserPageOps.js';
import { IParadisPageOpsTarget, ParadisBrowserPageOpsController } from './paradisBrowserPageOpsController.js';
import { paradisMarkAgentContextMenuInput } from '../../../../platform/browserView/common/paradisAgentContextMenu.js';
import { paradisDetectHumanCheck } from './paradisBrowserHumanCheck.js';
import { ParadisHumanCheckObservation } from '../common/paradisBrowserHumanCheck.js';
import { createHash } from 'crypto';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { BrowserViewStorageScope } from '../../../../platform/browserView/common/browserView.js';
import { paradisProfileIdFromSessionId } from '../../browserProfiles/common/paradisBrowserProfileId.js';
import { paradisAwaitAgentDownloadStart, paradisCancelAgentDownloadExpectation, paradisExpectAgentDownload, paradisGetAgentDownloadsTracker, paradisRecordChildWebContents, paradisSaveAgentFile, paradisSetWebContentsHeldByAgent } from '../../browserDownloads/electron-main/paradisAgentDownloads.js';
import { paradisSetAgentBackgroundThrottling } from '../../../../platform/browserView/electron-main/paradisAgentHold.js';

/** 上流ポートの問い合わせに答えるまでの上限。確定が間に合わなければ「まだ無い」と返す。 */
const UPSTREAM_PORT_ANSWER_TIMEOUT_MS = 1_500;

/** フレームの最小送信間隔（toJPEG は同期でそれなりに重いため、ペイント毎=最大60fpsを間引く）。 */
const FRAME_MIN_INTERVAL_MS = 150;

/** 1ターゲットぶんのフレーム購読状態（複数モバイルの同時ミラーは refCount でファンアウト共有）。 */
interface IFrameSubState {
	refCount: number;
	readonly wc: WebContents;
	lastSentAt: number;
	/** スロットルで抑制された最新フレーム（trailingタイマーで必ず送る）。 */
	pendingImage: NativeImage | undefined;
	trailingTimer: ReturnType<typeof setTimeout> | undefined;
	readonly destroyedListener: () => void;
}

/**
 * shared process から `PARADIS_CDP_TARGET_CHANNEL` 経由で呼ばれるサービス。
 * ProxyChannel.fromService でそのままチャネル化できるよう、公開メソッドはasyncのみ
 * （イベントは `onDid*` 命名で ProxyChannel がそのまま転送する）。
 * app.ts で1度だけ生成されるプロセス寿命のシングルトン前提（dispose経路は無い。
 * フレーム購読は shared process 側の stopFrameSubscription / webContents の destroyed で解放される）。
 */
/** CSS ビューポートの寸法と、それを測った時刻。 */
interface IParadisCursorViewport {
	readonly width: number;
	readonly height: number;
	readonly at: number;
}

/**
 * ビューポート寸法の控えを使い回す時間 (ms)。
 *
 * リサイズやズームで変わるが、その頻度は入力より桁違いに低い。長くすると変化直後の数手が
 * ずれ、短くすると入力のたびに CDP 往復が増える。
 */
const CURSOR_VIEWPORT_TTL_MS = 2_000;

/**
 * WebP の素通しの撮影で隠したカーソルを、shared process が戻しに来なくても戻すまでの時間（ms）。
 * 撮影の上限（30 秒）より長くする。shared process が落ちた・戻しの IPC が届かなかったときの保険。
 */
const RAW_CAPTURE_RESTORE_MS = 35_000;

/** エージェントの入力からこの時間（ms）の内に来た BrowserView のフォーカスは、利用者の操作とみなさない。 */
const AGENT_INPUT_FOCUS_ECHO_MS = 1_000;

/** PDF の既定のファイル名に使う、いまのページのタイトル（取れなければ `page`）。 */
function pageTitle(view: BrowserView): string {
	try {
		return view.webContents.getTitle() || 'page';
	} catch {
		return 'page';
	}
}

/**
 * そのペイン専用の保存領域の BrowserSession の id。upstream の `BrowserSession.getOrCreateAgent`
 * （browserSession.ts）が affinity から作る id と同じ式（`agent:` + sha256(`affinity:` + affinity)）。
 * upstream がこの式を変えると一致しなくなり、上書きは断られる側に倒れる。
 */
export function paradisPaneStorageSessionId(ownerKey: string): string {
	return `agent:${createHash('sha256').update(`affinity:${paradisPaneStorageAffinity(ownerKey)}`).digest('hex')}`;
}

/**
 * The user is working in the shared page (it has keyboard focus), so automation input is refused:
 * a synthetic click or keystroke would land in the middle of what they are doing. The text tells
 * the agent what actually unblocks it; "retry" alone made agents retry the same refused input.
 * Keeps the phrases the Sentry classifier keys on (paradisBrowserErrorReason.ts).
 */
const PARADIS_INPUT_REFUSED_USER_FOCUSED_MESSAGE = 'PARA_BROWSER_RETRYABLE: the bound BrowserView is focused by the user (the user is interacting with the page). Ask the user to click outside the page, for example on the terminal, and then retry.';
const PARADIS_INPUT_REFUSED_BECAME_FOCUSED_MESSAGE = 'PARA_BROWSER_RETRYABLE: the bound BrowserView became focused before input dispatch (the user started interacting with the page). Ask the user to click outside the page, for example on the terminal, and then retry.';

/** Agent-facing reason for a failed automation key suppression (no page data). */
function describeAutomationKeyFailure(reason: BrowserViewAutomationKeyFailureReason | undefined, detail?: IBrowserViewAutomationKeyFailureDetail): string {
	switch (reason) {
		case 'ack-timeout': return detail && detail.unansweredFrames !== ''
			// Which kinds of frames stayed silent (counts only, never their URLs).
			? `the page did not answer in time (frames that did not answer: ${detail.unansweredFrames}, of ${detail.awaitedFrames} waited for), it may be busy or still loading; retry in a moment`
			: 'the page did not answer in time, it may be busy; retry in a moment';
		case 'cleared': return 'the page navigated while the key was being prepared; retry';
		case 'frames-changed': return 'frames on the page changed while the key was being prepared; retry';
		case 'user-focus': return 'the user focused the page; ask the user to click outside the page, then retry';
		case 'rejected': return 'the user is interacting with the page; ask the user to click outside the page, then retry';
		case 'expectation-limit': return 'too many keys are in flight; retry';
		case 'no-frames':
		case 'view-unavailable': return 'the page is not ready; retry after it loads';
		default: return 'retry';
	}
}

/** Keeps why automation key suppression failed in the log and Sentry (the reason is a fixed word). */
function paradisReportAutomationKeyFailure(phase: 'register' | 'activate', reason: BrowserViewAutomationKeyFailureReason | undefined, detail?: IBrowserViewAutomationKeyFailureDetail): void {
	try {
		const frames = detail ? ` (unanswered frames: ${detail.unansweredFrames || 'none'}, waited for ${detail.awaitedFrames}, without preload ${detail.framesWithoutPreload})` : '';
		console.warn(`[ParadisCdpTargetService] automation key suppression could not be ${phase === 'register' ? 'registered' : 'activated'}: ${reason ?? 'unknown'}${frames}`);
		reportParadisDiagnosticError('owned', 'agent-browser', 'automation-key-suppression', new Error('Automation key suppression failed'), {
			safe_phase: phase,
			safe_reason: reason ?? 'unknown',
			...(detail ? { safe_unanswered_frames: detail.unansweredFrames || 'none', safe_awaited_frames: detail.awaitedFrames, safe_frames_without_preload: detail.framesWithoutPreload } : {}),
		}, 'warning');
	} catch {
		// Diagnostics must never change input delivery.
	}
}

/** At most one input-time frame nudge per view in this window (a click is three mouse events). */
const PARADIS_INPUT_FRAME_NUDGE_INTERVAL_MS = 500;

/** upstream の Agent ツールのキーの印を、送った命令の答えを待たずに閉じるまでの期限（ミリ秒）。 */
export const PARADIS_UPSTREAM_KEY_MARK_DEADLINE_MS = 10_000;

/**
 * page ops（印刷・認証・保存領域の上書き）の相手を BrowserView に戻す。BrowserView は IParadisPageOpsTarget の構造を持つ
 * （webContents と debugger.attach）のでそのまま渡せ、page ops の相手はどれも BrowserView。戻す向きの型の強制はここだけ。
 */
function paradisViewOfPageOpsTarget(target: IParadisPageOpsTarget): BrowserView {
	return target as unknown as BrowserView;
}

/** キーの準備（登録・有効化）がなぜ失敗したか。準備の途中でコールバックが埋める（診断と答えの文に使う）。 */
class ParadisAutomationKeyFailureNote {
	reason: BrowserViewAutomationKeyFailureReason | undefined;
	/** 答えなかったフレーム（ack-timeout のときだけ。種類と数だけ）。 */
	detail: IBrowserViewAutomationKeyFailureDetail | undefined;

	readonly onFailure = (reason: BrowserViewAutomationKeyFailureReason, _phase: 'register' | 'activate', detail?: IBrowserViewAutomationKeyFailureDetail): void => {
		this.reason = reason;
		this.detail = detail;
	};

	reset(): void {
		this.reason = undefined;
		this.detail = undefined;
	}
}

export class ParadisCdpTargetService implements IParadisCdpExactViewService, IParadisCdpPageOpsService {
	/** エージェントが CDP の命令で付けた大きさ（切断時に戻すため）。 */
	private readonly agentEmulation = new ParadisAgentEmulationLedger();
	/**
	 * エージェントが CDP で付けた色（`setEmulatedMedia`）とタッチの指定（ビューごと）。device の決める値と合わせて送り、
	 * upstream が上書きした後にも送り直す。持ち主は最後に送った CDP の接続で、その接続が切れたら外す。
	 */
	private readonly agentOverrides = new Map<string, { readonly owner: string; readonly media: unknown; readonly touch: boolean | undefined; readonly watch: IDisposable }>();

	private readonly frameSubs = new Map<string, IFrameSubState>();
	/** Hidden agent-bound views that need a periodic draw so viz keeps sending them BeginFrames. */
	private readonly frameKeepalive = new ParadisExactViewFrameKeepaliveRegistry();
	private frameKeepaliveTimer: ReturnType<typeof setInterval> | undefined;
	/**
	 * エージェントが手にしているタブのうち、今使っているものだけ抑制を切る台帳。手にしたまま
	 * {@link PARADIS_AGENT_VIEW_IDLE_THROTTLE_MS} 使われなければ抑制を戻し、次の道具の呼び出しでまた切る。
	 */
	private readonly idleThrottle: ParadisAgentViewIdleThrottle;
	/** Concrete BrowserView object → opaque lease. Weak keys must never be reversed into strong view references. */
	private readonly viewLeases = new WeakMap<object, string>();
	/**
	 * 子タブの viewId → 開いた元のタブの viewId。子タブは target=_blank・window.open・Ctrl/Cmd/中クリック・
	 * 右クリックの「新しいタブで開く」で開いたタブ（別ウィンドウで開いたものを含む）。共有したページから開いたタブを
	 * 同じペインへ共有するのに使う（{@link getOpenerViewId}）。子タブが閉じたら外す。
	 */
	private readonly openerViewIds = new Map<string, string>();
	private readonly _onDidFrame = new Emitter<IParadisCdpFrameEvent>();
	/** beginFrameSubscription 由来のフレーム（base64 JPEG）。全購読ターゲット共通、targetIdで振り分ける。 */
	readonly onDidFrame: Event<IParadisCdpFrameEvent> = this._onDidFrame.event;

	/** CSS ビューポート寸法の控え。入力のたびにページへ問い合わせないため。 */
	private readonly cursorViewports = new WeakMap<BrowserView, IParadisCursorViewport>();
	/**
	 * カーソルを取り下げるたびに進む世代。
	 *
	 * 寸法の測り直しを挟む回だけ `move` の発火が非同期になり、その隙に「取り下げ」が
	 * 割り込むと、消したはずのカーソルが後から復活してしまう。測る前の世代と突き合わせて落とす。
	 */
	private readonly cursorGenerations = new WeakMap<BrowserView, number>();
	/** WebP の素通しの撮影で隠したまま、まだ戻していない回数（exact descriptor ごと）。 */
	/** エージェントの入力を最後に配送した時刻（その直後のフォーカスを利用者のものと取り違えないため）。 */
	private readonly lastAgentInputAt = new WeakMap<BrowserView, number>();
	private readonly rawCaptureViews = new Map<string, { readonly view: BrowserView; readonly timer: ReturnType<typeof setTimeout> }[]>();
	private readonly _onDidChangeAgentCursor = new Emitter<IParadisAgentCursorEvent>();
	/**
	 * カーソル演出の写し。
	 *
	 * 演出そのものはページの中に描かれるので、そのページが画面に出ている限りは何もしなくても
	 * 映像に写る。写らないのは非表示のビューで、Chromium がフレームを作らないためカーソルの
	 * 移動も波紋もフラッシュも進まない。ブラウザ一覧はそういうページこそ見張る場所なので、
	 * 座標だけをここから流して、縮小映像の上へ描き直せるようにする。
	 */
	readonly onDidChangeAgentCursor: Event<IParadisAgentCursorEvent> = this._onDidChangeAgentCursor.event;

	/** 追加のブラウザ操作（追加ヘッダ・HTTP 認証・リクエストのルール・PDF・ハイライト）。 */
	private readonly pageOps = new ParadisBrowserPageOpsController(Date.now, (step, error) => {
		// 戻せなかった上書きは、タブの通信が止まったまま・ハイライトが残ったままになりうるので残す。
		console.warn(`[ParadisBrowserPageOps] could not undo ${step} on a browser tab`, error);
		reportParadisDiagnosticError('owned', 'agent-browser', 'page-ops-teardown', error, { safe_step: step }, 'warning');
	}, (target, count) => {
		const viewId = this.pageOpsViewIds.get(target);
		if (viewId !== undefined) {
			this._onDidChangeInitScripts.fire({ viewId, count });
		}
	});
	/** ページ操作の相手（BrowserView）の viewId。スクリプトの本数をワークベンチへ流すときに使う。 */
	private readonly pageOpsViewIds = new WeakMap<IParadisPageOpsTarget, string>();
	private readonly _onDidChangeInitScripts = new Emitter<IParadisAgentPageScriptsChange>();
	private readonly _onDidBlockExtensionNavigation = new Emitter<string>();
	/** {@link PARADIS_AGENT_PAGE_SCRIPTS_CHANNEL} で renderer へ出す面。 */
	readonly pageScriptsSurface: IParadisAgentPageScriptsSurface = {
		onDidChangeInitScripts: this._onDidChangeInitScripts.event,
		onDidBlockExtensionNavigation: this._onDidBlockExtensionNavigation.event,
		getInitScriptCounts: async () => this.pageOps.initScriptCounts().flatMap(([target, count]) => {
			const viewId = this.pageOpsViewIds.get(target);
			return viewId !== undefined ? [{ viewId, count }] : [];
		}),
		removeAllInitScripts: async (viewIdValue: unknown) => {
			const target = this.pageScriptsTarget(viewIdValue);
			return target ? this.pageOps.removeAllInitScripts(target) : 0;
		},
		listInitScripts: async (viewIdValue: unknown) => {
			const target = this.pageScriptsTarget(viewIdValue);
			return target ? this.pageOps.pageScriptEntries(target) : [];
		},
		removeInitScript: async (viewIdValue: unknown, idValue: unknown) => {
			const target = this.pageScriptsTarget(viewIdValue);
			return target && paradisIsInitScriptId(idValue) ? this.pageOps.removeInitScriptById(target, idValue) : 0;
		},
		getInitScriptSource: async (viewIdValue: unknown, idValue: unknown) => {
			const target = this.pageScriptsTarget(viewIdValue);
			return target && paradisIsInitScriptId(idValue) ? this.pageOps.initScriptSource(target, idValue) : undefined;
		},
	};

	/** スクリプトが置かれているタブのうち、ワークベンチの viewId に当たるもの。 */
	private pageScriptsTarget(viewIdValue: unknown): IParadisPageOpsTarget | undefined {
		if (typeof viewIdValue !== 'string') {
			return undefined;
		}
		return this.pageOps.initScriptCounts().map(([candidate]) => candidate).find(candidate => this.pageOpsViewIds.get(candidate) === viewIdValue);
	}

	constructor(
		private readonly browserViewMainService: IBrowserViewMainService,
		private readonly createViewLease: () => string = generateUuid,
		private readonly upstreamPortPin: ParadisCdpUpstreamPortPin = new ParadisCdpUpstreamPortPin(),
		/** エージェント操作を見せる合成カーソル演出。既定は「常に有効」（app.tsが設定を渡す）。 */
		private readonly cursorOverlay: ParadisCursorOverlayController = new ParadisCursorOverlayController(),
		/** キー入力の準備に失敗した理由をログと Sentry へ送る。テストでは差し替える。 */
		private readonly reportAutomationKeyFailure: (phase: 'register' | 'activate', reason: BrowserViewAutomationKeyFailureReason | undefined, detail?: IBrowserViewAutomationKeyFailureDetail) => void = paradisReportAutomationKeyFailure,
		/** 内蔵ブラウザのフォーカスと入力の失敗の診断（Sentry のパンくずとまとめのイベント）。テストの偽物では作らない。 */
		private readonly browserDiagnostics: ParadisBrowserFocusDiagnosticsMain | undefined = paradisCreateBrowserFocusDiagnostics(browserViewMainService),
		/** 使っていないタブの抑制を戻すタイマー。テストでは差し替える。 */
		idleThrottleTimer?: IParadisAgentViewIdleTimer,
	) {
		this.idleThrottle = new ParadisAgentViewIdleThrottle({
			wake: descriptor => this.applyAgentThrottling(descriptor, false),
			sleep: descriptor => this.applyAgentThrottling(descriptor, true),
		}, PARADIS_AGENT_VIEW_IDLE_THROTTLE_MS, idleThrottleTimer);
		// 子タブ（target=_blank・window.open・中クリック）を開いた元のタブを覚える。エージェントのタブから
		// 開いた子タブで始まったダウンロードも、エージェント由来として扱うため。テストの偽物には無い。
		const onDidCreateBrowserView = (browserViewMainService as Partial<IBrowserViewMainService>).onDidCreateBrowserView;
		if (typeof onDidCreateBrowserView === 'function') {
			onDidCreateBrowserView(event => this.onViewCreated(event.info.id, event.editorOpenRequest?.parentViewId));
		}
	}

	/**
	 * upstream の Agent ツール（BrowserView の debugger の sendCommand で Input.* を送る）の入力に、dispatchExactViewInput と
	 * 同じ自動入力の印を付ける。キーは準備・有効化・確定の後に送り（preload と main がそのキーを workbench へ送らないので、
	 * Para Code と拡張機能のショートカットが発火しない）、右クリックは Para Code の OS のメニューを出さない。座標は upstream の
	 * デバイスのエミュレーションの割り込みが先に倍率へ合わせてある。
	 */
	private upstreamInputMarker(view: BrowserView): IParadisUpstreamInputMarker {
		return {
			beforeSend: async (method, params) => {
				let zoomFactor = 1;
				try {
					zoomFactor = view.webContents.getZoomFactor();
				} catch {
					zoomFactor = 1;
				}
				paradisMarkAgentContextMenuInput(view.webContents, method, params, zoomFactor, Date.now(), 1);
				if (method !== 'Input.dispatchKeyEvent') {
					return undefined;
				}
				const signature = browserViewAutomationKeySignatureFromCdp(params);
				if (!signature) {
					throw new Error(`PARA_BROWSER_RETRYABLE: ${method} does not have a suppressible exact key signature`);
				}
				let failure: BrowserViewAutomationKeyFailureReason | undefined;
				let failureDetail: IBrowserViewAutomationKeyFailureDetail | undefined;
				const onFailure = (reason: BrowserViewAutomationKeyFailureReason, _phase: 'register' | 'activate', detail?: IBrowserViewAutomationKeyFailureDetail) => {
					failure = reason;
					failureDetail = detail;
				};
				const registration = await view.prepareAutomationKeyInput(signature, onFailure).catch(() => undefined);
				if (!registration) {
					throw new Error(`PARA_BROWSER_RETRYABLE: automation key suppression could not be registered (${describeAutomationKeyFailure(failure, failureDetail)})`);
				}
				const activated = await registration.activate().catch(() => false);
				if (!activated || !registration.commit()) {
					registration.cancel();
					throw new Error(`PARA_BROWSER_RETRYABLE: automation key suppression could not be activated (${describeAutomationKeyFailure(failure, failureDetail)})`);
				}
				return paradisMarkDoneWithDeadline(() => registration.complete(), PARADIS_UPSTREAM_KEY_MARK_DEADLINE_MS);
			},
		};
	}

	private onViewCreated(childViewId: string, parentViewId: string | undefined): void {
		this.watchViewForCursor(childViewId);
		try {
			// upstream の Agent ツール（CDP の Input.* を BrowserView の debugger の sendCommand で送る）も、ページの上の
			// 拡張の画面へは届けない（paradisExtensionInputGuard.ts）
			const created = this.browserViewMainService.tryGetBrowserView(childViewId);
			if (created && !created.webContents.isDestroyed()) {
				paradisInputGuardTab(created, this.upstreamInputMarker(created));
			}
		} catch {
			// ビューが既に閉じている。
		}
		try {
			// プロファイルのタブへ掛けた上書きは、そのプロファイルに別のタブが開かれたら外す
			// （利用者や別のペインがプロファイルを使い始めた）。
			const created = this.browserViewMainService.tryGetBrowserView(childViewId);
			if (created && !created.webContents.isDestroyed()) {
				this.pageOps.onTabOpenedInStorage(created.webContents.session, created);
			}
		} catch {
			// ビューが既に閉じている。
		}
		if (parentViewId === undefined) {
			return;
		}
		try {
			const child = this.browserViewMainService.tryGetBrowserView(childViewId);
			const parent = this.browserViewMainService.tryGetBrowserView(parentViewId);
			if (child && parent && !child.webContents.isDestroyed() && !parent.webContents.isDestroyed()) {
				// エージェントが手にしているタブから開いた子タブは、作られた時から拡張のページへの移動を止める
				paradisGuardChildWebContents(child.webContents, parent.webContents, { onBlocked: () => this._onDidBlockExtensionNavigation.fire(childViewId) });
				paradisRecordChildWebContents(child.webContents, parent.webContents);
				this.recordOpener(child, childViewId, parentViewId);
			}
		} catch {
			// ビューが既に閉じている。
		}
	}

	private recordOpener(child: BrowserView, childViewId: string, parentViewId: string): void {
		if (childViewId === parentViewId || this.openerViewIds.has(childViewId)) {
			return;
		}
		this.openerViewIds.set(childViewId, parentViewId);
		// エージェントのタブから開いた子タブも、読み込みの見張りでエージェントのタブとして扱う（誰も見ていない）
		paraSetBrowserViewOpener(childViewId, parentViewId);
		const closeListener = child.onDidClose(() => {
			closeListener.dispose();
			this.openerViewIds.delete(childViewId);
			paraSetBrowserViewOpener(childViewId, undefined);
		});
	}

	/**
	 * そのタブを開いた元のタブの viewId（{@link openerViewIds}）。タブがそのウィンドウのものでない・元のタブが
	 * 分からないときは null。shared process が、共有したページから開いたタブを同じペインへ共有してよいか確かめるのに使う。
	 */
	async getOpenerViewId(windowIdValue: unknown, viewIdValue: unknown): Promise<string | null> {
		const windowId = paradisParseExactBrowserViewWindowId(windowIdValue);
		const viewId = paradisParseExactBrowserViewId(viewIdValue);
		if (windowId === undefined || viewId === undefined) {
			return null;
		}
		const opener = this.openerViewIds.get(viewId);
		if (opener === undefined) {
			return null;
		}
		try {
			const view = this.browserViewMainService.tryGetBrowserView(viewId);
			if (!view || view.webContents.isDestroyed() || view.host.windowId !== windowId) {
				return null;
			}
		} catch {
			return null;
		}
		return opener;
	}

	/**
	 * カーソルの演出の後始末に要るビューの出来事を見張る。
	 *
	 * - 利用者がページを押してフォーカスを取ったら、エージェントのカーソルを消す（次のエージェントの入力で
	 *   戻る）。消す契機が入力を断ったときだけだと、最長 1 分（`idleMs`）利用者のポインタの横に残る
	 * - メインフレームが移動したら位置の台帳を忘れる（ページ側のカーソルは isolated world ごと消えている）
	 */
	private watchViewForCursor(viewId: string): void {
		let view: BrowserView | undefined;
		try {
			view = this.browserViewMainService.tryGetBrowserView(viewId);
		} catch {
			return;
		}
		if (!view || view.webContents.isDestroyed()) {
			return;
		}
		const target = view;
		const webContents = target.webContents;
		const onNavigate = () => this.cursorOverlay.onNavigated(target);
		const onDomReady = () => this.cursorOverlay.onDomReady(target);
		// ページ自身のフォーカスを見る。1.146 から onDidChangeFocus はホストのウィンドウの前面化でも
		// focused: true を出すので、別のアプリから戻っただけでカーソルが消えてしまう。
		const onFocus = () => {
			// エージェントの入力の直後のフォーカスは利用者のものではない（ページがエージェントの入力に
			// 応えてフォーカスを動かした）。そのときはカーソルを残す。
			const agentInputAt = this.lastAgentInputAt.get(target);
			if (agentInputAt === undefined || Date.now() - agentInputAt > AGENT_INPUT_FOCUS_ECHO_MS) {
				this.removeCursorOverlay(viewId, target);
			}
		};
		try {
			webContents.on('focus', onFocus);
			webContents.on('did-navigate', onNavigate);
			webContents.on('dom-ready', onDomReady);
		} catch {
			// 見張れなくても、次の move が少し長く待つだけ。
		}
		const closeListener = target.onDidClose(() => {
			closeListener.dispose();
			try {
				webContents.off('focus', onFocus);
				webContents.off('did-navigate', onNavigate);
				webContents.off('dom-ready', onDomReady);
			} catch {
				// 既に破棄済み。
			}
		});
	}

	/**
	 * カーソル演出を取り下げる。ページ側と一覧側の写しを必ず同時に片付ける。
	 *
	 * 別々に呼ぶと、片方だけ残った状態 (もう誰も操作していないページに一覧側のカーソルだけが
	 * 最大1分残る) が作れてしまう。
	 */
	private removeCursorOverlay(viewId: string, view: BrowserView): void {
		this.cursorOverlay.removeOverlay(view);
		this.cursorGenerations.set(view, (this.cursorGenerations.get(view) ?? 0) + 1);
		this._onDidChangeAgentCursor.fire({ viewId, kind: 'gone' });
	}

	/**
	 * マウス入力に合わせてカーソルの写しを流す。
	 *
	 * 座標はここで 0..1 へ正規化する。受け側 (別プロセスの一覧ウィンドウ) は、そのページの
	 * CSS ビューポートがどれだけの大きさか・どのディスプレイの倍率で撮られたかを知らない。
	 * ページのズームや端末エミュレーションが効いていると、撮影画像の寸法から逆算しても合わない。
	 *
	 * 寸法はページに聞く (`Page.getLayoutMetrics`) が、入力のたびに往復すると配送が遅れるので
	 * 短い間だけ覚えておく (モバイルミラーが同じ間引き方をしている)。まだ寸法を知らない間は
	 * 何も送らない —— 位置の分からないカーソルを出すより、1手ぶん遅れて出る方がよい。
	 */
	private async fireAgentCursorMove(viewId: string, view: BrowserView, params: Readonly<Record<string, unknown>>, durationMs: number, owner?: IParadisCursorOwner): Promise<void> {
		const { type, x, y } = params;
		if (type !== 'mousePressed' && type !== 'mouseMoved') {
			return;
		}
		if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
			return;
		}
		if (!this.cursorOverlay.isOverlayEnabled()) {
			return;
		}
		const generation = this.cursorGenerations.get(view) ?? 0;
		const viewport = await this.resolveCursorViewport(view);
		if (!viewport || (this.cursorGenerations.get(view) ?? 0) !== generation) {
			// 測っている間にページが手を離れた。ここで出すと、消したカーソルが復活する。
			return;
		}
		const nx = x / viewport.width;
		const ny = y / viewport.height;
		if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
			return;
		}
		this._onDidChangeAgentCursor.fire(type === 'mousePressed'
			? { viewId, kind: 'press', nx, ny, ...ownerOfEvent(owner) }
			: { viewId, kind: 'move', nx, ny, durationMs, ...ownerOfEvent(owner) });
	}

	/**
	 * CSS ビューポートの寸法。{@link CURSOR_VIEWPORT_TTL_MS} の間は前回の値を使い回す。
	 *
	 * `cssLayoutViewport` はスクロールバーを含まないが、サムネイルはビュー全幅の撮影なので、
	 * 右端では割合がわずかに 1 を超える。スクロールバーの上をホバーした一瞬だけカーソルが
	 * 消えるが、そこを直すために別の寸法を測りに行くほどのことではない。
	 */
	private async resolveCursorViewport(view: BrowserView): Promise<IParadisCursorViewport | undefined> {
		const cached = this.cursorViewports.get(view);
		const at = Date.now();
		if (cached && at - cached.at < CURSOR_VIEWPORT_TTL_MS) {
			return cached;
		}
		try {
			const metrics = await view.debugger.sendCommand('Page.getLayoutMetrics') as { readonly cssLayoutViewport?: { readonly clientWidth?: unknown; readonly clientHeight?: unknown } };
			const width = metrics?.cssLayoutViewport?.clientWidth;
			const height = metrics?.cssLayoutViewport?.clientHeight;
			if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) {
				return undefined;
			}
			const viewport = { width, height, at: Date.now() };
			this.cursorViewports.set(view, viewport);
			return viewport;
		} catch {
			// ページ遷移中などで測れないことがある。次の入力で測り直す。
			return undefined;
		}
	}

	/**
	 * 上流ポートの確定を始める（待たない）。app.ts が起動直後に1度だけ呼ぶ。
	 *
	 * `DevToolsActivePort` を2つ目のプロセスが上書きするより先に読むのが唯一の確実な手なので、
	 * shared process から聞かれるのを待たずに走らせる。コンストラクタでやらないのは、この
	 * サービスを組み立てるだけで Electron とファイルシステムに触りに行かせないため。
	 */
	pinUpstreamPort(): void {
		void this.upstreamPortPin.pin().catch(() => undefined);
	}

	/**
	 * shared process の CDP ゲートウェイが使う上流ポート。詳細は {@link ParadisCdpUpstreamPortPin}。
	 *
	 * 確定を待ち切らずに短く区切るのは、呼び出し側がブラウザ操作の途中にいるため。上流が使えない
	 * 構成では確定が成功しないので、待たせると操作のたびに固まって見える。取り逃しても確定は裏で
	 * 続き、次の問い合わせで返せる（そのときまでは従来どおり `DevToolsActivePort` へ落ちる）。
	 */
	async resolveUpstreamPort(): Promise<number | null> {
		return await this.upstreamPortPin.resolveWithin(UPSTREAM_PORT_ANSWER_TIMEOUT_MS) ?? null;
	}

	/**
	 * 対象ページの再描画プッシュ購読を開始する（ブラウザミラー用）。
	 * CDPの Page.startScreencast が Electron の WebContentsView 埋め込みページでは
	 * フレームを発火しないため、Electron 側の webContents.beginFrameSubscription を使う。
	 * 対象が見つからない・破棄済みの場合は false（呼び出し側はポーリングに留まる）。
	 */
	async startFrameSubscription(targetId: string): Promise<boolean> {
		const existing = this.frameSubs.get(targetId);
		if (existing) {
			existing.refCount++;
			return true;
		}
		const wc = electron.webContents.fromDevToolsTargetId(targetId);
		if (!wc || wc.isDestroyed()) {
			return false;
		}
		const state: IFrameSubState = {
			refCount: 1, wc, lastSentAt: 0, pendingImage: undefined, trailingTimer: undefined,
			destroyedListener: () => this.teardownFrameSubscription(targetId),
		};
		try {
			wc.beginFrameSubscription(false, image => this.handleFrame(targetId, image));
		} catch {
			return false;
		}
		this.frameSubs.set(targetId, state);
		wc.once('destroyed', state.destroyedListener);
		return true;
	}

	/**
	 * WebRTCミラー用: 次の1回の getDisplayMedia が指定targetIdのWebContentsView単体を
	 * キャプチャするよう arm する（one-shot、TTL付き）。実体は
	 * paradisBrowserMirrorCapture.ts のモジュール状態（app.ts の
	 * setDisplayMediaRequestHandler が paradisResolveMirrorCaptureFrame() で消費する）。
	 */
	async armMirrorCapture(targetId: string, windowId?: number, requestId?: string): Promise<void> {
		const { paradisArmMirrorCapture } = await import('../../browserMirror/electron-main/paradisBrowserMirrorCapture.js');
		paradisArmMirrorCapture(targetId, windowId, requestId);
	}

	/** 写しの準備をやめた要求（offer を renderer へ渡さなかった）の予約を取り消す。 */
	async disarmMirrorCapture(windowId: number | undefined, requestId: string): Promise<void> {
		const { paradisDisarmMirrorCapture } = await import('../../browserMirror/electron-main/paradisBrowserMirrorCapture.js');
		paradisDisarmMirrorCapture(windowId, requestId);
	}

	/** 購読の参照を1つ返す。最後の参照が消えたら endFrameSubscription する。 */
	async stopFrameSubscription(targetId: string): Promise<void> {
		const state = this.frameSubs.get(targetId);
		if (state && --state.refCount <= 0) {
			this.teardownFrameSubscription(targetId);
		}
	}

	/** WebRTCシグナルを対象BrowserViewのworkbench windowだけへ配送するための所有者解決。 */
	async resolveTargetWindowId(targetId: string): Promise<number | null> {
		for (const info of await this.browserViewMainService.getBrowserViews()) {
			const view = this.browserViewMainService.tryGetBrowserView(info.id);
			try {
				if (view?.debugger.targetId === targetId) {
					return info.host.windowId;
				}
			} catch { /* 破棄と競合したviewだけを飛ばして残りを調べる */ }
		}
		return null;
	}

	private teardownFrameSubscription(targetId: string): void {
		const state = this.frameSubs.get(targetId);
		if (!state) {
			return;
		}
		this.frameSubs.delete(targetId);
		if (state.trailingTimer !== undefined) {
			clearTimeout(state.trailingTimer);
		}
		if (!state.wc.isDestroyed()) {
			try {
				state.wc.endFrameSubscription();
			} catch { /* 破棄競合は無視 */ }
			state.wc.removeListener('destroyed', state.destroyedListener);
		}
	}

	private handleFrame(targetId: string, image: NativeImage): void {
		const state = this.frameSubs.get(targetId);
		if (!state) {
			return;
		}
		const now = Date.now();
		const elapsed = now - state.lastSentAt;
		if (elapsed >= FRAME_MIN_INTERVAL_MS) {
			state.lastSentAt = now;
			this.emitFrame(targetId, image);
			return;
		}
		// 間引き: 最新フレームだけ保持し、最小間隔の残り時間後に必ず送る（最終フレーム落ち防止）
		state.pendingImage = image;
		if (state.trailingTimer === undefined) {
			state.trailingTimer = setTimeout(() => {
				state.trailingTimer = undefined;
				const pending = state.pendingImage;
				state.pendingImage = undefined;
				if (pending && this.frameSubs.get(targetId) === state) {
					state.lastSentAt = Date.now();
					this.emitFrame(targetId, pending);
				}
			}, FRAME_MIN_INTERVAL_MS - elapsed);
		}
	}

	private emitFrame(targetId: string, image: NativeImage): void {
		try {
			const size = image.getSize();
			if (size.width <= 0 || size.height <= 0) {
				return;
			}
			this._onDidFrame.fire({
				targetId,
				data: image.toJPEG(60).toString('base64'),
				w: Math.round(size.width),
				h: Math.round(size.height),
			});
		} catch { /* 変換失敗は無視（次のペイントで回復する） */ }
	}

	/**
	 * browserView の viewId から Chromium DevTools の targetId を返す。
	 * ビューが存在しない（既に閉じられた）場合は null。
	 * targetId は `webContents.getOrCreateDevToolsTargetId()` 由来
	 * （BrowserViewDebugger.targetId）で、アプリ本体の remote-debugging
	 * エンドポイントの `/json/list` に現れる id と同一。
	 */
	async resolveTargetId(viewId: string): Promise<string | null> {
		const view = this.browserViewMainService.tryGetBrowserView(viewId);
		if (!view) {
			return null;
		}
		try {
			return view.debugger.targetId;
		} catch {
			return null;
		}
	}

	/**
	 * Resolve one concrete BrowserView object into an exact, copy-owned descriptor.
	 * Every object/owner/target check is repeated after target lookup so a reused viewId cannot
	 * turn an in-flight resolution into authority for its replacement.
	 */
	async resolveExactViewDescriptor(windowIdValue: unknown, viewIdValue: unknown): Promise<IParadisExactBrowserViewDescriptor | null> {
		const windowId = paradisParseExactBrowserViewWindowId(windowIdValue);
		const viewId = paradisParseExactBrowserViewId(viewIdValue);
		if (windowId === undefined || viewId === undefined) {
			return null;
		}

		const view = this.browserViewMainService.tryGetBrowserView(viewId);
		if (!view) {
			return null;
		}
		this.ensureViewInitializedForBind(view);
		const firstTargetId = this.readViewIdentity(view, windowId);
		if (firstTargetId === undefined) {
			return null;
		}
		if (this.browserViewMainService.tryGetBrowserView(viewId) !== view) {
			return null;
		}
		const secondTargetId = this.readViewIdentity(view, windowId);
		if (secondTargetId === undefined || secondTargetId !== firstTargetId) {
			return null;
		}

		const viewLease = this.getOrCreateViewLease(view);
		if (viewLease === undefined || this.browserViewMainService.tryGetBrowserView(viewId) !== view) {
			return null;
		}
		const finalTargetId = this.readViewIdentity(view, windowId);
		if (finalTargetId === undefined
			|| finalTargetId !== firstTargetId
			|| this.browserViewMainService.tryGetBrowserView(viewId) !== view) {
			return null;
		}
		return paradisParseExactBrowserViewDescriptor({ windowId, viewId, targetId: firstTargetId, viewLease }) ?? null;
	}

	/** Visibility from the exact descriptor object, checked both before and after reading state. */
	async isExactViewVisible(descriptorValue: unknown): Promise<boolean | null> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (descriptor === undefined) {
			return null;
		}
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			return null;
		}
		try {
			const visible = view.getState().visible;
			if (typeof visible !== 'boolean' || this.resolveExistingExactView(descriptor) !== view) {
				return null;
			}
			return visible;
		} catch {
			return null;
		}
	}

	/** 人の確認（Cloudflare）が出ているか。ビューが無ければ null（paradisBrowserHumanCheck.ts）。 */
	async detectExactViewHumanCheck(descriptorValue: unknown, alreadyReported: unknown): Promise<ParadisHumanCheckObservation | null> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const view = descriptor !== undefined ? this.resolveExistingExactView(descriptor) : undefined;
		if (!descriptor || !view) {
			return null;
		}
		if (paradisShowsExtensionPage(view.webContents)) {
			return null;
		}
		const observation = await paradisDetectHumanCheck(view.webContents, alreadyReported === true);
		return this.resolveExistingExactView(descriptor) === view ? observation : null;
	}

	/** Screenshot from the exact object, with authority revalidated after the await. */
	async captureExactViewScreenshot(descriptorValue: unknown, optionsValue: unknown): Promise<string | null> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const options = paradisParseExactCdpScreenshotOptions(optionsValue);
		if (descriptor === undefined || options === undefined) {
			return null;
		}
		const view = this.resolveExistingExactView(descriptor);
		// 拡張のページは撮らない（エージェントへ中身を見せない）
		if (!view || paradisShowsExtensionPage(view.webContents)) {
			return null;
		}
		// カーソル演出は撮影結果に写さない（既定）。撮影経路は非表示ビューも一時的に可視化して
		// 撮るため、可視かどうかに関わらず先に隠しておく必要がある。撮り終えたら元に戻し、
		// 「撮った」ことが分かるフラッシュを出す（フラッシュは撮影後なので画像には入らない）。
		await this.cursorOverlay.hideForCapture(view);
		let captured = false;
		try {
			const capture = await this.emulatedDocumentCapture(view, options);
			// 置き換えた撮影も、返った画像を置き換えた範囲の CSS の大きさへ揃える（ページの devicePixelRatio 倍で
			// 返る縮め方でも、画像の座標をページの座標のままにする。1 倍で返ればそのまま）
			const buffer = this.normalizeEmulatedScreenshot(view, await view.captureScreenshot(paradisWithoutSharp(capture)), capture === options ? options : { ...options, pageRect: capture.pageRect });
			captured = this.resolveExistingExactView(descriptor) === view;
			return captured ? encodeBase64(buffer) : null;
		} catch (error) {
			if (this.resolveExistingExactView(descriptor) !== view) {
				return null;
			}
			throw error;
		} finally {
			// 復帰は必ず行い、フラッシュは本当に撮れたときだけ。所有権を失ったページや
			// 失敗した撮影で光らせると、ユーザーが今使っているページが理由もなく光る。
			// 一覧側の合図は、ページ側が実際に光ったときだけ出す。設定OFFと連射スロットル
			// (FLASH_MIN_INTERVAL_MS) の判断を2箇所に複製しないため、戻り値をそのまま使う。
			// 返るのは「光らせるコマンドを投げた」時点なので、ページ側の eval が失敗しても
			// 一覧は光る。判断を複製しない方を採った結果で、承知のうえの非対称。
			if (this.cursorOverlay.afterCapture(view, captured, paradisCursorCaptureRange(options))) {
				this._onDidChangeAgentCursor.fire({ viewId: descriptor.viewId, kind: 'captured' });
			}
		}
	}

	/**
	 * 縮めて描いているタブ（Device Emulation）の、見えている範囲・範囲指定の撮影を、頼まれたとき（`sharp`）だけ、
	 * 文書の座標で描き直す撮影（ページの外まで写す撮影と同じ経路）に置き換える。ビューの面を写して引き伸ばすと、
	 * ペインの大きさぶんの細かさしか残らず小さい字がつぶれる。描き直すとくっきり写るが、撮る間に Chromium が
	 * 表示域を作り直すので、ページへ resize（と ResizeObserver の通知）が届く。メニューが閉じる・canvas が作り直される
	 * などがありうるため既定にはしない（撮るたびに resize を起こさない手段は無かった。NOTES.md）。
	 * 頼まれていない・縮めていない・エミュレートしていない・寸法を測れないときは、渡された指定のまま返す。
	 */
	private async emulatedDocumentCapture(view: BrowserView, options: IParadisCdpScreenshotOptions): Promise<IParadisCdpScreenshotOptions> {
		const device = view.emulator.device;
		if (!options.sharp || !device || options.fullPage || options.captureBeyondViewport) {
			return options;
		}
		// 縮め方は 2 通り（ページの拡大率・エミュレーションの倍率）。どちらでも縮めていなければ今のまま
		const shrink = Math.min(paraBrowserViewZoomShrink(view.webContents), view.emulator.emulatedScaleFactor);
		if (!(shrink < 0.99)) {
			return options;
		}
		let metrics: unknown;
		try {
			metrics = await view.debugger.sendCommand('Page.getLayoutMetrics');
		} catch {
			return options;
		}
		const pageRect = paradisEmulatedDocumentCaptureRect(options, device, metrics);
		return pageRect ? { ...options, pageRect, captureBeyondViewport: true } : options;
	}

	/**
	 * 縮小して描いているタブ（Device Emulation）の、見えている範囲の撮影を、ページの CSS の大きさ（エミュレート
	 * した幅×高さ）の画像に揃える。upstream の撮影はビューの面（縮めた枠 × 画面の DPR）を写すので、そのままだと
	 * 画像の座標とページの座標（click_at などが使う）が倍率の分ずれる。ページ全体・ページの外まで写す撮影は CDP が
	 * ページの座標で撮るので触らない。直せないときは元の画像を返す。`sharp` で頼まれた撮影は、先に
	 * {@link emulatedDocumentCapture} でページの座標の撮影へ置き換わる（置き換えた撮影も、ここで範囲の CSS の大きさへ揃える）。
	 */
	private normalizeEmulatedScreenshot(view: BrowserView, buffer: VSBuffer, options: IParadisCdpScreenshotOptions): VSBuffer {
		const device = view.emulator.device;
		if (!device || options.fullPage || options.captureBeyondViewport) {
			return buffer;
		}
		try {
			const image = electron.nativeImage.createFromBuffer(Buffer.from(buffer.buffer));
			const target = paradisEmulatedScreenshotSize(image.getSize(), device, options.pageRect);
			if (!target) {
				return buffer;
			}
			const resized = image.resize({ width: target.width, height: target.height, quality: 'best' });
			return VSBuffer.wrap(options.format === 'png' ? resized.toPNG() : resized.toJPEG(options.quality ?? 80));
		} catch {
			return buffer;
		}
	}

	/**
	 * CDP へ素通しする撮影（WebP）の前に、カーソルの演出を隠す。見えていないビューは素通しで撮れないので
	 * 隠さずに false を返す（呼び出し側が撮影を断る）。
	 */
	async beginExactViewRawCapture(descriptorValue: unknown): Promise<boolean | null> {
		const visible = await this.isExactViewVisible(descriptorValue);
		if (visible !== true) {
			return visible;
		}
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const view = descriptor ? this.resolveExistingExactView(descriptor) : undefined;
		if (!view || paradisShowsExtensionPage(view.webContents)) {
			return null;
		}
		const key = JSON.stringify(descriptor);
		const entries = this.rawCaptureViews.get(key) ?? [];
		const entry = {
			view,
			timer: setTimeout(() => {
				// 戻しに来なかった。隠したままにしない。
				this.takeRawCapture(key, entry);
				this.restoreAfterRawCapture(descriptor!, view, false);
			}, RAW_CAPTURE_RESTORE_MS),
		};
		(entry.timer as unknown as { unref?(): void }).unref?.();
		entries.push(entry);
		this.rawCaptureViews.set(key, entries);
		await this.cursorOverlay.hideForCapture(view);
		return true;
	}

	/** 台帳から 1 件取り出す（`entry` を省けば古い順）。 */
	private takeRawCapture(key: string, entry?: { readonly view: BrowserView; readonly timer: ReturnType<typeof setTimeout> }): { readonly view: BrowserView; readonly timer: ReturnType<typeof setTimeout> } | undefined {
		const entries = this.rawCaptureViews.get(key);
		if (!entries) {
			return undefined;
		}
		const index = entry ? entries.indexOf(entry) : 0;
		const [taken] = index >= 0 ? entries.splice(index, 1) : [];
		if (entries.length === 0) {
			this.rawCaptureViews.delete(key);
		}
		if (taken) {
			clearTimeout(taken.timer);
		}
		return taken;
	}

	private restoreAfterRawCapture(descriptor: IParadisExactBrowserViewDescriptor, view: BrowserView, capturedValue: boolean): void {
		const captured = capturedValue && this.resolveExistingExactView(descriptor) === view;
		if (this.cursorOverlay.afterCapture(view, captured)) {
			this._onDidChangeAgentCursor.fire({ viewId: descriptor.viewId, kind: 'captured' });
		}
	}

	/** {@link beginExactViewRawCapture} で隠したカーソルを戻す。 */
	async endExactViewRawCapture(descriptorValue: unknown, capturedValue: unknown): Promise<void> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (!descriptor) {
			return;
		}
		// 隠した回数より多く戻さない（台帳がずれると、別の撮影の最中にカーソルを戻してしまう）。
		// 撮影の間に targetId が変わっていても、隠したビューへ戻す（隠したままにしない）。
		const taken = this.takeRawCapture(JSON.stringify(descriptor));
		if (taken) {
			this.restoreAfterRawCapture(descriptor, taken.view, capturedValue === true);
		}
	}

	/**
	 * 道具の状態をカーソルの名札に出す（shared process から。`paradisParseCursorStatusNote`）。
	 * 共有中のビューでなければ何もしない。演出なので結果は返さない。
	 */
	async noteExactViewCursorStatus(descriptorValue: unknown, noteValue: unknown): Promise<void> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const note = paradisParseCursorStatusNote(noteValue);
		if (!descriptor || !note) {
			return;
		}
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			return;
		}
		if (note.rect || note.flash) {
			this.cursorOverlay.noteLook(view, note.rect, note.flash === true, note.owner);
		}
		if (note.status === undefined) {
			return;
		}
		this.cursorOverlay.noteStatus(view, note.status, note.detail, note.point, note.owner, { since: note.since, direction: note.direction });
		// 写し（モバイル）へも状態を流す。消す方（idle）は設定に関わらず流す。アプリが知らない状態は流さない
		const mirrored = paradisCursorStatusForMirror(note.status);
		if (mirrored !== undefined && (mirrored === 'idle' || this.cursorOverlay.isOverlayEnabled())) {
			this._onDidChangeAgentCursor.fire({ viewId: descriptor.viewId, kind: 'state', status: mirrored, ...ownerOfEvent(note.owner) });
		}
	}

	/**
	 * エージェントの CDP の命令のうち、upstream の Device Emulation と取り合うもの（paradisBrowserViewportCdp.ts）を
	 * main で扱う。大きさは device へ畳み込む。タッチと `setEmulatedMedia` はエージェントの指定として覚え
	 * （{@link agentOverrides}）、device と合わせて送る。upstream は device を変えるたび・別プロセスへの移動のたびに
	 * タッチと features（`pointer` だけ）を送り直してエージェントの指定を上書きするので、その後にも送り直す
	 * （{@link watchAgentOverrides}）。
	 */
	async applyExactViewEmulation(descriptorValue: unknown, ownerValue: unknown, methodValue: unknown, paramsValue: unknown): Promise<IParadisExactViewEmulationResult | false> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (descriptor === undefined || typeof ownerValue !== 'string' || typeof methodValue !== 'string' || !paradisIsCdpEmulationMethod(methodValue)) {
			return false;
		}
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			return false;
		}
		const previous = view.emulator.device ?? null;
		switch (methodValue) {
			case 'Emulation.setDeviceMetricsOverride':
				// 送り直しは device の変化を見張っている側（watchAgentOverrides）が受け持つ
				await view.emulator.setDevice(this.agentEmulation.apply(descriptor.viewId, ownerValue, view.emulator.device, paramsValue));
				return { handled: true, previous, changed: true };
			case 'Emulation.clearDeviceMetricsOverride': {
				const release = this.agentEmulation.release(descriptor.viewId, ownerValue, view.emulator.device);
				if (release.kind === 'restore') {
					await view.emulator.setDevice(release.device);
				}
				return { handled: true, previous, changed: release.kind === 'restore' };
			}
			case 'Emulation.setTouchEmulationEnabled':
				this.setAgentOverride(descriptor.viewId, view, ownerValue, { touch: paradisParseTouchEmulation(paramsValue) });
				await this.sendAgentOverrides(descriptor.viewId, view, false);
				return { handled: true, previous, changed: false };
			case 'Emulation.setEmulatedMedia':
				this.setAgentOverride(descriptor.viewId, view, ownerValue, { media: paramsValue ?? {} });
				await this.sendAgentOverrides(descriptor.viewId, view, false);
				return { handled: true, previous, changed: false };
			default:
				// Emulation.setVisibleSize: 表示の大きさは workbench が決める。流さずに受けるだけ
				return { handled: true, previous, changed: false };
		}
	}

	async releaseExactViewEmulation(descriptorValue: unknown, ownerValue: unknown): Promise<void> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (descriptor === undefined || typeof ownerValue !== 'string') {
			return;
		}
		// 共有を解いた後でも戻せるよう、ビューの貸し出し（lease）までは確かめない。同じビューなら戻す
		const view = this.browserViewMainService.tryGetBrowserView(descriptor.viewId);
		const overrides = this.agentOverrides.get(descriptor.viewId);
		const dropOverrides = overrides?.owner === ownerValue;
		if (dropOverrides) {
			this.clearAgentOverrides(descriptor.viewId);
		}
		if (!view) {
			this.agentEmulation.release(descriptor.viewId, ownerValue, undefined);
			return;
		}
		const release = this.agentEmulation.release(descriptor.viewId, ownerValue, view.emulator.device);
		if (release.kind === 'restore') {
			await view.emulator.setDevice(release.device);
		}
		if (dropOverrides) {
			// エージェントの色・タッチの指定を外し、device の決める値（device が無ければ既定）に戻す
			await this.sendAgentOverrides(descriptor.viewId, view, release.kind === 'restore', overrides);
		}
	}

	/** エージェントの指定を足す。初めてのビューなら、upstream の送り直しの後に送り直す見張りを付ける。 */
	private setAgentOverride(viewId: string, view: BrowserView, owner: string, change: { readonly media?: unknown; readonly touch?: boolean }): void {
		const current = this.agentOverrides.get(viewId);
		const next = {
			owner,
			media: change.media !== undefined ? change.media : current?.media,
			touch: change.touch !== undefined ? change.touch : current?.touch,
			watch: current?.watch ?? this.watchAgentOverrides(viewId, view),
		};
		this.agentOverrides.set(viewId, next);
	}

	private clearAgentOverrides(viewId: string): void {
		this.agentOverrides.get(viewId)?.watch.dispose();
		this.agentOverrides.delete(viewId);
	}

	/**
	 * upstream がエージェントの指定を上書きする 2 つの経路を見張る: device が変わったとき（chip・set_viewport・
	 * emulate・帯）と、別プロセスへの移動（`did-navigate` で upstream が emulation を当て直す）。どちらも upstream の
	 * 送り直しは非同期なので、その後になるよう待ってから送り直す（{@link sendAgentOverrides}）。
	 */
	private watchAgentOverrides(viewId: string, view: BrowserView): IDisposable {
		const resend = () => {
			if (this.agentOverrides.has(viewId) && this.browserViewMainService.tryGetBrowserView(viewId) === view) {
				void this.sendAgentOverrides(viewId, view, true);
			}
		};
		const store = new DisposableStore();
		store.add(view.emulator.onDidChange(resend));
		try {
			view.webContents.on('did-navigate', resend);
			store.add(toDisposable(() => {
				try {
					view.webContents.removeListener('did-navigate', resend);
				} catch {
					// ビューが先に消えた
				}
			}));
		} catch {
			// ビューが消えかけている
		}
		store.add(view.onDidClose(() => this.clearAgentOverrides(viewId)));
		return store;
	}

	/**
	 * エージェントの `setEmulatedMedia` とタッチの指定を、device の決める値と合わせて送る。`afterUpstream` のときは、
	 * upstream が device の変更に続けて非同期に送るタッチ・`setEmulatedMedia` の後になるよう、同じセッションへの
	 * 命令を 2 往復挟んでから送る（CDP の命令は順に処理される）。`released` は外したばかりの指定（既定へ戻すため）。
	 */
	private async sendAgentOverrides(viewId: string, view: BrowserView, afterUpstream: boolean, released?: { readonly media?: unknown; readonly touch?: boolean }): Promise<void> {
		const overrides = released ? undefined : this.agentOverrides.get(viewId);
		const media = overrides?.media ?? (released?.media !== undefined ? {} : undefined);
		const touch = overrides?.touch ?? (released?.touch !== undefined ? false : undefined);
		if (media === undefined && touch === undefined) {
			return;
		}
		try {
			if (afterUpstream) {
				await view.debugger.sendCommandRaw('Page.getFrameTree', {}, undefined);
				await view.debugger.sendCommandRaw('Page.getFrameTree', {}, undefined);
			}
			const device = view.emulator.device;
			if (media !== undefined) {
				await view.debugger.sendCommandRaw('Emulation.setEmulatedMedia', paradisMergeEmulatedMedia(media, device), undefined);
			}
			if (touch !== undefined) {
				await view.debugger.sendCommandRaw('Emulation.setTouchEmulationEnabled', paradisEffectiveTouchEmulation(touch, device), undefined);
			}
		} catch {
			// 送れなくても大きさの変更は済んでいる
		}
	}

	/** Apply background throttling only to the concrete object named by the exact descriptor. */
	async setExactViewBackgroundThrottling(descriptorValue: unknown, enabledValue: unknown): Promise<boolean> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (descriptor === undefined || typeof enabledValue !== 'boolean') {
			return false;
		}
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			return false;
		}
		try {
			view.webContents.setBackgroundThrottling(enabledValue);
		} catch {
			return false;
		}
		// upstream（1.148）は dom-ready のたびに抑制を掛け直すので、手にしている間の値を伝えておく
		paradisSetAgentBackgroundThrottling(view.webContents, enabledValue ? undefined : false);
		// 同じ合図が「エージェントがこのタブを手にした・手放した」を意味する。手にしている間のダウンロードは
		// エージェント由来として扱い、手放したらタブへ掛けた上書き（ヘッダ・認証・ルール）とハイライトを外す。
		paradisSetWebContentsHeldByAgent(view.webContents, !enabledValue);
		// 手にしている間は、拡張のページ（chrome-extension://）へ移る移動を取り消す
		paradisSetExtensionNavigationGuard(view.webContents, !enabledValue, { onBlocked: () => this._onDidBlockExtensionNavigation.fire(descriptor.viewId) });
		if (enabledValue) {
			this.pageOps.releaseTarget(view);
			this.idleThrottle.release(descriptor);
			// 隠れたまま抑制を戻しても、ページは「表示中」のまま描画を続ける（10 枚で CPU 4% → 17% を実測）。
			// 一度だけ表示して隠し直し、隠れた状態をページへ伝え直す。
			this.refreshHiddenAfterThrottle(view);
		} else {
			// 休ませて凍結していたタブは、エージェントが手にしたら起こす
			paradisThawBrowserView(view);
			this.idleThrottle.hold(descriptor);
		}
		// Throttling is disabled exactly while an agent holds this view, which is also exactly when
		// the view needs the periodic nudge. Ride that signal instead of adding a second lifecycle.
		if (enabledValue) {
			this.frameKeepalive.remove(descriptor);
			// 同じ信号がエージェントの手離れも意味するので、置きっぱなしのカーソルもここで片付ける。
			this.removeCursorOverlay(descriptor.viewId, view);
		} else {
			this.frameKeepalive.add(descriptor);
		}
		this.updateFrameKeepaliveTimer();
		return true;
	}

	/**
	 * エージェントがこのタブを使った（道具の呼び出しの始め・途中・終わり）。抑制を戻していたら切り直す。
	 * @returns 手にしているタブなら true
	 */
	async noteExactViewAgentActivity(descriptorValue: unknown): Promise<boolean> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		return descriptor !== undefined && this.idleThrottle.noteActivity(descriptor);
	}

	/**
	 * 手にしたままのタブの抑制だけを切る・戻す（{@link idleThrottle} から）。手にしていること（ダウンロードの由来・
	 * 上書き・拡張ページへの移動の取り消し）は変えない。
	 */
	private applyAgentThrottling(descriptor: IParadisExactBrowserViewDescriptor, enabled: boolean): void {
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			this.idleThrottle.release(descriptor);
			this.frameKeepalive.remove(descriptor);
			this.updateFrameKeepaliveTimer();
			return;
		}
		try {
			view.webContents.setBackgroundThrottling(enabled);
		} catch {
			return;
		}
		paradisSetAgentBackgroundThrottling(view.webContents, enabled);
		if (enabled) {
			this.frameKeepalive.remove(descriptor);
			this.refreshHiddenAfterThrottle(view);
		} else {
			this.frameKeepalive.add(descriptor);
			// 抑制を戻している間に BeginFrame が止まっていることがあるので、一度描かせてから道具を通す
			this.nudgeFrame(view);
		}
		this.updateFrameKeepaliveTimer();
	}

	/**
	 * 抑制を戻した隠れたタブを、一度だけ表示して隠し直す。表示中のタブは、ウィンドウが裏にあるときだけ 1x1 の撮影になる
	 * （{@link BrowserView.nudgeHiddenFrame}。どちらも見た目は変わらない）。
	 */
	private refreshHiddenAfterThrottle(view: BrowserView): void {
		this.nudgeFrame(view);
	}

	private nudgeFrame(view: BrowserView): void {
		try {
			view.nudgeHiddenFrame();
		} catch {
			// best-effort, like the keepalive
		}
	}

	/** Start or stop the keepalive timer so it only runs while at least one view is tracked. */
	private updateFrameKeepaliveTimer(): void {
		if (this.frameKeepalive.size === 0) {
			if (this.frameKeepaliveTimer !== undefined) {
				clearInterval(this.frameKeepaliveTimer);
				this.frameKeepaliveTimer = undefined;
			}
			return;
		}
		if (this.frameKeepaliveTimer !== undefined) {
			return;
		}
		const timer = setInterval(
			() => this.runFrameKeepalive(),
			PARADIS_EXACT_VIEW_FRAME_KEEPALIVE_INTERVAL_MS,
		);
		this.frameKeepaliveTimer = timer;
		// Pure maintenance: never let it be the reason the process stays alive.
		// Electron main returns a Node timer, while the renderer-based unit harness returns a number.
		(timer as unknown as { unref?(): void }).unref?.();
	}

	/**
	 * Give every tracked hidden view one chance to be drawn.
	 *
	 * See {@link BrowserView.nudgeHiddenFrame} for why this is needed. Views that have gone away
	 * drop out of the ledger here, which is also what eventually stops the timer.
	 */
	private runFrameKeepalive(): void {
		for (const descriptor of this.frameKeepalive.snapshot()) {
			const view = this.resolveExistingExactView(descriptor);
			if (!view) {
				this.frameKeepalive.remove(descriptor);
				continue;
			}
			try {
				view.nudgeHiddenFrame();
			} catch {
				// A nudge is best-effort: a view that cannot be drawn right now gets another chance
				// on the next tick, and one that is gone for good is dropped above.
			}
		}
		this.updateFrameKeepaliveTimer();
	}

	/** When each view was last nudged ahead of input, so a burst of mouse and key events nudges it once. */
	private readonly inputFrameNudges = new WeakMap<BrowserView, number>();

	/**
	 * Let the page draw a frame right before agent input reaches it. The periodic keepalive only
	 * runs every few seconds; a view that is hidden, or shown in a window that is minimized or behind
	 * other apps, sits at about 1fps in between, so locators waiting on requestAnimationFrame or an
	 * IntersectionObserver time out and the click reports "not interactive".
	 */
	private nudgeFrameBeforeInput(view: BrowserView): void {
		const now = Date.now();
		// ビューを鍵にするので、閉じたビューの分は台帳に残らない
		const last = this.inputFrameNudges.get(view);
		if (last !== undefined && now - last < PARADIS_INPUT_FRAME_NUDGE_INTERVAL_MS) {
			return;
		}
		this.inputFrameNudges.set(view, now);
		try {
			view.nudgeHiddenFrame();
		} catch {
			// best-effort, like the keepalive
		}
	}

	/**
	 * 共有プロセスから届く診断の印（エージェントの接続数・focus emulation・入力キュー・ツールの失敗）。
	 * どれも固定の語と数だけで、ホスト名はここで BrowserView の URL から畳む。
	 */
	async noteExactViewDiagnostic(descriptorValue: unknown, noteValue: unknown): Promise<void> {
		const diagnostics = this.browserDiagnostics;
		const note = paradisParseBrowserDiagnosticNote(noteValue);
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (!diagnostics || !note) {
			return;
		}
		const view = descriptor ? this.resolveExistingExactView(descriptor) : undefined;
		if (!view) {
			// 入力キューの飽和はビューを持たない。ほかはビューが分からなければ捨てる。
			if (note.kind === 'input-queue' && note.queueKind === 'saturated') {
				diagnostics.recorder.noteInputQueue('none', 'saturated', undefined, undefined);
			}
			return;
		}
		const host = paradisBrowserViewDiagnosticHost(view);
		switch (note.kind) {
			case 'agent-state':
				diagnostics.recorder.noteAgentState(view, { connections: note.connections, focusEmulation: note.focusEmulation });
				return;
			case 'input-queue':
				diagnostics.recorder.noteInputQueue(host, note.queueKind, note.cause, note.method);
				return;
			case 'tool-failure':
				diagnostics.recorder.noteToolFailure(host, note.tool, note.errorKind, note.gateReason);
				return;
		}
	}

	/** Dispatch one validated input command to the exact BrowserView debugger root without focusing it. */
	async dispatchExactViewInput(descriptorValue: unknown, methodValue: unknown, paramsJsonValue: unknown, pacingValue?: unknown): Promise<IParadisCdpInputDispatchResult> {
		const command = paradisParseCdpInputCommand(methodValue, paramsJsonValue);
		if (!command) {
			const method = typeof methodValue === 'string' && methodValue.length <= 256 ? methodValue : '<invalid method>';
			return { status: 'retryable', message: `PARA_BROWSER_RETRYABLE: ${method} is not an allowed valid focusless BrowserView input command` };
		}
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		if (!descriptor) {
			return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: invalid exact BrowserView descriptor for input dispatch' };
		}
		const view = this.resolveExistingExactView(descriptor);
		if (!view) {
			return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView authority changed before input dispatch' };
		}
		// ブラウザ拡張のページ（オプション・拡張が開いたタブ）には、エージェントのクリックやキーを届けない。
		// CDP ゲートウェイもイベントで追った URL で断るが、ここはタブの今の URL で確かめる最後の砦
		if (paradisShowsExtensionPage(view.webContents)) {
			return { status: 'retryable', message: PARADIS_EXTENSION_PAGE_DENIED_MESSAGE };
		}
		try {
			if (view.webContents.isFocused()) {
				// ユーザーが自分で操作し始めた合図。エージェントのカーソルを残すと、実カーソルの
				// 横で固まったまま「止まっている」ように見えるので、ここで片付ける。
				this.removeCursorOverlay(descriptor.viewId, view);
				return { status: 'retryable', message: PARADIS_INPUT_REFUSED_USER_FOCUSED_MESSAGE };
			}
		} catch {
			return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView focus state is unavailable' };
		}
		// 入力もエージェントが使っている合図（CDP で直接つないだクライアントの入力もここを通る）
		this.idleThrottle.noteActivity(descriptor);
		this.nudgeFrameBeforeInput(view);

		// 合成カーソルを目標へ滑らせてから配る（showAgentCursorBeforeInput）
		const cursorWaitMs = await this.showAgentCursorBeforeInput(descriptor.viewId, view, command, pacingValue);

		// Why the last key preparation failed. The callback fills it in during the awaits below.
		const keyFailures = new ParadisAutomationKeyFailureNote();
		let automationRegistration: Awaited<ReturnType<BrowserView['prepareAutomationKeyInput']>> = undefined;
		if (command.method === 'Input.dispatchKeyEvent') {
			const registered = await this.registerAutomationKey(view, command, keyFailures);
			if (registered.kind === 'refused') {
				return registered.result;
			}
			automationRegistration = registered.registration;
		}

		let committed = false;
		let focusAuthorityBeforeSend: object | undefined;
		try {
			const changedBeforeKey = this.exactViewChangedBeforeInput(descriptor, view);
			if (changedBeforeKey) {
				return changedBeforeKey;
			}
			if (automationRegistration) {
				let activated = false;
				keyFailures.reset();
				try {
					activated = await automationRegistration.activate();
				} catch {
					// Activation failures are definite because the debugger command has not been sent.
				}
				if (!activated) {
					this.reportAutomationKeyFailure('activate', keyFailures.reason, keyFailures.detail);
					this.browserDiagnostics?.recorder.noteKeySuppressionFailure(paradisBrowserViewDiagnosticHost(view), 'activate', keyFailures.reason, keyFailures.detail?.unansweredFrames);
					return { status: 'retryable', message: `PARA_BROWSER_RETRYABLE: automation key suppression could not be activated (${describeAutomationKeyFailure(keyFailures.reason, keyFailures.detail)})` };
				}
				const changed = this.exactViewChangedBeforeInput(descriptor, view);
				if (changed) {
					return changed;
				}
			}
			// ページの上に出ている拡張の画面（パスワード管理のメニューなど）に届く入力は断る（paradisExtensionInputGuard.ts）。
			// 座標は送るときと同じく、縮小して描いているタブの倍率に合わせる
			// 押してから離すまでに場所を変え、離す位置が拡張の画面に当たるときは、離す位置を押した位置に置き換えて送る
			const extensionVerdict = await paradisGuardExtensionInput(
				paradisInputGuardTab(view, this.upstreamInputMarker(view)),
				command.method,
				paradisScaleCdpInputCoordinates(command.params, view.emulator.device ? view.emulator.emulatedScaleFactor : 1),
			);
			if (extensionVerdict.refusal !== undefined) {
				return { status: 'retryable', message: extensionVerdict.refusal };
			}
			const changedBeforeSend = this.exactViewChangedBeforeInput(descriptor, view);
			if (changedBeforeSend) {
				return changedBeforeSend;
			}
			// Commit point: all allowlist, focus and exact identity checks are complete immediately before send.
			if (automationRegistration && !automationRegistration.commit()) {
				return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: automation key suppression was cancelled before input dispatch' };
			}
			try {
				focusAuthorityBeforeSend = view.captureAutomationInputFocusAuthority();
			} catch {
				focusAuthorityBeforeSend = undefined;
			}
			if (!focusAuthorityBeforeSend) {
				return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView focus authority became unavailable before input dispatch' };
			}
			// この直後のフォーカスや input-event は、利用者ではなくエージェントの入力によるもの。カーソルの
			// 待ちとキーの準備の後に記録する（前に記録すると、待ちの分だけ写しとみなす窓から外れる）。
			this.browserDiagnostics?.recorder.noteAgentInput(view);
			this.lastAgentInputAt.set(view, Date.now());
			committed = true;
			// エージェントの右クリックで Para Code の OS のメニューを出さない（ページの contextmenu は届く）。
			// 印はこの入力（座標・キー）にだけ付き、利用者の右クリックは止めない。
			let zoomFactor = 1;
			try {
				zoomFactor = view.webContents.getZoomFactor();
			} catch {
				zoomFactor = 1;
			}
			// 縮小して描いているタブでは座標を倍率に合わせる（upstream の横取りを通らない経路のため）
			const emulationScale = view.emulator.device ? view.emulator.emulatedScaleFactor : 1;
			paradisMarkAgentContextMenuInput(view.webContents, command.method, command.params as Readonly<Record<string, unknown>>, zoomFactor, Date.now(), emulationScale);
			let result: unknown;
			try {
				// 置き換えた params は倍率を合わせた後の座標
				const params = extensionVerdict.params ?? paradisScaleCdpInputCoordinates(command.params, emulationScale);
				result = await view.debugger.sendCommandRaw(command.method, params, undefined);
			} catch {
				return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: BrowserView debugger input dispatch did not complete' };
			}
			const unknown = this.inputOutcomeUnknownAfterDispatch(descriptor, view, focusAuthorityBeforeSend);
			if (unknown) {
				return unknown;
			}
			return cursorWaitMs > 0 ? { status: 'success', result, cursorWaitMs } : { status: 'success', result };
		} finally {
			if (committed) {
				automationRegistration?.complete();
			} else {
				automationRegistration?.cancel();
			}
		}
	}

	/**
	 * 入力を配る前の確かめ（何度も行う）。共有の先が替わった・利用者がタブにフォーカスしたら、断る答えを返す。
	 * 配ってよければ undefined。
	 */
	private exactViewChangedBeforeInput(descriptor: IParadisExactBrowserViewDescriptor, view: BrowserView): IParadisCdpInputDispatchResult | undefined {
		if (this.resolveExistingExactView(descriptor) !== view) {
			return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView authority changed before input dispatch' };
		}
		try {
			if (view.webContents.isFocused()) {
				return { status: 'retryable', message: PARADIS_INPUT_REFUSED_BECAME_FOCUSED_MESSAGE };
			}
		} catch {
			return { status: 'retryable', message: 'PARA_BROWSER_RETRYABLE: exact BrowserView focus state became unavailable before input dispatch' };
		}
		return undefined;
	}

	/**
	 * 配った後の確かめ。共有の先・フォーカスの権限・フォーカスのどれかが変わっていたら、届いたか分からない答えを返す。
	 * 変わっていなければ undefined。
	 */
	private inputOutcomeUnknownAfterDispatch(descriptor: IParadisExactBrowserViewDescriptor, view: BrowserView, focusAuthorityBeforeSend: object): IParadisCdpInputDispatchResult | undefined {
		if (this.resolveExistingExactView(descriptor) !== view) {
			return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: exact BrowserView authority changed after input dispatch' };
		}
		try {
			if (view.captureAutomationInputFocusAuthority() !== focusAuthorityBeforeSend) {
				return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: BrowserView focus authority changed after input dispatch' };
			}
		} catch {
			return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: BrowserView focus authority became unavailable after input dispatch' };
		}
		try {
			if (view.webContents.isFocused()) {
				return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: the bound BrowserView became focused after input dispatch' };
			}
		} catch {
			return { status: 'outcome-unknown', message: 'PARA_BROWSER_OUTCOME_UNKNOWN: exact BrowserView focus state became unavailable after input dispatch' };
		}
		return undefined;
	}

	/**
	 * エージェントが操作していることを見せる合成カーソル。実際の配送より先にカーソルを目標座標へ滑らせ、着いてから
	 * 配送することで、ホバーが「カーソルが着いた瞬間」に効いているように見せる。直後に押す move（`pacing.pressFollows`）は
	 * 待たない。待ち時間は上限つきで、演出が失敗しても 0 になるだけ。この後の commit 手順は毎回 authority と focus を
	 * 取り直すので、ここで待つのは安全。待った時間（ms）を返す。
	 */
	private async showAgentCursorBeforeInput(viewId: string, view: BrowserView, command: IParadisCdpInputCommand, pacingValue: unknown): Promise<number> {
		let cursorWaitMs = 0;
		const pacing = paradisParseCursorPacing(pacingValue);
		if (command.method === 'Input.dispatchMouseEvent') {
			cursorWaitMs = await this.cursorOverlay.onMouseEvent(view, command.params, pacing);
			// 一覧ウィンドウ・モバイルの写しは、待った時間ではなくページのカーソルが滑る時間で動かす。
			void this.fireAgentCursorMove(viewId, view, command.params, this.cursorOverlay.lastGlideMs(view, pacing?.owner), pacing?.owner);
			if (cursorWaitMs > 0) {
				await timeout(cursorWaitMs);
			}
		} else if (command.method === 'Input.dispatchKeyEvent' || command.method === 'Input.insertText') {
			// キー入力には座標が無いので、フォーカスされている要素へ寄せるようページ側へ頼む。
			// 配送は待たせない。
			this.cursorOverlay.onKeyEvent(view, command.method, command.params as Readonly<Record<string, unknown>>, pacing?.owner);
		}
		return cursorWaitMs;
	}

	/**
	 * キーの入力を、ページの preload に「これは利用者のキーではない」と先に知らせる（登録）。登録できなければ断る答えを
	 * 返す。移動やフレームの出入りで登録が外れたときだけ、まだ何も送っていないので 1 回だけやり直す（忙しいページの
	 * ack-timeout はやり直さない）。
	 */
	private async registerAutomationKey(view: BrowserView, command: IParadisCdpInputCommand, keyFailures: ParadisAutomationKeyFailureNote): Promise<{ readonly kind: 'registered'; readonly registration: NonNullable<Awaited<ReturnType<BrowserView['prepareAutomationKeyInput']>>> } | { readonly kind: 'refused'; readonly result: IParadisCdpInputDispatchResult }> {
		const keySignature = browserViewAutomationKeySignatureFromCdp(command.params);
		if (!keySignature) {
			return { kind: 'refused', result: { status: 'retryable', message: `PARA_BROWSER_RETRYABLE: ${command.method} does not have a suppressible exact key signature` } };
		}
		this.browserDiagnostics?.recorder.noteKeyAttempt(paradisBrowserViewDiagnosticHost(view));
		let automationRegistration: Awaited<ReturnType<BrowserView['prepareAutomationKeyInput']>> = undefined;
		for (let attempt = 0; attempt < 2 && !automationRegistration; attempt++) {
			keyFailures.reset();
			try {
				automationRegistration = await view.prepareAutomationKeyInput(keySignature, keyFailures.onFailure);
			} catch {
				automationRegistration = undefined;
			}
			// A navigation or a frame coming and going while the frames answered is over by now; one
			// more try is safe because nothing has been sent. A busy page (ack-timeout) is not retried.
			if (!automationRegistration && keyFailures.reason !== 'cleared' && keyFailures.reason !== 'frames-changed') {
				break;
			}
		}
		if (!automationRegistration) {
			this.reportAutomationKeyFailure('register', keyFailures.reason, keyFailures.detail);
			this.browserDiagnostics?.recorder.noteKeySuppressionFailure(paradisBrowserViewDiagnosticHost(view), 'register', keyFailures.reason, keyFailures.detail?.unansweredFrames);
			return { kind: 'refused', result: { status: 'retryable', message: `PARA_BROWSER_RETRYABLE: automation key suppression could not be registered (${describeAutomationKeyFailure(keyFailures.reason, keyFailures.detail)})` } };
		}
		return { kind: 'registered', registration: automationRegistration };
	}

	// --- 追加のブラウザ操作（para-browser MCP の B7） --------------------------------------------

	async describeExactViewStorage(descriptorValue: unknown, ownerKeyValue: unknown, storageOwnerKeyValue?: unknown): Promise<IParadisPageStorageDescription> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		const storageOwnerKey = storageOwnerKeyValue === undefined || storageOwnerKeyValue === null ? ownerKeyValue : storageOwnerKeyValue;
		if (!target || !paradisIsPageOpsOwnerKey(ownerKeyValue) || !paradisIsPageOpsOwnerKey(storageOwnerKey)) {
			return { kind: 'user' };
		}
		return this.describeStorage(target, storageOwnerKey);
	}

	async applyExactViewPageOverrides(descriptorValue: unknown, ownerKeyValue: unknown, generationValue: unknown, requestJsonValue: unknown, confirmedProfileIdValue?: unknown, storageOwnerKeyValue?: unknown): Promise<IParadisPageOverridesResult> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		// 上書きの持ち主はタブごと（tab_id）、保存領域の持ち主はペイン（private のタブはペインのトークンから作る）
		const storageOwnerKey = storageOwnerKeyValue === undefined || storageOwnerKeyValue === null ? ownerKeyValue : storageOwnerKeyValue;
		if (!paradisIsPageOpsOwnerKey(ownerKeyValue) || !paradisIsPageOpsOwnerKey(storageOwnerKey) || typeof generationValue !== 'number' || !Number.isSafeInteger(generationValue) || typeof requestJsonValue !== 'string' || requestJsonValue.length > 8 * 1024 * 1024) {
			return { ok: false, reason: 'invalid' };
		}
		if (!target) {
			return { ok: false, reason: 'unavailable' };
		}
		// ネットワークの上書きは、呼んだペインだけが使う保存領域のタブだけ。HTTP 認証と HTTP のキャッシュは
		// 保存領域単位なので、共有の保存領域に掛けるとほかのタブ・ほかのペインへ残る。プロファイルは、
		// renderer がそのペインが作ってほかが使っていないと確かめたもの（`confirmedProfileId`）だけ。
		const storage = this.describeStorage(target, storageOwnerKey);
		const sharedProfile = storage.kind === 'profile';
		if (storage.kind === 'user' || (storage.kind === 'profile' && confirmedProfileIdValue !== storage.profileId)) {
			return { ok: false, reason: 'userStorage' };
		}
		let raw: unknown;
		try {
			raw = JSON.parse(requestJsonValue);
		} catch {
			return { ok: false, reason: 'invalid' };
		}
		// shared process で検証済みでも、ここで受け取った値をもう一度同じ関数で確かめる。
		const request = paradisParsePageOverridesRequest(raw);
		if (!request.ok) {
			return { ok: false, reason: 'invalid', message: request.error };
		}
		return this.pageOps.apply(target, ownerKeyValue, generationValue, request.value, sharedProfile);
	}

	async getExactViewPageOverrides(descriptorValue: unknown, ownerKeyValue: unknown): Promise<IParadisPageOverridesResult> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!paradisIsPageOpsOwnerKey(ownerKeyValue)) {
			return { ok: false, reason: 'invalid' };
		}
		return target ? this.pageOps.summary(target, ownerKeyValue) : { ok: false, reason: 'unavailable' };
	}

	async releasePageOverridesOwner(ownerKeyValue: unknown, generationValue: unknown): Promise<void> {
		if (paradisIsPageOpsOwnerKey(ownerKeyValue) && typeof generationValue === 'number' && Number.isSafeInteger(generationValue)) {
			this.pageOps.releaseOwner(ownerKeyValue, generationValue);
		}
	}

	async addExactViewInitScript(descriptorValue: unknown, ownerKeyValue: unknown, generationValue: unknown, requestJsonValue: unknown, ownerValue?: unknown): Promise<IParadisInitScriptsResult> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!paradisIsPageOpsOwnerKey(ownerKeyValue) || typeof generationValue !== 'number' || !Number.isSafeInteger(generationValue) || typeof requestJsonValue !== 'string' || requestJsonValue.length > 1024 * 1024) {
			return { ok: false, reason: 'invalid' };
		}
		if (!target) {
			return { ok: false, reason: 'unavailable' };
		}
		let raw: unknown;
		try {
			raw = JSON.parse(requestJsonValue);
		} catch {
			return { ok: false, reason: 'invalid' };
		}
		// shared process で検証済みでも、ここで受け取った値をもう一度同じ関数で確かめる。
		const request = paradisParseInitScriptRequest(raw);
		if (!request.ok) {
			return { ok: false, reason: 'invalid', message: request.error };
		}
		// 今すぐ走らせるスクリプトは、拡張のページでは走らせない（置いたスクリプトは、拡張の文書では走らないよう
		// 包んで登録する。paradisBrowserPageOpsController.ts）
		if (request.value.runNow && paradisShowsExtensionPage(target.webContents)) {
			return { ok: false, reason: 'failed', message: PARADIS_EXTENSION_PAGE_DENIED_MESSAGE };
		}
		return this.pageOps.addInitScript(target, ownerKeyValue, generationValue, request.value, paradisParsePageScriptOwner(ownerValue));
	}

	async removeExactViewInitScripts(descriptorValue: unknown, ownerKeyValue: unknown, idValue: unknown): Promise<IParadisInitScriptsResult> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!paradisIsPageOpsOwnerKey(ownerKeyValue) || (idValue !== null && !paradisIsInitScriptId(idValue))) {
			return { ok: false, reason: 'invalid' };
		}
		return target ? this.pageOps.removeInitScripts(target, ownerKeyValue, idValue ?? undefined) : { ok: false, reason: 'unavailable' };
	}

	async listExactViewInitScripts(descriptorValue: unknown, ownerKeyValue: unknown): Promise<IParadisInitScriptsResult> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!paradisIsPageOpsOwnerKey(ownerKeyValue)) {
			return { ok: false, reason: 'invalid' };
		}
		return target ? this.pageOps.listInitScripts(target, ownerKeyValue) : { ok: false, reason: 'unavailable' };
	}

	/** エージェントのダウンロード・PDF の保存先のフォルダ（read_download が読んでよい場所）。まだ決まっていなければ null。 */
	async getAgentDownloadsDirectory(): Promise<string | null> {
		return paradisGetAgentDownloadsTracker()?.downloadsDirectory() ?? null;
	}

	async printExactViewToPdf(descriptorValue: unknown, optionsJsonValue: unknown): Promise<IParadisPdfResult> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const view = descriptor ? this.resolveExistingExactView(descriptor) : undefined;
		if (!descriptor || !view) {
			return { ok: false, reason: 'unavailable' };
		}
		if (paradisShowsExtensionPage(view.webContents)) {
			return { ok: false, reason: 'failed', message: PARADIS_EXTENSION_PAGE_DENIED_MESSAGE };
		}
		let raw: unknown;
		try {
			raw = typeof optionsJsonValue === 'string' && optionsJsonValue.length <= 64 * 1024 ? JSON.parse(optionsJsonValue) : undefined;
		} catch {
			raw = undefined;
		}
		// 内部形（camelCase）で届くので、ツールの引数の形へ戻して同じ検証を通す。
		const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined;
		const options = record ? paradisParsePdfOptions({
			file_name: record.fileName,
			landscape: record.landscape,
			print_background: record.printBackground,
			paper_format: record.paperFormat,
			scale: record.scale,
			page_ranges: record.pageRanges,
		}, pageTitle(view)) : undefined;
		if (!options?.ok) {
			return { ok: false, reason: 'invalid', message: options && !options.ok ? options.error : undefined };
		}
		const tracker = paradisGetAgentDownloadsTracker();
		if (!tracker) {
			return { ok: false, reason: 'failed', message: 'The download folder is not ready yet.' };
		}
		let data: Uint8Array;
		let sourceUrl: string;
		try {
			sourceUrl = view.webContents.getURL();
			data = await this.pageOps.printToPdf(view, options.value);
		} catch (error) {
			return { ok: false, reason: 'failed', message: error instanceof Error ? error.message.slice(0, 300) : undefined };
		}
		if (this.resolveExistingExactView(descriptor) !== view) {
			return { ok: false, reason: 'unavailable' };
		}
		try {
			const path = await paradisSaveAgentFile(tracker, options.value.fileName, data, sourceUrl);
			const fileName = basename(path);
			return { ok: true, path, fileName, bytes: data.byteLength };
		} catch (error) {
			return { ok: false, reason: 'failed', message: error instanceof Error ? error.message.slice(0, 300) : undefined };
		}
	}

	async expectExactViewDownload(descriptorValue: unknown, startTimeoutMsValue: unknown): Promise<string | null> {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const view = descriptor ? this.resolveExistingExactView(descriptor) : undefined;
		if (!view || typeof startTimeoutMsValue !== 'number' || !Number.isFinite(startTimeoutMsValue)) {
			return null;
		}
		return paradisExpectAgentDownload(view.webContents, Math.max(1_000, Math.min(60_000, startTimeoutMsValue)));
	}

	async awaitExactViewDownload(expectationIdValue: unknown, settleTimeoutMsValue: unknown): Promise<IParadisAgentDownloadResult> {
		if (typeof expectationIdValue !== 'string' || expectationIdValue.length > 64 || typeof settleTimeoutMsValue !== 'number' || !Number.isFinite(settleTimeoutMsValue)) {
			return { ok: false, reason: 'invalid' };
		}
		// 始まるまで待った分は、終わるまで待つ時間から引く（呼び出し全体を締め切りの中に収める）。
		const waitStartedAt = Date.now();
		const entryId = await paradisAwaitAgentDownloadStart(expectationIdValue);
		const tracker = paradisGetAgentDownloadsTracker();
		if (entryId === undefined || !tracker) {
			return { ok: true, started: false };
		}
		const remainingMs = settleTimeoutMsValue - (Date.now() - waitStartedAt);
		const item = await tracker.whenSettled(entryId, Math.max(0, Math.min(120_000, remainingMs)));
		if (!item) {
			return { ok: true, started: false };
		}
		return {
			ok: true,
			started: true,
			state: item.state,
			fileName: item.filename,
			path: item.savePath,
			receivedBytes: item.receivedBytes,
			totalBytes: item.totalBytes,
		};
	}

	async cancelExactViewDownload(expectationIdValue: unknown): Promise<void> {
		if (typeof expectationIdValue === 'string' && expectationIdValue.length <= 64) {
			paradisCancelAgentDownloadExpectation(expectationIdValue);
		}
	}

	/**
	 * このタブの次の beforeunload（「このサイトを離れますか」）で、ページを残す（navigate_page の handleBeforeUnload "decline"）。
	 * 1 回の移動にだけ効き、`ttlMs` を過ぎると消える。タブが無ければ false。
	 */
	async armExactViewKeepPage(descriptorValue: unknown, ttlMsValue: unknown): Promise<boolean> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!target || target.webContents.isDestroyed() || typeof ttlMsValue !== 'number' || !Number.isFinite(ttlMsValue)) {
			return false;
		}
		paradisArmKeepPage(target.webContents, Math.max(0, Math.min(PARADIS_KEEP_PAGE_MAX_MS, ttlMsValue)));
		return true;
	}

	/** {@link armExactViewKeepPage} を終える。ページを残したなら true。 */
	async disarmExactViewKeepPage(descriptorValue: unknown): Promise<boolean> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		return target ? paradisDisarmKeepPage(target.webContents) : false;
	}

	/**
	 * このタブで待っている許可の求め（位置情報・通知など）と、前に尋ねてから利用者の答え・答えなしで終わったもの
	 * （1 回だけ返す）。拡張機能の画面を出しているタブでは返さない。
	 */
	async takeExactViewPermissionNotes(descriptorValue: unknown): Promise<IParadisPermissionNote[]> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!target || target.webContents.isDestroyed() || paradisShowsExtensionPage(target.webContents)) {
			return [];
		}
		return paradisTakePermissionNotes(target.webContents).map(note => ({ origin: note.origin, permission: note.category, state: note.state, ...(note.secondsLeft !== undefined ? { secondsLeft: note.secondsLeft } : {}) }));
	}

	/**
	 * このタブで待っている許可の求めに答える。`allow` は `mayAllow` のときだけ（自分で開いたタブ。呼ぶ側が決める）で、
	 * カメラ・マイク・機器は利用者だけが許可できる。答えはプロファイルへ保存しない（platform の
	 * paradisBrowserPermissionRequests.ts）。
	 */
	async answerExactViewPermissionRequest(descriptorValue: unknown, permissionValue: unknown, allowValue: unknown, mayAllowValue: unknown): Promise<IParadisPermissionAnswer> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!target || target.webContents.isDestroyed() || typeof allowValue !== 'boolean' || paradisShowsExtensionPage(target.webContents)) {
			return { ok: false, reason: 'unavailable', pending: [] };
		}
		const permission = permissionValue === null || permissionValue === undefined ? undefined : paradisParsePermissionName<PermissionCategory>(permissionValue);
		if (permission === null) {
			return { ok: false, reason: 'invalid', pending: [] };
		}
		const result = paradisAnswerPermissionRequest(target.webContents, permission, allowValue, category => mayAllowValue === true && paradisAgentMayAllowPermission(category));
		const describe = (items: readonly { readonly origin: string; readonly category: PermissionCategory }[]) => items.map(item => ({ origin: item.origin, permission: item.category as string }));
		return result.ok ? { ok: true, answered: describe(result.answered) } : { ok: false, reason: result.reason, pending: describe(result.pending) };
	}

	async highlightExactView(descriptorValue: unknown, rectValue: unknown, durationMsValue: unknown): Promise<boolean> {
		const target = this.resolvePageOpsTarget(descriptorValue);
		if (!target || typeof durationMsValue !== 'number' || !Number.isFinite(durationMsValue)) {
			return false;
		}
		const rect = rectValue === null ? undefined : paradisParseHighlightRect(rectValue);
		if ((rectValue !== null && !rect) || paradisShowsExtensionPage(target.webContents)) {
			return false;
		}
		try {
			await this.pageOps.highlight(target, rect, Math.max(500, Math.min(PARADIS_PAGE_OPS_MAX_HIGHLIGHT_MS, durationMsValue)));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * タブの保存領域が誰のものか。判定は保存領域の種類ではなく、誰の保存領域か:
	 * - `pane`: 呼んだペイン専用の保存領域（`open_browser_tab` の `private` で、そのペインの affinity から
	 *   作ったエージェントの保存領域）。affinity はペインのトークンから作るので、ほかのペインや利用者の
	 *   タブがこの保存領域を使うことは無い
	 * - `profile`: エージェントが作った印の付いたプロファイル。そのペインが作ってほかが使っていないかは
	 *   renderer の台帳でしか分からないので、shared process が renderer に確かめてから渡す
	 * - `user`: それ以外（利用者のタブ、ワークスペースで共有するエージェントの保存領域、エフェメラル）
	 */
	private describeStorage(target: IParadisPageOpsTarget, ownerKey: string): IParadisPageStorageDescription {
		const view = paradisViewOfPageOpsTarget(target);
		try {
			const session = view.session;
			if (session.storageScope === BrowserViewStorageScope.Agent && session.id === paradisPaneStorageSessionId(ownerKey)) {
				return { kind: 'pane' };
			}
			const profileId = session.storageScope === BrowserViewStorageScope.Profile ? paradisProfileIdFromSessionId(session.id) : undefined;
			if (profileId !== undefined && paradisGetAgentDownloadsTracker()?.isAgentProfile(profileId) === true) {
				return { kind: 'profile', profileId };
			}
		} catch {
			// タブが既に閉じている。
		}
		return { kind: 'user' };
	}

	private resolvePageOpsTarget(descriptorValue: unknown): IParadisPageOpsTarget | undefined {
		const descriptor = paradisParseExactBrowserViewDescriptor(descriptorValue);
		const view = descriptor ? this.resolveExistingExactView(descriptor) : undefined;
		const target = view ? view : undefined;
		if (target && descriptor) {
			this.pageOpsViewIds.set(target, descriptor.viewId);
		}
		return target;
	}

	private getOrCreateViewLease(view: BrowserView): string | undefined {
		const existing = this.viewLeases.get(view);
		if (existing !== undefined) {
			return existing;
		}
		let created: unknown;
		try {
			created = this.createViewLease();
		} catch {
			return undefined;
		}
		if (typeof created !== 'string' || created.length === 0 || created.length > PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH) {
			return undefined;
		}
		this.viewLeases.set(view, created);
		return created;
	}

	/**
	 * Guarantee a bound view's webContents has navigated at least once.
	 *
	 * A brand-new internal-browser tab whose webContents has never loaded a URL reports an empty
	 * URL. puppeteer (the vendored chrome-devtools-mcp on the pane side) treats such a target as
	 * uninitialized and omits it from `browser.pages()`, so every DOM tool on the pane fails with
	 * "No page selected" — and the agent cannot even `navigate_page` its way out. A single in-place
	 * navigation to about:blank initializes the target. Because about:blank is an in-place navigation
	 * (it does not recreate the webContents), the DevTools targetId is unchanged, so firing this
	 * best-effort and un-awaited cannot race the descriptor's targetId resolution in the caller.
	 */
	private ensureViewInitializedForBind(view: BrowserView): void {
		try {
			const wc = view.webContents;
			if (wc.isDestroyed() || wc.isLoadingMainFrame() || wc.getURL() !== '') {
				return;
			}
			void wc.loadURL('about:blank').catch(() => undefined);
		} catch {
			// Best-effort initialization; never block or fail the bind on this.
		}
	}

	/** Read owner, destroyed state and target from one known BrowserView object. */
	private readViewIdentity(view: BrowserView, expectedWindowId: number): string | undefined {
		try {
			if (view.host.windowId !== expectedWindowId || view.webContents.isDestroyed()) {
				return undefined;
			}
			const targetId = view.debugger.targetId;
			return typeof targetId === 'string' && targetId.length > 0 && targetId.length <= PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH
				? targetId
				: undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Validate a descriptor against the current registry object. The lease comparison deliberately
	 * precedes every capability access on that object; a replacement with a reused viewId is opaque.
	 */
	private resolveExistingExactView(descriptor: IParadisExactBrowserViewDescriptor): BrowserView | undefined {
		const view = this.browserViewMainService.tryGetBrowserView(descriptor.viewId);
		if (!view || this.viewLeases.get(view) !== descriptor.viewLease) {
			return undefined;
		}
		const firstTargetId = this.readViewIdentity(view, descriptor.windowId);
		if (firstTargetId !== descriptor.targetId || this.browserViewMainService.tryGetBrowserView(descriptor.viewId) !== view) {
			return undefined;
		}
		const finalTargetId = this.readViewIdentity(view, descriptor.windowId);
		return finalTargetId === descriptor.targetId
			&& this.browserViewMainService.tryGetBrowserView(descriptor.viewId) === view
			? view
			: undefined;
	}
}

/** カーソルの写し（一覧ウィンドウ・モバイル）に付ける持ち主。 */
function ownerOfEvent(owner: IParadisCursorOwner | undefined): { ownerId?: string; name?: string; mark?: string; color?: string } {
	return owner ? { ownerId: owner.id, name: owner.name, mark: owner.mark, color: owner.color } : {};
}

/** BrowserView の撮影へ渡す指定（`sharp` はこのサービスの中だけで使う）。 */
function paradisWithoutSharp(options: IParadisCdpScreenshotOptions): IParadisCdpScreenshotOptions {
	if (!Object.hasOwn(options, 'sharp')) {
		return options;
	}
	const { format, quality, pageRect, captureBeyondViewport, fullPage } = options;
	return {
		...(format !== undefined ? { format } : {}),
		...(quality !== undefined ? { quality } : {}),
		...(pageRect !== undefined ? { pageRect } : {}),
		...(captureBeyondViewport !== undefined ? { captureBeyondViewport } : {}),
		...(fullPage !== undefined ? { fullPage } : {}),
	};
}

/** スクリプトの名前（`s1` など）か。 */
function paradisIsInitScriptId(value: unknown): value is string {
	return typeof value === 'string' && /^s\d{1,12}$/.test(value);
}
