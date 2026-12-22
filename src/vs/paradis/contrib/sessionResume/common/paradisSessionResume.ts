/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { compare } from '../../../../base/common/strings.js';
import { PARADIS_OPENCODE_COMMAND, paradisIsOpenCodeResumeCli } from '../../../../platform/terminal/common/paradisOpenCodeCompatibleCli.js';
import { ParadisHostPath } from '../../../common/paradisHostPath.js';
import { PARADIS_AGENT_DESCRIPTORS, paradisAgentDescriptor, type ParadisAgentKind } from '../../agentChat/common/paradisAgentDescriptor.js';
import { paradisClaudeModelDisplayName } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { IParadisAgentLaunchResume, paradisAgentLaunchBypassedPermissions, paradisAgentLaunchEnvPrefix, paradisAgentLaunchFlagArguments, paradisLaunchProfileWithoutPermissionWidening } from './paradisAgentLaunchProfile.js';
import { PARADIS_CLAUDE_DEFAULT_PERMISSION_FLAG, PARADIS_CODEX_FULL_AUTO_FLAGS } from '../../workspaceSwitch/common/paradisWorktreeCreate.js';

export const PARADIS_SESSION_RESUME_CHANNEL = 'paradisSessionResume';

/** 1 回の一覧に載せる会話の上限（1 台のマシンの分も、マシンをまとめた後も）。 */
export const PARADIS_RESUME_MAX_SESSIONS = 600;
/** 1 つのスペースから載せる Claude Code の会話の上限。 */
export const PARADIS_RESUME_MAX_CLAUDE_SESSIONS_PER_SPACE = 200;

/**
 * 一覧の並び（新しい順）。同じ時刻の会話はエージェントと ID の順にする。集まる順は読み終えた順なので、決めておかないと
 * 取り直すたびに並びが入れ替わる。同じ会話（複数のホームで見つかったもの）は 0 を返し、集めた順のままにする。
 */
export function paradisCompareResumeSessions(a: Pick<IParadisResumeSession, 'updatedAt' | 'agent' | 'id'>, b: Pick<IParadisResumeSession, 'updatedAt' | 'agent' | 'id'>): number {
	return b.updatedAt - a.updatedAt || compare(a.agent, b.agent) || compare(a.id, b.id);
}

export type ParadisResumeAgent = ParadisAgentKind;
/** What resumes an OpenCode session: `opencode`, or the absolute path of a remembered bridge-capable OpenCode-compatible CLI. */
export type ParadisResumeCli = string;

export function paradisResumeAgentLabel(agent: ParadisResumeAgent): string {
	return (paradisAgentDescriptor(agent) ?? PARADIS_AGENT_DESCRIPTORS.opencode).displayName;
}

/**
 * 権限の確認を省いて再開できるエージェントか（Claude Code と Codex だけ）。OpenCode の CLI にはその指定が無く、
 * Antigravity CLI は新しいスペースでも選ばせていない（権限は既定・accept-edits・auto・plan の 4 つ）ので出さない。
 */
export function paradisResumeCanBypassPermissions(agent: ParadisResumeAgent): agent is 'claude' | 'codex' {
	return agent === 'claude' || agent === 'codex';
}

/** CLI の分岐（会話ごと複製して始める）があるエージェントか。Antigravity CLI の `agy --help` には分岐の指定が無い。 */
export function paradisResumeCanFork(agent: ParadisResumeAgent): boolean {
	return agent !== 'antigravity';
}

/** Antigravity CLI のモデルの id の末尾に付くエフォート（`gemini-3.8-flash-high` の `high`）。 */
const ANTIGRAVITY_MODEL_EFFORT_PATTERN = /^(?<name>.+?)-(?<effort>low|medium|high|xhigh|max)$/;

/**
 * Antigravity CLI のモデルの id を、名前とエフォートに分ける。agy はエフォートの違う版を別の id で持つ
 * （`gemini-3.8-flash-high`）ので、一覧の 3 段目に「名前 · effort」と出せるよう末尾を外す。末尾が
 * エフォートでない id（`claude-opus-4-6-thinking`）はそのまま。
 */
export function paradisAntigravityModelParts(modelId: string): { readonly model: string; readonly effort?: string } {
	const match = ANTIGRAVITY_MODEL_EFFORT_PATTERN.exec(modelId)?.groups;
	return match !== undefined ? { model: match.name, effort: match.effort } : { model: modelId };
}

/**
 * transcript を探す対象の空間。
 *
 * 既定の `TPath` は {@link ParadisHostPath}。**送る側（renderer）は何も書き足さなくてよく**、
 * `cwd` を `paradisResolveHostPath` 経由で作らない限り型エラーになる。
 * 電文を受け取る側（node）だけが `IParadisResumeSpace<string>` と明示して素の文字列を扱う。
 */
export interface IParadisResumeSpace<TPath extends string = ParadisHostPath> {
	readonly stateKey: string;
	readonly name: string;
	readonly cwd: TPath;
	readonly current: boolean;
}

export interface IParadisResumeListRequest<TPath extends string = ParadisHostPath> {
	readonly spaces: readonly IParadisResumeSpace<TPath>[];
	readonly includeArchived?: boolean;
	/**
	 * そのマシンで確かめて覚えた OpenCode 互換 CLI の DB（覚えているのは手元の Para Code なので、接続先へはここで渡す）。
	 * 受けた側は、自分のマシンでホームの下か・実体はどこかを確かめ直してから読む。
	 */
	readonly openCodeDatabases?: readonly IParadisResumeOpenCodeDatabase[];
	/**
	 * 新しく開くターミナルが使う Codex のホーム（Codex のアカウント切替で選んでいるもの）。同じ会話が複数の
	 * ホームにあるとき（切替で会話ログをリンクし合ったとき）は、このホームのものを残して、選んでいるアカウントで
	 * 再開させる。省くと既定のホームを選んでいるものとみなす。そのマシンの Codex のホームでなければ使わない。
	 */
	readonly preferredCodexHome?: string;
}

/** {@link IParadisResumeListRequest.openCodeDatabases} の 1 件。`cli` は再開に使う実行ファイルの絶対パス。 */
export interface IParadisResumeOpenCodeDatabase {
	readonly path: string;
	readonly cli: string;
	readonly label?: string;
}

/**
 * 一覧行のプレビュー用に、transcript の末尾から採取した最新の会話メッセージ。
 * 読み取りに失敗した場合などは付かないため、受ける側は {@link IParadisResumeSession.preview} へフォールバックする。
 */
export interface IParadisResumeLatestMessage {
	readonly role: 'user' | 'assistant';
	readonly text: string;
}

export interface IParadisResumeSession {
	/** shared process 内の検証済み transcript を指す、不透明な一時キー。 */
	readonly catalogId: string;
	readonly id: string;
	readonly agent: ParadisResumeAgent;
	readonly cli?: ParadisResumeCli;
	/** The display name an OpenCode-compatible CLI declared (shown next to “OpenCode”). */
	readonly cliLabel?: string;
	readonly title: string;
	readonly preview: string;
	readonly latestMessage?: IParadisResumeLatestMessage;
	readonly cwd: string;
	readonly spaceStateKey: string;
	readonly spaceName: string;
	readonly currentSpace: boolean;
	readonly createdAt?: number;
	readonly updatedAt: number;
	readonly archived: boolean;
	readonly gitBranch?: string;
	/** ユーザーの依頼が1つも無い会話（起動しただけで閉じたもの）。「空を隠す」で隠す。 */
	readonly empty?: boolean;
	/** Claude Code の Code Mode で始めた会話（{@link PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS} を付けて再開する）。 */
	readonly codeMode?: true;
	/**
	 * Codex の会話が見つかったホーム（既定のホームを含む）。再開するターミナルへ `CODEX_HOME` として
	 * 渡す（選んでいるアカウントのホームには無いことがあるため）。
	 */
	readonly codexHome?: string;
	/**
	 * Codex の会話が、新しく開くターミナルが使うホーム（選んでいるアカウントのもの）に無い。そのまま再開すると、
	 * 会話のある別のアカウント（{@link codexHome}）で動く。選んでいるアカウントで続けるには、先に
	 * `linkCodexSession` で会話をそのホームへリンクする。
	 */
	readonly otherCodexAccount?: boolean;
	/**
	 * その会話で最後に使ったモデルの id（Claude: 記録の最後の assistant 行の `message.model`、Codex: state DB の
	 * `model`（DB を読めないときは rollout の先頭の `turn_context`）、OpenCode: `session.model` の `id`、Antigravity CLI:
	 * 記録の最後の応答の `model` からエフォートの末尾を外したもの）。取れなければ付かない。
	 */
	readonly model?: string;
	/**
	 * その会話の reasoning effort（Codex・OpenCode と、Antigravity CLI のモデルの id の末尾。Claude の記録には残らない）。
	 */
	readonly effort?: string;
}

/**
 * 一覧の行と詳細の欄に出すモデルの文字（`Fable 5.1 · high`）。Claude のモデル名だけ表示名に直し、ほかは id のまま。
 * モデルが取れていなければ undefined。
 */
export function paradisResumeModelLabel(session: Pick<IParadisResumeSession, 'model' | 'effort'>): string | undefined {
	if (session.model === undefined) {
		return undefined;
	}
	const name = paradisClaudeModelDisplayName(session.model) ?? session.model;
	return session.effort !== undefined ? `${name} · ${session.effort}` : name;
}

/** 「…」メニューのコピー・開く操作に使う詳細。 */
export interface IParadisResumeSessionDetails {
	/** 会話ログの絶対パス（その会話があるマシンの上のもの）。 */
	readonly transcriptPath: string;
	/** 最初の依頼の全文（読めなければ undefined）。 */
	readonly firstPrompt?: string;
}

export interface IParadisResumeMessage {
	readonly role: 'user' | 'assistant';
	readonly text: string;
	readonly timestamp?: number;
	readonly rawSearchMatch?: boolean;
}

export interface IParadisResumePreview {
	readonly messages: readonly IParadisResumeMessage[];
	readonly truncated: boolean;
}

export interface IParadisResumeSearchResult {
	readonly catalogId: string;
	readonly matchCount: number;
	readonly snippet: string;
	readonly source: 'metadata' | 'conversation';
}

export interface IParadisSessionResumeService {
	list(request: IParadisResumeListRequest): Promise<readonly IParadisResumeSession[]>;
	preview(catalogId: string, query?: string): Promise<IParadisResumePreview>;
	details(catalogId: string): Promise<IParadisResumeSessionDetails>;
	/** `caller` は呼び出し元の印（同じウィンドウの別の呼び出し元の検索を打ち切らないため）。 */
	search(query: string, catalogIds: readonly string[], caller?: string): Promise<readonly IParadisResumeSearchResult[]>;
}

/**
 * Code Mode（`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`）で始めた Claude Code の会話を再開するときに、`--settings` で足す設定。
 *
 * Claude Code 2.1.331 は、記録に Code Mode の印がある会話を、次のどれかに当たると「can't be resumed」で断る
 * （HOME を分けた環境で `claude -p --resume` を回して確かめた）:
 * - Code Mode がオンでない（`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE`）
 * - OpenTelemetry のトレースがオン（`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA`・`ENABLE_ENHANCED_TELEMETRY_BETA`・
 *   `ENABLE_BETA_TRACING_DETAILED`。利用者の `settings.json` の `env` で付いていることが多い）
 *
 * `ENABLE_ENHANCED_TELEMETRY_BETA` は 1 つ目が決まっていれば読まれないので書かない。`ENABLE_BETA_TRACING_DETAILED` は
 * 別に読まれるので "0" にする。`--settings` は利用者・プロジェクトの設定より優先され、シェルで export した値にも勝つ。
 * 切るのはこの再開の 1 回だけで、利用者の設定ファイルは書き換えない。
 *
 * 空白・`'`・`\` を含めない（シェルごとの引用を 1 つの形で済ませるため）。Claude Code は厳密な JSON だけを受ける。
 */
export const PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS = '{"env":{"CLAUDE_CODE_ENHANCED_TELEMETRY_BETA":"0","ENABLE_BETA_TRACING_DETAILED":"0","CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"1"}}';

/** {@link PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS} を書いたファイルの名前（会話のあるマシンの `~/.para-code/` に置く）。 */
export const PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS_FILE = 'claude-code-mode-resume.settings.json';

/** 会話のあるマシンが答える、Claude Code の会話の再開のしかた。 */
export interface IParadisClaudeResumeProfile {
	/** Code Mode で始めた会話（記録の最後の `repl-mode` の行が `replMode: true`）。 */
	readonly codeMode: boolean;
	/** 頼まれたときだけ書く、{@link PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS} の入ったファイルの絶対パス（そのマシンの上のもの）。 */
	readonly settingsFile?: string;
}

/** Code Mode の設定を渡す先のシェル。 */
export interface IParadisClaudeCodeModeShell {
	/** ターミナルのシェルの種類（`TerminalShellType`）。分からなければ undefined。 */
	readonly shellType: string | undefined;
	/** シェルが Windows で動いている。 */
	readonly windows: boolean;
	/** {@link IParadisClaudeResumeProfile.settingsFile}。 */
	readonly settingsFile?: string;
}

/** {@link paradisClaudeCodeModeSettingsArgument} が JSON ではなくファイルのパスで渡すシェル（PowerShell と cmd）。 */
export function paradisClaudeCodeModeNeedsSettingsFile(shellType: string | undefined): boolean {
	return shellType === 'pwsh' || shellType === 'cmd';
}

/**
 * `--settings` の値を、シェルが展開も解釈もしない 1 つの引数にする。できなければ undefined（付けない）。
 *
 * - POSIX 系（bash / zsh / sh / ksh / csh / fish / Git Bash / WSL）: JSON を単一引用符で囲む。JSON は `'` と `\` を
 *   含まないので、fish でも同じ形で済む
 * - PowerShell・cmd: JSON を直接は渡さない。Windows PowerShell 5.1 は外部コマンドへ渡すときに中の `"` を落とし、
 *   7.3 以降は落とさないので、版によらず通る書き方が無い。cmd は `'` を引用符として扱わない。会話のあるマシンが
 *   書いたファイルのパスを渡す（`--settings` はパスも受ける）。パスが無い・引用できないときは付けない
 * - 種類が分からないシェル: Windows では付けない。それ以外では POSIX 式で渡す（tmux や `exec zsh` などのラッパー
 *   経由。fish でも同じ形）
 * - それ以外（nushell など）は付けない
 */
export function paradisClaudeCodeModeSettingsArgument(shell: IParadisClaudeCodeModeShell): string | undefined {
	switch (shell.shellType) {
		case 'bash':
		case 'zsh':
		case 'sh':
		case 'ksh':
		case 'csh':
		case 'fish':
		case 'gitbash':
		case 'wsl':
			return `'${PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS}'`;
		case 'pwsh': {
			const file = shell.settingsFile;
			if (file === undefined || file.length === 0 || /[\r\n\u0000]/.test(file)) { return undefined; }
			return `'${file.replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote)}'`;
		}
		case 'cmd': {
			const file = shell.settingsFile;
			// 二重引用符の中でも `%VAR%` は展開され、遅延展開が有効なら `!` も読まれる
			if (file === undefined || file.length === 0 || /[\r\n\u0000%"!^]/.test(file)) { return undefined; }
			return `"${file}"`;
		}
		case undefined:
			return shell.windows ? undefined : `'${PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS}'`;
		default:
			return undefined;
	}
}

/** 先頭の `-` を拒否し、CLIオプションとして解釈されない単一引数だけを許す。 */
export const PARADIS_RESUME_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,499}$/;

/**
 * 会話を続ける（`resume`）／CLI の fork で会話ごと複製して始める（`fork`）コマンド。
 * ID はホワイトリスト（先頭に `-` を許さない）を通ったものだけを使い、シェルの特殊文字を含まない。
 * 通らなければ undefined。
 */
export function paradisAgentResumeCommandLine(agent: ParadisResumeAgent, sessionId: string, mode: 'resume' | 'fork', options?: {
	readonly dangerouslyBypassPermissions?: boolean;
	readonly cli?: ParadisResumeCli;
	readonly claudeCodeMode?: IParadisClaudeCodeModeShell;
	readonly launch?: IParadisAgentLaunchResume;
	/**
	 * 権限の確認を必ず残す（スマホからの再開。Q121: 無人の PC で確認なしに動かさない）。`dangerouslyBypassPermissions` と、
	 * 控えの権限を広げるもの（確認を省くフラグ・`--allow-dangerously-skip-permissions`・それにあたる環境変数）を使わない。
	 * モデルなどの控えは付け直す。
	 */
	readonly keepPermissionChecks?: boolean;
}): string | undefined {
	if (!PARADIS_RESUME_SESSION_ID_PATTERN.test(sessionId)) {
		return undefined;
	}
	if (agent === 'antigravity') {
		// `agy --conversation <id>`（agy 1.5.9 の `--help`「Resume a previous conversation by ID」）。分岐の指定は無く、
		// 権限の確認を省く再開も出さない（{@link paradisResumeCanBypassPermissions}）
		if (mode === 'fork' || options?.dangerouslyBypassPermissions === true) { return undefined; }
		return `agy --conversation ${sessionId}`;
	}
	if (agent === 'opencode') {
		// Neither OpenCode CLI exposes the other agents' bypass flags.
		if (options?.dangerouslyBypassPermissions === true) { return undefined; }
		const cli = options?.cli ?? PARADIS_OPENCODE_COMMAND;
		// `opencode` か、覚えた互換 CLI の実行ファイルの絶対パス（引用符の要らない文字だけ）
		if (!paradisIsOpenCodeResumeCli(cli)) { return undefined; }
		return `${cli} --session ${sessionId}${mode === 'fork' ? ' --fork' : ''}`;
	}
	// 会話を始めた起動の控え（`paradisAgentLaunchProfile.ts`）。許可リストの環境変数をコマンドの前に、フラグを権限の指定の
	// 後ろに付け直す。確認を省くフラグが元の起動に付いていた会話は、普通の再開・分岐でも確認を省く（文字列を足さず、
	// 下の権限の指定に写す。確認ありの指定と並べない）
	// スマホからの再開は、控えに確認を省くものがあっても確認ありで起動する（{@link keepPermissionChecks}）
	const keepChecks = options?.keepPermissionChecks === true;
	const launch = keepChecks && options.launch !== undefined ? { ...options.launch, profile: paradisLaunchProfileWithoutPermissionWidening(options.launch.profile) } : options?.launch;
	const bypass = !keepChecks && (options?.dangerouslyBypassPermissions === true || paradisAgentLaunchBypassedPermissions(agent, launch));
	const envPrefix = paradisAgentLaunchEnvPrefix(agent, launch);
	const launchFlags = paradisAgentLaunchFlagArguments(agent, launch);
	if (agent === 'claude') {
		// 権限の確認を省かない再開は、確認を出すモードを明示する（Claude Code 2.1.284 から、指定しないと auto mode になる）。
		// 省くときは `--permission-mode` を付けない（`--dangerously-skip-permissions` は `--permission-mode bypassPermissions` と同じ意味で、
		// 両方を付けたときにどちらが勝つかは公式の文書に無い）
		// Code Mode で始めた会話は、Code Mode をオンにし OpenTelemetry のトレースを切った設定を足さないと再開を断られる
		// （{@link PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS}）。シェルに合わせて引用できないときは足さない（従来のコマンド）
		const settings = options?.claudeCodeMode === undefined ? undefined : paradisClaudeCodeModeSettingsArgument(options.claudeCodeMode);
		return `${envPrefix}claude ${bypass ? '--dangerously-skip-permissions' : PARADIS_CLAUDE_DEFAULT_PERMISSION_FLAG}${launchFlags}${settings !== undefined ? ` --settings ${settings}` : ''} --resume ${sessionId}${mode === 'fork' ? ' --fork-session' : ''}`;
	}
	// 権限の確認を省かない再開は、確認ありの権限を明示する。0.163.0 から cold resume は会話を始めたときの権限を戻すので、
	// 何も付けないと確認を省いて始めた会話が確認なしのまま動く（2026-10-16 に `/status` で実測。0.162.1 は設定の既定に
	// 戻っていた。0.163.0 の `fork` は戻らなかったが、同じ扱いにそろえる）。0.162.1 も `resume`・`fork` の後ろで受け付ける（`--help` で確認）。
	// 版によらず付けるので、`config.toml` で普段から確認を省いている人も、普通の再開・分岐では確認ありになる（省くなら bypass の再開を選ぶ）。
	// `codex resume --help`・`codex fork --help` に載っている位置（サブコマンドの後ろ）に置く
	return `${envPrefix}codex ${mode === 'fork' ? 'fork' : 'resume'} ${bypass ? '--dangerously-bypass-approvals-and-sandbox' : PARADIS_CODEX_FULL_AUTO_FLAGS}${launchFlags} ${sessionId}`;
}
