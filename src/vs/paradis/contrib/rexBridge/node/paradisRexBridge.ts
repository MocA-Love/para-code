/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex ブリッジ（shared process）。モバイルの `rex-*` を受け、Mac の Rex のローカルのソケットへつなぐ。
 *
 * - Rex への接続は、一覧を見ているモバイルか開いているペインがある間だけ保つ（無くなって 60 秒で閉じる）。
 * - 一覧は `session.bootstrap`（どのセッションにも付かない）・`session.view`・`session.list_blocks` から作り、
 *   Rex の出来事（ブロックの増減・名前・題名・状態）で作り直して、見ているモバイルへ全量で送る。
 * - 画面の配信は開いたペインだけ（{@link ParadisRexPaneStream}）。データ接続のためにそのセッションにだけ付く。
 * - 連携のオン・オフと端末ごとの許可（見るだけ／入力も）は、一覧・開く・入力のすべてで確かめる。設定が変わったら
 *   一覧を送り直し、許可を外された端末の配信は止める。
 * - Rex の持ち主・寸法・フォーカスは既定では変えない。設定「スマホの大きさに合わせる」がオンのときだけ、入力できる
 *   端末の `rex-fit` でペインの持ち主になって寸法を合わせ、閉じた・切れた・裏へ行ったら元の寸法へ戻して手放す
 *   （{@link ParadisRexPaneFit}）。フォーカスは変えない。Rex を起動もしない。ログに端末の出力・チケット・ID を残さない。
 * - ペインの手前の Claude Code・Codex・OpenCode・Antigravity CLI を見分け（{@link ParadisRexAgentPanes}）、会話の写し（agent
 *   チャネル）へ仮のペインとして載せる。一覧のペインにエージェントの印と会話を開く鍵を付ける。会話への発言と質問・承認の答えは、
 *   このブリッジが Rex の画面を確かめてから Rex へ打つ（{@link handleAgentAction}）。
 */

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { type IParadisRexListedBlock, type IParadisRexPaneLive, type IParadisRexServerStatus, type IParadisRexView, PARADIS_REX_TERMINAL_CREATOR, paradisRexFitAllowed, paradisRexIsReconnect, paradisRexAccessFor, paradisRexKeyEvent, paradisRexSessionFromView, paradisRexWithDeviceAccess, paradisRexStatusFromRecord } from '../common/paradisRexModel.js';
import { type IParadisRexHost, type IParadisRexPaneAgent, type IParadisRexSession, type ParadisRexAccess, type ParadisRexClientMessage, type ParadisRexClosedReason, type ParadisRexServerMessage, type ParadisRexStatus, PARADIS_REX_AGENT_WINDOW_ID, PARADIS_REX_LOCAL_HOST_ID, paradisParseRexPaneKey } from '../common/paradisRexProtocol.js';
import { paradisRexReadProcess } from '../common/paradisRexAgent.js';
import { paradisDecodeMobileAgentAction } from '../../mobileRelay/common/paradisMobileAgentAction.js';
import { paradisSendAgentMessageToTui } from '../../mobileRelay/common/paradisAgentMessageSender.js';
import { PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_CODE, PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE, paradisAnswerAgentInteraction, paradisApprovalOptionsFromScreen } from '../../mobileRelay/common/paradisAgentInteractionAnswer.js';
import { PARADIS_APPROVAL_OPTIONS_WAIT_MS } from '../../mobileRelay/common/paradisAgentApprovalOptions.js';
import { PARADIS_ANTIGRAVITY_SEND_BLOCK_MESSAGES, paradisAntigravitySendBlock } from '../../agentChat/common/paradisAgentChatActionSupport.js';
import { PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES, paradisClaudeResumeScreenPrompt, paradisScreenShowsClaudeYesNoPlanPrompt, paradisScreenShowsStartupOrGenericConfirm } from '../../agentChat/common/paradisAgentTuiScreen.js';
import { ParadisRexScreenText } from './paradisRexScreenText.js';
import { ParadisRexCallError, ParadisRexConnectError, ParadisRexControl, paradisRexSocketPath, PARADIS_REX_MIN_VERSION_LABEL } from './paradisRexConnection.js';
import { type IParadisRexAgentHost, ParadisRexAgentPanes } from './paradisRexAgentPanes.js';
import { IParadisRexPaneSizes, ParadisRexPaneFit } from './paradisRexPaneFit.js';
import { ParadisRexPaneStream } from './paradisRexPaneStream.js';

export type { IParadisRexServerStatus } from '../common/paradisRexModel.js';

const IDLE_DISCONNECT_MS = 60_000;
const RECONNECT_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];
const LIST_PUSH_DELAY_MS = 200;
const SESSION_REFRESH_DELAY_MS = 150;
/** 入力をきっかけに大きさを取り直す間隔（Mac でも打っているときや、失敗が続くときに取り合わない）。 */
const FIT_RESUME_INTERVAL_MS = 3_000;
/** 切れた端末の大きさのまま待つ時間（瞬断で大きさを揺らさない）。過ぎたら元の大きさへ戻す。 */
const FIT_DISCONNECT_GRACE_MS = 30_000;

export interface IParadisRexBridgeHost {
	/** モバイルへ term チャネルで送る。 */
	send(mobileId: string, payload: Uint8Array): void;
	/** 設定の今の値。 */
	readSettings(): { readonly enabled: unknown; readonly devices: unknown; readonly fit?: unknown };
	readonly onDidChangeSettings: Event<void>;
	/** Rex に名乗る版。 */
	readonly clientVersion: string;
	warn(message: string, error?: unknown): void;
	/** 大きさを合わせた・譲った・合わせられなかった記録（端末やペインの ID は載せない）。 */
	info?(message: string): void;
	/** その端末のアプリが裏にいるか（音声などで、裏にいるままつながっていることがある）。 */
	isBackgrounded?(mobileId: string): boolean;
	/** 試験用: 切れた端末の大きさのまま待つ時間。 */
	readonly fitDisconnectGraceMs?: number;
	/**
	 * その端末が今ペアリングされているか。外された端末は、設定に許可が残っていても見せない。
	 * 渡さなければ設定だけで決める（試験用）。
	 */
	isPaired?(mobileId: string): boolean;
	/** 端末ごとの許可の設定を書き換える（ペアリングを外した端末の許可を消すのに使う）。 */
	writeDevices?(devices: Record<string, ParadisRexAccess>): Promise<void>;
	/** 試験用: ソケットの場所。 */
	readonly socketPath?: string;
	/** Rex のペインのエージェントを会話の写しへ載せる口（無ければエージェントは見分けない）。 */
	readonly agents?: IParadisRexBridgeAgentHost;
}

/** Rex のペインのエージェントの会話と操作の口（relay サービスが ParadisMobileAgentChat へつなぐ）。 */
export interface IParadisRexBridgeAgentHost extends IParadisRexAgentHost {
	/** agent チャネルでモバイルへ送る。 */
	sendAgent(mobileId: string, payload: Uint8Array): void;
	/** 操作を引き受ける（{@link ParadisMobileAgentChat.claimSendMessageAction}）。 */
	claimAction(mobileId: string, requestId: string, token: string, epoch: string, windowSession: string): 'claimed' | 'stale' | 'expired';
	/** 引き受けた操作がまだ有効か（打つ直前に確かめる）。 */
	validateAction(mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, windowSession: string): boolean;
	/** 引き受けた承認・質問がまだ有効か（各キーの直前に確かめる）。 */
	continueInteraction(mobileId: string, requestId: string, token: string, epoch: string, terminalId: number, windowSession: string): 'valid' | 'completed' | 'stale';
	/** 引き受けた承認・質問・設定の変更を終えた（打てなかったら答えの claim を外す）。 */
	finishInteraction(mobileId: string, requestId: string, token: string, windowSession: string, outcome: 'accepted' | 'failed'): void;
	/** 打たずに断った発言の送信 ID を忘れさせる。 */
	noteSendRejected(mobileId: string, requestId: string, token: string, windowSession: string): void;
}

interface ISessionEntry {
	label: string;
	view: IParadisRexView | undefined;
	listed: readonly IParadisRexListedBlock[] | undefined;
}

const encoder = new TextEncoder();

export class ParadisRexBridge extends Disposable {
	private control: ParadisRexControl | undefined;
	/** 今の Rex の接続に付けた購読。接続を捨てるときに一緒に外す。 */
	private readonly controlListeners = this._register(new DisposableStore());
	private connecting: Promise<ParadisRexControl | undefined> | undefined;
	private status: IParadisRexServerStatus = { state: 'unknown' };
	private version: string | undefined;
	private readonly watchers = new Set<string>();
	/** 開く要求の今の世代（`<mobileId>\n<pane>` → epoch）。待つ間に閉じた・開き直したら古い要求は捨てる。 */
	private readonly openRequests = new Map<string, number>();
	/** ペインごとの、処理中の開く要求の数。その間はストリームを捨てない（重なった要求が待っている）。 */
	private readonly pendingOpens = new Map<string, number>();
	private readonly panes = new Map<string, ParadisRexPaneStream>();
	/** スマホの大きさに合わせているペイン（手放し終えるまで残る。その間はセッションから離れない）。 */
	private readonly fits = new Map<string, ParadisRexPaneFit>();
	/**
	 * 端末が最後に頼んだ大きさ（`<mobileId>\n<pane>`）。Mac に譲った後、端末で操作したら取り直すのに使う。画面を閉じるまで残し、
	 * つながりが切れても残す（アプリは譲った後、つなぎ直しても自分からは頼まない）。`away` は、アプリが裏へ行ってから取り直していない印。
	 * `dropped` は、開いた後につながりが切れた印。
	 * `reconnected` は、つなぎ直してから利用者が操作していない印（ほかの持ち主から取らない）。
	 */
	private readonly fitWants = new Map<string, { cols: number; rows: number; away: boolean; resumedAt: number; dropped: boolean; reconnected: boolean }>();
	/** ペインごとの寸法の控え（画面を閉じても、ペインが閉じるまで残す）。 */
	private readonly fitSizes = new Map<string, IParadisRexPaneSizes>();
	/** 端末ごとの、最後に進んだ世代と、つながりが切れたときに開いていたペインの数。 */
	private readonly openEpochs = new Map<string, { last: number; atDrop: number; openAtDrop: number }>();
	/** 切れた端末ごとに、元の大きさへ戻すまでの時計。 */
	private readonly fitGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly opening = new Map<string, Promise<ParadisRexPaneStream | undefined>>();
	private readonly sessions = new Map<string, ISessionEntry>();
	private sessionOrder: string[] = [];
	private readonly live = new Map<string, IParadisRexPaneLive>();
	private readonly attached = new Set<string>();
	private rev = 0;
	private listTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private reconnectAttempt = 0;
	/** ペインのエージェント（host.agents があるときだけ）。 */
	private readonly agentPanes: ParadisRexAgentPanes | undefined;
	/** セッションごとの、エージェントへの操作（発言・答え・選択肢の読み取り）の実行中の数。その間は離れない。 */
	private readonly agentBusy = new Map<string, number>();
	/** 一覧に載せたエージェントの指紋（変わったら一覧を送り直す）。 */
	private agentsSignature = '';

	private readonly _onDidChangeStatus = this._register(new Emitter<IParadisRexServerStatus>());
	readonly onDidChangeStatus: Event<IParadisRexServerStatus> = this._onDidChangeStatus.event;

	constructor(private readonly host: IParadisRexBridgeHost) {
		super();
		this.agentPanes = host.agents !== undefined ? new ParadisRexAgentPanes(host.agents, () => this.refreshAgents()) : undefined;
		this._register(toDisposable(() => this.agentPanes?.dispose()));
		this._register(host.onDidChangeSettings(() => this.onSettingsChanged()));
		this._register(toDisposable(() => {
			clearTimeout(this.listTimer);
			for (const timer of this.fitGraceTimers.values()) {
				clearTimeout(timer);
			}
			clearTimeout(this.idleTimer);
			clearTimeout(this.reconnectTimer);
			for (const timer of this.refreshTimers.values()) {
				clearTimeout(timer);
			}
			for (const stream of this.panes.values()) {
				stream.dispose();
			}
			this.panes.clear();
			// 待てないので、持ち主のままのペインは元の寸法へ戻す要求を送りっぱなしにしてから閉じる
			for (const fit of this.fits.values()) {
				fit.abandon();
			}
			this.fits.clear();
			this.dropControl();
		}));
		if (!this.enabled) {
			this.status = { state: 'off' };
		}
	}

	private get enabled(): boolean {
		return this.host.readSettings().enabled === true;
	}

	getStatus(): IParadisRexServerStatus {
		return this.status;
	}

	/** 設定の「確かめる」。連携がオンなら Rex につないでみる（見ている人がいなければ 60 秒後に閉じる）。 */
	async probe(): Promise<IParadisRexServerStatus> {
		if (!this.enabled) {
			this.setStatus({ state: 'off' });
			return this.status;
		}
		await this.ensureControl();
		this.scheduleIdleDisconnect();
		return this.status;
	}

	// ---- モバイルから ----

	handleInbound(mobileId: string, message: ParadisRexClientMessage): void {
		switch (message.t) {
			case 'rex-watch':
				if (message.on) {
					this.watchers.add(mobileId);
					void this.startWatching(mobileId);
				} else {
					this.watchers.delete(mobileId);
					this.scheduleIdleDisconnect();
				}
				return;
			case 'rex-open':
				this.noteFitReopen(mobileId, message.pane, message.epoch);
				this.openRequests.set(`${mobileId}\n${message.pane}`, message.epoch);
				void this.open(mobileId, message.pane, message.epoch);
				return;
			case 'rex-ack':
				this.panes.get(message.pane)?.ack(mobileId, message.epoch, message.seq);
				return;
			case 'rex-close':
				this.openRequests.delete(`${mobileId}\n${message.pane}`);
				this.noteClosedWithoutFit(mobileId, message.pane);
				this.noteFitClose(mobileId);
				this.fitWants.delete(`${mobileId}\n${message.pane}`);
				this.closeFor(mobileId, message.pane);
				return;
			case 'rex-fit':
				this.fitFor(mobileId, message.pane, message.epoch, message.cols, message.rows, message.takeover === true);
				return;
			case 'rex-unfit':
				this.fitWants.delete(`${mobileId}\n${message.pane}`);
				this.fits.get(message.pane)?.unfit(mobileId);
				return;
			case 'rex-input': {
				const stream = this.panes.get(message.pane);
				if (stream === undefined) {
					this.sendTo(mobileId, { t: 'rex-input-result', pane: message.pane, id: message.id, ok: false, code: 'not-open' });
					return;
				}
				// 権限は開いたときのものではなく、今の設定で確かめる
				const access = this.accessFor(mobileId);
				if (access.status !== 'ok') {
					stream.updateAccess(mobileId, undefined);
					this.sendTo(mobileId, { t: 'rex-input-result', pane: message.pane, id: message.id, ok: false, code: 'read-only' });
					return;
				}
				stream.updateAccess(mobileId, access.access);
				if (access.access === 'input' && stream.subscriberEpoch(mobileId) === message.epoch) {
					// Mac に譲った後でも、スマホで操作し始めたらスマホの大きさに戻す
					this.resumeFit(mobileId, message.pane, FIT_RESUME_INTERVAL_MS);
				}
				stream.input(mobileId, message);
				return;
			}
		}
	}

	/** モバイルのセッションが終わった（切れた・ペアリングを外した）。 */
	dropMobile(mobileId: string): void {
		this.watchers.delete(mobileId);
		const paired = this.host.isPaired?.(mobileId) !== false;
		for (const fit of [...this.fits.values()]) {
			fit.forget(mobileId, paired ? 'disconnected' : undefined);
		}
		for (const [key, want] of this.fitWants) {
			if (key.startsWith(`${mobileId}\n`)) {
				want.dropped = true;
			}
		}
		const opens = this.openEpochs.get(mobileId);
		const openCount = [...this.openRequests.keys()].filter(key => key.startsWith(`${mobileId}\n`)).length;
		if (!paired) {
			this.openEpochs.delete(mobileId);
		} else if (opens !== undefined && openCount > 0) {
			opens.atDrop = opens.last;
			opens.openAtDrop = openCount;
		}
		clearTimeout(this.fitGraceTimers.get(mobileId));
		this.fitGraceTimers.delete(mobileId);
		if (paired && [...this.fits.values()].some(fit => fit.mobiles().includes(mobileId))) {
			this.fitGraceTimers.set(mobileId, setTimeout(() => {
				this.fitGraceTimers.delete(mobileId);
				for (const [pane, fit] of [...this.fits]) {
					if (this.panes.get(pane)?.subscriberEpoch(mobileId) === undefined) {
						fit.forget(mobileId);
					}
				}
			}, this.host.fitDisconnectGraceMs ?? FIT_DISCONNECT_GRACE_MS));
		}
		for (const key of [...this.openRequests.keys()]) {
			if (key.startsWith(`${mobileId}\n`)) {
				this.openRequests.delete(key);
			}
		}
		for (const [pane, stream] of this.panes) {
			stream.unsubscribe(mobileId);
			this.releaseIfUnused(pane, stream);
		}
		this.scheduleIdleDisconnect();
	}

	/**
	 * その端末が合わせているペインを元の寸法へ戻して手放す（端末が切れた・裏へ行った）。アプリは前面に戻ったら
	 * 頼み直す。
	 */
	releaseFitsOf(mobileId: string): void {
		for (const [key, want] of this.fitWants) {
			if (key.startsWith(`${mobileId}\n`)) {
				want.away = true;
			}
		}
		for (const fit of [...this.fits.values()]) {
			fit.forget(mobileId, 'background');
		}
	}

	/**
	 * アプリが前面に戻った。開いたままのペインをその端末の大きさに合わせる（裏にいる間に Mac が使っていても、見直した方に
	 * 合わせる）。つながりが切れていたら、開き直したとき（{@link openOnce}）に合わせる。
	 */
	resumeFitsOf(mobileId: string): void {
		for (const [key, want] of [...this.fitWants]) {
			if (key.startsWith(`${mobileId}\n`) && want.away) {
				this.resumeFit(mobileId, key.slice(mobileId.length + 1), 0);
			}
		}
	}

	/** 端末が最後に頼んだ大きさに合わせ直す（合わせている・頼まれていない・開いていない・合わせてよくないなら何もしない）。 */
	private resumeFit(mobileId: string, pane: string, minIntervalMs: number): void {
		if (this.host.isBackgrounded?.(mobileId) === true) {
			return; // 裏にいるままつなぎ直した（音声など）
		}
		const want = this.fitWants.get(`${mobileId}\n${pane}`);
		const epoch = this.panes.get(pane)?.subscriberEpoch(mobileId);
		if (want === undefined || epoch === undefined) {
			return;
		}
		const access = this.accessFor(mobileId);
		if (access.status !== 'ok' || paradisRexFitAllowed(true, this.fitSetting, access.access) !== true) {
			return;
		}
		want.away = false;
		const fit = this.fits.get(pane);
		if (fit?.isHolder(mobileId) === true || Date.now() - want.resumedAt < minIntervalMs) {
			return;
		}
		want.resumedAt = Date.now();
		this.fitFor(mobileId, pane, epoch, want.cols, want.rows, true);
	}

	/**
	 * ペインを開く要求。切れた後に、つなぎ直しただけならほかの持ち主から取らず、利用者が新しく開いたなら合わせる。
	 * 見分けられないときは、つなぎ直しとみなして譲る（{@link paradisRexIsReconnect}）。
	 */
	private noteFitReopen(mobileId: string, pane: string, epoch: number): void {
		const opens = this.openEpochs.get(mobileId);
		const reconnected = opens !== undefined && paradisRexIsReconnect(epoch, opens.atDrop, opens.openAtDrop);
		this.openEpochs.set(mobileId, { last: epoch, atDrop: opens?.atDrop ?? 0, openAtDrop: opens?.openAtDrop ?? 0 });
		const want = this.fitWants.get(`${mobileId}\n${pane}`);
		if (want === undefined) {
			return;
		}
		if (want.dropped) {
			want.reconnected = reconnected;
			if (!want.reconnected) {
				this.fits.get(pane)?.forgetYield(mobileId);
			}
		}
		want.dropped = false;
	}

	/** ペインを閉じた。アプリは閉じるときにも世代を 1 つ進める。 */
	private noteFitClose(mobileId: string): void {
		const opens = this.openEpochs.get(mobileId);
		if (opens !== undefined) {
			opens.last++;
		}
	}

	/** 合わせてよい端末が、一度も頼まずに閉じた。古いアプリは版を知らせてこないので、これで見分ける。 */
	private noteClosedWithoutFit(mobileId: string, pane: string): void {
		const access = this.accessFor(mobileId);
		if (this.panes.get(pane)?.subscriberEpoch(mobileId) !== undefined && !this.fitWants.has(`${mobileId}\n${pane}`)
			&& access.status === 'ok' && paradisRexFitAllowed(true, this.fitSetting, access.access) === true) {
			this.host.info?.('[paradisRexBridge] fit to mobile: the app never asked (closed too soon, or older than 0.12.45)');
		}
	}

	private get fitSetting(): unknown {
		return this.host.readSettings().fit;
	}

	/** `rex-fit`。開いていて、今の epoch で、入力できる端末だけ。 */
	private fitFor(mobileId: string, pane: string, epoch: number, cols: number, rows: number, takeover: boolean): void {
		const stream = this.panes.get(pane);
		const control = this.control;
		const reply = (reason: 'off' | 'read-only' | 'failed') => this.sendTo(mobileId, { t: 'rex-fit-state', pane, epoch, holder: 'none', reason });
		if (stream === undefined || control === undefined || stream.subscriberEpoch(mobileId) !== epoch) {
			// 開いていない・開き直す前の要求。開き直した後にアプリが頼み直す
			this.host.info?.(`[paradisRexBridge] fit to mobile: skipped (${stream === undefined || control === undefined ? 'pane not open' : 'stale epoch'})`);
			return;
		}
		const access = this.accessFor(mobileId);
		if (access.status !== 'ok' || this.fitSetting !== true) {
			reply('off');
			return;
		}
		if (access.access !== 'input') {
			reply('read-only');
			return;
		}
		const wantKey = `${mobileId}\n${pane}`;
		const want = this.fitWants.get(wantKey);
		const background = this.host.isBackgrounded?.(mobileId) === true;
		this.fitWants.set(wantKey, { cols, rows, away: background, resumedAt: want?.resumedAt ?? 0, dropped: false, reconnected: want?.reconnected === true && !takeover });
		if (background) {
			// 見ていない間は合わせない（裏にいるままつなぎ直した）。前面に戻ったら合わせる
			this.host.info?.('[paradisRexBridge] fit to mobile: skipped (app in background)');
			return;
		}
		let fit = this.fits.get(pane);
		if (fit === undefined) {
			const key = paradisParseRexPaneKey(pane);
			if (key === undefined) {
				reply('failed');
				return;
			}
			const sizes = this.fitSizes.get(pane) ?? {};
			this.fitSizes.set(pane, sizes);
			const created: ParadisRexPaneFit = new ParadisRexPaneFit({
				control, sessionId: stream.sessionId, blockId: key.blockId, pane, sizes,
				send: (target, message) => {
					if (message.t === 'rex-fit-state') {
						this.host.info?.(`[paradisRexBridge] fit to mobile: ${message.holder}${message.reason !== undefined ? ` (${message.reason})` : ''}`);
					}
					this.sendTo(target, message);
				},
				onIdle: () => {
					if (this.fits.get(pane) === created && !created.busy) {
						this.fits.delete(pane);
						// 手放し終えるまで待っていたセッションから離れる
						this.detachIfUnused(created.sessionId);
						this.scheduleIdleDisconnect();
					}
				},
				warn: (message, error) => this.host.warn(message, error),
			});
			fit = created;
			this.fits.set(pane, fit);
		}
		fit.fit(mobileId, epoch, { cols, rows }, takeover, want?.reconnected === true);
	}

	/** Rex との接続が切れた・捨てた。Rex は切れた接続の持ち主を自分で外すので、呼び出しはしない。 */
	private dropFits(): void {
		for (const fit of this.fits.values()) {
			fit.dispose();
		}
		this.fits.clear();
	}

	private accessFor(mobileId: string) {
		const settings = this.host.readSettings();
		const access = paradisRexAccessFor(settings.enabled, settings.devices, mobileId);
		if (access.status === 'ok' && this.host.isPaired !== undefined && !this.host.isPaired(mobileId)) {
			return { status: 'denied' as const };
		}
		return access;
	}

	/**
	 * ペアリングを外した端末の許可を設定から消す（許可の台帳に、もう無い端末を残さない）。
	 * 端末の台帳を読み終えた後、端末を外したときだけ呼ぶ（読む前に呼ぶと全部の許可が消える）。
	 */
	async forgetUnpairedDevices(): Promise<void> {
		const isPaired = this.host.isPaired;
		for (const key of [...this.fitWants.keys()]) {
			if (isPaired?.(key.slice(0, key.indexOf('\n'))) === false) {
				this.fitWants.delete(key);
			}
		}
		const write = this.host.writeDevices;
		if (isPaired === undefined || write === undefined) {
			return;
		}
		const devices = this.host.readSettings().devices;
		if (devices === null || typeof devices !== 'object' || Array.isArray(devices)) {
			return;
		}
		let next = paradisRexWithDeviceAccess(devices, '', undefined);
		const stale = Object.keys(next).filter(mobileId => !isPaired(mobileId));
		if (stale.length === 0) {
			return;
		}
		for (const mobileId of stale) {
			next = paradisRexWithDeviceAccess(next, mobileId, undefined);
		}
		await write(next);
	}

	// ---- ペインのエージェント ----

	/** 会話の写しの様子が変わったかもしれない（relay サービスが会話の写しの確かめ直しのたびに呼ぶ）。印が変わったら一覧を送り直す。 */
	refreshAgents(): void {
		if (this.agentPanes === undefined || this.watchers.size === 0) {
			return;
		}
		if (agentsSignature(this.agentPanes.agents()) !== this.agentsSignature) {
			this.scheduleListPush();
		}
	}

	/** agent チャネルの仮のペインの持ち主か。 */
	ownsAgentOwner(owner: { readonly windowId: number; readonly windowSession: string; readonly terminalId: number; readonly token: string }): boolean {
		return this.enabled && this.control !== undefined && this.agentPanes?.ownsOwner(owner) === true;
	}

	/** その端末が Rex のペインの会話を見てよいか（`input` なら発言も送れる）。 */
	agentAccessFor(mobileId: string): ParadisRexAccess | undefined {
		const access = this.accessFor(mobileId);
		return access.status === 'ok' ? access.access : undefined;
	}

	/**
	 * Rex のペインの会話への操作（agent チャネルの `action/*` を会話の写しが確かめて回してきたもの）。今のターミナルでは
	 * 持ち主のウィンドウが画面を読んでから打つ。Rex のペインはここで、Rex の画面の文字（{@link ParadisRexScreenText}）を
	 * 読んで同じ確かめ方で打つ。
	 *
	 * - 発言: 貼り付けてから Enter（今のターミナルと同じ順。打つ前と Enter の前に、引き受けた操作がまだ有効かを確かめる）。
	 *   Claude Code の再開の確認・子エージェントの計画の承認が出ている間、Antigravity CLI が作業中・確認待ちの間は打たない
	 * - 承認・質問: 今のターミナルと同じ手順（paradisAgentInteractionAnswer.ts）でキーを打つ
	 * - PC の画面を閉じる（Esc）: 再開の確認が出ていなければ打つ
	 * - 設定の変更（モデル・effort）: 確認の画面を見ながら打つ手順がウィンドウにしか無いので、打たない
	 * - 見るだけの端末からの操作は断る
	 */
	async handleAgentAction(mobileId: string, payload: Uint8Array): Promise<void> {
		const agents = this.host.agents;
		if (agents === undefined || this.agentPanes === undefined) {
			return;
		}
		let raw: unknown;
		try {
			raw = JSON.parse(new TextDecoder().decode(payload));
		} catch {
			return;
		}
		if (typeof raw === 'object' && raw !== null && (raw as { t?: unknown }).t === 'action/approvalOptions') {
			await this.replyApprovalOptions(mobileId, raw as Record<string, unknown>);
			return;
		}
		const msg = paradisDecodeMobileAgentAction(raw);
		if (msg === undefined || msg.windowId !== PARADIS_REX_AGENT_WINDOW_ID) {
			return;
		}
		const target = this.agentPanes.entryFor(msg.id, msg.token);
		if (target === undefined) {
			return;
		}
		const windowSession = target.windowSession;
		const answers = msg.kind === 'interaction' || msg.kind === 'claudeSetting';
		let interactionAccepted = false;
		const result = (status: 'accepted' | 'rejected', code?: string, message?: string, consumed?: boolean) => {
			if (status === 'rejected' && consumed !== true && msg.kind === 'sendMessage') {
				agents.noteSendRejected(mobileId, msg.requestId, msg.token, windowSession);
			}
			agents.sendAgent(mobileId, encoder.encode(JSON.stringify({
				t: 'action-result', id: msg.id, token: msg.token, requestId: msg.requestId, status,
				...(code !== undefined ? { code } : {}), ...(message !== undefined ? { message } : {}), ...(consumed === true ? { consumed: true } : {}),
			})));
		};
		const claim = agents.claimAction(mobileId, msg.requestId, msg.token, msg.epoch, windowSession);
		if (claim === 'expired') {
			return;
		}
		if (claim === 'stale') {
			result('rejected', 'stale-session', '操作対象のエージェントセッションが変わりました');
			return;
		}
		const control = this.control;
		const sessionId = this.sessionOf(target.blockId);
		let screen: ParadisRexScreenText | undefined;
		let release: (() => void) | undefined;
		try {
			if (this.agentAccessFor(mobileId) !== 'input') {
				result('rejected', 'read-only', REX_READ_ONLY_MESSAGE);
				return;
			}
			if (msg.kind === 'claudeSetting') {
				result('rejected', 'agent-unsupported', REX_SETTING_UNSUPPORTED_MESSAGE);
				return;
			}
			if (control === undefined || sessionId === undefined) {
				result('rejected', 'stale-session', '操作対象のエージェントセッションが変わりました');
				return;
			}
			const where = { session_id: sessionId, block_id: target.blockId };
			const sameTarget = () => this.control === control && this.agentAccessFor(mobileId) === 'input' && this.agentPanes?.entryFor(msg.id, msg.token)?.blockId === target.blockId;
			release = await this.holdForAgent(control, sessionId);
			screen = await ParadisRexScreenText.start(control, where);
			const currentScreen = screen;
			const write = async (data: string) => {
				await control.call('com.superlogical.terminal.write', { ...where, args: { data } });
				// 打つ前に始まった読み取りではなく、打った後の画面を読む
				await currentScreen.refreshAfterInput().catch(() => undefined);
			};
			if (msg.kind === 'interaction') {
				const answer = await paradisAnswerAgentInteraction({
					readScreen: () => currentScreen.text,
					readLogicalScreen: () => currentScreen.logical,
					sendKey: write,
				}, {
					sameTarget,
					continueInteraction: async () => agents.continueInteraction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, windowSession),
					wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
				}, msg);
				if (answer.kind === 'rejected') {
					result('rejected', answer.code, answer.message);
				} else if (answer.kind === 'accepted') {
					interactionAccepted = true;
					result('accepted');
				}
				return;
			}
			const resumePrompt = target.kind === 'claude' ? paradisClaudeResumeScreenPrompt(currentScreen.text) : undefined;
			if (msg.kind === 'closePanel') {
				// 会話を開き直した直後の確認では Esc も答えになる。打たずに PC で選んでもらう
				if (resumePrompt !== undefined) {
					result('rejected', REX_CLAUDE_RESUME_PROMPT_CODE, `Mac の Claude Code で${PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES[resumePrompt]}が出ています。Mac で選んでから閉じてください`);
					return;
				}
				// 画面を読む間に、操作の相手が変わっていないか
				if (!sameTarget() || !agents.validateAction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, windowSession)) {
					result('rejected', 'stale-session', '操作対象のエージェントセッションが変わりました');
					return;
				}
				await write('\x1b');
				result('accepted');
				return;
			}
			if (resumePrompt !== undefined) {
				result('rejected', REX_CLAUDE_RESUME_PROMPT_CODE, `Mac の Claude Code で${PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES[resumePrompt]}が出ています。Mac で選んでから送り直してください`);
				return;
			}
			// 子エージェントの計画の承認が出ている間に貼り付けた文と Enter は捨てられる
			if (target.kind === 'claude' && paradisScreenShowsClaudeYesNoPlanPrompt(currentScreen.text)) {
				result('rejected', PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_CODE, PARADIS_CLAUDE_PLAN_APPROVAL_ON_PC_MESSAGE);
				return;
			}
			// フォルダの信頼の確認など、Enter が選択肢を選ぶ確認が出ている間は打たない（既定の「No, exit」で Claude Code が終わる）
			if ((target.kind === 'claude' || target.kind === 'codex') && paradisScreenShowsStartupOrGenericConfirm(currentScreen.text, target.kind)) {
				result('rejected', 'confirm-on-pc', 'Mac のターミナルに確認の画面が出ています。Mac で答えてから送ってください');
				return;
			}
			// Antigravity CLI は、入力欄で待っていると Rex の状態（OSC 7501）で確かめられるときだけ打つ
			const antigravityBlock = () => {
				if (target.kind !== 'antigravity') {
					return undefined;
				}
				const program = this.agentPanes?.entryFor(msg.id, msg.token)?.program;
				const status = program?.state === 'blocked' ? (program.waitKind === 'question' ? 'question' : 'permission') : program?.state === 'working' ? 'working' : undefined;
				return paradisAntigravitySendBlock({
					agyInForeground: this.agentPanes?.entryFor(msg.id, msg.token)?.kind === 'antigravity',
					status, pendingInteraction: agents.chatState(msg.token)?.interaction !== undefined,
					multiline: msg.text.includes('\n'),
					// Rex の貼り付けが bracketed paste になるかは、agy が端末のモードを立てているかによる。確かめられないので複数行は送らない
					bracketedPaste: false,
				});
			};
			const blockedBefore = antigravityBlock();
			if (blockedBefore !== undefined) {
				result('rejected', 'agent-busy', PARADIS_ANTIGRAVITY_SEND_BLOCK_MESSAGES[blockedBefore]);
				return;
			}
			const enter = paradisRexKeyEvent({ name: 'enter' });
			const validate = async () => sameTarget() && antigravityBlock() === undefined && agents.validateAction(mobileId, msg.requestId, msg.token, msg.epoch, msg.id, windowSession);
			const outcome = await paradisSendAgentMessageToTui(msg.text, async (text, _execute, bracketed) => {
				if (bracketed === true) {
					await control.call('block.event', { ...where, event: { type: 'paste', payload: { text } } });
				} else {
					await control.call('block.event', { ...where, event: { type: 'key', payload: enter } });
				}
			}, validate);
			if (!outcome.executed) {
				result('rejected', 'stale-session', outcome.consumed ? 'メッセージの貼り付け後にエージェントセッションが変わりました' : '送信前にエージェントセッションが変わりました', outcome.consumed);
				return;
			}
			result('accepted');
		} catch (error) {
			this.host.warn('[paradisRexBridge] agent action failed', error instanceof ParadisRexCallError ? error.code : (error as Error)?.name);
			result('rejected', 'failed', 'Rex へ送れませんでした');
		} finally {
			screen?.dispose();
			if (answers) {
				agents.finishInteraction(mobileId, msg.requestId, msg.token, windowSession, interactionAccepted ? 'accepted' : 'failed');
			}
			release?.();
		}
	}

	/** セッションへ付き、エージェントへの操作の間だけ離れないように数える。返り値で手放す（数を戻し、使っていなければ離れる）。 */
	private async holdForAgent(control: ParadisRexControl, sessionId: string): Promise<() => void> {
		this.agentBusy.set(sessionId, (this.agentBusy.get(sessionId) ?? 0) + 1);
		let released = false;
		const release = () => {
			if (released) {
				return;
			}
			released = true;
			const left = (this.agentBusy.get(sessionId) ?? 1) - 1;
			if (left > 0) {
				this.agentBusy.set(sessionId, left);
			} else {
				this.agentBusy.delete(sessionId);
			}
			this.detachIfUnused(sessionId);
		};
		try {
			if (!this.attached.has(sessionId)) {
				// 書き込みと画面の読み取りには、そのセッションへの attach が要る。寸法・フォーカスは変わらない
				await control.call('session.attach', { session_id: sessionId });
				this.attached.add(sessionId);
			}
		} catch (error) {
			release();
			throw error;
		}
		return release;
	}

	/** 許可の確認の選択肢（`action/approvalOptions`）を、Rex の画面から読んで返す（今のターミナルと同じ読み方）。 */
	private async replyApprovalOptions(mobileId: string, msg: Record<string, unknown>): Promise<void> {
		const agents = this.host.agents;
		const { id, token, requestId, interactionId } = msg;
		if (agents === undefined || typeof id !== 'number' || typeof token !== 'string' || typeof requestId !== 'string' || typeof interactionId !== 'string') {
			return;
		}
		const target = this.agentPanes?.entryFor(id, token);
		const control = this.control;
		const sessionId = target !== undefined ? this.sessionOf(target.blockId) : undefined;
		if (target === undefined || control === undefined || sessionId === undefined || this.agentAccessFor(mobileId) === undefined) {
			return;
		}
		const agent = msg.agent === 'codex' ? 'codex' : 'claude';
		let read: ReturnType<typeof paradisApprovalOptionsFromScreen>;
		let screen: ParadisRexScreenText | undefined;
		let release: (() => void) | undefined;
		try {
			release = await this.holdForAgent(control, sessionId);
			screen = await ParadisRexScreenText.start(control, { session_id: sessionId, block_id: target.blockId });
			const deadline = Date.now() + PARADIS_APPROVAL_OPTIONS_WAIT_MS;
			for (; ;) {
				read = paradisApprovalOptionsFromScreen(agent, screen.logical);
				if (read !== undefined || Date.now() >= deadline || this.control !== control) {
					break;
				}
				await new Promise(resolve => setTimeout(resolve, 200));
			}
		} catch (error) {
			this.host.warn('[paradisRexBridge] reading approval options failed', error instanceof ParadisRexCallError ? error.code : (error as Error)?.name);
		} finally {
			screen?.dispose();
			release?.();
		}
		agents.sendAgent(mobileId, encoder.encode(JSON.stringify({
			t: 'approval-options', id, token, requestId, interactionId,
			...(read !== undefined ? { options: read.options, promptHash: read.promptHash, ...(read.warning !== undefined ? { warning: read.warning } : {}) } : { error: 'unreadable' }),
		})));
	}

	private sendTo(mobileId: string, message: ParadisRexServerMessage): void {
		this.host.send(mobileId, encoder.encode(JSON.stringify(message)));
	}

	private async startWatching(mobileId: string): Promise<void> {
		clearTimeout(this.idleTimer);
		if (this.accessFor(mobileId).status === 'ok') {
			await this.ensureControl();
		}
		if (this.watchers.has(mobileId)) {
			this.sendList(mobileId);
		}
	}

	private async open(mobileId: string, pane: string, epoch: number): Promise<void> {
		this.pendingOpens.set(pane, (this.pendingOpens.get(pane) ?? 0) + 1);
		try {
			await this.openOnce(mobileId, pane, epoch);
		} finally {
			const left = (this.pendingOpens.get(pane) ?? 1) - 1;
			if (left > 0) {
				this.pendingOpens.set(pane, left);
			} else {
				this.pendingOpens.delete(pane);
				const stream = this.panes.get(pane);
				if (stream !== undefined) {
					this.releaseIfUnused(pane, stream);
				}
			}
		}
	}

	private async openOnce(mobileId: string, pane: string, epoch: number): Promise<void> {
		const requestKey = `${mobileId}\n${pane}`;
		const current = () => this.openRequests.get(requestKey) === epoch;
		const closed = (reason: ParadisRexClosedReason) => {
			if (current()) {
				this.openRequests.delete(requestKey);
				this.sendTo(mobileId, { t: 'rex-closed', pane, epoch, reason });
			}
			this.scheduleIdleDisconnect();
		};
		const access = this.accessFor(mobileId);
		if (access.status !== 'ok') {
			closed(access.status);
			return;
		}
		const key = paradisParseRexPaneKey(pane);
		if (key === undefined || key.hostId !== PARADIS_REX_LOCAL_HOST_ID) {
			closed('not-found');
			return;
		}
		clearTimeout(this.idleTimer);
		const control = await this.ensureControl();
		if (control === undefined) {
			closed(this.status.state === 'outdated' ? 'outdated' : 'not-running');
			return;
		}
		let stream = this.panes.get(pane);
		if (stream === undefined) {
			let pending = this.opening.get(pane);
			if (pending === undefined) {
				pending = this.createStream(control, pane, key.blockId);
				this.opening.set(pane, pending);
				void pending.finally(() => this.opening.delete(pane));
			}
			stream = await pending;
		}
		if (stream === undefined) {
			closed('not-found');
			return;
		}
		// 待つ間に閉じた・開き直した・つながりが切れた要求は捨てる
		if (!current()) {
			return;
		}
		// 待つ間に許可が変わっていないか
		const now = this.accessFor(mobileId);
		if (now.status !== 'ok') {
			closed(now.status);
			return;
		}
		if (!stream.subscribe(mobileId, epoch, now.access)) {
			this.openRequests.delete(requestKey);
		} else if (this.fitWants.get(requestKey)?.away === true) {
			// 裏にいる間に切れたアプリが、前面に戻って開き直した
			this.resumeFit(mobileId, pane, 0);
		}
	}

	private async createStream(control: ParadisRexControl, pane: string, blockId: string): Promise<ParadisRexPaneStream | undefined> {
		const sessionId = this.sessionOf(blockId);
		if (sessionId === undefined) {
			return undefined;
		}
		try {
			if (!this.attached.has(sessionId)) {
				// データ接続には、そのセッションへの attach が要る（attach_all では足りない）。寸法・フォーカスは変わらない
				await control.call('session.attach', { session_id: sessionId });
				this.attached.add(sessionId);
			}
		} catch (error) {
			// Rex の文言には ID が入りうるので、種類だけ残す
			this.host.warn('[paradisRexBridge] attach failed', error instanceof ParadisRexCallError ? error.code : (error as Error)?.name);
			return undefined;
		}
		const stream = new ParadisRexPaneStream({
			control, sessionId, blockId, pane,
			send: (mobileId, payload) => this.host.send(mobileId, payload),
			onEnded: reason => {
				if (this.panes.get(pane) === stream) {
					this.panes.delete(pane);
				}
				if (reason === 'closed' || reason === 'exited' || reason === 'not-found') {
					this.fitSizes.delete(pane);
					for (const key of [...this.fitWants.keys()]) {
						if (key.endsWith(`\n${pane}`)) {
							this.fitWants.delete(key);
						}
					}
				}
				const fit = this.fits.get(pane);
				if (fit !== undefined) {
					if (reason === 'closed' || reason === 'not-found' || !control.isOpen) {
						// ペインが無い・Rex と切れた。戻す先が無い（データ接続だけが切れたなら、制御の接続で戻して手放す）
						fit.dispose();
						this.fits.delete(pane);
					} else {
						void fit.releaseAll();
					}
				}
				stream.dispose();
				this.detachIfUnused(sessionId);
				this.scheduleIdleDisconnect();
			},
			warn: (message, error) => this.host.warn(message, error),
		});
		this.panes.set(pane, stream);
		void stream.start();
		return stream;
	}

	private closeFor(mobileId: string, pane: string): void {
		this.fits.get(pane)?.forget(mobileId);
		const stream = this.panes.get(pane);
		if (stream === undefined) {
			return;
		}
		stream.unsubscribe(mobileId);
		this.releaseIfUnused(pane, stream);
	}

	private releaseIfUnused(pane: string, stream: ParadisRexPaneStream): void {
		if (stream.subscriberCount > 0 || this.panes.get(pane) !== stream || (this.pendingOpens.get(pane) ?? 0) > 0) {
			return;
		}
		this.panes.delete(pane);
		stream.dispose();
		this.detachIfUnused(stream.sessionId);
		this.scheduleIdleDisconnect();
	}

	private detachIfUnused(sessionId: string): void {
		// 手放し（元の寸法へ戻す・disown）が終わるまでは離れない。離れると持ち主の口が使えず、小さいまま残る
		if (!this.attached.has(sessionId) || [...this.panes.values()].some(stream => stream.sessionId === sessionId) || [...this.fits.values()].some(fit => fit.sessionId === sessionId)
			|| (this.agentBusy.get(sessionId) ?? 0) > 0) {
			return;
		}
		this.attached.delete(sessionId);
		this.control?.call('session.detach', { session_id: sessionId }).catch(() => { /* 切れていれば付いていない */ });
	}

	private sessionOf(blockId: string): string | undefined {
		for (const [sessionId, entry] of this.sessions) {
			if (entry.listed?.some(block => block.block_id === blockId)) {
				return sessionId;
			}
			for (const window of entry.view?.windows ?? []) {
				for (const layer of window.layers ?? []) {
					if (layer.blocks?.some(block => block.block_id === blockId)) {
						return sessionId;
					}
				}
			}
		}
		return undefined;
	}

	// ---- 一覧 ----

	private buildHosts(): IParadisRexHost[] {
		const sessions: IParadisRexSession[] = [];
		const agents = this.agentPanes?.agents();
		this.agentsSignature = agentsSignature(agents);
		for (const sessionId of this.sessionOrder) {
			const entry = this.sessions.get(sessionId);
			if (entry !== undefined) {
				sessions.push(paradisRexSessionFromView(PARADIS_REX_LOCAL_HOST_ID, sessionId, entry.label, entry.view, entry.listed, this.live, agents));
			}
		}
		return [{ hostId: PARADIS_REX_LOCAL_HOST_ID, label: '', sessions }];
	}

	private listStatus(): ParadisRexStatus {
		switch (this.status.state) {
			case 'running': return 'ok';
			case 'off': return 'off';
			case 'outdated': return 'outdated';
			case 'not-running': return 'not-running';
			default: return this.control !== undefined ? 'ok' : 'error';
		}
	}

	private sendList(mobileId: string, hosts?: IParadisRexHost[]): void {
		const access = this.accessFor(mobileId);
		const serverStatus = this.listStatus();
		const status: ParadisRexStatus = access.status !== 'ok' ? access.status : serverStatus;
		this.sendTo(mobileId, {
			t: 'rex-list', rev: ++this.rev, status,
			...(status === 'ok' && access.status === 'ok' ? { access: access.access } : {}),
			...(this.version !== undefined ? { rexVersion: this.version } : {}),
			...(status === 'outdated' ? { minRexVersion: PARADIS_REX_MIN_VERSION_LABEL } : {}),
			...(status === 'ok' && access.status === 'ok' && paradisRexFitAllowed(true, this.fitSetting, access.access) === true ? { fit: true as const } : {}),
			hosts: status === 'ok' ? hosts ?? this.buildHosts() : [],
		});
	}

	private scheduleListPush(): void {
		if (this.listTimer !== undefined) {
			return;
		}
		this.listTimer = setTimeout(() => {
			this.listTimer = undefined;
			const hosts = this.buildHosts();
			for (const mobileId of this.watchers) {
				this.sendList(mobileId, hosts);
			}
			this.updateCounts();
		}, LIST_PUSH_DELAY_MS);
	}

	private updateCounts(): void {
		if (this.status.state !== 'running') {
			return;
		}
		const hosts = this.buildHosts();
		let panes = 0;
		for (const session of hosts[0].sessions) {
			panes += session.windows.reduce((sum, window) => sum + window.panes.length, 0) + (session.detached?.length ?? 0);
		}
		this.setStatus({ ...this.status, sessions: hosts[0].sessions.length, panes });
	}

	// ---- Rex への接続 ----

	private ensureControl(): Promise<ParadisRexControl | undefined> {
		if (!this.enabled) {
			this.setStatus({ state: 'off' });
			return Promise.resolve(undefined);
		}
		if (this.control?.isOpen) {
			return Promise.resolve(this.control);
		}
		this.connecting ??= this.connect().finally(() => { this.connecting = undefined; });
		return this.connecting;
	}

	private async connect(): Promise<ParadisRexControl | undefined> {
		clearTimeout(this.reconnectTimer);
		const control = new ParadisRexControl(this.host.socketPath ?? paradisRexSocketPath(), this.host.clientVersion);
		try {
			await control.connect();
			this.controlListeners.clear();
			this.controlListeners.add(control.onDidEvent(event => this.onEvent(event.type, event.payload)));
			// 準備の途中で切れても取りこぼさないよう、すぐ付ける（this.control になる前は onControlClosed が無視する）
			this.controlListeners.add(control.onDidClose(() => this.onControlClosed(control)));
			// どのセッションにも付かずに、全体の出来事（題名・状態の知らせを含む）を受ける
			const boot = await control.call<{ attach_all?: { sessions?: { session_id?: unknown; label?: unknown }[] } }>('session.bootstrap', { event_scope: 'all', attach_session_ids: [] });
			const version = await control.call<{ rex_version?: unknown }>('server.version').catch(() => ({ rex_version: undefined }));
			this.version = typeof version.rex_version === 'string' ? version.rex_version.slice(0, 40) : undefined;
			this.sessions.clear();
			this.live.clear();
			this.attached.clear();
			this.sessionOrder = [];
			for (const session of boot.attach_all?.sessions ?? []) {
				if (typeof session.session_id === 'string') {
					this.sessionOrder.push(session.session_id);
					this.sessions.set(session.session_id, { label: typeof session.label === 'string' ? session.label : '', view: undefined, listed: undefined });
				}
			}
			if (!this.usable(control)) {
				throw new ParadisRexConnectError('failed', 'Rex connection was closed during setup');
			}
			this.control = control;
			await Promise.all(this.sessionOrder.map(sessionId => this.loadSession(control, sessionId)));
			if (!this.usable(control)) {
				throw new ParadisRexConnectError('failed', 'Rex connection was closed during setup');
			}
			this.reconnectAttempt = 0;
			this.setStatus({ state: 'running', ...(this.version !== undefined ? { version: this.version } : {}), checkedAt: Date.now() });
			this.updateCounts();
			this.scheduleListPush();
			return control;
		} catch (error) {
			if (this.control === control) {
				this.control = undefined;
			}
			this.controlListeners.clear();
			control.dispose();
			if (this._store.isDisposed) {
				return undefined;
			}
			if (!this.enabled) {
				this.setStatus({ state: 'off' });
				return undefined;
			}
			const reason = error instanceof ParadisRexConnectError ? error.reason : 'failed';
			this.setStatus({
				state: reason === 'not-running' ? 'not-running' : reason === 'outdated' ? 'outdated' : 'error',
				...(reason === 'outdated' ? { minVersion: PARADIS_REX_MIN_VERSION_LABEL } : {}),
				checkedAt: Date.now(),
			});
			this.scheduleListPush();
			this.scheduleReconnect();
			return undefined;
		}
	}

	private async loadSession(control: ParadisRexControl, sessionId: string): Promise<void> {
		const entry = this.sessions.get(sessionId);
		if (entry === undefined) {
			return;
		}
		try {
			const [view, listed] = await Promise.all([
				control.call<IParadisRexView>('session.view', { session_id: sessionId }),
				control.call<{ blocks?: IParadisRexListedBlock[] }>('session.list_blocks', { session_id: sessionId }),
			]);
			entry.view = view;
			entry.listed = listed.blocks ?? [];
			if (typeof view.label === 'string') {
				entry.label = view.label;
			}
		} catch {
			// 読む間に消えたセッションは、出来事で一覧から外れる
			return;
		}
		await this.loadPaneInfo(control, sessionId, entry);
	}

	/**
	 * まだ知らないペインの題名と状態を読む（以後は出来事で追う）。RexPocket も一覧を作るときに同じ 2 つを呼ぶ。
	 * 読めなかったペインは名前だけで出す。
	 */
	private async loadPaneInfo(control: ParadisRexControl, sessionId: string, entry: ISessionEntry): Promise<void> {
		const blockIds = new Set<string>();
		for (const block of entry.listed ?? []) {
			if (typeof block.block_id === 'string' && (block.creator_name === undefined || block.creator_name === PARADIS_REX_TERMINAL_CREATOR)) {
				blockIds.add(block.block_id);
			}
		}
		await Promise.all([...blockIds].filter(blockId => !this.live.has(blockId)).map(async blockId => {
			const target = { session_id: sessionId, block_id: blockId, args: {} };
			const [title, status, process] = await Promise.all([
				control.call<{ title?: unknown }>('com.superlogical.terminal.title', target).catch(() => undefined),
				control.call<{ records?: { id?: unknown }[] }>('com.superlogical.terminal.program_status', target).catch(() => undefined),
				this.agentPanes !== undefined ? control.call<{ foreground?: unknown }>('com.superlogical.terminal.process', target).catch(() => undefined) : undefined,
			]);
			const root = status?.records?.find(record => record.id === undefined || record.id === null);
			// 読む間にブロックが閉じたら、台帳を作り直さない（ParadisRexAgentPanes が閉じたブロックを覚えている）
			if (this.control === control && process !== undefined && this.sessions.get(sessionId) === entry) {
				// 前から動いていたエージェント（起動は見ていない）
				this.agentPanes?.noteProgramStatus(blockId, root !== undefined ? paradisRexStatusFromRecord(root) : undefined);
				this.agentPanes?.observe(blockId, paradisRexReadProcess(process.foreground), false);
			}
			// 読む間に出来事で埋まっていたら、そちらを残す
			if (this.live.has(blockId)) {
				return;
			}
			this.live.set(blockId, {
				...(typeof title?.title === 'string' && title.title.length > 0 ? { title: title.title } : {}),
				...(root !== undefined ? paradisRexStatusFromRecord(root) : {}),
			});
		}));
	}

	private onControlClosed(control: ParadisRexControl): void {
		if (this.control !== control) {
			return;
		}
		this.dropControl();
		this.dropFits();
		for (const stream of [...this.panes.values()]) {
			stream.end('disconnected');
		}
		this.panes.clear();
		if (this.enabled) {
			this.setStatus({ state: 'not-running', checkedAt: Date.now() });
			this.scheduleListPush();
			this.scheduleReconnect();
		}
	}

	private scheduleReconnect(): void {
		clearTimeout(this.reconnectTimer);
		if (!this.enabled || this.allowedWatcherCount() === 0) {
			return;
		}
		const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
		this.reconnectAttempt++;
		this.reconnectTimer = setTimeout(() => void this.ensureControl(), delay);
	}

	private scheduleIdleDisconnect(): void {
		clearTimeout(this.idleTimer);
		if (this.allowedWatcherCount() > 0 || this.panes.size > 0 || this.fits.size > 0) {
			return;
		}
		this.idleTimer = setTimeout(() => {
			if (this.allowedWatcherCount() === 0 && this.panes.size === 0 && this.fits.size === 0) {
				this.dropControl();
			}
		}, IDLE_DISCONNECT_MS);
	}

	/** 準備の途中の接続をまだ使ってよいか（設定がオフになった・切れた・捨てられたら使わない）。 */
	private usable(control: ParadisRexControl): boolean {
		return !this._store.isDisposed && this.enabled && control.isOpen;
	}

	/** 一覧を見ていて、許可されている端末の数（許可の無い端末のために Rex へつなぎ続けない）。 */
	private allowedWatcherCount(): number {
		let count = 0;
		for (const mobileId of this.watchers) {
			if (this.accessFor(mobileId).status === 'ok') {
				count++;
			}
		}
		return count;
	}

	/** 今の Rex の接続と、それに付けた購読を捨てる（close フレームで閉じるので、Rex 側にクライアントは残らない）。 */
	private dropControl(): void {
		const control = this.control;
		this.control = undefined;
		this.agentPanes?.clear();
		this.attached.clear();
		this.controlListeners.clear();
		control?.dispose();
	}

	private setStatus(status: IParadisRexServerStatus): void {
		this.status = status;
		this._onDidChangeStatus.fire(status);
	}

	// ---- Rex の出来事 ----

	private onEvent(type: string, payload: Record<string, unknown>): void {
		const control = this.control;
		if (control === undefined) {
			return;
		}
		switch (type) {
			case 'session_created': {
				const session = payload.session as { session_id?: unknown; label?: unknown } | undefined;
				if (typeof session?.session_id === 'string' && !this.sessions.has(session.session_id)) {
					this.sessionOrder.push(session.session_id);
					this.sessions.set(session.session_id, { label: typeof session.label === 'string' ? session.label : '', view: undefined, listed: undefined });
					this.scheduleSessionRefresh(session.session_id);
				}
				return;
			}
			case 'session_destroyed': {
				const sessionId = payload.session_id;
				if (typeof sessionId === 'string') {
					for (const block of this.sessions.get(sessionId)?.listed ?? []) {
						if (typeof block.block_id === 'string') {
							this.agentPanes?.forget(block.block_id);
						}
					}
					this.sessions.delete(sessionId);
					this.sessionOrder = this.sessionOrder.filter(id => id !== sessionId);
					this.attached.delete(sessionId);
					for (const stream of [...this.panes.values()]) {
						if (stream.sessionId === sessionId) {
							stream.end('closed');
						}
					}
					this.scheduleListPush();
				}
				return;
			}
			case 'session_moved':
				void this.reloadOrder(control);
				return;
			case 'event_dropped':
				for (const sessionId of this.sessionOrder) {
					this.scheduleSessionRefresh(sessionId);
				}
				return;
			case 'session_event': {
				const sessionId = payload.session_id;
				const event = payload.event as { type?: unknown; payload?: unknown } | undefined;
				if (typeof sessionId !== 'string' || typeof event?.type !== 'string') {
					return;
				}
				const inner = event.payload !== null && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
				if (event.type === 'block_event') {
					this.onBlockEvent(inner);
					return;
				}
				if (event.type === 'block_owner_changed') {
					// 構造は変わらないので一覧は読み直さない。合わせているペインだけが見る
					if (typeof inner.block_id === 'string') {
						for (const fit of this.fits.values()) {
							if (fit.blockId === inner.block_id) {
								fit.onOwnerChanged(typeof inner.owner === 'string' ? inner.owner : undefined, typeof inner.reason === 'string' ? inner.reason : undefined);
							}
						}
					}
					return;
				}
				if (event.type === 'block_closed' && typeof inner.block_id === 'string') {
					this.live.delete(inner.block_id);
					this.agentPanes?.forget(inner.block_id);
					for (const [pane, stream] of this.panes) {
						if (paradisParseRexPaneKey(pane)?.blockId === inner.block_id) {
							stream.end('closed');
						}
					}
				}
				if (event.type === 'session_label_changed' && typeof inner.label === 'string') {
					const entry = this.sessions.get(sessionId);
					if (entry !== undefined) {
						entry.label = inner.label;
					}
				}
				// 構造の変化（ブロック・ウィンドウ・名前・並び）。見え方を読み直す
				this.scheduleSessionRefresh(sessionId);
				return;
			}
		}
	}

	private onBlockEvent(event: Record<string, unknown>): void {
		const blockId = event.block_id;
		const name = event.name;
		if (typeof blockId !== 'string' || typeof name !== 'string') {
			return;
		}
		const payload = event.payload !== null && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
		if (name === 'process_changed') {
			// 手前のプロセスが替わった（エージェントの起動・終了を今見た）
			this.agentPanes?.observe(blockId, paradisRexReadProcess(payload.foreground), true);
			return;
		}
		const current = this.live.get(blockId) ?? {};
		let next: IParadisRexPaneLive | undefined;
		if (name === 'title_changed' && typeof payload.title === 'string') {
			next = { ...current, title: payload.title };
		} else if (name === 'program_status_changed') {
			const record = payload.record as { id?: unknown } | undefined;
			// 根の記録（id の無いもの）だけをペインの状態にする
			if (record !== undefined && (record.id === undefined || record.id === null)) {
				const { state, waitKind } = paradisRexStatusFromRecord(record);
				next = { title: current.title, exited: current.exited, state, waitKind };
			}
		} else if (name === 'program_status_removed') {
			next = { title: current.title, exited: current.exited };
		} else if (name === 'child_exited') {
			next = { ...current, exited: true };
		}
		if (next !== undefined) {
			this.live.set(blockId, next);
			this.agentPanes?.noteProgramStatus(blockId, next.state !== undefined ? { state: next.state, ...(next.waitKind !== undefined ? { waitKind: next.waitKind } : {}) } : undefined);
			this.scheduleListPush();
		}
	}

	private scheduleSessionRefresh(sessionId: string): void {
		if (this.refreshTimers.has(sessionId)) {
			return;
		}
		this.refreshTimers.set(sessionId, setTimeout(async () => {
			this.refreshTimers.delete(sessionId);
			const control = this.control;
			if (control !== undefined) {
				await this.loadSession(control, sessionId);
				this.scheduleListPush();
			}
		}, SESSION_REFRESH_DELAY_MS));
	}

	private async reloadOrder(control: ParadisRexControl): Promise<void> {
		try {
			const list = await control.call<{ sessions?: { session_id?: unknown }[] }>('session.list', {});
			const order = (list.sessions ?? []).map(session => session.session_id).filter((id): id is string => typeof id === 'string' && this.sessions.has(id));
			if (order.length === this.sessions.size) {
				this.sessionOrder = order;
				this.scheduleListPush();
			}
		} catch {
			// 次の出来事で直る
		}
	}

	// ---- 設定 ----

	private onSettingsChanged(): void {
		// 合わせるのをやめた端末は、配信を止める前に元の寸法へ戻して手放す（接続を捨てた後では戻せない）
		const releasing = this.releaseRevokedFits();
		if (!this.enabled) {
			for (const stream of [...this.panes.values()]) {
				stream.end('revoked');
			}
			this.panes.clear();
			// 配信を止めたペインの手放し（onEnded）も含め、全部の鎖が空になってから接続を捨てる
			void Promise.allSettled([releasing, ...[...this.fits.values()].map(fit => fit.settled())]).finally(() => {
				if (!this.enabled) {
					this.dropFits();
					this.dropControl();
				}
			});
			clearTimeout(this.reconnectTimer);
			this.setStatus({ state: 'off' });
		} else {
			if (this.status.state === 'off') {
				this.setStatus({ state: 'unknown' });
			}
			for (const stream of this.panes.values()) {
				for (const mobileId of [...this.watchers, ...this.subscribersOf(stream)]) {
					const access = this.accessFor(mobileId);
					stream.updateAccess(mobileId, access.status === 'ok' ? access.access : undefined);
				}
			}
			for (const [pane, stream] of [...this.panes]) {
				this.releaseIfUnused(pane, stream);
			}
			if (this.allowedWatcherCount() > 0) {
				void this.ensureControl();
			}
		}
		this.scheduleListPush();
	}

	/** 設定・許可が変わって合わせられなくなった端末の分を手放す。全部終わったら解決する。 */
	private releaseRevokedFits(): Promise<unknown> {
		const settings = this.host.readSettings();
		const tasks: Promise<void>[] = [];
		for (const fit of [...this.fits.values()]) {
			for (const mobileId of fit.mobiles()) {
				const access = this.accessFor(mobileId);
				const allowed = paradisRexFitAllowed(settings.enabled, settings.fit, access.status === 'ok' ? access.access : undefined);
				if (allowed !== true) {
					tasks.push(fit.revoke(mobileId, allowed));
				}
			}
		}
		return Promise.allSettled(tasks);
	}

	private subscribersOf(stream: ParadisRexPaneStream): string[] {
		return stream.subscriberIds();
	}
}

const REX_SETTING_UNSUPPORTED_MESSAGE = 'Rex のペインでは、モデルや effort の変更はターミナルの表示か Mac の Rex で行ってください';
const REX_CLAUDE_RESUME_PROMPT_CODE = 'resume-prompt';
const REX_READ_ONLY_MESSAGE = 'この端末は Rex のペインを見るだけに設定されています';

function agentsSignature(agents: ReadonlyMap<string, IParadisRexPaneAgent> | undefined): string {
	return agents === undefined ? '' : JSON.stringify([...agents]);
}
