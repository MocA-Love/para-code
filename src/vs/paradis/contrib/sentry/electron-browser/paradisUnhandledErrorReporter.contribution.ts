/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { errorHandler, setUnexpectedErrorHandler } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IExtensionService } from '../../../../workbench/services/extensions/common/extensions.js';
import { markParadisErrorOrigin, reportParadisDiagnosticError } from '../common/paradisSentryDiagnostics.js';
import { ParadisListenerLeakFold, paradisIsExtensionHostRelay, paradisRelayedExtensionId, paradisUnhandledErrorSafeExtra } from '../common/paradisUnhandledErrorExtra.js';

/**
 * upstream の `Workbench`（`workbench/browser/workbench.ts`）は起動時に `setUnexpectedErrorHandler`
 * を自前のハンドラ（`logService.error()` するだけ）で上書きする。結果、`onUnexpectedError` 経由の
 * 例外は最初から Sentry に届く経路が無い（2026-08、ローカルログには数百件出ている
 * `TypeError: Cannot read properties of undefined (reading 'terminalInstance')` が
 * Sentry 側には 0 件だったことで発覚）。
 *
 * upstream ファイルは直接改変せず、`setUnexpectedErrorHandler` が「後勝ちの単純代入」であることを
 * 利用して、既存ハンドラをさらに一段ラップする形で Sentry 送信を足す。scope は明示的に `patched` を
 * 渡す — `paradisClassifySentryEvent` は `para.scope` タグの無い自動キャプチャを
 * `/vs/paradis/` を含まないスタックだと問答無用で捨てるため、upstream 由来の例外はタグなしでは
 * 一切届かない。
 */
class ParadisUnhandledErrorReporterContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.paradisUnhandledErrorReporter';

	constructor(@IExtensionService private readonly extensionService: IExtensionService) {
		super();
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		// 同じ listener の漏れは 1 回の起動で 1 件だけ送る（upstream は本数が増えるたびに報告し直す）。
		const listenerLeaks = new ParadisListenerLeakFold();
		setUnexpectedErrorHandler(error => {
			previousHandler(error);
			try {
				if (!listenerLeaks.shouldReport(error)) {
					return;
				}
				// 拡張ホストから届いた例外には印を付け、Para Code 自身の例外と別の issue にする。
				if (paradisIsExtensionHostRelay(new Error().stack)) {
					// どの拡張の例外かは識別子だけを送る（パスは送らない）。
					markParadisErrorOrigin(error, 'extension-host', paradisRelayedExtensionId(error, extensionId => this.isInstalledExtension(extensionId)));
				}
				reportParadisDiagnosticError('patched', 'unhandled-error', 'on-unexpected-error', error, paradisUnhandledErrorSafeExtra(error));
			} catch {
				// Reporting must never break the handler chain it is piggybacking on.
			}
		});
	}

	/** 登録されていて、開発中（`--extensionDevelopmentPath`）でない拡張か。 */
	private isInstalledExtension(extensionId: string): boolean {
		const extension = this.extensionService.extensions.find(candidate => ExtensionIdentifier.equals(candidate.identifier, extensionId));
		return extension !== undefined && !extension.isUnderDevelopment;
	}
}

registerWorkbenchContribution2(ParadisUnhandledErrorReporterContribution.ID, ParadisUnhandledErrorReporterContribution, WorkbenchPhase.AfterRestored);
