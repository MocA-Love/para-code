// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import type { StyleProp, ViewStyle } from 'react-native';
import type { Ionicons } from '@expo/vector-icons';
import { CircleAlert, CircleCheck, CloudOff, FolderOpen, GitCommitHorizontal, Search } from 'lucide-react-native';
import { EmptyState as UiEmptyState, type LucideIcon } from '../ui/index.js';

type IoniconName = keyof typeof Ionicons.glyphMap;

/** 旧来の呼び出し（Ionicons の名前）を、新しい部品の lucide のアイコンへ読み替える。表に無い名前はアイコン無しで出す。 */
const ICONS: Partial<Record<IoniconName, LucideIcon>> = {
	'alert-circle-outline': CircleAlert,
	'checkmark-circle-outline': CircleCheck,
	'cloud-offline-outline': CloudOff,
	'folder-open-outline': FolderOpen,
	'git-commit-outline': GitCommitHorizontal,
	'search-outline': Search,
};

/**
 * 旧来の呼び出し口（`icon` は Ionicons の名前、本文は `message`）。見た目は新しい {@link UiEmptyState}（`src/ui/emptyState.tsx`）
 * そのもので、入口によって空の表示が変わらないようにしている。新しく使う画面は `src/ui/index.js` の `EmptyState` を直接使う。
 */
export function EmptyState({ icon, title, message, action, style }: {
	icon?: IoniconName;
	title: string;
	message?: string;
	action?: { label: string; onPress: () => void };
	style?: StyleProp<ViewStyle>;
}) {
	const glyph = icon !== undefined ? ICONS[icon] : undefined;
	return (
		<UiEmptyState
			title={title}
			{...(glyph !== undefined ? { icon: glyph } : {})}
			{...(message !== undefined ? { body: message } : {})}
			{...(action !== undefined ? { action } : {})}
			{...(style !== undefined ? { style } : {})}
		/>
	);
}
