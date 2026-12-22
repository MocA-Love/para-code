// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test } from 'vitest';
import { paradisParseRexClientMessage, paradisParseRexServerMessage } from '@para/protocol';
import { rexFitNoticeCopy, rexFitNoticeOf, rexFitsToPhone, rexFitTakesOver, rexFitYieldOf } from './rexFit.js';
import { rexStateFromList } from './rexWireMap.js';

const PANE = 'rex:local|block:aaa';

describe('rexFitsToPhone', () => {
	test('PC が対応していて設定がオンなら、譲るか断られるまで、表示している間はスマホの大きさにする', () => {
		const base = { pcSupportsFit: true, listFit: true, paneState: 'live' as const, status: undefined };
		expect({
			live: rexFitsToPhone(base),
			self: rexFitsToPhone({ ...base, status: { holder: 'self', cols: 50, rows: 20 } }),
			// 切断・つなぎ直しの間も形を保つ（字の大きさを跳ねさせない）
			down: rexFitsToPhone({ ...base, paneState: 'down' }),
			viewOnly: rexFitsToPhone({ ...base, paneState: 'view' }),
			oldPc: rexFitsToPhone({ ...base, pcSupportsFit: false }),
			settingOff: rexFitsToPhone({ ...base, listFit: false }),
			mac: rexFitsToPhone({ ...base, status: { holder: 'mac' } }),
			device: rexFitsToPhone({ ...base, status: { holder: 'device' } }),
			failed: rexFitsToPhone({ ...base, status: { holder: 'none', reason: 'failed' } }),
			released: rexFitsToPhone({ ...base, status: { holder: 'none' } }),
		}).toEqual({
			live: true, self: true, down: true, viewOnly: false, oldPc: false, settingOff: false,
			mac: false, device: false, failed: false, released: true,
		});
	});

	test('譲った相手だけを読む', () => {
		expect((['self', 'device', 'mac', 'other', 'none'] as const).map(holder => rexFitYieldOf({ holder }))).toEqual([undefined, 'device', 'mac', 'other', undefined]);
	});
});

describe('rexFitNoticeOf', () => {
	test('譲ったときと合わせられなかったときだけ案内を出す（設定がオフ・見るだけ・やめた、では出さない）', () => {
		expect({
			mac: rexFitNoticeOf({ holder: 'mac' }),
			failed: rexFitNoticeOf({ holder: 'none', reason: 'failed' }),
			others: [undefined, { holder: 'self' as const }, { holder: 'none' as const }, { holder: 'none' as const, reason: 'off' as const }, { holder: 'none' as const, reason: 'read-only' as const }].map(rexFitNoticeOf),
			title: rexFitNoticeCopy('failed').title,
		}).toEqual({
			mac: 'mac',
			failed: 'failed',
			others: [undefined, undefined, undefined, undefined, undefined],
			title: 'スマホの大きさにできませんでした',
		});
	});
});

describe('rexFitTakesOver', () => {
	test('選び直したときと、前面に戻ったときに取り直す。戻っただけなら別の端末からは取らない', () => {
		expect({
			plain: rexFitTakesOver({ chosen: false, returned: false, status: { holder: 'mac' } }),
			chosen: rexFitTakesOver({ chosen: true, returned: false, status: { holder: 'device' } }),
			returnedMac: rexFitTakesOver({ chosen: false, returned: true, status: { holder: 'mac' } }),
			returnedSelf: rexFitTakesOver({ chosen: false, returned: true, status: { holder: 'self' } }),
			returnedDevice: rexFitTakesOver({ chosen: false, returned: true, status: { holder: 'device' } }),
		}).toEqual({ plain: false, chosen: true, returnedMac: true, returnedSelf: true, returnedDevice: false });
	});
});

describe('rex.fit.v1 の取り決め', () => {
	test('rex-fit は寸法を丸め、takeover は true のときだけ残す。rex-fit-state の知らない holder は none', () => {
		expect({
			fit: paradisParseRexClientMessage({ t: 'rex-fit', pane: PANE, epoch: 2, cols: 5, rows: 900, takeover: 'yes' }),
			takeover: paradisParseRexClientMessage({ t: 'rex-fit', pane: PANE, epoch: 2, cols: 60, rows: 20, takeover: true }),
			badSize: paradisParseRexClientMessage({ t: 'rex-fit', pane: PANE, epoch: 2, cols: 1.5, rows: 20 }),
			unfit: paradisParseRexClientMessage({ t: 'rex-unfit', pane: PANE }),
			state: paradisParseRexServerMessage({ t: 'rex-fit-state', pane: PANE, epoch: 2, holder: 'self', cols: 60, rows: 20 }),
			unknown: paradisParseRexServerMessage({ t: 'rex-fit-state', pane: PANE, epoch: 2, holder: 'tablet', reason: 'later' }),
		}).toEqual({
			fit: { t: 'rex-fit', pane: PANE, epoch: 2, cols: 20, rows: 200 },
			takeover: { t: 'rex-fit', pane: PANE, epoch: 2, cols: 60, rows: 20, takeover: true },
			badSize: undefined,
			unfit: { t: 'rex-unfit', pane: PANE },
			state: { t: 'rex-fit-state', pane: PANE, epoch: 2, holder: 'self', cols: 60, rows: 20 },
			unknown: { t: 'rex-fit-state', pane: PANE, epoch: 2, holder: 'none' },
		});
	});

	test('一覧の fit は status が ok のときだけ読む', () => {
		const read = (raw: object) => {
			const message = paradisParseRexServerMessage({ t: 'rex-list', rev: 1, hosts: [], ...raw });
			return message?.t === 'rex-list' ? rexStateFromList(message).fit : 'not a list';
		};
		expect([read({ status: 'ok', access: 'input', fit: true }), read({ status: 'ok', access: 'input' }), read({ status: 'off', fit: true })]).toEqual([true, undefined, undefined]);
	});
});
