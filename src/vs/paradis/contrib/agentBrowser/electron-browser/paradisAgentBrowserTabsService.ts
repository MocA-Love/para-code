/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントのタブ操作と、ページ共有の「エージェントが要求 → ユーザーが承認」の受け口（renderer 側）。
//
// shared process の ParadisAgentBrowserService が「呼び出し元ペインを所有するウィンドウ」だけへ
// ルーティングして呼ぶ。1つのウィンドウには複数のスペースがあるので、ペイン → スペース → そのスペースが
// 見えているエディタ領域、の順に解く（paradisAgentPreview.contribution.ts / paradisBrowserProfileMcp と同じ判断）。
//
// ユーザーのページの共有（バインド）は 1 ペイン 1 枚のまま。エージェントが自分で開いたタブは、共有を
// 付け替えずに「許可」を張り、ペイン（とそのサブエージェント）が tab_id で使い分ける（共有 1 枚 + 自分のタブ最大 PARADIS_AGENT_TAB_LIMIT 枚）:
//  - open_browser_tab: 新しいタブを Agent スコープで開き、このペインへ許可を張る（承認済み扱い）。ユーザーの共有は残る
//  - select_browser_tab: 自分が開いたタブなら許可を張り直す（既定のタブにするのは shared process）。
//    ユーザーのタブは、共有されている間しか使えない
//  - close_browser_tab: 自分が開いたタブだけ閉じられる（許可も外れる）
//  - request_browser_page: ユーザーのタブを使いたいときに頼む。承認ダイアログで選ばれたら共有する
// 承認を得て開いたユーザーのプロファイルのタブは、これまでどおり共有（バインド）で扱う（共有を止めたら使えなくなる）。
//
// 承認ダイアログは「拒否」を先頭（既定のフォーカス）にし、表示直後の承認は打ちかけの Enter とみなして
// 聞き直す。ユーザーがエージェントのペインに文字を打っている最中に出ても、Enter 1回で共有されないように。
//
// 台帳（誰がどのタブを開いたか）はこのウィンドウのメモリにだけ持つ。ウィンドウを
// 再読み込みすると忘れ、それまでエージェントが開いていたタブは普通のタブとして残る（エージェントは
// もう閉じられない）。安全側に倒れるだけなので、永続化はしていない。

import './media/paradisAgentApprovalDialog.css';
import { PARADIS_AGENT_APPROVAL_DIALOG_CLASS } from '../common/paradisAgentApprovalDialog.js';
import { raceCancellation, raceTimeout, Sequencer } from '../../../../base/common/async.js';
import * as dom from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { getZoomFactor } from '../../../../base/browser/browser.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IParadisLiveAgentTab } from '../common/paradisAgentTabRestoreLedger.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { toAction } from '../../../../base/common/actions.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ParadisHumanCheckKind } from '../common/paradisBrowserHumanCheck.js';
import { BrowserViewStorageScope, IBrowserViewService, ipcBrowserViewChannelName } from '../../../../platform/browserView/common/browserView.js';
import { IChannel, ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { PARADIS_BROWSER_LOAD_STALL_CHANNEL } from '../../browserLoadStall/common/paradisBrowserLoadStall.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { FocusMode, INativeHostService } from '../../../../platform/native/common/native.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { EditorActivation } from '../../../../platform/editor/common/editor.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { EditorsOrder } from '../../../../workbench/common/editor.js';
import { BrowserEditorInput } from '../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { BrowserViewSharingState, IBrowserViewModel, IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { GroupDirection, GroupsOrder, IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { TerminalEditorInput } from '../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { IParadisPaneTokenService } from '../browser/paradisPaneTokenService.js';
import {
	IParadisAuxiliaryWindowScopeService,
	IParadisBrowserScopeService,
	IParadisTerminalScopeService,
	IParadisWorkspaceSwitchService,
	IParadisWorktreeService,
	paradisListSpaces,
} from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import {
	IParadisAgentPageRequestResult,
	IParadisAgentTabInfo,
	IParadisCloseAgentTabResult,
	IParadisListAgentTabsResult,
	IParadisOpenAgentTabResult,
	IParadisSelectAgentTabResult,
	PARADIS_AGENT_APPROVAL_DEADLINE_MS,
	PARADIS_AGENT_APPROVAL_GUARD_MS,
	PARADIS_MAX_WAITING_CHILDREN,
	PARADIS_MAX_WAITING_CHILDREN_PER_TAB,
	ParadisAgentTabLedger,
	ParadisAgentTabTargetFailure,
	ParadisOpenedTabGrantResult,
	paradisIsAllowedAgentTabUrl,
	paradisSanitizeAgentPageRequestReason,
	paradisSanitizeDisplayText,
	paradisUrlOrigin,
} from '../common/paradisAgentBrowserTabs.js';
import { paradisComputerUseCommandInputNear } from '../../computerUse/common/paradisComputerUseInputClock.js';
import { IParadisAgentTabGroupInfo, PARADIS_AGENT_TAB_MIN_SPLIT_WIDTH_SETTING, ParadisEditorSplitSizing, paradisChooseAgentTabPlacement, paradisEstimateHiddenAgentTabSize, paradisPredictSplitWidth } from '../common/paradisAgentTabPlacement.js';
import { IParadisAgentBrowserBindingModel } from './paradisAgentBrowserBindingModel.js';
import { IParadisBrowserExtensionsService } from '../../browserExtensions/electron-browser/paradisBrowserExtensionsService.js';
import { paradisIsShareMarkRemoved } from './paradisBrowserShareMark.js';
import { ParadisNativeWindowFocus } from './paradisNativeWindowFocus.js';

/** 共有相手を加えた後、モデルが共有済みになるのを待つ上限。 */
const SHARE_STATE_TIMEOUT_MS = 3_000;
/** 新しいタブのスペースが決まるのを待つ上限。決まらないまま共有すると、所属不明として断られる。 */
const SCOPE_SETTLE_TIMEOUT_MS = 3_000;
/** 開いたタブで URL を読み込むのを待つ上限。超えてもタブは開いたまま返す。 */
const NAVIGATION_TIMEOUT_MS = 20_000;
/** 承認ダイアログに出すペイン名の最大文字数。 */
const PANE_TITLE_MAX_LENGTH = 60;

/**
 * 締め切りのトークン → その締め切り。承認が取り消されたとき、時間切れ（放置された）なのか、呼び出し元の
 * 取り消し（エージェント側で Esc を押したなど）なのかを見分けるために使う。
 */
const approvalDeadlines = new WeakMap<CancellationToken, ParadisApprovalDeadline>();

/**
 * 承認の締め切り。呼び出し元（shared process）の取り消しと、{@link PARADIS_AGENT_APPROVAL_DEADLINE_MS}
 * の時間切れのどちらでも取り消される。`timedOut` は時間切れで取り消されたかどうか。
 */
export class ParadisApprovalDeadline extends Disposable {
	private readonly _source: CancellationTokenSource;
	private _timedOut = false;

	constructor(parent: CancellationToken | undefined, durationMs: number = PARADIS_AGENT_APPROVAL_DEADLINE_MS) {
		super();
		this._source = this._register(new CancellationTokenSource(parent));
		approvalDeadlines.set(this._source.token, this);
		const timer = setTimeout(() => {
			this._timedOut = true;
			this._source.cancel();
		}, durationMs);
		this._register(toDisposable(() => clearTimeout(timer)));
	}

	get token(): CancellationToken {
		return this._source.token;
	}

	get timedOut(): boolean {
		return this._timedOut;
	}
}

/** {@link IParadisAgentBrowserTabsService.askApproval} に渡す中身。文言は呼び出し側で翻訳済みのもの。 */
export interface IParadisAgentApprovalRequest {
	/** ペインを示す語句を {0} に入れる見出し。 */
	readonly messageTemplate: (paneLabel: string) => string;
	readonly detail: readonly string[];
	readonly approveLabel: string;
	/** 2つ目の承認の選択肢（「別のページを選ぶ」など）。 */
	readonly alternativeLabel?: string;
	/**
	 * 拒否の後の自動の断りを数える単位。無ければペイン単位（ページ共有・プロファイル）。
	 * 付けると「そのペインの、この単位の求め」だけを止め、ペイン単位の断りにも数えられない
	 * （モバイル端末の要求は端末ごとに数え、ページ共有は止めない）。
	 */
	readonly cooldownKey?: string;
	/**
	 * 本家の Dialog の代わりに確認を出す口（UI キットの確認で本文を組む求め。ポートの張り直しなど）。
	 * 拒否・Esc・閉じるは 'deny' か undefined を返す。2 つ目の選択肢（{@link alternativeLabel}）とは併用しない。
	 * 締め切り・速押しの聞き直し・⌘D の検知・自動の断りはこれまでどおりこのサービスが行う。
	 */
	readonly present?: (presentation: IParadisAgentApprovalPresentation) => Promise<'approve' | 'deny' | undefined>;
}

/** {@link IParadisAgentApprovalRequest.present} に渡すもの。 */
export interface IParadisAgentApprovalPresentation {
	/** `messageTemplate` にペインを入れた見出し。 */
	readonly message: string;
	/** 求めたペインを示す語句（「『題名』（ターミナル 3・スペース『x』）」など）。 */
	readonly paneLabel: string;
	/** 箱に付けるクラス（表示されたかをこのサービスが見張る）。 */
	readonly markerClass: string;
	/** 速押しで聞き直すときに添える文。 */
	readonly notice?: string;
	/** 取り消されたら閉じる。 */
	readonly token: CancellationToken;
}

export type ParadisAgentApprovalChoice = 'approve' | 'alternative';

/**
 * 承認の結果。承認以外は次のとおり:
 *  - denied: ユーザーが拒否した（拒否・Esc・閉じる）。しばらくは同じペインからの求めを自動で断る。
 *    ダイアログが画面に出る前に閉じたものは拒否に数えず、聞き直す（続けば unanswered）
 *  - cancelled: 呼び出し側が取り消した（締め切り・MCP の取り消し）
 *  - unanswered: 表示直後やショートカットでの承認が続き、確かな答えが得られなかった。拒否としては数えない
 *  （続けて出したダイアログへの連続クリックで起きるので、後の求めを黙って断る理由にしない）
 *  （表示したのに締め切りまで放置されたのが続いたときは、拒否と同じくしばらく自動で断る）
 *  - busy: 同じペインの別の求めがまだ答えを待っている
 *  - recentlyDenied: 同じペインの求めを少し前にユーザーが断った
 */
export type ParadisAgentApprovalOutcome = ParadisAgentApprovalChoice | 'denied' | 'cancelled' | 'unanswered' | 'busy' | 'recentlyDenied';

/** 拒否の後、同じペインからの求めを自動で断る時間。承認疲れを誘う繰り返しを止める。 */
const DENIAL_COOLDOWN_MS = 3 * 60_000;
/**
 * 画面に出したダイアログが締め切りまで放置されたのがこの回数続いたら、拒否と同じだけ自動で断る。
 * 放置されたダイアログを締め切りごとに出し直させないため。呼び出し元の取り消し（エージェント側で中断した）と、
 * 速押しの打ち切り（unanswered。利用者は画面の前にいて押している）は数えない。
 */
const UNANSWERED_COOLDOWN_STREAK = 2;
/** 承認ダイアログが実際に画面に出たかを確かめる間隔。 */
const DIALOG_SHOWN_POLL_MS = 50;

export const IParadisAgentBrowserTabsService = createDecorator<IParadisAgentBrowserTabsService>('paradisAgentBrowserTabsService');

/** ペインから解いた、タブを開く先。 */
export type IParadisAgentTabTarget =
	| { readonly ok: true; readonly group: IEditorGroup }
	| { readonly ok: false; readonly reason: ParadisAgentTabTargetFailure };

/**
 * ペインから解いた、タブを開く先（画面に出ていないスペースも含む）。`hidden` なら、タブは
 * {@link IParadisAgentBrowserTabsService.keepTabForHiddenSpace} で、そのスペースに戻ったときに置く。
 */
export type IParadisAgentTabOpenTarget =
	| { readonly ok: true; readonly kind: 'visible'; readonly group: IEditorGroup }
	| { readonly ok: true; readonly kind: 'hidden'; readonly stateKey: string }
	| { readonly ok: false; readonly reason: Exclude<ParadisAgentTabTargetFailure, 'spaceNotVisible'> };

/**
 * open_browser_tab の開く先。ペインのスペースが画面に出ていれば、その領域のエディタ部分。出ていなければ
 * そのスペースの状態キー（タブは窓へ隠したまま付けておき、スペースに戻ったときに置く）。
 */
type ParadisAgentOpenTarget =
	| { readonly ok: true; readonly kind: 'visible'; readonly parts: readonly IEditorPart[] }
	| { readonly ok: true; readonly kind: 'hidden'; readonly stateKey: string }
	| { readonly ok: false; readonly reason: Exclude<ParadisAgentTabTargetFailure, 'spaceNotVisible'> };

/**
 * 画面に出ていないスペースへ開き、戻ったら置くタブ。`own` はエージェントが open_browser_tab で開いたもの、
 * `child` はそのタブ（または待っている子）のページがリンク・window.open で開いたもの（親の隣に置く）。
 */
type IParadisPendingAgentTab =
	| { readonly kind: 'own'; readonly token: string; readonly stateKey: string; readonly input: BrowserEditorInput; readonly background: boolean }
	| { readonly kind: 'child'; readonly parentViewId: string; readonly stateKey: string; readonly input: BrowserEditorInput };

/**
 * エージェントが開いたタブの台帳。プロファイルの MCP（paradisBrowserProfileMcp.contribution.ts）も
 * ここへ登録し、上限と「閉じられるのは自分が開いたものだけ」を同じ規則で扱う。
 */
export interface IParadisAgentBrowserTabsService {
	readonly _serviceBrand: undefined;

	/** 呼び出し元ペインのスペースが見えているエディタ領域のグループ。 */
	resolveTarget(token: string | undefined): IParadisAgentTabTarget;

	/**
	 * {@link resolveTarget} と同じだが、ペインのスペースが画面に出ていなければ断らずに `hidden` を返す
	 * （open_browser_tab と同じ扱い。プロファイルの MCP が使う）。
	 */
	resolveOpenTarget(token: string | undefined): IParadisAgentTabOpenTarget;

	/**
	 * 画面に出ていないスペースへ開いたタブ（エディタに出していないもの）を、そのスペースのものとして記録し、
	 * そのスペースに戻ったら置く（open_browser_tab と同じ口）。先に {@link registerAgentTab} で載せておく。
	 * 記録できなければ投げる（呼び出し側がタブを捨てる）。
	 */
	keepTabForHiddenSpace(token: string, input: BrowserEditorInput, stateKey: string): Promise<void>;

	/**
	 * 共有中のページの共有の印（upstream の agent audience）を、upstream の確認を出さずに付け直す。直接共有できない
	 * ページ（ネットワークの制限）には何もしない。
	 */
	restoreShareMark(model: IBrowserViewModel): Promise<void>;

	/** そのペインのエージェントが開いていて、まだ開いているタブの数。 */
	openedCount(token: string): number;

	/**
	 * エージェントが開いたタブとして登録する。タブが閉じられると自動で外れる。`approvedProfile`
	 * （承認を得て開いたユーザーのプロファイルのタブ）は、ユーザーが共有を止めた時点でも外れる。
	 */
	registerAgentTab(token: string, input: BrowserEditorInput, options?: { readonly approvedProfile?: boolean }): void;

	/** そのペインのエージェントが開いたタブか。 */
	isOpenedBy(token: string, viewId: string): boolean;

	/**
	 * ユーザーが、そのペインからそのページを使えなくする（ツールバーの共有のボタンの一覧の「共有を解く」）。共有・
	 * エージェントが自分で開いたタブの許可を一度に外し（そこから開いたタブの許可は shared process が続けて外す）、
	 * 使うペインが残っていなければ共有の印も下ろす。エージェントが自分で開いたタブなら、以後エージェントが選び直しても
	 * 許可を付け直さない（使うにはユーザーの共有が要る）。外せなかったら投げる。
	 */
	unsharePageFromPane(token: string, pageId: string): Promise<void>;

	/**
	 * ユーザーがそのページの共有を止めた（「ブラウザページの共有を解除」・共有ダイアログのスイッチ）。
	 * 承認を得て開いたユーザーのプロファイルのタブなら、エージェントの台帳から外す（次に使うときは承認し直し）。
	 */
	revokeApprovedProfileTab(pageId: string): void;

	/**
	 * そのタブをペインから使えるようにする。そのペインのエージェントが自分で開いたタブ（承認済みのユーザーの
	 * プロファイルのタブを除く）は、共有を付け替えずに許可を張る。それ以外のタブはペインの共有を移す。
	 * タブのスペースが決まるのを少し待ってから行う。失敗しても例外は投げず false を返す。
	 */
	bindTab(token: string, input: BrowserEditorInput): Promise<boolean>;

	/**
	 * 共有したページ（または許可したタブ）から開いたタブを、そのペインから tab_id で使えるようにする（共有は付け替えない）。
	 * 許可できたら、ページの共有相手へエージェントを加える（共有の印が付き、ユーザーが止められる）。失敗しても例外は投げない。
	 */
	shareOpenedTab(token: string, input: BrowserEditorInput): Promise<ParadisOpenedTabGrantResult>;

	/**
	 * エージェントの求めをユーザーに承認してもらう（ページの共有、ユーザーのプロファイルを使うなど）。
	 * 「拒否」が先頭で既定のフォーカス。表示直後の承認は聞き直す。拒否・閉じる・取り消しは undefined。
	 */
	askApproval(token: string, request: IParadisAgentApprovalRequest, cancellation: CancellationToken): Promise<ParadisAgentApprovalOutcome>;

	/**
	 * {@link askApproval} を今呼んだら、ダイアログを出す前に断るか（自動の断りの間・同じペインの求めが答え待ち）。
	 * 承認の前に重い下ごしらえ（インストールするものを写すなど）をする呼び出し側が、先に確かめるためのもの。
	 * 判定は askApproval でもう一度行う。
	 */
	approvalBlock(token: string, cooldownKey?: string): 'recentlyDenied' | 'busy' | undefined;

	/**
	 * {@link bindTab} を締め切り付きで行う。締め切りまでに終われば結果、過ぎたら undefined を返し、
	 * 後から共有が成立しても外す（時間切れと答えたエージェントのペインの共有先が黙って移らないように）。
	 */
	bindTabWithin(token: string, input: BrowserEditorInput, cancellation: CancellationToken): Promise<boolean | undefined>;

	/** 上限の確認とタブを開く処理の間に、同じペインの別の呼び出しが割り込まないよう枠を取る。 */
	reserveSlot(token: string): IDisposable | undefined;

	/**
	 * `privateAffinity` があれば、そのペイン専用の保存領域（その affinity のエージェントの保存領域）で開く。
	 * shared process がペインのトークンから作って渡す（ヘッダ・HTTP 認証・リクエストのルールを掛けられるのは
	 * この保存領域のタブだけ）。
	 */
	openTab(token: string | undefined, url: string | undefined, background: boolean, privateAffinity?: string, label?: string): Promise<IParadisOpenAgentTabResult>;
	listTabs(token: string | undefined): IParadisListAgentTabsResult;
	selectTab(token: string | undefined, tabId: string): Promise<IParadisSelectAgentTabResult>;
	closeTab(token: string | undefined, tabId: string): Promise<IParadisCloseAgentTabResult>;
	requestPage(token: string | undefined, reason: string | undefined, urlHint: string | undefined, cancellation?: CancellationToken): Promise<IParadisAgentPageRequestResult>;
	/**
	 * そのペインが使うタブに人の確認（Cloudflare）が出た（`kind`）・通った（undefined）。出たら通知を出し、
	 * 通った・タブが閉じたら消す。タブを前面に出すのは、ユーザーが通知のボタンを押したときだけ。
	 */
	noteHumanCheck(token: string | undefined, tabId: string, kind: ParadisHumanCheckKind | undefined): void;

	/** エージェントが自分で開いたタブの台帳が変わった（開いた・閉じた・利用者が共有を解いた）。 */
	readonly onDidChangeAgentTabs: Event<void>;

	/**
	 * 再起動の後に付け直せるよう控えるタブ: エージェントが自分で開いていて、そのペインが今も使えるもの。承認を得て開いた
	 * 利用者のプロファイルのタブと、利用者が共有を解いたタブは含めない（paradisAgentTabRestore.contribution.ts）。
	 */
	agentTabsForRestore(): IParadisLiveAgentTab[];

	/**
	 * 再起動の後にも付け直さないタブ（控えから消す）: 利用者がそのペインとの共有を解いた・共有ボタンで止めた自分のタブと、
	 * 利用者がペインへ共有しているタブ（ほかのペインを含む）。
	 */
	agentTabsDroppedFromRestore(): Set<string>;

	/**
	 * 再起動の前にそのペインが開いていたタブ（控えから選んだもの）を、そのペインのタブとして付け直す（台帳に載せ、許可を張る）。
	 * 別のペインのタブ・利用者が共有しているタブは付け直さない（`taken`）。タブがウィンドウに無ければ `missing`。
	 * 載せたが許可を張れなかったら `unbound`（select_browser_tab で張り直せる）。
	 */
	restoreAgentTab(token: string, tabId: string): Promise<ParadisAgentTabRestoreResult>;
}

/** {@link IParadisAgentBrowserTabsService.restoreAgentTab} の結果。 */
export type ParadisAgentTabRestoreResult = 'restored' | 'alreadyOwned' | 'unbound' | 'missing' | 'taken' | 'revoked' | 'limit';

export class ParadisAgentBrowserTabsService extends Disposable implements IParadisAgentBrowserTabsService {
	declare readonly _serviceBrand: undefined;
	/** 出している人の確認の通知（キーは「ペイン\nタブ」）。 */
	private readonly _humanCheckNotices = this._register(new DisposableMap<string, DisposableStore>());

	/** main のブラウザビュー（共有相手の設定に使う）。 */
	private readonly _browserViews: IBrowserViewService;
	/** 読み込みの見張り（main）へ、エージェントが開いたタブを知らせる窓口。 */
	private readonly _loadStall: IChannel;
	/** 誰がどのタブを開いたか。 */
	private readonly _ledger = new ParadisAgentTabLedger();
	/** ユーザーが共有を解いた、エージェントが自分で開いたタブ（viewId → ペイン）。エージェントが選び直しても許可を付け直さない。 */
	private readonly _userRevokedTabs = new Map<string, string>();
	/** viewId → エージェントが開いたタブ（閉じるときと一覧に使う）。 */
	private readonly _agentInputs = new Map<string, BrowserEditorInput>();
	/** エージェントが開いたときに付けた名札（再起動の後に `reattach_browser_tab --label` で探す）。 */
	private readonly _tabLabels = new Map<string, string>();
	/** 利用者が共有ボタンで共有を止めた自分のタブ（同じセッションでは選び直せるが、再起動の後には付け直さない）。 */
	private readonly _shareStoppedTabs = new Set<string>();
	private readonly _onDidChangeAgentTabs = this._register(new Emitter<void>());
	readonly onDidChangeAgentTabs = this._onDidChangeAgentTabs.event;
	private readonly _agentTabListeners = this._register(new DisposableMap<string, IDisposable>());
	/** ペイン → エージェント自身の求め（タブを開く・選ぶ・時間切れの共有を外す）で共有先を動かしている数。 */
	private readonly _agentMoves = new Map<string, number>();
	/** request_browser_page の処理中（締め切り後に遅れて成立する共有が片付くまでを含む）のペイン。 */
	private readonly _pendingRequests = new Set<string>();
	/** 承認を待っているペイン（ページでもプロファイルでも、1ペインにつき1つ）。 */
	private readonly _pendingApprovals = new Set<string>();
	/** ペイン（cooldownKey があれば「ペイン + その単位」）→ この時刻までは求めを自動で断る。 */
	private readonly _deniedUntil = new Map<string, number>();
	/** {@link _deniedUntil} と同じ単位 → 表示したのに答えが得られなかった回数（続いている分だけ）。 */
	private readonly _unansweredStreak = new Map<string, number>();
	/** 承認ダイアログは1つずつ出す（重なると、1件目へのダブルクリックが2件目の承認に当たる）。 */
	private readonly _approvalQueue = new Sequencer();
	private readonly _windowFocus: ParadisNativeWindowFocus;
	private _approvalSerial = 0;
	/**
	 * viewId → 画面に出ていないスペースへ開き、まだエディタに置いていないタブ。どの working set にも
	 * 入っていないので、閉じる・終了するときはここから直接捨てる（捨てないと誰にも見えないビューが main に残る）。
	 */
	private readonly _pendingTabs = new Map<string, IParadisPendingAgentTab>();
	/** ペイン → 上限を超えたので閉じた子ページの数（次の list_browser_tabs で知らせて 0 に戻す）。 */
	private readonly _closedWaitingPages = new Map<string, number>();
	/** {@link _pendingTabs} があるときだけ、スペースの切り替えと終了を見張る。 */
	private readonly _pendingWatch = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IBrowserViewWorkbenchService private readonly _browserViewWorkbenchService: IBrowserViewWorkbenchService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IParadisAgentBrowserBindingModel private readonly _bindingModel: IParadisAgentBrowserBindingModel,
		@IParadisPaneTokenService private readonly _paneTokenService: IParadisPaneTokenService,
		@IParadisTerminalScopeService private readonly _terminalScopeService: IParadisTerminalScopeService,
		@IParadisBrowserScopeService private readonly _browserScopeService: IParadisBrowserScopeService,
		@IParadisWorkspaceSwitchService private readonly _workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly _worktreeService: IParadisWorktreeService,
		@IParadisAuxiliaryWindowScopeService private readonly _auxiliaryWindowScopeService: IParadisAuxiliaryWindowScopeService,
		@IDialogService private readonly _dialogService: IDialogService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ILogService private readonly _logService: ILogService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@INativeHostService private readonly _nativeHostService: INativeHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IParadisBrowserExtensionsService private readonly _browserExtensionsService: IParadisBrowserExtensionsService,
	) {
		super();
		this._windowFocus = this._register(new ParadisNativeWindowFocus(_nativeHostService.onDidFocusMainOrAuxiliaryWindow, _nativeHostService.onDidBlurMainOrAuxiliaryWindow));
		this._browserViews = ProxyChannel.toService<IBrowserViewService>(mainProcessService.getChannel(ipcBrowserViewChannelName));
		this._loadStall = mainProcessService.getChannel(PARADIS_BROWSER_LOAD_STALL_CHANNEL);
		this._register(this._bindingModel.onDidChange(() => this._reconcileApprovedProfileTabs()));
	}

	// #region 台帳

	openedCount(token: string): number {
		return this._ledger.openedCount(token);
	}

	reserveSlot(token: string): IDisposable | undefined {
		if (!this._ledger.tryReserveSlot(token)) {
			return undefined;
		}
		let released = false;
		return toDisposable(() => {
			if (!released) {
				released = true;
				this._ledger.releaseSlot(token);
			}
		});
	}

	registerAgentTab(token: string, input: BrowserEditorInput, options?: { readonly approvedProfile?: boolean }): void {
		if (!this._ledger.registerAgentTab(token, input.id, options)) {
			return;
		}
		this._agentInputs.set(input.id, input);
		this._markAgentTab(input.id, true);
		const listeners = new DisposableStore();
		listeners.add(input.onWillDispose(() => this._forgetView(input.id)));
		if (!options?.approvedProfile) {
			// ユーザーがブラウザの共有ボタンでこのタブの共有を止めたら、許可も外す（選び直せば張り直す）。
			// エージェント自身がタブを動かしている最中の変化は数えない
			const modelListener = listeners.add(new MutableDisposable());
			const watch = (model: IBrowserViewModel) => {
				modelListener.value = model.onDidChangeSharingState(state => {
					if (paradisIsShareMarkRemoved(state) && !this._agentMoves.has(token) && this._ledger.isOpenedBy(token, input.id)) {
						void this._bindingModel.revokeAgentTab(token, input.id);
						this._shareStoppedTabs.add(input.id);
						this._onDidChangeAgentTabs.fire();
					}
				});
			};
			listeners.add(input.onDidResolveModel(model => watch(model)));
			void input.resolve().then(model => {
				if (!listeners.isDisposed && modelListener.value === undefined) {
					watch(model);
				}
			}, error => this._logService.debug('[ParadisAgentBrowserTabs] could not watch the sharing state of an agent tab', error));
		} else {
			// ブラウザの共有ボタン（upstream の切り替え）で止められたときも外す。エージェント自身が共有先を
			// 動かしている最中の変化は数えない。モデルが作り直されても（onDidResolveModel）見張り続ける
			const modelListener = listeners.add(new MutableDisposable());
			const watch = (model: IBrowserViewModel) => {
				modelListener.value = model.onDidChangeSharingState(state => {
					const owner = this._ledger.ownerOf(input.id);
					if (paradisIsShareMarkRemoved(state) && owner !== undefined && !this._agentMoves.has(owner)) {
						this.revokeApprovedProfileTab(input.id);
					}
				});
			};
			listeners.add(input.onDidResolveModel(model => watch(model)));
			void input.resolve().then(model => {
				if (!listeners.isDisposed && modelListener.value === undefined) {
					watch(model);
				}
			}, error => this._logService.debug('[ParadisAgentBrowserTabs] could not watch the sharing state of an approved profile tab', error));
		}
		this._agentTabListeners.set(input.id, listeners);
		this._onDidChangeAgentTabs.fire();
	}

	revokeApprovedProfileTab(pageId: string): void {
		if (this._ledger.revokeApprovedProfileTab(pageId)) {
			this._agentInputs.delete(pageId);
			this._markAgentTab(pageId, false);
			this._agentTabListeners.deleteAndDispose(pageId);
		}
	}

	/**
	 * エージェントが開いたタブかどうかを、読み込みの見張り（main）へ知らせる。見張りはそのタブで 60 秒応答が
	 * 無いとき人に聞かずに止める（押す人がいないため）。保存領域では見分けられない（エージェントは名前付き
	 * プロファイルのタブも開き、人の「Open and Share」の複製はエージェントの保存領域にある）。
	 */
	private _markAgentTab(viewId: string, agentTab: boolean): void {
		this._loadStall.call('setAgentTab', [viewId, agentTab]).catch(error => this._logService.debug('[ParadisAgentBrowserTabs] could not tell the load watchdog about an agent tab', error));
	}

	isOpenedBy(token: string, viewId: string): boolean {
		return this._ledger.isOpenedBy(token, viewId);
	}

	private _forgetView(viewId: string): void {
		this._pendingTabs.delete(viewId);
		this._userRevokedTabs.delete(viewId);
		const owner = this._ledger.ownerOf(viewId);
		if (owner !== undefined && !this._ledger.isApprovedProfileTab(viewId)) {
			void this._bindingModel.revokeAgentTab(owner, viewId);
		}
		this._ledger.forget(viewId);
		this._agentInputs.delete(viewId);
		this._tabLabels.delete(viewId);
		this._shareStoppedTabs.delete(viewId);
		this._markAgentTab(viewId, false);
		this._agentTabListeners.deleteAndDispose(viewId);
		this._onDidChangeAgentTabs.fire();
	}

	/**
	 * ユーザーが共有を止めた承認済みプロファイルのタブを台帳から外す（タブ自体は閉じない。ユーザーのタブに戻る）。
	 * 以後エージェントが select_browser_tab で選ぶと unknownTab になり、使うには open_browser_profile で
	 * 承認を取り直す。
	 */
	private _reconcileApprovedProfileTabs(): void {
		const dropped = this._ledger.reconcileApprovedProfileTabs(
			(token, viewId) => this._isSharedWith(token, viewId),
			token => this._agentMoves.has(token),
		);
		for (const viewId of dropped) {
			this._agentInputs.delete(viewId);
			this._markAgentTab(viewId, false);
			this._agentTabListeners.deleteAndDispose(viewId);
		}
		if (dropped.length > 0) {
			this._onDidChangeAgentTabs.fire();
		}
	}

	/**
	 * エージェント自身の求めで共有先を動かす間の印。その間に承認済みプロファイルのタブから共有が外れても、
	 * ユーザーが止めたとはみなさない。終わる前に今の共有先を記録し直す（共有先の変化の通知は遅れて届く）。
	 */
	private async _asAgentMove<T>(token: string, run: () => Promise<T>): Promise<T> {
		this._agentMoves.set(token, (this._agentMoves.get(token) ?? 0) + 1);
		try {
			return await run();
		} finally {
			this._reconcileApprovedProfileTabs();
			const remaining = (this._agentMoves.get(token) ?? 1) - 1;
			if (remaining > 0) {
				this._agentMoves.set(token, remaining);
			} else {
				this._agentMoves.delete(token);
			}
		}
	}

	// #endregion

	// #region ペイン → 開く先

	resolveTarget(token: string | undefined): IParadisAgentTabTarget {
		const where = this._resolveOpenTarget(token);
		if (!where.ok) {
			return where;
		}
		if (where.kind === 'hidden') {
			return { ok: false, reason: 'spaceNotVisible' };
		}
		return { ok: true, group: this._recentGroupIn(where.parts) };
	}

	resolveOpenTarget(token: string | undefined): IParadisAgentTabOpenTarget {
		const where = this._resolveOpenTarget(token);
		if (!where.ok) {
			return where;
		}
		return where.kind === 'hidden' ? where : { ok: true, kind: 'visible', group: this._recentGroupIn(where.parts) };
	}

	async keepTabForHiddenSpace(token: string, input: BrowserEditorInput, stateKey: string): Promise<void> {
		await this._keepForHiddenSpace(token, input, stateKey, false);
	}

	/** そのエディタ部分のうち、最近使ったグループ。 */
	private _recentGroupIn(parts: readonly IEditorPart[]): IEditorGroup {
		const partSet = new Set(parts);
		return this._editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)
			.find(candidate => partSet.has(this._editorGroupsService.getPart(candidate)))
			?? parts[0].activeGroup;
	}

	/** ペイン → そのスペースが見えているエディタ部分（無ければ、画面に出ていないスペースの状態キー）。 */
	private _resolveOpenTarget(token: string | undefined): ParadisAgentOpenTarget {
		if (this._workspaceSwitchService.isSwitching) {
			return { ok: false, reason: 'switching' };
		}
		let stateKey: string | undefined;
		if (token !== undefined) {
			const instanceId = this._paneTokenService.getInstanceForToken(token);
			if (instanceId === undefined) {
				return { ok: false, reason: 'paneUnresolved' };
			}
			const recorded = this._terminalScopeService.getStateKeyForInstance(instanceId);
			if (recorded !== undefined) {
				stateKey = recorded;
			} else {
				const scope = this._terminalScopeService.resolveScope(instanceId);
				if (scope.kind === 'managed') {
					stateKey = scope.stateKey;
				} else if (scope.kind === 'unscoped') {
					stateKey = this._workspaceSwitchService.activeStateKey;
				} else {
					return { ok: false, reason: 'paneUnresolved' };
				}
			}
		} else {
			stateKey = this._workspaceSwitchService.activeStateKey;
		}
		if (stateKey === undefined) {
			return { ok: true, kind: 'visible', parts: [this._editorGroupsService.mainPart] };
		}
		const parts: readonly IEditorPart[] = this._workspaceSwitchService.activeStateKey === stateKey
			? [this._editorGroupsService.mainPart]
			: [...this._auxiliaryWindowScopeService.getPinnedParts(stateKey)];
		if (!parts.length) {
			const reachable = paradisListSpaces(this._workspaceSwitchService.repositories, this._worktreeService).some(entry => entry.space === stateKey);
			return reachable ? { ok: true, kind: 'hidden', stateKey } : { ok: false, reason: 'unreachableSpace' };
		}
		return { ok: true, kind: 'visible', parts };
	}

	/**
	 * 見えている領域で、エージェントのタブを置く（paradisAgentTabPlacement.ts の決め方）。ターミナルの
	 * フォーカスは奪わない。分割したのに開けなかったときは、作った空のグループを消す。
	 */
	private async _placeTab(token: string, input: BrowserEditorInput, parts: readonly IEditorPart[], background: boolean): Promise<void> {
		const partSet = new Set(parts);
		const groups = this._editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)
			.filter(candidate => partSet.has(this._editorGroupsService.getPart(candidate)));
		const instanceId = this._paneTokenService.getInstanceForToken(token);
		const sizing = this._configurationService.getValue<ParadisEditorSplitSizing>('workbench.editor.splitSizing');
		const infos: IParadisAgentTabGroupInfo[] = groups.map(group => {
			const width = this._editorGroupsService.getPart(group).getSize(group).width;
			const hasPaneTerminal = instanceId !== undefined && group.editors.some(editor => editor instanceof TerminalEditorInput && editor.terminalInstance?.instanceId === instanceId);
			return {
				id: group.id,
				width,
				hasPaneTerminal,
				hasTerminal: group.editors.some(editor => editor instanceof TerminalEditorInput),
				hasOwnAgentTab: group.editors.some(editor => editor instanceof BrowserEditorInput && editor.id !== input.id && this._ledger.isOpenedBy(token, editor.id)),
				...(hasPaneTerminal ? { splitWidth: paradisPredictSplitWidth(width, this._rowWidths(group), sizing) } : {}),
			};
		});
		const placement = paradisChooseAgentTabPlacement(infos, this._configurationService.getValue<number>(PARADIS_AGENT_TAB_MIN_SPLIT_WIDTH_SETTING));
		// preserveFocus だけではグループが前に出ることがあるので、グループの順も変えない
		const options = { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE };
		if (placement?.kind === 'split') {
			const base = groups.find(group => group.id === placement.besideGroupId)!;
			const split = this._editorGroupsService.getPart(base).addGroup(base, GroupDirection.RIGHT);
			try {
				await this._editorService.openEditor(input, { ...options, inactive: background }, split);
			} finally {
				if (split.isEmpty) {
					this._editorGroupsService.getPart(split).removeGroup(split);
				}
			}
			return;
		}
		const group = (placement ? groups.find(candidate => candidate.id === placement.groupId) : undefined) ?? parts[0].activeGroup;
		await this._editorService.openEditor(input, { ...options, inactive: background || (placement?.inactive ?? false) }, group);
	}

	/** そのグループと同じ横の並びにあるグループの幅（左右へたどる。そのグループを含む）。 */
	private _rowWidths(group: IEditorGroup): number[] {
		const part = this._editorGroupsService.getPart(group);
		const row = [group];
		for (const direction of [GroupDirection.LEFT, GroupDirection.RIGHT]) {
			let current: IEditorGroup | undefined = group;
			while ((current = part.findGroup({ direction }, current)) !== undefined && !row.includes(current)) {
				row.push(current);
			}
		}
		return row.map(candidate => part.getSize(candidate).width);
	}

	/**
	 * 画面に出ていないスペースへ開いたタブを、そのスペースのものとして記録して待たせる。スペースに戻ったら
	 * {@link _placePendingTabs} が置く。待たせる前に、そのスペースへもう戻っていたらすぐ置く。
	 */
	private async _keepForHiddenSpace(token: string, input: BrowserEditorInput, stateKey: string, background: boolean): Promise<void> {
		if (!this._browserScopeService.assignNewViewToScope(input.id, stateKey)) {
			throw new Error('could not assign the new tab to the space of the pane');
		}
		// 先に台帳へ載せる（layout を待つ間にそのスペースへ戻られても、切り替えの通知で置ける）
		this._pendingTabs.set(input.id, { kind: 'own', token, stateKey, input, background });
		this._watchPendingTabs();
		await this._layoutHidden(input);
		this._placePendingTabsIfShown(stateKey);
	}

	/**
	 * 待っているタブのページが開いた子ページ。親と同じスペースに記録し、エディタ（補助ウィンドウを含む）へは
	 * 出さずに待たせ、親と一緒に置く。記録できなければ子ページを閉じる（今見ているスペースに見えないビューを残さない）。
	 */
	private _keepChildForHiddenSpace(child: BrowserEditorInput, parent: IParadisPendingAgentTab): void {
		// 広告などが window.open を繰り返しても、見えないビューが増え続けないようにする
		const root = this._waitingRoot(parent);
		const waitingChildren = [...this._pendingTabs.values()].filter(pending => pending.kind === 'child' && !pending.input.isDisposed());
		const underRoot = waitingChildren.filter(pending => this._waitingRoot(pending) === root).length;
		if (underRoot >= PARADIS_MAX_WAITING_CHILDREN_PER_TAB || waitingChildren.length >= PARADIS_MAX_WAITING_CHILDREN) {
			if (root.kind === 'own') {
				this._closedWaitingPages.set(root.token, (this._closedWaitingPages.get(root.token) ?? 0) + 1);
			}
			child.dispose(true);
			return;
		}
		if (!this._browserScopeService.assignNewViewToScope(child.id, parent.stateKey)) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not keep a page opened from a tab in a space that is not on screen; closing it');
			child.dispose(true);
			return;
		}
		// 待っている間に閉じられた子は、置くときと終了時に isDisposed で飛ばす
		this._pendingTabs.set(child.id, { kind: 'child', parentViewId: parent.input.id, stateKey: parent.stateKey, input: child });
		void this._layoutHidden(child).catch(error => this._logService.debug('[ParadisAgentBrowserTabs] could not lay out a hidden page opened from a waiting tab', error));
		this._placePendingTabsIfShown(parent.stateKey);
	}

	/**
	 * 窓へ付いたまま隠れているビューに大きさを与える。main のビューは作られたときから窓に付いて隠れているが、
	 * 一度も layout されていないと隠れている間の描画の小突き（`nudgeHiddenFrame`）が働かず、待ちや操作が
	 * 遅れる。隠れたままのビューを layout しても表には出ない（表示を求められるまで隠したまま）。
	 * 撮影と描画の小突きは一瞬だけ表に出すので、位置はエディタ領域に合わせる（窓の左上に置くと、その一瞬に
	 * タイトルバーやアクティビティバーの上へ描かれる）。戻って実際に置いたときに本当の大きさへ直る。
	 */
	private async _layoutHidden(input: BrowserEditorInput): Promise<void> {
		const model = await input.resolve();
		const dimension = this._editorGroupsService.mainPart.contentDimension;
		const size = paradisEstimateHiddenAgentTabSize(dimension.width, dimension.height, this._configurationService.getValue<number>(PARADIS_AGENT_TAB_MIN_SPLIT_WIDTH_SETTING));
		const origin = this._layoutService.getContainer(mainWindow, Parts.EDITOR_PART)?.getBoundingClientRect();
		await model.layout({ windowId: mainWindow.vscodeWindowId, x: origin?.left ?? 0, y: origin?.top ?? 0, width: size.width, height: size.height, zoomFactor: getZoomFactor(mainWindow), cornerRadius: 0 });
	}

	/** 待っている子ページの元をたどった、エージェントが開いたタブ（たどれなければその子自身）。 */
	private _waitingRoot(pending: IParadisPendingAgentTab): IParadisPendingAgentTab {
		let current = pending;
		const seen = new Set<string>();
		while (current.kind === 'child' && !seen.has(current.input.id)) {
			seen.add(current.input.id);
			const parent = this._pendingTabs.get(current.parentViewId);
			if (!parent) {
				break;
			}
			current = parent;
		}
		return current;
	}

	/** そのスペースがもう画面に出ていれば（待たせている間に戻られた）、待っているタブを置く。 */
	private _placePendingTabsIfShown(stateKey: string): void {
		if (!this._workspaceSwitchService.isSwitching && this._workspaceSwitchService.activeStateKey === stateKey) {
			void this._placePendingTabs(stateKey);
		}
	}

	private _watchPendingTabs(): void {
		if (this._pendingWatch.value) {
			return;
		}
		const store = new DisposableStore();
		// 完了の通知の中では置かず、切り替えの後片付け（パネルの開閉など）が済んでから置く
		let handle: ReturnType<typeof setTimeout> | undefined;
		store.add(toDisposable(() => clearTimeout(handle)));
		store.add(this._workspaceSwitchService.onDidSwitchScope(stateKey => {
			clearTimeout(handle);
			handle = setTimeout(() => void this._placePendingTabs(stateKey), 0);
		}));
		// 待っているタブのページが開いた子ページは、upstream に任せると、親がエディタに無いので置かれないか
		// （親のグループが見つからない）、新しいウィンドウの指定なら今見ているスペースに補助ウィンドウが出る
		store.add(this._browserViewWorkbenchService.registerOpenHandler({
			shouldOpenEditor: (child, _owner, options) => {
				const parent = options.parentViewId !== undefined ? this._pendingTabs.get(options.parentViewId) : undefined;
				if (!parent || child.id === parent.input.id) {
					return true;
				}
				this._keepChildForHiddenSpace(child, parent);
				return false;
			},
		}));
		// 再読み込み・終了では捨てる。どの working set にも入っていないので、残すと誰にも見えないビューになる
		store.add(this._lifecycleService.onWillShutdown(() => {
			for (const pending of [...this._pendingTabs.values()]) {
				pending.input.dispose(true);
			}
			this._pendingTabs.clear();
		}));
		this._pendingWatch.value = store;
	}

	/**
	 * そのスペースに戻ったら、待たせていたタブを置く（子ページは親を置いた後に、親のグループの裏へ）。
	 * 置けなかったタブは捨てる（台帳から外したまま残すと、どこにも置かれず終了時にも捨てられないビューになる）。
	 */
	private async _placePendingTabs(stateKey: string): Promise<void> {
		const waiting = [...this._pendingTabs.values()].filter(pending => pending.stateKey === stateKey);
		// 親を先に置く（子は親のグループへ置くため）
		waiting.sort((a, b) => (a.kind === 'own' ? 0 : 1) - (b.kind === 'own' ? 0 : 1));
		for (const pending of waiting) {
			// 置く前にまた切り替わった・戻ってきていない、なら次に戻ったときに置く
			if (this._workspaceSwitchService.isSwitching || this._workspaceSwitchService.activeStateKey !== stateKey) {
				return;
			}
			if (this._pendingTabs.get(pending.input.id) !== pending) {
				continue;
			}
			this._pendingTabs.delete(pending.input.id);
			if (pending.input.isDisposed()) {
				continue;
			}
			try {
				if (pending.kind === 'own') {
					await this._placeTab(pending.token, pending.input, [this._editorGroupsService.mainPart], pending.background);
				} else {
					await this._placeChildTab(pending.input, pending.parentViewId);
				}
			} catch (error) {
				this._logService.warn('[ParadisAgentBrowserTabs] could not place a tab opened while its space was not on screen; closing it', error);
				pending.input.dispose(true);
			}
		}
		if (this._pendingTabs.size === 0) {
			this._pendingWatch.clear();
		}
	}

	/** 子ページを、親のあるグループ（無ければメインの今のグループ）の裏のタブとして置く。 */
	private async _placeChildTab(child: BrowserEditorInput, parentViewId: string): Promise<void> {
		const parent = this._browserViewWorkbenchService.getKnownBrowserViews().get(parentViewId);
		const group = (parent ? this._editorGroupsService.groups.find(candidate => candidate.contains(parent)) : undefined)
			?? this._editorGroupsService.mainPart.activeGroup;
		await this._editorService.openEditor(child, { pinned: true, preserveFocus: true, inactive: true, activation: EditorActivation.PRESERVE }, group);
	}

	/** そのグループ群（＝ペインのスペースが見えている領域）に開いているブラウザのタブ。新しく使った順。 */
	private _browserTabsNear(group: IEditorGroup): BrowserEditorInput[] {
		const part = this._editorGroupsService.getPart(group);
		const tabs: BrowserEditorInput[] = [];
		for (const candidate of this._editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)) {
			if (this._editorGroupsService.getPart(candidate) !== part) {
				continue;
			}
			for (const editor of candidate.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE)) {
				if (editor instanceof BrowserEditorInput && !tabs.includes(editor)) {
					tabs.push(editor);
				}
			}
		}
		return tabs;
	}

	// #endregion

	// #region ツールの実体

	async openTab(token: string | undefined, url: string | undefined, background: boolean, privateAffinity?: string, label?: string): Promise<IParadisOpenAgentTabResult> {
		if (token === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		const target = url ?? 'about:blank';
		if (!paradisIsAllowedAgentTabUrl(target)) {
			return { ok: false, reason: 'invalidUrl' };
		}
		const where = this._resolveOpenTarget(token);
		if (!where.ok) {
			return where;
		}
		const slot = this.reserveSlot(token);
		if (!slot) {
			return { ok: false, reason: 'limitReached' };
		}

		let input: BrowserEditorInput | undefined;
		try {
			// Agent スコープ＝ユーザーのログイン情報を持たないエージェント専用の保存領域で、ネットワークの
			// 制限（chat.agent.networkFilter）も掛かる。共有相手を最初からエージェントにしておくので、
			// upstream の共有確認は出ない（upstream の open_browser ツールと同じ扱い）。
			input = await this._browserViewWorkbenchService.createBrowserView({
				owner: { type: 'user' },
				session: privateAffinity !== undefined
					? { scope: BrowserViewStorageScope.Agent, affinity: privateAffinity }
					: { scope: BrowserViewStorageScope.Agent },
				initialAudiences: [{ type: 'agent' }],
			});
			if (label !== undefined && label.trim().length > 0) {
				this._tabLabels.set(input.id, label.trim().slice(0, 64));
			}
			this.registerAgentTab(token, input);
			if (where.kind === 'visible') {
				await this._placeTab(token, input, where.parts, background);
			} else {
				await this._keepForHiddenSpace(token, input, where.stateKey, background);
			}
		} catch (error) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not open a tab for the agent', error);
			if (input) {
				// エディタへ出せなかったビューを残すと、誰にも見えず閉じられないタブが main に居座る。
				this._forgetView(input.id);
				input.dispose();
			}
			return { ok: false, reason: 'openFailed' };
		} finally {
			slot.dispose();
		}

		const bound = await this.bindTab(token, input);
		if (target !== 'about:blank') {
			try {
				const model = await input.resolve();
				await raceTimeout(model.loadURL(target), NAVIGATION_TIMEOUT_MS);
			} catch (error) {
				// 読み込みの失敗はページ側の問題（DNS・証明書など）。タブは開いているので成功として返し、
				// エージェントには take_snapshot 等で確かめさせる。
				this._logService.debug('[ParadisAgentBrowserTabs] navigation in the agent tab did not finish', error);
			}
		}
		// 読み込みの通知はモデルへ遅れて届くので、まだ空のページに見えるときは開くよう頼んだ URL を返す。
		const tab = this._describe(token, input);
		return {
			ok: true,
			tab: !tab.url || tab.url === 'about:blank' ? { ...tab, url: target } : tab,
			bound,
			openedCount: this.openedCount(token),
			...(where.kind === 'hidden' ? { spaceNotVisible: true } : {}),
		};
	}

	listTabs(token: string | undefined): IParadisListAgentTabsResult {
		if (token === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		// 共有先の変化の通知は遅れて届く（binding model の 100ms のまとめ）。その間に止められた承認済みの
		// タブを載せない・選ばせないよう、今の共有先で突き合わせてから答える
		this._reconcileApprovedProfileTabs();
		const tabs: IParadisAgentTabInfo[] = [];
		const seen = new Set<string>();
		const add = (input: BrowserEditorInput | undefined) => {
			if (input && !seen.has(input.id)) {
				seen.add(input.id);
				tabs.push(this._describe(token, input));
			}
		};
		const known = this._browserViewWorkbenchService.getKnownBrowserViews();
		// ユーザーがこのペインへ共有しているページすべて（current が先頭）
		for (const binding of this._bindingModel.getBindingsForToken(token)) {
			add(known.get(binding.pageId));
		}
		for (const viewId of this._ledger.agentTabsOf(token)) {
			add(this._agentInputs.get(viewId));
		}
		// 共有したページ・許可したタブから開いたタブ（許可の控え。エージェントが自分で開いたタブとは重ならない）
		for (const viewId of this._bindingModel.getAgentTabsForToken(token)) {
			add(known.get(viewId));
		}
		const closedWaitingPages = this._closedWaitingPages.get(token);
		this._closedWaitingPages.delete(token);
		return { ok: true, tabs, openedCount: this.openedCount(token), ...(closedWaitingPages ? { closedWaitingPages } : {}) };
	}

	async selectTab(token: string | undefined, tabId: string): Promise<IParadisSelectAgentTabResult> {
		if (token === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		this._reconcileApprovedProfileTabs();
		// 選べるのは自分が開いたタブと、今このペインに共有されているタブ（共有し直さずに current にする）だけ。
		const input = this._browserViewWorkbenchService.getKnownBrowserViews().get(tabId);
		const isShared = this._isSharedWith(token, tabId);
		// 共有したページから開いたタブは許可済み（共有し直さずに current にする）
		const isGranted = !this.isOpenedBy(token, tabId) && this._bindingModel.getAgentTabsForToken(token).includes(tabId);
		if (!input || !(this.isOpenedBy(token, tabId) || isShared || isGranted)) {
			return { ok: false, reason: 'unknownTab' };
		}
		if (isShared || isGranted) {
			return { ok: true, tab: this._describe(token, input), bound: true };
		}
		if (this._isRevokedByUser(token, tabId)) {
			return { ok: false, reason: 'revokedByUser' };
		}
		const bound = await this.bindTab(token, input);
		return { ok: true, tab: this._describe(token, input), bound };
	}

	async closeTab(token: string | undefined, tabId: string): Promise<IParadisCloseAgentTabResult> {
		if (token === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		const input = this._agentInputs.get(tabId);
		if (!input) {
			return { ok: false, reason: this._browserViewWorkbenchService.getKnownBrowserViews().has(tabId) ? 'notOwned' : 'unknownTab' };
		}
		if (!this.isOpenedBy(token, tabId)) {
			return { ok: false, reason: 'notOwned' };
		}
		// 切替の最中や、別のスペースへ退避中のタブ（エディタから外れている）は閉じない。退避中のタブを
		// エディタを通さずに捨てると、スペースを戻したときの復元が壊れる。
		if (this._workspaceSwitchService.isSwitching) {
			return { ok: false, reason: 'switching' };
		}
		// 画面に出ていないスペースへ開いて、まだ置いていないタブは working set に入っていないので、そのまま捨てられる
		if (this._pendingTabs.has(tabId)) {
			input.dispose(true);
			return { ok: true, openedCount: this.openedCount(token) };
		}
		const groups = this._editorGroupsService.groups.filter(group => group.contains(input));
		if (groups.length === 0) {
			return { ok: false, reason: 'tabNotVisible' };
		}
		for (const group of groups) {
			await group.closeEditor(input, { preserveFocus: true });
		}
		return { ok: true, openedCount: this.openedCount(token) };
	}

	async requestPage(token: string | undefined, reason: string | undefined, urlHint: string | undefined, cancellation?: CancellationToken): Promise<IParadisAgentPageRequestResult> {
		if (token === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		if (this._pendingRequests.has(token)) {
			return { ok: false, reason: 'alreadyPending' };
		}
		const resolved = this.resolveTarget(token);
		if (!resolved.ok) {
			return resolved;
		}
		// 自分が開いたタブは承認不要なので、候補からは外す（select_browser_tab で移れる）。
		const candidates = this._browserTabsNear(resolved.group).filter(input => !this.isOpenedBy(token, input.id));
		if (candidates.length === 0) {
			return { ok: false, reason: 'noPages' };
		}
		const hint = urlHint?.trim();
		const primary = (hint ? candidates.find(input => (input.url ?? '').includes(hint)) : undefined) ?? candidates[0];

		this._pendingRequests.add(token);
		// 締め切りは1本: ダイアログ・ページ選び・共有の完了までをまとめて打ち切る。
		const deadline = new ParadisApprovalDeadline(cancellation);
		let lateBinding: Promise<unknown> | undefined;
		try {
			const answer = await this._askForPage(token, paradisSanitizeAgentPageRequestReason(reason), primary, candidates, deadline.token);
			if (answer === 'busy') {
				return { ok: false, reason: 'alreadyPending' };
			}
			if (answer === 'recentlyDenied') {
				return { ok: false, reason: 'recentlyDenied' };
			}
			if (typeof answer === 'string' || deadline.token.isCancellationRequested) {
				// 断られた（denied）のか、答えが得られなかった（締め切り・速押しの打ち切り）のかを分けて返す。
				return { ok: true, approved: false, timedOut: answer !== 'denied' };
			}
			const chosen = answer;
			// 前からこのペインへ共有していたページなら、締め切りを過ぎても共有ごとは外さない（承認の前からある共有）
			const sharedBefore = this._isSharedWith(token, chosen.id);
			const binding = this._bindTabForPageId(token, chosen);
			const bound = await raceCancellation(binding, deadline.token);
			if (bound === undefined) {
				// 締め切りを過ぎた。エージェントには時間切れと返したので、後から共有が成立しても外す。
				// 外し終えるまでこのペインの次の求めを受け付けない（新しい求めの共有を、古い共有が
				// 上書きしてから外してしまうのを防ぐ）。外すのは実際に共有したページ（upstream が共有用に開き直した
				// タブを含む）だけ
				lateBinding = binding.then(pageId => pageId !== false && !(sharedBefore && pageId === chosen.id) ? this._withdrawLateShare(token, pageId) : undefined);
				return { ok: true, approved: false, timedOut: true };
			}
			if (bound === false) {
				return { ok: false, reason: 'shareFailed' };
			}
			// upstream が共有用に別タブを開き直した場合は、実際に共有されたタブを返す。
			const shared = this._browserViewWorkbenchService.getKnownBrowserViews().get(bound) || chosen;
			return { ok: true, approved: true, tab: this._describe(token, shared) };
		} finally {
			deadline.dispose();
			if (lateBinding) {
				void lateBinding.finally(() => this._pendingRequests.delete(token));
			} else {
				this._pendingRequests.delete(token);
			}
		}
	}

	async bindTabWithin(token: string, input: BrowserEditorInput, cancellation: CancellationToken): Promise<boolean | undefined> {
		const grant = this._usesGrant(token, input.id);
		const sharedBefore = this._isSharedWith(token, input.id);
		const binding = this._bindTabForPageId(token, input);
		const bound = await raceCancellation(binding, cancellation);
		if (bound === undefined) {
			void binding.then(pageId => pageId === false || (sharedBefore && pageId === input.id)
				? undefined
				: grant ? this._bindingModel.revokeAgentTab(token, input.id) : this._withdrawLateShare(token, pageId));
			return undefined;
		}
		return bound !== false;
	}

	/**
	 * 締め切り後に成立した共有を外す。外すのはそのページの共有だけ（共有は付け替えではなく追加なので、
	 * そのペインがほかに共有しているページは残す）。
	 */
	private async _withdrawLateShare(token: string, pageId: string): Promise<void> {
		if (!this._isSharedWith(token, pageId)) {
			return;
		}
		try {
			await this._asAgentMove(token, () => this._bindingModel.unbindPageFromToken(pageId, token));
		} catch (error) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not withdraw a share that completed after the deadline', error);
		}
	}

	// #endregion

	// #region 承認ダイアログ

	/**
	 * 承認ダイアログ。ワークベンチ内のダイアログ（custom）にしているのは、締め切りで閉じられるように
	 * するため（ネイティブのシートは取り消せない）と、内蔵ブラウザの上に確実に出すため
	 * （`monaco-dialog-modal-block` は overlayManager に登録済み）。fork の自前のモーダルはどれもワークベンチの
	 * ダイアログの層より下（vs/paradis/browser/paradisModal.ts の表）なので、開いていてもその裏に隠れない。
	 */
	approvalBlock(token: string, cooldownKey?: string): 'recentlyDenied' | 'busy' | undefined {
		const deniedUntil = this._deniedUntil.get(cooldownKey !== undefined ? `${token}\n${cooldownKey}` : token);
		if (deniedUntil !== undefined && Date.now() < deniedUntil) {
			return 'recentlyDenied';
		}
		return this._pendingApprovals.has(token) ? 'busy' : undefined;
	}

	async askApproval(token: string, request: IParadisAgentApprovalRequest, cancellation: CancellationToken): Promise<ParadisAgentApprovalOutcome> {
		const cooldownKey = request.cooldownKey !== undefined ? `${token}\n${request.cooldownKey}` : token;
		const deniedUntil = this._deniedUntil.get(cooldownKey);
		if (deniedUntil !== undefined) {
			if (Date.now() < deniedUntil) {
				// 画面を出さずに断る経路もログに残す（「確認の画面が出ないまま断られた」を後から追えるように）
				this._logService.info('[ParadisAgentBrowserTabs] approval dialog: outcome=recentlyDenied, shown=false, elapsedMs=0');
				return 'recentlyDenied';
			}
			this._deniedUntil.delete(cooldownKey);
		}
		if (this._pendingApprovals.has(token)) {
			this._logService.info('[ParadisAgentBrowserTabs] approval dialog: outcome=busy, shown=false, elapsedMs=0');
			return 'busy';
		}
		this._pendingApprovals.add(token);
		const askedAt = Date.now();
		try {
			// ほかのペインの承認が出ている間は順番を待つ（待っている間も締め切りは進む）。
			const { outcome, shown } = await this._approvalQueue.queue(() => cancellation.isCancellationRequested
				? Promise.resolve({ outcome: 'cancelled' as const, shown: false })
				: this._showApproval(token, request, cancellation));
			// 放置された: 締め切りまで答えが無かった。呼び出し元の取り消し（エージェント側で中断した）と速押しの
			// 打ち切り（利用者は押している。続けて出たダイアログへの連続クリックで起きる）は放置ではないので、
			// 数えも打ち消しもしない。自動の断りは、利用者が拒否したときと、放置が続いたときだけ。
			const ignored = outcome === 'cancelled' && approvalDeadlines.get(cancellation)?.timedOut === true;
			if (outcome === 'denied') {
				this._unansweredStreak.delete(cooldownKey);
				this._deniedUntil.set(cooldownKey, Date.now() + DENIAL_COOLDOWN_MS);
			} else if (ignored) {
				// 画面に出る前に終わったもの（順番待ちのまま締め切られたなど）は数えない。
				if (shown) {
					const streak = (this._unansweredStreak.get(cooldownKey) ?? 0) + 1;
					if (streak >= UNANSWERED_COOLDOWN_STREAK) {
						this._unansweredStreak.delete(cooldownKey);
						this._deniedUntil.set(cooldownKey, Date.now() + DENIAL_COOLDOWN_MS);
					} else {
						this._unansweredStreak.set(cooldownKey, streak);
					}
				}
			} else if (outcome !== 'cancelled' && outcome !== 'unanswered') {
				this._unansweredStreak.delete(cooldownKey);
			}
			// 承認以外の結果も残す（「画面を見ていないのに断られた」を後から追えるように。表示から 1 秒未満の拒否は、
			// ほかへ打っていた Enter・Esc が当たった可能性が高い）。文言・ペインの名前・理由は出さない
			this._logService.info(`[ParadisAgentBrowserTabs] approval dialog: outcome=${outcome}, shown=${shown}, elapsedMs=${Date.now() - askedAt}${request.cooldownKey !== undefined ? `, kind=${request.cooldownKey.split(':')[0]}` : ''}`);
			return outcome;
		} finally {
			this._pendingApprovals.delete(token);
		}
	}

	/** 結果と、ダイアログが一度でも実際に画面に出たか。 */
	private async _showApproval(token: string, request: IParadisAgentApprovalRequest, cancellation: CancellationToken): Promise<{ readonly outcome: ParadisAgentApprovalOutcome; readonly shown: boolean }> {
		let shown = false;
		const outcome = await this._promptApproval(token, request, cancellation, () => { shown = true; });
		return { outcome, shown };
	}

	private async _promptApproval(token: string, request: IParadisAgentApprovalRequest, cancellation: CancellationToken, onShown: () => void): Promise<ParadisAgentApprovalOutcome> {
		type Choice = ParadisAgentApprovalChoice | 'deny';
		// ボタンの並びは意味を持つ:
		//  - 先頭（index 0）に既定のフォーカスが当たる。打ちかけの Enter が当たるよう「拒否」を置く
		//  - macOS の ⌘D は index 1 を押す。2つ目の選択肢（ページを選び直す）があればそれを置く
		//    （選び直しは続けて一覧から選ぶ必要がある）。無ければ承認が index 1 になるので、⌘D で
		//    決まった承認は下で聞き直す
		// ニーモニック（&&）は付けない。Alt との組み合わせで意図せず押されないようにするため。
		const buttons: { label: string; run: () => Choice }[] = [
			{ label: localize('paradis.agentTabs.approval.deny', "拒否"), run: () => 'deny' },
		];
		if (request.alternativeLabel) {
			buttons.push({ label: request.alternativeLabel, run: () => 'alternative' });
		}
		buttons.push({ label: request.approveLabel, run: () => 'approve' });

		const paneLabel = this._describePane(token);
		const message = request.messageTemplate(paneLabel);
		let detail = request.detail;
		let notice: string | undefined;
		this._requestAttention();
		for (let attempt = 0; attempt < 3; attempt++) {
			const marker = `paradis-agent-approval-${++this._approvalSerial}`;
			const calledAt = Date.now();
			const watch = new DisposableStore();
			let shownAt: number | undefined;
			let shortcutUsed = false;
			try {
				// 1秒の猶予は、ダイアログが実際に画面に出た時刻から数える（upstream はダイアログを1つずつ
				// 出すので、前のダイアログの後ろで待っていた間を数えない）。
				const poll = mainWindow.setInterval(() => {
					if (shownAt === undefined && this._isDialogShown(marker)) {
						shownAt = Date.now();
						// 出たと分かったら見張りを止める（この後は何もしないため）
						mainWindow.clearInterval(poll);
						onShown();
					}
				}, DIALOG_SHOWN_POLL_MS);
				watch.add(toDisposable(() => mainWindow.clearInterval(poll)));
				if (isMacintosh) {
					for (const { window } of dom.getWindows()) {
						watch.add(dom.addDisposableListener(window, dom.EventType.KEY_DOWN, (event: KeyboardEvent) => {
							if (event.metaKey && event.key.toLowerCase() === 'd') {
								shortcutUsed = true;
							}
						}, true));
					}
				}
				// cancelButton を付けないので、Esc と閉じるボタンは結果なし（＝拒否）になる。
				const { result } = request.present
					? { result: await request.present({ message, paneLabel, markerClass: marker, notice, token: cancellation }) }
					: await this._dialogService.prompt<Choice>({
						type: 'warning',
						message,
						detail: detail.join('\n\n'),
						buttons,
						custom: { classes: [PARADIS_AGENT_APPROVAL_DIALOG_CLASS, marker] },
						token: cancellation,
					});
				if (cancellation.isCancellationRequested) {
					return 'cancelled';
				}
				if (result === undefined || result === 'deny') {
					if (shownAt !== undefined) {
						return 'denied';
					}
					// 画面に出たのを一度も見届けないまま閉じた（出る前に、ほかへ打っていた Enter・Esc が当たったなど）。利用者は
					// 確認を見ていないので、拒否としては扱わない（3 分の自動の断りも始めない）。下で聞き直す。
					// 出たかは DIALOG_SHOWN_POLL_MS（50 ミリ秒）おきに見ているので、出てから 50 ミリ秒未満で閉じたものも
					// ここに入る。人が読んで断れる長さではないので、同じく聞き直す（聞き直した確認を断れば、拒否になる）
					notice = localize('paradis.agentTabs.approval.closedBeforeShown', "前の確認は、画面に出る前に閉じられました。もう一度確認しています。ボタンをクリックして答えてください。");
				} else {
					const elapsed = Date.now() - (shownAt ?? calledAt);
					// Computer Use がターミナル類へ入力を送っている最中と直後の承認は、そこで走らせたスクリプトが押した可能性が
					// ある（Computer Use は Para Code を直接は操作できないが、ターミナルの osascript は押せる）。確定させずに聞き直す
					const duringCommandInput = paradisComputerUseCommandInputNear(calledAt);
					if (!shortcutUsed && elapsed >= PARADIS_AGENT_APPROVAL_GUARD_MS && !duringCommandInput) {
						return result;
					}
					// 表示直後の承認や ⌘D での承認は、ほかの場所へ打っていたキーが当たった可能性が高い。もう一度聞く。
					notice = duringCommandInput
						? localize('paradis.agentTabs.approval.duringComputerUse', "エージェントが Computer Use でターミナルなどを操作している最中、または直後に押されたため、もう一度確認しています。操作が止まってから、ボタンをクリックして答えてください。")
						: localize('paradis.agentTabs.approval.tooFast', "表示された直後、またはキーボードのショートカットで押されたため、もう一度確認しています。ボタンをクリックして答えてください。");
				}
			} finally {
				watch.dispose();
			}
			detail = [notice, ...request.detail];
		}
		return 'unanswered';
	}

	/**
	 * Para Code のウィンドウがどれも前面に無いときに承認ダイアログを出すなら、知らせる。知らせないと、
	 * 利用者は気付かないまま締め切りを迎える。macOS は Dock のアイコンが1回弾み、Dock のアイコンに点が
	 * 付く。Windows/Linux はタスクバーのボタンが点滅し続ける。点と点滅は、知らせたウィンドウに
	 * フォーカスが移るまで消えない（main の `showNotifyFocus` / `clearNotifyFocus`）。
	 * 前面に出すことはしない（ほかのアプリへ打っているキーを、このダイアログが受け取らないように）。
	 * 前面かどうかはネイティブのウィンドウで判定する（{@link ParadisNativeWindowFocus} を参照）。
	 */
	private _requestAttention(): void {
		if (!this._windowFocus.isAwayFrom(Array.from(dom.getWindows(), ({ window }) => window.vscodeWindowId))) {
			return;
		}
		// ダイアログはワークベンチのアクティブなウィンドウに出る
		this._nativeHostService.focusWindow({ targetWindowId: dom.getActiveWindow().vscodeWindowId, mode: FocusMode.Notify }).catch(error => {
			this._logService.trace('[ParadisAgentBrowserTabs] could not ask for attention for an approval dialog', error);
		});
	}

	/** その印の付いた承認ダイアログが、どれかのウィンドウに出ているか。 */
	private _isDialogShown(marker: string): boolean {
		for (const { window } of dom.getWindows()) {
			// 生きた一覧を1回引くだけで、要素の中身は触らない。
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			if (window.document.getElementsByClassName(marker).length > 0) {
				return true;
			}
		}
		return false;
	}

	/** 選ばれたタブ、または承認されなかった理由を返す。 */
	private async _askForPage(token: string, reason: string | undefined, primary: BrowserEditorInput, candidates: readonly BrowserEditorInput[], cancellation: CancellationToken): Promise<BrowserEditorInput | Exclude<ParadisAgentApprovalOutcome, ParadisAgentApprovalChoice>> {
		// ページの中身を読み書きできる拡張機能が入っていれば知らせる（D4）。確かめられないときも知らせる側に倒す
		const extensionWarning = await this._browserExtensionsService.getShareWarning({ kind: 'view', viewId: primary.id });
		const detail = [
			reason ? localize('paradis.agentTabs.request.reason', "エージェントが書いた理由: {0}", reason) : undefined,
			localize('paradis.agentTabs.request.page', "共有するページ: {0}", this._pageLabel(primary)),
			localize('paradis.agentTabs.request.effect', "共有すると、このターミナルのエージェントはページを読んだり操作したりできます。共有はブラウザの共有ボタンからいつでも止められ、エージェントが別のタブへ移った時点でも終わります。"),
			extensionWarning,
		].filter((line): line is string => line !== undefined);
		const choice = await this.askApproval(token, {
			messageTemplate: pane => localize('paradis.agentTabs.request.message', "{0} のエージェントが、ブラウザのページを使いたいと求めています", pane),
			detail,
			approveLabel: localize('paradis.agentTabs.request.share', "このページを共有"),
			alternativeLabel: candidates.length > 1 ? localize('paradis.agentTabs.request.pick', "別のページを選ぶ…") : undefined,
		}, cancellation);
		if (choice === 'approve') {
			return primary;
		}
		if (choice !== 'alternative') {
			return choice;
		}

		type Item = IQuickPickItem & { readonly input: BrowserEditorInput };
		// 別のページを選ぶときも、候補ごとに拡張機能の知らせを出す（D4）
		const warnings = await Promise.all(candidates.map(input => this._browserExtensionsService.getShareWarning({ kind: 'view', viewId: input.id })));
		if (cancellation.isCancellationRequested) {
			return 'cancelled';
		}
		const items: Item[] = candidates.map((input, index) => ({ label: this._displayTitle(input), description: input.url, detail: warnings[index], input }));
		const picked = await this._quickInputService.pick(items, {
			title: localize('paradis.agentTabs.request.pickTitle', "エージェントに共有するページ"),
			placeHolder: localize('paradis.agentTabs.request.pickPlaceholder', "共有するページを選んでください（Esc で拒否）"),
			ignoreFocusLost: true,
		}, cancellation);
		if (cancellation.isCancellationRequested) {
			return 'cancelled';
		}
		return picked?.input ?? 'denied';
	}

	/**
	 * ダイアログに出すペインの呼び名。ターミナルのタイトルはエージェントが OSC で書き換えられるので、
	 * 危ない文字を落としたうえで、書き換えられないターミナル番号とスペース名を並べる。
	 */
	private _describePane(token: string): string {
		const title = paradisSanitizeDisplayText(this._bindingModel.getPanes().find(pane => pane.token === token)?.title, PANE_TITLE_MAX_LENGTH);
		const instanceId = this._paneTokenService.getInstanceForToken(token);
		const stateKey = instanceId !== undefined ? this._terminalScopeService.getStateKeyForInstance(instanceId) : undefined;
		const spaceName = stateKey !== undefined
			? paradisSanitizeDisplayText(paradisListSpaces(this._workspaceSwitchService.repositories, this._worktreeService).find(entry => entry.space === stateKey)?.name, PANE_TITLE_MAX_LENGTH)
			: undefined;
		const where = instanceId === undefined
			? undefined
			: spaceName
				? localize('paradis.agentTabs.pane.whereWithSpace', "ターミナル {0}・スペース「{1}」", instanceId, spaceName)
				: localize('paradis.agentTabs.pane.where', "ターミナル {0}", instanceId);
		if (title && where) {
			return localize('paradis.agentTabs.pane.titleAndWhere', "「{0}」（{1}）", title, where);
		}
		return title ? localize('paradis.agentTabs.pane.title', "「{0}」", title) : where ?? localize('paradis.agentTabs.pane.unknown', "ターミナル");
	}

	private _displayTitle(input: BrowserEditorInput): string {
		return paradisSanitizeDisplayText(input.title || input.getName(), 120) ?? input.getName();
	}

	private _pageLabel(input: BrowserEditorInput): string {
		const title = this._displayTitle(input);
		const url = paradisSanitizeDisplayText(input.url, 200);
		return url && url !== title ? `${title} (${url})` : title;
	}

	// #endregion

	async shareOpenedTab(token: string, input: BrowserEditorInput): Promise<ParadisOpenedTabGrantResult> {
		try {
			const model = await input.resolve();
			await this._waitForStableScope(input.id);
			const result = await this._bindingModel.grantOpenedTab(model, token);
			if (result === 'granted') {
				await this._shareApproved(model);
			}
			return result;
		} catch (error) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not share a tab opened from a shared page with the pane', error);
			return 'notEligible';
		}
	}

	async bindTab(token: string, input: BrowserEditorInput): Promise<boolean> {
		return (await this._bindTabForPageId(token, input)) !== false;
	}

	/** {@link bindTab} の本体。実際に共有（または許可）したページの ID を返す。できなければ false。 */
	private async _bindTabForPageId(token: string, input: BrowserEditorInput): Promise<string | false> {
		const grant = this._usesGrant(token, input.id);
		if (grant && this._isRevokedByUser(token, input.id)) {
			// ユーザーが共有を解いた自分のタブは、エージェントの求めでは許可し直さない
			return false;
		}
		try {
			return await this._asAgentMove(token, async () => {
				const model = await input.resolve();
				await this._waitForStableScope(input.id);
				await this._shareApproved(model);
				if (grant) {
					return await this._bindingModel.grantAgentTab(model, token) ? input.id : false;
				}
				// upstream が共有用のタブを開き直したときは、そのタブの ID が返る
				return await this._bindingModel.sharePageWithPane(model, token) ?? false;
			});
		} catch (error) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not share the tab with the calling pane', error);
			return false;
		}
	}

	/** ユーザーがそのページをそのペインへ共有しているか（1 つのペインは複数のページを共有できる）。 */
	private _isSharedWith(token: string, viewId: string): boolean {
		return this._bindingModel.getBindingsForToken(token).some(binding => binding.pageId === viewId);
	}

	/** そのペインが自分で開いたタブ（承認済みのユーザーのプロファイルのタブを除く）は、共有ではなく許可で使う。 */
	/** ユーザーがそのペインとの共有を解いた、そのペインのエージェントが自分で開いたタブか。 */
	private _isRevokedByUser(token: string, viewId: string): boolean {
		return this._userRevokedTabs.get(viewId) === token && this._ledger.isOpenedBy(token, viewId);
	}

	async unsharePageFromPane(token: string, pageId: string): Promise<void> {
		if (this._bindingModel.getBindingsForPage(pageId).some(binding => binding.token === token)) {
			await this._bindingModel.unbindPageFromToken(pageId, token);
		}
		// 共有の裏に、同じペインの自分のタブの許可が残っていることがある（共有を外すと許可へ戻る）。取り直してから見る
		await this._bindingModel.refresh(true);
		const ownTab = this._ledger.isOpenedBy(token, pageId);
		if (ownTab) {
			// 外す前に印を付ける（外している間にエージェントが選び直しても、付け直させない）
			this._userRevokedTabs.set(pageId, token);
			// 再起動の後にも付け直さない（控えから外す）
			this._onDidChangeAgentTabs.fire();
		}
		if (ownTab || this._bindingModel.getAgentTabOwnersForPage(pageId).includes(token)) {
			await this._bindingModel.revokeAgentTab(token, pageId, { throwOnFailure: true });
		}
		await this._bindingModel.releaseShareMarkIfUnused(pageId);
	}

	private _usesGrant(token: string, viewId: string): boolean {
		return this._ledger.isOpenedBy(token, viewId) && !this._ledger.isApprovedProfileTab(viewId);
	}

	/**
	 * ここへ来る共有は、どれも Para Code 側で承認済み（エージェント自身のタブ、ユーザーが承認ダイアログで
	 * 許可したタブやプロファイル、そのペインが作ったプロファイル）。そのまま共有に進むと upstream の
	 * 「Share this browser page with the agent?」確認（既定のフォーカスが Allow）がもう1枚出て二重の
	 * 確認になるので、先にページの共有相手へエージェントを加えておく。upstream の確認は、共有済みの
	 * ページには出ない（`setSharedWithAgent` が最初に共有済みかを見る）。
	 *
	 * ネットワークの制限でそのまま共有できないタブ（`isDirectlyShareable` が false）には何もしない。
	 * その場合は upstream の流れ（共有用のタブを開き直す確認）に任せる。
	 */
	restoreShareMark(model: IBrowserViewModel): Promise<void> {
		return this._shareApproved(model);
	}

	private async _shareApproved(model: IBrowserViewModel): Promise<void> {
		if (model.sharingState !== BrowserViewSharingState.Available || !model.isDirectlyShareable) {
			return;
		}
		const store = new DisposableStore();
		try {
			const shared = Event.toPromise(Event.filter(model.onDidChangeSharingState, state => state === BrowserViewSharingState.Shared), store);
			await this._browserViews.setAudience(model.id, { type: 'agent' }, true);
			// モデルが共有済みになったのを見てから進む（見る前に進むと upstream の確認が出る）。
			await raceTimeout(shared, SHARE_STATE_TIMEOUT_MS);
		} catch (error) {
			this._logService.warn('[ParadisAgentBrowserTabs] could not mark the approved page as shared', error);
		} finally {
			store.dispose();
		}
	}

	private async _waitForStableScope(viewId: string): Promise<void> {
		if (this._browserScopeService.resolveScope(viewId).kind !== 'pending') {
			return;
		}
		const store = new DisposableStore();
		try {
			await raceTimeout(Event.toPromise(Event.filter(this._browserScopeService.onDidChangeStableScope, event => event.viewId === viewId), store), SCOPE_SETTLE_TIMEOUT_MS);
		} finally {
			store.dispose();
		}
	}

	noteHumanCheck(token: string | undefined, tabId: string, kind: ParadisHumanCheckKind | undefined): void {
		if (token === undefined) {
			return;
		}
		const key = `${token}\n${tabId}`;
		this._humanCheckNotices.deleteAndDispose(key);
		const input = this._browserViewWorkbenchService.getKnownBrowserViews().get(tabId);
		if (kind === undefined || !input || !this._isUsableBy(token, tabId)) {
			return;
		}
		const title = paradisSanitizeDisplayText(input.title || input.getName(), PANE_TITLE_MAX_LENGTH) || paradisUrlOrigin(input.url);
		const store = new DisposableStore();
		const handle = this._notificationService.notify({
			severity: Severity.Warning,
			sticky: true,
			message: kind === 'page'
				? localize('paradis.agentTabs.humanCheck.page', "{0} のエージェントが使っているタブ「{1}」に、Cloudflare の確認（Verify you are human）が出ています。エージェントは待っています。タブを開いて確認を通してください。", this._describePane(token), title)
				: localize('paradis.agentTabs.humanCheck.widget', "{0} のエージェントが使っているタブ「{1}」で、フォームの Cloudflare の確認（Verify you are human）が終わっていないため、エージェントが先へ進めません。タブを開いて確認を通してください。", this._describePane(token), title),
			actions: {
				primary: [toAction({
					id: 'paradis.agentTabs.humanCheck.reveal',
					label: localize('paradis.agentTabs.humanCheck.reveal', "タブを開く"),
					run: () => this._revealHumanCheckTab(input),
				})],
			},
		});
		store.add(toDisposable(() => handle.close()));
		store.add(handle.onDidClose(() => {
			if (this._humanCheckNotices.get(key) === store) {
				this._humanCheckNotices.deleteAndLeak(key);
				store.dispose();
			}
		}));
		store.add(input.onWillDispose(() => this._humanCheckNotices.deleteAndDispose(key)));
		// 共有を外した・ペインが終わったなど、このペインのタブでなくなったら閉じる
		store.add(this._bindingModel.onDidChange(() => {
			if (!this._isUsableBy(token, tabId)) {
				this._humanCheckNotices.deleteAndDispose(key);
			}
		}));
		this._humanCheckNotices.set(key, store);
	}

	/** そのペインが使えるタブか（自分で開いた・共有された・共有したページから開いた）。 */
	private _isUsableBy(token: string, tabId: string): boolean {
		return this.isOpenedBy(token, tabId) || this._isSharedWith(token, tabId) || this._bindingModel.getAgentTabsForToken(token).includes(tabId);
	}

	/**
	 * 通知の「タブを開く」。押した時点でタブを探す。今のエディタに無く、タブが別のスペースのものなら、そのスペースへ
	 * 切り替えてから開く（ユーザーが押したときだけ。勝手に前面へは出さない）。
	 */
	private async _revealHumanCheckTab(input: BrowserEditorInput): Promise<void> {
		if (input.isDisposed()) {
			return;
		}
		let group = this._editorGroupsService.groups.find(candidate => candidate.contains(input));
		if (!group) {
			const scope = this._browserScopeService.resolveScope(input.id);
			const stateKey = scope.kind === 'managed' ? scope.stateKey : undefined;
			if (stateKey !== undefined && stateKey !== this._workspaceSwitchService.activeStateKey) {
				await this._workspaceSwitchService.switchToStateKey(stateKey);
				if (input.isDisposed()) {
					return;
				}
				group = this._editorGroupsService.groups.find(candidate => candidate.contains(input));
			}
		}
		await this._editorService.openEditor(input, { pinned: true }, group);
	}

	agentTabsForRestore(): IParadisLiveAgentTab[] {
		const tabs: IParadisLiveAgentTab[] = [];
		const dropped = this.agentTabsDroppedFromRestore();
		for (const [viewId, input] of this._agentInputs) {
			const token = this._ledger.ownerOf(viewId);
			if (token === undefined || this._ledger.isApprovedProfileTab(viewId) || this._pendingTabs.has(viewId) || dropped.has(viewId)) {
				continue;
			}
			tabs.push({ token, tabId: viewId, url: input.url, label: this._tabLabels.get(viewId) });
		}
		return tabs;
	}

	agentTabsDroppedFromRestore(): Set<string> {
		const dropped = new Set<string>(this._shareStoppedTabs);
		for (const [viewId, token] of this._userRevokedTabs) {
			if (this._ledger.isOpenedBy(token, viewId)) {
				dropped.add(viewId);
			}
		}
		for (const binding of this._bindingModel.bindings) {
			dropped.add(binding.pageId);
		}
		return dropped;
	}

	async restoreAgentTab(token: string, tabId: string): Promise<ParadisAgentTabRestoreResult> {
		const input = this._browserViewWorkbenchService.getKnownBrowserViews().get(tabId);
		if (input === undefined) {
			return 'missing';
		}
		const owner = this._ledger.ownerOf(tabId);
		if (owner !== undefined && owner !== token) {
			return 'taken';
		}
		// 利用者が共有しているタブ（ほかのペインへ、または利用者のタブとして使い始めたもの）は、エージェントのタブに戻さない
		if (this._bindingModel.getBindingsForPage(tabId).length > 0 || this._bindingModel.getAgentTabOwnersForPage(tabId).some(other => other !== token)) {
			return 'taken';
		}
		if (owner === token && this._bindingModel.getAgentTabsForToken(token).includes(tabId)) {
			return 'alreadyOwned';
		}
		if (owner === token && (this._isRevokedByUser(token, tabId) || this._shareStoppedTabs.has(tabId))) {
			// 利用者が共有を解いた・止めたタブは、エージェントの求めでは付け直さない
			return 'revoked';
		}
		if (this._workspaceSwitchService.isSwitching) {
			// スペースの切り替えの最中は、タブとペインのスペースが決まらない（後でもう一度試す）
			return 'unbound';
		}
		if (owner === undefined) {
			// 開くときと同じく、上限の枠を取ってから載せる
			const slot = this.reserveSlot(token);
			if (!slot) {
				return 'limit';
			}
			try {
				this.registerAgentTab(token, input);
			} finally {
				slot.dispose();
			}
		}
		return await this.bindTab(token, input) ? 'restored' : 'unbound';
	}

	private _describe(token: string, input: BrowserEditorInput): IParadisAgentTabInfo {
		const openedByAgent = this.isOpenedBy(token, input.id);
		const active = this._isSharedWith(token, input.id);
		// 共有したページから開いたタブ（許可済み）も、そのペインが使えるので全部見せる
		const usable = openedByAgent || active || this._bindingModel.getAgentTabsForToken(token).includes(input.id);
		return {
			tabId: input.id,
			// 共有していないユーザーのタブは、どこのサイトかだけを見せる（パスやクエリに個人の情報が載りうる）。
			url: usable ? input.url ?? '' : paradisUrlOrigin(input.url),
			title: usable ? input.title || input.getName() : '',
			openedByAgent,
			active,
		};
	}
}

registerSingleton(IParadisAgentBrowserTabsService, ParadisAgentBrowserTabsService, InstantiationType.Delayed);

