/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 落ちたときの minidump を `<ユーザーデータ>/paradis-crash-dumps/` に控える（網には出さない）。
// - Sentry が動いているとき: 送る前の beforeSend で、hint の添付（dump の中身）を書く。Sentry は送った後で
//   Crashpad のフォルダから消すので、ここで書かないと手元に残らない
// - クラッシュレポートを送らない設定のとき（argv.json の enable-crash-reporter: false。テレメトリをオフにすると
//   書かれる）: Crashpad を送らない設定で起動し、書き込み先を控えのフォルダの中の `crashpad/` に分ける。
//   Crashpad の既定の場所は、設定を戻した後の起動で Sentry が読んで送るため。次の起動で控えへ移す
// 件数・大きさ・期間の上限は ../common/paradisLocalMinidumps.ts。

import { app, crashReporter } from 'electron';
import { promises as fsPromises } from 'fs';
import { join } from '../../../../base/common/path.js';
import { IParadisLocalMinidumpFile, PARADIS_LOCAL_CRASHPAD_SUBFOLDER, PARADIS_LOCAL_MINIDUMP_FOLDER, PARADIS_LOCAL_MINIDUMP_MAX_COUNT, PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES, paradisLocalMinidumpName, paradisMinidumpAttachment, paradisMinidumpsToPrune } from '../common/paradisLocalMinidumps.js';

/** Crashpad が書き終わったとみなすまでの時間（`@sentry/electron` の minidump-loader と同じ考え方）。 */
const NOT_MODIFIED_MS = 1000;

let queue: Promise<void> = Promise.resolve();

/** 書き込みと整理を 1 本ずつ順に流す（同時に整理して数え違えないように）。失敗はコンソールに残すだけ。 */
function enqueue(task: () => Promise<void>): void {
	queue = queue.then(task).catch(error => {
		console.error('[Para Code] Failed to keep a local copy of a crash dump.', error);
	});
}

function keepFolder(): string {
	return join(app.getPath('userData'), PARADIS_LOCAL_MINIDUMP_FOLDER);
}

async function prune(folder: string): Promise<void> {
	const files: IParadisLocalMinidumpFile[] = [];
	for (const name of await fsPromises.readdir(folder)) {
		const stat = await fsPromises.stat(join(folder, name)).catch(() => undefined);
		if (!stat?.isFile()) {
			continue;
		}
		if (name.endsWith('.partial')) {
			// 書いている途中で終了した残り。いま書いている分に触れないよう、1 分たったものだけ消す
			if (Date.now() - stat.mtimeMs > 60_000) {
				await fsPromises.unlink(join(folder, name)).catch(() => undefined);
			}
			continue;
		}
		files.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
	}
	for (const name of paradisMinidumpsToPrune(files, Date.now())) {
		await fsPromises.unlink(join(folder, name)).catch(() => undefined);
	}
}

/** 一時名で書いてから名前を付け替える。途中で止まっても書きかけの `.dmp` を残さない。 */
async function writeCopy(data: Uint8Array, original: string | undefined): Promise<void> {
	const folder = keepFolder();
	await fsPromises.mkdir(folder, { recursive: true });
	const name = paradisLocalMinidumpName(new Date(), original);
	const temporary = join(folder, `${name}.partial`);
	await fsPromises.writeFile(temporary, data);
	await fsPromises.rename(temporary, join(folder, name));
	await prune(folder);
}

/**
 * Sentry の beforeSend から呼ぶ。hint に minidump があれば控えに書く。送るかどうかには関わらない（待たない）。
 */
export function paradisKeepSentryMinidump(hint: Parameters<typeof paradisMinidumpAttachment>[0]): void {
	try {
		const attachment = paradisMinidumpAttachment(hint);
		if (!attachment || attachment.data.byteLength === 0 || attachment.data.byteLength > PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES) {
			return;
		}
		// Sentry は添付の中身を書き換えないので、写さずにそのまま渡す
		const { data, filename } = attachment;
		enqueue(() => writeCopy(data, filename));
	} catch (error) {
		console.error('[Para Code] Failed to keep a local copy of a crash dump.', error);
	}
}

function localCrashpadFolder(): string {
	return join(keepFolder(), PARADIS_LOCAL_CRASHPAD_SUBFOLDER);
}

/** Crashpad のフォルダの中で、dump が置かれる場所。 */
function crashpadDumpFolders(crashpad: string): string[] {
	// Windows は reports、それ以外は completed と pending（送らない設定では pending に残ることがある）
	return process.platform === 'win32' ? [join(crashpad, 'reports')] : [join(crashpad, 'completed'), join(crashpad, 'pending')];
}

/**
 * 控え専用の Crashpad のフォルダから、落ちた時刻の新しい順に控えへ移す。名前の付け替えで移すので、
 * 落ちた時刻（mtime）が残り、同時に起動した 2 つ目のプロセスと同じ dump を二重に控えることもない。
 */
async function moveCrashpadDumps(crashpadFolders: readonly string[]): Promise<void> {
	const found: { readonly path: string; readonly name: string; readonly size: number; readonly mtimeMs: number }[] = [];
	for (const folder of crashpadFolders.flatMap(crashpadDumpFolders)) {
		for (const name of await fsPromises.readdir(folder).catch(() => [] as string[])) {
			if (!name.endsWith('.dmp')) {
				continue;
			}
			const path = join(folder, name);
			const stat = await fsPromises.stat(path).catch(() => undefined);
			if (stat?.isFile() && Date.now() - stat.mtimeMs >= NOT_MODIFIED_MS) {
				found.push({ path, name, size: stat.size, mtimeMs: stat.mtimeMs });
			}
		}
	}
	if (found.length === 0) {
		return;
	}
	const folder = keepFolder();
	await fsPromises.mkdir(folder, { recursive: true });
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	for (const [index, dump] of found.entries()) {
		// 控えに入らない古い分と大きすぎる分は、読まずに消す（Crashpad のフォルダを増やし続けない）
		if (index >= PARADIS_LOCAL_MINIDUMP_MAX_COUNT || dump.size > PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES) {
			await fsPromises.unlink(dump.path).catch(() => undefined);
			continue;
		}
		await fsPromises.rename(dump.path, join(folder, paradisLocalMinidumpName(new Date(dump.mtimeMs), dump.name))).catch(() => undefined);
	}
	await prune(folder);
}

/**
 * クラッシュレポートを送らない設定のときに呼ぶ。Crashpad を送らない設定で、控え専用の場所へ書くように起動し、
 * 前に落ちたときの dump を控えへ移す。`uploadToServer: false` なので網には出ない。
 */
export function paradisStartLocalOnlyCrashReporter(productName: string | undefined, companyName: string): void {
	// Crashpad の既定の場所は Sentry が読む。送らない設定の間はそこへ書かせず、そこに残っている分
	// （Sentry が動いていた起動でテレメトリをオフにした後に落ちた分など）も控えへ移して、後で送られないようにする
	const sentryCrashpad = app.getPath('crashDumps');
	app.setPath('crashDumps', localCrashpadFolder());
	crashReporter.start({
		productName,
		companyName,
		// 空文字は Linux の Crashpad で動かないので、届かない仮の URL を入れる（`@sentry/electron` と同じ。送信はしない）
		submitURL: 'https://localhost.invalid/',
		uploadToServer: false,
		compress: true,
		// これまでと同じく、macOS の標準のクラッシュレポート（.ips）も出す
		ignoreSystemCrashHandler: false,
	});
	void app.whenReady().then(() => enqueue(() => moveCrashpadDumps([localCrashpadFolder(), sentryCrashpad])));
}

/**
 * Sentry が動く起動で呼ぶ。送らない設定の間に控え専用の Crashpad のフォルダへ書かれ、まだ移していない dump を
 * 控えへ移す（そのままだと件数・大きさ・期間の上限の外に残る）。Sentry はこのフォルダを読まない。
 */
export function paradisMoveLocalOnlyCrashpadDumps(): void {
	void app.whenReady().then(() => enqueue(() => moveCrashpadDumps([localCrashpadFolder()])));
}
