// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/**
 * Rex 連携（rex.terminal.v1）の取り決め。中身は PC の
 * `src/vs/paradis/contrib/rexBridge/common/paradisRexProtocol.ts`（import を持たない純粋なファイル）で、
 * PC とアプリが同じ型・同じ検査を使うためにここから再輸出する（写しを作らないので食い違わない）。
 */
export * from '../../../src/vs/paradis/contrib/rexBridge/common/paradisRexProtocol.js';
