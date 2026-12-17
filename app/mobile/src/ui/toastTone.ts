// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { ParaToastTone } from '../paraToast.js';
import { colors } from '../theme.js';

/**
 * お知らせの種別（`tone`）ごとの、アイコンと縁の色。面は染めない（`paraToast.ts` の方針）。
 *
 *  - `info`: 利用者が選んだアクセント色
 *  - `done`: 完了の緑
 *  - `warn`: エラーの橙（`status.error` と同じ。赤は要対応だけに使う）
 */
export function toastToneColor(tone: ParaToastTone, accent: string): string {
	switch (tone) {
		case 'done': return colors.green;
		case 'warn': return colors.errorOrange;
		default: return accent;
	}
}
