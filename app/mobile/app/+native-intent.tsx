// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useAppStore } from '../src/appState.js';
import { botPageTargetOf } from '../src/features/bots/botPanes.js';
import { PcCapability, pcHasCapability } from '../src/pcCompat.js';
import { redirectLegacyLink } from '../src/features/links/legacyLinks.js';
import { relayRunningPcLink } from '../src/features/links/runningPcLink.js';

/**
 * OS から開かれたリンク（Live Activity・通知以外のディープリンク）を、画面を探す前に書き換える
 * （expo-router の `+native-intent`）。作り直し前のルート（以前の版の Live Activity の `paracode-mobile:///agent` など）を
 * いまのルートへ寄せる。ホーム画面・ロック画面のウィジェットと Live Activity のリンク（`paracode-mobile:///widget/…`。
 * Live Activity は表示していたセッションを直接開く）もここで書き換える。対応表は
 * `src/features/links/legacyLinks.ts` と `src/features/links/widgetLinks.ts`。
 *
 * アプリが起動している間に届いた PC の中の画面へのリンクは、中継の画面を経由させる（器の Stack を新しく積むため。
 * 理由は `src/features/links/runningPcLink.ts`）。
 *
 * ここで例外を出すとアプリが落ちるので、書き換えに失敗したら元のまま開く。
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
	try {
		const target = redirectLegacyLink(path, botPagePath) ?? path;
		return initial ? target : relayRunningPcLink(target);
	} catch {
		return path;
	}
}

/**
 * Live Activity・ウィジェットが開くセッションが Bot のペインなら、Bot のページ（会話のタブ）のパス。アプリの状態に
 * その PC の State がある（いま見ている PC）ときだけ分かる。分からなければ今までどおりセッションを開く。
 */
function botPagePath(pcId: string, terminalKey: string): string | undefined {
	const state = useAppStore.getState();
	if (state.activePcId !== pcId) {
		return undefined;
	}
	const terminal = state.workspace?.terminals.find(candidate => candidate.terminalKey === terminalKey);
	const target = botPageTargetOf(terminal, state.workspace?.bots, pcHasCapability(state.workspace, PcCapability.BotsChatCards));
	return target !== undefined ? `/pc/${encodeURIComponent(pcId)}/bot/${encodeURIComponent(target.botId)}?tab=chat` : undefined;
}
