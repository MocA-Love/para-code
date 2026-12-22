/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IParadisNotifyAudioRequest } from '../../common/paradisNotifications.js';
import { IParadisSpeechAnnouncement, IParadisSpeechSink, ParadisSpeechRouteService, paradisSendNotificationAudio } from '../../browser/paradisSpeechRoute.js';

const ELEVEN = { apiKey: 'fake-key', voiceId: 'v', modelId: 'm', text: 'api が終わりました' } as IParadisNotifyAudioRequest['elevenLabs'];
const RINGTONE = { id: 'bell', volume: 50 };

suite('Paradis notifications: speech route for the voice agent', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function run(sink: IParadisSpeechSink | undefined, request: IParadisNotifyAudioRequest, plainText = 'para のエージェントが終わりました。') {
		const sent: IParadisNotifyAudioRequest[] = [];
		await paradisSendNotificationAudio(sink, request, plainText, 'api が終わりました', async r => { sent.push(r); });
		return sent;
	}

	function sink(result: boolean | 'throw', heard: IParadisSpeechAnnouncement[]): IParadisSpeechSink {
		return {
			announce: async announcement => {
				heard.push(announcement);
				if (result === 'throw') {
					throw new Error('closed');
				}
				return result;
			},
		};
	}

	test('without a voice conversation nothing changes; with one the speech goes to it, the mobile gets it at once, and the PC reads it when the conversation could not', async () => {
		const heard: IParadisSpeechAnnouncement[] = [];
		const request: IParadisNotifyAudioRequest = { ringtone: RINGTONE, elevenLabs: ELEVEN, priority: 'high' };
		assert.deepStrictEqual({
			none: await run(undefined, request),
			spoken: await run(sink(true, heard), request),
			notSpoken: await run(sink(false, heard), request),
			thrown: await run(sink('throw', heard), request),
			// おやすみモード中（モバイルへだけ）と、読み上げの無い通知は受け口へ渡さない
			mobileOnly: await run(sink(true, heard), { elevenLabs: ELEVEN, priority: 'normal', mobileOnly: true }),
			ringtoneOnly: await run(sink(true, heard), { ringtone: RINGTONE, priority: 'normal' }),
			// 外部へ渡してよい文が無ければ、受け口を使わない（元の文で代えない）
			noPlainText: await run(sink(true, heard), request, ''),
			heard: heard.length,
			first: heard[0],
		}, {
			none: [request],
			spoken: [{ ringtone: RINGTONE, priority: 'high' }, { elevenLabs: ELEVEN, priority: 'high', mobileOnly: true }],
			notSpoken: [{ ringtone: RINGTONE, priority: 'high' }, { elevenLabs: ELEVEN, priority: 'high', mobileOnly: true }, { elevenLabs: ELEVEN, priority: 'high', pcOnly: true }],
			thrown: [{ ringtone: RINGTONE, priority: 'high' }, { elevenLabs: ELEVEN, priority: 'high', mobileOnly: true }, { elevenLabs: ELEVEN, priority: 'high', pcOnly: true }],
			mobileOnly: [{ elevenLabs: ELEVEN, priority: 'normal', mobileOnly: true }],
			ringtoneOnly: [{ ringtone: RINGTONE, priority: 'normal' }],
			noPlainText: [request],
			heard: 3,
			first: { text: 'api が終わりました', plainText: 'para のエージェントが終わりました。', priority: 'high' },
		});
	});

	test('only the sink set last is used, and taking it away leaves none', () => {
		const route = store.add(new ParadisSpeechRouteService());
		const first = sink(true, []);
		const second = sink(true, []);
		const a = route.setSink(first);
		const b = route.setSink(second);
		const whileBoth = route.sink === second;
		a.dispose();
		const afterOld = route.sink === second;
		b.dispose();
		assert.deepStrictEqual({ whileBoth, afterOld, after: route.sink }, { whileBoth: true, afterOld: true, after: undefined });
	});
});
