/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 通知サウンド + Aivis読み上げ機能の共有データモデル。workbench (browser / electron-browser) と
// shared process (node) の両方から参照される（Superset apps/desktop の shared/ringtones.ts と
// main/lib/notifications/aivis-tts.ts の移植・統合）。

/** shared process 側の通知バックエンド (node/paradisNotificationsChannel.ts) のIPCチャネル名。 */
export const PARADIS_NOTIFICATIONS_CHANNEL = 'paradisNotifications';

import { localize } from '../../../../nls.js';
import type { IParadisPlayElevenLabsRequest } from './paradisElevenLabs.js';
import type { ParadisYtDlpPrecursor } from './paradisYtDlp.js';

// --- 着信音（ビルトイン + カスタム） ----------------------------------------------------------

export interface IParadisRingtoneData {
	readonly id: string;
	/** 曲名。元の音源（Superset の同名の音）と照らし合わせられるよう訳さない。 */
	readonly name: string;
	/** 画面に出す説明（localize 済み）。 */
	readonly description: string;
	readonly filename: string;
	/** 秒。カスタム音源は undefined（都度メタデータから取得）。 */
	readonly duration?: number;
}

export const CUSTOM_RINGTONE_ID = 'custom';
export const DEFAULT_RINGTONE_ID = 'arcade';

/** ビルトイン着信音。Superset (apps/desktop の shared/ringtones.ts) と同じ音・名前で、説明だけ日本語にしている。 */
export const PARADIS_RINGTONES: readonly IParadisRingtoneData[] = Object.freeze([
	// allow-any-unicode-next-line
	{ id: 'shamisen', name: 'Shamisen', description: localize('paradis.ringtone.shamisen', "三味線の音"), filename: 'shamisen.mp3', duration: 1 },
	// allow-any-unicode-next-line
	{ id: 'arcade', name: 'Arcade', description: localize('paradis.ringtone.arcade', "レトロなゲームの効果音"), filename: 'arcade.mp3', duration: 3 },
	// allow-any-unicode-next-line
	{ id: 'ping', name: 'Ping', description: localize('paradis.ringtone.ping', "短い通知音"), filename: 'ping.mp3', duration: 1 },
	// allow-any-unicode-next-line
	{ id: 'quick', name: 'Quick Ping', description: localize('paradis.ringtone.quick', "短く軽い音"), filename: 'supersetquick.mp3', duration: 3 },
	// allow-any-unicode-next-line
	{ id: 'doowap', name: 'Doo-Wap', description: localize('paradis.ringtone.doowap', "レトロな雰囲気の曲"), filename: 'supersetdoowap.mp3', duration: 10 },
	// allow-any-unicode-next-line
	{ id: 'woman', name: 'Agent is Done', description: localize('paradis.ringtone.woman', "「エージェントが終わりました」の声"), filename: 'agentisdonewoman.mp3', duration: 8 },
	// allow-any-unicode-next-line
	{ id: 'african', name: 'Code Complete', description: localize('paradis.ringtone.african', "ワールドミュージック風の曲"), filename: 'codecompleteafrican.mp3', duration: 9 },
	// allow-any-unicode-next-line
	{ id: 'afrobeat', name: 'Afrobeat Code Complete', description: localize('paradis.ringtone.afrobeat', "アフロビートのお祝いの曲"), filename: 'codecompleteafrobeat.mp3', duration: 9 },
	// allow-any-unicode-next-line
	{ id: 'edm', name: 'Long EDM', description: localize('paradis.ringtone.edm', "重低音の長い EDM"), filename: 'codecompleteedm.mp3', duration: 56 },
	// allow-any-unicode-next-line
	{ id: 'comeback', name: 'Come Back!', description: localize('paradis.ringtone.comeback', "作業へ呼び戻す声"), filename: 'comebacktothecode.mp3', duration: 7 },
	// allow-any-unicode-next-line
	{ id: 'shabala', name: 'Shabalaba', description: localize('paradis.ringtone.shabala', "ディンドンと鳴る曲"), filename: 'shabalabadingdong.mp3', duration: 7 },
]);

export function getRingtoneById(id: string): IParadisRingtoneData | undefined {
	return PARADIS_RINGTONES.find(r => r.id === id);
}

export function isBuiltInRingtoneId(id: string): boolean {
	return PARADIS_RINGTONES.some(r => r.id === id);
}

export function getRingtoneFilename(id: string): string {
	return getRingtoneById(id)?.filename ?? '';
}

/** shared process (~/.para-code/assets/ringtones/) に保存されたカスタム音源のメタ情報。 */
/**
 * カスタム音源の取り込み元。保存済みのメタ情報から見分ける（YouTube は切り出しの編集状態を、Myinstants は出典の
 * URL を持つ。どちらも無ければファイルから追加した音）。
 */
export type ParadisCustomRingtoneSource = 'file' | 'youtube' | 'myinstants';

export interface IParadisCustomRingtoneInfo {
	readonly id: typeof CUSTOM_RINGTONE_ID;
	readonly name: string;
	/** 説明の文言は画面の側が取り込み元から選ぶ（shared process では訳さない）。 */
	readonly source: ParadisCustomRingtoneSource;
	readonly thumbnailUrl?: string;
	readonly duration?: number;
}

/** カスタム音源の編集状態（YouTube取込 → 波形エディタで再編集する際に復元される）。 */
export interface IParadisRingtoneEditState {
	readonly startSeconds: number;
	readonly endSeconds: number;
	readonly fadeInSeconds?: number;
	readonly fadeOutSeconds?: number;
	readonly playbackRate?: number;
	readonly sourceTitle?: string;
	readonly sourceUrl?: string;
}

export const PARADIS_MAX_CLIP_DURATION_SECONDS = 30;
export const PARADIS_MAX_CUSTOM_AUDIO_SIZE_BYTES = 20 * 1024 * 1024;
/** リモート音声(Aivisモデルのサンプル音声等)を shared process 経由で取得する際の上限サイズ。 */
export const PARADIS_MAX_FETCHED_AUDIO_SIZE_BYTES = 10 * 1024 * 1024;
/** モバイル音声通知へ渡す合成済みMP3の上限。localhost取込とIPCの双方で使う。 */
export const PARADIS_MAX_MOBILE_VOICE_SIZE_BYTES = 8 * 1024 * 1024;

// --- YouTube取込 --------------------------------------------------------------------------------

export interface IParadisYouTubeVideoInfo {
	readonly title: string;
	readonly thumbnailUrl: string;
	readonly durationSeconds: number;
}

export interface IParadisYouTubeDownloadResult {
	readonly tempId: string;
	readonly info: IParadisYouTubeVideoInfo;
	/** 取り込みは成功したが、yt-dlp の警告に出ていた壊れる前兆（無ければ空か undefined）。 */
	readonly precursors?: readonly ParadisYtDlpPrecursor[];
}

export interface IParadisRenderClipRequest {
	/** downloadYouTubeAudio が返した tempId。省略時は保存済みソース（再編集）を使う。 */
	readonly tempId?: string;
	readonly startSeconds: number;
	readonly endSeconds: number;
	readonly fadeInSeconds?: number;
	readonly fadeOutSeconds?: number;
	readonly playbackRate?: number;
	readonly displayName?: string;
	readonly thumbnailUrl?: string;
	readonly sourceTitle?: string;
	readonly sourceUrl?: string;
}

export type ParadisInstallLogLevel = 'info' | 'warn' | 'error';

export interface IParadisInstallLogLine {
	readonly seq: number;
	readonly time: number;
	readonly level: ParadisInstallLogLevel;
	readonly message: string;
}

export interface IParadisInstallLogResult {
	readonly lines: readonly IParadisInstallLogLine[];
	readonly done: boolean;
	readonly error?: string;
}

// --- Aivis読み上げ -------------------------------------------------------------------------------

export type ParadisAivisEventKind = 'complete' | 'permission';

export interface IParadisAivisPlaceholders {
	/** Workspacesビュー上のスペース名 (リポジトリ名。worktree内でも親スペース名) */
	space?: string;
	branch?: string;
	worktree?: string;
	/** 遷移したペインのターミナルタブ名 */
	tab?: string;
	event?: string;
}

export const PARADIS_AIVIS_PLACEHOLDER_KEYS = ['space', 'branch', 'worktree', 'tab', 'event'] as const satisfies readonly (keyof IParadisAivisPlaceholders)[];

/** プレースホルダ表示用ラベル（日本語）。 */
export const PARADIS_AIVIS_PLACEHOLDER_LABELS: Readonly<Record<(typeof PARADIS_AIVIS_PLACEHOLDER_KEYS)[number], string>> = Object.freeze({
	// allow-any-unicode-next-line
	space: 'スペース',
	// allow-any-unicode-next-line
	branch: 'ブランチ',
	// allow-any-unicode-next-line
	worktree: 'ワークツリー',
	// allow-any-unicode-next-line
	tab: 'タブ',
	// allow-any-unicode-next-line
	event: 'イベント',
});

/**
 * テンプレート中の `{{key}}` を置換する。未知のキー・値が未設定のキーは空文字に落とす
 * （`{{...}}` の記号がそのまま読み上げに渡らないよう、`}}` までの任意文字列にマッチさせる）。
 */
export function renderParadisAivisTemplate(template: string, vars: IParadisAivisPlaceholders): string {
	return template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_match, key: string) => {
		const value = (vars as Record<string, string | undefined>)[key];
		return value ?? '';
	});
}

// allow-any-unicode-next-line
export const PARADIS_AIVIS_DEFAULT_FORMAT = '{{space}}の作業が完了しました';
// allow-any-unicode-next-line
export const PARADIS_AIVIS_DEFAULT_FORMAT_PERMISSION = '{{space}}で対応が必要です';

export type ParadisAivisWordType = 'PROPER_NOUN' | 'COMMON_NOUN' | 'VERB' | 'ADJECTIVE' | 'SUFFIX';

export const PARADIS_AIVIS_WORD_TYPES: readonly { readonly value: ParadisAivisWordType; readonly label: string }[] = Object.freeze([
	// allow-any-unicode-next-line
	{ value: 'PROPER_NOUN', label: '固有名詞' },
	// allow-any-unicode-next-line
	{ value: 'COMMON_NOUN', label: '一般名詞' },
	// allow-any-unicode-next-line
	{ value: 'VERB', label: '動詞' },
	// allow-any-unicode-next-line
	{ value: 'ADJECTIVE', label: '形容詞' },
	// allow-any-unicode-next-line
	{ value: 'SUFFIX', label: '接尾辞' },
]);

export interface IParadisAivisDictionaryWord {
	readonly uuid: string;
	readonly surface: readonly string[];
	readonly pronunciation: readonly string[];
	readonly accent_type: readonly number[];
	readonly word_type: ParadisAivisWordType;
	readonly priority: number;
}

export interface IParadisAivisDictionaryListItem {
	readonly uuid: string;
	readonly name: string;
	readonly description: string;
	readonly word_count: number;
	readonly created_at: string;
	readonly updated_at: string;
}

export interface IParadisAivisDictionaryDetail {
	readonly name: string;
	readonly description: string;
	readonly word_properties: readonly IParadisAivisDictionaryWord[];
	readonly created_at: string;
	readonly updated_at: string;
}

export interface IParadisAivisModelSummary {
	readonly uuid: string;
	readonly name: string;
	readonly description: string;
	readonly iconUrl: string | null;
	readonly sampleUrl: string | null;
	readonly authorName: string | null;
	readonly authorHandle: string | null;
}

export interface IParadisAivisUsageDayEntry {
	readonly date: string;
	readonly requestCount: number;
	readonly characterCount: number;
	readonly creditConsumed: number;
	readonly byApiKey: Readonly<Record<string, { readonly name: string; readonly requestCount: number; readonly characterCount: number; readonly creditConsumed: number }>>;
}

export interface IParadisAivisUsageResult {
	readonly days: readonly IParadisAivisUsageDayEntry[];
	readonly total: { readonly requestCount: number; readonly characterCount: number; readonly creditConsumed: number };
}

export interface IParadisAivisMeResult {
	readonly handle: string | null;
	readonly name: string | null;
	readonly creditBalance: number | null;
}

/** ビルトインのAivisモデルプリセット（Superset apps/desktop の preset-data.ts より、UUID/名前/作者のみ移植）。 */
export interface IParadisAivisModelPreset {
	readonly uuid: string;
	readonly name: string;
	readonly authorName: string;
}

export const PARADIS_AIVIS_BUILTIN_PRESETS: readonly IParadisAivisModelPreset[] = Object.freeze([
	// allow-any-unicode-next-line
	{ uuid: 'e9339137-2ae3-4d41-9394-fb757a7e61e6', name: 'まい', authorName: '魔法プログラム' },
	// allow-any-unicode-next-line
	{ uuid: 'a670e6b8-0852-45b2-8704-1bc9862f2fe6', name: '花音', authorName: '魔法プログラム' },
	// allow-any-unicode-next-line
	{ uuid: '4f281e78-eba6-495a-8e50-5c322d02b5b1', name: 'るな', authorName: '魔法プログラム' },
	// allow-any-unicode-next-line
	{ uuid: '3328da9a-8124-4619-a853-f7fc2f37889f', name: '桜音', authorName: '魔法プログラム' },
	// allow-any-unicode-next-line
	{ uuid: '9107b8b6-1ed1-43f5-bebe-0de4df4d229d', name: '中2', authorName: '魔法プログラム' },
	// allow-any-unicode-next-line
	{ uuid: '7fc08a41-b64d-456d-8b22-8e1284674775', name: 'zonoko', authorName: 'ずごっく' },
	// allow-any-unicode-next-line
	{ uuid: '22e8ed77-94fe-4ef2-871f-a86f94e9a579', name: 'コハク', authorName: 'オズチャット -Oz Chat-' },
	// allow-any-unicode-next-line
	{ uuid: 'a59cb814-0083-4369-8542-f51a29e72af7', name: 'まお', authorName: 'オズチャット -Oz Chat-' },
	// allow-any-unicode-next-line
	{ uuid: '0f6821f4-9f86-4da1-a41a-fbe6fff9ca88', name: '天深シノ', authorName: '天深シノ・亜空マオ' },
]);

export interface IParadisPlayAivisRequest {
	readonly apiKey: string;
	readonly modelUuid: string;
	readonly text: string;
	readonly speakingRate?: number;
	readonly userDictionaryUuid?: string;
	readonly volume?: number;
}

/**
 * 通知1回分の音声要求。shared process 側の AudioScheduler が ringtone → (合成は並行) → Aivis再生
 * の順で調停する。複数ウィンドウからの呼び出しも単一スケジューラで直列化される。
 */
export interface IParadisNotifyAudioRequest {
	/** 通知音。ミュート時は undefined（＝鳴らさず Aivis のみ調停する）。 */
	readonly ringtone?: {
		readonly id: string;
		/** 0-100 */
		readonly volume: number;
	};
	/** Aivis 読み上げ。無効・未設定・空テキスト時は undefined。 */
	readonly aivis?: IParadisPlayAivisRequest;
	/** ElevenLabs 読み上げ。読み上げエンジンが ElevenLabs のときだけ入る（aivis とは同時に入らない）。 */
	readonly elevenLabs?: IParadisPlayElevenLabsRequest;
	/** 'high' は要対応（PermissionRequest）。待機中の完了通知より前に割り込む。 */
	readonly priority: 'normal' | 'high';
	/**
	 * PC では鳴らさず、読み上げをモバイルへだけ流す（おやすみモード中。Q310 A）。着信音は付けない。声を聞いている
	 * モバイルが無ければ合成もしない。
	 */
	readonly mobileOnly?: boolean;
	/**
	 * PC でだけ鳴らし、モバイルへは流さない（音声エージェントの声の会話で読めなかった通知を PC で読み直すとき。モバイルへは
	 * 先に mobileOnly で送ってある）。
	 */
	readonly pcOnly?: boolean;
}
