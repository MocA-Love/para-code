// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Eye, Monitor, Unplug } from 'lucide-react-native';
import { useAppStore } from '../../appState.js';
import { haptic } from '../../haptics.js';
import { useTerminalKeyInput } from '../../components/terminalKeyRow.js';
import { TermView } from '../../components/termView.js';
import { readClipboardText } from '../../nativeClipboard.js';
import { useParaToast } from '../../paraToast.js';
import { terminalSubmitPlan } from '../../terminalKeys.js';
import { terminalUrlDestination, type TerminalLinkTarget } from '../../terminalLinks.js';
import { colors, radius, space, type } from '../../theme.js';
import { Button, Icon, iconSize } from '../../ui/index.js';
import { AccessoryKeyBar } from '../session/commandDock.js';
import { LiveInputResync } from '../session/liveInputResync.js';
import { useTerminalDrafts } from '../session/terminalDrafts.js';
import { TerminalInputBar } from '../session/terminalInputBar.js';
import { liveInputEnabled, useTerminalLiveInputChoices } from '../session/terminalLiveInputChoice.js';
import { rexCanSend, type RexPaneState } from './rex.js';
import { rexFitNoticeCopy, rexFitNoticeOf, rexFitsToPhone } from './rexFit.js';
import { forgetRexFit, requestRexFit, resyncRexPane, retakeRexFit, sendRexInput, subscribeRexPane, useRexStore } from './rexStore.js';
import { rexPaneKey, type RexInput, type RexInputResult, type RexPaneRef } from './rexStream.js';

/**
 * Rex のペインのターミナルの部分（ライブ表示・入力・切断・つなぎ直し・見るだけ）。
 *
 * Para Code のターミナルの画面（`terminalPane.tsx`）の部品（`TermView`・`AccessoryKeyBar`・`TerminalInputBar`）を
 * そのまま使い、違うところだけを変える:
 *  - 既定では寸法を申告しない（Mac 側のペインの大きさを変えない）。表示は追従モード（Mac 側の桁数に合わせて文字を縮める）。
 *    PC の設定「スマホの大きさに合わせる」がオンなら、文字サイズの設定のまま入る桁・行を PC へ頼み、ペインをこの端末の
 *    大きさにする（`rexFit.ts`）。Mac の Rex などに取られたら縮めて表示に戻し、上に「Mac 側で操作中」を出す。
 *    合わせられなかったときも、上に理由と「スマホに合わせる」を出す
 *  - 「端末の幅」のキーを出さない。画像の添付も出さない（置き先のスペースが無い）
 *  - 入力は積み置かない。切断中は送らず、入力欄の文字は残し、つながっても自動では送らない
 *  - 切断・つなぎ直しの間は最後の画面を薄くして残し、上に案内を重ねる（表示は外さない）
 *  - 見るだけの端末には、キーの列と入力欄の代わりに 1 行の案内を出す
 */
export function RexTerminal({ paneRef, state, fitAllowed, draftKey, keyboardVisible, bottomInset, onReconnect }: {
	paneRef: RexPaneRef;
	state: RexPaneState;
	/** PC が「スマホの大きさに合わせる」に対応していて、設定がオンで、この端末が合わせてよい。 */
	fitAllowed: boolean;
	draftKey: string;
	keyboardVisible: boolean;
	bottomInset: number;
	onReconnect: () => void;
}) {
	const canSend = rexCanSend(state);
	// キーボードの開閉で表示の高さを変えない（追従モードは高さで文字の大きさを決め直すので、開閉のたびに字が跳ねる）。
	// 枠だけを縮めて下端で揃え、はみ出した上側を切る（terminalPane.tsx と同じ）
	const [outputHeight, setOutputHeight] = useState(0);
	const onFrameLayout = (event: LayoutChangeEvent) => {
		const next = event.nativeEvent.layout.height;
		if (!keyboardVisible || next > outputHeight) {
			setOutputHeight(next);
		}
	};
	const stale = state === 'down' || state === 'retry';

	// スマホの大きさに合わせる（譲った・合わせられないときは縮めて表示する）
	const fitStatus = useRexStore(s => s.fits[rexPaneKey(paneRef)]);
	const fitNotice = rexFitNoticeOf(fitStatus);
	const fitsToPhone = rexFitsToPhone({ pcSupportsFit: fitAllowed, listFit: fitAllowed, paneState: state, status: fitStatus });
	const fontSize = useAppStore(s => s.terminalPrefs.fontSize);
	// 合わせてよくなくなった（設定がオフ・見るだけ）ら、PC に元の大きさへ戻してもらう
	useEffect(() => {
		if (!fitAllowed) {
			requestRexFit(paneRef, undefined);
		}
	}, [fitAllowed, paneRef]);
	// 画面が閉じた・別のペインへ替えたら、合わせたい寸法と譲った印を忘れる（PC は閉じたことで手放す）
	useEffect(() => () => forgetRexFit(paneRef), [paneRef]);
	// 測った格子を頼む。譲った間は測らない（fontSize を渡さない）ので届かない
	const onGridChange = (grid: { readonly cols: number; readonly rows: number } | undefined) => {
		if (grid !== undefined) {
			requestRexFit(paneRef, grid);
		}
	};
	const subscribe = useMemo(() => (listener: Parameters<typeof subscribeRexPane>[1]) => subscribeRexPane(paneRef, listener), [paneRef]);
	const resync = useMemo(() => () => resyncRexPane(paneRef), [paneRef]);

	const input = useTerminalDrafts(s => s.drafts[draftKey] ?? '');
	const setInput = (next: string | ((current: string) => string)) => useTerminalDrafts.getState().update(draftKey, next);
	const [enterless, setEnterless] = useState(false);
	const liveChosen = useTerminalLiveInputChoices(s => liveInputEnabled(s.choices, draftKey));
	useEffect(() => useTerminalLiveInputChoices.getState().load(), []);
	// 送れない間はライブ入力の枠を出さない（入力欄の書きかけを見せ、送れないことをはっきりさせる）
	const live = liveChosen && canSend;
	const [submitting, setSubmitting] = useState(false);
	const [liveResetKey, setLiveResetKey] = useState(0);
	const [liveResync] = useState(() => new LiveInputResync(() => setLiveResetKey(key => key + 1)));
	useEffect(() => liveResync.setReady(canSend), [liveResync, canSend]);

	const deliverResult = async (payload: RexInput): Promise<RexInputResult> => (canSend ? sendRexInput(paneRef, payload) : 'failed');
	const deliver = async (payload: RexInput): Promise<boolean> => (await deliverResult(payload)) === 'sent';
	const settleKeys = (accepted: boolean) => {
		liveResync.settle(accepted);
		if (!accepted) {
			useParaToast.getState().show({ key: 'rex-keys-dropped', text: 'Rex のペインにつながっていないため、キーを送れませんでした', icon: 'alert-circle-outline', tone: 'warn' }, 1_900);
		}
	};
	const send = (data: string) => { void deliver({ kind: 'keys', data }).then(settleKeys); };
	const sendArrow = (key: 'up' | 'down' | 'left' | 'right') => { void deliver({ kind: 'arrow', key }).then(settleKeys); };
	const keyInput = useTerminalKeyInput({ send, sendArrow, resetKey: draftKey });

	const onChangeInput = (next: string) => {
		const accepted = keyInput.filterComposerText(input, next);
		if (accepted !== undefined) {
			setInput(accepted);
		}
	};
	const submit = async () => {
		if (submitting || !canSend) {
			return;
		}
		setSubmitting(true);
		const submitted = input;
		const plan = terminalSubmitPlan(submitted, enterless);
		const result = plan.kind === 'enter'
			? await deliverResult({ kind: 'keys', data: '\r' })
			: await deliverResult({ kind: 'text', text: plan.text, execute: plan.execute });
		if (result !== 'failed') {
			setInput(current => current === submitted ? '' : current);
		}
		if (result === 'partial') {
			// 貼り付けは届いた。入力欄を空にし（送り直すと二重に貼り付く）、Enter が届かなかったことを知らせる
			haptic('error');
			useParaToast.getState().show({ key: 'rex-enter-dropped', text: '文字は届きましたが、Enter は送れませんでした', sub: '画面を確かめてから Enter を押してください', icon: 'alert-circle-outline', tone: 'warn' }, 3_500);
		} else if (result === 'failed') {
			// 届かなかった。入力欄の文字は残す（つながっても自動では送らない）
			haptic('error');
		}
		setSubmitting(false);
	};
	const sendLiveText = (text: string): boolean => {
		if (text.length === 1) {
			const filtered = keyInput.filterComposerText('', text);
			if (filtered === undefined) {
				return true;
			}
		}
		send(text);
		return false;
	};
	const paste = async () => {
		const text = await readClipboardText();
		if (text.length === 0) {
			return;
		}
		if (live) {
			void deliver({ kind: 'text', text, execute: false }).then(settleKeys);
		} else {
			setInput(current => current + text);
		}
	};
	// Rex のペインにはスペースが無いので、ファイルのリンクと PC の中の URL は開かない。外の URL だけ Safari で開く
	const openLink = (link: TerminalLinkTarget) => {
		if (link.kind === 'url' && terminalUrlDestination(link.url) === 'external') {
			void Linking.openURL(link.url).catch(() => { /* 開けない URL は無視 */ });
		}
	};

	return (
		<View style={styles.root}>
			{fitNotice !== undefined && fitAllowed ? (
				<View style={styles.yieldBar} accessibilityRole="summary">
					<Icon icon={Monitor} size={iconSize.sm} color={colors.textMuted} />
					<View style={styles.yieldText}>
						<Text style={styles.yieldTitle} numberOfLines={1}>{rexFitNoticeCopy(fitNotice).title}</Text>
						<Text style={styles.yieldBody} numberOfLines={2}>{rexFitNoticeCopy(fitNotice).body}</Text>
					</View>
					<Button size="sm" variant="secondary" label="スマホに合わせる" disabled={!canSend} onPress={() => { haptic('move'); retakeRexFit(paneRef); }} />
				</View>
			) : null}
			<View style={styles.frame} onLayout={onFrameLayout}>
				<View style={[styles.output, outputHeight > 0 ? { height: outputHeight } : styles.fill, stale ? styles.outputStale : undefined]}>
					<TermView
						key={paneRef.paneId}
						output=""
						subscribe={subscribe}
						onNeedResync={resync}
						// 合わせる間だけ文字サイズを渡し（固定モード）、入る桁・行を PC へ頼む。それ以外は渡さない
						// （追従モード。Mac 側の大きさに合わせて縮める）。
						// TUI のスワイプでのスクロールは送らない（Rex 連携の取り決めにスクロールが無い）
						fontSize={fitsToPhone ? fontSize : undefined}
						onGridChange={onGridChange}
						onOpenLink={openLink}
					/>
				</View>
				{state === 'connecting' ? (
					<View style={styles.overlayWrap} pointerEvents="none">
						<View style={styles.overlay}>
							<ActivityIndicator color={colors.textDim} />
							<Text style={styles.overlayTitle}>画面を読み込んでいます…</Text>
						</View>
					</View>
				) : null}
				{state === 'down' ? (
					<View style={styles.overlayWrap} pointerEvents="box-none">
						<View style={styles.overlay}>
							<View style={styles.overlayHead}>
								<Icon icon={Unplug} size={iconSize.sm} color={colors.amber} />
								<Text style={styles.overlayTitle}>接続が切れました</Text>
							</View>
							<Text style={styles.overlayBody}>表示は最後に受け取った画面です。Mac のプロセスは動き続けています。</Text>
							<Button size="sm" variant="secondary" label="つなぎ直す" onPress={onReconnect} />
						</View>
					</View>
				) : null}
				{state === 'retry' ? (
					<View style={styles.overlayWrap} pointerEvents="none">
						<View style={styles.overlay}>
							<View style={styles.overlayHead}>
								<ActivityIndicator size="small" color={colors.amber} />
								<Text style={styles.overlayTitle}>つなぎ直しています…</Text>
							</View>
							<Text style={styles.overlayBody}>つながったら最新の画面を取り直します。入力欄の文字は送り直しません。</Text>
						</View>
					</View>
				) : null}
			</View>
			{state === 'view' ? (
				<View style={styles.viewOnly} accessibilityRole="text">
					<Icon icon={Eye} size={iconSize.sm} color={colors.textMuted} />
					<Text style={styles.viewOnlyText}>見るだけです。この端末からは入力できません。</Text>
				</View>
			) : (
				<>
					<AccessoryKeyBar
						keyboardVisible={keyboardVisible}
						phoneWidth={false}
						live={live}
						ctrlLatched={keyInput.ctrlLatched}
						onKey={keyInput.pressKey}
						onToggleLive={() => useTerminalLiveInputChoices.getState().choose(draftKey, !liveChosen)}
						onPaste={() => { void paste(); }}
						disabled={!canSend}
					/>
					<TerminalInputBar
						live={live}
						liveResetKey={liveResetKey}
						liveConnected={canSend}
						input={input}
						onChangeInput={onChangeInput}
						onSubmit={() => { void submit(); }}
						submitting={submitting}
						enterless={enterless}
						onToggleEnterless={() => setEnterless(value => !value)}
						uploading={false}
						onLiveText={sendLiveText}
						onLiveKey={data => send(data)}
						onLiveArrow={sendArrow}
						{...(canSend ? {} : { heldNote: 'つながっても自動では送りません' })}
					/>
				</>
			)}
			<View style={[styles.bottom, { height: bottomInset }]} />
		</View>
	);
}

const styles = StyleSheet.create({
	root: {
		flex: 1,
		minHeight: 0,
		backgroundColor: colors.terminalBg,
	},
	frame: {
		flex: 1,
		minHeight: 0,
		justifyContent: 'flex-end',
		overflow: 'hidden',
	},
	output: {
		backgroundColor: colors.terminalBg,
	},
	fill: {
		flex: 1,
	},
	outputStale: {
		opacity: 0.45,
	},
	overlayWrap: {
		position: 'absolute',
		top: 0,
		left: 0,
		right: 0,
		bottom: 0,
		alignItems: 'center',
		justifyContent: 'center',
		padding: space.lg,
	},
	// iPad の広い幅で横に伸びすぎないよう、幅は絶対値で抑える。
	overlay: {
		maxWidth: 360,
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.md,
		paddingHorizontal: space.lg,
		borderRadius: radius.panel,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: colors.borderStrong,
		backgroundColor: colors.panel,
	},
	overlayHead: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
	},
	overlayTitle: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
	},
	overlayBody: {
		fontSize: type.caption,
		color: colors.textDim,
		textAlign: 'center',
	},
	viewOnly: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.md,
		paddingHorizontal: space.lg,
		borderTopWidth: 1,
		borderTopColor: colors.border,
		backgroundColor: colors.panel,
	},
	viewOnlyText: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textMuted,
	},
	bottom: {
		backgroundColor: colors.panel,
	},
	yieldBar: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.sm,
		paddingHorizontal: space.md,
		borderBottomWidth: 1,
		borderBottomColor: colors.border,
		backgroundColor: colors.panel,
	},
	yieldText: {
		flex: 1,
		minWidth: 0,
		gap: 2,
	},
	yieldTitle: {
		fontSize: type.caption,
		fontWeight: '600',
		color: colors.text,
	},
	yieldBody: {
		fontSize: type.badge,
		color: colors.textMuted,
	},
});
