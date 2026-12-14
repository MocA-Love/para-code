/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisSentryEnvelope } from '../../common/paradisSentryEnvelope.js';
import { createParadisGatedTransport, IParadisSentryGateRecord, IParadisSentryTransport, ParadisSentryGate } from '../../common/paradisSentryGate.js';

class RecordingTransport implements IParadisSentryTransport {
	readonly sent: ParadisSentryEnvelope[] = [];
	send(envelope: ParadisSentryEnvelope): Promise<unknown> {
		this.sent.push(envelope);
		return Promise.resolve({});
	}
	flush(): Promise<boolean> {
		return Promise.resolve(true);
	}
}

function errorEnvelope(): ParadisSentryEnvelope {
	return [{}, [[{ type: 'event' }, { message: 'boom' }]]];
}

function transactionEnvelope(): ParadisSentryEnvelope {
	return [{}, [[{ type: 'transaction' }, { transaction: 'para.healthBeacon.snapshot' }]]];
}

suite('ParadisSentryGate', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('holds envelopes until the level is known, then follows every change of it', async () => {
		const gate = new ParadisSentryGate();
		const network = new RecordingTransport();
		const records: IParadisSentryGateRecord[] = [];
		const transport = createParadisGatedTransport({ gate, network, record: record => records.push(record), now: () => 0 });

		const waiting = transport.send(errorEnvelope());
		await Promise.resolve();
		assert.strictEqual(network.sent.length, 0);
		gate.setLevel('error');
		await waiting;
		await transport.send(transactionEnvelope());
		gate.setLevel('off');
		await transport.send(errorEnvelope());
		gate.setLevel('all');
		await transport.send(transactionEnvelope());

		assert.deepStrictEqual(network.sent.map(envelope => envelope[1][0][0].type), ['event', 'transaction']);
		assert.deepStrictEqual(records.map(record => [record.level, record.outcome]), [['error', 'sent'], ['error', 'blocked'], ['off', 'blocked'], ['all', 'sent']]);
	});

	test('falls back to crash reports only when the level is never read', async () => {
		const gate = new ParadisSentryGate(1);
		const network = new RecordingTransport();
		const transport = createParadisGatedTransport({ gate, network });
		await transport.send(errorEnvelope());
		await transport.send([{}, [[{ type: 'event' }, { platform: 'native' }]]]);
		assert.deepStrictEqual(network.sent.map(envelope => (envelope[1][0][1] as { platform?: string }).platform), ['native']);
	});

	test('in capture mode writes what would be sent and never reaches a network transport', async () => {
		const gate = new ParadisSentryGate();
		gate.setLevel('all');
		const captured: IParadisSentryGateRecord[] = [];
		const transport = createParadisGatedTransport({ gate, network: undefined, capture: record => { captured.push(record); } });
		await transport.send([{}, [[{ type: 'event' }, { message: 'mail alice@example.test', user: { email: 'alice@example.test' } }]]]);
		assert.deepStrictEqual(captured.map(record => [record.outcome, record.decision.envelope?.[1][0][1]]), [['captured', { message: 'mail [email]' }]]);
		assert.strictEqual(await transport.flush(), true);
	});

	test('a failing record listener does not stop sending', async () => {
		const gate = new ParadisSentryGate();
		gate.setLevel('error');
		const network = new RecordingTransport();
		const transport = createParadisGatedTransport({ gate, network, record: () => { throw new Error('listener'); } });
		await transport.send(errorEnvelope());
		assert.strictEqual(network.sent.length, 1);
	});
});
