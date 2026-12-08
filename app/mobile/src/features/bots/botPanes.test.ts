// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test, vi } from 'vitest';

// homeSummary.ts → time.ts はフック（useNow）のために react-native を読む。使わないので差し替える（homeSummary.test.ts と同じ）
vi.mock('../../hooks/useAppIsActive.js', () => ({ useAppIsActive: () => true }));
import { countRunningAgents } from '../../attentionCount.js';
import { buildLastKnownSnapshot } from '../../lastKnownPcs.js';
import { defaultSessionTab } from '../../navigationTargets.js';
import { notificationDestination } from '../../notificationNavigation.js';
import { summarizeAgentCounts } from '../../pcAgentSources.js';
import type { WorkspaceState } from '../../store.js';
import { pcCardCounts } from '../home/homeSummary.js';
import { openSessionTarget } from '../links/openSessionTarget.js';
import { botPageTargetOf, withoutBotPanes } from './botPanes.js';
import { reviewSendTargets } from '../code/reviewNotes.js';
import { buildLiveActivityState, EMPTY_LIVE_MEMORY } from '../../liveActivityState.js';
import { redirectWidgetLink } from '../links/widgetLinks.js';

type Terminal = WorkspaceState['terminals'][number];

function terminal(terminalKey: string, extra: Partial<Terminal> = {}): Terminal {
	return { terminalKey, id: 1, windowId: 1, rendererGeneration: 1, title: terminalKey, ws: 'w1', ...extra };
}

const shell = terminal('shell');
const agent = terminal('agent', { agent: true, agentStatus: 'working' });
const botWorking = terminal('bot-working', { agent: true, agentStatus: 'working', botId: 'bot-1' });
const botWaiting = terminal('bot-waiting', { agent: true, agentStatus: 'permission', botId: 'bot-2' });
const botStarting = terminal('bot-starting', { botId: 'bot-3' });
const all = [shell, agent, botWorking, botWaiting, botStarting];
const bots = [{ id: 'bot-1' }, { id: 'bot-2' }, { id: 'bot-3' }];
const CARDS = ['bots.page.v1', 'bots.chat.v1', 'bots.chat.cards.v1'];

function workspace(terminals: Terminal[], capabilities = CARDS): WorkspaceState {
	return {
		protocolVersion: 4, desktopEpoch: 'e', revision: 1, complete: true, renderers: [], activeWs: 'w1',
		workspaces: [{ id: 'w1', sourceId: 'w1', windowId: 1, name: 'Repo' }], terminals, capabilities, bots: bots.map(bot => ({ ...bot, name: bot.id, agent: 'claude', faceColor: 'blue', faceShape: 'drop', paused: false, pinned: false, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'idle', lastActivityAt: 0 })),
	} as WorkspaceState;
}

describe('Bot のペインを普通のターミナルの一覧から外す', () => {
	test('一覧・既定のタブ・数から外し、開いているタブと要対応は残す', () => {
		expect({
			listed: withoutBotPanes(all).map(row => row.terminalKey),
			tabs: withoutBotPanes(all, undefined, { attention: false }).map(row => row.terminalKey),
			keepOpen: withoutBotPanes(all, 'bot-starting', { attention: false }).map(row => row.terminalKey),
			// 外すものが無ければ同じ配列を返す（参照で再描画を止めている画面のため）
			sameArray: (() => { const rows = [shell, agent]; return withoutBotPanes(rows) === rows; })(),
			defaultTab: defaultSessionTab([botWaiting, botStarting, shell]),
			running: countRunningAgents(all, []),
			counts: summarizeAgentCounts(all, []),
			card: pcCardCounts({ id: 'pc', connection: 'online', pcOnline: true, workspaces: 1, waiting: 0, running: 0 }, all, new Set()),
			lastKnown: buildLastKnownSnapshot('pc', { workspaces: [{ id: 'w1', name: 'Repo' }], activeWs: 'w1', terminals: all }, () => false, 0).spaces,
		}).toEqual({
			// 要対応の Bot のペインは一覧に残し（押すと Bot のページ）、セッションのタブの列には出さない
			listed: ['shell', 'agent', 'bot-waiting'],
			tabs: ['shell', 'agent'],
			keepOpen: ['shell', 'agent', 'bot-starting'],
			sameArray: true,
			defaultTab: { kind: 'terminal', terminalKey: 'shell' },
			running: 1,
			counts: { terminals: 3, waiting: 1, running: 1 },
			card: { spaces: 1, agents: 2, buckets: [{ bucket: 'waiting', count: 1 }, { bucket: 'working', count: 1 }] },
			lastKnown: [{ name: 'Repo', terminals: 3, waiting: 1, working: 1, review: 0, idle: 0 }],
		});
	});

	test('要対応の Bot のペインは、会話のタブで答えられる PC でだけ Bot のページへ向ける', () => {
		const latest = 'latest';
		expect({
			target: botPageTargetOf(botWaiting, bots, true),
			oldPc: botPageTargetOf(botWaiting, bots, false),
			unknownBot: botPageTargetOf(botWaiting, [{ id: 'bot-1' }], true),
			notBot: botPageTargetOf(agent, bots, true),
			notification: notificationDestination(workspace(all), 'pc', 'bot-waiting', 'w1', latest),
			notificationOldPc: notificationDestination(workspace(all, ['bots.page.v1']), 'pc', 'bot-waiting', 'w1', latest).spaceId,
			liveActivity: openSessionTarget({ ready: true, pcCount: 1, activePcId: 'pc', workspace: workspace(all) }),
		}).toEqual({
			target: { botId: 'bot-2' },
			oldPc: undefined,
			unknownBot: undefined,
			notBot: undefined,
			notification: { href: { pathname: '/pc/[pcId]/bot/[botId]', params: { pcId: 'pc', botId: 'bot-2', tab: 'chat' } }, spaceId: undefined },
			notificationOldPc: 'w1',
			liveActivity: { kind: 'bot', pcId: 'pc', botId: 'bot-2' },
		});
	});

	test('ウィジェット・Live Activity・レビューの送り先・リンクも同じ決まりに揃える', () => {
		const botPage = (pc: string, key: string) => (key === 'bot-waiting' ? `/pc/${pc}/bot/bot-2?tab=chat` : undefined);
		expect({
			review: reviewSendTargets(all, 'w1').map(target => target.terminalKey),
			live: buildLiveActivityState({ terminals: all, chats: new Map(), statusSince: new Map(), memory: EMPTY_LIVE_MEMORY, includeDetail: false, now: 0 }).runningCount,
			widgetBot: redirectWidgetLink('/widget/session', 'pc=pc&space=w1&terminal=bot-waiting', botPage),
			widgetAgent: redirectWidgetLink('/widget/session', 'pc=pc&space=w1&terminal=agent', botPage),
		}).toEqual({
			review: ['agent'],
			live: 1,
			widgetBot: '/pc/pc/bot/bot-2?tab=chat',
			widgetAgent: '/pc/pc/session/w1?tab=terminal%3Aagent',
		});
	});
});
