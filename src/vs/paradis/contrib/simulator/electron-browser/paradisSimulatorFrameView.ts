/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// シミュレータの 1 台ぶんの映像と、人の入力（タップ・ドラッグ・キー）。
//
// 映像は shared process から 1 枚ずつ届く JPEG を Blob URL にして <img> へ差す（workbench の CSP の img-src に
// blob: がある）。<img> が描き終えたら前の Blob URL を放し、shared process へ受け取りの返事を返す
// （返事を待ってから次が来るので、renderer が追いつかないときは最新の 1 枚だけが届く）。
// 購読は {@link start} から {@link stop} まで。タブを閉じた・窓を閉じたときは dispose で購読と Blob URL を放す。
//
// 人の入力は台帳を見ない（利用者本人の操作のため）。座標は映像の矩形に対する 0〜1。端末を回したとき、生の映像が
// 縦のままなら CSS で回して見せ、入力は回した分を戻して送る（paradisSimulatorInput.ts の向きの扱い）。
//
// serve-sim は画面が変わらなくても 1 秒ごとに最後の 1 枚を送り直すので、映像が {@link STALL_MS} の間描けなければ
// 流れが切れたとみなして {@link ParadisSimulatorFrameView.onDidStall} で知らせる（端末が止まった・ホストが落ちた、
// など。エディタが理由と「再試行」を出し、様子を読み直して購読し直す）。shared process が流れの終わりを理由つきで
// 送ってきたら（`ended`）、待たずにすぐ知らせる。届いた 1 枚を <img> が描けなかった（壊れた JPEG）ときは描けた数に
// 数えない（数えると、壊れた 1 枚が届き続ける限り途切れの判定が延び続け、黒いまま何も出ない）。

import * as dom from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IParadisSimulatorScreenConfig, ParadisSimulatorInput, ParadisSimulatorStreamEvent } from '../common/paradisSimulator.js';
import { IParadisSimulatorDisplayGeometry, IParadisSimulatorSize, ParadisSimulatorTouchEdge, paradisSimulatorDisplayGeometry, paradisSimulatorFitSize, PARADIS_SIMULATOR_INPUT_SWITCH_KEYS, paradisSimulatorHidUsage, paradisSimulatorIsInputSwitchChord, paradisSimulatorIsTapOnlyKey, paradisSimulatorPointFromClient, paradisSimulatorRawPoint, paradisSimulatorShouldSendKey, paradisSimulatorTouchEdge, paradisSimulatorWithinDeadline } from '../common/paradisSimulatorInput.js';
import { IParadisSimulatorClient } from './paradisSimulatorClient.js';

const $ = dom.$;

/** Escape を続けて押したとみなす間隔。 */
export const PARADIS_SIMULATOR_DOUBLE_ESCAPE_MS = 600;

/** この間映像が届かなければ、流れが切れたとみなす（serve-sim は 1 秒ごとに送り直す）。 */
export const PARADIS_SIMULATOR_STALL_MS = 5000;

/**
 * 購読を始めてから最初の 1 枚までの保険の期限。最初の 1 枚が来るまでは購読を切らず、shared process の判定
 * （ホストの失敗はすぐ、頭が来なければホストの準備の後 15 秒で `ended`）を待つ。ホストの準備（最長 20 秒）と
 * 頭の期限（15 秒）を足したより長くする。5 秒で切ると、shared process の 15 秒の判定が毎回取り消され、
 * 「取り込みが始まらない」がペインに届かなかった。
 */
export const PARADIS_SIMULATOR_FIRST_FRAME_TIMEOUT_MS = 45_000;

/**
 * 映像の枠（iOS の画像・Android の canvas を包む、キー入力を受ける要素）の読み上げ。キー入力を端末へそのまま送る
 * 面なので application にし、端末の名前と、帯の「Esc を 2 回で外へ」の説明を付ける。
 */
export function paradisLabelSimulatorScreen(element: HTMLElement, deviceName: string, keyHint: HTMLElement | undefined): void {
	element.setAttribute('role', 'application');
	element.setAttribute('aria-roledescription', localize('paradis.simulator.screenRole', "端末の画面"));
	element.setAttribute('aria-label', localize('paradis.simulator.screenLabel', "{0} の画面", deviceName));
	if (keyHint?.id) {
		element.setAttribute('aria-describedby', keyHint.id);
	}
}

/** 映像が描けないときに知らせるもの。 */
export interface IParadisSimulatorStall {
	readonly reason?: string;
	/** ホストが端末の取り込みを始めなかった（映像の要求に応答の頭が返らなかった）。 */
	readonly captureNotStarted?: boolean;
}

/** Blob URL を作る・放す口（テストで差し替える）。 */
export interface IParadisSimulatorObjectUrls {
	create(blob: Blob): string;
	revoke(url: string): void;
}

const realObjectUrls: IParadisSimulatorObjectUrls = {
	create: blob => URL.createObjectURL(blob),
	revoke: url => URL.revokeObjectURL(url),
};

export class ParadisSimulatorFrameView extends Disposable {

	readonly element: HTMLElement;
	private readonly _image: HTMLImageElement;

	private readonly _subscription = this._register(new MutableDisposable());
	/** 今 <img> に差している URL と、描き終えるのを待っている URL。 */
	private _shownUrl: string | undefined;
	private _pendingUrl: string | undefined;
	private _shownBytes: Uint8Array | undefined;
	private _pendingBytes: Uint8Array | undefined;
	private _frameSize: IParadisSimulatorSize = { width: 0, height: 0 };
	private _areaSize: IParadisSimulatorSize = { width: 0, height: 0 };
	private _orientation: string | undefined;
	private _geometry: IParadisSimulatorDisplayGeometry = paradisSimulatorDisplayGeometry({ width: 0, height: 0 });
	private _gestureEdge = ParadisSimulatorTouchEdge.None;
	private readonly _stall: RunOnceScheduler;
	/** 最初の 1 枚を待っている間の知らせ（購読は切らない）。 */
	private readonly _waiting: RunOnceScheduler;
	/** 最後に届いた 1 枚を <img> が描けなかった。 */
	private _lastFrameUndecodable = false;
	/** 今の購読で 1 枚でも描けたか・描けない 1 枚が来たか。 */
	private _drawnSinceStart = false;
	private _failedSinceStart = false;

	private readonly _onDidWait = this._register(new Emitter<void>());
	/** 購読を始めて {@link PARADIS_SIMULATOR_STALL_MS} たっても最初の 1 枚が来ない（まだ待っている）。 */
	readonly onDidWait = this._onDidWait.event;

	private readonly _onDidStall = this._register(new Emitter<IParadisSimulatorStall>());
	/** 購読しているのに映像が描けない（流れが切れた）。分かっていれば理由を渡す。 */
	readonly onDidStall = this._onDidStall.event;

	private readonly _onDidChangeFrameSize = this._register(new Emitter<IParadisSimulatorSize>());
	/** 映像の画素数が変わった（回転・Duo の外と内の切り替え）。 */
	readonly onDidChangeFrameSize = this._onDidChangeFrameSize.event;

	private readonly _onDidDrawFrame = this._register(new Emitter<void>());
	/** 1 枚を描き終えた。 */
	readonly onDidDrawFrame = this._onDidDrawFrame.event;

	private readonly _onDidRequestExit = this._register(new Emitter<void>());
	/** Escape を続けて 2 回押した（フォーカスをシミュレータの外へ出したい）。 */
	readonly onDidRequestExit = this._onDidRequestExit.event;
	private _lastEscapeAt = 0;

	private readonly _onDidFail = this._register(new Emitter<Error>());
	readonly onDidFail = this._onDidFail.event;

	private readonly _pressedKeys = new Map<string, number>();
	/** キーを送る列（{@link _sendKeys}）。 */
	private _keyQueue: Promise<void> = Promise.resolve();
	private _pointerId: number | undefined;
	private _pendingMove: { readonly x: number; readonly y: number } | undefined;
	private _moveScheduled = false;

	constructor(
		container: HTMLElement,
		private readonly _udid: string,
		private readonly _client: IParadisSimulatorClient,
		private readonly _urls: IParadisSimulatorObjectUrls = realObjectUrls,
	) {
		super();
		this.element = dom.append(container, $('.paradis-simulator-screen'));
		this.element.tabIndex = 0;
		this._image = dom.append(this.element, $<HTMLImageElement>('img.paradis-simulator-frame'));
		this._image.draggable = false;
		this._image.alt = '';
		this._register(dom.addDisposableListener(this._image, 'load', () => this._onImageLoaded()));
		this._register(dom.addDisposableListener(this._image, 'error', () => this._onImageFailed()));
		this._stall = this._register(new RunOnceScheduler(() => this._onDidStall.fire({ reason: this._lastFrameUndecodable ? localize('paradis.simulator.undecodable', "届いた映像を表示できませんでした。") : undefined }), PARADIS_SIMULATOR_STALL_MS));
		this._waiting = this._register(new RunOnceScheduler(() => this._onDidWait.fire(), PARADIS_SIMULATOR_STALL_MS));
		this._registerPointer();
		this._registerKeys();
		this._register(toDisposable(() => {
			// タブを閉じる・別の端末へ替えるときに押したままのキーを端末で離す（列の後ろに並ぶので、先の押す操作より後に届く）
			this._releaseKeys();
			this._releaseUrls();
			// 同じエディタのペインで別のタブを映すときに、前の画面の場所が残らないように
			this.element.remove();
		}));
	}

	/** 今映している 1 枚の JPEG（Duo の外の画面の小窓に、閉じていたときの最後の 1 枚を残すため）。 */
	get currentFrame(): Uint8Array | undefined {
		return this._shownBytes;
	}

	/** 購読しているか（テスト・診断用）。 */
	get isStreaming(): boolean {
		return !!this._subscription.value;
	}

	/** 映像の購読を始める（エディタが見えたとき）。 */
	start(): void {
		if (this._subscription.value) {
			return;
		}
		const store = new DisposableStore();
		store.add(this._client.onFrames(this._udid)(message => this._onStreamEvent(message)));
		store.add(toDisposable(() => {
			this._stall.cancel();
			this._waiting.cancel();
		}));
		this._lastFrameUndecodable = false;
		this._drawnSinceStart = false;
		this._failedSinceStart = false;
		this._subscription.value = store;
		// 最初の 1 枚までは保険の期限だけ置き、5 秒では知らせだけ出す（購読は切らない）
		this._stall.schedule(PARADIS_SIMULATOR_FIRST_FRAME_TIMEOUT_MS);
		this._waiting.schedule();
	}

	/** 購読を外す（エディタが見えなくなったとき）。端末のセッションは shared process 側に残る。 */
	stop(): void {
		this._subscription.clear();
		this._releaseKeys();
	}

	/** 端末の向き（serve-sim の config）。回転したら渡し直す。 */
	setScreenConfig(config: IParadisSimulatorScreenConfig): void {
		if (config.orientation !== this._orientation) {
			this._orientation = config.orientation;
			this._applySize();
		}
	}

	/** 映像を置ける広さ（エディタの帯を除いた大きさ）。 */
	layout(area: IParadisSimulatorSize): void {
		this._areaSize = area;
		this._applySize();
	}

	focus(): void {
		this.element.focus();
	}

	private _onStreamEvent(message: ParadisSimulatorStreamEvent): void {
		if (this._store.isDisposed) {
			return;
		}
		if (message.kind === 'ended') {
			// shared process で流れが終わった。途切れの判定を待たずに理由を知らせる
			if (this._subscription.value) {
				this._stall.cancel();
				this._waiting.cancel();
				this._onDidStall.fire({ reason: message.reason, captureNotStarted: message.captureNotStarted === true });
			}
			return;
		}
		const bytes = message.jpeg.buffer.slice();
		const url = this._urls.create(new Blob([bytes], { type: 'image/jpeg' }));
		this._pendingBytes = bytes;
		if (this._pendingUrl) {
			// 描き終える前に次が来た（返事より先には来ないはずだが、念のため前の分を放す）
			this._urls.revoke(this._pendingUrl);
		}
		this._pendingUrl = url;
		this._image.src = url;
	}

	private _onImageLoaded(): void {
		const url = this._pendingUrl;
		if (!url || this._image.src !== url) {
			return;
		}
		this._pendingUrl = undefined;
		if (this._shownUrl) {
			this._urls.revoke(this._shownUrl);
		}
		this._shownUrl = url;
		this._shownBytes = this._pendingBytes;
		this._pendingBytes = undefined;
		this._lastFrameUndecodable = false;
		const size = { width: this._image.naturalWidth, height: this._image.naturalHeight };
		if (size.width !== this._frameSize.width || size.height !== this._frameSize.height) {
			this._frameSize = size;
			this._applySize();
			this._onDidChangeFrameSize.fire(size);
		}
		this._onDidDrawFrame.fire();
		if (this._subscription.value) {
			// 途切れの判定は、描けた 1 枚で延ばす（届いただけでは延ばさない）
			this._drawnSinceStart = true;
			this._waiting.cancel();
			this._stall.schedule();
			this._ack();
		}
	}

	/** 届いた 1 枚を描けなかった。前の 1 枚を出したままにし、描けた数には数えない。返事は返す（返さないと次が来ない）。 */
	private _onImageFailed(): void {
		const url = this._pendingUrl;
		if (!url || this._image.src !== url) {
			return;
		}
		this._pendingUrl = undefined;
		this._pendingBytes = undefined;
		this._urls.revoke(url);
		this._lastFrameUndecodable = true;
		// 最初の 1 枚より前に描けない 1 枚が来たら、保険の期限を待たずに 5 秒で知らせる（届いてはいるので頭の期限は効かない）
		if (this._subscription.value && !this._drawnSinceStart && !this._failedSinceStart) {
			this._failedSinceStart = true;
			this._stall.schedule();
		}
		if (this._shownUrl) {
			this._image.src = this._shownUrl;
		} else {
			this._image.removeAttribute('src');
		}
		if (this._subscription.value) {
			this._ack();
		}
	}

	private _ack(): void {
		this._client.ackFrame(this._udid).catch(error => this._onDidFail.fire(error instanceof Error ? error : new Error(String(error))));
	}

	private _releaseUrls(): void {
		for (const url of [this._pendingUrl, this._shownUrl]) {
			if (url) {
				this._urls.revoke(url);
			}
		}
		this._pendingUrl = undefined;
		this._shownUrl = undefined;
		this._pendingBytes = undefined;
		this._shownBytes = undefined;
		this._image.removeAttribute('src');
	}

	private _applySize(): void {
		this._geometry = paradisSimulatorDisplayGeometry({ ...this._frameSize, orientation: this._orientation });
		const fit = paradisSimulatorFitSize(this._areaSize, this._geometry.display);
		// 横に 90° 回すときは、回す前の <img> の幅と高さを入れ替えておく（回した後の外形が fit になる）
		const sideways = Math.abs(this._geometry.rotationDegrees) === 90;
		this._image.style.width = `${sideways ? fit.height : fit.width}px`;
		this._image.style.height = `${sideways ? fit.width : fit.height}px`;
		this._image.style.transform = this._geometry.rotationDegrees ? `rotate(${this._geometry.rotationDegrees}deg)` : '';
		// 映像の外形（回した後）の分だけ場所を取る
		this.element.style.width = `${fit.width}px`;
		this.element.style.height = `${fit.height}px`;
		// 角丸は画面の短辺の比率（Orca と同じ考え方。機種の枠そのものは後回し）
		this._image.style.borderRadius = `${Math.round(Math.min(fit.width, fit.height) * 0.09)}px`;
	}

	private _send(input: ParadisSimulatorInput): void {
		this._client.sendInput(this._udid, input).catch(error => this._onDidFail.fire(error instanceof Error ? error : new Error(String(error))));
	}

	/** 表示の上の 0〜1 の位置（回した後の外形に対して）。 */
	private _displayPoint(event: PointerEvent): { readonly x: number; readonly y: number } | undefined {
		// 回した <img> の getBoundingClientRect は回した後の外形を返す
		return paradisSimulatorPointFromClient(this._image.getBoundingClientRect(), event.clientX, event.clientY);
	}

	private _touch(phase: 'begin' | 'move' | 'end', display: { readonly x: number; readonly y: number }): void {
		const raw = paradisSimulatorRawPoint(this._geometry.inputOrientation, display.x, display.y);
		this._send({ kind: 'touch', phase, ...raw, ...(this._gestureEdge ? { edge: this._gestureEdge } : {}) });
	}

	private _registerPointer(): void {
		this._register(dom.addDisposableListener(this._image, dom.EventType.POINTER_DOWN, (event: PointerEvent) => {
			if (event.button !== 0 || this._pointerId !== undefined || !this._shownUrl) {
				return;
			}
			const point = this._displayPoint(event);
			if (!point) {
				return;
			}
			event.preventDefault();
			this.element.focus();
			this._pointerId = event.pointerId;
			this._image.setPointerCapture?.(event.pointerId);
			// 下端で始まったドラッグはホームへ戻るジェスチャー（向きに合わせた端の印を、離すまで付ける）
			this._gestureEdge = paradisSimulatorTouchEdge(this._geometry.inputOrientation, point.y);
			this._touch('begin', point);
		}));
		this._register(dom.addDisposableListener(this._image, dom.EventType.POINTER_MOVE, (event: PointerEvent) => {
			if (event.pointerId !== this._pointerId) {
				return;
			}
			this._pendingMove = this._displayPoint(event);
			if (!this._moveScheduled) {
				// 動きは描画の 1 回に 1 度まとめて送る（ポインタの事象は描画より多く来る）
				this._moveScheduled = true;
				dom.getWindow(this._image).requestAnimationFrame(() => {
					this._moveScheduled = false;
					const move = this._pendingMove;
					this._pendingMove = undefined;
					if (move && this._pointerId !== undefined) {
						this._touch('move', move);
					}
				});
			}
		}));
		const end = (event: PointerEvent) => {
			if (event.pointerId !== this._pointerId) {
				return;
			}
			this._pointerId = undefined;
			this._pendingMove = undefined;
			this._touch('end', this._displayPoint(event) ?? { x: 0.5, y: 0.5 });
			this._gestureEdge = ParadisSimulatorTouchEdge.None;
		};
		this._register(dom.addDisposableListener(this._image, dom.EventType.POINTER_UP, end));
		this._register(dom.addDisposableListener(this._image, 'pointercancel', end));
	}

	private _registerKeys(): void {
		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
			// Tab・Escape もシミュレータへ送るので、キーボードだけで外へ出られるよう Escape を続けて 2 回で外へ出す
			// （1 回目の Escape はシミュレータへ送る）
			if (event.code === 'Escape' && !event.repeat && !event.metaKey && !event.ctrlKey) {
				const now = Date.now();
				if (now - this._lastEscapeAt < PARADIS_SIMULATOR_DOUBLE_ESCAPE_MS) {
					this._lastEscapeAt = 0;
					event.preventDefault();
					event.stopPropagation();
					this._releaseKeys();
					this._onDidRequestExit.fire();
					return;
				}
				this._lastEscapeAt = now;
			}
			if (paradisSimulatorIsInputSwitchChord(event)) {
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) {
					void this.sendInputSwitch();
				}
				return;
			}
			if (!paradisSimulatorShouldSendKey(event)) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const usage = paradisSimulatorHidUsage(event.code)!;
			if (paradisSimulatorIsTapOnlyKey(event.code)) {
				if (!event.repeat) {
					void this._sendKeys([{ type: 'down', usage }, { type: 'up', usage }]);
				}
				return;
			}
			// 繰り返しでも記録が無ければ記録する（Control を先に離した Space の繰り返しなど。記録が無いと keyup で離せない）
			if (!event.repeat || !this._pressedKeys.has(event.code)) {
				this._pressedKeys.set(event.code, usage);
			}
			void this._sendKeys([{ type: 'down', usage }]);
		}));
		this._register(dom.addDisposableListener(this.element, dom.EventType.KEY_UP, (event: KeyboardEvent) => {
			const usage = this._pressedKeys.get(event.code);
			if (usage === undefined) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			this._pressedKeys.delete(event.code);
			void this._sendKeys([{ type: 'up', usage }]);
		}));
		// フォーカスが外れたら押したままのキーを離す（Command+Tab などで keyup が来ないため）
		this._register(dom.addDisposableListener(this.element, dom.EventType.BLUR, () => this._releaseKeys()));
	}

	/**
	 * 端末の入力の切り替え（Control+Space）を送る。見出しの「入力の切り替え」ボタンと、ページに届いた Control+Space が使う。
	 */
	sendInputSwitch(): Promise<void> {
		return this._sendKeys(PARADIS_SIMULATOR_INPUT_SWITCH_KEYS);
	}

	/**
	 * キーを 1 本の列に並べて、前のキーが届いてから次を送る。順番が入れ替わると、Control+Space の直後に打った
	 * 文字が Control 付きで届いたり、押して離すが逆になって端末で押したままになったりするため。
	 */
	private _sendKeys(keys: readonly { readonly type: 'down' | 'up'; readonly usage: number }[]): Promise<void> {
		this._keyQueue = this._keyQueue.then(async () => {
			const send = (type: 'down' | 'up', usage: number) => paradisSimulatorWithinDeadline(this._client.sendInput(this._udid, { kind: 'key', type, usage }));
			// 同じ並びの中で離すキー（入力の切り替えの Control、かな・英数）。途中で失敗したら離すだけは送り、押したままにしない
			const releasedHere = new Set(keys.filter(key => key.type === 'up').map(key => key.usage));
			const held: number[] = [];
			try {
				for (const key of keys) {
					if (key.type === 'down' && releasedHere.has(key.usage)) {
						held.push(key.usage);
					}
					await send(key.type, key.usage);
					const index = key.type === 'up' ? held.indexOf(key.usage) : -1;
					if (index >= 0) {
						held.splice(index, 1);
					}
				}
			} catch (error) {
				for (const usage of held.reverse()) {
					await send('up', usage).catch(() => undefined);
				}
				this._onDidFail.fire(error instanceof Error ? error : new Error(String(error)));
			}
		});
		return this._keyQueue;
	}

	private _releaseKeys(): void {
		for (const usage of this._pressedKeys.values()) {
			void this._sendKeys([{ type: 'up', usage }]);
		}
		this._pressedKeys.clear();
	}
}
