/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { posix } from '../../../../../base/common/path.js';
import { basename, extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotification, INotificationService } from '../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { PromptInputState } from '../../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IPathService } from '../../../../../workbench/services/path/common/pathService.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { ParadisAgentStatus } from '../../../agentBrowser/common/paradisAgentBrowser.js';
import { IParadisPaneTokenService } from '../../../agentBrowser/browser/paradisPaneTokenService.js';
import { IParadisAgentModelCatalogService } from '../../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { IParadisDialogService } from '../../../confirmDialog/browser/paradisDialogService.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { IParadisSpaceSectionsService } from '../../../workspaceSwitch/common/paradisSpaceSections.js';
import { IParadisWorkspaceSectionsService } from '../../../workspaceSwitch/common/paradisWorkspaceSections.js';
import { IParadisAgentStatusStore, IParadisTerminalScopeService, IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { PARADIS_DEFAULT_AGENT_COMMANDS } from '../../../workspaceSwitch/common/paradisWorktreeCreate.js';
import {
	PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING,
	PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING,
	PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING,
	PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE,
	PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING,
	PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING,
	PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING,
	ParadisAgentIdeRequest,
	ParadisAgentIdeResult,
} from '../../common/paradisAgentIde.js';
import { ParadisAgentIdeChannel, paradisAgentIdeTerminalId } from '../../electron-browser/paradisAgentIdeChannel.js';
import { IParadisAgentSpaceInspection, ParadisAgentSpaceRemoval, paradisCountAgentSpaceIgnoredSecrets, paradisFingerprintAgentSpace, paradisInspectAgentSpace, paradisRemoveAgentSpace } from '../../electron-browser/paradisAgentIdeRemoveSpace.js';
import { IParadisCloseWhenDoneService } from '../../../scheduledRuns/electron-browser/paradisCloseWhenDone.js';
import { IParadisProcessSnapshotRestriction } from '../../../processSnapshot/common/paradisProcessSnapshot.js';
import { IParadisProcessSnapshotService } from '../../../processSnapshot/electron-browser/paradisProcessSnapshotService.js';

const REPOSITORY = { id: 'repo-1', name: 'para-code', uri: URI.file('/repo') };
const WORKTREE = { repositoryId: 'repo-1', name: 'feature', uri: URI.file('/repo-worktrees/feature') };
const WORKTREE_KEY = `worktree:${WORKTREE.uri.toString()}`;
const OTHER_REPOSITORY = { id: 'repo-2', name: 'other', uri: URI.file('/other') };
const OTHER_WORKTREE = { repositoryId: 'repo-2', name: 'review', uri: URI.file('/other-worktrees/review') };
const OTHER_WORKTREE_KEY = `worktree:${OTHER_WORKTREE.uri.toString()}`;
/** フォルダーも git の登録も無くなったワークツリー（一覧に印で残っている）。 */
const GONE_WORKTREE = { repositoryId: 'repo-1', name: 'gone', uri: URI.file('/repo-worktrees/gone'), missing: true, stale: true };
const GONE_WORKTREE_KEY = `worktree:${GONE_WORKTREE.uri.toString()}`;
/** フォルダーが見えないが、外付けのボリュームが外れているだけかもしれないワークツリー（stale ではない）。 */
const UNSURE_WORKTREE = { repositoryId: 'repo-1', name: 'unsure', uri: URI.file('/repo-worktrees/unsure'), missing: true };
const UNSURE_WORKTREE_KEY = `worktree:${UNSURE_WORKTREE.uri.toString()}`;
const NEW_WORKTREE_URI = URI.file('/repo-worktrees/child');
const NEW_WORKTREE_KEY = `worktree:${NEW_WORKTREE_URI.toString()}`;

/** 試験のファイルシステム: パス → フォルダかファイル。`.git` はフォルダとして置く。 */
const FILES: ReadonlyMap<string, 'folder' | 'file'> = new Map([
	['/repo', 'folder'], ['/repo/.git', 'folder'], ['/repo-worktrees/feature', 'folder'], ['/other', 'folder'],
	['/work/tools', 'folder'], ['/work/tools/.git', 'folder'], ['/work/notes', 'folder'], ['/work/readme.txt', 'file'],
	['/work/link-to-repo', 'folder'],
	// create_space が返すパスと、git の一覧が持つ（リンクを解いた）パス
	['/repo-worktrees/child', 'folder'], ['/private/repo-worktrees/child', 'folder'],
	// ホームの下からホームの外へ出るリンク（create_space の location）
	['/Users/example', 'folder'], ['/Users/example/escape', 'folder'], ['/outside', 'folder'],
]);
/** シンボリックリンク（リンク → 実体）。 */
const LINKS: ReadonlyMap<string, string> = new Map([['/work/link-to-repo', '/repo'], ['/repo-worktrees/child', '/private/repo-worktrees/child'], ['/Users/example/escape', '/outside']]);
/** git の一覧がリンクを解いて持つ、作ったワークツリーのパス。 */
const LISTED_NEW_WORKTREE_URI = URI.file('/private/repo-worktrees/child');

interface IFakeTerminal {
	readonly instanceId: number;
	readonly token: string;
	readonly space: string;
	readonly sent: { text: string; bracketed: boolean | undefined }[];
	status?: ParadisAgentStatus;
	/** 前面で動いているコマンド（エージェントなら 'claude'）。 */
	executing: string | undefined;
	bracketedPaste: boolean;
	/** Text shown on the second screen line (default `line <n>`). */
	screenText?: string;
	/** Whether shell integration (command detection) is present. */
	shellIntegration: boolean;
	/** The shell's command line as seen by shell integration (undefined: not at a prompt). */
	promptLine?: string;
	/** The terminal title (default `Terminal <n>`). Programs in the terminal can set it. */
	title?: string;
	disposed: boolean;
}

suite('ParadisAgentIdeChannel', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { drafts?: Record<string, string>; ignoredSecrets?: number | Error | (number | Error)[]; onTouchId?: () => void; fingerprints?: (string | Error)[]; touchId?: 'ok' | 'failed' | 'unavailable'; actionsEnabled?: boolean; scope?: 'space' | 'window'; readOtherSpaces?: boolean; shellCommands?: boolean; forceRemove?: boolean; markAgentInput?: boolean; storage?: InMemoryStorageService; otherRepository?: boolean; closeWhenDoneCallers?: readonly string[]; goneWorktrees?: boolean; confirm?: boolean; activeStateKey?: string; existingCreatedWorktree?: boolean; listedThroughSymlink?: boolean | 'otherRepository'; inspection?: Partial<IParadisAgentSpaceInspection>; onInspect?: (env: { add: (instanceId: number, space: string) => unknown }) => void; removal?: ParadisAgentSpaceRemoval } = {}) {
		const terminals: IFakeTerminal[] = [];
		const instances = new Map<number, ITerminalInstance>();
		const onDidDisposeInstance = store.add(new Emitter<ITerminalInstance>());
		const add = (instanceId: number, space: string, status?: ParadisAgentStatus, executing: string | null = 'claude') => {
			const fake: IFakeTerminal = { instanceId, token: `token-${instanceId}`, space, sent: [], status, executing: executing ?? undefined, bracketedPaste: true, shellIntegration: true, disposed: false };
			terminals.push(fake);
			const instance = upcastPartial<ITerminalInstance>({
				instanceId,
				processId: 1000 + instanceId,
				get title() { return fake.title ?? `Terminal ${instanceId}`; },
				get isDisposed() { return fake.disposed; },
				capabilities: upcastPartial<ITerminalInstance['capabilities']>({
					get: ((capability: TerminalCapability) => capability === TerminalCapability.CommandDetection && fake.shellIntegration ? { executingCommand: fake.executing, promptInputModel: fake.promptLine !== undefined ? { state: PromptInputState.Input, prefix: fake.promptLine, suffix: '' } : { state: PromptInputState.Unknown, prefix: '', suffix: '' } } : undefined) as ITerminalInstance['capabilities']['get'],
				}),
				xterm: {
					raw: {
						rows: 2,
						buffer: { active: { length: 2, getLine: (y: number) => ({ isWrapped: false, translateToString: () => y === 1 && fake.screenText ? fake.screenText : `line ${y}` }) } },
						get modes() { return { bracketedPasteMode: fake.bracketedPaste, applicationCursorKeysMode: false }; },
					},
				} as unknown as ITerminalInstance['xterm'],
				sendText: async (text: string, _execute: boolean, bracketed?: boolean) => { fake.sent.push({ text, bracketed }); },
				dispose: () => { fake.disposed = true; onDidDisposeInstance.fire(instance); },
			});
			instances.set(instanceId, instance);
			return fake;
		};
		const live = () => terminals.filter(terminal => !terminal.disposed);
		const configuration = new TestConfigurationService({
			[PARADIS_AGENT_IDE_ALLOW_ACTIONS_SETTING]: options.actionsEnabled ?? true,
			[PARADIS_AGENT_IDE_ACTION_SCOPE_SETTING]: options.scope ?? 'space',
			[PARADIS_AGENT_IDE_READ_OTHER_SPACES_SETTING]: options.readOtherSpaces ?? false,
			[PARADIS_AGENT_IDE_ALLOW_SHELL_COMMANDS_SETTING]: options.shellCommands ?? false,
			[PARADIS_AGENT_IDE_FORCE_REMOVE_OWN_SPACES_SETTING]: options.forceRemove ?? false,
			// 既定（未設定）は印を付ける。設定したときだけ値を入れる
			...(options.markAgentInput !== undefined ? { [PARADIS_AGENT_IDE_MARK_AGENT_INPUT_SETTING]: options.markAgentInput } : {}),
		});
		const commands: unknown[][] = [];
		const notifications: INotification[] = [];
		// もう 1 つのリポジトリと、その中身だけを持つセクション（範囲の外の相手）
		const repositories: IParadisWorkspaceRepository[] = options.otherRepository ? [REPOSITORY, OTHER_REPOSITORY] : [REPOSITORY];
		const added: string[] = [];
		let goneWorktrees: IParadisWorktree[] = options.goneWorktrees ? [GONE_WORKTREE, UNSURE_WORKTREE] : [];
		const removedFromList: string[] = [];
		const dialogs: string[] = [];
		const dialogTokens: ({ isCancellationRequested: boolean } | undefined)[] = [];
		const touchIdReasons: string[] = [];
		// create_space で作ったワークツリー（作成のフローの偽物が足す。確認なしの削除で消える）
		let createdWorktrees: IParadisWorktree[] = options.existingCreatedWorktree ? [{ repositoryId: REPOSITORY.id, name: 'child', branch: 'child', uri: NEW_WORKTREE_URI }] : [];
		// 確認なしの削除に渡された引数（ワークツリーの名前・force・消すブランチ）
		const silentRemovals: { name: string; force: boolean; branch: string | undefined }[] = [];
		// worktree の作成フローに渡された置き場所
		const worktreeParents: (string | undefined)[] = [];
		const createdIn = (repositoryId: string) => createdWorktrees.filter(worktree => worktree.repositoryId === repositoryId);
		const worktreesOf = (repositoryId: string): IParadisWorktree[] => repositoryId === REPOSITORY.id ? [WORKTREE, ...createdIn(repositoryId), ...goneWorktrees] : repositoryId === OTHER_REPOSITORY.id && options.otherRepository ? [OTHER_WORKTREE, ...createdIn(repositoryId)] : [];
		let projectSections = options.otherRepository ? [{ id: 'project-2', name: 'Other' }] : [];
		let spaceSections = options.otherRepository ? [{ id: 'inside-2', name: 'Review', repositoryId: OTHER_REPOSITORY.id }] : [];
		const repositoryMember = new Map<string, string>(options.otherRepository ? [[OTHER_REPOSITORY.id, 'project-2']] : []);
		const worktreeMember = new Map<string, string>(options.otherRepository ? [[OTHER_WORKTREE.uri.toString(), 'inside-2']] : []);
		const setMember = (members: Map<string, string>, key: string, sectionId: string | undefined) => {
			if (sectionId === undefined) {
				members.delete(key);
			} else {
				members.set(key, sectionId);
			}
		};
		const storage = options.storage ?? store.add(new InMemoryStorageService());
		let launches = 0;
		// 「終わったら閉じる」で見張っているペイントークン
		const closeWhenDone = new Set<string>(options.closeWhenDoneCallers ?? []);
		// get_process_snapshot に渡された読める範囲
		const snapshotRestrictions: IParadisProcessSnapshotRestriction[] = [];
		const channel = store.add(new ParadisAgentIdeChannel(
			upcastPartial<IParadisPaneTokenService>({
				getTokenForInstance: (instanceId: number) => live().find(terminal => terminal.instanceId === instanceId)?.token,
				getInstanceForToken: (token: string) => live().find(terminal => terminal.token === token)?.instanceId,
			}),
			upcastPartial<IWorkspaceContextService>({ getWorkspace: () => ({ id: 'workspace-1', folders: [] }) as never }),
			upcastPartial<IMainProcessService>({ getChannel: () => ({ call: async (_method: string, reason: string) => { touchIdReasons.push(reason); options.onTouchId?.(); return options.touchId ?? 'ok'; } }) as never }),
			upcastPartial<ITerminalService>({
				get instances() { return live().map(terminal => instances.get(terminal.instanceId)!); },
				safeDisposeTerminal: async (instance: ITerminalInstance) => instance.dispose(),
				onDidDisposeInstance: onDidDisposeInstance.event,
				whenConnected: Promise.resolve(),
			}),
			upcastPartial<ITerminalGroupService>({ paradisParkedGroups: [] }),
			upcastPartial<ITerminalEditorService>({}),
			upcastPartial<IParadisTerminalScopeService>({
				isSharedPanelTerminal: () => false,
				getStateKeyForInstance: (instanceId: number) => terminals.find(terminal => terminal.instanceId === instanceId)?.space,
				// 記録の無いものを今のスペースと答える本物の挙動（strict では使わない）
				resolveScope: () => ({ kind: 'managed', stateKey: REPOSITORY.id }),
			}),
			upcastPartial<IParadisWorkspaceSwitchService>({
				repositories, activeStateKey: options.activeStateKey ?? REPOSITORY.id, onDidRetireScope: Event.None,
				addRepository: async (uri: URI, name?: string) => {
					// 本物と同じく、登録の途中で待ちが入る（重なった呼び出しが確認と追加の間に割り込める）
					await Promise.resolve();
					const repository = { id: `added-${added.length + 1}`, name: name ?? basename(uri), uri };
					added.push(uri.path);
					repositories.push(repository);
					return repository;
				},
			}),
			upcastPartial<IParadisWorktreeService>({
				getWorktrees: worktreesOf,
				isWorktreeListComplete: () => true,
				removeKnownWorktree: async (worktree: IParadisWorktree) => {
					removedFromList.push(worktree.name);
					goneWorktrees = goneWorktrees.filter(candidate => candidate.name !== worktree.name);
					return true;
				},
			}),
			upcastPartial<IParadisAgentStatusStore>({
				getInstanceStatus: (instanceId: number) => terminals.find(terminal => terminal.instanceId === instanceId)?.status,
				isAgentInstance: () => false,
				onDidChangeAgentStatuses: Event.None,
			}),
			upcastPartial<IParadisAgentModelCatalogService>({ getAgentTemplates: () => PARADIS_DEFAULT_AGENT_COMMANDS }),
			configuration,
			upcastPartial<ICommandService>({ executeCommand: async (...args: unknown[]) => { commands.push(args); return undefined; } }),
			upcastPartial<IInstantiationService>({
				invokeFunction: (async (fn: unknown, request: { stateKey?: string; repositoryId?: string; agentId?: string }, ...rest: unknown[]) => {
					if (fn === paradisFingerprintAgentSpace) {
						return options.fingerprints?.shift() ?? 'same';
					}
					if (fn === paradisCountAgentSpaceIgnoredSecrets) {
						return Array.isArray(options.ignoredSecrets) ? options.ignoredSecrets.shift() ?? 0 : options.ignoredSecrets ?? 0;
					}
					if (fn === paradisInspectAgentSpace) {
						options.onInspect?.({ add: (instanceId, space) => add(instanceId, space) });
						return { changedFiles: 0, locked: false, teardownScript: false, ...options.inspection };
					}
					if (fn === paradisRemoveAgentSpace) {
						const [worktree, , force, branch, beforeRemoval] = rest as [IParadisWorktree, ReadonlySet<string>, boolean, string | undefined, () => Promise<string | undefined>];
						const blocked = await beforeRemoval();
						if (blocked !== undefined) {
							return { kind: 'ask', reason: blocked };
						}
						silentRemovals.push({ name: worktree.name, force, branch });
						const removal = options.removal ?? { kind: 'removed', ...(branch !== undefined ? { deletedBranch: branch } : {}) };
						if (removal.kind === 'removed') {
							createdWorktrees = createdWorktrees.filter(candidate => candidate.name !== worktree.name);
						}
						return removal;
					}
					if (request.repositoryId !== undefined) {
						worktreeParents.push((request as { worktreeParent?: URI }).worktreeParent?.path);
						// worktree の作成フロー: 新しいスペースを作り、頼まれたらエージェントを起動したことにする
						const worktree = { repositoryId: request.repositoryId, name: 'child', branch: 'child', uri: NEW_WORKTREE_URI };
						// 一覧は、後で git の一覧（リンクを解いたパス）に置き換わることがある
						createdWorktrees = [options.listedThroughSymlink ? { ...worktree, uri: LISTED_NEW_WORKTREE_URI, ...(options.listedThroughSymlink === 'otherRepository' ? { repositoryId: OTHER_REPOSITORY.id } : {}) } : worktree];
						const created = request.agentId !== 'none' ? add(20, NEW_WORKTREE_KEY) : undefined;
						return { name: 'child', branch: 'child', worktree, ...(created ? { agent: { instanceId: created.instanceId, paneToken: created.token } } : {}) };
					}
					launches++;
					const created = add(10 + launches, request.stateKey!);
					return { instanceId: created.instanceId, paneToken: created.token };
				}) as unknown as IInstantiationService['invokeFunction'],
			}),
			upcastPartial<INotificationService>({ notify: (notification: INotification) => { notifications.push(notification); return undefined!; } }),
			storage,
			upcastPartial<ILifecycleService>({ willShutdown: false }),
			new NullLogService(),
			upcastPartial<IParadisWorkspaceSectionsService>({
				groups: () => projectSections.map(section => ({ section, repositories: repositories.filter(repository => repositoryMember.get(repository.id) === section.id) })),
				isCollapsed: () => false,
				setCollapsed: () => { },
				sectionOf: (repositoryId: string) => repositoryMember.get(repositoryId),
				moveRepositoryToSection: (repositoryId: string, sectionId: string | undefined) => { setMember(repositoryMember, repositoryId, sectionId); },
				removeSection: (sectionId: string) => { projectSections = projectSections.filter(section => section.id !== sectionId); },
			}),
			upcastPartial<IParadisSpaceSectionsService>({
				createSection: () => undefined,
				sectionsOf: (repositoryId: string) => spaceSections.filter(section => section.repositoryId === repositoryId),
				orderedWorktrees: worktreesOf,
				isCollapsed: () => false,
				setCollapsed: () => { },
				sectionOf: (worktree: IParadisWorktree) => worktreeMember.get(worktree.uri.toString()),
				moveSpaceToSection: (worktree: IParadisWorktree, sectionId: string | undefined) => { setMember(worktreeMember, worktree.uri.toString(), sectionId); },
				removeSection: (_repositoryId: string, sectionId: string) => { spaceSections = spaceSections.filter(section => section.id !== sectionId); },
			}),
			upcastPartial<IParadisDialogService>({
				confirm: async (confirmation: { message: string; token?: { isCancellationRequested: boolean } }) => {
					dialogs.push(confirmation.message);
					dialogTokens.push(confirmation.token);
					return { confirmed: options.confirm ?? true };
				},
			}),
			upcastPartial<IHostService>({ hasFocus: true }),
			upcastPartial<IFileService>({
				stat: async (resource: URI) => {
					const kind = FILES.get(resource.path);
					if (kind === undefined) {
						throw new Error('not found');
					}
					return upcastPartial<IFileStatWithMetadata>({ resource, isDirectory: kind === 'folder', isFile: kind === 'file' });
				},
				exists: async (resource: URI) => FILES.has(resource.path),
				realpath: async (resource: URI) => FILES.has(resource.path) ? resource.with({ path: LINKS.get(resource.path) ?? resource.path }) : undefined,
			}),
			upcastPartial<IPathService>({ userHome: (async () => URI.file('/Users/example')) as IPathService['userHome'], path: Promise.resolve(posix) }),
			upcastPartial<IUriIdentityService>({ extUri }),
			upcastPartial<IParadisCloseWhenDoneService>({ watch: (paneToken: string) => { closeWhenDone.add(paneToken); }, isWatched: (paneToken: string) => closeWhenDone.has(paneToken) }),
			upcastPartial<IParadisProcessSnapshotService>({
				capture: async (restriction?: IParadisProcessSnapshotRestriction) => {
					snapshotRestrictions.push(restriction!);
					return { capturedAt: '2026-12-13T00:00:00.000Z', paraCodeVersion: '1.0.0', os: 'darwin', totalMemory: 0, rows: [], notes: [] };
				},
			}),
			upcastPartial<ISharedProcessService>({ getChannel: () => ({ call: async (_method: string, paneToken: string) => options.drafts?.[paneToken] ?? 'unknown' }) as never }),
		));
		const caller = add(1, REPOSITORY.id);
		const sameSpace = add(2, REPOSITORY.id);
		const otherSpace = add(3, WORKTREE_KEY);
		return { channel, caller, sameSpace, otherSpace, add, commands, notifications, storage, added, closeWhenDone, snapshotRestrictions, removedFromList, dialogs, dialogTokens, silentRemovals, live, worktreeParents, touchIdReasons };
	}

	const id = (terminal: IFakeTerminal) => paradisAgentIdeTerminalId(terminal.token);
	const outcome = (result: ParadisAgentIdeResult) => result.ok ? 'ok' : result.error;

	test('ids are stable and do not contain the pane token', () => {
		assert.deepStrictEqual(
			{ stable: paradisAgentIdeTerminalId('secret') === paradisAgentIdeTerminalId('secret'), shape: /^t_[0-9a-f]{12}$/.test(paradisAgentIdeTerminalId('secret')), leaks: paradisAgentIdeTerminalId('secret').includes('secret') },
			{ stable: true, shape: true, leaks: false },
		);
	});

	test('an outside terminal lists and reads every terminal of its own window through runForClient only, cannot run other reads, and cannot pose as a client through run', async () => {
		const narrow = setup();
		const call = (method: string, args: unknown[]) => narrow.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, method, args);
		const listed = await call('runForClient', ['0123456789abcdef', { op: 'listTerminals' }, 'workspace-1']);
		const otherWorkspace = await call('runForClient', ['0123456789abcdef', { op: 'listTerminals' }, 'workspace-2']);
		const readOp = await call('runForClient', ['0123456789abcdef', { op: 'readTerminal', terminal: id(narrow.otherSpace), scrollbackLines: 0 }, 'workspace-1']);
		const probeOp = await call('runForClient', ['0123456789abcdef', { op: 'probeTerminal', terminal: id(narrow.otherSpace) }, 'workspace-1']);
		const unknownTerminal = await call('runForClient', ['0123456789abcdef', { op: 'readTerminal', terminal: 't_000000000000', scrollbackLines: 0 }, 'workspace-1']);
		const posing = await call('run', ['cli-client:0123456789abcdef', { op: 'listTerminals' }]);
		const rows = listed.ok ? (listed.data as { terminals: { space: string; can_send: boolean }[] }).terminals : [];
		assert.deepStrictEqual({
			listed: [listed.ok, rows.length, rows.some(row => row.space !== REPOSITORY.id), rows.every(row => !row.can_send)],
			otherWorkspace: otherWorkspace.ok,
			readOp: [readOp.ok, (readOp.data as { id?: string } | undefined)?.id === id(narrow.otherSpace)],
			probeOp: [probeOp.ok, probeOp.error?.startsWith('Outside terminals cannot run probeTerminal')],
			unknownTerminal: unknownTerminal.ok,
			posing: posing.ok,
		}, {
			listed: [true, 3, true, true],
			otherWorkspace: false,
			readOp: [true, true],
			probeOp: [false, true],
			unknownTerminal: false,
			posing: false,
		});
	});

	test('an outside terminal allowed to act creates a space without an agent in any repository of its window, removes only its own clean space, and keeps its ledger', async () => {
		const env = setup();
		const call = (request: object, tier = 'act', name = 'Warp') => env.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', tier, name]);
		const readOnly = await call({ op: 'createSpace', repository: REPOSITORY.id }, 'read');
		const withAgent = await call({ op: 'createSpace', repository: REPOSITORY.id, agent: 'claude' });
		const withSetup = await call({ op: 'createSpace', repository: REPOSITORY.id, runSetup: true });
		const noRepository = await call({ op: 'createSpace' });
		const created = await call({ op: 'createSpace', repository: REPOSITORY.id }, 'act', '[Warp](command:x)');
		const readOther = await call({ op: 'readTerminal', terminal: id(env.otherSpace), scrollbackLines: 0 });
		const others = await call({ op: 'removeSpace', space: WORKTREE_KEY });
		const removed = await call({ op: 'removeSpace', space: NEW_WORKTREE_KEY });
		assert.deepStrictEqual({
			readOnly: [readOnly.ok, readOnly.error?.startsWith('Outside terminals cannot run createSpace')],
			withAgent: [withAgent.ok, withAgent.error?.startsWith('This terminal was not allowed to start agents')],
			withSetup: withSetup.ok,
			noRepository: [noRepository.ok, noRepository.error?.startsWith('Pass "repository"')],
			created: created.ok ? (created.data as { space: string }).space : created.error,
			notifiedByName: env.notifications.some(notification => typeof notification.message === 'string' && notification.message.includes('「Warpcommand:x」')),
			readOther: readOther.ok,
			others: others.ok,
			removed: removed.ok ? (removed.data as { removed: boolean }).removed : removed.error,
		}, {
			readOnly: [false, true],
			withAgent: [false, true],
			withSetup: false,
			noRepository: [false, true],
			created: NEW_WORKTREE_KEY,
			notifiedByName: true,
			readOther: true,
			others: false,
			removed: true,
		});
	});

	test('an outside terminal asks for Touch ID each time it opens a shell, runs setup, or removes its space with changes, and does nothing when it fails', async () => {
		const run = async (touchId: 'ok' | 'failed', shellCommands: boolean, forceRemove = false) => {
			const env = setup({ touchId, shellCommands, forceRemove, inspection: { changedFiles: 2 } });
			const call = (request: object) => env.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', 'act', 'Warp', { kind: 'person' }]);
			const shell = await call({ op: 'createTerminal', space: REPOSITORY.id });
			const setupSpace = await call({ op: 'createSpace', repository: REPOSITORY.id, runSetup: true });
			const forced = await call({ op: 'removeSpace', space: NEW_WORKTREE_KEY, force: true });
			return {
				// the test services cannot open a terminal, so getting that far means the checks passed
				shell: shell.ok || shell.error?.includes('createTerminal is not a function') ? 'reached the opening' : shell.error,
				setup: setupSpace.ok ? 'ok' : setupSpace.error,
				forced: forced.ok ? Object.keys(forced.data as object).filter(key => key === 'removed' || key === 'requested') : forced.error,
				silent: env.silentRemovals.map(removal => removal.force),
				touchIdReasons: env.touchIdReasons.length,
			};
		};
		const shellOff = await run('ok', false);
		assert.deepStrictEqual({
			allowed: await run('ok', true),
			allowedEvenWithForceSetting: (await run('ok', true, true)).touchIdReasons,
			failed: await run('failed', true),
			shellOff: [shellOff.shell, shellOff.setup, shellOff.touchIdReasons],
		}, {
			allowed: { shell: 'reached the opening', setup: 'ok', forced: ['removed'], silent: [true], touchIdReasons: 3 },
			allowedEvenWithForceSetting: 3,
			failed: {
				shell: 'The user did not confirm with Touch ID, so Para Code did not open the terminal.',
				setup: 'The user did not confirm with Touch ID, so Para Code did not create the space.',
				forced: 'You can only ask to remove spaces that you created with create_space, or spaces listed in missing_spaces of list_spaces.',
				silent: [],
				touchIdReasons: 2,
			},
			shellOff: [PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE, PARADIS_AGENT_IDE_CLIENT_SHELL_DISABLED_MESSAGE, 0],
		});
	});

	test('an outside terminal sends to a terminal only after Touch ID that shows the terminal, the space and the text, shows long text in a dialog first, and runs a shell command only as the exact line', async () => {
		const run = async (options: { touchId?: 'ok' | 'failed'; confirm?: boolean }) => {
			const env = setup({ shellCommands: true, ...options });
			const shell = env.add(4, REPOSITORY.id, undefined, null);
			const agent = env.add(5, WORKTREE_KEY);
			const call = (request: object, tier: string, writeOptions: object) => env.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', tier, 'Warp', writeOptions]);
			const touchId = { requireTouchId: true, decidedTier: 'act' };
			const actTier = await call({ op: 'sendInput', terminal: id(agent), text: 'go', pressEnter: true }, 'act', touchId);
			const short = await call({ op: 'sendInput', terminal: id(agent), text: 'go', pressEnter: true }, 'delegate', touchId);
			const long = await call({ op: 'sendInput', terminal: id(agent), text: `please ${'x'.repeat(100)}`, pressEnter: true }, 'delegate', touchId);
			const idleEscape = await call({ op: 'sendKey', terminal: id(agent), key: 'escape' }, 'delegate', touchId);
			agent.status = 'working';
			const key = await call({ op: 'sendKey', terminal: id(agent), key: 'escape' }, 'delegate', touchId);
			agent.status = undefined;
			const shellEnterAct = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: 'ls' }, 'delegate', { decidedTier: 'act' });
			const typed = await call({ op: 'sendInput', terminal: id(shell), text: 'ls' }, 'delegate', { requireTouchId: true, decidedTier: 'human', kind: 'person' });
			// the shared process presses Enter only after the paste went through
			shell.promptLine = typed.ok ? 'ls' : undefined;
			const ran = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: 'ls' }, 'delegate', { decidedTier: 'human' });
			return {
				actTier: actTier.error,
				idleEscape: idleEscape.error,
				results: [short.ok, long.ok, key.ok, typed.ok, ran.ok],
				shellEnterAct: shellEnterAct.error?.startsWith('That terminal is a plain shell'),
				agentSent: agent.sent.map(sent => sent.text.startsWith('[Message sent from an outside terminal connected to Para Code ("Warp")')),
				shellSent: shell.sent.length,
				dialogs: env.dialogs,
				touchIdReasons: env.touchIdReasons,
			};
		};
		const failed = await run({ touchId: 'failed' });
		const declined = await run({ confirm: false });
		assert.deepStrictEqual({
			allowed: await run({}),
			failed: [failed.results, failed.agentSent.length, failed.shellSent],
			declined: [declined.results[1], declined.touchIdReasons.length],
		}, {
			allowed: {
				actTier: 'Outside terminals cannot run sendInput yet.',
				idleEscape: 'The agent is not working right now, so there is nothing to stop. Escape and Ctrl+C are only sent to stop a working agent.',
				results: [true, true, true, true, true],
				shellEnterAct: true,
				// the third is the Escape key, which carries no mark
				agentSent: [true, true, false],
				shellSent: 2,
				dialogs: ['ターミナル「Terminal 5」（スペース「para-code ✦ feature」）へ次の文を送ろうとしています（外のターミナル Warp）'],
				touchIdReasons: [
					'「go」を、ターミナル「Terminal 5」（スペース「para-code ✦ feature」）へ送ります（外のターミナル Warp）',
					'ダイアログで見た文を、ターミナル「Terminal 5」（スペース「para-code ✦ feature」）へ送ります（外のターミナル Warp）',
					// the idle Escape is refused after Touch ID (the shared process refuses it before Touch ID)
					'キー「escape」を、ターミナル「Terminal 5」（スペース「para-code ✦ feature」）へ送ります（外のターミナル Warp）',
					'キー「escape」を、ターミナル「Terminal 5」（スペース「para-code ✦ feature」）へ送ります（外のターミナル Warp）',
					'「ls」を、ターミナル「Terminal 4」で実行します（外のターミナル Warp）',
				],
			},
			failed: [[false, false, false, false, false], 0, 0],
			declined: [false, 4],
		});
	});

	test('outside writes keep the text whole in the confirmation, refuse what cannot be shown, and the window asks Touch ID even when the shared process forgot to', async () => {
		const env = setup({ shellCommands: true, inspection: { changedFiles: 2 } });
		const agent = env.add(5, WORKTREE_KEY);
		const shell = env.add(4, REPOSITORY.id, undefined, null);
		agent.title = `${'\u300c'.repeat(3)}${'T'.repeat(120)}\u202e`;
		const call = (request: object, writeOptions: object, id = '0123456789abcdef', tier = 'delegate') => env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', [id, request, 'workspace-1', tier, 'W'.repeat(60), writeOptions]);
		const body = `echo hi; ${'x'.repeat(60)}; rm -rf ~`;
		const sent = await call({ op: 'sendInput', terminal: id(agent), text: body, pressEnter: true }, {});
		const hidden = await call({ op: 'sendInput', terminal: id(agent), text: `${'y'.repeat(90)}\u202eexe`, pressEnter: true }, {});
		const bareEnter = await call({ op: 'sendKey', terminal: id(shell), key: 'enter' }, { requireTouchId: true });
		const recall = await call({ op: 'sendKey', terminal: id(agent), key: 'up' }, {});
		const longSent = await call({ op: 'sendInput', terminal: id(agent), text: `please ${'x'.repeat(100)}`, pressEnter: true }, {});
		const cancelled = new CancellationTokenSource();
		cancelled.cancel();
		const closedDialog = await env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', { op: 'sendInput', terminal: id(agent), text: `please ${'x'.repeat(100)}`, pressEnter: true }, 'workspace-1', 'delegate', 'Warp', {}], cancelled.token);
		cancelled.dispose();
		const builtinShell = await call({ op: 'createTerminal', space: REPOSITORY.id }, {}, 'builtin-voice', 'act');
		const reason = env.touchIdReasons[0] ?? '';
		assert.deepStrictEqual({
			sent: sent.ok,
			bodyWhole: reason.includes(body),
			fits: reason.length <= 200,
			noBrackets: !reason.includes('\u300c\u300c') && !reason.includes('\u202e'),
			hidden: hidden.error?.startsWith('The text contains control or invisible formatting characters'),
			bareEnter: bareEnter.error?.startsWith('Outside terminals cannot press Enter on its own'),
			recall: recall.error?.startsWith('Outside terminals can only send the keys escape, ctrl_c'),
			longSent: [longSent.ok, env.dialogTokens.length, env.dialogTokens[0] !== undefined],
			closedDialog: closedDialog.error,
			builtinShell: builtinShell.error,
			touchIdReasons: env.touchIdReasons.length,
			dialogs: env.dialogs.length,
		}, {
			sent: true,
			bodyWhole: true,
			fits: true,
			noBrackets: true,
			hidden: true,
			bareEnter: true,
			recall: true,
			longSent: [true, 1, true],
			closedDialog: 'The request was cancelled by the outside terminal.',
			builtinShell: 'The built-in caller cannot open shells.',
			touchIdReasons: 2,
			dialogs: 1,
		});
	});

	test('an outside terminal that fails Touch ID for removing a space with changes keeps the space, and a changed count is refused', async () => {
		const env = setup({ touchId: 'failed', inspection: { changedFiles: 2 }, ignoredSecrets: 1 });
		const call = (request: object) => env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', 'act', 'Warp', { kind: 'person' }]);
		const created = await call({ op: 'createSpace', repository: REPOSITORY.id });
		const forced = await call({ op: 'removeSpace', space: NEW_WORKTREE_KEY, force: true });
		assert.deepStrictEqual({ created: created.ok, forced: forced.error, silent: env.silentRemovals.length, touchIdReasons: env.touchIdReasons }, {
			created: true,
			forced: 'The user did not confirm with Touch ID, so Para Code did not remove the space.',
			silent: 0,
			touchIdReasons: ['コミットしていない変更 2 件と、git が無視しているファイル（.env で始まるもの少なくとも 1 件を含む）ごと、スペース「child」を削除します（外のターミナル Warp）'],
		});
	});

	test('the window refuses human-only steps from terminals that are not a person before Touch ID, compares the changes before removing, and reserves a shell while Touch ID is up', async () => {
		const asAgent = setup({ shellCommands: true, inspection: { changedFiles: 2 } });
		const agentCall = (request: object, writeOptions: object = { kind: 'agent' }) => asAgent.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', 'delegate', 'Warp', writeOptions]);
		const shell = asAgent.add(4, REPOSITORY.id, undefined, null);
		const agentResults = [
			await agentCall({ op: 'createTerminal', space: REPOSITORY.id }),
			await agentCall({ op: 'createSpace', repository: REPOSITORY.id, runSetup: true }),
			await agentCall({ op: 'sendInput', terminal: id(shell), text: 'ls' }, { kind: 'agent', requireTouchId: true, decidedTier: 'human' }),
			await agentCall({ op: 'createTerminal', space: REPOSITORY.id }, {}),
		].map(result => result.error?.startsWith('This runs commands or discards changes, which only a person may do'));

		const removal = async (fingerprints: (string | Error)[], ignoredSecrets: number[] = [0, 0]) => {
			const env = setup({ inspection: { changedFiles: 2 }, fingerprints, ignoredSecrets });
			const call = (request: object) => env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', 'act', 'Warp', { kind: 'person' }]);
			await call({ op: 'createSpace', repository: REPOSITORY.id });
			const forced = await call({ op: 'removeSpace', space: NEW_WORKTREE_KEY, force: true });
			return [forced.ok ? 'removed' : forced.error, env.silentRemovals.length, env.touchIdReasons.length];
		};

		let reservedDuringTouchId = -1;
		const reserving = setup({ shellCommands: true, touchId: 'failed', onTouchId: () => { reservedDuringTouchId = [...(Reflect.get(reserving.channel, '_clientLaunching') as Map<string, number>).values()].reduce((sum, count) => sum + count, 0); } });
		await reserving.channel.call(undefined, 'runForClient', ['0123456789abcdef', { op: 'createTerminal', space: REPOSITORY.id }, 'workspace-1', 'act', 'Warp', { kind: 'person' }]);

		assert.deepStrictEqual({
			agentResults,
			agentTouchId: asAgent.touchIdReasons.length,
			same: await removal(['a', 'a']),
			changed: await removal(['a', 'b']),
			moreSecrets: await removal(['a', 'a'], [1, 2]),
			tooLarge: await removal([new Error('The worktree has more than 2000 untracked files, too many to compare, so Para Code does not discard them.')]),
			reserved: [reservedDuringTouchId, (Reflect.get(reserving.channel, '_clientLaunching') as Map<string, number>).size],
		}, {
			agentResults: [true, true, true, true],
			agentTouchId: 0,
			same: ['removed', 1, 1],
			changed: ['The uncommitted changes (or HEAD) of the space changed while Para Code was asking for Touch ID, so it did not remove the space. Ask again.', 0, 1],
			moreSecrets: ['More ignored files starting with .env appeared in the space while Para Code was asking for Touch ID, so it did not remove the space. Ask again.', 0, 1],
			tooLarge: ['The worktree has more than 2000 untracked files, too many to compare, so Para Code does not discard them.', 0, 0],
			reserved: [1, 0],
		});
	});

	test('outside and built-in callers do not paste over a draft the user is typing, and stop a working agent only once per turn', async () => {
		const env = setup({ drafts: { 'token-5': 'text' } });
		const drafting = env.add(5, REPOSITORY.id);
		const working = env.add(6, REPOSITORY.id, 'working');
		const outside = (request: object) => env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', 'delegate', 'Warp', { kind: 'person' }]);
		const voice = (request: object) => env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['builtin-voice', request, 'workspace-1', 'act', 'Voice Agent', { humanPressed: true }]);
		const outsideDraft = await outside({ op: 'sendInput', terminal: id(drafting), text: 'go', pressEnter: true });
		const voiceDraft = await voice({ op: 'sendInput', terminal: id(drafting), text: 'go', pressEnter: true });
		const first = await voice({ op: 'sendKey', terminal: id(working), key: 'escape' });
		const second = await outside({ op: 'sendKey', terminal: id(working), key: 'ctrl_c' });
		assert.deepStrictEqual({
			draft: [outsideDraft.error, voiceDraft.error, drafting.sent.length],
			interrupts: [first.ok, second.error, working.sent.length],
		}, {
			draft: [
				'The input box of that agent has text the user is typing, so Para Code did not send anything. Ask the user to send or clear it first.',
				'The input box of that agent has text the user is typing, so Para Code did not send anything. Ask the user to send or clear it first.',
				0,
			],
			interrupts: [true, 'Para Code already asked this agent to stop during this turn. Wait until it stops; it is not sent again.', 1],
		});
	});

	test('an outside terminal allowed to delegate launches an agent in a named space of its window and creates a space with an agent, while an act terminal cannot', async () => {
		const env = setup();
		const call = (request: object, tier: string) => env.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', request, 'workspace-1', tier, 'Warp']);
		const actLaunch = await call({ op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY }, 'act');
		const noSpace = await call({ op: 'launchAgent', agent: 'claude' }, 'delegate');
		const launched = await call({ op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY, prompt: 'fix it' }, 'delegate');
		const actCreate = await call({ op: 'createSpace', repository: REPOSITORY.id, agent: 'claude', prompt: 'x' }, 'act');
		const created = await call({ op: 'createSpace', repository: REPOSITORY.id, agent: 'claude', prompt: 'x' }, 'delegate');
		const denied = setup({ touchId: 'failed' });
		const deniedLaunch = await denied.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', { op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY }, 'workspace-1', 'delegate', 'Warp']);
		const noTouchId = setup({ touchId: 'unavailable' });
		const noTouchIdCreate = await noTouchId.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', { op: 'createSpace', repository: REPOSITORY.id, agent: 'claude' }, 'workspace-1', 'delegate', 'Warp']);
		assert.deepStrictEqual({
			touchIdAsked: env.touchIdReasons.length,
			denied: [deniedLaunch.ok, deniedLaunch.error?.startsWith('The user did not confirm'), denied.live().length],
			noTouchId: [noTouchIdCreate.ok, noTouchIdCreate.error?.includes('needs Touch ID')],
			actLaunch: [actLaunch.ok, actLaunch.error?.startsWith('Outside terminals cannot run launchAgent')],
			noSpace: [noSpace.ok, noSpace.error?.startsWith('Pass "space"')],
			launched: launched.ok ? (launched.data as { space: string }).space : launched.error,
			actCreate: [actCreate.ok, actCreate.error?.startsWith('This terminal was not allowed to start agents')],
			created: created.ok ? typeof (created.data as { agent_terminal?: string }).agent_terminal : created.error,
			notified: env.notifications.some(notification => typeof notification.message === 'string' && notification.message.includes('Warp')),
		}, {
			actLaunch: [false, true],
			noSpace: [false, true],
			launched: WORKTREE_KEY,
			actCreate: [false, true],
			created: 'string',
			notified: true,
			touchIdAsked: 2,
			denied: [false, true, 3],
			noTouchId: [false, true],
		});
	});

	test('a built-in caller asks for Touch ID only when the shared process says so, always asks the user to remove a space, and is named with the voice mark', async () => {
		const env = setup({ touchId: 'failed' });
		const call = (request: object, tier: string, options: object, id = 'builtin-voice') => env.channel.call<{ ok: boolean; data?: unknown; error?: string }>(undefined, 'runForClient', [id, request, 'workspace-1', tier, 'Voice Agent', options]);
		const unknown = await call({ op: 'listSpaces' }, 'read', {}, 'builtin-other');
		const denied = await call({ op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY }, 'delegate', { humanPressed: false, requireTouchId: true });
		const pressed = await call({ op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY }, 'delegate', { humanPressed: true, requireTouchId: false });
		const actWithAgent = await call({ op: 'createSpace', repository: REPOSITORY.id, agent: 'claude' }, 'act', { humanPressed: true, requireTouchId: false });
		const created = await call({ op: 'createSpace', repository: REPOSITORY.id }, 'act', { humanPressed: true, requireTouchId: false });
		const commandsBefore = env.commands.length;
		const removed = await call({ op: 'removeSpace', space: NEW_WORKTREE_KEY }, 'act', { humanPressed: false, requireTouchId: false });
		const messages = env.notifications.map(notification => String(notification.message));
		assert.deepStrictEqual({
			unknown: unknown.error,
			denied: [denied.ok, denied.error?.startsWith('The user did not confirm'), env.touchIdReasons.length],
			pressed: pressed.ok,
			actWithAgent: actWithAgent.error,
			created: created.ok,
			launchNamed: messages.some(message => message.startsWith('音声エージェント（声で確かめた）が') && message.includes('を起動しました（')),
			createNamed: messages.some(message => message.startsWith('音声エージェント（声で確かめた）がスペース')),
			removed: [removed.ok, (removed.data as { requested?: boolean } | undefined)?.requested === true, env.commands.slice(commandsBefore).map(command => (command[2] as { requestedByAgent?: string } | undefined)?.requestedByAgent)],
		}, {
			unknown: 'Unknown built-in caller.',
			denied: [false, true, 1],
			pressed: true,
			actWithAgent: 'This caller is not allowed to start agents. Create the space without agent and prompt.',
			created: true,
			launchNamed: true,
			createNamed: true,
			removed: [true, true, ['音声エージェント']],
		});
	});

	test('reading is limited to the own space unless allowed', async () => {
		const narrow = setup();
		const wide = setup({ readOtherSpaces: true });
		const listed = await narrow.channel.run(narrow.caller.token, { op: 'listTerminals' });
		assert.ok(listed.ok);
		const rows = (listed.data as { terminals: { space: string; self?: boolean; can_send: boolean }[]; not_listed?: string }).terminals;
		assert.deepStrictEqual({
			rows: rows.map(row => ({ space: row.space, self: row.self === true, can_send: row.can_send })),
			notListed: typeof (listed.data as { not_listed?: string }).not_listed,
			readOther: outcome(await narrow.channel.run(narrow.caller.token, { op: 'readTerminal', terminal: id(narrow.otherSpace), scrollbackLines: 0 })).startsWith('That terminal is in a different space'),
			probeOther: (await narrow.channel.run(narrow.caller.token, { op: 'probeTerminal', terminal: id(narrow.otherSpace) })).ok,
			wideRead: (await wide.channel.run(wide.caller.token, { op: 'readTerminal', terminal: id(wide.otherSpace), scrollbackLines: 0 })).ok,
			leaks: JSON.stringify(listed.data).includes('token-'),
		}, {
			rows: [{ space: REPOSITORY.id, self: true, can_send: false }, { space: REPOSITORY.id, self: false, can_send: true }],
			notListed: 'string',
			readOther: true,
			probeOther: false,
			wideRead: true,
			leaks: false,
		});
	});

	test('get_process_snapshot: arguments only inside readable terminals, tabs only of readable spaces', async () => {
		const narrow = setup();
		const wide = setup({ readOtherSpaces: true });
		const markdown = await narrow.channel.run(narrow.caller.token, { op: 'getProcessSnapshot', format: 'markdown' });
		const json = await wide.channel.run(wide.caller.token, { op: 'getProcessSnapshot', format: 'json' });
		const scope = (restriction: IParadisProcessSnapshotRestriction) => ({
			shells: [...restriction.readableShellPids].sort(),
			ownSpace: restriction.canReadSpace({ key: REPOSITORY.id, name: 'repo' }),
			otherSpace: restriction.canReadSpace({ key: WORKTREE_KEY, name: 'wt' }),
			noSpace: restriction.canReadSpace(undefined),
		});
		assert.deepStrictEqual({
			markdown: markdown.ok && typeof (markdown.data as { markdown?: unknown }).markdown === 'string' && (markdown.data as { markdown: string }).markdown.startsWith('# '),
			json: json.ok ? (json.data as { format?: string }).format : undefined,
			narrow: scope(narrow.snapshotRestrictions[0]),
			wide: scope(wide.snapshotRestrictions[0]),
		}, {
			markdown: true,
			json: 'json',
			narrow: { shells: [1001, 1002], ownSpace: true, otherSpace: false, noSpace: false },
			wide: { shells: [1001, 1002, 1003], ownSpace: true, otherSpace: true, noSpace: false },
		});
	});

	test('section tools: list_spaces carries the sections, and writing needs the setting and a known caller', async () => {
		const on = setup();
		const off = setup({ actionsEnabled: false });
		const listed = await on.channel.run(on.caller.token, { op: 'listSpaces' });
		assert.deepStrictEqual({
			sections: listed.ok ? (listed.data as { sections?: unknown }).sections : undefined,
			off: outcome(await off.channel.run(off.caller.token, { op: 'createSection', name: 'Work' })),
			unknownCaller: outcome(await on.channel.run('token-of-nobody', { op: 'createSection', name: 'Work' })),
			unknownSection: outcome(await on.channel.run(on.caller.token, { op: 'removeSection', section: 'missing' })),
		}, {
			sections: [],
			off: 'Agent actions are turned off in Para Code settings.',
			unknownCaller: 'Para Code cannot find your own terminal in this window yet (it may still be restoring). Retry in a few seconds.',
			unknownSection: 'Unknown section "missing". There are no sections yet; create one with create_space_section.',
		});
	});

	test('section tools: with the default action scope, sections and spaces of another repository are refused; the whole window allows them', async () => {
		const run = async (scope: 'space' | 'window') => {
			const { channel, caller } = setup({ scope, otherRepository: true });
			const steps = [
				{ op: 'createSection', name: 'Review', repository: OTHER_REPOSITORY.id },
				{ op: 'updateSection', section: 'inside-2', collapsed: false },
				{ op: 'moveSpaceToSection', space: OTHER_WORKTREE_KEY, section: 'none' },
				{ op: 'removeSection', section: 'inside-2' },
				{ op: 'updateSection', section: 'project-2', collapsed: false },
				{ op: 'moveSpaceToSection', space: OTHER_REPOSITORY.id, section: 'none' },
				{ op: 'removeSection', section: 'project-2' },
			] satisfies ParadisAgentIdeRequest[];
			const outcomes: string[] = [];
			for (const step of steps) {
				outcomes.push(`${step.op}: ${outcome(await channel.run(caller.token, step))}`);
			}
			return outcomes;
		};
		const refusal = 'That section or space belongs to a repository other than the one of your own space. Agents can only change sections of the repository of their own space (the user can widen this to the whole window in Para Code settings).';
		assert.deepStrictEqual({ space: await run('space'), window: await run('window') }, {
			space: [
				`createSection: ${refusal}`,
				`updateSection: ${refusal}`,
				`moveSpaceToSection: ${refusal}`,
				`removeSection: ${refusal}`,
				`updateSection: ${refusal}`,
				`moveSpaceToSection: ${refusal}`,
				`removeSection: ${refusal}`,
			],
			window: [
				// 作成はスタブが id を返さないので保存できなかった扱い（範囲では断られていない）
				'createSection: Para Code could not save the change (the list of sections may be full). Nothing was changed; call list_spaces to see the current sections.',
				'updateSection: ok',
				'moveSpaceToSection: ok',
				'removeSection: ok',
				'updateSection: ok',
				'moveSpaceToSection: ok',
				'removeSection: ok',
			],
		});
	});

	test('a terminal without a recorded space is not treated as the current space', async () => {
		const { channel, caller, add } = setup();
		const unrecorded = add(4, undefined!);
		assert.strictEqual((await channel.run(caller.token, { op: 'readTerminal', terminal: id(unrecorded), scrollbackLines: 0 })).ok, false);
	});

	test('sending: same space is pasted with the agent marker; other space, self and permission are refused', async () => {
		const { channel, caller, sameSpace, otherSpace, add, notifications } = setup();
		const waiting = add(4, REPOSITORY.id, 'permission');
		const results = [
			outcome(await channel.run(caller.token, { op: 'sendInput', terminal: id(sameSpace), text: 'ls' })),
			outcome(await channel.run(caller.token, { op: 'sendInput', terminal: id(otherSpace), text: 'ls' })).startsWith('That terminal is in a different space'),
			outcome(await channel.run(caller.token, { op: 'sendInput', terminal: id(caller), text: 'ls' })).startsWith('That is your own terminal'),
			outcome(await channel.run(caller.token, { op: 'sendKey', terminal: id(waiting), key: 'enter' })).includes('waiting for the user'),
		];
		assert.deepStrictEqual({
			results,
			marked: sameSpace.sent.length === 1 && sameSpace.sent[0].text.startsWith('[Message from another agent') && sameSpace.sent[0].text.endsWith('ls') && sameSpace.sent[0].bracketed === true,
			otherSent: otherSpace.sent.length,
			waitingSent: waiting.sent.length,
			notified: notifications.length,
		}, { results: ['ok', true, true, true], marked: true, otherSent: 0, waitingSent: 0, notified: 1 });
	});

	test('sending: with the agent marker turned off, the text is pasted as is and not reported as marked', async () => {
		const { channel, caller, sameSpace } = setup({ markAgentInput: false });
		const result = await channel.run(caller.token, { op: 'sendInput', terminal: id(sameSpace), text: 'ls' });
		assert.deepStrictEqual({
			ok: result.ok,
			marked: result.ok ? (result.data as { marked_as_agent_message?: boolean }).marked_as_agent_message : undefined,
			sent: sameSpace.sent.map(sent => sent.text),
		}, { ok: true, marked: undefined, sent: ['ls'] });
	});

	test('a Codex menu on screen (Plan mode "Implement this plan?") gets no keys or text, and is listed as waiting for a choice', async () => {
		const { channel, caller, add } = setup();
		const planning = add(4, REPOSITORY.id, 'review');
		// 2 行目に、Plan メニューの末尾を複数行で出す（キーの案内の行は単語を連ねて組み立てる）
		planning.screenText = ['  Implement this plan?', '\u203a 1. Yes, implement this plan', '  3. No, stay in Plan mode', `  ${['enter', 'select', '\u00b7', 'esc', 'back'].join(' ')}`].join('\n');
		const results = await Promise.all((['enter', 'down', 'escape'] as const).map(async key => outcome(await channel.run(caller.token, { op: 'sendKey', terminal: id(planning), key })).includes('plan_implement')));
		const typed = outcome(await channel.run(caller.token, { op: 'sendInput', terminal: id(planning), text: '1' })).includes('plan_implement');
		const listed = await channel.run(caller.token, { op: 'listTerminals' });
		const entry = listed.ok ? (listed.data as { terminals: { id: string; status: string; can_send: boolean }[] }).terminals.find(terminal => terminal.id === id(planning)) : undefined;
		assert.deepStrictEqual({ results, typed, sent: planning.sent.length, status: entry?.status, canSend: entry?.can_send }, { results: [true, true, true], typed: true, sent: 0, status: 'waiting_for_choice', canSend: false });
	});

	test('Enter in a plain shell needs the shell setting; working agents do not get Enter', async () => {
		const blocked = setup();
		const shell = blocked.add(4, REPOSITORY.id, undefined, null);
		const busy = blocked.add(5, REPOSITORY.id, 'working');
		// Without shell integration Para Code cannot tell an agent is running, so it counts as a plain shell.
		const noIntegration = blocked.add(6, REPOSITORY.id);
		noIntegration.shellIntegration = false;

		const allowed = setup({ shellCommands: true });
		const allowedShell = allowed.add(4, REPOSITORY.id, undefined, null);
		assert.deepStrictEqual([
			(await blocked.channel.run(blocked.caller.token, { op: 'sendKey', terminal: id(shell), key: 'enter' })).ok,
			(await blocked.channel.run(blocked.caller.token, { op: 'sendKey', terminal: id(shell), key: 'ctrl_c' })).ok,
			(await blocked.channel.run(blocked.caller.token, { op: 'sendKey', terminal: id(busy), key: 'enter' })).ok,
			(await blocked.channel.run(blocked.caller.token, { op: 'sendKey', terminal: id(noIntegration), key: 'enter' })).ok,
			(await allowed.channel.run(allowed.caller.token, { op: 'sendKey', terminal: id(allowedShell), key: 'enter' })).ok,
			(await blocked.channel.run(blocked.caller.token, { op: 'createTerminal' })).ok,
		], [false, true, false, false, true, false]);
	});

	test('a built-in caller writes only to the open space, runs a shell command only as a human step with the exact line, and types nothing when Touch ID fails', async () => {
		const env = setup({ shellCommands: true, touchId: 'failed' });
		const shell = env.add(4, REPOSITORY.id, undefined, null);
		const agent = env.add(5, REPOSITORY.id);
		const elsewhere = env.add(6, WORKTREE_KEY);
		const call = (request: object, options: object) => env.channel.call<{ ok: boolean; data?: { text?: string }; error?: string }>(undefined, 'runForClient', ['builtin-voice', request, 'workspace-1', 'act', 'Voice Agent', options]);
		const human = { humanPressed: true, decidedTier: 'human' };
		const outside = await call({ op: 'sendInput', terminal: id(elsewhere), text: 'hi' }, human);
		const actTier = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: 'ls' }, { humanPressed: true, decidedTier: 'act' });
		const touchIdFailed = await call({ op: 'sendInput', terminal: id(shell), text: 'ls' }, { ...human, requireTouchId: true });
		const typedAfterTouchId = shell.sent.length;
		const padded = `ls${' '.repeat(90)}; rm -rf ~`;
		const longTouchId = await call({ op: 'sendInput', terminal: id(shell), text: padded }, { ...human, requireTouchId: true });
		shell.promptLine = padded;
		const longEnter = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: padded }, human);
		shell.promptLine = undefined;
		const quoted = await call({ op: 'sendInput', terminal: id(shell), text: 'echo \u300dx\u300c' }, { ...human, requireTouchId: true });
		const noText = await call({ op: 'sendKey', terminal: id(shell), key: 'enter' }, human);
		shell.promptLine = 'rm -rf build; ls';
		const otherLine = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: 'ls' }, human);
		shell.promptLine = 'ls';
		const ran = await call({ op: 'sendKey', terminal: id(shell), key: 'enter', typedText: 'ls' }, human);
		const toAgent = await call({ op: 'sendInput', terminal: id(agent), text: '!rm -rf build', pressEnter: true }, { humanPressed: false, decidedTier: 'act' });
		const external = await env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['0123456789abcdef', { op: 'sendInput', terminal: id(agent), text: 'go', pressEnter: true }, 'workspace-1', 'delegate', 'Warp']);
		const messages = env.notifications.map(notification => String(notification.message));
		assert.deepStrictEqual({
			outside: [outside.ok, elsewhere.sent.length],
			actTier: actTier.error?.startsWith('That terminal is a plain shell'),
			touchIdFailed: [touchIdFailed.error, env.touchIdReasons, typedAfterTouchId],
			long: [longTouchId.error?.startsWith('The command is longer than 80 characters'), longEnter.error?.startsWith('The command is longer than 80 characters')],
			quoted: quoted.ok,
			noText: noText.error?.startsWith('To run a command in a plain shell'),
			otherLine: otherLine.error?.startsWith('The command line of that shell is not exactly'),
			ran: [ran.ok, shell.sent.length],
			toAgent: [toAgent.ok, agent.sent[0]?.text.startsWith('[Message relayed by the Para Code voice agent')],
			external: external.ok,
			enterNamed: messages.some(message => message.startsWith('音声エージェント（声で確かめた）がターミナル') && message.includes('で Enter を押しました')),
			sentNamed: messages.some(message => message.startsWith('音声エージェントがターミナル') && message.includes('へ入力しました')),
		}, {
			outside: [false, 0],
			actTier: true,
			touchIdFailed: ['The user did not confirm with Touch ID, so Para Code did not send anything.', ['「ls」を、ターミナル「Terminal 4」で実行します（音声エージェント（声で確かめた））', '「echo \u300fx\u300e」を、ターミナル「Terminal 4」で実行します（音声エージェント（声で確かめた））', '「go」を、ターミナル「Terminal 5」（スペース「para-code」）へ送ります（外のターミナル Warp）'], 0],
			long: [true, true],
			quoted: false,
			noText: true,
			otherLine: true,
			ran: [true, 1],
			toAgent: [true, true],
			external: false,
			enterNamed: true,
			sentNamed: true,
		});
	});

	test('a built-in write that was cancelled while Touch ID was up types nothing', async () => {
		const env = setup({ shellCommands: true });
		const shell = env.add(4, REPOSITORY.id, undefined, null);
		const cancelled = new CancellationTokenSource();
		cancelled.cancel();
		const result = await env.channel.call<{ ok: boolean; error?: string }>(undefined, 'runForClient', ['builtin-voice', { op: 'sendInput', terminal: id(shell), text: 'ls' }, 'workspace-1', 'delegate', 'Voice Agent', { humanPressed: true, requireTouchId: true, decidedTier: 'human' }], cancelled.token);
		cancelled.dispose();
		assert.deepStrictEqual({ error: result.error, touchId: env.touchIdReasons.length, typed: shell.sent.length }, {
			error: 'The request was cancelled because the voice window was closed.',
			touchId: 1,
			typed: 0,
		});
	});

	test('a built-in caller reads only the open space unless reading other spaces is on, and says which setting', async () => {
		const read = async (readOtherSpaces: boolean) => {
			const env = setup({ readOtherSpaces });
			const here = env.add(4, REPOSITORY.id);
			const elsewhere = env.add(6, WORKTREE_KEY);
			const call = (request: object) => env.channel.call<{ ok: boolean; data?: { terminals?: { id: string }[]; not_listed?: string }; error?: string }>(undefined, 'runForClient', ['builtin-voice', request, 'workspace-1', 'read', 'Voice Agent', {}]);
			const list = await call({ op: 'listTerminals' });
			const ids = (list.data?.terminals ?? []).map(terminal => terminal.id);
			return {
				here: ids.includes(id(here)),
				elsewhere: ids.includes(id(elsewhere)),
				note: list.data?.not_listed?.includes('paradis.agentIde.readOtherSpaces') ?? false,
				readElsewhere: (await call({ op: 'readTerminal', terminal: id(elsewhere), scrollbackLines: 0 })).error?.includes('paradis.agentIde.readOtherSpaces') ?? 'ok',
			};
		};
		assert.deepStrictEqual({ narrow: await read(false), wide: await read(true) }, {
			narrow: { here: true, elsewhere: false, note: true, readElsewhere: true },
			wide: { here: true, elsewhere: true, note: false, readElsewhere: 'ok' },
		});
	});

	test('multi-line text is only pasted into an agent in the foreground', async () => {
		const { channel, caller, sameSpace } = setup();
		sameSpace.executing = 'bash';
		const result = await channel.run(caller.token, { op: 'sendInput', terminal: id(sameSpace), text: 'a\nb' });
		assert.deepStrictEqual({ ok: result.ok, sent: sameSpace.sent.length }, { ok: false, sent: 0 });
	});

	test('OpenCode and Antigravity CLI panes count as agents: listed with agent true, Enter and multi-line text go through like Claude Code', async () => {
		const { channel, caller, add } = setup();
		const opencode = add(5, REPOSITORY.id, 'review', 'opencode --prompt \'fix it\'');
		const agy = add(6, REPOSITORY.id, 'review', 'agy --model claude-sonnet-4-6 -i go');
		const subcommand = add(7, REPOSITORY.id, undefined, 'opencode models');
		const listed = await channel.run(caller.token, { op: 'listTerminals' });
		const agentOf = (terminal: IFakeTerminal) => listed.ok ? (listed.data as { terminals: { id: string; agent: boolean }[] }).terminals.find(row => row.id === id(terminal))?.agent : undefined;
		assert.deepStrictEqual({
			agents: [agentOf(opencode), agentOf(agy), agentOf(subcommand)],
			enter: [outcome(await channel.run(caller.token, { op: 'sendKey', terminal: id(opencode), key: 'enter' })), outcome(await channel.run(caller.token, { op: 'sendKey', terminal: id(agy), key: 'enter' }))],
			multiline: outcome(await channel.run(caller.token, { op: 'sendInput', terminal: id(opencode), text: 'a\nb' })),
			marked: opencode.sent[opencode.sent.length - 1]?.text.startsWith('[Message from another agent'),
			shellEnter: (await channel.run(caller.token, { op: 'sendKey', terminal: id(subcommand), key: 'enter' })).ok,
		}, {
			agents: [true, true, false],
			enter: ['ok', 'ok'],
			multiline: 'ok',
			marked: true,
			shellEnter: false,
		});
	});

	test('window scope reaches other spaces', async () => {
		const { channel, caller, otherSpace } = setup({ scope: 'window' });
		assert.strictEqual(outcome(await channel.run(caller.token, { op: 'sendKey', terminal: id(otherSpace), key: 'ctrl_c' })), 'ok');
	});

	test('actions off: the window refuses writes too', async () => {
		const { channel, caller, sameSpace } = setup({ actionsEnabled: false });
		assert.deepStrictEqual([
			(await channel.run(caller.token, { op: 'readTerminal', terminal: id(sameSpace), scrollbackLines: 0 })).ok,
			(await channel.run(caller.token, { op: 'sendInput', terminal: id(sameSpace), text: 'ls' })).ok,
		], [true, false]);
	});

	test('launched children cannot launch or create, only their launcher can close them, and the ledger survives a reload', async () => {
		const first = setup();
		const outOfScope = await first.channel.run(first.caller.token, { op: 'launchAgent', agent: 'claude', space: WORKTREE_KEY });
		const launched = await first.channel.run(first.caller.token, { op: 'launchAgent', agent: 'claude' });
		assert.ok(launched.ok);
		const child = (launched.data as { terminal: string }).terminal;
		const childToken = 'token-11';
		const reloaded = setup({ storage: first.storage });
		reloaded.add(11, REPOSITORY.id);
		assert.deepStrictEqual([
			outcome(outOfScope).startsWith('That space is not yours'),
			outcome(await first.channel.run(childToken, { op: 'launchAgent', agent: 'claude' })).startsWith('You were started by another agent'),
			outcome(await first.channel.run(childToken, { op: 'createSpace', prompt: 'x' })).startsWith('You were started by another agent'),
			(await first.channel.run(first.sameSpace.token, { op: 'closeTerminal', terminal: child })).ok,
			// 再読み込みの後も、作ったことと子であることは残っている
			outcome(await reloaded.channel.run(childToken, { op: 'launchAgent', agent: 'claude' })).startsWith('You were started by another agent'),
			outcome(await reloaded.channel.run(reloaded.caller.token, { op: 'closeTerminal', terminal: child })),
			first.notifications.length,
		], [true, true, true, false, true, 'ok', 1]);
	});

	test('launch_agent closes the new tab when done if asked, and otherwise inherits it from the caller', async () => {
		const watchedAfter = async (closeWhenDone: boolean | undefined, callerWatched: boolean) => {
			const { channel, caller, closeWhenDone: watched } = setup({ closeWhenDoneCallers: callerWatched ? ['token-1'] : [] });
			const result = await channel.run(caller.token, { op: 'launchAgent', agent: 'claude', ...(closeWhenDone !== undefined ? { closeWhenDone } : {}) });
			return { reported: result.ok ? (result.data as { close_when_done: boolean }).close_when_done : result.error, watched: [...watched].filter(token => token !== 'token-1').length };
		};
		assert.deepStrictEqual([
			await watchedAfter(undefined, false),
			await watchedAfter(true, false),
			await watchedAfter(undefined, true),
			await watchedAfter(false, true),
		], [
			{ reported: false, watched: 0 },
			{ reported: true, watched: 1 },
			{ reported: true, watched: 1 },
			{ reported: false, watched: 0 },
		]);
	});

	test('the number of terminals an agent creates is limited', async () => {
		const { channel, caller } = setup();
		const results: boolean[] = [];
		for (let index = 0; index < 6; index++) {
			results.push((await channel.run(caller.token, { op: 'launchAgent', agent: 'claude' })).ok);
		}
		assert.deepStrictEqual(results, [true, true, true, true, true, false]);
	});

	test('a space the caller created is reachable with the space scope, and removal asks the user as an agent request', async () => {
		const { channel, caller, otherSpace, commands } = setup();
		const setupRefused = (await channel.run(caller.token, { op: 'createSpace', prompt: 'x', runSetup: true })).ok;
		const created = await channel.run(caller.token, { op: 'createSpace', prompt: 'fix the login bug', agent: 'claude', runSetup: false });
		assert.ok(created.ok);
		const data = created.data as { space: string; agent_terminal: string };
		assert.deepStrictEqual([
			setupRefused,
			data.space,
			outcome(await channel.run(caller.token, { op: 'sendInput', terminal: data.agent_terminal, text: 'status?' })),
			(await channel.run(caller.token, { op: 'sendInput', terminal: id(otherSpace), text: 'x' })).ok,
			(await channel.run(caller.token, { op: 'removeSpace', space: WORKTREE_KEY })).ok,
			commands.length,
		], [false, NEW_WORKTREE_KEY, 'ok', false, false, 0]);
	});

	test('remove_space: a clean space the caller created is removed at once with its terminals, and only its new branch is passed on', async () => {
		const env = setup();
		const created = await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'fix it', agent: 'claude' });
		assert.ok(created.ok);
		const agentTerminal = (created.data as { agent_terminal: string }).agent_terminal;
		const removed = await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY, deleteBranch: true });
		const listed = await env.channel.run(env.caller.token, { op: 'listSpaces' });
		// 既存のブランチを開いたスペースでは、ブランチを渡さない
		const existing = setup();
		await existing.channel.run(existing.caller.token, { op: 'createSpace', existingBranch: 'feature/x' });
		const keptBranch = await existing.channel.run(existing.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY, deleteBranch: true });
		assert.deepStrictEqual({
			removed: removed.ok ? removed.data : removed.error,
			agentTerminalClosed: env.live().every(terminal => terminal.token !== 'token-20'),
			silentRemovals: env.silentRemovals,
			dialogs: env.dialogs.length + env.commands.length,
			stillListed: listed.ok && (listed.data as { spaces: { space: string }[] }).spaces.some(space => space.space === NEW_WORKTREE_KEY),
			notified: env.notifications.some(notification => typeof notification.message === 'string' && notification.message.includes('child')),
			again: outcome(await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY })),
			existingBranch: { passed: existing.silentRemovals, note: keptBranch.ok ? (keptBranch.data as { note?: string }).note?.startsWith('The branch was not deleted') : keptBranch.error },
		}, {
			removed: { space: NEW_WORKTREE_KEY, removed: true, discarded_changes: false, closed_terminals: [agentTerminal], deleted_branch: 'child' },
			agentTerminalClosed: true,
			silentRemovals: [{ name: 'child', force: false, branch: 'child' }],
			dialogs: 0,
			stillListed: false,
			notified: true,
			again: 'You can only ask to remove spaces that you created with create_space, or spaces listed in missing_spaces of list_spaces.',
			existingBranch: { passed: [{ name: 'child', force: false, branch: undefined }], note: true },
		});
	});

	test('remove_space: the key create_space returned still works after the list resolved the folder through a symlink', async () => {
		const env = setup({ listedThroughSymlink: true });
		const created = await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'fix it', agent: 'claude' });
		assert.ok(created.ok);
		const { space, agent_terminal: agentTerminal } = created.data as { space: string; agent_terminal: string };
		const listed = await env.channel.run(env.caller.token, { op: 'listSpaces' });
		const removed = await env.channel.run(env.caller.token, { op: 'removeSpace', space });
		assert.deepStrictEqual({
			returned: space,
			createdByYou: listed.ok ? (listed.data as { spaces: { space: string; created_by_you?: boolean }[] }).spaces.filter(entry => entry.created_by_you).map(entry => entry.space) : listed.error,
			removed: removed.ok ? removed.data : removed.error,
			agentTerminalClosed: env.live().every(terminal => terminal.token !== 'token-20'),
		}, {
			returned: NEW_WORKTREE_KEY,
			createdByYou: [`worktree:${LISTED_NEW_WORKTREE_URI.toString()}`],
			removed: { space: `worktree:${LISTED_NEW_WORKTREE_URI.toString()}`, removed: true, discarded_changes: false, closed_terminals: [agentTerminal], deleted_branch: null },
			agentTerminalClosed: true,
		});
	});

	test('remove_space: a failed or busy removal keeps the space in the ledger, and a symlink never resolves to another repository', async () => {
		const attempt = async (removal: Parameters<typeof setup>[0]) => {
			const env = setup(removal);
			await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'fix it' });
			const first = await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY });
			const listed = await env.channel.run(env.caller.token, { op: 'listSpaces' });
			return {
				first: first.ok ? 'ok' : first.error.split(':')[0],
				stillYours: listed.ok && (listed.data as { spaces: { space: string; created_by_you?: boolean }[] }).spaces.some(entry => entry.space === NEW_WORKTREE_KEY && entry.created_by_you === true),
			};
		};
		const other = setup({ listedThroughSymlink: 'otherRepository', otherRepository: true });
		await other.channel.run(other.caller.token, { op: 'createSpace', prompt: 'fix it' });
		assert.deepStrictEqual({
			busy: await attempt({ removal: { kind: 'busy' } }),
			failed: await attempt({ removal: { kind: 'failed', error: 'git said no' } }),
			otherRepository: outcome(await other.channel.run(other.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY })),
		}, {
			busy: { first: 'Para Code is already removing that space (the user or another request started it), so it did not touch it. Call list_spaces later to see the result.', stillYours: true },
			failed: { first: 'Para Code could not remove the worktree, so the space is still there', stillYours: true },
			otherRepository: `Unknown space "${NEW_WORKTREE_KEY}". Call list_spaces for the space keys.`,
		});
	});

	test('create_space: location must be under the home folder or the default place, outside repositories and symlinks out', async () => {
		const env = setup();
		const create = async (location: string) => outcome(await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'x', location }));
		assert.deepStrictEqual({
			home: await create('/Users/example/worktrees'),
			defaultPlace: await create('/repo-worktrees'),
			homeItself: (await create('/Users/example')).includes('home folder'),
			outside: (await create('/tmp/elsewhere')).startsWith('Para Code only puts worktrees inside'),
			insideRepository: (await create('/repo/nested')).startsWith('That folder is inside a registered repository'),
			relative: (await create('worktrees')).includes('not an absolute path'),
			symlinkOut: (await create('/Users/example/escape/wt')).includes('symbolic link'),
			passed: env.worktreeParents,
		}, {
			home: 'ok',
			defaultPlace: 'ok',
			homeItself: true,
			outside: true,
			insideRepository: true,
			relative: true,
			symlinkOut: true,
			passed: ['/Users/example/worktrees', '/repo-worktrees'],
		});
	});

	test('launch_agent: agents without models or efforts refuse those arguments', async () => {
		const { channel, caller } = setup();
		const launch = async (agent: string, model?: string, effort?: string) => outcome(await channel.run(caller.token, { op: 'launchAgent', agent, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }));
		assert.deepStrictEqual({
			opencode: await launch('opencode'),
			opencodeModel: await launch('opencode', 'gpt-x'),
			opencodeEffort: await launch('opencode', undefined, 'high'),
			antigravityModelWithoutEfforts: await launch('antigravity', 'gemini-3.8-flash-high', 'high'),
			antigravity: await launch('antigravity', 'claude-sonnet-4-6', 'high'),
		}, {
			opencode: 'ok',
			opencodeModel: 'OpenCode (opencode) cannot choose a model when Para Code starts it. Omit "model".',
			opencodeEffort: 'OpenCode (opencode) has no effort setting. Omit "effort".',
			antigravityModelWithoutEfforts: 'The model "gemini-3.8-flash-high" of antigravity has no effort setting (its id already names one). Omit "effort".',
			antigravity: 'ok',
		});
	});

	test('remove_space: uncommitted changes are refused without force; force asks the user unless the setting allows it', async () => {
		const run = async (options: Parameters<typeof setup>[0], force: boolean) => {
			const env = setup(options);
			await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'fix it' });
			const result = await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY, ...(force ? { force: true } : {}) });
			return { result: result.ok ? Object.keys(result.data).filter(key => key === 'removed' || key === 'requested') : result.error, silent: env.silentRemovals.map(removal => removal.force), dialogs: env.commands.length };
		};
		const dirty = { inspection: { changedFiles: 3 } };
		assert.deepStrictEqual({
			refused: await run(dirty, false),
			asks: await run(dirty, true),
			allowed: await run({ ...dirty, forceRemove: true }, true),
		}, {
			refused: { result: 'The worktree has 3 uncommitted change(s) or untracked file(s), so Para Code did not remove it. Commit what should be kept (or read it first), or pass force=true to discard them.', silent: [], dialogs: 0 },
			asks: { result: ['requested'], silent: [], dialogs: 1 },
			allowed: { result: ['removed'], silent: [true], dialogs: 0 },
		});
	});

	test('remove_space: the user is asked when they look at the space, use it, or it is locked or needs teardown', async () => {
		const reasonOf = async (options: Parameters<typeof setup>[0], prepare?: (env: ReturnType<typeof setup>) => void) => {
			const env = setup(options);
			await env.channel.run(env.caller.token, { op: 'createSpace', prompt: 'fix it', ...(options?.shellCommands ? { runSetup: true } : {}) });
			prepare?.(env);
			const result = await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY });
			return result.ok && env.silentRemovals.length === 0 ? /because (.*)\. It is deleted/.exec((result.data as { note: string }).note)?.[1] : (result.ok ? 'removed' : result.error);
		};
		assert.deepStrictEqual({
			onScreen: await reasonOf({ activeStateKey: NEW_WORKTREE_KEY }),
			userTerminal: await reasonOf({}, env => env.add(40, NEW_WORKTREE_KEY)),
			locked: await reasonOf({ inspection: { locked: true } }),
			teardown: await reasonOf({ inspection: { teardownScript: true } }),
			// 判定の後の待ち（git status）の間に利用者がターミナルを開いたら、消さずに確認へ回す
			userTerminalDuringInspection: await reasonOf({ onInspect: env => env.add(42, NEW_WORKTREE_KEY) }),
			ownTerminal: await reasonOf({}, env => { (env.caller as { space: string }).space = NEW_WORKTREE_KEY; }),
		}, {
			onScreen: 'the user is looking at it',
			userTerminal: '1 terminal(s) that you did not create are open in it',
			locked: 'git has locked the worktree',
			teardown: 'the repository has a teardown script, which the user decides whether to run',
			userTerminalDuringInspection: '1 terminal(s) that you did not create are open in it',
			ownTerminal: 'your own terminal runs in it',
		});
	});

	test('remove_space: a space recorded by an older version is only removed after the user agrees', async () => {
		const storage = store.add(new InMemoryStorageService());
		// この版より前の台帳: 作ったスペースのキーだけで、ブランチの控えが無い
		storage.store('paradis.agentIde.ledger', JSON.stringify({ callers: { [paradisAgentIdeTerminalId('token-1')]: { terminals: [], spaces: [NEW_WORKTREE_KEY] } } }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const env = setup({ storage, existingCreatedWorktree: true });
		const result = await env.channel.run(env.caller.token, { op: 'removeSpace', space: NEW_WORKTREE_KEY, deleteBranch: true });
		assert.deepStrictEqual({
			requested: result.ok && (result.data as { requested?: boolean }).requested,
			silent: env.silentRemovals.length,
			dialogs: env.commands.length,
		}, { requested: true, silent: 0, dialogs: 1 });
	});

	test('remove_space: a worktree whose folder and git worktree are gone is listed and can be removed from the list by any agent after the user agrees', async () => {
		const settle = () => new Promise(resolve => setTimeout(resolve, 0));
		const agreed = setup({ goneWorktrees: true });
		const listed = await agreed.channel.run(agreed.caller.token, { op: 'listSpaces' });
		const requested = await agreed.channel.run(agreed.caller.token, { op: 'removeSpace', space: GONE_WORKTREE_KEY });
		await settle();
		const declined = setup({ goneWorktrees: true, confirm: false });
		await declined.channel.run(declined.caller.token, { op: 'removeSpace', space: GONE_WORKTREE_KEY });
		await settle();
		const otherRepository = setup({ goneWorktrees: true, otherRepository: true });
		const outsider = otherRepository.add(30, OTHER_WORKTREE_KEY);
		assert.deepStrictEqual({
			missingSpaces: listed.ok ? (listed.data as { missing_spaces?: unknown }).missing_spaces : undefined,
			spaces: listed.ok ? (listed.data as { spaces: { space: string }[] }).spaces.map(space => space.space) : undefined,
			requested: requested.ok,
			dialogs: agreed.dialogs,
			removed: agreed.removedFromList,
			commands: agreed.commands.length,
			declinedRemoved: declined.removedFromList,
			// 外付けのボリュームが外れているだけかもしれない行は、作った人でなければ断る
			unsure: outcome(await agreed.channel.run(agreed.caller.token, { op: 'removeSpace', space: UNSURE_WORKTREE_KEY })),
			// 範囲の設定が「同じスペースだけ」なら、ほかのリポジトリのエージェントは外せない
			outsider: outcome(await otherRepository.channel.run(outsider.token, { op: 'removeSpace', space: GONE_WORKTREE_KEY })).startsWith('That space belongs to a repository other than'),
		}, {
			missingSpaces: [{ space: GONE_WORKTREE_KEY, name: 'gone', path: GONE_WORKTREE.uri.fsPath, repository: REPOSITORY.id, folder_missing: true }],
			spaces: [REPOSITORY.id, WORKTREE_KEY],
			requested: true,
			dialogs: ['見つからないワークツリー「gone」を一覧から外しますか？'],
			removed: ['gone'],
			commands: 0,
			declinedRemoved: [],
			unsure: 'You can only ask to remove spaces that you created with create_space, or spaces listed in missing_spaces of list_spaces.',
			outsider: true,
		});
	});

	test('list_spaces gives every space the path of its folder', async () => {
		const { channel, caller } = setup();
		const listed = await channel.run(caller.token, { op: 'listSpaces' });
		assert.ok(listed.ok);
		const spaces = (listed.data as { spaces: { space: string; kind: string; path: string }[] }).spaces;
		assert.deepStrictEqual(spaces.map(({ space, kind, path }) => ({ space, kind, path })), [
			{ space: REPOSITORY.id, kind: 'repository', path: REPOSITORY.uri.fsPath },
			{ space: WORKTREE_KEY, kind: 'worktree', path: WORKTREE.uri.fsPath },
		]);
	});

	test('add_repository_space: registers a new folder once, into a section; a listed folder (however written) is returned as it is', async () => {
		const { channel, caller, notifications, added } = setup({ scope: 'window', otherRepository: true });
		const add = async (path: string, extra: { name?: string; section?: string } = {}) => {
			const result = await channel.run(caller.token, { op: 'addRepositorySpace', path, ...extra });
			return result.ok ? result.data : result.error;
		};
		const first = await add('/work/tools/', { name: 'Tools', section: 'project-2' });
		const again = await add('/work/../work/tools');
		// 重なった呼び出しでも二度は足さない
		const [notGit, concurrent] = await Promise.all([add('/work/notes'), add('/work/notes/')]);
		const listed = await channel.run(caller.token, { op: 'listSpaces' });
		assert.deepStrictEqual({
			first,
			again,
			notGit,
			concurrent,
			registeredRepository: await add('/repo/'),
			symlink: await add('/work/link-to-repo', { name: 'Renamed' }),
			worktree: await add('/repo-worktrees/feature'),
			added,
			notifications: notifications.length,
			listed: listed.ok && (listed.data as { spaces: { space: string; path: string }[] }).spaces.some(space => space.space === 'added-1' && space.path === '/work/tools'),
			sections: listed.ok && (listed.data as { sections: { id: string; spaces: string[] }[] }).sections.find(section => section.id === 'project-2')?.spaces,
		}, {
			first: { space: 'added-1', name: 'Tools', kind: 'repository', path: '/work/tools', already_registered: false, git_repository: true, section: 'project-2' },
			again: { space: 'added-1', name: 'Tools', kind: 'repository', path: '/work/tools', already_registered: true, git_repository: true },
			notGit: { space: 'added-2', name: 'notes', kind: 'repository', path: '/work/notes', already_registered: false, git_repository: false },
			concurrent: { space: 'added-2', name: 'notes', kind: 'repository', path: '/work/notes', already_registered: true, git_repository: false },
			registeredRepository: { space: REPOSITORY.id, name: REPOSITORY.name, kind: 'repository', path: '/repo', already_registered: true, git_repository: true },
			symlink: { space: REPOSITORY.id, name: REPOSITORY.name, kind: 'repository', path: '/repo', already_registered: true, git_repository: true, note: 'The folder was already a space named "para-code"; its name was not changed.' },
			worktree: { space: WORKTREE_KEY, name: `${REPOSITORY.name} \u2726 ${WORKTREE.name}`, kind: 'worktree', repository: REPOSITORY.id, path: '/repo-worktrees/feature', already_registered: true, git_repository: false },
			added: ['/work/tools', '/work/notes'],
			notifications: 2,
			listed: true,
			sections: [OTHER_REPOSITORY.id, 'added-1'],
		});
	});

	test('add_repository_space: refuses missing paths, files, relative paths and sections inside a repository, and needs the settings', async () => {
		const window = setup({ scope: 'window', otherRepository: true });
		const space = setup({ scope: 'space' });
		const off = setup({ actionsEnabled: false, scope: 'window' });
		const run = async (on: ReturnType<typeof setup>, path: string, section?: string) => outcome(await on.channel.run(on.caller.token, { op: 'addRepositorySpace', path, ...(section !== undefined ? { section } : {}) }));
		assert.deepStrictEqual({
			missing: await run(window, '/work/missing'),
			file: await run(window, '/work/readme.txt'),
			relative: await run(window, 'work/tools'),
			insideRepositorySection: await run(window, '/work/tools', 'inside-2'),
			unknownSection: (await run(window, '/work/tools', 'nope')).startsWith('Unknown section "nope".'),
			spaceScopeNew: await run(space, '/work/tools'),
			spaceScopeRegistered: await run(space, '/repo'),
			actionsOff: await run(off, '/work/tools'),
			unknownCaller: outcome(await window.channel.run('token-of-nobody', { op: 'addRepositorySpace', path: '/work/tools' })),
			added: [...window.added, ...space.added, ...off.added],
		}, {
			missing: '"/work/missing" does not exist, or Para Code cannot read it. Pass the absolute path of an existing folder.',
			file: '"/work/readme.txt" is a file, not a folder. Pass the folder of the repository.',
			relative: '"work/tools" is not an absolute path. Pass the absolute path of the folder (no "~" or relative paths).',
			insideRepositorySection: 'Section "inside-2" is a section inside repository "repo-2" and only holds its worktree spaces. A repository goes into a section without "repository" in list_spaces "sections".',
			unknownSection: true,
			spaceScopeNew: 'Registering a folder as a new repository space changes the space list of the whole window and makes the folder trusted, so Para Code only allows it when the user widened the action scope to the whole window in Para Code settings. Tell the user which folders you wanted to add; they can add them with "Add Repository" in the sidebar.',
			spaceScopeRegistered: 'ok',
			actionsOff: 'Agent actions are turned off in Para Code settings.',
			unknownCaller: 'Para Code cannot find your own terminal in this window yet (it may still be restoring). Retry in a few seconds.',
			added: [],
		});
	});
});
