// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { paradisSanitizeSentryEvent, paradisSanitizeSentryText, type IParadisSentryEvent } from '../../../src/vs/paradis/contrib/sentry/common/paradisSentryCommon.js';

// 伏せる規則は PC 版と同じもの（paradisSentryCommon.ts）を使う。以前はアプリ側に別の実装があり、メール・IP・
// 秘密の形・ホームの外のパスの規則が抜けていた（2026-12-14）。同じ規則の二重実装をやめ、片方だけ直る食い違いを無くす。

export type MobileSentryEvent = IParadisSentryEvent;

export function sanitizeMobileSentryText(value: string): string {
	return paradisSanitizeSentryText(value);
}

/**
 * Sentry へ送るイベントを PC と同じ境界で伏せる（user・request・server_name、許可していない extra・context・
 * パンくず・span の属性を落とし、文はパス・メール・トークン・URL・IP を伏せる）。
 */
export function sanitizeMobileSentryEvent<T extends MobileSentryEvent>(event: T): T {
	return paradisSanitizeSentryEvent(event);
}

/**
 * シミュレータで動いているアプリからのイベント。Release 構成でシミュレータに入れて試したもの（自動の確認を含む）は
 * 実際の利用者の障害ではないので送らない。SDK がネイティブ側から `contexts.device.simulator` を入れる。
 */
export function isMobileSimulatorEvent(event: { readonly contexts?: Record<string, unknown> }): boolean {
	const device = event.contexts?.['device'];
	return typeof device === 'object' && device !== null && (device as { simulator?: unknown }).simulator === true;
}
