/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// `browserViewWorkbenchService.getOrCreateLazy()` が新しいビューのセッションを決めるときに
// 1行だけ通す差し替え点。
//
// なぜ DI ではなくモジュールレベルのレジストリなのか:
// upstream の `getOrCreateLazy` は既存シグネチャで、そこへ渡す sessionOptions を作る箇所は
// クラスのメソッド内にある。ここでプロファイル用サービスを DI で注入すると
// `BrowserViewWorkbenchService` のコンストラクタ引数（＝upstream のシグネチャ）を増やすことに
// なり、fork規約（既存シグネチャは変えない）に反する。レジストリなら PARA-PATCH は
// 「1行の関数呼び出し + import」だけで済み、コンフリクト面が最小になる。
//
// 未登録のとき（Agent Sessions ウィンドウ、Web ビルド、テスト）は fallback をそのまま返す。
// つまりこの機能を読み込んでいない環境では upstream と完全に同じ挙動になる。

import { BrowserViewStorageScope, getBrowserViewSessionNetwork, toBrowserViewSessionOptions, type BrowserViewSessionSelector, type IBrowserViewSessionOptions } from '../../../../platform/browserView/common/browserView.js';

/** ビューIDごとにセッションの決め方を差し替える口。 */
export interface IParadisBrowserProfileRouter {
	/**
	 * @param viewId これから作るブラウザビューのID
	 * @param fallback upstream が決めた既定のセッションオプション
	 * @returns 名前付きプロファイルを使うならそのオプション、使わないなら `fallback` そのもの
	 */
	resolveSessionOptions(viewId: string, fallback: IBrowserViewSessionOptions): IBrowserViewSessionOptions;

	/**
	 * 「タブの複製」で作るビューのIDを取り、複製元と同じ名前付きプロファイルを予約する。
	 * @returns 予約したビューID。複製元が名前付きプロファイルでなければ `undefined`（upstream の既定で開く）
	 */
	reserveDuplicateView?(sourceViewId: string): string | undefined;
}

let router: IParadisBrowserProfileRouter | undefined;

/**
 * ルーターを登録する。登録は1つだけ（後勝ち）。ウィンドウごとに renderer は別プロセスなので、
 * 1ウィンドウ = 1ルーターになる。
 *
 * @returns 登録を解除する関数（自分がまだ現役のときだけ外す）
 */
export function paradisRegisterBrowserProfileRouter(candidate: IParadisBrowserProfileRouter): () => void {
	router = candidate;
	return () => {
		if (router === candidate) {
			router = undefined;
		}
	};
}

/**
 * upstream から呼ばれる唯一の関数（PARA-PATCH 点）。ルーターが未登録、あるいは例外を投げた
 * 場合は fallback を返す: プロファイルの解決に失敗してもブラウザが開かなくなってはいけない。
 */
export function paradisResolveBrowserSessionOptions(viewId: string, fallbackScope: BrowserViewStorageScope): IBrowserViewSessionOptions {
	const fallback = paradisFallbackSessionOptions(fallbackScope);
	if (!router) {
		return fallback;
	}
	try {
		return router.resolveSessionOptions(viewId, fallback) ?? fallback;
	} catch {
		return fallback;
	}
}

/**
 * upstream の `BrowserEditorInput.copy()` が「タブの複製」でビューIDを作るときの差し替え点（PARA-PATCH 点）。
 * upstream の複製は保存してあるセッションの要求だけを引き継ぐので、fork がビューIDごとに持つ名前付きプロファイルは
 * 引き継がれない。ここで同じセッションを予約したIDを返す。ルーターが未登録か失敗したら `undefined`。
 */
export function paradisReserveBrowserViewDuplicate(sourceViewId: string): string | undefined {
	try {
		return router?.reserveDuplicateView?.(sourceViewId);
	} catch {
		return undefined;
	}
}

/**
 * 1.144.0 以降の差し替え点。upstream が信頼・ネットワーク・アフィニティを解決した後のセッションを受け取り、
 * ルーターの上書きを当てる。名前付きプロファイルはそのまま使う（ネットワークを持たない）。それ以外の上書き
 * （scope だけの形）は、upstream が解決した affinity と network を引き継いで作り直す。捨てると、SSH の窓で
 * Workspace に切り替えたタブがトンネルを通らずに手元へ繋がる。文字列のセレクタ（既存のセッション ID）、
 * 作り直せない場合、ルーターの失敗では、解決済みのものをそのまま返す。
 */
export function paradisResolveBrowserSessionSelector(viewId: string, resolved: BrowserViewSessionSelector): BrowserViewSessionSelector {
	if (!router || typeof resolved === 'string') {
		return resolved;
	}
	try {
		const result = router.resolveSessionOptions(viewId, resolved) ?? resolved;
		if (result === resolved || result.scope === BrowserViewStorageScope.Profile) {
			return result;
		}
		if (result.scope === resolved.scope) {
			return resolved;
		}
		const affinity = resolved.scope === BrowserViewStorageScope.Workspace || resolved.scope === BrowserViewStorageScope.Agent ? resolved.affinity : undefined;
		return toBrowserViewSessionOptions(result.scope, affinity, getBrowserViewSessionNetwork(resolved)) ?? resolved;
	} catch {
		return resolved;
	}
}

/**
 * upstream 1.137 で `IBrowserSessionOptions`（scope だけの素のレコード）が判別付きユニオン
 * `IBrowserViewSessionOptions` に置き換わった。upstream 側は scope の enum しか手元に持って
 * いないので、ユニオンの構築はここで一度だけ行う（PARA-PATCH 点を1行の関数呼び出しに保つ）。
 * `Profile` は profileId 無しでは成立しないため、万一渡ってきたらエフェメラルへ倒す。
 */
function paradisFallbackSessionOptions(scope: BrowserViewStorageScope): IBrowserViewSessionOptions {
	switch (scope) {
		case BrowserViewStorageScope.Global:
			return { scope: BrowserViewStorageScope.Global };
		case BrowserViewStorageScope.Workspace:
			return { scope: BrowserViewStorageScope.Workspace };
		case BrowserViewStorageScope.Agent:
			return { scope: BrowserViewStorageScope.Agent };
		case BrowserViewStorageScope.Ephemeral:
		case BrowserViewStorageScope.Profile:
			return { scope: BrowserViewStorageScope.Ephemeral };
	}
}
