/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録（`para auth login`）の受付（shared process）。設計は mock/cli-external/cli-external-design.html の 5 章。
//
// 1. CLI が公開鍵と名前を送る（{@link ParadisCliPairing.start}）。ここで確認コードを決め、窓に確認を頼み、すぐ ID と
//    コードを返す。CLI はコードを出して {@link ParadisCliPairing.wait} で答えを待つ
// 2. 窓は確認コード・起動元の鎖・範囲・期限を出し、利用者が Touch ID（使えなければ CLI に出たコードの打ち込み）で許可する
// 3. 許可されたら台帳に載せ、待っている CLI へ ID と範囲を返す（秘密は返さない。鍵の組は CLI が持っている）
//
// 同時に待てる登録は 1 つだけ。断られた・時間切れの直後は少し間を空けさせる（確認の画面を出し続けさせない）。

import { randomBytes } from 'crypto';
import {
	IParadisCliClientRecord, IParadisCliPairingAnswer, IParadisCliPairingPrompt, IParadisCliPairRequest, IParadisCliPairStarted,
	ParadisCliPairOutcome, paradisCliPairingCode, PARADIS_CLI_PAIR_TIMEOUT_MS,
} from '../common/paradisCliClientProtocol.js';
import { paradisCliClientPublicKey } from './paradisCliClients.js';
import { IParadisCliPeerAncestry } from './paradisCliPeerAncestry.js';

/** 断られた・時間切れの後に、次の登録を受けない間（続けて断られるたびに倍にし、上限で止める。許可されたら戻す）。 */
const COOLDOWN_MS = 5_000;
const MAX_COOLDOWN_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** 人の接続先の、使うたびに延ばす長さと、延ばせる上限。 */
const PERSON_SLIDING_MS = 7 * DAY_MS;
const PERSON_MAX_DAYS = 90;

export type ParadisCliPairStartRefusal = 'busy' | 'cooldown' | 'invalid';

/** 受付が使うもの（テストで差し替える）。 */
export interface IParadisCliPairingHost {
	readonly now: () => number;
	readonly random: (size: number) => Uint8Array;
	/** 窓に確認を出して答えを待つ。窓が無い・答えられないときは `{ approved: false }`。 */
	readonly confirm: (prompt: IParadisCliPairingPrompt, signal: AbortSignal) => Promise<IParadisCliPairingAnswer>;
	/** 台帳に載せる。書けなければ false。 */
	readonly add: (record: IParadisCliClientRecord) => Promise<boolean>;
	readonly log: (entry: { readonly client: string; readonly name: string; readonly kind: 'person' | 'agent' | 'script'; readonly method: string; readonly result: string; readonly confirmedBy?: string; readonly ancestry?: readonly string[] }) => void;
}

interface IPendingPairing {
	readonly requestId: string;
	readonly outcome: Promise<ParadisCliPairOutcome>;
	readonly controller: AbortController;
}

/** 名前として受ける文字列（制御文字を除き、長さを切る）。 */
export function paradisCliPairingName(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	// 制御文字と、表示の向きや幅を変える文字（U+202E など）を除く（確認のダイアログと Touch ID の文に出すため）
	const name = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').trim().slice(0, 60);
	return name.length > 0 ? name : undefined;
}

export class ParadisCliPairing {
	private _pending: IPendingPairing | undefined;
	private _cooldownUntil = 0;
	private _cooldownMs = COOLDOWN_MS;

	constructor(private readonly host: IParadisCliPairingHost) { }

	/** 登録の要求を受ける。受けたら窓に確認を頼み、ID とコードを返す。 */
	start(request: IParadisCliPairRequest, ancestry: IParadisCliPeerAncestry | undefined): IParadisCliPairStarted | ParadisCliPairStartRefusal {
		const name = paradisCliPairingName(request.name);
		if (name === undefined || typeof request.publicKey !== 'string' || !/^[A-Za-z0-9_-]{40,200}$/.test(request.publicKey) || paradisCliClientPublicKey(request.publicKey) === undefined) {
			return 'invalid';
		}
		if (this._pending) {
			return 'busy';
		}
		const now = this.host.now();
		if (now < this._cooldownUntil) {
			return 'cooldown';
		}
		const requestId = Buffer.from(this.host.random(16)).toString('hex');
		const code = paradisCliPairingCode(this.host.random(6));
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), PARADIS_CLI_PAIR_TIMEOUT_MS);
		const prompt: IParadisCliPairingPrompt = {
			requestId, name, code,
			ancestry: ancestry?.names ?? [],
			...(ancestry?.agent !== undefined ? { agent: ancestry.agent } : {}),
			...(ancestry === undefined || ancestry.names.length === 0 ? { ancestryUnknown: true } : {}),
			ssh: ancestry?.ssh ?? false,
			timeoutMs: PARADIS_CLI_PAIR_TIMEOUT_MS,
		};
		const outcome = (async (): Promise<ParadisCliPairOutcome> => {
			let answer: IParadisCliPairingAnswer;
			try {
				answer = await this.host.confirm(prompt, controller.signal);
			} catch {
				answer = { approved: false };
			}
			// 時間切れ・CLI が切れた後に届いた許可は捨てる
			if (controller.signal.aborted) {
				return { approved: false, reason: 'timeout' };
			}
			if (!answer.approved) {
				return { approved: false, reason: 'denied' };
			}
			const id = Buffer.from(this.host.random(8)).toString('hex');
			const decidedAt = this.host.now();
			// 人の接続先は選んだ日数から始め、使うたびに 7 日先まで延びる（最長 90 日）。エージェントは選んだ日数で切れる
			const days = Math.max(1, Math.min(PERSON_MAX_DAYS, Math.floor(answer.days)));
			// 起動元を読めなかった・エージェントが居た要求は、窓の答えに関わらずエージェントとして載せる
			const person = answer.kind === 'person' && prompt.agent === undefined && prompt.ancestryUnknown !== true;
			// コードの打ち込みで許可したもの（Touch ID を使えない Mac）は、読むだけに固定する（打ち込みは人の証として弱い）
			const tier = answer.confirmedBy === 'code' ? 'read' : answer.tier;
			const record: IParadisCliClientRecord = {
				id,
				name,
				kind: person ? 'person' : 'agent',
				remote: ancestry?.ssh ?? false,
				publicKey: request.publicKey,
				scope: { tier, spaces: answer.spaces, browser: answer.browser, conversation: person ? 'text' : 'meta' },
				createdAt: decidedAt,
				expiresAt: decidedAt + days * DAY_MS,
				maxExpiresAt: decidedAt + (person ? PERSON_MAX_DAYS * DAY_MS : days * DAY_MS),
				...(person ? { slidingMs: PERSON_SLIDING_MS } : {}),
				...(answer.window !== undefined ? { window: { id: answer.window.id.slice(0, 200), name: answer.window.name.slice(0, 200) } } : {}),
			};
			if (!await this.host.add(record)) {
				return { approved: false, reason: 'not-written' };
			}
			this.host.log({ client: id, name, kind: record.kind, method: 'pair', result: 'ok', confirmedBy: answer.confirmedBy, ...(ancestry ? { ancestry: ancestry.names } : {}) });
			return { approved: true, id, kind: record.kind, scope: record.scope, expiresAt: new Date(record.expiresAt).toISOString() };
		})().finally(() => {
			clearTimeout(timer);
			if (this._pending?.requestId === requestId) {
				this._pending = undefined;
			}
		});
		void outcome.then(result => {
			if (result.approved) {
				this._cooldownMs = COOLDOWN_MS;
			} else {
				this._cooldownUntil = this.host.now() + this._cooldownMs;
				this._cooldownMs = Math.min(MAX_COOLDOWN_MS, this._cooldownMs * 2);
				this.host.log({ client: '', name, kind: ancestry?.agent !== undefined ? 'agent' : 'person', method: 'pair', result: `refused:${result.reason}`, ...(ancestry ? { ancestry: ancestry.names } : {}) });
			}
		});
		this._pending = { requestId, outcome, controller };
		return { requestId, code, timeoutSeconds: PARADIS_CLI_PAIR_TIMEOUT_MS / 1000 };
	}

	/** 登録の答えを待つ。知らない ID なら `unknown-request`。`signal` が来たら（CLI が切れた）確認を取り消す。 */
	async wait(requestId: string, signal?: AbortSignal): Promise<ParadisCliPairOutcome> {
		const pending = this._pending;
		if (!pending || typeof requestId !== 'string' || pending.requestId !== requestId) {
			return { approved: false, reason: 'unknown-request' };
		}
		const onAbort = () => pending.controller.abort();
		signal?.addEventListener('abort', onAbort, { once: true });
		try {
			return await pending.outcome;
		} finally {
			signal?.removeEventListener('abort', onAbort);
		}
	}

	dispose(): void {
		this._pending?.controller.abort();
	}
}

/** 本物の受付の乱数。 */
export function paradisCliPairingRandom(size: number): Uint8Array {
	return randomBytes(size);
}
