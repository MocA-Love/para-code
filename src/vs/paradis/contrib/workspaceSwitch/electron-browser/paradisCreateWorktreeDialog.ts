/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-PATCH/PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 「新しいスペース（worktree）を作成」ダイアログ（Superset の New Workspace モーダル相当）。
// 自然言語プロンプト＋エージェント選択（モデル/エフォート/権限モード付き）＋ベースブランチ選択＋
// setup スクリプト実行有無を入力し、作成要求をバックグラウンドキュー
// (paradisWorktreeCreateQueue.ts) へ投入して即座に閉じる。実際の作成
// （ブランチ命名 → git worktree add → setup → エージェント起動）はキュー側が実行し、
// 進行状況は通知トースト・ステータスバー・Workspaces ビューの「作成中」行に表示される。

import './media/paradisCreateWorktreeDialog.css';
import * as dom from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { paradisResolveExternalPath } from '../../../common/paradisPathUri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ByteSize, IFileService } from '../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { PosixShellType } from '../../../../platform/terminal/common/terminal.js';
import { IParadisSpaceSectionsService } from '../common/paradisSpaceSections.js';
import { IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService } from '../common/paradisWorkspaceSwitch.js';
import {
	IParadisAgentCommandTemplate,
	IParadisAgentLaunchOptions,
	IParadisGitBranches,
	paradisDefaultBaseBranch,
	IParadisWorktreeGitCommandResult,
	paradisBuildAgentCommand,
	paradisCleanReferenceTitle,
	PARADIS_AGENT_LAUNCH_OPTIONS_STORAGE_KEY,
	paradisDeduplicateWorktreeDirName,
	paradisNextBranchNameAfter,
	paradisSanitizeBranchName,
	paradisToReferenceWorktreeTitle,
} from '../common/paradisWorktreeCreate.js';
import { IParadisGithubReference, IParadisGithubReferenceInfo, ParadisGithubReferenceFailure, paradisExtractGithubReferences, paradisGithubReferenceKey } from '../../../common/paradisIssueDetection.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { appendParadisAgentLogoSvg } from '../../limitsMonitor/electron-browser/paradisLimitsLogos.js';
import { paradisAgentLogoForId } from '../../../common/paradisAgentLogoPaths.js';
import { IParadisAgentModelCatalogService } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { paradisAppendAgentListLockNotice } from '../../agentModelCatalog/browser/paradisAgentListLockNotice.js';
import { paradisReadWorkspaceLifecycleConfig } from './paradisWorkspaceLifecycleService.js';
import { IParadisWorktreeGitHost, ParadisGithubReferenceResolver, paradisGithubReferenceResolver, paradisWorktreeGitHostResolver, paradisWorktreeGitWriteHostResolver } from './paradisWorktreeGitChannelClient.js';
import { IParadisWorktreeCreateQueueService } from './paradisWorktreeCreateQueueService.js';
import { IParadisHeadlessWorktreeRequest } from './paradisWorktreeHeadlessCreate.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { ParadisSegmented } from '../../../browser/paradisSegmented.js';
import { IParadisComboGroup, IParadisComboItem, ParadisComboBox } from '../../../browser/paradisComboBox.js';
import { ParadisCheck } from '../../../browser/paradisCheck.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { paradisFormatCrossJumpAgo } from '../../crossJump/common/paradisCrossJump.js';
import { IParadisBranchCandidates, IParadisExistingBranchChoice, IParadisExistingBranchState, ParadisExistingBranchPlan, ParadisExistingBranchSource, paradisIsPlainBranchName, paradisPlanExistingBranch, paradisPullRequestBranchName } from '../common/paradisWorktreeExistingBranch.js';
import { PARADIS_MODAL_BACKDROP_CLASS, PARADIS_MODAL_BODY_CLASS, PARADIS_MODAL_FOOT_CLASS, paradisModalClasses, ParadisModalSize, renderParadisModalHead } from '../../../browser/paradisModal.js';
import { ParadisModalFocus } from '../../paradisSettings/browser/paradisModalFocus.js';
import { PARADIS_MODAL_DRAFT_RESTORED } from '../../paradisSettings/browser/paradisModalDrafts.js';
import { Schemas } from '../../../../base/common/network.js';
import { PASTED_IMAGE_DIR } from '../../terminalImagePaste/browser/paradisTerminalImagePaste.js';
import { paradisAgentImageMode, PARADIS_WORKTREE_IMAGE_MAX_BYTES, PARADIS_WORKTREE_IMAGE_MAX_COUNT, paradisWorktreeImageFileName } from '../common/paradisWorktreeImageAttach.js';
import { ParadisWorktreeImageBlock, ParadisWorktreeImageComposer } from '../browser/paradisWorktreeImageComposer.js';
import { IParadisPromptTemplate, paradisInsertPromptTemplate, paradisPromptTemplateName } from '../common/paradisPromptTemplates.js';
import { IParadisPresetService, paradisPresetAction } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';

const $ = dom.$;

/** worktree 作成後に行う一連のアクション（順序・失敗時の打ち切りをテストしやすいよう分離）。 */
export interface IParadisCreatedWorktreeActions {
	/** リポジトリ定義の setupScript を実行する。完了を待つのは自動実行プリセットだけ。 */
	runSetup(): Promise<void>;
	/** 自動実行プリセットを起動する。何か起動したら true を返す。 */
	runAutoRun(): Promise<boolean>;
	/** runAutoRun が何も起動しなかった場合のみ呼ばれる。 */
	openDefaultTerminal(): Promise<void>;
	/** エージェント CLI を起動する。setup の完了・成否には左右されない。 */
	launchAgent(): Promise<void>;
}

/**
 * setup を開始 →（待たずに）エージェント起動 → setup 完了を待って自動実行プリセット
 * （無ければ既定ターミナル）、の順で実行する。
 *
 * エージェントの起動を setup に待たせない: setup は shared process で完走まで最長10分かかり、
 * さらに初回はスクリプト内容ごとの承認ダイアログを挟む。ここを直列にすると、依存インストールが
 * 長い・非ゼロ終了する・承認が放置される・対話プロンプトで固まる、のいずれでもエージェントが
 * 一切起動しなくなっていた（setup 中でも作成済みの worktree 行から新しいスペースは開けるので、
 * エージェントの様子はそのスペースのターミナルで見られる）。
 *
 * 自動実行プリセット（`npm run dev` 等）は依存が入っている前提を置けるため、従来どおり setup の
 * 完了を待ち、setup が失敗した場合は起動しない。
 */
export async function paradisCompleteCreatedWorktree(actions: IParadisCreatedWorktreeActions): Promise<void> {
	const setup = actions.runSetup();
	// setup の失敗は下の await で呼び出し元へ投げる。それまでの間 unhandled rejection に
	// させないため、待ち始める前にハンドラを付けておく
	setup.catch(() => { });
	await actions.launchAgent();
	await setup;
	const autoRunExecuted = await actions.runAutoRun();
	if (!autoRunExecuted) {
		await actions.openDefaultTerminal();
	}
}

// allow-any-unicode-next-line
const STR_TITLE = localize('paradis.createWorktree.title', "新しいスペース");
// allow-any-unicode-next-line
const STR_CLOSE = localize('paradis.createWorktree.close', "閉じる");
// allow-any-unicode-next-line
const STR_ADVANCED = localize('paradis.createWorktree.advanced', "詳細オプション");
// allow-any-unicode-next-line
const STR_SECTION_LABEL = localize('paradis.createWorktree.section', "セクション");
// allow-any-unicode-next-line
const STR_SECTION_NONE = localize('paradis.createWorktree.sectionNone', "セクションなし");
// allow-any-unicode-next-line
const STR_NAME_PLACEHOLDER = localize('paradis.createWorktree.namePlaceholder', "(省略可)");
// allow-any-unicode-next-line
const STR_BRANCH_PLACEHOLDER = localize('paradis.createWorktree.branchPlaceholder', "(自動生成)");
// allow-any-unicode-next-line
const STR_PROMPT_PLACEHOLDER = localize('paradis.createWorktree.promptPlaceholder', "何をしますか？ ブランチ名の自動生成にも使われます");
// allow-any-unicode-next-line
const STR_PROMPT_FIELD = localize('paradis.createWorktree.promptField', "指示（任意）");
// allow-any-unicode-next-line
const STR_IMAGES_NO_AGENT = localize('paradis.createWorktree.imagesNoAgent', "実行しないときは画像を添えられません");
// allow-any-unicode-next-line
const STR_IMAGES_NO_AGENT_DETAIL = localize('paradis.createWorktree.imagesNoAgentDetail', "エージェントを実行しないので、添えた画像は使いません。エージェントを選び直せば使えます");
// allow-any-unicode-next-line
const STR_NAME_FIELD = localize('paradis.createWorktree.nameField', "スペース名");
// allow-any-unicode-next-line
const STR_BRANCH_FIELD = localize('paradis.createWorktree.branchField', "ブランチ名");
// allow-any-unicode-next-line
const STR_AGENT_LABEL = localize('paradis.createWorktree.agentLabel', "エージェント");
// allow-any-unicode-next-line
const STR_AGENT_NONE = localize('paradis.createWorktree.agentNone', "実行しない");
// allow-any-unicode-next-line
const STR_MODEL_LABEL = localize('paradis.createWorktree.modelLabel', "モデル");
// allow-any-unicode-next-line
const STR_EFFORT_LABEL = localize('paradis.createWorktree.effortLabel', "エフォート");
// allow-any-unicode-next-line
const STR_PERMISSION_ARIA = localize('paradis.createWorktree.permissionAria', "権限モード");
// allow-any-unicode-next-line
const STR_OPTION_DEFAULT = localize('paradis.createWorktree.optionDefault', "既定");
// allow-any-unicode-next-line
const STR_EFFORT_UNSUPPORTED = localize('paradis.createWorktree.effortUnsupported', "対応なし");
// allow-any-unicode-next-line
const STR_RUN_SETUP = localize('paradis.createWorktree.runSetup', "setup スクリプトを実行");
// allow-any-unicode-next-line
const STR_BASE_REPO_LABEL = localize('paradis.createWorktree.baseRepoLabel', "リポジトリ");
// allow-any-unicode-next-line
const STR_BASE_BRANCH_LABEL = localize('paradis.createWorktree.baseBranchLabel', "ベースブランチ");
// allow-any-unicode-next-line
const STR_BRANCHES_LOADING = localize('paradis.createWorktree.branchesLoading', "読み込み中…");
// allow-any-unicode-next-line
const STR_CANCEL = localize('paradis.createWorktree.cancel', "キャンセル");
// allow-any-unicode-next-line
const STR_CREATE = localize('paradis.createWorktree.create', "作成");
// allow-any-unicode-next-line
const STR_PROMPT_HELP = localize('paradis.createWorktree.promptHelp', "ブランチ名の自動生成にも使います。画像は {0} 枚・1 枚 {1} MB まで", PARADIS_WORKTREE_IMAGE_MAX_COUNT, PARADIS_WORKTREE_IMAGE_MAX_BYTES / ByteSize.MB);
// allow-any-unicode-next-line
const STR_PROMPT_HELP_EXISTING = localize('paradis.createWorktree.promptHelpExisting', "画像は {0} 枚・1 枚 {1} MB まで", PARADIS_WORKTREE_IMAGE_MAX_COUNT, PARADIS_WORKTREE_IMAGE_MAX_BYTES / ByteSize.MB);
// allow-any-unicode-next-line
const STR_SETUP_LABEL = localize('paradis.createWorktree.setupLabel', "setup スクリプト");
// allow-any-unicode-next-line
const STR_NO_BRANCHES = localize('paradis.createWorktree.noBranches', "ブランチを取得できませんでした");
// allow-any-unicode-next-line
const STR_MODE_ARIA = localize('paradis.createWorktree.modeAria', "ブランチ");
// allow-any-unicode-next-line
const STR_MODE_NEW = localize('paradis.createWorktree.modeNew', "新しいブランチ");
// allow-any-unicode-next-line
const STR_MODE_EXISTING = localize('paradis.createWorktree.modeExisting', "既存のブランチ");
// allow-any-unicode-next-line
const STR_EXISTING_FIELD = localize('paradis.createWorktree.existingField', "ブランチ");
// allow-any-unicode-next-line
const STR_EXISTING_PLACEHOLDER = localize('paradis.createWorktree.existingPlaceholder', "ブランチを探す（ローカルと origin）");
// allow-any-unicode-next-line
const STR_EXISTING_EMPTY = localize('paradis.createWorktree.existingEmpty', "一致するブランチがありません");
// allow-any-unicode-next-line
const STR_EXISTING_FOOTER = localize('paradis.createWorktree.existingFooter', "↑↓ で選んで Enter・入力で絞り込み");
// allow-any-unicode-next-line
const STR_GROUP_LOCAL = localize('paradis.createWorktree.groupLocal', "ローカル");
// allow-any-unicode-next-line
const STR_GROUP_ORIGIN = localize('paradis.createWorktree.groupOrigin', "origin（リモート）");
// allow-any-unicode-next-line
const STR_IN_USE_CHIP = localize('paradis.createWorktree.inUseChip', "使用中");
// allow-any-unicode-next-line
const STR_ALSO_LOCAL = localize('paradis.createWorktree.alsoLocal', "ローカルにもあり");
// allow-any-unicode-next-line
const STR_FETCHING = localize('paradis.createWorktree.fetching', "origin から最新のブランチを取得中…");
// allow-any-unicode-next-line
const STR_FETCHING_NOTICE = localize('paradis.createWorktree.fetchingNotice', "origin から取得中… 届いたら一覧を入れ替えます");
// allow-any-unicode-next-line
const STR_FETCHED = localize('paradis.createWorktree.fetched', "origin から取得済み（たった今）");
// allow-any-unicode-next-line
const STR_RETRY = localize('paradis.createWorktree.retry', "再試行");
// allow-any-unicode-next-line
const STR_PROMPT_PLACEHOLDER_EXISTING = localize('paradis.createWorktree.promptPlaceholderExisting', "何をしますか？");
// allow-any-unicode-next-line
const STR_PICK_BRANCH = localize('paradis.createWorktree.pickBranch', "(ブランチを選んでください)");
// allow-any-unicode-next-line
const STR_CHECKING = localize('paradis.createWorktree.checking', "ブランチの状態を確かめています…");
// allow-any-unicode-next-line
const STR_REFS_ARIA = localize('paradis.createWorktree.refsAria', "指示に貼った Issue・プルリクエスト");
// allow-any-unicode-next-line
const STR_REF_ISSUE = localize('paradis.createWorktree.refIssue', "Issue");
// allow-any-unicode-next-line
const STR_REF_PR = localize('paradis.createWorktree.refPullRequest', "プルリクエスト");
// allow-any-unicode-next-line
const STR_REF_DISMISS = localize('paradis.createWorktree.refDismiss', "名前に使わない");
// allow-any-unicode-next-line
const STR_REF_PICK = localize('paradis.createWorktree.refPick', "こちらを使う");
// allow-any-unicode-next-line
const STR_REF_VIA_REMOTE = localize('paradis.createWorktree.refViaRemote', "SSH 先の gh で取得");
// allow-any-unicode-next-line
const STR_REF_VIA_LOCAL = localize('paradis.createWorktree.refViaLocal', "手元の gh で取得");
// allow-any-unicode-next-line
const STR_REF_FALLBACK = localize('paradis.createWorktree.refFallback', "スペース名は今までどおり指示から付けます");
// allow-any-unicode-next-line
const STR_GROUP_PULL_REQUEST = localize('paradis.createWorktree.groupPullRequest', "プルリクエスト（fork）");
// allow-any-unicode-next-line
const STR_TEMPLATES_ARIA = localize('paradis.createWorktree.templatesAria', "指示のテンプレート");
// allow-any-unicode-next-line
const STR_TEMPLATES_MENU = localize('paradis.createWorktree.templatesMenu', "テンプレート");
// allow-any-unicode-next-line
const STR_TEMPLATES_MORE = localize('paradis.createWorktree.templatesMore', "その他");
// allow-any-unicode-next-line
const STR_TEMPLATES_SAVE = localize('paradis.createWorktree.templatesSave', "今の指示をテンプレートとして保存");
// allow-any-unicode-next-line
const STR_TEMPLATES_MANAGE = localize('paradis.createWorktree.templatesManage', "テンプレートを管理…");
/** コマンドプリセットの管理を開くコマンド（paradisTerminalPresets.contribution.ts の Action2）。 */
const PARADIS_CONFIGURE_PRESETS_COMMAND_ID = 'paradis.terminal.configurePresets';
/** 指示の入力が止まってから Issue・PR を取りに行くまでの時間（q.html Q684 の D2）。 */
const REFERENCE_DEBOUNCE_MS = 500;

/** 指示に貼った Issue・PR の 1 枚のカード。 */
interface IParadisReferenceCard {
	readonly reference: IParadisGithubReference;
	readonly key: string;
	status: 'loading' | 'ok' | 'failed';
	info?: IParadisGithubReferenceInfo;
	reason?: ParadisGithubReferenceFailure;
	via?: 'local' | 'remote';
	/** 「名前に使わない」で閉じた。 */
	dismissed: boolean;
	/** この Issue・PR が、選んだリポジトリ（origin）のものか。確かめる前は undefined。 */
	sameRepository?: boolean;
	/** 元のブランチが origin にもローカルにも見つからなかった。 */
	branchMissing?: boolean;
}

/** 前回選択したエージェント id の保存キー（StorageScope.PROFILE）。 */
const STORAGE_KEY_LAST_AGENT = 'paradis.workspaceSwitch.lastSelectedAgent';
/** エージェントごとのモデル/エフォート/権限の前回選択の保存キー（タブの「＋」のランチャーと共有）。 */
const STORAGE_KEY_AGENT_OPTIONS = PARADIS_AGENT_LAUNCH_OPTIONS_STORAGE_KEY;
/** setup スクリプトをOFFにしたリポジトリ id 一覧の保存キー（StorageScope.PROFILE）。 */
const STORAGE_KEY_SETUP_DISABLED = 'paradis.workspaceSwitch.setupDisabledRepositories';

/** 下書きを持つリポジトリの数（超えたら古いものから捨てる）。画像を写さずに持つので少なくする。 */
const DRAFT_LIMIT = 5;

/**
 * 背景・Esc・閉じる・別のモーダルで閉じた「新しいスペース」の書きかけ（リポジトリの id → 中身）。同じリポジトリで開き直すと戻す。
 * このウィンドウを開いている間だけ持つ。画像（1 枚 10 MB まで）は JSON に写さず、添えたときの物をそのまま持つ
 * （ParadisModalDrafts は値を JSON で写すので使わない）。「キャンセル」と「作成」で捨てる。
 */
const paradisCreateWorktreeDrafts = new Map<string, IParadisHeadlessWorktreeRequest>();

function paradisKeepCreateWorktreeDraft(draft: IParadisHeadlessWorktreeRequest): void {
	paradisCreateWorktreeDrafts.delete(draft.repositoryId);
	paradisCreateWorktreeDrafts.set(draft.repositoryId, draft);
	while (paradisCreateWorktreeDrafts.size > DRAFT_LIMIT) {
		const oldest = paradisCreateWorktreeDrafts.keys().next().value;
		if (oldest === undefined) {
			break;
		}
		paradisCreateWorktreeDrafts.delete(oldest);
	}
}

function paradisTakeCreateWorktreeDraft(repositoryId: string | undefined): IParadisHeadlessWorktreeRequest | undefined {
	if (repositoryId === undefined) {
		return undefined;
	}
	const draft = paradisCreateWorktreeDrafts.get(repositoryId);
	paradisCreateWorktreeDrafts.delete(repositoryId);
	return draft;
}
/** コマンドプレビューに埋め込むプロンプトの省略表示長。 */
const PREVIEW_PROMPT_MAX_LENGTH = 40;

/**
 * 一覧のセクションの「+」が渡す、リポジトリとセクションだけの入力値か。作成に失敗した後の再表示（入力値の全部を持つ）と違い、
 * 書きかけの下書きがあればそれを戻し、セクションだけを押した「+」のものに替える。
 */
function paradisIsSectionOnlyPrefill(prefill: IParadisHeadlessWorktreeRequest): boolean {
	return Object.keys(prefill).every(key => key === 'repositoryId' || key === 'sectionId');
}

/**
 * ダイアログを開くときのフォームの中身を決める。
 * - 再表示（入力値の全部を持つ prefill）: その中身。下書きは見ない
 * - セクションの「+」（リポジトリとセクションだけの prefill）: 下書きがあればそれを戻し、セクションは押した「+」のものにする
 * - それ以外: 下書きがあればそれ（セクションも下書きのまま）
 */
export function paradisResolveCreateWorktreeForm(prefill: IParadisHeadlessWorktreeRequest | undefined, takeDraft: () => IParadisHeadlessWorktreeRequest | undefined): { readonly form: IParadisHeadlessWorktreeRequest | undefined; readonly restored: boolean } {
	if (prefill && !paradisIsSectionOnlyPrefill(prefill)) {
		return { form: prefill, restored: false };
	}
	const draft = takeDraft();
	if (!prefill) {
		return { form: draft, restored: draft !== undefined };
	}
	if (!draft) {
		return { form: prefill, restored: false };
	}
	const { sectionId: _draftSectionId, ...rest } = draft;
	return { form: prefill.sectionId !== undefined ? { ...rest, sectionId: prefill.sectionId } : rest, restored: true };
}

/** ダイアログがテンプレートを読む・作る・管理を開く口（プリセットの service はダイアログの外で包む）。 */
export interface IParadisPromptTemplateSource {
	readonly onDidChange: Event<void>;
	/** そのリポジトリで使えるテンプレート（リポジトリの絞り込みと `.paracode.json` はそのリポジトリで読む）。 */
	list(repositoryUri: URI): Promise<readonly IParadisPromptTemplate[]>;
	/** 今の指示を、自分だけのテンプレートとして足す。 */
	save(name: string, prompt: string): Promise<void>;
	/** テンプレートを直す・消す画面（コマンドプリセットの管理）を開く。 */
	manage(): void;
	/** 「その他」のメニューを出す（ダイアログの上に重なるメニュー）。 */
	showMenu(anchor: HTMLElement, actions: readonly IAction[]): void;
}


/**
 * 指示のテンプレートの読み書きを、コマンドプリセットの「エージェント向けプロンプト」で包む（q.html Q691）。
 * 新しい保存先を作らず、作る・直す・消すは既存のコマンドプリセットの管理に任せる。
 */
function paradisPromptTemplateSource(accessor: ServicesAccessor): IParadisPromptTemplateSource {
	const presetService = accessor.get(IParadisPresetService);
	const commandService = accessor.get(ICommandService);
	const contextMenuService = accessor.get(IContextMenuService);
	return {
		onDidChange: presetService.onDidChangePresets,
		list: async repositoryUri => (await presetService.getPresetsForFolder(repositoryUri))
			// 接続先が違うものは、ターミナルの右クリックと同じく出さない
			.filter(preset => paradisPresetAction(preset) === 'agent-prompt' && !preset.envInactive && typeof preset.prompt === 'string' && preset.prompt.trim().length > 0)
			.map(preset => ({ key: preset.key, name: preset.name, prompt: preset.prompt! })),
		// 自分だけのものとして足す。タブバーのボタンには出さない（ダイアログのためのテンプレートなので）
		save: (name, prompt) => presetService.savePreset({ name, action: 'agent-prompt', prompt, pinned: false }, 'user'),
		manage: () => { void commandService.executeCommand(PARADIS_CONFIGURE_PRESETS_COMMAND_ID); },
		showMenu: (anchor, actions) => contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions }),
	};
}

export function openParadisCreateWorktreeDialog(accessor: ServicesAccessor, preselectedRepositoryId?: string, prefill?: IParadisHeadlessWorktreeRequest): void {
	const dialog = new ParadisCreateWorktreeDialog(
		accessor.get(ILayoutService),
		// git を動かすマシンはリポジトリごとに違いうるので、選択が変わるたびに引き直せるよう
		// チャネルそのものではなく解決関数を渡す
		paradisWorktreeGitHostResolver(accessor),
		accessor.get(IParadisWorkspaceSwitchService),
		accessor.get(IParadisWorktreeService),
		accessor.get(IConfigurationService),
		accessor.get(IFileService),
		accessor.get(ILogService),
		accessor.get(IStorageService),
		accessor.get(IParadisWorktreeCreateQueueService),
		accessor.get(IParadisAgentModelCatalogService),
		accessor.get(IContextViewService),
		accessor.get(IHoverService),
		preselectedRepositoryId,
		prefill,
		// fetch は refs を書き換えるので、作成と同じく別のマシンへ流さない解決関数で動かす
		paradisWorktreeGitWriteHostResolver(accessor),
		paradisGithubReferenceResolver(accessor),
		accessor.get(IParadisSpaceSectionsService),
		paradisPromptTemplateSource(accessor),
	);
	// ダイアログは自身の close で自己 dispose する
	void dialog;
}

export class ParadisCreateWorktreeDialog extends Disposable {

	/** 指示の欄の見出しの id を、開いたダイアログごとに分ける。 */
	private static _nextId = 1;

	private readonly _backdrop: HTMLElement;
	private readonly _dialog: HTMLElement;

	private _nameInput!: HTMLInputElement;
	private _branchInput!: HTMLInputElement;
	private _promptInput!: HTMLTextAreaElement;
	private _imageComposer!: ParadisWorktreeImageComposer;
	private _agentSeg!: HTMLElement;
	private _agentOptionsEl!: HTMLElement;
	private _modelGroup!: HTMLElement;
	private _modelSelect!: ParadisSelect;
	private _effortGroup!: HTMLElement;
	private _effortSelect!: ParadisSelect;
	private _permissionRow!: HTMLElement;
	private _permissionSeg!: HTMLElement;
	private _permissionHint!: HTMLElement;
	private _cmdPreview!: HTMLElement;
	private _setupRow!: HTMLElement;
	private _setupCheckbox!: ParadisSwitch;
	private _setupScriptEl!: HTMLElement;
	private _repoSelect!: ParadisSelect;
	/** 詳細オプションの「セクション」の行（セクションが 0 個のリポジトリでは隠す）。値の空文字はセクションなし */
	private _sectionRow!: HTMLElement;
	private _sectionSelect!: ParadisSelect;
	private _branchSelect!: ParadisSelect;
	private _pathPreview!: HTMLElement;
	private _errorEl!: HTMLElement;
	private _subtitleEl!: HTMLElement;
	private _promptHelpEl!: HTMLElement;
	private _createBtn!: ParadisButton;
	/** 「キャンセル」「作成」で閉じるとき true（書きかけを下書きに残さない）。 */
	private _discardDraft = false;

	private _branches: IParadisGitBranches | undefined;
	/** エージェントセグメントのリスナー（フォーム再構築のたびに作り直すため個別管理）。 */
	private readonly _agentListeners = this._register(new DisposableStore());
	/** 選択中のエージェント id（'none' = 実行しない）。 */
	private _selectedAgentId: string = 'none';
	/** 今並べているエージェント定義が設定で固定されたものか（変わったら権限まで組み直す）。 */
	private _agentsFixedBySettings = false;
	/** エージェントセグメントのボタン（描画順は _agents + 'none'）。 */
	private _agentButtons: { id: string; button: HTMLButtonElement }[] = [];
	/** 権限セグメントボタンのリスナー（エージェント切り替えのたびに作り直すため個別管理）。 */
	private readonly _permissionListeners = this._register(new DisposableStore());
	private _permissionButtons: HTMLButtonElement[] = [];
	private _selectedPermissionId: string | undefined;
	/** 選択中リポジトリの setup スクリプト（未定義なら setup 行を非表示）。 */
	private _setupScript: string | undefined;
	/** 再表示（prefill）時にブランチ一覧ロード後へ引き継ぐベースブランチ。 */
	private _pendingBaseRef: string | undefined;

	// --- 「既存のブランチ」（q.html Q605 案 A） ---
	private _mode: 'new' | 'existing' = 'new';
	private _modeSeg!: ParadisSegmented<'new' | 'existing'>;
	private _existingField!: HTMLElement;
	private _branchCombo!: ParadisComboBox;
	private _fetchStatusEl!: HTMLElement;
	private _fetchStatusIcon!: HTMLElement;
	private _fetchStatusText!: HTMLElement;
	private _fetchRetry!: ParadisButton;
	private _branchNoteEl!: HTMLElement;
	private _branchNameField!: HTMLElement;
	private _baseBranchRow!: HTMLElement;
	/** 選んだリポジトリの候補（fetch の前は手元の refs から）。 */
	private _candidates: IParadisBranchCandidates | undefined;
	/** 候補を読んだリポジトリ。違うリポジトリの遅い応答を捨てるため。 */
	private _candidatesRepoId: string | undefined;
	private _fetchState: 'idle' | 'loading' | 'done' | 'failed' = 'idle';
	/** fetch を済ませた（または走らせている）リポジトリ。切り替えの連打で fetch を重ねない。 */
	private _fetchRepoId: string | undefined;
	/** 選んだ既存のブランチ。 */
	private _choice: { readonly source: ParadisExistingBranchSource; readonly name: string; /** fork から来た PR（作るときに取得する）。 */ readonly pullRequestNumber?: number } | undefined;
	/** 選んだブランチの今の状態と、どう開くか（確かめている間は undefined）。 */
	private _choiceState: IParadisExistingBranchState | undefined;
	private _plan: ParadisExistingBranchPlan | undefined;
	/** 選んだブランチの状態の読み込みの番号（遅い応答を捨てる）。 */
	private _inspectToken = 0;
	/** 「origin に合わせる」を利用者が切り替えた値（undefined なら判定ごとの既定）。 */
	private _syncChoice: boolean | undefined;
	/** 次に描くチェックへフォーカスを移すか（チェックを切り替えて描き直したとき）。 */
	private _focusSyncCheck = false;
	/** 注意の中のチェック（描き直すたびに作り直す）。 */
	private readonly _noteStore = this._register(new DisposableStore());

	// --- 指示に貼った Issue・PR（q.html Q684 案 A） ---
	private _refSlot!: HTMLElement;
	/** カードのボタン・ホバー（描き直すたびに作り直す）。 */
	private readonly _refStore = this._register(new DisposableStore());
	/** カードのボタン（`種類:カードのキー` → 要素）。描き直した後に、同じボタンへフォーカスを戻すため。 */
	private readonly _refActions = new Map<string, HTMLElement>();
	private readonly _refScheduler = this._register(new RunOnceScheduler(() => this._syncReferences(), REFERENCE_DEBOUNCE_MS));
	/** 指示に出てきた順のカード（3 枚まで）。 */
	private _refs: IParadisReferenceCard[] = [];
	/** 「こちらを使う」で選んだカード（無ければ閉じていない先頭）。 */
	private _refPick: string | undefined;
	/** 再表示のとき、最初に拾ったカードを閉じた状態で出すか（閉じたまま作成に失敗した）。 */
	private _refDismissRestored = false;
	/** 利用者がモードを切り替えた・ブランチを選んだ（以後、元のブランチへ自動では切り替えない）。 */
	private _modeTouched = false;
	/** 元のブランチ（PR の元のブランチ・Issue に紐づいたブランチ）を自動で当てたカード。 */
	private _refBranchKey: string | undefined;
	/** 一覧に出るのを待っている元のブランチ。 */
	private _pendingRefBranch: { readonly key: string; readonly name: string } | undefined;
	/** fork から来た PR を開くローカルブランチ（一覧に専用の組で出す）。 */
	private _refPullRequestBranch: { readonly name: string; readonly number: number } | undefined;
	/** 選んだリポジトリの origin（github.com の `owner/repo`）。 */
	private _originRepository: { readonly repositoryId: string; readonly value: Promise<string | undefined> } | undefined;
	/** 見出しの右に並べる指示のテンプレート（選んでいるリポジトリで読んだもの）。 */
	private _templates: readonly IParadisPromptTemplate[] = [];
	private _templatesEl: HTMLElement | undefined;
	/** 並べたチップ（入らないものは hidden にして「その他」に回す）と「その他」のボタン。 */
	private _templateChips: { readonly template: IParadisPromptTemplate; readonly element: HTMLElement }[] = [];
	private _templateMore: HTMLElement | undefined;
	private readonly _templateStore = this._register(new DisposableStore());
	/** テンプレートの読み込みの番号（リポジトリを選び直したとき、古い答えで上書きしない）。 */
	private _templatesRequest = 0;
	/** 指示の欄に一度でも触ったか（触っていなければテンプレートは末尾へ足す）。 */
	private _promptTouched = false;

	constructor(
		layoutService: ILayoutService,
		private readonly resolveGitHost: (resource: URI) => IParadisWorktreeGitHost,
		private readonly switchService: IParadisWorkspaceSwitchService,
		private readonly worktreeService: IParadisWorktreeService,
		private readonly configurationService: IConfigurationService,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
		private readonly storageService: IStorageService,
		private readonly createQueueService: IParadisWorktreeCreateQueueService,
		private readonly modelCatalogService: IParadisAgentModelCatalogService,
		private readonly contextViewService: IContextViewService,
		private readonly hoverService: IHoverService,
		preselectedRepositoryId: string | undefined,
		prefill: IParadisHeadlessWorktreeRequest | undefined,
		/** fetch（refs を書く）に使う解決関数。省くと読み取りと同じものを使う。 */
		private readonly resolveGitWriteHost: (resource: URI) => IParadisWorktreeGitHost | undefined = resolveGitHost,
		/** 指示に貼った Issue・PR を取る関数。省くとカードも候補も出さない。 */
		private readonly lookupReference?: ParadisGithubReferenceResolver,
		/** スペースのセクションの一覧。省くと「セクション」の欄を出さない。 */
		private readonly spaceSections?: Pick<IParadisSpaceSectionsService, 'sectionsOf'>,
		/** 指示のテンプレート（q.html Q691）。省くと見出しの右のチップを出さない。 */
		private readonly promptTemplates?: IParadisPromptTemplateSource,
	) {
		super();

		this._backdrop = $(`.paradis-create-worktree-backdrop.${PARADIS_MODAL_BACKDROP_CLASS}`);
		// UI キットの段 3 の M（スペースの詳細と同じ並び: 見出しの帯・欄・1 行の説明・下の帯）。.pcw-d の中だけに効かせる
		this._dialog = $('.paradis-create-worktree-dialog.pcw-d');
		this._dialog.classList.add(...paradisModalClasses(ParadisModalSize.Medium));
		this._dialog.tabIndex = -1;
		this._dialog.setAttribute('role', 'dialog');
		this._dialog.setAttribute('aria-modal', 'true');
		this._backdrop.appendChild(this._dialog);

		this._register(dom.addDisposableListener(this._backdrop, 'mousedown', e => {
			if (e.target === this._backdrop) {
				this.dispose();
			}
		}));
		this._register(dom.addDisposableListener(this._backdrop, 'keydown', e => {
			// 日本語入力の変換中の Enter は変換の確定なので、作らない
			if (e.isComposing || e.keyCode === 229) {
				return;
			}
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				this._doCreate();
			}
		}));

		layoutService.activeContainer.appendChild(this._backdrop);
		// 中の欄へフォーカスを移す前に作る（開く前の場所を覚えて、閉じたらそこへ戻す）。Esc は重なった中の一番上だけが受ける
		this._register(new ParadisModalFocus({ backdrop: this._backdrop, modal: this._dialog, onEscape: () => this._onEscape(), close: () => this.dispose() }));
		// 書きかけを残して閉じたリポジトリなら、その中身で開く（作成に失敗した後の再表示は、その中身を優先する）
		// セクションの「+」から開いたときは、下書きを戻したうえで、押した「+」のセクションを選ぶ
		const repositoryId = preselectedRepositoryId ?? prefill?.repositoryId;
		const { form, restored } = paradisResolveCreateWorktreeForm(prefill, () => paradisTakeCreateWorktreeDraft(repositoryId ?? this.switchService.activeRepository?.id));
		this._renderForm(repositoryId ?? form?.repositoryId, form, restored);
		// インストール済み CLI のモデル候補を取り直し、届いたら選択を保ったまま並べ直す
		this._register(this.modelCatalogService.onDidChange(() => this._onAgentTemplatesChanged()));
		this.modelCatalogService.refresh();
		if (this.promptTemplates) {
			this._register(this.promptTemplates.onDidChange(() => void this._loadPromptTemplates()));
			// 窓の幅で入るチップの数が変わる
			this._register(dom.addDisposableListener(dom.getWindow(this._dialog), 'resize', () => this._fitPromptTemplates()));
		}
	}

	override dispose(): void {
		if (!this._store.isDisposed) {
			this._keepDraft();
		}
		this._backdrop.remove();
		super.dispose();
	}

	/** Esc: 既存のブランチの一覧を開いていればそれだけを閉じる。 */
	private _onEscape(): void {
		if (this._branchCombo?.isOpen) {
			this._branchCombo.close();
			return;
		}
		this.dispose();
	}

	/** 「キャンセル」「作成」以外で閉じるとき、書きかけをリポジトリごとの下書きに残す。何も書いていなければ残さない。 */
	private _keepDraft(): void {
		const repositoryId = this._repoSelect?.value;
		if (this._discardDraft || !this._imageComposer || !repositoryId) {
			return;
		}
		const prompt = this._promptInput.value;
		const images = this._imageComposer.images;
		const name = this._nameInput.value;
		const branch = this._branchInput.value;
		const choice = this._mode === 'existing' ? this._choice : undefined;
		if (!prompt.trim() && images.length === 0 && !name.trim() && !branch.trim() && !choice) {
			return;
		}
		paradisKeepCreateWorktreeDraft({
			repositoryId,
			name,
			branch,
			// ベースブランチは下書きに残さない（開き直すと、そのリポジトリの既定のブランチに戻す）
			prompt,
			agentId: this._selectedAgentId,
			...this._currentLaunchOptions(),
			...(this._setupScript ? { runSetup: this._setupCheckbox.checked } : {}),
			// 「origin に合わせる」を選んでいたら、それも写す（再表示は sync の有無で選んだかを戻す）
			...(choice ? { existingBranch: this._existingBranchChoice() ?? { branch: choice.name, source: choice.source } } : {}),
			...(images.length > 0 ? { images } : {}),
			...this._sectionForRequest(),
		});
	}

	/** キューと下書きへ渡すセクション（セクションなしなら何も足さない）。 */
	private _sectionForRequest(): { readonly sectionId?: string } {
		const section = this._selectedSection();
		return section ? { sectionId: section.id } : {};
	}

	/** 「キャンセル」「作成」で閉じる。書きかけを下書きに残さず、残っていたものも捨てる。 */
	private _close(discardDraft: boolean): void {
		if (discardDraft) {
			this._discardDraft = true;
			const repositoryId = this._repoSelect?.value;
			if (repositoryId) {
				paradisCreateWorktreeDrafts.delete(repositoryId);
			}
		}
		this.dispose();
	}

	private get _agents(): readonly IParadisAgentCommandTemplate[] {
		// 設定を書いていなければ、既定の定義にインストール済み CLI のモデル候補を当てはめたもの
		return this.modelCatalogService.getAgentTemplates();
	}

	private get _selectedRepository(): IParadisWorkspaceRepository | undefined {
		return this.switchService.repositories.find(repository => repository.id === this._repoSelect.value);
	}

	private get _selectedAgent(): IParadisAgentCommandTemplate | undefined {
		return this._agents.find(agent => agent.id === this._selectedAgentId);
	}

	/**
	 * エージェント選択セグメントを組み立てる。「実行しない」を末尾に置き、Claude/Codex は
	 * 実際のブランドロゴ（limitsMonitor と共通のヘルパ）、それ以外は汎用アイコンを添える。
	 */
	private _renderAgentSegment(): void {
		dom.clearNode(this._agentSeg);
		this._agentListeners.clear();
		this._agentButtons = [];
		const entries: { id: string; label: string }[] = [
			...this._agents.map(agent => ({ id: agent.id, label: agent.label ?? agent.id })),
			{ id: 'none', label: STR_AGENT_NONE },
		];
		for (const entry of entries) {
			// 見た目と読み上げは UI キットの切り替えの組（paradisSegmented.css）にそろえる（押されたボタン = aria-pressed）
			const button = dom.append(this._agentSeg, $('button.pcw-d-agent-btn.paradis-focus-ring-inset')) as HTMLButtonElement;
			button.type = 'button';
			const icon = dom.append(button, $('span.pcw-d-agent-icon'));
			const logo = paradisAgentLogoForId(entry.id);
			if (logo) {
				icon.classList.add(logo);
				appendParadisAgentLogoSvg(icon, logo);
			} else {
				dom.append(icon, $(entry.id === 'none' ? 'span.codicon.codicon-circle-slash' : 'span.codicon.codicon-robot'));
			}
			dom.append(button, $('span')).textContent = entry.label;
			this._agentButtons.push({ id: entry.id, button });
			this._agentListeners.add(dom.addDisposableListener(button, 'click', () => this._selectAgent(entry.id)));
		}
		this._updateAgentSegmentState();
	}

	private _updateAgentSegmentState(): void {
		for (const entry of this._agentButtons) {
			const active = entry.id === this._selectedAgentId;
			entry.button.classList.toggle('active', active);
			entry.button.setAttribute('aria-pressed', String(active));
		}
	}

	private _selectAgent(agentId: string): void {
		if (this._selectedAgentId === agentId) {
			return;
		}
		this._selectedAgentId = agentId;
		this._updateAgentSegmentState();
		this._onAgentChanged(undefined);
	}

	private _renderForm(preselectedRepositoryId: string | undefined, prefill: IParadisHeadlessWorktreeRequest | undefined, restored: boolean): void {
		dom.clearNode(this._dialog);
		const id = ParadisCreateWorktreeDialog._nextId++;

		// スペースの詳細（paradisSpaceDetailsDialog.ts）と同じ並び: 見出しの帯（閉じるはキットのアイコンのボタン）・本文・下の帯
		const head = renderParadisModalHead(this._dialog, STR_TITLE);
		head.title.id = `paradis-create-worktree-title-${id}`;
		this._dialog.setAttribute('aria-labelledby', head.title.id);
		const closeBtn = this._register(new ParadisButton(head.actions, { kind: 'icon', icon: Codicon.close, ariaLabel: STR_CLOSE, title: STR_CLOSE }));
		this._register(closeBtn.onDidClick(() => this.dispose()));

		const body = dom.append(this._dialog, $(`.${PARADIS_MODAL_BODY_CLASS}`));
		if (restored) {
			dom.append(body, $('p.pcw-d-restored')).textContent = PARADIS_MODAL_DRAFT_RESTORED;
		}
		// どのリポジトリのどこから作るか（リポジトリとベースブランチは詳細オプションで変えられる）
		this._subtitleEl = dom.append(body, $('p.pcw-d-subtitle'));

		// 新しいブランチを切るか、既存のブランチ（ローカル・origin）をそのまま開くか
		const modeRow = dom.append(body, $('.pcw-d-field.pcw-d-mode'));
		dom.append(modeRow, $('span')).textContent = STR_MODE_ARIA;
		this._modeSeg = this._register(new ParadisSegmented<'new' | 'existing'>(modeRow, {
			items: [{ value: 'new', label: STR_MODE_NEW }, { value: 'existing', label: STR_MODE_EXISTING }],
			value: 'new',
			ariaLabel: STR_MODE_ARIA,
		}));
		this._register(this._modeSeg.onDidChange(mode => {
			this._modeTouched = true;
			this._setMode(mode, true);
		}));

		// 既存のブランチの欄。どれを開くかが一番の決めごとになるので、DOM の順でも指示より前に置く（Tab の順と見た目をそろえる）
		// 見出しは真上の「ブランチ」と同じなので、この欄には出さない（読み上げの名前は一覧の欄が持つ）
		this._existingField = dom.append(body, $('.pcw-d-field.pcw-d-existing.hidden'));
		this._branchCombo = this._register(new ParadisComboBox(this._existingField, this.contextViewService, {
			ariaLabel: STR_EXISTING_FIELD,
			placeholder: STR_EXISTING_PLACEHOLDER,
			icon: Codicon.gitBranch,
			emptyLabel: STR_EXISTING_EMPTY,
			footer: STR_EXISTING_FOOTER,
		}));
		this._register(this._branchCombo.onDidSelect(item => this._onBranchChosen(item)));
		this._register(this._branchCombo.onDidRunNoticeAction(() => this._fetchOrigin(true)));
		this._fetchStatusEl = dom.append(this._existingField, $('.pcw-d-fetch-status'));
		this._fetchStatusIcon = dom.append(this._fetchStatusEl, $('span'));
		this._fetchStatusIcon.setAttribute('aria-hidden', 'true');
		this._fetchStatusText = dom.append(this._fetchStatusEl, $('span.pcw-d-fetch-text'));
		this._fetchStatusText.setAttribute('role', 'status');
		this._fetchRetry = this._register(new ParadisButton(this._fetchStatusEl, { kind: 'ghost', small: true, label: STR_RETRY }));
		this._register(this._fetchRetry.onDidClick(() => this._fetchOrigin(true)));
		this._branchNoteEl = dom.append(this._existingField, $('.pcw-d-branch-note.hidden'));

		// 自然言語プロンプト。ここが一番よく書かれる欄なので最上段に置く
		// allow-any-unicode-next-line
		// フィールドの箱そのものを label にして、見出しと入力を暗黙に関連付ける
		// (placeholder を短くしたので、支援技術に読ませる名前はここにしか無い)
		// 画像を添えられるよう、指示の欄・サムネイル・クリップを 1 つの枠にまとめる（Q615 の案 B）。枠の中にボタンがあるので
		// 箱を label で包まず、見出しの label の `for` で欄を指す（見出しを押すと欄へ移る）
		const promptField = dom.append(body, $('.pcw-d-field'));
		// 見出しの右に指示のテンプレートのチップを並べる（q.html Q691）。テンプレートを渡されていなければ今までどおり見出しだけ
		const promptHead = this.promptTemplates ? dom.append(promptField, $('.pcw-d-prompt-head')) : promptField;
		const promptLabel = dom.append(promptHead, $('label')) as HTMLLabelElement;
		if (this.promptTemplates) {
			this._templatesEl = dom.append(promptHead, $('.pcw-d-templates'));
			this._templatesEl.setAttribute('role', 'group');
			this._templatesEl.setAttribute('aria-label', STR_TEMPLATES_ARIA);
		}
		promptLabel.htmlFor = `paradis-create-worktree-prompt-${id}`;
		promptLabel.textContent = STR_PROMPT_FIELD;
		this._imageComposer = this._register(new ParadisWorktreeImageComposer(promptField, {
			inputId: promptLabel.htmlFor,
			placeholder: STR_PROMPT_PLACEHOLDER,
			images: prefill?.images,
			hoverService: this.hoverService,
		}));
		this._promptHelpEl = dom.append(promptField, $('.pcw-d-help'));
		this._promptHelpEl.textContent = STR_PROMPT_HELP;
		// 指示に貼った Issue・PR のカード（何を取ってきたか・名前に使うか）。指示のすぐ下に置く
		this._refSlot = dom.append(promptField, $('.pcw-d-refs'));
		this._refSlot.setAttribute('role', 'group');
		this._refSlot.setAttribute('aria-label', STR_REFS_ARIA);
		this._promptInput = this._imageComposer.textarea;
		this._promptTouched = false;
		this._register(dom.addDisposableListener(this._promptInput, 'focus', () => { this._promptTouched = true; }));
		this._register(this._imageComposer.onDidChange(() => {
			this._updateCommandPreview();
			this._updateCreateEnabled();
		}));

		// スペース名 + ブランチ名
		const nameRow = dom.append(body, $('.pcw-d-two'));
		const nameField = dom.append(nameRow, $('label.pcw-d-field'));
		dom.append(nameField, $('span')).textContent = STR_NAME_FIELD;
		this._nameInput = dom.append(nameField, $('input.pcw-d-input.pcw-name')) as HTMLInputElement;
		this._nameInput.type = 'text';
		this._nameInput.placeholder = STR_NAME_PLACEHOLDER;
		const branchField = dom.append(nameRow, $('label.pcw-d-field'));
		this._branchNameField = branchField;
		dom.append(branchField, $('span')).textContent = STR_BRANCH_FIELD;
		this._branchInput = dom.append(branchField, $('input.pcw-d-input.pcw-branch')) as HTMLInputElement;
		this._branchInput.type = 'text';
		this._branchInput.placeholder = STR_BRANCH_PLACEHOLDER;
		this._branchInput.spellcheck = false;

		// エージェント選択（セグメント）＋その詳細オプション
		const agentBlock = dom.append(body, $('.pcw-d-field.pcw-d-agent-block'));
		dom.append(agentBlock, $('span')).textContent = STR_AGENT_LABEL;
		this._agentSeg = dom.append(agentBlock, $('.pcw-d-agent-seg.paradis-seg'));
		this._agentSeg.setAttribute('role', 'group');
		this._agentSeg.setAttribute('aria-label', STR_AGENT_LABEL);
		// 開いたときの選択は、再表示(prefill) > 設定で固定した既定 > 前回選んだもの、の順で決める。
		// 設定が空なら従来どおり前回選択を覚えて使う。いずれも現在の選択肢に無い場合
		// （設定から削除された等）は「実行しない」にする
		const configuredDefault = (this.configurationService.getValue<string>('paradis.workspaceSwitch.defaultAgent') ?? '').trim();
		const lastAgentId = prefill?.agentId
			?? (configuredDefault.length > 0 ? configuredDefault : undefined)
			?? this.storageService.get(STORAGE_KEY_LAST_AGENT, StorageScope.PROFILE);
		this._selectedAgentId = lastAgentId && (lastAgentId === 'none' || this._agents.some(agent => agent.id === lastAgentId))
			? lastAgentId
			: 'none';
		this._agentsFixedBySettings = this.modelCatalogService.isFixedBySettings();
		this._renderAgentSegment();
		// 一覧が設定で固定されているときは、その旨と「既定に戻す」を出す（settings.json を開くときはこのダイアログを閉じる）
		this._register(paradisAppendAgentListLockNotice(agentBlock, this.modelCatalogService, () => this.dispose()));

		// エージェント詳細オプション（モデル/エフォート/権限＋コマンドプレビュー）。
		// 「実行しない」選択時は囲みごと非表示にする
		this._agentOptionsEl = dom.append(agentBlock, $('.pcw-agent-options'));
		const optionRow = dom.append(this._agentOptionsEl, $('.pcw-d-agent-sub'));
		this._modelGroup = dom.append(optionRow, $('label.pcw-d-sub-field'));
		dom.append(this._modelGroup, $('span.pcw-d-sub-label')).textContent = STR_MODEL_LABEL;
		this._modelSelect = this._register(new ParadisSelect(this._modelGroup, this.contextViewService, this.configurationService, [], undefined, { ariaLabel: STR_MODEL_LABEL, className: 'pcw-d-sub-select' }));
		this._effortGroup = dom.append(optionRow, $('label.pcw-d-sub-field'));
		dom.append(this._effortGroup, $('span.pcw-d-sub-label')).textContent = STR_EFFORT_LABEL;
		this._effortSelect = this._register(new ParadisSelect(this._effortGroup, this.contextViewService, this.configurationService, [], undefined, { ariaLabel: STR_EFFORT_LABEL, className: 'pcw-d-sub-select' }));
		this._permissionRow = dom.append(this._agentOptionsEl, $('.pcw-d-perm-line'));
		this._permissionSeg = dom.append(this._permissionRow, $('.pcw-seg'));
		this._permissionSeg.setAttribute('role', 'radiogroup');
		this._permissionSeg.setAttribute('aria-label', STR_PERMISSION_ARIA);
		this._permissionHint = dom.append(this._permissionRow, $('span.pcw-perm-hint'));
		this._cmdPreview = dom.append(this._agentOptionsEl, $('.pcw-cmd-preview'));

		// 詳細オプション（リポジトリ / ベースブランチ / setup）は折りたたみに入れる。
		// 既定のリポジトリと HEAD で作ることがほとんどなので、開くのは変えたいときだけでよい
		const advanced = dom.append(body, $('details.pcw-d-adv')) as HTMLDetailsElement;
		dom.append(advanced, $('summary')).textContent = STR_ADVANCED;
		const advGrid = dom.append(advanced, $('.pcw-d-adv-grid'));

		const repoRow = dom.append(advGrid, $('label.pcw-d-adv-row'));
		dom.append(repoRow, $('span.pcw-d-adv-label')).textContent = STR_BASE_REPO_LABEL;
		// 一覧に無いリポジトリ（閉じたものなど）は選ばず、先頭にする
		const initialRepoId = preselectedRepositoryId ?? this.switchService.activeRepository?.id;
		const repositoryOptions = this.switchService.repositories.map(repository => ({ value: repository.id, label: repository.name }));
		this._repoSelect = this._register(new ParadisSelect(repoRow, this.contextViewService, this.configurationService,
			repositoryOptions,
			repositoryOptions.some(option => option.value === initialRepoId) ? initialRepoId : undefined, { ariaLabel: STR_BASE_REPO_LABEL, className: 'pcw-d-adv-select' }));

		// スペースのセクション（リポジトリを選び直すと候補が入れ替わるので、リポジトリのすぐ下に置く）
		this._sectionRow = dom.append(advGrid, $('label.pcw-d-adv-row.pcw-section-row'));
		dom.append(this._sectionRow, $('span.pcw-d-adv-label')).textContent = STR_SECTION_LABEL;
		this._sectionSelect = this._register(new ParadisSelect(this._sectionRow, this.contextViewService, this.configurationService, [], undefined, { ariaLabel: STR_SECTION_LABEL, className: 'pcw-d-adv-select' }));
		this._register(this._sectionSelect.onDidChange(() => this._updateSubtitle()));

		const branchRow = dom.append(advGrid, $('label.pcw-d-adv-row'));
		this._baseBranchRow = branchRow;
		dom.append(branchRow, $('span.pcw-d-adv-label')).textContent = STR_BASE_BRANCH_LABEL;
		this._branchSelect = this._register(new ParadisSelect(branchRow, this.contextViewService, this.configurationService, [], undefined, { ariaLabel: STR_BASE_BRANCH_LABEL, className: 'pcw-d-adv-select pcw-branch-select' }));

		// setup スクリプトの実行トグル（リポジトリに setupScript がある場合のみ表示）
		this._setupRow = dom.append(advGrid, $('.pcw-d-adv-row.pcw-setup-row'));
		this._setupRow.classList.add('hidden');
		dom.append(this._setupRow, $('span.pcw-d-adv-label')).textContent = STR_SETUP_LABEL;
		const setupLabel = dom.append(this._setupRow, $('label.pcw-setup-label'));
		// オン/オフは共通のスイッチ（paradisSwitch.ts）。<label> で包むので、文言を押しても切り替わる
		this._setupCheckbox = this._register(new ParadisSwitch(setupLabel, { checked: true }));
		dom.append(setupLabel, $('span')).textContent = STR_RUN_SETUP;
		this._setupScriptEl = dom.append(this._setupRow, $('span.pcw-setup-script'));
		// 狭い窓では省略記号で切れるので、全体はポインタを重ねたときに出す
		this._register(this.hoverService.setupDelayedHover(this._setupScriptEl, () => ({ content: this._setupScript ?? '' })));

		this._errorEl = dom.append(body, $('.pcw-error'));
		this._errorEl.setAttribute('role', 'alert');

		const footer = dom.append(this._dialog, $(`.${PARADIS_MODAL_FOOT_CLASS}`));
		// 作成先パスのプレビューは下の帯の左端に置く（決め手にはならないが常に見えていてほしい情報）
		this._pathPreview = dom.append(footer, $('.pcw-path-preview'));
		const cancelBtn = this._register(new ParadisButton(footer, { kind: 'secondary', label: STR_CANCEL }));
		this._register(cancelBtn.onDidClick(() => this._close(true)));
		this._createBtn = this._register(new ParadisButton(footer, { kind: 'primary', label: STR_CREATE }));
		this._createBtn.element.classList.add('pcw-create');
		this._register(this._createBtn.onDidClick(() => this._doCreate()));

		this._register(this._repoSelect.onDidChange(() => {
			// 再表示の値は開いたときのリポジトリのもの。選び直したら、選んだリポジトリの既定のブランチにする
			this._pendingBaseRef = undefined;
			this._onRepositoryChanged();
		}));
		this._register(this._branchSelect.onDidChange(() => this._updateSubtitle()));
		this._register(dom.addDisposableListener(this._branchInput, 'input', () => this._updatePathPreview()));
		this._register(this._modelSelect.onDidChange(() => this._onModelChanged()));
		this._register(this._effortSelect.onDidChange(() => this._updateCommandPreview()));
		this._register(dom.addDisposableListener(this._promptInput, 'input', () => {
			this._updateCommandPreview();
			this._scheduleReferenceSync();
		}));
		this._register(this._setupCheckbox.onDidChange(() => {
			this._setupRow.classList.toggle('off', !this._setupCheckbox.checked);
		}));

		this._register(dom.addDisposableListener(this._nameInput, 'input', () => this._updatePathPreview()));

		// 再表示（作成失敗時の「ダイアログを再表示」）ではフォーム値を復元する
		if (prefill) {
			this._nameInput.value = prefill.name ?? '';
			this._branchInput.value = prefill.branch ?? '';
			this._promptInput.value = prefill.prompt ?? '';
			this._pendingBaseRef = prefill.baseRef;
			// 既存のブランチを選んであった再表示では、元のブランチへ自動で切り替えない
			this._modeTouched = prefill.existingBranch !== undefined;
			this._refDismissRestored = prefill.skipReference === true;
			const picked = prefill.reference ? paradisExtractGithubReferences(prefill.reference.url, 1).at(0) : undefined;
			this._refPick = picked ? paradisGithubReferenceKey(picked) : undefined;
		}

		this._onAgentChanged(prefill);
		this._onRepositoryChanged(prefill?.runSetup, prefill?.sectionId);
		// 再表示ではモードと選んだブランチも戻す（エージェントの `auto` はダイアログからは来ないので origin として扱う）
		if (prefill?.existingBranch) {
			const choice = prefill.existingBranch;
			const source: ParadisExistingBranchSource = choice.source === 'local' ? 'local' : 'origin';
			this._choice = { source, name: choice.branch, ...(choice.pullRequestNumber !== undefined ? { pullRequestNumber: choice.pullRequestNumber } : {}) };
			this._refPullRequestBranch = choice.pullRequestNumber !== undefined ? { name: choice.branch, number: choice.pullRequestNumber } : undefined;
			this._syncChoice = choice.sync !== undefined ? true : undefined;
			this._branchCombo.selected = this._comboItemFor(source, choice.branch);
			this._modeSeg.value = 'existing';
			this._setMode('existing', false);
			void this._inspectChoice();
		}
		this._promptInput.focus();
	}

	// --- エージェント詳細オプション -------------------------------------------------------------

	/** エージェントごとの前回選択（モデル/エフォート/権限）を読む。壊れた保存値は無視する。 */
	private _loadStoredAgentOptions(): Record<string, IParadisAgentLaunchOptions> {
		try {
			const raw = JSON.parse(this.storageService.get(STORAGE_KEY_AGENT_OPTIONS, StorageScope.PROFILE, '{}'));
			return raw && typeof raw === 'object' ? raw as Record<string, IParadisAgentLaunchOptions> : {};
		} catch {
			return {};
		}
	}

	/** エージェント切り替え時: モデル/エフォート/権限のUIを選択エージェントの定義で組み直す。 */
	private _onAgentChanged(prefill: IParadisHeadlessWorktreeRequest | undefined): void {
		const agent = this._selectedAgent;
		this._updateImageBlock();
		this._agentOptionsEl.classList.toggle('hidden', !agent || (!agent.models && !agent.efforts && !agent.permissions));
		if (!agent) {
			this._updateCommandPreview();
			return;
		}
		const stored: IParadisAgentLaunchOptions = prefill?.agentId === agent.id
			? { modelId: prefill.modelId, effortId: prefill.effortId, permissionId: prefill.permissionId }
			: this._loadStoredAgentOptions()[agent.id] ?? {};

		// モデル
		this._fillModelOptions(agent, stored.modelId);

		// 権限（セグメントトグル）。先頭要素を既定として選択する
		this._permissionRow.classList.toggle('hidden', !agent.permissions || agent.permissions.length === 0);
		dom.clearNode(this._permissionSeg);
		this._permissionListeners.clear();
		this._permissionButtons = [];
		this._selectedPermissionId = undefined;
		const permissions = agent.permissions ?? [];
		const initialPermissionId = stored.permissionId && permissions.some(permission => permission.id === stored.permissionId)
			? stored.permissionId
			: permissions[0]?.id;
		for (const permission of permissions) {
			const button = dom.append(this._permissionSeg, $('button.pcw-seg-btn')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('role', 'radio');
			button.textContent = permission.label;
			button.classList.toggle('pcw-seg-danger', !!permission.danger);
			this._permissionButtons.push(button);
			this._permissionListeners.add(dom.addDisposableListener(button, 'click', () => this._selectPermission(permission.id)));
		}
		if (initialPermissionId !== undefined) {
			this._selectPermission(initialPermissionId);
		}

		// エフォートはモデル選択に依存するため最後に組み立てる（保存値の復元込み）
		this._rebuildEffortOptions(stored.effortId);
		this._updateCommandPreview();
	}

	/** モデルの選択肢を並べる。`preferredModelId` が候補にあればそれを選ぶ（無ければ「既定」）。 */
	private _fillModelOptions(agent: IParadisAgentCommandTemplate, preferredModelId: string | undefined): void {
		this._syncModelOptions(agent);
		this._modelSelect.value = preferredModelId && agent.models?.some(model => model.id === preferredModelId) ? preferredModelId : '';
	}

	/** モデルの選択肢を選択中エージェントの候補に揃える（差分だけ入れ替える）。何か変えたら true。 */
	private _syncModelOptions(agent: IParadisAgentCommandTemplate): boolean {
		this._modelGroup.classList.toggle('hidden', !agent.models || agent.models.length === 0);
		return this._modelSelect.setOptions([
			{ value: '', label: STR_OPTION_DEFAULT },
			...(agent.models ?? []).map(model => ({ value: model.id, label: model.label ?? model.id })),
		]);
	}

	/**
	 * エージェント定義が変わったとき。設定の一覧を消した（既定に戻した）などでエージェントの顔ぶれが
	 * 変わったらセグメントから組み直し、同じならモデル候補だけを並べ直す。
	 */
	private _onAgentTemplatesChanged(): void {
		if (!this._agentSeg) {
			return;
		}
		const rendered = this._agentButtons.map(entry => entry.id).filter(id => id !== 'none');
		const current = this._agents.map(agent => agent.id);
		const fixedBySettings = this.modelCatalogService.isFixedBySettings();
		const sourceChanged = fixedBySettings !== this._agentsFixedBySettings;
		this._agentsFixedBySettings = fixedBySettings;
		if (!sourceChanged && rendered.length === current.length && rendered.every((id, index) => id === current[index])) {
			this._refreshModelOptions();
			return;
		}
		if (this._selectedAgentId !== 'none' && !current.includes(this._selectedAgentId)) {
			this._selectedAgentId = 'none';
		}
		this._renderAgentSegment();
		this._onAgentChanged(undefined);
	}

	/** モデル候補が届き直したとき: 選んでいるモデルとエフォートを保ったまま並べ直す。 */
	private _refreshModelOptions(): void {
		const agent = this._selectedAgent;
		if (!agent || !this._modelSelect) {
			return;
		}
		// 候補が同じなら何も触らない（開いているドロップダウンを閉じない）
		const current = this._modelSelect.value;
		if (!this._syncModelOptions(agent)) {
			return;
		}
		if (this._modelSelect.value !== current && agent.models?.some(model => model.id === current)) {
			this._modelSelect.value = current;
		}
		this._onModelChanged();
	}

	/** モデル切り替え時: エフォート選択肢を選択モデルの対応表で絞り直す。 */
	private _onModelChanged(): void {
		this._rebuildEffortOptions(this._effortSelect.value || undefined);
		this._updateCommandPreview();
	}

	/**
	 * エフォート選択肢を組み直す。選択中モデルの efforts で絞り込み、空配列（非対応）なら
	 * 選択UIを無効化する。preferredEffortId が新しい選択肢に無い場合は「既定」に戻す。
	 */
	private _rebuildEffortOptions(preferredEffortId: string | undefined): void {
		const agent = this._selectedAgent;
		this._effortGroup.classList.toggle('hidden', !agent?.efforts || agent.efforts.length === 0);
		if (!agent?.efforts || agent.efforts.length === 0) {
			this._effortSelect.setOptions([]);
			return;
		}
		const model = agent.models?.find(candidate => candidate.id === this._modelSelect.value);
		const allowedIds = model?.efforts;
		if (allowedIds !== undefined && allowedIds.length === 0) {
			// モデルがエフォート非対応（例: Claude Code の Haiku 4.5）
			this._effortSelect.setOptions([{ value: '', label: STR_EFFORT_UNSUPPORTED }], '');
			this._effortSelect.enabled = false;
			return;
		}
		this._effortSelect.enabled = true;
		const efforts = allowedIds === undefined
			? agent.efforts
			: agent.efforts.filter(effort => allowedIds.includes(effort.id));
		const defaultLabel = model?.defaultEffort
			// allow-any-unicode-next-line
			? localize('paradis.createWorktree.optionDefaultWith', "既定（{0}）", model.defaultEffort)
			: STR_OPTION_DEFAULT;
		this._effortSelect.setOptions([
			{ value: '', label: defaultLabel },
			...efforts.map(effort => ({ value: effort.id, label: effort.id })),
		], preferredEffortId && efforts.some(effort => effort.id === preferredEffortId) ? preferredEffortId : '');
	}

	private _selectPermission(permissionId: string): void {
		const agent = this._selectedAgent;
		const permissions = agent?.permissions ?? [];
		const selected = permissions.find(permission => permission.id === permissionId) ?? permissions[0];
		this._selectedPermissionId = selected?.id;
		permissions.forEach((permission, index) => {
			const active = permission.id === this._selectedPermissionId;
			this._permissionButtons[index]?.classList.toggle('active', active);
			this._permissionButtons[index]?.setAttribute('aria-checked', String(active));
		});
		this._permissionHint.textContent = selected?.hint ?? '';
		this._permissionHint.classList.toggle('pcw-perm-hint-danger', !!selected?.danger);
		this._updateCommandPreview();
	}

	/** 現在の選択でエージェント起動オプションを組み立てる（既定選択は undefined = フラグなし）。 */
	private _currentLaunchOptions(): IParadisAgentLaunchOptions {
		return {
			modelId: this._modelSelect.value || undefined,
			effortId: !this._effortSelect.enabled ? undefined : (this._effortSelect.value || undefined),
			permissionId: this._selectedPermissionId,
		};
	}

	/** 実際に実行されるコマンドラインのプレビュー（プロンプトは省略表示）。 */
	private _updateCommandPreview(): void {
		const agent = this._selectedAgent;
		if (!agent) {
			this._cmdPreview.textContent = '';
			return;
		}
		let prompt = this._promptInput.value.trim().replace(/\s+/g, ' ');
		if (prompt.length > PREVIEW_PROMPT_MAX_LENGTH) {
			// allow-any-unicode-next-line
			prompt = `${prompt.slice(0, PREVIEW_PROMPT_MAX_LENGTH)}…`;
		}
		// プレビューは POSIX シェル表記で統一する（実行時は実際のシェルに合わせて組み直される。
		// 空プロンプトは paradisBuildAgentCommand 側で引数ごと省かれる）
		// 種類の分からないシェル（undefined）ではバックスラッシュを含む指示を断る作りなので、表記に合わせて bash として組む
		// 添えた画像は、作るときに付く名前（時刻はプレビューを作った時点のもの）で見せる
		const now = Date.now();
		const imagePaths = paradisAgentImageMode(agent) === 'unsupported' ? [] : this._imageComposer.images.map((image, index) => `${PASTED_IMAGE_DIR}/${paradisWorktreeImageFileName(now, index, image.mime)}`);
		const command = paradisBuildAgentCommand(agent, prompt, PosixShellType.Bash, this._currentLaunchOptions(), imagePaths);
		this._cmdPreview.textContent = `$ ${command}`;
		// 画像のパスは末尾に付くので、添えたときは折り返して全部見せる
		this._cmdPreview.classList.toggle('pcw-cmd-preview-wrap', imagePaths.length > 0);
	}

	/** 選んだエージェントに画像を渡せるかを、添付の枠へ伝える。 */
	private _updateImageBlock(): void {
		const agent = this._selectedAgent;
		if (!agent) {
			this._imageComposer.setBlock(ParadisWorktreeImageBlock.NoAgent, STR_IMAGES_NO_AGENT, STR_IMAGES_NO_AGENT_DETAIL);
		} else if (paradisAgentImageMode(agent) === 'unsupported') {
			const label = agent.label ?? agent.id;
			this._imageComposer.setBlock(
				ParadisWorktreeImageBlock.Unsupported,
				// allow-any-unicode-next-line
				localize('paradis.createWorktree.imagesUnsupported', "{0} には画像を渡せません", label),
				agent.id === 'gemini'
					// allow-any-unicode-next-line
					? localize('paradis.createWorktree.imagesUnsupportedDetail', "{0} は git が無視するファイルを読まないため、添えた画像は渡しません。エージェントを選び直せば使えます", label)
					// allow-any-unicode-next-line
					: localize('paradis.createWorktree.imagesUnsupportedCustom', "{0} への画像の渡し方が決まっていないため、添えた画像は渡しません。設定 paradis.workspaceSwitch.agents の images で渡し方を書けます", label),
			);
		} else {
			this._imageComposer.setBlock(ParadisWorktreeImageBlock.None, '');
		}
	}

	// --- リポジトリ / setup スクリプト ----------------------------------------------------------

	private _loadSetupDisabledRepositories(): string[] {
		try {
			const raw = JSON.parse(this.storageService.get(STORAGE_KEY_SETUP_DISABLED, StorageScope.PROFILE, '[]'));
			return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string') : [];
		} catch {
			return [];
		}
	}

	/** 選んでいるリポジトリで使える指示のテンプレートを読み、見出しの右に並べ直す。 */
	private async _loadPromptTemplates(): Promise<void> {
		const source = this.promptTemplates;
		const repository = this._selectedRepository;
		if (!source || !this._templatesEl) {
			return;
		}
		const request = ++this._templatesRequest;
		let templates: readonly IParadisPromptTemplate[] = [];
		if (repository) {
			try {
				templates = await source.list(repository.uri);
			} catch (error) {
				this.logService.warn('[ParadisCreateWorktreeDialog] reading the prompt templates failed', error);
			}
		}
		if (request !== this._templatesRequest || this._store.isDisposed) {
			return;
		}
		this._templates = templates;
		this._renderPromptTemplates();
	}

	private _renderPromptTemplates(): void {
		const container = this._templatesEl;
		if (!container) {
			return;
		}
		this._templateStore.clear();
		dom.clearNode(container);
		this._templateChips = [];
		for (const template of this._templates) {
			const chip = dom.append(container, $('button.pcw-d-template.paradis-focus-ring')) as HTMLButtonElement;
			chip.type = 'button';
			this._templateChips.push({ template, element: chip });
			dom.append(chip, $(ThemeIcon.asCSSSelector(Codicon.symbolSnippet)));
			dom.append(chip, $('span')).textContent = template.name;
			this._templateStore.add(this.hoverService.setupDelayedHover(chip, () => ({ content: template.prompt })));
			// 押してもカーソルと選んでいる文字を欄に残す（フォーカスが移ると、どこへ入れるかが分からなくなる）
			this._templateStore.add(dom.addDisposableListener(chip, 'mousedown', e => e.preventDefault()));
			this._templateStore.add(dom.addDisposableListener(chip, 'click', () => this._insertPromptTemplate(template)));
		}
		const more = dom.append(container, $('button.pcw-d-template.pcw-d-template-more.paradis-focus-ring')) as HTMLButtonElement;
		more.type = 'button';
		more.setAttribute('aria-haspopup', 'menu');
		this._templateMore = more;
		dom.append(more, $('span')).textContent = this._templates.length > 0 ? STR_TEMPLATES_MORE : STR_TEMPLATES_MENU;
		dom.append(more, $(ThemeIcon.asCSSSelector(Codicon.chevronDown)));
		this._templateStore.add(dom.addDisposableListener(more, 'mousedown', e => e.preventDefault()));
		this._templateStore.add(dom.addDisposableListener(more, 'click', () => this._showPromptTemplateMenu(more)));
		this._fitPromptTemplates();
	}

	/** 見出しの行に入らないチップを隠す（隠したものは「その他」に出す）。後ろのチップから隠す。 */
	private _fitPromptTemplates(): void {
		const container = this._templatesEl;
		if (!container) {
			return;
		}
		const chips = this._templateChips.map(chip => chip.element);
		const more = this._templateMore;
		chips.forEach(chip => chip.classList.remove('hidden'));
		const gap = parseFloat(dom.getComputedStyle(container).columnGap) || 0;
		const needed = () => [...chips.filter(chip => !chip.classList.contains('hidden')), ...(more ? [more] : [])]
			.reduce((width, element) => width + element.offsetWidth + gap, -gap);
		for (let index = chips.length - 1; index >= 0 && needed() > container.clientWidth; index--) {
			chips[index].classList.add('hidden');
		}
	}

	private _showPromptTemplateMenu(anchor: HTMLElement): void {
		const source = this.promptTemplates;
		if (!source) {
			return;
		}
		const hidden = this._templateChips.filter(chip => chip.element.classList.contains('hidden')).map(chip => chip.template);
		const prompt = this._promptInput.value;
		const name = paradisPromptTemplateName(prompt, this._templates.map(template => template.name));
		const actions: IAction[] = hidden.map(template => toAction({ id: `paradis.createWorktree.template.${template.key}`, label: template.name, run: () => this._insertPromptTemplate(template) }));
		if (actions.length > 0) {
			actions.push(new Separator());
		}
		actions.push(toAction({
			id: 'paradis.createWorktree.template.save',
			label: name ? localize('paradis.createWorktree.templatesSaveAs', "今の指示をテンプレートとして保存（{0}）", name) : STR_TEMPLATES_SAVE,
			enabled: name !== undefined,
			run: async () => {
				if (name === undefined) {
					return;
				}
				try {
					await source.save(name, prompt);
				} catch (error) {
					this._showError(error);
				}
			},
		}));
		actions.push(toAction({
			id: 'paradis.createWorktree.template.manage',
			label: STR_TEMPLATES_MANAGE,
			// 管理の画面はこのダイアログの上に出せないので、書きかけを下書きに残して閉じてから開く
			run: () => {
				this.dispose();
				source.manage();
			},
		}));
		source.showMenu(anchor, actions);
	}

	/** テンプレートを指示の欄へ入れる（カーソルの位置、選んだ文字は置き換え、最初の穴を選ぶ）。 */
	private _insertPromptTemplate(template: IParadisPromptTemplate): void {
		const textarea = this._promptInput;
		// チップは押してもフォーカスを奪わないので、欄にフォーカスがあれば今のカーソルの位置へ入れる
		const touched = this._promptTouched || dom.isActiveElement(textarea);
		const next = paradisInsertPromptTemplate(textarea.value, textarea.selectionStart, textarea.selectionEnd, touched, template.prompt);
		textarea.value = next.value;
		textarea.focus();
		textarea.setSelectionRange(next.selectionStart, next.selectionEnd);
		this._promptTouched = true;
		// 打ったときと同じ流れ（コマンドのプレビュー・作成ボタン・Issue・PR のカード）を通す
		textarea.dispatchEvent(new InputEvent('input', { bubbles: true }));
	}

	private _onRepositoryChanged(prefillRunSetup?: boolean, sectionId?: string): void {
		this._loadSections(sectionId);
		void this._loadPromptTemplates();
		this._imageComposer.setRemote(this._selectedRepository?.uri.scheme === Schemas.vscodeRemote);
		void this._loadBranches();
		void this._loadSetupScript(prefillRunSetup);
		if (this._candidatesRepoId !== undefined && this._candidatesRepoId !== this._selectedRepository?.id) {
			// 別のリポジトリの候補・選んだブランチ・取得の状態は持ち越さない
			this._candidates = undefined;
			this._candidatesRepoId = undefined;
			this._fetchRepoId = undefined;
			this._fetchState = 'idle';
			this._clearChoice();
		}
		this._resetReferences();
		if (this._mode === 'existing') {
			void this._loadCandidates();
			this._fetchOrigin(false);
		}
	}

	/**
	 * 選んだリポジトリのスペースのセクションを「セクション」の欄に並べる。0 個なら行ごと隠す。
	 * sectionId（開いたときの値）がそのリポジトリに無ければ、セクションなしを選ぶ（リポジトリを選び直したときも同じ）。
	 */
	private _loadSections(sectionId?: string): void {
		const repository = this._selectedRepository;
		const sections = repository ? this.spaceSections?.sectionsOf(repository.id) ?? [] : [];
		this._sectionRow.classList.toggle('hidden', sections.length === 0);
		this._sectionSelect.setOptions(
			[{ value: '', label: STR_SECTION_NONE }, ...sections.map(section => ({ value: section.id, label: section.name }))],
			sectionId !== undefined && sections.some(section => section.id === sectionId) ? sectionId : '');
		this._updateSubtitle();
	}

	/** 「セクション」の欄で選んでいるセクション（セクションなし・欄を出していないときは undefined）。 */
	private _selectedSection(): { readonly id: string; readonly name: string } | undefined {
		const repository = this._selectedRepository;
		const id = this._sectionSelect.value;
		return repository && id ? this.spaceSections?.sectionsOf(repository.id).find(section => section.id === id) : undefined;
	}

	/** 選択中リポジトリの .paracode.json から setupScript を読み、setup 行の表示を更新する。 */
	private async _loadSetupScript(prefillRunSetup?: boolean): Promise<void> {
		const repository = this._selectedRepository;
		this._setupScript = undefined;
		this._setupRow.classList.add('hidden');
		if (!repository) {
			return;
		}
		try {
			const config = await paradisReadWorkspaceLifecycleConfig(this.fileService, repository.uri);
			if (this._store.isDisposed || this._selectedRepository?.id !== repository.id) {
				return;
			}
			this._setupScript = config.setupScript;
		} catch (error) {
			this.logService.warn('[ParadisCreateWorktree] failed to read lifecycle config', error);
			return;
		}
		if (!this._setupScript) {
			return;
		}
		this._setupRow.classList.remove('hidden');
		this._setupScriptEl.textContent = this._setupScript;
		this._setupCheckbox.checked = prefillRunSetup ?? !this._loadSetupDisabledRepositories().includes(repository.id);
		this._setupRow.classList.toggle('off', !this._setupCheckbox.checked);
	}

	private async _loadBranches(): Promise<void> {
		const repository = this._selectedRepository;
		this._branches = undefined;
		if (!repository) {
			this._branchSelect.setOptions([]);
			return;
		}
		this._branchSelect.setOptions([{ value: '', label: STR_BRANCHES_LOADING }], '');
		try {
			const host = this.resolveGitHost(repository.uri);
			const branches = await host.channel.call<IParadisGitBranches>('listBranches', [host.path(repository.uri)]);
			if (this._store.isDisposed || this._selectedRepository?.id !== repository.id) {
				return;
			}
			this._branches = branches;
			const pendingBaseRef = this._pendingBaseRef;
			this._pendingBaseRef = undefined;
			// 再表示の値が無ければ、origin の既定のブランチ（無ければ main、それも無ければ今のブランチ）
			const selectedBranch = paradisDefaultBaseBranch(branches, pendingBaseRef);
			this._branchSelect.setOptions(branches.branches.length === 0
				? [{ value: '', label: STR_NO_BRANCHES }]
				: branches.branches.map(branch => ({ value: branch, label: branch })), selectedBranch);
		} catch (error) {
			if (this._store.isDisposed) {
				return;
			}
			this._branchSelect.setOptions([{ value: '', label: STR_NO_BRANCHES }], '');
			this._showError(error);
		}
		this._updatePathPreview();
	}

	/** worktree の作成先ディレクトリを決める。設定 paradis.workspaceSwitch.worktreeRoot があればその配下。 */
	private _computeWorktreeUri(repository: IParadisWorkspaceRepository, dirName: string): URI {
		const configuredRoot = (this.configurationService.getValue<string>('paradis.workspaceSwitch.worktreeRoot') ?? '').trim();
		if (configuredRoot.length > 0) {
			// 設定値はリポジトリと同じ名前空間で解決する (リモートや UNC のリポジトリに対して
			// ローカルの file: を強制すると、作れないパスや別マシンの場所を指してしまう)。
			// 相対指定の基準は下の既定と揃えてリポジトリの親にする (作業ツリーの中に worktree を
			// 作ってしまわないように)
			const root = paradisResolveExternalPath(dirname(repository.uri), configuredRoot);
			if (root) {
				return joinPath(root, basename(repository.uri), dirName);
			}
		}
		return joinPath(dirname(repository.uri), `${basename(repository.uri)}-worktrees`, dirName);
	}

	/** 本文の先頭の 1 行（どのリポジトリのどこから作るか）。 */
	private _updateSubtitle(): void {
		const repository = this._selectedRepository;
		const baseRef = this._branchSelect.value;
		const section = this._selectedSection();
		const subtitle = !repository ? ''
			// allow-any-unicode-next-line
			: this._mode === 'existing' ? localize('paradis.createWorktree.subtitleExisting', "{0} · 既存のブランチを新しい worktree で開きます", repository.name)
				// allow-any-unicode-next-line
				: baseRef ? localize('paradis.createWorktree.subtitle', "{0} · {1} から新しい worktree を作ります", repository.name, baseRef)
					// allow-any-unicode-next-line
					: localize('paradis.createWorktree.subtitleNoBase', "{0} に新しい worktree を作ります", repository.name);
		// 行き先のセクションは、詳細オプションを開かなくてもここで確かめられる
		this._subtitleEl.textContent = section
			// allow-any-unicode-next-line
			? localize('paradis.createWorktree.subtitleSection', "{0} · セクション「{1}」に入れます", subtitle, section.name)
			: subtitle;
	}

	private _updatePathPreview(): void {
		this._updateSubtitle();
		// 打った名前・モードで「何に使うか」の文が変わるので、カードとブランチ名の候補も合わせて描き直す
		this._renderReferences();
		this._branchInput.placeholder = this._autoBranch().label;
		const repository = this._selectedRepository;
		if (!repository) {
			this._pathPreview.textContent = '';
			return;
		}
		const existingDirNames = this.worktreeService.getDetectedWorktrees(repository.id).map(worktree => basename(worktree.uri));
		if (this._mode === 'existing') {
			const chosen = this._choice?.name;
			if (!chosen) {
				this._pathPreview.textContent = this._computeWorktreeUri(repository, STR_PICK_BRANCH).fsPath;
			} else if (this._plan?.kind === 'inUse') {
				this._pathPreview.textContent = '';
			} else {
				// 開くブランチ自身はディレクトリ名の衝突に数えない（作成の流れと同じ）
				const dirName = paradisDeduplicateWorktreeDirName(chosen, (this._branches?.branches ?? []).filter(name => name !== chosen), existingDirNames);
				this._pathPreview.textContent = this._computeWorktreeUri(repository, dirName).fsPath;
			}
			this._updateCreateEnabled();
			return;
		}
		// ブランチ名を打っていなければ、Issue・PR から付く名前（元のブランチの次の番号か、番号 +（自動生成））で見せる
		const auto = this._autoBranch();
		const branch = paradisSanitizeBranchName(this._branchInput.value) ?? auto.branch;
		const dirName = branch
			? paradisDeduplicateWorktreeDirName(branch, this._branches?.branches ?? [], existingDirNames)
			: auto.label;
		this._pathPreview.textContent = this._computeWorktreeUri(repository, dirName).fsPath;
		this._updateCreateEnabled();
	}

	private _showError(error: unknown): void {
		this._errorEl.textContent = error instanceof Error ? error.message : String(error);
	}

	// --- 作成（バックグラウンドキューへ投入して即クローズ） --------------------------------------

	private _doCreate(): void {
		const repository = this._selectedRepository;
		const baseRef = this._branchSelect.value;
		// ⌘⏎ はボタンを通らないので、押せない状態ならここでも止める
		if (!repository || !this._canCreate() || this._imageComposer.busy) {
			return;
		}
		const existingBranch = this._mode === 'existing' ? this._existingBranchChoice() : undefined;
		if (this._mode === 'existing' && !existingBranch) {
			return;
		}
		// 貼った直後（入力が止まるのを待っている間）に押されても、今の指示の URL で決める
		if (this._refScheduler.isScheduled()) {
			this._refScheduler.cancel();
			this._syncReferences();
		}

		const agentId = this._selectedAgentId;
		const launchOptions = this._currentLaunchOptions();
		// 実行しない・画像を渡せないエージェントでは画像を添えない（読む相手がいない）
		const images = paradisAgentImageMode(this._selectedAgent) === 'unsupported' ? [] : this._imageComposer.images;

		// 次回ダイアログを開いたときに同じ選択を既定にするため記憶する
		this.storageService.store(STORAGE_KEY_LAST_AGENT, agentId, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (agentId !== 'none') {
			const storedOptions = this._loadStoredAgentOptions();
			storedOptions[agentId] = launchOptions;
			this.storageService.store(STORAGE_KEY_AGENT_OPTIONS, JSON.stringify(storedOptions), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		if (this._setupScript) {
			const disabled = new Set(this._loadSetupDisabledRepositories());
			if (this._setupCheckbox.checked) {
				disabled.delete(repository.id);
			} else {
				disabled.add(repository.id);
			}
			this.storageService.store(STORAGE_KEY_SETUP_DISABLED, JSON.stringify([...disabled]), StorageScope.PROFILE, StorageTarget.MACHINE);
		}

		// 実際の作成はバックグラウンドキューが行う。進行状況は通知トースト・ステータスバー・
		// Workspaces ビューに表示され、完了通知の「このスペースに切り替える」で切り替える
		this.createQueueService.enqueue({
			repositoryId: repository.id,
			name: this._nameInput.value,
			// 打っていなければ、元のブランチの次の番号（PR の元のブランチ・Issue に紐づいたブランチがあるとき）
			branch: existingBranch ? '' : this._branchInput.value.trim() || this._autoBranch().branch || '',
			baseRef: existingBranch ? '' : baseRef,
			prompt: this._promptInput.value.trim(),
			agentId,
			...launchOptions,
			runSetup: this._setupScript ? this._setupCheckbox.checked : true,
			...(existingBranch ? { existingBranch } : {}),
			...(images.length > 0 ? { images } : {}),
			...this._referenceForRequest(),
			...this._sectionForRequest(),
		});
		this._close(true);
	}

	/** 作成を受け付けられるか（新しいブランチはベースブランチがあること、既存のブランチは開ける判定が出ていること）。 */
	private _canCreate(): boolean {
		if (this._mode === 'new') {
			return !!this._branchSelect.value;
		}
		const plan = this._plan;
		return !!this._choice && !!plan && plan.kind !== 'inUse' && (plan.kind !== 'missing' || this._choice.pullRequestNumber !== undefined);
	}

	private _updateCreateEnabled(): void {
		if (this._createBtn) {
			this._createBtn.enabled = this._canCreate() && !this._imageComposer.busy;
		}
	}

	/** キューへ渡す「既存のブランチ」の指定。 */
	private _existingBranchChoice(): IParadisExistingBranchChoice | undefined {
		const choice = this._choice;
		const plan = this._plan;
		if (!choice || !plan || plan.kind === 'inUse' || (plan.kind === 'missing' && choice.pullRequestNumber === undefined)) {
			return undefined;
		}
		if (choice.pullRequestNumber !== undefined) {
			// fork から来た PR: 作るときに origin の refs/pull/<番号>/head を取ってから開く（合わせる操作は無い）
			return { branch: choice.name, source: 'local', pullRequestNumber: choice.pullRequestNumber };
		}
		const sync = this._syncEnabled(plan);
		if (sync && plan.kind === 'behind') {
			return { branch: choice.name, source: choice.source, sync: 'fastForward' };
		}
		if (sync && plan.kind === 'diverged') {
			return { branch: choice.name, source: choice.source, sync: 'reset', expectedLocalSha: this._choiceState?.localSha };
		}
		return { branch: choice.name, source: choice.source };
	}

	// --- 既存のブランチ（q.html Q605 案 A） ------------------------------------------------------

	private _setMode(mode: 'new' | 'existing', fromUser: boolean): void {
		this._mode = mode;
		const existing = mode === 'existing';
		this._existingField.classList.toggle('hidden', !existing);
		// 既存のブランチでは新しいブランチ名とベースブランチは使わない。スペース名は 1 列にする
		this._branchNameField.classList.toggle('hidden', existing);
		this._baseBranchRow.classList.toggle('hidden', existing);
		this._dialog.classList.toggle('pcw-d-existing-mode', existing);
		this._promptInput.placeholder = existing ? STR_PROMPT_PLACEHOLDER_EXISTING : STR_PROMPT_PLACEHOLDER;
		this._promptHelpEl.textContent = existing ? STR_PROMPT_HELP_EXISTING : STR_PROMPT_HELP;
		this._updateNamePlaceholder();
		this._updatePathPreview();
		if (!existing) {
			this._branchCombo.close();
			return;
		}
		void this._loadCandidates();
		// 開いたときではなく、切り替えたときに裏で取得する（取得中も前回の一覧で選べる）
		this._fetchOrigin(false);
		this._renderFetchStatus();
		if (fromUser) {
			this._branchCombo.focus();
			this._branchCombo.open();
		}
	}

	private _updateNamePlaceholder(): void {
		// 指示に貼った Issue・PR の題名が候補。打てばその名前が勝ち、消せば候補に戻る（placeholder なので値は入れない）
		const current = this._currentReference;
		this._nameInput.placeholder = current?.status === 'ok' && current.info ? paradisToReferenceWorktreeTitle(current.info.number, current.info.title)
			: this._mode === 'existing' && this._choice && this._plan?.kind !== 'inUse' ? this._choice.name : STR_NAME_PLACEHOLDER;
	}

	/** 手元の refs から候補を読む（fetch はしない）。 */
	private async _loadCandidates(): Promise<void> {
		const repository = this._selectedRepository;
		if (!repository) {
			return;
		}
		try {
			const host = this.resolveGitHost(repository.uri);
			const candidates = await host.channel.call<IParadisBranchCandidates>('listBranchCandidates', [host.path(repository.uri)]);
			if (this._store.isDisposed || this._selectedRepository?.id !== repository.id) {
				return;
			}
			this._candidates = candidates;
			this._candidatesRepoId = repository.id;
		} catch (error) {
			if (this._store.isDisposed) {
				return;
			}
			this.logService.warn('[ParadisCreateWorktree] listing the branch candidates failed', error);
			this._showError(error);
		}
		this._renderCandidates();
		this._renderFetchStatus();
	}

	/** 裏で `git fetch --prune origin`。リポジトリごとに 1 回（再試行は `force`）。失敗しても手元の一覧で続ける。 */
	private _fetchOrigin(force: boolean): void {
		const repository = this._selectedRepository;
		if (!repository || this._mode !== 'existing' || this._fetchState === 'loading' && this._fetchRepoId === repository.id) {
			return;
		}
		if (!force && this._fetchRepoId === repository.id) {
			return;
		}
		this._fetchRepoId = repository.id;
		this._fetchState = 'loading';
		this._renderFetchStatus();
		void (async () => {
			let ok = false;
			try {
				// origin が無ければ取得しない（オフラインとも出さない）。候補がまだ無いときは先に読む
				const candidates = this._candidatesRepoId === repository.id ? this._candidates : undefined;
				if (candidates && !candidates.hasOrigin) {
					ok = true;
				} else {
					const host = this.resolveGitWriteHost(repository.uri);
					if (host) {
						// GIT_TERMINAL_PROMPT=0・GCM_INTERACTIVE=never と時間切れは runGit が持つ（認証を求める origin で止まらない）
						const result = await host.channel.call<IParadisWorktreeGitCommandResult>('runGit', [host.path(repository.uri), ['fetch', '--prune', '--quiet', 'origin']]);
						ok = result.code === 0;
						if (!ok) {
							this.logService.info('[ParadisCreateWorktree] fetching origin failed', result.stderr.trim());
						}
					}
				}
			} catch (error) {
				this.logService.info('[ParadisCreateWorktree] fetching origin failed', toErrorMessage(error));
			}
			if (this._store.isDisposed || this._fetchRepoId !== repository.id || this._selectedRepository?.id !== repository.id) {
				return;
			}
			this._fetchState = ok ? 'done' : 'failed';
			await this._loadCandidates();
			if (ok && this._choice) {
				// 取得し直したら、選んでいる 1 本の先行・遅れも取り直す
				void this._inspectChoice();
			}
		})();
	}

	private _renderFetchStatus(): void {
		const candidates = this._candidatesRepoId === this._selectedRepository?.id ? this._candidates : undefined;
		const noOrigin = candidates !== undefined && !candidates.hasOrigin;
		let icon: ThemeIcon | undefined;
		let text = '';
		let warning = false;
		if (!noOrigin) {
			if (this._fetchState === 'loading') {
				icon = ThemeIcon.modify(Codicon.loading, 'spin');
				text = STR_FETCHING;
			} else if (this._fetchState === 'failed') {
				icon = Codicon.warning;
				warning = true;
				text = candidates?.lastFetchedAt !== undefined && Date.now() - candidates.lastFetchedAt >= 60_000
					// allow-any-unicode-next-line
					? localize('paradis.createWorktree.fetchFailedAgo', "origin に接続できません。{0}に取得した一覧です", paradisFormatCrossJumpAgo(Date.now() - candidates.lastFetchedAt))
					// allow-any-unicode-next-line
					: localize('paradis.createWorktree.fetchFailed', "origin に接続できません。手元にある一覧です");
			} else if (this._fetchState === 'done') {
				icon = Codicon.check;
				text = STR_FETCHED;
			}
		}
		this._fetchStatusEl.classList.toggle('hidden', !icon);
		this._fetchStatusEl.classList.toggle('warning', warning);
		this._fetchStatusIcon.className = icon ? ThemeIcon.asClassName(icon) : '';
		this._fetchStatusText.textContent = text;
		this._fetchRetry.element.classList.toggle('hidden', !warning);
		this._branchCombo.setNotice(this._fetchState === 'loading' && !noOrigin
			? { icon: ThemeIcon.modify(Codicon.loading, 'spin'), text: STR_FETCHING_NOTICE }
			: warning ? { icon: Codicon.warning, text, warning: true, actionLabel: STR_RETRY } : undefined);
	}

	private _comboItemFor(source: ParadisExistingBranchSource, name: string): IParadisComboItem {
		const candidates = this._candidates;
		if (source === 'local') {
			const inUse = candidates?.inUse.some(entry => entry.branch === name);
			const local = candidates?.local.find(branch => branch.name === name);
			return {
				id: `local:${name}`, label: name, icon: Codicon.gitBranch,
				...(inUse ? { chip: STR_IN_USE_CHIP } : local?.committedAt ? { detail: paradisFormatCrossJumpAgo(Date.now() - local.committedAt) } : {}),
			};
		}
		const remote = candidates?.remote.find(branch => branch.name === name);
		const alsoLocal = candidates?.local.some(branch => branch.name === name);
		return {
			id: `origin:${name}`, label: name, prefix: 'origin/', icon: Codicon.cloud,
			// 狭い一覧で名前を削らないよう、右は 1 つだけ（同名のローカルがあればそれ、無ければ更新日時）
			...(alsoLocal ? { detail: STR_ALSO_LOCAL } : remote?.committedAt ? { detail: paradisFormatCrossJumpAgo(Date.now() - remote.committedAt) } : {}),
		};
	}

	private _renderCandidates(): void {
		const candidates = this._candidatesRepoId === this._selectedRepository?.id ? this._candidates : undefined;
		const groups: IParadisComboGroup[] = [];
		if (candidates) {
			groups.push({ label: STR_GROUP_LOCAL, icon: Codicon.gitBranch, items: candidates.local.map(branch => this._comboItemFor('local', branch.name)) });
			groups.push({ label: STR_GROUP_ORIGIN, icon: Codicon.cloud, items: candidates.remote.map(branch => this._comboItemFor('origin', branch.name)) });
			// fork から来た PR のブランチは、作るときに取るまで手元に無い。選べるよう専用の組で出す
			const pullRequest = this._refPullRequestBranch;
			if (pullRequest && !candidates.local.some(branch => branch.name === pullRequest.name)) {
				groups.push({ label: STR_GROUP_PULL_REQUEST, icon: Codicon.gitPullRequest, items: [{ id: `local:${pullRequest.name}`, label: pullRequest.name, icon: Codicon.gitPullRequest, detail: `#${pullRequest.number}` }] });
			}
		}
		const before = this._branchCombo.selected;
		this._branchCombo.setGroups(groups);
		// 取得し直して選んでいたブランチが消えていたら（prune）、選択を外す
		if (candidates && before && !this._branchCombo.selected) {
			this._clearChoice();
		}
		this._applyPendingReferenceBranch();
	}

	private _onBranchChosen(item: IParadisComboItem): void {
		const source: ParadisExistingBranchSource = item.id.startsWith('origin:') ? 'origin' : 'local';
		const pullRequest = source === 'local' && this._refPullRequestBranch?.name === item.label ? this._refPullRequestBranch : undefined;
		this._choice = { source, name: item.label, ...(pullRequest ? { pullRequestNumber: pullRequest.number } : {}) };
		// 利用者が選んだので、以後は元のブランチへ自動で切り替えない
		this._modeTouched = true;
		this._pendingRefBranch = undefined;
		this._syncChoice = undefined;
		// スペース名の既定はブランチ名
		this._updateNamePlaceholder();
		void this._inspectChoice();
	}

	private _clearChoice(): void {
		this._choice = undefined;
		this._choiceState = undefined;
		this._plan = undefined;
		this._syncChoice = undefined;
		this._inspectToken++;
		this._branchCombo.selected = undefined;
		this._renderBranchNote();
		this._updateNamePlaceholder();
		this._updatePathPreview();
	}

	/** 選んだ 1 本の先行・遅れと使用中を読み、どう開くかを出す。 */
	private async _inspectChoice(): Promise<void> {
		const repository = this._selectedRepository;
		const choice = this._choice;
		const token = ++this._inspectToken;
		this._choiceState = undefined;
		this._plan = undefined;
		this._renderBranchNote();
		this._updatePathPreview();
		if (!repository || !choice) {
			return;
		}
		try {
			const host = this.resolveGitHost(repository.uri);
			const state = await host.channel.call<IParadisExistingBranchState>('inspectExistingBranch', [host.path(repository.uri), choice.name]);
			if (this._store.isDisposed || token !== this._inspectToken) {
				return;
			}
			this._choiceState = state;
			this._plan = paradisPlanExistingBranch(choice.source, state);
			this._errorEl.textContent = '';
		} catch (error) {
			if (this._store.isDisposed || token !== this._inspectToken) {
				return;
			}
			this._showError(error);
		}
		this._renderBranchNote();
		this._updateNamePlaceholder();
		this._updatePathPreview();
	}

	/** 判定ごとの「origin に合わせる」の値。遅れているだけなら既定オン、分かれているなら既定オフ（捨てる操作なので）。 */
	private _syncEnabled(plan: ParadisExistingBranchPlan): boolean {
		return this._syncChoice ?? plan.kind === 'behind';
	}

	/** 選んだブランチをどう開くかの注意。 */
	private _renderBranchNote(): void {
		this._noteStore.clear();
		const note = this._branchNoteEl;
		dom.clearNode(note);
		note.className = 'pcw-d-branch-note';
		const choice = this._choice;
		const pending = this._pendingRefBranch;
		if (this._mode !== 'existing' || (!choice && !pending)) {
			note.classList.add('hidden');
			return;
		}
		const plan = this._plan;
		const icon = dom.append(note, $('span'));
		icon.setAttribute('aria-hidden', 'true');
		const body = dom.append(note, $('.pcw-d-branch-note-body'));
		const line = (message: string, ...values: string[]) => paradisAppendWithCode(dom.append(body, $('span')), message, values);
		const sub = (message: string, ...values: string[]) => paradisAppendWithCode(dom.append(body, $('span.pcw-d-branch-note-sub')), message, values);
		if (!choice) {
			// 指示に貼った PR・Issue の元のブランチが、取得し直した一覧に出るのを待っている
			if (this._fetchState === 'failed') {
				// origin から取得できなかった: 無いとは言えないので、取得し直すか、一覧から選ぶかを任せる
				icon.className = ThemeIcon.asClassName(Codicon.warning);
				note.classList.add('warning');
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.pendingReferenceFailed', "元のブランチ {0} は手元の一覧にありません。origin から取得できなかったため、あるかどうかを確かめられていません。"), pending?.name ?? '');
				// allow-any-unicode-next-line
				sub(localize('paradis.createWorktree.note.pendingReferenceFailedSub', "上の「再試行」で取得し直すか、一覧から選ぶか、「新しいブランチ」に切り替えてください。"));
				return;
			}
			icon.className = ThemeIcon.asClassName(ThemeIcon.modify(Codicon.loading, 'spin'));
			// allow-any-unicode-next-line
			line(localize('paradis.createWorktree.note.pendingReference', "元のブランチ {0} を origin から探しています…"), pending?.name ?? '');
			return;
		}
		const b = choice.name;
		if (!plan) {
			icon.className = ThemeIcon.asClassName(ThemeIcon.modify(Codicon.loading, 'spin'));
			line(STR_CHECKING);
			return;
		}
		if (plan.kind === 'missing' && choice.pullRequestNumber !== undefined) {
			icon.className = ThemeIcon.asClassName(Codicon.info);
			// allow-any-unicode-next-line
			line(localize('paradis.createWorktree.note.forkPullRequest', "fork から来たプルリクエスト #{0} です。作るときに origin から取得し、ローカルブランチ {1} を作って開きます。", String(choice.pullRequestNumber), '{0}'), b);
			// allow-any-unicode-next-line
			sub(localize('paradis.createWorktree.note.forkPullRequestSub', "push しても、fork の元のブランチには載りません。"));
			// allow-any-unicode-next-line
			sub(localize('paradis.createWorktree.note.forkPullRequestTrust', "ほかの人のコードなので、エージェントのフォルダの信頼は Para Code からは書かず、Para Code が動かす git は hook を使いません。hook を使う操作（Git LFS を含む push など）は、ターミナルから行ってください。"));
			return;
		}
		icon.className = ThemeIcon.asClassName(plan.kind === 'behind' || plan.kind === 'diverged' || plan.kind === 'missing' ? Codicon.warning : Codicon.info);
		note.classList.toggle('warning', plan.kind === 'behind' || plan.kind === 'diverged' || plan.kind === 'missing');
		switch (plan.kind) {
			case 'track':
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.track', "{0} を追跡するローカルブランチ {1} を作って開きます。"), `origin/${b}`, b);
				// allow-any-unicode-next-line
				sub(localize('paradis.createWorktree.note.trackSub', "新しいブランチは切りません。push すると origin の同じブランチに載ります。"));
				break;
			case 'open': {
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.open', "ローカルのブランチ {0} をそのまま開きます。"), b);
				const state = this._choiceState;
				if (state?.remoteSha === undefined) {
					// allow-any-unicode-next-line
					sub(localize('paradis.createWorktree.note.localOnly', "origin には無いブランチです。"));
				} else if (plan.ahead > 0) {
					// allow-any-unicode-next-line
					sub(localize('paradis.createWorktree.note.ahead', "origin に無いコミットが {0} 件あります。", plan.ahead));
				} else if (state.behind > 0) {
					// allow-any-unicode-next-line
					sub(localize('paradis.createWorktree.note.localBehind', "origin より {0} コミット遅れています。origin に合わせるなら、origin の側を選んでください。", state.behind));
				}
				break;
			}
			case 'behind': {
				const on = this._syncEnabled(plan);
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.behind', "同じ名前のローカルブランチ {0} があり、origin より {1} コミット遅れています。", '{0}', String(plan.behind)), b);
				// allow-any-unicode-next-line
				this._appendSyncCheck(body, localize('paradis.createWorktree.note.fastForward', "origin に合わせて進める（早送り。ローカルの変更は失われません）"), on, false);
				// allow-any-unicode-next-line
				sub(on ? localize('paradis.createWorktree.note.fastForwardOn', "ローカルの {0} を origin の位置まで進めてから開きます。") : localize('paradis.createWorktree.note.fastForwardOff', "ローカルの古い位置のまま開きます。"), b);
				break;
			}
			case 'diverged': {
				const on = this._syncEnabled(plan);
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.diverged', "同じ名前のローカルブランチ {0} が origin と分かれています。ローカルだけに {1} コミット、origin だけに {2} コミットあります。", '{0}', String(plan.ahead), String(plan.behind)), b);
				// allow-any-unicode-next-line
				this._appendSyncCheck(body, localize('paradis.createWorktree.note.reset', "ローカルの {0} コミットを捨てて origin に合わせる", plan.ahead), on, true);
				sub(on
					// allow-any-unicode-next-line
					? localize('paradis.createWorktree.note.resetOn', "push していない {0} コミットは消えます（reflog から 30 日間は戻せます）。", plan.ahead)
					// allow-any-unicode-next-line
					: localize('paradis.createWorktree.note.resetOff', "ローカルのまま開きます。origin の {0} コミットは、開いた後に pull で取り込めます。", plan.behind));
				break;
			}
			case 'inUse': {
				const worktree = plan.inUse.main ? undefined : this._worktreeAt(plan.inUse.path);
				if (plan.inUse.main) {
					// allow-any-unicode-next-line
					line(localize('paradis.createWorktree.note.inUseMain', "{0} はメインのリポジトリ（{1}）で開いています。git では 1 つのブランチを 2 か所で開けません。"), b, this._selectedRepository?.name ?? '');
				} else {
					// allow-any-unicode-next-line
					line(localize('paradis.createWorktree.note.inUse', "{0} はスペース「{1}」で開いています。git では 1 つのブランチを 2 か所で開けません。", '{0}', worktree?.name ?? plan.inUse.path), b);
				}
				const actions = dom.append(body, $('.pcw-d-branch-note-actions'));
				const canSwitch = plan.inUse.main || worktree !== undefined;
				if (canSwitch) {
					const button = this._noteStore.add(new ParadisButton(actions, {
						kind: 'primary',
						small: true,
						// allow-any-unicode-next-line
						label: plan.inUse.main ? localize('paradis.createWorktree.switchToRepository', "リポジトリへ切り替える") : localize('paradis.createWorktree.switchToSpace', "そのスペースへ切り替える"),
					}));
					this._noteStore.add(button.onDidClick(() => this._switchToInUse(plan.inUse.main, worktree)));
				}
				break;
			}
			case 'missing':
				// allow-any-unicode-next-line
				line(localize('paradis.createWorktree.note.missing', "{0} が見つかりませんでした。一覧を取得し直してください。"), choice.source === 'origin' ? `origin/${b}` : b);
				break;
		}
	}

	private _appendSyncCheck(parent: HTMLElement, label: string, checked: boolean, danger: boolean): void {
		const check = this._noteStore.add(new ParadisCheck(parent, { label, checked }));
		check.element.classList.toggle('pcw-d-sync-danger', danger && checked);
		if (this._focusSyncCheck) {
			// 描き直した後もキーボードの操作を続けられるよう、新しいチェックへフォーカスを戻す
			this._focusSyncCheck = false;
			check.focus();
		}
		this._noteStore.add(check.onDidChange(value => {
			this._syncChoice = value;
			this._focusSyncCheck = true;
			this._renderBranchNote();
		}));
	}

	// --- 指示に貼った Issue・PR（q.html Q684 案 A） ----------------------------------------------

	private _scheduleReferenceSync(): void {
		if (this.lookupReference) {
			this._refScheduler.schedule();
		}
	}

	/** リポジトリが変わった: 取る先のマシンも「このリポジトリのものか」も変わるので、カードを取り直す。 */
	private _resetReferences(): void {
		if (!this.lookupReference) {
			return;
		}
		this._refScheduler.cancel();
		this._refs = [];
		this._originRepository = undefined;
		// 前のリポジトリで自動で当てた元のブランチは持ち越さない（このリポジトリのものなら、取り直した後で当て直す）
		if (this._refBranchKey !== undefined) {
			this._refBranchKey = undefined;
			this._pendingRefBranch = undefined;
			this._refPullRequestBranch = undefined;
			if (!this._modeTouched && this._mode === 'existing') {
				this._modeSeg.value = 'new';
				this._setMode('new', false);
			}
		}
		this._syncReferences();
	}

	/** 指示の文から Issue・PR の URL を拾い直し、新しく出てきたものを取りに行く。 */
	private _syncReferences(): void {
		if (!this.lookupReference || this._store.isDisposed) {
			return;
		}
		const previous = new Map(this._refs.map(card => [card.key, card]));
		const added: IParadisReferenceCard[] = [];
		this._refs = paradisExtractGithubReferences(this._promptInput.value).map(reference => {
			const key = paradisGithubReferenceKey(reference);
			const known = previous.get(key);
			if (known) {
				return known;
			}
			const card: IParadisReferenceCard = { reference, key, status: 'loading', dismissed: this._refDismissRestored };
			added.push(card);
			return card;
		});
		this._refDismissRestored = false;
		for (const card of added) {
			void this._lookupReferenceCard(card);
		}
		this._onReferencesChanged();
	}

	private async _lookupReferenceCard(card: IParadisReferenceCard): Promise<void> {
		const repository = this._selectedRepository;
		const lookup = this.lookupReference;
		card.status = 'loading';
		card.reason = undefined;
		const result = repository && lookup ? await lookup(repository.uri, card.reference.url) : undefined;
		// 閉じた後・指示から消えた後・リポジトリを替えた後の遅い応答は捨てる
		if (this._store.isDisposed || !this._refs.includes(card)) {
			return;
		}
		if (result?.kind === 'ok') {
			card.status = 'ok';
			card.info = result.info;
		} else {
			card.status = 'failed';
			card.reason = result?.reason ?? 'unreachable';
		}
		card.via = result?.via;
		this._onReferencesChanged();
	}

	/** 名前に使うカード: 「こちらを使う」で選んだもの、無ければ閉じていない先頭（指示に最初に出てくる URL）。 */
	private get _currentReference(): IParadisReferenceCard | undefined {
		const live = this._refs.filter(card => !card.dismissed);
		return live.find(card => card.key === this._refPick) ?? live.at(0);
	}

	private _onReferencesChanged(): void {
		this._updateNamePlaceholder();
		this._updatePathPreview();
		void this._syncReferenceBranch();
	}

	/**
	 * 今のカードが持つ元のブランチ（PR の元のブランチ・Issue に紐づいたブランチ）。選んだリポジトリのもので、開いている
	 * Issue・PR のときだけ（閉じた PR のブランチは消えていることが多い）。fork から来た PR は、取る先のローカルブランチの名前。
	 */
	private _referenceSourceBranch(): { readonly card: IParadisReferenceCard; readonly name: string; readonly pullRequestNumber?: number } | undefined {
		const card = this._currentReference;
		const info = card?.status === 'ok' ? card.info : undefined;
		if (!card || !info?.branch || card.sameRepository !== true || (info.state !== 'open' && info.state !== 'draft')) {
			return undefined;
		}
		if (info.crossRepository) {
			const name = paradisPullRequestBranchName(info.number, info.branch);
			return name !== undefined ? { card, name, pullRequestNumber: info.number } : undefined;
		}
		return paradisIsPlainBranchName(info.branch) ? { card, name: info.branch } : undefined;
	}

	/**
	 * ブランチ名を打っていないときに付く名前。元のブランチがあれば、それと重ならない次の番号（`<元のブランチ名>-2`）を
	 * そのまま使う。Issue・PR の番号だけ分かっていれば、英語の部分は作成時に付くので `2236-(自動生成)` と見せる。
	 */
	private _autoBranch(): { readonly branch?: string; readonly label: string } {
		const source = this._referenceSourceBranch();
		if (source) {
			const candidates = this._candidatesRepoId === this._selectedRepository?.id ? this._candidates : undefined;
			const branch = paradisNextBranchNameAfter(source.name, [...(this._branches?.branches ?? []), ...(candidates?.local ?? []).map(entry => entry.name), ...(candidates?.remote ?? []).map(entry => entry.name)]);
			return { branch, label: branch };
		}
		const current = this._currentReference;
		// allow-any-unicode-next-line
		return { label: current?.status === 'ok' && current.info ? localize('paradis.createWorktree.branchPlaceholderNumbered', "{0}-(自動生成)", current.info.number) : STR_BRANCH_PLACEHOLDER };
	}

	/** 選んだリポジトリの origin（github.com の `owner/repo`、小文字）。古い接続先など、分からなければ undefined。 */
	private _originRepositoryOf(repository: IParadisWorkspaceRepository): Promise<string | undefined> {
		if (this._originRepository?.repositoryId !== repository.id) {
			const host = this.resolveGitHost(repository.uri);
			this._originRepository = {
				repositoryId: repository.id,
				value: host.channel.call<string | undefined>('getOriginRepository', [host.path(repository.uri)]).then(value => typeof value === 'string' ? value : undefined, () => undefined),
			};
		}
		return this._originRepository.value;
	}

	/**
	 * PR の URL なら「既存のブランチ」に切り替えて、PR の元のブランチを出す（Issue は紐づいたブランチがあれば同じ。Q684 の D11）。
	 * 利用者がモードやブランチを自分で選んだ後は、切り替えない。カードが外れたら（閉じた・URL を消した）、自動で当てた分を戻す。
	 */
	private async _syncReferenceBranch(): Promise<void> {
		const current = this._currentReference;
		if (this._refBranchKey !== undefined && this._refBranchKey !== current?.key) {
			this._refBranchKey = undefined;
			this._pendingRefBranch = undefined;
			this._refPullRequestBranch = undefined;
			if (!this._modeTouched && this._mode === 'existing') {
				this._clearChoice();
				this._modeSeg.value = 'new';
				this._setMode('new', false);
			}
		}
		const repository = this._selectedRepository;
		const info = current?.status === 'ok' ? current.info : undefined;
		if (!current || !info?.branch || !repository) {
			return;
		}
		if (current.sameRepository === undefined) {
			const origin = await this._originRepositoryOf(repository);
			if (this._store.isDisposed || !this._refs.includes(current) || this._selectedRepository?.id !== repository.id) {
				return;
			}
			current.sameRepository = origin !== undefined && origin === `${info.owner}/${info.repo}`.toLowerCase();
			// 「新しいブランチ」のままでも、ブランチ名の候補（元のブランチの次の番号）が変わる
			this._updatePathPreview();
		}
		const source = this._currentReference === current ? this._referenceSourceBranch() : undefined;
		// 一度当てて見つからなかったカード（_refBranchKey が残る）には、当て直さない
		if (!source || this._modeTouched || this._mode !== 'new' || this._refBranchKey === current.key) {
			return;
		}
		this._refBranchKey = current.key;
		this._modeSeg.value = 'existing';
		if (source.pullRequestNumber !== undefined) {
			// fork から来た PR: origin のブランチではないので、一覧を待たずに選ぶ（作るときに refs/pull/<番号>/head を取る）
			this._refPullRequestBranch = { name: source.name, number: source.pullRequestNumber };
			this._choice = { source: 'local', name: source.name, pullRequestNumber: source.pullRequestNumber };
			this._syncChoice = undefined;
			this._setMode('existing', false);
			this._renderCandidates();
			this._branchCombo.selected = { id: `local:${source.name}`, label: source.name, icon: Codicon.gitPullRequest, detail: `#${source.pullRequestNumber}` };
			void this._inspectChoice();
			return;
		}
		// origin のブランチは、取得し直した一覧に出てから選ぶ（_renderCandidates → _applyPendingReferenceBranch）
		this._pendingRefBranch = { key: current.key, name: source.name };
		this._setMode('existing', false);
		this._renderBranchNote();
	}

	/** 待っていた元のブランチが一覧に出たら選ぶ。取得が済んでも無ければ、「新しいブランチ」に戻してカードに書く。 */
	private _applyPendingReferenceBranch(): void {
		const pending = this._pendingRefBranch;
		const candidates = this._candidatesRepoId === this._selectedRepository?.id ? this._candidates : undefined;
		if (!pending || !candidates || this._mode !== 'existing') {
			return;
		}
		const source: ParadisExistingBranchSource | undefined = candidates.remote.some(branch => branch.name === pending.name) ? 'origin'
			: candidates.local.some(branch => branch.name === pending.name) ? 'local' : undefined;
		if (source !== undefined) {
			this._pendingRefBranch = undefined;
			this._choice = { source, name: pending.name };
			this._syncChoice = undefined;
			this._branchCombo.selected = this._comboItemFor(source, pending.name);
			void this._inspectChoice();
			return;
		}
		if (candidates.hasOrigin && this._fetchState !== 'done') {
			// origin から取得中か、取得に失敗した（gh は通っても git の認証は別）。「見つからない」とは言えないので待ちを解かない。
			// 届いたら（「再試行」で取れたら）一覧を読み直して、もう一度ここへ来る
			this._renderBranchNote();
			return;
		}
		this._pendingRefBranch = undefined;
		const card = this._refs.find(entry => entry.key === pending.key);
		if (card) {
			card.branchMissing = true;
		}
		if (!this._modeTouched) {
			this._modeSeg.value = 'new';
			this._setMode('new', false);
		} else {
			this._renderBranchNote();
		}
	}

	/** 作成の要求に載せる「名前に使う Issue・PR」。取れていれば題名も載せ、作成の流れが取り直さないようにする。 */
	private _referenceForRequest(): Pick<IParadisHeadlessWorktreeRequest, 'reference' | 'skipReference'> {
		const current = this._currentReference;
		if (current) {
			const info = current.status === 'ok' ? current.info : undefined;
			return { reference: { url: current.reference.url, number: info?.number ?? current.reference.number, kind: info?.kind ?? current.reference.kind, ...(info ? { title: info.title } : {}) } };
		}
		// カードを全部閉じた: 作成の流れにも、指示の URL から名前を付けさせない
		return this._refs.length > 0 ? { skipReference: true } : {};
	}

	/** カードを描く。押した後もキーボードの操作を続けられるよう、同じカードの同じボタン（無ければ指示の欄）へフォーカスを戻す。 */
	private _renderReferences(): void {
		const slot = this._refSlot;
		if (!slot) {
			return;
		}
		const active = dom.getActiveElement();
		const hadFocus = dom.isHTMLElement(active) && slot.contains(active);
		const focused = hadFocus ? [...this._refActions].find(([, element]) => element.contains(active))?.[0] : undefined;
		this._refStore.clear();
		this._refActions.clear();
		dom.clearNode(slot);
		const live = this._refs.filter(card => !card.dismissed);
		const current = this._currentReference;
		for (const card of live) {
			this._renderReferenceCard(slot, card, card === current);
		}
		// カードが出ている間は指示の欄を 1 行ぶん縮め、下の欄（エージェント・詳細オプション）を押し下げる分を減らす
		this._dialog.classList.toggle('pcw-d-has-refs', live.length > 0);
		this._promptInput.rows = live.length > 0 ? 2 : 3;
		if (hadFocus) {
			((focused !== undefined ? this._refActions.get(focused) : undefined) ?? this._promptInput).focus();
		}
	}

	private _renderReferenceCard(slot: HTMLElement, card: IParadisReferenceCard, isCurrent: boolean): void {
		const label = `${card.reference.owner}/${card.reference.repo} #${card.reference.number}`;
		const element = dom.append(slot, $('.pcw-d-ref'));
		const icon = dom.append(element, $('span'));
		icon.setAttribute('aria-hidden', 'true');
		const body = dom.append(element, $('.pcw-d-ref-body'));
		const title = dom.append(body, $('.pcw-d-ref-title'));
		const action = (kind: string, button: ParadisButton, run: () => void) => {
			this._refActions.set(`${kind}:${card.key}`, button.element);
			this._refStore.add(button);
			this._refStore.add(button.onDidClick(run));
		};
		const appendDismiss = () => {
			// allow-any-unicode-next-line
			const ariaLabel = localize('paradis.createWorktree.refDismissAria', "{0} を名前に使わない", label);
			action('dismiss', new ParadisButton(element, { kind: 'icon', small: true, icon: Codicon.close, ariaLabel, title: STR_REF_DISMISS }), () => {
				card.dismissed = true;
				if (this._refPick === card.key) {
					this._refPick = undefined;
				}
				this._onReferencesChanged();
			});
		};
		if (card.status === 'loading') {
			element.setAttribute('role', 'status');
			icon.className = ThemeIcon.asClassName(ThemeIcon.modify(Codicon.loading, 'spin'));
			title.classList.add('pcw-d-ref-muted');
			// allow-any-unicode-next-line
			title.textContent = localize('paradis.createWorktree.refLoading', "{0} を取得中…", label);
			appendDismiss();
			return;
		}
		const info = card.info;
		if (card.status === 'failed' || !info) {
			element.setAttribute('role', 'status');
			const missing = card.reason === 'notFound';
			icon.className = `${ThemeIcon.asClassName(missing ? Codicon.lock : Codicon.warning)} pcw-d-ref-warn`;
			title.textContent = missing
				// allow-any-unicode-next-line
				? localize('paradis.createWorktree.refNotFound', "{0} は見つからないか、読む権限がありません", label)
				// allow-any-unicode-next-line
				: localize('paradis.createWorktree.refFailed', "{0} を取得できませんでした", label);
			const reason = missing
				// allow-any-unicode-next-line
				? localize('paradis.createWorktree.refNotFoundSub', "gh にログインしているアカウントで読めるか確かめてください。")
				: card.reason === 'noGh'
					// allow-any-unicode-next-line
					? localize('paradis.createWorktree.refNoGhSub', "gh（GitHub CLI）が使えません。gh を入れて gh auth login を済ませると取れます。")
					: card.reason === 'rateLimited'
						// allow-any-unicode-next-line
						? localize('paradis.createWorktree.refRateLimitedSub', "GitHub の利用枠を使い切っています。しばらくしてから試してください。")
						// allow-any-unicode-next-line
						: localize('paradis.createWorktree.refUnreachableSub', "GitHub に届きませんでした。");
			dom.append(body, $('.pcw-d-ref-sub')).textContent = `${reason}${STR_REF_FALLBACK}`;
			action('retry', new ParadisButton(element, { kind: 'ghost', small: true, label: STR_RETRY }), () => {
				void this._lookupReferenceCard(card);
				this._onReferencesChanged();
			});
			appendDismiss();
			return;
		}
		const open = info.state === 'open';
		const iconId = info.kind === 'pr'
			? (info.state === 'draft' ? Codicon.gitPullRequestDraft : info.state === 'merged' ? Codicon.gitMerge : info.state === 'closed' ? Codicon.gitPullRequestClosed : Codicon.gitPullRequest)
			: (info.state === 'closed' ? Codicon.issueClosed : Codicon.issueOpened);
		icon.className = `${ThemeIcon.asClassName(iconId)}${open ? ' pcw-d-ref-open' : ''}`;
		// 題名は第三者の文: 改行・双方向制御を落としてから出す
		const cleanTitle = paradisCleanReferenceTitle(info.title);
		title.textContent = cleanTitle;
		// 2 行で切れる題名は、ポインタを重ねたときに全体を出す
		this._refStore.add(this.hoverService.setupDelayedHover(title, () => ({ content: cleanTitle })));
		const repository = this._selectedRepository;
		const parts = [label, info.kind === 'pr' ? STR_REF_PR : STR_REF_ISSUE];
		if (repository?.uri.scheme === Schemas.vscodeRemote && card.via !== undefined) {
			parts.push(card.via === 'remote' ? STR_REF_VIA_REMOTE : STR_REF_VIA_LOCAL);
		}
		parts.push(this._referenceUseText(isCurrent));
		if (card.branchMissing && info.branch) {
			// allow-any-unicode-next-line
			parts.push(localize('paradis.createWorktree.refBranchMissing', "元のブランチ {0} は origin に見つかりませんでした", info.branch));
		}
		// allow-any-unicode-next-line
		dom.append(body, $('.pcw-d-ref-sub')).textContent = parts.join(' · ');
		// 状態の名前は GitHub の画面の表記に合わせる
		const stateLabel = info.state === 'open' ? localize('paradis.createWorktree.refStateOpen', "Open")
			: info.state === 'draft' ? localize('paradis.createWorktree.refStateDraft', "Draft")
				: info.state === 'merged' ? localize('paradis.createWorktree.refStateMerged', "Merged")
					: localize('paradis.createWorktree.refStateClosed', "Closed");
		createParadisChip(element, stateLabel, open ? 'success' : 'neutral');
		if (!isCurrent) {
			action('pick', new ParadisButton(element, { kind: 'ghost', small: true, label: STR_REF_PICK }), () => {
				this._refPick = card.key;
				this._onReferencesChanged();
			});
		}
		appendDismiss();
	}

	/** カードの 2 行目の末尾: この Issue・PR を何に使うか（打った名前が勝つ）。 */
	private _referenceUseText(isCurrent: boolean): string {
		if (!isCurrent) {
			// allow-any-unicode-next-line
			return localize('paradis.createWorktree.refUnused', "名前には使いません");
		}
		const nameTyped = this._nameInput.value.trim().length > 0;
		// 番号をブランチ名に足すのは、新しいブランチで、ブランチ名を打っておらず、元のブランチも無いときだけ
		const numbersBranch = this._mode === 'new' && this._branchInput.value.trim().length === 0 && this._referenceSourceBranch() === undefined;
		if (nameTyped) {
			return numbersBranch
				// allow-any-unicode-next-line
				? localize('paradis.createWorktree.refUseNumberOnly', "番号だけブランチ名に使います（スペース名は打った名前）")
				// allow-any-unicode-next-line
				: localize('paradis.createWorktree.refUseTyped', "スペース名は打った名前を使います");
		}
		return numbersBranch
			// allow-any-unicode-next-line
			? localize('paradis.createWorktree.refUseBoth', "スペース名とブランチ名の番号に使います")
			// allow-any-unicode-next-line
			: localize('paradis.createWorktree.refUseName', "スペース名に使います");
	}

	/** git の一覧のパスに当たるスペース（今知っているワークツリー）。 */
	private _worktreeAt(path: string): IParadisWorktree | undefined {
		const repository = this._selectedRepository;
		if (!repository) {
			return undefined;
		}
		const host = this.resolveGitHost(repository.uri);
		const normalize = (value: string) => value.replace(/[\\/]+$/, '');
		return this.worktreeService.getDetectedWorktrees(repository.id).find(worktree => normalize(host.path(worktree.uri)) === normalize(path));
	}

	private _switchToInUse(main: boolean, worktree: IParadisWorktree | undefined): void {
		const repository = this._selectedRepository;
		this.dispose();
		if (main && repository) {
			void this.switchService.switchRepository(repository.id);
		} else if (worktree) {
			void this.switchService.switchToWorktree(worktree);
		}
	}
}

/** `{0}` などの所に値を `<code>` で差し込む（翻訳の文に名前を埋めるため。値は textContent で入れる）。 */
function paradisAppendWithCode(parent: HTMLElement, message: string, values: readonly string[]): void {
	const parts = message.split(/\{(?<index>\d+)\}/);
	parts.forEach((part, position) => {
		if (position % 2 === 0) {
			if (part) {
				parent.appendChild(dom.getWindow(parent).document.createTextNode(part));
			}
			return;
		}
		const value = values[Number(part)];
		if (value !== undefined) {
			dom.append(parent, $('code')).textContent = value;
		}
	});
}
