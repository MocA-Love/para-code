// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { paradisParseRexServerMessage, type IParadisRexListMessage } from '@para/protocol';
import { rexClosedFrame, rexInputBodies, rexStateFromList } from './rexWireMap.js';

function list(raw: object): IParadisRexListMessage {
	const message = paradisParseRexServerMessage({ t: 'rex-list', rev: 1, hosts: [], ...raw });
	if (message?.t !== 'rex-list') {
		throw new Error('not a list');
	}
	return message;
}

const PANE_A = 'rex:local|block:aaa';
const PANE_B = 'rex:local|block:bbb';
const PANE_C = 'rex:local|block:ccc';

describe('rexStateFromList', () => {
	test('一覧をホスト → セッション → ウィンドウ → ペインにし、題名が無ければブロックの名前を使う。ウィンドウの外のペインも並べる', () => {
		expect(rexStateFromList(list({
			status: 'ok', access: 'input', rexVersion: '1.0.1',
			hosts: [{
				hostId: 'local', label: 'studio', sessions: [{
					sessionId: 'session:1', label: 'build',
					windows: [{ windowId: 'window:1', label: 'editor', active: true, panes: [
						{ pane: PANE_A, blockId: 'block:aaa', label: 'vim', title: 'vim src/app.ts', focused: true },
						{ pane: PANE_B, blockId: 'block:bbb', label: 'shell', focused: false },
					] }],
					detached: [{ pane: PANE_C, blockId: 'block:ccc', label: 'shell', title: '  ', focused: false }],
				}],
			}],
		}))).toEqual({
			enabled: true, access: 'input', server: 'running', version: '1.0.1',
			hosts: [{
				id: 'local', name: 'studio', local: true, sessions: [{
					id: 'session:1', name: 'build', windows: [
						{ id: 'window:1', name: 'editor', panes: [{ id: PANE_A, title: 'vim src/app.ts', command: 'vim' }, { id: PANE_B, title: 'shell', command: 'shell' }] },
						{ id: 'detached:session:1', name: 'ウィンドウの外', panes: [{ id: PANE_C, title: 'shell', command: 'shell' }] },
					],
				}],
			}],
		});
	});

	test('status ごとの読み替え（access が無ければ見るだけとみなす）', () => {
		const pick = (status: string, extra: object = {}) => {
			const state = rexStateFromList(list({ status, ...extra }));
			return { enabled: state.enabled, access: state.access, server: state.server };
		};
		expect({
			ok: pick('ok'),
			off: pick('off'),
			denied: pick('denied'),
			notRunning: pick('not-running', { access: 'input' }),
			outdated: pick('outdated', { access: 'input' }),
			error: pick('error', { access: 'input' }),
			unknown: pick('something-new', { access: 'input' }),
		}).toEqual({
			ok: { enabled: true, access: 'view', server: 'running' },
			off: { enabled: false, access: 'view', server: 'running' },
			denied: { enabled: true, access: 'none', server: 'running' },
			notRunning: { enabled: true, access: 'input', server: 'not-found' },
			outdated: { enabled: true, access: 'input', server: 'too-old' },
			error: { enabled: true, access: 'input', server: 'error' },
			unknown: { enabled: true, access: 'input', server: 'error' },
		});
	});
});

describe('rexInputBodies', () => {
	test('入力欄の 1 行は打った文字＋Enter、複数行は貼り付け＋Enter、キーの列は生のバイト列、Enter と矢印は名前付きのキー', () => {
		expect({
			execute: rexInputBodies({ kind: 'text', text: 'npm test\n', execute: true }),
			enterless: rexInputBodies({ kind: 'text', text: 'echo 日本語', execute: false }),
			multiline: rexInputBodies({ kind: 'text', text: 'a\nb', execute: true }),
			enter: rexInputBodies({ kind: 'keys', data: '\r' }),
			ctrlC: rexInputBodies({ kind: 'keys', data: '\u0003' }),
			empty: rexInputBodies({ kind: 'keys', data: '' }),
			arrow: rexInputBodies({ kind: 'arrow', key: 'up' }),
		}).toEqual({
			execute: [{ text: 'npm test' }, { key: { name: 'enter' } }],
			enterless: [{ text: 'echo 日本語' }],
			multiline: [{ paste: 'a\nb' }, { key: { name: 'enter' } }],
			enter: [{ key: { name: 'enter' } }],
			ctrlC: [{ data: '\u0003' }],
			empty: [],
			arrow: [{ key: { name: 'up' } }],
		});
	});
});

describe('rexClosedFrame', () => {
	test('ペインが無くなった理由は「閉じた」、それ以外は取り直せる失敗', () => {
		const reasons = ['exited', 'closed', 'not-found', 'disconnected', 'revoked', 'off', 'denied', 'not-running', 'outdated', 'failed'] as const;
		expect(Object.fromEntries(reasons.map(reason => [reason, rexClosedFrame(reason, 3).kind]))).toEqual({
			exited: 'closed', closed: 'closed', 'not-found': 'closed',
			disconnected: 'failed', revoked: 'failed', off: 'failed', denied: 'failed', 'not-running': 'failed', outdated: 'failed', failed: 'failed',
		});
	});
});
