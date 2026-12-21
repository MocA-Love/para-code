/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「自然言語から worktree を作成してエージェントを実行」機能の共通型定義。
// shared process 側の git 実行チャネル (paradisWorktreeGitChannel.ts) と
// workbench 側のダイアログ (paradisCreateWorktreeDialog.ts) の間で共有する。

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { Event } from '../../../../base/common/event.js';
import { isLinux } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { GeneralShellType, PosixShellType, TerminalShellType, WindowsShellType } from '../../../../platform/terminal/common/terminal.js';
import { paradisStripTerminalControlCharacters } from '../../../common/paradisTerminalControlCharacters.js';
import { ParadisHostPath } from '../../../common/paradisHostPath.js';
import { ParadisWorkspaceLifecycleKind } from './paradisWorkspaceLifecycle.js';
import { paradisAgentImageMode, paradisIsSafeWorktreeImagePath } from './paradisWorktreeImageAttach.js';

/** shared process 上で git worktree 操作を行う IPC チャネル名。 */
export const PARADIS_WORKTREE_GIT_CHANNEL = 'paradisWorktreeGit';

/** リポジトリのブランチ一覧の取得結果。 */
export interface IParadisGitBranches {
	/** ローカルブランチ名（コミット日時の新しい順）。 */
	readonly branches: string[];
	/** メインチェックアウトの現在ブランチ（detached HEAD なら undefined）。 */
	readonly head: string | undefined;
	/**
	 * origin の既定のブランチ（`refs/remotes/origin/HEAD` の先。`origin/` を外した `main` の形）。origin が無い・
	 * origin/HEAD が無い・古い接続先のサーバーが返さないときは undefined。
	 */
	readonly originDefault?: string;
}

/**
 * 「新しいスペース」のダイアログで、ベースブランチの欄に最初に選ぶブランチ。プルダウンはローカルブランチだけなので、
 * 一覧にある名前だけを返す。順は、作成に失敗した後の再表示で渡された値（`pending`）、origin の既定のブランチ、`main`、
 * メインチェックアウトの今のブランチ。どれも一覧に無ければ undefined。
 * エージェントの道具・モバイル・定期実行の既定（省略時はメインチェックアウトの今のブランチ）はこれを使わない。
 */
export function paradisDefaultBaseBranch(branches: IParadisGitBranches, pending?: string): string | undefined {
	const candidates = [pending, branches.originDefault, 'main', branches.head];
	return candidates.find((name): name is string => !!name && branches.branches.includes(name));
}

/**
 * git worktree add の要求。パスはすべて「git を動かすマシン」から見たパス。
 *
 * 既定の `TPath` は {@link ParadisHostPath}。**送る側（renderer）は何も書き足さなくてよく**、
 * パスを `IParadisWorktreeGitHost.path()` 経由で作らない限り型エラーになる。
 * 電文を受け取る側（node）だけが `IParadisAddWorktreeRequest<string>` と明示して素の文字列を扱う。
 */
export interface IParadisAddWorktreeRequest<TPath extends string = ParadisHostPath> {
	/** 親リポジトリのルートパス。 */
	readonly repoPath: TPath;
	/** 作成する worktree のディレクトリパス（未存在であること）。 */
	readonly worktreePath: TPath;
	/** 新規作成するブランチ名。 */
	readonly newBranch: string;
	/** 分岐元 ref（ブランチ名・タグ・SHA）。 */
	readonly baseRef: string;
	/**
	 * 作った後に Claude Code と Codex のフォルダの信頼を済ませておくか（設定 `paradis.workspaceSwitch.trustClaudeFolder`。
	 * 名前は Claude だけだった頃のまま。変えると切っていた人の設定が戻るので変えない）。
	 * 設定は呼ぶ側（renderer）が読んで載せる。項目の無い依頼（古い版の呼び出し）では書かない。
	 */
	readonly trustClaudeFolder?: boolean;
}

/** 作業ツリーの未コミット差分の統計 (git diff HEAD --numstat の合算)。 */
export interface IParadisDiffStat {
	readonly insertions: number;
	readonly deletions: number;
	/**
	 * 数えられなかった（git の失敗、接続先との通信の失敗）。数字は 0 だが当てにしない。Workspaces ビューは
	 * 前の値を残し、次の機会に取り直す。
	 */
	readonly failed?: true;
	/**
	 * 失敗の種類（`failed` のときだけ）。`missing` はパスが無い、`notRepository` は git 管理外のフォルダー、`other` はそれ以外
	 * （タイムアウト・HEAD の無いリポジトリなど）。Workspaces ビューは `missing` と `notRepository` をしばらく見回りから外す。
	 * 古い接続先は種類を返さないので、無いときは `other` と同じに扱う。
	 */
	readonly failure?: ParadisDiffStatFailure;
}

/** {@link IParadisDiffStat.failure} の値。 */
export type ParadisDiffStatFailure = 'missing' | 'notRepository' | 'other';

/** 許可リストに載ったサブコマンドの、任意 git 実行の生の結果。呼び出し側が exit code で成否を判定する。 */
export interface IParadisWorktreeGitCommandResult {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

/** GitHub PR の状態。GitHub の表示色に対応する4値。 */
export type ParadisPrState = 'open' | 'draft' | 'merged' | 'closed';

/** 作業ツリーの現在ブランチに紐づく GitHub PR の要約 (gh pr view の抜粋)。 */
export interface IParadisPrStatus {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly state: ParadisPrState;
}

/**
 * `gh pr view --json number,title,url,state,isDraft,headRefName` の stdout を IParadisPrStatus へ変換する。
 * `gh pr view` (引数なし) は過去の `gh pr checkout` が残した stale な tracking ref (refs/pull/N/head)
 * 経由で無関係な PR に一致することがある (Superset で実測) ため、PR の headRefName が現在の
 * ブランチ名と一致することを検証する。fork PR ではローカルブランチに fork owner の接頭辞が
 * 付くことがある ("owner/feature" と headRefName "feature") ので後方一致も許す。
 * 解釈できない・一致しない場合は undefined を返す (チップ非表示)。
 */
export function paradisParseGhPrStatus(stdout: string, currentBranch: string): IParadisPrStatus | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(stdout);
	} catch {
		return undefined;
	}
	if (typeof raw !== 'object' || raw === null) {
		return undefined;
	}
	const pr = raw as { number?: unknown; title?: unknown; url?: unknown; state?: unknown; isDraft?: unknown; headRefName?: unknown };
	if (typeof pr.number !== 'number' || typeof pr.url !== 'string' || typeof pr.state !== 'string' || typeof pr.headRefName !== 'string') {
		return undefined;
	}
	// url は gh (GitHub API) の応答由来でクリック時に openerService へ渡すため、プロトコル
	// ハンドラ系スキーム (file:/vscode: 等) が紛れ込まないよう https/http に限定する
	if (!/^https?:\/\//.test(pr.url)) {
		return undefined;
	}
	if (currentBranch !== pr.headRefName && !currentBranch.endsWith(`/${pr.headRefName}`)) {
		return undefined;
	}
	let state: ParadisPrState;
	switch (pr.state) {
		case 'OPEN': state = pr.isDraft === true ? 'draft' : 'open'; break;
		case 'MERGED': state = 'merged'; break;
		case 'CLOSED': state = 'closed'; break;
		default: return undefined;
	}
	return { number: pr.number, title: typeof pr.title === 'string' ? pr.title : '', url: pr.url, state };
}

/** リポジトリ定義の setup/teardown スクリプトを worktree 上で実行する要求。`TPath` は {@link IParadisAddWorktreeRequest} と同じ意味。 */
export interface IParadisRunLifecycleScriptRequest<TPath extends string = ParadisHostPath> {
	/** 実行するスクリプトの種別。 */
	readonly kind: ParadisWorkspaceLifecycleKind;
	/** 親リポジトリのルートパス（PARACODE_PROJECT_ROOT_PATH に渡す）。 */
	readonly repoPath: TPath;
	/** スクリプトを実行する worktree のディレクトリパス（cwd になる）。 */
	readonly worktreePath: TPath;
	/** シェル経由で実行するスクリプト本文。 */
	readonly script: string;
	/**
	 * 最長実行時間（分）。リポジトリの .paracode.json が指定していれば渡す。未指定・範囲外は
	 * 実行側が既定値へ丸める（paradisResolveLifecycleTimeoutMinutes）。
	 */
	readonly timeoutMinutes?: number;
}

/** git worktree remove の要求。`TPath` は {@link IParadisAddWorktreeRequest} と同じ意味。 */
export interface IParadisRemoveWorktreeRequest<TPath extends string = ParadisHostPath> {
	/** 親リポジトリのルートパス。 */
	readonly repoPath: TPath;
	/** 削除対象の worktree のディレクトリパス。 */
	readonly worktreePath: TPath;
	/** true の場合 `git worktree remove --force`（未コミット変更や未追跡ファイルがあっても強制削除）。 */
	readonly force: boolean;
	/**
	 * true の場合、削除の前に `git worktree unlock` を試みる。
	 *
	 * ロック済みの worktree は `--force` を1つ付けただけでは消えない（git は `-f -f` を要求する。
	 * 1つ目は未コミット変更の上書き、2つ目がロックの上書きで意味が別）。ロックは「いま誰かが
	 * この作業ツリーを使っている」という主張なので、黙って2段目を付けるのではなく、呼び出し側が
	 * ロック理由をユーザーに見せて同意を取ったうえでこれを立てる。
	 */
	readonly unlock?: boolean;
	/**
	 * true の場合、git の登録が消えて残ったフォルダー（途中で止まった削除の残骸）を直接消す依頼。
	 * `force` と合わせて、呼び出し側が自分の一覧の残骸の行（`leftoverFolder`）だと確かめたときだけ立てる。
	 * 受け側で残骸と判定できなければ、git に回さずにエラーにする。
	 */
	readonly allowLeftoverCleanup?: boolean;
	/**
	 * 作業ツリーを消せたら一緒に消すブランチの名前（Orca W3 の G-07）。確認で見せた名前を渡し、作業ツリーの今の HEAD が
	 * この名前のときだけ `git branch -d` で消す（マージ済みのものしか消えない）。git が断ったブランチは結果の `keptBranch` で返す。
	 * 残骸の削除（allowLeftoverCleanup）と、detached HEAD・ほかの作業ツリーで開いているブランチ・`main`・`master`・
	 * origin の既定のブランチには触らない。
	 */
	readonly deleteBranch?: string;
}

/** 残したブランチを強制的に消す依頼（`forceDeleteBranches`）。 */
export interface IParadisForceDeleteBranchesRequest<TPath extends string = ParadisHostPath> {
	readonly repoPath: TPath;
	readonly branches: readonly string[];
}

/** `forceDeleteBranches` の結果。 */
export interface IParadisForceDeleteBranchesResult {
	readonly deleted: readonly string[];
	readonly failed: readonly string[];
}

/** `removeWorktree` の結果。ブランチを消すよう頼んだときだけ中身がある。 */
export interface IParadisRemoveWorktreeResult {
	/** 消したブランチ。 */
	readonly deletedBranch?: string;
	/** git がマージされていないとして消さなかったブランチと、その先頭のコミット。 */
	readonly keptBranch?: { readonly name: string; readonly sha: string };
}

/** `git worktree list --porcelain` の1エントリ（ロック判定に要るものだけ）。 */
export interface IParadisWorktreeListEntry {
	/** git が報告する作業ツリーのパス（macOS では実体解決済みで返る）。 */
	readonly path: string;
	readonly locked: boolean;
	/** ロック理由。理由なしでロックされている場合は空文字。 */
	readonly lockReason: string;
}

/** 1つの worktree のロック状態。 */
export interface IParadisWorktreeLockInfo {
	readonly locked: boolean;
	/**
	 * ロック理由の生の値。理由なし、または非ロック時は空文字。
	 * 表示に使うときは必ず {@link paradisFormatWorktreeLockReason} を通すこと
	 * （任意長・改行込みの文字列で、ダイアログのボタンを画面外へ押し出せる）。
	 */
	readonly reason: string;
}

/** ロック状態を問い合わせる要求（読み取り専用なので削除要求とは別の型にする）。 */
export interface IParadisWorktreeLockQuery<TPath extends string = ParadisHostPath> {
	readonly repoPath: TPath;
	readonly worktreePath: TPath;
}

/** ロック理由を確認ダイアログに載せる上限。これを超えたぶんは切る。 */
const PARADIS_LOCK_REASON_MAX_LENGTH = 200;

/**
 * ロック理由を1行に均して切り詰める。
 *
 * 理由はリポジトリ内の `.git/worktrees/<name>/locked` に誰でも書ける任意の文字列で、
 * clone してきたリポジトリにも付いてくる。長大な理由や大量の改行をそのままダイアログへ
 * 流すと、確認ボタンが画面の外へ出て「消せないし閉じられない」状態になりうる。
 */
export function paradisFormatWorktreeLockReason(reason: string): string {
	const flattened = reason.replace(/\s+/g, ' ').trim();
	// コードポイント単位で切る。`slice` だと絵文字の途中で割れて孤立サロゲートが残る。
	const points = Array.from(flattened);
	return points.length > PARADIS_LOCK_REASON_MAX_LENGTH
		? `${points.slice(0, PARADIS_LOCK_REASON_MAX_LENGTH).join('')}…`
		: flattened;
}

/** パスの突き合わせ方（プラットフォームで変わるので呼び出し側から渡す）。 */
export interface IParadisWorktreePathComparison {
	/** 大文字小文字を無視するか（Windows / macOS の既定のファイルシステム）。 */
	readonly ignoreCase: boolean;
	/** バックスラッシュを区切りとみなすか（Windows のみ）。 */
	readonly backslashIsSeparator: boolean;
}

/**
 * `git worktree list` の結果から、対象パスのロック状態を引く。
 *
 * パスを素の `===` で比べないのは、git が返す形と手元の形が揃わないため:
 *  - Windows では git はフォワードスラッシュで返す（`C:/Users/foo/wt`）が、`URI.fsPath` は
 *    バックスラッシュ（`C:\Users\foo\wt`）。ドライブレターの大小も揃わない
 *  - 末尾の区切りの有無も揃わない
 * ここが外れると「ロックされていない」と誤判定し、修正前とまったく同じ詰み（強制削除が
 * ロックで失敗する）に戻る。例外は出ないので、効いていないことに気づけない。
 *
 * 同じパスのエントリが複数あった場合はロックを OR で畳む。`.git/worktrees/<name>/locked` へ
 * 直接 NUL を書くと偽のエントリを注入でき、先頭一致だけを見ていると
 * 「ロックされていない」側の偽エントリでロックを隠せてしまうため。
 */
export function paradisFindWorktreeLock(
	entries: readonly IParadisWorktreeListEntry[],
	worktreePath: string,
	options: IParadisWorktreePathComparison,
): IParadisWorktreeLockInfo {
	let locked = false;
	let reason = '';
	for (const entry of entries) {
		if (!paradisSameWorktreePath(entry.path, worktreePath, options)) {
			continue;
		}
		if (entry.locked) {
			locked = true;
			reason ||= entry.lockReason;
		}
	}
	return { locked, reason };
}

/**
 * `git worktree list` のエントリのどれかと、このパスが同じか、上位か、その中か。比べ方は
 * {@link paradisFindWorktreeLock} と同じ。残骸のフォルダーを直接消す前に、生きている作業ツリーや
 * リポジトリを巻き込まないことを確かめるのに使う。
 */
export function paradisWorktreeListOverlaps(
	entries: readonly { readonly path: string }[],
	worktreePath: string,
	options: IParadisWorktreePathComparison,
): boolean {
	return entries.some(entry => paradisSameWorktreePath(entry.path, worktreePath, options)
		|| paradisPathIsInside(entry.path, worktreePath, options)
		|| paradisPathIsInside(worktreePath, entry.path, options));
}

/** `child` が `parent` の中（同じパスは含まない）にあるか。 */
function paradisPathIsInside(child: string, parent: string, options: IParadisWorktreePathComparison): boolean {
	const parentPath = paradisNormalizeWorktreePath(parent, options);
	return parentPath.length > 0 && paradisNormalizeWorktreePath(child, options).startsWith(`${parentPath}/`);
}

/** 区切りと末尾スラッシュ、必要なら大文字小文字を無視してパスを比べる。 */
function paradisSameWorktreePath(a: string, b: string, options: IParadisWorktreePathComparison): boolean {
	const left = paradisNormalizeWorktreePath(a, options);
	return left.length > 0 && left === paradisNormalizeWorktreePath(b, options);
}

/** 2 つのパスが同じ作業ツリーを指すか（区切り・末尾スラッシュ・必要なら大文字小文字を無視する）。 */
export function paradisIsSameWorktreePath(a: string, b: string, options: IParadisWorktreePathComparison): boolean {
	return paradisSameWorktreePath(a, b, options);
}

/** 比べるためにパスを揃える（区切り・末尾スラッシュ・必要なら大文字小文字）。 */
function paradisNormalizeWorktreePath(value: string, options: IParadisWorktreePathComparison): string {
	// バックスラッシュを区切りとして潰すのは Windows だけ。Linux / macOS ではバックスラッシュは
	// 正当なファイル名文字なので、無条件に潰すと別々の作業ツリーを同一視してしまう。
	const separated = options.backslashIsSeparator ? value.replace(/\\/g, '/') : value;
	const trimmed = separated.replace(/\/+$/, '');
	return options.ignoreCase ? trimmed.toLowerCase() : trimmed;
}

/**
 * `git worktree list --porcelain -z` の出力を解析する。
 *
 * `-z` を使うのは、ロック理由が任意のユーザー文字列で改行を含み得るため
 * （改行区切りの porcelain だと理由の2行目がそのまま次の属性行に見えてしまう）。
 * `-z` では各属性が NUL 終端で、エントリの区切りは空レコード（NUL の連続）になる。
 */
export function paradisParseWorktreeListPorcelain(output: string): IParadisWorktreeListEntry[] {
	const entries: IParadisWorktreeListEntry[] = [];
	let path: string | undefined;
	let locked = false;
	let lockReason = '';
	const flush = () => {
		if (path !== undefined) {
			entries.push({ path, locked, lockReason });
		}
		path = undefined;
		locked = false;
		lockReason = '';
	};
	for (const record of output.split('\0')) {
		if (record === '') {
			// 空レコード＝エントリの切れ目。末尾の余分な空レコードは flush が握り潰す。
			flush();
			continue;
		}
		if (record.startsWith('worktree ')) {
			// 区切りの空レコードが無い実装差に備えて、次の worktree 行でも確定させる。
			flush();
			path = record.slice('worktree '.length);
			continue;
		}
		if (record === 'locked') {
			locked = true;
			continue;
		}
		if (record.startsWith('locked ')) {
			locked = true;
			lockReason = record.slice('locked '.length);
		}
	}
	flush();
	return entries;
}

/** エージェントのモデル選択肢1件分。 */
export interface IParadisAgentModelOption {
	readonly id: string;
	/** 選択肢として表示する名前。無ければ id を表示する。 */
	readonly label?: string;
	/**
	 * id が別名のとき、今の CLI でそれが指す正式なモデル id（例: opus → claude-opus-5-5）。CLI から
	 * 取れた候補にだけ付く。モバイルのチャットが、動いているモデルを候補と突き合わせるのに使う。
	 */
	readonly resolvedModel?: string;
	/** 選択時にコマンドへ付与するフラグ（例: --model opus）。 */
	readonly flag: string;
	/**
	 * このモデルで選べるエフォート id の一覧。空配列 = エフォート非対応（選択UIを無効化）。
	 * 未定義 = エージェント共通の全エフォート語彙（efforts）をそのまま許可する。
	 */
	readonly efforts?: readonly string[];
	/** 「既定」選択時に表示へ添える、そのモデルの実際の既定エフォート。 */
	readonly defaultEffort?: string;
}

/** エージェントのエフォート語彙1件分（id とフラグの組み立て方）。 */
export interface IParadisAgentEffortOption {
	readonly id: string;
	readonly flag: string;
}

/** エージェントの権限モード選択肢1件分。先頭要素を既定（通常はフラグなし）とする。 */
export interface IParadisAgentPermissionOption {
	readonly id: string;
	readonly label: string;
	readonly flag: string;
	/** true なら危険な選択肢として赤系ハイライト＋警告表示にする。 */
	readonly danger?: boolean;
	/** 選択時に表示する補足説明。 */
	readonly hint?: string;
}

/**
 * エージェント CLI の起動コマンドテンプレート。
 * `{prompt}` プレースホルダがシェルエスケープ済みのプロンプトに置換される。
 * プレースホルダが無い場合は末尾にエスケープ済みプロンプトを追加する。
 * `{model}` / `{effort}` / `{permission}` プレースホルダには選択したオプションのフラグが
 * 入る（未選択なら空文字）。これらのプレースホルダが無いテンプレートでは、選択された
 * フラグ一式をプロンプトの直前（プロンプトも無ければ末尾）へ挿入する。
 */
export interface IParadisAgentCommandTemplate {
	readonly id: string;
	readonly label: string;
	readonly command: string;
	/** モデル選択肢。未定義ならモデル選択UI自体を出さない。 */
	readonly models?: readonly IParadisAgentModelOption[];
	/** エフォート語彙。未定義ならエフォート選択UI自体を出さない。 */
	readonly efforts?: readonly IParadisAgentEffortOption[];
	/** 権限モード選択肢。未定義なら権限選択UI自体を出さない。 */
	readonly permissions?: readonly IParadisAgentPermissionOption[];
	/**
	 * 「新しいスペース」の指示に添えた画像の渡し方（`mention`・`flag`・`unsupported`。paradisAgentImageMode）。
	 * 未定義なら id で決める（`claude`・`codex`・`antigravity` だけ渡す）。
	 */
	readonly images?: string;
	/**
	 * 指示の直前に付けるフラグ（例: Antigravity CLI の `-i`）。指示があるときだけ付け、選んだフラグより後ろに置く。
	 * 指示を値として取るフラグをテンプレートに直接書くと、指示が空のとき値の無いフラグが残り、選んだフラグも
	 * フラグと指示の間に入ってしまうため。
	 */
	readonly promptFlag?: string;
}

/** エージェント起動時のオプション選択（いずれも undefined = 既定 = フラグを付けない）。 */
export interface IParadisAgentLaunchOptions {
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	/**
	 * 呼び出し元が固定の一覧から組み立てた追加の引数（タスクボードの SSH の担当に、起動のときだけ許可を渡す。
	 * paradisTaskBoardLaunchApprovalFlags）。利用者や担当の入力から作らないこと。
	 *
	 * 文字列はシェルの 1 行にそのまま足す引用済みの形。配列は 1 つずつの生の引数で、起動するシェル（POSIX・fish・
	 * PowerShell、cmd.exe は中で動く PowerShell）の引用で包んで足す（パスなど、空白やシェルごとに違う文字を含む値を
	 * 渡すため。Bot の見回り）。
	 */
	readonly extraFlags?: string | readonly string[];
}

/**
 * エージェントごとのモデル/エフォート/権限の前回の選択（`Record<agentId, IParadisAgentLaunchOptions>` の JSON、
 * StorageScope.PROFILE）。「新しいスペース」のダイアログとタブの「＋」のランチャーが同じ値を読み書きする。
 */
export const PARADIS_AGENT_LAUNCH_OPTIONS_STORAGE_KEY = 'paradis.workspaceSwitch.agentLaunchOptions';

/** Claude Code のエフォート語彙（2026-07時点の公式ドキュメント準拠）。 */
const CLAUDE_EFFORT_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Codex のエフォート語彙（gpt-6.1-sol / gpt-6-astra / gpt-6-sol が選べる全部）。 */
const CODEX_EFFORT_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
/** gpt-6-luna は ultra が無い。 */
const CODEX_MAX_EFFORT_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Antigravity CLI のエフォート（agy 1.5.5 の `agy --help` の `--effort` に並ぶ値）。 */
const ANTIGRAVITY_EFFORT_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Codex のエフォートを渡すフラグ。codex-cli 0.155.1 には `--effort` が無く（渡すと起動しない）、
 * 設定の上書き `-c model_reasoning_effort=<id>` で渡す。値は TOML として読めなければ文字列のまま使われる。
 */
export function paradisCodexEffortFlag(effortId: string): string {
	return `-c model_reasoning_effort=${effortId}`;
}

/**
 * Codex の full-auto に当たるフラグ。0.155.1 で `--full-auto` は無くなった（渡すと起動しない）ので、
 * 同じ意味だった「作業ツリーへの書き込みを許す sandbox」と「確認はモデルが要ると判断したときだけ」を並べる。
 */
export const PARADIS_CODEX_FULL_AUTO_FLAGS = '--sandbox workspace-write --ask-for-approval on-request';

/**
 * Claude Code を確認ありで起動するフラグ。2.1.284 から、権限モードを指定せず設定にも書いていないと
 * auto mode（安全性の分類器が確認を代わりに判断する）で起動するため、確認を出すモードを明示する。
 * 値は `manual`。2.1.289 から `--permission-mode` の選択肢に `default` が載らなくなった（今は受け付ける）。
 * `manual` は準拠範囲の下限 2.1.205 から 2.1.291 まで受け付けられ、どの版でも `default` と同じモードで起動する
 * （2026-10-06 に `-p --output-format stream-json` の init の `permissionMode` が `default` になることを実測）。
 */
export const PARADIS_CLAUDE_DEFAULT_PERMISSION_FLAG = '--permission-mode manual';

// allow-any-unicode-next-line
const STR_PERMISSION_DEFAULT = localize('paradis.agentPermission.default', "通常（確認あり）");
// allow-any-unicode-next-line
const STR_PERMISSION_SKIP_ALL = localize('paradis.agentPermission.skipAll', "全許可");
// allow-any-unicode-next-line
const STR_PERMISSION_SKIP_ALL_HINT = localize('paradis.agentPermission.skipAllHint', "確認なしでコマンド実行・ファイル編集を行います");

/** 既定のエージェント定義。設定 paradis.workspaceSwitch.agents で上書き・追加できる。 */
export const PARADIS_DEFAULT_AGENT_COMMANDS: readonly IParadisAgentCommandTemplate[] = [
	{
		id: 'claude', label: 'Claude Code', command: 'claude {prompt}',
		models: [
			// 別名が指す先と既定のエフォートは Claude Code 2.1.354 のもの（https://code.claude.com/docs/en/model-config 、2026-12-22 確認）。CLI から一覧を取れたときも、既定のエフォートは
			// 一覧に無いので、同じ id の行の値を使う（Fable 5.2 は medium。5.1 は high だった）
			{ id: 'fable', label: 'fable (Fable 5.2)', flag: '--model fable', efforts: CLAUDE_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'opus', label: 'opus (Opus 5.6)', flag: '--model opus', efforts: CLAUDE_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'sonnet', label: 'sonnet (Sonnet 5.6)', flag: '--model sonnet', efforts: CLAUDE_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'haiku', label: 'haiku (Haiku 5.5)', flag: '--model haiku', efforts: CLAUDE_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'opusplan', label: 'opusplan', flag: '--model opusplan', efforts: CLAUDE_EFFORT_IDS, defaultEffort: 'medium' },
		],
		efforts: CLAUDE_EFFORT_IDS.map(id => ({ id, flag: `--effort ${id}` })),
		permissions: [
			{ id: 'default', label: STR_PERMISSION_DEFAULT, flag: PARADIS_CLAUDE_DEFAULT_PERMISSION_FLAG },
			{ id: 'skip-permissions', label: STR_PERMISSION_SKIP_ALL, flag: '--dangerously-skip-permissions', danger: true, hint: STR_PERMISSION_SKIP_ALL_HINT },
		],
	},
	{
		id: 'codex', label: 'Codex', command: 'codex {prompt}',
		models: [
			// codex-cli 0.159.2 の一覧（2026-09-30）のうち、今の世代（gpt-6）だけ。並びは priority の順で、先頭が既定。
			// gpt-6.1-sol は CLI に同梱の表（`codex debug models --bundled`）から、ほかのエフォートの既定はサーバーから
			// 届く一覧（model/list）から取った。CLI から一覧を取れたときは使わない。
			// gpt-6.2-sol・gpt-6.2-astra は codex-cli 0.171.0 で同梱の表（codex-rs/models-manager/models.json）に
			// 入った 2 件（2026-11-26）。どちらも既定のエフォートは low
			// gpt-6.3-astra は codex-cli 0.178.0 の同梱の表の先頭（2026-12-22）。エフォートの既定は model/list の値。一覧にある
			// persistent はここに書かず、CLI から一覧を取れたときに語彙へ足す
			{ id: 'gpt-6.3-astra', flag: '--model gpt-6.3-astra', efforts: CODEX_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'gpt-6.2-sol', flag: '--model gpt-6.2-sol', efforts: CODEX_EFFORT_IDS, defaultEffort: 'low' },
			{ id: 'gpt-6.2-astra', flag: '--model gpt-6.2-astra', efforts: CODEX_EFFORT_IDS, defaultEffort: 'low' },
			{ id: 'gpt-6.1-sol', flag: '--model gpt-6.1-sol', efforts: CODEX_EFFORT_IDS, defaultEffort: 'low' },
			{ id: 'gpt-6-astra', flag: '--model gpt-6-astra', efforts: CODEX_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'gpt-6-sol', flag: '--model gpt-6-sol', efforts: CODEX_EFFORT_IDS, defaultEffort: 'medium' },
			{ id: 'gpt-6-luna', flag: '--model gpt-6-luna', efforts: CODEX_MAX_EFFORT_IDS, defaultEffort: 'medium' },
		],
		efforts: CODEX_EFFORT_IDS.map(id => ({ id, flag: paradisCodexEffortFlag(id) })),
		permissions: [
			{ id: 'default', label: STR_PERMISSION_DEFAULT, flag: '' },
			{
				id: 'full-auto', label: 'full-auto', flag: PARADIS_CODEX_FULL_AUTO_FLAGS,
				// allow-any-unicode-next-line
				hint: localize('paradis.agentPermission.fullAutoHint', "sandbox内で自動実行し、必要なときだけ確認します")
			},
			{
				// allow-any-unicode-next-line
				id: 'bypass', label: localize('paradis.agentPermission.bypass', "全バイパス"), flag: '--dangerously-bypass-approvals-and-sandbox', danger: true,
				// allow-any-unicode-next-line
				hint: localize('paradis.agentPermission.bypassHint', "承認もsandboxもすべて無効化します")
			},
		],
	},
	{
		// OpenCode 2.x の TUI は `--prompt` で最初の指示を受ける（opencode 2.5.1 の `--help`）。Para Code のターミナルでは、
		// 起動口（resources/paradis/bin/opencode）が `--standalone` と Para Code のプラグインを足す。TUI の引数では
		// モデルもエフォートも選べないので持たない（選ぶ欄を出さない）
		id: 'opencode', label: 'OpenCode', command: 'opencode {prompt}', promptFlag: '--prompt',
	},
	{
		// Gemini CLI の後継（2026-11-12 に既定の一覧の gemini 行を置き換えた。設定に書き写しただけの gemini 行もこの行に差し替え、書き換えた gemini 行はそのまま使える）。
		// agy は Go の flag なので、`-i` は次の引数を `-` で始まっていても指示として取る。フラグを指示の前へ
		// 置けるよう `-i` はテンプレートに書かず promptFlag で指示の直前に付け、指示が空なら付けない（`agy -i` だけだと起動しない）
		id: 'antigravity', label: 'Antigravity CLI', command: 'agy {prompt}', promptFlag: '-i',
		models: [
			// agy 1.5.5 の `agy models` の一覧（2026-11-12）。末尾の -low・-medium・-high はエフォートの違う版を指す
			// id なので、エフォートは選ばせない
			{ id: 'gemini-3.8-flash-high', flag: '--model gemini-3.8-flash-high', efforts: [] },
			{ id: 'gemini-3.8-flash-medium', flag: '--model gemini-3.8-flash-medium', efforts: [] },
			{ id: 'gemini-3.8-flash-low', flag: '--model gemini-3.8-flash-low', efforts: [] },
			{ id: 'claude-sonnet-4-6', flag: '--model claude-sonnet-4-6' },
			{ id: 'claude-opus-4-6-thinking', flag: '--model claude-opus-4-6-thinking' },
			{ id: 'gpt-oss-120b-medium', flag: '--model gpt-oss-120b-medium', efforts: [] },
		],
		efforts: ANTIGRAVITY_EFFORT_IDS.map(id => ({ id, flag: `--effort ${id}` })),
		permissions: [
			{ id: 'default', label: STR_PERMISSION_DEFAULT, flag: '' },
			{
				id: 'accept-edits', label: 'accept-edits', flag: '--mode accept-edits',
				// allow-any-unicode-next-line
				hint: localize('paradis.agentPermission.antigravityAcceptEditsHint', "ファイルの編集は確認せずに行い、コマンドの実行は確認します")
			},
			{
				id: 'auto', label: 'auto', flag: '--mode auto',
				// allow-any-unicode-next-line
				hint: localize('paradis.agentPermission.antigravityAutoHint', "ファイルの編集と安全なコマンドは確認せずに行い、取り消せない操作の前だけ確認します")
			},
			{
				id: 'plan', label: 'plan', flag: '--mode plan',
				// allow-any-unicode-next-line
				hint: localize('paradis.agentPermission.antigravityPlanHint', "計画を立てるだけで、ファイルは変えません")
			},
		],
	},
];

/**
 * モバイルへ送るエージェント定義（作成シート・起動シートの材料）から除くもの。モバイルのアプリは知らない id でも
 * そのまま並べるので、出したくないものは PC から送らない。いまは除くものは無い（Antigravity CLI は状態の検知・会話の
 * 記録・送信がそろったので、2026-11-16 からモバイルでも起動できる。Q616）。
 */
export const PARADIS_MOBILE_HIDDEN_AGENTS: ReadonlySet<string> = new Set();

/**
 * モバイルから届いた起動の要求（新しいスペース・既存のスペースへの起動）で、断るエージェントなら断る理由を返す。
 * 起動シートに出していなくても、要求は id で直接届きうるため（古い版のアプリや作り替えた要求）。
 */
export function paradisMobileAgentRefusal(agentId: string | undefined): string | undefined {
	// allow-any-unicode-next-line
	return agentId !== undefined && PARADIS_MOBILE_HIDDEN_AGENTS.has(agentId) ? `${agentId} はモバイルからはまだ起動できません。PC から起動してください。` : undefined;
}

/** モバイルへ送るエージェント定義（{@link PARADIS_MOBILE_HIDDEN_AGENTS} を除く）。 */
export function paradisMobileFormAgents(templates: readonly IParadisAgentCommandTemplate[]): IParadisAgentCommandTemplate[] {
	return templates.filter(template => !PARADIS_MOBILE_HIDDEN_AGENTS.has(template.id));
}

/**
 * 選択されたモデル/エフォート/権限をテンプレート定義に照らしてフラグ文字列へ解決する。
 * 選択されたエフォートが選択中モデルの対応外（model.efforts に無い）の場合は付与しない。
 */
export function paradisResolveAgentLaunchFlags(template: IParadisAgentCommandTemplate, options: IParadisAgentLaunchOptions | undefined): { model: string; effort: string; permission: string } {
	const modelOption = options?.modelId ? template.models?.find(model => model.id === options.modelId) : undefined;
	const model = modelOption?.flag ?? '';
	let effort = '';
	if (options?.effortId) {
		const allowedEfforts = modelOption?.efforts;
		if (allowedEfforts === undefined || allowedEfforts.includes(options.effortId)) {
			effort = template.efforts?.find(candidate => candidate.id === options.effortId)?.flag ?? '';
		}
	}
	const permission = options?.permissionId ? (template.permissions?.find(candidate => candidate.id === options.permissionId)?.flag ?? '') : '';
	return { model, effort, permission };
}

/** 種類の分からないシェルへバックスラッシュを含む指示を渡そうとしたときのエラー（利用者向けの文言）。 */
// allow-any-unicode-next-line
export const PARADIS_AGENT_PROMPT_UNKNOWN_SHELL_BACKSLASH = localize('paradis.agentPrompt.unknownShellBackslash', "新しいターミナルのシェルの種類が分からないため、バックスラッシュ（\\）を含む指示を安全に渡せません。指示からバックスラッシュを除くか、Para Code が種類を判別できるシェルで起動してください。");

/**
 * 種類の分からないシェルへバックスラッシュを含む指示を渡そうとしたときのエラー。`message` は利用者向け（日本語）、
 * `agentMessage` はエージェント（MCP）へ返す英文。
 */
export class ParadisAgentPromptQuotingError extends Error {
	readonly agentMessage = 'The instruction contains a backslash, and the shell of the new terminal could not be identified, so Para Code cannot quote it safely and did not start the agent. Remove the backslashes (for example write paths with forward slashes) and try again.';

	constructor() {
		super(PARADIS_AGENT_PROMPT_UNKNOWN_SHELL_BACKSLASH);
		this.name = 'ParadisAgentPromptQuotingError';
	}
}

function paradisQuotePosixShellArg(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** fish はシングルクオートの中でもバックスラッシュ + `'` とバックスラッシュ2つをエスケープとして読むので、POSIX 式の置換では閉じ損ねる。 */
function paradisQuoteFishArg(value: string): string {
	return `'${value.replace(/[\\']/g, '\\$&')}'`;
}

/** PowerShell は U+2018〜U+201B もシングルクオートとして扱うので、ASCII の `'` と同じく二重にする。 */
function paradisQuotePowerShellArg(value: string): string {
	return `'${value.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
}

function paradisEncodeUtf16LeBase64(value: string): string {
	const bytes = new Uint8Array(value.length * 2);
	for (let index = 0; index < value.length; index++) {
		const codeUnit = value.charCodeAt(index);
		bytes[index * 2] = codeUnit & 0xff;
		bytes[index * 2 + 1] = codeUnit >>> 8;
	}
	return encodeBase64(VSBuffer.wrap(bytes));
}

/** {@link IParadisAgentLaunchOptions.extraFlags} を、そのシェルの 1 行に足せる形にする（配列は 1 つずつ引用する）。 */
function paradisExtraFlagsText(extraFlags: string | readonly string[] | undefined, quote: (value: string) => string): string | undefined {
	if (extraFlags === undefined || typeof extraFlags === 'string') {
		return extraFlags;
	}
	return extraFlags.length > 0 ? extraFlags.map(quote).join(' ') : undefined;
}

function paradisApplyPromptToTemplate(template: IParadisAgentCommandTemplate, promptExpression: string, options: IParadisAgentLaunchOptions | undefined, imageFlag: string | undefined, quote: (value: string) => string): string {
	const flags = paradisResolveAgentLaunchFlags(template, options);
	let command = template.command;
	// プレースホルダがあるフラグはその位置へ置換し、無いフラグはプロンプトの直前
	// （プロンプトも無ければ末尾）へまとめて挿入する。プレースホルダを一部だけ書いた
	// カスタムテンプレートでも、選択されたフラグが黙って消えないようにする
	const leftoverFlags: string[] = [];
	for (const [placeholder, flag] of [['{model}', flags.model], ['{effort}', flags.effort], ['{permission}', flags.permission]] as const) {
		if (command.includes(placeholder)) {
			command = command.replace(placeholder, flag);
		} else if (flag.length > 0) {
			leftoverFlags.push(flag);
		}
	}
	const extraFlags = paradisExtraFlagsText(options?.extraFlags, quote);
	if (extraFlags) {
		leftoverFlags.push(extraFlags);
	}
	// 画像のフラグ（引用済み）。指示の直前に置き、後ろの指示が画像の名前として読まれないよう `=` で 1 つの引数にしてある
	if (imageFlag) {
		leftoverFlags.push(imageFlag);
	}
	if (leftoverFlags.length > 0) {
		const combined = leftoverFlags.join(' ');
		command = command.includes('{prompt}')
			? command.replace('{prompt}', `${combined} {prompt}`)
			: `${command} ${combined}`;
	}
	// 未選択プレースホルダの空置換で残る連続スペースを、プロンプト挿入前に正規化する
	// （プロンプト本文内の空白を巻き込まないよう、必ず置換前に行う）
	command = command.replace(/ {2,}/g, ' ').trim();
	// 指示を値として取るフラグは、指示があるときだけ指示の直前に付ける
	if (template.promptFlag && promptExpression.length > 0) {
		promptExpression = `${template.promptFlag} ${promptExpression}`;
	}
	if (command.includes('{prompt}')) {
		// 置換後の文字列は関数で渡す。文字列で渡すと、プロンプトの中の `$&` や `$'` が置換の特殊記号として
		// 展開され、引用が崩れる
		return command.replace('{prompt}', () => promptExpression);
	}
	return `${command} ${promptExpression}`;
}

/** cmd.exeでは任意文字列の安全な引数化が困難なため、Base64化したPowerShellスクリプトへ委譲する。 */
function paradisBuildCommandPromptAgentCommand(template: IParadisAgentCommandTemplate, prompt: string, options: IParadisAgentLaunchOptions | undefined, imagePaths: readonly string[]): string {
	const promptBase64 = encodeBase64(VSBuffer.fromString(prompt));
	// 中で動くのは PowerShell なので、画像のフラグも PowerShell の引用にする（裸の `a,b` は配列として読まれる）
	const command = paradisApplyPromptToTemplate(template, '$paradisPrompt', options, paradisImageFlag(imagePaths, paradisQuotePowerShellArg), paradisQuotePowerShellArg);
	const script = `$paradisPrompt = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${promptBase64}')); ${command}`;
	return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${paradisEncodeUtf16LeBase64(script)}`;
}

/** Codex に画像を渡すフラグ（`--image=<パス>,<パス>`）をシェルに合わせて引用する。画像が無ければ undefined。 */
function paradisImageFlag(imagePaths: readonly string[], quote: (value: string) => string): string | undefined {
	return imagePaths.length > 0 ? quote(`--image=${imagePaths.join(',')}`) : undefined;
}

/** cmd.exe でそのまま渡す引数の引用（画像のパスは引用を崩す文字を含まないので、二重引用符で包むだけでよい）。 */
function paradisQuoteCommandPromptArg(value: string): string {
	return `"${value}"`;
}

/**
 * 実際のターミナルシェルに合わせ、テンプレートの {prompt} を安全な単一引数へ置換する。
 * プロンプトが空の場合は引数自体を付けない（`claude ''` のような空引数はTUIの初回入力を
 * 汚すため。{prompt} プレースホルダは空置換して連続スペースを正規化する）。
 *
 * `imagePaths` は作業フォルダからの相対パスで書いた、添えた画像（「新しいスペース」の指示に添えたもの）。
 * 渡し方はエージェントごとに違う（paradisAgentImageMode）。渡せないエージェントや、引用を崩しうるパスは使わない。
 */
export function paradisBuildAgentCommand(template: IParadisAgentCommandTemplate, rawPrompt: string, shellType: TerminalShellType, options?: IParadisAgentLaunchOptions, imagePaths?: readonly string[]): string {
	const imageMode = paradisAgentImageMode(template);
	const images = imageMode === 'unsupported' ? [] : (imagePaths ?? []).filter(paradisIsSafeWorktreeImagePath);
	const flagImages = imageMode === 'flag' ? images : [];
	// プロンプトは利用者だけでなくエージェント（MCP）や定期実行の定義からも来るので、全経路でここで落とす
	let stripped = paradisStripTerminalControlCharacters(rawPrompt);
	if (imageMode === 'mention' && images.length > 0) {
		// 指示の後ろに空白で区切って `@パス` を並べる（Claude Code 2.1.322 で画像が届くことを確かめた形）
		stripped = [stripped.trim(), images.map(path => `@${path}`).join(' ')].filter(part => part.length > 0).join(' ');
	}
	// `-` で始まる指示は、引用しても CLI がオプションとして読む（`claude '--dangerously-skip-permissions'` は
	// 権限の確認を飛ばす起動になる）。1語だけの指示（`logout`・`update`・Codex の `e` など）はサブコマンドとして
	// 読まれる。どちらも前に空白を1つ足し、必ず指示（位置引数）として渡す（commander も clap も、空白で始まる
	// 引数はオプションともサブコマンドの名前とも照らさない）
	const prompt = /^(?:-|[A-Za-z][\w-]*$)/.test(stripped) ? ` ${stripped}` : stripped;
	if (prompt.trim().length === 0) {
		const quoteFlag = shellType === WindowsShellType.CommandPrompt ? paradisQuoteCommandPromptArg
			: shellType === GeneralShellType.PowerShell ? paradisQuotePowerShellArg
				: shellType === PosixShellType.Fish ? paradisQuoteFishArg
					: paradisQuotePosixShellArg;
		return paradisApplyPromptToTemplate(template, '', options, paradisImageFlag(flagImages, quoteFlag), quoteFlag).replace(/ {2,}/g, ' ').trim();
	}
	if (shellType === WindowsShellType.CommandPrompt) {
		return paradisBuildCommandPromptAgentCommand(template, prompt, options, flagImages);
	}
	// シェルの種類が分からない（tmux や `exec fish` などのラッパー経由の起動）と POSIX 式で引用するが、
	// fish はシングルクオートの中のバックスラッシュをエスケープとして読むので、`\` を含む指示は
	// 閉じ損ねて後ろがコマンドとして動きうる。確かめられないものは起動しない
	if (shellType === undefined && (prompt.includes('\\') || (Array.isArray(options?.extraFlags) && options.extraFlags.some(flag => flag.includes('\\'))))) {
		throw new ParadisAgentPromptQuotingError();
	}
	const quote = shellType === GeneralShellType.PowerShell
		? paradisQuotePowerShellArg
		: shellType === PosixShellType.Fish
			? paradisQuoteFishArg
			: paradisQuotePosixShellArg;
	return paradisApplyPromptToTemplate(template, quote(prompt), options, paradisImageFlag(flagImages, quote), quote);
}

/**
 * ブランチ名として安全な形へ正規化する（git check-ref-format のサブセット）。
 * 空になった場合は undefined を返す。
 */
export function paradisSanitizeBranchName(value: string): string | undefined {
	const sanitized = value.trim()
		.replace(/\s+/g, '-')
		.replace(/[~^:?*\[\]\\\x00-\x1f\x7f]/g, '')
		.replace(/\.{2,}/g, '.')
		.replace(/@\{/g, '')
		.replace(/\/{2,}/g, '/')
		.replace(/^[-./]+|[-./]+$/g, '')
		.replace(/\.lock$/i, '');
	return sanitized.length > 0 ? sanitized : undefined;
}

/** worktree のディレクトリ名として使える形へ正規化する（ブランチ名の / も潰す）。 */
export function paradisSanitizeWorktreeDirName(value: string): string | undefined {
	const sanitized = paradisSanitizeBranchName(value)?.replace(/\//g, '-');
	return sanitized && sanitized.length > 0 ? sanitized : undefined;
}

function paradisNameComparisonKey(value: string, ignoreCase: boolean): string {
	return ignoreCase ? value.toLowerCase() : value;
}

/** 既存ブランチとファイルシステム上で衝突しないブランチ名を返す。 */
export function paradisDeduplicateBranchName(branchName: string, existingBranches: readonly string[], ignoreCase: boolean = !isLinux): string {
	const occupiedBranchNames = new Set(existingBranches.map(name => paradisNameComparisonKey(name, ignoreCase)));
	if (!occupiedBranchNames.has(paradisNameComparisonKey(branchName, ignoreCase))) {
		return branchName;
	}
	for (let suffix = 2; ; suffix++) {
		const candidate = `${branchName}-${suffix}`;
		if (!occupiedBranchNames.has(paradisNameComparisonKey(candidate, ignoreCase))) {
			return candidate;
		}
	}
}

/** 既存ブランチ由来の名前や既存worktreeの実ディレクトリ名と衝突しない名前を返す。 */
export function paradisDeduplicateWorktreeDirName(branchName: string, existingBranches: readonly string[], existingDirNames: readonly string[] = [], ignoreCase: boolean = !isLinux): string {
	const baseDirName = paradisSanitizeWorktreeDirName(branchName)!;
	const occupiedDirNames = new Set(existingBranches
		.map(paradisSanitizeWorktreeDirName)
		.filter((name): name is string => typeof name === 'string')
		.map(name => paradisNameComparisonKey(name, ignoreCase)));
	for (const existingDirName of existingDirNames) {
		const sanitized = paradisSanitizeWorktreeDirName(existingDirName);
		if (sanitized) {
			occupiedDirNames.add(paradisNameComparisonKey(sanitized, ignoreCase));
		}
	}
	if (!occupiedDirNames.has(paradisNameComparisonKey(baseDirName, ignoreCase))) {
		return baseDirName;
	}
	for (let suffix = 2; ; suffix++) {
		const candidate = `${baseDirName}-${suffix}`;
		if (!occupiedDirNames.has(paradisNameComparisonKey(candidate, ignoreCase))) {
			return candidate;
		}
	}
}

/** 一覧に出す見出しの上限。長いと行が窮屈になり、ブランチ名や差分の表示を押し出す。 */
const PARADIS_WORKTREE_TITLE_MAX_CHARS = 24;

/** git のブランチ名として通す文字。ディレクトリ名も兼ねるので ASCII に限る。 */
const PARADIS_ASCII_BRANCH_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;

/** Windows が予約しているデバイス名。大小を問わず、`con.txt` のように拡張子が付いても使えない。 */
const PARADIS_WINDOWS_RESERVED_NAME_PATTERN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * 見出しから、表示を壊す文字を落とす。
 *
 * 入力は命名モデルの応答か利用者の依頼文なので、何が来てもおかしくない。textContent へ入れるので
 * スクリプトにはならないが、双方向制御文字が残ると**行全体の文字順が反転**し、ゼロ幅文字が残ると
 * 見えない字で幅だけ食う。Markdown の強調記号はモデルが好んで付けるので、引用符と同じ扱いで剥がす。
 */
function stripUnsafeTitleCharacters(text: string): string {
	let cleaned = '';
	for (const character of text) {
		const codePoint = character.codePointAt(0)!;
		// 制御文字・ゼロ幅・双方向制御（LRM/RLM/LRE..RLO/PDF/isolate 系）を落とす。
		if (codePoint <= 0x1f || codePoint === 0x7f
			|| codePoint === 0x200b || codePoint === 0x200c || codePoint === 0x200d
			|| (codePoint >= 0x200e && codePoint <= 0x200f)
			|| (codePoint >= 0x202a && codePoint <= 0x202e)
			|| (codePoint >= 0x2066 && codePoint <= 0x2069)
			|| codePoint === 0xfeff) {
			cleaned += ' ';
			continue;
		}
		cleaned += character;
	}
	return cleaned;
}

/**
 * 自動生成された見出しを、一覧にそのまま出せる1行へ整える。使えなければ undefined。
 *
 * ブランチ名と違い、これは表示専用なので日本語をそのまま通す。ディレクトリ名にもブランチ名にも
 * 使われないため、ファイルシステムや git の制約は関係ない（paradisBuildWorktreeNames 参照）。
 */
export function paradisToWorktreeTitle(text: string | undefined): string | undefined {
	const firstLine = text?.split('\n')[0];
	if (firstLine === undefined) {
		return undefined;
	}
	// 引用符と Markdown の強調は、モデルが勝手に付けるだけで見出しの一部ではない。
	// allow-any-unicode-next-line
	const undecorated = stripUnsafeTitleCharacters(firstLine).replace(/^[\s"'`*_#\u300C\u300E]+|[\s"'`*_\u300D\u300F]+$/g, '');
	const collapsed = undecorated.replace(/\s+/g, ' ').trim();
	if (!collapsed) {
		return undefined;
	}
	// 日本語は1文字の情報量が大きいので、コードポイント単位で数える（サロゲートペアも壊さない）。
	const points = Array.from(collapsed);
	if (points.length <= PARADIS_WORKTREE_TITLE_MAX_CHARS) {
		return collapsed;
	}
	// 切ったことが分かるように省略記号を足す。CSS 側の省略とは別に、保存される値自体を短くする。
	return `${points.slice(0, PARADIS_WORKTREE_TITLE_MAX_CHARS).join('').trim()}\u2026`;
}

/**
 * 応答をブランチ名として使える形に整える。使えなければ undefined。
 *
 * 最後に ASCII を強制するのが要点。`paradisSanitizeBranchName` は git が禁じる記号しか落とさず
 * 日本語を素通しするため、これが無いと**日本語のブランチ名＝日本語の worktree ディレクトリ**が
 * できてしまう（Windows やツールチェーンで事故る）。見出し側で日本語を保持できるようになった以上、
 * ここは落として日付フォールバックに回しても情報は失われない。
 */
export function paradisToBranchName(text: string | undefined): string | undefined {
	const candidate = text?.trim().split('\n')[0].replace(/^["\'`]+|["\'`]+$/g, '').toLowerCase();
	if (!candidate) {
		return undefined;
	}
	// git が許す文字でも Windows のファイル名に使えない文字が混ざると作成そのものが失敗する。
	// 空文字ではなく `-` に置換するのは、`a<b` が `ab` と繋がって読めなくなるのを避けるため。
	const portable = paradisSanitizeBranchName(candidate.replace(/[<>|"]/g, '-'));
	// 40文字カットで末尾に - や . が残ると git が拒否するため、カット後にもう一度トリムする。
	const sliced = portable ? Array.from(portable).slice(0, 40).join('').replace(/[-./]+$/, '') : undefined;
	if (!sliced || PARADIS_WINDOWS_RESERVED_NAME_PATTERN.test(sliced)) {
		return undefined;
	}
	return PARADIS_ASCII_BRANCH_PATTERN.test(sliced) ? sliced : undefined;
}

// --- 指示に貼った Issue・PR から付ける名前（q.html Q684） ----------------------------------------

/** 命名のモデルへ渡す Issue・PR の題名の上限。題名は第三者が書いた文なので、長さを決めて渡す。 */
const PARADIS_REFERENCE_NAMING_TITLE_MAX_CHARS = 200;

/** Issue・PR の題名を 1 行に整える（制御文字・ゼロ幅・双方向制御を落とし、空白を畳む）。題名は第三者の文なので、表示の前にも通す。 */
export function paradisCleanReferenceTitle(title: string): string {
	return stripUnsafeTitleCharacters(title).replace(/\s+/g, ' ').trim();
}

/**
 * Issue・PR の題名から付けるスペース名（`#2236 題名`）。番号を除いた題名に見出しの上限（24 字）を当てる。
 *
 * {@link paradisToWorktreeTitle} は行頭の `#` を装飾として落とし、全体を 24 字で切るので、番号つきの名前には使えない。
 * この関数の結果は、打った名前と同じ扱い（そのまま表示名）で {@link paradisBuildWorktreeNames} へ渡す。
 */
export function paradisToReferenceWorktreeTitle(number: number, title: string): string {
	const cleaned = paradisCleanReferenceTitle(title);
	const points = Array.from(cleaned);
	const cut = points.length <= PARADIS_WORKTREE_TITLE_MAX_CHARS ? cleaned : `${points.slice(0, PARADIS_WORKTREE_TITLE_MAX_CHARS).join('').trim()}\u2026`;
	return cut ? `#${number} ${cut}` : `#${number}`;
}

/**
 * 命名のモデルへ渡す文。題名を先頭の行に置き、指示を続ける。**起動するエージェントへ渡す指示には使わない**
 * （題名も本文も足さない。指示には URL が残っているので、エージェントは自分で読める）。
 */
export function paradisReferenceNamingPrompt(title: string, prompt: string): string {
	const cleaned = Array.from(paradisCleanReferenceTitle(title)).slice(0, PARADIS_REFERENCE_NAMING_TITLE_MAX_CHARS).join('');
	return cleaned ? (prompt ? `${cleaned}\n${prompt}` : cleaned) : prompt;
}

/**
 * Issue・PR の番号を前に置いたブランチ名（`2236-<英語>`）。英語の部分は命名のモデルの答え（`generated`）、
 * 無ければ英数字だけの題名から作り、それも無ければ `issue-2236`・`pr-2241` にする（URL の文字から作らない）。
 * 番号を足した後で 40 字に切り、末尾の `-` `.` を落とす。重複の回避は呼び出し側が後で行う。
 */
export function paradisToReferenceBranchName(number: number, kind: 'issue' | 'pr', generated: string | undefined, title: string): string {
	const cleanedTitle = paradisCleanReferenceTitle(title);
	const fromTitle = /^[\x20-\x7e]+$/.test(cleanedTitle) ? cleanedTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') : undefined;
	const english = (paradisToBranchName(generated) ?? paradisToBranchName(fromTitle))
		?.replace(/\//g, '-')
		// モデルが番号を自分で付けてきたときに二重にしない
		.replace(new RegExp(`^(?:issue-|pr-)?${number}-`), '');
	const numbered = english ? paradisToBranchName(Array.from(`${number}-${english}`).slice(0, 40).join('')) : undefined;
	return numbered ?? `${kind}-${number}`;
}

/**
 * 元のブランチ（PR の元のブランチ・Issue に紐づいたブランチ）を開かず、新しいブランチを切るときの名前。
 * 元のブランチ自身とも、既にあるブランチ（ローカル・origin）とも重ならないよう、`<元のブランチ名>-2` から番号を進める。
 */
export function paradisNextBranchNameAfter(sourceBranch: string, existingBranches: readonly string[], ignoreCase: boolean = !isLinux): string {
	const occupied = new Set(existingBranches.map(name => paradisNameComparisonKey(name, ignoreCase)));
	for (let suffix = 2; ; suffix++) {
		const candidate = `${sourceBranch}-${suffix}`;
		if (!occupied.has(paradisNameComparisonKey(candidate, ignoreCase))) {
			return candidate;
		}
	}
}

/**
 * 命名モデルの応答から「見出し」と「ブランチ名」を取り出す。
 *
 * モデルは書式を守らない。太字(`**Title:**`)・箇条書き(`- Title:`)・番号(`1. Title:`)・
 * 日本語ラベルは実際に出てくるので、行頭の装飾を許して拾う。
 *
 * ラベルが1つも無い場合に「1行目＝ブランチ名」と決め打つのは危険で、指示が見出しを先に出させる以上、
 * 1行目は見出しであることが多い。ASCII のブランチ名として通る行を探し、無ければブランチ名は諦める
 * （日付フォールバックが必ず作れる）。ここを緩めると日本語がディレクトリ名になる。
 */
export function paradisParseWorktreeNaming(raw: string | undefined): { readonly title?: string; readonly branch?: string } {
	const text = raw?.trim();
	if (!text) {
		return { title: undefined, branch: undefined };
	}
	const lines = text.split('\n');
	let title: string | undefined;
	let branch: string | undefined;
	for (const line of lines) {
		// allow-any-unicode-next-line
		const matched = /^[\s>*\-#\d.)\]]*\**\s*(title|branch|\u30bf\u30a4\u30c8\u30eb|\u30d6\u30e9\u30f3\u30c1)\s*\**\s*[:\uff1a]\s*(.+?)\s*\**$/i.exec(line);
		if (!matched) {
			continue;
		}
		const value = matched[2].trim();
		// allow-any-unicode-next-line
		if (/^(title|\u30bf\u30a4\u30c8\u30eb)$/i.test(matched[1])) {
			title ??= value;
		} else {
			branch ??= value;
		}
	}
	if (title !== undefined || branch !== undefined) {
		return { title, branch };
	}
	// ラベル皆無: ブランチ名として通る行だけを候補にする。見出しは決められないので付けない。
	const branchLine = lines
		.map(line => line.trim().replace(/^["\'`]+|["\'`]+$/g, ''))
		.find(line => line.length > 0 && PARADIS_ASCII_BRANCH_PATTERN.test(line.toLowerCase()));
	return { title: undefined, branch: branchLine };
}

/**
 * worktree 作成時の表示名とディレクトリ名を決める。スペース名は表示専用。
 *
 * 手入力のスペース名が最優先。無ければ自動生成の見出しを使い、それも無ければディレクトリ名
 * （＝英字のブランチ名）へ落ちる。以前は常にこの最後の段だったため、名前を入れずに作ると
 * 一覧が英語のブランチ名で埋まっていた。
 */
export function paradisBuildWorktreeNames(spaceName: string, branchName: string, existingBranches: readonly string[] = [], existingDirNames: readonly string[] = [], suggestedTitle?: string): { displayName: string; dirName: string } {
	const dirName = paradisDeduplicateWorktreeDirName(branchName, existingBranches, existingDirNames);
	const displayName = spaceName.trim() || paradisToWorktreeTitle(suggestedTitle) || dirName;
	return { displayName, dirName };
}

/**
 * エージェント用ターミナルが作られない作成では、空の通常ターミナルを表示する。
 * （旧仕様ではプロンプト未入力でもtrueだったが、エージェント選択時はプロンプト無しでも
 * エージェントCLIを対話モードで起動するよう変更した。モバイルの起動シートと挙動を揃えるため）
 */
export function paradisShouldCreateDefaultTerminal(agentId: string, _prompt: string): boolean {
	return agentId === 'none';
}

// --- バックグラウンド作成の進行状況ストア -------------------------------------------------------

/** バックグラウンド作成中のジョブ1件分のスナップショット（Workspaces ビューの「作成中」行の材料）。 */
export interface IParadisWorktreeCreateJobSnapshot {
	readonly id: number;
	readonly repositoryId: string;
	/** 表示名。ブランチ名のLLM生成中でまだ確定していない間は undefined。 */
	readonly name?: string;
	/** 現在の工程の短い表示ラベル（例: setup スクリプトを実行中…）。 */
	readonly stageLabel: string;
	/**
	 * `git worktree add` が済んで実体ができた後の状態キー（それ以前は undefined）。
	 * これが付いたジョブは Workspaces ビューで専用の「作成中」行を出さず、実物の worktree 行の
	 * 2段目に工程ラベルを重ねる（同じ名前の行が2つ並ばないようにするため）。
	 */
	readonly stateKey?: string;
	/** 作ったスペースを入れるスペースのセクションの id（「作成中」の行を最初からそのセクションの中に出す）。 */
	readonly sectionId?: string;
}

export const IParadisWorktreeCreateProgressStore = createDecorator<IParadisWorktreeCreateProgressStore>('paradisWorktreeCreateProgressStore');

/**
 * バックグラウンド作成ジョブの進行状況ストア。
 * 書き込みは electron-browser のキューサービス (paradisWorktreeCreateQueue.ts) が行い、
 * Workspaces ビュー (browser 層) はここから読むだけ。Web ビルドでは常に空
 * （IParadisAgentStatusStore と同じ構成）。
 */
export interface IParadisWorktreeCreateProgressStore {
	readonly _serviceBrand: undefined;
	readonly onDidChangeJobs: Event<void>;
	readonly jobs: readonly IParadisWorktreeCreateJobSnapshot[];
	/** キューサービス専用の書き込み口。 */
	setJobs(jobs: readonly IParadisWorktreeCreateJobSnapshot[]): void;
}
