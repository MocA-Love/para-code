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
 */

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { type IParadisRexListedBlock, type IParadisRexPaneLive, type IParadisRexServerStatus, type IParadisRexView, PARADIS_REX_TERMINAL_CREATOR, paradisRexFitAllowed, paradisRexAccessFor, paradisRexSessionFromView, paradisRexWithDeviceAccess, paradisRexStatusFromRecord } from '../common/paradisRexModel.js';
import { type IParadisRexHost, type IParadisRexSession, type ParadisRexAccess, type ParadisRexClientMessage, type ParadisRexClosedReason, type ParadisRexServerMessage, type ParadisRexStatus, PARADIS_REX_LOCAL_HOST_ID, paradisParseRexPaneKey } from '../common/paradisRexProtocol.js';
import { ParadisRexCallError, ParadisRexConnectError, ParadisRexControl, paradisRexSocketPath, PARADIS_REX_MIN_VERSION_LABEL } from './paradisRexConnection.js';
import { ParadisRexPaneFit } from './paradisRexPaneFit.js';
import { ParadisRexPaneStream } from './paradisRexPaneStream.js';

export type { IParadisRexServerStatus } from '../common/paradisRexModel.js';

const IDLE_DISCONNECT_MS = 60_000;
const RECONNECT_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];
const LIST_PUSH_DELAY_MS = 200;
const SESSION_REFRESH_DELAY_MS = 150;

export interface IParadisRexBridgeHost {
	/** モバイルへ term チャネルで送る。 */
	send(mobileId: string, payload: Uint8Array): void;
	/** 設定の今の値。 */
	readSettings(): { readonly enabled: unknown; readonly devices: unknown; readonly fit?: unknown };
	readonly onDidChangeSettings: Event<void>;
	/** Rex に名乗る版。 */
	readonly clientVersion: string;
	warn(message: string, error?: unknown): void;
	/**
	 * その端末が今ペアリングされているか。外された端末は、設定に許可が残っていても見せない。
	 * 渡さなければ設定だけで決める（試験用）。
	 */
	isPaired?(mobileId: string): boolean;
	/** 端末ごとの許可の設定を書き換える（ペアリングを外した端末の許可を消すのに使う）。 */
	writeDevices?(devices: Record<string, ParadisRexAccess>): Promise<void>;
	/** 試験用: ソケットの場所。 */
	readonly socketPath?: string;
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

	private readonly _onDidChangeStatus = this._register(new Emitter<IParadisRexServerStatus>());
	readonly onDidChangeStatus: Event<IParadisRexServerStatus> = this._onDidChangeStatus.event;

	constructor(private readonly host: IParadisRexBridgeHost) {
		super();
		this._register(host.onDidChangeSettings(() => this.onSettingsChanged()));
		this._register(toDisposable(() => {
			clearTimeout(this.listTimer);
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
				this.openRequests.set(`${mobileId}\n${message.pane}`, message.epoch);
				void this.open(mobileId, message.pane, message.epoch);
				return;
			case 'rex-ack':
				this.panes.get(message.pane)?.ack(mobileId, message.epoch, message.seq);
				return;
			case 'rex-close':
				this.openRequests.delete(`${mobileId}\n${message.pane}`);
				this.closeFor(mobileId, message.pane);
				return;
			case 'rex-fit':
				this.fitFor(mobileId, message.pane, message.epoch, message.cols, message.rows, message.takeover === true);
				return;
			case 'rex-unfit':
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
				stream.input(mobileId, message);
				return;
			}
		}
	}

	/** モバイルのセッションが終わった（切れた・ペアリングを外した）。 */
	dropMobile(mobileId: string): void {
		this.watchers.delete(mobileId);
		for (const fit of [...this.fits.values()]) {
			fit.forget(mobileId);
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
		for (const fit of [...this.fits.values()]) {
			fit.forget(mobileId, true);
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
		let fit = this.fits.get(pane);
		if (fit === undefined) {
			const key = paradisParseRexPaneKey(pane);
			if (key === undefined) {
				reply('failed');
				return;
			}
			const created: ParadisRexPaneFit = new ParadisRexPaneFit({
				control, sessionId: stream.sessionId, blockId: key.blockId, pane,
				send: (target, message) => this.sendTo(target, message),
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
		fit.fit(mobileId, epoch, { cols, rows }, takeover);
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
		if (!this.attached.has(sessionId) || [...this.panes.values()].some(stream => stream.sessionId === sessionId) || [...this.fits.values()].some(fit => fit.sessionId === sessionId)) {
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
		for (const sessionId of this.sessionOrder) {
			const entry = this.sessions.get(sessionId);
			if (entry !== undefined) {
				sessions.push(paradisRexSessionFromView(PARADIS_REX_LOCAL_HOST_ID, sessionId, entry.label, entry.view, entry.listed, this.live));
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
			const [title, status] = await Promise.all([
				control.call<{ title?: unknown }>('com.superlogical.terminal.title', target).catch(() => undefined),
				control.call<{ records?: { id?: unknown }[] }>('com.superlogical.terminal.program_status', target).catch(() => undefined),
			]);
			// 読む間に出来事で埋まっていたら、そちらを残す
			if (this.live.has(blockId)) {
				return;
			}
			const root = status?.records?.find(record => record.id === undefined || record.id === null);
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
