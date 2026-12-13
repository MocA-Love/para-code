/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// upstream のプロセス エクスプローラー（src/vs/workbench/contrib/processExplorer）へ fork の処理を差し込む口。
// upstream の部品はコンストラクタで DI を受けるので、サービスを足すとシグネチャが変わる。それを避けるため、
// fork のサービスが起動時にここへ処理を登録し、upstream 側は PARA-PATCH の 1 行でここを呼ぶだけにする。
//  - `electron-browser/processExplorerControl.ts` の `resolveProcesses()` → {@link paradisRefineExplorerProcesses}
//  - `browser/processExplorerControl.ts` の右クリック → {@link paradisProcessExplorerExtraActions}

import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import type { IResolvedProcessInformation } from '../../../../platform/process/common/process.js';

/** 「Markdown としてコピー」のコマンド。 */
export const PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND = 'paradis.processExplorer.copyAsMarkdown';
/** 「Markdown として保存」のコマンド。 */
export const PARADIS_PROCESS_EXPLORER_SAVE_MARKDOWN_COMMAND = 'paradis.processExplorer.saveAsMarkdown';

type Refiner = (info: IResolvedProcessInformation) => Promise<IResolvedProcessInformation>;

let refiner: Refiner | undefined;

/** fork のサービスが、エクスプローラーへ重ねる処理を登録する。 */
export function paradisSetProcessExplorerRefiner(value: Refiner): IDisposable {
	refiner = value;
	return toDisposable(() => {
		if (refiner === value) {
			refiner = undefined;
		}
	});
}

/** upstream の `resolveProcesses()` の結果へ fork の処理を重ねる。失敗したら upstream の結果のまま返す。 */
export async function paradisRefineExplorerProcesses(info: IResolvedProcessInformation): Promise<IResolvedProcessInformation> {
	if (!refiner) {
		return info;
	}
	try {
		return await refiner(info);
	} catch {
		return info;
	}
}

/** エクスプローラーの右クリックの末尾に足す項目（コマンドが登録されている環境＝デスクトップのときだけ）。 */
export function paradisProcessExplorerExtraActions(commandService: ICommandService): IAction[] {
	if (!CommandsRegistry.getCommand(PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND)) {
		return [];
	}
	return [
		new Separator(),
		toAction({ id: PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND, label: localize('paradis.processExplorer.copyMarkdown', "Markdown としてコピー（伏せた形）"), run: () => commandService.executeCommand(PARADIS_PROCESS_EXPLORER_COPY_MARKDOWN_COMMAND) }),
		toAction({ id: PARADIS_PROCESS_EXPLORER_SAVE_MARKDOWN_COMMAND, label: localize('paradis.processExplorer.saveMarkdown', "Markdown として保存...（伏せた形）"), run: () => commandService.executeCommand(PARADIS_PROCESS_EXPLORER_SAVE_MARKDOWN_COMMAND) }),
	];
}
