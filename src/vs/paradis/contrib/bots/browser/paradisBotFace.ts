/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot の顔（ParaDot 風のドットの顔）。帯の行・Bot のページの見出し・吹き出し・作成の画面の見本で同じ部品を使う。見た目と動きは
// media/paradisBotsBand.css。

import * as DOM from '../../../../base/browser/dom.js';
import { ParadisBotFaceColor, ParadisBotFaceShape } from '../common/paradisBots.js';
import { ParadisBotFaceState, ParadisBotFaceTransitionLedger, paradisBotFacePhaseSeconds } from '../common/paradisBotsBandModel.js';

const $ = DOM.$;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** 顔の体の形（100×100 の枠）。ParaDot のドットの顔に寄せた形。 */
export const PARADIS_BOT_FACE_BODIES: Record<ParadisBotFaceShape, { readonly tag: string; readonly attributes: Record<string, string> }> = {
	circle: { tag: 'circle', attributes: { cx: '50', cy: '52', r: '42' } },
	squircle: { tag: 'rect', attributes: { x: '9', y: '11', width: '82', height: '82', rx: '30' } },
	hex: { tag: 'polygon', attributes: { points: '50,12 86,31 86,69 50,88 14,69 14,31', 'stroke-width': '14' } },
	blob: { tag: 'path', attributes: { d: 'M50 8C78 6 94 30 92 56C90 82 66 94 44 92C20 90 8 70 10 46C12 22 30 10 50 8Z' } },
	drop: { tag: 'path', attributes: { d: 'M46 6C70 4 90 28 90 56C90 80 72 94 50 94C28 94 10 80 10 58C10 30 24 8 46 6Z' } },
	penta: { tag: 'polygon', attributes: { points: '50,14 88,41 74,86 26,86 12,41', 'stroke-width': '14' } },
};

function svg(tag: string, attributes: Record<string, string>, parent?: Element): SVGElement {
	const element = document.createElementNS(SVG_NS, tag);
	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, value);
	}
	parent?.appendChild(element);
	return element;
}

/** 体の形の外接の枠（{@link PARADIS_BOT_FACE_BODIES} の線の太さを除いた範囲）。伸び縮みと傾きの中心、跳ねる高さに使う。 */
const PARADIS_BOT_FACE_BOXES: Record<ParadisBotFaceShape, { readonly x: number; readonly y: number; readonly width: number; readonly height: number }> = {
	circle: { x: 8, y: 10, width: 84, height: 84 },
	squircle: { x: 9, y: 11, width: 82, height: 82 },
	hex: { x: 14, y: 12, width: 72, height: 76 },
	blob: { x: 9.78, y: 7.88, width: 82.38, height: 84.33 },
	drop: { x: 10, y: 5.88, width: 80, height: 88.12 },
	penta: { x: 12, y: 14, width: 76, height: 72 },
};

/** 枠いっぱいに重ねる層。 */
function layer(name: string, parent: HTMLElement): HTMLElement {
	return DOM.append(parent, $(`span.paradis-bot-face-layer.paradis-bot-face-${name}`));
}

/** 小道具の層。 */
function prop(name: string, parent: HTMLElement): HTMLElement {
	return DOM.append(parent, $(`span.paradis-bot-face-prop.paradis-bot-face-${name}`));
}

/** 層の中の絵（どの層も同じ 100×100 の枠で描く）。 */
function drawing(parent: HTMLElement): SVGElement {
	return svg('svg', { viewBox: '0 0 100 100' }, parent);
}

/**
 * 様子の変わり目。描いた場所（帯・見出し・吹き出し）をまたいで Bot ごとに 1 つ持つので、描き直しても・同じ Bot を 2 か所で
 * 描いても、つなぎは 1 回だけで、同じ時刻に揃う。
 */
const transitions = new ParadisBotFaceTransitionLedger();

/**
 * 小道具の出し方。`none` は出さない（作成の画面の見本）、`attention` は注意の要る 2 つ（「?」と汗）だけ（帯の 18px・
 * グループの 14px）、`all` は全部（見出しの 22px・吹き出し）。
 */
export type ParadisBotFaceProps = 'none' | 'attention' | 'all';

export interface IParadisBotFaceRender {
	readonly shape: ParadisBotFaceShape;
	readonly color: ParadisBotFaceColor;
	readonly state?: ParadisBotFaceState;
	/** Bot の id（位相とつなぎ）。無ければ位相をずらさず、つなぎも出さない。 */
	readonly id?: string;
	/** 既定は `attention`。 */
	readonly props?: ParadisBotFaceProps;
	/** 動かさない（色と形の見本のように、たくさん並べるもの）。 */
	readonly still?: boolean;
}

/**
 * Bot の顔（ドットの体と 2 つの目と小道具）。形と色は台帳の名前で、色の値は CSS がテーマの色から決める（data-color）。
 * 様子（data-state）ごとの目の形・印・動きは media/paradisBotsBand.css。動きを止めた表示では、目の形と印だけが残る。
 * 作成の画面の見本でも使うので、様子を持たない顔（`state` 無し）も描ける。
 */
export function renderParadisBotFace(parent: HTMLElement, face: IParadisBotFaceRender): HTMLElement {
	const element = DOM.append(parent, $('span.paradis-bot-face'));
	const state = face.state ?? 'idle';
	element.dataset.state = state;
	element.dataset.color = face.color;
	element.dataset.props = face.props ?? 'attention';
	element.setAttribute('aria-hidden', 'true');
	if (face.still === true) {
		element.dataset.still = 'true';
	} else {
		// 動きは時計に合わせる（描き直しても途中から続く）。Bot ごとに位相をずらし、帯で一斉にまばたきさせない
		const now = performance.now();
		const phase = face.id !== undefined ? paradisBotFacePhaseSeconds(face.id) : 0;
		element.style.setProperty('--paradis-bot-face-loop', `${-(now / 1000 + phase).toFixed(2)}s`);
		const transition = face.id !== undefined ? transitions.observe(face.id, state, now) : undefined;
		if (transition !== undefined) {
			element.dataset.transition = transition.kind;
			element.style.setProperty('--paradis-bot-face-since', `${-(transition.elapsedMs / 1000).toFixed(2)}s`);
		}
	}

	// 動く部品は、部品ごとに SVG を持つ HTML の層にする。SVG の中の要素を動かすと、見た目が同じでも、ウィンドウのどこかが描き直される
	// たびに Chromium が描画の層を全部組み直す（1 回 約 0.9ms）。HTML の層なら、動きは合成だけで済む
	// 層は 100×100 の枠で作り、枠ごと顔の大きさに縮める（部品の位置が画素の境目に丸められず、動かし方も絵の座標のまま書ける）
	const stage = DOM.append(DOM.append(element, $('span.paradis-bot-face-stage')), $('span.paradis-bot-face-frame'));
	const box = PARADIS_BOT_FACE_BOXES[face.shape];
	stage.style.setProperty('--paradis-bot-face-body-center', `${box.x + box.width / 2}px`);
	stage.style.setProperty('--paradis-bot-face-body-bottom', `${box.y + box.height}px`);
	stage.style.setProperty('--paradis-bot-face-body-width', String(box.width));
	stage.style.setProperty('--paradis-bot-face-body-height', String(box.height));
	// つなぎの動き（起きる・弾む・震える・跳ねる）と、様子ごとの繰り返しの動き（息・うなずき・跳ね）は別の層に掛ける
	const body = layer('body', layer('motion', stage));
	const shape = PARADIS_BOT_FACE_BODIES[face.shape];
	svg(shape.tag, { ...shape.attributes, class: 'paradis-bot-face-shape' }, drawing(body));
	// 目を動かす層（見回す）の内側に、つなぎのまばたきの層を置く（まばたきの中心が目に付いて動くように）
	const eyes = layer('eyes-event', layer('eyes', body));
	const open = layer('eyes-open', eyes);
	// 目の層は目の大きさに切り詰める。大きい層を縮めると、目を閉じきる瞬間の細い線が画素の間に落ちて消える
	for (const { x, y } of [{ x: 32, y: 37 }, { x: 56, y: 35 }]) {
		const eye = layer('eye', open);
		eye.style.inset = `${y}px auto auto ${x}px`;
		eye.style.width = '12px';
		eye.style.height = '20px';
		svg('ellipse', { cx: '6', cy: '10', rx: '5.5', ry: '10' }, svg('svg', { viewBox: '0 0 12 20' }, eye));
	}
	// 眠っている: 下向きの弧。起動していない: 横の線。できた: 上向きの弧（閉じた目の笑顔）
	for (const [name, left, right] of [
		['eyes-closed', 'M32 46Q38 53 44 46', 'M56 44Q62 51 68 44'],
		['eyes-flat', 'M32 48H44', 'M56 46H68'],
		['eyes-happy', 'M32 50Q38 42 44 50', 'M56 48Q62 40 68 48'],
	]) {
		const lines = layer(name, eyes);
		lines.classList.add('paradis-bot-face-eye-line');
		const paths = drawing(lines);
		svg('path', { d: left }, paths);
		svg('path', { d: right }, paths);
	}

	// 小道具（体の動きに付いて行かないよう、体の外に置く）
	const dots = prop('dots', stage);
	for (const [index, cx] of ['36', '50', '64'].entries()) {
		const dot = layer('dot', dots);
		dot.style.setProperty('--paradis-bot-face-dot', String(index));
		svg('circle', { cx, cy: '-6', r: '4.5' }, drawing(dot));
	}
	const lens = drawing(prop('lens', stage));
	svg('circle', { cx: '80', cy: '16', r: '9' }, lens);
	svg('path', { d: 'M86.5 22.5L95 31' }, lens);
	const sleep = drawing(prop('zz', stage));
	svg('path', { d: 'M74 8H84L74 18H84' }, sleep);
	svg('path', { d: 'M88 -6H95L88 1H95' }, sleep);
	const pause = drawing(prop('pause', stage));
	svg('rect', { x: '78', y: '2', width: '6', height: '18', rx: '2' }, pause);
	svg('rect', { x: '89', y: '2', width: '6', height: '18', rx: '2' }, pause);
	const ask = drawing(prop('ask', stage));
	svg('circle', { cx: '86', cy: '16', r: '16' }, ask);
	svg('path', { d: 'M80 11Q80 4 86 4Q92 4 92 10Q92 14 86 17V20' }, ask);
	svg('circle', { class: 'paradis-bot-face-ask-dot', cx: '86', cy: '27', r: '2.6' }, ask);
	svg('path', { d: 'M86 14C91 22 94 27 94 31A8 8 0 0 1 78 31C78 27 81 22 86 14Z' }, drawing(prop('sweat', stage)));
	svg('path', { d: 'M74 14L81 21L95 5' }, drawing(prop('check', stage)));

	return element;
}
