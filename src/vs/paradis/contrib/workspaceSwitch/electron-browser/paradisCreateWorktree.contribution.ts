/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「新しいスペース（worktree）を作成」コマンドの登録（Workspaces ビューのタイトルボタン +
// コマンドパレット）と、関連設定の登録。ダイアログ本体は paradisCreateWorktreeDialog.ts。
// git 実行（shared process チャネル）と Electron 依存があるため electron-browser 層に置く。

import { raceTimeout } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { isEqual } from '../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, PARADIS_GET_DIFF_STATS_COMMAND_ID, PARADIS_REMOVE_WORKTREE_COMMAND_ID, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';
import { IParadisDiffStat, IParadisPrStatus, IParadisRemoveWorktreeRequest, IParadisRemoveWorktreeResult, IParadisWorktreeGitCommandResult, IParadisWorktreeLockInfo, IParadisWorktreeLockQuery, paradisFormatWorktreeLockReason, PARADIS_DEFAULT_AGENT_COMMANDS } from '../common/paradisWorktreeCreate.js';
import { IParadisIssueStatus, IParadisIssueStatusesResult } from '../../../common/paradisIssueDetection.js';
import { paradisWithSettledProgress } from '../../../common/paradisSettledProgress.js';
import { paradisGithubStatusMaxAge } from '../common/paradisGithubLookupCache.js';
import { ParadisScopeRetirementPreparation } from '../common/paradisEditorScope.js';
import { paradisRemoveWorktreePrepareMessage, paradisWorktreeRemovalGuard } from '../common/paradisWorktreeRemoval.js';
import { openParadisCreateWorktreeDialog } from './paradisCreateWorktreeDialog.js';
import { paradisIsLifecycleScriptApproved, paradisPrefersTeardown, paradisReadWorkspaceLifecycleConfig, paradisRememberTeardownChoice, paradisRunWorkspaceLifecycleScript } from './paradisWorkspaceLifecycleService.js';
import { IParadisWorktreeGitHost, paradisCollectPerWorktree, paradisWorktreeGitHostResolver, paradisWorktreeGitWriteHostResolver } from './paradisWorktreeGitChannelClient.js';
import { openParadisWorkspaceLifecycleDialog } from './paradisWorkspaceLifecycleDialog.js';
import './paradisWorktreeGeneratedCleanup.js';
import { paradisNotifyKeptBranch, paradisPrefersBranchDeletion, paradisRecordKeptBranch, paradisRememberBranchDeletionChoice } from './paradisWorktreeBranchCleanup.js';
import { IParadisWorktreeCreateQueueService, ParadisWorktreeCreateQueueService } from './paradisWorktreeCreateQueue.js';
import { paradisAgentSpaceIgnoredSecrets } from '../../agentIde/common/paradisAgentSpaceFingerprint.js';
import { IParadisHeadlessWorktreeRequest } from './paradisWorktreeHeadlessCreate.js';
import { IParadisDialogService, paradisNotifyConfirmation } from '../../confirmDialog/browser/paradisDialogService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { getActiveWindow } from '../../../../base/browser/dom.js';

// バックグラウンド作成キュー（ダイアログの「作成」が投入し、進行状況を通知/ステータスバー/ビューへ流す）
registerSingleton(IParadisWorktreeCreateQueueService, ParadisWorktreeCreateQueueService, InstantiationType.Delayed);

export const PARADIS_CREATE_WORKTREE_COMMAND_ID = 'paradis.workspaceSwitch.createWorktree';
// 値は副作用の無い common に置き、ここから呼んでいた既存の import のために再公開する
export { PARADIS_REMOVE_WORKTREE_COMMAND_ID };
export const PARADIS_CONFIGURE_LIFECYCLE_SCRIPTS_COMMAND_ID = 'paradis.workspaceSwitch.configureLifecycleScripts';
export const PARADIS_GET_PR_STATUSES_COMMAND_ID = 'paradis.workspaceSwitch.getPrStatuses';
export const PARADIS_GET_ISSUE_STATUSES_COMMAND_ID = 'paradis.workspaceSwitch.getIssueStatuses';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'paradis',
	order: 999,
	title: localize('paradisConfigurationTitle', "Para Code"),
	type: 'object',
	properties: {
		'paradis.workspaceSwitch.worktreeRoot': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			description: localize('paradis.workspaceSwitch.worktreeRoot', "「新しいスペース（worktree）を作成」で worktree を作るベースディレクトリ（絶対パス）。配下に <リポジトリ名>/<ブランチ由来ディレクトリ名>/ が作られます。空の場合はリポジトリの隣の <リポジトリ名>-worktrees/ に作成します。")
		},
		'paradis.workspaceSwitch.trustClaudeFolder': {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			// allow-any-unicode-next-line
			description: localize('paradis.workspaceSwitch.trustClaudeFolder', "Para Code が作ったスペース（worktree）を、Claude Code の設定ファイル（~/.claude.json）と Codex の設定ファイル（config.toml）に信頼済みとして書きます。タスクボードなどで起動したエージェントが、フォルダを信頼するかの確認で止まらなくなります。スペースを削除すると取り消します。fork から来たプルリクエストを開いたスペースには書きません（ほかの人のコードのため）。")
		},
		'paradis.workspaceSwitch.defaultAgent': {
			type: 'string',
			default: '',
			scope: ConfigurationScope.APPLICATION,
			// allow-any-unicode-next-line
			description: localize('paradis.workspaceSwitch.defaultAgent', "「新しいスペース」を開いたときに選んでおくエージェントの識別子（'none' は「実行しない」）。空の場合は前回選んだものを覚えて使います。")
		},
		'paradis.workspaceSwitch.agents': {
			type: 'array',
			scope: ConfigurationScope.APPLICATION,
			description: localize('paradis.workspaceSwitch.agents', "「新しいスペース（worktree）を作成」で選択できるエージェント CLI の一覧。command 内の {prompt} がシェルエスケープ済みのプロンプトに置換されます（無い場合は末尾に追加）。"),
			items: {
				type: 'object',
				required: ['id', 'command'],
				properties: {
					id: { type: 'string', not: { const: 'none' }, description: localize('paradis.workspaceSwitch.agents.id', "エージェントの識別子。'none' は「実行しない」の予約識別子のため使用不可。") },
					label: { type: 'string', description: localize('paradis.workspaceSwitch.agents.label', "選択肢として表示する名前。") },
					command: { type: 'string', description: localize('paradis.workspaceSwitch.agents.command', "ターミナルで実行するコマンド。{prompt} に加えて {model} / {effort} / {permission} プレースホルダも使えます（省略時は選択されたフラグをプロンプト直前へ挿入）。例: claude {prompt}") },
					models: {
						type: 'array',
						description: localize('paradis.workspaceSwitch.agents.models', "モデルの選択肢。未定義ならモデル欄を表示しません。"),
						items: {
							type: 'object',
							required: ['id', 'flag'],
							properties: {
								id: { type: 'string' },
								label: { type: 'string' },
								flag: { type: 'string', description: localize('paradis.workspaceSwitch.agents.models.flag', "選択時にコマンドへ付与するフラグ。例: --model opus") },
								efforts: { type: 'array', items: { type: 'string' }, description: localize('paradis.workspaceSwitch.agents.models.efforts', "このモデルで選べるエフォート id。空配列でエフォート非対応、未定義で全エフォートを許可。") },
								defaultEffort: { type: 'string', description: localize('paradis.workspaceSwitch.agents.models.defaultEffort', "「既定」選択時の表示に添える実際の既定エフォート。") }
							}
						}
					},
					efforts: {
						type: 'array',
						description: localize('paradis.workspaceSwitch.agents.efforts', "エフォートの語彙（id とフラグ）。未定義ならエフォート欄を表示しません。"),
						items: {
							type: 'object',
							required: ['id', 'flag'],
							properties: {
								id: { type: 'string' },
								flag: { type: 'string', description: localize('paradis.workspaceSwitch.agents.efforts.flag', "選択時にコマンドへ付与するフラグ。例: Claude Code は --effort high、Codex は -c model_reasoning_effort=high") }
							}
						}
					},
					permissions: {
						type: 'array',
						description: localize('paradis.workspaceSwitch.agents.permissions', "権限モードの選択肢。先頭要素が既定（通常はフラグなし）。未定義なら権限欄を表示しません。"),
						items: {
							type: 'object',
							required: ['id', 'label', 'flag'],
							properties: {
								id: { type: 'string' },
								label: { type: 'string' },
								flag: { type: 'string', description: localize('paradis.workspaceSwitch.agents.permissions.flag', "選択時にコマンドへ付与するフラグ。例: --dangerously-skip-permissions") },
								danger: { type: 'boolean', description: localize('paradis.workspaceSwitch.agents.permissions.danger', "true なら危険な選択肢として赤系ハイライト＋警告表示にします。") },
								hint: { type: 'string', description: localize('paradis.workspaceSwitch.agents.permissions.hint', "選択時に表示する補足説明。") }
							}
						}
					},
					images: {
						type: 'string',
						enum: ['mention', 'flag', 'unsupported'],
						enumDescriptions: [
							// allow-any-unicode-next-line
							localize('paradis.workspaceSwitch.agents.images.mention', "指示の後ろに @パス を足す（Claude Code の形）"),
							// allow-any-unicode-next-line
							localize('paradis.workspaceSwitch.agents.images.flag', "指示の前に --image=パス,パス を足す（Codex の形）"),
							// allow-any-unicode-next-line
							localize('paradis.workspaceSwitch.agents.images.unsupported', "画像を渡さない（「新しいスペース」で画像を添えられない）"),
						],
						// allow-any-unicode-next-line
						description: localize('paradis.workspaceSwitch.agents.images', "「新しいスペース」の指示に添えた画像の渡し方。省くと、識別子が claude・antigravity なら mention、codex なら flag、それ以外は unsupported。")
					},
					promptFlag: {
						type: 'string',
						// allow-any-unicode-next-line
						description: localize('paradis.workspaceSwitch.agents.promptFlag', "指示があるときだけ指示の直前に付けるフラグ。指示を値として取るフラグ（例: Antigravity CLI の -i）に使います。選んだモデル・エフォート・権限のフラグはこれより前に入ります。")
					}
				}
			},
			default: PARADIS_DEFAULT_AGENT_COMMANDS.map(agent => ({ ...agent }))
		}
	}
});

class ParadisCreateWorktreeAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_CREATE_WORKTREE_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.createWorktree', "新しいワークツリースペース..."),
			category: localize2('paradis.category', "Para Code"),
			f1: true,
			icon: Codicon.sparkle
		});
	}

	async run(accessor: ServicesAccessor, repositoryId?: string, prefill?: IParadisHeadlessWorktreeRequest): Promise<void> {
		const contextService = accessor.get(IWorkspaceContextService);
		const notificationService = accessor.get(INotificationService);
		const commandService = accessor.get(ICommandService);
		const switchService = accessor.get(IParadisWorkspaceSwitchService);

		// 切り替え機能と同じくマルチルートワークスペースが前提
		if (contextService.getWorkbenchState() !== WorkbenchState.WORKSPACE) {
			notificationService.prompt(
				Severity.Warning,
				localize('paradis.createWorktree.requiresWorkspace', "ワークツリーの作成にはマルチルートワークスペースが必要です。先に Para Code ワークスペースを初期化してください。"),
				[{
					label: localize('paradis.createWorktree.initializeAction', "ワークスペースを初期化"),
					run: () => commandService.executeCommand('paradis.workspaceSwitch.initialize')
				}]
			);
			return;
		}
		if (switchService.repositories.length === 0) {
			notificationService.prompt(
				Severity.Info,
				localize('paradis.createWorktree.noRepositories', "まだリポジトリが登録されていません。"),
				[{
					label: localize('paradis.createWorktree.addRepositoryAction', "リポジトリを追加"),
					run: () => commandService.executeCommand('paradis.workspaceSwitch.addRepository')
				}]
			);
			return;
		}

		// prefill はバックグラウンド作成の失敗通知「ダイアログを再表示」から渡される入力値の復元用
		openParadisCreateWorktreeDialog(accessor, typeof repositoryId === 'string' ? repositoryId : undefined, prefill);
	}
}

registerAction2(ParadisCreateWorktreeAction);

/**
 * teardown スクリプト起因の失敗を、削除フロー内の他の想定外エラーと区別するためのマーカー。
 * これで包まれていないエラーに「セットアップ解除スクリプトが失敗した」と誤って案内しないために使う。
 */
/**
 * スクリプトの失敗をダイアログに載せられる長さにする。
 * 失敗の理由には子プロセスの stderr がそのまま入っており、上限は 16MB ある。
 * 全部を載せるとダイアログがボタンごと画面外へ流れ、選べなくなる。
 */
const TEARDOWN_FAILURE_DETAIL_MAX_LENGTH = 2000;

function paradisSummarizeScriptFailure(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.length > TEARDOWN_FAILURE_DETAIL_MAX_LENGTH
		// allow-any-unicode-next-line
		? `${message.slice(0, TEARDOWN_FAILURE_DETAIL_MAX_LENGTH)}…（以降は省略。全文は出力ログを参照）`
		: message;
}

class ParadisTeardownFailedError extends Error {
	constructor(readonly reason: unknown) {
		super(reason instanceof Error ? reason.message : String(reason));
	}
}

/**
 * 親リポジトリへの切り替え失敗を、削除フロー内の他の想定外エラーと区別するためのマーカー。
 * switchToParent の唯一の目的は「削除後に存在しないフォルダを開いたままにしない」ことなので、
 * 失敗したまま削除を続行すると、開いているフォルダがディスクから消えてウィンドウが
 * ゴースト状態になる。teardown 失敗と同様に削除を中止するために使う。
 */
class ParadisSwitchToParentFailedError extends Error {
	constructor(readonly reason: unknown) {
		super(reason instanceof Error ? reason.message : String(reason));
	}
}

/** worktree 削除前後の一連のアクション（順序・失敗時の打ち切りをテストしやすいよう分離）。 */
export interface IParadisRemoveWorktreeActions {
	/** リポジトリ定義の teardownScript を実行する。 */
	runTeardown(): Promise<void>;
	/**
	 * teardown が失敗（タイムアウト含む）したときに、それでも削除を続けるかを尋ねる。
	 * true を返したときだけ後続（切り替え・削除）へ進む。省略時は従来どおり打ち切る。
	 */
	confirmTeardownFailure?(error: unknown): Promise<boolean>;
	/** 削除対象が現在アクティブなら親リポジトリへ切り替える。失敗したら削除を実行しない。 */
	switchToParent(): Promise<void>;
	/** git worktree remove（force 再試行込み）を実行する。 */
	remove(): Promise<void>;
}

/**
 * teardown → 親への切り替え → 削除、の順で実行する。
 *
 * teardown の失敗で削除まで止めるのは、後片付けを飛ばしたことに気づかないまま作業ツリーが
 * 消えるのを防ぐため。ただしそれを唯一の答えにすると、失敗し続けるスクリプト（時間のかかる
 * `docker compose down --rmi all --volumes` がタイムアウトする等）が書かれている限り
 * **その worktree を二度と消せなくなる**。続行するかどうかはユーザーに決めさせる。
 */
export async function paradisRemoveWorktreeSequence(actions: IParadisRemoveWorktreeActions): Promise<void> {
	try {
		await actions.runTeardown();
	} catch (error) {
		if (!actions.confirmTeardownFailure || !await actions.confirmTeardownFailure(error)) {
			throw error;
		}
	}
	await actions.switchToParent();
	await actions.remove();
}

/**
 * ワークツリー（スペース）をディスクごと削除するコマンド。Workspaces ビューの worktree 行の
 * コンテキストメニューから、対象の IParadisWorktree を引数に呼ばれる（browser 層のビューは
 * ID 経由でこのコマンドを実行する。git 実行と shared process チャネル依存があるため
 * electron-browser 層に置く）。
 */
class ParadisRemoveWorktreeAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_REMOVE_WORKTREE_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.removeWorktree', "ワークツリーを削除"),
			category: localize2('paradis.category', "Para Code"),
			f1: false
		});
	}

	/**
	 * @param options.requestedByAgent エージェント（MCP の remove_space）からの依頼なら、依頼元の
	 * ターミナルの名前。確認ダイアログに「エージェントからの依頼」と出し、自分で押したものと区別させる。
	 */
	async run(accessor: ServicesAccessor, worktree?: IParadisWorktree, options?: { readonly requestedByAgent?: string }): Promise<void> {
		if (!worktree) {
			return;
		}
		const end = paradisWorktreeRemovalGuard.tryBegin(paradisWorktreeStateKey(URI.isUri(worktree.uri) ? worktree.uri : URI.revive(worktree.uri)));
		if (!end) {
			accessor.get(INotificationService).info(
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.removeWorktreeAlreadyRunning', "ワークツリー「{0}」は削除中です。終わるまでお待ちください。", worktree.name)
			);
			return;
		}
		try {
			// アクセサは同期実行中しか有効でないので、await を挟まずに渡す
			await this.removeWorktree(accessor, worktree, options);
		} finally {
			end();
		}
	}

	private async removeWorktree(accessor: ServicesAccessor, worktree: IParadisWorktree, options: { readonly requestedByAgent?: string } | undefined): Promise<void> {
		const dialogService = accessor.get(IDialogService);
		const paradisDialogService = accessor.get(IParadisDialogService);
		const hostService = accessor.get(IHostService);
		const switchService = accessor.get(IParadisWorkspaceSwitchService);
		const worktreeService = accessor.get(IParadisWorktreeService);
		// worktree の削除 (git worktree remove --force 等) は書き込みなので、別ホスト/未接続の
		// vscode-remote へフォールバックしない write resolver を使う（手元へ流すと、絶対パスが
		// 一致する無関係な手元のディレクトリを削除してしまう）。
		const resolveGitHost = paradisWorktreeGitWriteHostResolver(accessor);
		const logService = accessor.get(ILogService);
		const notificationService = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);
		// アクセサは同期実行中しか有効でないため、await をまたぐ teardown 実行用に
		// instantiationService だけ取り出しておき、実行時は invokeFunction で新しいアクセサを作る
		const instantiationService = accessor.get(IInstantiationService);
		const fileService = accessor.get(IFileService);
		const storageService = accessor.get(IStorageService);
		const commandService = accessor.get(ICommandService);

		// executeCommand 経由で渡ってくる URI が復元済みでない可能性に備えて revive する
		const uri = URI.isUri(worktree.uri) ? worktree.uri : URI.revive(worktree.uri);

		const repository = switchService.repositories.find(candidate => candidate.id === worktree.repositoryId);
		if (!repository) {
			return;
		}
		// 残骸のフォルダーを直接消してよいのは、この画面が一覧に持っているワークツリーだけ（コマンドへ任意の
		// URI を渡されても、一覧に無いフォルダーを消す経路に入らないように）。フラグも渡された引数ではなく一覧の値を見る。
		const listedWorktree = worktreeService.getWorktrees(repository.id).find(candidate => isEqual(candidate.uri, uri));
		// git の登録が消えてフォルダーだけ残った行（途中で止まった削除の残骸）。git には頼めないので、
		// 強制削除の同意を最初の確認で取り、残骸の削除の経路で消す。後片付けのスクリプトは走らせない。
		const leftoverFolder = listedWorktree?.missing === true && listedWorktree.leftoverFolder === true;

		// teardown スクリプトがあれば、削除の確認の 1 枚で「実行するか」も選ばせる。以前は削除の確認の後に
		// 別の承認ダイアログを出しており、そこの［キャンセル］が「削除をやめる」ではなく「teardown を飛ばして
		// 削除する」意味になっていたうえ、一度承認すると実行せずに消す手段が無かった。
		// 設定を読めないとき（.paracode.json が壊れている等）はチェックを出さず、従来どおり削除の途中で
		// teardown を試みて失敗の確認に回す（読めないことを黙って「teardown 無し」と扱わない）。
		let teardown: { readonly script: string; readonly timeoutMinutes: number | undefined } | undefined;
		if (!leftoverFolder) {
			try {
				const config = await paradisReadWorkspaceLifecycleConfig(fileService, repository.uri);
				teardown = config.teardownScript ? { script: config.teardownScript, timeoutMinutes: config.teardownTimeoutMinutes } : undefined;
			} catch (error) {
				logService.warn('[ParadisRemoveWorktree] could not read the teardown script before confirming', error);
			}
		}
		const teardownDetail = teardown === undefined
			? ''
			: teardown.timeoutMinutes !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.workspaceSwitch.removeWorktreeTeardownDetailWithTimeout', "\n\n削除の前に実行できる teardown スクリプト（最長 {1} 分で打ち切り）:\n{0}", teardown.script, teardown.timeoutMinutes)
				// allow-any-unicode-next-line
				: localize('paradis.workspaceSwitch.removeWorktreeTeardownDetail', "\n\n削除の前に実行できる teardown スクリプト:\n{0}", teardown.script);
		// ブランチも消すか（G-07）。消すのは node 側で作業ツリーの今の HEAD から決め、`git branch -d` なのでマージ済みだけ。
		// 確認のチェックボックスは 1 つしか持てないので、teardown のあるリポジトリでは teardown のチェックを優先し、
		// ブランチは前回の選択（既定は消す）に従うことを本文に 1 行書く。
		const branchName = leftoverFolder ? undefined : worktree.branch;
		const prefersBranchDeletion = paradisPrefersBranchDeletion(storageService, repository.uri);
		const branchDetail = teardown !== undefined && branchName !== undefined && prefersBranchDeletion
			// allow-any-unicode-next-line
			? localize('paradis.workspaceSwitch.removeWorktreeBranchDetail', "\n\nマージ済みなら、ブランチ「{0}」も削除します。", branchName)
			: '';
		// git が無視しているファイル（.env・node_modules など）も一緒に消える。.env で始まるもの（秘密を入れがち）の数を
		// 添える（中身は読まない）。数えるのに時間がかかるときは、確認を待たせず文だけにする
		let ignoredDetail = '';
		if (!leftoverFolder) {
			const secrets = await raceTimeout(paradisCountIgnoredSecrets(resolveGitHost, repository.uri, uri), PARADIS_REMOVE_IGNORED_COUNT_TIMEOUT_MS);
			ignoredDetail = typeof secrets === 'number' && secrets > 0
				// allow-any-unicode-next-line
				? localize('paradis.workspaceSwitch.removeWorktreeIgnoredSecretsDetail', "\n\ngit が無視しているファイル（.env・node_modules など）も消えます。.env で始まるものが少なくとも {0} 件あります。", secrets)
				// allow-any-unicode-next-line
				: localize('paradis.workspaceSwitch.removeWorktreeIgnoredDetail', "\n\ngit が無視しているファイル（.env・node_modules など）も消えます。");
		}
		if (options?.requestedByAgent !== undefined) {
			// エージェントの依頼は窓が後ろにあっても来るので、Dock で知らせる（フォーカスは奪わない）
			paradisNotifyConfirmation(hostService, getActiveWindow());
		}
		const { confirmed, checkboxChecked } = await paradisDialogService.confirm({
			destructive: true,
			type: 'warning',
			// allow-any-unicode-next-line
			message: localize('paradis.workspaceSwitch.removeWorktreeConfirm', "ワークツリー「{0}」を削除しますか？", worktree.name),
			detail: (options?.requestedByAgent !== undefined
				// allow-any-unicode-next-line
				? localize('paradis.workspaceSwitch.removeWorktreeAgentRequest', "この削除は、あなたではなくターミナル「{0}」のエージェントからの依頼です。\n\n", options.requestedByAgent)
				: '')
				// allow-any-unicode-next-line
				+ (leftoverFolder
					// allow-any-unicode-next-line
					? localize('paradis.workspaceSwitch.removeLeftoverFolderDetail', "パス: {0}\n\n途中で止まった削除で残ったフォルダーを、中身ごと削除します。git はこのフォルダーをもうワークツリーとして扱っていません。", uri.fsPath)
					// allow-any-unicode-next-line
					: localize('paradis.workspaceSwitch.removeWorktreeDetail', "パス: {0}\n\nディスク上の作業ツリーを削除します。未コミットの変更は失われます。", uri.fsPath))
				+ ignoredDetail
				+ teardownDetail
				+ branchDetail,
			// allow-any-unicode-next-line
			primaryButton: localize('paradis.workspaceSwitch.removeWorktreeConfirmAction', "削除"),
			...(teardown !== undefined ? {
				checkbox: {
					// allow-any-unicode-next-line
					label: localize('paradis.workspaceSwitch.removeWorktreeRunTeardown', "削除の前に teardown スクリプトを実行する"),
					// まだ承認していない（新しい・書き換わった）スクリプトは、チェックを外した状態で出す。
					// ［削除］を押す意図は削除であってスクリプトの承認ではないので、見せたうえで自分で入れたときだけ実行する。
					// 承認済みなら、そのリポジトリでの前回の選択に従う。
					checked: paradisIsLifecycleScriptApproved(storageService, repository.uri, 'teardown', teardown) && paradisPrefersTeardown(storageService, repository.uri)
				}
			} : branchName !== undefined ? {
				checkbox: {
					// allow-any-unicode-next-line
					label: localize('paradis.workspaceSwitch.removeWorktreeDeleteBranch', "ブランチ「{0}」も削除する（マージ済みのときだけ）", branchName),
					checked: prefersBranchDeletion
				}
			} : {})
		});
		if (!confirmed) {
			return;
		}
		const deleteBranch = branchName !== undefined && (teardown === undefined ? checkboxChecked === true : prefersBranchDeletion);
		if (teardown === undefined && branchName !== undefined) {
			paradisRememberBranchDeletionChoice(storageService, repository.uri, deleteBranch);
		}
		// チェックを入れたまま削除したことを、表示したスクリプトの実行の承認として扱う（別の承認ダイアログを重ねない）。
		const runTeardownScript = teardown === undefined || checkboxChecked === true;
		if (teardown !== undefined) {
			paradisRememberTeardownChoice(storageService, repository.uri, runTeardownScript);
		}
		const stateKey = paradisWorktreeStateKey(uri);
		// このスペースのエディタとバックアップを片付けられないと削除は進まない。以前は理由を出さずに
		// 終わっていたので、［削除］を押しても何も起きないように見えた。
		let prepared: ParadisScopeRetirementPreparation;
		try {
			prepared = await switchService.prepareScopeRetirementResult(stateKey);
		} catch (error) {
			logService.error('[ParadisRemoveWorktree] preparing the space for removal failed', error);
			await dialogService.error(
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.removeWorktreePrepareFailed', "このスペースのエディタを片付けられなかったため、ワークツリーの削除を中止しました。"),
				error instanceof Error ? error.message : String(error)
			);
			return;
		}
		if (prepared !== 'prepared') {
			const message = paradisRemoveWorktreePrepareMessage(prepared, worktree.name);
			if (message) {
				notificationService.notify({ severity: Severity.Info, message });
			}
			return;
		}

		let scopeRetired = false;
		// 後片付けが実際に走ったか。削除を中止した場合の案内で「後片付けだけ済んでいる」かどうかを
		// 正しく伝えるために持つ（失敗を承知で飛ばしたときに「実行済みです」と言わないため）。
		let teardownRan = false;
		try {
			await paradisRemoveWorktreeSequence({
				runTeardown: async () => {
					// リポジトリ定義の teardownScript。失敗したら続行するかを尋ねる（confirmTeardownFailure）
					if (!runTeardownScript) {
						return;
					}
					try {
						teardownRan = await instantiationService.invokeFunction(paradisRunWorkspaceLifecycleScript, 'teardown', repository, uri, teardown);
						if (!teardownRan && teardown !== undefined) {
							// 確認の後にスクリプトか打ち切り時間が書き換わり、出し直した承認を断られた。黙って削除へ進まず、
							// 失敗と同じく「それでも削除するか」を尋ねる（断った後に削除が進むのが以前の分かりにくさだった）。
							// allow-any-unicode-next-line
							throw new Error(localize('paradis.workspaceSwitch.removeWorktreeTeardownDeclined', "確認の後に teardown スクリプトが変わったため実行しませんでした。"));
						}
					} catch (error) {
						throw new ParadisTeardownFailedError(error);
					}
				},
				confirmTeardownFailure: async error => {
					logService.error('[ParadisRemoveWorktree] teardown failed', error instanceof ParadisTeardownFailedError ? error.reason : error);
					const { confirmed } = await paradisDialogService.confirm({
						destructive: true,
						type: 'warning',
						// allow-any-unicode-next-line
						message: localize('paradis.workspaceSwitch.removeWorktreeTeardownFailedConfirm', "セットアップ解除スクリプトが失敗しました。それでもワークツリーを削除しますか？"),
						// allow-any-unicode-next-line
						detail: localize('paradis.workspaceSwitch.removeWorktreeTeardownFailedDetail', "{0}\n\n削除を続けると、このスクリプトが行うはずだった後片付け（コンテナ・ボリューム・生成物の削除など）は行われません。中止した場合、ワークツリーは残ります。", paradisSummarizeScriptFailure(error)),
						// allow-any-unicode-next-line
						primaryButton: localize('paradis.workspaceSwitch.removeWorktreeTeardownFailedAction', "それでも削除")
					});
					return confirmed;
				},
				switchToParent: async () => {
					// 削除対象が現在アクティブなワークスペースの場合、先に親リポジトリへ切り替えてから削除する
					// （削除後に存在しないフォルダを開いたままにしないため）。切り替えに失敗したまま
					// 削除を続行すると、開いているフォルダがディスクから消えてウィンドウが壊れるため中止する
					if (switchService.activeStateKey !== paradisWorktreeStateKey(uri)) {
						return;
					}
					try {
						await switchService.switchRepository(worktree.repositoryId);
					} catch (error) {
						throw new ParadisSwitchToParentFailedError(error);
					}
				},
				remove: async () => {
					// git はこのリポジトリがあるマシンで動かす（作業ツリーも同じマシンにある）
					const host = resolveGitHost(repository.uri);
					if (!host) {
						// allow-any-unicode-next-line
						throw new Error(localize('paradis.worktree.unreachableHost', "「{0}」は今つないでいる接続先にありません。このリポジトリがあるマシンへ接続してから実行してください。", repository.name));
					}
					const { channel, path } = host;
					const removeRequest: IParadisRemoveWorktreeRequest = {
						repoPath: path(repository.uri),
						worktreePath: path(uri),
						force: leftoverFolder,
						allowLeftoverCleanup: leftoverFolder,
						...(deleteBranch && branchName !== undefined ? { deleteBranch: branchName } : {})
					};

					// 削除は大きな作業ツリーで数分かかるので、実行中であることを見せる
					// 削除の失敗（変更が残っている等）は下の catch で受けるが、進行表示に拒否を渡すと未処理の例外になる
					const withRemovalProgress = <T>(task: () => Promise<T>) => paradisWithSettledProgress<T>(progressService, {
						location: ProgressLocation.Notification,
						// allow-any-unicode-next-line
						title: localize('paradis.workspaceSwitch.removeWorktreeProgress', "ワークツリー「{0}」を削除しています…", worktree.name),
					}, task);

					let removedFromDisk = false;
					let removal: IParadisRemoveWorktreeResult | undefined;
					try {
						removal = await withRemovalProgress(() => channel.call<IParadisRemoveWorktreeResult>('removeWorktree', [removeRequest]));
						removedFromDisk = true;
					} catch (error) {
						// 失敗の理由は2種類あり、求めるべき同意も違う。
						//  - 未コミット変更・未追跡ファイル → --force で消せる（失うのは自分の編集だけ）
						//  - ロック済み → git は -f を2つ要求する。ロックは「いまこの作業ツリーを使っている人が
						//    いる」という主張なので、2段目を黙って付けず、誰が掴んでいるのかを見せたうえで
						//    unlock の同意を取る
						// ロックの判定に git のエラー文言を使わないのは、それが翻訳対象で環境依存のため。
						const lockQuery: IParadisWorktreeLockQuery = { repoPath: removeRequest.repoPath, worktreePath: removeRequest.worktreePath };
						const lock = await channel.call<IParadisWorktreeLockInfo>('readWorktreeLock', [lockQuery])
							.catch(() => ({ locked: false, reason: '' }));
						// ロックが理由とは限らない（掴んでいるプロセス、権限、ネットワークボリューム等）。
						// locked 側はダイアログに元のエラーを載せないので、調査できるようログへ残す。
						// 未コミット変更があるだけの失敗は「強制削除するか聞く」正常系なので warn に留める。
						if (lock.locked) {
							logService.error('[ParadisRemoveWorktree] removal failed on a locked worktree', error);
						} else {
							logService.warn('[ParadisRemoveWorktree] removal failed, asking to force', error);
						}
						const lockReason = paradisFormatWorktreeLockReason(lock.reason);
						const { confirmed: forceConfirmed } = await paradisDialogService.confirm({
							destructive: true,
							type: 'warning',
							message: lock.locked
								// allow-any-unicode-next-line
								? localize('paradis.workspaceSwitch.removeWorktreeLockedConfirm', "このワークツリーは使用中としてロックされています。ロックを解除して削除しますか？")
								// allow-any-unicode-next-line
								: localize('paradis.workspaceSwitch.removeWorktreeForceConfirm', "ワークツリーを削除できませんでした。強制削除しますか？"),
							detail: lock.locked
								? (lockReason
									// allow-any-unicode-next-line
									? localize('paradis.workspaceSwitch.removeWorktreeLockedDetailWithReason', "ロックの理由: {0}\n\nロックを解除してから強制削除します。このワークツリーで作業中のセッションがあれば、その作業ごと失われます。未コミットの変更や未追跡ファイルも完全に失われます。", lockReason)
									// allow-any-unicode-next-line
									: localize('paradis.workspaceSwitch.removeWorktreeLockedDetail', "ロックを解除してから強制削除します。このワークツリーで作業中のセッションがあれば、その作業ごと失われます。未コミットの変更や未追跡ファイルも完全に失われます。"))
								// allow-any-unicode-next-line
								: localize('paradis.workspaceSwitch.removeWorktreeForceDetail', "{0}\n\n--force で強制削除します。未コミットの変更や未追跡ファイルは完全に失われます。", error instanceof Error ? error.message : String(error)),
							primaryButton: lock.locked
								// allow-any-unicode-next-line
								? localize('paradis.workspaceSwitch.removeWorktreeUnlockAction', "ロックを解除して削除")
								// allow-any-unicode-next-line
								: localize('paradis.workspaceSwitch.removeWorktreeForceAction', "強制削除")
						});
						if (!forceConfirmed) {
							return;
						}
						try {
							removal = await withRemovalProgress(() => channel.call<IParadisRemoveWorktreeResult>('removeWorktree', [{ ...removeRequest, force: true, unlock: lock.locked }]));
							removedFromDisk = true;
						} catch (forceError) {
							logService.error('[ParadisRemoveWorktree] force removal failed', forceError);
							await dialogService.error(
								// allow-any-unicode-next-line
								localize('paradis.workspaceSwitch.removeWorktreeFailed', "ワークツリーの削除に失敗しました。"),
								forceError instanceof Error ? forceError.message : String(forceError)
							);
							return;
						}
					}
					if (!removedFromDisk) {
						return;
					}

					// git worktree remove は .git/worktrees/<name> のメタデータも消すため watcher 経由で
					// いずれ一覧が更新されるが、既知リストから即座に外して反映を早める
					scopeRetired = await worktreeService.removeKnownWorktree({ ...worktree, uri });
					// git がマージされていないとして消さなかったブランチは、台帳に残して知らせる（古い接続先は結果を返さない）
					const kept = removal?.keptBranch;
					if (kept !== undefined) {
						paradisRecordKeptBranch(storageService, repository.uri, kept);
						paradisNotifyKeptBranch(notificationService, commandService, repository, worktree.name, kept.name);
					}
				},
			});
		} catch (error) {
			if (error instanceof ParadisTeardownFailedError) {
				// 失敗の内容と「それでも削除するか」は confirmTeardownFailure で既に見せている
				// （ログもそこで残している）。ここまで来たのはユーザーが中止を選んだときだけなので、
				// 同じことをもう一度ダイアログで言わない。
				return;
			}
			if (error instanceof ParadisSwitchToParentFailedError) {
				logService.error('[ParadisRemoveWorktree] switch to parent repository before removal failed', error.reason);
				await dialogService.error(
					teardownRan
						// allow-any-unicode-next-line
						? localize('paradis.workspaceSwitch.removeWorktreeSwitchFailed', "親リポジトリへの切り替えに失敗したため、削除を中止しました。ワークツリーは削除されていません（設定されているセットアップ解除スクリプトは実行済みです）。")
						// allow-any-unicode-next-line
						: localize('paradis.workspaceSwitch.removeWorktreeSwitchFailedNoTeardown', "親リポジトリへの切り替えに失敗したため、削除を中止しました。ワークツリーは削除されていません。"),
					error.message
				);
				return;
			}
			logService.error('[ParadisRemoveWorktree] removal failed', error);
			await dialogService.error(
				// allow-any-unicode-next-line
				localize('paradis.workspaceSwitch.removeWorktreeUnexpectedFailed', "ワークツリーの削除中に予期しないエラーが発生しました。"),
				error instanceof Error ? error.message : String(error)
			);
		} finally {
			if (!scopeRetired) {
				await switchService.cancelScopeRetirement(stateKey);
			}
		}
	}
}

/** 削除の確認で、無視されたファイルの数を待つ上限（超えたら数を出さずに確認を出す）。 */
const PARADIS_REMOVE_IGNORED_COUNT_TIMEOUT_MS = 1500;

/** そのワークツリーで git が無視している `.env` で始まるファイルの数（{@link paradisAgentSpaceIgnoredSecrets}）。数えられなければ undefined。 */
async function paradisCountIgnoredSecrets(resolveGitHost: ReturnType<typeof paradisWorktreeGitWriteHostResolver>, repositoryUri: URI, worktreeUri: URI): Promise<number | undefined> {
	const host = resolveGitHost(repositoryUri);
	if (!host) {
		return undefined;
	}
	const worktreePath = host.path(worktreeUri);
	const count = await paradisAgentSpaceIgnoredSecrets(async args => {
		try {
			const result = await host.channel.call<IParadisWorktreeGitCommandResult>('runGit', [worktreePath, args]);
			return result.code === 0 ? result.stdout : new Error(result.stderr.trim() || `git exited with ${result.code}`);
		} catch (error) {
			return error instanceof Error ? error : new Error(String(error));
		}
	});
	return typeof count === 'number' ? count : undefined;
}

registerAction2(ParadisRemoveWorktreeAction);

/** 差分の集計で同時に走らせる git の数。54 か所を一度に投げると、そのマシンの CPU を一時に食い尽くすため。 */
const DIFF_STATS_MAX_CONCURRENCY = 4;

/**
 * ビューから渡された URI 群に対し、それぞれのリポジトリがあるマシンで `command` を実行する。
 * 結果は URI ではなく `fsPath` をキーに返す（ビュー側が fsPath で引くため）。
 *
 * パス文字列だけを受け取って接続の有無で送り先を決めると、手元と接続先に同じ絶対パスがある構成で
 * 別マシンの値を拾って平然と表示してしまう。どのマシンのものかは URI にしか書かれていない。
 */
function collectPerWorktree<T>(accessor: ServicesAccessor, resources: UriComponents[], command: string, extraArgs?: (resource: URI) => readonly unknown[], maxConcurrency?: number, failedValue?: T): Promise<Record<string, T>> {
	return paradisCollectPerWorktree<T>(resources.map(component => URI.revive(component)), paradisWorktreeGitHostResolver(accessor), command, extraArgs, maxConcurrency, failedValue);
}

/**
 * 各作業ツリーの未コミット差分 (+/-行数) をまとめて返すコマンド。
 * Workspaces ビュー (browser 層) がポーリングで ID 経由で呼ぶ。git 実行は worktree git
 * チャネルに委譲する (web ビルドでは未登録のため呼び出し側で安全に無効化される)。
 */
class ParadisGetDiffStatsAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_GET_DIFF_STATS_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.getDiffStats', "ワークツリーの差分統計を取得"),
			category: localize2('paradis.category', "Para Code"),
			f1: false
		});
	}

	async run(accessor: ServicesAccessor, resources?: UriComponents[]): Promise<Record<string, IParadisDiffStat>> {
		if (!Array.isArray(resources) || resources.length === 0) {
			return {};
		}
		// 接続先との通信の失敗（SSH の再接続中など）は「差分なし」と見分け、ビューが前の値を残せるようにする
		return collectPerWorktree<IParadisDiffStat>(accessor, resources, 'getDiffStat', undefined, DIFF_STATS_MAX_CONCURRENCY, { insertions: 0, deletions: 0, failed: true });
	}
}

registerAction2(ParadisGetDiffStatsAction);

/**
 * 各作業ツリーの現在ブランチに紐づく GitHub PR の状態をまとめて返すコマンド。
 * Workspaces ビュー (browser 層) がポーリングで ID 経由で呼ぶ。gh CLI の実行は worktree git
 * チャネルに委譲する (web ビルドでは未登録のため呼び出し側で安全に無効化される)。
 */
class ParadisGetPrStatusesAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_GET_PR_STATUSES_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.getPrStatuses', "ワークツリーのプルリクエスト状態を取得"),
			category: localize2('paradis.category', "Para Code"),
			f1: false
		});
	}

	/**
	 * `activeResources` は今いるスペース（PC で開いている・スマホで開いている）。それは5分、ほかは15分より古ければ
	 * gh で取り直し、新しければ git チャネルが使い回す（渡さない古い呼び出し元は全部を今いるスペースとして扱う）。
	 */
	async run(accessor: ServicesAccessor, resources?: UriComponents[], activeResources?: UriComponents[]): Promise<Record<string, IParadisPrStatus>> {
		if (!Array.isArray(resources) || resources.length === 0) {
			return {};
		}
		const active = Array.isArray(activeResources) ? activeResources.map(resource => URI.revive(resource).toString()) : undefined;
		// git と同じ理由で、そのリポジトリがあるマシンの gh を使う
		return collectPerWorktree<IParadisPrStatus>(accessor, resources, 'getPrStatus', resource => [paradisGithubStatusMaxAge(active === undefined || active.includes(resource.toString()))]);
	}
}

registerAction2(ParadisGetPrStatusesAction);

/** 1つの作業ツリーで検出済みの Issue URL 一覧。ビュー側が更新のたびに組み立てて渡す。 */
interface IParadisGetIssueStatusesRequest {
	readonly resource: UriComponents;
	readonly issueUrls: readonly string[];
	/** 今いるスペースか。開いている Issue を5分（そうでなければ15分）より古ければ取り直す。省略時は今いるスペース扱い。 */
	readonly active?: boolean;
}

/**
 * 各作業ツリーで検出済みの GitHub Issue URL をまとめて番号・タイトル・状態へ解決するコマンド。
 * collectPerWorktree と違い worktree ごとに引数 (issueUrls) が異なるため専用に組み立てる。
 * 同じ Issue が複数のスペースから参照されていても、ホスト単位で URL を集合化してから
 * 1回だけ gh へ問い合わせる (worktreeごとに重複してspawnしない)。`resolved`/`attempted` は
 * 全ホストぶんを併合して返す。gh CLI の実行は worktree git チャネルに委譲する
 * (web ビルドでは未登録のため呼び出し側で安全に無効化される)。
 */
class ParadisGetIssueStatusesAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_GET_ISSUE_STATUSES_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.getIssueStatuses', "ワークツリーのIssue状態を取得"),
			category: localize2('paradis.category', "Para Code"),
			f1: false
		});
	}

	async run(accessor: ServicesAccessor, requests?: IParadisGetIssueStatusesRequest[]): Promise<IParadisIssueStatusesResult> {
		if (!Array.isArray(requests) || requests.length === 0) {
			return { resolved: {}, attempted: [] };
		}
		const resolveGitHost = paradisWorktreeGitHostResolver(accessor);
		// 同じ Issue が複数のスペースから参照されていても gh 呼び出しは1回で済ませる。
		// --repo を明示するため cwd はどの worktree のものでも構わない設計 (paradisWorktreeGitChannel.ts
		// の getIssueStatuses 参照) なので、ホスト (手元 / 接続先) ごとに URL を集合化してから
		// そのホストにつき1回だけ解決する。手元と接続先を同じ回に混ぜていても、
		// paradisWorktreeGitHostResolver は解決先ごとに同じホストオブジェクトを返すため、
		// Map のキーとしてそのまま使える。
		// 今いるスペースの Issue とそれ以外で取り直す間隔が違うので、ホストと間隔の組ごとにまとめる。
		// 同じ URL が両方にあれば今いるスペース側（短い方）だけで問い合わせる
		const byHost = new Map<IParadisWorktreeGitHost, Map<boolean, { anchor: URI; issueUrls: Set<string> }>>();
		for (const request of requests) {
			if (!Array.isArray(request.issueUrls) || request.issueUrls.length === 0) {
				continue;
			}
			const resource = URI.revive(request.resource);
			const host = resolveGitHost(resource);
			const active = request.active !== false;
			let byActive = byHost.get(host);
			if (byActive === undefined) {
				byActive = new Map();
				byHost.set(host, byActive);
			}
			const entry = byActive.get(active);
			if (entry === undefined) {
				byActive.set(active, { anchor: resource, issueUrls: new Set(request.issueUrls) });
			} else {
				for (const url of request.issueUrls) {
					entry.issueUrls.add(url);
				}
			}
		}
		const groups: { host: IParadisWorktreeGitHost; anchor: URI; issueUrls: string[]; active: boolean }[] = [];
		for (const [host, byActive] of byHost) {
			const activeUrls = byActive.get(true)?.issueUrls ?? new Set<string>();
			for (const [active, entry] of byActive) {
				const issueUrls = active ? [...entry.issueUrls] : [...entry.issueUrls].filter(url => !activeUrls.has(url));
				if (issueUrls.length > 0) {
					groups.push({ host, anchor: entry.anchor, issueUrls, active });
				}
			}
		}
		const resolved: Record<string, IParadisIssueStatus> = {};
		const attempted: string[] = [];
		await Promise.all(groups.map(async ({ host, anchor, issueUrls, active }) => {
			try {
				const hostResult = await host.channel.call<IParadisIssueStatusesResult>('getIssueStatuses', [host.path(anchor), issueUrls, paradisGithubStatusMaxAge(active)]);
				Object.assign(resolved, hostResult.resolved);
				attempted.push(...hostResult.attempted);
			} catch {
				// そのホストの失敗 (消えた・gh不在等) は無視し、他ホストの結果は返す。
				// attempted に入れない = 呼び出し側 (Workspaces ビュー) は「試行できなかった」として
				// 扱い、無限に即時再試行しない程度には抑えつつ、ホストが復旧したら再試行できる。
			}
		}));
		return { resolved, attempted };
	}
}

registerAction2(ParadisGetIssueStatusesAction);

/**
 * リポジトリの Setup/Teardown スクリプト（.paracode.json）を編集するダイアログを開くコマンド。
 * Workspaces ビューのリポジトリ行コンテキストメニューから ID 経由で呼ぶ。
 */
class ParadisConfigureLifecycleScriptsAction extends Action2 {
	constructor() {
		super({
			id: PARADIS_CONFIGURE_LIFECYCLE_SCRIPTS_COMMAND_ID,
			title: localize2('paradis.workspaceSwitch.configureLifecycleScripts', "Setup / Teardown スクリプト..."),
			category: localize2('paradis.category', "Para Code"),
			f1: false
		});
	}

	run(accessor: ServicesAccessor, repositoryId?: string): void {
		if (typeof repositoryId !== 'string') {
			return;
		}
		const switchService = accessor.get(IParadisWorkspaceSwitchService);
		const repository = switchService.repositories.find(candidate => candidate.id === repositoryId);
		if (!repository) {
			return;
		}
		openParadisWorkspaceLifecycleDialog(accessor, repository);
	}
}

registerAction2(ParadisConfigureLifecycleScriptsAction);

