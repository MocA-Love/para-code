/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 文字の LLM の返事を流しながら受ける POST。IRequestService は本文を最後まで受けてから返す（requestImpl.ts の
// `await res.arrayBuffer()`）ので、声の会話で返事を文ごとに読むときだけ、窓の fetch で受ける（CSP の connect-src は
// https: を許している）。fetch は差し替えられる（テストで偽物を渡す）。

import { CancellationToken } from '../../../../base/common/cancellation.js';

/** 窓の fetch と同じ形（テストで差し替える）。 */
export type ParadisStreamFetch = (url: string, init: RequestInit) => Promise<Response>;

/** 受け終えた結果。status が undefined なら届かなかった（切れた・時間切れ・取り消し）。 */
export interface IParadisStreamPostResult {
	readonly status: number | undefined;
	/** 失敗（2xx でない）ときの本文（JSON。理由の判定に使う） */
	readonly errorBody?: string;
	readonly cancelled: boolean;
}

/**
 * POST して、2xx なら本文を文字の断片で onText へ渡す。断片の間が `idleMs` を超えたら切る。
 * 2xx でなければ本文を errorBody で返す（SSE ではない）。
 */
export async function paradisStreamPost(fetcher: ParadisStreamFetch, url: string, headers: Readonly<Record<string, string>>, body: string, token: CancellationToken, idleMs: number, onText: (text: string) => void): Promise<IParadisStreamPostResult> {
	const controller = new AbortController();
	const cancel = token.onCancellationRequested(() => controller.abort());
	let idle: ReturnType<typeof setTimeout> | undefined;
	const arm = () => {
		if (idle !== undefined) {
			clearTimeout(idle);
		}
		idle = setTimeout(() => controller.abort(), idleMs);
	};
	try {
		arm();
		const response = await fetcher(url, { method: 'POST', headers: { ...headers }, body, signal: controller.signal });
		if (response.status < 200 || response.status >= 300 || !response.body) {
			const errorBody = await response.text().catch(() => '');
			return { status: response.status, errorBody, cancelled: false };
		}
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		for (; ;) {
			arm();
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			// 日本語の文字が断片の境目で割れないよう、続きがある前提で読む
			const text = decoder.decode(value, { stream: true });
			if (text) {
				onText(text);
			}
		}
		const rest = decoder.decode();
		if (rest) {
			onText(rest);
		}
		return { status: response.status, cancelled: false };
	} catch {
		return { status: undefined, cancelled: token.isCancellationRequested };
	} finally {
		if (idle !== undefined) {
			clearTimeout(idle);
		}
		cancel.dispose();
	}
}
