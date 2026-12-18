// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import {
	PARADIS_REX_TERMINAL_CAPABILITY,
	paradisIsRexMessageType,
	paradisIsRexPaneKey,
	paradisParseRexClientMessage,
	paradisParseRexPaneKey,
	paradisParseRexServerMessage,
	paradisRexPaneKey,
} from '../src/rex.js';
import { decodeBinaryTerminalData, encodeBinaryTerminalData } from '../src/terminalData.js';
import { ParadisMobileCapability, PARADIS_MOBILE_PC_CAPABILITIES } from '../../../src/vs/paradis/contrib/mobileRelay/common/paradisMobileCompat.js';

const BLOCK = 'block:01a28921-8d77-7a6b-a8a5-054e9765bc9f';
const PANE = paradisRexPaneKey('local', BLOCK);

describe('rex contract', () => {
	test('capability and pane keys', () => {
		expect({
			capability: PARADIS_REX_TERMINAL_CAPABILITY,
			pcAdvertises: PARADIS_MOBILE_PC_CAPABILITIES.includes(ParadisMobileCapability.RexTerminal),
			sameName: ParadisMobileCapability.RexTerminal,
			pane: PANE,
			parsed: paradisParseRexPaneKey(PANE),
			isRex: [paradisIsRexPaneKey(PANE), paradisIsRexPaneKey('term-1'), paradisIsRexMessageType('rex-list'), paradisIsRexMessageType('data')],
			bad: ['rex:local|session:abc', 'rex:LOCAL|' + BLOCK, 'rex:local', 'local|' + BLOCK, 'rex:local|block:a b'].map(paradisParseRexPaneKey),
		}).toEqual({
			capability: 'rex.terminal.v1',
			pcAdvertises: true,
			sameName: 'rex.terminal.v1',
			pane: `rex:local|${BLOCK}`,
			parsed: { hostId: 'local', blockId: BLOCK },
			isRex: [true, false, true, false],
			bad: [undefined, undefined, undefined, undefined, undefined],
		});
	});

	test('reads what the app sends', () => {
		expect([
			{ t: 'rex-watch', on: true },
			{ t: 'rex-open', pane: PANE, epoch: 3, dataEncoding: 'terminal-binary-v1' },
			{ t: 'rex-ack', pane: PANE, epoch: 3, seq: 10 },
			{ t: 'rex-close', pane: PANE },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i1', text: '日本語' },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i2', key: { name: 'up' } },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i3', key: { name: 'c', ctrl: true, alt: false } },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i4', paste: 'a\nb' },
		].map(paradisParseRexClientMessage)).toEqual([
			{ t: 'rex-watch', on: true },
			{ t: 'rex-open', pane: PANE, epoch: 3, dataEncoding: 'terminal-binary-v1' },
			{ t: 'rex-ack', pane: PANE, epoch: 3, seq: 10 },
			{ t: 'rex-close', pane: PANE },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i1', text: '日本語' },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i2', key: { name: 'up' } },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i3', key: { name: 'c', ctrl: true } },
			{ t: 'rex-input', pane: PANE, epoch: 3, id: 'i4', paste: 'a\nb' },
		]);
	});

	test('refuses app messages of the wrong shape', () => {
		expect([
			{ t: 'rex-open', pane: PANE, epoch: 1 },
			{ t: 'rex-open', pane: 'term-1', epoch: 1, dataEncoding: 'terminal-binary-v1' },
			{ t: 'rex-ack', pane: PANE, epoch: -1, seq: 0 },
			{ t: 'rex-input', pane: PANE, epoch: 1, id: 'x', text: 'a', key: { name: 'up' } },
			{ t: 'rex-input', pane: PANE, epoch: 1, id: 'x' },
			{ t: 'rex-input', pane: PANE, epoch: 1, id: 'x', text: '' },
			{ t: 'rex-input', pane: PANE, epoch: 1, id: 'x', key: { name: 'meta' } },
			{ t: 'rex-input', pane: PANE, epoch: 1, id: '', text: 'a' },
			{ t: 'rex-unknown' },
		].map(paradisParseRexClientMessage)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});

	test('reads what the PC sends and keeps unknown values safe', () => {
		const list = {
			t: 'rex-list', rev: 2, status: 'ok', access: 'view', rexVersion: '1.0.1', future: 1,
			hosts: [{
				hostId: 'local', label: 'Mac', sessions: [{
					sessionId: 'session:1', label: 'work',
					windows: [{ windowId: 'window:1', label: 'editor', active: true, panes: [{ pane: PANE, blockId: BLOCK, label: 'shell', focused: true, state: 'blocked', waitKind: 'question', title: 'vim' }, { pane: 'bad' }] }],
				}],
			}],
		};
		expect([
			list,
			{ t: 'rex-list', rev: 3, status: 'new-status', hosts: list.hosts },
			{ t: 'rex-opened', pane: PANE, epoch: 1, access: 'input', cols: 120, rows: 40 },
			{ t: 'rex-closed', pane: PANE, epoch: 1, reason: 'someday' },
			{ t: 'rex-input-result', pane: PANE, id: 'i1', ok: false, code: 'read-only' },
			{ t: 'rex-input-result', pane: PANE, id: 'i2', ok: true },
		].map(paradisParseRexServerMessage)).toEqual([
			{
				t: 'rex-list', rev: 2, status: 'ok', access: 'view', rexVersion: '1.0.1',
				hosts: [{
					hostId: 'local', label: 'Mac', sessions: [{
						sessionId: 'session:1', label: 'work',
						windows: [{ windowId: 'window:1', label: 'editor', active: true, panes: [{ pane: PANE, blockId: BLOCK, label: 'shell', focused: true, state: 'blocked', waitKind: 'question', title: 'vim' }] }],
					}],
				}],
			},
			{ t: 'rex-list', rev: 3, status: 'error', hosts: [] },
			{ t: 'rex-opened', pane: PANE, epoch: 1, access: 'input', cols: 120, rows: 40 },
			{ t: 'rex-closed', pane: PANE, epoch: 1, reason: 'failed' },
			{ t: 'rex-input-result', pane: PANE, id: 'i1', ok: false, code: 'read-only' },
			{ t: 'rex-input-result', pane: PANE, id: 'i2', ok: true },
		]);
	});

	test('output uses the terminal binary data form with a rex pane key', () => {
		const bytes = encodeBinaryTerminalData({ terminalKey: PANE, epoch: 1, seq: 0, snapshot: true, cols: 80, rows: 24, unicode: '11' }, '\x1b[0m日本語');
		expect(bytes === undefined ? undefined : decodeBinaryTerminalData(bytes)).toEqual({ terminalKey: PANE, epoch: 1, seq: 0, snapshot: true, cols: 80, rows: 24, unicode: '11', t: 'data', data: '\x1b[0m日本語' });
	});
});
