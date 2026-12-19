/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { execFileSync } from 'child_process';
import { PARADIS_CLI_SHELL_COMMAND_MARK, paradisCliShellCommandScript, paradisIsCliShellCommandScript, paradisPathIncludes } from '../../common/paradisCliShellCommand.js';
import { paradisInstallCliShellCommand, paradisUninstallCliShellCommand } from '../../electron-main/paradisCliShellCommandMain.js';

suite('paradisCliShellCommand', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the script passes the app as Node.js to the launcher, even when the paths have spaces, quotes, braces or dollars', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const folder = await fs.mkdtemp(join(tmpdir(), 'paradis-cli-quote-'));
		try {
			const odd = join(folder, "Bob's {Apps} $HOME \"x\"");
			await fs.mkdir(odd);
			const launcher = join(odd, 'para');
			await fs.writeFile(launcher, '#!/bin/sh\nprintf "%s|%s" "$PARA_CODE_CLI_NODE" "$1"\n', { mode: 0o755 });
			const script = join(folder, 'shim');
			await fs.writeFile(script, paradisCliShellCommandScript(launcher, join(odd, 'Para Code')), { mode: 0o755 });
			const { PARA_CODE_CLI_NODE: _node, ...env } = process.env;
			const output = execFileSync('/bin/sh', [script, 'auth'], { env, encoding: 'utf8' });
			assert.deepStrictEqual({
				output,
				ours: paradisIsCliShellCommandScript(await fs.readFile(script, 'utf8')),
				copied: paradisIsCliShellCommandScript(`#!/bin/sh\necho\n${PARADIS_CLI_SHELL_COMMAND_MARK}\n`),
				onPath: paradisPathIncludes('/usr/bin:/Users/example/.local/bin/', '/Users/example/.local/bin'),
				notOnPath: paradisPathIncludes('/usr/bin', '/Users/example/.local/bin'),
			}, {
				output: `${join(odd, 'Para Code')}|auth`,
				ours: true,
				copied: false,
				onPath: true,
				notOnPath: false,
			});
		} finally {
			await fs.rm(folder, { recursive: true, force: true });
		}
	});

	test('install skips a para that Para Code did not place, writes an executable script, and uninstall removes only its own', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		const home = await fs.mkdtemp(join(tmpdir(), 'paradis-cli-shell-'));
		try {
			const foreign = join(home, 'foreign', 'para');
			const own = join(home, '.local', 'bin', 'para');
			await fs.mkdir(join(home, 'foreign'));
			await fs.writeFile(foreign, '#!/bin/sh\necho mine\n');
			const installed = await paradisInstallCliShellCommand('/app', '/app/Para Code', home, `/usr/bin:${join(home, '.local', 'bin')}`, [foreign, own]);
			const mode = (await fs.stat(own)).mode & 0o777;
			const again = await paradisInstallCliShellCommand('/app', '/app/Para Code', home, '/usr/bin', [own]);
			const removed = await paradisUninstallCliShellCommand(home, [foreign, own]);
			const removedAgain = await paradisUninstallCliShellCommand(home, [foreign, own]);
			assert.deepStrictEqual({
				installed, mode, again: again.ok, removed, removedAgain,
				foreignKept: await fs.readFile(foreign, 'utf8'),
				ownGone: await fs.stat(own).then(() => false, () => true),
				onlyForeign: await paradisInstallCliShellCommand('/app', '/app/Para Code', home, '/usr/bin', [foreign]),
			}, {
				installed: { ok: true, path: own, onPath: true, shadowedBy: foreign }, mode: 0o755, again: true,
				removed: { ok: true, path: own, onPath: false },
				removedAgain: { ok: false, reason: 'not-installed' },
				foreignKept: '#!/bin/sh\necho mine\n',
				ownGone: true,
				onlyForeign: { ok: false, reason: 'not-ours' },
			});
		} finally {
			await fs.rm(home, { recursive: true, force: true });
		}
	});
});
