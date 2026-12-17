/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 拡張機能の service worker を起こし直すときに main が落ちる（Chromium の NOTREACHED「Unsuitable process
// reused for site」、Sentry PARA-CODE-DESKTOP-RF）のを避けるための Chromium の機能フラグ。
//
// 落ちる流れ（Electron 43.8.13 / Chromium 150.0.7871.250 で再現済み）:
// 1. 内蔵ブラウザのページが speculation rules で prefetch すると、Chromium は同じセッションに予備の renderer
//    （spare）を 1 つ起動しておく（content/browser/preloading/prefetch/prefetch_service.cc の
//    ShouldStartSpareRenderer。kPrefetchUseContentRefactor の start_spare_renderer が既定で true）
// 2. 拡張機能のプロセスが無い状態で、その拡張機能の service worker が起動する（止まる途中に起動の依頼が来て
//    OnStoppedInternal が起こし直す、タブのイベント、startWorkerForScope など）
// 3. Electron 43 は ShouldUseSpareRenderProcessHost を持たないので、拡張機能の worker にも予備の renderer が
//    渡る。直後の MayReuseAndIsSuitable で Electron の IsSuitableHost（拡張機能のプロセスか）に合わず、
//    RenderProcessHostImpl::GetProcessHostForSiteInstance の NOTREACHED で main ごと止まる
//
// Electron 44.0.0 以降は ShouldUseSpareRenderProcessHost が拡張機能を断る（electron/electron #53116・#53144）。
// 43 には入っていない。Electron 43 は SpareRendererForSitePerProcess を切っているので、予備の renderer を
// 作るのは prefetch だけになる。そこで prefetch が予備を作らないようにして、拡張機能を動かしたまま落ちる
// 条件を無くす。prefetch そのものは今までどおり動く。
// `--enable-features` に書くと機能そのものも有効になるが、kPrefetchUseContentRefactor は Chromium 150.0.7871.250 で
// 既定で有効（content/browser/preloading/prefetch/prefetch_features.cc の BASE_FEATURE(..., FEATURE_ENABLED_BY_DEFAULT)）
// なので、変わるのは start_spare_renderer だけ。
// Electron を上げたら README.md の再現の手順を流し直し、44 以降に上げたらこのフラグは外してよい。

const PREFETCH_FEATURE = 'PrefetchUseContentRefactor';

/** prefetch が予備の renderer を起動しないようにする `--enable-features` の 1 項目。 */
export const PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE = `${PREFETCH_FEATURE}:start_spare_renderer/false`;

function mentionsFeature(list: string | undefined, feature: string): boolean {
	if (!list) {
		return false;
	}
	return list.split(',').some(entry => {
		// `Name`, `Name:param/value`, `Name<Trial`, `*Name` などの形から名前だけを取り出す
		const name = entry.trim().replace(/^\*/, '').split(/[:<]/)[0];
		return name === feature;
	});
}

/**
 * `--enable-features` の値に {@link PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE} を足して返す。
 * 利用者が起動時の引数（`--enable-features` / `--disable-features`）で同じ機能を指定しているときは、その指定を優先して何も足さない
 * （Chromium は同じ機能の 2 回目の指定を無視するので、合成できない）。
 */
export function paradisWithExtensionSafeSpareRenderer(enableFeatures: string, disableFeatures: string | undefined): string {
	if (mentionsFeature(enableFeatures, PREFETCH_FEATURE) || mentionsFeature(disableFeatures, PREFETCH_FEATURE)) {
		return enableFeatures;
	}
	const trimmed = enableFeatures.replace(/,+$/, '');
	return trimmed ? `${trimmed},${PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE}` : PARADIS_PREFETCH_NO_SPARE_RENDERER_FEATURE;
}
