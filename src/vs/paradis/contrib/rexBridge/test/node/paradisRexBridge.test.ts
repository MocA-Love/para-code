/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Rex ブリッジを、Unix ソケットで待つ偽の Rex（制御とデータの WebSocket）に向けて動かす。
// 本物の Rex の取り決め（hello / welcome / request / response / event、データの HELLO / WELCOME と GHOSTSNP）を真似る。

import assert from 'assert';
import type * as http from 'http';
import { tmpdir } from 'os';
import { promises as fs } from 'fs';
import { join } from '../../../../../base/common/path.js';
import type * as wsTypes from 'ws';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisParseRexServerMessage, paradisRexPaneKey, ParadisRexServerMessage } from '../../common/paradisRexProtocol.js';
import { IParadisRexBridgeAgentHost, ParadisRexBridge } from '../../node/paradisRexBridge.js';
import { ParadisRexAgentPanes, type IParadisRexAgentPaneEntry } from '../../node/paradisRexAgentPanes.js';

const SESSION = 'session:01a28921-8d77-7616-a169-886a721b07fb';
const BLOCK = 'block:01a28921-8d77-7a6b-a8a5-054e9765bc9f';
const PANE = paradisRexPaneKey('local', BLOCK);
const NONCE = BigInt('16691901261865071229');

/** 偽の Rex。受けた要求を `calls` に残し、データ接続へ出力を流せる。 */
class FakeRex {
	readonly calls: { method: string; payload: Record<string, unknown>; client: string }[] = [];
	/** ブロックの持ち主（Rex の `client.id`）と寸法。 */
	owner: string | undefined;
	size = { columns: 120, rows: 30 };
	/** 列に並んだままのクライアント（Mac の Rex.app）。Para Code が手放すと持ち主に戻る。 */
	queued: string | undefined;
	private readonly desired = new Map<string, { columns: number; rows: number }>();
	private clientCount = 0;
	private server!: http.Server;
	private wss: wsTypes.WebSocketServer | undefined;
	private readonly controls = new Set<wsTypes.WebSocket>();
	private data: wsTypes.WebSocket | undefined;
	/** 開いているデータ接続の数。 */
	openData = 0;
	/** 返事を遅らせるメソッド（ms）。 */
	readonly delays = new Map<string, number>();
	screen = '\x1b[31mhello\x1b[0m\r\n$ ';
	/** `com.superlogical.terminal.process` の `foreground`。 */
	foreground: unknown = { pid: 4000, name: 'zsh', path: '/bin/zsh', argv0: '-zsh', cwd: '/w' };

	constructor(readonly socketPath: string) { }

	async start(): Promise<void> {
		const { createServer } = await import('http');
		this.server = createServer();
		const { WebSocketServer } = await import('ws');
		this.wss = new WebSocketServer({ noServer: true });
		this.server.on('upgrade', (request, socket, head) => {
			this.wss!.handleUpgrade(request, socket, head, ws => request.url === '/api/data' ? this.onData(ws) : this.onControl(ws));
		});
		await new Promise<void>(resolve => this.server.listen(this.socketPath, resolve));
	}

	private onControl(ws: wsTypes.WebSocket): void {
		this.controls.add(ws);
		const client = `client:${++this.clientCount}`;
		ws.on('close', () => {
			this.controls.delete(ws);
			// 切れた接続の持ち主は外れる（列は真似ない）
			if (this.owner === client) {
				this.owner = undefined;
			}
		});
		ws.on('message', raw => {
			const message = JSON.parse(raw.toString()) as { type: string; id: string; method: string; payload?: Record<string, unknown> };
			if (message.type === 'hello') {
				ws.send(JSON.stringify({ type: 'welcome', protocol: 'rex.control.v1', limits: { max_message_bytes: 1_048_576 }, client: { id: client, reconnect_token: 'x' }, api_server_revision: 31 }));
				return;
			}
			this.calls.push({ method: message.method, payload: message.payload ?? {}, client });
			notifyWaiters();
			const payload = this.answer(message.method, message.payload ?? {}, client);
			const reply = () => ws.send(JSON.stringify({ type: 'response', id: message.id, seq: 0, payload }));
			const delay = this.delays.get(message.method);
			if (delay === undefined) {
				reply();
			} else {
				setTimeout(reply, delay);
			}
		});
	}

	/** 別のクライアント（Mac の Rex.app の代わり）が持ち主になる。 */
	takeOver(client: string, size: { columns: number; rows: number }): void {
		if (this.owner === client) {
			// 本物と同じく、持ち主のままの take では出来事が出ない
			this.resizeTo(size);
			return;
		}
		this.setOwner(client, 'take');
		this.resizeTo(size);
	}

	private setOwner(owner: string | undefined, reason: string): void {
		const previous = this.owner;
		this.owner = owner;
		this.event({ type: 'session_event', payload: { session_id: SESSION, event: { type: 'block_owner_changed', payload: { block_id: BLOCK, ...(owner !== undefined ? { owner } : {}), ...(previous !== undefined ? { previous } : {}), reason } } } });
	}

	private resizeTo(size: { columns: number; rows: number }): void {
		this.size = size;
		this.data?.send(Buffer.from(`\x1b_rex1;${NONCE};{"type":"resize","cols":${size.columns},"rows":${size.rows},"owner":null}\x1b\\`));
	}

	private answer(method: string, payload: Record<string, unknown>, client: string): unknown {
		switch (method) {
			case 'block.method': {
				const args = payload.args as { columns?: number; rows?: number };
				if (payload.method === 'size') {
					return { ...this.size, owner: this.owner ?? null, desired: [] };
				}
				if (payload.method === 'resize') {
					// 持ち主でない間は「望んだ寸法」に控え、持ち主になった時点で効く
					this.desired.set(client, { columns: args.columns!, rows: args.rows! });
					if (this.owner === undefined || this.owner === client) {
						this.resizeTo({ columns: args.columns!, rows: args.rows! });
					}
				}
				return {};
			}
			case 'session.own_block':
				// 本物と同じく、出来事が応答より先に届く
				this.setOwner(client, 'take');
				if (this.desired.has(client)) {
					this.resizeTo(this.desired.get(client)!);
				}
				return { blocks: [{ block_id: BLOCK, owner: client }] };
			case 'session.disown_block':
				if (this.owner === client) {
					this.setOwner(this.queued, 'disown');
					if (this.queued !== undefined && this.desired.has(this.queued)) {
						this.resizeTo(this.desired.get(this.queued)!);
					}
				}
				return { blocks: [{ block_id: BLOCK, ...(this.owner !== undefined ? { owner: this.owner } : {}) }] };
			case 'client.list': return { clients: [{ client_id: 'client:mac', info: { kind: 'app', platform: 'macos' } }, { client_id: 'client:ipad-rex', info: { kind: 'app', platform: 'ios' } }] };
			case 'session.bootstrap': return { client_id: 'client:1', attach_all: { sessions: [{ session_id: SESSION, label: 'work' }] } };
			case 'server.version': return { rex_version: '1.0.1' };
			case 'session.view': return {
				revision: 1, label: 'work', active_window_id: 'window:1',
				windows: [{ window_id: 'window:1', label: 'editor', focused_block_id: BLOCK, layers: [{ kind: 'tiled', blocks: [{ block_id: BLOCK, label: 'shell', creator_name: 'com.superlogical.terminal' }] }] }],
			};
			case 'session.list_blocks': return { blocks: [{ block_id: BLOCK, label: 'shell', creator_name: 'com.superlogical.terminal', placement: 'placed' }] };
			case 'data.connect': return { ticket: 'AAECAwQFBgcICQoLDA0ODw', expires_in_ms: 60_000 };
			case 'com.superlogical.terminal.format': return { content: this.screen };
			case 'com.superlogical.terminal.write': return { bytes_written: 1 };
			case 'com.superlogical.terminal.process': return { foreground: this.foreground };
			default: return {};
		}
	}

	private onData(ws: wsTypes.WebSocket): void {
		this.openData++;
		notifyWaiters();
		ws.on('close', () => {
			this.openData--;
			notifyWaiters();
		});
		ws.once('message', raw => {
			const hello = raw as Buffer;
			assert.strictEqual(hello[0], 0x01);
			this.data = ws;
			const welcome = Buffer.alloc(32);
			welcome[0] = 0x81;
			welcome.writeUInt32LE(60_000, 20);
			welcome.writeBigUInt64LE(NONCE, 24);
			ws.send(welcome);
			// 先頭は GHOSTSNP（中身は読まれない）、続いて寸法の知らせ
			const record = Buffer.alloc(10 + 4);
			record.writeUInt16LE(1, 0);
			record.writeUInt32LE(4, 2);
			const finish = Buffer.alloc(10);
			finish.writeUInt16LE(6, 0);
			ws.send(Buffer.concat([Buffer.from('GHOSTSNP'), Buffer.from([1, 0]), record, finish, Buffer.from(`\x1b_rex1;${NONCE};{"type":"resize","cols":40,"rows":5,"owner":null}\x1b\\`)]));
		});
	}

	output(text: string): void {
		this.data?.send(Buffer.from(text));
	}

	event(payload: unknown): void {
		for (const ws of this.controls) {
			ws.send(JSON.stringify({ type: 'event', seq: 1, payload }));
		}
	}

	async stop(): Promise<void> {
		for (const ws of this.controls) {
			ws.terminate();
		}
		this.data?.terminate();
		this.wss?.close();
		await new Promise<void>(resolve => this.server.close(() => resolve()));
	}
}

interface IReceived {
	readonly json: ParadisRexServerMessage[];
	readonly data: { epoch: number; seq: number; snapshot: boolean; data: string; cols?: number; rows?: number }[];
}

/** PTD（terminal-binary-v1）を読む。 */
function decodeData(payload: Uint8Array): IReceived['data'][number] | undefined {
	if (payload[0] !== 0x50 || payload[1] !== 0x54 || payload[2] !== 0x44) {
		return undefined;
	}
	const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
	const metadataLength = view.getUint16(6, false);
	const metadata = JSON.parse(new TextDecoder().decode(payload.subarray(12, 12 + metadataLength))) as { terminalKey: string; epoch: number; seq: number; snapshot?: boolean; cols?: number; rows?: number };
	assert.strictEqual(metadata.terminalKey, PANE);
	return { epoch: metadata.epoch, seq: metadata.seq, snapshot: metadata.snapshot === true, data: new TextDecoder().decode(payload.subarray(12 + metadataLength)), ...(metadata.cols !== undefined ? { cols: metadata.cols, rows: metadata.rows } : {}) };
}

/** 届いたメッセージを見張り、`read` が値を返したら解決する（届くたびに確かめる。時計で回さない）。 */
const waiters = new Set<() => void>();
function notifyWaiters(): void {
	for (const waiter of [...waiters]) {
		waiter();
	}
}

function until<T>(read: () => T | undefined, what: string, timeoutMs = 5_000): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const check = () => {
			const value = read();
			if (value !== undefined) {
				waiters.delete(check);
				clearTimeout(timer);
				resolve(value);
			}
		};
		const timer = setTimeout(() => {
			waiters.delete(check);
			reject(new Error(`timed out waiting for ${what}`));
		}, timeoutMs);
		waiters.add(check);
		check();
	});
}

suite('ParadisRexBridge', function () {
	this.timeout(20_000);
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let rex: FakeRex;
	let socketPath: string;

	setup(async () => {
		// macOS の Unix ソケットのパスは 104 バイトまで。短い場所に置く
		socketPath = join(process.platform === 'darwin' ? '/tmp' : tmpdir(), `prx-${process.pid}-${Date.now()}.sock`);
		rex = new FakeRex(socketPath);
		await rex.start();
	});

	teardown(async () => {
		await rex.stop();
		await fs.rm(socketPath, { force: true });
	});

	function createBridge(settings: { enabled: unknown; devices: unknown; fit?: unknown }, fitDisconnectGraceMs = 20) {
		const received = new Map<string, IReceived>();
		const changed = store.add(new Emitter<void>());
		const backgrounded = new Set<string>();
		const bridge = store.add(new ParadisRexBridge({
			isBackgrounded: mobileId => backgrounded.has(mobileId),
			fitDisconnectGraceMs,
			send: (mobileId, payload) => {
				let entry = received.get(mobileId);
				if (entry === undefined) {
					entry = { json: [], data: [] };
					received.set(mobileId, entry);
				}
				const data = decodeData(payload);
				if (data !== undefined) {
					entry.data.push(data);
				} else {
					const message = paradisParseRexServerMessage(JSON.parse(new TextDecoder().decode(payload)));
					assert.ok(message, 'PC sent a message the app cannot read');
					entry.json.push(message);
				}
				notifyWaiters();
			},
			readSettings: () => settings,
			onDidChangeSettings: changed.event,
			clientVersion: 'test',
			warn: () => { },
			socketPath,
		}));
		const of = (mobileId: string): IReceived => received.get(mobileId) ?? { json: [], data: [] };
		return { bridge, of, changed, settings, backgrounded };
	}

	test('一覧・開く・初期画面・出力・入力・見るだけ・古い epoch・連携のオフ', async () => {
		const { bridge, of, changed, settings } = createBridge({ enabled: true, devices: { phone: 'input', other: 'view' } });
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		const list = await until(() => of('phone').json.find(m => m.t === 'rex-list' && m.status === 'ok' && m.hosts[0]?.sessions.length === 1), 'list');
		assert.deepStrictEqual(list, {
			t: 'rex-list', rev: list.t === 'rex-list' ? list.rev : 0, status: 'ok', access: 'input', rexVersion: '1.0.1',
			hosts: [{ hostId: 'local', label: '', sessions: [{ sessionId: SESSION, label: 'work', windows: [{ windowId: 'window:1', label: 'editor', active: true, panes: [{ pane: PANE, blockId: BLOCK, label: 'shell', focused: true }] }] }] }],
		});
		// 見ていない端末・許可の無い端末
		bridge.handleInbound('stranger', { t: 'rex-watch', on: true });
		await until(() => of('stranger').json.find(m => m.t === 'rex-list'), 'denied list');

		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 7, dataEncoding: 'terminal-binary-v1' });
		const opened = await until(() => of('phone').json.find(m => m.t === 'rex-opened'), 'opened');
		const snapshot = await until(() => of('phone').data.find(d => d.snapshot), 'snapshot');
		rex.output('world\x1b_rex1;1;{"type":"resize","cols":2,"rows":2}\x1b\\');
		const live = await until(() => of('phone').data.find(d => !d.snapshot && d.data.includes('world')), 'live output');

		// 入力: 名前付きのキー・文字・貼り付け
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 7, id: 'k1', key: { name: 'up' } });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 7, id: 't1', text: '日本語' });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 7, id: 'p1', paste: 'a\nb' });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 6, id: 'old', text: 'x' });
		await until(() => of('phone').json.filter(m => m.t === 'rex-input-result').length === 4 ? true : undefined, 'input results');

		// 見るだけにすると入力は断る
		settings.devices = { phone: 'view' };
		changed.fire();
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 7, id: 'ro', text: 'y' });
		await until(() => of('phone').json.find(m => m.t === 'rex-input-result' && m.id === 'ro'), 'read-only');

		// 連携をオフにすると配信は止まり、一覧は off
		settings.enabled = false;
		changed.fire();
		await until(() => of('phone').json.find(m => m.t === 'rex-closed'), 'closed');
		await until(() => of('phone').json.find(m => m.t === 'rex-list' && m.status === 'off'), 'off list');

		const inputCalls = rex.calls.filter(call => call.method === 'block.event' || call.method === 'com.superlogical.terminal.write').map(call => {
			const event = call.payload.event as { type: string; payload: { key?: string; text?: string } } | undefined;
			return event !== undefined ? [event.type, event.payload.key ?? event.payload.text] : ['write', (call.payload.args as { data: string }).data];
		});
		assert.deepStrictEqual({
			// 同じ様子の一覧が続けて届くことがある（接続の直後の送り直しと重なったとき）。様子の移り変わりだけを見る
			stranger: of('stranger').json.map(m => m.t === 'rex-list' ? [m.status, m.hosts.length] : m.t).filter((item, index, all) => index === 0 || JSON.stringify(item) !== JSON.stringify(all[index - 1])),
			opened,
			snapshotHasScreen: snapshot.data.includes('hello') && snapshot.seq === 1 && snapshot.epoch === 7,
			snapshotSize: [snapshot.cols, snapshot.rows],
			// nonce の違う Rex の知らせはプログラムの出力
			live: [live.epoch, live.seq > snapshot.seq, live.data.startsWith('world')],
			inputs: of('phone').json.filter(m => m.t === 'rex-input-result').map(m => m.t === 'rex-input-result' ? [m.id, m.ok, m.code] : undefined),
			inputCalls,
			closed: of('phone').json.find(m => m.t === 'rex-closed'),
			// 「スマホの大きさに合わせる」がオフなら、見ている間も持ち主・寸法・フォーカスを変えない
			neverOwnedOrResized: rex.calls.some(call => call.method === 'session.own_block' || call.method === 'com.superlogical.terminal.resize' || (call.method === 'block.method' && call.payload.method === 'resize') || call.method.startsWith('session.focus')),
		}, {
			// 連携をオフにしたら、見ている端末には許可に関わらず off を送る
			stranger: [['denied', 0], ['off', 0]],
			opened: { t: 'rex-opened', pane: PANE, epoch: 7, access: 'input', cols: 40, rows: 5 },
			snapshotHasScreen: true,
			snapshotSize: [40, 5],
			live: [7, true, true],
			inputs: [['old', false, 'stale'], ['k1', true, undefined], ['t1', true, undefined], ['p1', true, undefined], ['ro', false, 'read-only']],
			inputCalls: [['key', 'arrow_up'], ['write', '日本語'], ['paste', 'a\nb']],
			closed: { t: 'rex-closed', pane: PANE, epoch: 7, reason: 'revoked' },
			neverOwnedOrResized: false,
		});
	});

	test('Rex でペインが閉じたら知らせる', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' } });
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		await until(() => of('phone').json.find(m => m.t === 'rex-list' && m.status === 'ok'), 'list');
		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 1, dataEncoding: 'terminal-binary-v1' });
		await until(() => of('phone').data.find(d => d.snapshot), 'snapshot');
		rex.event({ type: 'session_event', payload: { session_id: SESSION, event: { type: 'block_closed', payload: { block_id: BLOCK, reason: 'exit' } } } });
		assert.deepStrictEqual(await until(() => of('phone').json.find(m => m.t === 'rex-closed'), 'closed'), { t: 'rex-closed', pane: PANE, epoch: 1, reason: 'closed' });
	});

	test('開いてすぐ閉じたら、データ接続も初期画面も残らない', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' } });
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		await until(() => of('phone').json.find(m => m.t === 'rex-list' && m.status === 'ok'), 'list');
		// format の返事を遅らせ、揃えている最中に閉じる
		rex.delays.set('com.superlogical.terminal.format', 300);
		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 1, dataEncoding: 'terminal-binary-v1' });
		await until(() => rex.openData === 1 ? true : undefined, 'data connection');
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		const closedData = await until(() => rex.openData === 0 ? true : undefined, 'data connection closed');
		// 遅れた format の返事が来ても、ミラーも初期画面も作らない
		await new Promise(resolve => setTimeout(resolve, 400));
		assert.deepStrictEqual({ closedData, data: of('phone').data.length, opened: of('phone').json.filter(m => m.t === 'rex-opened').length }, { closedData: true, data: 0, opened: 0 });
	});

	test('待っている入力は、送る直前に epoch と権限を確かめ直す。権限を変えても出力は止まらない', async () => {
		const { bridge, of, changed, settings } = createBridge({ enabled: true, devices: { phone: 'input' } });
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		await until(() => of('phone').json.find(m => m.t === 'rex-list' && m.status === 'ok'), 'list');
		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 1, dataEncoding: 'terminal-binary-v1' });
		await until(() => of('phone').data.find(d => d.snapshot && d.epoch === 1), 'snapshot');
		rex.delays.set('block.event', 200);
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'slow', key: { name: 'enter' } });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'queued-epoch', text: 'a' });
		// 待っている間に開き直す
		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 2, dataEncoding: 'terminal-binary-v1' });
		await until(() => of('phone').json.find(m => m.t === 'rex-input-result' && m.id === 'queued-epoch'), 'queued epoch');
		await until(() => of('phone').data.find(d => d.snapshot && d.epoch === 2), 'snapshot 2');
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 2, id: 'slow2', key: { name: 'enter' } });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 2, id: 'queued-access', text: 'b' });
		// slow2 が Rex に届いて待っている間に、見るだけにする
		await until(() => rex.calls.filter(call => call.method === 'block.event').length === 2 ? true : undefined, 'slow2 sent');
		settings.devices = { phone: 'view' };
		changed.fire();
		await until(() => of('phone').json.find(m => m.t === 'rex-input-result' && m.id === 'queued-access'), 'queued access');
		rex.output('after-downgrade');
		await until(() => of('phone').data.find(d => !d.snapshot && d.epoch === 2 && d.data.includes('after-downgrade')), 'output after downgrade');
		const results = of('phone').json.filter(m => m.t === 'rex-input-result').map(m => m.t === 'rex-input-result' ? [m.id, m.ok, m.code] : undefined);
		assert.deepStrictEqual({
			results,
			written: rex.calls.filter(call => call.method === 'com.superlogical.terminal.write').length,
		}, {
			results: [['slow', true, undefined], ['queued-epoch', false, 'stale'], ['slow2', true, undefined], ['queued-access', false, 'read-only']],
			written: 0,
		});
	});

	test('ペアリングを外した端末は、許可が残っていても見せず、許可を設定から消す', async () => {
		const paired = new Set(['phone', 'pad']);
		const settings: { enabled: unknown; devices: unknown } = { enabled: true, devices: { phone: 'input', pad: 'view', gone: 'view' } };
		const written: unknown[] = [];
		const changed = store.add(new Emitter<void>());
		const lists = new Map<string, string[]>();
		const bridge = store.add(new ParadisRexBridge({
			send: (mobileId, payload) => {
				const message = paradisParseRexServerMessage(JSON.parse(new TextDecoder().decode(payload)));
				if (message?.t === 'rex-list') {
					lists.set(mobileId, [...(lists.get(mobileId) ?? []), message.status]);
				}
				notifyWaiters();
			},
			readSettings: () => settings,
			onDidChangeSettings: changed.event,
			clientVersion: 'test',
			warn: () => { },
			socketPath,
			isPaired: mobileId => paired.has(mobileId),
			writeDevices: async devices => {
				written.push(devices);
				settings.devices = devices;
				changed.fire();
			},
		}));
		// 設定に許可があっても、ペアリングの無い端末には見せない
		bridge.handleInbound('gone', { t: 'rex-watch', on: true });
		await until(() => lists.get('gone'), 'gone list');
		await bridge.forgetUnpairedDevices();
		// pad のペアリングを外す
		paired.delete('pad');
		await bridge.forgetUnpairedDevices();
		bridge.handleInbound('pad', { t: 'rex-watch', on: true });
		await until(() => lists.get('pad'), 'pad list');
		// 外す端末が無ければ書かない
		await bridge.forgetUnpairedDevices();
		assert.deepStrictEqual({ gone: lists.get('gone'), pad: lists.get('pad'), written }, {
			gone: ['denied'],
			pad: ['denied'],
			written: [{ phone: 'input', pad: 'view' }, { phone: 'input' }],
		});
	});

	/** Para Code が Rex に呼んだ、持ち主と寸法の操作（読み取りの size は除く）。 */
	function fitCalls(since = 0): string[] {
		return rex.calls.flatMap(call => {
			if (call.method === 'block.method' && call.payload.method === 'resize') {
				const args = call.payload.args as { columns: number; rows: number };
				return [`resize ${args.columns}x${args.rows}`];
			}
			if (call.method === 'session.own_block') {
				return [`take ${(call.payload.block_ids as string[]).join(',')}`];
			}
			if (call.method === 'session.disown_block') {
				return [`disown ${(call.payload.block_ids as string[]).join(',')}`];
			}
			return call.method === 'session.detach' ? ['detach'] : [];
		}).slice(since);
	}

	function fitStates(of: (mobileId: string) => IReceived, mobileId: string): unknown[] {
		return of(mobileId).json.filter(m => m.t === 'rex-fit-state').map(m => m.t === 'rex-fit-state' ? [m.holder, m.cols, m.rows, m.reason].filter(v => v !== undefined).join(' ') : undefined);
	}

	async function openPane(bridge: ParadisRexBridge, of: (mobileId: string) => IReceived, mobileId: string, epoch: number): Promise<void> {
		bridge.handleInbound(mobileId, { t: 'rex-watch', on: true });
		await until(() => of(mobileId).json.find(m => m.t === 'rex-list' && m.status === 'ok'), `${mobileId} list`);
		bridge.handleInbound(mobileId, { t: 'rex-open', pane: PANE, epoch, dataEncoding: 'terminal-binary-v1' });
		await until(() => of(mobileId).data.find(d => d.snapshot && d.epoch === epoch), `${mobileId} snapshot`);
	}

	test('スマホの大きさに合わせる: 持ち主になって合わせ、Mac に取られたら譲り、閉じたら元の大きさに戻して手放す', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input', viewer: 'view' }, fit: true });
		await openPane(bridge, of, 'phone', 1);
		const list = of('phone').json.find(m => m.t === 'rex-list' && m.status === 'ok');

		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 1 ? true : undefined, 'fitted');
		// 合わせた寸法の画面を取り直して送る
		const resized = await until(() => of('phone').data.find(d => d.snapshot && d.cols === 50 && d.rows === 20), 'resized snapshot');
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 60, rows: 22 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'refitted');
		const afterFit = fitCalls();

		// Mac の Rex.app が取り戻した: 取り返さず、列から抜け、Mac で操作中と知らせる
		rex.takeOver('client:mac', { columns: 120, rows: 30 });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'yielded');
		await until(() => fitCalls(afterFit.length).length === 1 ? true : undefined, 'left the queue');
		const afterYield = fitCalls();
		// 手放し終えた後（譲った印だけが残る）の回転でも取り返さない
		await new Promise(resolve => setTimeout(resolve, 100));
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 70, rows: 25 });
		await until(() => fitStates(of, 'phone').length === 4 ? true : undefined, 'still yielded');
		// 利用者が選び直したら取り直す（Mac の今の寸法を戻す先として控える）
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 70, rows: 25, takeover: true });
		await until(() => fitStates(of, 'phone').length === 5 ? true : undefined, 'taken over');
		// 見るだけの端末は合わせられない
		await openPane(bridge, of, 'viewer', 3);
		bridge.handleInbound('viewer', { t: 'rex-fit', pane: PANE, epoch: 3, cols: 40, rows: 10 });
		await until(() => fitStates(of, 'viewer').length === 1 ? true : undefined, 'viewer refused');
		bridge.handleInbound('viewer', { t: 'rex-close', pane: PANE });

		const beforeClose = fitCalls().length;
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		await until(() => fitCalls(beforeClose).includes('detach') ? true : undefined, 'detached');

		assert.deepStrictEqual({
			listFit: list?.t === 'rex-list' ? list.fit : undefined,
			resized: [resized.cols, resized.rows],
			afterFit,
			yieldCalls: afterYield.slice(afterFit.length),
			phone: fitStates(of, 'phone'),
			viewer: fitStates(of, 'viewer'),
			// 閉じたら元の寸法（Mac の 120×30）へ戻してから手放し、その後でセッションから離れる
			close: fitCalls(beforeClose),
			owner: rex.owner,
			size: rex.size,
		}, {
			listFit: true,
			resized: [50, 20],
			afterFit: [`resize 50x20`, `take ${BLOCK}`, `resize 60x22`],
			yieldCalls: [`disown ${BLOCK}`],
			phone: ['self 50 20', 'self 60 22', 'mac', 'mac', 'self 70 25'],
			viewer: ['none read-only'],
			close: ['resize 120x30', `disown ${BLOCK}`, 'detach'],
			owner: undefined,
			size: { columns: 120, rows: 30 },
		});
	});

	test('スマホの大きさに合わせる: 後から合わせた端末を優先し、切れた端末の分は元に戻す。設定がオフなら合わせない', async () => {
		const { bridge, of, changed, settings } = createBridge({ enabled: true, devices: { phone: 'input', pad: 'input' }, fit: true });
		await openPane(bridge, of, 'phone', 1);
		await openPane(bridge, of, 'pad', 1);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 1 ? true : undefined, 'phone fitted');
		bridge.handleInbound('pad', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 100, rows: 40 });
		await until(() => fitStates(of, 'pad').length === 1 ? true : undefined, 'pad fitted');
		// 裏へ行った・切れた端末は手放す（pad が合わせているので phone の分は何もしない）
		bridge.releaseFitsOf('phone');
		const beforeDrop = fitCalls().length;
		bridge.dropMobile('pad');
		await until(() => fitCalls(beforeDrop).includes(`disown ${BLOCK}`) ? true : undefined, 'pad released');
		const dropped = fitCalls(beforeDrop);

		// 設定をオフにすると、合わせている分を戻して手放し、一覧から fit が消える
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20, takeover: true });
		await until(() => fitStates(of, 'phone').length === 4 ? true : undefined, 'phone refitted');
		const beforeOff = fitCalls().length;
		settings.fit = false;
		changed.fire();
		await until(() => fitStates(of, 'phone').length === 5 ? true : undefined, 'off state');
		await until(() => fitCalls(beforeOff).includes(`disown ${BLOCK}`) ? true : undefined, 'released by setting');
		const lastList = await until(() => {
			const lists = of('phone').json.filter(m => m.t === 'rex-list');
			const last = lists[lists.length - 1];
			return last?.t === 'rex-list' && last.fit === undefined ? last : undefined;
		}, 'list without fit');
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 6 ? true : undefined, 'off reply');
		assert.deepStrictEqual({
			phone: fitStates(of, 'phone'),
			pad: fitStates(of, 'pad'),
			dropped,
			off: fitCalls(beforeOff),
			lastListFit: lastList.fit,
			size: rex.size,
		}, {
			// pad に譲り、pad が抜けたら譲った印が外れる。選び直して取り直し、設定をオフにしたら off
			phone: ['self 50 20', 'device', 'none', 'self 50 20', 'none off', 'none off'],
			pad: ['self 100 40'],
			dropped: ['resize 120x30', `disown ${BLOCK}`],
			off: ['resize 120x30', `disown ${BLOCK}`],
			lastListFit: undefined,
			size: { columns: 120, rows: 30 },
		});
	});

	test('スマホの大きさに合わせる: 裏へ行ったら手放し、その間に Mac が取ったら寸法の知らせでは取り返さず、アプリが前面に戻ったら合わせ直す', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await openPane(bridge, of, 'phone', 1);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 1 ? true : undefined, 'fitted');
		const before = fitCalls().length;
		bridge.releaseFitsOf('phone');
		await until(() => fitCalls(before).includes(`disown ${BLOCK}`) ? true : undefined, 'released in background');
		const background = fitCalls(before);
		// 裏にいる間に Mac の Rex.app が取る
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded while parked');
		// 裏のまま寸法だけが届いても取り返さない
		const beforeResume = fitCalls().length;
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'still yielded');
		const refused = fitCalls(beforeResume);
		// もう一度裏へ行き、前面に戻った。見直したスマホの大きさにする
		bridge.releaseFitsOf('phone');
		bridge.resumeFitsOf('phone');
		await until(() => fitStates(of, 'phone').length === 4 ? true : undefined, 'resumed');
		// 裏へ行っていないのに呼ばれても何もしない
		const afterResume = fitCalls().length;
		bridge.resumeFitsOf('phone');
		assert.deepStrictEqual({ background, phone: fitStates(of, 'phone'), refused, again: fitCalls(afterResume), owner: rex.owner === 'client:mac', size: rex.size }, {
			background: ['resize 120x30', `disown ${BLOCK}`],
			phone: ['self 50 20', 'mac', 'mac', 'self 50 20'],
			refused: [],
			again: [],
			owner: false,
			size: { columns: 50, rows: 20 },
		});
	});

	test('スマホの大きさに合わせる: Mac に譲った後でも、スマホで入力したら合わせ直す。見るだけにした端末は合わせ直さない', async () => {
		const { bridge, of, settings } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await openPane(bridge, of, 'phone', 1);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 1 ? true : undefined, 'fitted');
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded');
		// 古い世代の入力では動かさない
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 9, id: 'stale', text: 'x' });
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'a', text: 'l' });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'resumed by input');
		await until(() => of('phone').json.find(m => m.t === 'rex-input-result' && m.id === 'a'), 'input accepted');
		// すぐ Mac に取られたら、続けて打っても間を置くまで取り合わない
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await until(() => fitStates(of, 'phone').length === 4 ? true : undefined, 'yielded again');
		const before = takes();
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'b', text: 's' });
		await until(() => of('phone').json.find(m => m.t === 'rex-input-result' && m.id === 'b'), 'second input');
		settings.devices = { phone: 'view' };
		bridge.releaseFitsOf('phone');
		bridge.resumeFitsOf('phone');
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.deepStrictEqual({ phone: fitStates(of, 'phone'), takes: takes() - before, owner: rex.owner }, {
			phone: ['self 50 20', 'mac', 'self 50 20', 'mac'],
			takes: 0,
			owner: 'client:mac',
		});
	});

	/** Para Code が持ち主になろうとした回数。 */
	const takes = () => fitCalls().filter(call => call.startsWith('take')).length;
	const settle = () => new Promise<void>(resolve => setTimeout(resolve, 100));

	async function fitPhone(bridge: ParadisRexBridge, of: (mobileId: string) => IReceived): Promise<void> {
		await openPane(bridge, of, 'phone', 1);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 1 ? true : undefined, 'fitted');
	}

	async function disconnectPhone(bridge: ParadisRexBridge): Promise<void> {
		const before = fitCalls().length;
		bridge.dropMobile('phone');
		await until(() => fitCalls(before).includes(`disown ${BLOCK}`) ? true : undefined, 'released');
	}

	test('スマホの大きさに合わせる: つなぎ直し・画面の取り直し・出力では Mac から取り返さず、入力で合わせ直して、閉じたら Mac の大きさに戻す', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await fitPhone(bridge, of);
		await disconnectPhone(bridge);
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await settle();
		const before = takes();
		// つなぎ直しただけ（世代は 1 つ進む）。アプリは、合わせていたつもりのまま頼み直してくる
		await openPane(bridge, of, 'phone', 2);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 2, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded after reconnecting');
		await openPane(bridge, of, 'phone', 3);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 3, cols: 50, rows: 20 });
		rex.output('agent output');
		await settle();
		const reconnected = takes() - before;
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 3, id: 'a', text: 'l' });
		await until(() => rex.size.columns === 50 ? true : undefined, 'refitted by input');
		await settle();
		const beforeClose = fitCalls().length;
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		await until(() => fitCalls(beforeClose).includes(`disown ${BLOCK}`) ? true : undefined, 'released on close');
		assert.deepStrictEqual({ reconnected, phone: fitStates(of, 'phone'), takes: takes() - before, size: rex.size }, {
			reconnected: 0,
			phone: ['self 50 20', 'mac', 'mac', 'self 50 20'],
			takes: 1,
			size: { columns: 100, rows: 28 },
		});
	});

	test('スマホの大きさに合わせる: 切れている間に Mac が使っていなければ、つなぎ直したら続ける。画面を開き直したなら、使っていても合わせる', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await fitPhone(bridge, of);
		await disconnectPhone(bridge);
		await openPane(bridge, of, 'phone', 2);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 2, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'continued');
		await disconnectPhone(bridge);
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await settle();
		// 切れている間に画面を閉じて、つながってから開いた（世代は 2 つ以上進む）
		await openPane(bridge, of, 'phone', 5);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 5, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'fitted on open');
		assert.deepStrictEqual({ phone: fitStates(of, 'phone'), size: rex.size }, { phone: ['self 50 20', 'self 50 20', 'self 50 20'], size: { columns: 50, rows: 20 } });
	});

	test('スマホの大きさに合わせる: 瞬断では大きさを変えずに続け、その間に Mac が取ったら、つなぎ直しても取り返さない', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true }, 10_000);
		await fitPhone(bridge, of);
		const before = fitCalls().length;
		bridge.dropMobile('phone');
		await settle();
		await openPane(bridge, of, 'phone', 2);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 2, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'continued');
		const blip = fitCalls(before);
		bridge.dropMobile('phone');
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await settle();
		await openPane(bridge, of, 'phone', 3);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 3, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'yielded');
		assert.deepStrictEqual({ blip, phone: fitStates(of, 'phone'), size: rex.size }, {
			blip: ['resize 50x20'],
			phone: ['self 50 20', 'self 50 20', 'mac'],
			size: { columns: 100, rows: 28 },
		});
	});

	test('スマホの大きさに合わせる: 長く切れて Mac の Rex が持ち主に戻っていたら、出来事が無くても、つなぎ直しただけでは取り返さない', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		rex.queued = 'client:mac';
		await fitPhone(bridge, of);
		await disconnectPhone(bridge);
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await settle();
		const before = takes();
		await openPane(bridge, of, 'phone', 2);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 2, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded');
		const reconnected = takes() - before;
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 2, id: 'a', text: 'l' });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'refitted by input');
		assert.deepStrictEqual({ reconnected, phone: fitStates(of, 'phone') }, { reconnected: 0, phone: ['self 50 20', 'mac', 'self 50 20'] });
	});

	test('スマホの大きさに合わせる: 裏にいるままつなぎ直しても合わせず、前面に戻ったら 1 回だけ合わせる', async () => {
		const { bridge, of, backgrounded } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await fitPhone(bridge, of);
		backgrounded.add('phone');
		bridge.releaseFitsOf('phone');
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await settle();
		bridge.dropMobile('phone');
		const before = takes();
		await openPane(bridge, of, 'phone', 2);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 2, cols: 50, rows: 20 });
		await settle();
		const inBackground = takes() - before;
		backgrounded.delete('phone');
		bridge.resumeFitsOf('phone');
		await until(() => rex.size.columns === 50 ? true : undefined, 'refitted in foreground');
		bridge.resumeFitsOf('phone');
		await settle();
		assert.deepStrictEqual({ inBackground, takes: takes() - before }, { inBackground: 0, takes: 1 });
	});

	test('スマホの大きさに合わせる: 入力は、大きさが変わるのを待たず、落とさず、二重に送らない', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await fitPhone(bridge, of);
		rex.takeOver('client:mac', { columns: 100, rows: 28 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded');
		rex.delays.set('session.own_block', 1_000);
		const before = takes();
		for (const text of ['a', 'b', 'c']) {
			bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: text, text });
		}
		await until(() => of('phone').json.filter(m => m.t === 'rex-input-result' && m.ok).length === 3 ? true : undefined, 'inputs accepted');
		const statesAtInput = fitStates(of, 'phone').length;
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'refitted');
		const writes = rex.calls.filter(call => call.method === 'com.superlogical.terminal.write').length;
		assert.deepStrictEqual({ statesAtInput, writes, results: of('phone').json.flatMap(m => m.t === 'rex-input-result' ? [m.id] : []), takes: takes() - before }, {
			statesAtInput: 2,
			writes: 3,
			results: ['a', 'b', 'c'],
			takes: 1,
		});
	});

	test('スマホの大きさに合わせる: Mac で打ち続けている間、置いたままのスマホは取り返さない。別の端末に譲った後は、寸法の知らせでは取り返さず、入力したら合わせ直す', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input', pad: 'input' }, fit: true });
		await fitPhone(bridge, of);
		const before = takes();
		for (let i = 0; i < 5; i++) {
			rex.takeOver('client:mac', { columns: 100, rows: 28 });
			rex.output(`typed ${i}`);
			await new Promise(resolve => setTimeout(resolve, 20));
		}
		await settle();
		const idle = takes() - before;
		await openPane(bridge, of, 'pad', 1);
		bridge.handleInbound('pad', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 90, rows: 40 });
		await until(() => fitStates(of, 'pad').length === 1 ? true : undefined, 'pad fitted');
		const padTakes = fitCalls().length;
		const deviceYielded = fitStates(of, 'phone').length;
		// 譲ったまま待つ間の回転では動かない
		bridge.handleInbound('pad', { t: 'rex-fit', pane: PANE, epoch: 1, cols: 90, rows: 41 });
		await settle();
		const afterRotate = fitCalls(padTakes);
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'a', text: 'l' });
		await until(() => fitStates(of, 'phone').length > deviceYielded ? true : undefined, 'phone refitted');
		assert.deepStrictEqual({ idle, afterRotate, pad: fitStates(of, 'pad'), size: rex.size }, {
			idle: 0,
			afterRotate: ['resize 90x41'],
			pad: ['self 90 40', 'self 90 41', 'device'],
			size: { columns: 50, rows: 20 },
		});
	});

	test('スマホの大きさに合わせる: Mac が寸法を変えずに取った後で合わせ直しても、閉じて開き直しても、元の寸法をスマホの寸法で上書きしない', async () => {
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' }, fit: true });
		await fitPhone(bridge, of);
		rex.takeOver('client:mac', { columns: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 2 ? true : undefined, 'yielded');
		await settle();
		bridge.handleInbound('phone', { t: 'rex-input', pane: PANE, epoch: 1, id: 'a', text: 'l' });
		await until(() => fitStates(of, 'phone').length === 3 ? true : undefined, 'refitted');
		const before = fitCalls().length;
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		await until(() => fitCalls(before).includes(`disown ${BLOCK}`) ? true : undefined, 'released');
		const first = { calls: fitCalls(before).slice(0, 2), size: rex.size };
		// 譲ったまま（小さいまま）閉じ、開き直してから閉じる
		await openPane(bridge, of, 'phone', 3);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 3, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 4 ? true : undefined, 'fitted again');
		rex.takeOver('client:mac', { columns: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 5 ? true : undefined, 'yielded again');
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		await settle();
		await openPane(bridge, of, 'phone', 5);
		bridge.handleInbound('phone', { t: 'rex-fit', pane: PANE, epoch: 5, cols: 50, rows: 20 });
		await until(() => fitStates(of, 'phone').length === 6 ? true : undefined, 'fitted after reopening');
		const beforeLast = fitCalls().length;
		bridge.handleInbound('phone', { t: 'rex-close', pane: PANE });
		await until(() => fitCalls(beforeLast).includes(`disown ${BLOCK}`) ? true : undefined, 'released after reopening');
		const restored = { calls: ['resize 120x30', `disown ${BLOCK}`], size: { columns: 120, rows: 30 } };
		assert.deepStrictEqual([first, { calls: fitCalls(beforeLast).slice(0, 2), size: rex.size }], [restored, restored]);
	});

	test('Rex が動いていなければ not-running', async () => {
		await rex.stop();
		const { bridge, of } = createBridge({ enabled: true, devices: { phone: 'input' } });
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		const list = await until(() => of('phone').json.find(m => m.t === 'rex-list'), 'list');
		bridge.handleInbound('phone', { t: 'rex-open', pane: PANE, epoch: 1, dataEncoding: 'terminal-binary-v1' });
		const closed = await until(() => of('phone').json.find(m => m.t === 'rex-closed'), 'closed');
		assert.deepStrictEqual([list.t === 'rex-list' ? list.status : undefined, closed, bridge.getStatus().state], ['not-running', { t: 'rex-closed', pane: PANE, epoch: 1, reason: 'not-running' }, 'not-running']);
		// teardown で stop を二重に呼ばないよう、空のサーバーを立て直す
		rex = new FakeRex(socketPath);
		await fs.rm(socketPath, { force: true });
		await rex.start();
	});
	test('ペインの Claude Code を見分けて会話の写しへ載せ、一覧に印を付け、発言を Rex へ打つ', async () => {
		const SESSION_ID = '851eb9de-24a7-4fa2-88bb-b112d0d06fb0';
		rex.foreground = { pid: 4242, name: 'claude', path: '/x/bin/claude', argv0: 'claude', cwd: '/private/w' };
		const syncs: (readonly IParadisRexAgentPaneEntry[])[] = [];
		let windowSession = '';
		const started: unknown[][] = [];
		const finished: string[] = [];
		const results: unknown[] = [];
		const finishedInteractions: string[] = [];
		let claim: 'claimed' | 'stale' | 'expired' = 'claimed';
		const agents: IParadisRexBridgeAgentHost = {
			syncPanes: (session, _revision, entries) => { windowSession = session; syncs.push(entries); notifyWaiters(); },
			removePanes: () => { },
			cliStarted: (token, agent, mode, cwd, sessionId) => { started.push([token.startsWith('rex-agent-'), agent, mode, cwd, sessionId]); notifyWaiters(); },
			cliFinished: token => { finished.push(token); notifyWaiters(); },
			chatState: () => ({ bound: true }),
			readClaudePidFile: async pid => JSON.stringify({ pid, sessionId: SESSION_ID, cwd: '/w', status: 'busy' }),
			sendAgent: (_mobileId, payload) => { results.push(JSON.parse(new TextDecoder().decode(payload))); notifyWaiters(); },
			claimAction: () => claim,
			validateAction: () => true,
			continueInteraction: () => 'valid',
			finishInteraction: (_mobileId, requestId, _token, _session, outcome) => { finishedInteractions.push(`${requestId}:${outcome}`); },
			noteSendRejected: () => { },
		};
		const received: ParadisRexServerMessage[] = [];
		const changed = store.add(new Emitter<void>());
		const settings = { enabled: true as unknown, devices: { phone: 'input', viewer: 'view' } as unknown };
		const bridge = store.add(new ParadisRexBridge({
			send: (_mobileId, payload) => {
				const message = paradisParseRexServerMessage(JSON.parse(new TextDecoder().decode(payload)));
				if (message !== undefined) {
					received.push(message);
				}
				notifyWaiters();
			},
			readSettings: () => settings,
			onDidChangeSettings: changed.event,
			clientVersion: 'test',
			warn: () => { },
			socketPath,
			agents,
		}));
		bridge.handleInbound('phone', { t: 'rex-watch', on: true });
		const agentOf = (message: ParadisRexServerMessage) => message.t === 'rex-list' ? message.hosts[0]?.sessions[0]?.windows[0]?.panes[0]?.agent : undefined;
		// pid ごとのファイルの状態（busy）が載った一覧
		const listed = await until(() => [...received].reverse().map(agentOf).find(agent => agent?.state === 'working'), 'agent in list');
		await until(() => started.length >= 2 ? true : undefined, 'attach by id');
		const entry = syncs[syncs.length - 1][0];
		const owner = { windowId: -7, windowSession, terminalId: entry.terminalId, token: entry.token };
		const owns = [bridge.ownsAgentOwner(owner), bridge.ownsAgentOwner({ ...owner, windowSession: 'other' }), bridge.ownsAgentOwner({ ...owner, terminalId: 1 })];

		const action = (mobileId: string, body: Record<string, unknown>) => bridge.handleAgentAction(mobileId, new TextEncoder().encode(JSON.stringify({ id: entry.terminalId, token: entry.token, epoch: 'e1', windowId: -7, ...body })));
		await action('phone', { t: 'action/sendMessage', requestId: 'r1', text: 'こんにちは' });
		// 許可の確認が出ている画面で「許可」（中継は `1` を送る）。画面の選択肢から許可の番号を決めて打つ
		rex.screen = 'Bash command\n  rm -rf build\nDo you want to proceed?\n\u276f 1. Yes\n  2. No\n\nEsc to cancel';
		await action('phone', { t: 'action/interaction', requestId: 'r2', parts: ['1'], delayMs: 0, agent: 'claude', interaction: { kind: 'approval', id: 'toolu_1' } });
		// 許可の確認が無い画面では打たない
		rex.screen = '$ ';
		await action('phone', { t: 'action/interaction', requestId: 'r5', parts: ['1'], delayMs: 0, agent: 'claude', interaction: { kind: 'approval', id: 'toolu_2' } });
		await action('viewer', { t: 'action/sendMessage', requestId: 'r3', text: 'x' });
		claim = 'stale';
		await action('phone', { t: 'action/sendMessage', requestId: 'r4', text: 'y' });

		// エージェントが終わり、シェルに戻った（会話は開けるので印は残る）
		rex.event({ type: 'session_event', payload: { session_id: SESSION, event: { type: 'block_event', payload: { block_id: BLOCK, name: 'process_changed', payload: { generation: 2, foreground: { pid: 4000, name: 'zsh', path: '/bin/zsh', cwd: '/private/w' } } } } } });
		await until(() => finished.length === 1 ? true : undefined, 'finished');
		const afterExit = await until(() => [...received].reverse().map(agentOf).find(agent => agent !== undefined && agent.running === undefined), 'exited agent');
		// ブロックが閉じたら台帳から外す
		rex.event({ type: 'session_event', payload: { session_id: SESSION, event: { type: 'block_closed', payload: { block_id: BLOCK } } } });
		await until(() => syncs[syncs.length - 1].length === 0 ? true : undefined, 'removed');

		const typed = rex.calls.filter(call => call.method === 'block.event' || call.method === 'com.superlogical.terminal.write').map(call => {
			const event = call.payload.event as { type: string; payload: { key?: string; text?: string } } | undefined;
			return event !== undefined ? [event.type, event.payload.key ?? event.payload.text] : ['write', (call.payload.args as { data: string }).data];
		});
		assert.deepStrictEqual({
			listed: { ...listed, chat: { id: listed.chat!.id, token: listed.chat!.token.startsWith('rex-agent-') } },
			started,
			owns,
			typed,
			results: results.map(result => { const { status, code, requestId } = result as { status: string; code?: string; requestId: string }; return [requestId, status, code]; }),
			finishedInteractions,
			afterExit: afterExit.running,
			neverOwnedOrResized: rex.calls.some(call => call.method === 'session.own_block' || call.method === 'com.superlogical.terminal.resize' || call.method.startsWith('session.focus')),
		}, {
			listed: { kind: 'claude', chat: { id: 1_000_000_000, token: true }, running: true, state: 'working' },
			started: [[true, 'claude', 'resume', '/private/w', undefined], [true, 'claude', 'attach', '/w', SESSION_ID]],
			owns: [true, false, false],
			typed: [['paste', 'こんにちは'], ['key', 'enter'], ['write', '1']],
			results: [['r1', 'accepted', undefined], ['r2', 'accepted', undefined], ['r5', 'rejected', 'approval-on-pc'], ['r3', 'rejected', 'read-only'], ['r4', 'rejected', 'stale-session']],
			finishedInteractions: ['r2:accepted', 'r5:failed'],
			afterExit: undefined,
			neverOwnedOrResized: false,
		});
	});
});

suite('ParadisRexAgentPanes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('閉じたブロックは、閉じた後に届いた読み直しで台帳に戻らない。つながりが切れたら全部外す', () => {
		const syncs: number[] = [];
		const finished: string[] = [];
		let n = 0;
		const panes = new ParadisRexAgentPanes({
			syncPanes: (_session, _revision, entries) => { syncs.push(entries.length); },
			removePanes: () => { },
			cliStarted: () => { },
			cliFinished: token => { finished.push(token); },
			chatState: () => undefined,
			readClaudePidFile: async () => undefined,
		}, () => { }, () => `rex-agent-${++n}`, 60_000);
		const claude = { pid: 10, name: 'claude', cwd: '/w' };
		panes.observe('block:a', claude, true);
		panes.observe('block:b', { pid: 11, name: 'codex', cwd: '/w' }, true);
		panes.forget('block:a');
		panes.observe('block:a', claude, false);
		const afterForget = [...panes.agents().keys()];
		panes.clear();
		panes.dispose();
		assert.deepStrictEqual({ syncs, afterForget, finished }, {
			syncs: [1, 2, 1, 0],
			afterForget: ['block:b'],
			finished: ['rex-agent-1', 'rex-agent-2'],
		});
	});

	test('同じフォルダの Codex が 2 つ以上なら探さずに「どの会話か分からない」、1 つに戻ったら探し直す。OpenCode は印だけ、agy は一覧から探す', async () => {
		const started: string[] = [];
		const stopped: string[] = [];
		const reconciled: [string, number][] = [];
		const paraCodex = 0;
		let n = 0;
		const panes = new ParadisRexAgentPanes({
			syncPanes: () => { },
			removePanes: () => { },
			cliStarted: (token, agent, mode) => { started.push(`${token}:${agent}:${mode}`); },
			cliFinished: () => { },
			chatState: () => ({ bound: false }),
			codexPaneCountIn: async () => paraCodex,
			stopDiscovery: token => { stopped.push(token); },
			reconcileAntigravity: async (token, _cwd, minMtime) => { reconciled.push([token, minMtime]); return 'ambiguous'; },
			now: () => 100_000,
		}, () => { }, () => `rex-agent-${++n}`, 60_000);
		panes.observe('block:a', { pid: 10, name: 'codex', cwd: '/w' }, true);
		panes.observe('block:b', { pid: 11, name: 'codex', cwd: '/w' }, true);
		panes.observe('block:c', { pid: 12, name: 'opencode', cwd: '/w' }, true);
		panes.observe('block:d', { pid: 13, name: 'agy', cwd: '/w' }, true);
		await new Promise(resolve => setTimeout(resolve, 20));
		const both = Object.fromEntries([...panes.agents()].map(([block, agent]) => [block, agent.chat !== undefined ? 'chat' : agent.unavailable]));
		// b が終わると a だけになる（Para Code のターミナルの Codex も無い）
		panes.observe('block:b', { pid: 4000, name: 'zsh', cwd: '/w' }, true);
		await new Promise(resolve => setTimeout(resolve, 20));
		const after = panes.agents().get('block:a')?.chat !== undefined;
		panes.dispose();
		assert.deepStrictEqual({ started, stopped, both, after, reconciled }, {
			started: ['rex-agent-1:codex:new'],
			stopped: ['rex-agent-1', 'rex-agent-2'],
			both: { 'block:a': 'ambiguous', 'block:b': 'ambiguous', 'block:c': 'unsupported', 'block:d': 'ambiguous' },
			after: true,
			reconciled: [['rex-agent-4', 85_000]],
		});
	});
});
