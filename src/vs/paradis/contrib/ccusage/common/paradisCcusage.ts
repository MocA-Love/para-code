/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ccusage CLI 連携の共有型定義。shared process 側(node/paradisCcusageChannel.ts)が
// `ccusage <report> --json` の出力をこの型で返し、renderer 側(electron-browser/)が集計・描画する。
// 型は ccusage v20 系の JSON 出力(実機検証済み)のサブセット。フィールド欠落に耐えるよう
// 数値系は undefined 許容で扱うこと。

export const PARADIS_CCUSAGE_CHANNEL = 'paradisCcusage';

/**
 * ccusage 実行1回あたりのタイムアウト(秒)の設定キー。node 層(shared process)と
 * electron-browser 層(設定スキーマ登録・設定ダイアログ)の両方から参照するため、
 * どちらのレイヤーからも import できる common に置く。
 */
export const PARADIS_CCUSAGE_SETTING_EXEC_TIMEOUT_SECONDS = 'paradis.ccusage.execTimeoutSeconds';

/**
 * 古い会話の記録を移した置き場（アーカイブの根）の設定キー。各要素の下の `claude`（`projects/` を持つ）と
 * `codex`（`sessions/` を持つ）を、手元の記録と一緒に ccusage へ読ませる。shared process が読むので
 * common に置く。
 */
export const PARADIS_CCUSAGE_SETTING_ARCHIVE_DIRS = 'paradis.ccusage.archiveDirs';

/** renderer から shared process へ渡す実行オプション。args はサービス側でホワイトリスト構築する。 */
export interface IParadisCcusageExecOptions {
	/** 設定 paradis.ccusage.executablePath の明示パス(空なら自動解決)。 */
	readonly executablePath?: string;
	/** YYYYMMDD 形式。 */
	readonly since?: string;
	/** YYYYMMDD 形式。 */
	readonly until?: string;
	/** IANA タイムゾーン(例: Asia/Tokyo)。 */
	readonly timezone?: string;
	/** true なら shared process の結果キャッシュ(TTL)を無視して再実行する(手動更新用)。 */
	readonly bypassCache?: boolean;
}

/**
 * leaseで温められる固定report種別。`today` はステータスバー・メニューバーの今日の利用額だけに使う `daily` で、
 * `--since` に今日を渡す。ccusage 20.0.26 以降は期間より前に書かれたファイルを開かないので、90 日の `daily` より
 * ずっと軽い。90 日の `daily` とはキャッシュを分ける（同じ鍵だと互いの値を古い値として返し合う）。
 */
export type ParadisCcusageWarmTargetKind = 'daily' | 'today' | 'blocks' | 'session' | 'projects';

/** {@link ParadisCcusageWarmTargetKind} の全部（IPC で受け取った値の確認に使う）。 */
export const PARADIS_CCUSAGE_REPORT_KINDS: readonly ParadisCcusageWarmTargetKind[] = ['daily', 'today', 'blocks', 'session', 'projects'];

/** IPC で受け取った値が {@link ParadisCcusageWarmTargetKind} か。 */
export function isParadisCcusageReportKind(value: unknown): value is ParadisCcusageWarmTargetKind {
	return typeof value === 'string' && (PARADIS_CCUSAGE_REPORT_KINDS as readonly string[]).includes(value);
}

/** warm CLIへ渡せる正規化済みoption。 */
export type ParadisCcusageWarmTargetOptions = Readonly<{
	readonly executablePath?: string;
	readonly since?: string;
	/** SSH 先で数えるときだけ付く、手元のタイムゾーン（{@link IParadisCcusageExecOptions.timezone}）。 */
	readonly timezone?: string;
}>;

/** `--timezone` に渡してよい値（IANA のタイムゾーン名の文字だけ）。 */
export const PARADIS_CCUSAGE_TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

/** owner leaseが要求する1つのwarm対象。 */
export type ParadisCcusageWarmTarget = Readonly<{
	readonly kind: ParadisCcusageWarmTargetKind;
	readonly options: ParadisCcusageWarmTargetOptions;
}>;

/** IPCのsetWarmLease commandが受け取るpayload。 */
export type ParadisCcusageWarmLeasePayload = Readonly<{
	readonly ownerId: string;
	readonly active: boolean;
	readonly targets: readonly ParadisCcusageWarmTarget[];
}>;

/** モデル単位の内訳(daily/session 共通)。 */
export interface IParadisCcusageModelBreakdown {
	readonly modelName: string;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheCreationTokens?: number;
	readonly cacheReadTokens?: number;
	readonly cost?: number;
	/** ccusage の価格表にそのモデルが無い（金額は 0 か、単価の分かった分だけ）。20.0.46 と 20.1.3 の `--offline` で出ることを確かめた（2026-12-22）。 */
	readonly missingPricing?: boolean;
}

/** 統合 `ccusage daily --json` の1日分。 */
export interface IParadisCcusageDailyRow {
	/** YYYY-MM-DD。 */
	readonly period: string;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheCreationTokens?: number;
	readonly cacheReadTokens?: number;
	readonly totalCost?: number;
	readonly totalTokens?: number;
	readonly modelBreakdowns?: IParadisCcusageModelBreakdown[];
	readonly modelsUsed?: string[];
	readonly metadata?: { readonly agents?: string[] };
}

/** `ccusage blocks --json --active` の1ブロック分。 */
export interface IParadisCcusageBlock {
	readonly id: string;
	readonly isActive?: boolean;
	readonly isGap?: boolean;
	/** ISO 8601。 */
	readonly startTime: string;
	readonly endTime: string;
	readonly actualEndTime?: string;
	readonly costUSD?: number;
	readonly totalTokens?: number;
	readonly models?: string[];
	readonly tokenCounts?: {
		readonly inputTokens?: number;
		readonly outputTokens?: number;
		readonly cacheCreationInputTokens?: number;
		readonly cacheReadInputTokens?: number;
	};
	readonly burnRate?: {
		readonly costPerHour?: number;
		readonly tokensPerMinute?: number;
	} | null;
	readonly projection?: {
		readonly remainingMinutes?: number;
		readonly totalCost?: number;
		readonly totalTokens?: number;
	} | null;
}

/** `ccusage claude session --json` の1セッション分(Claude Code のみ)。 */
export interface IParadisCcusageSessionRow {
	readonly sessionId?: string;
	/** 例: "-Users-example-projects-para-code"(パス区切りが '-' に変換されたもの)。 */
	readonly projectPath?: string;
	readonly firstActivity?: string;
	readonly lastActivity?: string;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly cacheCreationTokens?: number;
	readonly cacheReadTokens?: number;
	readonly totalCost?: number;
	readonly totalTokens?: number;
	readonly modelBreakdowns?: IParadisCcusageModelBreakdown[];
	readonly modelsUsed?: string[];
}

/** `ccusage claude daily --instances --json` の projects 値(プロジェクト名 → 日別行)。 */
export interface IParadisCcusageProjectDailyRow {
	readonly date?: string;
	readonly totalCost?: number;
	readonly totalTokens?: number;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly modelBreakdowns?: IParadisCcusageModelBreakdown[];
}

export type ParadisCcusageProjects = { readonly [projectName: string]: IParadisCcusageProjectDailyRow[] };

/**
 * `fetchReport` の戻り値。値に、それを ccusage から取った時刻と、TTL を過ぎた前回の値かどうかを添える。
 * TTL を過ぎていても前回の値があれば待たせずに返し（`stale: true`）、裏で取り直す（stale-while-revalidate）。
 */
export interface IParadisCcusageReportResult<T> {
	readonly value: T;
	/** その値を ccusage から取り終えた時刻（epoch ms）。 */
	readonly fetchedAt: number;
	/** TTL を過ぎた前回の値（裏で取り直している）。 */
	readonly stale: boolean;
}

/** `fetchReport` の種類ごとの値。 */
export interface IParadisCcusageReportValues {
	readonly daily: IParadisCcusageDailyRow[];
	readonly today: IParadisCcusageDailyRow[];
	readonly blocks: IParadisCcusageBlock | undefined;
	readonly session: IParadisCcusageSessionRow[];
	readonly projects: ParadisCcusageProjects;
}

/** チャネルのコマンド名。この版より古い接続先（REH）には無い（Method not found）。 */
export const PARADIS_CCUSAGE_FETCH_REPORT_COMMAND = 'fetchReport';

/** shared process チャネルのメソッドと戻り値。 */
export interface IParadisCcusageService {
	/** レポート1つを、取得時刻と古さ付きで返す（{@link IParadisCcusageReportResult}）。 */
	fetchReport<K extends ParadisCcusageWarmTargetKind>(kind: K, options: IParadisCcusageExecOptions): Promise<IParadisCcusageReportResult<IParadisCcusageReportValues[K]>>;
	/** ownerのwarm対象を更新する。空配列はownerをreleaseする。 */
	setWarmLease(ownerId: string, targets: readonly ParadisCcusageWarmTarget[]): void;
	/** 統合 daily(全エージェント合算・モデル別内訳付き)。 */
	fetchDaily(options: IParadisCcusageExecOptions): Promise<IParadisCcusageDailyRow[]>;
	/** アクティブな5時間ブロック(存在しなければ undefined)。 */
	fetchActiveBlock(options: IParadisCcusageExecOptions): Promise<IParadisCcusageBlock | undefined>;
	/** Claude Code の直近セッション(新しい順)。 */
	fetchRecentSessions(options: IParadisCcusageExecOptions): Promise<IParadisCcusageSessionRow[]>;
	/** Claude Code のプロジェクト別日別使用量。 */
	fetchProjects(options: IParadisCcusageExecOptions): Promise<ParadisCcusageProjects>;
}

/** ダッシュボードのエージェント軸。ccusage のソース名(claude/codex/gemini)に対応。 */
export type ParadisCcusageAgent = 'claude' | 'codex' | 'gemini' | 'other';

/** モデル名からエージェントを推定する(統合 daily はモデル単位でしかソースが分からないため)。 */
export function paradisCcusageAgentForModel(modelName: string): ParadisCcusageAgent {
	const name = modelName.toLowerCase();
	if (name.startsWith('claude')) {
		return 'claude';
	}
	if (name.startsWith('gpt') || name.includes('codex') || name.startsWith('o1') || name.startsWith('o3') || name.startsWith('o4')) {
		return 'codex';
	}
	if (name.startsWith('gemini')) {
		return 'gemini';
	}
	return 'other';
}

/** {@link paradisCcusageUnpricedModels} が読むモデルごとの合計。 */
export interface IParadisCcusageModelCostTotal {
	readonly model: string;
	readonly cost: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheCreationTokens: number;
	readonly cacheReadTokens: number;
	/** ccusage が単価を知らないと印を付けた分を含む。 */
	readonly missingPricing?: boolean;
}

/**
 * 単価の分からない分を含むか。ccusage の印（`missingPricing`）が付いているか、トークンを使っているのに金額が 0 のとき
 * （印を出さない古い ccusage のため）。特定のモデル名は決め打ちしない。金額が欠けた値（NaN）も 0 と同じに扱う。
 */
export function paradisCcusageIsUnpriced(total: Omit<IParadisCcusageModelCostTotal, 'model'>): boolean {
	return total.missingPricing === true
		|| (total.inputTokens + total.outputTokens + total.cacheCreationTokens + total.cacheReadTokens > 0 && !(total.cost > 0));
}

/** 単価の分からない分を含むモデル（{@link paradisCcusageIsUnpriced}）を、渡した順に返す。 */
export function paradisCcusageUnpricedModels(totals: readonly IParadisCcusageModelCostTotal[]): string[] {
	return totals.filter(paradisCcusageIsUnpriced).map(total => total.model);
}

/** モデルごとの内訳に、単価の分からない分があるか。 */
export function paradisCcusageHasUnpriced(breakdowns: readonly IParadisCcusageModelBreakdown[] | undefined): boolean {
	return (breakdowns ?? []).some(breakdown => paradisCcusageIsUnpriced({
		cost: breakdown.cost ?? 0,
		inputTokens: breakdown.inputTokens ?? 0,
		outputTokens: breakdown.outputTokens ?? 0,
		cacheCreationTokens: breakdown.cacheCreationTokens ?? 0,
		cacheReadTokens: breakdown.cacheReadTokens ?? 0,
		missingPricing: breakdown.missingPricing,
	}));
}
