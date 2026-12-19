/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IMenu } from '../../../../platform/actions/common/actions.js';
import { ISCMArtifact, ISCMArtifactGroup } from '../../../../workbench/contrib/scm/common/artifact.js';
import { ISCMMenus, ISCMProvider, ISCMRepository, ISCMRepositoryMenus, ISCMResource, ISCMResourceGroup, ISCMTitleMenu } from '../../../../workbench/contrib/scm/common/scm.js';

/**
 * 見えなくなったリポジトリのメニューを捨てるまで待つ時間。ビューは行の更新を非同期に行うので、すぐに捨てると、
 * まだ残っている古い行がメニューを取り直したり、すぐ元のスペースへ戻ったときに描き直されない行が捨てたメニューを
 * 持ち続けたりする。ビューが行を外し終えた後に捨てる。
 */
const OUT_OF_SCOPE_SWEEP_DELAY_MS = 5_000;

/**
 * ソース管理のリポジトリごとのメニューを、今のスペースに見えているリポジトリの分だけ持つ（{@link ParadisScopedScmViewService} が使う）。
 *
 * upstream の `SCMMenus`（scm/browser/menus.ts）は、リポジトリのメニューを `ISCMService` から外れたときにしか捨てない。
 * Para Code はスペースを切り替えても、待避したリポジトリ（git 拡張の park）を ISCMService に登録したまま残すので、
 * 一度表示したリポジトリのメニュー（タイトルのメニューとリソースのグループのメニュー）が、待避している間も
 * context の変化を購読し続けていた（Sentry K8: SCMTitleMenu の listener が 200 本を超えた警告）。
 *
 * ここでは、見えなくなったリポジトリのメニューを {@link OUT_OF_SCOPE_SWEEP_DELAY_MS} 後に捨て、次に表示されたときに作り直す。
 * メニューは表示するときに `getRepositoryMenus` で取り直されるので、捨てた後に戻ってきたリポジトリには新しいメニューが渡る。
 */
export class ParadisScopedScmMenus extends Disposable implements ISCMMenus {

	private readonly menus = new Map<ISCMProvider, ISCMRepositoryMenus & IDisposable>();
	private readonly sweep: RunOnceScheduler;

	constructor(
		private readonly createMenus: (provider: ISCMProvider) => ISCMRepositoryMenus & IDisposable,
		onDidRemoveRepository: Event<ISCMRepository>,
		private readonly isInScope: (provider: ISCMProvider) => boolean,
	) {
		super();
		this.sweep = this._register(new RunOnceScheduler(() => this.retainInScope(), OUT_OF_SCOPE_SWEEP_DELAY_MS));
		this._register(onDidRemoveRepository(repository => this.release(repository.provider)));
		this._register(toDisposable(() => {
			for (const menus of this.menus.values()) {
				menus.dispose();
			}
			this.menus.clear();
		}));
	}

	getRepositoryMenus(provider: ISCMProvider): ISCMRepositoryMenus {
		// 行を描くたびに呼ばれるので、範囲の判定は作るときだけにする
		let menus = this.menus.get(provider);
		if (!menus) {
			menus = new ParadisDisposingScmRepositoryMenus(this.createMenus(provider));
			this.menus.set(provider, menus);
			if (!this.isInScope(provider)) {
				this.sweep.schedule();
			}
		}
		return menus;
	}

	/** 見えるリポジトリが変わった。少し待ってから、見えていないリポジトリのメニューを捨てる。 */
	scheduleRetainInScope(): void {
		this.sweep.schedule();
	}

	/** 見えていないリポジトリのメニューを今すぐ捨てる。 */
	retainInScope(): void {
		for (const provider of [...this.menus.keys()]) {
			if (!this.isInScope(provider)) {
				this.release(provider);
			}
		}
	}

	private release(provider: ISCMProvider): void {
		const menus = this.menus.get(provider);
		if (menus) {
			this.menus.delete(provider);
			menus.dispose();
		}
	}
}

/**
 * upstream の `SCMRepositoryMenus.dispose()` は、リポジトリの右クリックのメニュー（`getRepositoryContextMenu`）と
 * artifact のメニュー（`getArtifactGroupMenu`・`getArtifactMenu`）を捨てない。どのメニューも作った時点で
 * `MenuRegistry.onDidChangeMenu` を購読するので、upstream のようにリポジトリ 1 件につき 1 回しか作らないなら
 * 小さな取りこぼしで済むが、ここではスペースを往復するたびに作り直すので、そのたびに残ってしまう。
 * 渡したメニューを控え、捨てるときに一緒に捨てる（同じメニューを二度捨てても何も起きない）。
 */
class ParadisDisposingScmRepositoryMenus implements ISCMRepositoryMenus, IDisposable {

	private readonly handedOut = new Set<IMenu>();

	constructor(private readonly inner: ISCMRepositoryMenus & IDisposable) { }

	get titleMenu(): ISCMTitleMenu { return this.inner.titleMenu; }
	getRepositoryMenu(repository: ISCMRepository): IMenu { return this.inner.getRepositoryMenu(repository); }
	getRepositoryContextMenu(repository: ISCMRepository): IMenu { return this.track(this.inner.getRepositoryContextMenu(repository)); }
	getResourceGroupMenu(group: ISCMResourceGroup): IMenu { return this.inner.getResourceGroupMenu(group); }
	getResourceMenu(resource: ISCMResource): IMenu { return this.inner.getResourceMenu(resource); }
	getResourceFolderMenu(group: ISCMResourceGroup): IMenu { return this.inner.getResourceFolderMenu(group); }
	getArtifactGroupMenu(artifactGroup: ISCMArtifactGroup): IMenu { return this.track(this.inner.getArtifactGroupMenu(artifactGroup)); }
	getArtifactMenu(artifactGroup: ISCMArtifactGroup, artifact: ISCMArtifact): IMenu { return this.track(this.inner.getArtifactMenu(artifactGroup, artifact)); }

	dispose(): void {
		this.inner.dispose();
		for (const menu of this.handedOut) {
			menu.dispose();
		}
		this.handedOut.clear();
	}

	private track(menu: IMenu): IMenu {
		this.handedOut.add(menu);
		return menu;
	}
}
