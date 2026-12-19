/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * PC ⇔ モバイルの公開ワイヤの互換の窓と、機能（capability）の広告（Orca W2-17）。
 *
 * **このファイルは import を持たない。** モバイルアプリ（`app/mobile`）が相対パスで直接 import し、
 * PC とアプリで同じ判定を使う（同じ関数なので、両側の結論が食い違わない）。何かを import すると
 * アプリのバンドルに VS Code 本体が引きずり込まれて壊れる。
 *
 * 版の上げ方（NOTES.md「PC とアプリの互換の窓」に同じ規則）:
 * - 任意項目・新しいメッセージの種類・無視できるイベントを**足すだけなら版を上げない**。
 *   代わりに capability を1つ足し、相手が広告しているときだけ使う
 * - メッセージや必須項目の削除、既存項目の意味（単位・null の可否）の変更、フレーミング・暗号・
 *   認証の変更をしたときだけ {@link PARADIS_MOBILE_PROTOCOL_VERSION} を上げる
 * - 上げても古い相手と話し続けられるなら、`MIN_COMPATIBLE_*` は据え置く（窓が広がる）。
 *   古い相手を切るときだけ `MIN_COMPATIBLE_*` を上げる
 */

/**
 * この版（PC・アプリ共通）が話す公開ワイヤの版。
 *
 * 版 4（2026-10-05、読み上げのストリーミング Q203 C）: 送る仕組み（mux）を作り替えた。16KiB を超えるフレームは
 * 送信 ID 付きの断片に切り、断片ごとに優先度で送る順を決める（`paradisMobileMux.ts`・`paradisMobileSendQueue.ts`）。
 * 断片の形を版 3 の相手は組み立てられないので、PC・アプリとも版 3 の相手とは接続しない（更新の案内だけ出す）。
 */
export const PARADIS_MOBILE_PROTOCOL_VERSION = 4;
/** PC がまだ受け入れる、いちばん古いアプリの版（PC がビルド時に決める）。 */
export const PARADIS_MOBILE_MIN_COMPATIBLE_MOBILE = 4;
/** アプリがまだ受け入れる、いちばん古い PC の版（アプリがビルド時に決める）。 */
export const PARADIS_MOBILE_MIN_COMPATIBLE_PC = 4;

/**
 * capability の名前。`<領域>.<機能>.v<N>` の小文字で書く（例 `scm.push.v1`）。
 * 意味を変えるときは名前を変えずに `v<N>` を上げ、古い名前は相手が使わなくなるまで広告し続ける。
 *
 * 足すときは、ここに名前を足し、実装した側の一覧（{@link PARADIS_MOBILE_PC_CAPABILITIES} /
 * {@link PARADIS_MOBILE_APP_CAPABILITIES}）にも足す。
 */
export const ParadisMobileCapability = {
	/** State を gzip で受け取れる / 送れる（従来の `stateEncoding` の交渉と同じ意味）。 */
	StateGzip: 'state.gzip.v1',
	/** ターミナルの epoch / seq / ack による同期。 */
	TermSync: 'term.sync.v1',
	/** fs のアップロードを 2 進で運べる（従来の `fsUploadEncoding: 'fs-binary-v1'` と同じ意味）。 */
	FsUploadBinary: 'fs.upload-binary.v1',
	/** 音声通知の MP3 をリレー経由で配る（従来の `voiceClips: 'relay-v1'` と同じ意味）。 */
	VoiceClips: 'voice.clips.v1',
	/**
	 * 音声通知を合成しながら流す（`voice-stream-start` → 2 進の断片 `PVS\x01` → `voice-stream-end`。
	 * `paradisMobileVoiceStream.ts`）。PC とアプリの両方が広告しているときだけ流し、そうでなければ 1 本まるごとの
	 * `voice-clip`（`gainDb` 付き）を送る。
	 */
	VoiceStream: 'voice.stream.v1',
	/** スペースのメモの版（`updatedAt`）と、noteSet の `base` / `op`（W2-16。`paradisMobileSpaceNoteSet.ts`）。 */
	NoteCas: 'note.cas.v1',
	/** 差分レビューの確認済みの印を PC に保存する（W2-14。`reviewGet` / `reviewSet`）。 */
	ReviewStore: 'review.store.v1',
	/** 差分の行へのメモと、エージェントへの送信（W2-28。`reviewNoteAdd` など）。 */
	ReviewNotes: 'review.notes.v1',
	/** 確認済みのファイルだけのステージ（W2-28。`reviewStage`）。 */
	ReviewStage: 'review.stage.v1',
	/** fs の `openUrl` で、URL を PC の内蔵ブラウザで開ける（W2-31。スマホのターミナルで押した localhost など）。 */
	BrowserOpenUrl: 'browser.open-url.v1',
	/** fs の `resolveLink` が任意の `terminalKey` を受け、そのターミナルの作業フォルダを基準に相対パスを解く（W2-31）。 */
	FsResolveLinkTerminal: 'fs.resolve-link.terminal.v1',
	/** PC の［PC の幅に戻す］: PC は `viewport-revoked` を送り `viewport` の `reclaim` を受ける／アプリはそれを受けて［再び合わせる］を出す（W2-19）。 */
	TermViewportTakeback: 'term.viewport.takeback.v1',
	/** 承認に PC の画面の番号付きの選択肢で答えられる（agent の `approval-options` と `opt:<n>`。W2-21）。 */
	AgentApprovalOptions: 'agent.approval.options.v1',
	/** 会話の古い発言をさかのぼって読める（agent の `history`。W2-30）。 */
	AgentHistoryPage: 'agent.history.page.v1',
	/** 終わった会話を開き直して続きを頼める（scm の `agentSessions` / `agentSessionPreview` / `agentSessionResume`。W2-29）。 */
	AgentResume: 'agent.resume.v1',
	/** status の `upstream` / `ahead` / `behind` と、`push` / `fetch` / `pull`（W2-15。`paradisMobileScmSync.ts`）。 */
	ScmSync: 'scm.sync.v1',
	/** `commitSafe`（失敗したらステージを戻して要約を返す）と `commitFix`（エージェントに直してもらう）（W2-15）。 */
	ScmCommitRecover: 'scm.commit-recover.v1',
	/** ファイルごとの `stage` / `unstage`（W2-15）。 */
	ScmStageFile: 'scm.stage-file.v1',
	/** `prView`（PR の状態と CI のチェック）と `prFixChecks`（W2-36。`paradisMobilePullRequest.ts`）。 */
	PrView: 'pr.view.v1',
	/** `prMerge`（見た時点の head に固定してマージ）（W2-36）。 */
	PrMerge: 'pr.merge.v1',
	/** notify の `visibility` に `visibility-ack` を返し、裏に回ったスマホへはプッシュで送る（W2-34。`paradisMobileVisibility.ts`）。 */
	BackgroundGrace: 'conn.background-grace.v1',
	/** browser の `input` の `kind: 'key'`（Enter・Backspace・Tab・矢印・Esc など。`paradisMobileBrowserKeys.ts`）。 */
	BrowserKeys: 'browser.keys.v1',
	/** agent の snapshot / delta の任意項目 `monitors`（Claude Code の Monitor の一覧。`paradisAgentMonitors.ts`）。 */
	AgentMonitors: 'agent.monitors.v1',
	/**
	 * agent の snapshot / delta の任意項目 `shells`・`shellsAt`・`shellsAccess`（Claude Code のバックグラウンドのシェル。
	 * `paradisAgentShells.ts`）と、要求 `shell-output`（出力の末尾）・`action/stopShell`（Claude Mods の TaskStop で止める）。
	 */
	AgentShells: 'agent.shells.v1',
	/** browser の `targets` の `windowId` / `ws` で、そのスペースのページだけを返す。fs の `openUrl` の `ws`（`paradisMobileBrowserProtocol.ts`）。 */
	BrowserSpace: 'browser.space.v1',
	/** browser の通知 `page`（URL・題名・読み込み中・戻る/進むの可否）と入力 `stop` / `open`。 */
	BrowserPage: 'browser.page.v1',
	/** browser の通知 `focus`（ページの入力欄のフォーカスと中身）と入力 `replace`。 */
	BrowserFocus: 'browser.focus.v1',
	/** fs の要求 `bookmarks` と通知 `bookmarksChanged`（PC の内蔵ブラウザのブックマーク）。 */
	BrowserBookmarks: 'browser.bookmarks.v1',
	/** browser の `t: 'cursor'`（エージェントのカーソルの写し。`paradisMobileBrowserProtocol.ts`）。PC はアプリが広告しているときだけ送る。 */
	BrowserCursor: 'browser.cursor.v1',
	/** fs の `list` の各項目に任意の `ignored: true`（.gitignore で無視されている。ファイルの一覧で名前を灰にする）。 */
	FsIgnored: 'fs.ignored.v1',
	/** fs の `iconTheme`（PC で選んでいるファイルアイコンのテーマの対応表）と `iconSvgs`（アイコンの SVG）。 */
	FsIconTheme: 'fs.icon-theme.v1',
	/** noteSet の `op` の `kind: 'remove'`（チェック項目の削除）と `kind: 'edit'`（チェック項目の文言の書き換え）。 */
	NoteTaskOps: 'note.task-ops.v1',
	/** scm の `fileAt`（HEAD・インデックス・作業ツリーにあるファイルのバイト列。差分の画面の「表示」・画像の比較・Office の Raw に使う）。 */
	ScmFileAt: 'scm.file-at.v1',
	/** scm の `wordDiff`（PC の Word 差分を、スペースの中のパスと比べる側の指定だけで頼める。差分の画面の「差分」）。 */
	ScmWordDiff: 'scm.word-diff.v1',
	/**
	 * scm の `renderedDiff`（Markdown のプレビュー差分を 1 列の HTML で返す。差分の画面の Markdown の「差分」）。
	 * Markdown だけ。HTML のプレビュー差分は、この版の PC が扱えないので別の capability で足す。
	 */
	ScmRenderedDiff: 'scm.rendered-diff.v1',
	/**
	 * scm の `renderedDiff` が HTML（`.html`・`.htm`・`.xhtml`）も受ける（1 列のプレビュー差分。スクリプトを外し、
	 * CSS・画像は今の作業ツリーのものを埋め込む）。`scm.rendered-diff.v1` だけのアプリは HTML を頼まないので印を分ける。
	 */
	ScmRenderedDiffHtml: 'scm.rendered-diff-html.v1',
	/**
	 * 使用量を全PCで合計するための情報。desktop state の `machineIdHash` と `renderers[].host.machineIdHash`
	 * （機械の印）、`github` の `account`、`limits` の Codex の `accountId`、`usage`・`rtk`・`limits`・`github` の
	 * `fetchedAt`・`stale`、時間内に返せないときの `{ error, code: 'no-response' }`（50 秒）。
	 */
	UsageMachineId: 'usage.machine-id.v1',
	/**
	 * 通知の中身（`paradisNotifyCompose.ts`。PC だけが広告する）。本文に最後の発言・承認の中身・質問文を入れ、
	 * `category`・`agent`・`tab`・`detail`・`interactionId` を載せ、失敗を `agent-error` で送り、notify の `prefs` の
	 * `includeContent` を読む。アプリ側の対応は、プッシュの時点ではセッションが無く capability を引けないため、
	 * `prefs` に `includeContent` が入っているか（＝それを知っているアプリか）で見分ける。
	 */
	NotifyContent: 'notify.content.v1',
	/**
	 * 質問の選択肢の `preview`、質問の interaction の `answerVia`、回答の `notes` と `kind: 'notes'`（メモ。preview のある質問だけ、
	 * `answerVia: 'mod'` のときだけ）。
	 */
	AgentQuestionNotes: 'agent.question.notes.v1',
	/** agent の `action/clarifyQuestion`（「質問に答えずに話す」。`answerVia: 'mod'` のときだけ）。 */
	AgentQuestionChat: 'agent.question.chat.v1',
	/**
	 * fs の `attachment`（モバイルから上げた添付画像を、置き場 `<userData>/User/paraMobileUploads/` の直下の名前で読む。
	 * `variant: 'thumb'` は長辺 512px の JPEG、`'full'` は原寸。`paradisMobileAttachmentRequests.ts`）。
	 */
	FsAttachment: 'fs.attachment.v1',
	/**
	 * fs の `sysres` の任意の `history`（`tier`・`since`・`instanceId`・`maxPoints`）と、応答の任意の `history`
	 * （マシン全体の使用率の時系列。`paradisSystemUsage.ts` の `IParadisSystemUsageResponse`）・`historyUnavailable`。
	 * `sysres` をウィンドウを名指しして送ると、SSH のウィンドウなら接続先のマシンの値を返す。
	 */
	SystemHistory: 'system.history.v1',
	/**
	 * 承認の interaction の任意項目 `request`（操作の中身。`paradisAgentApprovalRequest.ts`）・`suggestionScope`・`answerVia`・
	 * `answerOn: 'pc'`（PC の端末の確認の画面でしか許可できない。`choices` は拒否だけ）・`readOnly`（読むだけの呼び出し）、
	 * `expired`（答えを待つのが終わった。`choices` は空で、端末で答える。Antigravity CLI の許可の hook の待ち）、
	 * `approval-options` の応答の任意項目 `warning`（選択肢の上の警告の行）、`action/answerApproval` の `message`
	 * （拒否に添える指示。`answerVia: 'mod'` のときだけ）。
	 */
	AgentApprovalDetail: 'agent.approval.detail.v1',
	/**
	 * agent の `command-catalog` の要求の `format: 2` と、その応答（`format: 2`）。一覧は実際に効く順で、同じ名前が重なっても両方を
	 * 含み、出どころに `plugin`（`plugin` にプラグインの名前）・`mcp` を使う。上限は 500 件。送った発言をエージェントが
	 * 「そのコマンドは無い」と断ったら、`action-result` を `code: 'unknown-command'` で返す（古いアプリにも返す）。
	 */
	AgentCommandsV2: 'agent.commands.v2',
	/**
	 * agent の snapshot・delta の `panel`（承認・質問以外の画面が PC の Claude Code で開いている。閉じたら `null`）と、それを
	 * Esc で閉じる要求 `action/closePanel`。mod（Claude Mods 1.2.0 以降）が開いていると答えたときだけ送る・打つ。
	 */
	AgentPanel: 'agent.panel.v1',
	/**
	 * agent の snapshot・delta の `pcDraft`（PC の Claude Code の入力欄の書きかけの先頭 400 字 `{ text, truncated }`、無くなったら・
	 * 分からなくなったら `null`）。
	 * 書きかけには秘密が入りうるので、PC はこれを広告したアプリが見ている会話へだけ、E2E の agent チャネルで送る。アプリは保存しない。
	 * 入力欄の mod（Claude Code 2.1.300 以降）が知らせたときだけ届く。
	 */
	AgentPcDraft: 'agent.pc-draft.v1',
	/**
	 * アプリが、預かった送信を確認なしで送ってよくない種類（記述の `resume.sendQueuedWithoutConfirm` が false。Antigravity CLI）の
	 * ペイン宛てでは、会話の指紋が一致しても必ず利用者に確かめる。PC はこれを広告したアプリへだけ、その種類のペインの
	 * `info.resumeKey` を送る（広告しない古いアプリは、指紋が一致すると確認なしで送るため）。
	 */
	AgentQueuedSendConfirm: 'agent.queued-send-confirm.v1',
	/**
	 * 「人が答えるもの」の台帳の 1 件をスマホの要対応に出す（`paradisMobileHumanAsks.ts`。PC だけが広告する）。Desktop State の
	 * 任意項目 `humanAsks`（件数と印だけ）と、fs の `humanAsks`（一覧）・`humanAskAnswer`（opId 付きで答える）。中身は要求した
	 * アプリにだけ返るので、古いアプリには届かない。アプリは広告している PC にだけ要求し、件数を要対応に足す。
	 */
	HumanAsk: 'human-ask.v1',
	/**
	 * fs の `voiceUsage`（読み上げの Aivis・ElevenLabs の使用量。キーは送らず、キーの印 `keyId` だけを付ける。
	 * `paradisMobileVoiceUsage.ts`）。
	 */
	VoiceUsage: 'usage.voice.v1',
	/**
	 * notify の `visibility` の `keep: 'voice'`（音声通知のために裏でもソケットを保つアプリが「裏に回った」を知らせる。
	 * PC はプッシュへ切り替えるが、30 秒の保持の期限でセッションを捨てない。`paradisMobileVisibility.ts`）。
	 */
	NotifyVisibilityVoice: 'notify.visibility-voice.v1',
	/**
	 * State の要求の `known: { desktopEpoch, revision }` と、変わっていなければ返す `{ t: 'unchanged', desktopEpoch, revision }`
	 * （設計 4 章 #14。state.delta.v1 の第 1 段）。アプリが広告し、要求に `known` を載せたときだけ返す。
	 */
	StateUnchanged: 'state.unchanged.v1',
	/**
	 * scm の `reviewNoteAdd` の `noteId`（アプリが振るメモの id。押し直し・送り直しで同じ id を使う）。PC は同じ id の
	 * 同じメモなら足さずに成功を返し、中身が違えば `code: 'note-id-conflict'` で断る（設計書 4 章の着手順 7）。
	 */
	ReviewClientNoteId: 'review.client-note-id.v1',
	/**
	 * browser の `frame-pause` / `frame-resume`。アプリが WebRTC の映像を受け取れていると確かめたら JPEG のフレームを
	 * 止めてもらい、映像が止まった・WebRTC が切れたら再開してもらう（設計書 4 章の着手順 8）。PC は再開したら
	 * すぐ 1 枚撮って送る。`webrtc-stop` と `start` でも再開する。
	 */
	BrowserFramePause: 'browser.frame-pause.v1',
	/**
	 * 通信の計測（F0）の往復時間の ping。計測しているアプリだけが browser チャネルで `metrics-ping` を送り、PC は shared
	 * process ですぐ `metrics-pong` を返す（`paradisMobileLinkMetrics.ts`）。PC が広告していなければアプリは送らない。
	 */
	MetricsPing: 'metrics.ping.v1',
	/**
	 * notify の `dismiss-sync`（アプリが最後に受け取った片付けの番号）と、その後の片付けを返す `dismiss-log`
	 * （`paradisNotifyDismissLedger.ts`。台帳はディスクに残る）。PC は許可・質問を回答の成立でも片付ける。PC だけが広告し、
	 * アプリは広告している PC にだけ `dismiss-sync` を送り、一覧で許可・質問を開いただけでは片付けを頼まない（Q241 A）。
	 */
	NotifyDismissSync: 'notify.dismiss-sync.v1',
	/**
	 * agent の snapshot / delta の任意項目 `workflows`・`workflowsAt`（Claude Code の Workflow の実行 1 つを単位にした段階・子・
	 * 状態・終わった後のトークン。`paradisAgentWorkflows.ts`）と、`shells` の各項目の任意項目 `ownerAgentId`（起動した子）。
	 * PC は子が多いと大きくなる `workflows` を変わったときだけ載せる。アプリは PC が広告しているときだけ、トークの Workflow の
	 * 行を 1 枚のカードにし、Workflow の子のシェルをペインの一覧からカードへ寄せる（古い PC・古いアプリは今の表示のまま）。
	 */
	AgentWorkflows: 'agent.workflows.v1',
	/**
	 * PC のおやすみモードをモバイルから切り替える（Q253 B。`paradisMobileDoNotDisturb.ts`）。PC だけが広告する。
	 * Desktop State の任意項目 `doNotDisturb`（PC の今の状態。変わったときだけ revision を進めて送り直す）と、
	 * fs の `dndSet`（`opId`・`enabled`・`duration`。応答は適用後の状態）。アプリは広告している PC にだけスイッチを出し、
	 * 広告しない PC には「この PC は更新すると、ここから切り替えられます」と出す（Q256）。
	 */
	NotifyDoNotDisturbRemote: 'notify.dnd-remote.v1',
	/**
	 * agent の snapshot / delta の任意項目 `sessionStatus`・`sessionStatusAt`（会話 1 本分のキャッシュの hit / miss と切れる時刻、
	 * コンテキストの使用率。`paradisAgentSessionStatus.ts`）。PC は snapshot では必ず、それ以外は変わったときだけ載せる
	 * （キャッシュの残り時間はアプリが期限の時刻から数え下げる）。アプリは PC が広告しているときだけ、コンポーザーの
	 * 「裏で動いているもの」のピルをセッションの輪に替え、シートにこのセッションの節を足す（古い PC・古いアプリは今の表示のまま）。
	 */
	AgentSessionStatus: 'agent.session-status.v1',
	/**
	 * agent の snapshot / delta の任意項目 `teams`・`teamsAt`（Claude Code のエージェントチーム 1 つを単位にしたメンバー・状態・
	 * 今やっていること・許可待ち・やりとりの要約と本文・計画。`paradisAgentTeams.ts`）。PC は変わったときだけ載せる。アプリは PC が
	 * 広告しているときだけ、トークのメンバーの起動の行を 1 枚のチームのカードにする（古い PC・古いアプリは今の表示のまま）。
	 */
	AgentTeams: 'agent.teams.v1',
	/**
	 * HTML の埋め込み画像を抜いて送る（Q325 案 A。`paradisMobileHtmlImages.ts`）。アプリは PC が広告しているときだけ、プレビューの
	 * fs `read` に `htmlImages: true` を付ける。PC は画像を抜けたら、抜いた本文と `htmlImages: { token, count }` を返し、アプリは
	 * fs の `htmlImage`（`token`・`index`）で 1 枚ずつ取り寄せる。抜く画像が無い・どちらかが古いときは、今までどおり本文だけを送る。
	 */
	FsHtmlImages: 'fs.html-images.v1',
	/**
	 * agent の snapshot / delta の任意項目 `asyncQuestions`（Codex の非同期の質問 `request_user_input_async` のうち、まだ答えて
	 * いないもの。`paradisCodexAsyncQuestions.ts`）と、会話のメッセージの任意項目 `questionReplies`（返信の発言を読んだもの）。
	 * PC は Codex の会話で変わったときだけ載せ、全部答えたら空の配列を送る。答えはアプリが決まった形の発言に組み立て、
	 * 普通の `action/sendMessage` で送る（古い PC でも同じ発言として届く）。アプリは PC が広告しているときだけ専用のカードを出す。
	 */
	AgentAsyncQuestions: 'agent.async-questions.v1',
	/**
	 * fs の `absolutePath`（`ws`・`path`。スペースの中の相対パスを、ファイルがある機械の OS で通用する絶対パスにして返す。
	 * SSH 先・Windows の区切りも直す。`paradisMobileAbsolutePath.ts` / `paradisMobileAbsolutePathRequests.ts`。Q548）。PC だけが広告する。
	 * アプリは行の長押しのメニューで「絶対パスをコピー」を押したときだけ問い合わせ、広告しない PC では項目を薄くして
	 * 「PC の Para Code を更新すると使えます」と出す。絶対パスは端末に残さない。
	 */
	FsAbsolutePath: 'fs.absolute-path.v1',
	/**
	 * fs の `find`・`grep` の省略できる `dir`（スペースの根からの相対のフォルダ）。その中だけを探す（ripgrep に絞り込み先として渡す）。
	 * フォルダは realpath でスペースの中にあることを確かめ、外へ出るシンボリックリンク・`..`・絶対パスは断る。返すパスは根からの相対のまま。
	 * PC だけが広告する。アプリはフォルダの長押しのメニューの「このフォルダを検索」を、広告している PC でだけ押せるようにする。
	 */
	FsFindDir: 'fs.find-dir.v1',
	/**
	 * agent の要求 `context-breakdown`（`id`・`token`・`requestId`）で、会話のコンテキストの内訳（`/context` と同じカテゴリ別・
	 * メモリファイル別・MCP サーバー別・エージェント別・スキル別）を返す。同梱の Claude Mod が応答の終わりごとに取り、PC が会話ごとに
	 * 最後の 1 件を保存したもの（`paradisClaudeContextStore.ts`。SSH 先のペインの mod も戻りトンネルで手元へ送る）。パスはホームを `~/` に縮める。取れないとき（Codex・まだ無い）は `reason` と `error`。
	 * PC だけが広告する。アプリは広告している PC にだけ、セッションのシートのコンテキストの行から内訳へ進める。
	 */
	AgentContextBreakdown: 'agent.context-breakdown.v1',
	/**
	 * agent の attach の `liveEncoding: 'agent-live-append-v2'`（`paradisMobileAgentLivePatch.ts`）。生成中の文を 6,000 字で切らず、
	 * 64K 字の窓に収めて追記で送る。全量の `live` と差分 `liveAppend` に窓の始まりの位置 `textOffset`（先頭から落とした字数）が付く。
	 * PC だけが広告する。アプリは広告している PC にだけ v2 を求め、広告しない PC には今までどおり v1 を求める。PC は v1・交渉なしの
	 * 購読へ今までと同じ 6,000 字の形で送る。
	 */
	AgentLiveAppendV2: 'agent.live-append.v2',
	/**
	 * Bot の画面（設計の PR 16。`paradisBotsMobileFeed.ts` / `paradisBotsMobileRequests.ts`）。Desktop State の任意項目 `bots`
	 * （Bot の一覧。PC の設定 `paradis.bots.enabled` がオンの間だけ載る）とターミナルの任意項目 `botId`（そのペインの Bot。
	 * エージェントと確かめる前の行にも付く。古い PC はエージェントの行にだけ付ける）、
	 * fs の `botItems`・`botItem`・`botItemAct`・`botSuggestions`・`botSuggestionAct`・`botFile`・`botUpdate`・`botOpen`。
	 * PC だけが広告する。アプリは広告していて `bots` が届いている PC にだけ Bot の節を出す（設定がオフの PC は `bots` を送らず、
	 * 要求は `code: 'disabled'` で断る）。
	 */
	BotsPage: 'bots.page.v1',
	/**
	 * Bot の一覧の 1 行に、PC の帯と同じ様子の元（`sleeping`: 会話が眠っている、`halt`: 会話のエージェントが止まっている理由）を
	 * 載せる。PC だけが広告し、`bots.page.v1` と一緒に出し入れする。アプリは広告している PC でだけ「眠っています」「終了しました」
	 * などを出し、顔を `sleeping` の有無で眠り・止まりに分ける（広告しない古い PC では今までの文と顔のまま）。
	 */
	BotsStatus: 'bots.status.v1',
	/**
	 * Bot のページの「定期実行」の節（`paradisBotsMobileRuns.ts` / `paradisBotsMobileRunRequests.ts`）。fs の `botRuns`（その Bot の
	 * 定期実行と一回きりのタイマーの一覧・次の時刻・前の結果）と `botRunAct`（止める・再開する・まだ走っていないタイマーを
	 * 取りやめる。作る・変える・今すぐ走らせるは PC だけ）。PC だけが広告し、`bots.page.v1` と一緒に出し入れする。アプリは
	 * 広告している PC でだけ節を出す。
	 */
	BotsRuns: 'bots.runs.v1',
	/**
	 * Bot のページの会話タブ（設計の Q693-8 の PR 1）。fs の `botChat`（最後の会話を、起きていても眠っていても構造化した会話でも
	 * 会話の記録のファイルから読む。返事の `kind` で会話がどこで動いているかを知らせる）と `botChatSend`（文を送る。眠っていれば
	 * PC の窓を前に出さずに裏で起こす。持ち主の発言として起こし合いの深さを外す）。PC だけが広告し、`bots.page.v1` と一緒に
	 * 出し入れする。広告しない古い PC では、アプリは今の「PC で起動して開く」のカードのまま。
	 */
	BotsChat: 'bots.chat.v1',
	/**
	 * 会話タブのカード（設計の Q693-8 の PR 3）。`botChat` の返事の `card`（構造化した会話が待っている許可・計画の確認・質問。1 度に
	 * 1 枚）と、fs の `botChatAnswer`（PC の窓で答えるのと同じ口へ渡す。今の会話の今のカードと違えば `gone` で断る）。PC だけが
	 * 広告し、`bots.page.v1` と一緒に出し入れする。広告しない古い PC では、アプリは今までどおり「セッションの画面か PC で答える」。
	 */
	BotsChatCards: 'bots.chat.cards.v1',
	/**
	 * PC の「スペース」の一覧のセクション（Q700。`paradisMobileSections.ts`）。Desktop State のリポジトリの項目に任意項目 `section`
	 * （プロジェクトのセクションの id・名前・`#rrggbb` の色）、ワークツリーの項目に `spaceSection`（スペースのセクションの id・名前）を
	 * 載せる。並びは今までどおり項目の順（PC がセクション順に揃えている）。開閉は送らない。PC だけが広告し、アプリは広告している PC で
	 * だけ一覧のグループに「セクション」を出す。同じ版から、項目の `color` もパレット id ではなく `#rrggbb` で送る（広告の有無に関わらず。古いアプリも hex なら正しく描く）。
	 */
	StateSections: 'state.sections.v1',
	/**
	 * Rex 連携（`src/vs/paradis/contrib/rexBridge/common/paradisRexProtocol.ts`）。term チャネルの `t: 'rex-*'` の JSON と、
	 * `terminalKey` が `rex:` で始まる出力の data。アプリは PC が広告しているときだけ `rex-*` を送り、PC はアプリが広告して
	 * いるときだけ答える。連携のオン・オフや端末の許可は、広告ではなく `rex-list` の `status` で知らせる。
	 */
	RexTerminal: 'rex.terminal.v1',
	/**
	 * Rex のペインをスマホの大きさに合わせる口（`paradisRexProtocol.ts` の `rex-fit`・`rex-unfit`・`rex-fit-state`）。
	 * PC だけが広告する。アプリは広告している PC で、`rex-list` に `fit: true` が載っているときだけ `rex-fit` を送る。
	 * 古い PC は知らない `t` を捨てるので、広告の無い PC ではアプリは今までどおり縮めて表示する。
	 */
	RexFit: 'rex.fit.v1',
} as const;

/** この PC のビルドが実装している capability。State の `capabilities` で広告する。 */
export const PARADIS_MOBILE_PC_CAPABILITIES: readonly string[] = [
	ParadisMobileCapability.StateGzip,
	ParadisMobileCapability.TermSync,
	ParadisMobileCapability.FsUploadBinary,
	ParadisMobileCapability.VoiceClips,
	ParadisMobileCapability.VoiceStream,
	ParadisMobileCapability.NoteCas,
	ParadisMobileCapability.ReviewStore,
	ParadisMobileCapability.ReviewNotes,
	ParadisMobileCapability.ReviewStage,
	ParadisMobileCapability.BrowserOpenUrl,
	ParadisMobileCapability.FsResolveLinkTerminal,
	ParadisMobileCapability.TermViewportTakeback,
	ParadisMobileCapability.AgentApprovalOptions,
	ParadisMobileCapability.AgentHistoryPage,
	ParadisMobileCapability.AgentResume,
	ParadisMobileCapability.ScmSync,
	ParadisMobileCapability.ScmCommitRecover,
	ParadisMobileCapability.ScmStageFile,
	ParadisMobileCapability.PrView,
	ParadisMobileCapability.PrMerge,
	ParadisMobileCapability.BackgroundGrace,
	ParadisMobileCapability.BrowserKeys,
	ParadisMobileCapability.AgentMonitors,
	ParadisMobileCapability.BrowserSpace,
	ParadisMobileCapability.BrowserPage,
	ParadisMobileCapability.BrowserFocus,
	ParadisMobileCapability.BrowserBookmarks,
	ParadisMobileCapability.FsIgnored,
	ParadisMobileCapability.FsIconTheme,
	ParadisMobileCapability.NoteTaskOps,
	ParadisMobileCapability.ScmFileAt,
	ParadisMobileCapability.ScmWordDiff,
	ParadisMobileCapability.ScmRenderedDiff,
	ParadisMobileCapability.ScmRenderedDiffHtml,
	ParadisMobileCapability.UsageMachineId,
	ParadisMobileCapability.NotifyContent,
	ParadisMobileCapability.AgentQuestionNotes,
	ParadisMobileCapability.AgentQuestionChat,
	ParadisMobileCapability.FsAttachment,
	ParadisMobileCapability.SystemHistory,
	ParadisMobileCapability.AgentShells,
	ParadisMobileCapability.AgentApprovalDetail,
	ParadisMobileCapability.AgentCommandsV2,
	ParadisMobileCapability.AgentPanel,
	ParadisMobileCapability.VoiceUsage,
	ParadisMobileCapability.NotifyVisibilityVoice,
	ParadisMobileCapability.StateUnchanged,
	ParadisMobileCapability.ReviewClientNoteId,
	ParadisMobileCapability.BrowserFramePause,
	ParadisMobileCapability.MetricsPing,
	ParadisMobileCapability.NotifyDismissSync,
	ParadisMobileCapability.AgentWorkflows,
	ParadisMobileCapability.NotifyDoNotDisturbRemote,
	ParadisMobileCapability.AgentSessionStatus,
	ParadisMobileCapability.BrowserCursor,
	ParadisMobileCapability.AgentTeams,
	ParadisMobileCapability.FsHtmlImages,
	ParadisMobileCapability.AgentAsyncQuestions,
	ParadisMobileCapability.FsAbsolutePath,
	ParadisMobileCapability.AgentContextBreakdown,
	ParadisMobileCapability.FsFindDir,
	ParadisMobileCapability.AgentLiveAppendV2,
	ParadisMobileCapability.BotsPage,
	ParadisMobileCapability.BotsStatus,
	ParadisMobileCapability.BotsRuns,
	ParadisMobileCapability.BotsChat,
	ParadisMobileCapability.BotsChatCards,
	ParadisMobileCapability.HumanAsk,
	ParadisMobileCapability.StateSections,
	ParadisMobileCapability.RexTerminal,
	ParadisMobileCapability.RexFit,
];

/**
 * State で広告する capability。設定でオン・オフする機能（`bots.page.v1`・`bots.status.v1`・`bots.runs.v1`・`bots.chat.v1`・`bots.chat.cards.v1` は `paradis.bots.enabled`）は、オンの間だけ
 * 広告する（オフの PC に Bot の画面を出させない。設定が変わると State が送り直され、広告も変わる）。
 */
export function paradisMobilePcCapabilities(options: { readonly botsPage: boolean }): readonly string[] {
	return options.botsPage ? PARADIS_MOBILE_PC_CAPABILITIES : PARADIS_MOBILE_PC_CAPABILITIES.filter(capability => capability !== ParadisMobileCapability.BotsPage && capability !== ParadisMobileCapability.BotsStatus && capability !== ParadisMobileCapability.BotsRuns && capability !== ParadisMobileCapability.BotsChat && capability !== ParadisMobileCapability.BotsChatCards);
}

/** このアプリのビルドが実装している capability。State の要求の `capabilities` で広告する。 */
export const PARADIS_MOBILE_APP_CAPABILITIES: readonly string[] = [
	ParadisMobileCapability.StateGzip,
	ParadisMobileCapability.TermSync,
	ParadisMobileCapability.FsUploadBinary,
	ParadisMobileCapability.VoiceClips,
	ParadisMobileCapability.VoiceStream,
	ParadisMobileCapability.TermViewportTakeback,
	ParadisMobileCapability.AgentApprovalOptions,
	ParadisMobileCapability.AgentHistoryPage,
	ParadisMobileCapability.AgentResume,
	// PC はこれを見て、欄の中身を含む `focus` の通知を送る（古いアプリには送らない）。
	ParadisMobileCapability.BrowserFocus,
	// PC はこれと要求の `known` を見て、変わっていない State の代わりに `unchanged` を返す。
	ParadisMobileCapability.StateUnchanged,
	// Workflow のカード。PC は広告の有無に関わらず `workflows` を載せる（古いアプリは無視する）。
	ParadisMobileCapability.AgentWorkflows,
	// セッションの輪。PC は広告の有無に関わらず `sessionStatus` を載せる（古いアプリは無視する）。
	ParadisMobileCapability.AgentSessionStatus,
	// PC はこれを見て、エージェントのカーソルの写し（`t: 'cursor'`）を送る（古いアプリには送らない）。
	ParadisMobileCapability.BrowserCursor,
	// チームのカード。PC は広告の有無に関わらず `teams` を載せる（古いアプリは無視する）。
	ParadisMobileCapability.AgentTeams,
	// HTML の埋め込み画像の取り寄せ。PC は要求の `htmlImages: true` を見て抜く（広告だけでは抜かない）。
	ParadisMobileCapability.FsHtmlImages,
	// PC はこれを見て、PC の入力欄の書きかけ（`pcDraft`）を送る（古いアプリには送らない）。
	ParadisMobileCapability.AgentPcDraft,
	// 非同期の質問のカード。PC は広告の有無に関わらず `asyncQuestions` を載せる（古いアプリは無視する）。
	ParadisMobileCapability.AgentAsyncQuestions,
	// PC はこれを見て、Antigravity CLI のペインの `info.resumeKey` を送る（古いアプリには送らない）。
	ParadisMobileCapability.AgentQueuedSendConfirm,
	// PC はこれを見て、Rex 連携（rex-*）に答える（古いアプリには答えない）。
	ParadisMobileCapability.RexTerminal,
];

/** 受け取る capability の上限。相手は信用しない前提で、表を無制限に膨らませない。 */
const MAX_CAPABILITIES = 128;
const CAPABILITY_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*\.v[1-9][0-9]{0,3}$/;
const MAX_CAPABILITY_LENGTH = 64;

/**
 * 相手から届いた `capabilities` を読む。
 *
 * - 配列でなければ `undefined`（＝この取り決めより前の相手。何も持っていないのと同じに扱う）
 * - 名前の形に合わない値・長すぎる値・重複は黙って捨てる（未知の値で落ちないように）
 */
export function paradisParseMobileCapabilities(value: unknown): readonly string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const result: string[] = [];
	for (const candidate of value) {
		if (result.length >= MAX_CAPABILITIES) {
			break;
		}
		if (typeof candidate === 'string' && candidate.length <= MAX_CAPABILITY_LENGTH && CAPABILITY_PATTERN.test(candidate) && !result.includes(candidate)) {
			result.push(candidate);
		}
	}
	return result;
}

/**
 * 相手がその capability を広告しているか。
 *
 * `undefined`（広告しない古い相手）は「何も持っていない」とみなして false。
 * この取り決めより後に足す機能はすべて capability で守るので、古い相手には出さないのが正しい。
 */
export function paradisHasMobileCapability(capabilities: readonly string[] | undefined, name: string): boolean {
	return capabilities !== undefined && capabilities.includes(name);
}

/** 互換の判定に渡す、両側の版。`unknown` のまま渡してよい（形の検査はここでする）。 */
export interface IParadisMobileCompatInput {
	/** アプリが話す版（State の要求の `protocolVersion`）。 */
	readonly mobileProtocolVersion: unknown;
	/** アプリが求める PC の最低版（State の要求の `minCompatiblePc`）。無ければ W2-17 より前のアプリ。 */
	readonly mobileMinCompatiblePc: unknown;
	/** PC が話す版（State の `protocolVersion`）。 */
	readonly pcProtocolVersion: unknown;
	/** PC が求めるアプリの最低版（State の `minCompatibleMobile`）。無ければ W2-17 より前の PC。 */
	readonly pcMinCompatibleMobile: unknown;
}

export type ParadisMobileCompatVerdict =
	| {
		readonly kind: 'ok';
		/**
		 * 個々の操作のメッセージ（term / scm / fs の `protocolVersion`）に書く版。
		 * 窓の中で版が違うときは、古い方の版で話す。
		 */
		readonly wireVersion: number;
	}
	| {
		readonly kind: 'blocked';
		/** `mobile-too-old` ならアプリを、`pc-too-old` なら PC の Para Code を更新する。 */
		readonly reason: 'mobile-too-old' | 'pc-too-old';
		readonly mobileProtocolVersion: number;
		readonly pcProtocolVersion: number;
	};

function validVersion(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * PC とアプリが話せるか、話せないならどちらを更新すべきかを決める。PC とアプリの両方が呼ぶ。
 *
 * - `minCompatible*` を送らない相手（W2-17 より前）は、これまでどおり**版の完全一致しか受け付けない**
 *   とみなす（実際に古い PC は `protocolVersion !== 3` を拒み、古いアプリは `!== 3` を捨てる）。
 *   同じ版なら今までどおり通る
 * - 版が読めない相手は版 0（最も古い）とみなす
 * - 両方の条件に引っかかるときは「アプリが古い」を優先する（PC 側の打ち切りを優先するため）
 */
export function paradisEvaluateMobileCompat(input: IParadisMobileCompatInput): ParadisMobileCompatVerdict {
	const mobileVersion = validVersion(input.mobileProtocolVersion) ?? 0;
	const pcVersion = validVersion(input.pcProtocolVersion) ?? 0;
	const pcMinMobile = validVersion(input.pcMinCompatibleMobile);
	const mobileMinPc = validVersion(input.mobileMinCompatiblePc);
	const blocked = (reason: 'mobile-too-old' | 'pc-too-old'): ParadisMobileCompatVerdict => ({ kind: 'blocked', reason, mobileProtocolVersion: mobileVersion, pcProtocolVersion: pcVersion });

	// PC がアプリに求める条件
	if (mobileVersion < (pcMinMobile ?? pcVersion)) {
		return blocked('mobile-too-old');
	}
	// アプリが PC に求める条件
	if (pcVersion < (mobileMinPc ?? mobileVersion)) {
		return blocked('pc-too-old');
	}
	// 窓を知らない古い相手は、自分より新しい版も受け付けない
	if (mobileMinPc === undefined && pcVersion > mobileVersion) {
		return blocked('mobile-too-old');
	}
	if (pcMinMobile === undefined && mobileVersion > pcVersion) {
		return blocked('pc-too-old');
	}
	return { kind: 'ok', wireVersion: Math.min(mobileVersion, pcVersion) };
}

/**
 * PC が、個々の操作のメッセージ（term / scm / fs）に書かれた `protocolVersion` を受け付けるか。
 * 窓の中の版（{@link PARADIS_MOBILE_MIN_COMPATIBLE_MOBILE} 以上、自分の版以下）だけを通す。
 */
export function paradisIsAcceptedMobileWireVersion(value: unknown): boolean {
	const version = validVersion(value);
	return version !== undefined && version >= PARADIS_MOBILE_MIN_COMPATIBLE_MOBILE && version <= PARADIS_MOBILE_PROTOCOL_VERSION;
}
