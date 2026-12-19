/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex のペインのエージェント（Claude Code・Codex・OpenCode・Antigravity CLI）を見分ける純粋な判定。
 *
 * - 手前のプロセス（`com.superlogical.terminal.process` の `foreground`・`process_changed`）の名前・実体のパス・argv0・
 *   スクリプトから、どのエージェントかを決める（Antigravity CLI のコマンド名は `agy`）。Rex は argv の残りを返さない（秘密を含みうるため）。
 * - Claude Code の自前の配布は、実体のファイル名を版の番号にすることがある（`~/.local/share/claude/versions/2.1.353`）。
 *   新しい配布は `…/versions/bundles/<版>/claude.app/Contents/MacOS/claude`。npm の配布は node が
 *   `@anthropic-ai/claude-code` のスクリプトを動かす。
 * - 会話の状態は、Rex の `program_status`（プログラムが知らせたもの）、会話の写しの待ち（許可・質問）、Claude Code の
 *   `~/.claude/sessions/<pid>.json` の `status`（公開されていない形式）の順に信じる。
 */

import type { ParadisRexAgentKind, ParadisRexPaneState, ParadisRexPaneWaitKind } from './paradisRexProtocol.js';

/** 手前のプロセスのうち、見分けに使う部分。 */
export interface IParadisRexProcessInfo {
	readonly pid?: number;
	readonly name?: string;
	readonly path?: string;
	readonly argv0?: string;
	readonly script?: string;
	readonly cwd?: string;
}

function str(value: unknown, max = 4096): string | undefined {
	return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

/** Rex の `foreground`（または `process_changed` の `foreground`）を読む。形が違えば undefined。 */
export function paradisRexReadProcess(value: unknown): IParadisRexProcessInfo | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	const pid = typeof raw.pid === 'number' && Number.isSafeInteger(raw.pid) && raw.pid > 1 ? raw.pid : undefined;
	const name = str(raw.name, 256);
	const path = str(raw.path);
	const argv0 = str(raw.argv0, 256);
	const script = str(raw.script);
	const cwd = str(raw.cwd);
	return {
		...(pid !== undefined ? { pid } : {}),
		...(name !== undefined ? { name } : {}),
		...(path !== undefined ? { path } : {}),
		...(argv0 !== undefined ? { argv0 } : {}),
		...(script !== undefined ? { script } : {}),
		...(cwd !== undefined && cwd.startsWith('/') ? { cwd } : {}),
	};
}

function baseName(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	// ログインシェルの argv0 は `-zsh` のように先頭に `-` が付く
	const trimmed = value.replace(/\/+$/, '');
	const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
	return (base.startsWith('-') ? base.slice(1) : base).toLowerCase();
}

/** Claude Code の自前の配布の置き場（版の番号のファイル名・bundles の下の app）。 */
const CLAUDE_VERSIONS_PATTERN = /\/claude\/versions\//;
const CLAUDE_NPM_PATTERN = /\/@anthropic-ai\/claude-code\//;
const CODEX_NPM_PATTERN = /\/@openai\/codex\//;
const OPENCODE_NPM_PATTERN = /\/opencode-ai\//;

/** 手前のプロセスがエージェントなら、その種類。どれでもなければ undefined。 */
export function paradisRexAgentOfProcess(process: IParadisRexProcessInfo | undefined): ParadisRexAgentKind | undefined {
	if (process === undefined) {
		return undefined;
	}
	const names = [baseName(process.name), baseName(process.argv0), baseName(process.path)];
	if (names.includes('claude')
		|| (process.path !== undefined && CLAUDE_VERSIONS_PATTERN.test(process.path))
		|| (process.script !== undefined && CLAUDE_NPM_PATTERN.test(process.script))) {
		return 'claude';
	}
	if (names.some(name => name === 'codex' || (name !== undefined && /^codex-[a-z0-9_-]+$/.test(name)))
		|| (process.script !== undefined && CODEX_NPM_PATTERN.test(process.script))) {
		return 'codex';
	}
	if (names.includes('opencode') || (process.script !== undefined && OPENCODE_NPM_PATTERN.test(process.script))) {
		return 'opencode';
	}
	if (names.includes('agy') || names.includes('agy.exe')) {
		return 'antigravity';
	}
	return undefined;
}

/** 状態の点の材料。 */
export interface IParadisRexAgentStateInputs {
	/** Rex の `program_status`（プログラムが OSC 7501 で知らせた。あれば一番信じる）。 */
	readonly program?: { readonly state?: ParadisRexPaneState; readonly waitKind?: ParadisRexPaneWaitKind };
	/** 会話の写しが待っている許可・質問。 */
	readonly interaction?: 'approval' | 'question';
	/** Claude Code の `~/.claude/sessions/<pid>.json` の `status`。 */
	readonly claudeStatus?: string;
	/** 会話の写しが見ているターン（hook の無いペインでは分からないことが多い）。 */
	readonly turnActive?: boolean;
	/** 会話が見つかっている。 */
	readonly bound?: boolean;
	/** エージェントが手前で動いている。 */
	readonly running: boolean;
}

/** 状態の点に出す状態。分からなければ undefined（点を出さない）。 */
export function paradisRexAgentState(inputs: IParadisRexAgentStateInputs): { readonly state: ParadisRexPaneState; readonly waitKind?: ParadisRexPaneWaitKind } | undefined {
	if (!inputs.running) {
		// 終わったエージェントの会話は開けるが、点は出さない（動いていないので）
		return undefined;
	}
	if (inputs.program?.state !== undefined) {
		return { state: inputs.program.state, ...(inputs.program.state === 'blocked' && inputs.program.waitKind !== undefined ? { waitKind: inputs.program.waitKind } : {}) };
	}
	if (inputs.interaction !== undefined) {
		return { state: 'blocked', waitKind: inputs.interaction === 'approval' ? 'permission' : 'question' };
	}
	switch (inputs.claudeStatus) {
		case 'busy': return { state: 'working' };
		case 'waiting': return { state: 'blocked' };
		case 'idle': return { state: 'idle' };
	}
	if (inputs.turnActive === true) {
		return { state: 'working' };
	}
	return inputs.bound === true ? { state: 'idle' } : undefined;
}

/**
 * Claude Code の `~/.claude/sessions/<pid>.json` から、会話の id と状態を読む（公開されていない形式なので、
 * 形が違えば読めなかったことにする）。`pid` が違うファイルは使わない。
 */
export function paradisRexReadClaudePidSession(text: string, pid: number): { readonly sessionId: string; readonly status?: string; readonly cwd?: string } | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (raw.pid !== pid || typeof raw.sessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.sessionId)) {
		return undefined;
	}
	const status = typeof raw.status === 'string' && raw.status.length <= 40 ? raw.status : undefined;
	const cwd = typeof raw.cwd === 'string' && raw.cwd.startsWith('/') && raw.cwd.length <= 4096 ? raw.cwd : undefined;
	return { sessionId: raw.sessionId, ...(status !== undefined ? { status } : {}), ...(cwd !== undefined ? { cwd } : {}) };
}
