/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 内蔵 chrome-devtools-mcp のツールの入口と出口を、Para Code 側で少しだけ変える（vendored は触らない）。
//   - wait_for: `text` を文字列でも受ける（配列へ包んで渡す）。成功時のスナップショットは `includeSnapshot`
//     を付けたときだけ返す（既定は返さない。応答の中央値が 5,889 字あり、毎回会話を圧迫していた）
//   - take_snapshot: 本文を {@link PARADIS_SNAPSHOT_MAX_CHARS} 字で切り、続きは `offset` で取らせる。
//     `root`（uid）を渡されたら、その要素の部分木だけを返す（取ったスナップショットから切り出す）
//   - click / fill などの「not interactive」に、直前にゲートウェイが入力を断った理由を書き足す
//   - Target closed で失敗した読み取り系のツールを 1 回だけ呼び直してよいかを決める
//   - navigate_page: 行き先は http / https / about:blank（open_browser_tab と同じ）と、手元のファイルの file: だけ。
//     javascript: の URL は「Unable to navigate」と返りながら、今のページで実行される（台の腕で確かめた）。
//     file: は従来どおり通す。接続先のペインの file: は paradisDevtoolsPathPolicy.ts が断る。手元のペインでどの
//     ファイルを開くか（roots・.git の範囲）は確かめていない（q.html Q328）。view-source:file: は file: として扱わずに断る
//   - evaluate_script・take_snapshot: 答えないページで puppeteer の 180 秒を待たないよう、vendored の内部の引数
//     `paraCodeTimeoutMs` で締め切りを付ける。evaluate_script はエージェントが `timeout`（ms）で延ばせる（q.html Q394）
// 子プロセスの zod は未知の引数を断るので、Para Code 側で足した引数は渡す前に必ず取り除く。

import { paradisIsAllowedAgentTabUrl } from '../common/paradisAgentBrowserTabs.js';
import { isRecord } from '../../../common/paradisGuards.js';
import { PARADIS_SHARP_SCREENSHOT_DESCRIPTION } from './paradisBrowserQueryTools.js';
import { paradisArgumentAliasDescription } from './paradisToolArgumentAliasSchema.js';

/** take_snapshot が 1 回に返す本文の上限（文字数）。 */
export const PARADIS_SNAPSHOT_MAX_CHARS = 20_000;

const SNAPSHOT_HEADING = '## Latest page snapshot';

/**
 * Target closed（接続が切れた・セッションが外れた）で失敗したとき、呼び直しても結果が変わらない
 * ツール。入力・遷移・スクリプト実行は、失敗の前にページへ届いていたかもしれないので入れない。
 */
const RETRY_SAFE_TOOLS: ReadonlySet<string> = new Set([
	'take_snapshot',
	'take_screenshot',
	'wait_for',
	'list_pages',
	'list_console_messages',
	'get_console_message',
	'list_network_requests',
	'get_network_request',
	'emulate',
]);

/** 締め切り（`paraCodeTimeoutMs`）を付けるツール。evaluate_script はエージェントの `timeout` で変えられる（q.html Q394）。 */
const TIMEOUT_TOOLS: ReadonlySet<string> = new Set(['evaluate_script', 'take_snapshot']);

/**
 * 締め切りの既定と、エージェントが選べる範囲（ms）。上限は 100 秒。Claude Code は 120 秒を超えた MCP の呼び出しを
 * 裏に回すので、それより手前で普通の失敗を返す（wait_until の上限と同じ。q.html Q395）。
 */
export const PARADIS_DEVTOOLS_DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 100_000;

/** 失敗が「要素が操作できるようにならなかった」としか言わない入力系のツール。 */
const INPUT_TOOLS: ReadonlySet<string> = new Set([
	'click', 'click_at', 'hover', 'fill', 'fill_form', 'type_text', 'press_key', 'drag', 'upload_file',
]);

type IJsonSchemaObject = Record<string, unknown>;

/** Para Code が足した・変えた引数を、子プロセスへ渡す前の形に戻したもの。 */
export interface IParadisPreparedDevtoolsCall {
	readonly args: unknown;
	/** wait_for で、スナップショットを返すか。 */
	readonly includeSnapshot?: boolean;
	/** take_snapshot で、本文のどこから返すか。 */
	readonly snapshotOffset?: number;
	/** take_snapshot で、この uid の要素の部分木だけを返す。 */
	readonly snapshotRoot?: string;
	/** 子プロセスへ渡さずに、この文を道具の失敗として返す（Para Code が中で使う呼び出しを、安全に動かせないとき）。 */
	readonly refuse?: string;
}

/**
 * 撮る系のツールの保存先の説明に足す文。保存は既にあるファイルを上書きしないので（paradisDevtoolsPathPolicy.ts の
 * paradisDevtoolsCaptureOverwriteRefusal）、最初の保存で断られないよう、前もって伝える。
 */
export const PARADIS_CAPTURE_NO_OVERWRITE_NOTE = 'An existing file is never overwritten (the extension is changed to match the format first, and that path must not exist yet): choose a new file name for each capture, for example by adding -2.';

/** filePath の説明に {@link PARADIS_CAPTURE_NO_OVERWRITE_NOTE} を足す（take_screenshot・take_snapshot）。 */
function withCaptureNoOverwriteNote(properties: IJsonSchemaObject): void {
	const filePath = properties.filePath;
	if (isRecord(filePath)) {
		const described = typeof filePath.description === 'string' ? `${filePath.description} ` : '';
		properties.filePath = { ...filePath, description: `${described}${PARADIS_CAPTURE_NO_OVERWRITE_NOTE}` };
	}
}

/**
 * 内蔵 chrome-devtools-mcp の道具の説明を、Para Code での使い方に合わせて書き換えたもの（q.html Q535）。同梱のファイルは
 * 書き換えず、ここで差し替える（上流を取り込み直しても消えない）。どのタブに効くか、似た道具との使い分け、
 * Para Code では使えない上流の説明（DevTools のパネルで選んだ要素など）を直す。ここに無い道具は、「選ばれたページ」を
 * 「このペインの今のタブ」と言い換えるだけにする。
 */
const PARADIS_DEVTOOLS_TOOL_DESCRIPTIONS: ReadonlyMap<string, string> = new Map([
	['take_snapshot', 'Take a text snapshot of this pane\'s current tab (or tab_id) based on the a11y tree. It lists the page elements with a uid to pass to click, fill and the other tools. Always use the latest snapshot, and prefer it over a screenshot. For the words only, use get_text; to find out why an element is hidden or covered, use inspect_element.'],
	['take_screenshot', 'Take a screenshot of the viewport, the full page (fullPage) or one element (uid). To crop a rectangle or capture several elements in one call, use capture_screenshot.'],
	['list_pages', 'List the pages of this pane\'s current tab (or tab_id): the tab itself and the popups and target=_blank pages it opened. Your other tabs are not listed; use list_browser_tabs for those.'],
	['select_page', 'Switch between the pages that list_pages shows (a tab and the popups it opened). To work on another tab, pass tab_id or call select_browser_tab.'],
	['evaluate_script', 'Run a JavaScript function in this pane\'s current tab (or tab_id) and return its result as JSON (the value must be JSON-serializable). Do not wait (setTimeout, polling) or scroll here: use wait_until, scroll_to, get_text / inspect_element and click_by / fill_by instead.'],
	['wait_for', 'Wait until the given text appears on this pane\'s current tab (or tab_id). For elements, JavaScript conditions or network idle, use wait_until. By default the response does not include a page snapshot; pass includeSnapshot: true or call take_snapshot when you need element uids.'],
	['fill_form', 'Fill several form elements (inputs, selects, checkboxes, radios) from a snapshot in one call. For React or MUI fields, or fields you can find by their label, use fill_by.'],
	['navigate_page', 'Go to a URL, or back, forward or reload, in this pane\'s current tab (or tab_id).'],
	['handle_dialog', 'Accept or dismiss a browser dialog (alert, confirm, prompt) open on this pane\'s current tab (or tab_id).'],
	['click', 'Click an element by its uid from a snapshot. If you can describe the element (role + name, text, CSS), click_by needs no snapshot.'],
	['click_at', 'Click at x / y in CSS pixels of the viewport (as in a take_screenshot of the viewport).'],
	['type_text', 'Type text with the keyboard into the focused element (shortcuts, editors that ignore fill). To set the value of a field, use fill_by.'],
	['hover', 'Hover over an element by its uid from a snapshot.'],
	['drag', 'Drag an element onto another element (HTML drag and drop, by uids from a snapshot). For sliders or canvas, use mouse_action.'],
	['get_network_request', 'Get one network request of this pane\'s current tab (or tab_id) by its reqid from list_network_requests.'],
	// vendored の performance.js の PARA-PATCH（保存物にスクリプトの中身とソースマップを入れる引数、insight の元のソースの位置）を LLM にも伝える
	['performance_start_trace', 'Start a performance trace on this pane\'s current tab (or tab_id). Use it to find frontend performance issues and Core Web Vitals (LCP, INP, CLS), and to improve page load speed. Pass includeScriptContent or includeSourceMaps with filePath only when the saved file will be opened in Chrome DevTools later or must stay readable after the page changes; the summary and performance_analyze_insight do not need them.'],
	['performance_analyze_insight', 'Get the details of one Performance Insight of an insight set listed in the results of a trace recording. When the page has source maps, the call frames the insight names are also given in original source positions.'],
	// vendored の lighthouse.js の PARA-PATCH（ストレージを消さない・Cookie 付きで取る監査を飛ばす）を LLM にも伝える
	['lighthouse_audit', 'Get Lighthouse scores and reports for accessibility, SEO, best practices and agentic browsing of this pane\'s current tab (or tab_id). Performance is not included; for performance, use performance_start_trace. Para Code shares the browser storage and cache with the user, so the audit does not clear the page\'s storage or cache first (results can reflect what is already stored), and it skips the robots.txt, llms.txt and source map audits, which would need to fetch with the page\'s cookies.'],
]);

/** 引数の説明の差し替え（道具 → 引数 → 説明）。単位と、上流の文の意味の通らないところを直す。 */
const PARADIS_DEVTOOLS_PROPERTY_DESCRIPTIONS: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
	['navigate_page', new Map([['handleBeforeUnload', 'What to do when the page asks to confirm leaving (beforeunload, "Leave site?") during this navigation. "accept" (default): leave. "decline": keep the page; the navigation is cancelled and the result says so. A page can only ask after something was done on it (a click or a key), and "decline" applies to this navigation only.']])],
	['handle_dialog', new Map([['promptText', 'Text to answer a prompt() dialog with (only with action "accept"; omit it to answer with the default value of the prompt). Not used for alert and confirm.']])],
	['click_at', new Map([['x', 'X in CSS pixels of the viewport.'], ['y', 'Y in CSS pixels of the viewport.']])],
	['get_network_request', new Map([['reqid', 'The reqid from list_network_requests.']])],
]);

/** 上流のミリ秒の `timeout` を、秒の `timeout_seconds` として見せる（paradisToolArgumentAliases.ts が子へ渡す前にミリ秒へ戻す）。 */
function withSecondsTimeout(properties: IJsonSchemaObject, description: string, bounds: { readonly minimum: number; readonly maximum?: number }): void {
	if (properties.timeout === undefined) {
		return;
	}
	delete properties.timeout;
	properties.timeout_seconds = { type: 'number', ...bounds, description };
}

/**
 * tools/list で公開するスキーマ。説明を Para Code での使い方に合わせ（{@link PARADIS_DEVTOOLS_TOOL_DESCRIPTIONS}）、待ち時間を秒にし、
 * wait_for と take_snapshot の引数を足す・広げる。take_screenshot・take_snapshot の filePath の説明に上書きしないことを足す。
 */
export function paradisAdjustDevtoolsToolDescriptor<T extends { readonly name: string; readonly description?: string; readonly inputSchema?: unknown }>(tool: T): T {
	if (!isRecord(tool.inputSchema) || !isRecord(tool.inputSchema.properties)) {
		return tool;
	}
	const properties: IJsonSchemaObject = { ...tool.inputSchema.properties };
	const description = PARADIS_DEVTOOLS_TOOL_DESCRIPTIONS.get(tool.name)
		?? tool.description?.replace(/\bthe (?:currently )?selected page\b/g, 'this pane\'s current tab (or tab_id)');
	for (const [key, text] of PARADIS_DEVTOOLS_PROPERTY_DESCRIPTIONS.get(tool.name) ?? []) {
		if (isRecord(properties[key])) {
			properties[key] = { ...properties[key], description: text };
		}
	}
	if (tool.name === 'navigate_page' || tool.name === 'wait_for') {
		withSecondsTimeout(properties, 'Seconds to wait (0 or omitted: the default).', { minimum: 0 });
	}
	if (tool.name === 'wait_for') {
		const text = isRecord(properties.text) ? properties.text : { type: 'array', items: { type: 'string' }, minItems: 1 };
		const arraySchema: IJsonSchemaObject = { ...text };
		delete arraySchema.description;
		properties.text = {
			anyOf: [{ type: 'string', minLength: 1 }, arraySchema],
			description: 'Text to wait for: one string, or a non-empty list of strings (resolves when any of them appears on the page).',
		};
		properties.includeSnapshot = {
			type: 'boolean',
			description: 'Whether to include a page snapshot in the response once the text appears. Default is false (call take_snapshot when you need one).',
		};
	} else if (tool.name === 'evaluate_script' && (properties.paraCodeObserve !== undefined || properties.paraCodeDeadlineMs !== undefined || properties.paraCodeTimeoutMs !== undefined)) {
		// Para Code だけが付ける内部の引数（vendored の PARA-PATCH）。エージェントには見せない
		delete properties.paraCodeObserve;
		delete properties.paraCodeDeadlineMs;
		if (properties.paraCodeTimeoutMs !== undefined) {
			delete properties.paraCodeTimeoutMs;
			properties.timeout_seconds = {
				type: 'number',
				minimum: MIN_TIMEOUT_MS / 1000,
				maximum: MAX_TIMEOUT_MS / 1000,
				description: `Seconds to wait for the script (default ${PARADIS_DEVTOOLS_DEFAULT_TIMEOUT_MS / 1000}; Claude Code moves a tool call that runs longer than 120 seconds to the background). When the page does not answer in time, the call fails with PARA_BROWSER_PAGE_UNRESPONSIVE and the tab is free for other tools again.`,
			};
		}
	} else if (tool.name === 'take_snapshot') {
		// Para Code だけが付ける内部の引数（vendored の PARA-PATCH）。エージェントには見せない
		delete properties.paraCodeRootRect;
		delete properties.paraCodeTimeoutMs;
		properties.offset = {
			type: 'integer',
			minimum: 0,
			description: `Character offset into the snapshot text. Snapshots longer than ${PARADIS_SNAPSHOT_MAX_CHARS} characters are returned in parts; the response says which offset to pass for the next part. Alternatively pass filePath to save the whole snapshot.`,
		};
		properties.root = {
			type: 'string',
			description: 'uid of an element from an earlier snapshot. Only that element and its descendants are returned (for example one dialog, form or table), which keeps the response short. The uids stay the same as in the full snapshot. Not combined with filePath.',
		};
		withCaptureNoOverwriteNote(properties);
	} else if (tool.name === 'take_screenshot') {
		// Para Code の引数。内蔵 chrome-devtools-mcp へは渡さない（paradisAgentBrowserService.ts が取り除く）
		properties.sharp = { type: 'boolean', description: PARADIS_SHARP_SCREENSHOT_DESCRIPTION };
		if (properties.filePath !== undefined) {
			withCaptureNoOverwriteNote(properties);
			// capture_screenshot と同じ `saveTo` でも受ける（paradisToolArgumentAliases.ts が `filePath` へ読み替える）
			properties.saveTo = { type: 'string', description: paradisArgumentAliasDescription('filePath') };
		}
	}
	return { ...tool, ...(description !== undefined ? { description } : {}), inputSchema: { ...tool.inputSchema, properties } };
}

/** 子プロセスへ渡す引数に戻す（足した引数を取り除き、wait_for の文字列を配列へ包む）。 */
export function paradisPrepareDevtoolsToolCall(name: string, args: unknown, options?: { readonly measureRoot?: boolean; readonly evaluateObserve?: boolean; readonly evaluateDeadline?: boolean; readonly timeoutTools?: ReadonlySet<string> }): IParadisPreparedDevtoolsCall {
	if (!isRecord(args)) {
		return { args };
	}
	if (name === 'evaluate_script' && Object.hasOwn(args, 'paraCodeDeadlineMs') && options?.evaluateDeadline !== true) {
		// PARA-PATCH が当たっていない vendored は知らない引数を断るので、締め切り無しの従来の評価に戻す（q.html Q379 の 4）
		const rest = { ...args };
		delete rest.paraCodeDeadlineMs;
		return paradisPrepareDevtoolsToolCall(name, rest, options);
	}
	if (name === 'evaluate_script' && Object.hasOwn(args, 'paraCodeObserve') && options?.evaluateObserve !== true) {
		// PARA-PATCH が当たっていない vendored では、従来の評価に戻さずに断る。従来の評価は dialogAction の既定が
		// accept なので、観測のつもりで確認のダイアログを承認しうる（Q322）
		const rest = { ...args };
		delete rest.paraCodeObserve;
		return { args: rest, refuse: PARADIS_OBSERVE_UNSUPPORTED_MESSAGE };
	}
	if (name === 'evaluate_script' && !Object.hasOwn(args, 'paraCodeObserve') && !Object.hasOwn(args, 'paraCodeDeadlineMs')) {
		// エージェントの評価。`timeout` は Para Code の引数（vendored は知らない）なので、締め切りの内部の引数へ置き換える。
		// vendored が締め切りを知らなければ、従来どおり締め切り無しで評価する（q.html Q394）
		const { timeout, ...rest } = args;
		return { args: options?.timeoutTools?.has(name) === true ? { ...rest, paraCodeTimeoutMs: paradisDevtoolsTimeoutMs(timeout) } : rest };
	}
	if (name === 'navigate_page' && typeof args.url === 'string' && (args.type === undefined || args.type === 'url') && !paradisIsAllowedAgentTabUrl(args.url) && !isFileUrl(args.url)) {
		// javascript: は今のページで動き、data: や内部のスキームはページを丸ごと差し替える。どれもエージェントに任せる理由が無い
		return { args, refuse: `navigate_page only opens http, https, about:blank or file URLs, not ${describeUrlScheme(args.url)}. To run code in the page, use evaluate_script.` };
	}
	if (name === 'wait_for') {
		const { includeSnapshot, ...rest } = args;
		const text = typeof rest.text === 'string' ? [rest.text] : rest.text;
		return { args: { ...rest, text }, includeSnapshot: includeSnapshot === true };
	}
	if (name === 'take_snapshot') {
		// `paraCodeRootRect` は Para Code だけが付ける（エージェントが渡しても捨てる）
		const { offset, root, ...rest } = args;
		delete rest.paraCodeRootRect;
		const snapshotOffset = typeof offset === 'number' && Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
		const snapshotRoot = typeof root === 'string' && root.length > 0 && rest.filePath === undefined ? root : undefined;
		// root の要素の位置は vendored の take_snapshot の中で測る（エージェントのカーソルの枠。q.html Q297 の 3）。
		// 別の evaluate_script で測るとタブの道具の順番を握り、次の道具を待たせるため。vendored が引数を知っている
		// （tools/list のスキーマにある）ときだけ付ける。PARA-PATCH を当て忘れた vendored は知らない引数を断るため
		const measured = snapshotRoot !== undefined && snapshotOffset === 0 && options?.measureRoot === true ? { ...rest, paraCodeRootRect: snapshotRoot } : rest;
		// AX ツリーを返さないページで 180 秒待たない（q.html Q394）。`paraCodeTimeoutMs` は Para Code だけが付ける
		delete measured.paraCodeTimeoutMs;
		return { args: options?.timeoutTools?.has(name) === true ? { ...measured, paraCodeTimeoutMs: PARADIS_DEVTOOLS_DEFAULT_TIMEOUT_MS } : measured, snapshotOffset, ...(snapshotRoot !== undefined ? { snapshotRoot } : {}) };
	}
	return { args };
}

/** エージェントの `timeout`（ms）→ 締め切り。数でなければ既定、範囲の外は端に寄せる。 */
function paradisDevtoolsTimeoutMs(timeout: unknown): number {
	if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
		return PARADIS_DEVTOOLS_DEFAULT_TIMEOUT_MS;
	}
	return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeout)));
}

/** vendored が締め切りで諦めたときの文（PARA-PATCH。evaluate_script は `Error: ` が前に付いた行で返る）。 */
const TIMED_OUT_PATTERN = /PARA_BROWSER_PAGE_UNRESPONSIVE: (?<tool>evaluate_script|take_snapshot) did not finish within (?<ms>\d+) ms\./;

/** 締め切りで諦めた evaluate_script・take_snapshot の文を、エージェントが次の手を選べる文にする。 */
function explainTimedOut(text: string): string {
	const match = TIMED_OUT_PATTERN.exec(text);
	if (!match?.groups) {
		return text;
	}
	const seconds = Number(match.groups.ms) / 1000;
	return match.groups.tool === 'evaluate_script'
		? `PARA_BROWSER_PAGE_UNRESPONSIVE: the script did not finish within ${seconds} s (the page may be busy running scripts or loading, or frozen, or the script itself waits that long), so Para Code stopped waiting. The script may still run when the page answers. Other tools on this tab are not held up and take_screenshot still works. Pass a larger "timeout_seconds" for a script that needs longer.`
		: `PARA_BROWSER_PAGE_UNRESPONSIVE: the page did not return its accessibility tree within ${seconds} s (it may be busy running scripts or loading, or frozen), so Para Code stopped waiting. Other tools on this tab are not held up and take_screenshot still works; retry when the page responds.`;
}

/** `file:` の URL か（URL として読んだときのスキームで決める。`view-source:file:` は含めない）。 */
function isFileUrl(url: string): boolean {
	try {
		return new URL(url).protocol === 'file:';
	} catch {
		return false;
	}
}

/** 断った URL の見せ方（スキームだけ。URL の中身はエージェントがもう知っているので繰り返さない）。 */
function describeUrlScheme(url: string): string {
	const scheme = /^(?<scheme>[a-z][a-z0-9+.-]*):/i.exec(url.trim())?.groups?.scheme;
	return scheme !== undefined ? `${scheme.toLowerCase()}: URLs` : 'this URL';
}

/** Target closed で失敗した呼び出しを 1 回だけ呼び直してよいか。 */
export function paradisShouldRetryDevtoolsToolAfterTargetClosed(name: string, result: unknown): boolean {
	if (!RETRY_SAFE_TOOLS.has(name)) {
		return false;
	}
	const text = firstErrorText(result);
	return text !== undefined && /Target closed|Session closed|Connection closed|Session with given id not found/i.test(text);
}

/** 読むだけで、もう 1 回呼んでも副作用が重ならないツールか（子プロセスが落ちたときの呼び直しに使う）。 */
export function paradisDevtoolsToolIsRetrySafe(name: string): boolean {
	return RETRY_SAFE_TOOLS.has(name);
}

function firstErrorText(result: unknown): string | undefined {
	if (!isRecord(result) || result.isError !== true || !Array.isArray(result.content)) {
		return undefined;
	}
	const part = result.content.find(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string') as { text: string } | undefined;
	return part?.text;
}

function mapTextParts(result: Record<string, unknown>, map: (text: string) => string): Record<string, unknown> {
	if (!Array.isArray(result.content)) {
		return result;
	}
	return {
		...result,
		content: result.content.map(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string' ? { ...item, text: map(item.text) } : item),
	};
}

/**
 * 子プロセスの結果を、エージェントへ返す形に直す。
 * @param recentRejection この呼び出しの間にゲートウェイが入力を断った理由（あれば）。
 */
export function paradisAdjustDevtoolsToolResult(name: string, prepared: IParadisPreparedDevtoolsCall, result: unknown, recentRejection?: string): unknown {
	if (!isRecord(result)) {
		return result;
	}
	if (result.isError === true) {
		if (TIMEOUT_TOOLS.has(name)) {
			return mapTextParts(result, explainTimedOut);
		}
		if (recentRejection !== undefined && INPUT_TOOLS.has(name)) {
			const reason = recentRejection;
			return mapTextParts(result, text => text.includes('PARA_BROWSER_') ? text : `${text}\nPara Code refused the input during this call: ${reason}`);
		}
		return result;
	}
	if (name === 'wait_for') {
		return mapTextParts(result, prepared.includeSnapshot === true ? text => limitSnapshot(text, 0) : stripSnapshot);
	}
	if (name === 'take_snapshot') {
		if (prepared.snapshotRoot !== undefined) {
			const root = prepared.snapshotRoot;
			const missing = Array.isArray(result.content) && result.content.some(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string' && item.text.includes(SNAPSHOT_HEADING) && paradisSnapshotSubtree(item.text, root) === undefined);
			if (missing) {
				return { content: [{ type: 'text', text: `The element uid=${root} is not in the current snapshot (uids change when the page changes). Call take_snapshot without "root" to get fresh uids.` }], isError: true };
			}
			return mapTextParts(result, text => limitSnapshot(paradisSnapshotSubtree(text, root) ?? text, prepared.snapshotOffset ?? 0, root));
		}
		return mapTextParts(result, text => limitSnapshot(text, prepared.snapshotOffset ?? 0));
	}
	return result;
}

/** evaluate_script の中の `.click()` を見分ける（文字列やコメントの中も拾うが、足すのは 1 行の案内だけ）。 */
const SCRIPT_CLICK_PATTERN = /\.click\s*\(/;

/** evaluate_script の中の `setTimeout(` を見分ける（同上）。 */
const SCRIPT_WAIT_PATTERN = /\bsetTimeout\s*\(/;

/** evaluate_script の中で `.click()` を使ったときに結果へ足す案内（q.html Q299 A の 1 段目）。 */
export const PARADIS_SCRIPT_CLICK_HINT = 'Tip: use click_by (role + name, text or selector) instead of .click() in evaluate_script; it shows the user your cursor moving to the element, works with React/MUI, and explains why an element cannot be clicked.';

/** evaluate_script の中で `setTimeout` を使ったときに結果へ足す案内（q.html Q397 A1）。 */
export const PARADIS_SCRIPT_WAIT_HINT = 'Tip: to wait for the page, use wait_until (a selector, text or a JavaScript predicate, with network_idle_seconds for requests) instead of setTimeout in evaluate_script; it checks in short slices without holding this tab and returns as soon as the condition holds.';

/**
 * エージェントの evaluate_script の結果に、中で `.click()` や `setTimeout` を使っていたら案内を 1 行ずつ足す。
 * それ以外の道具・失敗した結果・形の違う結果はそのまま返す。Para Code が中で使う evaluate_script には使わない（結果を読むため）。
 */
export function paradisWithScriptHints(name: string, args: unknown, result: unknown): unknown {
	if (name !== 'evaluate_script' || !isRecord(result) || result.isError === true || !Array.isArray(result.content)) {
		return result;
	}
	const source = isRecord(args) && typeof args.function === 'string' ? args.function : undefined;
	if (source === undefined) {
		return result;
	}
	const hints = [
		...(SCRIPT_CLICK_PATTERN.test(source) ? [PARADIS_SCRIPT_CLICK_HINT] : []),
		...(SCRIPT_WAIT_PATTERN.test(source) ? [PARADIS_SCRIPT_WAIT_HINT] : []),
	];
	return hints.length === 0 ? result : { ...result, content: [...result.content, ...hints.map(hint => ({ type: 'text', text: hint }))] };
}

/** vendored の take_snapshot が root の要素の位置を書く行の印（PARA-PATCH。tools/snapshot.js）。 */
export const PARADIS_SNAPSHOT_ROOT_RECT_MARKER = '[Para Code root rect] ';

/**
 * エージェントから来た内蔵の道具の引数から、Para Code だけが付ける内部の引数を取り除く（`evaluate_script` の
 * `paraCodeObserve` と `paraCodeDeadlineMs`。ダイアログの処理と待ちを外した評価を、エージェントが勝手に使わないように）。
 */
export function paradisStripInternalDevtoolsArguments(name: string, args: unknown): unknown {
	if (!TIMEOUT_TOOLS.has(name) || !isRecord(args) || (!Object.hasOwn(args, 'paraCodeObserve') && !Object.hasOwn(args, 'paraCodeDeadlineMs') && !Object.hasOwn(args, 'paraCodeTimeoutMs'))) {
		return args;
	}
	const rest = { ...args };
	if (name === 'evaluate_script') {
		delete rest.paraCodeObserve;
		delete rest.paraCodeDeadlineMs;
	}
	delete rest.paraCodeTimeoutMs;
	return rest;
}

/** 待たない評価（`paraCodeObserve`）を vendored が知らないときに返す文。観測（paradisBrowserObserve.ts）はこれを見て止まる。 */
export const PARADIS_OBSERVE_UNSUPPORTED_MESSAGE = 'PARA_BROWSER_OBSERVE_UNSUPPORTED: the embedded chrome-devtools-mcp cannot evaluate without its dialog handler, so Para Code did not run this observation.';

/** vendored の evaluate_script のスキーマが、待たずに評価する Para Code の引数を知っているか（PARA-PATCH が当たっているか）。 */
export function paradisEvaluateObserves(tools: readonly unknown[]): boolean {
	const tool = tools.find(candidate => isRecord(candidate) && candidate.name === 'evaluate_script');
	return isRecord(tool) && isRecord(tool.inputSchema) && isRecord(tool.inputSchema.properties) && tool.inputSchema.properties.paraCodeObserve !== undefined;
}

/** vendored の evaluate_script のスキーマが、締め切り付きの評価（`paraCodeDeadlineMs`、q.html Q379 の 4）を知っているか。 */
export function paradisEvaluateHasDeadline(tools: readonly unknown[]): boolean {
	const tool = tools.find(candidate => isRecord(candidate) && candidate.name === 'evaluate_script');
	return isRecord(tool) && isRecord(tool.inputSchema) && isRecord(tool.inputSchema.properties) && tool.inputSchema.properties.paraCodeDeadlineMs !== undefined;
}

/** vendored のスキーマが締め切り（`paraCodeTimeoutMs`、q.html Q394）を知っているツールの名前。 */
export function paradisDevtoolsTimeoutTools(tools: readonly unknown[]): ReadonlySet<string> {
	return new Set(tools.filter(tool => isRecord(tool) && typeof tool.name === 'string' && TIMEOUT_TOOLS.has(tool.name) && isRecord(tool.inputSchema) && isRecord(tool.inputSchema.properties) && tool.inputSchema.properties.paraCodeTimeoutMs !== undefined).map(tool => (tool as { name: string }).name));
}

/** vendored の take_snapshot のスキーマが、Para Code の測りの引数を知っているか（PARA-PATCH が当たっているか）。 */
export function paradisSnapshotMeasuresRoot(tools: readonly unknown[]): boolean {
	const tool = tools.find(candidate => isRecord(candidate) && candidate.name === 'take_snapshot');
	return isRecord(tool) && isRecord(tool.inputSchema) && isRecord(tool.inputSchema.properties) && tool.inputSchema.properties.paraCodeRootRect !== undefined;
}

type IParadisSnapshotRootRect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** エージェントへ返す結果 → 測った root の位置。結果の本文には書かない（ページの文字で偽れないように）。 */
const snapshotRootRects = new WeakMap<object, IParadisSnapshotRootRect>();

/** {@link paradisTakeSnapshotRootRect} で取り出した位置を、エージェントへ返す結果に結び付ける。 */
export function paradisAttachSnapshotRootRect(result: unknown, rect: IParadisSnapshotRootRect | undefined): void {
	if (rect && isRecord(result)) {
		snapshotRootRects.set(result, rect);
	}
}

/** take_snapshot の結果に結び付けた root の位置（測っていなければ undefined）。 */
export function paradisSnapshotRootRectOf(result: unknown): IParadisSnapshotRootRect | undefined {
	return isRecord(result) ? snapshotRootRects.get(result) : undefined;
}

/**
 * `paraCodeRootRect` を付けて呼んだ take_snapshot の結果から、vendored が書いた root の要素の位置の行を取り除き、
 * 位置（ビューポートの CSS ピクセル）を返す。見るのは `## Latest page snapshot` の見出しより前の、最初に見つかった
 * 1 行だけ（スナップショットの本文はページの文字をエスケープせずに含むので、本文の行は読まない）。
 */
export function paradisTakeSnapshotRootRect(result: unknown): { readonly result: unknown; readonly rect?: IParadisSnapshotRootRect } {
	if (!isRecord(result) || !Array.isArray(result.content)) {
		return { result };
	}
	let rect: IParadisSnapshotRootRect | undefined;
	let removed: string | undefined;
	const content = result.content.map(item => {
		if (removed !== undefined || !isRecord(item) || item.type !== 'text' || typeof item.text !== 'string') {
			return item;
		}
		const heading = item.text.indexOf(SNAPSHOT_HEADING);
		const head = heading < 0 ? item.text : item.text.slice(0, heading);
		const lines = head.split('\n');
		const index = lines.findIndex(line => line.startsWith(PARADIS_SNAPSHOT_ROOT_RECT_MARKER));
		if (index < 0) {
			return item;
		}
		removed = lines[index];
		try {
			const value: unknown = JSON.parse(removed.slice(PARADIS_SNAPSHOT_ROOT_RECT_MARKER.length));
			if (isRecord(value) && [value.x, value.y, value.width, value.height].every(n => typeof n === 'number' && Number.isFinite(n)) && (value.width as number) > 0 && (value.height as number) > 0) {
				rect = { x: value.x as number, y: value.y as number, width: value.width as number, height: value.height as number };
			}
		} catch {
			// 読めない行は捨てるだけ
		}
		lines.splice(index, 1);
		return { ...item, text: lines.join('\n') + (heading < 0 ? '' : item.text.slice(heading)) };
	});
	if (removed === undefined) {
		return { result };
	}
	// structuredContent（vendored の --experimental-structured-content。Para Code は付けないが念のため）からも同じ行を取り除く
	const line = removed;
	const structured = isRecord(result.structuredContent) && typeof result.structuredContent.message === 'string'
		? { structuredContent: { ...result.structuredContent, message: result.structuredContent.message.split('\n').filter(candidate => candidate !== line).join('\n') } }
		: {};
	return { result: { ...result, content, ...structured }, ...(rect ? { rect } : {}) };
}

/**
 * スナップショットの本文を、`root` の uid の行とその子孫の行だけにする（字下げを詰める）。本文が無ければ
 * そのまま、`root` の行が無ければ undefined。
 */
export function paradisSnapshotSubtree(text: string, root: string): string | undefined {
	const index = text.indexOf(SNAPSHOT_HEADING);
	if (index < 0) {
		return text;
	}
	const bodyStart = index + SNAPSHOT_HEADING.length + (text[index + SNAPSHOT_HEADING.length] === '\n' ? 1 : 0);
	const lines = text.slice(bodyStart).split('\n');
	const marker = `uid=${root}`;
	const start = lines.findIndex(line => {
		const trimmed = line.trimStart();
		return trimmed === marker || trimmed.startsWith(`${marker} `);
	});
	if (start < 0) {
		return undefined;
	}
	const indent = lines[start].length - lines[start].trimStart().length;
	const kept = [lines[start].slice(indent)];
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim().length === 0 || line.length - line.trimStart().length <= indent) {
			break;
		}
		kept.push(line.slice(indent));
	}
	return `${text.slice(0, bodyStart)}${kept.join('\n')}\n`;
}

function stripSnapshot(text: string): string {
	const index = text.indexOf(SNAPSHOT_HEADING);
	if (index < 0) {
		return text;
	}
	return `${text.slice(0, index).trimEnd()}\n(Snapshot omitted. Call take_snapshot, or pass includeSnapshot: true, when you need element uids.)`;
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xD800 && code <= 0xDBFF;
}

function limitSnapshot(text: string, offset: number, root?: string): string {
	const index = text.indexOf(SNAPSHOT_HEADING);
	if (index < 0) {
		return text;
	}
	const bodyStart = index + SNAPSHOT_HEADING.length + (text[index + SNAPSHOT_HEADING.length] === '\n' ? 1 : 0);
	const head = text.slice(0, bodyStart);
	const body = text.slice(bodyStart);
	if (offset === 0 && body.length <= PARADIS_SNAPSHOT_MAX_CHARS) {
		return text;
	}
	if (offset >= body.length) {
		return `${head}(The snapshot has ${body.length} characters; offset ${offset} is past its end. Call take_snapshot without offset to start over.)`;
	}
	let end = Math.min(body.length, offset + PARADIS_SNAPSHOT_MAX_CHARS);
	if (end < body.length) {
		// 行の途中で切らない（uid の行が半分になると読み違える）
		const lineEnd = body.lastIndexOf('\n', end);
		if (lineEnd > offset) {
			end = lineEnd + 1;
		} else if (isHighSurrogate(body.charCodeAt(end - 1))) {
			// 1 行が上限より長いときは文字の途中で切る。サロゲートペアの片方だけを残さない。
			end--;
		}
	}
	const part = body.slice(offset, end);
	const note = end < body.length
		? `\n[Para Code: snapshot truncated. Showing characters ${offset}-${end} of ${body.length}. Call take_snapshot with "offset": ${end}${root !== undefined ? ` and the same "root"` : ''} for the next part (uids stay the same while the page does not change), or pass "filePath" to save the whole snapshot to a file.]`
		: `\n[Para Code: end of snapshot. Showing characters ${offset}-${end} of ${body.length}.]`;
	return `${head}${part}${note}`;
}

/**
 * 控えたスナップショットを使ってよい呼び出しか。`verbose`（中身が違う）と `filePath`（ファイルへ書く）は
 * 毎回取り直す。
 */
export function paradisSnapshotCacheUsable(name: string, prepared: IParadisPreparedDevtoolsCall): boolean {
	if (name !== 'take_snapshot' && name !== 'wait_for') {
		return false;
	}
	return !isRecord(prepared.args) || (prepared.args.verbose !== true && prepared.args.filePath === undefined);
}

/** 控えたスナップショットから続きを切り出し、いつ取ったものかを注記する。 */
export function paradisAdjustCachedSnapshotResult(prepared: IParadisPreparedDevtoolsCall, cached: unknown, takenAt: number): unknown {
	const adjusted = paradisAdjustDevtoolsToolResult('take_snapshot', prepared, cached);
	if (!isRecord(adjusted)) {
		return adjusted;
	}
	const note = `\n[Para Code: this part comes from the snapshot taken at ${new Date(takenAt).toISOString()}. Call take_snapshot without offset for a fresh one.]`;
	return mapTextParts(adjusted, text => text.includes(SNAPSHOT_HEADING) ? `${text}${note}` : text);
}

/** 続き（`offset`）を取る呼び出しが、同じスナップショットを読めるように控えておく時間。 */
export const PARADIS_SNAPSHOT_CACHE_MS = 60_000;
const MAX_CACHED_SNAPSHOTS = 8;
const MAX_SNAPSHOT_EPOCHS = 256;

/**
 * 上限より長かったスナップショットの結果を、ペインごとに直近 1 件だけ短時間控える。`take_snapshot` の
 * `offset` 付きの呼び出しは、取り直さずにこれを切り出す（取り直すとページが変わって続きがずれる）。
 */
export class ParadisSnapshotCache {
	private readonly entries = new Map<string, { readonly result: unknown; readonly at: number; readonly child: object; readonly generation: number }>();
	/** ペインごとに、控えを捨てた回数。呼び出しの始めに読み、終わりで変わっていたら控えない。 */
	private readonly epochs = new Map<string, number>();

	constructor(private readonly now: () => number = Date.now) { }

	/** 呼び出しの始めに読む。{@link remember} に渡す。 */
	epoch(token: string): number {
		return this.epochs.get(token) ?? 0;
	}

	/**
	 * 結果にスナップショットがあり、上限より長いときだけ控える。どの子プロセス（`child`、その世代
	 * `generation`）が取ったものかも控え、同じ子プロセスへの続きの呼び出しにだけ返す。呼び出しの間に
	 * {@link forget} されていたら（`epoch` が変わっていたら）控えない。
	 */
	remember(token: string, result: unknown, child: object, generation: number, epoch: number): void {
		if (epoch !== this.epoch(token)) {
			return;
		}
		if (!isRecord(result) || result.isError === true || !Array.isArray(result.content)) {
			return;
		}
		const long = result.content.some(item => {
			if (!isRecord(item) || item.type !== 'text' || typeof item.text !== 'string') {
				return false;
			}
			const index = item.text.indexOf(SNAPSHOT_HEADING);
			return index >= 0 && item.text.length - index > PARADIS_SNAPSHOT_MAX_CHARS;
		});
		this.entries.delete(token);
		// 期限の過ぎた控えは、ほかのペインのものも捨てる（recall されないまま大きな結果と子プロセスを持ち続けない）
		const now = this.now();
		for (const [key, entry] of this.entries) {
			if (now - entry.at > PARADIS_SNAPSHOT_CACHE_MS) {
				this.entries.delete(key);
			}
		}
		if (!long) {
			return;
		}
		if (this.entries.size >= MAX_CACHED_SNAPSHOTS) {
			const oldest = this.entries.keys().next();
			if (!oldest.done) {
				this.entries.delete(oldest.value);
			}
		}
		this.entries.set(token, { result, at: now, child, generation });
	}

	/** 控えた結果と、それを取った時刻（ミリ秒）。古い・別の子プロセスや世代のものなら undefined。 */
	recall(token: string, child: object | undefined, generation: number): { readonly result: unknown; readonly at: number } | undefined {
		const entry = this.entries.get(token);
		if (entry === undefined || this.now() - entry.at > PARADIS_SNAPSHOT_CACHE_MS || entry.child !== child || entry.generation !== generation) {
			this.entries.delete(token);
			return undefined;
		}
		return entry;
	}

	forget(token: string): void {
		this.entries.delete(token);
		if (!this.epochs.has(token) && this.epochs.size >= MAX_SNAPSHOT_EPOCHS) {
			// 捨てた数を忘れると、進行中の呼び出しの epoch と食い違う（控えない側に倒れるだけ）。
			const oldest = this.epochs.keys().next();
			if (!oldest.done) {
				this.epochs.delete(oldest.value);
			}
		}
		this.epochs.set(token, this.epoch(token) + 1);
	}

	clear(): void {
		this.entries.clear();
		this.epochs.clear();
	}
}
