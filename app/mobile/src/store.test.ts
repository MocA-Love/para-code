// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { BROWSER_JPEG_BINARY_ENCODING, FS_BINARY_RESPONSE_ENCODING, FS_BINARY_UPLOAD_ENCODING, JSON_GZIP_RESPONSE_ENCODING, TERMINAL_BINARY_DATA_ENCODING, decodeBinaryFsUpload, encodeBinaryTerminalData, generateIdentity, respondHandshake, FrameMux, Channels, encodeNotify, encodeNotifyDismissed, decodeNotifyControl, type Identity } from '@para/protocol';
import { describe, expect, it, vi } from 'vitest';
import { loadOrCreateIdentity, mergeWorkspaceState, MobileController, MobileWarmLeaseControllerRegistry, MobileWarmLeaseLifecycle, reserveOperationRun, revokeSelfOnRelay, toAgentMessageSendResult, type FsReadResult, type KeyStore, type TerminalOperationOutboxStore, type WorkspaceState } from './store.js';
import type { PairedCredentials, SocketLike } from './relayClient.js';
import { paradisEncodeVoiceStreamChunk } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileVoiceStream.js';
import type { VoiceDelivery } from './voiceLifecycle.js';

class MemoryKeyStore implements KeyStore {
	private readonly map = new Map<string, string>();
	async getItem(k: string) { return this.map.get(k) ?? null; }
	async setItem(k: string, v: string) { this.map.set(k, v); }
	async deleteItem(k: string) { this.map.delete(k); }
}

class MemoryOperationOutboxStore implements TerminalOperationOutboxStore {
	value: string | null = null;
	async loadCandidates() { return this.value === null ? [] : [this.value]; }
	async save(encrypted: string) { this.value = encrypted; }
	async clear() { this.value = null; }
}

class FailingOperationOutboxStore implements TerminalOperationOutboxStore {
	fail = true;
	value: string | null = null;
	async loadCandidates() { return []; }
	async save(encrypted: string): Promise<void> {
		if (this.fail) { throw new Error('disk full'); }
		this.value = encrypted;
	}
	async clear() { this.value = null; }
}

class DeferredOperationOutboxStore implements TerminalOperationOutboxStore {
	private releaseSave: (() => void) | undefined;
	async loadCandidates() { return []; }
	save(_encrypted: string): Promise<void> {
		return new Promise(resolve => { this.releaseSave = resolve; });
	}
	release(): void { this.releaseSave?.(); }
	async clear() { }
}

describe('key persistence', () => {
	it('reserves a monotonically increasing operation run across app starts', async () => {
		const ks = new MemoryKeyStore();
		expect(await reserveOperationRun(ks)).toBe(1);
		expect(await reserveOperationRun(ks)).toBe(2);
	});
	it('generates identity once and reloads the same', async () => {
		const ks = new MemoryKeyStore();
		const a = await loadOrCreateIdentity(ks);
		expect(a.created).toBe(true);
		const b = await loadOrCreateIdentity(ks);
		expect(b.created).toBe(false);
		expect(Array.from(b.identity.publicKey)).toEqual(Array.from(a.identity.publicKey));
		expect(Array.from(b.identity.secretKey)).toEqual(Array.from(a.identity.secretKey));
	});
});

describe('revokeSelfOnRelay', () => {
	const creds: PairedCredentials = {
		relayUrl: 'wss://relay.example/', deviceId: 'dev1', mobileId: 'mob1', mobileToken: 'tok1',
		pcPublicKey: generateIdentity().publicKey,
	};

	it('POSTs to the self-revoke endpoint with bearer auth (ws -> http)', async () => {
		let captured: { url: string; init: RequestInit } | undefined;
		const fakeFetch = (async (url: unknown, init?: RequestInit) => {
			captured = { url: String(url), init: init! };
			return { ok: true } as Response;
		}) as typeof fetch;
		expect(await revokeSelfOnRelay(creds, fakeFetch)).toBe(true);
		expect(captured!.url).toBe('https://relay.example/device/dev1/mobile/self-revoke');
		expect((captured!.init.headers as Record<string, string>).authorization).toBe('Bearer tok1');
		expect(JSON.parse(captured!.init.body as string)).toEqual({ mobileId: 'mob1' });
	});

	it('returns false on network failure without throwing', async () => {
		const fakeFetch = (async () => { throw new Error('offline'); }) as typeof fetch;
		expect(await revokeSelfOnRelay(creds, fakeFetch)).toBe(false);
	});

	it('aborts after the timeout instead of hanging', async () => {
		// 応答が永遠に返らないfetch: AbortSignalのabortでのみrejectする（ハーフオープン接続相当）。
		const fakeFetch = ((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
		})) as typeof fetch;
		expect(await revokeSelfOnRelay(creds, fakeFetch, 50)).toBe(false);
	});
});

// --- MobileController: 接続と state/term 反映（fakeソケット + PCレスポンダで） ---

class FakePair {
	readonly client: SocketLike;
	readonly transportEvents: string[] = [];
	clientSendFailures = 0;
	private h: Partial<SocketLike> = {};
	private peer: ((d: string | ArrayBuffer) => void) | null = null;
	constructor() {
		const self = this;
		this.client = {
			binaryType: 'arraybuffer',
			send(d) {
				if (self.clientSendFailures > 0) {
					self.clientSendFailures--;
					self.transportEvents.push('send:throw');
					throw new Error('socket send failed');
				}
				self.transportEvents.push('send');
				const b = typeof d === 'string' ? d : ab(d);
				queueMicrotask(() => self.peer?.(b));
			},
			close() { self.transportEvents.push('close'); queueMicrotask(() => self.h.onclose?.()); },
			get onopen() { return self.h.onopen ?? null; }, set onopen(v) { self.h.onopen = v ?? undefined; },
			get onclose() { return self.h.onclose ?? null; }, set onclose(v) { self.h.onclose = v ?? undefined; },
			get onerror() { return self.h.onerror ?? null; }, set onerror(v) { self.h.onerror = v ?? undefined; },
			get onmessage() { return self.h.onmessage ?? null; }, set onmessage(v) { self.h.onmessage = v ?? undefined; },
		} as SocketLike;
	}
	fireOpen() { this.h.onopen?.(); }
	onPeer(f: (d: string | ArrayBuffer) => void) { this.peer = f; }
	toClient(d: string | Uint8Array) { const p = typeof d === 'string' ? d : ab(d); queueMicrotask(() => this.h.onmessage?.({ data: p })); }
}
function ab(d: string | ArrayBufferView | ArrayBuffer): ArrayBuffer {
	if (d instanceof ArrayBuffer) { return d; }
	const v = d as ArrayBufferView;
	return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
}
const flush = () => new Promise<void>(r => setTimeout(r, 0));

/** そのターミナルの今の画面（同期ストリームの記録の再生。snapshot で置き換え、data を足す）。記録が無ければ undefined。 */
function screenOf(controller: { subscribeTerminal(terminalKey: string, listener: (ev: import('./store.js').TermStreamEvent) => void): () => void }, terminalKey: string): string | undefined {
	let screen: string | undefined;
	const stop = controller.subscribeTerminal(terminalKey, ev => {
		if (ev.kind === 'snapshot') {
			screen = ev.data;
		} else if (ev.kind === 'data') {
			screen = (screen ?? '') + ev.data;
		}
	});
	stop();
	return screen;
}

async function gzipJsonResponse(value: object): Promise<Uint8Array> {
	const json = new TextEncoder().encode(JSON.stringify(value));
	const readable = new Blob([json.slice()]).stream().pipeThrough(new CompressionStream('gzip'));
	const compressed = new Uint8Array(await new Response(readable).arrayBuffer());
	const payload = new Uint8Array(12 + compressed.length);
	payload.set([0x50, 0x43, 0x4a, 0x01, 1, 0, 0, 0], 0);
	new DataView(payload.buffer).setUint32(8, json.length, false);
	payload.set(compressed, 12);
	return payload;
}

function drivePc(pair: FakePair, pc: Identity, mobilePub: Uint8Array, onMux?: (mux: FrameMux) => void): Promise<FrameMux> {
	return new Promise((resolve, reject) => {
		let responder: ReturnType<typeof respondHandshake> | null = null;
		let mux: FrameMux | null = null;
		pair.onPeer(d => {
			try {
				if (typeof d === 'string') { return; }
				const bytes = new Uint8Array(d);
				if (!responder) { responder = respondHandshake(pc, mobilePub, bytes); pair.toClient(new Uint8Array(responder.response)); }
				else if (!mux) { responder.verifyConfirm(bytes); mux = new FrameMux(responder.channel, { sendSealed: s => pair.toClient(new Uint8Array(s)) }); onMux?.(mux); resolve(mux); }
				else { mux.receive(bytes); }
			} catch (e) { reject(e); }
		});
	});
}

function desktopState(terminals: { id: number; title: string; agentToken?: string; agent?: boolean }[], revision = 1) {
	return {
		protocolVersion: 4 as const,
		desktopEpoch: 'desktop-test',
		revision,
		complete: true,
		renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }],
		activeWs: '1:w1',
		workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'para-code' }],
		terminals: terminals.map(terminal => ({ ...terminal, terminalKey: `terminal-${terminal.id}`, windowId: 1, rendererGeneration: 1, ws: '1:w1' })),
	};
}

async function readyWarmLeaseHarness() {
	const mobile = generateIdentity();
	const pc = generateIdentity();
	const pair = new FakePair();
	const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
	const controller = new MobileController(mobile, () => pair.client, () => { });
	const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
	controller.connect(creds);
	pair.fireOpen();
	const pcMux = await pcMuxPromise;
	await flush();
	pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
	await flush();
	return { controller, pair, pcMux };
}

describe('MobileController', () => {
	it('increments controller revision and hands the active lease to the replacement controller', () => {
		const events: string[] = [];
		const oldController = {
			createWarmLease: (resource: string) => { events.push(`old:acquire:${resource}`); return { dispose: () => events.push(`old:release:${resource}`) }; },
			releaseAllWarmLeases: () => { events.push('old:release-all'); throw new Error('old release failed'); },
		};
		const newController = {
			createWarmLease: (resource: string) => { events.push(`new:acquire:${resource}`); return { dispose: () => events.push(`new:release:${resource}`) }; },
			releaseAllWarmLeases: () => events.push('new:release-all'),
		};
		const registry = new MobileWarmLeaseControllerRegistry();
		const lifecycle = new MobileWarmLeaseLifecycle();
		expect(registry.replace(oldController)).toBe(1);
		lifecycle.update(true, () => registry.acquire('ccusage'), registry.revision);
		expect(() => registry.replace(newController)).not.toThrow();
		expect(registry.revision).toBe(2);
		lifecycle.update(true, () => registry.acquire('ccusage'), registry.revision);
		expect(events).toEqual([
			'old:acquire:ccusage', 'old:release-all', 'old:release:ccusage', 'new:acquire:ccusage',
		]);
		lifecycle.dispose();
		expect(events.at(-1)).toBe('new:release:ccusage');
	});

	it('sends exact warm lease acquire, 300 second heartbeat and unmount release payloads', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const messages: Record<string, unknown>[] = [];
		pcMux.on(Channels.Fs, frame => messages.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		vi.useFakeTimers();
		try {
			const lease = controller.createWarmLease('ccusage');
			await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(300_000);
			lease.dispose();
			await vi.advanceTimersByTimeAsync(0);
			expect(messages).toHaveLength(3);
			const leaseId = messages[0]?.leaseId;
			expect(messages).toEqual([
				{ t: 'usageWarmLease', leaseId, active: true, desktopEpoch: 'desktop-test', windowId: 1, rendererGeneration: 1 },
				{ t: 'usageWarmLease', leaseId, active: true, desktopEpoch: 'desktop-test', windowId: 1, rendererGeneration: 1 },
				{ t: 'usageWarmLease', leaseId, active: false, desktopEpoch: 'desktop-test', windowId: 1, rendererGeneration: 1 },
			]);
		} finally {
			vi.useRealTimers();
			controller.disconnect();
		}
	});

	it('keeps an initial warm lease registered when the synchronous send throws so its heartbeat retries', async () => {
		const { controller, pair } = await readyWarmLeaseHarness();
		vi.useFakeTimers();
		try {
			pair.transportEvents.length = 0;
			pair.clientSendFailures = 1;
			expect(() => controller.createWarmLease('ccusage')).not.toThrow();
			await vi.advanceTimersByTimeAsync(300_000);
			expect(pair.transportEvents).toEqual(['send:throw', 'send']);
		} finally {
			pair.clientSendFailures = 0;
			controller.disconnect();
			vi.useRealTimers();
		}
	});

	it('keeps heartbeat retries alive after a synchronous warm lease send throws', async () => {
		const { controller, pair } = await readyWarmLeaseHarness();
		vi.useFakeTimers();
		try {
			controller.createWarmLease('ccusage');
			await vi.advanceTimersByTimeAsync(0);
			pair.transportEvents.length = 0;
			pair.clientSendFailures = 1;
			await vi.advanceTimersByTimeAsync(300_000);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(pair.transportEvents).toEqual(['send:throw', 'send']);
		} finally {
			pair.clientSendFailures = 0;
			controller.disconnect();
			vi.useRealTimers();
		}
	});

	it('isolates the old-target release from the new-target acquire when retargeting throws', async () => {
		const { controller, pair, pcMux } = await readyWarmLeaseHarness();
		const lease = controller.createWarmLease('spaceDisk');
		await flush();
		pair.transportEvents.length = 0;
		pair.clientSendFailures = 1;
		const nextState = {
			...desktopState([], 2),
			renderers: [{ windowId: 2, rendererGeneration: 2, ready: true }],
			activeWs: '2:w2',
			workspaces: [{ id: '2:w2', sourceId: 'w2', windowId: 2, name: 'other' }],
		};
		try {
			pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(nextState)));
			await expect(flush()).resolves.toBeUndefined();
			expect(pair.transportEvents.slice(0, 2)).toEqual(['send:throw', 'send']);
		} finally {
			pair.clientSendFailures = 0;
			lease.dispose();
			controller.disconnect();
		}
	});

	it('routes a windowId-targeted request (rtk/ccusage/rate limit "接続先セグメント") without a workspace, and rejects an unready target', async () => {
		const { controller, pcMux } = await readyWarmLeaseHarness();
		// 「接続先セグメント」向け: window 2 をSSHリモート先として追加する（host自体はモバイル側では
		// 未使用の表示情報のため、ここではルーティングに関わる windowId/rendererGeneration だけを持たせる）。
		const withRemote = {
			...desktopState([], 2),
			renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }, { windowId: 2, rendererGeneration: 5, ready: true }],
		};
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(withRemote)));
		await flush();

		const requests: Array<{ id: string; t: string; windowId?: number; rendererGeneration?: number; ws?: string }> = [];
		pcMux.on(Channels.Fs, frame => {
			const request = JSON.parse(new TextDecoder().decode(frame.payload)) as typeof requests[number];
			requests.push(request);
			pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify({ id: request.id, t: 'rtk', data: { fetchedAt: 1, days: [], commands: [], history: [], totals: { savedTokens: 0, inputTokens: 0 }, failedReports: [] } })));
		});

		await expect(controller.rtkSavings(false, 2)).resolves.toMatchObject({ totals: { savedTokens: 0 } });
		expect(requests).toHaveLength(1);
		// ws を持たず windowId + rendererGeneration だけで対象を指定する（ワークスペースに紐付かないリクエスト）。
		expect(requests[0]?.windowId).toBe(2);
		expect(requests[0]?.rendererGeneration).toBe(5);
		expect(requests[0]?.ws).toBeUndefined();

		// 存在しないwindowIdは「この接続先のPC画面はいま応答していません」で reject する。
		await expect(controller.rtkSavings(false, 999)).rejects.toThrow('この接続先の PC 画面はいま応答していません');
	});

	it('detaches a directly disposed warm lease even when its release send throws', async () => {
		const { controller, pair } = await readyWarmLeaseHarness();
		vi.useFakeTimers();
		try {
			const lease = controller.createWarmLease('spaceDisk');
			await vi.advanceTimersByTimeAsync(0);
			pair.transportEvents.length = 0;
			pair.clientSendFailures = 1;
			expect(() => lease.dispose()).not.toThrow();
			expect(() => lease.dispose()).not.toThrow();
			await vi.advanceTimersByTimeAsync(600_000);
			expect(pair.transportEvents).toEqual(['send:throw']);
		} finally {
			pair.clientSendFailures = 0;
			controller.disconnect();
			vi.useRealTimers();
		}
	});

	for (const action of ['disconnect', 'suspendForBackground'] as const) {
		it(`releases every registered warm lease before ${action} tears down the transport`, async () => {
			const mobile = generateIdentity();
			const pc = generateIdentity();
			const pair = new FakePair();
			const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
			const controller = new MobileController(mobile, () => pair.client, () => { });
			const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
			controller.connect(creds);
			pair.fireOpen();
			const pcMux = await pcMuxPromise;
			await flush();
			const events: string[] = [];
			pcMux.on(Channels.Fs, frame => {
				const message = JSON.parse(new TextDecoder().decode(frame.payload)) as { active?: boolean };
				events.push(message.active ? 'acquire' : 'release');
			});
			pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
			await flush();
			controller.createWarmLease('spaceDisk');
			await flush();
			pair.transportEvents.length = 0;
			controller[action]();
			expect(pair.transportEvents.slice(0, 2)).toEqual(['send', 'close']);
			await flush();
			expect(events).toEqual(['acquire', 'release']);
			controller.disconnect();
		});
	}

	for (const teardown of [
		{ name: 'disconnect', run: (controller: MobileController) => controller.disconnect() },
		{ name: 'suspend', run: (controller: MobileController) => controller.suspendForBackground() },
		{ name: 'reset', run: (controller: MobileController) => controller.reset() },
		{ name: 'dispose', run: (controller: MobileController) => controller.dispose() },
	] as const) {
		it(`isolates a throwing owner release and continues ${teardown.name} transport teardown`, async () => {
			const mobile = generateIdentity();
			const pc = generateIdentity();
			const pair = new FakePair();
			const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
			const controller = new MobileController(mobile, () => pair.client, () => { });
			const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
			controller.connect(creds);
			pair.fireOpen();
			const pcMux = await pcMuxPromise;
			await flush();
			pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
			await flush();
			controller.createWarmLease('ccusage');
			controller.createWarmLease('spaceDisk');
			await flush();
			pair.transportEvents.length = 0;
			pair.clientSendFailures = 1;
			try {
				await expect(Promise.resolve().then(() => teardown.run(controller))).resolves.toBeUndefined();
				expect(pair.transportEvents.slice(0, 3)).toEqual(['send:throw', 'send', 'close']);
			} finally {
				pair.clientSendFailures = 0;
				controller.disconnect();
			}
		});
	}

	it('does not retain activeWs from a renderer that is no longer pending or present', () => {
		const previous: WorkspaceState = {
			protocolVersion: 4, desktopEpoch: 'desktop', revision: 1, complete: true,
			renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }], activeWs: '1:w1',
			workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'one' }], terminals: [],
		};
		const incoming: WorkspaceState = {
			protocolVersion: 4, desktopEpoch: 'desktop', revision: 2, complete: false,
			renderers: [{ windowId: 2, rendererGeneration: 2, ready: false }], activeWs: undefined,
			workspaces: [], terminals: [],
		};

		expect(mergeWorkspaceState(previous, incoming).activeWs).toBeUndefined();
	});

	it('keeps the last known workspace view while a restarted PC has no ready renderer yet', () => {
		// PC再起動 = desktopEpochが変わる。起動直後の部分state（window未claim）で旧表示を
		// 破壊すると、再起動のたびにホームからエージェント・ターミナルが全消えする。
		const previous: WorkspaceState = {
			protocolVersion: 4, desktopEpoch: 'old-desktop', revision: 9, complete: true,
			renderers: [{ windowId: 1, rendererGeneration: 3, ready: true }], activeWs: '1:w1',
			workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'one' }],
			terminals: [{ terminalKey: 'terminal-1', id: 1, windowId: 1, rendererGeneration: 3, title: 'agent', agent: true }],
		};
		const bootState: WorkspaceState = {
			protocolVersion: 4, desktopEpoch: 'new-desktop', revision: 1, complete: false,
			renderers: [], activeWs: undefined, workspaces: [], terminals: [],
		};
		// 表示データは旧epochのまま保持しつつ、能力bitだけは新PCの値を採用する。
		expect(mergeWorkspaceState(previous, bootState)).toStrictEqual({ ...previous, voiceClips: undefined });

		// 新epochのwindowがreadyになったら、そのwindowの内容は新stateへ置換し、未観測分は残す。
		const firstReady: WorkspaceState = {
			protocolVersion: 4, desktopEpoch: 'new-desktop', revision: 2, complete: false,
			renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }], activeWs: '1:w1',
			workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'one' }],
			terminals: [{ terminalKey: 'terminal-1', id: 1, windowId: 1, rendererGeneration: 1, title: 'agent', agent: true }],
		};
		const merged = mergeWorkspaceState(previous, firstReady);
		expect(merged.desktopEpoch).toBe('new-desktop');
		expect(merged.terminals.map(t => [t.terminalKey, t.rendererGeneration])).toEqual([['terminal-1', 1]]);

		// 全windowが揃ったcomplete:trueは従来どおり全置換（本当に閉じた端末はここで消える）。
		const complete: WorkspaceState = { ...firstReady, revision: 3, complete: true, terminals: [] };
		expect(mergeWorkspaceState(previous, complete).terminals).toEqual([]);
	});

	it('uses terminalKey when numeric terminal ids collide across windows', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();

		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		pcMux.send(Channels.State, encode({
			protocolVersion: 4,
			desktopEpoch: 'desktop-1',
			revision: 2,
			complete: true,
			renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }, { windowId: 2, rendererGeneration: 2, ready: true }],
			activeWs: '1:repo-a',
			workspaces: [
				{ id: '1:repo-a', sourceId: 'repo-a', windowId: 1, name: 'A' },
				{ id: '2:repo-b', sourceId: 'repo-b', windowId: 2, name: 'B' },
			],
			terminals: [
				{ terminalKey: 'terminal-a', id: 1, windowId: 1, rendererGeneration: 1, title: 'A', ws: '1:repo-a' },
				{ terminalKey: 'terminal-b', id: 1, windowId: 2, rendererGeneration: 2, title: 'B', ws: '2:repo-b' },
			],
		}));
		await flush();

		const received: Record<string, unknown>[] = [];
		pcMux.on(Channels.Terminal, frame => received.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		controller.subscribeTerminal('terminal-a', () => { });
		controller.subscribeTerminal('terminal-b', () => { });
		controller.attachTerminal('terminal-a');
		controller.attachTerminal('terminal-b');
		await flush();
		const attachA = received.find(message => message.t === 'attach' && message.terminalKey === 'terminal-a')!;
		const attachB = received.find(message => message.t === 'attach' && message.terminalKey === 'terminal-b')!;
		pcMux.send(Channels.Terminal, encode({ t: 'data', terminalKey: 'terminal-a', data: 'output-a', snapshot: true, epoch: attachA.epoch, seq: 1 }));
		pcMux.send(Channels.Terminal, encode({ t: 'data', terminalKey: 'terminal-b', data: 'output-b', snapshot: true, epoch: attachB.epoch, seq: 1 }));
		await flush();
			await controller.sendInput('terminal-b', 'pwd');
		await flush();

		expect(latest?.workspace?.terminals.map(terminal => terminal.terminalKey)).toEqual(['terminal-a', 'terminal-b']);
		expect(screenOf(controller, 'terminal-a')).toBe('output-a');
		expect(screenOf(controller, 'terminal-b')).toBe('output-b');
		expect(received.find(message => message.t === 'input')).toMatchObject({
			protocolVersion: 4,
			desktopEpoch: 'desktop-1',
			terminalKey: 'terminal-b',
			t: 'input',
			data: 'pwd',
		});

		pcMux.send(Channels.State, encode({
			protocolVersion: 4,
			desktopEpoch: 'desktop-1',
			revision: 1,
			complete: true,
			renderers: [],
			activeWs: undefined,
			workspaces: [],
			terminals: [],
		}));
		await flush();
		expect(latest?.workspace?.terminals).toHaveLength(2);

		pcMux.send(Channels.State, encode({
			protocolVersion: 4,
			desktopEpoch: 'desktop-2',
			revision: 1,
			complete: true,
			renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }, { windowId: 2, rendererGeneration: 2, ready: true }],
			activeWs: '1:repo-a',
			workspaces: [
				{ id: '1:repo-a', sourceId: 'repo-a', windowId: 1, name: 'A' },
				{ id: '2:repo-b', sourceId: 'repo-b', windowId: 2, name: 'B' },
			],
			terminals: [
				{ terminalKey: 'terminal-a', id: 8, windowId: 1, rendererGeneration: 1, title: 'A', ws: '1:repo-a' },
				{ terminalKey: 'terminal-b', id: 9, windowId: 2, rendererGeneration: 2, title: 'B', ws: '2:repo-b' },
			],
		}));
		await flush();
		expect([screenOf(controller, 'terminal-a'), screenOf(controller, 'terminal-b')]).toEqual([undefined, undefined]);
		expect(received.filter(message => message.t === 'attach')).toHaveLength(4);
		const inputs = received.filter(message => message.t === 'input');
		expect(inputs).toHaveLength(2);
		expect(inputs[1]?.operationId).toBe(inputs[0]?.operationId);
		expect(latest?.unknownTerminalOperationCount).toBe(1);
		expect(latest?.terminalOperationIssue).toContain('結果を確認できなかった');
		const replayAfterEpochChange: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-a', event => replayAfterEpochChange.push(event));
		expect(replayAfterEpochChange).toEqual([]);
	});

	it('keeps partial Renderer state and reattaches once the same terminal appears in a new generation', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const terminalFrames: Record<string, unknown>[] = [];
		pcMux.on(Channels.Terminal, frame => terminalFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));

		pcMux.send(Channels.State, encode(desktopState([{ id: 1, title: 'zsh' }], 1)));
		await flush();
		const replay: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', event => replay.push(event));
		controller.attachTerminal('terminal-1');
		await flush();
		const firstAttach = terminalFrames.find(frame => frame.t === 'attach')!;
		pcMux.send(Channels.Terminal, encode({ t: 'data', terminalKey: 'terminal-1', data: 'last screen', snapshot: true, epoch: firstAttach.epoch, seq: 1 }));
		await flush();

		pcMux.send(Channels.State, encode({
			protocolVersion: 4, desktopEpoch: 'desktop-test', revision: 2, complete: false,
			renderers: [{ windowId: 1, rendererGeneration: 2, ready: false }],
			activeWs: undefined, workspaces: [], terminals: [],
		}));
		await flush();
		expect(latest?.workspace?.terminals[0]?.terminalKey).toBe('terminal-1');
		expect(screenOf(controller, 'terminal-1')).toBe('last screen');
		expect(terminalFrames.filter(frame => frame.t === 'attach')).toHaveLength(1);
		const lateReplay: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', event => lateReplay.push(event));
		expect(lateReplay).toEqual([{ kind: 'snapshot', data: 'last screen' }]);

		pcMux.send(Channels.State, encode({
			protocolVersion: 4, desktopEpoch: 'desktop-test', revision: 3, complete: true,
			renderers: [{ windowId: 1, rendererGeneration: 2, ready: true }], activeWs: '1:w1',
			workspaces: [{ id: '1:w1', sourceId: 'w1', windowId: 1, name: 'para-code' }],
			terminals: [{ terminalKey: 'terminal-1', id: 9, windowId: 1, rendererGeneration: 2, title: 'zsh', ws: '1:w1' }],
		}));
		await flush();
		const attaches = terminalFrames.filter(frame => frame.t === 'attach');
		expect(attaches).toHaveLength(2);
		expect(attaches[1]?.epoch).not.toBe(firstAttach.epoch);
		expect(screenOf(controller, 'terminal-1')).toBe('last screen');
	});

	it('persists pending mutations across app restarts and never auto-resends outcome-unknown', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const outbox = new MemoryOperationOutboxStore();

		const firstPair = new FakePair();
		const first = new MobileController(mobile, () => firstPair.client, () => { }, undefined, undefined, 'prod', undefined, 1, outbox, await outbox.loadCandidates(), creds);
		const firstMuxPromise = drivePc(firstPair, pc, mobile.publicKey);
		first.connect(creds);
		firstPair.fireOpen();
		const firstMux = await firstMuxPromise;
		await flush();
		firstMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		const firstFrames: Record<string, unknown>[] = [];
		firstMux.on(Channels.Terminal, frame => firstFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		await flush();
		first.ackAgentStatus('terminal-1');
		await flush();
		const mutation = firstFrames.find(frame => frame.t === 'ackStatus')!;
		expect(outbox.value).not.toBeNull();

		const pendingPair = new FakePair();
		const restoredPending = new MobileController(mobile, () => pendingPair.client, () => { }, undefined, undefined, 'prod', undefined, 2, outbox, await outbox.loadCandidates(), creds);
		const replayed: Record<string, unknown>[] = [];
		const pendingMuxPromise = drivePc(pendingPair, pc, mobile.publicKey, mux => {
			mux.on(Channels.Terminal, frame => replayed.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		});
		restoredPending.connect(creds);
		pendingPair.fireOpen();
		const pendingMux = await pendingMuxPromise;
		await flush();
		expect(replayed).toEqual([]);
		pendingMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		await flush();
		expect(replayed.find(frame => frame.t === 'ackStatus')?.operationId).toBe(mutation.operationId);

		firstMux.send(Channels.Terminal, new TextEncoder().encode(JSON.stringify({ t: 'operation-result', operationId: mutation.operationId, status: 'outcome-unknown' })));
		await flush();
		const unknownPair = new FakePair();
		let latest: import('./store.js').StoreState | undefined;
		const restoredUnknown = new MobileController(mobile, () => unknownPair.client, state => { latest = state; }, undefined, undefined, 'prod', undefined, 3, outbox, await outbox.loadCandidates(), creds);
		const unknownFrames: Record<string, unknown>[] = [];
		const unknownMuxPromise = drivePc(unknownPair, pc, mobile.publicKey, mux => {
			mux.on(Channels.Terminal, frame => unknownFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		});
		restoredUnknown.connect(creds);
		unknownPair.fireOpen();
		const unknownMux = await unknownMuxPromise;
		void unknownMux;
		await flush();
		expect(unknownFrames).toEqual([]);
		expect(latest?.terminalOperationIssue).toContain('結果を確認できなかった');
	});

	it('never sends or replays an operation that could not be persisted', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const outbox = new FailingOperationOutboxStore();
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; }, undefined, undefined, 'prod', undefined, 1, outbox);
		const terminalFrames: Record<string, unknown>[] = [];
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey, mux => {
			mux.on(Channels.Terminal, frame => terminalFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		});
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		await flush();
			expect(await controller.sendInput('terminal-1', 'pwd\n')).toBe(false);
		await flush();
		expect(terminalFrames.filter(frame => frame.t === 'input')).toEqual([]);
		expect(latest?.terminalOperationIssue).toContain('安全に保存できなかった');
		outbox.fail = false;
			expect(await controller.sendInput('terminal-1', 'whoami\n')).toBe(true);
		await flush();
		expect(terminalFrames.filter(frame => frame.t === 'input').map(frame => frame.data)).toEqual(['whoami\n']);

		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({
			...desktopState([{ id: 1, title: 'zsh' }], 2),
			desktopEpoch: 'desktop-after-restart',
		})));
		await flush();
		expect(terminalFrames.filter(frame => frame.t === 'input').map(frame => frame.data)).toEqual(['whoami\n']);
		expect(latest?.terminalOperationIssue).toContain('結果を確認できなかった');
	});

	it('sends live keystrokes without the durable outbox and drops them while disconnected instead of replaying', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const outbox = new MemoryOperationOutboxStore();
		let saves = 0;
		const save = outbox.save.bind(outbox);
		outbox.save = async (encrypted: string) => { saves++; await save(encrypted); };
		const controller = new MobileController(mobile, () => pair.client, () => { }, undefined, undefined, 'prod', undefined, 1, outbox);
		const terminalFrames: Record<string, unknown>[] = [];
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey, mux => {
			mux.on(Channels.Terminal, frame => terminalFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		});
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		await flush();
		const savesBefore = saves;

		const accepted = [await controller.sendLiveKeys('terminal-1', 'l'), await controller.sendLiveArrowKey('terminal-1', 'up')];
		await flush();
		const savesAfterLive = saves;
		pair.client.close();
		await flush();
		const offline = [await controller.sendLiveKeys('terminal-1', 'x'), await controller.sendLiveKeys('terminal-1', '\r')];
		await flush();
		controller.disconnect();

		expect({
			accepted,
			offline,
			inputs: terminalFrames.filter(frame => frame.t === 'input').map(frame => ({ data: frame.data, key: frame.key })),
			persisted: savesAfterLive - savesBefore,
		}).toEqual({
			accepted: [true, true],
			offline: [false, false],
			inputs: [{ data: 'l', key: undefined }, { data: '\u001b[A', key: 'up' }],
			persisted: 0,
		});
	});

	it('preserves operation sequence while a mutation waits for durable storage', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const outbox = new DeferredOperationOutboxStore();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { }, undefined, undefined, 'prod', undefined, 1, outbox);
		const terminalFrames: Record<string, unknown>[] = [];
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey, mux => {
			mux.on(Channels.Terminal, frame => terminalFrames.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		});
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		await flush();

			const pendingInput = controller.sendInput('terminal-1', 'date\n');
		controller.attachTerminal('terminal-1');
		await flush();
		expect(terminalFrames).toEqual([]);
			outbox.release();
			await pendingInput;
			await flush();
		expect(terminalFrames.map(frame => frame.t)).toEqual(['input', 'attach']);
		expect(terminalFrames.map(frame => frame.operationSeq)).toEqual([0, 1]);
	});

	it('clears actionable workspace state when the PC protocol is incompatible', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh' }]))));
		await flush();
		expect(latest?.workspace?.terminals).toHaveLength(1);

		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([{ id: 1, title: 'zsh' }], 2), protocolVersion: 2 })));
		await flush();
		expect(latest?.workspace).toBeUndefined();
		expect(latest?.protocolError).toContain('通信バージョン');
	});

	it('sends its known State version and accepts an unchanged reply, asking for the full State when it does not match (4 #14)', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.State, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>));
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([{ id: 1, title: 'zsh' }]), capabilities: ['state.unchanged.v1'] })));
		await flush();

		requests.length = 0;
		controller.requestState();
		await flush();
		const knownSent = requests.map(request => request.known);
		const framesBefore = controller.stateFramesReceived;
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ t: 'unchanged', desktopEpoch: 'desktop-test', revision: 1 })));
		await flush();
		const afterUnchanged = { frames: controller.stateFramesReceived - framesBefore, terminals: latest?.workspace?.terminals.length };
		requests.length = 0;
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ t: 'unchanged', desktopEpoch: 'desktop-test', revision: 7 })));
		await flush();

		expect({ knownSent, afterUnchanged, refetch: requests.map(request => request.known ?? 'full') }).toEqual({
			knownSent: [{ desktopEpoch: 'desktop-test', revision: 1 }],
			afterUnchanged: { frames: 1, terminals: 1 },
			refetch: ['full'],
		});
	});

	it('tells a PC that keeps the session for voice that it went to the background, and only such a PC (4 #4)', async () => {
		const run = async (capabilities: string[]) => {
			const mobile = generateIdentity();
			const pc = generateIdentity();
			const pair = new FakePair();
			const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
			const controller = new MobileController(mobile, () => pair.client, () => { });
			const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
			controller.connect(creds);
			pair.fireOpen();
			const pcMux = await pcMuxPromise;
			const visibility: Record<string, unknown>[] = [];
			pcMux.on(Channels.Notify, frame => {
				const message = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
				if (message.t === 'visibility') {
					visibility.push(message);
				}
			});
			await flush();
			pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([]), capabilities })));
			await flush();
			controller.enterVoiceBackground();
			await flush();
			controller.leaveVoiceBackground();
			await flush();
			controller.dispose();
			return visibility;
		};

		expect({ current: await run(['notify.visibility-voice.v1']), legacy: await run([]) }).toEqual({
			current: [{ t: 'visibility', state: 'background', keep: 'voice' }, { t: 'visibility', state: 'foreground' }],
			legacy: [],
		});
	});

	it('reflects state snapshot and terminal output from PC', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };

		let latest: import('./store.js').StoreState | undefined;
		const notified: import('@para/protocol').NotifyPayload[] = [];
		const controller = new MobileController(mobile, () => pair.client, s => { latest = s; }, p => notified.push(p));
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();

		expect(latest?.connection).toBe('online');

		// PC → state
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([{ id: 1, title: 'zsh', agentToken: 'agent-1' }]))));
		await flush();
		expect(latest?.workspace?.workspaces[0]!.name).toBe('para-code');

		const pcGot: Record<string, unknown>[] = [];
		pcMux.on(Channels.Terminal, frame => pcGot.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		controller.attachTerminal('terminal-1');
		await flush();
		const attach = pcGot.find(message => message.t === 'attach')!;

		// PC → term data
		pcMux.send(Channels.Terminal, new TextEncoder().encode(JSON.stringify({ t: 'data', terminalKey: 'terminal-1', data: 'hello\n', snapshot: true, epoch: attach.epoch, seq: 1 })));
		await flush();
		expect(screenOf(controller, 'terminal-1')).toBe('hello\n');

		// mobile → term input（PC側で受信を確認）
			await controller.sendInput('terminal-1', 'ls');
		await flush();
		expect(pcGot.find(message => message.t === 'input')).toMatchObject({
			protocolVersion: 4, desktopEpoch: 'desktop-test', terminalKey: 'terminal-1', t: 'input', data: 'ls',
		});

		// PC → notify: 質問通知が state に反映され onNotify が呼ばれる
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'q1', title: 'claude — para-code', body: '確認を求めています', at: 1 }));
		await flush();
		expect(latest?.notifications.length).toBe(1);
		expect(latest?.notifications[0]!.kind).toBe('agent-question');
		expect(notified.map(n => n.id)).toEqual(['q1']);

		// 同一IDの重複通知は無視
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'q1', title: 'x', body: 'y', at: 2 }));
		await flush();
		expect(latest?.notifications.length).toBe(1);

		// mobile → dismiss: ローカルの一覧から消え、PCへdismissメッセージが送られる
		const pcNotifyGot: import('@para/protocol').NotifyControlMessage[] = [];
		const pcNotifyRaw: Record<string, unknown>[] = [];
		pcMux.on(Channels.Notify, f => { const c = decodeNotifyControl(f.payload); if (c) { pcNotifyGot.push(c); pcNotifyRaw.push(JSON.parse(new TextDecoder().decode(f.payload))); } });
		controller.dismissNotification('q1');
		await flush();
		expect(latest?.notifications.length).toBe(0);
		expect(pcNotifyGot).toEqual([{ t: 'dismiss', id: 'q1' }]);
		// 1件ずつの操作は「ID で指定して開いた・消した」印を付ける（W2-27。旧PCは読まずに無視する）
		expect(pcNotifyRaw).toEqual([{ t: 'dismiss', id: 'q1', opened: true }]);

		// 「すべて消去」は完了などの通知だけを PC へ伝え、許可・質問はこの端末の一覧からだけ消す（W2-27）
		pcNotifyRaw.length = 0;
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'qa', title: 'x', body: 'y', at: 2 }));
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-done', id: 'da', title: 'x', body: 'y', at: 2 }));
		await flush();
		controller.clearNotifications();
		await flush();
		expect([latest?.notifications.length, pcNotifyRaw]).toEqual([0, [{ t: 'dismiss', id: 'da' }]]);

		// PC → dismissed（他端末が処理済みにした）: 一覧にあれば消える。無ければ何もしない
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'q2', title: 'x', body: 'y', at: 3 }));
		await flush();
		expect(latest?.notifications.length).toBe(1);
		pcMux.send(Channels.Notify, encodeNotifyDismissed('q2'));
		await flush();
		expect(latest?.notifications.length).toBe(0);

		// 通知設定のワイヤ形状。旧キーには常に false を入れ、実際の意図は pcFocusQuiet で送る
		// （旧いPCは旧キーを「配信そのものを止める」と解釈するため、true を送ると通知が全部消える）。
		// 両側とも手書きJSONで繋がっているので、ここで固定しておかないと片方だけ直す事故が通る。
		const pcPrefsGot: Record<string, unknown>[] = [];
		pcMux.on(Channels.Notify, frame => {
			const text = new TextDecoder().decode(frame.payload);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed['t'] === 'prefs') { pcPrefsGot.push(parsed); }
		});
		controller.sendNotifyPrefs({ agentDone: true, agentQuestion: false, suppressWhenPcFocused: true, includeContent: false });
		await flush();
		expect(pcPrefsGot).toEqual([
			{ t: 'prefs', agentDone: true, agentQuestion: false, suppressWhenPcFocused: false, pcFocusQuiet: true, includeContent: false },
		]);

		// quiet（バナーを出さないでほしい）通知も一覧には必ず入り、onNotify も呼ばれる。
		// 「鳴らすかどうか」はこの先の notificationPolicy が決めるので、ここで落としてはいけない。
		// 以前はPC側が配信自体を止めていたため、PC作業中の通知は一覧にも残らなかった。
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-done', id: 'q3', title: 'done', body: '完了', at: 4, quiet: 'muted' }));
		await flush();
		expect(latest?.notifications.map(n => n.id)).toEqual(['q3']);
		expect(notified.map(n => n.id)).toEqual(['q1', 'qa', 'da', 'q2', 'q3']);
	});

	it('syncs dismissals with a PC that keeps a dismiss ledger (notify.dismiss-sync.v1)', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, s => { latest = s; });
		const handled: { ids: readonly string[]; tokens: readonly string[] }[] = [];
		controller.onNotifyHandled = h => handled.push(h);
		const saved: string[] = [];
		controller.onNotifyDismissOutboxChanged = () => saved.push(controller.serializedNotifyDismissOutbox());
		// 前回のアプリが預けたまま落ちた片付けと、前に受け取った台帳の番号
		controller.restoreNotifyDismissOutbox(JSON.stringify({ v: 1, cursor: { ledger: 'ledger-0001', seq: 4 }, entries: [{ id: 'old-done', opened: true, at: Date.now() }] }));
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();
		const pcRaw: Record<string, unknown>[] = [];
		pcMux.on(Channels.Notify, f => pcRaw.push(JSON.parse(new TextDecoder().decode(f.payload)) as Record<string, unknown>));
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([{ id: 1, title: 'zsh', agentToken: 'agent-1' }]), capabilities: ['notify.dismiss-sync.v1'] })));
		await flush();
		// つながったら、預かりを送ってから同期を頼む
		expect(pcRaw).toEqual([{ t: 'dismiss', id: 'old-done', opened: true }, { t: 'dismiss-sync', ledger: 'ledger-0001', after: 4 }]);

		// 一覧で許可・質問を開いただけでは PC へ伝えない（Q241 A）。完了は伝える
		pcRaw.length = 0;
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'q1', title: 'x', body: 'y', at: 1, agentToken: 'agent-1' }));
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-done', id: 'd1', title: 'x', body: 'y', at: 1, agentToken: 'agent-1' }));
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-done', id: 'd2', title: 'x', body: 'y', at: 1, agentToken: 'agent-1' }));
		await flush();
		controller.dismissNotification('q1');
		controller.dismissNotification('d1');
		await flush();
		expect(pcRaw).toEqual([{ t: 'dismiss', id: 'd1', opened: true }]);

		// PC で確認済みにした（エージェント単位）: 完了は消え、許可・質問は残る（Q243 A）
		pcMux.send(Channels.Notify, encodeNotify({ kind: 'agent-question', id: 'q2', title: 'x', body: 'y', at: 2, agentToken: 'agent-1' }));
		await flush();
		pcMux.send(Channels.Notify, new TextEncoder().encode(JSON.stringify({ t: 'dismissed-token', token: 'agent-1' })));
		await flush();
		expect(latest?.notifications.map(n => n.id)).toEqual(['q2']);

		// 台帳の返事: 載った ID を一覧と通知センターから消し、自分の預かりは受け取られたので外し、番号を覚える
		handled.length = 0;
		pcMux.send(Channels.Notify, new TextEncoder().encode(JSON.stringify({ t: 'dismiss-log', ledger: 'ledger-0001', seq: 9, ids: ['old-done', 'd1', 'q2'] })));
		await flush();
		const file = JSON.parse(saved[saved.length - 1]!) as { cursor: unknown; entries: { id: string }[] };
		expect({
			list: latest?.notifications.map(n => n.id),
			handled,
			cursor: file.cursor,
			outbox: file.entries.map(entry => entry.id),
		}).toEqual({
			list: [],
			handled: [{ ids: ['old-done', 'd1', 'q2'], tokens: [] }],
			cursor: { ledger: 'ledger-0001', seq: 9 },
			outbox: [],
		});

		// 通知センターから開いた（一覧に無い）通知も PC へ伝え、受け取られるまで預ける
		pcRaw.length = 0;
		controller.markNotificationSeen('pushed-only');
		await flush();
		expect([pcRaw, (JSON.parse(saved[saved.length - 1]!) as { entries: { id: string; opened: boolean }[] }).entries.map(entry => [entry.id, entry.opened])])
			.toEqual([[{ t: 'dismiss', id: 'pushed-only', opened: true }], [['pushed-only', true]]]);
		controller.disconnect();
	});

	it('scm/fs request-response resolves and rejects by id', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };

		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		// PC側: scm/fs リクエストに id 付きで応答するエコーサーバ
		pcMux.on(Channels.Scm, f => {
			const req = JSON.parse(new TextDecoder().decode(f.payload)) as { id: string; t: string; ws: string; protocolVersion: number; desktopEpoch: string; windowId: number };
			expect(req).toMatchObject({ protocolVersion: 4, desktopEpoch: 'desktop-test', windowId: 1, ws: 'w1' });
			if (req.t === 'status') {
				pcMux.send(Channels.Scm, new TextEncoder().encode(JSON.stringify({ id: req.id, t: 'status', branch: 'main', files: [{ x: 'M', y: ' ', path: 'a.ts' }] })));
			} else {
				pcMux.send(Channels.Scm, new TextEncoder().encode(JSON.stringify({ id: req.id, error: 'boom' })));
			}
		});
		pcMux.on(Channels.Fs, f => {
			const req = JSON.parse(new TextDecoder().decode(f.payload)) as { id: string; t: string; path: string; protocolVersion: number; desktopEpoch: string; windowId: number; ws: string };
			expect(req).toMatchObject({ protocolVersion: 4, desktopEpoch: 'desktop-test', windowId: 1, ws: 'w1' });
			pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify({ id: req.id, t: 'list', entries: [{ name: 'src', dir: true }] })));
		});

		const status = await controller.scmStatus('1:w1');
		expect(status.branch).toBe('main');
		expect(status.files[0]!.path).toBe('a.ts');

		await expect(controller.scmDiff('1:w1', 'a.ts')).rejects.toThrow('boom');

		const listing = await controller.fsList('1:w1', '');
		expect(listing.entries[0]!.name).toBe('src');

		const pendingBrowser = controller.browserTargets();
		controller.disconnect();
		await expect(pendingBrowser).rejects.toThrow('接続が切断されました');
	});

	it('negotiates gzip JSON responses for heavy reads and preserves the existing results', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		const requests: Array<{ id: string; t: string; responseEncoding?: string; path?: string }> = [];
		pcMux.on(Channels.Scm, frame => {
			const req = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: string; t: string; responseEncoding?: string; path?: string };
			requests.push(req);
			const body = req.t === 'diff'
				? { id: req.id, t: 'diff', diff: 'line 1\n+line 2' }
				: { id: req.id, t: 'xlsxDiff', html: '<table>diff</table>' };
			void gzipJsonResponse(body).then(payload => pcMux.send(Channels.Scm, payload));
		});
		pcMux.on(Channels.Fs, frame => {
			const req = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: string; t: string; responseEncoding?: string; path?: string };
			requests.push(req);
			if (req.path === 'malformed.ts') {
				const malformed = new Uint8Array([0x50, 0x43, 0x4a, 0x01, 1, 0, 0, 0, 0, 0, 0, 10, 0, 0]);
				pcMux.send(Channels.Fs, malformed);
				return;
			}
			const body = req.t === 'read'
				? { id: req.id, t: 'read', content: 'const x = 1;\n', truncated: false, size: 13 }
				: { id: req.id, t: 'xlsx', html: '<table>sheet</table>', sheets: ['Sheet1'], sheet: 0 };
			void gzipJsonResponse(body).then(payload => pcMux.send(Channels.Fs, payload));
		});

		await expect(controller.scmDiff('1:w1')).resolves.toMatchObject({ t: 'diff', diff: 'line 1\n+line 2' });
		await expect(controller.scmXlsxDiff('1:w1', 'book.xlsx')).resolves.toMatchObject({ t: 'xlsxDiff', html: '<table>diff</table>' });
		await expect(controller.fsRead('1:w1', 'a.ts')).resolves.toMatchObject({ t: 'read', content: 'const x = 1;\n', truncated: false, size: 13 });
		await expect(controller.fsXlsx('1:w1', 'book.xlsx')).resolves.toMatchObject({ t: 'xlsx', html: '<table>sheet</table>', sheets: ['Sheet1'], sheet: 0 });
		expect(requests.map(request => [request.t, request.responseEncoding])).toEqual([
			['diff', JSON_GZIP_RESPONSE_ENCODING],
			['xlsxDiff', JSON_GZIP_RESPONSE_ENCODING],
			['read', JSON_GZIP_RESPONSE_ENCODING],
			['xlsx', JSON_GZIP_RESPONSE_ENCODING],
		]);

		const malformed = controller.fsRead('1:w1', 'malformed.ts');
		await flush();
		controller.disconnect();
		await expect(malformed).rejects.toThrow('接続が切断されました');
	});

	it('reuses exact read/xlsx content hashes, refreshes changed content, and preserves legacy PC responses', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		const hashA = 'a'.repeat(64);
		const hashB = 'b'.repeat(64);
		const hashXlsx = 'c'.repeat(64);
		const requests: Array<{ id: string; t: string; path: string; sheet?: number; highlight?: boolean; cacheEncoding?: string; ifContentHash?: string }> = [];
		let readCount = 0;
		pcMux.on(Channels.Fs, frame => {
			const request = JSON.parse(new TextDecoder().decode(frame.payload)) as typeof requests[number];
			requests.push(request);
			let response: object;
			if (request.path === 'legacy.ts') {
				response = { id: request.id, t: 'read', content: 'legacy', truncated: false, size: 6 };
			} else if (request.t === 'xlsx') {
				response = request.ifContentHash === hashXlsx
					? { id: request.id, t: 'xlsx', notModified: true, contentHash: hashXlsx }
					: { id: request.id, t: 'xlsx', html: '<table>sheet</table>', sheets: ['Sheet1'], sheet: 0, contentHash: hashXlsx };
			} else if (request.highlight === true) {
				response = { id: request.id, t: 'read', content: 'v2', html: '<span>v2</span>', css: '.mtk1{}', truncated: false, size: 2, contentHash: hashB };
			} else {
				readCount++;
				response = readCount === 1
					? { id: request.id, t: 'read', content: 'v1', truncated: false, size: 2, contentHash: hashA }
					: readCount === 2
						? { id: request.id, t: 'read', notModified: true, contentHash: hashA }
						: { id: request.id, t: 'read', content: 'v2', truncated: false, size: 2, contentHash: hashB };
			}
			pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify(response)));
		});

		const first = await controller.fsRead('1:w1', 'a.ts') as FsReadResult & { id?: string; contentHash?: string };
		const matched = await controller.fsRead('1:w1', 'a.ts') as FsReadResult & { id?: string; contentHash?: string };
		const changed = await controller.fsRead('1:w1', 'a.ts') as FsReadResult & { contentHash?: string };
		expect({ first: first.content, matched: matched.content, changed: changed.content }).toEqual({ first: 'v1', matched: 'v1', changed: 'v2' });
		expect(matched.id).not.toBe(first.id);
		expect([first.contentHash, matched.contentHash, changed.contentHash]).toEqual([undefined, undefined, undefined]);

		await expect(controller.fsRead('1:w1', 'a.ts', true)).resolves.toMatchObject({ content: 'v2', html: '<span>v2</span>', css: '.mtk1{}' });
		await expect(controller.fsXlsx('1:w1', 'book.xlsx')).resolves.toMatchObject({ html: '<table>sheet</table>', sheet: 0 });
		await expect(controller.fsXlsx('1:w1', 'book.xlsx', 0)).resolves.toMatchObject({ html: '<table>sheet</table>', sheet: 0 });
		await expect(controller.fsRead('1:w1', 'legacy.ts')).resolves.toMatchObject({ content: 'legacy' });
		await expect(controller.fsRead('1:w1', 'legacy.ts')).resolves.toMatchObject({ content: 'legacy' });

		expect(requests.map(request => [request.t, request.path, request.highlight === true, request.sheet ?? 0, request.cacheEncoding, request.ifContentHash])).toEqual([
			['read', 'a.ts', false, 0, 'content-hash-v1', undefined],
			['read', 'a.ts', false, 0, 'content-hash-v1', hashA],
			['read', 'a.ts', false, 0, 'content-hash-v1', hashA],
			['read', 'a.ts', true, 0, 'content-hash-v1', undefined],
			['xlsx', 'book.xlsx', false, 0, 'content-hash-v1', undefined],
			['xlsx', 'book.xlsx', false, 0, 'content-hash-v1', hashXlsx],
			['read', 'legacy.ts', false, 0, 'content-hash-v1', undefined],
			['read', 'legacy.ts', false, 0, 'content-hash-v1', undefined],
		]);
	});

	it('negotiates binary file responses, preserves bytes, ignores a mismatched id, and accepts legacy JSON', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		const requests: Array<{ t: string; responseEncoding?: string }> = [];
		const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
		const binary = (kind: number, id: string, size: number, data: Uint8Array) => {
			const idBytes = new TextEncoder().encode(id);
			const payload = new Uint8Array(12 + idBytes.length + data.length);
			payload.set([0x50, 0x46, 0x42, 0x01, kind, 0], 0);
			const view = new DataView(payload.buffer);
			view.setUint16(6, idBytes.length, false);
			view.setUint32(8, size, false);
			payload.set(idBytes, 12);
			payload.set(data, 12 + idBytes.length);
			return payload;
		};
		pcMux.on(Channels.Fs, frame => {
			const req = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: string; t: string; responseEncoding?: string };
			requests.push(req);
			if (req.t === 'pdf' && req.responseEncoding === FS_BINARY_RESPONSE_ENCODING) {
				pcMux.send(Channels.Fs, binary(1, req.id, 101, new Uint8Array([0x00, 0x01, 0xff])));
			} else if (req.t === 'docx' && req.responseEncoding === FS_BINARY_RESPONSE_ENCODING) {
				pcMux.send(Channels.Fs, binary(2, `${req.id}-stale`, 999, new Uint8Array([0xff])));
				pcMux.send(Channels.Fs, binary(2, req.id, 202, new Uint8Array([0x7f, 0x80])));
			} else if (req.t === 'media') {
				// 新Mobile + 旧PC相当: 交渉フィールドを無視して従来JSONで返す。
				pcMux.send(Channels.Fs, enc({ id: req.id, t: 'media', data: '/9g=', size: 303 }));
			} else {
				pcMux.send(Channels.Fs, enc({ id: req.id, t: req.t, data: 'legacy', size: 0 }));
			}
		});

		await expect(controller.fsPdf('1:w1', 'a.pdf')).resolves.toEqual({ id: expect.any(String), t: 'pdf', data: 'AAH/', size: 101 });
		await expect(controller.fsDocx('1:w1', 'a.docx')).resolves.toEqual({ id: expect.any(String), t: 'docx', data: 'f4A=', size: 202 });
		await expect(controller.fsMedia('1:w1', 'a.jpg')).resolves.toEqual({ id: expect.any(String), t: 'media', data: '/9g=', size: 303 });
		expect(requests.map(request => [request.t, request.responseEncoding])).toEqual([
			['pdf', FS_BINARY_RESPONSE_ENCODING],
			['docx', FS_BINARY_RESPONSE_ENCODING],
			['media', FS_BINARY_RESPONSE_ENCODING],
		]);
	});

	it('uploads raw file bytes only after the current PC advertises binary upload support', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([]), fsUploadEncoding: FS_BINARY_UPLOAD_ENCODING })));
		await flush();

		let upload: ReturnType<typeof decodeBinaryFsUpload>;
		let legacyUpload: Record<string, unknown> | undefined;
		pcMux.on(Channels.Fs, frame => {
			upload = decodeBinaryFsUpload(frame.payload);
			if (upload !== undefined) {
				pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify({ id: upload.id, t: 'upload', path: '/tmp/photo.jpg' })));
			} else {
				legacyUpload = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
				pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify({ id: legacyUpload.id, t: 'upload', path: '/tmp/legacy.jpg' })));
			}
		});

		await expect(controller.fsUpload('photo.jpg', 'AAF/gP7/')).resolves.toMatchObject({ t: 'upload', path: '/tmp/photo.jpg' });
		expect(upload).toEqual({
			t: 'upload', id: expect.any(String), protocolVersion: 4, desktopEpoch: 'desktop-test', windowId: 1, ws: 'w1', name: 'photo.jpg', base64Length: 8,
			data: new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]),
		});

		// 同一revisionで画面Stateが更新されなくても、現在の接続で能力が撤回されたら
		// 保持中Workspace Stateの古い能力を使わず従来JSONへ戻す。
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();
		await expect(controller.fsUpload('legacy.jpg', 'AA==')).resolves.toMatchObject({ path: '/tmp/legacy.jpg' });
		expect(legacyUpload).toMatchObject({ t: 'upload', name: 'legacy.jpg', data: 'AA==' });
	});

	it('keeps the legacy JSON upload for a PC that does not advertise binary support', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify(desktopState([]))));
		await flush();

		let upload: Record<string, unknown> | undefined;
		pcMux.on(Channels.Fs, frame => {
			upload = JSON.parse(new TextDecoder().decode(frame.payload)) as Record<string, unknown>;
			pcMux.send(Channels.Fs, new TextEncoder().encode(JSON.stringify({ id: upload.id, t: 'upload', path: '/tmp/photo.jpg' })));
		});

		await expect(controller.fsUpload('photo.jpg', 'AAF/gP7/')).resolves.toMatchObject({ t: 'upload', path: '/tmp/photo.jpg' });
		expect(upload).toMatchObject({ t: 'upload', protocolVersion: 4, desktopEpoch: 'desktop-test', windowId: 1, ws: 'w1', name: 'photo.jpg', data: 'AAF/gP7/' });
	});

	it('emit only swaps references for the collection that actually changed', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };

		// 毎回の emit スナップショットを（スプレッドせず）そのまま貯め、コレクションの参照同一性を検証する。
		const emits: import('./store.js').StoreState[] = [];
		const controller = new MobileController(mobile, () => pair.client, s => { emits.push(s); });
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();

		const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
		pcMux.send(Channels.State, enc(desktopState([{ id: 1, title: 'claude', agentToken: 'agent-1' }])));
		await flush();
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachAgent('terminal-1');
		await flush();

		// term 出力: 店は配り直さない（出力はターミナルの表示がストリームから直接受ける）。
		const emitsBeforeTerm = emits.length;
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'hello', snapshot: true, epoch: 0, seq: 1 }));
		await flush();
		expect(emits.length).toBe(emitsBeforeTerm);

		// agentChat 更新: agentChats だけ新参照になり、notifications は据え置き。
		const beforeAgent = emits[emits.length - 1]!;
		pcMux.send(Channels.Agent, enc({ t: 'snapshot', id: 1, token: 'agent-1', agent: 'claude', epoch: 'e1', rev: 0, messages: [] }));
		await flush();
		const afterAgent = emits[emits.length - 1]!;
		expect(afterAgent.agentChats).not.toBe(beforeAgent.agentChats);
		expect(afterAgent.notifications).toBe(beforeAgent.notifications);

		// browserFrame 更新: どの Map/配列の参照も変わらない（browserFrame のみ差し替わる）。
		const beforeFrame = emits[emits.length - 1]!;
		pcMux.send(Channels.Browser, enc({ t: 'frame', data: 'AAAA', w: 10, h: 10 }));
		await flush();
		const afterFrame = emits[emits.length - 1]!;
		expect(afterFrame.browserFrame?.data).toBe('AAAA');
		expect(afterFrame.agentChats).toBe(beforeFrame.agentChats);
		expect(afterFrame.notifications).toBe(beforeFrame.notifications);
	});

	it('drops agent messages that lack the fields the chat screen draws', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, s => { latest = s; });
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();
		const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
		pcMux.send(Channels.State, enc(desktopState([{ id: 1, title: 'claude', agentToken: 'agent-1' }])));
		await flush();
		controller.attachAgent('terminal-1');
		await flush();
		const good = { rev: 1, role: 'assistant', kind: 'text', text: 'ok' };
		pcMux.send(Channels.Agent, enc({ t: 'snapshot', id: 1, token: 'agent-1', agent: 'claude', epoch: 'e1', rev: 1, messages: [null, { rev: 2, role: 'assistant', kind: 'text' }, good] }));
		await flush();
		pcMux.send(Channels.Agent, enc({ t: 'delta', id: 1, token: 'agent-1', agent: 'claude', epoch: 'e1', rev: 3, messages: [{ rev: 2, role: 'assistant', text: 'no kind' }, { ...good, rev: 2, text: 'later' }] }));
		await flush();
		expect(latest?.agentChats.get('terminal-1')?.messages.map(message => message.text)).toEqual(['ok', 'later']);
	});

	it('routes voice clips and voice.stream.v1 parts to the voice handler without JSON-parsing binary chunks', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
		pcMux.send(Channels.State, enc(desktopState([])));
		await flush();
		const delivered: VoiceDelivery[] = [];
		controller.voiceClipHandler = { sid: 'sid-1', fn: delivery => delivered.push(delivery) };
		const streamId = '0123456789abcdef0123456789abcdef';

		pcMux.send(Channels.Browser, enc({ t: 'voice-stream-start', sid: 'other-sid', streamId: 'f'.repeat(32), mime: 'audio/mpeg', gainDb: 0, epoch: 1 }));
		pcMux.send(Channels.Browser, enc({ t: 'voice-stream-start', sid: 'sid-1', streamId, mime: 'audio/mpeg', gainDb: 4.1, epoch: 1 }));
		pcMux.send(Channels.Browser, paradisEncodeVoiceStreamChunk(streamId, 0, Uint8Array.of(0xff, 0xfb, 0x90, 0x64)));
		pcMux.send(Channels.Browser, enc({ t: 'voice-stream-end', streamId, seq: 1, bytes: 4, aborted: false }));
		pcMux.send(Channels.Browser, enc({ t: 'voice-clip', sid: 'sid-1', mime: 'audio/mpeg', data: 'AAEC', gainDb: 99 }));
		pcMux.send(Channels.Browser, enc({ t: 'voice-clip', sid: 'sid-1', mime: 'audio/mpeg', data: 'AAED' }));
		await flush();

		expect(delivered).toEqual([
			{ kind: 'stream-start', streamId, gainDb: 4.1 },
			{ kind: 'stream-chunk', streamId, seq: 0, data: Uint8Array.of(0xff, 0xfb, 0x90, 0x64) },
			{ kind: 'stream-end', streamId, aborted: false },
			// 上げる方向は +8dB まで
			{ kind: 'clip', base64: 'AAEC', gainDb: 8 },
			// gainDb を添えない古い PC は 0dB
			{ kind: 'clip', base64: 'AAED', gainDb: 0 },
		]);
		controller.disconnect();
	});

	it('requests binary JPEG frames, accepts them losslessly, and drops them before conversion while suspended', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();

		const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
		pcMux.send(Channels.State, enc(desktopState([])));
		await flush();
		let startRequest: { id: string; frameEncoding?: string } | undefined;
		pcMux.on(Channels.Browser, frame => {
			const msg = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: string; t: string; frameEncoding?: string };
			if (msg.t === 'start') {
				startRequest = msg;
				pcMux.send(Channels.Browser, enc({ id: msg.id, t: 'started' }));
			} else if (msg.t === 'stop') {
				pcMux.send(Channels.Browser, enc({ id: msg.id, t: 'stopped' }));
			}
		});

		await controller.browserStart('target-a');
		expect(startRequest?.frameEncoding).toBe(BROWSER_JPEG_BINARY_ENCODING);

		const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0xd9]);
		const binary = new Uint8Array(12 + jpeg.length);
		binary.set([0x50, 0x4a, 0x46, 0x01], 0);
		const view = new DataView(binary.buffer);
		view.setUint32(4, 1200, false);
		view.setUint32(8, 800, false);
		binary.set(jpeg, 12);
		pcMux.send(Channels.Browser, binary);
		await flush();
		expect(latest?.browserFrame).toEqual({ data: '/9gAAX+A/v/Z', w: 1200, h: 800 });

		controller.setJpegFramesSuspended(true);
		const suspended = binary.slice();
		new DataView(suspended.buffer).setUint32(4, 640, false);
		pcMux.send(Channels.Browser, suspended);
		await flush();
		expect(latest?.browserFrame).toEqual({ data: '/9gAAX+A/v/Z', w: 1200, h: 800 });

		controller.setJpegFramesSuspended(false);
		pcMux.send(Channels.Browser, enc({ t: 'frame', data: 'AAAA', w: 10, h: 20 }));
		await flush();
		expect(latest?.browserFrame).toEqual({ data: 'AAAA', w: 10, h: 20 });

		await controller.browserStop(true);
		pcMux.send(Channels.Browser, binary);
		await flush();
		expect(latest?.browserFrame).toEqual({ data: 'AAAA', w: 10, h: 20 });
	});

	it('routes browser ICE only to the matching WebRTC SID across the encrypted channel', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const enc = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		pcMux.send(Channels.State, enc(desktopState([])));
		await flush();
		const received: object[] = [];
		controller.webrtcIceHandler = { sid: 'current-sid', fn: candidate => received.push(candidate) };

		pcMux.send(Channels.Browser, enc({ t: 'webrtc-ice', sid: 'stale-sid', candidate: { candidate: 'old' } }));
		pcMux.send(Channels.Browser, enc({ t: 'webrtc-ice', sid: 'current-sid', candidate: { candidate: 'new' } }));
		await flush();

		expect(received).toEqual([{ candidate: 'new' }]);
	});
});

describe('MobileController Rex pane agents', () => {
	it('opens the conversation of a Rex pane by the id and token in rex-list, and drops it when the pane loses its agent', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([])));
		await flush();
		const pane = 'rex:local|block:aaa';
		const rexList = (agent: object | undefined) => encode({
			t: 'rex-list', rev: 1, status: 'ok', access: 'input',
			hosts: [{ hostId: 'local', label: '', sessions: [{ sessionId: 'session:1', label: 'work', windows: [{ windowId: 'window:1', label: 'w', active: true, panes: [
				{ pane, blockId: 'block:aaa', label: 'shell', focused: true, ...(agent !== undefined ? { agent } : {}) },
			] }] }] }],
		});
		pcMux.send(Channels.Terminal, rexList({ kind: 'claude', running: true, chat: { id: 1_000_000_000, token: 'rex-agent-a' } }));
		await flush();
		controller.attachAgent(pane);
		await flush();
		pcMux.send(Channels.Agent, encode({ t: 'snapshot', id: 1_000_000_000, token: 'rex-agent-a', agent: 'claude', epoch: 'e1', rev: 1, messages: [{ rev: 0, role: 'assistant', kind: 'text', text: 'こんにちは' }] }));
		await flush();
		const opened = latest?.agentChats.get(pane);
		// State が届き直しても、Rex のペインの会話は消さない
		pcMux.send(Channels.State, encode(desktopState([], 2)));
		await flush();
		const afterState = latest?.agentChats.has(pane);
		// PC が起動し直した（desktopEpoch が替わった）ら、会話を取り直す
		pcMux.send(Channels.State, encode({ ...desktopState([], 3), desktopEpoch: 'desktop-restarted' }));
		await flush();
		const attachesAfterRestart = requests.filter(request => request.t === 'attach').length;
		// エージェントの印が消えたら会話を片付ける
		pcMux.send(Channels.Terminal, rexList(undefined));
		await flush();
		expect({
			attach: requests.find(request => request.t === 'attach'),
			terminals: latest?.rexAgentTerminals.length,
			opened: opened?.messages.map(message => message.text),
			afterState,
			attachesAfterRestart,
			afterGone: latest?.agentChats.has(pane),
		}).toMatchObject({
			attach: { t: 'attach', id: 1_000_000_000, token: 'rex-agent-a' },
			terminals: 0,
			opened: ['こんにちは'],
			afterState: true,
			attachesAfterRestart: 2,
			afterGone: false,
		});
	});
});

describe('MobileController agent live append protocol', () => {
	it('negotiates append patches, applies exact revisions, and requests one full resync after invalid input', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'codex', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		expect(requests[0]).toMatchObject({ t: 'attach', id: 7, token: 'agent-7', liveEncoding: 'agent-live-append-v1' });

		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'e1', rev: 0, messages: [], liveRevision: 1,
			live: { phase: 'message', source: 'codex-daemon', startedAt: 10, updatedAt: 20, text: '日本' },
		}));
		await flush();
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 0,
			liveAppend: { baseRevision: 1, revision: 2, source: 'codex-daemon', startedAt: 10, updatedAt: 30, append: '🙂追記' },
		}));
		await flush();
		expect(latest?.agentChats.get('terminal-7')).toMatchObject({
			liveRevision: 2,
			live: { phase: 'message', source: 'codex-daemon', startedAt: 10, updatedAt: 30, text: '日本🙂追記' },
		});

		const invalid = {
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 0,
			liveAppend: { baseRevision: 0, revision: 1, source: 'codex-daemon', startedAt: 10, updatedAt: 40, append: 'broken' },
		};
		pcMux.send(Channels.Agent, encode(invalid));
		pcMux.send(Channels.Agent, encode(invalid));
		await flush();
		expect(requests.filter(request => request['t'] === 'attach')).toHaveLength(2);
		expect(latest?.agentChats.get('terminal-7')?.live?.text).toBe('日本🙂追記');

		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'e1', rev: 0, messages: [], liveRevision: 4,
			live: { phase: 'message', source: 'codex-daemon', startedAt: 10, updatedAt: 50, text: '正式全文' },
		}));
		await flush();
		pcMux.send(Channels.Agent, encode(invalid));
		await flush();
		expect(requests.filter(request => request['t'] === 'attach')).toHaveLength(3);

		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 0,
			live: { phase: 'tool', source: 'hook', startedAt: 60, updatedAt: 60, tool: 'shell' },
		}));
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(latest?.agentChats.get('terminal-7')?.live).toMatchObject({ phase: 'tool', tool: 'shell' });
		expect(latest?.agentChats.get('terminal-7')?.liveRevision).toBeUndefined();
	});
});

describe('MobileController agent live append v2 (Q657)', () => {
	it('asks for v2 only from a PC that advertises it, keeps a window past 6,000 chars, and swaps the draft for the confirmed reply', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode({ ...desktopState([{ id: 7, title: 'claude', agentToken: 'agent-7' }]), capabilities: ['agent.live-append.v2'] }));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		const head = 'あ'.repeat(6_500);
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 1, liveRevision: 1,
			messages: [{ rev: 0, role: 'user', kind: 'text', text: '書いて' }],
			live: { phase: 'message', source: 'hook', startedAt: 10, updatedAt: 20, text: head },
		}));
		await flush();
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 1, messages: [],
			liveAppend: { baseRevision: 1, revision: 2, source: 'hook', startedAt: 10, updatedAt: 30, append: '\n続き' },
		}));
		await flush();
		const streamed = latest?.agentChats.get('terminal-7')?.live;
		// 確定した返信が先に届き、生成中の文を消す差分が後から届く
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 2, messages: [{ rev: 1, role: 'assistant', kind: 'text', text: `${head}\n続き` }],
		}));
		await flush();
		const confirmedFirst = latest?.agentChats.get('terminal-7');
		pcMux.send(Channels.Agent, encode({ t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 2, messages: [], live: null, liveRevision: 3 }));
		await flush();
		const chat = latest?.agentChats.get('terminal-7');
		expect({
			liveEncoding: requests[0]?.['liveEncoding'],
			streamedLength: streamed?.text?.length,
			attaches: requests.filter(request => request['t'] === 'attach').length,
			liveWhileConfirmed: confirmedFirst?.live?.text?.length,
			live: chat?.live,
			last: chat?.messages.at(-1)?.text.length,
		}).toEqual({
			liveEncoding: 'agent-live-append-v2',
			streamedLength: 6_503,
			attaches: 1,
			liveWhileConfirmed: 6_503,
			live: undefined,
			last: 6_503,
		});
	});

	it('keeps asking for v1 from a PC that does not advertise v2', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		const controller = new MobileController(mobile, () => pair.client, () => { });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, new TextEncoder().encode(JSON.stringify({ ...desktopState([{ id: 7, title: 'claude', agentToken: 'agent-7' }]), capabilities: [] })));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		expect(requests[0]?.['liveEncoding']).toBe('agent-live-append-v1');
	});
});

describe('MobileController Codex model control', () => {
	async function setup() {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'codex', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		requests.length = 0;
		pcMux.send(Channels.Agent, encode({ t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'codex-e1', rev: 0, messages: [], info: { model: 'gpt-5.6-sol', effort: 'low' } }));
		await flush();
		return { controller, pcMux, encode, requests, latestState: () => latest };
	}

	it('roundtrips the dynamic catalog and atomically confirms model plus effort', async () => {
		const { controller, pcMux, encode, requests, latestState } = await setup();
		controller.requestAgentModelCatalog('terminal-7');
		await flush();
		const catalogRequest = requests[0] as { t: string; id: number; requestId: string };
		expect({ t: catalogRequest.t, id: catalogRequest.id }).toEqual({ t: 'model-catalog', id: 7 });

		pcMux.send(Channels.Agent, encode({
			t: 'model-catalog', id: 7, token: 'agent-7', requestId: catalogRequest.requestId,
			models: [{
				id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', displayName: 'GPT-5.6 Terra', description: 'strong',
				efforts: [{ value: 'low', description: 'fast' }, { value: 'max', description: 'deep' }, { value: 'ultra', description: 'agents' }],
				defaultEffort: 'low', isDefault: true,
			}],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.modelControl).toEqual({
			status: 'ready',
			models: [{
				id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', displayName: 'GPT-5.6 Terra', description: 'strong',
				efforts: [{ value: 'low', description: 'fast' }, { value: 'max', description: 'deep' }, { value: 'ultra', description: 'agents' }],
				defaultEffort: 'low', isDefault: true,
			}],
		});

		controller.updateAgentSettings('terminal-7', 'gpt-5.6-terra', 'ultra');
		await flush();
		const updateRequest = requests[1] as { t: string; id: number; requestId: string; model: string; effort: string };
		expect(updateRequest).toEqual({
			t: 'settings-update', id: 7, token: 'agent-7', requestId: updateRequest.requestId, model: 'gpt-5.6-terra', effort: 'ultra',
		});
		pcMux.send(Channels.Agent, encode({ t: 'settings-update', id: 7, token: 'agent-7', requestId: updateRequest.requestId, status: 'pending' }));
		pcMux.send(Channels.Agent, encode({
			t: 'settings-update', id: 7, token: 'agent-7', requestId: updateRequest.requestId, status: 'confirmed',
			info: { model: 'gpt-5.6-terra', effort: 'ultra' },
		}));
		await flush();
		expect({ info: latestState()?.agentChats.get('terminal-7')?.info, control: latestState()?.agentChats.get('terminal-7')?.modelControl }).toEqual({
			info: { model: 'gpt-5.6-terra', effort: 'ultra' },
			control: { status: 'ready', models: latestState()?.agentChats.get('terminal-7')?.modelControl?.models },
		});
	});

	it('does not fall back to an unsafe combined PTY send before agent actions are ready', async () => {
		const { controller, requests } = await setup();
		await expect(controller.sendAgentMessage('terminal-7', '送信しない')).resolves.toEqual({
			status: 'rejected', message: 'エージェントセッションを準備中です。少し待ってから再送してください。',
		});
		expect(requests).toEqual([]);
	});

	it('ignores stale responses and rejects a malformed catalog at the relay boundary', async () => {
		const { controller, pcMux, encode, requests, latestState } = await setup();
		controller.requestAgentModelCatalog('terminal-7');
		await flush();
		const request = requests[0] as { requestId: string };
		pcMux.send(Channels.Agent, encode({
			t: 'model-catalog', id: 7, token: 'agent-7', requestId: `${request.requestId}-stale`,
			models: [{ id: 'stale', model: 'stale', displayName: 'Stale', efforts: [{ value: 'high', description: '' }], defaultEffort: 'high', isDefault: true }],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.modelControl?.status).toBe('loading');

		pcMux.send(Channels.Agent, encode({
			t: 'model-catalog', id: 7, token: 'agent-7', requestId: request.requestId,
			models: [{ id: 'broken', model: 'broken', displayName: 'Broken', efforts: [{ value: 42 }], defaultEffort: 'high', isDefault: true }],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.modelControl).toEqual({
			status: 'error', models: [], errorCode: 'invalid-response', errorMessage: 'Codex のモデル一覧レスポンスが不正です',
		});
	});

});

describe('MobileController agent command catalog', () => {
	async function setup() {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'codex', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		requests.length = 0;
		pcMux.send(Channels.Agent, encode({ t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'codex-e1', rev: 0, messages: [] }));
		await flush();
		return { controller, pcMux, encode, requests, latestState: () => latest };
	}

	it('roundtrips a validated catalog for the active agent session', async () => {
		const { controller, pcMux, encode, requests, latestState } = await setup();
		controller.requestAgentCommandCatalog('terminal-7');
		await flush();
		const request = requests[0] as { t: string; id: number; token: string; requestId: string };
		expect(request).toEqual({ t: 'command-catalog', id: 7, token: 'agent-7', requestId: request.requestId });

		pcMux.send(Channels.Agent, encode({
			t: 'command-catalog', id: 7, token: 'agent-7', requestId: request.requestId,
			commands: [
				{ name: 'model', insertText: '/model', description: 'choose model', kind: 'command', source: 'built-in' },
				{ name: 'aivis', insertText: '/aivis', description: 'voice', argumentHint: '[text]', kind: 'skill', source: 'user' },
			],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.commandCatalog).toEqual({
			status: 'ready', commands: [
				{ name: 'model', insertText: '/model', description: 'choose model', kind: 'command', source: 'built-in' },
				{ name: 'aivis', insertText: '/aivis', description: 'voice', argumentHint: '[text]', kind: 'skill', source: 'user' },
			],
		});
	});

	it('ignores stale responses and rejects malformed command entries', async () => {
		const { controller, pcMux, encode, requests, latestState } = await setup();
		controller.requestAgentCommandCatalog('terminal-7');
		await flush();
		const request = requests[0] as { requestId: string };
		pcMux.send(Channels.Agent, encode({
			t: 'command-catalog', id: 7, token: 'agent-7', requestId: `${request.requestId}-stale`,
			commands: [{ name: 'stale', insertText: '/stale', description: '', kind: 'command', source: 'built-in' }],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.commandCatalog?.status).toBe('loading');

		pcMux.send(Channels.Agent, encode({
			t: 'command-catalog', id: 7, token: 'agent-7', requestId: request.requestId,
			commands: [{ name: '../bad', insertText: '/bad', description: '', kind: 'skill', source: 'user' }],
		}));
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.commandCatalog).toEqual({
			status: 'error', commands: [], errorMessage: 'コマンド一覧のレスポンスが不正です',
		});
	});

	it('moves a pending catalog request to an error state after its timeout', async () => {
		const { controller, latestState } = await setup();
		vi.useFakeTimers();
		try {
			controller.requestAgentCommandCatalog('terminal-7');
			await vi.advanceTimersByTimeAsync(15_000);
			expect(latestState()?.agentChats.get('terminal-7')?.commandCatalog).toEqual({
				status: 'error', commands: [], errorMessage: 'コマンド一覧の取得がタイムアウトしました',
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it('accepts a direct catalog error matched by agent token and request id', async () => {
		const { controller, pcMux, encode, requests, latestState } = await setup();
		controller.requestAgentCommandCatalog('terminal-7');
		await flush();
		const request = requests[0] as { requestId: string };

		pcMux.send(Channels.Agent, encode({
			t: 'command-catalog-error', id: 7, token: 'agent-7', requestId: request.requestId,
			message: 'PC側のエージェント接続を同期中です',
		}));
		await flush();

		expect(latestState()?.agentChats.get('terminal-7')?.commandCatalog).toEqual({
			status: 'error', commands: [], errorMessage: 'PC側のエージェント接続を同期中です',
		});
	});
});

describe('agent message action result', () => {
	it('keeps pasted-but-not-executed distinct from accepted', () => {
		expect(toAgentMessageSendResult('rejected', true, '本文は貼り付け済みです')).toEqual({ status: 'consumed', message: '本文は貼り付け済みです' });
		expect(toAgentMessageSendResult('accepted', false)).toEqual({ status: 'accepted' });
	});
});

describe('MobileController agent approval', () => {
	it('keeps Codex approval choices and sends the selected choice id', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'codex', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		requests.length = 0;
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'codex-e1', rev: 0, messages: [],
			capabilities: { agentActions: true },
			interaction: {
				kind: 'approval', id: 'codex:s:approval-1', title: 'コマンドの実行許可', detail: 'git add src/file.ts',
				choices: [
					{ id: '0', label: '今回だけ許可', tone: 'approve' },
					{ id: '1', label: '同じ種類のコマンドを今後許可', tone: 'neutral' },
					{ id: '2', label: '拒否', tone: 'deny' },
				],
			},
		}));
		await flush();

		expect(latest?.agentChats.get('terminal-7')?.interaction).toEqual({
			kind: 'approval', id: 'codex:s:approval-1', title: 'コマンドの実行許可', detail: 'git add src/file.ts',
			choices: [
				{ id: '0', label: '今回だけ許可', tone: 'approve' },
				{ id: '1', label: '同じ種類のコマンドを今後許可', tone: 'neutral' },
				{ id: '2', label: '拒否', tone: 'deny' },
			],
		});
		const answer = controller.answerAgentApproval('terminal-7', 'codex:s:approval-1', '1');
		await flush();
		expect(requests[0]).toEqual({
			t: 'action/answerApproval', id: 7, token: 'agent-7', requestId: requests[0]?.requestId,
			epoch: 'codex-e1', interactionId: 'codex:s:approval-1', choice: '1',
		});
		pcMux.send(Channels.Agent, encode({ t: 'action-result', id: 7, token: 'agent-7', requestId: requests[0]?.requestId, status: 'accepted' }));
		await expect(answer).resolves.toEqual({ status: 'accepted' });
	});

	it('asks the PC for the conversation and the list again when an answer is still on the card 15 s after it was sent, stops once the card is gone, and does not ask after a rejection', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		let stateRequests = 0;
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.on(Channels.State, () => { stateRequests++; });
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'claude', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 0, messages: [],
			capabilities: { agentActions: true },
			interaction: { kind: 'approval', id: 'toolu_1', title: 'コマンドの実行許可', detail: 'npm test' },
		}));
		await flush();
		requests.length = 0;
		vi.useFakeTimers();
		try {
			const answer = controller.answerAgentApproval('terminal-7', 'toolu_1', 'yes');
			await vi.advanceTimersByTimeAsync(0);
			pcMux.send(Channels.Agent, encode({ t: 'action-result', id: 7, token: 'agent-7', requestId: requests[0]?.requestId, status: 'accepted' }));
			await vi.advanceTimersByTimeAsync(0);
			await expect(answer).resolves.toEqual({ status: 'accepted' });
			requests.length = 0;
			stateRequests = 0;
			// 15 秒たってもカードが残っている: 会話（attach）と一覧（state）を取り直す
			await vi.advanceTimersByTimeAsync(15_000);
			const first = { attaches: requests.filter(request => request.t === 'attach').length, states: stateRequests };
			// PC の今の状態では回答待ちが終わっていた（知らせの差分を取りこぼしていた）
			pcMux.send(Channels.Agent, encode({ t: 'delta', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 0, messages: [], interaction: null }));
			await vi.advanceTimersByTimeAsync(0);
			requests.length = 0;
			await vi.advanceTimersByTimeAsync(70_000);
			const laterAttaches = requests.filter(request => request.t === 'attach').length;
			const cardAfter = latest?.agentChats.get('terminal-7')?.interaction;
			// PC が断った回答では取り直さない（カードは残っていて、押し直せる）
			pcMux.send(Channels.Agent, encode({
				t: 'delta', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 0, messages: [],
				interaction: { kind: 'approval', id: 'toolu_2', title: 'コマンドの実行許可', detail: 'npm run build' },
			}));
			await vi.advanceTimersByTimeAsync(0);
			requests.length = 0;
			const refused = controller.answerAgentApproval('terminal-7', 'toolu_2', 'yes');
			await vi.advanceTimersByTimeAsync(0);
			pcMux.send(Channels.Agent, encode({ t: 'action-result', id: 7, token: 'agent-7', requestId: requests[0]?.requestId, status: 'rejected', code: 'stale-interaction', message: '回答対象の質問または承認要求が変わりました' }));
			await vi.advanceTimersByTimeAsync(0);
			await refused;
			requests.length = 0;
			await vi.advanceTimersByTimeAsync(70_000);
			expect({ first, cardAfter, laterAttaches, afterRejection: requests.filter(request => request.t === 'attach').length })
				.toEqual({ first: { attaches: 1, states: 1 }, cardAfter: undefined, laterAttaches: 0, afterRejection: 0 });
		} finally {
			vi.useRealTimers();
			controller.dispose();
		}
	});

	it('hands over the messages a large delta trimmed, including the old side of the delta itself', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const message = (rev: number) => ({ rev, role: 'user', kind: 'text', text: `m${rev}` });
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'claude', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 500,
			messages: Array.from({ length: 300 }, (_, index) => message(200 + index)), capabilities: { agentActions: true },
		}));
		await flush();
		// 1 回の差分に 600 件（rev 500〜1099）
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 1100,
			messages: Array.from({ length: 600 }, (_, index) => message(500 + index)),
		}));
		await flush();
		const chat = latest?.agentChats.get('terminal-7');
		expect({
			live: [chat?.messages[0]?.rev, chat?.messages.at(-1)?.rev, chat?.messages.length],
			trimmed: [chat?.trimmedByDelta?.epoch, chat?.trimmedByDelta?.messages[0]?.rev, chat?.trimmedByDelta?.messages.at(-1)?.rev, chat?.trimmedByDelta?.messages.length],
			truncated: chat?.truncated,
		}).toEqual({ live: [600, 1099, 500], trimmed: ['e1', 200, 599, 400], truncated: true });
		// 切らなかった次の差分では持ち越さない
		pcMux.send(Channels.Agent, encode({ t: 'delta', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 1100, messages: [], info: { model: 'opus' } }));
		await flush();
		expect(latest?.agentChats.get('terminal-7')?.trimmedByDelta).toBeUndefined();
	});

	it('reads the numbered approval options from the PC and answers with opt:<n> and the label (W2-21)', async () => {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		const requests: Record<string, unknown>[] = [];
		pcMux.on(Channels.Agent, frame => requests.push(JSON.parse(new TextDecoder().decode(frame.payload))));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'claude', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		requests.length = 0;
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'claude', epoch: 'e1', rev: 0, messages: [],
			capabilities: { agentActions: true },
			interaction: {
				kind: 'approval', id: 'approval:e1:0', title: '操作の許可', detail: 'Bash: npm test',
				choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }],
				suggestions: ['Bash(npm test:*)'],
			},
		}));
		await flush();
		expect(latest?.agentChats.get('terminal-7')?.interaction?.suggestions).toEqual(['Bash(npm test:*)']);

		const reply = controller.requestAgentReply('terminal-7', { t: 'approval-options', epoch: 'e1', interactionId: 'approval:e1:0' }, 'approval-options');
		await flush();
		const optionsRequest = requests[0];
		pcMux.send(Channels.Agent, encode({
			t: 'approval-options', id: 7, token: 'agent-7', requestId: optionsRequest?.requestId, interactionId: 'approval:e1:0',
			options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'Yes, and don\'t ask again' }],
		}));
		await expect(reply).resolves.toMatchObject({ options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'Yes, and don\'t ask again' }] });

		const withoutLabel = await controller.answerAgentApproval('terminal-7', 'approval:e1:0', 'opt:2');
		const answer = controller.answerAgentApproval('terminal-7', 'approval:e1:0', 'opt:2', { label: 'Yes, and don\'t ask again', promptHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
		await flush();
		expect({ optionsRequest, withoutLabel, answerRequest: requests[1] }).toEqual({
			optionsRequest: { t: 'approval-options', epoch: 'e1', interactionId: 'approval:e1:0', id: 7, token: 'agent-7', requestId: optionsRequest?.requestId },
			withoutLabel: { status: 'rejected', message: 'この選択肢は送信できません' },
			answerRequest: {
				t: 'action/answerApproval', id: 7, token: 'agent-7', requestId: requests[1]?.requestId,
				epoch: 'e1', interactionId: 'approval:e1:0', choice: 'opt:2', optionLabel: 'Yes, and don\'t ask again', promptHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
			},
		});
		pcMux.send(Channels.Agent, encode({ t: 'action-result', id: 7, token: 'agent-7', requestId: requests[1]?.requestId, status: 'accepted' }));
		await expect(answer).resolves.toEqual({ status: 'accepted' });
	});
});

// --- ターミナル同期プロトコル（epoch/seq/ACK） ---

describe('MobileController agent refresh staleness', () => {
	const APPROVAL = {
		kind: 'approval', id: 'codex:s:approval-1', title: 'コマンドの実行許可', detail: 'git add src/file.ts',
		choices: [{ id: '0', label: '許可', tone: 'approve' }, { id: '1', label: '拒否', tone: 'deny' }],
	};

	async function setup() {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, state => { latest = state; });
		const pcMuxPromise = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxPromise;
		await flush();
		const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));
		pcMux.send(Channels.State, encode(desktopState([{ id: 7, title: 'codex', agentToken: 'agent-7' }])));
		await flush();
		controller.attachAgent('terminal-7');
		await flush();
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'e1', rev: 1,
			messages: [{ rev: 1, role: 'assistant', kind: 'text', text: 'hi' }],
			capabilities: { agentActions: true },
			interaction: APPROVAL,
		}));
		await flush();
		return { controller, pcMux, encode, latestState: () => latest };
	}

	it('keeps the chat visible while marking it stale, and only clears it on a response that carries the interaction', async () => {
		const { controller, pcMux, encode, latestState } = await setup();
		controller.refreshAgent('terminal-7');
		await flush();
		const afterRefresh = latestState()?.agentChats.get('terminal-7');

		// PCは走行中のライブ本文も delta で押し出す。これは `interaction` を運ばず、購読登録が
		// attach の応答生成より先に済むぶん**再attachの応答を追い越す**。ここで印が落ちると、
		// 古い承認カードのまま操作できてしまう（delete をやめた分の退行になる）。
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 1, messages: [],
			live: { phase: 'message', source: 'codex-daemon', startedAt: 10, updatedAt: 20, text: '走行中' },
		}));
		await flush();
		const afterLiveDelta = latestState()?.agentChats.get('terminal-7')?.stale;

		// interaction を伴う delta（attach の応答）でだけ落ちる。
		pcMux.send(Channels.Agent, encode({
			t: 'delta', id: 7, token: 'agent-7', epoch: 'e1', rev: 2,
			messages: [{ rev: 2, role: 'assistant', kind: 'text', text: 'yo' }],
			interaction: APPROVAL,
		}));
		await flush();
		const afterInteractionDelta = latestState()?.agentChats.get('terminal-7')?.stale;

		controller.refreshAgent('terminal-7');
		await flush();
		pcMux.send(Channels.Agent, encode({ t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'e1', rev: 3, messages: [] }));
		await flush();
		const afterSnapshot = latestState()?.agentChats.get('terminal-7')?.stale;

		expect({
			keptChat: afterRefresh !== undefined,
			keptMessages: afterRefresh?.messages.length,
			marked: afterRefresh?.stale,
			survivesLiveDelta: afterLiveDelta,
			clearedByInteractionDelta: afterInteractionDelta,
			clearedBySnapshot: afterSnapshot,
		}).toEqual({
			keptChat: true,
			keptMessages: 1,
			marked: true,
			survivesLiveDelta: true,
			clearedByInteractionDelta: undefined,
			clearedBySnapshot: undefined,
		});
	});

	it('does not mark a chat stale when there is no interaction to protect (old PCs would never clear it)', async () => {
		const { controller, pcMux, encode, latestState } = await setup();
		// interaction を持たない状態にしてから再取得する。
		pcMux.send(Channels.Agent, encode({
			t: 'snapshot', id: 7, token: 'agent-7', agent: 'codex', epoch: 'e1', rev: 4, messages: [],
		}));
		await flush();
		controller.refreshAgent('terminal-7');
		await flush();
		expect(latestState()?.agentChats.get('terminal-7')?.stale).toBeUndefined();
	});
});

describe('MobileController terminal sync protocol', () => {
	async function setup() {
		const mobile = generateIdentity();
		const pc = generateIdentity();
		const pair = new FakePair();
		const creds: PairedCredentials = { relayUrl: 'wss://r', deviceId: 'd', mobileId: 'AAAAAAAAAAAAAAAAAAAAAA', mobileToken: 't', pcPublicKey: pc.publicKey };
		let latest: import('./store.js').StoreState | undefined;
		const controller = new MobileController(mobile, () => pair.client, s => { latest = s; });
		const pcMuxP = drivePc(pair, pc, mobile.publicKey);
		controller.connect(creds);
		pair.fireOpen();
		const pcMux = await pcMuxP;
		await flush();
		const enc = (o: object) => new TextEncoder().encode(JSON.stringify(o));
		pcMux.send(Channels.State, enc(desktopState([{ id: 1, title: 'zsh' }])));
		await flush();
		const pcGot: { t: string; terminalKey?: string; epoch?: number; seq?: number; protocolVersion?: number; desktopEpoch?: string; dataEncoding?: string }[] = [];
		pcMux.on(Channels.Terminal, f => pcGot.push(JSON.parse(new TextDecoder().decode(f.payload))));
		return { controller, pcMux, enc, pcGot, latestState: () => latest };
	}

	it('attaches with epoch, applies snapshot/data in order and acks the snapshot', async () => {
		const { controller, pcMux, enc, pcGot } = await setup();
		const events: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', ev => events.push(ev));
		controller.attachTerminal('terminal-1');
		await flush();
		expect(pcGot[0]!.t).toBe('attach');
		const epoch = pcGot[0]!.epoch!;
		expect(typeof epoch).toBe('number');

		// snapshot（cols/rows/unicode同梱） → 購読者へ届き、即ACKが返る
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'SNAP', snapshot: true, epoch, seq: 1, cols: 120, rows: 40, unicode: '11' }));
		await flush();
		expect(events).toEqual([{ kind: 'snapshot', data: 'SNAP', cols: 120, rows: 40, unicode: '11' }]);
		const ack = pcGot.find(m => m.t === 'ack');
		expect(ack).toMatchObject({ protocolVersion: 4, desktopEpoch: 'desktop-test', terminalKey: 'terminal-1', t: 'ack', epoch, seq: 1 });

		// 連続seqのdataは追記イベントになる
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'abc', epoch, seq: 2 }));
		await flush();
		expect(events[1]).toEqual({ kind: 'data', data: 'abc' });

	});

	it('negotiates and applies binary terminal snapshot and data without changing sync behavior', async () => {
		const { controller, pcMux, pcGot, latestState } = await setup();
		const events: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', ev => events.push(ev));
		controller.attachTerminal('terminal-1');
		await flush();
		const attach = pcGot[0]!;
		expect(attach).toMatchObject({ t: 'attach', dataEncoding: TERMINAL_BINARY_DATA_ENCODING });
		const epoch = attach.epoch!;

		pcMux.send(Channels.Terminal, encodeBinaryTerminalData({ terminalKey: 'terminal-1', epoch, seq: 1, snapshot: true, cols: 120, rows: 40, unicode: '11' }, '\x1b[2J日本語🙂')!);
		await flush();
		expect(events).toEqual([{ kind: 'snapshot', data: '\x1b[2J日本語🙂', cols: 120, rows: 40, unicode: '11' }]);
		expect(screenOf(controller, 'terminal-1')).toBe('\x1b[2J日本語🙂');
		expect(pcGot.find(message => message.t === 'ack')).toMatchObject({ terminalKey: 'terminal-1', epoch, seq: 1 });

		pcMux.send(Channels.Terminal, encodeBinaryTerminalData({ terminalKey: 'terminal-1', epoch, seq: 2 }, '\r\ntail')!);
		await flush();
		expect(events[1]).toEqual({ kind: 'data', data: '\r\ntail' });
		expect(screenOf(controller, 'terminal-1')).toBe('\x1b[2J日本語🙂\r\ntail');

		const malformed = encodeBinaryTerminalData({ terminalKey: 'terminal-1', epoch, seq: 3 }, 'ignored')!.slice();
		new DataView(malformed.buffer).setUint32(8, 100, false);
		pcMux.send(Channels.Terminal, malformed);
		await flush();
		expect(events).toHaveLength(2);
		expect(screenOf(controller, 'terminal-1')).toBe('\x1b[2J日本語🙂\r\ntail');
	});

	it('discards frames from a stale epoch and pre-snapshot data', async () => {
		const { controller, pcMux, enc, pcGot, latestState } = await setup();
		const events: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', ev => events.push(ev));
		controller.attachTerminal('terminal-1');
		await flush();
		const epoch1 = pcGot[0]!.epoch!;
		// snapshot前に届いたライブdataは捨てられる（snapshotに反映済みのため）
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'early', epoch: epoch1, seq: 1 }));
		await flush();
		expect(events).toEqual([]);
		// 再attach（新epoch）後、旧epochのsnapshotは捨てられる
		controller.attachTerminal('terminal-1');
		await flush();
		const epoch2 = pcGot.filter(m => m.t === 'attach')[1]!.epoch!;
		expect(epoch2).toBeGreaterThan(epoch1);
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'stale', snapshot: true, epoch: epoch1, seq: 2 }));
		await flush();
		expect(events).toEqual([]);
		expect(screenOf(controller, 'terminal-1')).toBeUndefined();
		// 新epochのsnapshotは適用される
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'fresh', snapshot: true, epoch: epoch2, seq: 1 }));
		await flush();
		expect(events).toEqual([{ kind: 'snapshot', data: 'fresh' }]);
		pcMux.send(Channels.Terminal, enc({ t: 'exit', terminalKey: 'terminal-1', epoch: epoch1 }));
		await flush();
		expect(events).toEqual([{ kind: 'snapshot', data: 'fresh' }]);
		expect(screenOf(controller, 'terminal-1')).toBe('fresh');
	});

	it('re-attaches with a new epoch when a seq gap is detected', async () => {
		const { controller, pcMux, enc, pcGot } = await setup();
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachTerminal('terminal-1');
		await flush();
		const epoch = pcGot[0]!.epoch!;
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'SNAP', snapshot: true, epoch, seq: 1 }));
		await flush();
		// seq=3（=2を取りこぼした）→ 新epochで自動再attach
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'x', epoch, seq: 3 }));
		await flush();
		const attaches = pcGot.filter(m => m.t === 'attach');
		expect(attaches.length).toBe(2);
		expect(attaches[1]!.epoch!).toBeGreaterThan(epoch);
	});

	it('acks after receiving the ack-threshold worth of data', async () => {
		const { controller, pcMux, enc, pcGot } = await setup();
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachTerminal('terminal-1');
		await flush();
		const epoch = pcGot[0]!.epoch!;
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'S', snapshot: true, epoch, seq: 1 }));
		await flush();
		const acksAfterSnapshot = pcGot.filter(m => m.t === 'ack').length;
		// 5000文字未満ではACKしない
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'a'.repeat(4000), epoch, seq: 2 }));
		await flush();
		expect(pcGot.filter(m => m.t === 'ack').length).toBe(acksAfterSnapshot);
		// 閾値を超えたらACK（受信済み最終seqを載せる）
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'b'.repeat(2000), epoch, seq: 3 }));
		await flush();
		const acks = pcGot.filter(m => m.t === 'ack');
		expect(acks.length).toBe(acksAfterSnapshot + 1);
		expect(acks[acks.length - 1]!.seq).toBe(3);
	});

	it('replays the snapshot cache to late subscribers', async () => {
		const { controller, pcMux, enc, pcGot } = await setup();
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachTerminal('terminal-1');
		await flush();
		const epoch = pcGot[0]!.epoch!;
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'SNAP', snapshot: true, epoch, seq: 1, cols: 80, rows: 24 }));
		pcMux.send(Channels.Terminal, enc({ t: 'data', terminalKey: 'terminal-1', data: 'tail', epoch, seq: 2 }));
		await flush();
		// 後から購読したリスナーにも snapshot→data の順でキャッシュが再生される
		const late: import('./store.js').TermStreamEvent[] = [];
		controller.subscribeTerminal('terminal-1', ev => late.push(ev));
		expect(late).toEqual([
			{ kind: 'snapshot', data: 'SNAP', cols: 80, rows: 24 },
			{ kind: 'data', data: 'tail' },
		]);
	});

	it('declares the viewport only to attached terminals, not to hidden views that keep their subscription', async () => {
		const { controller, pcGot } = await setup();
		// 隠したペイン: 表示はストリームを購読したまま、PC の購読は解いている
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachTerminal('terminal-1');
		await flush();
		controller.detachTerminal('terminal-1');
		await flush();
		controller.setTerminalViewport({ cols: 40, rows: 20 });
		await flush();
		const whileHidden = pcGot.filter(message => message.t === 'viewport').length;
		// 出し直した: attach に寸法が載り、その後の申告も届く
		controller.attachTerminal('terminal-1');
		controller.setTerminalViewport({ cols: 41, rows: 20 });
		await flush();
		controller.disconnect();
		const attach = pcGot.filter(message => message.t === 'attach').at(-1) as { viewCols?: number } | undefined;
		expect({ whileHidden, attachCols: attach?.viewCols, afterShown: pcGot.filter(message => message.t === 'viewport').length }).toEqual({ whileHidden: 0, attachCols: 40, afterShown: 1 });
	});

	it('ignores terminal frames without terminalKey and sync metadata', async () => {
		const { controller, pcMux, enc, latestState } = await setup();
		controller.subscribeTerminal('terminal-1', () => { });
		controller.attachTerminal('terminal-1');
		await flush();
		pcMux.send(Channels.Terminal, enc({ t: 'data', id: 1, data: 'legacy', snapshot: true }));
		await flush();
		expect(screenOf(controller, 'terminal-1')).toBeUndefined();
	});
});
