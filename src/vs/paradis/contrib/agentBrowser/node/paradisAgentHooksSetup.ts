/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントCLI (Claude Code / Codex) の通知hookを自動設置する (Superset の setupAgentHooks 移植)。
// shared process の ParadisAgentBrowserService 起動時に冪等実行される。
// 1. ~/.para-code/hooks/notify-vN.sh を生成 (実行権付き)。スクリプトは Para Code のターミナル外
//    (ペイントークンenvなし) ではstdinを読み切って破棄してから exit 0 する無害設計。
// 2. ~/.claude/settings.json へhook定義を冪等マージ (既存のユーザーhookは保持)。
// 3. ~/.codex/hooks.json へhook定義を冪等マージ (同上)。
// 4. ~/.gemini/config/hooks.json（Antigravity CLI）へ、名前付きの hook `para-code` を冪等に置く (他の名前の hook は保持)。
//    POSIX では、許可を待つ名前付きの hook `para-code-approval` とそのスクリプト（paradisAntigravityApproval.ts）も置く。
// 既存ファイルのJSONパースに失敗した場合は何も書かない (ユーザーファイルを壊すくらいなら諦める)。

import { promises as fs, readFileSync, watch } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join } from '../../../../base/common/path.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IParadisRunAgentCliResult, ParadisAgentCliTimeoutError, paradisRunAgentCli } from '../../../node/paradisAgentCli.js';
import { paradisFindExecutableOnPath } from '../../../node/paradisExecutablePath.js';
import { paradisWriteFileAtomicSync } from '../../../node/paradisWriteFileAtomic.js';
import { paradisWriteRollingBackupSync } from '../../../node/paradisRollingFileBackup.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { PARADIS_MCP_PORT_FILE_ENV_VAR, PARADIS_PANE_TOKEN_ENV_VAR } from '../common/paradisAgentBrowser.js';
import { PARADIS_REMOTE_HOOK_PORTS_DIR_NAME } from '../common/paradisRemoteHookSource.js';
import { IParadisManagedHookEvent, PARADIS_AGENT_HOOK_MAX_BODY_BYTES, PARADIS_AGENT_HOOK_REMOTE_HOST_PARAM, PARADIS_AGENT_HOOK_SCHEMA_VERSION, PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS, PARADIS_CLAUDE_ELICITATION_HOOK_EVENTS, PARADIS_CLAUDE_HOOK_EVENTS, PARADIS_CLAUDE_INTERRUPT_HOOK_EVENT, PARADIS_CLAUDE_MESSAGE_DISPLAY_HOOK_EVENT, PARADIS_CLAUDE_MODEL_SWITCH_HOOK_EVENT, PARADIS_CODEX_HOOK_EVENTS, PARADIS_LEGACY_NOTIFY_HOOK_RELATIVE_PATHS, PARADIS_NOTIFY_HOOK_RELATIVE_PATH, PARADIS_NOTIFY_HOOK_RELATIVE_PATH_PS1, paradisIsAgentHookRemoteHostId, paradisManagedAgentHookCommand, paradisManagedAgentHookCommandWindows, paradisManagedHookDefinition } from '../common/paradisAgentHooks.js';
import { PARADIS_ANTIGRAVITY_CONFIG_RELATIVE_DIR, PARADIS_ANTIGRAVITY_HOOK_NAME, paradisAntigravityHookDefinition } from '../common/paradisAntigravityHooks.js';
import { PARADIS_ANTIGRAVITY_APPROVAL_DENY_REASON, PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME, PARADIS_ANTIGRAVITY_APPROVAL_HTTP_PREFIX, PARADIS_ANTIGRAVITY_APPROVAL_SCRIPT_RELATIVE_PATH, PARADIS_ANTIGRAVITY_APPROVAL_SCRIPT_VERSION, PARADIS_ANTIGRAVITY_APPROVAL_CURL_BELOW_HOOK_TIMEOUT_SECONDS, PARADIS_ANTIGRAVITY_APPROVAL_WAIT_PREFIX, paradisAntigravityApprovalHookDefinition, paradisAntigravityApprovalScriptVersion, paradisAntigravityApprovalWaitMs } from '../common/paradisAntigravityApproval.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { PARADIS_AGENT_HOOK_ID_PARAM, PARADIS_AGENT_HOOK_SPOOL_DIR_NAME, PARADIS_AGENT_HOOK_SPOOL_MAX_FILE_BYTES, PARADIS_AGENT_HOOK_SPOOL_MAX_FILES, PARADIS_AGENT_HOOK_SPOOL_SKIPPED_EVENTS } from '../common/paradisAgentHookSpool.js';
import { onDidChangeParadisCodexHomes, paradisClaudeConfigDir, paradisCodexConfigHomes, paradisCodexHomeCandidates } from './paradisAgentHome.js';

/** 接続先の共有ポートファイルの隣にある、PC ごとのポートファイルの置き場。 */
function paradisRemoteHookPortsDirectory(sharedPortFilePath: string): string {
	return `${sharedPortFilePath.slice(0, sharedPortFilePath.lastIndexOf('/'))}/${PARADIS_REMOTE_HOOK_PORTS_DIR_NAME}`;
}

/**
 * hook のスクリプトでポートファイルからポートを読む行（シェルの組み込みだけで読む）。`portFileRef` はシェルの式。
 * 読めた値は `$PORT` に入る（読めなければ空）。
 */
function paradisPortReadLines(portFileRef: string): string[] {
	return [
		'# Read the port with shell builtins (no sed/head per hook): the last "port": <digits> on the',
		'# first line that has one, as `sed -nE \'s/.*"port"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p\' | head -n 1` did.',
		'PORT=',
		'while [ -z "$PORT" ] && { IFS= read -r PORT_LINE || [ -n "$PORT_LINE" ]; }; do',
		'  case "$PORT_LINE" in',
		'    *\'"port"\'*)',
		'      V=${PORT_LINE##*\'"port"\'}',
		'      V=${V#"${V%%[![:space:]]*}"}',
		'      case "$V" in',
		'        :*)',
		'          V=${V#:}',
		'          V=${V#"${V%%[![:space:]]*}"}',
		'          PORT=${V%%[!0-9]*}',
		'          ;;',
		'      esac',
		'      ;;',
		'  esac',
		'  PORT_LINE=',
		'# 2>/dev/null comes first so a missing port file stays silent (redirections apply left to right).',
		`done 2>/dev/null <${portFileRef}`,
	];
}

/**
 * notify.sh の内容を生成する (全行ASCII)。jq には依存せず grep/sed のみでパースする。
 * - Para Code のターミナル外 (env なし) でもstdinを読み切ってからexit 0
 * - イベント名は stdin JSON の `hook_event_name` (Claude Code) / `type` (Codex notify) から取得。
 *   パース失敗時は黙って捨てる (誤った完了通知より安全)
 * - curl の失敗が hook 全体を fail させないよう `|| true` で必ず正常終了する
 */
export function paradisGetNotifyScriptContent(fixedPortFilePath?: string, remoteHostId?: string): string {
	// SSH で繋いだ先に置く版は、ポートファイルの場所を焼き込む。env（PARA_CODE_MCP_PORT_FILE）は
	// 手元のパスのまま接続先へ渡ってしまい、そこには存在しないので必ず素通りしてしまうため。
	// 焼き込む値は我々が組み立てた絶対パスで、ユーザー入力は混ざらない。
	// 接続先の版は、ペインの env が「この PC 専用のポートファイル」（`ports/<印>.json`）を指していて、
	// それが実在すればそちらを読む（同じ接続先へ複数の PC から繋いでいるとき、hook をペインを開いた
	// PC へ届けるため。paradisRemoteHookSource.ts）。受け付けるのは焼き込んだ置き場の直下の形だけ。
	const portFileRef = fixedPortFilePath !== undefined
		? '"$PORT_FILE"'
		: `"$${PARADIS_MCP_PORT_FILE_ENV_VAR}"`;
	const remotePortFileSelection = fixedPortFilePath === undefined ? [] : [
		`PORT_FILE="${fixedPortFilePath}"`,
		`SOURCE_PORT_FILE="\${${PARADIS_MCP_PORT_FILE_ENV_VAR}:-}"`,
		'SOURCE_PORT_NAME="${SOURCE_PORT_FILE##*/}"',
		'case "$SOURCE_PORT_NAME" in',
		`  ${'[0-9a-f]'.repeat(16)}.json)`,
		`    if [ "$SOURCE_PORT_FILE" = "${paradisRemoteHookPortsDirectory(fixedPortFilePath)}/$SOURCE_PORT_NAME" ] && [ -f "$SOURCE_PORT_FILE" ]; then`,
		'      PORT_FILE="$SOURCE_PORT_FILE"',
		'    fi',
		'    ;;',
		'esac',
		'',
	];
	// 接続先へ置く版にだけ「どの接続先から来たか」の印を焼き込む。受け手はこの印だけを根拠に
	// 「手元では開けないパス」と判断する（パスの綴りで見分けると、接続先とユーザー名が同じ
	// 機械では手元のホーム配下と区別が付かず、会話が丸ごと出なくなる）。
	const hostQuery = paradisIsAgentHookRemoteHostId(remoteHostId)
		? `&${PARADIS_AGENT_HOOK_REMOTE_HOST_PARAM}=${remoteHostId}`
		: '';
	// 手元の版だけが、届かなかった hook を控える（W2-20）。接続先の版は控えを流し直す口が無いので控えない。
	// 手元の版は、ポートファイルが無い（Para Code が止まっている）ときも控えるために先へ進む。
	const spool = fixedPortFilePath === undefined;
	const guard = !spool
		? `if [ -z "\${${PARADIS_PANE_TOKEN_ENV_VAR}:-}" ] || [ ! -f ${portFileRef} ]; then`
		: `if [ -z "\${${PARADIS_PANE_TOKEN_ENV_VAR}:-}" ] || [ -z "\${${PARADIS_MCP_PORT_FILE_ENV_VAR}:-}" ]; then`;
	const skipped = PARADIS_AGENT_HOOK_SPOOL_SKIPPED_EVENTS.join('|');
	const spoolFunction = !spool ? [] : [
		'# Keep hooks that could not reach Para Code (it is restarting or not running, or the pane is',
		'# not synced yet) so they can be replayed once it is back. Only a hash of the pane token and',
		'# the fields needed to tell the state are kept: no prompt text and no tool input.',
		'spool_hook() {',
		`  case "$EVENT" in ${skipped}) return 0 ;; esac`,
		`  SPOOL_DIR="$(dirname "$${PARADIS_MCP_PORT_FILE_ENV_VAR}" 2>/dev/null)/${PARADIS_AGENT_HOOK_SPOOL_DIR_NAME}"`,
		`  HASH=$(printf '%s' "$${PARADIS_PANE_TOKEN_ENV_VAR}" | { shasum -a 256 2>/dev/null || sha256sum 2>/dev/null || openssl dgst -sha256 -r 2>/dev/null; } | sed -nE 's/^([0-9a-f]{64}).*/\\1/p' | head -n 1)`,
		'  [ -n "$HASH" ] || return 0',
		'  mkdir -p "$SPOOL_DIR" 2>/dev/null || return 0',
		'  chmod 700 "$SPOOL_DIR" 2>/dev/null || true',
		'  SPOOL_FILE="$SPOOL_DIR/pane-$HASH.jsonl"',
		'  if [ ! -f "$SPOOL_FILE" ]; then',
		'    SPOOL_COUNT=$(ls "$SPOOL_DIR" 2>/dev/null | wc -l | tr -d \'[:space:]\')',
		`    [ "\${SPOOL_COUNT:-0}" -lt ${PARADIS_AGENT_HOOK_SPOOL_MAX_FILES} ] || return 0`,
		'  fi',
		`  LINE="{\\"hook_event_name\\":\\"$EVENT\\""`,
		`  V=$(grep -oE '"session_id"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		'  # Antigravity CLI writes camelCase keys; keep them under the same names as the other agents.',
		`  [ -n "$V" ] || V=$(grep -oE '"conversationId"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] && [ "\${#V}" -le 4096 ] && LINE="$LINE,\\"session_id\\":$V"`,
		`  V=$(grep -oE '"transcript_path"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] || V=$(grep -oE '"transcriptPath"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] && [ "\${#V}" -le 4096 ] && LINE="$LINE,\\"transcript_path\\":$V"`,
		`  V=$(grep -oE '"cwd"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] && [ "\${#V}" -le 4096 ] && LINE="$LINE,\\"cwd\\":$V"`,
		`  V=$(grep -oE '"tool_name"[[:space:]]*:[[:space:]]*"([^"\\\\]|\\\\.)*"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] && [ "\${#V}" -le 4096 ] && LINE="$LINE,\\"tool_name\\":$V"`,
		`  if grep -qiE '"message"[[:space:]]*:[[:space:]]*"[^"]*permission' "$INPUT_FILE" 2>/dev/null; then LINE="$LINE,\\"message\\":\\"permission\\""; fi`,
		'  # The kind of a Claude Code Notification decides whether the pane waits for a permission (not its text).',
		`  V=$(grep -oE '"notification_type"[[:space:]]*:[[:space:]]*"[a-z_]{1,64}"' "$INPUT_FILE" 2>/dev/null | head -n 1 | sed -E 's/^"[^"]*"[[:space:]]*:[[:space:]]*//')`,
		`  [ -n "$V" ] && LINE="$LINE,\\"notification_type\\":$V"`,
		`  LINE="{\\"v\\":1,\\"id\\":\\"$HOOK_ID\\",\\"event\\":\\"$EVENT\\",\\"t\\":$(date +%s 2>/dev/null),\\"payload\\":$LINE}}"`,
		'  # The redirection sits inside the braces so a missing file stays silent (sh applies',
		'  # redirections left to right, so `wc -c <missing 2>/dev/null` would still print the error).',
		'  SPOOL_SIZE=$({ wc -c <"$SPOOL_FILE"; } 2>/dev/null | tr -d \'[:space:]\')',
		'  case "$SPOOL_SIZE" in ""|*[!0-9]*) SPOOL_SIZE=0 ;; esac',
		`  [ $((SPOOL_SIZE + \${#LINE} + 1)) -le ${PARADIS_AGENT_HOOK_SPOOL_MAX_FILE_BYTES} ] || return 0`,
		'  # One append per hook so concurrent hooks do not interleave inside a line.',
		'  printf \'%s\\n\' "$LINE" >>"$SPOOL_FILE" 2>/dev/null || return 0',
		'  chmod 600 "$SPOOL_FILE" 2>/dev/null || true',
		'}',
		'',
	];
	return [
		'#!/bin/sh',
		`# Para Code agent notification hook schema v${PARADIS_AGENT_HOOK_SCHEMA_VERSION}`,
		'# Auto-generated by Para Code (paradisAgentHooksSetup.ts); regenerated on startup.',
		'# Forwards Claude Code / Codex hook events to the Para Code shared process',
		'# (POST /agent-hook). Outside Para Code terminals stdin is drained and discarded.',
		'',
		'# A global hook may run outside Para Code. Keep the writer alive until EOF.',
		'drain_stdin() {',
		'  if [ -z "${1:-}" ]; then',
		'    cat >/dev/null 2>&1 || true',
		'  fi',
		'}',
		'',
		...remotePortFileSelection,
		guard,
		'  drain_stdin "${1:-}"',
		'  exit 0',
		'fi',
		'',
		...paradisPortReadLines(portFileRef),
		...(spool ? [] : [
			'if [ -z "$PORT" ]; then',
			'  drain_stdin "${1:-}"',
			'  exit 0',
			'fi',
		]),
		'',
		'# Spool active payloads without retaining multi-megabyte JSON in a shell variable.',
		'umask 077',
		'INPUT_FILE=$(mktemp "${TMPDIR:-/tmp}/para-code-hook.XXXXXX" 2>/dev/null) || {',
		'  drain_stdin "${1:-}"',
		'  exit 0',
		'}',
		'trap \'rm -f "$INPUT_FILE"\' 0',
		'trap \'exit 0\' 1 2 15',
		'# Codex legacy notify passes JSON as argv[1]; hooks pipe JSON via stdin.',
		'if [ -n "${1:-}" ]; then',
		'  printf \'%s\' "$1" >"$INPUT_FILE" 2>/dev/null || exit 0',
		'else',
		`  if ! head -c ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES + 1} >"$INPUT_FILE" 2>/dev/null; then`,
		'    cat >/dev/null 2>&1 || true',
		'    exit 0',
		'  fi',
		'fi',
		'# wc may pad with spaces (macOS); word splitting in a function drops them without tr.',
		'first_word() { FIRST_WORD=${1:-}; }',
		'first_word $({ wc -c <"$INPUT_FILE"; } 2>/dev/null)',
		'INPUT_BYTES=$FIRST_WORD',
		'case "$INPUT_BYTES" in',
		'  ""|*[!0-9]*) [ -n "${1:-}" ] || cat >/dev/null 2>&1; exit 0 ;;',
		'esac',
		'# head stopped early only when the payload is over the limit: drain the rest then.',
		`if [ -z "\${1:-}" ] && [ "$INPUT_BYTES" -gt ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES} ]; then`,
		'  cat >/dev/null 2>&1 || true',
		'fi',
		'',
		'# Claude Code uses "hook_event_name"; Antigravity CLI uses "hookEventName"; Codex uses "type". No jq dependency.',
		'# One sed per key, the first match in the file as `grep -o | head -n 1` did: put a newline',
		'# before the first match, drop what is before it and keep the value. An empty value prints',
		'# nothing (the caller then tries the next key); otherwise only the characters that are safe',
		'# in the query value are kept (as `tr -cd` did), after a "v" so that "none left" stays',
		'# apart from "no value".',
		...(['hook_event_name', 'hookEventName', 'type'].flatMap(key => [
			`first_${key}() {`,
			`  LC_ALL=C sed -n '/"${key}"[[:space:]]*:[[:space:]]*"[^"]*"/{`,
			`s/"${key}"[[:space:]]*:[[:space:]]*"[^"]*"/\\`,
			'&/',
			's/.*\\n//',
			`s/^"${key}"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/`,
			'/^$/q',
			's/[^A-Za-z0-9._-]//g',
			's/^/v/',
			'p',
			'q',
			`}' "$INPUT_FILE" 2>/dev/null`,
			'}',
		])),
		'EVENT=$(first_hook_event_name)',
		'if [ -z "$EVENT" ]; then',
		'  EVENT=$(first_hookEventName)',
		'fi',
		'if [ -z "$EVENT" ]; then',
		'  EVENT=$(first_type)',
		'fi',
		'EVENT=${EVENT#v}',
		'# Never guess on parse failure: dropping is safer than a false notification.',
		'[ -n "$EVENT" ] || exit 0',
		...spoolFunction,
		...(spool ? [
			'# od prints only hex digits and spaces; joining the words needs no tr/cut.',
			'join_words() { JOINED=; for WORD do JOINED=$JOINED$WORD; done; }',
			'join_words $(od -An -N8 -tx1 /dev/urandom 2>/dev/null)',
			'HOOK_ID=$JOINED',
			'[ -n "$HOOK_ID" ] || HOOK_ID="$$-$(date +%s 2>/dev/null)"',
			'if [ -z "$PORT" ]; then',
			'  spool_hook',
			'  exit 0',
			'fi',
		] : []),
		'# Fire-and-forget; a failed curl must never fail the agent hook.',
		'# POST the raw hook JSON so the shared process can read session_id /',
		'# transcript_path (used by the mobile agent-chat mirror). The event query',
		'# parameter is kept for the status logic and for backward compatibility.',
		'# pid ($$ = this script) lets the shared process resolve the emitting agent',
		'# process via the ancestor chain, so hooks from nested child agents (an agent',
		'# CLI spawned inside another agent) cannot hijack the pane session (schema v3).',
		// host は SSH の接続先へ置いた版にだけ入る（手元の版では空文字になる）。
		'# The pane token goes in an Authorization header read from stdin (curl --config -),',
		'# never on the command line where other processes could read it with ps.',
		// hook ごとの ID。受け口の返事が遅れて控えてしまっても、流し直しで二重にしないために使う。
		...(spool ? [`HOOK_URL="http://127.0.0.1:$PORT/agent-hook?event=$EVENT&pid=$$&${PARADIS_AGENT_HOOK_ID_PARAM}=$HOOK_ID${hostQuery}"`] : [`HOOK_URL="http://127.0.0.1:$PORT/agent-hook?event=$EVENT&pid=$$${hostQuery}"`]),
		'hook_auth() {',
		`  printf 'header = "Authorization: Bearer %s"\\n' "$${PARADIS_PANE_TOKEN_ENV_VAR}"`,
		'}',
		`if [ "$INPUT_BYTES" -gt ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES} ]; then`,
		'  HTTP_CODE=$(hook_auth | curl -s -m 3 --config - -o /dev/null -w \'%{http_code}\' "$HOOK_URL" 2>/dev/null) || true',
		'else',
		'  HTTP_CODE=$(hook_auth | curl -s -m 3 --config - -o /dev/null -w \'%{http_code}\' -X POST -H "Content-Type: application/json" --data-binary @"$INPUT_FILE" "$HOOK_URL" 2>/dev/null) || true',
		'fi',
		// 届かなかった（000）と、ペインがまだ同期されていない（503）だけを控える。知らない・終わったペイン（404）は
		// 控えない（永久に控え続けないため）。
		...(spool ? [
			'case "$HTTP_CODE" in',
			'  ""|000|503) spool_hook ;;',
			'esac',
		] : []),
		'exit 0',
		'',
	].join('\n');
}

/**
 * Antigravity CLI の許可のスクリプト（`antigravity-approval-vN.sh`。全行 ASCII、POSIX の sh）の内容を生成する。
 * agy の PreToolUse（許可を求めうるツールだけ）で走り、stdout に書くのは `{"decision":"allow"}` と
 * `{"decision":"deny",...}` の 2 通りだけ。Para Code の外・Para Code に届かない・待たない・答えが来ない・知らない返事は、
 * どれも何も書かずに終わる（agy は自分の許可の判定へ進む。`{}` を書くとツールが拒否される）。
 * 引数は hooks.json の同じ handler の `timeout`（秒。待つ上限の設定から決まる。paradisAntigravityApproval.ts）。
 * 1. `register` で待ってよいかを聞く（`limit` に `timeout` を添える。`wait:<id>` 以外の返事なら終わる）
 * 2. 同じ本文を `/agent-hook?event=PermissionRequest` へ流す（ペインの状態・カード・通知は Claude Code の許可と同じ経路）。
 *    流せなければカードが出ないので、`wait` へ進まずに終わる（`wait` の来ない待ちは帳簿が猶予の後に捨てる）。
 *    受け口は送り主を確かめてから返すので、上限は 10 秒にする（帳簿の `wait` を待つ猶予 15 秒より短く、
 *    3 + 10 + `wait`（`timeout` - 20）+ 拒否の 3 で hooks.json の `timeout` にも収まる）
 * 3. `wait` の長いポーリングで答えを待つ（受け口の返事は `allow` / `deny` / `none`。受け口は `timeout` - 30 秒より長く待たない）
 * 4. 拒否したら `/agent-hook?event=PermissionDenied` を流してカードを閉じる
 */
export function paradisGetAntigravityApprovalScriptContent(): string {
	const portFile = `"$${PARADIS_MCP_PORT_FILE_ENV_VAR}"`;
	const denyOutput = JSON.stringify({ decision: 'deny', reason: PARADIS_ANTIGRAVITY_APPROVAL_DENY_REASON });
	return [
		'#!/bin/sh',
		`# Para Code Antigravity CLI approval hook v${PARADIS_ANTIGRAVITY_APPROVAL_SCRIPT_VERSION}`,
		'# Auto-generated by Para Code (paradisAgentHooksSetup.ts); regenerated on startup.',
		'# Runs on the Antigravity CLI PreToolUse of tools that may ask for permission. While the',
		'# Para Code mobile app is watching this pane, Para Code holds the tool call until the',
		'# person answers on the phone or the PC card, and this script prints the decision.',
		'# Every other path prints nothing, so Antigravity CLI keeps its own permission prompt',
		'# (printing {} would deny the tool call).',
		'',
		`if [ -z "\${${PARADIS_PANE_TOKEN_ENV_VAR}:-}" ] || [ -z "\${${PARADIS_MCP_PORT_FILE_ENV_VAR}:-}" ] || [ ! -f ${portFile} ]; then`,
		'  cat >/dev/null 2>&1 || true',
		'  exit 0',
		'fi',
		'',
		...paradisPortReadLines(portFile),
		'if [ -z "$PORT" ]; then',
		'  cat >/dev/null 2>&1 || true',
		'  exit 0',
		'fi',
		'',
		'umask 077',
		'INPUT_FILE=$(mktemp "${TMPDIR:-/tmp}/para-code-approval.XXXXXX" 2>/dev/null) || {',
		'  cat >/dev/null 2>&1 || true',
		'  exit 0',
		'}',
		'trap \'rm -f "$INPUT_FILE"\' 0',
		'trap \'exit 0\' 1 2 15',
		`if ! head -c ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES + 1} >"$INPUT_FILE" 2>/dev/null; then`,
		'  cat >/dev/null 2>&1 || true',
		'  exit 0',
		'fi',
		'first_word() { FIRST_WORD=${1:-}; }',
		'first_word $({ wc -c <"$INPUT_FILE"; } 2>/dev/null)',
		'case "$FIRST_WORD" in',
		'  ""|*[!0-9]*) cat >/dev/null 2>&1; exit 0 ;;',
		'esac',
		'# Too large to hold: drain the rest and leave the decision to Antigravity CLI.',
		`if [ "$FIRST_WORD" -gt ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES} ]; then`,
		'  cat >/dev/null 2>&1 || true',
		'  exit 0',
		'fi',
		'',
		'BASE="http://127.0.0.1:$PORT"',
		'# The pane token goes in an Authorization header read from stdin (curl --config -),',
		'# never on the command line where other processes could read it with ps.',
		'hook_auth() {',
		`  printf 'header = "Authorization: Bearer %s"\\n' "$${PARADIS_PANE_TOKEN_ENV_VAR}"`,
		'}',
		'post_body() {',
		'  hook_auth | curl -sf -m "$1" --config - -X POST -H "Content-Type: application/json" --data-binary @"$INPUT_FILE" "$2" 2>/dev/null',
		'}',
		'# $1 is the hook timeout from hooks.json (seconds). Para Code never holds longer than it allows.',
		'LIMIT=${1:-}',
		'case "$LIMIT" in',
		'  ""|*[!0-9]*) exit 0 ;;',
		'esac',
		`if [ "$LIMIT" -le ${PARADIS_ANTIGRAVITY_APPROVAL_CURL_BELOW_HOOK_TIMEOUT_SECONDS} ] || [ "$LIMIT" -gt 100000 ]; then`,
		'  exit 0',
		'fi',
		`WAIT_SECONDS=$((LIMIT - ${PARADIS_ANTIGRAVITY_APPROVAL_CURL_BELOW_HOOK_TIMEOUT_SECONDS}))`,
		`REPLY=$(post_body 3 "$BASE${PARADIS_ANTIGRAVITY_APPROVAL_HTTP_PREFIX}register?limit=$LIMIT") || REPLY=`,
		'case "$REPLY" in',
		`  ${PARADIS_ANTIGRAVITY_APPROVAL_WAIT_PREFIX}*) ID=\${REPLY#${PARADIS_ANTIGRAVITY_APPROVAL_WAIT_PREFIX}} ;;`,
		'  *) exit 0 ;;',
		'esac',
		'case "$ID" in',
		'  ""|*[!0-9a-f]*) exit 0 ;;',
		'esac',
		'# pid ($$ = this script) lets Para Code tell the pane agent from agents nested inside it.',
		'# No card without the PermissionRequest: do not wait (Para Code drops the hold), leave it to the TUI.',
		'# Para Code checks the caller before it answers, so allow more than 3 seconds (all the posts and the',
		'# wait still end before the hook timeout).',
		'post_body 10 "$BASE/agent-hook?event=PermissionRequest&pid=$$" >/dev/null || exit 0',
		`DECISION=$(hook_auth | curl -s -m "$WAIT_SECONDS" --config - -X POST "$BASE${PARADIS_ANTIGRAVITY_APPROVAL_HTTP_PREFIX}wait?id=$ID" 2>/dev/null) || DECISION=`,
		'case "$DECISION" in',
		'  allow)',
		`    printf '%s\\n' '${JSON.stringify({ decision: 'allow' })}'`,
		'    ;;',
		'  deny)',
		'    post_body 3 "$BASE/agent-hook?event=PermissionDenied&pid=$$" >/dev/null || true',
		`    printf '%s\\n' '${denyOutput}'`,
		'    ;;',
		'esac',
		'exit 0',
		'',
	].join('\n');
}

/**
 * notify.ps1 の内容を生成する (全行ASCII、Windows用)。役割・防御方針は notify.sh と同一:
 * - Para Code のターミナル外 (env なし) でもstdinを読み切ってからexit 0
 * - イベント名は stdin JSON (Claude Code / Codex 新hooks) の `hook_event_name`、
 *   または argv[1] (Codex legacy notify) の `type` から取得。パース失敗は黙って捨てる
 * - POST の失敗が hook 全体を fail させないよう try/catch で必ず正常終了する
 */
export function paradisGetNotifyScriptContentPs1(): string {
	return [
		`# Para Code agent notification hook schema v${PARADIS_AGENT_HOOK_SCHEMA_VERSION} (PowerShell)`,
		'# Auto-generated by Para Code (paradisAgentHooksSetup.ts); regenerated on startup.',
		'# Forwards Claude Code / Codex hook events to the Para Code shared process',
		'# (POST /agent-hook). Outside Para Code terminals stdin is drained and discarded.',
		'param([string]$HookArg)',
		'$ErrorActionPreference = \'SilentlyContinue\'',
		'function Drain-StandardInput {',
		'  if ($HookArg) { return }',
		'  try {',
		'    $stream = [Console]::OpenStandardInput()',
		'    $buffer = New-Object byte[] 8192',
		'    while ($stream.Read($buffer, 0, $buffer.Length) -gt 0) { }',
		'  } catch { }',
		'}',
		'function Read-BoundedStandardInput {',
		`  $captureLimit = ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES + 1}`,
		'  $stream = [Console]::OpenStandardInput()',
		'  $buffer = New-Object byte[] 8192',
		'  $captured = New-Object System.IO.MemoryStream',
		'  try {',
		'    while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {',
		'      $remaining = $captureLimit - [int]$captured.Length',
		'      if ($remaining -gt 0) {',
		'        $captured.Write($buffer, 0, [Math]::Min($read, $remaining))',
		'      }',
		'    }',
		'    $result = $captured.ToArray()',
		'    return ,$result',
		'  } finally {',
		'    $captured.Dispose()',
		'  }',
		'}',
		`if (-not $env:${PARADIS_PANE_TOKEN_ENV_VAR} -or -not $env:${PARADIS_MCP_PORT_FILE_ENV_VAR}) {`,
		'  Drain-StandardInput',
		'  exit 0',
		'}',
		'',
		'# Keep hooks that could not reach Para Code (it is restarting or not running) so they',
		'# can be replayed once it is back. Only a hash of the pane token is written to disk.',
		'function Save-SpooledHook {',
		`  if (@(${PARADIS_AGENT_HOOK_SPOOL_SKIPPED_EVENTS.map(event => `'${event}'`).join(', ')}) -contains $eventName) { return }`,
		'  try {',
		`    $spoolDir = Join-Path (Split-Path -Parent $env:${PARADIS_MCP_PORT_FILE_ENV_VAR}) '${PARADIS_AGENT_HOOK_SPOOL_DIR_NAME}'`,
		'    $sha = [System.Security.Cryptography.SHA256]::Create()',
		`    $hash = -join ($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($env:${PARADIS_PANE_TOKEN_ENV_VAR})) | ForEach-Object { $_.ToString('x2') })`,
		'    $sha.Dispose()',
		'    New-Item -ItemType Directory -Force -Path $spoolDir | Out-Null',
		'    $spoolFile = Join-Path $spoolDir "pane-$hash.jsonl"',
		'    if (-not (Test-Path -LiteralPath $spoolFile)) {',
		`      if (@(Get-ChildItem -LiteralPath $spoolDir -File).Count -ge ${PARADIS_AGENT_HOOK_SPOOL_MAX_FILES}) { return }`,
		'      $spoolSize = 0',
		'    } else {',
		'      $spoolSize = (Get-Item -LiteralPath $spoolFile).Length',
		'    }',
		'    # Keep only the fields needed to tell the state: no prompt text and no tool input.',
		'    $payload = [ordered]@{ hook_event_name = $eventName }',
		'    try {',
		'      $parsed = $inputJson | ConvertFrom-Json',
		'      foreach ($key in @(\'session_id\', \'transcript_path\', \'cwd\', \'tool_name\')) {',
		'        $value = $parsed.$key',
		'        if ($value -is [string] -and $value.Length -le 4096) { $payload[$key] = $value }',
		'      }',
		'      # Antigravity CLI writes camelCase keys; keep them under the same names as the other agents.',
		'      foreach ($pair in @(@(\'session_id\', \'conversationId\'), @(\'transcript_path\', \'transcriptPath\'))) {',
		'        $value = $parsed.($pair[1])',
		'        if (-not $payload.Contains($pair[0]) -and $value -is [string] -and $value.Length -le 4096) { $payload[$pair[0]] = $value }',
		'      }',
		'      if ($parsed.message -is [string] -and $parsed.message -match \'permission\') { $payload[\'message\'] = \'permission\' }',
		'      if ($parsed.notification_type -is [string] -and $parsed.notification_type -cmatch \'^[a-z_]{1,64}$\') { $payload[\'notification_type\'] = $parsed.notification_type }',
		'    } catch { }',
		'    $record = [ordered]@{ v = 1; id = $hookId; event = $eventName; t = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); payload = $payload }',
		'    $line = ($record | ConvertTo-Json -Compress -Depth 4) + "`n"',
		`    if ($spoolSize + $line.Length -gt ${PARADIS_AGENT_HOOK_SPOOL_MAX_FILE_BYTES}) { return }`,
		'    [System.IO.File]::AppendAllText($spoolFile, $line, (New-Object System.Text.UTF8Encoding($false)))',
		'  } catch { }',
		'}',
		'',
		'# Codex legacy notify passes JSON as argv[1]; hooks pipe JSON via stdin.',
		'[byte[]]$bodyBytes = @()',
		'try {',
		'  if ($HookArg) {',
		'    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($HookArg)',
		'  } else {',
		'    $bodyBytes = Read-BoundedStandardInput',
		'  }',
		'} catch { exit 0 }',
		'$inputJson = [System.Text.Encoding]::UTF8.GetString($bodyBytes)',
		'if (-not $inputJson) { exit 0 }',
		'',
		'# Claude Code and Codex hooks use "hook_event_name"; Antigravity CLI uses "hookEventName"; Codex legacy notify uses "type".',
		'$eventMatch = [regex]::Match($inputJson, \'"hook_event_name"\\s*:\\s*"([^"]*)"\')',
		'if (-not $eventMatch.Success) { $eventMatch = [regex]::Match($inputJson, \'"hookEventName"\\s*:\\s*"([^"]*)"\') }',
		'if (-not $eventMatch.Success) { $eventMatch = [regex]::Match($inputJson, \'"type"\\s*:\\s*"([^"]*)"\') }',
		'# Never guess on parse failure: dropping is safer than a false notification.',
		'if (-not $eventMatch.Success) { exit 0 }',
		'# Keep the query value URL-safe (event names are plain identifiers).',
		'$eventName = $eventMatch.Groups[1].Value -replace \'[^A-Za-z0-9._-]\', \'\'',
		'if (-not $eventName) { exit 0 }',
		'# One ID per hook, so a hook kept after a slow reply is not replayed twice.',
		'$hookId = [guid]::NewGuid().ToString(\'N\')',
		'',
		`$portMatch = [regex]::Match([string](Get-Content -LiteralPath $env:${PARADIS_MCP_PORT_FILE_ENV_VAR} -Raw -ErrorAction SilentlyContinue), '"port"\\s*:\\s*(\\d+)')`,
		'if (-not $portMatch.Success) { Save-SpooledHook; exit 0 }',
		'$port = $portMatch.Groups[1].Value',
		'',
		'# Fire-and-forget; a failed request must never fail the agent hook.',
		'# Body is sent as UTF-8 bytes: Windows PowerShell 5.1 would otherwise encode a',
		'# string body as ISO-8859-1 and corrupt non-ASCII JSON content.',
		'# pid ($PID = this PowerShell process) lets the shared process resolve the',
		'# emitting agent process via the ancestor chain (nested-agent guard, schema v3).',
		'try {',
		'  # The pane token goes in a header, not in the URL.',
		`  $hookUri = "http://127.0.0.1:$port/agent-hook?event=$eventName&pid=$PID&${PARADIS_AGENT_HOOK_ID_PARAM}=$hookId"`,
		`  $hookHeaders = @{ Authorization = "Bearer $($env:${PARADIS_PANE_TOKEN_ENV_VAR})" }`,
		`  if ($bodyBytes.Length -gt ${PARADIS_AGENT_HOOK_MAX_BODY_BYTES}) {`,
		'    Invoke-RestMethod -Method Get -Uri $hookUri -Headers $hookHeaders -TimeoutSec 3 | Out-Null',
		'  } else {',
		`    Invoke-RestMethod -Method Post -Uri $hookUri -Headers $hookHeaders -Body $bodyBytes -ContentType 'application/json' -TimeoutSec 3 | Out-Null`,
		'  }',
		'} catch {',
		'  # Keep it only when Para Code was not reached at all or the pane is not synced yet (503).',
		'  $status = 0',
		'  try { $status = [int]$_.Exception.Response.StatusCode } catch { }',
		'  if ($status -eq 0 -or $status -eq 503) { Save-SpooledHook }',
		'}',
		'exit 0',
		'',
	].join('\r\n');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 当fork管理のhookコマンドかを判定する。notify.sh のパス (マーカー) を含むもの、
 * および旧「Copy Agent Hooks Setup」スニペット由来のcurl 1行コマンド
 * (ポートファイルenvを参照して /agent-hook を叩くもの) を対象とする。
 * ユーザー自身のhook (Superset の notify.sh 等) はここに一致しないため必ず保持される。
 */
function paradisManagedHookSchema(command: unknown): number | undefined {
	if (typeof command !== 'string') {
		return undefined;
	}
	const normalized = command.replace(/\\/g, '/');
	const match = /\/\.para-code\/hooks\/notify-v(\d+)\.(?:sh|ps1)(?:["'\s]|$)/.exec(normalized);
	if (match) {
		return Number(match[1]);
	}
	if (PARADIS_LEGACY_NOTIFY_HOOK_RELATIVE_PATHS.some(path => normalized.includes(`/${path}`))
		|| (normalized.includes(PARADIS_MCP_PORT_FILE_ENV_VAR) && normalized.includes('/agent-hook?pane='))) {
		return 0;
	}
	return undefined;
}

function isParadisManagedHookCommand(command: unknown): boolean {
	return paradisManagedHookSchema(command) !== undefined;
}

function highestParadisManagedHookSchema(hooks: Readonly<Record<string, unknown>>): number | undefined {
	let highest: number | undefined;
	for (const definitions of Object.values(hooks)) {
		if (!Array.isArray(definitions)) {
			continue;
		}
		for (const definition of definitions) {
			if (!isPlainObject(definition) || !Array.isArray(definition.hooks)) {
				continue;
			}
			for (const hook of definition.hooks) {
				const schema = isPlainObject(hook) ? paradisManagedHookSchema(hook.command) : undefined;
				if (schema !== undefined && (highest === undefined || schema > highest)) {
					highest = schema;
				}
			}
		}
	}
	return highest;
}

/**
 * hook定義配列の中で、当fork管理のhookを置き換える (並び順は変えない)。
 *
 * 当fork管理のhookだけから成る定義は、最初の1つを `replacement` に差し替え、2つ目以降は落とす。
 * ユーザーhookと混在する定義からは当fork管理のhookだけを取り除く。`replacement` が無い
 * (もう登録しないイベント) なら差し替えずに落とす。
 *
 * **位置を保つのは Codex の hook の信頼のため。** Codex は信頼した hook を
 * `<hooks.json のパス>:<イベント>:<定義の位置>:<hookの位置>` の鍵で config.toml に記録する。
 * 以前は自hookを毎回いったん全部外して末尾へ付け直していたため、自hookより後ろにユーザーの
 * hook があると、設置し直すたびにその位置がずれて信頼が黙って外れ得た。
 *
 * @returns 新しい定義配列と、`replacement` を既存の位置に置けたか
 */
function replaceManagedHooksInDefinitions(definitions: readonly unknown[], replacement: unknown | undefined): { readonly definitions: unknown[]; readonly placed: boolean } {
	const result: unknown[] = [];
	let placed = false;
	for (const definition of definitions) {
		if (!isPlainObject(definition) || !Array.isArray(definition.hooks)) {
			result.push(definition);
			continue;
		}
		const hooks = definition.hooks as readonly unknown[];
		const filtered = hooks.filter(hook => !(isPlainObject(hook) && isParadisManagedHookCommand(hook.command)));
		if (filtered.length === hooks.length) {
			result.push(definition);
			continue;
		}
		if (filtered.length === 0) {
			if (replacement !== undefined && !placed) {
				result.push(replacement);
				placed = true;
			}
			continue;
		}
		result.push({ ...definition, hooks: filtered });
	}
	return { definitions: result, placed };
}

/**
 * 既存の settings.json / hooks.json (生テキスト) に当fork管理のhook定義を冪等マージし、
 * 新しいJSON文字列を返す。パース不能・ルートがオブジェクトでない場合は undefined
 * (呼び出し側は何も書かない)。既存のユーザーhook・その他の設定キーはすべて保持する。
 * 2回適用しても結果が変わらず、既に置いてある自hookの位置も動かさない
 * (置き場所の規則は {@link replaceManagedHooksInDefinitions})。
 */
export function paradisMergeAgentHooksJson(existingRaw: string | undefined, managedEvents: readonly IParadisManagedHookEvent[], hookCommand?: string): string | undefined {
	let parsed: unknown = {};
	if (existingRaw !== undefined && existingRaw.trim().length > 0) {
		try {
			parsed = JSON.parse(existingRaw);
		} catch {
			return undefined;
		}
	}
	if (!isPlainObject(parsed)) {
		return undefined;
	}
	const hooksValue = parsed.hooks;
	const hooks: Record<string, unknown> = isPlainObject(hooksValue) ? hooksValue : {};
	parsed.hooks = hooks;
	const existingSchema = highestParadisManagedHookSchema(hooks);
	if (existingSchema !== undefined && existingSchema > PARADIS_AGENT_HOOK_SCHEMA_VERSION) {
		return existingRaw;
	}

	// 既に並んでいる自hookはその場で最新の定義へ差し替える。もう登録しないイベント
	// (旧スニペットの PreToolUse 等) に残った自hookは取り除く。
	for (const eventName of Object.keys(hooks)) {
		const current = hooks[eventName];
		if (!Array.isArray(current)) {
			continue;
		}
		const event = managedEvents.find(e => e.eventName === eventName);
		const replacement = event !== undefined ? paradisManagedHookDefinition(event, hookCommand) : undefined;
		const { definitions, placed } = replaceManagedHooksInDefinitions(current, replacement);
		if (replacement !== undefined && !placed && !event?.retainOnly) {
			// まだ置いていないイベントは末尾へ足す (ユーザーhookの位置は動かない)
			definitions.push(replacement);
		}
		if (definitions.length === 0 && current.length > 0 && event === undefined) {
			delete hooks[eventName];
		} else {
			hooks[eventName] = definitions;
		}
	}

	// イベント自体がまだ無い管理対象イベントを足す。
	for (const event of managedEvents) {
		if (!event.retainOnly && !Array.isArray(hooks[event.eventName])) {
			hooks[event.eventName] = [paradisManagedHookDefinition(event, hookCommand)];
		}
	}

	return JSON.stringify(parsed, undefined, 2);
}

/** Antigravity CLI の名前付きの hook の中で、当fork管理のhookの最も新しいスキーマ（無ければ undefined）。 */
function highestManagedSchemaInAntigravityHook(namedHook: unknown): number | undefined {
	if (!isPlainObject(namedHook)) {
		return undefined;
	}
	let highest: number | undefined;
	const note = (handler: unknown) => {
		const schema = isPlainObject(handler) ? paradisManagedHookSchema(handler.command) : undefined;
		if (schema !== undefined && (highest === undefined || schema > highest)) {
			highest = schema;
		}
	};
	for (const handlers of Object.values(namedHook)) {
		if (!Array.isArray(handlers)) {
			continue;
		}
		for (const handler of handlers) {
			// PreToolUse・PostToolUse は `{ matcher, hooks: [...] }` で包み、ほかはハンドラをそのまま並べる
			if (isPlainObject(handler) && Array.isArray(handler.hooks)) {
				handler.hooks.forEach(note);
			} else {
				note(handler);
			}
		}
	}
	return highest;
}

/**
 * Antigravity CLI の hooks.json（最上位に名前付きの hook を並べる）に、名前付きの hook `para-code` を冪等に置いた
 * JSON 文字列を返す。他の名前の hook・その他のキーは残す。パース不能・ルートがオブジェクトでない場合は undefined
 * （呼び出し側は何も書かない）。
 *
 * 置き換えるのは `para-code` が当fork管理のhookだけから成るときか、まだ無いときだけ。同じ名前で利用者が書いた hook
 * （当fork管理のコマンドを含まない）と、新しい版の Para Code が置いた hook には触らない。利用者が付けた
 * `"enabled": false` は残す（agy の `/hooks` で止めたものを起動のたびに戻さない）。
 */
export function paradisMergeAntigravityHooksJson(existingRaw: string | undefined, hookCommand: string = paradisManagedAgentHookCommand()): string | undefined {
	let parsed: unknown = {};
	if (existingRaw !== undefined && existingRaw.trim().length > 0) {
		try {
			parsed = JSON.parse(existingRaw);
		} catch {
			return undefined;
		}
	}
	if (!isPlainObject(parsed)) {
		return undefined;
	}
	const current = parsed[PARADIS_ANTIGRAVITY_HOOK_NAME];
	if (current !== undefined) {
		const schema = highestManagedSchemaInAntigravityHook(current);
		if (schema === undefined || schema > PARADIS_AGENT_HOOK_SCHEMA_VERSION) {
			return existingRaw;
		}
	}
	const enabled = isPlainObject(current) && typeof current.enabled === 'boolean' ? current.enabled : undefined;
	const next = { ...(enabled !== undefined ? { enabled } : {}), ...paradisAntigravityHookDefinition(hookCommand) };
	if (existingRaw !== undefined && JSON.stringify(current) === JSON.stringify(next)) {
		return existingRaw;
	}
	parsed[PARADIS_ANTIGRAVITY_HOOK_NAME] = next;
	return JSON.stringify(parsed, undefined, 2);
}

/**
 * Antigravity CLI の hooks.json から、Para Code の hook を外した JSON 文字列を返す。通知の名前付きの hook `para-code` は、
 * 当fork管理のhookを含むときに丸ごと外す。許可の名前付きの hook `para-code-approval` は、Para Code の許可のスクリプトを
 * 呼ぶ handler だけを外し、利用者が同じ名前に書いた handler は残す（handler が残らないときだけ名前ごと外す）。
 * 外すものが無ければ受け取ったものをそのまま返す。パース不能なら undefined。
 */
export function paradisRemoveAntigravityHooksJson(existingRaw: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(existingRaw);
	} catch {
		return undefined;
	}
	if (!isPlainObject(parsed)) {
		return undefined;
	}
	const notify = highestManagedSchemaInAntigravityHook(parsed[PARADIS_ANTIGRAVITY_HOOK_NAME]) !== undefined;
	const approval = antigravityApprovalHandlerVersions(parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME]).some(version => version !== undefined);
	if (!notify && !approval) {
		return existingRaw;
	}
	if (notify) {
		delete parsed[PARADIS_ANTIGRAVITY_HOOK_NAME];
	}
	if (approval) {
		const remaining = withoutAntigravityApprovalHandlers(parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME]);
		if (remaining === undefined) {
			delete parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME];
		} else {
			parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME] = remaining;
		}
	}
	return JSON.stringify(parsed, undefined, 2);
}

/**
 * Antigravity CLI の許可の名前付きの hook の handler ごとの、Para Code の許可のスクリプトの版（Para Code の handler でなければ
 * undefined）。グループ（`{ matcher, hooks: [...] }`）の中の handler と、グループを挟まずに置いた handler の両方を数える。
 */
function antigravityApprovalHandlerVersions(namedHook: unknown): (number | undefined)[] {
	const versions: (number | undefined)[] = [];
	if (!isPlainObject(namedHook)) {
		return versions;
	}
	for (const groups of Object.values(namedHook)) {
		for (const group of Array.isArray(groups) ? groups : []) {
			for (const handler of isPlainObject(group) && Array.isArray(group.hooks) ? group.hooks : [group]) {
				versions.push(isPlainObject(handler) ? paradisAntigravityApprovalScriptVersion(handler.command) : undefined);
			}
		}
	}
	return versions;
}

/**
 * Antigravity CLI の許可の名前付きの hook から、Para Code の許可のスクリプトを呼ぶ handler を外したもの。空になったグループと
 * イベントは落とす。handler が 1 つも残らなければ undefined（`enabled` などイベント以外の値は数えない）。
 */
function withoutAntigravityApprovalHandlers(namedHook: unknown): Record<string, unknown> | undefined {
	if (!isPlainObject(namedHook)) {
		return undefined;
	}
	const isManaged = (handler: unknown) => isPlainObject(handler) && paradisAntigravityApprovalScriptVersion(handler.command) !== undefined;
	const result: Record<string, unknown> = {};
	let handlers = 0;
	for (const [key, groups] of Object.entries(namedHook)) {
		if (!Array.isArray(groups)) {
			result[key] = groups;
			continue;
		}
		const kept: unknown[] = [];
		for (const group of groups) {
			if (isPlainObject(group) && Array.isArray(group.hooks)) {
				const hooks = group.hooks.filter(handler => !isManaged(handler));
				if (hooks.length > 0) {
					kept.push({ ...group, hooks });
					handlers += hooks.length;
				}
			} else if (!isManaged(group)) {
				kept.push(group);
				handlers++;
			}
		}
		if (kept.length > 0) {
			result[key] = kept;
		}
	}
	return handlers > 0 ? result : undefined;
}

/**
 * Antigravity CLI の hooks.json に、許可を待つ名前付きの hook（`para-code-approval`）を冪等に置いた JSON 文字列を返す
 * （paradisAntigravityApproval.ts）。置き換えるのは、まだ無いときか、すべての handler が Para Code の許可のスクリプトの
 * 今の版以下を呼ぶものだけから成るときだけ。利用者が同じ名前に書いた handler が 1 つでもあるときと、新しい版の Para Code が
 * 置いた hook には触らない。利用者が付けた `"enabled": false` は残す。パース不能・ルートがオブジェクトでなければ undefined。
 * `waitMs` は待つ上限（hooks.json の `timeout` がこれで決まる。設定を変えたら置き直す）。
 */
export function paradisMergeAntigravityApprovalHookJson(existingRaw: string, waitMs: number = paradisAntigravityApprovalWaitMs(undefined)): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(existingRaw);
	} catch {
		return undefined;
	}
	if (!isPlainObject(parsed)) {
		return undefined;
	}
	const current = parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME];
	if (current !== undefined) {
		const versions = antigravityApprovalHandlerVersions(current);
		if (versions.length === 0 || versions.some(version => version === undefined || version > PARADIS_ANTIGRAVITY_APPROVAL_SCRIPT_VERSION)) {
			return existingRaw;
		}
	}
	const enabled = isPlainObject(current) && typeof current.enabled === 'boolean' ? current.enabled : undefined;
	const next = { ...(enabled !== undefined ? { enabled } : {}), ...paradisAntigravityApprovalHookDefinition(waitMs) };
	if (JSON.stringify(current) === JSON.stringify(next)) {
		return existingRaw;
	}
	parsed[PARADIS_ANTIGRAVITY_APPROVAL_HOOK_NAME] = next;
	return JSON.stringify(parsed, undefined, 2);
}

/** Antigravity CLI の全体の hooks.json（`~/.gemini/config/hooks.json`）。 */
export function paradisAntigravityHooksPath(): string {
	return join(homedir(), PARADIS_ANTIGRAVITY_CONFIG_RELATIVE_DIR, 'hooks.json');
}

/**
 * Antigravity CLI の hooks.json に Para Code の hook を置く。置くのは、agy が全体の設定のフォルダ
 * （`~/.gemini/config`。agy が初めて起動したときに作る）を作っているときだけ（agy を使わない人のホームに作らない）。
 * 失敗しても例外は投げない。
 */
export async function paradisMergeAntigravityHooksFile(filePath: string, logService: ILogService | undefined, hookCommand?: string, io: IParadisAgentHooksFileIO = defaultAgentHooksFileIO, approvalWaitMs: number = paradisAntigravityApprovalWaitMs(undefined)): Promise<void> {
	if (!await (io.isDirectory ?? isExistingDirectory)(dirname(filePath))) {
		return;
	}
	await updateAgentHooksFile(filePath, 'merge', existingRaw => {
		const merged = paradisMergeAntigravityHooksJson(existingRaw, hookCommand);
		// 許可を待つ hook は手元の POSIX だけ（スクリプトは sh。Windows の hookCommand は PowerShell）
		const withApproval = merged !== undefined && hookCommand === undefined && process.platform !== 'win32' ? paradisMergeAntigravityApprovalHookJson(merged, approvalWaitMs) : merged;
		return withApproval === undefined ? { kind: 'unparseable' } : { kind: 'content', content: withApproval };
	}, logService, io);
}

/** Antigravity CLI の hooks.json から Para Code の hook を外す。ファイルが無ければ何もしない。 */
export async function paradisRemoveAntigravityHooksFile(filePath: string, logService: ILogService | undefined, io: IParadisAgentHooksFileIO = defaultAgentHooksFileIO): Promise<void> {
	await updateAgentHooksFile(filePath, 'remove', existingRaw => {
		if (existingRaw === undefined || existingRaw.trim().length === 0) {
			return { kind: 'unchanged' };
		}
		const removed = paradisRemoveAntigravityHooksJson(existingRaw);
		return removed === undefined ? { kind: 'unparseable' } : { kind: 'content', content: removed };
	}, logService, io);
}

/** notify.sh (POSIX) / notify.ps1 (Windows) と、Antigravity CLI の許可のスクリプト (POSIX) を冪等生成する。 */
async function installNotifyScript(logService: ILogService): Promise<void> {
	const isWindows = process.platform === 'win32';
	await installHookScript(logService, join(homedir(), isWindows ? PARADIS_NOTIFY_HOOK_RELATIVE_PATH_PS1 : PARADIS_NOTIFY_HOOK_RELATIVE_PATH),
		isWindows ? paradisGetNotifyScriptContentPs1() : paradisGetNotifyScriptContent(), 'notify');
	// Antigravity CLI の許可を待つスクリプト（POSIX の sh だけ。Windows はまだ置かない）
	if (!isWindows) {
		await installHookScript(logService, join(homedir(), PARADIS_ANTIGRAVITY_APPROVAL_SCRIPT_RELATIVE_PATH), paradisGetAntigravityApprovalScriptContent(), 'Antigravity CLI approval');
	}
}

/** hook のスクリプトを冪等に置く (内容一致なら実行権の確認のみ)。失敗しても例外は投げない。 */
async function installHookScript(logService: ILogService, scriptPath: string, content: string, label: string): Promise<void> {
	try {
		let existing: string | undefined;
		try {
			existing = await fs.readFile(scriptPath, 'utf8');
		} catch {
			existing = undefined;
		}
		if (existing === content) {
			try {
				await fs.chmod(scriptPath, 0o755);
			} catch {
				// 実行権の再付与はベストエフォート
			}
			return;
		}
		await fs.mkdir(dirname(scriptPath), { recursive: true });
		await fs.writeFile(scriptPath, content, { mode: 0o755 });
		// writeFile の mode は新規作成時のみ有効なため、既存ファイル上書き時に備えて明示 chmod する
		await fs.chmod(scriptPath, 0o755);
		logService.info(`[ParadisAgentHooks] Installed ${label} hook script: ${scriptPath}`);
	} catch (error) {
		logService.warn(`[ParadisAgentHooks] Failed to install ${label} hook script`, error);
	}
}

export interface IParadisAgentHooksFileIO {
	readFile(filePath: string): Promise<string | undefined>;
	writeFileIfUnchanged(filePath: string, expected: string | undefined, content: string): boolean;
	mkdir(directory: string): Promise<void>;
	/** フォルダがあるか（Antigravity CLI の設定のフォルダを確かめる）。省略すると実物を見る。 */
	isDirectory?(directory: string): Promise<boolean>;
}

async function isExistingDirectory(directory: string): Promise<boolean> {
	try {
		return (await fs.stat(directory)).isDirectory();
	} catch {
		return false;
	}
}

/**
 * 無いときだけ undefined（無い扱い）にする。読めない（権限・Windows のロック等）のを無いと取り違えると、
 * 利用者の設定を hook だけの中身で、控えも取らずに上書きしてしまう。読めないときは投げて、今回は見送る。
 */
function isFileNotFound(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

const defaultAgentHooksFileIO: IParadisAgentHooksFileIO = {
	async readFile(filePath) {
		try {
			return await fs.readFile(filePath, 'utf8');
		} catch (error) {
			if (isFileNotFound(error)) {
				return undefined;
			}
			throw error;
		}
	},
	writeFileIfUnchanged(filePath, expected, content) {
		let current: string | undefined;
		try {
			// eslint-disable-next-line local/code-no-sync-fs -- Compare-and-write: the re-read, the compare and the write below must happen without yielding, so Para Code never writes an older snapshot over a newer one.
			current = readFileSync(filePath, 'utf8');
		} catch (error) {
			if (!isFileNotFound(error)) {
				throw error;
			}
			current = undefined;
		}
		if (current !== expected) {
			return false;
		}
		// 比較後にイベントループへ制御を返さず直ちに保存し、外部writerとの競合窓を
		// 最小化する。非協調プロセスとの完全なCASは通常ファイルAPIでは不可能だが、
		// 少なくともPara Code自身が非同期処理を挟んで古い内容を書くことはない。
		// 利用者の設定なので、書き換える前の中身を1つだけ隣へ控える（マージの不具合で壊したときに戻せる）。
		// 控えは保険なので、写せなくても書き換えは止めない。
		if (current !== undefined) {
			try {
				// hook の設定ファイルは Para Code が繰り返し書き換えるので、最初の中身も残す
				paradisWriteRollingBackupSync(filePath, { keepOriginal: true });
			} catch {
				// 控えの場所が symlink・書き込めない など
			}
		}
		// 読む側が書きかけの中身を見ないよう、一時ファイル経由で差し替える。
		paradisWriteFileAtomicSync(filePath, content);
		return true;
	},
	async mkdir(directory) {
		await fs.mkdir(directory, { recursive: true });
	},
};

/**
 * 当fork管理のhookだけを取り除いたJSON文字列を返す。ユーザーのhook・その他の設定キーは残す。
 *
 * 自hookが1つも無ければ受け取ったものをそのまま返す（書き込みを起こさない）。パース不能・
 * ルートがオブジェクトでない場合は undefined（呼び出し側は何も書かない）。
 */
export function paradisRemoveAgentHooksJson(existingRaw: string): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(existingRaw);
	} catch {
		return undefined;
	}
	if (!isPlainObject(parsed)) {
		return undefined;
	}
	const hooks = parsed.hooks;
	if (!isPlainObject(hooks) || highestParadisManagedHookSchema(hooks) === undefined) {
		return existingRaw;
	}
	for (const eventName of Object.keys(hooks)) {
		const current = hooks[eventName];
		if (!Array.isArray(current)) {
			continue;
		}
		const { definitions } = replaceManagedHooksInDefinitions(current, undefined);
		if (definitions.length === 0 && current.length > 0) {
			delete hooks[eventName];
		} else {
			hooks[eventName] = definitions;
		}
	}
	return JSON.stringify(parsed, undefined, 2);
}

type ParadisAgentHooksFileUpdate =
	| { readonly kind: 'content'; readonly content: string }
	| { readonly kind: 'unchanged' }
	| { readonly kind: 'unparseable' };

/**
 * 設定ファイル1つ分の書き換え。書き込み直前に再読込し、外部更新が入っていれば最新内容から
 * 作り直す。上限内に安定しなければユーザーファイルを優先して書き込みを見送る。
 * 失敗しても例外は投げない。
 *
 * @param operation ログと診断の名前（'merge' は既存の診断名を変えないため）
 */
async function updateAgentHooksFile(filePath: string, operation: 'merge' | 'remove', update: (existingRaw: string | undefined) => ParadisAgentHooksFileUpdate, logService: ILogService | undefined, io: IParadisAgentHooksFileIO): Promise<void> {
	try {
		if (operation === 'merge') {
			await io.mkdir(dirname(filePath));
		}
		for (let attempt = 0; attempt < 3; attempt++) {
			const existingRaw = await io.readFile(filePath);
			const result = update(existingRaw);
			if (result.kind === 'unchanged') {
				return;
			}
			if (result.kind === 'unparseable') {
				logService?.warn(`[ParadisAgentHooks] Could not parse ${filePath}; skipping hook ${operation} (user file left untouched)`);
				// ここで見送ると hook が1つも設置されず、エージェントの状態表示・通知・モバイルの
				// 応答性がまとめて静かに縮退する。ログしか残らないと後から原因に到達できないので
				// 記録する（ファイルパスや中身は載せない）。
				reportParadisDiagnosticError('owned', 'agent-hooks', `${operation}-unparseable`, new Error('Managed hook file could not be parsed'), {
					phase: 'setup',
					safe_target: basename(filePath),
				});
				return;
			}
			// 手を付けずに受け取ったものを返した（新しい版の hook がある・外す hook が無い）なら書かない。
			// 下の末尾改行の付け足しを通すと、改行で終わるファイルでは中身が1文字ずれて書き込みが起き、
			// その書き込みを watch が拾って再実行し、改行が増え続ける。
			if (result.content === existingRaw) {
				return;
			}
			// 既存ファイルの末尾改行は維持する (余計な毎回書き込みを防ぐ)
			const content = existingRaw !== undefined && existingRaw.endsWith('\n') ? `${result.content}\n` : result.content;
			if (content === existingRaw) {
				return; // 既に最新
			}
			// read→write間にユーザーや別ツールが保存していれば、古いスナップショットで
			// 上書きせず、最新内容を起点に作り直す。
			if (!io.writeFileIfUnchanged(filePath, existingRaw, content)) {
				continue;
			}
			logService?.info(operation === 'merge' ? `[ParadisAgentHooks] Updated agent hooks in ${filePath}` : `[ParadisAgentHooks] Removed Para Code agent hooks from ${filePath}`);
			return;
		}
		logService?.warn(`[ParadisAgentHooks] ${filePath} kept changing during hook ${operation}; skipped update to preserve external changes`);
		reportParadisDiagnosticError('owned', 'agent-hooks', `${operation}-contended`, new Error(`Managed hook file kept changing during ${operation}`), {
			phase: 'setup',
			safe_target: basename(filePath),
			attempt: 3,
		});
	} catch (error) {
		logService?.warn(`[ParadisAgentHooks] Failed to update ${filePath}`, error);
		// error は fs のエラーで、message に絶対パスを含む（EACCES: ... open '/Users/.../settings.json'）。
		// ホームディレクトリは送信前のサニタイズで ~ に置換されるが、それ以上の詳細は載せない。
		reportParadisDiagnosticError('owned', 'agent-hooks', `${operation}-failed`, error, {
			phase: 'setup',
			safe_target: basename(filePath),
		});
	}
}

/**
 * 設定ファイル1つ分の冪等マージ + 書き込み。書き込み直前に再読込し、外部更新が
 * 入っていれば最新内容からマージし直す。上限内に安定しなければユーザーファイルを
 * 優先して書き込みを見送る。失敗しても例外は投げない。
 */
export async function paradisMergeAgentHooksFile(filePath: string, managedEvents: readonly IParadisManagedHookEvent[], logService: ILogService | undefined, hookCommand?: string, io: IParadisAgentHooksFileIO = defaultAgentHooksFileIO): Promise<void> {
	await updateAgentHooksFile(filePath, 'merge', existingRaw => {
		const merged = paradisMergeAgentHooksJson(existingRaw, managedEvents, hookCommand);
		return merged === undefined ? { kind: 'unparseable' } : { kind: 'content', content: merged };
	}, logService, io);
}

/**
 * 設定ファイル1つ分から当fork管理のhookだけを取り外す。ファイルが無ければ何もしない
 * （取り外すために作ることはしない）。失敗しても例外は投げない。
 */
export async function paradisRemoveAgentHooksFile(filePath: string, logService: ILogService | undefined, io: IParadisAgentHooksFileIO = defaultAgentHooksFileIO): Promise<void> {
	await updateAgentHooksFile(filePath, 'remove', existingRaw => {
		if (existingRaw === undefined || existingRaw.trim().length === 0) {
			return { kind: 'unchanged' };
		}
		const removed = paradisRemoveAgentHooksJson(existingRaw);
		return removed === undefined ? { kind: 'unparseable' } : { kind: 'content', content: removed };
	}, logService, io);
}

/**
 * Claude Code の settings.json・Codex の hooks.json・Antigravity CLI の hooks.json から、当fork管理のhookを取り外す。
 * 設置先の解決は自動設置と同じ（$CLAUDE_CONFIG_DIR / $CODEX_HOME を尊重する）。
 * notify スクリプト自体は消さない: 同じ PC の別の Para Code がまだ使っていることがある。
 */
export async function paradisRemoveAgentHooks(logService: ILogService | undefined, paths: { readonly claudeSettingsPath?: string; readonly codexHooksPath?: string; readonly antigravityHooksPath?: string } = {}): Promise<void> {
	await paradisRemoveAgentHooksFile(paths.claudeSettingsPath ?? join(paradisClaudeConfigDir(), 'settings.json'), logService);
	// 設置先を固定して呼ばれた（テスト）ときは、固定されていない Antigravity CLI の実物のファイルに触らない
	const antigravityHooksPath = paths.antigravityHooksPath ?? (paths.claudeSettingsPath === undefined && paths.codexHooksPath === undefined ? paradisAntigravityHooksPath() : undefined);
	if (antigravityHooksPath !== undefined) {
		await paradisRemoveAntigravityHooksFile(antigravityHooksPath, logService);
	}
	// Codex はアカウントごとのホーム（~/.codex-2 等）にも設置しているので、全部から外す。ログアウトした
	// ホームにも前に置いた hook が残るので、ログインの有無を問わず候補全部を見る（外すだけなので安全）。
	const codexHooksPaths = paths.codexHooksPath !== undefined ? [paths.codexHooksPath] : paradisCodexHomeCandidates().map(home => join(home, 'hooks.json'));
	for (const codexHooksPath of codexHooksPaths) {
		await paradisRemoveAgentHooksFile(codexHooksPath, logService);
	}
}

/**
 * hook を置く Codex の hooks.json すべて。既定のホームと、ログイン済みのアカウント用ホーム。
 * アカウントを切り替えると Codex は `CODEX_HOME=~/.codex-2` の hooks.json を読むので、
 * 既定のホームにだけ置くと切替後の Codex から状態が届かなくなる。
 */
function paradisCodexHooksPaths(): string[] {
	return paradisCodexConfigHomes().map(home => join(home, 'hooks.json'));
}

/**
 * activity追加hookとMessageDisplayはClaude Code 2.1.207でpayloadを一括確認した。
 * 旧版の settings.json は未知のhookキーを拒否し得るため、バージョンを確認できない場合も
 * 安全側に倒して登録しない。判定は起動を妨げない短いベストエフォートとする。
 */
export function paradisSupportsClaudeActivityHooks(versionOutput: string): boolean {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 207)));
}

/** PostModelSwitch hook（Claude Code 2.1.251 で追加）を受け付ける版か。 */
export function paradisSupportsClaudeModelSwitchHook(versionOutput: string): boolean {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 251)));
}

/** Elicitation / ElicitationResult hook（Claude Code 2.1.63 で追加）を受け付ける版か。 */
export function paradisSupportsClaudeElicitationHooks(versionOutput: string): boolean {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 63)));
}

/** Interrupt hook（Claude Code 2.1.335 で追加）を受け付ける版か。 */
export function paradisSupportsClaudeInterruptHook(versionOutput: string): boolean {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 335)));
}

export function paradisSupportsClaudeMessageDisplay(versionOutput: string): boolean {
	const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 205)));
}

/**
 * Claude Code の settings.json に置くイベント。版を確かめられたときは、その版が受け付けるものだけ。
 * 確かめられなかったとき（`claude --version` の失敗・確認前）は、版に依るものを「既に置いてあれば残す」に
 * する。外してしまうと、次に確かめられた起動で足し直すまで活動の表示が止まり、起動のたびに設定を書き換える。
 */
export function paradisClaudeManagedHookEvents(versionOutput: string | undefined): IParadisManagedHookEvent[] {
	const versionDependent = [...PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS, PARADIS_CLAUDE_MESSAGE_DISPLAY_HOOK_EVENT, PARADIS_CLAUDE_MODEL_SWITCH_HOOK_EVENT, ...PARADIS_CLAUDE_ELICITATION_HOOK_EVENTS, PARADIS_CLAUDE_INTERRUPT_HOOK_EVENT];
	if (versionOutput === undefined) {
		return [...PARADIS_CLAUDE_HOOK_EVENTS, ...versionDependent.map(event => ({ ...event, retainOnly: true }))];
	}
	return [
		...PARADIS_CLAUDE_HOOK_EVENTS,
		...(paradisSupportsClaudeActivityHooks(versionOutput) ? PARADIS_CLAUDE_ACTIVITY_HOOK_EVENTS : []),
		...(paradisSupportsClaudeMessageDisplay(versionOutput) ? [PARADIS_CLAUDE_MESSAGE_DISPLAY_HOOK_EVENT] : []),
		...(paradisSupportsClaudeModelSwitchHook(versionOutput) ? [PARADIS_CLAUDE_MODEL_SWITCH_HOOK_EVENT] : []),
		...(paradisSupportsClaudeElicitationHooks(versionOutput) ? PARADIS_CLAUDE_ELICITATION_HOOK_EVENTS : []),
		...(paradisSupportsClaudeInterruptHook(versionOutput) ? [PARADIS_CLAUDE_INTERRUPT_HOOK_EVENT] : []),
	];
}

const PARADIS_CLAUDE_VERSION_TIMEOUT_MS = 15_000;
const PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS = 3;

type ClaudeVersionProbeFailureStage = 'shell-env' | 'not-found' | 'spawn' | 'timeout' | 'exit' | 'unparseable';

type ClaudeVersionProbeResult =
	| { readonly outcome: 'success'; readonly versionOutput: string }
	| { readonly outcome: 'failure'; readonly stage: ClaudeVersionProbeFailureStage; readonly detail?: string };

function claudeVersionProbeErrorDetail(error: { readonly code?: string | number; readonly signal?: string }, executable: string, stderr: string): string {
	const parts = [`executable=${executable}`];
	if (error.code !== undefined) {
		parts.push(`code=${error.code}`);
	}
	if (error.signal !== undefined) {
		parts.push(`signal=${error.signal}`);
	}
	const trimmedStderr = stderr.trim().slice(0, 500);
	if (trimmedStderr) {
		parts.push(`stderr=${JSON.stringify(trimmedStderr)}`);
	}
	return parts.join(', ');
}

async function probeClaudeVersion(shellEnvResolver: () => Promise<NodeJS.ProcessEnv>): Promise<ClaudeVersionProbeResult> {
	let env: NodeJS.ProcessEnv;
	try {
		env = await shellEnvResolver();
	} catch (error) {
		return { outcome: 'failure', stage: 'shell-env', detail: error instanceof Error ? error.message : String(error) };
	}
	let executable: string | undefined;
	try {
		executable = await paradisFindExecutableOnPath('claude', env);
	} catch (error) {
		return { outcome: 'failure', stage: 'spawn', detail: `executable resolution failed: ${error instanceof Error ? error.message : String(error)}` };
	}
	if (executable === undefined) {
		return { outcome: 'failure', stage: 'not-found' };
	}
	// 自分のプロセスグループ（Windows はツリー）で起こし、時間切れ・終了時・Para Code の終了時はグループごと止める
	// （paradisRunAgentCli）。execFile の timeout は claude だけを止め、claude が起こした子（MCP・hook など）が
	// launchd の子として残っていた。Windows の .cmd/.bat シムの cmd.exe ラップも paradisRunAgentCli が行う。
	let result: IParadisRunAgentCliResult;
	try {
		result = await paradisRunAgentCli(executable, ['--version'], { env, timeoutMs: PARADIS_CLAUDE_VERSION_TIMEOUT_MS });
	} catch (error) {
		const code = (error as { readonly code?: string | number } | undefined)?.code;
		return { outcome: 'failure', stage: error instanceof ParadisAgentCliTimeoutError ? 'timeout' : 'spawn', detail: claudeVersionProbeErrorDetail({ code }, executable, '') };
	}
	if (result.exitCode !== 0) {
		return { outcome: 'failure', stage: 'exit', detail: claudeVersionProbeErrorDetail({ code: result.exitCode ?? undefined }, executable, result.stderr) };
	}
	if (!/(\d+)\.(\d+)\.(\d+)/.test(result.stdout)) {
		return { outcome: 'failure', stage: 'unparseable', detail: `executable=${executable}, stdout=${JSON.stringify(result.stdout.trim().slice(0, 200))}` };
	}
	return { outcome: 'success', versionOutput: result.stdout };
}

/** `claude --version` の出力（確かめられなければ undefined）。hook の設置とは別に版だけを知りたいとき（入力欄の mod）に使う。 */
export async function paradisProbeClaudeVersionOutput(shellEnvResolver: () => Promise<NodeJS.ProcessEnv>): Promise<string | undefined> {
	const result = await probeClaudeVersion(shellEnvResolver);
	return result.outcome === 'success' ? result.versionOutput : undefined;
}

const PARADIS_AGENT_HOOK_RECONCILE_DELAY_MS = 500;
const PARADIS_AGENT_HOOK_AUDIT_INTERVAL_MS = 60_000;

export interface IParadisAgentHooksReconcilerOptions {
	readonly claudeSettingsPath?: string;
	readonly codexHooksPath?: string;
	/**
	 * Antigravity CLI の hooks.json。既定は `~/.gemini/config/hooks.json`。Claude Code・Codex の設置先を固定した
	 * （テスト）ときに省略すると、Antigravity CLI には置かない（実物のファイルに触らない）。
	 */
	readonly antigravityHooksPath?: string;
	readonly claudeVersionOutput?: string;
	readonly installNotifyScript?: boolean;
	readonly watchDirectory?: (directory: string, listener: (fileName: string | null) => void) => IDisposable;
	readonly scheduleReconcile?: (listener: () => void) => IDisposable;
	readonly scheduleAudit?: (listener: () => void) => IDisposable;
	readonly reconcileFiles?: () => Promise<void>;
	/** Codex のホームが増えた・ログインした。既定は `codexHooksPath` を固定していなければ実物の通知。 */
	readonly onDidChangeCodexHomes?: Event<void>;
	/** Antigravity CLI の許可を待つ上限（ミリ秒。hooks.json の `timeout` を決める）。省略すると既定の上限。 */
	readonly antigravityApprovalWaitMs?: () => number;
	/** 上の上限の設定が変わった（hooks.json の `timeout` を置き直す）。 */
	readonly onDidChangeAntigravityApprovalWait?: Event<void>;
}

/**
 * Para Code管理hookの存在だけを継続的に整合させる。ファイル変更時も必ず最新JSONを
 * 読み直して既存hookへ追加マージするため、ユーザーや他ツールのhookは保持される。
 * ディレクトリwatchは即時復旧用、定期監査はwatchイベント欠落・watcher停止時の保険。
 */
export class ParadisAgentHooksReconciler extends Disposable {
	private readonly claudeSettingsPath: string;
	/** テストで固定したときだけ入る。普段は {@link codexHooksPaths} で毎回解決する。 */
	private readonly fixedCodexHooksPath: string | undefined;
	private readonly antigravityHooksPath: string | undefined;
	/** Antigravity CLI の設定のフォルダがあると分かったか（あるときだけ見張る。無いフォルダは見張れない）。 */
	private antigravityConfigDirSeen = false;
	private readonly watchDirectory: (directory: string, listener: (fileName: string | null) => void) => IDisposable;
	private readonly scheduleReconcile: (listener: () => void) => IDisposable;
	private readonly scheduleAudit: (listener: () => void) => IDisposable;
	private reconcileTail: Promise<void> = Promise.resolve();
	private pendingReconcile: IDisposable | undefined;
	/** 見張っているフォルダ（後から増えた Codex のホームも足す）。 */
	private readonly watchedDirectories = this._register(new DisposableMap<string>());
	private started = false;
	private disposed = false;
	private notifyScriptInstalled = false;
	private capabilityLogged = false;
	private claudeVersion: string | undefined;
	private claudeVersionProbePromise: Promise<string | undefined> | undefined;
	private claudeVersionAttempts = 0;

	constructor(
		private readonly logService: ILogService | undefined,
		private readonly options: IParadisAgentHooksReconcilerOptions = {},
		private readonly shellEnvResolver: () => Promise<NodeJS.ProcessEnv> = () => Promise.resolve({ ...process.env }),
	) {
		super();
		this.claudeSettingsPath = options.claudeSettingsPath ?? join(paradisClaudeConfigDir(), 'settings.json');
		this.fixedCodexHooksPath = options.codexHooksPath;
		this.antigravityHooksPath = options.antigravityHooksPath ?? (options.claudeSettingsPath === undefined && options.codexHooksPath === undefined ? paradisAntigravityHooksPath() : undefined);
		this.watchDirectory = options.watchDirectory ?? ((directory, listener) => {
			try {
				const watcher = watch(directory, { persistent: false }, (_eventType, fileName) => listener(fileName?.toString() ?? null));
				watcher.on('error', error => this.logService?.warn(`[ParadisAgentHooks] Hook settings watcher failed for ${directory}; periodic audit remains active`, error));
				return toDisposable(() => watcher.close());
			} catch (error) {
				this.logService?.warn(`[ParadisAgentHooks] Could not watch ${directory}; periodic audit remains active`, error);
				return Disposable.None;
			}
		});
		this.scheduleReconcile = options.scheduleReconcile ?? (listener => {
			const handle = setTimeout(listener, PARADIS_AGENT_HOOK_RECONCILE_DELAY_MS);
			return toDisposable(() => clearTimeout(handle));
		});
		this.scheduleAudit = options.scheduleAudit ?? (listener => {
			const handle = setInterval(listener, PARADIS_AGENT_HOOK_AUDIT_INTERVAL_MS);
			return toDisposable(() => clearInterval(handle));
		});
	}

	async start(): Promise<void> {
		if (this.started || this.disposed) {
			return;
		}
		this.started = true;
		await this.reconcile();
		if (this.disposed) {
			return;
		}
		this.watchHookDirectories(false);
		this._register(this.scheduleAudit(() => { void this.reconcile(); }));
		// アカウントを足した・ログインした Codex のホームへは、定期監査（60秒ごと）を待たずに置く。
		const onDidChangeCodexHomes = this.options.onDidChangeCodexHomes ?? (this.fixedCodexHooksPath === undefined ? onDidChangeParadisCodexHomes : Event.None);
		this._register(onDidChangeCodexHomes(() => {
			if (!this.disposed) {
				this.watchHookDirectories(true);
				this.onDirectoryChange(null);
			}
		}));
		// 許可を待つ上限を変えたら、定期監査を待たずに hooks.json の `timeout` を置き直す
		this._register((this.options.onDidChangeAntigravityApprovalWait ?? Event.None)(() => {
			if (!this.disposed) {
				this.onDirectoryChange(null);
			}
		}));
	}

	/**
	 * @param rewatch 見張っているフォルダも張り直す。消して同じ名前で作り直したホームは、前のフォルダの見張りでは
	 * 変化が届かない（見張りは消えたフォルダに付いたまま）ので、ホームが変わったと知らされたら張り直す
	 */
	private watchHookDirectories(rewatch: boolean): void {
		const directories = new Set([dirname(this.claudeSettingsPath), ...this.codexHooksPaths().map(path => dirname(path)), ...(this.antigravityConfigDirSeen && this.antigravityHooksPath !== undefined ? [dirname(this.antigravityHooksPath)] : [])]);
		for (const directory of [...this.watchedDirectories.keys()]) {
			if (rewatch || !directories.has(directory)) {
				this.watchedDirectories.deleteAndDispose(directory);
			}
		}
		for (const directory of directories) {
			if (!this.watchedDirectories.has(directory)) {
				this.watchedDirectories.set(directory, this.watchDirectory(directory, fileName => this.onDirectoryChange(fileName)));
			}
		}
	}

	private onDirectoryChange(fileName: string | null): void {
		// Codex の設置先の名前は常に hooks.json。変更イベントのたびにホームを走査し直さない。
		if (this.disposed || (fileName !== null && fileName !== basename(this.claudeSettingsPath) && fileName !== basename(this.fixedCodexHooksPath ?? 'hooks.json')
			&& (this.antigravityHooksPath === undefined || fileName !== basename(this.antigravityHooksPath)))) {
			return;
		}
		if (this.pendingReconcile !== undefined) {
			return;
		}
		this.pendingReconcile = this.scheduleReconcile(() => {
			this.pendingReconcile = undefined;
			if (!this.disposed) {
				void this.reconcile(false);
			}
		});
	}

	reconcile(allowVersionProbe: boolean = true): Promise<void> {
		if (this.disposed) {
			return this.reconcileTail;
		}
		const run = this.options.reconcileFiles ?? (() => this.reconcileManagedFiles(allowVersionProbe));
		this.reconcileTail = this.reconcileTail.then(run, run);
		return this.reconcileTail;
	}

	whenIdle(): Promise<void> {
		return this.reconcileTail;
	}

	private codexHooksPaths(): string[] {
		return this.fixedCodexHooksPath !== undefined ? [this.fixedCodexHooksPath] : paradisCodexHooksPaths();
	}

	private async resolveClaudeVersion(allowProbe: boolean): Promise<string | undefined> {
		if (this.options.claudeVersionOutput !== undefined) {
			this.claudeVersion = this.options.claudeVersionOutput;
			return this.claudeVersion;
		}
		if (this.claudeVersion !== undefined || !allowProbe || this.claudeVersionAttempts >= PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS) {
			return this.claudeVersion;
		}
		if (this.claudeVersionProbePromise === undefined) {
			const attempt = ++this.claudeVersionAttempts;
			this.claudeVersionProbePromise = probeClaudeVersion(this.shellEnvResolver).then(result => {
				if (result.outcome === 'success') {
					this.claudeVersion = result.versionOutput;
					return result.versionOutput;
				}
				const detail = result.detail ? ` (${result.detail})` : '';
				const exhausted = attempt >= PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS ? '; retry limit reached for this process' : '';
				this.logService?.warn(`[ParadisAgentHooks] Claude version probe failed at ${result.stage}, attempt ${attempt}/${PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS}${detail}${exhausted}`);
				// 失敗すると activity hook と MessageDisplay が無効のまま続行する（機能が静かに縮退する）。
				// 基本の hook は設置されるので全損ではないが、Windows の PATH 解決やシェル差の
				// 切り分けにはこの stage が要る。detail（パス・stderr）は載せず語彙だけを送る。
				// not-found は「Claude Code を入れていない」という正常な構成で、Codex だけを使う
				// ユーザー全員から起動ごとに飛んでしまうため対象外にする。
				if (attempt >= PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS && result.stage !== 'not-found') {
					reportParadisDiagnosticError('owned', 'agent-hooks', `version-probe-${result.stage}`, new Error('Claude version probe failed'), {
						phase: 'setup',
						attempt,
					});
				}
				return undefined;
			}).finally(() => {
				this.claudeVersionProbePromise = undefined;
			});
		}
		return this.claudeVersionProbePromise;
	}

	private async reconcileManagedFiles(allowVersionProbe: boolean): Promise<void> {
		if (this.options.installNotifyScript !== false && !this.notifyScriptInstalled && this.logService !== undefined) {
			await installNotifyScript(this.logService);
			this.notifyScriptInstalled = true;
		}
		const hookCommand = process.platform === 'win32' ? paradisManagedAgentHookCommandWindows(homedir()) : undefined;
		const claudeVersion = await this.resolveClaudeVersion(allowVersionProbe);
		const claudeEvents = paradisClaudeManagedHookEvents(claudeVersion);
		if (claudeVersion === undefined || !paradisSupportsClaudeActivityHooks(claudeVersion)) {
			this.logService?.trace('[ParadisAgentHooks] Claude activity hook support not confirmed; leaving version-dependent hooks disabled');
		}
		if (!this.capabilityLogged && (claudeVersion !== undefined || this.claudeVersionAttempts >= PARADIS_CLAUDE_VERSION_MAX_ATTEMPTS)) {
			this.capabilityLogged = true;
			this.logService?.info(`[ParadisAgentHooks] Claude version ${claudeVersion?.trim() ?? 'unknown'}; managed events: ${claudeEvents.map(event => event.retainOnly ? `${event.eventName} (kept if present)` : event.eventName).join(', ')}`);
		}
		await paradisMergeAgentHooksFile(this.claudeSettingsPath, claudeEvents, this.logService, hookCommand);
		for (const codexHooksPath of this.codexHooksPaths()) {
			await paradisMergeAgentHooksFile(codexHooksPath, PARADIS_CODEX_HOOK_EVENTS, this.logService, hookCommand);
		}
		if (this.antigravityHooksPath === undefined) {
			return;
		}
		await paradisMergeAntigravityHooksFile(this.antigravityHooksPath, this.logService, hookCommand, undefined, this.options.antigravityApprovalWaitMs?.() ?? paradisAntigravityApprovalWaitMs(undefined));
		// agy を後から入れた（設定のフォルダができた）ら、定期監査を待たずに直せるよう見張りに足す
		if (!this.antigravityConfigDirSeen && this.started && !this.disposed && await isExistingDirectory(dirname(this.antigravityHooksPath))) {
			this.antigravityConfigDirSeen = true;
			this.watchHookDirectories(false);
		}
	}

	override dispose(): void {
		this.disposed = true;
		this.pendingReconcile?.dispose();
		this.pendingReconcile = undefined;
		super.dispose();
	}
}

/**
 * hook自動設置のエントリポイント。ParadisAgentBrowserService 起動時に fire-and-forget で
 * 呼ばれる。各ステップは内部でエラーを握りつぶすため、この関数が起動を妨げることはない。
 * Windows は notify.ps1 を設置し、hookコマンドは powershell 直接起動形式にする
 * (Claude Code のhookは Git Bash または PowerShell、Codex のhookは cmd /C で実行される。
 * 3シェルすべてで同じ意味になる形式は「powershell.exe を絶対パス引数で起動」のみ)。
 */
export async function paradisSetupAgentHooks(logService: ILogService, shellEnvResolver: () => Promise<NodeJS.ProcessEnv> = () => Promise.resolve({ ...process.env }), antigravityApprovalWaitMs: number = paradisAntigravityApprovalWaitMs(undefined)): Promise<void> {
	await installNotifyScript(logService);
	// Windows のhookコマンドは各シェルの変数展開仕様の違いを避けるため絶対パス埋め込み。
	// POSIX は従来どおり $HOME 参照の固定文字列 (undefined → paradisManagedHookDefinition の既定)。
	const hookCommand = process.platform === 'win32' ? paradisManagedAgentHookCommandWindows(homedir()) : undefined;
	// $CLAUDE_CONFIG_DIR / $CODEX_HOME でhomeを移動しているユーザーにも設置が届くよう、
	// 設置先はハードコードではなく解決関数を通す (未設定なら従来どおり ~/.claude / ~/.codex)。
	const claudeVersionProbe = await probeClaudeVersion(shellEnvResolver);
	const claudeVersion = claudeVersionProbe.outcome === 'success' ? claudeVersionProbe.versionOutput : undefined;
	if (claudeVersionProbe.outcome === 'failure') {
		const detail = claudeVersionProbe.detail ? ` (${claudeVersionProbe.detail})` : '';
		logService.warn(`[ParadisAgentHooks] Claude version probe failed at ${claudeVersionProbe.stage}, attempt 1/1${detail}`);
	}
	const claudeEvents = paradisClaudeManagedHookEvents(claudeVersion);
	if (claudeVersion === undefined || !paradisSupportsClaudeActivityHooks(claudeVersion)) {
		logService.trace('[ParadisAgentHooks] Claude activity hook support not confirmed; leaving version-dependent hooks disabled');
	}
	await paradisMergeAgentHooksFile(join(paradisClaudeConfigDir(), 'settings.json'), claudeEvents, logService, hookCommand);
	for (const codexHooksPath of paradisCodexHooksPaths()) {
		await paradisMergeAgentHooksFile(codexHooksPath, PARADIS_CODEX_HOOK_EVENTS, logService, hookCommand);
	}
	await paradisMergeAntigravityHooksFile(paradisAntigravityHooksPath(), logService, hookCommand, undefined, antigravityApprovalWaitMs);
}
