/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 接続先（SSH・WSL・コンテナ）のペインのエージェントが、ブラウザのツールにファイルのパスを渡したときの
// shared process 側。ツールは手元で動くので、手元の一時ファイルで動かし、中身だけを接続先と受け渡す
// （受け渡しは呼び出し元ペインを所有するウィンドウの IFileService。取り決めは common/paradisRemoteFileBridge.ts）。
//
//  - take_screenshot / take_snapshot の `filePath`: 手元の一時フォルダへ書かせ、接続先のそのパスへ書き戻す
//  - upload_file の `filePath`: 接続先のファイルを読み、手元の一時ファイルにして渡す（ページが後から読むので
//    すぐには消さず、一定時間後に消す）。CDP ゲートウェイは接続先のペインの `DOM.setFileInputFiles` を断るので
//    （paradisCdpRemotePolicy.ts）、この呼び出しの間だけ、写した一時ファイルに限って通す（permitsFileInput）
//  - save_page_as_pdf / download_by_click: 手元のダウンロードフォルダに保存したものを、接続先のホームの `.para-code/browser-files` へ写す
//
// 一時ファイルは内蔵 chrome-devtools-mcp の一時フォルダ（子プロセスの roots。0700）の下に作る。

import { promises as fs } from 'fs';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { basename, extname, join } from '../../../../base/common/path.js';
import { ParadisMcpOwningWindowResult, paradisMcpToolError as toolError } from '../common/paradisMcpToolProvider.js';
import {
	ParadisRemoteFileCheckResult,
	ParadisRemoteFileFailure,
	ParadisRemoteFileWriteResult,
	PARADIS_REMOTE_FILE_CHECK_WRITE_METHOD,
	PARADIS_REMOTE_FILE_MAX_BYTES,
	PARADIS_REMOTE_FILE_MAX_BYTES_LABEL,
	PARADIS_REMOTE_FILE_USER_FOLDER,
	PARADIS_REMOTE_FILE_READ_METHOD,
	PARADIS_REMOTE_FILE_WRITE_METHOD,
	PARADIS_REMOTE_FILE_WRITE_TEMPORARY_METHOD,
	IParadisRemoteFileFolders,
	paradisDecodeRemoteFileReadResult,
	paradisIsAcceptableRemoteFilePath,
	paradisReplaceRemoteFileExtension,
} from '../common/paradisRemoteFileBridge.js';
import { PARADIS_READ_DOWNLOAD_OWN_TOOLS_NOTE } from './paradisBrowserQueryTools.js';
import { PARADIS_DEVTOOLS_LOCAL_PATH_ARGUMENTS, paradisCaptureExistsReason } from './paradisDevtoolsPathPolicy.js';
import { ParadisFileDropStaging, paradisSanitizeFileDropName } from './paradisFileDropUpload.js';

/** upload_file の一時ファイルを残す時間。ページはファイルを選んだ後で読む（送信時など）ので、すぐには消さない。 */
const UPLOAD_STAGING_TTL_MS = 30 * 60_000;
const UPLOAD_STAGING_MAX_ENTRIES = 16;
const UPLOAD_STAGING_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** 接続先とのファイルの受け渡しが要るツールと、その向き。 */
type ParadisRemoteFileDirection = 'output' | 'input';

const REMOTE_FILE_TOOLS: ReadonlyMap<string, ParadisRemoteFileDirection> = new Map([
	['take_screenshot', 'output'],
	['take_snapshot', 'output'],
	['upload_file', 'input'],
]);

/**
 * 接続先のペインからのこの呼び出しを、ファイルの受け渡しで動かせるか。パスの引数が `filePath` だけのときに限る
 * （他のパスの引数は今までどおり断る）。
 */
export function paradisRemoteFileToolDirection(toolName: string, pathArguments: readonly string[]): ParadisRemoteFileDirection | undefined {
	const direction = REMOTE_FILE_TOOLS.get(toolName);
	return direction !== undefined && pathArguments.length === 1 && pathArguments[0] === 'filePath' ? direction : undefined;
}

/** 接続先のペインへ返す `initialize` の `instructions` に足す説明。 */
/** 接続先のペインの instructions の read_download の括弧書き（保存先は手元の機械なので、自分の道具で読めるのは写した分だけ）。 */
export const PARADIS_REMOTE_READ_DOWNLOAD_OWN_TOOLS_INSTRUCTION = `(your own tools can read only the copy in ~/${PARADIS_REMOTE_FILE_USER_FOLDER} that download_by_click and save_page_as_pdf report)`;
export const PARADIS_REMOTE_PANE_FILE_INSTRUCTIONS = 'This terminal pane runs on a remote machine (SSH, WSL, container) while the browser runs on the machine of Para Code. File paths you give to take_screenshot, take_snapshot and upload_file (`filePath`), to capture_screenshot (`saveTo`) and to preview_file (`path`) are absolute paths on YOUR machine (a leading ~/ means your home folder there): Para Code copies the file between your machine and the browser (up to ' + PARADIS_REMOTE_FILE_MAX_BYTES_LABEL + '). It writes only inside the folder of this pane\'s space or ~/' + PARADIS_REMOTE_FILE_USER_FOLDER + ' (never into /tmp or other temporary folders, nor into .git, .hg or .svn; inside ~/' + PARADIS_REMOTE_FILE_USER_FOLDER + ' it creates missing folders), and reads from those or the temporary folder of the Para Code server on your machine (its TMPDIR, which is not always /tmp; the upload_file description names it). save_page_as_pdf and download_by_click save on the Para Code machine and also copy the file to ~/' + PARADIS_REMOTE_FILE_USER_FOLDER + ' on your machine (copies older than a day are removed); the response tells you that path. Other path arguments (for example evaluate_script `filePath`, performance traces, lighthouse_audit `outputDirPath`) are not available here; omit them to get results inline.';

const REMOTE_OUTPUT_PATH_DESCRIPTION = `Absolute path on the machine this agent runs on (not the Para Code machine; a leading ~/ is your home folder there), inside the folder of this terminal pane's space or ~/${PARADIS_REMOTE_FILE_USER_FOLDER} (not /tmp, not inside .git/.hg/.svn; missing folders are created only inside ~/${PARADIS_REMOTE_FILE_USER_FOLDER}). Para Code writes the file there (up to ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}); relative paths are not accepted. An existing file is never overwritten: choose a new file name for each capture, for example by adding -2.`;
/** upload_file の `filePath` の説明。`temporaryFolder` は接続先の Para Code のサーバーの一時フォルダ（分かれば）。 */
function remoteInputPathDescription(temporaryFolder: string | undefined): string {
	return `Absolute path of a file on the machine this agent runs on (not the Para Code machine; a leading ~/ is your home folder there), inside the folder of this terminal pane's space, ~/${PARADIS_REMOTE_FILE_USER_FOLDER} or ${remoteTemporaryFolderLabel(temporaryFolder)}, up to ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}. Para Code reads it and gives it to the page; relative paths are not accepted.`;
}

/** 読み込みに使ってよい接続先の一時フォルダの書き方。分からなければ、/tmp とは限らないことだけ書く。 */
function remoteTemporaryFolderLabel(temporaryFolder: string | undefined): string {
	return temporaryFolder !== undefined
		? `${temporaryFolder} (the temporary folder of the Para Code server on your machine; other folders such as /tmp are refused unless they are inside it)`
		: 'the temporary folder of the Para Code server on your machine (its TMPDIR, which is not always /tmp)';
}
const REMOTE_UNAVAILABLE_PATH_DESCRIPTION = 'Not available to agents in a remote window (SSH, WSL, container): this path would be on the machine running Para Code. Omit it; where the tool supports it the result is returned inline.';
const REMOTE_PREVIEW_PATH_DESCRIPTION = 'Absolute path of the file on the machine this agent runs on (relative paths are rejected because this server does not share your working directory).';
/** 接続先のペインの read_download の説明の最後の文（{@link PARADIS_READ_DOWNLOAD_OWN_TOOLS_NOTE} の代わり）。 */
const REMOTE_READ_DOWNLOAD_OWN_TOOLS_NOTE = `The saved file is on the machine running Para Code, so your own tools cannot open that path; they can read only the copy in ~/${PARADIS_REMOTE_FILE_USER_FOLDER} that download_by_click and save_page_as_pdf report (up to ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}; downloads started by other clicks are not copied).`;
const REMOTE_SAVED_FILE_NOTE = ` From this terminal pane (a remote machine) the file is also copied to ~/${PARADIS_REMOTE_FILE_USER_FOLDER} on your machine (up to ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}), and the response gives that path.`;

interface IParadisDescribedTool {
	readonly name: string;
	readonly description?: string;
	readonly inputSchema?: unknown;
}

/** 入力の説明を差し替えたツールの定義（元の定義は変えない）。 */
function withPropertyDescriptions<T extends IParadisDescribedTool>(tool: T, descriptions: ReadonlyMap<string, string>): T {
	const schema = tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
	const properties = schema?.properties;
	if (properties === undefined || typeof properties !== 'object') {
		return tool;
	}
	let changed = false;
	const next: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(properties)) {
		const description = descriptions.get(key);
		if (description !== undefined && value !== null && typeof value === 'object') {
			next[key] = { ...(value as object), description };
			changed = true;
		} else {
			next[key] = value;
		}
	}
	return changed ? { ...tool, inputSchema: { ...(schema as object), properties: next } } : tool;
}

/**
 * 接続先のペインへ返すツールの一覧。パスの引数の説明を「エージェントの機械のパス」「使えない」に書き換える
 * （vendored の説明は「current working directory からの相対パス」で、手元のパスとして読まれる）。
 */
export function paradisDescribeToolsForRemotePane<T extends IParadisDescribedTool>(tools: readonly T[], folders?: IParadisRemoteFileFolders): T[] {
	return tools.map(tool => {
		const direction = REMOTE_FILE_TOOLS.get(tool.name);
		if (direction !== undefined) {
			return withPropertyDescriptions(tool, new Map([['filePath', direction === 'output' ? REMOTE_OUTPUT_PATH_DESCRIPTION : remoteInputPathDescription(folders?.temporaryFolder)]]));
		}
		const pathArguments = PARADIS_DEVTOOLS_LOCAL_PATH_ARGUMENTS.get(tool.name);
		if (pathArguments !== undefined) {
			return withPropertyDescriptions(tool, new Map(pathArguments.map(name => [name, REMOTE_UNAVAILABLE_PATH_DESCRIPTION])));
		}
		if (tool.name === 'capture_screenshot') {
			return withPropertyDescriptions(tool, new Map([['saveTo', REMOTE_OUTPUT_PATH_DESCRIPTION]]));
		}
		if (tool.name === 'read_download') {
			const described = withPropertyDescriptions(tool, new Map([['path', 'The path that download_by_click or save_page_as_pdf returned for the machine running Para Code (not the copy on your machine). Para Code reads it there.']]));
			// 保存先は手元の機械なので、接続先のエージェントの道具では読めない（読めるのは接続先へ写した分だけ）
			return typeof described.description === 'string' ? { ...described, description: described.description.replace(PARADIS_READ_DOWNLOAD_OWN_TOOLS_NOTE, REMOTE_READ_DOWNLOAD_OWN_TOOLS_NOTE) } : described;
		}
		if (tool.name === 'preview_file') {
			return withPropertyDescriptions(tool, new Map([['path', REMOTE_PREVIEW_PATH_DESCRIPTION]]));
		}
		if ((tool.name === 'save_page_as_pdf' || tool.name === 'download_by_click') && typeof tool.description === 'string') {
			return { ...tool, description: `${tool.description}${REMOTE_SAVED_FILE_NOTE}` };
		}
		return tool;
	});
}

/** ツールの結果の本文にある `from` を `to` へ置き換える（手元の一時ファイルのパスを接続先のパスに見せる）。 */
export function paradisReplacePathInToolResult(result: unknown, from: string, to: string): unknown {
	const content = (result as { content?: unknown } | undefined)?.content;
	if (!Array.isArray(content) || from.length === 0) {
		return result;
	}
	return {
		...(result as object),
		content: content.map(part => {
			const text = (part as { type?: unknown; text?: unknown })?.text;
			return (part as { type?: unknown })?.type === 'text' && typeof text === 'string' && text.includes(from)
				? { ...(part as object), text: text.split(from).join(to) }
				: part;
		}),
	};
}

/** ツールの結果の本文に1行足す。 */
function appendText(result: unknown, line: string): unknown {
	const content = (result as { content?: unknown } | undefined)?.content;
	return Array.isArray(content) ? { ...(result as object), content: [...content, { type: 'text', text: line }] } : result;
}

/** renderer が返した理由を、エージェントが次に何をすればよいか分かる英文にする。 */
/**
 * @param temporaryFolder 読む側で断ったときに renderer が添えた、読んでよい接続先の一時フォルダ。
 */
export function paradisRemoteFileFailureMessage(reason: ParadisRemoteFileFailure | undefined, path: string, temporaryFolder?: string): string {
	switch (reason) {
		case 'invalidPath':
			return `${path} is not usable: give an absolute path on the machine this agent runs on with "/" separators, or one that starts with ~/ for your home folder there (relative paths are not accepted because Para Code cannot see your working directory), without ".." segments or backslashes.`;
		case 'outsideAllowedFolders':
			return `${path} is outside the folders Para Code may use for this terminal pane on your machine. Write inside the folder of this pane's space or ~/${PARADIS_REMOTE_FILE_USER_FOLDER} (for example ~/${PARADIS_REMOTE_FILE_USER_FOLDER}/shot.png); Para Code never writes to /tmp or other temporary folders from a remote window. Files to read may also be in ${remoteTemporaryFolderLabel(temporaryFolder)}.`;
		case 'versionControlFolder':
			return `${path} is inside a .git, .hg or .svn folder (directly or through a symbolic link), which Para Code never reads or writes for the browser tools. Choose another path.`;
		case 'parentMissing':
			return `The folder of ${path} does not exist on your machine, and Para Code creates missing folders only inside ~/${PARADIS_REMOTE_FILE_USER_FOLDER}. Choose a path in a folder that already exists, or one inside ~/${PARADIS_REMOTE_FILE_USER_FOLDER}.`;
		case 'notAFile':
			return `${path} exists but is not a regular file.`;
		case 'alreadyExists':
			return paradisCaptureExistsReason(path);
		case 'paneUnresolved':
			return 'PARA_BROWSER_RETRYABLE: Para Code is still restoring this terminal pane, so it cannot tell which folders it may use. Retry in a few seconds.';
		case 'notFound':
			return `${path} does not exist on the machine this agent runs on.`;
		case 'isDirectory':
			return `${path} is a folder, not a file.`;
		case 'tooLarge':
			return `${path} is larger than ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}, the most Para Code transfers between your machine and the browser in one call.`;
		case 'noTemporaryFolder':
			return `PARA_BROWSER_RETRYABLE: Para Code could not prepare ~/${PARADIS_REMOTE_FILE_USER_FOLDER} on your machine yet (the remote connection may still be starting). Retry in a few seconds.`;
		case 'ioFailed':
		case undefined:
			return `Para Code could not read or write ${path} on your machine (permissions, or the remote connection was interrupted).`;
	}
}

/** shared process の機能のうち、受け渡しに使うもの。 */
export interface IParadisRemoteFileTransferHost {
	/** 呼び出し元ペインを所有するウィンドウの {@link PARADIS_AGENT_PREVIEW_CHANNEL} を呼ぶ。 */
	callWindow<T>(method: string, args: unknown[]): Promise<ParadisMcpOwningWindowResult<T>>;
	/**
	 * 接続先の受け渡し用フォルダを本人だけが読めるようにする（SSH の接続先で `chmod 700`）。できない接続先
	 * （WSL・コンテナ等）では無い。失敗しても受け渡しは止めない。
	 */
	restrictFolder?(remoteFolder: string): Promise<unknown>;
	/**
	 * 呼び出し元のペインのトークン。upload_file の間、このペインの CDP 接続にだけ、写した一時ファイルの
	 * `DOM.setFileInputFiles` を許す（{@link ParadisRemoteFileTransfer.permitsFileInput}）。
	 */
	readonly paneToken?: string;
}

/** renderer が「受け渡し用フォルダの中に書いた」と返したときだけ、そのフォルダを本人だけのものにする（失敗は無視）。 */
async function restrictUserFolder(host: IParadisRemoteFileTransferHost, written: { readonly userFolder?: string }): Promise<void> {
	if (host.restrictFolder !== undefined && written.userFolder !== undefined) {
		await host.restrictFolder(written.userFolder).catch(() => undefined);
	}
}

export class ParadisRemoteFileTransfer {

	private readonly uploadStaging: ParadisFileDropStaging;
	/** upload_file の呼び出し中の一時ファイル → 呼び出し元のペインのトークン。 */
	private readonly inputsInFlight = new Map<string, string>();

	constructor(
		/** 内蔵 chrome-devtools-mcp の一時フォルダ（子プロセスの roots）。作れなければ undefined。 */
		private readonly temporaryDirectory: () => string | undefined,
		private readonly maxBytes: number = PARADIS_REMOTE_FILE_MAX_BYTES,
	) {
		this.uploadStaging = new ParadisFileDropStaging(UPLOAD_STAGING_TTL_MS, UPLOAD_STAGING_MAX_ENTRIES, UPLOAD_STAGING_MAX_TOTAL_BYTES, temporaryDirectory);
	}

	dispose(): void {
		this.uploadStaging.dispose();
	}

	/**
	 * 接続先のパスを手元の一時ファイルに差し替えてツールを動かす。
	 * `callTool` は差し替えた引数でツールを呼ぶ（スクリーンショットの取り出し口の案内は付けないこと）。
	 */
	async callTool(
		toolName: string,
		direction: ParadisRemoteFileDirection,
		args: Record<string, unknown>,
		host: IParadisRemoteFileTransferHost,
		callTool: (args: Record<string, unknown>) => Promise<unknown>,
	): Promise<unknown> {
		const requested = args.filePath;
		const shown = typeof requested === 'string' ? requested : String(requested);
		// 先頭の ~/ は renderer が接続先のホームへ展開する
		if (!paradisIsAcceptableRemoteFilePath(requested)) {
			return toolError(`${toolName} was not run: ${paradisRemoteFileFailureMessage('invalidPath', shown)}`);
		}
		return direction === 'output'
			? this.output(toolName, requested, args, host, callTool)
			: this.input(toolName, requested, args, host, callTool);
	}

	private async output(toolName: string, remotePath: string, args: Record<string, unknown>, host: IParadisRemoteFileTransferHost, callTool: (args: Record<string, unknown>) => Promise<unknown>): Promise<unknown> {
		// 撮ってから断るより先に断る（書けない場所なら重い処理をしない）
		const check = await host.callWindow<ParadisRemoteFileCheckResult>(PARADIS_REMOTE_FILE_CHECK_WRITE_METHOD, [remotePath]);
		if (!check.ok) {
			return toolError(`${toolName} was not run: ${check.error}`);
		}
		if (!check.value.ok) {
			return toolError(`${toolName} was not run: ${paradisRemoteFileFailureMessage(check.value.reason, remotePath)}`);
		}
		const parent = this.temporaryDirectory();
		if (parent === undefined) {
			return toolError(`${toolName} was not run: Para Code could not prepare a temporary folder for the file. Retry, or call ${toolName} without \`filePath\`.`);
		}
		let folder: string;
		try {
			folder = await fs.mkdtemp(join(parent, 'remote-output-'));
		} catch {
			return toolError(`${toolName} was not run: Para Code could not prepare a temporary folder for the file. Retry, or call ${toolName} without \`filePath\`.`);
		}
		try {
			// vendored は拡張子を形式に合わせて付け替える（ensureExtension）。接続先へも同じ名前で書く
			const localPath = join(folder, `output${extname(remotePath.replace(/\\/g, '/'))}`);
			const result = await callTool({ ...args, filePath: localPath });
			const saved = await this.findSavedFile(folder);
			const finalRemotePath = saved === undefined ? remotePath : paradisReplaceRemoteFileExtension(remotePath, extname(saved));
			const rewritten = saved === undefined
				? paradisReplacePathInToolResult(result, localPath, remotePath)
				: paradisReplacePathInToolResult(result, saved, finalRemotePath);
			if ((result as { isError?: unknown } | undefined)?.isError === true || saved === undefined) {
				return rewritten;
			}
			let data: Buffer;
			try {
				const stat = await fs.stat(saved);
				if (stat.size > this.maxBytes) {
					return toolError(`${toolName} ran, but ${paradisRemoteFileFailureMessage('tooLarge', finalRemotePath)} Call it without \`filePath\` to get the result inline.`);
				}
				data = await fs.readFile(saved);
			} catch {
				return toolError(`${toolName} ran, but Para Code could not read the result it saved, so nothing was written to your machine. Retry, or call ${toolName} without \`filePath\`.`);
			}
			// 撮る系のツール（take_screenshot・take_snapshot・capture_screenshot）の保存は、既にあるものを上書きしない（q.html Q413）
			const written = await host.callWindow<ParadisRemoteFileWriteResult>(PARADIS_REMOTE_FILE_WRITE_METHOD, [finalRemotePath, VSBuffer.wrap(data), true]);
			if (!written.ok) {
				return toolError(`${toolName} ran, but the file could not be written to your machine: ${written.error}`);
			}
			if (!written.value.ok) {
				return toolError(`${toolName} ran, but the file could not be written to your machine: ${paradisRemoteFileFailureMessage(written.value.reason, finalRemotePath)}`);
			}
			await restrictUserFolder(host, written.value);
			// ~/ で渡されたときは、展開した後のパスを伝える
			return appendText(rewritten, `The file was written to ${written.value.path} on the machine this agent runs on (Para Code copied it there from the browser).`);
		} finally {
			await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async input(toolName: string, remotePath: string, args: Record<string, unknown>, host: IParadisRemoteFileTransferHost, callTool: (args: Record<string, unknown>) => Promise<unknown>): Promise<unknown> {
		const read = await host.callWindow<unknown>(PARADIS_REMOTE_FILE_READ_METHOD, [remotePath, this.maxBytes]);
		if (!read.ok) {
			return toolError(`${toolName} was not run: ${read.error}`);
		}
		const value = paradisDecodeRemoteFileReadResult(read.value);
		if (value === undefined) {
			return toolError(`${toolName} was not run: ${paradisRemoteFileFailureMessage('ioFailed', remotePath)}`);
		}
		if (!value.ok) {
			return toolError(`${toolName} was not run: ${paradisRemoteFileFailureMessage(value.reason, remotePath, value.temporaryFolder)}`);
		}
		const bytes = Buffer.from(value.data.buffer, value.data.byteOffset, value.data.byteLength);
		const name = paradisSanitizeFileDropName(value.name) ?? paradisSanitizeFileDropName(basename(remotePath.replace(/\\/g, '/'))) ?? 'upload';
		let localPath: string;
		try {
			localPath = await this.uploadStaging.stage(bytes, name);
		} catch {
			return toolError(`${toolName} was not run: Para Code could not prepare a temporary copy of ${remotePath}. Retry.`);
		}
		if (host.paneToken !== undefined) {
			this.inputsInFlight.set(localPath, host.paneToken);
		}
		try {
			const result = await callTool({ ...args, filePath: localPath });
			return paradisReplacePathInToolResult(result, localPath, remotePath);
		} finally {
			this.inputsInFlight.delete(localPath);
		}
	}

	/**
	 * このペインの CDP 接続からの `DOM.setFileInputFiles` の `files` が、どれも今このペインの upload_file が写している
	 * 一時ファイルか（中身は接続先から来たもので、手元の他のファイルには触れない）。
	 */
	permitsFileInput(paneToken: string, files: unknown): boolean {
		return Array.isArray(files) && files.length > 0 && files.every(file => typeof file === 'string' && this.inputsInFlight.get(file) === paneToken);
	}

	/**
	 * 手元に保存したファイル（PDF・ダウンロード）を、接続先のホームの受け渡し用フォルダへ写す。写したパス、または
	 * 写せなかった理由の英文を返す。手元のファイルはそのまま残す（ユーザーのダウンロード一覧に載っている）。
	 */
	async deliverToRemoteTemporaryFolder(localPath: string, host: IParadisRemoteFileTransferHost): Promise<{ readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string }> {
		const name = paradisSanitizeFileDropName(basename(localPath)) ?? 'download';
		let stat;
		try {
			stat = await fs.stat(localPath);
		} catch {
			return { ok: false, message: 'the saved file could not be read on the machine running Para Code' };
		}
		if (!stat.isFile()) {
			return { ok: false, message: 'the saved path is not a file' };
		}
		if (stat.size > this.maxBytes) {
			return { ok: false, message: `it is larger than ${PARADIS_REMOTE_FILE_MAX_BYTES_LABEL}, the most Para Code copies to your machine in one call` };
		}
		let data: Buffer;
		try {
			data = await fs.readFile(localPath);
		} catch {
			return { ok: false, message: 'the saved file could not be read on the machine running Para Code' };
		}
		const written = await host.callWindow<ParadisRemoteFileWriteResult>(PARADIS_REMOTE_FILE_WRITE_TEMPORARY_METHOD, [name, VSBuffer.wrap(data)]);
		if (!written.ok) {
			return { ok: false, message: written.error };
		}
		if (!written.value.ok) {
			return { ok: false, message: paradisRemoteFileFailureMessage(written.value.reason, name) };
		}
		await restrictUserFolder(host, written.value);
		return { ok: true, path: written.value.path };
	}

	/** 一時フォルダに出来たファイル（vendored が拡張子を付け替えた名前）を探す。 */
	private async findSavedFile(folder: string): Promise<string | undefined> {
		const names = await fs.readdir(folder).catch(() => [] as string[]);
		const name = names.find(candidate => candidate.startsWith('output'));
		return name === undefined ? undefined : join(folder, name);
	}
}
