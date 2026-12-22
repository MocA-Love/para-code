/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// モバイルアプリ等、ダイアログUIを経由しない「新しいスペース（worktree）作成」の
// ヘッドレス実装。paradisCreateWorktreeDialog.ts の _doCreate と同じオーケストレーション
// （ブランチ命名: 手入力 > Copilot小型モデル > 決定的フォールバック → git worktree add →
// スペース切り替え → setup → 自動実行プリセット → エージェント起動）を、
// フォーム値を引数で受け取って実行する。UIへの依存（DOM・通知・レイアウト）を持たないため、
// paradisMobileWorkspaceProvider から instantiationService.invokeFunction で直接呼べる。

import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Schemas } from '../../../../base/common/network.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { paradisResolveExternalPath } from '../../../common/paradisPathUri.js';
import { paradisResolveWslAgentHome } from '../../../common/paradisWslAgentHome.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { ChatMessageRole, getTextResponseFromStream, ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { IAuthenticationService } from '../../../../workbench/services/authentication/common/authentication.js';
import { ITerminalEditorService, ITerminalInstance, ITerminalService, TerminalEditorLocation } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { ACTIVE_GROUP, SIDE_GROUP } from '../../../../workbench/services/editor/common/editorService.js';
import { IRemoteAgentService } from '../../../../workbench/services/remote/common/remoteAgentService.js';
import {
	IParadisCopilotUtilityRequest,
	IParadisCopilotUtilityResult,
	PARADIS_COPILOT_UTILITY_CHANNEL,
} from '../../copilotUtility/common/paradisCopilotUtility.js';
import { paradisRunAutoRunPresets } from '../../terminalPresets/browser/paradisTerminalPresets.contribution.js';
import { PARADIS_WORKSPACE_PRESET_FILE } from '../../terminalPresets/common/paradisTerminalPresets.js';
import { IParadisAgentModelCatalogService } from '../../agentModelCatalog/common/paradisAgentModelCatalog.js';
import { IParadisSpaceSectionsService } from '../common/paradisSpaceSections.js';
import { IParadisTerminalScopeService, IParadisWorkspaceRepository, IParadisWorkspaceSwitchService, IParadisWorktree, IParadisWorktreeService, paradisWorktreeStateKey } from '../common/paradisWorkspaceSwitch.js';
import {
	IParadisAddWorktreeRequest,
	IParadisAgentCommandTemplate,
	IParadisGitBranches,
	paradisBuildAgentCommand,
	paradisBuildWorktreeNames,
	paradisMobileFormAgents,
	paradisParseWorktreeNaming,
	paradisToBranchName,
	paradisToWorktreeTitle,
	paradisDeduplicateBranchName,
	paradisSanitizeBranchName,
	paradisShouldCreateDefaultTerminal,
} from '../common/paradisWorktreeCreate.js';
import { IParadisAddBranchWorktreeRequest, IParadisExistingBranchChoice, paradisPreTrustsExistingBranch } from '../common/paradisWorktreeExistingBranch.js';
import { IParadisCopyWorktreeIncludesRequest, IParadisWorktreeIncludeResult, PARADIS_WORKTREE_INCLUDE_FILE, paradisParseWorktreeIncludeConfig, paradisSummarizeWorktreeIncludeFailure, paradisSummarizeWorktreeIncludeSkips } from '../common/paradisWorktreeInclude.js';
import { paradisCompleteCreatedWorktree } from './paradisCreateWorktreeDialog.js';
import { IParadisWorktreeImage, paradisAgentImageMode } from '../common/paradisWorktreeImageAttach.js';
import { paradisWriteWorktreeImages } from '../browser/paradisWorktreeImageWrite.js';
import { paradisGetParkedTerminalEditorStateKey, paradisMarkTerminalEditorOpeningForScope } from '../browser/paradisTerminalEditorPark.js';
import { paradisReadWorkspaceLifecycleConfig, paradisRunWorkspaceLifecycleScript } from './paradisWorkspaceLifecycleService.js';
import { paradisGithubReferenceResolver, paradisWorktreeGitHostResolver, paradisWorktreeGitWriteHostResolver } from './paradisWorktreeGitChannelClient.js';
import { IParadisWorktreeNameReference, paradisDecideWorktreeNaming } from '../common/paradisWorktreeNaming.js';
import { paradisParseWorktreeOrigin } from '../common/paradisWorktreeOrigin.js';
import { PARADIS_RESUME_SESSION_ID_PATTERN, ParadisResumeAgent, ParadisResumeCli, paradisResumeAgentLabel } from '../../sessionResume/common/paradisSessionResume.js';
import { paradisPrepareAgentResumeCommand } from '../../sessionResume/electron-browser/paradisClaudeCodeModeResume.js';
import { IParadisPaneTokenService } from '../../agentBrowser/browser/paradisPaneTokenService.js';

/**
 * 命名にかけてよい合計時間。ここを過ぎたらフォールバック名で worktree 作成へ進む。
 *
 * 2経路を直列に試すので、前段が食い潰すと後段が実質0秒になる。前段には別途の上限を持たせて、
 * 残りを後段に回す。
 */
const NAMING_TOTAL_TIMEOUT_MS = 10_000;
/** Copilot API 経路（1段目）の上限。初回はエンドポイント探索とトークン発行で往復が増える。 */
const NAMING_COPILOT_TIMEOUT_MS = 5_000;
/** 残り時間がこれを下回ったら2段目は起動しない（結果を待てないリクエストを投げるだけになる）。 */
const NAMING_MIN_REMAINING_MS = 1_000;

/**
 * 作成の流れが、指示に貼った Issue・PR の題名を待つ上限（q.html Q684 の D2）。過ぎたら今までの付け方で進む
 * （取得そのものは裏で続き、次に同じ URL を貼ったときに使い回される）。
 */
const NAMING_REFERENCE_TIMEOUT_MS = 3_000;

/** 作成フォームの材料（モバイルの作成シート・エージェント起動シートが選択肢を組み立てるのに使う）。 */
export interface IParadisWorktreeCreateFormData {
	/** setupScript はリポジトリ直下の .paracode.json 定義（モバイル側のトグル表示用。無ければ未定義）。 */
	readonly repos: { id: string; name: string; branches: string[]; head?: string; setupScript?: string }[];
	/** エージェント定義一式（コマンドテンプレート・モデル/エフォート/権限の選択肢を含む）。 */
	readonly agents: IParadisAgentCommandTemplate[];
}

/** ヘッドレス作成の要求。ダイアログのフォーム値に対応する。 */
export interface IParadisHeadlessWorktreeRequest {
	readonly repositoryId: string;
	/** スペース名（表示名・任意。空ならディレクトリ名を流用）。 */
	readonly name?: string;
	/** ブランチ名（任意。空なら prompt からのLLM生成 → 決定的フォールバック）。 */
	readonly branch?: string;
	/** ベースブランチ（任意。空ならメインチェックアウトの現在ブランチ）。 */
	readonly baseRef?: string;
	/** エージェントへの指示（任意。ブランチ名の自動生成にも使う）。 */
	readonly prompt?: string;
	/** 起動するエージェントID（'none' または未指定で起動しない）。 */
	readonly agentId?: string;
	/** エージェント起動時のモデル（エージェント定義の models の id。未指定 = 既定 = フラグなし）。 */
	readonly modelId?: string;
	/** エージェント起動時のエフォート（エージェント定義の efforts の id。未指定 = 既定）。 */
	readonly effortId?: string;
	/** エージェント起動時の権限モード（エージェント定義の permissions の id。未指定 = 既定）。 */
	readonly permissionId?: string;
	/** false でリポジトリ定義の setup スクリプトをスキップする（既定 true）。 */
	readonly runSetup?: boolean;
	/**
	 * 新しいブランチを切らず、既存のブランチ（ローカルか origin）を開く。指定したときは `branch`・`baseRef` を使わず、
	 * ブランチ名の生成も重複回避の番号付けもしない。
	 */
	readonly existingBranch?: IParadisExistingBranchChoice;
	/**
	 * 指示に添えた画像（「新しいスペース」のダイアログから）。スペースを作った後、エージェントを起動する前に
	 * スペースの `.para-code/pasted-images/` へ書き、起動コマンドにパスで渡す。画像を渡せないエージェントでは使わない。
	 */
	readonly images?: readonly IParadisWorktreeImage[];
	/**
	 * 名前に使う Issue・PR（ダイアログのカードで選ばれているもの）。省くと、指示に最初に出てくる Issue・PR の URL を使う
	 * （モバイル・エージェントの create_space・定期実行）。打ったスペース名・ブランチ名が常に勝つ。題名は命名にだけ使い、
	 * エージェントへ渡す指示には足さない。
	 */
	readonly reference?: IParadisWorktreeNameReference;
	/** true なら、指示に Issue・PR の URL があっても名前に使わない（ダイアログのカードを閉じた）。 */
	readonly skipReference?: boolean;
	/**
	 * 作ったスペースを入れるスペースのセクションの id（一覧のセクションの「+」と、ダイアログの「セクション」の欄から）。
	 * 省くとセクションなし。作っている間に消えたセクションなら、セクションなしのままになる。
	 */
	readonly sectionId?: string;
	/**
	 * worktree を置く親のディレクトリ（エージェントの create_space の location）。省くと既定の置き場所。置いてよい場所かは
	 * 呼び出し側が確かめる。
	 */
	readonly worktreeParent?: URI;
}

export interface IParadisHeadlessWorktreeResult {
	readonly name: string;
	readonly branch: string;
	/** worktree自体は作成できたが後続（setup・エージェント起動等）が失敗した場合の警告。 */
	readonly warning?: string;
}

/** 作成フローの進行段階。キューサービスがトースト/サイドバーの工程表示に使う。 */
export type ParadisWorktreeCreateStage = 'naming' | 'creating' | 'setup' | 'starting';

/** バックグラウンド作成時に進行状況を受け取るコールバック。 */
export interface IParadisWorktreeCreateFlowCallbacks {
	/** 各工程の開始時に呼ばれる。 */
	onStage?(stage: ParadisWorktreeCreateStage): void;
	/** ブランチ名（＝表示名）が確定した時点で呼ばれる。LLM生成の完了を待つため naming の後になる。 */
	onNameResolved?(name: string, branch: string): void;
	/** `git worktree add` が完了し、一覧に実体の行が出せるようになった時点で呼ばれる。 */
	onWorktreeCreated?(stateKey: string): void;
}

export interface IParadisWorktreeCreateFlowOptions {
	/** true なら作成完了後に新スペースへ切り替える（従来のダイアログ/モバイルの挙動）。 */
	readonly switchToCreated: boolean;
	readonly callbacks?: IParadisWorktreeCreateFlowCallbacks;
	/**
	 * true なら、作るターミナルが利用者のフォーカスを奪わない（エージェントや定期実行など、
	 * 利用者の操作と関係ない時刻に作るとき）。既定は従来どおり。
	 */
	readonly preserveFocus?: boolean;
	/**
	 * false なら自動実行プリセットを走らせない。プリセットは `.paracode.json` からも来るので、
	 * エージェントの依頼で作るときはサンドボックスの外でコマンドを走らせないよう止める。既定は true。
	 */
	readonly runAutoRunPresets?: boolean;
}

export interface IParadisWorktreeCreateFlowResult extends IParadisHeadlessWorktreeResult {
	/** 作成された worktree（完了通知の「切り替える」アクションに使う）。 */
	readonly worktree: IParadisWorktree;
	/** エージェントを起動したターミナル。エージェントを起動しなかった・起動前に失敗した場合は undefined。 */
	readonly agent?: IParadisLaunchedAgentTerminal;
	/**
	 * `warning` のうち、セットアップの失敗ではない知らせ（宣言したファイルの持ち込み（G-06）と、添えた画像を
	 * スペースへ書けなかったこと）。これだけのときに専用の文を出すため。
	 */
	readonly includeWarning?: string;
}

/**
 * エージェントを起動したターミナルの識別子。
 *
 * 起動後にそのエージェントへ何かを送る・状態を追う側（定期実行・操作ツール・Design Mode の
 * 送り先など）が、ターミナルの一覧を探し直さずに済むように返す。
 */
export interface IParadisLaunchedAgentTerminal {
	/** このウィンドウの `ITerminalInstance.instanceId`。別ウィンドウ・再起動後には通じない。 */
	readonly instanceId: number;
	/**
	 * ペイントークン（シェルの `PARA_CODE_TERMINAL_PANE_ID`）。hook や MCP がどのペインから来たかを
	 * 名乗るのに使う値で、shared process 側の状態もこれで引ける。割り当てられていない場合は undefined。
	 *
	 * **秘密に準じて扱う。** これを知っていればそのペインを名乗って hook を送れるので、ログや
	 * モバイルへの応答にそのまま載せない。
	 */
	readonly paneToken: string | undefined;
}

function paradisDescribeLaunchedAgent(paneTokenService: IParadisPaneTokenService, instance: ITerminalInstance): IParadisLaunchedAgentTerminal {
	return { instanceId: instance.instanceId, paneToken: paneTokenService.getTokenForInstance(instance.instanceId) };
}

/** 設定 paradis.workspaceSwitch.agents（無ければ既定＋CLI から取ったモデル候補）からエージェント定義を得る（ダイアログの _agents と同じ規則）。 */
export function paradisConfiguredAgents(modelCatalogService: IParadisAgentModelCatalogService): readonly IParadisAgentCommandTemplate[] {
	return modelCatalogService.getAgentTemplates();
}

/**
 * worktree を置く親のディレクトリの既定（ダイアログの _computeWorktreeUri と同じ規則）。設定 `worktreeRoot` があれば
 * `<設定の場所>/<リポジトリ名>`、無ければ `<リポジトリの隣>/<リポジトリ名>-worktrees`。
 */
export function paradisDefaultWorktreeParent(configurationService: IConfigurationService, repository: IParadisWorkspaceRepository): URI {
	const configuredRoot = (configurationService.getValue<string>('paradis.workspaceSwitch.worktreeRoot') ?? '').trim();
	if (configuredRoot.length > 0) {
		// 設定値はリポジトリと同じ名前空間で解決する (ダイアログ側の _computeWorktreeUri と同じ理由)
		const root = paradisResolveExternalPath(dirname(repository.uri), configuredRoot);
		if (root) {
			return joinPath(root, basename(repository.uri));
		}
	}
	return joinPath(dirname(repository.uri), `${basename(repository.uri)}-worktrees`);
}

/** worktree の作成先ディレクトリを決める。`parent` があればその中（エージェントの create_space の location）。 */
function computeWorktreeUri(configurationService: IConfigurationService, repository: IParadisWorkspaceRepository, dirName: string, parent?: URI): URI {
	return joinPath(parent ?? paradisDefaultWorktreeParent(configurationService, repository), dirName);
}

// 見出しは一覧の表示専用なので日本語にする。ブランチ名は git の ref と worktree のディレクトリ名に
// なるため ASCII のままにすること（日本語ディレクトリは Windows やツールチェーンで事故る）。
// 2行を1回の応答で返させて、往復を増やさずに両方を得る。
const WORKTREE_NAMING_INSTRUCTION = [
	'Name a development task. Reply with exactly two lines and nothing else:',
	'Title: a short natural title for the task, in the same language as the task description, at most 20 characters, no quotes, no markdown, no trailing punctuation',
	'Branch: a git branch name, kebab-case, lowercase ascii letters/digits/hyphens, at most 30 characters, no quotes, no slashes',
].join('\n');

/** Copilot へ送る依頼文の上限。長い依頼文ほど命名が効かない、という逆転を避けるために切り詰める。 */
const NAMING_PROMPT_MAX_CHARS = 2_000;

/** 命名モデルの1回の応答を、表示用の見出しと git ブランチ名へ分解する。 */
interface IParadisWorktreeNaming {
	/** 一覧に出す見出し（日本語）。整形できなければ undefined。 */
	readonly title?: string;
	/** git ブランチ名。ブランチ名として使えなければ undefined。 */
	readonly branch?: string;
}

/**
 * 応答を見出しとブランチ名に割り、それぞれの制約で整える。
 *
 * ブランチ名が取れなかった応答も見出しだけは返す。ブランチ名は日付フォールバックで必ず作れる一方、
 * 見出しは他に作りようがないので、片方が駄目でももう片方を捨てない。
 */
function toWorktreeNaming(text: string | undefined): IParadisWorktreeNaming | undefined {
	const parsed = paradisParseWorktreeNaming(text);
	const title = paradisToWorktreeTitle(parsed.title);
	const branch = paradisToBranchName(parsed.branch);
	return title === undefined && branch === undefined ? undefined : { title, branch };
}

/**
 * GitHub のトークンで Copilot の小型モデルを直接叩いてブランチ名を作る。
 *
 * renderer の ILanguageModelsService（vendor: 'copilot'）は Copilot Chat 拡張がモデルを登録し終えて
 * いないと黙って0件を返し、GitHub にログイン済みでも命名が効かないことがある。こちらは shared process
 * 側で CAPI を直接叩く（コミットメッセージ生成と同じ経路）ので、拡張の起動状態に左右されない。
 */
async function generateWorktreeNamingViaCopilotApi(
	authenticationService: IAuthenticationService,
	sharedProcessService: ISharedProcessService,
	logService: ILogService,
	prompt: string,
): Promise<IParadisWorktreeNaming | undefined> {
	try {
		const githubToken = await paradisFindGithubAccessToken(authenticationService);
		if (!githubToken) {
			return undefined;
		}
		const result = await sharedProcessService.getChannel(PARADIS_COPILOT_UTILITY_CHANNEL)
			.call<IParadisCopilotUtilityResult>('complete', [{
				githubToken,
				messages: [
					{ role: 'system', content: WORKTREE_NAMING_INSTRUCTION },
					{ role: 'user', content: `Task: ${prompt.slice(0, NAMING_PROMPT_MAX_CHARS)}` },
				],
			} satisfies IParadisCopilotUtilityRequest]);
		return toWorktreeNaming(result?.text);
	} catch (error) {
		logService.info('[ParadisWorktreeHeadlessCreate] Copilot API naming unavailable, falling back', error);
		return undefined;
	}
}

/** Copilot のセッショントークン発行に必要なスコープ（platform/agentHost の gitHubCopilotResource と同じ）。 */
const GITHUB_COPILOT_SCOPES = ['read:user', 'user:email'];

/**
 * ログイン済みの GitHub セッションから、Copilot に使えそうなアクセストークンを1つ選ぶ。
 *
 * スコープ指定の `getSessions` は**完全一致**（github-authentication の実装）なので、ちょうど
 * `read:user`+`user:email` のセッションを探しても普通は0件になる。かといって「両方を含むもの」に
 * 絞ると、`read:user` だけのセッション（Copilot 系の拡張が作る典型形）まで落ちてしまう。
 * そこで絞り込まず、必要スコープの一致数で並べて一番近いものを採る。
 *
 * 素朴に先頭を採ると、`repo` だけのセッション（git 連携が作る）や Copilot 契約の無い別アカウントを
 * 引いて 401 になり、「たまに命名が効かない」が残る。一方で、このリポジトリのどのコードも
 * `read:user`/`user:email` 付きのセッションを作らない（実際のスコープはサインインした拡張が決める）ため、
 * 一致数0でも最後は手持ちで試す。ここで諦めると機能ごと死ぬ。
 *
 * 考え方は upstream の resolveTokenForResource と同じだが、あちらは agentHost 専用の深い階層にあり
 * 取り込み時のコンフリクト面になるので import せず、同じ選び方をここに持つ。
 * サインイン画面は出さない（命名のためにログインを迫らない）。
 */
async function paradisFindGithubAccessToken(authenticationService: IAuthenticationService): Promise<string | undefined> {
	const sessions = await authenticationService.getSessions('github');
	let best: { token: string; hits: number; extras: number } | undefined;
	for (const session of sessions) {
		const scopes = new Set(session.scopes);
		const hits = GITHUB_COPILOT_SCOPES.filter(scope => scopes.has(scope)).length;
		const extras = scopes.size;
		if (!best || hits > best.hits || (hits === best.hits && extras < best.extras)) {
			best = { token: session.accessToken, hits, extras };
		}
	}
	return best?.token;
}

/** Copilot Chat 拡張が登録した小型モデル経由で命名する（Copilot API 経路が使えない場合の二段目）。 */
async function generateWorktreeNaming(languageModelsService: ILanguageModelsService, logService: ILogService, prompt: string, timeoutMs: number): Promise<IParadisWorktreeNaming | undefined> {
	try {
		const modelIds = await languageModelsService.selectLanguageModels({ vendor: 'copilot', id: 'copilot-utility-small' });
		if (modelIds.length === 0) {
			return undefined;
		}
		const cts = new CancellationTokenSource();
		try {
			const request = (async () => {
				const response = await languageModelsService.sendChatRequest(modelIds[0], undefined, [{
					role: ChatMessageRole.User,
					content: [{
						type: 'text',
						value: `${WORKTREE_NAMING_INSTRUCTION}\n\nTask: ${prompt.slice(0, NAMING_PROMPT_MAX_CHARS)}`,
					}],
				}], {}, cts.token);
				return getTextResponseFromStream(response);
			})();
			return toWorktreeNaming(await raceTimeout(request, timeoutMs, () => cts.cancel()));
		} finally {
			cts.dispose();
		}
	} catch (error) {
		logService.info('[ParadisWorktreeHeadlessCreate] LLM naming unavailable, falling back', error);
		return undefined;
	}
}

/**
 * LLM がどれも使えない場合のフォールバック名。
 *
 * まずユーザーが自分で書いた文字（スペース名 → 依頼文）からブランチ名を作る。日時だけの名前
 * （para-0729-2013）は一意ではあるが、ブランチ一覧で中身が全く分からないため最後の手段にする。
 */
function fallbackBranchName(seeds: readonly (string | undefined)[]): string {
	for (const seed of seeds) {
		const candidate = paradisToBranchName(seed);
		if (candidate) {
			return candidate;
		}
	}
	const now = new Date();
	const pad = (value: number) => String(value).padStart(2, '0');
	return `para-${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** 作成フォームの材料（リポジトリ一覧＋各ブランチ＋エージェント定義）を集める。 */
export async function paradisGetWorktreeCreateForm(accessor: ServicesAccessor, options?: { readonly agentsOnly?: boolean }): Promise<IParadisWorktreeCreateFormData> {
	const switchService = accessor.get(IParadisWorkspaceSwitchService);
	const modelCatalogService = accessor.get(IParadisAgentModelCatalogService);
	const fileService = accessor.get(IFileService);
	const logService = accessor.get(ILogService);
	// リポジトリごとに git を動かすマシンが違いうる（接続中でも手元のリポジトリを混ぜられる）
	const resolveGitHost = paradisWorktreeGitHostResolver(accessor);
	// モバイルのチャットがモデルの候補だけを欲しいときは、リポジトリごとの git を動かさない
	const repositories = options?.agentsOnly ? [] : switchService.repositories;
	const repos = await Promise.all(repositories.map(async r => {
		const host = resolveGitHost(r.uri);
		let branches: IParadisGitBranches = { branches: [], head: undefined };
		try {
			branches = await host.channel.call<IParadisGitBranches>('listBranches', [host.path(r.uri)]);
		} catch (error) {
			logService.warn('[ParadisWorktreeHeadlessCreate] listBranches failed', r.name, error);
		}
		// setupスクリプトの有無と内容（モバイルの「setupスクリプトを実行」トグルの表示材料）。
		// 読み取り失敗は「無し」扱いでフォーム本体を巻き添えにしない。
		let setupScript: string | undefined;
		try {
			setupScript = (await paradisReadWorkspaceLifecycleConfig(fileService, r.uri)).setupScript?.trim() || undefined;
		} catch (error) {
			logService.warn('[ParadisWorktreeHeadlessCreate] read lifecycle config failed', r.name, error);
		}
		return {
			id: r.id, name: r.name, branches: [...branches.branches],
			...(branches.head !== undefined ? { head: branches.head } : {}),
			...(setupScript !== undefined ? { setupScript } : {}),
		};
	}));
	// エージェント定義はテンプレートごと渡す（モバイル側がモデル/エフォート/権限の選択UIと
	// コマンドプレビューをPC側と同じ材料で組み立てるため）。設定由来のplain JSONなのでそのまま送れる。
	// モバイルの起動フォームにまだ出さないエージェント（paradisMobileFormAgents）は除く
	const agents = paradisMobileFormAgents(paradisConfiguredAgents(modelCatalogService)).map(agent => ({ ...agent }));
	// 今わかっている一覧で答え、裏で CLI の一覧を取り直す（次に取りに来たときに新しい候補が並ぶように）。
	// 取り直しは同時に1つだけで、shared process は 60 秒は同じ結果を使い回すので、毎回呼んでよい
	modelCatalogService.refresh();
	return { repos, agents };
}

/**
 * モバイルから会話の途中で切り替えてよい Claude のモデル（新しいスペースの候補に、絞る前の CLI の一覧を足したもの）。
 * {@link paradisGetWorktreeCreateForm} と同じく、今わかっている一覧で答えて裏で CLI の一覧を取り直す。
 */
export function paradisGetSwitchableClaudeModels(accessor: ServicesAccessor): readonly { readonly id: string; readonly resolvedModel?: string; readonly cliVersion?: string }[] {
	const modelCatalogService = accessor.get(IParadisAgentModelCatalogService);
	const models = modelCatalogService.getSwitchableModels('claude');
	modelCatalogService.refresh();
	return models;
}

/** 既存ワークスペース（スペース）へのエージェント起動要求（モバイルの起動シートから）。 */
export interface IParadisAgentLaunchInWorkspaceRequest {
	/** 起動先のルートディレクトリ。 */
	readonly rootUri: URI;
	/**
	 * ワークスペースの状態キー（リポジトリid または worktree:...）。ターミナルのスコープ付けに使う。
	 * undefined はスペースを使っていないウィンドウ（今のウィンドウにそのまま開く。preserveFocus なら裏のタブとして開く）。
	 */
	readonly stateKey: string | undefined;
	readonly agentId: string;
	readonly prompt?: string;
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	/** 固定の一覧から組み立てた追加の引数（IParadisAgentLaunchOptions.extraFlags。文字列は引用済み、配列はシェルに合わせて引用する）。 */
	readonly extraFlags?: string | readonly string[];
	/**
	 * true なら新しいターミナルが利用者のフォーカスを奪わない（今のスペースへ起動しても前に出さない）。
	 * エージェントや定期実行のように、利用者の入力の最中に起動しうる呼び出し元が使う。既定は従来どおり。
	 */
	readonly preserveFocus?: boolean;
	/** `side` なら今のエディタグループの横（右）に開いて前に出す（ターミナルの右クリックの「別の Agent に引き継ぐ」）。`preserveFocus` とは併用しない。 */
	readonly placement?: 'side';
	/**
	 * ターミナルができてトークンが決まった後、エージェントのコマンドを送る前に呼ぶ。false を返すとコマンドを送らずに
	 * ターミナルを閉じ、起動をやめる（例外を投げる）。Bot の起動が、エージェントの MCP の接続より先にペインを
	 * Bot として知らせるのに使う（接続のときの道具の一覧に Bot の道具を載せるため）。
	 */
	readonly beforeCommand?: (terminal: IParadisLaunchedAgentTerminal) => Promise<boolean>;
}

/**
 * 利用者の操作を乱さずにエディタへ開くときの場所。`preserveFocus` だけではタブがアクティブになり、
 * 直前に打っていたターミナルが裏へ回って打鍵が失われるので、裏のタブとして開く（`paradisInactive`）。
 */
function paradisBackgroundEditorLocation(): TerminalEditorLocation {
	// 毎回作り直す: terminalService の `_getEditorOptions` は渡した場所の `viewColumn` を実際のグループへ書き換える
	return { viewColumn: ACTIVE_GROUP, preserveFocus: true, paradisInactive: true };
}

/** スペースを使っていないウィンドウで、エディタエリアのターミナルを前に出さずに裏のタブとして開く（PTY の起動を待つ）。 */
async function paradisOpenBackgroundEditorTerminal(terminalService: ITerminalService, rootUri: URI): Promise<ITerminalInstance> {
	const instance = await terminalService.createTerminal({ cwd: rootUri, location: paradisBackgroundEditorLocation() });
	await instance.processReady;
	return instance;
}

/**
 * スペースへエディタエリアのターミナルを開き、そのスペースの持ち物にする。
 * park は persistentProcessId の確定とエディタを開き切ることが前提なので、この順で待つ。
 * スペースが今のスペースでなければ、割り当てた時点で park される。
 */
export async function paradisOpenEditorTerminalInSpace(
	services: { readonly terminalService: ITerminalService; readonly terminalEditorService: ITerminalEditorService; readonly terminalScopeService: IParadisTerminalScopeService },
	rootUri: URI,
	stateKey: string,
	preserveFocus: boolean,
): Promise<ITerminalInstance> {
	const instance = await services.terminalService.createTerminal({
		cwd: rootUri,
		location: preserveFocus ? paradisBackgroundEditorLocation() : TerminalLocation.Editor,
	});
	await paradisPlaceEditorTerminalInSpace(services, instance, stateKey, preserveFocus ? paradisBackgroundEditorLocation() : undefined);
	return instance;
}

/**
 * 作ったばかりのエディタターミナルを、PTY の起動を待ってからエディタで開き、スペースへ割り当てる。
 *
 * この間にスペースの切り替えが走ると、切り替えはエディタに残った端末を park して切り離す。
 * 行き先のスペースを知らせておけば、切り替えは開き終わるのを待ってから行き先の台帳へ入れる。
 * 待ちきれずに先に park されたときは、エディタを開き直そうとすると別のウィンドウの端末と
 * 見なされて失敗する（`requestDetachInstance`）。park 済みなら端末は行き先の台帳にあり、
 * 生きたまま行き先のスペースで出てくるので、開き直しはしない。
 */
async function paradisPlaceEditorTerminalInSpace(
	services: { readonly terminalEditorService: ITerminalEditorService; readonly terminalScopeService: IParadisTerminalScopeService },
	instance: ITerminalInstance,
	stateKey: string,
	location: TerminalEditorLocation | undefined,
): Promise<void> {
	const settled = new DeferredPromise<void>();
	const opening = paradisMarkTerminalEditorOpeningForScope(instance, stateKey, settled.p);
	// 起動前に閉じられた端末の `processReady` は解決しない。待ち続けると呼び出し元（MCP・スマホ）が
	// 返らず、開いている途中の印も残り続ける。
	const disposed = Event.toPromise(instance.onDisposed);
	try {
		if (!instance.isDisposed) {
			await Promise.race([instance.processReady, disposed]);
		}
		if (instance.isDisposed) {
			throw new Error('The terminal was closed before it started.');
		}
		if (paradisGetParkedTerminalEditorStateKey(instance.instanceId) === undefined) {
			try {
				await services.terminalEditorService.openEditor(instance, location);
			} catch (error) {
				if (paradisGetParkedTerminalEditorStateKey(instance.instanceId) === undefined) {
					throw error;
				}
			}
		}
		services.terminalScopeService.assignInstanceScope(instance.instanceId, stateKey);
	} finally {
		disposed.cancel();
		opening.dispose();
		settled.complete();
	}
}

/**
 * 起動コマンドを組み立てる。組み立てられない（シェルの種類が分からず安全に引用できない指示など）ときは、
 * そのために開いたターミナルを閉じてから投げる（何も起動していない空のシェルを残さない）。
 * シェルの種類は開いた後でないと分からないので、先に確かめることはできない。
 */
/** {@link IParadisAgentLaunchInWorkspaceRequest.beforeCommand} を呼ぶ。断られたらターミナルを閉じて投げる。 */
async function paradisRunBeforeCommand(paneTokenService: IParadisPaneTokenService, instance: ITerminalInstance, beforeCommand: IParadisAgentLaunchInWorkspaceRequest['beforeCommand']): Promise<void> {
	if (beforeCommand === undefined) {
		return;
	}
	let proceed = false;
	try {
		proceed = await beforeCommand(paradisDescribeLaunchedAgent(paneTokenService, instance));
	} finally {
		if (!proceed) {
			instance.dispose();
		}
	}
	if (!proceed) {
		throw new Error('the launch was cancelled before the agent started');
	}
}

function paradisBuildCommandOrClose(instance: ITerminalInstance, build: () => string): string {
	try {
		return build();
	} catch (error) {
		instance.dispose();
		throw error;
	}
}

/** シェルの種類が届くのを待つ上限。 */
const SHELL_TYPE_WAIT_MS = 2_000;

/**
 * 指示にバックスラッシュがあり、シェルの種類がまだ届いていないときだけ、少し待つ。
 * 種類は pty host がプロセス名から調べて後から送ってくるので、`processReady` の直後にはまだ無いことがある。
 * 種類が分からないままだと引用を決められず起動を断ることになるため、その前に届く機会を与える。
 */
async function paradisWaitForShellTypeIfNeeded(instance: ITerminalInstance, prompt: string | undefined): Promise<void> {
	if (instance.shellType !== undefined || !(prompt ?? '').includes('\\')) {
		return;
	}
	const arrived = Event.toPromise(Event.filter(instance.onDidChangeShellType, type => type !== undefined));
	await raceTimeout(arrived, SHELL_TYPE_WAIT_MS, () => arrived.cancel());
}

/**
 * 既存ワークスペースに新しいターミナルを作り、エージェントCLIを起動する。
 * worktree作成フローの launchAgent 工程と同じ規則（パネル側に作成・非アクティブスコープは
 * assignInstanceScope で即park・paneトークン自動注入で稼働状態表示が効く）で、
 * ワークスペース作成を伴わない分だけを切り出したもの。
 */
export async function paradisLaunchAgentInWorkspace(accessor: ServicesAccessor, request: IParadisAgentLaunchInWorkspaceRequest): Promise<IParadisLaunchedAgentTerminal> {
	const modelCatalogService = accessor.get(IParadisAgentModelCatalogService);
	const paneTokenService = accessor.get(IParadisPaneTokenService);
	const terminalService = accessor.get(ITerminalService);
	const terminalEditorService = accessor.get(ITerminalEditorService);
	const terminalScopeService = accessor.get(IParadisTerminalScopeService);
	const switchService = accessor.get(IParadisWorkspaceSwitchService);
	const agent = paradisConfiguredAgents(modelCatalogService).find(candidate => candidate.id === request.agentId);
	if (!agent) {
		throw new Error(`unknown agent: ${request.agentId}`);
	}
	if (request.preserveFocus === true) {
		// 利用者の入力を横取りしない: 前に出さず、setActiveInstance も呼ばない。スペースを使っていないウィンドウでは、
		// スペースへ割り当てずに今のウィンドウの裏のタブとして開く（スマホから起こした Bot の会話。すぐ裏に回す）
		const background = request.stateKey !== undefined
			? await paradisOpenEditorTerminalInSpace({ terminalService, terminalEditorService, terminalScopeService }, request.rootUri, request.stateKey, true)
			: await paradisOpenBackgroundEditorTerminal(terminalService, request.rootUri);
		await paradisWaitForShellTypeIfNeeded(background, request.prompt);
		const backgroundCommand = paradisBuildCommandOrClose(background, () => paradisBuildAgentCommand(agent, (request.prompt ?? '').trim(), background.shellType, {
			modelId: request.modelId,
			effortId: request.effortId,
			permissionId: request.permissionId,
			extraFlags: request.extraFlags,
		}));
		await paradisRunBeforeCommand(paneTokenService, background, request.beforeCommand);
		await background.sendText(backgroundCommand, true);
		return paradisDescribeLaunchedAgent(paneTokenService, background);
	}
	// 横に開くときは、作るときと開き切るときに同じ場所を渡す（1 回目で実際のグループへ書き換わる）
	const sideLocation: TerminalEditorLocation | undefined = request.placement === 'side' ? { viewColumn: SIDE_GROUP } : undefined;
	const instance = await terminalService.createTerminal({
		cwd: request.rootUri,
		location: sideLocation ?? TerminalLocation.Editor,
	});
	if (sideLocation !== undefined && request.stateKey !== undefined && request.stateKey === switchService.activeStateKey) {
		// 今のスペースで横に開いて前に出す。createTerminal は openEditor の完了を待たないので、開き切ってから割り当てる
		await paradisPlaceEditorTerminalInSpace({ terminalEditorService, terminalScopeService }, instance, request.stateKey, sideLocation);
		terminalService.setActiveInstance(instance);
	} else if (request.stateKey !== undefined && request.stateKey !== switchService.activeStateKey) {
		// PC側で非表示のワークスペース向け: スコープを付け替えて即parkさせる（表示を乱さない）。
		// エディタターミナルの park は persistentProcessId が確定していないと失敗するため
		// PTY 起動を待ってから assign する。あわせて createTerminal は openEditor の完了を
		// 待たないため先に開き切らせる。
		await paradisPlaceEditorTerminalInSpace({ terminalEditorService, terminalScopeService }, instance, request.stateKey, undefined);
	} else {
		// PCのアクティブワークスペース向け: エディタタブとしてそのまま見える
		terminalService.setActiveInstance(instance);
	}
	await instance.processReady;
	await paradisWaitForShellTypeIfNeeded(instance, request.prompt);
	const command = paradisBuildCommandOrClose(instance, () => paradisBuildAgentCommand(agent, (request.prompt ?? '').trim(), instance.shellType, {
		modelId: request.modelId,
		effortId: request.effortId,
		permissionId: request.permissionId,
		extraFlags: request.extraFlags,
	}));
	await paradisRunBeforeCommand(paneTokenService, instance, request.beforeCommand);
	await instance.sendText(command, true);
	return paradisDescribeLaunchedAgent(paneTokenService, instance);
}

export interface IParadisResumeAgentInWorkspaceRequest {
	readonly rootUri: URI;
	readonly stateKey: string;
	readonly agent: ParadisResumeAgent;
	readonly cli?: ParadisResumeCli;
	readonly sessionId: string;
	readonly dangerouslyBypassPermissions?: boolean;
	/**
	 * 権限の確認を必ず残す（スマホからの再開。Q121）。会話を始めたときの控えに確認を省くフラグがあっても、確認ありで起動する。
	 */
	readonly keepPermissionChecks?: boolean;
	/**
	 * Codex の会話が見つかったホーム（既定のホームを含む）。この PC のターミナルに限り `CODEX_HOME`
	 * として渡し、選んでいるアカウントより優先する（その会話はそのホームにしか無いことがあるため）。
	 */
	readonly codexHome?: string;
	/**
	 * 利用者の操作を乱さずに開く（今のスペースでも裏のタブとして開き、フォーカスを移さない）。スマホから再開する
	 * とき（W2-29）に使う。今の PC の画面を切り替えない。
	 */
	readonly preserveFocus?: boolean;
	/**
	 * `fork` なら CLI の分岐（Claude Code は `--resume <id> --fork-session`、Codex は `codex fork <id>`）で、同じ会話から
	 * 分かれた新しい会話として始める。既定は `resume`。
	 */
	readonly mode?: 'resume' | 'fork';
	/** `side` なら今のエディタグループの横（右）に開く（ターミナルの右クリックの「Agent セッションをフォーク」）。 */
	readonly placement?: 'side';
}

/** 検証済みのセッションIDで、指定スペースのエディタターミナルへresumeコマンドを送る。 */
export async function paradisResumeAgentInWorkspace(accessor: ServicesAccessor, request: IParadisResumeAgentInWorkspaceRequest): Promise<IParadisLaunchedAgentTerminal> {
	if (!PARADIS_RESUME_SESSION_ID_PATTERN.test(request.sessionId)) {
		throw new Error('Invalid agent session id.');
	}
	const paneTokenService = accessor.get(IParadisPaneTokenService);
	const terminalService = accessor.get(ITerminalService);
	const terminalEditorService = accessor.get(ITerminalEditorService);
	const terminalScopeService = accessor.get(IParadisTerminalScopeService);
	const switchService = accessor.get(IParadisWorkspaceSwitchService);
	// IDは上のホワイトリストを通り、実行ファイルと引数位置も固定。シェル文字を含まない。Code Mode で始めた Claude Code の
	// 会話にだけ、固定の設定（JSON か、会話のあるマシンが書いたファイルのパス）をシェルに合わせて引用して足す。
	// Code Mode かどうかは会話のあるマシンに聞く。ターミナルを開く前に聞き始め、開いた後の待ちを増やさない。
	const resumeCommandFor = paradisPrepareAgentResumeCommand(
		{ sharedProcessService: accessor.get(ISharedProcessService), remoteAgentService: accessor.get(IRemoteAgentService), logService: accessor.get(ILogService) },
		request.rootUri.scheme === Schemas.vscodeRemote,
		{
			agent: request.agent, sessionId: request.sessionId, mode: request.mode ?? 'resume', dangerouslyBypassPermissions: request.dangerouslyBypassPermissions, cli: request.cli,
			...(request.keepPermissionChecks === true ? { keepPermissionChecks: true } : {}),
			cwd: request.rootUri.scheme === Schemas.file ? request.rootUri.fsPath : request.rootUri.path,
		});
	const wsl = paradisResolveWslAgentHome(request.rootUri.fsPath);
	const codexHome = request.agent === 'codex' && request.rootUri.scheme === Schemas.file && request.codexHome !== undefined && isAbsolute(request.codexHome)
		? request.codexHome
		: undefined;
	const preserveFocus = request.preserveFocus === true;
	// 横に開くときは、作るときと開き切るときに同じ場所を渡す（1 回目で実際のグループへ書き換わるので、横のグループが 2 つできない）
	const sideLocation: TerminalEditorLocation | undefined = !preserveFocus && request.placement === 'side' ? { viewColumn: SIDE_GROUP } : undefined;
	const location = preserveFocus ? paradisBackgroundEditorLocation() : sideLocation ?? TerminalLocation.Editor;
	const instance = await terminalService.createTerminal(wsl === undefined
		? { cwd: request.rootUri, location, ...(codexHome !== undefined ? { config: { env: { CODEX_HOME: codexHome } } } : {}) }
		: {
			config: {
				name: paradisResumeAgentLabel(request.agent),
				executable: 'wsl.exe',
				// cwdとdistroはargv/位置引数で渡す。シェル文字列へ埋め込まない。
				args: ['-d', wsl.distro, '-e', 'sh', '-c', 'cd -- "$0" && exec "${SHELL:-/bin/bash}" -l', wsl.linuxCwd],
			},
			location,
		});
	// createTerminal は Editor Terminal の openEditor 完了を待たない。スペース切り替え直後に
	// setActiveInstance だけ行うと、切り替え先のエディタタブとして表示されないことがあるため、
	// PTY とエディタの準備を明示的に待ってから対象スコープへ割り当てる。
	await paradisPlaceEditorTerminalInSpace({ terminalEditorService, terminalScopeService }, instance, request.stateKey, preserveFocus ? paradisBackgroundEditorLocation() : sideLocation);
	if (!preserveFocus && request.stateKey === switchService.activeStateKey) {
		terminalService.setActiveInstance(instance);
	}
	const command = await resumeCommandFor(instance);
	if (command === undefined) {
		throw new Error('Invalid agent session id.');
	}
	await instance.sendText(command, true);
	return paradisDescribeLaunchedAgent(paneTokenService, instance);
}

/**
 * worktree（スペース）をヘッドレスに作成する。成功時は表示名と確定ブランチ名を返す。
 * worktree作成後の後続処理（setup・自動実行・エージェント起動）の失敗は warning として
 * 返し、作成自体は成功扱いにする（ダイアログの「作成されましたが〜」通知と同じ方針）。
 * モバイル発の作成では従来どおり作成後に新スペースへ切り替える。
 */
export async function paradisCreateWorktreeHeadless(accessor: ServicesAccessor, request: IParadisHeadlessWorktreeRequest): Promise<IParadisHeadlessWorktreeResult> {
	// 結果はモバイルへの応答にそのまま広げられる。ペイントークンを端末の外へ出さないよう、
	// 起動したエージェントの識別子はここで落とす（使うのは PC 内の呼び出し側だけ）。
	const { agent: _agent, ...result } = await paradisRunWorktreeCreateFlow(accessor, request, { switchToCreated: true });
	return result;
}

/** 知らせを改行でつなぐ。どれも無ければ undefined。 */
function paradisJoinWarnings(...warnings: readonly (string | undefined)[]): string | undefined {
	const present = warnings.filter((warning): warning is string => warning !== undefined);
	return present.length > 0 ? present.join('\n') : undefined;
}

/** リポジトリに持ち込みの宣言（.paracode.json の `worktree`・`.worktreeinclude`）があるか。読めなければ無い扱い。 */
async function paradisHasWorktreeIncludeDeclarations(fileService: IFileService, repositoryUri: URI): Promise<boolean> {
	try {
		if (await fileService.exists(joinPath(repositoryUri, PARADIS_WORKTREE_INCLUDE_FILE))) {
			return true;
		}
		const config = paradisParseWorktreeIncludeConfig((await fileService.readFile(joinPath(repositoryUri, PARADIS_WORKSPACE_PRESET_FILE))).value.toString());
		return config.include.length > 0 || config.sharedDirectories.length > 0;
	} catch {
		return false;
	}
}

/**
 * worktree 作成フローの本体。ダイアログ発のバックグラウンド作成（キューサービス）と
 * モバイル発のヘッドレス作成の両方から使う。switchToCreated が false の場合は現在の
 * スペースに留まったまま作成し、ターミナルはスコープ割り当てにより新スペース側へ park される。
 */
/** この版より古い接続先（REH）が知らない電文を呼んだときに、「接続先が古い」と分かる文言に直して投げる。 */
async function paradisCallNewerGitHost<T>(call: Promise<T>): Promise<T> {
	try {
		return await call;
	} catch (error) {
		if (toErrorMessage(error).includes('Method not found')) {
			// allow-any-unicode-next-line
			throw new Error(localize('paradis.worktree.existingBranch.hostTooOld', "接続先の Para Code が古いため、既存のブランチからスペースを作れません。接続先を更新してから試してください。"));
		}
		throw error;
	}
}

export async function paradisRunWorktreeCreateFlow(accessor: ServicesAccessor, request: IParadisHeadlessWorktreeRequest, options: IParadisWorktreeCreateFlowOptions): Promise<IParadisWorktreeCreateFlowResult> {
	const switchService = accessor.get(IParadisWorkspaceSwitchService);
	const worktreeService = accessor.get(IParadisWorktreeService);
	// Copilot 命名だけは手元の shared process が持つ（ネットワーク越しの API 呼び出しで、
	// リポジトリのパスとは関係ない）。git はリポジトリのあるマシンで回す
	const sharedProcessService = accessor.get(ISharedProcessService);
	// worktree の作成 (git worktree add) は書き込みなので、別ホスト/未接続の vscode-remote へ
	// フォールバックしない write resolver を使う（手元へ流すと無関係な手元のリポジトリに
	// ブランチと worktree を作ってしまう）。
	const resolveGitHost = paradisWorktreeGitWriteHostResolver(accessor);
	const configurationService = accessor.get(IConfigurationService);
	const modelCatalogService = accessor.get(IParadisAgentModelCatalogService);
	const languageModelsService = accessor.get(ILanguageModelsService);
	const authenticationService = accessor.get(IAuthenticationService);
	const terminalService = accessor.get(ITerminalService);
	const terminalEditorService = accessor.get(ITerminalEditorService);
	const terminalScopeService = accessor.get(IParadisTerminalScopeService);
	const instantiationService = accessor.get(IInstantiationService);
	const logService = accessor.get(ILogService);
	const paneTokenService = accessor.get(IParadisPaneTokenService);
	const fileService = accessor.get(IFileService);
	const lookupReference = paradisGithubReferenceResolver(accessor);
	const spaceSectionsService = accessor.get(IParadisSpaceSectionsService);

	const repository = switchService.repositories.find(r => r.id === request.repositoryId);
	if (!repository) {
		throw new Error(`unknown repository: ${request.repositoryId}`);
	}
	// git はこのリポジトリがあるマシンで動かす。作ろうとしている作業ツリーも同じマシンに置く
	const gitHost = resolveGitHost(repository.uri);
	if (!gitHost) {
		// allow-any-unicode-next-line
		throw new Error(localize('paradis.worktree.unreachableHost', "「{0}」は今つないでいる接続先にありません。このリポジトリがあるマシンへ接続してから実行してください。", repository.name));
	}
	const prompt = (request.prompt ?? '').trim();
	const agentId = request.agentId && request.agentId.length > 0 ? request.agentId : 'none';

	// ベースブランチと重複回避に使う既存ブランチ一覧（取得失敗時は空扱いで進める）
	let branchesInfo: IParadisGitBranches = { branches: [], head: undefined };
	try {
		branchesInfo = await gitHost.channel.call<IParadisGitBranches>('listBranches', [gitHost.path(repository.uri)]);
	} catch (error) {
		logService.warn('[ParadisWorktreeHeadlessCreate] listBranches failed', error);
	}
	const existingBranch = request.existingBranch;
	const baseRef = (request.baseRef ?? '').trim() || branchesInfo.head;
	if (!baseRef && !existingBranch) {
		throw new Error('base branch is not specified and HEAD is detached');
	}

	const callbacks = options.callbacks;

	// 1. スペース名とブランチ名の決定（決め方は paradisDecideWorktreeNaming。打った名前 > 指示に貼った Issue・PR > 命名のモデル > フォールバック）
	const naming = await paradisDecideWorktreeNaming({
		name: request.name ?? '',
		branch: existingBranch ? existingBranch.branch : paradisSanitizeBranchName(request.branch ?? ''),
		prompt,
		...(request.reference !== undefined ? { reference: request.reference } : {}),
		...(request.skipReference === true ? { skipReference: true } : {}),
	}, {
		onNaming: () => callbacks?.onStage?.('naming'),
		lookupReference: url => raceTimeout(lookupReference(repository.uri, url), NAMING_REFERENCE_TIMEOUT_MS),
		generate: async namingPrompt => {
			// Copilot API 側はエンドポイント探索とトークン発行が呼び出し側の中断要求を意図的に無視する
			// 作りなので、shared process のタイムアウトだけでは止まらない。ここで打ち切らないと、
			// 命名で待たされて worktree 作成が始まらない。
			const deadline = Date.now() + NAMING_TOTAL_TIMEOUT_MS;
			const primary = await raceTimeout(
				generateWorktreeNamingViaCopilotApi(authenticationService, sharedProcessService, logService, namingPrompt),
				NAMING_COPILOT_TIMEOUT_MS,
			);
			// 1段目が食い潰した分だけ2段目を短くする。残りが無いなら、結果を待てないリクエストを
			// 投げるだけになるので起動しない。
			const remaining = deadline - Date.now();
			if (primary?.branch || remaining < NAMING_MIN_REMAINING_MS) {
				return primary ?? {};
			}
			const secondary = await generateWorktreeNaming(languageModelsService, logService, namingPrompt, remaining);
			return { branch: secondary?.branch, title: primary?.title ?? secondary?.title };
		},
		fallbackBranchName,
		log: message => logService.info(`[ParadisWorktreeHeadlessCreate] ${message}`),
	});
	// 既存のブランチは名前を変えない（番号を足すと別のブランチを作ってしまう）
	const branch = existingBranch ? naming.branch : paradisDeduplicateBranchName(naming.branch, branchesInfo.branches);
	const { spaceName, suggestedTitle } = naming;

	// 2. worktree 作成
	callbacks?.onStage?.('creating');
	const existingDirNames = worktreeService.getDetectedWorktrees(repository.id).map(worktree => basename(worktree.uri));
	// 既存のブランチでは、開くブランチ自身をディレクトリ名の衝突に数えない（数えると自分とぶつかって `-2` が付く）。
	// スペース名の既定はブランチ名
	const { displayName, dirName } = existingBranch
		? paradisBuildWorktreeNames(spaceName || branch, branch, branchesInfo.branches.filter(name => name !== branch), existingDirNames)
		: paradisBuildWorktreeNames(spaceName, branch, branchesInfo.branches, existingDirNames, suggestedTitle);
	callbacks?.onNameResolved?.(displayName, branch);
	const worktreeUri = computeWorktreeUri(configurationService, repository, dirName, request.worktreeParent);
	// ダイアログ実装と同じく、これから作るターミナルを常にこのworktreeへ明示的に紐付ける
	const targetStateKey = paradisWorktreeStateKey(worktreeUri);
	const trustClaudeFolder = configurationService.getValue<boolean>('paradis.workspaceSwitch.trustClaudeFolder') !== false;
	const addRequest: IParadisAddWorktreeRequest = {
		repoPath: gitHost.path(repository.uri),
		worktreePath: gitHost.path(worktreeUri),
		newBranch: branch,
		baseRef: baseRef ?? '',
		trustClaudeFolder,
	};
	if (existingBranch) {
		const branchRequest: IParadisAddBranchWorktreeRequest = {
			repoPath: addRequest.repoPath,
			worktreePath: addRequest.worktreePath,
			branch,
			source: existingBranch.source,
			...(existingBranch.sync !== undefined ? { sync: existingBranch.sync } : {}),
			...(existingBranch.expectedLocalSha !== undefined ? { expectedLocalSha: existingBranch.expectedLocalSha } : {}),
			...(existingBranch.pullRequestNumber !== undefined ? { pullRequestNumber: existingBranch.pullRequestNumber } : {}),
			// fork から来た PR（第三者のコード）には信頼を渡さない。信頼するかは、起動したエージェントの確認に任せる
			trustClaudeFolder: paradisPreTrustsExistingBranch(trustClaudeFolder, existingBranch),
		};
		await paradisCallNewerGitHost(gitHost.channel.call('addWorktreeFromBranch', [branchRequest]));
	} else {
		await gitHost.channel.call('addWorktree', [addRequest]);
	}
	// 宣言した .env などを持ち込む（G-06）。setup スクリプトより先に、setup を飛ばすときも行う。失敗しても作成は止めない
	let includeWarning: string | undefined;
	try {
		const includeRequest: IParadisCopyWorktreeIncludesRequest = { repoPath: addRequest.repoPath, worktreePath: addRequest.worktreePath };
		includeWarning = paradisSummarizeWorktreeIncludeSkips(await gitHost.channel.call<IParadisWorktreeIncludeResult>('copyWorktreeIncludes', [includeRequest]));
	} catch (error) {
		logService.warn('[ParadisWorktreeHeadlessCreate] copying the declared files into the new worktree failed', error);
		// 古い接続先には持ち込みの口が無い。宣言の無いリポジトリでは、そのことを毎回知らせない
		if (await paradisHasWorktreeIncludeDeclarations(fileService, repository.uri)) {
			includeWarning = paradisSummarizeWorktreeIncludeFailure(toErrorMessage(error));
		}
	}

	// 元になった Issue・PR を残し、一覧の行に「作成元」のチップとして出す（q.html Q691）
	const origin = paradisParseWorktreeOrigin(naming.origin);
	const createdWorktree: IParadisWorktree = {
		repositoryId: repository.id,
		name: displayName,
		branch,
		uri: worktreeUri,
		...(origin ? { origin } : {}),
	};
	worktreeService.addKnownWorktree(createdWorktree);
	if (request.sectionId !== undefined) {
		// 一覧に実体の行が出る前に割り当てを書く（行が最初からそのセクションの中に出る）
		spaceSectionsService.moveSpaceToSection(createdWorktree, request.sectionId);
	}
	callbacks?.onWorktreeCreated?.(targetStateKey);

	// 後続工程が途中で失敗しても、起動済みのエージェントは返す（warning と一緒に）
	let launchedAgent: IParadisLaunchedAgentTerminal | undefined;
	// 添えた画像をスペースへ書けなかった知らせ（エージェントは画像なしで起動する）
	let imageWarning: string | undefined;
	try {
		// 3. 新スペースへ切り替え（モバイル発・従来ダイアログ相当の挙動）。バックグラウンド作成
		//    （ダイアログ発のキュー実行）では切り替えず、現在のスペースに留まる
		if (options.switchToCreated) {
			await switchService.switchToWorktree(createdWorktree);
		}

		// 4. setup → 自動実行プリセット →（なければ既定ターミナル）→ エージェント起動
		await paradisCompleteCreatedWorktree({
			runSetup: async () => {
				if (request.runSetup === false) {
					return;
				}
				callbacks?.onStage?.('setup');
				await instantiationService.invokeFunction(paradisRunWorkspaceLifecycleScript, 'setup', repository, worktreeUri);
			},
			runAutoRun: async () => {
				if (options.runAutoRunPresets === false) {
					return false;
				}
				callbacks?.onStage?.('starting');
				try {
					// リポジトリのパスは PARACODE_PROJECT_ROOT_PATH としてプリセットの動くマシンの
					// シェルへ渡る。fsPath はこのウィンドウの OS を見て区切りを付け替えるので、
					// Windows から Linux の接続先へ繋いでいると /home/u/repo が \home\u\repo に化ける。
					// setup スクリプト側 (paradisRunWorkspaceLifecycleScript) と同じ導出に揃える
					return await instantiationService.invokeFunction(paradisRunAutoRunPresets, worktreeUri, gitHost.path(repository.uri), targetStateKey, options.preserveFocus === true);
				} catch (error) {
					logService.warn('[ParadisWorktreeHeadlessCreate] auto-run presets failed', error);
					return false;
				}
			},
			openDefaultTerminal: async () => {
				if (!paradisShouldCreateDefaultTerminal(agentId, prompt)) {
					return;
				}
				await paradisOpenEditorTerminalInSpace({ terminalService, terminalEditorService, terminalScopeService }, worktreeUri, targetStateKey, options.preserveFocus === true);
			},
			launchAgent: async () => {
				const agent = paradisConfiguredAgents(modelCatalogService).find(candidate => candidate.id === agentId);
				if (!agent) {
					return;
				}
				// 添えた画像は、ターミナルを開く前にスペースへ書く（SSH の窓では SSH 先へ写る）。書けなければ画像なしで起動して知らせる
				let imagePaths: readonly string[] = [];
				if (request.images && request.images.length > 0 && paradisAgentImageMode(agent) !== 'unsupported') {
					const written = await paradisWriteWorktreeImages(fileService, worktreeUri, request.images);
					if (written.kind === 'written') {
						imagePaths = written.paths;
					} else {
						logService.warn('[ParadisWorktreeHeadlessCreate] could not write the attached images into the new space');
						imageWarning = worktreeUri.scheme === Schemas.vscodeRemote
							// allow-any-unicode-next-line
							? localize('paradis.worktree.imagesRemoteFailed', "添えた画像を SSH 先のスペースへ写せなかったため、エージェントは画像なしで起動しました。")
							// allow-any-unicode-next-line
							: localize('paradis.worktree.imagesFailed', "添えた画像をスペースへ書けなかったため、エージェントは画像なしで起動しました。");
					}
				}
				// ダイアログ発の従来実装と同じくエディタ領域に作る。非アクティブスコープへの
				// assignInstanceScope は即座に park され、切り替えで戻ったときに
				// unparkEditorTerminals がエディタとして開き直すため現在のスペースの表示は乱れない。
				// paneトークンは同様に自動注入されるため、稼働状態表示（Workspaces ビュー/
				// モバイルのホーム一覧）はそのまま効く。
				// park は persistentProcessId が確定していないと失敗するため PTY 起動と openEditor の完了を待ってから assign する。
				const instance = await paradisOpenEditorTerminalInSpace({ terminalService, terminalEditorService, terminalScopeService }, worktreeUri, targetStateKey, options.preserveFocus === true);
				await paradisWaitForShellTypeIfNeeded(instance, prompt);
				const command = paradisBuildCommandOrClose(instance, () => paradisBuildAgentCommand(agent, prompt, instance.shellType, {
					modelId: request.modelId,
					effortId: request.effortId,
					permissionId: request.permissionId,
				}, imagePaths));
				await instance.sendText(command, true);
				launchedAgent = paradisDescribeLaunchedAgent(paneTokenService, instance);
			},
		});
	} catch (error) {
		logService.error('[ParadisWorktreeHeadlessCreate] post-create steps failed', error);
		const notice = paradisJoinWarnings(includeWarning, imageWarning);
		return { name: displayName, branch, warning: [notice, toErrorMessage(error)].filter(part => part !== undefined).join('\n'), worktree: createdWorktree, ...(launchedAgent ? { agent: launchedAgent } : {}), ...(notice !== undefined ? { includeWarning: notice } : {}) };
	}
	const notice = paradisJoinWarnings(includeWarning, imageWarning);
	return { name: displayName, branch, worktree: createdWorktree, ...(notice !== undefined ? { warning: notice, includeWarning: notice } : {}), ...(launchedAgent ? { agent: launchedAgent } : {}) };
}
