/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ISCMMenus, ISCMProvider, ISCMRepository, ISCMRepositoryMenus } from '../../../../workbench/contrib/scm/common/scm.js';

/**
 * ソース管理のリポジトリごとのメニューを、今のスペースに見えているリポジトリの分だけ持つ（{@link ParadisScopedScmViewService} が使う）。
 *
 * upstream の `SCMMenus`（scm/browser/menus.ts）は、リポジトリのメニューを `ISCMService` から外れたときにしか捨てない。
 * Para Code はスペースを切り替えても、待避したリポジトリ（git 拡張の park）を ISCMService に登録したまま残すので、
 * 一度表示したリポジトリのメニュー（タイトルのメニューとリソースのグループのメニュー）が、待避している間も
 * context の変化を購読し続けていた（Sentry K8: SCMTitleMenu の listener が 200 本を超えた警告）。
 *
 * ここでは、見えなくなったリポジトリのメニューを捨て、次に表示されたときに作り直す。メニューは表示するときに
 * `getRepositoryMenus` で取り直されるので、捨てた後に戻ってきたリポジトリには新しいメニューが渡る。
 */
export class ParadisScopedScmMenus extends Disposable implements ISCMMenus {

	private readonly menus = new Map<ISCMProvider, ISCMRepositoryMenus & IDisposable>();

	constructor(
		private readonly createMenus: (provider: ISCMProvider) => ISCMRepositoryMenus & IDisposable,
		onDidRemoveRepository: Event<ISCMRepository>,
	) {
		super();
		this._register(onDidRemoveRepository(repository => this.release(repository.provider)));
		this._register(toDisposable(() => {
			for (const menus of this.menus.values()) {
				menus.dispose();
			}
			this.menus.clear();
		}));
	}

	getRepositoryMenus(provider: ISCMProvider): ISCMRepositoryMenus {
		let menus = this.menus.get(provider);
		if (!menus) {
			menus = this.createMenus(provider);
			this.menus.set(provider, menus);
		}
		return menus;
	}

	/** `providers` に無いリポジトリのメニューを捨てる。 */
	retainOnly(providers: ReadonlySet<ISCMProvider>): void {
		for (const provider of [...this.menus.keys()]) {
			if (!providers.has(provider)) {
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
