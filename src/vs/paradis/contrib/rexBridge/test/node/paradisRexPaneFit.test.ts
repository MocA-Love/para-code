/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ParadisRexControl } from '../../node/paradisRexConnection.js';
import { ParadisRexPaneFit } from '../../node/paradisRexPaneFit.js';

const SELF = 'client:para';

suite('ParadisRexPaneFit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** Rex の代わり。`failTakes` 回だけ take を失敗させる。 */
	function create(options: { failTakes: number; retryDelaysMs?: readonly number[] }) {
		const calls: string[] = [];
		const states: string[] = [];
		const rex = { failTakes: options.failTakes, size: { columns: 120, rows: 30 } };
		const control: Pick<ParadisRexControl, 'clientId' | 'isOpen' | 'call'> = {
			clientId: SELF,
			isOpen: true,
			call: async <T,>(method: string, payload: Record<string, unknown> = {}): Promise<T> => {
				const answer = (): unknown => {
					switch (method) {
						case 'block.method': {
							if (payload.method === 'size') {
								return { ...rex.size };
							}
							const args = payload.args as { columns: number; rows: number };
							calls.push(`resize ${args.columns}x${args.rows}`);
							rex.size = args;
							return {};
						}
						case 'session.own_block':
							calls.push('take');
							if (rex.failTakes > 0) {
								rex.failTakes--;
								throw new Error('take failed');
							}
							return { blocks: [{ block_id: 'block:a', owner: SELF }] };
						case 'session.disown_block':
							calls.push('disown');
							return {};
						case 'client.list':
							return { clients: [{ client_id: 'client:mac', info: { platform: 'macos' } }] };
						default:
							return {};
					}
				};
				return answer() as T;
			},
		};
		const fit = new ParadisRexPaneFit({
			control: control as ParadisRexControl,
			sessionId: 'session:a', blockId: 'block:a', pane: 'pane',
			send: (_mobileId, message) => {
				if (message.t === 'rex-fit-state') {
					states.push([message.holder, message.cols, message.rows, message.reason].filter(value => value !== undefined).join(' '));
				}
			},
			onIdle: () => { },
			warn: () => { },
			sizes: {},
			retryDelaysMs: options.retryDelaysMs ?? [1, 1],
		});
		return { fit, calls, states, rex };
	}

	test('持ち主になれなかったら take からやり直し、合ったら閉じたときに元の大きさへ戻す', async () => {
		const { fit, calls, states } = create({ failTakes: 1 });
		fit.fit('phone', 1, { cols: 50, rows: 20 }, false);
		await fit.settled();
		fit.forget('phone');
		await fit.settled();
		assert.deepStrictEqual({ calls, states }, {
			calls: ['resize 50x20', 'take', 'resize 50x20', 'take', 'resize 120x30', 'disown'],
			states: ['self 50 20'],
		});
	});

	test('やり直しは 2 回まで。だめなら元の大きさへ戻して知らせ、選び直せばまた合わせる', async () => {
		const { fit, calls, states } = create({ failTakes: 3 });
		fit.fit('phone', 1, { cols: 50, rows: 20 }, false);
		await fit.settled();
		const failed = { takes: calls.filter(call => call === 'take').length, last: calls.slice(-2), states: [...states] };
		fit.fit('phone', 1, { cols: 50, rows: 20 }, true);
		await fit.settled();
		assert.deepStrictEqual({ failed, states }, {
			failed: { takes: 3, last: ['resize 120x30', 'disown'], states: ['none failed'] },
			states: ['none failed', 'self 50 20'],
		});
		fit.dispose();
	});

	test('やり直しを待つ間に閉じたら合わせず、Mac が取ったら譲る', async () => {
		const closed = create({ failTakes: 1, retryDelaysMs: [20] });
		closed.fit.fit('phone', 1, { cols: 50, rows: 20 }, false);
		await timeout(1);
		closed.fit.forget('phone');
		await closed.fit.settled();

		const taken = create({ failTakes: 1, retryDelaysMs: [20] });
		taken.fit.fit('phone', 1, { cols: 50, rows: 20 }, false);
		await timeout(1);
		taken.fit.onOwnerChanged('client:mac', 'take');
		await taken.fit.settled();
		assert.deepStrictEqual({
			closedTakes: closed.calls.filter(call => call === 'take').length,
			closedLast: closed.calls.slice(-2),
			closedStates: closed.states,
			takenTakes: taken.calls.filter(call => call === 'take').length,
			takenStates: taken.states,
		}, {
			closedTakes: 1,
			closedLast: ['resize 120x30', 'disown'],
			closedStates: [],
			takenTakes: 1,
			takenStates: ['mac'],
		});
		closed.fit.dispose();
		taken.fit.dispose();
	});

	test('持ち主が外れたら 2 回まで取り直し、それでも外れたら元の大きさへ戻して知らせる', async () => {
		const { fit, calls, states, rex } = create({ failTakes: 0 });
		fit.fit('phone', 1, { cols: 50, rows: 20 }, false);
		await fit.settled();
		for (let i = 0; i < 3; i++) {
			fit.onOwnerChanged(undefined, 'disconnect');
			await fit.settled();
		}
		assert.deepStrictEqual({ takes: calls.filter(call => call === 'take').length, states, size: rex.size }, {
			takes: 3,
			states: ['self 50 20', 'self 50 20', 'self 50 20', 'none failed'],
			size: { columns: 120, rows: 30 },
		});
		fit.dispose();
	});
});
