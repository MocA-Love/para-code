/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェント（Claude Code / Codex）の会話を「チャット」として見せるための共通の形。
//
// 会話ログ（transcript）の読み取りと正規化は shared process のモバイル中継
// （mobileRelay/node/paradisMobileAgentChat.ts）が行い、同じ結果をモバイルとデスクトップの両方へ渡す。
// ここに置くのは、その両方が同じ意味で読む型と、デスクトップが中継から会話を引くための口だけ。
// **モバイルへ送るメッセージの形はここを変えると変わる**ので、フィールドを足すときはモバイル側
// （app/mobile/src/store.ts の AgentChatMessage 等）が知らない値を無視できるかを確かめること。

import { Event } from '../../../../base/common/event.js';
import type { ParadisAgentQuestionAnswer } from '../../mobileRelay/common/paradisAgentQuestionKeys.js';
import type { IParadisAgentApprovalOperation } from './paradisAgentApprovalOperation.js';
import type { IParadisAgentApprovalRequest, ParadisAgentApprovalSuggestionScope } from '../../mobileRelay/common/paradisAgentApprovalRequest.js';
import type { IParadisCodexAsyncQuestion } from '../../mobileRelay/common/paradisCodexAsyncQuestions.js';
import type { ParadisAgentKind } from './paradisAgentDescriptor.js';

/** デスクトップのチャット表示（エディタエリアのターミナルタブを ⌘⇧J でチャットに切り替える）を使うか。 */
export const PARADIS_AGENT_CHAT_ENABLED_SETTING = 'paradis.agentChat.enabled';
/** チャット表示の送信キー（Q32）。'enter' = Enter で送信・Shift+Enter で改行、'modEnter' = ⌘Enter で送信・Enter で改行。 */
export const PARADIS_AGENT_CHAT_SEND_KEY_SETTING = 'paradis.agentChat.sendKey';
/** チャット表示で、道具の呼び出しと考えた内容を最初から閉じた 1 行の要約にするか（モバイルと同じ）。偽なら今までどおり。 */
export const PARADIS_AGENT_CHAT_COLLAPSE_STEPS_SETTING = 'paradis.agentChat.collapseSteps';

/** 承認要求の選択肢1件（Codex app-server の構造化された承認と、hook 由来の許可/拒否の共通形）。 */
export interface IParadisAgentApprovalChoice {
	readonly id: string;
	readonly label: string;
	readonly tone: 'approve' | 'neutral' | 'deny';
}

export type { ParadisAgentKind };

/** kind==='question' の選択肢1件。 */
export interface IParadisAgentQuestionOption {
	readonly label: string;
	readonly description?: string;
	/**
	 * 選択肢にフォーカスしたとき TUI が枠で囲んで描く下書き（AskUserQuestion の `preview`。Markdown の文字列）。
	 * 表示専用で、{@link PARADIS_AGENT_QUESTION_PREVIEW_LIMIT} 文字で切ってある。
	 */
	readonly preview?: string;
}

/** モバイルへ送る preview の上限（文字数）。transcript の実測では最大 851 文字。 */
export const PARADIS_AGENT_QUESTION_PREVIEW_LIMIT = 4_000;

/**
 * TUI がその質問で preview を描くか（Claude Code 2.1.288 の判定と同じ: 単一選択で、どれかの選択肢に preview がある）。
 * 描く質問には「Type something」（その他）の行が無く、メモ（notes）を付けられる。
 */
export function paradisAgentQuestionHasPreview(question: { readonly multiSelect?: boolean; readonly options?: readonly IParadisAgentQuestionOption[] }): boolean {
	return question.multiSelect !== true && (question.options ?? []).some(option => option.preview !== undefined);
}

/**
 * tool_result に含まれていた画像1枚のメタ情報。実体（base64）はここには載せず、
 * モバイルがステップを開いたときの 'tool-image' 要求で初めて転送する。
 */
export interface IParadisAgentChatImage {
	/** 同一メッセージ内での並び順。'tool-image' 要求のキー（rev と組で1枚を指す）。 */
	readonly index: number;
	/** 'image/png' 等。モバイルは data URI の組み立てに使う。 */
	readonly mediaType: string;
	/** デコード後のおおよそのバイト数（モバイルの容量表示用）。 */
	readonly bytes: number;
	/**
	 * 大きすぎて実体を保持していない。モバイルは取り寄せを試みず、その旨を表示する
	 * （保持期限切れと区別するためのフラグ）。
	 */
	readonly oversize?: true;
}

/**
 * Claude Code の Advisor（API のサーバー側ツール `advisor`）の呼び出しと結果。transcript の `server_tool_use`
 * （name:"advisor"）を `tool:'Advisor'` の tool_use、`advisor_tool_result` を tool_result にし、この印を添える。
 * 古いアプリは印を知らず、ふつうのツール（「Advisor」）として出す。
 */
export interface IParadisAgentAdvisorInfo {
	/** 行のトップの `advisorModel`（例 `claude-opus-4-7`）。 */
	readonly model?: string;
	/** 結果の種別（tool_result だけ）。`redacted` は暗号化されて読めない返答、`text` は平文の返答（旧世代のモデル）。 */
	readonly outcome?: 'redacted' | 'text' | 'error';
	/** `advisor_tool_result_error` の `error_code`（言い換えずにそのまま出す）。 */
	readonly errorCode?: string;
}

/** Advisor の呼び出しを表す tool_use のツール名。 */
export const PARADIS_ADVISOR_TOOL = 'Advisor';

/**
 * エージェントの発言を書いたリクエスト 1 回の使用量（Claude Code の transcript の assistant の行の `message.usage`）。
 * Claude Code は 1 回の応答を内容ごとに複数の行へ分けて書くが、どの行にも同じ usage（応答全体の数）を書く。
 */
export interface IParadisAgentMessageUsage {
	readonly model?: string;
	/** キャッシュを通らなかった入力（`input_tokens`）。 */
	readonly inputTokens: number;
	/** キャッシュから読んだ入力（`cache_read_input_tokens`）。 */
	readonly cacheReadTokens: number;
	/** キャッシュへ書いた入力（`cache_creation_input_tokens`）。 */
	readonly cacheCreationTokens: number;
	readonly outputTokens: number;
}

/** モバイルへ送る正規化済みチャットメッセージ1件。 */
export interface IParadisAgentChatMessage {
	/** epoch内で単調増加する連番 (差分同期用)。 */
	readonly rev: number;
	readonly role: 'user' | 'assistant' | 'tool';
	readonly kind: 'text' | 'thinking' | 'tool_use' | 'tool_result' | 'question' | 'peer_message';
	readonly text: string;
	/** kind==='tool_use' のときのツール名。 */
	readonly tool?: string;
	/** 元イベントの時刻 (epoch ms、取れた場合のみ)。 */
	readonly ts?: number;
	/** kind==='question' のとき: タブ見出し（AskUserQuestion の header）。 */
	readonly header?: string;
	/** kind==='question' のとき: 選択肢（TUIの表示順 = 番号キーの割り当て順）。 */
	readonly options?: readonly IParadisAgentQuestionOption[];
	/** kind==='question' のとき: 複数選択可能な質問か（TUIではトグル選択 + Enter確定）。 */
	readonly multiSelect?: boolean;
	/** kind==='question' | 'tool_result' のとき: 対応付け用の tool_use ID。
	 *  同じIDの tool_result が後続に現れたら質問は回答済み（モバイルはUIを非活性化する）。 */
	readonly toolUseId?: string;
	/** kind==='question' のとき: 同一 AskUserQuestion 呼び出しのグループキー。
	 *  複数質問はモバイル側でこのキーごとに1枚のステップ式カードへ集約され、
	 *  全問回答が揃ってから一括でTUIへ注入される（1問ごとのEnterはフォーム全体を
	 *  Submitしてしまうため）。 */
	readonly questionGroup?: string;
	/** kind==='question' のとき: グループ内の位置（0起点）。 */
	readonly questionIndex?: number;
	/** kind==='question' のとき: グループの総質問数。 */
	readonly questionCount?: number;
	/** kind==='peer_message': Claude Code Agent Teamsの送信元と要約。 */
	readonly peerName?: string;
	readonly peerSummary?: string;
	/**
	 * kind==='tool_result' のとき: ツールがエラーを返したか（transcriptの is_error）。kind==='text' のエージェントの発言のとき:
	 * エージェントが止まったエラー（Claude Code の API Error、Codex のターンの失敗、Antigravity CLI のエラー）。
	 */
	readonly isError?: boolean;
	/**
	 * Para Code からの知らせ（送った発言がエージェントへ届かなかった等。transcript には無い）。エージェントの発言とは
	 * 分けて、小さな灰色の 1 行で出す。古いアプリは知らない項目として無視し、これまでどおり本文として出す。
	 */
	readonly notice?: true;
	/**
	 * 知らせの出どころ。無ければ Para Code からの知らせ。
	 * - `command`: スラッシュコマンドの出力（読み上げの文言を分ける）
	 * - `compaction`: コンテキストを圧縮した区切り（{@link compaction} に手動・自動とトークン数）
	 * - `compact-summary`: 圧縮で作られた要約（本文は先頭だけ。全文は 'tool-full' で取り寄せる）
	 * 古いアプリは知らない値として、灰色の 1 行で出す。
	 */
	readonly noticeSource?: 'command' | 'compaction' | 'compact-summary';
	/** `noticeSource: 'compaction' | 'compact-summary'` に付く、圧縮の中身。{@link IParadisAgentCompactionInfo} */
	readonly compaction?: IParadisAgentCompactionInfo;
	/** Advisor の呼び出し（tool_use）と結果（tool_result）に付く。{@link IParadisAgentAdvisorInfo} */
	readonly advisor?: IParadisAgentAdvisorInfo;
	/**
	 * kind==='tool_result' のとき: サブエージェント（Agent / Task）の起動・報告の結果に Claude Code が添える子の ID
	 * （行の `toolUseResult.agentId`）。本文の末尾の `agentId:` が切り詰めで落ちても、会話のカードを一覧の項目へ結べる。
	 * 古いアプリは知らない項目として無視する。
	 */
	readonly agentId?: string;
	/**
	 * text が TOOL_TEXT_LIMIT / TEXT_LIMIT で切り詰められている。モバイルは 'tool-full'
	 * リクエストで全文を取り寄せられる（展開時のオンデマンド取得）。
	 */
	readonly truncated?: boolean;
	/**
	 * 画像のメタ情報。ツール結果に含まれていた画像（Readで読んだ画像、MCPのスクリーンショット、
	 * Codex の view_image）と、ユーザーが発言に貼った画像の両方で付く。
	 * 実体は 'tool-image' で別途取り寄せる。
	 */
	readonly images?: readonly IParadisAgentChatImage[];
	/**
	 * role==='user' のとき: Codex の非同期の質問への返信（`<send_user_message_question_reply>` で包んだ発言）を読んだもの。
	 * `text` は元の発言のまま（送った発言との突き合わせに使うため）。古いアプリは知らない項目として無視し、元の発言を出す。
	 */
	readonly questionReplies?: readonly IParadisAgentQuestionReply[];
	/** kind==='text' のエージェントの発言: そのリクエストのモデルと使用量（取れた場合のみ。今は Claude Code だけ）。 */
	readonly usage?: IParadisAgentMessageUsage;
}

/** Codex の非同期の質問への返信 1 件（答えた質問と答え）。 */
export interface IParadisAgentQuestionReply {
	readonly question: string;
	readonly answer: string;
}

/**
 * コンテキストの圧縮（Claude Code の `system/compact_boundary` と `isCompactSummary` の要約、Codex の `compacted`）。
 * 取れた項目だけを持つ（Codex は手動・自動もトークン数も rollout に無い）。
 */
export interface IParadisAgentCompactionInfo {
	/** 手動（`/compact`）か、上限に近づいて自動で圧縮したか。 */
	readonly trigger?: 'manual' | 'auto';
	/** 圧縮の前後のコンテキストのトークン数（Claude Code の `compactMetadata.preTokens` / `postTokens`）。 */
	readonly tokensBefore?: number;
	readonly tokensAfter?: number;
	/** `compact-summary`: 要約の全体の文字数（本文は先頭だけを送る）。 */
	readonly summaryChars?: number;
}

/**
 * 承認・質問以外の画面（`/config`・`/model` の一覧など）が PC の Claude Code でキーを持っている（agent.panel.v1）。
 * mod（Claude Mods）の `dialogCheck` で確かめたときだけ送る。閉じたら `null`。
 */
export interface IParadisAgentPanel {
	/** モバイルから送って開いたコマンドの名前（`/` 無し）。PC で開いたなど分からなければ無い。 */
	readonly command?: string;
	/** 開いていると分かった時刻（PC の時計）。 */
	readonly since: number;
}

/** transcript確定前に表示する一時的な実行状況。履歴revには含めず、常に最新値で置換する。 */
export interface IParadisAgentLiveState {
	readonly phase: 'thinking' | 'tool' | 'message' | 'permission';
	readonly source: 'hook' | 'transcript' | 'codex-daemon' | 'pty';
	/** 現在の処理が始まった時刻（経過時間表示用）。 */
	readonly startedAt: number;
	readonly updatedAt: number;
	readonly tool?: string;
	readonly detail?: string;
	/** MessageDisplay / daemon deltaで先出しする生成中テキスト。 */
	readonly text?: string;
	/** `text` の前に落とした字数（窓に収めるため。0 のときは付けない。agent.live-append.v2）。 */
	readonly textOffset?: number;
	readonly final?: boolean;
	/** transcript/PTYが明示的に報告した経過秒。無ければstartedAtから算出する。 */
	readonly elapsedSeconds?: number;
	/** PTY等が表示した概算生成トークン数。 */
	readonly tokenCount?: number;
}

/** セッションのメタ情報（モバイルのエージェントタブに表示する）。 */
export interface IParadisAgentSessionInfo {
	/** モデル名（Claude: assistant行の message.model、Codex: turn_context.model）。 */
	readonly model?: string;
	/** reasoning effort（Codex: turn_context.effort、Claude: settings.json の既定値 + /effort の実行記録）。 */
	readonly effort?: string;
	/**
	 * 会話の指紋（`paradisAgentSessionKey`、W2-29）。ターミナルが閉じた後にスマホから「再開して送る」ときの宛先。
	 * セッション ID そのものは送らない。
	 */
	readonly resumeKey?: string;
	/**
	 * `none`: このセッションのモデルと思考の深さはモバイルから変えられない（Codex。2026-10 にライブ連携
	 * をやめたため、走っている Codex へ設定を渡す口が無い。PC のターミナルの /model で変える）。
	 * モバイルはモデルの選択を開かず、表示だけにする。項目が無ければ従来どおり（古い PC）。
	 */
	readonly modelControl?: 'none';
	/**
	 * SSH の接続先の会話の写しを続けられていない（手元へ書けない・接続先を読めない）。会話の表示は古いままの
	 * ことがあるので、モバイルと PC のチャット表示に「最新を取得できていません」と出す。続けられたら消える。
	 */
	readonly transcriptStale?: true;
}

export type IParadisAgentInteraction =
	| {
		readonly kind: 'question'; readonly id: string;
		/**
		 * この質問に答える経路。`mod`: Claude Code の mod が待っていて値で答えられる（メモ・「質問に答えずに話す」が使える）。
		 * `keys`: TUI へのキー注入だけ。古い PC は付けない。
		 */
		readonly answerVia?: 'mod' | 'keys';
	}
	| {
		readonly kind: 'approval'; readonly id: string; readonly title?: string; readonly detail?: string;
		readonly choices?: readonly IParadisAgentApprovalChoice[];
		/**
		 * PermissionRequest hook の `permission_suggestions` を短くしたもの（例 `Bash(npm test:*)`、W2-21）。
		 * 「今後は確認しない」の対象を添えて見せるだけで、送るキーには使わない。
		 */
		readonly suggestions?: readonly string[];
		/**
		 * 以下は `agent.approval.detail.v1`（古いアプリは知らない項目として捨て、`detail` を出す）。
		 * `request`: 操作の中身（ツールごとに項目を分けたもの。サブエージェントからの許可なら `agent` も）。
		 * `detail` は hook と mod の承認を本文で突き合わせるのにも使うので、形を変えずに残す。
		 */
		readonly request?: IParadisAgentApprovalRequest;
		/** `suggestions` が足されたあと、どう残るか（「設定に残る」の書き分けに使う）。 */
		readonly suggestionScope?: ParadisAgentApprovalSuggestionScope;
		/** `mod`: Claude Code の mod が待っていて、拒否に指示を添えられる（`action/answerApproval` の `message`）。 */
		readonly answerVia?: 'mod';
		/**
		 * `pc`: PC の端末の確認の画面でしか許可できない（Claude Code 2.1.304 の mod の `decider: 'person'`）。`choices` は拒否だけに
		 * なり、許可の回答は断る。古いアプリは知らない項目として捨て、拒否だけのカードを出す。
		 */
		readonly answerOn?: 'pc';
		/** 読むだけの呼び出し（Claude Code 2.1.304 の `tool.check` の `isReadOnly`）。カードに印を出すだけ。 */
		readonly readOnly?: true;
		/**
		 * 答えを待つのが終わった（Antigravity CLI の許可の hook が上限を過ぎた・答えずに端末の確認の画面に任せた）。`choices` は空で、
		 * アプリと PC のチャット欄は「時間切れ（端末で答えてください）」と出して押せなくする。古いアプリは知らない項目として捨て、
		 * 選択肢の無いカードを出す。
		 */
		readonly expired?: true;
	};

export function paradisIsCodexDaemonApprovalInteraction(interactionId: string): boolean {
	return interactionId.startsWith('codex:') || interactionId.startsWith('codex-status:');
}

/**
 * 現在モバイルへ提示すべき interaction を決める。未回答の質問を承認より優先する。
 *
 * 承認と質問はエージェント側で同時に成立しないが、tool_use_id を伴わない PermissionRequest から
 * 作られた pendingApproval は合成IDになり PostToolUse と一致しないためターン終了まで解除されない。
 * 承認を先に返していた頃は、それが後続の質問を覆い隠してモバイルからの回答が全て
 * stale-interaction で弾かれていた（「質問なのに許可/拒否しか出ず、押しても効かない」の実体）。
 *
 * 逆向きの固着（質問が承認を永久に覆う）を防ぐため、pendingQuestions 側にも
 * ターン終了での解除経路（ParadisAgentChatTailer.clearPendingQuestions）を用意してある。
 */
export function paradisPickCurrentInteraction(
	messages: readonly IParadisAgentChatMessage[],
	pendingQuestions: ReadonlySet<string>,
	pendingApproval: Extract<IParadisAgentInteraction, { readonly kind: 'approval' }> | undefined,
): IParadisAgentInteraction | null {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.kind === 'question' && message.toolUseId !== undefined && pendingQuestions.has(message.toolUseId)) {
			return { kind: 'question', id: message.questionGroup ?? message.toolUseId };
		}
	}
	return pendingApproval ?? null;
}



// ---- デスクトップのチャット表示が中継から会話を引く口 ---------------------------------------------
//
// モバイル中継のチャネル（PARADIS_MOBILE_RELAY_CHANNEL）にそのまま載る。読むだけで、モバイルへは
// 何も送らない。モバイル連携を無効にしていても中継は shared process で動いているので同じ値が引ける。

/** 差分取得の起点。前回受け取った {@link IParadisAgentChatView} の epoch と rev をそのまま渡す。 */
export interface IParadisAgentChatCursor {
	readonly epoch: string;
	readonly rev: number;
}

/**
 * PC から OpenCode へ渡した操作の結果。`unconfirmed` は、OpenCode が受け取ったのに結果が返らなかった（動いたかもしれない）。
 * 送り直すと二重になりうるので、PC のターミナルで確かめてもらう。
 */
export type ParadisOpenCodeDesktopActionResult = boolean | 'unconfirmed';

/** デスクトップのチャット表示が引く、1ペイン分の会話の写し。 */
export interface IParadisAgentChatView {
	/** Exact OpenCode identity for PC-side API controls; never included in mobile snapshots. */
	readonly sessionId?: string;
	readonly token: string;
	readonly agent: ParadisAgentKind;
	/** 会話の読み取りを始め直すたびに変わる識別子。変わったら手元の履歴は捨てる。 */
	readonly epoch: string;
	/** 次に振られる rev。次回の差分取得の起点になる。 */
	readonly rev: number;
	/** true なら messages は保持している全量（手元を置き換える）。false なら起点より後の差分だけ。 */
	readonly reset: boolean;
	readonly messages: readonly IParadisAgentChatMessage[];
	/** reset のとき、保持の上限でこれより前の会話が落ちている。 */
	readonly truncated?: boolean;
	/**
	 * SSH の接続先の会話を、末尾の窓だけ手元へ写して読んでいる（これより前の会話は写していない）。差分のときも毎回載せる。
	 */
	readonly copyPartial?: true;
	readonly info?: IParadisAgentSessionInfo;
	/** 会話ログに書かれる前の、生成中・実行中の様子。 */
	readonly live: IParadisAgentLiveState | null;
	/** 利用者の回答を待っている質問・承認。 */
	readonly interaction: IParadisAgentInteraction | null;
	/** interaction が承認のとき、許可を求めた操作の中身（スマホへは送らない）。 */
	readonly approvalOperation?: IParadisAgentApprovalOperation;
	/** interaction が質問のとき、その質問群（TUI の質問順）。 */
	readonly pendingQuestions?: readonly IParadisAgentChatMessage[];
	/**
	 * Codex の非同期の質問（`request_user_input_async`）のうち、まだ答えていないもの（出た順）。`interaction` とは別に持ち、
	 * ターンが終わっても残る。返信の発言を記録で読んだら消える。Codex のペインでなければ無い。
	 */
	readonly asyncQuestions?: readonly IParadisCodexAsyncQuestion[];
	/** エージェントがターンを処理している（入力待ちではない）。 */
	readonly busy: boolean;
	/** SessionEnd を受けた（エージェントが終わった）。次の hook が来るまで立つ。 */
	readonly agentExited?: boolean;
}

/**
 * スラッシュコマンドの候補1件。モバイルへ送っているコマンド一覧（mobileRelay の
 * paradisBuildAgentCommandCatalog）と同じ形。
 */
export interface IParadisAgentChatCommand {
	readonly name: string;
	/** 入力欄へ入れる文字列（先頭の `/` を含む）。 */
	readonly insertText: string;
	readonly description: string;
	readonly argumentHint?: string;
	readonly kind: 'command' | 'skill' | 'prompt';
	/** 並びは実際に効く順で、同じ名前が重なることがある（先にある方が動く）。 */
	readonly source: 'built-in' | 'user' | 'project' | 'plugin' | 'mcp';
	/** `source: 'plugin'` のとき、足したプラグインの名前。 */
	readonly plugin?: string;
}

/**
 * 会話がまだ見つからない間に、チャット表示が出す案内（Bot の会話のペインなど、いつもチャット表示にするペインで呼ぶ側が渡す）。
 * `notice` は会話の欄に出す 1 行。`band` があれば、入力欄の上に「ターミナルを開く」の帯を出す（初回設定・ログイン・許可の
 * 画面で止まっているときなど、吹き出しでは進められない場面）。
 */
export interface IParadisAgentChatGuide {
	readonly notice: string;
	readonly band?: { readonly title: string; readonly detail?: string };
	/** 会話が無くても入力欄から送れる（起こしたばかりで会話の記録がまだ無い・眠った会話は送ると起こす）。既定は送れない。 */
	readonly sendable?: boolean;
}

/** 取り寄せた画像の実体。 */
export interface IParadisAgentChatImageData {
	readonly mediaType: string;
	/** base64。 */
	readonly data: string;
}

/**
 * shared process のモバイル中継サービスが追加で公開する、デスクトップのチャット表示向けの口（IPC 契約）。
 */
export interface IParadisAgentChatSource {
	/** 見ているペインの会話が変わった。受け取った側は該当するペインだけを取り直す。 */
	readonly onDidChangeAgentChat: Event<readonly string[]>;
	/**
	 * このウィンドウのペインを知らせる。一定時間ごとに送り直す（送られなくなったウィンドウの分は期限で
	 * 外れる）。tokens のペインは、モバイルとつないでいなくても質問・承認の中身を hook から拾う
	 * （チャットを開く前に出た質問もカードにできるよう、チャットを開いていないペインも含める）。
	 * 変化を知らせる（onDidChangeAgentChat）のは visible のペイン（チャット表示中）だけ。
	 */
	watchAgentChat(watcherId: string, tokens: readonly string[], visible?: readonly string[]): Promise<void>;
	/** 起点より後の差分（起点が合わなければ全量）。セッションが確定していないペインは undefined。 */
	getAgentChat(token: string, cursor: IParadisAgentChatCursor | undefined): Promise<IParadisAgentChatView | undefined>;
	/**
	 * 会話が無いペインの理由。`ambiguous` は、ペインでエージェントが動いているのに、同じフォルダで会話が 2 つ以上動いていて
	 * どれか決められない（作業フォルダからは推測しない）。
	 */
	getAgentChatUnavailable?(token: string): Promise<'ambiguous' | undefined>;
	/** 切り詰めて渡したメッセージの全文。保持期限を過ぎていれば undefined。 */
	getAgentChatFullText(token: string, epoch: string, rev: number): Promise<string | undefined>;
	/** メッセージに付いていた画像の実体。保持期限を過ぎていれば undefined。 */
	getAgentChatImage(token: string, epoch: string, rev: number, index: number): Promise<IParadisAgentChatImageData | undefined>;
	/** そのペインのエージェントで使えるスラッシュコマンド。 */
	getAgentChatCommands(token: string): Promise<readonly IParadisAgentChatCommand[]>;
	/** Send once to an exact OpenCode session through its registered frontend, without PTY keys. */
	sendOpenCodeAgentMessage?(token: string, sessionId: string, text: string): Promise<ParadisOpenCodeDesktopActionResult>;
	answerOpenCodeAgentQuestions?(token: string, sessionId: string, interactionId: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<ParadisOpenCodeDesktopActionResult>;
	answerOpenCodeAgentApproval?(token: string, sessionId: string, interactionId: string, choiceId: string): Promise<ParadisOpenCodeDesktopActionResult>;
	/**
	 * Whether the pane's OpenCode session with this resume key is registered and waiting for input (a small answer for the
	 * resume readiness poll, instead of the whole conversation).
	 */
	getOpenCodeReadiness?(token: string, resumeKey: string): Promise<'ready' | 'pending' | 'unregistered'>;
	/**
	 * Antigravity CLI の会話を写しているペインと、その会話の ID（子の会話は含まない）。「その会話が今ターミナルで開いているか」の
	 * 判定に使う。agy は終わりを hook で知らせないので、終わった後のペインも含む。`lastHookAt` はそのペインでその会話の hook を
	 * 最後に受けた時刻、`restoredAt` は前回の起動から引き継いだ控えを読み戻した時刻（どちらも epoch ms）。
	 */
	listAntigravityPaneSessions?(): Promise<readonly { readonly token: string; readonly sessionId: string; readonly lastHookAt?: number; readonly restoredAt?: number }[]>;
	/**
	 * Codex の app-server 経由の承認（id が `codex:` で始まるもの）に答える。キーを打つ承認は
	 * 画面側が TUI へ打鍵するので、ここは通らない。答えられたら true。
	 * `denyMessage` は拒否（`no`）に添える指示（Claude Code の mod が待っている承認だけ。キーの経路には落とさない）。
	 */
	answerAgentChatApproval(token: string, interactionId: string, choiceId: string, denyMessage?: string): Promise<boolean>;
	/**
	 * Claude Code の質問に、mod（Claude Mods）が待っていれば値で答える（キーを打たない）。'none' なら mod が待っていないので、
	 * 呼び出し側はキーの経路へ。その質問の claim を取った後に呼ぶ。
	 */
	answerAgentChatQuestionViaMod?(token: string, interactionId: string, answers: readonly ParadisAgentQuestionAnswer[]): Promise<'answered' | 'locked' | 'none'>;
	/**
	 * Antigravity CLI の許可の「許可」で、許可の hook の待ちを答えを決めずに終わらせる（agy が自分の許可の画面を出し、そこへ
	 * 測ったキーを打つ。paradisAntigravityAnswerKeys.ts）。その承認の claim（{@link claimAgentChatInteraction}）を取った後に呼ぶ。
	 * カードがまだ答えを待っていれば true（hook が待っていなかったときも）。shared process のチャネル越しに呼ぶ（ProxyChannel の
	 * 代理はどの名前も関数を返すので、古い shared process では呼んだときの失敗として返る。呼ぶ側は失敗を「答えられない」として扱う）。
	 */
	releaseAgentChatAntigravityApproval?(token: string, interactionId: string): Promise<boolean>;
	/**
	 * Antigravity CLI のペインの画面に agy の許可の画面が出ているのを窓が見つけた（`screen` はその画面）。許可の hook が待たなかった
	 * 許可なら、画面のその許可だと確かめてカードを出す（答えは画面へのキー）。カードを出したら、その承認の id と画面で照らす一片。
	 */
	noteAgentChatAntigravityPrompt?(token: string, screen: string): Promise<{ readonly id: string; readonly piece: string } | undefined>;
	/** 画面で見つけて作った Antigravity CLI の許可のカード（hook が待っていない。拒否は画面への Esc）か。 */
	isAgentChatAntigravityScreenCard?(token: string, interactionId: string): Promise<boolean>;
	/**
	 * 質問・承認へ打鍵で答える前に、モバイルと同じ claim を取る（同じ interaction へ2か所から同時に
	 * 打鍵しないため）。取れなければ false。
	 */
	claimAgentChatInteraction(token: string, kind: 'question' | 'approval', id: string): Promise<boolean>;
	/** claim を返す。sent なら TUI が消費するまで（最長 60 秒）同じ interaction への回答を受け付けない。 */
	releaseAgentChatInteraction(token: string, kind: 'question' | 'approval', id: string, sent: boolean): Promise<void>;
	/**
	 * 画面に確認が出ていたのを見た承認（`interactionIds`）について、その確認が消え、エージェントが作業を続けているのを
	 * 画面で見た（ターミナルのキーで答えた）。答え終えたものとして外し、その後もまだ答えていない承認が残っていれば true
	 * （空の `interactionIds` で、残りがあるかだけを確かめられる）。古い shared process には無い。
	 */
	settleAgentChatApprovalsOffScreen?(token: string, interactionIds: readonly string[]): Promise<boolean>;
	/**
	 * PC の Claude Code で、承認・質問以外の画面（`/model`・`/config` など）が開いているか（agent.panel.v1 と同じく
	 * Claude Mod に聞く）。mod が入っていない・古い・答えない、作業中・承認や質問を待っている・圧縮中、Claude Code 以外は
	 * undefined（分からない）。古い shared process には無い。
	 */
	isAgentChatDialogOpen?(token: string): Promise<boolean | undefined>;
}
