/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { generateMobileIdentity } from '../../common/paradisMobileCrypto.js';
import { ParadisMobilePairingEvent } from '../../common/paradisMobileRelay.js';
import { PARADIS_PAIRING_TTL_MS, ParadisPairingAttempt } from '../../common/paradisMobilePairingOffer.js';
import { toBase64Url } from '../../common/paradisMobileProtocol.js';
import { ParadisMobileRelayService } from '../../node/paradisMobileRelayService.js';

interface IPairingFixture {
	pairing: ParadisPairingAttempt | undefined;
	readonly state: { mobiles: { readonly mobileId: string; readonly name: string; readonly pubKey: string }[] };
	socket: { readyState: number; send(text: string): void } | undefined;
	save(): Promise<void>;
	onControl(text: string): Promise<void>;
	approvePairing(pairId: string): Promise<void>;
	cancelPairing(pairId?: string): Promise<void>;
}

suite('ParadisMobileRelayService pairing', () => {
	const store: Pick<DisposableStore, 'add'> = ensureNoDisposablesAreLeakedInTestSuite();

	const key = (fill: number) => new Uint8Array(32).fill(fill);

	/** リレーとの接続と保存だけを差し替えたサービス。リレーの知らせは本物と同じ入口（onControl）から入れる。 */
	async function createFixture() {
		const sent: string[] = [];
		const events: ParadisMobilePairingEvent[] = [];
		const emitter = store.add(new Emitter<ParadisMobilePairingEvent>());
		store.add(emitter.event(event => events.push(event)));
		const service = Object.assign(Object.create(ParadisMobileRelayService.prototype) as object, {
			identity: await generateMobileIdentity(),
			state: { mobiles: [] },
			socket: { readyState: 1, send: (text: string) => sent.push(JSON.parse(text).type) },
			logService: new NullLogService(),
			_onPairingEvent: emitter,
			_onDidChangeStatus: { fire: () => undefined },
			save: async () => undefined,
			snapshot: () => undefined,
			updateEagerTailing: () => undefined,
		}) as unknown as IPairingFixture;
		return {
			service, sent, events,
			begin: (pairId: string, startedAt = Date.now()) => { service.pairing = new ParadisPairingAttempt(pairId, key(9), startedAt); },
			request: (pairId: string, fill: number, name = 'Phone') => service.onControl(JSON.stringify({
				type: 'pairing-msg', pairId, data: toBase64Url(new TextEncoder().encode(JSON.stringify({ pub: toBase64Url(key(fill)), name }))),
			})),
			paired: (mobileId: string) => service.onControl(JSON.stringify({ type: 'paired', deviceId: 'device', mobileId, mobileToken: '' })),
			mobiles: () => service.state.mobiles.map(mobile => [mobile.mobileId, mobile.name, mobile.pubKey === toBase64Url(key(1)) ? 'first key' : 'other key']),
		};
	}

	const failed = (promise: Promise<void>) => promise.then(() => false, () => true);

	test('registers the approved phone once, and names the pairing in every event', async () => {
		const { service, sent, events, begin, request, paired, mobiles } = await createFixture();
		begin('pair-1');
		await request('pair-1', 1);
		await request('pair-1', 2, 'Another');
		await service.approvePairing('pair-1');
		await paired('mobile-1');
		await paired('mobile-2');
		assert.deepStrictEqual({ sent, mobiles: mobiles(), events: events.map(event => [event.kind, event.pairId]), waiting: service.pairing !== undefined }, {
			sent: ['pairing-approve'], mobiles: [['mobile-1', 'Phone', 'first key']], events: [['awaiting-approval', 'pair-1'], ['paired', 'pair-1']], waiting: false,
		});
	});

	test('registers nothing before the approval, after a rejection, or for a pairing that was started over', async () => {
		const before = await createFixture();
		before.begin('pair-1');
		await before.request('pair-1', 1);
		await before.paired('mobile-1');
		const beforeApproval = before.mobiles();
		// 承認の前の知らせは捨てるだけで、その後のふつうの承認は通る
		await before.service.approvePairing('pair-1');
		await before.paired('mobile-1');

		const rejected = await createFixture();
		rejected.begin('pair-1');
		await rejected.request('pair-1', 1);
		await rejected.service.cancelPairing('pair-1');
		const approveAfterReject = await failed(rejected.service.approvePairing('pair-1'));
		await rejected.paired('mobile-1');

		const restarted = await createFixture();
		restarted.begin('pair-1');
		await restarted.request('pair-1', 1);
		await restarted.service.approvePairing('pair-1');
		restarted.begin('pair-2');
		await restarted.request('pair-2', 2);
		await restarted.paired('mobile-1');
		// 前のペアリングのダイアログの答えで、新しいペアリングを承認しない
		const staleApproval = await failed(restarted.service.approvePairing('pair-1'));
		await restarted.paired('mobile-1');

		assert.deepStrictEqual({ beforeApproval, afterApproval: before.mobiles().length, approveAfterReject, rejected: rejected.mobiles(), staleApproval, restarted: restarted.mobiles() }, {
			beforeApproval: [], afterApproval: 1, approveAfterReject: true, rejected: [], staleApproval: true, restarted: [],
		});
	});

	test('one approval registers one phone even when a second result arrives while the first is being saved', async () => {
		const { service, begin, request, paired, mobiles } = await createFixture();
		const saved = new DeferredPromise<void>();
		service.save = () => saved.p;
		begin('pair-1');
		await request('pair-1', 1);
		await service.approvePairing('pair-1');
		const first = paired('mobile-1');
		const second = paired('mobile-2');
		// 保存を待つ間に始めたペアリングは、保存が終わっても残る
		begin('pair-2');
		saved.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual({ mobiles: mobiles().map(([id]) => id), waiting: service.pairing?.pairId }, { mobiles: ['mobile-1'], waiting: 'pair-2' });
	});

	test('refuses an approval that is too late or cannot reach the relay, and does not count it as approved', async () => {
		const late = await createFixture();
		late.begin('pair-1', Date.now() - PARADIS_PAIRING_TTL_MS);
		await late.request('pair-1', 1);
		const lateFailed = await failed(late.service.approvePairing('pair-1'));
		await late.paired('mobile-1');

		const offline = await createFixture();
		offline.begin('pair-1');
		await offline.request('pair-1', 1);
		offline.service.socket = undefined;
		const offlineFailed = await failed(offline.service.approvePairing('pair-1'));
		await offline.paired('mobile-1');

		assert.deepStrictEqual({ lateFailed, late: late.mobiles(), lateSent: late.sent, offlineFailed, offline: offline.mobiles() }, { lateFailed: true, late: [], lateSent: [], offlineFailed: true, offline: [] });
	});

	test('does not add another key under the id of a phone that is already registered', async () => {
		const { service, begin, request, paired, mobiles } = await createFixture();
		begin('pair-1');
		await request('pair-1', 1);
		await service.approvePairing('pair-1');
		await paired('mobile-1');
		begin('pair-2');
		await request('pair-2', 2);
		await service.approvePairing('pair-2');
		await paired('mobile-1');
		assert.deepStrictEqual(mobiles(), [['mobile-1', 'Phone', 'first key']]);
	});
});
