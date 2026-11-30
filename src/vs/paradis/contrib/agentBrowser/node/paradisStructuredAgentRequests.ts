/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話（ペインを持たない子。paradisStructuredAgentPanes.ts）が利用者の答えを待っている要求の帳簿。
// shared process のモジュールシングルトンにして、会話を持つ側（bots の paradisBotStructuredChats.ts）と、カードと答えの口
// （mobileRelay の paradisMobileAgentChat.ts・paradisMobileRelayService.ts の answerAgentChatApproval）を疎結合につなぐ
// （paradisAntigravityApprovalHold.ts と同じ考え方）。
//
// カードは、会話を持つ側が制御の通り道（Claude の canUseTool）で受けた要求を、要求 id 付きで登録したときだけ出す。本文・道具の
// 結果・hook からは作らない。答えはその id にだけ返し、知らない id・ほかのトークンの id は捨てる。

import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';

/** 要求 id の頭（カードの interaction の id。hook 由来の承認の id と重ならない）。 */
export const PARADIS_STRUCTURED_REQUEST_PREFIX = 'structured:';

/** 許可のカードの答え。`always` は「この会話の間は許可」。 */
export type ParadisStructuredAgentChoice = 'yes' | 'always' | 'no';

export interface IParadisStructuredAgentRequest {
	readonly token: string;
	readonly id: string;
	readonly kind: 'approval' | 'question' | 'plan';
	readonly toolName: string;
	readonly input: Readonly<Record<string, unknown>>;
	readonly toolUseId: string;
	/** 「この会話の間は許可」を出せる。 */
	readonly canAllowForSession: boolean;
}

/** 会話を持つ側の答えの口。 */
export interface IParadisStructuredAgentAnswerer {
	answer(id: string, choice: ParadisStructuredAgentChoice): boolean;
}

interface IEntry {
	readonly request: IParadisStructuredAgentRequest;
	readonly answerer: IParadisStructuredAgentAnswerer;
}

export class ParadisStructuredAgentRequests {

	private readonly entries = new Map<string, IEntry>();

	private readonly _onDidAdd = new Emitter<IParadisStructuredAgentRequest>();
	readonly onDidAdd: Event<IParadisStructuredAgentRequest> = this._onDidAdd.event;
	private readonly _onDidSettle = new Emitter<{ readonly token: string; readonly id: string; readonly toolUseId: string }>();
	/** 答えた・取り消された・会話が終わった（カードを答え終えた印にする。カードの id は `toolUseId`）。 */
	readonly onDidSettle: Event<{ readonly token: string; readonly id: string; readonly toolUseId: string }> = this._onDidSettle.event;

	private key(token: string, id: string): string {
		return `${token}\n${id}`;
	}

	/** 要求を載せる（会話を持つ側だけが呼ぶ）。外すときは返したものを dispose する。 */
	add(request: IParadisStructuredAgentRequest, answerer: IParadisStructuredAgentAnswerer): IDisposable {
		if (!request.id.startsWith(PARADIS_STRUCTURED_REQUEST_PREFIX)) {
			throw new Error('a structured request id must start with the prefix');
		}
		const key = this.key(request.token, request.id);
		const entry = { request, answerer };
		this.entries.set(key, entry);
		this._onDidAdd.fire(request);
		return {
			dispose: () => {
				if (this.entries.get(key) === entry) {
					this.entries.delete(key);
					this._onDidSettle.fire({ token: request.token, id: request.id, toolUseId: request.toolUseId });
				}
			},
		};
	}

	/** そのトークンで待っている要求（古い順）。 */
	pending(token: string): IParadisStructuredAgentRequest[] {
		return [...this.entries.values()].filter(entry => entry.request.token === token).map(entry => entry.request);
	}

	/** 構造化した会話の要求の id か（答えの口がこちらへ回すかの見分け）。 */
	isStructuredId(id: string): boolean {
		return id.startsWith(PARADIS_STRUCTURED_REQUEST_PREFIX);
	}

	/**
	 * そのトークンで待っている要求を、要求 id かカードの id（道具の呼び出しの `toolUseId`。カードは hook のツールの完了で
	 * 片付くよう、この id で出す）で引く。
	 */
	private find(token: string, id: string): IEntry | undefined {
		const direct = this.entries.get(this.key(token, id));
		if (direct !== undefined) {
			return direct;
		}
		return [...this.entries.values()].find(entry => entry.request.token === token && entry.request.toolUseId === id);
	}

	/** その id（要求 id かカードの id）の要求を、そのトークンで待っているか（答えの口がこちらへ回すかの見分け）。 */
	isPending(token: string, id: string): boolean {
		return this.find(token, id) !== undefined;
	}

	/**
	 * カードの答えを返す。そのトークンで待っている要求で、許可・計画の確認のときだけ（質問の答えでは許可を返さない）。
	 * `always` は「この会話の間は許可」を出せる要求だけ。返せたら true。
	 */
	answer(token: string, id: string, choice: string): boolean {
		const entry = this.find(token, id);
		if (entry === undefined || entry.request.kind === 'question' || (choice !== 'yes' && choice !== 'no' && choice !== 'always')
			|| (choice === 'always' && !entry.request.canAllowForSession)) {
			return false;
		}
		return entry.answerer.answer(entry.request.id, choice);
	}
}

/** shared process に 1 つの帳簿。 */
export const paradisStructuredAgentRequests = new ParadisStructuredAgentRequests();
