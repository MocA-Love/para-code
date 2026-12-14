/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// セッション履歴の会話を、中身まで探す（セッション履歴の画面・パレットの履歴・スマホの履歴で同じ探し方にする）。
//
// 全文索引がオンなら索引で探し、索引に入っていない会話（OpenCode・Antigravity CLI の会話、保存日数より古いもの、SSH 先の
// もの、作成中でまだ入っていないもの）だけを従来の方法（会話の先頭と末尾を読む、セッション履歴のチャネルの search）で探す。

import type { IParadisSessionIndexSearchResult } from '../../agentActivity/common/paradisSessionIndex.js';
import { IParadisResumeSearchResult, IParadisResumeSession } from '../common/paradisSessionResume.js';
import { paradisCombineIndexedSearch } from '../common/paradisSessionResumeListOptions.js';

/** 索引で探す口（ParadisSessionIndexController のうち使うもの。オフ・使えない語なら undefined を返す）。 */
export interface IParadisResumeIndexSearch {
	search(query: string, catalogIds: readonly string[]): Promise<IParadisSessionIndexSearchResult | undefined>;
}

/** 従来の方法で探す口（ParadisSessionResumeClient のうち使うもの）。 */
export interface IParadisResumeLegacySearch {
	search(query: string, catalogIds: readonly string[]): Promise<readonly IParadisResumeSearchResult[]>;
}

/**
 * `sessions` のうち、`query` のどの語もセッション情報（タイトル・パス・ID など）か会話の本文のどちらかに含まれるもの。
 * `indexOnly` なら、索引がオフ・使えないときは何も探さない（パレットのように打つたびに探す所で、全部の会話を読まないため）。
 * そのときは undefined を返す。
 */
export async function paradisSearchResumeSessions(
	index: IParadisResumeIndexSearch,
	legacy: IParadisResumeLegacySearch,
	sessions: readonly IParadisResumeSession[],
	query: string,
	options?: { readonly indexOnly?: boolean },
): Promise<readonly IParadisResumeSearchResult[] | undefined> {
	const catalogIds = sessions.map(session => session.catalogId);
	const indexed = await index.search(query, catalogIds);
	if (!indexed) {
		return options?.indexOnly === true ? undefined : legacy.search(query, catalogIds);
	}
	const uncovered = new Set(indexed.uncovered);
	const bodyMatches = new Map(indexed.matches.map(match => [match.catalogId, match]));
	const results = new Map<string, IParadisResumeSearchResult>();
	for (const session of sessions) {
		if (uncovered.has(session.catalogId)) {
			continue;
		}
		const result = paradisCombineIndexedSearch(session, indexed.terms, bodyMatches.get(session.catalogId));
		if (result) {
			results.set(session.catalogId, result);
		}
	}
	if (uncovered.size > 0) {
		for (const match of await legacy.search(query, [...uncovered])) {
			results.set(match.catalogId, match);
		}
	}
	return [...results.values()];
}
