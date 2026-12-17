// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { GithubConsumption, GithubErrorEntry, GithubRateLimitEntry } from '../../store.js';

/**
 * GitHub API の画面（`/settings/usage/github`）の、呼び出し元・worktree の表示名と、消費ペース・エラーの行の算出。
 * 値はすべてリレーで届いている `GithubUsageResult` から作る。
 */

/** 資源の表示名（`core` → `REST`）。 */
export function githubResourceLabel(resource: string): string {
	switch (resource) {
		case 'core': return 'REST';
		case 'graphql': return 'GraphQL';
		case 'search': return 'Search';
		default: return resource;
	}
}

/** 呼び出し元の表示名。`raw` は人向けの名前に直したときだけ持つ（補足の小さい文字で元の識別子を添える）。 */
export interface GithubCallSiteLabel {
	readonly label: string;
	readonly raw: string | undefined;
}

/** 識別子に含まれる語から、何を取りに行った呼び出しかを決める（上から順に見る）。 */
const TOPICS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
	{ pattern: /rate[_ ]?limit|rate limit probe/i, label: 'レート枠の確認' },
	{ pattern: /review[_-]?threads?|reviews?|comments?/i, label: 'レビューとコメント' },
	{ pattern: /check[_-]?runs?|check[_-]?suites?|checks|statuses|status|actions|workflow|runs?\b/i, label: 'CI の状態' },
	{ pattern: /pull[_-]?requests?|pulls?\b|\bpr\b/i, label: 'プルリクエスト' },
	{ pattern: /issues?/i, label: 'Issue' },
	{ pattern: /commits?/i, label: 'コミット' },
	{ pattern: /branch(es)?|refs?\b/i, label: 'ブランチ' },
	{ pattern: /viewer|\buser\b|login/i, label: 'アカウント情報' },
	{ pattern: /repos?(itor(y|ies))?\b/i, label: 'リポジトリ' },
];

function topicOf(text: string): string | undefined {
	return TOPICS.find(topic => topic.pattern.test(text))?.label;
}

/**
 * 呼び出し元（`gh pr view`・`REST GET /repos/{owner}/{repo}/pulls`・`githubPRFetcher.reviewThreads` など）を
 * 「プルリクエスト（gh）」のような人向けの名前にする。分からないものは元の文字のまま（`raw` は持たない）。
 */
export function githubCallSiteLabel(callSite: string): GithubCallSiteLabel {
	const trimmed = callSite.trim();
	const via = /^gh\b/i.test(trimmed)
		? 'gh'
		: /^REST\b/.test(trimmed)
			? 'REST'
			: /^GraphQL\b/.test(trimmed)
				? 'GraphQL'
				: undefined;
	const topic = topicOf(trimmed);
	if (topic === undefined) {
		return { label: trimmed, raw: undefined };
	}
	return { label: via !== undefined ? `${topic}（${via}）` : topic, raw: trimmed };
}

/** worktree のパスの表示名（最後のフォルダ名。区切りしか無ければ元のまま）。 */
export function githubWorktreeLabel(path: string): string {
	const parts = path.split(/[\\/]+/).filter(part => part.length > 0);
	return parts[parts.length - 1] ?? path;
}

/** `12分`・`1時間5分`・`3時間`（1分未満は `1分未満`）。 */
export function formatEtaMinutes(ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 1) {
		return '1分未満';
	}
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) {
		return `${minutes}分`;
	}
	return rest === 0 ? `${hours}時間` : `${hours}時間${rest}分`;
}

/** 消費ペースの1行。 */
export interface GithubConsumptionRow {
	readonly key: string;
	readonly name: string;
	/** `12件/分`。ペースが出せなければ `—`。 */
	readonly pace: string;
	/** `直近5分 30件 · 直近1時間 220件`。 */
	readonly detail: string | undefined;
	/** 使い切る見込みの文（リセットより先に使い切るときだけ）。 */
	readonly exhaustion: string | undefined;
	/** サンプル間の消費量（古い順）。 */
	readonly series: readonly number[];
}

function formatPace(perMinute: number | undefined): string {
	if (perMinute === undefined || !Number.isFinite(perMinute)) {
		return '—';
	}
	const value = perMinute >= 10 ? Math.round(perMinute).toLocaleString('en-US') : perMinute.toFixed(1);
	return `${value}件/分`;
}

/**
 * 資源ごとの消費ペース（PC が測ったアカウント全体の消費。Para Code 以外の消費も含む）。
 * 使い切る見込み（`exhaustionEtaMs`）は PC が値を作った時刻（`generatedAt`）からの時間なので、今の時刻で差し引く。
 * 同じ資源のレート枠（`rateLimits`）のリセットの時刻を過ぎていたら、見込みは出さない。
 * 並びは REST・GraphQL・Search・その他の順。
 */
export function githubConsumptionRows(consumption: readonly GithubConsumption[], generatedAt: number, now: number, rateLimits: readonly GithubRateLimitEntry[] = []): GithubConsumptionRow[] {
	const resetAtOf = new Map(rateLimits.map(entry => [entry.resource, entry.resetAt]));
	const order = ['core', 'graphql', 'search'];
	const rank = (resource: string) => {
		const index = order.indexOf(resource);
		return index === -1 ? order.length : index;
	};
	return [...consumption]
		.sort((a, b) => rank(a.resource) - rank(b.resource) || a.resource.localeCompare(b.resource))
		.map(item => {
			const parts = [
				item.rolling5m !== undefined ? `直近5分 ${item.rolling5m.toLocaleString('en-US')}件` : undefined,
				item.rolling1h !== undefined ? `直近1時間 ${item.rolling1h.toLocaleString('en-US')}件` : undefined,
			].filter((part): part is string => part !== undefined);
			// 古い値のままリセットの時刻を過ぎたら、枠は戻っているので見込みを出さない
			const resetAt = resetAtOf.get(item.resource);
			const reset = resetAt !== undefined && now >= resetAt;
			const remaining = item.exhaustionEtaMs !== undefined && !reset ? item.exhaustionEtaMs - Math.max(0, now - generatedAt) : undefined;
			return {
				key: item.resource,
				name: githubResourceLabel(item.resource),
				pace: formatPace(item.perMinute),
				detail: parts.length > 0 ? parts.join(' · ') : undefined,
				exhaustion: remaining !== undefined
					? remaining > 0 ? `このペースだと約${formatEtaMinutes(remaining)}で使い切ります` : 'このペースだと、もう使い切っている見込みです'
					: undefined,
				series: item.series,
			};
		});
}

/** レート枠のうち REST・GraphQL 以外（Search など）。画面の上の2枚に出ないものを並べる。 */
export function githubOtherRateLimits(rateLimits: readonly GithubRateLimitEntry[]): GithubRateLimitEntry[] {
	return rateLimits.filter(entry => entry.resource !== 'core' && entry.resource !== 'graphql');
}

/** 直近のエラーの1行。 */
export interface GithubErrorRow {
	readonly key: string;
	readonly at: number;
	readonly title: string;
	/** 呼び出し元の元の識別子・worktree（分かるものだけ）。 */
	readonly meta: string | undefined;
	readonly message: string;
}

/** 直近のエラー（新しい順、上限 `limit` 件）。 */
export function githubErrorRows(errors: readonly GithubErrorEntry[], limit: number): GithubErrorRow[] {
	return [...errors]
		.sort((a, b) => b.at - a.at)
		.slice(0, limit)
		.map((error, index) => {
			const callSite = githubCallSiteLabel(error.callSite);
			const meta = [callSite.raw, error.worktreePath !== undefined ? githubWorktreeLabel(error.worktreePath) : undefined]
				.filter((part): part is string => part !== undefined)
				.join(' · ');
			return {
				key: `${error.at}:${index}`,
				at: error.at,
				title: callSite.label,
				meta: meta.length > 0 ? meta : undefined,
				message: error.message,
			};
		});
}
