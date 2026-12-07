/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	PARADIS_AGENT_TAB_RESTORE_MAX_AGE_MS,
	PARADIS_AGENT_TAB_RESTORE_MAX_PANES,
	paradisAgentTabRestoreKey,
	paradisParseAgentTabRestoreLedger,
	paradisPickAgentTabToReattach,
	paradisRecordAgentTabs,
	paradisSerializeAgentTabRestoreLedger,
} from '../../common/paradisAgentTabRestoreLedger.js';

suite('paradisAgentTabRestoreLedger', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const now = 1_800_000_000_000;
	const keyA = paradisAgentTabRestoreKey('token-a');
	const keyB = paradisAgentTabRestoreKey('token-b');

	test('records the tabs a pane opened under a hash of its token, with the origin and the label but never the token or the full URL', () => {
		const ledger = paradisRecordAgentTabs(new Map(), {
			live: [
				{ token: 'token-a', tabId: 'tab-1', url: 'https://example.com/private/path?q=secret', label: 'Checkout' },
				{ token: 'token-a', tabId: 'tab-2', url: 'not a url', label: '  ' },
				{ token: 'token-b', tabId: 'tab-3', url: 'http://127.0.0.1:8767/', label: undefined },
			],
			knownTabIds: new Set(['tab-1', 'tab-2', 'tab-3']),
			restoring: false, droppedTabIds: new Set(),
			now,
		});
		const raw = paradisSerializeAgentTabRestoreLedger(ledger) ?? '';
		assert.deepStrictEqual({
			ledger: Object.fromEntries(ledger),
			keys: [keyA, keyB].map(key => /^[0-9a-f]{40}$/.test(key)),
			leaks: ['token-a', 'token-b', 'secret', '/private'].filter(text => raw.includes(text)),
		}, {
			ledger: {
				[keyA]: [{ tabId: 'tab-1', at: now, origin: 'https://example.com', label: 'Checkout' }, { tabId: 'tab-2', at: now }],
				[keyB]: [{ tabId: 'tab-3', at: now, origin: 'http://127.0.0.1:8767' }],
			},
			keys: [true, true],
			leaks: [],
		});
	});

	test('keeps the entries of tabs waiting to be restored, drops closed and missing tabs after the restore window, and moves a tab to its new owner', () => {
		const before = paradisRecordAgentTabs(new Map(), {
			live: [
				{ token: 'token-a', tabId: 'kept', url: 'https://a.example/', label: 'A' },
				{ token: 'token-a', tabId: 'closed', url: 'https://a.example/', label: undefined },
				{ token: 'token-a', tabId: 'moved', url: 'https://a.example/', label: undefined },
			],
			knownTabIds: new Set(['kept', 'closed', 'moved']),
			restoring: false, droppedTabIds: new Set(),
			now,
		});
		// 再起動の直後: 誰もまだ持ち主でない。タブもまだ戻っていない
		const restarting = paradisRecordAgentTabs(before, { live: [], knownTabIds: new Set(), restoring: true, droppedTabIds: new Set(), now: now + 1 });
		// 復元を待つ間を過ぎた: kept と moved は戻った（moved はペイン b が使い始めた）、closed は戻らなかった
		const after = paradisRecordAgentTabs(restarting, {
			live: [{ token: 'token-b', tabId: 'moved', url: 'https://b.example/', label: undefined }],
			knownTabIds: new Set(['kept', 'moved']),
			restoring: false, droppedTabIds: new Set(),
			now: now + 2,
		});
		// 付け直された kept は、名札を前のまま残す
		const reattached = paradisRecordAgentTabs(after, {
			live: [{ token: 'token-a', tabId: 'kept', url: 'https://a.example/next', label: undefined }],
			knownTabIds: new Set(['kept', 'moved']),
			restoring: false, droppedTabIds: new Set(),
			now: now + 3,
		});
		assert.deepStrictEqual({
			restarting: Object.fromEntries(restarting),
			after: Object.fromEntries(after),
			reattached: reattached.get(keyA),
		}, {
			restarting: Object.fromEntries(before),
			after: {
				[keyA]: [{ tabId: 'kept', at: now, origin: 'https://a.example', label: 'A' }],
				[keyB]: [{ tabId: 'moved', at: now + 2, origin: 'https://b.example' }],
			},
			reattached: [{ tabId: 'kept', at: now + 3, origin: 'https://a.example', label: 'A' }],
		});
	});

	test('a tab the user stopped sharing, or now shares with a pane, is dropped at once and never comes back after a restart', () => {
		const before = paradisRecordAgentTabs(new Map(), {
			live: [
				{ token: 'token-a', tabId: 'revoked', url: 'https://a.example/', label: undefined },
				{ token: 'token-a', tabId: 'kept', url: 'https://a.example/', label: undefined },
			],
			knownTabIds: new Set(['revoked', 'kept', 'shared']),
			restoring: false, droppedTabIds: new Set(),
			now,
		});
		// 利用者が共有を解いた（持ち主のままでも、控えからは消す）。shared は利用者がペインへ共有した
		const after = paradisRecordAgentTabs(before, {
			live: [{ token: 'token-a', tabId: 'kept', url: 'https://a.example/', label: undefined }],
			knownTabIds: new Set(['revoked', 'kept', 'shared']),
			restoring: true, droppedTabIds: new Set(['revoked', 'shared']),
			now: now + 1,
		});
		assert.deepStrictEqual(after.get(keyA)?.map(entry => entry.tabId), ['kept']);
	});

	test('reads only well-formed, recent entries and keeps the newest panes', () => {
		const stored = JSON.stringify({
			[keyA]: [{ tabId: 'ok', at: now - 1000, origin: 'https://a.example', label: 'A' }, { tabId: 'old', at: now - PARADIS_AGENT_TAB_RESTORE_MAX_AGE_MS - 1 }, { tabId: 42, at: now }, { tabId: 'ok', at: now }],
			'not-a-key': [{ tabId: 'x', at: now }],
			[keyB]: 'broken',
		});
		const many = new Map(Array.from({ length: PARADIS_AGENT_TAB_RESTORE_MAX_PANES + 3 }, (_, index) => [paradisAgentTabRestoreKey(`t${index}`), [{ tabId: `tab${index}`, at: now - index }]]));
		const trimmed = paradisParseAgentTabRestoreLedger(paradisSerializeAgentTabRestoreLedger(many), now);
		assert.deepStrictEqual({
			parsed: Object.fromEntries(paradisParseAgentTabRestoreLedger(stored, now)),
			broken: paradisParseAgentTabRestoreLedger('{', now).size,
			trimmed: [trimmed.size, trimmed.has(paradisAgentTabRestoreKey('t0')), trimmed.has(paradisAgentTabRestoreKey(`t${PARADIS_AGENT_TAB_RESTORE_MAX_PANES + 2}`))],
		}, {
			parsed: { [keyA]: [{ tabId: 'ok', at: now - 1000, origin: 'https://a.example', label: 'A' }] },
			broken: 0,
			trimmed: [PARADIS_AGENT_TAB_RESTORE_MAX_PANES, true, false],
		});
	});

	test('reattach picks by tab id, URL prefix or label, and the last used tab when nothing is given', () => {
		const candidates = [
			{ entry: { tabId: 'a', at: now - 30, label: 'Checkout' }, url: 'https://shop.example/cart' },
			{ entry: { tabId: 'b', at: now - 10, label: 'Docs' }, url: 'https://docs.example/guide' },
			{ entry: { tabId: 'c', at: now - 20 }, url: 'https://shop.example/account' },
		];
		const pick = (query: Parameters<typeof paradisPickAgentTabToReattach>[1]) => {
			const result = paradisPickAgentTabToReattach(candidates, query);
			return [result.picked?.entry.tabId, result.matches];
		};
		assert.deepStrictEqual({
			last: pick({}),
			byId: pick({ tabId: 'a' }),
			byUrlPrefix: pick({ url: 'https://shop.example/' }),
			byLabel: pick({ label: 'checkout' }),
			none: pick({ label: 'Nope' }),
			both: pick({ url: 'https://shop.example/', label: 'Docs' }),
		}, {
			last: ['b', 3],
			byId: ['a', 1],
			// 2 枚が合えば、最後に使った方
			byUrlPrefix: ['c', 2],
			byLabel: ['a', 1],
			none: [undefined, 0],
			both: [undefined, 0],
		});
	});
});
