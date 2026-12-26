/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IReadFileOptions } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { paradisMarkOrphanTerminalRevivalComplete, paradisResetOrphanTerminalRevivalForTest } from '../../browser/paradisTerminalEditorPark.js';
import { ParadisWorktreeService, paradisClassifyMissingWorktree, paradisVolumeRootOf } from '../../browser/paradisWorktreeService.js';
import { IParadisSpaceNotesService } from '../../common/paradisSpaceNotes.js';
import { IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, paradisWorktreeStateKey } from '../../common/paradisWorkspaceSwitch.js';

const NO_NOTES = upcastPartial<IParadisSpaceNotesService>({ read: () => '' });
const NO_FOCUS = upcastPartial<IHostService>({ onDidChangeFocus: Event.None });

suite('ParadisWorktreeService scan', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	// SPC-08: リポジトリと worktree の読み取りを並べても、一覧は元の順のまま返る（遅く返った方が後ろへずれない）
	test('lists repositories and worktrees in their original order even when earlier reads answer later', async () => {
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider('file', disposables.add(new InMemoryFileSystemProvider())));
		const repositories: IParadisWorkspaceRepository[] = [
			{ id: 'slow', name: 'slow', uri: URI.file('/repos/slow') },
			{ id: 'fast', name: 'fast', uri: URI.file('/repos/fast') },
		];
		// 1 つのリポジトリに、同時に読む数（8）より多い worktree を置く
		const names = Array.from({ length: 10 }, (_, index) => `w${index}`);
		for (const repository of repositories) {
			await fileService.writeFile(joinPath(repository.uri, '.git', 'HEAD'), VSBuffer.fromString(`ref: refs/heads/${repository.id}\n`));
			for (const name of names) {
				const worktree = URI.file(`/worktrees/${repository.id}/${name}`);
				await fileService.writeFile(joinPath(worktree, '.git'), VSBuffer.fromString(`gitdir: ${repository.uri.path}/.git/worktrees/${name}\n`));
				await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'gitdir'), VSBuffer.fromString(`${worktree.path}/.git\n`));
				await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'HEAD'), VSBuffer.fromString(`ref: refs/heads/${name}\n`));
			}
		}
		// 前に並ぶものほど遅く答える（'slow' のリポジトリ全体と、各リポジトリの若い番号の worktree）
		const delayed = new Proxy(fileService, {
			get: (target, key) => key === 'readFile'
				? async (resource: URI, options?: IReadFileOptions) => {
					const worktree = /\/worktrees\/w(?<index>\d+)\//.exec(resource.path)?.groups?.index;
					const base = resource.path.startsWith('/repos/slow/') ? 30 : 0;
					await timeout(base + (worktree !== undefined ? names.length - Number(worktree) : 0));
					return target.readFile(resource, options);
				}
				: Reflect.get(target, key),
		});

		const service = disposables.add(new ParadisWorktreeService(
			delayed,
			upcastPartial<IParadisWorkspaceSwitchService>({
				repositories,
				pendingCommittedRetirementStateKeys: [],
				activeStateKey: undefined,
				onDidChangeRepositories: Event.None,
				onDidSwitchScope: Event.None,
			}),
			disposables.add(new InMemoryStorageService()),
			new TestConfigurationService(),
			new NullLogService(),
			NO_NOTES,
			NO_FOCUS,
		));
		await service.initializationBarrier;

		assert.deepStrictEqual(
			repositories.map(repository => service.getDetectedWorktrees(repository.id).map(worktree => `${worktree.repositoryId}/${basename(worktree.uri)}:${worktree.branch}`)),
			repositories.map(repository => names.map(name => `${repository.id}/${name}:${name}`)),
		);
	});

	test('lists the worktrees of a repository on an SSH host only on that host', async () => {
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider('file', disposables.add(new InMemoryFileSystemProvider())));
		disposables.add(fileService.registerProvider('vscode-remote', disposables.add(new InMemoryFileSystemProvider())));
		const repository: IParadisWorkspaceRepository = { id: 'repo', name: 'repo', uri: URI.parse('vscode-remote://ssh-remote%2Bhost/repos/repo') };
		await fileService.writeFile(joinPath(repository.uri, '.git', 'HEAD'), VSBuffer.fromString('ref: refs/heads/main\n'));
		for (const [name, prefix] of [['a', '/'], ['b', '//'], ['only-local', '//']]) {
			await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'gitdir'), VSBuffer.fromString(`${prefix}worktrees/${name}/.git\n`));
			await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'HEAD'), VSBuffer.fromString(`ref: refs/heads/${name}\n`));
			if (name !== 'only-local') {
				await fileService.writeFile(repository.uri.with({ path: `/worktrees/${name}/.git` }), VSBuffer.fromString(''));
			}
			// 手元にも同じ書き方で届くフォルダを置く
			await fileService.writeFile(URI.from({ scheme: 'file', authority: 'worktrees', path: `/${name}/.git` }), VSBuffer.fromString(''));
		}
		const service = disposables.add(new ParadisWorktreeService(
			fileService,
			upcastPartial<IParadisWorkspaceSwitchService>({
				repositories: [repository],
				pendingCommittedRetirementStateKeys: [],
				activeStateKey: undefined,
				onDidChangeRepositories: Event.None,
				onDidSwitchScope: Event.None,
			}),
			disposables.add(new InMemoryStorageService()),
			new TestConfigurationService(),
			new NullLogService(),
			NO_NOTES,
			NO_FOCUS,
		));
		await service.initializationBarrier;

		assert.deepStrictEqual(service.getDetectedWorktrees('repo').map(worktree => worktree.uri.toString()), [
			'vscode-remote://ssh-remote%2Bhost/worktrees/a',
			'vscode-remote://ssh-remote%2Bhost/worktrees/b',
		]);
	});

	// Q691: 作成元の Issue は既知の 1 件に残り、名前を変えても消えない。台帳を手で書き換えた値は確かめ直す
	test('keeps the origin issue of a known worktree across a rename and drops an origin that is not a github.com URL', async () => {
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider('file', disposables.add(new InMemoryFileSystemProvider())));
		const repository: IParadisWorkspaceRepository = { id: 'repo', name: 'repo', uri: URI.file('/repos/repo') };
		await fileService.writeFile(joinPath(repository.uri, '.git', 'HEAD'), VSBuffer.fromString('ref: refs/heads/main\n'));
		for (const name of ['a', 'b']) {
			const worktree = URI.file(`/worktrees/${name}`);
			await fileService.writeFile(joinPath(worktree, '.git'), VSBuffer.fromString(`gitdir: ${repository.uri.path}/.git/worktrees/${name}\n`));
			await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'gitdir'), VSBuffer.fromString(`${worktree.path}/.git\n`));
			await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'HEAD'), VSBuffer.fromString(`ref: refs/heads/${name}\n`));
		}
		const storage = disposables.add(new InMemoryStorageService());
		const issue = { kind: 'issue', url: 'https://github.com/acme/app/issues/1234', number: 1234, title: 'Fix the list' };
		storage.store('paradis.workspaceSwitch.knownWorktrees', JSON.stringify([
			{ repositoryId: 'repo', path: URI.file('/worktrees/a').toString(), name: 'A', origin: issue },
			{ repositoryId: 'repo', path: URI.file('/worktrees/b').toString(), name: 'B', origin: { kind: 'issue', url: 'https://example.com/x/y/issues/1', number: 1 } },
		]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const service = disposables.add(new ParadisWorktreeService(
			fileService,
			upcastPartial<IParadisWorkspaceSwitchService>({
				repositories: [repository],
				pendingCommittedRetirementStateKeys: [],
				activeStateKey: undefined,
				onDidChangeRepositories: Event.None,
				onDidSwitchScope: Event.None,
			}),
			storage,
			new TestConfigurationService(),
			new NullLogService(),
			NO_NOTES,
			NO_FOCUS,
		));
		await service.initializationBarrier;
		const listed = () => service.getWorktrees('repo').map(worktree => ({ name: worktree.name, origin: worktree.origin?.number }));
		const before = listed();
		// 名前の変更は作成元を持たない値で書き直す（一覧の行の値をそのまま渡す経路もある）
		const a = service.getWorktrees('repo').find(worktree => worktree.name === 'A')!;
		service.addKnownWorktree({ repositoryId: a.repositoryId, name: 'A2', uri: a.uri, branch: a.branch });
		const saved = JSON.parse(storage.get('paradis.workspaceSwitch.knownWorktrees', StorageScope.WORKSPACE) ?? '[]');

		assert.deepStrictEqual({ before, saved: saved.map((entry: { name: string; origin?: unknown }) => ({ name: entry.name, origin: entry.origin })) }, {
			before: [{ name: 'A', origin: 1234 }, { name: 'B', origin: undefined }],
			saved: [{ name: 'A2', origin: issue }, { name: 'B', origin: undefined }],
		});
	});
});

suite('ParadisWorktreeService missing worktrees', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => paradisResetOrphanTerminalRevivalForTest());

	interface IScenario {
		/** 台帳にある worktree（名前 → /wt/<名前>。`/` を含む名前はそのままのパス）。 */
		readonly known: readonly string[];
		/** git の登録（.git/worktrees/<名前>）を置く worktree。gitdir に書くパスは registeredPaths で変えられる。 */
		readonly registered: readonly string[];
		readonly registeredPaths?: ReadonlyMap<string, string>;
		/** gitdir の無い登録（作成の途中・壊れたもの）を置く。 */
		readonly brokenRegistration?: boolean;
		/** フォルダーを置く worktree。 */
		readonly folders: readonly string[];
		/** リポジトリ自体を置かない（外付けのボリュームが外れている・リンク切れ）。 */
		readonly noRepository?: boolean;
		readonly notes?: ReadonlyMap<string, string>;
		readonly retirementData?: ReadonlySet<string>;
		readonly activeStateKey?: string;
	}

	/** 2 回目の refresh（起動直後の 1 回目は片付けを見送る）の後の、台帳と一覧の行。 */
	async function run(scenario: IScenario): Promise<{ readonly initiallyDiscarded: readonly string[]; readonly known: readonly string[]; readonly rows: readonly string[]; readonly discarded: readonly string[] }> {
		// 復元の完了はモジュールの状態なので、ほかのテストの持ち越しを消してから始める
		paradisResetOrphanTerminalRevivalForTest();
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider('file', disposables.add(new InMemoryFileSystemProvider())));
		const repository: IParadisWorkspaceRepository = { id: 'repo', name: 'repo', uri: URI.file('/repo') };
		const worktreeUri = (name: string) => URI.file(name.startsWith('/') ? name : `/wt/${name}`);
		// git worktree remove は親フォルダーを残す
		await fileService.createFolder(URI.file('/wt'));
		if (!scenario.noRepository) {
			await fileService.writeFile(joinPath(repository.uri, '.git', 'HEAD'), VSBuffer.fromString('ref: refs/heads/main\n'));
			// 登録が 1 つも無いときも .git/worktrees は無い（git が消す）
			for (const name of scenario.registered) {
				await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'gitdir'), VSBuffer.fromString(`${scenario.registeredPaths?.get(name) ?? worktreeUri(name).path}/.git\n`));
				await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', name, 'HEAD'), VSBuffer.fromString(`ref: refs/heads/${name}\n`));
			}
		}
		if (scenario.brokenRegistration) {
			await fileService.writeFile(joinPath(repository.uri, '.git', 'worktrees', 'broken', 'HEAD'), VSBuffer.fromString('ref: refs/heads/broken\n'));
		}
		for (const name of scenario.folders) {
			await fileService.writeFile(joinPath(worktreeUri(name), '.git'), VSBuffer.fromString(`gitdir: /repo/.git/worktrees/${name}\n`));
		}
		const storage = disposables.add(new InMemoryStorageService());
		storage.store('paradis.workspaceSwitch.knownWorktrees', JSON.stringify(scenario.known.map(name => ({ repositoryId: 'repo', path: worktreeUri(name).toString(), name }))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const discarded: string[] = [];
		const focus = disposables.add(new Emitter<boolean>());
		const service = disposables.add(new ParadisWorktreeService(
			fileService,
			upcastPartial<IParadisWorkspaceSwitchService>({
				repositories: [repository],
				pendingCommittedRetirementStateKeys: [],
				activeStateKey: scenario.activeStateKey,
				onDidChangeRepositories: Event.None,
				onDidSwitchScope: Event.None,
				hasScopeRetirementData: async (stateKey: string) => scenario.retirementData?.has(stateKey) ?? false,
				discardScopeState: async (stateKey: string) => { discarded.push(stateKey); return true; },
				acknowledgeScopeRetirement: () => { },
			}),
			storage,
			new TestConfigurationService(),
			new NullLogService(),
			upcastPartial<IParadisSpaceNotesService>({ read: (stateKey: string) => scenario.notes?.get(stateKey) ?? '' }),
			upcastPartial<IHostService>({ onDidChangeFocus: focus.event }),
		));
		await service.initializationBarrier;
		// 起動直後（端末の復元の前）は何も外さない
		const initiallyDiscarded = [...discarded];
		// 復元が一巡したら見直す
		const revived = Event.toPromise(service.onDidChangeWorktrees);
		paradisMarkOrphanTerminalRevivalComplete();
		await revived;
		// 窓に戻ってきたときの見直し（結果は変わらない）
		const refreshed = Event.toPromise(service.onDidChangeWorktrees);
		focus.fire(true);
		await refreshed;
		const saved: { name: string }[] = JSON.parse(storage.get('paradis.workspaceSwitch.knownWorktrees', StorageScope.WORKSPACE) ?? '[]');
		return {
			initiallyDiscarded,
			known: saved.map(entry => entry.name),
			rows: service.getWorktrees('repo').map(worktree => `${worktree.name}${worktree.missing ? ' missing' : ''}${worktree.stale ? ' stale' : ''}${worktree.leftoverFolder ? ' leftover' : ''}`),
			discarded: discarded.map(stateKey => stateKey.slice(stateKey.lastIndexOf('/') + 1)),
		};
	}

	const key = (name: string) => paradisWorktreeStateKey(URI.file(`/wt/${name}`));

	test('keeps a gone worktree when git still lists it under another spelling, when a registration cannot be read, or when its parent folder is not there', async () => {
		assert.deepStrictEqual([
			// 台帳はリンク越しのパス、git の登録は実体のパス（外付けのボリュームが外れている）
			await run({ known: ['a'], registered: ['a'], registeredPaths: new Map([['a', '/Volumes/SSD/real/a']]), folders: [] }),
			await run({ known: ['a'], registered: [], folders: [], brokenRegistration: true }),
			// 親フォルダーごと見えない（リンク切れ・外れたドライブ）
			await run({ known: ['/away/a'], registered: [], folders: [] }),
		].map(result => ({ known: result.known, discarded: result.discarded })), [
			{ known: ['a'], discarded: [] },
			{ known: ['a'], discarded: [] },
			{ known: ['/away/a'], discarded: [] },
		]);
	});

	test('removes a worktree whose folder and git worktree are gone, and keeps the others', async () => {
		assert.deepStrictEqual(await run({ known: ['alive', 'gone'], registered: ['alive'], folders: ['alive'] }), {
			initiallyDiscarded: [],
			known: ['alive'],
			rows: ['alive'],
			discarded: ['gone'],
		});
	});

	test('keeps every worktree when the repository itself cannot be seen (a detached volume)', async () => {
		assert.deepStrictEqual(await run({ known: ['a', 'b'], registered: [], folders: [], noRepository: true }), {
			initiallyDiscarded: [],
			known: ['a', 'b'],
			rows: ['a', 'b'],
			discarded: [],
		});
	});

	test('keeps a worktree that git still lists even though its folder is not there', async () => {
		assert.deepStrictEqual(await run({ known: ['a'], registered: ['a'], folders: [] }), {
			initiallyDiscarded: [],
			known: ['a'],
			rows: ['a missing'],
			discarded: [],
		});
	});

	test('keeps a gone worktree with a note, live terminals or editors, or that is on screen, and marks it', async () => {
		assert.deepStrictEqual(await run({
			known: ['note', 'terminal', 'active', 'gone'],
			registered: [],
			folders: [],
			notes: new Map([[key('note'), '- [ ] follow up']]),
			retirementData: new Set([key('terminal')]),
			activeStateKey: key('active'),
		}), {
			initiallyDiscarded: [],
			known: ['note', 'terminal', 'active'],
			rows: ['active missing stale', 'note missing stale', 'terminal missing stale'],
			discarded: ['gone'],
		});
	});

	test('a gone worktree is stale only when git, the folder and the volume all say so', () => {
		assert.deepStrictEqual([
			paradisClassifyMissingWorktree({ registered: false, folderExists: false, volumeVisible: true, parentVisible: true }),
			paradisClassifyMissingWorktree({ registered: true, folderExists: false, volumeVisible: true, parentVisible: true }),
			paradisClassifyMissingWorktree({ registered: false, folderExists: undefined, volumeVisible: true, parentVisible: true }),
			paradisClassifyMissingWorktree({ registered: false, folderExists: false, volumeVisible: false, parentVisible: true }),
			paradisClassifyMissingWorktree({ registered: false, folderExists: false, volumeVisible: undefined, parentVisible: true }),
			paradisClassifyMissingWorktree({ registered: false, folderExists: false, volumeVisible: true, parentVisible: false }),
			paradisVolumeRootOf(URI.file('/Volumes/SSD/github/repo-wt'))?.path,
			paradisVolumeRootOf(URI.file('/media/user/disk/wt'))?.path,
			paradisVolumeRootOf(URI.file('/Users/example/wt'))?.path,
			paradisVolumeRootOf(URI.file('/Volumes/SSD'))?.path,
		], ['stale', 'unconfirmed', 'unconfirmed', 'unconfirmed', 'unconfirmed', 'unconfirmed', '/Volumes/SSD', '/media/user/disk', undefined, undefined]);
	});
});
