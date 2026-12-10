/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 定期実行（決まった時刻にエージェントを自動で動かす）の型と、時刻の判定・安全装置の規則。
//
// 役割の分け方:
// - 時刻の判定・記録・安全装置は shared process（`node/paradisScheduledRunsService.ts`）が持つ。
//   アプリ全体で1つなので、ウィンドウを全部閉じても時刻の判定と記録は続く
// - エージェントの起動と見張りはウィンドウ（`electron-browser/paradisScheduledRunsRunner.ts`）が行う。
//   ターミナルを作れるのはウィンドウだけなので、ウィンドウが 0 枚のときは起動できず、次に
//   開いたウィンドウが拾う
//
// ここには両方が使う型と、副作用の無い判定だけを置く（テストしやすくするため）。

import { localize } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { paradisRedactTextSecrets } from '../../../common/paradisSecretRedaction.js';
import { IParadisCronSchedule, paradisCronMinimumGapMinutes, paradisCronRunsPerDay, paradisCronOccurrencesBetween, paradisParseCron, PARADIS_MINUTE_MS } from './paradisScheduleCron.js';

export const PARADIS_SCHEDULED_RUNS_CHANNEL = 'paradisScheduledRuns';

// ---------- 安全装置の定数 ----------

/** 時刻の間隔の下限（分）。これより短い式は保存させない。 */
export const PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES = 15;
/** 1 回の実行の制限時間。過ぎたらターミナルを閉じて打ち切る。 */
export const PARADIS_SCHEDULED_RUN_TIMEOUT_MS = 30 * PARADIS_MINUTE_MS;
/** 逃した時刻を後から1回だけ実行してよい猶予。これより古い時刻は「スキップ」と記録する。 */
export const PARADIS_SCHEDULED_RUN_CATCH_UP_MS = 12 * 60 * PARADIS_MINUTE_MS;
/** 時刻どおりとみなす遅れ。判定の間隔（30 秒）より十分長く取る。 */
export const PARADIS_SCHEDULED_RUN_ON_TIME_MS = 3 * PARADIS_MINUTE_MS;
/** 1 日の回数上限の既定値と範囲。 */
export const PARADIS_SCHEDULED_RUN_DEFAULT_DAILY_LIMIT = 3;
export const PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT = 24;
/** 全体で同時に動かす定期実行の数の上限（手動を含む）。 */
export const PARADIS_SCHEDULED_RUN_MAX_CONCURRENT = 3;
/** 全体で 1 日に自動で始める回数の上限。 */
export const PARADIS_SCHEDULED_RUN_MAX_DAILY_TOTAL = 30;
/**
 * Bot の見回りの同時実行と 1 日の回数の上限。利用者の定期実行とは別の枠で数える（Bot が多いと見回りだけで利用者の
 * 定期実行の枠を使い切り、利用者の定期実行が見送られるため）。1 日の回数は Bot 1 つにつき最大 24 回。
 */
export const PARADIS_BOT_PATROL_MAX_CONCURRENT = 3;
export const PARADIS_BOT_PATROL_MAX_DAILY_TOTAL = 100;
/**
 * Bot の見回りの間隔の下限（分）。見回りの定義の 1 日の回数は {@link PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT}（24 回）
 * なので、1 時間より短い式は数の上限で黙って見送られる回が出る。式の段階で断る。手動の「今すぐ見回る」は見回りの
 * 1 日の回数に数えない（{@link paradisCheckRunGuards}）ので、1 時間ごと（24 回）でも時刻の回は落ちない。
 */
export const PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES = 60;
/** 遅れて作った開始待ちにも、少なくともこれだけは拾われる猶予を残す。 */
export const PARADIS_SCHEDULED_RUN_MIN_PENDING_MS = 60 * PARADIS_MINUTE_MS;
/** 毎回新しいスペースを作るとき、片付け候補にせず残す件数。 */
export const PARADIS_SCHEDULED_RUN_KEEP_SPACES = 5;
/** 1 つの定期実行について残す履歴の件数。 */
export const PARADIS_SCHEDULED_RUN_HISTORY_LIMIT = 100;
/** 定期実行の数の上限（誤操作で大量に作られたときに判定が重くならないように）。 */
export const PARADIS_SCHEDULED_RUN_MAX_DEFINITIONS = 50;
/** プロンプトの長さの上限（コマンドラインに載せるため）。 */
export const PARADIS_SCHEDULED_RUN_MAX_PROMPT_LENGTH = 8000;
/** 名前の長さの上限。 */
export const PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH = 80;
/** 実行中のウィンドウからの生存報告の間隔と、途絶えたとみなす時間。 */
export const PARADIS_SCHEDULED_RUN_HEARTBEAT_MS = PARADIS_MINUTE_MS;
export const PARADIS_SCHEDULED_RUN_LEASE_MS = 3 * PARADIS_MINUTE_MS;
/** 事前確認の制限時間（秒）の既定値・範囲・画面の選択肢。 */
export const PARADIS_SCHEDULED_RUN_PRECHECK_DEFAULT_TIMEOUT_SECONDS = 60;
export const PARADIS_SCHEDULED_RUN_PRECHECK_MAX_TIMEOUT_SECONDS = 600;
export const PARADIS_SCHEDULED_RUN_PRECHECK_TIMEOUT_CHOICES: readonly number[] = [30, 60, 120, 300, 600];
/** 事前確認のコマンドの長さの上限。 */
export const PARADIS_SCHEDULED_RUN_PRECHECK_MAX_COMMAND_LENGTH = 2000;
/** 事前確認の出力として記録に残す長さ（末尾だけ）。 */
export const PARADIS_SCHEDULED_RUN_PRECHECK_OUTPUT_LENGTH = 1000;
/** Bot の見回りの「探すもの」の長さの上限。 */
export const PARADIS_BOT_PATROL_MAX_LOOK_FOR_LENGTH = 1000;
/**
 * Bot の見回りの開始待ちを残す時間。見回りは時間帯（8〜20 時など）を決めて走らせるので、利用者の定期実行のように
 * 12 時間待って夜に開いたウィンドウで走らせない。これを過ぎたら「起動できるウィンドウが無かった」と見送る。
 */
export const PARADIS_BOT_PATROL_PENDING_MS = 10 * PARADIS_MINUTE_MS;

// ---------- 定義 ----------

/** 実行先。 */
export type ParadisScheduledRunTargetKind =
	/** リポジトリ本体（メインのチェックアウト）のスペースで起動する。 */
	| 'repository'
	/** 毎回新しいスペース（worktree）を作って起動する。 */
	| 'newSpace'
	/**
	 * Bot の見回り（読むだけ）。Bot の専用フォルダで起動する。エージェント・モデル・引数は定義に持たず、起動のたびに
	 * Bot の台帳から取る（`requestLaunch(botId, 'patrol')`）。画面の汎用の保存（`save`）とエージェントの道具からは作れず、
	 * Bot のページの口（`setBotPatrol`）だけが作る。
	 */
	| 'bot';

/**
 * 事前確認（Orca の automation precheck と同じ考え方）。時刻で起動する回だけ、エージェントを起動する前に
 * リポジトリのメインのチェックアウトでシェルのコマンドを走らせ、終了コードが 0 のときだけ起動する。
 * 0 以外・時間切れ・起動できないときは、その回を「事前確認で見送り」にする。判定は終了コードだけで、
 * 出力はエージェントへの指示に足さない（記録に末尾を残すだけ）。手動の「今すぐ実行」では走らせない。
 */
export interface IParadisScheduledRunPrecheck {
	readonly command: string;
	readonly timeoutSeconds: number;
}

/** 事前確認の結果（記録に残す形。表示の文は画面側で作る）。 */
export interface IParadisScheduledRunPrecheckResult {
	/** 終了コード。時間切れ・起動できなかったときは無し。 */
	readonly exitCode?: number;
	readonly timedOut?: boolean;
	/** 起動できなかったときの理由。 */
	readonly error?: string;
	readonly durationMs: number;
	/** 標準出力と標準エラーの末尾（秘密らしい値は伏せる）。 */
	readonly output?: string;
}

/** 事前確認が通ったか（終了コード 0 だけ）。 */
export function paradisScheduledRunPrecheckPassed(result: IParadisScheduledRunPrecheckResult): boolean {
	return result.exitCode === 0 && !result.timedOut && result.error === undefined;
}

/** 事前確認の結果の 1 行の説明。 */
export function paradisScheduledRunPrecheckSummary(result: IParadisScheduledRunPrecheckResult): string {
	const seconds = (Math.max(0, result.durationMs) / 1000).toFixed(1);
	if (result.timedOut) {
		return localize('paradis.scheduledRuns.precheck.timedOut', "事前確認が時間切れになりました（{0} 秒）", seconds);
	}
	if (result.error !== undefined) {
		return localize('paradis.scheduledRuns.precheck.error', "事前確認を実行できませんでした: {0}", result.error);
	}
	return localize('paradis.scheduledRuns.precheck.exit', "事前確認の終了コード {0}（{1} 秒）", result.exitCode ?? '?', seconds);
}

/**
 * 事前確認を走らせられるリポジトリか。この PC のローカルのフォルダだけ。SSH などの接続先と、UNC のパス
 * （Windows から見た WSL のフォルダ `\\wsl.localhost\...`・ネットワークのフォルダ。`file://<ホスト>/...`）は断る。
 * Windows の `cmd.exe` は UNC のパスを作業ディレクトリにできず、黙って `C:\Windows` で走ってしまうため。
 */
export function paradisScheduledRunPrecheckSupported(repositoryUri: string): boolean {
	try {
		const uri = URI.parse(repositoryUri);
		return uri.scheme === 'file' && uri.authority === '' && !uri.path.startsWith('//');
	} catch {
		return false;
	}
}

export interface IParadisScheduledRunTarget {
	readonly kind: ParadisScheduledRunTargetKind;
	/** リポジトリのルート（`URI.toString()`）。このリポジトリを開いているウィンドウだけが実行できる。 */
	readonly repositoryUri: string;
	/** 表示用のリポジトリ名。 */
	readonly repositoryName: string;
	/** 新しいスペースを作るときの元のブランチ。空ならメインのチェックアウトの今のブランチ。 */
	readonly baseRef?: string;
	/** 見回りの Bot（`kind` が `'bot'` のときだけ）。`repositoryUri` は空、`repositoryName` は Bot の名前（表示用）。 */
	readonly botId?: string;
	/**
	 * Bot の定期実行（`kind` が `'bot'` のときだけ）。有れば見回りではなく、利用者が書いた指示を Bot の会話の 1 ターンとして
	 * 走らせる（結果は会話に残り、終わりはベルで知らせる）。無ければ見回り。
	 */
	readonly botTask?: IParadisBotTaskTarget;
}

/**
 * Bot の定期実行で使える道具の段（#1271 の決め）。
 * - `web`: Web だけ（既定）。Web のページの取得・検索だけで、手元のファイルは読まない（空の作業フォルダで走る）
 * - `readWeb`: 読む＋Web。手元のファイル（Bot の専用フォルダ）も読める。読んだ中身が Web の道具で外へ送られうるので、選ぶときに確かめる
 * - `bot`: Bot の権限のまま（会話と同じ）。選ぶときに確かめる
 * どの段も Bot の会話とは別の新しい会話で走る。
 */
export type ParadisBotTaskTools = 'web' | 'readWeb' | 'bot' | 'tidy';
/** 利用者・エージェントが選べる段。`tidy` は記憶の整理（{@link PARADIS_BOT_TASK_STORED_TOOLS}）専用で、選べない。 */
export const PARADIS_BOT_TASK_TOOLS: readonly ParadisBotTaskTools[] = ['web', 'readWeb', 'bot'];
/**
 * 台帳に置ける段。`tidy` は記憶の整理（Bot のページの「記憶を整理する」と、その定期の設定）だけが作る段で、読むだけ
 * （Web も無し）に絞って起動し、`MEMORY.md` を書き直す道具（bot_memory_tidy_write）だけを足す。
 */
export const PARADIS_BOT_TASK_STORED_TOOLS: readonly ParadisBotTaskTools[] = [...PARADIS_BOT_TASK_TOOLS, 'tidy'];

/** Bot の定期実行の中身（定義の `target.botTask`）。 */
export interface IParadisBotTaskTarget {
	readonly tools: ParadisBotTaskTools;
	/** 一回きりのタイマー（「30 分後に知らせて」）。有れば `schedule` の式ではなく、この時刻に 1 回だけ走らせる。 */
	readonly once?: IParadisBotTaskOnce;
}

/**
 * 一回きりのタイマーの中身。走らせた（または見送った）ら `done` にして、定義と記録は残す（結果のカードと「済んだタイマー」の
 * 一覧が読む）。済んだものは Bot ごとに {@link PARADIS_BOT_ONCE_KEEP_DONE} 件まで残し、古いものから消す。
 */
export interface IParadisBotTaskOnce {
	/** 走らせる時刻（エポックミリ秒。分の頭にそろえる）。 */
	readonly at: number;
	/** 走らせた・見送った。 */
	readonly done?: boolean;
	/** 走らせた回の記録の id（アプリを閉じて開始待ちのまま取りやめになった回を、開き直したときに走らせ直すのに使う）。 */
	readonly runId?: string;
}

/** 1 つの Bot が持てる、まだ走っていない一回きりのタイマーの数。 */
export const PARADIS_BOT_ONCE_MAX_PENDING_PER_BOT = 5;
/** 一回きりのタイマーの、今からの最短（分）。 */
export const PARADIS_BOT_ONCE_MIN_DELAY_MINUTES = 5;
/** 一回きりのタイマーの、今からの最長（日）。 */
export const PARADIS_BOT_ONCE_MAX_DELAY_DAYS = 30;
/** Bot ごとに残す、済んだ一回きりのタイマーの数。 */
export const PARADIS_BOT_ONCE_KEEP_DONE = 5;
/** 1 つの Bot が直近 24 時間に作れる一回きりのタイマーの数（済んで消えたものも数える）。 */
export const PARADIS_BOT_ONCE_MAX_PER_DAY = 24;

/**
 * 済んで消した一回きりのタイマーの控え（記録の刈り込みで回数の数えから外れないように、記録とは別に持つ）。直近 48 時間だけ残す。
 * `ran` はその回が 1 日の回数に数える回だったか（見送りは数えない）。
 */
export interface IParadisBotOnceTombstone {
	readonly botId: string;
	readonly createdAt: number;
	readonly scheduledFor: number;
	readonly ran: boolean;
}

/** 1 つの Bot が持てる定期実行の数。 */
export const PARADIS_BOT_TASK_MAX_PER_BOT = 10;
/**
 * 1 つの Bot の有効な定期実行の、1 日あたりの回数の合計の上限（走る日の回数。見回りの 1 日の回数の上限と同じ 24 回）。
 * 全体の上限は見回りと同じ枠（{@link PARADIS_BOT_PATROL_MAX_DAILY_TOTAL}）で数える。
 */
export const PARADIS_BOT_TASK_MAX_RUNS_PER_BOT_PER_DAY = 24;
/** Bot の定期実行の指示の長さの上限。 */
export const PARADIS_BOT_TASK_MAX_PROMPT_LENGTH = 2000;

/** 1 つの定期実行の定義（利用者が作るもの）。 */
export interface IParadisScheduledRunDefinition {
	readonly id: string;
	readonly name: string;
	/** 作成直後は必ず false（shared process が保存のときに強制する）。 */
	readonly enabled: boolean;
	/** 5 項目の cron 式（ローカル時刻）。 */
	readonly schedule: string;
	readonly target: IParadisScheduledRunTarget;
	/** `paradis.workspaceSwitch.agents` のエージェント id。 */
	readonly agentId: string;
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	readonly prompt: string;
	/** 1 日（ローカル時刻の 0 時区切り）に自動で始めてよい回数。 */
	readonly dailyLimit: number;
	/** 事前確認。無ければ時刻どおりに必ず起動する。 */
	readonly precheck?: IParadisScheduledRunPrecheck;
	/**
	 * 終わったらタブを閉じる（`common/paradisCloseWhenDone.ts`）。無ければ閉じない（この項目を足す前に作った定義は今の動きのまま）。
	 * 新しく作るときの既定は `PARADIS_CLOSE_WHEN_DONE_DEFAULT_FOR_NEW`。
	 */
	readonly closeWhenDone?: boolean;
	/** エージェントが MCP（create_scheduled_run）で作った。一覧に印を出す。 */
	readonly createdByAgent?: boolean;
	/** エージェントが作ってから、まだ利用者が一度も有効にしていない（初めて有効にするとき中身を見せて確かめる）。 */
	readonly agentReviewPending?: boolean;
	readonly createdAt: number;
	readonly updatedAt: number;
	/**
	 * 読み込んだときに無効へ戻した理由（画面に出す）。利用者が有効にし直すか保存すると消える。
	 * - modifiedOutside: 前回 Para Code が書いた中身から変わっていた
	 * - invalid: 保存の規則を満たしていなかった
	 */
	readonly disabledReason?: 'modifiedOutside' | 'invalid';
}

/** 画面から保存するときに送る値（id と日時は shared process が決める）。 */
export interface IParadisScheduledRunDraft {
	readonly id?: string;
	readonly name: string;
	readonly schedule: string;
	readonly target: IParadisScheduledRunTarget;
	readonly agentId: string;
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	readonly prompt: string;
	readonly dailyLimit: number;
	readonly precheck?: IParadisScheduledRunPrecheck;
	/** 終わったらタブを閉じる。無ければ閉じない。 */
	readonly closeWhenDone?: boolean;
	/** 新しく作るときだけ見る。エージェントが MCP で作った印。 */
	readonly createdByAgent?: boolean;
}

// ---------- 実行の記録 ----------

export type ParadisScheduledRunStatus =
	/** 時刻が来て、ウィンドウが拾うのを待っている。 */
	| 'pending'
	/** ウィンドウが拾い、スペースの作成・エージェントの起動をしている。 */
	| 'starting'
	/** エージェントが動いている（起動した後、まだ終わっていない）。 */
	| 'running'
	/** 許可・質問の回答を待って止まっている。 */
	| 'needsAttention'
	| 'completed'
	/** 制限時間で打ち切った。 */
	| 'timedOut'
	| 'failed'
	/** 実行しなかった（上限・重複・逃した時刻が古い・ウィンドウが無いまま古くなった等）。 */
	| 'skipped'
	/** 利用者が止めた・ウィンドウを閉じた。 */
	| 'cancelled'
	/** 実行中のウィンドウから報告が途絶え、結果が分からない。 */
	| 'lost';

export type ParadisScheduledRunTrigger = 'schedule' | 'catchUp' | 'manual';

/** 記録に残す理由。表示の文は画面側で作る（言語を後から変えられるように）。 */
export type ParadisScheduledRunReason =
	| 'dailyLimit'
	| 'overlap'
	| 'globalConcurrency'
	| 'globalDailyLimit'
	| 'tooSoon'
	| 'missedTooOld'
	| 'noWindowTooOld'
	| 'disabled'
	| 'deleted'
	| 'appRestarted'
	| 'timeoutWhileWaiting'
	| 'timeoutNoStatus'
	| 'timeout'
	| 'terminalClosed'
	| 'windowClosed'
	| 'userStopped'
	| 'repositoryMissing'
	| 'launchFailed'
	| 'heartbeatLost'
	/** 事前確認が 0 以外で終わった・時間切れ・実行できなかった。 */
	| 'precheckFailed'
	/** リポジトリを信頼していないので、事前確認のコマンドを走らせなかった。 */
	| 'precheckUntrusted'
	/** Bot の見回り: Bot の機能（`paradis.bots.enabled`）がオフ。 */
	| 'botsOff'
	/** Bot の見回り: Bot を一時停止している。 */
	| 'botPaused'
	/** Bot の見回り: 読むだけに制限できないエージェント（または新しい版が変えた Bot）。 */
	| 'botUnsupported'
	/** Bot の見回り: スリープ中・終了中に時刻が過ぎた（見回りは後から走らせない）。 */
	| 'botMissed'
	/** Bot の見回り: 起動できるウィンドウ（この PC のウィンドウ）がしばらく無かった。 */
	| 'botNoWindow'
	/** Bot の見回り: 前の見回りのエージェントがまだ動いている。 */
	| 'botBusy'
	/** Bot の見回り: ほかの Bot の見回りが同時実行の上限まで動いていて、起動を待つ間に期限が来た・枠が空かなかった。 */
	| 'botConcurrency'
	/** Bot の見回り: 見回り全体の 1 日の上限に達した。 */
	| 'botDailyLimit'
	/** Bot の見回り: 動いている間に Bot の機能（`paradis.bots.enabled`）がオフになったので止めた。 */
	| 'botsTurnedOff';

/** 毎回新しいスペースを作ったときの、そのスペース。 */
export interface IParadisScheduledRunSpace {
	/** `paradisWorktreeStateKey` の値。 */
	readonly stateKey: string;
	readonly name: string;
	readonly branch: string;
	/** worktree のルート（`URI.toString()`）。 */
	readonly uri: string;
}

export interface IParadisScheduledRunRecord {
	readonly id: string;
	readonly definitionId: string;
	readonly trigger: ParadisScheduledRunTrigger;
	readonly status: ParadisScheduledRunStatus;
	readonly reason?: ParadisScheduledRunReason;
	/** 失敗したときの詳細（エラーの文。表示用）。 */
	readonly detail?: string;
	/** 予定の時刻（手動実行では無し）。 */
	readonly scheduledFor?: number;
	/** 記録を作った時刻。回数上限の数え方もこれで行う。 */
	readonly createdAt: number;
	readonly startedAt?: number;
	readonly finishedAt?: number;
	/** まとめて1回にした、逃した時刻の数（実行した1回を除く）。 */
	readonly coalesced?: number;
	/** スキップした、逃した時刻の数。 */
	readonly skippedCount?: number;
	readonly space?: IParadisScheduledRunSpace;
	/** 実行を受け持ったウィンドウ（shared process のチャネルの接続名）。 */
	readonly claimedBy?: string;
	/** 最後に生存報告を受けた時刻。 */
	readonly heartbeatAt?: number;
	/** 状態が1度でも届いたか（hook が届かない環境の見分けに使う）。 */
	readonly sawAgentStatus?: boolean;
	/** エージェントの会話（hook が報告した session_id）。トークン数と金額を引くのに使う。 */
	readonly sessionId?: string;
	/** hook を送ってきたエージェント。 */
	readonly agent?: 'claude' | 'codex';
	/** エージェントの最後の発言（Stop hook の `last_assistant_message`、先頭だけ）。 */
	readonly lastMessage?: string;
	/** 事前確認を走らせた回の結果。 */
	readonly precheck?: IParadisScheduledRunPrecheckResult;
}

/** 最後の発言として残す長さ。 */
export const PARADIS_SCHEDULED_RUN_LAST_MESSAGE_LENGTH = 400;

/** 最後の発言を伏せるとき、残す長さより余分に取る分（境目にかかったトークンも形のまま伏せられるように）。 */
const LAST_MESSAGE_REDACTION_MARGIN = 256;

/**
 * 実行の記録に残す最後の発言。履歴はファイルに残り画面・受信箱・通知にも出るので、通知と同じ規則
 * （`paradisRedactTextSecrets`）で秘密らしい値を伏せてから切り詰める（切り詰めた後だと、境目で切れたトークンの
 * 断片が伏せ字の形に当たらず残る）。伏せる正規表現は長い文で遅くなるので、少し余分に取った先頭だけを伏せる。
 */
export function paradisScheduledRunLastMessage(text: string): string {
	return paradisRedactTextSecrets(text.trim().slice(0, PARADIS_SCHEDULED_RUN_LAST_MESSAGE_LENGTH + LAST_MESSAGE_REDACTION_MARGIN)).slice(0, PARADIS_SCHEDULED_RUN_LAST_MESSAGE_LENGTH);
}

/** ウィンドウへ送る実行依頼。 */
export interface IParadisScheduledRunRequest {
	readonly run: IParadisScheduledRunRecord;
	readonly definition: IParadisScheduledRunDefinition;
}

/** ウィンドウからの状態の報告。 */
export interface IParadisScheduledRunReport {
	readonly runId: string;
	readonly status: Extract<ParadisScheduledRunStatus, 'running' | 'needsAttention' | 'completed' | 'timedOut' | 'failed' | 'cancelled'>;
	readonly reason?: ParadisScheduledRunReason;
	readonly detail?: string;
	readonly space?: IParadisScheduledRunSpace;
	readonly sawAgentStatus?: boolean;
	/**
	 * 起動したエージェントのペイントークン。shared process が hook（最後の発言・会話 ID）を
	 * この実行へ結び付けるためだけに使い、記録（ディスク）には残さない。秘密に準じて扱う。
	 */
	readonly paneToken?: string;
}

/** 画面に渡す全体の状態。 */
export interface IParadisScheduledRunsState {
	readonly definitions: readonly IParadisScheduledRunDefinition[];
	readonly runs: readonly IParadisScheduledRunRecord[];
	/** 定義ごとの次の時刻（有効なものだけ）。 */
	readonly nextRuns: Readonly<Record<string, number | undefined>>;
}

/** 手動実行・保存などの結果。失敗は例外ではなく文で返す（画面にそのまま出す）。 */
export interface IParadisScheduledRunsResult {
	readonly ok: boolean;
	readonly error?: string;
	readonly definition?: IParadisScheduledRunDefinition;
	readonly run?: IParadisScheduledRunRecord;
}

export function paradisIsActiveRunStatus(status: ParadisScheduledRunStatus): boolean {
	return status === 'pending' || status === 'starting' || status === 'running' || status === 'needsAttention';
}

/** 実際に動いている（ウィンドウが受け持った）実行の数。開始待ちは数えない。 */
export function paradisCountRunningRuns(runs: readonly IParadisScheduledRunRecord[]): number {
	return runs.filter(run => run.status === 'starting' || run.status === 'running' || run.status === 'needsAttention').length;
}

/**
 * 上限を数える枠（Bot の見回りか、利用者の定期実行か）。`isBotPatrol` は定義の id が見回りのものか。渡さなければ
 * 全部を 1 つの枠で数える。
 */
export interface IParadisScheduledRunPool {
	readonly runs: readonly IParadisScheduledRunRecord[];
	readonly maxConcurrent: number;
	readonly maxDailyTotal: number;
	readonly botPatrol: boolean;
}

/** その定義の回を数える枠（同じ枠の記録と上限）。 */
export function paradisScheduledRunPool(definitionId: string, runs: readonly IParadisScheduledRunRecord[], isBotPatrol?: (definitionId: string) => boolean): IParadisScheduledRunPool {
	if (isBotPatrol === undefined) {
		return { runs, maxConcurrent: PARADIS_SCHEDULED_RUN_MAX_CONCURRENT, maxDailyTotal: PARADIS_SCHEDULED_RUN_MAX_DAILY_TOTAL, botPatrol: false };
	}
	const botPatrol = isBotPatrol(definitionId);
	return {
		runs: runs.filter(run => isBotPatrol(run.definitionId) === botPatrol),
		maxConcurrent: botPatrol ? PARADIS_BOT_PATROL_MAX_CONCURRENT : PARADIS_SCHEDULED_RUN_MAX_CONCURRENT,
		maxDailyTotal: botPatrol ? PARADIS_BOT_PATROL_MAX_DAILY_TOTAL : PARADIS_SCHEDULED_RUN_MAX_DAILY_TOTAL,
		botPatrol,
	};
}

export function paradisIsFinishedRunStatus(status: ParadisScheduledRunStatus): boolean {
	return !paradisIsActiveRunStatus(status);
}

// ---------- 検証 ----------

/**
 * 定義の下書きを検証し、問題があれば表示用の文を返す。
 *
 * 画面と shared process の両方で呼ぶ（shared process の検証が正本。画面は先に知らせるだけ）。
 */
export function paradisValidateScheduledRunDraft(draft: IParadisScheduledRunDraft, options?: { readonly storedSchedule?: boolean }): string | undefined {
	const name = draft.name.trim();
	if (name.length === 0) {
		return localize('paradis.scheduledRuns.validate.name', "名前を入れてください。");
	}
	if (name.length > PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH) {
		return localize('paradis.scheduledRuns.validate.nameLong', "名前は {0} 文字以内にしてください。", PARADIS_SCHEDULED_RUN_MAX_NAME_LENGTH);
	}
	// 新しく保存する式は厳しく見る。ファイルから読んだ保存済みの式（`storedSchedule`）は前と同じく読み、間隔が欄の幅を
	// 超える `*\/90` のような式も無効にしない（画面に注意を出す。paradisCronLegacyWarning）
	const parsed = paradisParseCron(draft.schedule, { strict: options?.storedSchedule !== true });
	if (parsed.error !== undefined) {
		return parsed.error;
	}
	if (draft.target.kind !== 'bot' && paradisCronMinimumGapMinutes(parsed.schedule) < PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES) {
		return localize('paradis.scheduledRuns.validate.interval', "実行の間隔は {0} 分以上あけてください。", PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES);
	}
	if (draft.target.kind === 'bot') {
		return paradisValidateBotPatrolScheduleGap(parsed.schedule, draft.target.botTask !== undefined) ?? validateBotPatrolDraft(draft);
	}
	if (draft.prompt.trim().length === 0) {
		return localize('paradis.scheduledRuns.validate.prompt', "エージェントへの指示を入れてください。");
	}
	if (draft.prompt.length > PARADIS_SCHEDULED_RUN_MAX_PROMPT_LENGTH) {
		return localize('paradis.scheduledRuns.validate.promptLong', "指示は {0} 文字以内にしてください。", PARADIS_SCHEDULED_RUN_MAX_PROMPT_LENGTH);
	}
	if (draft.agentId.trim().length === 0 || draft.agentId === 'none') {
		return localize('paradis.scheduledRuns.validate.agent', "エージェントを選んでください。");
	}
	if (draft.target.kind !== 'repository' && draft.target.kind !== 'newSpace') {
		return localize('paradis.scheduledRuns.validate.target', "実行先を選んでください。");
	}
	if (draft.target.repositoryUri.trim().length === 0) {
		return localize('paradis.scheduledRuns.validate.repository', "リポジトリを選んでください。");
	}
	if (!Number.isInteger(draft.dailyLimit) || draft.dailyLimit < 1 || draft.dailyLimit > PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT) {
		return localize('paradis.scheduledRuns.validate.limit', "1 日の回数は 1〜{0} 回で指定してください。", PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT);
	}
	if (draft.precheck) {
		return paradisValidateScheduledRunPrecheck(draft.precheck, draft.target.repositoryUri);
	}
	return undefined;
}

/** Bot の見回りの時刻の間隔が下限（{@link PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES}）より短ければ、表示用の文を返す。 */
export function paradisValidateBotPatrolScheduleGap(schedule: IParadisCronSchedule, task = false): string | undefined {
	if (task && paradisCronMinimumGapMinutes(schedule) < PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES) {
		return localize('paradis.scheduledRuns.validate.taskInterval', "Bot の定期実行の間隔は {0} 分以上あけてください。", PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES);
	}
	if (paradisCronMinimumGapMinutes(schedule) < PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES) {
		return localize('paradis.scheduledRuns.validate.patrolInterval', "見回りの間隔は {0} 分以上あけてください。", PARADIS_BOT_PATROL_MIN_INTERVAL_MINUTES);
	}
	if (paradisCronRunsPerDay(schedule) > PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT) {
		return localize('paradis.scheduledRuns.validate.patrolPerDay', "見回りは 1 日 {0} 回までです。", PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT);
	}
	return undefined;
}

/** Bot の見回りの定義の検証（指示・エージェント・リポジトリは定義に持たないので見ない）。 */
function validateBotPatrolDraft(draft: IParadisScheduledRunDraft): string | undefined {
	if (typeof draft.target.botId !== 'string' || draft.target.botId.length === 0 || draft.target.repositoryUri !== '') {
		return localize('paradis.scheduledRuns.validate.bot', "見回りの Bot が分かりません。");
	}
	if (draft.target.botTask !== undefined) {
		if (!PARADIS_BOT_TASK_STORED_TOOLS.includes(draft.target.botTask.tools)) {
			return localize('paradis.scheduledRuns.validate.botTaskTools', "道具の段を選んでください。");
		}
		if (draft.prompt.trim().length === 0) {
			return localize('paradis.scheduledRuns.validate.botTaskPrompt', "Bot に頼むことを入れてください。");
		}
		if (draft.prompt.length > PARADIS_BOT_TASK_MAX_PROMPT_LENGTH) {
			return localize('paradis.scheduledRuns.validate.botTaskPromptLong', "頼むことは {0} 文字以内にしてください。", PARADIS_BOT_TASK_MAX_PROMPT_LENGTH);
		}
	} else if (draft.prompt.length > PARADIS_BOT_PATROL_MAX_LOOK_FOR_LENGTH) {
		return localize('paradis.scheduledRuns.validate.lookForLong', "探すものは {0} 文字以内にしてください。", PARADIS_BOT_PATROL_MAX_LOOK_FOR_LENGTH);
	}
	if (draft.precheck !== undefined) {
		return localize('paradis.scheduledRuns.validate.botPrecheck', "見回りには事前確認を付けられません。");
	}
	if (!Number.isInteger(draft.dailyLimit) || draft.dailyLimit < 1 || draft.dailyLimit > PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT) {
		return localize('paradis.scheduledRuns.validate.limit', "1 日の回数は 1〜{0} 回で指定してください。", PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT);
	}
	return undefined;
}

/** 事前確認の中身を検証する（コマンドの長さ・制限時間・実行できるリポジトリか）。 */
export function paradisValidateScheduledRunPrecheck(precheck: IParadisScheduledRunPrecheck, repositoryUri: string): string | undefined {
	if (precheck.command.trim().length === 0) {
		return localize('paradis.scheduledRuns.validate.precheckEmpty', "事前確認のコマンドを入れてください（使わないなら空にしてください）。");
	}
	if (precheck.command.length > PARADIS_SCHEDULED_RUN_PRECHECK_MAX_COMMAND_LENGTH) {
		return localize('paradis.scheduledRuns.validate.precheckLong', "事前確認のコマンドは {0} 文字以内にしてください。", PARADIS_SCHEDULED_RUN_PRECHECK_MAX_COMMAND_LENGTH);
	}
	if (!Number.isInteger(precheck.timeoutSeconds) || precheck.timeoutSeconds < 1 || precheck.timeoutSeconds > PARADIS_SCHEDULED_RUN_PRECHECK_MAX_TIMEOUT_SECONDS) {
		return localize('paradis.scheduledRuns.validate.precheckTimeout', "事前確認の制限時間は 1〜{0} 秒で指定してください。", PARADIS_SCHEDULED_RUN_PRECHECK_MAX_TIMEOUT_SECONDS);
	}
	if (repositoryUri && !paradisScheduledRunPrecheckSupported(repositoryUri)) {
		return localize('paradis.scheduledRuns.validate.precheckRemote', "事前確認はこの PC のフォルダのリポジトリでだけ使えます（SSH の接続先・WSL・ネットワークのフォルダのリポジトリでは使えません）。");
	}
	return undefined;
}

/** 事前確認のコマンドを保存する形にする（改行を LF にそろえ、改行とタブ以外の制御文字を落とす）。 */
export function paradisSanitizeScheduledRunPrecheck(precheck: IParadisScheduledRunPrecheck): IParadisScheduledRunPrecheck {
	return { command: paradisSanitizeScheduledRunPrompt(precheck.command).trim(), timeoutSeconds: precheck.timeoutSeconds };
}

/**
 * 指示から制御文字を落とす（保存するとき）。改行とタブは表示のために残す。
 *
 * 指示はターミナルへ打鍵されるコマンドの一部になる。`\x03`（行を捨てる）や `\x15`、ESC などが
 * 混ざると、引用の外でシェルに解釈されうる。
 */
export function paradisSanitizeScheduledRunPrompt(prompt: string): string {
	return prompt.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]/g, '');
}

/** 起動するときの指示（制御文字を落とし、改行とタブも空白にして 1 行にする）。 */
export function paradisScheduledRunLaunchPrompt(prompt: string): string {
	return paradisSanitizeScheduledRunPrompt(prompt).replace(/[\n\t]+/g, ' ').trim();
}

/**
 * ファイルから読んだ定義を、保存のときと同じ規則で確かめ直す。
 *
 * 通らなければ無効に戻し（回数は範囲に収める）、理由を返す。指示の制御文字もここで落とす。
 */
export function paradisRevalidateStoredDefinition(definition: IParadisScheduledRunDefinition): { readonly definition: IParadisScheduledRunDefinition; readonly problem?: string } {
	const dailyLimit = Number.isInteger(definition.dailyLimit)
		? Math.min(PARADIS_SCHEDULED_RUN_MAX_DAILY_LIMIT, Math.max(1, definition.dailyLimit))
		: PARADIS_SCHEDULED_RUN_DEFAULT_DAILY_LIMIT;
	const cleaned: IParadisScheduledRunDefinition = {
		...definition,
		dailyLimit,
		prompt: paradisSanitizeScheduledRunPrompt(definition.prompt),
		...(definition.precheck ? { precheck: paradisSanitizeScheduledRunPrecheck(definition.precheck) } : {}),
	};
	const problem = paradisValidateScheduledRunDraft(cleaned, { storedSchedule: true });
	if (problem === undefined) {
		return { definition: cleaned };
	}
	return { definition: { ...cleaned, enabled: false, ...(definition.enabled ? { disabledReason: 'invalid' as const } : {}) }, problem };
}

// ---------- 時刻の判定 ----------

/** その日（ローカル時刻）の 0 時。 */
export function paradisStartOfLocalDay(time: number): number {
	const date = new Date(time);
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 1 回の判定で決まったこと。 */
export interface IParadisDueDecision {
	/** 実行する時刻（1 回だけ）。 */
	readonly run?: {
		readonly scheduledFor: number;
		readonly trigger: Extract<ParadisScheduledRunTrigger, 'schedule' | 'catchUp'>;
		/** 実行する1回にまとめた、それ以前の逃した時刻の数。 */
		readonly coalesced: number;
	};
	/** 古すぎて実行しない逃した時刻。 */
	readonly skipped?: {
		readonly count: number;
		readonly first: number;
		readonly last: number;
		readonly truncated: boolean;
	};
}

/**
 * 前回の判定（`lastEvaluatedAt`）から今（`now`）までに来た時刻をどうするか決める。
 *
 * - 一番新しい時刻だけを実行の候補にする（溜まった分が一気に走らない）
 * - それが今から `PARADIS_SCHEDULED_RUN_CATCH_UP_MS`（12 時間）以内なら実行する。遅れが
 *   `PARADIS_SCHEDULED_RUN_ON_TIME_MS` 以内なら時刻どおり、それを超えたら「後から実行」と記録する
 * - 12 時間以内でそれより前の時刻は、実行する1回にまとめる（`coalesced`）
 * - 12 時間より古い時刻は実行せず「スキップ」とまとめて1件で記録する
 */
export function paradisDecideDue(schedule: IParadisCronSchedule, lastEvaluatedAt: number, now: number): IParadisDueDecision {
	if (now <= lastEvaluatedAt) {
		return {};
	}
	const occurrences = paradisCronOccurrencesBetween(schedule, lastEvaluatedAt, now);
	if (occurrences.count === 0 || occurrences.last === undefined || occurrences.first === undefined) {
		return {};
	}
	const catchUpFrom = now - PARADIS_SCHEDULED_RUN_CATCH_UP_MS;
	const latest = occurrences.last;
	if (latest < catchUpFrom) {
		return { skipped: { count: occurrences.count, first: occurrences.first, last: latest, truncated: occurrences.truncated } };
	}
	// 12 時間の窓の中の時刻（実行する1回を含む）と、それより古い時刻に分ける
	const tooOld = occurrences.first < catchUpFrom
		? paradisCronOccurrencesBetween(schedule, lastEvaluatedAt, catchUpFrom - 1)
		: undefined;
	const oldCount = tooOld?.count ?? 0;
	const withinWindow = Math.max(1, occurrences.count - oldCount);
	const trigger = now - latest <= PARADIS_SCHEDULED_RUN_ON_TIME_MS ? 'schedule' : 'catchUp';
	return {
		run: { scheduledFor: latest, trigger, coalesced: occurrences.truncated ? Math.max(0, withinWindow - 1) : withinWindow - 1 },
		...(tooOld && tooOld.count > 0 && tooOld.first !== undefined && tooOld.last !== undefined
			? { skipped: { count: tooOld.count, first: tooOld.first, last: tooOld.last, truncated: tooOld.truncated } }
			: {}),
	};
}

/** 回数上限に数える記録か（スキップと取りやめは数えない）。 */
function countsTowardLimit(run: IParadisScheduledRunRecord): boolean {
	return run.status !== 'skipped' && !(run.status === 'cancelled' && run.startedAt === undefined);
}

/** 回数を数える日付の基準（予定の時刻。後から実行した回も予定の日に数える）。 */
function limitTime(run: Pick<IParadisScheduledRunRecord, 'scheduledFor' | 'createdAt'>): number {
	return run.scheduledFor ?? run.createdAt;
}

/**
 * 安全装置で止める理由。止めないなら undefined。
 *
 * `scheduledFor` は今回の予定の時刻（手動なら undefined）。回数は予定の時刻の日付で数え、
 * 最短間隔は予定の時刻どうし（どちらかが手動なら作成時刻）で比べる。判定の遅れ（0〜30 秒）で
 * ちょうど 15 分間隔の式が「間隔」で落ちないようにするため。
 */
export function paradisCheckRunGuards(
	definition: IParadisScheduledRunDefinition,
	runs: readonly IParadisScheduledRunRecord[],
	trigger: ParadisScheduledRunTrigger,
	now: number,
	scheduledFor?: number,
	isBotPatrol?: (definitionId: string) => boolean,
	extraBotDaily?: (dayStart: number, dayEnd: number) => number,
): ParadisScheduledRunReason | undefined {
	const own = runs.filter(run => run.definitionId === definition.id);
	// 同時実行と 1 日の回数は、Bot の見回りと利用者の定期実行で別の枠に数える
	const pool = paradisScheduledRunPool(definition.id, runs, isBotPatrol);
	// 同じものは同時に1つ（手動でも同じ）
	if (own.some(run => paradisIsActiveRunStatus(run.status))) {
		return 'overlap';
	}
	// 全体で同時に動かす数の上限（手動でも同じ）。開始待ちは数えない（どのウィンドウも開いていない
	// リポジトリの回が、拾われるまでの最大 12 時間ほかの回を止めないように。拾う側の claim で数える）
	if (paradisCountRunningRuns(pool.runs) >= pool.maxConcurrent) {
		return pool.botPatrol ? 'botConcurrency' : 'globalConcurrency';
	}
	if (trigger === 'manual') {
		// 手動の実行は利用者が今ボタンを押したものなので、回数と間隔では止めない（回数には数える）
		return undefined;
	}
	const current = scheduledFor ?? now;
	const dayStart = paradisStartOfLocalDay(current);
	const dayEnd = paradisStartOfLocalDay(dayStart + 36 * 60 * PARADIS_MINUTE_MS);
	const sameDay = (run: IParadisScheduledRunRecord) => countsTowardLimit(run) && limitTime(run) >= dayStart && limitTime(run) < dayEnd;
	// Bot の見回りは、手動の「今すぐ見回る」を 1 日の回数に数えない（1 時間ごとの見回りで朝に 1 回押すと、その日の最後の
	// 回が落ちるため）。手動の回は全体の枠にも数えないので、見回りの回数は式が決める
	if (own.filter(run => sameDay(run) && !(pool.botPatrol && run.trigger === 'manual')).length >= definition.dailyLimit) {
		return 'dailyLimit';
	}
	// 全体の 1 日の上限は自動の回だけで数える（手動の回は数えない）
	// Bot の枠は、刈り込みで消した一回きりのタイマーの回（控え）も数える
	const extra = pool.botPatrol && extraBotDaily !== undefined ? extraBotDaily(dayStart, dayEnd) : 0;
	if (pool.runs.filter(run => run.trigger !== 'manual' && sameDay(run)).length + extra >= pool.maxDailyTotal) {
		return pool.botPatrol ? 'botDailyLimit' : 'globalDailyLimit';
	}
	const minGap = PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES * PARADIS_MINUTE_MS;
	const tooSoon = own.some(run => {
		if (!countsTowardLimit(run)) {
			return false;
		}
		// 予定の時刻どうしの間隔（判定の遅れに左右されない）と、実際に始めた時刻どうしの間隔の両方を見る。
		// 後から実行する回は予定の時刻が古いので、予定どうしだけでは直前の回とくっついて走りうる。
		// 実際の時刻の方は判定の遅れ（最大 3 分）だけ許す
		const scheduledTooClose = scheduledFor !== undefined && run.scheduledFor !== undefined && Math.abs(scheduledFor - run.scheduledFor) < minGap;
		return scheduledTooClose || now - run.createdAt < minGap - PARADIS_SCHEDULED_RUN_ON_TIME_MS;
	});
	return tooSoon ? 'tooSoon' : undefined;
}

/**
 * 片付け候補のスペース（毎回新しいスペースを作る定期実行で、新しい方から数えて
 * `PARADIS_SCHEDULED_RUN_KEEP_SPACES` 件より古いもの）。自動では消さない。
 *
 * 同じスペースが2回載ることはない（スペースは実行ごとに作るため）が、念のため state key で
 * 重複を除く。実行中のものは候補にしない。`isAlive` で、もう消えたスペースを除く。
 */
export function paradisCleanupCandidateSpaces(definitionId: string, runs: readonly IParadisScheduledRunRecord[], isAlive: (space: IParadisScheduledRunSpace) => boolean = () => true): IParadisScheduledRunRecord[] {
	// 消えたスペースは「新しい 5 件」に数えない（先に生きているものへ絞ってから切る）
	const withSpace = runs
		.filter(run => run.definitionId === definitionId && run.space !== undefined && isAlive(run.space))
		.sort((a, b) => b.createdAt - a.createdAt);
	const seen = new Set<string>();
	const unique = withSpace.filter(run => {
		const key = run.space!.stateKey;
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
	return unique.slice(PARADIS_SCHEDULED_RUN_KEEP_SPACES).filter(run => paradisIsFinishedRunStatus(run.status));
}

/** 実行の記録の状態の表示名（事前確認で見送った回は「事前確認で見送り」）。 */
export function paradisScheduledRunRecordStatusLabel(run: Pick<IParadisScheduledRunRecord, 'status' | 'reason'>): string {
	if (run.status === 'skipped' && (run.reason === 'precheckFailed' || run.reason === 'precheckUntrusted')) {
		return localize('paradis.scheduledRuns.status.precheckSkipped', "事前確認で見送り");
	}
	return paradisScheduledRunStatusLabel(run.status);
}

/** 状態の表示名。 */
export function paradisScheduledRunStatusLabel(status: ParadisScheduledRunStatus): string {
	switch (status) {
		case 'pending': return localize('paradis.scheduledRuns.status.pending', "開始待ち");
		case 'starting': return localize('paradis.scheduledRuns.status.starting', "起動中");
		case 'running': return localize('paradis.scheduledRuns.status.running', "実行中");
		case 'needsAttention': return localize('paradis.scheduledRuns.status.needsAttention', "要対応");
		case 'completed': return localize('paradis.scheduledRuns.status.completed', "完了");
		case 'timedOut': return localize('paradis.scheduledRuns.status.timedOut', "時間切れ");
		case 'failed': return localize('paradis.scheduledRuns.status.failed', "失敗");
		case 'skipped': return localize('paradis.scheduledRuns.status.skipped', "スキップ");
		case 'cancelled': return localize('paradis.scheduledRuns.status.cancelled', "停止");
		case 'lost': return localize('paradis.scheduledRuns.status.lost', "不明");
	}
}

/** 理由の表示文。 */
export function paradisScheduledRunReasonLabel(reason: ParadisScheduledRunReason, run?: Pick<IParadisScheduledRunRecord, 'skippedCount' | 'coalesced'>): string {
	switch (reason) {
		case 'dailyLimit': return localize('paradis.scheduledRuns.reason.dailyLimit', "1 日の回数上限に達したため実行しませんでした");
		case 'overlap': return localize('paradis.scheduledRuns.reason.overlap', "前の回がまだ動いていたため実行しませんでした");
		case 'globalConcurrency': return localize('paradis.scheduledRuns.reason.globalConcurrency', "ほかの定期実行が {0} つ動いていたため実行しませんでした", PARADIS_SCHEDULED_RUN_MAX_CONCURRENT);
		case 'globalDailyLimit': return localize('paradis.scheduledRuns.reason.globalDailyLimit', "定期実行全体の 1 日の上限（{0} 回）に達したため実行しませんでした", PARADIS_SCHEDULED_RUN_MAX_DAILY_TOTAL);
		case 'tooSoon': return localize('paradis.scheduledRuns.reason.tooSoon', "前の回から {0} 分たっていないため実行しませんでした", PARADIS_SCHEDULED_RUN_MIN_INTERVAL_MINUTES);
		case 'missedTooOld': return localize('paradis.scheduledRuns.reason.missedTooOld', "スリープ中・終了中に過ぎた {0} 回分は 12 時間より前なので実行しませんでした", run?.skippedCount ?? 1);
		case 'noWindowTooOld': return localize('paradis.scheduledRuns.reason.noWindowTooOld', "実行できるウィンドウが開かないまま 12 時間たちました");
		case 'disabled': return localize('paradis.scheduledRuns.reason.disabled', "無効にしたため取りやめました");
		case 'deleted': return localize('paradis.scheduledRuns.reason.deleted', "削除したため取りやめました");
		case 'appRestarted': return localize('paradis.scheduledRuns.reason.appRestarted', "開始する前にアプリを終了したため取りやめました");
		case 'timeoutWhileWaiting': return localize('paradis.scheduledRuns.reason.timeoutWhileWaiting', "許可・質問の回答を待ったまま 30 分たったため停止しました");
		case 'timeoutNoStatus': return localize('paradis.scheduledRuns.reason.timeoutNoStatus', "30 分で停止しました（エージェントの状態が届きませんでした。hook が設置されていない可能性があります）");
		case 'timeout': return localize('paradis.scheduledRuns.reason.timeout', "30 分で停止しました");
		case 'terminalClosed': return localize('paradis.scheduledRuns.reason.terminalClosed', "ターミナルが閉じられました");
		case 'windowClosed': return localize('paradis.scheduledRuns.reason.windowClosed', "ウィンドウを閉じたため停止しました");
		case 'userStopped': return localize('paradis.scheduledRuns.reason.userStopped', "手動で停止しました");
		case 'repositoryMissing': return localize('paradis.scheduledRuns.reason.repositoryMissing', "リポジトリがこのウィンドウに見つかりませんでした");
		case 'launchFailed': return localize('paradis.scheduledRuns.reason.launchFailed', "エージェントを起動できませんでした");
		case 'heartbeatLost': return localize('paradis.scheduledRuns.reason.heartbeatLost', "実行していたウィンドウから報告が途絶えました");
		case 'precheckFailed': return localize('paradis.scheduledRuns.reason.precheckFailed', "事前確認が通らなかったため、エージェントを起動しませんでした");
		case 'precheckUntrusted': return localize('paradis.scheduledRuns.reason.precheckUntrusted', "リポジトリを信頼していないため、事前確認のコマンドを実行せずに見送りました");
		case 'botsOff': return localize('paradis.scheduledRuns.reason.botsOff', "Bot の機能がオフのため見回りませんでした");
		case 'botPaused': return localize('paradis.scheduledRuns.reason.botPaused', "Bot を一時停止しているため見回りませんでした");
		case 'botUnsupported': return localize('paradis.scheduledRuns.reason.botUnsupported', "この Bot のエージェントは読むだけに制限できないため見回りませんでした");
		case 'botMissed': return localize('paradis.scheduledRuns.reason.botMissed', "スリープ中・終了中に過ぎた見回り {0} 回分は実行しませんでした（次の時刻から見回ります）", run?.skippedCount ?? 1);
		case 'botNoWindow': return localize('paradis.scheduledRuns.reason.botNoWindow', "見回りを起動できるウィンドウ（この PC のウィンドウ）が開いていませんでした");
		case 'botBusy': return localize('paradis.scheduledRuns.reason.botBusy', "前の見回りがまだ動いていたため見回りませんでした");
		case 'botConcurrency': return localize('paradis.scheduledRuns.reason.botConcurrency', "ほかの Bot の見回りが {0} つ動いていたため見回りませんでした", PARADIS_BOT_PATROL_MAX_CONCURRENT);
		case 'botDailyLimit': return localize('paradis.scheduledRuns.reason.botDailyLimit', "見回り全体の 1 日の上限（{0} 回）に達したため見回りませんでした", PARADIS_BOT_PATROL_MAX_DAILY_TOTAL);
		case 'botsTurnedOff': return localize('paradis.scheduledRuns.reason.botsTurnedOff', "Bot の機能がオフになったため見回りを止めました");
	}
}
