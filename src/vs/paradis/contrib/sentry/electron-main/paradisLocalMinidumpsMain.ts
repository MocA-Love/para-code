/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 落ちたときの minidump を `<ユーザーデータ>/paradis-crash-dumps/` に控える（網には出さない）。
// - Sentry が動いているとき: 送る前の beforeSend で、hint の添付（dump の中身）を書く。Sentry は送った後で
//   Crashpad のフォルダから消すので、ここで書かないと手元に残らない
// - Sentry を起こさないとき（クラッシュレポートを切っている・テレメトリがオフ・自分で作ったビルド）: Crashpad を
//   送らない設定で起動し、次の起動で Crashpad のフォルダにある dump を控えへ移す
// 件数と大きさの上限は ../common/paradisLocalMinidumps.ts。

import { app, crashReporter } from 'electron';
import { promises as fsPromises } from 'fs';
import { join } from '../../../../base/common/path.js';
import { IParadisLocalMinidumpFile, PARADIS_LOCAL_MINIDUMP_FOLDER, PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES, paradisLocalMinidumpName, paradisMinidumpAttachment, paradisMinidumpsToPrune } from '../common/paradisLocalMinidumps.js';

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
		if (stat?.isFile()) {
			files.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
		}
	}
	for (const name of paradisMinidumpsToPrune(files)) {
		await fsPromises.unlink(join(folder, name)).catch(() => undefined);
	}
}

async function writeCopy(data: Uint8Array, original: string | undefined): Promise<void> {
	if (data.byteLength === 0 || data.byteLength > PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES) {
		return;
	}
	const folder = keepFolder();
	await fsPromises.mkdir(folder, { recursive: true });
	await fsPromises.writeFile(join(folder, paradisLocalMinidumpName(new Date(), original)), data);
	await prune(folder);
}

/**
 * Sentry の beforeSend から呼ぶ。hint に minidump があれば控えに書く。送るかどうかには関わらない（待たない）。
 */
export function paradisKeepSentryMinidump(hint: Parameters<typeof paradisMinidumpAttachment>[0]): void {
	const attachment = paradisMinidumpAttachment(hint);
	if (!attachment) {
		return;
	}
	// 書き終わる前に Sentry 側が同じ配列を使い回しても困らないよう、中身を写してから渡す
	const data = attachment.data.slice();
	enqueue(() => writeCopy(data, attachment.filename));
}

/** Crashpad のフォルダの中で、dump が置かれる場所（`@sentry/electron` の minidump-loader と同じ）。 */
function crashpadDumpFolders(): string[] {
	const crashDumps = app.getPath('crashDumps');
	if (process.platform === 'win32') {
		return [join(crashDumps, 'reports')];
	}
	return process.platform === 'darwin' ? [join(crashDumps, 'completed'), join(crashDumps, 'pending')] : [join(crashDumps, 'completed')];
}

async function moveCrashpadDumps(): Promise<void> {
	for (const folder of crashpadDumpFolders()) {
		const names = await fsPromises.readdir(folder).catch(() => [] as string[]);
		for (const name of names) {
			if (!name.endsWith('.dmp')) {
				continue;
			}
			const path = join(folder, name);
			const stat = await fsPromises.stat(path).catch(() => undefined);
			if (!stat?.isFile() || Date.now() - stat.mtimeMs < NOT_MODIFIED_MS) {
				continue;
			}
			if (stat.size <= PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES) {
				await writeCopy(await fsPromises.readFile(path), name);
			}
			// 控えに移したもの（大きすぎて控えなかったものも）は Crashpad のフォルダから消し、そちらが増え続けないようにする
			await fsPromises.unlink(path).catch(() => undefined);
		}
	}
}

/**
 * Sentry を起こさないときに呼ぶ。Crashpad を送らない設定で起動し、前に落ちたときの dump を控えへ移す。
 * 送り先は空で `uploadToServer: false` なので、網には出ない。
 */
export function paradisStartLocalOnlyCrashReporter(productName: string | undefined, companyName: string): void {
	crashReporter.start({
		productName,
		companyName,
		submitURL: '',
		uploadToServer: false,
		compress: true,
		ignoreSystemCrashHandler: true,
	});
	enqueue(moveCrashpadDumps);
}
