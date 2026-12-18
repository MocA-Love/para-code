// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { colors, space, type } from '../theme.js';

/** 承認・質問のカードで、最新の内容を取り直している間に出す一文。 */
export const REFRESHING_NOTE = '最新の内容を取得しています…届いたら回答できます';

/**
 * 承認・質問のカードの「最新の内容を取得しています」の行。
 *
 * 取り直しはつながり直した後などにふつうに起きる待ちで、失敗ではない。赤い文字にするとエラーに見えるため、
 * 落ち着いた色の文字と小さな回転の印で「待っている」ことだけを示す。
 */
export function RefreshingNote({ textStyle }: {
	/** カードの補足の文字に合わせるとき（チャットの文字の大きさの設定など）。 */
	textStyle?: StyleProp<TextStyle>;
}) {
	return (
		<View style={styles.row} accessible accessibilityLiveRegion="polite" accessibilityLabel={REFRESHING_NOTE}>
			<ActivityIndicator size="small" color={colors.textMuted} style={styles.spinner} />
			<Text style={[styles.text, textStyle]}>{REFRESHING_NOTE}</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	row: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	spinner: {
		transform: [{ scale: 0.7 }],
	},
	text: {
		flex: 1,
		minWidth: 0,
		fontSize: type.caption,
		lineHeight: 15,
		color: colors.textMuted,
	},
});
