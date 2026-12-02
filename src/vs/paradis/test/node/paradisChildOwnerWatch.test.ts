/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 起こした側（shared process など）が知らせ無しに居なくなったとき、見張りが子のグループ（子と孫）を止める。

import assert from 'assert';
import { spawn } from 'child_process';
import { timeout } from '../../../base/common/async.js';
import { isWindows } from '../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { paradisWatchChildOwner } from '../../node/paradisChildOwnerWatch.js';

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

(isWindows ? suite.skip : suite)('Paradis child owner watch', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('stops the child and what it started when the owner goes away without notice', async function () {
		this.timeout(20_000);
		const owner = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
		// 子は自分のグループの頭（detached）。孫は子と同じグループに入り、子の stdout を受け継ぐ。stdout が閉じるのは子と孫の両方が
		// 終わったとき
		const child = spawn('/bin/sh', ['-c', '/bin/sleep 30 &\necho ready\n/bin/sleep 30\n'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
		const closed = new Promise<void>(resolve => child.stdout.once('close', () => resolve()));
		try {
			await new Promise<void>(resolve => child.stdout.once('data', () => resolve()));
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', owner.pid);
			// 見張りが起動時刻を控えるのを待ってから、持ち主を知らせ無しに止める
			await timeout(500);
			owner.kill('SIGKILL');
			await closed;
			assert.deepStrictEqual({ childAlive: isAlive(child.pid!) && child.exitCode === null && child.signalCode === null }, { childAlive: false });
		} finally {
			try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			owner.kill('SIGKILL');
		}
	});

	test('leaves the child running while the owner is alive', async function () {
		this.timeout(20_000);
		const owner = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
		const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
		try {
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', owner.pid);
			await timeout(3_000);
			assert.deepStrictEqual({ alive: isAlive(child.pid!) }, { alive: true });
		} finally {
			try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			owner.kill('SIGKILL');
		}
	});
});
