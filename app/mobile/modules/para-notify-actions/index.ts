// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/**
 * 通知のボタンを裏で送る間の実行時間（`ios/ParaNotifyActionsModule.swift`）。許可・拒否のボタンが押されると、
 * ネイティブが先に実行時間を頼んでいる（約 28 秒で自動で手放す）。JS は送り終えたら `endHold` を呼ぶ。
 */
export interface ParaNotifyActionsNative {
	/** 実行時間を頼む（持っていれば期限を延ばす。上限は約 28 秒）。 */
	beginHold(timeoutMs: number): void;
	endHold(): void;
	/** 今の実行時間を頼んだ時刻（UNIX 時刻のミリ秒）。持っていなければ null。JS の締め切りはここから数える。 */
	heldSince(): number | null;
}

/** このモジュールを含まない古いバイナリと Android では `null`（裏で止められるかもしれないまま送る）。 */
export const paraNotifyActionsModule: ParaNotifyActionsNative | null =
	Platform.OS === 'ios' ? requireOptionalNativeModule<ParaNotifyActionsNative>('ParaNotifyActions') : null;
