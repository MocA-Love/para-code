/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IParadisWatch, IParadisWatchRequest, PARADIS_WATCH_AGENT_ENDS_DEFAULT, paradisWatchAgentVerdict, paradisWatchFromRequest } from '../../common/paradisWatches.js';
import { paradisWatchMessage } from '../../common/paradisWatchMessage.js';

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

suite('Paradis watches: rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const time = (at: number, extra: Partial<IParadisWatchRequest> = {}): IParadisWatchRequest => ({ origin: 'voice', label: '会議', trigger: { kind: 'time', at }, action: { kind: 'notify' }, ...extra });
	const agent = (extra: Partial<IParadisWatchRequest> = {}): IParadisWatchRequest => ({ origin: 'bot', label: ' release-184 の Claude Code ', trigger: { kind: 'agent', paneToken: 'tok', ends: ['finished', 'finished', 'stopped'] }, action: { kind: 'notify' }, ...extra });
	const shape = (result: IParadisWatch | string) => typeof result === 'string' ? result : { trigger: result.trigger, label: result.label, expiresInMinutes: (result.expiresAt - NOW) / MINUTE };

	test('checks the request: the shortest time, the furthest time, the count, and the expiry limits', () => {
		assert.deepStrictEqual({
			oneMinute: shape(paradisWatchFromRequest(time(NOW + MINUTE), 'w', NOW, 0)),
			tooSoon: paradisWatchFromRequest(time(NOW + 59_000), 'w', NOW, 0),
			tooLate: paradisWatchFromRequest(time(NOW + 8 * DAY), 'w', NOW, 0),
			// 時刻の見張りは、期限が時刻より前でも時刻まで続ける
			lateTime: shape(paradisWatchFromRequest(time(NOW + 2 * DAY), 'w', NOW, 0)),
			tooMany: paradisWatchFromRequest(time(NOW + MINUTE), 'w', NOW, 20),
			agent: shape(paradisWatchFromRequest(agent({ expiresInMs: 30 * DAY }), 'w', NOW, 0)),
			noEnds: paradisWatchFromRequest(agent({ trigger: { kind: 'agent', paneToken: 'tok', ends: [] } }), 'w', NOW, 0),
			badAction: paradisWatchFromRequest(agent({ action: { kind: 'wakeBot' } as unknown as IParadisWatchRequest['action'] }), 'w', NOW, 0),
		}, {
			oneMinute: { trigger: { kind: 'time', at: NOW + MINUTE }, label: '会議', expiresInMinutes: 24 * 60 },
			tooSoon: 'tooSoon',
			tooLate: 'tooLate',
			lateTime: { trigger: { kind: 'time', at: NOW + 2 * DAY }, label: '会議', expiresInMinutes: 2 * 24 * 60 },
			tooMany: 'tooMany',
			agent: { trigger: { kind: 'agent', paneToken: 'tok', ends: ['finished', 'stopped'] }, label: 'release-184 の Claude Code', expiresInMinutes: 7 * 24 * 60 },
			noEnds: 'invalid',
			badAction: 'invalid',
		});
	});

	test('fires when the agent changes into a watched end, at once when it is already there, never while working', () => {
		const ends = PARADIS_WATCH_AGENT_ENDS_DEFAULT;
		assert.deepStrictEqual([
			paradisWatchAgentVerdict(ends, 'working', 'review'),
			paradisWatchAgentVerdict(ends, 'working', undefined),
			paradisWatchAgentVerdict(ends, 'working', 'permission'),
			paradisWatchAgentVerdict(ends, 'working', 'working'),
			paradisWatchAgentVerdict(ends, 'review', 'review'),
			paradisWatchAgentVerdict(ends, 'unseen', 'question'),
			paradisWatchAgentVerdict(ends, 'unseen', 'working'),
			paradisWatchAgentVerdict(['finished'], 'working', 'permission'),
		], [
			{ end: 'finished', alreadyMet: false },
			{ end: 'stopped', alreadyMet: false },
			{ end: 'permission', alreadyMet: false },
			undefined,
			undefined,
			{ end: 'question', alreadyMet: true },
			undefined,
			undefined,
		]);
	});

	test('says what happened in one sentence', () => {
		const watch = (request: IParadisWatchRequest) => paradisWatchFromRequest(request, 'w', NOW, 0) as IParadisWatch;
		const agentWatch = watch(agent());
		assert.deepStrictEqual([
			paradisWatchMessage({ fireId: 'f', watch: watch(time(NOW + MINUTE, { note: '資料を開く' })), outcome: 'met', at: NOW }),
			paradisWatchMessage({ fireId: 'f', watch: watch(time(NOW + MINUTE, { label: '' })), outcome: 'met', at: NOW }),
			paradisWatchMessage({ fireId: 'f', watch: agentWatch, outcome: 'met', agentEnd: 'finished', at: NOW }),
			paradisWatchMessage({ fireId: 'f', watch: agentWatch, outcome: 'met', agentEnd: 'permission', alreadyMet: true, at: NOW }),
			paradisWatchMessage({ fireId: 'f', watch: agentWatch, outcome: 'expired', at: NOW }),
		], [
			{ title: '時間になりました', body: '会議の時間です。資料を開く' },
			{ title: '時間になりました', body: '時間になりました' },
			{ title: '見張っていたエージェント', body: 'release-184 の Claude Codeが終わりました。' },
			{ title: '見張っていたエージェント', body: 'release-184 の Claude Codeはもう承認を待っています。' },
			{ title: '見張りを終えました', body: 'release-184 の Claude Codeは期限までに変わらなかったので、見張りを終えました。' },
		]);
	});
});
