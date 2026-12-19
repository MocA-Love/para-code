/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの別ウィンドウ「声」の中身（設計の案 A「会話の記録」）。上から、作りとモデルと費用の帯、
// 返事を作れなかった理由の帯、会話の記録、話しかける欄（マイクのボタンで声の会話を始める・止める）。

import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { timeout } from '../../../../base/common/async.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisVoiceAgentConversation, ParadisVoiceAgentProblem } from './paradisVoiceAgentConversation.js';
import { ParadisVoiceAgentVoiceController } from './paradisVoiceAgentVoice.js';

const $ = dom.$;

/** 「設定 (Para Code)」の音声エージェントの節（paradisSettingsDialog.ts の PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID）。 */
const SETTINGS_SECTION_ID = 'psd-sec-voiceagent';
const OPEN_SETTINGS_COMMAND_ID = 'paradis.openSettingsDialog';

const PROVIDER_NAMES = { anthropic: 'Anthropic', gemini: 'Gemini', openai: 'OpenAI' } as const;

function usd(value: number): string {
	return `$${value.toFixed(value < 0.1 ? 3 : 2)}`;
}

/** 帯に出す文と、設定を開くボタンを出すか。 */
function describeProblem(problem: ParadisVoiceAgentProblem): { readonly text: string; readonly danger: boolean; readonly openSettings: boolean } {
	switch (problem.kind) {
		case 'noKey':
			return { text: localize('paradis.voiceAgent.window.noKey', "{0} の API キーがありません。設定の「音声エージェント」で入れてください。", PROVIDER_NAMES[problem.provider]), danger: false, openSettings: true };
		case 'failure':
			switch (problem.failure) {
				case 'invalidKey': return { text: localize('paradis.voiceAgent.window.invalidKey', "{0} の API キーが通りません（認証に失敗）。", PROVIDER_NAMES[problem.provider]), danger: true, openSettings: true };
				case 'limited': return { text: localize('paradis.voiceAgent.window.limited', "{0} の回数の上限に当たりました。少し待ってから話しかけてください。", PROVIDER_NAMES[problem.provider]), danger: false, openSettings: false };
				case 'server': return { text: localize('paradis.voiceAgent.window.server', "{0} のサーバーが答えませんでした。少し待ってからもう一度話しかけてください。", PROVIDER_NAMES[problem.provider]), danger: false, openSettings: false };
				case 'network': return { text: localize('paradis.voiceAgent.window.network', "{0} につながりませんでした。ネットワークを確かめてください。", PROVIDER_NAMES[problem.provider]), danger: false, openSettings: false };
				case 'request': return { text: localize('paradis.voiceAgent.window.request', "{0} が要求を受け付けませんでした。設定のモデルとエフォートを確かめてください。", PROVIDER_NAMES[problem.provider]), danger: true, openSettings: true };
			}
		case 'refused':
			return { text: localize('paradis.voiceAgent.window.refused', "LLM がこの発言には答えませんでした。言い方を変えてみてください。"), danger: false, openSettings: false };
		case 'unreadable':
			return { text: localize('paradis.voiceAgent.window.unreadable', "LLM の返事を読めませんでした。もう一度話しかけてください。"), danger: false, openSettings: false };
		case 'overBudget':
			return { text: localize('paradis.voiceAgent.window.overBudget', "今月の上限 ${0} を超えたので、返事を止めています。", problem.budget), danger: true, openSettings: true };
		case 'liveNotYet':
			return { text: localize('paradis.voiceAgent.window.liveNotYetVoice', "Gemini Live の作りはまだ使えません。今は設定で「Scribe ＋文字の LLM」を選んでください。"), danger: false, openSettings: true };
		case 'noVoiceKey':
			return { text: localize('paradis.voiceAgent.window.noVoiceKey', "ElevenLabs の API キーがありません。声の聞き取りと読み上げに使います。設定の「音声エージェント」で入れてください。"), danger: false, openSettings: true };
		case 'noVoice':
			return { text: localize('paradis.voiceAgent.window.noVoice', "読み上げの声が決まっていません。設定の「通知」の音声報告で ElevenLabs の声を選んでください。"), danger: false, openSettings: true };
		case 'voice':
			switch (problem.code) {
				case 'micDenied': return { text: localize('paradis.voiceAgent.window.micDenied', "マイクが許可されていません。macOS のシステム設定の「プライバシーとセキュリティ」→「マイク」で Para Code を許可してください。"), danger: true, openSettings: false };
				case 'noInput': return { text: localize('paradis.voiceAgent.window.noInput', "使えるマイクが見つかりません。マイクをつないでから、もう一度マイクのボタンを押してください。"), danger: true, openSettings: false };
				case 'helperMissing': return { text: localize('paradis.voiceAgent.window.helperMissing', "マイクと読み上げの補助プログラムが見つかりません。Para Code を入れ直してください。"), danger: true, openSettings: false };
				case 'engine':
				case 'exited': return { text: localize('paradis.voiceAgent.window.voiceEngine', "マイクと読み上げが止まりました。もう一度マイクのボタンを押してください。"), danger: true, openSettings: false };
			}
		case 'voiceService': {
			const what = problem.where === 'listen' ? localize('paradis.voiceAgent.window.listenWhat', "聞き取り（ElevenLabs Scribe）") : localize('paradis.voiceAgent.window.speechWhat', "読み上げ（ElevenLabs）");
			switch (problem.failure) {
				case 'invalidKey': return { text: localize('paradis.voiceAgent.window.voiceInvalidKey', "{0} の API キーが通りません（認証に失敗）。", what), danger: true, openSettings: true };
				case 'limited': return { text: localize('paradis.voiceAgent.window.voiceLimited', "{0} の回数か残高の上限に当たりました。", what), danger: true, openSettings: false };
				case 'server': return { text: localize('paradis.voiceAgent.window.voiceServer', "{0} のサーバーとの接続が切れました。もう一度マイクのボタンを押してください。", what), danger: false, openSettings: false };
				case 'network': return { text: localize('paradis.voiceAgent.window.voiceNetwork', "{0} につながりませんでした。ネットワークを確かめてください。", what), danger: false, openSettings: false };
			}
		}
	}
}

export class ParadisVoiceAgentWindowView extends Disposable {
	private readonly root: HTMLElement;
	private readonly mode: HTMLElement;
	private readonly brain: HTMLElement;
	private readonly cost: HTMLElement;
	private readonly banner: HTMLElement;
	private readonly log: HTMLElement;
	private readonly status: HTMLElement;
	private readonly input: ParadisInputField;
	private readonly sendButton: ParadisButton;
	private readonly micButton: ParadisButton;
	private readonly bannerStore = this._register(new DisposableStore());

	constructor(
		container: HTMLElement,
		private readonly conversation: ParadisVoiceAgentConversation,
		private readonly voice: ParadisVoiceAgentVoiceController,
		@ICommandService private readonly commandService: ICommandService,
		@IHostService private readonly hostService: IHostService,
	) {
		super();
		this.root = dom.append(container, $('.paradis-voice-agent-window'));

		const toolbar = dom.append(this.root, $('.paradis-voice-agent-toolbar'));
		this.mode = dom.append(toolbar, $('span.paradis-voice-agent-mode'));
		this.brain = dom.append(toolbar, $('span.paradis-voice-agent-brain'));
		dom.append(toolbar, $('span.paradis-voice-agent-grow'));
		this.cost = dom.append(toolbar, $('span.paradis-voice-agent-cost'));
		const settings = this._register(new ParadisButton(toolbar, { kind: 'icon', small: true, icon: Codicon.gear, ariaLabel: localize('paradis.voiceAgent.window.settings', "音声エージェントの設定") }));
		this._register(settings.onDidClick(() => void this.openSettings()));

		this.banner = dom.append(this.root, $('.paradis-voice-agent-banner'));
		this.log = dom.append(this.root, $('.paradis-voice-agent-log'));
		this.log.setAttribute('role', 'log');
		this.log.setAttribute('aria-live', 'polite');

		const bar = dom.append(this.root, $('.paradis-voice-agent-bar'));
		this.status = dom.append(bar, $('span.paradis-voice-agent-status'));
		this.micButton = this._register(new ParadisButton(bar, { kind: 'icon', small: true, icon: Codicon.mic, ariaLabel: localize('paradis.voiceAgent.window.micStart', "声で話す（マイクを使う）") }));
		this.micButton.element.classList.add('paradis-voice-agent-mic');
		this.micButton.element.classList.toggle('hidden', !this.voice.supported);
		this._register(this.micButton.onDidClick(() => void this.voice.toggle()));
		this.input = this._register(new ParadisInputField(bar, {
			ariaLabel: localize('paradis.voiceAgent.window.inputAria', "音声エージェントに話しかける"),
			placeholder: localize('paradis.voiceAgent.window.placeholderText', "文字で話しかける"),
			small: true,
		}));
		this.input.element.classList.add('paradis-voice-agent-input');
		this.sendButton = this._register(new ParadisButton(bar, { kind: 'primary', small: true, label: localize('paradis.voiceAgent.window.send', "送る") }));
		this._register(this.sendButton.onDidClick(() => this.submit()));
		this._register(dom.addDisposableListener(this.input.inputElement, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				this.submit();
			}
		}));

		this._register(this.conversation.onDidChange(() => this.render()));
		this._register(this.voice.onDidChange(() => this.render()));
		this.render();
	}

	focus(): void {
		this.input.focus();
	}

	layout(): void {
		// 高さは CSS の flex で決まる。記録の末尾を見せ続ける
		this.log.scrollTop = this.log.scrollHeight;
	}

	private submit(): void {
		const text = this.input.value;
		if (!text.trim()) {
			return;
		}
		this.input.value = '';
		void this.conversation.send(text);
	}

	/**
	 * 設定はメインの窓で開く。統合のモーダルは今フォーカスのある窓に開くので、「声」の小さな窓から押すと狭い窓の中に
	 * 開いてしまう。先にメインの窓を前へ出し、フォーカスが移るのを少し待ってから開く。
	 */
	private async openSettings(): Promise<void> {
		await this.hostService.focus(mainWindow);
		for (let waited = 0; waited < 1000 && !mainWindow.document.hasFocus(); waited += 50) {
			await timeout(50);
		}
		await this.commandService.executeCommand(OPEN_SETTINGS_COMMAND_ID, SETTINGS_SECTION_ID);
	}

	private render(): void {
		const conversation = this.conversation;
		const listening = conversation.listening;
		dom.clearNode(this.mode);
		createParadisChip(this.mode, listening === 'live' ? 'Gemini Live' : localize('paradis.voiceAgent.window.scribe', "Scribe ＋文字の LLM"));
		const brain = conversation.brain;
		this.brain.textContent = listening === 'live' ? '' : `${brain.model} · ${brain.effort}`;

		const usage = conversation.monthlyUsage;
		const budget = conversation.monthlyBudget;
		this.cost.textContent = localize('paradis.voiceAgent.window.cost', "この会話 {0}", usd(conversation.costUsd));
		this.cost.title = budget > 0
			? localize('paradis.voiceAgent.window.monthWithBudget', "今月 {0} / 上限 ${1}", usd(usage.usd), budget)
			: localize('paradis.voiceAgent.window.month', "今月 {0}（上限なし）", usd(usage.usd));

		this.bannerStore.clear();
		dom.clearNode(this.banner);
		const problem = conversation.problem;
		this.banner.classList.toggle('hidden', problem === undefined);
		if (problem) {
			const view = describeProblem(problem);
			this.banner.classList.toggle('danger', view.danger);
			dom.append(this.banner, $(`span${ThemeIcon.asCSSSelector(view.danger ? Codicon.error : Codicon.warning)}`)).setAttribute('aria-hidden', 'true');
			dom.append(this.banner, $('span.paradis-voice-agent-banner-text')).textContent = view.text;
			if (view.openSettings) {
				const button = this.bannerStore.add(new ParadisButton(this.banner, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.window.openSettings', "設定を開く") }));
				this.bannerStore.add(button.onDidClick(() => void this.openSettings()));
			}
		}

		dom.clearNode(this.log);
		if (conversation.entries.length === 0) {
			dom.append(this.log, $('.paradis-voice-agent-empty')).textContent = this.voice.supported
				? localize('paradis.voiceAgent.window.emptyVoice', "マイクのボタンを押すと声で話しかけられます。下の欄から文字でも話しかけられます。エージェントの状況を読む道具は、次の版で足します。")
				: localize('paradis.voiceAgent.window.emptyText', "下の欄から文字で話しかけられます。声の会話は Mac のデスクトップ版で使えます。");
		}
		for (const entry of conversation.entries) {
			const message = dom.append(this.log, $(`.paradis-voice-agent-message.${entry.role}`));
			message.textContent = entry.text;
			if (entry.role === 'note') {
				continue;
			}
			const meta: string[] = [new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })];
			if (entry.latencyMs !== undefined) {
				meta.push(localize('paradis.voiceAgent.window.latency', "{0} 秒", (entry.latencyMs / 1000).toFixed(1)));
			}
			if (entry.costUsd !== undefined) {
				meta.push(usd(entry.costUsd));
			}
			dom.append(this.log, $(`.paradis-voice-agent-meta.${entry.role}`)).textContent = meta.join(' · ');
		}

		const interim = this.voice.interim;
		if (interim) {
			dom.append(this.log, $('.paradis-voice-agent-message.user.interim')).textContent = interim;
		}

		const thinking = conversation.state === 'thinking';
		const voiceState = this.voice.state;
		this.status.classList.toggle('thinking', thinking);
		this.status.classList.toggle('listening', voiceState === 'listening' && !thinking);
		this.status.classList.toggle('speaking', voiceState === 'speaking');
		this.status.textContent = voiceState === 'speaking' ? localize('paradis.voiceAgent.window.speaking', "話しています")
			: thinking ? localize('paradis.voiceAgent.window.thinking', "考え中")
				: voiceState === 'starting' ? localize('paradis.voiceAgent.window.starting', "マイクを準備中")
					: voiceState === 'listening' ? localize('paradis.voiceAgent.window.listening', "聞いています")
						: localize('paradis.voiceAgent.window.idle', "待機");
		const on = voiceState !== 'off';
		this.micButton.element.classList.toggle('active', on);
		this.micButton.element.setAttribute('aria-pressed', String(on));
		this.micButton.element.setAttribute('aria-label', on ? localize('paradis.voiceAgent.window.micStop', "声の会話を止める") : localize('paradis.voiceAgent.window.micStart', "声で話す（マイクを使う）"));
		this.layout();
	}
}
