/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

// 別のスペースのターミナルが紛れ込んだときに、後から順番を組み立てるための記録の文言。
//
// 2026-12-16 に、再起動の後で別のスペースのエディタのターミナルが今のスペースのグループに出た。
// ログに切り替え・待避 (park)・開き直しの記録が無く、どの切り替えで紛れ込んだかを追えなかった。
// ここで作る行に入れてよいのは nonce・スペースのキー・グループの番号だけ。パス・題名・cwd は入れない
// (ログはそのまま不具合の報告に添付される)。

import { paradisTerminalIdentityNonce } from '../../mobileRelay/common/paradisTerminalPersistence.js';

/** 記録に出してよい nonce の形 (Para Code が作る UUID)。それ以外の文字列はそのまま出さない。 */
const NONCE_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nonceOf(shellIntegrationNonce: string | undefined): string {
	const nonce = paradisTerminalIdentityNonce(shellIntegrationNonce);
	if (nonce === undefined) {
		return 'no-nonce';
	}
	return NONCE_SHAPE.test(nonce) ? nonce : 'other-nonce';
}

/**
 * 切り替えで待避した 1 本。`ownerUnknown` は持ち主が分からず切り替え元へ入れたもの
 * (`ownerParkScope` の `?? previousKey`)。持ち主の分かっている別のスペースへ入れたものは `-> 先` で分かる。
 */
export function paradisParkLogEntry(shellIntegrationNonce: string | undefined, parkKey: string, sourceKey: string, ownerUnknown: boolean): string {
	const destination = parkKey === sourceKey ? 'source' : parkKey;
	return `${nonceOf(shellIntegrationNonce)} -> ${destination}${ownerUnknown ? ' (owner unknown, fell back to source)' : ''}`;
}

/** 待避から開き直したとき、置き場所の控えが使えなかった端末 (今のグループへ開いたもの) の 1 行。無ければ undefined。 */
export function paradisUnplacedReopenLogLine(stateKey: string, withoutPlacement: readonly (string | undefined)[], missingGroups: readonly { readonly nonce: string | undefined; readonly groupId: number }[]): string | undefined {
	if (withoutPlacement.length === 0 && missingGroups.length === 0) {
		return undefined;
	}
	const parts: string[] = [];
	if (withoutPlacement.length > 0) {
		parts.push(`without a placement: ${withoutPlacement.map(nonceOf).join(', ')}`);
	}
	if (missingGroups.length > 0) {
		parts.push(`placement group gone: ${missingGroups.map(entry => `${nonceOf(entry.nonce)} (group ${entry.groupId})`).join(', ')}`);
	}
	return `[paradisTerminalScope] reopening parked terminal editors of ${stateKey} in the active group, ${parts.join('; ')}`;
}

/** 今のスペースへ出すのを止めなかった、持ち主が今のスペースでないエディタのターミナルの判定の理由。 */
export type ParadisRevealAllowedReason = 'owner-unknown' | 'owner-unavailable' | 'already-open';

/** 止めなかった理由の 1 行。`owner` は判定に使った持ち主 (無ければ undefined)。 */
export function paradisRevealAllowedLogLine(shellIntegrationNonce: string | undefined, displayedKey: string, owner: string | undefined, reason: ParadisRevealAllowedReason): string {
	return `[ParadisWorkspaceSwitch] revealing terminal editor ${nonceOf(shellIntegrationNonce)} in ${displayedKey}: owner ${owner ?? 'unknown'} (${reason})`;
}
