// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { decodeNotify, decodeNotifyControl, encodeNotify, encodeNotifyDismiss, encodeNotifyDismissed, type NotifyPayload } from '../src/notify.js';

describe('notify codec', () => {
	test('roundtrips a full payload', () => {
		const payload: NotifyPayload = {
			kind: 'agent-question', id: 'n1', title: 'claude — para-code', body: '確認を求めています',
			ws: '1:repo:1', terminalId: 2, terminalKey: 'terminal-key', windowId: 1, at: 1783000000000,
		};
		const decoded = decodeNotify(encodeNotify(payload));
		expect(decoded).toEqual(payload);
	});

	test('roundtrips without optional fields', () => {
		const payload: NotifyPayload = { kind: 'disconnected', id: 'n2', title: 'PC', body: 'オフラインになりました', at: 1783000000001 };
		const decoded = decodeNotify(encodeNotify(payload));
		expect(decoded.ws).toBeUndefined();
		expect(decoded.terminalId).toBeUndefined();
		expect(decoded.kind).toBe('disconnected');
	});

	test('marks a per-item dismiss as opened; old decoders ignore the flag', () => {
		expect([
			JSON.parse(new TextDecoder().decode(encodeNotifyDismiss('n1', { opened: true }))),
			JSON.parse(new TextDecoder().decode(encodeNotifyDismiss('n1'))),
			decodeNotifyControl(encodeNotifyDismiss('n1', { opened: true })),
		]).toEqual([{ t: 'dismiss', id: 'n1', opened: true }, { t: 'dismiss', id: 'n1' }, { t: 'dismiss', id: 'n1' }]);
	});

	test('reads the W2-27 dismiss tags, keeping only well-formed ones', () => {
		const tag = 'a'.repeat(32);
		const raw = { kind: 'agent-done', id: 'n3', title: 't', body: 'b', at: 1, dismiss: [tag, 'NOT-HEX', 5, 'b'.repeat(31)] };
		expect([
			decodeNotify(new TextEncoder().encode(JSON.stringify(raw))).dismiss,
			decodeNotify(new TextEncoder().encode(JSON.stringify({ ...raw, dismiss: ['x'] }))).dismiss,
		]).toEqual([[tag], undefined]);
	});

	test('reads the notify.content.v1 fields, dropping unknown or oversized values', () => {
		const raw = { kind: 'agent-done', id: 'n4', title: 't', body: '完了: 終わりました', at: 1, category: 'done', agent: 'codex', tab: 'monitor', detail: '## 結果\n- ok', interactionId: 'toolu_1', approvalKind: 'plan' };
		expect([
			decodeNotify(new TextEncoder().encode(JSON.stringify(raw))),
			decodeNotify(new TextEncoder().encode(JSON.stringify({ ...raw, category: 'bogus', agent: 'gpt', tab: 'x'.repeat(101), detail: 'd'.repeat(8001), interactionId: '', approvalKind: 'bogus' }))),
		]).toEqual([
			raw,
			{ kind: 'agent-done', id: 'n4', title: 't', body: '完了: 終わりました', at: 1 },
		]);
	});

	test('keeps the four agent kinds the PC sends, dropping anything else', () => {
		const raw = { kind: 'agent-done', id: 'n5', title: 't', body: 'b', at: 1, category: 'done' };
		expect(['claude', 'codex', 'opencode', 'antigravity', 'gemini', 'constructor', '', 7].map(agent =>
			decodeNotify(new TextEncoder().encode(JSON.stringify({ ...raw, agent }))).agent,
		)).toEqual(['claude', 'codex', 'opencode', 'antigravity', undefined, undefined, undefined, undefined]);
	});

	test('rejects malformed / unknown kind', () => {
		expect(() => decodeNotify(new TextEncoder().encode('{"kind":"bogus","id":"x","title":"a","body":"b","at":1}'))).toThrow();
		expect(() => decodeNotify(new TextEncoder().encode('not json'))).toThrow();
	});
});

describe('notify control messages (dismiss sync)', () => {
	test('roundtrips a dismiss message', () => {
		expect(decodeNotifyControl(encodeNotifyDismiss('n1'))).toEqual({ t: 'dismiss', id: 'n1' });
	});

	test('roundtrips a dismissed message', () => {
		expect(decodeNotifyControl(encodeNotifyDismissed('n1'))).toEqual({ t: 'dismissed', id: 'n1' });
	});

	test('decodes a dismissed-token message', () => {
		// PC が送る形（PC 側の自前の実装と同じ JSON）
		expect(decodeNotifyControl(new TextEncoder().encode(JSON.stringify({ t: 'dismissed-token', token: 'tok-1' })))).toEqual({ t: 'dismissed-token', token: 'tok-1' });
	});

	test('does not mistake a NotifyPayload for a control message', () => {
		const payload: NotifyPayload = { kind: 'agent-question', id: 'n1', title: 't', body: 'b', at: 1 };
		expect(decodeNotifyControl(encodeNotify(payload))).toBeUndefined();
	});

	test('returns undefined for malformed / unrelated JSON', () => {
		expect(decodeNotifyControl(new TextEncoder().encode('not json'))).toBeUndefined();
		expect(decodeNotifyControl(new TextEncoder().encode('{"t":"prefs","agentDone":true}'))).toBeUndefined();
	});
});
