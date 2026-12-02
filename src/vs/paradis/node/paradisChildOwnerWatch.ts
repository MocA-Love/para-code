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

/** 親の `ps` が（`kill -0` は通るのに）続けて何回空なら「居ない」と見なすか（一時的な `ps` の失敗で、生きている親の子を止めない）。 */
const PARADIS_OWNER_MISSING_LIMIT = 3;

/**
 * 見張りの sh の本文。引数は `$1` = 見張る親の PID、`$2` = 子の PID（グループの番号）、`$3` = `term` なら SIGKILL を送らない。
 *
 * 親と子の起動時刻を最初に控え、照合のたびに比べる（使い回された PID を親や子と取り違えない）。親の起動時刻が違えば（PID が
 * 使い回された）か、`ps` が空で `kill -0` も通らなければすぐ、`ps` が空でも `kill -0` が通るなら続けて
 * {@link PARADIS_OWNER_MISSING_LIMIT} 回で「親が居ない」と見なし、子のグループへ
 * SIGTERM、5 秒後に SIGKILL を送る。SIGKILL の直前にもグループの頭を確かめ、同じ PID に別の起動時刻のプロセスが居れば
 * （頭が終わって番号が使い回された）送らない。頭が居なければ送る（グループに誰か残っている間は、その番号は別のプロセスに
 * 使われない。POSIX）。子が先に終われば何もせずに終わる（グループの残りは起こした側が止める）。
 */
const PARADIS_CHILD_OWNER_WATCH_SCRIPT = [
	'P=$(ps -o lstart= -p "$1" 2>/dev/null); C=$(ps -o lstart= -p "$2" 2>/dev/null)',
	'[ -n "$P" ] && [ -n "$C" ] || exit 0',
	'M=0',
	'while [ "$(ps -o lstart= -p "$2" 2>/dev/null)" = "$C" ]; do',
	'  N=$(ps -o lstart= -p "$1" 2>/dev/null)',
	// `ps` が空でも `kill -0` が通れば、親は居て `ps` が失敗しただけかもしれない（数えて次の回で確かめ直す）
	'  if [ "$N" = "$P" ]; then M=0; elif [ -z "$N" ] && kill -0 "$1" 2>/dev/null; then M=$((M + 1)); else M=' + String(PARADIS_OWNER_MISSING_LIMIT) + '; fi',
	'  if [ "$M" -ge ' + String(PARADIS_OWNER_MISSING_LIMIT) + ' ]; then',
	// グループへは `kill -TERM -<番号>` で送る（`kill -TERM -- -<番号>` は Linux の dash が受け付けず、何も送らずに失敗する）
	'    kill -TERM -"$2" 2>/dev/null',
	'    [ "$3" = term ] && exit 0',
	'    sleep 5',
	'    H=$(ps -o lstart= -p "$2" 2>/dev/null)',
	'    if [ -z "$H" ] || [ "$H" = "$C" ]; then kill -KILL -"$2" 2>/dev/null; fi',
	'    exit 0',
	'  fi',
	'  sleep 2',
	'done',
].join('\n');

export interface IParadisWatchChildOwnerOptions {
	/** SIGTERM だけを送り、SIGKILL は送らない（設定を書きうる `codex app-server` に自分で後始末させる）。 */
	readonly termOnly?: boolean;
	/** テスト用。見張る親の PID（既定はこのプロセス）。 */
	readonly ownerPid?: number;
	/** テスト用。見張りの環境変数（既定はこのプロセスのもの）。 */
	readonly env?: NodeJS.ProcessEnv;
	readonly platform?: NodeJS.Platform;
}

/**
 * `childPid` を頭にしたプロセスグループを、このプロセスが居なくなったら止める見張りを起こす。
 * 子は `detached`（POSIX で自分のグループの頭）で起こしたものに限る。Windows には見張りが無い（何もしない）。
 *
 * @param name 見張りの sh の `$0`（`ps` で見分けるため）
 */
export function paradisWatchChildOwner(childPid: number | undefined, name: string, options: IParadisWatchChildOwnerOptions = {}): void {
	if (childPid === undefined || (options.platform ?? process.platform) === 'win32') {
		return;
	}
	try {
		spawn('/bin/sh', ['-c', PARADIS_CHILD_OWNER_WATCH_SCRIPT, name, String(options.ownerPid ?? process.pid), String(childPid), options.termOnly ? 'term' : 'kill'], { detached: true, stdio: 'ignore', env: options.env ?? process.env }).unref();
	} catch {
		// 見張りを起こせなくても続ける（このプロセスが急に終わったときに子が残りうるだけ）
	}
}
