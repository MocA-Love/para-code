/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 自分のプロセスグループの頭にして起こした子（claude・codex など）を、このプロセス（shared process・REH サーバー）が
// 居なくなったときにグループごと止める小さな見張り（sh）。
//
// 子は親と一緒には終わらない。shared process は `exit` の知らせも終了の合図も出さずに終わることがあり（main を SIGTERM で
// 止めたとき、落ちたとき）、そのときは Node の側の後始末が動かない。見張りは別のプロセスなので、親が消えた後も動ける。

import { spawn } from 'child_process';

/**
 * 見張りの sh の本文。引数は `$1` = 見張る親の PID、`$2` = 子の PID（グループの番号）。
 *
 * 親と子の起動時刻を最初に控え、照合のたびに比べる（使い回された PID を親や子と取り違えない）。親が居なくなったら子のグループごと
 * SIGTERM、5 秒後に SIGKILL。子が先に終われば何もせずに終わる（グループの残りは起こした側が止める）。
 */
export const PARADIS_CHILD_OWNER_WATCH_SCRIPT = [
	'P=$(ps -o lstart= -p "$1" 2>/dev/null); C=$(ps -o lstart= -p "$2" 2>/dev/null)',
	'[ -n "$P" ] && [ -n "$C" ] || exit 0',
	'while [ "$(ps -o lstart= -p "$2" 2>/dev/null)" = "$C" ]; do',
	'  if [ "$(ps -o lstart= -p "$1" 2>/dev/null)" != "$P" ]; then',
	'    kill -TERM -- -"$2" 2>/dev/null; sleep 5',
	// グループに誰か残っている間は、その番号は別のプロセスに使われない（POSIX）。頭が先に終わっていても残りを止める
	'    kill -KILL -- -"$2" 2>/dev/null',
	'    exit 0',
	'  fi',
	'  sleep 2',
	'done',
].join('\n');

/**
 * `childPid` を頭にしたプロセスグループを、`ownerPid`（既定はこのプロセス）が居なくなったら止める見張りを起こす。
 * 子は `detached`（POSIX で自分のグループの頭）で起こしたものに限る。Windows には見張りが無い（何もしない）。
 *
 * @param name 見張りの sh の `$0`（`ps` で見分けるため）
 */
export function paradisWatchChildOwner(childPid: number | undefined, name: string, ownerPid: number = process.pid, platform: NodeJS.Platform = process.platform): void {
	if (childPid === undefined || platform === 'win32') {
		return;
	}
	try {
		spawn('/bin/sh', ['-c', PARADIS_CHILD_OWNER_WATCH_SCRIPT, name, String(ownerPid), String(childPid)], { detached: true, stdio: 'ignore' }).unref();
	} catch {
		// 見張りを起こせなくても続ける（このプロセスが急に終わったときに子が残りうるだけ）
	}
}
