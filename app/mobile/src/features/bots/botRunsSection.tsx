// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAppStore } from '../../appState.js';
import { haptic } from '../../haptics.js';
import { useParaToast } from '../../paraToast.js';
import { PcCapability, pcHasCapability } from '../../pcCompat.js';
import { colors, radius, space, type } from '../../theme.js';
import { useNow } from '../../time.js';
import { BottomDrawer, Button, ConfirmDrawer, DrawerTitle, ListGroup, ListRow, SectionHeader } from '../../ui/index.js';
import { SettingsSwitch } from '../settings/settingsScaffold.js';
import {
	botRunCanCancel,
	botRunCanToggle,
	botRunClock,
	botRunGroups,
	botRunLastLine,
	botRunRefusalText,
	botRunToolsLabel,
	botRunWhenLine,
	type BotRun,
	type BotRunAction,
} from './botRuns.js';
import { actOnBotRun, refreshBotRuns, useBotRuns } from './botRunsStore.js';
import { BotHeldChoice, newBotOpId } from './bots.js';
import { botKey } from './botStore.js';

/** 確かめてから送り直す操作（閉じても消えない控え）。 */
interface HeldAct {
	readonly runId: string;
	readonly action: BotRunAction;
	readonly opId: string;
}

/**
 * Bot のページの設定のタブの「定期実行」の節（`bots.runs.v1` の PC だけ。モックの画面 3 の案 A）。
 * 一覧は Bot の定期実行と一回きりのタイマー。スイッチで止める・再開する。行を押すと、時刻・頼んでいること・前の結果を
 * 読むシートが開き、まだ走っていないタイマーはそこで取りやめられる。作る・中身を変える・今すぐ走らせるは PC だけ。
 * 幅は列に合わせる（iPad では詳細の列の幅で収まる）。
 */
export function BotRunsSection({ pcId, botId, botName }: { pcId: string; botId: string; botName: string }) {
	const supported = useAppStore(s => pcHasCapability(s.workspace, PcCapability.BotsRuns));
	const connected = useAppStore(s => s.pcs.find(candidate => candidate.id === pcId)?.connection === 'online');
	const runs = useBotRuns(s => s.runs[botKey(pcId, botId)]);
	const failed = useBotRuns(s => s.failed[botKey(pcId, botId)] === true);
	const now = useNow();
	const [busy, setBusy] = useState<string | undefined>(undefined);
	const [openId, setOpenId] = useState<string | undefined>(undefined);
	// 確認のシートの中身（閉じる途中も同じ文のまま出す）と、確かめたら送り直す操作
	const [confirm, setConfirm] = useState<{ readonly visible: boolean; readonly title: string; readonly detail: string; readonly label: string; readonly destructive: boolean }>({ visible: false, title: '', detail: '', label: '', destructive: false });
	const held = useRef(new BotHeldChoice<HeldAct>());
	// 結果のシートを閉じ切ってから開く確認（シートの上にシートを重ねない）
	const afterSheet = useRef<(() => void) | undefined>(undefined);

	useEffect(() => {
		if (supported && connected) {
			void refreshBotRuns(pcId, botId);
		}
	}, [pcId, botId, supported, connected]);

	if (!supported) {
		return null;
	}

	const send = async (act: HeldAct, confirmed: boolean) => {
		setBusy(act.runId);
		const result = await actOnBotRun(pcId, botId, act.runId, act.action, confirmed, act.opId);
		setBusy(undefined);
		if (!result.ok) {
			useParaToast.getState().show({ key: `bot-run-${act.runId}`, text: act.action === 'cancel' ? '取りやめられませんでした' : '切り替えられませんでした', sub: botRunRefusalText(result.code, result.message), icon: 'alert-circle-outline', tone: 'warn' }, 3_500);
			return;
		}
		if (result.value.kind === 'confirm') {
			const run = runs?.find(candidate => candidate.id === act.runId);
			held.current.hold(act);
			setConfirm({ visible: true, title: `${run?.name ?? '定期実行'} を有効にしますか`, detail: result.value.detail, label: '有効にする', destructive: true });
			return;
		}
		haptic('success');
	};
	const toggle = (run: BotRun, enabled: boolean) => void send({ runId: run.id, action: enabled ? 'enable' : 'disable', opId: newBotOpId() }, false);
	const askCancel = (run: BotRun) => {
		held.current.hold({ runId: run.id, action: 'cancel', opId: newBotOpId() });
		setConfirm({ visible: true, title: `タイマー「${run.name}」を取りやめますか`, detail: `${run.at !== undefined ? botRunClock(run.at, now) : ''} に走る予定でした。取りやめると一覧から消え、走りません。`, label: '取りやめる', destructive: true });
	};

	const list = runs ?? [];
	const groups = botRunGroups(list);
	const open = openId !== undefined ? list.find(run => run.id === openId) : undefined;
	const row = (run: BotRun) => {
		const last = botRunLastLine(run, now);
		return (
			<ListRow
				key={run.id}
				label={run.kind === 'once' ? `一回きり: ${run.name}` : run.name}
				hint={last !== undefined ? `${botRunWhenLine(run, now)}\n${last}` : botRunWhenLine(run, now)}
				loading={busy === run.id}
				onPress={() => { haptic('move'); setOpenId(run.id); }}
				accessibilityLabel={`${run.name} の結果を開く`}
				trailing={botRunCanToggle(run) ? (
					<SettingsSwitch value={run.enabled} disabled={busy !== undefined} onValueChange={value => toggle(run, value)} accessibilityLabel={`${run.name} を走らせる`} />
				) : 'chevron'}
			/>
		);
	};

	return (
		<View style={styles.group}>
			<SectionHeader title="定期実行" {...(runs !== undefined ? { count: groups.upcoming.length } : {})} />
			{runs === undefined ? (
				<Text style={styles.note}>{failed ? '読めませんでした。PC とのつながりを確かめてください。' : '読み込んでいます…'}</Text>
			) : groups.upcoming.length === 0 ? (
				<Text style={styles.note}>定期実行と一回きりのタイマーはありません。</Text>
			) : (
				<ListGroup>{groups.upcoming.map(row)}</ListGroup>
			)}
			{groups.done.length > 0 ? (
				<>
					<SectionHeader title="済んだタイマー" count={groups.done.length} />
					<ListGroup>{groups.done.map(row)}</ListGroup>
				</>
			) : null}
			<Text style={styles.note}>作るのと時刻・中身を変えるのは PC です。止めても、走っている回は PC で止めるまで続きます。</Text>
			<BottomDrawer
				visible={open !== undefined}
				onClose={() => setOpenId(undefined)}
				onAfterClose={() => {
					const next = afterSheet.current;
					afterSheet.current = undefined;
					next?.();
				}}
				accessibilityLabel="定期実行の結果"
			>
				{open !== undefined ? <RunSheet run={open} botName={botName} now={now} busy={busy === open.id} onToggle={enabled => {
					// 確かめが要るときは確認のシートを開くので、結果のシートを閉じ切ってから送る
					afterSheet.current = () => toggle(open, enabled);
					setOpenId(undefined);
				}} onCancel={() => {
					afterSheet.current = () => askCancel(open);
					setOpenId(undefined);
				}} /> : null}
			</BottomDrawer>
			<ConfirmDrawer
				visible={confirm.visible}
				title={confirm.title}
				message={confirm.detail}
				confirmLabel={confirm.label}
				destructive={confirm.destructive}
				onConfirm={() => {
					const act = held.current.take();
					if (act !== undefined) {
						void send(act, act.action !== 'cancel');
					}
				}}
				onCancelled={() => held.current.take()}
				onClose={() => setConfirm(current => ({ ...current, visible: false }))}
			/>
		</View>
	);
}

/** 行を押すと開くシートの中身（時刻・頼んでいること・前の結果と、切り替え・取りやめ）。 */
function RunSheet({ run, botName, now, busy, onToggle, onCancel }: { run: BotRun; botName: string; now: number; busy: boolean; onToggle: (enabled: boolean) => void; onCancel: () => void }) {
	const last = run.lastRun;
	return (
		<View style={styles.sheet}>
			<DrawerTitle title={run.name} />
			<Text style={styles.meta}>{`${botName} · ${botRunWhenLine(run, now)} · ${botRunToolsLabel(run.tools)}`}</Text>
			{run.prompt.length > 0 ? (
				<View style={styles.block}>
					<Text style={styles.blockLabel}>頼んでいること</Text>
					<Text style={styles.blockText} selectable>{run.prompt}</Text>
				</View>
			) : null}
			<View style={styles.block}>
				<Text style={styles.blockLabel}>{last !== undefined ? (last.finishedAt !== undefined ? `前の結果 · ${botRunClock(last.finishedAt, now)} ${last.label}` : `前の結果 · ${last.label}`) : '前の結果'}</Text>
				<Text style={styles.blockText} selectable>{last?.lastMessage ?? (last !== undefined ? '（最後の発言はありません）' : 'まだ走っていません。')}</Text>
			</View>
			{run.agentReviewPending && !run.enabled ? <Text style={styles.warn}>エージェントが作った定期実行です。有効にするときに確かめます。</Text> : null}
			<View style={styles.buttons}>
				{botRunCanToggle(run) ? (
					<Button label={run.enabled ? '止める' : '再開する'} size="sm" variant="secondary" style={styles.flex} loading={busy} disabled={busy} onPress={() => onToggle(!run.enabled)} />
				) : null}
				{botRunCanCancel(run) ? <Button label="取りやめる" size="sm" variant="danger" style={styles.flex} disabled={busy} onPress={onCancel} /> : null}
			</View>
			<Text style={styles.note}>結果は PC の Bot のページの会話の欄にもカードで出ます。</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	group: {
		gap: space.sm,
	},
	note: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	warn: {
		fontSize: type.caption,
		color: colors.amber,
	},
	sheet: {
		gap: space.md,
		paddingBottom: space.md,
	},
	meta: {
		fontSize: type.caption,
		color: colors.textDim,
	},
	block: {
		gap: space.xs,
		padding: space.md,
		borderRadius: radius.group,
		borderWidth: 1,
		borderColor: colors.border,
		backgroundColor: colors.panel,
	},
	blockLabel: {
		fontSize: type.caption,
		color: colors.textMuted,
	},
	blockText: {
		fontSize: type.label,
		color: colors.text,
	},
	buttons: {
		flexDirection: 'row',
		gap: space.sm,
	},
	flex: {
		flex: 1,
	},
});
