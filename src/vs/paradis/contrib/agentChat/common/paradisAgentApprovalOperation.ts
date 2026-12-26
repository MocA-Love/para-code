/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.
// PC のチャット欄の許可のカードに出す、操作の中身の組み立て。副作用の無い関数だけを置く。

/**
 * 許可を求めた操作（道具の名前と入力）。PC のチャット欄だけに渡し、スマホへは送らない（スマホは上限のある
 * `IParadisAgentApprovalRequest` を受け取る）。
 */
export interface IParadisAgentApprovalOperation {
	/** 許可の interaction の id。 */
	readonly id: string;
	readonly tool?: string;
	/** 道具の入力（資格情報は伏せてある）。届いていなければ無い。 */
	readonly input?: unknown;
	/** 入力が大きすぎて、`input` は途中まで。 */
	readonly clipped?: true;
}

/** PC のチャット欄へ渡す入力の上限（JSON の文字数）。超えるものはカードに全文を出さず、ターミナルで答えてもらう。 */
export const PARADIS_APPROVAL_OPERATION_MAX_CHARS = 200_000;

export function paradisApprovalOperation(id: string, tool: string | undefined, input: unknown, sanitizedInput: unknown): IParadisAgentApprovalOperation {
	const base = { id, ...(tool !== undefined && tool.length > 0 ? { tool } : {}) };
	if (input === undefined) {
		return base;
	}
	// 文字列だけの入力は、hook の上限（10,000 字）で切れていても切る前のものを引けない
	if (typeof input === 'string' && input.length >= 10_000) {
		return { ...base, input, clipped: true };
	}
	return (JSON.stringify(input) ?? '').length > PARADIS_APPROVAL_OPERATION_MAX_CHARS ? { ...base, input: sanitizedInput, clipped: true } : { ...base, input };
}

/** カードの本文のひとまとまり。`arg` は `name` に引数の名前を持つ。 */
export interface IParadisApprovalSection {
	readonly kind: 'command' | 'path' | 'url' | 'removed' | 'added' | 'content' | 'plan' | 'arg';
	readonly name?: string;
	readonly text: string;
}

export interface IParadisApprovalContent {
	/** 操作の中身が届いているか（偽なら、何を許可するのかをカードに出せない）。 */
	readonly known: boolean;
	readonly sections: readonly IParadisApprovalSection[];
	/** コマンドに添えてエージェントが書いた説明。操作そのものではない。 */
	readonly description?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valueText(value: unknown): string {
	return typeof value === 'string' ? value : JSON.stringify(value, undefined, 2) ?? String(value);
}

function argSections(input: Record<string, unknown>, used: ReadonlySet<string>): IParadisApprovalSection[] {
	return Object.entries(input).filter(([key]) => !used.has(key)).map(([name, value]) => ({ kind: 'arg', name, text: valueText(value) }));
}

/** 置き換え 1 件（`old_string`・`new_string`）。形が違えば undefined。 */
function editSections(edit: unknown): IParadisApprovalSection[] | undefined {
	if (!isRecord(edit) || typeof edit.old_string !== 'string' || typeof edit.new_string !== 'string') {
		return undefined;
	}
	const used = new Set(['old_string', 'new_string', ...(edit.replace_all === false ? ['replace_all'] : [])]);
	return [
		...(edit.old_string.length > 0 ? [{ kind: 'removed' as const, text: edit.old_string }] : []),
		...(edit.new_string.length > 0 ? [{ kind: 'added' as const, text: edit.new_string }] : []),
		...argSections(edit, used),
	];
}

/**
 * 許可のカードの本文。道具の入力の項目は 1 つも落とさない（形を知っているものは見やすく分け、残りは引数として並べる）。
 * コマンドの `description` だけは、操作ではなくエージェントの書いた文なので `description` に分ける。
 */
export function paradisApprovalContent(operation: Pick<IParadisAgentApprovalOperation, 'tool' | 'input'> | undefined): IParadisApprovalContent {
	const input = operation?.input;
	if (input === undefined) {
		return { known: false, sections: [] };
	}
	if (!isRecord(input)) {
		return { known: true, sections: input === null ? [] : [{ kind: 'arg', name: 'input', text: valueText(input) }] };
	}
	const tool = operation?.tool ?? '';
	// MCP の道具の `command`・`description`・`file_path` は、その道具の引数でしかない
	if (tool.startsWith('mcp__')) {
		return { known: true, sections: argSections(input, new Set()) };
	}
	if (typeof input.command === 'string' && input.command.trim().length > 0) {
		const description = typeof input.description === 'string' ? input.description : undefined;
		return {
			known: true,
			sections: [{ kind: 'command', text: input.command }, ...argSections(input, new Set(['command', ...(description !== undefined ? ['description'] : [])]))],
			...(description !== undefined && description.trim().length > 0 ? { description } : {}),
		};
	}
	if (tool === 'Bash' || tool === 'apply_patch') {
		// コマンド・パッチの無い求め（理由だけが届く Codex のファイルの変更など）。何をするのかは分からない
		const description = typeof input.description === 'string' ? input.description : undefined;
		return {
			known: false,
			sections: argSections(input, new Set(['command', ...(description !== undefined ? ['description'] : [])])),
			...(description !== undefined && description.trim().length > 0 ? { description } : {}),
		};
	}
	if (tool === 'ExitPlanMode' && typeof input.plan === 'string' && input.plan.trim().length > 0) {
		return { known: true, sections: [{ kind: 'plan', text: input.plan }, ...argSections(input, new Set(['plan']))] };
	}
	if (typeof input.file_path === 'string') {
		const path: IParadisApprovalSection = { kind: 'path', text: input.file_path };
		if (Array.isArray(input.edits)) {
			return {
				known: true, sections: [path,
					...input.edits.flatMap((edit, index) => editSections(edit) ?? [{ kind: 'arg' as const, name: `edits[${index}]`, text: valueText(edit) }]),
					...argSections(input, new Set(['file_path', 'edits']))],
			};
		}
		const { file_path: _path, ...rest } = input;
		const edit = editSections(rest);
		if (edit !== undefined) {
			return { known: true, sections: [path, ...edit] };
		}
		if (typeof input.content === 'string') {
			return { known: true, sections: [path, { kind: 'content', text: input.content }, ...argSections(input, new Set(['file_path', 'content']))] };
		}
		return { known: true, sections: [path, ...argSections(rest, new Set())] };
	}
	if (typeof input.url === 'string') {
		return { known: true, sections: [{ kind: 'url', text: input.url }, ...argSections(input, new Set(['url']))] };
	}
	return { known: true, sections: argSections(input, new Set()) };
}

/** 会話に残す 1 行（道具の名前と、コマンドか入力）。説明ではなく操作そのものから作る。 */
export function paradisApprovalOperationText(toolName: string | undefined, toolInput: unknown): string {
	const command = isRecord(toolInput) && toolName?.startsWith('mcp__') !== true && typeof toolInput.command === 'string' && toolInput.command.trim().length > 0 ? toolInput.command : undefined;
	const text = command ?? (toolInput === undefined || toolInput === null ? '' : typeof toolInput === 'string' ? toolInput : JSON.stringify(toolInput));
	return [toolName, text].filter((part): part is string => part !== undefined && part.length > 0).join(': ');
}

/** 畳んだカードで 1 つのまとまりに使う行数と文字数、並べるまとまりの数。 */
export const PARADIS_APPROVAL_PREVIEW_LINES = 6;
export const PARADIS_APPROVAL_PREVIEW_CHARS = 600;
export const PARADIS_APPROVAL_PREVIEW_SECTIONS = 8;

/** 畳んだときに見せる先頭と、隠した行数・文字数（何も隠していなければ 0）。 */
export function paradisApprovalPreview(text: string): { readonly text: string; readonly hiddenLines: number; readonly hiddenChars: number } {
	let end = text.length;
	let lines = 0;
	for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
		if (++lines === PARADIS_APPROVAL_PREVIEW_LINES) {
			end = at;
			break;
		}
	}
	end = Math.min(end, PARADIS_APPROVAL_PREVIEW_CHARS);
	const rest = text.slice(end);
	// 末尾の改行 1 つだけなら、隠したことにしない
	if (rest.length === 0 || rest === '\n') {
		return { text, hiddenLines: 0, hiddenChars: 0 };
	}
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) {
		end--; // サロゲートの組の間で切らない
	}
	const hidden = text.slice(end);
	return { text: text.slice(0, end), hiddenLines: hidden.split('\n').length - 1, hiddenChars: hidden.length };
}

/** 見える形にした文の一片。`mark` は、そのままでは見えない文字の代わりに出す印。 */
export type ParadisVisibleTextPart = { readonly text: string; readonly mark?: undefined } | { readonly mark: ParadisVisibleTextMark };

export type ParadisVisibleTextMark =
	/** 見えない文字（`U+202E` など）と、続いた数。`mixed` は、続く並びに別の見えない文字も混ざっている。 */
	| { readonly kind: 'character'; readonly code: string; readonly count: number; readonly mixed: boolean }
	| { readonly kind: 'spaces'; readonly count: number }
	| { readonly kind: 'blankLines'; readonly count: number };

// 1: 空行の続き、2: 空白の続き、3: 見えない文字（制御・書式・未割り当て・幅の無い文字・点の無い点字・ふつうの空白と全角空白以外の空白）。
// CRLF の CR と、絵文字の一部として使う U+FE0F・U+200D は印にしない。
const HIDDEN_TEXT = /(?<blank>(?<=\n)(?:[ \t\u3000]*\r?\n){4,})|(?<spaces>[ \t\u3000]{40,})|(?<hidden>(?:(?![ \t\n\u3000]|\r\n|(?<=\p{Extended_Pictographic})\ufe0f|(?<=\p{Extended_Pictographic}|\ufe0f|\p{Emoji_Modifier})\u200d(?=\p{Extended_Pictographic}))(?:\p{C}|\p{Z}|\p{Default_Ignorable_Code_Point}|\u2800))+)/gu;

/**
 * 文を、見えない文字・長い空白・続く空行を印に替えた一片の並びにする。消さずに印にするのは、見えているものと実際に
 * 使われるものを同じにするため。
 */
export function paradisVisibleTextParts(text: string): ParadisVisibleTextPart[] {
	const parts: ParadisVisibleTextPart[] = [];
	let last = 0;
	for (const match of text.matchAll(HIDDEN_TEXT)) {
		if (match.index > last) {
			parts.push({ text: text.slice(last, match.index) });
		}
		last = match.index + match[0].length;
		const { blank, spaces, hidden } = match.groups ?? {};
		if (blank !== undefined) {
			parts.push({ mark: { kind: 'blankLines', count: blank.split('\n').length - 1 } }, { text: '\n' });
		} else if (spaces !== undefined) {
			parts.push({ mark: { kind: 'spaces', count: spaces.length } });
		} else if (hidden !== undefined) {
			const points = [...hidden];
			const first = points[0].codePointAt(0) ?? 0;
			parts.push({ mark: { kind: 'character', code: `U+${first.toString(16).toUpperCase().padStart(4, '0')}`, count: points.length, mixed: points.some(point => point !== points[0]) } });
		}
	}
	if (last < text.length) {
		parts.push({ text: text.slice(last) });
	}
	return parts;
}
