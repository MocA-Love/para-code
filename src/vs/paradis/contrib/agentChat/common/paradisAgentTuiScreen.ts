/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// エージェントの TUI（Claude Code / Codex）へ、質問・承認の回答を打鍵として流す部品のうち、画面の文字列だけを見る部分。
//
// もとは agentChat/browser/paradisAgentTuiInput.ts にあったもの。ターミナルのインスタンスに触れないので、Rex のペイン
// （shared process が Rex の画面の文字を読む。rexBridge/node/paradisRexBridge.ts）からも使えるよう common に移した。
// キー列そのものは mobileRelay/common/paradisAgentQuestionKeys.ts が組み立てる。ここは「いつ・どう流すか」だけを持つ。

import { StringSHA1 } from '../../../../base/common/hash.js';
import { paradisAgentStartupScreenState } from '../../agentIde/common/paradisAgentStartupScreen.js';
import { runInParadisSpan } from '../../sentry/common/paradisSentryDiagnostics.js';
import { paradisCodexApprovalFormHeadingAt } from '../../mobileRelay/common/paradisAgentApprovalOptions.js';
import type { ParadisAgentKind } from './paradisAgentDescriptor.js';

/**
 * 質問の選択肢が画面に出るのを待つ上限。ここを過ぎたら待たずに流す（送信を止める門ではない）。
 *
 * 実測（Claude Code 2.1.223）では、質問が描かれてから打鍵が効くまでに待ちが要る。待たずに
 * 送った1打鍵は入力欄へ吸われて消え、3秒待った同じ打鍵は通った。上限はその実測より少し広く取る。
 */
const INTERACTION_READY_TIMEOUT_MS = 5_000;
/**
 * 選択肢が見えてから打鍵するまでの一拍（描画とフォーカス移動の隙間ぶん）。Claude Code 2.1.326 と 2.1.332 の実測では、質問と
 * 許可の確認は描かれてから 150ms 未満の番号を捨てる（150ms 以降は通る）。
 */
const INTERACTION_READY_SETTLE_MS = 400;
/** 画面を見に行く間隔。 */
const INTERACTION_READY_POLL_MS = 150;


/**
 * 画面に目印が出ているかを、**空白と改行を無視して**照合する。
 *
 * ターミナルは幅で折り返し、折り返しの境目には改行が入る。Para Code は2Dグリッドで
 * 狭いペインが常態なので、素朴な部分一致だと日本語ラベルなどは折り返しでほぼ必ず外れる。
 * 目印側も同じ規則で作る（paradisQuestionReadyMarker）。
 */
export function paradisScreenShowsMarker(screen: string, marker: string): boolean {
	return screen.replace(/\s+/g, '').includes(marker);
}

/**
 * 回答待ちの画面を探す範囲（見えている範囲の下からの行数）。確認の画面は常に最下部に出る。上の方に
 * 残っている会話の本文（エージェントが「Do you want to proceed?」と書いた返答など）に反応しないよう、
 * 下端に限る。
 */
const PROMPT_REGION_LINES = 14;

/**
 * Codex の確認の画面は背が高い（理由の `Reason:` の折り返し、複数行のコマンド、MCP のツールの引数の行と、その間の空行）。
 * codex-cli 0.162.1 の実画面では、コマンドの許可の見出し `Would you like to run the following command?` が下から 18 行目にあり、
 * {@link PROMPT_REGION_LINES} 行の範囲から外れて、ボード・チャット表示から答えられなかった。最下部に Codex の確認の操作説明
 * （{@link showsCodexPromptFooter}）が出ているときだけ、許可の見出しを探す範囲をこの行数へ広げる。操作説明が
 * 最下部にある限り、確認の画面がそこに出ているので、上に残る会話の本文を確認と取り違える心配は増えない。
 */
const CODEX_PROMPT_REGION_LINES = 40;

/** 見出しの文言が折り返しでまたがる行数の上限（狭いペインで 2〜3 行に分かれる）。 */
const PROMPT_HEADING_SPAN_LINES = 4;

/**
 * 許可の確認の文言（空白を除いた小文字）。【推測】Claude Code 2.1 系と Codex 0.14x の表示から取った
 * （実測したキー注入の文言ではない）。文言が変わると見落とす（＝従来どおり送る）方向に外れる。
 */
const PERMISSION_PROMPT_MARKERS: readonly string[] = [
	// Claude Code の許可の確認（Bash / 編集 / 作成 / その他）と、計画の確定（ExitPlanMode）
	'doyouwanttoproceed?',
	'doyouwanttomakethisedit',
	'doyouwanttocreate',
	'doyouwanttoallow',
	'wouldyouliketoproceed?',
	// 計画が空の ExitPlanMode（Claude Code 2.1.283 の実画面: `Exit plan mode?` / `Claude wants to exit plan mode` /
	// `❯ 1. Yes, and switch to default (ask each time) for this session`）
	'exitplanmode?',
	// Codex の承認（MCP のツールの許可のフォームは文言ではなく見出しの行の形で見る。permissionHeadingEndsAt）
	'wouldyouliketorunthefollowingcommand',
	'wouldyouliketomakethefollowingedits',
	'allowcommand?',
];

/** 質問の画面の操作説明と確認画面。 */
const QUESTION_PROMPT_MARKERS: readonly string[] = [
	// Claude Code の AskUserQuestion
	'entertoselect',
	'reviewyouranswers',
	// Codex の request_user_input（codex-cli 0.155.1 の実画面: `tab to add notes | enter to submit answer | esc to interrupt`）
	'entertosubmitanswer',
];

/** Codex の request_user_input の見出し（実画面: `Question 1/1 (1 unanswered)`）。 */
const CODEX_QUESTION_HEADING = /question\d+\/\d+/;

/**
 * Claude Code が入力待ちのときの入力欄（実画面: 横線の下の `❯ ` の行。Claude Code 2.1.283）。確認の画面は
 * 入力欄の代わりに出るので、文言の後ろにこれがあれば、文言は会話の本文の中のもの。
 */
const HORIZONTAL_RULE_LINE = /^\s*[\u2500\u2501]{8,}\s*$/;
const IDLE_INPUT_LINE = /^\s*\u276F(?!\s*\d+[.)])/;

/** 選択肢の1行目（`❯ 1. Yes` / `› 1. Yes, proceed` / `1) OK`。枠の縦線 `│` の内側でもよい）。 */
const FIRST_OPTION_LINE = /^[\s\u2502\u2503|]*[\u276F\u203A>\u25B6]?\s*1[.)]\s*\S/;

function compact(text: string): string {
	return text.replace(/\s+/g, '').toLowerCase();
}

/** 末尾の空行を除いた行。 */
function screenLines(screen: string): string[] {
	const lines = screen.split('\n');
	while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) {
		lines.pop();
	}
	return lines;
}

/** 見えている範囲の下端の行（末尾の空行は除く）。 */
function promptRegion(screen: string): string[] {
	return screenLines(screen).slice(-PROMPT_REGION_LINES);
}

/** Codex の確認の操作説明（空白を除いた小文字）。文言を丸ごと照らす。 */
const CODEX_PROMPT_FOOTERS: readonly string[] = ['pressentertoconfirmoresctocancel', 'entertosubmit|esctocancel'];

/**
 * 最下部（末尾の 2 行。狭いペインでは操作説明が折り返す）に、Codex の確認の操作説明が出ているか。コマンド・編集の承認は
 * `Press enter to confirm or esc to cancel`（codex-rs/tui/src/bottom_pane/approval_overlay.rs）、MCP のツールの許可は
 * `enter to submit | esc to cancel`（mcp_server_elicitation.rs）。Claude Code の `Esc to cancel · Tab to amend` と
 * Codex の質問の `enter to submit answer | esc to interrupt` は当たらない。
 */
function showsCodexPromptFooter(lines: readonly string[]): boolean {
	const footer = compact(lines.slice(-2).join(''));
	return CODEX_PROMPT_FOOTERS.some(text => footer.includes(text));
}

/** 許可の確認を探す範囲。Codex の確認の操作説明が最下部にあれば広げる（{@link CODEX_PROMPT_REGION_LINES}）。 */
function permissionRegion(screen: string): string[] {
	const lines = screenLines(screen);
	return lines.slice(-(showsCodexPromptFooter(lines) ? CODEX_PROMPT_REGION_LINES : PROMPT_REGION_LINES));
}

/**
 * 許可の確認の見出しが `index` の行で終わるか。文言は折り返しで数行にまたがってもよい（空白を除いて照合する）。
 * Codex の MCP のツールの許可のフォームは、見出しの `Field 1/1` の行（最初の選択肢が `1. Allow` のときだけ）。
 */
function permissionHeadingEndsAt(lines: readonly string[], index: number): boolean {
	const from = Math.max(0, index - PROMPT_HEADING_SPAN_LINES + 1);
	const through = compact(lines.slice(from, index + 1).join(''));
	const before = compact(lines.slice(from, index).join(''));
	return PERMISSION_PROMPT_MARKERS.some(marker => through.includes(marker) && !before.includes(marker))
		|| paradisCodexApprovalFormHeadingAt(lines, index);
}

/**
 * 範囲の中で、いちばん下にある許可の確認の見出しの行。その後ろに選択肢の 1 行目が続き、入力欄が出ていないときだけ
 * （文言と選択肢の後ろに入力欄が出ていれば、それは本文の中の例示）。見つからなければ -1。
 */
function permissionHeadingIndex(lines: readonly string[]): number {
	for (let index = lines.length - 1; index >= 0; index--) {
		if (!permissionHeadingEndsAt(lines, index)) {
			continue;
		}
		const after = lines.slice(index + 1);
		if (!after.some(line => FIRST_OPTION_LINE.test(line))) {
			return -1;
		}
		const idleInput = after.some((line, lineIndex) => IDLE_INPUT_LINE.test(line) && lineIndex > 0 && HORIZONTAL_RULE_LINE.test(after[lineIndex - 1]));
		return idleInput ? -1 : index;
	}
	return -1;
}

/**
 * 画面の下端に出ている許可の確認を、見出しまで（見出しとその上のコマンドの行）と、見出しより後（選択肢の並び）に
 * 分ける（W2-21 のレビュー M1 / M2）。許可の確認が出ていなければ undefined。
 *
 * 選択肢は見出しより後の行からだけ読む（会話の本文に残っている番号付きの箇条書きを拾わないため）。`context` は
 * 見出しの行と、その上の空行までの行（コマンドの中身など。最大 {@link PROMPT_CONTEXT_LINES} 行）で、送る直前に
 * 同じ確認のままかを照らし合わせるのに使う。
 */
export function paradisPermissionPromptParts(screen: string): { readonly context: string; readonly options: string } | undefined {
	const lines = permissionRegion(screen);
	const index = permissionHeadingIndex(lines);
	if (index < 0) {
		return undefined;
	}
	// 見出しの上は、確認の枠の上端の横線か、空行が 2 つ続くところまで（最大 PROMPT_CONTEXT_LINES 行の中身）。
	// Claude Code の確認は「横線 / Bash command / 空行 / コマンド / 説明 / 空行 / 見出し」の形で、1 つの空行では止めない。
	let top = index;
	let filled = 0;
	while (top > 0 && filled < PROMPT_CONTEXT_LINES) {
		const above = lines[top - 1];
		if (HORIZONTAL_RULE_LINE.test(above) || (above.trim().length === 0 && top > 1 && lines[top - 2].trim().length === 0)) {
			break;
		}
		top--;
		if (above.trim().length > 0) {
			filled++;
		}
	}
	return { context: lines.slice(top, index + 1).join('\n'), options: lines.slice(index + 1).join('\n') };
}

/** 確認の枠の上端（横線か、枠の角から始まる線）。 */
const PROMPT_BOX_TOP_LINE = /^\s*[\u256D\u250C]?[\u2500\u2501]{8,}[\u256E\u2510]?\s*$/;

function lineIndent(line: string): number {
	return /^[\s\u2502\u2503]*/.exec(line)![0].length;
}

/**
 * 許可の確認の枠の、上端の横線の下から見出しの行まで。`whole` は上端が見えているか（偽なら画面の先頭から）。
 * 上端の線は見出しより浅い字下げのものだけ。枠の中身（コマンドの出力など）は見出しと同じかそれより深いので、中に書かれた
 * 横線を上端と取り違えない。
 */
export function paradisPermissionPromptBox(screen: string): { readonly lines: readonly string[]; readonly whole: boolean } | undefined {
	const lines = screenLines(screen);
	const region = permissionRegion(screen);
	const inRegion = permissionHeadingIndex(region);
	if (inRegion < 0) {
		return undefined;
	}
	const heading = lines.length - region.length + inRegion;
	const indent = lineIndent(lines[heading]);
	for (let top = heading - 1; top >= 0; top--) {
		if (PROMPT_BOX_TOP_LINE.test(lines[top]) && lineIndent(lines[top]) < indent) {
			return { lines: lines.slice(top + 1, heading + 1), whole: true };
		}
	}
	return { lines: lines.slice(0, heading + 1), whole: false };
}

/** 許可の確認の見出しの上から、照らし合わせに含める行の数。 */
const PROMPT_CONTEXT_LINES = 8;

/**
 * 許可の確認の見出しまで（{@link paradisPermissionPromptParts} の `context`）の指紋。空白の違い（折り返しの位置）は見ない。
 * 選択肢を見せたときと送る直前で違えば、別の確認に変わっている。
 */
export function paradisPermissionPromptHash(context: string): string {
	const sha = new StringSHA1();
	sha.update(context.replace(/\s+/g, ''));
	return sha.digest();
}

/**
 * 画面の下端に、許可の確認（Claude Code の許可・計画の確定、Codex の承認）が出ているか。文言に続いて
 * 選択肢の行が見えているときだけ true（会話の本文に同じ文言があるだけでは反応しない）。
 */
export function paradisScreenShowsPermissionPrompt(screen: string): boolean {
	return permissionHeadingIndex(permissionRegion(screen)) >= 0;
}

/**
 * 子エージェント（と転送された teammate）の計画の承認の見出し（空白を除いた小文字）。計画があれば `Ready to code?` の下に
 * `… Would you like to proceed?`、計画が空なら `Exit plan mode?`（どちらも題名の後ろに `· from the <名前> agent` が付く）。
 */
const YES_NO_PLAN_PROMPT_MARKERS: readonly string[] = ['wouldyouliketoproceed?', 'exitplanmode?'];
/** 番号の無い選択肢の行（`❯ Yes, and switch to default (ask each time) for this session` / `  No`）。 */
const BARE_YES_OPTION_LINE = /^[\s\u2502\u2503|]*(?:\u276F\s*)?Yes\b/;
const BARE_NO_OPTION_LINE = /^[\s\u2502\u2503|]*(?:\u276F\s*)?No\s*[\u2502\u2503|]?\s*$/;

/**
 * 画面の下端に、子エージェントの計画の承認（Claude Code 2.1.326 の `yesOrNoOnly`）が出ているか。
 *
 * この画面の選択肢には番号が無く（{@link FIRST_OPTION_LINE} に当たらないので {@link paradisScreenShowsPermissionPrompt} は
 * 見落とす）、矢印と Enter で選ぶ。2.1.326 の実画面で、出ている間に貼り付けた文と Enter は捨てられて「Not answered yet」の
 * 注意が出るだけ、`1` はフォーカスを `No` へ移すだけで、どちらも答えにならないことを確かめた（その後の Enter は `No` を選ぶ）。
 * キーでは答えず、PC で選んでもらう。2.1.332 の実画面（2026-11-26）も同じ形で、文と `1` の扱いも同じ。
 *
 * 計画が 200,000 字を超えると、承認が保留されて `Yes` の行が出ない（2.1.332 のバイナリ: 選択肢は `[...fs?[Yes]:[], No]`、
 * 本文は `(the plan is too large to be shown in full, so it can only be declined)`。保留そのものは、本会話の計画の確定で
 * 実画面を確かめた。子エージェントの形は出せていない）。`No` だけの形も当てる。
 */
export function paradisScreenShowsClaudeYesNoPlanPrompt(screen: string): boolean {
	const lines = promptRegion(screen);
	for (let index = lines.length - 1; index >= 0; index--) {
		const from = Math.max(0, index - PROMPT_HEADING_SPAN_LINES + 1);
		const through = compact(lines.slice(from, index + 1).join(''));
		const before = compact(lines.slice(from, index).join(''));
		if (!YES_NO_PLAN_PROMPT_MARKERS.some(marker => through.includes(marker) && !before.includes(marker))) {
			continue;
		}
		const after = lines.slice(index + 1);
		// `Yes` の行は無くてもよい（承認が保留された計画）。あるなら `No` はその後ろ
		const yes = after.findIndex(line => BARE_YES_OPTION_LINE.test(line));
		if (!after.slice(yes + 1).some(line => BARE_NO_OPTION_LINE.test(line)) || after.some(line => FIRST_OPTION_LINE.test(line))) {
			return false;
		}
		return !after.some((line, lineIndex) => IDLE_INPUT_LINE.test(line) && lineIndex > 0 && HORIZONTAL_RULE_LINE.test(after[lineIndex - 1]));
	}
	return false;
}

/**
 * Claude Code の選択の画面の操作説明（空白を除いた小文字）。確定のキーの名前は見ない。
 *
 * Claude Code 2.1.329 から、操作説明は利用者の `keybindings.json` に従う。2.1.332 の実画面で、`Select` の `enter` を外して
 * `ctrl+y` に `select:accept` を割り当てると、質問の操作説明が `ctrl+y to select · Tab/Arrow keys to navigate · Esc to cancel` に
 * なり、`entertoselect` では見落とした（見落とすと、チャットの文を質問のメニューへ流し、チャット表示からの回答は選択肢を確かめられずに断る）。
 * 番号のキーは割り当てを変えても効く（同じ画面で `1`・`2` が次の質問へ進んだ）。
 *
 * Claude Code 2.1.346 の実画面（2026-12-14、キー送りの台）では、操作説明の並びが変わった。どちらの順も受け、キーの名前は見ない。
 * - 単一選択・多問: `↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel`（`entertoselect` で当たる）
 * - 割り当てを変えた単一選択: `↑/↓ to navigate · ←/→ to switch · ctrl+y to select · esc to cancel`（select が navigate の後になった）
 * - 複数選択: `↑/↓ to navigate · space to toggle · esc to cancel`（確定の文言が無い。2.1.337 は `Enter to select · ↑/↓ to navigate`）
 */
const CLAUDE_SELECT_FOOTER = /to(?:select|toggle)\u00b7.{1,60}tonavigate|tonavigate\u00b7.{0,60}to(?:select|toggle)(?:\u00b7|$)/;

/**
 * 「その他」の行に文を打っている間の操作説明（2.1.346 の実画面: `↑/↓ to navigate · enter to submit · ctrl+g to edit in Vim · esc to cancel`）。
 * 送信の門（{@link paradisScreenShowsAgentPrompt}）でだけ見る。回答の打鍵の目印には使わない（打ちかけの文に数字が入るため）。
 */
const CLAUDE_QUESTION_TYPING_FOOTER = /tonavigate\u00b7.{0,40}tosubmit\u00b7/;

/** 画面の下端に、質問の選択の画面（操作説明か回答の確認）が出ているか。 */
export function paradisScreenShowsQuestionPrompt(screen: string): boolean {
	const region = compact(promptRegion(screen).join('\n'));
	return QUESTION_PROMPT_MARKERS.some(marker => region.includes(marker)) || CLAUDE_SELECT_FOOTER.test(region) || CODEX_QUESTION_HEADING.test(region);
}

/**
 * 入力欄に送っていない文があるために、Claude Code が質問・許可の確認を止めている画面の操作説明（空白を除いた小文字）。
 * Claude Code 2.1.339 から（更新履歴「Changed permission prompts and questions to wait while you have an unsent message」）。
 * 2.1.346 の実画面: 選択肢のフォーカスが消え、選択肢の下に `Send or clear your message to answer · ctrl+s to stash`、
 * その下の横線の下に入力欄（`❯ draft text here`）が出る。この間に打った数字は書きかけの末尾に入り、続く Enter で
 * 書きかけごと発言として送られる。退避のキーの名前は見ない。
 */
const CLAUDE_DRAFT_HOLD_MARKER = 'sendorclearyourmessagetoanswer';
/**
 * 書きかけの入力欄の行の頭（`❯ draft text here`。bash モードは `!`）。書きかけは数字で始まることも、1 行目が空のこともある。
 */
const DRAFT_INPUT_LINE = /^\s*[\u276F!]/;
/** 操作説明の文言が狭いペインで折り返す行数の上限。 */
const DRAFT_HOLD_FOOTER_SPAN_LINES = 4;
/** 操作説明から上へ、許可の確認の見出しを探す行数（Claude Code の確認は横線から見出しまで十数行）。 */
const DRAFT_HOLD_HEADING_LINES = 24;

/** 下書き待ちの操作説明の行（{@link CLAUDE_DRAFT_HOLD_MARKER}）。入力欄が後ろに続かなければ -1。 */
function claudeDraftHoldFooterIndex(screen: string): { readonly lines: readonly string[]; readonly index: number } {
	const lines = screenLines(screen);
	for (let index = lines.length - 1; index >= 0; index--) {
		const from = Math.max(0, index - DRAFT_HOLD_FOOTER_SPAN_LINES + 1);
		if (!compact(lines.slice(from, index + 1).join('')).includes(CLAUDE_DRAFT_HOLD_MARKER) || compact(lines.slice(from, index).join('')).includes(CLAUDE_DRAFT_HOLD_MARKER)) {
			continue;
		}
		const after = lines.slice(index + 1);
		const rule = after.findIndex(line => HORIZONTAL_RULE_LINE.test(line));
		const input = after[rule + 1] ?? '';
		// 入力欄に中身がある（1 行目が空なら次の行に中身がある）。空の入力欄の上に本文の引用があるだけの画面は当てない
		const filled = DRAFT_INPUT_LINE.test(input)
			&& (input.replace(/^\s*[\u276F!]/, '').trim().length > 0 || ((after[rule + 2] ?? '').trim().length > 0 && !HORIZONTAL_RULE_LINE.test(after[rule + 2] ?? '')));
		return { lines, index: rule >= 0 && filled ? index : -1 };
	}
	return { lines, index: -1 };
}

/**
 * 画面に、入力欄の書きかけのために Claude Code が質問・許可の回答を止めている画面が出ているか。
 *
 * 文言だけでは見ない（会話の本文にこの文が出ることがある）。文言の行の後ろに横線と、中身のある入力欄の行が続くときだけ。
 * 書きかけが複数行だと操作説明が {@link PROMPT_REGION_LINES} 行より上へ押し出されるので、見えている範囲全体で探す。
 * この画面にはキーを打たない（打つと書きかけにつながる）。送信の門では確認の画面として数える。
 */
export function paradisScreenShowsClaudeDraftHold(screen: string): boolean {
	return claudeDraftHoldFooterIndex(screen).index >= 0;
}

/**
 * 書きかけのために止まっている確認（{@link paradisScreenShowsClaudeDraftHold}）の種類。操作説明より上に許可の確認の見出しが
 * あれば 'permission'、無ければ 'question'。止まっていなければ undefined。
 */
export function paradisClaudeDraftHoldKind(screen: string): 'permission' | 'question' | undefined {
	const { lines, index } = claudeDraftHoldFooterIndex(screen);
	if (index < 0) {
		return undefined;
	}
	const above = compact(lines.slice(Math.max(0, index - DRAFT_HOLD_HEADING_LINES), index).join(''));
	return PERMISSION_PROMPT_MARKERS.some(marker => above.includes(marker)) ? 'permission' : 'question';
}

/**
 * 画面に、エージェントの TUI が利用者の回答を待つ画面（許可の確認・質問の選択肢）が出ているか。
 * デスクトップのチャット表示が文を送る前に使う。送った文の Enter が許可の既定の「Yes」や、質問の
 * ハイライト中の選択肢を確定してしまうのを防ぐため。子エージェントの計画の承認（{@link paradisScreenShowsClaudeYesNoPlanPrompt}）は
 * Codex と分かっているとき以外は含める。`agent` が `'claude'` のときは、会話を開き直した直後の Claude Code の確認
 * （{@link paradisClaudeResumeScreenPrompt}）も含める（Codex の画面に同じ文言が出ても断らないよう、分からなければ見ない）。
 * 書きかけのために止めている確認（{@link paradisScreenShowsClaudeDraftHold}）と、「その他」に文を打っている質問も、Codex と
 * 分かっているとき以外は含める。
 */
export function paradisScreenShowsAgentPrompt(screen: string, agent?: ParadisAgentKind): boolean {
	return paradisScreenShowsPermissionPrompt(screen) || paradisScreenShowsQuestionPrompt(screen)
		|| (agent !== 'codex' && (paradisScreenShowsClaudeDraftHold(screen) || CLAUDE_QUESTION_TYPING_FOOTER.test(compact(promptRegion(screen).join('\n')))))
		|| (agent !== 'codex' && paradisScreenShowsClaudeYesNoPlanPrompt(screen))
		|| (agent === 'claude' && paradisScreenShowsClaudeResumePrompt(screen));
}

/**
 * 会話を開き直した直後・送る前に Claude Code が出す確認の種類（2.1.309 の `_promptStaleResume` が順に出す 3 つ）。
 * - `resume`: 「Resume this conversation?」（5 時間の使用量のうちどれだけを使うか）
 * - `session-age`: 「This session is … old and … tokens.」（要約から再開するか、そのまま再開するか）
 * - `newer-model`: 「You’re resuming an … session. Continue with …?」（同じ系統の新しいモデルへ切り替えるか）
 */
export type ParadisClaudeResumeScreenPrompt = 'resume' | 'session-age' | 'newer-model';

/** 断りの文に入れる、確認の呼び名。 */
export const PARADIS_CLAUDE_RESUME_SCREEN_PROMPT_NAMES: Readonly<Record<ParadisClaudeResumeScreenPrompt, string>> = {
	'resume': '「Resume this conversation?」（会話を再開するか、新しい会話にするか）の再開の確認',
	'session-age': '「This session is ... old」（要約から再開するか、そのまま再開するか）の古いセッションの確認',
	'newer-model': '「You\'re resuming ... session」（新しいモデルに切り替えて再開するか）のモデルの確認',
};

/**
 * 確認ごとの、最下部（末尾の 2 行）の操作説明と、その上で探す見出し（どちらも空白を除いた小文字）。
 *
 * - `resume`: 操作説明は `Enter to confirm · Esc to resume`（使っていない間に出る型は `Esc to dismiss`）。見出しは
 *   `Resume this conversation?`（2.1.306 の実画面）。2.1.332 のバイナリでは、`Enter` は固定の文字、`Esc` は `Confirmation` の
 *   `confirm:no` に割り当てたキーの名前になる（汎用の確認と同じ部品。`ctrl+g` に変えると `Enter to confirm · ctrl+g to resume` の
 *   はずだが、この確認の実画面は出せていない）。使っていない間の型は、文を打ちかけていると先頭に
 *   `↑/↓ to pick a row first · ` が付く。取り消しのキーの名前は見ない。
 * - `session-age`: 操作説明は汎用の `Enter to confirm · Esc to cancel`。見出し `This session is 4h 59m old and 300k tokens.` と
 *   選択肢 `Resume full session as-is` がそろうときだけ（2.1.309 の実画面）。旗 `tengu_gleaming_fair`（または要約の用意が
 *   できた `_reuse`）があり、最後の発言から 70 分以上・10 万トークン以上のときに出る。
 * - `newer-model`: 操作説明は汎用の `Enter to confirm · Esc to cancel`（2.1.309 のバイナリで、この確認も古いセッションの確認と同じ
 *   確認の部品に題名と `onCancel` だけを渡して描いており、操作説明を差し替えていないことを確かめた）。見出しは
 *   `You’re resuming an Opus 5 session. Continue with Opus 5.5?`、選択肢は `Keep …` と `Continue with …`（2.1.309 の
 *   バイナリの文字列。旗 `tengu_hidden_volcano` が `form: "dialog"` のときだけ出るので、実画面は出せていない）。
 */
/**
 * 汎用の確認の部品の操作説明（既定は `Enter to confirm · Esc to cancel`）。キーの名前は見ない: Claude Code 2.1.332 の実画面で、
 * `Confirmation` の `enter`・`escape` を `ctrl+y`・`ctrl+g` に割り当て直すと、同じ部品で描く「Switch model?」の操作説明が
 * `ctrl+y to confirm · ctrl+g to cancel` になった（古いセッション・新しいモデルの確認そのものは、ログインが要るので出せていない）。
 * 見出しと選択肢（`body`）がそろうときだけ当たるので、ほかの確認とは取り違えない。
 */
const GENERIC_CONFIRM_FOOTER = /toconfirm\u00b7.{1,20}tocancel/;

/**
 * 最下部（末尾の 2 行。狭いペインでは折り返す）に、Claude Code の汎用の確認の操作説明が出ているか。
 *
 * 見出しと選択肢を知らない確認でも、出ている間の Enter は選択肢を選ぶ。フォルダの信頼の確認は 2.1.353 で見出しが変わり、
 * 判定から外れて文と Enter が送られ、「No, exit」が選ばれて Claude Code が終わっていた。文言が次に変わっても送らない側へ倒す。
 */
function showsGenericConfirm(screen: string): boolean {
	const footer = compact(screenLines(screen).slice(-2).join(''));
	return GENERIC_CONFIRM_FOOTER.test(footer) || CLAUDE_AUTO_MODE_CHOICE_FOOTER.test(footer);
}

/**
 * auto mode の安全の確認が使えないときの、続け方を選ぶ確認の操作説明（2.1.354 の実画面:
 * `enter to stay in auto mode · shift+tab to leave for accept edits mode and stop · esc to cancel`）。
 */
const CLAUDE_AUTO_MODE_CHOICE_FOOTER = /tostayinautomode\u00b7.{1,60}tocancel/;

/**
 * サンドボックスが止めたサイト・場所の許可の確認（空白を除いた小文字）。止めたコマンドの下に出て、入力欄は使えるまま。
 * - 2.1.353 から: `╭ Allow example.com in the sandbox?` と `╰ ctrl+x y always · ctrl+x o this session · ctrl+x d deny`
 * - 2.1.352: `Blocked example.com · Not on the network sandbox's allowlist` と `ctrl+x y to always allow · ctrl+x o to allow for this session`
 * - 2.1.348〜2.1.351: 番号の付いた確認（`Do you want to allow this connection?`）。{@link paradisScreenShowsPermissionPrompt} が当たる
 * キーの名前は割り当てを変えられるので見ない。
 */
const CLAUDE_SANDBOX_ASK_MARKERS: readonly RegExp[] = [
	/inthesandbox\?.{0,120}always\u00b7.{1,20}thissession\u00b7.{1,20}deny/,
	/toalwaysallow\u00b7.{1,20}toallowforthissession/,
];

/** 画面に、サンドボックスの許可の確認（{@link CLAUDE_SANDBOX_ASK_MARKERS}）が出ているか。Claude Code のペインでだけ使うこと。 */
export function paradisScreenShowsClaudeSandboxAsk(screen: string): boolean {
	const text = compact(screen);
	return CLAUDE_SANDBOX_ASK_MARKERS.some(marker => marker.test(text)) || paradisScreenShowsPermissionPrompt(screen);
}

/**
 * 文と Enter を送ってはいけない画面か（送る前の判定）。利用者の回答を待つ画面（{@link paradisScreenShowsAgentPrompt}）に、
 * フォルダを信頼するかの確認と中身の分からない確認を足したもの。許可待ちが終わったかなど、送る以外の判定には使わない。
 */
export function paradisScreenHoldsMessage(screen: string, agent?: ParadisAgentKind): boolean {
	return paradisScreenShowsAgentPrompt(screen, agent) || paradisScreenShowsStartupOrGenericConfirm(screen, agent);
}

/** フォルダを信頼するかの確認か、Codex と分かっているとき以外は中身の分からない確認（{@link showsGenericConfirm}）が出ているか。 */
export function paradisScreenShowsStartupOrGenericConfirm(screen: string, agent?: ParadisAgentKind): boolean {
	return paradisAgentStartupScreenState(screen) === 'trust_dialog' || (agent !== 'codex' && showsGenericConfirm(screen));
}

const CLAUDE_RESUME_SCREEN_PROMPTS: readonly { readonly kind: ParadisClaudeResumeScreenPrompt; readonly footer: RegExp; readonly body: readonly RegExp[] }[] = [
	{ kind: 'resume', footer: /toconfirm\u00b7.{1,20}to(?:resume|dismiss)/, body: [/resumethisconversation\?/] },
	{ kind: 'session-age', footer: GENERIC_CONFIRM_FOOTER, body: [/thissessionis.{1,40}oldand.{1,20}tokens\./, /resumefullsessionas-is/] },
	{ kind: 'newer-model', footer: GENERIC_CONFIRM_FOOTER, body: [/you[\u2019']reresuminga.{1,60}session\.continuewith.{1,60}\?/, /keep.{1,60}continuewith/] },
];

/**
 * 画面の最下部に、会話を開き直した直後の Claude Code の確認（{@link ParadisClaudeResumeScreenPrompt}）が出ていれば、その種類。
 * Claude Code のペインでだけ使うこと（文言だけで見るので、Codex の画面の本文に同じ文が出ると当たる）。
 *
 * どの確認も入力欄の代わりに出て、出ている間に打った文字は捨てられ、Enter はカーソルのある選択肢（再開・要約から再開・
 * 新しいモデル）を選ぶ（文はどこにも届かない。2.1.306 と 2.1.309 の実画面で確かめた）。Esc も選択の 1 つで、再開の確認と
 * 古いセッションの確認ではそのまま全部を読み直して再開する。
 *
 * 最下部（末尾の 2 行。狭いペインでは折り返す）の操作説明を基準にし（Codex の {@link showsCodexPromptFooter} と同じ形）、
 * その上の {@link CODEX_PROMPT_REGION_LINES} 行の中に見出しと選択肢があれば当たる。狭いペインで本文が折り返して確認が
 * 背高になっても取りこぼさない。操作説明が最下部にある限り確認がそこに出ているので、上の会話の本文とは取り違えない。
 */
export function paradisClaudeResumeScreenPrompt(screen: string): ParadisClaudeResumeScreenPrompt | undefined {
	const lines = screenLines(screen);
	const footer = compact(lines.slice(-2).join(''));
	const region = compact(lines.slice(-CODEX_PROMPT_REGION_LINES).join(''));
	return CLAUDE_RESUME_SCREEN_PROMPTS.find(prompt => prompt.footer.test(footer) && prompt.body.every(body => body.test(region)))?.kind;
}

/** {@link paradisClaudeResumeScreenPrompt} のどれかが出ているか。 */
export function paradisScreenShowsClaudeResumePrompt(screen: string): boolean {
	return paradisClaudeResumeScreenPrompt(screen) !== undefined;
}

/**
 * 画面の下端の許可の確認（{@link paradisPermissionPromptParts} の、見出しの上の行から最下部まで）に、この一片が見えているか。
 * 空白と改行は見ない（理由やコマンドが折り返していても当たる）。確認の外（上に残る会話の本文）は見ない。
 */
export function paradisPromptRegionShows(screen: string, piece: string): boolean {
	const prompt = paradisPermissionPromptParts(screen);
	return prompt !== undefined && compact(piece).length > 0 && compact(`${prompt.context}\n${prompt.options}`).includes(compact(piece));
}

/** 打鍵の送り先（ITerminalInstance の必要な部分だけ。テストで差し替えられるように）。 */
export interface IParadisAgentTuiTarget {
	sendText(text: string, shouldExecute: boolean): Promise<void>;
}

/** 打鍵を始める前の確かめ方。 */
export interface IParadisAgentTuiReadyOptions {
	/** 今の画面の見えている範囲。 */
	readonly readScreen: () => string;
	/** 画面にこれが出たら流し始める（質問の選択肢ラベル、または判定関数）。 */
	readonly ready: string | ((screen: string) => boolean) | undefined;
	/**
	 * true なら、目印が無い・待っても出ないときは流さない（デスクトップ）。false なら流す（モバイル。
	 * 利用者はその場で画面を見られないので、取りこぼしを減らすための待ちであって門ではない）。
	 */
	readonly strict: boolean;
	/** 計測で経路を分けるため。 */
	readonly source: 'mobile' | 'desktop';
	/** 目印を待つ上限（テストで短くする）。既定は INTERACTION_READY_TIMEOUT_MS。 */
	readonly timeoutMs?: number;
	/**
	 * これが真の画面では打たずにやめる（入力欄の書きかけのために確認が止まっている画面など）。目印より先に見る。
	 * `strict` でなくても流さない。
	 */
	readonly blocked?: (screen: string) => boolean;
}

/**
 * 打鍵を流し始めてよい状態になるまで待つ。流してよければ 'ready'、流さないなら 'not-ready'、打たずにやめる画面なら 'blocked'。
 *
 * TUI は「質問を描く」のと「選択肢リストがキーボードフォーカスを取る」のが同時ではない。
 * その隙間に届いたキーは**入力欄へ吸われて消える**（Claude Code 2.1.223 で実測。待たずに
 * 送ると入力欄に文字が残るだけで質問は動かず、3秒待てば同じキーがそのまま通った）。
 * 単問・単一選択のキー列は数字1つだけなので、これを落とすと後続で拾い直す機会が無い。
 *
 * 目印は質問自身の選択肢ラベル（paradisQuestionReadyMarker）。TUI のフッタ文言に
 * 頼ると、表示が変わったときに黙って壊れる。
 */
export async function paradisWaitForAgentInteractionTarget(options: IParadisAgentTuiReadyOptions, partCount: number): Promise<'ready' | 'not-ready' | 'blocked'> {
	const startedAt = Date.now();
	const settle = () => new Promise<void>(resolve => setTimeout(resolve, INTERACTION_READY_SETTLE_MS));
	// この待ちが効いているかは本番でしか分からない。目印を見つけられたのか、時間切れだったのか、
	// そもそも目印が無かったのかを残さないと、「まだ落ちる」ときに次の一手を決められない。
	//
	// **これは renderer 発なので、届く保証がまだない**（このプロジェクトでは renderer 由来の
	// transaction が一度も観測できていない。原因は未特定）。レース説そのものの判定は
	// PC側（shared process）の `agentQuestion.answer-settled` に載せた `safe_ms_since_question`
	// で行う。こちらは届けば「目印の待ちが効いたか」という一段細かい話が読める、という位置づけ。
	const record = (outcome: 'marker-seen' | 'timed-out' | 'no-marker' | 'blocked') => {
		runInParadisSpan('agentQuestion', 'inject-wait', {
			safe_outcome: outcome,
			safe_wait_ms: Date.now() - startedAt,
			// 1つだけの回答（単問・単一選択、承認）は取りこぼすと拾い直せない。
			safe_key_parts: partCount,
			safe_source: options.source,
		}, () => { });
	};
	const blocked = options.blocked;
	if (blocked !== undefined && blocked(options.readScreen())) {
		record('blocked');
		return 'blocked';
	}
	const ready = options.ready;
	if (ready === undefined) {
		record('no-marker');
		if (options.strict) {
			return 'not-ready';
		}
		// 目印を作れない回答（承認など）は、少なくとも先頭を0msで叩かない。
		// 承認の「はい」は `1` に続けて Enter を送るので、先頭が入力欄へ吸われると
		// **Enterがその `1` をエージェントへのメッセージとして送信してしまう**。
		await settle();
		return 'ready';
	}
	const matches = typeof ready === 'string' ? (screen: string) => paradisScreenShowsMarker(screen, ready) : ready;
	const deadline = startedAt + (options.timeoutMs ?? INTERACTION_READY_TIMEOUT_MS);
	while (Date.now() < deadline) {
		const screen = options.readScreen();
		if (blocked !== undefined && blocked(screen)) {
			record('blocked');
			return 'blocked';
		}
		if (matches(screen)) {
			// 描かれてからフォーカスが移るまでのわずかな隙間を越えるための一拍。
			await settle();
			record('marker-seen');
			return 'ready';
		}
		await new Promise<void>(resolve => setTimeout(resolve, INTERACTION_READY_POLL_MS));
	}
	record('timed-out');
	if (options.strict) {
		return 'not-ready';
	}
	// 目印が見つからないまま時間切れ。モバイルではそのまま流す（画面の読み取りに失敗して回答できなく
	// なる方が悪い）。
	await settle();
	return 'ready';
}

/**
 * 回答のキー列を、先頭の前に画面を確かめてから一定間隔で1つずつ流す。
 *
 * `beforeEachKey` は各キーを流す直前に呼ばれ、`false` を返すとそこで止める。**待ちを挟んだ後は
 * 必ず作り直しと差し替えを確かめること。** 先頭の打鍵にも待ちが入るので、「待っている間に別の
 * 経路で答えられた／別の質問に変わった」窓がある。ここを飛ばすと、消えた質問の跡地へ数字を
 * 打ち込むことになり、続く Enter でそれがエージェントへのメッセージとして送信される。
 *
 * @returns 全部流せたら 'sent'、途中で止めたら 'stopped'、流し始める前に目印を確かめられなかったら 'not-ready'、
 * 打たずにやめる画面（{@link IParadisAgentTuiReadyOptions.blocked}）だったら 'blocked'。
 */
export async function paradisSendAgentInteractionKeys(
	target: IParadisAgentTuiTarget,
	parts: readonly string[],
	delayMs: number,
	readyOptions: IParadisAgentTuiReadyOptions,
	beforeEachKey: () => Promise<boolean>,
): Promise<'sent' | 'stopped' | 'not-ready' | 'blocked'> {
	// **最初の1打鍵を待たずに流さないこと。** TUI が選択肢リストへキーボードフォーカスを
	// 移す前に届いたキーは、リストではなく入力欄へ吸われて消える（Claude Code 2.1.223 で
	// 実測）。キー列が1つだけの回答は、これを落とすと拾い直す機会が無い。
	const ready = await paradisWaitForAgentInteractionTarget(readyOptions, parts.length);
	if (ready !== 'ready') {
		return ready;
	}
	for (let index = 0; index < parts.length; index++) {
		if (index > 0) {
			await new Promise<void>(resolve => setTimeout(resolve, delayMs));
		}
		if (!(await beforeEachKey())) {
			return 'stopped';
		}
		// 確かめの往復の間に書きかけの待ちの画面へ変わっていれば打たない（数字が書きかけの末尾に入る）
		if (readyOptions.blocked !== undefined && readyOptions.blocked(readyOptions.readScreen())) {
			return 'blocked';
		}
		await target.sendText(parts[index], false);
	}
	return 'sent';
}
