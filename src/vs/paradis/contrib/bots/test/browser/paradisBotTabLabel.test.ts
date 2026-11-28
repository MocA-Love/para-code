/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { paradisGetTerminalTabIcon, paradisGetTerminalTabLabel, paradisOnDidChangeTerminalTabIcon } from '../../../workspaceSwitch/browser/paradisTerminalTabIconRegistry.js';
import type { IParadisBotPaneResolver } from '../../browser/paradisBotPage.js';
import { ParadisBotTabLabels, paradisBotTabFaceClasses, paradisBotTabFaceMask } from '../../browser/paradisBotTabLabel.js';
import { IParadisBotSummary, IParadisBotsService } from '../../common/paradisBotsApi.js';

function bot(id: string, name: string, patch: Partial<IParadisBotSummary> = {}): IParadisBotSummary {
	return {
		id, name, folder: 'bot', agent: 'claude', paused: false, pinned: false, faceColor: 'blue', faceShape: 'drop', createdAt: 1, updatedAt: 1,
		needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'working', lastActivityAt: 1,
		...patch,
	};
}

suite('Paradis bot tab label', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const settle = () => new Promise(resolve => setTimeout(resolve, 0));

	test('Bot のペインのタブはいつも Bot の名前と顔（横の小さい文字は出さない）。ほかのターミナルは触らない。名前を変えたら描き直し、外したら upstream の表示へ戻す', async () => {
		const disposables = store.add(new DisposableStore());
		const instantiation = disposables.add(new TestInstantiationService());
		const bots = [bot('release', 'リリース係')];
		const botsChanged = disposables.add(new Emitter<void>());
		instantiation.stub(IParadisBotsService, {
			get snapshot() { return { revision: 1, readOnly: false, bots }; },
			onDidChange: botsChanged.event,
		} as Partial<IParadisBotsService> as IParadisBotsService);
		instantiation.stub(ITerminalService, {
			instances: [{ instanceId: 1, isDisposed: false }, { instanceId: 2, isDisposed: false }],
			onDidCreateInstance: Event.None,
			onDidDisposeInstance: Event.None,
		} as unknown as ITerminalService);
		const resolver: IParadisBotPaneResolver = { onDidChange: Event.None, botFor: async instanceId => instanceId === 1 ? 'release' : undefined };
		const fired: number[] = [];
		disposables.add(paradisOnDidChangeTerminalTabIcon(instanceId => fired.push(instanceId)));
		const labels = instantiation.createInstance(ParadisBotTabLabels, resolver);
		await settle();
		const shown = { bot: paradisGetTerminalTabLabel({ instanceId: 1 }), icon: paradisGetTerminalTabIcon({ instanceId: 1 })?.extraClasses, other: paradisGetTerminalTabLabel({ instanceId: 2 }) };
		const firstFired = [...fired];
		// 名前を変えた・関係のない変化（作業中 → 待機）
		bots[0] = { ...bots[0], name: '見張り番', activity: 'idle' };
		botsChanged.fire();
		bots[0] = { ...bots[0], halt: { kind: 'exited' } };
		botsChanged.fire();
		const renamed = paradisGetTerminalTabLabel({ instanceId: 1 })?.name;
		const renameFired = fired.slice(firstFired.length);
		labels.dispose();
		assert.deepStrictEqual({ shown, firstFired, renamed, renameFired, afterDispose: paradisGetTerminalTabLabel({ instanceId: 1 }), disposeFired: fired.slice(firstFired.length + renameFired.length) }, {
			shown: {
				bot: { name: 'リリース係', description: '', icon: { id: 'comment-discussion' }, extraClasses: ['paradis-bot-tab-face', 'paradis-bot-tab-face-drop', 'paradis-bot-tab-face-color-blue'] },
				icon: ['paradis-bot-tab-face', 'paradis-bot-tab-face-drop', 'paradis-bot-tab-face-color-blue'],
				other: undefined,
			},
			firstFired: [1],
			renamed: '見張り番',
			renameFired: [1],
			afterDispose: undefined,
			disposeFired: [1],
		});
	});

	test('眠った会話のタブの顔は目を閉じ、形の mask は体を塗って目を抜く', () => {
		const open = paradisBotTabFaceMask('hex', false);
		const closed = paradisBotTabFaceMask('hex', true);
		assert.deepStrictEqual({
			classes: paradisBotTabFaceClasses({ faceShape: 'penta', faceColor: 'pink' }, true),
			open: [open.includes('<polygon points=\'50,12 86,31 86,69 50,88 14,69 14,31\''), open.includes('<ellipse'), open.includes('mask=\'url(#e)\'')],
			closed: [closed.includes('<ellipse'), closed.includes('<path d=\'M27 47')],
		}, {
			classes: ['paradis-bot-tab-face', 'paradis-bot-tab-face-penta-sleep', 'paradis-bot-tab-face-color-pink'],
			open: [true, true, true],
			closed: [false, true],
		});
	});
});
