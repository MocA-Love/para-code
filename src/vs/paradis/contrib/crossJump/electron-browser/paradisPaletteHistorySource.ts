/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 中央のパレットの「履歴」の中身を取ってくる。会話の一覧はセッション履歴の画面と同じ（shared process・SSH 先の
// paradisSessionResume チャネルの list）。パレットの入力を重くしないよう、
//  - 一覧はパレットを開いた後に裏で取り、届いたら行を足す（届くまでは履歴の行が無いだけ）
//  - 取った一覧は窓の中で使い回し、古くなったら（FRESH_MS）次に開いたときに裏で取り直す（取り直す間は古いものを出す）
//  - 本文の一致は全文索引（ParadisSessionIndexController、既定でオン）だけで探し、打ち終わってから（BODY_SEARCH_DELAY_MS）
//    非同期で足す。索引に入っていない会話（保存日数より古いもの・SSH 先のもの）の本文は探さない（履歴の画面の従来の
//    検索は会話ログを読みにいくので重い）。索引の更新もしない（履歴の画面を開いたときに合わせる）

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ParadisSessionIndexController } from '../../agentActivity/electron-browser/paradisSessionIndexController.js';
import { IParadisResumeSession } from '../../sessionResume/common/paradisSessionResume.js';
import { IParadisResumeSpaceWithUri, ParadisSessionResumeClient } from '../../sessionResume/electron-browser/paradisSessionResumeClient.js';
import { paradisRememberResumeList } from '../../sessionResume/electron-browser/paradisSessionResumeLastList.js';
import { paradisCollectResumeSpaces } from '../../sessionResume/electron-browser/paradisSessionResumeLaunch.js';
import { paradisSearchResumeSessions } from '../../sessionResume/electron-browser/paradisSessionResumeSearch.js';
import { IParadisWorkspaceSwitchService, IParadisWorktreeService } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';

/** 取った一覧を、取り直さずに使う時間。 */
const FRESH_MS = 30_000;
/** 本文を探し始めるまでの待ち（打っている間は探さない）。 */
const BODY_SEARCH_DELAY_MS = 250;
/**
 * 一覧が届くのを待つ上限。これを過ぎたら（SSH 先が答えないなど）「読み込み中」をやめ、一致が無いときの逃げ道の行を出す
 * （届いたら行を足す）。
 */
const PENDING_LIMIT_MS = 1500;

/** 取った一覧。`client` は会話を出したマシンを覚えている（Codex の会話のリンクに使う）。 */
export interface IParadisPaletteHistorySnapshot {
	readonly client: ParadisSessionResumeClient;
	readonly spaces: readonly IParadisResumeSpaceWithUri[];
	readonly sessions: readonly IParadisResumeSession[];
	readonly at: number;
}

/** 窓の中で使い回す一覧と、取っている最中の問い合わせ。 */
let cached: IParadisPaletteHistorySnapshot | undefined;
let loading: Promise<IParadisPaletteHistorySnapshot | undefined> | undefined;

/** 使い回している一覧を捨てる（次に開いたときに取り直す）。 */
export function paradisForgetPaletteHistory(): void {
	cached = undefined;
}

/** 本文の一致が無いとき（同じ値を返し、呼ぶ側が入力ごとの結果を使い回せるようにする）。 */
const NO_BODY_MATCHES: ReadonlyMap<string, IParadisPaletteHistoryBodyMatch> = new Map();

/**
 * 一覧の状態。`loading` は届くのを待っている（{@link PENDING_LIMIT_MS} まで）、`slow` は待つのをやめた（届いたら足す）、
 * `ready` は届いた、`failed` は取れなかった。
 */
export type ParadisPaletteHistoryState = 'loading' | 'slow' | 'ready' | 'failed';

/** 本文だけで一致した会話。 */
export interface IParadisPaletteHistoryBodyMatch {
	readonly snippet: string;
}

export class ParadisPaletteHistorySource extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** 一覧が届いた・本文の一致が届いた。 */
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private snapshot: IParadisPaletteHistorySnapshot | undefined = cached;
	private failed = false;
	private slow = false;
	private readonly slowTimer = this._register(new RunOnceScheduler(() => {
		this.slow = true;
		this._onDidChange.fire();
	}, PENDING_LIMIT_MS));
	private readonly indexController: ParadisSessionIndexController;
	private readonly bodyScheduler = this._register(new RunOnceScheduler(() => void this.searchBody(), BODY_SEARCH_DELAY_MS));
	private bodyQuery = '';
	private bodySequence = 0;
	private body: { readonly query: string; readonly matches: ReadonlyMap<string, IParadisPaletteHistoryBodyMatch> } | undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.indexController = this._register(instantiationService.createInstance(ParadisSessionIndexController));
		// スペースの登録・ワークツリーが変わったら、使い回している一覧を捨てる（次に開いたときに取り直す）
		this._register(workspaceSwitchService.onDidChangeRepositories(paradisForgetPaletteHistory));
		this._register(worktreeService.onDidChangeWorktrees(paradisForgetPaletteHistory));
	}

	get state(): ParadisPaletteHistoryState {
		return this.snapshot ? 'ready' : this.failed ? 'failed' : this.slow ? 'slow' : 'loading';
	}

	/** 一覧が一度でも届いたか（届くまでは「履歴」の件数を出さない）。 */
	get loaded(): boolean {
		return this.snapshot !== undefined;
	}

	get current(): IParadisPaletteHistorySnapshot | undefined {
		return this.snapshot;
	}

	/** 今の入力に対する本文の一致（入力が替わって探し直している間は空）。 */
	bodyMatches(query: string): ReadonlyMap<string, IParadisPaletteHistoryBodyMatch> {
		return this.body && this.body.query === query.trim() ? this.body.matches : NO_BODY_MATCHES;
	}

	/** 古ければ裏で取り直す。届いたら {@link onDidChange}。 */
	load(): void {
		if (this.snapshot && Date.now() - this.snapshot.at < FRESH_MS) {
			return;
		}
		if (!this.snapshot) {
			this.slowTimer.schedule();
		}
		void this.fetchShared().then(snapshot => {
			if (this._store.isDisposed) {
				return;
			}
			this.slowTimer.cancel();
			if (snapshot) {
				this.snapshot = snapshot;
				this.failed = false;
			} else if (!this.snapshot) {
				this.failed = true;
			}
			this._onDidChange.fire();
			if (snapshot && this.bodyQuery) {
				this.bodyScheduler.schedule();
			}
		});
	}

	/**
	 * 再開の直前に使う一覧。{@link FRESH_MS} より古ければ取り直して待つ（消えた会話・替えた Codex のアカウントを
	 * 古いまま使わない）。取れなければ undefined。パレットを閉じた後（dispose 後）でも呼べる。
	 */
	private async freshSnapshot(): Promise<IParadisPaletteHistorySnapshot | undefined> {
		if (cached && Date.now() - cached.at < FRESH_MS) {
			return cached;
		}
		return this.fetchShared();
	}

	/**
	 * 再開の直前に、選んだ会話が今もあるかを確かめる。もう無い・一覧を取れないなら undefined。答えなかったマシンの会話と、
	 * 上限の件数から押し出された会話は、消えたと決めつけずに選んだときのまま返す。
	 */
	async confirm(picked: IParadisResumeSession): Promise<{ readonly client: ParadisSessionResumeClient; readonly session: IParadisResumeSession } | undefined> {
		const snapshot = await this.freshSnapshot();
		const session = snapshot?.sessions.find(candidate => candidate.catalogId === picked.catalogId) ?? (snapshot?.client.mayStillExist(picked.catalogId) ? picked : undefined);
		return snapshot && session ? { client: snapshot.client, session } : undefined;
	}

	private fetchShared(): Promise<IParadisPaletteHistorySnapshot | undefined> {
		if (!loading) {
			loading = this.fetch().finally(() => loading = undefined);
		}
		return loading;
	}

	/** 入力が替わった。本文の一致を探し直す（全文索引が使えるときだけ）。 */
	setQuery(query: string): void {
		const trimmed = query.trim();
		if (trimmed === this.bodyQuery) {
			return;
		}
		this.bodyQuery = trimmed;
		this.bodySequence++;
		this.bodyScheduler.cancel();
		if (trimmed) {
			this.bodyScheduler.schedule();
		}
	}

	private async fetch(): Promise<IParadisPaletteHistorySnapshot | undefined> {
		try {
			await this.worktreeService.initializationBarrier;
			const spaces = paradisCollectResumeSpaces(this.workspaceSwitchService, this.worktreeService);
			const client = this.instantiationService.createInstance(ParadisSessionResumeClient);
			// 前の一覧の会話がどのマシンのものかを引き継ぐ（新しい一覧に無くても、消えたと言い切れないときに使う）
			const previous = this.snapshot ?? cached;
			if (previous) {
				client.adoptHosts(previous.client, previous.sessions);
			}
			const sessions = await client.list({ spaces });
			cached = { client, spaces, sessions, at: Date.now() };
			// 続けて履歴の画面を開いたときに、この一覧をすぐ出せるようにする
			paradisRememberResumeList(client, sessions);
			return cached;
		} catch (error) {
			// 取れなくてもパレットはほかの種類で使える。履歴の行が出ないだけにする
			this.logService.warn('[ParadisPalette] unable to list the agent session history', error);
			return undefined;
		}
	}

	private async searchBody(): Promise<void> {
		const query = this.bodyQuery;
		const sequence = this.bodySequence;
		const snapshot = this.snapshot;
		if (!query || !snapshot) {
			return;
		}
		// 索引がオンのときだけ探す（打つたびに全部の会話を読まない）。索引に入っていない会話（OpenCode・Antigravity CLI の会話、
		// 保存日数より古いものなど）は、セッション履歴の画面と同じく従来の方法で探す
		const result = await paradisSearchResumeSessions(this.indexController, snapshot.client, snapshot.sessions, query, {
			indexOnly: true,
			// 索引が扱わない種類の会話だけを読む（保存日数より古い Claude Code・Codex の会話まで打つたびに読まない）
			legacyFilter: session => session.agent === 'opencode' || session.agent === 'antigravity',
			caller: 'palette',
			onLegacyError: error => this.logService.warn('[ParadisPalette] unable to search the bodies outside the index', error),
		}).catch(error => {
			this.logService.warn('[ParadisPalette] unable to search the session bodies', error);
			return undefined;
		});
		if (this._store.isDisposed || sequence !== this.bodySequence || !result) {
			return;
		}
		const matches = new Map<string, IParadisPaletteHistoryBodyMatch>();
		for (const match of result) {
			if (match.source === 'conversation') {
				matches.set(match.catalogId, { snippet: match.snippet });
			}
		}
		this.body = { query, matches };
		this._onDidChange.fire();
	}
}
