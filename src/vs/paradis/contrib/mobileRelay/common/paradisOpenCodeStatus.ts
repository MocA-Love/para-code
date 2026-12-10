/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { IParadisOpenCodeStep } from '../../agentChat/common/paradisAgentSessionStatus.js';

/** The hook event the Para Code OpenCode plugin sends after each model request (resources/paradis/opencode-plugin). */
export const PARADIS_OPENCODE_STATUS_EVENT = 'OpenCodeStatus';

/** What the plugin reports in `opencode_status`: the model of the request, the request itself, or a compaction. */
interface IParadisOpenCodeStatus {
	/** The model ID (`big-pickle`), with its variant when it is not the default (`gpt-5 (high)`). */
	readonly model?: string;
	readonly step?: IParadisOpenCodeStep;
	/** When the session was compacted (the next request reads less from the cache). */
	readonly compactedAt?: number;
}

const MAX_TOKENS = 100_000_000;

function count(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TOKENS ? Math.floor(value) : undefined;
}

/** A time in milliseconds since the epoch. */
function time(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

/** Read `opencode_status` from a hook payload; anything malformed is dropped. */
export function paradisReadOpenCodeStatus(value: unknown): IParadisOpenCodeStatus | undefined {
	const raw = record(value);
	if (raw === undefined) {
		return undefined;
	}
	const id = typeof raw.model === 'string' ? raw.model.trim() : '';
	const variant = typeof raw.variant === 'string' ? raw.variant.trim() : '';
	const model = /^[\w.:@/+-]{1,120}$/.test(id) ? (variant.length > 0 && variant !== 'default' && /^[\w.-]{1,40}$/.test(variant) ? `${id} (${variant})` : id) : undefined;
	const rawStep = record(raw.step);
	let step: IParadisOpenCodeStep | undefined;
	if (rawStep !== undefined && typeof rawStep.id === 'string' && /^[\w-]{1,120}$/.test(rawStep.id)) {
		const at = time(rawStep.at);
		const inputTokens = count(rawStep.input);
		const cacheReadTokens = count(rawStep.cacheRead) ?? 0;
		const cacheWriteTokens = count(rawStep.cacheWrite) ?? 0;
		const window = count(rawStep.window);
		if (at !== undefined && inputTokens !== undefined) {
			step = { id: rawStep.id, at, inputTokens, cacheReadTokens, cacheWriteTokens, ...(window !== undefined && window > 0 ? { window } : {}) };
		}
	}
	const compactedAt = time(raw.compactedAt);
	return model === undefined && step === undefined && compactedAt === undefined ? undefined
		: { ...(model !== undefined ? { model } : {}), ...(step !== undefined ? { step } : {}), ...(compactedAt !== undefined ? { compactedAt } : {}) };
}
