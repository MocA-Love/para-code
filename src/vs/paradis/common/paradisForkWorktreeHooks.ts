/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// fork から来たプルリクエストのワークツリーで、Para Code が動かす git に hook を使わせないための判定と指定。
//
// 同じ中身のファイルが 2 つある（拡張は src/vs を読めないため）。直すときは両方を同じにする。
// - src/vs/paradis/common/paradisForkWorktreeHooks.ts（スペースの git・タスクボード）
// - extensions/git/src/paradisForkWorktreeHooks.ts（Git 拡張）
// Keep this module free of imports: the Git extension and the task board server (app/taskboard) use it as it is.
//
// 印は 2 つを併用する。どちらも git の管理フォルダーにあり、ブランチの中身には含まれない。
// - ブランチの印: git の設定 `branch.<名前>.paradisForkPullRequest`（値は PR の番号）
// - ワークツリーの印: `.git/worktrees/<名前>/paradis-fork-pull-request`。中でブランチを切り替えても残り、
//   `git worktree remove` がワークツリーと一緒に片付ける

/** ワークツリーの印のファイル名。 */
export const PARADIS_FORK_WORKTREE_MARKER_FILE = 'paradis-fork-pull-request';

/** ブランチの印の、git の設定の名前（`branch.<ブランチ>.<これ>`）。 */
export const PARADIS_FORK_PULL_REQUEST_BRANCH_KEY = 'paradisForkPullRequest';

/** git の hook のイベント（githooks(5) の全部。fsmonitor-watchman は `core.fsmonitor` で切る）。 */
const HOOK_EVENTS: readonly string[] = [
	'applypatch-msg', 'commit-msg', 'p4-changelist', 'p4-post-changelist', 'p4-pre-submit', 'p4-prepare-changelist',
	'post-applypatch', 'post-checkout', 'post-commit', 'post-index-change', 'post-merge', 'post-receive', 'post-rewrite', 'post-update',
	'pre-applypatch', 'pre-auto-gc', 'pre-commit', 'pre-merge-commit', 'pre-push', 'pre-rebase', 'pre-receive', 'prepare-commit-msg',
	'proc-receive', 'push-to-checkout', 'reference-transaction', 'sendemail-validate', 'update',
];

/** 設定にある hook の名前（`hook.<名前>.command` など）を読む git の引数。1 つも無ければ終了コード 1。 */
export const PARADIS_CONFIGURED_HOOKS_ARGS: readonly string[] = ['config', '-z', '--name-only', '--get-regexp', '^hook\\..*\\.(command|event)$'];

/** {@link PARADIS_CONFIGURED_HOOKS_ARGS} の出力から、hook の名前を取り出す。 */
export function paradisParseConfiguredHooks(stdout: string): string[] {
	const names = stdout.split('\0').map(key => /^hook\.(?<name>[^]+)\.(?:command|event)$/i.exec(key)?.groups?.name);
	return [...new Set(names.filter((name): name is string => name !== undefined))];
}

/**
 * git に hook を使わせない指定。サブコマンドの前に置く。
 *
 * - `core.hooksPath`: hook のフォルダーのもの
 * - `hook.<イベント>.enabled`: 設定で書くもの（git 2.55 以降）。古い git は知らない設定として読み飛ばす
 * - `hook.<名前>.enabled`: 同じく設定で書くもの。git 2.54 はイベントごとに切れないので、`configuredHooks` で名前を渡す
 * - `core.fsmonitor`: プログラムを指せる
 */
export function paradisGitWithoutHooksArgs(configuredHooks: readonly string[] = []): string[] {
	// `-c` は `<名前>=<値>` の形なので、その形にできる名前だけを渡す
	const names = [...HOOK_EVENTS, ...configuredHooks.filter(name => !HOOK_EVENTS.includes(name) && !/[=\r\n]/.test(name))];
	return ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...names.flatMap(name => ['-c', `hook.${name}.enabled=false`])];
}

/** 読むだけで hook も `core.fsmonitor` のプログラムも動かさないサブコマンド（インデックスを読むものは入らない）。 */
const HOOK_FREE_SUBCOMMANDS: ReadonlySet<string> = new Set(['config', 'for-each-ref', 'merge-base', 'rev-list', 'rev-parse', 'symbolic-ref']);

/** git の引数のサブコマンドの位置（前に置かれた `-c`・`-C` などを飛ばす）。無ければ -1。 */
function subcommandIndex(args: readonly unknown[]): number {
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '-c' || arg === '-C') {
			index++;
		} else if (typeof arg !== 'string' || !arg.startsWith('-')) {
			return index;
		}
	}
	return -1;
}

/** その git が hook を動かしうるか（文字列でない引数はパス）。 */
export function paradisGitMayRunHooks(args: readonly unknown[]): boolean {
	const subcommand = args[subcommandIndex(args)];
	return typeof subcommand !== 'string' || !HOOK_FREE_SUBCOMMANDS.has(subcommand);
}

/** パスの扱い。`toHostPath` は、git が書いたパス（`root` からの相対か絶対）を、このプロセスから開けるパスにする。 */
export interface IParadisForkWorktreePaths {
	join(...parts: string[]): string;
	dirname(path: string): string;
	isAbsolute(path: string): boolean;
	toHostPath(root: string, gitPath: string): string;
}

/**
 * 呼び出し側への頼み。
 * - `read`: ファイルの中身。無い・フォルダーなら undefined
 * - `realpath`: symlink を解いたパス。解けなければ undefined
 * - `head`: 管理フォルダー `path` で `git symbolic-ref --quiet HEAD` を動かした出力。ブランチにいなければ空、分からなければ
 *   undefined。HEAD がファイルに無い形式（reftable）で、印の付いたブランチがあるときだけ頼む
 */
export interface IParadisForkWorktreeRead {
	readonly kind: 'read' | 'realpath' | 'head';
	readonly path: string;
}

export interface IParadisForkWorktreeResult {
	/** fork から来た PR のコードがある場所で動く git か。 */
	readonly foreign: boolean;
	/** ブランチの印だけで分かったとき、ワークツリーの印を書く場所と値。 */
	readonly missingMarker?: { readonly gitDir: string; readonly pullRequest: string };
}

const OWN: IParadisForkWorktreeResult = { foreign: false };
const FOREIGN: IParadisForkWorktreeResult = { foreign: true };

/** 設定ファイルの中身から、ブランチの印（ブランチ → 値）を読む。 */
export function paradisParseForkBranchMarks(config: string): Map<string, string> {
	const marks = new Map<string, string>();
	if (!/paradisforkpullrequest/i.test(config)) {
		return marks;
	}
	let branch: string | undefined;
	for (const line of config.split(/\r?\n/)) {
		const header = /^\s*\[(?:\s*branch\s+"(?<branch>(?:[^"\\]|\\.)*)"\s*\]|[^\]]*\])/i.exec(line);
		if (header) {
			branch = header.groups?.branch?.replace(/\\(?<char>.)/g, '$<char>');
		}
		const value = /^\s*paradisforkpullrequest\s*=\s*(?<value>[^\s;#]+)/i.exec(header ? line.slice(header[0].length) : line)?.groups?.value;
		if (branch !== undefined && value !== undefined) {
			marks.set(branch, value);
		}
	}
	return marks;
}

interface IGitFolder {
	/** 作業ツリーごとの管理フォルダー（`.git` か `.git/worktrees/<名前>`）。 */
	readonly gitDir: string;
	/** `git worktree add` で作った作業ツリーか。 */
	readonly linked: boolean;
	/** リポジトリの設定の中身。 */
	readonly config: string | undefined;
}

function* readGitFolder(gitDir: string, paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, IGitFolder, string | undefined> {
	const commonDir = (yield { kind: 'read', path: paths.join(gitDir, 'commondir') })?.trim();
	return {
		gitDir,
		linked: commonDir !== undefined,
		config: yield { kind: 'read', path: paths.join(commonDir === undefined ? gitDir : paths.toHostPath(gitDir, commonDir), 'config') },
	};
}

/** `start` を含む作業ツリーの管理フォルダー。git を動かさずに読む。 */
function* findGitFolder(start: string, paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, IGitFolder | undefined, string | undefined> {
	if (!paths.isAbsolute(start)) {
		return undefined;
	}
	// git も symlink を解いた場所から上へ探す
	for (let root = (yield { kind: 'realpath', path: start }) ?? start; ; root = paths.dirname(root)) {
		const dotGit = paths.join(root, '.git');
		let gitDir: string | undefined;
		if ((yield { kind: 'read', path: paths.join(dotGit, 'HEAD') }) !== undefined) {
			gitDir = dotGit;
		} else {
			const pointer = /^gitdir:\s*(?<dir>.+?)\s*$/m.exec((yield { kind: 'read', path: dotGit }) ?? '')?.groups?.dir;
			gitDir = pointer !== undefined ? paths.toHostPath(root, pointer) : undefined;
		}
		if (gitDir !== undefined) {
			return yield* readGitFolder(gitDir, paths);
		}
		if (paths.dirname(root) === root) {
			return undefined;
		}
	}
}

/** 作業ツリーのブランチ。rebase・bisect の途中なら、始めたときのブランチ。いなければ空、分からなければ undefined。 */
function* readBranch(gitDir: string, paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, string | undefined, string | undefined> {
	let head = (yield { kind: 'read', path: paths.join(gitDir, 'HEAD') })?.trim();
	if (head === 'ref: refs/heads/.invalid') {
		// reftable のリポジトリの HEAD のファイルは、いつもこの中身
		const ref = yield { kind: 'head', path: gitDir };
		head = ref === undefined ? undefined : `ref: ${ref.trim()}`;
	}
	if (head === undefined) {
		return undefined;
	}
	const branch = /^ref: refs\/heads\/(?<branch>.+)$/.exec(head)?.groups?.branch;
	if (branch !== undefined) {
		return branch;
	}
	for (const file of [['rebase-merge', 'head-name'], ['rebase-apply', 'head-name'], ['BISECT_START']]) {
		const started = (yield { kind: 'read', path: paths.join(gitDir, ...file) })?.trim().replace(/^refs\/heads\//, '');
		if (started) {
			return started;
		}
	}
	return '';
}

/** サブモジュールは、それ自体の印を先に見て、無ければそれを含む作業ツリーの印を見る。 */
function* inspectWorktree(folder: IGitFolder | undefined, paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, IParadisForkWorktreeResult, string | undefined> {
	while (folder !== undefined) {
		const result = yield* inspectGitFolder(folder, paths);
		if (result.foreign) {
			return result;
		}
		const outer = /^(?<outer>.*[\\/](?:\.git|(?:worktrees|modules)[\\/].+))[\\/]modules[\\/]/.exec(folder.gitDir)?.groups?.outer;
		folder = outer === undefined ? undefined : yield* readGitFolder(outer, paths);
	}
	return OWN;
}

function* inspectGitFolder(folder: IGitFolder, paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, IParadisForkWorktreeResult, string | undefined> {
	if ((yield { kind: 'read', path: paths.join(folder.gitDir, PARADIS_FORK_WORKTREE_MARKER_FILE) }) !== undefined) {
		return FOREIGN;
	}
	const marks = paradisParseForkBranchMarks(folder.config ?? '');
	if (marks.size === 0) {
		return OWN;
	}
	const branch = yield* readBranch(folder.gitDir, paths);
	if (branch === undefined) {
		// 印の付いたブランチがあるのに今のブランチが分からないので、hook を使わせない側に倒す
		return FOREIGN;
	}
	const pullRequest = marks.get(branch);
	if (pullRequest === undefined) {
		return OWN;
	}
	// 本体の作業ツリーには印を書かない（ブランチを戻しても残り、自分のブランチの hook まで止まる）
	return folder.linked ? { foreign: true, missingMarker: { gitDir: folder.gitDir, pullRequest } } : FOREIGN;
}

/**
 * `cwd` で動く git が、fork から来た PR のコードに触れるか。次のどれかなら true。
 * - `cwd` が、その PR のワークツリーの中
 * - その PR のブランチを書き出す（`worktree add`・`switch`・`checkout`）
 * - その PR のワークツリーを消す・動かす（git が中で status を動かす）
 *
 * ファイルを読む所だけを呼び出し側に任せる（Git 拡張は git を同期で起こすので、待てない）。
 */
export function* paradisInspectForkWorktree(cwd: string, args: readonly unknown[], paths: IParadisForkWorktreePaths): Generator<IParadisForkWorktreeRead, IParadisForkWorktreeResult, string | undefined> {
	const folder = yield* findGitFolder(cwd, paths);
	const result = yield* inspectWorktree(folder, paths);
	if (result.foreign || folder === undefined) {
		return result;
	}
	const [subcommand, ...rest] = args.slice(Math.max(0, subcommandIndex(args)));
	const values = rest.filter((arg): arg is string => typeof arg === 'string' && !arg.startsWith('-'));
	if (subcommand === 'switch' || subcommand === 'checkout' || (subcommand === 'worktree' && rest[0] === 'add')) {
		const marks = paradisParseForkBranchMarks(folder.config ?? '');
		return values.some(value => marks.has(value.replace(/^(?:refs\/)?heads\//, ''))) ? FOREIGN : OWN;
	}
	if (subcommand === 'worktree' && (rest[0] === 'remove' || rest[0] === 'move')) {
		for (const path of values.filter(value => paths.isAbsolute(value))) {
			if ((yield* inspectWorktree(yield* findGitFolder(path, paths), paths)).foreign) {
				return FOREIGN;
			}
		}
	}
	return OWN;
}
