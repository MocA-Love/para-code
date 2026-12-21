// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import { describe, expect, test, vi } from 'vitest';

// time.ts はフック（useNow）のために react-native を読む。使うのは純粋な formatRelativeTime だけなので差し替える。
vi.mock('../../hooks/useAppIsActive.js', () => ({ useAppIsActive: () => true }));
import { batteryLine, formatCost, newSpaceTarget, pcCardCounts, pcConnectionLine, pcCountState, statScopeNote, totalAttention, totalRunning } from './homeSummary.js';
import { lastSessionSubtitle, parseLastSession } from './lastSession.js';
import type { ConnectionKind } from '../../ui/statusColors.js';

const pc = (id: string, waiting: number, online = true, running = 0) => ({ id, connection: online ? 'online' : 'offline', pcOnline: online, workspaces: 3, waiting, running });

describe('統計カード', () => {
	test('要対応はつながっている PC だけを足す', () => {
		expect(totalAttention([pc('a', 2), pc('b', 1), pc('c', 5, false)])).toBe(3);
		expect(totalAttention([{ ...pc('a', 2), pcOnline: false }])).toBe(0);
	});

	test('実行中も全 PC の合計で、つながっている PC だけを足す（見ていない PC も含む）', () => {
		expect(totalRunning([pc('a', 0, true, 2), pc('b', 1, true, 3), pc('c', 0, false, 4)])).toBe(5);
		expect(totalRunning([{ ...pc('a', 0, true, 2), pcOnline: false }])).toBe(0);
	});

	test('合計に足すのは、つながっていて版が合う PC だけ。つなぎ中・更新が必要・未接続を分ける', () => {
		expect([
			pcCountState(pc('a', 0)),
			pcCountState({ ...pc('a', 0), connection: 'connecting', pcOnline: false }),
			pcCountState({ ...pc('a', 0), connection: 'handshaking', pcOnline: false }),
			pcCountState({ ...pc('a', 0), updateRequired: 'app' }),
			pcCountState(pc('a', 0, false)),
			pcCountState({ ...pc('a', 0), pcOnline: false }),
			// 資格を拒まれた PC は確認の間だけ「接続しています」になるが、つなぎ中には数えない。
			pcCountState({ ...pc('a', 0), connection: 'connecting', pcOnline: false, pairingRejected: true }),
		]).toEqual(['counted', 'connecting', 'connecting', 'updateRequired', 'unconnected', 'unconnected', 'unconnected']);
		expect(totalAttention([pc('a', 2), { ...pc('b', 3), updateRequired: 'pc' }])).toBe(2);
	});

	test('カードの下の1行は、PC があれば必ず範囲を言い、つなぎ中を「未接続」と言わない', () => {
		expect([
			statScopeNote([pc('a', 0)]),
			statScopeNote([pc('a', 0), pc('b', 0)]),
			statScopeNote([pc('a', 0), pc('b', 0), pc('c', 0, false)]),
			statScopeNote([pc('a', 0), { ...pc('b', 0), connection: 'connecting', pcOnline: false }]),
			statScopeNote([{ ...pc('a', 0), updateRequired: 'pc' }, pc('c', 0, false), pc('d', 0, false)]),
			statScopeNote([]),
		]).toEqual([
			'1台の合計',
			'2台の合計',
			'2台の合計 · 1台は未接続',
			'1台の合計 · 1台は接続中…',
			'1台は更新が必要 · 2台は未接続',
			undefined,
		]);
	});

	test('コストは小数2桁、取れていなければダッシュ', () => {
		expect(formatCost(1.5)).toBe('$1.50');
		expect(formatCost(undefined)).toBe('—');
		expect(formatCost(Number.NaN)).toBe('—');
		expect([formatCost(0, true), formatCost(1.5, true), formatCost(undefined, true)]).toEqual(['単価不明', '$1.50', '—']);
	});
});

describe('PC のカード', () => {
	test('いま見ている PC は状態ごとに数え、0 の状態は出さない', () => {
		const counts = pcCardCounts(pc('a', 1), [
			{ terminalKey: '1', agent: true, agentStatus: 'permission' },
			{ terminalKey: '2', agent: true, agentStatus: 'working' },
			{ terminalKey: '3', agent: true },
			{ terminalKey: '4', agent: true },
			{ terminalKey: '5', agent: false },
			{ terminalKey: '6', agent: true, agentStatus: 'working' },
		], new Set(['6']));
		expect(counts).toEqual({
			spaces: 3,
			agents: 4,
			buckets: [{ bucket: 'waiting', count: 1 }, { bucket: 'working', count: 1 }, { bucket: 'idle', count: 2 }],
		});
	});

	test('見ていない PC は台帳の要約だけ（要対応と実行中。エージェント数は出さない）', () => {
		expect(pcCardCounts(pc('b', 2, true, 3), undefined, new Set())).toEqual({ spaces: 3, agents: undefined, buckets: [{ bucket: 'waiting', count: 2 }, { bucket: 'working', count: 3 }] });
		expect(pcCardCounts(pc('b', 0), undefined, new Set()).buckets).toEqual([]);
	});

	test('接続の一文は、切れているときだけ最後につながっていた時刻を添える', () => {
		const now = Date.UTC(2026, 0, 10, 12);
		expect(pcConnectionLine('connected', now - 10_000, now)).toBe('オンライン');
		expect(pcConnectionLine('connecting', now - 10_000, now)).toBe('接続中…');
		expect(pcConnectionLine('offline', now - 2 * 60 * 60_000, now)).toBe('オフライン · 最終接続: 2時間前');
		expect(pcConnectionLine('pcOffline', undefined, now)).toBe('PC オフライン');
		// 資格を拒まれた PC は接続の語と最終接続時刻を出さず、再ペアリングが必要と出す（設定の PC 一覧と同じ文言）
		expect([
			pcConnectionLine('offline', now - 60_000, now, true),
			pcConnectionLine('connecting', undefined, now, true),
			pcConnectionLine('connected', now, now, true),
		]).toEqual(['再ペアリングが必要', '再ペアリングが必要', 'オンライン']);
		expect(batteryLine({ level: 81.6, charging: true })).toBe('バッテリー 82%（充電中）');
	});

	test('新しいスペースには作る先の PC を、押せないときは理由を添える', () => {
		const pc = (kind: ConnectionKind, extra: { pairingRejected?: boolean; updateRequired?: 'app' | 'pc' } = {}) => ({ name: 'Mac Studio', kind, pairingRejected: extra.pairingRejected ?? false, updateRequired: extra.updateRequired });
		expect([
			newSpaceTarget(pc('connected')),
			newSpaceTarget(pc('connecting')),
			newSpaceTarget(pc('pcOffline')),
			newSpaceTarget(pc('offline')),
			newSpaceTarget(pc('offline', { pairingRejected: true })),
			newSpaceTarget(pc('connected', { updateRequired: 'pc' })),
			newSpaceTarget(undefined),
		]).toEqual([
			{ enabled: true, note: 'Mac Studio に作成' },
			{ enabled: false, note: 'Mac Studio に接続中…' },
			{ enabled: false, note: 'Mac Studio がオフラインです' },
			{ enabled: false, note: 'Mac Studio がオフラインです' },
			{ enabled: false, note: 'Mac Studio は再ペアリングが必要です' },
			{ enabled: false, note: 'Mac Studio の更新が必要です' },
			{ enabled: false, note: 'PC を選ぶと作れます' },
		]);
	});
});

describe('再開カードの記録', () => {
	test('形の正しい値だけを読み戻す', () => {
		const value = { pcId: 'p', spaceId: 's', terminalKey: 't', title: '調査', spaceName: 'alpha', branch: 'main', color: '#abcdef', at: 5 };
		expect(parseLastSession(value)).toEqual(value);
		expect(parseLastSession({ ...value, terminalKey: '', branch: 3 })).toEqual({ pcId: 'p', spaceId: 's', title: '調査', spaceName: 'alpha', color: '#abcdef', at: 5 });
		expect(parseLastSession({ ...value, at: 'x' })).toBeUndefined();
		expect(parseLastSession({ ...value, pcId: undefined })).toBeUndefined();
		expect(parseLastSession(null)).toBeUndefined();
		expect(parseLastSession([value])).toBeUndefined();
	});

	test('下の一文はスペース名とブランチ', () => {
		expect(lastSessionSubtitle({ pcId: 'p', spaceId: 's', title: 't', spaceName: 'alpha', branch: 'main', at: 1 })).toBe('alpha  ·  main');
		expect(lastSessionSubtitle({ pcId: 'p', spaceId: 's', title: 't', spaceName: 'alpha', at: 1 })).toBe('alpha');
	});
});
