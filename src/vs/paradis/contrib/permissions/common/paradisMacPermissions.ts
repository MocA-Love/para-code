/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 権限タブの macOS の権限。main プロセスが「読むだけ」で取れる状態と、取れないものの一覧。
//
// 持ち主は 2 つある。Para Code 本体（ターミナルで動くコマンドとエージェントも、本体に付いた権限をそのまま使う）と、
// Computer Use の補助アプリ「Para Code Computer Use」（TCC の上では別人。状態は補助アプリが自分で読む）。
// 読むときに OS の確認を出すものは読まない（デスクトップ・書類・ダウンロードの試し読みなど）。
// Electron に API が無いもの（通知・オートメーション・入力監視・音声認識・ローカルネットワーク・デベロッパツール）は
// `unknown` のまま返し、画面は「確認できません」とシステム設定を開くボタンを出す。

/** main が開けるチャネル。 */
export const PARADIS_MAC_PERMISSIONS_CHANNEL = 'paradisMacPermissions';

/** 状態。`unknown` はこの版では読めないもの（読めないまま確かめる手段が無い・読むと OS の確認が出る）。 */
export type ParadisMacPermissionState = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';

/** Para Code 本体の権限で、main が読むもの。 */
export type ParadisMacAppPermissionId = 'fullDiskAccess' | 'notifications' | 'microphone' | 'camera' | 'screenRecording' | 'accessibility' | 'automation' | 'inputMonitoring' | 'speechRecognition' | 'localNetwork' | 'filesAndFolders' | 'developerTools';

/** Computer Use の補助アプリの権限（補助アプリの状態から読む）。 */
export type ParadisMacHelperPermissionId = 'helperAccessibility' | 'helperScreenRecording';

export type ParadisMacPermissionId = ParadisMacAppPermissionId | ParadisMacHelperPermissionId;

/** main が返す本体の状態。 */
export interface IParadisMacPermissionsSnapshot {
	/** macOS で動いているか。ほかの OS では権限の節を出さない。 */
	readonly macintosh: boolean;
	readonly states: Readonly<Partial<Record<ParadisMacAppPermissionId, ParadisMacPermissionState>>>;
}

/** renderer から見たチャネルの形（ProxyChannel.toService で使う）。 */
export interface IParadisMacPermissionsService {
	/** 今の状態を読む。OS の確認は出さない。 */
	read(): Promise<IParadisMacPermissionsSnapshot>;
}

/** 本体の権限の並び（画面の順）。 */
export const PARADIS_MAC_APP_PERMISSIONS: readonly ParadisMacAppPermissionId[] = ['fullDiskAccess', 'notifications', 'microphone', 'camera', 'screenRecording', 'accessibility', 'automation', 'inputMonitoring', 'speechRecognition', 'localNetwork', 'filesAndFolders', 'developerTools'];

/** 補助アプリの権限の並び。 */
export const PARADIS_MAC_HELPER_PERMISSIONS: readonly ParadisMacHelperPermissionId[] = ['helperAccessibility', 'helperScreenRecording'];

const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?Privacy_';

/**
 * システム設定の該当の画面。アンカーは macOS（Darwin 27.3）の `SecurityPrivacyExtension.appex` の
 * `TCCServiceList.plist` と実行ファイルの文字列で確かめた。ローカルネットワークは文字列が見つからず、通知に付ける `?id=`（{@link paradisMacPermissionUrl}）が
 * アプリの行まで開くかは確かめていない（開けなくても、それぞれの一覧の画面は開く）。
 */
export const PARADIS_MAC_PERMISSION_URLS: Readonly<Record<ParadisMacPermissionId, string>> = {
	fullDiskAccess: `${PRIVACY}AllFiles`,
	notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
	microphone: `${PRIVACY}Microphone`,
	camera: `${PRIVACY}Camera`,
	screenRecording: `${PRIVACY}ScreenCapture`,
	accessibility: `${PRIVACY}Accessibility`,
	automation: `${PRIVACY}Automation`,
	inputMonitoring: `${PRIVACY}ListenEvent`,
	speechRecognition: `${PRIVACY}SpeechRecognition`,
	localNetwork: `${PRIVACY}LocalNetwork`,
	filesAndFolders: `${PRIVACY}FilesAndFolders`,
	developerTools: `${PRIVACY}DevTools`,
	helperAccessibility: `${PRIVACY}Accessibility`,
	helperScreenRecording: `${PRIVACY}ScreenCapture`,
};

/**
 * 開く画面の URL。通知はアプリの行まで開くよう、アプリの bundle id（product.json の `darwinBundleIdentifier`。開発版は別の id）を付ける。
 */
export function paradisMacPermissionUrl(id: ParadisMacPermissionId, bundleId: string | undefined): string {
	const url = PARADIS_MAC_PERMISSION_URLS[id];
	return id === 'notifications' && bundleId ? `${url}?id=${encodeURIComponent(bundleId)}` : url;
}

/** `systemPreferences.getMediaAccessStatus` の値を、画面の状態へ。 */
export function paradisMacStateFromMediaStatus(status: string | undefined): ParadisMacPermissionState {
	switch (status) {
		case 'granted':
		case 'denied':
		case 'not-determined':
		case 'restricted':
			return status;
		default:
			return 'unknown';
	}
}

/**
 * フルディスクアクセスを、保護された場所の一覧を読んだ結果から決める。`errorCode` は読めたときは undefined。
 * 許可が無いと `EPERM`（`EACCES`）になり、OS の確認は出ない。場所が無い（`ENOENT`）ときは分からない。
 */
export function paradisFullDiskAccessFromReadResult(errorCode: string | undefined): ParadisMacPermissionState {
	if (errorCode === undefined) {
		return 'granted';
	}
	return errorCode === 'EPERM' || errorCode === 'EACCES' ? 'denied' : 'unknown';
}

/**
 * いくつかの保護された場所の結果をまとめる。1 つでも読めれば許可、どれかが断られたら未許可、どれも無ければ分からない。
 */
export function paradisCombineFullDiskAccess(results: readonly ParadisMacPermissionState[]): ParadisMacPermissionState {
	if (results.includes('granted')) {
		return 'granted';
	}
	return results.includes('denied') ? 'denied' : 'unknown';
}

/** 受け取った値を検める（古い main・壊れた値は読めなかったことにする）。 */
export function paradisParseMacPermissionsSnapshot(value: unknown): IParadisMacPermissionsSnapshot | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	if (typeof record.macintosh !== 'boolean' || !record.states || typeof record.states !== 'object') {
		return undefined;
	}
	const raw = record.states as Record<string, unknown>;
	const states: Partial<Record<ParadisMacAppPermissionId, ParadisMacPermissionState>> = {};
	for (const id of PARADIS_MAC_APP_PERMISSIONS) {
		const state = raw[id];
		if (state === 'granted' || state === 'denied' || state === 'not-determined' || state === 'restricted' || state === 'unknown') {
			states[id] = state;
		}
	}
	return { macintosh: record.macintosh, states };
}
