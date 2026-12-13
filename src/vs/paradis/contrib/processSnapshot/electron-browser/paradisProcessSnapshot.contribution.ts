/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// プロセス エクスプローラーの「Markdown としてコピー」「Markdown として保存」と、表示へ重ねるサービスの登録。
// 見出しの「…」（エディタのタイトルのメニュー）と、表の右クリック（upstream の PARA-PATCH から
// paradisProcessExplorerExtraActions）の両方から同じコマンドを呼ぶ。

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ActiveEditorContext } from '../../../../workbench/common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IPathService } from '../../../../workbench/services/path/common/pathService.js';
import { PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND, PARADIS_PROCESS_EXPLORER_SAVE_MARKDOWN_COMMAND } from '../common/paradisProcessExplorerHook.js';
import { paradisCopyProcessSnapshotMarkdown, paradisProcessSnapshotFileName } from '../common/paradisProcessSnapshot.js';
import { IParadisProcessSnapshotService, ParadisProcessSnapshotService } from './paradisProcessSnapshotService.js';

/** upstream のプロセス エクスプローラーのエディタの ID（`ProcessExplorerEditorInput.ID`）。 */
const PROCESS_EXPLORER_EDITOR_ID = 'workbench.editor.processExplorer';
const MENU_GROUP = 'paradisProcessSnapshot';

registerSingleton(IParadisProcessSnapshotService, ParadisProcessSnapshotService, InstantiationType.Delayed);

/** エクスプローラーの表示へ重ねる処理を、起動時に登録させる（サービスを作るだけ）。 */
class ParadisProcessSnapshotContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisProcessSnapshot';
	constructor(@IParadisProcessSnapshotService _service: IParadisProcessSnapshotService) { }
}
registerWorkbenchContribution2(ParadisProcessSnapshotContribution.ID, ParadisProcessSnapshotContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND,
			title: localize2('paradis.processExplorer.copyMarkdownTitle', "プロセスの一覧を Markdown としてコピー（伏せた形）"),
			f1: true,
			menu: [{ id: MenuId.EditorTitle, group: MENU_GROUP, order: 1, when: ActiveEditorContext.isEqualTo(PROCESS_EXPLORER_EDITOR_ID) }],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IParadisProcessSnapshotService);
		const clipboardService = accessor.get(IClipboardService);
		const notificationService = accessor.get(INotificationService);
		try {
			await paradisCopyProcessSnapshotMarkdown(service, clipboardService);
			notificationService.info(localize('paradis.processExplorer.copied', "プロセスの一覧を Markdown でコピーしました。ホームのパスやトークンらしいものは伏せてあります。貼る前に中身を確かめてください。"));
		} catch (error) {
			notificationService.error(localize('paradis.processExplorer.copyFailed', "プロセスの一覧を取れませんでした: {0}", error instanceof Error ? error.message : String(error)));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: PARADIS_PROCESS_EXPLORER_SAVE_MARKDOWN_COMMAND,
			title: localize2('paradis.processExplorer.saveMarkdownTitle', "プロセスの一覧を Markdown として保存...（伏せた形）"),
			f1: true,
			menu: [{ id: MenuId.EditorTitle, group: MENU_GROUP, order: 2, when: ActiveEditorContext.isEqualTo(PROCESS_EXPLORER_EDITOR_ID) }],
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const service = accessor.get(IParadisProcessSnapshotService);
		const fileDialogService = accessor.get(IFileDialogService);
		const fileService = accessor.get(IFileService);
		const pathService = accessor.get(IPathService);
		const notificationService = accessor.get(INotificationService);
		try {
			// 先に取る（保存先を選んでいる間に変わった値ではなく、押した時点の一覧を残す）
			const markdown = await service.captureMarkdown();
			const home: URI = await pathService.userHome({ preferLocal: true });
			const target = await fileDialogService.showSaveDialog({
				title: localize('paradis.processExplorer.saveTitle', "プロセスの一覧の保存先"),
				defaultUri: joinPath(home, 'Desktop', paradisProcessSnapshotFileName(new Date())),
				filters: [{ name: 'Markdown', extensions: ['md'] }],
				availableFileSystems: [Schemas.file],
			});
			if (!target) {
				return;
			}
			await fileService.writeFile(target, VSBuffer.fromString(markdown));
		} catch (error) {
			notificationService.error(localize('paradis.processExplorer.saveFailed', "プロセスの一覧を保存できませんでした: {0}", error instanceof Error ? error.message : String(error)));
		}
	}
});
