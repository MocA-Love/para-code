/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// Bot のタブの名前と顔。Bot のペインのエディタのタブ（会話の表示・ターミナルの表示のどちらでも）と眠った会話のタブを、いつも
// Bot の名前と顔にする。
//
// 名前は `instance.title` を変えず、タブの表示だけで差し替える（paradisTerminalTabIconRegistry.ts の Bot の枠）。タイトルの
// 雛形（titleTemplate）では足りない: terminalInstance.ts の TerminalLabelComputer.refreshLabel の PARA-PATCH が、エージェントが
// 動いている間は雛形よりエージェントのタイトル（`${sequence}`）を先に立てる。固定の名前（`shellLaunchConfig.name`・rename）に
// すると OSC のタイトルの購読が止まる。`instance.title` 自体を Bot の名前にすると、タイトルを読む機能（再開の帯の Codex の
// 会話の番号・エージェントの見分け）が壊れる。
//
// 顔は codicon の ::before を Bot の顔の形の mask で描き替える（エージェントのロゴと同じやり方）。形の mask は顔の部品
// （paradisBotFace.ts）の形から実行時に作り、色は media/paradisBotTabFace.css がテーマの色から決める。

import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { IParadisTerminalTabLabel, paradisRegisterTerminalTabLabelProvider } from '../../workspaceSwitch/browser/paradisTerminalTabIconRegistry.js';
import { IParadisBotsService, IParadisBotSummary } from '../common/paradisBotsApi.js';
import { PARADIS_BOT_FACE_SHAPES, ParadisBotFaceShape } from '../common/paradisBots.js';
import { PARADIS_BOT_FACE_BODIES } from './paradisBotFace.js';
import type { IParadisBotPaneResolver } from './paradisBotPage.js';
import './media/paradisBotTabFace.css';

/** タブの顔の土台の codicon（::before を顔に描き替えるので、どの字でもよい）。 */
export const PARADIS_BOT_TAB_FACE_ICON: ThemeIcon = Codicon.commentDiscussion;

/** タブのラベルに足す、顔の形・目・色のクラス。眠っている会話は閉じた目にする。 */
export function paradisBotTabFaceClasses(bot: Pick<IParadisBotSummary, 'faceShape' | 'faceColor'>, sleeping: boolean): string[] {
	return ['paradis-bot-tab-face', `paradis-bot-tab-face-${bot.faceShape}${sleeping ? '-sleep' : ''}`, `paradis-bot-tab-face-color-${bot.faceColor}`];
}

/** Bot のペインのタブの表示（名前は Bot の名前、横の小さい文字は出さない、アイコンは顔）。 */
export function paradisBotTabLabel(bot: Pick<IParadisBotSummary, 'name' | 'faceShape' | 'faceColor'>): IParadisTerminalTabLabel {
	return { name: bot.name, description: '', icon: PARADIS_BOT_TAB_FACE_ICON, extraClasses: paradisBotTabFaceClasses(bot, false) };
}

/**
 * 顔の形の mask（体を塗り、目を抜く）。16px のタブで目が潰れないよう、目は見出しの顔より大きく描く。mask の画像は透明度で
 * 効くので、体を不透明に塗り、目は SVG の mask（明るさ）で抜く。
 */
export function paradisBotTabFaceMask(shape: ParadisBotFaceShape, sleeping: boolean): string {
	const body = PARADIS_BOT_FACE_BODIES[shape];
	const attributes = Object.entries(body.attributes).map(([name, value]) => `${name}='${value}'`).join(' ');
	const eyes = sleeping
		? `<path d='M27 47Q36 58 45 47M55 45Q64 56 73 45' fill='none' stroke='black' stroke-width='9' stroke-linecap='round'/>`
		: `<ellipse cx='36' cy='48' rx='8' ry='12' fill='black'/><ellipse cx='64' cy='46' rx='8' ry='12' fill='black'/>`;
	return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><defs><mask id='e' maskUnits='userSpaceOnUse' x='0' y='0' width='100' height='100'><rect width='100' height='100' fill='white'/>${eyes}</mask></defs><g mask='url(#e)'><${body.tag} ${attributes} fill='black' stroke='black' stroke-linejoin='round'/></g></svg>`;
}

/** 形ごとの mask の規則（ラベルの ::before に当てる。土台の規則は media/paradisBotTabFace.css）。 */
function faceMaskRules(): string {
	const rules: string[] = [];
	for (const shape of PARADIS_BOT_FACE_SHAPES) {
		for (const sleeping of [false, true]) {
			const url = `url("data:image/svg+xml,${encodeURIComponent(paradisBotTabFaceMask(shape, sleeping))}")`;
			rules.push(`.monaco-workbench.file-icons-enabled .monaco-icon-label.paradis-bot-tab-face.paradis-bot-tab-face-${shape}${sleeping ? '-sleep' : ''}[class*='codicon-']::before { -webkit-mask-image: ${url}; mask-image: ${url}; }`);
		}
	}
	return rules.join('\n');
}

/**
 * Bot のペインのタブの名前と顔の提供元。どのターミナルが Bot のペインかは Bot のページと同じ照らし方（ペインのトークンの
 * ハッシュ。非同期）で引き、タブの描画（同期）のために instanceId → Bot の対応を持つ。Bot の増減・ペインの起動と終了・
 * 名前と顔の変更で引き直し、表示が変わったタブだけ描き直させる。
 */
export class ParadisBotTabLabels extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<number>());
	/** instanceId → Bot の id。 */
	private readonly panes = new Map<number, string>();
	/** instanceId → 最後に出した表示の印（変わったときだけ描き直させる）。 */
	private readonly shown = new Map<number, string>();
	private seq = 0;

	constructor(
		private readonly resolver: IParadisBotPaneResolver,
		@IParadisBotsService private readonly botsService: IParadisBotsService,
		@ITerminalService private readonly terminalService: ITerminalService,
	) {
		super();
		const styles = this._register(new DisposableStore());
		// 中身は追加する前に入れる（補助ウィンドウへの複製は追加した時点の内容で作られる）
		createStyleSheet(undefined, style => style.textContent = faceMaskRules(), styles);
		this._register(paradisRegisterTerminalTabLabelProvider({
			onDidChange: this._onDidChange.event,
			getTabLabel: instance => this.labelOf(instance.instanceId),
		}));
		this._register(this.resolver.onDidChange(() => void this.refresh()));
		this._register(this.botsService.onDidChange(() => this.fireChanged()));
		this._register(this.terminalService.onDidCreateInstance(() => void this.refresh()));
		this._register(this.terminalService.onDidDisposeInstance(instance => {
			this.panes.delete(instance.instanceId);
			this.shown.delete(instance.instanceId);
		}));
		void this.refresh();
	}

	private labelOf(instanceId: number): IParadisTerminalTabLabel | undefined {
		const botId = this.panes.get(instanceId);
		const bot = botId !== undefined ? this.botsService.snapshot.bots.find(candidate => candidate.id === botId) : undefined;
		return bot !== undefined ? paradisBotTabLabel(bot) : undefined;
	}

	/** どのターミナルが Bot のペインかを引き直す（古い引き直しの結果で上書きしない）。 */
	async refresh(): Promise<void> {
		const seq = ++this.seq;
		const instances = this.terminalService.instances.filter(instance => !instance.isDisposed);
		const found = await Promise.all(instances.map(instance => this.resolver.botFor(instance.instanceId).catch(() => undefined)));
		if (seq !== this.seq || this._store.isDisposed) {
			return;
		}
		this.panes.clear();
		instances.forEach((instance, index) => {
			const botId = found[index];
			if (botId !== undefined) {
				this.panes.set(instance.instanceId, botId);
			}
		});
		this.fireChanged();
	}

	/** 表示が変わったタブ（Bot のペインになった・でなくなった・名前と顔が変わった）だけ描き直させる。 */
	private fireChanged(): void {
		const ids = new Set([...this.panes.keys(), ...this.shown.keys()]);
		for (const instanceId of ids) {
			const label = this.labelOf(instanceId);
			const key = label !== undefined ? JSON.stringify([label.name, label.extraClasses]) : undefined;
			if (key === this.shown.get(instanceId)) {
				continue;
			}
			if (key === undefined) {
				this.shown.delete(instanceId);
			} else {
				this.shown.set(instanceId, key);
			}
			this._onDidChange.fire(instanceId);
		}
	}

	override dispose(): void {
		// 設定をオフにした: 開いているタブを upstream の名前とアイコンへ戻す（枠を外す前に知らせる）
		this.seq++;
		this.panes.clear();
		this.fireChanged();
		super.dispose();
	}
}
