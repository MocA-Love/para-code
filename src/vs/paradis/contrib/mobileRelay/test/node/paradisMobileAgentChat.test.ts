/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { appendFile, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'fs/promises';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import * as sinon from 'sinon';
import { join } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { fireParadisAgentHookEvent, fireParadisAgentNestedHookEvent, onParadisAgentTurnEnded } from '../../../agentBrowser/node/paradisAgentHookBus.js';
import { paradisClaudeConfigDir, paradisCodexHome } from '../../../agentBrowser/node/paradisAgentHome.js';
import { ParadisMobileAgentChat, paradisAgentChatImageLimitsForTest, paradisIsAllowedTranscriptPathForTest, paradisClaudeAgentIdFromTranscriptPath, paradisClaudeRootTranscriptPath, paradisClaudeSubagentTranscriptCandidates, paradisCliDiscoveryCandidateIsFresh, paradisCodexForkCandidateAllowed, paradisConfirmedAgentPaneTokens, paradisHasPendingDuplicateQuestion, paradisIsCodexDaemonApprovalInteraction, paradisIsCodexRootThreadSource, paradisIsValidAgentInboundForTest, paradisParseClaudeTranscriptLineForTest, paradisParseCodexDetailLinesForTest, paradisParseCodexSessionMeta, paradisParseCodexThreadSource, paradisIsLateHookAfterTurnEnd, paradisParseCodexTranscriptLineForTest, paradisParseCodexTranscriptLinesForTest, paradisPickCurrentInteraction, paradisReadCodexForkHistory, paradisResolveHookSessionTranscript, paradisSelectUnambiguousSessionCandidate, paradisSharedImageCacheForTest, paradisTakeLiveQuestionSyntheticId, paradisToolImageMeta, paradisQuestionReadyMarker } from '../../node/paradisMobileAgentChat.js';
import { createParadisTestAgentChat } from './paradisMobileAgentChatTestChat.js';
import { ParadisRemoteTranscriptMirrorStore } from '../../node/paradisRemoteTranscriptMirror.js';
import { paradisAntigravityBrainRoot, paradisAntigravityCliHome, paradisAntigravitySummariesDatabasePath } from '../../../sessionResume/node/paradisAntigravityHistory.js';
import { paradisAgentSessionKey } from '../../common/paradisMobileAgentResume.js';
import { ParadisAgentSessionStore } from '../../node/paradisAgentSessionStore.js';
import { paradisAntigravityApprovalHold } from '../../../agentBrowser/node/paradisAntigravityApprovalHold.js';
import { paradisStructuredAgentPanes } from '../../../agentBrowser/node/paradisStructuredAgentPanes.js';
import { paradisStructuredAgentRequests } from '../../../agentBrowser/node/paradisStructuredAgentRequests.js';

const nodeRequire = createRequire(import.meta.url);

interface IDirectoryWalkBudget {
	mayRun(key: string): boolean;
	mark(key: string): void;
}

interface IDirectoryWalkFixture {
	readonly workspace: string;
	readonly claudeHome: string;
	readonly codexHome: string;
}

async function withDirectoryWalkFixture(run: (fixture: IDirectoryWalkFixture) => Promise<void>): Promise<void> {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'paradis-directory-walk-')));
	const workspace = join(root, 'workspace');
	const claudeHome = join(root, 'claude-home');
	const codexHome = join(root, 'codex-home');
	await Promise.all([
		mkdir(workspace, { recursive: true }),
		mkdir(claudeHome, { recursive: true }),
		mkdir(codexHome, { recursive: true }),
	]);
	const previousClaudeHome = process.env['CLAUDE_CONFIG_DIR'];
	const previousCodexHome = process.env['CODEX_HOME'];
	process.env['CLAUDE_CONFIG_DIR'] = claudeHome;
	process.env['CODEX_HOME'] = codexHome;
	try {
		await run({ workspace: await realpath(workspace), claudeHome, codexHome });
	} finally {
		if (previousClaudeHome === undefined) {
			delete process.env['CLAUDE_CONFIG_DIR'];
		} else {
			process.env['CLAUDE_CONFIG_DIR'] = previousClaudeHome;
		}
		if (previousCodexHome === undefined) {
			delete process.env['CODEX_HOME'];
		} else {
			process.env['CODEX_HOME'] = previousCodexHome;
		}
		await rm(root, { recursive: true, force: true });
	}
}

function createDirectoryWalkBudget(allow: boolean): { readonly budget: IDirectoryWalkBudget; readonly events: { readonly method: 'mayRun' | 'mark'; readonly key: string }[] } {
	const events: { method: 'mayRun' | 'mark'; key: string }[] = [];
	return {
		events,
		budget: {
			mayRun: key => {
				events.push({ method: 'mayRun', key });
				return allow;
			},
			mark: key => events.push({ method: 'mark', key }),
		},
	};
}

function createChatWithDirectoryWalkBudget(budget: IDirectoryWalkBudget): ParadisMobileAgentChat {
	return createParadisTestAgentChat(
		() => { }, () => { }, () => { }, new NullLogService(),
		async () => true, () => { }, undefined, undefined, budget,
	);
}

async function scanOnePane(chat: ParadisMobileAgentChat, cwd: string): Promise<'claude' | 'codex' | undefined> {
	const token = 'pane-directory-walk';
	const access = chat as unknown as {
		paneSessions: Map<string, { readonly agent: 'claude' | 'codex' }>;
		scanPanesForUnclaimedSessions(): Promise<void>;
		paneProcessSnapshot(pid: number): Promise<unknown>;
	};
	// ペインのシェルの子孫で Claude Code と Codex が動いている（常駐スキャンは、動いているエージェントの会話だけを結ぶ）
	access.paneProcessSnapshot = async (pid: number) => new Map([
		[pid, { pid, ppid: 1, startKey: 'a', command: '/bin/zsh -il' }],
		[pid + 1, { pid: pid + 1, ppid: pid, startKey: 'b', command: '/usr/local/bin/claude' }],
		[pid + 2, { pid: pid + 2, ppid: pid, startKey: 'c', command: '/usr/local/bin/codex --no-daemon' }],
	]);
	assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token, cwd, pid: 4242 }]), true);
	await access.scanPanesForUnclaimedSessions();
	return access.paneSessions.get(token)?.agent;
}

function createEmptyCodexStateDatabase(codexHome: string): void {
	const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
	const database = new DatabaseSync(join(codexHome, 'state_1.sqlite'));
	try {
		database.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF');
		database.exec(`
			CREATE TABLE threads (
				id TEXT PRIMARY KEY,
				rollout_path TEXT NOT NULL,
				source TEXT NOT NULL,
				cwd TEXT NOT NULL,
				archived INTEGER NOT NULL,
				updated_at_ms INTEGER,
				updated_at INTEGER,
				created_at_ms INTEGER,
				created_at INTEGER
			)
		`);
	} finally {
		database.close();
	}
}

/**
 * 偽の HOME に Antigravity CLI の会話の一覧（conversation_summaries.db）の行を足す（親子の列だけ）。agy 1.5.12 では、
 * 発言が無く記録のファイルも無い上位の会話にも行があるのを観察した（行が書かれる時期は確かめていない）。
 */
async function listAntigravityConversations(home: string, rows: readonly { readonly id: string; readonly parentId?: string }[]): Promise<void> {
	await mkdir(paradisAntigravityCliHome(home), { recursive: true });
	const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
	const database = new DatabaseSync(paradisAntigravitySummariesDatabasePath(home));
	try {
		database.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT NOT NULL, nesting_depth INTEGER NOT NULL)');
		const insert = database.prepare('INSERT INTO conversation_summaries (conversation_id, parent_conversation_id, nesting_depth) VALUES (?, ?, ?)');
		for (const row of rows) {
			insert.run(row.id, row.parentId ?? '', row.parentId !== undefined ? 1 : 0);
		}
	} finally {
		database.close();
	}
}

/** 偽の HOME（空のフォルダ）の中で動かす。Antigravity CLI の置き場所（~/.gemini）は HOME から決まるので、本物の記録や一覧に触らない。 */
async function withFakeHome(run: (home: string) => Promise<void>): Promise<void> {
	const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-antigravity-home-')));
	// Windows の os.homedir() は USERPROFILE を見るので、両方を差し替える
	const previous = { HOME: process.env['HOME'], USERPROFILE: process.env['USERPROFILE'] };
	process.env['HOME'] = home;
	process.env['USERPROFILE'] = home;
	try {
		await run(home);
	} finally {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
		await rm(home, { recursive: true, force: true });
	}
}

async function waitFor(predicate: () => boolean, message: string, ms = 2_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!predicate()) {
		if (Date.now() >= deadline) {
			throw new Error(message);
		}
		await new Promise<void>(resolve => setTimeout(resolve, 5));
	}
}

suite('ParadisMobileAgentChat', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	test('publishes only live panes with a confirmed agent session', () => {
		assert.deepStrictEqual(
			paradisConfirmedAgentPaneTokens(['pane-b', 'closed-pane', 'pane-a'], ['pane-a', 'plain-pane', 'pane-b']),
			['pane-a', 'pane-b'],
		);
	});

	test('holds back sessions carried over from the previous run until something proves they are alive', () => {
		// 覚えていることと動いていることは別。前回の起動で使ったセッションはディスクから
		// 戻ってくるので、覚えているだけを根拠にすると昨日終了したエージェントが並ぶ。
		// 一方で「最近書き込みがあったか」で判定してもいけない（質問待ちで放置されたものが
		// 落ちる）ので、証拠が付いたかどうかだけで決める。
		const live = ['restored-idle', 'restored-proven', 'found-this-run'];
		assert.deepStrictEqual(
			paradisConfirmedAgentPaneTokens(live, live, new Set(['restored-idle'])),
			['found-this-run', 'restored-proven'],
		);
	});

	test('uses globally unique pane tokens instead of window-local terminal IDs', () => {
		assert.deepStrictEqual(
			paradisConfirmedAgentPaneTokens(['window-2-pane-1'], ['window-1-pane-1', 'window-2-pane-1']),
			['window-2-pane-1'],
		);
	});

	test('validates each mobile agent inbound shape before dispatch', () => {
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, token: 'pane-1', epoch: 'epoch-1', afterRev: -1 }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, token: 'pane-1', liveEncoding: 'agent-live-append-v1' }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'model-catalog', id: 1, requestId: 'request-1' }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'command-catalog', id: 1, token: 'pane-1', requestId: 'request-1' }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'command-catalog', id: 1, token: 'pane-1', requestId: 'request-1', format: 2 }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'command-catalog', id: 1, token: 'pane-1', requestId: 'request-1', format: 3 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'settings-update', id: 1, requestId: 'request-1', model: 'gpt-5', effort: 'high' }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'activity-detail', id: 1, requestId: 'request-1', epoch: 'epoch-1', activityId: 'agent-1' }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'action/answerQuestion', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'question-1', answers: [{ kind: 'multi', indices: [0, 2] }] }), true);

		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, epoch: 1 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, afterRev: -2 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, liveEncoding: 1 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'attach', id: 1, liveEncoding: 'x'.repeat(101) }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'model-catalog', id: 1 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'command-catalog', id: 1 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'command-catalog', id: 1, requestId: 'request-1', path: '/tmp' }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'settings-update', id: 1, requestId: 'request-1', model: 'gpt-5', effort: 3 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'activity-detail', id: 1, requestId: 'request-1', epoch: 'epoch-1' }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'action/answerQuestion', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'question-1', answers: [{ kind: 'multi', indices: [0, '2'] }] }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'tool-image', id: 1, requestId: 'request-1', epoch: 'epoch-1', rev: 3, index: 0 }), true);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'tool-image', id: 1, requestId: 'request-1', epoch: 'epoch-1', rev: 3 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'tool-image', id: 1, requestId: 'request-1', epoch: 'epoch-1', rev: 3, index: -1 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'tool-image', id: 1, requestId: 'request-1', epoch: 'epoch-1', rev: 3, index: 100 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'tool-image', id: 1, requestId: 'request-1', rev: 3, index: 0 }), false);
		assert.strictEqual(paradisIsValidAgentInboundForTest({ t: 'unknown', id: 1 }), false);
	});

	test('validates the approval options request and opt:<n> answers (W2-21)', () => {
		assert.deepStrictEqual({
			options: paradisIsValidAgentInboundForTest({ t: 'approval-options', id: 1, token: 'pane-1', requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0' }),
			optionsWithoutInteraction: paradisIsValidAgentInboundForTest({ t: 'approval-options', id: 1, requestId: 'request-1', epoch: 'epoch-1' }),
			optAnswer: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'opt:2', optionLabel: 'Yes, and don\'t ask again' }),
			badLabel: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'opt:2', optionLabel: 3 }),
			longLabel: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'opt:2', optionLabel: 'x'.repeat(501) }),
			// 拒否に添える指示（agent.approval.detail.v1）は拒否にだけ、空でなく上限まで
			denyMessage: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'no', message: 'echo kept にして' }),
			allowMessage: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'yes', message: 'echo kept にして' }),
			blankMessage: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'no', message: '  ' }),
			longMessage: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'no', message: 'x'.repeat(4_001) }),
			controlOnly: paradisIsValidAgentInboundForTest({ t: 'action/answerApproval', id: 1, requestId: 'request-1', epoch: 'epoch-1', interactionId: 'approval:1:0', choice: 'no', message: '\u0007\u001b' }),
		}, { options: true, optionsWithoutInteraction: false, optAnswer: true, badLabel: false, longLabel: false, denyMessage: true, allowMessage: false, blankMessage: false, longMessage: false, controlOnly: false });
	});

	test('forwards approval option reads and opt:<n> answers to the owning window with the label to re-check (W2-21)', async () => {
		const token = 'pane-approval-options';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'approval-options.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as {
			tailers: Map<string, { readonly epoch: string; currentInteraction(): { readonly kind: string; readonly id: string; readonly suggestions?: readonly string[]; readonly request?: unknown; readonly suggestionScope?: string } | null }>;
		};
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-approval-options', transcriptPath, cwd: '/workspace', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the pane session was not established');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: 'session-approval-options', transcriptPath, cwd: '/workspace', at: Date.now(),
				toolName: 'Bash', toolInput: { command: 'npm test' },
				payload: { permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'localSettings' }] },
			});
			await waitFor(() => access.tailers.get(token)?.currentInteraction()?.kind === 'approval', 'the approval was not injected');
			const tailer = access.tailers.get(token)!;
			const interaction = tailer.currentInteraction()!;
			const base = { id: 1, token, epoch: tailer.epoch, interactionId: interaction.id };
			sent.length = 0;

			inbound({ t: 'approval-options', ...base, requestId: 'options-1' });
			inbound({ t: 'approval-options', ...base, interactionId: 'approval:other', requestId: 'options-2' });
			inbound({ t: 'action/answerApproval', ...base, requestId: 'answer-1', choice: 'opt:2' });
			inbound({ t: 'action/answerApproval', ...base, requestId: 'answer-2', choice: 'opt:2', optionLabel: 'Yes, and don\'t ask again for npm test commands', promptHash: 'dddddddddddddddddddddddddddddddddddddddd' });
			// 指示を添えた拒否は mod が待っていなければ断る（指示を落として Esc を送らない）
			inbound({ t: 'action/answerApproval', ...base, requestId: 'answer-3', choice: 'no', message: '代わりに npm run lint にして' });
			// 断りの返事は所有ウィンドウの確認を待ってから送られる
			await waitFor(() => sent.length >= 3, 'the rejections were not delivered');

			assert.deepStrictEqual({
				suggestions: interaction.suggestions,
				request: interaction.request,
				suggestionScope: interaction.suggestionScope,
				actions: actions.map(action => ({ t: action.t, requestId: action.requestId, agent: action.agent, parts: action.parts, expectOption: action.expectOption, expectPromptHash: action.expectPromptHash })),
				sent: sent.map(message => ({ t: message.t, requestId: message.requestId, code: message.code, error: message.error })),
			}, {
				suggestions: ['Bash(npm test:*)'],
				request: { tool: 'Bash', kind: 'bash', command: 'npm test' },
				suggestionScope: 'settings',
				actions: [
					{ t: 'action/approvalOptions', requestId: 'options-1', agent: 'claude', parts: undefined, expectOption: undefined, expectPromptHash: undefined },
					{ t: 'action/interaction', requestId: 'answer-2', agent: 'claude', parts: ['2'], expectOption: { n: 2, label: 'Yes, and don\'t ask again for npm test commands' }, expectPromptHash: 'dddddddddddddddddddddddddddddddddddddddd' },
				],
				sent: [
					{ t: 'approval-options', requestId: 'options-2', code: undefined, error: 'stale-interaction' },
					{ t: 'action-result', requestId: 'answer-1', code: 'invalid-answer', error: undefined },
					{ t: 'action-result', requestId: 'answer-3', code: 'stale-interaction', error: undefined },
				],
			});
		} finally {
			chat.dispose();
		}
	});

	test('hands a queued send to the window once and answers its re-send as already accepted (W2-29 M4)', async () => {
		const token = 'pane-send-dedupe';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'send-dedupe.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-send-dedupe', transcriptPath, cwd: '/workspace', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the pane session was not established');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-1', text: '続きをお願い', sendId: 'send-abc' });
			assert.strictEqual(chat.claimSendMessageAction('mobile-1', 'send-1', token, epoch, 1, 'window-session'), 'claimed');
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-2', text: '続きをお願い', sendId: 'send-abc' });
			await waitFor(() => sent.some(message => message.t === 'action-result'), 'the re-send was not answered');
			assert.deepStrictEqual({
				dispatched: actions.filter(action => action.t === 'action/sendMessage').map(action => action.requestId),
				// 応答だけを見る。transcript の読み込みや既定の effort の補完で、info の delta が後から届くことがある
				reply: sent.filter(message => message.t === 'action-result').map(message => ({ requestId: message.requestId, status: message.status, code: message.code })),
			}, {
				dispatched: ['send-1'],
				reply: [{ requestId: 'send-2', status: 'accepted', code: 'duplicate' }],
			});
		} finally {
			chat.dispose();
		}
	});

	test('hands a re-send with the same id to the window again once the window refused the first one without typing', async () => {
		const token = 'pane-send-refused';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'send-refused.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-send-refused', transcriptPath, cwd: '/workspace', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the pane session was not established');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-1', text: '続きをお願い', sendId: 'send-abc' });
			assert.strictEqual(chat.claimSendMessageAction('mobile-1', 'send-1', token, epoch, 1, 'window-session'), 'claimed');
			// 別のウィンドウからの断りでは忘れない。所有ウィンドウが打たずに断ったら忘れる
			chat.noteWindowSendRejected('mobile-1', 'send-1', token, 2, 'other-window-session');
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-2', text: '続きをお願い', sendId: 'send-abc' });
			chat.noteWindowSendRejected('mobile-1', 'send-1', token, 1, 'window-session');
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-3', text: '続きをお願い', sendId: 'send-abc' });
			await waitFor(() => sent.some(message => message.t === 'action-result') && actions.filter(action => action.t === 'action/sendMessage').length >= 2, 'the re-sends were not handled');
			assert.deepStrictEqual({
				dispatched: actions.filter(action => action.t === 'action/sendMessage').map(action => action.requestId),
				// 応答だけを見る。transcript の読み込みや既定の effort の補完で、info の delta が後から届くことがある
				reply: sent.filter(message => message.t === 'action-result').map(message => ({ requestId: message.requestId, status: message.status, code: message.code })),
			}, {
				dispatched: ['send-1', 'send-3'],
				reply: [{ requestId: 'send-2', status: 'accepted', code: 'duplicate' }],
			});
		} finally {
			chat.dispose();
		}
	});

	test('follows an Antigravity CLI conversation from its hooks, passes sends to the owner window, and refuses answers', () => withFakeHome(async home => {
		const token = 'pane-antigravity';
		// 偽の会話の id（手元の agy の会話とは重ならない）。記録のファイルは作らない（tailer は出現を待つ）
		const conversationId = '00000000-0000-4000-8000-00000000a6e1';
		const transcriptPath = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; readonly agent: string }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		// 一覧に上位の会話の行がある（記録のファイルはまだ無い）
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Antigravity CLI conversation was not followed');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const snapshot = sent.find(message => message.t === 'snapshot')!;
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-1', text: '続きをお願い' });
			inbound({ t: 'action/answerApproval', id: 1, token, epoch, requestId: 'approve-1', interactionId: 'agy-1', choice: 'yes' });
			inbound({ t: 'action/claudeSetting', id: 1, token, epoch, requestId: 'setting-1', setting: 'model', value: 'opus' });
			await waitFor(() => sent.length >= 2 && actions.length >= 1, 'the actions were not answered');
			assert.deepStrictEqual({
				agent: snapshot.agent,
				capabilities: snapshot.capabilities,
				info: snapshot.info,
				sessionStatus: snapshot.sessionStatus,
				dispatched: actions.map(action => ({ t: action.t, requestId: action.requestId, agent: action.agent, text: action.text })),
				reply: sent.map(message => ({ requestId: message.requestId, status: message.status, code: message.code })),
				settingMessage: sent.find(message => message.requestId === 'setting-1')?.message,
			}, {
				agent: 'antigravity',
				capabilities: { agentActions: true },
				info: { modelControl: 'none' },
				// 記録にトークン数の行がまだ無いので、種類だけの会話の状態（アプリは前の会話の値を消す）
				sessionStatus: { agent: 'antigravity' },
				dispatched: [{ t: 'action/sendMessage', requestId: 'send-1', agent: 'antigravity', text: '続きをお願い' }],
				reply: [
					{ requestId: 'approve-1', status: 'rejected', code: 'agent-unsupported' },
					{ requestId: 'setting-1', status: 'rejected', code: 'agent-unsupported' },
				],
				settingMessage: 'このエージェントのモデルと effort は、アプリからは変えられません。PC のターミナルで変えてください',
			});
		} finally {
			chat.dispose();
		}
	}));

	test('a Rex pane follows the Antigravity CLI conversation of its folder from the conversation list, and decides nothing when two fit', () => withFakeHome(async home => {
		const token = 'rex-agent-agy';
		const one = '00000000-0000-4000-8000-00000000a601';
		const two = '00000000-0000-4000-8000-00000000a602';
		const workspace = join(home, 'work');
		await mkdir(workspace, { recursive: true });
		const transcriptOf = (id: string) => join(paradisAntigravityBrainRoot(home), id, '.system_generated', 'logs', 'transcript_full.jsonl');
		for (const id of [one, two]) {
			await mkdir(join(paradisAntigravityBrainRoot(home), id, '.system_generated', 'logs'), { recursive: true });
			await writeFile(transcriptOf(id), [
				JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-19T01:00:00Z', content: '<USER_REQUEST>README を読んで</USER_REQUEST>' }),
				JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-19T01:00:01Z', model: 'gemini-test', content: `会話 ${id.slice(-1)} の返事です` }),
				'',
			].join('\n'));
		}
		const sent: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat((_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))), () => { }, () => { }, new NullLogService());
		try {
			assert.strictEqual(chat.syncPanes(-7, 'rex-session', 1, 1, [{ terminalId: 1_000_000_000, token, cwd: workspace }]), true);
			const now = Date.now();
			const summary = (id: string, updatedAt: number, folder: string) => ({ id, updatedAt, workspaces: [folder] });
			const ambiguous = await chat.reconcileRexAntigravity(token, workspace, now - 15_000, () => [summary(one, now, workspace), summary(two, now, workspace)]);
			const stale = await chat.reconcileRexAntigravity(token, workspace, now - 15_000, () => [summary(one, now - 60_000, workspace), summary(two, now, join(home, 'elsewhere'))]);
			const bound = await chat.reconcileRexAntigravity(token, workspace, now - 15_000, () => [summary(one, now, workspace), summary(two, now, join(home, 'elsewhere'))]);
			chat.handleInbound('phone', new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1_000_000_000, token })));
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the Antigravity CLI conversation was not sent');
			const snapshot = sent.find(message => message.t === 'snapshot')!;
			assert.deepStrictEqual({ ambiguous, stale, bound, agent: snapshot.agent, reply: JSON.stringify(snapshot.messages).includes('会話 1 の返事です') }, {
				ambiguous: 'ambiguous', stale: 'none', bound: 'bound', agent: 'antigravity', reply: true,
			});
		} finally {
			chat.dispose();
		}
	}));

	test('refuses a setting change for a Codex pane at the entrance, and tells the app that its model cannot be changed', () => withFakeHome(async home => {
		const token = 'pane-codex-setting';
		const threadId = '00000000-0000-4000-8000-00000000c0d1';
		const transcriptPath = join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-2026-01-01T00-00-00-${threadId}.jsonl`);
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: threadId, transcriptPath, cwd: '/workspace', agentKind: 'codex', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Codex conversation was not followed');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const snapshot = sent.find(message => message.t === 'snapshot')!;
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/claudeSetting', id: 1, token, epoch, requestId: 'setting-1', setting: 'model', value: 'opus' });
			await waitFor(() => sent.length >= 1, 'the setting was not answered');
			assert.deepStrictEqual({
				agent: snapshot.agent,
				capabilities: snapshot.capabilities,
				info: snapshot.info,
				dispatched: actions.length,
				reply: sent.map(message => ({ requestId: message.requestId, status: message.status, code: message.code, message: message.message })),
			}, {
				agent: 'codex',
				capabilities: { agentActions: true },
				info: { modelControl: 'none', resumeKey: paradisAgentSessionKey('codex', threadId) },
				dispatched: 0,
				reply: [{ requestId: 'setting-1', status: 'rejected', code: 'agent-unsupported', message: 'このエージェントのモデルと effort は、アプリからは変えられません。PC のターミナルで変えてください' }],
			});
		} finally {
			chat.dispose();
		}
	}));

	test('sends a Codex and an Antigravity CLI pane only the snapshot fields of their kind, and refuses the Claude-only requests', () => withFakeHome(async home => {
		const threadId = '00000000-0000-4000-8000-00000000c0d2';
		const conversationId = '00000000-0000-4000-8000-00000000a6e2';
		const panes = [
			{ terminalId: 1, token: 'pane-codex-fields', agentKind: 'codex' as const, sessionId: threadId, transcriptPath: join(home, '.codex', 'sessions', '2026', '01', '01', `rollout-2026-01-01T00-00-00-${threadId}.jsonl`) },
			{ terminalId: 2, token: 'pane-antigravity-fields', agentKind: 'antigravity' as const, sessionId: conversationId, transcriptPath: join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl') },
		];
		const sent: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, () => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		const fields = ['monitors', 'shells', 'workflows', 'teams', 'pcDraft', 'asyncQuestions', 'sessionStatus'];
		// 一覧に上位の会話の行がある（記録のファイルはまだ無い）
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			// PC の書きかけは、アプリが広告していても Claude Code の会話にしか付かない
			chat.setMobileCapabilityCheck(async () => true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, panes.map(pane => ({ terminalId: pane.terminalId, token: pane.token }))), true);
			const seen: Record<string, unknown> = {};
			for (const pane of panes) {
				fireParadisAgentHookEvent({ token: pane.token, event: 'SessionStart', sessionId: pane.sessionId, transcriptPath: pane.transcriptPath, cwd: '/workspace', agentKind: pane.agentKind, at: Date.now() });
				await waitFor(() => access.tailers.has(pane.token), `the ${pane.agentKind} conversation was not followed`);
				sent.length = 0;
				inbound({ t: 'attach', id: pane.terminalId, token: pane.token });
				await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
				const snapshot = sent.find(message => message.t === 'snapshot')!;
				const epoch = access.tailers.get(pane.token)!.epoch;
				sent.length = 0;
				inbound({ t: 'action/closePanel', id: pane.terminalId, token: pane.token, epoch, requestId: 'close-1' });
				inbound({ t: 'shell-output', id: pane.terminalId, token: pane.token, epoch, requestId: 'shell-1', shellIds: ['b1'] });
				await waitFor(() => sent.length >= 2, 'the Claude-only requests were not answered');
				seen[pane.agentKind] = {
					fields: fields.filter(field => Object.prototype.hasOwnProperty.call(snapshot, field)),
					asyncQuestions: snapshot.asyncQuestions,
					replies: sent.map(message => ({ t: message.t, requestId: message.requestId, status: message.status, code: message.code, error: message.error })),
				};
			}
			assert.deepStrictEqual(seen, {
				codex: {
					fields: ['asyncQuestions', 'sessionStatus'],
					asyncQuestions: [],
					replies: [
						{ t: 'action-result', requestId: 'close-1', status: 'rejected', code: 'stale-session', error: undefined },
						{ t: 'shell-output', requestId: 'shell-1', status: undefined, code: undefined, error: 'stale-session' },
					],
				},
				antigravity: {
					fields: ['sessionStatus'],
					asyncQuestions: undefined,
					replies: [
						{ t: 'action-result', requestId: 'close-1', status: 'rejected', code: 'stale-session', error: undefined },
						{ t: 'shell-output', requestId: 'shell-1', status: undefined, code: undefined, error: 'stale-session' },
					],
				},
			});
		} finally {
			chat.dispose();
		}
	}));

	test('answers an Antigravity CLI approval from the mobile card: the hook ends without a decision and the window types 1 on agy\'s prompt, only while the mobile app watches the pane', () => withFakeHome(async home => {
		const token = 'pane-antigravity-approval';
		// 偽の会話の id（手元の agy の会話とは重ならない）。記録のファイルは作らない
		const conversationId = '00000000-0000-4000-8000-00000000a6e2';
		const transcriptPath = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; approvalInteractions(): readonly { readonly id: string; readonly request?: unknown }[] }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		const register = (sessionId: string, toolUseId: string) => paradisAntigravityApprovalHold.register(token, { sessionId, toolUseId, toolName: 'run_command' });
		paradisAntigravityApprovalHold.setPresence(() => true);
		paradisAntigravityApprovalHold.setGate((candidate, sessionId) => chat.canHoldAntigravityApproval(candidate, sessionId));
		// 一覧に上位の会話の行がある（記録のファイルはまだ無い）
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Antigravity CLI conversation was not followed');
			// モバイルがペインを開くまでは待たない（agy の TUI の許可の画面に任せる）
			const beforeAttach = register(conversationId, 'call_0');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const otherConversation = register('00000000-0000-4000-8000-00000000a6e3', 'call_9');
			const decision = paradisAntigravityApprovalHold.wait(token, register(conversationId, 'call_1')!);
			// 許可のスクリプトが流す許可の hook（agy の PreToolUse の本文のまま）
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(),
				toolName: 'run_command', toolInput: { CommandLine: 'npm test', toolSummary: 'テストを走らせる' }, toolUseId: 'call_1',
			});
			await waitFor(() => access.tailers.get(token)!.approvalInteractions().some(card => card.id === 'call_1'), 'the approval card was not shown');
			const card = access.tailers.get(token)!.approvalInteractions().find(candidate => candidate.id === 'call_1')!;
			// カードが出ても待ってよいまま（帳簿の掃除が待ちを打ち切らない）。開いているアプリが裏に回っていれば待たない
			const gateWithCard = [chat.canHoldAntigravityApproval(token, conversationId, () => true), chat.canHoldAntigravityApproval(token, conversationId, mobileId => mobileId !== 'mobile-1')];
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/answerApproval', id: 1, token, epoch, requestId: 'approve-1', interactionId: 'call_1', choice: 'yes' });
			inbound({ t: 'action/answerApproval', id: 1, token, epoch, requestId: 'approve-2', interactionId: 'call_1', choice: 'yes' });
			await waitFor(() => sent.filter(message => message.t === 'action-result').length >= 1 && actions.length >= 1, 'the answers were not replied');
			assert.deepStrictEqual({
				beforeAttach,
				otherConversation,
				request: card.request,
				gateWithCard,
				decision: await decision,
				replies: sent.filter(message => message.t === 'action-result').map(message => ({ requestId: message.requestId, status: message.status, code: message.code })),
				cardsLeft: access.tailers.get(token)!.approvalInteractions().map(candidate => candidate.id),
				typed: actions.map(action => ({ t: action.t, parts: action.parts, agent: action.agent, approvalPiece: action.approvalPiece })),
			}, {
				beforeAttach: undefined,
				otherConversation: undefined,
				request: { tool: 'run_command', kind: 'bash', command: 'npm test', description: 'テストを走らせる' },
				gateWithCard: [true, false],
				// hook は決めずに終わる（agy の既定のモードは allow でも自分の許可の画面を出す）。画面へは window が `1` を打つ
				decision: undefined,
				replies: [
					{ requestId: 'approve-2', status: 'rejected', code: 'agent-unsupported' },
				],
				// 画面で答えるまでカードは残る（ツールの PostToolUse で消える）
				cardsLeft: ['call_1'],
				typed: [{ t: 'action/interaction', parts: ['1'], agent: 'antigravity', approvalPiece: 'npmtest' }],
			});
		} finally {
			paradisAntigravityApprovalHold.setPresence(() => false);
			paradisAntigravityApprovalHold.setGate(() => false);
			chat.dispose();
		}
	}));

	test('lets the desktop chat end an Antigravity CLI approval hook without a decision only after it holds the claim, and keeps the card for the keys', () => withFakeHome(async home => {
		const token = 'pane-antigravity-approval-desktop';
		// 偽の会話の id（手元の agy の会話とは重ならない）。記録のファイルは作らない
		const conversationId = '00000000-0000-4000-8000-00000000a6e8';
		const transcriptPath = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, () => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { approvalInteractions(): readonly { readonly id: string; readonly expired?: true }[] }> };
		paradisAntigravityApprovalHold.setPresence(() => true);
		paradisAntigravityApprovalHold.setGate((candidate, sessionId) => chat.canHoldAntigravityApproval(candidate, sessionId));
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Antigravity CLI conversation was not followed');
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token })));
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const decision = paradisAntigravityApprovalHold.wait(token, paradisAntigravityApprovalHold.register(token, { sessionId: conversationId, toolUseId: 'call_1', toolName: 'run_command' })!);
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(),
				toolName: 'run_command', toolInput: { CommandLine: 'npm test' }, toolUseId: 'call_1',
			});
			await waitFor(() => access.tailers.get(token)!.approvalInteractions().some(card => card.id === 'call_1'), 'the approval card was not shown');
			const withoutClaim = chat.releaseDesktopAntigravityApproval(token, 'call_1');
			const waitingBefore = paradisAntigravityApprovalHold.isWaiting(token, 'call_1');
			const claimed = chat.claimDesktopInteraction(token, 'approval', 'call_1');
			const released = chat.releaseDesktopAntigravityApproval(token, 'call_1');
			// 前に手放した後の押し直し（hook はもう待っていない）も、カードが待っていれば打ってよい
			const again = chat.releaseDesktopAntigravityApproval(token, 'call_1');
			const unknownCard = chat.releaseDesktopAntigravityApproval(token, 'call_9');
			assert.deepStrictEqual({
				withoutClaim, waitingBefore, claimed, released, again, unknownCard,
				decision: await decision,
				waitingAfter: paradisAntigravityApprovalHold.isWaiting(token, 'call_1'),
				cards: access.tailers.get(token)!.approvalInteractions().map(card => ({ id: card.id, expired: card.expired })),
			}, {
				withoutClaim: false, waitingBefore: true, claimed: true, released: true, again: true, unknownCard: false,
				// hook は決めずに終わる（agy が自分の許可の画面を出し、チャット表示が `1` を打つ）
				decision: undefined,
				waitingAfter: false,
				cards: [{ id: 'call_1', expired: undefined }],
			});
		} finally {
			paradisAntigravityApprovalHold.setPresence(() => false);
			paradisAntigravityApprovalHold.setGate(() => false);
			chat.dispose();
		}
	}));

	test('shows a card for an Antigravity CLI permission the hook did not hold once the window sees that prompt, and answers it with the measured keys', () => withFakeHome(async home => {
		const token = 'pane-antigravity-approval-unheld';
		// 偽の会話の id（手元の agy の会話とは重ならない）。記録のファイルは作らない
		const conversationId = '00000000-0000-4000-8000-00000000a6e9';
		const transcriptPath = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			(_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; approvalInteractions(): readonly { readonly id: string; readonly request?: unknown }[] }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		// agy 1.5.28 の許可の画面の下端（paradisAntigravityAnswerKeys.test.ts と同じ実画面）
		const prompt = (command: string) => `Requesting permission for:\n   ${command}\nRun this command?\n> 1. Yes, run command\n  4. No, cancel\nesc to cancel`;
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Antigravity CLI conversation was not followed');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			// 許可の hook は待たなかった（モバイルが前面でない等）。通知の hook の PreToolUse だけが届く
			const beforeCall = chat.noteDesktopAntigravityPrompt(token, prompt('touch /tmp/agy-impl/marks/p1'));
			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(),
				toolName: 'run_command', toolInput: { CommandLine: 'touch /tmp/agy-impl/marks/p1' }, toolUseId: 'call_5',
			});
			await new Promise(resolve => setTimeout(resolve, 50));
			const otherPrompt = chat.noteDesktopAntigravityPrompt(token, prompt('touch /tmp/agy-impl/marks/p2'));
			// 先頭 32 文字が同じで後ろだけ違う呼び出しが 2 つあると、全文が見えている方を採る。全文が見えなければ作らない
			const long = (tail: string) => `cd /Users/example/projects/app && npm test -- ${tail}`;
			fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(), toolName: 'run_command', toolInput: { CommandLine: long('alpha') }, toolUseId: 'call_a' });
			fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(), toolName: 'run_command', toolInput: { CommandLine: long('beta') }, toolUseId: 'call_b' });
			await new Promise(resolve => setTimeout(resolve, 50));
			const folded = chat.noteDesktopAntigravityPrompt(token, prompt('cd /Users/example/projects/app && npm test -- …'));
			const fullBeta = chat.noteDesktopAntigravityPrompt(token, prompt(long('beta')));
			// 端末で答えて終わった
			for (const toolUseId of ['call_a', 'call_b']) {
				fireParadisAgentHookEvent({ token, event: 'PostToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(), toolName: 'run_command', toolUseId });
			}
			await waitFor(() => !access.tailers.get(token)!.approvalInteractions().some(card => card.id === 'call_b'), 'the finished approval card was not cleared');
			const noted = chat.noteDesktopAntigravityPrompt(token, prompt('touch /tmp/agy-impl/marks/p1'));
			await waitFor(() => access.tailers.get(token)!.approvalInteractions().some(card => card.id === 'call_5'), 'the approval card was not shown');
			const again = chat.noteDesktopAntigravityPrompt(token, prompt('touch /tmp/agy-impl/marks/p1'));
			const epoch = access.tailers.get(token)!.epoch;
			sent.length = 0;
			inbound({ t: 'action/answerApproval', id: 1, token, epoch, requestId: 'deny-1', interactionId: 'call_5', choice: 'no' });
			await waitFor(() => actions.length >= 1, 'the deny was not passed to the window');
			assert.deepStrictEqual({
				beforeCall, otherPrompt, folded, fullBeta, noted, again,
				typed: actions.map(action => ({ t: action.t, parts: action.parts, agent: action.agent, approvalPiece: action.approvalPiece })),
			}, {
				beforeCall: undefined, otherPrompt: undefined, folded: undefined,
				fullBeta: { id: 'call_b', piece: 'cd/Users/example/projects/app&&n' },
				noted: { id: 'call_5', piece: 'touch/tmp/agy-impl/marks/p1' }, again: undefined,
				// 拒否は Esc（hook が待っていないので、画面へ打つ）
				typed: [{ t: 'action/interaction', parts: ['\x1b'], agent: 'antigravity', approvalPiece: 'touch/tmp/agy-impl/marks/p1' }],
			});
		} finally {
			chat.dispose();
		}
	}));

	test('turns an Antigravity CLI approval card into a timed-out card that cannot be pressed when the hold ends without an answer', () => withFakeHome(async home => {
		const token = 'pane-antigravity-approval-expired';
		// 偽の会話の id（手元の agy の会話とは重ならない）。記録のファイルは作らない
		const conversationId = '00000000-0000-4000-8000-00000000a6e4';
		const transcriptPath = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, () => { }, new NullLogService(),
		);
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; approvalInteractions(): readonly { readonly id: string; readonly choices?: readonly unknown[]; readonly expired?: true }[] }> };
		const inbound = (message: Record<string, unknown>) => chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify(message)));
		paradisAntigravityApprovalHold.setPresence(() => true);
		paradisAntigravityApprovalHold.setGate((candidate, sessionId) => chat.canHoldAntigravityApproval(candidate, sessionId));
		paradisAntigravityApprovalHold.setOnUnanswered((candidate, toolUseId) => chat.expireAntigravityApproval(candidate, toolUseId));
		// 一覧に上位の会話の行がある（記録のファイルはまだ無い）
		await listAntigravityConversations(home, [{ id: conversationId }]);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.tailers.has(token), 'the Antigravity CLI conversation was not followed');
			inbound({ t: 'attach', id: 1, token });
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			// スクリプトが打ち切った（上限を過ぎた）ことにする
			const controller = new AbortController();
			const decision = paradisAntigravityApprovalHold.wait(token, paradisAntigravityApprovalHold.register(token, { sessionId: conversationId, toolUseId: 'call_1', toolName: 'run_command' })!, controller.signal);
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(),
				toolName: 'run_command', toolInput: { CommandLine: 'npm test' }, toolUseId: 'call_1',
			});
			await waitFor(() => access.tailers.get(token)!.approvalInteractions().some(card => card.id === 'call_1'), 'the approval card was not shown');
			const before = access.tailers.get(token)!.approvalInteractions().map(card => ({ id: card.id, choices: card.choices?.length, expired: card.expired }));
			controller.abort();
			await waitFor(() => access.tailers.get(token)!.approvalInteractions().some(card => card.expired === true), 'the approval card did not time out');
			// アプリへ送った最後の interaction（delta・snapshot）にも載る
			const lastSentInteraction = () => [...sent].reverse().find(message => message.interaction !== undefined && message.interaction !== null)?.interaction as { readonly id: string; readonly choices?: readonly unknown[]; readonly expired?: true } | undefined;
			await waitFor(() => lastSentInteraction()?.expired === true, 'the timed-out card was not sent to the app');
			const wire = lastSentInteraction()!;
			sent.length = 0;
			inbound({ t: 'action/answerApproval', id: 1, token, epoch: access.tailers.get(token)!.epoch, requestId: 'approve-1', interactionId: 'call_1', choice: 'yes' });
			await waitFor(() => sent.some(message => message.t === 'action-result'), 'the answer was not replied');
			assert.deepStrictEqual({
				before,
				wire: { id: wire.id, choices: wire.choices, expired: wire.expired },
				decision: await decision,
				// カードは残し（端末で答えるまでペインは許可待ち）、選択肢を外す
				after: access.tailers.get(token)!.approvalInteractions().map(card => ({ id: card.id, choices: card.choices, expired: card.expired })),
				replies: sent.filter(message => message.t === 'action-result').map(message => ({ requestId: message.requestId, status: message.status })),
			}, {
				before: [{ id: 'call_1', choices: 2, expired: undefined }],
				wire: { id: 'call_1', choices: [], expired: true },
				decision: undefined,
				after: [{ id: 'call_1', choices: [], expired: true }],
				replies: [{ requestId: 'approve-1', status: 'rejected' }],
			});
		} finally {
			paradisAntigravityApprovalHold.setPresence(() => false);
			paradisAntigravityApprovalHold.setGate(() => false);
			paradisAntigravityApprovalHold.setOnUnanswered(() => { });
			chat.dispose();
		}
	}));

	test('gives the resume key of an Antigravity CLI pane only to a phone that advertises agent.queued-send-confirm.v1', () => withFakeHome(async home => {
		// 偽の HOME に自作の偽の会話を置く（本物の ~/.gemini には触らない）
		const token = 'pane-antigravity-resume-key';
		const conversationId = '00000000-0000-4000-8000-00000000a6e9';
		const logs = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs');
		const transcriptPath = join(logs, 'transcript_full.jsonl');
		const sent: { readonly mobileId: string; readonly message: Record<string, unknown> }[] = [];
		const chat = createParadisTestAgentChat((mobileId, payload) => sent.push({ mobileId, message: JSON.parse(new TextDecoder().decode(payload)) }), () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { readonly epoch: string; readonly rev: number; readonly messages: readonly unknown[]; readonly delegate: { onEpochReset(): void } }>;
			pushInfoToSubscribers(token: string): void;
		};
		/** 2 台それぞれに届いた、その種類の電文の最後の `info`。 */
		const infos = (t: string) => ['phone-old', 'phone-new'].map(mobileId => sent.filter(entry => entry.mobileId === mobileId && entry.message.t === t && entry.message.info !== undefined).at(-1)?.message.info);
		const count = (t: string) => sent.filter(entry => entry.message.t === t && entry.message.info !== undefined).length;
		try {
			await mkdir(logs, { recursive: true });
			await writeFile(transcriptPath, [
				{ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '<USER_REQUEST>\n一覧を見て\n</USER_REQUEST>' },
				{ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-16T01:00:01Z', model: 'gemini-3.8-flash-high', content: 'README.md があります' },
			].map(line => JSON.stringify(line)).join('\n') + '\n');
			// 古いアプリ（phone-old）は何も広告しない。新しいアプリ（phone-new）だけが、預かりを必ず確かめると広告する
			chat.setMobileCapabilityCheck(async (mobileId, name) => mobileId === 'phone-new' && name === 'agent.queued-send-confirm.v1');
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => (access.tailers.get(token)?.messages.length ?? 0) >= 2, 'the Antigravity CLI record was not read');
			for (const mobileId of ['phone-old', 'phone-new']) {
				chat.handleInbound(mobileId, new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token })));
			}
			await waitFor(() => count('snapshot') >= 2, 'the attaches did not answer with a snapshot');
			const attach = infos('snapshot');
			// 全購読者へ同じ電文を配る 2 つの経路でも、古いアプリへは足さない
			sent.length = 0;
			access.pushInfoToSubscribers(token);
			await waitFor(() => count('delta') >= 2, 'the info was not pushed');
			const pushed = infos('delta');
			sent.length = 0;
			access.tailers.get(token)!.delegate.onEpochReset();
			await waitFor(() => count('snapshot') >= 2, 'the re-read snapshot was not sent');
			const reread = infos('snapshot');
			// つなぎ直しの attach（続きだけを返す delta）でも同じ
			sent.length = 0;
			const tailer = access.tailers.get(token)!;
			for (const mobileId of ['phone-old', 'phone-new']) {
				chat.handleInbound(mobileId, new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token, epoch: tailer.epoch, afterRev: tailer.rev })));
			}
			await waitFor(() => count('delta') >= 2, 'the re-attaches did not answer with a delta');
			const reattach = infos('delta');
			// 広告を確かめられなかったときは、広告していない扱い（鍵を載せない）
			sent.length = 0;
			chat.setMobileCapabilityCheck(async () => { throw new Error('the capability check failed'); });
			chat.handleInbound('phone-new', new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token })));
			await waitFor(() => count('snapshot') >= 1, 'the attach after the failed check did not answer');
			const checkFailed = infos('snapshot')[1];
			sent.length = 0;
			access.pushInfoToSubscribers(token);
			await waitFor(() => count('delta') >= 2, 'the info was not pushed after the failed check');
			const pushedAfterFailedCheck = infos('delta');
			const without = { model: 'gemini-3.8-flash-high', modelControl: 'none' };
			const withKey = { ...without, resumeKey: paradisAgentSessionKey('antigravity', conversationId) };
			assert.deepStrictEqual({ attach, pushed, reread, reattach, checkFailed, pushedAfterFailedCheck, desktop: (await chat.getDesktopChat(token, undefined))?.info }, {
				attach: [without, withKey], pushed: [without, withKey], reread: [without, withKey], reattach: [without, withKey],
				checkFailed: without, pushedAfterFailedCheck: [without, without], desktop: without,
			});
		} finally {
			chat.dispose();
		}
	}));

	test('shows an Antigravity CLI conversation read from its record, and its question from the hook before the record has it', () => withFakeHome(async home => {
		// 偽の HOME に自作の偽の会話を置く（本物の ~/.gemini には触らない）
		const token = 'pane-antigravity-record';
		const conversationId = '00000000-0000-4000-8000-00000000a6e3';
		const logs = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs');
		const transcriptPath = join(logs, 'transcript_full.jsonl');
		const sent: Record<string, unknown>[] = [];
		const actions: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat((_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))), (_mobileId, _windowId, _windowSession, _generation, payload) => actions.push(JSON.parse(new TextDecoder().decode(payload))), () => { }, new NullLogService());
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; readonly messages: readonly { readonly kind: string; readonly text: string; readonly toolUseId?: string }[]; readonly pendingQuestions: ReadonlySet<string> }> };
		try {
			await mkdir(logs, { recursive: true });
			await writeFile(transcriptPath, [
				{ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '<USER_REQUEST>\n一覧を見て\n</USER_REQUEST>' },
				{ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-16T01:00:01Z', model: 'gemini-3.8-flash-high', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }] },
				{ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-11-16T01:00:02Z', content: 'README.md' },
				{ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-16T01:00:03Z', model: 'gemini-3.8-flash-high', content: 'README.md があります' },
			].map(line => JSON.stringify(line)).join('\n') + '\n');
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => (access.tailers.get(token)?.messages.length ?? 0) >= 4, 'the Antigravity CLI record was not read');
			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(),
				toolName: 'ask_question', toolInput: { questions: [{ question: 'どちらにしますか', options: ['A', 'B'], is_multi_select: false }] },
			});
			await waitFor(() => (access.tailers.get(token)?.pendingQuestions.size ?? 0) > 0, 'the question from the hook was not shown');
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token })));
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const snapshot = sent.filter(message => message.t === 'snapshot').at(-1)!;
			const interaction = snapshot.interaction as { kind: string; id: string; questions?: readonly { readonly text: string; readonly options?: readonly { readonly label: string }[] }[] };
			// 質問の回答を待っている間は、発言は PC の端末へ打たない。回答は測ったキーと、各キーの前に照らす問いを window へ渡す
			const epoch = (access.tailers.get(token) as unknown as { readonly epoch: string }).epoch;
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({ t: 'action/sendMessage', id: 1, token, epoch, requestId: 'send-1', text: 'A で' })));
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({ t: 'action/answerQuestion', id: 1, token, epoch, requestId: 'answer-1', interactionId: interaction.id, answers: [{ kind: 'option', index: 0 }] })));
			await waitFor(() => sent.filter(message => message.t === 'action-result').length >= 1 && actions.length >= 1, 'the actions were not answered');
			assert.deepStrictEqual({
				replies: sent.filter(message => message.t === 'action-result').map(message => ({ requestId: message.requestId, status: message.status, code: message.code })),
				typed: actions.map(action => ({ t: action.t, parts: action.parts, agent: action.agent, antigravityScreens: action.antigravityScreens })),
			}, {
				replies: [{ requestId: 'send-1', status: 'rejected', code: 'agent-busy' }],
				typed: [{ t: 'action/interaction', parts: ['1'], agent: 'antigravity', antigravityScreens: [{ index: 1, count: 1, textHead: 'どちらにしますか' }] }],
			});
			assert.deepStrictEqual({
				agent: snapshot.agent,
				info: snapshot.info,
				messages: (snapshot.messages as { kind: string; text: string; toolUseId?: string }[]).filter(message => message.kind !== 'question').map(message => ({ kind: message.kind, text: message.text, toolUseId: message.toolUseId })),
				question: (snapshot.messages as { kind: string; text: string; options?: { label: string }[] }[]).filter(message => message.kind === 'question').map(message => ({ text: message.text, options: message.options?.map(option => option.label) })),
				interaction: interaction.kind,
			}, {
				agent: 'antigravity',
				info: { model: 'gemini-3.8-flash-high', modelControl: 'none' },
				messages: [
					{ kind: 'text', text: '一覧を見て', toolUseId: undefined },
					{ kind: 'tool_use', text: '{"CommandLine":"ls"}', toolUseId: 'agy-1-0' },
					{ kind: 'tool_result', text: 'README.md', toolUseId: 'agy-1-0' },
					{ kind: 'text', text: 'README.md があります', toolUseId: undefined },
				],
				question: [{ text: 'どちらにしますか', options: ['A', 'B'] }],
				interaction: 'question',
			});
		} finally {
			chat.dispose();
		}
	}));

	test('keeps one Antigravity CLI question card when the record has the question before the hook, and clears it when the result is written', () => withFakeHome(async home => {
		const token = 'pane-antigravity-record-first';
		const conversationId = '00000000-0000-4000-8000-00000000a6e4';
		const logs = join(paradisAntigravityBrainRoot(home), conversationId, '.system_generated', 'logs');
		const transcriptPath = join(logs, 'transcript_full.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { tailers: Map<string, { readonly messages: readonly { readonly kind: string; readonly toolUseId?: string }[]; readonly pendingQuestions: ReadonlySet<string> }>; hookProcessing: Map<string, unknown> };
		const question = { question: 'どちらにしますか', options: ['A', 'B'], is_multi_select: false };
		try {
			await mkdir(logs, { recursive: true });
			await writeFile(transcriptPath, JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '<USER_REQUEST>\n選んで\n</USER_REQUEST>' }) + '\n');
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => (access.tailers.get(token)?.messages.length ?? 0) >= 1, 'the Antigravity CLI record was not read');
			// 質問の行が記録に書かれ、hook より先に読まれる
			await appendFile(transcriptPath, JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-16T01:00:01Z', model: 'gemini-3.8-flash-high', tool_calls: [{ name: 'ask_question', args: { questions: [question] } }] }) + '\n');
			await waitFor(() => (access.tailers.get(token)?.pendingQuestions.size ?? 0) > 0, 'the question in the record was not waiting for an answer');
			// 記録を読んだ後に hook が届く（hook の配送が遅れた）
			fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: conversationId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(), toolName: 'ask_question', toolInput: { questions: [question] } });
			await waitFor(() => !access.hookProcessing.has(token), 'the question hook was not handled');
			// 結果が記録に書かれる。hook の質問が別のカードとして足されていれば、その回答待ちは結果では解けずに残る
			await appendFile(transcriptPath, JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-11-16T01:00:02Z', content: 'User answered: A' }) + '\n');
			await waitFor(() => access.tailers.get(token)!.pendingQuestions.size === 0, 'the answer in the record did not clear the question');
			assert.deepStrictEqual(access.tailers.get(token)!.messages.filter(message => message.kind === 'question').map(message => message.toolUseId), ['agy-1-0']);
		} finally {
			chat.dispose();
		}
	}));

	test('drops the hooks of an Antigravity CLI child conversation, without changing the pane conversation or its question state', () => withFakeHome(async home => {
		const token = 'pane-antigravity-parent';
		const brain = paradisAntigravityBrainRoot(home);
		const parentId = '00000000-0000-4000-8000-00000000a6e5';
		const childId = '00000000-0000-4000-8000-00000000a6e6';
		const parentPath = join(brain, parentId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const childPath = join(brain, childId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { paneSessions: Map<string, { readonly transcriptPath: string }>; desktopInteractions: Map<string, unknown>; sessionEndedAt: Map<string, number>; hookProcessing: Map<string, unknown> };
		try {
			await mkdir(join(brain, childId, '.system_generated', 'logs'), { recursive: true });
			// 子の会話は親から渡された指示（SYSTEM_MESSAGE）で始まる。一覧には親の行だけがある（子は記録の先頭で決める経路）
			await listAntigravityConversations(home, [{ id: parentId }]);
			await writeFile(childPath, JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '<SYSTEM_MESSAGE>調べて</SYSTEM_MESSAGE>' }) + '\n');
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: parentId, transcriptPath: parentPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => access.paneSessions.get(token)?.transcriptPath === parentPath, 'the parent conversation was not followed');
			fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: childId, transcriptPath: childPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: childId, transcriptPath: childPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now(), toolName: 'ask_question', toolInput: { questions: [{ question: '子の質問', options: ['A'] }] } });
			fireParadisAgentHookEvent({ token, event: 'SessionEnd', sessionId: childId, transcriptPath: childPath, cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
			await waitFor(() => !access.hookProcessing.has(token), 'the child hooks were not handled');
			assert.deepStrictEqual({
				transcriptPath: access.paneSessions.get(token)?.transcriptPath,
				interaction: access.desktopInteractions.has(token),
				exited: access.sessionEndedAt.has(token),
			}, { transcriptPath: parentPath, interaction: false, exited: false });
		} finally {
			chat.dispose();
		}
	}));

	test('decides an Antigravity CLI child conversation from the conversation list, and binds no pane to a conversation it cannot place yet', () => withFakeHome(async home => {
		const brain = paradisAntigravityBrainRoot(home);
		const pathOf = (id: string) => join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl');
		const parentId = '00000000-0000-4000-8000-00000000a701';
		const otherParentId = '00000000-0000-4000-8000-00000000a705';
		const listedChildId = '00000000-0000-4000-8000-00000000a702';
		const unlistedChildId = '00000000-0000-4000-8000-00000000a703';
		const laterTopId = '00000000-0000-4000-8000-00000000a704';
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { hookProcessing: Map<string, unknown> };
		const hook = (token: string, sessionId: string) => fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId, transcriptPath: pathOf(sessionId), cwd: '/workspace', agentKind: 'antigravity', at: Date.now() });
		const settled = (token: string) => waitFor(() => !access.hookProcessing.has(token), 'the hooks were not handled');
		const sessionOf = (token: string) => chat.antigravityPaneSessions().find(session => session.token === token)?.sessionId;
		try {
			// 一覧の親子の列: 親は上位、子は親を持つ。どの会話も記録のファイルはまだ無い
			await listAntigravityConversations(home, [{ id: parentId }, { id: listedChildId, parentId }, { id: otherParentId }]);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-listed' }, { terminalId: 2, token: 'pane-child-first' }, { terminalId: 3, token: 'pane-unplaced' }]), true);
			// 空のペインへ、子の hook が親より先に届く（一覧で子と分かる・一覧にも記録にも無い、の両方）
			hook('pane-listed', listedChildId);
			hook('pane-child-first', unlistedChildId);
			await Promise.all([settled('pane-listed'), settled('pane-child-first')]);
			const childFirst = { listed: sessionOf('pane-listed'), unlisted: sessionOf('pane-child-first') };
			// 続いて親の hook が届く。その後の子の hook でも親のまま
			hook('pane-listed', parentId);
			hook('pane-child-first', otherParentId);
			await waitFor(() => sessionOf('pane-listed') === parentId && sessionOf('pane-child-first') === otherParentId, 'the parent conversation was not bound');
			hook('pane-listed', listedChildId);
			hook('pane-child-first', unlistedChildId);
			await Promise.all([settled('pane-listed'), settled('pane-child-first')]);
			const afterParent = { listed: sessionOf('pane-listed'), unlisted: sessionOf('pane-child-first') };
			// 一覧にも記録にも無い上位の会話: 決まるまで結ばず、記録の先頭の行（USER_INPUT）ができた次の hook で結ぶ
			hook('pane-unplaced', laterTopId);
			await settled('pane-unplaced');
			const unplaced = sessionOf('pane-unplaced');
			await mkdir(join(brain, laterTopId, '.system_generated', 'logs'), { recursive: true });
			await writeFile(pathOf(laterTopId), JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '調べて' }) + '\n');
			hook('pane-unplaced', laterTopId);
			await waitFor(() => sessionOf('pane-unplaced') === laterTopId, 'the conversation was not bound after its record appeared');
			assert.deepStrictEqual({ childFirst, afterParent, unplaced }, {
				childFirst: { listed: undefined, unlisted: undefined },
				afterParent: { listed: parentId, unlisted: otherParentId },
				unplaced: undefined,
			});
		} finally {
			chat.dispose();
		}
	}));

	test('lists the Antigravity CLI conversation of a pane for the "open on the PC" check: not the child conversation, back after a restart, gone with the pane', () => withFakeHome(async home => {
		const token = 'pane-antigravity-live';
		const brain = paradisAntigravityBrainRoot(home);
		const parentId = '00000000-0000-4000-8000-00000000a6f5';
		const childId = '00000000-0000-4000-8000-00000000a6f6';
		const parentPath = join(brain, parentId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const childPath = join(brain, childId, '.system_generated', 'logs', 'transcript_full.jsonl');
		const storePath = join(home, 'paradis-agent-sessions.json');
		const start = (store: ParadisAgentSessionStore) => createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService(), undefined, undefined, store);
		const hook = (event: string, sessionId: string, transcriptPath: string, at: number) => fireParadisAgentHookEvent({ token, event, sessionId, transcriptPath, cwd: '/workspace', agentKind: 'antigravity', at });
		const store = new ParadisAgentSessionStore(storePath, new NullLogService());
		const chat = start(store);
		let restarted: ParadisMobileAgentChat | undefined;
		let fromOldFile: ParadisMobileAgentChat | undefined;
		try {
			for (const [id, path, line] of [[parentId, parentPath, { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-16T01:00:00Z', content: '調べて' }], [childId, childPath, { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-11-16T01:00:01Z', content: '<SYSTEM_MESSAGE>調べて</SYSTEM_MESSAGE>' }]] as const) {
				await mkdir(join(brain, id, '.system_generated', 'logs'), { recursive: true });
				await writeFile(path, JSON.stringify(line) + '\n');
			}
			// モバイルは 1 台もつながっていない（先読みもしていない）
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			hook('SessionStart', parentId, parentPath, 1000);
			await waitFor(() => chat.antigravityPaneSessions().length === 1, 'the parent conversation was not listed');
			const plain = chat.antigravityPaneSessions();
			// 子の hook では、親の会話の「最後の hook の時刻」を進めない
			hook('SessionStart', childId, childPath, 2000);
			hook('PreToolUse', childId, childPath, 2100);
			await waitFor(() => !(chat as unknown as { hookProcessing: Map<string, unknown> }).hookProcessing.has(token), 'the child hooks were not handled');
			const whileSubagentRuns = chat.antigravityPaneSessions();
			await store.flush();
			// PC・shared process の再起動: 控えはディスクから戻り、ペインが同期されたら載る（agy は入力待ちで hook を出さない）
			restarted = start(new ParadisAgentSessionStore(storePath, new NullLogService()));
			const beforePaneSync = restarted.antigravityPaneSessions();
			assert.strictEqual(restarted.syncPanes(1, 'window-session-2', 1, 1, [{ terminalId: 1, token }]), true);
			await waitFor(() => restarted!.antigravityPaneSessions().length === 1, 'the conversation did not come back after the restart');
			// 再起動の後は、保存してあった hook の時刻と、控えを読み戻した時刻が付く
			const afterRestart = restarted.antigravityPaneSessions().map(session => ({ ...session, restoredAt: typeof session.restoredAt }));
			hook('PreToolUse', parentId, parentPath, 3000);
			await waitFor(() => restarted!.antigravityPaneSessions()[0]?.lastHookAt === 3000, 'the hook after the restart was not noted');
			const afterRestartHook = restarted.antigravityPaneSessions();
			// ペインが無くなった（ターミナルを閉じた）
			assert.strictEqual(restarted.syncPanes(1, 'window-session-2', 1, 2, []), true);
			// hook の時刻の項目が無い古い保存ファイル: 時刻は付かない（文は打たない側になる）
			const oldStorePath = join(home, 'paradis-agent-sessions-old.json');
			await writeFile(oldStorePath, JSON.stringify([{ token: 'pane-antigravity-old', agent: 'antigravity', transcriptPath: parentPath, sessionId: parentId, savedAt: Date.now() }]));
			fromOldFile = start(new ParadisAgentSessionStore(oldStorePath, new NullLogService()));
			assert.strictEqual(fromOldFile.syncPanes(1, 'window-session-3', 1, 1, [{ terminalId: 1, token: 'pane-antigravity-old' }]), true);
			await waitFor(() => fromOldFile!.antigravityPaneSessions().length === 1, 'the conversation of the old file did not come back');
			const oldFile = fromOldFile.antigravityPaneSessions().map(session => ({ ...session, restoredAt: typeof session.restoredAt }));
			assert.deepStrictEqual({ plain, whileSubagentRuns, beforePaneSync, afterRestart, afterRestartHook, oldFile, afterPaneClosed: restarted.antigravityPaneSessions() }, {
				plain: [{ token, sessionId: parentId, lastHookAt: 1000 }],
				whileSubagentRuns: [{ token, sessionId: parentId, lastHookAt: 1000 }],
				beforePaneSync: [],
				afterRestart: [{ token, sessionId: parentId, lastHookAt: 1000, restoredAt: 'number' }],
				afterRestartHook: [{ token, sessionId: parentId, lastHookAt: 3000 }],
				oldFile: [{ token: 'pane-antigravity-old', sessionId: parentId, restoredAt: 'number' }],
				afterPaneClosed: [],
			});
		} finally {
			chat.dispose();
			restarted?.dispose();
			fromOldFile?.dispose();
		}
	}));

	test('allows only the Antigravity CLI conversation records, not the other files of its folder', () => withFakeHome(async home => {
		const brain = paradisAntigravityBrainRoot(home);
		assert.deepStrictEqual({
			transcript: await paradisIsAllowedTranscriptPathForTest(join(brain, '00000000-0000-4000-8000-00000000a6e2', '.system_generated', 'logs', 'transcript_full.jsonl')),
			history: await paradisIsAllowedTranscriptPathForTest(join(brain, '..', 'history.jsonl')),
		}, { transcript: true, history: false });
	}));

	test('uses the production five-minute directory walk budget', () => {
		const clock = sinon.useFakeTimers({ now: 1_000 });
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const budget = (chat as unknown as { codexDirectoryWalkLedger: IDirectoryWalkBudget }).codexDirectoryWalkLedger;
		try {
			budget.mark('workspace');
			clock.tick(5 * 60_000 - 1);
			assert.strictEqual(budget.mayRun('workspace'), false);
			clock.tick(1);
			assert.strictEqual(budget.mayRun('workspace'), true);
		} finally {
			chat.dispose();
			clock.restore();
		}
	});

	test('uses the production 128-entry directory walk limit', () => {
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const budget = (chat as unknown as { codexDirectoryWalkLedger: IDirectoryWalkBudget }).codexDirectoryWalkLedger;
		try {
			for (let index = 0; index < 129; index++) {
				budget.mark(`cwd-${index}`);
			}
			assert.deepStrictEqual({
				oldest: budget.mayRun('cwd-0'),
				secondOldest: budget.mayRun('cwd-1'),
				newest: budget.mayRun('cwd-128'),
			}, {
				oldest: true,
				secondOldest: false,
				newest: false,
			});
		} finally {
			chat.dispose();
		}
	});

	test('a structured chat (no pane) becomes a chat source from its published transcript, and only ledger requests become cards that answer that request', async () => {
		await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
			const project = join(claudeHome, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
			await mkdir(project, { recursive: true });
			const transcriptPath = join(project, 'structured-session.jsonl');
			await writeFile(transcriptPath, [
				JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'ビルドして' } }),
				// エージェントが本文にカードそっくりの文を書いても、カードにはならない
				JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Bash の実行を許可しますか [許可] [拒否]' }] } }),
			].join('\n') + '\n');
			const chat = createChatWithDirectoryWalkBudget(createDirectoryWalkBudget(true).budget);
			const identity = paradisStructuredAgentPanes.register();
			const token = identity.env().PARA_CODE_TERMINAL_PANE_ID;
			const answers: string[] = [];
			const disposables: { dispose(): void }[] = [];
			try {
				const before = await chat.getDesktopChat(token, undefined);
				disposables.push(paradisStructuredAgentRequests.publishSession({ token, agent: 'claude', sessionId: 'structured-session', transcriptPath }));
				chat.watchDesktopChat('watcher', [token], [token]);
				const view = async () => {
					await new Promise(resolve => setTimeout(resolve, 50));
					return chat.getDesktopChat(token, undefined);
				};
				const read = await view();
				const approval = paradisStructuredAgentRequests.add({ token, id: 'structured:1', kind: 'approval', toolName: 'Bash', input: { command: 'npm test' }, toolUseId: 'toolu_1', canAllowForSession: true }, { answer: (id, choice) => { answers.push(`${id} ${choice}`); return true; } });
				const card = (await view())?.interaction;
				const answeredFromOtherToken = paradisStructuredAgentRequests.answer('pane-other', 'toolu_1', 'yes');
				const answered = paradisStructuredAgentRequests.answer(token, 'toolu_1', 'always');
				approval.dispose();
				const afterAnswer = (await view())?.interaction;
				const question = paradisStructuredAgentRequests.add({ token, id: 'structured:2', kind: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: 'どちらで進めますか?', header: '進め方', options: [{ label: '小さく', description: '' }, { label: '大きく', description: '' }], multiSelect: false }] }, toolUseId: 'toolu_2', canAllowForSession: false }, { answer: () => true });
				const questionView = await view();
				question.dispose();
				const afterQuestion = await view();
				assert.deepStrictEqual({
					before: before === undefined,
					read: read?.messages.map(message => `${message.role}:${message.text}`),
					card: card?.kind === 'approval' ? { id: card.id, choices: card.choices?.map(choice => choice.id) } : card,
					answeredFromOtherToken, answered, answers,
					afterAnswer: afterAnswer ?? null,
					question: questionView?.interaction?.kind === 'question' ? questionView.pendingQuestions?.map(message => [message.text, message.questionGroup]) : questionView?.interaction,
					afterQuestion: afterQuestion?.interaction ?? null,
				}, {
					before: true,
					read: ['user:ビルドして', 'assistant:Bash の実行を許可しますか [許可] [拒否]'],
					card: { id: 'toolu_1', choices: ['yes', 'always', 'no'] },
					answeredFromOtherToken: false, answered: true, answers: ['structured:1 always'],
					afterAnswer: null,
					question: [['どちらで進めますか?', 'structured:2']],
					afterQuestion: null,
				});
			} finally {
				for (const disposable of disposables) {
					disposable.dispose();
				}
				identity.dispose();
				chat.watchDesktopChat('watcher', []);
				chat.dispose();
			}
		});
	});

	test('a structured chat with real hooks: one card per request (no hook card), the token is never saved, and its end frees the transcript for the next conversation', async () => {
		await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
			const project = join(claudeHome, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
			await mkdir(project, { recursive: true });
			const transcriptPath = join(project, 'structured-hooks.jsonl');
			await writeFile(transcriptPath, JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: '直して' } }) + '\n');
			const persisted: string[][] = [];
			const sessionStore = { persist: (entries: readonly { readonly token: string }[]) => persisted.push(entries.map(entry => entry.token)), load: async () => [] } as unknown as ParadisAgentSessionStore;
			const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService(), async () => true, () => { }, sessionStore, undefined, createDirectoryWalkBudget(true).budget);
			const first = paradisStructuredAgentPanes.register();
			const token = first.env().PARA_CODE_TERMINAL_PANE_ID;
			const disposables: { dispose(): void }[] = [];
			const view = async (target: string) => {
				await new Promise(resolve => setTimeout(resolve, 60));
				return chat.getDesktopChat(target, undefined);
			};
			const questionInput = { questions: [{ question: 'どちらで進めますか?', header: '進め方', options: [{ label: '小さく', description: '' }, { label: '大きく', description: '' }], multiSelect: false }] };
			let second: ReturnType<typeof paradisStructuredAgentPanes.register> | undefined;
			try {
				chat.watchDesktopChat('watcher', [token], [token]);
				// 本物の claude は、子のトークンで hook も送る（SessionStart で会話を結び、PreToolUse で質問の入力も来る）
				fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: 'structured-hooks', transcriptPath, cwd: workspace, at: Date.now() });
				// SessionStart は起動の直後、許可・質問よりずっと前に届く
				await view(token);
				disposables.push(paradisStructuredAgentRequests.publishSession({ token, agent: 'claude', sessionId: 'structured-hooks', transcriptPath }));
				fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: 'structured-hooks', transcriptPath, cwd: workspace, toolName: 'AskUserQuestion', toolInput: questionInput, toolUseId: 'toolu_q', at: Date.now() });
				const question = paradisStructuredAgentRequests.add({ token, id: 'structured:1', kind: 'question', toolName: 'AskUserQuestion', input: questionInput, toolUseId: 'toolu_q', canAllowForSession: false }, { answer: () => true });
				const asked = await view(token);
				question.dispose();
				const answered = await view(token);
				// 子が本当に終わった。写しは片付き、同じ記録を次の会話（続きの構造化した会話）が結べる
				first.dispose();
				const afterEnd = await view(token);
				second = paradisStructuredAgentPanes.register();
				const nextToken = second.env().PARA_CODE_TERMINAL_PANE_ID;
				chat.watchDesktopChat('watcher', [nextToken], [nextToken]);
				disposables.push(paradisStructuredAgentRequests.publishSession({ token: nextToken, agent: 'claude', sessionId: 'structured-hooks', transcriptPath }));
				const resumed = await view(nextToken);
				assert.deepStrictEqual({
					questions: asked?.pendingQuestions?.map(message => message.questionGroup),
					answered: answered?.interaction ?? null,
					afterEnd: afterEnd === undefined,
					resumed: resumed?.messages.map(message => message.text),
					saved: persisted.flat().filter(saved => saved.startsWith('structured-')),
				}, {
					// hook の質問のカードは出さず、帳簿の要求の 1 枚だけ
					questions: ['structured:1'],
					answered: null,
					afterEnd: true,
					resumed: ['直して'],
					saved: [],
				});
			} finally {
				for (const disposable of disposables) {
					disposable.dispose();
				}
				first.dispose();
				second?.dispose();
				chat.watchDesktopChat('watcher', []);
				chat.dispose();
			}
		});
	});

	test('does not touch the Codex directory budget when Claude claims the pane', async () => {
		await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
			const project = join(claudeHome, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
			await mkdir(project, { recursive: true });
			await writeFile(join(project, 'session.jsonl'), '');
			const probe = createDirectoryWalkBudget(true);
			const chat = createChatWithDirectoryWalkBudget(probe.budget);
			try {
				assert.deepStrictEqual({ session: await scanOnePane(chat, `${workspace}/`), events: probe.events }, {
					session: 'claude',
					events: [],
				});
			} finally {
				chat.dispose();
			}
		});
	});

	test('does not mark or enter the fallback when the Codex directory budget denies admission', async () => {
		await withDirectoryWalkFixture(async ({ workspace }) => {
			const probe = createDirectoryWalkBudget(false);
			const chat = createChatWithDirectoryWalkBudget(probe.budget);
			try {
				assert.deepStrictEqual({ session: await scanOnePane(chat, `${workspace}/`), events: probe.events }, {
					session: undefined,
					events: [{ method: 'mayRun', key: workspace }],
				});
			} finally {
				chat.dispose();
			}
		});
	});

	test('does not mark when the Codex state database answers without a directory fallback', async () => {
		await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
			createEmptyCodexStateDatabase(codexHome);
			const probe = createDirectoryWalkBudget(true);
			const chat = createChatWithDirectoryWalkBudget(probe.budget);
			try {
				assert.deepStrictEqual({ session: await scanOnePane(chat, `${workspace}/`), events: probe.events }, {
					session: undefined,
					events: [{ method: 'mayRun', key: workspace }],
				});
			} finally {
				chat.dispose();
			}
		});
	});

	test('marks exactly once when Codex attempts the directory fallback and its read fails', async () => {
		await withDirectoryWalkFixture(async ({ workspace }) => {
			const probe = createDirectoryWalkBudget(true);
			const chat = createChatWithDirectoryWalkBudget(probe.budget);
			try {
				assert.deepStrictEqual({ session: await scanOnePane(chat, `${workspace}/`), events: probe.events }, {
					session: undefined,
					events: [
						{ method: 'mayRun', key: workspace },
						{ method: 'mark', key: workspace },
					],
				});
			} finally {
				chat.dispose();
			}
		});
	});

	test('requests an owning renderer cwd sync and delivers a reconnect error without a subscriber', async () => {
		const sent: unknown[] = [];
		const syncRequests: unknown[] = [];
		const clock = sinon.useFakeTimers();
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { },
			() => { },
			new NullLogService(),
			async () => true,
			owner => syncRequests.push(owner),
		);
		try {
			assert.strictEqual(chat.syncPanes(1, 'window-session', 3, 1, [{ terminalId: 7, token: 'pane-7' }]), true);
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({
				t: 'command-catalog', id: 7, token: 'pane-7', requestId: 'request-1'
			})));
			await clock.tickAsync(25);
			chat.removePanes(1, 'window-session', 3);
			await clock.tickAsync(1175);

			assert.deepStrictEqual(syncRequests, [{
				windowId: 1,
				windowSession: 'window-session',
				rendererGeneration: 3,
				terminalId: 7,
				token: 'pane-7',
			}]);
			assert.deepStrictEqual(sent, [{
				t: 'command-catalog-error',
				id: 7,
				token: 'pane-7',
				requestId: 'request-1',
				message: 'PC側のエージェント接続を同期中です。詳細画面を再接続してからお試しください'
			}]);
		} finally {
			chat.dispose();
			clock.restore();
		}
	});

	test('preserves AskUserQuestion when a later hook arrives during path validation', async () => {
		const token = 'pane-question-order';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'question-order.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { currentInteraction(): { readonly kind: string } | null }>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);

			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: 'session-question-order', transcriptPath, cwd: '/workspace',
				toolName: 'AskUserQuestion', toolUseId: 'question-1', at: Date.now(),
				toolInput: { questions: [{ question: '進めますか？', header: '確認', options: [{ label: 'はい' }, { label: 'いいえ' }] }] },
			});
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: 'session-question-order', transcriptPath, cwd: '/workspace',
				toolName: 'AskUserQuestion', toolUseId: 'question-1', at: Date.now(),
			});

			await waitFor(() => access.tailers.get(token)?.currentInteraction()?.kind === 'question', 'AskUserQuestion was discarded');
			assert.strictEqual(access.tailers.get(token)?.currentInteraction()?.kind, 'question');
		} finally {
			chat.dispose();
		}
	});

	test('preserves AskUserQuestion hooks that arrive before the pane sync', async () => {
		const token = 'pane-pending-question-order';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'pending-question-order.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			hookProcessing: Map<string, Promise<void>>;
			tailers: Map<string, { currentInteraction(): { readonly kind: string } | null }>;
		};
		try {
			chat.setEagerTailing(true);
			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: 'session-pending-question-order', transcriptPath, cwd: '/workspace',
				toolName: 'AskUserQuestion', toolUseId: 'question-1', at: Date.now(),
				toolInput: { questions: [{ question: '同期後も表示しますか？', header: '確認', options: [{ label: 'はい' }] }] },
			});
			fireParadisAgentHookEvent({
				token, event: 'PermissionRequest', sessionId: 'session-pending-question-order', transcriptPath, cwd: '/workspace',
				toolName: 'AskUserQuestion', toolUseId: 'question-1', at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'pending hooks did not finish validation');

			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			await waitFor(() => access.tailers.get(token)?.currentInteraction()?.kind === 'question', 'pending AskUserQuestion was discarded');
			assert.strictEqual(access.tailers.get(token)?.currentInteraction()?.kind, 'question');
		} finally {
			chat.dispose();
		}
	});

	test('leaves a host pane out of the local session search, even at the same absolute path', async () => {
		// 手元と接続先でユーザー名もリポジトリの場所も同じ構成（同名ユーザーの Linux 同士など）だと、
		// 接続先ペインの作業フォルダが手元にもそのまま存在する。ここを探しに行かせると、手元の
		// 別のセッションを接続先ペインの会話として結び付けてしまう
		const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-home-')));
		const workspace = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-cwd-')));
		const previousHome = process.env['CLAUDE_CONFIG_DIR'];
		process.env['CLAUDE_CONFIG_DIR'] = home;
		const projectDir = join(home, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
		await mkdir(projectDir, { recursive: true });
		const localTranscript = join(projectDir, 'local-session.jsonl');
		await writeFile(localTranscript, '');

		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			paneSessions: Map<string, { readonly transcriptPath: string }>;
			tokenToRemoteHost: Map<string, { readonly host: string }>;
			cliDiscoveryGenerations: Map<string, number>;
			agentHomesForToken(token: string): unknown;
			discoverAndNotify(token: string, agent: 'claude' | 'codex', mode: 'resume', cwd: string, minMtime: undefined, generation: number): Promise<void>;
		};
		try {
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
				{ terminalId: 1, token: 'pane-local', cwd: workspace },
				{ terminalId: 2, token: 'pane-host', cwd: workspace },
			]), true);
			// 接続先の印が付いた hook が1本届いた時点で、このペインは接続先のものだと分かる
			// （transcript が無いイベントでも印だけは覚える）
			fireParadisAgentHookEvent({
				token: 'pane-host', event: 'SessionStart', sessionId: 'host-session',
				transcriptPath: undefined, cwd: undefined, remoteHostId: 'ssh-remote-server', at: Date.now(),
			});

			// 世代の登録は常駐スキャンやコマンド検知が探索前に必ず行う（未登録のままだと
			// 世代ガードで即 return されるので、ここでも同じ前提を作ってから呼ぶ）
			for (const token of ['pane-local', 'pane-host']) {
				access.cliDiscoveryGenerations.set(token, 0);
				await access.discoverAndNotify(token, 'claude', 'resume', workspace, undefined, 0);
			}

			assert.deepStrictEqual({
				// 手元のペインはこれまでどおり見つかる（探索そのものは効いている）
				local: access.paneSessions.get('pane-local')?.transcriptPath,
				host: access.paneSessions.get('pane-host')?.transcriptPath,
				// エージェントのホームも手元のものを当てない（Codex の SubAgent 復元の入口）
				localHomes: access.agentHomesForToken('pane-local') !== undefined,
				hostHomes: access.agentHomesForToken('pane-host'),
			}, {
				local: localTranscript,
				host: undefined,
				localHomes: true,
				hostHomes: undefined,
			});

			// ウィンドウのリロードで token が一瞬 live でなくなっても印は残す（ここで落とすと、
			// 復活した接続先ペインが次の hook まで手元のものとして扱われる）
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 2, [{ terminalId: 1, token: 'pane-local', cwd: workspace }]), true);
			assert.strictEqual(access.tokenToRemoteHost.get('pane-host')?.host, 'ssh-remote-server');
		} finally {
			chat.dispose();
			if (previousHome === undefined) {
				delete process.env['CLAUDE_CONFIG_DIR'];
			} else {
				process.env['CLAUDE_CONFIG_DIR'] = previousHome;
			}
			await rm(home, { recursive: true, force: true });
			await rm(workspace, { recursive: true, force: true });
		}
	});

	test('does not put this machine\'s effort setting on a host session', async () => {
		// Claude の transcript は effort を記録しないので、手元では settings.json で補う。接続先の
		// セッションにこれを当てると、向こうで /effort を打っていないのに **PC本体の設定値** が
		// 「現在の effort」として出てしまう
		const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-effort-home-')));
		const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-effort-data-')));
		const previousHome = process.env['CLAUDE_CONFIG_DIR'];
		process.env['CLAUDE_CONFIG_DIR'] = home;
		await mkdir(join(home, 'projects', 'para-code-tests'), { recursive: true });
		const localTranscript = join(home, 'projects', 'para-code-tests', 'effort-local.jsonl');
		await writeFile(localTranscript, '');

		const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService());
		const chat = createParadisTestAgentChat(
			() => { }, () => { }, () => { }, new NullLogService(),
			async () => true, () => { }, undefined, mirror, undefined, undefined, undefined, undefined,
			// settings.json の effortLevel が high のつもり
			async () => 'high',
		);
		const access = chat as unknown as { tailers: Map<string, { readonly effort: string | undefined }> };
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
				{ terminalId: 1, token: 'pane-local' },
				{ terminalId: 2, token: 'pane-host' },
			]), true);

			fireParadisAgentHookEvent({
				token: 'pane-local', event: 'SessionStart', sessionId: 'local-session',
				transcriptPath: localTranscript, cwd: '/workspace', at: Date.now(),
			});
			fireParadisAgentHookEvent({
				token: 'pane-host', event: 'SessionStart', sessionId: 'host-session',
				transcriptPath: '/home/alice/.claude/projects/-srv-app/effort-host.jsonl',
				cwd: '/srv/app', remoteHostId: 'ssh-remote-server', at: Date.now(),
			});

			// 手元のぶんが読み終わるのを待つ。ここが「既定の effort を読む時間はあった」の目印になり、
			// 接続先のぶんが未設定のままであることを意味のある形で確かめられる
			await waitFor(() => access.tailers.get('pane-local')?.effort === 'high', 'the local session never picked up the default effort');
			assert.deepStrictEqual([
				access.tailers.get('pane-local')?.effort,
				access.tailers.get('pane-host')?.effort,
			], ['high', undefined]);
		} finally {
			chat.dispose();
			mirror.dispose();
			if (previousHome === undefined) {
				delete process.env['CLAUDE_CONFIG_DIR'];
			} else {
				process.env['CLAUDE_CONFIG_DIR'] = previousHome;
			}
			await rm(home, { recursive: true, force: true });
			await rm(userData, { recursive: true, force: true });
		}
	});

	test('does not notify the past questions of a resumed host conversation while its copy catches up', async () => {
		// セッション履歴から再開した接続先の会話は、手元にまだ写しが無い。写しは会話を先頭から追記で育てるので、
		// 過去の質問も追記として読まれる。写しが「追いつくための分」と印を付けた追記の質問は鳴らさず、
		// その後に写した質問だけを鳴らす。接続先の時計が手元より遅れていても（行の時刻が古くても）鳴る
		const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-resume-data-')));
		const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService());
		const notified: string[] = [];
		const chat = createParadisTestAgentChat(
			() => { }, () => { }, info => notified.push(info.text), new NullLogService(),
			async () => true, () => { }, undefined, mirror,
		);
		const access = chat as unknown as { tailers: Map<string, { readonly messages: readonly { readonly kind: string }[] }> };
		const remotePath = '/home/alice/.claude/projects/-srv-app/resumed-session.jsonl';
		const question = (id: string, text: string, at: number) => JSON.stringify({
			type: 'assistant', uuid: `u-${id}`, timestamp: new Date(at).toISOString(),
			message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: text, header: '確認', options: [{ label: 'はい' }, { label: 'いいえ' }] }] } }] },
		}) + '\n';
		const answer = (id: string, at: number) => JSON.stringify({
			type: 'user', uuid: `r-${id}`, timestamp: new Date(at).toISOString(),
			message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'はい' }] },
		}) + '\n';
		const questionCount = () => access.tailers.get('pane-resumed')?.messages.filter(message => message.kind === 'question').length;
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-resumed' }]), true);
			fireParadisAgentHookEvent({
				token: 'pane-resumed', event: 'SessionStart', sessionId: 'resumed-session',
				transcriptPath: remotePath, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', payload: { source: 'resume' }, at: Date.now(),
			});
			await waitFor(() => access.tailers.has('pane-resumed'), 'the resumed session was not followed');

			// 担当ウィンドウが接続先に既にあった会話（過去の 2 問）を写す
			const encoder = new TextEncoder();
			const dayAgo = Date.now() - 24 * 60 * 60_000;
			assert.strictEqual(await mirror.begin('window-a', remotePath), 0);
			await mirror.append('window-a', remotePath, encoder.encode(question('toolu_old1', '昨日の質問1', dayAgo) + answer('toolu_old1', dayAgo + 1_000)), true);
			await mirror.append('window-a', remotePath, encoder.encode(question('toolu_old2', '昨日の質問2', dayAgo + 2_000) + answer('toolu_old2', dayAgo + 3_000)), true);
			await waitFor(() => questionCount() === 2, 'the copied conversation was not read');

			// 再開後に出た質問。接続先の時計が遅れていて、行の時刻は手元の 1 日前
			await mirror.append('window-a', remotePath, encoder.encode(question('toolu_new', '再開後の質問', dayAgo + 4_000)));
			await waitFor(() => notified.length > 0, 'the question asked after the resume was not notified');
			await new Promise(resolve => setTimeout(resolve, 50));
			assert.deepStrictEqual(notified.map(text => text.includes('再開後の質問')), [true]);
		} finally {
			chat.dispose();
			mirror.dispose();
			await rm(userData, { recursive: true, force: true });
		}
	});

	test('still notifies a new host conversation and the rest of a copy that continues, even if the window marks them as catching up', async () => {
		// 印を受け付けるのは、写しを一から作るときのうち再開した会話・末尾の窓から写すときだけ。新しい会話の最初の質問と、
		// 写しの途中から続けるとき（再接続・再読み込み）の切れていた間の質問は鳴らす
		const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-resume-other-')));
		const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService());
		const notified: string[] = [];
		const chat = createParadisTestAgentChat(
			() => { }, () => { }, info => notified.push(info.text), new NullLogService(),
			async () => true, () => { }, undefined, mirror,
		);
		const access = chat as unknown as { tailers: Map<string, unknown> };
		const question = (id: string, text: string) => JSON.stringify({
			type: 'assistant', uuid: `u-${id}`, timestamp: new Date().toISOString(),
			message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: text, header: '確認', options: [{ label: 'はい' }] }] } }] },
		}) + '\n';
		const newPath = '/home/alice/.claude/projects/-srv-app/new-session.jsonl';
		const continuedPath = '/home/alice/.claude/projects/-srv-app/continued-session.jsonl';
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-new' }, { terminalId: 2, token: 'pane-continued' }]), true);
			fireParadisAgentHookEvent({
				token: 'pane-new', event: 'SessionStart', sessionId: 'new-session',
				transcriptPath: newPath, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', payload: { source: 'startup' }, at: Date.now(),
			});
			fireParadisAgentHookEvent({
				token: 'pane-continued', event: 'SessionStart', sessionId: 'continued-session',
				transcriptPath: continuedPath, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', payload: { source: 'resume' }, at: Date.now(),
			});
			await waitFor(() => access.tailers.has('pane-new') && access.tailers.has('pane-continued'), 'the sessions were not followed');

			const encoder = new TextEncoder();
			// 再開した会話でも、手元に写しが既にある（前のウィンドウが途中まで写した。ウィンドウの再読み込み・再接続）
			await mirror.begin('window-old', continuedPath, 0);
			await mirror.append('window-old', continuedPath, encoder.encode(question('toolu_before', '前に写した質問')), true);
			mirror.release('window-old');
			assert.strictEqual(await mirror.begin('window-a', newPath), 0);
			await mirror.append('window-a', newPath, encoder.encode(question('toolu_first', '新しい会話の最初の質問')), true);
			assert.ok(await mirror.begin('window-a', continuedPath) > 0);
			await mirror.append('window-a', continuedPath, encoder.encode(question('toolu_gap', '切れていた間の質問')), true);

			await waitFor(() => notified.length >= 2, 'the questions were not notified');
			await new Promise(resolve => setTimeout(resolve, 50));
			assert.deepStrictEqual(notified.map(text => text.includes('新しい会話の最初の質問') ? 'first' : text.includes('切れていた間の質問') ? 'gap' : text).sort(), ['first', 'gap']);
		} finally {
			chat.dispose();
			mirror.dispose();
			await rm(userData, { recursive: true, force: true });
		}
	});

	test('does not end a Codex turn for the past turns of a host conversation while its copy catches up', async () => {
		// 写しが過去の会話を追記で届ける間の task_complete で、ペインを確認待ちへ動かさない（完了の通知が鳴る）。
		// 追いついた後に書かれたターンの終わりは今までどおり知らせる
		const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-resume-codex-')));
		const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService());
		const chat = createParadisTestAgentChat(
			() => { }, () => { }, () => { }, new NullLogService(),
			async () => true, () => { }, undefined, mirror,
		);
		const access = chat as unknown as { tailers: Map<string, { readonly messages: readonly { readonly text: string }[] }> };
		const token = 'pane-resumed-codex';
		const ended: string[] = [];
		const listener = onParadisAgentTurnEnded(event => {
			if (event.token === token) {
				ended.push(event.cause);
			}
		});
		const threadId = '019a0000-0000-7000-8000-000000000001';
		const remotePath = `/home/alice/.codex/sessions/2026/11/07/rollout-2026-11-07T00-00-00-${threadId}.jsonl`;
		const line = (at: number, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload }) + '\n';
		const turn = (at: number, text: string) => line(at, 'event_msg', { type: 'task_started', turn_id: `turn-${at}` })
			+ line(at + 1, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
			+ line(at + 2, 'event_msg', { type: 'task_complete', turn_id: `turn-${at}` });
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({
				token, event: 'SessionStart', sessionId: threadId,
				transcriptPath: remotePath, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', payload: { source: 'resume' }, at: Date.now(),
			});
			await waitFor(() => access.tailers.has(token), 'the resumed Codex session was not followed');

			const encoder = new TextEncoder();
			const dayAgo = Date.now() - 24 * 60 * 60_000;
			assert.strictEqual(await mirror.begin('window-a', remotePath), 0);
			await mirror.append('window-a', remotePath, encoder.encode(line(dayAgo, 'session_meta', { id: threadId, cwd: '/srv/app' }) + turn(dayAgo + 1_000, '昨日の答え1') + turn(dayAgo + 2_000, '昨日の答え2')), true);
			await waitFor(() => access.tailers.get(token)?.messages.some(message => message.text === '昨日の答え2') === true, 'the copied conversation was not read');
			assert.deepStrictEqual(ended, []);

			await mirror.append('window-a', remotePath, encoder.encode(turn(Date.now(), '再開後の答え')));
			await waitFor(() => ended.length > 0, 'the turn after the resume did not end');
			assert.deepStrictEqual([...new Set(ended)], ['turn']);
		} finally {
			listener.dispose();
			chat.dispose();
			mirror.dispose();
			await rm(userData, { recursive: true, force: true });
		}
	});

	test('tracks Claude Code Monitors per epoch and stops them as an estimate when the session ends', async () => {
		// tailer が transcript の Monitor の起動・出力を一覧に持ち、truncate（epoch の切り替え）で空にし、
		// SessionEnd で動いているものを「停止（推定）」にする（TUI から止めた・プロセスが終わったときは印が残らないため）
		const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-monitor-home-')));
		const previousHome = process.env['CLAUDE_CONFIG_DIR'];
		process.env['CLAUDE_CONFIG_DIR'] = home;
		await mkdir(join(home, 'projects', 'para-code-tests'), { recursive: true });
		const transcript = join(home, 'projects', 'para-code-tests', 'monitor.jsonl');
		const at = (offsetMs: number) => new Date(Date.now() - 60_000 + offsetMs).toISOString();
		const lines = [
			JSON.stringify({ type: 'assistant', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_m1', name: 'Monitor', input: { command: 'tail -f /tmp/build.log', description: 'ビルドの見張り', persistent: true } }] } }),
			JSON.stringify({ type: 'user', timestamp: at(1_000), toolUseResult: { taskId: 'bmonitor1', timeoutMs: 0, persistent: true }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_m1', content: 'Monitor started (task bmonitor1, persistent — runs until TaskStop or session end).' }] } }),
		];
		await writeFile(transcript, lines.join('\n') + '\n');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { tailers: Map<string, { readonly epoch: string; monitors(): readonly { readonly id: string; readonly status: string; readonly estimated?: true; readonly output: readonly { readonly text: string }[] }[] }> };
		const monitorsOf = () => access.tailers.get('pane-monitor')?.monitors().map(monitor => `${monitor.id}:${monitor.status}${monitor.estimated ? '?' : ''}:${monitor.output.map(line => line.text).join('|')}`);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-monitor' }]), true);
			fireParadisAgentHookEvent({ token: 'pane-monitor', event: 'SessionStart', sessionId: 'monitor-session', transcriptPath: transcript, cwd: '/workspace', at: Date.now() });
			await waitFor(() => monitorsOf()?.length === 1, 'the Monitor start was not tracked');
			const started = monitorsOf();
			await writeFile(transcript, [...lines, JSON.stringify({ type: 'user', timestamp: at(2_000), message: { role: 'user', content: '<task-notification>\n<task-id>bmonitor1</task-id>\n<summary>Monitor event: "ビルドの見張り"</summary>\n<event>Compiling</event>\n</task-notification>' } })].join('\n') + '\n');
			await waitFor(() => monitorsOf()?.[0]?.endsWith('Compiling') === true, 'the Monitor event was not tracked');
			const withOutput = monitorsOf();
			fireParadisAgentHookEvent({ token: 'pane-monitor', event: 'SessionEnd', sessionId: 'monitor-session', transcriptPath: transcript, cwd: '/workspace', at: Date.now() });
			await waitFor(() => monitorsOf()?.[0]?.startsWith('bmonitor1:stopped?') === true, 'SessionEnd did not stop the Monitor');
			const ended = monitorsOf();
			// 送る一覧は、ペインが止まっている間は送るたびに「停止（推定）」へ直す（tailer を作り直して running に戻っても同じ）
			const sent = chat.monitorsForTest('pane-monitor');
			const sentShape = sent?.monitors?.map(monitor => `${monitor.status}:${monitor.estimated === true}`).concat(typeof sent.monitorsAt === 'number' ? ['monitorsAt'] : []);
			// 置き換え（サイズ減少）で epoch が替わったら、新しい内容に Monitor が無い限り空にする
			const epoch = access.tailers.get('pane-monitor')?.epoch;
			await writeFile(transcript, JSON.stringify({ type: 'user', timestamp: at(3_000), message: { role: 'user', content: '次の会話' } }) + '\n');
			await waitFor(() => access.tailers.get('pane-monitor')?.epoch !== epoch, 'the epoch did not change');
			assert.deepStrictEqual({ started, withOutput, ended, sentShape, reset: monitorsOf() }, {
				started: ['bmonitor1:running:'],
				withOutput: ['bmonitor1:running:Compiling'],
				ended: ['bmonitor1:stopped?:Compiling'],
				sentShape: ['stopped:true', 'monitorsAt'],
				reset: [],
			});
		} finally {
			chat.dispose();
			if (previousHome === undefined) {
				delete process.env['CLAUDE_CONFIG_DIR'];
			} else {
				process.env['CLAUDE_CONFIG_DIR'] = previousHome;
			}
			await rm(home, { recursive: true, force: true });
		}
	});

	test('tracks background shells next to Monitors, closes one stopped in the TUI from the queue-operation line, and sends them with their access', async () => {
		const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-agent-shell-home-')));
		const previousHome = process.env['CLAUDE_CONFIG_DIR'];
		process.env['CLAUDE_CONFIG_DIR'] = home;
		await mkdir(join(home, 'projects', 'para-code-tests'), { recursive: true });
		const transcript = join(home, 'projects', 'para-code-tests', 'shell.jsonl');
		const at = (offsetMs: number) => new Date(Date.now() - 60_000 + offsetMs).toISOString();
		const lines = [
			JSON.stringify({ type: 'assistant', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_s1', name: 'Bash', input: { command: 'sleep 600', description: '待つ', run_in_background: true } }] } }),
			JSON.stringify({ type: 'user', timestamp: at(500), toolUseResult: { backgroundTaskId: 'bshell1' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_s1', content: 'Command running in background with ID: bshell1. Output is being written to: /private/tmp/claude-501/-workspace/shell-session/tasks/bshell1.output' }] } }),
		];
		await writeFile(transcript, lines.join('\n') + '\n');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { tailers: Map<string, { shells(): readonly { readonly id: string; readonly status: string; readonly stoppedBy?: string }[] }> };
		const shellsOf = () => access.tailers.get('pane-shell')?.shells().map(shell => `${shell.id}:${shell.status}:${shell.stoppedBy ?? ''}`);
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-shell' }]), true);
			fireParadisAgentHookEvent({ token: 'pane-shell', event: 'SessionStart', sessionId: 'shell-session', transcriptPath: transcript, cwd: '/workspace', at: Date.now() });
			await waitFor(() => shellsOf()?.length === 1, 'the background shell was not tracked');
			const started = shellsOf();
			const sentRunning = chat.monitorsForTest('pane-shell');
			await writeFile(transcript, [...lines, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(2_000), sessionId: 'shell-session', content: '<task-notification>\n<task-id>bshell1</task-id>\n<tool-use-id>toolu_s1</tool-use-id>\n<status>killed</status>\n<summary>Task "sleep 600" was stopped by the user</summary>\n</task-notification>' })].join('\n') + '\n');
			await waitFor(() => shellsOf()?.[0]?.startsWith('bshell1:stopped') === true, 'the TUI stop was not tracked');
			assert.deepStrictEqual({ started, ended: shellsOf(), sent: { count: sentRunning?.shells?.length, at: typeof sentRunning?.shellsAt, access: sentRunning?.shellsAccess } }, {
				started: ['bshell1:running:'],
				ended: ['bshell1:stopped:user'],
				// mod が来ていない手元のペイン: 出力は読めるが、止められない
				sent: { count: 1, at: 'number', access: process.platform === 'win32' ? { output: false, stop: false, where: 'windows' } : { output: true, stop: false } },
			});
		} finally {
			chat.dispose();
			if (previousHome === undefined) {
				delete process.env['CLAUDE_CONFIG_DIR'];
			} else {
				process.env['CLAUDE_CONFIG_DIR'] = previousHome;
			}
			await rm(home, { recursive: true, force: true });
		}
	});

	test('applies complete turn cleanup when Stop is overtaken during path validation', async () => {
		const token = 'pane-stop-order';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'stop-order.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			activeTurnTokens: Set<string>;
			lastTurnEndedAt: Map<string, number>;
			tailers: Map<string, { currentInteraction(): { readonly kind: string } | null }>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({
				token, event: 'UserPromptSubmit', sessionId: 'session-stop-order', transcriptPath, cwd: '/workspace',
				payload: { prompt: '作業を開始して' }, at: Date.now(),
			});
			await waitFor(() => access.activeTurnTokens.has(token), 'turn did not start');
			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: 'session-stop-order', transcriptPath, cwd: '/workspace',
				toolName: 'AskUserQuestion', toolUseId: 'question-1', at: Date.now(),
				toolInput: { questions: [{ question: '続けますか？', header: '確認', options: [{ label: '続ける' }] }] },
			});
			await waitFor(() => access.tailers.get(token)?.currentInteraction()?.kind === 'question', 'question was not injected');

			fireParadisAgentHookEvent({
				token, event: 'Stop', sessionId: 'session-stop-order', transcriptPath, cwd: '/workspace', at: Date.now(),
			});
			fireParadisAgentHookEvent({
				token, event: 'MessageDisplay', sessionId: 'session-stop-order', transcriptPath, cwd: '/workspace',
				messageId: 'late-message', messageIndex: 0, messageDelta: '完了', messageFinal: true, at: Date.now(),
			});

			await waitFor(() => access.lastTurnEndedAt.has(token), 'turn end was not applied');
			await waitFor(() => access.tailers.get(token)?.currentInteraction() === null, 'turn end did not clear the pending interaction');
			assert.deepStrictEqual({
				active: access.activeTurnTokens.has(token),
				interaction: access.tailers.get(token)?.currentInteraction(),
			}, {
				active: false,
				interaction: null,
			});
		} finally {
			chat.dispose();
		}
	});

	test('keeps a teammate\'s pending approval across the main conversation\'s Stop until the teammate\'s turn ends', async () => {
		const token = 'pane-teammate-approval';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'teammate-approval.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			lastTurnEndedAt: Map<string, number>;
			tailers: Map<string, { currentInteraction(): { readonly kind: string; readonly id: string } | null; afterQueue(work: () => void): Promise<void> }>;
		};
		const base = { token, sessionId: 'session-teammate', transcriptPath, cwd: '/workspace' };
		const teammate = { agent_id: 'a05cdbe863549a180', agent_type: 'general-purpose' };
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ ...base, event: 'UserPromptSubmit', payload: { prompt: '手伝って' }, at: Date.now() });
			fireParadisAgentHookEvent({
				...base, event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'echo hi' }, toolUseId: 'toolu_mate',
				payload: { ...teammate, tool_name: 'Bash' }, at: Date.now(),
			});
			await waitFor(() => access.tailers.get(token)?.currentInteraction()?.id === 'toolu_mate', 'teammate approval was not injected');
			// 本会話の Stop（agent_id なし）: チームメイトの許可は答えを待ったまま
			fireParadisAgentHookEvent({ ...base, event: 'Stop', at: Date.now() });
			await waitFor(() => access.lastTurnEndedAt.has(token), 'turn end was not applied');
			await access.tailers.get(token)?.afterQueue(() => { });
			const afterMainStop = access.tailers.get(token)?.currentInteraction()?.id;
			// チームメイト自身のターンの終わり（SubagentStop）で外れる
			fireParadisAgentHookEvent({ ...base, event: 'SubagentStop', payload: { ...teammate }, at: Date.now() });
			await waitFor(() => access.tailers.get(token)?.currentInteraction() === null, 'teammate turn end did not clear its approval');
			assert.deepStrictEqual({ afterMainStop }, { afterMainStop: 'toolu_mate' });
		} finally {
			chat.dispose();
		}
	});

	test('keeps the main conversation\'s open tool calls across a subagent\'s post-compaction SessionStart', async () => {
		const token = 'pane-subagent-compact';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'subagent-compact.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as { openToolUses: Map<string, Map<string, unknown>> };
		const base = { token, sessionId: 'session-subagent-compact', transcriptPath, cwd: '/workspace' };
		const openIds = () => [...access.openToolUses.get(token)?.keys() ?? []];
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ ...base, event: 'UserPromptSubmit', payload: { prompt: '手伝って' }, at: Date.now() });
			fireParadisAgentHookEvent({ ...base, event: 'PreToolUse', toolName: 'Bash', toolInput: { command: 'echo main' }, toolUseId: 'toolu_main', at: Date.now() });
			// Claude Code 2.1.323 から、子の圧縮の後の SessionStart に agent_id が付く
			fireParadisAgentHookEvent({ ...base, event: 'SessionStart', payload: { source: 'compact', agent_id: 'a05cdbe863549a180', agent_type: 'Explore' }, at: Date.now() });
			fireParadisAgentHookEvent({ ...base, event: 'PreToolUse', toolName: 'Bash', toolInput: { command: 'echo next' }, toolUseId: 'toolu_next', at: Date.now() });
			await waitFor(() => openIds().includes('toolu_next'), 'the later tool call was not tracked');
			const afterSubagent = openIds();
			fireParadisAgentHookEvent({ ...base, event: 'SessionStart', payload: { source: 'compact' }, at: Date.now() });
			await waitFor(() => openIds().length === 0, 'the main conversation\'s SessionStart did not clear the open tool calls');
			assert.deepStrictEqual({ afterSubagent }, { afterSubagent: ['toolu_main', 'toolu_next'] });
		} finally {
			chat.dispose();
		}
	});

	test('keeps the Codex thread ID discovered from rollout session metadata', () => {
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta',
			payload: { cwd: '/workspace', id: 'thread-1' },
		})), { cwd: '/workspace', sessionId: 'thread-1' });
	});

	test('never falls a resolved Codex daemon approval back to PTY key injection', () => {
		assert.strictEqual(paradisIsCodexDaemonApprovalInteraction('codex:s:approval-1'), true);
		assert.strictEqual(paradisIsCodexDaemonApprovalInteraction('codex-status:thread-1'), true);
		assert.strictEqual(paradisIsCodexDaemonApprovalInteraction('approval:epoch:1'), false);
	});

	test('keeps current Codex nested thread metadata', () => {
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta', payload: {
				cwd: '/workspace', id: 'child', parent_thread_id: 'parent', depth: 2,
				agent_path: '/root/planner/researcher', agent_nickname: 'researcher',
			},
		})), {
			cwd: '/workspace', sessionId: 'child', subagent: true, parentThreadId: 'parent', depth: 2,
			agentPath: '/root/planner/researcher', agentNickname: 'researcher',
		});
	});

	test('distinguishes Codex root threads from nested subagent sources', () => {
		assert.strictEqual(paradisIsCodexRootThreadSource('cli'), true);
		assert.strictEqual(paradisIsCodexRootThreadSource(JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: 'parent', depth: 1 } } })), false);
	});

	test('keeps Codex internal threads (auto-review, /review, memory) out of the root candidates', () => {
		// 自動審査は同じ作業フォルダで保存されるので、root に数えると審査の会話がペインの会話として結ばれる
		assert.deepStrictEqual([
			{ subagent: { other: 'guardian' } },
			{ subagent: 'review' },
			{ subagent: 'compact' },
			{ internal: 'memory_consolidation' },
			'vscode',
		].map(source => paradisIsCodexRootThreadSource(typeof source === 'string' ? source : JSON.stringify(source))), [false, false, false, false, true]);
		const parse = (payload: object) => paradisParseCodexSessionMeta(JSON.stringify({ type: 'session_meta', payload: { cwd: '/workspace', id: 'thread-review', ...payload } }));
		assert.deepStrictEqual([
			parse({ source: { subagent: { other: 'guardian' } } }),
			parse({ thread_source: 'guardian_review' }),
		], [
			{ cwd: '/workspace', sessionId: 'thread-review', subagent: true },
			{ cwd: '/workspace', sessionId: 'thread-review', subagent: true },
		]);
	});

	test('parses current Codex nested thread source', () => {
		assert.deepStrictEqual(paradisParseCodexThreadSource(JSON.stringify({
			subagent: { thread_spawn: { parent_thread_id: 'parent', depth: 3, agent_nickname: 'verifier', agent_role: 'reviewer' } },
		})), { parentThreadId: 'parent', depth: 3, agentNickname: 'verifier', agentRole: 'reviewer' });
	});

	test('uses creation time for new sessions and update time for resumed sessions', () => {
		const oldButUpdated = { mtime: 200, createdAt: 50 };
		assert.strictEqual(paradisCliDiscoveryCandidateIsFresh(oldButUpdated, 100, 'new'), false);
		assert.strictEqual(paradisCliDiscoveryCandidateIsFresh(oldButUpdated, 100, 'fork'), false);
		assert.strictEqual(paradisCliDiscoveryCandidateIsFresh(oldButUpdated, 100, 'resume'), true);
	});

	// Codex 0.171（alpha）の保存したサイドチャット（0.171.0-alpha.10 の SessionMeta の形から組み立てた。実物ではない）
	test('marks a saved Codex side chat so it is not taken as the conversation of the pane', () => {
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({ type: 'session_meta', payload: { cwd: '/workspace', id: 'side', forked_from_id: 'main', attached_thread: true } })),
			{ cwd: '/workspace', sessionId: 'side', forkedFromId: 'main', attachedThread: true });
	});

	test('rejects non-session metadata', () => {
		assert.strictEqual(paradisParseCodexSessionMeta('{"type":"event_msg","payload":{}}'), undefined);
	});

	test('keeps a completed Codex web search paired when the current rollout omits an id', () => {
		const parsed = paradisParseCodexTranscriptLineForTest(JSON.stringify({
			timestamp: '2026-07-13T00:00:00.000Z', type: 'response_item',
			payload: { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'Codex app-server' } },
		}));
		assert.deepStrictEqual(parsed.messages, [
			{ role: 'assistant', kind: 'tool_use', tool: 'web_search', text: 'Codex app-server', ts: 1783900800000, toolUseId: 'web:2026-07-13T00:00:00.000Z:19gx9vl' },
			{ role: 'tool', kind: 'tool_result', text: 'Codex app-server', ts: 1783900800000, toolUseId: 'web:2026-07-13T00:00:00.000Z:19gx9vl' },
		]);
	});

	// history_mode が legacy の rollout だけが書く形。今の（paginated の）形は paradisAgentTranscriptParser.test.ts で見る
	test('extracts legacy Codex rollout sub_agent_activity for the activity tracker', () => {
		const parsed = paradisParseCodexTranscriptLineForTest(JSON.stringify({
			timestamp: '2026-07-13T00:00:00.000Z', type: 'event_msg',
			payload: { type: 'sub_agent_activity', event_id: 'event-1', occurred_at_ms: 1783900800123, agent_thread_id: 'thread-2', agent_path: '/root/reviewer', kind: 'started' },
		}));
		assert.deepStrictEqual(parsed.activity, {
			id: 'thread-2', agentPath: '/root/reviewer', kind: 'started', at: 1783900800123,
		});
	});

	test('extracts Codex task_started so the PC workspace can show working state without hooks', () => {
		const parsed = paradisParseCodexTranscriptLineForTest(JSON.stringify({
			timestamp: '2026-07-13T00:00:00.000Z', type: 'event_msg', payload: { type: 'task_started' },
		}));
		assert.strictEqual(parsed.turn, 'started');
	});

	test('builds SubAgent detail from a persisted Codex child rollout', () => {
		assert.deepStrictEqual(paradisParseCodexDetailLinesForTest([
			JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '調査して' }] } }),
			JSON.stringify({ type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '確認中' }] } }),
			JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完了しました' }] } }),
		]), [
			{ role: 'user', kind: 'text', text: '調査して' },
			{ role: 'assistant', kind: 'thinking', text: '確認中' },
			{ role: 'assistant', kind: 'text', text: '完了しました' },
		]);
	});

	test('prefers the current Claude SubagentStop agent_transcript_path', () => {
		assert.deepStrictEqual(paradisClaudeSubagentTranscriptCandidates(
			'/Users/test/.claude/projects/workspace/session.jsonl', 'abc-123', '/Users/test/.claude/projects/workspace/session/subagents/agent-abc-123.jsonl',
		), [
			'/Users/test/.claude/projects/workspace/session/subagents/agent-abc-123.jsonl',
			'/Users/test/.claude/projects/workspace/subagents/agent-abc-123.jsonl',
		]);
	});

	test('maps nested Claude hook transcripts back to their parent agent and root session', () => {
		const path = '/Users/test/.claude/projects/workspace/session/subagents/agent-parent-123.jsonl';
		assert.strictEqual(paradisClaudeAgentIdFromTranscriptPath(path), 'parent-123');
		assert.strictEqual(paradisClaudeRootTranscriptPath(path), '/Users/test/.claude/projects/workspace/session.jsonl');
		assert.strictEqual(paradisClaudeAgentIdFromTranscriptPath('/Users/test/.claude/projects/workspace/session.jsonl'), undefined);
	});

	test('maps a Workflow child transcript back to its agent and root session', () => {
		const path = '/Users/test/.claude/projects/workspace/session/subagents/workflows/wf_473f5bf9-bfb/agent-a0613cb1795156962.jsonl';
		assert.deepStrictEqual({
			agentId: paradisClaudeAgentIdFromTranscriptPath(path),
			root: paradisClaudeRootTranscriptPath(path),
			windows: paradisClaudeRootTranscriptPath('C:\\Users\\test\\.claude\\projects\\workspace\\session\\subagents\\workflows\\wf_1\\agent-a1.jsonl'),
		}, {
			agentId: 'a0613cb1795156962',
			root: '/Users/test/.claude/projects/workspace/session.jsonl',
			windows: 'C:/Users/test/.claude/projects/workspace/session.jsonl',
		});
	});

	test('keeps the pane session and epoch when a Codex subagent thread fires a hook', async () => {
		const token = 'pane-codex-subagent';
		const parentPath = join(paradisCodexHome(), 'sessions', 'para-code-tests', 'rollout-parent.jsonl');
		const childPath = join(paradisCodexHome(), 'sessions', 'para-code-tests', 'rollout-child.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			paneSessions: Map<string, { readonly transcriptPath: string; readonly sessionId?: string }>;
			codexRolloutOrigins: Map<string, string>;
			tailers: Map<string, { readonly epoch: string }>;
			hookProcessing: Map<string, Promise<void>>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			// rolloutの素性判定そのものは paradisParseCodexSessionMeta 側のテストで担保する。
			// ここは「子と分かっているhookがペインを乗っ取らないこと」だけを見る。
			access.codexRolloutOrigins.set(parentPath, 'root');
			access.codexRolloutOrigins.set(childPath, 'subagent');

			fireParadisAgentHookEvent({
				token, event: 'UserPromptSubmit', sessionId: 'thread-parent', transcriptPath: parentPath,
				cwd: '/workspace', payload: { prompt: 'テストを直して' }, at: Date.now(),
			});
			await waitFor(() => access.paneSessions.get(token)?.transcriptPath === parentPath, 'parent session was not confirmed');
			const epoch = access.tailers.get(token)?.epoch;

			// SubAgentのthreadが自分のrolloutを指すhookを撃つ（tool実行のたびに起きる）。
			fireParadisAgentHookEvent({
				token, event: 'PreToolUse', sessionId: 'thread-child', transcriptPath: childPath,
				cwd: '/workspace', toolName: 'Bash', toolUseId: 'tool-1', at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'child hook was not processed');

			assert.deepStrictEqual({
				transcriptPath: access.paneSessions.get(token)?.transcriptPath,
				sessionId: access.paneSessions.get(token)?.sessionId,
				epochChanged: access.tailers.get(token)?.epoch !== epoch,
			}, {
				transcriptPath: parentPath,
				sessionId: 'thread-parent',
				epochChanged: false,
			});
		} finally {
			chat.dispose();
		}
	});

	test('counts a background subagent\'s deadline from its latest hook instead of its start (15-minute repeat notifications)', async () => {
		const token = 'pane-subagent-alive-sign';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'subagent-alive-sign.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { readonly backgroundTasks: ReadonlyMap<string, number> }>;
			hookProcessing: Map<string, Promise<void>>;
		};
		const startedAt = Date.now() - 20 * 60_000;
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-alive', transcriptPath, cwd: '/workspace', payload: { prompt: '調査して' }, at: startedAt });
			await waitFor(() => !access.hookProcessing.has(token), 'UserPromptSubmit was not processed');
			fireParadisAgentHookEvent({ token, event: 'SubagentStart', sessionId: 'session-alive', transcriptPath, cwd: '/workspace', payload: { agent_id: 'abc-2' }, at: startedAt });
			await waitFor(() => !access.hookProcessing.has(token), 'SubagentStart was not processed');
			const opened = access.tailers.get(token)?.backgroundTasks.get('hook:abc-2');
			// 子のツール呼び出しの hook（agent_id 付き）が動いている印になる
			const signAt = Date.now();
			fireParadisAgentHookEvent({ token, event: 'PreToolUse', sessionId: 'session-alive', transcriptPath, cwd: '/workspace', toolName: 'Bash', payload: { agent_id: 'abc-2', tool_name: 'Bash' }, at: signAt });
			await waitFor(() => !access.hookProcessing.has(token), 'PreToolUse was not processed');
			assert.deepStrictEqual({ opened, latest: access.tailers.get(token)?.backgroundTasks.get('hook:abc-2') }, { opened: startedAt, latest: signAt });
		} finally {
			chat.dispose();
		}
	});

	test('lists background shells started by a subagent or a Workflow child, from the child hook and from the child transcript', async () => {
		const token = 'pane-child-shells';
		const project = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests');
		const transcriptPath = join(project, 'child-shells.jsonl');
		const run = join(project, 'child-shells', 'subagents', 'workflows', 'wf_child-1');
		await mkdir(run, { recursive: true });
		await writeFile(transcriptPath, '');
		const at = new Date().toISOString();
		await writeFile(join(run, 'agent-w1.jsonl'), [
			JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_file', name: 'Bash', input: { command: 'npm run watch', run_in_background: true } }] } }),
			JSON.stringify({ type: 'user', isSidechain: true, timestamp: at, toolUseResult: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'bfile' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_file', content: 'Command running in background with ID: bfile.' }] } }),
			'',
		].join('\n'));
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { shells(): readonly { readonly id: string; readonly status: string; readonly command?: string }[] }>;
			hookProcessing: Map<string, Promise<void>>;
			scanChildShells(): Promise<void>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-child-shells', transcriptPath, cwd: '/workspace', payload: { prompt: '調べて' }, at: Date.now() });
			await waitFor(() => !access.hookProcessing.has(token), 'UserPromptSubmit was not processed');
			// SSH 先でも届く子の hook（tool_response は transcript の toolUseResult と同じ形）
			fireParadisAgentHookEvent({
				token, event: 'PostToolUse', sessionId: 'session-child-shells', transcriptPath, cwd: '/workspace', toolName: 'Bash', toolUseId: 'toolu_hook', at: Date.now(),
				payload: { agent_id: 'a1', tool_name: 'Bash', tool_input: { command: 'npm run dev', run_in_background: true }, tool_response: { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'bhook' } },
			});
			await waitFor(() => !access.hookProcessing.has(token), 'PostToolUse was not processed');
			await access.scanChildShells();
			const shells = access.tailers.get(token)?.shells().map(shell => `${shell.id}:${shell.status}:${shell.command}`).sort();
			assert.deepStrictEqual(shells, ['bfile:running:npm run watch', 'bhook:running:npm run dev']);
		} finally {
			chat.dispose();
		}
	});

	test('keeps the negotiated live and response encodings when the PC re-sends a snapshot to its subscribers', async () => {
		const token = 'pane-keep-encodings';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'keep-encodings.jsonl');
		const sent: Record<string, unknown>[] = [];
		const chat = createParadisTestAgentChat(
			(_mobileId, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))),
			() => { }, () => { }, new NullLogService(),
		);
		const access = chat as unknown as {
			subscribers: Map<string, Map<string, { readonly liveEncoding: string | undefined; readonly responseEncoding: string | undefined }>>;
			pushToSubscribers(token: string): void;
		};
		const encodings = () => {
			const subscriber = access.subscribers.get(token)?.get('mobile-1');
			return { live: subscriber?.liveEncoding, response: subscriber?.responseEncoding };
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
			fireParadisAgentHookEvent({ token, event: 'UserPromptSubmit', sessionId: 'session-keep-encodings', transcriptPath, cwd: '/workspace', at: Date.now() });
			chat.handleInbound('mobile-1', new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1, token, liveEncoding: 'agent-live-append-v1', responseEncoding: 'json-gzip-v1' })));
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the attach did not answer with a snapshot');
			const attached = encodings();
			sent.length = 0;
			access.pushToSubscribers(token);
			await waitFor(() => sent.some(message => message.t === 'snapshot'), 'the re-send did not answer with a snapshot');
			assert.deepStrictEqual({ attached, afterPush: encodings() }, {
				attached: { live: 'agent-live-append-v1', response: 'json-gzip-v1' },
				afterPush: { live: 'agent-live-append-v1', response: 'json-gzip-v1' },
			});
		} finally {
			chat.dispose();
		}
	});

	test('reflects SubagentStart/SubagentStop into backgroundTasks so review notifications wait for the subagent', async () => {
		const token = 'pane-subagent-background-task';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'subagent-background-task.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { readonly backgroundTasks: ReadonlyMap<string, number> }>;
			hookProcessing: Map<string, Promise<void>>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);

			fireParadisAgentHookEvent({
				token, event: 'UserPromptSubmit', sessionId: 'session-1', transcriptPath,
				cwd: '/workspace', payload: { prompt: '調査して' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'UserPromptSubmit was not processed');

			// 不正なagent_id (許可文字外) はbackgroundTasksへ登録されない。
			fireParadisAgentHookEvent({
				token, event: 'SubagentStart', sessionId: 'session-1', transcriptPath, cwd: '/workspace',
				payload: { agent_id: '../etc/passwd' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'invalid SubagentStart was not processed');

			fireParadisAgentHookEvent({
				token, event: 'SubagentStart', sessionId: 'session-1', transcriptPath, cwd: '/workspace',
				payload: { agent_id: 'abc-1', agent_type: 'general-purpose' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'SubagentStart was not processed');
			assert.deepStrictEqual([...(access.tailers.get(token)?.backgroundTasks.keys() ?? [])], ['hook:abc-1']);

			fireParadisAgentHookEvent({
				token, event: 'SubagentStop', sessionId: 'session-1', transcriptPath, cwd: '/workspace',
				payload: { agent_id: 'abc-1', last_assistant_message: '完了' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'SubagentStop was not processed');
			assert.deepStrictEqual([...(access.tailers.get(token)?.backgroundTasks.keys() ?? [])], []);
		} finally {
			chat.dispose();
		}
	});

	test('clears a leftover hook background task (SubagentStop firing loss) once the next user turn starts', async () => {
		const token = 'pane-subagent-leftover-task';
		const transcriptPath = join(paradisClaudeConfigDir(), 'projects', 'para-code-tests', 'subagent-leftover-task.jsonl');
		const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
		const access = chat as unknown as {
			tailers: Map<string, { readonly backgroundTasks: ReadonlyMap<string, number> }>;
			hookProcessing: Map<string, Promise<void>>;
		};
		try {
			chat.setEagerTailing(true);
			assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);

			fireParadisAgentHookEvent({
				token, event: 'UserPromptSubmit', sessionId: 'session-2', transcriptPath,
				cwd: '/workspace', payload: { prompt: '調査して' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'first UserPromptSubmit was not processed');

			fireParadisAgentHookEvent({
				token, event: 'SubagentStart', sessionId: 'session-2', transcriptPath, cwd: '/workspace',
				payload: { agent_id: 'orphan-1' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'SubagentStart was not processed');
			assert.deepStrictEqual([...(access.tailers.get(token)?.backgroundTasks.keys() ?? [])], ['hook:orphan-1']);

			// SubagentStopの発火漏れを模擬: 対応するStopが来ないまま次のユーザーターンが始まる。
			fireParadisAgentHookEvent({
				token, event: 'UserPromptSubmit', sessionId: 'session-2', transcriptPath,
				cwd: '/workspace', payload: { prompt: '次の指示' }, at: Date.now(),
			});
			await waitFor(() => !access.hookProcessing.has(token), 'second UserPromptSubmit was not processed');
			assert.deepStrictEqual([...(access.tailers.get(token)?.backgroundTasks.keys() ?? [])], []);
		} finally {
			chat.dispose();
		}
	});

	test('detects a Codex subagent rollout whose session_id names the parent thread', () => {
		// 現行Codexが実際に書く形。子rolloutの session_id は「親の」thread IDで、自分のIDは id 側。
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta', payload: {
				cwd: '/workspace', session_id: 'thread-parent', id: 'thread-child', parent_thread_id: 'thread-parent',
				thread_source: 'subagent',
				source: { subagent: { thread_spawn: { parent_thread_id: 'thread-parent', depth: 1, agent_path: '/root/tests', agent_nickname: 'Mill' } } },
			},
		})), {
			cwd: '/workspace', sessionId: 'thread-parent', subagent: true, parentThreadId: 'thread-parent',
			depth: 1, agentPath: '/root/tests', agentNickname: 'Mill',
		});
	});

	test('detects a Codex subagent rollout that only differs by its own thread id', () => {
		// source / thread_source が無い形。親を指すIDは、session_id（=親）ではなく id（=自分）と
		// 比べないと子だと分からない。この比較先がこの修正の本丸。
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta', payload: { cwd: '/workspace', session_id: 'thread-parent', id: 'thread-child', parent_thread_id: 'thread-parent' },
		})), { cwd: '/workspace', sessionId: 'thread-parent', subagent: true, parentThreadId: 'thread-parent' });
	});

	test('detects a Codex subagent rollout from either spawn marker alone', () => {
		const parse = (payload: object) => paradisParseCodexSessionMeta(JSON.stringify({ type: 'session_meta', payload: { cwd: '/workspace', ...payload } }));
		assert.deepStrictEqual([
			// thread_source だけ（親IDが読めなくても子と分かる）。
			parse({ id: 'thread-child', thread_source: 'subagent' }),
			// source.subagent.thread_spawn だけ。
			parse({ id: 'thread-child', source: { subagent: { thread_spawn: { parent_thread_id: 'thread-parent' } } } }),
		], [
			{ cwd: '/workspace', sessionId: 'thread-child', subagent: true },
			{ cwd: '/workspace', sessionId: 'thread-child', subagent: true, parentThreadId: 'thread-parent' },
		]);
	});

	test('keeps a root Codex rollout free of a subagent marker', () => {
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta', payload: { cwd: '/workspace', session_id: 'thread-root', id: 'thread-root' },
		})), { cwd: '/workspace', sessionId: 'thread-root' });
		// forkやresumeで自分自身を指す parent_thread_id が入っても root のまま。
		assert.deepStrictEqual(paradisParseCodexSessionMeta(JSON.stringify({
			type: 'session_meta', payload: { cwd: '/workspace', id: 'thread-root', parent_thread_id: 'thread-root' },
		})), { cwd: '/workspace', sessionId: 'thread-root' });
	});

	test('never lets a nested agent hook claim the pane session', () => {
		const claudeChild = '/Users/test/.claude/projects/workspace/session/subagents/agent-parent-123.jsonl';
		const claudeRoot = '/Users/test/.claude/projects/workspace/session.jsonl';
		const codexChild = '/Users/test/.codex/sessions/2026/07/29/rollout-child.jsonl';
		const codexParent = '/Users/test/.codex/sessions/2026/07/29/rollout-parent.jsonl';
		const resolve = (hookTranscriptPath: string, paneTranscriptPath: string | undefined, claudeNestedAgentId?: string, codexOrigin?: 'root' | 'subagent' | 'unknown') =>
			paradisResolveHookSessionTranscript({ hookTranscriptPath, paneTranscriptPath, claudeNestedAgentId, codexOrigin });

		assert.deepStrictEqual([
			// root threadのhookはそのままペインのセッションになる（未確定でも、別セッションからの切替でも）。
			resolve(codexParent, undefined, undefined, 'root'),
			resolve(codexParent, '/Users/test/.codex/sessions/2026/07/29/rollout-previous.jsonl', undefined, 'root'),
			// Claudeのsidechain: 既知rootを保ち、未確定ならpathからrootを復元する。
			resolve(claudeChild, claudeRoot, 'parent-123'),
			resolve(claudeChild, undefined, 'parent-123'),
			// 規約外のpathでrootを復元できないsidechainは、hookのpathへフォールバックする。
			resolve('/subagents/agent-parent-123.jsonl', undefined, 'parent-123'),
			// Codexのsubagent thread: 親のrolloutを保つ。親が未確定なら子で確定させない。
			resolve(codexChild, codexParent, undefined, 'subagent'),
			resolve(codexChild, undefined, undefined, 'subagent'),
			// 素性を読めなかったrollout: 確定済みペインではrebindを見送り、未確定なら確定させる。
			resolve(codexChild, codexParent, undefined, 'unknown'),
			resolve(codexChild, undefined, undefined, 'unknown'),
		], [
			{ kind: 'session', transcriptPath: codexParent, nested: undefined },
			{ kind: 'session', transcriptPath: codexParent, nested: undefined },
			{ kind: 'session', transcriptPath: claudeRoot, nested: 'claude' },
			{ kind: 'session', transcriptPath: claudeRoot, nested: 'claude' },
			{ kind: 'session', transcriptPath: '/subagents/agent-parent-123.jsonl', nested: 'claude' },
			{ kind: 'session', transcriptPath: codexParent, nested: 'codex' },
			{ kind: 'drop' },
			{ kind: 'session', transcriptPath: codexParent, nested: 'codex' },
			{ kind: 'session', transcriptPath: codexChild, nested: undefined },
		]);
	});

	test('does not guess when multiple fresh sessions match the same cwd', () => {
		assert.strictEqual(paradisSelectUnambiguousSessionCandidate([
			{ transcriptPath: '/sessions/a.jsonl', mtime: 20 },
			{ transcriptPath: '/sessions/b.jsonl', mtime: 21 },
		], 10, new Set()), undefined);
	});

	test('selects the sole unclaimed fresh session', () => {
		assert.deepStrictEqual(paradisSelectUnambiguousSessionCandidate([
			{ transcriptPath: '/sessions/a.jsonl', mtime: 20 },
			{ transcriptPath: '/sessions/b.jsonl', mtime: 21 },
		], 10, new Set(['/sessions/a.jsonl'])), { transcriptPath: '/sessions/b.jsonl', mtime: 21 });
	});

	suite('Codex fork', () => {
		const ROOT = '01a10509-174f-7a50-8db2-15c8c5def743';
		const FORK = '01a10509-4a1d-7a72-b8bb-30fcf84c4ade';
		const FORK_OF_FORK = '01a10509-aa80-7f22-a40e-79640d480d20';
		const OTHER_ROOT = '01a10509-0000-7000-8000-000000000001';
		const OTHER_FORK = '01a10509-0000-7000-8000-000000000002';
		/** codex-cli 0.160.0 の rollout の行（形は実データ、本文は匿名）。 */
		const line = (ordinal: number, type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: '2026-10-04T03:50:44.000Z', ordinal, type, payload });
		const meta = (id: string, cwd: string, fork?: { readonly parent: string; readonly endByteOffset?: number }) => line(0, 'session_meta', {
			id, session_id: id, cwd, source: 'cli', thread_source: 'user', cli_version: '0.160.0', history_mode: 'paginated',
			...(fork !== undefined ? { forked_from_id: fork.parent, ...(fork.endByteOffset !== undefined ? { history_base: { thread_id: fork.parent, end_ordinal_exclusive: 24, end_byte_offset: fork.endByteOffset } } : {}) } : {}),
		});
		const user = (ordinal: number, text: string) => line(ordinal, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } });
		const assistant = (ordinal: number, text: string) => line(ordinal, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
		const exec = (ordinal: number, callId: string, output: string) => [
			line(ordinal, 'response_item', { type: 'custom_tool_call', id: `ctc_${callId}`, status: 'completed', call_id: callId, name: 'exec', input: 'text(await tools.exec_command({cmd:"ls"}));\n' }),
			line(ordinal + 1, 'response_item', { type: 'custom_tool_call_output', id: `ctco_${callId}`, call_id: callId, output: [{ type: 'input_text', text: 'Script completed\nWall time 0.1 seconds\nOutput:\n' }, { type: 'input_text', text: output }] }),
		];
		const jsonl = (lines: readonly string[]) => lines.map(item => `${item}\n`).join('');
		const rolloutPath = (codexHome: string, id: string) => join(codexHome, 'sessions', '2026', '10', '04', `rollout-2026-10-04T12-50-44-${id}.jsonl`);
		interface IThreadRow { readonly id: string; readonly path: string; readonly cwd: string; readonly createdAt: number; readonly updatedAt: number }
		const writeStateDatabase = async (codexHome: string, rows: readonly IThreadRow[]) => {
			await rm(join(codexHome, 'state_1.sqlite'), { force: true });
			createEmptyCodexStateDatabase(codexHome);
			const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
			const database = new DatabaseSync(join(codexHome, 'state_1.sqlite'));
			try {
				database.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF');
				const insert = database.prepare('INSERT INTO threads (id, rollout_path, source, cwd, archived, updated_at_ms, updated_at, created_at_ms, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)');
				for (const row of rows) {
					insert.run(row.id, row.path, 'cli', row.cwd, row.updatedAt, Math.floor(row.updatedAt / 1000), row.createdAt, Math.floor(row.createdAt / 1000));
				}
			} finally {
				database.close();
			}
		};
		interface ICodexForkAccess {
			readonly paneSessions: Map<string, { readonly transcriptPath: string; readonly sessionId?: string }>;
			readonly cliDiscoveryGenerations: Map<string, number>;
			readonly tailers: Map<string, { readonly ready: Promise<void>; readonly wasInitialTruncated: boolean; readonly messages: readonly { readonly rev: number; readonly role: string; readonly kind: string; readonly text: string }[] }>;
			discoverAndNotify(token: string, agent: 'claude' | 'codex', mode: 'new' | 'resume' | 'fork' | 'attach', cwd: string, minMtime: number | undefined, generation: number, requestedSessionId?: string, additionalExcludedPaths?: ReadonlySet<string>, allowCodexDirectoryWalk?: boolean, onCodexDirectoryWalk?: () => void, trigger?: 'command' | 'guess'): Promise<void>;
			scanPanesForUnclaimedSessions(): Promise<void>;
		}

		test('decides which pane a fork may bind to from forked_from_id', () => {
			const policy = (allowed: readonly string[], options: { readonly anyParent?: boolean; readonly foreign?: readonly string[]; readonly reserved?: readonly string[]; readonly forkOnly?: boolean } = {}) => ({
				allowedParents: new Set(allowed), anyParent: options.anyParent === true, foreignParents: new Set(options.foreign ?? []), reservedParents: new Set(options.reserved ?? []), forkOnly: options.forkOnly === true,
			});
			assert.deepStrictEqual([
				// fork 先でない会話は、これまでどおり採る（fork を打った直後の探索だけは採らない）
				paradisCodexForkCandidateAllowed(undefined, policy([])),
				paradisCodexForkCandidateAllowed(undefined, policy([ROOT], { forkOnly: true })),
				// TUI の /fork: 元がこのペインの会話なら採る。ほかのペインの照合・常駐スキャンは採らない
				paradisCodexForkCandidateAllowed(ROOT, policy([ROOT])),
				paradisCodexForkCandidateAllowed(ROOT, policy([])),
				paradisCodexForkCandidateAllowed(ROOT, policy([OTHER_ROOT])),
				// `codex fork X` を打ったペインは X の fork 先を採り、X を持つペインは採らない
				paradisCodexForkCandidateAllowed(ROOT, policy([ROOT], { forkOnly: true })),
				paradisCodexForkCandidateAllowed(ROOT, policy([ROOT], { reserved: [ROOT] })),
				// `codex fork`（id 無し・`--last`）は元を問わない。ただし元がほかの生存ペインの今の会話なら採らない
				paradisCodexForkCandidateAllowed(OTHER_ROOT, policy([], { anyParent: true, forkOnly: true })),
				paradisCodexForkCandidateAllowed(OTHER_ROOT, policy([], { anyParent: true, forkOnly: true, foreign: [OTHER_ROOT] })),
			], [true, false, true, false, false, true, false, true, false]);
		});

		test('reads forked_from_id and history_base from the session_meta of a fork', () => {
			assert.deepStrictEqual([
				paradisParseCodexSessionMeta(meta(FORK, '/w', { parent: ROOT, endByteOffset: 40990 })),
				paradisParseCodexSessionMeta(meta(ROOT, '/w')),
			], [
				{ cwd: '/w', sessionId: FORK, forkedFromId: ROOT, historyBase: { threadId: ROOT, endByteOffset: 40990 } },
				{ cwd: '/w', sessionId: ROOT },
			]);
		});

		test('binds a fork only to the pane that forked: TUI /fork, the neighbor reconciliation and the standing scan', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				const elsewhere = join(workspace, 'elsewhere');
				await mkdir(elsewhere, { recursive: true });
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const now = Date.now();
				const paths = Object.fromEntries([ROOT, FORK, FORK_OF_FORK, OTHER_ROOT, OTHER_FORK].map(id => [id, rolloutPath(codexHome, id)]));
				await writeFile(paths[ROOT], jsonl([meta(ROOT, workspace), user(1, '最初の質問')]));
				await writeFile(paths[OTHER_ROOT], jsonl([meta(OTHER_ROOT, elsewhere), user(1, '別の会話')]));
				// fork 先は fork した瞬間に作られる（まだ発言は無い）
				await writeFile(paths[FORK], jsonl([meta(FORK, workspace, { parent: ROOT, endByteOffset: 1 })]));
				await writeFile(paths[OTHER_FORK], jsonl([meta(OTHER_FORK, elsewhere, { parent: OTHER_ROOT, endByteOffset: 1 })]));
				const rows: IThreadRow[] = [
					{ id: ROOT, path: paths[ROOT], cwd: workspace, createdAt: now - 600_000, updatedAt: now - 600_000 },
					{ id: OTHER_ROOT, path: paths[OTHER_ROOT], cwd: elsewhere, createdAt: now - 600_000, updatedAt: now - 600_000 },
					{ id: FORK, path: paths[FORK], cwd: workspace, createdAt: now + 1_000, updatedAt: now + 1_000 },
					{ id: OTHER_FORK, path: paths[OTHER_FORK], cwd: elsewhere, createdAt: now + 1_000, updatedAt: now + 1_000 },
				];
				await writeStateDatabase(codexHome, rows);
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-original', cwd: workspace },
						{ terminalId: 2, token: 'pane-neighbor', cwd: workspace },
						{ terminalId: 3, token: 'pane-scan', cwd: elsewhere },
					]), true);
					fireParadisAgentHookEvent({ token: 'pane-original', event: 'SessionStart', sessionId: ROOT, transcriptPath: paths[ROOT], cwd: workspace, payload: { source: 'startup' }, at: now });
					await waitFor(() => access.paneSessions.get('pane-original')?.transcriptPath === paths[ROOT], 'the original pane was not bound');
					for (const token of ['pane-original', 'pane-neighbor', 'pane-scan']) {
						access.cliDiscoveryGenerations.set(token, 0);
					}
					const minMtime = now - 60_000;
					// 同じフォルダの別のペインの照合・別のフォルダの常駐スキャンは、持ち主の決まっていない fork 先を採らない
					await access.discoverAndNotify('pane-neighbor', 'codex', 'resume', workspace, minMtime, 0);
					await access.scanPanesForUnclaimedSessions();
					const neighbor = access.paneSessions.get('pane-neighbor')?.transcriptPath;
					const scanned = access.paneSessions.get('pane-scan')?.transcriptPath;
					// /fork したペインの照合は、元が今の会話と一致する fork 先へ張り替える
					await access.discoverAndNotify('pane-original', 'codex', 'resume', workspace, minMtime, 0);
					const followed = access.paneSessions.get('pane-original');
					// 張り替えた後の /fork（fork の fork）も同じように追う
					await writeFile(paths[FORK_OF_FORK], jsonl([meta(FORK_OF_FORK, workspace, { parent: FORK, endByteOffset: 1 })]));
					await writeStateDatabase(codexHome, [...rows, { id: FORK_OF_FORK, path: paths[FORK_OF_FORK], cwd: workspace, createdAt: now + 2_000, updatedAt: now + 2_000 }]);
					await access.discoverAndNotify('pane-neighbor', 'codex', 'resume', workspace, minMtime, 0);
					await access.discoverAndNotify('pane-original', 'codex', 'resume', workspace, now + 1_500, 0);
					assert.deepStrictEqual({
						neighbor, scanned, followed,
						neighborAfterSecondFork: access.paneSessions.get('pane-neighbor')?.transcriptPath,
						followedTwice: access.paneSessions.get('pane-original')?.sessionId,
					}, {
						neighbor: undefined, scanned: undefined,
						followed: { token: 'pane-original', agent: 'codex', transcriptPath: paths[FORK], sessionId: FORK },
						neighborAfterSecondFork: undefined,
						followedTwice: FORK_OF_FORK,
					});
				} finally {
					chat.dispose();
				}
			});
		});

		test('keeps the pane on its own conversation when a Codex outside Para Code starts in the same folder', async () => {
			// Warp など Para Code の外のターミナルで同じフォルダに Codex を始めた。外の Codex はペインの token を持たないので
			// hook は届かず、state DB に同じ作業フォルダの root の thread が 1 件増えるだけ。
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const now = Date.now();
				const paths = Object.fromEntries([ROOT, FORK, OTHER_ROOT, OTHER_FORK].map(id => [id, rolloutPath(codexHome, id)]));
				const outside = paths[OTHER_ROOT];
				const relaunched = paths[OTHER_FORK];
				await writeFile(paths[ROOT], jsonl([meta(ROOT, workspace), user(1, 'ペインの質問')]));
				await writeFile(outside, jsonl([meta(OTHER_ROOT, workspace), user(1, '外のターミナルの質問')]));
				await writeFile(relaunched, jsonl([meta(OTHER_FORK, workspace), user(1, 'ペインで起動し直した')]));
				await writeFile(paths[FORK], jsonl([meta(FORK, workspace, { parent: ROOT, endByteOffset: 1 })]));
				const own: IThreadRow = { id: ROOT, path: paths[ROOT], cwd: workspace, createdAt: now - 600_000, updatedAt: now - 600_000 };
				const outsideRow: IThreadRow = { id: OTHER_ROOT, path: outside, cwd: workspace, createdAt: now + 2_000, updatedAt: now + 3_000 };
				await writeStateDatabase(codexHome, [own]);
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-own', cwd: workspace }]), true);
					chat.onCliCommandDetected('pane-own', 'codex', 'new', workspace);
					fireParadisAgentHookEvent({ token: 'pane-own', event: 'SessionStart', sessionId: ROOT, transcriptPath: paths[ROOT], cwd: workspace, payload: { source: 'startup' }, at: now });
					await waitFor(() => access.paneSessions.get('pane-own')?.transcriptPath === paths[ROOT], 'the pane was not bound');
					const generation = access.cliDiscoveryGenerations.get('pane-own') ?? 0;
					// 外の Codex が同じフォルダで始まった。5 秒ごとの照合と、起動直後の探索の再試行の両方を通す
					await writeStateDatabase(codexHome, [own, outsideRow]);
					await access.discoverAndNotify('pane-own', 'codex', 'resume', workspace, now - 15_000, generation);
					await access.discoverAndNotify('pane-own', 'codex', 'new', workspace, now - 15_000, generation, undefined, undefined, undefined, undefined, 'command');
					const afterOutside = access.paneSessions.get('pane-own')?.sessionId;
					// TUI の /fork は、元がペインの今の会話なので、これまでどおり分岐先へ移る
					await writeStateDatabase(codexHome, [own, outsideRow, { id: FORK, path: paths[FORK], cwd: workspace, createdAt: now + 4_000, updatedAt: now + 4_000 }]);
					await access.discoverAndNotify('pane-own', 'codex', 'resume', workspace, now + 3_500, generation);
					const afterFork = access.paneSessions.get('pane-own')?.sessionId;
					// hook の届くペインで codex を打ち直した。外の会話と同時に始まっても推測では移らず、新しい会話の hook で移る
					chat.onCliCommandFinished('pane-own');
					chat.onCliCommandDetected('pane-own', 'codex', 'new', workspace);
					const relaunchGeneration = access.cliDiscoveryGenerations.get('pane-own') ?? 0;
					const startedAt = Date.now();
					await writeStateDatabase(codexHome, [own, { ...outsideRow, createdAt: startedAt + 2_000, updatedAt: startedAt + 9_000 }]);
					await access.discoverAndNotify('pane-own', 'codex', 'new', workspace, startedAt - 15_000, relaunchGeneration, undefined, undefined, undefined, undefined, 'command');
					const hookedRelaunchBeforeHook = access.paneSessions.get('pane-own')?.sessionId;
					fireParadisAgentHookEvent({ token: 'pane-own', event: 'UserPromptSubmit', sessionId: OTHER_FORK, transcriptPath: relaunched, cwd: workspace, payload: { prompt: 'again' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-own')?.transcriptPath === relaunched, 'the hook of the relaunched session was not applied');
					// hook の届かないペイン（別のフォルダ）: 打ち直した CLI の探索は打つ前の会話を置き換える。置き換えた後は、
					// 外の会話が同じ起動の再試行に当たっても移らない
					const hookless = join(workspace, 'hookless');
					await mkdir(hookless, { recursive: true });
					const [hooklessOldId, hooklessNewId, hooklessOutsideId] = ['01a10509-0000-7000-8000-0000000000a1', '01a10509-0000-7000-8000-0000000000a2', '01a10509-0000-7000-8000-0000000000a3'];
					for (const id of [hooklessOldId, hooklessNewId, hooklessOutsideId]) {
						await writeFile(rolloutPath(codexHome, id), jsonl([meta(id, hookless), user(1, id)]));
					}
					const hooklessRow = (id: string, createdAt: number, updatedAt: number): IThreadRow => ({ id, path: rolloutPath(codexHome, id), cwd: hookless, createdAt, updatedAt });
					assert.strictEqual(chat.syncPanes(1, 'window-session', 2, 2, [{ terminalId: 1, token: 'pane-own', cwd: workspace }, { terminalId: 2, token: 'pane-hookless', cwd: hookless }]), true);
					access.cliDiscoveryGenerations.set('pane-hookless', 0);
					await writeStateDatabase(codexHome, [hooklessRow(hooklessOldId, startedAt - 600_000, startedAt - 60_000)]);
					await access.discoverAndNotify('pane-hookless', 'codex', 'resume', hookless, startedAt - 120_000, 0);
					const hooklessFilled = access.paneSessions.get('pane-hookless')?.sessionId;
					chat.onCliCommandDetected('pane-hookless', 'codex', 'new', hookless);
					const hooklessGeneration = access.cliDiscoveryGenerations.get('pane-hookless') ?? 0;
					await writeStateDatabase(codexHome, [hooklessRow(hooklessOldId, startedAt - 600_000, startedAt - 60_000), hooklessRow(hooklessNewId, startedAt + 1_000, startedAt + 1_000)]);
					await access.discoverAndNotify('pane-hookless', 'codex', 'new', hookless, startedAt - 15_000, hooklessGeneration, undefined, undefined, undefined, undefined, 'command');
					const hooklessRelaunch = access.paneSessions.get('pane-hookless')?.sessionId;
					await writeStateDatabase(codexHome, [hooklessRow(hooklessOldId, startedAt - 600_000, startedAt - 60_000), hooklessRow(hooklessNewId, startedAt + 1_000, startedAt + 1_000), hooklessRow(hooklessOutsideId, startedAt + 2_000, startedAt + 9_000)]);
					await access.discoverAndNotify('pane-hookless', 'codex', 'new', hookless, startedAt + 1_500, hooklessGeneration, undefined, undefined, undefined, undefined, 'command');
					await access.discoverAndNotify('pane-hookless', 'codex', 'resume', hookless, startedAt + 1_500, hooklessGeneration);
					assert.deepStrictEqual({ afterOutside, afterFork, hookedRelaunchBeforeHook, hooklessFilled, hooklessRelaunch, hooklessAfterOutside: access.paneSessions.get('pane-hookless')?.sessionId }, {
						afterOutside: ROOT,
						afterFork: FORK,
						hookedRelaunchBeforeHook: FORK,
						hooklessFilled: hooklessOldId,
						hooklessRelaunch: hooklessNewId,
						hooklessAfterOutside: hooklessNewId,
					});
				} finally {
					chat.onCliCommandFinished('pane-own');
					chat.onCliCommandFinished('pane-hookless');
					chat.dispose();
				}
			});
		});

		test('fills an empty pane only with a session it could have started, and lets a CLI switch the pane only where its hooks do not reach', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome, claudeHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const claudeTranscript = join(claudeHome, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'), '11111111-1111-4111-8111-111111111111.jsonl');
				await mkdir(join(claudeTranscript, '..'), { recursive: true });
				await writeFile(claudeTranscript, '');
				const ids = ['01a10509-0000-7000-8000-0000000000b1', '01a10509-0000-7000-8000-0000000000b2', '01a10509-0000-7000-8000-0000000000b3', '01a10509-0000-7000-8000-0000000000b4'] as const;
				const [outsideId, ownId, oldId, retiredId] = ids;
				for (const id of ids) {
					await writeFile(rolloutPath(codexHome, id), jsonl([meta(id, workspace), user(1, id)]));
				}
				const row = (id: string, createdAt: number, updatedAt: number): IThreadRow => ({ id, path: rolloutPath(codexHome, id), cwd: workspace, createdAt, updatedAt });
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess & {
					readonly retiredSessions: Map<string, { readonly session: { readonly token: string; readonly agent: string; readonly transcriptPath: string; readonly sessionId?: string }; readonly retiredAt: number }>;
				};
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-empty', cwd: workspace }]), true);
					// 外の Codex はペインの codex より前から動いていて、今も更新されている。ペインの codex は最初の発言まで行を作らない
					const startedAt = Date.now();
					await writeStateDatabase(codexHome, [row(outsideId, startedAt - 60_000, startedAt + 5_000)]);
					chat.onCliCommandDetected('pane-empty', 'codex', 'new', workspace);
					const generation = access.cliDiscoveryGenerations.get('pane-empty') ?? 0;
					// 5 秒ごとの照合と同じ形（会話の無いペインは、起動の種類の鮮度で見る）。常駐スキャンも、CLI を見たペインは埋めない
					await access.discoverAndNotify('pane-empty', 'codex', 'new', workspace, startedAt - 15_000, generation);
					await access.scanPanesForUnclaimedSessions();
					const emptyAfterOutside = access.paneSessions.get('pane-empty')?.sessionId;
					await writeStateDatabase(codexHome, [row(outsideId, startedAt - 60_000, startedAt + 5_000), row(ownId, startedAt + 1_000, startedAt + 1_000)]);
					await access.discoverAndNotify('pane-empty', 'codex', 'new', workspace, startedAt - 15_000, generation);
					const filled = access.paneSessions.get('pane-empty')?.sessionId;
					// Claude Code の hook が届いたペインでも、hook の届かない Codex を打ち直せば、打つ前の会話を置き換える
					fireParadisAgentHookEvent({ token: 'pane-empty', event: 'UserPromptSubmit', sessionId: '11111111-1111-4111-8111-111111111111', transcriptPath: claudeTranscript, cwd: workspace, payload: { prompt: 'hi' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-empty')?.transcriptPath === claudeTranscript, 'the Claude hook was not applied');
					chat.onCliCommandDetected('pane-empty', 'codex', 'resume', workspace);
					const resumeGeneration = access.cliDiscoveryGenerations.get('pane-empty') ?? 0;
					const resumedAt = Date.now();
					// id の無い再開: コマンドの後に作られた会話（外の新しい会話）は採らず、前からある会話を採る
					await writeStateDatabase(codexHome, [row(outsideId, resumedAt + 1_000, resumedAt + 2_000)]);
					await access.discoverAndNotify('pane-empty', 'codex', 'resume', workspace, resumedAt - 15_000, resumeGeneration, undefined, undefined, undefined, undefined, 'command');
					const afterNewOutside = access.paneSessions.get('pane-empty')?.transcriptPath === claudeTranscript ? 'claude' : 'switched';
					await writeStateDatabase(codexHome, [row(oldId, resumedAt - 600_000, resumedAt + 2_000)]);
					await access.discoverAndNotify('pane-empty', 'codex', 'resume', workspace, resumedAt - 15_000, resumeGeneration, undefined, undefined, undefined, undefined, 'command');
					const resumed = access.paneSessions.get('pane-empty')?.sessionId;
					// 閉じたペインの会話は、推測では採らないが、id を書いた再開なら採る
					access.retiredSessions.set('pane-closed', { session: { token: 'pane-closed', agent: 'codex', transcriptPath: rolloutPath(codexHome, retiredId), sessionId: retiredId }, retiredAt: Date.now() });
					await writeStateDatabase(codexHome, [row(oldId, resumedAt - 600_000, resumedAt - 600_000), row(retiredId, resumedAt - 600_000, Date.now() + 1_000)]);
					chat.onCliCommandDetected('pane-empty', 'codex', 'resume', workspace, undefined, retiredId);
					const exactGeneration = access.cliDiscoveryGenerations.get('pane-empty') ?? 0;
					await access.discoverAndNotify('pane-empty', 'codex', 'resume', workspace, Date.now() - 15_000, exactGeneration, undefined, undefined, undefined, undefined, 'command');
					const guessedRetired = access.paneSessions.get('pane-empty')?.sessionId;
					await access.discoverAndNotify('pane-empty', 'codex', 'resume', workspace, Date.now() - 15_000, exactGeneration, retiredId, undefined, undefined, undefined, 'command');
					assert.deepStrictEqual({ emptyAfterOutside, filled, afterNewOutside, resumed, guessedRetired, exactRetired: access.paneSessions.get('pane-empty')?.sessionId }, {
						emptyAfterOutside: undefined,
						filled: ownId,
						afterNewOutside: 'claude',
						resumed: oldId,
						guessedRetired: oldId,
						exactRetired: retiredId,
					});
				} finally {
					chat.onCliCommandFinished('pane-empty');
					chat.dispose();
				}
			});
		});

		test('the standing scan binds only a pane whose shell runs that agent, and says it cannot tell when the folder has two sessions', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const ids = ['01a10509-0000-7000-8000-0000000000c1', '01a10509-0000-7000-8000-0000000000c2'] as const;
				for (const id of ids) {
					await writeFile(rolloutPath(codexHome, id), jsonl([meta(id, workspace), user(1, id)]));
				}
				const now = Date.now();
				const row = (id: string, updatedAt: number): IThreadRow => ({ id, path: rolloutPath(codexHome, id), cwd: workspace, createdAt: now - 600_000, updatedAt });
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess & { paneProcessSnapshot(pid: number): Promise<unknown> };
				const processes = { codex: false };
				const lister = sinon.stub(access, 'paneProcessSnapshot').callsFake(async (pid: number) => new Map([
					[pid, { pid, ppid: 1, startKey: 'a', command: '/bin/zsh -il' }],
					...(processes.codex ? [[pid + 1, { pid: pid + 1, ppid: pid, startKey: 'b', command: '/opt/homebrew/bin/codex --no-daemon' }] as const] : []),
				]));
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-shell', cwd: workspace, pid: 4242 }]), true);
					// 外の Codex が同じフォルダで動いている。ペインは素のシェル
					await writeStateDatabase(codexHome, [row(ids[0], now)]);
					await access.scanPanesForUnclaimedSessions();
					const plainShell = access.paneSessions.get('pane-shell')?.sessionId;
					// ペインでも Codex が動いている（ペインの会話はまだ state DB に無い）
					processes.codex = true;
					await access.scanPanesForUnclaimedSessions();
					const withCodex = access.paneSessions.get('pane-shell')?.sessionId;
					// 同じフォルダで会話が 2 つ動いている: 推測で結んだ会話を外し、決められないと出す
					await writeStateDatabase(codexHome, [row(ids[0], now + 1_000), row(ids[1], now + 1_000)]);
					await access.discoverAndNotify('pane-shell', 'codex', 'resume', workspace, now - 60_000, access.cliDiscoveryGenerations.get('pane-shell') ?? 0);
					const unavailable = chat.getDesktopChatUnavailable('pane-shell');
					const afterAmbiguous = access.paneSessions.get('pane-shell')?.sessionId;
					// ペインの hook が会話を知らせると、それを結んで案内を外す
					fireParadisAgentHookEvent({ token: 'pane-shell', event: 'UserPromptSubmit', sessionId: ids[1], transcriptPath: rolloutPath(codexHome, ids[1]), cwd: workspace, payload: { prompt: 'hi' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-shell')?.sessionId === ids[1], 'the hook was not applied');
					assert.deepStrictEqual({ plainShell, withCodex, unavailable, afterAmbiguous, afterHook: chat.getDesktopChatUnavailable('pane-shell'), listedShell: lister.firstCall?.args[0] }, {
						plainShell: undefined,
						withCodex: ids[0],
						unavailable: 'ambiguous',
						afterAmbiguous: undefined,
						afterHook: undefined,
						listedShell: 4242,
					});
				} finally {
					lister.restore();
					chat.dispose();
				}
			});
		});

		test('codex fork X binds the new fork of X, not X itself, and leaves X with the pane that runs it', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const now = Date.now();
				const root = rolloutPath(codexHome, ROOT);
				const fork = rolloutPath(codexHome, FORK);
				await writeFile(root, jsonl([meta(ROOT, workspace), user(1, '最初の質問')]));
				await writeFile(fork, jsonl([meta(FORK, workspace, { parent: ROOT, endByteOffset: 1 })]));
				await writeStateDatabase(codexHome, [
					{ id: ROOT, path: root, cwd: workspace, createdAt: now - 600_000, updatedAt: now - 600_000 },
					{ id: FORK, path: fork, cwd: workspace, createdAt: now + 1_000, updatedAt: now + 1_000 },
				]);
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-original', cwd: workspace },
						{ terminalId: 2, token: 'pane-forked', cwd: workspace },
					]), true);
					fireParadisAgentHookEvent({ token: 'pane-original', event: 'SessionStart', sessionId: ROOT, transcriptPath: root, cwd: workspace, payload: { source: 'startup' }, at: now });
					await waitFor(() => access.paneSessions.get('pane-original')?.transcriptPath === root, 'the original pane was not bound');
					chat.onCliCommandDetected('pane-forked', 'codex', 'fork', workspace, undefined, ROOT);
					// 元のペインの照合は、ほかのペインで `codex fork X` を打った X の fork 先を採らない
					const originalGeneration = access.cliDiscoveryGenerations.get('pane-original') ?? 0;
					access.cliDiscoveryGenerations.set('pane-original', originalGeneration);
					await access.discoverAndNotify('pane-original', 'codex', 'resume', workspace, now - 60_000, originalGeneration);
					const originalWhileForking = access.paneSessions.get('pane-original')?.transcriptPath;
					await access.discoverAndNotify('pane-forked', 'codex', 'fork', workspace, now - 15_000, access.cliDiscoveryGenerations.get('pane-forked') ?? -1);
					assert.deepStrictEqual({
						originalWhileForking,
						original: access.paneSessions.get('pane-original')?.transcriptPath,
						forked: access.paneSessions.get('pane-forked'),
					}, {
						originalWhileForking: root,
						original: root,
						forked: { token: 'pane-forked', agent: 'codex', transcriptPath: fork, sessionId: FORK },
					});
				} finally {
					chat.dispose();
				}
			});
		});

		test('still binds a new thread whose rollout is not written yet, and does not guess when another candidate exists', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const now = Date.now();
				const written = rolloutPath(codexHome, ROOT);
				// Codex は最初の発言まで rollout を作らない（DB の行だけがある）
				const notWritten = rolloutPath(codexHome, OTHER_ROOT);
				const broken = rolloutPath(codexHome, OTHER_FORK);
				await writeFile(written, jsonl([meta(ROOT, workspace), user(1, '最初の質問')]));
				await writeFile(broken, '{"timestamp":"2026-10-04T03:50:44.000Z","type":"session_meta","payload":{"id"');
				const row = (id: string, path: string) => ({ id, path, cwd: workspace, createdAt: now + 1_000, updatedAt: now + 1_000 });
				// 1 回ずつ新しいペインで探す（前の回の claim を持ち越さない）
				const discover = async (rows: readonly IThreadRow[]) => {
					await writeStateDatabase(codexHome, rows);
					const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
					const access = chat as unknown as ICodexForkAccess;
					try {
						assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-new', cwd: workspace }]), true);
						access.cliDiscoveryGenerations.set('pane-new', 0);
						await access.discoverAndNotify('pane-new', 'codex', 'new', workspace, now - 15_000, 0);
						return access.paneSessions.get('pane-new')?.transcriptPath;
					} finally {
						chat.dispose();
					}
				};
				assert.deepStrictEqual({
					alone: await discover([row(OTHER_ROOT, notWritten)]),
					// 同じフォルダの 2 つのペインの会話で、片方だけ rollout が書かれている: どちらか決めない
					two: await discover([row(ROOT, written), row(OTHER_ROOT, notWritten)]),
					// 先頭行が読めない候補は選ばれても結ばない。ほかの候補と並べば一意と数えない
					broken: await discover([row(OTHER_FORK, broken)]),
					brokenPair: await discover([row(ROOT, written), row(OTHER_FORK, broken)]),
				}, { alone: notWritten, two: undefined, broken: undefined, brokenPair: undefined });
			});
		});

		test('codex fork --last in two panes binds each pane to the fork of its own conversation, and a malformed id binds nothing', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const now = Date.now();
				const paths = Object.fromEntries([ROOT, FORK, OTHER_ROOT, OTHER_FORK].map(id => [id, rolloutPath(codexHome, id)]));
				await writeFile(paths[ROOT], jsonl([meta(ROOT, workspace), user(1, 'A の質問')]));
				await writeFile(paths[OTHER_ROOT], jsonl([meta(OTHER_ROOT, workspace), user(1, 'B の質問')]));
				await writeFile(paths[FORK], jsonl([meta(FORK, workspace, { parent: ROOT, endByteOffset: 1 })]));
				await writeFile(paths[OTHER_FORK], jsonl([meta(OTHER_FORK, workspace, { parent: OTHER_ROOT, endByteOffset: 1 })]));
				await writeStateDatabase(codexHome, [
					{ id: ROOT, path: paths[ROOT], cwd: workspace, createdAt: now - 600_000, updatedAt: now - 600_000 },
					{ id: OTHER_ROOT, path: paths[OTHER_ROOT], cwd: workspace, createdAt: now - 600_000, updatedAt: now - 600_000 },
					{ id: FORK, path: paths[FORK], cwd: workspace, createdAt: now + 1_000, updatedAt: now + 1_000 },
					{ id: OTHER_FORK, path: paths[OTHER_FORK], cwd: workspace, createdAt: now + 1_000, updatedAt: now + 1_000 },
				]);
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-a', cwd: workspace },
						{ terminalId: 2, token: 'pane-b', cwd: workspace },
						{ terminalId: 3, token: 'pane-malformed', cwd: workspace },
					]), true);
					fireParadisAgentHookEvent({ token: 'pane-a', event: 'SessionStart', sessionId: ROOT, transcriptPath: paths[ROOT], cwd: workspace, payload: { source: 'startup' }, at: now });
					fireParadisAgentHookEvent({ token: 'pane-b', event: 'SessionStart', sessionId: OTHER_ROOT, transcriptPath: paths[OTHER_ROOT], cwd: workspace, payload: { source: 'startup' }, at: now });
					await waitFor(() => access.paneSessions.has('pane-a') && access.paneSessions.has('pane-b'), 'the panes were not bound');
					// 形に合わない id: 元が分からないので、照合では fork 先を結ばない（hook に任せる）
					chat.onCliCommandDetected('pane-malformed', 'codex', 'fork', workspace, undefined, 'not a thread id');
					await access.discoverAndNotify('pane-malformed', 'codex', 'fork', workspace, now - 15_000, access.cliDiscoveryGenerations.get('pane-malformed') ?? -1);
					// 2 つのペインで `codex fork --last`: 元がほかのペインの今の会話である fork 先は採らない
					chat.onCliCommandDetected('pane-a', 'codex', 'fork', workspace);
					chat.onCliCommandDetected('pane-b', 'codex', 'fork', workspace);
					await access.discoverAndNotify('pane-a', 'codex', 'fork', workspace, now - 15_000, access.cliDiscoveryGenerations.get('pane-a') ?? -1);
					await access.discoverAndNotify('pane-b', 'codex', 'fork', workspace, now - 15_000, access.cliDiscoveryGenerations.get('pane-b') ?? -1);
					assert.deepStrictEqual({
						malformed: access.paneSessions.get('pane-malformed')?.transcriptPath,
						a: access.paneSessions.get('pane-a')?.transcriptPath,
						b: access.paneSessions.get('pane-b')?.transcriptPath,
					}, { malformed: undefined, a: paths[FORK], b: paths[OTHER_FORK] });
				} finally {
					chat.dispose();
				}
			});
		});

		test('shows the history of a fork from the rollouts it refers to, without duplicates', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const root = rolloutPath(codexHome, ROOT);
				const fork = rolloutPath(codexHome, FORK);
				const forkOfFork = rolloutPath(codexHome, FORK_OF_FORK);
				const rootHistory = jsonl([meta(ROOT, workspace), user(1, '最初の質問'), ...exec(2, 'call_root', 'README.md'), assistant(4, '最初の答え')]);
				// fork した後に元の会話へ足された行は、fork 先の過去の会話ではない
				await writeFile(root, rootHistory + jsonl([user(5, 'fork の後に元で聞いた')]));
				const forkLines = jsonl([meta(FORK, workspace, { parent: ROOT, endByteOffset: Buffer.byteLength(rootHistory) }), line(25, 'event_msg', { type: 'thread_settings_applied' }), user(26, 'fork で聞いた'), ...exec(27, 'call_fork', 'src'), assistant(29, 'fork の答え')]);
				await writeFile(fork, forkLines);
				await writeFile(forkOfFork, jsonl([meta(FORK_OF_FORK, workspace, { parent: FORK, endByteOffset: Buffer.byteLength(forkLines) }), user(31, '二度目の fork')]));
				await writeStateDatabase(codexHome, [ROOT, FORK, FORK_OF_FORK].map(id => ({ id, path: rolloutPath(codexHome, id), cwd: workspace, createdAt: Date.now(), updatedAt: Date.now() })));
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as ICodexForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-fork', cwd: workspace }]), true);
					fireParadisAgentHookEvent({ token: 'pane-fork', event: 'SessionStart', sessionId: FORK_OF_FORK, transcriptPath: forkOfFork, cwd: workspace, payload: { source: 'fork' }, at: Date.now() });
					await waitFor(() => access.tailers.has('pane-fork'), 'the fork was not tailed');
					const tailer = access.tailers.get('pane-fork')!;
					await tailer.ready;
					assert.strictEqual(tailer.wasInitialTruncated, false);
					assert.deepStrictEqual(tailer.messages.map(message => `${message.rev}:${message.role}:${message.kind}:${message.text}`), [
						'0:user:text:最初の質問',
						'1:assistant:tool_use:text(await tools.exec_command({cmd:"ls"}));\n',
						'2:tool:tool_result:Script completed\nWall time 0.1 seconds\nOutput:\nREADME.md',
						'3:assistant:text:最初の答え',
						'4:user:text:fork で聞いた',
						'5:assistant:tool_use:text(await tools.exec_command({cmd:"ls"}));\n',
						'6:tool:tool_result:Script completed\nWall time 0.1 seconds\nOutput:\nsrc',
						'7:assistant:text:fork の答え',
						'8:user:text:二度目の fork',
					]);
				} finally {
					chat.dispose();
				}
			});
		});

		test('shows only the fork when the referred rollout is missing, too short or not at a line boundary', async () => {
			await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
				await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
				const root = rolloutPath(codexHome, ROOT);
				const rootHistory = jsonl([meta(ROOT, workspace), user(1, '最初の質問'), assistant(2, '最初の答え')]);
				await writeFile(root, rootHistory);
				const resolveRoot = async (threadId: string) => threadId === ROOT ? root : undefined;
				const read = (endByteOffset: number, budget = 1024 * 1024, parent = ROOT) => paradisReadCodexForkHistory(meta(FORK, workspace, { parent, endByteOffset }), resolveRoot, budget);
				const size = Buffer.byteLength(rootHistory);
				const lastLine = `${assistant(2, '最初の答え')}\n`;
				// fork の fork で、さらに古い段が読めない（元の元が無い）
				const forkOfMissing = rolloutPath(codexHome, FORK);
				const forkHistory = jsonl([meta(FORK, workspace, { parent: OTHER_ROOT, endByteOffset: 10 }), user(1, 'fork で聞いた')]);
				await writeFile(forkOfMissing, forkHistory);
				const readForkOfFork = paradisReadCodexForkHistory(meta(FORK_OF_FORK, workspace, { parent: FORK, endByteOffset: Buffer.byteLength(forkHistory) }), async threadId => threadId === FORK ? forkOfMissing : undefined, 1024 * 1024);
				assert.deepStrictEqual(await Promise.all([
					readForkOfFork,
					read(size),
					// 予算を超えたら新しい方から、完全な行だけ
					read(size, Buffer.byteLength(lastLine) + 5),
					// ファイルより長い・行の境目でない・元の rollout が無い
					read(size + 1),
					read(size - 1),
					read(size, 1024 * 1024, OTHER_ROOT),
					// fork 先でない
					paradisReadCodexForkHistory(meta(FORK, workspace), resolveRoot, 1024 * 1024),
				]), [
					{ text: forkHistory, truncated: true },
					{ text: rootHistory, truncated: false },
					{ text: lastLine, truncated: true },
					undefined, undefined, undefined, undefined,
				]);
			});
		});
	});

	test('lists the Codex subagents of an old conversation behind more than 1,000 newer ones, up to 100', async () => {
		const threadId = (group: number, index: number) => `01a10509-000${group}-7000-8000-${String(index).padStart(12, '0')}`;
		await withDirectoryWalkFixture(async ({ workspace, codexHome }) => {
			const now = Date.now();
			const root = threadId(0, 1);
			const transcript = join(codexHome, 'sessions', '2026', '10', '04', `rollout-2026-10-04T12-50-44-${root}.jsonl`);
			await mkdir(join(codexHome, 'sessions', '2026', '10', '04'), { recursive: true });
			await writeFile(transcript, `${JSON.stringify({ timestamp: '2026-10-04T03:50:44.000Z', type: 'session_meta', payload: { id: root, cwd: workspace, source: 'cli' } })}\n`);
			createEmptyCodexStateDatabase(codexHome);
			const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');
			const database = new DatabaseSync(join(codexHome, 'state_1.sqlite'));
			try {
				database.exec('PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; BEGIN');
				const insert = database.prepare('INSERT INTO threads (id, rollout_path, source, cwd, archived, updated_at_ms) VALUES (?, ?, ?, ?, 0, ?)');
				const add = (id: string, parent: string, updatedAt: number) => insert.run(id, join(codexHome, 'sessions', `${id}.jsonl`), JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } }), workspace, updatedAt);
				for (let index = 1; index <= 1_000; index++) {
					add(threadId(1, index), threadId(0, 2), now - index);
				}
				for (let index = 1; index <= 101; index++) {
					add(threadId(2, index), root, now - 86_400_000 - index);
				}
				database.exec('COMMIT');
			} finally {
				database.close();
			}
			const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
			const access = chat as unknown as {
				readonly paneSessions: Map<string, { readonly transcriptPath: string }>;
				reconcilePersistedAgentActivity(token: string): Promise<void>;
				activityTracker(token: string): { snapshot(): { readonly agents: readonly { readonly id: string }[] } | undefined };
			};
			try {
				assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-old', cwd: workspace }]), true);
				fireParadisAgentHookEvent({ token: 'pane-old', event: 'SessionStart', sessionId: root, transcriptPath: transcript, cwd: workspace, payload: { source: 'resume' }, at: now });
				for (let attempt = 0; attempt < 200 && access.paneSessions.get('pane-old')?.transcriptPath !== transcript; attempt++) {
					await new Promise(resolve => setTimeout(resolve, 10));
				}
				await access.reconcilePersistedAgentActivity('pane-old');
				assert.deepStrictEqual(access.activityTracker('pane-old').snapshot()?.agents.map(agent => agent.id).sort(), Array.from({ length: 100 }, (_, index) => threadId(2, index + 1)));
			} finally {
				chat.dispose();
			}
		});
	});

	suite('Claude Code /fork and background sessions', () => {
		const ORIGINAL = '11111111-1111-4111-8111-111111111111';
		const FORK = '22222222-2222-4222-8222-222222222222';
		/** 会話の行。sessionKind: "bg" は daemon の配下の会話（`/fork` の分岐先）が書く形。 */
		const transcript = (sessionId: string, sessionKind?: string) => [
			JSON.stringify({ type: 'ai-title', aiTitle: '調査', sessionId }),
			JSON.stringify({ type: 'user', uuid: `u-${sessionId}`, parentUuid: null, sessionId, message: { role: 'user', content: '調べて' }, timestamp: '2026-10-03T13:32:42.642Z', ...(sessionKind !== undefined ? { sessionKind } : {}) }),
			'',
		].join('\n');
		const projectDirOf = (claudeHome: string, cwd: string) => join(claudeHome, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
		interface IForkAccess {
			readonly paneSessions: Map<string, { readonly transcriptPath: string; readonly sessionId?: string }>;
			readonly cliReconciliationTimers: Map<string, unknown>;
			readonly cliDiscoveryGenerations: Map<string, number>;
			readonly hookProcessing: Map<string, Promise<void>>;
			readonly activityTrackers: Map<string, unknown>;
			readonly attachProjectScans: Map<string, unknown>;
			readonly hookTranscriptSightings: { excludedFor(token: string, now: number): Set<string> };
			discoverAndNotify(token: string, agent: 'claude' | 'codex', mode: 'new' | 'resume' | 'fork' | 'attach', cwd: string, minMtime: number | undefined, generation: number, requestedSessionId?: string): Promise<void>;
			pushToSubscribers(token: string): void;
		}

		test('replays a /fork timeline through the reconciliation tick: neither pane switches to the fork or to another session in the folder, and the hooked pane follows a real switch by its hook', async () => {
			// 実ファイルの更新時刻と hook の列を、本物の 5 秒ごとの照合（setInterval）に通す。
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const hooklessCwd = join(workspace, 'hookless');
				await mkdir(hooklessCwd, { recursive: true });
				const hookedProject = projectDirOf(claudeHome, workspace);
				const hooklessProject = projectDirOf(claudeHome, hooklessCwd);
				await mkdir(hookedProject, { recursive: true });
				await mkdir(hooklessProject, { recursive: true });
				const now = Date.now();
				const touch = (path: string, seconds: number) => utimes(path, (now + seconds * 1000) / 1000, (now + seconds * 1000) / 1000);
				const write = async (path: string, content: string, seconds: number) => {
					await writeFile(path, content);
					await touch(path, seconds);
				};
				const original = join(hookedProject, `${ORIGINAL}.jsonl`);
				const fork = join(hookedProject, `${FORK}.jsonl`);
				const resumed = join(hookedProject, '99999999-9999-4999-8999-999999999999.jsonl');
				const hooklessOriginal = join(hooklessProject, '33333333-3333-4333-8333-333333333333.jsonl');
				const hooklessFork = join(hooklessProject, '44444444-4444-4444-8444-444444444444.jsonl');
				const hooklessResumed = join(hooklessProject, '55555555-5555-4555-8555-555555555555.jsonl');
				await write(original, transcript(ORIGINAL), 1);
				await write(hooklessOriginal, transcript('hookless'), 1);
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				const discover = sinon.spy(access, 'discoverAndNotify');
				const clock = sinon.useFakeTimers({ now, toFake: ['setInterval', 'clearInterval'] });
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-hooked', cwd: workspace },
						{ terminalId: 2, token: 'pane-hookless', cwd: hooklessCwd },
					]), true);
					chat.onCliCommandDetected('pane-hooked', 'claude', 'new', workspace);
					chat.onCliCommandDetected('pane-hookless', 'claude', 'new', hooklessCwd);
					fireParadisAgentHookEvent({ token: 'pane-hooked', event: 'SessionStart', sessionId: ORIGINAL, transcriptPath: original, cwd: workspace, payload: { source: 'startup' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-hooked')?.transcriptPath === original, 'the hook was not applied');
					const timeline: { readonly step: string; readonly hooked?: string; readonly hookless?: string; readonly reconciling: boolean }[] = [];
					const tick = async (step: string) => {
						const before = discover.callCount;
						clock.tick(5_000);
						await Promise.all(discover.getCalls().slice(before).map(call => call.returnValue));
						timeline.push({
							step,
							hooked: access.paneSessions.get('pane-hooked')?.transcriptPath,
							hookless: access.paneSessions.get('pane-hookless')?.transcriptPath,
							reconciling: access.cliReconciliationTimers.has('pane-hooked') && access.cliReconciliationTimers.has('pane-hookless'),
						});
					};
					await tick('started');
					// `/fork`: 分岐先は daemon の配下で動く。元のペインの token で daemon の hook が届く
					// （hook の来ないペインの分岐先は sessionKind だけで外れる）
					await write(fork, transcript(FORK, 'bg'), 6);
					await write(hooklessFork, transcript('hookless-fork', 'bg'), 6);
					fireParadisAgentNestedHookEvent({ token: 'pane-hooked', event: 'SessionStart', sessionId: FORK, transcriptPath: fork, cwd: workspace, nestedAgent: 'claude', background: true, at: Date.now(), payload: { source: 'fork' } });
					await tick('forked');
					// 元の会話と分岐先が交互に更新される
					await touch(original, 12);
					await touch(hooklessOriginal, 12);
					await touch(fork, 9);
					await touch(hooklessFork, 9);
					await tick('original updated');
					await touch(fork, 18);
					await touch(hooklessFork, 18);
					await tick('fork updated');
					// 同じフォルダで別の会話が動いた。SessionStart を出さない TUI 内の切り替え（Codex の /resume など）と、
					// Para Code の外のターミナルで始めた会話は、ファイルからは見分けられない。照合は推測では乗り換えない。
					// hook の来ないペインは、推測で結んだ会話も動いているので、どちらか決められない（会話を外して案内を出す）
					await write(resumed, transcript('resumed'), 24);
					await write(hooklessResumed, transcript('hookless-resumed'), 24);
					await tick('another session moved in the folder');
					// ペインの TUI の切り替えなら、次の発言の hook が新しい会話を知らせる
					fireParadisAgentHookEvent({ token: 'pane-hooked', event: 'UserPromptSubmit', sessionId: '99999999-9999-4999-8999-999999999999', transcriptPath: resumed, cwd: workspace, payload: { prompt: 'next' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-hooked')?.transcriptPath === resumed, 'the hook of the switched session was not applied');
					await tick('the next prompt in the switched session');
					assert.deepStrictEqual(timeline, [
						{ step: 'started', hooked: original, hookless: hooklessOriginal, reconciling: true },
						{ step: 'forked', hooked: original, hookless: hooklessOriginal, reconciling: true },
						{ step: 'original updated', hooked: original, hookless: hooklessOriginal, reconciling: true },
						{ step: 'fork updated', hooked: original, hookless: hooklessOriginal, reconciling: true },
						{ step: 'another session moved in the folder', hooked: original, hookless: undefined, reconciling: true },
						{ step: 'the next prompt in the switched session', hooked: resumed, hookless: undefined, reconciling: true },
					]);
				} finally {
					clock.restore();
					chat.dispose();
				}
			});
		});

		test('follows /clear by the SessionStart hook and stops reconciling when the CLI exits', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const project = projectDirOf(claudeHome, workspace);
				await mkdir(project, { recursive: true });
				const original = join(project, `${ORIGINAL}.jsonl`);
				const cleared = join(project, '33333333-3333-4333-8333-333333333333.jsonl');
				await writeFile(original, transcript(ORIGINAL));
				await writeFile(cleared, transcript('cleared'));
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token: 'pane-clear', cwd: workspace }]), true);
					chat.onCliCommandDetected('pane-clear', 'claude', 'new', workspace);
					fireParadisAgentHookEvent({ token: 'pane-clear', event: 'SessionStart', sessionId: ORIGINAL, transcriptPath: original, cwd: workspace, payload: { source: 'startup' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-clear')?.transcriptPath === original, 'first hook was not applied');
					fireParadisAgentHookEvent({ token: 'pane-clear', event: 'SessionStart', sessionId: '33333333-3333-4333-8333-333333333333', transcriptPath: cleared, cwd: workspace, payload: { source: 'clear' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-clear')?.transcriptPath === cleared, '/clear was not followed');
					const reconcilingWhileRunning = access.cliReconciliationTimers.has('pane-clear');
					chat.onCliCommandFinished('pane-clear');
					assert.deepStrictEqual({ reconcilingWhileRunning, reconcilingAfterExit: access.cliReconciliationTimers.has('pane-clear') }, { reconcilingWhileRunning: true, reconcilingAfterExit: false });
				} finally {
					chat.dispose();
				}
			});
		});

		test('checks the transcript of an unverified hook before binding a pane to a daemon-hosted session', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const project = projectDirOf(claudeHome, workspace);
				await mkdir(project, { recursive: true });
				const own = join(project, `${ORIGINAL}.jsonl`);
				const fork = join(project, `${FORK}.jsonl`);
				await writeFile(own, transcript(ORIGINAL));
				await writeFile(fork, transcript(FORK, 'bg'));
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-unverified', cwd: workspace },
						{ terminalId: 2, token: 'pane-verified', cwd: '/elsewhere' },
						{ terminalId: 3, token: 'pane-resumed', cwd: '/elsewhere' },
					]), true);
					// pid の無い hook: 所有者が決まる前に分岐先の hook が先に届いた
					fireParadisAgentHookEvent({ token: 'pane-unverified', event: 'SessionStart', sessionId: FORK, transcriptPath: fork, cwd: workspace, payload: { source: 'fork' }, ownerUnverified: true, at: Date.now() });
					await waitFor(() => !access.hookProcessing.has('pane-unverified'), 'the unverified fork hook was not processed');
					const afterForkHook = access.paneSessions.get('pane-unverified')?.transcriptPath;
					// 捨てた hook は daemon の会話として控えに残さない（次の hook でもう一度確かめる）
					const forkRemembered = access.hookTranscriptSightings.excludedFor('pane-other', Date.now()).has(fork);
					fireParadisAgentHookEvent({ token: 'pane-unverified', event: 'SessionStart', sessionId: ORIGINAL, transcriptPath: own, cwd: workspace, payload: { source: 'startup' }, ownerUnverified: true, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-unverified')?.transcriptPath === own, 'the pane session was not bound');
					// 発信元を確かめた hook（分岐先をペインで --resume し直した等）は中身を見ずに採る
					fireParadisAgentHookEvent({ token: 'pane-verified', event: 'SessionStart', sessionId: FORK, transcriptPath: fork, cwd: workspace, payload: { source: 'resume' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-verified')?.transcriptPath === fork, 'the verified hook was not bound');
					// SessionStart の source: resume は持ち主の行為なので、確かめられない hook でも中身を見ずに採る
					// （分岐先を --resume し直した直後は、まだ末尾の行も bg）。ここでは別のペインが先に採っているので
					// claim を移す（hook はペインの環境を伴う強い証拠）
					fireParadisAgentHookEvent({ token: 'pane-resumed', event: 'SessionStart', sessionId: FORK, transcriptPath: fork, cwd: workspace, payload: { source: 'resume' }, ownerUnverified: true, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-resumed')?.transcriptPath === fork, 'the unverified resume hook was not bound');
					assert.deepStrictEqual({ afterForkHook, forkRemembered, unverified: access.paneSessions.get('pane-unverified')?.transcriptPath }, { afterForkHook: undefined, forkRemembered: false, unverified: own });
				} finally {
					chat.dispose();
				}
			});
		});

		test('leaves forked, nested and daemon-hosted transcripts out of the cwd reconciliation', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const project = projectDirOf(claudeHome, workspace);
				await mkdir(project, { recursive: true });
				const own = join(project, `${ORIGINAL}.jsonl`);
				const fork = join(project, `${FORK}.jsonl`);
				const nested = join(project, '55555555-5555-4555-8555-555555555555.jsonl');
				const daemonHosted = join(project, '66666666-6666-4666-8666-666666666666.jsonl');
				await writeFile(own, transcript(ORIGINAL));
				await writeFile(fork, transcript(FORK, 'bg'));
				await writeFile(nested, transcript('nested'));
				await writeFile(daemonHosted, transcript('daemon'));
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-scan', cwd: workspace },
						{ terminalId: 2, token: 'pane-nested-parent', cwd: '/elsewhere' },
						{ terminalId: 3, token: 'pane-daemon-origin', cwd: '/elsewhere' },
					]), true);
					// 本物の子エージェント（nested）は、これまでどおり親ペインの子エージェントの一覧に出る
					fireParadisAgentNestedHookEvent({ token: 'pane-nested-parent', event: 'SessionStart', sessionId: 'nested', transcriptPath: nested, cwd: workspace, nestedAgent: 'claude', at: Date.now() });
					// daemon の配下の会話は、daemon を起こしたペインの token で届くが、そのペインには何も出さない
					fireParadisAgentNestedHookEvent({ token: 'pane-daemon-origin', event: 'SessionStart', sessionId: 'daemon', transcriptPath: daemonHosted, cwd: workspace, nestedAgent: 'claude', background: true, at: Date.now() });
					access.cliDiscoveryGenerations.set('pane-scan', 0);
					await access.discoverAndNotify('pane-scan', 'claude', 'resume', workspace, Date.now() - 60_000, 0);
					assert.deepStrictEqual({
						scan: access.paneSessions.get('pane-scan')?.transcriptPath,
						nestedProjected: access.activityTrackers.has('pane-nested-parent'),
						daemonProjected: access.activityTrackers.has('pane-daemon-origin'),
					}, {
						scan: own,
						nestedProjected: true,
						daemonProjected: false,
					});
				} finally {
					chat.dispose();
				}
			});
		});

		test('pins claude attach <id> to the transcript named by the id and does not guess otherwise', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const paneProject = projectDirOf(claudeHome, workspace);
				const forkProject = join(claudeHome, 'projects', '-somewhere-else');
				await mkdir(paneProject, { recursive: true });
				await mkdir(forkProject, { recursive: true });
				// 同じ作業フォルダの元の会話は新しく更新されていても採らない
				await writeFile(join(paneProject, `${ORIGINAL}.jsonl`), transcript(ORIGINAL));
				const fork = join(forkProject, `${FORK}.jsonl`);
				await writeFile(fork, transcript(FORK, 'bg'));
				await writeFile(join(paneProject, '77777777-aaaa-4777-8777-777777777777.jsonl'), transcript('a'));
				await writeFile(join(paneProject, '77777777-bbbb-4777-8777-777777777777.jsonl'), transcript('b'));
				// `claude attach <名前>` は背景セッションの記録（jobs/<短い id>/state.json）から会話 id を引き直す
				const named = join(forkProject, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc.jsonl');
				await writeFile(named, transcript('named', 'bg'));
				for (const [shortId, sessionId, name] of [['cccccccc', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'ログイン修正 "v2"'], ['99999999', '99999999-9999-4999-8999-999999999999', 'Fix login page'], ['aaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Fix login page']]) {
					await mkdir(join(claudeHome, 'jobs', shortId), { recursive: true });
					await writeFile(join(claudeHome, 'jobs', shortId, 'state.json'), JSON.stringify({ name, sessionId, state: 'working' }));
				}
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-attach', cwd: workspace },
						{ terminalId: 2, token: 'pane-ambiguous', cwd: workspace },
						{ terminalId: 3, token: 'pane-missing', cwd: workspace },
						{ terminalId: 4, token: 'pane-named', cwd: workspace },
						{ terminalId: 5, token: 'pane-named-twice', cwd: workspace },
					]), true);
					// daemon の会話として hook で見ていても、attach の決め打ちでは採る
					fireParadisAgentNestedHookEvent({ token: 'pane-other', event: 'Stop', sessionId: FORK, transcriptPath: fork, cwd: workspace, nestedAgent: 'claude', background: true, at: Date.now() });
					chat.onCliCommandDetected('pane-attach', 'claude', 'attach', workspace, undefined, FORK.slice(0, 8));
					await waitFor(() => access.paneSessions.has('pane-attach'), 'attach was not pinned');
					for (const [token, id] of [['pane-ambiguous', '77777777'], ['pane-missing', '88888888'], ['pane-named-twice', 'fix LOGIN']]) {
						access.cliDiscoveryGenerations.set(token, 0);
						await access.discoverAndNotify(token, 'claude', 'attach', workspace, undefined, 0, id);
					}
					access.cliDiscoveryGenerations.set('pane-named', 0);
					await access.discoverAndNotify('pane-named', 'claude', 'attach', workspace, undefined, 0, ' ログイン修正 "V2 ');
					assert.deepStrictEqual({
						attach: access.paneSessions.get('pane-attach'),
						named: access.paneSessions.get('pane-named'),
						namedTwice: access.paneSessions.get('pane-named-twice'),
						attachReconciles: access.cliReconciliationTimers.has('pane-attach'),
						ambiguous: access.paneSessions.get('pane-ambiguous'),
						missing: access.paneSessions.get('pane-missing'),
						// 全作業フォルダの走査は、一致があったときだけ同じ起動の再試行で使い回す
						reusedScans: ['pane-attach', 'pane-ambiguous', 'pane-missing', 'pane-named'].map(token => access.attachProjectScans.has(token)),
					}, {
						attach: { token: 'pane-attach', agent: 'claude', transcriptPath: fork, sessionId: FORK },
						named: { token: 'pane-named', agent: 'claude', transcriptPath: named, sessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
						namedTwice: undefined,
						attachReconciles: false,
						ambiguous: undefined,
						missing: undefined,
						reusedScans: [true, false, false, true],
					});
				} finally {
					chat.dispose();
				}
			});
		});

		test('a Rex pane (window -7) follows the conversation named by its id, answers attach only to allowed devices, and is not persisted', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const project = projectDirOf(claudeHome, workspace);
				await mkdir(project, { recursive: true });
				await writeFile(join(project, `${ORIGINAL}.jsonl`), transcript(ORIGINAL));
				const sent = new Map<string, Record<string, unknown>[]>();
				const allowed = new Set(['phone']);
				const persisted: string[][] = [];
				const sessionStore = { persist: (entries: readonly { readonly token: string }[]) => persisted.push(entries.map(entry => entry.token)), load: async () => [] } as unknown as ParadisAgentSessionStore;
				const chat = createParadisTestAgentChat((mobileId, payload) => {
					sent.set(mobileId, [...(sent.get(mobileId) ?? []), JSON.parse(new TextDecoder().decode(payload))]);
				}, () => { }, () => { }, new NullLogService(), async () => true, () => { }, sessionStore);
				chat.setPaneAccessCheck((mobileId, owner) => owner.windowId !== -7 || allowed.has(mobileId));
				const access = chat as unknown as IForkAccess;
				const token = 'rex-agent-test';
				try {
					assert.strictEqual(chat.syncPanes(-7, 'rex-session', 1, 1, [{ terminalId: 1_000_000_000, token, cwd: workspace }]), true);
					chat.onCliCommandDetected(token, 'claude', 'attach', workspace, undefined, ORIGINAL);
					await waitFor(() => access.paneSessions.has(token), 'the Rex pane was not bound');
					for (const mobileId of ['phone', 'stranger']) {
						chat.handleInbound(mobileId, new TextEncoder().encode(JSON.stringify({ t: 'attach', id: 1_000_000_000, token })));
					}
					await waitFor(() => sent.get('phone')?.some(message => message.t === 'snapshot') === true, 'the allowed device got no snapshot');
					// 許可を外したら、購読していても送らない
					allowed.delete('phone');
					const before = sent.get('phone')!.length;
					await (chat as unknown as { pushToSubscribers(token: string): void }).pushToSubscribers(token);
					await new Promise(resolve => setTimeout(resolve, 50));
					assert.deepStrictEqual({
						session: access.paneSessions.get(token),
						state: chat.rexPaneChatState(token),
						stranger: sent.get('stranger') ?? [],
						afterRevoke: sent.get('phone')!.length - before,
						persistedRex: persisted.some(tokens => tokens.includes(token)),
					}, {
						session: { token, agent: 'claude', transcriptPath: join(project, `${ORIGINAL}.jsonl`), sessionId: ORIGINAL },
						state: { bound: true, agent: 'claude' },
						stranger: [],
						afterRevoke: 0,
						persistedRex: false,
					});
				} finally {
					chat.dispose();
				}
			});
		});

		test('tells the subscribers of a pane whose session a hook took away', async () => {
			await withDirectoryWalkFixture(async ({ workspace, claudeHome }) => {
				const project = projectDirOf(claudeHome, workspace);
				await mkdir(project, { recursive: true });
				const shared = join(project, `${ORIGINAL}.jsonl`);
				await writeFile(shared, transcript(ORIGINAL));
				const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService());
				const access = chat as unknown as IForkAccess;
				try {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [
						{ terminalId: 1, token: 'pane-guessed', cwd: workspace },
						{ terminalId: 2, token: 'pane-hooked', cwd: '/elsewhere' },
					]), true);
					access.cliDiscoveryGenerations.set('pane-guessed', 0);
					await access.discoverAndNotify('pane-guessed', 'claude', 'resume', workspace, undefined, 0);
					const guessed = access.paneSessions.get('pane-guessed')?.transcriptPath;
					const pushes = sinon.spy(access, 'pushToSubscribers');
					fireParadisAgentHookEvent({ token: 'pane-hooked', event: 'UserPromptSubmit', sessionId: ORIGINAL, transcriptPath: shared, cwd: workspace, payload: { prompt: '続けて' }, at: Date.now() });
					await waitFor(() => access.paneSessions.get('pane-hooked')?.transcriptPath === shared, 'hook did not take the session');
					assert.deepStrictEqual({
						guessed,
						guessedAfter: access.paneSessions.get('pane-guessed'),
						pushedTo: pushes.getCalls().map(call => call.args[0]),
					}, {
						guessed: shared,
						guessedAfter: undefined,
						pushedTo: ['pane-guessed', 'pane-hooked'],
					});
				} finally {
					chat.dispose();
				}
			});
		});
	});

	test('keeps the image limits inside what a transcript line can carry', () => {
		const limits = paradisAgentChatImageLimitsForTest;
		// 1行がこの上限を超えると先頭が落ちてJSONごと壊れ、tool_result が丸ごと消える。
		// 画像1枚（base64）+ JSONの外枠が必ず収まる関係を保つこと。
		assert.ok(limits.toolImageBase64Limit < limits.maxTranscriptLineBytes, 'image limit must fit in one transcript line');
		// 初回読み込みの末尾窓に画像行が丸ごと収まらないと、開き直すたびに直近の画像が消える。
		assert.ok(limits.maxTranscriptLineBytes <= limits.initialReadTailBytes, 'initial tail must fit a full line');
		// 取り寄せ要求の index 上限（100未満）を超える画像はカードを出しても取得できない。
		assert.ok(limits.maxImagesPerMessage <= 100, 'image count must match the tool-image index bound');
	});

	test('shares one image budget across panes instead of one budget each', () => {
		const cache = paradisSharedImageCacheForTest;
		const owners = ['pane-a', 'pane-b', 'pane-c'];
		try {
			// 1枚 4M 文字 = 上限(16M)の1/4。ペインごとに枠を持っていた頃はペイン数だけ積み上がった。
			const image = { mediaType: 'image/png', base64: 'A'.repeat(4 * 1024 * 1024) };
			for (const owner of owners) {
				for (let rev = 0; rev < 3; rev++) {
					cache.set(owner, rev, 0, image);
				}
			}
			assert.ok(cache.stats().bytes <= 16 * 1024 * 1024, `shared budget exceeded: ${cache.stats().bytes}`);
			// 最後に積んだペインのものは残り、押し出されたペインは「保持期限切れ」として返る。
			assert.ok(cache.get('pane-c', 2, 0) !== undefined, 'the most recent image must survive');
			assert.strictEqual(cache.get('pane-a', 0, 0), undefined);
			// ペインが消えたら、LRU の押し出しを待たずにその場で返す。
			cache.releaseOwner('pane-c');
			assert.strictEqual(cache.get('pane-c', 2, 0), undefined);
		} finally {
			for (const owner of owners) { cache.releaseOwner(owner); }
		}
	});

	test('marks an oversize image instead of pretending it is retained', () => {
		const small = paradisToolImageMeta(0, { mediaType: 'image/png', base64: 'AAECAwQ=' });
		const large = paradisToolImageMeta(1, { mediaType: 'image/png', base64: 'A'.repeat(paradisAgentChatImageLimitsForTest.toolImageBase64Limit + 1) });
		assert.deepStrictEqual([small, { ...large, bytes: 0 }], [
			{ index: 0, mediaType: 'image/png', bytes: 5 },
			{ index: 1, mediaType: 'image/png', bytes: 0, oversize: true },
		]);
	});

	test('extracts tool result images with their実体 kept out of the display text', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: {
				content: [{
					type: 'tool_result',
					tool_use_id: 'toolu_read_1',
					content: [
						{ type: 'text', text: 'スクリーンショットです' },
						{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAECAwQ=' } },
						// source が base64 でないもの・mediaTypeが画像でないものは実体として扱わない
						{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
						{ type: 'image', source: { type: 'base64', media_type: 'application/pdf', data: 'AAEC' } },
					],
				}],
			},
		}));
		assert.deepStrictEqual(parsed.messages, [{
			role: 'tool', kind: 'tool_result', text: 'スクリーンショットです\n[image]\n[image]\n[image]', toolUseId: 'toolu_read_1',
			imageData: [{ mediaType: 'image/png', base64: 'AAECAwQ=' }],
		}]);
	});

	test('keeps an image-only tool result instead of dropping it as empty', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: {
				content: [{
					type: 'tool_result',
					tool_use_id: 'toolu_shot_1',
					content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'Zm9v' } }],
				}],
			},
		}));
		assert.deepStrictEqual(parsed.messages, [{
			role: 'tool', kind: 'tool_result', text: '[image]', toolUseId: 'toolu_shot_1',
			imageData: [{ mediaType: 'image/jpeg', base64: 'Zm9v' }],
		}]);
	});

	test('attaches images the user pasted to their own message', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: {
				content: [
					{ type: 'text', text: 'これでいい?' },
					{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAECAwQ=' } },
				],
			},
		}));
		assert.strictEqual(parsed.userText, true);
		assert.deepStrictEqual(parsed.messages, [{
			role: 'user', kind: 'text', text: 'これでいい?',
			imageData: [{ mediaType: 'image/png', base64: 'AAECAwQ=' }],
		}]);
	});

	test('keeps an image-only user message instead of dropping it', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'Zm9v' } }] },
		}));
		assert.deepStrictEqual(parsed.messages, [{
			role: 'user', kind: 'text', text: '', imageData: [{ mediaType: 'image/png', base64: 'Zm9v' }],
		}]);
	});

	test('ties a Codex view_image image back to the call instead of the user', () => {
		// Codex は読んだ画像を「関数の結果」ではなく直後の user メッセージへ書く。
		const messages = paradisParseCodexTranscriptLinesForTest([
			JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'view_image', arguments: '{"path":"/tmp/a.png"}', call_id: 'call_1' } }),
			JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_1', output: 'attached local image path' } }),
			JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAECAwQ=' }] } }),
		]);
		assert.deepStrictEqual(messages, [
			{ role: 'assistant', kind: 'tool_use', tool: 'view_image', text: '{"path":"/tmp/a.png"}', toolUseId: 'call_1' },
			{ role: 'tool', kind: 'tool_result', text: '[image]', toolUseId: 'call_1', imageData: [{ mediaType: 'image/png', base64: 'AAECAwQ=' }] },
		]);
	});

	test('keeps a Codex image the user pasted as their own message', () => {
		const messages = paradisParseCodexTranscriptLinesForTest([
			JSON.stringify({
				type: 'response_item', payload: {
					type: 'message', role: 'user', content: [
						{ type: 'input_text', text: '幅が変わっている' },
						{ type: 'input_image', image_url: 'data:image/png;base64,Zm9v' },
						// 外部URLの画像は実体を持たないので取り込まない
						{ type: 'input_image', image_url: 'https://example.com/a.png' },
					],
				},
			}),
		]);
		assert.deepStrictEqual(messages, [{
			role: 'user', kind: 'text', text: '幅が変わっている\n[image]\n[image]',
			imageData: [{ mediaType: 'image/png', base64: 'Zm9v' }],
		}]);
	});

	test('classifies a teammate report separately from user input', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: { content: 'Another Claude session sent a message:\n<teammate-message teammate_id="reviewer" summary="レビュー完了">問題はありません。</teammate-message>\nThis came from another Claude session.' },
		}));
		assert.strictEqual(parsed.userText, false);
		assert.deepStrictEqual(parsed.messages, [{
			role: 'assistant', kind: 'peer_message', text: '問題はありません。', peerName: 'reviewer', peerSummary: 'レビュー完了',
		}]);
	});

	test('hides teammate idle notifications', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: { content: 'Another Claude session sent a message:\n<teammate-message teammate_id="reviewer">{"type":"idle_notification","from":"reviewer"}</teammate-message>' },
		}));
		assert.strictEqual(parsed.userText, false);
		assert.deepStrictEqual(parsed.messages, []);
	});

	test('reads every teammate message in one line even when an idle notification comes first', () => {
		// 2.1.292 で、報告 1 + idle_notification 2 が 1 つの user 行にまとめて届いた。先頭が idle でも後ろの報告を落とさない
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({
			type: 'user',
			message: { content: 'Another Claude session sent a message:\n<teammate-message teammate_id="counter" color="blue">{"type":"idle_notification","from":"counter","idleReason":"available"}</teammate-message>\n<teammate-message teammate_id="planner" color="green" summary="計画の報告">1 行足します。</teammate-message>\n<teammate-message teammate_id="planner" color="green">{"type":"idle_notification","from":"planner"}</teammate-message>\n\nThis came from another Claude session.' },
		}));
		assert.deepStrictEqual({ userText: parsed.userText, messages: parsed.messages }, {
			userText: false,
			messages: [{ role: 'assistant', kind: 'peer_message', text: '1 行足します。', peerName: 'planner', peerSummary: '計画の報告' }],
		});
	});

	test('keeps ordinary Claude transcript user text unchanged', () => {
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({ type: 'user', message: { content: '通常の質問です' } }));
		assert.strictEqual(parsed.userText, true);
		assert.deepStrictEqual(parsed.messages, [{ role: 'user', kind: 'text', text: '通常の質問です' }]);
	});

	test('does not misclassify a user asking about teammate markup', () => {
		const text = '<teammate-message teammate_id="example">とは何ですか？';
		const parsed = paradisParseClaudeTranscriptLineForTest(JSON.stringify({ type: 'user', message: { content: text } }));
		assert.strictEqual(parsed.userText, true);
		assert.deepStrictEqual(parsed.messages, [{ role: 'user', kind: 'text', text }]);
	});

	test('matches a transcript question to the injected live question by exact content key', () => {
		const liveQuestions = new Map([['進めますか？\0はい\x01いいえ', ['live:1:0']]]);
		assert.deepStrictEqual({
			taken: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？', options: [{ label: 'はい' }, { label: 'いいえ' }] }),
			remaining: liveQuestions.size,
		}, { taken: 'live:1:0', remaining: 0 });
	});

	test('falls back to a text-only match when one side lost its options (e.g. Windows hook mangling)', () => {
		// ライブ注入側は選択肢つき、transcript 側は選択肢欠落 → 内容キー完全一致は外れるが
		// 質問文のみで曖昧さなく1件に絞れるため間引く（逆方向も同じ経路で一致する）
		const liveQuestions = new Map([['進めますか？\0はい\x01いいえ', ['live:1:0']]]);
		assert.deepStrictEqual({
			taken: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？' }),
			remaining: liveQuestions.size,
		}, { taken: 'live:1:0', remaining: 0 });
	});

	test('does not text-match when multiple live questions share the same text (ambiguous)', () => {
		const liveQuestions = new Map([
			['進めますか？\0はい\x01いいえ', ['live:1:0']],
			['進めますか？\0A\x01B', ['live:1:1']],
		]);
		assert.deepStrictEqual({
			taken: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？' }),
			remaining: liveQuestions.size,
		}, { taken: undefined, remaining: 2 });
	});

	test('does not text-match a different question text or a partial prefix', () => {
		const liveQuestions = new Map([['進めますか？（詳細版）\0はい', ['live:1:0']]]);
		assert.deepStrictEqual({
			differentText: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '止めますか？' }),
			prefixText: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？' }),
			remaining: liveQuestions.size,
		}, { differentText: undefined, prefixText: undefined, remaining: 1 });
	});

	test('skips a live injection when the transcript already shows the same unanswered question', () => {
		// transcript が先着（選択肢つき）、hook 遅延側は選択肢欠落 → 質問文一致で重複注入を抑止。
		// 回答済みの同文質問しか無い場合は抑止しない（新しい質問として注入される）
		const messages = [
			{ kind: 'question' as const, text: '進めますか？', options: [{ label: 'はい' }, { label: 'いいえ' }], toolUseId: 'tool-1' },
		];
		assert.deepStrictEqual({
			pending: paradisHasPendingDuplicateQuestion(messages, new Set(['tool-1']), { text: '進めますか？' }),
			answered: paradisHasPendingDuplicateQuestion(messages, new Set(), { text: '進めますか？' }),
			differentText: paradisHasPendingDuplicateQuestion(messages, new Set(['tool-1']), { text: '止めますか？' }),
		}, { pending: true, answered: false, differentText: false });
	});

	test('never text-matches when both sides carry different non-empty options (distinct questions)', () => {
		// 同文でも両側に選択肢が付いていて食い違う場合は別質問。誤 dedup で実在質問を隠したり、
		// 回答を別質問へ誤紐付けしたりしない
		const liveQuestions = new Map([['進めますか？\0A\x01B', ['live:1:0']]]);
		const messages = [
			{ kind: 'question' as const, text: '進めますか？', options: [{ label: 'A' }, { label: 'B' }], toolUseId: 'tool-1' },
		];
		assert.deepStrictEqual({
			taken: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？', options: [{ label: 'C' }, { label: 'D' }] }),
			remaining: liveQuestions.size,
			suppressed: paradisHasPendingDuplicateQuestion(messages, new Set(['tool-1']), { text: '進めますか？', options: [{ label: 'C' }, { label: 'D' }] }),
		}, { taken: undefined, remaining: 1, suppressed: false });
	});

	test('text-matches in the reverse direction: existing question lost its options, incoming has them', () => {
		const liveQuestions = new Map([['進めますか？\0', ['live:1:0']]]);
		const messages = [
			{ kind: 'question' as const, text: '進めますか？', toolUseId: 'tool-1' },
		];
		assert.deepStrictEqual({
			taken: paradisTakeLiveQuestionSyntheticId(liveQuestions, { text: '進めますか？', options: [{ label: 'はい' }, { label: 'いいえ' }] }),
			suppressed: paradisHasPendingDuplicateQuestion(messages, new Set(['tool-1']), { text: '進めますか？', options: [{ label: 'はい' }, { label: 'いいえ' }] }),
		}, { taken: 'live:1:0', suppressed: true });
	});

	test('prefers the exact content-key match and shifts synthetic ids one at a time', () => {
		const liveQuestions = new Map([
			['進めますか？\0はい\x01いいえ', ['live:1:0', 'live:1:1']],
			['進めますか？\0', ['live:1:9']],
		]);
		const withOptions = { text: '進めますか？', options: [{ label: 'はい' }, { label: 'いいえ' }] };
		assert.deepStrictEqual({
			first: paradisTakeLiveQuestionSyntheticId(liveQuestions, withOptions),
			sizeAfterFirst: liveQuestions.size,
			second: paradisTakeLiveQuestionSyntheticId(liveQuestions, withOptions),
			sizeAfterSecond: liveQuestions.size,
		}, { first: 'live:1:0', sizeAfterFirst: 2, second: 'live:1:1', sizeAfterSecond: 1 });
	});

	test('ignores non-question messages and questions without a toolUseId in the pending scan', () => {
		const messages = [
			{ kind: 'text' as const, text: '進めますか？' },
			{ kind: 'question' as const, text: '進めますか？' },
		];
		assert.strictEqual(paradisHasPendingDuplicateQuestion(messages, new Set(['tool-1']), { text: '進めますか？' }), false);
	});

	// 承認と質問の優先順位は過去に両方向のバグを出しているので、境界を固定しておく。
	suite('current interaction priority', () => {
		const approval = { kind: 'approval' as const, id: 'approval:1:0', title: '操作の許可' };
		const question = { role: 'assistant' as const, kind: 'question' as const, text: '進めますか？', ts: 0, rev: 1, toolUseId: 'live:1:0' };
		const answered = { role: 'assistant' as const, kind: 'question' as const, text: '古い質問', ts: 0, rev: 0, toolUseId: 'live:1:9' };

		test('prefers an unanswered question over a stale approval that never got cleared', () => {
			assert.deepStrictEqual(
				paradisPickCurrentInteraction([answered, question], new Set(['live:1:0']), approval),
				{ kind: 'question', id: 'live:1:0' },
			);
		});

		test('falls back to the approval once every question has been answered', () => {
			assert.deepStrictEqual(
				paradisPickCurrentInteraction([answered, question], new Set(), approval),
				approval,
			);
		});

		test('groups multi-question batches under their shared group id', () => {
			const grouped = { ...question, questionGroup: 'liveg:1:0' };
			assert.deepStrictEqual(
				paradisPickCurrentInteraction([grouped], new Set(['live:1:0']), undefined),
				{ kind: 'question', id: 'liveg:1:0' },
			);
		});

		test('returns null when neither a pending question nor an approval exists', () => {
			assert.strictEqual(paradisPickCurrentInteraction([answered], new Set(), undefined), null);
		});
	});

	// ターン終了直後に折り返してくる hook で live 状態を作り直すと、それを消すイベントが
	// 二度と来ない（モバイルの「応答を生成中」が伸び続ける症状）。
	suite('late hooks after a turn ended', () => {
		test('drops live updates that arrive just after the turn ended', () => {
			assert.deepStrictEqual({
				messageDisplay: paradisIsLateHookAfterTurnEnd('MessageDisplay', 1_000_500, 1_000_000),
				postToolUse: paradisIsLateHookAfterTurnEnd('PostToolUse', 1_002_999, 1_000_000),
				permissionRequest: paradisIsLateHookAfterTurnEnd('PermissionRequest', 1_000_000, 1_000_000),
			}, { messageDisplay: true, postToolUse: true, permissionRequest: true });
		});

		test('keeps updates once the window has passed or no turn has ended', () => {
			assert.deepStrictEqual({
				afterWindow: paradisIsLateHookAfterTurnEnd('MessageDisplay', 1_003_001, 1_000_000),
				noTurnEnd: paradisIsLateHookAfterTurnEnd('MessageDisplay', 1_000_500, undefined),
			}, { afterWindow: false, noTurnEnd: false });
		});

		test('never drops turn boundaries themselves', () => {
			assert.deepStrictEqual({
				userPromptSubmit: paradisIsLateHookAfterTurnEnd('UserPromptSubmit', 1_000_500, 1_000_000),
				stop: paradisIsLateHookAfterTurnEnd('Stop', 1_000_500, 1_000_000),
				sessionEnd: paradisIsLateHookAfterTurnEnd('SessionEnd', 1_000_500, 1_000_000),
			}, { userPromptSubmit: false, stop: false, sessionEnd: false });
		});

		suite('質問が描かれたことを画面で確かめるための目印', () => {
			test('先頭の選択肢ラベルから、折り返しに巻き込まれない一片を取る', () => {
				// 目印にフッタの英語表記を使うと、TUI の文言が変わったときに黙って壊れる。
				// 質問自身のラベルなら、その質問が出ていることを直接示せる。
				assert.deepStrictEqual({
					plain: paradisQuestionReadyMarker({ options: [{ label: 'Alpha', description: '' }] }),
					// 空白は落として詰める。空白の手前で切ると `"✓ Yes"` のような
					// 1文字トークンで目印が作れなくなり、残すと折り返しの改行で照合が外れる。
					spaced: paradisQuestionReadyMarker({ options: [{ label: 'Use the cached build', description: '' }] }),
					symbolPrefixed: paradisQuestionReadyMarker({ options: [{ label: '✓ Yes', description: '' }] }),
					japanese: paradisQuestionReadyMarker({ options: [{ label: 'キャッシュを使う', description: '' }] }),
					long: paradisQuestionReadyMarker({ options: [{ label: 'ABCDEFGHIJKLMNOPQRST', description: '' }] }),
					// 目印を作れないものは undefined。呼び出し側は待たずに従来どおり流す。
					tooShort: paradisQuestionReadyMarker({ options: [{ label: 'A', description: '' }] }),
					noOptions: paradisQuestionReadyMarker({ options: [] }),
					missing: paradisQuestionReadyMarker(undefined),
				}, {
					plain: 'Alpha',
					spaced: 'Usethecached',
					symbolPrefixed: '✓Yes',
					japanese: 'キャッシュを使う',
					long: 'ABCDEFGHIJKL',
					tooShort: undefined,
					noOptions: undefined,
					missing: undefined,
				});
			});
		});
	});
	// SSH 先の会話の詳細（モバイルのトーク・PC のチャット表示）が、一覧の状態は正しいのに過去のまま固まる不具合の回帰テスト。
	// 写しの上限で写すのをやめていた（R1）、再開した大きな会話を先頭から写していた、新しい Codex の rollout の写しが
	// 先頭行まで届く前に短いターンの hook が全部来ると張り替えなかった（A1）、ペインが一瞬だけ対応表から外れると
	// 購読を黙って捨てていた（B1）。
	suite('SSH copy of a host conversation stays current', () => {
		function line(role: 'user' | 'assistant', id: string, text: string): string {
			return JSON.stringify({
				type: role, uuid: `u-${id}`, timestamp: new Date().toISOString(),
				message: role === 'user' ? { role, content: text } : { role, content: [{ type: 'text', text }] },
			}) + '\n';
		}

		interface ITailerAccess {
			readonly tailers: Map<string, { readonly messages: readonly { readonly text: string }[] }>;
		}

		const remotePath = '/home/alice/.claude/projects/-srv-app/long-session.jsonl';
		const encoder = new TextEncoder();

		async function withRemoteChat(maxBytes: number, windowBytes: number, callback: (h: { chat: ParadisMobileAgentChat; mirror: ParadisRemoteTranscriptMirrorStore; sent: Record<string, unknown>[]; tailers: ITailerAccess['tailers']; token: string }) => Promise<void>): Promise<void> {
			const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-stale-chat-')));
			const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService(), maxBytes, windowBytes);
			const sent: Record<string, unknown>[] = [];
			const chat = createParadisTestAgentChat(
				(_m, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))), () => { }, () => { }, new NullLogService(),
				async () => true, () => { }, undefined, mirror,
			);
			const token = 'pane-remote';
			try {
				chat.setEagerTailing(true);
				assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
				fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: 's', transcriptPath: remotePath, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', payload: { source: 'resume' }, at: Date.now() });
				const tailers = (chat as unknown as ITailerAccess).tailers;
				await waitFor(() => tailers.has(token), 'the pane was not followed', 8_000);
				await callback({ chat, mirror, sent, tailers, token });
			} finally {
				chat.dispose();
				mirror.dispose();
				await rm(userData, { recursive: true, force: true });
			}
		}

		test('keeps showing the latest talk after the copy reaches its size limit', async function () {
			this.timeout(10_000);
			const old = line('user', 'old1', '昔の依頼') + line('assistant', 'old2', '昔の返事');
			// 本番は 32MiB。ここでは「過去の分を写した直後に上限に届く」大きさにする
			await withRemoteChat(Buffer.byteLength(old) + 10, Buffer.byteLength(old), async ({ chat, mirror, sent, tailers, token }) => {
				chat.handleInbound('mobile-1', encoder.encode(JSON.stringify({ t: 'attach', id: 1, token })));
				assert.strictEqual(await mirror.begin('window-a', remotePath, 0), 0);
				await mirror.append('window-a', remotePath, encoder.encode(old), true);
				await waitFor(() => (tailers.get(token)?.messages.length ?? 0) >= 2, 'the old talk was not read', 8_000);
				await waitFor(() => sent.some(m => m.t === 'snapshot'), 'no snapshot', 8_000);
				sent.length = 0;
				// 接続先では会話が進む。写しは上限を超えるので、末尾の窓で作り直して続ける
				const appended = await mirror.append('window-a', remotePath, encoder.encode(line('user', 'new1', '今の依頼') + line('assistant', 'new2', '今の返事')));
				await waitFor(() => tailers.get(token)?.messages.at(-1)?.text === '今の返事', 'the latest talk never showed up', 8_000);
				// 作り直した写しを読み直し、モバイルへは全量を送り直す
				await waitFor(() => sent.some(m => m.t === 'snapshot'), 'the subscriber did not get the rewritten copy', 8_000);
				assert.deepStrictEqual({
					stillFollowing: appended > 0 && mirror.list('window-a').length === 1,
					latest: tailers.get(token)?.messages.map(m => m.text).slice(-2),
				}, { stillFollowing: true, latest: ['今の依頼', '今の返事'] });
			});
		});

		test('shows the latest talk of a large resumed conversation as soon as the copy starts', async function () {
			this.timeout(10_000);
			const lines = Array.from({ length: 200 }, (_, index) => line(index % 2 === 0 ? 'user' : 'assistant', `m${index}`, `発言${index}`));
			const host = lines.join('');
			await withRemoteChat(64 * 1024, 4 * 1024, async ({ chat, mirror, sent, tailers, token }) => {
				// 接続先の先頭から写さず、末尾の窓から写し始める
				const start = await mirror.begin('window-a', remotePath, Buffer.byteLength(host));
				const bytes = Buffer.from(host);
				await mirror.append('window-a', remotePath, bytes.subarray(start), true);
				await waitFor(() => tailers.get(token)?.messages.at(-1)?.text === '発言199', 'the latest talk did not show up', 8_000);
				const texts = tailers.get(token)?.messages.map(m => m.text) ?? [];
				// 「さらに前を読む」は写しの先頭で止まる。前の会話は PC のターミナルで見られると伝える
				chat.handleInbound('mobile-1', encoder.encode(JSON.stringify({ t: 'attach', id: 1, token })));
				await waitFor(() => sent.some(m => m.t === 'snapshot'), 'no snapshot', 8_000);
				const snapshot = sent.find(m => m.t === 'snapshot')!;
				const oldest = (snapshot.messages as { rev: number }[])[0].rev;
				chat.handleInbound('mobile-1', encoder.encode(JSON.stringify({ t: 'history', id: 1, token, requestId: 'h1', epoch: snapshot.epoch, beforeRev: oldest })));
				await waitFor(() => sent.some(m => m.t === 'history'), 'no history reply', 8_000);
				const history = sent.find(m => m.t === 'history')!;
				assert.deepStrictEqual({
					windowed: start > 0, skippedTheStart: !texts.includes('発言0'), latest: texts.at(-1), truncated: snapshot.truncated,
					history: { hasMore: history.hasMore, capped: history.capped, copyStart: history.copyStart },
				}, {
					windowed: true, skippedTheStart: true, latest: '発言199', truncated: true,
					history: { hasMore: false, capped: true, copyStart: true },
				});
			});
		});

		test('tells the subscriber when the copy cannot follow the host, and when it can again', async function () {
			this.timeout(10_000);
			await withRemoteChat(64 * 1024, 4 * 1024, async ({ chat, mirror, sent, token }) => {
				chat.handleInbound('mobile-1', encoder.encode(JSON.stringify({ t: 'attach', id: 1, token })));
				await mirror.begin('window-a', remotePath, 0);
				await mirror.append('window-a', remotePath, encoder.encode(line('user', 'a', '依頼')), true);
				await waitFor(() => sent.some(m => m.t === 'snapshot'), 'no snapshot', 8_000);
				sent.length = 0;
				mirror.reportReadFailure('window-a', remotePath, true);
				await waitFor(() => sent.some(m => (m.info as { transcriptStale?: true } | undefined)?.transcriptStale === true), 'the stale mark was not sent', 8_000);
				sent.length = 0;
				mirror.reportReadFailure('window-a', remotePath, false);
				await waitFor(() => sent.some(m => m.t === 'delta' && m.info !== undefined), 'the recovery was not sent', 8_000);
				assert.deepStrictEqual(sent.filter(m => m.info !== undefined).map(m => (m.info as { transcriptStale?: true }).transcriptStale ?? false), [false]);
			});
		});

		test('rebinds an SSH Codex pane to the new rollout once its copy has the first line, without waiting for the next turn', async function () {
			this.timeout(10_000);
			const userData = await realpath(await mkdtemp(join(tmpdir(), 'paradis-stale-a1-')));
			const mirror = new ParadisRemoteTranscriptMirrorStore(userData, new NullLogService());
			const chat = createParadisTestAgentChat(() => { }, () => { }, () => { }, new NullLogService(), async () => true, () => { }, undefined, mirror);
			const access = chat as unknown as { paneSessions: Map<string, { readonly transcriptPath: string }> };
			const token = 'pane-a1';
			const id1 = '11111111-1111-4111-8111-111111111111';
			const id2 = '22222222-2222-4222-8222-222222222222';
			const remote1 = `/home/alice/.codex/sessions/2026/11/11/rollout-2026-11-11T00-00-00-${id1}.jsonl`;
			const remote2 = `/home/alice/.codex/sessions/2026/11/11/rollout-2026-11-11T01-00-00-${id2}.jsonl`;
			const meta = (id: string) => JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/srv/app', source: 'cli', originator: 'codex_cli_rs' } }) + '\n';
			const hook = (event: string, path: string) => fireParadisAgentHookEvent({ token, event, sessionId: path === remote1 ? id1 : id2, transcriptPath: path, cwd: '/srv/app', remoteHostId: 'ssh-remote-server', agentKind: 'codex', at: Date.now() });
			const current = () => access.paneSessions.get(token)?.transcriptPath ?? '';
			try {
				chat.setEagerTailing(true);
				assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
				hook('UserPromptSubmit', remote1);
				await waitFor(() => current().endsWith(`${id1}.jsonl`), 'the first rollout was not bound', 8_000);
				await mirror.begin('window-a', remote1);
				await mirror.append('window-a', remote1, encoder.encode(meta(id1)));
				// /new などで新しい rollout。担当ウィンドウが写し始める（最大 2 秒周期）より先に、短いターンの hook が全部届く
				hook('SessionStart', remote2);
				hook('UserPromptSubmit', remote2);
				hook('Stop', remote2);
				await new Promise(resolve => setTimeout(resolve, 300));
				const afterTurn = current();
				// 写しに先頭行が届いたら、次のターンの hook を待たずに張り替える
				await mirror.begin('window-a', remote2);
				await mirror.append('window-a', remote2, encoder.encode(meta(id2)));
				await waitFor(() => current().endsWith(`${id2}.jsonl`), 'the pane stayed on the previous rollout', 8_000);
				assert.deepStrictEqual({ keptWhileUnknown: afterTurn.endsWith(`${id1}.jsonl`) }, { keptWhileUnknown: true });
			} finally {
				chat.dispose();
				mirror.dispose();
				await rm(userData, { recursive: true, force: true });
			}
		});

		async function withLocal(callback: (h: { chat: ParadisMobileAgentChat; sent: Record<string, unknown>[]; transcript: string; token: string; inbound: (m: Record<string, unknown>) => void }) => Promise<void>): Promise<void> {
			const home = await realpath(await mkdtemp(join(tmpdir(), 'paradis-stale-home-')));
			const previous = process.env['CLAUDE_CONFIG_DIR'];
			process.env['CLAUDE_CONFIG_DIR'] = home;
			await mkdir(join(home, 'projects', 'p'), { recursive: true });
			const transcript = join(home, 'projects', 'p', 'session.jsonl');
			await writeFile(transcript, line('user', 'a', '最初の依頼'));
			const sent: Record<string, unknown>[] = [];
			const chat = createParadisTestAgentChat((_m, payload) => sent.push(JSON.parse(new TextDecoder().decode(payload))), () => { }, () => { }, new NullLogService(), async () => true);
			const token = 'pane-b1';
			try {
				chat.setEagerTailing(true);
				await callback({ chat, sent, transcript, token, inbound: m => chat.handleInbound('mobile-1', encoder.encode(JSON.stringify(m))) });
			} finally {
				chat.dispose();
				if (previous === undefined) {
					delete process.env['CLAUDE_CONFIG_DIR'];
				} else {
					process.env['CLAUDE_CONFIG_DIR'] = previous;
				}
				await rm(home, { recursive: true, force: true });
			}
		}

		for (const gap of [false, true]) {
			test(`keeps sending deltas after a pane sync ${gap ? 'with' : 'without'} a momentary gap`, async function () {
				this.timeout(10_000);
				await withLocal(async ({ chat, sent, transcript, token, inbound }) => {
					assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 1, [{ terminalId: 1, token }]), true);
					fireParadisAgentHookEvent({ token, event: 'SessionStart', sessionId: 's', transcriptPath: transcript, cwd: '/w', at: Date.now() });
					inbound({ t: 'attach', id: 1, token });
					await waitFor(() => sent.some(m => m.t === 'snapshot'), 'no snapshot', 8_000);
					if (gap) {
						// 同じウィンドウ・同じ世代のまま、そのペインが一瞬だけ対応表から外れる（モバイルの宛先は変わらない）。
						// 戻ったら購読をやり直し、作り直した会話の全量を送り直す
						sent.length = 0;
						assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 2, []), true);
						assert.strictEqual(chat.syncPanes(1, 'window-session', 1, 3, [{ terminalId: 1, token }]), true);
						await waitFor(() => sent.some(m => m.t === 'snapshot'), 'the subscriber was dropped without a new snapshot', 8_000);
					}
					sent.length = 0;
					await appendFile(transcript, line('assistant', 'b', '新しい返事'));
					await waitFor(() => sent.some(m => m.t === 'delta' && (m.messages as unknown[] | undefined)?.length), 'no delta after the pane sync', 8_000);
					const texts = sent.flatMap(m => (m.messages as { text: string }[] | undefined ?? []).map(x => `${m.t}:${x.text}`));
					assert.deepStrictEqual(texts, ['delta:新しい返事']);
				});
			});
		}
	});
});
