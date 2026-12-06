/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 名前付きブラウザプロファイルのサービスを、ブラウザタブの復元より前に起こす。
//
// 再起動（アップデートの再起動を含むアプリの終了→起動）では、main にビューが残っていないので、
// 見えているブラウザタブは復元の途中（BrowserEditor.setInput → input.resolve()）で作り直される。
// そのとき main に渡すセッションは、ルーター（paradisBrowserProfileRouting.ts）が viewId の
// 対応表から決める。ルーターはこのサービスのコンストラクタで登録されるので、復元より後に
// 起きると、復元したタブはプロファイルではなく既定のスコープ（グローバル）で作られる。
//
// 以前は AfterRestored の起動役がサービスを注入していたが、
// 1. サービスが Delayed だったので、注入しても中身は作られない（アイドル時か、イベント以外の
//    メンバーに触れたときに作られる）
// 2. AfterRestored は、見えているエディタの setInput（＝タブの作り直し）を待った後に来る
// の2点で、ルーターの登録が復元に間に合う保証が無かった。そこで Eager にして、復元の前
// （BlockRestore）に注入する。

import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IParadisBrowserProfilesService, ParadisBrowserProfilesService } from './paradisBrowserProfilesService.js';

// Delayed にしない。Delayed だと注入しても中身が作られず、ルーターが登録されない。
registerSingleton(IParadisBrowserProfilesService, ParadisBrowserProfilesService, InstantiationType.Eager);

/** 起動役を作る段階。エディタの復元より前でなければならない。 */
export const PARADIS_BROWSER_PROFILES_STARTER_PHASE = WorkbenchPhase.BlockRestore;

/** サービスを注入するだけの起動役。注入した時点でルーターが登録される。 */
export class ParadisBrowserProfilesStarter implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisBrowserProfiles';

	constructor(@IParadisBrowserProfilesService _profilesService: IParadisBrowserProfilesService) { }
}
