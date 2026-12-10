/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// HTML のファイルを OS の既定のブラウザーで開く項目を、「統合ブラウザーで開く」の隣（エディタのタブとエクスプローラーの右クリック）に足す。
// 出す条件は upstream の `IS_SUPPORTED_BROWSER_FILE`（browserTabManagementFeatures.ts:355）から、接続先のファイルの分岐を外したもの。
// 手元のブラウザーは接続先のファイルを開けないため、`file` のスキームだけに出す。
// 開くのはディスクの内容（保存していない変更は入らない）。「統合ブラウザーで開く」も同じで、知らせは出していないので揃える。

import { Codicon } from '../../../../base/common/codicons.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../../workbench/common/editor.js';
import { ResourceContextKey } from '../../../../workbench/common/contextkeys.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { PARADIS_BROWSER_FILE_EXTENSION, PARADIS_OPEN_IN_DEFAULT_BROWSER_COMMAND_ID, paradisCanOpenInDefaultBrowser, paradisDefaultBrowserUrl } from '../common/paradisOpenInDefaultBrowser.js';

const IS_LOCAL_BROWSER_FILE = ContextKeyExpr.and(
	ResourceContextKey.Scheme.isEqualTo(Schemas.file),
	ContextKeyExpr.regex(ResourceContextKey.Extension.key, PARADIS_BROWSER_FILE_EXTENSION),
);

class ParadisOpenInDefaultBrowserAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_OPEN_IN_DEFAULT_BROWSER_COMMAND_ID,
			title: localize2('paradis.openInDefaultBrowser', "既定のブラウザーで開く"),
			icon: Codicon.linkExternal,
			f1: true,
			precondition: IS_LOCAL_BROWSER_FILE,
			menu: [
				{
					// 「統合ブラウザーで開く」（order 29）の直後
					id: MenuId.ExplorerContext,
					group: 'navigation',
					order: 29.5,
					when: IS_LOCAL_BROWSER_FILE,
				},
				{
					// 「統合ブラウザーで開く」（order 5）の直後、「エディターを再度開くアプリケーションの選択」（order 10）の前
					id: MenuId.EditorTitleContext,
					group: '1_open',
					order: 6,
					when: IS_LOCAL_BROWSER_FILE,
				},
			],
		});
	}

	async run(accessor: ServicesAccessor, resource?: URI): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const nativeHostService = accessor.get(INativeHostService);

		// コマンドは任意の引数で呼べる。`file:` の openExternal は実行ファイルも起動するので、HTML の手元のファイルだけを通す。
		const target = URI.isUri(resource)
			? resource
			: EditorResourceAccessor.getOriginalUri(editorService.activeEditor, { filterByScheme: Schemas.file, supportSideBySide: SideBySideEditor.PRIMARY });
		if (!paradisCanOpenInDefaultBrowser(target)) {
			return;
		}

		await nativeHostService.openExternal(paradisDefaultBrowserUrl(target));
	}
}

registerAction2(ParadisOpenInDefaultBrowserAction);
