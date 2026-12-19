// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { Fragment, memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Server, SquareTerminal } from 'lucide-react-native';
import { haptic } from '../../haptics.js';
import { PointerHover } from '../../ipad/pointerHover.js';
import { monoFamily } from '../../monoFont.js';
import { colors, space, type } from '../../theme.js';
import { AgentSpinner, Icon, iconSize } from '../../ui/index.js';
import { agentDisplayName } from '../../agentKind.js';
import { agentStatusKind, agentStatusLabel } from '../../agentStatus.js';
import { AgentLogo } from '../pc/agentLogo.js';
import { RowSeparator } from '../pc/agentListRow.js';
import { SectionToggle } from '../pc/pcListParts.js';
import { REX_SECTION_KEY, rexPaneTitle, rexSectionNoticeText, type RexPaneRow, type RexSectionModel } from './rex.js';

/**
 * PC の画面の「Rex」の節（モックの案 A）。見出しの右に「この Mac」の札、中はセッションごとの小見出しと
 * ペインの行。ウィンドウの段は作らず、行の補足（「editor · ペイン 1」）に畳む。
 *
 * 一覧は全件を出し、行に画面の縮小表示は出さない（画面の配信は開いたペインだけ）。状態の点は、Claude Code・Codex が
 * 動いているペインにだけ出す（PC が手前のプロセスと会話の写しから決める。ほかのペインは Rex の公開の機能では取れない）。
 *
 * 開閉は PC の画面の段と同じ保存先（`collapsed`・`onToggle`）を使う。節の鍵は `rex`、セッションは `rex:…`。
 */
export const RexSection = memo(function RexSection({ model, collapsed, onToggle, currentPaneId, onOpen }: {
	model: RexSectionModel;
	collapsed: ReadonlySet<string>;
	onToggle: (key: string) => void;
	/** iPad の 2 列で詳細の列に出ているペイン（行に印を付ける）。 */
	currentPaneId?: string | undefined;
	onOpen: (row: RexPaneRow) => void;
}) {
	if (model.kind === 'hidden') {
		return null;
	}
	const sectionCollapsed = collapsed.has(REX_SECTION_KEY);
	return (
		<View>
			<View style={styles.divider} />
			<SectionToggle
				title="Rex"
				count={model.kind === 'list' ? model.total : 0}
				collapsed={sectionCollapsed}
				onToggle={() => onToggle(REX_SECTION_KEY)}
				tag={model.hostLabel}
				top
			/>
			{sectionCollapsed ? null : model.kind === 'notice' ? (
				<View style={styles.notice} accessibilityRole="text">
					<Icon icon={Server} size={iconSize.sm} color={colors.textMuted} />
					<Text style={styles.noticeText} numberOfLines={2}>{rexSectionNoticeText(model.notice)}</Text>
				</View>
			) : model.blocks.map(block => {
				const blockCollapsed = collapsed.has(block.key);
				return (
					<View key={block.key}>
						<SectionToggle
							title={block.session.name}
							count={block.rows.length}
							collapsed={blockCollapsed}
							onToggle={() => onToggle(block.key)}
							icon="terminal"
							indent
						/>
						{blockCollapsed ? null : block.rows.map((row, index) => (
							<Fragment key={row.pane.id}>
								{index > 0 ? <RowSeparator /> : null}
								<RexPaneListRow row={row} current={row.pane.id === currentPaneId} onOpen={onOpen} />
							</Fragment>
						))}
					</View>
				);
			})}
		</View>
	);
});

const RexPaneListRow = memo(function RexPaneListRow({ row, current, onOpen }: { row: RexPaneRow; current: boolean; onOpen: (row: RexPaneRow) => void }) {
	const title = rexPaneTitle(row.pane);
	const command = row.pane.command;
	const agent = row.pane.agent;
	const agentLine = agent !== undefined ? rexAgentLine(agent) : undefined;
	return (
		<PointerHover effect="tint" cornerRadius={0}>
			<Pressable
				style={({ pressed }) => [styles.row, current ? styles.rowCurrent : undefined, pressed ? styles.rowPressed : undefined]}
				onPress={() => { haptic('move'); onOpen(row); }}
				accessibilityRole="button"
				accessibilityLabel={`Rex のペイン ${title}、${row.meta}${agentLine !== undefined ? `、${agentLine}` : command !== undefined ? `、${command}` : ''}`}
			>
				<View style={styles.indicator}>
					{agent !== undefined ? <AgentSpinner kind={agentStatusKind(agent.status)} /> : <Icon icon={SquareTerminal} size={iconSize.sm} color={colors.textDim} />}
				</View>
				<View style={styles.main}>
					<Text style={styles.name} numberOfLines={1}>{title}</Text>
					<View style={styles.metaRow}>
						<Text style={styles.meta} numberOfLines={1}>{row.meta}</Text>
						{agent === undefined && command !== undefined && command.length > 0 ? <Text style={styles.command} numberOfLines={1}>{command}</Text> : null}
					</View>
					{agent !== undefined && agentLine !== undefined ? (
						<View style={styles.agentRow}>
							<AgentLogo kind={agent.kind} size={AGENT_LOGO_SIZE} />
							<Text style={styles.agentLabel} numberOfLines={1}>{agentLine}</Text>
						</View>
					) : null}
				</View>
			</Pressable>
		</PointerHover>
	);
});

const INDICATOR_WIDTH = 20;
const AGENT_LOGO_SIZE = 12;

/** エージェントの行の補足（「Claude Code · 作業中」。終わった後は「Claude Code · 終了」）。 */
function rexAgentLine(agent: NonNullable<RexPaneRow['pane']['agent']>): string {
	const name = agentDisplayName(agent.kind) ?? agent.kind;
	if (!agent.running) {
		return `${name} · 終了`;
	}
	if (agent.unavailable === 'ambiguous') {
		return `${name} · 同じフォルダで複数動いているため、会話を特定できません`;
	}
	return agent.status !== undefined ? `${name} · ${agentStatusLabel(agent.status)}` : name;
}

const styles = StyleSheet.create({
	divider: {
		height: 1,
		marginTop: space.md,
		backgroundColor: colors.border,
	},
	notice: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		paddingVertical: space.row,
		paddingHorizontal: space.lg,
	},
	noticeText: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textMuted,
	},
	row: {
		flexDirection: 'row',
		alignItems: 'flex-start',
		paddingVertical: space.row,
		paddingLeft: space.lg + space.md,
		paddingRight: space.lg,
		// PC の画面の行と同じく、印の線のぶんを常に空ける
		borderLeftWidth: 2,
		borderLeftColor: 'transparent',
	},
	rowCurrent: {
		backgroundColor: colors.panel,
		borderLeftColor: colors.textDim,
	},
	rowPressed: {
		backgroundColor: colors.raised,
	},
	indicator: {
		width: INDICATOR_WIDTH,
		alignItems: 'center',
		paddingTop: 2,
		marginRight: space.sm,
	},
	main: {
		flex: 1,
		minWidth: 0,
	},
	name: {
		fontSize: type.body,
		fontWeight: '600',
		color: colors.text,
	},
	metaRow: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.sm,
		marginTop: 2,
		minWidth: 0,
	},
	meta: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textDim,
	},
	agentRow: {
		flexDirection: 'row',
		alignItems: 'center',
		gap: space.xs,
		marginTop: 2,
		minWidth: 0,
	},
	agentLabel: {
		flexShrink: 1,
		fontSize: type.caption,
		color: colors.textMuted,
	},
	command: {
		flexShrink: 2,
		fontSize: type.caption,
		fontFamily: monoFamily,
		color: colors.textMuted,
	},
});
