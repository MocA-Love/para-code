/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisParseRexDataHandshake, paradisRexDataHello, paradisRexDataResume, ParadisRexStreamDecoder, ParadisRexStreamEvent } from '../../common/paradisRexStream.js';

const NONCE = '16691901261865071229';
const encoder = new TextEncoder();

/** `GHOSTSNP` の枠（中身は読まないので適当なバイト）。 */
function ghostSnapshot(records: readonly { readonly tag: number; readonly length: number }[]): Uint8Array {
	const parts: number[] = [...encoder.encode('GHOSTSNP'), 1, 0];
	for (const { tag, length } of records) {
		parts.push(tag & 0xff, tag >> 8, length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, length >>> 24, 0, 0, 0, 0);
		for (let i = 0; i < length; i++) {
			parts.push(i % 251);
		}
	}
	return Uint8Array.from(parts);
}

function apc(json: string, nonce = NONCE): string {
	return `\x1b_rex1;${nonce};${json}\x1b\\`;
}

/** バイト列を指定の位置で切って順に流す。 */
function feedSplit(bytes: Uint8Array, cuts: readonly number[]): ParadisRexStreamEvent[] {
	const decoder = new ParadisRexStreamDecoder(NONCE);
	const events: ParadisRexStreamEvent[] = [];
	let start = 0;
	for (const cut of [...cuts, bytes.length]) {
		events.push(...decoder.feed(bytes.subarray(start, cut)));
		start = cut;
	}
	return events;
}

/** 隣り合う出力をつなげて比べやすくする（切れ目は意味を持たない）。 */
function normalize(events: readonly ParadisRexStreamEvent[]): unknown[] {
	const out: unknown[] = [];
	for (const event of events) {
		const last = out[out.length - 1] as { kind?: string; data?: string } | undefined;
		if (event.kind === 'output' && last?.kind === 'output') {
			last.data += event.data;
		} else {
			out.push(event.kind === 'output' ? { kind: 'output', data: event.data } : event);
		}
	}
	return out;
}

suite('ParadisRexStream', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('スナップショットの枠を読み飛ばし、出力と Rex の知らせを分ける（どこで切れても同じ）', () => {
		const snapshot = ghostSnapshot([{ tag: 1, length: 300 }, { tag: 3, length: 70 }, { tag: 6, length: 0 }]);
		const tail = encoder.encode(`${apc('{"type":"resize","cols":120,"rows":40,"owner":null}')}$ 日本語${apc('{"type":"theme","background":"000000"}')}\x1b[31mred${apc('{"type":"resize","cols":1,"rows":1}', '999')}!`);
		const bytes = new Uint8Array(snapshot.length + tail.length);
		bytes.set(snapshot);
		bytes.set(tail, snapshot.length);
		const expected = [
			{ kind: 'snapshot-end' },
			{ kind: 'message', message: { type: 'resize', cols: 120, rows: 40 } },
			{ kind: 'output', data: '$ 日本語' },
			{ kind: 'message', message: { type: 'theme' } },
			// nonce の違う知らせはプログラムが印字したもの。そのまま出力に残す
			{ kind: 'output', data: `\x1b[31mred${apc('{"type":"resize","cols":1,"rows":1}', '999')}!` },
		];
		const results = [
			normalize(feedSplit(bytes, [])),
			normalize(feedSplit(bytes, Array.from({ length: bytes.length - 1 }, (_, i) => i + 1))),
			normalize(feedSplit(bytes, [5, 9, 15, snapshot.length - 3, snapshot.length + 3, snapshot.length + 30, snapshot.length + 62])),
		];
		assert.deepStrictEqual(results, [expected, expected, expected]);
	});

	test('スナップショットで始まらないストリームは最初から出力', () => {
		assert.deepStrictEqual(normalize(feedSplit(encoder.encode('$ ls\r\n'), [1])), [{ kind: 'snapshot-end' }, { kind: 'output', data: '$ ls\r\n' }]);
	});

	test('握手の形', () => {
		const welcome = new Uint8Array(32);
		welcome[0] = 0x81;
		welcome.set(Array.from({ length: 16 }, (_, i) => i + 1), 1);
		new DataView(welcome.buffer).setUint32(20, 60_000, true);
		new DataView(welcome.buffer).setBigUint64(24, BigInt(NONCE), true);
		const parsed = paradisParseRexDataHandshake(welcome);
		const hello = paradisRexDataHello('AAECAwQFBgcICQoLDA0ODw');
		const resume = paradisRexDataResume(Uint8Array.from({ length: 16 }, (_, i) => i), 513);
		assert.deepStrictEqual({
			welcome: parsed.kind === 'welcome' ? { keepMs: parsed.keepMs, nonce: parsed.nonce, token: [...parsed.token] } : parsed,
			reject: paradisParseRexDataHandshake(Uint8Array.from([0x82, 0x07])),
			short: paradisParseRexDataHandshake(Uint8Array.from([0x81])),
			hello: hello === undefined ? undefined : [...hello],
			badTicket: paradisRexDataHello('not base64!'),
			resume: [...resume],
		}, {
			welcome: { keepMs: 60_000, nonce: NONCE, token: Array.from({ length: 16 }, (_, i) => i + 1) },
			reject: { kind: 'reject', reason: 7 },
			short: { kind: 'invalid' },
			hello: [1, ...Array.from({ length: 16 }, (_, i) => i)],
			badTicket: undefined,
			resume: [2, ...Array.from({ length: 16 }, (_, i) => i), 1, 2, 0, 0, 0, 0, 0, 0],
		});
	});
});
