/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)
/* eslint-disable local/code-no-unexternalized-strings -- CLI tokens and shell quote characters are protocol literals. */

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * `attach` は `claude attach <id|名前>`。会話は daemon の配下で動いていて、このペインには表示役（client）しか
 * いないので hook が来ない。どの会話かは `<id>`（会話 id の先頭）か、2.1.290 からは背景セッションの名前（の一部）で
 * しか決まらない。名前は sessionId にそのまま入れ、照合の側で背景セッションの記録から会話 id に引き直す。
 */
export type ParadisInteractiveAgentMode = 'new' | 'resume' | 'fork' | 'attach';
interface IParadisInteractiveAgentCommandBase {
	/** Codexの-C/--cdで指定された実行ディレクトリ（シェルcwdからの相対値を含む）。 */
	readonly cwd?: string;
	/** `codex resume <thread-id>` / `claude attach <id>` の明示対象（このペインで動く会話そのもの）。 */
	readonly sessionId?: string;
	/**
	 * `codex fork <thread-id>` の元の会話。fork 先は別の新しい thread で、この id の会話はこのペインのものではない
	 * （元の会話は別のペインで動いていることがある）。探索は forked_from_id がこの id の新しい thread を探す。
	 */
	readonly forkedFromId?: string;
}
export type ParadisInteractiveAgentCommand =
	| IParadisInteractiveAgentCommandBase & { readonly agent: 'codex'; readonly mode: Exclude<ParadisInteractiveAgentMode, 'attach'> }
	| IParadisInteractiveAgentCommandBase & { readonly agent: 'claude'; readonly mode: ParadisInteractiveAgentMode };

/** 実行中Agentの通知に必要なcommandとretained pane identityの組。 */
export interface ParadisRunningAgentCommand {
	readonly paneToken: string;
	readonly commandLine: string;
	readonly command: ParadisInteractiveAgentCommand;
}

const codexOptionsWithValue = new Set(['-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env', '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile', '-s', '--sandbox', '-C', '--cd', '--add-dir', '-a', '--ask-for-approval']);
/** `resources/paradis/bin/codex` と `paradisCodexPaneLauncher.cjs` の同名リストと一致させること（一致は paradisCodexPaneLauncher.test.ts が検査する）。 */
const codexNonInteractiveCommands = new Set(['exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'mcp-server', 'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'archive', 'delete', 'unarchive', 'cloud', 'exec-server', 'execpolicy', 'responses-api-proxy', 'stdio-to-uds', 'features', 'help', 'agents', 'queue', 'migrate-rollouts', 'migrate-nfs-db', 'tcp-tunnel', 'git-credential']);
const claudeOptionsWithValue = new Set(['--add-dir', '--agent', '--agents', '--allowedTools', '--allowed-tools', '--append-system-prompt', '--betas', '--debug-file', '--disallowedTools', '--disallowed-tools', '--effort', '--fallback-model', '--file', '--input-format', '--json-schema', '--max-budget-usd', '--mcp-config', '--model', '-n', '--name', '--output-format', '--permission-mode', '--plugin-dir', '--plugin-url', '--remote-control', '-r', '--resume', '--session-id', '--setting-sources', '--settings']);
// `logs`・`stop`・`kill`・`rm`・`respawn`・`purge` はバックグラウンドの会話を操作してすぐ終わる（会話を表示しない）。
// `login`・`logout` は 2.1.345 から会話を開かず、`claude auth login`・`claude auth logout` を案内して終わる。
const claudeNonInteractiveCommands = new Set(['agents', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install', 'kill', 'login', 'logout', 'logs', 'mcp', 'plugin', 'plugins', 'project', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'ultrareview', 'update', 'upgrade']);
const claudeForkableResumeOptions = new Set(['-r', '--resume', '-c', '--continue']);
const claudeResumeOptions = new Set([...claudeForkableResumeOptions, '--from-pr', '--teleport']);

function shellWords(commandLine: string): string[] {
	const words: string[] = [];
	let word = '';
	let quote: '"' | "'" | undefined;
	let escaped = false;
	for (const character of commandLine.trim()) {
		if (escaped) {
			word += character;
			escaped = false;
		} else if (character === '\\' && quote !== "'") {
			escaped = true;
		} else if (quote !== undefined) {
			if (character === quote) { quote = undefined; } else { word += character; }
		} else if (character === '"' || character === "'") {
			quote = character;
		} else if (/\s/.test(character)) {
			if (word.length > 0) { words.push(word); word = ''; }
		} else {
			word += character;
		}
	}
	if (escaped) { word += '\\'; }
	if (word.length > 0) { words.push(word); }
	return words;
}

/** コマンド行を、引用符とバックスラッシュを解いた語に分ける（起動時のフラグと先頭の `名前=値` を読む側が使う）。 */
export function paradisShellWords(commandLine: string): string[] {
	return shellWords(commandLine);
}

/** 次の語を値として取るオプションか（`--model opus` の `--model`。値を別のオプションと読まないために使う）。 */
export function paradisAgentOptionTakesValue(agent: 'claude' | 'codex', option: string): boolean {
	return (agent === 'claude' ? claudeOptionsWithValue : codexOptionsWithValue).has(option);
}

function firstPositionalIndex(args: readonly string[], optionsWithValue: ReadonlySet<string>): number | undefined {
	for (let index = 0; index < args.length; index++) {
		const argument = args[index];
		if (argument === '--') { return args[index + 1] !== undefined ? index + 1 : undefined; }
		if (!argument.startsWith('-')) { return index; }
		const option = argument.split('=', 1)[0];
		if (!argument.includes('=') && optionsWithValue.has(option)) { index++; }
	}
	return undefined;
}

function firstPositional(args: readonly string[], optionsWithValue: ReadonlySet<string>): string | undefined {
	const index = firstPositionalIndex(args, optionsWithValue);
	return index !== undefined ? args[index] : undefined;
}

function optionValue(args: readonly string[], names: ReadonlySet<string>): string | undefined {
	for (let index = 0; index < args.length; index++) {
		const argument = args[index];
		const equals = argument.indexOf('=');
		if (equals > 0 && names.has(argument.slice(0, equals))) {
			return argument.slice(equals + 1);
		}
		if (names.has(argument)) {
			return args[index + 1];
		}
	}
	return undefined;
}

/** 現行CLIで長時間動作する対話型Agentコマンドだけを分類する。 */
export function paradisInteractiveAgentCommand(commandLine: string): ParadisInteractiveAgentCommand | undefined {
	const words = shellWords(commandLine);
	while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) { words.shift(); }
	const executable = (words.shift()?.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '');
	if (executable !== 'codex' && executable !== 'claude') { return undefined; }
	if (words.some(argument => argument === '-h' || argument === '--help' || argument === '-v' || argument === '-V' || argument === '--version')) { return undefined; }
	if (executable === 'codex') {
		const commandIndex = firstPositionalIndex(words, codexOptionsWithValue);
		const positional = commandIndex !== undefined ? words[commandIndex] : undefined;
		if (positional !== undefined && codexNonInteractiveCommands.has(positional)) { return undefined; }
		const mode = positional === 'resume' ? 'resume' : positional === 'fork' ? 'fork' : 'new';
		const targetId = mode !== 'new' && commandIndex !== undefined ? firstPositional(words.slice(commandIndex + 1), codexOptionsWithValue) : undefined;
		const cwd = optionValue(words, new Set(['-C', '--cd']));
		return {
			agent: 'codex', mode,
			...(cwd !== undefined && cwd.length > 0 ? { cwd } : {}),
			...(targetId !== undefined && targetId.length > 0 ? mode === 'fork' ? { forkedFromId: targetId } : { sessionId: targetId } : {}),
		};
	}
	if (words.some(argument => argument === '-p' || argument === '--print' || argument === '--bg' || argument === '--background')) { return undefined; }
	const positionalIndex = firstPositionalIndex(words, claudeOptionsWithValue);
	const positional = positionalIndex !== undefined ? words[positionalIndex] : undefined;
	if (positional !== undefined && claudeNonInteractiveCommands.has(positional)) { return undefined; }
	if (positional === 'attach' && positionalIndex !== undefined) {
		const sessionId = firstPositional(words.slice(positionalIndex + 1), claudeOptionsWithValue);
		return { agent: 'claude', mode: 'attach', ...(sessionId !== undefined && sessionId.length > 0 ? { sessionId } : {}) };
	}
	const resume = words.some(argument => claudeResumeOptions.has(argument) || argument.startsWith('--resume=') || argument.startsWith('--from-pr='));
	const fork = words.includes('--fork-session') && words.some(argument => claudeForkableResumeOptions.has(argument) || argument.startsWith('--resume='));
	return { agent: 'claude', mode: fork ? 'fork' : resume ? 'resume' : 'new' };
}

/** agy 1.5.5 の `agy --help` で値を取るオプション（値を飛ばして位置引数とフラグを探すため）。 */
const antigravityOptionsWithValue = new Set(['--add-dir', '--agent', '--conversation', '--effort', '-i', '--prompt-interactive', '--input-format', '--json-schema', '--log-file', '--mode', '--model', '--output-format', '--print-timeout', '--project', '--settings']);
/** 一度だけ答えて終わる指定（`--prompt` は `--print` の別名で、`--prompt-interactive` とは別物）。 */
const antigravityNonInteractiveOptions = new Set(['-p', '--print', '--prompt', '-h', '--help', '--version']);
/** agy 1.5.5 のサブコマンド。どれも対話の画面を開かない。 */
const antigravityNonInteractiveCommands = new Set(['acp', 'agent', 'agents', 'changelog', 'help', 'install', 'mcp', 'mic-serve', 'models', 'plugin', 'plugins', 'remote-control', 'update']);

/**
 * Antigravity CLI（`agy`）を対話の画面で起動するコマンドか。{@link paradisInteractiveAgentCommand} の種別は
 * モバイルのリレー・再開・入力の配送が使うので、状態の検知と会話の記録がそろうまでは広げず、別に判定する。
 */
export function paradisIsInteractiveAntigravityCommand(commandLine: string): boolean {
	const words = shellWords(commandLine);
	while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) { words.shift(); }
	const executable = (words.shift()?.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '');
	if (executable !== 'agy') { return false; }
	for (let index = 0; index < words.length; index++) {
		const argument = words[index];
		if (argument === '--') { break; }
		if (!argument.startsWith('-')) { return !antigravityNonInteractiveCommands.has(argument); }
		const option = argument.split('=', 1)[0];
		if (antigravityNonInteractiveOptions.has(option)) { return false; }
		if (!argument.includes('=') && antigravityOptionsWithValue.has(option)) { index++; }
	}
	return true;
}

/**
 * `agy --conversation <id>`（既存の会話を続ける Antigravity CLI の対話の起動）なら、その会話の id。それ以外は undefined。
 */
export function paradisAntigravityResumedConversationId(commandLine: string): string | undefined {
	if (!paradisIsInteractiveAntigravityCommand(commandLine)) { return undefined; }
	const words = shellWords(commandLine);
	while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) { words.shift(); }
	const id = optionValue(words.slice(1), new Set(['--conversation']));
	return id !== undefined && id.length > 0 ? id : undefined;
}

/** CommandDetectionとretained pane tokenの到着順に依存せず、両方が揃った時だけ解決する。 */
export function paradisResolveRunningAgentCommand(commandLine: string | undefined, paneToken: string | undefined): ParadisRunningAgentCommand | undefined {
	if (commandLine === undefined || paneToken === undefined) {
		return undefined;
	}
	const normalizedCommandLine = commandLine.trim();
	const command = paradisInteractiveAgentCommand(normalizedCommandLine);
	return command === undefined ? undefined : { paneToken, commandLine: normalizedCommandLine, command };
}
