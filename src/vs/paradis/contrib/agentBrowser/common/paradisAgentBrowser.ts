/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ブラウザページ⇔ターミナル上のエージェントCLI（Claude Code / Codex）紐付け機能の共有定義。
// workbench（browser / electron-browser）と shared process（node）の両方から参照される。

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ParadisBindingAuthorityStableScope } from './paradisBindingAuthority.js';
import type { IParadisCodexApprovalReviewPane } from './paradisCodexApprovalReview.js';
import { paradisParseOwnerLabel } from './paradisCursorOverlay.js';
import type { IBrowserDeviceProfile } from '../../../../platform/browserView/common/browserView.js';
import type { ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';

/**
 * ターミナルのPTY環境へ注入する、ペインを一意に識別するトークンの環境変数名。
 * ターミナル内で起動されたエージェントCLI（およびそのstdio MCP子プロセス）に継承され、
 * MCPサーバーへの Bearer トークンとして使われる。
 */
export const PARADIS_PANE_TOKEN_ENV_VAR = 'PARA_CODE_TERMINAL_PANE_ID';

/**
 * MCPサーバーのポートファイル（絶対パス）を指す環境変数名。
 * stdioシムは毎起動時にこのファイルを読み直して現在のサーバーポートを解決する
 * （shared process再起動によるポート変化への追従）。
 */
export const PARADIS_MCP_PORT_FILE_ENV_VAR = 'PARA_CODE_MCP_PORT_FILE';

/**
 * 音声取込（`/paradis-mcp/mobile-voice`）専用のインスタンススコープのトークン。
 * ターミナルのペインを持たない拡張機能ホスト（およびそこから起動されるCodex等）が、
 * ペイントークンの代わりにこれで音声の宛先を認証する。ペインの所有権は一切与えない。
 */
export const PARADIS_VOICE_TOKEN_ENV_VAR = 'PARA_CODE_VOICE_TOKEN';

/** 再帰せず実Codexを解決するため、ランチャー自身がPATHから除外するディレクトリ。 */
export const PARADIS_CODEX_LAUNCHER_DIR_ENV_VAR = 'PARA_CODE_CODEX_LAUNCHER_DIR';

/**
 * click/hover/drag等のエージェント操作時に、ページ上へ合成マウスカーソルのオーバーレイ演出を
 * 表示するかどうかの設定キー（'paradis' セクション配下）。既定はON。
 *
 * OFFにするとカーソルだけでなく撮影フラッシュも出なくなる（どちらも「エージェントが操作している」
 * ことを見せるための演出なので、まとめて1つのスイッチで切る）。カーソルの片付けだけは
 * OFFでも実行する（ONだった頃に置かれたカーソルが残らないようにするため）。
 */
export const PARADIS_AGENT_BROWSER_SHOW_CURSOR_OVERLAY_SETTING = 'paradis.agentBrowser.showCursorOverlay';
/** 入力・遷移の道具の後に道具の側で待ち、ページの変化を結果に添える（E1。既定は無効）。 */
export const PARADIS_BROWSER_SETTLE_AFTER_ACTION_SETTING = 'paradis.agentBrowser.settleAfterAction';
/** 入力・遷移の道具の結果に、タブ・開いたページ・ダウンロード・ダイアログの状態を添える（I1。既定は無効）。 */
export const PARADIS_BROWSER_REPORT_STATE_SETTING = 'paradis.agentBrowser.reportBrowserState';
/** サイトメモ（E4。既定は無効）。オリジンとスペースの組ごとに、エージェントが残したヒントを次のエージェントへ添える。 */
export const PARADIS_BROWSER_SITE_NOTES_SETTING = 'paradis.agentBrowser.siteNotes';
/** サイトの手順（E3。既定は無効）。決まった画面までの操作を保存し、run_recipe でやり直す。 */
export const PARADIS_BROWSER_SITE_RECIPES_SETTING = 'paradis.agentBrowser.siteRecipes';

/** Windowsランチャー(.cmd/.ps1)が、node.exe の無い環境で本物の `codex` を探すのに使うNode互換実行体（Para Code自身のexe）。 */
export const PARADIS_CODEX_LAUNCHER_NODE_ENV_VAR = 'PARA_CODE_CODEX_LAUNCHER_NODE';

/**
 * CodexランチャーをPTY環境へ追加するための実行時情報。ランチャーは対話の Codex を共有バックグラウンド
 * サーバーから切り離して起動するだけ（ペイン専用 app-server と `--remote` は 2026-10 にやめた）。
 */
export interface IParadisCodexPaneRuntime {
	readonly launcherDirectory: string;
	readonly pathDelimiter: string;
	/** Windowsのみ: node.exe の無い環境で .cmd / .ps1 が本物の `codex` を探すのに使うexeパス。 */
	readonly nodeExecutablePath?: string;
}

/**
 * userDataDir 直下に書き出されるポートファイルのファイル名。
 * 内容: protocolVersion、port、pid、instanceId、serviceStartedAtを持つ
 * restart-safeなowner record（厳密な型はnode層のIParadisMcpPortFileRecord）。
 */
export const PARADIS_MCP_PORT_FILE_NAME = 'paradis-browser-mcp.json';

/**
 * shared process上のMCP+CDPゲートウェイHTTPサーバーが最初に試す固定listenポート。
 * 使用中の場合は動的ポート（0）へフォールバックし、実ポートはポートファイルに書かれる。
 * 将来的にはParadis設定に載せる想定（現状はconst固定）。
 */
export const PARADIS_MCP_DEFAULT_PORT = 47286;

/** shared processで起動済みのMCP+CDPゲートウェイ接続先。 */
export interface IParadisGatewayEndpoint {
	readonly port: number;
}

/** 起動済みゲートウェイの実ポートから、loopback限定のCDP URLを生成する。 */
export function paradisFormatCdpGatewayUrl(port: number): string {
	if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) {
		throw new Error('Invalid Para Browser gateway port');
	}
	return `http://127.0.0.1:${port}/cdp`;
}

/**
 * PTYの既存環境を保持したまま、内部MCPの動的ポート解決に必要な値だけを追加する。
 * ユーザーが明示した未知の環境変数（例: 任意ツール向けの独自CDP URL変数）は上書きしない。
 */
export function paradisCreateTerminalPaneEnvironment(
	existing: Readonly<Record<string, string | null | undefined>> | undefined,
	token: string,
	portFilePath: string,
	codexRuntime?: IParadisCodexPaneRuntime,
): Record<string, string | null | undefined> {
	const environment: Record<string, string | null | undefined> = {
		...existing,
		[PARADIS_PANE_TOKEN_ENV_VAR]: token,
		[PARADIS_MCP_PORT_FILE_ENV_VAR]: portFilePath,
	};
	const nodeExecutablePath = codexRuntime?.nodeExecutablePath ?? '';
	if (codexRuntime === undefined || codexRuntime.launcherDirectory.length === 0 || codexRuntime.pathDelimiter.length === 0) {
		return environment;
	}
	const pathPrefix = `${codexRuntime.launcherDirectory}${codexRuntime.pathDelimiter}`;
	const currentPath = existing?.PATH;
	const currentPathPrefix = existing?.VSCODE_PATH_PREFIX;
	environment.PATH = `${pathPrefix}${typeof currentPath === 'string' ? currentPath : '${env:PATH}'}`;
	environment.VSCODE_PATH_PREFIX = `${pathPrefix}${typeof currentPathPrefix === 'string' ? currentPathPrefix : ''}`;
	environment[PARADIS_CODEX_LAUNCHER_DIR_ENV_VAR] = codexRuntime.launcherDirectory;
	if (nodeExecutablePath.length > 0) {
		environment[PARADIS_CODEX_LAUNCHER_NODE_ENV_VAR] = nodeExecutablePath;
	}
	return environment;
}

/**
 * workbench ⇔ shared process 間のバインディング操作用IPCチャネル名。
 */
export const PARADIS_AGENT_BROWSER_CHANNEL = 'paradisAgentBrowser';

/**
 * electron-main ⇔ shared process 間の「browserView viewId → Chromium DevTools targetId」
 * 解決用IPCチャネル名（CDPゲートウェイのターゲットフィルタが使う）。
 */
export const PARADIS_CDP_TARGET_CHANNEL = 'paradisCdpTarget';

/**
 * エージェントのカーソル演出を renderer へ写すチャネル (electron-main → renderer)。
 *
 * 演出そのものはページの中に描かれるので、ページが見えている限りは何もしなくても写る。
 * 写らないのは「画面に出ていないページ」で、非表示のビューは Chromium がフレームを作らず、
 * カーソルの移動 (CSS transition) も波紋やフラッシュ (Web Animations) も進まない。
 * ブラウザ一覧はそういうページこそ見張る場所なので、座標だけを別便で受け取り、
 * 縮小した映像の上へ読める大きさで描き直す。
 */
export const PARADIS_AGENT_CURSOR_CHANNEL = 'paradisAgentCursor';

/** エージェントのカーソルが動いた・撮った・離れた、の1件。 */
export interface IParadisAgentCursorEvent {
	readonly viewId: string;
	/**
	 * `move` は目標へ滑らせる、`press` はクリックの波紋、`captured` は撮影、
	 * `gone` は演出そのものの取り下げ (共有解除・ユーザーが操作を始めた)。
	 */
	readonly kind: 'move' | 'press' | 'captured' | 'gone' | 'state';
	/**
	 * CSS ビューポートに対する割合 (0..1)。`captured` と `gone` では undefined。
	 *
	 * 正規化は electron-main 側で済ませる。受け側 (別プロセスの一覧ウィンドウ) は、そのページの
	 * ビューポートの大きさも、撮影に使われたディスプレイの倍率も知らないため、生の座標を
	 * 渡すと混在DPIやページのズームで位置がずれる。
	 */
	readonly nx?: number;
	readonly ny?: number;
	/** `move` を滑らせる時間 (ms)。ページ側に出るカーソルと同じ速さで動かすために使う。 */
	readonly durationMs?: number;
	/**
	 * 持ち主（ペイン × タブ）。同じページを 2 つのペインが触ると、カーソルは持ち主ごとに分かれる。
	 * 持ち主の分からない入力（エージェントが自分で繋いだ CDP）では undefined。`gone`・`captured` はページの全部に効く。
	 */
	readonly ownerId?: string;
	/** 名札の名前・CLI の印（C・X）・色（#rrggbb）。 */
	readonly name?: string;
	readonly mark?: string;
	readonly color?: string;
	/** `state` の道具の状態（`ParadisCursorStatus`。`idle` は状態を消す）。 */
	readonly status?: string;
}

/**
 * エージェントが内蔵ブラウザのタブに置いたスクリプト（add_init_script）の本数を、ワークベンチへ流す
 * チャネル（electron-main → renderer）。ワークベンチはタブにバナーを出し、利用者が「外す」を押したら
 * そのタブのスクリプトをすべて外す。
 */
export const PARADIS_AGENT_PAGE_SCRIPTS_CHANNEL = 'paradisAgentPageScripts';

/** あるタブに置かれているスクリプトの本数（0 は無くなった）。 */
export interface IParadisAgentPageScriptsChange {
	readonly viewId: string;
	readonly count: number;
}

/** スクリプトを置いたペインとエージェント（帯と一覧に出す）。 */
export interface IParadisAgentPageScriptOwner {
	/** 名札の名前（`set_cursor_label`、無ければ「Claude」「Codex 2」など）。 */
	readonly name: string;
	/** CLI の印（C・X）。分からなければ空。 */
	readonly mark: string;
	/** 名札の色（#rrggbb）。 */
	readonly color: string;
	/**
	 * ペインの指紋（{@link paradisPaneFingerprint}）。トークンそのものは渡さない。ワークベンチは自分の
	 * ペインのトークンから同じ指紋を作って、ターミナルの番号を引き当てる。
	 */
	readonly pane: string;
}

/** タブに置かれたスクリプト 1 本（利用者に見せる一覧の 1 行）。 */
export interface IParadisAgentPageScriptEntry {
	/** `s1` など。 */
	readonly id: string;
	readonly label: string;
	/** エージェントが名前を付けたか（無ければ `label` は本文の先頭 40 字）。 */
	readonly named: boolean;
	readonly chars: number;
	readonly lines: number;
	/** 置いた時刻（ミリ秒）。 */
	readonly addedAt: number;
	/** 本文の先頭 3 行。 */
	readonly preview: string;
	/** 本文の全文を持っているか（持つ量の上限を越えたら持たない）。 */
	readonly sourceKept: boolean;
	readonly owner?: IParadisAgentPageScriptOwner;
}

/** {@link PARADIS_AGENT_PAGE_SCRIPTS_CHANNEL} の公開面。 */
export interface IParadisAgentPageScriptsSurface {
	readonly onDidChangeInitScripts: Event<IParadisAgentPageScriptsChange>;
	/**
	 * エージェントと共有中のタブ（の viewId）で、ブラウザ拡張のページへの移動を止めた。利用者へ知らせるのに使う
	 * （paradisExtensionNavigationGuard.ts）。
	 */
	readonly onDidBlockExtensionNavigation: Event<string>;
	/** いまスクリプトが置かれているタブと本数。 */
	getInitScriptCounts(): Promise<IParadisAgentPageScriptsChange[]>;
	/** 利用者が外した。そのタブのスクリプトをどのペインのものもすべて外し、外した数を返す。 */
	removeAllInitScripts(viewId: string): Promise<number>;
	/** そのタブのスクリプトの一覧（どのペインのものも。置いた順）。 */
	listInitScripts(viewId: string): Promise<IParadisAgentPageScriptEntry[]>;
	/** 利用者が 1 本外した。外した数（0 か 1）を返す。 */
	removeInitScript(viewId: string, id: string): Promise<number>;
	/** 1 本の本文の全文。外された・持っていないときは undefined。 */
	getInitScriptSource(viewId: string, id: string): Promise<string | undefined>;
}

/** 「中身を見る」で開く読み取り専用の文書の scheme。パスは `/<viewId>/<id>.js`。 */
export const PARADIS_AGENT_PAGE_SCRIPT_SCHEME = 'paradis-agent-script';

/** 読み取り専用の文書の場所。viewId は URI のパスに入れても崩れないよう符号化する。 */
export function paradisAgentPageScriptUri(viewId: string, id: string): URI {
	return URI.from({ scheme: PARADIS_AGENT_PAGE_SCRIPT_SCHEME, path: `/${encodeURIComponent(viewId)}/${id}.js` });
}

/** {@link paradisAgentPageScriptUri} の逆。形が違えば undefined。 */
export function paradisParseAgentPageScriptUri(resource: URI): { readonly viewId: string; readonly id: string } | undefined {
	const match = resource.scheme === PARADIS_AGENT_PAGE_SCRIPT_SCHEME ? /^\/(?<view>[^/]+)\/(?<id>s\d{1,12})\.js$/.exec(resource.path) : null;
	if (!match?.groups) {
		return undefined;
	}
	try {
		return { viewId: decodeURIComponent(match.groups.view), id: match.groups.id };
	} catch {
		return undefined;
	}
}

/** ペインの指紋の長さ（16 進）。 */
const PARADIS_PANE_FINGERPRINT_LENGTH = 16;

/**
 * ペインのトークンから作る指紋。トークンは MCP の Bearer なのでプロセスの外へ出さず、これだけを渡す。
 * shared process と ワークベンチの両方で同じ値になる（同期の SHA-1）。
 */
export function paradisPaneFingerprint(token: string): string {
	const sha = new StringSHA1();
	sha.update(`paradis-pane-fingerprint\0${token}`);
	return sha.digest().slice(0, PARADIS_PANE_FINGERPRINT_LENGTH);
}

/** IPC で受けたペインの指紋を確かめる。 */
export function paradisIsPaneFingerprint(value: unknown): value is string {
	return typeof value === 'string' && new RegExp(`^[0-9a-f]{${PARADIS_PANE_FINGERPRINT_LENGTH}}$`).test(value);
}

/**
 * shared process から受けたスクリプトの持ち主を確かめる。名前・印・色はカーソルの名札と同じ規則で見るが、
 * カーソルの持ち主の `id` は持たない（shared process は名札とペインの指紋だけを送る）。
 */
export function paradisParsePageScriptOwner(value: unknown): IParadisAgentPageScriptOwner | undefined {
	const label = paradisParseOwnerLabel(value);
	const pane = label ? (value as { pane?: unknown }).pane : undefined;
	return label && paradisIsPaneFingerprint(pane) ? { ...label, pane } : undefined;
}

/** {@link PARADIS_AGENT_CURSOR_CHANNEL} の公開面。renderer は購読しかしない。 */
export interface IParadisAgentCursorEvents {
	readonly onDidChangeAgentCursor: Event<IParadisAgentCursorEvent>;
}


/**
 * workbenchウィンドウが shared process の IPCServer へ登録する、ファイルプレビュー
 * オープン用IPCチャネル名。shared process 側（MCPの `preview_file` ツール）が
 * `ipcServer.getChannel(名前, ctxフィルタ)` で「呼び出し元ペインのウィンドウ」だけに
 * ルーティングして呼び出す（逆方向は使わない）。
 */
export const PARADIS_AGENT_PREVIEW_CHANNEL = 'paradisAgentPreview';

/**
 * {@link PARADIS_AGENT_PREVIEW_CHANNEL} の、ペインが属するスペースの手元のフォルダ（絶対パスの配列）を返す
 * メソッド。内蔵 chrome-devtools-mcp の roots（ツールが読み書きしてよい範囲）に使う。引数は `[token]`。
 * 分からないとき・手元のフォルダでないときは空配列。
 */
export const PARADIS_AGENT_PANE_ROOTS_METHOD = 'paneRoots';

/** `previewFile` が開けなかった既知の理由。shared process 側が定型文へ翻訳する。 */
export type ParadisPreviewFileFailure =
	/** スペース切り替えの最中。再試行すれば通る。 */
	| 'switching'
	/** 呼び出し元ペインがまだこのウィンドウの台帳に載っていない（リロード直後の復元中など）。再試行すれば通る。 */
	| 'paneUnresolved'
	/** 呼び出し元ペインのスペースへユーザーが到達できない（実体を失った worktree など）。再試行しても変わらない。 */
	| 'unreachableSpace'
	/** ファイルが無い。 */
	| 'notFound'
	/** フォルダを指している。 */
	| 'isDirectory'
	/** ファイルの情報を読めなかった（権限・接続切れなど）。 */
	| 'unreadable'
	/** エディタで開けなかった。 */
	| 'openFailed';

/**
 * {@link PARADIS_AGENT_PREVIEW_CHANNEL} の `previewFile` 呼び出し結果。
 *
 * renderer 内部の例外やパスが LLM へ漏れないよう、**文字列の理由は一切返さない**。
 * shared process 側が定型文へ翻訳できる構造化された状態だけを返し、失敗の詳細は
 * renderer 側の log に残す。
 */
export type IParadisPreviewFileResult =
	| {
		readonly ok: true;
		/**
		 * 呼び出し元ペインのスペースが画面に出ていなかったため、そのスペースへ戻ったときに
		 * 開くよう予約したことを表す（この時点では何も開いていない）。
		 */
		readonly deferred?: boolean;
		/** deferred のときの予約先スペースの表示名。ユーザーが付けた名前そのままで、均していない。 */
		readonly spaceName?: string;
	}
	| {
		readonly ok: false;
		readonly reason?: ParadisPreviewFileFailure;
	};

/**
 * electron-main のフレーム購読(beginFrameSubscription)が発火する1フレーム
 * （{@link PARADIS_CDP_TARGET_CHANNEL} の `onDidFrame` イベントのペイロード）。
 */
export interface IParadisCdpFrameEvent {
	readonly targetId: string;
	/** base64エンコード済みJPEG。 */
	readonly data: string;
	/** フレームのピクセル寸法（アスペクト比・タップ座標の正規化用）。 */
	readonly w: number;
	readonly h: number;
}

/**
 * shared process から見た electron-main のフレーム購読プロキシ
 * （`ProxyChannel.toService` で {@link PARADIS_CDP_TARGET_CHANNEL} に接続する）。
 */
export interface IParadisCdpFrameSubscription {
	readonly onDidFrame: Event<IParadisCdpFrameEvent>;
	/** エージェントのカーソルの写し（モバイルの画面共有の上に描く。q.html Q276 A）。 */
	readonly onDidChangeAgentCursor: Event<IParadisAgentCursorEvent>;
	/** 購読開始。対象が見つからない場合は false（呼び出し側はポーリングに留まる）。 */
	startFrameSubscription(targetId: string): Promise<boolean>;
	stopFrameSubscription(targetId: string): Promise<void>;
	/** targetIdを所有するworkbench window ID。対象が既に閉じられていればnull。 */
	resolveTargetWindowId(targetId: string): Promise<number | null>;
	/**
	 * browserView の viewId → DevTools の targetId。ビューが無ければ null。モバイルのブラウザの一覧を
	 * スペースで絞る（browser.space.v1）ために、Renderer が送るスペースの台帳（viewId 単位）を引く。
	 */
	resolveTargetId(viewId: string): Promise<string | null>;
	/**
	 * アプリ本体の remote-debugging ポート。ビュー固有の権威ではなくプロセス全体の事実なので、
	 * ミラー用のこの面からも読めてよい（同じチャネルが両方を提供している）。
	 * モバイルのブラウザミラーは WebSocket を直接張るため、ここが無いと冷スタートで
	 * `DevToolsActivePort` の嘘を掴んだままになる。確定できなければ null。
	 */
	resolveUpstreamPort(): Promise<number | null>;
	/**
	 * WebRTCミラー用: 次の1回の getDisplayMedia が指定targetIdのWebContentsView単体を
	 * キャプチャするよう electron-main を arm する（one-shot、TTL付き）。
	 * モバイルの webrtc-offer 受信時に shared process から呼ぶ。`windowId` は getDisplayMedia を呼ぶ
	 * workbench ウィンドウ、`requestId` は要求（offer のセッション）の識別子で、予約はこの組ごとに持つ。
	 */
	armMirrorCapture(targetId: string, windowId?: number, requestId?: string): Promise<void>;
	/** 写しの準備をやめた要求（offer を renderer へ渡さなかった）の予約を取り消す。 */
	disarmMirrorCapture(windowId: number | undefined, requestId: string): Promise<void>;
}

/**
 * バインド済み共有ページの「ペイントークン ⇔ CDP targetId」対応を読むための最小
 * インターフェース。実体は ParadisAgentBrowserService。モバイルリレーのブラウザミラーが
 * targets 応答に「どのページがどのエージェントペインと共有中か」を添えるために使う
 * （同一 shared process 内の直接参照。sharedProcessMain.ts が生成順に依存注入する）。
 */
export interface IParadisSharedPageBindings {
	listBoundCdpTargets(): Promise<{ token: string; targetId: string }[]>;
	/**
	 * PC側でペインが確認済み（既読）になった際に、そのペイントークンで発火する。
	 * モバイルリレーがこれを購読し、対応する通知をモバイル側の履歴からも消す
	 * （dismissed-token、notify チャネル）。
	 */
	readonly onDidAcknowledgePane: Event<string>;
}

/**
 * CDPゲートウェイ経由のスクリーンショット委譲リクエスト
 * （shared process → electron-main、{@link PARADIS_CDP_TARGET_CHANNEL} の
 * `captureExactViewScreenshot` メソッド引数）。
 * upstream の `IBrowserViewCaptureScreenshotOptions`（vs/platform/browserView/common/browserView.ts）
 * のサブセット。CDP `Page.captureScreenshot` のパラメータから
 * paradisCdpFilterProxy.ts がマッピングして生成する。
 */
export interface IParadisCdpScreenshotOptions {
	readonly format?: 'jpeg' | 'png';
	/** JPEG品質（0-100、formatが'jpeg'のときのみ）。 */
	readonly quality?: number;
	/** CDP `clip` 由来のページ内矩形（CSSピクセル）。 */
	readonly pageRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
	/** `pageRect`をドキュメント座標としてビューポート外までCDP captureする。 */
	readonly captureBeyondViewport?: boolean;
	/** CDP `captureBeyondViewport`（clipなし）由来のフルページ指定。 */
	readonly fullPage?: boolean;
	/**
	 * 縮めて描いているタブの見えている範囲・範囲指定の撮影を、ページの座標で描き直して撮る（道具の `sharp`）。
	 * 小さい字も読めるが、撮る間にページへ resize が届く。既定（false）は縮めた面を写して CSS の大きさへ揃える。
	 */
	readonly sharp?: boolean;
}

/** IPCへ公開するexact BrowserView descriptor各文字列の上限。 */
export const PARADIS_EXACT_VIEW_ID_MAX_LENGTH = 512;
export const PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH = 512;
export const PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH = 200;

/**
 * Electron Mainが特定のBrowserView実体へ発行する、copy-ownedなexact descriptor。
 * viewIdが再利用されてもviewLeaseが異なるため、旧bindingを新しいviewへ流用できない。
 */
export interface IParadisExactBrowserViewDescriptor {
	readonly windowId: number;
	readonly viewId: string;
	readonly targetId: string;
	readonly viewLease: string;
}

/**
 * shared processからElectron Mainへ呼ぶexact BrowserView操作。
 * モバイルミラー専用のIParadisCdpFrameSubscriptionとは意図的に分離する。
 */
/** {@link IParadisCdpExactViewService.applyExactViewEmulation} の結果。 */
export interface IParadisExactViewEmulationResult {
	readonly handled: true;
	/** 変える前の device。device が無かった（エディタに合わせていた）ときは null。 */
	readonly previous: IBrowserDeviceProfile | null;
	/** 変えたか（clear で戻すものが無かった・setVisibleSize は false）。 */
	readonly changed: boolean;
}

export interface IParadisCdpExactViewService {
	resolveExactViewDescriptor(windowId: unknown, viewId: unknown): Promise<IParadisExactBrowserViewDescriptor | null>;
	/**
	 * そのタブを開いた元のタブの viewId（target=_blank・window.open・Ctrl/Cmd/中クリック・右クリックの
	 * 「新しいタブで開く」で開いたタブ）。そのウィンドウのタブでない・元のタブが分からなければ null。
	 */
	getOpenerViewId(windowId: unknown, viewId: unknown): Promise<string | null>;
	isExactViewVisible(descriptor: unknown): Promise<boolean | null>;
	/**
	 * タブの人の確認（Cloudflare の確認ページ・Turnstile）の様子（paradisBrowserHumanCheck.ts の
	 * `ParadisHumanCheckObservation`。見られなければ `unknown`）。ビューが無ければ null。`alreadyReported` が true なら
	 * 待たずに 1 回だけ見る。
	 */
	detectExactViewHumanCheck(descriptor: unknown, alreadyReported: unknown): Promise<unknown>;
	captureExactViewScreenshot(descriptor: unknown, options: unknown): Promise<string | null>;
	setExactViewBackgroundThrottling(descriptor: unknown, enabled: unknown): Promise<boolean>;
	/**
	 * エージェントが CDP で送った大きさの命令（`Emulation.setDeviceMetricsOverride` など。
	 * paradisBrowserViewportCdp.ts）を、upstream の Device Emulation の状態へ畳み込む。`owner` は CDP の
	 * 接続ごとの識別子（切れたときに戻すため）。扱えたら `handled: true` と、変える前の device（chip の「何から」）を
	 * 返す（中継は Chromium へ流さずに成功を返す）。扱えなければ false。
	 */
	applyExactViewEmulation(descriptor: unknown, owner: unknown, method: unknown, params: unknown): Promise<IParadisExactViewEmulationResult | false>;
	/** CDP の接続が切れた。その接続が命令で付けた大きさを、付ける前へ戻す（その後に変わっていなければ）。 */
	releaseExactViewEmulation(descriptor: unknown, owner: unknown): Promise<void>;
	/**
	 * `pacing`（省略可、`IParadisCursorPacing`）は、カーソルの演出のために待ってよいかの指示。
	 * 省略すると今までどおり、移動のたびにカーソルが着くまで待つ。
	 */
	dispatchExactViewInput(descriptor: unknown, method: unknown, paramsJson: unknown, pacing?: unknown): Promise<IParadisCdpInputDispatchResult>;
	/**
	 * CDP へ素通しする撮影（WebP）の前に呼ぶ。見えているビューならカーソルの演出を隠してから true を返す。
	 * 見えていなければ何もせず false、ビューが無ければ null（`isExactViewVisible` と同じ）。true を返したら
	 * 撮影の成否に関わらず必ず {@link endExactViewRawCapture} を呼ぶ。
	 */
	beginExactViewRawCapture(descriptor: unknown): Promise<boolean | null>;
	/** {@link beginExactViewRawCapture} で隠したカーソルを戻す。撮れたときだけ撮影の知らせを出す。 */
	endExactViewRawCapture(descriptor: unknown, captured: unknown): Promise<void>;
	/** 道具の状態（`IParadisCursorStatusNote`）をエージェントのカーソルの名札に出す。 */
	noteExactViewCursorStatus(descriptor: unknown, note: unknown): Promise<void>;
	/** 診断の印（paradisBrowserDiagnosticNote.ts）。main の Sentry のパンくずとまとめのイベントへ流す。 */
	noteExactViewDiagnostic(descriptor: unknown, note: unknown): Promise<void>;
	/**
	 * アプリ本体の remote-debugging ポート。electron-main が起動直後に確定させた値で、
	 * `DevToolsActivePort` が他インスタンスに上書きされていても正しい。確定できなければ null。
	 */
	resolveUpstreamPort(): Promise<number | null>;
}

export const PARADIS_CDP_INPUT_MAX_PARAMS_BYTES = 1024 * 1024;
const PARADIS_CDP_INPUT_MAX_IDENTIFIER_LENGTH = 128;
const PARADIS_CDP_INPUT_MAX_TOUCH_POINTS = 32;
const PARADIS_CDP_INPUT_MAX_DRAG_ITEMS = 64;
const PARADIS_CDP_INPUT_MAX_COMMANDS = 32;
const PARADIS_CDP_INPUT_MAX_RESULT_MESSAGE_LENGTH = 1024;

export const PARADIS_CDP_INPUT_METHODS = Object.freeze([
	'Input.dispatchKeyEvent',
	'Input.insertText',
	'Input.imeSetComposition',
	'Input.dispatchMouseEvent',
	'Input.dispatchTouchEvent',
	'Input.dispatchDragEvent',
] as const);

export type ParadisCdpInputMethod = typeof PARADIS_CDP_INPUT_METHODS[number];

export interface IParadisCdpInputCommand {
	readonly method: ParadisCdpInputMethod;
	readonly params: Readonly<Record<string, unknown>>;
}

export type IParadisCdpInputDispatchResult =
	/** `cursorWaitMs`: 配送の前にカーソルの演出のために待った時間（待たなければ無い）。 */
	| { readonly status: 'success'; readonly result: unknown; readonly cursorWaitMs?: number }
	| { readonly status: 'retryable'; readonly message: string }
	| { readonly status: 'outcome-unknown'; readonly message: string };

function paradisIsExactRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function paradisHasExactKeys(value: Readonly<Record<string, unknown>>, required: readonly string[], optional: readonly string[] = []): boolean {
	const keys = Reflect.ownKeys(value);
	return required.every(key => Object.hasOwn(value, key))
		&& keys.every(key => typeof key === 'string' && (required.includes(key) || optional.includes(key)));
}

function paradisIsBoundedNonEmptyString(value: unknown, maximumLength: number): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= maximumLength;
}

function paradisIsBoundedString(value: unknown, maximumLength = PARADIS_CDP_INPUT_MAX_PARAMS_BYTES): value is string {
	return typeof value === 'string' && value.length <= maximumLength;
}

function paradisIsFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function paradisIsIntegerInRange(value: unknown, minimum: number, maximum: number): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function paradisIsBoolean(value: unknown): value is boolean {
	return typeof value === 'boolean';
}

function paradisValidateOptionalFields(
	value: Readonly<Record<string, unknown>>,
	validators: Readonly<Record<string, (candidate: unknown) => boolean>>,
): boolean {
	return Object.entries(validators).every(([key, validate]) => !Object.hasOwn(value, key) || validate(value[key]));
}

function paradisValidateCdpInputModifiers(value: unknown): boolean {
	return paradisIsIntegerInRange(value, 0, 15);
}

function paradisValidateCdpInputTimestamp(value: unknown): boolean {
	return paradisIsFiniteNumber(value) && value >= 0;
}

function paradisValidateCdpKeyEvent(value: Readonly<Record<string, unknown>>): boolean {
	if (!paradisHasExactKeys(value, ['type', 'key', 'code'], [
		'modifiers', 'timestamp', 'text', 'unmodifiedText', 'windowsVirtualKeyCode', 'nativeVirtualKeyCode',
		'autoRepeat', 'isKeypad', 'isSystemKey', 'location', 'commands',
	])) {
		return false;
	}
	if (!['keyDown', 'keyUp', 'rawKeyDown', 'char'].includes(value.type as string)
		|| !paradisIsBoundedString(value.key, PARADIS_CDP_INPUT_MAX_IDENTIFIER_LENGTH)
		|| !paradisIsBoundedString(value.code, PARADIS_CDP_INPUT_MAX_IDENTIFIER_LENGTH)) {
		return false;
	}
	return paradisValidateOptionalFields(value, {
		modifiers: paradisValidateCdpInputModifiers,
		timestamp: paradisValidateCdpInputTimestamp,
		text: candidate => paradisIsBoundedString(candidate),
		unmodifiedText: candidate => paradisIsBoundedString(candidate),
		windowsVirtualKeyCode: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
		nativeVirtualKeyCode: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
		autoRepeat: paradisIsBoolean,
		isKeypad: paradisIsBoolean,
		isSystemKey: paradisIsBoolean,
		location: candidate => paradisIsIntegerInRange(candidate, 0, 3),
		commands: candidate => Array.isArray(candidate)
			&& candidate.length <= PARADIS_CDP_INPUT_MAX_COMMANDS
			&& candidate.every(command => paradisIsBoundedString(command, PARADIS_CDP_INPUT_MAX_IDENTIFIER_LENGTH)),
	});
}

function paradisValidateCdpImeComposition(value: Readonly<Record<string, unknown>>): boolean {
	if (!paradisHasExactKeys(value, ['text', 'selectionStart', 'selectionEnd'], ['replacementStart', 'replacementEnd'])
		|| !paradisIsBoundedString(value.text)
		|| !paradisIsIntegerInRange(value.selectionStart, 0, 0x7fffffff)
		|| !paradisIsIntegerInRange(value.selectionEnd, 0, 0x7fffffff)) {
		return false;
	}
	return paradisValidateOptionalFields(value, {
		replacementStart: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
		replacementEnd: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
	});
}

const paradisPointerOptionalValidators: Readonly<Record<string, (candidate: unknown) => boolean>> = {
	modifiers: paradisValidateCdpInputModifiers,
	timestamp: paradisValidateCdpInputTimestamp,
	button: candidate => typeof candidate === 'string' && ['none', 'left', 'middle', 'right', 'back', 'forward'].includes(candidate),
	buttons: candidate => paradisIsIntegerInRange(candidate, 0, 31),
	clickCount: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
	force: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0 && candidate <= 1,
	tangentialPressure: candidate => paradisIsFiniteNumber(candidate) && candidate >= -1 && candidate <= 1,
	tiltX: candidate => paradisIsFiniteNumber(candidate) && candidate >= -90 && candidate <= 90,
	tiltY: candidate => paradisIsFiniteNumber(candidate) && candidate >= -90 && candidate <= 90,
	twist: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0 && candidate <= 359,
	deltaX: paradisIsFiniteNumber,
	deltaY: paradisIsFiniteNumber,
	pointerType: candidate => candidate === 'mouse' || candidate === 'pen',
};

function paradisValidateCdpMouseEvent(value: Readonly<Record<string, unknown>>): boolean {
	if (!paradisHasExactKeys(value, ['type', 'x', 'y'], Object.keys(paradisPointerOptionalValidators))
		|| !['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'].includes(value.type as string)
		|| !paradisIsFiniteNumber(value.x)
		|| !paradisIsFiniteNumber(value.y)) {
		return false;
	}
	return paradisValidateOptionalFields(value, paradisPointerOptionalValidators);
}

function paradisValidateCdpTouchPoint(value: unknown): boolean {
	if (!paradisIsExactRecord(value)
		|| !paradisHasExactKeys(value, ['x', 'y'], ['radiusX', 'radiusY', 'rotationAngle', 'force', 'tangentialPressure', 'tiltX', 'tiltY', 'twist', 'id'])
		|| !paradisIsFiniteNumber(value.x)
		|| !paradisIsFiniteNumber(value.y)) {
		return false;
	}
	return paradisValidateOptionalFields(value, {
		radiusX: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0,
		radiusY: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0,
		rotationAngle: paradisIsFiniteNumber,
		force: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0 && candidate <= 1,
		tangentialPressure: candidate => paradisIsFiniteNumber(candidate) && candidate >= -1 && candidate <= 1,
		tiltX: candidate => paradisIsFiniteNumber(candidate) && candidate >= -90 && candidate <= 90,
		tiltY: candidate => paradisIsFiniteNumber(candidate) && candidate >= -90 && candidate <= 90,
		twist: candidate => paradisIsFiniteNumber(candidate) && candidate >= 0 && candidate <= 359,
		id: candidate => paradisIsIntegerInRange(candidate, 0, 0x7fffffff),
	});
}

function paradisValidateCdpTouchEvent(value: Readonly<Record<string, unknown>>): boolean {
	if (!paradisHasExactKeys(value, ['type', 'touchPoints'], ['modifiers', 'timestamp'])
		|| !['touchStart', 'touchEnd', 'touchMove', 'touchCancel'].includes(value.type as string)
		|| !Array.isArray(value.touchPoints)
		|| value.touchPoints.length > PARADIS_CDP_INPUT_MAX_TOUCH_POINTS
		|| ((value.type === 'touchStart' || value.type === 'touchMove') && value.touchPoints.length === 0)
		|| !value.touchPoints.every(paradisValidateCdpTouchPoint)) {
		return false;
	}
	return paradisValidateOptionalFields(value, {
		modifiers: paradisValidateCdpInputModifiers,
		timestamp: paradisValidateCdpInputTimestamp,
	});
}

function paradisValidateCdpDragItem(value: unknown): boolean {
	return paradisIsExactRecord(value)
		&& paradisHasExactKeys(value, ['mimeType', 'data'], ['title', 'baseURL'])
		&& paradisIsBoundedString(value.mimeType, PARADIS_CDP_INPUT_MAX_IDENTIFIER_LENGTH)
		&& paradisIsBoundedString(value.data)
		&& paradisValidateOptionalFields(value, {
			title: candidate => paradisIsBoundedString(candidate),
			baseURL: candidate => paradisIsBoundedString(candidate),
		});
}

function paradisValidateCdpDragData(value: unknown): boolean {
	if (!paradisIsExactRecord(value)
		|| !paradisHasExactKeys(value, ['items', 'dragOperationsMask'], ['files'])
		|| !Array.isArray(value.items)
		|| value.items.length > PARADIS_CDP_INPUT_MAX_DRAG_ITEMS
		|| !value.items.every(paradisValidateCdpDragItem)
		|| !paradisIsIntegerInRange(value.dragOperationsMask, 0, 0x7fffffff)) {
		return false;
	}
	return !Object.hasOwn(value, 'files')
		|| (Array.isArray(value.files)
			&& value.files.length <= PARADIS_CDP_INPUT_MAX_DRAG_ITEMS
			&& value.files.every(file => paradisIsBoundedString(file)));
}

function paradisValidateCdpDragEvent(value: Readonly<Record<string, unknown>>): boolean {
	return paradisHasExactKeys(value, ['type', 'x', 'y', 'data'], ['modifiers'])
		&& typeof value.type === 'string'
		&& ['dragEnter', 'dragOver', 'drop', 'dragCancel'].includes(value.type)
		&& paradisIsFiniteNumber(value.x)
		&& paradisIsFiniteNumber(value.y)
		&& paradisValidateCdpDragData(value.data)
		&& paradisValidateOptionalFields(value, { modifiers: paradisValidateCdpInputModifiers });
}

function paradisDeepFreeze<T>(value: T): T {
	if ((typeof value !== 'object' && typeof value !== 'function') || value === null || Object.isFrozen(value)) {
		return value;
	}
	for (const key of Reflect.ownKeys(value)) {
		paradisDeepFreeze(Reflect.get(value as object, key));
	}
	return Object.freeze(value);
}

/** Strict, non-throwing parser for the only CDP input commands that can use focusless Main dispatch. */
export function paradisParseCdpInputCommand(methodValue: unknown, paramsJsonValue: unknown): IParadisCdpInputCommand | undefined {
	try {
		if (typeof methodValue !== 'string'
			|| !(PARADIS_CDP_INPUT_METHODS as readonly string[]).includes(methodValue)
			|| typeof paramsJsonValue !== 'string'
			|| VSBuffer.fromString(paramsJsonValue).byteLength > PARADIS_CDP_INPUT_MAX_PARAMS_BYTES) {
			return undefined;
		}
		const params: unknown = JSON.parse(paramsJsonValue);
		if (!paradisIsExactRecord(params)) {
			return undefined;
		}
		const valid = (() => {
			switch (methodValue as ParadisCdpInputMethod) {
				case 'Input.dispatchKeyEvent': return paradisValidateCdpKeyEvent(params);
				case 'Input.insertText': return paradisHasExactKeys(params, ['text']) && paradisIsBoundedString(params.text);
				case 'Input.imeSetComposition': return paradisValidateCdpImeComposition(params);
				case 'Input.dispatchMouseEvent': return paradisValidateCdpMouseEvent(params);
				case 'Input.dispatchTouchEvent': return paradisValidateCdpTouchEvent(params);
				case 'Input.dispatchDragEvent': return paradisValidateCdpDragEvent(params);
			}
		})();
		return valid
			? Object.freeze({ method: methodValue as ParadisCdpInputMethod, params: paradisDeepFreeze(params) })
			: undefined;
	} catch {
		return undefined;
	}
}

/** Strict, copy-owning parser for the Main input IPC result. */
export function paradisParseCdpInputDispatchResult(value: unknown): IParadisCdpInputDispatchResult | undefined {
	try {
		if (!paradisIsExactRecord(value) || typeof value.status !== 'string') {
			return undefined;
		}
		if (value.status === 'success') {
			if (!paradisHasExactKeys(value, ['status', 'result'], ['cursorWaitMs'])) {
				return undefined;
			}
			const cursorWaitMs = value.cursorWaitMs;
			if (cursorWaitMs !== undefined && (typeof cursorWaitMs !== 'number' || !Number.isFinite(cursorWaitMs) || cursorWaitMs < 0)) {
				return undefined;
			}
			const json = JSON.stringify(value.result);
			if (json === undefined || VSBuffer.fromString(json).byteLength > PARADIS_CDP_INPUT_MAX_PARAMS_BYTES) {
				return undefined;
			}
			return Object.freeze({ status: 'success', result: paradisDeepFreeze(JSON.parse(json)), ...(cursorWaitMs !== undefined ? { cursorWaitMs } : {}) });
		}
		if (value.status !== 'retryable' && value.status !== 'outcome-unknown') {
			return undefined;
		}
		if (!paradisHasExactKeys(value, ['status', 'message'])
			|| typeof value.message !== 'string'
			|| value.message.length === 0
			|| value.message.length > PARADIS_CDP_INPUT_MAX_RESULT_MESSAGE_LENGTH) {
			return undefined;
		}
		const prefix = value.status === 'retryable' ? 'PARA_BROWSER_RETRYABLE:' : 'PARA_BROWSER_OUTCOME_UNKNOWN:';
		return value.message.startsWith(prefix)
			? Object.freeze({ status: value.status, message: value.message }) as IParadisCdpInputDispatchResult
			: undefined;
	} catch {
		return undefined;
	}
}

/** Strict, non-coercing parser for an exact BrowserView owner window ID. */
export function paradisParseExactBrowserViewWindowId(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Strict, non-coercing parser for an exact BrowserView resolver view ID. */
export function paradisParseExactBrowserViewId(value: unknown): string | undefined {
	return paradisIsBoundedNonEmptyString(value, PARADIS_EXACT_VIEW_ID_MAX_LENGTH) ? value : undefined;
}

/**
 * Identity of one concrete BrowserView, for ledgers that must fold duplicate descriptors.
 *
 * Every field participates: the same page shared with several panes yields identical descriptors
 * and must collapse to one entry, while a recreated view (new lease or target) must never be
 * mistaken for the old one. Ledgers that track the same views in parallel have to agree on this,
 * so they share this one definition rather than each rolling their own.
 */
export function paradisExactViewKey(descriptor: IParadisExactBrowserViewDescriptor): string {
	return JSON.stringify([descriptor.windowId, descriptor.viewId, descriptor.targetId, descriptor.viewLease]);
}

/** Strict, non-throwing and copy-owning parser for exact BrowserView descriptors. */
export function paradisParseExactBrowserViewDescriptor(value: unknown): IParadisExactBrowserViewDescriptor | undefined {
	try {
		return paradisParseExactBrowserViewDescriptorUnsafe(value);
	} catch {
		return undefined;
	}
}

function paradisParseExactBrowserViewDescriptorUnsafe(value: unknown): IParadisExactBrowserViewDescriptor | undefined {
	if (!paradisIsExactRecord(value)
		|| !paradisHasExactKeys(value, ['windowId', 'viewId', 'targetId', 'viewLease'])) {
		return undefined;
	}
	const windowIdValue = value.windowId;
	const viewIdValue = value.viewId;
	const targetId = value.targetId;
	const viewLease = value.viewLease;
	const windowId = paradisParseExactBrowserViewWindowId(windowIdValue);
	const viewId = paradisParseExactBrowserViewId(viewIdValue);
	if (windowId === undefined
		|| viewId === undefined
		|| !paradisIsBoundedNonEmptyString(targetId, PARADIS_EXACT_VIEW_TARGET_ID_MAX_LENGTH)
		|| !paradisIsBoundedNonEmptyString(viewLease, PARADIS_EXACT_VIEW_LEASE_MAX_LENGTH)) {
		return undefined;
	}
	return Object.freeze({ windowId, viewId, targetId, viewLease });
}

const PARADIS_CDP_SCREENSHOT_MAX_EDGE = 8_192;
const PARADIS_CDP_SCREENSHOT_MAX_PIXELS = 16 * 1024 * 1024;

/** Strict, non-throwing and deeply copy-owning parser for exact screenshot options. */
export function paradisParseExactCdpScreenshotOptions(value: unknown): IParadisCdpScreenshotOptions | undefined {
	try {
		return paradisParseExactCdpScreenshotOptionsUnsafe(value);
	} catch {
		return undefined;
	}
}

function paradisParseExactCdpScreenshotOptionsUnsafe(value: unknown): IParadisCdpScreenshotOptions | undefined {
	if (!paradisIsExactRecord(value)
		|| !paradisHasExactKeys(value, [], ['format', 'quality', 'pageRect', 'captureBeyondViewport', 'fullPage', 'sharp'])) {
		return undefined;
	}
	const hasFormat = Object.hasOwn(value, 'format');
	const hasQuality = Object.hasOwn(value, 'quality');
	const hasPageRect = Object.hasOwn(value, 'pageRect');
	const hasCaptureBeyondViewport = Object.hasOwn(value, 'captureBeyondViewport');
	const hasFullPage = Object.hasOwn(value, 'fullPage');
	const hasSharp = Object.hasOwn(value, 'sharp');
	const format = hasFormat ? value.format : undefined;
	const quality = hasQuality ? value.quality : undefined;
	const pageRectValue = hasPageRect ? value.pageRect : undefined;
	const captureBeyondViewport = hasCaptureBeyondViewport ? value.captureBeyondViewport : undefined;
	const fullPage = hasFullPage ? value.fullPage : undefined;
	const sharp = hasSharp ? value.sharp : undefined;
	if (hasFormat && format !== 'jpeg' && format !== 'png') {
		return undefined;
	}
	if (hasQuality
		&& (typeof quality !== 'number' || !Number.isInteger(quality) || quality < 0 || quality > 100)) {
		return undefined;
	}
	if (hasCaptureBeyondViewport && typeof captureBeyondViewport !== 'boolean') {
		return undefined;
	}
	if (hasFullPage && typeof fullPage !== 'boolean') {
		return undefined;
	}
	if (hasSharp && typeof sharp !== 'boolean') {
		return undefined;
	}

	let pageRect: IParadisCdpScreenshotOptions['pageRect'];
	if (hasPageRect) {
		if (!paradisIsExactRecord(pageRectValue)
			|| !paradisHasExactKeys(pageRectValue, ['x', 'y', 'width', 'height'])) {
			return undefined;
		}
		const x = pageRectValue.x;
		const y = pageRectValue.y;
		const width = pageRectValue.width;
		const height = pageRectValue.height;
		if (![x, y, width, height].every(candidate => typeof candidate === 'number' && Number.isFinite(candidate))
			|| (width as number) <= 0
			|| (height as number) <= 0
			|| (width as number) > PARADIS_CDP_SCREENSHOT_MAX_EDGE
			|| (height as number) > PARADIS_CDP_SCREENSHOT_MAX_EDGE
			|| (width as number) * (height as number) > PARADIS_CDP_SCREENSHOT_MAX_PIXELS) {
			return undefined;
		}
		pageRect = Object.freeze({ x: x as number, y: y as number, width: width as number, height: height as number });
	}
	if ((pageRect !== undefined && fullPage === true)
		|| (captureBeyondViewport === true && pageRect === undefined)) {
		return undefined;
	}

	return Object.freeze({
		...(hasFormat ? { format: format as 'jpeg' | 'png' } : {}),
		...(hasQuality ? { quality: quality as number } : {}),
		...(pageRect !== undefined ? { pageRect } : {}),
		...(hasCaptureBeyondViewport ? { captureBeyondViewport: captureBeyondViewport as boolean } : {}),
		...(hasFullPage ? { fullPage: fullPage as boolean } : {}),
		...(hasSharp ? { sharp: sharp as boolean } : {}),
	});
}

/**
 * バインド時に記録される共有ページの情報。
 */
export interface IParadisSharedPageInfo {
	readonly url: string;
	readonly title: string;
}

/**
 * ペイントークンと共有ブラウザページのバインディング（shared process側レジストリの1エントリ）。
 */
export interface IParadisPaneBinding {
	readonly token: string;
	/** ブラウザビューのID（PlaywrightService の pageId / viewId に相当）。 */
	readonly pageId: string;
	readonly pageInfo: IParadisSharedPageInfo;
	/** 同一トークンのrebind/unbindごとに進む世代。条件付き自動解除に使う。 */
	readonly generation: number;
	/** バインドされた時刻（epoch ms）。バインディングダイアログの「共有開始 N分前」表示に使う。 */
	readonly boundAt: number;
	/** Stable scope authenticated by the prepare/commit authority transaction. */
	readonly scope: ParadisBindingAuthorityStableScope;
	/**
	 * そのペインの current（tab_id を省いたときの既定）ではない、2 枚目以降に共有しているページ。1 つのペインは
	 * 複数のページを共有できる。current の行は 1 ペインに 1 つで、印が無い。
	 */
	readonly additional?: true;
}

/** Renderer → shared process bind preparation. All fields are copied and bounded at the IPC edge. */
export interface IParadisPrepareBindRequest {
	readonly revision: number;
	readonly token: string;
	readonly viewId: string;
	readonly pageInfo: IParadisSharedPageInfo;
}

/**
 * Renderer → shared process: エージェントが自分で開いたタブを、共有（バインド）を付け替えずにそのペインから
 * tab_id で使えるようにする（許可）。確かめ方は {@link IParadisPrepareBindRequest} と同じ。
 */
export type IParadisGrantAgentTabRequest = IParadisPrepareBindRequest;

/** 許可されたエージェントのタブ1件（共有の表示用）。 */
export interface IParadisAgentTabGrant {
	readonly token: string;
	readonly pageId: string;
	/** 共有したページ（または許可したタブ）から開いたタブの許可。無ければエージェントが自分で開いたタブ。 */
	readonly opened?: true;
}

/** Short-lived authority ticket. The exact BrowserView descriptor remains backend-private. */
export interface IParadisPrepareBindResult {
	readonly ticketId: string;
	readonly expiresAt: number;
	readonly revision: number;
	readonly scope: ParadisBindingAuthorityStableScope;
}

export interface IParadisBindingTicketRequest {
	readonly ticketId: string;
}

export interface IParadisCommitBindResult {
	readonly committed: true;
	readonly binding: IParadisPaneBinding;
}

export interface IParadisAbortBindResult {
	readonly aborted: true;
}

/** Rendererからshared processへ同期する、window単位のペイン/PTY生存manifest。 */
export interface IParadisPaneShellManifest {
	/**
	 * falseはterminal復元途中の増分snapshot。欠落tokenを終了扱いにしてはならない。
	 * trueはterminal backend再接続完了後のauthoritative snapshot。
	 */
	readonly complete: boolean;
	readonly entries: readonly { readonly token: string; readonly shellPid?: number }[];
}

// --- エージェント実行状態 (workspaceSwitch のスピナー表示用、Superset 移植) ---------------------

/**
 * ペインで動くエージェントCLIの実行状態。Superset (apps/desktop の shared/tabs-types.ts
 * PaneStatus) の4状態モデル + 質問状態。idle は「エントリなし」で表現する。
 * - working: エージェントがターン実行中 (スピナー表示)
 * - permission: 人間の対応が必要 (ツール実行の許可待ち。赤の脈動表示)
 * - question: エージェントからの選択式質問 (AskUserQuestion) に回答待ち (赤の脈動表示)。
 *   permission と分ける理由: モバイル通知は質問本文入りの専用経路 (transcriptミラー) が
 *   担当するため、状態遷移ベースの汎用通知と二重にならないよう発火元で区別が要る
 * - review: ターン完了、確認待ち (緑の静止ドット。スコープを開いたら idle へ確認遷移)
 */
export type ParadisAgentStatus = 'working' | 'permission' | 'question' | 'review';

export interface IParadisAgentPaneStatus {
	readonly token: string;
	readonly status: ParadisAgentStatus;
	/** 最終更新 (epoch ms) */
	readonly changedAt: number;
	/**
	 * hookが最後に報告した作業ディレクトリ。renderer側でトークン→ターミナルの解決が
	 * できない場合 (ウィンドウリロード後にpark中のエディタターミナルがまだ復元されていない等) の
	 * スコープ解決フォールバック (cwd→リポジトリ/worktreeルートの最長一致) に使う。
	 */
	readonly cwd?: string;
	/**
	 * 鳴らさない「確認待ち」。Para Code が止まっている間の hook を控えから流し直して付けたもの（W2-20）と、同じ利用者の
	 * ターンで完了の通知を出した後にもう一度確認待ちになったもの（バックグラウンドタスクの完了の知らせで親が起きては
	 * 止まる。paradisIsRepeatedReview）。印は出すが、完了の通知（音・モバイルのプッシュ）は出さない。status が review のときだけ付く。
	 */
	readonly quiet?: true;
	/**
	 * 失敗で終わった確認待ち（API のエラーなどで止まった。hook の StopFailure・OSC 7501 の error）。完了の緑ではなくエラーの色の点で
	 * 出す。status が review のときだけ付く。
	 */
	readonly failed?: true;
	/**
	 * Codex が承認を求めたが、自動の審査が決めるかもしれないので、まだ「対応を求めています」と出さないペイン
	 * （paradisCodexApprovalReview.ts）。status は working で、印・通知は作業中のまま。確認の画面がもう出ているかもしれないので、
	 * 文や Enter を送る側は許可待ちと同じに扱う（`paradisAgentInputStatus`）。
	 */
	readonly reviewing?: true;
	/**
	 * 許可待ちが、人の対応を待っていると確かめられた（Codex の確認の画面か端末の状態を見た・審査を待つ上限を過ぎた）。通知は
	 * もう一度確かめる時間を置かずに出す。status が permission のときだけ付く。
	 */
	readonly confirmed?: true;
}

/**
 * ペインで動いている会話（hook が報告した最新のセッション）。再起動後に復元したタブから
 * 前の会話を続けるための手がかりで、renderer が nonce（ペイントークン）ごとに控えておく。
 * 会話が終わった（SessionEnd）かペインが消えた（TerminalExit）ら載らなくなる。
 */
export interface IParadisAgentPaneSession {
	readonly token: string;
	readonly agent: Extract<ParadisAgentKind, 'claude' | 'codex' | 'opencode'>;
	/** OpenCode の会話を再開するもの（`opencode` か、確かめて覚えた互換 CLI の実行ファイルの絶対パス）。 */
	readonly cli?: string;
	/** OpenCode の会話を再開できない（確かめられなかった互換 CLI の会話）。再開の案内も操作も出さない。 */
	readonly resumable?: false;
	readonly sessionId: string;
	/** hook が最後に報告した作業ディレクトリ。 */
	readonly cwd?: string;
	/** 最後に hook を受けた時刻 (epoch ms)。 */
	readonly at: number;
	/** 接続先（SSH 先など）で動いている会話。手元の会話には付かない。 */
	readonly remote?: true;
	/**
	 * この会話の最初の `SessionStart` の `source`（`startup`・`clear` は、このペインの起動が作った会話。`resume` は
	 * 前からある会話へ移った）。SessionStart を見ていない会話には付かない。起動の控え（`paradisAgentLaunchProfile.ts`）が、
	 * 起動時のフラグをその会話のものとして控えてよいかの判定に使う。
	 */
	readonly startSource?: ParadisAgentSessionStartSource;
}

/** {@link IParadisAgentPaneSession.startSource} に載せる `SessionStart` の `source`。 */
export type ParadisAgentSessionStartSource = 'startup' | 'resume' | 'clear' | 'compact' | 'fork';

/** 1回のowner解決とstale sweepから作る、renderer-local status producer向けsnapshot。 */
export interface IParadisAgentStatusSnapshot {
	readonly paneStatuses: readonly IParadisAgentPaneStatus[];
	readonly agentHookTokens: readonly string[];
	/** 各ペインで動いている会話。古い shared process は送らないので省略可能にしてある。 */
	readonly paneSessions?: readonly IParadisAgentPaneSession[];
	/** Para Code が覚えた OpenCode 互換 CLI のコマンド（タブ名の判定に使う）。無ければ `opencode` だけ。 */
	readonly openCodeCommands?: readonly string[];
	/**
	 * hook実績のあるペイン、および (Codex 等 hook を送らないエージェントでも) paneStatuses に
	 * 現れたペインぶんの、検出済み Issue URL。ペインが終了するまで消えない (paneStatuses と違い
	 * 稼働中/アイドル中を問わない)。ワークスペース一覧のIssueマークは「エージェントが今動いて
	 * いるか」ではなく「そのペインがまだ生きているか」で出し分けたいというフィードバックへの
	 * 対応で、次のターン待ち等の一時的なアイドルでは消えない。空配列のエントリは含めない。
	 */
	readonly agentHookTokenIssueUrls?: readonly { readonly token: string; readonly issueUrls: readonly string[] }[];
	/**
	 * 完了ではなく、止まって利用者の次の指示を待っているために状態を消した（idle にした）ペイン（許可の拒否）。
	 * 次に状態が付くまで載る。画面側は、これらのペインの状態の消滅を完了として数えない（タブの緑の点を付けない）。
	 * 古い shared process は送らないので省略可能にしてある。
	 */
	readonly awaitingUserTokens?: readonly string[];
	/**
	 * 最後のターンが失敗で終わった（API のエラーなど）ペイン。確認待ちを既読にして状態が消えた後も、次の状態が付くまで載る
	 * （タブの印の色と「終わったらタブを閉じる」が見る）。
	 */
	readonly failedTokens?: readonly string[];
	/**
	 * Para Code が止まっている間に届かなかった許可要求・質問を控えから流し直したもののうち、画面にその確認が
	 * 今も出ているかをウィンドウ側で確かめてほしいペイン（W2-20）。確かめたら `confirmReplayedPrompt` を呼ぶ。
	 * 古い shared process は送らないので省略可能にしてある。
	 */
	readonly replayedPrompts?: readonly { readonly token: string; readonly status: 'permission' | 'question' }[];
	/**
	 * Codex の承認の審査の行方を、ウィンドウに画面で見てほしいペイン。結果は `noteCodexApprovalScreen` で返す。
	 * 古い shared process は送らないので省略可能にしてある。
	 */
	readonly codexApprovalReviews?: readonly IParadisCodexApprovalReviewPane[];
}

// --- ワンボタンMCPセットアップ（バインディングダイアログの「自動セットアップ」用） -----------------

/** セットアップ対象のエージェントCLI種別。 */
export type ParadisMcpCli = Extract<ParadisAgentKind, 'claude' | 'codex' | 'antigravity'>;

/** 1つのMCPサーバー登録の結果。 */
export type ParadisMcpSetupOutcome = 'success' | 'already' | 'error';

/** ワンボタンMCPセットアップの要求。shim pathはshared processだけが解決する。 */
export interface IParadisMcpSetupRequest {
	readonly cli: ParadisMcpCli;
}

/** 各MCPサーバー（para-browser / chrome-devtools）ごとのセットアップ結果。 */
export interface IParadisMcpSetupServerResult {
	readonly server: string;
	readonly outcome: ParadisMcpSetupOutcome;
	/** outcome==='error' のときの詳細（stderr/例外メッセージ、表示用）。 */
	readonly detail?: string;
}

/** ワンボタンMCPセットアップの結果全体。 */
export interface IParadisMcpSetupResult {
	readonly cli: ParadisMcpCli;
	/** claude CLIがPATH上に見つかったか（codexでは常にtrue）。falseなら手動セットアップへ誘導する。 */
	readonly cliAvailable: boolean;
	/** 設定を書き込んだ先の説明（例: config.tomlの絶対パス。表示用、任意）。 */
	readonly target?: string;
	readonly servers: readonly IParadisMcpSetupServerResult[];
}

// --- MCP接続設定ステータス（バインディングダイアログの「MCP接続設定」タブ用） -----------------

/**
 * 各エージェントCLIのMCP設定状態。
 * - configured: para-browser（shim方式）が設定済み（緑）
 * - unconfigured: 未設定（グレー・「自動セットアップ」で導入）
 * - needsFix: 古いポートを決め打ち参照するchrome-devtools系エントリを検出（黄・「ワンクリックで修正」）
 */
export type ParadisMcpConfigState = 'configured' | 'unconfigured' | 'needsFix';

/** 1つのCLIのMCP設定ステータス（shared processが実設定ファイルを読んで判定）。 */
export interface IParadisMcpCliConfigStatus {
	readonly cli: ParadisMcpCli;
	readonly state: ParadisMcpConfigState;
	/** needsFix時に検出した、決め打ちされた古いゲートウェイポート（表示用）。 */
	readonly detectedPort?: number;
	/** configured時に設定を検出したファイルの絶対パス（表示用、任意）。 */
	readonly configPath?: string;
	/** 判定自体が失敗した場合（設定ファイルが読めない等）。trueなら state は既定値でUIはエラー表示する。 */
	readonly failed?: boolean;
	/**
	 * unconfigured時、自動セットアップが安全に行えない（既存のMCP設定があり自動追記が
	 * 曖昧になる）ため手動セットアップへ誘導すべきか。trueならUIは「自動セットアップ」ボタンを
	 * 出さず、手動コマンドの折りたたみだけを見せる。
	 */
	readonly manualOnly?: boolean;
}

/** MCP接続設定タブ全体のステータス。 */
export interface IParadisMcpConfigStatus {
	readonly claude: IParadisMcpCliConfigStatus;
	readonly codex: IParadisMcpCliConfigStatus;
	/**
	 * Antigravity CLI。agy が全体の設定のフォルダ（`~/.gemini/config`）を作っていない（agy を使っていない）とき、
	 * 接続先の REH に橋渡しのシムが無い（古い REH）とき、古い shared process では載らない。載らないときはカードを出さない。
	 */
	readonly antigravity?: IParadisMcpCliConfigStatus;
	/** 判定基準に使った現在のゲートウェイポート（表示・デバッグ用、任意）。 */
	readonly gatewayPort?: number;
}

/** 「ワンクリックで修正」/「自動セットアップ」の要求（cli種別のみ）。 */
export interface IParadisMcpFixRequest {
	readonly cli: ParadisMcpCli;
}

/**
 * 許可待ち・質問中のペインへ、送り主を確かめられない hook（tmux のサーバー配下や WSL の中など、ペインの
 * シェルの子孫に見えないもの）が届いても受け付けるイベント。受け付けるのは、その許可待ち・質問へ入れた
 * hook 自体も確かめられなかったペインだけ（確かめられた hook で入った待ちを、確かめられない hook では解かない）。どれも状態を working / review へ進める
 * （または変えない）だけで、許可待ち・質問へは入れない: ツールの完了・失敗・拒否、次の依頼、ターンの終了。
 * 確かめられないまま解いたペインには、IDE 操作ツールの Enter を断る印を付ける（偽の hook で解いて
 * 許可ダイアログを Enter で承認させる経路は、引き続き塞ぐ）。
 *
 * 含めないもの: PreToolUse（AskUserQuestion の PreToolUse は質問への入口）、許可要求・Notification、
 * TerminalExit（Enter を断る印ごと消してしまう）、未知のイベント。
 */
const PARADIS_AGENT_HOOK_RELEASE_EVENTS: ReadonlySet<string> = new Set([
	'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'UserPromptSubmit', 'task_started',
	'Stop', 'StopFailure', 'SubagentStop', 'agent-turn-complete', 'task_complete', 'SessionEnd', 'Interrupt',
	'ElicitationResult',
	// Antigravity CLI のモデルの呼び出しの前後（PreInvocation の `invocationNum: 0` は受け口が UserPromptSubmit に写す）
	'PreInvocation', 'PostInvocation',
]);

/** 送り主を確かめられなくても、許可待ち・質問中のペインで受け付けてよい hook か（{@link PARADIS_AGENT_HOOK_RELEASE_EVENTS}）。 */
export function paradisIsAgentHookReleaseEvent(eventType: string): boolean {
	return PARADIS_AGENT_HOOK_RELEASE_EVENTS.has(eventType);
}

/** その hook がペインを許可待ち・質問中へ入れるか（入れるときは送り主を確かめて記録する）。 */
export function paradisAgentHookEntersWait(eventType: string, message: string | undefined, toolName: string | undefined, notificationType?: string): boolean {
	if ((eventType === 'PreToolUse' || eventType === 'PermissionRequest') && toolName === 'AskUserQuestion') {
		return true;
	}
	const normalized = paradisNormalizeAgentHookEvent(eventType, message, notificationType);
	return normalized === 'permission' || normalized === 'question';
}

/**
 * Claude Code のサンドボックスが止めたサイト・場所の許可の確認が出たことを知らせる Notification の本文（2.1.354 の実測。
 * `notification_type` は `permission_prompt` だが、本文に「permission」を含まない）。止めたコマンドは失敗としてターンが続き、
 * 確認はターンの後（Stop の後）に出る。PermissionRequest も、答えたことを知らせる hook も来ない（許可すると続きのターンの
 * UserPromptSubmit が来るが、断ると何も来ない）ので、消えたことは画面で見る（agentChat/browser/paradisSandboxAskSettle.ts）。
 */
const CLAUDE_SANDBOX_ASK_MESSAGE = /^A sandboxed command needs (?:(?<network>network access)|access to a closed path)/;

/** Notification がサンドボックスの許可の確認なら、何の許可か。違えば undefined。 */
export function paradisClaudeSandboxAsk(message: string | undefined, notificationType: string | undefined): 'network' | 'path' | undefined {
	const match = notificationType === 'permission_prompt' && message !== undefined ? CLAUDE_SANDBOX_ASK_MESSAGE.exec(message) : null;
	return match === null ? undefined : match.groups?.network !== undefined ? 'network' : 'path';
}

/**
 * auto mode の安全の確認が使えず、続け方を選ぶ確認が出たことを知らせる Notification の本文（2.1.354 の実測。
 * `notification_type` は `agent_needs_input`）。選ぶまでエージェントは止まる。選んだ後は OSC 7501 が blocked から抜け、Esc なら
 * Interrupt の hook も来るので、許可待ちに入れても残らない。
 */
const CLAUDE_AUTO_MODE_CHOICE_MESSAGE = /^Auto mode can't check actions in this session/;

/**
 * MCP の入力の依頼（Claude Code の Elicitation hook）を、受信箱・通知に出す 1 行にする（例「MCP「github」が入力を求めています」）。
 * サーバー名が無ければ「MCP が入力を求めています」。payload の `message`（サーバーが示した文）は長さを絞って続ける。
 */
export function paradisElicitationSummary(payload: Readonly<Record<string, unknown>> | undefined): string {
	const sandboxAsk = paradisClaudeSandboxAsk(typeof payload?.message === 'string' ? payload.message : undefined, typeof payload?.notification_type === 'string' ? payload.notification_type : undefined);
	if (sandboxAsk !== undefined) {
		return sandboxAsk === 'network'
			? localize('paradis.agentHook.sandboxAsk.network', "サンドボックスが止めたサイトへの接続の許可を待っています。ターミナルで答えてください")
			: localize('paradis.agentHook.sandboxAsk.path', "サンドボックスが止めたファイルやフォルダへのアクセスの許可を待っています。ターミナルで答えてください");
	}
	const server = typeof payload?.mcp_server_name === 'string' ? payload.mcp_server_name.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
	const message = typeof payload?.message === 'string' ? payload.message.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
	const head = server.length > 0
		? localize('paradis.agentHook.elicitation.server', "MCP「{0}」が入力を求めています", server)
		: localize('paradis.agentHook.elicitation', "MCP が入力を求めています");
	return message.length > 0 ? localize('paradis.agentHook.elicitation.withMessage', "{0}: {1}", head, message) : head;
}

/**
 * Claude Code の Notification のうち、このペインの許可の確認が画面に出ていることを示す種類（`notification_type`）。
 * ほかの種類（`agent_needs_input`・`push_notification`・`plugin_notification` など）は、別の会話・バックグラウンドの
 * エージェント・mod・エージェント自身が送る知らせで、本文に「permission」を含んでも、このペインは答えを待っていない。
 * それらで許可待ちにすると、答えても解く hook が来ず、赤い印が残り続ける（2.1.337 の実行ファイルで、バックグラウンドの
 * エージェントの知らせ `… needs your input: choose: make auto mode the default permission mode` が agent_needs_input で
 * 送られうることを確かめた。利用者の画面の赤い点がこれで付いたかは推測）。
 */
const PARADIS_CLAUDE_PERMISSION_NOTIFICATION_TYPES: ReadonlySet<string> = new Set(['permission_prompt', 'worker_permission_prompt']);

/**
 * 各エージェントCLIのhookイベント名を状態へ正規化する。Superset の
 * main/lib/notifications/map-event-type.ts の正規化テーブル移植 + Claude Code の
 * Notification イベント対応。undefined = 未知イベント (無視)、'idle' = エントリ削除。
 * `notificationType` は Notification の `notification_type`（無い旧版は本文だけで判定する）。
 */
export function paradisNormalizeAgentHookEvent(eventType: string, message?: string, notificationType?: string): ParadisAgentStatus | 'idle' | undefined {
	switch (eventType) {
		// 完了系: Claude Code / Codex / OpenCode
		// StopFailure は「APIエラーでターンが終わった」(Claude Code)。実行中表示が
		// 残り続けるより「終わったので確認して」の方が実態に合うため review に畳む。
		// モバイルの通知は完了と分ける: 通知の出口が hook の StopFailure を見て `agent-error` にする
		// （mobileRelay/node/paradisNotifyContentSource.ts）。ペインの状態は review のまま。
		// SubagentStop は含めない: サブエージェント完了は本体ターンの終了ではなく、
		// review に畳むと本体実行中に完了通知・完了ドットが誤発火する。状態不変（undefined）
		// に落とし、本体の Stop だけでターン終了を扱う（'working' を返す形にしないのは、
		// 本体 Stop 後に遅れて届いた場合に review を巻き戻さないため）。
		case 'Stop':
		case 'StopFailure':
		case 'agent-turn-complete':
		case 'task_complete':
		case 'SessionEnd':
			return 'review';
		// Claude Code の Notification は許可要求以外でも発火する（プロンプトが60秒以上
		// 入力待ちのままのアイドル通知 "Claude is waiting for your input" 等）。message が
		// 許可要求を示すときだけ permission として扱い、それ以外は状態を変えない（undefined）。
		// 本物の許可要求の検出は PermissionRequest hook が本線で、これはその
		// フォールバック（PermissionRequest 未対応の旧 Claude Code 向け）。
		// 種類（notification_type）が付いていれば、許可の確認の種類（PARADIS_CLAUDE_PERMISSION_NOTIFICATION_TYPES）に限る。
		// 種類の無い確認画面（設定の見直し・目標の提案など）も permission_prompt で届くので、本文の判定は続けて掛ける
		// （答えても解く hook が来ない確認を、新しく許可待ちにしない）。
		case 'Notification':
			if (notificationType === 'agent_needs_input' && message !== undefined && CLAUDE_AUTO_MODE_CHOICE_MESSAGE.test(message)) {
				return 'permission';
			}
			if (notificationType !== undefined && !PARADIS_CLAUDE_PERMISSION_NOTIFICATION_TYPES.has(notificationType)) {
				return undefined;
			}
			return message !== undefined && /permission/i.test(message) ? 'permission' : undefined;
		// 要対応系: 許可要求・ユーザー入力要求
		// Claude Code の MCP サーバーが利用者へ入力を求めている（Elicitation、2.1.63+）。答えるまでエージェントは
		// 止まっているので許可待ちと同じ要対応にする。決着（ElicitationResult）は受け口が待つ前の状態へ戻す
		// （paradisAgentBrowserService.ts。依頼が重なれば最後の決着で戻し、覚えの無い決着では状態を変えない）。ここで
		// working を返すのは、送り主を確かめられないペインでも解除のイベントとして通すため（受け口が working を上書きする）。
		case 'Elicitation':
		case 'PermissionRequest':
		case 'exec_approval_request':
		case 'apply_patch_approval_request':
		case 'request_user_input':
		case 'permission.ask':
			return 'permission';
		// セッション開始はエージェント起動直後（プロンプト表示のみでターン未実行）にも発火する。
		// working にするとCLIを起動しただけで「実行中」表示になるため、状態は変えない
		// （実行中への遷移は UserPromptSubmit / PreToolUse 等の実際の活動イベントで行う）。
		case 'SessionStart':
			return undefined;
		// 実行中系
		// PostToolUseFailure / PermissionDenied はどちらも「ツールは失敗/拒否されたが
		// ターンは継続中」(Claude Code) なので実行中扱い (permission の解除にも効く)。
		case 'UserPromptSubmit':
		case 'PreToolUse':
		case 'PostToolUse':
		case 'PostToolUseFailure':
		case 'PermissionDenied':
		case 'ElicitationResult':
		case 'task_started':
		case 'Start':
		// Antigravity CLI のモデルの呼び出しの前後（ターンの途中で何度も来る）
		case 'PreInvocation':
		case 'PostInvocation':
			return 'working';
		// 終了 (プロセス消滅)
		case 'TerminalExit':
			return 'idle';
		// Codex の Esc による中断（Interrupt hook、0.150+）。利用者が自分で止めたので「完了」（review）
		// にはせず、待機（状態なし）へ戻す。完了の通知も鳴らさない。
		case 'Interrupt':
			return 'idle';
		default:
			return undefined;
	}
}
