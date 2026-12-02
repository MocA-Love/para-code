/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 起こした側（shared process など）が知らせ無しに居なくなったとき、見張りが子のグループ（子と孫）を止める。

import assert from 'assert';
import { spawn } from 'child_process';
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../base/common/async.js';
import { join } from '../../../base/common/path.js';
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

/** 子（自分のグループの頭）を起こす。stdout が閉じるのは、子と、子が起こした孫の両方が終わったとき。 */
async function startChild(script: string) {
	const child = spawn('/bin/sh', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
	const closed = new Promise<void>(resolve => child.stdout.once('close', () => resolve()));
	await new Promise<void>(resolve => child.stdout.once('data', () => resolve()));
	return { child, closed };
}

/** 持ち主の PID を聞かれたときだけ、目印のファイルがある間は失敗する `ps`。 */
function fakePs(root: string, ownerPid: number): { env: NodeJS.ProcessEnv; fail: (on: boolean) => void } {
	const marker = join(root, 'fail');
	const ps = join(root, 'ps');
	writeFileSync(ps, `#!/bin/sh\ncase " $* " in *" ${ownerPid} "*) [ -e '${marker}' ] && exit 1;; esac\nexec /bin/ps "$@"\n`);
	chmodSync(ps, 0o755);
	return {
		env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}` },
		fail: on => on ? writeFileSync(marker, '') : unlinkSync(marker),
	};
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
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid });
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
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid });
			await timeout(3_000);
			assert.deepStrictEqual({ alive: isAlive(child.pid!) }, { alive: true });
		} finally {
			try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			owner.kill('SIGKILL');
		}
	});
	// ps が一時的に失敗しても、生きている持ち主の子は止めない
	test('keeps the child when ps fails for a moment while the owner is alive', async function () {
		this.timeout(20_000);
		const root = mkdtempSync(join(tmpdir(), 'paradis-owner-watch-'));
		const owner = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
		const { child } = await startChild('echo ready\n/bin/sleep 30\n');
		try {
			const ps = fakePs(root, owner.pid!);
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid, env: ps.env });
			await timeout(500);
			ps.fail(true);
			await timeout(3_000);
			ps.fail(false);
			await timeout(4_000);
			assert.deepStrictEqual({ alive: isAlive(child.pid!) && child.exitCode === null }, { alive: true });
		} finally {
			try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			owner.kill('SIGKILL');
			rmSync(root, { recursive: true, force: true });
		}
	});

	test('stops the child when ps keeps failing for the owner', async function () {
		this.timeout(20_000);
		const root = mkdtempSync(join(tmpdir(), 'paradis-owner-watch-'));
		const owner = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
		const { child, closed } = await startChild('echo ready\n/bin/sleep 30\n');
		try {
			const ps = fakePs(root, owner.pid!);
			paradisWatchChildOwner(child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid, env: ps.env });
			await timeout(500);
			ps.fail(true);
			await closed;
			assert.deepStrictEqual({ stopped: child.exitCode !== null || child.signalCode !== null || !isAlive(child.pid!) }, { stopped: true });
		} finally {
			try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			owner.kill('SIGKILL');
			rmSync(root, { recursive: true, force: true });
		}
	});

	// SIGTERM を無視するグループには、頭が同じプロセスのままなら SIGKILL を送る。termOnly なら送らない
	test('sends SIGKILL to a group that ignores SIGTERM only when not asked for SIGTERM alone', async function () {
		this.timeout(30_000);
		const owner = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
		const forced = await startChild('trap "" TERM\n/bin/sleep 30 &\necho ready\n/bin/sleep 30\n');
		const termOnly = await startChild('trap "" TERM\necho ready\n/bin/sleep 30\n');
		try {
			paradisWatchChildOwner(forced.child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid });
			paradisWatchChildOwner(termOnly.child.pid, 'paradis-owner-watch-test', { ownerPid: owner.pid, termOnly: true });
			await timeout(500);
			owner.kill('SIGKILL');
			await forced.closed;
			assert.deepStrictEqual({ termOnlyAlive: isAlive(termOnly.child.pid!) && termOnly.child.exitCode === null }, { termOnlyAlive: true });
		} finally {
			for (const { child } of [forced, termOnly]) {
				try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
			}
			owner.kill('SIGKILL');
		}
	});
});
