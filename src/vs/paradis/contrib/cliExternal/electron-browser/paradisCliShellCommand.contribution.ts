/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// コマンド「シェルに para コマンドを入れる」「シェルから para コマンドを外す」。実体は main プロセス
// （electron-main/paradisCliShellCommandMain.ts）。外のターミナルで `para auth login` を打てるようにするために使う。

import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { PARADIS_CLI_SHELL_COMMAND_CHANNEL, ParadisCliShellCommandMethod, ParadisCliShellCommandResult } from '../common/paradisCliShellCommand.js';

function failureMessage(result: Extract<ParadisCliShellCommandResult, { ok: false }>): string {
	switch (result.reason) {
		case 'unsupported':
			return localize('paradis.cliShellCommand.unsupported', "この OS では para コマンドをシェルに入れられません。");
		case 'not-ours':
			return localize('paradis.cliShellCommand.notOurs', "同じ名前の para が既にあり、Para Code が置いたものではないので、上書きしませんでした。");
		case 'not-installed':
			return localize('paradis.cliShellCommand.notInstalled', "Para Code が置いた para コマンドは見つかりませんでした。");
		case 'development-build':
			return localize('paradis.cliShellCommand.developmentBuild', "開発版からは para コマンドをシェルに入れません（配布版の para を書き換えてしまうため）。");
		default:
			return localize('paradis.cliShellCommand.notWritable', "/usr/local/bin にも ~/.local/bin にも書けませんでした。");
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'paradis.cliExternal.installShellCommand',
			title: localize2('paradis.cliShellCommand.install', "シェルに para コマンドを入れる"),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		let result: ParadisCliShellCommandResult;
		try {
			result = await accessor.get(IMainProcessService).getChannel(PARADIS_CLI_SHELL_COMMAND_CHANNEL).call<ParadisCliShellCommandResult>(ParadisCliShellCommandMethod.Install);
		} catch (error) {
			accessor.get(ILogService).warn('[ParadisCliShellCommand] install failed', error);
			result = { ok: false, reason: 'not-writable' };
		}
		if (!result.ok) {
			notificationService.notify({ severity: Severity.Warning, message: failureMessage(result) });
			return;
		}
		const message = result.shadowedBy !== undefined
			? localize('paradis.cliShellCommand.shadowed', "{0} に para コマンドを入れましたが、{1} に別の para があり、シェルではそちらが先に動くかもしれません。", result.path, result.shadowedBy)
			: result.onPath
				? localize('paradis.cliShellCommand.installed', "{0} に para コマンドを入れました。外のターミナルで para auth login を打つと、Para Code につながります（設定「Para Code の外のターミナルから para を使えるようにする」をオンにしてください）。", result.path)
				: localize('paradis.cliShellCommand.installedNotOnPath', "{0} に para コマンドを入れました。このフォルダはシェルの PATH に無いかもしれません。シェルの設定ファイルで PATH に足してから、para auth login を打ってください。", result.path);
		notificationService.notify({ severity: result.shadowedBy !== undefined ? Severity.Warning : Severity.Info, message });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'paradis.cliExternal.uninstallShellCommand',
			title: localize2('paradis.cliShellCommand.uninstall', "シェルから para コマンドを外す"),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notificationService = accessor.get(INotificationService);
		let result: ParadisCliShellCommandResult;
		try {
			result = await accessor.get(IMainProcessService).getChannel(PARADIS_CLI_SHELL_COMMAND_CHANNEL).call<ParadisCliShellCommandResult>(ParadisCliShellCommandMethod.Uninstall);
		} catch {
			result = { ok: false, reason: 'not-installed' };
		}
		notificationService.notify(result.ok
			? { severity: Severity.Info, message: localize('paradis.cliShellCommand.removed', "{0} の para コマンドを外しました。", result.path) }
			: { severity: Severity.Warning, message: failureMessage(result) });
	}
});
