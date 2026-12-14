/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Sentry に何を送るかを利用者が確かめられるようにする。説明の文書を開くコマンドと、
// この起動で送った（または止めた）中身を、伏せた後の形で読み取り専用の文書に出すコマンド。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ITextModelContentProvider, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IParadisSentryRecordService, IParadisSentryRecordSnapshot, PARADIS_SENTRY_RECORD_CHANNEL, PARADIS_SENTRY_RECORD_LIMIT, PARADIS_SHOW_SENTRY_DATA_POLICY_COMMAND_ID, PARADIS_SHOW_SENTRY_SENT_DATA_COMMAND_ID, paradisFormatSentryRecord } from '../common/paradisSentryRecordLog.js';


const PARADIS_SENTRY_RECORD_SCHEME = 'paradis-sentry-record';
const PARADIS_SENTRY_RECORD_URI = URI.from({ scheme: PARADIS_SENTRY_RECORD_SCHEME, path: '/sentry-sent.jsonc' });
const PARADIS_SENTRY_DATA_POLICY_PATH = 'vs/paradis/contrib/sentry/electron-browser/media/paradisSentryData.md';

const category = localize2('paradis.sentry.category', "Para Code");

function explanation(): string[] {
	return [
		localize('paradis.sentry.record.line1', "この起動で Sentry に送った内容（outcome: sent）と、設定で送らなかった内容（outcome: blocked）の直近 {0} 件です。新しいものが上です。確認用の取り込みモードでは、送る代わりにファイルへ書いたもの（captured）になります。", PARADIS_SENTRY_RECORD_LIMIT),
		localize('paradis.sentry.record.line2', "中身は伏せた後の、実際に送る形です。ただしクラッシュの報告に付く minidump（binary）は伏せられず、大きさだけを出しています。送れずに後で送り直した分は 2 回出ます。この記録はアプリのメモリにだけあり、ファイルにも Sentry にも送りません。アプリを終了すると消えます。"),
		localize('paradis.sentry.record.line3', "state は Sentry が動いているか（ready）、動いていない理由です。level は telemetry.telemetryLevel から決めた送る範囲です（off / crash / error / all）。"),
	];
}

/** The record as the text of the document: an explanation, then the snapshot read from main. */
async function readParadisSentryRecordText(mainProcessService: IMainProcessService): Promise<string> {
	let snapshot: IParadisSentryRecordSnapshot;
	try {
		snapshot = await ProxyChannel.toService<IParadisSentryRecordService>(mainProcessService.getChannel(PARADIS_SENTRY_RECORD_CHANNEL)).getSnapshot();
	} catch {
		snapshot = { state: 'unavailable', level: undefined, entries: [] };
	}
	return paradisFormatSentryRecord(snapshot, explanation());
}

/** The read-only document behind {@link PARADIS_SENTRY_RECORD_URI}. */
class ParadisSentryRecordContentProvider extends Disposable implements ITextModelContentProvider, IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.paradisSentryRecordContent';

	constructor(
		@ITextModelService textModelService: ITextModelService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(PARADIS_SENTRY_RECORD_SCHEME, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		const text = await readParadisSentryRecordText(this.mainProcessService);
		const existing = this.modelService.getModel(resource);
		if (existing) {
			existing.setValue(text);
			return existing;
		}
		return this.modelService.createModel(text, this.languageService.createById('jsonc'), resource);
	}
}

registerWorkbenchContribution2(ParadisSentryRecordContentProvider.ID, ParadisSentryRecordContentProvider, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: PARADIS_SHOW_SENTRY_SENT_DATA_COMMAND_ID,
			title: localize2('paradis.showSentrySentData', "Sentry に送った内容を見る"),
			category,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const mainProcessService = accessor.get(IMainProcessService);
		// 開いたままの文書は開き直しても読み直されないので、最新の記録を入れてから前に出す
		const open = accessor.get(IModelService).getModel(PARADIS_SENTRY_RECORD_URI);
		if (open) {
			open.setValue(await readParadisSentryRecordText(mainProcessService));
		}
		await editorService.openEditor({ resource: PARADIS_SENTRY_RECORD_URI, options: { pinned: true } });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: PARADIS_SHOW_SENTRY_DATA_POLICY_COMMAND_ID,
			title: localize2('paradis.showSentryDataPolicy', "Sentry に送る内容について"),
			category,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor({ resource: FileAccess.asFileUri(PARADIS_SENTRY_DATA_POLICY_PATH), options: { pinned: true } });
	}
});
