/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントが自分で開いたタブ（open_browser_tab）を、Para Code の再起動の後に同じペインへ付け直すための台帳。
//
// 誰がどのタブを開いたかはウィンドウのメモリ（paradisAgentBrowserTabsService.ts の台帳）にしか無く、再起動で消える。
// タブはエディタの復元で同じ ID（tab_id）のまま戻り、ペインのトークン（シェルの nonce から決まる）も同じ値で戻るので、
// その組を WORKSPACE の storage（ディスク）に控え、起動後に同じペインのタブとして付け直す
// （paradisAgentTabRestore.contribution.ts）。エージェントは `reattach_browser_tab` で自分から付け直すこともできる。
//
// 付け直せるのは、そのペインが前に開いたタブだけ。トークンはそのまま書かない（MCP の Bearer にもなる）。
// ハッシュにして、生きているペインのトークンから同じハッシュを作って突き合わせる（paradisBindingRestoreLedger.ts と同じ）。
// URL は控えない（パスやクエリに個人の情報が載りうる）。控えるのはオリジン（付け直す前に、別のサイトへ移っていないかを
// 確かめる）と、開いたときに付けた名札（label。`reattach_browser_tab --label` で探す）だけ。

import { StringSHA1 } from '../../../../base/common/hash.js';
import { PARADIS_AGENT_TAB_LIMIT } from './paradisAgentBrowserTabs.js';
import { paradisBindingRestoreOrigin } from './paradisBindingRestoreLedger.js';

/** 控えた 1 枚のタブ。 */
export interface IParadisAgentTabRestoreEntry {
	/** タブ（BrowserView）の ID。tab_id と同じ。 */
	readonly tabId: string;
	/** 最後に見たときのオリジン。読めない URL では無い。 */
	readonly origin?: string;
	/** 開いたときに付けた名札（カーソルの名前）。 */
	readonly label?: string;
	/** 最後にこのペインのタブとして見た時刻。 */
	readonly at: number;
}

/** 台帳（ペインのトークンのハッシュ → そのペインが開いたタブ）。 */
export type ParadisAgentTabRestoreLedger = Map<string, readonly IParadisAgentTabRestoreEntry[]>;

/** 控えておくペインの数の上限（古いものから捨てる）。 */
export const PARADIS_AGENT_TAB_RESTORE_MAX_PANES = 64;

/** これより古い控えは捨てる（長く開いていなかったワークスペースで、急にタブが付け直されないように）。 */
export const PARADIS_AGENT_TAB_RESTORE_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

const KEY_PATTERN = /^[0-9a-f]{40}$/;
const MAX_TAB_ID_LENGTH = 512;
const MAX_ORIGIN_LENGTH = 512;
const MAX_LABEL_LENGTH = 64;

/** トークンから台帳のキーを作る（共有の台帳とは別の前置きで、同じトークンでも別の値にする）。 */
export function paradisAgentTabRestoreKey(token: string): string {
	const sha = new StringSHA1();
	sha.update(`paradis-agent-tab-restore:${token}`);
	return sha.digest();
}

/** 控えるオリジン（共有の台帳と同じ読み方）。 */
export function paradisAgentTabRestoreOrigin(url: string | undefined): string | undefined {
	return paradisBindingRestoreOrigin(url);
}

function isTabId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= MAX_TAB_ID_LENGTH;
}

function normalizeLabel(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const label = value.trim();
	return label.length > 0 && label.length <= MAX_LABEL_LENGTH ? label : undefined;
}

function makeEntry(tabId: string, at: number, origin: unknown, label: unknown): IParadisAgentTabRestoreEntry {
	const normalizedOrigin = typeof origin === 'string' && origin.length > 0 && origin.length <= MAX_ORIGIN_LENGTH ? origin : undefined;
	const normalizedLabel = normalizeLabel(label);
	return { tabId, at, ...(normalizedOrigin !== undefined ? { origin: normalizedOrigin } : {}), ...(normalizedLabel !== undefined ? { label: normalizedLabel } : {}) };
}

/** storage の文字列から台帳を読む。壊れた行・古い行は捨てる。 */
export function paradisParseAgentTabRestoreLedger(raw: string | undefined, now: number): ParadisAgentTabRestoreLedger {
	const result: ParadisAgentTabRestoreLedger = new Map();
	if (raw === undefined) {
		return result;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return result;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return result;
	}
	for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (!KEY_PATTERN.test(key) || !Array.isArray(value)) {
			continue;
		}
		const entries: IParadisAgentTabRestoreEntry[] = [];
		const seen = new Set<string>();
		for (const item of value) {
			const entry = item as { tabId?: unknown; at?: unknown; origin?: unknown; label?: unknown } | null;
			if (!entry || typeof entry !== 'object' || !isTabId(entry.tabId) || seen.has(entry.tabId)
				|| typeof entry.at !== 'number' || !Number.isFinite(entry.at) || now - entry.at > PARADIS_AGENT_TAB_RESTORE_MAX_AGE_MS) {
				continue;
			}
			seen.add(entry.tabId);
			entries.push(makeEntry(entry.tabId, entry.at, entry.origin, entry.label));
		}
		if (entries.length > 0) {
			result.set(key, entries.slice(-PARADIS_AGENT_TAB_LIMIT));
		}
	}
	return paradisTrimAgentTabRestoreLedger(result);
}

/** 新しい順に {@link PARADIS_AGENT_TAB_RESTORE_MAX_PANES} 件だけ残す。 */
export function paradisTrimAgentTabRestoreLedger(ledger: ParadisAgentTabRestoreLedger): ParadisAgentTabRestoreLedger {
	if (ledger.size <= PARADIS_AGENT_TAB_RESTORE_MAX_PANES) {
		return ledger;
	}
	const newest = (entries: readonly IParadisAgentTabRestoreEntry[]) => Math.max(...entries.map(entry => entry.at));
	return new Map([...ledger].sort((a, b) => newest(b[1]) - newest(a[1])).slice(0, PARADIS_AGENT_TAB_RESTORE_MAX_PANES));
}

export function paradisSerializeAgentTabRestoreLedger(ledger: ParadisAgentTabRestoreLedger): string | undefined {
	if (ledger.size === 0) {
		return undefined;
	}
	return JSON.stringify(Object.fromEntries(ledger));
}

/** 今のウィンドウで、エージェントが自分で開いていて付け直せるタブ。 */
export interface IParadisLiveAgentTab {
	readonly token: string;
	readonly tabId: string;
	readonly url: string | undefined;
	readonly label: string | undefined;
}

export interface IParadisAgentTabRecordInput {
	/** 今エージェントが開いていて、そのペインが使えるタブ。 */
	readonly live: readonly IParadisLiveAgentTab[];
	/** 今ウィンドウにあるタブの ID（エディタの復元で戻ったものを含む）。 */
	readonly knownTabIds: ReadonlySet<string>;
	/**
	 * 復元を待つ間か。待つ間は、まだ戻っていない（ウィンドウに無い）タブの控えも残す。過ぎたら、ウィンドウに無いタブ
	 * （閉じた・もう無い）の控えを捨てる。
	 */
	readonly restoring: boolean;
	/**
	 * 控えから消すタブ: 利用者がそのペインとの共有を解いた・共有ボタンで止めた自分のタブと、利用者がペインへ共有している
	 * タブ。再起動の後にも付け直さない。
	 */
	readonly droppedTabIds: ReadonlySet<string>;
	readonly now: number;
}

/**
 * 今の状態を台帳へ書き込んだ結果を返す（元の台帳は変えない）。
 * - 今開いているタブは、持ち主のペインの控えにする（名札は今のものが無ければ前のものを残す）
 * - 別のペインのものになったタブは、前の持ち主の控えから外す
 * - 持ち主の居ないタブの控えは、そのタブがウィンドウにある間（付け直しを待つ間）と、復元を待つ間だけ残す
 * - 利用者が共有を解いた・止めたタブと、利用者が共有しているタブ（{@link IParadisAgentTabRecordInput.droppedTabIds}）は消す
 */
export function paradisRecordAgentTabs(previous: ParadisAgentTabRestoreLedger, input: IParadisAgentTabRecordInput): ParadisAgentTabRestoreLedger {
	const ownerKeyOfTab = new Map<string, string>();
	const liveByKey = new Map<string, IParadisLiveAgentTab[]>();
	for (const tab of input.live) {
		const key = paradisAgentTabRestoreKey(tab.token);
		ownerKeyOfTab.set(tab.tabId, key);
		const list = liveByKey.get(key) ?? [];
		list.push(tab);
		liveByKey.set(key, list);
	}
	const result: ParadisAgentTabRestoreLedger = new Map();
	for (const key of new Set([...previous.keys(), ...liveByKey.keys()])) {
		const before = previous.get(key) ?? [];
		const beforeById = new Map(before.map(entry => [entry.tabId, entry]));
		const next: IParadisAgentTabRestoreEntry[] = [];
		for (const entry of before) {
			if (input.droppedTabIds.has(entry.tabId)) {
				continue;
			}
			const owner = ownerKeyOfTab.get(entry.tabId);
			if (owner !== undefined) {
				// 今も誰かが開いている（このペインなら下で書き直す。別のペインなら外す）
				continue;
			}
			if (input.knownTabIds.has(entry.tabId) || input.restoring) {
				next.push(entry);
			}
		}
		for (const tab of liveByKey.get(key) ?? []) {
			if (input.droppedTabIds.has(tab.tabId)) {
				continue;
			}
			const old = beforeById.get(tab.tabId);
			next.push(makeEntry(tab.tabId, input.now, paradisAgentTabRestoreOrigin(tab.url) ?? old?.origin, normalizeLabel(tab.label) ?? old?.label));
		}
		if (next.length > 0) {
			result.set(key, next.slice(-PARADIS_AGENT_TAB_LIMIT));
		}
	}
	return paradisTrimAgentTabRestoreLedger(result);
}

/** 付け直しの候補になるタブ（今ウィンドウにあるもの）。 */
export interface IParadisAgentTabRestoreCandidate {
	readonly entry: IParadisAgentTabRestoreEntry;
	/** 今の URL。 */
	readonly url: string | undefined;
}

export interface IParadisAgentTabReattachQuery {
	readonly tabId?: string;
	readonly url?: string;
	readonly label?: string;
}

/**
 * `reattach_browser_tab` の候補から 1 枚を選ぶ。条件を全部満たすもののうち、最後にこのペインのタブだったものを選ぶ。
 * 条件が無ければ、いちばん最近のもの（前に使ったタブ）。url は今の URL と同じか、その前方と合うもの。label は大文字と
 * 小文字を区別しない。
 */
export function paradisPickAgentTabToReattach(candidates: readonly IParadisAgentTabRestoreCandidate[], query: IParadisAgentTabReattachQuery): { readonly picked?: IParadisAgentTabRestoreCandidate; readonly matches: number } {
	const label = normalizeLabel(query.label)?.toLowerCase();
	const url = query.url?.trim();
	const matches = candidates.filter(candidate =>
		(query.tabId === undefined || candidate.entry.tabId === query.tabId)
		&& (label === undefined || candidate.entry.label?.toLowerCase() === label)
		&& (url === undefined || url.length === 0 || (candidate.url !== undefined && (candidate.url === url || candidate.url.startsWith(url)))));
	const picked = [...matches].sort((a, b) => b.entry.at - a.entry.at)[0];
	return { ...(picked !== undefined ? { picked } : {}), matches: matches.length };
}
