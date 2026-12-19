/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * 許可の確認の画面に出ている番号付きの選択肢を読む（Orca W2-21）。
 *
 * スマホの承認カードに PC と同じ選択肢（「2. Yes, and don't ask again for …」など）を並べるため、
 * renderer が見えている画面の文字から選択肢を拾う。hook の `permission_suggestions` から作らないのは、
 * 候補と画面の番号の対応が保証されないため（送るのは画面の番号なので、画面から読めばずれない）。
 *
 * 送る直前にもう一度読み、その番号の行が同じ文言かを確かめる（{@link paradisApprovalOptionLabelsMatch}）。
 * 違っていたら送らない（押した選択肢と違うものを確定させないため）。
 *
 * 副作用の無い関数だけを置く（テストで画面の文字を直接渡して確かめる）。
 */

/** capability の名前。PC がこれを広告していれば、アプリは `approval-options` を求め、`opt:<n>` で答えられる。 */
export const PARADIS_AGENT_APPROVAL_OPTIONS_CAPABILITY = 'agent.approval.options.v1';

/** 画面から読んだ選択肢 1 つ。モバイルへ送るのは `n` と `label` だけ。 */
export interface IParadisAgentApprovalOption {
	/** 画面の番号（1 起点、1〜9）。 */
	readonly n: number;
	/** 画面の文言（折り返しをつないで空白を 1 つに均したもの）。 */
	readonly label: string;
}

/** 画面から読んだ選択肢（送るキーの判断に要る、行末の `(esc)` / `(y)` などの近道も持つ）。 */
export interface IParadisAgentApprovalScreenOption extends IParadisAgentApprovalOption {
	/** 行末の `(…)` に書かれた近道のキー（`esc` は ESC の文字）。無ければ undefined。 */
	readonly shortcut?: string;
}

/**
 * 選択肢を求められてから、確認の画面が出るのを待つ上限。hook（承認カードの元）は画面の描画より先に届くので、
 * カードが出た直後の求めでは画面がまだ無いことがある。
 */
export const PARADIS_APPROVAL_OPTIONS_WAIT_MS = 3_000;

/** 選択肢の数の上限（数字 1 文字で選べる範囲）。 */
const MAX_OPTIONS = 9;
/** 文言 1 つの長さの上限（モバイルへ送る量を抑える）。 */
const MAX_LABEL_LENGTH = 300;
/** 画面の下端から探す行数。確認の画面は常に最下部に出る。 */
const REGION_LINES = 30;

/** 選択肢の行（`❯ 1. Yes` / `› 1. Yes, proceed (y)` / `  2) No`。枠の縦線 `│` の内側でもよい）。 */
const OPTION_LINE = /^(?<lead>[\s\u2502\u2503|]*(?:[\u276F\u203A>\u25B6]\s*)?)(?<n>[1-9])[.)]\s+(?<label>\S.*)$/;
/** 2 桁以上の番号の行。 */
const TWO_DIGIT_OPTION_LINE = /^[\s\u2502\u2503|]*(?:[\u276F\u203A>\u25B6]\s*)?[1-9][0-9]+[.)]\s+\S/;
/** 行末の枠の縦線。 */
const TRAILING_BORDER = /\s*[\u2502\u2503|]\s*$/;
/** 行頭の枠の縦線。 */
const LEADING_BORDER = /^[\s]*[\u2502\u2503|]/;
/** 行末の近道（Codex の `(y)` / `(a)` / `(esc)`、Claude の `(esc)` / `(shift+tab)`）。 */
const TRAILING_SHORTCUT = /\((?<key>esc|[a-z])\)\s*$/;

function normalizeLabel(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function stripBorders(line: string): string {
	return line.replace(TRAILING_BORDER, '');
}

/**
 * 画面の下端から、番号 1 から順に並んだ選択肢の一覧を読む。2 つ以上読めなければ undefined。
 *
 * - いちばん下にある「1 から始まる連番」の並びを採る（上に残っている会話の本文の番号付きの箇条書きは拾わない）
 * - 番号の行より深く字下げされた続きの行は、直前の選択肢の文言の折り返しとしてつなぐ
 * - 空行か、字下げの浅い行が来たら並びは終わる（下の操作説明 `Esc to cancel` などを拾わない）
 * - 10 個以上ある並びは扱わない（数字 1 文字で選べないため）
 */
export function paradisParseApprovalOptions(screen: string): readonly IParadisAgentApprovalScreenOption[] | undefined {
	const lines = screen.split('\n');
	while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim().length === 0) {
		lines.pop();
	}
	const region = lines.slice(-REGION_LINES);
	let best: { n: number; label: string }[] | undefined;
	let current: { n: number; label: string }[] | undefined;
	let labelColumn = 0;
	let numberColumn = 0;
	const finish = () => {
		if (current !== undefined && current.length >= 2) {
			best = current;
		}
		current = undefined;
	};
	/** 空行より前に、次の番号（`next`）の選択肢の行が続くか。 */
	const nextOptionFollows = (from: number, next: number): boolean => {
		for (let index = from; index < region.length; index++) {
			const candidate = stripBorders(region[index] ?? '');
			if (candidate.replace(LEADING_BORDER, '').trim().length === 0) {
				return false;
			}
			const groups = OPTION_LINE.exec(candidate)?.groups;
			if (groups !== undefined) {
				return Number(groups.n) === next;
			}
		}
		return false;
	};
	for (let lineIndex = 0; lineIndex < region.length; lineIndex++) {
		const rawLine = region[lineIndex] ?? '';
		const line = stripBorders(rawLine);
		if (TWO_DIGIT_OPTION_LINE.test(line)) {
			// 10 番目以降がある並びは数字 1 文字で選べない。並びごと捨てる。
			current = undefined;
			continue;
		}
		const groups = OPTION_LINE.exec(line)?.groups;
		if (groups !== undefined) {
			const n = Number(groups.n);
			const lead = groups.lead ?? '';
			const label = groups.label ?? '';
			if (n === 1) {
				finish();
				current = [{ n, label }];
			} else if (current !== undefined && n === current.length + 1) {
				current.push({ n, label });
			} else {
				// 連番が途切れた（本文の箇条書きなど）。この並びは選択肢ではない。
				current = undefined;
				continue;
			}
			numberColumn = lead.length;
			labelColumn = line.length - label.length;
			continue;
		}
		if (current === undefined) {
			continue;
		}
		// 枠の縦線は字下げの 1 文字として数える（選択肢の行の lead も同じ数え方）。
		const content = line.replace(LEADING_BORDER, match => ' '.repeat(match.length));
		if (content.trim().length === 0) {
			finish();
			continue;
		}
		const indent = content.length - content.trimStart().length;
		// 深く字下げされた行は折り返しの続き。浅い行（端末の自動折り返しで 0 桁目から続いた行など）も、空行より前に次の番号の
		// 選択肢が続くなら、途中の選択肢の続きとみなす（シミュレータ確認の気づき (a)）。
		if ((indent > numberColumn && indent >= Math.min(labelColumn, numberColumn + 2)) || nextOptionFollows(lineIndex + 1, current.length + 1)) {
			const last = current[current.length - 1];
			if (last !== undefined) {
				last.label = `${last.label} ${content.trim()}`;
			}
			continue;
		}
		finish();
	}
	finish();
	if (best === undefined || best.length > MAX_OPTIONS) {
		return undefined;
	}
	return best.map(option => {
		const label = normalizeLabel(option.label).slice(0, MAX_LABEL_LENGTH);
		const shortcut = TRAILING_SHORTCUT.exec(label)?.groups?.key;
		return shortcut !== undefined ? { n: option.n, label, shortcut } : { n: option.n, label };
	});
}

/**
 * Codex の MCP のツールの許可（elicitation のフォーム。codex-cli 0.162.1 の `codex-rs/tui/src/bottom_pane/mcp_server_elicitation.rs`）の
 * 見出しの行。実画面は `Field 1/1` / `Allow the para-browser MCP server to run tool "…"?` / 引数の行 / `› 1. Allow  Run the tool and continue`
 * / … / `4. Cancel  Cancel this tool call` / `enter to submit | esc to cancel`。
 */
const CODEX_FORM_HEADING = /^\s*Field \d+\/\d+\s*$/;
/** そのフォームの最初の選択肢（許可）。番号 1 の選択肢が `Allow` でないフォーム（MCP サーバーからの一般の質問）は許可として扱わない。 */
const CODEX_FORM_ALLOW_OPTION = /^[\s\u2502\u2503|]*(?:[\u276F\u203A>\u25B6]\s*)?1[.)]\s+Allow\b/;
/** 番号 1 の選択肢の行（ラベルは問わない）。 */
const FIRST_OPTION = /^[\s\u2502\u2503|]*(?:[\u276F\u203A>\u25B6]\s*)?1[.)]\s+\S/;
/** フォームの操作説明（空白を除いた小文字。`enter to submit | esc to cancel`）。 */
const CODEX_FORM_FOOTER = 'entertosubmit|esctocancel';
/** フォームを探す範囲（下端からの行数）。引数の行の分だけ背が高い。 */
const CODEX_FORM_REGION_LINES = 40;

/**
 * `lines[index]` が Codex の MCP のツールの許可のフォームの見出し（`Field 1/1`）で、その後の最初の選択肢が `1. Allow` か。
 */
export function paradisCodexApprovalFormHeadingAt(lines: readonly string[], index: number): boolean {
	if (!CODEX_FORM_HEADING.test(lines[index] ?? '')) {
		return false;
	}
	for (let next = index + 1; next < lines.length; next++) {
		const line = lines[next] ?? '';
		if (FIRST_OPTION.test(line)) {
			return CODEX_FORM_ALLOW_OPTION.test(line);
		}
	}
	return false;
}

/**
 * 画面の下端に Codex の MCP のツールの許可のフォームが出ているか。このフォームは `y` / `d` / `(esc)` の近道を持たず、
 * 数字キーで選んでそのまま確定し、Esc で取り消す（`option_index_for_digit` と `dispatch_cancel`）。最下部に
 * `enter to submit | esc to cancel` があり、その上に許可の見出しがあるときだけ true。
 */
export function paradisCodexApprovalFormShown(screen: string): boolean {
	const lines = screen.split('\n');
	while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim().length === 0) {
		lines.pop();
	}
	return codexApprovalFormStart(lines) !== undefined;
}

/** 下端の Codex の MCP のツールの許可のフォームの、見出しの行から最下部までの行。フォームが出ていなければ undefined。 */
function codexApprovalFormStart(lines: readonly string[]): readonly string[] | undefined {
	const footer = lines.slice(-2).join('').replace(/\s+/g, '').toLowerCase();
	if (!footer.includes(CODEX_FORM_FOOTER)) {
		return undefined;
	}
	const region = lines.slice(-CODEX_FORM_REGION_LINES);
	for (let index = region.length - 1; index >= 0; index--) {
		if (CODEX_FORM_HEADING.test(region[index] ?? '')) {
			return paradisCodexApprovalFormHeadingAt(region, index) ? region.slice(index) : undefined;
		}
	}
	return undefined;
}

/**
 * 画面の下端の Codex の MCP のツールの許可のフォームに、この一片（{@link paradisApprovalScreenPiece}）が見えているか。
 * 見るのはフォームの見出しから下だけ（上に残る会話の本文や、前に出た別のツールの名前に当たらないように）。空白と大文字小文字は見ない。
 */
export function paradisCodexApprovalFormShows(screen: string, piece: string): boolean {
	const lines = screen.split('\n');
	while (lines.length > 0 && (lines[lines.length - 1] ?? '').trim().length === 0) {
		lines.pop();
	}
	const form = codexApprovalFormStart(lines);
	const compact = (text: string) => text.replace(/\s+/g, '').toLowerCase();
	return form !== undefined && compact(piece).length > 0 && compact(form.join('')).includes(compact(piece));
}

/**
 * 承認の中身（`Bash: npm test` の `npm test`、ファイル操作ならファイル名）から、確認の画面に出ているはずの
 * 一片を作る。作れなければ undefined（確認の文言だけで判断する）。
 *
 * Codex の MCP のツール（hook のツール名が `mcp__<サーバー>__<ツール>`）は、許可のフォームの見出しに出る
 * `run tool "<ツール>"`（codex-cli 0.162.1）を引用符ごと使う。中身は引数の JSON で画面に出ない。ツール名だけだと
 * `click` が `click_by` の許可に当たる。Claude Code の MCP のツールの確認には、この文言が出ないので使わない。
 */
export function paradisApprovalScreenPiece(detail: string | undefined, agent: 'claude' | 'codex' = 'claude'): string | undefined {
	if (detail === undefined) {
		return undefined;
	}
	const mcpTool = agent === 'codex' ? /^mcp__.+?__(?<tool>[^\s:]+): /.exec(detail)?.groups?.tool : undefined;
	if (mcpTool !== undefined) {
		return `run tool "${mcpTool}"`;
	}
	const body = detail.replace(/^[A-Za-z_][\w.-]*: /, '').trim();
	let source = body;
	if (body.startsWith('{')) {
		try {
			const parsed = JSON.parse(body) as Record<string, unknown>;
			const path = [parsed.file_path, parsed.path, parsed.notebook_path, parsed.url].find((value): value is string => typeof value === 'string' && value.length > 0);
			source = path !== undefined ? path.split(/[\\/]/).filter(part => part.length > 0).pop() ?? '' : '';
		} catch {
			// 切り詰められた JSON。確認の文言だけで判断する。
			source = '';
		}
	}
	const piece = source.replace(/\s+/g, '').slice(0, 12);
	return piece.length >= 3 ? piece : undefined;
}

/** 許可の確認の枠の中で、コマンドの上下に引かれる点線（Claude Code 2.1.289 の実画面: `╌╌╌…`）。 */
const DASHED_RULE_LINE = /^[\s\u2502\u2503|]*\u254C{8,}[\s\u2502\u2503|]*$/;
/** 理由を言わない定型の行（空白を除いた小文字）。警告として出さない。 */
const GENERIC_WARNINGS: readonly string[] = ['thiscommandrequiresapproval'];
/** 警告の行の数と長さの上限（これを超えるものは警告ではなく本文とみなす）。 */
const MAX_WARNING_LINES = 3;
const MAX_WARNING_LENGTH = 300;

/**
 * 許可の確認の見出しの上に出ている警告の行（`This shell -c script runs rm and could not be checked` など）を読む。
 * 警告は hook の入力に無く、Claude Code が判定の理由として画面にだけ書く（2.1.289 で実測）。
 *
 * `context` は {@link paradisPermissionPromptParts}（agentChat/browser/paradisAgentTuiInput.ts）が切り出した、見出しの行と
 * その上の行。Claude Code の Bash の確認は「Bash command / 説明 / 点線 / コマンド / 点線 / 警告 / 見出し」の形なので、
 * 最後の点線と見出しの間の行を警告とする。点線が無い（Edit などの確認・Codex）・定型の行だけ・長すぎるときは undefined。
 */
export function paradisParsePermissionWarning(context: string): string | undefined {
	const lines = context.split('\n');
	let separator = -1;
	for (let index = lines.length - 2; index >= 0; index--) {
		if (DASHED_RULE_LINE.test(lines[index] ?? '')) {
			separator = index;
			break;
		}
	}
	if (separator < 0) {
		return undefined;
	}
	const body = lines.slice(separator + 1, lines.length - 1)
		.map(line => line.replace(/^[\s\u2502\u2503|]+/, '').replace(/[\s\u2502\u2503|]+$/, ''))
		.filter(line => line.length > 0);
	if (body.length === 0 || body.length > MAX_WARNING_LINES) {
		return undefined;
	}
	const warning = normalizeLabel(body.join(' '));
	if (warning.length > MAX_WARNING_LENGTH || GENERIC_WARNINGS.includes(warning.replace(/\s+/g, '').toLowerCase())) {
		return undefined;
	}
	return warning;
}

/** 届いた `warning` を読む（アプリが使う）。 */
export function paradisReadPermissionWarning(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_WARNING_LENGTH ? value : undefined;
}

/**
 * 2 つの文言が同じ選択肢を指すか。空白（折り返しの位置の違い）と大文字小文字は見ない。
 * ペインの幅が変わって折り返しの位置が動いても、同じ選択肢なら一致する。
 */
export function paradisApprovalOptionLabelsMatch(a: string, b: string): boolean {
	const compact = (text: string) => text.replace(/\s+/g, '').toLowerCase();
	return compact(a).length > 0 && compact(a) === compact(b);
}

/** 中継から届いた「確かめる選択肢」（`{ n, label }`）を読む。形が違えば undefined。 */
export function paradisReadExpectedApprovalOption(value: unknown): IParadisAgentApprovalOption | undefined {
	if (typeof value !== 'object' || value === null) {
		return undefined;
	}
	const { n, label } = value as { readonly n?: unknown; readonly label?: unknown };
	return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_OPTIONS && typeof label === 'string' && label.length > 0 && label.length <= 500
		? { n, label }
		: undefined;
}

/** 承認の回答 `opt:<n>`（n は 1〜9）から番号を取り出す。形が違えば undefined。 */
export function paradisParseApprovalOptionChoice(choice: string): number | undefined {
	const match = /^opt:(?<n>[1-9])$/.exec(choice);
	return match?.groups !== undefined ? Number(match.groups.n) : undefined;
}

/**
 * 選んだ選択肢を確定させるキー。
 *
 * - Claude Code は数字で即確定する。**数字 1 文字だけを送り、Enter は送らない**（後から送った Enter が次の入力に
 *   漏れ、次に出た同じ内容の許可を確定した。paradisAgentApprovalKeySequence の説明を参照）
 * - Codex は行末の近道（`(y)` / `(a)` / `(esc)`）を送る。近道の無い行は数字で確定するかを確かめていないので
 *   送らない（undefined。呼び出し側は断る）
 * - ただし Codex の MCP のツールの許可のフォーム（`selectsByNumber`。{@link paradisCodexApprovalFormShown}）は数字で選んで
 *   そのまま確定する（codex-cli 0.162.1 のソースで確認）ので、数字を送る
 */
export function paradisApprovalOptionKey(agent: 'claude' | 'codex', option: IParadisAgentApprovalScreenOption, selectsByNumber = false): string | undefined {
	if (agent === 'claude' || selectsByNumber) {
		return String(option.n);
	}
	if (option.shortcut === undefined) {
		return undefined;
	}
	return option.shortcut === 'esc' ? '\u001b' : option.shortcut;
}

/**
 * 普通の許可ではない `Yes` の行（`plain` のとき選ばない）。編集を自動で受け入れる・確認を飛ばす・会話を消してから進む行。
 * Claude Code 2.1 系の計画の確定の行（`Yes, and auto-accept edits`・`Yes, clear context and auto-accept edits`・
 * `Yes, and bypass permissions`）から取った。【推測】版で文言が変わると、その行を普通の許可と取り違えうる。
 */
const PARADIS_NOT_PLAIN_ALLOW_LABEL = /\bauto\b|auto-accept|accept edits|bypass|clear context|don't ask|dont ask/i;

/**
 * Claude Code の「許可」（1 回だけの許可。スマホの「許可」・PC のカードの「はい」）で送る番号。画面（か、許可の確認の
 * 見出しより後の行）の選択肢を読み、`Yes` で始まり auto mode に入らない最初の行の番号を返す。
 *
 * 番号を決め打ちにしない理由（Claude Code 2.1.332 の実画面）: 計画の確定（Would you like to proceed?）の 1 番は、auto mode が
 * 使える環境では `Yes, and use auto mode` で、`1` を送ると許可 1 回で auto mode に入る（2 番が `Yes, manually approve edits`）。
 * 承認が保留された計画（200,000 字超）の 1 番は `Tell Claude what to change` で、`1` は確定にならない。
 *
 * 選択肢を読めない・当てはまる `Yes` の行が無いときは undefined（呼び出し側は打たずに、ターミナルで答えてもらう）。
 * `Yes, and auto-accept edits` のような auto mode 以外の `Yes` は、今までどおり最初の行を選ぶ。`plain` なら、それも選ばず普通の
 * 許可の行（`Yes, and manually approve edits` など）を選ぶ（通知の「承認」。編集の自動の受け入れに入らないように）。
 */
export function paradisClaudeApprovalAllowKey(screen: string, plain = false): string | undefined {
	const option = paradisParseApprovalOptions(screen)?.find(candidate => /^yes\b/i.test(candidate.label) && !/\bauto mode\b/i.test(candidate.label)
		&& (!plain || !PARADIS_NOT_PLAIN_ALLOW_LABEL.test(candidate.label)));
	return option !== undefined ? String(option.n) : undefined;
}

/** Codex の MCP のツールの許可のフォームの選択肢の名前（その後ろは説明）。長いものから照らす。 */
const CODEX_FORM_OPTION_NAMES: readonly string[] = ['Allow for this session', 'Always allow', 'Allow', 'Deny', 'Cancel'];

/**
 * 画面から読んだ Codex の MCP のツールの許可のフォームの選択肢（`Allow for this session Run the tool and remember …`。
 * 画面では名前と説明が別の列に並び、読むと 1 つの文言につながる）を、名前と説明に分ける。知らない形はそのまま名前にする。
 */
export function paradisSplitCodexFormOption(screenLabel: string): { readonly label: string; readonly detail?: string } {
	for (const name of CODEX_FORM_OPTION_NAMES) {
		if (screenLabel.startsWith(`${name} `)) {
			return { label: name, detail: screenLabel.slice(name.length + 1).trim() };
		}
	}
	return { label: screenLabel };
}

/**
 * Codex の MCP のツールの許可のフォームの「Cancel」（取り消し）か。ボードとモバイルには出さず、既にある「拒否」（Esc。
 * フォームでは同じく取り消しになる）に任せる。同じことをするボタンが 2 つ並ばないように。
 */
export function paradisIsCodexFormCancel(screenLabel: string): boolean {
	return paradisSplitCodexFormOption(screenLabel).label === 'Cancel';
}

/**
 * 画面の選択肢の文言（`screenLabel`）が、選んだときに見せた文言（`shownLabel`）と同じ選択肢か。Codex の MCP のツールの
 * 許可のフォーム（`selectsByNumber`）では、名前だけを見せている（{@link paradisApprovalOptionsForMobile}）ので名前でも照らす。
 */
export function paradisApprovalOptionShownAs(screenLabel: string, shownLabel: string, selectsByNumber = false): boolean {
	return paradisApprovalOptionLabelsMatch(screenLabel, shownLabel)
		|| (selectsByNumber && paradisApprovalOptionLabelsMatch(paradisSplitCodexFormOption(screenLabel).label, shownLabel));
}

/**
 * モバイルの番号の選択肢（`opt:<n>` と見せた文言 `expect`）で答えるときに送るキー。`promptOptions` は送る直前の画面の
 * 許可の確認の見出しより後の行（paradisPermissionPromptParts の `options`）。確かめられなければ undefined（送らない）。
 *
 * Codex の MCP のツールの許可のフォームは、モバイルへ名前だけを見せている（{@link paradisApprovalOptionsForMobile}）ので名前でも
 * 照らす。名前はどのツールのフォームでも同じなので、フォームがこの承認のもの（`piece` がフォームに見える）ことも確かめる。
 * 確かめないと、スマホで X の「常に許可」を押したときに画面が Y のフォームだと、Y を恒久的に許可してしまう。
 */
export function paradisMobileApprovalOptionKey(agent: 'claude' | 'codex', screen: string, promptOptions: string, expect: IParadisAgentApprovalOption, piece: string | undefined): string | undefined {
	const selectsByNumber = paradisCodexApprovalFormShown(screen);
	if (selectsByNumber && (piece === undefined || !paradisCodexApprovalFormShows(screen, piece))) {
		return undefined;
	}
	const option = paradisParseApprovalOptions(promptOptions)?.find(candidate => candidate.n === expect.n);
	return option !== undefined && paradisApprovalOptionShownAs(option.label, expect.label, selectsByNumber) ? paradisApprovalOptionKey(agent, option, selectsByNumber) : undefined;
}

/**
 * モバイルへ渡してよい選択肢の一覧にする。Codex は全部の行に近道が無ければ出さない（1 つでも送れない行があると、
 * スマホで選べるのに送れない選択肢ができるため）。`selectsByNumber` は {@link paradisApprovalOptionKey} と同じ。
 */
export function paradisApprovalOptionsForMobile(agent: 'claude' | 'codex', options: readonly IParadisAgentApprovalScreenOption[] | undefined, selectsByNumber = false): readonly IParadisAgentApprovalOption[] | undefined {
	if (options === undefined || options.length < 2) {
		return undefined;
	}
	if (options.some(option => paradisApprovalOptionKey(agent, option, selectsByNumber) === undefined)) {
		return undefined;
	}
	// MCP のツールの許可のフォームは名前だけを渡す（説明までつなぐとボタンが長すぎる。説明を載せる欄はアプリに無い）。
	// 最後の「Cancel」は渡さない（アプリが必ず出す「拒否」と同じ。番号が 1 から続くよう、最後のときだけ外す）
	const last = options[options.length - 1];
	const shown = selectsByNumber && last !== undefined && paradisIsCodexFormCancel(last.label) ? options.slice(0, -1) : options;
	if (shown.length < 2) {
		return undefined;
	}
	return shown.map(option => ({ n: option.n, label: selectsByNumber ? paradisSplitCodexFormOption(option.label).label : option.label }));
}

/**
 * PermissionRequest hook の `permission_suggestions`（Claude Code が「今後は確認しない」で足す規則の候補）を、
 * 表示の補助に使う短い文字列にする。**キーを決めるのには使わない**（候補と画面の番号の対応は保証されない）。
 *
 * 形は Claude Code の hook の説明にある `{ type: 'addRules', rules: [{ toolName, ruleContent }] }` /
 * `{ type: 'setMode', mode }` / `{ type: 'addDirectories', directories }`。【要確認】実機の hook 入力で
 * この形を確かめていない。知らない形は黙って捨てる。
 */
export function paradisApprovalSuggestionLabels(suggestions: unknown): readonly string[] | undefined {
	if (!Array.isArray(suggestions)) {
		return undefined;
	}
	const labels: string[] = [];
	const push = (label: string) => {
		const trimmed = label.replace(/\s+/g, ' ').trim().slice(0, 200);
		if (trimmed.length > 0 && !labels.includes(trimmed) && labels.length < 5) {
			labels.push(trimmed);
		}
	};
	for (const suggestion of suggestions.slice(0, 20)) {
		if (typeof suggestion !== 'object' || suggestion === null) {
			continue;
		}
		const entry = suggestion as { readonly type?: unknown; readonly rules?: unknown; readonly mode?: unknown; readonly directories?: unknown };
		if (entry.type === 'addRules' && Array.isArray(entry.rules)) {
			for (const rule of entry.rules.slice(0, 10)) {
				const { toolName, ruleContent } = (typeof rule === 'object' && rule !== null ? rule : {}) as { readonly toolName?: unknown; readonly ruleContent?: unknown };
				if (typeof toolName === 'string' && toolName.length > 0) {
					push(typeof ruleContent === 'string' && ruleContent.length > 0 ? `${toolName}(${ruleContent})` : toolName);
				}
			}
		} else if (entry.type === 'setMode' && typeof entry.mode === 'string') {
			push(`mode: ${entry.mode}`);
		} else if (entry.type === 'addDirectories' && Array.isArray(entry.directories)) {
			for (const directory of entry.directories.slice(0, 5)) {
				if (typeof directory === 'string') {
					push(directory);
				}
			}
		}
	}
	return labels.length > 0 ? labels : undefined;
}
