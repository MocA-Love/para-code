/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { createHash } from 'crypto';
import { constants as fsConstants, promises as fs, type Dirent, type Stats } from 'fs';
import type { FileHandle } from 'fs/promises';
import { homedir } from 'os';
import { createRequire } from 'module';
// eslint-disable-next-line local/code-import-patterns
import type { DatabaseSync } from 'node:sqlite';
import { Limiter } from '../../../../base/common/async.js';
import { basename, dirname, isAbsolute, join, relative, resolve } from '../../../../base/common/path.js';
import { compare } from '../../../../base/common/strings.js';
import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IPCServer, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { paradisLocalAgentPath, paradisResolveAgentHomes } from '../../agentBrowser/node/paradisAgentHome.js';
import { paradisIsCodexInjectedText } from '../../agentChat/common/paradisCodexInjectedContext.js';
import { paradisClaudeTranscriptModel } from '../../agentChat/common/paradisAgentSessionStatus.js';
import { paradisClaudeProjectSlug } from '../../../common/paradisClaudeProjectSlug.js';
import { reportParadisDiagnosticError } from '../../sentry/common/paradisSentryDiagnostics.js';
import { paradisOpenCodeCliRegistry, paradisVerifyOpenCodeCliOnThisHost } from '../../agentBrowser/node/paradisOpenCodeCliRegistry.js';
import { paradisIsOpenCodeResumeCli, paradisNormalizeOpenCodeCliLabel } from '../../../../platform/terminal/common/paradisOpenCodeCompatibleCli.js';
import { IParadisOpenCodeDatabase, IParadisOpenCodeSession, listOpenCodeSessions, paradisOpenCodeDatabasePaths, paradisWithOpenCodeDatabase, readOpenCodeMessages, readOpenCodeMessagesIn } from './paradisOpenCodeHistory.js';
import { ParadisSessionSearchTextCache } from './paradisSessionSearchTextCache.js';
import { IParadisClaudeSummaryPlaces, IParadisLinePlace, ParadisClaudeSummaryPlaces } from './paradisClaudeSummaryPlaces.js';
import { paradisSessionFileStamp, ParadisSessionSummaryIndex } from './paradisSessionSummaryIndex.js';
import { IParadisAgentLaunchRecordRequest, ParadisAgentLaunchLedger } from './paradisAgentLaunchLedger.js';
import { IParadisAntigravityConversationSummary, paradisAntigravityBrainRoot, paradisAntigravityCliHome, paradisAntigravitySummariesDatabasePath, paradisAntigravityTranscriptPath, paradisListAntigravityConversations } from './paradisAntigravityHistory.js';
import {
	paradisIsCodexRootSource as isCodexRootSource,
	paradisParseCodexSessionMeta,
	paradisParseTranscriptLine as parseLine,
	paradisTranscriptClipped as clipped,
	paradisTranscriptNumber as number,
	paradisTranscriptRecord as record,
	paradisTranscriptString as string,
} from '../common/paradisSessionTranscript.js';
import {
	IParadisClaudeResumeProfile,
	IParadisResumeLatestMessage,
	IParadisResumeListRequest,
	IParadisResumeMessage,
	IParadisResumeOpenCodeDatabase,
	IParadisResumePreview,
	IParadisResumeSearchResult,
	IParadisResumeSession,
	IParadisResumeSessionDetails,
	IParadisResumeSpace,
	PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS,
	PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS_FILE,
	PARADIS_RESUME_SESSION_ID_PATTERN,
	PARADIS_SESSION_RESUME_CHANNEL,
	ParadisResumeAgent,
	paradisAntigravityModelParts,
	PARADIS_RESUME_MAX_CLAUDE_SESSIONS_PER_SPACE,
	PARADIS_RESUME_MAX_SESSIONS,
} from '../common/paradisSessionResume.js';

const nodeRequire = createRequire(import.meta.url);
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_MESSAGES = 200;
/** コピーする「最初の依頼」の上限。貼り付けた長文もそのまま写せるよう、一覧用より長くする。 */
const MAX_DETAILS_PROMPT_CHARS = 256 * 1024;
// 一覧行の「最新の会話」プレビュー用に transcript の末尾から読む量。
// 最後のメッセージ行がこの長さを超えると採取できないが、その場合は preview(最初のプロンプト)へフォールバックする。
export const LAST_MESSAGE_TAIL_BYTES = 16 * 1024;
// 一覧のプレビューは1行表示なので十分な長さ。電文を膨らませないため preview と同じ上限に切り詰める。
export const LAST_MESSAGE_CHARS = 260;
const MAX_CONCURRENT_LAST_MESSAGE_READS = 8;
const SUMMARY_HEAD_BYTES = 512 * 1024;
/**
 * Claude の記録の末尾から読む量。`/rename` の名前（`custom-title` の行）は、名前を付けた時点の末尾に足されるので、
 * 長い会話では先頭の {@link SUMMARY_HEAD_BYTES} に入らない。名前の行は短いので、末尾はこれだけ読めば足りる。
 */
const SUMMARY_TAIL_BYTES = 256 * 1024;
/** Code Mode の印（`repl-mode` の行）を探すときに先頭から読む量。印は記録の最初の数行にある。 */
const CODE_MODE_HEAD_BYTES = 64 * 1024;
/** 会話の ID から記録を探すときに見るプロジェクトのフォルダの上限。 */
const MAX_CLAUDE_PROJECT_DIRECTORIES = 5000;
const MAX_SEARCH_TEXT_CHARS = 64 * 1024;
const MAX_CATALOG_ENTRIES = 2400;
// tail 再読を避ける最新メッセージキャッシュの上限。catalog の最大件数に合わせる。
const MAX_LATEST_MESSAGE_CACHE_ENTRIES = MAX_CATALOG_ENTRIES;
const DEFAULT_SEARCH_TEXT_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CONCURRENT_SEARCH_TEXT_READS = 4;

/** 記録の最初の依頼（一覧に出す長さに切り詰めたもの）。 */
interface IFirstPromptSummary {
	readonly title: string;
	readonly preview: string;
	readonly at?: number;
}

interface IClaudeTranscriptSummary {
	readonly title: string;
	readonly preview: string;
	readonly createdAt?: number;
	readonly empty: boolean;
	readonly model?: string;
	readonly codeMode: boolean;
}

interface IAntigravityTranscriptSummary {
	readonly firstPrompt?: IFirstPromptSummary;
	readonly model?: string;
}

interface ICodexRolloutSummary {
	readonly id: string;
	readonly cwd: string;
	readonly firstPrompt?: IFirstPromptSummary;
	readonly model?: string;
	readonly effort?: string;
}

/** スペースの場所（正規化したもの）から、そのスペースを引く表。 */
type SpaceAliases = ReadonlyMap<string, IParadisResumeSpace<string>>;

interface ICatalogEntry {
	readonly session: IParadisResumeSession;
	readonly transcriptPath: string;
	readonly allowedRoot: string;
	searchTextPromise?: Promise<string>;
	touchedAt: number;
}

// 以降 `<string>` を明示しているのは、ここが電文を受け取る側だからで、意味がある。
// 共有の型の既定は `ParadisHostPath`（送る側が綴りの規則を通したことの印）で、素の文字列を
// 扱えるのは検証するこちら側だけ。詳細は src/vs/paradis/common/paradisHostPath.ts を参照。
interface INormalizedParadisResumeListRequest extends IParadisResumeListRequest<string> {
	readonly includeArchived: boolean;
}

/** 一覧に出すのはユーザーが起動したスレッドだけ。サブエージェントの rollout は読まなかったことにする。 */
function parseCodexSessionMeta(line: string): { id: string; cwd: string } | undefined {
	const meta = paradisParseCodexSessionMeta(line);
	return meta && !meta.subagent ? { id: meta.id, cwd: meta.cwd } : undefined;
}

function countSearchTermOccurrences(lowercaseValue: string, terms: readonly string[]): number {
	let count = 0;
	for (const term of terms) {
		let offset = 0;
		while ((offset = lowercaseValue.indexOf(term, offset)) !== -1) {
			count++;
			offset += term.length;
		}
	}
	return count;
}

function createSearchSnippet(value: string, terms: readonly string[]): string {
	const normalized = value.replace(/\s+/g, ' ').trim();
	const lower = normalized.toLocaleLowerCase();
	const firstMatch = terms.reduce((nearest, term) => {
		const index = lower.indexOf(term);
		return index === -1 ? nearest : Math.min(nearest, index);
	}, Number.POSITIVE_INFINITY);
	if (!Number.isFinite(firstMatch)) {
		return clipped(normalized, 240);
	}
	const start = Math.max(0, firstMatch - 70);
	const end = Math.min(normalized.length, firstMatch + 170);
	return `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`;
}

interface IFileIdentity {
	readonly dev: number;
	readonly ino: number;
}

interface IVerifiedFile {
	readonly handle: FileHandle;
	readonly stat: Stats;
}

async function openVerifiedFile(filePath: string, allowedRoot: string, expected?: IFileIdentity, beforeOpen?: (filePath: string) => Promise<void>): Promise<IVerifiedFile> {
	const [realRoot, initialRealFile] = await Promise.all([fs.realpath(allowedRoot), fs.realpath(filePath)]);
	if (!pathInside(realRoot, initialRealFile)) {
		throw new Error('Session transcript is outside the allowed history directory.');
	}
	await beforeOpen?.(filePath);
	const flags = fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW;
	const handle = await fs.open(filePath, flags);
	try {
		const [opened, realFile, current] = await Promise.all([handle.stat(), fs.realpath(filePath), fs.stat(filePath)]);
		if (!opened.isFile() || (expected !== undefined && (opened.dev !== expected.dev || opened.ino !== expected.ino))
			|| opened.dev !== current.dev || opened.ino !== current.ino || !pathInside(realRoot, realFile)) {
			throw new Error('Session transcript changed while opening.');
		}
		return { handle, stat: opened };
	} catch (error) {
		await handle.close().catch(() => undefined);
		throw error;
	}
}

async function readBoundedFile(filePath: string, allowedRoot: string, beforeOpen?: (filePath: string) => Promise<void>): Promise<{ text: string; truncated: boolean }> {
	const { handle, stat } = await openVerifiedFile(filePath, allowedRoot, undefined, beforeOpen);
	try {
		if (stat.size <= MAX_PREVIEW_BYTES) {
			const buffer = Buffer.alloc(stat.size);
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
			return { text: buffer.subarray(0, bytesRead).toString('utf8'), truncated: false };
		}
		// 概要用の先頭と、実際に再開する直前の会話がある末尾を残す。境界の途中行は捨てる。
		const headLength = 512 * 1024;
		const tailLength = MAX_PREVIEW_BYTES - headLength;
		const head = Buffer.alloc(headLength);
		const tail = Buffer.alloc(tailLength);
		const [headRead, tailRead] = await Promise.all([
			handle.read(head, 0, head.length, 0),
			handle.read(tail, 0, tail.length, stat.size - tail.length),
		]);
		const headText = head.subarray(0, headRead.bytesRead).toString('utf8').split('\n');
		headText.pop();
		const tailText = tail.subarray(0, tailRead.bytesRead).toString('utf8').split('\n');
		tailText.shift();
		return { text: `${headText.join('\n')}\n${tailText.join('\n')}`, truncated: true };
	} finally {
		await handle.close();
	}
}

/** transcript の末尾 limit バイトを読む。テストから境界挙動を直接検証できるよう export している。 */
export async function readFileTail(filePath: string, allowedRoot: string, limit: number, beforeOpen?: (filePath: string) => Promise<void>): Promise<string> {
	const { handle, stat } = await openVerifiedFile(filePath, allowedRoot, undefined, beforeOpen);
	try {
		if (stat.size === 0) {
			return '';
		}
		const length = Math.min(stat.size, limit);
		const buffer = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buffer, 0, length, stat.size - length);
		const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
		// 先頭は読み飛ばし境界で切れている可能性があるため捨てる。全体を読み切ったときは不要。
		if (stat.size > limit) {
			lines.shift();
		}
		return lines.join('\n');
	} finally {
		await handle.close();
	}
}

/**
 * transcript の末尾から「最新の会話メッセージ」を採取する。末尾から逆順に走査するため、
 * tail 先頭の不完全行(readFileTail が捨てる)や途中の巨大行があっても、その後ろの完全な行に
 * 落ち着く。ただし最終行自体が tail サイズ({@link LAST_MESSAGE_TAIL_BYTES})を超える場合は
 * tail 全体が行境界で切れて採取できず、undefined(preview へのフォールバック)になる。
 * テストから直接検証できるよう export している。
 */
export function extractLatestMessage(tailText: string, agent: ParadisResumeAgent): IParadisResumeLatestMessage | undefined {
	const lines = tailText.split('\n');
	for (let index = lines.length - 1; index >= 0; index--) {
		const message = parseLine(lines[index], agent);
		if (message) {
			// 一覧では1行で表示するため改行を潰す。
			return { role: message.role, text: clipped(message.text.replace(/\s+/g, ' ').trim(), LAST_MESSAGE_CHARS) };
		}
	}
	return undefined;
}

async function readFileHead(filePath: string, allowedRoot: string, expected: IFileIdentity, limit: number, beforeOpen?: (filePath: string) => Promise<void>): Promise<string> {
	const { handle, stat } = await openVerifiedFile(filePath, allowedRoot, expected, beforeOpen);
	try {
		const buffer = Buffer.alloc(Math.min(stat.size, limit));
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		return buffer.subarray(0, bytesRead).toString('utf8');
	} finally {
		await handle.close();
	}
}

/**
 * 先頭 headLimit バイトと、それに収まらなかった場合の末尾 tailLimit バイトを読む（重なる分は末尾から除く）。
 * 末尾の先頭行は境界で切れているので捨てる。
 */
async function readFileHeadAndTail(filePath: string, allowedRoot: string, expected: IFileIdentity, headLimit: number, tailLimit: number, beforeOpen?: (filePath: string) => Promise<void>): Promise<{ head: string; tail: string; /** `tail` が終わる場所（バイト）。 */ tailEnd: number }> {
	const { handle, stat } = await openVerifiedFile(filePath, allowedRoot, expected, beforeOpen);
	try {
		const head = Buffer.alloc(Math.min(stat.size, headLimit));
		const { bytesRead } = await handle.read(head, 0, head.length, 0);
		const headText = head.subarray(0, bytesRead).toString('utf8');
		if (stat.size <= headLimit) {
			return { head: headText, tail: '', tailEnd: stat.size };
		}
		const tailLength = Math.min(stat.size - headLimit, tailLimit);
		const tail = Buffer.alloc(tailLength);
		const tailRead = await handle.read(tail, 0, tail.length, stat.size - tailLength);
		const tailLines = tail.subarray(0, tailRead.bytesRead).toString('utf8').split('\n');
		tailLines.shift();
		return { head: headText, tail: tailLines.join('\n'), tailEnd: stat.size - tailLength + tailRead.bytesRead };
	} finally {
		await handle.close();
	}
}

/**
 * Claude の記録の行から、一覧に出す題を選ぶ。`/rename` の名前（`custom-title`）を、自動で付く題（`ai-title`）より
 * 優先する。どちらも後の行が勝つが、別々に持つので、名前を付けた後に足される `ai-title` に名前が上書きされない。
 * テストから直接確かめられるよう export している。
 */
export function paradisClaudeTranscriptTitle(lines: Iterable<string>): string | undefined {
	let customTitle: string | undefined;
	let aiTitle: string | undefined;
	for (const line of lines) {
		if (!line.includes('Title')) {
			continue;
		}
		let item: Record<string, unknown> | undefined;
		try { item = record(JSON.parse(line)); } catch { continue; }
		if (!item) { continue; }
		customTitle = string(item.customTitle) ?? customTitle;
		aiTitle = string(item.aiTitle) ?? aiTitle;
	}
	return customTitle ?? aiTitle;
}

/**
 * Claude の記録の行から、Code Mode で始めた会話かを読む（最後の `{"type":"repl-mode","replMode":true}` の行）。
 *
 * Claude Code 2.1.331 は、Code Mode の状態をこの行に書く（バンドルの `currentSessionCodeMode`）。記録の先頭と、その後も
 * 繰り返し書き足すので、先頭と末尾を読めば入っている。後の行が勝つ。行が無い会話（Code Mode を使っていない会話、
 * 古い版の会話）は false。再開を断るのはこの値が true の会話だけ（合成の記録で確かめた）。
 * テストから直接確かめられるよう export している。
 */
export function paradisClaudeTranscriptCodeMode(lines: readonly string[]): boolean {
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index];
		if (!line.includes('"repl-mode"')) {
			continue;
		}
		let item: Record<string, unknown> | undefined;
		try { item = record(JSON.parse(line)); } catch { continue; }
		if (item?.type === 'repl-mode' && typeof item.replMode === 'boolean') {
			return item.replMode;
		}
	}
	return false;
}

/**
 * Claude の記録の行から、最後に使ったモデルを選ぶ（後ろの行から見て、最初に見つかった assistant 行の `message.model`）。
 * 空と `<synthetic>` は除き、サブエージェントの行（`isSidechain`）は見ない。テストから直接確かめられるよう export している。
 */
export function paradisClaudeTranscriptLastModel(lines: readonly string[]): string | undefined {
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index];
		if (!line.includes('"assistant"')) {
			continue;
		}
		let item: Record<string, unknown> | undefined;
		try { item = record(JSON.parse(line)); } catch { continue; }
		if (item?.type !== 'assistant' || item.isSidechain === true) {
			continue;
		}
		const model = paradisClaudeTranscriptModel(string(record(item.message)?.model));
		if (model !== undefined) {
			return model;
		}
	}
	return undefined;
}

/** Antigravity CLI の記録の行から、最後の応答（PLANNER_RESPONSE）の `model` を選ぶ（読んだ範囲の中で）。 */
function antigravityTranscriptLastModel(lines: readonly string[]): string | undefined {
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index];
		if (!line.includes('"PLANNER_RESPONSE"')) {
			continue;
		}
		let item: Record<string, unknown> | undefined;
		try { item = record(JSON.parse(line)); } catch { continue; }
		const model = item?.type === 'PLANNER_RESPONSE' ? string(item.model) : undefined;
		if (model !== undefined) {
			return model;
		}
	}
	return undefined;
}

/** Codex の rollout の行から、最後の `turn_context` の model と effort を選ぶ（読んだ範囲の中で）。 */
function codexRolloutModel(lines: readonly string[]): { readonly model?: string; readonly effort?: string } {
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index];
		if (!line.includes('"turn_context"')) {
			continue;
		}
		let item: Record<string, unknown> | undefined;
		try { item = record(JSON.parse(line)); } catch { continue; }
		const context = item?.type === 'turn_context' ? record(item.payload) : undefined;
		const model = string(context?.model);
		if (model !== undefined) {
			const effort = string(context?.effort);
			return { model, ...(effort !== undefined ? { effort } : {}) };
		}
	}
	return {};
}

/** 記録の行から、最初の依頼を選ぶ。 */
function firstPromptSummary(lines: readonly string[], agent: ParadisResumeAgent): IFirstPromptSummary | undefined {
	for (const line of lines) {
		const message = parseLine(line, agent);
		if (message?.role === 'user') {
			return { title: clipped(message.text, 160), preview: clipped(message.text, 260), at: message.timestamp };
		}
	}
	return undefined;
}

/** 記録の行が利用者の依頼なら、その文と時刻。 */
function claudePrompt(line: string): { readonly text: string; readonly timestamp?: number } | undefined {
	const message = parseLine(line, 'claude');
	return message?.role === 'user' && message.text ? { text: message.text, timestamp: message.timestamp } : undefined;
}

function claudeSummary(id: string, title: string | undefined, firstPrompt: string | undefined, createdAt: number | undefined, model: string | undefined, codeMode: boolean): IClaudeTranscriptSummary {
	const display = title ?? firstPrompt ?? id;
	return { title: clipped(display, 160), preview: clipped(firstPrompt ?? display, 260), createdAt, empty: firstPrompt === undefined, model, codeMode };
}

function normalizePath(value: string): string {
	const normalized = resolve(value).replace(/\\/g, '/').replace(/\/$/, '');
	return isWindows ? normalized.toLowerCase() : normalized;
}

function pathInside(root: string, candidate: string): boolean {
	const normalizedRoot = normalizePath(root);
	const normalizedCandidate = normalizePath(candidate);
	return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}/`);
}

/**
 * transcript の置き場所から一覧用の catalogId を作る。同じファイルなら常に同じ値になるので、
 * 全文索引（別の worker）がヒットしたファイルを、一覧の行へ突き合わせるのにも使う。
 */
export function paradisSessionCatalogId(agent: ParadisResumeAgent, transcriptPath: string): string {
	return `session-${createHash('sha256').update(`${agent}\0${normalizePath(transcriptPath)}`).digest('hex').slice(0, 32)}`;
}

export class ParadisSessionResumeService {
	private readonly catalog = new Map<string, ICatalogEntry>();
	private readonly searchTextCache: ParadisSessionSearchTextCache;
	/**
	 * {@link withLinkedPreferredCodexHome} の結果（会話・更新時刻・見つかったホーム・選んでいるホームが同じ間は
	 * 調べ直さない）。値は替える先のホーム（替えないときは null）。
	 */
	private readonly linkedCodexHomeCache = new Map<string, string | null>();
	/** 一覧行プレビューの tail 再読を避けるキャッシュ。キーは catalogId、不変条件(revision)は updatedAt。 */
	private readonly latestMessageCache = new Map<string, {
		readonly revision: number;
		readonly message: IParadisResumeLatestMessage | null;
		readonly promise?: Promise<IParadisResumeLatestMessage | null>;
	}>();
	// 記録から読み取った要約。ファイルが変わっていなければ、一覧を取り直しても読み直さない
	private readonly claudeSummaries = new ParadisSessionSummaryIndex<IClaudeTranscriptSummary>();
	private readonly antigravitySummaries = new ParadisSessionSummaryIndex<IAntigravityTranscriptSummary>();
	/** ユーザーの会話でない記録（サブエージェントなど）は null。 */
	private readonly codexRolloutSummaries = new ParadisSessionSummaryIndex<ICodexRolloutSummary | null>();
	/** Claude の記録の、題と最初の依頼の場所の控え（アプリを起動し直しても残る）。 */
	private readonly claudePlaces: ParadisClaudeSummaryPlaces;
	private readonly searchTextReadLimiter = new Limiter<string>(MAX_CONCURRENT_SEARCH_TEXT_READS);
	private readonly activeListRequests = new Map<string, Promise<readonly IParadisResumeSession[]>>();
	private readonly searchRevisions = new Map<string, number>();
	private searchRevision = 0;
	private readonly resolveAgentHomes: typeof paradisResolveAgentHomes;
	private readonly openCodeDatabases: (requested: readonly IParadisResumeOpenCodeDatabase[]) => Promise<readonly IParadisOpenCodeDatabase[]>;
	private readonly readBoundedFile: typeof readBoundedFile;
	private readonly beforeSummaryRead: ((filePath: string) => Promise<void>) | undefined;
	private readonly beforeTranscriptRead: ((filePath: string) => Promise<void>) | undefined;
	private readonly antigravityHome: string;
	private readonly paraCodeDirectory: string;
	/** エージェントを起動したときの環境変数とフラグの控え（会話ごと。このマシンの `~/.para-code` に置く）。 */
	readonly launchLedger: ParadisAgentLaunchLedger;

	constructor(
		dependencies: {
			readonly resolveAgentHomes?: typeof paradisResolveAgentHomes;
			readonly openCodeDatabases?: (requested: readonly IParadisResumeOpenCodeDatabase[]) => Promise<readonly IParadisOpenCodeDatabase[]>;
			readonly readBoundedFile?: typeof readBoundedFile;
			readonly beforeSummaryRead?: (filePath: string) => Promise<void>;
			readonly beforeTranscriptRead?: (filePath: string) => Promise<void>;
			readonly searchCacheMaxBytes?: number;
			/** Antigravity CLI の記録を探すホーム（既定はこのマシンのホーム。テストは仮のフォルダを渡す）。 */
			readonly antigravityHome?: string;
			/** Code Mode の再開用の設定ファイルを置くフォルダ（既定はこのマシンの `~/.para-code`。テストは仮のフォルダを渡す）。 */
			readonly paraCodeDirectory?: string;
			/** Claude の記録の場所の控えを置くファイル（渡さなければ控えない）。 */
			readonly claudePlacesFile?: string;
		} | undefined,
		@ILogService private readonly logService: ILogService,
	) {
		this.resolveAgentHomes = dependencies?.resolveAgentHomes ?? paradisResolveAgentHomes;
		// 頼まれた DB（接続先で確かめて覚えたもの）と、このマシンで覚えた DB。どちらもこのマシンで確かめ直してから読む
		this.openCodeDatabases = dependencies?.openCodeDatabases ?? (requested => paradisOpenCodeDatabasePaths(process.env, homedir(), [...requested.map(database => ({ path: database.path, cli: database.cli, ...(database.label !== undefined ? { label: database.label } : {}) })), ...paradisOpenCodeCliRegistry.databases()]));
		this.readBoundedFile = dependencies?.readBoundedFile ?? readBoundedFile;
		this.beforeSummaryRead = dependencies?.beforeSummaryRead;
		this.beforeTranscriptRead = dependencies?.beforeTranscriptRead;
		this.antigravityHome = dependencies?.antigravityHome ?? homedir();
		this.paraCodeDirectory = dependencies?.paraCodeDirectory ?? join(homedir(), '.para-code');
		this.launchLedger = new ParadisAgentLaunchLedger(this.paraCodeDirectory, this.logService);
		this.claudePlaces = new ParadisClaudeSummaryPlaces(dependencies?.claudePlacesFile, this.logService);
		this.searchTextCache = new ParadisSessionSearchTextCache(dependencies?.searchCacheMaxBytes ?? DEFAULT_SEARCH_TEXT_CACHE_BYTES);
	}

	async list(request: IParadisResumeListRequest<string>): Promise<readonly IParadisResumeSession[]> {
		const normalizedRequest = this.normalizeListRequest(request);
		const requestKey = this.createListRequestKey(normalizedRequest);
		const activeRequest = this.activeListRequests.get(requestKey);
		if (activeRequest) {
			return activeRequest;
		}

		const listRequest = this.collectList(normalizedRequest).finally(() => {
			if (this.activeListRequests.get(requestKey) === listRequest) {
				this.activeListRequests.delete(requestKey);
			}
		});
		this.activeListRequests.set(requestKey, listRequest);
		return listRequest;
	}

	private normalizeListRequest(request: IParadisResumeListRequest<string>): INormalizedParadisResumeListRequest {
		const seenStateKeys = new Set<string>();
		const seenCwds = new Set<string>();
		const spaces = Array.isArray(request?.spaces) ? request.spaces.filter(space => {
			if (typeof space?.stateKey !== 'string' || space.stateKey.length === 0 || space.stateKey.length > 1000
				|| typeof space?.name !== 'string' || space.name.length === 0 || space.name.length > 500
				|| typeof space?.cwd !== 'string' || space.cwd.length > 32_768 || !isAbsolute(space.cwd)
				|| typeof space?.current !== 'boolean') {
				return false;
			}
			const cwdKey = normalizePath(space.cwd);
			if (seenStateKeys.has(space.stateKey) || seenCwds.has(cwdKey)) {
				return false;
			}
			seenStateKeys.add(space.stateKey);
			seenCwds.add(cwdKey);
			return true;
		}).slice(0, 200).map(space => ({
			stateKey: space.stateKey,
			name: space.name,
			cwd: space.cwd,
			current: space.current,
		})) : [];
		const openCodeDatabases = Array.isArray(request?.openCodeDatabases) ? request.openCodeDatabases.filter(database =>
			typeof database?.path === 'string' && database.path.length <= 1024 && isAbsolute(database.path) && paradisIsOpenCodeResumeCli(database.cli)
			&& (database.label === undefined || paradisNormalizeOpenCodeCliLabel(database.label) === database.label)).slice(0, 64).map(database => ({
				path: database.path, cli: database.cli, ...(database.label !== undefined ? { label: database.label } : {}),
			})) : [];
		const preferredCodexHome = typeof request?.preferredCodexHome === 'string' && request.preferredCodexHome.length <= 4096 && isAbsolute(request.preferredCodexHome)
			? request.preferredCodexHome
			: undefined;
		return { spaces, includeArchived: request.includeArchived === true, ...(openCodeDatabases.length > 0 ? { openCodeDatabases } : {}), ...(preferredCodexHome !== undefined ? { preferredCodexHome } : {}) };
	}

	private createListRequestKey(request: INormalizedParadisResumeListRequest): string {
		return JSON.stringify({
			includeArchived: request.includeArchived,
			openCodeDatabases: request.openCodeDatabases ?? [],
			preferredCodexHome: request.preferredCodexHome ?? null,
			spaces: request.spaces.map(space => ({
				stateKey: space.stateKey,
				name: space.name,
				cwd: space.cwd,
				current: space.current,
			})),
		});
	}

	private async collectList(request: INormalizedParadisResumeListRequest): Promise<readonly IParadisResumeSession[]> {
		const sessions: IParadisResumeSession[] = [];
		// 同じ会話が複数の DB に写っていることがある（互換 CLI が本家の DB から写したものなど）。session id で 1 件にまとめ、
		// 後から更新された方を採る。同じなら先に挙げた DB（覚えた互換 CLI の DB が先）を採る
		const openCodeSessions = new Map<string, { readonly database: IParadisOpenCodeDatabase; readonly saved: IParadisOpenCodeSession }>();
		for (const database of await this.openCodeDatabases(request.openCodeDatabases ?? [])) {
			try {
				for (const saved of await listOpenCodeSessions(database.path, request.spaces.map(space => space.cwd), request.includeArchived, undefined, database.cli)) {
					const previous = openCodeSessions.get(saved.id);
					if (previous === undefined || saved.updatedAt > previous.saved.updatedAt) {
						openCodeSessions.set(saved.id, { database, saved });
					}
				}
			} catch { /* A missing or unsupported database must not hide the other agents' history. */ }
		}
		// 一覧の見出し（最後の発言）は、DB ごとに 1 回だけ開いて読む
		const byDatabase = new Map<string, { readonly database: IParadisOpenCodeDatabase; readonly saved: IParadisOpenCodeSession[] }>();
		for (const { database, saved } of openCodeSessions.values()) {
			const group = byDatabase.get(database.path) ?? { database, saved: [] };
			group.saved.push(saved);
			byDatabase.set(database.path, group);
		}
		for (const { database, saved: savedSessions } of byDatabase.values()) {
			const dbPath = database.path;
			try {
				const previews = await paradisWithOpenCodeDatabase(dbPath, handle => savedSessions.map(saved => {
					try { return readOpenCodeMessagesIn(handle, saved.id, 2); } catch { return undefined; }
				}));
				savedSessions.forEach((saved, index) => {
					const messages = previews[index];
					// normalizePath は `\\` と `/` を揃える（Windows で OpenCode が `/` で持つディレクトリも同じ場所になる）
					const space = request.spaces.find(space => normalizePath(space.cwd) === normalizePath(saved.cwd));
					if (!space || messages === undefined) { return; }
					const latest = [...messages].reverse().find(message => message.kind === 'message');
					const catalogId = this.addSession({
						id: saved.id, agent: 'opencode', cli: saved.cli, ...(database.label !== undefined ? { cliLabel: database.label } : {}), title: saved.title || latest?.text.slice(0, 120) || 'OpenCode',
						preview: latest?.text.slice(0, 260) || '', cwd: saved.cwd, spaceStateKey: space.stateKey, spaceName: space.name,
						currentSpace: space.current, createdAt: saved.createdAt, updatedAt: saved.updatedAt, archived: saved.archived, empty: messages.length === 0,
						...(saved.model !== undefined ? { model: saved.model } : {}), ...(saved.effort !== undefined ? { effort: saved.effort } : {}),
					}, dbPath, dirname(dbPath), sessions);
					// 読んだ最後の発言を覚える（最後の発言を出すときに、会話ごとに DB を開き直して同じ 2 件を読み直さない）
					if (catalogId !== undefined) {
						this.rememberLatestMessage(catalogId, saved.updatedAt, latest ? { role: latest.role, text: clipped(latest.text, LAST_MESSAGE_CHARS) } : null);
					}
				});
			} catch { /* A missing or unsupported database must not hide the other agents' history. */ }
		}
		const spaceAliases = await this.createSpaceAliases(request.spaces);
		await this.collectAntigravity(request.spaces, spaceAliases, sessions, request.includeArchived);
		const homesSeen = new Set<string>();
		/** 新しく開くターミナルが使うホーム（選んでいるアカウントのもの。選んでいなければ既定のホーム）。 */
		const preferredCodexHomes = new Set<string>();
		for (const space of request.spaces) {
			const homes = this.resolveAgentHomes(space.cwd);
			await this.collectClaude(space, homes.claude, homes.matchCwd, sessions);
			// Codex はアカウントごとに別のホームで動くので、全ホームを見る。
			const codexHomes = homes.codexHomes ?? [homes.codex];
			preferredCodexHomes.add(request.preferredCodexHome !== undefined && codexHomes.includes(request.preferredCodexHome) ? request.preferredCodexHome : homes.codex);
			for (const codexHome of codexHomes) {
				if (homesSeen.has(codexHome)) {
					continue;
				}
				homesSeen.add(codexHome);
				// 会話は、それが見つかったホームで再開しないと Codex が見つけられない（別のアカウントを選んで
				// いると、そのアカウントのホームには無いことがある）。既定のホームの会話も含め、再開の要求へ
				// 渡せるよう会話に添える。
				const resumeCodexHome = codexHome;
				const indexed = await this.collectCodex(spaceAliases, codexHome, sessions, request.includeArchived, resumeCodexHome);
				if (!indexed) {
					await this.collectCodexRollouts(spaceAliases, codexHome, sessions, resumeCodexHome);
				}
			}
		}
		// 会話ログはホーム間でハードリンクしているので、同じ会話が複数のホームから見つかる。
		// 新しい順に並べて、同じ会話は1件にする。残すのは、新しく開くターミナルが使うホームで見つかったもの
		// （無ければ最も新しいもの）。再開はその会話のホームで起動するので、先に見つかった既定のホームの方を
		// 残すと、アカウントを切り替えた後も前のアカウントで再開してしまう。更新時刻は最も新しいものにそろえる
		// （同じファイルなので、ホームごとの state DB の記録が古いだけ）。
		const isPreferred = (session: IParadisResumeSession) => session.codexHome !== undefined && preferredCodexHomes.has(session.codexHome);
		const keptSessions = new Map<string, number>();
		const deduplicated: IParadisResumeSession[] = [];
		// 同じ時刻の会話は ID の順。集まる順は読み終えた順なので、決めておかないと開くたびに並びが入れ替わる
		for (const session of sessions.sort((a, b) => b.updatedAt - a.updatedAt || compare(a.id, b.id))) {
			const key = `${session.agent}\0${session.id}`;
			const keptIndex = keptSessions.get(key);
			if (keptIndex === undefined) {
				keptSessions.set(key, deduplicated.length);
				deduplicated.push(session);
			} else if (isPreferred(session) && !isPreferred(deduplicated[keptIndex])) {
				deduplicated[keptIndex] = { ...session, updatedAt: deduplicated[keptIndex].updatedAt };
			}
		}
		// 選んでいるホームの state DB は、リンクで後から入った会話を知らない（Codex の取り込みは初回だけ）ので、
		// そのホームからは一覧に出てこない。同じ場所に同じファイル（ハードリンク）があれば、そのホームで再開させる。
		const visible = await Promise.all(deduplicated.slice(0, PARADIS_RESUME_MAX_SESSIONS).map(session => isPreferred(session) ? session : this.withLinkedPreferredCodexHome(session, preferredCodexHomes)));
		this.trimCatalog(new Set(visible.map(session => session.catalogId)));
		void this.claudePlaces.save();
		return await this.attachLatestMessages(visible);
	}

	/**
	 * Codex の会話の rollout が、選んでいるホームの同じ相対パスに同じファイル（ハードリンク）としてもあれば、
	 * 再開するホームをそちらに替える。別のファイル・無い・読めないときは替えない。
	 */
	private async withLinkedPreferredCodexHome(session: IParadisResumeSession, preferredCodexHomes: ReadonlySet<string>): Promise<IParadisResumeSession> {
		const transcriptPath = this.catalog.get(session.catalogId)?.transcriptPath;
		if (session.agent !== 'codex' || session.codexHome === undefined || transcriptPath === undefined) {
			return session;
		}
		const cacheKey = JSON.stringify([session.catalogId, session.updatedAt, session.codexHome, [...preferredCodexHomes]]);
		let linkedHome = this.linkedCodexHomeCache.get(cacheKey);
		if (linkedHome === undefined) {
			linkedHome = await this.findLinkedPreferredCodexHome(session.codexHome, transcriptPath, preferredCodexHomes);
			if (this.linkedCodexHomeCache.size >= MAX_CATALOG_ENTRIES) {
				this.linkedCodexHomeCache.clear();
			}
			this.linkedCodexHomeCache.set(cacheKey, linkedHome);
		}
		return linkedHome === null ? { ...session, otherCodexAccount: true } : { ...session, codexHome: linkedHome };
	}

	private async findLinkedPreferredCodexHome(codexHome: string, transcriptPath: string, preferredCodexHomes: ReadonlySet<string>): Promise<string | null> {
		const relativePath = relative(codexHome, transcriptPath);
		if (relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
			return null;
		}
		try {
			const original = await fs.lstat(transcriptPath);
			for (const preferredHome of preferredCodexHomes) {
				const linked = await fs.lstat(join(preferredHome, relativePath)).catch(() => undefined);
				if (linked?.isFile() && original.isFile() && linked.dev === original.dev && linked.ino === original.ino) {
					return preferredHome;
				}
			}
		} catch {
			// 読めなければ見つかったホームのまま
		}
		return null;
	}

	/**
	 * 一覧行のプレビューを「最新(最後)の会話」にするため、各 transcript の末尾から
	 * 最新メッセージを採取して上書きする。読めないセッションは latestMessage なしのまま
	 * 返り、エディタ側で最初のプロンプトへフォールバックする。
	 * 結果は catalogId+updatedAt をキーにキャッシュし、不変な refresh では tail を読み直さない。
	 */
	private async attachLatestMessages(visible: readonly IParadisResumeSession[]): Promise<readonly IParadisResumeSession[]> {
		const entries = visible.map(session => [session.catalogId, this.catalog.get(session.catalogId)] as const)
			.filter((entry): entry is readonly [string, ICatalogEntry] => entry[1] !== undefined);
		if (entries.length === 0) {
			return visible;
		}
		const latestMessages = new Map<string, IParadisResumeLatestMessage>();
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < entries.length) {
				const [catalogId, entry] = entries[cursor++];
				try {
					const message = await this.getLatestMessage(entry);
					if (message) {
						latestMessages.set(catalogId, message);
					}
				} catch { /* 採取できないセッションは preview へフォールバックさせる */ }
			}
		};
		await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_LAST_MESSAGE_READS, entries.length) }, () => worker()));
		if (latestMessages.size === 0) {
			return visible;
		}
		return visible.map(session => {
			const latestMessage = latestMessages.get(session.catalogId);
			return latestMessage ? { ...session, latestMessage } : session;
		});
	}

	/**
	 * catalogId+updatedAt が不変なら前回の採取結果を再利用し、refresh のたびに全 visible 分の
	 * tail を読み直さないようにする。読み取り途中の同時要求は1つの物理 read に合流する。
	 * 採取できなかったことは負キャッシュとして覚えるが、読み取り例外(一時的な失敗の可能性)
	 * は覚えず、キャッシュから外して次回再試行する。
	 */
	private getLatestMessage(entry: ICatalogEntry): Promise<IParadisResumeLatestMessage | null> {
		const catalogId = entry.session.catalogId;
		const revision = entry.session.updatedAt;
		const cached = this.latestMessageCache.get(catalogId);
		if (cached?.revision === revision) {
			return cached.promise ?? Promise.resolve(cached.message);
		}
		const promise = (entry.session.agent === 'opencode'
			? readOpenCodeMessages(entry.transcriptPath, entry.session.id, 2).then(messages => {
				const message = [...messages].reverse().find(message => message.kind === 'message');
				return message ? { role: message.role, text: clipped(message.text, LAST_MESSAGE_CHARS) } : null;
			})
			: readFileTail(entry.transcriptPath, entry.allowedRoot, LAST_MESSAGE_TAIL_BYTES, this.beforeSummaryRead)
				.then(tail => extractLatestMessage(tail, entry.session.agent) ?? null))
			.then(message => {
				this.rememberLatestMessage(catalogId, revision, message);
				return message;
			}, error => {
				const current = this.latestMessageCache.get(catalogId);
				if (current?.promise === promise) {
					this.latestMessageCache.delete(catalogId);
				}
				throw error;
			});
		this.latestMessageCache.set(catalogId, { revision, message: null, promise });
		return promise;
	}

	private rememberLatestMessage(catalogId: string, revision: number, message: IParadisResumeLatestMessage | null): void {
		if (this.latestMessageCache.size >= MAX_LATEST_MESSAGE_CACHE_ENTRIES && !this.latestMessageCache.has(catalogId)) {
			this.latestMessageCache.clear();
		}
		this.latestMessageCache.set(catalogId, { revision, message });
	}

	/**
	 * 一覧の Codex の会話（{@link IParadisResumeSession.otherCodexAccount}）を、新しく開くターミナルが使うホームへ
	 * ハードリンクし、そのホームを返す（そこで再開すれば、選んでいるアカウントで続けられる）。`preferredCodexHome` は
	 * 一覧の要求と同じ決まりで使う（このマシンの Codex のホームでなければ既定のホーム）。既にあれば何もしない。
	 * 同じ場所に別のファイルがある・別のボリュームでリンクできないときは失敗する（コピーはしない）。
	 */
	async linkCodexSession(catalogId: string, preferredCodexHome: string | undefined): Promise<string> {
		const entry = this.catalog.get(catalogId);
		const sourceHome = entry?.session.codexHome;
		if (!entry || entry.session.agent !== 'codex' || sourceHome === undefined || !pathInside(entry.allowedRoot, entry.transcriptPath)) {
			throw new Error('Session is no longer available.');
		}
		const homes = this.resolveAgentHomes(entry.session.cwd);
		const codexHomes = homes.codexHomes ?? [homes.codex];
		const targetHome = typeof preferredCodexHome === 'string' && codexHomes.includes(preferredCodexHome) ? preferredCodexHome : homes.codex;
		if (targetHome === sourceHome) {
			return targetHome;
		}
		const relativePath = relative(sourceHome, entry.transcriptPath);
		if (!codexHomes.includes(sourceHome) || relativePath.length === 0 || relativePath.startsWith('..') || isAbsolute(relativePath)) {
			throw new Error('Session is no longer available.');
		}
		const original = await fs.lstat(entry.transcriptPath);
		if (!original.isFile()) {
			throw new Error('Session is no longer available.');
		}
		const targetPath = join(targetHome, relativePath);
		// 会話ログが入るので、同じ PC の別ユーザーから読めないようにする（会話ログの共有と同じ）。
		await fs.mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
		try {
			await fs.link(entry.transcriptPath, targetPath);
		} catch (error) {
			const existing = (error as NodeJS.ErrnoException).code === 'EEXIST' ? await fs.lstat(targetPath).catch(() => undefined) : undefined;
			if (!existing?.isFile() || existing.dev !== original.dev || existing.ino !== original.ino) {
				throw error;
			}
		}
		// 一覧を引き直したときに、リンクしたホームの会話として出す。
		this.linkedCodexHomeCache.clear();
		return targetHome;
	}

	/**
	 * Claude Code の会話を ID から探し、再開のしかたを答える（バナー・分岐・スマホからの再開は ID しか持たない）。
	 *
	 * 記録は `cwd` のエージェントのホーム（WSL の中のフォルダならディストロのホーム）の `projects/<フォルダ>/<id>.jsonl`。
	 * `cwd` のフォルダに無ければ、ほかのプロジェクトのフォルダも見る（会話を始めたフォルダが `cwd` と違うことがある）。
	 * 見つからない・読めないときは Code Mode でない扱いにする（従来どおりのコマンドで再開する）。
	 * `wantSettingsFile` なら、Code Mode の会話のときだけ設定ファイルを書いてパスを返す（PowerShell・cmd 向け）。
	 */
	async claudeResumeProfile(sessionId: string, cwd: string | undefined, wantSettingsFile: boolean): Promise<IParadisClaudeResumeProfile> {
		if (!PARADIS_RESUME_SESSION_ID_PATTERN.test(sessionId)) {
			return { codeMode: false };
		}
		const validCwd = cwd !== undefined && cwd.length <= 32_768 && isAbsolute(cwd) ? cwd : undefined;
		const homes = this.resolveAgentHomes(validCwd ?? homedir());
		try {
			const transcript = await this.findClaudeTranscript(homes.claude, sessionId, validCwd === undefined ? undefined : homes.matchCwd);
			if (transcript === undefined) {
				return { codeMode: false };
			}
			const data = await readFileHeadAndTail(transcript.path, homes.claude, transcript.identity, CODE_MODE_HEAD_BYTES, SUMMARY_TAIL_BYTES, this.beforeSummaryRead);
			const headLines = data.head.split('\n');
			if (!paradisClaudeTranscriptCodeMode(data.tail.length > 0 ? [...headLines, ...data.tail.split('\n')] : headLines)) {
				return { codeMode: false };
			}
		} catch (error) {
			this.logService.debug('[ParadisSessionResume] unable to read the Claude session to resume', error);
			return { codeMode: false };
		}
		// WSL の中の CLI から、この Windows のプロセスが書いたファイルは同じパスでは読めない。WSL のシェルには JSON を直接渡す
		if (!wantSettingsFile || homes.wsl !== undefined) {
			return { codeMode: true };
		}
		try {
			return { codeMode: true, settingsFile: await this.writeClaudeCodeModeSettingsFile() };
		} catch (error) {
			this.logService.warn('[ParadisSessionResume] unable to write the Code Mode resume settings file', error);
			return { codeMode: true };
		}
	}

	/** `projects/<フォルダ>/<id>.jsonl` のうち、いちばん新しいもの。`matchCwd` のフォルダにあれば、ほかは見ない。 */
	private async findClaudeTranscript(claudeHome: string, sessionId: string, matchCwd: string | undefined): Promise<{ readonly path: string; readonly identity: IFileIdentity } | undefined> {
		const projects = join(claudeHome, 'projects');
		const [realHome, realProjects] = await Promise.all([fs.realpath(claudeHome), fs.realpath(projects)]);
		if (!pathInside(realHome, realProjects)) {
			return undefined;
		}
		const name = `${sessionId}.jsonl`;
		const statTranscript = async (directory: string): Promise<{ readonly path: string; readonly identity: IFileIdentity; readonly updatedAt: number } | undefined> => {
			const path = join(projects, directory, name);
			try {
				const stat = await fs.lstat(path);
				return stat.isFile() ? { path, identity: { dev: stat.dev, ino: stat.ino }, updatedAt: stat.mtimeMs } : undefined;
			} catch {
				return undefined;
			}
		};
		if (matchCwd !== undefined) {
			const inCwd = await statTranscript(paradisClaudeProjectSlug(matchCwd));
			if (inCwd !== undefined) {
				return inCwd;
			}
		}
		const directories = (await fs.readdir(projects, { withFileTypes: true })).filter(entry => entry.isDirectory()).slice(0, MAX_CLAUDE_PROJECT_DIRECTORIES);
		let newest: { readonly path: string; readonly identity: IFileIdentity; readonly updatedAt: number } | undefined;
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < directories.length) {
				const found = await statTranscript(directories[cursor++].name);
				if (found !== undefined && (newest === undefined || found.updatedAt > newest.updatedAt)) {
					newest = found;
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(16, directories.length) }, () => worker()));
		return newest;
	}

	/**
	 * Code Mode の再開用の設定を `~/.para-code/` のファイルに書き、絶対パスを返す。中身が同じなら書かない。
	 * 中身は固定で、再開のたびに確かめ直すので、ほかの誰かが書き換えていても元に戻る。
	 * 別名のファイルに書いてから名前を替える（書きかけのファイルを CLI に読ませない）。
	 */
	private async writeClaudeCodeModeSettingsFile(): Promise<string> {
		const path = join(this.paraCodeDirectory, PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS_FILE);
		const content = `${PARADIS_CLAUDE_CODE_MODE_RESUME_SETTINGS}\n`;
		const current = await fs.readFile(path, 'utf8').catch(() => undefined);
		if (current !== content) {
			await fs.mkdir(this.paraCodeDirectory, { recursive: true });
			const temporary = `${path}.${generateUuid()}.tmp`;
			try {
				await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
				await fs.rename(temporary, path);
			} catch (error) {
				await fs.rm(temporary, { force: true }).catch(() => undefined);
				throw error;
			}
		}
		return path;
	}

	/**
	 * 「…」メニューのコピー・開く操作に使う、ログの置き場所と最初の依頼の全文。
	 * 一覧には最初の依頼を切り詰めて載せているので、コピー用はここで読み直す。
	 */
	/**
	 * 一覧に載せた会話の、ログの置き場所だけ（中身は読まない）。会話の履歴の道具（mobileRelay/node/paradisAgentPastHistory.ts）が
	 * 後ろから読むのに使う。一覧に無い・許可した場所の外なら undefined。
	 */
	transcriptPathOf(catalogId: string): string | undefined {
		const entry = this.catalog.get(catalogId);
		if (!entry || entry.session.agent === 'opencode' || !pathInside(entry.allowedRoot, entry.transcriptPath)) {
			return undefined;
		}
		entry.touchedAt = Date.now();
		return entry.transcriptPath;
	}

	async details(catalogId: string): Promise<IParadisResumeSessionDetails> {
		const entry = this.catalog.get(catalogId);
		if (!entry || !pathInside(entry.allowedRoot, entry.transcriptPath)) {
			throw new Error('Session is no longer available.');
		}
		entry.touchedAt = Date.now();
		if (entry.session.agent === 'opencode') {
			const messages = await readOpenCodeMessages(entry.transcriptPath, entry.session.id, 2000, 'asc', { toolOutput: false });
			return { transcriptPath: entry.transcriptPath, firstPrompt: messages.find(message => message.role === 'user' && message.kind === 'message')?.text };
		}
		const data = await this.readBoundedFile(entry.transcriptPath, entry.allowedRoot, this.beforeTranscriptRead);
		let firstPrompt: string | undefined;
		for (const line of data.text.split('\n')) {
			const message = parseLine(line, entry.session.agent, MAX_DETAILS_PROMPT_CHARS);
			if (message?.role === 'user') {
				firstPrompt = message.text;
				break;
			}
		}
		return { transcriptPath: entry.transcriptPath, firstPrompt };
	}

	async preview(catalogId: string, rawQuery?: string): Promise<IParadisResumePreview> {
		const entry = this.catalog.get(catalogId);
		if (!entry || !pathInside(entry.allowedRoot, entry.transcriptPath)) {
			throw new Error('Session is no longer available.');
		}
		entry.touchedAt = Date.now();
		const data = entry.session.agent === 'opencode' ? { text: '', truncated: false }
			: await this.readBoundedFile(entry.transcriptPath, entry.allowedRoot, this.beforeTranscriptRead);
		const messages: IParadisResumeMessage[] = entry.session.agent === 'opencode'
			? (await readOpenCodeMessages(entry.transcriptPath, entry.session.id, 2000, 'desc', { toolOutput: false })).filter(message => message.kind === 'message').map(message => ({ role: message.role, text: message.text, timestamp: message.ts }))
			: data.text.split('\n').flatMap(line => {
				const message = parseLine(line, entry.session.agent);
				return message ? [message] : [];
			});
		const terms = rawQuery?.trim().toLocaleLowerCase().slice(0, 200).split(/\s+/).filter(Boolean) ?? [];
		let visible: readonly IParadisResumeMessage[];
		if (terms.length === 0) {
			visible = messages.slice(-MAX_PREVIEW_MESSAGES);
		} else {
			const visibleIndices = new Set<number>();
			const matchingIndices = new Set<number>();
			for (let index = 0; index < messages.length; index++) {
				const text = messages[index].text.toLocaleLowerCase();
				if (terms.some(term => text.includes(term))) {
					matchingIndices.add(index);
					visibleIndices.add(Math.max(0, index - 1));
					visibleIndices.add(index);
					visibleIndices.add(Math.min(messages.length - 1, index + 1));
				}
			}
			visible = visibleIndices.size > 0
				? [...visibleIndices].sort((a, b) => a - b).slice(0, MAX_PREVIEW_MESSAGES).map(index => ({ ...messages[index], rawSearchMatch: matchingIndices.has(index) }))
				: messages.slice(-MAX_PREVIEW_MESSAGES);
		}
		return { messages: visible, truncated: data.truncated || messages.length > visible.length };
	}

	async search(clientId: string, rawQuery: string, requestedCatalogIds: readonly string[]): Promise<readonly IParadisResumeSearchResult[]> {
		const revision = ++this.searchRevision;
		this.searchRevisions.set(clientId, revision);
		const terms = rawQuery.trim().toLocaleLowerCase().slice(0, 200).split(/\s+/).filter(Boolean);
		if (terms.length === 0) {
			const result = requestedCatalogIds.slice(0, PARADIS_RESUME_MAX_SESSIONS).filter(catalogId => this.catalog.has(catalogId)).map(catalogId => ({
				catalogId, matchCount: 0, snippet: '', source: 'metadata' as const,
			}));
			if (this.searchRevisions.get(clientId) === revision) {
				this.searchRevisions.delete(clientId);
			}
			return result;
		}
		const matches: IParadisResumeSearchResult[] = [];
		// 全文走査は検索時だけ。各検索の並列数を抑えつつ、service全体でもreadを制限する。
		const entries = [...new Set(requestedCatalogIds)].slice(0, PARADIS_RESUME_MAX_SESSIONS)
			.map(catalogId => [catalogId, this.catalog.get(catalogId)] as const)
			.filter((entry): entry is readonly [string, ICatalogEntry] => entry[1] !== undefined);
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < entries.length && this.searchRevisions.get(clientId) === revision) {
				const [catalogId, entry] = entries[cursor++];
				entry.touchedAt = Date.now();
				const metadata = `${entry.session.title}\n${entry.session.preview}\n${entry.session.cwd}\n${entry.session.id}\n${entry.session.spaceName}`;
				let searchable = metadata;
				let searchableLower = metadata.toLocaleLowerCase();
				let source: IParadisResumeSearchResult['source'] = 'metadata';
				if (!terms.every(term => searchableLower.includes(term))) {
					try {
						const searchText = await this.getSearchText(entry);
						searchable += `\n${searchText}`;
						searchableLower += `\n${searchText.toLocaleLowerCase()}`;
						source = 'conversation';
					} catch { /* 一時的なread失敗は次の検索で再試行する */ }
				}
				if (terms.every(term => searchableLower.includes(term))) {
					const snippetSource = source === 'conversation' ? searchable.slice(metadata.length + 1) : metadata;
					matches.push({
						catalogId,
						matchCount: countSearchTermOccurrences(searchableLower, terms),
						snippet: createSearchSnippet(snippetSource, terms),
						source,
					});
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, entries.length) }, () => worker()));
		const isLatestRevision = this.searchRevisions.get(clientId) === revision;
		if (isLatestRevision) {
			this.searchRevisions.delete(clientId);
		}
		return isLatestRevision ? matches : [];
	}

	private getSearchText(entry: ICatalogEntry): Promise<string> {
		const catalogId = entry.session.catalogId;
		const revision = entry.session.updatedAt;
		const cached = this.searchTextCache.get(catalogId, revision);
		if (cached !== undefined) {
			return Promise.resolve(cached);
		}
		if (entry.searchTextPromise !== undefined) {
			return entry.searchTextPromise;
		}
		const searchTextPromise = this.searchTextReadLimiter.queue(async () => {
			const cachedAfterWait = this.searchTextCache.get(catalogId, revision);
			if (cachedAfterWait !== undefined) {
				return cachedAfterWait;
			}
			if (entry.session.agent === 'opencode') {
				return (await readOpenCodeMessages(entry.transcriptPath, entry.session.id, 2000, 'desc', { toolOutput: false })).map(message => message.text).join('\n').slice(-MAX_SEARCH_TEXT_CHARS);
			}
			const data = await this.readBoundedFile(entry.transcriptPath, entry.allowedRoot, this.beforeTranscriptRead);
			const parts: string[] = [];
			for (const line of data.text.split('\n')) {
				const message = parseLine(line, entry.session.agent);
				if (message) {
					parts.push(message.text);
				}
			}
			const fullText = parts.join('\n');
			const searchable = fullText.length <= MAX_SEARCH_TEXT_CHARS
				? fullText
				: `${fullText.slice(0, 16 * 1024)}\n${fullText.slice(-(MAX_SEARCH_TEXT_CHARS - 16 * 1024))}`;
			return searchable;
		});
		entry.searchTextPromise = searchTextPromise;
		void searchTextPromise.then(searchable => {
			const current = this.catalog.get(catalogId);
			if (current?.session.updatedAt === revision && current.searchTextPromise === searchTextPromise) {
				this.searchTextCache.set(catalogId, revision, searchable);
			}
		}, () => undefined).finally(() => {
			if (entry.searchTextPromise === searchTextPromise) {
				entry.searchTextPromise = undefined;
			}
			const current = this.catalog.get(catalogId);
			if (current?.session.updatedAt === revision && current.searchTextPromise === searchTextPromise) {
				current.searchTextPromise = undefined;
			}
		});
		return searchTextPromise;
	}

	/** 一覧へ足す。足したら catalogId を返す（足さなかったら undefined）。 */
	private addSession(session: Omit<IParadisResumeSession, 'catalogId'>, transcriptPath: string, allowedRoot: string, target: IParadisResumeSession[]): string | undefined {
		if (!PARADIS_RESUME_SESSION_ID_PATTERN.test(session.id) || !isAbsolute(transcriptPath) || !pathInside(allowedRoot, transcriptPath)) {
			return undefined;
		}
		const catalogId = paradisSessionCatalogId(session.agent, session.agent === 'opencode' ? `${transcriptPath}#${session.id}` : transcriptPath);
		const complete: IParadisResumeSession = { ...session, catalogId };
		const previous = this.catalog.get(catalogId);
		if (previous?.session.updatedAt !== complete.updatedAt) {
			this.searchTextCache.delete(catalogId);
			this.latestMessageCache.delete(catalogId);
		}
		const searchTextPromise = previous?.session.updatedAt === complete.updatedAt ? previous.searchTextPromise : undefined;
		this.catalog.set(catalogId, { session: complete, transcriptPath, allowedRoot, searchTextPromise, touchedAt: Date.now() });
		target.push(complete);
		return catalogId;
	}

	private trimCatalog(protectedCatalogIds: ReadonlySet<string>): void {
		if (this.catalog.size <= MAX_CATALOG_ENTRIES) {
			return;
		}
		const oldest = [...this.catalog.entries()]
			.filter(([catalogId]) => !protectedCatalogIds.has(catalogId))
			.sort((a, b) => a[1].touchedAt - b[1].touchedAt)
			.slice(0, this.catalog.size - MAX_CATALOG_ENTRIES);
		for (const [catalogId] of oldest) {
			this.catalog.delete(catalogId);
			this.searchTextCache.delete(catalogId);
			this.latestMessageCache.delete(catalogId);
		}
	}

	private async collectClaude(space: IParadisResumeSpace<string>, claudeHome: string, matchCwd: string, target: IParadisResumeSession[]): Promise<void> {
		const resolvedCwd = await fs.realpath(space.cwd).catch(() => matchCwd);
		const slug = paradisClaudeProjectSlug(matchCwd === space.cwd ? resolvedCwd : matchCwd);
		const directory = join(claudeHome, 'projects', slug);
		let names: string[];
		try {
			names = await fs.readdir(directory);
			const [realHome, realDirectory] = await Promise.all([fs.realpath(claudeHome), fs.realpath(directory)]);
			if (!pathInside(realHome, realDirectory)) {
				return;
			}
		} catch {
			return;
		}
		const transcriptNames = names.filter(name => name.endsWith('.jsonl'));
		const discovered: { id: string; transcriptPath: string; updatedAt: number; stat: Stats }[] = [];
		let statCursor = 0;
		const statWorker = async (): Promise<void> => {
			while (statCursor < transcriptNames.length) {
				const name = transcriptNames[statCursor++];
				const id = basename(name, '.jsonl');
				if (!PARADIS_RESUME_SESSION_ID_PATTERN.test(id)) {
					continue;
				}
				const transcriptPath = join(directory, name);
				try {
					const stat = await fs.lstat(transcriptPath);
					if (stat.isFile()) {
						discovered.push({ id, transcriptPath, updatedAt: stat.mtimeMs, stat });
					}
				} catch { /* ファイルが走査中に消えた場合は無視する */ }
			}
		};
		await Promise.all(Array.from({ length: Math.min(8, transcriptNames.length) }, () => statWorker()));
		const candidates = discovered
			.sort((a, b) => b.updatedAt - a.updatedAt || compare(a.id, b.id))
			.slice(0, PARADIS_RESUME_MAX_CLAUDE_SESSIONS_PER_SPACE);
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < candidates.length) {
				const candidate = candidates[cursor++];
				try {
					const summary = await this.claudeSummaries.get(candidate.transcriptPath, candidate.stat, () => this.readClaudeSummary(candidate.id, candidate.transcriptPath, claudeHome, candidate.stat));
					this.addSession({
						id: candidate.id, agent: 'claude', title: summary.title, preview: summary.preview,
						cwd: space.cwd, spaceStateKey: space.stateKey, spaceName: space.name, currentSpace: space.current,
						createdAt: summary.createdAt, updatedAt: candidate.updatedAt, archived: false, empty: summary.empty,
						...(summary.model !== undefined ? { model: summary.model } : {}),
						...(summary.codeMode ? { codeMode: true as const } : {}),
					}, candidate.transcriptPath, claudeHome, target);
				} catch (error) {
					this.logService.debug('[ParadisSessionResume] unable to read Claude session', error);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, () => worker()));
	}

	private async readClaudeSummary(id: string, transcriptPath: string, claudeHome: string, stat: Stats): Promise<IClaudeTranscriptSummary> {
		const stamp = paradisSessionFileStamp(stat);
		const places = await this.claudePlaces.get(transcriptPath, stamp);
		const known = places && await this.readClaudeSummaryAt(id, transcriptPath, claudeHome, stat, places);
		if (known) {
			return known;
		}
		const data = await readFileHeadAndTail(transcriptPath, claudeHome, stat, SUMMARY_HEAD_BYTES, SUMMARY_TAIL_BYTES, this.beforeSummaryRead);
		const headLines = data.head.split('\n');
		const lines = data.tail.length > 0 ? [...headLines, ...data.tail.split('\n')] : headLines;
		const title = paradisClaudeTranscriptTitle(lines);
		const promptIndex = headLines.findIndex(line => claudePrompt(line) !== undefined);
		const prompt = promptIndex === -1 ? undefined : claudePrompt(headLines[promptIndex]);
		const model = paradisClaudeTranscriptLastModel(lines);
		const codeMode = paradisClaudeTranscriptCodeMode(lines);
		const titleIndex = title === undefined ? -1 : lines.findLastIndex(line => paradisClaudeTranscriptTitle([line]) === title);
		const linePlace = (index: number): IParadisLinePlace | undefined => {
			if (index === -1) {
				return undefined;
			}
			const length = Buffer.byteLength(lines[index]);
			// 先頭から読んだ行は前から、末尾から読んだ行は後ろから数える
			return index < headLines.length
				? { offset: lines.slice(0, index).reduce((offset, line) => offset + Buffer.byteLength(line) + 1, 0), length }
				: { offset: lines.slice(index + 1).reduce((offset, line) => offset - Buffer.byteLength(line) - 1, data.tailEnd) - length, length };
		};
		await this.claudePlaces.set(transcriptPath, stamp, { prompt: linePlace(promptIndex), title: linePlace(titleIndex), createdAt: prompt?.timestamp, model, codeMode });
		return claudeSummary(id, title, prompt?.text, prompt?.timestamp, model, codeMode);
	}

	/** 控えてある場所の行だけを読んで要約を作る。その場所に思ったとおりの行が無ければ undefined（呼び出し側が全体を読み直す）。 */
	private async readClaudeSummaryAt(id: string, transcriptPath: string, claudeHome: string, stat: Stats, places: IParadisClaudeSummaryPlaces): Promise<IClaudeTranscriptSummary | undefined> {
		const { handle } = await openVerifiedFile(transcriptPath, claudeHome, stat, this.beforeSummaryRead);
		try {
			const readLine = async (place: IParadisLinePlace | undefined): Promise<string | undefined> => {
				if (!place || place.offset + place.length > stat.size) {
					return undefined;
				}
				const buffer = Buffer.alloc(place.length);
				const { bytesRead } = await handle.read(buffer, 0, buffer.length, place.offset);
				return buffer.subarray(0, bytesRead).toString('utf8');
			};
			const promptLine = await readLine(places.prompt);
			const titleLine = await readLine(places.title);
			const prompt = promptLine !== undefined ? claudePrompt(promptLine) : undefined;
			const title = titleLine !== undefined ? paradisClaudeTranscriptTitle([titleLine]) : undefined;
			if ((places.prompt && !prompt) || (places.title && title === undefined)) {
				return undefined;
			}
			return claudeSummary(id, title, prompt?.text, places.createdAt, places.model, places.codeMode);
		} finally {
			await handle.close();
		}
	}

	/**
	 * Antigravity CLI の会話。一覧は agy の `conversation_summaries.db`（子の会話を除き、アーカイブした会話は
	 * `includeArchived` のときだけ）、会話を始めたフォルダは
	 * `workspace_uris`、中身は `brain/<id>/.system_generated/logs/transcript_full.jsonl`。記録の無い会話（起動した
	 * だけのもの）は出さない。検索は agy の全文検索の索引（fts5、`unicode61` の区切り）を使わず、ほかのエージェントと
	 * 同じく記録の本文で探す（その区切りは日本語の語の途中に一致しないため、同じ語で探しても結果がそろわない）。
	 * SSH の接続先では、REH の側の同じサービスが接続先のホームを読む。
	 */
	private async collectAntigravity(spaces: readonly IParadisResumeSpace<string>[], spaceAliases: SpaceAliases, target: IParadisResumeSession[], includeArchived: boolean): Promise<void> {
		if (spaces.length === 0) {
			return;
		}
		const cliHome = paradisAntigravityCliHome(this.antigravityHome);
		const brainRoot = paradisAntigravityBrainRoot(this.antigravityHome);
		let conversations: readonly IParadisAntigravityConversationSummary[];
		try {
			conversations = paradisListAntigravityConversations(paradisAntigravitySummariesDatabasePath(this.antigravityHome), PARADIS_RESUME_MAX_SESSIONS, includeArchived);
			const [realHome, realBrain] = await Promise.all([fs.realpath(cliHome), fs.realpath(brainRoot)]);
			if (!pathInside(realHome, realBrain)) {
				return;
			}
		} catch (error) {
			// agy を使っていない（一覧が無い）のが普通なので、報告せずに Antigravity CLI の分だけ出さない
			this.logService.debug('[ParadisSessionResume] unable to read the Antigravity CLI conversation list', error);
			return;
		}
		const candidates = conversations.flatMap(conversation => {
			const space = conversation.workspaces.map(workspace => this.matchSpace(spaceAliases, workspace)).find(match => match !== undefined);
			return space !== undefined ? [{ conversation, space }] : [];
		});
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < candidates.length) {
				const { conversation, space } = candidates[cursor++];
				const transcriptPath = paradisAntigravityTranscriptPath(brainRoot, conversation.id);
				try {
					const stat = await fs.lstat(transcriptPath).catch(() => undefined);
					if (!stat?.isFile()) {
						continue;
					}
					const { firstPrompt, model } = await this.antigravitySummaries.get(transcriptPath, stat, () => this.readAntigravitySummary(transcriptPath, brainRoot, stat));
					const display = conversation.title || conversation.preview;
					this.addSession({
						id: conversation.id, agent: 'antigravity', title: display ? clipped(display, 160) : firstPrompt?.title || conversation.id, preview: firstPrompt?.preview || clipped(conversation.preview || display || conversation.id, 260),
						cwd: space.cwd, spaceStateKey: space.stateKey, spaceName: space.name, currentSpace: space.current,
						createdAt: firstPrompt?.at, updatedAt: conversation.updatedAt ?? stat.mtimeMs, archived: conversation.archived, empty: firstPrompt === undefined,
						...(model !== undefined ? paradisAntigravityModelParts(model) : {}),
					}, transcriptPath, brainRoot, target);
				} catch (error) {
					this.logService.debug('[ParadisSessionResume] unable to read Antigravity CLI conversation', error);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, () => worker()));
	}

	private async readAntigravitySummary(transcriptPath: string, brainRoot: string, identity: IFileIdentity): Promise<IAntigravityTranscriptSummary> {
		const data = await readFileHeadAndTail(transcriptPath, brainRoot, identity, SUMMARY_HEAD_BYTES, SUMMARY_TAIL_BYTES, this.beforeSummaryRead);
		const headLines = data.head.split('\n');
		return {
			firstPrompt: firstPromptSummary(headLines, 'antigravity'),
			model: antigravityTranscriptLastModel(data.tail.length > 0 ? [...headLines, ...data.tail.split('\n')] : headLines),
		};
	}

	/** スペースの場所の表。同じ場所が 2 度出てきたら、先のスペースを採る。 */
	private async createSpaceAliases(spaces: readonly IParadisResumeSpace<string>[]): Promise<SpaceAliases> {
		const aliases = new Map<string, IParadisResumeSpace<string>>();
		const realCwds = await Promise.all(spaces.map(space => fs.realpath(space.cwd).catch(() => space.cwd)));
		spaces.forEach((space, index) => {
			for (const root of [space.cwd, this.resolveAgentHomes(space.cwd).matchCwd, realCwds[index]]) {
				const key = normalizePath(root);
				if (!aliases.has(key)) {
					aliases.set(key, space);
				}
			}
		});
		return aliases;
	}

	/** `cwd` を含むスペースのうち、いちばん近い（深い）もの。フォルダを上へたどって表を引く（スペースの数だけ比べない）。 */
	private matchSpace(aliases: SpaceAliases, cwd: string): IParadisResumeSpace<string> | undefined {
		let folder = normalizePath(cwd);
		while (true) {
			const space = aliases.get(folder);
			if (space !== undefined) {
				return space;
			}
			const parent = folder.lastIndexOf('/');
			if (parent === -1) {
				return undefined;
			}
			folder = folder.slice(0, parent);
		}
	}

	private async collectCodex(spaceAliases: SpaceAliases, codexHome: string, target: IParadisResumeSession[], includeArchived: boolean, resumeCodexHome?: string): Promise<boolean> {
		let database: DatabaseSync | undefined;
		try {
			const names = await fs.readdir(codexHome);
			const databaseName = names.filter(name => /^state_\d+\.sqlite$/.test(name)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
			if (!databaseName) {
				return false;
			}
			const { DatabaseSync: DatabaseSyncCtor } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
			database = new DatabaseSyncCtor(join(codexHome, databaseName), { readOnly: true });
			const columns = new Set((database.prepare('PRAGMA table_info(threads)').all() as Array<{ name?: unknown }>).map(column => string(column.name)).filter((column): column is string => !!column));
			if (!columns.has('id') || !columns.has('cwd') || !columns.has('rollout_path')) {
				return false;
			}
			const createdAtExpression = columns.has('created_at_ms') && columns.has('created_at')
				? 'COALESCE(created_at_ms, created_at * 1000) AS created_at_value'
				: columns.has('created_at_ms') ? 'created_at_ms AS created_at_value'
					: columns.has('created_at') ? 'created_at * 1000 AS created_at_value' : '0 AS created_at_value';
			const updatedAtExpression = columns.has('updated_at_ms') && columns.has('updated_at')
				? 'COALESCE(updated_at_ms, updated_at * 1000) AS updated_at_value'
				: columns.has('updated_at_ms') ? 'updated_at_ms AS updated_at_value'
					: columns.has('updated_at') ? 'updated_at * 1000 AS updated_at_value' : '0 AS updated_at_value';
			const sourceExpression = columns.has('source') ? 'source' : `'' AS source`;
			const select = [
				'rollout_path',
				columns.has('title') ? 'title' : `'' AS title`,
				columns.has('name') ? 'name' : 'NULL AS name',
				columns.has('first_user_message') ? 'first_user_message' : `'' AS first_user_message`,
				columns.has('preview') ? 'preview' : `'' AS preview`,
				createdAtExpression,
				columns.has('archived') ? 'archived' : '0 AS archived',
				columns.has('git_branch') ? 'git_branch' : 'NULL AS git_branch',
				columns.has('model') ? 'model' : 'NULL AS model',
				columns.has('reasoning_effort') ? 'reasoning_effort' : 'NULL AS reasoning_effort',
			].join(', ');
			// Codex 0.171 のサイドチャット（`tui_workspace`。本会話から fork した裏の会話）は、保存すると threads に
			// `attached_thread_parent_id` 付きの行を持つ。本会話の裏なので再開の一覧には出さない（Codex 自身の一覧も同じく隠す）
			const conditions = [
				...(!includeArchived && columns.has('archived') ? ['archived = 0'] : []),
				...(columns.has('attached_thread_parent_id') ? ['attached_thread_parent_id IS NULL'] : []),
			];
			const archivedClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
			// 並べるのは、絞り込みに要る短い列だけにする。題や最初の発言は長いことがあり、全行の分を並べると会話の多い DB で
			// 何秒もかかる（同期で、その間このプロセスは止まる）。長い列は、一覧に出す行の分だけ ID で読む。
			// 2 つの間に Codex が会話を更新しても食い違わないよう、読む間は 1 つの読み取りのトランザクションで同じ時点を見る
			const order = database.prepare(`SELECT id, cwd, ${sourceExpression}, ${updatedAtExpression} FROM threads ${archivedClause} ORDER BY updated_at_value DESC, id DESC`);
			const details = database.prepare(`SELECT ${select} FROM threads WHERE id = ?`);
			const spaceByCwd = new Map<string, IParadisResumeSpace<string> | undefined>();
			const seenIds = new Set<string>();
			let accepted = 0;
			database.exec('BEGIN');
			try {
				for (const value of order.all()) {
					const thread = record(value);
					const id = string(thread?.id);
					const cwd = string(thread?.cwd);
					if (!id || !cwd || seenIds.has(id)) {
						continue;
					}
					seenIds.add(id);
					if (!spaceByCwd.has(cwd)) {
						spaceByCwd.set(cwd, this.matchSpace(spaceAliases, cwd));
					}
					const space = spaceByCwd.get(cwd);
					if (!space || !isCodexRootSource(string(thread?.source))) {
						continue;
					}
					const row = record(details.get(id));
					const rollout = string(row?.rollout_path);
					if (!rollout) {
						continue;
					}
					const homes = this.resolveAgentHomes(space.cwd);
					const transcriptPath = paradisLocalAgentPath(homes, rollout);
					// 古い Codex は差し込んだ文（`<environment_context>` 等）を title・最初の発言として state DB に残している
					const userText = (value: unknown) => { const text = string(value); return text !== undefined && !paradisIsCodexInjectedText(text) ? text : undefined; };
					const title = string(row?.name) ?? userText(row?.title) ?? userText(row?.first_user_message) ?? userText(row?.preview) ?? id;
					const preview = userText(row?.preview) ?? userText(row?.first_user_message) ?? title;
					const model = string(row?.model);
					const effort = model !== undefined ? string(row?.reasoning_effort) : undefined;
					this.addSession({
						id, agent: 'codex', title: clipped(title, 160), preview: clipped(preview, 260), cwd: space.cwd,
						spaceStateKey: space.stateKey, spaceName: space.name, currentSpace: space.current,
						createdAt: number(row?.created_at_value), updatedAt: number(thread?.updated_at_value) || Date.now(),
						archived: number(row?.archived) === 1, empty: !string(row?.name) && !string(row?.title) && !string(row?.first_user_message) && !string(row?.preview), gitBranch: string(row?.git_branch),
						...(resumeCodexHome !== undefined ? { codexHome: resumeCodexHome } : {}),
						...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}),
					}, transcriptPath, codexHome, target);
					if (++accepted >= PARADIS_RESUME_MAX_SESSIONS) {
						break;
					}
				}
			} finally {
				database.exec('COMMIT');
			}
			return true;
		} catch (error) {
			// Not reported when the reporter is unwired (REH has no Sentry SDK), so this is a
			// no-op there and only reaches Sentry from the shared process. Warning severity because
			// the caller falls back to the slower per-file rollout scan rather than losing sessions.
			reportParadisDiagnosticError('owned', 'session-resume', 'codex-index-unavailable', error, undefined, 'warning');
			this.logService.debug('[ParadisSessionResume] unable to read Codex session index', error);
			return false;
		} finally {
			database?.close();
		}
	}

	private async collectCodexRollouts(spaceAliases: SpaceAliases, codexHome: string, target: IParadisResumeSession[], resumeCodexHome?: string): Promise<void> {
		const sessionsRoot = join(codexHome, 'sessions');
		try {
			const [realHome, realSessionsRoot] = await Promise.all([fs.realpath(codexHome), fs.realpath(sessionsRoot)]);
			if (!pathInside(realHome, realSessionsRoot)) {
				return;
			}
		} catch {
			return;
		}
		const paths: string[] = [];
		const collect = async (directory: string, depth: number): Promise<void> => {
			let entries: Dirent[];
			try {
				entries = await fs.readdir(directory, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				const path = join(directory, entry.name);
				if (entry.isDirectory() && depth < 3) {
					await collect(path, depth + 1);
				} else if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) {
					paths.push(path);
				}
			}
		};
		await collect(sessionsRoot, 0);
		const candidates: { path: string; updatedAt: number; stat: Stats }[] = [];
		let statCursor = 0;
		const statWorker = async (): Promise<void> => {
			while (statCursor < paths.length) {
				const path = paths[statCursor++];
				try {
					const stat = await fs.lstat(path);
					if (stat.isFile()) {
						candidates.push({ path, updatedAt: stat.mtimeMs, stat });
					}
				} catch { /* 走査中に消えたrolloutは無視する */ }
			}
		};
		await Promise.all(Array.from({ length: Math.min(8, paths.length) }, () => statWorker()));
		candidates.sort((a, b) => b.updatedAt - a.updatedAt || compare(a.path, b.path));
		candidates.splice(PARADIS_RESUME_MAX_SESSIONS);
		let readCursor = 0;
		const readWorker = async (): Promise<void> => {
			while (readCursor < candidates.length) {
				const candidate = candidates[readCursor++];
				try {
					const summary = await this.codexRolloutSummaries.get(candidate.path, candidate.stat, () => this.readCodexRolloutSummary(candidate.path, codexHome, candidate.stat));
					const space = summary ? this.matchSpace(spaceAliases, summary.cwd) : undefined;
					if (!summary || !space || !PARADIS_RESUME_SESSION_ID_PATTERN.test(summary.id)) {
						continue;
					}
					const { firstPrompt, model, effort } = summary;
					this.addSession({
						id: summary.id, agent: 'codex', title: firstPrompt?.title ?? summary.id, preview: firstPrompt?.preview ?? summary.id, cwd: space.cwd,
						spaceStateKey: space.stateKey, spaceName: space.name, currentSpace: space.current,
						createdAt: firstPrompt?.at, updatedAt: candidate.updatedAt, archived: false, empty: firstPrompt === undefined,
						...(resumeCodexHome !== undefined ? { codexHome: resumeCodexHome } : {}),
						...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}),
					}, candidate.path, codexHome, target);
				} catch (error) {
					this.logService.debug('[ParadisSessionResume] unable to read Codex rollout', error);
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, () => readWorker()));
	}

	private async readCodexRolloutSummary(path: string, codexHome: string, identity: IFileIdentity): Promise<ICodexRolloutSummary | null> {
		const lines = (await readFileHead(path, codexHome, identity, SUMMARY_HEAD_BYTES, this.beforeSummaryRead)).split('\n');
		const meta = parseCodexSessionMeta(lines[0] ?? '');
		return meta ? { ...meta, firstPrompt: firstPromptSummary(lines, 'codex'), ...codexRolloutModel(lines) } : null;
	}
}

/**
 * `search` の revision 追跡に使うクライアント識別子。shared process の ctx は string、REH の ctx は
 * `{clientId}` を持つ接続情報。想定外の形の ctx では、失効の的にならない一意な値を都度作る
 * （`String(ctx)` に倒すと全クライアントが同じキーへ落ちて、無関係な検索同士が誤って
 * 打ち切り合うため、"検索が失効しない"側へ倒す方が安全）。
 */
function clientIdFrom(ctx: unknown): string {
	if (typeof ctx === 'string') {
		return ctx;
	}
	const clientId = (ctx as { clientId?: unknown } | undefined)?.clientId;
	return typeof clientId === 'string' ? clientId : generateUuid();
}

export class ParadisSessionResumeChannel<TContext = string> implements IServerChannel<TContext> {
	constructor(private readonly service: ParadisSessionResumeService) { }

	listen<T>(_ctx: TContext, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	call<T>(ctx: TContext, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		switch (command) {
			case 'list': return this.service.list((args[0] ?? {}) as IParadisResumeListRequest<string>) as Promise<T>;
			case 'details': return this.service.details(typeof args[0] === 'string' ? args[0] : '') as Promise<T>;
			case 'claudeResumeProfile': return this.service.claudeResumeProfile(typeof args[0] === 'string' ? args[0] : '', typeof args[1] === 'string' ? args[1] : undefined, args[2] === true) as Promise<T>;
			// ペインでの起動の控え（renderer が知らせる）と、再開のときの読み出し。古いサーバーには無い（呼ぶ側が従来のコマンドへ落とす）
			case 'recordAgentLaunch': return this.service.launchLedger.record((args[0] ?? {}) as IParadisAgentLaunchRecordRequest) as Promise<T>;
			case 'agentLaunchProfile': return this.service.launchLedger.profile(args[0], args[1]) as Promise<T>;
			case 'linkCodexSession': return this.service.linkCodexSession(typeof args[0] === 'string' ? args[0] : '', typeof args[1] === 'string' ? args[1] : undefined) as Promise<T>;
			case 'preview': return this.service.preview(typeof args[0] === 'string' ? args[0] : '', typeof args[1] === 'string' ? args[1] : undefined) as Promise<T>;
			// 3 つ目は呼び出し元の印（パレット・スマホ）。同じウィンドウの別の呼び出し元の検索を打ち切らないよう、新しいものだけを生かす単位を分ける
			case 'search': return this.service.search(typeof args[2] === 'string' && /^[a-z-]{1,20}$/.test(args[2]) ? `${clientIdFrom(ctx)}\0${args[2]}` : clientIdFrom(ctx), typeof args[0] === 'string' ? args[0] : '', Array.isArray(args[1]) ? args[1].filter((value): value is string => typeof value === 'string') : []) as Promise<T>;
			// ブリッジ対応の OpenCode 互換 CLI の名乗りを、このマシン（SSH の接続先なら REH サーバー）で確かめる
			case 'verifyOpenCodeCli': {
				const input = args[0] as { pid?: unknown; command?: unknown; databasePath?: unknown } | undefined;
				if (!input || typeof input.pid !== 'number' || !Number.isSafeInteger(input.pid) || typeof input.command !== 'string' || (input.databasePath !== undefined && typeof input.databasePath !== 'string')) {
					return Promise.resolve(undefined as T);
				}
				return paradisVerifyOpenCodeCliOnThisHost({ pid: input.pid, command: input.command, ...(typeof input.databasePath === 'string' ? { databasePath: input.databasePath } : {}) }) as Promise<T>;
			}
			default: throw new Error(`Method not found: ${command}`);
		}
	}
}

/** 控えを置くファイル。読み取る記録と同じマシンの、起動の控え（{@link ParadisAgentLaunchLedger}）と同じフォルダ。 */
function claudePlacesFile(): string {
	return join(homedir(), '.para-code', 'session-history-places.json');
}

export function registerParadisSessionResume(server: IPCServer<string>, logService: ILogService): IDisposable {
	const service = new ParadisSessionResumeService({ claudePlacesFile: claudePlacesFile() }, logService);
	server.registerChannel(PARADIS_SESSION_RESUME_CHANNEL, new ParadisSessionResumeChannel(service));
	return { dispose() { } };
}

/**
 * serverServices.ts（REH）の登録点から1行で呼べるファクトリ。
 *
 * SSH 接続先の ~/.claude・~/.codex が実際に transcript を持つ側。shared process 版は常に手元の
 * マシンで動き、接続先のホームには一切到達できないため、同じチャネルを接続先にも生やす。
 */
export function registerParadisSessionResumeForServer<TContext>(server: IPCServer<TContext>, logService: ILogService): IDisposable {
	const service = new ParadisSessionResumeService({ claudePlacesFile: claudePlacesFile() }, logService);
	server.registerChannel(PARADIS_SESSION_RESUME_CHANNEL, new ParadisSessionResumeChannel<TContext>(service));
	// service は取り置きの Map しか持たず（開いた handle は都度 close される）、解放すべき資源が無い。
	return { dispose() { } };
}
