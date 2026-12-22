/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event as BaseEvent } from '../../../../../base/common/event.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ISharedProcessService } from '../../../../../platform/ipc/electron-browser/services.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { ITerminalEditorService, ITerminalInstance, ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { IRemoteAgentService } from '../../../../../workbench/services/remote/common/remoteAgentService.js';
import { IParadisTerminalScopeService, IParadisWorkspaceSwitchService, IParadisWorktreeService } from '../../../workspaceSwitch/common/paradisWorkspaceSwitch.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IParadisDialogService } from '../../../confirmDialog/browser/paradisDialogService.js';
import { IParadisPaneTokenService } from '../../../agentBrowser/browser/paradisPaneTokenService.js';
import { paradisResumeAgentInWorkspace } from '../../../workspaceSwitch/electron-browser/paradisWorktreeHeadlessCreate.js';
import { IParadisSessionResumeDialogOptions, ParadisSessionResumeDialog, paradisOpenSessionResumeDialog } from '../../electron-browser/paradisSessionResumeDialog.js';
import { ParadisSessionResumeMultiSelect } from '../../electron-browser/paradisSessionResumeMultiSelect.js';
import { ParadisSessionResumeOpenSessions } from '../../electron-browser/paradisSessionResumeOpenSessions.js';
import { ParadisSessionResumeRowMenu } from '../../electron-browser/paradisSessionResumeRowMenu.js';
import { ParadisSessionIndexController } from '../../../agentActivity/electron-browser/paradisSessionIndexController.js';
import { IParadisSessionIndexSearchResult } from '../../../agentActivity/common/paradisSessionIndex.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IParadisResumeListRequestWithUri, ParadisSessionResumeClient } from '../../electron-browser/paradisSessionResumeClient.js';
import { paradisForgetResumeList, paradisRememberResumeList } from '../../electron-browser/paradisSessionResumeLastList.js';
import { IParadisResumePreview, IParadisResumeSearchResult, IParadisResumeSession } from '../../common/paradisSessionResume.js';
import { paradisSessionResumeEditorActionOptions, paradisResumeSessionFromEditor } from '../../electron-browser/paradisSessionResumeOrchestration.js';

/** 自動更新は750ms遅延で走るので、それを跨いで待つ。 */
const AUTOMATIC_REFRESH_WAIT_MS = 800;

suite('ParadisSessionResumeDialog', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// 最後に取れた一覧は窓の中で使い回すので、テストの間で持ち越さない
	setup(() => paradisForgetResumeList());
	teardown(() => paradisForgetResumeList());

	const target = {
		rootUri: URI.file('/repo-worktrees/feature'),
		stateKey: 'worktree:feature',
		agent: 'claude' as const,
		sessionId: 'session-123',
	};

	test('lists OpenCode separately and hides unsupported permission bypass actions', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [{ ...testSession('ses_saved', 'Saved OpenCode', 'opencode'), cli: '/opt/example/bin/example-cli', cliLabel: 'Example CLI' }];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const filter = fixture.root.querySelector<HTMLButtonElement>('button[data-agent-filter="opencode"]')!;
			filter.click();
			await flushMicrotasks();
			assert.strictEqual(fixture.root.querySelector('.detail-meta')?.textContent?.includes('OpenCode (Example CLI)'), true);
			assert.strictEqual(fixture.root.querySelector<HTMLButtonElement>('button.danger')?.hidden, true);
			assert.strictEqual(fixture.root.querySelector('.row-title')?.textContent, 'Saved OpenCode');
		} finally { fixture.dispose(); }
	});

	test('tells the flag of the permission bypass only through its tooltip and its accessible description', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('claude-one', 'Claude session'), testSession('codex-one', 'Codex session', 'codex')];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const read = async (agent: 'claude' | 'codex') => {
				fixture.root.querySelector<HTMLButtonElement>(`button[data-agent-filter="${agent}"]`)!.click();
				await flushMicrotasks();
				const button = fixture.root.querySelector<HTMLButtonElement>('button.danger')!;
				return { title: button.title, describedBy: button.getAttribute('aria-describedby'), description: button.getAttribute('aria-description'), flagNotes: fixture.root.querySelectorAll('.paradis-session-resume-dangerous-flag').length };
			};
			assert.deepStrictEqual({ claude: await read('claude'), codex: await read('codex') }, {
				claude: { title: '', describedBy: null, description: '--dangerously-skip-permissionsを付け、承認とサンドボックスを省略して再開します', flagNotes: 0 },
				codex: { title: '', describedBy: null, description: '--dangerously-bypass-approvals-and-sandboxを付け、承認とサンドボックスを省略して再開します', flagNotes: 0 },
			});
		} finally { fixture.dispose(); }
	});

	test('shows the last model of each session in its row and in the details, and says it is unknown only in the details', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [
			{ ...testSession('no-model', 'Without model'), updatedAt: 3 },
			{ ...testSession('claude-model', 'Claude model'), model: 'claude-fable-5-1', updatedAt: 2 },
			{ ...testSession('codex-model', 'Codex model', 'codex'), model: 'gpt-6.1-sol', effort: 'high', updatedAt: 1 },
		];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const rowModels = [...fixture.root.querySelectorAll('.row-meta')].map(meta => meta.querySelector('.model')?.textContent);
			const detailModel = fixture.root.querySelector('.detail-meta .model')?.textContent;
			assert.deepStrictEqual({ rowModels, detailModel }, {
				rowModels: [undefined, 'Fable 5.1', 'gpt-6.1-sol · high'],
				detailModel: 'モデル不明',
			});
		} finally { fixture.dispose(); }
	});

	test('starts the initial load while being constructed', async () => {
		const list = new DeferredPromise<readonly IParadisResumeSession[]>();
		const client = new TestResumeClient();
		client.listResult = () => list.p;
		const fixture = createRefreshFixture(client);
		try {
			await flushMicrotasks();
			assert.strictEqual(client.listRequests.length, 1);

			list.complete([testSession('one', 'First session')]);
			await fixture.load();
			assert.strictEqual(fixture.root.textContent?.includes('First session'), true);
		} finally {
			fixture.dispose();
		}
	});

	test('refreshes for each workspace event while the dialog is open', async () => {
		for (const eventName of ['scope', 'repository', 'worktree'] as const) {
			const client = new TestResumeClient();
			const fixture = createRefreshFixture(client);
			try {
				await fixture.load();
				assert.strictEqual(client.listRequests.length, 1, eventName);

				fixture.fire(eventName);
				await timeout(AUTOMATIC_REFRESH_WAIT_MS);
				assert.strictEqual(client.listRequests.length, 2, eventName);
			} finally {
				fixture.dispose();
			}
		}
	});

	test('stops refreshing and removes the backdrop once closed', async () => {
		const client = new TestResumeClient();
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			fixture.dialog.close();
			assert.strictEqual(fixture.root.querySelector('.paradis-session-resume-backdrop'), null);

			fixture.fire('scope');
			await timeout(AUTOMATIC_REFRESH_WAIT_MS);
			assert.strictEqual(client.listRequests.length, 1);
		} finally {
			fixture.dispose();
		}
	});

	test('opens a single dialog even when requested twice', async () => {
		const client = new TestResumeClient();
		const stubs = createDialogStubs(client);
		try {
			paradisOpenSessionResumeDialog(stubs.instantiationService);
			paradisOpenSessionResumeDialog(stubs.instantiationService);
			await flushMicrotasks();

			assert.strictEqual(stubs.root.querySelectorAll('.paradis-session-resume-backdrop').length, 1);
			assert.strictEqual(stubs.dialogs.length, 1);
		} finally {
			stubs.dispose();
		}
	});

	test('opens on the session chosen in the palette, and an open dialog moves to the next one with its filters cleared', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session', 'codex'), testSession('three', 'Third session')];
		const stubs = createDialogStubs(client);
		const selectedTitle = () => stubs.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent;
		try {
			paradisOpenSessionResumeDialog(stubs.instantiationService, { select: { agent: 'codex', id: 'two' } });
			await timeout(1);
			await flushMicrotasks();
			const opened = selectedTitle();
			// Claude だけに絞ってから、別の会話（Codex）を指定して開き直す
			stubs.root.querySelector<HTMLButtonElement>('button[data-agent-filter="claude"]')!.click();
			paradisOpenSessionResumeDialog(stubs.instantiationService, { select: { agent: 'claude', id: 'three' } });
			const reopened = selectedTitle();
			paradisOpenSessionResumeDialog(stubs.instantiationService, { select: { agent: 'codex', id: 'two' } });
			assert.deepStrictEqual({
				opened,
				reopened,
				hiddenByFilter: selectedTitle(),
				agentFilter: stubs.root.querySelector('button[data-agent-filter="all"]')?.getAttribute('aria-pressed'),
				dialogs: stubs.dialogs.length,
			}, {
				opened: 'Second session',
				reopened: 'Third session',
				hiddenByFilter: 'Second session',
				agentFilter: 'true',
				dialogs: 1,
			});
		} finally {
			stubs.dispose();
		}
	});

	test('does not wipe what was typed while the list was loading to show the chosen session', async () => {
		const client = new TestResumeClient();
		const list = new DeferredPromise<readonly IParadisResumeSession[]>();
		client.listResult = () => list.p;
		const stubs = createDialogStubs(client);
		try {
			paradisOpenSessionResumeDialog(stubs.instantiationService, { select: { agent: 'codex', id: 'two', catalogId: 'catalog-two' } });
			const search = stubs.root.querySelector<HTMLInputElement>('input[type="search"]')!;
			search.value = 'first';
			search.dispatchEvent(new Event('input'));
			await list.complete([testSession('one', 'First session'), testSession('two', 'Second session', 'codex')]);
			await timeout(1);
			await flushMicrotasks();
			assert.deepStrictEqual({ query: search.value, selected: stubs.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent }, { query: 'first', selected: 'First session' });
		} finally {
			stubs.dispose();
		}
	});

	test('matches each term in the session info or the indexed body, and scans only the sessions the index does not cover', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session'), testSession('three', 'Needle in the title')];
		client.searchResult = async () => [{ catalogId: 'catalog-two', matchCount: 1, snippet: 'needle from the scan', source: 'conversation' }];
		// 「workspace」はセッション情報（スペース名）に、「needle」は one の本文にだけある。語ごとに見るので one も一致する。
		const fixture = createRefreshFixture(client, async () => ({
			terms: ['workspace', 'needle'],
			uncovered: ['catalog-two'],
			matches: [{ catalogId: 'catalog-one', terms: [1], matchCount: 2, snippet: 'needle from the index' }],
		}));
		try {
			await fixture.load();
			const search = fixture.root.querySelector<HTMLInputElement>('input[type="search"]')!;
			search.value = 'workspace needle';
			search.dispatchEvent(new Event('input'));
			await timeout(300);
			await flushMicrotasks();
			const rows = [...fixture.root.querySelectorAll('.paradis-session-resume-row .row-title')].map(row => row.textContent);
			assert.deepStrictEqual({ scanned: client.searchRequests, rows: rows.sort() }, {
				scanned: [['catalog-two']],
				rows: ['First session', 'Needle in the title', 'Second session'],
			});
		} finally {
			fixture.dispose();
		}
	});

	test('clears the search box on Escape before closing the dialog', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session')];
		const fixture = createRefreshFixture(client);
		// Escape はウィンドウで受けるので、根を文書に入れる
		document.body.appendChild(fixture.root);
		try {
			await fixture.load();
			const search = fixture.root.querySelector<HTMLInputElement>('input[type="search"]')!;
			search.value = 'first';
			search.dispatchEvent(new Event('input'));

			pressEscape(search);
			assert.deepStrictEqual([search.value, fixture.root.querySelector('.paradis-session-resume-backdrop') !== null], ['', true]);

			pressEscape(search);
			assert.strictEqual(fixture.root.querySelector('.paradis-session-resume-backdrop'), null);
		} finally {
			fixture.root.remove();
			fixture.dispose();
		}
	});

	test('returns the focus to where it was before opening once closed', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session')];
		const stubs = createDialogStubs(client);
		const outside = document.createElement('button');
		document.body.append(outside, stubs.root);
		try {
			outside.focus();
			const dialog = stubs.createDialog();
			await timeout(1);
			await flushMicrotasks();
			const insideWhileOpen = stubs.root.contains(document.activeElement);
			dialog.close();
			assert.deepStrictEqual({ insideWhileOpen, restored: document.activeElement === outside }, { insideWhileOpen: true, restored: true });
		} finally {
			outside.remove();
			stubs.root.remove();
			stubs.dispose();
		}
	});

	test('keeps the focus on the row moved to with the arrow keys after its conversation loads', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session')];
		const fixture = createRefreshFixture(client);
		document.body.appendChild(fixture.root);
		try {
			await fixture.load();
			// 行を選ぶと、狭い幅（1 カラム）では一覧が隠れる（detail-open）。一覧と会話が並ぶ幅にする
			const modal = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-modal')!;
			modal.style.maxWidth = 'none';
			modal.style.width = '1200px';
			// 最初の会話は読み込みで選ばれている
			const selected = fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-row.selected')!;
			selected.focus();
			const focusedFirst = document.activeElement === selected;
			selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
			await timeout(1);
			await flushMicrotasks();
			const focused = document.activeElement as HTMLElement | null;
			assert.deepStrictEqual({ focusedFirst, catalogId: focused?.dataset.catalogId, connected: focused?.isConnected }, { focusedFirst: true, catalogId: 'catalog-two', connected: true });
		} finally {
			fixture.root.remove();
			fixture.dispose();
		}
	});

	// 一覧は listbox、行は option。Tab は選んでいる行にだけ止まり、行末の「…」は読み上げから外して Shift+F10 で開く
	test('reads the list as a listbox with one tab stop on the selected row', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session')];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const rows = () => [...fixture.root.querySelectorAll<HTMLElement>('.paradis-session-resume-row')].map(row => ({
				title: row.querySelector('.row-title')?.textContent,
				role: row.getAttribute('role'),
				selected: row.getAttribute('aria-selected'),
				tabIndex: row.tabIndex,
				popup: row.getAttribute('aria-haspopup'),
				moreHidden: row.querySelector('.row-more')?.getAttribute('aria-hidden'),
			}));
			const before = rows();
			// 選んでいない行で Enter を押すと選ぶ（行はボタンではないので、キーの動きを自分で付けている）
			fixture.root.querySelectorAll<HTMLElement>('.paradis-session-resume-row')[1]
				.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
			await flushMicrotasks();
			assert.deepStrictEqual({ listRole: fixture.root.querySelector('.paradis-session-resume-list')?.getAttribute('role'), before, after: rows().map(row => ({ title: row.title, selected: row.selected, tabIndex: row.tabIndex })) }, {
				listRole: 'listbox',
				before: [
					{ title: 'First session', role: 'option', selected: 'true', tabIndex: 0, popup: 'menu', moreHidden: 'true' },
					{ title: 'Second session', role: 'option', selected: 'false', tabIndex: -1, popup: 'menu', moreHidden: 'true' },
				],
				after: [
					{ title: 'First session', selected: 'false', tabIndex: -1 },
					{ title: 'Second session', selected: 'true', tabIndex: 0 },
				],
			});
		} finally {
			fixture.dispose();
		}
	});

	test('keeps a group of another space open after choosing a row in it or in another group', async () => {
		const client = new TestResumeClient();
		const other = (id: string, title: string) => ({ ...testSession(id, title), spaceStateKey: 'other', spaceName: 'Other', currentSpace: false });
		client.listResult = async () => [testSession('one', 'First session'), other('two', 'Second session'), other('three', 'Third session')];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const otherGroup = () => [...fixture.root.querySelectorAll<HTMLDetailsElement>('details.paradis-session-resume-group')]
				.find(details => details.querySelector('.group-title')?.textContent === 'Other')!;
			const row = (title: string) => [...fixture.root.querySelectorAll<HTMLButtonElement>('.paradis-session-resume-row')]
				.find(candidate => candidate.querySelector('.row-title')?.textContent === title)!;
			const closedAtFirst = !otherGroup().open;
			otherGroup().open = true;
			await timeout(1);
			row('Second session').click();
			await flushMicrotasks();
			const openAfterChoosingInside = otherGroup().open;
			row('First session').click();
			await timeout(1);
			await flushMicrotasks();
			assert.deepStrictEqual({ closedAtFirst, openAfterChoosingInside, openAfterChoosingOutside: otherGroup().open }, {
				closedAtFirst: true,
				openAfterChoosingInside: true,
				openAfterChoosingOutside: true,
			});
		} finally {
			fixture.dispose();
		}
	});

	// グループの開閉は Tab で止めず、↑↓ で見出しへ進み ←/→ で開け閉めする（閉じた他のスペースにもキーボードだけで入れる）
	test('opens and closes a group with the arrow keys without a tab stop on its header', async () => {
		const client = new TestResumeClient();
		const other = (id: string, title: string) => ({ ...testSession(id, title), spaceStateKey: 'other', spaceName: 'Other', currentSpace: false });
		client.listResult = async () => [testSession('one', 'First session'), other('two', 'Second session')];
		const fixture = createRefreshFixture(client);
		document.body.appendChild(fixture.root);
		try {
			await fixture.load();
			const modal = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-modal')!;
			modal.style.maxWidth = 'none';
			modal.style.width = '1200px';
			// 行を選ぶと一覧が作り直されるので、グループは毎回探し直す
			const otherOpen = () => [...fixture.root.querySelectorAll<HTMLDetailsElement>('details.paradis-session-resume-group')]
				.find(details => details.querySelector('.group-title')?.textContent === 'Other')!.open;
			const press = (key: 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', keyCode: number) => (document.activeElement as HTMLElement)
				.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true }));
			const focused = () => {
				const active = document.activeElement as HTMLElement | null;
				return active?.tagName === 'SUMMARY' ? `summary:${active.querySelector('.group-title')?.textContent}` : active?.querySelector('.row-title')?.textContent;
			};
			const summaryTabIndexes = [...fixture.root.querySelectorAll<HTMLElement>('details.paradis-session-resume-group > summary')].map(summary => summary.tabIndex);
			fixture.root.querySelector<HTMLElement>('.paradis-session-resume-row.selected')!.focus();
			press('ArrowDown', 40);
			const afterDown = { focused: focused(), open: otherOpen() };
			press('ArrowRight', 39);
			const afterOpen = { focused: focused(), open: otherOpen() };
			press('ArrowRight', 39);
			await timeout(1);
			await flushMicrotasks();
			const afterEnter = { focused: focused(), selected: fixture.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent };
			press('ArrowLeft', 37);
			assert.deepStrictEqual({ summaryTabIndexes, headingHidden: fixture.root.querySelector('.paradis-session-resume-superheading')?.getAttribute('aria-hidden'), afterDown, afterOpen, afterEnter, afterClose: { focused: focused(), open: otherOpen() } }, {
				summaryTabIndexes: [-1, -1],
				headingHidden: 'true',
				afterDown: { focused: 'summary:Other', open: false },
				afterOpen: { focused: 'summary:Other', open: true },
				afterEnter: { focused: 'Second session', selected: 'Second session' },
				afterClose: { focused: 'summary:Other', open: false },
			});
		} finally {
			fixture.root.remove();
			fixture.dispose();
		}
	});

	test('shows the detail back button only in the one-column container', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session')];
		const fixture = createRefreshFixture(client);
		const stylesheet = document.createElement('link');
		stylesheet.rel = 'stylesheet';
		stylesheet.href = new URL('../../electron-browser/media/paradisSessionResume.css', import.meta.url).href;
		const stylesheetLoaded = new Promise<void>((resolve, reject) => {
			stylesheet.addEventListener('load', () => resolve(), { once: true });
			stylesheet.addEventListener('error', () => reject(new Error('Failed to load session resume stylesheet')), { once: true });
		});
		document.head.appendChild(stylesheet);
		document.body.appendChild(fixture.root);
		try {
			await stylesheetLoaded;
			await fixture.load();
			fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-row')!.click();
			await flushMicrotasks();
			const modal = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-modal')!;
			const backButton = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-detail-back')!;
			const view = fixture.root.ownerDocument.defaultView!;
			modal.style.maxWidth = 'none';

			modal.style.width = '599px';
			await new Promise<void>(resolve => view.requestAnimationFrame(() => resolve()));
			const narrowDisplay = view.getComputedStyle(backButton).display;

			modal.style.width = '600px';
			await new Promise<void>(resolve => view.requestAnimationFrame(() => resolve()));
			const wideDisplay = view.getComputedStyle(backButton).display;

			assert.deepStrictEqual({ narrowDisplay, wideDisplay }, {
				narrowDisplay: 'inline-flex',
				wideDisplay: 'none',
			});
		} finally {
			fixture.root.remove();
			stylesheet.remove();
			fixture.dispose();
		}
	});

	test('uses the latest archived state for immediate checkbox and button refreshes', async () => {
		const client = new TestResumeClient();
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			fixture.root.querySelector<HTMLElement>('.paradis-session-resume-check .monaco-checkbox')!.click();
			await timeout(1);
			assert.strictEqual(client.listRequests.length, 2);
			assert.strictEqual(client.listRequests[1].includeArchived, true);

			fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-refresh')!.click();
			await timeout(1);
			assert.strictEqual(client.listRequests.length, 3);
			assert.strictEqual(client.listRequests[2].includeArchived, true);
		} finally {
			fixture.dispose();
		}
	});

	test('retains sessions and performs one follow-up after a failed refresh with a newer invalidation', async () => {
		const session = testSession('one', 'First session');
		const client = new TestResumeClient();
		client.listResult = async () => [session];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const failedList = new DeferredPromise<readonly IParadisResumeSession[]>();
			client.listResult = () => failedList.p;
			fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-refresh')!.click();
			await flushMicrotasks();
			fixture.fire('scope');
			failedList.error(new Error('list failed'));
			client.listResult = async () => [session];
			await timeout(1);
			await flushMicrotasks();

			assert.strictEqual(fixture.notifications.errors, 1);
			assert.strictEqual(fixture.root.textContent?.includes('First session'), true);
			assert.strictEqual(fixture.root.querySelector('.paradis-session-resume-refresh')?.classList.contains('loading'), false);
			assert.strictEqual(client.listRequests.length, 3);
		} finally {
			fixture.dispose();
		}
	});

	test('preserves selection, query, and filter across an invalidation refresh', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session', 'codex')];
		client.searchResult = async () => [{ catalogId: 'catalog-two', matchCount: 1, snippet: '', source: 'metadata' }];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			fixture.root.querySelectorAll<HTMLButtonElement>('.paradis-session-resume-row')[1].click();
			const search = fixture.root.querySelector<HTMLInputElement>('input[type="search"]')!;
			search.value = 'second';
			search.dispatchEvent(new Event('input'));
			const codexFilter = fixture.root.querySelector<HTMLButtonElement>('button[data-agent-filter="codex"]')!;
			codexFilter.click();

			fixture.fire('scope');
			await timeout(AUTOMATIC_REFRESH_WAIT_MS);
			assert.strictEqual(client.listRequests.length, 2);

			assert.strictEqual(search.value, 'second');
			assert.strictEqual(codexFilter.getAttribute('aria-pressed'), 'true');
			assert.strictEqual(fixture.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent, 'Second session');
		} finally {
			fixture.dispose();
		}
	});

	test('moves the selection with the arrow keys and stops at both ends', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session'), testSession('two', 'Second session')];
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			fixture.root.querySelectorAll<HTMLButtonElement>('.paradis-session-resume-row')[0].click();
			const selectedTitle = () => fixture.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent;
			const press = (key: 'ArrowDown' | 'ArrowUp') => fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-row.selected')!
				.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode: key === 'ArrowDown' ? 40 : 38, bubbles: true }));
			const first = selectedTitle();
			press('ArrowDown');
			const afterDown = selectedTitle();
			press('ArrowDown');
			const atEnd = selectedTitle();
			press('ArrowUp');
			// フィクスチャの根は文書に入っていないので、フォーカスの移り先はここでは見ない
			assert.deepStrictEqual({ first, afterDown, atEnd, afterUp: selectedTitle() }, {
				first: 'First session',
				afterDown: 'Second session',
				atEnd: 'Second session',
				afterUp: 'First session',
			});
		} finally {
			fixture.dispose();
		}
	});

	test('reloads the selected preview after an invalidation', async () => {
		const client = new TestResumeClient();
		client.listResult = async () => [testSession('one', 'First session')];
		let previewCount = 0;
		client.previewResult = async () => ({
			messages: [{ role: 'assistant', text: ++previewCount === 1 ? 'Initial preview' : 'Refreshed preview' }],
			truncated: false,
		});
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			assert.strictEqual(fixture.root.textContent?.includes('Initial preview'), true);

			fixture.fire('scope');
			await timeout(AUTOMATIC_REFRESH_WAIT_MS);
			await flushMicrotasks();

			assert.strictEqual(previewCount, 2);
			assert.strictEqual(fixture.root.textContent?.includes('Refreshed preview'), true);
		} finally {
			fixture.dispose();
		}
	});

	test('ignores late list, search, and preview results after disposal', async () => {
		const session = testSession('one', 'First session');
		const client = new TestResumeClient();
		const lateList = new DeferredPromise<readonly IParadisResumeSession[]>();
		const latePreview = new DeferredPromise<{ messages: readonly []; truncated: boolean }>();
		const lateSearch = new DeferredPromise<readonly []>();
		let listCalls = 0;
		client.listResult = async () => ++listCalls === 1 ? [session] : lateList.p;
		client.previewResult = () => latePreview.p;
		client.searchResult = () => lateSearch.p;
		const fixture = createRefreshFixture(client);
		try {
			await fixture.load();
			const search = fixture.root.querySelector<HTMLInputElement>('input[type="search"]')!;
			search.value = 'first';
			search.dispatchEvent(new Event('input'));
			await timeout(300);
			fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-refresh')!.click();
			await flushMicrotasks();
			// close() で背景ごとDOMから外れるため、比較は外れた後も残るモーダルの中身で行う。
			const modal = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-modal')!;
			const beforeDispose = modal.innerHTML;
			fixture.dialog.close();
			lateList.complete([session]);
			latePreview.complete({ messages: [], truncated: false });
			lateSearch.complete([]);
			await timeout(1);
			await flushMicrotasks();

			assert.strictEqual(modal.innerHTML, beforeDispose);
			assert.strictEqual(fixture.notifications.errors, 0);
			assert.strictEqual(client.listRequests.length, 2);
		} finally {
			fixture.dispose();
		}
	});

	/** 前に取れた一覧がある状態で、`list` がまだ答えないうちに開く。 */
	function openWithLastList(last: readonly IParadisResumeSession[]) {
		const client = new TestResumeClient();
		const list = new DeferredPromise<readonly IParadisResumeSession[]>();
		client.listResult = () => list.p;
		const stubs = createDialogStubs(client);
		stubs.workspace.activeStateKey = 'workspace';
		stubs.workspace.repositories = [{ id: 'workspace', name: 'Workspace', uri: URI.file('/workspace') }, { id: 'other', name: 'Other', uri: URI.file('/other') }];
		paradisRememberResumeList(client as unknown as ParadisSessionResumeClient, last);
		document.body.appendChild(stubs.root);
		const dialog = stubs.createDialog();
		const titles = () => [...stubs.root.querySelectorAll('.paradis-session-resume-row .row-title')].map(row => row.textContent);
		const settle = async () => {
			await timeout(1);
			await flushMicrotasks();
		};
		return {
			...stubs, client, list, dialog, titles, settle,
			selectedTitle: () => stubs.root.querySelector('.paradis-session-resume-row.selected .row-title')?.textContent,
			dispose: () => { stubs.root.remove(); stubs.dispose(); },
		};
	}

	test('shows the last list at once with the spaces of now, then swaps in the new list without moving the selection', async () => {
		const fixture = openWithLastList([
			// 取った後に「Other」から「Workspace」へ切り替え、「gone」のスペースは無くなった
			{ ...testSession('one', 'First session'), currentSpace: false },
			{ ...testSession('two', 'Second session'), spaceStateKey: 'other', spaceName: 'Old name', currentSpace: true },
			{ ...testSession('three', 'Third session'), spaceStateKey: 'gone' },
		]);
		try {
			const groups = () => [...fixture.root.querySelectorAll('.paradis-session-resume-group > summary')].map(summary => summary.getAttribute('aria-label'));
			const opened = { titles: fixture.titles(), groups: groups(), refreshing: fixture.root.querySelector('.paradis-session-resume-refresh')?.classList.contains('loading') };
			fixture.root.querySelectorAll<HTMLElement>('.paradis-session-resume-row')[1].click();
			await fixture.list.complete([
				{ ...testSession('new', 'New session'), updatedAt: 9 },
				testSession('one', 'First session'),
				{ ...testSession('two', 'Second session'), spaceStateKey: 'other', spaceName: 'Other', currentSpace: false },
			]);
			await fixture.settle();
			assert.deepStrictEqual({ opened, titles: fixture.titles(), selected: fixture.selectedTitle(), requests: fixture.client.listRequests.length }, {
				opened: { titles: ['First session', 'Second session'], groups: ['現在のスペース（1 件）', '他のスペース: Other（1 件）'], refreshing: true },
				titles: ['New session', 'First session', 'Second session'],
				selected: 'Second session',
				requests: 1,
			});
		} finally {
			fixture.dispose();
		}
	});

	test('leaves the rows and the conversation alone when the refreshed list is the same, and keeps the scroll position when it is not', async () => {
		const sessions = Array.from({ length: 60 }, (_, index) => ({ ...testSession(`s${index}`, `Session ${index}`), updatedAt: 1_000 - index }));
		const fixture = openWithLastList(sessions);
		try {
			await fixture.settle();
			const list = fixture.root.querySelector<HTMLElement>('.paradis-session-resume-list')!;
			list.style.cssText = 'height: 200px; flex: none; overflow: auto; position: relative;';
			const row = () => fixture.root.querySelector<HTMLElement>('.paradis-session-resume-row[data-catalog-id="catalog-s30"]')!;
			list.scrollTop = row().offsetTop;
			const before = { row: row(), message: fixture.root.querySelector('.paradis-session-resume-transcript')!.firstElementChild };
			await fixture.list.complete(sessions.map(session => ({ ...session })));
			await fixture.settle();
			const same = row() === before.row && fixture.root.querySelector('.paradis-session-resume-transcript')!.firstElementChild === before.message;
			// 上に 3 件増えても、見ている行は同じ場所にある
			fixture.client.listResult = async () => [...Array.from({ length: 3 }, (_, index) => ({ ...testSession(`n${index}`, `New ${index}`), updatedAt: 2_000 - index })), ...sessions];
			// 見えていない行は後から配置されるので、描き終わった後の位置と比べる
			await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => mainWindow.requestAnimationFrame(() => resolve())));
			const top = Math.round(row().getBoundingClientRect().top);
			fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-refresh')!.click();
			await fixture.settle();
			assert.deepStrictEqual({ same, scrolled: list.scrollTop > 0, rows: fixture.titles().length, redrawn: row() !== before.row, top: Math.round(row().getBoundingClientRect().top) }, { same: true, scrolled: true, rows: 63, redrawn: true, top });
		} finally {
			fixture.dispose();
		}
	});

	test('checks that a session of the last list still exists before resuming it, and resumes it as it is now', async () => {
		const run = async (list: () => Promise<readonly IParadisResumeSession[]>, unanswered = false) => {
			paradisForgetResumeList();
			const fixture = openWithLastList([{ ...testSession('one', 'First session', 'codex'), codexHome: '/old-home' }]);
			fixture.client.unanswered = unanswered;
			try {
				await fixture.settle();
				fixture.root.querySelector<HTMLButtonElement>('.paradis-session-resume-actions button.primary')!.click();
				await fixture.settle();
				const early = fixture.resumed.length;
				await fixture.list.settleWith(list());
				await fixture.settle();
				return { early, resumed: fixture.resumed.map(request => [request.sessionId, request.codexHome]), errors: fixture.notifications.errors };
			} finally {
				fixture.dispose();
			}
		};
		assert.deepStrictEqual({
			changed: await run(async () => [{ ...testSession('one', 'First session', 'codex'), codexHome: '/new-home' }]),
			gone: await run(async () => [testSession('two', 'Second session')]),
			// 会話のあるマシンだけが答えなかった
			unanswered: await run(async () => [testSession('two', 'Second session')], true),
			// 取り直せなかったら、持っている会話で続ける（一覧の失敗だけを知らせる）
			failed: await run(async () => { throw new Error('list failed'); }),
		}, {
			changed: { early: 0, resumed: [['one', '/new-home']], errors: 0 },
			gone: { early: 0, resumed: [], errors: 1 },
			unanswered: { early: 0, resumed: [['one', '/old-home']], errors: 0 },
			failed: { early: 0, resumed: [['one', '/old-home']], errors: 1 },
		});
	});

	test('does not complain about a conversation of the last list that cannot be read, and reads it again after the refresh', async () => {
		const fixture = openWithLastList([testSession('one', 'First session')]);
		let reads = 0;
		fixture.client.previewResult = async () => {
			if (++reads === 1) {
				throw new Error('Session is no longer available.');
			}
			return { messages: [{ role: 'user', text: 'Read again' }], truncated: false };
		};
		try {
			fixture.root.querySelector<HTMLElement>('.paradis-session-resume-row')!.click();
			await fixture.settle();
			const errorsBefore = fixture.notifications.errors;
			await fixture.list.complete([testSession('one', 'First session')]);
			await fixture.settle();
			assert.deepStrictEqual({ errorsBefore, errors: fixture.notifications.errors, shown: fixture.root.querySelector('.message-text')?.textContent }, { errorsBefore: 0, errors: 0, shown: 'Read again' });
		} finally {
			fixture.dispose();
		}
	});

	test('maps each dialog button to its resume mode and permission behavior', () => {
		assert.deepStrictEqual([
			paradisSessionResumeEditorActionOptions('background'),
			paradisSessionResumeEditorActionOptions('primary'),
			paradisSessionResumeEditorActionOptions('dangerous'),
		], [
			{ mode: 'background', dangerouslyBypassPermissions: false },
			{ mode: 'foreground', dangerouslyBypassPermissions: false },
			{ mode: 'foreground', dangerouslyBypassPermissions: true },
		]);
	});

	test('switches only for a foreground resume in another space', async () => {
		const cases = [
			{ currentSpace: true, mode: 'foreground' as const, expected: ['resume'] },
			{ currentSpace: false, mode: 'background' as const, expected: ['resume'] },
			{ currentSpace: false, mode: 'foreground' as const, expected: ['switch:worktree:feature', 'resume'] },
		];

		for (const testCase of cases) {
			const events: string[] = [];
			await paradisResumeSessionFromEditor(
				{ ...target, currentSpace: testCase.currentSpace },
				{ mode: testCase.mode, dangerouslyBypassPermissions: false },
				{
					switchToStateKey: async stateKey => { events.push(`switch:${stateKey}`); },
					resumeAgent: async () => { events.push('resume'); },
				},
			);
			assert.deepStrictEqual(events, testCase.expected);
		}
	});

	test('forwards dangerous permission mode to the resume command request', async () => {
		const requests: unknown[] = [];
		await paradisResumeSessionFromEditor(
			{ ...target, currentSpace: true, agent: 'codex' },
			{ mode: 'foreground', dangerouslyBypassPermissions: true },
			{
				switchToStateKey: async () => { throw new Error('must not switch'); },
				resumeAgent: async request => { requests.push(request); },
			},
		);

		assert.deepStrictEqual(requests, [{
			rootUri: target.rootUri,
			stateKey: target.stateKey,
			agent: 'codex',
			sessionId: target.sessionId,
			dangerouslyBypassPermissions: true,
		}]);
	});

	test('does not start the agent when switching fails or is cancelled', async () => {
		for (const error of [new Error('switch failed'), new CancellationError()]) {
			let resumeCount = 0;
			await assert.rejects(paradisResumeSessionFromEditor(
				{ ...target, currentSpace: false },
				{ mode: 'foreground', dangerouslyBypassPermissions: false },
				{
					switchToStateKey: async () => { throw error; },
					resumeAgent: async () => { resumeCount++; },
				},
			), candidate => candidate === error);
			assert.strictEqual(resumeCount, 0);
		}
	});
});

suite('ParadisSessionResumeDialog multiple resume', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => paradisForgetResumeList());
	teardown(() => paradisForgetResumeList());

	/** 今のスペース `here` に 3 件、別のスペース `there` に 2 件・`far` に 1 件。 */
	async function open(change?: (session: IParadisResumeSession) => IParadisResumeSession, extra = 0) {
		const client = new TestResumeClient();
		const at = (id: string, space: string, updatedAt: number, agent?: 'codex' | 'opencode') => ({ ...testSession(id, `Title ${id}`, agent), spaceStateKey: space, spaceName: space, currentSpace: space === 'here', updatedAt });
		let sessions: readonly IParadisResumeSession[] = [at('a', 'here', 9), at('b', 'here', 8, 'codex'), at('c', 'here', 7), at('d', 'there', 6), at('e', 'there', 5), at('f', 'far', 4, 'opencode'), ...Array.from({ length: extra }, (_, index) => at(`x${index}`, 'here', 3))].map(session => change?.(session) ?? session);
		client.listResult = async () => sessions;
		const stubs = createDialogStubs(client);
		stubs.workspace.activeStateKey = 'here';
		stubs.workspace.repositories = ['here', 'there', 'far'].map(id => ({ id, name: id, uri: URI.file(`/${id}`) }));
		document.body.appendChild(stubs.root);
		const dialog = stubs.createDialog();
		const settle = async () => { await timeout(2); await flushMicrotasks(); };
		await settle();
		const query = (selector: string) => stubs.root.querySelector<HTMLElement>(selector);
		const row = (id: string) => query(`.paradis-session-resume-row[data-catalog-id="catalog-${id}"]`)!;
		const buttons = () => [...stubs.root.querySelectorAll<HTMLElement>('.paradis-session-resume-actions')].filter(bar => !bar.hidden).flatMap(bar => [...bar.querySelectorAll<HTMLButtonElement>('button')].filter(button => !button.hidden).map(button => button.textContent));
		return {
			...stubs, client, dialog, settle, query, row, buttons,
			setSessions: (next: (current: readonly IParadisResumeSession[]) => readonly IParadisResumeSession[]) => { sessions = next(sessions); },
			check: (...ids: string[]) => { for (const id of ids) { row(id).querySelector<HTMLElement>('.row-pick')!.click(); } },
			picked: () => [...stubs.root.querySelectorAll<HTMLElement>('.paradis-session-resume-row[aria-checked="true"]')].map(element => element.dataset.catalogId!.slice('catalog-'.length)),
			press: (kind: 'primary' | 'secondary' | 'danger') => query(`.paradis-session-resume-actions.batch button.${kind}`)!.click(),
			key: (id: string, init: KeyboardEventInit & { keyCode: number }) => row(id).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })),
			isOpen: () => query('.paradis-session-resume-backdrop') !== null,
			close: () => { stubs.root.remove(); stubs.dispose(); },
		};
	}

	test('leaves the single resume as it is until something is picked', async () => {
		const fixture = await open();
		try {
			const before = fixture.buttons();
			fixture.check('a', 'c');
			const picking = fixture.buttons();
			fixture.check('a', 'c');
			assert.deepStrictEqual({ before, picking, after: fixture.buttons(), selectedRow: fixture.query('.paradis-session-resume-row.selected')?.dataset.catalogId }, {
				before: ['権限確認なしで再開', 'ターミナルで再開'],
				picking: ['権限確認なしで 2 件を再開', '2 件を再開'],
				after: ['権限確認なしで再開', 'ターミナルで再開'],
				selectedRow: 'catalog-a',
			});
		} finally { fixture.close(); }
	});

	test('picks with modifier clicks and with the keyboard', async () => {
		const fixture = await open();
		const modifier = isMacintosh ? { metaKey: true } : { ctrlKey: true };
		const click = (id: string, init: MouseEventInit = {}) => { fixture.row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })); };
		try {
			click('c', modifier);
			const withoutTheAutomaticRow = fixture.picked();
			pressEscape(fixture.row('c'));
			click('a');
			click('c', modifier);
			const withTheClickedRow = fixture.picked();
			pressEscape(fixture.row('c'));
			click('a');
			click('c', { shiftKey: true });
			const range = fixture.picked();
			pressEscape(fixture.row('c'));
			fixture.key('c', { keyCode: 32 });
			fixture.key('c', { keyCode: 38, shiftKey: true });
			const keyboard = fixture.picked();
			fixture.key('b', { keyCode: 65, ...modifier });
			// 閉じたグループ（他のスペース）の会話は選ばない
			const all = fixture.picked();
			pressEscape(fixture.row('b'));
			const cleared = [fixture.picked().length, fixture.isOpen()];
			pressEscape(fixture.row('b'));
			assert.deepStrictEqual({ withoutTheAutomaticRow, withTheClickedRow, range, keyboard, all, cleared, open: fixture.isOpen() }, {
				withoutTheAutomaticRow: ['c'], withTheClickedRow: ['a', 'c'], range: ['a', 'b', 'c'], keyboard: ['b', 'c'], all: ['a', 'b', 'c'], cleared: [0, true], open: false,
			});
		} finally { fixture.close(); }
	});

	test('resumes sessions of several spaces in the background without switching, then focuses the first one of this space', async () => {
		const fixture = await open();
		try {
			fixture.check('f', 'd', 'c', 'b');
			fixture.press('primary');
			await fixture.settle();
			assert.deepStrictEqual({ resumed: fixture.resumed.map(request => [request.sessionId, request.stateKey, request.preserveFocus, request.dangerouslyBypassPermissions]), moves: fixture.moves, messages: fixture.notifications.messages, confirms: fixture.confirms.messages, open: fixture.isOpen() }, {
				resumed: [['b', 'here', true, false], ['c', 'here', true, false], ['d', 'there', true, false], ['f', 'far', true, false]],
				moves: ['focus:b'],
				messages: ['ほかのスペースで 2 件を再開しました（there 1、far 1）。'],
				confirms: [],
				open: false,
			});
		} finally { fixture.close(); }
	});

	test('moves once, after everything is open, when all the sessions are in one other space', async () => {
		const run = async (kind: 'primary' | 'secondary') => {
			const fixture = await open();
			try {
				fixture.check('d', 'e');
				const buttons = fixture.buttons();
				fixture.press(kind);
				await fixture.settle();
				return { buttons, resumed: fixture.resumed.length, moves: fixture.moves, messages: fixture.notifications.messages };
			} finally { fixture.close(); }
		};
		const buttons = ['権限確認なしで再開', '移動せずに再開', '移動して 2 件を再開'];
		assert.deepStrictEqual({ move: await run('primary'), stay: await run('secondary') }, {
			move: { buttons, resumed: 2, moves: ['switch:there', 'focus:d'], messages: [] },
			stay: { buttons, resumed: 2, moves: [], messages: ['ほかのスペースで 2 件を再開しました（there 2）。'] },
		});
	});

	test('asks once with the count before resuming without permission checks, and never adds the flag to an agent that has none', async () => {
		const run = async (answer: boolean) => {
			const fixture = await open();
			try {
				fixture.confirms.answer = answer;
				fixture.check('a', 'b', 'f');
				fixture.press('danger');
				await fixture.settle();
				return { resumed: fixture.resumed.map(request => [request.sessionId, request.dangerouslyBypassPermissions]), confirms: fixture.confirms.messages, picked: fixture.picked() };
			} finally { fixture.close(); }
		};
		assert.deepStrictEqual({ yes: await run(true), no: await run(false) }, {
			yes: { resumed: [['a', true], ['b', true], ['f', false]], confirms: ['権限の確認なしで 3 件を再開しますか？'], picked: [] },
			no: { resumed: [], confirms: ['権限の確認なしで 3 件を再開しますか？'], picked: ['a', 'b', 'f'] },
		});
	});

	test('asks once from 11 sessions on, and starts nothing when it is cancelled', async () => {
		const run = async (count: number, answer: boolean) => {
			const fixture = await open(undefined, 8);
			try {
				fixture.confirms.answer = answer;
				fixture.check('a', 'b', 'c', ...Array.from({ length: count - 3 }, (_, index) => `x${index}`));
				fixture.press('primary');
				await fixture.settle();
				return [fixture.confirms.messages, fixture.resumed.length];
			} finally { fixture.close(); }
		};
		assert.deepStrictEqual([await run(10, true), await run(11, true), await run(11, false)], [
			[[], 10], [['11 件の会話を再開しますか？'], 11], [['11 件の会話を再開しますか？'], 0],
		]);
	});

	test('leaves out the sessions that are already open, also when they open while the others are being launched', async () => {
		const fixture = await open();
		const modifier = isMacintosh ? { metaKey: true } : { ctrlKey: true };
		const click = (id: string, init: MouseEventInit) => fixture.row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
		try {
			fixture.check('b');
			fixture.openIds.add('b');
			fixture.fireOpenChange();
			const openedAfterPicking = fixture.picked();
			fixture.check('b');
			click('b', modifier);
			const direct = fixture.picked();
			click('a', {});
			click('c', { shiftKey: true });
			const range = fixture.picked();
			fixture.key('c', { keyCode: 65, ...modifier });
			const all = fixture.picked();
			const label = ['a', 'b'].map(id => fixture.row(id).querySelector('.batch-open')?.textContent);
			fixture.launch.before = async id => { if (id === 'a') { fixture.openIds.add('c'); } };
			fixture.press('primary');
			await fixture.settle();
			assert.deepStrictEqual({ openedAfterPicking, direct, range, all, label, resumed: fixture.resumed.map(request => request.sessionId), messages: fixture.notifications.messages, open: fixture.isOpen() }, {
				openedAfterPicking: [], direct: [], range: ['a', 'c'], all: ['a', 'c'], label: ['', '開いています'], resumed: ['a'], messages: ['もう開いていたので起動しなかった 1 件: Title c'], open: false,
			});
		} finally { fixture.close(); }
	});

	test('still resumes a session that is already open one at a time', async () => {
		const fixture = await open();
		try {
			fixture.openIds.add('a');
			fixture.fireOpenChange();
			fixture.key('a', { keyCode: 13 });
			await fixture.settle();
			assert.deepStrictEqual(fixture.resumed.map(request => request.sessionId), ['a']);
		} finally { fixture.close(); }
	});

	test('resumes a picked archived session after the archived ones are hidden, and drops it when it is really gone', async () => {
		const run = async (gone: boolean) => {
			const fixture = await open(session => session.id === 'b' ? { ...session, archived: true } : session);
			const archivedInput = fixture.query('.paradis-session-resume-check input, .paradis-session-resume-check [role=checkbox]')!;
			try {
				let present = true;
				const list = fixture.client.listResult;
				fixture.client.listResult = async () => (await list()).filter(session => session.id !== 'b' || (present && archivedInput.getAttribute('aria-checked') === 'true'));
				archivedInput.click();
				await fixture.settle();
				fixture.check('b', 'c');
				if (gone) {
					present = false;
					fixture.fire('scope');
					await timeout(AUTOMATIC_REFRESH_WAIT_MS);
				} else {
					archivedInput.click();
				}
				await fixture.settle();
				const strip = fixture.query('.picked-count')?.textContent;
				fixture.press('primary');
				await fixture.settle();
				return { strip, resumed: fixture.resumed.map(request => request.sessionId).sort(), errors: fixture.notifications.errors };
			} finally { fixture.close(); }
		};
		assert.deepStrictEqual({ hidden: await run(false), gone: await run(true) }, {
			hidden: { strip: '2 件を選択', resumed: ['b', 'c'], errors: 0 },
			gone: { strip: '1 件を選択', resumed: ['c'], errors: 0 },
		});
	});

	test('goes on after a failure and keeps only the failed session picked with its reason', async () => {
		const fixture = await open();
		try {
			fixture.launch.before = async id => { if (id === 'b') { throw new Error('no shell'); } };
			fixture.check('a', 'b', 'c');
			fixture.press('primary');
			await fixture.settle();
			const failed = { resumed: fixture.resumed.map(request => request.sessionId), picked: fixture.picked(), reason: fixture.row('b').querySelector('.batch-error')?.textContent, outcome: fixture.query('.batch-outcome')?.textContent, notifications: fixture.notifications.messages, moves: [...fixture.moves] };
			fixture.launch.before = async () => { };
			fixture.press('primary');
			await fixture.settle();
			assert.deepStrictEqual({ failed, retried: fixture.resumed.map(request => request.sessionId), open: fixture.isOpen() }, {
				failed: { resumed: ['a', 'c'], picked: ['b'], reason: 'no shell', outcome: '3 件中 2 件を再開しました。 「Title b」は再開できませんでした（no shell）。', notifications: [], moves: [] },
				retried: ['a', 'c', 'b'],
				open: false,
			});
		} finally { fixture.close(); }
	});

	test('stops after the session being launched, from the button and by closing the dialog', async () => {
		const run = async (stop: (fixture: Awaited<ReturnType<typeof open>>) => void) => {
			const fixture = await open();
			const gate = new DeferredPromise<void>();
			try {
				fixture.launch.before = () => gate.p;
				fixture.check('a', 'b', 'c');
				fixture.press('primary');
				await fixture.settle();
				const progress = fixture.query('.batch-progress')?.textContent;
				// 起動している間に押しても、2 度は始めない
				fixture.key('a', { keyCode: 13 });
				stop(fixture);
				await gate.complete();
				await fixture.settle();
				return { progress, resumed: fixture.resumed.map(request => request.sessionId), picked: fixture.picked(), notifications: fixture.notifications.messages, moves: fixture.moves };
			} finally { fixture.close(); }
		};
		const progress = '1 / 3 件目を起動しています…';
		assert.deepStrictEqual({ button: await run(fixture => fixture.press('secondary')), closed: await run(fixture => fixture.dialog.close()) }, {
			button: { progress, resumed: ['a'], picked: ['b', 'c'], notifications: [], moves: [] },
			closed: { progress, resumed: ['a'], picked: [], notifications: ['3 件中 1 件を再開しました。 残りの 2 件は止めました。'], moves: [] },
		});
	});

	test('does not start the picked sessions while a single resume is still going on', async () => {
		const fixture = await open();
		const gate = new DeferredPromise<void>();
		try {
			fixture.launch.before = () => gate.p;
			fixture.query('.paradis-session-resume-actions:not(.batch) button.primary')!.click();
			await fixture.settle();
			fixture.check('a', 'b');
			fixture.press('primary');
			await fixture.settle();
			const during = fixture.query('.batch-progress')?.textContent;
			await gate.complete();
			await fixture.settle();
			assert.deepStrictEqual({ during, resumed: fixture.resumed.map(request => request.sessionId) }, { during: undefined, resumed: ['a'] });
		} finally { fixture.close(); }
	});

	test('keeps the picked sessions across a filter and a refresh, and tells how many are out of sight', async () => {
		const fixture = await open();
		try {
			fixture.check('a', 'b', 'd');
			fixture.query('button[data-agent-filter="codex"]')!.click();
			const filtered = { picked: fixture.picked(), strip: fixture.query('.picked-count')?.textContent + '/' + fixture.query('.picked-breakdown')?.textContent };
			// d は消え、a は題が変わった
			fixture.setSessions(current => current.filter(session => session.id !== 'd').map(session => session.id === 'a' ? { ...session, title: 'Renamed' } : session));
			fixture.fire('scope');
			await timeout(AUTOMATIC_REFRESH_WAIT_MS);
			await fixture.settle();
			fixture.query('button[data-agent-filter="all"]')!.click();
			assert.deepStrictEqual({ filtered, refreshed: fixture.picked(), buttons: fixture.buttons() }, {
				filtered: { picked: ['b'], strip: '3 件を選択/うち 2 件は絞り込みで隠れています' },
				refreshed: ['a', 'b'],
				buttons: ['権限確認なしで 2 件を再開', '2 件を再開'],
			});
		} finally { fixture.close(); }
	});

	test('asks once which Codex account to use for all the sessions of another account', async () => {
		const fixture = await open(session => ({ ...session, agent: 'codex', codexHome: `/home-${session.id}`, otherCodexAccount: session.id !== 'c' }));
		try {
			fixture.check('a', 'b', 'c');
			fixture.press('primary');
			await fixture.settle();
			assert.deepStrictEqual({ confirms: fixture.confirms.messages, homes: fixture.resumed.map(request => request.codexHome) }, {
				confirms: ['選んだ会話のうち 2 件は、選んでいる Codex のアカウントの履歴にありません'],
				homes: ['/home-a', '/home-b', '/home-c'],
			});
		} finally { fixture.close(); }
	});
});

class TestResumeClient {
	readonly listRequests: IParadisResumeListRequestWithUri[] = [];
	listResult: () => Promise<readonly IParadisResumeSession[]> = async () => [];
	previewResult: () => Promise<IParadisResumePreview> = async () => ({ messages: [], truncated: false });
	searchResult: () => Promise<readonly IParadisResumeSearchResult[]> = async () => [];
	readonly searchRequests: (readonly string[])[] = [];

	/** 一覧で答えなかったマシンの会話。 */
	unanswered = false;

	adoptHosts(): void { }

	mayStillExist(): boolean {
		return this.unanswered;
	}

	async list(request: IParadisResumeListRequestWithUri): Promise<readonly IParadisResumeSession[]> {
		this.listRequests.push(request);
		return this.listResult();
	}

	async preview(): Promise<IParadisResumePreview> {
		return this.previewResult();
	}

	async search(_query: string, catalogIds: readonly string[]): Promise<readonly IParadisResumeSearchResult[]> {
		this.searchRequests.push(catalogIds);
		return this.searchResult();
	}
}

type WorkspaceEvent = 'scope' | 'repository' | 'worktree';

interface IDialogStubs {
	/** ダイアログの背景を受け取るコンテナ（`ILayoutService.activeContainer` の代わり）。 */
	readonly root: HTMLElement;
	readonly notifications: TestNotifications;
	readonly instantiationService: IInstantiationService;
	/** 登録してあるスペース。テストから書き換える。 */
	readonly workspace: { activeStateKey: string | undefined; repositories: { id: string; name: string; uri: URI }[] };
	/** 再開を頼まれた会話（`paradisResumeAgentInWorkspace` への要求）。 */
	readonly resumed: { readonly sessionId: string; readonly codexHome?: string; readonly stateKey: string; readonly preserveFocus?: boolean; readonly dangerouslyBypassPermissions?: boolean }[];
	/** 確認ダイアログの答えと、出した文。 */
	readonly confirms: { answer: boolean; readonly messages: string[] };
	/** ターミナルの起動を差し替える（失敗・待ち）。 */
	readonly launch: { before: (sessionId: string) => Promise<void> };
	/** スペースの切り替えと、前に出したターミナル。 */
	readonly moves: string[];
	/** もう開いている会話の ID と、変わったことの知らせ。 */
	readonly openIds: Set<string>;
	fireOpenChange(): void;
	/** `paradisOpenSessionResumeDialog` 経由も含め、実際に作られたダイアログ。 */
	readonly dialogs: ParadisSessionResumeDialog[];
	createDialog(options?: IParadisSessionResumeDialogOptions): ParadisSessionResumeDialog;
	fire(event: WorkspaceEvent): void;
	dispose(): void;
}

function createDialogStubs(client: TestResumeClient, indexSearch?: (query: string) => Promise<IParadisSessionIndexSearchResult>): IDialogStubs {
	const scopeEmitter = new Emitter<void>();
	const repositoryEmitter = new Emitter<void>();
	const worktreeEmitter = new Emitter<void>();
	const notifications = new TestNotifications();
	const root = document.createElement('div');
	const dialogs: ParadisSessionResumeDialog[] = [];
	const resumed: { sessionId: string; codexHome?: string; stateKey: string }[] = [];
	const confirms: IDialogStubs['confirms'] = { answer: true, messages: [] };
	const launch: IDialogStubs['launch'] = { before: async () => { } };
	const moves: string[] = [];
	const openChanged = new Emitter<void>();
	const openIds = new Set<string>();
	const openSessions = { onDidChange: openChanged.event, refresh: () => { }, isOpen: (session: { id: string }) => openIds.has(session.id), dispose: () => openChanged.dispose() };
	const workspace: IDialogStubs['workspace'] = { activeStateKey: undefined, repositories: [] };
	const markdownRendererService: IMarkdownRendererService = {
		_serviceBrand: undefined,
		render(markdown) {
			const element = document.createElement('span');
			element.textContent = markdown.value;
			return { element, dispose() { } };
		},
		setDefaultCodeBlockRenderer() { },
	};
	// 全文索引はオフ、行メニューは開かない。ダイアログの一覧・検索・再開の検証に絞る。
	const indexController = {
		onDidChange: BaseEvent.None,
		state: indexSearch ? 'on' : 'off',
		isUpdating: false,
		renderStatus() { },
		requestUpdate() { },
		search: async (query: string) => indexSearch?.(query),
		dispose() { },
	};
	const rowMenu = { show() { } };
	const storage = { get: () => undefined, getBoolean: () => false, store() { } } as unknown as IStorageService;
	const instantiationService = {
		createInstance: (ctor: unknown, options?: IParadisSessionResumeDialogOptions) => ctor === ParadisSessionResumeDialog ? createDialog(options)
			: ctor === ParadisSessionIndexController ? indexController
				: ctor === ParadisSessionResumeRowMenu ? rowMenu
					: ctor === ParadisSessionResumeOpenSessions ? openSessions
						: ctor === ParadisSessionResumeMultiSelect ? createMultiSelect(options as unknown as ConstructorParameters<typeof ParadisSessionResumeMultiSelect>[0])
							: client,
		invokeFunction: async (_run: unknown, request: { sessionId: string; codexHome?: string; stateKey: string }) => {
			await launch.before(request.sessionId);
			resumed.push(request);
			return { instanceId: resumed.length };
		},
	} as unknown as IInstantiationService;

	function createMultiSelect(host: ConstructorParameters<typeof ParadisSessionResumeMultiSelect>[0]): ParadisSessionResumeMultiSelect {
		return new ParadisSessionResumeMultiSelect(
			host,
			instantiationService,
			{
				get activeStateKey() { return workspace.activeStateKey; },
				pendingSwitchTargetKey: undefined,
				switchToStateKey: async (stateKey: string) => { moves.push(`switch:${stateKey}`); workspace.activeStateKey = stateKey; },
			} as unknown as IParadisWorkspaceSwitchService,
			upcastPartial<IEditorGroupsService>({ groups: [] }),
			{
				getInstanceFromId: (instanceId: number) => ({ instanceId, isDisposed: false }),
				focusInstance: async (instance: ITerminalInstance) => { moves.push(`focus:${resumed[instance.instanceId - 1].sessionId}`); },
			} as unknown as ITerminalService,
			{
				prompt: async (prompt: { message: string }) => { confirms.messages.push(prompt.message); return { result: confirms.answer ? 'previous' : undefined }; },
			} as unknown as IDialogService,
			upcastPartial<IParadisDialogService>({ confirm: async confirmation => { confirms.messages.push(confirmation.message); return { confirmed: confirms.answer }; } }),
			notifications as unknown as INotificationService,
		);
	}

	function createDialog(options?: IParadisSessionResumeDialogOptions): ParadisSessionResumeDialog {
		const dialog = new ParadisSessionResumeDialog(
			options,
			{ activeContainer: root } as unknown as ILayoutService,
			instantiationService,
			{
				get activeStateKey() { return workspace.activeStateKey; },
				get repositories() { return workspace.repositories; },
				onDidSwitchScope: scopeEmitter.event,
				onDidChangeRepositories: repositoryEmitter.event,
			} as unknown as IParadisWorkspaceSwitchService,
			{
				initializationBarrier: Promise.resolve(),
				onDidChangeWorktrees: worktreeEmitter.event,
				getWorktrees: () => [],
			} as unknown as IParadisWorktreeService,
			notifications as unknown as INotificationService,
			markdownRendererService,
			Object.create(null),
			storage,
			{ prompt: async () => ({ result: undefined }) } as unknown as IDialogService,
			Object.create(null),
			{ getValue: () => undefined } as unknown as IConfigurationService,
		);
		dialogs.push(dialog);
		return dialog;
	}

	return {
		root,
		notifications,
		instantiationService,
		workspace,
		resumed,
		confirms,
		launch,
		moves,
		openIds,
		fireOpenChange: () => openChanged.fire(),
		dialogs,
		createDialog,
		fire(event: WorkspaceEvent): void {
			if (event === 'scope') {
				scopeEmitter.fire();
			} else if (event === 'repository') {
				repositoryEmitter.fire();
			} else {
				worktreeEmitter.fire();
			}
		},
		dispose(): void {
			for (const dialog of dialogs) {
				dialog.dispose();
			}
		},
	};
}

interface IRefreshFixture extends IDialogStubs {
	readonly dialog: ParadisSessionResumeDialog;
	/** 構築時に始まる初回取得とプレビュー読み込みが落ち着くまで待つ。 */
	load(): Promise<void>;
}

function createRefreshFixture(client: TestResumeClient, indexSearch?: (query: string) => Promise<IParadisSessionIndexSearchResult>): IRefreshFixture {
	const stubs = createDialogStubs(client, indexSearch);
	return {
		...stubs,
		dialog: stubs.createDialog(),
		async load(): Promise<void> {
			await timeout(1);
			await flushMicrotasks();
		},
	};
}

function testSession(id: string, title: string, agent: 'claude' | 'codex' | 'opencode' = 'claude'): IParadisResumeSession {
	return {
		catalogId: `catalog-${id}`,
		id,
		agent,
		title,
		preview: title,
		cwd: '/workspace',
		spaceStateKey: 'workspace',
		spaceName: 'Workspace',
		currentSpace: true,
		updatedAt: 1,
		archived: false,
	};
}

class TestNotifications {
	errors = 0;
	readonly messages: string[] = [];

	error(message?: unknown): void {
		this.errors++;
		this.messages.push(String(message));
	}

	info(message: string): void {
		this.messages.push(message);
	}
}

function pressEscape(target: HTMLElement): void {
	target.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 27, bubbles: true }));
}

async function flushMicrotasks(): Promise<void> {
	for (let index = 0; index < 4; index++) {
		await Promise.resolve();
	}
}

suite('paradisResumeAgentInWorkspace', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface IFixture {
		readonly accessor: ServicesAccessor;
		readonly events: string[];
		readonly ready: DeferredPromise<void>;
	}

	function createFixture(options?: { activeStateKey?: string; openError?: Error; shellType?: string; claudeResumeProfile?: (args: unknown[]) => Promise<unknown> }): IFixture {
		const events: string[] = [];
		const ready = new DeferredPromise<void>();
		const instance = {
			instanceId: 17,
			remoteAuthority: undefined,
			shellType: options?.shellType ?? 'zsh',
			onDidChangeShellType: BaseEvent.None,
			onDisposed: BaseEvent.None,
			processReady: ready.p.then(() => { events.push('ready'); }),
			sendText: async (command: string, shouldExecute: boolean) => { events.push(`send:${command}:${shouldExecute}`); },
		} as unknown as ITerminalInstance;
		const terminalService = {
			createTerminal: async (terminalOptions: { cwd?: URI; location?: TerminalLocation; config?: { env?: Record<string, string> } }) => {
				assert.strictEqual(terminalOptions.cwd?.toString(), URI.file('/repo-worktrees/feature').toString());
				assert.strictEqual(terminalOptions.location, TerminalLocation.Editor);
				if (terminalOptions.config?.env) {
					events.push(`env:${JSON.stringify(terminalOptions.config.env)}`);
				}
				events.push('create');
				return instance;
			},
			setActiveInstance: (candidate: ITerminalInstance) => { assert.strictEqual(candidate, instance); events.push('active'); },
		} as unknown as ITerminalService;
		const terminalEditorService = {
			openEditor: async (candidate: ITerminalInstance) => {
				assert.strictEqual(candidate, instance);
				events.push('open');
				if (options?.openError) {
					throw options.openError;
				}
			},
		} as unknown as ITerminalEditorService;
		const terminalScopeService = {
			assignInstanceScope: (instanceId: number, stateKey: string) => { events.push(`assign:${instanceId}:${stateKey}`); },
		} as unknown as IParadisTerminalScopeService;
		const switchService = {
			activeStateKey: options?.activeStateKey ?? 'another-space',
		} as unknown as IParadisWorkspaceSwitchService;
		const paneTokenService = {
			getTokenForInstance: (instanceId: number) => instanceId === 17 ? 'pane-token-17' : undefined,
		} as unknown as IParadisPaneTokenService;
		// 会話のあるマシン（手元なら shared process）への「Code Mode で始めた会話か」の問い合わせ
		const sharedProcessService = {
			getChannel: () => ({
				call: async (command: string, args: unknown[]) => {
					assert.strictEqual(command, 'claudeResumeProfile');
					events.push(`profile:${JSON.stringify(args)}`);
					return options?.claudeResumeProfile?.(args) ?? { codeMode: false };
				},
			}),
		} as unknown as ISharedProcessService;
		const accessor = {
			get: (service: unknown) => {
				if (service === ISharedProcessService) { return sharedProcessService; }
				if (service === IRemoteAgentService) { return { getConnection: () => null }; }
				if (service === ILogService) { return new NullLogService(); }
				if (service === IParadisPaneTokenService) { return paneTokenService; }
				if (service === ITerminalService) { return terminalService; }
				if (service === ITerminalEditorService) { return terminalEditorService; }
				if (service === IParadisTerminalScopeService) { return terminalScopeService; }
				if (service === IParadisWorkspaceSwitchService) { return switchService; }
				throw new Error(`Unexpected service: ${String(service)}`);
			},
		} as ServicesAccessor;
		return { accessor, events, ready };
	}

	function request(agent: 'claude' | 'codex', dangerouslyBypassPermissions = false) {
		return {
			rootUri: URI.file('/repo-worktrees/feature'),
			stateKey: 'worktree:feature',
			agent,
			sessionId: 'session-123',
			dangerouslyBypassPermissions,
		};
	}

	// 既定以外のホームで見つかった Codex の会話は、そのホームで再開する（選んでいるアカウントのホームには無いことがある）。
	test('resumes an OpenCode conversation with its original CLI in the selected working directory', async () => {
		const fixture = createFixture();
		fixture.ready.complete();
		await paradisResumeAgentInWorkspace(fixture.accessor, { ...request('claude'), agent: 'opencode', cli: '/opt/example/bin/example-cli', sessionId: 'ses_saved' });
		assert.strictEqual(fixture.events.at(-1), 'send:/opt/example/bin/example-cli --session ses_saved:true');
	});

	test('resumes a Codex conversation in the home it was found in', async () => {
		const fixture = createFixture();
		fixture.ready.complete();
		await paradisResumeAgentInWorkspace(fixture.accessor, { ...request('codex'), codexHome: '/home/user/.codex-2' });
		const claude = createFixture();
		claude.ready.complete();
		await paradisResumeAgentInWorkspace(claude.accessor, { ...request('claude'), codexHome: '/home/user/.codex-2' });
		assert.deepStrictEqual([fixture.events[0], claude.events.filter(event => !event.startsWith('profile:'))[0]], ['env:{"CODEX_HOME":"/home/user/.codex-2"}', 'create']);
	});

	test('waits for process readiness before opening, assigning, activating, and sending', async () => {
		const fixture = createFixture({ activeStateKey: 'worktree:feature' });
		const result = paradisResumeAgentInWorkspace(fixture.accessor, request('claude'));
		await Promise.resolve();
		await Promise.resolve();
		assert.deepStrictEqual(fixture.events, ['profile:["session-123","/repo-worktrees/feature",false]', 'create']);

		fixture.ready.complete();
		const launched = await result;
		assert.deepStrictEqual({ events: fixture.events, launched }, {
			events: [
				// Code Mode で始めた会話かは、ターミナルを開く前に聞き始める
				'profile:["session-123","/repo-worktrees/feature",false]',
				'create',
				'ready',
				'open',
				'assign:17:worktree:feature',
				'active',
				'send:claude --permission-mode manual --resume session-123:true',
			],
			launched: { instanceId: 17, paneToken: 'pane-token-17' },
		});
	});

	test('uses the agent-specific dangerous flag', async () => {
		const cases = [
			{ agent: 'claude' as const, dangerous: false, command: 'claude --permission-mode manual --resume session-123' },
			{ agent: 'claude' as const, dangerous: true, command: 'claude --dangerously-skip-permissions --resume session-123' },
			{ agent: 'codex' as const, dangerous: false, command: 'codex resume --sandbox workspace-write --ask-for-approval on-request session-123' },
			{ agent: 'codex' as const, dangerous: true, command: 'codex resume --dangerously-bypass-approvals-and-sandbox session-123' },
		];
		for (const testCase of cases) {
			const fixture = createFixture();
			fixture.ready.complete();
			await paradisResumeAgentInWorkspace(fixture.accessor, request(testCase.agent, testCase.dangerous));
			assert.deepStrictEqual(fixture.events.filter(event => !event.startsWith('profile:')), [
				'create',
				'ready',
				'open',
				'assign:17:worktree:feature',
				`send:${testCase.command}:true`,
			]);
		}
	});

	test('resumes a Claude Code session started in Code Mode with the settings quoted for the shell of the terminal, and plainly when it cannot ask', async () => {
		const settings = `{"env":{"CLAUDE_CODE_ENHANCED_TELEMETRY_BETA":"0","ENABLE_BETA_TRACING_DETAILED":"0","CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"1"}}`;
		const settingsFile = 'C:\\Users\\me\\.para-code\\claude-code-mode-resume.settings.json';
		const run = async (options: Parameters<typeof createFixture>[0], mode?: 'fork') => {
			const fixture = createFixture(options);
			fixture.ready.complete();
			await paradisResumeAgentInWorkspace(fixture.accessor, { ...request('claude'), mode });
			return fixture.events.filter(event => event.startsWith('profile:') || event.startsWith('send:'));
		};
		assert.deepStrictEqual({
			zsh: await run({ claudeResumeProfile: async () => ({ codeMode: true }) }),
			fork: await run({ claudeResumeProfile: async () => ({ codeMode: true }) }, 'fork'),
			powershell: await run({ shellType: 'pwsh', claudeResumeProfile: async args => args[2] === true ? { codeMode: true, settingsFile } : { codeMode: true } }),
			powershellWithoutFile: await run({ shellType: 'pwsh', claudeResumeProfile: async () => ({ codeMode: true }) }),
			// 古い REH サーバーには問い合わせ口が無い
			oldServer: await run({ claudeResumeProfile: async () => { throw new Error('Method not found: claudeResumeProfile'); } }),
		}, {
			zsh: ['profile:["session-123","/repo-worktrees/feature",false]', `send:claude --permission-mode manual --settings '${settings}' --resume session-123:true`],
			fork: ['profile:["session-123","/repo-worktrees/feature",false]', `send:claude --permission-mode manual --settings '${settings}' --resume session-123 --fork-session:true`],
			powershell: [
				'profile:["session-123","/repo-worktrees/feature",false]',
				'profile:["session-123","/repo-worktrees/feature",true]',
				`send:claude --permission-mode manual --settings '${settingsFile}' --resume session-123:true`,
			],
			powershellWithoutFile: [
				'profile:["session-123","/repo-worktrees/feature",false]',
				'profile:["session-123","/repo-worktrees/feature",true]',
				'send:claude --permission-mode manual --resume session-123:true',
			],
			oldServer: ['profile:["session-123","/repo-worktrees/feature",false]', 'send:claude --permission-mode manual --resume session-123:true'],
		});
	});

	test('rejects empty and option-like session IDs before creating a terminal', async () => {
		for (const sessionId of ['', '--dangerously-skip-permissions']) {
			const fixture = createFixture();
			await assert.rejects(paradisResumeAgentInWorkspace(fixture.accessor, {
				...request('claude'),
				sessionId,
			}), /Invalid agent session id/);
			assert.deepStrictEqual(fixture.events, []);
		}
	});

	test('does not send a command when process startup, cancellation, or editor opening fails', async () => {
		for (const error of [new Error('process failed'), new CancellationError()]) {
			const fixture = createFixture();
			const result = paradisResumeAgentInWorkspace(fixture.accessor, request('codex'));
			await Promise.resolve();
			await Promise.resolve();
			fixture.ready.error(error);
			await assert.rejects(result, candidate => candidate === error);
			assert.strictEqual(fixture.events.some(event => event.startsWith('send:')), false);
		}

		const openError = new Error('open failed');
		const fixture = createFixture({ openError });
		fixture.ready.complete();
		await assert.rejects(paradisResumeAgentInWorkspace(fixture.accessor, request('codex')), candidate => candidate === openError);
		assert.strictEqual(fixture.events.some(event => event.startsWith('send:')), false);
	});
});
