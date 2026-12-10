/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「既定のブラウザーで開く」の対象を決める純関数。メニューの when と、コマンドの中の確かめ直しが同じ条件を使う。

import { Schemas } from '../../../../base/common/network.js';
import { extname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';

export const PARADIS_OPEN_IN_DEFAULT_BROWSER_COMMAND_ID = 'paradis.openInDefaultBrowser';

/**
 * 「統合ブラウザーで開く」と同じ拡張子（html・htm・mht・mhtml、大文字小文字を問わない）。
 * upstream の `src/vs/workbench/contrib/browserView/electron-browser/features/browserTabManagementFeatures.ts:368`
 * の `IS_SUPPORTED_BROWSER_FILE` はコンストラクタの中の定数で import できないため、同じ正規表現を写している。
 */
export const PARADIS_BROWSER_FILE_EXTENSION = /\.(?:html?|mht(?:ml)?)$/i;

/**
 * 手元の OS の既定のブラウザーで開けるファイルか。
 * 手元のブラウザーは接続先（SSH・WSL・コンテナ）のファイルを開けないので、`file` のスキームだけを対象にする。
 * Windows の共有フォルダー（`file://server/share/...`）は、開くだけで SMB の接続が起きるので外す。
 */
export function paradisCanOpenInDefaultBrowser(resource: unknown): resource is URI {
	return URI.isUri(resource)
		&& resource.scheme === Schemas.file
		&& !resource.authority
		&& PARADIS_BROWSER_FILE_EXTENSION.test(extname(resource));
}

/**
 * OS へ渡す `file:` の URL。ファイル名の `#`・`?`・空白・日本語は符号化する（`toString(true)` だと `#` から先が URL の区切りとして読まれる）。
 * Windows のドライブ文字の `:` だけは `%3A` にせず残す（`file:///c:/...` の形で渡す）。
 */
export function paradisDefaultBrowserUrl(resource: URI): string {
	return resource.toString().replace(/^file:\/\/\/(?<drive>[a-zA-Z])%3A/, 'file:///$<drive>:');
}
