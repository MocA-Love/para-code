/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese test data)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	EMPTY_PARADIS_BOT_GROUPS_STATE,
	IParadisBotGroupsState,
	paradisBotGroupAppendRecord,
	paradisBotGroupCreate,
	paradisBotGroupForgetBot,
	paradisBotGroupInbox,
	paradisBotGroupMarkRead,
	paradisBotGroupMembers,
	paradisBotGroupNoteWake,
	paradisBotGroupRemove,
	paradisBotGroupUpdate,
	paradisParseBotGroupsState,
	paradisResolveBotGroupMentions,
} from '../../common/paradisBotGroups.js';

function withGroup(): IParadisBotGroupsState {
	const result = paradisBotGroupCreate(EMPTY_PARADIS_BOT_GROUPS_STATE, 'g1', { name: ' リリース班 ', members: ['a', 'b', 'a'] }, 1000);
	assert.ok(result.ok);
	return result.state;
}

const MEMBERS = [{ id: 'a', name: 'リリース係' }, { id: 'b', name: 'レビュー係' }, { id: 'c', name: 'レビュー係 2' }, { id: 'd', name: 'rel' }];

suite('Paradis bot groups', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('作る・変える・消す', () => {
		const state = withGroup();
		const renamed = paradisBotGroupUpdate(state, 'g1', { name: '出荷班', replyMode: 'all' }, 2000);
		assert.ok(renamed.ok);
		const removed = paradisBotGroupRemove(renamed.state, 'g1');
		assert.ok(removed.ok);
		assert.deepStrictEqual({
			group: state.groups[0],
			renamed: renamed.value,
			removed: removed.state.groups,
			tooFew: paradisBotGroupCreate(state, 'g2', { name: 'x', members: ['a'] }, 1).ok,
			tooMany: paradisBotGroupCreate(state, 'g2', { name: 'x', members: ['a', 'b', 'c', 'd', 'e'] }, 1).ok,
			duplicateId: paradisBotGroupCreate(state, 'g1', { name: 'x', members: ['a', 'b'] }, 1).ok,
			badMode: paradisBotGroupCreate(state, 'g2', { name: 'x', members: ['a', 'b'], replyMode: 'loud' }, 1).ok,
			newline: paradisBotGroupCreate(state, 'g2', { name: 'a\nb', members: ['a', 'b'] }, 1).ok,
			missing: paradisBotGroupUpdate(state, 'nope', { name: 'x' }, 1).ok,
		}, {
			group: { id: 'g1', name: 'リリース班', members: ['a', 'b'], replyMode: 'mentioned', createdAt: 1000, updatedAt: 1000 },
			renamed: { id: 'g1', name: '出荷班', members: ['a', 'b'], replyMode: 'all', createdAt: 1000, updatedAt: 2000 },
			removed: [],
			tooFew: false,
			tooMany: false,
			duplicateId: false,
			badMode: false,
			newline: false,
			missing: false,
		});
	});

	test('記録はメンバーの間だけ、あなたは sent だけ、Bot は asked・told だけ', () => {
		const state = withGroup();
		const sent = paradisBotGroupAppendRecord(state, 'g1', { kind: 'sent', from: 'owner', to: ['a', 'b', 'a'], text: 'まとめて' }, 5);
		assert.ok(sent.ok);
		const asked = paradisBotGroupAppendRecord(sent.state, 'g1', { kind: 'asked', from: 'a', to: ['b'], text: 'x'.repeat(2100) }, 6);
		assert.ok(asked.ok);
		const refusals = [
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'asked', from: 'owner', to: ['a'], text: 'x' }, 1),
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'sent', from: 'a', to: ['b'], text: 'x' }, 1),
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'told', from: 'z', to: ['b'], text: 'x' }, 1),
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'told', from: 'a', to: ['z'], text: 'x' }, 1),
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'told', from: 'a', to: ['a'], text: 'x' }, 1),
			paradisBotGroupAppendRecord(state, 'g1', { kind: 'told', from: 'a', to: ['b'], text: '  ' }, 1),
			paradisBotGroupAppendRecord(state, 'g9', { kind: 'told', from: 'a', to: ['b'], text: 'x' }, 1),
		].map(result => result.ok ? 'ok' : result.code);
		assert.deepStrictEqual({
			sent: sent.value,
			askedLength: asked.value.text.length,
			next: asked.state.nextRecordId,
			refusals,
			removedWithGroup: (() => { const r = paradisBotGroupRemove(asked.state, 'g1'); return r.ok ? r.state.records.length : -1; })(),
		}, {
			sent: { id: 1, groupId: 'g1', kind: 'sent', from: 'owner', to: ['a', 'b'], text: 'まとめて', at: 5 },
			askedLength: 2000,
			next: 3,
			refusals: ['invalid_argument', 'invalid_argument', 'not_a_member', 'not_a_member', 'not_a_member', 'invalid_argument', 'not_found'],
			removedWithGroup: 0,
		});
	});

	test('記録は新しい方から 300 件だけ残す', () => {
		let state = withGroup();
		for (let index = 0; index < 305; index++) {
			const result = paradisBotGroupAppendRecord(state, 'g1', { kind: 'sent', from: 'owner', to: ['a'], text: `${index}` }, index);
			assert.ok(result.ok);
			state = result.state;
		}
		assert.deepStrictEqual([state.records.length, state.records[0].text, state.nextRecordId], [300, '5', 306]);
	});

	test('上限で捨てるのは既読の伝言とあなたの sent から。まだ読まれていない伝言は上限を超えても残る（読み込みでも同じ）', () => {
		let state = withGroup();
		const append = (input: Parameters<typeof paradisBotGroupAppendRecord>[2], at: number) => {
			const result = paradisBotGroupAppendRecord(state, 'g1', input, at);
			assert.ok(result.ok);
			state = result.state;
		};
		append({ kind: 'asked', from: 'a', to: ['b'], text: '未読の質問' }, 0);
		append({ kind: 'told', from: 'b', to: ['a'], text: '既読の伝言' }, 1);
		const read = paradisBotGroupMarkRead(state, 'a', ['2'], 2);
		assert.ok(read.ok);
		state = read.state;
		for (let index = 0; index < 305; index++) {
			append({ kind: 'sent', from: 'owner', to: ['a'], text: `${index}` }, 10 + index);
		}
		const reread = paradisParseBotGroupsState(JSON.parse(JSON.stringify({ ...state, records: [...state.records, ...state.records.slice(-3).map((record, index) => ({ ...record, id: 1000 + index }))] })));
		assert.deepStrictEqual({
			count: state.records.length,
			first: state.records.slice(0, 2).map(record => record.text),
			inbox: paradisBotGroupInbox(state, 'b').map(message => message.text),
			reread: [reread?.records.length, reread?.records[0].text],
		}, {
			count: 300,
			// 未読の質問が先頭に残り、既読の伝言と古い sent が先に捨てられる
			first: ['未読の質問', '6'],
			inbox: ['未読の質問'],
			reread: [300, '未読の質問'],
		});
	});

	test('読み込み: 壊れた 1 件・知らないグループの記録・重なる id を捨て、新しい版は版を保つ', () => {
		const parsed = paradisParseBotGroupsState({
			version: 1,
			nextRecordId: 2,
			groups: [
				{ id: 'g1', name: '班', members: ['a', 'b'], replyMode: 'all', createdAt: 1, updatedAt: 2 },
				{ id: 'g1', name: '重なり', members: ['a', 'b'], replyMode: 'all', createdAt: 1, updatedAt: 2 },
				{ id: 'g2', name: '一人', members: ['a'], replyMode: 'all', createdAt: 1, updatedAt: 2 },
			],
			records: [
				{ id: 4, groupId: 'g1', kind: 'told', from: 'a', to: ['b'], text: 'ok', at: 3 },
				{ id: 5, groupId: 'g2', kind: 'told', from: 'a', to: ['b'], text: 'gone', at: 3 },
				{ id: 6, groupId: 'g1', kind: 'shout', from: 'a', to: ['b'], text: 'bad', at: 3 },
			],
		});
		assert.deepStrictEqual({
			parsed,
			newer: paradisParseBotGroupsState({ version: 2, groups: [], records: [] })?.version,
			broken: paradisParseBotGroupsState({ version: 1, groups: {} }),
			readOnly: paradisBotGroupCreate({ ...EMPTY_PARADIS_BOT_GROUPS_STATE, version: 2 }, 'g', { name: 'x', members: ['a', 'b'] }, 1).ok,
		}, {
			parsed: {
				version: 1,
				groups: [{ id: 'g1', name: '班', members: ['a', 'b'], replyMode: 'all', createdAt: 1, updatedAt: 2 }],
				records: [{ id: 4, groupId: 'g1', kind: 'told', from: 'a', to: ['b'], text: 'ok', at: 3 }],
				nextRecordId: 5,
			},
			newer: 2,
			broken: undefined,
			readOnly: false,
		});
	});

	test('名指し: 一番長い名前・全角半角・@全員・知らない名前・メールアドレス・返事の決め方', () => {
		const resolve = (text: string, mode: 'mentioned' | 'all' = 'mentioned') => {
			const result = paradisResolveBotGroupMentions(text, MEMBERS, mode);
			return result.ok ? (result.everyone ? 'everyone' : result.targets.join(',')) : result.problem === 'unknown_name' ? `unknown:${result.name}` : result.problem;
		};
		assert.deepStrictEqual([
			resolve('@リリース係 まとめて'),
			resolve('@レビュー係 2 は #1108 を'),
			resolve('@レビュー係は #1108 を見て'),
			resolve('@ＲＥＬ release'),
			resolve('@release を見て'),
			resolve('@全員 確認して'),
			resolve('@all ok'),
			resolve('@レビュー係 と @リリース係'),
			resolve('mail@example.com に送る'),
			resolve('名指しなし'),
			resolve('名指しなし', 'all'),
			resolve('@リリス係 まとめて', 'all'),
			resolve('   '),
		], [
			'a',
			'c',
			'b',
			'd',
			'unknown:release',
			'everyone',
			'everyone',
			'a,b',
			'no_target',
			'no_target',
			'everyone',
			'unknown:リリス係',
			'empty',
		]);
	});

	test('消した Bot はメンバーに数えない', () => {
		assert.deepStrictEqual(paradisBotGroupMembers({ members: ['a', 'gone', 'b'] }, new Set(['a', 'b'])), ['a', 'b']);
	});

	test('受け箱: 宛先の未読の伝言だけ（あなたの sent・ほかの Bot 宛て・抜けたグループは入れない）。既読はその Bot の受け箱の分だけ', () => {
		let state = withGroup();
		const append = (input: Parameters<typeof paradisBotGroupAppendRecord>[2]) => {
			const result = paradisBotGroupAppendRecord(state, 'g1', input, 2000);
			assert.ok(result.ok);
			state = result.state;
		};
		append({ kind: 'sent', from: 'owner', to: ['b'], text: 'あなたから' });
		append({ kind: 'told', from: 'a', to: ['b'], text: '終わった' });
		append({ kind: 'asked', from: 'a', to: ['b'], text: 'どう?' });
		append({ kind: 'told', from: 'b', to: ['a'], text: 'a 宛て' });
		const inboxB = paradisBotGroupInbox(state, 'b');
		// a は b 宛ての伝言を既読にできない。b は自分の分を既読にする（知らない id・sent の id は数えない）
		const byOther = paradisBotGroupMarkRead(state, 'a', ['2'], 3000);
		const read = paradisBotGroupMarkRead(state, 'b', ['1', '2', 'x', '99'], 3000);
		assert.ok(read.ok);
		const after = paradisBotGroupInbox(read.state, 'b');
		const reread = paradisParseBotGroupsState(JSON.parse(JSON.stringify(read.state)));
		const left = paradisBotGroupRemove(read.state, 'g1');
		assert.deepStrictEqual({
			inboxB,
			byOther: byOther.ok ? 'ok' : byOther.code,
			read: read.value,
			after: after.map(message => message.recordId),
			readAtKept: reread?.records.find(record => record.id === 2)?.readAt,
			afterGroupRemoved: left.ok ? paradisBotGroupInbox(left.state, 'b').length : -1,
		}, {
			inboxB: [
				{ recordId: '2', groupId: 'g1', kind: 'told', from: 'a', text: '終わった', at: 2000 },
				{ recordId: '3', groupId: 'g1', kind: 'asked', from: 'a', text: 'どう?', at: 2000 },
			],
			byOther: 'not_found',
			read: 1,
			after: ['3'],
			readAtKept: 3000,
			afterGroupRemoved: 0,
		});
	});

	test('項目へ記録した伝言は受け箱・未読に入らない。起こす伝言の結果は受け箱の伝言にだけ残り、読み込みでも保つ', () => {
		let state = withGroup();
		const append = (input: Parameters<typeof paradisBotGroupAppendRecord>[2]) => {
			const result = paradisBotGroupAppendRecord(state, 'g1', input, 2000);
			state = result.ok ? result.state : state;
			return result.ok ? result.value.id : result.code;
		};
		const appended = [
			append({ kind: 'told', from: 'a', to: ['b'], text: '受け箱へ' }),
			append({ kind: 'told', from: 'a', to: ['b'], text: '項目へ', item: 7 }),
			append({ kind: 'sent', from: 'owner', to: ['b'], text: '起こして送った', woke: true }),
			// 項目への記録はあなたの sent には付けられない
			append({ kind: 'sent', from: 'owner', to: ['b'], text: 'x', item: 7 }),
		];
		const wake = (recordId: string, outcome: 'woke' | 'held') => {
			const result = paradisBotGroupNoteWake(state, recordId, outcome);
			state = result.ok ? result.state : state;
			return result.ok ? result.value.wake : result.code;
		};
		const noted = [wake('1', 'woke'), wake('2', 'woke'), wake('3', 'held'), wake('x', 'woke')];
		const reread = paradisParseBotGroupsState(JSON.parse(JSON.stringify({ ...state, records: [...state.records, { ...state.records[0], id: 9, wake: 'later', item: 0 }] })));
		const readItem = paradisBotGroupMarkRead(state, 'b', ['2'], 3000);
		assert.deepStrictEqual({
			appended,
			noted,
			inbox: paradisBotGroupInbox(state, 'b').map(entry => entry.text),
			readItem: readItem.ok ? 'ok' : readItem.code,
			reread: reread?.records.map(record => [record.id, record.item, record.wake]),
		}, {
			appended: [1, 2, 3, 'invalid_argument'],
			noted: ['woke', 'not_found', 'not_found', 'not_found'],
			inbox: ['受け箱へ'],
			readItem: 'not_found',
			reread: [[1, undefined, 'woke'], [2, 7, undefined], [3, undefined, 'woke'], [9, undefined, undefined]],
		});
	});

	test('消した Bot・グループから外した Bot 宛ての未読は記録に残して「読まれなかった」にし、受け箱と上限の守りから外す（入れ直しても古い未読は戻らない）', () => {
		const created = paradisBotGroupCreate(EMPTY_PARADIS_BOT_GROUPS_STATE, 'g1', { name: '班', members: ['a', 'b', 'c'] }, 1000);
		assert.ok(created.ok);
		let state = created.state;
		const append = (input: Parameters<typeof paradisBotGroupAppendRecord>[2]) => {
			const result = paradisBotGroupAppendRecord(state, 'g1', input, 2000);
			assert.ok(result.ok);
			state = result.state;
		};
		append({ kind: 'told', from: 'a', to: ['b'], text: 'b へ 1' });
		append({ kind: 'asked', from: 'a', to: ['b'], text: 'b へ 2' });
		append({ kind: 'told', from: 'a', to: ['c'], text: 'c へ' });
		append({ kind: 'sent', from: 'owner', to: ['b'], text: 'あなたから' });
		const read = paradisBotGroupMarkRead(state, 'b', ['1'], 3000);
		assert.ok(read.ok);
		const forgot = paradisBotGroupForgetBot(read.state, 'b', 3500);
		assert.ok(forgot.ok);
		const again = paradisBotGroupForgetBot(forgot.state, 'b', 3600);
		// c をグループから外して入れ直す
		const left = paradisBotGroupUpdate(read.state, 'g1', { members: ['a', 'b'] }, 4000);
		assert.ok(left.ok);
		const back = paradisBotGroupUpdate(left.state, 'g1', { members: ['a', 'b', 'c'] }, 5000);
		assert.ok(back.ok);
		const marks = (records: readonly { text: string; readAt?: number; droppedAt?: number }[]) => records.map(record => `${record.text}:${record.readAt ?? '-'}:${record.droppedAt ?? '-'}`);
		const reread = paradisParseBotGroupsState(JSON.parse(JSON.stringify(forgot.state)));
		// 保存した中身にも `to` が空の記録が紛れていたら、消した Bot に巻き込まない
		const emptyTo = paradisBotGroupForgetBot({ ...read.state, records: [{ id: 9, groupId: 'g1', kind: 'told', from: 'a', to: [], text: '宛先なし', at: 1 }] }, 'b', 1);
		assert.deepStrictEqual({
			forgot: forgot.value,
			forgotRecords: marks(forgot.state.records),
			reread: marks(reread?.records ?? []),
			inboxB: paradisBotGroupInbox(forgot.state, 'b').length,
			members: forgot.state.groups[0].members,
			again: again.ok ? 'ok' : again.code,
			afterRejoin: paradisBotGroupInbox(back.state, 'c').length,
			rejoinRecords: marks(back.state.records),
			emptyTo: emptyTo.ok ? 'ok' : emptyTo.code,
		}, {
			forgot: 1,
			forgotRecords: ['b へ 1:3000:-', 'b へ 2:-:3500', 'c へ:-:-', 'あなたから:-:-'],
			reread: ['b へ 1:3000:-', 'b へ 2:-:3500', 'c へ:-:-', 'あなたから:-:-'],
			inboxB: 0,
			members: ['a', 'b', 'c'],
			again: 'not_found',
			afterRejoin: 0,
			rejoinRecords: ['b へ 1:3000:-', 'b へ 2:-:-', 'c へ:-:4000', 'あなたから:-:-'],
			emptyTo: 'not_found',
		});
	});
});
