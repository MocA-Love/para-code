/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { IParadisResumeSession } from './paradisSessionResume.js';

/** 会話を見分けるキー。`catalogId` は会話ログの場所で変わることがあるので、エージェントと会話の ID で見分ける。 */
export function paradisResumeSelectionKey(session: Pick<IParadisResumeSession, 'agent' | 'id'>): string {
	return `${session.agent}:${session.id}`;
}

/**
 * セッション履歴で、まとめて再開するために選んだ会話。一覧の取り直し・検索・絞り込みをまたいで保つ。
 * 同じ会話は 1 つしか入らないので、まとめて再開しても 2 度は起動しない。
 */
export class ParadisSessionResumeSelection {

	private readonly picked = new Map<string, IParadisResumeSession>();
	/** Shift での範囲選択の起点。 */
	private anchor: string | undefined;

	/** `canPick` が false の会話（もう開いているもの）は、どの選び方でも入らない。 */
	constructor(private readonly canPick: (session: IParadisResumeSession) => boolean = () => true) { }

	get size(): number {
		return this.picked.size;
	}

	has(session: IParadisResumeSession): boolean {
		return this.picked.has(paradisResumeSelectionKey(session));
	}

	setAnchor(session: IParadisResumeSession): void {
		this.anchor = paradisResumeSelectionKey(session);
	}

	set(session: IParadisResumeSession, on: boolean): void {
		const key = paradisResumeSelectionKey(session);
		if (on) {
			if (this.canPick(session)) {
				this.picked.set(key, session);
			}
		} else {
			this.picked.delete(key);
		}
		this.anchor = key;
	}

	toggle(session: IParadisResumeSession): void {
		this.set(session, !this.has(session));
	}

	/** 外すだけで、範囲選択の起点は動かさない（再開できた会話を外すとき）。 */
	remove(session: IParadisResumeSession): void {
		this.picked.delete(paradisResumeSelectionKey(session));
	}

	/** 起点から `to` までの見えている会話を足す（外しはしない）。起点が見えていなければ `to` だけを足す。 */
	addRange(visible: readonly IParadisResumeSession[], to: IParadisResumeSession): void {
		const end = visible.findIndex(session => paradisResumeSelectionKey(session) === paradisResumeSelectionKey(to));
		const start = visible.findIndex(session => paradisResumeSelectionKey(session) === this.anchor);
		if (end === -1) {
			return;
		}
		const from = start === -1 ? end : start;
		for (const session of visible.slice(Math.min(from, end), Math.max(from, end) + 1)) {
			if (this.canPick(session)) {
				this.picked.set(paradisResumeSelectionKey(session), session);
			}
		}
		// 続けて Shift で選び直せるように、起点は動かさない
		this.anchor ??= paradisResumeSelectionKey(to);
	}

	/** 選べなくなった会話（選んでいる間に開いたもの）を外す。外したら true。 */
	dropUnpickable(): boolean {
		const before = this.picked.size;
		for (const [key, session] of [...this.picked]) {
			if (!this.canPick(session)) {
				this.picked.delete(key);
			}
		}
		return this.picked.size !== before;
	}

	clear(): void {
		this.picked.clear();
	}

	/**
	 * 取り直した一覧に合わせる。一覧にある会話は今の内容に置き換え、無い会話は `keepMissing` が false のときだけ外す
	 * （アーカイブの表示を消して一覧から外れただけの会話や、答えなかったマシンの会話は、消えたとは限らないので残す）。
	 */
	update(sessions: readonly IParadisResumeSession[], keepMissing: (session: IParadisResumeSession) => boolean): void {
		if (this.picked.size === 0) {
			return;
		}
		const current = new Map(sessions.map(session => [paradisResumeSelectionKey(session), session]));
		for (const [key, session] of [...this.picked]) {
			const now = current.get(key);
			if (now) {
				this.picked.set(key, now);
			} else if (!keepMissing(session)) {
				this.picked.delete(key);
			}
		}
	}

	/** 選んだ会話を、`order`（一覧に出ている順）で返す。一覧に出ていない会話は、選んだ順で後ろに付ける。 */
	list(order: readonly IParadisResumeSession[]): readonly IParadisResumeSession[] {
		const result = new Map<string, IParadisResumeSession>();
		for (const session of order) {
			const key = paradisResumeSelectionKey(session);
			const picked = this.picked.get(key);
			if (picked) {
				result.set(key, picked);
			}
		}
		for (const [key, session] of this.picked) {
			result.set(key, session);
		}
		return [...result.values()];
	}
}
