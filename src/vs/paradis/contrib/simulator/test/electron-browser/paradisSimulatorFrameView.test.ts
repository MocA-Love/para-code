/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 映像の購読と Blob URL を、見えなくなったとき・タブを閉じたとき・窓を閉じたときに確実に放すこと。

import assert from 'assert';
import * as sinon from 'sinon';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event as BaseEvent } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisSimulatorDevice, IParadisSimulatorScreenConfig, IParadisSimulatorStatus, ParadisSimulatorInput, ParadisSimulatorStreamEvent } from '../../common/paradisSimulator.js';
import { PARADIS_SIMULATOR_KEY_SEND_DEADLINE_MS } from '../../common/paradisSimulatorInput.js';
import { IParadisSimulatorClient } from '../../electron-browser/paradisSimulatorClient.js';
import { IParadisSimulatorObjectUrls, IParadisSimulatorStall, PARADIS_SIMULATOR_STALL_MS, ParadisSimulatorFrameView } from '../../electron-browser/paradisSimulatorFrameView.js';
import { ParadisSimulatorEditorInput, ParadisSimulatorEditorInputSerializer, paradisSimulatorAssignedTerminals } from '../../electron-browser/paradisSimulatorEditorInput.js';

const UDID = 'A1B2C3D4-0000-1111-2222-333344445555';

class FakeClient implements IParadisSimulatorClient {
	declare readonly _serviceBrand: undefined;
	listeners = 0;
	acks = 0;
	readonly inputs: ParadisSimulatorInput[] = [];
	private readonly _frames: Emitter<ParadisSimulatorStreamEvent>;

	constructor() {
		this._frames = new Emitter<ParadisSimulatorStreamEvent>({
			onWillAddFirstListener: () => this.listeners++,
			onDidRemoveLastListener: () => this.listeners--,
		});
	}
	dispose(): void {
		this._frames.dispose();
	}
	fire(): void {
		this._frames.fire({ kind: 'frame', udid: UDID, jpeg: VSBuffer.fromString('jpeg') });
	}
	end(reason?: string, captureNotStarted?: boolean): void {
		this._frames.fire({ kind: 'ended', udid: UDID, ...(reason ? { reason } : {}), ...(captureNotStarted ? { captureNotStarted } : {}) });
	}
	onFrames(): BaseEvent<ParadisSimulatorStreamEvent> {
		return this._frames.event;
	}
	async ackFrame(): Promise<void> {
		this.acks++;
	}
	/** 送りの返り方を替える（遅らせる・失敗させる・返さない）。無ければすぐ返す。 */
	sendHook: ((input: ParadisSimulatorInput) => Promise<void>) | undefined;
	async sendInput(_udid: string, input: ParadisSimulatorInput): Promise<void> {
		this.inputs.push(input);
		await this.sendHook?.(input);
	}
	getStatus(): Promise<IParadisSimulatorStatus> { throw new Error('not used'); }
	listDevices(): Promise<IParadisSimulatorDevice[]> { throw new Error('not used'); }
	boot(): Promise<void> { throw new Error('not used'); }
	shutdown(): Promise<void> { throw new Error('not used'); }
	getScreenConfig(): Promise<IParadisSimulatorScreenConfig> { throw new Error('not used'); }
	captureFrame(): Promise<VSBuffer> { throw new Error('not used'); }
	fold(): Promise<{ ok: boolean }> { throw new Error('not used'); }
	deviceHubActive(): Promise<boolean> { throw new Error('not used'); }
	keyboardFallback(): Promise<boolean> { throw new Error('not used'); }
	deviceHubRunning(): Promise<boolean> { throw new Error('not used'); }
	openDeviceHub(): Promise<void> { throw new Error('not used'); }
	bootAndroid(): Promise<void> { throw new Error('not used'); }
	listAndroidDevices(): Promise<never[]> { throw new Error('not used'); }
	onAndroidVideo(): BaseEvent<never> { throw new Error('not used'); }
	androidInput(): Promise<void> { throw new Error('not used'); }
	androidResetVideo(): Promise<void> { throw new Error('not used'); }
}

class FakeUrls implements IParadisSimulatorObjectUrls {
	private _next = 0;
	readonly live = new Set<string>();
	create(): string {
		const url = `blob:paradis-simulator-test/${this._next++}`;
		this.live.add(url);
		return url;
	}
	revoke(url: string): void {
		this.live.delete(url);
	}
}

suite('Paradis simulator: frame view', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const client = new FakeClient();
		store.add({ dispose: () => client.dispose() });
		const urls = new FakeUrls();
		const container = document.createElement('div');
		const view = new ParadisSimulatorFrameView(container, UDID, client, urls);
		const image = container.querySelector('img')!;
		store.add({ dispose: () => view.dispose() });
		/** 届いた 1 枚を <img> が描き終えたことにする。 */
		const loaded = () => image.dispatchEvent(new Event('load'));
		/** 届いた 1 枚を <img> が描けなかったことにする。 */
		const failed = () => image.dispatchEvent(new Event('error'));
		return { client, urls, view, image, loaded, failed, container };
	}

	test('keeps one Blob URL on screen, acknowledges each drawn frame, and stops when hidden', () => {
		const { client, urls, view, loaded } = setup();
		view.start();
		client.fire();
		loaded();
		client.fire();
		loaded();
		const whileVisible = { listeners: client.listeners, liveUrls: urls.live.size, acks: client.acks };
		view.stop();
		const hidden = { listeners: client.listeners, streaming: view.isStreaming };
		view.dispose();
		assert.deepStrictEqual({ whileVisible, hidden, liveUrlsAfterClose: urls.live.size }, {
			whileVisible: { listeners: 1, liveUrls: 1, acks: 2 },
			hidden: { listeners: 0, streaming: false },
			liveUrlsAfterClose: 0,
		});
	});

	// タブを閉じた・窓を閉じたとき（エディタのペインが dispose する）: 描きかけの 1 枚も含めて放す
	test('releases the subscription and every Blob URL when disposed while streaming', () => {
		const { client, urls, view, loaded, container } = setup();
		view.start();
		client.fire();
		loaded();
		client.fire();
		const before = { listeners: client.listeners, liveUrls: urls.live.size };
		view.dispose();
		client.fire();
		// 同じエディタのペインで次のタブを映すとき、前の画面の場所が残らないこと
		assert.deepStrictEqual({ before, after: { listeners: client.listeners, liveUrls: urls.live.size, elements: container.childElementCount } }, {
			before: { listeners: 1, liveUrls: 2 },
			after: { listeners: 0, liveUrls: 0, elements: 0 },
		});
	});

	// serve-sim は画面が変わらなくても 1 秒ごとに送り直すので、届かなくなったら流れが切れている
	test('reports a stalled stream when no frame arrives for a while', () => {
		const clock = sinon.useFakeTimers();
		try {
			const { client, view, loaded } = setup();
			let stalls = 0;
			store.add(view.onDidStall(() => stalls++));
			view.start();
			clock.tick(PARADIS_SIMULATOR_STALL_MS - 1000);
			client.fire();
			loaded();
			clock.tick(PARADIS_SIMULATOR_STALL_MS - 1000);
			const whileFrames = stalls;
			clock.tick(2000);
			const afterSilence = stalls;
			view.stop();
			clock.tick(PARADIS_SIMULATOR_STALL_MS * 2);
			assert.deepStrictEqual({ whileFrames, afterSilence, afterStop: stalls }, { whileFrames: 0, afterSilence: 1, afterStop: 1 });
		} finally {
			clock.restore();
		}
	});

	// 壊れた 1 枚が届き続けても、描けた数に数えない（数えると途切れの判定が延び続け、黒いまま何も出ない）。
	// 返事は返し、前の 1 枚を出したままにする。shared process から流れの終わりが届いたら、待たずに理由を知らせる
	test('does not count undecodable frames as drawn and reports why the stream ended', () => {
		const clock = sinon.useFakeTimers();
		try {
			const { client, view, loaded, failed, urls, image } = setup();
			const stalls: IParadisSimulatorStall[] = [];
			let drawn = 0;
			store.add(view.onDidStall(stall => stalls.push(stall)));
			store.add(view.onDidDrawFrame(() => drawn++));
			view.start();
			client.fire();
			loaded();
			const shown = image.getAttribute('src');
			for (let i = 0; i < 6; i++) {
				clock.tick(1000);
				client.fire();
				failed();
			}
			const afterBroken = { stalls: stalls.length, undecodable: stalls[0]?.reason !== undefined, drawn, acks: client.acks, liveUrls: urls.live.size, keepsLastFrame: image.getAttribute('src') === shown };
			view.stop();
			view.start();
			client.end('The simulator host did not become ready in time');
			// 映像の要求に応答の頭が返らなかった（取り込みが始まらない）ときは、その印も渡す
			view.stop();
			view.start();
			client.end('The simulator host did not start capturing within 15 seconds', true);
			assert.deepStrictEqual({ afterBroken, ended: stalls.slice(1) }, {
				afterBroken: { stalls: 1, undecodable: true, drawn: 1, acks: 7, liveUrls: 1, keepsLastFrame: true },
				ended: [
					{ reason: 'The simulator host did not become ready in time', captureNotStarted: false },
					{ reason: 'The simulator host did not start capturing within 15 seconds', captureNotStarted: true },
				],
			});
		} finally {
			clock.restore();
		}
	});

	// 最初の 1 枚までは 5 秒で購読を切らない（切ると shared process の 15 秒の「取り込みが始まらない」が毎回取り消され、
	// ペインに届かなかった）。5 秒では待っている知らせだけ出す。描けた後の途切れは今までどおり 5 秒
	test('keeps waiting for the first frame so the capture-not-started reason can arrive', () => {
		const clock = sinon.useFakeTimers();
		try {
			const { client, view, loaded } = setup();
			const stalls: IParadisSimulatorStall[] = [];
			let waits = 0;
			store.add(view.onDidStall(stall => stalls.push(stall)));
			store.add(view.onDidWait(() => waits++));
			view.start();
			clock.tick(PARADIS_SIMULATOR_STALL_MS + 1000);
			const afterFiveSeconds = { listeners: client.listeners, waits, stalls: stalls.length };
			clock.tick(10_000);
			client.end('The simulator host did not start capturing within 15 s', true);
			const notStarted = [...stalls];
			view.stop();
			view.start();
			client.fire();
			loaded();
			clock.tick(PARADIS_SIMULATOR_STALL_MS + 1);
			assert.deepStrictEqual({ afterFiveSeconds, notStarted, afterDrawnSilence: stalls.length, waits }, {
				afterFiveSeconds: { listeners: 1, waits: 1, stalls: 0 },
				notStarted: [{ reason: 'The simulator host did not start capturing within 15 s', captureNotStarted: true }],
				afterDrawnSilence: 2,
				waits: 1,
			});
		} finally {
			clock.restore();
		}
	});

	// Tab・Escape も端末へ送るので、Escape を続けて 2 回でフォーカスを外へ出す（1 回目は端末へ届く）
	test('sends the first Escape and leaves on the second', async () => {
		const { client, view } = setup();
		let exits = 0;
		store.add(view.onDidRequestExit(() => exits++));
		const press = (type: 'keydown' | 'keyup', code: string) => view.element.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
		press('keydown', 'Escape');
		press('keyup', 'Escape');
		press('keydown', 'Escape');
		press('keydown', 'Tab');
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ exits, inputs: client.inputs }, {
			exits: 1,
			inputs: [{ kind: 'key', type: 'down', usage: 0x29 }, { kind: 'key', type: 'up', usage: 0x29 }, { kind: 'key', type: 'down', usage: 0x2b }],
		});
	});

	// かな・英数は押したときに押して離すをまとめて送る（keyup は来なくてよい）。Control+Space は端末の入力の切り替え
	test('sends Kana and Eisu as a tap and Control+Space as the input switch of the device', async () => {
		const { client, view } = setup();
		const press = (type: 'keydown' | 'keyup', code: string, ctrlKey = false) => view.element.dispatchEvent(new KeyboardEvent(type, { code, ctrlKey, bubbles: true, cancelable: true }));
		press('keydown', 'Lang1');
		press('keyup', 'Lang1');
		press('keydown', 'Lang2');
		press('keydown', 'Space', true);
		press('keyup', 'Space', true);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual(client.inputs, [
			{ kind: 'key', type: 'down', usage: 0x90 }, { kind: 'key', type: 'up', usage: 0x90 },
			{ kind: 'key', type: 'down', usage: 0x91 }, { kind: 'key', type: 'up', usage: 0x91 },
			{ kind: 'key', type: 'down', usage: 0xe0 }, { kind: 'key', type: 'down', usage: 0x2c }, { kind: 'key', type: 'up', usage: 0x2c }, { kind: 'key', type: 'up', usage: 0xe0 },
		]);
	});

	// キーは 1 本の列: 遅い送りの後ろに打った文字は入力の切り替えより後に届き（Control 付きにならない）、
	// 途中で失敗しても Control は離し、後のキーは送り続ける
	test('keeps keys in order behind a slow send and releases Control when the input switch fails', async () => {
		const { client, view } = setup();
		const keys = () => client.inputs.map(input => input.kind === 'key' ? `${input.type} ${input.usage.toString(16)}` : input.kind);
		const press = (code: string, ctrlKey = false) => view.element.dispatchEvent(new KeyboardEvent('keydown', { code, ctrlKey, bubbles: true, cancelable: true }));
		let releaseSlow!: () => void;
		client.sendHook = input => input.kind === 'key' && input.usage === 0xe0 && input.type === 'down' ? new Promise<void>(resolve => releaseSlow = resolve) : Promise.resolve();
		press('Space', true);
		press('KeyA');
		await new Promise(resolve => setTimeout(resolve, 0));
		const whileSlow = keys();
		releaseSlow();
		await new Promise(resolve => setTimeout(resolve, 0));
		const afterSlow = keys();
		client.inputs.length = 0;
		const failures: string[] = [];
		store.add(view.onDidFail(error => failures.push(error.message)));
		client.sendHook = input => input.kind === 'key' && input.usage === 0x2c && input.type === 'down' ? Promise.reject(new Error('socket closed')) : Promise.resolve();
		press('Space', true);
		press('KeyB');
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ whileSlow, afterSlow, afterFailure: keys(), failures }, {
			whileSlow: ['down e0'],
			afterSlow: ['down e0', 'down 2c', 'up 2c', 'up e0', 'down 4'],
			afterFailure: ['down e0', 'down 2c', 'up 2c', 'up e0', 'down 5'],
			failures: ['socket closed'],
		});
	});

	// 1 つの送りが返らなくても、期限を過ぎたら後のキーへ進む。タブを閉じたら押したままのキーを離す
	test('moves on after a send that never returns and releases held keys when the view is disposed', async () => {
		const clock = sinon.useFakeTimers();
		try {
			const client = new FakeClient();
			const view = new ParadisSimulatorFrameView(document.createElement('div'), UDID, client, new FakeUrls());
			const keys = () => client.inputs.map(input => input.kind === 'key' ? `${input.type} ${input.usage.toString(16)}` : input.kind);
			client.sendHook = input => input.kind === 'key' && input.usage === 0x04 ? new Promise<void>(() => { }) : Promise.resolve();
			view.element.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true, cancelable: true }));
			view.element.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', bubbles: true, cancelable: true }));
			await clock.tickAsync(PARADIS_SIMULATOR_KEY_SEND_DEADLINE_MS - 1);
			const beforeDeadline = keys();
			await clock.tickAsync(1);
			const afterDeadline = keys();
			client.sendHook = undefined;
			view.dispose();
			await clock.tickAsync(0);
			client.dispose();
			assert.deepStrictEqual({ beforeDeadline, afterDeadline, afterDispose: keys() }, {
				beforeDeadline: ['down 4'],
				afterDeadline: ['down 4', 'down 5'],
				afterDispose: ['down 4', 'down 5', 'up 4', 'up 5'],
			});
		} finally {
			clock.restore();
		}
	});

	test('serializes only the udid and the name, and refuses other data', () => {
		const serializer = new ParadisSimulatorEditorInputSerializer();
		const input = store.add(new ParadisSimulatorEditorInput(UDID, 'iPhone 17'));
		const serialized = serializer.serialize(input)!;
		const restored = serializer.deserialize(undefined, serialized) as ParadisSimulatorEditorInput;
		store.add(restored);
		assert.deepStrictEqual({
			serialized: JSON.parse(serialized),
			restored: { udid: restored.udid, name: restored.getName(), resource: restored.resource.toString(), matches: restored.matches(input) },
			invalid: [serializer.deserialize(undefined, '{"udid":"../etc"}'), serializer.deserialize(undefined, 'nope')],
		}, {
			serialized: { udid: UDID, name: 'iPhone 17' },
			restored: { udid: UDID, name: 'iPhone 17', resource: `paradis-simulator:/${UDID}`, matches: true },
			invalid: [undefined, undefined],
		});
	});

	// タブの名前に、その端末を割り当てたターミナルの名前を添える（台帳を端末の id で引くだけ）
	test('names the tab after the device and the terminals it is assigned to', () => {
		const attachments = [
			{ paneToken: 'pane-a', deviceId: `ios:core-simulator:${UDID}`, deviceName: 'iPhone 17', stateKey: undefined, attachedAt: 0 },
			{ paneToken: 'pane-b', deviceId: 'android:emulator-5554', deviceName: 'Pixel 9', stateKey: undefined, attachedAt: 0 },
			{ paneToken: 'pane-gone', deviceId: `ios:core-simulator:${UDID}`, deviceName: 'iPhone 17', stateKey: undefined, attachedAt: 0 },
		];
		const names = paradisSimulatorAssignedTerminals(UDID, attachments, token => token === 'pane-a' ? 'claude' : undefined);
		const input = store.add(new ParadisSimulatorEditorInput(UDID, 'iPhone 17'));
		let labelChanges = 0;
		store.add(input.onDidChangeLabel(() => labelChanges++));
		const before = input.getName();
		input.setAssignedTerminals(names);
		input.setAssignedTerminals(names);
		assert.deepStrictEqual({ names, before, after: input.getName(), labelChanges }, { names: ['claude'], before: 'iPhone 17', after: 'iPhone 17 · claude', labelChanges: 1 });
	});
});
