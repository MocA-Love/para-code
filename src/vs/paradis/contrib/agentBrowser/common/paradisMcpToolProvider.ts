/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントCLI向けMCPサーバー（ParadisAgentBrowserService が 127.0.0.1 に立てている
// Streamable HTTP エンドポイント）へ、別のcontribが自前のツールを足すための拡張点。
//
// なぜ拡張点にするか: ツール本体を ParadisAgentBrowserService へ直接足すと、既に3000行ある
// あのサービスが機能ごとに肥大化し続ける。逆にツールごとに別のMCPエンドポイントを立てると、
// ユーザーがエージェントCLIへ登録するMCPサーバーが機能追加のたびに増えてしまう。
// 「サーバーは1本のまま、ツールの実装は各contribが持つ」ためにこの1枚を挟む。
//
// 認証・ペイン解決・同時実行制御は既にサーバー側が済ませているため、プロバイダは
// 「解決済みのペイントークン」を受け取るところから始められる。

import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ParadisAgentStatus } from './paradisAgentBrowser.js';
import type { ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';
import type { ParadisCliGroup } from './paradisCliCatalog.js';

/**
 * MCPの `tools/list` が返すツール1件の定義。JSON Schema をそのまま載せるため
 * `inputSchema` は構造を固定しない。
 */
export interface IParadisMcpToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
	/** MCP のツール注釈（`readOnlyHint` / `destructiveHint` など）。クライアントが確認の出し分けに使う。 */
	readonly annotations?: object;
}

/**
 * MCPサーバーへツールを提供する側が実装するインターフェース。
 *
 * `callTool` は解決済みのペイントークンを受け取る。呼び出し元のペインを identify する処理は
 * サーバー側（Bearerトークンの検証と ingress lease）で完了しているので、プロバイダは
 * 「このペインが何を触ってよいか」の判断だけに集中すればよい。
 */
export interface IParadisMcpToolProvider {
	/**
	 * このプロバイダが提供するツールの一覧。`tools/list` のたびに呼ばれるため、
	 * 実行時の状態によって出し分けてよい（例: 前提となるバックエンドが無ければ空を返す）。
	 *
	 * @param paneToken 一覧を求めたペイン（分かるとき）。特定のペインにだけ出す道具（Bot の道具など）が使う
	 */
	listTools(paneToken?: string): readonly IParadisMcpToolDefinition[];

	/**
	 * `name` が自分の提供するツールなら実行して結果を返す。自分のツールでなければ
	 * `undefined` を返すこと（サーバーは次のプロバイダ、最終的には内蔵の
	 * chrome-devtools-mcp への転送を試みる）。
	 *
	 * @param paneToken 呼び出し元のターミナルペインを表す解決済みトークン
	 */
	callTool(paneToken: string, name: string, args: unknown, signal?: AbortSignal, context?: IParadisMcpToolCallContext): Promise<unknown | undefined>;

	/**
	 * MCP の `initialize` 応答の `instructions`（サーバーの説明）へ足す文。無ければ何も足さない。
	 * エージェントCLIは接続のたびにこれを読むので、短く保つこと（詳しい説明はツールで返す）。
	 */
	instructions?(paneToken?: string): string | undefined;

	/**
	 * `para` コマンド（CLI）でこの提供元の道具と説明を置く分野（`para <分野> <コマンド>`、`para help <分野>`）。
	 * 名前の形で決まる道具（端末・メモ・ポート転送、computer_・mobile_・board_ で始まるもの）はそちらが先に効く。
	 * 名乗らなければブラウザの分野に入る（paradisCliCatalog.ts）。
	 */
	readonly cliGroup?: ParadisCliGroup;
}

/** 組み込みの呼び元が書こうとしている送り先（{@link IParadisMcpBuiltinWriteRoute.confirm}）。 */
export interface IParadisMcpBuiltinWriteTarget {
	/** 送り先の前面でエージェントの CLI が動いているか（でなければ素のシェル）。 */
	readonly agent: boolean;
	/** Enter を押すか（コマンドの実行・指示の送信）。 */
	readonly pressesEnter: boolean;
	/** この要求で貼る本文（無ければ空。送るのがキーだけのとき）。 */
	readonly text: string;
	/** send_terminal_key で送るキー（send_terminal_input では無い）。 */
	readonly key?: string;
	/** 送り先のエージェントが作業中か（hook の状態を優先）。 */
	readonly working: boolean;
	/** hook が知らせた送り先の状態が変わった時刻（作業中が新しく始まったかを見る。知らせが無ければ無い）。 */
	readonly statusChangedAt?: number;
	/** 送り先のペインのトークン（入力欄の書きかけを mod に聞くため。分からなければ無い）。 */
	readonly paneToken?: string;
}

/** 組み込みの呼び元（声など）がターミナルへ書く経路（paradisBuiltinCaller.ts）。 */
export interface IParadisMcpBuiltinWriteRoute {
	/** 呼んできた窓の IDE のチャネルへ、組み込みの呼び元として 1 回送る。 */
	callWindow(request: object): Promise<unknown>;
	readonly hooks: Pick<IParadisMcpToolCallContext, 'getPaneAgentStatus' | 'getUnconfirmedRelease' | 'hasAgentHookHistory'>;
	/** 送り先が分かった後、最初に書く前に 1 回だけ呼ぶ。段と確かめ方を決め、断るなら理由を返す。 */
	confirm(target: IParadisMcpBuiltinWriteTarget): Promise<string | undefined>;
}

/** 組み込みの呼び元からターミナルへ書く道具を持つ提供元（IDE の道具の提供元）。 */
export interface IParadisMcpBuiltinWriter {
	callBuiltinWrite(name: string, args: unknown, route: IParadisMcpBuiltinWriteRoute, signal?: AbortSignal): Promise<unknown>;
}

/** 登録された提供元のうち、組み込みの呼び元の書き込みを受けるもの。無ければ undefined。 */
export function paradisMcpBuiltinWriter(): IParadisMcpBuiltinWriter | undefined {
	for (const provider of registeredProviders) {
		const candidate = provider as Partial<IParadisMcpBuiltinWriter>;
		if (typeof candidate.callBuiltinWrite === 'function') {
			return candidate as IParadisMcpBuiltinWriter;
		}
	}
	return undefined;
}

/**
 * MCP の接続元の分類。
 * - `pane`: 呼び出し元ペインのシェルの子孫（手元のエージェント）
 * - `tunnel`: 呼び出し元が SSH の接続先のペインで、接続が Para Code の張った戻り経路（`ssh -R`）そのものから来た。
 *   接続先のどのプロセスかまでは確かめられない
 * - `unverified`: どちらでもない・確かめられなかった
 */
export type ParadisMcpCallerKind = 'pane' | 'tunnel' | 'unverified';

/** 呼び出し元ペインを所有するウィンドウへの1回の呼び出し。 */
export interface IParadisMcpOwningWindowRequest {
	readonly channelName: string;
	readonly method: string;
	readonly args: unknown[];
	/** ログに残す短い名前（ツール名など）。 */
	readonly failureLabel: string;
	/** 呼び出しに失敗したときにエージェントへ返す英文。 */
	readonly failureMessage: string;
	/** 応答を待つ上限。既定は 10 秒。worktree の作成のように長くかかるものだけ延ばす。 */
	readonly timeoutMs?: number;
	/** 時間切れのときだけ `failureMessage` の代わりに返す英文。 */
	readonly timeoutMessage?: string;
}

export type ParadisMcpOwningWindowResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/** shared process 側で hook から分かっている、ペインのエージェントの状態。 */
export interface IParadisMcpPaneAgentStatus {
	readonly status: ParadisAgentStatus;
	/** その状態になった時刻（`Date.now()`）。 */
	readonly changedAt: number;
	/**
	 * 許可待ち・質問中が hook ではなく transcript（同じユーザーの別プロセスが追記できる）から解かれ、
	 * その後に接続元を確かめた hook がまだ来ていない。この間は状態を信用しない（Enter を送らない）。
	 * `unverifiable` は、その後の hook の接続元を確かめられなかった（tmux・WSL など）ペイン。
	 */
	readonly unconfirmedRelease?: 'pending' | 'unverifiable';
	/**
	 * 許可待ち（permission）だが、Codex の自動の審査が決めるかもしれないので、まだ人には知らせていない。待つ・知らせる側は
	 * 作業中とみなす（{@link paradisReportedPaneStatus}）。送ってよいかを決める側は許可待ちのまま扱う（確認の画面が出ているかも
	 * しれない）。
	 */
	readonly reviewing?: true;
}

/** 人へ知らせる・待つための状態。審査を待っている許可待ちは作業中とみなす。 */
export function paradisReportedPaneStatus(status: IParadisMcpPaneAgentStatus | undefined): ParadisAgentStatus | undefined {
	return status?.reviewing === true ? 'working' : status?.status;
}

/**
 * ツールの実行中にだけ使える、MCP サーバー側の機能。
 *
 * プロバイダはペイントークンしか受け取らないが、画面側（ウィンドウ）の状態を読むには
 * 「そのペインを所有するウィンドウ」へ正しく届ける必要がある。その振り分けはサーバーが
 * 持っているので、ここから借りる（プロバイダが自前でウィンドウを探すと取り違えうる）。
 */
export interface IParadisMcpToolCallContext {
	/**
	 * この呼び出しが Claude Code のサブエージェントの中から来たと確かめられたか（paradisSubagentToolCalls.ts）。
	 * 確かめられないときは false か省略（main の会話と同じ短い待ちの上限を使う）。
	 */
	readonly fromSubagent?: boolean;
	/** 呼び出し元ペインを所有するウィンドウの IPC チャネルを1回呼ぶ。 */
	callOwningWindow<T>(request: IParadisMcpOwningWindowRequest, signal?: AbortSignal): Promise<ParadisMcpOwningWindowResult<T>>;
	/**
	 * 任意のペイン（トークン）のエージェントの状態。hook が状態を報告していなければ undefined。
	 * 画面側の表示は 2 秒ごとの取り直しで遅れるので、送ってよいかの判断はこちらで行う。
	 */
	getPaneAgentStatus(paneToken: string): IParadisMcpPaneAgentStatus | undefined;
	/**
	 * transcript から許可待ち・質問中が解かれた後、接続元を確かめた hook がまだ来ていないか。
	 * 状態の項目とは別に持つ（既読や idle で状態が消えても印は残る）。印が無ければ undefined。
	 * `unverifiable` は、その後の hook の接続元を確かめられなかった（tmux・WSL など）ペイン。
	 */
	getUnconfirmedRelease(paneToken: string): 'pending' | 'unverifiable' | undefined;
	/**
	 * そのペインから本物の hook が一度でも届いたか（hook が効いていない相手を見分けるため）。
	 * transcript から推した開始は含めない。
	 */
	hasAgentHookHistory(paneToken: string): boolean;
	/**
	 * 接続元のプロセスの分類。トークンは同じユーザーの別プロセスからも読めるので、操作系のツールは
	 * `pane` のときだけ、読み取り系は `pane` か `tunnel`（SSH の戻り経路）のときだけ動かす。
	 * 例外: モバイル端末の画面の読み取りと入力（`mobile_tap`・`mobile_rotate`・`mobile_gesture` など）は、
	 * 利用者がその端末をそのペインへ渡した後の操作なので、これを呼ばずトークンだけで動かす。
	 * 端末の要求・アプリのインストール・起動・権限の付与は `pane` のときだけ（mobileCanvas）。
	 */
	classifyCaller(): Promise<ParadisMcpCallerKind>;
	/**
	 * そのペインのエージェントのカーソルの名前の元: hook が報告した CLI と、`set_cursor_label` で最後に決めた名前
	 * （整えた後のもの。どのタブで決めたかは問わない）。Computer Use の独自のカーソルの名札に使う。
	 * 古い呼び出し側（テストの代わりなど）は持たないので省略できる。
	 */
	getCursorIdentity?(paneToken: string): IParadisMcpCursorIdentity;
	/**
	 * 呼び出し元ペインが使えるタブのうち `tabId` のもの（省略時はペインの今のタブ）の URL と題名。使えるタブが
	 * 無ければ undefined。題名はページが決めるので、そのまま指示として読まないこと。ブックマークの追加で、url を
	 * 省いたときに使う。古い呼び出し側（テストの代わりなど）は持たないので省略できる。
	 */
	getPaneTab?(tabId: string | undefined, signal?: AbortSignal): Promise<IParadisMcpPaneTab | undefined>;
}

/** 呼び出し元ペインが使えるタブ 1 つ。 */
export interface IParadisMcpPaneTab {
	readonly tabId: string;
	readonly url: string;
	readonly title: string;
}

/** ペインのエージェントのカーソルの名前の元。 */
export interface IParadisMcpCursorIdentity {
	readonly cli?: ParadisAgentKind;
	readonly label?: string;
}

// --- 登録口 ----------------------------------------------------------------------------------

const registeredProviders = new Set<IParadisMcpToolProvider>();

/**
 * MCP サーバーへツールのプロバイダを足す。`sharedProcessMain.ts` を触らずに、
 * `paradis.sharedProcess.contribution.ts` 経由の登録からツールを足すための口。
 * サーバーは `tools/list` / `tools/call` のたびにここを読むので、サーバーの生成より前でも後でもよい。
 */
export function paradisRegisterMcpToolProvider(provider: IParadisMcpToolProvider): IDisposable {
	registeredProviders.add(provider);
	return toDisposable(() => registeredProviders.delete(provider));
}

/**
 * ほかの機能が、呼び出し元のペインごとに para-browser の道具の呼び出しを断る口（ブラウザの道具・プロバイダの道具・内蔵の
 * chrome-devtools-mcp の道具の全部に効く）。理由の文を返すと断る。Bot の見回りのペインを読むだけの道具に限るのに使う
 * （利用者がエージェントの側で常に許可した書く道具も、サーバーの側で断る）。
 */
export type ParadisMcpCallRefusal = (paneToken: string, toolName: string) => Promise<string | undefined>;

const callRefusals = new Set<ParadisMcpCallRefusal>();

/** {@link ParadisMcpCallRefusal} を登録する。 */
export function paradisRegisterMcpCallRefusal(refusal: ParadisMcpCallRefusal): IDisposable {
	callRefusals.add(refusal);
	return toDisposable(() => callRefusals.delete(refusal));
}

/** 登録された口に順に聞き、最初に返った断る理由（無ければ undefined）。 */
export async function paradisMcpCallRefusalFor(paneToken: string, toolName: string): Promise<string | undefined> {
	for (const refusal of [...callRefusals]) {
		const reason = await refusal(paneToken, toolName);
		if (reason !== undefined) {
			return reason;
		}
	}
	return undefined;
}

/**
 * 呼び出し元のプロセスで制限するペイン（Bot のペインなど）を教える口。トークンは同じ利用者のプロセスなら `ps -E` で
 * 読めるので、制限するペインの中のプロセスがほかのペインのトークンを名乗ることがある。サーバーは、そうしたペインの
 * シェルの子孫からほかのペインのトークンで来た呼び出しを断る（paradisConfinedPaneCaller.ts）。
 */
export interface IParadisMcpConfinedPanes {
	/** 調べる必要があるか（機能がオフなら false。false なら接続元を調べない）。 */
	active(): boolean;
	/** そのトークンのペインを制限するか。 */
	isConfined(paneToken: string): Promise<boolean>;
}

const confinedPaneSources = new Set<IParadisMcpConfinedPanes>();

/** {@link IParadisMcpConfinedPanes} を登録する。 */
export function paradisRegisterMcpConfinedPanes(source: IParadisMcpConfinedPanes): IDisposable {
	confinedPaneSources.add(source);
	return toDisposable(() => confinedPaneSources.delete(source));
}

/** 登録された {@link IParadisMcpConfinedPanes} のうち、今調べる必要があるもの。 */
export function paradisActiveMcpConfinedPanes(): readonly IParadisMcpConfinedPanes[] {
	return [...confinedPaneSources].filter(source => source.active());
}

/** 登録口から足されたプロバイダを登録順に返す。 */
export function paradisRegisteredMcpToolProviders(): readonly IParadisMcpToolProvider[] {
	return [...registeredProviders];
}

/** ツールの失敗をエージェントへ返す結果（`isError` 付きの文 1 つ）。 */
export function paradisMcpToolError(text: string): unknown {
	return { content: [{ type: 'text', text }], isError: true };
}

/** 値を整形した JSON の文 1 つにして、ツールの結果として返す。 */
export function paradisMcpToolJson(value: object): unknown {
	return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}
