// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { UsageAgent, UsageBlockData, UsageDashboardResult, UsageSessionData } from '../../store.js';
import { chartOther, chartSeries } from '../../theme.js';
import { dayUnpriced, isUnpricedSlice, localDateKey } from '../../usageFormat.js';
import type { AgentFilter, ModelCost } from './usageDetailModel.js';

/**
 * コストの画面（`/settings/usage/cost`）のダッシュボードの算出。PC の AI コストのタブ（`paradisCcusageSection.ts`）と
 * 同じ考え方で、期間とエージェントの絞り込み・KPI・5時間ブロック・日別の積み上げ・リポジトリ別の集約を作る。
 * 値はすべてリレーで届いている `UsageDashboardResult` から作る（足りないものは足さない）。
 * 「今」は引数で受け取るので、テストで固定できる。
 */

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// 期間
// ---------------------------------------------------------------------------

/** 画面の最上部で選ぶ期間。 */
export type CostPeriod = 'today' | '7' | '30' | '90';

export const COST_PERIOD_OPTIONS: readonly { readonly value: CostPeriod; readonly label: string }[] = [
	{ value: 'today', label: '今日' },
	{ value: '7', label: '7日' },
	{ value: '30', label: '30日' },
	{ value: '90', label: '90日' },
];

/** 期間の日数（今日は 1）。 */
export function costPeriodDays(period: CostPeriod): number {
	return period === 'today' ? 1 : Number(period);
}

/** 見出しに添える期間の言葉（`今日`・`直近30日`）。 */
export function costPeriodLabel(period: CostPeriod): string {
	return period === 'today' ? '今日' : `直近${period}日`;
}

/** 日別のグラフに出す日数。値は日ごとにしか届かないので、「今日」でも 1 本にせず直近7日を出す。 */
export const MIN_CHART_DAYS = 7;
export function costChartDays(period: CostPeriod): number {
	return Math.max(MIN_CHART_DAYS, costPeriodDays(period));
}

/** 期間の最初の日（YYYY-MM-DD）。 */
function cutoffDate(windowDays: number, now: number): string {
	return localDateKey(new Date(now - (windowDays - 1) * DAY_MS));
}

// ---------------------------------------------------------------------------
// KPI
// ---------------------------------------------------------------------------

export interface CostTotals {
	readonly cost: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheCreationTokens: number;
	readonly cacheReadTokens: number;
	readonly totalTokens: number;
	/** キャッシュ読み取り率（%）。入力側のトークンが無ければ undefined。 */
	readonly cacheReadRate: number | undefined;
	/** エージェントごとのコスト（多い順。コストのあるものと、単価の分からないもの）。 */
	readonly agentCosts: readonly { readonly agent: UsageAgent; readonly cost: number; readonly unpriced?: boolean }[];
	/** 単価の分からない分があり、`cost` に入っていない。 */
	readonly unpriced?: boolean;
}

/**
 * 期間内の合計（KPI の4枚に使う）。キャッシュ読み取り率は PC と同じく
 * 「キャッシュ読み取り ÷（入力 + キャッシュ作成 + キャッシュ読み取り）」。
 */
export function costTotals(data: UsageDashboardResult, windowDays: number, agent: AgentFilter, now: number): CostTotals {
	const cutoff = cutoffDate(windowDays, now);
	let cost = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	let cacheCreationTokens = 0;
	let cacheReadTokens = 0;
	const byAgent = new Map<UsageAgent, number>();
	const unpricedAgents = new Set<UsageAgent>();
	for (const day of data.days) {
		if (day.date < cutoff) {
			continue;
		}
		for (const slice of day.models) {
			if (agent !== 'all' && slice.agent !== agent) {
				continue;
			}
			const sliceCost = Number.isFinite(slice.cost) ? slice.cost : 0;
			cost += sliceCost;
			inputTokens += slice.inputTokens;
			outputTokens += slice.outputTokens;
			cacheCreationTokens += slice.cacheCreationTokens;
			cacheReadTokens += slice.cacheReadTokens;
			byAgent.set(slice.agent, (byAgent.get(slice.agent) ?? 0) + sliceCost);
			if (isUnpricedSlice(slice)) {
				unpricedAgents.add(slice.agent);
			}
		}
	}
	const cacheDenominator = inputTokens + cacheCreationTokens + cacheReadTokens;
	return {
		cost,
		inputTokens,
		outputTokens,
		cacheCreationTokens,
		cacheReadTokens,
		totalTokens: inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens,
		cacheReadRate: cacheDenominator > 0 ? (cacheReadTokens / cacheDenominator) * 100 : undefined,
		agentCosts: [...byAgent.entries()]
			.filter(([key, value]) => value > 0 || unpricedAgents.has(key))
			.sort((a, b) => b[1] - a[1])
			.map(([key, value]) => ({ agent: key, cost: value, ...(unpricedAgents.has(key) ? { unpriced: true } : {}) })),
		...(unpricedAgents.size > 0 ? { unpriced: true } : {}),
	};
}

// ---------------------------------------------------------------------------
// 5時間ブロック
// ---------------------------------------------------------------------------

/**
 * まだ終わっていないブロック。PC 側の集計はキャッシュに載る（取得から時間が経ちうる）ので、終わったかどうかは
 * 取得時の `remainingMinutes` ではなく今の時刻で決める（`now >= endTime` なら終わっている）。
 */
export function activeBlock(block: UsageBlockData | undefined, now: number): UsageBlockData | undefined {
	return block !== undefined && now < block.endTime ? block : undefined;
}

export interface BlockProgress {
	/** 経過の割合（0〜1）。 */
	readonly ratio: number;
	/** 残りの分（切り上げ）。 */
	readonly remainingMinutes: number;
}

/** ブロックの進み具合と残り時間（今の時刻から出し直す）。 */
export function blockProgress(block: UsageBlockData, now: number): BlockProgress {
	const span = Math.max(1, block.endTime - block.startTime);
	return {
		ratio: Math.max(0, Math.min(1, (now - block.startTime) / span)),
		remainingMinutes: Math.max(0, Math.ceil((block.endTime - now) / 60_000)),
	};
}

/** `4時間11分`・`25分`・`3時間`。 */
export function formatDurationMinutes(minutes: number): string {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) {
		return `${rest}分`;
	}
	return rest === 0 ? `${hours}時間` : `${hours}時間${rest}分`;
}

/** `6:00`（24時間表記）。 */
export function formatClock(at: number): string {
	const date = new Date(at);
	return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// モデルの色と日別の積み上げ
// ---------------------------------------------------------------------------

/** グラフで色を分けるモデルの数（ほかは「その他」にまとめる）。 */
export const MAX_MODEL_SERIES = 5;

/**
 * モデルごとの色。期間の合計で多い順に `chartSeries` を割り当て、上位 {@link MAX_MODEL_SERIES} 個より後ろと
 * 金額の無いモデルは「その他」の色にする。グラフ・凡例・モデル別の点で同じものを使う。
 */
export function modelSeriesColors(models: readonly ModelCost[], max = MAX_MODEL_SERIES): Map<string, string> {
	const map = new Map<string, string>();
	let index = 0;
	for (const model of models) {
		if (map.has(model.model)) {
			continue;
		}
		if (model.cost > 0 && index < max) {
			map.set(model.model, chartSeries[index % chartSeries.length] ?? chartOther);
			index++;
		} else {
			map.set(model.model, chartOther);
		}
	}
	return map;
}

/** 系列（色を持つモデル）の並び。凡例に使う。「その他」があれば最後に足す。 */
export function seriesLegend(models: readonly ModelCost[], colors: ReadonlyMap<string, string>): { key: string; model: string | undefined; color: string }[] {
	const legend: { key: string; model: string | undefined; color: string }[] = [];
	let hasOther = false;
	for (const model of models) {
		const color = colors.get(model.model) ?? chartOther;
		if (color === chartOther) {
			hasOther ||= model.cost > 0;
			continue;
		}
		legend.push({ key: model.model, model: model.model, color });
	}
	if (hasOther) {
		legend.push({ key: '\u0000other', model: undefined, color: chartOther });
	}
	return legend;
}

export interface DailyStackSegment {
	readonly key: string;
	readonly color: string;
	readonly cost: number;
}

export interface DailyStack {
	/** YYYY-MM-DD。 */
	readonly date: string;
	readonly total: number;
	/** 下から積む順（系列の順、最後に「その他」）。コスト 0 の区切りは入れない。 */
	readonly segments: readonly DailyStackSegment[];
	/** その日にいちばん使ったモデル（金額のあるものが無ければ undefined）。 */
	readonly topModel: { readonly model: string; readonly cost: number } | undefined;
	/** 単価の分からない分があり、`total` に入っていない。 */
	readonly unpriced?: boolean;
}

/** 直近 windowDays 日の日別のモデル別の積み上げ（古い日が先頭、記録の無い日は 0）。 */
export function dailyStacks(data: UsageDashboardResult, windowDays: number, agent: AgentFilter, now: number, colors: ReadonlyMap<string, string>): DailyStack[] {
	const byDate = new Map(data.days.map(day => [day.date, day]));
	// 系列の順（色の割り当て順）。Map は挿入順を保つ。
	const order = new Map<string, number>();
	for (const [model, color] of colors) {
		if (color !== chartOther) {
			order.set(model, order.size);
		}
	}
	const out: DailyStack[] = [];
	for (let i = windowDays - 1; i >= 0; i--) {
		const date = localDateKey(new Date(now - i * DAY_MS));
		const day = byDate.get(date);
		const perSeries = new Map<string, number>();
		let other = 0;
		let total = 0;
		let topModel: { model: string; cost: number } | undefined;
		const perModel = new Map<string, number>();
		for (const slice of day?.models ?? []) {
			if (agent !== 'all' && slice.agent !== agent) {
				continue;
			}
			const cost = Number.isFinite(slice.cost) ? slice.cost : 0;
			if (!(cost > 0)) {
				continue;
			}
			total += cost;
			perModel.set(slice.model, (perModel.get(slice.model) ?? 0) + cost);
			if (order.has(slice.model)) {
				perSeries.set(slice.model, (perSeries.get(slice.model) ?? 0) + cost);
			} else {
				other += cost;
			}
		}
		for (const [model, cost] of perModel) {
			if (topModel === undefined || cost > topModel.cost) {
				topModel = { model, cost };
			}
		}
		const segments: DailyStackSegment[] = [...perSeries.entries()]
			.sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
			.map(([model, cost]) => ({ key: model, color: colors.get(model) ?? chartOther, cost }));
		if (other > 0) {
			segments.push({ key: '\u0000other', color: chartOther, cost: other });
		}
		out.push({ date, total, segments, topModel, ...(dayUnpriced(day, agent) ? { unpriced: true } : {}) });
	}
	return out;
}

/** モデルのシェア（%）。合計が 0 なら 0。 */
export function sharePercent(value: number, total: number): number {
	return total > 0 && Number.isFinite(value) ? (value / total) * 100 : 0;
}

// ---------------------------------------------------------------------------
// リポジトリ別
// ---------------------------------------------------------------------------

/**
 * ccusage のプロジェクト表記（`-Volumes-SSD-github-para-code` のようにパスの区切りが `-` に潰れたもの）から表示名を作る。
 * ホーム（`-Users-<名前>-`・`-home-<名前>-`）と外付けのボリューム（`-Volumes-<名前>-`）の前置き、その後の
 * `github-` などの置き場の名前を取り除く。区切りが `-` に潰れているので推定で、パスの中に `-` を含む名前は
 * 正しく分けられないことがある。PC の `paradisCcusageProjectDisplayName` と同じ規則（古い PC から届いた名前も
 * ここで作り直す）。
 */
export function projectDisplayName(rawName: string): string {
	let name = rawName.replace(/^-(?:Users|home)-[^-]+-/, '').replace(/^-Volumes-[^-]+-/, '');
	name = name.replace(/^(?:github|projects|repos|src|dev|work)-/, '');
	return name.length > 0 ? name : rawName;
}

/**
 * 表示名を除いた前の部分を、親のフォルダとして読める形にする（`/Volumes/SSD/github`、ホームの下は `~/github`）。
 * 推定（`-` に潰れた区切りを `/` に戻すだけ）なので、補足の小さい文字にだけ使う。前の部分が無ければ undefined。
 */
export function projectParentLabel(rawName: string, displayName: string): string | undefined {
	if (!rawName.startsWith('-') || !rawName.endsWith(displayName) || rawName.length === displayName.length) {
		return undefined;
	}
	const prefix = rawName.slice(0, rawName.length - displayName.length).replace(/-+$/, '');
	if (prefix.length === 0) {
		return undefined;
	}
	const path = prefix.replace(/-/g, '/');
	return path.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

interface WorktreeBase {
	readonly base: string;
	/** worktree と言い切れる形（Claude Code の `.claude/worktrees/`）。 */
	readonly definite: boolean;
	/** 束ねたときに子の行に出す短い名前。 */
	readonly label: string;
}

function worktreeBase(name: string): WorktreeBase {
	const claude = /^(?<base>.+?)--claude-worktrees-(?<rest>.+)$/.exec(name);
	if (claude?.groups !== undefined) {
		return { base: claude.groups['base'] ?? name, definite: true, label: claude.groups['rest'] ?? name };
	}
	const worktrees = /^(?<base>.+?)-worktrees-(?<rest>.+)$/.exec(name);
	if (worktrees?.groups !== undefined) {
		// `git-worktrees-manager` のような名前もあるので、本体か別の worktree があるときだけ束ねる
		return { base: worktrees.groups['base'] ?? name, definite: false, label: worktrees.groups['rest'] ?? name };
	}
	const numbered = /^(?<base>.+)-\d+$/.exec(name);
	if (numbered?.groups !== undefined) {
		return { base: numbered.groups['base'] ?? name, definite: false, label: name };
	}
	return { base: name, definite: false, label: name };
}

export interface ProjectChild {
	readonly rawName: string;
	/** 子の行の名前（worktree の名前）。 */
	readonly label: string;
	readonly cost: number;
	/** 単価の分からない分があり、`cost` に入っていない。 */
	readonly unpriced?: boolean;
}

export interface ProjectGroup {
	readonly key: string;
	readonly name: string;
	/** 親のフォルダ（推定）。 */
	readonly parent: string | undefined;
	readonly cost: number;
	readonly unpriced?: boolean;
	/** 束ねたプロジェクト（コストの多い順）。1つだけなら束ねていない。 */
	readonly children: readonly ProjectChild[];
}

/**
 * 同じリポジトリの worktree を1行に束ねる（タップで開く）。束ねるのは、Claude Code の worktree
 * （`<repo>/.claude/worktrees/<名前>`）と、`<repo>-worktrees-<名前>` や末尾の `-数字` を除いた名前が同じものが
 * 2つ以上あるとき（`sample-app`・`sample-app-2`・`sample-app-4`）。区切りが `-` に潰れた名前からの推定なので、
 * 末尾が数字の別のリポジトリ（`app-2` だけ）は1つなら束ねない。並びはコストの多い順。
 * 同じ `rawName` が別の名前で届く（表示名の規則が古い PC と新しい PC の合計）ことがあるので、先に `rawName` で足す。
 */
export function groupProjects(projects: readonly { readonly name: string; readonly rawName: string; readonly cost: number; readonly unpriced?: boolean }[]): ProjectGroup[] {
	const byRaw = new Map<string, { name: string; rawName: string; cost: number; unpriced?: boolean }>();
	for (const project of projects) {
		const existing = byRaw.get(project.rawName);
		byRaw.set(project.rawName, existing === undefined ? { ...project } : { ...existing, cost: existing.cost + project.cost, ...(project.unpriced ? { unpriced: true } : {}) });
	}
	const named = [...byRaw.values()].map(project => {
		const display = project.rawName.startsWith('-') ? projectDisplayName(project.rawName) : project.name;
		return { ...project, display, base: worktreeBase(display) };
	});
	const baseCounts = new Map<string, number>();
	for (const project of named) {
		baseCounts.set(project.base.base, (baseCounts.get(project.base.base) ?? 0) + 1);
	}
	const groups = new Map<string, { name: string; parent: string | undefined; cost: number; unpriced?: boolean; children: ProjectChild[]; hasMain: boolean }>();
	for (const project of named) {
		const { base } = project;
		const grouped = base.definite || (base.base !== project.display && (baseCounts.get(base.base) ?? 0) >= 2);
		const key = grouped ? base.base : project.display;
		const isMain = project.display === key;
		const parent = projectParentLabel(project.rawName, project.display);
		const group = groups.get(key) ?? { name: key, parent, cost: 0, children: [], hasMain: false };
		groups.set(key, group);
		group.cost += project.cost;
		if (project.unpriced) {
			group.unpriced = true;
		}
		group.children.push({ rawName: project.rawName, label: isMain ? key : base.label, cost: project.cost, ...(project.unpriced ? { unpriced: true } : {}) });
		// 親のフォルダはリポジトリ本体のもの（無ければ最初の worktree のもの）を出す
		if (isMain && !group.hasMain) {
			group.hasMain = true;
			group.parent = parent;
		}
	}
	return [...groups.entries()]
		.map(([key, group]) => ({
			key,
			name: group.name,
			parent: group.parent,
			cost: group.cost,
			...(group.unpriced ? { unpriced: true } : {}),
			children: [...group.children].sort((a, b) => b.cost - a.cost),
		}))
		.sort((a, b) => b.cost - a.cost);
}

// ---------------------------------------------------------------------------
// 取得できなかったレポート
// ---------------------------------------------------------------------------

const REPORT_LABEL: Readonly<Record<string, string>> = {
	daily: '日別',
	today: '今日',
	blocks: '5時間ブロック',
	session: 'セッション',
	projects: 'プロジェクト',
};

/** PC が返す取得できなかったレポートの名前（`daily, blocks`）を日本語にして「・」でつなぐ。知らない名前はそのまま。 */
export function failedReportsLabel(reports: readonly string[]): string {
	return reports.map(report => REPORT_LABEL[report] ?? report).join('・');
}

// ---------------------------------------------------------------------------
// セッション
// ---------------------------------------------------------------------------

/**
 * 期間内に動いたセッション（最後の動きが期間の最初の日かそれより後）。金額はセッションの通算（期間内だけの額ではない）。最後の動きの時刻が届いていないものは残す
 * （PC が「直近のもの」として選んで送ってくるため）。
 */
export function sessionsInPeriod(sessions: readonly UsageSessionData[], windowDays: number, now: number): UsageSessionData[] {
	const cutoff = cutoffDate(windowDays, now);
	return sessions.filter(session => session.lastActivity === undefined || localDateKey(new Date(session.lastActivity)) >= cutoff);
}
