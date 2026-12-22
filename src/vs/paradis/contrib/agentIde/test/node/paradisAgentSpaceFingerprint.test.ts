/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisAgentSpaceGit, paradisAgentSpaceFingerprint, paradisAgentSpaceIgnoredSecrets } from '../../common/paradisAgentSpaceFingerprint.js';

/** 利用者の git の設定・認証の口を読まない環境（担当のテストが利用者の窓に認証欄を出した件の対策）。 */
function gitEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
	for (const name of ['VSCODE_GIT_ASKPASS_MAIN', 'VSCODE_GIT_ASKPASS_NODE', 'VSCODE_GIT_ASKPASS_EXTRA_ARGS', 'VSCODE_GIT_IPC_HANDLE', 'GIT_ASKPASS', 'SSH_ASKPASS']) {
		delete env[name];
	}
	return env;
}

function runGit(cwd: string, args: string[]): Promise<string | Error> {
	return new Promise(resolve => {
		execFile('git', args, { cwd, env: gitEnv(), maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
			resolve(error ? new Error(stderr.trim() || error.message) : stdout);
		});
	});
}

suite('paradisAgentSpaceFingerprint (real git)', function () {
	this.timeout(30_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let git: ParadisAgentSpaceGit;
	const fingerprint = () => paradisAgentSpaceFingerprint(git, async path => {
		try {
			const info = await fs.stat(join(dir, path));
			return { size: info.size, mtime: info.mtimeMs };
		} catch {
			return undefined;
		}
	});
	const must = async (args: string[]) => {
		const result = await runGit(dir, args);
		if (result instanceof Error) {
			throw result;
		}
	};

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'paradis-fingerprint-'));
		git = args => runGit(dir, args);
		await must(['init', '-q']);
		await fs.writeFile(join(dir, 'tracked.txt'), 'one\n');
		await fs.writeFile(join(dir, '.gitignore'), '.env*\nnode_modules/\n');
		await must(['add', '.']);
		await must(['commit', '-q', '-m', 'first']);
		await fs.writeFile(join(dir, 'tracked.txt'), 'two\n');
		await fs.writeFile(join(dir, 'untracked.txt'), 'aaaa');
	});

	teardown(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	test('the fingerprint changes with the content, the staging, the untracked files and HEAD, but not by itself', async () => {
		const base = await fingerprint();
		const same = await fingerprint();

		await fs.writeFile(join(dir, 'tracked.txt'), 'six\n');
		const trackedContent = await fingerprint();

		// 同じ名前・同じ大きさで中身だけ替える（未追跡のファイルは大きさと更新時刻で比べる。中身は読まない）
		await fs.writeFile(join(dir, 'untracked.txt'), 'bbbb');
		await fs.utimes(join(dir, 'untracked.txt'), new Date(), new Date(Date.now() + 5_000));
		const untrackedContent = await fingerprint();

		await must(['add', 'tracked.txt']);
		const staged = await fingerprint();

		await fs.writeFile(join(dir, '名前 に 空白.txt'), 'x');
		const japaneseName = await fingerprint();
		await fs.writeFile(join(dir, '名前 に 空白.txt'), 'xy');
		const japaneseContent = await fingerprint();

		await must(['commit', '-q', '-m', 'second']);
		const headMoved = await fingerprint();

		const all = [base, same, trackedContent, untrackedContent, staged, japaneseName, japaneseContent, headMoved];
		assert.deepStrictEqual({
			errors: all.filter(value => value instanceof Error).map(value => (value as Error).message),
			sameWhenNothingChanged: base === same,
			allOthersDiffer: new Set(all.slice(1)).size === all.length - 1,
		}, {
			errors: [],
			sameWhenNothingChanged: true,
			allOthersDiffer: true,
		});
	});

	test('ignored files starting with .env are counted outside folders that can be rebuilt', async () => {
		await fs.writeFile(join(dir, '.env'), 'SECRET=1');
		await fs.writeFile(join(dir, '.env.local'), 'SECRET=2');
		await fs.mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
		await fs.writeFile(join(dir, 'node_modules', 'pkg', '.env'), 'x');
		assert.strictEqual(await paradisAgentSpaceIgnoredSecrets(git), 2);
	});
});
