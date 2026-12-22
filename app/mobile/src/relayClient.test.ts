// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Channels, generateIdentity, respondHandshake, type Frame, type Identity, FrameMux } from '@para/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { configureMobileDiagnosticReporter, configureMobileTimingRecorder } from './mobileDiagnostics.js';
import { RelayClient, type PairedCredentials, type SocketLike } from './relayClient.js';

/**
 * テスト用の双方向fakeソケット。RelayClientが生成する側(client)と、
 * テストが「リレー越しのPC」を演じる側(peer)をメモリ上で繋ぐ。
 */
class FakeSocketPair {
	readonly client: SocketLike;
	private clientHandlers: Partial<SocketLike> = {};
	private peerOnMessage: ((data: string | ArrayBuffer) => void) | null = null;

	constructor() {
		const self = this;
		this.client = {
			binaryType: 'blob',
			send(data) {
				const bytes = typeof data === 'string' ? data : toArrayBuffer(data);
				queueMicrotask(() => self.peerOnMessage?.(bytes));
			},
			close() { queueMicrotask(() => self.clientHandlers.onclose?.()); },
			get onopen() { return self.clientHandlers.onopen ?? null; },
			set onopen(h) { self.clientHandlers.onopen = h ?? undefined; },
			get onclose() { return self.clientHandlers.onclose ?? null; },
			set onclose(h) { self.clientHandlers.onclose = h ?? undefined; },
			get onerror() { return self.clientHandlers.onerror ?? null; },
			set onerror(h) { self.clientHandlers.onerror = h ?? undefined; },
			get onmessage() { return self.clientHandlers.onmessage ?? null; },
			set onmessage(h) { self.clientHandlers.onmessage = h ?? undefined; },
		} as SocketLike;
	}

	/** RelayClientのonopenを発火（接続確立をシミュレート）。 */
	fireOpen(): void { this.clientHandlers.onopen?.(); }

	/** peer(PC)側の受信ハンドラを登録。 */
	onPeerMessage(handler: (data: string | ArrayBuffer) => void): void { this.peerOnMessage = handler; }

	/** peer(PC)→client へ送る。 */
	sendToClient(data: string | Uint8Array): void {
		const payload = typeof data === 'string' ? data : toArrayBuffer(data);
		queueMicrotask(() => this.clientHandlers.onmessage?.({ data: payload }));
	}

	fireClose(): void { this.clientHandlers.onclose?.(); }

	fireError(error: unknown): void { this.clientHandlers.onerror?.(error); }
}

function toArrayBuffer(data: string | ArrayBufferView | ArrayBuffer): ArrayBuffer {
	if (data instanceof ArrayBuffer) { return data; }
	const view = data as ArrayBufferView;
	return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
}

function flush(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

function credsFor(pcPublicKey: Uint8Array): PairedCredentials {
	return {
		relayUrl: 'wss://relay.test',
		deviceId: 'dev1',
		mobileId: 'AAAAAAAAAAAAAAAAAAAAAA',
		mobileToken: 'tok',
		pcPublicKey,
	};
}

/** PC(レスポンダ)を演じ、ハンドシェイクを完了してSecureChannelを返す。 */
function drivePcSide(pair: FakeSocketPair, pcStatic: Identity, mobileStaticPub: Uint8Array): Promise<FrameMux> {
	return new Promise((resolve, reject) => {
		let responder: ReturnType<typeof respondHandshake> | null = null;
		let mux: FrameMux | null = null;
		pair.onPeerMessage(data => {
			try {
				if (typeof data === 'string') { return; }
				const bytes = new Uint8Array(data);
				if (!responder) {
					responder = respondHandshake(pcStatic, mobileStaticPub, bytes);
					pair.sendToClient(new Uint8Array(responder.response));
				} else if (!mux) {
					// 次に来るのは confirm
					responder.verifyConfirm(bytes);
					mux = new FrameMux(responder.channel, { sendSealed: s => pair.sendToClient(new Uint8Array(s)) });
					resolve(mux);
				} else {
					mux.receive(bytes);
				}
			} catch (e) { reject(e); }
		});
	});
}

describe('RelayClient', () => {
	it('establishes E2E channel and exchanges frames both ways', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakeSocketPair();

		const states: string[] = [];
		const received: Frame[] = [];
		const client = new RelayClient(mobile, credsFor(pc.publicKey), () => pair.client, {
			onStateChange: s => states.push(s),
			onFrame: f => received.push(f),
		});

		const pcMuxPromise = drivePcSide(pair, pc, mobile.publicKey);
		client.connect();
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();

		expect(client.connectionState).toBe('online');
		expect(states).toContain('handshaking');
		expect(states).toContain('online');

		// PC→モバイル: stateフレーム
		pcMux.send(Channels.State, new TextEncoder().encode('{"workspaces":[]}'));
		await flush();
		expect(received.length).toBe(1);
		expect(received[0]!.ch).toBe('state');
		expect(new TextDecoder().decode(received[0]!.payload)).toBe('{"workspaces":[]}');

		// モバイル→PC: termフレーム（PC側muxで受ける）
		const pcGot: Frame[] = [];
		pcMux.on(Channels.Terminal, f => pcGot.push(f));
		client.send(Channels.Terminal, new TextEncoder().encode('ls\n'), 'para-code');
		await flush();
		expect(pcGot.length).toBe(1);
		expect(pcGot[0]!.ws).toBe('para-code');
		expect(new TextDecoder().decode(pcGot[0]!.payload)).toBe('ls\n');
	});

	it('reflects PC presence control messages', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakeSocketPair();
		const presence: boolean[] = [];
		const client = new RelayClient(mobile, credsFor(pc.publicKey), () => pair.client, {
			onPcPresence: online => presence.push(online),
		});
		void drivePcSide(pair, pc, mobile.publicKey);
		client.connect();
		pair.fireOpen();
		await flush();

		pair.sendToClient(JSON.stringify({ type: 'presence', peer: 'pc', online: false }));
		await flush();
		expect(presence).toEqual([false]);
	});

	it('schedules reconnect on unexpected close and stops on user close', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		let created = 0;
		const pairs: FakeSocketPair[] = [];
		let scheduled: (() => void) | null = null;
		const timers = {
			setTimeout: (h: () => void) => { scheduled = h; return 1; },
			clearTimeout: () => { scheduled = null; },
		};
		const factory = () => { created++; const p = new FakeSocketPair(); pairs.push(p); return p.client; };
		const client = new RelayClient(mobile, credsFor(pc.publicKey), factory, {}, timers);

		client.connect();
		expect(created).toBe(1);
		pairs[0]!.fireClose();
		await flush();
		// 再接続がスケジュールされている
		expect(scheduled).not.toBeNull();
		scheduled!();
		expect(created).toBe(2);

		// ユーザーが閉じたら再接続しない
		client.close();
		pairs[1]!.fireClose();
		await flush();
		expect(created).toBe(2);
	});

	it('re-handshakes with a fresh socket when the PC comes back online', async () => {
		// PC再起動時、モバイル側ソケットはリレーDOに保持されたまま生き続ける。旧セッション鍵の
		// まま送受信を続けると新PCは最初のsealed frameをhelloと誤解して受信不能になるため、
		// presenceのoffline→online遷移で必ずソケットを張り直して新しいhandshakeを行う。
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pairs: FakeSocketPair[] = [];
		let scheduled: (() => void) | null = null;
		const timers = {
			setTimeout: (h: () => void) => { scheduled = h; return 1; },
			clearTimeout: () => { scheduled = null; },
		};
		const client = new RelayClient(mobile, credsFor(pc.publicKey), () => {
			const pair = new FakeSocketPair();
			pairs.push(pair);
			return pair.client;
		}, {}, timers);

		client.connect();
		const firstPcMuxPromise = drivePcSide(pairs[0]!, pc, mobile.publicKey);
		pairs[0]!.fireOpen();
		await firstPcMuxPromise;
		await flush();
		expect(client.connectionState).toBe('online');

		// PC再起動: presence offline → online
		pairs[0]!.sendToClient(JSON.stringify({ type: 'presence', peer: 'pc', online: false }));
		await flush();
		pairs[0]!.sendToClient(JSON.stringify({ type: 'presence', peer: 'pc', online: true }));
		await flush();
		// 旧ソケットが閉じられ、再接続がスケジュールされる
		expect(scheduled).not.toBeNull();
		scheduled!();
		expect(pairs).toHaveLength(2);
		const secondPcMuxPromise = drivePcSide(pairs[1]!, pc, mobile.publicKey);
		pairs[1]!.fireOpen();
		await secondPcMuxPromise;
		await flush();
		expect(client.connectionState).toBe('online');

		// online→online（変化なし）では張り直さない
		pairs[1]!.sendToClient(JSON.stringify({ type: 'presence', peer: 'pc', online: true }));
		await flush();
		expect(pairs).toHaveLength(2);
	});

	it('suspends the foreground socket and reconnects with a fresh socket on resume', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pairs: FakeSocketPair[] = [];
		const received: Frame[] = [];
		const client = new RelayClient(mobile, credsFor(pc.publicKey), () => {
			const pair = new FakeSocketPair();
			pairs.push(pair);
			return pair.client;
		}, { onFrame: frame => received.push(frame) });

		client.connect();
		const firstPcMuxPromise = drivePcSide(pairs[0]!, pc, mobile.publicKey);
		pairs[0]!.fireOpen();
		const firstPcMux = await firstPcMuxPromise;
		await flush();
		client.suspend();
		expect(client.connectionState).toBe('offline');

		firstPcMux.send(Channels.State, new TextEncoder().encode('{"stale":true}'));
		await flush();
		expect(received).toEqual([]);

		client.resume();
		expect(pairs).toHaveLength(2);
		const secondPcMuxPromise = drivePcSide(pairs[1]!, pc, mobile.publicKey);
		pairs[1]!.fireOpen();
		await secondPcMuxPromise;
		await flush();
		expect(client.connectionState).toBe('online');
	});
});

/**
 * 登録順に1件ずつ発火できるタイマー。接続タイムアウトと再接続バックオフが交互に積まれるため、
 * 既存テストの「最後の1件だけ覚える」fakeでは接続の試行を回せない。
 */
class StepTimers {
	private readonly handlers = new Map<number, () => void>();
	private nextId = 1;

	setTimeout(handler: () => void): unknown {
		const id = this.nextId++;
		this.handlers.set(id, handler);
		return id;
	}

	clearTimeout(handle: unknown): void {
		this.handlers.delete(handle as number);
	}

	get pending(): number {
		return this.handlers.size;
	}

	/** 登録済みのうち最も古い1件を発火し、その結果のマイクロタスクまで流す。 */
	async runNext(): Promise<void> {
		const entry = [...this.handlers.entries()][0];
		if (entry === undefined) {
			throw new Error('no timer scheduled');
		}
		this.handlers.delete(entry[0]);
		entry[1]();
		await flush();
	}
}

describe('RelayClient diagnostics', () => {
	afterEach(() => {
		configureMobileDiagnosticReporter(() => undefined);
		configureMobileTimingRecorder(() => undefined);
	});

	/** 接続タイムアウト→自分でclose→再接続、を1周ぶん進める。 */
	async function runFailedAttempt(timers: StepTimers): Promise<void> {
		await timers.runNext(); // 接続タイムアウト
		await timers.runNext(); // 再接続バックオフ
	}

	function startClient(timers: StepTimers, pairs: FakeSocketPair[], now?: () => number): RelayClient {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		return new RelayClient(mobile, credsFor(pc.publicKey), () => {
			const pair = new FakeSocketPair();
			pairs.push(pair);
			return pair.client;
		}, {}, timers, undefined, now);
	}

	it('reports a stuck connection once, not once per timeout and once per close', async () => {
		// 実地(Sentry PARA-CODE-MOBILE-4/5)では1回の接続失敗が connect-timeout と
		// unexpected-close-0 の2件になっていた。タイムアウト検知で自分が閉じたcloseは数えない。
		const operations: string[] = [];
		configureMobileDiagnosticReporter((_feature, operation) => { operations.push(operation); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs);

		client.connect();
		// 3回目までは一過性の失敗と区別できないので黙り、4回目で初めて報告する。
		await runFailedAttempt(timers);
		await runFailedAttempt(timers);
		await runFailedAttempt(timers);
		expect(operations).toEqual([]);

		await timers.runNext();
		expect(operations).toEqual(['connect-timeout']);
		client.close();
	});

	it('stays silent while the relay says the PC is offline', async () => {
		// PCがスリープしていればハンドシェイクの相手が居ないので、接続タイムアウトは必ず起きる。
		// 何度繰り返しても障害ではないため報告しない。
		const operations: string[] = [];
		configureMobileDiagnosticReporter((_feature, operation) => { operations.push(operation); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs);

		client.connect();
		for (let attempt = 0; attempt < 6; attempt++) {
			pairs[attempt]!.sendToClient(JSON.stringify({ type: 'presence', peer: 'pc', online: false }));
			await flush();
			await runFailedAttempt(timers);
		}

		expect(operations).toEqual([]);
		client.close();
	});

	it('still reports a socket that dies on its own', async () => {
		// 二重計上を止めたせいで本物の切断まで黙ってしまわないことを確かめる。
		const operations: string[] = [];
		configureMobileDiagnosticReporter((_feature, operation) => { operations.push(operation); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs);

		client.connect();
		pairs[0]!.fireClose();
		await flush();

		expect(operations).toEqual(['unexpected-close-0']);
		client.close();
	});

	it('reports a socket error as an Error with a fixed message instead of the WebSocket Event', async () => {
		// RN の onerror は Event を渡す。そのまま送ると Sentry では中身の無い報告になっていた（PARA-CODE-MOBILE-6）。
		const reports: { operation: string; isError: boolean; message: unknown; extra: unknown }[] = [];
		configureMobileDiagnosticReporter((_feature, operation, error, extra) => {
			reports.push({ operation, isError: error instanceof Error, message: (error as { message?: unknown }).message, extra });
		});
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs, () => 1_000);

		client.connect();
		pairs[0]!.fireError({ type: 'error', message: 'wss://relay.test/device/x?token=secret' });
		await flush();

		expect(reports).toEqual([{
			operation: 'socket-error',
			isError: true,
			message: 'Relay socket error',
			extra: { phase: 'connecting', reconnect_count: 0, transport: 'websocket', safe_outage_ms: 0, safe_outage_timeouts: 0, safe_outage_failures: 1 },
		}]);
		client.close();
	});

	it('reports a long outage once, however many times it reconnects', async () => {
		// PARA-CODE-MOBILE-4: PC が長く応答しないと、つなぎ直しのたびに connect-timeout が出ていた。
		const reports: { operation: string; extra: unknown }[] = [];
		configureMobileDiagnosticReporter((_feature, operation, _error, extra) => { reports.push({ operation, extra }); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs);

		client.connect();
		for (let attempt = 0; attempt < 12; attempt++) {
			await runFailedAttempt(timers);
		}
		// 同じ期間の 2 回目の socket-error・close は送らない（close は新しいソケットで確かめる）
		pairs[pairs.length - 1]!.fireError({ type: 'error' });
		pairs[pairs.length - 1]!.fireError({ type: 'error' });
		await flush();
		await runFailedAttempt(timers);
		const socketsBeforeCloses = pairs.length;
		pairs[pairs.length - 1]!.fireClose();
		await flush();
		await timers.runNext(); // 再接続バックオフ
		pairs[pairs.length - 1]!.fireClose();
		await flush();
		expect(pairs.length).toBe(socketsBeforeCloses + 1);

		expect(reports.map(report => ({ operation: report.operation, timeouts: (report.extra as { safe_outage_timeouts?: unknown }).safe_outage_timeouts }))).toEqual([
			{ operation: 'connect-timeout', timeouts: 4 },
			{ operation: 'socket-error', timeouts: 12 },
			{ operation: 'unexpected-close-0', timeouts: 13 },
		]);
		client.close();
	});

	it('does not count the time in the background, and reports again once in the next foreground', async () => {
		const operations: string[] = [];
		const timings: unknown[] = [];
		configureMobileDiagnosticReporter((_feature, operation) => { operations.push(operation); });
		configureMobileTimingRecorder((_feature, _operation, _startedAt, _endedAt, attributes) => { timings.push(attributes); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const client = startClient(timers, pairs);

		client.connect();
		for (let attempt = 0; attempt < 5; attempt++) {
			await runFailedAttempt(timers);
		}
		client.suspend();
		client.resume();
		for (let attempt = 0; attempt < 5; attempt++) {
			await runFailedAttempt(timers);
		}

		expect({ operations, timings }).toEqual({
			operations: ['connect-timeout', 'connect-timeout'],
			timings: [{ safe_outage_timeouts: 5, safe_outage_failures: 2, safe_outage_reported: 1, safe_outage_end: 'suspended' }],
		});
		client.close();
	});

	it('starts a new outage after the channel is established, and records the finished one as a timing', async () => {
		const operations: string[] = [];
		const timings: { operation: string; attributes: unknown }[] = [];
		configureMobileDiagnosticReporter((_feature, operation) => { operations.push(operation); });
		configureMobileTimingRecorder((_feature, operation, _startedAt, _endedAt, attributes) => { timings.push({ operation, attributes }); });
		const timers = new StepTimers();
		const pairs: FakeSocketPair[] = [];
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const client = new RelayClient(mobile, credsFor(pc.publicKey), () => {
			const pair = new FakeSocketPair();
			pairs.push(pair);
			return pair.client;
		}, {}, timers);

		client.connect();
		for (let attempt = 0; attempt < 5; attempt++) {
			await runFailedAttempt(timers);
		}
		const pcMux = drivePcSide(pairs[pairs.length - 1]!, pc, mobile.publicKey);
		pairs[pairs.length - 1]!.fireOpen();
		await pcMux;
		await flush();
		expect(client.connectionState).toBe('online');

		pairs[pairs.length - 1]!.fireClose();
		await flush();

		expect({ operations, timings }).toEqual({
			operations: ['connect-timeout', 'unexpected-close-0'],
			timings: [{ operation: 'outage', attributes: { safe_outage_timeouts: 5, safe_outage_failures: 2, safe_outage_reported: 1, safe_outage_end: 'online' } }],
		});
		client.close();
	});
});
