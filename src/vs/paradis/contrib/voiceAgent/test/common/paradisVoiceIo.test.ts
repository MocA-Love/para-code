/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	paradisParseVoiceIoLine,
	paradisPcmDurationMs,
	paradisPcmRms,
	paradisVoiceIoMuteLine,
	paradisVoiceIoPlayLine,
	paradisVoiceIoRateLine,
	paradisVoiceIoStopLine,
} from '../../common/paradisVoiceIo.js';

suite('Paradis voice agent: voice-io contract', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the helper lines and skips what it does not know', () => {
		assert.deepStrictEqual([
			'{"type":"ready","voiceProcessing":true,"inputRate":48000}',
			'{"type":"ready"}',
			'{"type":"mic","pcm":"AQIDBA=="}',
			'{"type":"mic","pcm":""}',
			'{"type":"mic","pcm":"%%%"}',
			'{"type":"played","gen":3}',
			'{"type":"played"}',
			'{"type":"idle"}',
			'{"type":"route"}',
			'{"type":"error","code":"micDenied","message":"no"}',
			'{"type":"error","code":"somethingNew"}',
			'{"type":"later"}',
			'not json',
			'null',
		].map(line => {
			const event = paradisParseVoiceIoLine(line);
			return event?.type === 'mic' ? { type: 'mic', pcm: [...event.pcm] } : event;
		}), [
			{ type: 'ready', voiceProcessing: true, inputRate: 48000 },
			{ type: 'ready', voiceProcessing: false, inputRate: 0 },
			{ type: 'mic', pcm: [1, 2, 3, 4] },
			undefined,
			undefined,
			{ type: 'played', gen: 3 },
			undefined,
			{ type: 'idle' },
			{ type: 'route' },
			{ type: 'error', code: 'micDenied', message: 'no' },
			{ type: 'error', code: 'engine', message: '' },
			undefined,
			undefined,
			undefined,
		]);
	});

	test('writes the command lines the helper reads', () => {
		assert.deepStrictEqual([
			paradisVoiceIoPlayLine(2, new Uint8Array([1, 2, 3, 4])),
			paradisVoiceIoStopLine(3),
			paradisVoiceIoRateLine(1.2),
			paradisVoiceIoMuteLine(true),
		], [
			'{"type":"play","gen":2,"pcm":"AQIDBA=="}\n',
			'{"type":"stop","gen":3}\n',
			'{"type":"rate","value":1.2}\n',
			'{"type":"mute","value":true}\n',
		]);
	});

	test('measures PCM16 loudness and length', () => {
		// 1000 と -1000 を交互に 4 サンプル（奇数バイトの端は捨てる）
		const pcm = new Uint8Array([0xe8, 0x03, 0x18, 0xfc, 0xe8, 0x03, 0x18, 0xfc, 0x7f]);
		assert.deepStrictEqual([
			paradisPcmRms(pcm),
			paradisPcmRms(new Uint8Array(0)),
			paradisPcmDurationMs(new Uint8Array(48_000), 24_000),
		], [1000, 0, 1000]);
	});
});
