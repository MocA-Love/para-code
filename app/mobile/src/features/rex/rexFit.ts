// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { ParadisRexFitHolder, ParadisRexFitReason } from '@para/protocol';
import type { RexPaneState } from './rex.js';

/**
 * Rex のペインを「スマホの大きさに合わせる」の純関数（取り決めは PC の `paradisRexProtocol.ts` の `rex-fit`）。
 *
 *  - PC の設定がオンで（`rex-list` の `fit`）、PC が `rex.fit.v1` を広告し、この端末が入力できるときだけ合わせる
 *  - 合わせる間は表示を固定の文字サイズにし、入る桁・行を PC へ頼む（縮めて表示するのをやめる）
 *  - Mac の Rex（やほかの端末）に取られたら譲り、縮めて表示に戻す。合わせ直すのは利用者が選んだときだけ
 */

/** PC から届いた、このペインの大きさを誰が決めているか。 */
export interface RexFitStatus {
	readonly holder: ParadisRexFitHolder;
	readonly cols?: number;
	readonly rows?: number;
	readonly reason?: ParadisRexFitReason;
}

/** 譲った相手（Mac の Rex・ほかの Rex のクライアント・ほかの端末）。 */
export type RexFitYield = 'mac' | 'other' | 'device';

/** 譲っているなら相手、そうでなければ `undefined`。 */
export function rexFitYieldOf(status: RexFitStatus | undefined): RexFitYield | undefined {
	const holder = status?.holder;
	return holder === 'mac' || holder === 'other' || holder === 'device' ? holder : undefined;
}

/**
 * 表示をスマホの大きさにするか（固定の文字サイズで、入る桁・行を PC へ頼む）。
 * 合わせられない（設定がオフ・PC が古い・見るだけ・つながっていない）・譲った・PC が断った、のどれかなら縮めて表示する。
 */
export function rexFitsToPhone(input: { readonly pcSupportsFit: boolean; readonly listFit: boolean; readonly paneState: RexPaneState; readonly status: RexFitStatus | undefined }): boolean {
	// 切断・つなぎ直しの間も表示の形は保つ（字の大きさを跳ねさせない）。見るだけの端末は合わせない
	const shown = input.paneState === 'live' || input.paneState === 'connecting' || input.paneState === 'down' || input.paneState === 'retry';
	if (!input.pcSupportsFit || !input.listFit || !shown) {
		return false;
	}
	return rexFitYieldOf(input.status) === undefined && input.status?.reason !== 'failed';
}

/** 譲ったときの案内（見出しと本文）。 */
export function rexFitYieldCopy(yielded: RexFitYield): { readonly title: string; readonly body: string } {
	switch (yielded) {
		case 'mac':
			return { title: 'Mac 側で操作中', body: 'Mac の Rex がこのペインを使っているため、Mac の大きさで表示しています。' };
		case 'other':
			return { title: 'ほかの Rex で操作中', body: 'ほかの Rex のアプリがこのペインを使っているため、その大きさで表示しています。' };
		case 'device':
			return { title: '別の端末で表示中', body: '別の端末の大きさに合わせているため、縮めて表示しています。' };
	}
}

/** 寸法を PC へ頼むまで待つ時間（回転・iPad の列幅の変化が続く間は 1 回にまとめる）。 */
export const REX_FIT_SEND_DELAY_MS = 300;
