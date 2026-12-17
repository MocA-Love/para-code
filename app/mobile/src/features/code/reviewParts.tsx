// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronLeft, ChevronRight, CloudCheck, FileText, RefreshCw, X } from 'lucide-react-native';
import type { ParadisMobileReviewState } from '../../../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileDiffReview.js';
import { ContextMenu, useContextMenuSheet, type ContextMenuSpec } from '../../components/contextMenu.js';
import { contextMenuOps } from '../../components/copyActions.js';
import { hitSlopToMinimum } from '../../components/hitSlop.js';
import type { DiffRow } from '../../components/diffParser.js';
import { haptic } from '../../haptics.js';
import { monoFamily } from '../../monoFont.js';
import { HIT_SIZE, colors, radius, space, type } from '../../theme.js';
import { HeaderButton, Icon, iconSize, useThemeColors } from '../../ui/index.js';
import type { ReviewMarks } from './codeCache.js';
import { ChangeBadge } from './codeParts.js';
import { NoteBubble, StaleNotes } from './reviewNoteParts.js';
import { canAnnotateRow, type DiffLineItem, type PlacedNotes, type ReviewNote } from './reviewNotes.js';
import { REVIEW_FILTERS, diffLineNumber, diffScrollWidth, diffSign, reviewStateOf, type ReviewFilter } from './diffReview.js';
import { splitPath, type ScmEntry } from './scmModel.js';
import { buildDiffLineMenu } from './pathMenu.js';
import { StageToggle } from './scmParts.js';

/**
 * 差分レビューの部品（Orca の MobileDiffReviewHeader / FileSummary / Line / Footer と、
 * ファイルの一覧。寸法はモックの `.rvh` `.rvfile` `.dl` `.rvfoot` `.rfrow`）。
 */

/**
 * 見出しの下の「n/m 確認済み」と絞り込みのチップ。差分の領域を広く取るため、チップと進み具合を 1 行に並べる
 * （狭くて入らなければ進み具合を次の行へ送る）。PC と同期しているときは進み具合の頭に雲の印を付ける。
 */
export function ReviewSummary({ reviewed, total, synced, position, filter, onFilter, stage, compact = false }: {
	reviewed: number;
	total: number;
	/** 確認の印を PC に保存しているか（`review.store.v1` の PC だけ。古い PC では出さない）。 */
	synced: boolean;
	/** いまのファイルが絞り込んだ一覧の何件目か（入っていなければ undefined）。 */
	position: { readonly index: number; readonly count: number } | undefined;
	filter: ReviewFilter;
	onFilter: (filter: ReviewFilter) => void;
	/**
	 * 「確認済みをステージ」（`review.stage.v1` の PC で、まだステージしていない確認済みがあるときだけ渡す。
	 * 確認した後に書き換えられたファイルは対象にしない。Orca W2-28）。
	 */
	stage?: { readonly count: number; readonly busy: boolean; readonly onPress: () => void };
	/** 上の欄をたたんでいる（チップと進み具合は出さず、「確認済みをステージ」だけを残す。進み具合は見出しの下へ移る）。 */
	compact?: boolean;
}) {
	if (compact && stage === undefined) {
		return null;
	}
	return (
		<View style={styles.summary}>
			{compact ? null : <View style={styles.summaryRow}>
				<View style={styles.chips}>
					{REVIEW_FILTERS.map(item => {
						const on = item.key === filter;
						return (
							<Pressable
								key={item.key}
								onPress={() => { if (!on) { haptic('tick'); onFilter(item.key); } }}
								hitSlop={hitSlopToMinimum(CHIP_HEIGHT)}
								style={[styles.chip, on ? styles.chipOn : undefined]}
								accessibilityRole="button"
								accessibilityState={{ selected: on }}
							>
								<Text style={[styles.chipText, on ? styles.chipTextOn : undefined]}>{item.label}</Text>
							</Pressable>
						);
					})}
				</View>
				<View style={styles.progress} accessible accessibilityLabel={[`${reviewed}/${total} 確認済み`, synced ? 'PC と同期' : undefined, position !== undefined ? `${position.index + 1} / ${position.count} 件目` : undefined].filter(Boolean).join('、')}>
					{synced ? <Icon icon={CloudCheck} size={iconSize.sm} color={colors.textMuted} /> : null}
					<Text style={styles.progressText} numberOfLines={1}>
						{[`${reviewed}/${total} 確認済み`, position !== undefined ? `${position.index + 1}/${position.count} 件目` : undefined].filter(Boolean).join(' · ')}
					</Text>
				</View>
			</View>}
			{stage !== undefined ? (
				<Pressable
					onPress={() => { haptic('commit'); stage.onPress(); }}
					disabled={stage.busy}
					hitSlop={hitSlopToMinimum(CHIP_HEIGHT)}
					style={({ pressed }) => [styles.stage, compact ? undefined : styles.stageBelowRow, pressed || stage.busy ? styles.pressed : undefined]}
					accessibilityRole="button"
					accessibilityLabel={`確認済みの ${stage.count} 件をステージ`}
				>
					<Icon icon={Check} size={iconSize.sm} color={colors.green} strokeWidth={2.4} />
					<Text style={styles.stageText}>{stage.busy ? 'ステージしています…' : `確認済みの ${stage.count} 件をステージ`}</Text>
				</Pressable>
			) : null}
		</View>
	);
}

/** いま見ているファイル（状態の札・パス・増減・確認済みの印）。 */
export function ReviewFileSummary({ entry, path, stats, state, stage, menu, compact = false }: {
	entry: ScmEntry | undefined;
	path: string;
	stats: { readonly add: number; readonly del: number } | undefined;
	/** `changed` は確認した後に中身が変わった（Orca W2-14）。 */
	state: ParadisMobileReviewState;
	/** ファイルごとのステージ（PC が扱えるときだけ。Orca W2-15）。 */
	stage?: { readonly busy: boolean; readonly disabled: boolean; readonly onPress: () => void };
	/** 見出しのパスの長押しのメニュー（名前・相対パス・絶対パスのコピー、ファイルを開く、共有。`buildFileMenu`）。 */
	menu?: ContextMenuSpec;
	/** 上の欄をたたんでいる（パスを 1 行にし、長いときは頭を省く）。 */
	compact?: boolean;
}) {
	const menuSheet = useContextMenuSheet();
	const parts = [
		entry?.staged === true ? 'ステージ済み' : undefined,
		entry?.meta.label,
		stats !== undefined ? `+${stats.add} −${stats.del}` : undefined,
	].filter((part): part is string => part !== undefined);
	return (
		<View style={styles.fileSummary}>
			{entry !== undefined ? <ChangeBadge symbol={entry.meta.symbol} color={entry.meta.color} /> : null}
			{menuSheet.sheet}
			{/* 見出しのパスを長押しでメニュー（ネイティブのメニューが無いビルドではシート）。menu が無くても同じ形で包む */}
			<ContextMenu menu={menu} style={styles.fileSummaryCol}>
				<Pressable onLongPress={menuSheet.longPress(menu)} disabled={menu === undefined} accessibilityHint={menu !== undefined ? '長押しでパスのメニューを開きます' : undefined}>
					<Text style={styles.fileSummaryPath} numberOfLines={compact ? 1 : 2} ellipsizeMode={compact ? 'head' : 'tail'}>{path}</Text>
					{parts.length > 0 ? <Text style={styles.fileSummarySub} numberOfLines={1}>{parts.join(' · ')}</Text> : null}
				</Pressable>
			</ContextMenu>
			{state === 'reviewed' ? <Text style={styles.reviewedMark}>確認済み</Text> : null}
			{state === 'changed' ? <Text style={styles.changedMark}>確認後に変更あり</Text> : null}
			{stage !== undefined && entry !== undefined ? <StageToggle staged={entry.staged} busy={stage.busy} disabled={stage.disabled} onPress={stage.onPress} path={path} /> : null}
		</View>
	);
}

/**
 * 差分の行（行番号 40・記号 12・本文。追加と削除は地の色で分ける）。
 * `notes` を渡すと、メモを付いた行のすぐ下に、行が見つからないメモを差分の上に出す（Orca W2-28）。
 * `onLongPressRow` を渡すと、削除行と見出し以外の行を長押しでメモを書ける。
 * `path` を渡すと、長押しで先に「この行にメモを書く」「この行をコピー」「パス:行番号をコピー」の操作を出す
 * （Q548 案 A・Q549 U6 案 A。削除した行はコピーだけ）。ネイティブのメニューが無いビルドではアプリのシートで出す。
 *
 * `wrap` を false にすると長い行を折り返さず、横にスクロールして読む（すべての行を最長の行の幅にそろえ、追加・削除の地を
 * 途切れさせない）。メモの吹き出しは表示の幅のまま置く。折り返しの有無で木の形は変えず、横のスクロールの可否と幅だけを変える。
 */
export function DiffLines({ rows, path, notes, onLongPressRow, onPressNote, wrap = true }: {
	rows: readonly DiffRow[];
	/** 差分のファイルの相対パス（メニューの「パス:行番号をコピー」に使う）。 */
	path?: string;
	notes?: PlacedNotes;
	onLongPressRow?: (row: DiffRow & { newNo: number }) => void;
	onPressNote?: (note: ReviewNote) => void;
	/** 長い行を折り返す（既定）。false なら横にスクロールする。 */
	wrap?: boolean;
}) {
	const items: readonly DiffLineItem[] = notes?.items ?? rows.map((row, index) => ({ kind: 'row' as const, row, index }));
	const menuSheet = useContextMenuSheet();
	const [viewport, setViewport] = useState(0);
	const scrolling = !wrap && viewport > 0;
	const horizontal = useRef<ScrollView>(null);
	// 横にずらしたまま折り返しへ戻すと、中身が縮んでも位置が残って左が切れることがあるので、先頭へ戻す
	useEffect(() => {
		if (!scrolling) {
			horizontal.current?.scrollTo({ x: 0, animated: false });
		}
	}, [scrolling]);
	const contentWidth = useMemo(() => scrolling ? diffScrollWidth(rows, { columnWidth: DIFF_COLUMN_WIDTH, gutter: DIFF_GUTTER, viewport }) : undefined, [scrolling, rows, viewport]);
	// 吹き出しは横にスクロールしても表示の幅に収める（中身の幅に伸ばすと右端が画面の外へ出る）
	const noteStyle = scrolling ? { width: viewport } : undefined;
	return (
		<>
			{menuSheet.sheet}
			<ScrollView
				ref={horizontal}
				horizontal
				scrollEnabled={scrolling}
				scrollsToTop={false}
				directionalLockEnabled
				bounces={false}
				showsHorizontalScrollIndicator={scrolling}
				style={styles.lines}
				contentContainerStyle={styles.linesFrame}
				onLayout={event => setViewport(event.nativeEvent.layout.width)}
			>
				<FlatList
					data={items}
					keyExtractor={item => item.kind === 'row' ? String(item.index) : `note-${item.note.id}`}
					style={contentWidth !== undefined ? { width: contentWidth } : styles.linesFill}
					showsVerticalScrollIndicator={!scrolling}
					contentContainerStyle={styles.linesContent}
					initialNumToRender={60}
					maxToRenderPerBatch={80}
					windowSize={15}
					ListHeaderComponent={notes !== undefined && onPressNote !== undefined ? <View style={noteStyle}><StaleNotes notes={notes.stale} onPress={onPressNote} /></View> : null}
					renderItem={({ item }) => item.kind === 'row'
						? <DiffLine row={item.row} path={path} onLongPress={onLongPressRow} sheetLongPress={menuSheet.longPress} scrolling={scrolling} />
						: <View style={noteStyle}><NoteBubble note={item.note} onPress={note => onPressNote?.(note)} /></View>}
				/>
			</ScrollView>
		</>
	);
}

function DiffLine({ row, path, onLongPress, sheetLongPress, scrolling }: {
	row: DiffRow;
	/** 横にスクロールしている（本文を行の幅いっぱいに伸ばさず、文字の幅だけにする。行の地は行の View が描く）。 */
	scrolling: boolean;
	path: string | undefined;
	onLongPress?: (row: DiffRow & { newNo: number }) => void;
	sheetLongPress: (menu: ContextMenuSpec | undefined) => (() => void) | undefined;
}) {
	const number = diffLineNumber(row);
	const body = (
		<>
			<Text style={styles.lineNo}>{number !== undefined ? String(number) : ''}</Text>
			<Text style={styles.lineSign}>{diffSign(row)}</Text>
			<Text style={[styles.lineText, scrolling ? styles.lineTextNoWrap : undefined, row.kind === 'hunk' ? styles.lineHunk : undefined]}>{row.text.length > 0 ? row.text : ' '}</Text>
		</>
	);
	const lineStyle = [styles.line, row.kind === 'add' ? styles.lineAdd : row.kind === 'del' ? styles.lineDel : undefined];
	if (path !== undefined && row.kind !== 'hunk') {
		const menu = buildDiffLineMenu({ path, line: row.newNo, text: row.text }, {
			...contextMenuOps(),
			...(onLongPress !== undefined && canAnnotateRow(row) ? { writeNote: () => { haptic('lift'); onLongPress(row); } } : {}),
		});
		const fallback = sheetLongPress(menu);
		if (fallback === undefined) {
			return <ContextMenu menu={menu}><View style={lineStyle}>{body}</View></ContextMenu>;
		}
		return (
			<Pressable
				onLongPress={fallback}
				delayLongPress={350}
				style={({ pressed }) => [...lineStyle, pressed ? styles.linePressed : undefined]}
				accessibilityHint="長押しでこの行のメモやコピーの操作を出せます"
			>
				{body}
			</Pressable>
		);
	}
	if (onLongPress === undefined || !canAnnotateRow(row)) {
		return <View style={lineStyle}>{body}</View>;
	}
	return (
		<Pressable
			onLongPress={() => { haptic('lift'); onLongPress(row); }}
			delayLongPress={350}
			style={({ pressed }) => [...lineStyle, pressed ? styles.linePressed : undefined]}
			accessibilityHint="長押しでこの行にメモを書けます"
		>
			{body}
		</Pressable>
	);
}

/**
 * 下のフッター（モックの `.rvfoot`）。前後のファイル・実ファイルを開く・確認済みにする。
 * ステージと破棄は PC 側に操作が無いので置かない。
 */
export function ReviewFooter({ reviewed, changed, canOpen, canMove, bottomInset, onPrev, onNext, onOpen, onToggleReviewed }: {
	reviewed: boolean;
	/** 確認した後に中身が変わった（押すと今の中身で確認済みにし直す）。 */
	changed: boolean;
	canOpen: boolean;
	canMove: boolean;
	bottomInset: number;
	onPrev: () => void;
	onNext: () => void;
	onOpen: () => void;
	onToggleReviewed: () => void;
}) {
	const theme = useThemeColors();
	return (
		<View style={[styles.footer, { paddingBottom: space.sm + bottomInset }]}>
			<Pressable
				onPress={() => { haptic('tick'); onPrev(); }}
				disabled={!canMove}
				style={({ pressed }) => [styles.nav, pressed ? styles.pressed : undefined, !canMove ? styles.off : undefined]}
				accessibilityRole="button"
				accessibilityLabel="前のファイル"
			>
				<Icon icon={ChevronLeft} size={iconSize.lg} color={colors.text} />
			</Pressable>
			<Pressable
				onPress={() => { haptic('move'); onOpen(); }}
				disabled={!canOpen}
				style={({ pressed }) => [styles.open, pressed ? styles.pressed : undefined, !canOpen ? styles.off : undefined]}
				accessibilityRole="button"
				accessibilityLabel={canOpen ? 'ファイルを開く' : '削除されたファイルは開けません'}
			>
				<Icon icon={FileText} size={iconSize.sm} color={colors.textDim} />
				<Text style={styles.openText}>開く</Text>
			</Pressable>
			<Pressable
				onPress={() => { haptic('tick'); onToggleReviewed(); }}
				style={({ pressed }) => [styles.mark, { backgroundColor: theme.primary }, reviewed ? styles.markDone : undefined, pressed ? styles.markPressed : undefined]}
				accessibilityRole="button"
				accessibilityState={{ checked: reviewed }}
				accessibilityLabel={reviewed ? '確認済み（押すと未確認に戻す）' : changed ? '変更後の中身を確認済みにする' : '確認済みにする'}
			>
				<Icon icon={Check} size={iconSize.md} color={reviewed ? colors.green : theme.onPrimary} strokeWidth={2.4} />
				<Text style={[styles.markText, { color: theme.onPrimary }, reviewed ? styles.markTextDone : undefined]}>{reviewed ? '確認済み' : changed ? 'もう一度確認済みにする' : '確認済みにする'}</Text>
			</Pressable>
			<Pressable
				onPress={() => { haptic('tick'); onNext(); }}
				disabled={!canMove}
				style={({ pressed }) => [styles.nav, pressed ? styles.pressed : undefined, !canMove ? styles.off : undefined]}
				accessibilityRole="button"
				accessibilityLabel="次のファイル"
			>
				<Icon icon={ChevronRight} size={iconSize.lg} color={colors.text} />
			</Pressable>
		</View>
	);
}

/** 変更のファイルの一覧（iPad は右から、iPhone は下から出すシートの中身）。押すとそのファイルへ移る。 */
export function ReviewFileList({ entries, marks, noteCounts, currentPath, onPick, onClose }: {
	entries: readonly ScmEntry[];
	marks: ReviewMarks;
	/** ファイルごとのメモの数（メモを扱える PC だけ）。 */
	noteCounts?: ReadonlyMap<string, number>;
	currentPath: string | undefined;
	onPick: (path: string) => void;
	onClose: () => void;
}) {
	const done = entries.filter(entry => reviewStateOf(entry, marks) === 'reviewed').length;
	return (
		<View>
			<View style={styles.listHead}>
				<Text style={styles.listTitle} accessibilityRole="header">ファイル</Text>
				<Text style={styles.listCount}>{`${done}/${entries.length} 確認済み`}</Text>
				<HeaderButton icon={X} label="閉じる" onPress={onClose} />
			</View>
			{entries.length === 0 ? (
				<Text style={styles.listEmpty}>変更はありません</Text>
			) : (
				<View style={styles.listGroup}>
					{entries.map((entry, index) => {
						const { name, dir } = splitPath(entry.path);
						const on = entry.path === currentPath;
						const state = reviewStateOf(entry, marks);
						return (
							<View key={entry.path}>
								{index > 0 ? <View style={styles.separator} /> : null}
								<Pressable
									onPress={() => { haptic('move'); onPick(entry.path); }}
									style={({ pressed }) => [styles.listRow, on || pressed ? styles.listRowOn : undefined]}
									accessibilityRole="button"
									accessibilityState={{ selected: on, checked: state === 'reviewed' }}
									accessibilityLabel={`${entry.meta.label}: ${entry.path}${state === 'changed' ? '（確認後に変更あり）' : ''}`}
								>
									<ChangeBadge symbol={entry.meta.symbol} color={entry.meta.color} small />
									<View style={styles.listRowCol}>
										<Text style={styles.listRowName} numberOfLines={1}>{name}</Text>
										<Text style={styles.listRowSub} numberOfLines={1}>{[dir.length > 0 ? dir : '/', entry.meta.label, (noteCounts?.get(entry.path) ?? 0) > 0 ? `メモ ${noteCounts?.get(entry.path)}` : undefined].filter(Boolean).join(' · ')}</Text>
									</View>
									{state === 'reviewed' ? <Icon icon={Check} size={iconSize.md} color={colors.green} strokeWidth={2.4} /> : null}
									{state === 'changed' ? <Icon icon={RefreshCw} size={iconSize.sm} color={colors.yellow} strokeWidth={2.2} /> : null}
								</Pressable>
							</View>
						);
					})}
				</View>
			)}
		</View>
	);
}

/** 絞り込みのチップの高さ（pt。モックの `.chip`）。当たり判定は 44 に広げる。 */
const CHIP_HEIGHT = 30;
/** 差分の行番号の列の幅と、記号の列の幅（pt。モックの `.dln` `.dlp`）。 */
const LINE_NO_WIDTH = 40;
const LINE_SIGN_WIDTH = 12;
const LINE_HEIGHT = 17;
/** 等幅の字（`type.meta` = 12pt）の 1 桁の幅（pt）。Menlo・SF Mono の 0.6em に少し余裕を足す。 */
const DIFF_COLUMN_WIDTH = 7.4;
/** 行の本文の左右にある固定の幅（行の左右の余白・行番号・記号・その間の隙間、pt）。 */
const DIFF_GUTTER = space.xs * 4 + LINE_NO_WIDTH + LINE_SIGN_WIDTH + space.sm;

const styles = StyleSheet.create({
	summary: {
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	summaryRow: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		alignItems: 'center',
		justifyContent: 'space-between',
		columnGap: space.md,
		rowGap: space.xs,
	},
	progress: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		flexShrink: 1,
	},
	progressText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.textDim,
	},
	chips: {
		flexDirection: 'row',
		gap: space.sm,
	},
	chip: {
		minHeight: CHIP_HEIGHT,
		borderRadius: radius.button,
		paddingHorizontal: space.md,
		alignItems: 'center',
		justifyContent: 'center',
		backgroundColor: colors.panel,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
	},
	chipOn: {
		backgroundColor: colors.text,
		borderColor: colors.text,
	},
	chipText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.textDim,
	},
	chipTextOn: {
		color: colors.bg,
	},
	stage: {
		minHeight: CHIP_HEIGHT,
		flexDirection: 'row',
		alignItems: 'center',
		alignSelf: 'flex-start',
		gap: space.xs,
		paddingHorizontal: space.md,
		borderRadius: radius.button,
		backgroundColor: colors.raised,
	},
	stageBelowRow: {
		marginTop: space.sm,
	},
	stageText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.text,
	},
	fileSummary: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	fileSummaryCol: {
		flex: 1,
		minWidth: 0,
	},
	fileSummaryPath: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
	},
	fileSummarySub: {
		fontSize: type.meta,
		color: colors.textMuted,
		marginTop: 2,
	},
	reviewedMark: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.green,
	},
	changedMark: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.yellow,
	},
	lines: {
		flex: 1,
		backgroundColor: colors.bg,
	},
	/** 横のスクロールの中身。折り返すときは表示の幅いっぱいにする。 */
	linesFrame: {
		flexGrow: 1,
	},
	linesFill: {
		flex: 1,
	},
	linesContent: {
		paddingTop: space.md,
		paddingBottom: space.lg,
	},
	line: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.xs,
		paddingVertical: 2,
		paddingHorizontal: space.xs,
	},
	lineAdd: {
		backgroundColor: colors.addBg,
	},
	lineDel: {
		backgroundColor: colors.delBg,
	},
	lineNo: {
		width: LINE_NO_WIDTH,
		textAlign: 'right',
		fontFamily: monoFamily,
		fontSize: type.meta,
		lineHeight: LINE_HEIGHT,
		color: colors.textMuted,
	},
	lineSign: {
		width: LINE_SIGN_WIDTH,
		fontFamily: monoFamily,
		fontSize: type.meta,
		lineHeight: LINE_HEIGHT,
		color: colors.textDim,
	},
	lineText: {
		flex: 1,
		fontFamily: monoFamily,
		fontSize: type.meta,
		lineHeight: LINE_HEIGHT,
		color: colors.text,
	},
	lineTextNoWrap: {
		flex: 0,
		flexShrink: 1,
	},
	lineHunk: {
		color: colors.textMuted,
	},
	linePressed: {
		backgroundColor: colors.raised,
	},
	footer: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingTop: space.sm,
		paddingHorizontal: space.lg,
		backgroundColor: colors.panel,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: colors.border,
	},
	nav: {
		width: HIT_SIZE,
		height: HIT_SIZE,
		borderRadius: radius.button,
		backgroundColor: colors.raised,
		alignItems: 'center',
		justifyContent: 'center',
	},
	open: {
		height: HIT_SIZE,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		paddingHorizontal: space.md,
		borderRadius: radius.button,
		backgroundColor: colors.raised,
	},
	openText: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.textDim,
	},
	pressed: {
		opacity: 0.75,
	},
	off: {
		opacity: 0.45,
	},
	mark: {
		flex: 1,
		height: HIT_SIZE,
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'center',
		gap: space.snug,
		borderRadius: radius.button,
		backgroundColor: colors.primary,
	},
	markDone: {
		backgroundColor: colors.raised,
	},
	markPressed: {
		opacity: 0.8,
	},
	markText: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.onPrimary,
	},
	markTextDone: {
		color: colors.green,
	},
	listHead: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingHorizontal: space.xs,
		paddingBottom: space.md,
	},
	listTitle: {
		flex: 1,
		fontSize: type.heading,
		fontWeight: '600',
		color: colors.text,
	},
	listCount: {
		fontSize: type.meta,
		color: colors.textMuted,
	},
	listEmpty: {
		fontSize: type.body,
		color: colors.textDim,
		textAlign: 'center',
		paddingVertical: space.xl,
	},
	listGroup: {
		backgroundColor: colors.panel,
		borderRadius: radius.group,
		overflow: 'hidden',
	},
	separator: {
		height: StyleSheet.hairlineWidth,
		backgroundColor: colors.border,
		marginHorizontal: space.md,
	},
	listRow: {
		minHeight: 48,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.row,
		paddingVertical: space.row,
		paddingHorizontal: space.md,
	},
	listRowOn: {
		backgroundColor: colors.raised,
	},
	listRowCol: {
		flex: 1,
		minWidth: 0,
	},
	listRowName: {
		fontSize: type.label,
		fontWeight: '600',
		color: colors.text,
	},
	listRowSub: {
		fontSize: type.caption,
		color: colors.textMuted,
		marginTop: 2,
	},
});
