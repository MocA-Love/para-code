/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisPickSimctlDisplay, paradisSimulatorTextPlan, paradisSimulatorDuoPanel, paradisSimulatorIsFoldable, paradisSimulatorDisplayGeometry, paradisSimulatorKeystrokes, paradisSimulatorStallReason, paradisSimulatorStallRetryDelay, paradisSimulatorFitSize, paradisSimulatorHidUsage, paradisSimulatorIsInputSwitchChord, paradisSimulatorIsTapOnlyKey, paradisSimulatorNextOrientation, paradisSimulatorPointFromClient, paradisSimulatorRawPoint, paradisSimulatorShouldSendKey, paradisSimulatorTouchEdge } from '../../common/paradisSimulatorInput.js';

suite('Paradis simulator: human input', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('fits the frame into the area and maps pointer positions to 0..1', () => {
		const rect = { left: 100, top: 50, width: 200, height: 400 };
		assert.deepStrictEqual({
			tall: paradisSimulatorFitSize({ width: 800, height: 600 }, { width: 1206, height: 2622 }),
			wide: paradisSimulatorFitSize({ width: 800, height: 600 }, { width: 2622, height: 1206 }),
			unknown: paradisSimulatorFitSize({ width: 800, height: 600 }, { width: 0, height: 0 }),
			centre: paradisSimulatorPointFromClient(rect, 200, 250),
			corner: paradisSimulatorPointFromClient(rect, 100, 50),
			outside: paradisSimulatorPointFromClient(rect, 0, 1000),
			empty: paradisSimulatorPointFromClient({ left: 0, top: 0, width: 0, height: 0 }, 1, 1),
		}, {
			tall: { width: 275, height: 600 },
			wide: { width: 800, height: 367 },
			unknown: { width: 0, height: 0 },
			centre: { x: 0.5, y: 0.5 },
			corner: { x: 0, y: 0 },
			outside: { x: 0, y: 1 },
			empty: undefined,
		});
	});

	test('rotates clockwise through the four orientations', () => {
		assert.deepStrictEqual(['portrait', 'landscape_right', 'portrait_upside_down', 'landscape_left', 'sideways', undefined].map(paradisSimulatorNextOrientation),
			['landscape_right', 'portrait_upside_down', 'landscape_left', 'portrait', 'portrait', 'portrait']);
	});

	// Command・Control 付きは Para Code のショートカットに残す。IME の変換中も送らない
	test('maps keys to HID usages and keeps shortcuts for Para Code', () => {
		const key = (code: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; isComposing: boolean }> = {}) => paradisSimulatorShouldSendKey({ code, metaKey: false, ctrlKey: false, isComposing: false, ...extra });
		assert.deepStrictEqual({
			usages: ['KeyA', 'KeyZ', 'Digit1', 'Digit0', 'Enter', 'Backspace', 'Space', 'ArrowUp', 'ShiftLeft', 'Lang1', 'Lang2', 'F13'].map(paradisSimulatorHidUsage),
			send: [key('KeyA'), key('KeyW', { metaKey: true }), key('KeyC', { ctrlKey: true }), key('KeyA', { isComposing: true }), key('F13')],
		}, {
			usages: [0x04, 0x1d, 0x1e, 0x27, 0x28, 0x2a, 0x2c, 0x52, 0xe1, 0x90, 0x91, undefined],
			send: [true, false, false, false, false],
		});
	});

	// Control+Space だけを端末の入力の切り替えにし、Command・Option を足したものは Para Code に残す
	test('treats only Control+Space as the input switch of the device', () => {
		const chord = (code: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => paradisSimulatorIsInputSwitchChord({ code, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, ...extra });
		assert.deepStrictEqual(
			[chord('Space'), chord('Space', { ctrlKey: false }), chord('Space', { metaKey: true }), chord('Space', { altKey: true }), chord('Space', { shiftKey: true }), chord('KeyA'), paradisSimulatorIsTapOnlyKey('Lang1'), paradisSimulatorIsTapOnlyKey('Space')],
			[true, false, false, false, false, false, true, false],
		);
	});

	// serve-sim の参照のクライアント（src/client/simulator/orientation.ts）と同じ: 生の映像が縦のまま横に回したときと 180° だけ CSS で回し、
	// 入力は回した分を戻す。下端で始まるドラッグには、向きに合わせたホームの端の印を付ける
	test('rotates the picture like the serve-sim client and maps taps and the home edge back to the device', () => {
		const portraitRaw = { width: 1206, height: 2622 };
		assert.deepStrictEqual({
			portrait: paradisSimulatorDisplayGeometry({ ...portraitRaw, orientation: 'portrait' }),
			leftRawPortrait: paradisSimulatorDisplayGeometry({ ...portraitRaw, orientation: 'landscape_left' }),
			leftRawLandscape: paradisSimulatorDisplayGeometry({ width: 2622, height: 1206, orientation: 'landscape_left' }),
			upsideDown: paradisSimulatorDisplayGeometry({ ...portraitRaw, orientation: 'portrait_upside_down' }),
			points: [
				paradisSimulatorRawPoint(undefined, 0.2, 0.3),
				paradisSimulatorRawPoint('landscape_left', 0.2, 0.3),
				paradisSimulatorRawPoint('landscape_right', 0.2, 0.3),
				paradisSimulatorRawPoint('portrait_upside_down', 0.2, 0.3),
			],
			edges: [paradisSimulatorTouchEdge(undefined, 0.5), paradisSimulatorTouchEdge(undefined, 0.95), paradisSimulatorTouchEdge('landscape_left', 0.95), paradisSimulatorTouchEdge('landscape_right', 0.95), paradisSimulatorTouchEdge('portrait_upside_down', 0.95)],
		}, {
			portrait: { display: { width: 1206, height: 2622 }, rotationDegrees: 0, inputOrientation: undefined },
			leftRawPortrait: { display: { width: 2622, height: 1206 }, rotationDegrees: 90, inputOrientation: 'landscape_left' },
			leftRawLandscape: { display: { width: 2622, height: 1206 }, rotationDegrees: 0, inputOrientation: undefined },
			upsideDown: { display: { width: 1206, height: 2622 }, rotationDegrees: 180, inputOrientation: 'portrait_upside_down' },
			points: [{ x: 0.2, y: 0.3 }, { x: 0.3, y: 0.8 }, { x: 0.7, y: 0.2 }, { x: 0.8, y: 0.7 }],
			edges: [0, 3, 4, 1, 2],
		});
	});

	test('types ASCII with the US keyboard and leaves other text to the clipboard', () => {
		assert.deepStrictEqual({
			ascii: paradisSimulatorKeystrokes('aZ1!'),
			japanese: paradisSimulatorKeystrokes('aあ'),
		}, {
			ascii: [{ usage: 0x04, shift: false }, { usage: 0x1d, shift: true }, { usage: 0x1e, shift: false }, { usage: 0x1e, shift: true }],
			japanese: undefined,
		});
	});

	test('plans digits and line breaks as keys and every other run of text as a paste', () => {
		const enter = { usage: 0x28, shift: false };
		assert.deepStrictEqual([
			paradisSimulatorTextPlan('42'),
			paradisSimulatorTextPlan('wifi'),
			paradisSimulatorTextPlan('a 1\nb\r\n'),
			paradisSimulatorTextPlan('\n'),
			paradisSimulatorTextPlan(''),
		], [
			[{ kind: 'keys', strokes: [{ usage: 0x21, shift: false }, { usage: 0x1f, shift: false }] }],
			[{ kind: 'paste', text: 'wifi' }],
			[{ kind: 'paste', text: 'a 1' }, { kind: 'keys', strokes: [enter] }, { kind: 'paste', text: 'b' }, { kind: 'keys', strokes: [enter] }],
			[{ kind: 'keys', strokes: [enter] }],
			[],
		]);
	});

	// 途切れたら 5・10・20・40 秒待って読み直し、使い切ったら止める（止める・始めるを繰り返さない）
	test('backs off before re-reading a stalled stream and then gives up', () => {
		assert.deepStrictEqual([0, 1, 2, 3, 4].map(paradisSimulatorStallRetryDelay), [5000, 10_000, 20_000, 40_000, undefined]);
	});

	test('tells the Duo cover and inner screens apart by the frame size before the hinge', () => {
		assert.deepStrictEqual([
			paradisSimulatorDuoPanel({ width: 2007, height: 2853, hingeDegrees: 0 }),
			paradisSimulatorDuoPanel({ width: 1398, height: 2034, hingeDegrees: 180 }),
			paradisSimulatorDuoPanel({ width: 1000, height: 1000, hingeDegrees: 30 }),
			paradisSimulatorDuoPanel({ width: 1206, height: 2622 }),
		], ['inner', 'cover', 'cover', undefined]);
	});

	// 折りたたみかどうかは開き具合の有無で決めない（Xcode 27.2 では 1 度開閉するまで開き具合が読めない）。
	// 端末の型を主にし、型が分からないときだけ映像の長い辺（2034・2853）で見る
	test('decides whether a device folds by its device type, then by the frame size', () => {
		const duo = { deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo' };
		const flat = { deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' };
		assert.deepStrictEqual({
			duoWithoutHinge: paradisSimulatorIsFoldable(duo, { width: 2007, height: 2853 }),
			duoScaledStream: paradisSimulatorIsFoldable(duo, { width: 1000, height: 1422 }),
			duoWithoutConfig: paradisSimulatorIsFoldable(duo, undefined),
			flatByType: paradisSimulatorIsFoldable(flat, { width: 1206, height: 2622 }),
			flatByTypeEvenAtDuoSize: paradisSimulatorIsFoldable(flat, { width: 2007, height: 2853 }),
			noTypeInnerSize: paradisSimulatorIsFoldable({}, { width: 2007, height: 2853 }),
			noTypeCoverSizeLandscape: paradisSimulatorIsFoldable(undefined, { width: 2034, height: 1398 }),
			noTypeOtherSize: paradisSimulatorIsFoldable({}, { width: 1206, height: 2622 }),
			noTypeNoConfig: paradisSimulatorIsFoldable(undefined, undefined),
			hingeKnown: paradisSimulatorIsFoldable({}, { width: 1000, height: 1000, hingeDegrees: 30 }),
			panelsWithoutHinge: [
				paradisSimulatorDuoPanel({ width: 2007, height: 2853 }),
				paradisSimulatorDuoPanel({ width: 1398, height: 2034 }),
				paradisSimulatorDuoPanel({ width: 1000, height: 1422 }),
			],
		}, {
			duoWithoutHinge: true,
			duoScaledStream: true,
			duoWithoutConfig: true,
			flatByType: false,
			flatByTypeEvenAtDuoSize: false,
			noTypeInnerSize: true,
			noTypeCoverSizeLandscape: true,
			noTypeOtherSize: false,
			noTypeNoConfig: false,
			hingeKnown: true,
			panelsWithoutHinge: ['inner', 'cover', undefined],
		});
	});

	// 映像が届かない知らせの理由: 流れが終わった理由、ホストが起きない理由の順。どちらも無ければ汎用の文（undefined）
	test('picks the stream reason first, then the host error', () => {
		assert.deepStrictEqual([
			paradisSimulatorStallReason('The simulator host answered 404 for the video stream', 'host down'),
			paradisSimulatorStallReason(undefined, 'The simulator host did not become ready in time'),
			paradisSimulatorStallReason('  ', ''),
			paradisSimulatorStallReason(undefined, undefined),
		], [
			'The simulator host answered 404 for the video stream',
			'The simulator host did not become ready in time',
			undefined,
			undefined,
		]);
	});
	// 文は Xcode 27.2 の iPhone Duo で実測したもの
	test('picks the display simctl must be told to capture on a device with two screens', () => {
		const refusal = 'xcrun simctl io failed: An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=22):\nCannot choose between 2 displays. Specify one with --display:\n    --display=3  LCD-1 (primary-1) 2007x2853\n    --display=1  LCD (primary) 1398x2034\nInvalid argument';
		assert.deepStrictEqual([
			paradisPickSimctlDisplay(refusal, { width: 2007, height: 2853 }),
			paradisPickSimctlDisplay(refusal, { width: 2034, height: 1398 }),
			paradisPickSimctlDisplay(refusal, { width: 10, height: 10 }),
			paradisPickSimctlDisplay(refusal),
			paradisPickSimctlDisplay('xcrun simctl io failed: Invalid device'),
		], ['3', '1', '1', '1', undefined]);
	});
});
