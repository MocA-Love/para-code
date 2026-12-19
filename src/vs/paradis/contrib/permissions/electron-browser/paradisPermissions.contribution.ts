/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 統合のモーダルの「権限」の領域（「設定」の右）と、それを開くコマンド。
// paradis.electron-browser.contribution.ts への import 1 行で有効になる。

import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ParadisHubAreaId, paradisRegisterHubArea } from '../../paradisHub/electron-browser/paradisHub.js';
import { paradisOpenHub } from '../../paradisHub/electron-browser/paradisHubOpen.js';
import { ParadisPermissionsArea } from './paradisPermissionsArea.js';

/** 「権限」の領域を開くコマンド。引数に節の id（`ppm-sec-*`）を渡すと、その節を開く。 */
export const PARADIS_OPEN_PERMISSIONS_COMMAND_ID = 'paradis.openPermissions';

paradisRegisterHubArea({
	id: ParadisHubAreaId.Permissions,
	// allow-any-unicode-next-line
	label: localize('paradis.permissions.areaLabel', "権限"),
	// 「設定」(20) と「通知」(30) の間
	order: 25,
	create: (instantiationService, containers, host) => instantiationService.createInstance(ParadisPermissionsArea, containers, host),
});

registerAction2(class ParadisOpenPermissionsAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_OPEN_PERMISSIONS_COMMAND_ID,
			// allow-any-unicode-next-line
			title: localize2('paradis.openPermissions', "権限 (Para Code)"),
			category: localize2('paradis.permissions.category', "Para Code"),
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor, section?: unknown): void {
		paradisOpenHub(accessor, ParadisHubAreaId.Permissions, typeof section === 'string' ? section : undefined);
	}
});
