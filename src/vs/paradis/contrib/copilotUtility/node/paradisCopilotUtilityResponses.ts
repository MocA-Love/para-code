/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE コメント)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// upstream 1.151 は CopilotApiService の utilityChatCompletion（CAPI の /chat/completions）を消し、
// utility の生成を agent host の Copilot ランタイムのセッションで走らせる方式に移した。shared process には
// agent host の provider が無いので、ここでは残っている公開 API の `models()` と `responses()`
// （CAPI の /responses、同じ Copilot の認証経路）で、短い文章を 1 つ作らせる。
// どこで失敗しても呼び出し側は自前のフォールバック（ブランチ名など）に落ちる前提で、ここは throw する。

import type { ICopilotApiService } from '../../../../platform/agentHost/node/shared/copilotApiService.js';
import type { IParadisCopilotUtilityMessage } from '../common/paradisCopilotUtility.js';

/** A model of the CAPI models list, as `ICopilotApiService.models()` returns it. */
export type ParadisCopilotModel = Awaited<ReturnType<ICopilotApiService['models']>>[number];

/**
 * 優先するモデルの family（前ほど優先）。1.149 までの upstream が utility に使っていた gpt-4o-mini を先頭に、
 * 小さく安いものを並べる。どれも無ければ、premium でない /responses 対応のモデルのうち名前に mini を含むもの。
 */
const PREFERRED_FAMILIES: readonly string[] = ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-5-mini', 'gpt-5.1-mini', 'gpt-4.1-nano'];

const RESPONSES_ENDPOINT = '/responses';

function supportsResponses(model: ParadisCopilotModel): boolean {
	return Array.isArray(model.supported_endpoints) && model.supported_endpoints.some(endpoint => endpoint === RESPONSES_ENDPOINT || endpoint === `/v1${RESPONSES_ENDPOINT}`);
}

function isUsable(model: ParadisCopilotModel): boolean {
	// policy.state が 'disabled' のモデルは利用者の組織が止めている。premium は利用者の premium の枠を使うので選ばない。
	return supportsResponses(model)
		&& model.capabilities?.type !== 'embeddings'
		&& model.policy?.state !== 'disabled'
		&& model.billing?.is_premium !== true;
}

/**
 * `/responses` に対応した小さいモデルを選ぶ。見つからなければ undefined（呼び出し側はフォールバックに落ちる）。
 */
export function paradisSelectUtilityModel(models: readonly ParadisCopilotModel[]): ParadisCopilotModel | undefined {
	const usable = models.filter(isUsable);
	for (const family of PREFERRED_FAMILIES) {
		const match = usable.find(model => model.capabilities?.family === family);
		if (match) {
			return match;
		}
	}
	return usable.find(model => /\b(mini|nano)\b/i.test(`${model.capabilities?.family ?? ''} ${model.id}`));
}

/**
 * `/responses` に送る本文を作る。temperature は推論モデル（gpt-5 系・o 系）が受け付けないので、gpt-4 系にだけ付ける。
 */
export function paradisBuildUtilityResponsesBody(model: ParadisCopilotModel, messages: readonly IParadisCopilotUtilityMessage[], temperature: number | undefined): string {
	const family = model.capabilities?.family ?? model.id;
	return JSON.stringify({
		model: model.id,
		input: messages.map(message => ({ role: message.role, content: message.content })),
		stream: false,
		store: false,
		...(typeof temperature === 'number' && family.startsWith('gpt-4') ? { temperature } : {}),
	});
}

interface IResponsesOutputContent {
	readonly type?: unknown;
	readonly text?: unknown;
}

interface IResponsesOutputItem {
	readonly type?: unknown;
	readonly content?: unknown;
}

interface IResponsesBody {
	readonly output_text?: unknown;
	readonly output?: unknown;
}

/**
 * `/responses` の応答から本文を取り出す。`output_text` があればそれを、無ければ message の output_text の部分をつなぐ。
 * 本文が無ければ undefined。
 */
export function paradisReadUtilityResponsesText(body: unknown): string | undefined {
	if (!body || typeof body !== 'object') {
		return undefined;
	}
	const response = body as IResponsesBody;
	if (typeof response.output_text === 'string' && response.output_text.length > 0) {
		return response.output_text;
	}
	if (!Array.isArray(response.output)) {
		return undefined;
	}
	const parts: string[] = [];
	for (const item of response.output as IResponsesOutputItem[]) {
		if (!item || item.type !== 'message' || !Array.isArray(item.content)) {
			continue;
		}
		for (const content of item.content as IResponsesOutputContent[]) {
			if (content && content.type === 'output_text' && typeof content.text === 'string') {
				parts.push(content.text);
			}
		}
	}
	const text = parts.join('');
	return text.length > 0 ? text : undefined;
}

/**
 * Copilot の小さいモデルで、`messages` に対する短い文章を 1 つ作る。モデルが無い・HTTP が失敗した・本文が無いときは throw する。
 */
export async function paradisCompleteWithResponses(
	copilotApiService: Pick<ICopilotApiService, 'models' | 'responses'>,
	githubToken: string,
	messages: readonly IParadisCopilotUtilityMessage[],
	temperature: number | undefined,
	signal: AbortSignal,
): Promise<string> {
	const model = paradisSelectUtilityModel(await copilotApiService.models(githubToken, { signal }));
	if (!model) {
		throw new Error('No small Copilot model supports /responses');
	}
	const response = await copilotApiService.responses(githubToken, paradisBuildUtilityResponsesBody(model, messages, temperature), { signal });
	if (!response.ok) {
		throw new Error(`CAPI responses request failed: ${response.status}`);
	}
	const text = paradisReadUtilityResponsesText(await response.json());
	if (text === undefined) {
		throw new Error(`The model ${model.id} returned no text`);
	}
	return text;
}
