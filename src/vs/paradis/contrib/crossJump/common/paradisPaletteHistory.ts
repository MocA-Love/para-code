/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 中央のパレットの「履歴」（エージェントのセッション履歴。Claude Code・Codex・OpenCode・Antigravity の過去の会話）の
// 行の文字と並びを決める純関数。会話の一覧はセッション履歴の画面と同じもの（paradisSessionResumeClient の list）を使い、
// 画面（クイックピック）は electron-browser の paradisCrossJump.contribution.ts にある。

import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { localize } from '../../../../nls.js';
import { IParadisResumeSession } from '../../sessionResume/common/paradisSessionResume.js';
import { paradisPaletteMatches } from './paradisCrossJump.js';

/** 「すべて」に混ぜる履歴の件数の上限（打った文字に一致した新しいものから）。 */
export const PARADIS_PALETTE_HISTORY_IN_ALL = 5;
/** 「履歴」のタブに出す件数の上限（行が多すぎると打つたびに並べ直す量が増える）。 */
export const PARADIS_PALETTE_HISTORY_SHOWN = 200;
/** 行の名前（会話のタイトル）の長さの上限。 */
const TITLE_MAX_CHARS = 120;

function pad(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}

/**
 * 行の日時の文字。今日は「今日 14:32」、昨日は「昨日 14:32」、今年は「12/10 14:32」、それより前は「2025/12/10」。
 * 打った文字の一致にも使う（「今日」「12/10」で絞れる）。時刻は手元の時間帯で出す。
 */
export function paradisPaletteHistoryWhen(updatedAt: number, now: number): string {
	const date = new Date(updatedAt);
	const today = new Date(now);
	const time = `${date.getHours()}:${pad(date.getMinutes())}`;
	const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
	if (updatedAt >= startOfToday) {
		return localize('paradis.palette.history.today', "今日 {0}", time);
	}
	const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
	if (updatedAt >= startOfYesterday) {
		return localize('paradis.palette.history.yesterday', "昨日 {0}", time);
	}
	if (date.getFullYear() === today.getFullYear()) {
		return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
	}
	return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** 詳細の欄に出す日時（年から分まで）。 */
export function paradisPaletteHistoryFullDate(timestamp: number): string {
	const date = new Date(timestamp);
	return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${pad(date.getMinutes())}`;
}

/** 会話のタイトルを 1 行にする。改行や続く空白を 1 つの空白にし、長いものは切る。 */
export function paradisPaletteHistoryTitle(title: string): string {
	const flat = title.replace(/\s+/g, ' ').trim();
	const chars = [...flat];
	const clipped = chars.length > TITLE_MAX_CHARS ? `${chars.slice(0, TITLE_MAX_CHARS).join('')}…` : flat;
	return clipped || localize('paradis.palette.history.untitled', "（タイトルなし）");
}

/** 行の名前（クイックピックの label）。`$(...)` はアイコンにしない。 */
export function paradisPaletteHistoryLabel(title: string): string {
	return escapeIcons(paradisPaletteHistoryTitle(title));
}

/** 行の説明（エージェント · スペース · 日時）。打った文字はここにも一致させる。 */
export function paradisPaletteHistoryDescription(agentLabel: string, session: Pick<IParadisResumeSession, 'spaceName' | 'updatedAt'>, now: number): string {
	return escapeIcons([agentLabel, session.spaceName, paradisPaletteHistoryWhen(session.updatedAt, now)].join(' · '));
}

/** パレットの行に使う形（タイトル・説明を作ったもの）。 */
export interface IParadisPaletteHistoryRow {
	readonly session: IParadisResumeSession;
	/** {@link paradisPaletteHistoryLabel}（打った文字の一致にも使う）。 */
	readonly label: string;
	readonly description: string;
}

/**
 * 出す履歴の行。起動しただけの空の会話は外し、打った文字に一致したもの（タイトル・エージェント・スペース・日時）に、
 * 本文だけで一致したもの（`bodyMatches`、全文索引の結果）を足して、新しい順に `limit` 件まで。
 */
export function paradisPaletteHistoryToShow<T extends IParadisPaletteHistoryRow>(rows: readonly T[], query: string, bodyMatches: ReadonlySet<string>, limit: number): T[] {
	const result: T[] = [];
	for (const row of rows) {
		if (row.session.empty === true) {
			continue;
		}
		if (paradisPaletteMatches(query, row.label, row.description) || (!!query.trim() && bodyMatches.has(row.session.catalogId))) {
			result.push(row);
		}
	}
	return result.sort((a, b) => b.session.updatedAt - a.session.updatedAt).slice(0, limit);
}
