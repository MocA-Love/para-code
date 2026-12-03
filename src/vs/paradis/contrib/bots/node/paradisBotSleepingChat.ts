/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 眠った Bot の会話（ペインが無い）を、エージェントを起こさずに会話の記録のファイルから読む（報告書の D1・D2）。
// Claude Code は `<設定>/projects/<フォルダ>/<会話の id>.jsonl`、Codex は `<ホーム>/sessions/年/月/日/rollout-…-<会話の id>.jsonl`。
// 読むのは許可した置き場（Claude Code の設定・Codex のホーム）の中だけで、末尾の決まった大きさまで。

import { promises as fs } from 'fs';
import { join } from '../../../../base/common/path.js';
import { paradisAgentTranscriptSnapshot } from '../../agentChat/common/paradisAgentTranscriptSnapshot.js';
import type { IParadisBotSleepingChat } from '../common/paradisBotsApi.js';

/** 読む末尾の大きさ。長い会話でも最後の方だけを読む。 */
const TAIL_BYTES = 4 * 1024 * 1024;
/** Codex の rollout を探す日のフォルダの数（新しい順）。 */
const CODEX_DAY_LIMIT = 400;

/** 会話の記録の置き場。 */
export interface IParadisBotTranscriptRoots {
	/** Claude Code の設定のフォルダ（`projects` の親）。 */
	readonly claudeConfigDir: string;
	/** Codex のホーム（`sessions` の親）。 */
	readonly codexHomes: readonly string[];
}

async function list(path: string): Promise<string[]> {
	try {
		return await fs.readdir(path);
	} catch {
		return [];
	}
}

async function isFile(path: string): Promise<boolean> {
	try {
		return (await fs.lstat(path)).isFile();
	} catch {
		return false;
	}
}

/** 会話の id から記録のファイルを探す。見つからなければ undefined。 */
export async function paradisFindBotTranscript(agent: string, sessionId: string, roots: IParadisBotTranscriptRoots): Promise<string | undefined> {
	if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(sessionId)) {
		return undefined;
	}
	if (agent === 'claude') {
		const projects = join(roots.claudeConfigDir, 'projects');
		for (const folder of await list(projects)) {
			const candidate = join(projects, folder, `${sessionId}.jsonl`);
			if (await isFile(candidate)) {
				return candidate;
			}
		}
		return undefined;
	}
	if (agent === 'codex') {
		const suffix = `-${sessionId}.jsonl`;
		for (const home of roots.codexHomes) {
			const sessions = join(home, 'sessions');
			const days: string[] = [];
			for (const year of (await list(sessions)).filter(name => /^\d{4}$/.test(name)).sort().reverse()) {
				for (const month of (await list(join(sessions, year))).filter(name => /^\d{2}$/.test(name)).sort().reverse()) {
					for (const day of (await list(join(sessions, year, month))).filter(name => /^\d{2}$/.test(name)).sort().reverse()) {
						days.push(join(sessions, year, month, day));
					}
				}
				if (days.length >= CODEX_DAY_LIMIT) {
					break;
				}
			}
			for (const day of days.slice(0, CODEX_DAY_LIMIT)) {
				const name = (await list(day)).find(candidate => candidate.startsWith('rollout-') && candidate.endsWith(suffix));
				if (name !== undefined && await isFile(join(day, name))) {
					return join(day, name);
				}
			}
		}
	}
	return undefined;
}

/**
 * ファイルの末尾 `tailBytes` を行に分ける（途中から読んだときは、切れた最初の行を捨てる）。`offsets` は各行の先頭の、ファイルの
 * 中のバイト位置（読む範囲がずれても変わらない番号）。
 */
async function readTailLines(path: string, tailBytes = TAIL_BYTES): Promise<{ readonly lines: string[]; readonly offsets: number[]; readonly cut: boolean }> {
	const handle = await fs.open(path, 'r');
	try {
		const size = (await handle.stat()).size;
		const start = Math.max(0, size - tailBytes);
		const buffer = Buffer.alloc(size - start);
		await handle.read(buffer, 0, buffer.length, start);
		// 行の区切りと位置は、デコードする前のバイトで決める。読み始めが多バイト文字（日本語）の途中に落ちたとき、デコードした
		// 文字列から位置を積み上げると、壊れた文字が U+FFFD（3 バイト）に化けた分だけ後ろの行の位置がずれる
		let at = 0;
		if (start > 0) {
			const newline = buffer.indexOf(0x0a);
			if (newline < 0) {
				return { lines: [], offsets: [], cut: true };
			}
			at = newline + 1;
		}
		const lines: string[] = [];
		const offsets: number[] = [];
		for (; ;) {
			const end = buffer.indexOf(0x0a, at);
			lines.push(buffer.toString('utf8', at, end < 0 ? buffer.length : end));
			offsets.push(start + at);
			if (end < 0) {
				break;
			}
			at = end + 1;
		}
		return { lines, offsets, cut: start > 0 };
	} finally {
		await handle.close();
	}
}

/** スマホの会話タブが読む末尾の大きさ（返すのは最後の 120 件なので、眠った会話の吹き出しより小さくてよい）。 */
const HISTORY_TAIL_BYTES = 1024 * 1024;

/** 会話の id ごとに、見つけた記録のパスと、最後に読んだときの大きさ・更新時刻・結果。 */
interface IHistoryCacheEntry {
	readonly path: string;
	readonly size: number;
	readonly mtimeMs: number;
	readonly chat: IParadisBotSleepingChat;
}

/**
 * スマホの会話タブ（作業中は数秒ごとに読み直す）のために、最後の会話を読む。記録のパスは会話ごとに覚え（探し直さない）、
 * 大きさと更新時刻が前と同じなら読まずに前の結果を返す。`rev` は行の先頭のバイト位置から作るので、読む範囲が滑っても
 * 同じ発言は同じ番号のまま。
 */
export class ParadisBotChatHistoryReader {

	private readonly cache = new Map<string, IHistoryCacheEntry>();

	constructor(private readonly tailBytes = HISTORY_TAIL_BYTES) { }

	async read(record: { readonly agent: string; readonly sessionId: string }, roots: IParadisBotTranscriptRoots): Promise<IParadisBotSleepingChat | undefined> {
		const agent = record.agent === 'claude' || record.agent === 'codex' ? record.agent : undefined;
		if (agent === undefined) {
			return undefined;
		}
		const key = `${agent}\n${record.sessionId}`;
		try {
			const cached = this.cache.get(key);
			let path = cached?.path;
			let stat = path !== undefined ? await fs.lstat(path).catch(() => undefined) : undefined;
			if (stat === undefined || !stat.isFile()) {
				path = await paradisFindBotTranscript(agent, record.sessionId, roots);
				stat = path !== undefined ? await fs.lstat(path).catch(() => undefined) : undefined;
			}
			if (path === undefined || stat === undefined || !stat.isFile()) {
				this.cache.delete(key);
				return { agent, messages: [], truncated: false, unreadable: true };
			}
			if (cached !== undefined && cached.path === path && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
				return cached.chat;
			}
			const tail = await readTailLines(path, this.tailBytes);
			const { messages, truncated } = paradisAgentTranscriptSnapshot(agent, tail.lines, undefined, tail.offsets);
			const chat: IParadisBotSleepingChat = { agent, messages, truncated: truncated || tail.cut };
			// 会話を変えた Bot の古い控えが溜まらないよう、新しい会話を入れるときに古いものを 1 つ落とす（数十 Bot 程度を想定）
			if (!this.cache.has(key) && this.cache.size >= 64) {
				const oldest = this.cache.keys().next().value;
				if (oldest !== undefined) {
					this.cache.delete(oldest);
				}
			}
			this.cache.set(key, { path, size: stat.size, mtimeMs: stat.mtimeMs, chat });
			return chat;
		} catch {
			return { agent, messages: [], truncated: false, unreadable: true };
		}
	}
}

/**
 * 眠った会話を読むだけの吹き出しにする。続けられる会話でない（Claude Code・Codex 以外）なら undefined。記録が見つからない・
 * 読めないときは `unreadable`（話しかければ続きから起きる）。
 */
export async function paradisReadBotSleepingChat(record: { readonly agent: string; readonly sessionId: string }, roots: IParadisBotTranscriptRoots): Promise<IParadisBotSleepingChat | undefined> {
	const agent = record.agent === 'claude' || record.agent === 'codex' ? record.agent : undefined;
	if (agent === undefined) {
		return undefined;
	}
	try {
		const path = await paradisFindBotTranscript(agent, record.sessionId, roots);
		if (path === undefined) {
			return { agent, messages: [], truncated: false, unreadable: true };
		}
		const tail = await readTailLines(path);
		const { messages, truncated } = paradisAgentTranscriptSnapshot(agent, tail.lines);
		// 末尾だけを読んだときも「前の会話は省略」にする
		return { agent, messages, truncated: truncated || tail.cut };
	} catch {
		return { agent, messages: [], truncated: false, unreadable: true };
	}
}

/** 記録の 1 行の時刻（ミリ秒）。読めなければ undefined。 */
function lineTime(entry: Record<string, unknown>): number | undefined {
	const value = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
	return Number.isFinite(value) ? value : undefined;
}

/** Claude Code の利用者の行の本文（文字列か、text の部分を繋いだもの）。 */
function claudeUserText(entry: Record<string, unknown>): string {
	const message = entry.message;
	const content = typeof message === 'object' && message !== null ? (message as { content?: unknown }).content : undefined;
	if (typeof content === 'string') {
		return content.trim();
	}
	return Array.isArray(content) ? content.map(part => typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '').join('').trim() : '';
}

/**
 * 再起動の前にターンの途中だった会話が、本当に途中で切れたのか（続けて起こしてよいか）を会話の記録の末尾で確かめる。
 * `since`（ターンの始まり）より後に、利用者の中断（Claude Code の `[Request interrupted by user]`、Codex の `turn_aborted`）か
 * ターンの終わり（Codex の `task_complete`）があれば false。記録が見つからない・読めない・ターンの始まりより後の行が無い
 * ときも false（分からないときは起こさない）。
 */
export async function paradisBotTurnWasCutOff(record: { readonly agent: string; readonly sessionId: string }, since: number, roots: IParadisBotTranscriptRoots): Promise<boolean> {
	if (record.agent !== 'claude' && record.agent !== 'codex') {
		return false;
	}
	try {
		const path = await paradisFindBotTranscript(record.agent, record.sessionId, roots);
		if (path === undefined) {
			return false;
		}
		// 時計のずれと、hook より先に記録が書かれる分を見込んで少し前から見る
		const from = since - 5_000;
		let after = false;
		for (const line of (await readTailLines(path)).lines) {
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (typeof entry !== 'object' || entry === null) {
				continue;
			}
			const row = entry as Record<string, unknown>;
			const at = lineTime(row);
			if (at === undefined || at < from) {
				continue;
			}
			after = true;
			if (record.agent === 'claude') {
				if (row.type === 'user' && /^\[Request interrupted by user( for tool use)?\]$/.test(claudeUserText(row))) {
					return false;
				}
			} else {
				const payload = row.payload;
				const kind = typeof payload === 'object' && payload !== null ? (payload as { type?: unknown }).type : undefined;
				if (row.type === 'event_msg' && (kind === 'turn_aborted' || kind === 'task_complete')) {
					return false;
				}
			}
		}
		return after;
	} catch {
		return false;
	}
}
