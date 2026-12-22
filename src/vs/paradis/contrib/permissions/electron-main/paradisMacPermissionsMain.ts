/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 権限タブが見せる、Para Code 本体の macOS の権限を読む main のチャネル（paradis.mainProcess.contribution.ts から登録）。
//
// 読むだけ。OS の確認を出す API（askForMediaAccess、isTrustedAccessibilityClient(true)、デスクトップ・書類の試し読み）は
// 呼ばない。フルディスクアクセスは、保護された場所（~/Library/Safari・~/Library/Mail）の一覧を試して決める。許可が無いと
// EPERM になり、確認は出ない。

import { systemPreferences } from 'electron';
import { promises as fs } from 'fs';
import { homedir, userInfo } from 'os';
import { join } from '../../../../base/common/path.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { IDisposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IServerChannel, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import {
	IParadisMacPermissionsService,
	IParadisMacPermissionsSnapshot,
	PARADIS_MAC_PERMISSIONS_CHANNEL,
	ParadisMacAppPermissionId,
	ParadisMacPermissionState,
	paradisCombineFullDiskAccess,
	paradisFullDiskAccessFromReadResult,
	paradisMacStateFromMediaStatus,
} from '../common/paradisMacPermissions.js';

/** フルディスクアクセスが無いと読めない場所（どれも、読みに行っても OS の確認は出ない）。 */
const FULL_DISK_ACCESS_PROBES = ['Library/Safari', 'Library/Mail'];

/**
 * 利用者の本当のホーム。TCC が守るのは本当のホームの下なので、HOME を差し替えて起動していても（開発版の隔離など）そこを見る。
 */
function realHome(): string {
	try {
		return userInfo().homedir;
	} catch {
		return homedir();
	}
}

async function readFullDiskAccess(home: string): Promise<ParadisMacPermissionState> {
	const results = await Promise.all(FULL_DISK_ACCESS_PROBES.map(async relative => {
		try {
			await fs.readdir(join(home, relative));
			return paradisFullDiskAccessFromReadResult(undefined);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			return paradisFullDiskAccessFromReadResult(typeof code === 'string' ? code : 'UNKNOWN');
		}
	}));
	return paradisCombineFullDiskAccess(results);
}

function mediaStatus(type: 'microphone' | 'camera' | 'screen'): ParadisMacPermissionState {
	try {
		return paradisMacStateFromMediaStatus(systemPreferences.getMediaAccessStatus(type));
	} catch {
		return 'unknown';
	}
}

/** 本体の権限を読む。 */
export class ParadisMacPermissionsMainService implements IParadisMacPermissionsService {

	async read(): Promise<IParadisMacPermissionsSnapshot> {
		if (!isMacintosh) {
			return { macintosh: false, states: {} };
		}
		const states: Partial<Record<ParadisMacAppPermissionId, ParadisMacPermissionState>> = {
			fullDiskAccess: await readFullDiskAccess(realHome()),
			microphone: mediaStatus('microphone'),
			camera: mediaStatus('camera'),
			screenRecording: mediaStatus('screen'),
			// false: 確認を出さずに今の状態だけを読む
			accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied',
		};
		return { macintosh: true, states };
	}
}

/** チャネルを開く。 */
export function paradisRegisterMacPermissions(channelHost: { registerChannel(name: string, channel: IServerChannel<string>): void }): IDisposable {
	const store = new DisposableStore();
	channelHost.registerChannel(PARADIS_MAC_PERMISSIONS_CHANNEL, ProxyChannel.fromService(new ParadisMacPermissionsMainService(), store));
	return store;
}
