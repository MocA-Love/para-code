// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Bot のページの「定期実行」の節が PC から取ったものと、PC へ送る口（`bots.runs.v1`）。取れなければ前の値のまま。
 * 見本のデータ（開発ビルドの `__paraDev.demo()`）はここへ直接入れる。
 */

import { create } from 'zustand';
import { sendPcRequest } from '../../appState.js';
import { PcReplyError } from '../../store.js';
import { botRunActRequest, botRunsRequest, parseBotRunActReply, parseBotRunsReply, type BotRun, type BotRunAction, type BotRunActOutcome } from './botRuns.js';
import { botKey } from './botStore.js';

const READ_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 15_000;

/** 送った結果。断られたら `code` と PC の文（`refused` のときに出す）。 */
export type BotRunResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string | undefined; readonly message?: string };

interface BotRunsState {
	/** `pcId\0botId` ごとの一覧。 */
	readonly runs: Readonly<Record<string, readonly BotRun[]>>;
	/** `pcId\0botId` ごとの、最後に取りに行って取れなかった印（取れたら外す）。 */
	readonly failed: Readonly<Record<string, true>>;
}

export const useBotRuns = create<BotRunsState>(() => ({ runs: {}, failed: {} }));

async function call<T>(pcId: string, body: { readonly t: string; readonly [key: string]: unknown }, timeoutMs: number, parse: (reply: unknown) => T | undefined): Promise<BotRunResult<T>> {
	try {
		const value = parse(await sendPcRequest(pcId, 'fs', body, { timeoutMs }));
		return value !== undefined ? { ok: true, value } : { ok: false, code: 'invalid' };
	} catch (error) {
		return error instanceof PcReplyError ? { ok: false, code: error.code, message: error.message } : { ok: false, code: undefined };
	}
}

/** その Bot の定期実行の一覧を取り直す。 */
export async function refreshBotRuns(pcId: string, botId: string): Promise<void> {
	const key = botKey(pcId, botId);
	const result = await call(pcId, botRunsRequest(botId), READ_TIMEOUT_MS, parseBotRunsReply);
	useBotRuns.setState(state => {
		const { [key]: _removed, ...failed } = state.failed;
		return result.ok
			? { runs: { ...state.runs, [key]: result.value }, failed }
			: { failed: { ...failed, [key]: true } };
	});
}

/**
 * 止める・再開する・取りやめる。PC が確かめる本文を返したら `confirm`（当てていない）。確かめたら同じ opId で
 * `confirmed: true` を送り直す。
 */
export async function actOnBotRun(pcId: string, botId: string, runId: string, action: BotRunAction, confirmed: boolean, opId: string): Promise<BotRunResult<BotRunActOutcome>> {
	const result = await call(pcId, botRunActRequest(opId, botId, runId, action, confirmed), WRITE_TIMEOUT_MS, parseBotRunActReply);
	// 当たった（再送の duplicate でも）・断られた（ほかで変わった・消えた）ときは、一覧を読み直して今の値で確かめる。
	// 確かめる本文が返ったときは何も当てていないので読み直さない
	if (!result.ok || result.value.kind === 'applied') {
		void refreshBotRuns(pcId, botId);
	}
	return result;
}
