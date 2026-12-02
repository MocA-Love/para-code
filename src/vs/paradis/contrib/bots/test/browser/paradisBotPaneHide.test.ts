/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test names)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorCloseContext } from '../../../../../workbench/common/editor.js';
import { ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { PARADIS_BOT_GREETING_PROMPT, paradisBotFirstPrompt } from '../../common/paradisBotTools.js';
import { paradisBotDraftAfterInput, paradisBotHasDraft, paradisBotOwnerSubmitted, paradisBotPaneHidesOnClose, paradisBotPaneIdleStopAllowed, paradisDisposeBotPane, paradisHideBotPane, paradisIsBotPaneHidden, paradisMarkBotPaneHidden, paradisResetBotPaneHideForTest, paradisShowHiddenBotPane } from '../../browser/paradisBotPaneHide.js';
import { paradisBotOwnerSpokeInput, paradisBotTypeByParaCode } from '../../browser/paradisBotParaCodeInput.js';
import { paradisAddTerminalHiddenOnClose, paradisResetTerminalHiddenOnCloseForTest, paradisTerminalEditorsHideOnClose } from '../../../workspaceSwitch/browser/paradisTerminalHideOnClose.js';

suite('Paradis bot pane hide on close', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		paradisResetBotPaneHideForTest();
		paradisResetTerminalHiddenOnCloseForTest();
	});

	function fakeInstance(instanceId: number): ITerminalInstance & { disposed: Emitter<ITerminalInstance> } {
		const disposed = store.add(new Emitter<ITerminalInstance>());
		return { instanceId, isDisposed: false, onDisposed: disposed.event, disposed } as unknown as ITerminalInstance & { disposed: Emitter<ITerminalInstance> };
	}

	test('閉じるタブが全部 Bot の会話のペインなら確認を出さない。ほかのターミナルが混ざれば出す', () => {
		const bot = fakeInstance(1);
		const other = fakeInstance(2);
		paradisAddTerminalHiddenOnClose(1);
		assert.deepStrictEqual([
			paradisTerminalEditorsHideOnClose([{ terminalInstance: bot }]),
			paradisTerminalEditorsHideOnClose([{ terminalInstance: bot }, { terminalInstance: other }]),
			paradisTerminalEditorsHideOnClose([{ terminalInstance: other }]),
			paradisTerminalEditorsHideOnClose([{}]),
			paradisTerminalEditorsHideOnClose([]),
		], [true, false, false, false, false]);
	});

	test('裏に回したペインは開き直すとエディタへ戻し、終わったペインは控えから消える', async () => {
		const shown = fakeInstance(3);
		const ended = fakeInstance(4);
		paradisMarkBotPaneHidden(shown);
		paradisMarkBotPaneHidden(ended);
		ended.disposed.fire(ended);
		const backgrounds: number[] = [];
		const terminalService = { showBackgroundTerminal: async (instance: ITerminalInstance) => { backgrounds.push(instance.instanceId); } } as Pick<ITerminalService, 'showBackgroundTerminal'>;
		const first = await paradisShowHiddenBotPane(terminalService, shown);
		const second = await paradisShowHiddenBotPane(terminalService, shown);
		assert.deepStrictEqual({ first, second, backgrounds, endedHidden: paradisIsBotPaneHidden(4) }, { first: true, second: false, backgrounds: [3], endedHidden: false });
	});

	test('スマホから起こしたペインは今のスペースのタブにせず裏に回し（エディタのタブへは開かない）、Bot を開けばタブへ戻す。終わったペインは触らない', async () => {
		const woken = fakeInstance(7);
		const ended = { ...fakeInstance(8), isDisposed: true } as ITerminalInstance;
		const calls: string[] = [];
		const terminalService = {
			moveToBackground: (instance: ITerminalInstance) => { calls.push(`background ${instance.instanceId}`); },
			showBackgroundTerminal: async (instance: ITerminalInstance) => { calls.push(`show ${instance.instanceId}`); },
		} as Pick<ITerminalService, 'moveToBackground' | 'showBackgroundTerminal'>;
		const hidden = [paradisHideBotPane(terminalService, woken), paradisHideBotPane(terminalService, ended)];
		const hiddenNow = paradisIsBotPaneHidden(7);
		const shown = await paradisShowHiddenBotPane(terminalService, woken);
		assert.deepStrictEqual({ hidden, hiddenNow, shown, calls }, { hidden: [true, false], hiddenNow: true, shown: true, calls: ['background 7', 'show 7'] });
	});

	test('閉じても止めずに隠すのは、利用者が閉じた Bot の会話のタブだけ（スペースの切り替え・置き換え・終了の途中・ほかのターミナルは触らない）', () => {
		paradisAddTerminalHiddenOnClose(5);
		const bot = { instanceId: 5, isDisposed: false };
		const base = { context: EditorCloseContext.UNKNOWN, shuttingDown: false, switching: false, instance: bot };
		assert.deepStrictEqual([
			paradisBotPaneHidesOnClose(base),
			paradisBotPaneHidesOnClose({ ...base, context: EditorCloseContext.MOVE }),
			paradisBotPaneHidesOnClose({ ...base, context: EditorCloseContext.REPLACE }),
			paradisBotPaneHidesOnClose({ ...base, shuttingDown: true }),
			paradisBotPaneHidesOnClose({ ...base, switching: true }),
			paradisBotPaneHidesOnClose({ ...base, instance: { instanceId: 6, isDisposed: false } }),
			paradisBotPaneHidesOnClose({ ...base, instance: { instanceId: 5, isDisposed: true } }),
		], [true, false, false, false, false, false, false]);
	});

	test('最初の指示: 作った直後は挨拶。眠った会話を続けるときは挨拶しない', () => {
		assert.deepStrictEqual([
			paradisBotFirstPrompt({ greet: true }, false),
			paradisBotFirstPrompt({ greet: true }, true),
			paradisBotFirstPrompt({}, false),
			// 眠った会話の入力欄から話しかけた文は、続けて起こした会話の最初の指示にする（空白だけなら渡さない）
			paradisBotFirstPrompt({ prompt: '今夜は雨降る？' }, true),
			paradisBotFirstPrompt({ prompt: '  ' }, true),
		], [PARADIS_BOT_GREETING_PROMPT, undefined, undefined, '今夜は雨降る？', undefined]);
	});

	test('何もしない 30 分の停止は、見えている・フォーカスがある・打ちかけがある・最近出力のあったペインを止めない。数え始めは見えなくなった時刻と最後の出力の遅い方', () => {
		const idle = 30;
		const quiet = { visible: false, focused: false, draft: false, lastOutputAt: 0, lastHiddenAt: 0 };
		assert.deepStrictEqual([
			paradisBotPaneIdleStopAllowed(quiet, 100, idle),
			paradisBotPaneIdleStopAllowed({ ...quiet, visible: true }, 100, idle),
			paradisBotPaneIdleStopAllowed({ ...quiet, focused: true }, 100, idle),
			paradisBotPaneIdleStopAllowed({ ...quiet, draft: true }, 100, idle),
			paradisBotPaneIdleStopAllowed({ ...quiet, lastOutputAt: 80 }, 100, idle),
			paradisBotPaneIdleStopAllowed({ ...quiet, lastHiddenAt: 80 }, 100, idle),
		], [true, false, false, false, false, false]);
	});

	test('打ちかけ: Esc・矢印・Ctrl+C・フォーカスの知らせだけでは立たない。文字・貼り付けで立ち、Enter・Esc・Ctrl+C で下りる。入力欄を読めればその中身で決める', () => {
		const after = (inputs: readonly string[]) => inputs.reduce(paradisBotDraftAfterInput, false);
		assert.deepStrictEqual({
			esc: after(['\x1b']),
			arrows: after(['\x1b[A', '\x1bOB']),
			ctrlC: after(['\x03']),
			focus: after(['\x1b[I', '\x1b[O']),
			typed: after(['h', 'i']),
			pasted: after(['\x1b[200~long text\x1b[201~']),
			typedThenArrow: after(['h', '\x1b[D']),
			sent: after(['hi', '\r']),
			typedThenEsc: after(['hi', '\x1b']),
			typedThenCtrlC: after(['hi', '\x03']),
			backspaceOnly: after(['\x7f']),
			composer: [paradisBotHasDraft('text', false), paradisBotHasDraft('empty', true), paradisBotHasDraft('unknown', true), paradisBotHasDraft('unknown', false)],
		}, {
			esc: false, arrows: false, ctrlC: false, focus: false, typed: true, pasted: true, typedThenArrow: true,
			sent: false, typedThenEsc: false, typedThenCtrlC: false, backspaceOnly: false,
			composer: [true, false, true, false],
		});
	});
	test('このウィンドウが閉じた Bot のペインは、閉じてから結び付けを外す（終わりの知らせが届かなくても、異常終了した Bot を起こせる）。外せなくても閉じる', async () => {
		const calls: string[] = [];
		const instance = { dispose: () => { calls.push('dispose'); } };
		await paradisDisposeBotPane({ releasePane: async token => { calls.push(`release ${token}`); } }, 'pane-1', instance);
		await paradisDisposeBotPane({ releasePane: async token => { calls.push(`release ${token}`); throw new Error('channel closed'); } }, 'pane-2', instance);
		// トークンが分からないペインは外せない（TerminalExit を待つ）
		await paradisDisposeBotPane({ releasePane: async token => { calls.push(`release ${token}`); } }, undefined, instance);
		assert.deepStrictEqual(calls, ['dispose', 'release pane-1', 'dispose', 'release pane-2', 'dispose']);
	});

	test('利用者の発言の見分け: 文を打った後の Enter、文と改行がまとめて届いたもの。文の無い Enter（許可・選択）は数えない', () => {
		assert.deepStrictEqual([
			paradisBotOwnerSubmitted(true, '\r'),
			paradisBotOwnerSubmitted(false, 'レビューして\r'),
			paradisBotOwnerSubmitted(false, '\x1b[200~長い文\x1b[201~\r'),
			paradisBotOwnerSubmitted(false, '\r'),
			paradisBotOwnerSubmitted(false, '\x1b[B\r'),
			paradisBotOwnerSubmitted(true, 'a'),
		], [true, true, true, false, false, false]);
	});

	test('Para Code が打つ文（伝言・ボードの知らせ・続きの起こし直し・起動の行）の間の入力は利用者の発言に数えない。重なった呼び出しも最後まで印が残る', async () => {
		const seen: boolean[] = [];
		let release!: () => void;
		const second = new Promise<void>(resolve => { release = resolve; });
		const first = paradisBotTypeByParaCode('b1', async () => {
			// 起こすときの文と改行（sendText は onDidInputData に出る）
			seen.push(paradisBotOwnerSpokeInput('b1', false, 'Read your inbox\r'));
			await paradisBotTypeByParaCode('b1', async () => { await second; });
			seen.push(paradisBotOwnerSpokeInput('b1', true, '\r'));
			return 'done';
		});
		// ほかの Bot への利用者の発言は数える
		seen.push(paradisBotOwnerSpokeInput('b2', false, 'hello\r'));
		release();
		const result = await first;
		// 印が外れた後の利用者の発言は数える
		seen.push(paradisBotOwnerSpokeInput('b1', false, 'こんにちは\r'));
		assert.deepStrictEqual({ result, seen }, { result: 'done', seen: [false, true, false, true] });
	});

	test('端末の問い合わせへの応答（OSC・DCS）は打ちかけにしない（その後の Enter だけを発言に数えない）', () => {
		const afterOsc = paradisBotDraftAfterInput(false, '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\');
		const afterDcs = paradisBotDraftAfterInput(false, '\x1bP>|xterm.js(5.5.0)\x1b\\');
		assert.deepStrictEqual([afterOsc, afterDcs, paradisBotOwnerSubmitted(afterOsc, '\r')], [false, false, false]);
	});
});
