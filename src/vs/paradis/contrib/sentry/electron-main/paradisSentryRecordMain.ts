/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Server as ElectronIPCServer } from '../../../../base/parts/ipc/electron-main/ipc.electron.js';
import { IParadisSentryRecordService, PARADIS_SENTRY_RECORD_CHANNEL, ParadisSentryRecordLog } from '../common/paradisSentryRecordLog.js';
import { paradisSentryMainLevel, paradisSentryMainState, setParadisSentryGateRecordListener } from './paradisSentryMain.js';

/**
 * Keeps the last envelopes the gate decided on (in memory only) and lets windows read them for the
 * "Show What Was Sent to Sentry" command. Decisions made before this runs (the first seconds of the
 * startup) are not in it; envelopes wait for the level until about then anyway.
 */
export function paradisRegisterSentryRecord(mainProcessElectronServer: ElectronIPCServer, disposables: DisposableStore): void {
	const log = new ParadisSentryRecordLog();
	setParadisSentryGateRecordListener(record => log.add(record));
	disposables.add(toDisposable(() => setParadisSentryGateRecordListener(undefined)));
	const service: IParadisSentryRecordService = {
		getSnapshot: async () => ({ state: paradisSentryMainState().state, level: paradisSentryMainLevel(), entries: log.list() }),
	};
	mainProcessElectronServer.registerChannel(PARADIS_SENTRY_RECORD_CHANNEL, ProxyChannel.fromService(service, disposables));
}
