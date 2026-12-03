/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Android の映像（scrcpy の H.264 を WebCodecs で復号する部品）。偽の復号器で、key frame を待つこと・config を
// 前に付けること・追いつかないときに捨てること・復号できないときに繰り返さず知らせること・放すことを確かめる。

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAndroidInput, ParadisAndroidVideoWire } from '../../common/paradisScrcpy.js';
import { IParadisVideoDecoders, ParadisAndroidVideoView } from '../../electron-browser/paradisAndroidVideoView.js';
import { IParadisSimulatorClient } from '../../electron-browser/paradisSimulatorClient.js';

const SERIAL = 'emulator-5554';
const SPS = [0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28];

class FakeDecoder {
	state: CodecState = 'unconfigured';
	decodeQueueSize = 0;
	readonly chunks: { type: string; bytes: number[] }[] = [];
	constructor(readonly init: VideoDecoderInit, private readonly _log: string[]) { }
	configure(config: VideoDecoderConfig): void {
		this.state = 'configured';
		this._log.push(`configure ${config.codec}`);
	}
	decode(chunk: EncodedVideoChunk): void {
		const bytes = new Uint8Array(chunk.byteLength);
		chunk.copyTo(bytes);
		this.chunks.push({ type: chunk.type, bytes: [...bytes] });
	}
	close(): void {
		this.state = 'closed';
		this._log.push('close');
	}
}

suite('Paradis simulator: Android video view', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** キーは列で順に送るので、届くまで待つ。 */
	const settleKeys = () => new Promise(resolve => setTimeout(resolve, 0));

	function setup(supported = true) {
		const video = store.add(new Emitter<ParadisAndroidVideoWire>());
		let listeners = 0;
		const event = (listener: (message: ParadisAndroidVideoWire) => void) => {
			listeners++;
			const subscription = video.event(listener);
			return { dispose: () => { listeners--; subscription.dispose(); } };
		};
		const resets: string[] = [];
		const inputs: ParadisAndroidInput[] = [];
		/** 送りの返り方を替える（遅らせる・失敗させる）。無ければすぐ返す。 */
		const hooks: { send?: (input: ParadisAndroidInput) => Promise<void> } = {};
		const client = { onAndroidVideo: () => event, androidResetVideo: async () => { resets.push('reset'); }, androidInput: async (_serial: string, input: ParadisAndroidInput) => { inputs.push(input); await hooks.send?.(input); } } as unknown as IParadisSimulatorClient;
		const log: string[] = [];
		const decoders: FakeDecoder[] = [];
		const factory: IParadisVideoDecoders = {
			create: init => {
				const decoder = new FakeDecoder(init, log);
				decoders.push(decoder);
				return decoder as unknown as VideoDecoder;
			},
			isSupported: async () => supported,
		};
		const view = store.add(new ParadisAndroidVideoView(document.createElement('div'), SERIAL, client, factory));
		const send = (message: { readonly kind: ParadisAndroidVideoWire['kind'];[field: string]: unknown }) => video.fire({ serial: SERIAL, ...message } as unknown as ParadisAndroidVideoWire);
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		return { view, send, settle, log, decoders, resets, inputs, hooks, listeners: () => listeners };
	}

	test('waits for a key frame, puts the config in front of it, and releases everything when closed', async () => {
		const { view, send, settle, log, decoders, listeners } = setup();
		view.start();
		send({ kind: 'size', width: 1080, height: 2400 });
		send({ kind: 'config', data: VSBuffer.wrap(new Uint8Array(SPS)) });
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x41])), key: false, pts: 1 });
		await settle();
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x65])), key: true, pts: 2 });
		await settle();
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x41])), key: false, pts: 3 });
		await settle();
		const whileWatching = { listeners: listeners(), open: view.decoderOpen };
		view.dispose();
		assert.deepStrictEqual({ chunks: decoders[0].chunks, log, whileWatching, after: { listeners: listeners(), open: view.decoderOpen } }, {
			chunks: [
				{ type: 'key', bytes: [...SPS, 0, 0, 0, 1, 0x65] },
				{ type: 'delta', bytes: [0, 0, 0, 1, 0x41] },
			],
			log: ['configure avc1.640028', 'close'],
			whileWatching: { listeners: 1, open: true },
			after: { listeners: 0, open: false },
		});
	});

	test('drops frames and asks for a key frame when decoding falls behind', async () => {
		const { view, send, settle, decoders, resets } = setup();
		view.start();
		send({ kind: 'config', data: VSBuffer.wrap(new Uint8Array(SPS)) });
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x65])), key: true, pts: 1 });
		await settle();
		decoders[0].decodeQueueSize = 20;
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x41])), key: false, pts: 2 });
		await settle();
		decoders[0].decodeQueueSize = 0;
		send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x41])), key: false, pts: 3 });
		await settle();
		view.stop();
		assert.deepStrictEqual({ decoded: decoders[0].chunks.map(chunk => chunk.type), resets }, { decoded: ['key'], resets: ['reset'] });
	});

	// keyup が来ないまま外へ出た（Command+Tab・Esc 2 回・タブを隠した）ときに、押したままのキーを端末で離す
	test('releases the keys still held when the focus leaves, the view stops, or Escape is pressed twice', async () => {
		const { view, inputs } = setup();
		const key = (type: 'keydown' | 'keyup', code: string, keyValue: string) => view.element.dispatchEvent(new KeyboardEvent(type, { code, key: keyValue, bubbles: true }));
		const keys = () => inputs.flatMap(input => input.kind === 'key' ? [`${input.down ? 'down' : 'up'} ${input.code}`] : []);
		key('keydown', 'Enter', 'Enter');
		key('keydown', 'KeyA', 'a');
		key('keyup', 'KeyA', 'a');
		view.element.dispatchEvent(new FocusEvent('blur'));
		await settleKeys();
		const afterBlur = keys();
		inputs.length = 0;
		key('keydown', 'ArrowLeft', 'ArrowLeft');
		view.stop();
		await settleKeys();
		const afterStop = keys();
		inputs.length = 0;
		key('keydown', 'ArrowUp', 'ArrowUp');
		key('keydown', 'Escape', 'Escape');
		key('keyup', 'Escape', 'Escape');
		key('keydown', 'Escape', 'Escape');
		await settleKeys();
		assert.deepStrictEqual({ afterBlur, afterStop, afterDoubleEscape: keys() }, {
			afterBlur: ['down Enter', 'down KeyA', 'up KeyA', 'up Enter'],
			afterStop: ['down ArrowLeft', 'up ArrowLeft'],
			afterDoubleEscape: ['down ArrowUp', 'down Escape', 'up Escape', 'up ArrowUp'],
		});
	});

	// かな・英数は押したときだけ送り（押して離すは送る側でまとめる）、Control+Space は端末の入力の切り替えにする
	test('sends Kana and Eisu only on keydown and Control+Space as the input switch', async () => {
		const { view, inputs } = setup();
		const key = (type: 'keydown' | 'keyup', code: string, keyValue: string, ctrlKey = false) => view.element.dispatchEvent(new KeyboardEvent(type, { code, key: keyValue, ctrlKey, bubbles: true }));
		key('keydown', 'Lang1', 'KanaMode');
		key('keyup', 'Lang1', 'KanaMode');
		key('keydown', 'Space', ' ', true);
		key('keyup', 'Space', ' ', true);
		key('keydown', 'KeyC', 'c', true);
		view.element.dispatchEvent(new FocusEvent('blur'));
		await settleKeys();
		assert.deepStrictEqual(inputs, [{ kind: 'key', down: true, code: 'Lang1', key: 'KanaMode' }, { kind: 'inputSwitch' }]);
	});

	// キーは 1 本の列: 入力の切り替えが遅くても、後に打った文字はその後に届く。失敗しても後のキーは送る
	test('keeps keys in order behind a slow input switch and goes on after a failure', async () => {
		const { view, inputs, hooks } = setup();
		const failures: string[] = [];
		store.add(view.onDidFail(error => failures.push(error.message)));
		const key = (code: string, keyValue: string, ctrlKey = false) => view.element.dispatchEvent(new KeyboardEvent('keydown', { code, key: keyValue, ctrlKey, bubbles: true }));
		const sent = () => inputs.map(input => input.kind === 'key' ? input.code : input.kind);
		let releaseSlow!: () => void;
		hooks.send = input => input.kind === 'inputSwitch' ? new Promise<void>(resolve => releaseSlow = resolve) : Promise.resolve();
		key('Space', ' ', true);
		key('KeyA', 'a');
		await settleKeys();
		const whileSlow = sent();
		releaseSlow();
		await settleKeys();
		const afterSlow = sent();
		hooks.send = input => input.kind === 'key' && input.code === 'KeyB' ? Promise.reject(new Error('socket closed')) : Promise.resolve();
		key('KeyB', 'b');
		key('KeyC', 'c');
		await settleKeys();
		assert.deepStrictEqual({ whileSlow, afterSlow, afterFailure: sent(), failures }, {
			whileSlow: ['inputSwitch'],
			afterSlow: ['inputSwitch', 'KeyA'],
			afterFailure: ['inputSwitch', 'KeyA', 'KeyB', 'KeyC'],
			failures: ['socket closed'],
		});
	});

	// 復号できない codec なら、繰り返し key frame を求めずに 1 回だけ知らせて止める
	test('gives up once when the codec cannot be decoded, and after repeated decode errors', async () => {
		const unsupported = setup(false);
		const reasons: string[] = [];
		store.add(unsupported.view.onDidGiveUp(reason => reasons.push(reason)));
		unsupported.view.start();
		unsupported.send({ kind: 'config', data: VSBuffer.wrap(new Uint8Array(SPS)) });
		for (let pts = 1; pts <= 3; pts++) {
			unsupported.send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x65])), key: true, pts });
			await unsupported.settle();
		}
		const failing = setup();
		const failingReasons: string[] = [];
		store.add(failing.view.onDidGiveUp(reason => failingReasons.push(reason)));
		failing.view.start();
		failing.send({ kind: 'config', data: VSBuffer.wrap(new Uint8Array(SPS)) });
		for (let pts = 1; pts <= 5; pts++) {
			failing.send({ kind: 'frame', data: VSBuffer.wrap(new Uint8Array([0, 0, 0, 1, 0x65])), key: true, pts });
			await failing.settle();
			failing.decoders[failing.decoders.length - 1]?.init.error(new DOMException('broken'));
		}
		assert.deepStrictEqual({
			unsupported: { reasons: reasons.length, decoders: unsupported.decoders.length, resets: unsupported.resets.length, listening: unsupported.listeners() },
			failing: { reasons: failingReasons.length, decoders: failing.decoders.length, resets: failing.resets.length, listening: failing.listeners() },
		}, {
			unsupported: { reasons: 1, decoders: 0, resets: 0, listening: 0 },
			failing: { reasons: 1, decoders: 3, resets: 2, listening: 0 },
		});
	});
});
