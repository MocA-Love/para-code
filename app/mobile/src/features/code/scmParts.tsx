// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { ChevronDown, ChevronRight, CircleAlert, ExternalLink, FileText, Folder, GitBranch, GitCommitHorizontal, GitPullRequest, Minus, Plus, Send, X } from 'lucide-react-native';
import type { ParadisMobileSyncOperation } from '../../../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileScmSync.js';
import { ContextMenu, useContextMenuSheet, type ContextMenuSpec } from '../../components/contextMenu.js';
import { contextMenuOps } from '../../components/copyActions.js';
import { hitSlopToMinimum } from '../../components/hitSlop.js';
import { haptic } from '../../haptics.js';
import { monoFamily } from '../../monoFont.js';
import { commitFileKind, scmChangeMeta } from '../../scmChangeKind.js';
import type { ScmLogResult } from '../../store.js';
import { HIT_SIZE, colors, radius, space, type } from '../../theme.js';
import { formatRelativeTime } from '../../time.js';
import { Button, Icon, iconSize, useThemeColors } from '../../ui/index.js';
import type { CommitAction, ScmCounts, ScmEntry } from './scmModel.js';
import { isScmFolderPath, splitPath } from './scmModel.js';
import type { AgentHandoffResult, CommitFailureView, ScmSyncSummary } from './scmSync.js';
import type { CommitFiles } from './useScmData.js';
import { SHORT_HASH_LENGTH, buildCommitFileMenu, buildCommitMenu, type AbsolutePathOption } from './pathMenu.js';

/**
 * ソース管理の画面の部品（Orca の MobileSourceControlBranchCard / FileRows / コミットバー /
 * MobileGitHistoryList。寸法はモックの `.bcard` `.frow` `.commitbar` `.hrow`）。
 */

/** ブランチのカード（ブランチ名・同期の状態・件数）。 */
export function BranchCard({ branch, sync, counts, syncSummary, syncing, onSync, pr }: {
	branch: string | undefined;
	/** 右上の同期の状態（先行・遅れの数が届かない PC では、最新のコミットの時刻を出す）。 */
	sync: string | undefined;
	counts: ScmCounts | undefined;
	/** PC が同期を扱えるときの上流と先行・遅れ、並べる操作（Orca W2-15）。 */
	syncSummary?: ScmSyncSummary;
	syncing?: ParadisMobileSyncOperation;
	onSync?: (operation: ParadisMobileSyncOperation) => void;
	/** このブランチの PR（押すと PR の区分へ。Orca W2-36）。 */
	pr?: { readonly number: number; readonly state: string; readonly onPress: () => void };
}) {
	return (
		<View style={styles.card}>
			<View style={styles.cardHead}>
				<View style={styles.branchLine}>
					<Icon icon={GitBranch} size={iconSize.md} color={colors.textDim} />
					<Text style={styles.branch} numberOfLines={1}>{branch ?? 'ブランチ不明'}</Text>
				</View>
				{pr !== undefined ? (
					<Pressable
						onPress={() => { haptic('move'); pr.onPress(); }}
						hitSlop={hitSlopToMinimum(PR_CHIP_HEIGHT)}
						style={({ pressed }) => [styles.prChip, { borderColor: prStateColor(pr.state) }, pressed ? styles.fileRowPressed : undefined]}
						accessibilityRole="button"
						accessibilityLabel={`プルリクエスト #${pr.number}（${prStateLabel(pr.state)}）を見る`}
					>
						<Icon icon={GitPullRequest} size={iconSize.sm} color={prStateColor(pr.state)} />
						<Text style={[styles.prChipText, { color: prStateColor(pr.state) }]}>{`#${pr.number}`}</Text>
					</Pressable>
				) : sync !== undefined && syncSummary === undefined ? <Text style={styles.sync} numberOfLines={1}>{sync}</Text> : null}
			</View>
			<View style={styles.counts}>
				<Text style={styles.countText}>{counts !== undefined ? `${counts.unstaged}件の変更` : '変更を読み込み中'}</Text>
				{counts !== undefined ? <Text style={styles.countText}>{counts.staged} 件ステージ済み</Text> : null}
			</View>
			{syncSummary !== undefined ? (
				<View style={styles.syncRow}>
					<Text style={[styles.syncText, syncSummary.diverged ? styles.syncWarn : undefined]} numberOfLines={2}>
						{syncSummary.diverged ? `${syncSummary.text} · 履歴が分かれています（PC で解決）` : syncSummary.text}
					</Text>
					{onSync !== undefined ? syncSummary.actions.map(operation => (
						<Pressable
							key={operation}
							onPress={() => { haptic('commit'); onSync(operation); }}
							disabled={syncing !== undefined}
							hitSlop={hitSlopToMinimum(SYNC_BUTTON_HEIGHT)}
							style={({ pressed }) => [styles.syncButton, pressed ? styles.fileRowPressed : undefined, syncing !== undefined && syncing !== operation ? styles.dim : undefined]}
							accessibilityRole="button"
							accessibilityLabel={SYNC_LABELS[operation]}
							accessibilityState={{ disabled: syncing !== undefined, busy: syncing === operation }}
						>
							{syncing === operation ? <ActivityIndicator size="small" color={colors.textDim} /> : <Text style={styles.syncButtonText}>{SYNC_LABELS[operation]}</Text>}
						</Pressable>
					)) : null}
				</View>
			) : null}
		</View>
	);
}

const SYNC_LABELS: Record<ParadisMobileSyncOperation, string> = { fetch: 'フェッチ', pull: 'プル', push: 'プッシュ' };

function prStateLabel(state: string): string {
	return state === 'merged' ? 'マージ済み' : state === 'closed' ? 'クローズ' : state === 'draft' ? '下書き' : 'オープン';
}

function prStateColor(state: string): string {
	return state === 'merged' ? colors.purple : state === 'closed' ? colors.red : state === 'draft' ? colors.textDim : colors.green;
}

/** 変更の行（モックの `.frow`。状態の記号・ファイル名・フォルダ）。押すと差分レビューへ。 */
export function ScmFileRow({ entry, disabled, onPress, stage, menu, onLongPress }: {
	entry: ScmEntry;
	disabled: boolean;
	onPress: () => void;
	/** ファイルごとのステージ（PC が扱えるときだけ。Orca W2-15）。 */
	stage?: { readonly busy: boolean; readonly disabled: boolean; readonly onPress: () => void };
	/** 長押しのメニュー（名前・相対パスのコピー・差分・ステージ。`contextMenu.tsx`）。 */
	menu?: ContextMenuSpec;
	/** ネイティブのメニューが無いビルドで、長押しでシートを出す。 */
	onLongPress?: () => void;
}) {
	const { name, dir } = splitPath(entry.path);
	const row = (
		<ContextMenu menu={menu}>
			<Pressable
				onPress={() => { haptic('move'); onPress(); }}
				onLongPress={onLongPress}
				disabled={disabled}
				style={({ pressed }) => [styles.fileRow, pressed ? styles.fileRowPressed : undefined, disabled ? styles.dim : undefined]}
				accessibilityRole="button"
				accessibilityLabel={`${entry.meta.label}: ${entry.path}`}
				accessibilityHint="差分を開きます"
			>
				<Text style={[styles.symbol, { color: entry.meta.color }]}>{entry.meta.symbol}</Text>
				<Icon icon={isScmFolderPath(entry.path) ? Folder : FileText} size={iconSize.md} color={colors.textDim} />
				<View style={styles.fileCol}>
					<Text style={styles.fileName} numberOfLines={1}>{name}</Text>
					<Text style={styles.fileSub} numberOfLines={1}>{dir.length > 0 ? `${dir} · ${entry.meta.label}` : entry.meta.label}</Text>
				</View>
				<Icon icon={ChevronRight} size={iconSize.md} color={colors.textMuted} />
			</Pressable>
		</ContextMenu>
	);
	if (stage === undefined) {
		return row;
	}
	return (
		<View style={styles.fileRowWrap}>
			<View style={styles.fileRowMain}>{row}</View>
			<StageToggle staged={entry.staged} busy={stage.busy} disabled={stage.disabled} onPress={stage.onPress} path={entry.path} style={styles.stageCell} />
		</View>
	);
}

/** ファイルごとのステージのボタン（＋でステージ、−で外す）。差分レビューの見出しでも使う。 */
export function StageToggle({ staged, busy, disabled, onPress, path, style }: { staged: boolean; busy: boolean; disabled: boolean; onPress: () => void; path: string; style?: StyleProp<ViewStyle> }) {
	return (
		<Pressable
			onPress={() => { haptic('commit'); onPress(); }}
			disabled={disabled || busy}
			style={({ pressed }) => [styles.stageButton, style, pressed ? styles.fileRowPressed : undefined, disabled ? styles.dim : undefined]}
			accessibilityRole="button"
			accessibilityLabel={staged ? `ステージを外す: ${path}` : `ステージする: ${path}`}
			accessibilityState={{ disabled: disabled || busy, busy }}
		>
			{busy ? <ActivityIndicator size="small" color={colors.textDim} /> : <Icon icon={staged ? Minus : Plus} size={iconSize.md} color={colors.textDim} />}
		</Pressable>
	);
}

/** コミットはできたが、その後のフックが失敗・時間切れだったときの一言（行を切らずに全文を出す）。 */
export function CommitWarning({ text, onDismiss }: { text: string; onDismiss: () => void }) {
	return (
		<View style={[styles.failure, styles.warningRow]} accessibilityRole="alert">
			<Icon icon={CircleAlert} size={iconSize.md} color={colors.amber} />
			<Text style={styles.warningText}>{text}</Text>
			<Pressable onPress={onDismiss} hitSlop={hitSlopToMinimum(iconSize.sm, iconSize.sm)} accessibilityRole="button" accessibilityLabel="閉じる">
				<Icon icon={X} size={iconSize.sm} color={colors.textMuted} />
			</Pressable>
		</View>
	);
}

/**
 * コミットの失敗（Orca W2-15 の立て直し）。要約・ステージを戻したこと・出力（開いて読む）と、
 * 「AI に直してもらう」を出す。作業中のエージェントしかいないと言われたら、新しいエージェントで頼む口を出す。
 */
export function CommitFailureCard({ view, handoff, onFix, onFixWithNewAgent, onDismiss }: {
	view: CommitFailureView;
	handoff: { readonly sending: boolean; readonly result: AgentHandoffResult | undefined };
	onFix: (() => void) | undefined;
	onFixWithNewAgent: () => void;
	onDismiss: () => void;
}) {
	const [open, setOpen] = useState(false);
	const theme = useThemeColors();
	return (
		<View style={styles.failure} accessibilityRole="alert">
			<View style={styles.failureHead}>
				<Icon icon={CircleAlert} size={iconSize.md} color={colors.red} />
				<Text style={styles.failureTitle}>{view.title}</Text>
				<Pressable onPress={onDismiss} hitSlop={hitSlopToMinimum(iconSize.sm, iconSize.sm)} accessibilityRole="button" accessibilityLabel="閉じる">
					<Icon icon={X} size={iconSize.sm} color={colors.textMuted} />
				</Pressable>
			</View>
			{view.note !== undefined ? <Text style={styles.failureNote}>{view.note}</Text> : null}
			{view.output.length > 0 ? (
				<Pressable onPress={() => { haptic('move'); setOpen(!open); }} accessibilityRole="button" accessibilityState={{ expanded: open }}>
					<Text style={[styles.failureToggle, { color: theme.accent }]}>{open ? '出力を閉じる' : '出力を見る'}</Text>
				</Pressable>
			) : null}
			{open ? (
				<ScrollView style={styles.failureOutput} nestedScrollEnabled>
					<Text style={styles.failureOutputText} selectable>{view.output}</Text>
				</ScrollView>
			) : null}
			{handoff.result !== undefined ? (
				<Text style={[styles.failureNote, handoff.result.delivered ? styles.handoffDone : styles.handoffFailed]}>{handoff.result.text}</Text>
			) : null}
			{view.fixable && onFix !== undefined ? (
				<View style={styles.failureButtons}>
					{handoff.result?.delivered === true ? null : (
						<Button label="AI に直してもらう" size="sm" icon={Send} onPress={onFix} loading={handoff.sending} style={styles.failureButton} />
					)}
					{handoff.result?.delivered === false && handoff.result.busy ? (
						<Button label="新しいエージェントで" size="sm" variant="secondary" onPress={onFixWithNewAgent} disabled={handoff.sending} style={styles.failureButton} />
					) : null}
				</View>
			) : null}
		</View>
	);
}

/**
 * 下に固定のコミットバー（モックの `.commitbar`）。メッセージの入力欄と、状況で決まる主ボタン。
 * コミットするものが無いときは入力欄の代わりに点線の札を出す。
 */
export function CommitBar({ action, message, onChangeMessage, onCommit, onBlocked, bottomInset, onLayout, hint }: {
	action: CommitAction;
	/** 下の注記（無ければ「すべての変更をまとめてコミット」の説明）。 */
	hint?: string;
	message: string;
	onChangeMessage: (text: string) => void;
	onCommit: () => void;
	/** 押せないときに押された（理由をトーストで出す）。 */
	onBlocked: (reason: string) => void;
	/** 下端の余白（セーフエリア。キーボードが出ているときは 0 にしてよい）。 */
	bottomInset: number;
	onLayout?: (event: LayoutChangeEvent) => void;
}) {
	const theme = useThemeColors();
	const press = () => {
		if (action.disabled) {
			if (action.reason !== undefined) {
				onBlocked(action.reason);
			}
			return;
		}
		haptic('commit');
		onCommit();
	};
	return (
		<View style={[styles.commitBar, { paddingBottom: space.md + bottomInset }]} onLayout={onLayout}>
			<View style={styles.commitRow}>
				{action.showInput ? (
					<CommitMessageInput message={message} onChangeMessage={onChangeMessage} editable={!action.busy} />
				) : (
					<View style={styles.commitOff}>
						<Text style={styles.commitOffText} numberOfLines={1}>コミットする変更はありません</Text>
					</View>
				)}
				<Pressable
					onPress={press}
					hitSlop={hitSlopToMinimum(COMMIT_BAR_CONTROL)}
					style={({ pressed }) => [styles.primary, { backgroundColor: theme.primary }, action.disabled ? styles.primaryOff : pressed ? styles.primaryPressed : undefined]}
					accessibilityRole="button"
					accessibilityLabel={action.label}
					accessibilityState={{ disabled: action.disabled, busy: action.busy }}
					accessibilityHint={action.reason}
				>
					<Text style={[styles.primaryText, { color: theme.onPrimary }]} numberOfLines={1}>{action.label}</Text>
				</Pressable>
			</View>
			<Text style={styles.commitHint}>{hint ?? 'ステージの操作は PC で行います。ここからは未追跡を含むすべての変更をまとめてコミットします。'}</Text>
		</View>
	);
}

/**
 * コミットメッセージの入力欄。**uncontrolled**（`value` を渡さない）。
 *
 * ソース管理の画面は読み直しのたびに描き直すので、`value` を渡すと日本語の変換中の文字へ値が書き戻され、
 * 確定前の文字が崩れる。打った文字は `onChangeMessage` で親へ流すだけにし、親が中身を変えたとき
 * （コミットできて空に戻したとき）だけ欄へ書き戻す。
 *
 * 複数行を書けるようにし、改行キーではコミットしない（変換の確定や改行のつもりの Enter で、
 * 書きかけのメッセージのままコミットされていた）。コミットは横の主ボタンだけで行う。
 */
function CommitMessageInput({ message, onChangeMessage, editable }: { message: string; onChangeMessage: (text: string) => void; editable: boolean }) {
	const inputRef = useRef<TextInput>(null);
	// 初めの文字は作られたときに 1 回だけ読む（コミットするものが無くなって欄が消え、また出たときは親の中身から始める）
	const [seed] = useState(message);
	// 欄が持っている文字（打鍵で親へ流した最後の値）。親の値がこれと違えば、親が書き換えたということ
	const shown = useRef(message);
	useEffect(() => {
		if (message !== shown.current) {
			shown.current = message;
			inputRef.current?.setNativeProps({ text: message });
		}
	}, [message]);
	return (
		<TextInput
			ref={inputRef}
			style={styles.commitInput}
			defaultValue={seed}
			onChangeText={text => {
				shown.current = text;
				onChangeMessage(text);
			}}
			placeholder="コミットメッセージ"
			placeholderTextColor={colors.textMuted}
			autoCapitalize="none"
			autoCorrect={false}
			multiline
			scrollEnabled
			editable={editable}
			accessibilityLabel="コミットメッセージ"
		/>
	);
}

/** コミットの一覧（モックの `.hrow`）。行を押すとそのコミットで変わったファイルを開閉する。 */
export function HistoryList({ log, now, commitFiles, onExpand, onOpenWeb, absolutePath }: {
	log: ScmLogResult;
	now: number;
	commitFiles: Readonly<Record<string, CommitFiles>>;
	onExpand: (hash: string) => void;
	onOpenWeb: ((hash: string) => void) | undefined;
	/** コミットの中のファイルの「絶対パスをコピー」（`useAbsolutePathOption`）。 */
	absolutePath?: (path: string) => AbsolutePathOption;
}) {
	const [expanded, setExpanded] = useState<string | undefined>(undefined);
	// 行の長押しのメニュー（ハッシュ・件名・ファイルのパスのコピー。Q548 案 A）。ネイティブのメニューが無いビルドではシート
	const menuOps = useMemo(() => contextMenuOps(), []);
	const menuSheet = useContextMenuSheet();
	return (
		<View>
			{menuSheet.sheet}
			{log.commits.map(commit => {
				const open = expanded === commit.hash;
				const detail = commitFiles[commit.hash];
				const commitMenu = buildCommitMenu(commit, { ...menuOps, ...(onOpenWeb !== undefined ? { openWeb: () => onOpenWeb(commit.hash) } : {}) });
				return (
					<View key={commit.hash} style={styles.historyItem}>
						<View style={styles.historyRowWrap}>
							<ContextMenu menu={commitMenu} style={styles.historyRowMenu}>
								<Pressable
									onPress={() => {
										haptic('move');
										setExpanded(open ? undefined : commit.hash);
										if (!open) {
											onExpand(commit.hash);
										}
									}}
									onLongPress={menuSheet.longPress(commitMenu)}
									style={({ pressed }) => [styles.historyRow, pressed ? styles.fileRowPressed : undefined]}
									accessibilityRole="button"
									accessibilityState={{ expanded: open }}
									accessibilityLabel={`${commit.subject}、変更されたファイル`}
								>
									<Icon icon={open ? ChevronDown : GitCommitHorizontal} size={iconSize.md} color={colors.textMuted} />
									<View style={styles.fileCol}>
										<Text style={styles.historySubject} numberOfLines={2}>{commit.subject}</Text>
										<Text style={styles.historyMeta} numberOfLines={1}>
											{`${commit.hash.slice(0, SHORT_HASH_LENGTH)} · ${commit.at !== undefined ? formatRelativeTime(commit.at, now) : commit.when}`}
										</Text>
									</View>
								</Pressable>
							</ContextMenu>
							{onOpenWeb !== undefined ? (
								<Pressable
									onPress={() => { onOpenWeb(commit.hash); }}
									style={({ pressed }) => [styles.webButton, pressed ? styles.fileRowPressed : undefined]}
									accessibilityRole="link"
									accessibilityLabel="ブラウザでコミットを開く"
								>
									<Icon icon={ExternalLink} size={iconSize.md} color={colors.textDim} />
								</Pressable>
							) : null}
						</View>
						{open ? (
							<View style={styles.commitFiles}>
								{detail === undefined || (detail.files === undefined && detail.error === undefined) ? <ActivityIndicator size="small" color={colors.textDim} style={styles.commitFilesSpinner} /> : null}
								{detail?.error !== undefined ? <Text style={styles.commitFilesError}>{`変更されたファイルを読み込めませんでした: ${detail.error}`}</Text> : null}
								{detail?.files !== undefined && detail.files.length === 0 ? <Text style={styles.historyMeta}>変更されたファイルはありません</Text> : null}
								{(detail?.files ?? []).map(file => {
									const meta = scmChangeMeta(commitFileKind(file.status), file.status);
									const fileMenu = buildCommitFileMenu({ path: file.path, ...(absolutePath !== undefined ? { absolute: absolutePath(file.path) } : {}) }, menuOps);
									const fallback = menuSheet.longPress(fileMenu);
									const body = (
										<>
											<Text style={[styles.symbolSmall, { color: meta.color }]}>{meta.symbol}</Text>
											<Text style={styles.commitFilePath} numberOfLines={1}>{file.path}</Text>
										</>
									);
									return (
										<ContextMenu key={`${file.status}${file.path}`} menu={fileMenu}>
											{fallback !== undefined
												? <Pressable onLongPress={fallback} style={styles.commitFileRow} accessibilityLabel={`${meta.label}: ${file.path}`} accessibilityHint="長押しでパスをコピーできます">{body}</Pressable>
												: <View style={styles.commitFileRow} accessibilityLabel={`${meta.label}: ${file.path}`}>{body}</View>}
										</ContextMenu>
									);
								})}
							</View>
						) : null}
					</View>
				);
			})}
		</View>
	);
}

/** コミットバーの入力欄と主ボタンの高さ（pt。モックの `.cmsg` `.cbtn`）。当たり判定は 44 に広げる。 */
const COMMIT_BAR_CONTROL = 42;
/** 主ボタンの最小幅（pt。モックの `.cbtn`）。 */
const PRIMARY_MIN_WIDTH = 88;
/** 状態の記号の列の幅（pt。モックの `.fst`）。 */
const SYMBOL_WIDTH = 24;
/** ブランチのカードの同期のボタンと PR の札の高さ（pt。当たり判定は 44 に広げる）。 */
const SYNC_BUTTON_HEIGHT = 30;
const PR_CHIP_HEIGHT = 26;

const styles = StyleSheet.create({
	card: {
		marginTop: space.lg,
		marginBottom: space.sm,
		padding: space.md,
		borderRadius: radius.card,
		backgroundColor: colors.panel,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
	},
	cardHead: {
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'space-between',
		gap: space.md,
	},
	branchLine: {
		flex: 1,
		minWidth: 0,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
	},
	branch: {
		flexShrink: 1,
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
		fontFamily: monoFamily,
	},
	sync: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	counts: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		gap: space.md,
		marginTop: space.sm,
	},
	countText: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	fileRow: {
		minHeight: 50,
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.sm,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	fileRowPressed: {
		backgroundColor: colors.panel,
	},
	dim: {
		opacity: 0.45,
	},
	symbol: {
		width: SYMBOL_WIDTH,
		textAlign: 'center',
		fontFamily: monoFamily,
		fontSize: type.meta,
		fontWeight: '600',
	},
	fileCol: {
		flex: 1,
		minWidth: 0,
	},
	fileName: {
		fontSize: type.body,
		color: colors.text,
	},
	fileSub: {
		fontSize: type.meta,
		color: colors.textMuted,
		marginTop: 2,
	},
	commitBar: {
		gap: space.xs,
		paddingTop: space.md,
		paddingHorizontal: space.lg,
		backgroundColor: colors.panel,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: colors.border,
	},
	commitRow: {
		flexDirection: 'row',
		// 欄が複数行に伸びても、主ボタンは下端（親指の届く側）にそろえる
		alignItems: 'flex-end',
		gap: space.sm,
	},
	commitInput: {
		flex: 1,
		minWidth: 0,
		minHeight: COMMIT_BAR_CONTROL,
		// 複数行は 4 行ぶんまで伸ばし、それより長ければ欄の中でスクロールする
		maxHeight: COMMIT_BAR_CONTROL + type.input * 1.3 * 3,
		paddingTop: (COMMIT_BAR_CONTROL - type.input * 1.3) / 2,
		paddingBottom: (COMMIT_BAR_CONTROL - type.input * 1.3) / 2,
		borderRadius: radius.input,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
		backgroundColor: colors.bg,
		paddingHorizontal: space.md,
		fontSize: type.input,
		color: colors.text,
	},
	commitOff: {
		flex: 1,
		minWidth: 0,
		minHeight: COMMIT_BAR_CONTROL,
		borderRadius: radius.input,
		borderWidth: 1,
		borderStyle: 'dashed',
		borderColor: colors.border,
		backgroundColor: colors.panel,
		alignItems: 'center',
		justifyContent: 'center',
		paddingHorizontal: space.md,
	},
	commitOffText: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.textMuted,
	},
	primary: {
		minWidth: PRIMARY_MIN_WIDTH,
		minHeight: COMMIT_BAR_CONTROL,
		borderRadius: radius.button,
		backgroundColor: colors.primary,
		alignItems: 'center',
		justifyContent: 'center',
		paddingHorizontal: space.md,
	},
	primaryPressed: {
		opacity: 0.8,
	},
	primaryOff: {
		opacity: 0.45,
	},
	primaryText: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.onPrimary,
	},
	commitHint: {
		fontSize: type.caption,
		lineHeight: 15,
		color: colors.textMuted,
	},
	historyItem: {
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	historyRowWrap: {
		flexDirection: 'row',
		alignItems: 'stretch',
	},
	historyRowMenu: {
		flex: 1,
		minWidth: 0,
	},
	historyRow: {
		flex: 1,
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.row,
		paddingVertical: space.row,
		minHeight: HIT_SIZE,
	},
	historySubject: {
		fontSize: type.body,
		fontWeight: '500',
		color: colors.text,
	},
	historyMeta: {
		fontSize: type.meta,
		color: colors.textMuted,
		fontFamily: monoFamily,
		marginTop: 2,
	},
	webButton: {
		width: HIT_SIZE,
		alignItems: 'center',
		justifyContent: 'center',
		borderRadius: radius.row,
	},
	commitFiles: {
		paddingLeft: space.xl + 2,
		paddingBottom: space.sm,
		gap: space.xs,
	},
	commitFilesSpinner: {
		alignSelf: 'flex-start',
	},
	commitFilesError: {
		fontSize: type.meta,
		color: colors.red,
	},
	commitFileRow: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
	},
	symbolSmall: {
		width: SYMBOL_WIDTH - space.xs,
		fontFamily: monoFamily,
		fontSize: type.meta,
		fontWeight: '600',
	},
	commitFilePath: {
		flex: 1,
		fontSize: type.meta,
		color: colors.textDim,
	},
	prChip: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		minHeight: PR_CHIP_HEIGHT,
		paddingHorizontal: space.sm,
		borderRadius: radius.pill,
		borderWidth: 1,
	},
	prChipText: {
		fontSize: type.meta,
		fontWeight: '600',
		fontFamily: monoFamily,
	},
	syncRow: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		alignItems: 'center',
		gap: space.sm,
		marginTop: space.sm,
	},
	syncText: {
		flexGrow: 1,
		flexShrink: 1,
		minWidth: 120,
		fontSize: type.meta,
		color: colors.textDim,
		fontFamily: monoFamily,
	},
	syncWarn: {
		color: colors.amber,
	},
	syncButton: {
		minHeight: SYNC_BUTTON_HEIGHT,
		minWidth: 64,
		paddingHorizontal: space.md,
		borderRadius: radius.button,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
		alignItems: 'center',
		justifyContent: 'center',
	},
	syncButtonText: {
		fontSize: type.meta,
		fontWeight: '600',
		color: colors.text,
	},
	fileRowWrap: {
		flexDirection: 'row',
		alignItems: 'stretch',
	},
	fileRowMain: {
		flex: 1,
		minWidth: 0,
	},
	stageButton: {
		width: HIT_SIZE,
		minHeight: HIT_SIZE,
		alignItems: 'center',
		justifyContent: 'center',
		borderRadius: radius.row,
	},
	stageCell: {
		borderRadius: 0,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: colors.border,
	},
	failure: {
		gap: space.xs,
		marginHorizontal: space.lg,
		marginBottom: space.sm,
		padding: space.md,
		borderRadius: radius.card,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.border,
		backgroundColor: colors.panel,
	},
	failureHead: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.sm,
	},
	failureTitle: {
		flex: 1,
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
	},
	failureNote: {
		fontSize: type.meta,
		color: colors.textDim,
	},
	failureToggle: {
		fontSize: type.meta,
		fontWeight: '600',
		paddingVertical: space.xs,
	},
	failureOutput: {
		maxHeight: 180,
		borderRadius: radius.input,
		backgroundColor: colors.bg,
		padding: space.sm,
	},
	failureOutputText: {
		fontSize: type.caption,
		lineHeight: 16,
		fontFamily: monoFamily,
		color: colors.textDim,
	},
	failureButtons: {
		flexDirection: 'row',
		flexWrap: 'wrap',
		gap: space.sm,
		marginTop: space.xs,
	},
	failureButton: {
		flexGrow: 1,
	},
	warningRow: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		gap: space.sm,
	},
	warningText: {
		flex: 1,
		fontSize: type.meta,
		lineHeight: 17,
		color: colors.text,
	},
	handoffDone: {
		color: colors.green,
	},
	handoffFailed: {
		color: colors.amber,
	},
});
