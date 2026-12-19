/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 外の接続先の登録（`para auth login`）の確認のダイアログ。設計書（mock/cli-external/cli-external-design.html）の 6 章の
// モックどおりに、名前・起動元の鎖・確認コード・範囲・期限を出す。許可は Touch ID で受ける。Touch ID が使えない Mac では、
// 確認コードをダイアログに出さず、ターミナルに出ているコードを打ち込んでもらう（ターミナルの前に人が居ることを確かめる）。
//
// 部品は UI キット（paradisModal・paradisSelect・paradisSwitch・paradisButton・paradisBadges）だけで組む。幕の印
// （paradis-modal-backdrop）は overlayManager.ts の一覧に登録済みなので、内蔵ブラウザの裏に隠れない。

import * as dom from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { createParadisChip } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisInputField } from '../../../browser/paradisInputField.js';
import { PARADIS_MODAL_BODY_CLASS, PARADIS_MODAL_FOOT_CLASS, paradisModalClasses, ParadisModalSize, renderParadisModalHead } from '../../../browser/paradisModal.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { ParadisModalFocus } from '../../paradisSettings/browser/paradisModalFocus.js';
import { IParadisCliPairingAnswer, IParadisCliPairingPrompt, ParadisCliClientTier, paradisCliPairingCodeMatches } from '../../agentBrowser/common/paradisCliClientProtocol.js';
import './media/paradisCliPairing.css';

const $ = dom.$;

export interface IParadisCliPairingDialogServices {
	readonly contextViewService: IContextViewService;
	readonly configurationService: IConfigurationService;
	/** Touch ID を使えるか。 */
	readonly canPromptTouchId: boolean;
	/** Touch ID を求める。許可なら true。 */
	readonly promptTouchId: (reason: string) => Promise<boolean>;
}

export interface IParadisCliPairingDialog {
	readonly answer: Promise<IParadisCliPairingAnswer>;
	/** 外から畳む（時間切れ・CLI が切れた）。答えは「断る」。 */
	close(): void;
}

export function paradisShowCliPairingDialog(container: HTMLElement, prompt: IParadisCliPairingPrompt, services: IParadisCliPairingDialogServices): IParadisCliPairingDialog {
	let finish: (answer: IParadisCliPairingAnswer) => void = () => { };
	const answer = new Promise<IParadisCliPairingAnswer>(resolve => {
		const store = new DisposableStore();
		let settled = false;
		finish = value => {
			if (settled) {
				return;
			}
			settled = true;
			backdrop.remove();
			store.dispose();
			resolve(value);
		};
		// 起動元を読めなかった要求も、エージェントとして扱う（人の既定の広い範囲を出さない）
		const agent = prompt.agent !== undefined || prompt.ancestryUnknown === true;
		const backdrop = $('.para-cli-pair-backdrop.paradis-modal-backdrop');
		const modal = dom.append(backdrop, $('.para-cli-pair-modal'));
		modal.classList.add(...paradisModalClasses(ParadisModalSize.Small));
		modal.setAttribute('role', 'alertdialog');
		modal.setAttribute('aria-modal', 'true');
		modal.tabIndex = -1;
		const title = renderParadisModalHead(modal, agent
			? localize('paradis.cliPairing.titleAgent', "外のエージェントからの接続を許可しますか")
			: localize('paradis.cliPairing.title', "外のターミナルからの接続を許可しますか")).title;
		title.id = `para-cli-pair-title-${prompt.requestId}`;
		modal.setAttribute('aria-labelledby', title.id);
		const body = dom.append(modal, $(`.${PARADIS_MODAL_BODY_CLASS}.para-cli-pair-body`));

		if (agent) {
			const warn = dom.append(body, $('.para-cli-pair-warn'));
			warn.textContent = prompt.agent !== undefined
				? localize('paradis.cliPairing.agentWarning', "この要求は {0} の中から出ています。あなたが頼んだ作業でなければ拒否してください。許可すると、このエージェントはコマンドの実行など人だけの操作を除いて Para Code を使えます。", prompt.agent)
				: localize('paradis.cliPairing.unknownWarning', "この要求を出したプロセスを確かめられませんでした。エージェントからの要求として扱います。あなたが打った覚えが無ければ拒否してください。");
		} else {
			dom.append(body, $('p.para-cli-pair-lead')).textContent = localize('paradis.cliPairing.lead', "Para Code の外のターミナルが、para コマンドでこのウィンドウを使えるように頼んでいます。");
		}

		const kv = dom.append(body, $('.para-cli-pair-kv'));
		const row = (label: string) => {
			dom.append(kv, $('.para-cli-pair-k')).textContent = label;
			return dom.append(kv, $('.para-cli-pair-v'));
		};
		row(localize('paradis.cliPairing.name', "名前")).textContent = prompt.name;
		const origin = row(localize('paradis.cliPairing.origin', "起動元"));
		dom.append(origin, $('span.para-cli-pair-mono')).textContent = prompt.ancestry.length > 0 ? prompt.ancestry.join(' ← ') : localize('paradis.cliPairing.originUnknown', "読めませんでした");
		createParadisChip(origin, agent ? localize('paradis.cliPairing.chipAgent', "エージェント") : localize('paradis.cliPairing.chipPerson', "人"), agent ? 'warning' : 'info');
		row(localize('paradis.cliPairing.place', "場所")).textContent = prompt.ssh
			? localize('paradis.cliPairing.placeSsh', "SSH でこの Mac に入った中から")
			: localize('paradis.cliPairing.placeLocal', "この Mac（SSH ではない）");

		// Touch ID が使えればコードを見比べてもらう。使えなければ、ターミナルのコードを打ち込んでもらう
		const codeBox = dom.append(body, $('.para-cli-pair-code'));
		let typedCode: ParadisInputField | undefined;
		if (services.canPromptTouchId) {
			dom.append(codeBox, $('.para-cli-pair-code-value')).textContent = prompt.code;
			dom.append(codeBox, $('.para-cli-pair-code-note')).textContent = agent
				? localize('paradis.cliPairing.codeNoteAgent', "エージェントの出力に同じコードが出ているか確かめてください。")
				: localize('paradis.cliPairing.codeNote', "ターミナルに出ているコードと同じか確かめてください。違うときや、自分で打った覚えが無いときは拒否してください。");
		} else {
			const field = dom.append(codeBox, $('.para-cli-pair-code-input'));
			typedCode = store.add(new ParadisInputField(field, { ariaLabel: localize('paradis.cliPairing.typeCode', "ターミナルに出ているコード"), placeholder: 'XXX-XXX' }));
			dom.append(codeBox, $('.para-cli-pair-code-note')).textContent = localize('paradis.cliPairing.typeCodeNote', "この Mac では Touch ID を使えないので、ターミナルに出ている確認コードを打ち込んでください。");
		}

		const fields = dom.append(body, $('.para-cli-pair-fields'));
		const fieldRow = (label: string, description?: string) => {
			const line = dom.append(fields, $('.psd-row'));
			const main = dom.append(line, $('.psd-row-main'));
			dom.append(main, $('.psd-row-label')).textContent = label;
			if (description) {
				dom.append(main, $('.psd-row-desc')).textContent = description;
			}
			return line;
		};
		const tierOptions = agent
			? [
				{ value: 'read', label: localize('paradis.cliPairing.tierRead', "読むだけ") },
				{ value: 'act', label: localize('paradis.cliPairing.tierAct', "操作") },
				{ value: 'delegate', label: localize('paradis.cliPairing.tierDelegate', "操作＋エージェントに頼む") },
			]
			: [
				{ value: 'act', label: localize('paradis.cliPairing.tierAct', "操作") },
				{ value: 'delegate', label: localize('paradis.cliPairing.tierDelegate', "操作＋エージェントに頼む") },
				{ value: 'read', label: localize('paradis.cliPairing.tierRead', "読むだけ") },
			];
		const tierRow = fieldRow(localize('paradis.cliPairing.tier', "できること"), agent
			? localize('paradis.cliPairing.tierDescAgent', "人だけの操作は許せません。「エージェントに頼む」を選ぶと、起動したエージェントがあなたの権限モードでコマンドを打てます。")
			: localize('paradis.cliPairing.tierDesc', "読むだけ・操作（スペースを作る）・エージェントに頼む（起動と指示）。エージェントを起動するたびに Touch ID で確かめます。起動したエージェントは、あなたの既定の権限モードでコマンドを打てます。"));
		// コードの打ち込みで許可するときは読むだけに固定する（打ち込みは人の証として弱い）
		const tier = services.canPromptTouchId ? store.add(new ParadisSelect(tierRow, services.contextViewService, services.configurationService, tierOptions, tierOptions[0].value, { ariaLabel: localize('paradis.cliPairing.tier', "できること") })) : undefined;
		if (!tier) {
			dom.append(tierRow, $('span.para-cli-pair-fixed')).textContent = localize('paradis.cliPairing.tierRead', "読むだけ");
		}
		const spacesRow = fieldRow(localize('paradis.cliPairing.spaces', "スペース"));
		dom.append(spacesRow, $('span.para-cli-pair-fixed')).textContent = localize('paradis.cliPairing.spacesWindow', "このウィンドウのすべて");
		const browserRow = fieldRow(localize('paradis.cliPairing.browser', "内蔵ブラウザ"), localize('paradis.cliPairing.browserDesc', "自分で開いたタブだけ。共有したタブには触れません。"));
		const browser = store.add(new ParadisSwitch(browserRow, { checked: !agent, ariaLabel: localize('paradis.cliPairing.browser', "内蔵ブラウザ") }));
		const dayOptions = agent
			? [{ value: '1', label: localize('paradis.cliPairing.day1', "1 日") }, { value: '7', label: localize('paradis.cliPairing.day7', "7 日") }]
			: [{ value: '7', label: localize('paradis.cliPairing.day7', "7 日") }, { value: '1', label: localize('paradis.cliPairing.day1', "1 日") }, { value: '30', label: localize('paradis.cliPairing.day30', "30 日") }];
		const daysRow = fieldRow(localize('paradis.cliPairing.expiry', "期限"), agent ? undefined : localize('paradis.cliPairing.expiryDesc', "使うたびに延び、最長 90 日"));
		const days = store.add(new ParadisSelect(daysRow, services.contextViewService, services.configurationService, dayOptions, dayOptions[0].value, { ariaLabel: localize('paradis.cliPairing.expiry', "期限") }));

		dom.append(body, $('.para-cli-pair-note')).textContent = localize('paradis.cliPairing.note', "コマンドの実行（シェルへの Enter）と変更ごとのスペースの削除は、この後もその都度確かめます。ただし、ここから起動したエージェントは、あなたの既定の権限モードでコマンドを打てます。");

		const foot = dom.append(modal, $(`.${PARADIS_MODAL_FOOT_CLASS}.para-cli-pair-foot`));
		const timer = dom.append(foot, $('span.para-cli-pair-timer'));
		const deadline = Date.now() + prompt.timeoutMs;
		const tick = () => {
			const seconds = Math.max(0, Math.round((deadline - Date.now()) / 1000));
			if (seconds === 0) {
				// 時間切れ（shared process も断ったものとして扱う）
				finish({ approved: false });
				return;
			}
			timer.textContent = localize('paradis.cliPairing.timer', "あと {0} 分 {1} 秒で取り消されます", Math.floor(seconds / 60), seconds % 60);
		};
		tick();
		const targetWindow = dom.getWindow(container);
		const interval = targetWindow.setInterval(tick, 1000);
		store.add({ dispose: () => targetWindow.clearInterval(interval) });
		const error = dom.append(foot, $('span.para-cli-pair-error'));
		const deny = store.add(new ParadisButton(foot, { kind: 'secondary', label: localize('paradis.cliPairing.deny', "拒否") }));
		const allow = store.add(new ParadisButton(foot, {
			kind: 'primary',
			label: !services.canPromptTouchId
				? localize('paradis.cliPairing.allowCode', "許可")
				: agent ? localize('paradis.cliPairing.allowAgent', "エージェントとして許可") : localize('paradis.cliPairing.allowTouchId', "Touch ID で許可"),
		}));
		store.add(deny.onDidClick(() => finish({ approved: false })));
		let confirming = false;
		store.add(allow.onDidClick(async () => {
			if (confirming) {
				return;
			}
			error.textContent = '';
			if (typedCode && !paradisCliPairingCodeMatches(typedCode.value, prompt.code)) {
				error.textContent = localize('paradis.cliPairing.codeMismatch', "コードが違います。");
				return;
			}
			confirming = true;
			try {
				const confirmedBy = services.canPromptTouchId ? 'touchid' : 'code';
				if (services.canPromptTouchId && !await services.promptTouchId(localize('paradis.cliPairing.touchIdReason', "「{0}」が Para Code を使えるようにする", prompt.name))) {
					error.textContent = localize('paradis.cliPairing.touchIdFailed', "Touch ID で確かめられませんでした。");
					return;
				}
				finish({
					approved: true,
					kind: agent ? 'agent' : 'person',
					tier: (tier?.value ?? 'read') as ParadisCliClientTier,
					spaces: 'window',
					browser: browser.checked,
					days: Number(days.value),
					confirmedBy,
				});
			} finally {
				confirming = false;
			}
		}));

		container.appendChild(backdrop);
		store.add(new ParadisModalFocus({
			backdrop,
			modal,
			onEscape: () => finish({ approved: false }),
			close: () => finish({ approved: false }),
		}));
		// 許可の方に初めからフォーカスを置かない（Enter で許可させない）
		deny.focus();
	});
	return { answer, close: () => finish({ approved: false }) };
}
