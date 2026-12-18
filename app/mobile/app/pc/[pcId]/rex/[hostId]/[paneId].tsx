// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { RexPaneScreen } from '../../../../../src/features/rex/rexPaneScreen.js';

/** Rex のペイン 1 つ（`/pc/[pcId]/rex/[hostId]/[paneId]`。Rex 連携）。iPad の 2 列では詳細の列に入る。 */
export default function RexPaneRoute() {
	return <RexPaneScreen />;
}
