// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex 連携の通信の読み替え（PC が `app/protocol` に足した形 ⇄ `rex.ts` の形）。
 *
 * 画面と店（`rexStore.ts`）は通信の形を知らない。PC の形が変わったらこのファイルだけを直す。
 */

/** PC が Rex 連携に対応している印（capability）。 */
export const REX_CAPABILITY = 'rex.v1';
