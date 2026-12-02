/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 構造化した会話の既定への同意を聞く役（#1300 のレビュー MEDIUM-1）。同意は「確かめの画面の出し方」に頼らず、shared process の
// 記録（structured-consent.json）で持つ。設定の値が記録を超えている（承認していないエージェントを含む）間、shared process は
// その範囲を使わない。窓は、起動したとき・前面に出たとき・設定が変わったときに超えた分を見つけたら聞き、承認したら記録し、
// やめたら設定を記録の範囲へ戻す。確かめの途中で設定が変わったら、聞き直す。

import { ParadisBotStructuredChatDefault, paradisBotStructuredDefaultAgents, paradisBotStructuredDefaultOf } from './paradisBots.js';

/** 設定の値のうち、まだ承認していないエージェント。 */
export function paradisBotStructuredConsentMissing(setting: ParadisBotStructuredChatDefault, consent: readonly string[]): ('claude' | 'codex')[] {
	return paradisBotStructuredDefaultAgents(setting).filter(agent => !consent.includes(agent));
}

export interface IParadisBotStructuredConsentHost {
	/** 今の設定の値。 */
	setting(): ParadisBotStructuredChatDefault;
	/** 設定を書き換える（承認しなかった範囲を外す）。 */
	writeSetting(value: ParadisBotStructuredChatDefault): Promise<void>;
	/** 承認した記録（読めなければ空）。 */
	consent(): Promise<readonly string[]>;
	/** 承認を記録する。記録できたら true。 */
	grant(agents: readonly ('claude' | 'codex')[]): Promise<boolean>;
	/** 利用者に聞く。承認したら true（窓を閉じるなどで答えが無ければ解決しなくてよい。記録しないので使われない）。 */
	confirm(agents: readonly ('claude' | 'codex')[]): Promise<boolean>;
	/** この窓が前面か（聞くのは前面の窓だけ）。 */
	hasFocus(): boolean;
}

/** 確かめの途中で設定が変わり続けたときに、聞き直す回数の上限。 */
const MAX_ROUNDS = 4;

export class ParadisBotStructuredConsentPrompter {

	private asking = false;

	constructor(private readonly host: IParadisBotStructuredConsentHost) { }

	/** 設定が記録を超えていれば聞く（起動したとき・前面に出たとき・設定が変わったときに呼ぶ）。 */
	async check(): Promise<void> {
		if (this.asking || !this.host.hasFocus()) {
			return;
		}
		this.asking = true;
		try {
			for (let round = 0; round < MAX_ROUNDS; round++) {
				const consent = await this.host.consent();
				const missing = paradisBotStructuredConsentMissing(this.host.setting(), consent);
				if (missing.length === 0) {
					return;
				}
				if (await this.host.confirm(missing)) {
					if (!await this.host.grant(missing)) {
						return;
					}
				} else {
					// 承認しなかった範囲を外す（確かめの間に変わった値も、承認した記録の範囲へ絞る）
					const kept = new Set(paradisBotStructuredDefaultAgents(this.host.setting()).filter(agent => consent.includes(agent)));
					await this.host.writeSetting(paradisBotStructuredDefaultOf(kept));
				}
			}
		} finally {
			this.asking = false;
		}
	}
}
