/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの別ウィンドウ「声」の開け閉め。開き方は「エージェント一覧」と同じ（同じ renderer の補助ウィンドウ、
// paradisAgentLiveWindowService.ts）。スペースに属さず、位置は前回の場所に戻す。会話は窓ごとに 1 つで、閉じると捨てる。
// 試験の機能（paradis.voiceAgent.enabled）がオフになったら、窓を閉じて待っている返事も捨てる。

import { DisposableStore, Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAuxiliaryWindowService } from '../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IParadisSerializedWindowBounds, paradisRestoreLiveWindowBounds } from '../../../browser/paradisLiveWindowBounds.js';
import { paradisApplyAuxiliaryWindowTransparency, paradisIsAuxiliaryWindowTransparencyActive } from '../../windowTransparency/browser/paradisAuxiliaryWindowTransparency.js';
import { IParadisAuxiliaryWindowScopeService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { PARADIS_VOICE_AGENT_ENABLED_SETTING } from '../common/paradisVoiceAgent.js';
import { ParadisVoiceAgentConversation } from './paradisVoiceAgentConversation.js';
import { IParadisVoiceAgentToolsService } from './paradisVoiceAgentToolsService.js';
import { ParadisVoiceAgentVoiceController } from './paradisVoiceAgentVoice.js';
import { ParadisVoiceAgentWindowView } from './paradisVoiceAgentWindowView.js';

/** 「声」の窓の中にフォーカスがあるか（この窓でだけキーを横取りする）。 */
export const ParadisVoiceAgentWindowFocusContext = new RawContextKey<boolean>('paradisVoiceAgentWindowFocus', false);

const WINDOW_STATE_STORAGE_KEY = 'paradis.voiceAgent.windowState';

export interface IParadisVoiceAgentWindowService {
	readonly _serviceBrand: undefined;
	/** 開く（開いていれば前面へ）。試験の機能がオフなら何もしない。 */
	open(): Promise<void>;
	close(): void;
}

export const IParadisVoiceAgentWindowService = createDecorator<IParadisVoiceAgentWindowService>('paradisVoiceAgentWindowService');

export class ParadisVoiceAgentWindowService extends Disposable implements IParadisVoiceAgentWindowService {
	declare readonly _serviceBrand: undefined;

	private windowConversation: ParadisVoiceAgentConversation | undefined;
	private windowDisposables: DisposableStore | undefined;
	private focusWindow: (() => void) | undefined;
	private closeWindow: (() => void) | undefined;
	private opening = false;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAuxiliaryWindowService private readonly auxiliaryWindowService: IAuxiliaryWindowService,
		@IStorageService private readonly storageService: IStorageService,
		@IParadisAuxiliaryWindowScopeService private readonly auxiliaryWindowScopeService: IParadisAuxiliaryWindowScopeService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IParadisVoiceAgentToolsService private readonly toolsService: IParadisVoiceAgentToolsService,
	) {
		super();
		// 試験の機能を切ったら、窓と待っている返事を止める（API キーは残す）
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_VOICE_AGENT_ENABLED_SETTING) && !this.enabled) {
				this.close();
			}
		}));
	}

	private get enabled(): boolean {
		return this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_ENABLED_SETTING) === true;
	}

	async open(): Promise<void> {
		if (!this.enabled) {
			return;
		}
		if (this.windowDisposables) {
			this.focusWindow?.();
			return;
		}
		if (this.opening) {
			return;
		}
		this.opening = true;
		const disposables = this._register(new DisposableStore());
		try {
			const transparencyActive = paradisIsAuxiliaryWindowTransparencyActive(this.layoutService);
			const auxiliaryWindow = disposables.add(await this.auxiliaryWindowService.open({
				bounds: paradisRestoreLiveWindowBounds(this.storageService, WINDOW_STATE_STORAGE_KEY),
				nativeTitlebar: !transparencyActive,
				transparent: transparencyActive,
			}));
			// スタイルの読み込みを待つ間に閉じられたら、開いていないことにする（エージェント一覧と同じ）
			let closedWhileLoading = false;
			let stopWaiting: (() => void) | undefined;
			const closed = new Promise<void>(resolve => stopWaiting = resolve);
			const earlyUnload = auxiliaryWindow.onUnload(() => {
				closedWhileLoading = true;
				stopWaiting?.();
			});
			try {
				await Promise.race([auxiliaryWindow.whenStylesHaveLoaded, closed]);
			} finally {
				earlyUnload.dispose();
			}
			if (closedWhileLoading) {
				this._store.deleteAndLeak(disposables);
				disposables.dispose();
				return;
			}
			auxiliaryWindow.window.document.title = localize('paradis.voiceAgent.windowTitle', "声");
			disposables.add(paradisApplyAuxiliaryWindowTransparency(auxiliaryWindow.container, this.configurationService));
			disposables.add(this.auxiliaryWindowScopeService.registerScopelessWindow(auxiliaryWindow.window.vscodeWindowId));

			const scopedContextKeyService = disposables.add(this.contextKeyService.createScoped(auxiliaryWindow.window.document.body));
			ParadisVoiceAgentWindowFocusContext.bindTo(scopedContextKeyService).set(true);
			const scopedInstantiationService = disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContextKeyService])));

			// 新しい会話を始める。前の窓を閉じたときに断るようにした組み込みの呼び元を、また通すようにする
			void this.toolsService.open();
			const conversation = disposables.add(scopedInstantiationService.createInstance(ParadisVoiceAgentConversation, () => Date.now(), (url: string, init: RequestInit) => fetch(url, init)));
			this.windowConversation = conversation;
			const voice = disposables.add(scopedInstantiationService.createInstance(ParadisVoiceAgentVoiceController, conversation));
			const view = disposables.add(scopedInstantiationService.createInstance(ParadisVoiceAgentWindowView, auxiliaryWindow.container, conversation, voice, transparencyActive));
			disposables.add(auxiliaryWindow.onUnload(() => this.onWindowClosed(disposables, auxiliaryWindow.createState())));
			disposables.add(auxiliaryWindow.onWillLayout(() => view.layout()));

			this.focusWindow = () => auxiliaryWindow.window.focus();
			this.closeWindow = () => auxiliaryWindow.window.close();
			this.windowDisposables = disposables;
			view.focus();
		} catch (error) {
			this._store.deleteAndLeak(disposables);
			disposables.dispose();
			throw error;
		} finally {
			this.opening = false;
		}
	}

	close(): void {
		this.closeWindow?.();
	}

	private onWindowClosed(disposables: DisposableStore, state: { bounds?: IParadisSerializedWindowBounds }): void {
		if (this.windowDisposables !== disposables) {
			return;
		}
		this.windowDisposables = undefined;
		this.focusWindow = undefined;
		this.closeWindow = undefined;
		// 閉じたら、その会話の手番をすぐ止め（開き直した後に古い手番の要求が届かないように）、順番待ちの書き込みも捨てる
		this.windowConversation?.cancel();
		this.windowConversation = undefined;
		void this.toolsService.cancel();
		if (state.bounds) {
			this.storageService.store(WINDOW_STATE_STORAGE_KEY, JSON.stringify(state.bounds), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		// onUnload の中で自分を dispose すると購読の解除中に再入するため、次のタスクへ回す
		queueMicrotask(() => {
			this._store.deleteAndLeak(disposables);
			disposables.dispose();
		});
	}
}

registerSingleton(IParadisVoiceAgentWindowService, ParadisVoiceAgentWindowService, InstantiationType.Delayed);
