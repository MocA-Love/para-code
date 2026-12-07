/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントが自分で開いたタブを、Para Code の再起動の後に同じペイン（同じトークン）へ付け直す。
//
// - 控える: エージェントのタブの台帳が変わるたびに、ペインのトークンのハッシュ → タブの ID・オリジン・名札を
//   WORKSPACE の storage へ書く（台帳の形は common/paradisAgentTabRestoreLedger.ts）。
// - 自動で戻す: 起動の後、ペインが戻り（トークンが知られ）、タブがエディタの復元で戻ったら、同じ組を
//   そのペインのタブとして付け直す。tab_id は前と同じ。オリジンが変わっていたタブ・ほかのペインや利用者が使い始めた
//   タブは戻さない。
// - 頼まれて戻す: shared process の `reattach_browser_tab` が {@link PARADIS_AGENT_TAB_RESTORE_CHANNEL} で呼ぶ。
//   tab_id・URL・名札で控えから選ぶ（何も無ければ、最後に使ったタブ）。
//
// 控えを捨てるのは、タブを閉じた・もう無いと分かったとき（復元を待つ間を過ぎてもウィンドウに無い）、ペインの端末が
// 終わったとき、利用者がそのタブの共有を解いたとき。終了の途中はタブとペインが順に片付くので、終了が決まりかけた
// 時点の状態を 1 回書いてから、以後は書かない（取り消されたら再開する）。

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { ParadisChannelArgs } from '../../../common/paradisChannelArgs.js';
import { IParadisPaneTokenService } from '../browser/paradisPaneTokenService.js';
import { IParadisReattachAgentTabResult, PARADIS_AGENT_TAB_RESTORE_CHANNEL, ParadisAgentTabRestoreMethod } from '../common/paradisAgentBrowserTabs.js';
import {
	IParadisAgentTabRestoreCandidate,
	ParadisAgentTabRestoreLedger,
	paradisAgentTabRestoreKey,
	paradisAgentTabRestoreOrigin,
	paradisParseAgentTabRestoreLedger,
	paradisPickAgentTabToReattach,
	paradisRecordAgentTabs,
	paradisSerializeAgentTabRestoreLedger,
} from '../common/paradisAgentTabRestoreLedger.js';
import { IParadisAgentBrowserTabsService } from './paradisAgentBrowserTabsService.js';

const LEDGER_STORAGE_KEY = 'paradis.agentBrowser.restoreAgentTabs';

/**
 * 起動の後、まだウィンドウに戻っていないタブの控えを残しておく時間。エディタの復元と、画面に出ていないスペースの
 * タブが戻るのを待つ。過ぎたら、ウィンドウに無いタブの控えは捨てる。
 */
const RESTORE_WINDOW_MS = 2 * 60_000;

/** 1 枚のタブを自動で付け直そうとする回数の上限（許可を張れないタブで回り続けないように）。 */
const MAX_AUTO_ATTEMPTS = 3;

export class ParadisAgentTabRestoreContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.paradisAgentTabRestore';

	private readonly _startedAt = Date.now();
	private _ledger: ParadisAgentTabRestoreLedger;
	private _shuttingDown = false;
	/** 最後に storage へ書いた（読んだ）値。 */
	private _written: string | undefined;
	/** 自動で付け直そうとした回数（キーは「台帳のキー + タブの ID」）。 */
	private readonly _attempts = new Map<string, number>();
	private readonly _inFlight = new Set<string>();
	private readonly _recordScheduler = this._register(new RunOnceScheduler(() => this._record(), 300));
	private readonly _restoreScheduler = this._register(new RunOnceScheduler(() => void this._restoreAll(), 500));

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IParadisAgentBrowserTabsService private readonly tabsService: IParadisAgentBrowserTabsService,
		@IParadisPaneTokenService private readonly paneTokenService: IParadisPaneTokenService,
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._written = this.storageService.get(LEDGER_STORAGE_KEY, StorageScope.WORKSPACE);
		this._ledger = paradisParseAgentTabRestoreLedger(this._written, Date.now());
		sharedProcessService.registerChannel(PARADIS_AGENT_TAB_RESTORE_CHANNEL, new ParadisAgentTabRestoreChannel(this));

		const changed = () => {
			this._recordScheduler.schedule();
			this._restoreScheduler.schedule();
		};
		this._register(this.tabsService.onDidChangeAgentTabs(() => this._recordScheduler.schedule()));
		this._register(this.paneTokenService.onDidChange(changed));
		this._register(this.browserViewWorkbenchService.onDidChangeBrowserViews(changed));
		this._register(this.paneTokenService.onDidEndPane(token => this._paneEnded(token)));
		this._register(lifecycleService.onBeforeShutdown(() => {
			this._record();
			this._shuttingDown = true;
		}));
		this._register(lifecycleService.onShutdownVeto(() => {
			this._shuttingDown = false;
		}));
		// 復元を待つ間が過ぎたら、もう一度書く（戻らなかったタブの控えを捨てる）
		const prune = this._register(new RunOnceScheduler(() => this._record(), RESTORE_WINDOW_MS + 1_000));
		prune.schedule();
		changed();
	}

	private _restoring(): boolean {
		return Date.now() - this._startedAt < RESTORE_WINDOW_MS;
	}

	private _record(): void {
		if (this._shuttingDown) {
			return;
		}
		const next = paradisRecordAgentTabs(this._ledger, {
			live: this.tabsService.agentTabsForRestore(),
			knownTabIds: new Set(this.browserViewWorkbenchService.getKnownBrowserViews().keys()),
			restoring: this._restoring(),
			droppedTabIds: this.tabsService.agentTabsDroppedFromRestore(),
			now: Date.now(),
		});
		this._ledger = next;
		this._write();
	}

	private _write(): void {
		const value = paradisSerializeAgentTabRestoreLedger(this._ledger);
		// 変わっていなければ書かない（タブの一覧が変わるたびに呼ばれる）
		if (value === this._written) {
			return;
		}
		this._written = value;
		if (value === undefined) {
			this.storageService.remove(LEDGER_STORAGE_KEY, StorageScope.WORKSPACE);
		} else {
			this.storageService.store(LEDGER_STORAGE_KEY, value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	private _paneEnded(token: string): void {
		if (this._shuttingDown) {
			return;
		}
		// 端末が終わったペインのタブは、もう付け直す相手が居ない
		if (this._ledger.delete(paradisAgentTabRestoreKey(token))) {
			this._write();
		}
	}

	/** 控えにあって、今ウィンドウにあるタブ（付け直しの候補）。 */
	private _candidates(token: string): IParadisAgentTabRestoreCandidate[] {
		const views = this.browserViewWorkbenchService.getKnownBrowserViews();
		const candidates: IParadisAgentTabRestoreCandidate[] = [];
		for (const entry of this._ledger.get(paradisAgentTabRestoreKey(token)) ?? []) {
			const input = views.get(entry.tabId);
			if (input !== undefined) {
				candidates.push({ entry, url: input.url });
			}
		}
		return candidates;
	}

	/** 自動で戻す。生きているペインごとに、控えにあって持ち主の居ないタブを付け直す。 */
	private async _restoreAll(): Promise<void> {
		if (this._shuttingDown || this._ledger.size === 0) {
			return;
		}
		const owned = new Set(this.tabsService.agentTabsForRestore().map(tab => tab.tabId));
		for (const { token } of this.paneTokenService.listPaneTokens()) {
			const key = paradisAgentTabRestoreKey(token);
			for (const { entry, url } of this._candidates(token)) {
				const attemptKey = `${key}:${entry.tabId}`;
				if (owned.has(entry.tabId) || this._inFlight.has(attemptKey) || (this._attempts.get(attemptKey) ?? 0) >= MAX_AUTO_ATTEMPTS) {
					continue;
				}
				// 別のサイトへ移っていたタブは戻さない（利用者が使い始めたかもしれない）。読めない URL の控えも戻さない
				if (entry.origin === undefined || paradisAgentTabRestoreOrigin(url) !== entry.origin) {
					this._attempts.set(attemptKey, MAX_AUTO_ATTEMPTS);
					continue;
				}
				this._attempts.set(attemptKey, (this._attempts.get(attemptKey) ?? 0) + 1);
				this._inFlight.add(attemptKey);
				try {
					const result = await this.tabsService.restoreAgentTab(token, entry.tabId);
					this.logService.info(`[ParadisAgentTabRestore] restoring an agent tab after a restart: ${result}`);
					if (result === 'taken' || result === 'missing' || result === 'revoked' || result === 'limit') {
						this._attempts.set(attemptKey, MAX_AUTO_ATTEMPTS);
					}
				} catch (error) {
					this.logService.warn('[ParadisAgentTabRestore] could not restore an agent tab', error);
				} finally {
					this._inFlight.delete(attemptKey);
				}
			}
		}
	}

	/** `reattach_browser_tab`。そのペインの控えから 1 枚を選んで付け直す。 */
	async reattach(token: string | undefined, query: { readonly tabId?: string; readonly url?: string; readonly label?: string }): Promise<IParadisReattachAgentTabResult> {
		if (token === undefined || this.paneTokenService.getInstanceForToken(token) === undefined) {
			return { ok: false, reason: 'paneUnresolved' };
		}
		const candidates = this._candidates(token);
		if (candidates.length === 0) {
			return { ok: false, reason: 'nothingToReattach' };
		}
		const { picked, matches } = paradisPickAgentTabToReattach(candidates, query);
		if (picked === undefined) {
			return { ok: false, reason: 'noMatch', remembered: candidates.length };
		}
		// 別のサイトへ移っていたタブは付け直さない（再起動の後に利用者が使い始めたかもしれない）
		if (picked.entry.origin === undefined || paradisAgentTabRestoreOrigin(picked.url) !== picked.entry.origin) {
			return { ok: false, reason: 'moved' };
		}
		const result = await this.tabsService.restoreAgentTab(token, picked.entry.tabId);
		if (result === 'taken' || result === 'missing' || result === 'revoked' || result === 'limit') {
			return { ok: false, reason: result };
		}
		const input = this.browserViewWorkbenchService.getKnownBrowserViews().get(picked.entry.tabId);
		this._recordScheduler.schedule();
		return {
			ok: true,
			tab: { tabId: picked.entry.tabId, url: input?.url ?? '', title: input?.title || (input?.getName() ?? ''), ...(picked.entry.label !== undefined ? { label: picked.entry.label } : {}) },
			bound: result !== 'unbound',
			alreadyOwned: result === 'alreadyOwned',
			matches,
		};
	}
}

/** shared process から届く `reattach_browser_tab` を {@link ParadisAgentTabRestoreContribution} へ流すだけのチャネル。 */
class ParadisAgentTabRestoreChannel implements IServerChannel {

	constructor(private readonly _restore: ParadisAgentTabRestoreContribution) { }

	listen<T>(_ctx: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_ctx: unknown, command: string, arg?: unknown, _cancellationToken?: CancellationToken): Promise<T> {
		const args = ParadisChannelArgs.from(arg);
		if (command === ParadisAgentTabRestoreMethod.Reattach) {
			return this._restore.reattach(args.string(0), { tabId: args.string(1), url: args.string(2), label: args.string(3) }) as Promise<T>;
		}
		throw new Error(`Method not found: ${command}`);
	}
}

registerWorkbenchContribution2(ParadisAgentTabRestoreContribution.ID, ParadisAgentTabRestoreContribution, WorkbenchPhase.AfterRestored);
