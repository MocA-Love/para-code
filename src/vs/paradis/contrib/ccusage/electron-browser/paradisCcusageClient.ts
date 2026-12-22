/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE コメント)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// renderer から shared process の ccusage 実行チャネルを呼び、ダッシュボード表示用の
// 正規化済みデータ(IParadisCcusageDashboardData)へ変換するクライアント。
// ccusage の生 JSON 構造はレポート毎に形が違うため、UI からは直接参照させない。

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import { ParadisWarmLeaseController, PARADIS_WARM_LEASE_RENEW_INTERVAL_MS } from '../../../common/paradisWarmLease.js';
import {
	IParadisCcusageBlock,
	IParadisCcusageDailyRow,
	IParadisCcusageExecOptions,
	IParadisCcusageReportResult,
	IParadisCcusageReportValues,
	IParadisCcusageSessionRow,
	PARADIS_CCUSAGE_CHANNEL,
	PARADIS_CCUSAGE_FETCH_REPORT_COMMAND,
	PARADIS_CCUSAGE_TIMEZONE_PATTERN,
	ParadisCcusageAgent,
	ParadisCcusageProjects,
	ParadisCcusageWarmTarget,
	ParadisCcusageWarmTargetKind,
	paradisCcusageAgentForModel,
	paradisCcusageHasUnpriced,
	paradisCcusageUnpricedModels,
} from '../common/paradisCcusage.js';

export const PARADIS_CCUSAGE_SETTING_EXECUTABLE_PATH = 'paradis.ccusage.executablePath';

/** 常に取得する期間(日)。UI の期間フィルターの最大値と一致させる。 */
export const FETCH_WINDOW_DAYS = 90;

/** ダッシュボードの 4 つのレポート。 */
export type ParadisCcusageDashboardReport = 'daily' | 'blocks' | 'session' | 'projects';
/** 4 つ全部（モバイルの使用量はプロジェクト別も出す）。 */
export const PARADIS_CCUSAGE_DASHBOARD_REPORTS: readonly ParadisCcusageDashboardReport[] = ['daily', 'blocks', 'session', 'projects'];
/** デスクトップの AI コスト画面が使うレポート（プロジェクト別は出さない）。 */
export const PARADIS_CCUSAGE_DESKTOP_DASHBOARD_REPORTS: readonly ParadisCcusageDashboardReport[] = ['daily', 'blocks', 'session'];
/** 取らなかったレポートの印（失敗に数えない）。 */
const SKIPPED_REPORT = new Error('skipped');

/** 1日×1モデルのスライス(積み上げバー・モデル別集計の元データ)。 */
export interface IParadisCcusageModelSlice {
	readonly model: string;
	readonly agent: ParadisCcusageAgent;
	readonly cost: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheCreationTokens: number;
	readonly cacheReadTokens: number;
	/** ccusage がこのモデルの単価を知らない（金額に入っていない分がある）。 */
	readonly missingPricing?: boolean;
}

export interface IParadisCcusageDayData {
	/** YYYY-MM-DD。 */
	readonly date: string;
	readonly models: IParadisCcusageModelSlice[];
}

export interface IParadisCcusageBlockData {
	readonly startTime: number;
	readonly endTime: number;
	readonly costUSD: number;
	/** 単価の分からないモデルを使っていて、金額に入っていない分がある。 */
	readonly unpriced?: boolean;
	readonly remainingMinutes: number | undefined;
	readonly projectedCost: number | undefined;
	readonly projectedTokens: number | undefined;
	readonly costPerHour: number | undefined;
	readonly tokensPerMinute: number | undefined;
}

export interface IParadisCcusageSessionData {
	/** 表示用に整形済みのプロジェクト名。 */
	readonly project: string;
	/** ccusage が返す生のプロジェクトパス表記(ツールチップ用)。 */
	readonly rawProject: string;
	/** Claude Code の会話の id（保存したコンテキストの内訳を開くのに使う）。 */
	readonly sessionId?: string;
	readonly lastActivity: number | undefined;
	readonly models: string[];
	readonly totalTokens: number;
	readonly totalCost: number;
	/** 単価の分からないモデルを使っていて、金額に入っていない分がある。 */
	readonly unpriced?: boolean;
}

/** 今日の費用。`unpriced` は、単価の分からないモデルの分が `cost` に入っていないとき true。 */
export interface IParadisCcusageTodayCost {
	readonly cost: number;
	readonly unpriced: boolean;
}

export interface IParadisCcusageProjectData {
	readonly name: string;
	readonly rawName: string;
	/** 日別コスト(YYYY-MM-DD → USD)。期間フィルターはクライアント側で行う。 */
	readonly dailyCosts: { readonly date: string; readonly cost: number; readonly unpriced?: boolean }[];
}

export interface IParadisCcusageDashboardData {
	readonly days: IParadisCcusageDayData[];
	readonly block: IParadisCcusageBlockData | undefined;
	readonly sessions: IParadisCcusageSessionData[];
	readonly projects: IParadisCcusageProjectData[];
	/** 部分的に取得へ失敗したレポート名(UI で注記表示する)。 */
	readonly failedReports: string[];
	/**
	 * 値を ccusage から取った時刻（epoch ms）。レポートごとに違うときは最も古いもの。古い接続先（REH）からは
	 * 取得時刻が届かないので、組み立てた時刻になる。
	 */
	readonly fetchedAt: number;
	/** TTL を過ぎた前回の値を含む（裏で取り直している）。古い接続先からは常に未設定。 */
	readonly stale?: boolean;
}

/** ローカル時刻で YYYYMMDD を返す。 */
export function paradisCcusageDateArg(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, '0');
	const d = String(date.getDate()).padStart(2, '0');
	return `${y}${m}${d}`;
}

/** 手元のタイムゾーン（IANA 名）。ccusage の `--timezone` に渡せる形でなければ undefined。 */
export function paradisCcusageLocalTimeZone(): string | undefined {
	try {
		const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return typeof timezone === 'string' && PARADIS_CCUSAGE_TIMEZONE_PATTERN.test(timezone) ? timezone : undefined;
	} catch {
		return undefined;
	}
}

/**
 * ccusage の "-Users-example-projects-para-code" 形式のプロジェクト表記から表示名を作る。
 * パス区切りが '-' に潰されていて復元不能なため、ホームディレクトリ相当と外付けのボリューム
 * （"-Volumes-<名前>-"）の前置きをヒューリスティックに取り除くだけに留める(元表記はツールチップで参照可能にする)。
 * モバイルの `app/mobile/src/features/settings/usageCostModel.ts` の `projectDisplayName` も同じ規則なので、変えるときは両方を直す。
 */
export function paradisCcusageProjectDisplayName(rawName: string): string {
	let name = rawName.replace(/^-(?:Users|home)-[^-]+-/, '').replace(/^-Volumes-[^-]+-/, '');
	name = name.replace(/^(?:github|projects|repos|src|dev|work)-/, '');
	return name.length > 0 ? name : rawName;
}

type ParadisCcusageRouteId = 'local' | `remote:${number}`;

/** `fetchReport` を持たない古い接続先で代わりに呼ぶコマンド。 */
const LEGACY_REPORT_COMMANDS: Readonly<Record<ParadisCcusageWarmTargetKind, string>> = {
	daily: 'fetchDaily',
	today: 'fetchDaily',
	blocks: 'fetchActiveBlock',
	session: 'fetchRecentSessions',
	projects: 'fetchProjects',
};

interface IParadisCcusageRoute {
	readonly routeId: ParadisCcusageRouteId;
	readonly channel: IChannel;
}

export class ParadisCcusageClient {
	private readonly remoteRouteIds = new WeakMap<object, number>();
	private readonly warmLeaseRoutes = new Map<string, IParadisCcusageRoute>();
	/** `fetchReport` を持たないと分かった接続先（古い REH）。 */
	private readonly legacyRoutes = new Set<ParadisCcusageRouteId>();
	private nextRemoteRouteId = 0;

	constructor(
		@ISharedProcessService private readonly sharedProcessService: ISharedProcessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IRemoteAgentService private readonly remoteAgentService: IRemoteAgentService,
	) { }

	/** status表示が必要な間、daily targetのwarm leaseを維持する。 */
	createStatusWarmLease(): IDisposable {
		return this.createWarmLease(() => this.statusWarmTargets());
	}

	/** dashboard表示が必要な間、warm leaseを維持する。`reports` は画面が使うレポート（省けば 4 つ全部）。 */
	createDashboardWarmLease(reports: readonly ParadisCcusageDashboardReport[] = PARADIS_CCUSAGE_DASHBOARD_REPORTS): IDisposable {
		return this.createWarmLease(() => this.dashboardWarmTargets().filter(target => (reports as readonly string[]).includes(target.kind)));
	}

	/** mobile providerのowner-scoped dashboard leaseを1回更新する。 */
	setDashboardWarmLease(ownerId: string, active: boolean): Promise<void> {
		return this.setWarmLeaseOnRoute(ownerId, active, active ? this.dashboardWarmTargets() : []);
	}

	private createWarmLease(targetFactory: () => readonly ParadisCcusageWarmTarget[]): IDisposable {
		const store = new DisposableStore();
		const controller = store.add(new ParadisWarmLeaseController(
			ownerId => this.setWarmLeaseOnRoute(ownerId, true, targetFactory()),
			ownerId => this.setWarmLeaseOnRoute(ownerId, true, targetFactory()),
			ownerId => this.setWarmLeaseOnRoute(ownerId, false, []),
			runner => new RunOnceScheduler(runner, PARADIS_WARM_LEASE_RENEW_INTERVAL_MS),
			() => `ccusage:${generateUuid()}`,
		));
		store.add(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(PARADIS_CCUSAGE_SETTING_EXECUTABLE_PATH)) {
				controller.refresh();
			}
		}));
		controller.setEnabled(true);
		return store;
	}

	private async setWarmLeaseOnRoute(ownerId: string, active: boolean, targets: readonly ParadisCcusageWarmTarget[]): Promise<void> {
		const previousRoute = this.warmLeaseRoutes.get(ownerId);
		if (!active) {
			const releaseRoute = previousRoute ?? this.resolveRoute();
			this.warmLeaseRoutes.delete(ownerId);
			await releaseRoute.channel.call<void>('setWarmLease', [{ ownerId, active: false, targets: [] }]);
			return;
		}

		const currentRoute = this.resolveRoute();
		if (previousRoute?.routeId === currentRoute.routeId) {
			await previousRoute.channel.call<void>('setWarmLease', [{ ownerId, active: true, targets }]);
			return;
		}
		if (previousRoute) {
			this.warmLeaseRoutes.delete(ownerId);
			try {
				await previousRoute.channel.call<void>('setWarmLease', [{ ownerId, active: false, targets: [] }]);
			} catch {
				// 切断済みrouteのrelease失敗は、新routeのacquireを妨げない。
			}
		}
		// 送信後の応答だけ失われた場合も、退役時は同じrouteへ補償releaseする。
		this.warmLeaseRoutes.set(ownerId, currentRoute);
		await currentRoute.channel.call<void>('setWarmLease', [{ ownerId, active: true, targets }]);
	}

	private resolveRoute(): IParadisCcusageRoute {
		const remoteConnection = this.remoteAgentService.getConnection();
		if (!remoteConnection) {
			return { routeId: 'local', channel: this.sharedProcessService.getChannel(PARADIS_CCUSAGE_CHANNEL) };
		}
		let routeNumber = this.remoteRouteIds.get(remoteConnection);
		if (routeNumber === undefined) {
			routeNumber = ++this.nextRemoteRouteId;
			this.remoteRouteIds.set(remoteConnection, routeNumber);
		}
		return { routeId: `remote:${routeNumber}`, channel: remoteConnection.getChannel(PARADIS_CCUSAGE_CHANNEL) };
	}

	private statusWarmTargets(): readonly ParadisCcusageWarmTarget[] {
		return [{ kind: 'today', options: this.warmOptions(1) }];
	}

	private dashboardWarmTargets(): readonly ParadisCcusageWarmTarget[] {
		const datedOptions = this.warmOptions(FETCH_WINDOW_DAYS);
		return [
			{ kind: 'daily', options: datedOptions },
			{ kind: 'blocks', options: this.warmOptions(undefined) },
			{ kind: 'session', options: datedOptions },
			{ kind: 'projects', options: datedOptions },
		];
	}

	private warmOptions(sinceDays: number | undefined): ParadisCcusageWarmTarget['options'] {
		const options = this.execOptions(sinceDays);
		return {
			...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
			...(options.since === undefined ? {} : { since: options.since }),
			...(options.timezone === undefined ? {} : { timezone: options.timezone }),
		};
	}

	private execOptions(sinceDays: number | undefined, bypassCache?: boolean): IParadisCcusageExecOptions {
		const executablePath = this.configurationService.getValue<string>(PARADIS_CCUSAGE_SETTING_EXECUTABLE_PATH);
		const options: { executablePath?: string; since?: string; timezone?: string; bypassCache?: boolean } = {};
		if (typeof executablePath === 'string' && executablePath.trim().length > 0) {
			options.executablePath = executablePath.trim();
		}
		if (sinceDays !== undefined) {
			const since = new Date();
			since.setDate(since.getDate() - (sinceDays - 1));
			options.since = paradisCcusageDateArg(since);
		}
		// SSH 先で数えるときは、日付の区切りを手元のタイムゾーンに合わせる。`since` と「今日」は手元の日付で
		// 作っているのに、接続先の ccusage は接続先のタイムゾーンで日ごとに集計するため、時差の分だけ
		// 「今日」の行が見つからない（ステータスバーが $0.00 になる）。手元で数えるときは同じなので渡さない。
		const timezone = this.remoteAgentService.getConnection() ? paradisCcusageLocalTimeZone() : undefined;
		if (timezone !== undefined) {
			options.timezone = timezone;
		}
		if (bypassCache) {
			options.bypassCache = true;
		}
		return options;
	}

	/**
	 * 今日1日分の合計コスト(USD)。ステータスバー・メニューバー表示用。
	 * `--since` に今日を渡す `today` で取る。ccusage 20.0.26 以降は期間より前に書かれたファイルを開かないので、
	 * ダッシュボードの「90日分の daily」より読む量がずっと少ない（90日分はダッシュボードが見えている間だけ取る）。
	 * `today` を知らない接続先（この版より古い REH）では、前と同じ90日分の daily から今日の行を拾う。
	 */
	async fetchTodayCost(): Promise<number | undefined> {
		return (await this.fetchToday())?.cost;
	}

	/** {@link fetchTodayCost} に、単価の分からない分があるかを添えたもの。 */
	async fetchToday(): Promise<IParadisCcusageTodayCost | undefined> {
		let report: IParadisCcusageReportResult<IParadisCcusageDailyRow[]>;
		try {
			report = await this.fetchReport('today', this.execOptions(1));
		} catch (error) {
			if (!String((error as Error | undefined)?.message ?? '').includes('Invalid fetchReport kind')) {
				throw error;
			}
			report = await this.fetchReport('daily', this.execOptions(FETCH_WINDOW_DAYS));
		}
		const rows = report.value;
		if (!Array.isArray(rows)) {
			return undefined;
		}
		const now = new Date();
		// 昨日以前に取った古い値には今日の行が無い。$0.00 と出さず「分からない」にする（裏で取り直している）。
		if (report.stale && report.fetchedAt < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
			return undefined;
		}
		const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
		const todayRow = rows.find(row => row.period === today);
		return { cost: todayRow?.totalCost ?? 0, unpriced: paradisCcusageHasUnpriced(todayRow?.modelBreakdowns) };
	}

	/**
	 * ダッシュボード一式を取得する。常に最大期間(90日)分を取得し、期間の絞り込みは
	 * 呼び出し側(エディタ)が日付でスライスする — 期間切り替えのたびに CLI を再実行しないため。
	 * 一部レポートの失敗は failedReports として返し、全体は成立させる。
	 */
	async fetchDashboard(bypassCache = false, reports: readonly ParadisCcusageDashboardReport[] = PARADIS_CCUSAGE_DASHBOARD_REPORTS): Promise<IParadisCcusageDashboardData> {
		const options = this.execOptions(FETCH_WINDOW_DAYS, bypassCache);
		const assembledAt = Date.now();
		// 画面が使わないレポートは取らない（取らなかったものは空として返し、失敗には数えない）
		const skip = <T>(): Promise<T> => Promise.reject(SKIPPED_REPORT);
		const [daily, block, sessions, projects] = await Promise.allSettled([
			this.fetchReport('daily', options),
			reports.includes('blocks') ? this.fetchReport('blocks', this.execOptions(undefined, bypassCache)) : skip<IParadisCcusageReportResult<IParadisCcusageReportValues['blocks']>>(),
			reports.includes('session') ? this.fetchReport('session', options) : skip<IParadisCcusageReportResult<IParadisCcusageReportValues['session']>>(),
			reports.includes('projects') ? this.fetchReport('projects', options) : skip<IParadisCcusageReportResult<IParadisCcusageReportValues['projects']>>(),
		]);
		const fulfilled = [daily, block, sessions, projects].flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
		const failed = (result: PromiseSettledResult<unknown>) => result.status === 'rejected' && result.reason !== SKIPPED_REPORT;

		const failedReports: string[] = [];
		if (daily.status === 'rejected') {
			failedReports.push('daily');
		}
		if (failed(block)) {
			failedReports.push('blocks');
		}
		if (failed(sessions)) {
			failedReports.push('session');
		}
		if (failed(projects)) {
			failedReports.push('projects');
		}
		// daily はダッシュボードの土台なので、失敗したらエラーとして扱う
		if (daily.status === 'rejected') {
			throw daily.reason instanceof Error ? daily.reason : new Error(String(daily.reason));
		}

		const stale = fulfilled.some(result => result.stale);
		const days = normalizeDaily(daily.value.value);
		return {
			days,
			block: block.status === 'fulfilled' ? normalizeBlock(block.value.value, days) : undefined,
			sessions: sessions.status === 'fulfilled' ? normalizeSessions(sessions.value.value) : [],
			projects: projects.status === 'fulfilled' ? normalizeProjects(projects.value.value) : [],
			failedReports,
			fetchedAt: Math.min(assembledAt, ...fulfilled.map(result => result.fetchedAt)),
			...(stale ? { stale } : {}),
		};
	}

	/**
	 * レポート1つを取得時刻と古さ付きで取る。`fetchReport` を持たない古い接続先（REH）では従来の
	 * コマンドを呼び、取得時刻は今、古さは無しとして扱う。
	 */
	private async fetchReport<K extends ParadisCcusageWarmTargetKind>(kind: K, options: IParadisCcusageExecOptions): Promise<IParadisCcusageReportResult<IParadisCcusageReportValues[K]>> {
		// SSH で繋いでいる間、エージェントは接続先で動くので、使った量も接続先のホームに
		// 記録される。手元で数えるとその分がまるごと抜けるため、繋いでいる先へ聞く
		// （同じチャネルを REH 側にも生やしてある）。
		const route = this.resolveRoute();
		if (!this.legacyRoutes.has(route.routeId)) {
			try {
				return await route.channel.call<IParadisCcusageReportResult<IParadisCcusageReportValues[K]>>(PARADIS_CCUSAGE_FETCH_REPORT_COMMAND, [{ kind, options }]);
			} catch (error) {
				if (!String((error as Error | undefined)?.message ?? '').includes(`Method not found: ${PARADIS_CCUSAGE_FETCH_REPORT_COMMAND}`)) {
					throw error;
				}
				this.legacyRoutes.add(route.routeId);
			}
		}
		const value = await route.channel.call<IParadisCcusageReportValues[K]>(LEGACY_REPORT_COMMANDS[kind], [options]);
		return { value, fetchedAt: Date.now(), stale: false };
	}
}

function normalizeDaily(rows: IParadisCcusageDailyRow[]): IParadisCcusageDayData[] {
	const days: IParadisCcusageDayData[] = [];
	for (const row of Array.isArray(rows) ? rows : []) {
		if (!row || typeof row.period !== 'string') {
			continue;
		}
		const models: IParadisCcusageModelSlice[] = [];
		for (const breakdown of row.modelBreakdowns ?? []) {
			if (!breakdown || typeof breakdown.modelName !== 'string') {
				continue;
			}
			models.push({
				model: breakdown.modelName,
				agent: paradisCcusageAgentForModel(breakdown.modelName),
				cost: breakdown.cost ?? 0,
				inputTokens: breakdown.inputTokens ?? 0,
				outputTokens: breakdown.outputTokens ?? 0,
				cacheCreationTokens: breakdown.cacheCreationTokens ?? 0,
				cacheReadTokens: breakdown.cacheReadTokens ?? 0,
				...(breakdown.missingPricing === true ? { missingPricing: true } : {}),
			});
		}
		days.push({ date: row.period, models });
	}
	days.sort((a, b) => a.date.localeCompare(b.date));
	return days;
}

/** ブロックのレポートには単価不明の印が無いので、同じ時期の日別の集計で単価の分からなかったモデルを使っているかで決める。 */
function normalizeBlock(block: IParadisCcusageBlock | undefined, days: readonly IParadisCcusageDayData[]): IParadisCcusageBlockData | undefined {
	if (!block) {
		return undefined;
	}
	const startTime = Date.parse(block.startTime);
	const endTime = Date.parse(block.endTime);
	if (isNaN(startTime) || isNaN(endTime)) {
		return undefined;
	}
	const unpricedModels = new Set(days.slice(-2).flatMap(day => paradisCcusageUnpricedModels(day.models)));
	return {
		startTime,
		endTime,
		costUSD: block.costUSD ?? 0,
		...((block.models ?? []).some(model => unpricedModels.has(model)) ? { unpriced: true } : {}),
		remainingMinutes: block.projection?.remainingMinutes,
		projectedCost: block.projection?.totalCost,
		projectedTokens: block.projection?.totalTokens,
		costPerHour: block.burnRate?.costPerHour,
		tokensPerMinute: block.burnRate?.tokensPerMinute,
	};
}

function normalizeSessions(rows: IParadisCcusageSessionRow[]): IParadisCcusageSessionData[] {
	const sessions: IParadisCcusageSessionData[] = [];
	for (const row of Array.isArray(rows) ? rows : []) {
		if (!row) {
			continue;
		}
		const rawProject = row.projectPath ?? row.sessionId ?? '';
		const lastActivity = row.lastActivity ? Date.parse(row.lastActivity) : NaN;
		sessions.push({
			project: paradisCcusageProjectDisplayName(rawProject),
			rawProject,
			...(row.sessionId !== undefined && /^[A-Za-z0-9._:-]{1,200}$/.test(row.sessionId) ? { sessionId: row.sessionId } : {}),
			lastActivity: isNaN(lastActivity) ? undefined : lastActivity,
			models: row.modelsUsed ?? [],
			totalTokens: row.totalTokens ?? 0,
			totalCost: row.totalCost ?? (row.modelBreakdowns ?? []).reduce((sum, b) => sum + (b.cost ?? 0), 0),
			...(paradisCcusageHasUnpriced(row.modelBreakdowns) ? { unpriced: true } : {}),
		});
	}
	sessions.sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
	return sessions;
}

function normalizeProjects(projects: ParadisCcusageProjects): IParadisCcusageProjectData[] {
	const result: IParadisCcusageProjectData[] = [];
	for (const [rawName, rows] of Object.entries(projects ?? {})) {
		const dailyCosts = (Array.isArray(rows) ? rows : [])
			.filter(row => typeof row?.date === 'string')
			.map(row => ({ date: row.date!, cost: row.totalCost ?? 0, ...(paradisCcusageHasUnpriced(row.modelBreakdowns) ? { unpriced: true } : {}) }));
		result.push({ name: paradisCcusageProjectDisplayName(rawName), rawName, dailyCosts });
	}
	return result;
}
