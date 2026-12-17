/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 落ちたときの minidump を、この端末のユーザーデータの中にだけ控えるときの決まり（ファイル操作をしない部分）。
// Sentry は送った dump を手元の Crashpad のフォルダから消すので、控えが無いと中身を後から見られない。
// 控えは網に出さない。消すかどうかは件数と大きさの上限だけで決める。

/** ユーザーデータの中の控えのフォルダの名前。 */
export const PARADIS_LOCAL_MINIDUMP_FOLDER = 'paradis-crash-dumps';

/** 控える件数の上限。新しいものから残す。 */
export const PARADIS_LOCAL_MINIDUMP_MAX_COUNT = 3;

/** 1 件の大きさの上限。これより大きい dump は控えない。 */
export const PARADIS_LOCAL_MINIDUMP_MAX_FILE_BYTES = 64 * 1024 * 1024;

/** 控え全体の大きさの上限。 */
export const PARADIS_LOCAL_MINIDUMP_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

/** 控えを残す期間（`@sentry/electron` が古い dump を送らずに捨てる 30 日に合わせる）。 */
export const PARADIS_LOCAL_MINIDUMP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * クラッシュレポートを送らない設定のとき、Crashpad に書かせる場所（控えのフォルダの中）。Crashpad の既定の場所は
 * Sentry が次の起動で読んで送るので、送らない設定の間に取った dump はそこへ置かない。
 */
export const PARADIS_LOCAL_CRASHPAD_SUBFOLDER = 'crashpad';

export interface IParadisLocalMinidumpFile {
	readonly name: string;
	readonly size: number;
	readonly mtimeMs: number;
}

/**
 * 控えのフォルダの中身から、上限を超えた分（古いもの・期限を過ぎたもの）の名前を返す。
 * `.dmp` 以外のファイルには触れない。新しさは mtime（落ちた時刻を写してある）で決める。
 */
export function paradisMinidumpsToPrune(files: readonly IParadisLocalMinidumpFile[], nowMs: number, maxCount = PARADIS_LOCAL_MINIDUMP_MAX_COUNT, maxTotalBytes = PARADIS_LOCAL_MINIDUMP_MAX_TOTAL_BYTES): string[] {
	const dumps = files.filter(file => file.name.endsWith('.dmp')).sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
	const prune: string[] = [];
	let kept = 0;
	let total = 0;
	for (const dump of dumps) {
		const fresh = nowMs - dump.mtimeMs <= PARADIS_LOCAL_MINIDUMP_MAX_AGE_MS;
		if (fresh && kept < maxCount && total + dump.size <= maxTotalBytes) {
			kept++;
			total += dump.size;
		} else {
			prune.push(dump.name);
		}
	}
	return prune;
}

/**
 * 控えのファイル名。時刻を先頭に付けて並べやすくし、元の名前はファイル名に使える文字だけにする。
 */
export function paradisLocalMinidumpName(now: Date, original: string | undefined): string {
	const stamp = now.toISOString().replace(/[:.]/g, '-');
	const base = (original ?? 'minidump').replace(/\.dmp$/i, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'minidump';
	return `${stamp}-${base}.dmp`;
}

/** Sentry の捕捉の hint にある minidump の添付（`@sentry/electron` が付ける `event.minidump`）。 */
export function paradisMinidumpAttachment(hint: { readonly attachments?: readonly { readonly attachmentType?: string; readonly filename?: string; readonly data?: unknown }[] } | undefined): { readonly filename: string | undefined; readonly data: Uint8Array } | undefined {
	for (const attachment of hint?.attachments ?? []) {
		if (attachment.attachmentType === 'event.minidump' && attachment.data instanceof Uint8Array) {
			return { filename: attachment.filename, data: attachment.data };
		}
	}
	return undefined;
}
