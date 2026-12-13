/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// プロセス エクスプローラーの中身を、人へ渡せる形（伏せた表）にする部分。main・ウィンドウ・テストから読む。
//
// 流れ:
//  1. main の `paradisProcessDetails` チャネルが、描画プロセスの種類（窓・内蔵ブラウザのタブ・webview）と
//     正しいメモリ（macOS は footprint、ほかは RSS）を返す（electron-main/paradisProcessDetailsMain.ts）
//  2. ウィンドウが upstream の `resolveProcesses()` の結果へそれを重ねる（{@link paradisRefineProcessInformation}）。
//     upstream の値は `ps` の `pmem`（小数 1 桁の %）から戻したもので、128 GiB の PC では 131 MB 刻みになる
//  3. 人へ渡すときは {@link paradisBuildProcessSnapshot} で伏せた表を 1 つ作り、Markdown（{@link paradisProcessSnapshotToMarkdown}）も
//     エージェントの道具の返り値も、この表から作る。伏せるのは 2 の後の 1 回だけ（paradisProcessRedaction.ts）

import { localize } from '../../../../nls.js';
import type { ProcessItem } from '../../../../base/common/processes.js';
import type { IResolvedProcessInformation } from '../../../../platform/process/common/process.js';
import { IParadisRedactionContext, PARADIS_REDACTED, paradisRedactText, paradisRedactUrlHost } from './paradisProcessRedaction.js';

/** main の、描画プロセスの種類と正しいメモリを返すチャネル。 */
export const PARADIS_PROCESS_DETAILS_CHANNEL = 'paradisProcessDetails';

/** 描画プロセス（Chromium の renderer）の種類。 */
export type ParadisRendererKind = 'window' | 'browserTab' | 'webview' | 'devtools' | 'other' | 'unknown';

/** 描画プロセス 1 つ。1 つのプロセスに複数の webContents が載ることがあるので、pid は重なりうる。 */
export interface IParadisRendererDetail {
	readonly pid: number;
	readonly kind: ParadisRendererKind;
	/** 作業の窓の番号（`window [1]` の 1）。 */
	readonly windowId?: number;
	/** 内蔵ブラウザのタブの ID（ウィンドウ側でスペースを引くのに使う）。 */
	readonly viewId?: string;
	/** 載っているページの URL。**そのまま人へ出さない**（host だけを伏せて出す）。 */
	readonly url?: string;
	/** webview を出した拡張機能の ID（`anthropic.claude-code` など）。 */
	readonly extensionId?: string;
	/** このプロセスには、その webContents の別サイトの iframe だけが載っている。 */
	readonly subframe?: boolean;
}

/** プロセス 1 つの正しいメモリ（バイト）。 */
export interface IParadisProcessMemoryDetail {
	readonly pid: number;
	/** 常駐メモリ（`ps` の `rss`）。圧縮・スワップされたページを含まない。 */
	readonly rss?: number;
	/** macOS の物理フットプリント（`footprint` コマンド。アクティビティモニタの「メモリ」と同じもの）。 */
	readonly footprint?: number;
}

/** この PC の情報（表の見出しと、伏せる規則に使う）。 */
export interface IParadisProcessSystemInfo {
	readonly platform: string;
	readonly release: string;
	readonly arch: string;
	readonly totalMemory: number;
	readonly homeDir: string;
	readonly userName: string;
	readonly hostName: string;
}

export interface IParadisProcessDetails {
	readonly renderers: readonly IParadisRendererDetail[];
	readonly memory: readonly IParadisProcessMemoryDetail[];
	/** footprint を取った時刻（取れていなければ無し）。 */
	readonly footprintAt?: number;
	readonly system: IParadisProcessSystemInfo;
}

export interface IParadisProcessDetailsRequest {
	/**
	 * `fresh`: footprint を今取り直す（コピー・保存・道具）。
	 * `cached`: 取り直しが要る古さなら裏で取り直し、今は手元の値を返す（1 秒ごとに更新するエクスプローラー）。
	 */
	readonly footprint: 'fresh' | 'cached';
}

/** main のチャネルの形（`ProxyChannel.toService` で使う）。 */
export interface IParadisProcessDetailsMainService {
	getDetails(request: IParadisProcessDetailsRequest): Promise<IParadisProcessDetails>;
}

// --- エクスプローラーへ重ねる ------------------------------------------------------------------

/** 内蔵ブラウザのタブのスペース（ウィンドウ側で引く）。 */
export interface IParadisTabSpace {
	/** スペースのキー（権限の判断用）。 */
	readonly key: string;
	readonly name: string;
}

function isProcessItem(value: unknown): value is ProcessItem {
	return !!value && typeof (value as ProcessItem).pid === 'number';
}

function memoryByPid(details: IParadisProcessDetails | undefined): Map<number, IParadisProcessMemoryDetail> {
	return new Map((details?.memory ?? []).map(entry => [entry.pid, entry]));
}

/** 正しいメモリ（footprint があればそれ、無ければ RSS）。どちらも無ければ undefined。 */
function correctedMemory(detail: IParadisProcessMemoryDetail | undefined): { readonly bytes: number; readonly metric: 'footprint' | 'rss' } | undefined {
	if (typeof detail?.footprint === 'number') {
		return { bytes: detail.footprint, metric: 'footprint' };
	}
	if (typeof detail?.rss === 'number') {
		return { bytes: detail.rss, metric: 'rss' };
	}
	return undefined;
}

/** 1 つの pid に載る描画のうち、表の名前に使うもの（主フレームを持つもの・窓を優先する）。 */
function primaryRenderers(details: IParadisProcessDetails | undefined): Map<number, IParadisRendererDetail[]> {
	const byPid = new Map<number, IParadisRendererDetail[]>();
	for (const renderer of details?.renderers ?? []) {
		const list = byPid.get(renderer.pid) ?? [];
		list.push(renderer);
		byPid.set(renderer.pid, list);
	}
	const order: Record<ParadisRendererKind, number> = { window: 0, browserTab: 1, webview: 2, devtools: 3, other: 4, unknown: 5 };
	for (const list of byPid.values()) {
		list.sort((a, b) => Number(!!a.subframe) - Number(!!b.subframe) || order[a.kind] - order[b.kind]);
	}
	return byPid;
}

function webviewLabel(renderer: IParadisRendererDetail, context: IParadisRedactionContext): string {
	return renderer.extensionId ? paradisRedactText(renderer.extensionId, context, 80) : localize('paradis.processSnapshot.unknownExtension', "拡張機能不明");
}

/**
 * 窓以外の描画プロセスの名前（エクスプローラーと Markdown で同じもの）。タブは host とスペース、webview は拡張機能の ID。
 * 窓は upstream の名前（`window [1] (タイトル)`）を使うので undefined を返す。
 */
export function paradisRendererLabel(renderers: readonly IParadisRendererDetail[], context: IParadisRedactionContext, spaceOf: (viewId: string) => IParadisTabSpace | undefined, hideSpace?: (space: IParadisTabSpace | undefined) => boolean): string | undefined {
	const first = renderers[0];
	if (!first || first.kind === 'window') {
		return undefined;
	}
	const extra = renderers.length > 1 ? localize('paradis.processSnapshot.more', " ほか {0} 件", renderers.length - 1) : '';
	const subframe = first.subframe ? localize('paradis.processSnapshot.subframe', "（iframe）") : '';
	switch (first.kind) {
		case 'browserTab': {
			const space = first.viewId ? spaceOf(first.viewId) : undefined;
			const hidden = hideSpace?.(space) === true;
			const host = hidden ? PARADIS_REDACTED : paradisRedactUrlHost(first.url, context) ?? localize('paradis.processSnapshot.noUrl', "URL なし");
			const spaceName = hidden ? PARADIS_REDACTED : space ? paradisRedactText(space.name, context, 80) : localize('paradis.processSnapshot.noSpace', "不明（別の窓か、スペースに属さないタブ）");
			return localize('paradis.processSnapshot.browserTabLabel', "内蔵ブラウザのタブ: {0}{1}（スペース: {2}）{3}", host, subframe, spaceName, extra);
		}
		case 'webview':
			return localize('paradis.processSnapshot.webviewLabel', "webview: {0}{1}{2}", webviewLabel(first, context), subframe, extra);
		case 'devtools':
			return localize('paradis.processSnapshot.devtoolsLabel', "開発者ツール{0}", extra);
		case 'other':
			return localize('paradis.processSnapshot.otherLabel', "そのほかの描画: {0}{1}", paradisRedactUrlHost(first.url, context) ?? localize('paradis.processSnapshot.noUrl', "URL なし"), extra);
		case 'unknown':
		default:
			return localize('paradis.processSnapshot.unknownRenderer', "描画（持ち主不明。待機中の予備か、閉じかけ）");
	}
}

/**
 * upstream の `resolveProcesses()` の結果へ、正しいメモリと描画プロセスの名前を重ねる（エクスプローラー用。
 * 表示は利用者の画面なので伏せない。ただし URL は host だけ）。手元のプロセス（先頭）だけを直し、SSH の接続先の
 * プロセスには触れない（pid の空間が違う）。
 */
export function paradisRefineProcessInformation(info: IResolvedProcessInformation, details: IParadisProcessDetails | undefined, spaceOf: (viewId: string) => IParadisTabSpace | undefined): IResolvedProcessInformation {
	if (!details) {
		return info;
	}
	const local = info.processes[0]?.rootProcess;
	if (isProcessItem(local)) {
		const memory = memoryByPid(details);
		const visit = (item: ProcessItem) => {
			const corrected = correctedMemory(memory.get(item.pid));
			if (corrected) {
				item.mem = corrected.bytes;
			}
			item.children?.forEach(visit);
		};
		visit(local);
	}
	const named = new Set(info.pidToNames.map(([pid]) => pid));
	const pidToNames = [...info.pidToNames];
	// 名前はこの PC の利用者が見るものなので、ホームだけ伏せずに host を出す（文脈は空）
	for (const [pid, renderers] of primaryRenderers(details)) {
		if (named.has(pid)) {
			continue;
		}
		const label = paradisRendererLabel(renderers, {}, spaceOf);
		if (label !== undefined) {
			pidToNames.push([pid, label]);
		}
	}
	return { pidToNames, processes: info.processes };
}

// --- 人へ渡す表 ---------------------------------------------------------------------------

/** 表の行の種類。 */
export type ParadisProcessRowKind =
	| 'main' | 'window' | 'browserTab' | 'webview' | 'devtools' | 'renderer'
	| 'gpu' | 'extensionHost' | 'sharedProcess' | 'ptyHost' | 'fileWatcher' | 'utility'
	| 'process';

export interface IParadisProcessSnapshotRow {
	/** 木の深さ（main が 0）。 */
	readonly depth: number;
	/** 伏せた名前。 */
	readonly name: string;
	readonly kind: ParadisProcessRowKind;
	/** CPU（%）。 */
	readonly cpu: number;
	/** メモリ（バイト）。 */
	readonly memory: number;
	/** メモリの指標。`ps-pmem` は upstream の値（`ps` の % から戻した粗い値）のまま。 */
	readonly memoryMetric: 'footprint' | 'rss' | 'ps-pmem';
	readonly pid: number;
	readonly ppid: number;
	/** 内蔵ブラウザのタブのスペース（伏せた名前）。 */
	readonly space?: string;
}

export interface IParadisProcessSnapshot {
	/** 取った時刻（ISO 8601、UTC）。 */
	readonly capturedAt: string;
	readonly paraCodeVersion: string;
	readonly os: string;
	/** この PC のメモリの総量（バイト）。 */
	readonly totalMemory: number;
	readonly rows: readonly IParadisProcessSnapshotRow[];
	/** 伏せた・絞ったことの断り書き。 */
	readonly notes: readonly string[];
}

/** エージェントの道具で、読めない範囲を絞るための条件。無ければ絞らない（利用者自身のコピー・保存）。 */
export interface IParadisProcessSnapshotRestriction {
	/** 中のプロセスの引数を出してよいシェル（ターミナル）の pid。 */
	readonly readableShellPids: ReadonlySet<number>;
	/** 内蔵ブラウザのタブの host とスペースを出してよいか。 */
	readonly canReadSpace: (space: IParadisTabSpace | undefined) => boolean;
}

export interface IParadisProcessSnapshotInput {
	readonly info: IResolvedProcessInformation;
	readonly details: IParadisProcessDetails | undefined;
	readonly spaceOf: (viewId: string) => IParadisTabSpace | undefined;
	readonly paraCodeVersion: string;
	readonly now: Date;
	readonly restriction?: IParadisProcessSnapshotRestriction;
}

/**
 * Para Code（Electron）自身のプロセスか。名前が upstream の付けた決まった名前（`pidToNames`）か、Chromium の
 * `--type=` を持つものだけ。**それ以外は名前に何が書いてあっても子のプロセスとして扱う**（upstream の `findName` は
 * 知らないコマンドの名前をコマンドライン全体にするので、引数に `extension-host` と書けば種類を偽れる）。
 */
function isOwnProcess(item: ProcessItem, named: boolean, renderer: IParadisRendererDetail | undefined, depth: number): boolean {
	return depth === 0 || named || renderer !== undefined || /\s--type=[a-z-]+/.test(item.cmd);
}

function rowKindOf(name: string, item: ProcessItem, renderer: IParadisRendererDetail | undefined, depth: number, own: boolean): ParadisProcessRowKind {
	if (depth === 0) {
		return 'main';
	}
	if (!own) {
		return 'process';
	}
	if (renderer) {
		switch (renderer.kind) {
			case 'window': return 'window';
			case 'browserTab': return 'browserTab';
			case 'webview': return 'webview';
			case 'devtools': return 'devtools';
			default: return 'renderer';
		}
	}
	if (/^window\b/.test(name) || /--type=renderer\b/.test(item.cmd)) {
		return /^window \[\d+\]/.test(name) ? 'window' : 'renderer';
	}
	if (/^gpu-process\b/.test(name) || /--type=gpu-process\b/.test(item.cmd)) {
		return 'gpu';
	}
	if (/extension-host/i.test(name)) {
		return 'extensionHost';
	}
	if (/^shared-process\b/.test(name)) {
		return 'sharedProcess';
	}
	if (/^pty-host\b/.test(name)) {
		return 'ptyHost';
	}
	if (/^file-watcher\b/.test(name)) {
		return 'fileWatcher';
	}
	if (/--type=utility\b/.test(item.cmd) || /^utility-/.test(name)) {
		return 'utility';
	}
	return 'process';
}

/**
 * 実行ファイルの名前だけ（引数を落とす）。共有の表の子のプロセスはこれにする。
 * node・python などは、引数の先頭のスクリプトのファイル名（`server.js`）だけを添える（パスと残りの引数は落とす）。
 */
export function paradisExecutableName(cmd: string): string {
	const text = cmd.trim();
	// macOS のアプリの中の実行ファイルは名前に空白を含む（`…/Para Code Helper.app/Contents/MacOS/Para Code Helper --type=…`）。
	// アプリの名前と一致する範囲だけを空白込みで認め、それ以外は空白で切る（後ろは引数）
	const bundled = /(?<app>[^/]+)\.app\/Contents\/MacOS\/(?<rest>.*)$/.exec(text);
	if (bundled?.groups) {
		const { app, rest } = bundled.groups;
		return rest.startsWith(app) && (rest.length === app.length || /\s/.test(rest[app.length])) ? app : (rest.split(/\s/)[0] || app);
	}
	let executable: string;
	let args: string;
	if (text.startsWith('"')) {
		// Windows の引用符付きのパス（`"C:\Program Files\nodejs\node.exe" …`）
		const end = text.indexOf('"', 1);
		executable = end > 0 ? text.slice(1, end) : text.slice(1);
		args = end > 0 ? text.slice(end + 1) : '';
	} else {
		const space = text.search(/\s/);
		executable = space < 0 ? text : text.slice(0, space);
		args = space < 0 ? '' : text.slice(space);
	}
	const base = executable.split(/[\\/]/).pop() || executable;
	if (/^(?:node|nodejs|bun|deno|python[0-9.]*|ruby|perl)(?:\.exe)?$/i.test(base)) {
		const script = args.trim().split(/\s+/).find(arg => !arg.startsWith('-'));
		const scriptName = script?.split(/[\\/]/).pop();
		if (scriptName && /^[A-Za-z0-9._-]{1,60}\.(?:m?js|cjs|ts|py|rb|pl)$/.test(scriptName)) {
			return `${base} ${scriptName}`;
		}
	}
	return base.slice(0, 60);
}

function windowLabel(name: string): string {
	// `window [1] (タイトル)` のタイトルは開いているファイル名やワークスペース名なので、共有の表には出さない
	const match = /^window \[(\d+)\]/.exec(name);
	return match ? `window [${match[1]}]` : name;
}

/**
 * 伏せた表を作る。Markdown もエージェントの道具の返り値も、この表から作る。
 * `info` は {@link paradisRefineProcessInformation} を通したものでもそうでないものでもよい（メモリは `details` から引き直す）。
 */
export function paradisBuildProcessSnapshot(input: IParadisProcessSnapshotInput): IParadisProcessSnapshot {
	const { info, details, restriction } = input;
	const context: IParadisRedactionContext = details ? { homeDir: details.system.homeDir, userName: details.system.userName, hostName: details.system.hostName } : {};
	const names = new Map(info.pidToNames);
	const memory = memoryByPid(details);
	const renderers = primaryRenderers(details);
	const notes: string[] = [];
	const rows: IParadisProcessSnapshotRow[] = [];

	const local = info.processes[0]?.rootProcess;
	if (info.processes.length > 1) {
		notes.push(localize('paradis.processSnapshot.remoteOmitted', "SSH などの接続先のプロセスは含めていません。"));
	}
	let argumentsDropped = 0;
	const visit = (item: ProcessItem, depth: number, insideReadableShell: boolean) => {
		const pidRenderers = renderers.get(item.pid) ?? [];
		const renderer = pidRenderers[0];
		// main の名前は起動のコマンドライン（引数にフォルダや設定が並ぶ）なので、共有の表では決まった名前にする
		const upstreamName = depth === 0 ? 'Para Code (main)' : (names.get(item.pid) ?? item.name);
		const own = isOwnProcess(item, names.has(item.pid), renderer, depth);
		const kind = rowKindOf(upstreamName, item, renderer, depth, own);
		const readableHere = insideReadableShell || restriction?.readableShellPids.has(item.pid) === true;
		let name: string;
		let space: string | undefined;
		if (kind === 'window') {
			name = windowLabel(upstreamName);
		} else if (renderer && renderer.kind !== 'window') {
			const tabSpace = renderer.viewId ? input.spaceOf(renderer.viewId) : undefined;
			const hideSpace = restriction ? (candidate: IParadisTabSpace | undefined) => !restriction.canReadSpace(candidate) : undefined;
			name = paradisRendererLabel(pidRenderers, context, input.spaceOf, hideSpace) ?? upstreamName;
			if (renderer.kind === 'browserTab' && tabSpace) {
				space = hideSpace?.(tabSpace) ? PARADIS_REDACTED : paradisRedactText(tabSpace.name, context, 80);
			}
		} else if (kind === 'process' && !(restriction && readableHere)) {
			// 子のプロセスの引数（パスワード・社内のパス・エージェントへの指示文など）は正規表現では伏せきれないので、
			// 共有の表では既定で落とす。エージェントの道具だけ、その道具が読めるターミナルの中なら伏せた引数を出す
			argumentsDropped++;
			name = paradisRedactText(paradisExecutableName(item.cmd || upstreamName), context, 80);
		} else {
			name = paradisRedactText(upstreamName, context);
		}
		const corrected = correctedMemory(memory.get(item.pid));
		rows.push({
			depth,
			name,
			kind,
			cpu: Number.isFinite(item.load) ? Math.round(item.load * 10) / 10 : 0,
			memory: corrected?.bytes ?? item.mem,
			memoryMetric: corrected?.metric ?? 'ps-pmem',
			pid: item.pid,
			ppid: item.ppid,
			...(space !== undefined ? { space } : {}),
		});
		for (const child of item.children ?? []) {
			visit(child, depth + 1, readableHere);
		}
	};
	if (isProcessItem(local)) {
		visit(local, 0, false);
	}
	if (argumentsDropped > 0) {
		notes.push(restriction
			? localize('paradis.processSnapshot.restricted', "あなたが読めるターミナルの外のプロセス {0} 件は、引数を落として実行ファイルの名前だけにしています。", argumentsDropped)
			: localize('paradis.processSnapshot.argumentsDropped', "Para Code 以外のプロセス {0} 件は、引数を落として実行ファイルの名前だけにしています（引数にはパスワードや社内のパスが入りうるため）。", argumentsDropped));
	}
	notes.push(localize('paradis.processSnapshot.redactedNote', "ホームのパスは ~、トークン・鍵・URL のクエリ・ユーザー名らしいものは *** に伏せています。窓のタイトルと内蔵ブラウザのタブのタイトルは出していません。スペースの名前と内蔵ブラウザのタブの host はそのまま出ています。"));

	const system = details?.system;
	return {
		capturedAt: input.now.toISOString(),
		paraCodeVersion: paradisRedactText(input.paraCodeVersion, context, 120),
		os: system ? `${system.platform} ${system.release} ${system.arch}` : localize('paradis.processSnapshot.unknownOs', "不明"),
		totalMemory: system?.totalMemory ?? 0,
		rows,
		notes,
	};
}

// --- Markdown ------------------------------------------------------------------------------

function kindLabel(kind: ParadisProcessRowKind): string {
	switch (kind) {
		case 'main': return localize('paradis.processSnapshot.kind.main', "main");
		case 'window': return localize('paradis.processSnapshot.kind.window', "窓");
		case 'browserTab': return localize('paradis.processSnapshot.kind.browserTab', "内蔵ブラウザのタブ");
		case 'webview': return localize('paradis.processSnapshot.kind.webview', "webview");
		case 'devtools': return localize('paradis.processSnapshot.kind.devtools', "開発者ツール");
		case 'renderer': return localize('paradis.processSnapshot.kind.renderer', "描画（そのほか）");
		case 'gpu': return localize('paradis.processSnapshot.kind.gpu', "GPU");
		case 'extensionHost': return localize('paradis.processSnapshot.kind.extensionHost', "拡張機能のホスト");
		case 'sharedProcess': return localize('paradis.processSnapshot.kind.sharedProcess', "shared process");
		case 'ptyHost': return localize('paradis.processSnapshot.kind.ptyHost', "ターミナルのホスト");
		case 'fileWatcher': return localize('paradis.processSnapshot.kind.fileWatcher', "ファイルの監視");
		case 'utility': return localize('paradis.processSnapshot.kind.utility', "utility");
		case 'process':
		default: return localize('paradis.processSnapshot.kind.process', "子のプロセス");
	}
}

function metricLabel(metric: IParadisProcessSnapshotRow['memoryMetric']): string {
	switch (metric) {
		case 'footprint': return 'footprint';
		case 'rss': return 'RSS';
		default: return localize('paradis.processSnapshot.metric.pmem', "ps %MEM");
	}
}

function cell(value: string): string {
	// リンク・HTML・コードとして解釈されないよう、記号を逃がす（名前は他のプログラムが決められる）
	return value.replace(/[\r\n]+/g, ' ').replace(/[\\|`[\]<>*_]/g, match => `\\${match}`);
}

function formatMegabytes(bytes: number): string {
	return (bytes / (1024 * 1024)).toFixed(0);
}

function formatGigabytes(bytes: number): string {
	return (bytes / (1024 * 1024 * 1024)).toFixed(1);
}

/** 伏せた表を Markdown にする（共有用。中身は {@link paradisBuildProcessSnapshot} の表そのまま）。 */
export function paradisProcessSnapshotToMarkdown(snapshot: IParadisProcessSnapshot): string {
	const lines: string[] = [];
	lines.push(`# ${localize('paradis.processSnapshot.title', "Para Code のプロセス")}`);
	lines.push('');
	lines.push(`| ${localize('paradis.processSnapshot.item', "項目")} | ${localize('paradis.processSnapshot.value', "値")} |`);
	lines.push('|---|---|');
	lines.push(`| ${localize('paradis.processSnapshot.version', "Para Code の版")} | ${cell(snapshot.paraCodeVersion)} |`);
	lines.push(`| OS | ${cell(snapshot.os)} |`);
	lines.push(`| ${localize('paradis.processSnapshot.totalMemory', "メモリの総量")} | ${formatGigabytes(snapshot.totalMemory)} GiB |`);
	lines.push(`| ${localize('paradis.processSnapshot.capturedAt', "取った時刻")} | ${cell(snapshot.capturedAt)} |`);
	const total = snapshot.rows.reduce((sum, row) => sum + row.memory, 0);
	lines.push(`| ${localize('paradis.processSnapshot.sum', "メモリの合計（全行）")} | ${formatMegabytes(total)} MB |`);
	lines.push('');
	lines.push(`| ${localize('paradis.processSnapshot.col.name', "名前")} | ${localize('paradis.processSnapshot.col.kind', "種類")} | CPU (%) | ${localize('paradis.processSnapshot.col.memory', "メモリ (MB)")} | ${localize('paradis.processSnapshot.col.metric', "指標")} | PID | ${localize('paradis.processSnapshot.col.parent', "親")} |`);
	lines.push('|---|---|---:|---:|---|---:|---:|');
	for (const row of snapshot.rows) {
		const indent = row.depth > 0 ? `${'\u3000'.repeat(row.depth - 1)}└ ` : '';
		lines.push(`| ${indent}${cell(row.name)} | ${cell(kindLabel(row.kind))} | ${row.cpu.toFixed(0)} | ${formatMegabytes(row.memory)} | ${metricLabel(row.memoryMetric)} | ${row.pid} | ${row.ppid} |`);
	}
	lines.push('');
	lines.push(localize('paradis.processSnapshot.metricNote', "指標: footprint は macOS の物理フットプリント（アクティビティモニタの「メモリ」と同じ。圧縮・スワップ分を含む）、RSS は常駐メモリ（圧縮分を含まない）です。"));
	for (const note of snapshot.notes) {
		lines.push('');
		lines.push(note);
	}
	lines.push('');
	return lines.join('\n');
}

// --- コピー・保存 ---------------------------------------------------------------------------

/** 伏せた Markdown をクリップボードへ書く（テストから呼ぶ）。 */
export async function paradisCopyProcessSnapshotMarkdown(service: { captureMarkdown(): Promise<string> }, clipboardService: { writeText(text: string): Promise<void> }): Promise<string> {
	const markdown = await service.captureMarkdown();
	await clipboardService.writeText(markdown);
	return markdown;
}

/** 保存の既定のファイル名（`para-code-processes-20261213-1234.md`。手元の時刻）。 */
export function paradisProcessSnapshotFileName(now: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `para-code-processes-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.md`;
}
