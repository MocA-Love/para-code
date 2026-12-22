/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING } from '../../agentIde/common/paradisAgentIde.js';
import { ParadisSessionResumeService } from '../../sessionResume/node/paradisSessionResumeChannel.js';
import { paradisAgentPastHistory } from './paradisAgentPastHistory.js';
import { paradisRegisterMcpToolProvider } from '../../agentBrowser/common/paradisMcpToolProvider.js';
import { ParadisAgentHistoryToolProvider } from './paradisAgentHistoryToolProvider.js';
import { Event } from '../../../../base/common/event.js';
import { IParadisMobileHumanAskSummary } from '../common/paradisMobileHumanAsks.js';
import { IDisposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IPCServer, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEncryptionService } from '../../../../platform/encryption/common/encryptionService.js';
import { NativeParsedArgs } from '../../../../platform/environment/common/argv.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { NativeHostService } from '../../../../platform/native/common/nativeHostService.js';
import { IParadisCdpFrameSubscription, IParadisSharedPageBindings, PARADIS_CDP_TARGET_CHANNEL } from '../../agentBrowser/common/paradisAgentBrowser.js';
import { PARADIS_MOBILE_RELAY_CHANNEL } from '../common/paradisMobileRelay.js';
import { PARADIS_MOBILE_WINDOW_LEASE_CHANNEL, ParadisMobileWindowLeaseClient } from '../common/paradisMobileWindowLease.js';
import { ParadisMobileVoiceEvent } from '../common/paradisMobileVoiceStream.js';
import type { IParadisHumanAskPaneSource } from '../../humanAsk/common/paradisHumanAskPane.js';
import { ParadisMobileRelayService } from './paradisMobileRelayService.js';
import { paradisSetWatchMobileSink } from '../../watches/node/paradisWatchesService.js';

/**
 * shared process 側でモバイルリレーサービスを生成し、IPCチャネルとして公開する。
 * renderer 側は ISharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL) で接続する。
 * sharedProcessMain.ts から1行で呼ぶ（既存の registerParadis* と同じ形）。
 *
 * 長期秘密鍵の暗号化のため、main プロセスの 'encryption'(safeStorage) チャネルを注入する。
 * sharedPageBindings は agentBrowser の共有ページバインディング（同一 shared process 内の
 * ParadisAgentBrowserService 実体。targets応答の sharedToken 用）。
 * voiceClips は同一 shared process の通知サービスが発火する音声通知（流れの開始・断片・終わりと、
 * 1 本まるごとの MP3）で、音声通知を開始しているモバイルへ配るために注入する。
 * OS のスリープ復帰は main の 'nativeHost' チャネルから受け、リレーの接続を即座に確かめさせる。
 * humanAskPanes は「人が答えるもの」の台帳の書き手の登録口（同じ shared process の中だけ）。
 * humanAskSummary はスマホの要対応に出す台帳の件数と印の出どころ（同じ shared process の台帳。human-ask.v1）。
 */
export function registerParadisMobileRelay(server: IPCServer, userDataPath: string, mainProcessService: IMainProcessService, logService: ILogService, configurationService: IConfigurationService, args: NativeParsedArgs, sharedPageBindings?: IParadisSharedPageBindings, voiceClips?: Event<ParadisMobileVoiceEvent>, voiceListenerProbe?: (probe: () => number) => IDisposable, humanAskPanes?: (source: IParadisHumanAskPaneSource) => IDisposable, humanAskSummary?: { readonly onDidChange: Event<unknown>; read(): IParadisMobileHumanAskSummary }): IDisposable {
	const store = new DisposableStore();
	const encryptionService = ProxyChannel.toService<IEncryptionService>(mainProcessService.getChannel('encryption'));
	// ブラウザミラーの再描画プッシュ購読（electron-main の beginFrameSubscription を中継）
	const cdpFrames = ProxyChannel.toService<IParadisCdpFrameSubscription>(mainProcessService.getChannel(PARADIS_CDP_TARGET_CHANNEL));
	const windowLeaseClient = new ParadisMobileWindowLeaseClient(mainProcessService.getChannel(PARADIS_MOBILE_WINDOW_LEASE_CHANNEL));
	const service = store.add(new ParadisMobileRelayService(userDataPath, encryptionService, cdpFrames, sharedPageBindings, windowLeaseClient, logService, configurationService, args, voiceClips));
	// 声を聞いているモバイルの数を、音声 ticket の発行（agentBrowser）へ知らせる口（通知サービス経由。同じ shared process の中だけ）
	if (voiceListenerProbe !== undefined) {
		store.add(voiceListenerProbe(() => service.mobileVoiceListenerCount()));
	}
	// OS のスリープ復帰（electron-main の powerMonitor）。shared process は眠っていた間に経路が
	// 死んだことを保活の ping（45秒ごと）でしか知れないので、復帰したら今すぐ確かめさせる。
	const nativeHostService = new NativeHostService(-1 /* shared process は window ではない */, mainProcessService) as INativeHostService;
	store.add(nativeHostService.onDidResumeOS(() => {
		service.handleSystemResume().catch(error => logService.warn('[paradisMobileRelay] resume probe failed', error));
	}));
	// ペインの質問・許可を「人が答えるもの」の台帳へ載せる書き手（humanAsk）へ、今の待ちの読むだけの口を渡す
	if (humanAskPanes !== undefined) {
		store.add(humanAskPanes(service.humanAskPaneSource()));
	}
	// 見張りの台帳がなったら、スマホへも知らせる（同じ shared process の中だけ）
	store.add(paradisSetWatchMobileSink({
		notify: (fired, message) => service.notifyWatch({ title: message.title, body: message.body, ...(fired.watch.trigger.kind === 'agent' ? { agentToken: fired.watch.trigger.paneToken } : {}) }),
	}));
	if (humanAskSummary !== undefined) {
		const publish = () => service.setHumanAsks(humanAskSummary.read()).catch(error => logService.trace('[paradisMobileRelay] human asks summary failed', String(error)));
		store.add(humanAskSummary.onDidChange(publish));
		void publish();
	}
	// 会話の履歴を構造化して返す MCP の道具（`para agent sessions` / `history`）。会話の持ち主はこの中継なので、ここで登録する
	// 過去の会話は、セッション履歴の台帳（使うときに作る）と記録ファイルを後ろから読む部品で読む
	let resume: ParadisSessionResumeService | undefined;
	const past = paradisAgentPastHistory(() => {
		const service = resume ??= new ParadisSessionResumeService(undefined, logService);
		return {
			list: request => service.list(request),
			transcriptPathOf: catalogId => service.transcriptPathOf(catalogId),
			launchedInParaCode: async (agent, sessionId) => agent !== 'opencode' && await service.launchLedger.profile(agent, sessionId) !== undefined,
		};
	});
	store.add(paradisRegisterMcpToolProvider(new ParadisAgentHistoryToolProvider(service.agentHistorySource(() => configurationService.getValue(PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING) === true, past))));
	server.registerChannel(PARADIS_MOBILE_RELAY_CHANNEL, ProxyChannel.fromService(service, store));
	return store;
}
