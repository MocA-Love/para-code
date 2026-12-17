// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

/** 推論の深さ（エージェントの effort）の値と、画面に出す日本語。 */
const EFFORT_LABELS: Readonly<Record<string, string>> = {
	none: 'なし',
	minimal: '最小',
	low: '低',
	medium: '中',
	high: '高',
	xhigh: 'とても高い',
	max: '最大',
	auto: '自動',
};

/**
 * 推論の深さの値（`low`・`high` など、エージェントへ送る値）を画面に出す日本語にする。
 * 知らない値はそのまま出す（エージェントが新しい段を足しても、空にならないように）。
 * 送る値は変えない。変えるのは見せ方だけ。
 */
export function effortLabel(effort: string): string {
	return Object.prototype.hasOwnProperty.call(EFFORT_LABELS, effort) ? EFFORT_LABELS[effort]! : effort;
}
