/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントのタブ操作と、ページ共有の「エージェントが要求 → ユーザーが承認」の
// shared process ⇔ renderer 契約。形は `open_browser_profile`（paradisBrowserProfileMcp.ts）に揃えてある:
// renderer は内部情報を含み得る文字列を返さず構造化された結果だけを返し、LLM 向けの英文への
// 翻訳は shared process 側（paradisAgentBrowserService.ts）が持つ。
//
// 規則:
//  - エージェントが開けるタブは1ペインあたり {@link PARADIS_AGENT_TAB_LIMIT} 枚まで
//  - 閉じられるのは、そのペインのエージェントが自分で開いたタブだけ（ユーザーのタブは閉じない）
//  - エージェントが開いたタブは最初から共有済み（承認済み）。ユーザーのタブは要求 → 承認を経る
//  - ユーザーのタブを使えるのは、そのタブが共有されている間だけ。エージェントが自分のタブへ共有を
//    移したら、ユーザーのタブへ戻るにはもう一度頼む（見えないまま使い続けられないようにする）
//  - どのタブもエージェント用の保存領域（Agent スコープ）で開き、ネットワークの制限が掛かる

/** shared process → renderer のチャネル名。 */
export const PARADIS_AGENT_BROWSER_TABS_CHANNEL = 'paradisAgentBrowserTabs';

/** チャネルのメソッド名。 */
export const ParadisAgentTabMethod = {
	Open: 'openTab',
	List: 'listTabs',
	Select: 'selectTab',
	Close: 'closeTab',
	RequestPage: 'requestPage',
	/** タブに人の確認（Cloudflare）が出た・通った（paradisBrowserHumanCheck.ts）。args: [token, tabId, kind | null] */
	NoteHumanCheck: 'noteHumanCheck',
} as const;

/**
 * 1ペインのエージェントが同時に開いておけるタブの上限。どのタブも裏で描画を止めず（背景の描画止めを外す）、
 * tab_id で使うたびに chrome-devtools-mcp の子プロセスを 1 つ起こしうるので、無制限にはしない。
 */
export const PARADIS_AGENT_TAB_LIMIT = 50;

/**
 * 1ペインへユーザーが同時に共有しておけるページの上限（current の 1 枚を含む）。エージェントが自分で開くタブ
 * （{@link PARADIS_AGENT_TAB_LIMIT}）とは別枠。共有したページは裏にあっても描画を止めない（背景の描画止めを外す）
 * ので、その数を 1 ペインあたりで抑える。
 */
export const PARADIS_USER_SHARED_PAGE_LIMIT = 50;

/**
 * 共有したページ・許可したタブから開いたタブ（target=_blank・window.open・Ctrl/Cmd/中クリック・右クリックの
 * 「新しいタブで開く」、別ウィンドウを含む）を、1 ペインへ自動で共有しておける上限。孫（開いたタブから開いたタブ）も
 * 数える。エージェントが自分で開くタブ（{@link PARADIS_AGENT_TAB_LIMIT}）とも、ユーザーが共有するページ
 * （{@link PARADIS_USER_SHARED_PAGE_LIMIT}）とも別枠。超えたぶんは共有しない（list_browser_tabs で知らせる）。
 */
export const PARADIS_OPENED_TAB_LIMIT = 50;

/**
 * 開いたタブの自動の共有を、1 ペインあたり {@link PARADIS_OPENED_TAB_BURST_WINDOW_MS} の間に許す数。
 * window.open を繰り返すページ（広告など）が、短い間に {@link PARADIS_OPENED_TAB_LIMIT} の枠を埋めないようにする。
 * 超えたぶんは上限に達したときと同じく共有しない（list_browser_tabs で知らせる）。
 */
export const PARADIS_OPENED_TAB_BURST_LIMIT = 10;
/** {@link PARADIS_OPENED_TAB_BURST_LIMIT} を数える時間（ms）。 */
export const PARADIS_OPENED_TAB_BURST_WINDOW_MS = 10_000;
/**
 * 連続の上限で共有しなかったタブを、{@link PARADIS_OPENED_TAB_BURST_WINDOW_MS} ごとに頼み直す回数。window.open を
 * 繰り返すページが開き続けても、頼み直しが続かないように回数を決めておく。
 */
export const PARADIS_OPENED_TAB_BURST_RETRIES = 3;

/**
 * 開いたタブの自動の共有の、短い間の連続を数える（純粋なデータ構造。shared process の ParadisAgentBrowserService が持つ）。
 * 共有した時刻だけを覚え、{@link PARADIS_OPENED_TAB_BURST_WINDOW_MS} より古いものは捨てる。
 */
export class ParadisOpenedTabBurstGuard {

	/** token → 共有した時刻（古い順）。 */
	private readonly _grantedAt = new Map<string, number[]>();

	constructor(
		private readonly _now: () => number = Date.now,
		private readonly _limit: number = PARADIS_OPENED_TAB_BURST_LIMIT,
		private readonly _windowMs: number = PARADIS_OPENED_TAB_BURST_WINDOW_MS,
	) { }

	/** そのペインが今、短い間に共有しすぎているか。 */
	isBursting(token: string): boolean {
		return this._recent(token).length >= this._limit;
	}

	/** そのペインへ開いたタブを 1 つ共有した。 */
	record(token: string): void {
		const recent = this._recent(token);
		recent.push(this._now());
		this._grantedAt.set(token, recent);
	}

	/** ペインが片付いた。 */
	forget(token: string): void {
		this._grantedAt.delete(token);
	}

	private _recent(token: string): number[] {
		const since = this._now() - this._windowMs;
		const recent = (this._grantedAt.get(token) ?? []).filter(at => at > since);
		if (recent.length === 0) {
			this._grantedAt.delete(token);
		} else {
			this._grantedAt.set(token, recent);
		}
		return recent;
	}
}

/** 開いたタブの自動の共有（grantOpenedTab）の結果。 */
export type ParadisOpenedTabGrantResult =
	| 'granted'
	/** そのペインの {@link PARADIS_OPENED_TAB_LIMIT} に達していた。 */
	| 'limitReached'
	/** 短い間に共有しすぎた（{@link PARADIS_OPENED_TAB_BURST_LIMIT}）。窓が空いたら renderer が頼み直す（{@link PARADIS_OPENED_TAB_BURST_RETRIES}）。 */
	| 'burstLimited'
	/** 開いた元のタブがそのペインで使えない、スペースが違う、ペインやタブが確かめられないなど。 */
	| 'notEligible';

/** 共有が {@link PARADIS_USER_SHARED_PAGE_LIMIT} に達して断られたときのエラーの先頭の印（shared process → renderer）。 */
export const PARADIS_USER_SHARED_PAGE_LIMIT_ERROR_MARK = 'PARA_BROWSER_SHARED_PAGE_LIMIT';

/** 共有の上限で断られたエラーか（IPC を越えるとエラーの型は失われるので、文の印で見分ける）。 */
export function paradisIsSharedPageLimitError(error: unknown): boolean {
	return error instanceof Error && error.message.includes(PARADIS_USER_SHARED_PAGE_LIMIT_ERROR_MARK);
}

/** 要求の理由（エージェントが書く文）を承認ダイアログへ出すときの最大文字数。 */
export const PARADIS_AGENT_PAGE_REQUEST_REASON_MAX_LENGTH = 300;

/**
 * 承認を待つ上限（renderer 側）。ダイアログの表示から共有の完了までを、この1本の締め切りで打ち切る。
 * 時間切れになったらダイアログを閉じ、その後に共有が成立しても外す。Codex の MCP ツールの既定の
 * 時間切れ（60 秒）より短くしてある。
 */
export const PARADIS_AGENT_APPROVAL_DEADLINE_MS = 50_000;

/** shared process 側で承認付きの呼び出しを待つ上限。renderer の締め切りより少し長い。 */
export const PARADIS_AGENT_PAGE_REQUEST_TIMEOUT_MS = 55_000;

/** 画面に出ていないスペースで待っているタブ 1 つ（とその子孫）が開いた子ページを待たせる上限。超えた子はすぐ閉じる。 */
export const PARADIS_MAX_WAITING_CHILDREN_PER_TAB = 5;
/** 画面に出ていないスペースで待たせる子ページの、ウィンドウ全体の上限。 */
export const PARADIS_MAX_WAITING_CHILDREN = 20;

/** 承認ダイアログが出てからこの時間内の「承認」は、打ちかけの Enter とみなして聞き直す。 */
export const PARADIS_AGENT_APPROVAL_GUARD_MS = 1_000;

/** どのタブ操作でも起こりうる、ペインとスペースの解決に関わる失敗。 */
export type ParadisAgentTabTargetFailure =
	/** スペース切り替えの最中。 */
	| 'switching'
	/** 呼び出し元ペインがまだ台帳に無い（ターミナル復元中など）。 */
	| 'paneUnresolved'
	/** ペインが属するスペースが今画面に出ていない。 */
	| 'spaceNotVisible'
	/** ペインが属するスペースへ二度と到達できない。 */
	| 'unreachableSpace';

export type ParadisAgentTabFailure =
	| ParadisAgentTabTargetFailure
	/** このペインが開いたタブが上限に達している。 */
	| 'limitReached'
	/** http / https / about:blank 以外の URL。 */
	| 'invalidUrl'
	/** タブを開けなかった。 */
	| 'openFailed'
	/** その ID のタブが無い、またはこのペインが使ってよいタブではない。 */
	| 'unknownTab'
	/** このペインのエージェントが開いたタブだが、ユーザーがこのペインとの共有を解いた（使うにはユーザーの共有が要る）。 */
	| 'revokedByUser'
	/** そのタブのスペースが今画面に出ていない（退避中のタブは閉じない）。 */
	| 'tabNotVisible'
	/** このペインのエージェントが開いたタブではない（ユーザーのタブは閉じない）。 */
	| 'notOwned';

/** エージェントへ見せるタブ1枚分。 */
export interface IParadisAgentTabInfo {
	/** ページID（ブラウザビューのID）。get_shared_page の pageId と同じもの。 */
	readonly tabId: string;
	readonly url: string;
	readonly title: string;
	/** このペインのエージェントが開いたタブか（閉じられるのはこれだけ）。 */
	readonly openedByAgent: boolean;
	/** 今このペインに共有されているタブか（chrome-devtools 系ツールが操作するのはこれ）。 */
	readonly active: boolean;
}

export type IParadisAgentTabResult<T> =
	| ({ readonly ok: true } & T)
	| { readonly ok: false; readonly reason: ParadisAgentTabFailure };

export type IParadisOpenAgentTabResult = IParadisAgentTabResult<{
	readonly tab: IParadisAgentTabInfo;
	/** 開いたタブをこのペインへ共有できたか。 */
	readonly bound: boolean;
	/** このペインが開いているタブの数（上限と一緒に知らせる）。 */
	readonly openedCount: number;
	/** ペインのスペースが画面に出ていないので、タブはそのスペースに戻ったときに表示される。 */
	readonly spaceNotVisible?: boolean;
}>;

export type IParadisListAgentTabsResult = IParadisAgentTabResult<{
	readonly tabs: readonly IParadisAgentTabInfo[];
	readonly openedCount: number;
	/**
	 * 前回の一覧の後に、画面に出ていないスペースで待っているこのペインのタブが開いた子ページのうち、
	 * 待たせる数の上限を超えたので閉じた数（0 なら省く）。
	 */
	readonly closedWaitingPages?: number;
}>;

/**
 * 再起動の前にそのペインが開いていたタブを付け直す（`reattach_browser_tab`）。shared process → renderer の
 * チャネル。控えと付け直しは electron-browser/paradisAgentTabRestore.contribution.ts。
 */
export const PARADIS_AGENT_TAB_RESTORE_CHANNEL = 'paradisAgentTabRestore';

export const ParadisAgentTabRestoreMethod = {
	/** args: [token, tabId | null, url | null, label | null] */
	Reattach: 'reattach',
} as const;

/** `reattach_browser_tab` の結果。 */
export type IParadisReattachAgentTabResult =
	| {
		readonly ok: true;
		readonly tab: { readonly tabId: string; readonly url: string; readonly title: string; readonly label?: string };
		/** そのペインから使えるようにできたか（できなければ select_browser_tab で張り直せる）。 */
		readonly bound: boolean;
		/** もうそのペインのタブだった（自動で付け直されていた）。 */
		readonly alreadyOwned: boolean;
		/** 条件に合った控えの数（2 以上なら、最後に使ったものを選んだ）。 */
		readonly matches: number;
	}
	| {
		readonly ok: false;
		/**
		 * paneUnresolved: ペインが分からない。nothingToReattach: そのペインの控えにあるタブが今ウィンドウに無い。
		 * noMatch: 条件に合う控えが無い。taken: ほかのペインか利用者が使っている。missing: タブがもう無い。
		 * moved: 別のサイトへ移っていた。revoked: 利用者が共有を解いた。limit: そのペインのタブの上限に達している。
		 */
		readonly reason: 'paneUnresolved' | 'nothingToReattach' | 'noMatch' | 'taken' | 'missing' | 'moved' | 'revoked' | 'limit';
		readonly remembered?: number;
	};

export type IParadisSelectAgentTabResult = IParadisAgentTabResult<{
	readonly tab: IParadisAgentTabInfo;
	readonly bound: boolean;
}>;

export type IParadisCloseAgentTabResult = IParadisAgentTabResult<{
	readonly openedCount: number;
}>;

/** 共有の要求が失敗した理由。 */
export type ParadisAgentPageRequestFailure =
	| ParadisAgentTabTargetFailure
	/** そのスペースに開いているブラウザのタブが無い（エージェントは open_browser_tab で開ける）。 */
	| 'noPages'
	/** このペインからの要求がまだ画面に出ている。 */
	| 'alreadyPending'
	/** 少し前にユーザーがこのペインの求めを断った（しばらくは自動で断る）。 */
	| 'recentlyDenied'
	/** ユーザーは承認したが、共有そのものに失敗した（upstream の共有確認で断られた場合を含む）。 */
	| 'shareFailed';

export type IParadisAgentPageRequestResult =
	| { readonly ok: true; readonly approved: true; readonly tab: IParadisAgentTabInfo }
	/** timedOut: 締め切りまでに確かな答えが得られなかった（断られたのとは区別する）。 */
	| { readonly ok: true; readonly approved: false; readonly timedOut: boolean }
	| { readonly ok: false; readonly reason: ParadisAgentPageRequestFailure };

/**
 * エージェントが開いてよい URL か。http / https と about:blank だけを通す。
 * javascript: / file: / data: / 内部スキームは、エージェントに任せる理由が無く危ないので断る。
 */
export function paradisIsAllowedAgentTabUrl(url: string): boolean {
	if (url === 'about:blank') {
		return true;
	}
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:';
	} catch {
		return false;
	}
}

/** URL の origin だけ（共有していないタブの URL をエージェントへ見せるとき）。読めなければ空文字。 */
export function paradisUrlOrigin(url: string | undefined): string {
	if (!url) {
		return '';
	}
	try {
		const origin = new URL(url).origin;
		return origin === 'null' ? '' : origin;
	} catch {
		return '';
	}
}

/**
 * 画面に出す文字列から、制御文字と見た目を偽れる不可視文字を取り除く。
 * C0 / C1 制御文字、ゼロ幅文字と LRM / RLM（U+200B〜U+200F）、埋め込みと上書きの双方向制御
 * （U+202A〜U+202E）、分離の双方向制御（U+2066〜U+2069）、BOM（U+FEFF）を空白へ寄せる。
 */
const PARADIS_UNSAFE_DISPLAY_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * エージェントやページ由来の文字列を1行の表示用にする。危ない文字を空白へ寄せ、連続空白を畳み、
 * 長すぎるものは文字単位で切る（サロゲートペアの途中で割らない）。空になれば undefined。
 */
export function paradisSanitizeDisplayText(text: string | undefined, maxLength: number): string | undefined {
	if (typeof text !== 'string') {
		return undefined;
	}
	const flattened = text.replace(PARADIS_UNSAFE_DISPLAY_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
	if (!flattened) {
		return undefined;
	}
	const characters = Array.from(flattened);
	return characters.length > maxLength
		? `${characters.slice(0, maxLength).join('')}\u2026`
		: flattened;
}

/** エージェントが書いた要求の理由をダイアログへ出せる形にする。 */
export function paradisSanitizeAgentPageRequestReason(reason: string | undefined): string | undefined {
	return paradisSanitizeDisplayText(reason, PARADIS_AGENT_PAGE_REQUEST_REASON_MAX_LENGTH);
}

/**
 * エージェントが開いたタブの台帳（純粋なデータ構造）。renderer の ParadisAgentBrowserTabsService が持ち、
 * ブラウザやエディタには触らない。ユーザーのタブの承認はここに持たない: ユーザーのタブを使えるのは
 * 共有されている間だけで、共有の状態そのものはバインドの台帳が持っている。
 */
export class ParadisAgentTabLedger {

	/** viewId → そのタブを開いたペインのトークン。 */
	private readonly _agentTabs = new Map<string, string>();
	/** token → 開いている途中のタブの数。 */
	private readonly _reserved = new Map<string, number>();
	/**
	 * viewId → 承認を得て開いたユーザーのプロファイルのタブが、前に見たとき持ち主のペインへ共有されていたか。
	 * このタブを使えるのは、ユーザーが共有を止めるまで（{@link reconcileApprovedProfileTabs}）。
	 */
	private readonly _approvedProfileTabs = new Map<string, boolean>();

	constructor(private readonly _limit: number = PARADIS_AGENT_TAB_LIMIT) { }

	openedCount(token: string): number {
		let count = 0;
		for (const owner of this._agentTabs.values()) {
			if (owner === token) {
				count++;
			}
		}
		return count;
	}

	/** そのペインのタブを新しく開く枠を取る。上限なら false。取ったら必ず {@link releaseSlot} する。 */
	tryReserveSlot(token: string): boolean {
		const reserved = this._reserved.get(token) ?? 0;
		if (this.openedCount(token) + reserved >= this._limit) {
			return false;
		}
		this._reserved.set(token, reserved + 1);
		return true;
	}

	releaseSlot(token: string): void {
		const remaining = (this._reserved.get(token) ?? 1) - 1;
		if (remaining > 0) {
			this._reserved.set(token, remaining);
		} else {
			this._reserved.delete(token);
		}
	}

	/**
	 * `approvedProfile` は、ユーザーの承認を得て開いたユーザーのプロファイル（ログイン状態を持つ）のタブ。
	 * エージェントが自分で作ったプロファイルのタブは付けない（エージェント自身のタブと同じ扱い）。
	 */
	registerAgentTab(token: string, viewId: string, options?: { readonly approvedProfile?: boolean }): boolean {
		if (this._agentTabs.has(viewId)) {
			return false;
		}
		this._agentTabs.set(viewId, token);
		if (options?.approvedProfile) {
			this._approvedProfileTabs.set(viewId, false);
		}
		return true;
	}

	isApprovedProfileTab(viewId: string): boolean {
		return this._approvedProfileTabs.has(viewId);
	}

	/** そのタブを開いたペインのトークン。 */
	ownerOf(viewId: string): string | undefined {
		return this._agentTabs.get(viewId);
	}

	/**
	 * ユーザーが共有を止めた（共有ボタン・「ブラウザページの共有を解除」・共有ダイアログのスイッチ）。承認済み
	 * プロファイルのタブなら台帳から外して true を返す。エージェントがすでに別のタブへ移っていて、このタブの
	 * 共有先の変化が起きない場合もここで外れる。エージェント自身のタブは何もしない。
	 */
	revokeApprovedProfileTab(viewId: string): boolean {
		if (!this._approvedProfileTabs.has(viewId)) {
			return false;
		}
		this.forget(viewId);
		return true;
	}

	/**
	 * 承認済みプロファイルのタブを今の共有先と突き合わせる。持ち主のペインへ共有されていたのに外れたタブは、
	 * ユーザーが共有を止めたものとして台帳から外し、その viewId を返す（次に使うときは承認し直しになる。
	 * 承認ダイアログの「閉じれば使えなくなります」と同じく、止めたら本当に止まるように）。
	 * エージェント自身が共有先を動かしている最中（`isAgentMoving`: 別のタブを開いた・選んだ）に外れたぶんは
	 * 外さない。
	 */
	reconcileApprovedProfileTabs(isSharedWith: (token: string, viewId: string) => boolean, isAgentMoving: (token: string) => boolean): string[] {
		const dropped: string[] = [];
		for (const [viewId, wasShared] of this._approvedProfileTabs) {
			const token = this._agentTabs.get(viewId);
			if (token === undefined) {
				continue;
			}
			const shared = isSharedWith(token, viewId);
			if (shared || !wasShared || isAgentMoving(token)) {
				this._approvedProfileTabs.set(viewId, shared);
			} else {
				dropped.push(viewId);
			}
		}
		for (const viewId of dropped) {
			this.forget(viewId);
		}
		return dropped;
	}

	isOpenedBy(token: string, viewId: string): boolean {
		return this._agentTabs.get(viewId) === token;
	}

	isAgentTab(viewId: string): boolean {
		return this._agentTabs.has(viewId);
	}

	agentTabsOf(token: string): string[] {
		return [...this._agentTabs].filter(([, owner]) => owner === token).map(([viewId]) => viewId);
	}

	/** タブが閉じられた。 */
	forget(viewId: string): void {
		this._agentTabs.delete(viewId);
		this._approvedProfileTabs.delete(viewId);
	}
}
