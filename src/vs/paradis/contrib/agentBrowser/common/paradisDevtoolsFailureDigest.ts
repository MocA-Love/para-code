/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 内蔵ブラウザの道具（chrome-devtools-mcp）の失敗を、Sentry のエラーとして 1 回ずつ送らず、ペインの 1 回の利用につき
// 1 件にまとめる（Sentry 2026-12-19 の上位 1: 道具の失敗の記録がエラーの月の枠の 5 割を使っていた）。
//
// 1 回の利用は、ペインが道具を呼び始めてから、そのペインの呼び出しが {@link PARADIS_DEVTOOLS_USE_IDLE_MS} 途切れるまで。
// 途切れたとき、その間の失敗がしきい値（{@link paradisShouldReportDevtoolsUse}）を超えていればエラーを 1 件送る（道具の名前・
// 失敗の種類・回数の上位を載せる）。超えない利用は数えるだけにする。
// 失敗の回数は、別に枠の無い transaction（`para.agentBrowser.usage`）へ毎回数える。
//
// 送るのは決まった語（操作の名前・道具の名前・関所の理由）と回数・ミリ秒だけ。ペインの鍵は台帳の鍵にしか使わない。

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { isParadisSentryScrubbedWord } from '../../sentry/common/paradisSentryDiagnostics.js';

/** プロキシが送っていた 1 回の失敗（operation は `devtools-tool-error-<kind>` など）。 */
export interface IParadisDevtoolsToolFailure {
	readonly operation: string;
	/** `safe_tool_name`・`safe_agent_tool`・`safe_gate_reason`・`safe_cdp_method` などの決まった語。 */
	readonly extra: Readonly<Record<string, unknown>>;
}

/** タイマーの差し替え口（テスト用）。 */
export interface IParadisDevtoolsFailureDigestClock {
	now(): number;
	setTimeout(callback: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

const defaultClock: IParadisDevtoolsFailureDigestClock = {
	now: () => Date.now(),
	setTimeout: (callback, ms) => {
		const handle = setTimeout(callback, ms);
		// まとめを待つためにプロセスを残さない
		(handle as { unref?: () => void }).unref?.();
		return handle;
	},
	clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** 1 回の利用の区切り: このペインの呼び出しがこれだけ途切れたら、利用が終わったとみなす。 */
export const PARADIS_DEVTOOLS_USE_IDLE_MS = 10 * 60_000;
/** 1 回の利用の長さの上限。呼び出しが途切れなくても、これだけ経ったら一度送って数え直す（終了時に失われる分を減らす）。 */
export const PARADIS_DEVTOOLS_USE_MAX_MS = 60 * 60_000;
/** 同時に数えるペインの上限。超えたら最も古い利用を閉じる。 */
const MAX_PANES = 32;
/** 1 つの台帳（種類・道具など）で数える語の数の上限。超えた語は `other` へ寄せる。 */
const MAX_KEYS = 24;
/** まとめに載せる上位の数。 */
const TOP_KINDS = 8;
const TOP_TOOLS = 8;
const TOP_REASONS = 4;

/**
 * 失敗のあった利用のうち、エラーとして送るもののしきい値。どちらかを満たせば送る。
 *
 * - 失敗が {@link PARADIS_DEVTOOLS_REPORT_MIN_FAILURES} 回以上: 2026-12 の抜き取り 20 件は 1 件あたり 1〜42 回（平均 12 回）。
 *   通信や子プロセスが壊れた利用は失敗が続くので数十回になり、エージェントのふつうの押し間違い・時間切れは数回で収まる。
 * - 失敗が {@link PARADIS_DEVTOOLS_REPORT_MIN_RATIO_FAILURES} 回以上で、呼び出しの
 *   {@link PARADIS_DEVTOOLS_REPORT_MIN_RATIO} 以上が失敗: 短い利用でも、呼び出しの半分が失敗するならページか通信が壊れている。
 *
 * 失敗 1〜2 回だけの利用（抜き取り 20 件中 4 件が 1 回）はエラーにせず、{@link IParadisDevtoolsFailureDigestOptions.noteUse} で
 * 数えるだけにする。失敗の回数そのものは、どの利用でも tally で数えている。
 */
export const PARADIS_DEVTOOLS_REPORT_MIN_FAILURES = 10;
export const PARADIS_DEVTOOLS_REPORT_MIN_RATIO_FAILURES = 3;
export const PARADIS_DEVTOOLS_REPORT_MIN_RATIO = 0.5;

/** 失敗 `failures` 回・呼び出し `calls` 回の利用をエラーとして送るか。 */
export function paradisShouldReportDevtoolsUse(failures: number, calls: number): boolean {
	if (failures >= PARADIS_DEVTOOLS_REPORT_MIN_FAILURES) {
		return true;
	}
	return failures >= PARADIS_DEVTOOLS_REPORT_MIN_RATIO_FAILURES && failures >= Math.max(calls, failures) * PARADIS_DEVTOOLS_REPORT_MIN_RATIO;
}

/** 送り先。`extra` は `safe_` の欄だけ。 */
export type ParadisDevtoolsFailureSummarySender = (extra: Record<`safe_${string}`, string | number>) => void;

export interface IParadisDevtoolsFailureDigestOptions {
	/** 1 回の利用の失敗のまとめを送る（エラー 1 件）。 */
	readonly send: ParadisDevtoolsFailureSummarySender;
	/**
	 * 失敗 1 回ごとに呼ぶ（枠の無い集計へ数える）。`kind` は operation から `devtools-` を除き `-` を `_` にしたもの
	 * （`tool_error_protocol_error`）、`tool` は子プロセスの道具の名前。
	 */
	readonly tally?: (kind: string, tool: string) => void;
	/** 失敗のあった利用が終わるたびに呼ぶ。`reported` はしきい値を超えてエラーとして送ったか。 */
	readonly noteUse?: (reported: boolean) => void;
	readonly clock?: IParadisDevtoolsFailureDigestClock;
	readonly idleMs?: number;
	readonly maxUseMs?: number;
}

interface IPaneUse {
	readonly startedAt: number;
	lastActivityAt: number;
	calls: number;
	failures: number;
	firstFailureAt: number | undefined;
	lastFailureAt: number | undefined;
	firstKind: string | undefined;
	firstTool: string | undefined;
	maxDurationMs: number;
	readonly kinds: Map<string, number>;
	readonly tools: Map<string, number>;
	readonly agentTools: Map<string, number>;
	readonly gateReasons: Map<string, number>;
	readonly cdpMethods: Map<string, number>;
	timer: unknown;
}

/**
 * ペインごとの道具の利用を数え、利用が終わったときに失敗を 1 件にまとめて送る（shared process に 1 つ）。
 * どのメソッドも例外を外へ出さない。
 */
export class ParadisDevtoolsFailureDigest implements IDisposable {

	private readonly uses = new Map<string, IPaneUse>();
	private readonly clock: IParadisDevtoolsFailureDigestClock;
	private readonly idleMs: number;
	private readonly maxUseMs: number;
	private disposed = false;

	constructor(private readonly options: IParadisDevtoolsFailureDigestOptions) {
		this.clock = options.clock ?? defaultClock;
		this.idleMs = options.idleMs ?? PARADIS_DEVTOOLS_USE_IDLE_MS;
		this.maxUseMs = options.maxUseMs ?? PARADIS_DEVTOOLS_USE_MAX_MS;
	}

	/** ペインが道具を呼んだ（利用の始まり・続き）。 */
	noteCall(pane: string): void {
		this.guard(() => {
			this.use(pane).calls++;
		});
	}

	/** 道具が失敗した。 */
	noteFailure(pane: string, failure: IParadisDevtoolsToolFailure): void {
		this.guard(() => {
			const use = this.use(pane);
			const now = this.clock.now();
			const kind = failureKind(failure);
			const tool = safeWord(failure.extra.safe_tool_name);
			if (typeof failure.extra.duration_ms === 'number' && Number.isFinite(failure.extra.duration_ms)) {
				use.maxDurationMs = Math.max(use.maxDurationMs, Math.round(failure.extra.duration_ms));
			}
			use.failures++;
			use.firstFailureAt ??= now;
			use.lastFailureAt = now;
			use.firstKind ??= kind;
			use.firstTool ??= tool;
			bump(use.kinds, kind);
			bump(use.tools, tool);
			if (typeof failure.extra.safe_agent_tool === 'string') {
				bump(use.agentTools, safeWord(failure.extra.safe_agent_tool));
			}
			if (typeof failure.extra.safe_gate_reason === 'string' && failure.extra.safe_gate_reason !== 'none') {
				bump(use.gateReasons, safeWord(failure.extra.safe_gate_reason));
			}
			if (typeof failure.extra.safe_cdp_method === 'string') {
				const method = failure.extra.safe_cdp_method;
				bump(use.cdpMethods, /^[A-Z][A-Za-z]{0,31}\.[a-z][A-Za-z]{0,63}$/.test(method) && !isParadisSentryScrubbedWord(method) ? method : 'other');
			}
			try {
				this.options.tally?.(kind.replace(/-/g, '_'), tool);
			} catch {
				// 集計の失敗で、まとめを止めない
			}
		});
	}

	/** 利用中のペインをすべて閉じ、失敗があったものを送る。 */
	flush(): void {
		this.guard(() => {
			for (const pane of [...this.uses.keys()]) {
				this.close(pane);
			}
		});
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.flush();
		this.disposed = true;
	}

	private use(pane: string): IPaneUse {
		const now = this.clock.now();
		let use = this.uses.get(pane);
		if (use === undefined) {
			if (this.uses.size >= MAX_PANES) {
				const oldest = [...this.uses].sort(([, a], [, b]) => a.lastActivityAt - b.lastActivityAt)[0]?.[0];
				if (oldest !== undefined) {
					this.close(oldest);
				}
			}
			use = {
				startedAt: now, lastActivityAt: now, calls: 0, failures: 0, firstFailureAt: undefined, lastFailureAt: undefined,
				firstKind: undefined, firstTool: undefined, maxDurationMs: 0, kinds: new Map(), tools: new Map(), agentTools: new Map(), gateReasons: new Map(), cdpMethods: new Map(), timer: undefined,
			};
			this.uses.set(pane, use);
		}
		use.lastActivityAt = now;
		if (use.timer === undefined) {
			this.arm(pane, use, this.idleMs);
		}
		return use;
	}

	/** 途切れを確かめるタイマー。呼び出しのたびに張り直さず、鳴ったときに残りの時間だけ張り直す。 */
	private arm(pane: string, use: IPaneUse, ms: number): void {
		use.timer = this.clock.setTimeout(() => {
			use.timer = undefined;
			if (this.uses.get(pane) !== use) {
				return;
			}
			const now = this.clock.now();
			const idleLeft = this.idleMs - (now - use.lastActivityAt);
			const useLeft = this.maxUseMs - (now - use.startedAt);
			if (idleLeft <= 0 || useLeft <= 0) {
				this.guard(() => this.close(pane));
			} else {
				this.arm(pane, use, Math.min(idleLeft, useLeft));
			}
		}, ms);
	}

	private close(pane: string): void {
		const use = this.uses.get(pane);
		if (use === undefined) {
			return;
		}
		this.uses.delete(pane);
		if (use.timer !== undefined) {
			this.clock.clearTimeout(use.timer);
			use.timer = undefined;
		}
		if (use.failures === 0 || this.disposed) {
			return;
		}
		const reported = paradisShouldReportDevtoolsUse(use.failures, use.calls);
		try {
			this.options.noteUse?.(reported);
		} catch {
			// 集計の失敗で、まとめを止めない
		}
		if (!reported) {
			return;
		}
		const extra: Record<`safe_${string}`, string | number> = {
			safe_failures: use.failures,
			safe_calls: use.calls,
			safe_first_kind: use.firstKind ?? 'other',
			safe_first_tool: use.firstTool ?? 'other',
			safe_kinds: format(top(use.kinds, TOP_KINDS)),
			safe_tools: format(top(use.tools, TOP_TOOLS)),
			safe_use_ms: Math.max(0, Math.round(use.lastActivityAt - use.startedAt)),
			safe_failure_span_ms: Math.max(0, Math.round((use.lastFailureAt ?? 0) - (use.firstFailureAt ?? 0))),
			safe_max_duration_ms: use.maxDurationMs,
		};
		if (use.agentTools.size > 0) {
			extra.safe_agent_tools = format(top(use.agentTools, TOP_TOOLS));
		}
		if (use.gateReasons.size > 0) {
			extra.safe_gate_reasons = format(top(use.gateReasons, TOP_REASONS));
		}
		if (use.cdpMethods.size > 0) {
			extra.safe_cdp_methods = format(top(use.cdpMethods, TOP_REASONS));
		}
		this.options.send(extra);
	}

	private guard(callback: () => void): void {
		if (this.disposed) {
			return;
		}
		try {
			callback();
		} catch {
			// 診断は道具の結果を変えない
		}
	}
}

/**
 * 決まった語の形（小文字・数字・`_`・`-`）だけを通す。ほかは `other`。Sentry が値ごと消す語（`authority-changed` の
 * `auth` など）も `other` にする。まとめは語を `,` でつないだ 1 つの値なので、1 語で欄の全体が消えてしまう。
 */
function safeWord(value: unknown): string {
	return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value) && !isParadisSentryScrubbedWord(value) ? value : 'other';
}

/**
 * 失敗の種類。operation から `devtools-` を除いたもの（`tool-error-protocol-error`）。時間切れは止まった呼び出し
 * （`initialize` は子プロセスの起動、`tools/call` は道具の呼び出し）を、JSON-RPC のエラーはその番号を付けて分ける。
 */
function failureKind(failure: IParadisDevtoolsToolFailure): string {
	const kind = failure.operation.startsWith('devtools-') ? failure.operation.slice('devtools-'.length) : failure.operation;
	if (kind === 'call-timeout' && typeof failure.extra.safe_method === 'string') {
		const method = failure.extra.safe_method === 'tools/call' ? 'tools-call' : failure.extra.safe_method === 'initialize' ? 'initialize' : 'other';
		return `${kind}-${method}`;
	}
	if (kind === 'rpc-error' && typeof failure.extra.safe_rpc_code === 'number' && Number.isSafeInteger(failure.extra.safe_rpc_code)) {
		return `${kind}-${Math.min(Math.abs(failure.extra.safe_rpc_code), 99_999)}`;
	}
	return safeWord(kind);
}

function bump(map: Map<string, number>, key: string): void {
	const slot = map.has(key) || map.size < MAX_KEYS ? key : 'other';
	map.set(slot, (map.get(slot) ?? 0) + 1);
}

function top(map: Map<string, number>, limit: number): [string, number][] {
	return [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit);
}

function format(entries: readonly [string, number][]): string {
	return entries.map(([key, count]) => `${key}=${count}`).join(',');
}
