/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisBotStructuredChatDefault } from '../../common/paradisBots.js';
import { IParadisBotStructuredConsentHost, ParadisBotStructuredConsentPrompter, paradisBotStructuredConsentMissing } from '../../common/paradisBotStructuredConsent.js';

suite('Paradis bot structured chat consent', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	/** 窓の偽物。`answers` の順に確かめに答え、`undefined` は答えない（窓を閉じた）。`during` は確かめの間に起きること。 */
	function host(options: { setting: ParadisBotStructuredChatDefault; consent?: string[]; focus?: boolean; answers?: (boolean | undefined)[]; during?: (state: { setting: ParadisBotStructuredChatDefault }) => void; grantFails?: boolean }) {
		const state = { setting: options.setting, consent: [...(options.consent ?? [])], asked: [] as string[][], writes: [] as string[] };
		const answers = [...(options.answers ?? [])];
		const fake: IParadisBotStructuredConsentHost = {
			setting: () => state.setting,
			writeSetting: async value => { state.writes.push(value); state.setting = value; },
			consent: async () => [...state.consent],
			grant: async agents => { if (options.grantFails) { return false; } state.consent.push(...agents); return true; },
			confirm: agents => {
				state.asked.push([...agents]);
				const answer = answers.shift();
				options.during?.(state);
				return answer === undefined ? new Promise<boolean>(() => { }) : Promise.resolve(answer);
			},
			hasFocus: () => options.focus !== false,
		};
		return { state, prompter: new ParadisBotStructuredConsentPrompter(fake) };
	}

	const settle = () => new Promise(resolve => setTimeout(resolve, 0));

	test('同意は記録で持つ: 承認したら記録し、やめたら設定を記録の範囲へ戻す。前面でない窓は聞かない。答えないまま窓を閉じても記録は増えない。確かめの間に広がったら聞き直す', async () => {
		const confirmed = host({ setting: 'both', answers: [true] });
		await confirmed.prompter.check();
		const declined = host({ setting: 'both', consent: ['claude'], answers: [false] });
		await declined.prompter.check();
		const unfocused = host({ setting: 'claude', focus: false });
		await unfocused.prompter.check();
		const closed = host({ setting: 'codex', answers: [undefined] });
		void closed.prompter.check();
		await settle();
		// Claude Code の確かめの間に、同期や別の窓が both に広げた。Claude Code だけ承認し、Codex は改めて聞いて断る
		const widened = host({ setting: 'claude', answers: [true, false], during: state => { state.setting = 'both'; } });
		await widened.prompter.check();
		const grantFails = host({ setting: 'claude', answers: [true], grantFails: true });
		await grantFails.prompter.check();
		assert.deepStrictEqual({
			confirmed: [confirmed.state.asked, confirmed.state.consent, confirmed.state.writes],
			declined: [declined.state.asked, declined.state.consent, declined.state.setting],
			unfocused: [unfocused.state.asked, unfocused.state.consent],
			closed: [closed.state.asked, closed.state.consent, closed.state.setting],
			widened: [widened.state.asked, widened.state.consent, widened.state.setting],
			grantFails: [grantFails.state.consent, grantFails.state.setting],
			missing: [paradisBotStructuredConsentMissing('both', ['codex']), paradisBotStructuredConsentMissing('off', []), paradisBotStructuredConsentMissing('claude', ['claude'])],
		}, {
			confirmed: [[['claude', 'codex']], ['claude', 'codex'], []],
			declined: [[['codex']], ['claude'], 'claude'],
			unfocused: [[], []],
			closed: [[['codex']], [], 'codex'],
			widened: [[['claude'], ['codex']], ['claude'], 'claude'],
			grantFails: [[], 'claude'],
			missing: [['claude'], [], []],
		});
	});
});
