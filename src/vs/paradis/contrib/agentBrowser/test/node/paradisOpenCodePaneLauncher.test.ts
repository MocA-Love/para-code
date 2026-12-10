/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { promisify } from 'util';
import { isWindows } from '../../../../../base/common/platform.js';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';

const execFileAsync = promisify(execFile);

// Records each invocation (arguments and OPENCODE_CONFIG_CONTENT). `--help` answers the launcher's probe: it lists
// `--standalone` like OpenCode 2.x, or not with PARADIS_TEST_OPENCODE_V1=1 (OpenCode 1.x).
const FAKE_OPENCODE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
	process.stdout.write(process.env.PARADIS_TEST_OPENCODE_V1 === '1' ? 'USAGE\\n  opencode [flags]\\n' : 'FLAGS\\n  --standalone   Run with a private server\\n');
} else {
	fs.appendFileSync(process.env.PARADIS_TEST_RECORD, JSON.stringify({ args, config: process.env.OPENCODE_CONFIG_CONTENT ?? null }) + '\\n');
}
`;

interface IRecord {
	readonly args: readonly string[];
	readonly config: string | null;
}

(isWindows ? suite.skip : suite)('ParadisOpenCodePaneLauncher', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	let root: string;
	let record: string;
	const launcher = join(process.cwd(), 'resources', 'paradis', 'bin', 'opencode');
	const pluginDir = join(process.cwd(), 'resources', 'paradis', 'opencode-plugin');

	setup(async () => {
		root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'paradis-opencode-launcher-')));
		record = join(root, 'record.jsonl');
		await fs.mkdir(join(root, 'bin'));
		await fs.writeFile(join(root, 'bin', 'opencode'), FAKE_OPENCODE, { mode: 0o755 });
		await fs.mkdir(join(root, 'project'));
	});
	teardown(async () => { await fs.rm(root, { recursive: true, force: true }); });

	async function run(args: readonly string[], env: Record<string, string | undefined> = {}): Promise<IRecord> {
		const base: Record<string, string | undefined> = {
			PATH: `${join(process.cwd(), 'resources', 'paradis', 'bin')}:${join(root, 'bin')}:${process.env.PATH ?? ''}`,
			PARADIS_TEST_RECORD: record,
			PARA_CODE_TERMINAL_PANE_ID: 'pane-token',
			PARA_CODE_MCP_PORT_FILE: join(root, 'port.json'),
			OPENCODE_CONFIG_CONTENT: undefined,
		};
		const merged: NodeJS.ProcessEnv = { ...process.env };
		for (const [key, value] of Object.entries({ ...base, ...env })) {
			if (value === undefined) {
				delete merged[key];
			} else {
				merged[key] = value;
			}
		}
		await fs.rm(record, { force: true });
		await execFileAsync(launcher, [...args], { env: merged, cwd: root });
		const lines = (await fs.readFile(record, 'utf8')).split('\n').filter(line => line.length > 0);
		return JSON.parse(lines[lines.length - 1]) as IRecord;
	}

	test('starts the TUI with a private server and the Para Code plugin, and runs everything else as typed', async () => {
		const plugin = JSON.stringify({ plugins: [pluginDir] });
		assert.deepStrictEqual({
			tui: await run([]),
			continued: await run(['-c', '--session', 'ses_1', '--prompt', 'hello world']),
			directory: await run([join(root, 'project')]),
			standalone: await run(['--standalone']),
			run: await run(['run', 'hello']),
			subcommandNamedLikeFolder: await (async () => { await fs.mkdir(join(root, 'models'), { recursive: true }); return run(['models']); })(),
			server: await run(['--server', 'http://127.0.0.1:4096']),
			version: await run(['--version']),
			v1: await run([], { PARADIS_TEST_OPENCODE_V1: '1' }),
			outsidePane: await run([], { PARA_CODE_TERMINAL_PANE_ID: undefined }),
			userConfig: await run([], { OPENCODE_CONFIG_CONTENT: '{"model":"x/y"}' }),
		}, {
			tui: { args: ['--standalone'], config: plugin },
			continued: { args: ['--standalone', '-c', '--session', 'ses_1', '--prompt', 'hello world'], config: plugin },
			directory: { args: ['--standalone', join(root, 'project')], config: plugin },
			standalone: { args: ['--standalone'], config: plugin },
			run: { args: ['run', 'hello'], config: null },
			subcommandNamedLikeFolder: { args: ['models'], config: null },
			server: { args: ['--server', 'http://127.0.0.1:4096'], config: null },
			version: { args: ['--version'], config: null },
			v1: { args: [], config: null },
			outsidePane: { args: [], config: null },
			userConfig: { args: [], config: '{"model":"x/y"}' },
		});
	});
});
