// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import type { TermStreamEvent } from '../../store.js';
import { RexStreams, type RexInput, type RexPaneRef, type RexStreamStatus } from './rexStream.js';

const REF: RexPaneRef = { pcId: 'pc', hostId: 'local', paneId: 'p1' };

function harness(connected = true) {
	const sent: string[] = [];
	const statuses: RexStreamStatus[] = [];
	const transport = {
		connected,
		attach: (ref: RexPaneRef, epoch: number) => { sent.push(`attach ${ref.paneId} ${epoch}`); return transport.connected; },
		detach: (ref: RexPaneRef) => { sent.push(`detach ${ref.paneId}`); },
		input: async (ref: RexPaneRef, input: RexInput, epoch: number, isCurrent: () => boolean) => { sent.push(`input ${ref.paneId} ${epoch} ${isCurrent()} ${JSON.stringify(input)}`); return 'sent' as const; },
	};
	const streams = new RexStreams(transport, (_key, status) => statuses.push(status));
	const events: TermStreamEvent[] = [];
	return { streams, sent, statuses, events, transport, listen: () => streams.subscribe(REF, event => events.push(event)) };
}

describe('RexStreams', () => {
	test('初期画面の前の出力は捨て、欠けたら取り直し、古い世代は捨てる', () => {
		const h = harness();
		h.listen();
		const release = h.streams.hold(REF);
		h.streams.receive(REF, { kind: 'data', epoch: 1, seq: 0, data: 'early' });
		h.streams.receive(REF, { kind: 'snapshot', epoch: 1, seq: 5, data: 'SNAP', cols: 120, rows: 40 });
		h.streams.receive(REF, { kind: 'data', epoch: 1, seq: 6, data: 'a' });
		h.streams.receive(REF, { kind: 'data', epoch: 1, seq: 6, data: 'dup' });
		h.streams.receive(REF, { kind: 'data', epoch: 1, seq: 8, data: 'gap' });
		h.streams.receive(REF, { kind: 'data', epoch: 1, seq: 9, data: 'stale' });
		h.streams.receive(REF, { kind: 'snapshot', epoch: 2, seq: 0, data: 'SNAP2' });
		release();
		expect({ sent: h.sent, events: h.events, statuses: h.statuses }).toEqual({
			sent: ['attach p1 1', 'attach p1 2', 'detach p1'],
			events: [
				{ kind: 'snapshot', data: 'SNAP', cols: 120, rows: 40 },
				{ kind: 'data', data: 'a' },
				{ kind: 'snapshot', data: 'SNAP2' },
			],
			statuses: [
				{ phase: 'attaching', hadSnapshot: false },
				{ phase: 'live', hadSnapshot: true },
				{ phase: 'attaching', hadSnapshot: true },
				{ phase: 'live', hadSnapshot: true },
				{ phase: 'idle', hadSnapshot: true },
			],
		});
	});

	test('後から購読した表示には今までの画面を流す。2 人で開いたら最後の 1 人が手放したときだけ止める', () => {
		const h = harness();
		const first = h.streams.hold(REF);
		const second = h.streams.hold(REF);
		h.streams.receive(REF, { kind: 'snapshot', epoch: 1, data: 'S' });
		h.streams.receive(REF, { kind: 'data', epoch: 1, data: 'd' });
		h.listen();
		first();
		const afterFirst = [...h.sent];
		second();
		expect({ events: h.events, afterFirst, sent: h.sent }).toEqual({
			events: [{ kind: 'snapshot', data: 'S' }, { kind: 'data', data: 'd' }],
			afterFirst: ['attach p1 1'],
			sent: ['attach p1 1', 'detach p1'],
		});
	});

	test('つながっていなければ failed。つなぎ直すと新しい世代で取り直す。閉じたら exit', async () => {
		const h = harness(false);
		h.listen();
		h.streams.hold(REF);
		const offline = h.streams.status(REF);
		const refusedInput = await h.streams.input(REF, { kind: 'keys', data: 'x' });
		h.transport.connected = true;
		h.streams.resyncAll('pc');
		h.streams.resyncAll('other-pc');
		h.streams.receive(REF, { kind: 'snapshot', epoch: 2, data: 'S' });
		const acceptedInput = await h.streams.input(REF, { kind: 'text', text: 'ls', execute: true });
		h.streams.receive(REF, { kind: 'closed' });
		expect({ offline, refusedInput, acceptedInput, status: h.streams.status(REF), sent: h.sent, last: h.events[h.events.length - 1] }).toEqual({
			offline: { phase: 'failed', hadSnapshot: false },
			refusedInput: 'failed',
			acceptedInput: 'sent',
			status: { phase: 'closed', hadSnapshot: true },
			sent: ['attach p1 1', 'attach p1 2', 'input p1 2 true {"kind":"text","text":"ls","execute":true}'],
			last: { kind: 'exit' },
		});
	});
});
