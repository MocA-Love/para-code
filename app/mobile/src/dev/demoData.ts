// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { botFileKey, botKey, useBotPages } from '../features/bots/botStore.js';
import { useBotRuns } from '../features/bots/botRunsStore.js';
import type { MobileBot } from '../features/bots/bots.js';
import { useHumanAsks } from '../features/humanAsks/humanAskStore.js';
import type { HumanAsk } from '../features/humanAsks/humanAsks.js';
import { useAppStore, usePcAgentSources, usePcNotifications, usePcResources } from '../appState.js';
import { pcSourceKey } from '../features/usage/usageAggregate.js';
import { useUsageStore } from '../features/usage/usageStore.js';
import { countRunningAgents } from '../attentionCount.js';
import type { AgentChatState, UsageDashboardResult, WorkspaceState } from '../store.js';
import { localDateKey } from '../usageFormat.js';
import { installRexDemo } from './rexDemo.js';

/**
 * 開発ビルド専用: PC とペアリングしていないシミュレータで画面を確かめるための見本のデータ。
 *
 * ストアに「接続中の MacBook Pro」と「オフラインの Mac mini」、3つのスペースと7つのターミナル、
 * 許可待ち・質問・実行中などの会話を入れる。PC とはつながっていないので、送信や要求は届かない
 * （画面の並びと動きを見るためのもの）。呼ぶのはデバッガから（`globalThis.__paraDev.demo()`。
 * `src/devProbe.tsx`）。`__DEV__` でなければ何もしない。データはすべて架空。
 */

const MBP = 'demo-mbp';
const MINI = 'demo-mini';

const terminal = (id: number, key: string, title: string, ws: string, agentStatus?: string, agent = true): WorkspaceState['terminals'][number] => ({
	terminalKey: key,
	id,
	windowId: 1,
	rendererGeneration: 1,
	title,
	ws,
	agent,
	...(agent ? { agentToken: `token-${key}` } : {}),
	...(agentStatus !== undefined ? { agentStatus } : {}),
	cols: 120,
	rows: 40,
});

function demoWorkspace(): WorkspaceState {
	return {
		protocolVersion: 4,
		desktopEpoch: 'demo-epoch',
		revision: 1,
		complete: true,
		renderers: [{ windowId: 1, rendererGeneration: 1, ready: true }],
		activeWs: 'ws-para',
		workspaces: [
			// PC の「スペース」の一覧のセクション（state.sections.v1）: 仕事（para-code・web-app）と趣味（docs）、para-code の中に「進行中」
			{ id: 'ws-para', sourceId: 'src-para', windowId: 1, name: 'para-code', color: '#a78bfa', branch: 'feat/auth', note: { open: 3, done: 2 }, section: { id: 'sec-work', name: '仕事', color: '#3b82f6' } },
			{ id: 'ws-para-diff', sourceId: 'src-para-diff', windowId: 1, name: '✦ diff-colors', color: '#a78bfa', branch: 'feat/diff-colors', parent: 'ws-para', spaceSection: { id: 'ssec-doing', name: '進行中' } },
			{ id: 'ws-web', sourceId: 'src-web', windowId: 1, name: 'web-app', color: '#22c55e', branch: 'fix/types', section: { id: 'sec-work', name: '仕事', color: '#3b82f6' } },
			{ id: 'ws-docs', sourceId: 'src-docs', windowId: 1, name: 'docs', color: '#eab308', branch: 'main', section: { id: 'sec-hobby', name: '趣味', color: '#22c55e' } },
		],
		terminals: [
			terminal(1, 'demo-auth', '認証フローの整理', 'ws-para', 'permission'),
			terminal(2, 'demo-relay', 'リレー再接続のテスト', 'ws-para', 'question'),
			terminal(3, 'demo-diff', 'Diff ビューの配色', 'ws-para-diff', 'working'),
			terminal(4, 'demo-zsh', 'zsh', 'ws-para', undefined, false),
			terminal(5, 'demo-types', '型エラーの修正', 'ws-web', 'working'),
			// API のエラーで止まった会話（PC は失敗で終わった確認待ちを `error` で送る）
			terminal(6, 'demo-build', 'ビルド設定の整理', 'ws-web', 'error'),
			terminal(7, 'demo-readme', 'README の更新', 'ws-docs', 'done'),
			terminal(8, 'demo-notes', '調査メモ', 'ws-docs'),
			{ ...terminal(9, 'demo-bot-release', 'リリース係', 'ws-para'), botId: 'bot-release' },
			// エージェントが動き出す前の Bot のペイン（PC は会話のペインならこの段階でも botId を付ける）
			{ ...terminal(10, 'demo-bot-review', 'レビュー係', 'ws-para', undefined, false), botId: 'bot-review' },
			terminal(11, 'demo-agy', 'Antigravity の調査', 'ws-web', 'done'),
			terminal(12, 'demo-opencode', 'OpenCode の作業', 'ws-web', 'done'),
		],
		// セクションのグループ（state.sections.v1）、Bot の節（bots.page.v1）と様子（bots.status.v1）・定期実行（bots.runs.v1）・会話タブ（bots.chat.v1）とそのカード（bots.chat.cards.v1）、要対応の台帳（human-ask.v1）を見るための広告だけ
		// 会話の状態（agent.session-status.v1）はセッションの輪を出すため
		capabilities: ['bots.page.v1', 'bots.status.v1', 'bots.runs.v1', 'bots.chat.v1', 'bots.chat.cards.v1', 'human-ask.v1', 'state.sections.v1', 'agent.session-status.v1'],
		bots: DEMO_BOTS,
		battery: { level: 82, charging: true },
		pcName: 'MacBook Pro',
	};
}

function chat(agent: string, messages: AgentChatState['messages'], extra: Partial<AgentChatState> = {}): AgentChatState {
	return { agent, epoch: 'demo', rev: messages.length, messages, truncated: false, info: { model: 'Opus', effort: 'high' } as AgentChatState['info'], ...extra };
}

function demoChats(): Map<string, AgentChatState> {
	const now = Date.now();
	return new Map<string, AgentChatState>([
		['demo-auth', chat('claude', [
			{ rev: 1, role: 'user', kind: 'text', text: '認証フローを整理して、テストも追加して', ts: now - 180_000 },
			{ rev: 2, role: 'assistant', kind: 'text', text: '了解しました。まず現在の実装を確認します。', ts: now - 170_000 },
			{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Read', text: 'src/auth/session.ts', ts: now - 160_000 },
			{ rev: 4, role: 'tool', kind: 'tool_result', text: '214 lines', toolUseId: 't1', ts: now - 159_000 },
			{ rev: 5, role: 'assistant', kind: 'tool_use', tool: 'Edit', text: 'src/auth/session.ts +42 −18', ts: now - 120_000 },
			{ rev: 6, role: 'assistant', kind: 'text', text: '依存関係を入れ直してテストを流します。', ts: now - 60_000 },
		], {
			interaction: {
				kind: 'approval',
				id: 'demo-approval',
				title: 'Bash',
				detail: 'rm -rf node_modules && pnpm install && pnpm test --filter relay',
				choices: [
					{ id: 'allow', label: '許可', tone: 'approve' },
					{ id: 'deny', label: '拒否', tone: 'deny' },
				],
			},
		})],
		['demo-diff', chat('claude', [
			{ rev: 1, role: 'user', kind: 'text', text: 'Diff ビューの配色をダークテーマに合わせて', ts: now - 720_000 },
			{ rev: 2, role: 'assistant', kind: 'text', text: '追加と削除の色をテーマのトークンに寄せます。', ts: now - 700_000 },
			{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Edit', text: 'src/components/diffView.tsx +42 −18', ts: now - 650_000 },
		], {
			// コンポーザーの Monitor のピルとシートを見るための見本（実行中 2 件と、終わったばかりの 1 件）。
			monitors: [
				{ id: 'bdemo01', description: 'iOS ビルドの進行と失敗シグナル', command: 'tail -f /tmp/paracode-ios-build.log | grep -E --line-buffered "error:|\\*\\* BUILD|Bundling"', startedAt: now - 332_000, timeoutMs: 1_800_000, status: 'running', output: [{ at: now - 200_000, text: '› Planning build' }, { at: now - 90_000, text: '› Compiling ParaCode (arm64)' }], eventCount: 2 },
				{ id: 'bdemo02', description: 'git extension integration test run for PR62', command: 'tail -f /tmp/pr62-integration-test.log | grep -E --line-buffered "passing|failing|Error"', startedAt: now - 724_000, persistent: true, status: 'running', output: [], eventCount: 0 },
				{ id: 'bdemo03', description: 'paracode-80 publish job outcome', startedAt: now - 168_000, timeoutMs: 900_000, status: 'completed', endedAt: now - 30_000, output: [{ at: now - 31_000, text: 'RELEASE RUN completed success' }], eventCount: 1 },
			],
		})],
		// 上限の分からない Antigravity CLI の会話の状態（キャッシュとトークン数だけ）
		['demo-agy', chat('antigravity', [
			{ rev: 1, role: 'user', kind: 'text', text: 'ログイン画面の不具合を調べて', ts: now - 300_000 },
			{ rev: 2, role: 'assistant', kind: 'text', text: '原因はセッションの期限切れの扱いでした。直し方を 2 つ挙げます。', ts: now - 240_000 },
		], { sessionStatus: { agent: 'antigravity', cache: { requests: 4, hits: 2, misses: 0, expected: 0, cold: 2, hitRatio: 0.893 }, context: { tokens: 324_375, source: 'transcript' } } })],
		// 本家 OpenCode の会話の状態（PC のプラグインが手順ごとに知らせる。キャッシュの期限は無い）
		['demo-opencode', chat('opencode', [
			{ rev: 1, role: 'user', kind: 'text', text: 'notes.txt に何が書いてあるか教えて', ts: now - 200_000 },
			{ rev: 2, role: 'assistant', kind: 'text', text: 'notes.txt には「hello world」と書かれています。', ts: now - 190_000 },
		], { info: { model: 'big-pickle' } as AgentChatState['info'], sessionStatus: { agent: 'opencode', cache: { requests: 3, hits: 2, misses: 0, expected: 0, cold: 1, hitRatio: 0.871 }, context: { tokens: 48_937, window: 200_000, percent: 24, source: 'transcript' } } })],
		['demo-types', chat('codex', [
			{ rev: 1, role: 'user', kind: 'text', text: '型エラーを直して', ts: now - 120_000 },
			{ rev: 2, role: 'assistant', kind: 'tool_use', tool: 'Bash', text: 'pnpm tsc --noEmit', ts: now - 100_000 },
		])],
		['demo-build', chat('claude', [
			{ rev: 1, role: 'user', kind: 'text', text: 'ビルド設定を整理して', ts: now - 3_600_000 },
			{ rev: 2, role: 'assistant', kind: 'text', text: '整理しました。ほかに直すところはありますか？', ts: now - 3_500_000 },
		])],
	]);
}

/** コストの画面の見本（90日ぶんの日別・モデル別、進行中の5時間ブロック、worktree を含むプロジェクト）。 */
function demoCost(now: number): UsageDashboardResult {
	const models = [
		{ model: 'claude-opus-5-6', agent: 'claude' as const, base: 420 },
		{ model: 'claude-fable-5-2', agent: 'claude' as const, base: 140 },
		{ model: 'claude-sonnet-5-6', agent: 'claude' as const, base: 65 },
		{ model: 'gpt-6.3-astra', agent: 'codex' as const, base: 58 },
		{ model: 'claude-haiku-5-5', agent: 'claude' as const, base: 4 },
		{ model: 'gemini-4-pro', agent: 'gemini' as const, base: 3 },
		{ model: 'qwen4-35b-local', agent: 'other' as const, base: 0 },
	];
	const days: UsageDashboardResult['days'] = [];
	for (let i = 89; i >= 0; i--) {
		const date = localDateKey(new Date(now - i * 86_400_000));
		// 日ごとに揺らす（週末は少なめ、ときどき山）
		const wave = 0.4 + 0.6 * Math.abs(Math.sin(i * 0.7)) + (i % 13 === 4 ? 1.8 : 0);
		days.push({
			date,
			models: models.map(({ model, agent, base }) => {
				const cost = base * wave;
				const tokens = Math.round((base > 0 ? cost : 2) * 2_700_000);
				return { model, agent, cost, inputTokens: Math.round(tokens * 0.006), outputTokens: Math.round(tokens * 0.0024), cacheCreationTokens: Math.round(tokens * 0.02), cacheReadTokens: Math.round(tokens * 0.97) };
			}),
		});
	}
	const project = (rawName: string, share: number) => ({
		name: rawName, rawName,
		dailyCosts: days.map(day => ({ date: day.date, cost: day.models.reduce((sum, slice) => sum + slice.cost, 0) * share })),
	});
	return {
		days,
		block: { startTime: now - 49 * 60_000, endTime: now + 251 * 60_000, costUSD: 8.97, projectedCost: 203.42, projectedTokens: 681_000_000, costPerHour: 40.65, tokensPerMinute: 2_266_000 },
		sessions: [
			{ project: 'sample-app-2', rawProject: '-Volumes-SSD-github-sample-app-2', lastActivity: now - 36 * 60_000, models: ['claude-opus-5-6', 'claude-haiku-5-5'], totalTokens: 50_400_000_000, totalCost: 15_438.2 },
			{ project: 'sample-app', rawProject: '-Volumes-SSD-github-sample-app', lastActivity: now - 38 * 60_000, models: ['claude-opus-5-6'], totalTokens: 1_800_000_000, totalCost: 660.37 },
			{ project: 'para-code', rawProject: '-Users-example-github-para-code', lastActivity: now - 54 * 60_000, models: ['gpt-6.3-astra'], totalTokens: 5_800_000_000, totalCost: 2_785.1 },
		],
		projects: [
			project('-Volumes-SSD-github-sample-app-2', 0.18),
			project('-Volumes-SSD-github-sample-app-4', 0.09),
			project('-Volumes-SSD-github-sample-app-9', 0.07),
			project('-Volumes-SSD-github-sample-app', 0.07),
			project('-Users-example-github-para-code', 0.16),
			project('-Users-example-github-para-code--claude-worktrees-fix-cost', 0.03),
			project('-Volumes-SSD-github-docs-site', 0.05),
		],
		failedReports: [],
		fetchedAt: now - 2 * 60_000,
	};
}

/** 見本のデータを入れる（開発ビルドだけ）。 */
export function installDemoData(): void {
	if (!__DEV__) {
		return;
	}
	const now = Date.now();
	const workspace = demoWorkspace();
	// 全 PC 横断の一覧（`/agents`）が読む PC ごとの元も、いま見ている PC のぶんだけ入れる。
	// ホームの「アカウントの使用量」（Claude・Codex と、Antigravity CLI のモデルのグループごとの枠）
	const window = (usedPercent: number) => ({ usedPercent, resetsAt: now + 3 * 3_600_000 });
	useUsageStore.setState({
		records: {
			[pcSourceKey(MBP)]: {
				kind: 'pc', pcId: MBP, pcName: 'MacBook Pro',
				values: {
					limits: {
						value: {
							claude: { accounts: [{ provider: 'claude', id: 'demo-claude', status: 'ok', email: 'demo@example.com', active: true, fiveHour: window(42), sevenDay: window(71) }] },
							codex: { accounts: [{ provider: 'codex', id: 'demo-codex', status: 'ok', email: 'demo@example.com', active: true, fiveHour: window(18), sevenDay: window(35) }] },
							antigravity: { accounts: [{ provider: 'antigravity', id: '/home/example/.gemini', homeLabel: '~/.gemini', status: 'ok', active: true, scoped: [{ ...window(64), label: 'Gemini' }, { ...window(22), label: 'Claude・GPT' }] }] },
							fetchedAt: now,
						},
						at: now, receivedAt: now,
					},
					cost: { value: demoCost(now), at: now - 2 * 60_000, receivedAt: now },
				},
			},
		},
	});
	// 使用量の画面の CPU・メモリ・SSD（65% 前後はシステムの画面のしきい値では緑）
	usePcResources.setState({ byPc: { [MBP]: { cpu: 28, memPercent: 66, diskPercent: 65 } } });
	usePcAgentSources.setState({ byPc: { [MBP]: { terminals: workspace.terminals, spaces: workspace.workspaces, activeWs: workspace.activeWs, archived: [] } } });
	useAppStore.setState({
		ready: true,
		paired: true,
		initializing: false,
		pcs: [
			{ id: MBP, name: 'MacBook Pro', hue: 210, connection: 'online', pcOnline: true, pairingRejected: false, workspaces: 4, terminals: 8, waiting: 2 + DEMO_HUMAN_ASKS.length, running: countRunningAgents(workspace.terminals, []), lastOnlineAt: now, battery: { level: 82, charging: true }, humanAskSupported: true, humanAsks: { count: DEMO_HUMAN_ASKS.length, signature: 'demo' } },
			{ id: MINI, name: 'Mac mini', hue: 30, connection: 'offline', pcOnline: false, pairingRejected: false, workspaces: 0, terminals: 0, waiting: 0, running: 0, lastOnlineAt: now - 2 * 3_600_000, battery: undefined },
		],
		activePcId: MBP,
		connection: 'online',
		pcOnline: true,
		sessionProtocolReady: true,
		workspace,
		agentChats: demoChats(),
		selectedWs: 'ws-para',
		pinnedKeys: new Set(['demo-notes']),
		// 通知の一覧の見本: 見ている PC のエージェント、もう無いエージェント。別の PC（状態の届いていない Mac mini）の分は下で入れる
		notifications: [
			{ kind: 'agent-question', id: 'demo-n1', title: 'para-code', subtitle: 'Claude', body: 'リレーの再接続を待つ時間を 30 秒にしてよいですか？', ws: 'ws-para', terminalKey: 'demo-relay', pcId: MBP, pcName: 'MacBook Pro', at: now - 3 * 60_000 },
			{ kind: 'agent-done', id: 'demo-n2', title: 'web-app', subtitle: 'Codex', body: '型エラーの修正が終わりました', ws: 'ws-web', terminalKey: 'demo-gone', pcId: MBP, pcName: 'MacBook Pro', at: now - 40 * 60_000 },
		],
	});
	usePcNotifications.setState({ byPc: { [MINI]: [
		{ kind: 'agent-done', id: 'demo-n3', title: 'blog', subtitle: 'Claude', body: '下書きを3本まとめました', ws: 'ws-blog', terminalKey: 'demo-mini-1', pcId: MINI, pcName: 'Mac mini', at: now - 3 * 3_600_000 },
	] } });
	// 要対応の「質問と承認」の段（human-ask.v1）。印が同じなので取り直しには行かない
	useHumanAsks.setState({ byPc: { [MBP]: { signature: 'demo', asks: DEMO_HUMAN_ASKS.map(ask => ({ ...ask, askedAt: now - ask.askedAt })) } } });
	// Bot のページ（項目・提案・項目のページ・ファイル）。PC が無いので取り直しは失敗し、この値のまま残る
	const release = botKey(MBP, 'bot-release');
	useBotPages.setState({
		items: {
			[release]: [
				{ uid: 'item42', number: 42, title: 'Safari でログインが切れる', status: 'needs_you', waits: true, lastActivityAt: now - 2 * 60_000 },
				{ uid: 'item43', number: 43, title: 'paracode-184 の変更履歴をまとめる', status: 'working', waits: false, lastActivityAt: now - 4 * 60_000 },
				{ uid: 'item44', number: 44, title: 'CSV の書き出しを直す', status: 'waiting', waits: false, lastActivityAt: now - 8 * 60_000 },
				{ uid: 'item45', number: 45, title: 'ベータの告知文を下書きする', status: 'planned', waits: false, lastActivityAt: now - 30 * 60_000 },
				{ uid: 'item40', number: 40, title: 'paracode-183 のタグを打つ', status: 'done', waits: false, lastActivityAt: now - 26 * 3_600_000, closedAt: now - 26 * 3_600_000 },
			],
		},
		suggestions: {
			[release]: [
				{ id: 'sug1', title: 'PR #1108 の指摘 2 件に返事が無い', request: '#1108 のレビューの指摘を読んで、直すか理由を返すか決めて', state: 'open', createdAt: now - 3_600_000 },
			],
		},
		pages: {
			[botKey(MBP, 'item42')]: {
				uid: 'item42', number: 42, botId: 'bot-release', title: 'Safari でログインが切れる', status: 'needs_you', waits: true, lastActivityAt: now - 2 * 60_000,
				description: 'Safari だけログイン後にセッションが切れます。原因は Cookie の SameSite です。',
				doneMeans: 'Safari・Chrome・Firefox でログインが 1 日続く',
				askEventId: 7, links: [{ kind: 'pr', ref: 'MocA-Love/example#1120' }], locked: false,
				events: [
					{ id: 1, kind: 'made', actor: 'owner', at: now - 3 * 3_600_000 },
					{ id: 4, kind: 'commented', actor: 'bot', at: now - 20 * 60_000, text: '原因は Cookie の SameSite=None が Safari で落ちることでした。' },
					{ id: 7, kind: 'status', actor: 'bot', at: now - 2 * 60_000, from: 'working', to: 'needs_you' },
				],
			},
		},
		// 会話タブ（bots.chat.v1）。リリース係はターミナルで待機中、整理係は眠っている会話
		chats: {
			[release]: {
				kind: 'terminal', truncated: true, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: 'paracode-184 の変更履歴をまとめておいて。ベータで試した分も入れてね', ts: now - 40 * 60_000 },
					{ rev: 2, role: 'assistant', kind: 'text', text: '了解です。未リリースの節と、ベータのプレリリースの本文を読んでまとめます。', ts: now - 39 * 60_000 },
					{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Read', text: 'src/vs/paradis/contrib/releaseNotes/electron-browser/media/paradisChangelog.md', ts: now - 39 * 60_000 },
					{ rev: 4, role: 'tool', kind: 'tool_result', text: '## 未リリース\n\n### 改善\n\n- 試験中の機能で…', ts: now - 39 * 60_000 },
					{ rev: 5, role: 'assistant', kind: 'text', text: '下書きを項目 #43 に置きました。「新機能」が 3 件、「改善」が 9 件、「修正」が 4 件です。ベータで直した 2 件は「修正」に入れています。\n\nタグを打つ前に、Safari のログインの件（#42）を確かめてもらえますか。', ts: now - 4 * 60_000 },
					// ツールの呼び出しが続いた後の、表とリンクのある返事（Markdown の描画と、ツールの行を畳むのを確かめる見本）
					{ rev: 6, role: 'user', kind: 'text', text: '下北沢の今夜と明日の天気も見ておいて', ts: now - 3 * 60_000 },
					{ rev: 7, role: 'tool', kind: 'tool_result', text: '{ "number": 4, "status": "working", "last_event": 1 }', ts: now - 3 * 60_000 },
					{ rev: 8, role: 'assistant', kind: 'tool_use', tool: 'mcp__para-browser__navigate_page', text: '{"url":"https://tenki.jp/forecast/3/16/4410/13112/"}', ts: now - 3 * 60_000 },
					{ rev: 9, role: 'tool', kind: 'tool_result', text: '{ "ok": true }', ts: now - 3 * 60_000 },
					{ rev: 10, role: 'assistant', kind: 'tool_use', tool: 'mcp__para-browser__bot_item_update', text: '{"number":4,"status":"done","note":"今日と明日の天気を項目に残しました"}', ts: now - 2 * 60_000 },
					{ rev: 11, role: 'tool', kind: 'tool_result', text: '{ "number": 4, "status": "done", "last_event": 2 }', ts: now - 2 * 60_000 },
					{ rev: 12, role: 'assistant', kind: 'tool_use', tool: 'mcp__para-browser__bot_inbox', text: '{}', ts: now - 2 * 60_000 },
					{ rev: 13, role: 'tool', kind: 'tool_result', text: '{ "messages": [], "note": "Your inbox is empty." }', ts: now - 2 * 60_000 },
					{ rev: 14, role: 'assistant', kind: 'text', text: '今夜と明日は雨なので、傘を持って出かけてください。\n\n| 日付 | 天気 | 最高／最低 | 降水確率 |\n|---|---|---|---|\n| 12/6(日) | 曇りのち雨 | 22°C／10°C | 18-24 時 70% |\n| 12/7(月) | 曇り時々雨 | 14°C／12°C | 0-6 時 70%、6-12 時 60%、12-18 時 40%、18-24 時 60% |\n\n- 今日の雨は、気象庁の予報では**夜遅く**から降り出します\n- 明日は一日を通して降る可能性があり、最高気温は今日より 8°C 下がります\n\n結果は項目 #4 に残して `done` にしました。\n\n出典: [tenki.jp 世田谷区](<https://tenki.jp/forecast/3/16/4410/13112/>)、[気象庁 東京地方](<https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=130000>)（12/6 17:00 発表）', ts: now - 60_000 },
				],
			},
			// 吹き出しで受け取る会話（構造化した会話）のカード（bots.chat.cards.v1）。レビュー係は「この会話の間は許可」のある許可、
			// 集計係は 2 問の質問、計測係は書き込める場所を足す求め（「この会話の間は許可」が無い許可）
			[botKey(MBP, 'bot-review')]: {
				kind: 'structured', truncated: false, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: 'PR #1301 の指摘を直しておいて', ts: now - 12 * 60_000 },
					{ rev: 2, role: 'assistant', kind: 'text', text: '指摘は 3 件です。型の抜けを直してからテストを流します。', ts: now - 11 * 60_000 },
					{ rev: 3, role: 'assistant', kind: 'tool_use', tool: 'Bash', text: 'pnpm vitest run src/features/bots', ts: now - 2 * 60_000 },
				],
				card: {
					kind: 'approval', chat: 'demo-chat-review', id: 'toolu_demo_1', title: 'Bash', detail: 'Bash: pnpm vitest run src/features/bots --reporter=dot',
					choices: [{ id: 'yes', label: '今回だけ許可', tone: 'approve' }, { id: 'always', label: 'この会話の間は許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }],
				},
			},
			[botKey(MBP, 'bot-off')]: {
				kind: 'structured', truncated: false, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: '先週の使用量をまとめて、共有用の表にして', ts: now - 8 * 60_000 },
					{ rev: 2, role: 'assistant', kind: 'text', text: '集計できました。まとめ方を 2 つだけ確かめさせてください。', ts: now - 60_000 },
				],
				card: {
					kind: 'question', chat: 'demo-chat-off', id: 'structured:2',
					questions: [
						{ header: '単位', text: '金額は円とドルのどちらで出しますか?', options: [{ label: '円', description: '今日のレートで換算します' }, { label: 'ドル' }] },
						{ header: '列', text: '表に入れる列を選んでください', options: [{ label: 'モデルごと' }, { label: '日ごと' }, { label: 'Bot ごと' }], multiSelect: true },
					],
				},
			},
			[botKey(MBP, 'bot-exited')]: {
				kind: 'structured', truncated: false, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: '計測の結果を ~/reports に書き出して', ts: now - 3 * 60_000 },
				],
				card: {
					kind: 'approval', chat: 'demo-chat-exited', id: 'structured:1', title: 'apply_patch', detail: '書き込める場所を足します: ~/reports',
					choices: [{ id: 'yes', label: '許可', tone: 'approve' }, { id: 'no', label: '拒否', tone: 'deny' }],
				},
			},
			[botKey(MBP, 'bot-sleep')]: {
				kind: 'sleeping', truncated: false, unreadable: false,
				messages: [
					{ rev: 1, role: 'user', kind: 'text', text: 'メモの重なりを整理して', ts: now - 5 * 3_600_000 },
					{ rev: 2, role: 'assistant', kind: 'text', text: '重なっていた 6 行を 2 行にまとめました。消した行はありません。', ts: now - 5 * 3_600_000 },
				],
			},
		},
		files: {
			[botFileKey(MBP, 'bot-release', 'SOUL.md')]: '# リリース係\n\nリリースの手前の確認と、変更履歴をまとめる係です。\nタグを打つ前に必ず確かめます。\n',
			[botFileKey(MBP, 'bot-release', 'MEMORY.md')]: '# Memory\n\n- paracode-183 は 2026-11-26 に出した\n- ベータは macOS だけ\n',
		},
	});
	// Bot の定期実行（bots.runs.v1）。PC が無いので取り直しは失敗し、この値のまま残る
	const day = new Date(now);
	const at = (dayOffset: number, hour: number, minute: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset, hour, minute).getTime();
	useBotRuns.setState({
		runs: {
			[release]: [
				{
					id: 'run-morning', name: '毎朝のまとめ', enabled: true, kind: 'repeat', scheduleLabel: '毎日 9:00', done: false, missed: false, tools: 'web', prompt: '昨日マージされた PR を読み、変更履歴に入れるものを 5 行以内でまとめて',
					createdByAgent: false, agentReviewPending: false, nextRunAt: at(1, 9, 0), running: false,
					lastRun: { status: 'completed', label: '完了', finishedAt: at(0, 9, 1), lastMessage: '昨日マージされた PR は 4 本です。\n#1298 は Codex の構造化した会話で、変更履歴に 1 行入れます。\n#1300 は既定の選び方で、試験中の機能として書きます。' },
				},
				{
					id: 'run-ci', name: 'CI を見る', enabled: true, kind: 'once', at: at(0, 23, 30), done: false, missed: false, tools: 'web', prompt: 'PR #1303 の CI が通ったか見て知らせて',
					createdByAgent: true, agentReviewPending: false, nextRunAt: at(0, 23, 30), running: false,
				},
				{
					id: 'run-deps', name: '依存の更新の確認', enabled: false, kind: 'repeat', scheduleLabel: '毎週月曜 10:00', done: false, missed: false, tools: 'readWeb', prompt: 'package.json の依存に新しい版が出ていないか調べて',
					createdByAgent: true, agentReviewPending: true, running: false,
				},
				{
					id: 'run-tag', name: 'タグの前の確認', enabled: false, kind: 'once', at: at(-1, 18, 0), done: true, missed: false, tools: 'web', prompt: 'リリースノートの書き漏れを確かめて',
					createdByAgent: true, agentReviewPending: false, running: false,
					lastRun: { status: 'completed', label: '完了', finishedAt: at(-1, 18, 2), lastMessage: '書き漏れはありませんでした。' },
				},
			],
		},
		failed: {},
	});
	// Rex 連携の一覧とペイン（rex.v1。`__paraDev.rexDemo(mode)` で状態を切り替える）
	installRexDemo();
}

/** Bot の見本（リリース係のペインは terminal 9）。 */
const DEMO_BOTS: MobileBot[] = [
	{ id: 'bot-release', name: 'リリース係', agent: 'claude', modelId: 'opus', permissionId: 'default', faceColor: 'blue', faceShape: 'drop', paused: false, pinned: true, needsYou: 1, openItems: 4, openSuggestions: 1, activity: 'idle', lastActivityAt: 0 },
	{ id: 'bot-review', name: 'レビュー係', agent: 'codex', faceColor: 'teal', faceShape: 'squircle', paused: false, pinned: false, needsYou: 1, openItems: 2, openSuggestions: 0, activity: 'working', lastActivityAt: 0 },
	{ id: 'bot-patrol', name: '見回り係', agent: 'claude', faceColor: 'amber', faceShape: 'hex', paused: false, pinned: false, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'patrolling', sleeping: true, lastActivityAt: 0 },
	{ id: 'bot-sleep', name: '整理係', agent: 'claude', faceColor: 'green', faceShape: 'circle', paused: false, pinned: false, needsYou: 0, openItems: 1, openSuggestions: 0, activity: 'stopped', sleeping: true, lastActivityAt: 0 },
	{ id: 'bot-exited', name: '計測係', agent: 'codex', faceColor: 'pink', faceShape: 'penta', paused: false, pinned: false, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'idle', halt: { kind: 'exited', exitCode: 1 }, lastActivityAt: 0 },
	{ id: 'bot-off', name: '集計係', agent: 'claude', faceColor: 'orange', faceShape: 'drop', paused: false, pinned: false, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'stopped', lastActivityAt: 0 },
	{ id: 'bot-translate', name: '翻訳係', agent: 'claude', faceColor: 'violet', faceShape: 'blob', paused: true, pinned: false, needsYou: 0, openItems: 0, openSuggestions: 0, activity: 'stopped', lastActivityAt: 0 },
];

/** 要対応の台帳の 1 件の見本（`askedAt` は今からの差）。 */
const DEMO_HUMAN_ASKS: readonly HumanAsk[] = [
	{
		key: 'bot:item42.ev7', source: 'bot', kind: 'question', from: { title: 'リリース係', detail: '項目 #42' },
		preface: 'Safari だけログイン後にセッションが切れます。原因は Cookie の SameSite です。',
		questions: [{ id: 'q0', text: '全員を一度ログアウトさせますか、今のセッションを残しますか?', options: [{ id: '0', label: '一度ログアウトさせる' }, { id: '1', label: '今のセッションを残す', detail: '影響は小さい', recommended: true }], allowText: true }],
		actions: [], canSkip: true, askedAt: 2 * 60_000, busy: false, failed: false,
	},
	{
		key: 'board:demo:415:approval', source: 'board', kind: 'approval', from: { title: '#415 計画の承認', detail: '計測キーの名前を除外規則に当たらないものに変える' },
		preface: '計画「計画」を見て、承認か差し戻しを選んでください',
		questions: [],
		actions: [{ id: 'approve', label: '承認して次へ' }, { id: 'sendBack', label: '差し戻す', allowText: true, confirm: { title: '差し戻しますか', body: '担当が計画を書き直します', ok: '差し戻す' } }, { id: 'complete', label: '完了扱いにする', confirm: { title: '完了扱いにしますか', body: 'エージェントの報告を待たずに次の工程へ進めます', ok: '完了扱いにする' } }],
		canSkip: false, askedAt: 8 * 60_000, busy: false, failed: false,
	},
	{
		key: 'pane:ask:demo', source: 'pane', kind: 'question', from: { title: 'api', detail: 'main ／ Codex' },
		questions: [
			{ id: 'q0', text: 'どの環境から直しますか?', options: [{ id: '0', label: 'staging' }, { id: '1', label: 'production' }], allowText: false },
			{ id: 'q1', text: '直す範囲は?', options: [{ id: '0', label: 'ログイン' }, { id: '1', label: '決済' }, { id: '2', label: '通知' }], allowText: true, multiSelect: true },
		],
		actions: [], canSkip: false, askedAt: 15 * 60_000, busy: false, failed: true,
	},
];
