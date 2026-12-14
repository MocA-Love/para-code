/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * PC のチャット表示から、Codex の TUI の質問（`request_user_input`）と Plan モードの後の「Implement this plan?」に答えるキー。
 * 副作用の無い関数だけを置く。
 *
 * codex-cli 0.174.0 を、HOME と CODEX_HOME を分けて手元の代役の Responses API へ向け、PTY へ生のバイトを書いて測った
 * （2026-12-14。Plan モードは Shift+Tab で入る）:
 *
 * | 画面 | キー | 結果 |
 * |---|---|---|
 * | 質問が 1 つ（`Question 1/1`） | 数字 | その選択肢で答えを送る（Enter 不要） |
 * | 質問が 2 つ以上（`Question k/N`） | 数字 | その選択肢を選んで次の問いへ進む。最後の問いの数字で全部を送る |
 * | 質問 | Enter | カーソルの選択肢（最初は 1）のまま、残りの問いも既定で全部を送る。送った後の Enter と数字は入力欄へ入る |
 * | 質問の「None of the above」（選択肢の後に Codex が足す行） | 数字 | メモ無しで「None of the above」を送る |
 * | 「Implement this plan?」 | `1` / `2` / `3` | 実装に進む / 会話を新しくして実装に進む / Plan モードに残る（Enter 不要） |
 *
 * そのため Enter は送らず、問いごとに数字を 1 つだけ打つ。メモと「None of the above」は渡さない（メモの Tab の後の文と Enter は、
 * 測った限りでは入力欄へ入って発言として送られた）。打つ前と各キーの直前に、画面がその問い・その選択肢だと確かめる。
 * Codex を更新したら測り直すこと。
 */

import { paradisAgentChoiceMenu } from '../../agentIde/common/paradisAgentChoiceMenu.js';
import type { IParadisAgentChatMessage } from './paradisAgentChat.js';

/** 数字 1 文字で選べる選択肢の数（Codex が足す「None of the above」の行が 10 番にならないように 8 まで）。 */
const MAX_OPTIONS = 8;
/** 1 回の呼び出しで答える問いの数の上限。 */
const MAX_QUESTIONS = 8;
/** 画面の下端から探す行数（質問の画面は常に最下部に出る）。 */
const REGION_LINES = 40;
/** 問いの文と照らす長さ（長い問いは折り返すので、先頭だけを見る）。 */
const QUESTION_TEXT_HEAD = 24;
/** 質問の画面の見出し（`Question 1/2 (2 unanswered)`）。 */
const QUESTION_HEADER = /^\s*Question (?<index>\d+)\/(?<count>\d+)\b/;
/** 質問の画面の最下行の操作説明（`tab to add notes | enter to submit answer | esc to interrupt`。最後の問いは `submit all`）。 */
const QUESTION_HINT = /enter to submit (?:answer|all)/i;
/** 選択肢の行（行頭のカーソル、番号、文言。説明の列とは空白 2 つ以上で分かれる）。 */
const OPTION_LINE = /^\s*(?:[\u203a\u276f>]\s*)?(?<number>\d+)\.\s+(?<label>\S.*)$/;

/** 画面に出る 1 つの問い。 */
export interface IParadisCodexQuestion {
	readonly text: string;
	readonly options: readonly { readonly label: string; readonly description?: string }[];
}

/** 答えを待っている `request_user_input` の呼び出し。 */
export interface IParadisCodexPendingQuestion {
	readonly callId: string;
	readonly questions: readonly IParadisCodexQuestion[];
}

function squash(text: string): string {
	return text.replace(/\s+/g, '');
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * 会話の `request_user_input` の呼び出しから、チャット表示で答えられる問いを読む。切り詰めた・読めない・数字で選べない
 * （選択肢が無い・9 個以上・問いが多すぎる）呼び出しは undefined（今までどおりターミナルで答えてもらう）。
 */
export function paradisCodexPendingQuestion(message: IParadisAgentChatMessage | undefined): IParadisCodexPendingQuestion | undefined {
	if (message === undefined || message.kind !== 'tool_use' || message.tool !== 'request_user_input' || message.toolUseId === undefined || message.truncated === true) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(message.text);
	} catch {
		return undefined;
	}
	const rawQuestions = typeof parsed === 'object' && parsed !== null ? (parsed as { questions?: unknown }).questions : undefined;
	if (!Array.isArray(rawQuestions) || rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
		return undefined;
	}
	const questions: IParadisCodexQuestion[] = [];
	for (const raw of rawQuestions) {
		const item = typeof raw === 'object' && raw !== null ? raw as { question?: unknown; options?: unknown } : {};
		const text = nonEmptyString(item.question);
		if (text === undefined || !Array.isArray(item.options) || item.options.length === 0 || item.options.length > MAX_OPTIONS) {
			return undefined;
		}
		const options: { label: string; description?: string }[] = [];
		for (const rawOption of item.options) {
			const option = typeof rawOption === 'object' && rawOption !== null ? rawOption as { label?: unknown; description?: unknown } : {};
			const label = nonEmptyString(option.label);
			if (label === undefined) {
				return undefined;
			}
			const description = nonEmptyString(option.description);
			options.push(description !== undefined ? { label, description } : { label });
		}
		questions.push({ text, options });
	}
	return { callId: message.toolUseId, questions };
}

/** 画面のどの問いのどの選択肢に打つかの目印。 */
export interface IParadisCodexQuestionScreen {
	/** 1 起点の問いの番号。 */
	readonly index: number;
	readonly count: number;
	/** 問いの文の先頭（空白を除いて照らす）。 */
	readonly textHead: string;
	/** 打つ番号と、その番号の行に出ているはずの選択肢の文言。 */
	readonly option: number;
	readonly label: string;
}

/** 画面の下端に、`expected` の問いが前に出ていて、打つ番号の行が同じ選択肢か。 */
export function paradisCodexQuestionScreenShows(screen: string, expected: IParadisCodexQuestionScreen): boolean {
	const lines = screen.split('\n').slice(-REGION_LINES);
	const headerIndex = lines.findLastIndex(line => QUESTION_HEADER.test(line));
	const groups = headerIndex >= 0 ? QUESTION_HEADER.exec(lines[headerIndex])?.groups : undefined;
	if (groups === undefined || Number(groups.index) !== expected.index || Number(groups.count) !== expected.count) {
		return false;
	}
	const below = lines.slice(headerIndex + 1);
	// 見出しのすぐ下が問いの文（長い問いは折り返す）。操作説明は画面の最後の行（答えた後・中断した後に残った文言には当てない）
	const lastLine = [...lines].reverse().find(line => line.trim().length > 0) ?? '';
	if (!squash(below.slice(0, 4).join('')).startsWith(squash(expected.textHead)) || !QUESTION_HINT.test(lastLine)) {
		return false;
	}
	return below.some(line => {
		const option = OPTION_LINE.exec(line)?.groups;
		return option !== undefined && Number(option.number) === expected.option
			&& option.label.split(/\s{2,}/)[0].trim() === expected.label.trim();
	});
}

/** 打つキーと、各キーの直前に前に出ているはずの問い（`screens[i]` は `parts[i]` の前に照らす）。 */
export interface IParadisCodexQuestionKeyPlan {
	readonly parts: readonly string[];
	readonly screens: readonly IParadisCodexQuestionScreen[];
}

/**
 * 問いごとに選んだ選択肢（0 起点）を、打つキーにする。問いの数と合わない・範囲の外があれば undefined。Enter は含めない。
 */
export function paradisCodexQuestionKeyPlan(question: IParadisCodexPendingQuestion, choices: readonly number[]): IParadisCodexQuestionKeyPlan | undefined {
	const count = question.questions.length;
	if (choices.length !== count) {
		return undefined;
	}
	const parts: string[] = [];
	const screens: IParadisCodexQuestionScreen[] = [];
	for (let index = 0; index < count; index++) {
		const { text, options } = question.questions[index];
		const choice = choices[index];
		if (!Number.isInteger(choice) || choice < 0 || choice >= options.length || options.length > MAX_OPTIONS) {
			return undefined;
		}
		parts.push(String(choice + 1));
		screens.push({ index: index + 1, count, textHead: text.slice(0, QUESTION_TEXT_HEAD), option: choice + 1, label: options[choice].label });
	}
	return { parts, screens };
}

/** 「Implement this plan?」の選択肢（番号は 1 起点。`text` は画面の行の文言で、説明の列とは「 - 」でつないだもの）。 */
export interface IParadisCodexPlanMenuOption {
	readonly n: number;
	readonly text: string;
}

/** 画面に「Implement this plan?」が出ていれば、その選択肢。出ていなければ undefined。 */
export function paradisCodexPlanMenuOptions(screen: string): readonly IParadisCodexPlanMenuOption[] | undefined {
	const menu = paradisAgentChoiceMenu(screen);
	if (menu?.kind !== 'plan_implement' || menu.options.length === 0 || menu.options.length > 9) {
		return undefined;
	}
	return menu.options.map((text, index) => ({ n: index + 1, text }));
}

/** 画面の「Implement this plan?」の `option.n` 番が、選んだときと同じ文言か（打つ直前に確かめる）。 */
export function paradisCodexPlanMenuShows(screen: string, option: IParadisCodexPlanMenuOption): boolean {
	return paradisCodexPlanMenuOptions(screen)?.some(candidate => candidate.n === option.n && candidate.text === option.text) === true;
}

/** 選択肢の文言のうち、ボタンに出す名前（説明の列を外したもの）。 */
export function paradisCodexPlanMenuLabel(option: IParadisCodexPlanMenuOption): string {
	return option.text.split(' - ')[0];
}
