/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 窓の中で最後に取れたセッション履歴の一覧。履歴の画面は、開いたらまずこれを出し、裏で取り直した一覧に差し替える
// （中央のパレットが取った一覧も使う）。アーカイブ済みを含めて取った一覧は覚えない（開いた直後の絞り込みと合わないため）。

import { IParadisResumeSession } from '../common/paradisSessionResume.js';
import { IParadisResumeSpaceWithUri, ParadisSessionResumeClient } from './paradisSessionResumeClient.js';

interface IParadisResumeLastList {
	/** 会話を出したマシンを覚えている。 */
	readonly client: ParadisSessionResumeClient;
	readonly sessions: readonly IParadisResumeSession[];
}

let last: IParadisResumeLastList | undefined;

export function paradisRememberResumeList(client: ParadisSessionResumeClient, sessions: readonly IParadisResumeSession[]): void {
	last = { client, sessions };
}

export function paradisForgetResumeList(): void {
	last = undefined;
}

/**
 * 最後に取れた一覧を、今のスペースに合わせて返す。無くなったスペースの会話は除き、取った後の切り替えと改名を反映する。
 * 会話を出したマシンは `client` に引き継ぐ。
 */
export function paradisLastResumeList(client: ParadisSessionResumeClient, spaces: readonly IParadisResumeSpaceWithUri[]): readonly IParadisResumeSession[] {
	if (!last) {
		return [];
	}
	client.adoptHosts(last.client, last.sessions);
	const byStateKey = new Map(spaces.map(space => [space.stateKey, space]));
	return last.sessions.flatMap(session => {
		const space = byStateKey.get(session.spaceStateKey);
		return space ? [{ ...session, currentSpace: space.current, spaceName: space.name }] : [];
	});
}
