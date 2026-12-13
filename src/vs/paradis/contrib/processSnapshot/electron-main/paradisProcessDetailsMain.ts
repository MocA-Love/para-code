/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// プロセス エクスプローラーへ重ねる情報を main で集めるチャネル（`paradisProcessDetails`）。
//
// - 描画プロセスの種類: `webContents.getAllWebContents()` を、作業の窓・内蔵ブラウザのタブ（`IBrowserViewMainService`）・
//   webview・開発者ツールに分ける。別サイトの iframe は別のプロセスに載るので、`mainFrame.framesInSubtree` の
//   `osProcessId` も引く。どの webContents にも当たらない描画（予備・閉じかけ）は種類「不明」で出す
// - 正しいメモリ: upstream の `listProcesses`（`src/vs/base/node/ps.ts`）は `ps` の `pmem`（小数 1 桁の %）を
//   総メモリに掛けて戻すので、128 GiB の PC では 131 MB 刻み・0.05% 未満は 0 になる。ここで `ps` の `rss`（KB）を
//   取り直し、macOS では Electron のプロセス（main・描画・GPU・utility）の footprint も `footprint` コマンドで取る
// - footprint は 12 プロセスで CPU 約 1.5 秒かかるので、1 秒ごとに更新するエクスプローラーの経路では
//   {@link FOOTPRINT_REFRESH_MS} より古いときだけ裏で取り直し、手元の値を返す

import { execFile } from 'child_process';
import { app, webContents as electronWebContents } from 'electron';
import { arch, homedir, hostname, platform, release, totalmem, userInfo } from 'os';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { Server as ElectronIPCServer } from '../../../../base/parts/ipc/electron-main/ipc.electron.js';
import { BrowserViewMainService, IBrowserViewMainService } from '../../../../platform/browserView/electron-main/browserViewMainService.js';
import { IWindowsMainService } from '../../../../platform/windows/electron-main/windows.js';
import { captureParadisProcessSnapshot, getParadisSubtreePids } from '../../resourceMonitor/electron-main/paradisResourceMonitorProcessTree.js';
import { paradisParseFootprintOutput, paradisWebviewExtensionId } from '../common/paradisProcessParsers.js';
import { IParadisProcessDetails, IParadisProcessDetailsMainService, IParadisProcessDetailsRequest, IParadisProcessMemoryDetail, IParadisProcessSystemInfo, IParadisRendererDetail, PARADIS_PROCESS_DETAILS_CHANNEL, ParadisRendererKind } from '../common/paradisProcessSnapshot.js';

/** エクスプローラーの経路で footprint を取り直す間隔。 */
const FOOTPRINT_REFRESH_MS = 15_000;
const FOOTPRINT_TIMEOUT_MS = 10_000;
/** コピー・保存・道具で、取り直さずに使い回す古さ。 */
const FOOTPRINT_FRESH_REUSE_MS = 3_000;

function runFootprint(pids: readonly number[]): Promise<Map<number, number>> {
	if (platform() !== 'darwin' || pids.length === 0) {
		return Promise.resolve(new Map());
	}
	const args = ['--noCategories', '-f', 'bytes'];
	for (const pid of pids) {
		args.push('-p', String(pid));
	}
	return new Promise(resolve => {
		execFile('/usr/bin/footprint', args, { timeout: FOOTPRINT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) => {
			// 途中で終わったプロセスがあると終了コードが 0 以外になるが、取れた行は使う
			resolve(paradisParseFootprintOutput(typeof stdout === 'string' ? stdout : ''));
		});
	});
}

export class ParadisProcessDetailsMainService implements IParadisProcessDetailsMainService {

	private footprints = new Map<number, number>();
	private footprintAt: number | undefined;
	/** 最後に取りに行った時刻（失敗しても進める。失敗のたびに毎秒取り直さないため）。 */
	private footprintTriedAt: number | undefined;
	private footprintPending: Promise<void> | undefined;

	constructor(
		private readonly windowsMainService: IWindowsMainService,
		private readonly browserViewMainService: IBrowserViewMainService,
	) { }

	async getDetails(request: IParadisProcessDetailsRequest): Promise<IParadisProcessDetails> {
		const metrics = app.getAppMetrics();
		const electronPids = metrics.map(metric => metric.pid);
		const age = this.footprintTriedAt === undefined ? Infinity : Date.now() - this.footprintTriedAt;
		if (request?.footprint === 'fresh') {
			// 裏で取っている最中ならそれを待つ。エージェントが続けて呼んでも、数秒以内なら取った値を使い回す
			// （1 回で CPU を 1 秒以上使うため）
			if (this.footprintPending) {
				await this.footprintPending;
			} else if (age > FOOTPRINT_FRESH_REUSE_MS) {
				await this.refreshFootprints(electronPids);
			}
		} else if (age > FOOTPRINT_REFRESH_MS) {
			void this.refreshFootprints(electronPids);
		}
		const [renderers, rss] = await Promise.all([this.collectRenderers(metrics), this.collectRss()]);
		const memory: IParadisProcessMemoryDetail[] = [];
		const alive = new Set(electronPids);
		for (const [pid, bytes] of rss) {
			const footprint = alive.has(pid) ? this.footprints.get(pid) : undefined;
			memory.push({ pid, rss: bytes, ...(footprint !== undefined ? { footprint } : {}) });
		}
		return {
			renderers,
			memory,
			...(this.footprintAt !== undefined ? { footprintAt: this.footprintAt } : {}),
			system: this.systemInfo(),
		};
	}

	private refreshFootprints(pids: readonly number[]): Promise<void> {
		if (!this.footprintPending) {
			this.footprintTriedAt = Date.now();
			this.footprintPending = runFootprint(pids).then(result => {
				if (result.size > 0) {
					this.footprints = result;
					this.footprintAt = Date.now();
				}
			}, () => { /* 取れなければ RSS のまま */ }).finally(() => this.footprintPending = undefined);
		}
		return this.footprintPending;
	}

	/** main の子孫の RSS（バイト）。 */
	private async collectRss(): Promise<Map<number, number>> {
		const result = new Map<number, number>();
		try {
			const snapshot = await captureParadisProcessSnapshot();
			for (const pid of getParadisSubtreePids(snapshot, process.pid)) {
				const info = snapshot.byPid.get(pid);
				if (info && platform() !== 'win32') {
					// Windows の upstream は WorkingSet をそのまま使っていて粗くないので、上書きしない
					result.set(pid, info.memory);
				}
			}
		} catch {
			/* 取れなければ upstream の値のまま */
		}
		return result;
	}

	private async collectRenderers(metrics: readonly Electron.ProcessMetric[]): Promise<IParadisRendererDetail[]> {
		const windowIdByContents = new Map<number, number>();
		for (const window of this.windowsMainService.getWindows()) {
			const contents = window.win?.webContents;
			if (contents && !contents.isDestroyed()) {
				windowIdByContents.set(contents.id, window.id);
			}
		}
		const viewIdByContents = new Map<number, string>();
		try {
			for (const info of await this.browserViewMainService.getBrowserViews()) {
				const view = this.browserViewMainService.tryGetBrowserView(info.id);
				const contents = view?.webContents;
				if (contents && !contents.isDestroyed()) {
					viewIdByContents.set(contents.id, info.id);
				}
			}
		} catch {
			/* タブが引けなくても、種類は isBrowserViewWebContents で分かる */
		}

		const renderers: IParadisRendererDetail[] = [];
		const seen = new Set<string>();
		const push = (detail: IParadisRendererDetail) => {
			const key = `${detail.pid}:${detail.kind}:${detail.viewId ?? ''}:${detail.windowId ?? ''}:${detail.url ?? ''}:${detail.subframe ? 1 : 0}`;
			if (detail.pid > 0 && !seen.has(key)) {
				seen.add(key);
				renderers.push(detail);
			}
		};
		for (const contents of electronWebContents.getAllWebContents()) {
			if (contents.isDestroyed()) {
				continue;
			}
			let url = '';
			try {
				url = contents.getURL();
			} catch {
				/* 読めなくても種類は出す */
			}
			const kind = this.kindOf(contents, url, windowIdByContents);
			const base = {
				kind,
				...(windowIdByContents.has(contents.id) ? { windowId: windowIdByContents.get(contents.id) } : {}),
				...(viewIdByContents.has(contents.id) ? { viewId: viewIdByContents.get(contents.id) } : {}),
			};
			// 窓の URL（workbench.html の場所）は役に立たないので持たない
			const pageUrl = kind === 'window' ? undefined : url;
			const extensionId = kind === 'webview' ? paradisWebviewExtensionId(url) : undefined;
			let mainPid = 0;
			try {
				mainPid = contents.getOSProcessId();
			} catch {
				/* 落ちたばかりの描画 */
			}
			push({ pid: mainPid, ...base, ...(pageUrl ? { url: pageUrl } : {}), ...(extensionId ? { extensionId } : {}) });
			// 別サイトの iframe（OOPIF）が載る別のプロセス
			try {
				for (const frame of contents.mainFrame.framesInSubtree) {
					const framePid = frame.osProcessId;
					if (framePid > 0 && framePid !== mainPid) {
						let frameUrl = '';
						try {
							frameUrl = frame.url;
						} catch {
							/* 読めなくてもよい */
						}
						if (frameUrl.startsWith('vscode-webview://')) {
							// 今の webview は窓の中の iframe（vscode-webview://<固有の origin>）で、1 つずつ別のプロセスに載る
							const frameExtensionId = paradisWebviewExtensionId(frameUrl);
							push({ pid: framePid, kind: 'webview', ...(base.windowId !== undefined ? { windowId: base.windowId } : {}), ...(frameExtensionId ? { extensionId: frameExtensionId } : {}) });
							continue;
						}
						if (kind === 'window') {
							// 窓の中の webview がさらに読み込んだ別サイトの iframe（プレビューの埋め込みなど）。窓ではない
							push({ pid: framePid, kind: 'other', windowId: base.windowId, subframe: true, ...(frameUrl ? { url: frameUrl } : {}) });
							continue;
						}
						push({ pid: framePid, ...base, subframe: true, ...(frameUrl ? { url: frameUrl } : {}), ...(extensionId ? { extensionId } : {}) });
					}
				}
			} catch {
				/* フレームの木が読めないときは主フレームだけ */
			}
		}

		// どの webContents にも当たらない描画（予備の描画・閉じかけ）も捨てずに出す
		const known = new Set(renderers.map(renderer => renderer.pid));
		for (const metric of metrics) {
			const type = metric.type.toLowerCase();
			if ((type === 'tab' || type === 'renderer') && !known.has(metric.pid)) {
				push({ pid: metric.pid, kind: 'unknown' });
			}
		}
		return renderers;
	}

	private kindOf(contents: Electron.WebContents, url: string, windowIdByContents: ReadonlyMap<number, number>): ParadisRendererKind {
		if (windowIdByContents.has(contents.id)) {
			return 'window';
		}
		if (BrowserViewMainService.isBrowserViewWebContents(contents)) {
			return 'browserTab';
		}
		const type = contents.getType();
		if (type === 'webview') {
			return 'webview';
		}
		if (url.startsWith('devtools://')) {
			return 'devtools';
		}
		return 'other';
	}

	private systemInfo(): IParadisProcessSystemInfo {
		let userName = '';
		try {
			userName = userInfo().username;
		} catch {
			/* 取れなければ空 */
		}
		return { platform: platform(), release: release(), arch: arch(), totalMemory: totalmem(), homeDir: homedir(), userName, hostName: hostname() };
	}
}

/** main のプロセスへ {@link PARADIS_PROCESS_DETAILS_CHANNEL} を登録する（`paradis.mainProcess.contribution.ts` から）。 */
export function paradisRegisterProcessDetails(server: ElectronIPCServer, windowsMainService: IWindowsMainService, browserViewMainService: IBrowserViewMainService): IDisposable {
	const disposables = new DisposableStore();
	const service = new ParadisProcessDetailsMainService(windowsMainService, browserViewMainService);
	server.registerChannel(PARADIS_PROCESS_DETAILS_CHANNEL, ProxyChannel.fromService(service, disposables));
	return disposables;
}
