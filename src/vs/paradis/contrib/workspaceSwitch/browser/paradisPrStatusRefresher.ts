/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Disposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { URI } from '../../../../base/common/uri.js';
import { IParadisPrStatus } from '../common/paradisWorktreeCreate.js';

/** 今いるスペースのほかを、いくつずつまとめて問い合わせるか。届いた分から出す。 */
const OTHER_TARGETS_PER_REQUEST = 16;

/**
 * スペースの一覧とスマホが出す PR の状態を取り、変わった分から知らせる。gh は同時に走る数を抑えるので、スペースが多いと
 * 全部がそろうまで数秒かかる。今いるスペースは別の問い合わせで先に出し、ほかも全部を待たずに出す。
 */
export class ParadisPrStatusRefresher extends Disposable {
	/** fsPath → PR の状態（PR が無い・取れないスペースは入れない）。 */
	private readonly statuses = new Map<string, IParadisPrStatus>();
	/** fsPath → 最後に頼んだ番号。後から頼んだ分が先に届いたとき、前の結果で上書きしない。 */
	private readonly requested = new Map<string, number>();
	private requestCount = 0;
	private refreshing = 0;

	constructor(
		private readonly fetch: (targets: readonly URI[], active: readonly URI[]) => Promise<Record<string, IParadisPrStatus> | undefined>,
		private readonly onDidUpdate: (statuses: ReadonlyMap<string, IParadisPrStatus>) => void,
	) {
		super();
	}

	/** 今わかっている状態（fsPath ごと）。 */
	get current(): ReadonlyMap<string, IParadisPrStatus> {
		return this.statuses;
	}

	/** 全件の取得が続いているか。 */
	get isRefreshing(): boolean {
		return this.refreshing > 0;
	}

	/** `targets` を全部取り直す。全部届いたら返る（途中の失敗は、残りが終わってから投げる）。 */
	async refresh(targets: readonly URI[], active: readonly URI[]): Promise<void> {
		const paths = new Set(targets.map(target => target.fsPath));
		for (const path of this.requested.keys()) {
			if (!paths.has(path)) {
				this.requested.delete(path);
				this.statuses.delete(path);
			}
		}
		const activePaths = new Set(active.map(target => target.fsPath));
		const requests = [targets.filter(target => activePaths.has(target.fsPath))];
		const others = targets.filter(target => !activePaths.has(target.fsPath));
		for (let index = 0; index < others.length; index += OTHER_TARGETS_PER_REQUEST) {
			requests.push(others.slice(index, index + OTHER_TARGETS_PER_REQUEST));
		}
		this.refreshing++;
		try {
			const results = await Promise.allSettled(requests.filter(request => request.length > 0).map(request => this.request(request, active)));
			for (const result of results) {
				if (result.status === 'rejected') {
					throw result.reason;
				}
			}
		} finally {
			this.refreshing--;
		}
	}

	/** 今いるスペースだけを、ほかの取得が終わるのを待たずに取り直す。 */
	async refreshActive(active: readonly URI[]): Promise<void> {
		if (active.length > 0) {
			await this.request(active, active);
		}
	}

	private async request(targets: readonly URI[], active: readonly URI[]): Promise<void> {
		const id = ++this.requestCount;
		for (const target of targets) {
			this.requested.set(target.fsPath, id);
		}
		const result = await this.fetch(targets, active);
		if (result === undefined || this._store.isDisposed) {
			return;
		}
		let changed = false;
		for (const { fsPath } of targets) {
			if (this.requested.get(fsPath) !== id) {
				continue;
			}
			const status = result[fsPath];
			changed ||= !equals(status, this.statuses.get(fsPath));
			if (status !== undefined) {
				this.statuses.set(fsPath, status);
			} else {
				this.statuses.delete(fsPath);
			}
		}
		if (changed) {
			this.onDidUpdate(this.statuses);
		}
	}
}
