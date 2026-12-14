/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * モバイルからの Antigravity CLI（`agy`）の許可・質問の答えを、agy の画面へ打つキーにする。副作用の無い関数だけを置く。
 *
 * agy 1.5.23・1.5.28 を、HOME を分けて Gemini API の鍵の経路を手元のスタブに向けて動かし、PTY へ生のバイトを書いて測った
 * （2026-12-10）。キーは 2 版で同じ:
 *
 * | 画面 | キー | 結果 |
 * |---|---|---|
 * | コマンドの許可（`1. Yes, run command` … `4. No, cancel`） | `1` | すぐ実行（Enter 不要） |
 * | ファイルの作成・編集の許可（`1. Yes, allow creation` … `3. No, deny creation`） | `1` | すぐ作成 |
 * | どちらの許可も | Esc | 拒否して、ターンも止まる（hook は何も来ない） |
 * | 質問（`Question k/N: <問い>`、選択肢の後に `Write-in...`） | 数字 | 単一選択はその選択肢で確定し、次の質問へ進む。最後の質問なら全部を送る |
 * | 複数選択の質問 | 数字・Enter | 数字はその選択肢の ✓ を切り替える。Enter で確定して次へ進む |
 *
 * 許可の hook（paradisAntigravityApproval.ts）が `{"decision":"allow"}` を返しても、既定のモード（request-review）の agy は
 * 自分の許可の画面を出す（同じ測定）。そのため「許可」は hook を何も書かずに終わらせ、出てきた画面へ `1` を打って確定する。
 * 拒否は hook の `deny` が効く（画面は出ず、ターンは続く）。
 *
 * 打つ前と、各キーの直前に、画面がその許可・質問の画面かを確かめる（確かめられなければ打たない）。agy を更新したら測り直すこと。
 */

/** 許可の画面で「許可」を選ぶキー（コマンド・ファイルのどちらの画面も 1 番が許可）。 */
export const PARADIS_ANTIGRAVITY_ALLOW_KEY = '1';

/** 画面の下端から探す行数（許可・質問の画面は常に最下部に出る）。 */
const REGION_LINES = 30;
/** 許可の画面の 1 番の行（`> 1. Yes, run command` / `  1. Yes, allow creation`）。 */
const ALLOW_OPTION_LINE = /^\s*(?:>\s*)?1\.\s+Yes\b/;
/** 許可・質問の画面の最下行の操作説明。 */
const CANCEL_HINT = /\besc to cancel\b/i;
/** 質問の画面の見出し（`Question 1/2: Pick a color`）。 */
const QUESTION_HEADER = /^\s*Question (?<index>\d+)\/(?<count>\d+):\s*(?<text>.*)$/;
/** 質問の画面の、選択肢の後に agy が足す自由入力の行。 */
const WRITE_IN_LINE = /^\s*(?:>\s*)?\d+\.\s+Write-in\.\.\.\s*$/;
/** 見出しの問いの文と照らす長さ（長い問いは折り返すので、先頭だけを見る）。 */
const QUESTION_TEXT_HEAD = 24;
/** 数字 1 文字で選べる選択肢の数（自由入力の行の番号が 10 にならないように 8 まで）。 */
const MAX_OPTIONS = 8;

function region(screen: string): string[] {
	return screen.split('\n').slice(-REGION_LINES);
}

function squash(text: string): string {
	return text.replace(/\s+/g, '');
}

/** 許可の対象の一片を探す、`1. Yes` の行から上の行数（許可の画面の枠の中だけを見る。上に残った本文やコマンドの出力を拾わない）。 */
const PIECE_LINES_ABOVE_ALLOW = 15;
/** 許可の対象をそのまま照らす長さの上限。超えたら先頭と末尾を照らす（同じ接頭辞の別のコマンドと見分けるため）。 */
const PIECE_FULL_MAX = 40;
const PIECE_HEAD = 28;
const PIECE_TAIL = 12;

/**
 * 画面の下端に agy の許可の画面が出ていて、1 番が「Yes」で始まり、（`piece` があれば）その許可の対象の一片が `1. Yes` の行の
 * すぐ上に見えるか。`piece` は空白を除いて照らす（長いコマンドの折り返しを跨いでも合うように）。改行で区切った一片
 * （{@link paradisAntigravityApprovalPiece} の先頭と末尾）は、どれも見えていることを条件にする。
 */
export function paradisAntigravityPermissionPromptShows(screen: string, piece?: string): boolean {
	const lines = region(screen);
	const allowIndex = lines.findLastIndex(line => ALLOW_OPTION_LINE.test(line));
	if (allowIndex < 0 || !lines.some(line => CANCEL_HINT.test(line)) || lines.some(line => QUESTION_HEADER.test(line))) {
		return false;
	}
	if (piece === undefined) {
		return true;
	}
	const prompt = squash(lines.slice(Math.max(0, allowIndex - PIECE_LINES_ABOVE_ALLOW), allowIndex).join(''));
	const parts = piece.split('\n').map(squash).filter(part => part.length > 0);
	return parts.length > 0 && parts.every(part => prompt.includes(part));
}

/**
 * 許可のカードの中身から、agy の許可の画面に出ているはずの一片（{@link paradisAntigravityPermissionPromptShows} の `piece`）を作る。
 * 画面に出るのはコマンドかファイルのパス（説明は出ない）。パスは agy が実体のパス（macOS の /tmp は /private/tmp）で出すので、
 * 最後の名前だけを使う。空白を除いて 3 文字に満たなければ undefined（画面を確かめられないので、キーを打たない）。長い対象は
 * 先頭と末尾を改行でつなぐ（`touch /tmp/a/p1` と `touch /tmp/a/p2` のように先頭だけでは見分けられないため）。
 * モバイルとデスクトップのチャット欄の両方が使う。
 */
export function paradisAntigravityApprovalPiece(request: { readonly command?: string; readonly path?: string } | undefined): string | undefined {
	const target = (request?.command ?? request?.path?.split(/[\\/]/).filter(part => part.length > 0).pop())?.replace(/\s+/g, '');
	if (target === undefined || target.length < 3) {
		return undefined;
	}
	return target.length <= PIECE_FULL_MAX ? target : `${target.slice(0, PIECE_HEAD)}\n${target.slice(-PIECE_TAIL)}`;
}

/** 質問の画面で、どの問いが前に出ているかを照らす目印。 */
export interface IParadisAntigravityQuestionScreen {
	/** 1 起点の問いの番号。 */
	readonly index: number;
	readonly count: number;
	/** 問いの文の先頭（空白を除いて照らす）。 */
	readonly textHead: string;
}

/** 画面の下端に、`expected` の問いの質問の画面が出ているか。 */
export function paradisAntigravityQuestionScreenShows(screen: string, expected: IParadisAntigravityQuestionScreen): boolean {
	const lines = region(screen);
	if (!lines.some(line => WRITE_IN_LINE.test(line))) {
		return false;
	}
	return lines.some(line => {
		const groups = QUESTION_HEADER.exec(line)?.groups;
		return groups !== undefined && Number(groups.index) === expected.index && Number(groups.count) === expected.count
			&& squash(groups.text).startsWith(squash(expected.textHead));
	});
}

/** 送る形の問い（会話の写しの質問のカードから）。 */
export interface IParadisAntigravityQuestionShape {
	readonly text: string;
	readonly optionCount: number;
	readonly multiSelect: boolean;
}

/** 問いへの答え（自由入力は扱わない）。 */
export type ParadisAntigravityQuestionAnswer =
	| { readonly kind: 'option'; readonly index: number }
	| { readonly kind: 'multi'; readonly indices: readonly number[] }
	| { readonly kind: 'text' };

/** 打つキーと、各キーの直前に前に出ているはずの問い（`screens[i]` は `parts[i]` の前に照らす）。 */
export interface IParadisAntigravityQuestionKeyPlan {
	readonly parts: readonly string[];
	readonly screens: readonly IParadisAntigravityQuestionScreen[];
}

/**
 * 答えを agy の質問の画面へ打つキーにする。打てない答え（自由入力・選択肢の範囲の外・空の複数選択・9 個以上の選択肢・
 * 数が合わない）があれば undefined（PC で答えてもらう）。
 */
export function paradisAntigravityQuestionKeyPlan(questions: readonly IParadisAntigravityQuestionShape[], answers: readonly ParadisAntigravityQuestionAnswer[]): IParadisAntigravityQuestionKeyPlan | undefined {
	if (questions.length === 0 || questions.length !== answers.length) {
		return undefined;
	}
	const parts: string[] = [];
	const screens: IParadisAntigravityQuestionScreen[] = [];
	for (let index = 0; index < questions.length; index++) {
		const question = questions[index];
		const answer = answers[index];
		if (question.optionCount < 1 || question.optionCount > MAX_OPTIONS) {
			return undefined;
		}
		const screen = { index: index + 1, count: questions.length, textHead: question.text.trim().slice(0, QUESTION_TEXT_HEAD) };
		const inRange = (option: number) => Number.isInteger(option) && option >= 0 && option < question.optionCount;
		let keys: string[];
		if (answer.kind === 'option' && !question.multiSelect && inRange(answer.index)) {
			keys = [String(answer.index + 1)];
		} else if (answer.kind === 'multi' && question.multiSelect && answer.indices.length > 0 && answer.indices.every(inRange) && new Set(answer.indices).size === answer.indices.length) {
			keys = [...answer.indices.map(option => String(option + 1)), '\r'];
		} else {
			return undefined;
		}
		for (const key of keys) {
			parts.push(key);
			screens.push(screen);
		}
	}
	return { parts, screens };
}

/** ウィンドウへ渡った目印を読む（形が違えば undefined）。`partCount` と同じ数だけ要る。 */
export function paradisReadAntigravityQuestionScreens(value: unknown, partCount: number): IParadisAntigravityQuestionScreen[] | undefined {
	if (!Array.isArray(value) || value.length !== partCount) {
		return undefined;
	}
	const screens: IParadisAntigravityQuestionScreen[] = [];
	for (const item of value) {
		const { index, count, textHead } = (typeof item === 'object' && item !== null ? item : {}) as { index?: unknown; count?: unknown; textHead?: unknown };
		if (typeof index !== 'number' || typeof count !== 'number' || typeof textHead !== 'string' || !Number.isInteger(index) || !Number.isInteger(count)
			|| index < 1 || index > count || count > 20 || textHead.length > 200) {
			return undefined;
		}
		screens.push({ index, count, textHead });
	}
	return screens;
}
