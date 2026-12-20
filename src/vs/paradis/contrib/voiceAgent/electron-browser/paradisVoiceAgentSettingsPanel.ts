/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 「設定 (Para Code)」の「音声エージェント」の節のうち、入り切りの行（ダイアログの ROWS）より下の部分。
 * 試験の機能がオフの間は何も出さない（入り切りの 1 行だけが残る）。オンの間は、聞き取りの作り・文字の LLM・
 * 読み上げの速さ・4 社の API キー・費用の上限・送る文字を、ほかの節と同じ行（psd-row）で描く。
 *
 * 行の形に収まらない理由: 作りと会社で「要るキー」と薄くする行が変わり、モデルとエフォートの選択肢が会社ごとに
 * 変わるため。API キーの値は画面へ出さない（ある・無い・確かめた結果だけ）。
 */

import './media/paradisVoiceAgentSettings.css';
import * as dom from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IParadisDialogService } from '../../confirmDialog/browser/paradisDialogService.js';
import { createParadisChip, ParadisChipTone } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisSegmented } from '../../../browser/paradisSegmented.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { IParadisVoiceAgentKeysService, ParadisVoiceAgentKeySaveError } from '../browser/paradisVoiceAgentKeys.js';
import { IParadisVoiceAgentVoiceService } from '../browser/paradisVoiceAgentVoice.js';
import { IParadisVoiceAgentWakeService } from '../browser/paradisVoiceAgentWake.js';
import { PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT, PARADIS_VOICE_AGENT_WAKE_PHRASES, PARADIS_VOICE_AGENT_WAKE_WORDS, ParadisVoiceAgentWakePhrase } from '../common/paradisVoiceAgentWake.js';
import { PARADIS_VOICE_AGENT_WAKE_MODELS_BYTES, paradisVoiceAgentMegabytes } from '../common/paradisVoiceAgentWakeModels.js';
import { IParadisNotificationsSettingsService } from '../../notifications/browser/paradisNotificationsSettings.js';
import type { IParadisElevenLabsVoice } from '../../notifications/common/paradisElevenLabs.js';
import {
	PARADIS_VOICE_AGENT_ENABLED_SETTING,
	PARADIS_VOICE_AGENT_KEY_PROVIDERS,
	PARADIS_VOICE_AGENT_LISTENING_SETTING,
	PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING,
	PARADIS_VOICE_AGENT_LLM_MODEL_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDERS,
	PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING,
	PARADIS_VOICE_AGENT_MODELS,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATES,
	PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING,
	PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING,
	PARADIS_VOICE_AGENT_VOICE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_SETTING,
	paradisVoiceAgentEffort,
	paradisVoiceAgentListening,
	paradisVoiceAgentLlmProvider,
	paradisVoiceAgentModel,
	paradisVoiceAgentMonthlyBudget,
	paradisVoiceAgentPlaybackRate,
	paradisVoiceAgentRequiredKeys,
	ParadisVoiceAgentKeyProvider,
	ParadisVoiceAgentKeyVerdict,
	ParadisVoiceAgentListening,
	ParadisVoiceAgentLlmProvider,
} from '../common/paradisVoiceAgent.js';

const $ = dom.$;

/** この節で読む設定（変わったら描き直す）。 */
const WATCHED_SETTINGS = [
	PARADIS_VOICE_AGENT_ENABLED_SETTING,
	PARADIS_VOICE_AGENT_LISTENING_SETTING,
	PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING,
	PARADIS_VOICE_AGENT_LLM_MODEL_SETTING,
	PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING,
	PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING,
	PARADIS_VOICE_AGENT_VOICE_SETTING,
	PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING,
	PARADIS_VOICE_AGENT_WAKE_SETTING,
	PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING,
	PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING,
	PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING,
	PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING,
];

const STR_GROUP_LISTENING = localize('paradis.voiceAgent.settings.groupListening', "聞き取り");
const STR_GROUP_LLM = localize('paradis.voiceAgent.settings.groupLlm', "考える（文字の LLM）");
/** 「声」の窓を開くコマンド（paradisVoiceAgentWindow.contribution.ts）。 */
const OPEN_VOICE_WINDOW_COMMAND = 'paradis.voiceAgent.open';
const STR_GROUP_VOICE = localize('paradis.voiceAgent.settings.groupVoice', "読み上げ");
const STR_GROUP_KEYS = localize('paradis.voiceAgent.settings.groupKeys', "API キー（キーチェーンに保存し、設定ファイルには書きません）");
const STR_GROUP_COST = localize('paradis.voiceAgent.settings.groupCost', "費用");
const STR_GROUP_SHARE = localize('paradis.voiceAgent.settings.groupShare', "送る文字");
const STR_NOT_USED_IN_LIVE = localize('paradis.voiceAgent.settings.notUsedInLive', "Gemini Live を選んでいる間は使いません。");
const STR_CHECK = localize('paradis.voiceAgent.settings.check', "確かめる");
const STR_DELETE = localize('paradis.voiceAgent.settings.delete', "消す");
const STR_SAVE = localize('paradis.voiceAgent.settings.save', "保存");
const STR_PASTE = localize('paradis.voiceAgent.settings.paste', "キーを貼り付け");
const STR_MASKED = '•'.repeat(16);

const PROVIDER_LABELS: Readonly<Record<ParadisVoiceAgentLlmProvider, string>> = {
	anthropic: localize('paradis.voiceAgent.settings.providerAnthropic', "Claude（Anthropic）"),
	gemini: 'Gemini',
	openai: localize('paradis.voiceAgent.settings.providerOpenAI', "GPT（OpenAI）"),
};

const KEY_LABELS: Readonly<Record<ParadisVoiceAgentKeyProvider, string>> = {
	elevenlabs: localize('paradis.voiceAgent.settings.keyElevenLabs', "ElevenLabs の API キー"),
	gemini: localize('paradis.voiceAgent.settings.keyGemini', "Gemini の API キー"),
	anthropic: localize('paradis.voiceAgent.settings.keyAnthropic', "Anthropic の API キー"),
	openai: localize('paradis.voiceAgent.settings.keyOpenAI', "OpenAI の API キー"),
};

const KEY_USES: Readonly<Record<ParadisVoiceAgentKeyProvider, string>> = {
	elevenlabs: localize('paradis.voiceAgent.settings.useElevenLabs', "聞き取り（Scribe v3 Live）と読み上げに使います。通知の読み上げと同じキーです。"),
	gemini: localize('paradis.voiceAgent.settings.useGemini', "Gemini Live、または文字の LLM に Gemini を選んだときに使います。"),
	anthropic: localize('paradis.voiceAgent.settings.useAnthropic', "文字の LLM に Claude を選んだときに使います。"),
	openai: localize('paradis.voiceAgent.settings.useOpenAI', "文字の LLM に GPT を選んだときに使います。"),
};

/** キーの札（状態）。 */
function keyChip(has: boolean, verdict: ParadisVoiceAgentKeyVerdict | undefined, checking: boolean): { readonly label: string; readonly tone: ParadisChipTone } {
	if (!has) {
		return { label: localize('paradis.voiceAgent.settings.chipUnset', "未設定"), tone: 'neutral' };
	}
	if (checking) {
		return { label: localize('paradis.voiceAgent.settings.chipChecking', "確かめています"), tone: 'neutral' };
	}
	switch (verdict) {
		case 'valid': return { label: localize('paradis.voiceAgent.settings.chipValid', "確認済み"), tone: 'success' };
		case 'limited': return { label: localize('paradis.voiceAgent.settings.chipLimited', "確認済み（回数の上限）"), tone: 'warning' };
		case 'invalid': return { label: localize('paradis.voiceAgent.settings.chipInvalid', "通らない"), tone: 'danger' };
		case 'error': return { label: localize('paradis.voiceAgent.settings.chipError', "確かめられない"), tone: 'warning' };
		default: return { label: localize('paradis.voiceAgent.settings.chipUnchecked', "未確認"), tone: 'neutral' };
	}
}

/** 行の下に出す注意（無ければ undefined）。 */
function keyWarning(has: boolean, required: boolean, verdict: ParadisVoiceAgentKeyVerdict | undefined, saveError: ParadisVoiceAgentKeySaveError | undefined): { readonly text: string; readonly danger: boolean } | undefined {
	if (saveError === 'malformed') {
		return { text: localize('paradis.voiceAgent.settings.malformed', "キーとして読めませんでした。空白や改行を含めずに、キーだけを貼り付けてください。"), danger: true };
	}
	if (saveError === 'plaintextOnDisk') {
		return { text: localize('paradis.voiceAgent.settings.plaintextOnDisk', "キーチェーンが使えないため、このキーは暗号化しないまま残ってしまいます。保存しませんでした。"), danger: true };
	}
	if (has && verdict === 'invalid') {
		return { text: localize('paradis.voiceAgent.settings.invalid', "このキーは通りませんでした（認証に失敗）。キーを貼り直して「確かめる」を押してください。"), danger: true };
	}
	if (has && verdict === 'error') {
		return { text: localize('paradis.voiceAgent.settings.checkError', "会社のサーバーかネットワークの都合で確かめられませんでした。少し待ってからもう一度押してください。"), danger: false };
	}
	if (!has && required) {
		return { text: localize('paradis.voiceAgent.settings.required', "今の作りではこのキーが要ります。"), danger: false };
	}
	return undefined;
}

export class ParadisVoiceAgentSettingsPanel extends Disposable {
	private readonly root: HTMLElement;
	private readonly body = this._register(new DisposableStore());
	private readonly checks = new Map<ParadisVoiceAgentKeyProvider, CancellationTokenSource>();
	private readonly saveErrors = new Map<ParadisVoiceAgentKeyProvider, ParadisVoiceAgentKeySaveError>();
	private readonly pendingRender = this._register(new MutableDisposable());
	/** 描き直しの間だけ持つ、打ちかけのキー（描き直しの後に欄へ戻し、すぐ捨てる）。 */
	private readonly typedKeys = new Map<ParadisVoiceAgentKeyProvider, string>();
	/** 今描いているキーの欄（未設定のキーだけ）。 */
	private readonly keyInputs = new Map<ParadisVoiceAgentKeyProvider, HTMLInputElement>();
	/** ElevenLabs の声の一覧。読み始めたら 'loading'、読めなかったら null。 */
	private voices: readonly IParadisElevenLabsVoice[] | 'loading' | null | undefined;

	constructor(
		section: HTMLElement,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IParadisDialogService private readonly paradisDialogService: IParadisDialogService,
		@IParadisVoiceAgentKeysService private readonly keys: IParadisVoiceAgentKeysService,
		@IParadisVoiceAgentVoiceService private readonly voiceService: IParadisVoiceAgentVoiceService,
		@IParadisNotificationsSettingsService private readonly notificationsSettings: IParadisNotificationsSettingsService,
		@IParadisVoiceAgentWakeService private readonly wakeService: IParadisVoiceAgentWakeService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.root = dom.append(section, $('.paradis-voice-agent-settings'));
		this._register(toDisposable(() => {
			for (const source of this.checks.values()) {
				source.dispose(true);
			}
			this.checks.clear();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (WATCHED_SETTINGS.some(key => e.affectsConfiguration(key))) {
				this.scheduleRender();
			}
		}));
		this._register(this.keys.onDidChange(provider => {
			if (provider === 'elevenlabs' && this.voices !== 'loading') {
				// キーが変わったら声の一覧も読み直す
				this.voices = undefined;
			}
			this.scheduleRender();
		}));
		// 通知の音声報告の声を替えたら、「同じ声」の名前を描き直す
		this._register(this.notificationsSettings.onDidChange(() => this.scheduleRender()));
		this._register(this.wakeService.onDidChange(() => this.scheduleRender()));
		this.render();
		void this.keys.whenLoaded().then(() => this.scheduleRender());
	}

	private get enabled(): boolean {
		return this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_ENABLED_SETTING) === true;
	}

	/** 同じ回の中の変更（会社を変えてモデルを空に戻す等）をまとめて 1 回で描き直す。 */
	private scheduleRender(): void {
		if (this.pendingRender.value) {
			return;
		}
		const handle = dom.getWindow(this.root).setTimeout(() => {
			this.pendingRender.clear();
			this.render();
		}, 0);
		this.pendingRender.value = toDisposable(() => dom.getWindow(this.root).clearTimeout(handle));
	}

	private render(): void {
		if (this._store.isDisposed) {
			return;
		}
		// 描き直しても、打ちかけ（貼り付けたまま保存していない）のキーとフォーカスは残す
		this.typedKeys.clear();
		let focused: ParadisVoiceAgentKeyProvider | undefined;
		const active = dom.getActiveElement();
		for (const [provider, input] of this.keyInputs) {
			if (input.value.length > 0) {
				this.typedKeys.set(provider, input.value);
			}
			if (input === active) {
				focused = provider;
			}
		}
		this.keyInputs.clear();
		this.body.clear();
		dom.clearNode(this.root);
		const enabled = this.enabled;
		this.root.classList.toggle('hidden', !enabled);
		if (!enabled) {
			return;
		}
		const listening = paradisVoiceAgentListening(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LISTENING_SETTING));
		const provider = paradisVoiceAgentLlmProvider(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING));
		this.renderListening(listening);
		this.renderLlm(listening, provider);
		this.renderVoice();
		// ウェイクワードは Mac だけ（音を voice-io から受け、モデルを /usr/bin/tar で取り出すため）
		if (this.voiceService.supported) {
			this.renderWake();
		}
		this.renderKeys(listening, provider);
		this.renderCost();
		this.renderShare();
		if (focused) {
			this.keyInputs.get(focused)?.focus();
		}
		this.typedKeys.clear();
	}

	private groupHead(text: string): void {
		dom.append(this.root, $('h4.psd-group-head')).textContent = text;
	}

	/** 行の器。`label` の span と説明を作り、右端の部品を置く要素を返す。 */
	private row(label: string, description: string | undefined, options?: { readonly dimmed?: boolean }): { readonly row: HTMLElement; readonly main: HTMLElement; readonly label: HTMLElement } {
		const row = dom.append(this.root, $('.psd-row'));
		row.classList.toggle('paradis-voice-agent-dimmed', options?.dimmed === true);
		const main = dom.append(row, $('.psd-row-main'));
		const labelElement = dom.append(main, $('.psd-row-label'));
		dom.append(labelElement, $('span')).textContent = label;
		if (description) {
			dom.append(main, $('.psd-row-desc')).textContent = description;
		}
		return { row, main, label: labelElement };
	}

	private write(key: string, value: unknown): void {
		this.configurationService.updateValue(key, value, ConfigurationTarget.USER).catch(() => this.scheduleRender());
	}

	private renderListening(listening: ParadisVoiceAgentListening): void {
		this.groupHead(STR_GROUP_LISTENING);
		const description = listening === 'live'
			? localize('paradis.voiceAgent.settings.liveDesc', "Gemini Live が聞き取り・考える・話すを 1 つで行います。試作では最初の音まで 1.2〜1.4 秒、文の間に途切れがあり、1 返事 約 $0.011 でした。")
			: localize('paradis.voiceAgent.settings.scribeDesc', "ElevenLabs の Scribe v3 Live で文字にし、下の文字の LLM が考え、ElevenLabs が読み上げます。試作では最初の音まで 1.0〜2.5 秒、途切れは無く、1 返事 約 $0.002〜0.004 でした。");
		const { row } = this.row(localize('paradis.voiceAgent.settings.listening', "聞き取りの作り"), description);
		const segmented = this.body.add(new ParadisSegmented<ParadisVoiceAgentListening>(row, {
			items: [
				{ value: 'live', label: 'Gemini Live' },
				{ value: 'scribe', label: localize('paradis.voiceAgent.settings.scribe', "Scribe ＋文字の LLM") },
			],
			value: listening,
			ariaLabel: localize('paradis.voiceAgent.settings.listening', "聞き取りの作り"),
		}));
		this.body.add(segmented.onDidChange(value => this.write(PARADIS_VOICE_AGENT_LISTENING_SETTING, value)));
	}

	private renderLlm(listening: ParadisVoiceAgentListening, provider: ParadisVoiceAgentLlmProvider): void {
		this.groupHead(STR_GROUP_LLM);
		const dimmed = listening === 'live';
		const model = paradisVoiceAgentModel(provider, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING));
		const effort = paradisVoiceAgentEffort(model, this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING));

		const providerRow = this.row(localize('paradis.voiceAgent.settings.provider', "会社"), dimmed ? STR_NOT_USED_IN_LIVE : localize('paradis.voiceAgent.settings.providerDesc', "考える役の LLM の会社です。キーはこの下の「API キー」に入れます。"), { dimmed });
		const providerSelect = this.body.add(new ParadisSelect(providerRow.row, this.contextViewService, this.configurationService,
			PARADIS_VOICE_AGENT_LLM_PROVIDERS.map(value => ({ value, label: PROVIDER_LABELS[value] })), provider,
			{ ariaLabel: localize('paradis.voiceAgent.settings.provider', "会社"), className: 'psd-select' }));
		providerSelect.enabled = !dimmed;
		// 会社を変えたら、前の会社のモデルとエフォートは捨てる（既定に戻す）
		this.body.add(providerSelect.onDidChange(value => {
			this.write(PARADIS_VOICE_AGENT_LLM_PROVIDER_SETTING, value);
			this.write(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING, undefined);
			this.write(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING, undefined);
		}));

		const modelRow = this.row(localize('paradis.voiceAgent.settings.model', "モデル"), dimmed ? undefined : localize('paradis.voiceAgent.settings.modelDesc', "先頭が既定です。速く安いモデルほど、声の返事が早く返ります。"), { dimmed });
		const modelSelect = this.body.add(new ParadisSelect(modelRow.row, this.contextViewService, this.configurationService,
			PARADIS_VOICE_AGENT_MODELS[provider].map(candidate => ({ value: candidate.id, label: candidate.id })), model.id,
			{ ariaLabel: localize('paradis.voiceAgent.settings.model', "モデル"), className: 'psd-select' }));
		modelSelect.enabled = !dimmed;
		this.body.add(modelSelect.onDidChange(value => {
			this.write(PARADIS_VOICE_AGENT_LLM_MODEL_SETTING, value);
			this.write(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING, undefined);
		}));

		const effortRow = this.row(localize('paradis.voiceAgent.settings.effort', "エフォート（考える深さ）"), dimmed ? undefined : localize('paradis.voiceAgent.settings.effortDesc', "深いほど返事が遅く、高くなります。選べる段はモデルごとに違います。"), { dimmed });
		const effortSelect = this.body.add(new ParadisSelect(effortRow.row, this.contextViewService, this.configurationService,
			model.efforts.map(value => ({ value, label: value })), effort,
			{ ariaLabel: localize('paradis.voiceAgent.settings.effort', "エフォート（考える深さ）"), className: 'psd-select' }));
		effortSelect.enabled = !dimmed;
		this.body.add(effortSelect.onDidChange(value => this.write(PARADIS_VOICE_AGENT_LLM_EFFORT_SETTING, value)));
	}

	private renderVoice(): void {
		this.groupHead(STR_GROUP_VOICE);
		const rate = paradisVoiceAgentPlaybackRate(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING));
		this.renderVoiceChoice();
		const { row } = this.row(localize('paradis.voiceAgent.settings.rate', "話す速さ"), localize('paradis.voiceAgent.settings.rateDescOnly', "再生の側で速さを変えます（声の高さは変わりません）。"));
		const select = this.body.add(new ParadisSelect(row, this.contextViewService, this.configurationService,
			PARADIS_VOICE_AGENT_PLAYBACK_RATES.map(value => ({ value: String(value), label: value === 1 ? localize('paradis.voiceAgent.settings.rateNormal', "1.0 倍（標準）") : localize('paradis.voiceAgent.settings.rateValue', "{0} 倍", value.toFixed(1)) })),
			String(rate), { ariaLabel: localize('paradis.voiceAgent.settings.rate', "話す速さ"), className: 'psd-select' }));
		this.body.add(select.onDidChange(value => this.write(PARADIS_VOICE_AGENT_PLAYBACK_RATE_SETTING, Number(value))));

		const pushToTalk = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING) === true;
		const talkRow = this.row(localize('paradis.voiceAgent.settings.pushToTalk', "押している間だけ聞く"), localize('paradis.voiceAgent.settings.pushToTalkDesc', "「声」の窓の「押して話す」ボタンか、スペースキーを押している間だけ聞きます。オフなら、マイクのボタンを押してから止めるまで聞き続けます。次に声の会話を始めたときから効きます。"));
		const talkSwitch = this.body.add(new ParadisSwitch(talkRow.row, { checked: pushToTalk, ariaLabel: localize('paradis.voiceAgent.settings.pushToTalk', "押している間だけ聞く") }));
		this.body.add(talkSwitch.onDidChange(checked => this.write(PARADIS_VOICE_AGENT_PUSH_TO_TALK_SETTING, checked)));
	}

	/** 声の行。既定は通知の音声報告の声に従い、ElevenLabs の一覧から別の声も選べる。声で「声を〇〇に変えて」と頼んで変わるのもこの行。 */
	private renderVoiceChoice(): void {
		if (this.voices === undefined) {
			this.voices = 'loading';
			void this.voiceService.listVoices().then(voices => {
				this.voices = voices ?? null;
				this.scheduleRender();
			});
		}
		const list = Array.isArray(this.voices) ? this.voices as readonly IParadisElevenLabsVoice[] : [];
		const chosen = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_VOICE_SETTING);
		const current = typeof chosen === 'string' ? chosen.trim() : '';
		const notificationId = this.notificationsSettings.getAivisSettings().elevenLabsVoiceId.trim();
		const notificationName = list.find(voice => voice.voiceId === notificationId)?.name;
		const followLabel = !notificationId
			? localize('paradis.voiceAgent.settings.voiceFollowUnset', "通知の音声報告と同じ声（まだ選ばれていません）")
			: notificationName
				? localize('paradis.voiceAgent.settings.voiceFollowNamed', "通知の音声報告と同じ声（{0}）", notificationName)
				: localize('paradis.voiceAgent.settings.voiceFollow', "通知の音声報告と同じ声");
		const options = [{ value: '', label: followLabel }, ...list.map(voice => ({ value: voice.voiceId, label: voice.description ? `${voice.name}（${voice.description}）` : voice.name }))];
		if (current && !list.some(voice => voice.voiceId === current)) {
			options.push({ value: current, label: localize('paradis.voiceAgent.settings.voiceSaved', "選んだ声（{0}）", current) });
		}
		const description = this.voices === 'loading'
			? localize('paradis.voiceAgent.settings.voiceLoading', "読み上げに使う ElevenLabs の声です。声の一覧を読み込み中…")
			: this.voices === null
				? localize('paradis.voiceAgent.settings.voiceNoList', "読み上げに使う ElevenLabs の声です。ElevenLabs の API キーを入れると、ほかの声の一覧が出ます。")
				: localize('paradis.voiceAgent.settings.voiceDesc', "読み上げに使う ElevenLabs の声です（モデルは Eleven v4 Turbo）。既定は通知の音声報告の声に従います。");
		const { row } = this.row(localize('paradis.voiceAgent.settings.voice', "声"), description);
		const select = this.body.add(new ParadisSelect(row, this.contextViewService, this.configurationService, options, current,
			{ ariaLabel: localize('paradis.voiceAgent.settings.voice', "声"), className: 'psd-select' }));
		this.body.add(select.onDidChange(value => this.write(PARADIS_VOICE_AGENT_VOICE_SETTING, value || undefined)));
	}

	/** ウェイクワードと声の登録。オンにするとき、モデルが無ければ大きさを知らせてから落とす。 */
	private renderWake(): void {
		this.groupHead(localize('paradis.voiceAgent.settings.groupWake', "ウェイクワード"));
		const enabled = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_WAKE_SETTING) === true;
		const models = this.wakeService.models;
		const { row, main } = this.row(localize('paradis.voiceAgent.settings.wake', "ウェイクワードで起きる"), localize('paradis.voiceAgent.settings.wakeDesc', "「声」の窓でマイクを入れている間、ウェイクワードを聞いてから聞き取りを始めます。待ち受けの間の音は手元（この Mac の中）で聞き、外へは送りません。20 秒だれも話さなければ待ち受けに戻ります。待ち受けの CPU は、静かなときは 1 コアの 0.2%、話し声が続くときは 4.1% でした（Apple M5 Max での実測。マイクの処理の分は含みません。電池は測っていません）。"));
		const wakeSwitch = this.body.add(new ParadisSwitch(row, { checked: enabled, disabled: models.kind === 'downloading', ariaLabel: localize('paradis.voiceAgent.settings.wake', "ウェイクワードで起きる") }));
		this.body.add(wakeSwitch.onDidChange(checked => void this.setWake(checked)));
		const status = models.kind === 'downloading'
			? localize('paradis.voiceAgent.settings.wakeDownloading', "モデルを落としています（{0} / {1} MB）", paradisVoiceAgentMegabytes(models.receivedBytes), paradisVoiceAgentMegabytes(models.totalBytes))
			: models.kind === 'failed'
				? models.reason === 'checksum'
					? localize('paradis.voiceAgent.settings.wakeChecksum', "落としたモデルの中身が、決めてある値と合いませんでした。使わずに消しました。")
					: localize('paradis.voiceAgent.settings.wakeFailed', "モデルを落とせませんでした。ネットワークを確かめて、もう一度オンにしてください。")
				: enabled && models.kind === 'missing'
					? localize('paradis.voiceAgent.settings.wakeMissing', "モデルがありません。一度オフにしてからオンにすると落とします。")
					: undefined;
		if (status) {
			const line = dom.append(main, $('.psd-row-warning'));
			line.classList.toggle('paradis-voice-agent-danger', models.kind === 'failed');
			dom.append(line, $('span')).textContent = status;
		}

		const phrase = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING);
		const phraseRow = this.row(localize('paradis.voiceAgent.settings.wakePhrase', "ウェイクワード"), localize('paradis.voiceAgent.settings.wakePhraseDesc', "合成音声で試したところ、「ねえパラ」は 12 回中 10 回反応し、似た言葉 55 回では一度も反応しませんでした（「ヘイ、パラ」は「へえパラソル」に反応することがあります）。"), { dimmed: !enabled });
		const phraseSelect = this.body.add(new ParadisSelect(phraseRow.row, this.contextViewService, this.configurationService,
			PARADIS_VOICE_AGENT_WAKE_PHRASES.map(value => ({ value, label: PARADIS_VOICE_AGENT_WAKE_WORDS[value].label })),
			PARADIS_VOICE_AGENT_WAKE_PHRASES.includes(phrase as ParadisVoiceAgentWakePhrase) ? phrase as string : PARADIS_VOICE_AGENT_WAKE_PHRASE_DEFAULT,
			{ ariaLabel: localize('paradis.voiceAgent.settings.wakePhrase', "ウェイクワード"), className: 'psd-select' }));
		phraseSelect.enabled = enabled;
		this.body.add(phraseSelect.onDidChange(value => this.write(PARADIS_VOICE_AGENT_WAKE_PHRASE_SETTING, value)));

		const enrolled = this.wakeService.enrolled;
		const voiceRow = this.row(localize('paradis.voiceAgent.settings.voiceprint', "登録した声"), enrolled
			? localize('paradis.voiceAgent.settings.voiceprintOn', "登録してあります。この声のときだけウェイクワードで起き、操作の確かめの「はい」もこの声か確かめます。声そのものは残さず、声の特徴の数値だけをキーチェーンに置いています。")
			: localize('paradis.voiceAgent.settings.voiceprintOff', "登録していません。「声」の窓でマイクを入れ、「声を登録」から 6 秒ほど話すと登録できます（ウェイクワードがオンのとき）。"), { dimmed: !enabled && !enrolled });
		if (enrolled) {
			const forget = this.body.add(new ParadisButton(voiceRow.row, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.settings.voiceprintForget', "消す") }));
			this.body.add(forget.onDidClick(() => void this.wakeService.forgetVoiceprint()));
		} else {
			const open = this.body.add(new ParadisButton(voiceRow.row, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.settings.voiceprintOpen', "「声」の窓を開く") }));
			open.enabled = enabled;
			this.body.add(open.onDidClick(() => void this.commandService.executeCommand(OPEN_VOICE_WINDOW_COMMAND)));
		}
		if (models.kind === 'ready' && !enabled) {
			const removeRow = this.row(localize('paradis.voiceAgent.settings.wakeRemove', "落としたモデル"), localize('paradis.voiceAgent.settings.wakeRemoveDesc', "ウェイクワードを使わないなら、消して約 {0} MB を空けられます。", paradisVoiceAgentMegabytes(PARADIS_VOICE_AGENT_WAKE_MODELS_BYTES)));
			const remove = this.body.add(new ParadisButton(removeRow.row, { kind: 'secondary', small: true, label: localize('paradis.voiceAgent.settings.wakeRemoveButton', "消す") }));
			this.body.add(remove.onDidClick(() => void this.wakeService.removeModels()));
		}
	}

	/** ウェイクワードを入れる・切る。モデルが無ければ、落とす量を知らせて確かめてから落とす。 */
	private async setWake(enabled: boolean): Promise<void> {
		if (!enabled) {
			this.write(PARADIS_VOICE_AGENT_WAKE_SETTING, false);
			return;
		}
		const models = await this.wakeService.refresh();
		if (models.kind !== 'ready') {
			const { confirmed } = await this.paradisDialogService.confirm({
				message: localize('paradis.voiceAgent.settings.wakeDownloadMessage', "ウェイクワードのモデルを落としますか？"),
				detail: this.wakeService.downloadBytes > PARADIS_VOICE_AGENT_WAKE_MODELS_BYTES
					? localize('paradis.voiceAgent.settings.wakeDownloadDetail', "約 {0} MB を落とし、使う約 {1} MB だけを残します（日本語の書き起こしのモデルは、まとめた形でしか公開されていないため）。落としたファイルは、決めてある sha256 と合うときだけ使います。", paradisVoiceAgentMegabytes(this.wakeService.downloadBytes), paradisVoiceAgentMegabytes(PARADIS_VOICE_AGENT_WAKE_MODELS_BYTES))
					: localize('paradis.voiceAgent.settings.wakeDownloadDetailFiles', "約 {0} MB を落とします（日本語の書き起こしのモデルは Para Code の配布の置き場から、声の比較と声の区間のモデルは sherpa-onnx の公開の場所から）。落としたファイルは、決めてある sha256 と合うときだけ使います。", paradisVoiceAgentMegabytes(this.wakeService.downloadBytes)),
				primaryButton: localize('paradis.voiceAgent.settings.wakeDownloadButton', "落とす"),
			});
			if (!confirmed || this._store.isDisposed) {
				this.scheduleRender();
				return;
			}
			this.write(PARADIS_VOICE_AGENT_WAKE_SETTING, true);
			await this.wakeService.download();
			return;
		}
		this.write(PARADIS_VOICE_AGENT_WAKE_SETTING, true);
	}

	private renderKeys(listening: ParadisVoiceAgentListening, provider: ParadisVoiceAgentLlmProvider): void {
		this.groupHead(STR_GROUP_KEYS);
		const required = paradisVoiceAgentRequiredKeys(listening, provider);
		for (const keyProvider of PARADIS_VOICE_AGENT_KEY_PROVIDERS) {
			this.renderKeyRow(keyProvider, required.includes(keyProvider));
		}
	}

	private renderKeyRow(provider: ParadisVoiceAgentKeyProvider, required: boolean): void {
		const has = this.keys.hasKey(provider);
		const verdict = this.keys.getVerdict(provider);
		const checking = this.checks.has(provider);
		const { row, main, label } = this.row(KEY_LABELS[provider], KEY_USES[provider], { dimmed: !has && !required });
		row.classList.add('paradis-voice-agent-key-row');
		const chip = keyChip(has, verdict, checking);
		createParadisChip(label, chip.label, chip.tone);
		if (required) {
			createParadisChip(label, localize('paradis.voiceAgent.settings.required.chip', "今の作りで要る"), 'info');
		}
		const warning = keyWarning(has, required, verdict, this.saveErrors.get(provider));
		if (warning) {
			const line = dom.append(main, $('.psd-row-warning'));
			line.classList.toggle('paradis-voice-agent-danger', warning.danger);
			dom.append(line, $(ThemeIcon.asCSSSelector(warning.danger ? Codicon.error : Codicon.warning)));
			dom.append(line, $('span')).textContent = warning.text;
		}
		if (has && provider !== 'elevenlabs' && this.keys.isSessionOnly()) {
			// キーチェーンが使えない起動（開発版の --use-inmemory-secretstorage など）では、メモリにだけ置いている
			const note = dom.append(main, $('.psd-row-desc.paradis-voice-agent-session-only'));
			note.textContent = localize('paradis.voiceAgent.settings.sessionOnly', "この起動の間だけ覚えます（キーチェーンが使えないため）。");
		}

		const controls = dom.append(row, $('.paradis-voice-agent-key-controls'));
		if (has) {
			const masked = dom.append(controls, $('.paradis-field.paradis-field-small.paradis-voice-agent-masked'));
			dom.append(masked, $(ThemeIcon.asCSSSelector(Codicon.lock))).setAttribute('aria-hidden', 'true');
			const text = dom.append(masked, $('span.paradis-voice-agent-masked-text'));
			text.textContent = STR_MASKED;
			text.setAttribute('aria-label', localize('paradis.voiceAgent.settings.maskedAria', "{0}（伏せています）", KEY_LABELS[provider]));
			const check = this.body.add(new ParadisButton(controls, { kind: 'secondary', small: true, label: STR_CHECK, disabled: checking }));
			this.body.add(check.onDidClick(() => void this.check(provider)));
			const remove = this.body.add(new ParadisButton(controls, { kind: 'danger', small: true, label: STR_DELETE }));
			this.body.add(remove.onDidClick(() => void this.remove(provider)));
		} else {
			const field = this.body.add(new ParadisInputField(controls, { ariaLabel: KEY_LABELS[provider], placeholder: STR_PASTE, icon: Codicon.key, small: true }));
			field.inputElement.type = 'password';
			field.inputElement.autocomplete = 'off';
			this.keyInputs.set(provider, field.inputElement);
			const typed = this.typedKeys.get(provider);
			if (typed !== undefined) {
				field.value = typed;
			}
			const save = this.body.add(new ParadisButton(controls, { kind: 'primary', small: true, label: STR_SAVE }));
			const commit = () => {
				const value = field.value;
				field.value = '';
				void this.save(provider, value);
			};
			this.body.add(save.onDidClick(commit));
			this.body.add(dom.addDisposableListener(field.inputElement, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					commit();
				}
			}));
		}
	}

	private async save(provider: ParadisVoiceAgentKeyProvider, value: string): Promise<void> {
		const error = await this.keys.setKey(provider, value);
		if (error) {
			this.saveErrors.set(provider, error);
		} else {
			this.saveErrors.delete(provider);
		}
		this.scheduleRender();
		if (!error) {
			// 入れた直後に 1 回確かめる（打ち間違いにすぐ気づけるように）
			await this.check(provider);
		}
	}

	private async remove(provider: ParadisVoiceAgentKeyProvider): Promise<void> {
		const detail = provider === 'elevenlabs'
			? localize('paradis.voiceAgent.settings.deleteElevenLabsDetail', "通知の読み上げと同じキーなので、通知の読み上げも ElevenLabs を使えなくなります。消したキーは元に戻せません。")
			: localize('paradis.voiceAgent.settings.deleteDetail', "キーチェーンから消します。消したキーは元に戻せません。");
		const { confirmed } = await this.paradisDialogService.confirm({
			message: localize('paradis.voiceAgent.settings.deleteMessage', "{0}を消しますか？", KEY_LABELS[provider]),
			detail,
			primaryButton: STR_DELETE,
			destructive: true,
		});
		if (!confirmed || this._store.isDisposed) {
			return;
		}
		this.checks.get(provider)?.dispose(true);
		this.checks.delete(provider);
		this.saveErrors.delete(provider);
		await this.keys.deleteKey(provider);
		this.scheduleRender();
	}

	private async check(provider: ParadisVoiceAgentKeyProvider): Promise<void> {
		if (this.checks.has(provider) || this._store.isDisposed) {
			return;
		}
		const source = new CancellationTokenSource();
		this.checks.set(provider, source);
		this.scheduleRender();
		try {
			await this.keys.checkKey(provider, source.token);
		} finally {
			if (this.checks.get(provider) === source) {
				this.checks.delete(provider);
			}
			source.dispose();
			this.scheduleRender();
		}
	}

	private renderCost(): void {
		this.groupHead(STR_GROUP_COST);
		const budget = paradisVoiceAgentMonthlyBudget(this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING));
		const { row } = this.row(localize('paradis.voiceAgent.settings.budget', "1 か月の上限（米ドル）"), localize('paradis.voiceAgent.settings.budgetDesc', "超えたら聞き取りを止めます。0 にすると上限を設けません。"));
		const field = this.body.add(new ParadisInputField(row, { ariaLabel: localize('paradis.voiceAgent.settings.budget', "1 か月の上限（米ドル）"), value: String(budget), small: true }));
		field.element.classList.add('paradis-voice-agent-budget');
		field.inputElement.inputMode = 'numeric';
		this.body.add(dom.addDisposableListener(field.inputElement, dom.EventType.CHANGE, () => {
			const parsed = Number(field.value.trim());
			if (field.value.trim() === '' || !Number.isFinite(parsed)) {
				field.value = String(budget);
				return;
			}
			this.write(PARADIS_VOICE_AGENT_MONTHLY_BUDGET_SETTING, paradisVoiceAgentMonthlyBudget(parsed));
		}));
	}

	private renderShare(): void {
		this.groupHead(STR_GROUP_SHARE);
		const share = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING) === true;
		const shareRow = this.row(localize('paradis.voiceAgent.settings.share', "画面の文字を外部へ送る"), localize('paradis.voiceAgent.settings.shareDesc', "ターミナルを読んだ結果（エージェントの画面の文字）を、選んだ LLM の会社へ送ります。オフの間は、状態（作業中・許可待ちなど）とペインの名前だけを送ります。"));
		const shareSwitch = this.body.add(new ParadisSwitch(shareRow.row, { checked: share, ariaLabel: localize('paradis.voiceAgent.settings.share', "画面の文字を外部へ送る") }));
		this.body.add(shareSwitch.onDidChange(checked => this.write(PARADIS_VOICE_AGENT_SHARE_SCREEN_SETTING, checked)));

		const mask = this.configurationService.getValue<unknown>(PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING) !== false;
		const maskRow = this.row(localize('paradis.voiceAgent.settings.mask', "パス・トークンらしい文字を伏せる"), localize('paradis.voiceAgent.settings.maskDesc', "画面の文字を送るとき、ファイルのパスやトークンらしい文字を伏せてから送ります。"), { dimmed: !share });
		const maskSwitch = this.body.add(new ParadisSwitch(maskRow.row, { checked: mask, disabled: !share, ariaLabel: localize('paradis.voiceAgent.settings.mask', "パス・トークンらしい文字を伏せる") }));
		this.body.add(maskSwitch.onDidChange(checked => this.write(PARADIS_VOICE_AGENT_MASK_SECRETS_SETTING, checked)));
	}
}
