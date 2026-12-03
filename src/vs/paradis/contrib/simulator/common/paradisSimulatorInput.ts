/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// シミュレータのエディタのペインで、人の入力を serve-sim の形に直すための純関数。
//
// 向きの扱い（映像の回し方・画面の上の位置から端末の向きの座標への直し方・下端のホームのジェスチャーの印）は、
// serve-sim 0.1.49 の `src/client/simulator/orientation.ts`（Apache-2.0, Copyright 2026 Evan Bacon）の
// `streamDisplayGeometry`・`rawPointForDisplayPoint`・`rawEdgeForDisplayEdge`・`homeIndicatorEdge` に合わせて書き直した。
// serve-sim の MJPEG は端末の向きのまま流れてくる（横に回しても、生の映像が縦のままのことがある）ので、
// 表示は CSS で回し、入力は回した分を戻して送る。

import { ParadisSimulatorOrientation } from './paradisSimulator.js';

export interface IParadisSimulatorSize {
	readonly width: number;
	readonly height: number;
}

/**
 * 映像（`frame` の画素数）を、縦横の比を保ったまま `area` に収まる一番大きな大きさにする（CSS の px）。
 * 大きさが分からないときは 0。
 */
export function paradisSimulatorFitSize(area: IParadisSimulatorSize, frame: IParadisSimulatorSize): IParadisSimulatorSize {
	if (area.width <= 0 || area.height <= 0 || frame.width <= 0 || frame.height <= 0) {
		return { width: 0, height: 0 };
	}
	const scale = Math.min(area.width / frame.width, area.height / frame.height);
	return { width: Math.floor(frame.width * scale), height: Math.floor(frame.height * scale) };
}

/**
 * 画面の上の位置（`clientX`・`clientY`）を、映像の矩形に対する 0〜1 に直す。矩形の外は端に寄せる
 * （ドラッグで映像の外へ出ても、端で動き続けるように）。矩形の大きさが 0 なら undefined。
 */
export function paradisSimulatorPointFromClient(rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }, clientX: number, clientY: number): { readonly x: number; readonly y: number } | undefined {
	if (rect.width <= 0 || rect.height <= 0) {
		return undefined;
	}
	const clamp = (value: number) => Math.min(1, Math.max(0, value));
	return { x: clamp((clientX - rect.left) / rect.width), y: clamp((clientY - rect.top) / rect.height) };
}

/** 「回転」のボタンで次に向ける向き（右回り）。知らない向きなら縦。 */
export function paradisSimulatorNextOrientation(current: string | undefined): ParadisSimulatorOrientation {
	switch (current) {
		case 'portrait':
			return 'landscape_right';
		case 'landscape_right':
			return 'portrait_upside_down';
		case 'portrait_upside_down':
			return 'landscape_left';
		case 'landscape_left':
			return 'portrait';
		default:
			return 'portrait';
	}
}

/** `KeyboardEvent.code` → HID の keyboard page（0x07）の usage。 */
const HID_USAGE_BY_CODE: { readonly [code: string]: number } = (() => {
	const table: { [code: string]: number } = {};
	for (let i = 0; i < 26; i++) {
		table[`Key${String.fromCharCode(65 + i)}`] = 0x04 + i;
	}
	for (let i = 1; i <= 9; i++) {
		table[`Digit${i}`] = 0x1e + i - 1;
	}
	table.Digit0 = 0x27;
	Object.assign(table, {
		Enter: 0x28, NumpadEnter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c,
		Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31,
		Semicolon: 0x33, Quote: 0x34, Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38,
		CapsLock: 0x39, Delete: 0x4c, Home: 0x4a, End: 0x4d, PageUp: 0x4b, PageDown: 0x4e,
		ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
		IntlBackslash: 0x64, IntlRo: 0x87, IntlYen: 0x89,
		// JIS のかな（Lang1）と英数（Lang2）。端末側の日本語の IME が入力のモードを切り替える
		Lang1: 0x90, Lang2: 0x91,
		ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
		ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
	});
	return table;
})();

/** キーの物理的な位置（`KeyboardEvent.code`）の HID の usage。対応が無ければ undefined。 */
export function paradisSimulatorHidUsage(code: string): number | undefined {
	return Object.prototype.hasOwnProperty.call(HID_USAGE_BY_CODE, code) ? HID_USAGE_BY_CODE[code] : undefined;
}

/**
 * そのキーの操作をシミュレータへ送るか。Command・Control を押しながらの操作は Para Code の
 * ショートカット（タブを閉じる・コマンドパレットなど）に残し、送らない。IME の変換中も送らない。
 */
export function paradisSimulatorShouldSendKey(event: { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly isComposing: boolean; readonly code: string }): boolean {
	if (event.metaKey || event.ctrlKey || event.isComposing) {
		return false;
	}
	return paradisSimulatorHidUsage(event.code) !== undefined;
}

/**
 * 押したときに「押して離す」をまとめて送るキー（かな・英数）。macOS ではこのキーの keyup が来ないことが
 * あり、離したことを待つと端末側では押したままになるため。
 */
export function paradisSimulatorIsTapOnlyKey(code: string): boolean {
	return code === 'Lang1' || code === 'Lang2';
}

/**
 * 端末の入力の切り替え（Control+Space）か。macOS の「前の入力ソースを選択」が先に取ることが多いので、
 * ページまで届いたときだけ端末へ送る。Command・Option を足した組み合わせは Para Code に残す。
 */
export function paradisSimulatorIsInputSwitchChord(event: { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean; readonly shiftKey: boolean; readonly code: string }): boolean {
	return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.code === 'Space';
}

/** キーを 1 つ送るのを待つ長さ。これを過ぎたら失敗として次のキーへ進む（1 つが返らないだけで後のキーが全部止まらないように）。 */
export const PARADIS_SIMULATOR_KEY_SEND_DEADLINE_MS = 5000;

/** `promise` を `ms` まで待つ。過ぎたら投げる（元の送りは取り消せないので、届くかもしれない）。 */
export async function paradisSimulatorWithinDeadline<T>(promise: Promise<T>, ms = PARADIS_SIMULATOR_KEY_SEND_DEADLINE_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Sending a key took longer than ${ms} ms`)), ms); }),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** 端末の入力の切り替え（Control+Space）を送るときの HID のキーの並び（左の Control を押したまま Space を押して離す）。 */
export const PARADIS_SIMULATOR_INPUT_SWITCH_KEYS: readonly { readonly type: 'down' | 'up'; readonly usage: number }[] = [
	{ type: 'down', usage: 0xe0 },
	{ type: 'down', usage: 0x2c },
	{ type: 'up', usage: 0x2c },
	{ type: 'up', usage: 0xe0 },
];

/** 映している画面の大きさと向き（serve-sim の config）。 */
export interface IParadisSimulatorOrientedSize extends IParadisSimulatorSize {
	readonly orientation?: string;
}

/** 映像の表示の仕方。 */
export interface IParadisSimulatorDisplayGeometry {
	/** 表示する大きさ（横向きなら幅が長い方）。 */
	readonly display: IParadisSimulatorSize;
	/** 映像を CSS で回す角度（0・90・-90・180）。 */
	readonly rotationDegrees: number;
	/** 入力を端末の向きへ戻すときの向き。回していなければ undefined。 */
	readonly inputOrientation: ParadisSimulatorOrientation | undefined;
}

function rotationForOrientation(orientation: string | undefined): number {
	switch (orientation) {
		case 'landscape_left': return 90;
		case 'landscape_right': return -90;
		case 'portrait_upside_down': return 180;
		default: return 0;
	}
}

/**
 * 生の映像の大きさ（`frame`）と端末の向きから、表示の仕方を決める。180° と、横向きなのに生の映像が縦のときだけ
 * CSS で回す（生の映像がもう横なら回さない）。
 */
export function paradisSimulatorDisplayGeometry(frame: IParadisSimulatorOrientedSize): IParadisSimulatorDisplayGeometry {
	const rotation = rotationForOrientation(frame.orientation);
	const sideways = Math.abs(rotation) === 90;
	const rawLandscape = frame.width > frame.height;
	const needsRotation = rotation === 180 || (sideways && !rawLandscape);
	const landscape = sideways || rawLandscape;
	const long = Math.max(frame.width, frame.height);
	const short = Math.min(frame.width, frame.height);
	return {
		display: landscape ? { width: long, height: short } : { width: short, height: long },
		rotationDegrees: needsRotation ? rotation : 0,
		inputOrientation: needsRotation ? frame.orientation as ParadisSimulatorOrientation : undefined,
	};
}

/** 表示の上の 0〜1 の位置を、端末の向き（生の映像）の 0〜1 へ戻す。 */
export function paradisSimulatorRawPoint(orientation: ParadisSimulatorOrientation | undefined, x: number, y: number): { readonly x: number; readonly y: number } {
	switch (orientation) {
		case 'landscape_left': return { x: y, y: 1 - x };
		case 'landscape_right': return { x: 1 - y, y: x };
		case 'portrait_upside_down': return { x: 1 - x, y: 1 - y };
		default: return { x, y };
	}
}

/** HID のタッチの端の印（serve-sim と同じ値）。 */
export const enum ParadisSimulatorTouchEdge {
	None = 0,
	Left = 1,
	Top = 2,
	Bottom = 3,
	Right = 4,
}

/** 下端のこの割合より下で始まったドラッグを、ホームへ戻るジェスチャーとして印を付ける（serve-sim と同じ）。 */
const HOME_INDICATOR_BAND = 0.93;

/**
 * 表示の上で `y` から始まったタッチに付ける端の印（端末の向きへ戻した値）。下端の帯の外なら None。
 */
export function paradisSimulatorTouchEdge(orientation: ParadisSimulatorOrientation | undefined, displayY: number): ParadisSimulatorTouchEdge {
	if (displayY < HOME_INDICATOR_BAND) {
		return ParadisSimulatorTouchEdge.None;
	}
	switch (orientation) {
		case 'landscape_left': return ParadisSimulatorTouchEdge.Right;
		case 'landscape_right': return ParadisSimulatorTouchEdge.Left;
		case 'portrait_upside_down': return ParadisSimulatorTouchEdge.Top;
		default: return ParadisSimulatorTouchEdge.Bottom;
	}
}

/**
 * 映像が途切れたときに読み直すまでの待ち（回目ごと）。これを使い切ったら止めて「再試行」のボタンを出す
 * （端末が起動中のまま映像だけ出ないときに、止める・始めるを繰り返さないように）。
 */
export const PARADIS_SIMULATOR_STALL_RETRY_DELAYS_MS: readonly number[] = [5000, 10_000, 20_000, 40_000];

/** `attempt` 回目（0 から）の途切れのあと、読み直すまでの待ち。使い切っていれば undefined（止める）。 */
export function paradisSimulatorStallRetryDelay(attempt: number): number | undefined {
	return PARADIS_SIMULATOR_STALL_RETRY_DELAYS_MS[attempt];
}

/**
 * 映像が届かないときに知らせへ出す理由を選ぶ。流れが終わった理由（shared process から届いたもの）、
 * ホストが起きない理由（`getStatus` の `hostError`）の順に使い、どちらも無ければ undefined（汎用の文を出す）。
 */
export function paradisSimulatorStallReason(streamReason: string | undefined, hostError: string | undefined): string | undefined {
	return streamReason?.trim() || hostError?.trim() || undefined;
}

/** 1 文字ぶんのキーの押し方（US 配列）。 */
export interface IParadisSimulatorKeystroke {
	readonly usage: number;
	readonly shift: boolean;
}

const SHIFTED_DIGITS = ')!@#$%^&*(';
const SYMBOL_KEYS: { readonly [char: string]: readonly [code: string, shift: boolean] } = {
	' ': ['Space', false], '\n': ['Enter', false], '\t': ['Tab', false],
	'-': ['Minus', false], '_': ['Minus', true], '=': ['Equal', false], '+': ['Equal', true],
	'[': ['BracketLeft', false], '{': ['BracketLeft', true], ']': ['BracketRight', false], '}': ['BracketRight', true],
	'\\': ['Backslash', false], '|': ['Backslash', true], ';': ['Semicolon', false], ':': ['Semicolon', true],
	'\'': ['Quote', false], '"': ['Quote', true], '`': ['Backquote', false], '~': ['Backquote', true],
	',': ['Comma', false], '<': ['Comma', true], '.': ['Period', false], '>': ['Period', true],
	'/': ['Slash', false], '?': ['Slash', true],
};

/**
 * 文字列を、HID のキーで打てる押し方の並びにする（シミュレータのハードウェアキーボードは US 配列）。
 * キーで打てない文字（日本語など）が 1 つでもあれば undefined（呼び出し側は貼り付けで入れる）。
 */
export function paradisSimulatorKeystrokes(input: string): IParadisSimulatorKeystroke[] | undefined {
	const strokes: IParadisSimulatorKeystroke[] = [];
	for (const char of input) {
		let code: string | undefined;
		let shift = false;
		if (/^[a-z]$/.test(char)) {
			code = `Key${char.toUpperCase()}`;
		} else if (/^[A-Z]$/.test(char)) {
			code = `Key${char}`;
			shift = true;
		} else if (/^[0-9]$/.test(char)) {
			code = `Digit${char}`;
		} else if (SHIFTED_DIGITS.includes(char)) {
			code = `Digit${SHIFTED_DIGITS.indexOf(char)}`;
			shift = true;
		} else if (Object.prototype.hasOwnProperty.call(SYMBOL_KEYS, char)) {
			[code, shift] = SYMBOL_KEYS[char];
		}
		const usage = code ? paradisSimulatorHidUsage(code) : undefined;
		if (usage === undefined) {
			return undefined;
		}
		strokes.push({ usage, shift });
	}
	return strokes;
}

/** mobile_type_text の 1 段。キーで打つか、クリップボードへ写して貼るか。 */
export type ParadisSimulatorTextStep =
	| { readonly kind: 'keys'; readonly strokes: readonly IParadisSimulatorKeystroke[] }
	| { readonly kind: 'paste'; readonly text: string };

/**
 * 文字列の入れ方を決める。HID のキーは端末のキーボードの言語を通る（日本語のシミュレータでは、外付けキーボードが
 * ローマ字入力になり、`wifi` が「うぃふぃ」、`a.b-c` が「あ。bーc」になる。Mac で実測）。貼り付けは IME を通らない。
 *  - 数字・改行・タブだけなら、キーで打つ（数字は変換されない。貼り付けを受けない暗証番号の欄にも入る）
 *  - それ以外は、改行とタブで区切り、文字の並びは貼り付け、改行（Enter）とタブはキーで送る
 * 何も入れるものが無ければ空の配列。
 */
export function paradisSimulatorTextPlan(input: string): ParadisSimulatorTextStep[] {
	const text = input.replace(/\r\n?/g, '\n');
	const keys = (part: string): ParadisSimulatorTextStep[] => {
		const strokes = part ? paradisSimulatorKeystrokes(part) : undefined;
		return strokes ? [{ kind: 'keys', strokes }] : [];
	};
	if (/^[0-9\n\t]*$/.test(text)) {
		return keys(text);
	}
	return text.split(/([\n\t]+)/).flatMap<ParadisSimulatorTextStep>(part => /^[\n\t]+$/.test(part) ? keys(part) : part ? [{ kind: 'paste', text: part }] : []);
}

/**
 * `xcrun simctl io <udid> screenshot` が、画面が 2 つある端末（iPhone Duo）で返す断りの文から、撮る画面の番号を選ぶ。
 * 文の形（Xcode 27.2 で実測）:
 *
 *     Cannot choose between 2 displays. Specify one with --display:
 *         --display=3  LCD-1 (primary-1) 2007x2853
 *         --display=1  LCD (primary) 1398x2034
 *
 * `shown`（serve-sim が映している画面の画素数）と同じ大きさのもの（向きは問わない）を選ぶ。無ければ `(primary)` の
 * もの、それも無ければ先頭。この断りの文でなければ undefined。
 */
export function paradisPickSimctlDisplay(message: string, shown?: { readonly width: number; readonly height: number }): string | undefined {
	if (!/Cannot choose between \d+ displays/.test(message)) {
		return undefined;
	}
	const displays = [...message.matchAll(/--display=(?<id>\S+)\s+(?<label>.*?)\s+(?<width>\d+)x(?<height>\d+)\s*$/gm)].map(match => ({
		id: match.groups!.id,
		primary: /\(primary\)/.test(match.groups!.label),
		width: Number(match.groups!.width),
		height: Number(match.groups!.height),
	}));
	const sameSize = shown && displays.find(display => (display.width === shown.width && display.height === shown.height) || (display.width === shown.height && display.height === shown.width));
	return (sameSize ?? displays.find(display => display.primary) ?? displays[0])?.id;
}

/** iPhone Duo の外と内の画面の画素数（serve-sim 0.1.49 の device-pose.ts の DUO_COVER_SIZE・DUO_INNER_SIZE）。 */
const DUO_COVER_LONG_SIDE = 2034;
const DUO_INNER_LONG_SIDE = 2853;

function duoPanelBySize(config: { readonly width: number; readonly height: number }): 'cover' | 'inner' | undefined {
	const long = Math.max(config.width, config.height);
	if (Math.abs(long - DUO_INNER_LONG_SIDE) <= 2) {
		return 'inner';
	}
	if (Math.abs(long - DUO_COVER_LONG_SIDE) <= 2) {
		return 'cover';
	}
	return undefined;
}

/** simctl の端末の型が iPhone Duo か（`com.apple.CoreSimulator.SimDeviceType.iPhone-Duo`。Xcode 27.2 で実測）。 */
const DUO_DEVICE_TYPE = /\.SimDeviceType\.iPhone-Duo(?:-|$)/;

/**
 * 折りたたみの端末（iPhone Duo）か。開閉のバーと mobile_fold はどちらもここで見る。
 *
 * 開き具合（`hingeDegrees`）の有無では決めない: Xcode 27.2 では serve-sim が開き具合を読めず、1 度開閉するまで
 * 入らない。材料は次の順:
 *  1. 開き具合が入っていれば折りたたみ（serve-sim が折りたたみの端末にだけ入れる）
 *  2. simctl の端末の型が分かれば、それが iPhone Duo かどうか（映像の大きさは見ない）
 *  3. 型が分からないときだけ、映像の長い辺が Duo の外か内の画面の画素数か
 */
export function paradisSimulatorIsFoldable(
	device: { readonly deviceTypeIdentifier?: string } | undefined,
	config: { readonly width: number; readonly height: number; readonly hingeDegrees?: number } | undefined,
): boolean {
	if (config?.hingeDegrees !== undefined) {
		return true;
	}
	if (device?.deviceTypeIdentifier !== undefined) {
		return DUO_DEVICE_TYPE.test(device.deviceTypeIdentifier);
	}
	return !!config && duoPanelBySize(config) !== undefined;
}

/**
 * 映している画面（外 cover / 内 inner）を、映像の大きさから決める。大きさが Duo のどちらでもなければ、開き具合
 * （90° より閉じていれば外）で推定する。大きさでも開き具合でも決まらなければ undefined。
 * iOS 27.2 では閉じても内のまま映ることがある（Mac で実測）ので、開き具合だけでは決めない。
 * 折りたたみの端末かどうかは見ない（呼ぶ側が先に `paradisSimulatorIsFoldable` で確かめる）。
 */
export function paradisSimulatorDuoPanel(config: { readonly width: number; readonly height: number; readonly hingeDegrees?: number }): 'cover' | 'inner' | undefined {
	const bySize = duoPanelBySize(config);
	if (bySize || config.hingeDegrees === undefined) {
		return bySize;
	}
	return config.hingeDegrees < 90 ? 'cover' : 'inner';
}
