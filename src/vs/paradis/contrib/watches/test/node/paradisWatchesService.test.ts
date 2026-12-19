/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisWatch, IParadisWatchFired, ParadisWatchPaneStatus } from '../../common/paradisWatches.js';
import { ParadisWatchesChannel } from '../../node/paradisWatches.sharedProcess.js';
import { IParadisWatchesStore, paradisSetWatchMobileSink, ParadisWatchesService } from '../../node/paradisWatchesService.js';

const MINUTE = 60_000;

class MemoryStore implements IParadisWatchesStore {
	writes = 0;
	constructor(public watches: readonly IParadisWatch[] = []) { }
	async read() { return this.watches; }
	async write(watches: readonly IParadisWatch[]) { this.writes++; this.watches = watches; }
}

suite('Paradis watches: ledger (shared process)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function create(store = new MemoryStore()) {
		let clock = 1_000_000;
		const statuses = new Map<string, ParadisWatchPaneStatus | 'unknown'>();
		const service = disposables.add(new ParadisWatchesService(store, {
			now: () => clock,
			paneStatus: token => statuses.has(token) ? statuses.get(token) : undefined,
			// 時計は手で回す
			setInterval: () => toDisposable(() => { }),
		}));
		const fired: IParadisWatchFired[] = [];
		disposables.add(service.onDidFire(event => fired.push(event)));
		const summary = () => fired.map(event => [event.watch.label, event.outcome, event.agentEnd ?? null, event.alreadyMet ?? false]);
		return { service, store, statuses, fired, summary, at: (ms: number) => { clock = 1_000_000 + ms; } };
	}

	test('fires a time watch when its time comes, once, and writes the ledger', async () => {
		const { service, store, summary, at } = create();
		await service.add({ origin: 'voice', label: '会議', trigger: { kind: 'time', at: 1_000_000 + 30 * MINUTE }, action: { kind: 'notify' } });
		at(29 * MINUTE);
		service.tick();
		const before = summary();
		at(30 * MINUTE);
		service.tick();
		service.tick();
		// 台帳の書き込みは順に並べて行う
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepStrictEqual({ before, after: summary(), left: service.list().length, stored: store.watches.length }, {
			before: [],
			after: [['会議', 'met', null, false]],
			left: 0,
			stored: 0,
		});
	});

	test('fires an agent watch when the agent finishes, at once if it already waits, and not while the status cannot be read', async () => {
		const { service, statuses, summary } = create();
		statuses.set('a', 'working');
		statuses.set('b', 'permission');
		statuses.set('c', 'unknown');
		await service.add({ origin: 'voice', label: 'A', trigger: { kind: 'agent', paneToken: 'a', ends: ['finished', 'stopped'] }, action: { kind: 'notify' } });
		await service.add({ origin: 'bot', label: 'B', trigger: { kind: 'agent', paneToken: 'b', ends: ['permission'] }, action: { kind: 'notify' } });
		await service.add({ origin: 'cli', label: 'C', trigger: { kind: 'agent', paneToken: 'c', ends: ['stopped'] }, action: { kind: 'notify' } });
		service.tick();
		statuses.set('a', 'review');
		service.tick();
		assert.deepStrictEqual({ fired: summary(), left: service.list().map(watch => watch.label) }, {
			fired: [['B', 'met', 'permission', true], ['A', 'met', 'finished', false]],
			left: ['C'],
		});
	});

	test('expires a watch that never happens, and keeps the ledger across a restart', async () => {
		const first = create();
		first.statuses.set('a', 'working');
		await first.service.add({ origin: 'voice', label: 'A', trigger: { kind: 'agent', paneToken: 'a', ends: ['finished'] }, action: { kind: 'notify' }, expiresInMs: 10 * MINUTE });
		await first.service.add({ origin: 'voice', label: '会議', trigger: { kind: 'time', at: 1_000_000 + 60 * MINUTE }, action: { kind: 'notify' } });
		await new Promise(resolve => setTimeout(resolve, 0));
		const restarted = create(new MemoryStore(first.store.watches));
		await restarted.service.whenReady();
		restarted.statuses.set('a', 'working');
		restarted.at(11 * MINUTE);
		restarted.service.tick();
		assert.deepStrictEqual({ fired: restarted.summary(), left: restarted.service.list().map(watch => watch.label) }, {
			fired: [['A', 'expired', null, false]],
			left: ['会議'],
		});
	});

	test('lets only one window take each notice, passes it to the phone, and the window channel only touches voice watches', async () => {
		const { service, at } = create();
		const phone: string[] = [];
		disposables.add(paradisSetWatchMobileSink({ notify: (_fired, message) => phone.push(message.body) }));
		const channel = new ParadisWatchesChannel(service);
		const added = await channel.call<IParadisWatch>('ctx', 'add', [{ origin: 'bot', label: '会議', trigger: { kind: 'time', at: 1_000_000 + MINUTE }, action: { kind: 'notify' } }]);
		const botWatch = await service.add({ origin: 'bot', label: 'Bot', trigger: { kind: 'time', at: 1_000_000 + 2 * MINUTE }, action: { kind: 'notify' } }) as IParadisWatch;
		const listed = await channel.call<IParadisWatch[]>('ctx', 'list', []);
		const cancelBot = await channel.call<boolean>('ctx', 'cancel', [botWatch.id]);
		const tooSoon = await channel.call<string>('ctx', 'add', [{ label: 'x', trigger: { kind: 'time', at: 1_000_000 + 1000 }, action: { kind: 'notify' } }]);
		const fired: IParadisWatchFired[] = [];
		disposables.add(service.onDidFire(event => fired.push(event)));
		service.tick();
		at(3 * MINUTE);
		service.tick();
		assert.deepStrictEqual({
			origin: added.origin,
			listed: listed.map(watch => watch.label),
			cancelBot,
			tooSoon,
			claims: [service.claim(fired[0].fireId), service.claim(fired[0].fireId)],
			phone,
		}, {
			origin: 'voice',
			listed: ['会議'],
			cancelBot: false,
			tooSoon: 'tooSoon',
			claims: [true, false],
			phone: ['会議の時間です。', 'Botの時間です。'],
		});
	});
});
