/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// allow-any-unicode-comment-file (Para Code: this file contains Japanese PARA-CODE comments)

// PARA-CODE: fork-owned file (Para Code) — not present in upstream microsoft/vscode. See CLAUDE.md.

import assert from 'assert';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IParadisSpeechHelperProcess } from '../../../dictation/node/paradisSpeechEngineService.js';
import { IParadisVoiceIoEvent } from '../../common/paradisVoiceIo.js';
import { ParadisVoiceIo } from '../../node/paradisVoiceIo.js';

/** 補助プログラムの代わり。標準出力へ行を書き、標準入力に届いた行を溜める。マイクも音も使わない。 */
class FakeHelper extends EventEmitter implements IParadisSpeechHelperProcess {
	readonly stdin = new PassThrough();
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly lines: string[] = [];
	readonly signals: (NodeJS.Signals | undefined)[] = [];
	stdinEnded = false;
	private pending = '';

	constructor(readonly file: string, readonly args: readonly string[], private readonly exitOnEnd = true) {
		super();
		this.stdin.setEncoding('utf8');
		this.stdin.on('data', (chunk: string) => {
			const parts = (this.pending + chunk).split('\n');
			this.pending = parts.pop() ?? '';
			this.lines.push(...parts);
		});
		this.stdin.on('end', () => {
			this.stdinEnded = true;
			if (this.exitOnEnd) {
				setImmediate(() => this.emit('exit', 0, null));
			}
		});
	}

	send(message: object | string): void {
		this.stdout.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
	}

	kill(signal?: NodeJS.Signals): boolean {
		this.signals.push(signal);
		setImmediate(() => this.emit('exit', null, signal ?? 'SIGTERM'));
		return true;
	}
}

function flush(): Promise<void> {
	return new Promise(resolve => setImmediate(resolve));
}

suite('Paradis voice agent: voice-io helper (utility process)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function create(options: { helperFound?: boolean; exitOnEnd?: boolean } = {}) {
		const helpers: FakeHelper[] = [];
		const io = disposables.add(new ParadisVoiceIo({
			helperPath: async () => options.helperFound === false ? undefined : '/Applications/Para Code.app/Contents/Helpers/ParadisSpeech',
			spawn: (file, args) => {
				const helper = new FakeHelper(file, args, options.exitOnEnd ?? true);
				helpers.push(helper);
				return helper;
			},
		}, 30));
		const events: unknown[] = [];
		disposables.add(io.onDidReceiveEvent((event: IParadisVoiceIoEvent) => events.push(event.type === 'mic' ? { type: 'mic', bytes: event.pcm.byteLength } : event)));
		return { io, helpers, events };
	}

	test('starts voice-io, passes the helper events on, sends the commands, and closes through stdin', async () => {
		const { io, helpers, events } = create();
		await io.start(1.1);
		const helper = helpers[0];
		helper.send({ type: 'ready', voiceProcessing: true, inputRate: 48000 });
		helper.send({ type: 'mic', pcm: 'AQIDBA==' });
		helper.send('garbage');
		helper.send({ type: 'played', gen: 0 });
		helper.send({ type: 'idle' });
		await flush();
		io.play(0, new Uint8Array([1, 2]));
		io.stopPlayback(1);
		io.setRate(0.9);
		io.setMuted(true);
		await flush();
		await io.close();
		io.play(1, new Uint8Array([1, 2]));
		await flush();
		assert.deepStrictEqual({
			file: helper.file,
			args: helper.args,
			events,
			lines: helper.lines,
			stdinEnded: helper.stdinEnded,
			signals: helper.signals,
			running: io.running,
		}, {
			file: '/Applications/Para Code.app/Contents/Helpers/ParadisSpeech',
			args: ['voice-io', '--rate', '1.1'],
			events: [
				{ type: 'ready', voiceProcessing: true, inputRate: 48000 },
				{ type: 'mic', bytes: 4 },
				{ type: 'played', gen: 0 },
				{ type: 'idle' },
			],
			lines: [
				'{"type":"play","gen":0,"pcm":"AQI="}',
				'{"type":"stop","gen":1}',
				'{"type":"rate","value":0.9}',
				'{"type":"mute","value":true}',
			],
			stdinEnded: true,
			signals: [],
			running: false,
		});
	});

	test('reports a denied microphone once and stops the helper', async () => {
		const { io, helpers, events } = create();
		await io.start(1);
		const helper = helpers[0];
		helper.send({ type: 'error', code: 'micDenied', message: 'microphone access is not allowed for Para Code' });
		helper.send({ type: 'idle' });
		await flush();
		await flush();
		assert.deepStrictEqual({ events, signals: helper.signals, running: io.running }, {
			events: [{ type: 'error', code: 'micDenied', message: 'microphone access is not allowed for Para Code' }],
			signals: ['SIGTERM'],
			running: false,
		});
	});

	test('reports a helper that ends by itself with the last stderr line', async () => {
		const { io, helpers, events } = create();
		await io.start(1);
		const helper = helpers[0];
		helper.stderr.write('warming up\nengine went away\n');
		await flush();
		helper.emit('exit', 1, null);
		await flush();
		assert.deepStrictEqual(events, [{ type: 'error', code: 'exited', message: 'engine went away' }]);
	});

	test('reports a missing helper without spawning anything', async () => {
		const { io, helpers, events } = create({ helperFound: false });
		await io.start(1);
		assert.deepStrictEqual({ helpers: helpers.length, events }, { helpers: 0, events: [{ type: 'error', code: 'helperMissing', message: '' }] });
	});

	test('stops a helper that does not end after stdin closes', async () => {
		const { io, helpers, events } = create({ exitOnEnd: false });
		await io.start(1);
		await io.close();
		await flush();
		assert.deepStrictEqual({ signals: helpers[0].signals, events }, { signals: ['SIGTERM'], events: [] });
	});
});
