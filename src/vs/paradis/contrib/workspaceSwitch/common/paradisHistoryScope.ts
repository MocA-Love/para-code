/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { onUnexpectedError } from '../../../../base/common/errors.js';
import { hash } from '../../../../base/common/hash.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceFolder, IWorkspaceFoldersChangeEvent } from '../../../../platform/workspace/common/workspace.js';

/**
 * エディタ履歴をスペース単位に分けるための判定。
 *
 * Para Code のスペース切り替えは単一の `.code-workspace` の folders を入れ替える方式で、
 * workspace の identity は configPath だけで決まる (workspaces.ts の "IDENTIFIERS HAVE TO
 * REMAIN STABLE")。そのため WORKSPACE スコープのストレージは全スペースで共有され、upstream の
 * `HistoryService` が単一キーへ書く履歴に全スペースのファイルが混ざる。Quick Open に別スペースの
 * ファイルが出るのも、履歴の上限 200 件を全スペースで食い合うのも、これが原因。
 *
 * ここではストレージキーの導出と切り替え時の後始末の判定だけを持つ。呼び出し側は
 * `historyService.ts` の PARA-PATCH。
 */

/** 履歴を保持するスペース数の上限。超えた分は最後に使われてから最も古いものを捨てる。 */
export const PARADIS_HISTORY_MAX_SPACES = 24;

/**
 * 現在の folders から履歴の保存先キーを導出する。
 *
 * スペースは常に単一フォルダで運用される。フォルダが 0 個や複数の場合はスペース運用外なので、
 * upstream と同じキーをそのまま使う。
 *
 * 大文字小文字と末尾スラッシュの違いで別バケットにならないよう、所属判定 ({@link paradisIsInSpace})
 * と同じ正規化を通してからハッシュする。
 */
export function paradisHistoryStorageKey(baseKey: string, folders: readonly IWorkspaceFolder[]): string {
	if (folders.length !== 1) {
		return baseKey;
	}

	const normalized = extUriBiasedIgnorePathCase.getComparisonKey(extUriBiasedIgnorePathCase.removeTrailingPathSeparator(folders[0].uri));

	return `${baseKey}.${(hash(normalized) >>> 0).toString(16)}`;
}

/** スペース別キーを最近使った順で保持するメタキー。 */
export function paradisHistorySpacesKey(baseKey: string): string {
	return `${baseKey}.spaces`;
}

/** リソースがそのスペース (folders) に属するか。 */
export function paradisIsInSpace(resource: URI, folders: readonly IWorkspaceFolder[]): boolean {
	return folders.some(folder => extUriBiasedIgnorePathCase.isEqualOrParent(resource, folder.uri));
}

export interface IParadisHistorySwitchPlan {

	/**
	 * 切り替え前のスペースの履歴として保存すべきでないリソースか。
	 *
	 * エディタの入れ替え (`applyWorkingSet`) は folders の更新より先に走るため、folders 変更を
	 * 受け取った時点の履歴には切り替え先のエディタが既に紛れ込んでいる。これを落とさずに書き戻すと、
	 * 元のスペースへ戻ったときに別スペースのファイルが履歴の先頭に並ぶ。
	 *
	 * 切り替え元にも属するリソースは残す (スペースが入れ子になっている場合の誤削除を避けるため)。
	 *
	 * 既知の制限: 切り替え先のスペースがフォルダ外のファイル (ユーザー設定など) を開いていた場合は
	 * 判定できず、切り替え元の履歴に残る。取り切るには切り替えの開始そのものを知る必要がある。
	 */
	isForeign(resource: URI): boolean;
}

/**
 * folders の入れ替えがスペースの切り替え (単一フォルダ → 別の単一フォルダ) なら、
 * 切り替え前の履歴から取り除くべきものの判定を返す。それ以外の遷移では `undefined`。
 */
export function paradisHistorySwitchPlan(event: IWorkspaceFoldersChangeEvent, currentFolders: readonly IWorkspaceFolder[]): IParadisHistorySwitchPlan | undefined {
	if (event.removed.length !== 1 || currentFolders.length !== 1) {
		return undefined;
	}

	const removed = event.removed;

	return {
		isForeign: resource => paradisIsInSpace(resource, currentFolders) && !paradisIsInSpace(resource, removed)
	};
}

/**
 * スペースを分ける前 (upstream と同じ単一キー) の履歴を引き継ぐときの絞り込み。
 * 全スペース分が混ざっているので、そのスペースに属するものだけを採用する。
 */
export function paradisMigratedHistoryEntries<T extends { readonly resource: URI }>(entries: readonly T[], folders: readonly IWorkspaceFolder[]): T[] {
	return entries.filter(entry => paradisIsInSpace(entry.resource, folders));
}

/**
 * 使ったスペースを最近使った順で追跡し、上限を超えた分を返す。
 * 返した `evicted` のキーは呼び出し側がストレージから消す (消さないとスペースを増やすたびに履歴が残り続ける)。
 *
 * 呼び出し側は「これから読むスペース」も必ず通すこと。保存したときだけ通すと、久しぶりに戻る
 * スペースほど末尾に溜まり、戻った瞬間にその履歴を捨ててしまう。
 */
export function paradisTrackHistorySpaces(known: readonly string[], key: string, max = PARADIS_HISTORY_MAX_SPACES): { readonly keys: string[]; readonly evicted: string[] } {
	const keys = [key, ...known.filter(knownKey => knownKey !== key)];
	const evicted = keys.splice(max);

	return { keys, evicted };
}

/**
 * スペースの切り替えで、切り替え元へ書き戻す前に履歴から外すものを返す。
 *
 * エディタの入れ替えは folders の更新より先に走るため、この時点の履歴には切り替え先の
 * エディタが紛れ込んでいる（`IParadisHistorySwitchPlan.isForeign` 参照）。
 */
export function paradisForeignHistoryEntries<T extends { readonly resource?: URI }>(event: IWorkspaceFoldersChangeEvent, currentFolders: readonly IWorkspaceFolder[], history: readonly T[] | undefined): T[] {
	const plan = paradisHistorySwitchPlan(event, currentFolders);
	if (!plan || !history) {
		return [];
	}

	return history.filter(entry => {
		const resource = entry.resource;
		return !!resource && plan.isForeign(resource);
	});
}

/**
 * スペース別キーが際限なく増えないよう、使ったスペースを記録し、使っていないスペースの履歴を落とす。
 * `baseKey` は upstream の履歴のキー（`history.entries`）。
 */
export function paradisTrackHistorySpace(storageService: IStorageService, baseKey: string, storageKey: string): void {
	if (storageKey === baseKey) {
		return; // スペース運用外 (フォルダ無し / マルチルート) は upstream と同じキーなので追跡しない
	}

	const spacesKey = paradisHistorySpacesKey(baseKey);

	let known: string[] = [];
	try {
		const parsed = JSON.parse(storageService.get(spacesKey, StorageScope.WORKSPACE, '[]'));
		if (Array.isArray(parsed)) {
			known = parsed.filter(entry => typeof entry === 'string');
		}
	} catch (error) {
		onUnexpectedError(error); // 壊れていても履歴の保存自体は続ける
	}

	const { keys, evicted } = paradisTrackHistorySpaces(known, storageKey);
	for (const evictedKey of evicted) {
		storageService.remove(evictedKey, StorageScope.WORKSPACE);
	}

	storageService.store(spacesKey, JSON.stringify(keys), StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

/**
 * 単一フォルダのウィンドウ (FOLDER 状態) で 1.148 までに書いたスペース別の履歴を、1.149 の upstream の形へ移す。
 *
 * 1.149 から、スペース別のキーは WORKSPACE 状態だけで使う (FOLDER 状態の folder location の切り替えは
 * upstream の仕組みが担い、両方が同じ切り替えで履歴を入れ替えると壊れるため)。1.148 は FOLDER 状態でも
 * フォルダの場所 (folder location。worktree など) ごとに `<baseKey>.<16進>` へ書いていた。
 * - 今の場所のキーは upstream の履歴のキー (`baseKey`) へ移す。`baseKey` に残っているのはスペースを
 *   分ける前の古い履歴なので、読める履歴があればこちらを優先する
 * - ほかの場所のキーは、upstream が場所ごとに持つ「しまった履歴」(`putAwayKey`) へ、その場所の分として移す。
 *   キーはハッシュで場所へ戻せないので、履歴のファイルの親を上りながらキーが一致するフォルダを探す。
 *   upstream の一覧に既にある場所は上書きしない
 * - 移した後に `<baseKey>.<16進>` のキーと一覧を消す。キーは一覧ではなくストレージから探す (一覧が壊れていても残さない)
 *
 * 書き込みと消去はストレージの同じ書き込みにまとまるので、途中で終了しても次の起動でやり直すだけになる。
 * 一度移せばキーが無くなるので、次からはストレージのキーを見るだけで何もしない。
 *
 * @param toFolderKey upstream が「しまった履歴」をフォルダごとに引くキー (`extUri.getComparisonKey(folder)`)
 */
export function paradisAdoptLegacyFolderHistory(storageService: IStorageService, baseKey: string, putAwayKey: string, folders: readonly IWorkspaceFolder[], toFolderKey: (folder: URI) => string, maxPutAwayFolders: number): void {
	const spacesKey = paradisHistorySpacesKey(baseKey);
	const legacyKeys = storageService.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE).filter(key => paradisIsLegacyHistoryKey(baseKey, key));
	if (legacyKeys.length === 0 && storageService.get(spacesKey, StorageScope.WORKSPACE) === undefined) {
		return;
	}

	const currentKey = paradisHistoryStorageKey(baseKey, folders);
	const putAway = paradisReadPutAway(storageService, putAwayKey);
	let putAwayChanged = false;
	for (const key of legacyKeys) {
		const entries = paradisParseHistoryEntries(storageService.get(key, StorageScope.WORKSPACE));
		if (key === currentKey) {
			if (entries) {
				storageService.store(baseKey, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			continue; // 読めない履歴は 1.148 でも読めなかったので、upstream のキーをそのまま残す
		}

		const folder = entries?.length ? paradisFindLegacyHistoryFolder(baseKey, key, entries) : undefined;
		if (folder && putAway && entries && putAway.length < maxPutAwayFolders) {
			const folderKey = toFolderKey(folder);
			if (!putAway.some(item => item.folder === folderKey)) {
				putAway.push({ folder: folderKey, entries });
				putAwayChanged = true;
			}
		}
	}

	if (putAway && putAwayChanged) {
		storageService.store(putAwayKey, JSON.stringify({ version: 1, folders: putAway }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	for (const key of legacyKeys) {
		storageService.remove(key, StorageScope.WORKSPACE);
	}
	storageService.remove(spacesKey, StorageScope.WORKSPACE);
}

/** スペース別の履歴のキーの形 (`<baseKey>.<16進>`) か。upstream の `history.entries.folders` などは当たらない。 */
function paradisIsLegacyHistoryKey(baseKey: string, key: string): boolean {
	return key.startsWith(`${baseKey}.`) && /^[0-9a-f]{1,8}$/.test(key.slice(baseKey.length + 1));
}

interface IParadisSerializedHistoryEntry {
	readonly editor?: { readonly resource?: unknown };
}

/** 保存された履歴の配列。読めなければ `undefined`。 */
function paradisParseHistoryEntries(raw: string | undefined): IParadisSerializedHistoryEntry[] | undefined {
	if (raw === undefined) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : undefined;
	} catch {
		return undefined; // 壊れた履歴は読めないものとして扱う (1.148 でも読めなかった)
	}
}

/** upstream の「しまった履歴」の一覧。壊れていれば `undefined` (書き換えない)。 */
function paradisReadPutAway(storageService: IStorageService, putAwayKey: string): { folder: unknown; entries: unknown }[] | undefined {
	const raw = storageService.get(putAwayKey, StorageScope.WORKSPACE);
	if (raw === undefined) {
		return [];
	}
	try {
		const parsed = JSON.parse(raw) as { version?: unknown; folders?: unknown } | null;
		return parsed?.version === 1 && Array.isArray(parsed.folders) ? parsed.folders : undefined;
	} catch {
		return undefined; // 壊れていれば書き換えない (upstream が読んで扱う)
	}
}

/** そのキーに書いた場所 (folder location) を、履歴のファイルの親を上りながら探す。 */
function paradisFindLegacyHistoryFolder(baseKey: string, key: string, entries: readonly IParadisSerializedHistoryEntry[]): URI | undefined {
	for (const entry of entries) {
		const raw = entry?.editor?.resource;
		if (typeof raw !== 'string') {
			continue;
		}
		let resource: URI;
		try {
			resource = URI.parse(raw);
		} catch {
			continue;
		}
		for (let folder = extUriBiasedIgnorePathCase.dirname(resource); ; folder = extUriBiasedIgnorePathCase.dirname(folder)) {
			if (paradisHistoryStorageKey(baseKey, [{ uri: folder, name: '', index: 0, toResource: path => extUriBiasedIgnorePathCase.joinPath(folder, path) }]) === key) {
				return folder;
			}
			if (extUriBiasedIgnorePathCase.isEqual(extUriBiasedIgnorePathCase.dirname(folder), folder)) {
				break;
			}
		}
	}
	return undefined;
}
