/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 権限タブ（統合のモーダルの「権限」の領域）の行の定義と、「要対応」「広い許可」の判定。I/O を持たない。
//
// 行は 4 種類ある。切り替えられる設定（`setting`）、毎回の確認（`confirm`）、覚えた許可の台帳（`ledger`）、
// 変えられない決まり（`fixed`）。設定の行は「設定」の領域と同じ設定キーを読み書きする（両方に出す。Q の答え 2）。
// 行の「できる / できない」は、設定の値だけでなく実際に効いている結果から作る（例: Computer Use は設定オン＋補助アプリの
// macOS の許可）。広い許可は「あなたの権限のまま動くもの」と「この PC の外へ出るもの」。

import { localize } from '../../../../nls.js';
import { TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { PARADIS_PTY_DAEMON_LEGACY_ENABLED, PARADIS_PTY_HOST_DAEMON_ENABLED, paradisLocalPtyHostDaemonEnabled } from '../../ptyDaemon/common/paradisPtyDaemonSettingKey.js';
import { IParadisMacPermissionsSnapshot, ParadisMacAppPermissionId, ParadisMacHelperPermissionId, ParadisMacPermissionId, ParadisMacPermissionState, PARADIS_MAC_APP_PERMISSIONS, PARADIS_MAC_HELPER_PERMISSIONS } from './paradisMacPermissions.js';

/** 種類（左のナビと本文の節の順）。 */
export const enum ParadisPermissionCategory {
	Mac = 'macos',
	AgentIde = 'agentide',
	Cli = 'cli',
	VoiceAgent = 'voiceagent',
	Agent = 'agent',
	Bots = 'bots',
	ComputerUse = 'computeruse',
	Browser = 'browser',
	BrowserExtensions = 'browserext',
	Upstream = 'upstream',
	Mobile = 'mobile',
	Notifications = 'notifications',
	Outbound = 'outbound',
	Files = 'files',
	Other = 'other',
}

export const PARADIS_PERMISSION_CATEGORIES: readonly ParadisPermissionCategory[] = [
	ParadisPermissionCategory.Mac,
	ParadisPermissionCategory.AgentIde,
	ParadisPermissionCategory.Cli,
	ParadisPermissionCategory.VoiceAgent,
	ParadisPermissionCategory.Agent,
	ParadisPermissionCategory.Bots,
	ParadisPermissionCategory.ComputerUse,
	ParadisPermissionCategory.Browser,
	ParadisPermissionCategory.BrowserExtensions,
	ParadisPermissionCategory.Upstream,
	ParadisPermissionCategory.Mobile,
	ParadisPermissionCategory.Notifications,
	ParadisPermissionCategory.Outbound,
	ParadisPermissionCategory.Files,
	ParadisPermissionCategory.Other,
];

/**
 * Computer Use の補助アプリの状態。`ok` のときだけ `permissions`（macOS の許可）がある。確かめていなければ値ごと undefined。
 */
export interface IParadisHelperPermissions {
	/** 補助アプリが使える状態か（`ok` 以外は、部品が無い・起動できない・版が合わない・本体と許可を分けられない など）。 */
	readonly ok: boolean;
	readonly accessibility: boolean;
	readonly screenRecording: boolean;
}

/** 行が読む値。 */
export interface IParadisPermissionValues {
	/** 設定の実際に効いている値。 */
	setting(key: string): unknown;
	readonly mac: IParadisMacPermissionsSnapshot | undefined;
	readonly computerUseHelper: IParadisHelperPermissions | undefined;
	/** 実際に送っている量（起動の引数・argv.json・開発版で止めているかを含む）。読めなければ設定の値で出す。 */
	readonly telemetry?: IParadisEffectiveTelemetry;
}

/** 設定に関係なく送らない理由。`flag` は `--disable-telemetry`、`crashReporter` は argv.json の `enable-crash-reporter: false` か `--disable-crash-reporter`、`development` はソースから起動した開発版。 */
export type ParadisTelemetryStop = 'flag' | 'crashReporter' | 'development';

/** エラーと使い方の送信の、実際に効いている状態。 */
export interface IParadisEffectiveTelemetry {
	readonly level: 'off' | 'crash' | 'error' | 'all';
	readonly stoppedBy?: ParadisTelemetryStop;
}

/**
 * 実際に送る量を決める。Sentry の関門（paradisSentryConsentMain.ts・paradisSentryRenderer.ts）と同じ順で見る:
 * 開発版は送らない、`--disable-telemetry` は設定に関係なく止める、クラッシュの報告を止めていれば Sentry を起こさない、
 * それ以外は本家の `getTelemetryLevel`（古い `telemetry.enableTelemetry` なども含む）の段。
 */
export function paradisEffectiveTelemetry(inputs: { readonly level: TelemetryLevel; readonly disableTelemetry: boolean; readonly crashReporterOff: boolean; readonly development: boolean }): IParadisEffectiveTelemetry {
	const stoppedBy: ParadisTelemetryStop | undefined = inputs.development ? 'development' : inputs.disableTelemetry ? 'flag' : inputs.crashReporterOff ? 'crashReporter' : undefined;
	if (stoppedBy) {
		return { level: 'off', stoppedBy };
	}
	switch (inputs.level) {
		case TelemetryLevel.NONE: return { level: 'off' };
		case TelemetryLevel.CRASH: return { level: 'crash' };
		case TelemetryLevel.ERROR: return { level: 'error' };
		default: return { level: 'all' };
	}
}

function telemetryLevel(values: IParadisPermissionValues): IParadisEffectiveTelemetry {
	if (values.telemetry) {
		return values.telemetry;
	}
	const level = str(values, KEY.telemetry);
	return { level: level === 'off' || level === 'crash' || level === 'error' ? level : 'all' };
}

/** 行の右端の部品。 */
export type ParadisPermissionControl =
	/** その場で切り替える。`inverted` は true で止まる設定を「使う」の行で見せる。 */
	| { readonly kind: 'switch'; readonly key: string; readonly inverted?: boolean }
	/** その場で選ぶ。 */
	| { readonly kind: 'select'; readonly key: string; readonly choices: readonly { readonly value: string; readonly label: string }[] }
	/** 「設定」の領域の節へ移る（統合のモーダルを閉じない）。 */
	| { readonly kind: 'settings'; readonly section: string }
	/** コマンドを実行する（統合のモーダルの中の領域へ移るもの・閉じてから開くものは、実行する側が決める）。 */
	| { readonly kind: 'command'; readonly commandId: string; readonly label: string; readonly args?: readonly unknown[] };

export type ParadisPermissionKind = 'setting' | 'confirm' | 'ledger' | 'fixed' | 'view';

/** 行の定義。 */
export interface IParadisPermissionRow {
	readonly id: string;
	readonly category: ParadisPermissionCategory;
	readonly kind: ParadisPermissionKind;
	readonly label: string;
	readonly experimental?: boolean;
	readonly control?: ParadisPermissionControl;
	/** 切り替えた後、Para Code の再起動で効く。 */
	readonly restart?: boolean;
	/** 今の値で、できること。 */
	can(values: IParadisPermissionValues): string;
	/** 今の値で、できないこと（無ければ出さない）。 */
	cannot?(values: IParadisPermissionValues): string | undefined;
	/** 広い許可（あなたの権限のまま動く・この PC の外へ出る）になっているか。 */
	wide?(values: IParadisPermissionValues): boolean;
	/** オンなのに動けない（要対応）なら、その説明。 */
	attention?(values: IParadisPermissionValues): string | undefined;
}

function on(values: IParadisPermissionValues, key: string): boolean {
	return values.setting(key) === true;
}

function str(values: IParadisPermissionValues, key: string): string | undefined {
	const value = values.setting(key);
	return typeof value === 'string' ? value : undefined;
}

const KEY = {
	allowActions: 'paradis.agentIde.allowActions',
	actionScope: 'paradis.agentIde.actionScope',
	readOtherSpaces: 'paradis.agentIde.readOtherSpaces',
	allowShell: 'paradis.agentIde.allowShellCommands',
	forceRemoveOwnSpaces: 'paradis.agentIde.forceRemoveOwnSpaces',
	markAgentInput: 'paradis.agentIde.markAgentInput',
	taskBridge: 'paradis.taskBoard.bridge.enabled',
	agentCli: 'paradis.agentCli.enabled',
	hooks: 'paradis.agentHooks.enabled',
	codexTrust: 'paradis.agentHooks.codexTrust',
	trustFolder: 'paradis.workspaceSwitch.trustClaudeFolder',
	claudeMod: 'paradis.agentHooks.claudeMod.enabled',
	codexShare: 'paradis.codexAccounts.shareConversations',
	bots: 'paradis.bots.enabled',
	computerUse: 'paradis.computerUse.enabled',
	computerUseConfirm: 'paradis.computerUse.confirmForegroundInput',
	computerUseReadOnlyApps: 'paradis.computerUse.allowOperatingReadOnlyApps',
	profileAccess: 'paradis.agentBrowser.profileAccess',
	downloads: 'paradis.browser.downloads.enabled',
	extensions: 'paradis.browser.extensions.enabled',
	extensionsWhileShared: 'paradis.browser.extensions.allowWhileShared',
	mobile: 'paradis.mobile.enabled',
	rex: 'paradis.rex.enabled',
	osIncludeMessage: 'paradis.notifications.osIncludeMessage',
	telemetry: 'telemetry.telemetryLevel',
	updateMode: 'update.mode',
	returnTunnel: 'paradis.remote.agentReturnTunnel',
	disableAi: 'chat.disableAIFeatures',
	copilotRemote: 'paradis.remote.copilotAgentHost',
	dictation: 'dictation.enabled',
	keepAlive: 'paradis.terminal.daemon.keepAliveOnClose',
	voiceAgent: 'paradis.voiceAgent.enabled',
	voiceAgentShare: 'paradis.voiceAgent.shareScreenText',
} as const;

/** 行が読み書きする設定キー（変更の通知を拾う範囲）。 */
export const PARADIS_PERMISSION_SETTING_KEYS: readonly string[] = [...Object.values(KEY), PARADIS_PTY_HOST_DAEMON_ENABLED, PARADIS_PTY_DAEMON_LEGACY_ENABLED, 'telemetry.enableTelemetry', 'telemetry.enableCrashReporter'];

/** 設定の領域の節（paradisSettingsDialog.ts の SECTIONS の id）。 */
const SEC = {
	agent: 'psd-sec-agent',
	mobile: 'psd-sec-mobile',
};

/** 補助アプリの macOS の許可が足りないか（確かめていなければ false）。 */
export function paradisComputerUseHelperMissing(values: IParadisPermissionValues): boolean {
	const helper = values.computerUseHelper;
	return helper !== undefined && helper.ok && (!helper.accessibility || !helper.screenRecording);
}

/** 補助アプリそのものが使えない（部品が無い・起動できない など）。確かめていなければ false。 */
export function paradisComputerUseHelperUnavailable(values: IParadisPermissionValues): boolean {
	return values.computerUseHelper !== undefined && !values.computerUseHelper.ok;
}

/** 本体の macOS の権限の状態（macOS でない・読めていないときは unknown）。 */
export function paradisMacState(values: IParadisPermissionValues, id: ParadisMacPermissionId): ParadisMacPermissionState {
	if (id === 'helperAccessibility' || id === 'helperScreenRecording') {
		const helper = values.computerUseHelper;
		if (!helper || !helper.ok) {
			return 'unknown';
		}
		return (id === 'helperAccessibility' ? helper.accessibility : helper.screenRecording) ? 'granted' : 'denied';
	}
	return values.mac?.states[id] ?? 'unknown';
}

/**
 * macOS の権限のうち、使う機能がオンなのに許可が無いもの（要対応）。補助アプリの許可は Computer Use がオンのとき、
 * マイクは音声入力がオンのとき。
 */
export function paradisMacPermissionNeeded(values: IParadisPermissionValues, id: ParadisMacPermissionId): boolean {
	if (paradisMacState(values, id) !== 'denied') {
		return false;
	}
	switch (id) {
		case 'helperAccessibility':
		case 'helperScreenRecording':
			return on(values, KEY.computerUse);
		case 'microphone':
			return values.setting(KEY.dictation) !== false;
		default:
			return false;
	}
}

/** macOS の権限の行の説明。 */
export interface IParadisMacPermissionInfo {
	readonly id: ParadisMacPermissionId;
	readonly owner: 'app' | 'helper';
	readonly label: string;
	/** Para Code での使い道。 */
	readonly use: string;
	/** Electron だけでは読めない（「確認できません」と出す）。 */
	readonly unreadable?: boolean;
}

export function paradisMacPermissionInfos(): readonly IParadisMacPermissionInfo[] {
	const app: Record<ParadisMacAppPermissionId, Omit<IParadisMacPermissionInfo, 'id' | 'owner'>> = {
		fullDiskAccess: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.fda', "フルディスクアクセス"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.fdaUse', "付けると、ターミナルで動くすべてのコマンドとエージェントが、メール・メッセージ・Safari などの保護された場所を読めます。必要なときだけ付けます。"),
		},
		notifications: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.notifications', "通知"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.notificationsUse', "エージェントの許可待ち・完了を OS の通知で知らせます。"),
			unreadable: true,
		},
		microphone: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.microphone', "マイク"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.microphoneUse', "音声入力と、内蔵ブラウザのページが使います。ターミナルで動くコマンドも使えます。"),
		},
		camera: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.camera', "カメラ"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.cameraUse', "内蔵ブラウザのページが使います。"),
		},
		screenRecording: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.screen', "画面収録"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.screenUse', "スクリーンショットと録画、ターミナルで動く撮影のコマンドが使います。許可した後は Para Code の再起動が要ることがあります。"),
		},
		accessibility: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.accessibility', "アクセシビリティ"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.accessibilityUse', "Para Code 本体は使いません。ターミナルで動く UI 操作のコマンドが、本体の許可を使います。"),
		},
		automation: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.automation', "オートメーション"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.automationUse', "ターミナルのコマンドがほかのアプリを操作するとき、相手のアプリごとに macOS が確認します。"),
			unreadable: true,
		},
		inputMonitoring: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.inputMonitoring', "入力監視"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.inputMonitoringUse', "Para Code 本体は使いません。"),
			unreadable: true,
		},
		speechRecognition: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.speech', "音声認識"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.speechUse', "音声入力が使うことがあります。"),
			unreadable: true,
		},
		localNetwork: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.localNetwork', "ローカルネットワーク"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.localNetworkUse', "内蔵ブラウザで同じネットワークの開発サーバーや機器を開くときに使います。"),
			unreadable: true,
		},
		filesAndFolders: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.files', "ファイルとフォルダ"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.filesUse', "ターミナルのコマンドが、デスクトップ・書類・ダウンロード・外部のディスクを読むときに使います。"),
			unreadable: true,
		},
		developerTools: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.devTools', "デベロッパツール"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.devToolsUse', "ターミナルで動くプログラムの、起動のたびの検査を省きます。"),
			unreadable: true,
		},
	};
	const helper: Record<ParadisMacHelperPermissionId, Omit<IParadisMacPermissionInfo, 'id' | 'owner'>> = {
		helperAccessibility: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.helperAccessibility', "アクセシビリティ"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.helperAccessibilityUse', "Computer Use がほかのアプリの画面の構造を読み、クリックや入力をします。"),
		},
		helperScreenRecording: {
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mac.helperScreen', "画面収録"),
			// allow-any-unicode-next-line
			use: localize('paradis.permissions.mac.helperScreenUse', "Computer Use がウィンドウを撮影します。"),
		},
	};
	return [
		...PARADIS_MAC_APP_PERMISSIONS.map(id => ({ id, owner: 'app' as const, ...app[id] })),
		...PARADIS_MAC_HELPER_PERMISSIONS.map(id => ({ id, owner: 'helper' as const, ...helper[id] })),
	];
}

/** 行の定義（種類の順。種類の中は画面の順）。 */
export function paradisPermissionRows(): readonly IParadisPermissionRow[] {
	return [
		// ---- エージェントに許すこと（MCP と para コマンド。para コマンドは MCP と同じ品書きなので可否も同じ） ----
		{
			id: 'allowActions', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.allowActions', "ターミナルとスペースを操作する"),
			control: { kind: 'switch', key: KEY.allowActions },
			can: v => on(v, KEY.allowActions)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.allowActions.on', "ほかのターミナルへの入力、Claude Code / Codex の起動、スペースの作成、作ったターミナルを閉じること")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.allowActions.off', "自分のスペースのターミナルの一覧・画面の読み取り・待機だけ"),
			cannot: v => on(v, KEY.allowActions)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.allowActions.onNo', "作業中・許可待ち・質問中の相手へ Enter を送ること")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.allowActions.offNo', "入力の送信、エージェントの起動、スペースの作成"),
			wide: v => on(v, KEY.allowActions),
		},
		{
			id: 'actionScope', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.actionScope', "入力を送れる範囲"),
			control: {
				kind: 'select', key: KEY.actionScope, choices: [
					// allow-any-unicode-next-line
					{ value: 'space', label: localize('paradis.permissions.actionScope.space', "同じスペースだけ") },
					// allow-any-unicode-next-line
					{ value: 'window', label: localize('paradis.permissions.actionScope.window', "同じウィンドウ全体") },
				],
			},
			can: v => !on(v, KEY.allowActions)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.actionScope.unused', "「ターミナルとスペースを操作する」がオフなので使われません")
				: str(v, KEY.actionScope) === 'window'
					// allow-any-unicode-next-line
					? localize('paradis.permissions.actionScope.windowCan', "同じウィンドウのすべてのターミナルへ送り、読む")
					// allow-any-unicode-next-line
					: localize('paradis.permissions.actionScope.spaceCan', "同じスペースのターミナルへ送る"),
			wide: v => on(v, KEY.allowActions) && str(v, KEY.actionScope) === 'window',
		},
		{
			id: 'readOtherSpaces', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.readOtherSpaces', "別のスペースのターミナルも読む"),
			control: { kind: 'switch', key: KEY.readOtherSpaces },
			can: v => on(v, KEY.readOtherSpaces)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.readOtherSpaces.on', "別のリポジトリのターミナルの画面も読む（表示した秘密が持ち出される危険があります）")
				: on(v, KEY.allowActions) && str(v, KEY.actionScope) === 'window'
					// allow-any-unicode-next-line
					? localize('paradis.permissions.readOtherSpaces.window', "オフでも、入力を送れる範囲が「同じウィンドウ全体」なので、別のスペースの画面も読む")
					// allow-any-unicode-next-line
					: localize('paradis.permissions.readOtherSpaces.off', "自分のスペースと、自分が作ったターミナルだけを読む"),
			wide: v => on(v, KEY.readOtherSpaces),
		},
		{
			id: 'allowShell', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.allowShell', "シェルでコマンドを実行する"),
			control: { kind: 'switch', key: KEY.allowShell },
			can: v => !on(v, KEY.allowActions)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.allowShell.unused', "「ターミナルとスペースを操作する」がオフなので使われません")
				: on(v, KEY.allowShell)
					// allow-any-unicode-next-line
					? localize('paradis.permissions.allowShell.on', "エージェントの動いていないシェルへの Enter、シェルを開く、スペース作成時の setup。サンドボックスの外で、あなたの権限のまま動きます")
					// allow-any-unicode-next-line
					: localize('paradis.permissions.allowShell.off', "シェルへコマンドを送らない"),
			wide: v => on(v, KEY.allowActions) && on(v, KEY.allowShell),
		},
		{
			id: 'taskBridge', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.taskBridge', "タスクボードからエージェントを動かす"),
			control: { kind: 'switch', key: KEY.taskBridge },
			can: v => on(v, KEY.taskBridge)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.taskBridge.on', "Para Code が起動したタスクボードが、エージェントを起動し、質問と許可に答える")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.taskBridge.off', "タスクボードからは動かさない"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.taskBridge.no', "確認を省く引数で起動すること"),
		},
		{
			id: 'agentCli', category: ParadisPermissionCategory.AgentIde, kind: 'setting', experimental: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.agentCli', "para コマンドの手引きと Codex の規則を置く"),
			control: { kind: 'switch', key: KEY.agentCli },
			can: v => on(v, KEY.agentCli)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.agentCli.on', "Codex がサンドボックスの外で para を実行する規則を置く")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.agentCli.off', "para コマンドは手引きなしでも使える（できることは上の設定と同じ）"),
		},
		{
			id: 'agentLimits', category: ParadisPermissionCategory.AgentIde, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.agentLimits', "作れる数と、起動されたエージェント"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.agentLimits.can', "呼び出し元ごとに 5 ターミナル・3 スペースまで作る"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.agentLimits.no', "起動されたエージェントが、さらに起動・作成すること"),
		},
		{
			id: 'markAgentInput', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.markAgentInput', "エージェントが送った文に「別のエージェントから」の印を付ける"),
			control: { kind: 'switch', key: KEY.markAgentInput },
			can: v => v.setting(KEY.markAgentInput) !== false
				// allow-any-unicode-next-line
				? localize('paradis.permissions.markAgentInput.on', "ほかのエージェントへ送った文の先頭に、あなたが打った文ではないことを示す印を付ける")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.markAgentInput.off', "印を付けずに送る。受け取ったエージェントが、別のエージェントからの文をあなたの指示と取り違えるおそれがあります"),
			wide: v => on(v, KEY.allowActions) && v.setting(KEY.markAgentInput) === false,
		},
		{
			id: 'forceRemoveOwnSpaces', category: ParadisPermissionCategory.AgentIde, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.forceRemoveOwnSpaces', "自分で作ったスペースを、変更が残っていても消す"),
			control: { kind: 'switch', key: KEY.forceRemoveOwnSpaces },
			can: v => on(v, KEY.forceRemoveOwnSpaces)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.forceRemoveOwnSpaces.on', "自分で作ったスペースを、未コミットの変更ごと確認なしで消す")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.forceRemoveOwnSpaces.off', "自分で作った、変更の無いスペースだけを確認なしで消す（変更が残っていれば確認します）"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.forceRemoveOwnSpaces.no', "あなたが開いているスペースと、あなたのターミナルがあるスペースを確認なしで消すこと"),
			wide: v => on(v, KEY.allowActions) && on(v, KEY.forceRemoveOwnSpaces),
		},
		{
			id: 'portForward', category: ParadisPermissionCategory.AgentIde, kind: 'confirm',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.portForward', "SSH のポート転送を変える"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.portForward.can', "あなたの承認の後に、転送を足す・止める（手元の受け口は 127.0.0.1 だけ）"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.portForward.no', "承認なしで変えること"),
		},
		{
			id: 'relayApprovals', category: ParadisPermissionCategory.AgentIde, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.relayApprovals', "タスクボードの SSH 中継で覚えた承認"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.relayApprovals.can', "「覚える」を選んだ工程コマンド・push・担当の起動は、聞かずに通す"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.relayApprovals.no', "覚えていないものを聞かずに通すこと"),
		},
		{
			id: 'skills', category: ParadisPermissionCategory.AgentIde, kind: 'view',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.skills', "Claude Code と Codex にスキルを設置"),
			// allow-any-unicode-next-line
			control: { kind: 'command', commandId: 'paradis.agentIde.installSkills', label: localize('paradis.permissions.skills.action', "スキルを設置…") },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.skills.can', "~/.claude/skills と ~/.agents/skills に手引きを置く（場所と上書きは聞きます）"),
		},

		// ---- エージェントの起動と承認 ----
		{
			id: 'hooks', category: ParadisPermissionCategory.Agent, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.hooks', "エージェントに Para Code の hook を入れる"),
			control: { kind: 'switch', key: KEY.hooks },
			can: v => on(v, KEY.hooks)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.hooks.on', "実行中・許可待ち・完了の表示と通知、モバイルからの承認")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.hooks.off', "hook を置かない（状態の表示と通知が弱くなります）"),
		},
		{
			id: 'codexTrust', category: ParadisPermissionCategory.Agent, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.codexTrust', "Codex の hook に信頼を付ける"),
			control: {
				kind: 'select', key: KEY.codexTrust, choices: [
					// allow-any-unicode-next-line
					{ value: 'ask', label: localize('paradis.permissions.codexTrust.ask', "初回に確かめる") },
					// allow-any-unicode-next-line
					{ value: 'auto', label: localize('paradis.permissions.codexTrust.auto', "自動で付ける") },
					// allow-any-unicode-next-line
					{ value: 'off', label: localize('paradis.permissions.codexTrust.off', "付けない") },
				],
			},
			can: v => {
				switch (str(v, KEY.codexTrust)) {
					// allow-any-unicode-next-line
					case 'off': return localize('paradis.permissions.codexTrust.offCan', "信頼を付けない（Codex が hook を使う前に、あなたに確認します）");
					// allow-any-unicode-next-line
					case 'auto': return localize('paradis.permissions.codexTrust.autoCan', "Para Code が置いた hook に、聞かずに信頼を付ける");
					// allow-any-unicode-next-line
					default: return localize('paradis.permissions.codexTrust.askCan', "Para Code が置いた hook に、初回に確かめてから信頼を付ける");
				}
			},
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.codexTrust.no', "ほかの hook に信頼を付けること"),
		},
		{
			id: 'trustFolder', category: ParadisPermissionCategory.Agent, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.trustFolder', "作ったスペースのフォルダを信頼済みにする"),
			control: { kind: 'switch', key: KEY.trustFolder },
			can: v => on(v, KEY.trustFolder)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.trustFolder.on', "Para Code が作った worktree を、Claude Code と Codex の信頼済みに書く")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.trustFolder.off', "信頼済みに書かない（エージェントが初回に聞きます）"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.trustFolder.no', "fork から来た PR のフォルダを信頼済みにすること"),
		},
		{
			id: 'claudeMod', category: ParadisPermissionCategory.Agent, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.claudeMod', "Claude Code の連携 mod"),
			control: { kind: 'switch', key: KEY.claudeMod },
			can: v => on(v, KEY.claudeMod)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.claudeMod.on', "モバイルと PC のチャット欄から、承認・回答・送信をする")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.claudeMod.off', "承認と回答はターミナルのキー入力だけ"),
		},
		{
			id: 'launchMode', category: ParadisPermissionCategory.Agent, kind: 'view',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.launchMode', "起動するときの権限と、モバイルから答えられる時間"),
			control: { kind: 'settings', section: SEC.agent },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.launchMode.can', "エージェントごとに、確認ありで起動するか確認を省くかを選ぶ"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.launchMode.no', "エージェントが、あなたの既定より広い権限で別のエージェントを起動すること"),
		},
		{
			id: 'presetAutoRun', category: ParadisPermissionCategory.Agent, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.presetAutoRun', "スペース作成直後の自動実行を承認したプリセット"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.presetAutoRun.can', "承認したプリセットは、作成直後に聞かずに動く"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.presetAutoRun.no', "承認していないものを自動で動かすこと"),
		},
		{
			id: 'codexShare', category: ParadisPermissionCategory.Agent, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.codexShare', "Codex のアカウント間で会話を共有する"),
			control: { kind: 'switch', key: KEY.codexShare },
			can: v => on(v, KEY.codexShare)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.codexShare.on', "切り替えた 2 つのアカウントの間で会話を再開する（別の組織のアカウントへ会話が送られることがあります）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.codexShare.off', "アカウントをまたいで会話を再開しない"),
			wide: v => on(v, KEY.codexShare),
		},

		// ---- Bot（全体の行。Bot ごとの行は領域が台帳から作る） ----
		{
			id: 'bots', category: ParadisPermissionCategory.Bots, kind: 'setting', experimental: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.bots', "Bot を使う"),
			control: { kind: 'switch', key: KEY.bots },
			can: v => !on(v, KEY.bots)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.bots.off', "Bot は動かない（見回り・定期実行・GitHub の見張りも止まる）")
				: on(v, KEY.allowActions)
					// allow-any-unicode-next-line
					? localize('paradis.permissions.bots.onActions', "Bot が会話・見回り・定期実行で動く。エージェントが Bot を作り、書き換える（権限・削除は確認つき）")
					// allow-any-unicode-next-line
					: localize('paradis.permissions.bots.on', "Bot が会話・見回り・定期実行で動く。エージェントからの Bot の書き換えは「ターミナルとスペースを操作する」がオフなのでできない"),
		},
		{
			id: 'botOutbound', category: ParadisPermissionCategory.Bots, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.botOutbound', "Bot の会話が外へ送るもの"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.botOutbound.can', "会話のペインは、エージェントの権限と、あなたの gh・MCP（Slack など）の範囲で送れます。Para Code は止めません"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.botOutbound.no', "見回りと、絞った段の定期実行は読むだけ（commit・push・投稿をしない）"),
			wide: v => on(v, KEY.bots),
		},
		{
			id: 'botRefused', category: ParadisPermissionCategory.Bots, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.botRefused', "Bot のペインから断る道具"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.botRefused.can', "ターミナルとスペースを読む道具、自分の項目と同じグループの Bot への伝言"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.botRefused.no', "ターミナルへの入力・エージェントの起動・スペースの作成と削除、定期実行の作成、人への質問、Bot の作成と書き換え"),
		},
		{
			id: 'botWake', category: ParadisPermissionCategory.Bots, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.botWake', "Bot を起こす回数の上限"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.botWake.can', "伝言とボードで起こすのは 1 時間 6 回・連鎖 3 段まで。GitHub の見張りが起こすのは 1 日 6 回まで"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.botWake.no', "一時停止中の Bot を起こすこと"),
		},

		// ---- 音声エージェント（試験中） ----
		{
			id: 'voiceAgent', category: ParadisPermissionCategory.VoiceAgent, kind: 'setting', experimental: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.voiceAgent', "音声エージェントを使う"),
			control: { kind: 'switch', key: KEY.voiceAgent },
			can: v => on(v, KEY.voiceAgent)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.voiceAgent.on', "声でエージェントの状況を聞く。選んだ会社（ElevenLabs・Gemini・Anthropic・OpenAI）へ、あなたの API キーで声と文字を送ります")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.voiceAgent.off', "使っていない（画面・ボタン・キーの設定を出さない）"),
			// allow-any-unicode-next-line
			cannot: v => on(v, KEY.voiceAgent) ? localize('paradis.permissions.voiceAgent.no', "マイクの許可が無いときに聞くこと、上限を超えて費用を使うこと") : undefined,
			wide: v => on(v, KEY.voiceAgent),
		},
		{
			id: 'voiceAgentShare', category: ParadisPermissionCategory.VoiceAgent, kind: 'setting', experimental: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.voiceAgentShare', "画面の文字を外部へ送る"),
			control: { kind: 'switch', key: KEY.voiceAgentShare },
			can: v => on(v, KEY.voiceAgentShare)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.voiceAgentShare.on', "ターミナルを読んだ結果（エージェントの画面の文字）を、選んだ LLM の会社へ送る")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.voiceAgentShare.off', "状態（作業中・許可待ちなど）とペインの名前だけを送る"),
			wide: v => on(v, KEY.voiceAgent) && on(v, KEY.voiceAgentShare),
		},
		// ---- Computer Use ----
		{
			id: 'computerUse', category: ParadisPermissionCategory.ComputerUse, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUse', "Computer Use を使う"),
			control: { kind: 'switch', key: KEY.computerUse },
			can: v => !on(v, KEY.computerUse)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.computerUse.off', "ツールを出さない")
				: paradisComputerUseHelperMissing(v) || paradisComputerUseHelperUnavailable(v)
					// allow-any-unicode-next-line
					? localize('paradis.permissions.computerUse.missing', "承認したアプリを読み操作する。ただし今は補助アプリが動けません")
					// allow-any-unicode-next-line
					: localize('paradis.permissions.computerUse.on', "承認したアプリの画面を読み、操作する。あなたの権限で、サンドボックスの外で動きます"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.computerUse.no', "あなたがマウスやキーボードを使っている間に入力を送ること、SSH の接続先からの要求"),
			wide: v => on(v, KEY.computerUse),
			attention: v => !on(v, KEY.computerUse)
				? undefined
				: paradisComputerUseHelperUnavailable(v)
					// allow-any-unicode-next-line
					? localize('paradis.permissions.computerUse.unavailable', "Computer Use はオンですが、部品が使える状態ではありません。「状態を確認…」で理由を確かめます。")
					: paradisComputerUseHelperMissing(v)
						// allow-any-unicode-next-line
						? localize('paradis.permissions.computerUse.attention', "Computer Use の補助アプリに、アクセシビリティか画面収録の許可がありません。「macOS の権限」の節から許可します。")
						: undefined,
		},
		{
			id: 'computerUseConfirm', category: ParadisPermissionCategory.ComputerUse, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUseConfirm', "マウスとキーボードを動かす前に確認する"),
			control: { kind: 'switch', key: KEY.computerUseConfirm },
			can: v => on(v, KEY.computerUseConfirm)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.computerUseConfirm.on', "前面に出して実際のポインタを動かす前に聞く")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.computerUseConfirm.off', "聞かずにポインタとキーボードを動かす"),
			wide: v => on(v, KEY.computerUse) && v.setting(KEY.computerUseConfirm) === false,
		},
		{
			id: 'computerUseReadOnlyApps', category: ParadisPermissionCategory.ComputerUse, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUseReadOnlyApps', "ブラウザ・リモートデスクトップ・取引アプリも操作させる"),
			control: { kind: 'switch', key: KEY.computerUseReadOnlyApps },
			can: v => on(v, KEY.computerUseReadOnlyApps)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.computerUseReadOnlyApps.on', "これらのアプリでも送信・購入・送金を操作する（アプリごとの承認は求めます）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.computerUseReadOnlyApps.off', "これらのアプリは画面を読むだけ"),
			wide: v => on(v, KEY.computerUse) && on(v, KEY.computerUseReadOnlyApps),
		},
		{
			id: 'computerUseApps', category: ParadisPermissionCategory.ComputerUse, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUseApps', "アプリごとの承認"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.computerUseApps.can', "「読み取りのみ」か「操作も」かを、アプリごとに Para Code を終えるまで覚える"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.computerUseApps.no', "承認していないアプリを使うこと"),
		},
		{
			id: 'computerUseFixed', category: ParadisPermissionCategory.ComputerUse, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUseFixed', "常に使わせないアプリと緊急停止"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.computerUseFixed.can', "Esc を 2 回押すと止まり、人の操作でだけ再開する"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.computerUseFixed.no', "パスワードマネージャー・2 段階認証・キーチェーン・Para Code 自身・システム設定・認証のダイアログを使うこと"),
		},
		{
			id: 'computerUseStatus', category: ParadisPermissionCategory.ComputerUse, kind: 'view',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.computerUseStatus', "部品の状態"),
			// allow-any-unicode-next-line
			control: { kind: 'command', commandId: 'paradis.computerUse.showStatus', label: localize('paradis.permissions.computerUseStatus.action', "状態を確認…") },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.computerUseStatus.can', "補助アプリが動くかと、macOS の許可を確かめる"),
		},

		// ---- 内蔵ブラウザ ----
		{
			id: 'browserShare', category: ParadisPermissionCategory.Browser, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.browserShare', "ページの共有とタブの数"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.browserShare.can', "あなたが共有した 50 ページと、エージェントが開いた 50 タブを使う"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.browserShare.no', "共有していないあなたのタブを、承認なしで使うこと"),
		},
		{
			id: 'profileAccess', category: ParadisPermissionCategory.Browser, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.profileAccess', "エージェントにプロファイルを使わせる"),
			control: {
				kind: 'select', key: KEY.profileAccess, choices: [
					// allow-any-unicode-next-line
					{ value: 'ask', label: localize('paradis.permissions.profileAccess.ask', "毎回聞く") },
					// allow-any-unicode-next-line
					{ value: 'remembered', label: localize('paradis.permissions.profileAccess.remembered', "許したものは聞かない") },
					// allow-any-unicode-next-line
					{ value: 'all', label: localize('paradis.permissions.profileAccess.all', "すべて聞かない") },
				],
			},
			can: v => {
				switch (str(v, KEY.profileAccess)) {
					// allow-any-unicode-next-line
					case 'all': return localize('paradis.permissions.profileAccess.allCan', "どのプロファイルも聞かずに開く・切り替える");
					// allow-any-unicode-next-line
					case 'ask': return localize('paradis.permissions.profileAccess.askCan', "ほかのプロファイルを使うたびに、あなたに聞く");
					// allow-any-unicode-next-line
					default: return localize('paradis.permissions.profileAccess.can', "「今後は聞かない」で許したプロファイルを聞かずに使う");
				}
			},
			wide: v => str(v, KEY.profileAccess) === 'all',
		},
		{
			id: 'sitePermissions', category: ParadisPermissionCategory.Browser, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.sitePermissions', "サイトごとの許可とブロック"),
			// allow-any-unicode-next-line
			control: { kind: 'command', commandId: 'paradis.browser.showSitePermissions', label: localize('paradis.permissions.sitePermissions.action', "一覧を開く…") },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.sitePermissions.can', "記録したサイトは、位置情報・カメラ・マイク・通知を聞かずに使う / 断る"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.sitePermissions.no', "エージェントがカメラ・マイク・デバイスを許すこと（断ることはできます）"),
		},
		{
			id: 'downloads', category: ParadisPermissionCategory.Browser, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.downloads', "ダウンロードを確認せずに受け取る"),
			control: { kind: 'switch', key: KEY.downloads },
			can: v => on(v, KEY.downloads)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.downloads.on', "ページのダウンロードを、保存先を聞かずに保存する")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.downloads.off', "保存先を毎回聞く"),
		},

		// ---- ブラウザ拡張機能 ----
		{
			id: 'browserExtensions', category: ParadisPermissionCategory.BrowserExtensions, kind: 'setting', experimental: true, restart: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.browserExtensions', "Chrome 拡張機能を使う"),
			control: { kind: 'switch', key: KEY.extensions },
			can: v => on(v, KEY.extensions)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.browserExtensions.on', "有効にした拡張機能が、あなたのタブで動く")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.browserExtensions.off', "拡張機能は動かない"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.browserExtensions.no', "エージェントのタブと使い捨てのタブで動くこと"),
		},
		{
			id: 'browserExtensionsShared', category: ParadisPermissionCategory.BrowserExtensions, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.browserExtensionsShared', "共有中のタブでも拡張機能の画面を出す"),
			control: { kind: 'switch', key: KEY.extensionsWhileShared },
			can: v => on(v, KEY.extensionsWhileShared)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.browserExtensionsShared.on', "共有中のタブにも候補を出す（エージェントのスクリーンショットに写ります）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.browserExtensionsShared.off', "共有中のタブでは出さない"),
			wide: v => on(v, KEY.extensions) && on(v, KEY.extensionsWhileShared),
		},
		{
			id: 'browserExtensionsLedger', category: ParadisPermissionCategory.BrowserExtensions, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.browserExtensionsLedger', "拡張機能ごとの可否と付与した権限"),
			// allow-any-unicode-next-line
			control: { kind: 'command', commandId: 'paradis.browserExtensions.manage', label: localize('paradis.permissions.browserExtensionsLedger.action', "拡張機能を管理") },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.browserExtensionsLedger.can', "拡張機能ごとの有効・無効、SSH の接続先のページで使うか、デバッガーの接続、任意の権限"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.browserExtensionsLedger.no', "付与していない権限を使うこと"),
		},

		// ---- モバイル・Rex ----
		{
			id: 'mobile', category: ParadisPermissionCategory.Mobile, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mobile', "モバイルアプリからの接続を許可する"),
			control: { kind: 'switch', key: KEY.mobile },
			can: v => on(v, KEY.mobile)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.mobile.on', "ペアリングした端末が、会話と画面を見て入力し、ソース管理で push する（確認つき）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.mobile.off', "リレーへつながない"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.mobile.no', "スペースの外のファイルを見ること、強制 push"),
		},
		{
			id: 'mobileDevices', category: ParadisPermissionCategory.Mobile, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mobileDevices', "ペアリングした端末"),
			control: { kind: 'settings', section: SEC.mobile },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.mobileDevices.can', "載っている端末だけがつながる"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.mobileDevices.no', "解除した端末がつながること"),
		},
		{
			id: 'rex', category: ParadisPermissionCategory.Mobile, kind: 'setting', experimental: true,
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.rex', "Rex のターミナルをモバイルから使う"),
			control: { kind: 'switch', key: KEY.rex },
			can: v => on(v, KEY.rex)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.rex.on', "Rex 連携の節で許可した端末が、Rex のペインを見る・入力する")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.rex.off', "一覧も画面も送らない"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.rex.no', "許可していない端末に見せること"),
		},
		{
			id: 'mobileFixed', category: ParadisPermissionCategory.Mobile, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.mobileFixed', "端末の OS の許可とシミュレータ"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.mobileFixed.can', "カメラと通知は端末の設定アプリで変える。シミュレータは承認の後に 1 ペイン 10 台まで渡す"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.mobileFixed.no', "この PC から端末の許可を変えること"),
		},

		// ---- 通知 ----
		{
			id: 'osIncludeMessage', category: ParadisPermissionCategory.Notifications, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.osIncludeMessage', "通知にエージェントの最後の発言を載せる"),
			control: { kind: 'switch', key: KEY.osIncludeMessage },
			can: v => on(v, KEY.osIncludeMessage)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.osIncludeMessage.on', "発言の冒頭を OS の通知に出す（ロック画面と画面共有にも見えます）")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.osIncludeMessage.off', "発言を通知に出さない"),
		},
		{
			id: 'osNotifications', category: ParadisPermissionCategory.Notifications, kind: 'view',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.osNotifications', "OS の通知とおやすみモード"),
			// allow-any-unicode-next-line
			control: { kind: 'command', commandId: 'paradis.notifications.openSettings', label: localize('paradis.permissions.osNotifications.action', "通知を開く") },
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.osNotifications.can', "許可待ちとレビューを OS の通知で知らせるか、フォーカス中も鳴らすか"),
		},

		// ---- 更新と外への送信 ----
		{
			id: 'telemetry', category: ParadisPermissionCategory.Outbound, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.telemetry', "エラーと使い方の送信"),
			control: {
				kind: 'select', key: KEY.telemetry, choices: [
					// allow-any-unicode-next-line
					{ value: 'off', label: localize('paradis.permissions.telemetry.off', "送らない") },
					// allow-any-unicode-next-line
					{ value: 'crash', label: localize('paradis.permissions.telemetry.crash', "クラッシュだけ") },
					// allow-any-unicode-next-line
					{ value: 'error', label: localize('paradis.permissions.telemetry.error', "エラーまで") },
					// allow-any-unicode-next-line
					{ value: 'all', label: localize('paradis.permissions.telemetry.all', "すべて") },
				],
			},
			can: v => {
				const telemetry = telemetryLevel(v);
				switch (telemetry.stoppedBy) {
					// allow-any-unicode-next-line
					case 'flag': return localize('paradis.permissions.telemetry.flagCan', "起動の引数（--disable-telemetry）で止めているので、設定に関係なく何も送らない");
					// allow-any-unicode-next-line
					case 'crashReporter': return localize('paradis.permissions.telemetry.crashReporterCan', "argv.json か起動の引数でクラッシュの報告を止めているので、設定に関係なく何も送らない");
					// allow-any-unicode-next-line
					case 'development': return localize('paradis.permissions.telemetry.developmentCan', "ソースから起動した開発版なので、何も送らない");
					default: break;
				}
				switch (telemetry.level) {
					// allow-any-unicode-next-line
					case 'off': return localize('paradis.permissions.telemetry.offCan', "何も送らない");
					// allow-any-unicode-next-line
					case 'crash': return localize('paradis.permissions.telemetry.crashCan', "ネイティブのクラッシュだけを送る");
					// allow-any-unicode-next-line
					case 'error': return localize('paradis.permissions.telemetry.errorCan', "クラッシュと JS のエラーを送る");
					// allow-any-unicode-next-line
					default: return localize('paradis.permissions.telemetry.allCan', "エラーに加えて、性能・使用数・セッションを送る");
				}
			},
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.telemetry.no', "モバイルアプリのエラーを止めること（リリース版は常に送ります）"),
			wide: v => telemetryLevel(v).level === 'all',
		},
		{
			id: 'updateMode', category: ParadisPermissionCategory.Outbound, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.updateMode', "更新を確かめて取る"),
			control: {
				kind: 'select', key: KEY.updateMode, choices: [
					// allow-any-unicode-next-line
					{ value: 'none', label: localize('paradis.permissions.updateMode.none', "使わない") },
					// allow-any-unicode-next-line
					{ value: 'manual', label: localize('paradis.permissions.updateMode.manual', "手動") },
					// allow-any-unicode-next-line
					{ value: 'start', label: localize('paradis.permissions.updateMode.start', "起動時だけ") },
					// allow-any-unicode-next-line
					{ value: 'default', label: localize('paradis.permissions.updateMode.default', "自動") },
				],
			},
			can: v => {
				switch (str(v, KEY.updateMode)) {
					// allow-any-unicode-next-line
					case 'none': return localize('paradis.permissions.updateMode.noneCan', "更新を確かめない");
					// allow-any-unicode-next-line
					case 'manual': return localize('paradis.permissions.updateMode.manualCan', "あなたが確かめたときだけ");
					// allow-any-unicode-next-line
					case 'start': return localize('paradis.permissions.updateMode.startCan', "起動したときに確かめる");
					// allow-any-unicode-next-line
					default: return localize('paradis.permissions.updateMode.defaultCan', "自動で確かめて取る（残すターミナルを終える前には聞きます）");
				}
			},
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.updateMode.no', "ステーブルとベータを切り替えること（入れ直しが要ります）"),
		},

		// ---- ファイル ----
		{
			id: 'previewFile', category: ParadisPermissionCategory.Files, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.previewFile', "エージェントがファイルを開いて見せる"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.previewFile.can', "どの絶対パスのファイルも、スペースの外でも開く"),
			wide: () => true,
		},
		{
			id: 'filesFixed', category: ParadisPermissionCategory.Files, kind: 'fixed',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.filesFixed', "資料の引き取りとモバイルのファイル"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.filesFixed.can', "他人の資料は確認の後に引き取る。ワークスペースの外の HTML は配信元へだけ通信する"),
			// allow-any-unicode-next-line
			cannot: () => localize('paradis.permissions.filesFixed.no', "スペースの外の資料を引き取ること、モバイルからスペースの外を見ること"),
		},

		// ---- そのほか ----
		{
			id: 'returnTunnel', category: ParadisPermissionCategory.Other, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.returnTunnel', "SSH の接続先から通知の経路を開く"),
			control: { kind: 'switch', key: KEY.returnTunnel },
			can: v => on(v, KEY.returnTunnel)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.returnTunnel.on', "接続先に hook と MCP を置き、手元への戻りの経路を開く")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.returnTunnel.off', "接続先のエージェントの状態は届かない"),
		},
		{
			id: 'aiFeatures', category: ParadisPermissionCategory.Other, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.aiFeatures', "本家の AI 機能を使う"),
			control: { kind: 'switch', key: KEY.disableAi, inverted: true },
			can: v => v.setting(KEY.disableAi) === true
				// allow-any-unicode-next-line
				? localize('paradis.permissions.aiFeatures.off', "本家のチャットと AI 機能を止める")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.aiFeatures.on', "本家のチャット・Agent Host・コミットメッセージの生成を使う"),
		},
		{
			id: 'copilotRemote', category: ParadisPermissionCategory.Other, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.copilotRemote', "SSH の窓で本家の Copilot エージェントを動かす"),
			control: { kind: 'switch', key: KEY.copilotRemote },
			can: v => on(v, KEY.copilotRemote)
				// allow-any-unicode-next-line
				? localize('paradis.permissions.copilotRemote.on', "本家の AI 機能を使うときだけ、接続先で動かす")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.copilotRemote.off', "接続先では動かさない"),
		},
		{
			id: 'dictation', category: ParadisPermissionCategory.Other, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.dictation', "音声入力"),
			control: { kind: 'switch', key: KEY.dictation },
			can: v => v.setting(KEY.dictation) === false
				// allow-any-unicode-next-line
				? localize('paradis.permissions.dictation.off', "使わない")
				// allow-any-unicode-next-line
				: localize('paradis.permissions.dictation.on', "マイクの音を Para Code 本体が取り込み、この Mac の中で文字にする"),
			attention: v => paradisMacPermissionNeeded(v, 'microphone')
				// allow-any-unicode-next-line
				? localize('paradis.permissions.dictation.attention', "音声入力はオンですが、Para Code にマイクの許可がありません。")
				: undefined,
		},
		{
			id: 'keepAlive', category: ParadisPermissionCategory.Other, kind: 'setting',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.keepAlive', "ウィンドウを閉じてもターミナルを残す"),
			control: {
				kind: 'select', key: KEY.keepAlive, choices: [
					// allow-any-unicode-next-line
					{ value: 'ask', label: localize('paradis.permissions.keepAlive.ask', "閉じるときに聞く") },
					// allow-any-unicode-next-line
					{ value: 'always', label: localize('paradis.permissions.keepAlive.always', "残す") },
					// allow-any-unicode-next-line
					{ value: 'never', label: localize('paradis.permissions.keepAlive.never', "残さない") },
				],
			},
			can: v => {
				if (!paradisLocalPtyHostDaemonEnabled({ getValue: key => v.setting(key) })) {
					// allow-any-unicode-next-line
					return localize('paradis.permissions.keepAlive.noDaemon', "ターミナルの常駐がオフなので、閉じると終わります");
				}
				switch (str(v, KEY.keepAlive)) {
					// allow-any-unicode-next-line
					case 'never': return localize('paradis.permissions.keepAlive.neverCan', "閉じると終わる");
					// allow-any-unicode-next-line
					case 'always': return localize('paradis.permissions.keepAlive.alwaysCan', "聞かずに残し、閉じた後も動き続ける（24 時間どの窓からも開かれなければ終わります）");
					// allow-any-unicode-next-line
					default: return localize('paradis.permissions.keepAlive.askCan', "閉じるときに聞き、残したものは動き続ける（24 時間どの窓からも開かれなければ終わります）");
				}
			},
		},
		{
			id: 'offlineHosts', category: ParadisPermissionCategory.Other, kind: 'ledger',
			// allow-any-unicode-next-line
			label: localize('paradis.permissions.offlineHosts', "「今後確認しない」にしたオフラインの SSH ホスト"),
			// allow-any-unicode-next-line
			can: () => localize('paradis.permissions.offlineHosts.can', "載っているホストは、オフラインでも確認なしで開く"),
		},
	];
}

/** 概要に出す行。macOS の権限の要対応は、それを使う機能の行（Computer Use・音声入力）が持つ。 */
export interface IParadisPermissionOverview {
	/** オンなのに動けないもの。 */
	readonly attentionRows: readonly IParadisPermissionRow[];
	/** 広い許可。 */
	readonly wideRows: readonly IParadisPermissionRow[];
}

export function paradisPermissionOverview(rows: readonly IParadisPermissionRow[], values: IParadisPermissionValues): IParadisPermissionOverview {
	return {
		attentionRows: rows.filter(row => row.attention?.(values) !== undefined),
		wideRows: rows.filter(row => row.wide?.(values) === true),
	};
}
