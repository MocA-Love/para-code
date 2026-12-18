/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 「設定 (Para Code)」の「Rex 連携」の節のうち、行の形に収まらない部分（Rex サーバーの様子と、許可する端末の表）。
 * 連携のオン・オフの行は、ほかの設定と同じ行（paradisSettingsDialog.ts の ROWS）で描く。
 */

import './media/paradisRexSettings.css';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ISharedProcessService } from '../../../../platform/ipc/electron-browser/services.js';
import { createParadisChip, ParadisChipTone } from '../../../browser/paradisBadges.js';
import { ParadisButton } from '../../../browser/paradisButton.js';
import { ParadisSelect } from '../../../browser/paradisSelect.js';
import { ParadisSwitch } from '../../../browser/paradisSwitch.js';
import { IParadisMobileDeviceStatus, IParadisMobileRelayService, PARADIS_MOBILE_RELAY_CHANNEL } from '../../mobileRelay/common/paradisMobileRelay.js';
import { IParadisRexServerStatus, PARADIS_REX_DEVICES_SETTING, PARADIS_REX_ENABLED_SETTING, paradisRexAccessFor, paradisRexWithDeviceAccess } from '../common/paradisRexModel.js';
import type { ParadisRexAccess } from '../common/paradisRexProtocol.js';

const $ = dom.$;

// allow-any-unicode-next-line
const STR_SERVER = localize('paradis.rex.settings.server', "Rex サーバー");
// allow-any-unicode-next-line
const STR_STATE = localize('paradis.rex.settings.state', "状態");
// allow-any-unicode-next-line
const STR_CHECK = localize('paradis.rex.settings.check', "確かめる");
// allow-any-unicode-next-line
const STR_DEVICES = localize('paradis.rex.settings.devices', "許可する端末");
// allow-any-unicode-next-line
const STR_DEVICES_DESC = localize('paradis.rex.settings.devicesDesc', "オンにした端末にだけ Rex を見せます。新しくペアリングした端末は、ここでオンにするまで Rex を見られません。端末のペアリングと解除は「モバイル連携」で行います。");
// allow-any-unicode-next-line
const STR_NO_DEVICES = localize('paradis.rex.settings.noDevices', "ペアリングした端末はまだありません。「モバイル連携」で端末をペアリングすると、ここに出ます。");
// allow-any-unicode-next-line
const STR_COL_DEVICE = localize('paradis.rex.settings.colDevice', "端末");
// allow-any-unicode-next-line
const STR_COL_PRESENCE = localize('paradis.rex.settings.colPresence', "状態");
const STR_COL_REX = localize('paradis.rex.settings.colRex', "Rex");
// allow-any-unicode-next-line
const STR_COL_ACCESS = localize('paradis.rex.settings.colAccess', "できること");
// allow-any-unicode-next-line
const STR_ONLINE = localize('paradis.rex.settings.online', "オンライン");
// allow-any-unicode-next-line
const STR_OFFLINE = localize('paradis.rex.settings.offline', "オフライン");
// allow-any-unicode-next-line
const STR_ACCESS_INPUT = localize('paradis.rex.settings.accessInput', "見る・入力する");
// allow-any-unicode-next-line
const STR_ACCESS_VIEW = localize('paradis.rex.settings.accessView', "見るだけ");

/** 状態の札と説明。 */
function describeStatus(status: IParadisRexServerStatus, enabled: boolean): { readonly chip: string; readonly tone: ParadisChipTone; readonly description: string; readonly warning?: string } {
	if (!enabled || status.state === 'off') {
		// allow-any-unicode-next-line
		return { chip: localize('paradis.rex.settings.chipUnchecked', "確かめていません"), tone: 'neutral', description: localize('paradis.rex.settings.descOff', "連携がオフの間は Rex に問い合わせません。") };
	}
	switch (status.state) {
		case 'running': {
			const parts: string[] = [];
			if (status.version !== undefined) {
				parts.push(`Rex ${status.version}`);
			}
			if (status.sessions !== undefined) {
				// allow-any-unicode-next-line
				parts.push(localize('paradis.rex.settings.sessions', "セッション {0}", status.sessions));
			}
			if (status.panes !== undefined) {
				// allow-any-unicode-next-line
				parts.push(localize('paradis.rex.settings.panes', "ペイン {0}", status.panes));
			}
			// allow-any-unicode-next-line
			return { chip: localize('paradis.rex.settings.chipRunning', "動いています"), tone: 'success', description: parts.join(' · ') };
		}
		case 'not-running':
			// allow-any-unicode-next-line
			return { chip: localize('paradis.rex.settings.chipMissing', "見つかりません"), tone: 'warning', description: localize('paradis.rex.settings.descMissing', "この Mac で Rex のサーバーに届きません。Rex を起動してから「確かめる」を押してください。Para Code から Rex は起動しません。") };
		case 'outdated':
			return {
				// allow-any-unicode-next-line
				chip: localize('paradis.rex.settings.chipOutdated', "版が古い"), tone: 'danger',
				// allow-any-unicode-next-line
				description: localize('paradis.rex.settings.descOutdated', "この Rex の版では、画面の配信に使う API がありません。Rex {0} 以降が必要です。", status.minVersion ?? '1.0.1'),
				// allow-any-unicode-next-line
				warning: localize('paradis.rex.settings.warnOutdated', "Rex を更新するまで、モバイルには「Rex を更新してください」と出します。"),
			};
		case 'error':
			// allow-any-unicode-next-line
			return { chip: localize('paradis.rex.settings.chipError', "つながりません"), tone: 'danger', description: localize('paradis.rex.settings.descError', "Rex のサーバーとのやりとりに失敗しました。もう一度「確かめる」を押してください。") };
		default:
			// allow-any-unicode-next-line
			return { chip: localize('paradis.rex.settings.chipUnknown', "確かめていません"), tone: 'neutral', description: localize('paradis.rex.settings.descUnknown', "「確かめる」を押すと、この Mac の Rex に問い合わせます。") };
	}
}

/** 端末の表示名（PC で付けた別名があればそれ）。 */
function deviceName(device: IParadisMobileDeviceStatus): string {
	return device.alias ?? device.name;
}

export class ParadisRexSettingsPanel extends Disposable {
	private readonly service: IParadisMobileRelayService;
	private readonly statusRow: HTMLElement;
	private readonly statusLabel: HTMLElement;
	private readonly statusDesc: HTMLElement;
	private readonly statusWarning: HTMLElement;
	private readonly checkButton: ParadisButton;
	private readonly tableHost: HTMLElement;
	private readonly tableStore = this._register(new DisposableStore());
	private status: IParadisRexServerStatus = { state: 'unknown' };
	private devices: readonly IParadisMobileDeviceStatus[] = [];
	private checking = false;

	constructor(
		section: HTMLElement,
		@ISharedProcessService sharedProcessService: ISharedProcessService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.service = ProxyChannel.toService<IParadisMobileRelayService>(sharedProcessService.getChannel(PARADIS_MOBILE_RELAY_CHANNEL));
		const root = dom.append(section, $('.paradis-rex-settings'));

		dom.append(root, $('h4.psd-group-head')).textContent = STR_SERVER;
		this.statusRow = dom.append(root, $('.psd-row'));
		const main = dom.append(this.statusRow, $('.psd-row-main'));
		this.statusLabel = dom.append(main, $('.psd-row-label'));
		this.statusDesc = dom.append(main, $('.psd-row-desc'));
		this.statusWarning = dom.append(main, $('.psd-row-warning.hidden'));
		this.checkButton = this._register(new ParadisButton(this.statusRow, { kind: 'secondary', small: true, icon: Codicon.refresh, label: STR_CHECK, ariaLabel: STR_CHECK }));
		this._register(this.checkButton.onDidClick(() => void this.check()));

		dom.append(root, $('h4.psd-group-head')).textContent = STR_DEVICES;
		dom.append(root, $('.psd-row-desc.paradis-rex-devices-desc')).textContent = STR_DEVICES_DESC;
		this.tableHost = dom.append(root, $('.paradis-rex-devices'));

		this._register(this.service.onDidChangeRexStatus(status => {
			this.status = status;
			this.renderStatus();
		}));
		this._register(this.service.onDidChangeStatus(status => {
			this.devices = status.pairedMobiles ?? [];
			this.renderTable();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(PARADIS_REX_ENABLED_SETTING) || e.affectsConfiguration(PARADIS_REX_DEVICES_SETTING)) {
				this.renderStatus();
				this.renderTable();
			}
		}));
		this.renderStatus();
		this.renderTable();
		void this.load();
	}

	private get enabled(): boolean {
		return this.configurationService.getValue<unknown>(PARADIS_REX_ENABLED_SETTING) === true;
	}

	private async load(): Promise<void> {
		const [status, mobile] = await Promise.all([
			this.service.getRexStatus().catch(() => undefined),
			this.service.getStatus().catch(() => undefined),
		]);
		if (this._store.isDisposed) {
			return;
		}
		if (status !== undefined) {
			this.status = status;
		}
		this.devices = mobile?.pairedMobiles ?? [];
		this.renderStatus();
		this.renderTable();
	}

	private async check(): Promise<void> {
		if (this.checking) {
			return;
		}
		this.checking = true;
		this.checkButton.enabled = false;
		try {
			this.status = await this.service.probeRex();
		} catch {
			this.status = { state: 'error' };
		} finally {
			this.checking = false;
			if (!this._store.isDisposed) {
				this.checkButton.enabled = this.enabled;
				this.renderStatus();
			}
		}
	}

	private renderStatus(): void {
		const enabled = this.enabled;
		const view = describeStatus(this.status, enabled);
		dom.clearNode(this.statusLabel);
		dom.append(this.statusLabel, $('span')).textContent = STR_STATE;
		createParadisChip(this.statusLabel, view.chip, view.tone);
		this.statusDesc.textContent = view.description;
		this.statusWarning.classList.toggle('hidden', view.warning === undefined);
		dom.clearNode(this.statusWarning);
		if (view.warning !== undefined) {
			dom.append(this.statusWarning, $(ThemeIcon.asCSSSelector(Codicon.warning)));
			dom.append(this.statusWarning, $('span')).textContent = view.warning;
		}
		this.checkButton.enabled = enabled && !this.checking;
	}

	private renderTable(): void {
		this.tableStore.clear();
		dom.clearNode(this.tableHost);
		const enabled = this.enabled;
		this.tableHost.classList.toggle('dimmed', !enabled);
		if (this.devices.length === 0) {
			dom.append(this.tableHost, $('.psd-row-desc.paradis-rex-devices-empty')).textContent = STR_NO_DEVICES;
			return;
		}
		const settings = { enabled: this.configurationService.getValue<unknown>(PARADIS_REX_ENABLED_SETTING), devices: this.configurationService.getValue<unknown>(PARADIS_REX_DEVICES_SETTING) };
		const table = dom.append(this.tableHost, $('table.paradis-rex-table'));
		const headRow = dom.append(dom.append(table, $('thead')), $('tr'));
		dom.append(headRow, $('th.device')).textContent = STR_COL_DEVICE;
		dom.append(headRow, $('th.presence')).textContent = STR_COL_PRESENCE;
		dom.append(headRow, $('th.rex')).textContent = STR_COL_REX;
		dom.append(headRow, $('th.access')).textContent = STR_COL_ACCESS;
		const body = dom.append(table, $('tbody'));
		for (const device of this.devices) {
			const access = paradisRexAccessFor(true, settings.devices, device.mobileId);
			const current: ParadisRexAccess | undefined = access.status === 'ok' ? access.access : undefined;
			const row = dom.append(body, $('tr'));
			const nameCell = dom.append(dom.append(row, $('td.device')), $('.paradis-rex-device'));
			dom.append(nameCell, $(ThemeIcon.asCSSSelector(Codicon.deviceMobile)));
			const nameText = dom.append(nameCell, $('.paradis-rex-device-name'));
			dom.append(nameText, $('div')).textContent = deviceName(device);
			if (device.pairedAt !== undefined) {
				// allow-any-unicode-next-line
				dom.append(nameText, $('.paradis-rex-device-meta')).textContent = localize('paradis.rex.settings.pairedAt', "ペアした日 {0}", new Date(device.pairedAt).toLocaleDateString());
			}
			const presence = dom.append(row, $('td.presence'));
			const dot = dom.append(presence, $('span.paradis-rex-presence'));
			dot.classList.toggle('online', device.online === true);
			dom.append(dot, $('span.paradis-rex-presence-dot')).setAttribute('aria-hidden', 'true');
			dom.append(dot, $('span')).textContent = device.online === true ? STR_ONLINE : STR_OFFLINE;

			const name = deviceName(device);
			const toggle = this.tableStore.add(new ParadisSwitch(dom.append(row, $('td.rex')), {
				checked: current !== undefined,
				// allow-any-unicode-next-line
				ariaLabel: localize('paradis.rex.settings.allowDevice', "{0} に Rex を見せる", name),
				disabled: !enabled,
			}));
			const select = this.tableStore.add(new ParadisSelect(dom.append(row, $('td.access')), this.contextViewService, this.configurationService, [
				{ value: 'input', label: STR_ACCESS_INPUT },
				{ value: 'view', label: STR_ACCESS_VIEW },
			], current ?? 'view', {
				// allow-any-unicode-next-line
				ariaLabel: localize('paradis.rex.settings.accessFor', "{0} にできること", name),
			}));
			select.enabled = enabled && current !== undefined;
			// 新しく見せる端末の既定は「見るだけ」（入力まで許すのは選び直したときだけ）
			this.tableStore.add(toggle.onDidChange(checked => this.setAccess(device.mobileId, checked ? (select.value === 'input' ? 'input' : 'view') : undefined)));
			this.tableStore.add(select.onDidChange(value => this.setAccess(device.mobileId, value === 'input' ? 'input' : 'view')));
		}
	}

	private setAccess(mobileId: string, access: ParadisRexAccess | undefined): void {
		const next = paradisRexWithDeviceAccess(this.configurationService.getValue<unknown>(PARADIS_REX_DEVICES_SETTING), mobileId, access);
		// 書けなかったら表を今の設定で描き直す（スイッチだけが動いたままにしない）
		this.configurationService.updateValue(PARADIS_REX_DEVICES_SETTING, next, ConfigurationTarget.USER).catch(() => this.renderTable());
	}
}
