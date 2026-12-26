/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// take_screenshot がファイルに保存したとき、そのファイルを別の機械から取りに来られるようにする。
//
// なぜ要るか: MCP サーバーは手元の shared process に居る。SSH で繋いだ先で動くエージェントが
// `filePath` を渡すと、そのパスは**手元の**パスとして解釈され、画像は接続先から見えない場所へ
// 落ちる。エージェントは自分の機械に画像が出来たつもりで PR に添付しようとして失敗する。
//
// 画像を「見る」だけなら今も困らない（2MB 未満は応答に直接載るので接続先まで届く）。ここで
// 埋めるのは「接続先にファイルとして残す」経路だけ。
//
// 仕組み: 保存したファイルに使い捨ての id を振って覚えておき、ゲートウェイに取り出し口を1つ
// 生やす。接続先から手元へは既に戻り経路（ssh -R）が張ってあるので、接続先で curl するだけで
// 同じ番号に届く。新しいトンネルも renderer の関与も要らない。
//
// 安全側の作り:
//  - 取り出せるのは**道具が実際に書き出したファイルだけ**（要求側はパスを指定できない。id は乱数）。保存先は
//    道具が結果の `_meta` で知らせたパス（paradisTakeSavedFile）だけを登録する
//  - シンボリックリンクを解いた実体が、内蔵 chrome-devtools-mcp の一時フォルダの中にあるものに限る
//    （登録するときと、取り出すとき）
//  - 撮ったペインと同じトークンでなければ渡さない
//  - 件数と保持時間に上限を置く

import { promises as fs } from 'fs';
import { isAbsolute, relative, sep } from '../../../../base/common/path.js';

/** 取り出し口のパス。ゲートウェイの他のエンドポイントと同じ接頭辞に揃える。 */
export const PARADIS_SCREENSHOT_FETCH_PATH = '/paradis-mcp/screenshot';

/**
 * 内蔵 chrome-devtools-mcp の take_screenshot が、実際に書き出したファイルのパスを載せる、結果の `_meta` の欄
 * （`media/chrome-devtools-mcp/build/src/ToolHandler.js` の PARA-PATCH）。エージェントへ返す前に外す。
 */
export const PARADIS_SAVED_FILE_META_KEY = 'paraCode/savedFile';

/** 覚えておく件数の上限。古いものから捨てる。 */
const MAX_ENTRIES = 32;

/** 保存から取り出しまでの猶予。撮ってすぐ取りに来る想定なので短くてよい。 */
const ENTRY_TTL_MS = 30 * 60_000;

/** 配る1ファイルの上限。フルページの巨大な画像で shared process を膨らませない。 */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

const EXTENSION_CONTENT_TYPES = new Map<string, string>([
	['.png', 'image/png'],
	['.jpeg', 'image/jpeg'],
	['.jpg', 'image/jpeg'],
	['.webp', 'image/webp'],
]);

interface IHandoffEntry {
	readonly token: string;
	readonly path: string;
	readonly at: number;
}

/**
 * 結果の `_meta` から、道具が書き出したファイルのパスを取り出し、その欄を外した結果と一緒に返す。
 *
 * 結果の文章の書き方には頼らない。失敗した呼び出しの結果からは受け取らない。
 */
export function paradisTakeSavedFile(result: unknown): { readonly result: unknown; readonly savedFile: string | undefined } {
	const record = result as { _meta?: unknown; isError?: unknown } | undefined;
	const meta = record?._meta;
	if (typeof meta !== 'object' || meta === null || !Object.hasOwn(meta, PARADIS_SAVED_FILE_META_KEY)) {
		return { result, savedFile: undefined };
	}
	const { [PARADIS_SAVED_FILE_META_KEY]: savedFile, ...others } = meta as Record<string, unknown>;
	const stripped = { ...(result as Record<string, unknown>), _meta: others };
	if (Object.keys(others).length === 0) {
		delete (stripped as { _meta?: unknown })._meta;
	}
	return {
		result: stripped,
		savedFile: record?.isError !== true && typeof savedFile === 'string' && savedFile.length > 0 ? savedFile : undefined,
	};
}

/**
 * 受け渡してよいファイルなら、シンボリックリンクを解いたパスを返す。よいのは、実体が `temporaryFolder`（内蔵
 * chrome-devtools-mcp の一時フォルダ）の中にある普通のファイルだけ。
 */
export async function paradisResolveHandoffFile(path: string, temporaryFolder: string | undefined): Promise<string | undefined> {
	if (temporaryFolder === undefined) {
		return undefined;
	}
	try {
		// 一時フォルダ自身もリンクの先にあることがある（macOS の /var など）ので、両方を解いてから比べる
		const [realPath, realFolder] = await Promise.all([fs.realpath(path), fs.realpath(temporaryFolder)]);
		const inside = relative(realFolder, realPath);
		if (inside.length === 0 || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
			return undefined;
		}
		return (await fs.stat(realPath)).isFile() ? realPath : undefined;
	} catch {
		return undefined;
	}
}

/**
 * 撮った結果の保存先。`none` は保存していない、`offerable` は一時フォルダの中（取り出し口を付けられる）、
 * `elsewhere` はそれ以外の場所（手元のペインが `filePath` で指定した場所など）。
 */
export type ParadisScreenshotSaveState = 'none' | 'offerable' | 'elsewhere';

/**
 * 「この機械では別の場所にある」ことと、取りに来る方法を応答へ書き足す。
 *
 * 手元のペインから呼ばれたときは元のパスがそのまま使えるので余計な情報になるが、呼び出し元が
 * どの機械に居るかは MCP の要求からは分からない。数行足すだけの害と、SSH 接続時に画像を
 * 取り出せない害とを比べて、常に添える方を選んでいる。
 *
 * ポート番号は手元のぶんしか書かない。接続先で開いている番号は `ssh -R` が空きから選ぶので
 * 手元とは一致せず、書いても必ず古くなる（以前は接続先でも同じ固定番号を開いていたので
 * たまたま一致していた）。接続先には、その場でポートファイルを読ませる。
 *
 * `requestedFilePath` が true（呼び出し側が `filePath` を渡した）の間は、保存が成功したか
 * どうかに関わらずこの案内を必ず付ける。失敗時（`entries` が空）も「この書き込みはどのマシン/
 * プロセスで試みられたか」を明示する。これが無いと、SSH 越しのエージェントは自分の機械に
 * 書けなかった理由が分からないまま、存在しないローカルパスを触りにいってしまう。
 *
 * `requestedFilePath` が false でも、何かが保存されていれば（`saved`）案内を付ける。vendored
 * `take_screenshot` は `filePath` 未指定でも画像が2,000,000バイト以上なら自動的に一時ファイルへ
 * 逃がすため、フルページ撮影など2MB超のケースでは `filePath` を渡していなくても回収案内が必要になる。
 *
 * `saved` と `entries` を分けているのはゲートウェイのHTTPサーバーがまだ起動していない
 * （ポート未確定）場合があるため。この場合は保存できていても取り出し口を登録できず `entries` は
 * 空になるが、それは「保存先が分からなかった」わけではないので、別のメッセージにする。
 */
export function paradisAppendScreenshotFetchHint(result: unknown, entries: readonly IParadisScreenshotFetchTarget[], requestedFilePath: boolean, saved: ParadisScreenshotSaveState): unknown {
	const content = (result as { content?: unknown })?.content;
	if ((!requestedFilePath && saved === 'none') || !Array.isArray(content)) {
		return result;
	}
	const isError = (result as { isError?: unknown })?.isError === true;
	const lines: string[] = [];
	if (entries.length > 0) {
		lines.push(
			// filePath指定・2MB超の自動保存のどちらでも起こりうるため、原因を決め打ちしない表現にする。
			'The screenshot was written to a file on the machine and inside the shared-process (backend) of Para Code — either because `filePath` was given, or automatically because the image was larger than 2MB. This is never the machine or process this MCP client/agent CLI runs in.',
			'If that path does not exist for you (for example when Para Code is connected to this host over SSH), download it instead.',
			'',
			'On the machine running Para Code:',
			...entries.map(entry => `  curl -fsS -H "Authorization: Bearer $PARA_CODE_TERMINAL_PANE_ID" http://127.0.0.1:${entry.localPort}${PARADIS_SCREENSHOT_FETCH_PATH}/${entry.id} -o <local-name>`),
			'',
			// 接続先で開くポートは ssh に選ばせた番号で、手元の番号とは一致しない。番号を焼き込むと
			// 必ず古くなるので、その場で読ませる (このファイルの場所は接続先の hooks が持っている)。
			'Over SSH the port is different — the return tunnel picks a free one. Read it from the port file first:',
			`  PORT=$(sed -n 's/.*"port":[[:space:]]*\\([0-9]*\\).*/\\1/p' "$PARA_CODE_MCP_PORT_FILE")`,
			...entries.map(entry => `  curl -fsS -H "Authorization: Bearer $PARA_CODE_TERMINAL_PANE_ID" "http://127.0.0.1:$PORT${PARADIS_SCREENSHOT_FETCH_PATH}/${entry.id}" -o <local-name>`),
		);
	} else if (saved === 'elsewhere') {
		// 接続先のペインの `filePath` は別の経路（paradisRemoteFileTransfer.ts）で写すので、`filePath` 付きでここへ
		// 来るのは手元のペインだけ。そのパスをそのまま開ける。
		lines.push(requestedFilePath
			? 'The screenshot was written to that path on the machine running Para Code, which is also the machine of this terminal pane. Open it there; no download link is needed.'
			: 'The screenshot was written to a file on the machine running Para Code, but outside the temporary folder that Para Code offers files from, so there is no download link. Call take_screenshot again with `filePath` to choose where to save it.');
	} else if (saved === 'offerable') {
		// 保存はできたが、取り出し口を登録できるだけの状態（ポート確定）ではなかった。
		// 「保存先が分からなかった」と混同させない。
		lines.push(
			'The screenshot was written to a file on the machine and inside the shared-process (backend) of Para Code — either because `filePath` was given, or automatically because the image was larger than 2MB. This is never the machine or process this MCP client/agent CLI runs in.',
			'A download link could not be prepared this time because the local MCP gateway was not ready yet. If you are on a different machine than Para Code (for example connected over SSH) and need this file, retry the tool call once Para Code has finished starting up.',
		);
	} else if (isError) {
		// ここに来るのは requestedFilePath===true のときだけ（そうでなければ上のガードで既に return
		// している）。`filePath` を渡したのに何も保存されず失敗した経路。
		lines.push('`filePath` is always resolved on the machine and inside the shared-process (backend) of Para Code — never on the machine or process this MCP client/agent CLI runs in.');
		lines.push(
			'The write above failed (see the error), so no file exists to download. Double-check that `filePath` is valid and writable from the machine running Para Code (not from where this agent is running), then retry.',
		);
	} else {
		// ここに来るのも requestedFilePath===true のときだけ。成功したはずなのに
		// 保存先の知らせが無かった予防線 (更新した chrome-devtools-mcp へ PARA-PATCH を当て
		// 忘れた等)。無言で情報が欠けるより、その旨を明示する方が事故が少ない。
		lines.push('`filePath` is always resolved on the machine and inside the shared-process (backend) of Para Code — never on the machine or process this MCP client/agent CLI runs in.');
		lines.push(
			'The tool did not report which file it saved, so a download link could not be prepared. If a file was in fact written, look for its path on the machine running Para Code.',
		);
	}
	return { ...(result as object), content: [...content, { type: 'text', text: lines.join('\n') }] };
}

/** 取り出し口1件分。番号は手元のぶんだけを持ち、接続先の番号は案内側で読ませる。 */
export interface IParadisScreenshotFetchTarget {
	readonly id: string;
	/** 手元 (Para Code が動いている機械) の MCP ポート。 */
	readonly localPort: number;
}

/**
 * 保存したスクリーンショットの受け渡し台帳（shared process 側）。
 */
export class ParadisScreenshotHandoff {

	private readonly entries = new Map<string, IHandoffEntry>();

	constructor(private readonly newId: () => string) { }

	/** 保存先を覚え、取り出し用の id を返す。 */
	register(token: string, path: string): string {
		this.sweep();
		const id = this.newId();
		this.entries.set(id, { token, path, at: Date.now() });
		while (this.entries.size > MAX_ENTRIES) {
			const oldest = this.entries.keys().next();
			if (oldest.done === true) {
				break;
			}
			this.entries.delete(oldest.value);
		}
		return id;
	}

	/** 撮ったペインと同じトークンのときだけ、保存先を返す。 */
	resolve(token: string, id: string): string | undefined {
		this.sweep();
		const entry = this.entries.get(id);
		return entry !== undefined && entry.token === token ? entry.path : undefined;
	}

	/** テスト・診断用。 */
	get size(): number {
		return this.entries.size;
	}

	private sweep(): void {
		const now = Date.now();
		for (const [id, entry] of [...this.entries]) {
			if (now - entry.at > ENTRY_TTL_MS) {
				this.entries.delete(id);
			}
		}
	}
}

/** 取り出し口へ来た URL から id を取り出す。余計なパスが付いていたら受け付けない。 */
export function paradisScreenshotIdFromUrl(url: string | undefined): string | undefined {
	if (url === undefined) {
		return undefined;
	}
	const path = url.split('?')[0];
	if (!path.startsWith(`${PARADIS_SCREENSHOT_FETCH_PATH}/`)) {
		return undefined;
	}
	const id = path.slice(PARADIS_SCREENSHOT_FETCH_PATH.length + 1);
	return /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : undefined;
}

/** 拡張子から Content-Type を決める。分からないものは素のバイト列として返す。 */
export function paradisScreenshotContentType(path: string): string {
	const dot = path.lastIndexOf('.');
	const extension = dot < 0 ? '' : path.slice(dot).toLowerCase();
	return EXTENSION_CONTENT_TYPES.get(extension) ?? 'application/octet-stream';
}

/** 登録済みの保存先を読む。大きすぎるもの・消えているもの・一時フォルダの外にあるものは渡さない。 */
export async function paradisReadScreenshotFile(path: string, temporaryFolder: string | undefined, signal?: AbortSignal): Promise<Buffer | undefined> {
	const realPath = await paradisResolveHandoffFile(path, temporaryFolder);
	const stat = realPath === undefined ? undefined : await fs.stat(realPath).catch(() => undefined);
	if (realPath === undefined || stat === undefined || stat.size > MAX_FILE_BYTES) {
		return undefined;
	}
	// クライアント切断時は signal 経由で読み込みを中断させる（呼び出し側の枠管理が解放を待つ）。
	return fs.readFile(realPath, { signal }).catch(() => undefined);
}
