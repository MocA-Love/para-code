// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * スマホの Bot の画面（`bots.page.v1`。PC 側は paradisBotsMobileProtocol.ts・paradisBotsMobileRequests.ts）の読み方と送り方。
 *
 * PC が `bots.page.v1` を広告していて、State に `bots` が届いているときだけ使う（設定 `paradis.bots.enabled` がオフの PC は
 * `bots` を送らない）。一覧は State の `bots`、項目・提案・ファイルは fs の要求で取る。Bot の問いへの答えはここに無い
 * （要対応の台帳の経路 `answerHumanAsk` を、台帳の鍵 `bot:<uid>.<eventId>` で呼ぶ）。
 *
 * 形は PC の型と同じ。PC のモジュールは型でも読まない（VS Code の土台まで型検査に入ってしまうため。humanAsks.ts と同じ）。
 */

import type { AgentChatMessage, AgentQuestionAnswer } from '../../store.js';

/** State に載る Bot 1 つ（PC の `IParadisMobileBot`）。 */
export interface MobileBot {
	readonly id: string;
	readonly name: string;
	readonly agent: string;
	readonly modelId?: string;
	readonly effortId?: string;
	readonly permissionId?: string;
	readonly faceColor: BotFaceColor;
	readonly faceShape: BotFaceShape;
	readonly paused: boolean;
	readonly pinned: boolean;
	/** 要対応（PC の「あなたの番」）の数。 */
	readonly needsYou: number;
	readonly openItems: number;
	readonly openSuggestions: number;
	/** `stopped`・`idle`・`working`・`patrolling`（知らない値もそのまま）。 */
	readonly activity: string;
	readonly lastActivityAt: number;
	/** 会話が眠っている（PC の帯の「眠っています」。`bots.status.v1` の PC だけが送る）。 */
	readonly sleeping?: true;
	/** 会話のエージェントが止まっている理由（`bots.status.v1` の PC だけが、`activity` が `idle` のときに送る）。 */
	readonly halt?: BotHalt;
}

/** {@link MobileBot.halt}（PC の `ParadisBotPaneHalt`）。 */
export type BotHalt =
	| { readonly kind: 'notFound' }
	| { readonly kind: 'exited'; readonly exitCode?: number }
	| { readonly kind: 'needsUser' };

export const BOT_FACE_COLORS = ['blue', 'teal', 'green', 'amber', 'pink', 'violet', 'red', 'orange'] as const;
export const BOT_FACE_SHAPES = ['circle', 'squircle', 'hex', 'blob', 'drop', 'penta'] as const;
export type BotFaceColor = typeof BOT_FACE_COLORS[number];
export type BotFaceShape = typeof BOT_FACE_SHAPES[number];

/** 項目の一覧の 1 行（PC の `IParadisMobileBotItemRow`）。 */
export interface BotItemRow {
	readonly uid: string;
	readonly number: number;
	readonly title: string;
	readonly status: string;
	/** 要対応（Bot の問いが待っている）。 */
	readonly waits: boolean;
	readonly snoozedUntil?: number;
	readonly lastActivityAt: number;
	readonly closedAt?: number;
}

export interface BotItemEvent {
	readonly id: number;
	readonly kind: string;
	readonly actor: string;
	readonly at: number;
	readonly text?: string;
	readonly from?: string;
	readonly to?: string;
	readonly note?: string;
	readonly until?: number;
}

export interface BotItemLink {
	readonly kind: string;
	readonly ref: string;
}

/** 項目のページ（PC の `paradisMobileBotItemPage` の形のうち、画面で使う欄）。 */
export interface BotItemPage extends BotItemRow {
	readonly botId: string;
	readonly description?: string;
	readonly doneMeans?: string;
	readonly closeNote?: string;
	/** 今の問いのイベント（台帳の鍵 `bot:<uid>.<eventId>` に使う）。 */
	readonly askEventId?: number;
	readonly links: readonly BotItemLink[];
	readonly events: readonly BotItemEvent[];
	/** 知らない状態の項目（読み取り専用）。 */
	readonly locked: boolean;
}

export interface BotSuggestion {
	readonly id: string;
	readonly title: string;
	readonly request: string;
	readonly state: string;
	readonly createdAt: number;
}

export type BotItemAction =
	| { readonly action: 'comment'; readonly text: string }
	| { readonly action: 'done' | 'cancel' | 'unsnooze' }
	| { readonly action: 'snooze'; readonly until: number };

/** 設定の変更（欄の名前は PC の update_bot と同じ）。 */
export interface BotChanges {
	readonly name?: string;
	readonly agent?: string;
	/** null は既定へ戻す。 */
	readonly permission?: string | null;
	readonly pinned?: boolean;
	readonly paused?: boolean;
}

export type BotUpdateOutcome =
	| { readonly kind: 'applied' }
	| { readonly kind: 'confirm'; readonly detail: string; readonly wider: boolean };

const MAX_BOTS = 50;
const MAX_ITEMS = 200;
const MAX_EVENTS = 100;
const MAX_SUGGESTIONS = 100;
const MAX_NAME = 64;
const MAX_TEXT = 20_000;
const MAX_FILE = 1_000_000;

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function str(value: unknown, max: number): string | undefined {
	return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

function num(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function count(value: unknown): number {
	const value_ = num(value);
	return value_ !== undefined && value_ > 0 ? Math.floor(value_) : 0;
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
	return (value !== undefined ? { [key]: value } : {}) as { [P in K]?: V };
}

// ---- State --------------------------------------------------------------------------------------

function parseBot(value: unknown): MobileBot | undefined {
	const input = record(value);
	const id = str(input?.id, 200);
	const name = str(input?.name, MAX_NAME);
	if (input === undefined || id === undefined || name === undefined) {
		return undefined;
	}
	const faceColor = BOT_FACE_COLORS.find(color => color === input.faceColor) ?? 'blue';
	const faceShape = BOT_FACE_SHAPES.find(shape => shape === input.faceShape) ?? 'circle';
	return {
		id,
		name,
		agent: str(input.agent, 40) ?? 'claude',
		...optional('modelId', str(input.modelId, 200)),
		...optional('effortId', str(input.effortId, 200)),
		...optional('permissionId', str(input.permissionId, 200)),
		faceColor,
		faceShape,
		paused: input.paused === true,
		pinned: input.pinned === true,
		needsYou: count(input.needsYou),
		openItems: count(input.openItems),
		openSuggestions: count(input.openSuggestions),
		activity: str(input.activity, 40) ?? 'stopped',
		lastActivityAt: num(input.lastActivityAt) ?? 0,
		...(input.sleeping === true ? { sleeping: true as const } : {}),
		...optional('halt', parseBotHalt(input.halt)),
	};
}

/** 止まっている理由。知らない種類は無いものとして読む（帯の文が「待機中」に戻るだけ）。 */
function parseBotHalt(value: unknown): BotHalt | undefined {
	const input = record(value);
	switch (input?.kind) {
		case 'notFound': return { kind: 'notFound' };
		case 'needsUser': return { kind: 'needsUser' };
		case 'exited': {
			const exitCode = num(input.exitCode);
			return exitCode !== undefined && Number.isInteger(exitCode) ? { kind: 'exited', exitCode } : { kind: 'exited' };
		}
		default: return undefined;
	}
}

/** State の `bots`。配列でなければ undefined（届いていない）、壊れた 1 件だけを捨てる。同じ id は先の 1 件だけ。 */
export function parseMobileBots(value: unknown): MobileBot[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const seen = new Set<string>();
	const bots: MobileBot[] = [];
	for (const entry of value.slice(0, MAX_BOTS)) {
		const bot = parseBot(entry);
		if (bot !== undefined && !seen.has(bot.id)) {
			seen.add(bot.id);
			bots.push(bot);
		}
	}
	return bots;
}

/** ターミナルの行の `botId`。短い文字列でなければ undefined。 */
export function parseTerminalBotId(value: unknown): string | undefined {
	return str(value, 200);
}

/** 下書きを入力欄の書きかけの後ろへ足す（書きかけは消さない。PC の insertDraft と同じく空行を挟む）。 */
export function appendBotDraft(current: string, text: string): string {
	return current.trim().length === 0 ? text : `${current.replace(/\s+$/, '')}\n\n${text}`;
}

/** その Bot のペイン（State の `botId` が付いたターミナル）。 */
export function botPaneOf<T extends { readonly botId?: string }>(terminals: readonly T[], botId: string): T | undefined {
	return terminals.find(terminal => terminal.botId === botId);
}

/** PC の画面の節に並べる順（ピン留め → 台帳の順）と、一時停止中の Bot（畳む）。 */
export function botSectionRows(bots: readonly MobileBot[], query: string): { readonly active: MobileBot[]; readonly paused: MobileBot[] } {
	const needle = query.trim().toLowerCase();
	const matched = needle.length === 0 ? bots : bots.filter(bot => bot.name.toLowerCase().includes(needle));
	const ordered = [...matched.filter(bot => bot.pinned), ...matched.filter(bot => !bot.pinned)];
	return { active: ordered.filter(bot => !bot.paused), paused: ordered.filter(bot => bot.paused) };
}

/**
 * 行の名前の下に出す今の様子（PC の帯の `paradisBotStatusLine` と同じ順。PC の「あなたの番」はスマホでは「要対応」、
 * 「停止中」は「一時停止中」）。`sleeping`・`halt` は `bots.status.v1` の PC だけが送るので、古い PC では今までの文のまま。
 */
export function botStatusLine(bot: Pick<MobileBot, 'paused' | 'needsYou' | 'activity' | 'sleeping' | 'halt'>): string {
	if (bot.paused) {
		return '一時停止中';
	}
	if (bot.needsYou > 0) {
		return `${bot.needsYou} 件が要対応`;
	}
	// 会話が眠っていれば、見回りのペインが動いていても会話の状態を主にする（PC の帯と同じ）
	const asleep = bot.sleeping === true;
	switch (bot.activity) {
		case 'working': return '作業中';
		case 'patrolling': return asleep ? '眠っています・見回り中' : '見回り中';
		case 'idle': return asleep ? '眠っています' : botHaltLine(bot.halt) ?? '待機中';
		default: return asleep ? '眠っています' : '起動していません';
	}
}

function botHaltLine(halt: BotHalt | undefined): string | undefined {
	switch (halt?.kind) {
		case 'notFound': return '見つかりません';
		case 'exited': return halt.exitCode !== undefined && halt.exitCode !== 0 ? `終了しました（コード ${halt.exitCode}）` : '終了しました';
		case 'needsUser': return '操作が要ります';
		default: return undefined;
	}
}

/**
 * 顔の様子（PC の `ParadisBotFaceState`）。`idle` 待機中・`work` 作業中・`patrol` 見回り中・`ask` 要対応・`need` 操作が要る・
 * `halt` 終了した・見つからない・`sleep` 眠っている・`off` 起動していない・`paused` 一時停止中。
 */
export type BotFaceState = 'idle' | 'work' | 'patrol' | 'ask' | 'need' | 'halt' | 'sleep' | 'off' | 'paused';

/**
 * 顔の様子を決める（PC の `paradisBotFaceState` と同じ順）。`statusKnown` は PC が `bots.status.v1` を広告しているか。
 * 広告しない古い PC は眠っているかを送らないので、止まっている Bot を「起動していない」と決められない。そのときは
 * undefined を返し、今までの顔（開いた目。一時停止中だけ薄い）のままにする。
 */
export function botFaceState(bot: Pick<MobileBot, 'paused' | 'needsYou' | 'activity' | 'sleeping' | 'halt'>, statusKnown: boolean): BotFaceState | undefined {
	if (!statusKnown) {
		return undefined;
	}
	if (bot.paused) {
		return 'paused';
	}
	if (bot.needsYou > 0) {
		return 'ask';
	}
	switch (bot.activity) {
		case 'working': return 'work';
		// 眠っている会話の横で見回りが動いているときも見回りの顔（文の方が両方を出す）
		case 'patrolling': return 'patrol';
		case 'idle':
			if (bot.sleeping === true) {
				return 'sleep';
			}
			switch (bot.halt?.kind) {
				case 'needsUser': return 'need';
				case 'exited':
				case 'notFound': return 'halt';
				default: return 'idle';
			}
		default: return bot.sleeping === true ? 'sleep' : 'off';
	}
}

/** エージェントの呼び名。 */
export function botAgentLabel(agent: string): string {
	switch (agent) {
		case 'claude': return 'Claude Code';
		case 'codex': return 'Codex';
		case 'opencode': return 'OpenCode';
		case 'antigravity': return 'Antigravity';
		default: return agent;
	}
}

// ---- 項目 ---------------------------------------------------------------------------------------

/** 項目の状態の呼び名（PC の `paradisBotItemStatusLabel` と同じ。「あなたの番」はスマホでは「要対応」）。 */
export function botItemStatusLabel(status: string): string {
	switch (status) {
		case 'planned': return '予定';
		case 'working': return '進行中';
		case 'waiting': return '外の返事待ち';
		case 'needs_you': return '要対応';
		case 'done': return '完了';
		case 'canceled': return '取り消し';
		default: return status;
	}
}

export function isBotItemClosed(item: Pick<BotItemRow, 'status' | 'closedAt'>): boolean {
	return item.closedAt !== undefined || item.status === 'done' || item.status === 'canceled';
}

export interface BotItemGroups {
	readonly you: BotItemRow[];
	readonly working: BotItemRow[];
	readonly planned: BotItemRow[];
	readonly snoozed: BotItemRow[];
	readonly closed: BotItemRow[];
}

/** 項目のタブの群（PC の `paradisBotItemGroups` と同じ分け方。新しく動いた順）。 */
export function botItemGroups(rows: readonly BotItemRow[], now: number): BotItemGroups {
	const sorted = [...rows].sort((a, b) => b.lastActivityAt - a.lastActivityAt || b.number - a.number);
	const groups: BotItemGroups = { you: [], working: [], planned: [], snoozed: [], closed: [] };
	for (const row of sorted) {
		if (isBotItemClosed(row)) {
			groups.closed.push(row);
		} else if (row.snoozedUntil !== undefined && row.snoozedUntil > now) {
			groups.snoozed.push(row);
		} else if (row.waits) {
			groups.you.push(row);
		} else if (row.status === 'planned') {
			groups.planned.push(row);
		} else {
			groups.working.push(row);
		}
	}
	return groups;
}

/** 台帳の鍵の頭（`bot:<uid>.`）。問いを聞き直すと `eventId` が変わるので、頭で探す。 */
export function botAskKeyPrefix(uid: string): string {
	return `bot:${uid}.`;
}

/** 台帳の 1 件のうち、その項目の問い（無ければ undefined）。 */
export function botAskFor<T extends { readonly key: string }>(asks: readonly T[], uid: string): T | undefined {
	const prefix = botAskKeyPrefix(uid);
	return asks.find(ask => ask.key.startsWith(prefix));
}

/** 記録 1 件の文（誰が何をしたか）。 */
export function botItemEventLine(event: BotItemEvent): string {
	const who = event.actor === 'owner' ? 'あなた' : event.actor === 'bot' ? 'Bot' : 'Para Code';
	switch (event.kind) {
		case 'made': return `${who}が作りました`;
		case 'edited': return `${who}が書き換えました`;
		case 'status': return `${who}が「${botItemStatusLabel(event.to ?? '')}」にしました${event.note !== undefined ? `: ${event.note}` : ''}`;
		case 'commented': return `${who}: ${event.text ?? ''}`;
		case 'linked': return `${who}がリンクを足しました`;
		case 'snoozed': return event.until !== undefined ? `${who}が後回しにしました` : `${who}が後回しを解きました`;
		default: return `${who}: ${event.kind}`;
	}
}

function parseItemRow(value: unknown): BotItemRow | undefined {
	const input = record(value);
	const uid = str(input?.uid, 200);
	const number = num(input?.number);
	const title = str(input?.title, 400);
	const status = str(input?.status, 40);
	if (input === undefined || uid === undefined || number === undefined || title === undefined || status === undefined) {
		return undefined;
	}
	return {
		uid,
		number,
		title,
		status,
		waits: input.waits === true,
		...optional('snoozedUntil', num(input.snoozedUntil)),
		lastActivityAt: num(input.lastActivityAt) ?? 0,
		...optional('closedAt', num(input.closedAt)),
	};
}

/** botItems の応答。形が違えば undefined。 */
export function parseBotItemsReply(value: unknown): BotItemRow[] | undefined {
	const input = record(value);
	if (!Array.isArray(input?.items)) {
		return undefined;
	}
	return input.items.slice(0, MAX_ITEMS).map(parseItemRow).filter((row): row is BotItemRow => row !== undefined);
}

/**
 * botItemAct の応答（変わった後の行）。同じ opId の再送には、PC が 1 回目の返事に `duplicate: true` を足して返す。
 * 返事の中身があればそれを使い、中身の無い `duplicate`（古い PC）は `'duplicate'`（呼ぶ側が読み直して確かめる）。
 */
export function parseBotItemActReply(value: unknown): BotItemRow | 'duplicate' | undefined {
	const input = record(value);
	const row = parseItemRow(input?.item);
	return row ?? (input?.duplicate === true ? 'duplicate' : undefined);
}

function parseEvent(value: unknown): BotItemEvent | undefined {
	const input = record(value);
	const id = num(input?.id);
	const kind = str(input?.kind, 40);
	const at = num(input?.at);
	if (input === undefined || id === undefined || kind === undefined || at === undefined) {
		return undefined;
	}
	return {
		id,
		kind,
		actor: str(input.actor, 20) ?? 'system',
		at,
		...optional('text', str(input.text, MAX_TEXT)),
		...optional('from', str(input.from, 40)),
		...optional('to', str(input.to, 40)),
		...optional('note', str(input.note, MAX_TEXT)),
		...optional('until', num(input.until)),
	};
}

/** botItem の応答（項目のページ）。 */
export function parseBotItemReply(value: unknown): BotItemPage | undefined {
	const item = record(record(value)?.item);
	const row = parseItemRow(item === undefined ? undefined : { ...item, waits: item.status === 'needs_you' && record(item.ask) !== undefined });
	const botId = str(item?.botId, 200);
	if (item === undefined || row === undefined || botId === undefined) {
		return undefined;
	}
	const links = Array.isArray(item.links) ? item.links.map(record).flatMap(link => {
		const kind = str(link?.kind, 20);
		const ref = str(link?.ref, 2_000);
		return kind !== undefined && ref !== undefined ? [{ kind, ref }] : [];
	}) : [];
	const events = Array.isArray(item.events) ? item.events.slice(-MAX_EVENTS).map(parseEvent).filter((event): event is BotItemEvent => event !== undefined) : [];
	return {
		...row,
		botId,
		...optional('description', str(item.description, MAX_TEXT)),
		...optional('doneMeans', str(item.doneMeans, MAX_TEXT)),
		...optional('closeNote', str(item.closeNote, MAX_TEXT)),
		...optional('askEventId', num(record(item.ask)?.eventId)),
		links,
		events,
		locked: item.locked === true,
	};
}

function parseSuggestion(value: unknown): BotSuggestion | undefined {
	const input = record(value);
	const id = str(input?.id, 200);
	const title = str(input?.title, 400);
	const request = str(input?.request, MAX_TEXT);
	if (input === undefined || id === undefined || title === undefined || request === undefined) {
		return undefined;
	}
	return { id, title, request, state: str(input.state, 40) ?? 'open', createdAt: num(input.createdAt) ?? 0 };
}

/** botSuggestions の応答（開いている提案だけ）。 */
export function parseBotSuggestionsReply(value: unknown): BotSuggestion[] | undefined {
	const input = record(value);
	if (!Array.isArray(input?.suggestions)) {
		return undefined;
	}
	return input.suggestions.slice(0, MAX_SUGGESTIONS).map(parseSuggestion).filter((entry): entry is BotSuggestion => entry !== undefined && entry.state === 'open');
}

/** botSuggestionAct の応答。再送の扱いは {@link parseBotItemActReply} と同じ。 */
export function parseBotSuggestionActReply(value: unknown): BotSuggestion | 'duplicate' | undefined {
	const input = record(value);
	return parseSuggestion(input?.suggestion) ?? (input?.duplicate === true ? 'duplicate' : undefined);
}

/** botFile の応答。`conflict` はほかの場所が書き換えていた（書いていない。`text` は今の中身）。 */
export function parseBotFileReply(value: unknown): { readonly text: string; readonly conflict: boolean } | 'duplicate' | undefined {
	const input = record(value);
	if (typeof input?.text === 'string' && input.text.length <= MAX_FILE) {
		return { text: input.text, conflict: input.conflict === true };
	}
	// 再送で、中身の無い duplicate（古い PC）。書けたかどうかは呼ぶ側が読み直して確かめる
	return input?.duplicate === true ? 'duplicate' : undefined;
}

/** botUpdate の応答。`duplicate` は前の送信で当たっている。 */
export function parseBotUpdateReply(value: unknown): BotUpdateOutcome | undefined {
	const input = record(value);
	if (input?.applied === true || input?.duplicate === true) {
		return { kind: 'applied' };
	}
	const detail = str(input?.detail, MAX_TEXT);
	return input?.needsConfirmation === true && detail !== undefined ? { kind: 'confirm', detail, wider: input.permission === 'wider' } : undefined;
}

// ---- 要求 ---------------------------------------------------------------------------------------

export const BOT_REQUEST_KINDS = Object.freeze({
	items: 'botItems',
	item: 'botItem',
	itemAct: 'botItemAct',
	suggestions: 'botSuggestions',
	suggestionAct: 'botSuggestionAct',
	file: 'botFile',
	update: 'botUpdate',
	open: 'botOpen',
	/** 会話を読む（`bots.chat.v1`）。 */
	chat: 'botChat',
	/** 会話へ文を送る。眠っていれば PC の窓を前に出さずに裏で起こす（`bots.chat.v1`）。 */
	chatSend: 'botChatSend',
	/** 構造化した会話の許可・計画の確認・質問のカードに答える（`bots.chat.cards.v1`）。 */
	chatAnswer: 'botChatAnswer',
});

/** スマホで読めるファイル（書けるのは MEMORY.md だけ）。 */
export const BOT_FILES = ['SOUL.md', 'MEMORY.md'] as const;
export type BotFile = typeof BOT_FILES[number];

export function botItemsRequest(botId: string) {
	return { t: BOT_REQUEST_KINDS.items, botId };
}

export function botItemRequest(uid: string) {
	return { t: BOT_REQUEST_KINDS.item, uid };
}

export function botItemActRequest(opId: string, uid: string, act: BotItemAction) {
	return { t: BOT_REQUEST_KINDS.itemAct, opId, uid, ...act };
}

export function botSuggestionsRequest(botId: string) {
	return { t: BOT_REQUEST_KINDS.suggestions, botId };
}

/** 提案への操作。`start` は依頼の文を取るだけ、`started` は入力欄へ入れた後に「始めた」にする、`dismiss` は見送る。 */
export type BotSuggestionAction = 'start' | 'started' | 'dismiss';

export function botSuggestionActRequest(opId: string, id: string, action: BotSuggestionAction) {
	return { t: BOT_REQUEST_KINDS.suggestionAct, opId, id, action };
}

export function botFileReadRequest(botId: string, path: BotFile) {
	return { t: BOT_REQUEST_KINDS.file, botId, path };
}

/** MEMORY.md を書く。`base` は開いたときの中身（PC が今の中身と違えば書かない）。 */
export function botFileWriteRequest(opId: string, botId: string, path: BotFile, text: string, base: string) {
	return { t: BOT_REQUEST_KINDS.file, botId, path, text, base, opId };
}

/** 設定の変更。エージェント・権限は、まず `confirmed` 無しで送って PC の確認の本文を受け取る。 */
export function botUpdateRequest(opId: string, botId: string, changes: BotChanges, confirmed: boolean) {
	return { t: BOT_REQUEST_KINDS.update, botId, changes, opId, ...(confirmed ? { confirmed: true } : {}) };
}

export function botOpenRequest(opId: string, botId: string) {
	return { t: BOT_REQUEST_KINDS.open, opId, botId };
}

export function botChatRequest(botId: string) {
	return { t: BOT_REQUEST_KINDS.chat, botId };
}

export function botChatSendRequest(opId: string, botId: string, text: string) {
	return { t: BOT_REQUEST_KINDS.chatSend, opId, botId, text };
}

/**
 * 会話がどこで動いているか（PC の `ParadisMobileBotChatKind`）。`terminal` は PC のターミナルのペイン、`structured` は PC の
 * 吹き出しで受け取る会話（ペインの行は無い）、`sleeping` は眠っている、`none` はまだ会話が無い・止めている。
 */
export type BotChatKind = 'terminal' | 'structured' | 'sleeping' | 'none';

/** 会話タブの吹き出し 1 つ（PC の `IParadisMobileBotChatMessage`）。 */
export interface BotChatMessage {
	readonly rev: number;
	readonly role: 'user' | 'assistant' | 'tool';
	readonly kind: string;
	readonly text: string;
	readonly tool?: string;
	readonly ts?: number;
	readonly isError?: true;
	/** 本文が長くて PC が切った。 */
	readonly cut?: true;
}

/** 許可のカードの選択肢（PC が出したものそのまま。「この会話の間は許可」は出せる要求にだけ付く）。 */
export interface BotChatCardChoice {
	readonly id: string;
	readonly label: string;
	readonly tone: 'approve' | 'neutral' | 'deny';
}

/** 質問のカードの 1 問。 */
export interface BotChatCardQuestion {
	readonly header?: string;
	readonly text: string;
	readonly options: readonly { readonly label: string; readonly description?: string }[];
	readonly multiSelect?: true;
}

/**
 * 構造化した会話（PC の吹き出しで受け取る会話）が答えを待っているカード（PC の `IParadisMobileBotChatCard`。1 度に 1 枚）。
 * `chat` は会話の印で、答えるときにそのまま返す（PC が今の会話と違えば断る）。
 */
export type BotChatCard =
	| { readonly kind: 'approval'; readonly chat: string; readonly id: string; readonly title?: string; readonly detail?: string; readonly choices: readonly BotChatCardChoice[] }
	| { readonly kind: 'question'; readonly chat: string; readonly id: string; readonly questions: readonly BotChatCardQuestion[] };

/** 会話タブに出すもの（botChat の返事）。 */
export interface BotChat {
	readonly kind: BotChatKind;
	readonly messages: readonly BotChatMessage[];
	/** 前の会話を省いた。 */
	readonly truncated: boolean;
	/** 会話の記録を読めなかった（話しかければ続きから起きる）。 */
	readonly unreadable: boolean;
	/** 答えを待っているカード（`bots.chat.cards.v1` の PC だけが送る）。 */
	readonly card?: BotChatCard;
}

const MAX_CHAT_MESSAGES = 200;
const BOT_CHAT_KINDS: readonly BotChatKind[] = ['terminal', 'structured', 'sleeping', 'none'];

function parseChatMessage(value: unknown): BotChatMessage | undefined {
	const input = record(value);
	const rev = num(input?.rev);
	const role = input?.role;
	const kind = str(input?.kind, 40);
	if (input === undefined || rev === undefined || (role !== 'user' && role !== 'assistant' && role !== 'tool') || kind === undefined || typeof input.text !== 'string' || input.text.length > MAX_TEXT) {
		return undefined;
	}
	const tool = str(input.tool, 200);
	const ts = num(input.ts);
	return {
		rev, role, kind, text: input.text,
		...(tool !== undefined ? { tool } : {}),
		...(ts !== undefined ? { ts } : {}),
		...(input.isError === true ? { isError: true as const } : {}),
		...(input.cut === true ? { cut: true as const } : {}),
	};
}

const MAX_CARD_TEXT = 4_000;
const MAX_CARD_QUESTIONS = 10;
const MAX_CARD_OPTIONS = 20;

function parseCardChoice(value: unknown): BotChatCardChoice | undefined {
	const input = record(value);
	const id = str(input?.id, 200);
	const label = str(input?.label, MAX_CARD_TEXT);
	const tone = input?.tone;
	return id !== undefined && label !== undefined && (tone === 'approve' || tone === 'neutral' || tone === 'deny') ? { id, label, tone } : undefined;
}

function parseCardQuestion(value: unknown): BotChatCardQuestion | undefined {
	const input = record(value);
	const text = str(input?.text, MAX_CARD_TEXT);
	if (input === undefined || text === undefined || !Array.isArray(input.options) || input.options.length > MAX_CARD_OPTIONS) {
		return undefined;
	}
	const options: { label: string; description?: string }[] = [];
	for (const option of input.options) {
		const label = str(record(option)?.label, MAX_CARD_TEXT);
		if (label === undefined) {
			return undefined;
		}
		const description = str(record(option)?.description, MAX_CARD_TEXT);
		options.push({ label, ...(description !== undefined ? { description } : {}) });
	}
	const header = str(input.header, MAX_CARD_TEXT);
	return { ...(header !== undefined ? { header } : {}), text, options, ...(input.multiSelect === true ? { multiSelect: true as const } : {}) };
}

/** 答えを待っているカード。形が崩れていれば出さない（答えられないカードを出さない）。 */
export function parseBotChatCard(value: unknown): BotChatCard | undefined {
	const input = record(value);
	const chat = str(input?.chat, 200);
	const id = str(input?.id, 200);
	if (input === undefined || chat === undefined || id === undefined) {
		return undefined;
	}
	if (input.kind === 'approval' && Array.isArray(input.choices) && input.choices.length > 0 && input.choices.length <= MAX_CARD_OPTIONS) {
		const choices = input.choices.map(parseCardChoice);
		if (!choices.every(choice => choice !== undefined)) {
			return undefined;
		}
		const title = str(input.title, MAX_CARD_TEXT);
		const detail = str(input.detail, MAX_CARD_TEXT);
		return { kind: 'approval', chat, id, ...(title !== undefined ? { title } : {}), ...(detail !== undefined ? { detail } : {}), choices: choices as BotChatCardChoice[] };
	}
	if (input.kind === 'question' && Array.isArray(input.questions) && input.questions.length > 0 && input.questions.length <= MAX_CARD_QUESTIONS) {
		const questions = input.questions.map(parseCardQuestion);
		return questions.every(question => question !== undefined) ? { kind: 'question', chat, id, questions: questions as BotChatCardQuestion[] } : undefined;
	}
	return undefined;
}

/** botChat の返事。読めない行は捨てる（知らない種類の吹き出しは本文だけで出す）。 */
export function parseBotChatReply(value: unknown): BotChat | undefined {
	const input = record(value);
	const kind = BOT_CHAT_KINDS.find(candidate => candidate === input?.kind);
	if (input === undefined || kind === undefined || !Array.isArray(input.messages)) {
		return undefined;
	}
	const messages = input.messages.slice(-MAX_CHAT_MESSAGES).map(parseChatMessage).filter((message): message is BotChatMessage => message !== undefined);
	const card = parseBotChatCard(input.card);
	return { kind, messages, truncated: input.truncated === true, unreadable: input.unreadable === true, ...(card !== undefined ? { card } : {}) };
}

// 質問（question）は本文として出す。Bot の会話は toolUseId を送らないので、質問の行にすると「回答済み」を判定できず、
// 答えを待っている質問まで「PC で回答済み」と 2 行に切って出してしまう
const AGENT_CHAT_KINDS: readonly AgentChatMessage['kind'][] = ['text', 'thinking', 'tool_use', 'tool_result', 'peer_message'];

/**
 * 会話タブの発言を、エージェントの会話の画面の行（`buildChatRows` と `ChatRowView`）が読む形にする。PC の
 * `IParadisMobileBotChatMessage` はエージェントの会話の発言から作ったものなので、種類はそのまま写す（知らない種類は本文として出す）。
 *
 * - `cut` は `truncated` に写さない。全文の取り寄せはターミナルの会話の rev で引くので、Bot の会話では別の本文を取り寄せてしまう
 *   （切れた印は会話タブが自分で出す）
 * - Web 検索の呼び出しと、その直後の結果には同じ仮の toolUseId を付ける（Bot の会話は toolUseId を送らないので、付けないと
 *   検索が「Web を検索中」のまま結果と結ばれない）
 * - `previous`（前に作った写し）に同じ rev・同じ中身の写しがあれば、それを使い回す。行の部品は発言のオブジェクトが同じかで
 *   描き直しを省くので、4 秒ごとの読み直しで全部の行を描き直さない
 */
export function botChatAgentMessages(messages: readonly BotChatMessage[], previous?: ReadonlyMap<number, AgentChatMessage>): AgentChatMessage[] {
	let webSearch: string | undefined;
	return messages.map(message => {
		const kind = AGENT_CHAT_KINDS.find(candidate => candidate === message.kind) ?? 'text';
		let toolUseId: string | undefined;
		if (kind === 'tool_use' && message.tool === 'web_search') {
			toolUseId = `bot-web:${message.rev}`;
			webSearch = toolUseId;
		} else if (kind === 'tool_result' && webSearch !== undefined) {
			toolUseId = webSearch;
			webSearch = undefined;
		} else if (kind === 'tool_use') {
			webSearch = undefined;
		}
		const old = previous?.get(message.rev);
		if (old !== undefined && old.kind === kind && old.role === message.role && old.text === message.text && old.tool === message.tool && old.ts === message.ts && old.toolUseId === toolUseId && (old.isError === true) === (message.isError === true)) {
			return old;
		}
		return {
			rev: message.rev,
			role: message.role,
			kind,
			text: message.text,
			...(message.tool !== undefined ? { tool: message.tool } : {}),
			...(toolUseId !== undefined ? { toolUseId } : {}),
			...(message.ts !== undefined ? { ts: message.ts } : {}),
			...(message.isError === true ? { isError: true } : {}),
		};
	});
}

/** カードの身元（会話の印とカードの id）。答えた印・送り直しの opId の鍵にする。 */
export function botChatCardKey(card: Pick<BotChatCard, 'chat' | 'id'>): string {
	return `${card.chat}\u0000${card.id}`;
}

/** カードへの答え（PC の `botChatAnswer`）。 */
export type BotChatCardAnswer =
	| { readonly kind: 'approval'; readonly choice: string }
	| { readonly kind: 'question'; readonly answers: readonly ({ readonly kind: 'option'; readonly index: number } | { readonly kind: 'multi'; readonly indices: readonly number[] } | { readonly kind: 'text'; readonly text: string })[] };

export function botChatAnswerRequest(opId: string, botId: string, card: Pick<BotChatCard, 'chat' | 'id'>, answer: BotChatCardAnswer) {
	return { t: BOT_REQUEST_KINDS.chatAnswer, opId, botId, chat: card.chat, id: card.id, ...answer };
}

/** botChatAnswer の返事（当たったら `answered`）。 */
export function parseBotChatAnswerReply(value: unknown): 'answered' | undefined {
	return record(value)?.state === 'answered' ? 'answered' : undefined;
}

/**
 * 質問のカードの答え（今の質問カードの形）を PC へ送る形にする。メモ（notes）は構造化した会話へ渡せないので送らない
 * （undefined）。PC は自分の写しの質問の文で答えを組み直すので、送るのは番号と書いた文だけ。
 */
export function botChatQuestionAnswer(answer: AgentQuestionAnswer): Extract<BotChatCardAnswer, { kind: 'question' }>['answers'][number] | undefined {
	if (answer.notes !== undefined && answer.kind !== 'notes') {
		return undefined;
	}
	switch (answer.kind) {
		case 'option': return { kind: 'option', index: answer.index };
		case 'multi': return answer.indices.length > 0 ? { kind: 'multi', indices: answer.indices } : undefined;
		case 'text': return answer.text.trim().length > 0 ? { kind: 'text', text: answer.text } : undefined;
		case 'notes': return undefined;
	}
}

/** 許可のカードの部品へ渡す「この会話の間は許可」の id（部品は `always` を候補の無い mod の選択肢として隠すため、別の id で渡す）。 */
const SESSION_ALLOW_ID = '__bot:session-allow';

/** 許可のカードの部品へ渡す選択肢（「この会話の間は許可」を隠させない）。 */
export function botChatPermissionChoices(choices: readonly BotChatCardChoice[]): BotChatCardChoice[] {
	return choices.map(choice => (choice.id === 'always' ? { ...choice, id: SESSION_ALLOW_ID } : choice));
}

/** 部品で押された選択肢の id を、PC へ送る id に戻す。 */
export function botChatPermissionChoiceId(id: string): string {
	return id === SESSION_ALLOW_ID ? 'always' : id;
}

/** 質問のカードを、今の質問カード（セッションの画面・要対応と同じ部品）が読む形にする。 */
export function botChatQuestionMessages(card: Extract<BotChatCard, { kind: 'question' }>): AgentChatMessage[] {
	return card.questions.map((question, index) => ({
		rev: 0,
		role: 'assistant',
		kind: 'question',
		text: question.text,
		...(question.header !== undefined ? { header: question.header } : {}),
		options: question.options.map(option => ({ label: option.label, ...(option.description !== undefined ? { description: option.description } : {}) })),
		...(question.multiSelect === true ? { multiSelect: true } : {}),
		toolUseId: `${botChatCardKey(card)}\u0000${index}`,
		questionGroup: botChatCardKey(card),
		questionIndex: index,
		questionCount: card.questions.length,
	}));
}

/** botChatSend の返事。`sent` は動いている会話へ送った、`started` は起こした（眠っていた・止まっていた）。 */
export function parseBotChatSendReply(value: unknown): 'sent' | 'started' | undefined {
	const input = record(value);
	return input?.state === 'sent' || input?.state === 'started' ? input.state : undefined;
}

/**
 * 会話タブの上に出す一文（いまの会話の様子。作業中・待ち・眠りは PC の帯の文と同じ `botStatusLine` に任せ、ここは会話が
 * どこにあるかを足す）。
 */
export function botChatPlaceLine(kind: BotChatKind): string {
	switch (kind) {
		case 'terminal': return 'PC のターミナルで動いています';
		case 'structured': return 'PC の吹き出しで動いています';
		case 'sleeping': return '送ると、PC の画面を前に出さずに続きから起こします';
		case 'none': return '送ると、PC の画面を前に出さずに起こします';
	}
}

/** 書き込みの opId（押し直しで同じ操作を 2 回当てない）。 */
export function newBotOpId(): string {
	return `bot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 設定のタブで 1 つの欄を変えたときに送る変更（触った欄だけを送る。ほかの欄の今の値を一緒に送ると、権限の一覧が届いて
 * いない間に名前を変えただけで権限が既定に戻る）。規則は PC の `paradisBotSettingsChange` と同じ: 名前は前後の空白を落とし、
 * 空なら変えない。権限の `default` は既定（null）。エージェントを変えるときは権限を既定へ戻す（前のエージェントの権限は
 * 持ち越さない）。何も変わらなければ undefined。
 */
export function botFieldChange(bot: Pick<MobileBot, 'name' | 'agent' | 'permissionId'>, change: { readonly name: string } | { readonly agent: string } | { readonly permissionId: string }): BotChanges | undefined {
	if ('name' in change) {
		const name = change.name.trim();
		return name.length > 0 && name !== bot.name ? { name } : undefined;
	}
	if ('agent' in change) {
		return change.agent !== bot.agent ? { agent: change.agent, permission: null } : undefined;
	}
	const permission = change.permissionId === 'default' ? undefined : change.permissionId;
	const before = bot.permissionId === 'default' ? undefined : bot.permissionId;
	return permission !== before ? { permission: permission ?? null } : undefined;
}

/**
 * 確認のシートで確かめる操作を、閉じても消えない所に控える。`ConfirmDrawer` は閉じ切ってから `onConfirm` を呼ぶので、
 * その時点では表示用の state（開いているシートなど）はもう空になっている。開くときに `hold` し、`onConfirm` で `take`
 * する（取り出したら空に戻る。取り消して閉じたときも `take` で捨てる）。
 */
export class BotHeldChoice<T> {
	private value: T | undefined;

	hold(value: T): void {
		this.value = value;
	}

	take(): T | undefined {
		const value = this.value;
		this.value = undefined;
		return value;
	}
}

/** 項目の「完了にする」「取り消す」を確かめた後に送る操作。控えが無ければ何も送らない。 */
export function botConfirmedItemAction(held: BotHeldChoice<'done' | 'cancel'>): BotItemAction | undefined {
	const action = held.take();
	return action === undefined ? undefined : { action };
}

const BOT_WIDER_NOTICE = '権限が広がります。';

/**
 * 設定の変更の確認の本文。権限が広がるときは先頭に「権限が広がります。」を置く。今の PC は `detail` に同じ文を
 * 入れて返すので、そのときは足さない（足すのは本文に無い古い PC のときだけ。足すと同じ文が 2 回出る）。
 */
export function botConfirmMessage(detail: string, wider: boolean): string {
	return wider && !detail.includes(BOT_WIDER_NOTICE) ? `${BOT_WIDER_NOTICE}\n\n${detail}` : detail;
}

/**
 * PC が確認を求めた設定の変更を、利用者が確かめた後に同じ opId・`confirmed: true` で送り直す。PC が確認を求めた
 * 変更はどれも送り直す（どの欄に確認が要るかは PC が決める）。
 */
export function botSendConfirmedChange(held: BotHeldChoice<{ readonly changes: BotChanges; readonly opId: string }>, send: (changes: BotChanges, confirmed: boolean, opId: string) => void): void {
	const change = held.take();
	if (change !== undefined) {
		send(change.changes, true, change.opId);
	}
}

/** 断られたときの文（PcReplyError の `code`）。 */
export function botRefusalText(code: string | undefined): string {
	switch (code) {
		case 'disabled': return 'PC で Bot がオフになっています';
		case 'not_found': return '見つかりませんでした（消えたか、閉じられています）';
		case 'item_closed': return 'この項目はもう閉じています';
		case 'read_only': return 'この項目は PC の新しい Para Code で書かれたため、ここでは変えられません';
		case 'item_changed': return 'ほかの場所で書き換わりました。開き直してください';
		case 'invalid': case 'invalid_argument': return '送れない内容でした';
		case 'paused': return '一時停止中です。設定のタブで動かしてください';
		case 'needs_user': return '許可や質問の答えを待っています。セッションの画面か PC で答えてください';
		case 'other_window': return 'PC の別のウィンドウでこの Bot のペインが開いています';
		case 'launching': return 'PC でこの Bot が起動しているところです。少し待ってください';
		case 'detached_alive': return '前の会話のエージェントがまだ動いているかもしれません。PC で確かめてください';
		case 'previous_may_appear': return 'PC を起動し直した直後です。少し待ってから送ってください';
		case 'remote': return 'PC の SSH のウィンドウからは起こせません';
		case 'gone': return 'もう答えを待っていません。PC かほかの場所で答えたか、会話が終わりました';
		default: return 'PC に届きませんでした';
	}
}

/**
 * 送信が通った後の入力欄。送っている間に書き足した分は残す（送った文で始まっていればその後ろだけ、書き換えていればそのまま）。
 */
export function botComposerAfterSend(current: string, sent: string): string {
	if (current === sent) {
		return '';
	}
	return current.startsWith(sent) ? current.slice(sent.length).replace(/^\s+/, '') : current;
}

/** 一覧の一番下から、追いかける（新しい発言で一番下へ送る）とみなす距離（pt）。 */
export const BOT_CHAT_FOLLOW_PT = 80;

/** 一覧の今の位置が一番下の近くか（上を読んでいるときは追いかけない）。 */
export function botChatNearBottom(metrics: { readonly offsetY: number; readonly viewHeight: number; readonly contentHeight: number }): boolean {
	return metrics.contentHeight - (metrics.offsetY + metrics.viewHeight) <= BOT_CHAT_FOLLOW_PT;
}

/** 追いかけた後、同じ中身のまま遅れて伸びる分（コードの色付け・カードの形の変化）も追う長さ。 */
const BOT_CHAT_SETTLE_MS = 600;

/**
 * 内容の高さが変わったときに一番下へ送るか（会話タブ）。伸びる前に一番下に居たかで決める（伸びた後で測ると、新しい発言が
 * 来たときも一番下に居ないことになる）。追うのは、初めて読んだ・自分が送った直後（`followNext`）か、一番下に居て発言・送った印・
 * カードが増えた・替わった（`keyChanged`）か、追ってすぐ（遅れて伸びる分）のときだけ。ツールの行を開いて伸びただけなら追わない
 * （開いた行が上へ逃げない）。`atBottom` は伸びた後の一番下かどうか（追うならそのまま一番下）。
 */
export function botChatFollow(input: { readonly followNext: boolean; readonly offsetY: number; readonly viewHeight: number; readonly previousContentHeight: number; readonly contentHeight: number; readonly keyChanged: boolean; readonly sinceFollowMs: number }): { readonly follow: boolean; readonly atBottom: boolean } {
	const wasAtBottom = botChatNearBottom({ offsetY: input.offsetY, viewHeight: input.viewHeight, contentHeight: input.previousContentHeight });
	const follow = input.followNext || (wasAtBottom && (input.keyChanged || input.sinceFollowMs < BOT_CHAT_SETTLE_MS));
	return { follow, atBottom: follow || botChatNearBottom({ offsetY: input.offsetY, viewHeight: input.viewHeight, contentHeight: input.contentHeight }) };
}

/** 読み直した会話が前と同じか（同じなら置き換えず、吹き出しを描き直さない）。 */
export function botChatSame(previous: BotChat | undefined, next: BotChat): boolean {
	if (previous === undefined || previous.kind !== next.kind || previous.truncated !== next.truncated || previous.unreadable !== next.unreadable || previous.messages.length !== next.messages.length) {
		return false;
	}
	if ((previous.card === undefined ? '' : botChatCardKey(previous.card)) !== (next.card === undefined ? '' : botChatCardKey(next.card))) {
		return false;
	}
	const a = previous.messages.at(-1);
	const b = next.messages.at(-1);
	return a?.rev === b?.rev && a?.text === b?.text;
}

/** 送った文が記録に出たか（送る前の最後の `rev` より新しい自分の発言だけと比べる。前に同じ文を送っていても取り違えない）。 */
export function botChatPendingSeen(messages: readonly BotChatMessage[], afterRev: number, text: string): boolean {
	const wanted = text.trim();
	return messages.some(message => message.rev > afterRev && message.role === 'user' && message.text.includes(wanted));
}

/** 上を読んでいる間に、一番下で最後に見た発言より新しい発言が増えたか（「新しい発言」の印を出すか）。 */
export function botChatHasNewBelow(seenRev: number | undefined, lastRev: number | undefined): boolean {
	return lastRev !== undefined && (seenRev === undefined || lastRev > seenRev);
}
