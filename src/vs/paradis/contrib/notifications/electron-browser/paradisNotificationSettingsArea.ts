/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 統合のモーダルの「通知」の領域（以前の通知設定ダイアログ）。器（上段の切り替え・左のナビ・見出しの行）は
// paradisHub が持ち、ここは見出しの行の検索ボックスと自動保存フラッシュ、左ナビの項目、
// 右コンテンツ（おやすみモード / デスクトップ通知 / 通知サウンド / 音声報告 /
// ユーザー辞書 / 使用量）。検索は全セクションの setting-row / 着信音カード / 辞書カード /
// 使用量カード / プリセットタイルを横断フィルタする（FILTERABLE_SELECTOR）。
// 「音声報告 / ユーザー辞書 / 使用量」の各セクションは別ファイルのクラスに委譲する。
// 辞書と使用量は読み上げエンジン（Aivis / ElevenLabs）ごとに別のクラスが描き、選んでいない方は空になる。

import './media/paradisNotificationSettings.css';
import * as dom from '../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { hasKey } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { CUSTOM_RINGTONE_ID, DEFAULT_RINGTONE_ID, IParadisCustomRingtoneInfo, IParadisRingtoneData, ParadisCustomRingtoneSource, PARADIS_AIVIS_DEFAULT_FORMAT, PARADIS_AIVIS_DEFAULT_FORMAT_PERMISSION, PARADIS_NOTIFICATIONS_CHANNEL, PARADIS_RINGTONES, getRingtoneById } from '../common/paradisNotifications.js';
import { PARADIS_ELEVENLABS_DEFAULT_MODEL_ID, PARADIS_ELEVENLABS_SPEED_DEFAULT } from '../common/paradisElevenLabs.js';
import { IParadisDoNotDisturbRefreshState, paradisCreateDoNotDisturbRefreshController, ParadisDoNotDisturbRefreshController } from '../common/paradisDoNotDisturb.js';
import { clearAivisApiCaches } from './paradisAivisApiCache.js';
import { clearElevenLabsApiCaches } from './paradisElevenLabsApiCache.js';
import { ParadisElevenLabsDictionarySection } from './paradisElevenLabsDictionarySection.js';
import { ParadisElevenLabsUsageSection } from './paradisElevenLabsUsageSection.js';
import { ParadisVoiceCacheSection } from './paradisVoiceCacheSection.js';
import { ParadisAivisDictionarySection } from './paradisAivisDictionarySection.js';
import { ParadisAgentDictionarySection } from './paradisAgentDictionarySection.js';
import { ParadisAivisUsageSection } from './paradisAivisUsageSection.js';
import { ParadisAivisVoiceSection } from './paradisAivisVoiceSection.js';
import { ParadisVoiceGainSection } from './paradisVoiceGainSection.js';
import { ParadisDoNotDisturbSection } from './paradisDoNotDisturbSection.js';
import { IParadisNotificationsSettingsService } from '../browser/paradisNotificationsSettings.js';
import { ParadisNotificationSoundPlayer } from './paradisNotificationSoundPlayer.js';
import { openParadisYouTubeImportDialog } from './paradisYouTubeImportDialog.js';
import { openParadisMyinstantsImportDialog } from './paradisMyinstantsImportDialog.js';
import { PARADIS_NOTIFICATION_INCLUDE_MESSAGE_SETTING } from '../../notificationInbox/common/paradisNotificationInbox.js';
import { ParadisCheck } from '../../../browser/paradisCheck.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { paradisNotifButton, paradisNotifButtonWithHover } from './paradisNotificationKitParts.js';
import { ParadisSectionFocusCarrier, paradisSetFocusKey } from './paradisNotificationSettingsDomUtils.js';
import { IParadisHubAreaContainers, IParadisHubAreaView, IParadisHubHost } from '../../paradisHub/electron-browser/paradisHub.js';
import { IParadisHubNavItem, paradisHubNavCaption, paradisHubNavItem, ParadisHubScrollSpy } from '../../paradisHub/electron-browser/paradisHubNav.js';

const $ = dom.$;

// allow-any-unicode-next-line
const STR_SEARCH_PLACEHOLDER = localize('paradis.notif.searchPlaceholder', "設定を検索");
// allow-any-unicode-next-line
const STR_SAVED = localize('paradis.notif.saved', "✓ 自動保存");

// --- フッター ---
// allow-any-unicode-next-line
const STR_RESET_DEFAULTS = localize('paradis.notif.resetDefaults', "すべて既定へ戻す");

// --- 左ナビ ---
// allow-any-unicode-next-line
const STR_NAV_CAPTION_GENERAL = localize('paradis.notif.navCaptionGeneral', "一般");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_SOUND = localize('paradis.notif.navCaptionSound', "サウンド");
// allow-any-unicode-next-line
const STR_NAV_CAPTION_AIVIS = localize('paradis.notif.navCaptionVoice', "音声");
// allow-any-unicode-next-line
const STR_NAV_DND = localize('paradis.notif.navDnd', "おやすみモード");
// allow-any-unicode-next-line
const STR_NAV_DESKTOP = localize('paradis.notif.navDesktop', "デスクトップ通知");
// allow-any-unicode-next-line
const STR_NAV_SOUND = localize('paradis.notif.navSound', "通知サウンド");
// allow-any-unicode-next-line
const STR_NAV_AIVIS = localize('paradis.notif.navAivis', "音声報告");
// allow-any-unicode-next-line
const STR_NAV_DICT = localize('paradis.notif.navDict', "ユーザー辞書");
// allow-any-unicode-next-line
const STR_NAV_GAIN = localize('paradis.notif.navGain', "音量の補正");
// allow-any-unicode-next-line
const STR_NAV_USAGE = localize('paradis.notif.navUsage', "使用量 (日別)");
// エンジン名は製品名なので訳さない。
const STR_ENGINE_AIVIS = 'Aivis';
const STR_ENGINE_ELEVENLABS = 'ElevenLabs';
// allow-any-unicode-next-line
const STR_ON = localize('paradis.notif.navOn', "オン");
// allow-any-unicode-next-line
const STR_OFF = localize('paradis.notif.navOff', "オフ");

// --- デスクトップ通知セクション ---
// allow-any-unicode-next-line
const STR_DESKTOP_TITLE = localize('paradis.notif.desktopTitle', "デスクトップ通知");
// allow-any-unicode-next-line
const STR_OS_TOGGLE_LABEL = localize('paradis.notif.osToggleLabel', "デスクトップ通知");
// allow-any-unicode-next-line
const STR_OS_TOGGLE_HINT = localize('paradis.notif.osToggleHint', "エージェントの対応待ち・作業完了を OS の通知センターに表示します（通知のクリックで該当スペースへ切り替え）");
// allow-any-unicode-next-line
const STR_OS_EVENTS_LABEL = localize('paradis.notif.osEventsLabel', "通知するイベント");
// allow-any-unicode-next-line
const STR_OS_EVENT_PERMISSION = localize('paradis.notif.osEventPermission', "対応待ち");
// allow-any-unicode-next-line
const STR_OS_EVENT_REVIEW = localize('paradis.notif.osEventReview', "作業完了");
// allow-any-unicode-next-line
const STR_OS_MESSAGE_LABEL = localize('paradis.notif.osMessageLabel', "エージェントの最後の発言を載せる");
// allow-any-unicode-next-line
const STR_OS_MESSAGE_HINT = localize('paradis.notif.osMessageHint', "オンの間は、エージェントの発言の冒頭（許可待ちではツール名とコマンドの要約）が 80 字ほど通知に出ます。トークンなど秘密らしい値は伏せますが、すべては見分けられません。ロック画面や画面共有中に見えるのを避けたい場合はオフにします");
// allow-any-unicode-next-line
const STR_FOCUSED_TOGGLE_LABEL = localize('paradis.notif.focusedToggleLabel', "Para Code を見ている間も通知する");
// allow-any-unicode-next-line
const STR_FOCUSED_TOGGLE_HINT = localize('paradis.notif.focusedToggleHint', "オフの場合、いま開いているスペースのイベントはウィンドウのフォーカス中は通知されません（音・読み上げ含む）");

// --- 通知サウンドセクション ---
// allow-any-unicode-next-line
const STR_SECTION_TITLE = localize('paradis.notif.sectionTitle', "通知サウンド");
// allow-any-unicode-next-line
const STR_SECTION_DESC = localize('paradis.notif.sectionDesc', "タスク完了時のサウンドと着信音");
// allow-any-unicode-next-line
const STR_TOGGLE_LABEL = localize('paradis.notif.toggleLabel', "通知サウンドを再生");
// allow-any-unicode-next-line
const STR_TOGGLE_HINT = localize('paradis.notif.toggleHint', "タスク完了時にサウンドを再生します");
// allow-any-unicode-next-line
const STR_VOLUME_LABEL = localize('paradis.notif.volumeLabel', "音量");
// allow-any-unicode-next-line
const STR_RINGTONE_TITLE = localize('paradis.notif.ringtoneTitle', "着信音を選択");
// allow-any-unicode-next-line
const STR_RINGTONE_DESC = localize('paradis.notif.ringtoneDesc', "サウンドを選択するか、独自の音源を追加できます。カスタム音源は .mp3、.wav、.ogg に対応しています。");
// allow-any-unicode-next-line
const STR_ADD_CUSTOM = localize('paradis.notif.addCustom', "カスタム音源を追加");
// allow-any-unicode-next-line
const STR_REPLACE_CUSTOM = localize('paradis.notif.replaceCustom', "カスタム音源を差し替え");
// allow-any-unicode-next-line
const STR_FROM_YOUTUBE = localize('paradis.notif.fromYouTube', "YouTubeから取り込み");
// allow-any-unicode-next-line
const STR_FROM_MYINSTANTS = localize('paradis.notif.fromMyinstants', "Myinstants から取り込み");
// allow-any-unicode-next-line
const STR_IMPORT_TITLE = localize('paradis.notif.importDialogTitle', "通知音を選択");
// allow-any-unicode-next-line
const STR_PLAY_PREVIEW_ARIA = localize('paradis.notif.playPreviewAria', "試聴を再生");
// allow-any-unicode-next-line
const STR_STOP_PREVIEW_ARIA = localize('paradis.notif.stopPreviewAria', "試聴を停止");
// allow-any-unicode-next-line
const STR_CUSTOM_RINGTONE_NAV_NAME = localize('paradis.notif.customRingtoneNavName', "カスタム");
// allow-any-unicode-next-line
const STR_CUSTOM_FROM_FILE = localize('paradis.notif.customFromFile', "ファイルから追加");
// allow-any-unicode-next-line
const STR_CUSTOM_FROM_YOUTUBE = localize('paradis.notif.customFromYouTube', "YouTube から取り込み");
// allow-any-unicode-next-line
const STR_CUSTOM_FROM_MYINSTANTS = localize('paradis.notif.customFromMyinstants', "Myinstants から取り込み");
// allow-any-unicode-next-line
const STR_DND_VEIL = localize('paradis.notif.dndVeil', "おやすみモード中 — 通知はすべて止まっています");
// allow-any-unicode-next-line
const STR_SEARCH_NO_RESULTS = localize('paradis.notif.searchNoResults', "一致する設定はありません。");

// おやすみモード中に封印（半透明オーバーレイ）されるセクション。
const DND_SEAL_SECTION_IDS = ['pns-sec-desktop', 'pns-sec-sound', 'pns-sec-aivis'] as const;

/** 検索フィルタで行単位の表示切替を行う要素。ヒット0のセクションは丸ごと非表示になる。 */
const FILTERABLE_SELECTOR = '.setting-row, .pns-ringtone-card, .pns-dict-card, .pns-stat-card, .pns-preset-tile';

/** 「設定 (Para Code)」から移した行（Q537 の 35 A）。settings.json の設定をそのまま読み書きする。 */
interface IParadisMovedSettingRow {
	readonly key: string;
	readonly label: string;
	readonly description: string;
}

// allow-any-unicode-next-line
const STR_MOVED_BADGE = localize('paradis.notif.movedBadge', "設定 (Para Code) から移動");
// allow-any-unicode-next-line
const STR_INBOX_GROUP = localize('paradis.notif.inboxGroup', "受信箱とバッジ");

const INBOX_ROWS: readonly IParadisMovedSettingRow[] = [
	{
		key: 'paradis.notifications.inbox.titleBar.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.notif.inboxTitleBar', "タイトルバーに通知の受信箱（ベル）を表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.notif.inboxTitleBarDesc', "全スペースの完了・許可待ち・質問をまとめて見られます。数字はあなたの番（答えを待っている質問・許可）の数で、未読の通知は点で知らせます。"),
	},
	{
		key: 'paradis.notifications.dockBadge.enabled',
		// allow-any-unicode-next-line
		label: localize('paradis.notif.dockBadge', "Dock のアイコンにあなたの番の数を表示"),
		// allow-any-unicode-next-line
		description: localize('paradis.notif.dockBadgeDesc', "Windows ではウィンドウごとに、そのウィンドウのペインの分をタスクバーに表示します。おやすみモードの間は表示しません。"),
	},
];

const VOICE_ROWS: readonly IParadisMovedSettingRow[] = [
	{
		key: 'paradis.voice.playRemoteLocally',
		// allow-any-unicode-next-line
		label: localize('paradis.notif.remoteVoiceLocal', "SSH の接続先の読み上げをこの PC で鳴らす"),
		// allow-any-unicode-next-line
		description: localize('paradis.notif.remoteVoiceLocalDesc', "接続先とこの PC の両方に aivis-mcp 2.4.0 以上が必要です。この PC の読み上げと同じ順番待ちに入り、ミュートも効きます。"),
	},
];

const MOVED_ROW_KEYS = [...INBOX_ROWS, ...VOICE_ROWS].map(row => row.key);

interface INavItemEntry {
	readonly item: HTMLElement;
	readonly chip: HTMLElement;
	readonly status?: HTMLElement;
	readonly navItem: IParadisHubNavItem;
}

const VOLUME_LEVELS: readonly { readonly value: number; readonly label: string }[] = [
	// allow-any-unicode-next-line
	{ value: 20, label: localize('paradis.notif.volume.quiet', "小さめ") },
	// allow-any-unicode-next-line
	{ value: 40, label: localize('paradis.notif.volume.low', "やや小さめ") },
	// allow-any-unicode-next-line
	{ value: 60, label: localize('paradis.notif.volume.medium', "標準") },
	// allow-any-unicode-next-line
	{ value: 80, label: localize('paradis.notif.volume.high', "やや大きめ") },
	// allow-any-unicode-next-line
	{ value: 100, label: localize('paradis.notif.volume.max', "最大") },
];

/**
 * 通知設定ダイアログ本体。1回のopenごとに生成し、閉じるとdisposeされる。
 */
export class ParadisNotificationSettingsArea extends Disposable implements IParadisHubAreaView {

	private readonly _contentEl: HTMLElement;
	private readonly _searchInput: HTMLInputElement;
	private readonly _savedFlashEl: HTMLElement;
	private readonly _renderDisposables = this._register(new DisposableStore());
	private readonly _player: ParadisNotificationSoundPlayer;

	private readonly _navItems = new Map<string, INavItemEntry>();
	private readonly _sectionEls: { readonly id: string; readonly el: HTMLElement }[] = [];
	private readonly _scrollSpy: ParadisHubScrollSpy;
	private _desktopSectionEl!: HTMLElement;
	private _soundSectionEl!: HTMLElement;
	private _aivisSectionEl!: HTMLElement;
	/** おやすみモードで封印する節の本文と覆い。本文は描き直しで作り直さないので、付けた inert が描き直しの後も残る。 */
	private readonly _sealedSections = new Map<string, { readonly body: HTMLElement; readonly veil: HTMLElement }>();
	private _aivisSection: ParadisAivisVoiceSection | undefined;
	/** 音声報告の節の末尾の、設定から移した行の入れ物。 */
	private _voiceMovedRowsEl!: HTMLElement;
	private _searchEmptyEl!: HTMLElement;
	/**
	 * 封印オーバーレイとナビのバッジを、おやすみモードの解除予定時刻に合わせて更新するコントローラ。
	 * 時限の満了は設定サービスのイベントを伴わない（getter が黙って正規化する）ため、
	 * ステータスバーやおやすみモードセクションと同じく、この surface も自前の
	 * deadline-aware refresh で追従する必要がある。
	 */
	private _dndRefreshController: ParadisDoNotDisturbRefreshController | undefined;

	private _savedFlashTimer: ReturnType<typeof setTimeout> | undefined;
	private _filterRenderToken = 0;
	/** 通知セクション再描画の最新性トークン（非同期の着信音リスト構築後の復元を最新だけ有効化）。 */
	private _notifRenderToken = 0;

	// --- 試聴（着信音プレビュー）の状態 ---
	private _playingRingtoneId: string | undefined;
	private _playingButton: HTMLButtonElement | undefined;
	private _playingCard: HTMLElement | undefined;
	/** 着信音カード → その進捗バー。試聴中に querySelector で探し直さないための控え。 */
	private readonly _ringtoneProgressFills = new WeakMap<HTMLElement, HTMLElement>();
	private _playingDurationSeconds = 5;
	private _playingStartedAt: number | undefined;
	private _playingAutoStopTimer: ReturnType<typeof setTimeout> | undefined;
	/** 矢印キーで選んだ着信音。選ぶと節が描き直されるので、描き直した一覧でこの行へフォーカスを戻す。 */
	private _pendingRingtoneFocusId: string | undefined;
	/** 進捗バーの更新タイマー。dom.disposableWindowInterval が後始末を持つ。 */
	private readonly _playingProgressTimer = this._register(new MutableDisposable());

	constructor(
		containers: IParadisHubAreaContainers,
		_host: IParadisHubHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IParadisNotificationsSettingsService private readonly settingsService: IParadisNotificationsSettingsService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();

		// ダイアログを閉じている間にAivisSpeech側（外部）で辞書・モデルが変更されている可能性が
		// あるため、開くたびにAivis関連APIのキャッシュ（paradisAivisApiCache.ts）を破棄する。
		clearAivisApiCaches();
		clearElevenLabsApiCaches();

		this._player = this._register(this.instantiationService.createInstance(ParadisNotificationSoundPlayer));

		// ---------- 見出しの行（検索ボックス + 自動保存フラッシュ） ----------
		const searchField = this._register(new ParadisInputField(containers.header, { ariaLabel: STR_SEARCH_PLACEHOLDER, placeholder: STR_SEARCH_PLACEHOLDER, icon: Codicon.search, small: true }));
		searchField.element.classList.add('pns-search');
		this._searchInput = searchField.inputElement;
		this._register(searchField.onDidChange(() => this._applySearchFilter()));

		this._savedFlashEl = dom.append(containers.header, $('.pns-saved-flash'));
		this._savedFlashEl.textContent = STR_SAVED;

		// ---------- 左ナビ + 右コンテンツ（下に「すべて既定へ戻す」） ----------
		containers.content.classList.add('paradis-notif-area');
		this._buildNav(containers.nav);
		this._contentEl = dom.append(containers.content, $('.pns-content'));
		const footer = dom.append(containers.content, $('.pns-footer'));
		const resetBtn = paradisNotifButton(footer, 'danger', { label: STR_RESET_DEFAULTS, className: 'pns-reset-defaults' });
		this._register(dom.addDisposableListener(resetBtn, 'click', () => this._resetAllToDefaults()));

		// 設定変更 → 自動保存フラッシュ。セクションクラスは同じイベントで自身を再描画するため、
		// 検索フィルタの再適用は全リスナーの処理が終わった後（setTimeout 0）に行う。
		this._register(this.settingsService.onDidChange(scope => {
			this._flashSaved();
			if (scope === 'notifications') {
				this._renderNotificationsSections();
			}
			if (scope === 'dnd') {
				this._dndRefreshController?.refresh();
			} else if (scope === 'notifications' || scope === 'aivis') {
				this._updateNavStatuses();
			}
			this._scheduleApplySearchFilter();
		}));
		// 設定から移した行は settings.json の設定なので、設定エディタなどで変わったときも描き直す
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (MOVED_ROW_KEYS.some(key => e.affectsConfiguration(key))) {
				this._renderNotificationsSections();
			}
		}));
		// 別ウィンドウ等からの外部変更（onDidChange が発火しない経路）でも封印・バッジを追従させる。
		this._register(this.settingsService.onDidChangeDoNotDisturb(() => this._dndRefreshController?.refresh()));

		this._render();
		// 本文のスクロールに合わせて左のナビの選択を切り替える（節は _render で作り終えている）
		this._scrollSpy = this._register(new ParadisHubScrollSpy({
			content: this._contentEl,
			nav: containers.nav,
			sections: this._sectionEls.map(section => ({ id: section.id, element: section.el })),
			navItem: id => this._navItems.get(id)?.item,
			onDidSelect: id => this._activateNavItem(id),
		}));
	}

	reveal(sectionId: string | undefined): void {
		const target = this._sectionEls.find(section => section.id === sectionId);
		if (target) {
			this._activateNavItem(target.id);
			this._scrollSpy.suppress(target.id);
			target.el.scrollIntoView({ block: 'start' });
		}
	}

	setVisible(visible: boolean): void {
		if (!visible) {
			// 見えないところで試聴が鳴り続けないように止める
			this._stopPreview();
			this._aivisSection?.stopSamplePlayback();
		}
	}

	layout(_width: number): void {
		// 幅は CSS に任せる
	}

	/** 検索欄に文字があれば Esc は「検索語のクリア」、空なら器を閉じる。 */
	handleEscape(): boolean {
		if (this._searchInput.value.length > 0) {
			this._searchInput.value = '';
			this._applySearchFilter();
			return true;
		}
		return false;
	}

	override dispose(): void {
		this._clearPlaybackTimers();
		if (this._savedFlashTimer !== undefined) {
			clearTimeout(this._savedFlashTimer);
			this._savedFlashTimer = undefined;
		}
		this._player.stop();
		super.dispose();
	}

	// ==========================================================================================
	// シェル構築（ナビ・セクション枠）
	// ==========================================================================================

	private _buildNav(nav: HTMLElement): void {
		this._addNavCaption(nav, STR_NAV_CAPTION_GENERAL);
		this._addNavItem(nav, STR_NAV_DND, 'pns-sec-dnd', { status: true });
		this._addNavItem(nav, STR_NAV_DESKTOP, 'pns-sec-desktop', { status: true });

		this._addNavCaption(nav, STR_NAV_CAPTION_SOUND);
		this._addNavItem(nav, STR_NAV_SOUND, 'pns-sec-sound', { status: true });

		this._addNavCaption(nav, STR_NAV_CAPTION_AIVIS);
		this._addNavItem(nav, STR_NAV_AIVIS, 'pns-sec-aivis', { status: true });
		this._addNavItem(nav, STR_NAV_GAIN, 'pns-sec-gain', {});
		this._addNavItem(nav, STR_NAV_DICT, 'pns-sec-dict', {});
		this._addNavItem(nav, STR_NAV_USAGE, 'pns-sec-usage', {});
	}

	private _addNavCaption(nav: HTMLElement, label: string): void {
		paradisHubNavCaption(nav, label);
	}

	private _addNavItem(nav: HTMLElement, label: string, targetId: string, opts: { status?: boolean }): void {
		const navItem = paradisHubNavItem(nav, label);
		const item = navItem.element;
		const status = opts.status ? $('span.pns-nav-status') : undefined;
		if (status) {
			item.insertBefore(status, navItem.chip);
			// 着信音の名前など、狭いナビの幅で切れる値は全文をホバーで出す
			this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), status, () => status.textContent ?? ''));
		}
		const chip = navItem.chip;
		this._navItems.set(targetId, { item, chip, status, navItem });
		// ナビはシェルの一部のため _renderDisposables（通知セクション再描画ごとに clear される）ではなく
		// ダイアログ自身の store へ登録する。
		this._register(dom.addDisposableListener(item, 'click', () => this._navigateTo(targetId)));
	}

	private _navigateTo(targetId: string): void {
		this._activateNavItem(targetId);
		// 押した節へ着くまでの途中の節で選択が揺れないよう、スクロールが止まるまで追従を止める
		this._scrollSpy.suppress(targetId);
		this._sectionEls.find(section => section.id === targetId)?.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	/** ナビ項目の active 表示だけを切り替える（初回オープン時の初期選択でも使う）。 */
	private _activateNavItem(targetId: string): void {
		for (const [id, entry] of this._navItems) {
			entry.navItem.setActive(id === targetId);
		}
	}

	private _createSection(id: string, keywords: string): HTMLElement {
		const section = dom.append(this._contentEl, $('section.pns-section'));
		section.id = id;
		section.setAttribute('data-name', keywords);
		this._sectionEls.push({ id, el: section });
		return section;
	}

	/**
	 * おやすみモードで封印する節。中身は返した本文の要素に置く。覆いは本文の外（節の直下）に置き、本文だけを inert にする
	 * （覆いの文言は読み上げられ、本文の欄には Tab でもポインタでも届かない）。
	 */
	private _createSealableSection(id: string, keywords: string): HTMLElement {
		const section = this._createSection(id, keywords);
		const body = dom.append(section, $('.pns-section-body'));
		const veil = dom.append(section, $('.pns-veil'));
		// 知らせ（live region）は最初の節の覆いだけにする。3 節すべてに付けると、おやすみモードに入るたびに同じ文言が 3 回読まれる。
		// 残りの覆いの文言は、仮想カーソルで節を読んだときに読めるよう、隠さずに置く。中身が変わったときに読まれるよう、空のうちから置いておく
		if (this._sealedSections.size === 0) {
			veil.setAttribute('role', 'status');
		}
		this._sealedSections.set(id, { body, veil });
		return body;
	}

	private _render(): void {
		const dndSection = this._createSection(
			'pns-sec-dnd',
			// allow-any-unicode-next-line
			'おやすみモード dnd do not disturb 解除 タイミング',
		);
		this._register(this.instantiationService.createInstance(ParadisDoNotDisturbSection, dndSection));

		this._desktopSectionEl = this._createSealableSection(
			'pns-sec-desktop',
			// allow-any-unicode-next-line
			'デスクトップ通知 os notification 通知するイベント 対応待ち 作業完了 フォーカス',
		);

		this._soundSectionEl = this._createSealableSection(
			'pns-sec-sound',
			// allow-any-unicode-next-line
			'通知サウンド 着信音 ringtone 音量 volume カスタム youtube',
		);

		this._aivisSectionEl = this._createSealableSection(
			'pns-sec-aivis',
			// allow-any-unicode-next-line
			'aivis elevenlabs 音声 読み上げ エンジン voice api key model uuid voice_id モデル 辞書 テスト再生 プリセット 声 調整 安定度 stability similarity',
		);
		this._aivisSection = this._register(this.instantiationService.createInstance(ParadisAivisVoiceSection, dom.append(this._aivisSectionEl, $('div'))));
		this._voiceMovedRowsEl = dom.append(this._aivisSectionEl, $('div'));

		const gainSection = this._createSection(
			'pns-sec-gain',
			// allow-any-unicode-next-line
			'音量の補正 gain 学習 lufs aivis-mcp 書き出し 読み込み export import やり直す',
		);
		this._register(this.instantiationService.createInstance(ParadisVoiceGainSection, dom.append(gainSection, $('div'))));

		const dictSection = this._createSection(
			'pns-sec-dict',
			// allow-any-unicode-next-line
			'ユーザー辞書 dictionary 単語 import export エージェント agent aivis-mcp',
		);
		this._register(this.instantiationService.createInstance(ParadisAgentDictionarySection, dom.append(dictSection, $('div'))));
		this._register(this.instantiationService.createInstance(ParadisAivisDictionarySection, dom.append(dictSection, $('div'))));
		this._register(this.instantiationService.createInstance(ParadisElevenLabsDictionarySection, dom.append(dictSection, $('div'))));

		const usageSection = this._createSection(
			'pns-sec-usage',
			// allow-any-unicode-next-line
			'使用量 usage requests characters credits 日別 文字数 上限 キャッシュ cache 使い回す',
		);
		this._register(this.instantiationService.createInstance(ParadisAivisUsageSection, dom.append(usageSection, $('div'))));
		this._register(this.instantiationService.createInstance(ParadisElevenLabsUsageSection, dom.append(usageSection, $('div'))));
		this._register(this.instantiationService.createInstance(ParadisVoiceCacheSection, dom.append(usageSection, $('div'))));

		// 検索でどのセクションも残らなかったときの受け皿。セクションと違い再描画で作り直されないため
		// コンテンツ末尾に一度だけ置き、表示切替だけをフィルタから行う。
		this._searchEmptyEl = dom.append(this._contentEl, $('.pns-empty.pns-search-empty'));
		this._searchEmptyEl.textContent = STR_SEARCH_NO_RESULTS;
		this._searchEmptyEl.style.display = 'none';

		this._renderNotificationsSections();
		this._dndRefreshController = this._register(paradisCreateDoNotDisturbRefreshController(() => this._refreshDndSurfaces()));
		this._dndRefreshController.refresh();
		// 初回オープン時は先頭（おやすみモード）を選択状態にしておく
		this._activateNavItem('pns-sec-dnd');
	}

	// ==========================================================================================
	// おやすみモード連動の封印・ナビステータス
	// ==========================================================================================

	/**
	 * おやすみモードの現在値を読み直し、封印オーバーレイとナビのバッジへ反映する。
	 * refresh コントローラのコールバックとして、時限の満了時にも呼ばれる。
	 */
	private _refreshDndSurfaces(): IParadisDoNotDisturbRefreshState {
		const state = this.settingsService.getDoNotDisturb();
		for (const id of DND_SEAL_SECTION_IDS) {
			const sealed = this._sealedSections.get(id);
			if (sealed) {
				sealed.body.inert = state.enabled;
				sealed.veil.classList.toggle('visible', state.enabled);
				sealed.veil.textContent = state.enabled ? STR_DND_VEIL : '';
			}
		}
		if (state.enabled) {
			// 封印中のセクションはオーバーレイに覆われて操作できない。試聴を鳴らしたまま封印すると
			// 停止ボタンに手が届かなくなるため、封印と同時に再生を止める。
			this._stopPreview();
			this._aivisSection?.stopSamplePlayback();
		}
		this._updateNavStatuses();
		return state;
	}

	private _updateNavStatuses(): void {
		const dndEntry = this._navItems.get('pns-sec-dnd');
		if (dndEntry?.status) {
			const enabled = this.settingsService.getDoNotDisturb().enabled;
			dndEntry.status.textContent = enabled ? STR_ON : STR_OFF;
			dndEntry.status.className = `pns-nav-status ${enabled ? 'st-warn' : 'st-off'}`;
		}
		const desktopEntry = this._navItems.get('pns-sec-desktop');
		if (desktopEntry?.status) {
			const enabled = this.settingsService.getOsNotificationsEnabled();
			desktopEntry.status.textContent = enabled ? STR_ON : STR_OFF;
			desktopEntry.status.className = `pns-nav-status ${enabled ? 'st-ok' : 'st-off'}`;
		}
		const soundEntry = this._navItems.get('pns-sec-sound');
		if (soundEntry?.status) {
			const id = this.settingsService.getSelectedRingtoneId();
			soundEntry.status.textContent = id === CUSTOM_RINGTONE_ID
				? STR_CUSTOM_RINGTONE_NAV_NAME
				: (getRingtoneById(id)?.name ?? id);
			soundEntry.status.className = 'pns-nav-status st-ok';
		}
		const voiceEntry = this._navItems.get('pns-sec-aivis');
		if (voiceEntry?.status) {
			const settings = this.settingsService.getAivisSettings();
			voiceEntry.status.textContent = settings.engine === 'elevenlabs' ? STR_ENGINE_ELEVENLABS : STR_ENGINE_AIVIS;
			voiceEntry.status.className = `pns-nav-status ${settings.enabled ? 'st-ok' : 'st-off'}`;
		}
	}

	// ==========================================================================================
	// すべて既定へ戻す
	// ==========================================================================================

	/**
	 * 全設定を既定値へ書き戻す。カスタム音源ファイル・ユーザー辞書・カスタムモデルプリセットは
	 * 「データ」であり設定値ではないため対象外。
	 */
	private _resetAllToDefaults(): void {
		this.settingsService.setDoNotDisturb(false, undefined);
		this.settingsService.setOsNotificationsEnabled(true);
		this.settingsService.setOsNotifyOnPermission(true);
		this.settingsService.setOsNotifyOnReview(true);
		this.settingsService.setNotifyWhileFocused(false);
		this.settingsService.setSoundsMuted(false);
		this.settingsService.setVolume(100);
		this.settingsService.setSelectedRingtoneId(DEFAULT_RINGTONE_ID);
		this.settingsService.setAivisSettings({
			enabled: false,
			apiKey: '',
			modelUuid: '',
			userDictionaryUuid: '',
			format: PARADIS_AIVIS_DEFAULT_FORMAT,
			formatPermission: PARADIS_AIVIS_DEFAULT_FORMAT_PERMISSION,
			volume: 100,
			speakingRate: 1.0,
			engine: 'aivis',
			elevenLabsApiKey: '',
			elevenLabsVoiceId: '',
			elevenLabsModelId: PARADIS_ELEVENLABS_DEFAULT_MODEL_ID,
			elevenLabsSpeed: PARADIS_ELEVENLABS_SPEED_DEFAULT,
			elevenLabsDictionaryId: '',
			shareDictionaryWithAgents: true,
			elevenLabsVoiceSettings: {},
			elevenLabsVoiceCache: true,
		});
	}

	// ==========================================================================================
	// 自動保存フラッシュ
	// ==========================================================================================

	private _flashSaved(): void {
		this._savedFlashEl.classList.add('visible');
		if (this._savedFlashTimer !== undefined) {
			clearTimeout(this._savedFlashTimer);
		}
		this._savedFlashTimer = setTimeout(() => {
			this._savedFlashEl.classList.remove('visible');
			this._savedFlashTimer = undefined;
		}, 1200);
	}

	// ==========================================================================================
	// 検索フィルタ
	// ==========================================================================================

	private _applySearchFilter(): void {
		const query = this._searchInput.value.trim().toLowerCase();
		let visibleSections = 0;
		for (const { el, id } of this._sectionEls) {
			const keywords = (el.getAttribute('data-name') ?? '').toLowerCase();
			let hits = 0;
			// 絞り込みの対象は、それぞれ別のセクションクラスが自分の都合で描き直している要素群。
			// ここは作り手ではなく横断して掃くだけなので、参照を持ち回るのではなくセレクタで拾う。
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			for (const unit of el.querySelectorAll(FILTERABLE_SELECTOR)) {
				const hit = !query || keywords.includes(query) || (unit.textContent ?? '').toLowerCase().includes(query);
				unit.classList.toggle('row-hidden', !hit);
				if (query && hit) {
					hits++;
				}
			}
			const visible = !query || hits > 0 || keywords.includes(query);
			el.style.display = visible ? '' : 'none';
			if (visible) {
				visibleSections++;
			}
			const navEntry = this._navItems.get(id);
			if (navEntry) {
				navEntry.chip.textContent = query ? String(hits) : '';
				navEntry.item.classList.toggle('filtering', !!query);
			}
		}
		// 全セクションが消えると本文が真っ白になり「壊れた」ように見えるので、明示的に空状態を出す。
		this._searchEmptyEl.style.display = visibleSections === 0 ? '' : 'none';
	}

	/**
	 * セクションクラス群（Aivis 等）は同じ onDidChange イベントの中で自分のDOMを作り直すため、
	 * ダイアログ側のリスナーから同期的にフィルタを再適用すると古いDOMを見てしまう。
	 * 全リスナーの処理が済んだ後に再適用する。
	 */
	private _scheduleApplySearchFilter(): void {
		const token = ++this._filterRenderToken;
		setTimeout(() => {
			if (token === this._filterRenderToken && !this._store.isDisposed) {
				this._applySearchFilter();
			}
		}, 0);
	}

	// ==========================================================================================
	// デスクトップ通知・通知サウンドセクション（ダイアログ本体が描画）
	// ==========================================================================================

	private _renderNotificationsSections(): void {
		// 再描画で直前にフォーカスされていた要素(チェックボックス等)がDOMから外れると、
		// ブラウザの既定のフォーカス移動により .pns-content が先頭までスクロールされてしまう
		// ことがあるため、再描画の前後でスクロール位置を保存・復元する。
		// 着信音リストは _fetchCustomRingtone().then(...) で非同期に追加されるため、同期復元だけだと
		// 一旦空リストで縮んだ本文高さに scrollTop がクランプされ、行が揃った後に上へ飛ぶ。
		// そのため非同期のリスト構築が完了した後にも同じ位置へ復元する（トークンで最新の再描画のみ有効化）。
		const scrollTop = this._contentEl.scrollTop;
		const token = ++this._notifRenderToken;
		const onListPopulated = () => {
			if (token === this._notifRenderToken && !this._store.isDisposed) {
				this._contentEl.scrollTop = scrollTop;
				this._applySearchFilter();
			}
		};

		this._renderDisposables.clear();
		this._renderDesktopSectionBody();
		this._renderMovedRows(this._desktopSectionEl, STR_INBOX_GROUP, INBOX_ROWS);
		dom.clearNode(this._voiceMovedRowsEl);
		this._renderMovedRows(this._voiceMovedRowsEl, undefined, VOICE_ROWS);
		this._renderSoundSectionBody(token, onListPopulated);
		this._contentEl.scrollTop = scrollTop;
		this._applySearchFilter();
	}

	private _renderDesktopSectionBody(): void {
		const container = this._desktopSectionEl;
		dom.clearNode(container);

		dom.append(container, $('.pns-section-title')).textContent = STR_DESKTOP_TITLE;

		const osEnabled = this.settingsService.getOsNotificationsEnabled();

		// --- デスクトップ通知トグル ---
		const osRow = dom.append(container, $('.setting-row'));
		const osLabels = dom.append(osRow, $('.sr-main'));
		dom.append(osLabels, $('.sr-label')).textContent = STR_OS_TOGGLE_LABEL;
		dom.append(osLabels, $('.sr-desc')).textContent = STR_OS_TOGGLE_HINT;
		const osToggle = this._renderDisposables.add(new ParadisSwitch(osRow, { checked: osEnabled, ariaLabel: STR_OS_TOGGLE_LABEL }));
		this._renderDisposables.add(osToggle.onDidChange(checked => {
			this.settingsService.setOsNotificationsEnabled(checked);
		}));

		// --- 通知するイベント (デスクトップ通知が有効なときのみ) ---
		if (osEnabled) {
			const eventsRow = dom.append(container, $('.setting-row'));
			const eventsMain = dom.append(eventsRow, $('.sr-main'));
			dom.append(eventsMain, $('.sr-label')).textContent = STR_OS_EVENTS_LABEL;
			const eventsBox = dom.append(eventsRow, $('div.pns-events-box'));
			const eventCheckbox = (label: string, checked: boolean, onChange: (value: boolean) => void) => {
				const check = this._renderDisposables.add(new ParadisCheck(eventsBox, { label, checked }));
				this._renderDisposables.add(check.onDidChange(onChange));
			};
			eventCheckbox(STR_OS_EVENT_PERMISSION, this.settingsService.getOsNotifyOnPermission(), value => this.settingsService.setOsNotifyOnPermission(value));
			eventCheckbox(STR_OS_EVENT_REVIEW, this.settingsService.getOsNotifyOnReview(), value => this.settingsService.setOsNotifyOnReview(value));

			// --- 本文に最後の発言を載せる（settings.json の設定） ---
			const messageRow = dom.append(container, $('.setting-row'));
			const messageLabels = dom.append(messageRow, $('.sr-main'));
			dom.append(messageLabels, $('.sr-label')).textContent = STR_OS_MESSAGE_LABEL;
			dom.append(messageLabels, $('.sr-desc')).textContent = STR_OS_MESSAGE_HINT;
			const messageToggle = this._renderDisposables.add(new ParadisSwitch(messageRow, { checked: this.configurationService.getValue<boolean>(PARADIS_NOTIFICATION_INCLUDE_MESSAGE_SETTING) !== false, ariaLabel: STR_OS_MESSAGE_LABEL }));
			this._renderDisposables.add(messageToggle.onDidChange(checked => {
				void this.configurationService.updateValue(PARADIS_NOTIFICATION_INCLUDE_MESSAGE_SETTING, checked);
			}));
		}

		// --- フォーカス中も通知する ---
		const focusedRow = dom.append(container, $('.setting-row'));
		const focusedLabels = dom.append(focusedRow, $('.sr-main'));
		dom.append(focusedLabels, $('.sr-label')).textContent = STR_FOCUSED_TOGGLE_LABEL;
		dom.append(focusedLabels, $('.sr-desc')).textContent = STR_FOCUSED_TOGGLE_HINT;
		const focusedToggle = this._renderDisposables.add(new ParadisSwitch(focusedRow, { checked: this.settingsService.getNotifyWhileFocused(), ariaLabel: STR_FOCUSED_TOGGLE_LABEL }));
		this._renderDisposables.add(focusedToggle.onDidChange(checked => {
			this.settingsService.setNotifyWhileFocused(checked);
		}));
	}

	/** 設定から移した行。値は settings.json の設定で、ほかの行と同じく変えたらすぐ保存する。 */
	private _renderMovedRows(container: HTMLElement, group: string | undefined, rows: readonly IParadisMovedSettingRow[]): void {
		if (group) {
			dom.append(container, $('.pns-group-title')).textContent = group;
		}
		for (const spec of rows) {
			const row = dom.append(container, $('.setting-row'));
			row.title = spec.key;
			const labels = dom.append(row, $('.sr-main'));
			const label = dom.append(labels, $('.sr-label'));
			dom.append(label, $('span')).textContent = spec.label;
			dom.append(label, $('span.pns-moved-badge')).textContent = STR_MOVED_BADGE;
			dom.append(labels, $('.sr-desc')).textContent = spec.description;
			const toggle = this._renderDisposables.add(new ParadisSwitch(row, { checked: this.configurationService.getValue<boolean>(spec.key) === true, ariaLabel: spec.label }));
			this._renderDisposables.add(toggle.onDidChange(checked => {
				void this.configurationService.updateValue(spec.key, checked);
			}));
		}
	}

	private _renderSoundSectionBody(token: number, onListPopulated: () => void): void {
		const container = this._soundSectionEl;
		dom.clearNode(container);

		dom.append(container, $('.pns-section-title')).textContent = STR_SECTION_TITLE;
		dom.append(container, $('.pns-section-desc')).textContent = STR_SECTION_DESC;

		const muted = this.settingsService.getSoundsMuted();
		const volume = this.settingsService.getVolume();
		const selectedId = this.settingsService.getSelectedRingtoneId();

		// --- サウンドトグル ---
		const toggleRow = dom.append(container, $('.setting-row'));
		const toggleLabels = dom.append(toggleRow, $('.sr-main'));
		dom.append(toggleLabels, $('.sr-label')).textContent = STR_TOGGLE_LABEL;
		dom.append(toggleLabels, $('.sr-desc')).textContent = STR_TOGGLE_HINT;
		const toggle = this._renderDisposables.add(new ParadisSwitch(toggleRow, { checked: !muted, ariaLabel: STR_TOGGLE_LABEL }));
		this._renderDisposables.add(toggle.onDidChange(checked => {
			this.settingsService.setSoundsMuted(!checked);
		}));

		if (muted) {
			// 着信音カードごと消えるため、鳴っている試聴も一緒に止める（停止ボタンが無くなり
			// 音だけが最後まで鳴り続けるのを避ける）。
			this._stopPreview();
			onListPopulated();
			return;
		}

		// --- 音量 ---
		const volumeRow = dom.append(container, $('.setting-row'));
		const volumeMain = dom.append(volumeRow, $('.sr-main'));
		dom.append(volumeMain, $('.sr-label')).textContent = STR_VOLUME_LABEL;
		const volumeOptions = VOLUME_LEVELS.map(level => ({ value: String(level.value), label: `${level.label} (${level.value}%)` }));
		// 刻みに載らない値（settings.json で直接書いたもの）は、プルダウンが選択肢に足して選ぶ
		const volumeSelect = this._renderDisposables.add(new ParadisSelect(volumeRow, this.contextViewService, this.configurationService, volumeOptions, String(volume), { ariaLabel: STR_VOLUME_LABEL }));
		volumeSelect.element.style.width = '170px';
		volumeSelect.element.style.flexShrink = '0';
		this._renderDisposables.add(volumeSelect.onDidChange(value => {
			this.settingsService.setVolume(Number(value));
		}));

		// --- 着信音リストのヘッダー（取込アクション） ---
		const listHeader = dom.append(container, $('.setting-row'));
		const listTitles = dom.append(listHeader, $('.sr-main'));
		dom.append(listTitles, $('.sr-label')).textContent = STR_RINGTONE_TITLE;
		dom.append(listTitles, $('.sr-desc')).textContent = STR_RINGTONE_DESC;
		const actions = dom.append(listHeader, $('div.pns-events-box'));

		// 自分の音源の有無が分かるまでは「＋」だけ。読み上げの名前とホバーは分かった後の文言にそろえる
		const { button: importBtn, hover: importHover } = paradisNotifButtonWithHover(actions, 'secondary', { icon: Codicon.add, title: STR_ADD_CUSTOM, hover: { service: this.hoverService, store: this._renderDisposables } });
		this._renderDisposables.add(dom.addDisposableListener(importBtn, 'click', () => this._importCustomAudio()));

		const youtubeBtn = paradisNotifButton(actions, 'secondary', { label: STR_FROM_YOUTUBE });
		paradisSetFocusKey(youtubeBtn, 'youtube');
		// 取り込むと節が描き直されてこのボタンが作り直されるので、箱を閉じたら新しいボタンへ戻す
		const soundFocus = new ParadisSectionFocusCarrier(container);
		this._renderDisposables.add(dom.addDisposableListener(youtubeBtn, 'click', () => {
			this.instantiationService.invokeFunction(accessor => openParadisYouTubeImportDialog(accessor, () => this._renderNotificationsSections(), () => soundFocus.find('youtube')));
		}));

		const myinstantsBtn = paradisNotifButton(actions, 'secondary', { label: STR_FROM_MYINSTANTS });
		paradisSetFocusKey(myinstantsBtn, 'myinstants');
		this._renderDisposables.add(dom.addDisposableListener(myinstantsBtn, 'click', () => {
			this._stopPreview();
			// ファイルからの追加と同じく、取り込んだ音をそのまま選ぶ。
			this.instantiationService.invokeFunction(accessor => openParadisMyinstantsImportDialog(accessor, volume, () => {
				this.settingsService.setSelectedRingtoneId(CUSTOM_RINGTONE_ID);
				if (!this._store.isDisposed) {
					this._renderNotificationsSections();
				}
			}, () => soundFocus.find('myinstants')));
		}));

		// --- 着信音カード（2列グリッド） ---
		const grid = dom.append(container, $('.pns-ringtone-grid'));
		grid.setAttribute('role', 'radiogroup');
		grid.setAttribute('aria-label', STR_RINGTONE_TITLE);
		const cards: { readonly id: string; readonly radio: HTMLElement }[] = [];
		this._renderDisposables.add(dom.addDisposableListener(grid, dom.EventType.KEY_DOWN, e => this._onRingtoneKeyDown(e, cards)));

		void this._fetchCustomRingtone().then(custom => {
			// 後続の再描画に追い抜かれていたら、この結果は既に画面から外れたグリッド宛て。
			// そのまま流すと _renderRingtoneCard が試聴中の参照（_playingButton/_playingCard）を
			// 画面に無い要素へ書き換えてしまい、表示中のカードが再生中のまま固まる。
			if (this._store.isDisposed || token !== this._notifRenderToken) {
				return;
			}
			importBtn.textContent = custom ? STR_REPLACE_CUSTOM : STR_ADD_CUSTOM;
			importBtn.setAttribute('aria-label', importBtn.textContent);
			importHover?.update(importBtn.textContent);
			const ringtones: (IParadisRingtoneData | IParadisCustomRingtoneInfo)[] = custom ? [...PARADIS_RINGTONES, custom] : [...PARADIS_RINGTONES];
			for (const ringtone of ringtones) {
				cards.push({ id: ringtone.id, radio: this._renderRingtoneCard(grid, ringtone, ringtone.id === selectedId, volume) });
			}
			// 一覧に入る Tab は選んでいる行の 1 つだけ（選んでいる行が無ければ先頭）。行の間は矢印で移る
			const tabStop = cards.find(entry => entry.id === selectedId) ?? cards[0];
			if (tabStop) {
				tabStop.radio.tabIndex = 0;
			}
			const pendingFocus = this._pendingRingtoneFocusId;
			this._pendingRingtoneFocusId = undefined;
			cards.find(entry => entry.id === pendingFocus)?.radio.focus({ preventScroll: true });
			// 着信音リストが揃って本文高さが確定した後にスクロール位置を復元する。
			onListPopulated();
		});
	}

	private async _fetchCustomRingtone(): Promise<IParadisCustomRingtoneInfo | null> {
		try {
			return await this.sharedProcessService.getChannel(PARADIS_NOTIFICATIONS_CHANNEL).call<IParadisCustomRingtoneInfo | null>('getCustomRingtoneInfo');
		} catch (error) {
			this.logService.warn('[ParadisNotifications] failed to fetch custom ringtone', error);
			return null;
		}
	}

	/** 着信音の一覧の矢印キー（上下・左右で前後の行を選ぶ、Home・End で端）と、Space・Enter での選択。 */
	private _onRingtoneKeyDown(e: KeyboardEvent, cards: readonly { readonly id: string; readonly radio: HTMLElement }[]): void {
		// 行の中の試聴のボタンで押したキーは、行の選択に使わない
		const index = cards.findIndex(entry => entry.radio === e.target);
		if (index < 0) {
			return;
		}
		let next: number;
		switch (e.key) {
			case 'ArrowDown':
			case 'ArrowRight':
				next = (index + 1) % cards.length;
				break;
			case 'ArrowUp':
			case 'ArrowLeft':
				next = (index - 1 + cards.length) % cards.length;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = cards.length - 1;
				break;
			case ' ':
			case 'Enter':
				next = index;
				break;
			default:
				return;
		}
		e.preventDefault();
		e.stopPropagation();
		const id = cards[next].id;
		if (id === this.settingsService.getSelectedRingtoneId()) {
			cards[next].radio.focus();
			return;
		}
		this._pendingRingtoneFocusId = id;
		this.settingsService.setSelectedRingtoneId(id);
	}

	private _ringtoneDescription(ringtone: IParadisRingtoneData | IParadisCustomRingtoneInfo): string {
		if (!hasKey(ringtone, { source: true })) {
			return ringtone.description;
		}
		const labels: Record<ParadisCustomRingtoneSource, string> = {
			file: STR_CUSTOM_FROM_FILE,
			youtube: STR_CUSTOM_FROM_YOUTUBE,
			myinstants: STR_CUSTOM_FROM_MYINSTANTS,
		};
		return labels[ringtone.source] ?? STR_CUSTOM_FROM_FILE;
	}

	/** 着信音の行を描き、キーボードで選ぶ radio の要素を返す。 */
	private _renderRingtoneCard(grid: HTMLElement, ringtone: IParadisRingtoneData | IParadisCustomRingtoneInfo, selected: boolean, volume: number): HTMLElement {
		const card = dom.append(grid, $('.pns-ringtone-card'));
		if (selected) {
			card.classList.add('selected');
		}
		// キーボードで選べる単一選択の行。Tab が止まる行は一覧を描き終えた後に 1 つだけ決める。
		// radio は名前と説明の部分だけにし、試聴のボタンはその外（兄弟）に置く（操作できる要素を入れ子にしない）
		const radio = dom.append(card, $('.pns-ringtone-choice.paradis-focus-ring-inset'));
		radio.setAttribute('role', 'radio');
		radio.setAttribute('aria-checked', String(selected));
		radio.setAttribute('aria-label', ringtone.name);
		radio.tabIndex = -1;

		const check = dom.append(radio, $('.pns-ringtone-check'));
		if (selected) {
			check.appendChild($(`span${ThemeIcon.asCSSSelector(Codicon.check)}`));
		}

		const info = dom.append(radio, $('.pns-ringtone-info'));
		const nameRow = dom.append(info, $('.pns-ringtone-name'));
		// 区切りの無い長い名前も行の中で折り返す（再生のボタンに重ならない）
		dom.append(nameRow, $('span.pns-ringtone-label')).textContent = ringtone.name;
		if (ringtone.duration) {
			dom.append(nameRow, $('span.pns-ringtone-duration')).textContent = `${ringtone.duration}s`;
		}
		const desc = dom.append(info, $('.pns-ringtone-desc'));
		desc.textContent = this._ringtoneDescription(ringtone);
		desc.id = `pns-ringtone-desc-${generateUuid()}`;
		radio.setAttribute('aria-describedby', desc.id);
		const progressFill = $('i.pns-rt-progress-fill');
		dom.append(info, $('div.pns-rt-progress')).appendChild(progressFill);
		this._ringtoneProgressFills.set(card, progressFill);

		const playBtn = paradisNotifButton(card, 'icon', { small: true, className: 'pns-ringtone-play' });
		const isPlaying = this._playingRingtoneId === ringtone.id;
		this._setPlayButtonPlaying(playBtn, isPlaying);

		this._renderDisposables.add(dom.addDisposableListener(card, 'click', () => {
			this.settingsService.setSelectedRingtoneId(ringtone.id);
		}));
		// 試聴の再生/停止は一過性の状態変化であり、セクション全体を再描画すると
		// クリックされたボタン自身がDOMから外れてフォーカスが失われ、.pns-contentが
		// 先頭までスクロールされてしまう（paradisPreserveScroll適用対象外の経路）。
		// そのため該当ボタンのアイコン/クラスだけを直接更新し、再描画は行わない。
		this._renderDisposables.add(dom.addDisposableListener(playBtn, 'click', e => {
			e.stopPropagation();
			this._togglePreview(playBtn, card, ringtone.id, ringtone.duration, volume);
		}));

		// 再描画をまたいで再生中表示（⏹ + 進捗バー）を復元する。進捗は保存済みの
		// 開始時刻から継続計算するため、再描画してもバーが巻き戻らない。
		if (isPlaying) {
			this._playingButton = playBtn;
			this._playingCard = card;
			card.classList.add('playing');
			this._startProgressBar();
		}
		return radio;
	}

	private _setPlayButtonPlaying(playBtn: HTMLButtonElement, playing: boolean): void {
		playBtn.classList.toggle('playing', playing);
		dom.clearNode(playBtn);
		playBtn.appendChild($(`span${ThemeIcon.asCSSSelector(playing ? Codicon.primitiveSquare : Codicon.play)}`));
		playBtn.setAttribute('aria-label', playing ? STR_STOP_PREVIEW_ARIA : STR_PLAY_PREVIEW_ARIA);
	}

	private _clearPlaybackTimers(): void {
		if (this._playingAutoStopTimer !== undefined) {
			clearTimeout(this._playingAutoStopTimer);
			this._playingAutoStopTimer = undefined;
		}
		this._stopProgressBar();
	}

	private _stopPreview(): void {
		this._clearPlaybackTimers();
		this._player.stop();
		if (this._playingButton) {
			this._setPlayButtonPlaying(this._playingButton, false);
		}
		if (this._playingCard) {
			this._playingCard.classList.remove('playing');
			const fill = this._ringtoneProgressFills.get(this._playingCard);
			if (fill) {
				fill.style.width = '0%';
			}
		}
		this._playingButton = undefined;
		this._playingCard = undefined;
		this._playingStartedAt = undefined;
		this._playingRingtoneId = undefined;
	}

	private _togglePreview(playBtn: HTMLButtonElement, card: HTMLElement, ringtoneId: string, duration: number | undefined, volume: number): void {
		const wasPlayingSame = this._playingRingtoneId === ringtoneId;
		this._stopPreview();
		if (wasPlayingSame) {
			return; // 同じ行を再クリック: 停止のみ
		}

		this._playingRingtoneId = ringtoneId;
		this._playingButton = playBtn;
		this._playingCard = card;
		this._playingDurationSeconds = duration ?? 5;
		this._playingStartedAt = Date.now();
		this._setPlayButtonPlaying(playBtn, true);
		card.classList.add('playing');
		if (duration === undefined) {
			// 取り込んだ音（カスタム音源）は長さを持たないので、時計では止めずに鳴り終わりを待つ。
			// 進み具合は実際の長さが分かった時点から描き直す。
			void this._player.play(ringtoneId, volume, {
				onDuration: seconds => {
					if (this._playingRingtoneId === ringtoneId) {
						this._playingDurationSeconds = seconds;
						this._playingStartedAt = Date.now();
						this._startProgressBar();
					}
				},
				onEnded: () => {
					if (this._playingRingtoneId === ringtoneId) {
						this._stopPreview();
					}
				},
			});
			this._startProgressBar();
			return;
		}
		void this._player.play(ringtoneId, volume);
		this._startProgressBar();

		// 着信音の実際の長さ(+0.5秒の余裕)で自動的に再生中表示を解除する(Superset同様の挙動)。
		const durationMs = (duration + 0.5) * 1000;
		this._playingAutoStopTimer = setTimeout(() => {
			if (this._playingRingtoneId === ringtoneId) {
				this._stopPreview();
			}
		}, durationMs);
	}

	/** 再生中カードの進捗バーを _playingDurationSeconds 秒いっぱいまで動かす。 */
	private _startProgressBar(): void {
		this._stopProgressBar();
		if (!this._playingCard || this._playingStartedAt === undefined) {
			return;
		}
		const fill = this._ringtoneProgressFills.get(this._playingCard);
		if (!fill) {
			return;
		}
		const startedAt = this._playingStartedAt;
		const totalMs = this._playingDurationSeconds * 1000;
		const update = () => {
			const elapsed = Date.now() - startedAt;
			fill.style.width = `${Math.min(100, (elapsed / totalMs) * 100)}%`;
			if (elapsed >= totalMs) {
				this._stopProgressBar(); // 100%で停止。表示リセットは自動停止時に行う。
			}
		};
		update();
		// 補助ウィンドウでも動くよう、ダイアログが載っているウィンドウのタイマーを使う。
		this._playingProgressTimer.value = dom.disposableWindowInterval(dom.getWindow(this._contentEl), update, 60);
	}

	private _stopProgressBar(): void {
		this._playingProgressTimer.clear();
	}

	private async _importCustomAudio(): Promise<void> {
		const uris = await this.fileDialogService.showOpenDialog({
			title: STR_IMPORT_TITLE,
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg'] }],
		});
		if (!uris || uris.length === 0) {
			return;
		}
		try {
			await this.sharedProcessService.getChannel(PARADIS_NOTIFICATIONS_CHANNEL).call('importCustomAudio', [uris[0].fsPath]);
			this.settingsService.setSelectedRingtoneId(CUSTOM_RINGTONE_ID);
			this._renderNotificationsSections();
		} catch (error) {
			this.notificationService.error(error instanceof Error ? error.message : String(error));
		}
	}
}
