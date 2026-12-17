// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisMobileReviewState, type ParadisMobileReviewState } from '../../../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileDiffReview.js';
import type { DiffRow } from '../../components/diffParser.js';
import { classifyMobileFileKind } from '../../components/officeCapability.js';
import type { ReviewMarks } from './codeCache.js';
import type { ScmEntry } from './scmModel.js';

/**
 * 差分レビュー（Orca の MobileDiffReview*）の判定。React に依存しない純関数で、
 * `diffReview.test.ts` で固定している。差分の行への分解は既存の `parseUnifiedDiff` を使う。
 */

/** 上の絞り込み（Orca の All / Unreviewed / Reviewed）。 */
export type ReviewFilter = 'all' | 'todo' | 'done';

export const REVIEW_FILTERS: readonly { readonly key: ReviewFilter; readonly label: string }[] = [
	{ key: 'all', label: 'すべて' },
	{ key: 'todo', label: '未確認' },
	{ key: 'done', label: '確認済み' },
];

/**
 * そのファイルの確認の状態。確認した後に中身が変わった（識別が違う）ものは `changed` で、
 * 「確認済み」には数えない（もう一度見てほしいので「未確認」の絞り込みに入る）。
 */
export function reviewStateOf(entry: ScmEntry, marks: ReviewMarks): ParadisMobileReviewState {
	return paradisMobileReviewState(entry.identity, marks[entry.path]);
}

export function isReviewed(entry: ScmEntry, marks: ReviewMarks): boolean {
	return reviewStateOf(entry, marks) === 'reviewed';
}

/** 絞り込んだ一覧（前後の移動・ファイルの一覧の対象）。 */
export function reviewQueue(entries: readonly ScmEntry[], marks: ReviewMarks, filter: ReviewFilter): ScmEntry[] {
	if (filter === 'all') {
		return [...entries];
	}
	return entries.filter(entry => isReviewed(entry, marks) === (filter === 'done'));
}

/**
 * 前後のファイル。端まで行ったら反対の端へ回る（モックと同じ）。絞り込んだ一覧が空なら
 * 全体から選ぶ。いまのファイルが一覧に無ければ、進むときは先頭・戻るときは末尾から。
 */
export function stepReview(entries: readonly ScmEntry[], queue: readonly ScmEntry[], currentPath: string | undefined, delta: 1 | -1): string | undefined {
	const list = queue.length > 0 ? queue : entries;
	if (list.length === 0) {
		return undefined;
	}
	const at = list.findIndex(entry => entry.path === currentPath);
	if (at < 0) {
		return (delta > 0 ? list[0] : list[list.length - 1])?.path;
	}
	return list[(at + delta + list.length) % list.length]?.path;
}

/** 確認済みにした後に進む先（いまのファイルより後ろの未確認 → 先頭からの未確認）。無ければ undefined。 */
export function nextUnreviewed(entries: readonly ScmEntry[], marks: ReviewMarks, currentPath: string): string | undefined {
	const at = entries.findIndex(entry => entry.path === currentPath);
	const ordered = at < 0 ? entries : [...entries.slice(at + 1), ...entries.slice(0, at)];
	return ordered.find(entry => entry.path !== currentPath && !isReviewed(entry, marks))?.path;
}

/**
 * PC から届いた印（`reviewGet` / `reviewSet` の応答の `marks`）を読む。形の違う1件は飛ばす
 * （PC の不具合で1件おかしくても、残りの進み具合は見せる）。
 */
export function parseReviewMarks(value: unknown): ReviewMarks {
	const marks: Record<string, { identity: string; reviewedAt: number }> = {};
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return marks;
	}
	for (const [path, raw] of Object.entries(value as Record<string, unknown>)) {
		const mark = raw as { identity?: unknown; reviewedAt?: unknown } | null;
		if (mark !== null && typeof mark === 'object' && typeof mark.identity === 'string' && typeof mark.reviewedAt === 'number') {
			marks[path] = { identity: mark.identity, reviewedAt: mark.reviewedAt };
		}
	}
	return marks;
}

/**
 * 「確認済みをステージ」の対象。確認済みで（確認した後に変わっていない）、作業ツリーにまだステージしていない
 * 変更があるもの。最終の判定（中身が同じか）は PC がステージの直前に行う。
 */
export function stageableEntries(entries: readonly ScmEntry[], marks: ReviewMarks): ScmEntry[] {
	return entries.filter(entry => entry.group !== 'staged' && entry.kind !== 'conflict' && isReviewed(entry, marks));
}

/**
 * ソース管理の一覧の「+」で、まず `reviewStage` を送るか。確認済みかどうかは PC が保存している印で決まり、
 * 手元の写しは差分画面を開くまで空のことがある（再起動後・別の端末で確認した後）ので、手元の印では絞らない。
 * PC が扱えて、まだステージしていない衝突でない変更なら送る（PC がステージしなければ、ただのステージに代える）。
 */
export function shouldTryReviewStage(entry: ScmEntry, canStage: boolean): boolean {
	return canStage && entry.group !== 'staged' && entry.kind !== 'conflict';
}

/** 「確認済みをステージ」の結果。`changed` は確認した後に変わっていた件数、`unverified` は PC が確かめられなかった件数。 */
export interface ReviewStageResult {
	readonly staged: number;
	readonly skipped: number;
	readonly changed: number;
	readonly unverified: number;
}

/** PC の `reviewStage` の応答（`staged` はパス、`skipped` は `{ path, reason }` の一覧）を件数にする。 */
export function reviewStageResult(reply: { readonly staged?: unknown; readonly skipped?: unknown }): ReviewStageResult {
	const skipped = Array.isArray(reply.skipped) ? reply.skipped : [];
	const count = (reason: string) => skipped.filter(item => typeof item === 'object' && item !== null && (item as { reason?: unknown }).reason === reason).length;
	return { staged: Array.isArray(reply.staged) ? reply.staged.length : 0, skipped: skipped.length, changed: count('changed'), unverified: count('unverified') };
}

/** ステージしなかったものの説明（無ければ undefined）。理由ごとに、次にすることを書く。 */
export function reviewStageSkipNote(result: ReviewStageResult): string | undefined {
	const other = result.skipped - result.changed - result.unverified;
	const parts = [
		result.changed > 0 ? `確認した後に変わっていた ${result.changed} 件は確認し直してください。` : undefined,
		result.unverified > 0 ? `接続が不安定で確かめられなかった ${result.unverified} 件はステージしていません。もう一度お試しください。` : undefined,
		other > 0 ? `ほかの ${other} 件は、衝突しているなどの理由でステージしていません。` : undefined,
	].filter((part): part is string => part !== undefined);
	return parts.length > 0 ? parts.join(' ') : undefined;
}

/** 確認済みの件数（いまの一覧に残っていて、確認した後に変わっていないものだけ数える）。 */
export function reviewedCount(entries: readonly ScmEntry[], marks: ReviewMarks): number {
	return entries.filter(entry => isReviewed(entry, marks)).length;
}

export function diffStats(rows: readonly DiffRow[]): { readonly add: number; readonly del: number } {
	let add = 0;
	let del = 0;
	for (const row of rows) {
		if (row.kind === 'add') {
			add++;
		} else if (row.kind === 'del') {
			del++;
		}
	}
	return { add, del };
}

/** 行の左に出す番号（新しい側を優先し、削除行は古い側）。見出し行は出さない。 */
export function diffLineNumber(row: DiffRow): number | undefined {
	return row.kind === 'hunk' ? undefined : row.newNo ?? row.oldNo;
}

/** 横スクロールで並べる行の、桁の上限（極端に長い 1 行で中身の幅が際限なく伸びないように）。 */
export const DIFF_SCROLL_MAX_COLUMNS = 2_000;

/**
 * 差分の 1 行が等幅の字で何桁ぶんか。全角（CJK・全角記号・絵文字などの U+1100 以上の大半）は 2 桁、タブは 4 桁で数える。
 * 横スクロールのとき、すべての行を同じ幅にそろえる（追加・削除の地の色が行ごとに途切れないように）ために使う。
 */
export function diffTextColumns(text: string): number {
	let columns = 0;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		columns += char === '\t' ? 4 : code >= 0x1100 && !(code >= 0xff61 && code <= 0xff9f) ? 2 : 1;
	}
	return columns;
}

/**
 * 横スクロールのときの中身の幅（pt）。いちばん長い行の桁数 × 1 桁の幅に、行番号などの固定の幅を足す。
 * 表示の幅より狭ければ表示の幅にする（短い差分で行の地が途中で切れないように）。
 */
export function diffScrollWidth(rows: readonly DiffRow[], options: { readonly columnWidth: number; readonly gutter: number; readonly viewport: number }): number {
	let longest = 0;
	for (const row of rows) {
		longest = Math.max(longest, diffTextColumns(row.text));
		if (longest >= DIFF_SCROLL_MAX_COLUMNS) {
			longest = DIFF_SCROLL_MAX_COLUMNS;
			break;
		}
	}
	return Math.max(options.viewport, Math.ceil(options.gutter + longest * options.columnWidth));
}

/** 行の頭の記号。 */
export function diffSign(row: DiffRow): string {
	return row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : '';
}

/**
 * 差分の取り方。表計算は PC 側がセルの色分けで作る差分（HTML）を見せる。それ以外の Office 形式は
 * 差分を作れない。残りは `git diff` のテキスト。
 */
export type DiffSource = 'text' | 'spreadsheet' | 'officeUnavailable';

export function diffSourceOf(path: string): DiffSource {
	const name = path.split('/').pop() ?? path;
	const office = classifyMobileFileKind(name);
	if (office === 'spreadsheet' && /\.(?:xlsx|xlsm)$/i.test(name)) {
		return 'spreadsheet';
	}
	return office !== undefined ? 'officeUnavailable' : 'text';
}

/** 実ファイルを開けるか（削除されたファイルは作業ツリーに無い）。 */
export function canOpenWorkingFile(entry: ScmEntry | undefined): boolean {
	return entry === undefined || entry.kind !== 'deleted';
}
