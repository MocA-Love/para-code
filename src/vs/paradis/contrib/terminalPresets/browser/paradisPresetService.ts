/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// コマンドプリセットの集約サービス実装。
//   - ユーザーレベル: 設定 paradis.terminal.presets を購読
//   - リポジトリレベル: 各ワークスペースフォルダ直下の .paracode.json を correlated watcher で監視
//     （手法は upstream の workspaceDotMcpDiscovery.ts と同じ）
// 実行エンジンもここに持つ。エディタ領域ターミナルは1エディタ=1ターミナルのため、
// split モードはエディタグループの分割（右→下の交互）で疑似的に2Dグリッドを作る。

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { parse as parseJsonc } from '../../../../base/common/jsonc.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename, dirname, isEqual, isEqualAuthority, joinPath } from '../../../../base/common/resources.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { isWindows, OperatingSystem } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { paradisIsRemoteResource, paradisResolveExternalPathOrFile } from '../../../common/paradisPathUri.js';
import { ParadisProcessReadyResult, paradisProcessReadyTimeoutFor, paradisWaitForProcessReady } from '../../../common/paradisProcessReady.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { getRemoteAuthority } from '../../../../platform/remote/common/remoteHosts.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { GeneralShellType, ITerminalEnvironment, paradisTerminalIdentityNonce, ShellIntegrationStatus, WindowsShellType } from '../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { ITerminalInstance, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { editorGroupToColumn } from '../../../../workbench/services/editor/common/editorGroupColumn.js';
import { GroupDirection, IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { IParadisAgentStatusStore, IParadisAuxiliaryWindowScopeService, IParadisTerminalScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService, paradisListSpaces, paradisAgentInputStatus } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { paradisSpaceFolderForBackend } from '../../workspaceSwitch/common/paradisTerminalSpaceFolder.js';
import { paradisInteractiveAgentCommand } from '../../mobileRelay/common/paradisAgentCliCommand.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { IParadisLocallyHiddenKeys, paradisIsLocallyHidden, paradisLocallyHiddenKeys, paradisSharedPresetNames } from '../common/paradisPresetLocalLedger.js';
import {
	IParadisPresetDefinition,
	IParadisPresetService,
	IParadisResolvedPreset,
	IParadisResolvedPresetFolder,
	IParadisRunPresetOptions,
	IParadisSavePresetOptions,
	isValidPresetDefinition,
	paradisAllFolderNames,
	paradisDistinctFolderNames,
	paradisGetPresetTasks,
	paradisPresetHostsMatch,
	paradisPresetKey,
	paradisPresetScopeKey,
	paradisResolvePresetIndex,
	paradisUsablePresetId,
	PARADIS_PRESET_FOLDERS_SETTING,
	PARADIS_PRESETS_SETTING,
	PARADIS_WORKSPACE_PRESET_FILE,
	ParadisPresetSource,
	paradisJoinPresetCommands,
	paradisPresetAction,
	paradisBuildPresetInsertText,
	paradisBuildInsertCommandsText,
	paradisAgentPromptAvailability,
	ParadisAgentPromptAvailability,
	paradisIsTerminalBusy,
	paradisThrowIfAgentAwaitingAnswer,
	IParadisPresetFileContent,
	paradisParsePresetFileForUpdate,
	IParadisPresetTitleEntry,
	paradisParsePresetTitles,
	paradisPresetTitleKey,
	paradisRememberPresetTitleEntry,
	paradisPresetConfirmLevel,
} from '../common/paradisTerminalPresets.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { Schemas } from '../../../../base/common/network.js';
import { IParadisPresetRunConfirmEntry, IParadisPresetRunConfirmTerminal, paradisShowPresetRunConfirm } from './paradisPresetRunConfirm.js';
import { IParadisPresetMovePlan, paradisMovePresetDefinitions } from '../common/paradisPresetReorder.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';

// allow-any-unicode-next-line
const STR_PRESET_GONE = localize('paradis.presets.gone', "このプリセットは見つかりませんでした。設定が別の場所で変更された可能性があります。一覧を開き直してください。");
// allow-any-unicode-next-line
const STR_AGENT_PROMPT_NO_TERMINAL = localize('paradis.presets.agentPrompt.noTerminal', "プロンプトを入れるターミナルがありません。エージェントが動いているターミナルを選んでから実行してください。");
// allow-any-unicode-next-line
const STR_AGENT_PROMPT_NOT_AGENT = localize('paradis.presets.agentPrompt.notAgent', "今のターミナルではエージェント（Claude Code / Codex）が動いていません。");
// allow-any-unicode-next-line
const STR_AGENT_PROMPT_AWAITING = localize('paradis.presets.agentPrompt.awaiting', "エージェントが質問か許可の確認を出しているため、プロンプトを入れられません。先に回答してください。");
// allow-any-unicode-next-line
const STR_INSERT_AWAITING = localize('paradis.presets.insert.awaiting', "エージェントが質問か許可の確認を出しているため、コマンドを挿入できません。先に回答してください。");
// allow-any-unicode-next-line
const STR_RUN_AWAITING = localize('paradis.presets.run.awaiting', "エージェントが質問か許可の確認を出しているため、今のターミナルでコマンドを実行できません。先に回答してください。");

const strCwdOnAnotherMachine = (host: string, cwd: string, cwdHost: string) =>
	// allow-any-unicode-next-line
	localize('paradis.presets.run.cwdOnAnotherMachine', "このプリセットは {0} のリポジトリのものですが、作業フォルダ「{1}」は別の接続先（{2}）にあるため、実行しませんでした。{0} のスペースを開いて実行するか、プリセットの作業フォルダを直してください。", host, cwd, cwdHost);

const strCwdNotOnRemote = (host: string, cwd: string) =>
	// allow-any-unicode-next-line
	localize('paradis.presets.run.cwdNotOnRemote', "作業フォルダ「{1}」は {0} のフォルダではないため、プリセットを実行しませんでした。プリセットの作業フォルダを直してください。", host, cwd);
const strTerminalOnAnotherMachine = (host: string, terminalHost: string) =>
	// allow-any-unicode-next-line
	localize('paradis.presets.run.terminalOnAnotherMachine', "このプリセットは {0} のリポジトリのものですが、今のターミナルは {1} で動いているため、実行しませんでした。{0} のターミナルを選んでから実行してください。", host, terminalHost);

/**
 * プリセット名をターミナルの初期タイトルとしてどう渡すかを決める。
 *
 * `name` で渡すと terminalInstance 側で「ユーザーが手で付けた固定タイトル」扱いになり、
 * **xterm の OSC タイトル購読自体が張られない**（terminalInstance.ts の `if (name && !titleTemplate)`
 * 側に入り、購読を張る else 側を通らない）。その結果 `sequence` が永久に未設定になり、
 * Claude / Codex が自分で出すタイトルも、そこから行うエージェント CLI の判別も一切効かなくなる。
 *
 * `titleTemplate` で渡せば購読が張られ、固定タイトルも付かないので、エージェントが動き出したら
 * そのタイトルへ切り替わる（切り替えの優先順位は terminalInstance.ts の PARA-PATCH が持つ）。
 *
 * ただし titleTemplate は `${cwd}` 等を展開するテンプレートで、`$` 以降が閉じ `}` まで変数名として
 * 食われ、閉じが無ければ丸ごと捨てられる（base/common/labels.ts の template）。`$` を含む名前だけは
 * 従来どおり `name` で渡す（その名前では自動リネームは効かないが、名前が壊れるよりはよい）。
 */
export function paradisPresetTitleConfig(name: string | undefined): { name?: string; titleTemplate?: string } {
	if (!name) {
		return {};
	}
	return name.includes('$') ? { name } : { titleTemplate: name };
}

/** リロードをまたいでプリセット名を戻すための台帳（永続プロセスID → プリセット名）。 */
/** フォーカスを移さずに作るターミナルの開き方: 裏のタブにし、タブもグループも前に出さない。 */
const PRESERVE_FOCUS_LOCATION = { preserveFocus: true, paradisInactive: true } as const;

const PRESET_TITLE_STORAGE_KEY = 'paradis.terminal.presets.restoredTitles';
/** 台帳に残す件数の上限。消えた端末の分を確実に掃除する手がないので、古いものから捨てる。 */
const MAX_REMEMBERED_PRESET_TITLES = 200;

/**
 * workspace ソースのプリセットを「このマシンでだけ非表示にする」台帳のキー。値は
 * {@link paradisLocallyHiddenKeys} の作るキーの配列（.paracode.json には一切書き込まない、
 * このマシンだけの表示設定）。StorageTarget.MACHINE なので Settings Sync でも同期されない。
 */
const LOCALLY_HIDDEN_WORKSPACE_PRESETS_STORAGE_KEY = 'paradis.terminal.presets.locallyHiddenWorkspace';

/**
 * タブバーのフォルダボタンにフォルダ名も出すフォルダの台帳。値は
 * {@link paradisPresetFolderKey} の配列。フォルダは複数プリセットが同じ文字列タグを持つだけの
 * 存在で「設定を書き込む先の1件」が無いため、定義ファイル側ではなくこの端末の台帳に持つ。
 * PROFILE スコープなので、ユーザー設定由来のフォルダはどのワークスペースでも同じ見た目になる
 * （workspace 由来のフォルダはキーに .paracode.json の URI を含むため、他リポジトリと混ざらない）。
 */
const FOLDER_LABEL_SHOWN_STORAGE_KEY = 'paradis.terminal.presets.folderLabelShown';

/** 書き換えるために読んだ `.paracode.json` の中身と、読んだ時の版（書き戻すときに付ける）。 */
interface IParadisPresetFileRead {
	readonly parsed: IParadisPresetFileContent;
	readonly etag?: string;
	readonly mtime?: number;
}

export class ParadisPresetService extends Disposable implements IParadisPresetService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangePresets = this._register(new Emitter<void>());
	readonly onDidChangePresets: Event<void> = this._onDidChangePresets.event;

	/** フォルダURI(string) → そのフォルダの .paracode.json の watcher。変わったフォルダだけ作り直す。 */
	private readonly _folderStores = this._register(new DisposableMap<string, DisposableStore>());
	/** フォルダURI(string) → .paracode.json 由来のプリセット */
	private readonly _workspacePresets = new Map<string, IParadisResolvedPreset[]>();
	/**
	 * フォルダURI(string) → .paracode.json の presetFolders 由来の空フォルダ台帳。
	 * _watchFolder の update() が presets と同じ1回のファイル読み込み・パースから両方を取り出す
	 * （同じファイルを2回読まないため）。
	 */
	private readonly _workspacePresetFolders = new Map<string, IParadisResolvedPresetFolder[]>();
	/** {@link paradisLocallyHiddenKeys} のキーの集合。LOCALLY_HIDDEN_WORKSPACE_PRESETS_STORAGE_KEY 参照。 */
	private readonly _locallyHiddenWorkspacePresets = new Set<string>();
	/** フォルダ名をボタンに出すフォルダのキー集合。FOLDER_LABEL_SHOWN_STORAGE_KEY 参照。 */
	private readonly _folderLabelShown = new Set<string>();

	/**
	 * 現在のウィンドウの remote authority。未接続（ローカル）は undefined に正規化する。
	 * authority は起動時に確定して以後変わらないため、hosts 条件（{@link paradisPresetHostsMatch}）
	 * の再評価は設定・ファイル変更時だけで足りる。
	 */
	private get _currentRemoteAuthority(): string | undefined {
		return this.environmentService.remoteAuthority || undefined;
	}

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustService: IWorkspaceTrustManagementService,
		@ILogService private readonly logService: ILogService,
		@IParadisTerminalScopeService private readonly terminalScopeService: IParadisTerminalScopeService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IParadisAgentStatusStore private readonly agentStatusStore: IParadisAgentStatusStore,
		@IParadisAuxiliaryWindowScopeService private readonly auxiliaryWindowScopeService: IParadisAuxiliaryWindowScopeService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();

		for (const key of this._readLocallyHiddenWorkspacePresets()) {
			this._locallyHiddenWorkspacePresets.add(key);
		}
		// 同じワークスペースを2ウィンドウで開いていると、この台帳（WORKSPACE スコープ）は両方から
		// 見える。片方だけがメモリ上の Set を持ち続けると、後から書き込んだ方が先勝ちで上書きし、
		// 相手側が非表示にした分を消してしまう。ストレージ側の変更を都度取り込んで自分の Set を
		// 追従させておけば、次に自分が書き込むときには既に相手の分を含んだ状態から始められる。
		this._register(this.storageService.onDidChangeValue(StorageScope.WORKSPACE, LOCALLY_HIDDEN_WORKSPACE_PRESETS_STORAGE_KEY, this._store)(() => {
			this._locallyHiddenWorkspacePresets.clear();
			for (const key of this._readLocallyHiddenWorkspacePresets()) {
				this._locallyHiddenWorkspacePresets.add(key);
			}
			this._reapplyLocallyHidden();
			this._onDidChangePresets.fire();
		}));

		for (const key of this._readFolderLabelShown()) {
			this._folderLabelShown.add(key);
		}
		// 非表示台帳と同じ理由（複数ウィンドウで同じ台帳を共有する）で、他ウィンドウの書き込みを
		// 都度取り込んでから自分が書けるようにしておく。
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, FOLDER_LABEL_SHOWN_STORAGE_KEY, this._store)(() => {
			this._folderLabelShown.clear();
			for (const key of this._readFolderLabelShown()) {
				this._folderLabelShown.add(key);
			}
			this._onDidChangePresets.fire();
		}));

		// リロードで復元されたターミナルにプリセット名を戻す。すでに復元済みのものと、これから
		// 復元されるものの両方を見る（このサービスの生成と復元の順序は保証されていない）。
		for (const instance of this.terminalService.instances) {
			this._restorePresetTitle(instance);
		}
		this._register(this.terminalService.onDidCreateInstance(instance => this._restorePresetTitle(instance)));

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_PRESETS_SETTING) || e.affectsConfiguration(PARADIS_PRESET_FOLDERS_SETTING)) {
				this._onDidChangePresets.fire();
			}
		}));
		this._register(this.contextService.onDidChangeWorkspaceFolders(() => this._refreshFolders()));
		// 台帳のキーはワークツリーを親リポジトリへ寄せて作る。ワークツリーの一覧はこのサービスより後に
		// 揃うことがあるので、揃ったら（変わったら）キーを作り直して焼き直す。
		this._register(Event.any(this.worktreeService.onDidChangeWorktrees, this.workspaceSwitchService.onDidChangeRepositories)(() => {
			if (this._reapplyLocallyHidden()) {
				this._onDidChangePresets.fire();
			}
		}));
		// 信頼状態が変わったら workspace 由来プリセットの表示可否が変わる
		this._register(this.workspaceTrustService.onDidChangeTrust(() => this._onDidChangePresets.fire()));
		this._refreshFolders();
	}

	/**
	 * リポジトリ由来 (.paracode.json) のプリセットは「リポジトリを開いただけで任意コマンドの
	 * ボタンが生える」攻撃面になるため、Workspace Trust で信頼されるまで一切表示・実行しない
	 * (upstream が tasks.json を Workspace Trust で守っているのと同じ整理)。
	 */
	private get _workspacePresetsAllowed(): boolean {
		return this.workspaceTrustService.isWorkspaceTrusted();
	}

	// --- 読み込み --------------------------------------------------------------------------------

	get presets(): readonly IParadisResolvedPreset[] {
		const result: IParadisResolvedPreset[] = [];
		if (this._workspacePresetsAllowed) {
			for (const folder of this.contextService.getWorkspace().folders) {
				result.push(...(this._workspacePresets.get(folder.uri.toString()) ?? []));
			}
		}
		result.push(...this._readUserPresets().filter(preset => this._matchesCurrentWorkspace(preset)));
		return result;
	}

	get folders(): readonly IParadisResolvedPresetFolder[] {
		return this._foldersFor(this.presets);
	}

	/**
	 * {@link folders} の実体。既に presets を計算済みの呼び出し元（createFolder 等）は、
	 * `this.folders`（内部で presets を再計算する）ではなくこちらを直接呼ぶことで、同じ内容の
	 * 二重パースを避けられる。
	 */
	private _foldersFor(presets: readonly IParadisResolvedPreset[]): readonly IParadisResolvedPresetFolder[] {
		const result: IParadisResolvedPresetFolder[] = [];
		if (this._workspacePresetsAllowed) {
			for (const folder of this.contextService.getWorkspace().folders) {
				result.push(...(this._workspacePresetFolders.get(folder.uri.toString()) ?? []));
			}
		}
		result.push(...this._readUserPresetFolders());
		// 実プリセットが既にその名前の folder を1件以上持っているものは除外する——台帳は
		// 「まだ中身が無い」フォルダ専用の記録であって、実プリセット側と二重に一覧へ出すものではない。
		const namesWithPresets = new Set(paradisDistinctFolderNames(presets));
		return result.filter(folder => !namesWithPresets.has(folder.name));
	}

	private _readUserPresets(): IParadisResolvedPreset[] {
		const raw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
		if (!Array.isArray(raw)) {
			return [];
		}
		// 位置は「不正エントリを取り除く前」の配列で数える。保存・削除はこの位置で書き戻すため、
		// 読み飛ばした1件のぶんだけずれると無関係なプリセットを書き換えてしまう。
		const takenIds = new Set<string>();
		return raw
			.map((definition, index) => ({ definition, index }))
			.filter((entry): entry is { definition: IParadisPresetDefinition; index: number } => isValidPresetDefinition(entry.definition))
			.map(({ definition, index }) => {
				// 設定は手で編集できる。エントリごとコピーされて id が重複していたら、その id は
				// 識別子として使えない（2件目を触ったつもりで1件目が書き換わる）ので位置に落とす。
				const entry: IParadisPresetDefinition = { ...definition, id: paradisUsablePresetId(definition, takenIds) };
				return {
					...entry,
					source: 'user' as const,
					sourceIndex: index,
					key: paradisPresetKey('user', undefined, entry, index),
					envInactive: !paradisPresetHostsMatch(entry.hosts, this._currentRemoteAuthority),
				};
			});
	}

	/** ユーザー設定側の空フォルダ台帳（{@link PARADIS_PRESET_FOLDERS_SETTING}）を解決済みの形へ変換する。 */
	private _readUserPresetFolders(): IParadisResolvedPresetFolder[] {
		const raw = this.configurationService.getValue<unknown>(PARADIS_PRESET_FOLDERS_SETTING);
		if (!Array.isArray(raw)) {
			return [];
		}
		return raw
			.map((name, index) => ({ name, index }))
			.filter((entry): entry is { name: string; index: number } => typeof entry.name === 'string' && entry.name.trim().length > 0)
			.map(({ name, index }) => ({ name: name.trim(), source: 'user' as const, sourceIndex: index }));
	}

	/**
	 * .paracode.json の presetFolders（空フォルダ台帳）を解決済みの形へ変換する。
	 * {@link _parseWorkspacePresets} と同じく、位置は「不正エントリを取り除く前」の配列で数える。
	 */
	private _parseWorkspacePresetFolders(raw: unknown, presetFile: URI): IParadisResolvedPresetFolder[] {
		if (!Array.isArray(raw)) {
			return [];
		}
		return raw
			.map((name, index) => ({ name, index }))
			.filter((entry): entry is { name: string; index: number } => typeof entry.name === 'string' && entry.name.trim().length > 0)
			.map(({ name, index }) => ({ name: name.trim(), source: 'workspace' as const, sourceUri: presetFile, sourceIndex: index }));
	}

	/**
	 * `appliesTo` の 1 エントリがこのフォルダを指しているか。
	 *
	 * 絶対パス指定は `uri.path`（POSIX 表記）でも受ける。SSH で繋いだフォルダは
	 * `vscode-remote://ssh-remote+host/home/u/repo` なので、`fsPath` だけで比べると
	 * Windows クライアントでは `\home\u\repo` になり、ユーザーが書いた `/home/u/repo` と
	 * 一致しない。ローカルの Windows パス指定も引き続き通るよう、両方を許容する。
	 */
	private _appliesToFolder(entry: string, folderUri: URI): boolean {
		return entry === basename(folderUri) || entry === folderUri.fsPath || entry === folderUri.path;
	}

	private _matchesCurrentWorkspace(preset: IParadisPresetDefinition): boolean {
		if (!Array.isArray(preset.appliesTo) || preset.appliesTo.length === 0) {
			return true;
		}
		const folders = this.contextService.getWorkspace().folders;
		return preset.appliesTo.some(entry => folders.some(folder => this._appliesToFolder(entry, folder.uri)));
	}

	async getPresetsForFolder(folderUri: URI): Promise<readonly IParadisResolvedPreset[]> {
		const result: IParadisResolvedPreset[] = [];
		// ここは「いま開いていないフォルダ」も指定されうる（モバイルからの一覧要求は、PC で
		// 開いていないスペースを指す）。その場合に現在のワークスペースの信頼で可否を決めると、
		// 手元が信頼済みというだけで、開いてもいないリポジトリの .paracode.json が読まれる。
		// 対象フォルダ自身の信頼で判断する。
		if ((await this.workspaceTrustService.getUriTrustInfo(folderUri)).trusted) {
			result.push(...await this._loadWorkspacePresetFile(joinPath(folderUri, PARADIS_WORKSPACE_PRESET_FILE)));
		}
		result.push(...this._readUserPresets().filter(preset => {
			if (!Array.isArray(preset.appliesTo) || preset.appliesTo.length === 0) {
				return true;
			}
			return preset.appliesTo.some(entry => this._appliesToFolder(entry, folderUri));
		}));
		return result;
	}

	/**
	 * フォルダが増減したときに、変わったフォルダの watcher だけを作り直す。残ったフォルダは
	 * watcher と読み込み済みの内容をそのまま使う（スペースの切り替えのたびに全部読み直さない）。
	 * 変更の知らせは 1 回だけ出す。増えたフォルダがあれば、その読み込みが全部済んでから出す。
	 */
	private _refreshFolders(): void {
		const current = new Map(this.contextService.getWorkspace().folders.map(folder => [folder.uri.toString(), folder]));
		let removed = false;
		for (const key of [...this._folderStores.keys()]) {
			if (!current.has(key)) {
				this._folderStores.deleteAndDispose(key);
				this._workspacePresets.delete(key);
				this._workspacePresetFolders.delete(key);
				removed = true;
			}
		}
		const loads: Promise<boolean>[] = [];
		for (const [key, folder] of current) {
			if (!this._folderStores.has(key)) {
				loads.push(this._watchFolder(folder));
			}
		}
		if (loads.length > 0) {
			void Promise.all(loads).then(results => {
				if (results.some(loaded => loaded)) {
					this._onDidChangePresets.fire();
				}
			});
		} else if (removed) {
			this._onDidChangePresets.fire();
		}
	}

	/** watcher を張り、最初の読み込みを返す（知らせは出さない。読み込めたかを返す）。 */
	private _watchFolder(folder: IWorkspaceFolder): Promise<boolean> {
		const store = new DisposableStore();
		const key = folder.uri.toString();
		this._folderStores.set(key, store);
		const presetFile = joinPath(folder.uri, PARADIS_WORKSPACE_PRESET_FILE);

		const update = async (notify: boolean): Promise<boolean> => {
			const { presets, folders } = await this._loadWorkspacePresetFileFull(presetFile);
			if (store.isDisposed) {
				return false;
			}
			this._workspacePresets.set(key, presets);
			this._workspacePresetFolders.set(key, folders);
			if (notify) {
				this._onDidChangePresets.fire();
			}
			return true;
		};

		const throttler = store.add(new RunOnceScheduler(() => update(true), 300));
		const watcher = store.add(this.fileService.createWatcher(presetFile, { recursive: false, excludes: [] }));
		store.add(watcher.onDidChange(() => throttler.schedule()));
		return update(false);
	}

	private async _loadWorkspacePresetFile(presetFile: URI): Promise<IParadisResolvedPreset[]> {
		return (await this._loadWorkspacePresetFileFull(presetFile)).presets;
	}

	/**
	 * .paracode.json を1回だけ読み込み・パースして、presets と presetFolders（空フォルダ台帳）の
	 * 両方を取り出す。{@link _watchFolder} の update() はここを1回呼ぶだけで両方のキャッシュを
	 * 更新できる——presets 用と presetFolders 用で別々に読むと同じファイルを2回読むことになる。
	 */
	private async _loadWorkspacePresetFileFull(presetFile: URI): Promise<{ presets: IParadisResolvedPreset[]; folders: IParadisResolvedPresetFolder[] }> {
		try {
			const content = await this.fileService.readFile(presetFile);
			const parsed = parseJsonc<{ presets?: unknown[]; presetFolders?: unknown[] }>(content.value.toString());
			if (!parsed) {
				return { presets: [], folders: [] };
			}
			return {
				presets: this._parseWorkspacePresets(parsed.presets, presetFile),
				folders: this._parseWorkspacePresetFolders(parsed.presetFolders, presetFile),
			};
		} catch (error) {
			// ファイルが無いのは正常。壊れた JSON は警告だけ出して無視する
			if ((error as { fileOperationResult?: unknown })?.fileOperationResult === undefined) {
				this.logService.warn(`[ParadisPresets] Failed to parse ${presetFile.toString()}`, error);
			}
			return { presets: [], folders: [] };
		}
	}

	private _parseWorkspacePresets(rawPresets: unknown, presetFile: URI): IParadisResolvedPreset[] {
		if (!Array.isArray(rawPresets)) {
			return [];
		}
		const takenIds = new Set<string>();
		const valid = rawPresets
			.map((definition, index) => ({ definition, index }))
			.filter((entry): entry is { definition: IParadisPresetDefinition; index: number } => isValidPresetDefinition(entry.definition));
		const sharedNames = paradisSharedPresetNames(valid.map(entry => entry.definition));
		const { repositoryPresetFile, relatedPresetFiles } = this._presetFilesOfRepository(presetFile);
		return valid
			.map(({ definition, index }) => {
				const entry: IParadisPresetDefinition = { ...definition, id: paradisUsablePresetId(definition, takenIds) };
				return {
					...entry,
					appliesTo: undefined,
					source: 'workspace' as const,
					sourceUri: presetFile,
					sourceIndex: index,
					key: paradisPresetKey('workspace', presetFile, entry, index),
					locallyHidden: paradisIsLocallyHidden(this._locallyHiddenWorkspacePresets, paradisLocallyHiddenKeys(repositoryPresetFile, relatedPresetFiles, entry, sharedNames.has(entry.name.trim()))),
					envInactive: !paradisPresetHostsMatch(entry.hosts, this._currentRemoteAuthority),
				};
			});
	}

	// --- 保存 ------------------------------------------------------------------------------------

	/**
	 * 対象の位置を解決する。見失っていたら**黙って別の解釈に倒さず**例外にする。
	 * 追加に倒すと「編集したつもりが複製になる」、無視すると「削除を押したのに何も起きない」
	 * ——どちらもユーザーからは操作が効かなかったようにしか見えない。
	 */
	private _requirePresetIndex(list: readonly unknown[], preset: IParadisResolvedPreset): number {
		const index = paradisResolvePresetIndex(list, preset);
		if (index < 0) {
			throw new Error(STR_PRESET_GONE);
		}
		return index;
	}

	/** ユーザー設定に書き込む id を決める。既存の id を引き継ぎ、無ければ他と衝突しない値を採番する。 */
	private _assignUserPresetId(definition: IParadisPresetDefinition, list: readonly unknown[], replaceIndex: number): string {
		const existing = replaceIndex >= 0 ? list[replaceIndex] : undefined;
		const inherited = definition.id ?? (isValidPresetDefinition(existing) ? existing.id : undefined);
		const taken = new Set(list
			.filter((entry, index) => index !== replaceIndex)
			.filter(isValidPresetDefinition)
			.map(entry => entry.id));
		// 引き継げるのは、他のエントリが使っていない id だけ。設定を手でコピーして重複した id は
		// 読み込み側が毎回捨てているので、書き込む機会に採番し直して直す。
		if (inherited && !taken.has(inherited)) {
			return inherited;
		}
		let id = generateUuid().slice(0, 8);
		while (taken.has(id)) {
			id = generateUuid().slice(0, 8);
		}
		return id;
	}

	async savePreset(definition: IParadisPresetDefinition, target: ParadisPresetSource, options?: IParadisSavePresetOptions): Promise<void> {
		const replace = options?.replace?.source === target ? options.replace : undefined;
		if (target === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
			const list: unknown[] = Array.isArray(raw) ? [...raw] : [];
			const index = replace ? this._requirePresetIndex(list, replace) : -1;
			// ユーザー設定は自分だけのファイルなので id を書き込む。名前を変えても同じ
			// プリセットとして追跡でき、同名が並んでも取り違えない。
			const entry: IParadisPresetDefinition = { ...definition, id: this._assignUserPresetId(definition, list, index) };
			if (index >= 0) {
				list[index] = entry;
			} else {
				list.push(entry);
			}
			await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
		} else {
			// 編集なら定義元のファイルへ書き戻す（複数フォルダを開いていても取り違えない）
			const presetFile = replace?.sourceUri ?? this._defaultWorkspacePresetFile();
			// リポジトリレベルには appliesTo は不要（そのリポジトリ自体が対象）。
			// id も書かない——git で共有されるファイルに識別子を足すと、実装都合の差分が
			// チーム全員のレビューに出てしまう。位置で識別する。
			const { appliesTo: _appliesTo, id: _id, ...cleaned } = definition;
			await this._updatePresetFile(presetFile, parsed => {
				const list: unknown[] = Array.isArray(parsed.presets) ? [...parsed.presets] : [];
				const index = replace ? this._requirePresetIndex(list, replace) : -1;
				if (index >= 0) {
					list[index] = cleaned;
				} else {
					list.push(cleaned);
				}
				parsed.presets = list;
				return true;
			});
		}
	}

	private _defaultWorkspacePresetFile(): URI {
		const folder = this.contextService.getWorkspace().folders[0];
		if (!folder) {
			throw new Error('No workspace folder is open.');
		}
		return joinPath(folder.uri, PARADIS_WORKSPACE_PRESET_FILE);
	}

	/**
	 * .paracode.json のURIから、それを持つワークスペースフォルダを引く。`joinPath(uri, '..')` の
	 * ような相対 URI 演算はパスの正規化差（末尾スラッシュの有無等）に依存して壊れやすいため、
	 * 各ワークスペースフォルダの定義元ファイルURIを実際に組み立てて文字列比較する。
	 */
	private _workspaceFolderForPresetFile(presetFile: URI): IWorkspaceFolder | undefined {
		return this.contextService.getWorkspace().folders.find(folder =>
			joinPath(folder.uri, PARADIS_WORKSPACE_PRESET_FILE).toString() === presetFile.toString());
	}

	async movePresets(plan: IParadisPresetMovePlan): Promise<void> {
		const first = plan.moving[0];
		if (!first) {
			return;
		}
		// 定義元（ユーザー設定 / どの .paracode.json か）を跨ぐ移動は書き込み先が決められないので
		// 受け付けない。ダイアログ側でも止めているが、渡されたら何も書かずに例外にする。
		const scopeKey = paradisPresetScopeKey(first);
		if (plan.moving.some(preset => paradisPresetScopeKey(preset) !== scopeKey) || (plan.anchor && paradisPresetScopeKey(plan.anchor) !== scopeKey)) {
			throw new Error(STR_PRESET_GONE);
		}
		// 一覧を描いた後に配列が変わって対象を見失ったら、何も書かずに黙る（保存・削除と違って例外にしない）。
		// 並び替えは連打される操作で、ダイアログを出すと押した回数だけ積み上がる。次の再読み込みで
		// 一覧が正しい順序に更新されるので、取り返しの付かない結果にもならない。
		const gone = new Error(STR_PRESET_GONE);
		const reorder = (list: readonly unknown[]): unknown[] | undefined => {
			try {
				return paradisMovePresetDefinitions(list, plan, () => gone);
			} catch (error) {
				if (error === gone) {
					return undefined;
				}
				throw error;
			}
		};
		if (first.source === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
			const list = reorder(Array.isArray(raw) ? [...raw] : []);
			if (list) {
				await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
			}
			return;
		}
		if (!first.sourceUri) {
			return;
		}
		const written = await this._updatePresetFile(first.sourceUri, parsed => {
			const reordered = reorder(Array.isArray(parsed.presets) ? [...parsed.presets] : []);
			if (!reordered) {
				return false;
			}
			parsed.presets = reordered;
			return true;
		});
		if (!written) {
			return;
		}
		// setPresetsFolder と同じく、watcher の再読込を待たずにキャッシュを書き込んだ内容へ更新する。
		const workspaceFolder = this._workspaceFolderForPresetFile(first.sourceUri);
		if (workspaceFolder) {
			this._workspacePresets.set(workspaceFolder.uri.toString(), this._parseWorkspacePresets(written.presets, first.sourceUri));
			this._onDidChangePresets.fire();
		}
	}

	/**
	 * プリセットを1件だけ削除する。**名前で消さない**——同じ名前のプリセットが並んでいると
	 * 巻き添えで全部消える（この機能が名前を識別子として扱っていた頃の実害）。
	 */
	async deletePreset(preset: IParadisResolvedPreset): Promise<void> {
		if (preset.source === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
			const list: unknown[] = Array.isArray(raw) ? [...raw] : [];
			list.splice(this._requirePresetIndex(list, preset), 1);
			await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
		} else if (preset.sourceUri) {
			await this._updatePresetFile(preset.sourceUri, (parsed, retry) => {
				const list: unknown[] = Array.isArray(parsed.presets) ? [...parsed.presets] : [];
				const index = this._presetIndexForUpdate(list, preset, retry);
				if (index < 0) {
					return false;
				}
				list.splice(index, 1);
				parsed.presets = list;
				return true;
			});
		}
	}

	/**
	 * ピン留めだけを切り替える。渡された `preset`（解決済み）を丸ごと書き込まない——
	 * `source`/`sourceUri`/`sourceIndex`/`key` は own property として乗っているため、
	 * スプレッドすると定義元ファイルへそのまま書き込まれてしまう（user 設定・.paracode.json
	 * いずれも実装都合の値を書く経路を作らない、という {@link _requireDefinitionAt} と同じ理由）。
	 * 対象の位置から現在の定義を読み直し、`pinned` だけを上書きして書き戻す。
	 */
	async setPresetPinned(preset: IParadisResolvedPreset, pinned: boolean): Promise<void> {
		if (preset.source === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
			const list: unknown[] = Array.isArray(raw) ? [...raw] : [];
			const index = this._requirePresetIndex(list, preset);
			list[index] = { ...this._requireDefinitionAt(list, index), pinned };
			await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
			return;
		}
		if (!preset.sourceUri) {
			return;
		}
		await this._updatePresetFile(preset.sourceUri, (parsed, retry) => {
			const list: unknown[] = Array.isArray(parsed.presets) ? [...parsed.presets] : [];
			const index = this._presetIndexForUpdate(list, preset, retry);
			if (index < 0) {
				return false;
			}
			list[index] = { ...this._requireDefinitionAt(list, index), pinned };
			parsed.presets = list;
			return true;
		});
	}

	/**
	 * {@link _locallyHiddenWorkspacePresets} で照合するキー（{@link paradisLocallyHiddenKeys}）。
	 * `siblings` は同じ .paracode.json から読んだプリセット。名前が重なるかの判定に使う。
	 */
	private _locallyHiddenKeys(sourceUri: URI, definition: IParadisPresetDefinition, siblings: readonly { readonly name: string }[]): IParadisLocallyHiddenKeys {
		const nameIsShared = paradisSharedPresetNames(siblings).has(definition.name.trim());
		const { repositoryPresetFile, relatedPresetFiles } = this._presetFilesOfRepository(sourceUri);
		return paradisLocallyHiddenKeys(repositoryPresetFile, relatedPresetFiles, definition, nameIsShared);
	}

	/**
	 * 「自分だけ非表示」のキーに使う .paracode.json。ワークツリーの中の .paracode.json は親リポジトリの
	 * .paracode.json に寄せる（ワークツリーは親の写しを持つので、ワークツリーを作るたびに隠したものが
	 * 戻らないように）。ワークツリーでなければ、または一覧がまだ揃っていなければ、そのまま返す。
	 * `relatedPresetFiles` は、開いているファイルと、同じ親に属する全ワークツリーの .paracode.json。
	 *
	 * ワークツリーはディスクで見つけた全件（`getDetectedWorktrees`）から探す。`getWorktrees` は
	 * `autoImportWorktrees` が OFF だと Para Code の外で作ったワークツリーを含まず、親へ寄せられない。
	 */
	private _presetFilesOfRepository(presetFile: URI): { readonly repositoryPresetFile: URI; readonly relatedPresetFiles: readonly URI[] } {
		const folder = dirname(presetFile);
		for (const repository of this.workspaceSwitchService.repositories) {
			const worktrees = this.worktreeService.getDetectedWorktrees(repository.id);
			if (isEqual(repository.uri, folder) || worktrees.some(worktree => isEqual(worktree.uri, folder))) {
				return {
					repositoryPresetFile: joinPath(repository.uri, PARADIS_WORKSPACE_PRESET_FILE),
					relatedPresetFiles: [presetFile, ...worktrees.map(worktree => joinPath(worktree.uri, PARADIS_WORKSPACE_PRESET_FILE))],
				};
			}
		}
		return { repositoryPresetFile: presetFile, relatedPresetFiles: [presetFile] };
	}

	private _readLocallyHiddenWorkspacePresets(): string[] {
		try {
			const raw = this.storageService.get(LOCALLY_HIDDEN_WORKSPACE_PRESETS_STORAGE_KEY, StorageScope.WORKSPACE);
			const parsed: unknown = raw ? JSON.parse(raw) : undefined;
			return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
		} catch {
			// 壊れた台帳は空扱いにする（何も非表示にならないだけで、機能そのものは動く）。
			return [];
		}
	}

	private _writeLocallyHiddenWorkspacePresets(): void {
		this.storageService.store(
			LOCALLY_HIDDEN_WORKSPACE_PRESETS_STORAGE_KEY,
			JSON.stringify([...this._locallyHiddenWorkspacePresets]),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
	}

	/**
	 * .paracode.json から読み込み済みのキャッシュ（{@link _workspacePresets}）に、
	 * {@link _locallyHiddenWorkspacePresets} の現在の中身を `locallyHidden` として焼き直す。
	 * 台帳を変えたのにここを呼ばないと、`onDidChangePresets` を発火しても `presets` getter が
	 * 返す配列（キャッシュそのもの）は古い `locallyHidden` のままで、表示が一切変わらない。
	 * ファイルの再読み込み（fileService 経由）は不要——計算値を1フィールド差し替えるだけ。
	 * どれかの表示が変わったら true を返す。
	 */
	private _reapplyLocallyHidden(): boolean {
		let changed = false;
		for (const [folderKey, presets] of this._workspacePresets) {
			this._workspacePresets.set(folderKey, presets.map(preset => {
				const hidden = preset.sourceUri ? paradisIsLocallyHidden(this._locallyHiddenWorkspacePresets, this._locallyHiddenKeys(preset.sourceUri, preset, presets)) : false;
				if (preset.locallyHidden === hidden) {
					return preset;
				}
				changed = true;
				return { ...preset, locallyHidden: hidden };
			}));
		}
		return changed;
	}

	/**
	 * workspace ソースのプリセットをこのマシンだけで隠す／戻す。定義元の .paracode.json には
	 * 一切書き込まない——git で共有されるファイルを、個人の表示都合で書き換えないため
	 * （{@link setPresetPinned} との使い分けは interface 側のコメント参照）。
	 *
	 * 同じワークスペースを複数ウィンドウで開いている場合に備え、書き込む直前にストレージから
	 * 読み直して自分の Set へ合流させる（他ウィンドウが自分より後に読み込んで先に書いていた分を
	 * 上書きで消さないため）。
	 */
	setWorkspacePresetLocallyHidden(preset: IParadisResolvedPreset, hidden: boolean): void {
		if (preset.source !== 'workspace' || !preset.sourceUri) {
			return;
		}
		for (const key of this._readLocallyHiddenWorkspacePresets()) {
			this._locallyHiddenWorkspacePresets.add(key);
		}
		const sourceUri = preset.sourceUri;
		const siblings = [...this._workspacePresets.values()].flat().filter(candidate => candidate.sourceUri && isEqual(candidate.sourceUri, sourceUri));
		const keys = this._locallyHiddenKeys(sourceUri, preset, siblings.length > 0 ? siblings : [preset]);
		const wasHidden = paradisIsLocallyHidden(this._locallyHiddenWorkspacePresets, keys);
		if (hidden === wasHidden) {
			return;
		}
		if (hidden) {
			this._locallyHiddenWorkspacePresets.add(keys.primary);
		} else {
			// 照合に使うほかのキー（旧形式・ワークツリーの URI で書かれたもの）も消す。1 つでも残ると隠れたままになる。
			this._locallyHiddenWorkspacePresets.delete(keys.primary);
			for (const alias of keys.aliases) {
				this._locallyHiddenWorkspacePresets.delete(alias);
			}
		}
		this._writeLocallyHiddenWorkspacePresets();
		this._reapplyLocallyHidden();
		this._onDidChangePresets.fire();
	}

	isFolderLabelShown(folderKey: string): boolean {
		return this._folderLabelShown.has(folderKey);
	}

	setFolderLabelShown(folderKey: string, shown: boolean): void {
		// 書き込む直前に読み直して合流させる（複数ウィンドウで先勝ちの上書き消失を避ける）。
		for (const key of this._readFolderLabelShown()) {
			this._folderLabelShown.add(key);
		}
		if (shown === this._folderLabelShown.has(folderKey)) {
			return;
		}
		if (shown) {
			this._folderLabelShown.add(folderKey);
		} else {
			this._folderLabelShown.delete(folderKey);
		}
		this.storageService.store(
			FOLDER_LABEL_SHOWN_STORAGE_KEY,
			JSON.stringify([...this._folderLabelShown]),
			StorageScope.PROFILE,
			StorageTarget.MACHINE,
		);
		this._onDidChangePresets.fire();
	}

	private _readFolderLabelShown(): string[] {
		try {
			const raw = this.storageService.get(FOLDER_LABEL_SHOWN_STORAGE_KEY, StorageScope.PROFILE);
			const parsed: unknown = raw ? JSON.parse(raw) : undefined;
			return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
		} catch {
			// 壊れた台帳は空扱い（全フォルダがアイコンのみに戻るだけで、機能は動く）。
			return [];
		}
	}

	// --- フォルダ・一括操作 ------------------------------------------------------------------------

	/** 対象プリセットを、保存先（user / 各 .paracode.json）ごとに束ねる。ワークスペース由来のみ。 */
	private _groupByWorkspaceFile(presets: readonly IParadisResolvedPreset[]): readonly { uri: URI; targets: IParadisResolvedPreset[] }[] {
		const byFile = new Map<string, { uri: URI; targets: IParadisResolvedPreset[] }>();
		for (const preset of presets) {
			if (preset.source !== 'workspace' || !preset.sourceUri) {
				continue;
			}
			const key = preset.sourceUri.toString();
			const bucket = byFile.get(key);
			if (bucket) {
				bucket.targets.push(preset);
			} else {
				byFile.set(key, { uri: preset.sourceUri, targets: [preset] });
			}
		}
		return [...byFile.values()];
	}

	/**
	 * `.paracode.json` を読み、`mutate` で書き換えて書き戻す。読んだ時の mtime と etag を付けて書き
	 * （`FileService` は両方あるときだけ比べる）、別のウィンドウが間に保存していたら読み直して 1 回だけ
	 * やり直す。付けずに書くと、間に保存された中身を黙って消す。`mutate` は渡された中身から毎回
	 * 位置を引き直すこと（やり直しでは別の中身が渡り、`retry` が true になる）。false を返したら書かずに
	 * undefined を返す。`firstRead` を渡すと 1 回目はそれを使う（先に全ファイルの対象を確かめてから書く
	 * 一括の操作のため）。`silentReadFailure` なら、読めない（構文エラーを含む）ときは書かずに undefined を返す。
	 */
	private async _updatePresetFile(presetFile: URI, mutate: (parsed: IParadisPresetFileContent, retry: boolean) => boolean, options?: { readonly firstRead?: IParadisPresetFileRead; readonly silentReadFailure?: boolean }): Promise<IParadisPresetFileContent | undefined> {
		for (let attempt = 0; ; attempt++) {
			let read: IParadisPresetFileRead;
			try {
				read = attempt === 0 && options?.firstRead ? options.firstRead : await this._readPresetFileWithVersion(presetFile);
			} catch (error) {
				if (options?.silentReadFailure) {
					return undefined;
				}
				throw error;
			}
			if (!mutate(read.parsed, attempt > 0)) {
				return undefined;
			}
			try {
				await this.fileService.writeFile(presetFile, VSBuffer.fromString(JSON.stringify(read.parsed, null, '\t') + '\n'), read.etag !== undefined ? { etag: read.etag, mtime: read.mtime } : undefined);
				return read.parsed;
			} catch (error) {
				if (attempt === 0 && error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_MODIFIED_SINCE) {
					continue;
				}
				throw error;
			}
		}
	}

	private async _readPresetFileWithVersion(presetFile: URI): Promise<IParadisPresetFileRead> {
		const version: { etag?: string; mtime?: number } = {};
		const parsed = await this._readPresetFileForUpdate(presetFile, version);
		return { parsed, etag: version.etag, mtime: version.mtime };
	}

	/**
	 * {@link _updatePresetFile} の `mutate` の中で対象の位置を引く。1 回目に見失ったら例外にするが、
	 * やり直しで見失ったときは -1 を返す。間に保存した別のウィンドウが消したということなので、
	 * 削除・ピン留め・フォルダ分けはその対象について何もしない。
	 */
	private _presetIndexForUpdate(list: readonly unknown[], preset: IParadisResolvedPreset, retry: boolean): number {
		return retry ? paradisResolvePresetIndex(list, preset) : this._requirePresetIndex(list, preset);
	}

	/**
	 * 書き換えるために `.paracode.json` を読む。ファイルが無いときだけ空から始める。読めない
	 * （一時的な読み込みの失敗、編集途中の構文エラー）ときは例外にして書かない。空から書き出すと、
	 * ファイルにあった他のプリセットや設定がすべて消える。
	 */
	private async _readPresetFileForUpdate(presetFile: URI, read?: { etag?: string; mtime?: number }): Promise<IParadisPresetFileContent> {
		let text: string;
		try {
			const content = await this.fileService.readFile(presetFile);
			if (read) {
				read.etag = content.etag;
				read.mtime = content.mtime;
			}
			text = content.value.toString();
		} catch (error) {
			if (error instanceof Error && toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
				return {};
			}
			throw error;
		}
		const parsed = paradisParsePresetFileForUpdate(text);
		if (parsed === undefined) {
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.presets.fileUnreadable', "{0} の書式が正しくないため、書き込みませんでした。ファイルを直してから、もう一度実行してください。", basename(presetFile)));
		}
		return parsed;
	}

	/**
	 * 指定位置の定義を返す。無効な内容（手編集で壊れた等）なら対象を見失ったのと同様に扱う。
	 * `_requirePresetIndex` が返す位置は常にここを通す——「見失ったら別の何かにフォールバックする」
	 * 経路を作らない（.paracode.json へ実装都合の値を書き込んでしまう事故を避けるため）。
	 */
	private _requireDefinitionAt(list: readonly unknown[], index: number): IParadisPresetDefinition {
		const current = list[index];
		if (!isValidPresetDefinition(current)) {
			throw new Error(STR_PRESET_GONE);
		}
		return current;
	}

	/**
	 * 複数プリセットへ folder ラベルをまとめて設定する。フォルダへの移動・フォルダから出す・
	 * フォルダ名の変更（既存メンバー全員へ新しい名前を書き戻す）のいずれもこれ1つで表せる。
	 *
	 * 対象が複数の定義元ファイル（ユーザー設定・複数リポジトリの .paracode.json）にまたがるとき、
	 * 先に全ファイル・全対象の位置を解決しきってから書き込みに入る。1つでも対象を見失っていたら
	 * どのファイルにも一切書き込まない——「対象を見失っている」ことが理由で一部だけ書き換わった
	 * 状態になるのを防ぐ。ただし書き込みフェーズ自体（ディスクI/O）が2ファイル目以降で失敗する
	 * （権限が無い等）ケースまでは防げない——その場合は先に書けたファイルまでは適用済みになる。
	 */
	async setPresetsFolder(presets: readonly IParadisResolvedPreset[], folder: string | undefined): Promise<void> {
		const normalized = folder?.trim() || undefined;
		const apply = (definition: IParadisPresetDefinition): IParadisPresetDefinition => ({ ...definition, folder: normalized });

		const userTargets = presets.filter(preset => preset.source === 'user');
		const userRaw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
		const userList: unknown[] = Array.isArray(userRaw) ? [...userRaw] : [];
		const userIndices = userTargets.map(target => this._requirePresetIndex(userList, target));

		const workspacePlans: { readonly uri: URI; readonly targets: readonly IParadisResolvedPreset[]; readonly read: IParadisPresetFileRead }[] = [];
		for (const { uri, targets } of this._groupByWorkspaceFile(presets)) {
			// ファイルが無ければ対象も見つからないので、_requirePresetIndex が例外にする
			const read = await this._readPresetFileWithVersion(uri);
			const list: unknown[] = Array.isArray(read.parsed.presets) ? read.parsed.presets : [];
			for (const target of targets) {
				this._requirePresetIndex(list, target);
			}
			workspacePlans.push({ uri, targets, read });
		}

		// ここまで到達すれば、どのファイルも対象を見失っていない。実際の書き込みへ進む。
		if (userTargets.length > 0) {
			for (const index of userIndices) {
				userList[index] = apply(this._requireDefinitionAt(userList, index));
			}
			await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, userList, {}, ConfigurationTarget.USER, { donotNotifyError: false });
		}
		for (const plan of workspacePlans) {
			const written = await this._updatePresetFile(plan.uri, (parsed, retry) => {
				const list: unknown[] = Array.isArray(parsed.presets) ? [...parsed.presets] : [];
				const indices = plan.targets.map(target => this._presetIndexForUpdate(list, target, retry)).filter(index => index >= 0);
				if (indices.length === 0) {
					return false;
				}
				for (const index of indices) {
					list[index] = apply(this._requireDefinitionAt(list, index));
				}
				parsed.presets = list;
				return true;
			}, { firstRead: plan.read });
			// _watchFolder の RunOnceScheduler（最大300ms）による再読込を待たず、この場でキャッシュを
			// 書き込んだ内容に更新する——待つと、直後に this.presets / this.folders を読む呼び出し元
			// （ゴースト空フォルダの掃除など）が古い内容のまま判定してしまう。
			const workspaceFolder = this._workspaceFolderForPresetFile(plan.uri);
			if (workspaceFolder && written) {
				this._workspacePresets.set(workspaceFolder.uri.toString(), this._parseWorkspacePresets(written.presets, plan.uri));
			}
		}
		if (workspacePlans.length > 0) {
			this._onDidChangePresets.fire();
		}
	}

	/**
	 * 複数プリセットをまとめて削除する。{@link setPresetsFolder} と同じく、先に全ファイル・
	 * 全対象の位置を解決しきってから削除に入る（部分適用を避けるため）。同じ対象が重複して
	 * 渡されても、位置の重複を取り除いてから消すので巻き添えは起きない。
	 */
	async deletePresets(presets: readonly IParadisResolvedPreset[]): Promise<void> {
		const userTargets = presets.filter(preset => preset.source === 'user');
		const userRaw = this.configurationService.getValue<unknown>(PARADIS_PRESETS_SETTING);
		const userList: unknown[] = Array.isArray(userRaw) ? [...userRaw] : [];
		// 位置の重複を取り除いたうえで、大きい位置から順に取り除く。小さい位置から消すと、
		// 後続対象の位置がずれて別のプリセットを巻き込む。
		const userIndices = [...new Set(userTargets.map(target => this._requirePresetIndex(userList, target)))].sort((a, b) => b - a);

		const workspacePlans: { readonly uri: URI; readonly targets: readonly IParadisResolvedPreset[]; readonly read: IParadisPresetFileRead }[] = [];
		for (const { uri, targets } of this._groupByWorkspaceFile(presets)) {
			const read = await this._readPresetFileWithVersion(uri);
			const list: unknown[] = Array.isArray(read.parsed.presets) ? read.parsed.presets : [];
			for (const target of targets) {
				this._requirePresetIndex(list, target);
			}
			workspacePlans.push({ uri, targets, read });
		}

		if (userTargets.length > 0) {
			for (const index of userIndices) {
				userList.splice(index, 1);
			}
			await this.configurationService.updateValue(PARADIS_PRESETS_SETTING, userList, {}, ConfigurationTarget.USER, { donotNotifyError: false });
		}
		for (const plan of workspacePlans) {
			const written = await this._updatePresetFile(plan.uri, (parsed, retry) => {
				const list: unknown[] = Array.isArray(parsed.presets) ? [...parsed.presets] : [];
				const indices = [...new Set(plan.targets.map(target => this._presetIndexForUpdate(list, target, retry)).filter(index => index >= 0))].sort((a, b) => b - a);
				if (indices.length === 0) {
					return false;
				}
				for (const index of indices) {
					list.splice(index, 1);
				}
				parsed.presets = list;
				return true;
			}, { firstRead: plan.read });
			// setPresetsFolder と同じ理由で、watcher の再読込（最大300ms）を待たずキャッシュを
			// 直接更新する。呼び出し側（フォルダ削除の「中身ごと削除」等）がこの直後に
			// this.presets / this.folders を読んで判定するため、待つと古い内容のまま見えてしまう。
			const workspaceFolder = this._workspaceFolderForPresetFile(plan.uri);
			if (workspaceFolder && written) {
				this._workspacePresets.set(workspaceFolder.uri.toString(), this._parseWorkspacePresets(written.presets, plan.uri));
			}
		}
		if (workspacePlans.length > 0) {
			this._onDidChangePresets.fire();
		}
	}

	/**
	 * 空フォルダを台帳へ追加する。既に同名のフォルダ（台帳・実プリセットのいずれか）があれば
	 * 何もしない——重複したフォルダ名が一覧に並ぶと、どちらへプリセットを移すべきか分からなくなる。
	 * 戻り値は実際に作成したかどうか（呼び出し側は false のとき「無言の成功」に見えないよう、
	 * 名前が重複している旨をユーザーへ伝えること）。
	 */
	async createFolder(name: string, target: ParadisPresetSource): Promise<boolean> {
		const normalized = name.trim();
		if (!normalized) {
			return false;
		}
		const presets = this.presets;
		if (paradisAllFolderNames(presets, this._foldersFor(presets)).includes(normalized)) {
			return false;
		}
		if (target === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESET_FOLDERS_SETTING);
			const list: unknown[] = Array.isArray(raw) ? [...raw] : [];
			list.push(normalized);
			await this.configurationService.updateValue(PARADIS_PRESET_FOLDERS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
			// user 側は configurationService.onDidChangeConfiguration 経由で別途 fire() される
			// （下の明示 fire() と合わせると二重発火になるが、_onDidChangePresets の購読側は
			// 再描画するだけの冪等な処理なので実害は軽微）。
		} else {
			const workspaceFolder = this.contextService.getWorkspace().folders[0];
			if (!workspaceFolder) {
				throw new Error('No workspace folder is open.');
			}
			const presetFile = joinPath(workspaceFolder.uri, PARADIS_WORKSPACE_PRESET_FILE);
			const written = await this._updatePresetFile(presetFile, parsed => {
				const list: unknown[] = Array.isArray(parsed.presetFolders) ? [...parsed.presetFolders] : [];
				list.push(normalized);
				parsed.presetFolders = list;
				return true;
			});
			// _watchFolder の RunOnceScheduler（最大300ms）による再読込を待たず、この場でキャッシュを
			// 書き込んだ内容に更新する——待つと「作ったのに一覧に出ない」ように見える。watcher 側の
			// 再読込は従来どおり走ってよい（結果的に同じ内容を読み直すだけで無害）。
			this._workspacePresetFolders.set(workspaceFolder.uri.toString(), this._parseWorkspacePresetFolders(written?.presetFolders, presetFile));
		}
		// ファイル watcher / 設定変更イベント経由の再読込（最大 300ms）を待たず、ダイアログの
		// 操作結果をその場で反映する。
		this._onDidChangePresets.fire();
		return true;
	}

	/**
	 * 台帳から空フォルダを1件削除する。定義元ファイル内の位置を使う点は他の削除操作と同じだが、
	 * 見失っていても（並び替え・手編集等で位置がずれていても）例外にせず黙って何もしない——
	 * 空フォルダの削除はやり直しが効く軽い操作で、{@link movePresets} と同様に安全側へ倒す。
	 */
	async deleteFolder(folder: IParadisResolvedPresetFolder): Promise<void> {
		if (folder.source === 'user') {
			const raw = this.configurationService.getValue<unknown>(PARADIS_PRESET_FOLDERS_SETTING);
			const list: unknown[] = Array.isArray(raw) ? [...raw] : [];
			const current = list[folder.sourceIndex];
			if (typeof current !== 'string' || current.trim() !== folder.name) {
				return;
			}
			list.splice(folder.sourceIndex, 1);
			await this.configurationService.updateValue(PARADIS_PRESET_FOLDERS_SETTING, list, {}, ConfigurationTarget.USER, { donotNotifyError: false });
			// user 側は configurationService.onDidChangeConfiguration 経由で別途 fire() される
			// （下の明示 fire() と合わせると二重発火になるが、_onDidChangePresets の購読側は
			// 再描画するだけの冪等な処理なので実害は軽微）。
		} else {
			if (!folder.sourceUri) {
				return;
			}
			// 読めない（構文エラーを含む）ときは、やり直しの読み込みでも黙って何もしない。
			const written = await this._updatePresetFile(folder.sourceUri, parsed => {
				const list: unknown[] = Array.isArray(parsed.presetFolders) ? [...parsed.presetFolders] : [];
				const current = list[folder.sourceIndex];
				if (typeof current !== 'string' || current.trim() !== folder.name) {
					return false;
				}
				list.splice(folder.sourceIndex, 1);
				parsed.presetFolders = list;
				return true;
			}, { silentReadFailure: true });
			if (!written) {
				return;
			}
			// createFolder と同じ理由で、watcher の再読込（最大300ms）を待たずキャッシュを直接更新する。
			const workspaceFolder = this._workspaceFolderForPresetFile(folder.sourceUri);
			if (workspaceFolder) {
				this._workspacePresetFolders.set(workspaceFolder.uri.toString(), this._parseWorkspacePresetFolders(written.presetFolders, folder.sourceUri));
			}
		}
		this._onDidChangePresets.fire();
	}

	// --- 実行 ------------------------------------------------------------------------------------

	/**
	 * ターミナルが今コマンドを実行中（busy）か。判定は {@link paradisIsTerminalBusy}。シェル統合の
	 * 「実行中のコマンド」は、接続し直した直後（再生された画面にはシェル統合の印が含まれない）や
	 * シェル統合の印を出さない構成では今の状態を表さないので、その間は子プロセスと
	 * エージェントの hook で確かめる。
	 */
	private _isTerminalBusy(instance: ITerminalInstance): boolean {
		const commandDetection = instance.capabilities.get(TerminalCapability.CommandDetection);
		const xterm = instance.xterm;
		return paradisIsTerminalBusy({
			alternateBuffer: xterm?.raw.buffer.active.type === 'alternate',
			// OSC 133 だけを出すシェルでも、実行の印（C）で入力欄からコマンドを取るので信じてよい。
			// 接続し直した直後は、再生された画面に印が無いので Off のまま
			commandStateLive: commandDetection !== undefined && xterm !== undefined && xterm.shellIntegration.status !== ShellIntegrationStatus.Off,
			executingCommand: commandDetection?.executingCommand !== undefined,
			agentPane: this.agentStatusStore.isAgentInstance(instance.instanceId),
			hasChildProcesses: instance.hasChildProcesses,
		});
	}

	async runPreset(preset: IParadisResolvedPreset, options?: IParadisRunPresetOptions): Promise<void> {
		// 実行の前の確認（Q613）。入り口（タブバー・ドロップダウン・キー・コマンドパレット・プリセットの画面）を
		// 問わずここで掛ける。やめたら何もしない。まとめて実行とモバイルは呼び出し側で確認して confirmed を渡す。
		if (!options?.confirmed && paradisPresetConfirmLevel(preset) !== undefined && !await this._confirmRuns([preset], 0, options?.cwd)) {
			return;
		}
		const action = paradisPresetAction(preset);
		if (action === 'agent-prompt') {
			await this._insertAgentPrompt(preset, options);
			return;
		}
		if (action === 'insert') {
			await this._insertCommands(preset, options);
			return;
		}
		const { tasks, layout } = paradisGetPresetTasks(preset);
		if (tasks.length === 0) {
			return;
		}
		// タスクを順に起こす間（ターミナルのプロセスの準備を待つ）にスペースが切り替わっても、作業
		// フォルダの基準とターミナルの所属は起動を始めた時点のものを使う。タスクごとに今のフォルダと
		// スペースを読むと、2 つ目以降のコマンドが切り替え先のリポジトリで動く。所属は、ターミナルを
		// 開くウィンドウのスペース（別のスペースに固定した補助ウィンドウならそのスペース。作成時の
		// 既定のタグ付けと同じ決め方）を始めた時点で控え、基準フォルダもそのスペースのものにする。
		// cwd を明示して渡すので、固定ウィンドウ用に cwd を直す処理（paradisTerminalSpaceCwd）は効かない。
		const launchScope = this.auxiliaryWindowScopeService.resolveGroup(this.editorGroupsService.activeGroup);
		const stateKey = options?.stateKey ?? (launchScope.kind === 'managed' ? launchScope.stateKey : undefined);
		const base = options?.cwd ?? this._launchBaseFolder(preset, launchScope.kind === 'managed' ? launchScope.stateKey : undefined);

		if (layout === 'current' || layout === 'smart') {
			// 全タスクのコマンドを連結してアクティブなターミナルへ送る（旧 current-terminal 相当）。
			const commands = tasks.flatMap(task => task.commands);
			const cwd = this._resolveCwd(preset, preset.cwd, base);
			const active = options?.forceNewTerminal ? undefined : this.terminalService.activeInstance;
			// smart はアクティブなターミナルが busy なら新規作成に倒す。current は従来どおり busy でも再利用する。
			// リポジトリのプリセットは、そのリポジトリとは別の接続先のターミナルへは送らない（smart は新規作成に倒す）。
			const elsewhere = active !== undefined && !this._isTerminalOnPresetHost(preset, active);
			if (elsewhere && layout === 'current') {
				throw new Error(strTerminalOnAnotherMachine(this._hostLabel(getRemoteAuthority(preset.sourceUri!)), this._hostLabel(active.remoteAuthority)));
			}
			const busy = elsewhere || active !== undefined && layout === 'smart' && this._isTerminalBusy(active);
			let instance = busy ? undefined : active;
			// 今のターミナルへ送り、作業フォルダの指定も無いときは cwd を使わない
			if (!instance || preset.cwd) {
				this._assertCwdOnPresetHost(preset, preset.cwd, cwd, base);
			}
			if (!instance) {
				instance = await this._createTerminalInActiveGroup(cwd, preset.name, options?.env, options?.preserveFocus);
				options?.onDidCreateTerminal?.(instance.instanceId);
				if (stateKey) {
					// 生成〜表示の間にユーザーが別スコープへ切り替えても、既定の（生成時点で
					// アクティブなスコープへの）暗黙タグ付けを明示的に上書きし、正しいスコープに紐付ける。
					this.terminalScopeService.assignInstanceScope(instance.instanceId, stateKey);
				}
				options?.onDidStart?.();
				await this._waitForTerminalProcess(instance);
				await instance.sendText(paradisJoinPresetCommands(commands, instance.shellType), true);
			} else {
				await this._waitForTerminalProcess(instance);
				// 既存ターミナルは作業ディレクトリが不明なので cd を前置する
				const changeDirectory = preset.cwd && cwd ? await this._buildChangeDirectoryCommand(instance, cwd) : undefined;
				// 送る直前に確かめる（間に await を挟まない）。エージェントが許可・質問の回答を待っている
				// 相手へ送ると、先頭の文字が選択肢の操作として食われ、Enter で確定されてしまう
				paradisThrowIfAgentAwaitingAnswer(this.agentStatusStore, instance.instanceId, true, STR_RUN_AWAITING);
				await instance.sendText(paradisJoinPresetCommands(changeDirectory === undefined ? commands : [changeDirectory, ...commands], instance.shellType), true);
				options?.onDidStart?.();
			}
			if (!options?.preserveFocus) {
				instance.focus(true);
			}
			return;
		}

		// 途中まで開いてから断らないよう、先に全部のタスクを確かめる
		for (const task of tasks) {
			const spec = task.cwd ?? preset.cwd;
			this._assertCwdOnPresetHost(preset, spec, this._resolveCwd(preset, spec, base), base);
		}

		// tabs / split: タスクごとに名前付きターミナルを作って並べる
		let first: ITerminalInstance | undefined;
		let group = this.editorGroupsService.activeGroup;
		for (let index = 0; index < tasks.length; index++) {
			const task = tasks[index];
			const cwd = this._resolveCwd(preset, task.cwd ?? preset.cwd, base);
			const name = task.name?.trim() || (tasks.length > 1 ? `${preset.name} ${index + 1}` : preset.name);
			if (layout === 'split' && index > 0) {
				// 先頭はアクティブグループ、以降は右→下の交互にグループを分割して並べる
				group = this.editorGroupsService.addGroup(group, index % 2 === 1 ? GroupDirection.RIGHT : GroupDirection.DOWN);
			}
			const instance = await this.terminalService.createTerminal({
				// env は解決の過程で in-place に書き換えられ、そのままインスタンスに保持されるため、
				// タスクごとに複製して他のターミナルへ影響が伝播しないようにする
				config: { ...paradisPresetTitleConfig(name), env: options?.env ? { ...options.env } : undefined },
				cwd,
				location: { viewColumn: editorGroupToColumn(this.editorGroupsService, group), ...(options?.preserveFocus ? PRESERVE_FOCUS_LOCATION : {}) },
			});
			options?.onDidCreateTerminal?.(instance.instanceId);
			this._rememberPresetTitle(instance, name);
			this._warnIfEnvDropped(instance, options?.env);
			if (stateKey) {
				this.terminalScopeService.assignInstanceScope(instance.instanceId, stateKey);
			}
			options?.onDidStart?.();
			first ??= instance;
			await this._waitForTerminalProcess(instance);
			await instance.sendText(paradisJoinPresetCommands(task.commands, instance.shellType), true);
		}
		if (!options?.preserveFocus) {
			first?.focus(true);
		}
	}

	/**
	 * 「挿入だけ」: 全タスクのコマンドを1行に連結し、Enter を送らずに入力欄へ入れる。
	 * 並べ方（layout）と作業ディレクトリの cd は使わない——cd を前置すると「入れるだけ」の文字列が
	 * 複合コマンドに化け、ユーザーが入力欄で見て直す前提が崩れる。アクティブなターミナルが無い
	 * （または forceNewTerminal）ときだけ新しく作り、そのときは cwd を作成時に渡す。
	 */
	private async _insertCommands(preset: IParadisResolvedPreset, options: IParadisRunPresetOptions | undefined): Promise<void> {
		if (!(preset.prompt ?? '').trim()) {
			return;
		}
		let instance = options?.forceNewTerminal ? undefined : this.terminalService.activeInstance;
		if (!instance) {
			const cwd = this._resolveCwd(preset, preset.cwd, options?.cwd);
			this._assertCwdOnPresetHost(preset, preset.cwd, cwd, options?.cwd ?? this._presetBaseFolder(preset));
			instance = await this._createTerminalInActiveGroup(cwd, preset.name, options?.env);
			options?.onDidCreateTerminal?.(instance.instanceId);
			if (options?.stateKey) {
				this.terminalScopeService.assignInstanceScope(instance.instanceId, options.stateKey);
			}
		}
		await this._waitForTerminalProcess(instance);
		// 待っている間に状態が変わりうるので、送る直前に確かめる。エージェントが許可・質問の回答を
		// 待っている相手へ入れると、先頭の文字が選択肢の操作として食われる（許可してしまうことがある）。
		// 入れるのはコマンドなので、エージェント向けの「プロンプト」とは別の文言にする
		paradisThrowIfAgentAwaitingAnswer(this.agentStatusStore, instance.instanceId, true, STR_INSERT_AWAITING);
		// 改行は常に残さない（1行にまとめて入れる。Enter として届く経路を作らない）
		const text = paradisBuildInsertCommandsText(preset.prompt ?? '', instance.shellType);
		options?.onDidStart?.();
		if (text !== undefined) {
			await instance.sendText(text, false, true);
		}
		instance.focus(true);
	}

	/**
	 * エージェント向けプロンプト: 今のターミナルで動いているエージェントの入力欄へ、貼り付けとして
	 * 入れる（Enter は送らない）。新しいターミナルは作らない——入れる相手は「今の会話」であって、
	 * 空のシェルへ入れても意味が無い（新しい会話を始めて渡す Orca の方式は採らなかった）。
	 * 入れられないときは理由を例外で返し、呼び出し側（ボタン・メニュー）が通知に出す。
	 */
	private async _insertAgentPrompt(preset: IParadisResolvedPreset, options: IParadisRunPresetOptions | undefined): Promise<void> {
		const instance = options?.forceNewTerminal ? undefined : this.terminalService.activeInstance;
		// 判定と送信の間に await を挟まない（状態の読み取りから送るまでを1続きにする）
		const availability = paradisAgentPromptAvailability(
			instance !== undefined,
			instance !== undefined && this.agentStatusStore.isAgentInstance(instance.instanceId),
			instance !== undefined ? paradisAgentInputStatus(this.agentStatusStore, instance.instanceId) : undefined,
		);
		switch (availability) {
			case ParadisAgentPromptAvailability.NoTerminal:
				throw new Error(STR_AGENT_PROMPT_NO_TERMINAL);
			case ParadisAgentPromptAvailability.NotAgent:
				throw new Error(STR_AGENT_PROMPT_NOT_AGENT);
			case ParadisAgentPromptAvailability.AwaitingAnswer:
				throw new Error(STR_AGENT_PROMPT_AWAITING);
		}
		if (!instance) {
			return;
		}
		// 改行を残すのは、貼り付けモードで送れて、しかもシェル統合でコマンド（＝エージェント）が
		// 前面で実行中だと確かめられたときだけ。確かめられなければ1行に均す（シェルへ届いても
		// 1行ずつ実行されない）
		const executing = instance.capabilities.get(TerminalCapability.CommandDetection)?.executingCommand;
		// 実行中のコマンドが Claude Code / Codex だと確かめる（エージェントが落ちた後に別の
		// 対話プログラムを起動していると、そちらは貼り付けを扱えないことがある）
		const agentInForeground = executing !== undefined && paradisInteractiveAgentCommand(executing) !== undefined;
		const keepNewlines = instance.xterm?.raw.modes.bracketedPasteMode === true && agentInForeground;
		const text = paradisBuildPresetInsertText(preset.prompt ?? '', keepNewlines);
		options?.onDidStart?.();
		if (text !== undefined) {
			await instance.sendText(text, false, true);
		}
		instance.focus(true);
	}

	/**
	 * プリセット名は `titleTemplate` で渡しているが、これはターミナルの復元情報に含まれない
	 * （`IPtyHostAttachTarget` に無い）。リロードすると名前だけ失われて `${process}`（zsh 等）に
	 * 戻ってしまうので、シェル統合の nonce のハッシュをキーに自前で覚えておいて復元時に貼り直す
	 * （永続プロセスの ID は振り直されるので、キーにすると無関係なターミナルに名前が付く）。
	 */
	private _rememberPresetTitle(instance: ITerminalInstance, name: string | undefined): void {
		if (!name || !instance.shellLaunchConfig.titleTemplate) {
			return;
		}
		const nonce = paradisTerminalIdentityNonce(instance.shellIntegrationNonce);
		if (nonce === undefined || instance.isDisposed) {
			return;
		}
		this.storageService.store(
			PRESET_TITLE_STORAGE_KEY,
			JSON.stringify(paradisRememberPresetTitleEntry(this._readPresetTitles(), paradisPresetTitleKey(nonce), name, MAX_REMEMBERED_PRESET_TITLES)),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
	}

	/** 復元されたターミナルに、覚えておいたプリセット名を貼り直す。 */
	private _restorePresetTitle(instance: ITerminalInstance): void {
		// 復元された端末だけを対象にする。
		const nonce = paradisTerminalIdentityNonce(instance.shellLaunchConfig.attachPersistentProcess?.shellIntegrationNonce);
		if (nonce === undefined || instance.shellLaunchConfig.titleTemplate || instance.shellLaunchConfig.name) {
			return;
		}
		const key = paradisPresetTitleKey(nonce);
		const name = this._readPresetTitles().find(entry => entry.key === key)?.name;
		if (!name) {
			return;
		}
		instance.shellLaunchConfig.titleTemplate = name;
		// ユーザーが手で付けた名前（固定タイトル）が既にある端末は、ラベルがそちらで決まるので再計算は要らない。
		// upstream 1.139 から `rename(undefined)` は「固定タイトルを消して OSC 購読を張り直す」操作になった
		// （`_updateTitleProperties` の Api 分岐）。ここで呼ぶと、この端末の復元より後にこのサービスが
		// 生成された場合に、ユーザーの付けた名前がリロードのたびに消える。
		if (instance.staticTitle) {
			return;
		}
		// ラベルはもう計算済みなので、計算し直させる。固定タイトルが無い端末では `rename(undefined)` は
		// reset 付きの再計算（と、既に張られている OSC 購読の張り直し）だけを起こす。
		void instance.rename(undefined);
	}

	private _readPresetTitles(): IParadisPresetTitleEntry[] {
		return paradisParsePresetTitles(this.storageService.get(PRESET_TITLE_STORAGE_KEY, StorageScope.WORKSPACE));
	}

	async confirmPresetRuns(presets: readonly IParadisResolvedPreset[], note?: string): Promise<boolean> {
		const needed = presets.filter(preset => paradisPresetConfirmLevel(preset) !== undefined);
		return needed.length === 0 || this._confirmRuns(needed, presets.length - needed.length, undefined, note);
	}

	private _confirmRuns(presets: readonly IParadisResolvedPreset[], others: number, baseOverride: URI | undefined, note?: string): Promise<boolean> {
		const entries = presets.map(preset => this._describeForConfirm(preset, baseOverride));
		return paradisShowPresetRunConfirm(this.layoutService.activeContainer, entries, others, note);
	}

	/** 確認の画面に出す内容。作業フォルダは runPreset と同じ決め方（起動を始める時点のスペースの基準）で解く。 */
	private _describeForConfirm(preset: IParadisResolvedPreset, baseOverride: URI | undefined): IParadisPresetRunConfirmEntry {
		const launchScope = this.auxiliaryWindowScopeService.resolveGroup(this.editorGroupsService.activeGroup);
		const base = baseOverride ?? this._launchBaseFolder(preset, launchScope.kind === 'managed' ? launchScope.stateKey : undefined);
		const { tasks, layout } = paradisGetPresetTasks(preset);
		const show = (uri: URI | undefined) => uri === undefined ? undefined : uri.scheme === 'file' ? uri.fsPath : uri.path;
		let terminals: IParadisPresetRunConfirmTerminal[];
		if (layout === 'current' || layout === 'smart') {
			// 今のターミナルへ送る並べ方は、作業フォルダの指定が無ければ cd しない（今のターミナルのまま）
			terminals = [{ name: preset.name, cwd: preset.cwd ? show(this._resolveCwd(preset, preset.cwd, base)) : undefined, commands: tasks.flatMap(task => task.commands) }];
		} else {
			terminals = tasks.map((task, index) => ({
				name: task.name?.trim() || (tasks.length > 1 ? `${preset.name} ${index + 1}` : preset.name),
				cwd: show(this._resolveCwd(preset, task.cwd ?? preset.cwd, base)),
				commands: task.commands,
			}));
		}
		const authority = this.environmentService.remoteAuthority;
		return {
			name: preset.name,
			level: paradisPresetConfirmLevel(preset) ?? 'details',
			host: authority ? (this.labelService.getHostLabel(Schemas.vscodeRemote, authority) || authority) : localize('paradis.presetConfirm.localHost', "このマシン"),
			repository: show(base),
			terminals,
		};
	}

	/**
	 * 接続先（SSH・WSL・コンテナ）のリポジトリにあるプリセットを、手元や別の接続先のフォルダで実行しない。違えば
	 * 理由を添えて投げる（呼び出し側が通知する）。指定した作業フォルダを `base` の接続先で開けないときも、別のフォルダで
	 * 走らせずに投げる。
	 */
	private _assertCwdOnPresetHost(preset: IParadisResolvedPreset, cwdSpec: string | undefined, cwd: URI | undefined, base: URI | undefined): void {
		if (!cwd && base && cwdSpec?.trim()) {
			throw new Error(strCwdNotOnRemote(this._hostLabel(getRemoteAuthority(base)), cwdSpec.trim()));
		}
		const source = preset.source === 'workspace' ? preset.sourceUri : undefined;
		if (!source || !cwd || !paradisIsRemoteResource(source)
			|| (cwd.scheme === source.scheme && isEqualAuthority(cwd.authority, source.authority))) {
			return;
		}
		throw new Error(strCwdOnAnotherMachine(this._hostLabel(getRemoteAuthority(source)), cwd.scheme === Schemas.file ? cwd.fsPath : cwd.path, this._hostLabel(getRemoteAuthority(cwd))));
	}

	/** リポジトリのプリセットを送ってよいターミナルか。利用者のプリセットは接続先を持たないので、いつでもよい。 */
	private _isTerminalOnPresetHost(preset: IParadisResolvedPreset, instance: ITerminalInstance): boolean {
		return preset.source !== 'workspace' || !preset.sourceUri
			|| isEqualAuthority(getRemoteAuthority(preset.sourceUri) ?? '', instance.remoteAuthority ?? '');
	}

	private _hostLabel(authority: string | undefined): string {
		// allow-any-unicode-next-line
		return authority === undefined ? localize('paradis.presets.run.thisMachine', "このマシン") : this.labelService.getHostLabel(Schemas.vscodeRemote, authority) || authority;
	}

	private _resolveCwd(preset: IParadisResolvedPreset, cwdSpec: string | undefined, baseOverride?: URI): URI | undefined {
		const cwd = cwdSpec?.trim();
		if (cwd && isAbsolute(cwd)) {
			// 絶対指定でも、基準となるフォルダと同じ名前空間で解決する (リモートや UNC の
			// ワークスペースでローカルの file: を強制すると開けない cwd になる)
			const base = baseOverride ?? this.contextService.getWorkspace().folders[0]?.uri;
			return paradisResolveExternalPathOrFile(base, cwd);
		}
		// 明示された基準 (worktree 作成直後など、フォルダ反映を待てない場面) を最優先する
		if (baseOverride) {
			return cwd ? joinPath(baseOverride, this._normalizeRelativeCwd(cwd)) : baseOverride;
		}
		const folder = this._presetBaseFolder(preset);
		if (!cwd) {
			return folder;
		}
		if (!folder) {
			return undefined;
		}
		return joinPath(folder, this._normalizeRelativeCwd(cwd));
	}

	/**
	 * 実行を始めるときの基準フォルダ。ターミナルを開くウィンドウが今のスペースとは別のスペースに
	 * 固定されていれば、そのスペースのフォルダ（引けなければ今のフォルダ）。
	 */
	private _launchBaseFolder(preset: IParadisResolvedPreset, windowStateKey: string | undefined): URI | undefined {
		if (windowStateKey !== undefined && windowStateKey !== this.workspaceSwitchService.activeStateKey) {
			const spaces = paradisListSpaces(this.workspaceSwitchService.repositories, this.worktreeService).map(entry => ({ stateKey: entry.space, uri: entry.uri }));
			const folder = paradisSpaceFolderForBackend(windowStateKey, spaces, this.environmentService.remoteAuthority);
			if (folder !== undefined) {
				return folder;
			}
		}
		return this._presetBaseFolder(preset);
	}

	/** 相対 cwd の基準になる今のフォルダ。ワークスペースのプリセットは、その設定ファイルがあるフォルダ。 */
	private _presetBaseFolder(preset: IParadisResolvedPreset): URI | undefined {
		const folders = this.contextService.getWorkspace().folders;
		const folder = preset.source === 'workspace' && preset.sourceUri
			? folders.find(candidate => candidate.uri.toString() === joinPath(preset.sourceUri!, '..').toString()) ?? folders[0]
			: folders[0];
		return folder?.uri;
	}

	private _normalizeRelativeCwd(cwd: string): string {
		return cwd.replace(/\\/g, '/').replace(/^\.\//, '');
	}

	/**
	 * cd に載せるパス。`URI.fsPath` は「手元の OS」の区切りで組み立てるので、SSH で繋いでいる
	 * ときのように pty が別 OS 上にあると、そのままでは通らない（Windows から Linux へ繋ぐと
	 * `\home\u\repo` になる）。upstream の `preparePathForShell` は URI を渡したときだけ同じ
	 * 補正をするが、こちらは文字列を渡す都合上ここで先に直しておく。
	 */
	private _pathForShell(instance: ITerminalInstance, uri: URI): string {
		const path = uri.fsPath;
		if (isWindows && instance.os !== OperatingSystem.Windows) {
			return path.replace(/\\/g, '/');
		}
		if (!isWindows && instance.os === OperatingSystem.Windows) {
			return path.replace(/\//g, '\\');
		}
		return path;
	}

	private async _buildChangeDirectoryCommand(instance: ITerminalInstance, cwd: URI): Promise<string> {
		const path = this._pathForShell(instance, cwd);
		if (instance.shellType === GeneralShellType.PowerShell) {
			return `Set-Location -LiteralPath '${path.replace(/'/g, '$&$&')}'`;
		}
		if (instance.shellType === WindowsShellType.CommandPrompt) {
			return `cd /d "${path.replace(/"/g, '""')}"`;
		}
		return `cd ${await instance.preparePathForShell(path)}`;
	}

	private async _createTerminalInActiveGroup(cwd: URI | undefined, name?: string, env?: ITerminalEnvironment, preserveFocus?: boolean): Promise<ITerminalInstance> {
		const instance = await this.terminalService.createTerminal({
			// config を渡すと terminalService 側の既定プロファイル先行解決が走らないため、
			// 渡すものが無いときは undefined のままにする（従来の経路を維持する）
			config: (name || env) ? { ...paradisPresetTitleConfig(name), env: env ? { ...env } : undefined } : undefined,
			cwd,
			location: { viewColumn: editorGroupToColumn(this.editorGroupsService, this.editorGroupsService.activeGroup), ...(preserveFocus ? PRESERVE_FOCUS_LOCATION : {}) },
		});
		this._rememberPresetTitle(instance, name);
		this._warnIfEnvDropped(instance, env);
		return instance;
	}

	/**
	 * 拡張が提供するプロファイルが既定になっている場合、ターミナル生成側が icon/cwd 等しか
	 * 引き継がず、指定した環境変数が無言で捨てられる。原因不明の失敗（プリセット内で
	 * 環境変数が空に展開される等）を追えるようにログだけ残す。
	 */
	private _warnIfEnvDropped(instance: ITerminalInstance, env: ITerminalEnvironment | undefined): void {
		if (env && !instance.shellLaunchConfig.env) {
			this.logService.warn('[ParadisPresets] Environment variables were dropped by the default terminal profile');
		}
	}

	private async _waitForTerminalProcess(instance: ITerminalInstance): Promise<void> {
		const startedAt = Date.now();
		let result: ParadisProcessReadyResult;
		try {
			// 起動に失敗した・閉じられた端末では processReady が解決しないので、期限つきで待つ。
			result = await paradisWaitForProcessReady(instance, paradisProcessReadyTimeoutFor(this.environmentService.remoteAuthority));
		} catch (error) {
			reportParadisDiagnosticError('owned', 'terminal-preset', 'process-ready', error, {
				duration_ms: Date.now() - startedAt,
				phase: 'startup',
				shell_kind: String(instance.shellType ?? 'unknown'),
			});
			throw error;
		}
		if (result === 'timeout') {
			reportParadisDiagnosticError('owned', 'terminal-preset', 'process-ready-timeout', new Error('Terminal process did not start in time'), {
				duration_ms: Date.now() - startedAt,
				phase: 'startup',
				shell_kind: String(instance.shellType ?? 'unknown'),
			});
		}
		if (result !== 'ready') {
			// 待てなければ残りのタスクを始めずに失敗として返す（呼び出し元が知らせる）。
			throw new Error(result === 'disposed'
				? localize('paradis.presets.terminalClosedBeforeStart', "ターミナルが起動する前に閉じられました。")
				: localize('paradis.presets.terminalDidNotStart', "ターミナルが時間内に起動しなかったため、残りのコマンドを送りませんでした。ターミナルは開いたままです。"));
		}
		const duration = Date.now() - startedAt;
		if (duration >= 5_000) {
			reportParadisDiagnosticError('owned', 'terminal-preset', 'slow-process-ready', new Error('Terminal process startup was slow'), {
				duration_ms: duration,
				phase: 'startup',
				shell_kind: String(instance.shellType ?? 'unknown'),
			});
		}
	}
}
