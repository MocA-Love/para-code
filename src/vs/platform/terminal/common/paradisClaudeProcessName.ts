/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * The native Claude Code installer starts `~/.local/bin/claude`, a symlink to
 * `~/.local/share/claude/versions/<version>`. macOS names the process after the link target, and node-pty reads
 * that name (`p_comm`), so the terminal's process name is the bare version (`2.1.332`), not `claude`
 * (anthropics/claude-code#12433). Para Code treats such a name as Claude Code.
 */
const nativeClaudeVersionName = /^\d+\.\d+\.\d+$/;

/**
 * Whether a terminal process name is the bare version a native Claude Code install runs as.
 */
export function paradisIsNativeClaudeVersionName(processName: string | undefined): boolean {
	return processName !== undefined && nativeClaudeVersionName.test(processName);
}

/**
 * Whether a terminal process name is Claude Code itself: `claude`, `claude.exe`, or the bare version of a
 * native install. The npm build runs as `node` and is not recognised here.
 */
export function paradisIsClaudeProcessName(processName: string | undefined): boolean {
	return processName === 'claude' || processName === 'claude.exe' || paradisIsNativeClaudeVersionName(processName);
}
