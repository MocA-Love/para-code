// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Bot のページの設定のタブの「定期実行」の節（`bots.runs.v1`。PC 側は paradisBotsMobileRuns.ts・paradisBotsMobileRunRequests.ts）
 * の読み方と送り方。スマホでは確かめることと切り替えだけ（一覧・次の時刻・前の結果を読む、止める・再開する、まだ走って
 * いない一回きりのタイマーを取りやめる）。作る・中身を変える・今すぐ走らせるは PC だけ。
 *
 * PC の返事は信用しない相手の値として、形と長さを確かめてから使う。
 */

export type BotRunTools = 'web' | 'readWeb' | 'bot';

/** 定期実行の 1 行（PC の `IParadisMobileBotRun`）。 */
export interface BotRun {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	readonly kind: 'repeat' | 'once';
	/** 繰り返しの時刻の文（PC の言葉）。 */
	readonly scheduleLabel?: string;
	/** 一回きりのタイマーの時刻。 */
	readonly at?: number;
	readonly done: boolean;
	readonly missed: boolean;
	readonly tools: BotRunTools;
	readonly prompt: string;
	readonly createdByAgent: boolean;
	readonly agentReviewPending: boolean;
	readonly nextRunAt?: number;
	readonly running: boolean;
	readonly lastRun?: {
		readonly status: string;
		/** 状態か理由の文（PC の言葉）。 */
		readonly label: string;
		readonly finishedAt?: number;
		readonly lastMessage?: string;
	};
}

export type BotRunAction = 'enable' | 'disable' | 'cancel';

/** 操作の結果。`confirm` は PC が確かめる本文を返した（同じ opId で `confirmed: true` を送り直す）。 */
export type BotRunActOutcome =
	| { readonly kind: 'applied'; readonly run?: BotRun }
	| { readonly kind: 'confirm'; readonly detail: string };

const MAX_RUNS = 50;
const MAX_NAME = 200;
const MAX_LABEL = 400;
const MAX_PROMPT = 2_000;
const MAX_MESSAGE = 8_000;

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function str(value: unknown, max: number): string | undefined {
	return typeof value === 'string' && value.length <= max ? value : undefined;
}

function time(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 1 行を読む。読めなければ undefined（その行だけ落とす）。 */
export function parseBotRun(value: unknown): BotRun | undefined {
	const input = record(value);
	const id = str(input?.id, MAX_NAME);
	const name = str(input?.name, MAX_NAME);
	const kind = input?.kind;
	const tools = input?.tools;
	if (input === undefined || id === undefined || id.length === 0 || name === undefined || typeof input.enabled !== 'boolean'
		|| (kind !== 'repeat' && kind !== 'once') || (tools !== 'web' && tools !== 'readWeb' && tools !== 'bot')) {
		return undefined;
	}
	const scheduleLabel = str(input.scheduleLabel, MAX_LABEL);
	const at = time(input.at);
	if (kind === 'once' && at === undefined) {
		return undefined;
	}
	const nextRunAt = time(input.nextRunAt);
	const last = record(input.lastRun);
	const lastStatus = str(last?.status, 40);
	const lastLabel = str(last?.label, MAX_LABEL);
	const finishedAt = time(last?.finishedAt);
	const lastMessage = str(last?.lastMessage, MAX_MESSAGE);
	return {
		id,
		name,
		enabled: input.enabled,
		kind,
		...(scheduleLabel !== undefined && kind === 'repeat' ? { scheduleLabel } : {}),
		...(at !== undefined && kind === 'once' ? { at } : {}),
		done: input.done === true,
		missed: input.missed === true,
		tools,
		prompt: str(input.prompt, MAX_PROMPT) ?? '',
		createdByAgent: input.createdByAgent === true,
		agentReviewPending: input.agentReviewPending === true,
		...(nextRunAt !== undefined ? { nextRunAt } : {}),
		running: input.running === true,
		...(lastStatus !== undefined && lastLabel !== undefined ? {
			lastRun: {
				status: lastStatus,
				label: lastLabel,
				...(finishedAt !== undefined ? { finishedAt } : {}),
				...(lastMessage !== undefined && lastMessage.length > 0 ? { lastMessage } : {}),
			},
		} : {}),
	};
}

export function parseBotRunsReply(value: unknown): readonly BotRun[] | undefined {
	const runs = record(value)?.runs;
	if (!Array.isArray(runs)) {
		return undefined;
	}
	return runs.slice(0, MAX_RUNS).map(parseBotRun).filter((run): run is BotRun => run !== undefined);
}

export function parseBotRunActReply(value: unknown): BotRunActOutcome | undefined {
	const input = record(value);
	if (input?.applied === true || input?.duplicate === true) {
		const run = parseBotRun(input.run);
		return { kind: 'applied', ...(run !== undefined ? { run } : {}) };
	}
	const detail = str(input?.detail, MAX_MESSAGE);
	return input?.needsConfirmation === true && detail !== undefined ? { kind: 'confirm', detail } : undefined;
}

// ---- 要求 ---------------------------------------------------------------------------------------

export const BOT_RUN_REQUEST_KINDS = Object.freeze({
	runs: 'botRuns',
	runAct: 'botRunAct',
});

export function botRunsRequest(botId: string) {
	return { t: BOT_RUN_REQUEST_KINDS.runs, botId };
}

export function botRunActRequest(opId: string, botId: string, runId: string, action: BotRunAction, confirmed: boolean) {
	return { t: BOT_RUN_REQUEST_KINDS.runAct, opId, botId, runId, action, ...(confirmed ? { confirmed: true } : {}) };
}

// ---- 表示 ---------------------------------------------------------------------------------------

/** 時刻（今日なら時刻だけ、ほかは月日つき。PC の `paradisBotPatrolTime` と同じ書き方）。 */
export function botRunClock(at: number, now: number): string {
	const date = new Date(at);
	const clock = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
	return date.toDateString() === new Date(now).toDateString() ? clock : `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}

export function botRunToolsLabel(tools: BotRunTools): string {
	switch (tools) {
		case 'web': return 'Web だけ';
		case 'readWeb': return '読む＋Web';
		case 'bot': return '会話と同じ権限';
	}
}

/** 一覧の行の補足（いつ走るか）。 */
export function botRunWhenLine(run: BotRun, now: number): string {
	const when = run.kind === 'once' && run.at !== undefined ? `一回きり · ${botRunClock(run.at, now)}` : run.scheduleLabel ?? '';
	if (run.running) {
		return `${when} · 実行中`;
	}
	if (run.done) {
		return `${when} · 済み`;
	}
	if (run.missed) {
		return `${when} · 無効のまま時刻を過ぎました`;
	}
	if (!run.enabled) {
		return run.agentReviewPending ? `${when} · エージェントが作成・未確認` : `${when} · 止めています`;
	}
	return run.kind === 'repeat' && run.nextRunAt !== undefined ? `${when} · 次は ${botRunClock(run.nextRunAt, now)}` : when;
}

/** 一覧の行の 2 行目（前の結果）。無ければ undefined。 */
export function botRunLastLine(run: BotRun, now: number): string | undefined {
	const last = run.lastRun;
	if (last === undefined) {
		return undefined;
	}
	return last.finishedAt !== undefined ? `前回 ${botRunClock(last.finishedAt, now)} ${last.label}` : `前回 ${last.label}`;
}

/** 一覧の並び: これから走るもの（繰り返しと、まだ走っていないタイマー）と、済んだタイマー（新しい順）。 */
export function botRunGroups(runs: readonly BotRun[]): { readonly upcoming: readonly BotRun[]; readonly done: readonly BotRun[] } {
	return {
		upcoming: runs.filter(run => !run.done),
		done: runs.filter(run => run.done).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
	};
}

/** スイッチを出してよいか（済んだ・時刻を過ぎたタイマーは切り替えても走らない）。 */
export function botRunCanToggle(run: BotRun): boolean {
	return !run.done && !run.missed;
}

/** 取りやめを出してよいか（PC と同じ規則: まだ走っていない一回きりのタイマーだけ）。 */
export function botRunCanCancel(run: BotRun): boolean {
	return run.kind === 'once' && !run.done && !run.running;
}

/** 断られたときの文。PC が断った文（`refused`）はそのまま出す。 */
export function botRunRefusalText(code: string | undefined, message: string | undefined): string {
	switch (code) {
		case 'refused': return message !== undefined && message.length > 0 ? message : 'PC が受け付けませんでした';
		case 'disabled': return 'PC で Bot がオフになっています';
		case 'not_found': return 'この定期実行は消えています';
		case 'not_cancellable': return '取りやめられるのは、まだ走っていない一回きりのタイマーだけです';
		case 'running': return 'タイマーは今動いています。PC で止めてください';
		case 'invalid': return '送れない内容でした';
		default: return 'PC に届きませんでした';
	}
}
