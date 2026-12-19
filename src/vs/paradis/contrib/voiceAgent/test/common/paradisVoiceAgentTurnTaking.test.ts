/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { paradisClassifyHeard, paradisIsBackchannel, paradisNormalizeJa } from '../../common/paradisVoiceAgentEchoGuard.js';
import { ParadisVoiceAgentTurnTaking } from '../../common/paradisVoiceAgentTurnTaking.js';

const SPOKEN = 'ターミナルは三つあります。一つ目はビルド中です。';

/** 返事を読み上げ中の状態を作る（t=0 に文字、t=0〜4000 ms に音）。 */
function speakingAt(): ParadisVoiceAgentTurnTaking {
	const turns = new ParadisVoiceAgentTurnTaking();
	turns.speechText(SPOKEN, 0);
	turns.audioQueued(4000, 3000, 1, 0);
	return turns;
}

suite('Paradis voice agent: echo guard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('normalizes, classifies what was heard against what was spoken, and spots backchannels', () => {
		assert.deepStrictEqual({
			normalized: paradisNormalizeJa('ターミナル、３つ！'),
			echo: paradisClassifyHeard('ターミナルは三つあります', SPOKEN),
			short: paradisClassifyHeard('三つ', SPOKEN),
			shortOther: paradisClassifyHeard('止めて', SPOKEN),
			speech: paradisClassifyHeard('そうじゃなくてブラウザのタブを全部閉じて', SPOKEN),
			empty: paradisClassifyHeard('、。', SPOKEN),
			backchannels: ['うん', 'うんうん', 'なるほど。', 'はい、はい', 'ちょっと待って'].map(paradisIsBackchannel),
		}, {
			normalized: 'たみなる3つ',
			echo: 'echo',
			short: 'echo',
			shortOther: 'unsure',
			speech: 'speech',
			empty: 'echo',
			backchannels: [true, true, true, true, false],
		});
	});
});

suite('Paradis voice agent: turn taking', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('does not stop while thinking; a new utterance replaces the reply being made', () => {
		const turns = new ParadisVoiceAgentTurnTaking();
		turns.setThinking(true);
		assert.deepStrictEqual({
			partial: turns.partial('そうじゃなくて', 1000),
			committed: turns.committed('そうじゃなくてブラウザを見て', 1500),
			gen: turns.gen,
		}, {
			partial: [{ type: 'interim', text: 'そうじゃなくて' }],
			committed: [{ type: 'interimCleared' }, { type: 'turn', text: 'そうじゃなくてブラウザを見て', supersedes: true }],
			gen: 0,
		});
	});

	test('stops the read-aloud when the user really starts talking, and keeps that utterance even if it sounds alike', () => {
		const turns = speakingAt();
		assert.deepStrictEqual({
			partial: turns.partial('ちょっと待ってブラウザ', 1000),
			speakingAfter: turns.speaking(1100),
			committed: turns.committed('ちょっと待ってターミナルは三つ', 2000),
		}, {
			partial: [
				{ type: 'interim', text: 'ちょっと待ってブラウザ' },
				{ type: 'stop', reason: 'partial', nextGen: 1, abortReply: false },
			],
			speakingAfter: false,
			committed: [{ type: 'interimCleared' }, { type: 'turn', text: 'ちょっと待ってターミナルは三つ', supersedes: false }],
		});
	});

	test('drops its own voice coming back through the microphone, and says why', () => {
		const turns = speakingAt();
		assert.deepStrictEqual({
			partial: turns.partial('ターミナルは三つ', 800),
			committed: turns.committed('ターミナルは三つあります', 1200),
			gen: turns.gen,
		}, {
			partial: [{ type: 'echo', where: 'partial', chars: 8 }],
			committed: [{ type: 'echo', where: 'committed', chars: 12 }, { type: 'dropped', reason: 'echo', text: 'ターミナルは三つあります' }],
			gen: 0,
		});
	});

	test('lets backchannels pass without stopping, and does not answer them', () => {
		const turns = speakingAt();
		// 利用者の短い声（読み上げを止めるほど続かない）
		const voice = [800, 900].map(at => turns.micChunk(9000, 100, at));
		const partial = turns.partial('うんうん', 1000);
		const committed = turns.committed('うんうん', 1300);
		turns.speechEnded();
		turns.playbackIdle(4000);
		assert.deepStrictEqual({
			voice,
			partial,
			committed,
			afterwards: turns.committed('うん', 20_000),
		}, {
			voice: [undefined, undefined],
			partial: [{ type: 'interim', text: 'うんうん' }],
			committed: [{ type: 'interimCleared' }, { type: 'dropped', reason: 'backchannel', text: 'うんうん' }],
			afterwards: [{ type: 'turn', text: 'うん', supersedes: false }],
		});
	});

	test('answers the same words once the read-aloud is long over, and reports an empty result', () => {
		const turns = speakingAt();
		assert.deepStrictEqual({
			later: turns.committed('ターミナルは三つあります', 9000),
			empty: turns.committed('  ', 9500),
		}, {
			later: [{ type: 'turn', text: 'ターミナルは三つあります', supersedes: false }],
			empty: [{ type: 'dropped', reason: 'empty', text: '' }],
		});
	});

	test('stops on a loud voice that lasts while the read-aloud plays, not on a short one or when silent', () => {
		const turns = speakingAt();
		const quiet = turns.micChunk(500, 100, 600);
		const short = [700, 800].map(at => turns.micChunk(9000, 100, at));
		const gap = turns.micChunk(100, 100, 900);
		const long = [1000, 1100, 1200, 1300, 1400].map(at => turns.micChunk(9000, 100, at));
		const idle = new ParadisVoiceAgentTurnTaking();
		assert.deepStrictEqual({
			quiet, short, gap, long,
			notPlaying: [0, 100, 200, 300, 400, 500].map(at => idle.micChunk(9000, 100, at)),
		}, {
			quiet: undefined,
			short: [undefined, undefined],
			gap: undefined,
			long: [undefined, undefined, undefined, undefined, { type: 'stop', reason: 'localVoice', nextGen: 1, abortReply: false }],
			notPlaying: [undefined, undefined, undefined, undefined, undefined, undefined],
		});
	});

	test('clears an interim that never became a turn, and the helper going idle ends the read-aloud', () => {
		const turns = speakingAt();
		turns.speechEnded();
		turns.partial('えーとブラウザの', 1000);
		turns.playbackIdle(1500);
		assert.deepStrictEqual({
			cleared: turns.interimTimedOut(),
			again: turns.interimTimedOut(),
			speaking: turns.speaking(1900),
		}, {
			cleared: { type: 'interimCleared' },
			again: undefined,
			speaking: false,
		});
	});
});
