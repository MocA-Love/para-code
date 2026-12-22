/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 音声エージェントの別ウィンドウ「声」の中身（設計の案 A「会話の記録」）。上から、作りとモデルと費用の帯、
// 返事を作れなかった理由の帯、会話の記録、話しかける欄（マイクのボタンで声の会話を始める・止める）。

import * as dom from '../../../../base/browser/dom.js';
import { IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { timeout } from '../../../../base/common/async.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL } from '../common/paradisVoiceAgentGeminiLive.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisVoiceAgentConversation, ParadisVoiceAgentProblem } from './paradisVoiceAgentConversation.js';
import { ParadisVoiceAgentVoiceController } from './paradisVoiceAgentVoice.js';
import { paradisVoiceAgentConfirmAnswer } from '../common/paradisVoiceAgentConfirm.js';

const $ = dom.$;

/** 「設定 (Para Code)」の音声エージェントの節（paradisSettingsDialog.ts の PARADIS_VOICE_AGENT_SETTINGS_SECTION_ID）。 */
const SETTINGS_SECTION_ID = 'psd-sec-voiceagent';
const OPEN_SETTINGS_COMMAND_ID = 'paradis.openSettingsDialog';

const PROVIDER_NAMES = { anthropic: 'Anthropic', gemini: 'Gemini', openai: 'OpenAI' } as const;

function usd(value: number): string {
	return `$${value.toFixed(value < 0.1 ? 3 : 2)}`;
}

/** 道具を使った記録の 1 行。 */
function toolLine(name: string, failed: boolean): string {
	switch (name) {
		case 'list_spaces': return failed ? localize('paradis.voiceAgent.window.toolSpacesFailed', "スペースの一覧を読めませんでした") : localize('paradis.voiceAgent.window.toolSpaces', "スペースの一覧を読みました");
		case 'list_terminals': return failed ? localize('paradis.voiceAgent.window.toolTerminalsFailed', "ターミナルの一覧を読めませんでした") : localize('paradis.voiceAgent.window.toolTerminals', "ターミナルの一覧を読みました");
		case 'read_terminal': return failed ? localize('paradis.voiceAgent.window.toolReadFailed', "ターミナルの画面を読めませんでした") : localize('paradis.voiceAgent.window.toolRead', "ターミナルの画面を読みました");
		case 'send_terminal_input': return failed ? localize('paradis.voiceAgent.window.toolSendFailed', "ターミナルへ送れませんでした") : localize('paradis.voiceAgent.window.toolSend', "ターミナルへ送りました");
		case 'send_terminal_key': return failed ? localize('paradis.voiceAgent.window.toolKeyFailed', "キーを押せませんでした") : localize('paradis.voiceAgent.window.toolKey', "キーを押しました");
		case 'list_agent_requests': return failed ? localize('paradis.voiceAgent.window.toolRequestsFailed', "待っている承認・質問を読めませんでした") : localize('paradis.voiceAgent.window.toolRequests', "待っている承認・質問を読みました");
		case 'answer_agent_request': return failed ? localize('paradis.voiceAgent.window.toolAnswerFailed', "承認・質問に答えられませんでした") : localize('paradis.voiceAgent.window.toolAnswer', "承認・質問に答えました");
		case 'watch_terminal': return failed ? localize('paradis.voiceAgent.window.toolWatchFailed', "見張りを足せませんでした") : localize('paradis.voiceAgent.window.toolWatch', "見張りを足しました（終わったら知らせます）");
		case 'remind_me': return failed ? localize('paradis.voiceAgent.window.toolRemindFailed', "知らせる時刻を足せませんでした") : localize('paradis.voiceAgent.window.toolRemind', "知らせる時刻を足しました");
		case 'list_watches': return failed ? localize('paradis.voiceAgent.window.toolListWatchesFailed', "見張りの一覧を読めませんでした") : localize('paradis.voiceAgent.window.toolListWatches', "見張りの一覧を読みました");
		case 'cancel_watch': return failed ? localize('paradis.voiceAgent.window.toolCancelWatchFailed', "見張りを外せませんでした") : localize('paradis.voiceAgent.window.toolCancelWatch', "見張りを外しました");
		default: return failed ? localize('paradis.voiceAgent.window.toolOtherFailed', "{0} を使えませんでした", name) : localize('paradis.voiceAgent.window.toolOther', "{0} を使いました", name);
	}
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
		case 'toolLoop':
			return { text: localize('paradis.voiceAgent.window.toolLoop', "道具を何度も呼んで、答えにたどり着けませんでした。聞き方を変えてみてください。"), danger: false, openSettings: false };
		case 'unreadable':
			return { text: localize('paradis.voiceAgent.window.unreadable', "LLM の返事を読めませんでした。もう一度話しかけてください。"), danger: false, openSettings: false };
		case 'overBudget':
			return { text: localize('paradis.voiceAgent.window.overBudget', "今月の上限 ${0} を超えたので、返事を止めています。", problem.budget), danger: true, openSettings: true };
		case 'liveNeedsVoice':
			return { text: localize('paradis.voiceAgent.window.liveNeedsVoice', "Gemini Live の作りでは、マイクのボタンで声の会話を始めると、文字でも話しかけられます。文字だけで話すときは、設定で「Scribe ＋文字の LLM」を選んでください。"), danger: false, openSettings: false };
		case 'noVoiceKey':
			return { text: localize('paradis.voiceAgent.window.noVoiceKey', "ElevenLabs の API キーがありません。声の聞き取りと読み上げに使います。設定の「音声エージェント」で入れてください。"), danger: false, openSettings: true };
		case 'wakeEngine':
			return { text: localize('paradis.voiceAgent.window.wakeEngine', "ウェイクワードの部品を読めませんでした。Para Code を入れ直してください。今はウェイクワードを使わずに話しかけられます。"), danger: true, openSettings: false };
		case 'wakeModels':
			return { text: localize('paradis.voiceAgent.window.wakeModels', "ウェイクワードのモデルを読めませんでした。設定の「音声エージェント」で、モデルを落とし直してください。"), danger: true, openSettings: true };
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
			const what = problem.where === 'live' ? 'Gemini Live' : problem.where === 'listen' ? localize('paradis.voiceAgent.window.listenWhat', "聞き取り（ElevenLabs Scribe）") : localize('paradis.voiceAgent.window.speechWhat', "読み上げ（ElevenLabs）");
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
	private readonly talkButton: ParadisButton;
	private readonly stopButton: ParadisButton;
	private readonly moreButton: ParadisButton;
	private readonly enrollStrip: HTMLElement;
	private readonly enrollText: HTMLElement;
	private readonly statusHover: IManagedHover;
	private readonly micHover: IManagedHover;
	private readonly costHover: IManagedHover;
	private readonly bannerStore = this._register(new DisposableStore());
	/** 記録の中のボタン（描き直すたびに捨てる）。 */
	private readonly logStore = this._register(new DisposableStore());

	constructor(
		container: HTMLElement,
		private readonly conversation: ParadisVoiceAgentConversation,
		private readonly voice: ParadisVoiceAgentVoiceController,
		transparencyActive: boolean,
		@ICommandService private readonly commandService: ICommandService,
		@IHostService private readonly hostService: IHostService,
		@IHoverService private readonly hoverService: IHoverService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super();
		this.root = dom.append(container, $('.paradis-voice-agent-window'));
		// 透過が有効な間は OS のタイトルバーが無い（エージェント一覧の窓と同じ）。見出しで窓を動かし、信号の 3 つの分を空ける
		this.root.classList.toggle('paradis-voice-agent-transparent', transparencyActive);

		const toolbar = dom.append(this.root, $('.paradis-voice-agent-toolbar'));
		this.mode = dom.append(toolbar, $('span.paradis-voice-agent-mode'));
		this.brain = dom.append(toolbar, $('span.paradis-voice-agent-brain'));
		dom.append(toolbar, $('span.paradis-voice-agent-grow'));
		this.cost = dom.append(toolbar, $('span.paradis-voice-agent-cost'));
		this.costHover = this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.cost, ''));
		// 声の登録などの、ふだん使わない操作
		this.moreButton = this._register(new ParadisButton(toolbar, { kind: 'icon', small: true, icon: Codicon.ellipsis, ariaLabel: localize('paradis.voiceAgent.window.more', "その他の操作") }));
		this.hover(this.moreButton.element, localize('paradis.voiceAgent.window.more', "その他の操作"));
		this._register(this.moreButton.onDidClick(() => this.showMoreMenu()));
		const settings = this._register(new ParadisButton(toolbar, { kind: 'icon', small: true, icon: Codicon.gear, ariaLabel: localize('paradis.voiceAgent.window.settings', "音声エージェントの設定") }));
		this.hover(settings.element, localize('paradis.voiceAgent.window.settings', "音声エージェントの設定"));
		this._register(settings.onDidClick(() => void this.openSettings()));

		this.banner = dom.append(this.root, $('.paradis-voice-agent-banner'));
		this.log = dom.append(this.root, $('.paradis-voice-agent-log'));
		this.log.setAttribute('role', 'log');
		this.log.setAttribute('aria-live', 'polite');

		// 声の登録の途中だけ出す帯（何秒集まったか、登録する・やめる）
		this.enrollStrip = dom.append(this.root, $('.paradis-voice-agent-enroll-strip'));
		this.enrollText = dom.append(this.enrollStrip, $('span.paradis-voice-agent-enroll-text'));
		const enrollDone = this._register(new ParadisButton(this.enrollStrip, { kind: 'primary', small: true, label: localize('paradis.voiceAgent.window.enrollDone', "登録する") }));
		this._register(enrollDone.onDidClick(() => void this.voice.finishEnroll()));
		const enrollCancel = this._register(new ParadisButton(this.enrollStrip, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.window.enrollCancelShort', "やめる") }));
		this._register(enrollCancel.onDidClick(() => void this.voice.cancelEnroll()));

		const bar = dom.append(this.root, $('.paradis-voice-agent-bar'));
		this.status = dom.append(bar, $('span.paradis-voice-agent-status'));
		this.statusHover = this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.status, ''));
		this.micButton = this._register(new ParadisButton(bar, { kind: 'icon', small: true, icon: Codicon.mic, ariaLabel: localize('paradis.voiceAgent.window.micStart', "声で話す（マイクを使う）") }));
		this.micButton.element.classList.add('paradis-voice-agent-mic');
		dom.setVisibility(this.voice.supported, this.micButton.element);
		this.micHover = this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.micButton.element, ''));
		this._register(this.micButton.onDidClick(() => void this.voice.toggle()));
		// 押して話す（設定「押している間だけ聞く」のときだけ出る）。押している間だけ聞く
		this.talkButton = this._register(new ParadisButton(bar, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.window.talk', "押して話す") }));
		this.talkButton.element.classList.add('paradis-voice-agent-talk');
		this.hover(this.talkButton.element, localize('paradis.voiceAgent.window.talkHover', "押している間だけ聞きます（スペースキーを押していても同じ）"));
		this._register(dom.addDisposableListener(this.talkButton.element, dom.EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button === 0) {
				this.talkButton.element.setPointerCapture(e.pointerId);
				void this.voice.setTalking(true);
			}
		}));
		for (const type of [dom.EventType.POINTER_UP, 'pointercancel', 'lostpointercapture']) {
			this._register(dom.addDisposableListener(this.talkButton.element, type, () => void this.voice.setTalking(false)));
		}
		// 読み上げを止める（話している間だけ出る。Esc でも止まる）
		this.stopButton = this._register(new ParadisButton(bar, { kind: 'icon', small: true, icon: Codicon.debugStop, ariaLabel: localize('paradis.voiceAgent.window.stopSpeaking', "読み上げを止める (Esc)") }));
		this.stopButton.element.classList.add('paradis-voice-agent-stop');
		this.hover(this.stopButton.element, localize('paradis.voiceAgent.window.stopSpeaking', "読み上げを止める (Esc)"));
		this._register(this.stopButton.onDidClick(() => void this.voice.stopSpeaking()));
		this.input = this._register(new ParadisInputField(bar, {
			ariaLabel: localize('paradis.voiceAgent.window.inputAria', "音声エージェントに話しかける"),
			placeholder: localize('paradis.voiceAgent.window.placeholderText', "文字で話しかける"),
			small: true,
		}));
		this.input.element.classList.add('paradis-voice-agent-input');
		this.sendButton = this._register(new ParadisButton(bar, { kind: 'primary', small: true, label: localize('paradis.voiceAgent.window.send', "送る") }));
		this.hover(this.sendButton.element, localize('paradis.voiceAgent.window.sendHover', "文字で話しかける (Enter)"));
		this._register(this.sendButton.onDidClick(() => this.submit()));
		this._register(dom.addDisposableListener(this.input.inputElement, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				this.submit();
			}
		}));

		this._register(dom.addDisposableListener(this.root, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => this.onKeyDown(e)));
		this._register(dom.addDisposableListener(this.root, dom.EventType.KEY_UP, (e: KeyboardEvent) => {
			if (e.key === ' ' && this.voice.talking) {
				e.preventDefault();
				void this.voice.setTalking(false);
			}
		}));
		this._register(dom.addDisposableListener(dom.getWindow(container), dom.EventType.BLUR, () => void this.voice.setTalking(false)));

		this._register(this.conversation.onDidChange(() => this.render()));
		this._register(this.voice.onDidChange(() => this.render()));
		this.render();
	}

	private hover(element: HTMLElement, text: string): void {
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), element, text));
	}

	/** 「…」のメニュー（声の登録・登録した声のこと）。 */
	private showMoreMenu(): void {
		const voiceOn = this.voice.state !== 'off' && this.voice.state !== 'starting';
		const actions: IAction[] = [
			toAction({
				id: 'paradis.voiceAgent.enroll',
				label: localize('paradis.voiceAgent.window.enrollMenu', "声を登録する…"),
				tooltip: localize('paradis.voiceAgent.window.enrollMenuHint', "ウェイクワードを使う声の会話の間だけ使えます"),
				enabled: voiceOn && this.voice.usesWakeWord && this.voice.enrollSeconds === undefined,
				run: () => this.voice.startEnroll(),
			}),
			toAction({
				id: 'paradis.voiceAgent.openSettingsMenu',
				label: localize('paradis.voiceAgent.window.openSettingsMenu', "音声エージェントの設定を開く"),
				run: () => this.openSettings(),
			}),
		];
		this.contextMenuService.showContextMenu({ getAnchor: () => this.moreButton.element, getActions: () => actions });
	}

	focus(): void {
		this.input.focus();
	}

	layout(): void {
		// 高さは CSS の flex で決まる。記録の末尾を見せ続ける
		this.log.scrollTop = this.log.scrollHeight;
	}

	/** Esc で読み上げを止める。「押している間だけ聞く」なら、文字の欄の外でスペースを押している間だけ聞く。 */
	private onKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape' && this.voice.state === 'speaking') {
			e.preventDefault();
			e.stopPropagation();
			void this.voice.stopSpeaking();
			return;
		}
		if (e.key === ' ' && this.voice.pushToTalk && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !dom.isEditableElement(e.target as Element)) {
			e.preventDefault();
			void this.voice.setTalking(true);
		}
	}

	private submit(): void {
		const text = this.input.value;
		if (!text.trim()) {
			return;
		}
		this.input.value = '';
		void this.voice.wakeIfStandby();
		// 操作の確かめを待っている間は、文字の「はい」「いいえ」も答えとして受ける
		if (this.conversation.approval) {
			const answer = paradisVoiceAgentConfirmAnswer(text);
			if (answer === 'yes' && this.conversation.approval.requiresButton) {
				this.conversation.addNote(localize('paradis.voiceAgent.window.approvalNeedsButton', "送る文は文字の「はい」では許可しません。カードで全文を確かめて「許可」を押してください。"));
				return;
			}
			if (answer === 'yes') {
				this.conversation.approve();
				return;
			}
			if (answer === 'no') {
				this.conversation.decline();
				return;
			}
		}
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

	/** 操作の確かめのカード。待っている間だけ「許可」「やめる」のボタンを出す。 */
	private renderApproval(text: string, decision: string | undefined, pending: boolean): void {
		const card = dom.append(this.log, $('.paradis-voice-agent-approval'));
		dom.append(card, $('.paradis-voice-agent-approval-text')).textContent = text;
		if (pending) {
			const buttons = dom.append(card, $('.paradis-voice-agent-approval-buttons'));
			const allow = this.logStore.add(new ParadisButton(buttons, { kind: 'primary', small: true, label: localize('paradis.voiceAgent.window.approve', "許可") }));
			this.logStore.add(allow.onDidClick(() => this.conversation.approve()));
			const decline = this.logStore.add(new ParadisButton(buttons, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.window.decline', "やめる") }));
			this.logStore.add(decline.onDidClick(() => this.conversation.decline()));
			const approval = this.conversation.approval;
			let hint: string;
			if (approval?.requiresButton) {
				hint = localize('paradis.voiceAgent.window.approveButtonHint', "送る文はこのカードの全文で確かめてください。「許可」を押したときだけ送ります。2 分で取り下げます。");
			} else if (approval?.requiresHold) {
				hint = localize('paradis.voiceAgent.window.approveHoldHint', "エージェントへの答えは、窓の「許可」か、押して話すで「はい」と言ったときだけ送ります。2 分で取り下げます。");
			} else {
				hint = localize('paradis.voiceAgent.window.approveHint', "声で「はい」「いいえ」と答えても決まります。2 分で取り下げます。");
			}
			dom.append(card, $('.paradis-voice-agent-approval-hint')).textContent = hint;
			return;
		}
		dom.append(card, $('.paradis-voice-agent-approval-result')).textContent = decision === 'approved'
			? localize('paradis.voiceAgent.window.approved', "許可しました")
			: decision === 'timedOut'
				? localize('paradis.voiceAgent.window.approvalTimedOut', "答えが無かったので、やめました")
				: localize('paradis.voiceAgent.window.declined', "やめました");
	}

	/** 下の帯の状態（短い文字と、ツールチップの説明）。読み上げ中を最優先し、次に考え中、マイクの状態の順。 */
	private statusText(thinking: boolean): { readonly short: string; readonly detail: string } {
		const state = this.voice.state;
		const item = (short: string, detail: string) => ({ short, detail });
		if (state === 'speaking') {
			return item(localize('paradis.voiceAgent.window.speaking', "話しています"), localize('paradis.voiceAgent.window.speakingDetail', "読み上げ中です。話し始めるか Esc で止まります。"));
		}
		if (this.conversation.state === 'confirming') {
			return item(localize('paradis.voiceAgent.window.confirming', "許可を待っています"), localize('paradis.voiceAgent.window.confirmingDetail', "記録のカードの「許可」か「やめる」で決めてください。"));
		}
		if (thinking) {
			return item(localize('paradis.voiceAgent.window.thinking', "考え中"), localize('paradis.voiceAgent.window.thinkingDetail', "返事を作っています。"));
		}
		if (state === 'starting') {
			return item(localize('paradis.voiceAgent.window.starting', "準備中"), localize('paradis.voiceAgent.window.startingDetail', "マイクを準備しています。"));
		}
		if (state === 'standby') {
			return item(localize('paradis.voiceAgent.window.standbyShort', "待ち受け"), localize('paradis.voiceAgent.window.standby', "ウェイクワードで起きます（音は手元で聞いています）"));
		}
		if (state === 'listening') {
			return this.voice.pushToTalk && !this.voice.talking
				? item(localize('paradis.voiceAgent.window.holdToTalkShort', "押して話す"), localize('paradis.voiceAgent.window.holdToTalk', "押している間だけ聞きます"))
				: item(localize('paradis.voiceAgent.window.listening', "聞いています"), localize('paradis.voiceAgent.window.listeningDetail', "話しかけてください。マイクのボタンで止まります。"));
		}
		return item(localize('paradis.voiceAgent.window.idle', "待機"), localize('paradis.voiceAgent.window.idleDetail', "マイクのボタンで声の会話を始めます。下の欄から文字でも話しかけられます。"));
	}

	private render(): void {
		const conversation = this.conversation;
		const listening = conversation.listening;
		dom.clearNode(this.mode);
		createParadisChip(this.mode, listening === 'live' ? 'Gemini Live' : localize('paradis.voiceAgent.window.scribe', "Scribe ＋文字の LLM"));
		const brain = conversation.brain;
		this.brain.textContent = listening === 'live' ? PARADIS_VOICE_AGENT_GEMINI_LIVE_MODEL : `${brain.model} · ${brain.effort}`;

		const usage = conversation.monthlyUsage;
		const budget = conversation.monthlyBudget;
		this.cost.textContent = localize('paradis.voiceAgent.window.cost', "この会話 {0}", usd(conversation.costUsd));
		this.costHover.update(budget > 0
			? localize('paradis.voiceAgent.window.monthWithBudget', "今月 {0} / 上限 ${1}", usd(usage.usd), budget)
			: localize('paradis.voiceAgent.window.month', "今月 {0}（上限なし）", usd(usage.usd)));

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

		this.logStore.clear();
		dom.clearNode(this.log);
		if (conversation.entries.length === 0) {
			dom.append(this.log, $('.paradis-voice-agent-empty')).textContent = this.voice.supported
				? localize('paradis.voiceAgent.window.emptyVoiceTools', "マイクのボタンを押すと声で話しかけられます。下の欄から文字でも話しかけられます。スペースとターミナルの一覧、ターミナルの画面（設定で許したとき）を読んで答えます。")
				: localize('paradis.voiceAgent.window.emptyText', "下の欄から文字で話しかけられます。声の会話は Mac のデスクトップ版で使えます。");
		}
		for (const [index, entry] of conversation.entries.entries()) {
			if (entry.role === 'tool') {
				const line = dom.append(this.log, $('.paradis-voice-agent-message.note.tool'));
				line.classList.toggle('failed', entry.failed === true);
				line.textContent = entry.latencyMs !== undefined
					? localize('paradis.voiceAgent.window.toolWithTime', "{0}（{1} 秒）", toolLine(entry.text, entry.failed === true), (entry.latencyMs / 1000).toFixed(1))
					: toolLine(entry.text, entry.failed === true);
				continue;
			}
			if (entry.role === 'approval') {
				this.renderApproval(entry.text, entry.decision, conversation.approval?.index === index);
				continue;
			}
			const message = dom.append(this.log, $(`.paradis-voice-agent-message.${entry.role}`));
			message.textContent = entry.text;
			if (entry.role === 'note') {
				continue;
			}
			const meta: string[] = [new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })];
			if (entry.latencyMs !== undefined) {
				meta.push(localize('paradis.voiceAgent.window.latency', "{0} 秒", (entry.latencyMs / 1000).toFixed(1)));
			}
			if (entry.firstAudioMs !== undefined) {
				// 話し終わりから返事の最初の音まで（流しながら読むと短くなる。前と後を比べるため）
				meta.push(localize('paradis.voiceAgent.window.firstAudio', "最初の音 {0} 秒", (entry.firstAudioMs / 1000).toFixed(1)));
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
		const status = this.statusText(thinking);
		this.status.textContent = status.short;
		this.statusHover.update(status.detail);
		const on = voiceState !== 'off';
		const talkable = this.voice.pushToTalk && (voiceState === 'listening' || voiceState === 'speaking');
		// 部品の CSS の display が勝つので、出し入れは要素の style で行う
		dom.setVisibility(talkable, this.talkButton.element);
		this.talkButton.element.classList.toggle('active', talkable && this.voice.talking);
		this.talkButton.element.setAttribute('aria-pressed', String(this.voice.talking));
		dom.setVisibility(voiceState === 'speaking', this.stopButton.element);
		const enrollSeconds = this.voice.enrollSeconds;
		dom.setVisibility(enrollSeconds !== undefined, this.enrollStrip);
		this.enrollText.textContent = enrollSeconds !== undefined
			? localize('paradis.voiceAgent.window.enrolling', "声を登録中（{0} / 6 秒）。ふだんの声で話してください", enrollSeconds.toFixed(1))
			: '';
		this.micHover.update(on ? localize('paradis.voiceAgent.window.micStop', "声の会話を止める") : localize('paradis.voiceAgent.window.micStart', "声で話す（マイクを使う）"));
		this.micButton.element.classList.toggle('active', on);
		this.micButton.element.setAttribute('aria-pressed', String(on));
		this.micButton.element.setAttribute('aria-label', on ? localize('paradis.voiceAgent.window.micStop', "声の会話を止める") : localize('paradis.voiceAgent.window.micStart', "声で話す（マイクを使う）"));
		this.layout();
	}
}
