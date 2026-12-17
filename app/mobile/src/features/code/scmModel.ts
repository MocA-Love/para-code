// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisMobileDiffIdentity } from '../../../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileDiffReview.js';
import { scmChangeKind, scmChangeMeta, type ScmChangeKind, type ScmChangeMeta } from '../../scmChangeKind.js';
import type { ScmStatusResult } from '../../store.js';

/**
 * ソース管理の画面（Orca の MobileSourceControlPanel）で使う判定。React に依存しない純関数で、
 * `scmModel.test.ts` で固定している。記号・色・呼び名は既存の `src/scmChangeKind.ts` を使い、
 * ここでは「どの区分に並べるか」「主ボタンをどうするか」だけを決める。
 */

/** 一覧の区分（Orca の「Changes / Untracked Files / Staged Changes」）。 */
export type ScmGroup = 'changes' | 'untracked' | 'staged';

export interface ScmEntry {
	readonly path: string;
	readonly group: ScmGroup;
	/** 差分をインデックス側（`git diff --staged`）で取るか。 */
	readonly staged: boolean;
	readonly kind: ScmChangeKind;
	readonly meta: ScmChangeMeta;
	/**
	 * 変更の中身の識別（状態・パス・行数から PC と同じ関数で作る）。差分レビューで確認した後に
	 * 書き換えられたかを、確認したときの値と比べて見分ける。
	 */
	readonly identity: string;
	/**
	 * 一部だけステージされている（`MM` など。インデックス側にも作業ツリー側にも変化がある）。一覧では「変更」に出すが、
	 * ステージ済みの数にも入れる（コミットはステージ済みだけを対象にし、未ステージの分まで入れない）。
	 */
	readonly partiallyStaged: boolean;
}

/** 区分の見出しと並び順（Orca と同じ: 変更 → 未追跡 → ステージ済み）。 */
export const SCM_GROUPS: readonly { readonly group: ScmGroup; readonly title: string }[] = [
	{ group: 'changes', title: '変更' },
	{ group: 'untracked', title: '未追跡のファイル' },
	{ group: 'staged', title: 'ステージ済みの変更' },
];

/**
 * `git status --porcelain` の1件を区分に振り分ける。
 *  - `??` は未追跡
 *  - インデックス側だけに変化がある（`M ` `A ` など）ものはステージ済み
 *  - それ以外（作業ツリー側に変化がある・競合）は変更
 * 両側に変化がある `MM` は「変更」に1回だけ出し、差分は作業ツリー側を見せる（旧画面と同じ）。
 */
export function scmEntry(file: ScmStatusResult['files'][number]): ScmEntry {
	const kind = scmChangeKind(file.x, file.y);
	const letter = (file.x !== ' ' && file.x !== '?' ? file.x : file.y) || '?';
	const meta = scmChangeMeta(kind, letter);
	const identity = paradisMobileDiffIdentity(file);
	if (kind === 'untracked') {
		return { path: file.path, group: 'untracked', staged: false, kind, meta, identity, partiallyStaged: false };
	}
	const indexChanged = file.x !== ' ' && file.x !== '' && kind !== 'conflict';
	const indexOnly = indexChanged && (file.y === ' ' || file.y === '');
	return { path: file.path, group: indexOnly ? 'staged' : 'changes', staged: indexOnly, kind, meta, identity, partiallyStaged: indexChanged && !indexOnly };
}

export function scmEntries(status: ScmStatusResult | undefined): ScmEntry[] {
	return (status?.files ?? []).map(scmEntry);
}

/** 区分ごとにまとめる（空の区分は出さない）。並びは {@link SCM_GROUPS} の順、区分の中は PC から届いた順。 */
export function groupScmEntries(entries: readonly ScmEntry[]): { readonly group: ScmGroup; readonly title: string; readonly entries: readonly ScmEntry[] }[] {
	return SCM_GROUPS
		.map(({ group, title }) => ({ group, title, entries: entries.filter(entry => entry.group === group) }))
		.filter(section => section.entries.length > 0);
}

/**
 * ソース管理の一覧に並べる区分（{@link groupScmEntries} に、一部だけステージした `MM` などの写しを「ステージ済み」に足したもの）。
 * 一部だけステージしたファイルは「変更」（作業ツリー側。押すとステージ）と「ステージ済み」（インデックス側。押すと外す）の
 * 両方に出す。BranchCard のステージ済みの数（{@link scmCounts}）と、ステージ済みの欄の件数を揃えるため。
 *
 * **差分レビューの前後の移動・件数（`orderedScmEntries`・`scmCounts`）には使わない**（1 パス 1 件の前提が崩れる）。
 * 行の key は `group:path` にする（同じパスが 2 回出る）。
 */
export function scmPanelSections(entries: readonly ScmEntry[]): { readonly group: ScmGroup; readonly title: string; readonly entries: readonly ScmEntry[] }[] {
	// 写しの行は押すと同じファイルの差分（作業ツリー側）を開くので、一部だけステージしたものだと分かる呼び名にする
	const partial = entries.filter(entry => entry.partiallyStaged).map(entry => ({ ...entry, group: 'staged' as const, staged: true, meta: { ...entry.meta, label: `${entry.meta.label}（一部ステージ済み）` } }));
	return SCM_GROUPS
		.map(({ group, title }) => ({
			group,
			title,
			entries: group === 'staged' ? [...entries.filter(entry => entry.group === 'staged'), ...partial] : entries.filter(entry => entry.group === group),
		}))
		.filter(section => section.entries.length > 0);
}

/** 一括のステージ・解除の計画。 */
export interface ScmBulkStagePlan {
	/** 対象（衝突と、PC が受け付けないパスを除いたもの）。 */
	readonly targets: readonly ScmEntry[];
	/** PC へ送る単位（1 回の要求に入れられる数で区切ったパス）。 */
	readonly batches: readonly (readonly string[])[];
	/** PC が受け付けない形のパス（`/` や `"` で始まるもの）で、送らなかった件数。 */
	readonly excluded: number;
}

/**
 * 区分の見出しの「すべてステージ」「すべて外す」で送るもの。PC の `stage` / `unstage` は 1 回に `maxPaths` 件までで、
 * 形の悪いパスが 1 件でもあると要求全体を断るので、ここで除いて区切る。
 *  - ステージ: まだステージしていない変更があるもの（「ステージ済み」以外。一部だけステージしたものを含む）
 *  - 外す: ステージした変更があるもの（一部だけステージしたものを含む）
 * どちらも衝突は対象にしない（行の「+」「−」と同じ）。
 */
export function scmBulkStagePlan(entries: readonly ScmEntry[], operation: 'stage' | 'unstage', maxPaths: number): ScmBulkStagePlan {
	const wanted = entries.filter(entry => entry.kind !== 'conflict' && (operation === 'stage' ? entry.group !== 'staged' : entry.staged || entry.partiallyStaged));
	const seen = new Set<string>();
	const targets: ScmEntry[] = [];
	let excluded = 0;
	for (const entry of wanted) {
		if (seen.has(entry.path)) {
			continue;
		}
		seen.add(entry.path);
		if (entry.path.startsWith('/') || entry.path.startsWith('"')) {
			excluded++;
			continue;
		}
		targets.push(entry);
	}
	const size = Math.max(1, maxPaths);
	const batches: string[][] = [];
	for (let start = 0; start < targets.length; start += size) {
		batches.push(targets.slice(start, start + size).map(entry => entry.path));
	}
	return { targets, batches, excluded };
}

/** 画面に出す順（区分の順）に並べ直した一覧。差分レビューの前後の移動もこの順で行う。 */
export function orderedScmEntries(entries: readonly ScmEntry[]): ScmEntry[] {
	return groupScmEntries(entries).flatMap(section => section.entries);
}

export interface ScmCounts {
	/** まだステージされていない変更があるもの（未追跡・一部だけステージされたものを含む）。 */
	readonly unstaged: number;
	/** ステージされた変更があるもの（一部だけステージされたものを含む）。 */
	readonly staged: number;
	readonly total: number;
}

export function scmCounts(entries: readonly ScmEntry[]): ScmCounts {
	const stagedOnly = entries.filter(entry => entry.group === 'staged').length;
	const partial = entries.filter(entry => entry.partiallyStaged).length;
	return { unstaged: entries.length - stagedOnly, staged: stagedOnly + partial, total: entries.length };
}

/** git が返したパスがフォルダか（未追跡のフォルダは `docs/` のように末尾が `/`）。 */
export function isScmFolderPath(path: string): boolean {
	return path.endsWith('/');
}

/**
 * パスをファイル名と、それを含むフォルダに分ける（フォルダが無ければ空文字）。git は未追跡のフォルダを
 * `docs/` のように末尾の `/` 付きで返すので、分ける前に末尾の `/` を落とす（落とさないと名前が空になる）。
 */
export function splitPath(path: string): { readonly name: string; readonly dir: string } {
	const trimmed = path.replace(/\/+$/, '');
	const target = trimmed.length > 0 ? trimmed : path;
	const at = target.lastIndexOf('/');
	return at < 0 ? { name: target, dir: '' } : { name: target.slice(at + 1), dir: target.slice(0, at) };
}

/**
 * 上の区分（Orca と同じ「変更 / プルリクエスト / コミット」）。プルリクエストは PC が PR の詳細を
 * 返せる（`pr.view.v1`、Orca W2-36）ときだけ出す。
 */
export type ScmSegment = 'changes' | 'pr' | 'history';

export const SCM_SEGMENTS: readonly { readonly key: ScmSegment; readonly label: string }[] = [
	{ key: 'changes', label: '変更' },
	{ key: 'history', label: 'コミット' },
];

const SCM_SEGMENTS_WITH_PR: readonly { readonly key: ScmSegment; readonly label: string }[] = [
	{ key: 'changes', label: '変更' },
	{ key: 'pr', label: 'プルリクエスト' },
	{ key: 'history', label: 'コミット' },
];

/** 並べる区分（PC が PR の詳細を返せなければ「プルリクエスト」を出さない）。 */
export function scmSegments(withPullRequest: boolean): readonly { readonly key: ScmSegment; readonly label: string }[] {
	return withPullRequest ? SCM_SEGMENTS_WITH_PR : SCM_SEGMENTS;
}

export interface CommitActionInput {
	/** PC へ要求を出せるか。 */
	readonly live: boolean;
	/** 変更の件数（一覧をまだ読めていなければ undefined）。 */
	readonly total: number | undefined;
	readonly message: string;
	readonly committing: boolean;
}

export interface CommitAction {
	readonly label: string;
	readonly disabled: boolean;
	/** 押せない理由（押したときにトーストで出す。押せるときは undefined）。 */
	readonly reason: string | undefined;
	/** メッセージの入力欄を出すか（コミットするものが無ければ点線の札に置き換える）。 */
	readonly showInput: boolean;
	/** コミットの実行中（入力欄を編集できなくする）。 */
	readonly busy: boolean;
}

/**
 * コミットバーの主ボタン（Orca の mobile-source-control-primary-action）。
 *
 * Orca は「すべてステージ → コミット → プッシュ」と状況で変わるが、PC 側にあるのは
 * 「すべての変更をまとめてコミット」（`git add -A` のあとコミット）だけなので、主ボタンは
 * コミット1つになる。押せないときの理由の優先順は 接続 → 変更の有無 → メッセージ。
 */
export function commitAction(input: CommitActionInput): CommitAction {
	if (input.committing) {
		return { label: 'コミット中…', disabled: true, reason: undefined, showInput: true, busy: true };
	}
	const showInput = input.total === undefined || input.total > 0;
	if (!input.live) {
		return { label: 'コミット', disabled: true, reason: 'PC に接続すると使えます', showInput, busy: false };
	}
	if (input.total === undefined) {
		return { label: 'コミット', disabled: true, reason: '変更を読み込んでいます', showInput, busy: false };
	}
	if (input.total === 0) {
		return { label: 'コミット', disabled: true, reason: 'コミットする変更はありません', showInput, busy: false };
	}
	if (input.message.trim().length === 0) {
		return { label: 'コミット', disabled: true, reason: 'コミットメッセージを入れてください', showInput, busy: false };
	}
	return { label: 'コミット', disabled: false, reason: undefined, showInput, busy: false };
}

/**
 * 一覧の本文に何を出すか。読み込めた一覧は、接続が切れても・再読み込みに失敗しても出し続ける
 * （切れたことはバナー、失敗は一覧の上の1行で出す）。
 */
export type ListBodyState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'offline'; readonly reason: string }
	| { readonly kind: 'error'; readonly title: string; readonly message: string; readonly retryLabel: string }
	| { readonly kind: 'empty' }
	| { readonly kind: 'ready' };

export function listBodyState<T>(input: { readonly data: readonly T[] | undefined; readonly error: string | undefined; readonly unavailable: string | undefined }): ListBodyState {
	if (input.data !== undefined) {
		return input.data.length === 0 ? { kind: 'empty' } : { kind: 'ready' };
	}
	if (input.error !== undefined) {
		return isNoResponseError(input.error)
			? { kind: 'error', title: SCM_NO_RESPONSE_MESSAGE, message: 'PC または接続先から返事がありませんでした。もう一度試してください。', retryLabel: '再試行' }
			: { kind: 'error', title: '読み込めませんでした', message: input.error, retryLabel: '再読み込み' };
	}
	if (input.unavailable !== undefined) {
		return { kind: 'offline', reason: input.unavailable };
	}
	return { kind: 'loading' };
}

/** エラーを画面に出す文字列にする（機密は含まない。PC 側の文言をそのまま使う）。 */
export function errorMessage(error: unknown): string {
	return String(error instanceof Error ? error.message : error);
}

/** 接続先（SSH の接続先を含む）が返事をしなかったときに出す見出し。 */
export const SCM_NO_RESPONSE_MESSAGE = '接続先が応答していません';

/**
 * 返事が無かった失敗か。アプリの待ち時間切れ（`request timeout`）と、PC が接続先を待ちきれずに返した
 * 「接続先が応答しません」（PC 側の上限）の両方を含む。
 */
export function isNoResponseError(message: string): boolean {
	return message === 'request timeout' || message.startsWith('接続先が応答しません') || message === SCM_NO_RESPONSE_MESSAGE;
}

/** 変更の一覧の失敗を画面の文にする（返事が無かったものは {@link SCM_NO_RESPONSE_MESSAGE} にそろえる）。 */
export function scmErrorText(error: unknown): string {
	const message = errorMessage(error);
	return isNoResponseError(message) ? SCM_NO_RESPONSE_MESSAGE : message;
}

/** 変更の一覧に返事が無かったときに、自分で取り直す回数。 */
export const SCM_STATUS_AUTO_RETRIES = 1;

/**
 * `attempt` 回目（0 から）の失敗の後に、もう 1 回自分で取り直すか。返事が無かった失敗だけを取り直す
 * （git の失敗や不明なスペースは取り直しても同じなので、すぐに出す）。
 */
export function shouldAutoRetryScmStatus(attempt: number, message: string): boolean {
	return attempt < SCM_STATUS_AUTO_RETRIES && isNoResponseError(message);
}
