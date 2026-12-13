/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ProcessItem } from '../../../../../base/common/processes.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IResolvedProcessInformation } from '../../../../../platform/process/common/process.js';
import { IParadisProcessDetails, IParadisTabSpace, paradisBuildProcessSnapshot, paradisExecutableName, paradisCopyProcessSnapshotMarkdown, paradisProcessSnapshotFileName, paradisProcessSnapshotToMarkdown, paradisRefineProcessInformation } from '../../common/paradisProcessSnapshot.js';
import { paradisParseFootprintOutput, paradisWebviewExtensionId } from '../../common/paradisProcessParsers.js';

const MB = 1024 * 1024;

function item(pid: number, ppid: number, name: string, cmd: string, mem: number, children?: ProcessItem[]): ProcessItem {
	return { pid, ppid, name, cmd, load: 1, mem, ...(children ? { children } : {}) };
}

/** upstream の resolveProcesses() の形。メモリは ps の pmem から戻した 131 MB 刻みの値。 */
function upstreamInfo(): IResolvedProcessInformation {
	const root = item(767, 1, 'para-code', '/Applications/Para Code.app/Contents/MacOS/Para Code', 524 * MB, [
		item(963, 767, 'gpu-process', 'Para Code Helper (GPU) --type=gpu-process', 131 * MB),
		item(1096, 767, 'window', 'Para Code Helper (Renderer) --type=renderer --user-data-dir=/Users/example/Library/Application Support/Para Code', 1180 * MB),
		item(1213, 767, 'utility-process', 'Para Code Helper --type=utility', 655 * MB, [
			item(3231, 1213, 'node /opt/homebrew/bin/aivis-mcp --prelude-dir /Users/example/.para-code/assets', 'node /opt/homebrew/bin/aivis-mcp --prelude-dir /Users/example/.para-code/assets', 0),
		]),
		item(1247, 767, 'utility-process', 'Para Code Helper --type=utility', 131 * MB, [
			item(2338, 1247, '/bin/zsh -il', '/bin/zsh -il', 0, [
				item(90298, 2338, 'claude --resume 3efd9986-14b0-439d-ab88-1597113b622e', 'claude --resume 3efd9986-14b0-439d-ab88-1597113b622e', 262 * MB),
			]),
			item(3438, 1247, '/bin/zsh -il', '/bin/zsh -il', 0, [
				item(91000, 3438, 'node /Users/example/secret-client/server.js --token=abc', 'node /Users/example/secret-client/server.js --token=abc', 0),
			]),
		]),
		item(2001, 767, 'window', 'Para Code Helper (Renderer) --type=renderer', 131 * MB),
		item(2002, 767, 'window', 'Para Code Helper (Renderer) --type=renderer', 131 * MB),
		item(2003, 767, 'window', 'Para Code Helper (Renderer) --type=renderer', 0),
	]);
	return {
		pidToNames: [[1096, 'window [1] (secret-project — para)'], [1213, 'shared-process'], [1247, 'pty-host']],
		processes: [{ name: 'Local', rootProcess: root }],
	};
}

function details(): IParadisProcessDetails {
	return {
		renderers: [
			{ pid: 1096, kind: 'window', windowId: 1 },
			{ pid: 2001, kind: 'browserTab', viewId: 'view-1', url: 'http://localhost:3000/app?session=abc' },
			{ pid: 2002, kind: 'webview', extensionId: 'anthropic.claude-code', url: 'vscode-webview://x/index.html?extensionId=anthropic.claude-code' },
			{ pid: 2002, kind: 'browserTab', viewId: 'view-2', url: 'https://example.com/', subframe: true },
			{ pid: 2003, kind: 'unknown' },
		],
		memory: [
			{ pid: 767, rss: 566 * MB, footprint: 600 * MB },
			{ pid: 963, rss: 100 * MB, footprint: 980 * MB },
			{ pid: 1096, rss: 1148 * MB, footprint: 846 * MB },
			{ pid: 1213, rss: 300 * MB },
			{ pid: 3231, rss: 40 * MB },
			{ pid: 2001, rss: 120 * MB, footprint: 8600 * MB },
			{ pid: 2002, rss: 70 * MB, footprint: 73 * MB },
		],
		footprintAt: 0,
		system: { platform: 'darwin', release: '25.2.0', arch: 'arm64', totalMemory: 128 * 1024 * MB, homeDir: '/Users/example', userName: 'example', hostName: 'Example-MacBook-Pro.local' },
	};
}

const spaces: Record<string, IParadisTabSpace> = { 'view-1': { key: 'space-a', name: 'para' }, 'view-2': { key: 'space-b', name: 'other' } };
const spaceOf = (viewId: string) => spaces[viewId];
const now = new Date(Date.UTC(2026, 11, 13, 3, 4, 5));

suite('paradisProcessSnapshot', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the explorer gets RSS / footprint instead of the coarse ps %MEM, and names for tab, webview and unknown renderers', () => {
		const refined = paradisRefineProcessInformation(upstreamInfo(), details(), spaceOf);
		const root = refined.processes[0].rootProcess as ProcessItem;
		assert.deepStrictEqual({
			memory: root.children!.map(child => [child.pid, Math.round(child.mem / MB)]),
			names: refined.pidToNames,
		}, {
			memory: [[963, 980], [1096, 846], [1213, 300], [1247, 131], [2001, 8600], [2002, 73], [2003, 0]],
			names: [
				[1096, 'window [1] (secret-project — para)'],
				[1213, 'shared-process'],
				[1247, 'pty-host'],
				[2001, '内蔵ブラウザのタブ: localhost:3000（スペース: para）'],
				[2002, 'webview: anthropic.claude-code ほか 1 件'],
				[2003, '描画（持ち主不明。待機中の予備か、閉じかけ）'],
			],
		});
	});

	test('the shared Markdown: redacted, window titles dropped, metric per row', () => {
		const markdown = paradisProcessSnapshotToMarkdown(paradisBuildProcessSnapshot({ info: upstreamInfo(), details: details(), spaceOf, paraCodeVersion: '1.146.0 (para-code@1.146.0.207)', now }));
		assert.deepStrictEqual(markdown.split('\n'), [
			'# Para Code のプロセス',
			'',
			'| 項目 | 値 |',
			'|---|---|',
			'| Para Code の版 | 1.146.0 (para-code@1.146.0.207) |',
			'| OS | darwin 25.2.0 arm64 |',
			'| メモリの総量 | 128.0 GiB |',
			'| 取った時刻 | 2026-12-13T03:04:05.000Z |',
			'| メモリの合計（全行） | 11832 MB |',
			'',
			'| 名前 | 種類 | CPU (%) | メモリ (MB) | 指標 | PID | 親 |',
			'|---|---|---:|---:|---|---:|---:|',
			'| Para Code (main) | main | 1 | 600 | footprint | 767 | 1 |',
			'| └ gpu-process | GPU | 1 | 980 | footprint | 963 | 767 |',
			'| └ window \\[1\\] | 窓 | 1 | 846 | footprint | 1096 | 767 |',
			'| └ shared-process | shared process | 1 | 300 | RSS | 1213 | 767 |',
			'| 　└ node | 子のプロセス | 1 | 40 | RSS | 3231 | 1213 |',
			'| └ pty-host | ターミナルのホスト | 1 | 131 | ps %MEM | 1247 | 767 |',
			'| 　└ zsh | 子のプロセス | 1 | 0 | ps %MEM | 2338 | 1247 |',
			'| 　　└ claude | 子のプロセス | 1 | 262 | ps %MEM | 90298 | 2338 |',
			'| 　└ zsh | 子のプロセス | 1 | 0 | ps %MEM | 3438 | 1247 |',
			'| 　　└ node server.js | 子のプロセス | 1 | 0 | ps %MEM | 91000 | 3438 |',
			'| └ 内蔵ブラウザのタブ: localhost:3000（スペース: para） | 内蔵ブラウザのタブ | 1 | 8600 | footprint | 2001 | 767 |',
			'| └ webview: anthropic.claude-code ほか 1 件 | webview | 1 | 73 | footprint | 2002 | 767 |',
			'| └ 描画（持ち主不明。待機中の予備か、閉じかけ） | 描画（そのほか） | 1 | 0 | ps %MEM | 2003 | 767 |',
			'',
			'指標: footprint は macOS の物理フットプリント（アクティビティモニタの「メモリ」と同じ。圧縮・スワップ分を含む）、RSS は常駐メモリ（圧縮分を含まない）です。',
			'',
			'Para Code 以外のプロセス 5 件は、引数を落として実行ファイルの名前だけにしています（引数にはパスワードや社内のパスが入りうるため）。',
			'',
			'ホームのパスは ~、トークン・鍵・URL のクエリ・ユーザー名らしいものは *** に伏せています。窓のタイトルと内蔵ブラウザのタブのタイトルは出していません。スペースの名前と内蔵ブラウザのタブの host はそのまま出ています。',
			'',
		]);
	});

	test('an agent only sees arguments inside terminals it may read, and tabs of spaces it may read', () => {
		const snapshot = paradisBuildProcessSnapshot({
			info: upstreamInfo(), details: details(), spaceOf, paraCodeVersion: '1.146.0', now,
			restriction: { readableShellPids: new Set([2338]), canReadSpace: space => space?.key === 'space-b' },
		});
		assert.deepStrictEqual({
			rows: snapshot.rows.filter(row => [3231, 90298, 91000, 2001].includes(row.pid)).map(row => [row.pid, row.name, row.space ?? null]),
			notes: snapshot.notes[0],
		}, {
			rows: [
				[3231, 'node', null],
				[90298, 'claude --resume ***', null],
				[91000, 'node server.js', null],
				[2001, '内蔵ブラウザのタブ: ***（スペース: ***）', '***'],
			],
			notes: 'あなたが読めるターミナルの外のプロセス 3 件は、引数を落として実行ファイルの名前だけにしています。',
		});
	});

	test('a child whose arguments mention extension-host is still a child: its arguments never reach the table', () => {
		const info = upstreamInfo();
		const root = info.processes[0].rootProcess as ProcessItem;
		// upstream の findName は知らないコマンドの名前をコマンドライン全体にする
		root.children![3].children![1].children![0] = item(91000, 3438, 'rg -n extension-host /Volumes/Work/acme-internal', 'rg -n extension-host /Volumes/Work/acme-internal', 0);
		const shared = paradisBuildProcessSnapshot({ info, details: details(), spaceOf, paraCodeVersion: '1', now });
		const agent = paradisBuildProcessSnapshot({ info, details: details(), spaceOf, paraCodeVersion: '1', now, restriction: { readableShellPids: new Set([2338]), canReadSpace: () => false } });
		const row = (snapshot: typeof shared) => snapshot.rows.find(candidate => candidate.pid === 91000);
		assert.deepStrictEqual([row(shared)?.name, row(shared)?.kind, row(agent)?.name, row(agent)?.kind], ['rg', 'process', 'rg', 'process']);
	});

	test('executable names keep app names with spaces but never the arguments', () => {
		assert.deepStrictEqual([
			paradisExecutableName('/Applications/Para Code.app/Contents/Frameworks/Para Code Helper (Renderer).app/Contents/MacOS/Para Code Helper (Renderer) --type=renderer'),
			paradisExecutableName('/Applications/Foo.app/Contents/MacOS/foo hunter2pass'),
			paradisExecutableName('/Applications/Tailscale.app/Contents/MacOS/Tailscale login acme-prod -v'),
			paradisExecutableName('"C:\\Program Files\\nodejs\\node.exe" C:\\work\\server.js --token=abc'),
			paradisExecutableName('/opt/homebrew/bin/node /Users/jdoe/acme/scripts/build.mjs --secret x'),
			paradisExecutableName('python3 -u /srv/app/main.py'),
			paradisExecutableName('mysql -u root -pS3cretPw db'),
		], ['Para Code Helper (Renderer)', 'foo', 'Tailscale', 'node.exe server.js', 'node build.mjs', 'python3 main.py', 'mysql']);
	});

	test('copy writes the same Markdown to the clipboard; file name; parsers', async () => {
		const written: string[] = [];
		const markdown = await paradisCopyProcessSnapshotMarkdown({ captureMarkdown: async () => '# x\n' }, { writeText: async text => { written.push(text); } });
		assert.deepStrictEqual({
			markdown,
			written,
			fileName: paradisProcessSnapshotFileName(new Date(2026, 11, 3, 9, 5)),
			footprint: [...paradisParseFootprintOutput([
				'Para Code Helper (Renderer) [1096]: 64-bit    Footprint: 887901952 B (16384 bytes per page)',
				'Para Code Helper [963]: 64-bit    Footprint: 1027360520 B (16384 bytes per page)',
				'Summary Footprint: 3788761704 B',
			].join('\n'))],
			extension: [
				paradisWebviewExtensionId('vscode-webview://abc/index.html?id=1&extensionId=anthropic.claude-code&purpose=webviewView'),
				paradisWebviewExtensionId('vscode-webview://abc/index.html?id=1'),
				paradisWebviewExtensionId('vscode-webview://abc/index.html?extensionId=%3Cscript%3E'),
			],
		}, {
			markdown: '# x\n',
			written: ['# x\n'],
			fileName: 'para-code-processes-20261203-0905.md',
			footprint: [[1096, 887901952], [963, 1027360520]],
			extension: ['anthropic.claude-code', undefined, undefined],
		});
	});

	test('without main details (older main), the explorer keeps the upstream values', () => {
		const info = upstreamInfo();
		assert.strictEqual(paradisRefineProcessInformation(info, undefined, spaceOf), info);
	});
});
