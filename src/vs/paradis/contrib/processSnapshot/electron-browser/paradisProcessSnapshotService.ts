/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// ウィンドウ側の「プロセスの表」サービス。エクスプローラーの表示へ重ねる・人へ渡す伏せた表を作る、の 2 つを受け持つ。
// 内蔵ブラウザのタブのスペースはこのウィンドウの台帳（IParadisBrowserScopeService）にしか無いので、組み立てはここで行う。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IProcessService, IResolvedProcessInformation } from '../../../../platform/process/common/process.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IParadisBrowserScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService, paradisListSpaces } from '../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IParadisProcessDetails, IParadisProcessDetailsMainService, IParadisProcessSnapshot, IParadisProcessSnapshotRestriction, IParadisTabSpace, PARADIS_PROCESS_DETAILS_CHANNEL, paradisBuildProcessSnapshot, paradisProcessSnapshotToMarkdown, paradisRefineProcessInformation } from '../common/paradisProcessSnapshot.js';
import { paradisSetProcessExplorerRefiner } from '../common/paradisProcessExplorerHook.js';

export const IParadisProcessSnapshotService = createDecorator<IParadisProcessSnapshotService>('paradisProcessSnapshotService');

export interface IParadisProcessSnapshotService {
	readonly _serviceBrand: undefined;
	/** エクスプローラーの表示へ、正しいメモリと描画プロセスの名前を重ねる（1 秒ごとに呼ばれる）。 */
	refine(info: IResolvedProcessInformation): Promise<IResolvedProcessInformation>;
	/** 人へ渡す伏せた表を作る。`restriction` はエージェントの道具が読めない範囲を絞るときだけ。 */
	capture(restriction?: IParadisProcessSnapshotRestriction): Promise<IParadisProcessSnapshot>;
	/** {@link capture} を Markdown にしたもの。 */
	captureMarkdown(restriction?: IParadisProcessSnapshotRestriction): Promise<string>;
}

/** 版の表記（`1.146.0 (para-code@1.146.0.207)`）。コミットは長いので外す。 */
export function paradisProcessSnapshotVersion(version: string, sentryRelease: string | undefined): string {
	const release = sentryRelease?.split('+')[0]?.trim();
	return release ? `${version} (${release})` : version;
}

export class ParadisProcessSnapshotService extends Disposable implements IParadisProcessSnapshotService {
	declare readonly _serviceBrand: undefined;

	private readonly details: IParadisProcessDetailsMainService;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@IProcessService private readonly processService: IProcessService,
		@IProductService private readonly productService: IProductService,
		@IParadisBrowserScopeService private readonly browserScopeService: IParadisBrowserScopeService,
		@IParadisWorkspaceSwitchService private readonly workspaceSwitchService: IParadisWorkspaceSwitchService,
		@IParadisWorktreeService private readonly worktreeService: IParadisWorktreeService,
	) {
		super();
		this.details = ProxyChannel.toService<IParadisProcessDetailsMainService>(mainProcessService.getChannel(PARADIS_PROCESS_DETAILS_CHANNEL));
		this._register(paradisSetProcessExplorerRefiner(info => this.refine(info)));
	}

	async refine(info: IResolvedProcessInformation): Promise<IResolvedProcessInformation> {
		const details = await this.loadDetails('cached');
		return paradisRefineProcessInformation(info, details, this.spaceLookup());
	}

	async capture(restriction?: IParadisProcessSnapshotRestriction): Promise<IParadisProcessSnapshot> {
		const [info, details] = await Promise.all([this.processService.resolveProcesses(), this.loadDetails('fresh')]);
		return paradisBuildProcessSnapshot({
			info,
			details,
			spaceOf: this.spaceLookup(),
			paraCodeVersion: paradisProcessSnapshotVersion(this.productService.version, this.productService.paradisSentryRelease),
			now: new Date(),
			restriction,
		});
	}

	async captureMarkdown(restriction?: IParadisProcessSnapshotRestriction): Promise<string> {
		return paradisProcessSnapshotToMarkdown(await this.capture(restriction));
	}

	private async loadDetails(footprint: 'fresh' | 'cached'): Promise<IParadisProcessDetails | undefined> {
		try {
			return await this.details.getDetails({ footprint });
		} catch {
			// main が古い・チャネルが無いときは upstream の表示のまま
			return undefined;
		}
	}

	/** タブの viewId → スペース（このウィンドウの台帳にあるものだけ。別の窓のタブは undefined）。 */
	private spaceLookup(): (viewId: string) => IParadisTabSpace | undefined {
		let names: Map<string, string> | undefined;
		return viewId => {
			const scope = this.browserScopeService.resolveScope(viewId);
			if (scope.kind !== 'managed') {
				return undefined;
			}
			names ??= new Map(paradisListSpaces(this.workspaceSwitchService.repositories, this.worktreeService).map(entry => [entry.space, entry.name]));
			// 一覧に無いスペース（見つからなくなった worktree など）のキーは URI なので、名前として出さない
			return { key: scope.stateKey, name: names.get(scope.stateKey) ?? localize('paradis.processSnapshot.unlistedSpace', "一覧に無いスペース") };
		};
	}
}
