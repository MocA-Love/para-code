/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { IParadisAgentAdvisorUpdate } from './paradisAgentActivity.js';
import { IParadisTranscriptFile, ParadisTranscriptEntryConvert, ParadisTranscriptEntryWindows } from './paradisTranscriptEntryWindow.js';
import { IParadisClaudePersistedActivity, IParadisClaudeSubagentMeta, PARADIS_PARTIAL_ASSISTANT_LINE_GRACE_MS, PARADIS_STALE_ACTIVITY_MS, paradisParseClaudeAdvisorsEntries, paradisParseClaudePersistedActivityEntries } from './paradisPersistedAgentActivity.js';

/*
 * エージェントの hook のたびに、親の会話と新しい子 100 件の記録から活動の一覧を復元する。以前は解いた行を 24MB まで覚えて
 * いたが、子の多い会話では記録の窓だけで 1 会話 150MB を超え、控えが毎回あふれて全部を読み直していた（shared process の
 * CPU が 100% 前後に張り付いた。2026-12-22 の調査）。ここでは変わっていない記録は開かず、前に求めた結果を使う。
 */

/** 記録が前に読んだときのままかを見分ける印。 */
export interface IParadisTranscriptStamp {
	readonly dev: number;
	readonly ino: number;
	readonly size: number;
	readonly mtimeMs: number;
}

/** 読んでよいと確かめて開いた記録。 */
export interface IParadisOpenTranscript extends IParadisTranscriptFile {
	stat(): Promise<IParadisTranscriptStamp>;
	close(): Promise<void>;
}

/** 覚えておく結果の数の上限（古く使ったものから忘れる）。 */
const MAX_RESULTS = 1_500;

/** 記録の 1 行に 1 つの文字列を、解析が見る長さまで縮める（{@link paradisParseClaudePersistedActivityEntries} は前後の空白を落として 1000 文字まで見る）。 */
const PARSED_TEXT_LIMIT = 1_000;

/** 子の ID・起動の応答を読む結果か（この形の文字列は末尾まで見るので縮めない）。 */
const AGENT_RESULT_PATTERN = /agent[_ -]?id|async agent launched|async_launched|spawned successfully|is now running/i;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined;
}

/** 前後の空白を落として 1000 文字までを見る読み手から見て、同じになる短い文字列。 */
function shortened(value: unknown): unknown {
	if (typeof value !== 'string' || value.length <= PARSED_TEXT_LIMIT) {
		return value;
	}
	const trimmed = value.trim();
	// 切った位置が空白でも末尾が落ちないよう、続きがあった印を残す
	return trimmed.length <= PARSED_TEXT_LIMIT ? trimmed : `${trimmed.slice(0, PARSED_TEXT_LIMIT)}…`;
}

/** ツールの結果の本文。子の ID を読まない結果は、依頼文の候補として見る先頭だけを残す（親の会話では依頼文を見ないので落とす）。 */
function shortenedResult(value: unknown, isRoot: boolean): unknown {
	if (typeof value === 'string') {
		if (isRoot) {
			return AGENT_RESULT_PATTERN.test(value) ? value : '';
		}
		return value.trimEnd().length <= PARSED_TEXT_LIMIT || AGENT_RESULT_PATTERN.test(value) || value.includes('<system-reminder>') || value !== value.trimStart() ? value : `${value.slice(0, PARSED_TEXT_LIMIT)}…`;
	}
	return Array.isArray(value) ? value.map(item => typeof item === 'string' ? shortenedResult(item, isRoot) : shortenedBlock(item, isRoot)) : value;
}

function shortenedBlock(value: unknown, isRoot: boolean): unknown {
	const block = asRecord(value);
	if (block === undefined) {
		return value;
	}
	switch (block.type) {
		case 'text': return { type: block.type, text: shortened(block.text) };
		case 'thinking': return { type: block.type, thinking: shortened(block.thinking) };
		case 'tool_use': {
			const input = asRecord(block.input);
			const spawns = block.name === 'Agent' || block.name === 'Task';
			return {
				type: block.type, id: block.id, name: block.name,
				...(spawns && input !== undefined ? { input: { description: shortened(input.description), prompt: shortened(input.prompt), subagent_type: shortened(input.subagent_type), agent_type: shortened(input.agent_type) } } : {}),
			};
		}
		case 'tool_result': return { type: block.type, tool_use_id: block.tool_use_id, content: shortenedResult(block.content, isRoot) };
		case 'image': case 'document': return { type: block.type };
		default: return block;
	}
}

/**
 * Claude Code の記録の 1 行から、活動の一覧に要る項目だけを残す。残した行からの解析の結果は、元の行からの結果と同じ
 * （paradisPersistedActivityResults.test.ts が比べる）。ツールの出力・画像・ファイルの中身を覚え続けないため。
 */
function compactClaudeEntry(entry: JsonRecord, isRoot: boolean): { readonly entry: JsonRecord; readonly cost: number } {
	const message = asRecord(entry.message);
	const attachment = asRecord(entry.attachment);
	const result = asRecord(entry.toolUseResult);
	const compact = {
		type: entry.type, timestamp: entry.timestamp, agentType: entry.agentType, agent_type: entry.agent_type,
		isSidechain: entry.isSidechain, advisorModel: entry.advisorModel,
		...(message !== undefined ? { message: { stop_reason: message.stop_reason, content: Array.isArray(message.content) ? message.content.map(block => shortenedBlock(block, isRoot)) : message.content } } : {}),
		...(attachment?.type === 'queued_command' ? { attachment: { type: attachment.type, prompt: attachment.prompt } } : {}),
		...(result !== undefined ? { toolUseResult: { agentId: result.agentId, resumedAgentId: result.resumedAgentId } } : {}),
	};
	// 切り出した文字列は元の行の全体を抱え続けるので、書き直して離す
	const json = JSON.stringify(compact);
	return { entry: JSON.parse(json) as JsonRecord, cost: json.length };
}

/** 親の会話の行（{@link compactClaudeEntry}）。会話の持ち主の状態・依頼文は求めないので、その分も落とす。 */
export const paradisCompactClaudeRootEntry: ParadisTranscriptEntryConvert = entry => compactClaudeEntry(entry, true);
/** 子の記録の行。 */
export const paradisCompactClaudeChildEntry: ParadisTranscriptEntryConvert = entry => compactClaudeEntry(entry, false);

interface IResult {
	readonly stamp: IParadisTranscriptStamp;
	readonly generation: number | undefined;
	readonly key: string;
	/** 書き込みから 2 分まで・15 分まで・その後の結果（{@link paradisActivityAgeOf}）。 */
	readonly byAge: readonly unknown[];
}

function sameStamp(a: IParadisTranscriptStamp, b: IParadisTranscriptStamp): boolean {
	return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** 解析が時刻を見るのは「最後の書き込みから 2 分・15 分を超えたか」だけなので、結果はこの 3 つのどれかになる。 */
export function paradisActivityAgeOf(mtime: number, now: number): 0 | 1 | 2 {
	const age = now - mtime;
	return age > PARADIS_STALE_ACTIVITY_MS ? 2 : age > PARADIS_PARTIAL_ASSISTANT_LINE_GRACE_MS ? 1 : 0;
}

const REGIME_AGES = [0, PARADIS_PARTIAL_ASSISTANT_LINE_GRACE_MS + 1, PARADIS_STALE_ACTIVITY_MS + 1];

/**
 * 記録ごとの解析の結果の控え。記録が前に読んだときのままなら開かずに返し、変わっていれば続きだけを読んで求め直す。
 */
export class ParadisPersistedActivityResults {
	private readonly results = new Map<string, IResult>();

	/**
	 * @param open 読んでよい場所の記録を開く（開けない・許可の外なら undefined）。読む直前の確かめはここが持つ
	 * @param generationOf SSH の写しの作り直しの番号。変わったら、写しは別の中身になっている
	 */
	constructor(
		private readonly windows: ParadisTranscriptEntryWindows,
		private readonly open: (path: string) => Promise<IParadisOpenTranscript | undefined>,
		private readonly generationOf: (path: string) => number | undefined = () => undefined,
	) { }

	/**
	 * @param listed 一覧を作ったときの記録の印
	 * @param key 解析に渡す、記録の外の値（変わったら求め直す）
	 * @param parse 窓の中の行を解析する。時刻は「最後の書き込みから 2 分・15 分を超えたか」にしか使ってはいけない
	 */
	async read<T>(path: string, listed: IParadisTranscriptStamp, key: string, now: number, parse: (entries: readonly JsonRecord[], mtime: number, now: number) => T): Promise<T> {
		const generation = this.generationOf(path);
		const known = this.results.get(path);
		if (known !== undefined && known.key === key && known.generation === generation && sameStamp(known.stamp, listed)) {
			this.results.delete(path);
			this.results.set(path, known);
			return known.byAge[paradisActivityAgeOf(listed.mtimeMs, now)] as T;
		}
		this.results.delete(path);
		if (known !== undefined && known.generation !== generation) {
			this.windows.forget(path);
		}
		let file: IParadisOpenTranscript | undefined;
		try {
			file = await this.open(path);
			if (file === undefined) {
				return parse([], listed.mtimeMs, now);
			}
			// 印は読む前に取る。読んでいる間に追記されたら、次の一覧の印と合わず、続きを読み直す
			const stamp = await file.stat();
			const entries = await this.windows.read(path, file);
			const byAge = REGIME_AGES.map(age => parse(entries, stamp.mtimeMs, stamp.mtimeMs + age));
			this.results.set(path, { stamp: { dev: stamp.dev, ino: stamp.ino, size: stamp.size, mtimeMs: stamp.mtimeMs }, generation, key, byAge });
			for (const oldest of this.results.keys()) {
				if (this.results.size <= MAX_RESULTS) {
					break;
				}
				this.results.delete(oldest);
			}
			return byAge[paradisActivityAgeOf(stamp.mtimeMs, now)];
		} catch {
			this.windows.forget(path);
			return parse([], listed.mtimeMs, now);
		} finally {
			await file?.close().catch(() => undefined);
		}
	}
}

/** Claude Code の 1 つの記録から求めた活動と、Advisor への相談。 */
export interface IParadisClaudeActivityResult {
	readonly activity: IParadisClaudePersistedActivity;
	readonly advisors: readonly IParadisAgentAdvisorUpdate[];
}

/** 親の会話（`ownerId` 無し）か子の記録から、活動と相談を求める。 */
export async function paradisReadClaudeActivity(results: ParadisPersistedActivityResults, path: string, listed: IParadisTranscriptStamp, ownerId: string | undefined, meta: IParadisClaudeSubagentMeta | undefined, now: number): Promise<IParadisClaudeActivityResult> {
	const { activity, advisors } = await results.read(path, listed, JSON.stringify([ownerId, meta]), now, (entries, mtime, at) => ({
		activity: paradisParseClaudePersistedActivityEntries(ownerId, entries, mtime, at, meta),
		// 結果の無い相談を中断とみなすかは相談を始めた時刻で決まるので、ここでは動作中のまま控え、返すときに決める
		advisors: paradisParseClaudeAdvisorsEntries(ownerId, entries, Number.NEGATIVE_INFINITY),
	}));
	return { activity, advisors: advisors.map(advisor => advisor.status === 'running' && !(now - advisor.startedAt <= PARADIS_STALE_ACTIVITY_MS) ? { ...advisor, status: 'interrupted' } : advisor) };
}
